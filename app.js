'use strict';
/* Ảnh thi công PWA (iPhone là chính): cài một lần lên màn hình chính,
   đăng nhập Google một lần, chụp theo Dự án → Hạng mục, ảnh xếp hàng
   IndexedDB khi mất mạng và tự gửi lên Google Drive khi có mạng. */
const $ = (id) => document.getElementById(id);
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const state = {
  config: loadConfig(),
  token: '', tokenExp: 0, email: '',
  projects: [], categories: {},
  rootId: '', inboxId: '',
  processing: false, deferredInstall: null, step: '', staged: [], sendTotal: 0, sendDone: 0,
  progress: {}, sendStartedAt: 0, sendBytesTotal: 0, sendBytesDone: 0, progressTimer: 0
};
function readConfigCookie() {
  try {
    const m = document.cookie.match(/(?:^|;\s*)bfph-config=([^;]*)/);
    return m ? JSON.parse(decodeURIComponent(m[1])) : {};
  } catch (_) { return {}; }
}
function saveConfig(cfg) {
  try { localStorage.setItem('bfph-config', JSON.stringify(cfg)); } catch (_) {}
  // iPhone: ứng dụng trên màn hình chính có vùng lưu trữ riêng, không dùng
  // chung localStorage với Safari và địa chỉ mở app không còn query của QR.
  // Cookie được iOS chép sang khi cài (iOS 17.2+), nên ghi thêm cookie để
  // Web Client ID theo được vào ứng dụng đã cài. Máy cũ hơn vẫn có ô dán tay.
  try {
    const dir = location.pathname.replace(/[^/]*$/, '') || '/';
    document.cookie = 'bfph-config=' + encodeURIComponent(JSON.stringify(cfg)) +
      '; Max-Age=31536000; Path=' + dir + '; SameSite=Lax' +
      (location.protocol === 'https:' ? '; Secure' : '');
  } catch (_) {}
}
function loadConfig() {
  const q = new URLSearchParams(location.search);
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('bfph-config') || '{}'); } catch (_) {}
  if (!saved.clientId) {
    const fromCookie = readConfigCookie();
    saved = { clientId: fromCookie.clientId || '', folder: saved.folder || fromCookie.folder || '' };
  }
  const cfg = {
    clientId: q.get('clientId') || saved.clientId || '',
    folder: q.get('folder') || saved.folder || 'BuildFlow Ảnh thi công'
  };
  if (cfg.clientId) saveConfig(cfg);
  return cfg;
}
let toastTimer = 0;
function toast(msg, keepMs) {
  const el = $('toast');
  el.textContent = msg || '';
  el.style.opacity = msg ? '1' : '0';
  if (toastTimer) { clearTimeout(toastTimer); toastTimer = 0; }
  if (msg) {
    // Thông báo tự mờ đi, không nằm mãi gây hiểu nhầm là vẫn đang gửi.
    toastTimer = setTimeout(() => { el.style.opacity = '0'; setTimeout(() => { el.textContent = ''; }, 400); }, keepMs || 6000);
  }
}
function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;
}
function isIOS() { return /iphone|ipad|ipod/i.test(navigator.userAgent); }
function uid() {
  return (crypto.randomUUID ? crypto.randomUUID() :
    'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    }));
}
function slug(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'muc';
}
function dateParts(ms) {
  const d = new Date(ms || Date.now());
  const pad = n => String(n).padStart(2, '0');
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    iso: d.toISOString()
  };
}
// ---------- Hàng chờ IndexedDB ----------
function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('bf-photos-queue', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('items', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function queuePut(item) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('items', 'readwrite');
    tx.objectStore('items').put(item);
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
  });
}
async function queueAll() {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const req = db.transaction('items').objectStore('items').getAll();
    req.onsuccess = () => resolve((req.result || []).sort((a, b) => a.createdAt - b.createdAt));
    req.onerror = () => reject(req.error);
  });
}
async function queueDelete(id) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('items', 'readwrite');
    tx.objectStore('items').delete(id);
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
  });
}
// Logic thuần cho harness: thứ tự gửi (bản ghi dự án/hạng mục trước ảnh)
function queueOrder(items) {
  const rank = (it) => it.kind === 'record' ? 0 : 1;
  return (items || []).slice().sort((a, b) =>
    rank(a) - rank(b) || a.createdAt - b.createdAt);
}
function queueSummary(items) {
  const photos = (items || []).filter(i => i.kind === 'photo');
  const bytes = photos.reduce((s, i) => s + (i.size || 0), 0);
  return { total: (items || []).length, photos: photos.length, bytes };
}
// ---------- Google đăng nhập (GIS) ----------
function saveToken() {
  try {
    localStorage.setItem('bfph-token', JSON.stringify(
      { token: state.token, exp: state.tokenExp, email: state.email }));
  } catch (_) {}
}
function loadToken() {
  try {
    const t = JSON.parse(localStorage.getItem('bfph-token') || '{}');
    if (t.token && t.exp > Date.now() + 60000) {
      state.token = t.token; state.tokenExp = t.exp; state.email = t.email || '';
    }
  } catch (_) {}
}
function loadGoogleIdentity() {
  if (window.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Chưa tải được thư viện đăng nhập Google (cần mạng lần đầu).'));
    document.head.appendChild(s);
    setTimeout(() => reject(new Error('Chưa tải được thư viện đăng nhập Google (cần mạng lần đầu).')), 15000);
  });
}
function parseOAuthReturn() {
  // Đăng nhập kiểu chuyển trang trên iPhone: Google trả token ở phần #.
  if (!location.hash || location.hash.length < 2) return;
  const p = new URLSearchParams(location.hash.slice(1));
  const token = p.get('access_token');
  if (token) {
    state.token = token;
    state.tokenExp = Date.now() + Number(p.get('expires_in') || 3599) * 1000;
    saveToken();
  }
  history.replaceState(null, '', location.pathname + location.search);
}
async function requestToken(interactive) {
  if (!state.config.clientId) {
    throw new Error('Thiếu Web Client ID. Hãy dán Web Client ID ở ô phía trên (chỉ một lần).');
  }
  if (interactive && isIOS()) {
    // Ứng dụng màn hình chính trên iPhone không dùng được cửa sổ đăng
    // nhập bật lên và không chung phiên với Safari/QR, nên chuyển thẳng
    // sang trang Google rồi quay lại ứng dụng với phiên mới.
    const redirectUri = location.origin + location.pathname;
    const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
      client_id: state.config.clientId,
      redirect_uri: redirectUri,
      response_type: 'token',
      scope: DRIVE_SCOPE,
      include_granted_scopes: 'true',
      prompt: 'select_account'
    }).toString();
    location.href = url;
    return new Promise(() => {}); // trang sắp chuyển đi
  }
  await loadGoogleIdentity();
  return new Promise((resolve, reject) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: state.config.clientId,
      scope: DRIVE_SCOPE,
      callback: (resp) => {
        if (resp && resp.access_token) {
          state.token = resp.access_token;
          state.tokenExp = Date.now() + Number(resp.expires_in || 3599) * 1000;
          saveToken();
          resolve(state.token);
        } else reject(new Error('Đăng nhập Google không thành công.'));
      },
      error_callback: (err) => reject(new Error(
        interactive ? 'Đăng nhập Google bị huỷ hoặc lỗi.'
          : 'Phiên Google đã hết hạn, chạm Đăng nhập để tiếp tục.'))
    });
    client.requestAccessToken({ prompt: interactive ? 'consent' : '' });
  });
}
async function ensureToken(interactive) {
  if (state.token && state.tokenExp > Date.now() + 60000) return state.token;
  return requestToken(Boolean(interactive));
}
// ---------- Drive API ----------
async function driveFetch(url, opts = {}) {
  const token = await ensureToken(false);
  // iPhone (Safari/Chrome iOS) có thể huỷ fetch tải file lớn khi kèm
  // AbortSignal, nên bước tải ảnh lên không dùng signal/hẹn giờ huỷ.
  const useSignal = !opts.noSignal && typeof AbortController !== 'undefined';
  const ctrl = useSignal ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 45000) : null;
  const fetchOpts = Object.assign({}, opts);
  delete fetchOpts.noSignal;
  let res;
  try {
    res = await fetch(url, Object.assign(fetchOpts, {
      headers: Object.assign({ Authorization: `Bearer ${token}` }, opts.headers || {}),
      signal: ctrl ? ctrl.signal : undefined
    }));
  } catch (e) {
    throw new Error(e && e.name === 'AbortError'
      ? 'Gửi quá lâu không phản hồi (45 giây). Kiểm tra mạng rồi bấm Gửi lại.'
      : `Không kết nối được Google Drive ở bước ${state.step || 'gửi'} (${(e && e.name) || 'lỗi'}: ${(e && e.message) || e}). Kiểm tra mạng rồi bấm Gửi lại.`);
  } finally { if (timer) clearTimeout(timer); }
  if (res.status === 401) {
    state.token = ''; state.tokenExp = 0; saveToken(); renderAuth();
    throw new Error('Phiên Google đã hết hạn, chạm Đăng nhập để tiếp tục gửi.');
  }
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { const j = await res.json(); msg = (j.error && j.error.message) || msg; } catch (_) {}
    throw new Error('Drive: ' + msg);
  }
  return res;
}
const escQ = s => String(s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
async function driveFind(name, parentId, mime) {
  let q = `name = '${escQ(name)}' and trashed = false`;
  if (parentId) q += ` and '${escQ(parentId)}' in parents`;
  if (mime) q += ` and mimeType = '${mime}'`;
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=10&spaces=drive`);
  const j = await res.json();
  return (j.files && j.files[0]) || null;
}
async function driveCreateFolder(name, parentId) {
  const meta = { name, mimeType: 'application/vnd.google-apps.folder' };
  if (parentId) meta.parents = [parentId];
  const res = await driveFetch('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(meta)
  });
  return res.json();
}
async function ensureFolders() {
  if (state.rootId && state.inboxId) return;
  const root = await driveFind(state.config.folder, '', 'application/vnd.google-apps.folder') ||
    await driveCreateFolder(state.config.folder, '');
  state.rootId = root.id;
  const inbox = await driveFind('Hộp đến', state.rootId, 'application/vnd.google-apps.folder') ||
    await driveCreateFolder('Hộp đến', state.rootId);
  state.inboxId = inbox.id;
}
async function driveDownloadJson(fileId) {
  const res = await driveFetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`);
  return res.json();
}
async function refreshCatalog(showMsg) {
  try {
    await ensureFolders();
    const pf = await driveFind('projects.json', state.rootId, 'application/json');
    const cf = await driveFind('categories.json', state.rootId, 'application/json');
    if (pf) {
      const data = await driveDownloadJson(pf.id);
      if (Array.isArray(data.projects)) state.projects = data.projects;
    }
    if (cf) {
      const data = await driveDownloadJson(cf.id);
      if (data.categories) state.categories = data.categories;
    }
    cacheCatalog();
    renderProjects();
    if (showMsg) toast('Đã cập nhật danh sách dự án/hạng mục.');
  } catch (err) {
    if (showMsg) toast(err.message);
  }
}
function cacheCatalog() {
  try {
    localStorage.setItem('bfph-catalog', JSON.stringify(
      { projects: state.projects, categories: state.categories }));
  } catch (_) {}
}
function loadCatalogCache() {
  try {
    const c = JSON.parse(localStorage.getItem('bfph-catalog') || '{}');
    if (Array.isArray(c.projects)) state.projects = c.projects;
    if (c.categories) state.categories = c.categories;
  } catch (_) {}
}
async function xhrSendBlob(url, blob, mime, token, onProgress) {
  // Gửi byte thô trong bộ nhớ, không gửi File/Blob gắn với đĩa của iPhone.
  const bytes = await blob.arrayBuffer();
  // XMLHttpRequest gửi Blob ổn định trên iPhone hơn fetch; có tiến độ
  // và giới hạn 90 giây để không treo ở trạng thái Đang gửi.
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Content-Type', mime);
    xhr.timeout = 90000;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0 && onProgress) onProgress(e.loaded, e.total);
    };
    xhr.onload = () => {
      let j = {};
      try { j = JSON.parse(xhr.responseText || '{}'); } catch (_) {}
      if (xhr.status >= 200 && xhr.status < 300) resolve(j);
      else if (xhr.status === 401) {
        state.token = ''; state.tokenExp = 0; saveToken(); renderAuth();
        reject(new Error('Phiên Google đã hết hạn, chạm Đăng nhập để tiếp tục gửi.'));
      } else reject(new Error('Drive: ' + ((j.error && j.error.message) || `HTTP ${xhr.status}`)));
    };
    xhr.onerror = () => reject(new Error(
      'Không kết nối được Google Drive ở bước tải ảnh lên (mạng bị chặn). Kiểm tra mạng rồi bấm Gửi lại.'));
    xhr.ontimeout = () => reject(new Error(
      'Tải ảnh lên quá 90 giây không xong. Kiểm tra mạng rồi bấm Gửi lại.'));
    xhr.send(bytes);
  });
}
async function driveUpload(meta, blob, onProgress) {
  // Gửi thẳng nội dung file trước, gắn tên/thư mục/thông tin sau.
  // Tránh FormData và phiên resumable vì iPhone treo ở hai cách đó.
  const mime = meta.mimeType || blob.type || 'application/octet-stream';
  const token = await ensureToken(false);
  const created = await xhrSendBlob(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=media&fields=id',
    blob, mime, token, onProgress);
  if (!created.id) throw new Error('Drive không trả mã file sau khi tải lên, bấm Gửi lại.');
  const patch = { name: meta.name || 'file' };
  if (meta.appProperties) patch.appProperties = meta.appProperties;
  const parent = meta.parents && meta.parents[0];
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${created.id}?fields=id,name` +
    (parent ? `&addParents=${encodeURIComponent(parent)}&removeParents=root` : ''),
    {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch)
    });
  return res.json();
}
async function sha256Hex(blob) {
  try {
    if (!crypto.subtle) return '';
    const buf = await blob.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  } catch (_) { return ''; }
}
// ---------- Gửi hàng chờ ----------
async function resetStuckSending() {
  // iOS đóng/treo app giữa lúc gửi: mục 'sending' dở dang phải về chờ
  // gửi lại khi mở app, thay vì kẹt mãi. Đang gửi thật thì không đụng.
  if (state.processing) return;
  try {
    const items = await queueAll();
    for (const it of items) {
      if (it.status === 'sending') {
        it.status = 'waiting'; it.error = '';
        await queuePut(it);
      }
    }
  } catch (_) {}
}
async function resumeAutoSync() {
  // Mở app/quay lại foreground: tự gửi hàng chờ còn tồn và cập nhật
  // danh sách dự án/hạng mục nếu còn token, không cần bấm gì.
  await resetStuckSending();
  renderQueue();
  if (state.token && state.tokenExp > Date.now() + 60000) {
    refreshCatalog(false);
    processQueue();
  }
}
async function processQueue() {
  if (state.processing || !navigator.onLine) { renderQueue(); return; }
  const items = queueOrder(await queueAll().catch(() => []));
  if (!items.length) { renderQueue(); return; }
  if (!state.token || state.tokenExp <= Date.now() + 60000) {
    toast('Phiên Google đã hết hạn. Chạm Đăng nhập lại rồi bấm Gửi lại.');
    renderAuth(); renderQueue(); return;
  }
  state.processing = true;
  state.sendTotal = items.length;
  state.sendDone = 0;
  state.progress = {};
  state.sendStartedAt = Date.now();
  state.sendBytesTotal = items.reduce((sum, i) => sum + (i.kind === 'photo' ? (i.size || 0) : 0), 0);
  state.sendBytesDone = 0;
  renderQueue();
  try {
    state.step = 'tìm thư mục hộp đến';
    await ensureFolders();
    for (const item of items) {
      try {
        item.status = 'sending'; item.error = '';
        await queuePut(item); renderQueue();
        state.step = item.kind === 'record' ? 'gửi bản ghi' : 'tải ảnh lên';
        if (item.kind === 'record') {
          await driveUpload({
            name: item.fileName, parents: [state.inboxId], mimeType: 'application/json',
            appProperties: { bfType: 'record' }
          }, new Blob([JSON.stringify(item.record)], { type: 'application/json' }));
        } else {
          const m = item.meta;
          const blob = item.data
            ? new Blob([item.data], { type: item.mime || 'application/octet-stream' })
            : item.blob;
          if (!blob || !blob.size) {
            throw new Error('Ảnh chờ cũ trên điện thoại đã hỏng dữ liệu. Hãy xoá mục chờ đó và chọn lại ảnh.');
          }
          await driveUpload({
            name: item.name, parents: [state.inboxId],
            mimeType: item.mime || 'application/octet-stream',
            appProperties: {
              bfType: 'photo', bfPhotoId: m.photoId, bfProjectCode: m.projectCode,
              bfCategoryId: m.categoryId, bfCategoryName: m.categoryName.slice(0, 100),
              bfDate: m.date, bfTakenAt: m.takenAt,
              bfNote: String(m.note || '').slice(0, 100), bfHash: m.hash || ''
            }
          }, blob, (loaded, total) => {
            state.progress[item.id] = { loaded, total };
            if (!state.progressTimer) {
              state.progressTimer = setTimeout(() => { state.progressTimer = 0; renderQueue(); }, 250);
            }
          });
          state.sendBytesDone += item.size || 0;
          state.progress[item.id] = { loaded: item.size || 0, total: item.size || 1, done: true };
          // Sidecar đầy đủ metadata (note dài, tên gốc) để laptop đối chiếu.
          await driveUpload({
            name: `bf-photo-${m.photoId}.json`, parents: [state.inboxId],
            mimeType: 'application/json', appProperties: { bfType: 'photo-meta' }
          }, new Blob([JSON.stringify(Object.assign({ type: 'photo' }, m))],
            { type: 'application/json' }));
        }
        logSent(item);
        await queueDelete(item.id);
        state.sendDone += 1;
      } catch (err) {
        item.status = 'error'; item.error = err.message;
        await queuePut(item).catch(() => {});
        toast(err.message);
        break; // giữ thứ tự, thử lại khi có mạng/đăng nhập lại
      }
      renderQueue();
    }
  } catch (err) {
    toast(err.message);
  } finally {
    state.processing = false;
    renderQueue();
    if (state.sendDone > 0 && state.sendDone >= state.sendTotal) {
      toast(`Đã gửi xong ${state.sendDone} mục ✓ Laptop sẽ tự đồng bộ về.`, 5000);
    }
    state.sendDone = 0; state.sendTotal = 0;
  }
}
// ---------- Giao diện ----------
function renderAuth() {
  $('auth-status').textContent = state.token
    ? (state.email || 'Đã đăng nhập')
    : 'Chưa đăng nhập · cùng tài khoản Hộp thư';
  $('login-btn').textContent = state.token ? 'Đăng nhập lại' : 'Đăng nhập';
  $('config-warn').hidden = Boolean(state.config.clientId);
}
function selectedProject() {
  const code = $('project-select').value;
  return state.projects.find(p => p.code === code) || null;
}
function categoriesOf(code) {
  return (state.categories && state.categories[code]) || [];
}
function renderProjects() {
  const sel = $('project-select');
  const prev = sel.value || localStorage.getItem('bfph-last-project') || '';
  sel.innerHTML = state.projects.length
    ? state.projects.map(p =>
        `<option value="${p.code}">${p.code} — ${p.name}</option>`).join('')
    : '<option value="">Chưa có dự án (tạo mới ở dưới)</option>';
  if (state.projects.some(p => p.code === prev)) sel.value = prev;
  renderCategories();
}
function renderCategories() {
  const proj = selectedProject();
  const sel = $('category-select');
  const prev = sel.value || localStorage.getItem('bfph-last-category') || '';
  const cats = proj ? categoriesOf(proj.code) : [];
  sel.innerHTML = cats.length
    ? cats.map(c => `<option value="${c.id}">${c.name}</option>`).join('')
    : '<option value="">Chưa có hạng mục (thêm ở dưới)</option>';
  if (cats.some(c => c.id === prev)) sel.value = prev;
  const asel = $('assign-category');
  if (asel) {
    const aprev = asel.value;
    asel.innerHTML = cats.length
      ? cats.map(c => `<option value="${c.id}">${escapeHtmlPhone(c.name)}</option>`).join('')
      : '<option value="">Chưa có hạng mục</option>';
    if (cats.some(c => c.id === aprev)) asel.value = aprev;
    else if (sel.value) asel.value = sel.value;
  }
  try {
    if (proj) localStorage.setItem('bfph-last-project', proj.code);
    if (sel.value) localStorage.setItem('bfph-last-category', sel.value);
  } catch (_) {}
  if (state.staged.length) renderStaged();
}
function sentLog() {
  try { return JSON.parse(localStorage.getItem('bfph-sent-log') || '[]'); }
  catch (_) { return []; }
}
function logSent(item) {
  if (!item || item.kind !== 'photo') return;
  const m = item.meta || {};
  const log = sentLog();
  log.unshift({ name: item.name, projectCode: m.projectCode, projectName: m.projectName,
    categoryName: m.categoryName, date: m.date, sentAt: Date.now(),
    batchId: item.batchId || m.batchId || '' });
  try { localStorage.setItem('bfph-sent-log', JSON.stringify(log.slice(0, 100))); } catch (_) {}
}
function sentBatches(log) {
  const batches = new Map();
  for (const x of log) {
    const d = new Date(x.sentAt);
    const key = x.batchId || `legacy-${x.projectCode}-${d.getFullYear()}${d.getMonth()}${d.getDate()}${d.getHours()}${d.getMinutes()}`;
    if (!batches.has(key)) batches.set(key, { key, sentAt: x.sentAt, projectCode: x.projectCode, projectName: x.projectName || '', photos: [] });
    const b = batches.get(key);
    b.photos.push(x);
    if (x.sentAt > b.sentAt) b.sentAt = x.sentAt;
  }
  return Array.from(batches.values()).sort((a, b) => b.sentAt - a.sentAt);
}
function renderSent() {
  const log = sentLog();
  const today = new Date().toDateString();
  const todayCount = log.filter(x => new Date(x.sentAt).toDateString() === today).length;
  $('sent-summary').textContent = log.length ? `${log.length} ảnh · hôm nay ${todayCount}` : 'Chưa gửi ảnh nào';
  const batches = sentBatches(log.slice(0, 100));
  const dayLabel = (ts) => {
    const d = new Date(ts); const now = new Date();
    const y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === now.toDateString()) return 'Hôm nay · ' + d.toLocaleDateString('vi-VN');
    if (d.toDateString() === y.toDateString()) return 'Hôm qua · ' + d.toLocaleDateString('vi-VN');
    return d.toLocaleDateString('vi-VN');
  };
  let html = ''; let lastDay = ''; const perDay = {};
  for (const b of batches) {
    const day = dayLabel(b.sentAt);
    perDay[day] = (perDay[day] || 0) + 1;
    if (day !== lastDay) { html += `<div class="sent-day">${day}</div>`; lastDay = day; }
    const cats = {};
    b.photos.forEach(x => { cats[x.categoryName || 'Khác'] = (cats[x.categoryName || 'Khác'] || 0) + 1; });
    const t = new Date(b.sentAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
    const chips = Object.entries(cats).map(([n, c]) =>
      `<span class="chip">${escapeHtmlPhone(n)} · ${c} ảnh</span>`).join('');
    const photos = b.photos.map(x => {
      const d = String(x.date || '').split('-').reverse().join('/');
      return `<span>✓ ${escapeHtmlPhone(x.name)} → ${escapeHtmlPhone(x.categoryName || '')} → ${d}</span>`;
    }).join('');
    html += `<div class="batch" data-batch="${escapeHtmlPhone(b.key)}">
      <div class="batch-top"><b>Đợt ${perDay[day]} · ${t}</b><span class="batch-count">${b.photos.length} ảnh ✓</span></div>
      <div class="batch-proj">${escapeHtmlPhone(b.projectCode || '')}${b.projectName ? ' — ' + escapeHtmlPhone(b.projectName) : ''}</div>
      <div class="chips">${chips}</div>
      <div class="batch-photos" hidden>${photos}</div>
    </div>`;
  }
  $('sent-list').innerHTML = html || '<p class="muted">Chưa có lịch sử gửi.</p>';
}
async function renderQueue() {
  const items = await queueAll().catch(() => []);
  const sum = queueSummary(items);
  const title = $('queue-title');
  if (state.processing && sum.total) {
    const cur = Math.min(state.sendDone + 1, state.sendTotal || sum.total);
    title.textContent = `Đang gửi ${cur}/${state.sendTotal || sum.total}`;
    const loadedNow = Object.values(state.progress).reduce((a, p) => a + (p.done ? 0 : (p.loaded || 0)), 0);
    const sentBytes = state.sendBytesDone + loadedNow;
    const pct = state.sendBytesTotal ? Math.min(100, Math.round(sentBytes * 100 / state.sendBytesTotal)) : 0;
    let eta = '';
    const elapsed = (Date.now() - state.sendStartedAt) / 1000;
    if (sentBytes > 0 && elapsed > 2 && state.sendBytesTotal > sentBytes) {
      const remain = Math.round((state.sendBytesTotal - sentBytes) / (sentBytes / elapsed));
      eta = ` · còn khoảng ${remain >= 60 ? Math.round(remain / 60) + ' phút' : remain + ' giây'}`;
    }
    $('queue-summary').textContent = `Tổng ${pct}%${eta} · giữ app mở tới khi xong`;
  } else {
    title.textContent = 'Hàng chờ gửi';
    $('queue-summary').textContent = sum.total
      ? `${sum.photos} ảnh${sum.total - sum.photos ? ` + ${sum.total - sum.photos} bản ghi` : ''} đang chờ (${(sum.bytes / 1048576).toFixed(1)} MB)${navigator.onLine ? '' : ' · đang mất mạng'}`
      : 'Không có ảnh nào đang chờ.';
  }
  $('queue-list').innerHTML = items.map(it => {
    const label = it.kind === 'record'
      ? (it.record.type === 'project'
          ? `Dự án mới: ${it.record.project.code} — ${it.record.project.name}`
          : `Hạng mục mới: ${it.record.category.name}`)
      : `${it.name} · ${it.meta.projectCode} → ${it.meta.categoryName}`;
    const pr = state.progress[it.id];
    const pct = pr && pr.total ? Math.min(100, Math.round(pr.loaded * 100 / pr.total)) : (it.status === 'sending' ? 0 : 0);
    const st = it.status === 'error' ? 'Lỗi, sẽ thử lại'
      : it.status === 'sending' ? `${pct}%` : 'Đang chờ';
    const mb = it.kind === 'photo'
      ? `${pr ? (pr.loaded / 1048576).toFixed(1) + ' / ' : ''}${((it.size || 0) / 1048576).toFixed(1)} MB`
      : '';
    return `<li><div class="q-top"><span class="q-label">${escapeHtmlPhone(label)}${it.error ? `<br><small>${escapeHtmlPhone(it.error)}</small>` : ''}</span><span class="st${it.status === 'error' ? ' err' : ''}">${st}</span><button type="button" class="queue-del" data-id="${it.id}" aria-label="Xoá mục chờ">✕</button></div><div class="progress"><i style="width:${it.status === 'sending' ? pct : 0}%"></i></div>${mb ? `<div class="q-meta">${mb}</div>` : ''}</li>`;
  }).join('');
  renderSent();
}
async function heicToJpegBytes(file) {
  // Windows không xem trước được HEIC của iPhone, nên chuyển sang JPG
  // ngay trên điện thoại. Dùng thẻ <img> của Safari giải mã HEIC
  // (createImageBitmap trên iOS không đọc được HEIC).
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
    canvas.getContext('2d').drawImage(img, 0, 0);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
    const b64 = dataUrl.split(',')[1] || '';
    if (!b64) throw new Error('canvas trống');
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  } finally { URL.revokeObjectURL(url); }
}
function escapeHtmlPhone(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function renderStaged() {
  const box = $('staging');
  const n = state.staged.length;
  box.hidden = !n;
  $('staging-title').textContent = `Ảnh & video sắp gửi (${n})`;
  $('send-staged').textContent = n ? `Gửi ${n} mục` : 'Gửi';
  const selCount = state.staged.filter(it => it.selected).length;
  $('selected-count').textContent = `Đã chọn ${selCount}`;
  const defCat = categoriesOf(selectedProject() ? selectedProject().code : '')
    .find(c => c.id === $('category-select').value);
  $('staging-list').innerHTML = state.staged.map(it => `
    <div class="staged${it.selected ? ' selected' : ''}" data-id="${it.id}">
      ${it.isVideo ? `<video src="${it.previewUrl}" muted playsinline preload="metadata"></video><span class="vid-chip">🎥 VIDEO</span>` : `<img src="${it.previewUrl}" alt="">`}
      <span class="check">✓</span>
      <span class="cat-chip">${escapeHtmlPhone(it.categoryName || (defCat ? defCat.name : ''))}</span>
      <button type="button" class="staged-del" data-id="${it.id}" aria-label="Xoá ảnh này">✕</button>
    </div>`).join('');
}
async function addPhotos(files) {
  // Chụp/chọn chỉ đưa vào khu Ảnh sắp gửi để chọn lọc, chưa gửi ngay.
  // Chụp thêm cộng dồn, giữ các ảnh đã chọn trước đó.
  let added = 0;
  for (const file of Array.from(files || [])) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const isVideo = (file.type && file.type.startsWith('video/')) ||
      ['mp4', 'mov', 'm4v', 'webm'].includes(ext);
    const okType = isVideo || (file.type && file.type.startsWith('image/')) ||
      ['heic', 'heif', 'jpg', 'jpeg', 'png', 'webp', 'gif'].includes(ext);
    if (!okType) continue;
    const maxBytes = isVideo ? 500 * 1024 * 1024 : 50 * 1024 * 1024;
    if (file.size > maxBytes) { toast(`${isVideo ? 'Video' : 'Ảnh'} ${file.name} vượt quá ${isVideo ? 500 : 50} MB.`); continue; }
    let data = await file.arrayBuffer();
    let name = file.name;
    let mime = file.type || '';
    if (ext === 'heic' || ext === 'heif' || /heic|heif/.test(mime)) {
      try {
        data = await heicToJpegBytes(file);
        name = file.name.replace(/\.[^.]+$/, '') + '.jpg';
        mime = 'image/jpeg';
      } catch (err) { toast('Không chuyển được ảnh HEIC sang JPG: ' + err.message); }
    }
    state.staged.push({
      id: uid(), name, mime: mime || (isVideo ? 'video/mp4' : 'image/jpeg'), data, isVideo,
      size: data.byteLength, lastModified: file.lastModified || Date.now(),
      previewUrl: URL.createObjectURL(new Blob([data], { type: mime || (isVideo ? 'video/mp4' : 'image/jpeg') })),
      selected: false, categoryId: '', categoryName: ''
    });
    added += 1;
  }
  if (added) toast(`Đã chọn ${state.staged.length} mục. Xem lại rồi bấm Gửi ${state.staged.length} mục.`);
  renderStaged();
}
async function sendStaged() {
  const proj = selectedProject();
  const catId = $('category-select').value;
  const cat = categoriesOf(proj ? proj.code : '').find(c => c.id === catId);
  if (!state.staged.length) return;
  if (!proj || !cat) { toast('Hãy chọn dự án và hạng mục trước khi gửi.'); return; }
  const note = $('note').value.trim();
  const batchId = uid();
  const items = state.staged.splice(0, state.staged.length);
  let added = 0;
  for (const it of items) {
    const parts = dateParts(it.lastModified || Date.now());
    const photoId = uid();
    await queuePut({
      id: photoId, kind: 'photo', name: it.name, mime: it.mime, batchId,
      size: it.size, data: it.data, status: 'waiting', error: '',
      createdAt: Date.now() + added,
      meta: {
        photoId, projectCode: proj.code, projectName: proj.name,
        categoryId: it.categoryId || cat.id, categoryName: it.categoryName || cat.name, batchId,
        date: parts.date, takenAt: parts.iso, note,
        source: 'phone',
        hash: await sha256Hex(new Blob([it.data], { type: it.mime })),
        originalName: it.name
      }
    });
    try { URL.revokeObjectURL(it.previewUrl); } catch (_) {}
    added += 1;
  }
  renderStaged();
  toast(`Đã xếp hàng ${added} mục (${proj.code}). Đang gửi…`);
  renderQueue();
  processQueue();
}
// Quay video ngay trong app, khóa độ phân giải 1080p (1920x1080).
// Máy/trình duyệt không hỗ trợ quay trong app thì mở máy quay gốc của iPhone.
let recStream = null, recRecorder = null, recChunks = [], recTimer = null, recStart = 0;
async function openRecorder() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
    toast('Máy này chưa quay trong app được, mở máy quay gốc — hãy chọn 1080p trong Cài đặt máy ảnh.');
    $('video-input').click(); return;
  }
  try {
    recStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1920, max: 1920 }, height: { ideal: 1080, max: 1080 } },
      audio: true
    });
  } catch (err) {
    toast('Không mở được máy quay: ' + err.message + '. Mở máy quay gốc thay thế.');
    $('video-input').click(); return;
  }
  const track = recStream.getVideoTracks()[0];
  const st = track && track.getSettings ? track.getSettings() : {};
  $('rec-res').textContent = (st.width && st.height) ? `${st.width}×${st.height}` : '1080p';
  $('rec-preview').srcObject = recStream;
  $('rec-time').textContent = '00:00';
  $('recorder').hidden = false;
}
function closeRecorder() {
  if (recRecorder && recRecorder.state !== 'inactive') { try { recRecorder.stop(); } catch (_) {} }
  recRecorder = null; recChunks = [];
  if (recTimer) { clearInterval(recTimer); recTimer = null; }
  if (recStream) { recStream.getTracks().forEach(t => { try { t.stop(); } catch (_) {} }); recStream = null; }
  $('rec-preview').srcObject = null;
  $('recorder').hidden = true;
  $('recorder').classList.remove('recording');
}
function toggleRecording() {
  if (recRecorder && recRecorder.state === 'recording') { recRecorder.stop(); return; }
  if (!recStream) return;
  const mime = ['video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm']
    .find(m => { try { return MediaRecorder.isTypeSupported(m); } catch (_) { return false; } }) || '';
  recChunks = [];
  recRecorder = new MediaRecorder(recStream, mime ? { mimeType: mime, videoBitsPerSecond: 8000000 } : { videoBitsPerSecond: 8000000 });
  recRecorder.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
  recRecorder.onstop = () => {
    const type = (recRecorder && recRecorder.mimeType) || mime || 'video/mp4';
    const ext = type.includes('webm') ? 'webm' : 'mp4';
    const blob = new Blob(recChunks, { type });
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const file = new File([blob], `VID_${stamp}.${ext}`, { type, lastModified: Date.now() });
    closeRecorder();
    addPhotos([file]);
  };
  recRecorder.start(1000);
  recStart = Date.now();
  $('recorder').classList.add('recording');
  recTimer = setInterval(() => {
    const sec = Math.floor((Date.now() - recStart) / 1000);
    $('rec-time').textContent = String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
  }, 500);
}

function bind() {
  $('save-client-id').addEventListener('click', () => {
    const value = $('client-id-input').value.trim();
    if (!/\.apps\.googleusercontent\.com$/.test(value)) {
      toast('Web Client ID phải có dạng …apps.googleusercontent.com');
      return;
    }
    state.config.clientId = value;
    saveConfig(state.config);
    renderAuth();
    toast('Đã lưu Web Client ID. Giờ chạm Đăng nhập.');
  });
  $('login-btn').addEventListener('click', async () => {
    try {
      await requestToken(true);
      try {
        const res = await driveFetch('https://www.googleapis.com/oauth2/v3/userinfo');
        const j = await res.json();
        state.email = j.email || ''; saveToken();
      } catch (_) {}
      renderAuth();
      toast('Đã đăng nhập Google.');
      await refreshCatalog(false);
      processQueue();
    } catch (err) { toast(err.message); }
  });
  $('project-select').addEventListener('change', renderCategories);
  $('category-select').addEventListener('change', renderCategories);
  $('toggle-project').addEventListener('click', () => {
    $('project-form').hidden = !$('project-form').hidden;
  });
  $('project-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const proj = {
      code: $('np-code').value.trim().toUpperCase().slice(0, 40),
      name: $('np-name').value.trim().slice(0, 200),
      investor: $('np-investor').value.trim(), location: $('np-location').value.trim(),
      status: 'Đang triển khai', year: new Date().getFullYear(), icon: '🏗️'
    };
    if (!proj.code || !proj.name) return;
    if (state.projects.some(p => p.code.toLowerCase() === proj.code.toLowerCase())) {
      toast(`Mã dự án ${proj.code} đã có.`); return;
    }
    state.projects.push(proj);
    if (!state.categories[proj.code]) state.categories[proj.code] = [];
    cacheCatalog(); renderProjects();
    $('project-select').value = proj.code; renderCategories();
    await queuePut({
      id: uid(), kind: 'record', fileName: `bf-record-project-${uid()}.json`,
      record: { type: 'project', project: proj },
      status: 'waiting', error: '', createdAt: Date.now()
    });
    $('project-form').hidden = true;
    toast(`Đã tạo dự án ${proj.code}, sẽ đồng bộ về laptop.`);
    renderQueue(); processQueue();
  });
  $('toggle-category').addEventListener('click', () => {
    $('category-form').hidden = !$('category-form').hidden;
    if (!$('category-form').hidden) $('new-category').focus();
  });
  $('add-category').addEventListener('click', async () => {
    const proj = selectedProject();
    const name = $('new-category').value.trim().slice(0, 80);
    if (!proj || !name) { toast('Hãy chọn dự án và nhập tên hạng mục.'); return; }
    const cats = categoriesOf(proj.code);
    let cat = cats.find(c => c.name.toLowerCase() === name.toLowerCase());
    if (!cat) {
      cat = { id: 'cat-' + slug(name) + '-' + uid().slice(0, 8), name };
      if (!state.categories[proj.code]) state.categories[proj.code] = [];
      state.categories[proj.code].push(cat);
      cacheCatalog();
      await queuePut({
        id: uid(), kind: 'record', fileName: `bf-record-category-${uid()}.json`,
        record: { type: 'category', projectCode: proj.code, category: cat },
        status: 'waiting', error: '', createdAt: Date.now()
      });
    }
    renderCategories();
    $('category-select').value = cat.id;
    $('new-category').value = '';
    $('category-form').hidden = true;
    toast(`Hạng mục: ${cat.name}`);
    renderQueue(); processQueue();
  });
  $('camera-input').addEventListener('change', (e) => { const n=e.target.files.length; addPhotos(e.target.files); e.target.value=''; if(n) setTimeout(()=>$('camera-input').click(),350); });
  $('gallery-input').addEventListener('change', (e) => { addPhotos(e.target.files); e.target.value = ''; });
  $('video-input').addEventListener('change', (e) => { addPhotos(e.target.files); e.target.value = ''; });
  $('record-btn').addEventListener('click', openRecorder);
  $('rec-cancel').addEventListener('click', closeRecorder);
  $('rec-toggle').addEventListener('click', toggleRecording);
  $('retry-btn').addEventListener('click', processQueue);
  $('toggle-history').addEventListener('click', () => { const l=$('sent-list'); l.hidden=!l.hidden; $('toggle-history').textContent=l.hidden?'Chi tiết lịch sử gửi ▸':'Chi tiết lịch sử gửi ▾'; });
  $('sent-list').addEventListener('click', (e) => {
    const batch = e.target.closest('.batch');
    if (!batch) return;
    const photos = batch.querySelector('.batch-photos');
    if (photos) photos.hidden = !photos.hidden;
  });
  $('assign-btn').addEventListener('click', () => {
    const proj = selectedProject();
    const cat = categoriesOf(proj ? proj.code : []).find(c => c.id === $('assign-category').value);
    const chosen = state.staged.filter(it => it.selected);
    if (!cat || !chosen.length) { toast('Chạm chọn ảnh rồi chọn hạng mục để gán.'); return; }
    chosen.forEach(it => { it.categoryId = cat.id; it.categoryName = cat.name; it.selected = false; });
    toast(`Đã gán ${chosen.length} ảnh vào ${cat.name}.`);
    renderStaged();
  });
  $('send-staged').addEventListener('click', sendStaged);
  $('clear-staged').addEventListener('click', () => {
    state.staged.forEach(it => { try { URL.revokeObjectURL(it.previewUrl); } catch (_) {} });
    state.staged = [];
    renderStaged();
  });
  $('staging-list').addEventListener('click', (e) => {
    const btn = e.target.closest('.staged-del');
    if (btn) {
      e.stopPropagation();
      const idx = state.staged.findIndex(it => it.id === btn.dataset.id);
      if (idx >= 0) {
        try { URL.revokeObjectURL(state.staged[idx].previewUrl); } catch (_) {}
        state.staged.splice(idx, 1);
        renderStaged();
      }
      return;
    }
    const cell = e.target.closest('.staged');
    if (!cell) return;
    const it = state.staged.find(x => x.id === cell.dataset.id);
    if (it) { it.selected = !it.selected; renderStaged(); }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resumeAutoSync();
  });
  window.addEventListener('pageshow', () => { resumeAutoSync(); });
  $('queue-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('.queue-del');
    if (!btn) return;
    await queueDelete(btn.dataset.id).catch(() => {});
    renderQueue();
  });
  $('refresh-btn').addEventListener('click', () => refreshCatalog(true));
  window.addEventListener('online', () => { renderNet(); processQueue(); });
  window.addEventListener('offline', renderNet);
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstall = e;
    $('install-box').hidden = isStandalone();
    $('install-btn').hidden = false;
    $('install-text').innerHTML = 'Chạm <b>Cài ứng dụng</b> để thêm Ảnh thi công vào màn hình chính (chỉ một lần).';
  });
  $('install-btn').addEventListener('click', async () => {
    if (!state.deferredInstall) return;
    state.deferredInstall.prompt();
    await state.deferredInstall.userChoice.catch(() => {});
    state.deferredInstall = null;
    $('install-box').hidden = true;
  });
}
function renderNet() {
  $('net-status').textContent = navigator.onLine ? '' : 'Mất mạng — cứ chụp, ảnh xếp hàng trong máy.';
  $('net-status').hidden = navigator.onLine;
}
async function init() {
  parseOAuthReturn();
  loadToken();
  loadCatalogCache();
  bind();
  renderAuth(); renderProjects(); renderNet(); renderQueue();
  if (!isStandalone()) $('install-box').hidden = false;
  if (isIOS() && !isStandalone()) {
    $('install-text').innerHTML =
      'Trên iPhone: quét mã QR, chờ trang tải xong trong <b>Safari</b> → chạm <b>Chia sẻ</b> (hình vuông có mũi tên lên) → <b>Thêm vào MH chính</b> → <b>Thêm</b>. Sau đó mở biểu tượng <b>Ảnh thi công</b> như một ứng dụng, không cần quét mã lại.';
  }
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (_) {}
  // Không dùng service worker: WebKit trên iPhone có lỗi gửi file rỗng/
  // treo khi trang bị service worker điều khiển (laptop Chrome không bị).
  // Gỡ bản đã cài trước đây và xoá cache cũ để điện thoại chạy bản mới.
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations()
      .then(regs => regs.forEach(r => r.unregister())).catch(() => {});
  }
  if (window.caches) {
    caches.keys().then(keys => keys.forEach(k => caches.delete(k))).catch(() => {});
  }
  resumeAutoSync();
}
document.addEventListener('DOMContentLoaded', init);
if (typeof module !== 'undefined') module.exports = { queueOrder, queueSummary, slug, dateParts };
