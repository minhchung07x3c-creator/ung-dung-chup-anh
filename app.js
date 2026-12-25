'use strict';
/* Ảnh thi công PWA (iPhone là chính): cài một lần lên màn hình chính,
   đăng nhập Google một lần, chụp theo Dự án → Hạng mục, ảnh xếp hàng
   IndexedDB khi mất mạng và tự gửi lên Google Drive khi có mạng. */
const $ = (id) => document.getElementById(id);
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const DEFAULT_WORKER_URL = 'https://anh-thi-cong-auth.minhchung07x3c.workers.dev';
const state = {
  config: loadConfig(),
  token: '', tokenExp: 0, email: '',
  projects: [], categories: {},
  rootId: '', inboxId: '',
  processing: false, deferredInstall: null, step: '', staged: [], sendTotal: 0, sendDone: 0,
  progress: {}, sendStartedAt: 0, sendBytesTotal: 0, sendBytesDone: 0, progressTimer: 0,
  retryTimer: 0, draftsRestored: false, tab: 'capture', batchItems: [], doneRows: [],
  speedSamples: [], sendState: '', currentItemSize: 0, historyOpened: false,
  historyView: 'grid', historyFilter: '', lastSendBps: 0,
  bfItems: [], bfLoaded: false, bfLoading: false, bfError: '',
  bfProjectFilter: '', bfCategoryFilter: '', bfWaitingOnly: false,
  historyDriveItems: null, historyLoading: false, historyError: '',
  historyStale: false
};
const RESUMABLE_THRESHOLD = 8 * 1024 * 1024;
const UPLOAD_CHUNK = 4 * 1024 * 1024; // bội số 256KB theo chuẩn Drive resumable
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
  const fromCookie = readConfigCookie();
  if (!saved.clientId) {
    saved = { clientId: fromCookie.clientId || '', folder: saved.folder || fromCookie.folder || '',
      workerUrl: saved.workerUrl || fromCookie.workerUrl || '' };
  }
  const cfg = {
    clientId: q.get('clientId') || saved.clientId || '',
    folder: q.get('folder') || saved.folder || 'BuildFlow Ảnh thi công',
    workerUrl: (q.get('worker') || saved.workerUrl || fromCookie.workerUrl || DEFAULT_WORKER_URL).replace(/\/+$/, '')
  };
  if (cfg.clientId || cfg.workerUrl) saveConfig(cfg);
  return cfg;
}
function toast(msg, keepMs, action) {
  const live = $('toast');
  if (live) live.textContent = msg || '';
  const stack = $('toast-stack');
  if (!stack || !msg) return;
  // v51 (anh chốt): chỉ MỘT dòng thông báo tại một thời điểm. Thông báo
  // mới thay dòng cũ tại chỗ (Đang lưu... -> ✓ Đã lưu...), không bao giờ
  // xếp chồng hai dòng che đáy màn hình.
  [...stack.children].forEach(el => el.remove());
  const el = document.createElement('div');
  el.className = 'toast-item'; el.dataset.msg = msg;
  const text = document.createElement('span');
  text.textContent = msg;
  el.appendChild(text);
  let timer = 0;
  const dismiss = () => { if (timer) clearTimeout(timer); el.remove(); };
  if (action && action.label && typeof action.fn === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'toast-undo'; btn.textContent = action.label;
    btn.addEventListener('click', () => { dismiss(); action.fn(); });
    el.appendChild(btn);
  }
  // v42: dấu × đóng toast, vùng bấm 44px như mọi modal/sheet.
  const x = document.createElement('button');
  x.type = 'button'; x.className = 'toast-close'; x.textContent = '✕';
  x.setAttribute('aria-label', 'Đóng thông báo');
  x.addEventListener('click', dismiss);
  el.appendChild(x);
  stack.appendChild(el);
  timer = setTimeout(dismiss, keepMs || 6000);
  return dismiss;
}
function dismissToast(msg) {
  const stack = $('toast-stack');
  if (!stack) return;
  [...stack.children].forEach(el => { if (el.dataset.msg === msg) el.remove(); });
}
// Hộp thoại giữa màn hình khi đăng nhập xong: tự tắt sau vài giây,
// bấm vào tắt ngay, không bao giờ kẹt lại.
function showLoginSuccessDialog() {
  const old = document.getElementById('login-success-dialog');
  if (old) old.remove();
  const wrap = document.createElement('div');
  wrap.id = 'login-success-dialog';
  wrap.setAttribute('role', 'status');
  wrap.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;pointer-events:none;padding:24px;box-sizing:border-box';
  const card = document.createElement('div');
  card.style.cssText = 'position:relative;pointer-events:auto;display:flex;flex-direction:column;align-items:center;gap:10px;padding:26px 34px;border-radius:24px;background:rgba(255,255,255,.82);backdrop-filter:blur(18px) saturate(1.4);-webkit-backdrop-filter:blur(18px) saturate(1.4);box-shadow:0 18px 50px rgba(15,23,42,.22);border:1px solid rgba(255,255,255,.7);text-align:center;transition:opacity .35s ease,transform .35s ease';
  card.innerHTML = '<span style="display:flex;align-items:center;justify-content:center;width:56px;height:56px;border-radius:50%;background:linear-gradient(135deg,#22c55e,#16a34a);color:#fff;font-size:30px;font-weight:700;line-height:1">✓</span>' +
    '<span style="font-size:19px;font-weight:700;color:#0f172a">Đăng nhập thành công</span>';
  wrap.appendChild(card);
  document.body.appendChild(wrap);
  let gone = false;
  const close = () => {
    if (gone) return; gone = true;
    card.style.opacity = '0'; card.style.transform = 'scale(.94)';
    setTimeout(() => wrap.remove(), 380);
  };
  // v42: dấu × đóng rõ, vùng bấm 44px, nhất quán toàn app.
  const x = document.createElement('button');
  x.type = 'button'; x.textContent = '✕';
  x.setAttribute('aria-label', 'Đóng');
  x.style.cssText = 'position:absolute;top:2px;right:2px;width:44px;height:44px;border:0;border-radius:50%;background:rgba(15,23,42,.08);color:#334155;font-size:20px;font-weight:800;line-height:1;cursor:pointer;display:grid;place-items:center;padding:0';
  x.addEventListener('click', (e) => { e.stopPropagation(); close(); });
  card.appendChild(x);
  card.addEventListener('click', close);
  setTimeout(close, 2800);
}
// ---------- Icon nét trần (v28): C1 nét màu nền sáng, C3 nét sáng nền tối ----------
// Không ô nền, không khối 3D; màu + phát sáng do CSS theo theme quyết định.
function lineIcon(kind) {
  const paths = {
    tray: '<path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3M12 16V4m0 0-4 4m4-4 4 4"/>',
    offline: '<path d="M5 12.5a10 10 0 0 1 14 0M8 16a5.5 5.5 0 0 1 8 0"/><circle cx="12" cy="19" r="1" fill="currentColor" stroke="none"/><path d="M4 4l16 16"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 5 5"/>',
    history: '<path d="M4.5 9a8.5 8.5 0 1 1-1 6"/><path d="M4 4v5h5M12 8v4.5l3 2"/>',
    storage: '<ellipse cx="12" cy="5.5" rx="7" ry="2.8"/><path d="M5 5.5v13c0 1.6 3.1 2.8 7 2.8s7-1.2 7-2.8v-13M5 12c0 1.6 3.1 2.8 7 2.8s7-1.2 7-2.8"/>',
    check: '<circle cx="12" cy="12" r="8.5"/><path d="m8.3 12.4 2.5 2.5 5-5.4"/>',
    photo: '<rect x="3.5" y="5.5" width="17" height="13" rx="2.5"/><circle cx="9" cy="10" r="1.7"/><path d="m4.5 17 4.5-4.5 3 3 3-3 4.5 4.5"/>',
    video: '<rect x="3" y="6" width="13" height="12" rx="2.5"/><path d="m16 10.5 5-3v9l-5-3"/>',
    gallery: '<rect x="7" y="7" width="13" height="13" rx="2.5"/><path d="M4 16V6.5A2.5 2.5 0 0 1 6.5 4H16"/><circle cx="11.5" cy="11.5" r="1.5"/><path d="m8 18 3.5-3.5 2.5 2.5 2-2 3 3"/>',
    send: '<path d="M21 3 10.5 13.5M21 3l-6.8 18-3.7-7.5L3 9.8 21 3Z"/>',
    pause: '<path d="M8 5v14M16 5v14"/>',
    play: '<path d="M8 5.5v13l11-6.5z"/>',
    camera: '<path d="M4 8h3l2-2.5h6L17 8h3a1 1 0 0 1 1 1v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13.5" r="3.4"/>',
    queue: '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="4" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="18" r="1" fill="currentColor" stroke="none"/>',
    bridge: '<path d="M3 18h18M5 18v-4M19 18v-4M5 14c4.5-5 9.5-5 14 0M9 11.2V18M12 10.2V18M15 11.2V18"/>',
    audio: '<path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/>',
    quality: '<rect x="3" y="6" width="18" height="12" rx="2.5"/><path d="M7 6v12M17 6v12M3 10h4M3 14h4M17 10h4M17 14h4"/>',
    alert: '<path d="M12 4 2.8 20h18.4L12 4ZM12 10v4.5"/><circle cx="12" cy="17.2" r=".9" fill="currentColor" stroke="none"/>'
  };
  return `<span class="line-icon icon-${kind}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round">${paths[kind] || paths.tray}</svg></span>`;
}
function formatDuration(sec) {
  const n = Math.round(Number(sec) || 0);
  if (!n) return '';
  return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0');
}
// Nút thùng rác nắp bật mở, phỏng Lucian UX/UI Prompt #470
// MIT License (c) 2026 Seokwoooo - https://lucianlabs.dev/uxui-prompt/#470
function trashIcon() {
  return '<svg class="trash-icon" viewBox="0 0 18 18" aria-hidden="true">' +
    '<path class="trash-lid" d="M2.5 4.5h13M7 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5"/>' +
    '<path d="M4 6.5l.8 8.2A1.5 1.5 0 0 0 6.3 16h5.4a1.5 1.5 0 0 0 1.5-1.3L14 6.5M7.5 9v4M10.5 9v4"/></svg>';
}
// ---------- Xoá có hoàn tác 5 giây (kiểu Lucian #470) ----------
// Dữ liệu CHỈ xoá thật khi hết 5 giây; hoàn tác khôi phục nguyên trạng.
// Xoá mục thứ hai khi đang đếm ngược: chốt xoá mục trước rồi đếm mục mới.
const DELETE_UNDO_MS = 5000;
function createDeleteUndoManager(opts) {
  const o = opts || {};
  const delay = o.delay || DELETE_UNDO_MS;
  const setTimer = o.setTimer || ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer || ((t) => clearTimeout(t));
  const onChange = o.onChange || (() => {});
  let slot = null;
  let timer = 0;
  async function commitSlot() {
    if (!slot) return false;
    const entry = slot;
    slot = null;
    if (timer) clearTimer(timer);
    timer = 0;
    onChange(null);
    try { await entry.commit(); }
    catch (err) { toast('Chưa xoá được: ' + ((err && err.message) || err), 9000); }
    return true;
  }
  async function start(entry) {
    await commitSlot();
    slot = entry;
    entry.deadline = Date.now() + delay;
    timer = setTimer(() => { commitSlot().catch(() => {}); }, delay);
    onChange(entry);
    return entry;
  }
  async function undo() {
    if (!slot) return false;
    const entry = slot;
    slot = null;
    if (timer) clearTimer(timer);
    timer = 0;
    onChange(null);
    try { await entry.restore(); }
    catch (err) { toast('Chưa hoàn tác được: ' + ((err && err.message) || err), 9000); }
    return true;
  }
  return { start, undo, commitSlot, current: () => slot };
}
let pendingDelete = null;
let deleteUndoRaf = 0;
function renderDeleteUndoPill(entry) {
  pendingDelete = entry || null;
  const pill = $('delete-undo');
  if (!pill) return;
  if (deleteUndoRaf) cancelAnimationFrame(deleteUndoRaf);
  deleteUndoRaf = 0;
  if (!entry) { pill.hidden = true; pill.classList.remove('show'); return; }
  pill.hidden = false;
  requestAnimationFrame(() => pill.classList.add('show'));
  const fg = $('delete-undo-fg');
  const num = $('delete-undo-num');
  const circumference = 2 * Math.PI * 10;
  const countStep = () => {
    if (pendingDelete !== entry) return;
    const left = Math.max(0, entry.deadline - Date.now());
    if (fg) fg.style.strokeDasharray = (circumference * left / DELETE_UNDO_MS).toFixed(2) + ' ' + circumference.toFixed(2);
    if (num) num.textContent = String(Math.max(1, Math.ceil(left / 1000)));
    if (left > 0) deleteUndoRaf = requestAnimationFrame(countStep);
  };
  countStep();
}
const deleteUndoManager = createDeleteUndoManager({ onChange: renderDeleteUndoPill });
function isPendingDelete(kind, id) {
  return Boolean(pendingDelete && pendingDelete.kind === kind &&
    pendingDelete.ids.includes(id));
}
function prefersReducedMotion() {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
  catch (_) { return false; }
}
// Hàng/thẻ trượt trái + mờ + khép chiều cao; hoàn tác giữa chừng thì
// gỡ lớp hiệu ứng, mục trở lại nguyên chỗ.
function animateDeleteLeaving(els) {
  const list = (els || []).filter(Boolean);
  if (!list.length || prefersReducedMotion()) return Promise.resolve();
  list.forEach(el => {
    if (el.matches && el.matches('#queue-list li')) {
      el.style.height = el.offsetHeight + 'px';
    }
    el.classList.add('delete-leaving');
  });
  requestAnimationFrame(() => requestAnimationFrame(() => {
    list.forEach(el => {
      if (el.matches && el.matches('#queue-list li')) {
        el.style.height = '0px';
        el.style.paddingTop = '0px';
        el.style.paddingBottom = '0px';
        el.style.marginBottom = '0px';
        el.style.borderWidth = '0px';
      }
    });
  }));
  return new Promise(resolve => setTimeout(resolve, 450));
}
function cancelDeleteLeaving(els) {
  (els || []).filter(Boolean).forEach(el => {
    el.classList.remove('delete-leaving');
    el.style.height = '';
    el.style.paddingTop = '';
    el.style.paddingBottom = '';
    el.style.marginBottom = '';
    el.style.borderWidth = '';
    el.style.transform = '';
  });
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
// ---------- IndexedDB: hàng chờ + nháp + quay dở + phiên gửi ----------
// Nâng DB lên version 2, GIỮ NGUYÊN store 'items' (hàng chờ cũ không mất).
// drafts: dữ liệu file nháp; draftMeta: thông tin nháp (ghi rẻ khi chọn/gán);
// recordings/recChunks: phiên quay + từng chunk video đang quay;
// uploads: trạng thái gửi nhỏ gọn (session URI, tiến độ, hẹn thử lại) để
// không phải ghi lại cả file lớn mỗi lần cập nhật tiến độ.
let idbPromise = null;
function idb() {
  if (idbPromise) return idbPromise;
  idbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open('bf-photos-queue', 4);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const store of ['items', 'drafts', 'draftMeta', 'recordings', 'recChunks', 'uploads', 'queueData', 'meta']) {
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { idbPromise = null; reject(req.error); };
    req.onblocked = () => {
      idbPromise = null;
      reject(new Error('Bộ nhớ app đang bị một tab/cửa sổ cũ giữ. Đóng các tab app cũ rồi mở lại.'));
    };
  });
  return idbPromise;
}
async function idbPut(store, value) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value);
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
  });
}
async function idbAll(store) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(store).objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}
async function idbDelete(store, id) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(id);
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
  });
}
async function idbGet(store, id) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(store).objectStore(store).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}
// Dữ liệu file hàng chờ để riêng store queueData: vẽ hàng chờ chỉ đọc
// metadata nhẹ, không nạp mọi video vào RAM. Ghi dữ liệu trước, bản ghi
// sau: đóng app giữa chừng chỉ thừa dữ liệu mồ côi, không mất file.
async function queuePut(item) {
  const record = Object.assign({}, item);
  const data = item.data; const blob = item.blob;
  delete record.data; delete record.blob;
  if (data || blob) {
    const bytes = data || await blob.arrayBuffer();
    await idbPut('queueData', { id: item.id, data: bytes });
  }
  await idbPut('items', record);
}
async function queueDataGet(id) {
  const row = await idbGet('queueData', id).catch(() => null);
  if (row && row.data) return row.data;
  // Bản cũ (trước v29) để dữ liệu ngay trong items.
  const legacy = await idbGet('items', id).catch(() => null);
  return legacy && legacy.data ? legacy.data : null;
}
async function queueAll() {
  const items = await idbAll('items');
  return items.sort((a, b) => a.createdAt - b.createdAt);
}
async function queueDelete(id) {
  await idbDelete('items', id);
  await idbDelete('uploads', id).catch(() => {});
  await idbDelete('queueData', id).catch(() => {});
}
// Trạng thái gửi (nhỏ) tách khỏi dữ liệu file (lớn) trong hàng chờ.
function persistUploadState(item) {
  return idbPut('uploads', {
    id: item.id, driveFileId: item.driveFileId || '', sidecarFileId: item.sidecarFileId || '',
    fileReady: Boolean(item.fileReady), sidecarReady: Boolean(item.sidecarReady),
    sessionUri: item.sessionUri || '', uploadedBytes: item.uploadedBytes || 0,
    attempts: item.attempts || 0, nextRetryAt: item.nextRetryAt || 0,
    status: item.status || 'waiting', error: item.error || ''
  });
}
async function queueAllMerged() {
  const [items, uploads] = await Promise.all([queueAll(), idbAll('uploads').catch(() => [])]);
  const byId = {};
  uploads.forEach(u => { byId[u.id] = u; });
  items.forEach(it => {
    const u = byId[it.id];
    if (u) Object.assign(it, {
      driveFileId: u.driveFileId || '', sidecarFileId: u.sidecarFileId || '',
      fileReady: Boolean(u.fileReady), sidecarReady: Boolean(u.sidecarReady),
      sessionUri: u.sessionUri || '', uploadedBytes: u.uploadedBytes || 0,
      attempts: u.attempts || 0, nextRetryAt: u.nextRetryAt || 0,
      status: u.status || it.status, error: u.error || ''
    });
  });
  for (const it of items) {
    if (it.data) {
      // Chuyển dữ liệu inline của bản cũ sang queueData một lần.
      try {
        await idbPut('queueData', { id: it.id, data: it.data });
        const record = Object.assign({}, it);
        delete record.data; delete record.blob;
        await idbPut('items', record);
      } catch (_) { /* giữ nguyên bản cũ, lần sau thử lại */ }
    }
    delete it.data; delete it.blob;
  }
  items.forEach(it => { if (it.status === 'paused') pausedQueueIds.add(it.id); });
  return items;
}
// Nháp sắp gửi: dữ liệu và metadata ghi riêng.
function draftMetaRecord(it) {
  return {
    id: it.id, name: it.name, mime: it.mime, isVideo: Boolean(it.isVideo),
    size: it.size, lastModified: it.lastModified, createdAt: it.createdAt || Date.now(),
    selected: Boolean(it.selected), categoryId: it.categoryId || '',
    categoryName: it.categoryName || '', projectCode: it.projectCode || '',
    projectName: it.projectName || '', note: it.note || '', recovered: Boolean(it.recovered)
  };
}
function stagedBlob(it) {
  if (!it) return null;
  if (it.blob) return it.blob;
  if (it.data) return new Blob([it.data], { type: it.mime || 'application/octet-stream' });
  return null;
}
async function persistDraft(it) {
  const blob = stagedBlob(it);
  const data = it.data || (blob ? await blob.arrayBuffer() : null);
  await idbPut('drafts', { id: it.id, data });
  await idbPut('draftMeta', draftMetaRecord(it));
}
function persistDraftMeta(it) { return idbPut('draftMeta', draftMetaRecord(it)); }
async function deleteDraft(id) {
  await idbDelete('drafts', id);
  await idbDelete('draftMeta', id).catch(() => {});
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
// Hẹn thử lại giãn cách tăng dần, có trần 5 phút.
function backoffMs(attempts) {
  const n = Math.max(1, attempts || 1);
  return Math.min(5 * 60 * 1000, 5000 * Math.pow(2, n - 1));
}
// Mục nào được gửi ngay: bỏ qua mục đang hẹn thử lại (trừ khi bấm Gửi lại),
// các mục còn lại vẫn đi tiếp — một mục lỗi không chặn cả hàng.
function selectQueueItems(items, now, force) {
  return queueOrder(items).filter(it => it.status !== 'paused' &&
    (force || !it.nextRetryAt || it.nextRetryAt <= now));
}

// ---------- v27: tạm dừng/gửi tiếp từng mục ----------
const pausedQueueIds = new Set();
// Khoá mục ngay khi bắt đầu xoá (trước mọi await) để vòng gửi không
// kịp nhặt mục đang chờ xoá.
const deletingQueueIds = new Set();
function isQueueDeleting(id) {
  return deletingQueueIds.has(id) || isPendingDelete('queue', id);
}
const activeUploadXhrs = new Map();
function pausedUploadError() {
  const err = new Error('Đã tạm dừng gửi mục này.');
  err.code = 'paused';
  return err;
}
function isQueuePaused(itemOrId) {
  const id = typeof itemOrId === 'string' ? itemOrId : (itemOrId && itemOrId.id);
  return Boolean(id && (pausedQueueIds.has(id) ||
    (itemOrId && typeof itemOrId === 'object' && itemOrId.status === 'paused')));
}
function throwIfQueuePaused(item) {
  if (isQueuePaused(item)) throw pausedUploadError();
}
function registerUploadXhr(itemId, xhr) {
  if (!itemId || !xhr) return () => {};
  activeUploadXhrs.set(itemId, xhr);
  return () => {
    if (activeUploadXhrs.get(itemId) === xhr) activeUploadXhrs.delete(itemId);
  };
}
function abortActiveUpload(itemId) {
  const xhr = activeUploadXhrs.get(itemId);
  if (xhr) { try { xhr.abort(); } catch (_) {} }
}
function queuePauseLabel(item, pct) {
  return isQueuePaused(item)
    ? `Đã tạm dừng ở ${pct || 0}%`
    : (item && item.status === 'sending' ? `Đang gửi · ${pct || 0}%` : `Chờ gửi · ${pct || 0}%`);
}
// ---------- v27: chất lượng video ----------
const VIDEO_QUALITY_KEY = 'bfph-video-quality';
const VIDEO_QUALITIES = {
  '720p': { label: '720p', width: 1280, height: 720, frameRate: 30,
    videoBitsPerSecond: 4000000, desc: '720p nhẹ, gửi nhanh, hợp khi mạng yếu.' },
  '1080p': { label: '1080p', width: 1920, height: 1080, frameRate: 30,
    videoBitsPerSecond: 8000000, desc: '1080p chuẩn hiện trường, dung lượng vừa.' },
  '2k': { label: '2K', width: 2560, height: 1440, frameRate: 30,
    videoBitsPerSecond: 16000000, desc: '2K nét hơn, file lớn và gửi lâu hơn.' },
  '4k': { label: '4K', width: 3840, height: 2160, frameRate: 30,
    videoBitsPerSecond: 35000000, desc: '4K nét nhất, file rất lớn; iPhone cấp mức nào app báo đúng mức đó.' }
};
function normalizeVideoQuality(q) {
  return Object.prototype.hasOwnProperty.call(VIDEO_QUALITIES, q) ? q : '1080p';
}
function readVideoQuality(storage) {
  try {
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    return normalizeVideoQuality(store ? store.getItem(VIDEO_QUALITY_KEY) : '');
  } catch (_) { return '1080p'; }
}
let videoQuality = readVideoQuality();
let lastVideoSettings = null;
function videoConstraintsForQuality(q, landscape) {
  const v = VIDEO_QUALITIES[normalizeVideoQuality(q)];
  // v79: xin đúng khổ theo hướng cầm máy. Trước đây luôn xin khổ ngang
  // (vd 4K 3840x2160) kể cả cầm dọc, cạnh cao bị khóa ở cạnh ngắn nên
  // iOS cấp khung lệch hướng và preview co giữa màn sau đổi chất lượng.
  const size = camOrientedSize(v.width, v.height, Boolean(landscape));
  return { facingMode: 'environment',
    width: { ideal: size.width, max: size.width },
    height: { ideal: size.height, max: size.height },
    frameRate: { ideal: v.frameRate, max: 60 } };
}
function photoConstraintsForOrientation(landscape) {
  const size = camOrientedSize(4032, 3024, Boolean(landscape));
  return { facingMode: { ideal: 'environment' },
    width: { ideal: size.width }, height: { ideal: size.height } };
}
function shouldRebindCamPreview(pendingStream, currentStream, recording) {
  return Boolean(pendingStream && pendingStream === currentStream && !recording);
}
/* camOrientation:start */
function camViewportLandscape(w, h) { return Number(w) > Number(h); }
function camOrientedSize(longSide, shortSide, landscape) {
  return landscape ? { width: longSide, height: shortSide }
    : { width: shortSide, height: longSide };
}
function camVisibleSourceRect(vw, vh, boxW, boxH, left, top, previewW, previewH) {
  const x0 = Math.min(vw, Math.max(0, (-left / previewW) * vw));
  const y0 = Math.min(vh, Math.max(0, (-top / previewH) * vh));
  const x1 = Math.min(vw, Math.max(x0, ((boxW - left) / previewW) * vw));
  const y1 = Math.min(vh, Math.max(y0, ((boxH - top) / previewH) * vh));
  return { x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0) };
}
/* camCoverRect:start */
// Vung nguon nhin thay khi preview object-fit:cover phu kin hop:
// tinh thang tu ti le that, khong phu thuoc kich thuoc px cua the video
// (kich thuoc px cu sau xoay la nguyen nhan preview co nho giua man).
function camCoverVisibleRect(vw, vh, boxW, boxH) {
  if (!vw || !vh || !boxW || !boxH) return { x: 0, y: 0, width: vw || 1, height: vh || 1 };
  const scale = Math.max(boxW / vw, boxH / vh);
  const width = Math.min(vw, boxW / scale);
  const height = Math.min(vh, boxH / scale);
  return { x: (vw - width) / 2, y: (vh - height) / 2, width, height };
}
/* camCoverRect:end */
/* camOrientation:end */
function camIsLandscape() {
  const box = $('camera');
  const w = (box && !box.hidden && box.clientWidth) || window.innerWidth || 0;
  const h = (box && !box.hidden && box.clientHeight) || window.innerHeight || 0;
  return camViewportLandscape(w, h);
}
function actualVideoQualityLabel(settings) {
  const w = Number(settings && settings.width) || 0;
  const h = Number(settings && settings.height) || 0;
  if (!w || !h) return '';
  const shortSide = Math.min(w, h);
  if (shortSide >= 2160) return '4K';
  if (shortSide >= 1440) return '2K';
  if (shortSide >= 1080) return '1080p';
  if (shortSide >= 720) return '720p';
  return w + '×' + h;
}
function videoQualityRank(label) {
  return { '720p': 1, '1080p': 2, '2K': 3, '4K': 4 }[label] || 0;
}
function qualityFallbackOrder(q) {
  const order = ['4k', '2k', '1080p', '720p'];
  return order.slice(order.indexOf(normalizeVideoQuality(q)));
}
// ---------- v27: hộp chờ cho tác vụ nặng ----------
let busyDepth = 0;
let busyCancelAction = null;
let busyLastPaint = 0;
function busyYield() {
  return new Promise(resolve => {
    const done = () => setTimeout(resolve, 24);
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(done));
    } else done();
  });
}
function showBusy(opts) {
  const o = opts || {};
  busyDepth += 1;
  const box = typeof document !== 'undefined' ? $('busy-dialog') : null;
  if (!box) return busyDepth;
  $('busy-title').textContent = 'Đại ca chờ chút nhé';
  $('busy-text').textContent = o.text || 'Đang chuẩn bị… Đừng tắt app, xong em mở ngay.';
  busyCancelAction = typeof o.onCancel === 'function' ? o.onCancel : null;
  const cancel = $('busy-cancel');
  if (cancel) {
    cancel.hidden = !busyCancelAction;
    cancel.textContent = o.cancelLabel || 'Đóng hộp xem';
  }
  box.hidden = false;
  updateBusy(o, true);
  return busyDepth;
}
function updateBusy(opts, force) {
  const o = opts || {};
  const box = typeof document !== 'undefined' ? $('busy-dialog') : null;
  if (!box || box.hidden) return;
  const now = Date.now();
  if (!force && now - busyLastPaint < 120) return;
  busyLastPaint = now;
  if (o.text) $('busy-text').textContent = o.text;
  const loaded = Number(o.loaded) || 0;
  const total = Number(o.total) || 0;
  const pct = o.pct != null ? Math.min(100, Math.max(0, Math.round(o.pct)))
    : (total > 0 ? Math.min(100, Math.round(loaded * 100 / total)) : null);
  box.classList.toggle('indeterminate', pct == null);
  const fill = $('busy-bar-fill');
  if (fill) fill.style.width = (pct == null ? 38 : pct) + '%';
  const detail = $('busy-detail');
  if (detail) {
    detail.textContent = o.detail || (pct == null
      ? (loaded ? 'Đã xử lý ' + formatMB(loaded) : 'Đang xử lý…')
      : pct + '%' + (total ? ' · ' + formatMB(loaded) + ' / ' + formatMB(total) : ''));
  }
}
function hideBusy() {
  busyDepth = Math.max(0, busyDepth - 1);
  if (busyDepth > 0) return;
  busyCancelAction = null;
  const box = typeof document !== 'undefined' ? $('busy-dialog') : null;
  if (box) box.hidden = true;
}
async function withBusy(opts, task) {
  showBusy(opts);
  try {
    await busyYield();
    return await task((next) => updateBusy(next));
  } finally { hideBusy(); }
}
function isHeavyWork(count, bytes) {
  return (count || 0) > 3 || (bytes || 0) > 20 * 1024 * 1024;
}
// ---------- v27: khóa khung + giảm giật khi cuộn ----------
function bindFrameLockAndPerf() {
  if (typeof document === 'undefined' || document.__bfFrameLockBound) return;
  document.__bfFrameLockBound = true;
  const allowZoom = (target) => Boolean(target && target.closest &&
    target.closest('#lightbox,.vip-photo-frame,.vip-player'));
  // v75: chặn zoom trang gốc của iOS kể cả trong lightbox (pinch xem ảnh
  // do code tự xử lý bằng pointer). Trước đây gesture gốc được thả trong
  // lightbox nên visualViewport.scale còn >1 sau khi đóng, WebKit giữ
  // bản raster cũ làm banner mờ dù lúc đầu nét.
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(name => {
    document.addEventListener(name, (e) => { e.preventDefault(); },
      { passive: false });
  });
  document.addEventListener('touchmove', (e) => {
    if (e.touches && e.touches.length > 1) e.preventDefault();
  }, { passive: false });
  document.addEventListener('dblclick', (e) => {
    if (!allowZoom(e.target) && !(e.target.closest &&
      e.target.closest('input,textarea,select'))) e.preventDefault();
  }, { passive: false });
  let scrollTimer = 0;
  window.addEventListener('scroll', () => {
    document.body.classList.add('is-scrolling');
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => document.body.classList.remove('is-scrolling'), 140);
  }, { passive: true });
  const cancel = $('busy-cancel');
  if (cancel) cancel.addEventListener('click', () => {
    if (busyCancelAction) busyCancelAction();
  });
}
// Parse header Range của Drive 308, vd "bytes=0-4194303" -> 4194304 byte đã nhận.
function parseRangeHeader(range) {
  const m = /bytes=0-(\d+)/.exec(String(range || ''));
  return m ? Number(m[1]) + 1 : 0;
}
function chunkPlan(offset, total, chunkSize) {
  const start = Math.min(Math.max(0, offset || 0), total);
  const end = Math.min(total, start + (chunkSize || UPLOAD_CHUNK));
  return { start, end, size: end - start,
    contentRange: `bytes ${start}-${end - 1}/${total}` };
}
function appPropQuery(key, value, parentId) {
  let q = `trashed = false and appProperties has { key='${escQ(key)}' and value='${escQ(value)}' }`;
  if (parentId) q += ` and '${escQ(parentId)}' in parents`;
  return q;
}
// Chọn file Drive đã có để chống trùng: ưu tiên đúng bfPhotoId; trùng hash
// chỉ tính khi cùng dự án/hạng mục (tránh nuốt lần gửi cố ý sang hạng mục khác).
function pickDuplicate(files, meta) {
  const list = files || [];
  const byId = list.find(f => f.appProperties && f.appProperties.bfPhotoId === meta.photoId &&
    f.appProperties.bfType === 'photo');
  if (byId) return byId;
  if (!meta.hash) return null;
  return list.find(f => f.appProperties && f.appProperties.bfHash === meta.hash &&
    f.appProperties.bfType === 'photo' &&
    (f.appProperties.bfProjectCode || '') === (meta.projectCode || '') &&
    (f.appProperties.bfCategoryId || '') === (meta.categoryId || '')) || null;
}
function storageRisk(usage, quota, pendingBytes) {
  if (!quota) return '';
  const ratio = usage / quota;
  if (ratio >= 0.92) return 'Bộ nhớ app gần đầy (' + Math.round(ratio * 100) + '%). Hãy gửi/xoá bớt ảnh-video chờ để tránh mất dữ liệu.';
  if (ratio >= 0.8 && pendingBytes > 0) return 'Bộ nhớ app đã dùng ' + Math.round(ratio * 100) + '%, còn ' + (pendingBytes / 1048576).toFixed(1) + ' MB đang chờ. Nên gửi sớm khi có mạng tốt.';
  return '';
}
// ---------- B VIP+: tiến độ % thật, tốc độ/ETA, chip, tab ----------
// % chỉ tính theo byte Drive đã xác nhận (308/final) hoặc file đã lên Drive;
// không dùng byte đang bay trong XHR để tránh % giả.
function progressPct(loaded, total) {
  if (!total || total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.floor((loaded || 0) * 100 / total)));
}
function itemLoadedBytes(it, progress) {
  if (!it || it.kind !== 'photo') return 0;
  const size = it.size || 0;
  if (it.fileReady || it.driveFileId && it.fileReady) return size;
  const pr = progress && progress[it.id];
  const loaded = pr ? pr.loaded : (it.uploadedBytes || 0);
  return Math.min(size, Math.max(0, loaded || 0));
}
function totalProgress(items, progress, doneRows) {
  const photos = (items || []).filter(i => i.kind === 'photo');
  const done = doneRows || [];
  const total = photos.reduce((sum, i) => sum + (i.size || 0), 0) +
    done.reduce((sum, i) => sum + (i.size || 0), 0);
  const loaded = photos.reduce((sum, i) => sum + itemLoadedBytes(i, progress), 0) +
    done.reduce((sum, i) => sum + (i.size || 0), 0);
  return { loaded, total, pct: progressPct(loaded, total) };
}
function batchProgress(batchItems, progress, doneRows) {
  // Đợt đang gửi: mẫu số cố định theo đợt, file lỗi giữ % đã đạt,
  // file xong tính đủ, mở lại app thì tính từ uploadedBytes đã lưu.
  if (!batchItems || !batchItems.length) return null;
  const doneIds = new Set((doneRows || []).map(d => d.id));
  let loaded = 0, total = 0;
  for (const b of batchItems) {
    total += b.size || 0;
    if (doneIds.has(b.id)) loaded += b.size || 0;
    else {
      const pr = progress && progress[b.id];
      loaded += Math.min(b.size || 0, Math.max(b.initialLoaded || 0, pr ? pr.loaded || 0 : 0));
    }
  }
  return { loaded, total, pct: progressPct(loaded, total) };
}
function speedEta(samples, total, now) {
  const list = (samples || []).filter(x => x && x.t != null && x.loaded != null);
  if (list.length < 2 || !total) return null;
  const last = list[list.length - 1];
  const first = list.find(x => last.t - x.t >= 1500) || list[0];
  const spanSec = (last.t - first.t) / 1000;
  const delta = last.loaded - first.loaded;
  if (spanSec < 1.5 || delta <= 0) return null;
  // Làm mượt: trung bình toàn cửa sổ mẫu gần nhất, không nhảy theo từng khúc.
  const bps = delta / spanSec;
  const remainBytes = Math.max(0, total - last.loaded);
  return { bps, etaSec: bps > 0 ? Math.ceil(remainBytes / bps) : null };
}
function formatMB(bytes) {
  const mb = (bytes || 0) / 1048576;
  return (mb >= 100 ? Math.round(mb) : mb.toFixed(1)) + ' MB';
}
function formatEta(sec) {
  if (sec == null || !isFinite(sec)) return '';
  if (sec < 60) return 'còn khoảng ' + Math.max(1, sec) + ' giây';
  return 'còn khoảng ' + Math.round(sec / 60) + ' phút';
}
function recentCategories(cats, recentIds, sentNames, limit) {
  const list = cats || [];
  const byId = {}; list.forEach(c => { byId[c.id] = c; });
  const out = []; const seen = new Set();
  const push = (c) => { if (c && !seen.has(c.id)) { seen.add(c.id); out.push(c); } };
  (recentIds || []).forEach(id => push(byId[id]));
  const freq = {};
  (sentNames || []).forEach(n => { freq[n] = (freq[n] || 0) + 1; });
  list.slice().sort((a, b) => (freq[b.name] || 0) - (freq[a.name] || 0)).forEach(push);
  return out.slice(0, limit || 6);
}

// ---------- 6 mẫu Lucian bổ sung: logic thuần cho harness ----------
function normalizeSearch(v) {
  return String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().trim();
}
function filterPickerItems(items, query) {
  const q = normalizeSearch(query);
  const list = items || [];
  if (!q) return list.slice();
  return list.filter(it => normalizeSearch(
    [it.code, it.name, it.label, it.sub].filter(Boolean).join(' ')).includes(q));
}
function historyCategories(log) {
  const seen = new Set(); const out = [];
  for (const x of log || []) {
    const name = x.categoryName || 'Khác';
    if (!seen.has(name)) { seen.add(name); out.push(name); }
  }
  return out;
}
function filterHistory(log, categoryName) {
  const list = log || [];
  if (!categoryName) return list.slice();
  return list.filter(x => (x.categoryName || 'Khác') === categoryName);
}
// Đối chiếu mục Lịch sử với file thật trên Drive: mục mới có driveFileId/
// photoId lưu sẵn; mục cũ (trước v21) đối chiếu an toàn theo tên file +
// dự án/hạng mục/ngày trong Hộp đến, không bịa ảnh thu nhỏ.
function matchHistoryDriveItem(entry, items) {
  const list = items || [];
  if (!entry || !list.length) return null;
  if (entry.driveFileId) {
    const byId = list.find(i => i.id === entry.driveFileId);
    if (byId) return byId;
  }
  if (entry.photoId) {
    const byPhoto = list.find(i => i.photoId && i.photoId === entry.photoId);
    if (byPhoto) return byPhoto;
  }
  const candidates = list.filter(i => i.name && entry.name && i.name === entry.name);
  if (!candidates.length) return null;
  // Trùng tên chưa đủ: phải khớp dự án hoặc hạng mục, tránh gắn nhầm
  // ảnh của dự án khác khi chỉ có một file trùng tên.
  const hasIdentity = Boolean(entry.projectCode || entry.categoryId || entry.categoryName);
  const identified = hasIdentity ? candidates.filter(i =>
    (entry.projectCode && i.projectCode === entry.projectCode) ||
    (entry.categoryId && i.categoryId === entry.categoryId) ||
    (entry.categoryName && i.categoryName === entry.categoryName)) : candidates;
  if (!identified.length) return null;
  const score = (i) =>
    (entry.projectCode && i.projectCode === entry.projectCode ? 4 : 0) +
    (entry.categoryId && i.categoryId === entry.categoryId ? 3 : 0) +
    (entry.categoryName && i.categoryName === entry.categoryName ? 3 : 0) +
    (entry.date && i.date === entry.date ? 2 : 0) +
    (Boolean(entry.isVideo) === Boolean(i.isVideo) ? 1 : 0);
  return identified.slice().sort((a, b) =>
    score(b) - score(a) ||
    Math.abs(Date.parse(a.createdTime || 0) - (entry.sentAt || 0)) -
    Math.abs(Date.parse(b.createdTime || 0) - (entry.sentAt || 0)))[0];
}
function historyDriveState(entry, matched, ctx) {
  const c = ctx || {};
  if (matched && matched.thumbnailLink) return 'ready';
  if (c.loading) return 'loading';
  if (c.error) return c.error;
  if (matched) return 'no-thumb';
  if (c.loaded) return 'missing';
  return 'loading';
}
// v24: phát video trực tiếp trong app. Khung Google preview (iframe) trả
// lỗi 400 trên iPhone nên bỏ hẳn; app tải dữ liệu file từ Drive bằng phiên
// đăng nhập hiện tại (alt=media + token) rồi phát bằng thẻ video gốc.
// Video rất lớn không tự tải: hỏi anh trước để tránh tốn mạng/bộ nhớ.
const LIGHTBOX_VIDEO_AUTO_MAX = 200 * 1048576;
function driveMediaUrl(fileId) {
  return fileId
    ? 'https://www.googleapis.com/drive/v3/files/' +
      encodeURIComponent(fileId) + '?alt=media'
    : '';
}
function driveViewUrl(fileId) {
  return fileId
    ? 'https://drive.google.com/file/d/' + encodeURIComponent(fileId) + '/view'
    : '';
}
function lightboxVideoNeedsConfirm(size) {
  return Number(size) > LIGHTBOX_VIDEO_AUTO_MAX;
}
function lightboxMime(it, responseType) {
  if (it && it.mimeType) return it.mimeType;
  if (responseType && !/octet-stream/.test(responseType)) return responseType;
  const name = String((it && it.name) || '').toLowerCase();
  if (name.endsWith('.mov')) return 'video/quicktime';
  if (name.endsWith('.webm')) return 'video/webm';
  if (it && it.isVideo) return 'video/mp4';
  return responseType || 'application/octet-stream';
}

/* ---------- Tab BuildFlow: xem lại ảnh đã upload (chỉ xem) ----------
   GIAO THỨC DẤU XÁC NHẬN (receipt) cho BuildFlow desktop — phần máy tính
   CHƯA làm trong đợt này, app điện thoại chỉ ĐỌC:
   Sau khi BuildFlow xếp file vào thư mục dự án trên máy tính, nó cần ghi:
   1) appProperties của file ảnh/video trên Drive (bfType='photo'):
      bfBuildflowReceivedAt = thời điểm ISO, vd "2026-12-15T22:30:00+09:00"
      (chỉ dấu thời gian; appProperties giới hạn 124 byte nên KHÔNG để
      đường dẫn dài ở đây).
   2) Đồng thời cập nhật sidecar bf-photo-<bfPhotoId>.json cùng thư mục
      "Hộp đến": thêm buildflowReceivedAt (ISO) và buildflowPath (đường dẫn
      đầy đủ, vd "Quản lý dự án › DA-01 Green Tower › Thi công › Móng").
      Có thể đặt thêm appProperties bfBuildflowReceivedAt lên chính sidecar.
   App chỉ hiện "Đã vào thư mục" khi có dấu trên; chưa có dấu thì luôn
   hiện "Chờ máy" dù file đã upload xong lên Drive. */
function buildflowReceipt(photoProps, sidecarProps, sidecarJson) {
  const p = photoProps || {}; const sp = sidecarProps || {}; const j = sidecarJson || {};
  const receivedAt = p.bfBuildflowReceivedAt || sp.bfBuildflowReceivedAt ||
    j.buildflowReceivedAt || (j.buildflow && j.buildflow.receivedAt) || '';
  const path = j.buildflowPath || (j.buildflow && j.buildflow.path) ||
    p.bfBuildflowPath || sp.bfBuildflowPath || '';
  return { received: Boolean(receivedAt), receivedAt: String(receivedAt || ''),
    path: String(path || '') };
}
function buildflowDisplayPath(it) {
  if (it && it.receiptPath) return it.receiptPath;
  const proj = [it.projectCode, it.projectName].filter(Boolean).join(' ');
  return ['Quản lý dự án', proj, it.categoryName].filter(Boolean).join(' › ');
}
function normalizeBuildflowItems(files, sidecarJsonByPhotoId, projects) {
  const list = files || [];
  const sidecars = {};
  for (const f of list) {
    const a = f.appProperties || {};
    if (a.bfType === 'photo-meta' && a.bfPhotoId) sidecars[a.bfPhotoId] = f;
  }
  const projName = {};
  (projects || []).forEach(p => { if (p && p.code) projName[p.code] = p.name || ''; });
  return list.filter(f => (f.appProperties || {}).bfType === 'photo').map(f => {
    const a = f.appProperties || {};
    const sc = sidecars[a.bfPhotoId] || null;
    const json = (sidecarJsonByPhotoId || {})[a.bfPhotoId] || null;
    const receipt = buildflowReceipt(a, sc && sc.appProperties, json);
    const isVideo = a.bfIsVideo === '1' || /^video\//.test(f.mimeType || '');
    const durMs = f.videoMediaMetadata && Number(f.videoMediaMetadata.durationMillis);
    const it = {
      id: f.id, name: f.name || '', mimeType: f.mimeType || '',
      size: Number(f.size) || 0, createdTime: f.createdTime || '',
      thumbnailLink: f.thumbnailLink || '', webViewLink: f.webViewLink || '',
      photoId: a.bfPhotoId || '', projectCode: a.bfProjectCode || '',
      projectName: (json && json.projectName) || projName[a.bfProjectCode] || '',
      categoryId: a.bfCategoryId || '',
      categoryName: a.bfCategoryName || (json && json.categoryName) || 'Khác',
      date: a.bfDate || '', takenAt: a.bfTakenAt || '', note: a.bfNote || '',
      isVideo, durationSec: durMs ? Math.round(durMs / 1000) : 0,
      sidecarId: sc ? sc.id : '',
      received: receipt.received, receivedAt: receipt.receivedAt,
      receiptPath: receipt.path,
      status: receipt.received ? 'received' : 'waiting'
    };
    it.displayPath = buildflowDisplayPath(it);
    return it;
  });
}
function buildflowFilterOptions(items) {
  const projects = []; const categories = []; const seenP = new Set(); const seenC = new Set();
  for (const it of items || []) {
    if (it.projectCode && !seenP.has(it.projectCode)) {
      seenP.add(it.projectCode);
      projects.push({ code: it.projectCode, name: it.projectName || '' });
    }
    if (it.categoryName && !seenC.has(it.categoryName)) {
      seenC.add(it.categoryName); categories.push(it.categoryName);
    }
  }
  return { projects, categories };
}
function filterBuildflowItems(items, filters) {
  const f = filters || {};
  return (items || []).filter(it =>
    (!f.project || it.projectCode === f.project) &&
    (!f.category || it.categoryName === f.category) &&
    (!f.waitingOnly || it.status === 'waiting'));
}
function buildflowThumbUrl(link, size) {
  const url = String(link || '');
  if (!url) return '';
  return /=s\d+(-c)?$/.test(url) ? url.replace(/=s\d+(-c)?$/, '=s' + (size || 400)) : url;
}
function buildflowListUrl(inboxId, pageToken) {
  const q = `trashed = false and '${escQ(inboxId)}' in parents and ` +
    `(appProperties has { key='bfType' and value='photo' } or ` +
    `appProperties has { key='bfType' and value='photo-meta' })`;
  const fields = 'nextPageToken,files(id,name,mimeType,size,createdTime,thumbnailLink,webViewLink,' +
    'appProperties,videoMediaMetadata(durationMillis))';
  return 'https://www.googleapis.com/drive/v3/files?q=' + encodeURIComponent(q) +
    '&fields=' + encodeURIComponent(fields) +
    '&pageSize=1000&orderBy=' + encodeURIComponent('createdTime desc') + '&spaces=drive' +
    (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
}
// Đọc hết các trang Hộp đến (mỗi mục gồm file + sidecar nên 100 file cũ
// chỉ hiện ~50 mục). Trần 20 trang để tránh vòng lặp vô hạn.
async function fetchAllBuildflowFiles(inboxId) {
  const files = []; const seen = new Set();
  let pageToken = '';
  for (let page = 0; page < 20; page += 1) {
    const res = await driveFetch(buildflowListUrl(inboxId, pageToken));
    const j = await res.json();
    for (const f of j.files || []) {
      if (f && f.id && !seen.has(f.id)) { seen.add(f.id); files.push(f); }
    }
    pageToken = j.nextPageToken || '';
    if (!pageToken) break;
  }
  return files;
}

function swipeDeleteDecision(dx, dy) {
  // Chỉ vuốt ngang rõ ràng sang trái mới xoá; vuốt dọc để cuộn trang.
  return dx <= -72 && Math.abs(dx) > Math.abs(dy) * 1.35;
}
function supportedZoomLevels(caps) {
  const z = caps && caps.zoom;
  if (!z || typeof z.min !== 'number' || typeof z.max !== 'number' || z.max <= z.min) return [];
  // Chỉ hiện đúng các mức .5/1×/2/5 nằm trong khả năng thật của máy/API.
  const levels = [0.5, 1, 2, 5].filter(v => v >= z.min - 0.001 && v <= z.max + 0.001);
  return levels.length > 1 ? levels : [];
}
function cameraControlSupport(caps) {
  const c = caps || {};
  const focusModes = Array.isArray(c.focusMode) ? c.focusMode : [];
  const exp = c.exposureCompensation || null;
  return {
    focus: focusModes.includes('single-shot') || focusModes.includes('continuous'),
    exposure: Boolean(exp && typeof exp.min === 'number' && typeof exp.max === 'number' && exp.max > exp.min),
    exposureMin: exp ? exp.min : 0,
    exposureMax: exp ? exp.max : 0,
    exposureStep: exp && exp.step ? exp.step : 0.1,
    torch: Boolean(c.torch),
    zoomLevels: supportedZoomLevels(c)
  };
}
function recSizeLevel(bytes) {
  const mb = (bytes || 0) / 1048576;
  if (mb >= 200) return 'danger';
  if (mb >= 100) return 'warn';
  return 'ok';
}
function recUploadEstimate(bytes, recentBps) {
  // Ước tính gửi Drive: ưu tiên tốc độ gửi gần nhất đáng tin, không có
  // thì dùng khoảng tham khảo mạng hiện trường, luôn ghi rõ là ước tính.
  const size = bytes || 0;
  if (!size) return '';
  if (recentBps && recentBps > 200 * 1024) {
    const sec = Math.ceil(size / recentBps);
    return 'Gửi lên Drive ước tính ' + formatEta(sec).replace('còn khoảng ', 'khoảng ') +
      ' theo tốc độ gửi gần nhất (phụ thuộc mạng)';
  }
  const fast = Math.ceil(size / (3 * 1048576));
  const slow = Math.ceil(size / (0.7 * 1048576));
  const fmt = (sec) => sec < 60 ? Math.max(1, sec) + ' giây' : Math.round(sec / 60) + ' phút';
  return 'Gửi lên Drive ước tính khoảng ' + fmt(fast) + '–' + fmt(slow) +
    ' tuỳ mạng hiện trường';
}
function shouldAnimateThumb(opts) {
  const o = opts || {};
  return !(o.reducedMotion || o.recording || o.heavySending || o.cameraOpen);
}
function shouldReduceFx(opts) {
  const o = opts || {};
  return Boolean(o.reducedMotion || o.recording ||
    (o.processing && (o.currentItemSize || 0) > RESUMABLE_THRESHOLD));
}
function updateFxMode() {
  let reduced = false;
  try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) {}
  const recording = Boolean(typeof recRecorder !== 'undefined' && recRecorder && recRecorder.state === 'recording');
  const cameraOpen = document.body.classList.contains('camera-open');
  document.body.classList.toggle('fx-reduced', cameraOpen || shouldReduceFx({
    reducedMotion: reduced, recording,
    processing: state.processing, currentItemSize: state.currentItemSize
  }));
  document.body.classList.toggle('is-recording', recording);
}
function setTab(name) {
  state.tab = ['capture', 'diary', 'queue', 'history', 'buildflow'].includes(name) ? name : 'capture';
  const nav = $('pill-tabs');
  if (nav) {
    nav.dataset.active = state.tab;
    nav.querySelectorAll('.pill-tab').forEach(b =>
      b.classList.toggle('active', b.dataset.tab === state.tab));
  }
  const panels = { capture: $('tab-capture'), diary: $('tab-diary'), queue: $('queue-card'), history: $('tab-history'), buildflow: $('tab-buildflow') };
  Object.entries(panels).forEach(([key, el]) => { if (el) el.hidden = key !== state.tab; });
  // Cài đặt/cấu hình nằm ở tab Chụp; tab khác ẩn để gọn.
  const install = $('install-box'); const config = $('config-warn'); const refresh = $('refresh-btn');
  if (state.tab !== 'capture') {
    if (install) install.hidden = true;
    if (config) config.hidden = true;
    if (refresh) refresh.hidden = true;
  } else {
    if (refresh) refresh.hidden = false;
    if (config) config.hidden = Boolean(state.config.clientId);
    if (install && !isStandalone()) install.hidden = false;
  }
  if (state.tab === 'history') {
    if (!state.historyOpened) {
      state.historyOpened = true;
      const l = $('sent-list');
      if (l) { l.hidden = false; $('toggle-history').textContent = 'Chi tiết lịch sử gửi ▾'; }
    }
    renderSent();
  }
  if (state.tab === 'queue') renderQueue();
  if (state.tab === 'diary' && window.BFDiary) window.BFDiary.onShow();
  if (state.tab === 'buildflow' && !state.bfLoaded && !state.bfLoading) loadBuildflow(false);
}
function celebrateSendDone() {
  const box = $('send-success'); const confetti = $('confetti');
  if (!box) return;
  let reduced = false;
  try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) {}
  box.hidden = false;
  if (confetti && !reduced) {
    confetti.innerHTML = '';
    const colors = ['#f59e0b', '#38bdf8', '#e879f9', '#34d399', '#f87171'];
    for (let i = 0; i < 36; i++) {
      const piece = document.createElement('span');
      piece.className = 'confetti-piece';
      piece.style.left = (Math.random() * 100) + '%';
      piece.style.background = colors[i % colors.length];
      piece.style.animationDelay = (Math.random() * 0.35) + 's';
      piece.style.transform = 'rotate(' + Math.round(Math.random() * 180) + 'deg)';
      confetti.appendChild(piece);
    }
  }
  setTimeout(() => { box.hidden = true; if (confetti) confetti.innerHTML = ''; }, 2200);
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

// ---------- Đăng nhập bền lâu qua máy chủ trung gian (Cloudflare Worker) ----------
// Điện thoại giữ một bí mật riêng; Worker giữ chìa khóa dài hạn của Google.
let cachedDeviceIdentity = null;
// v34: một mã máy ngẫu nhiên dài duy nhất là khóa đăng nhập.
// auth/start chỉ gửi SHA-256 của mã máy; /token gửi mã máy trong thân
// POST qua HTTPS và Worker tự băm để tra KV. Không còn cặp id/secret
// có thể lệch nhau giữa app cài và Safari.
function validDeviceKey(key) {
  return typeof key === 'string' && /^[A-Za-z0-9_-]{43,128}$/.test(key);
}
function persistDeviceIdentity(key) {
  try {
    localStorage.setItem('bfph-device-key', key);
    localStorage.setItem('bfph-device-id', key);
    localStorage.setItem('bfph-device-secret', key);
  } catch (_) {}
  try {
    const dir = location.pathname.replace(/[^/]*$/, '') || '/';
    document.cookie = 'bfph-device=' +
      encodeURIComponent(JSON.stringify({ id: key, secret: key, key })) +
      '; Max-Age=31536000; Path=' + dir + '; SameSite=Lax' +
      (location.protocol === 'https:' ? '; Secure' : '');
  } catch (_) {}
  idbPut('meta', { id: 'device-identity', deviceId: key, secret: key, key }).catch(() => {});
}
function deviceIdentity() {
  if (cachedDeviceIdentity) return cachedDeviceIdentity;
  let key = '';
  try {
    key = localStorage.getItem('bfph-device-key') ||
      localStorage.getItem('bfph-device-secret') || '';
  } catch (_) {}
  if (!validDeviceKey(key)) {
    try {
      const m = document.cookie.match(/(?:^|;\s*)bfph-device=([^;]*)/);
      if (m) {
        const saved = JSON.parse(decodeURIComponent(m[1]));
        key = saved.key || saved.secret || '';
      }
    } catch (_) {}
  }
  if (!validDeviceKey(key)) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    key = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  cachedDeviceIdentity = { id: key, secret: key, key };
  persistDeviceIdentity(key);
  return cachedDeviceIdentity;
}
let deviceIdentityReady = null;
function ensureDeviceIdentity() {
  if (deviceIdentityReady) return deviceIdentityReady;
  deviceIdentityReady = (async () => {
    try {
      const row = await idbGet('meta', 'device-identity');
      const key = row && (row.key || row.secret || '');
      if (validDeviceKey(key)) {
        cachedDeviceIdentity = { id: key, secret: key, key };
        persistDeviceIdentity(key);
        return cachedDeviceIdentity;
      }
    } catch (_) {}
    return deviceIdentity();
  })();
  return deviceIdentityReady;
}
async function requestTokenViaWorkerRetry() {
  // Worker vừa ghi chìa khóa vào KV, bản ghi cần ít chục giây mới thấy
  // được ở mọi nơi. Chỉ thử lại lỗi 401/mạng, lỗi khác báo ngay nguyên văn.
  let lastErr = null;
  for (let attempt = 0; attempt < 15; attempt++) {
    try { return await requestTokenViaWorker(false); }
    catch (err) {
      lastErr = err;
      const retryable = !err.status || err.status === 401 || err.status >= 500;
      if (!retryable || attempt >= 14) throw err;
      await new Promise(r => setTimeout(r, 4000));
    }
  }
  throw lastErr || new Error('Đăng nhập chưa xong.');
}
async function sha256TextHex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
let workerTokenFlight = null;
function requestTokenViaWorker(interactive) {
  if (!interactive && workerTokenFlight) return workerTokenFlight;
  const run = (async () => {
    const worker = state.config.workerUrl;
    const { key } = await ensureDeviceIdentity();
    if (!validDeviceKey(key)) throw new Error('Máy chưa lưu được mã đăng nhập riêng.');
    if (interactive) {
      try { localStorage.setItem('bfph-auth-pending', String(Date.now())); } catch (_) {}
      const deviceHash = await sha256TextHex(key);
      location.href = worker + '/auth/start?device=' + encodeURIComponent(deviceHash);
      return new Promise(() => {}); // trang sắp chuyển đi
    }
    let res;
    try {
      res = await fetch(worker + '/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: key })
      });
    } catch (e) {
      const err = new Error('Không nối được máy chủ đăng nhập: ' + ((e && e.message) || e));
      err.status = 0; throw err;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      const err = new Error('Máy chủ đăng nhập trả ' + res.status + ': ' +
        (data.error || 'không có access_token'));
      err.status = res.status; throw err;
    }
    state.token = data.access_token;
    state.tokenExp = Date.now() + Number(data.expires_in || 3599) * 1000;
    if (data.email) state.email = data.email;
    saveToken(); renderAuth();
    try { localStorage.removeItem('bfph-auth-pending'); } catch (_) {}
    return state.token;
  })();
  if (!interactive) {
    workerTokenFlight = run;
    run.catch(() => {}).finally(() => { if (workerTokenFlight === run) workerTokenFlight = null; });
  }
  return run;
}
const AUTH_WAIT_MSG = 'Đại ca chờ chút nhé, đang hoàn tất đăng nhập...';
function clearAuthPending() {
  try { localStorage.removeItem('bfph-auth-pending'); } catch (_) {}
}
function authPendingFresh() {
  try {
    const at = Number(localStorage.getItem('bfph-auth-pending') || 0);
    // Pending chỉ có nghĩa trong lúc vừa quay về từ Google; cũ hơn
    // 10 phút là rác của lần đăng nhập trước, xoá luôn.
    if (at && Date.now() - at >= 10 * 60 * 1000) { clearAuthPending(); return false; }
    return Boolean(at);
  } catch (_) { return false; }
}
let workerLoginCheckFlight = null;
function checkWorkerLoginOnReturn() {
  // Một luồng duy nhất dù init/focus/pageshow/visibility cùng gọi.
  if (workerLoginCheckFlight) return workerLoginCheckFlight;
  if (!state.config.workerUrl) return Promise.resolve(false);
  if (isLoggedIn()) { clearAuthPending(); dismissToast(AUTH_WAIT_MSG); return Promise.resolve(false); }
  if (!authPendingFresh() && !state.authJustOk) { dismissToast(AUTH_WAIT_MSG); return Promise.resolve(false); }
  workerLoginCheckFlight = (async () => {
    // Chỉ hiện hộp chờ nếu việc hoàn tất thật sự kéo dài; xin vé
    // xong nhanh thì không hiện gì ngoài báo thành công.
    let dismissWait = null;
    const waitTimer = setTimeout(() => { dismissWait = toast(AUTH_WAIT_MSG, 70000); }, 1200);
    const stopWait = () => {
      clearTimeout(waitTimer);
      if (dismissWait) dismissWait();
      dismissToast(AUTH_WAIT_MSG);
    };
    try {
      await requestTokenViaWorkerRetry();
      stopWait();
      state.authJustOk = false;
      clearAuthPending();
      showLoginSuccessDialog();
      renderAuth(); refreshCatalog(false); processQueue();
      return true;
    } catch (err) {
      stopWait();
      state.authJustOk = false;
      clearAuthPending();
      toast('Đăng nhập chưa xong: ' + ((err && err.message) || err), 30000);
      renderAuth();
      return false;
    } finally { workerLoginCheckFlight = null; }
  })();
  return workerLoginCheckFlight;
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
  if (p.get('auth') === 'ok') {
    state.authJustOk = true;
    if (p.get('email')) state.email = p.get('email');
  } else if (p.get('auth') === 'error') {
    toast(p.get('message') || 'Đăng nhập không thành công.', 9000);
  }
  const oauthError = p.get('error');
  if (oauthError) {
    toast(oauthError === 'access_denied'
      ? 'Đăng nhập Google bị huỷ.'
      : 'Đăng nhập Google lỗi: ' + (p.get('error_description') || oauthError), 9000);
  }
  const token = p.get('access_token');
  if (token) {
    state.token = token;
    state.tokenExp = Date.now() + Number(p.get('expires_in') || 3599) * 1000;
    saveToken();
  }
  history.replaceState(null, '', location.pathname + location.search);
}
async function requestToken(interactive) {
  if (state.config.workerUrl) return requestTokenViaWorker(Boolean(interactive));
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
          renderAuth();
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
  if (!res.ok) {
    let msg = `HTTP ${res.status}`; let j = null;
    try { j = await res.json(); msg = (j.error && j.error.message) || msg; } catch (_) {}
    if (isAuthFailure(res.status, j)) throw authError();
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
async function driveFindByAppProp(key, value, parentId) {
  const q = appPropQuery(key, value, parentId);
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,size,appProperties)&pageSize=20&spaces=drive`);
  const j = await res.json();
  return j.files || [];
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
// Hợp nhất danh mục Drive với dự án/hạng mục cục bộ chưa đồng bộ xong
// (bản ghi còn trong hàng chờ): cập nhật danh mục không được xoá mất
// mục vừa tạo ngoại tuyến khỏi ô chọn.
function mergeCatalog(localProjects, localCategories, driveProjects, driveCategories, pending) {
  const pend = pending || {};
  const pendProjects = new Set(pend.projectCodes || []);
  const pendCats = new Set(pend.categoryIds || []);
  const projects = (driveProjects || []).slice();
  const seenP = new Set(projects.map(p => p && p.code));
  for (const p of localProjects || []) {
    if (p && p.code && pendProjects.has(p.code) && !seenP.has(p.code)) {
      projects.push(p); seenP.add(p.code);
    }
  }
  const categories = {};
  const srcCats = driveCategories || {};
  for (const code of Object.keys(srcCats)) {
    categories[code] = Array.isArray(srcCats[code]) ? srcCats[code].slice() : srcCats[code];
  }
  const locCats = localCategories || {};
  for (const code of Object.keys(locCats)) {
    for (const c of locCats[code] || []) {
      if (!c || !pendCats.has(c.id)) continue;
      if (!Array.isArray(categories[code])) categories[code] = [];
      if (!categories[code].some(x => x && x.id === c.id)) categories[code].push(c);
    }
  }
  return { projects, categories };
}
async function refreshCatalog(showMsg) {
  try {
    await ensureFolders();
    const pf = await driveFind('projects.json', state.rootId, 'application/json');
    const cf = await driveFind('categories.json', state.rootId, 'application/json');
    let driveProjects = null; let driveCategories = null;
    if (pf) {
      const data = await driveDownloadJson(pf.id);
      if (Array.isArray(data.projects)) driveProjects = data.projects;
    }
    if (cf) {
      const data = await driveDownloadJson(cf.id);
      if (data.categories) driveCategories = data.categories;
    }
    if (driveProjects || driveCategories) {
      const queued = await queueAllMerged().catch(() => []);
      const pending = { projectCodes: [], categoryIds: [] };
      for (const it of queued) {
        if (it.kind !== 'record' || !it.record) continue;
        if (it.record.type === 'project' && it.record.project) {
          pending.projectCodes.push(it.record.project.code);
        }
        if (it.record.type === 'category' && it.record.category) {
          pending.categoryIds.push(it.record.category.id);
        }
      }
      const merged = mergeCatalog(state.projects, state.categories,
        driveProjects || state.projects, driveCategories || state.categories, pending);
      state.projects = merged.projects;
      state.categories = merged.categories;
    }
    cacheCatalog();
    renderProjects();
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
function chunkTimeoutMs(bytes) {
  // Timeout theo từng khúc, không còn trần cứng 90 giây cho cả file.
  return Math.min(300000, Math.max(60000, 30000 + Math.round(bytes / 51200) * 1000));
}
function isAuthFailure(status, json) {
  if (status === 401) return true;
  if (status !== 403 || !json || !json.error) return false;
  const reasons = (json.error.errors || []).map(e => e && e.reason);
  if (reasons.includes('insufficientPermissions') || reasons.includes('authError')) return true;
  return json.error.status === 'PERMISSION_DENIED' &&
    /permission|insufficient/i.test(json.error.message || '');
}
function authError() {
  state.token = ''; state.tokenExp = 0; saveToken(); renderAuth();
  const err = new Error('Phiên Google đã hết hạn, chạm Đăng nhập để tiếp tục gửi.');
  err.code = 'auth'; return err;
}
async function xhrSendBody(url, body, contentType, token, onProgress, itemId) {
  // Gửi Blob trực tiếp, không nạp thêm bản sao ArrayBuffer vào RAM.
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const unregister = registerUploadXhr(itemId, xhr);
    xhr.open('POST', url);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Content-Type', contentType);
    xhr.timeout = chunkTimeoutMs(body ? body.size : 0);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0 && onProgress) onProgress(e.loaded, e.total);
    };
    xhr.onload = () => {
      let j = {};
      try { j = JSON.parse(xhr.responseText || '{}'); } catch (_) {}
      if (xhr.status >= 200 && xhr.status < 300) resolve(j);
      else if (isAuthFailure(xhr.status, j)) reject(authError());
      else reject(new Error('Drive: ' + ((j.error && j.error.message) || `HTTP ${xhr.status}`)));
    };
    xhr.onerror = () => reject(new Error(
      'Không kết nối được Google Drive ở bước tải file lên (mạng bị chặn). File vẫn nằm trong hàng chờ.'));
    xhr.ontimeout = () => reject(new Error(
      'Tải file lên quá lâu không xong. File vẫn nằm trong hàng chờ, app sẽ tự thử lại.'));
    xhr.onabort = () => { unregister(); reject(pausedUploadError()); };
    xhr.addEventListener('loadend', () => unregister());
    xhr.send(body);
  });
}
async function driveUpload(meta, blob, onProgress, onCreated, itemId) {
  // Multipart: metadata (tên/thư mục/appProperties chống trùng) đi cùng
  // nội dung ngay từ đầu, không còn cửa sổ file mồ côi không thông tin
  // nếu app đóng đúng lúc Drive vừa nhận file.
  const mime = meta.mimeType || blob.type || 'application/octet-stream';
  const token = await ensureToken(false);
  const boundary = 'bfph-' + uid().replace(/[^a-zA-Z0-9]/g, '');
  const metaJson = JSON.stringify({
    name: meta.name || 'file', mimeType: mime,
    parents: meta.parents || [], appProperties: meta.appProperties || {}
  });
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metaJson}\r\n` +
    `--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`,
    blob,
    `\r\n--${boundary}--\r\n`
  ], { type: `multipart/related; boundary=${boundary}` });
  const created = await xhrSendBody(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,appProperties',
    body, body.type, token, onProgress, itemId);
  if (!created.id) throw new Error('Drive không trả mã file sau khi tải lên, app sẽ kiểm tra chống trùng rồi thử lại.');
  if (onCreated) await onCreated(created.id);
  return created;
}
async function drivePatchFile(fileId, meta) {
  const patch = { name: meta.name || 'file' };
  if (meta.appProperties) patch.appProperties = meta.appProperties;
  const parent = meta.parents && meta.parents[0];
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?fields=id,name` +
    (parent ? `&addParents=${encodeURIComponent(parent)}&removeParents=root` : ''),
    {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch)
    });
  return res.json();
}
// ---------- Gửi file lớn nối tiếp được (Drive resumable, XHR từng khúc) ----------
async function resumableInit(meta, mime, size) {
  const token = await ensureToken(false);
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 45000) : null;
  let res;
  try {
    res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size,appProperties', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': mime,
        'X-Upload-Content-Length': String(size)
      },
      body: JSON.stringify({
        name: meta.name || 'file', mimeType: mime,
        parents: meta.parents || [], appProperties: meta.appProperties || {}
      }),
      signal: ctrl ? ctrl.signal : undefined
    });
  } catch (e) {
    throw new Error('Không mở được phiên gửi nối tiếp tới Google Drive. File vẫn nằm trong hàng chờ.');
  } finally { if (timer) clearTimeout(timer); }
  if (!res.ok) {
    let msg = `HTTP ${res.status}`; let j = null;
    try { j = await res.json(); msg = (j.error && j.error.message) || msg; } catch (_) {}
    if (isAuthFailure(res.status, j)) throw authError();
    throw new Error('Drive: ' + msg);
  }
  const uri = res.headers.get('Location');
  if (!uri) throw new Error('Drive không trả địa chỉ phiên gửi nối tiếp.');
  return uri;
}
function xhrPutChunk(sessionUri, bytes, contentRange, mime, onChunkProgress, itemId) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const unregister = registerUploadXhr(itemId, xhr);
    xhr.open('PUT', sessionUri);
    if (mime) xhr.setRequestHeader('Content-Type', mime);
    xhr.setRequestHeader('Content-Range', contentRange);
    xhr.timeout = chunkTimeoutMs(bytes ? (bytes.size != null ? bytes.size : bytes.byteLength) : 0);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onChunkProgress) onChunkProgress(e.loaded);
    };
    xhr.onload = () => {
      let j = {};
      try { j = JSON.parse(xhr.responseText || '{}'); } catch (_) {}
      resolve({ status: xhr.status, range: xhr.getResponseHeader('Range') || '', json: j });
    };
    xhr.onerror = () => reject(new Error('Mất kết nối giữa lúc gửi. App sẽ nối tiếp từ chỗ đã gửi được.'));
    xhr.ontimeout = () => reject(new Error('Một khúc gửi quá lâu không xong. App sẽ nối tiếp từ chỗ đã gửi được.'));
    xhr.onabort = () => { unregister(); reject(pausedUploadError()); };
    xhr.addEventListener('loadend', () => unregister());
    xhr.send(bytes || null);
  });
}
async function driveUpdateJson(fileId, meta, blob) {
  const token = await ensureToken(false);
  const boundary = 'bfph-' + uid().replace(/[^a-zA-Z0-9]/g, '');
  const metaJson = JSON.stringify({
    name: meta.name || 'file.json', mimeType: 'application/json',
    appProperties: meta.appProperties || {}
  });
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metaJson}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n`,
    blob,
    `\r\n--${boundary}--`
  ], { type: `multipart/related; boundary=${boundary}` });
  const res = await fetch(
    `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=multipart&fields=id,name,appProperties`,
    { method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}` },
      body });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`; let j = null;
    try { j = await res.json(); msg = (j.error && j.error.message) || msg; } catch (_) {}
    if (isAuthFailure(res.status, j)) throw authError();
    throw new Error('Drive: ' + msg);
  }
  return res.json();
}
async function driveUploadResumable(item, meta, blob, onProgress) {
  const mime = meta.mimeType || blob.type || 'application/octet-stream';
  const total = blob.size;
  let offset = item.uploadedBytes || 0;
  throwIfQueuePaused(item);
  if (item.sessionUri) {
    // Hỏi Drive đã nhận tới đâu để nối đúng chỗ (kể cả sau khi đóng app).
    const probe = await xhrPutChunk(item.sessionUri, null, `bytes */${total}`, '', null, item.id);
    if (probe.status === 200 || probe.status === 201) {
      if (probe.json.id) return probe.json;
      offset = total;
    } else if (probe.status === 308) {
      offset = parseRangeHeader(probe.range);
    } else if (probe.status === 404 || probe.status === 410) {
      item.sessionUri = ''; offset = 0; // phiên hết hạn: tạo phiên mới
    } else if (probe.status === 401) {
      throw authError();
    } else {
      throw new Error(`Drive trả HTTP ${probe.status} khi kiểm tra phiên gửi. File vẫn nằm trong hàng chờ.`);
    }
    item.uploadedBytes = offset;
    await persistUploadState(item).catch(() => {});
    if (onProgress) onProgress(offset, total);
    if (offset >= total && probe.json.id) return probe.json;
  }
  throwIfQueuePaused(item);
  if (!item.sessionUri) {
    item.sessionUri = await resumableInit(meta, mime, total);
    item.uploadedBytes = 0; offset = 0;
    await persistUploadState(item).catch(() => {});
  }
  while (offset < total) {
    throwIfQueuePaused(item);
    const plan = chunkPlan(offset, total, UPLOAD_CHUNK);
    const bytes = blob.slice(plan.start, plan.end);
    // Không báo % theo byte đang bay: chỉ 308/final mới là Drive đã nhận.
    const res = await xhrPutChunk(item.sessionUri, bytes, plan.contentRange, mime, null, item.id);
    if (res.status === 308) {
      offset = parseRangeHeader(res.range) || plan.end;
    } else if (res.status === 200 || res.status === 201) {
      item.uploadedBytes = total;
      await persistUploadState(item).catch(() => {});
      if (onProgress) onProgress(total, total);
      if (!res.json.id) throw new Error('Drive đã nhận đủ file nhưng không trả mã file. App sẽ kiểm tra chống trùng rồi thử lại.');
      return res.json;
    } else if (res.status === 404 || res.status === 410) {
      item.sessionUri = ''; item.uploadedBytes = 0;
      await persistUploadState(item).catch(() => {});
      throw new Error('Phiên gửi đã hết hạn, app sẽ tạo phiên mới ở lần thử lại.');
    } else if (res.status === 401) {
      throw authError();
    } else {
      throw new Error('Drive: ' + ((res.json.error && res.json.error.message) || `HTTP ${res.status}`) +
        '. File vẫn nằm trong hàng chờ.');
    }
    item.uploadedBytes = offset;
    await persistUploadState(item).catch(() => {});
    if (onProgress) onProgress(offset, total);
  }
  throw new Error('Drive chưa xác nhận nhận đủ file. App sẽ kiểm tra lại ở lần thử sau.');
}
// SHA-256 tăng dần theo khúc 4 MB: không nạp cả file vào RAM.
// WebCrypto digest không hỗ trợ streaming nên tự tính; harness đối chiếu
// với vector chuẩn. File >64 MB vẫn bỏ qua hash ở nơi gọi (chống trùng
// chính dựa vào bfPhotoId).
const SHA256_K = [
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
function createSha256() {
  let h = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,
    0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  let buf = new Uint8Array(0);
  let total = 0;
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  function processBlock(data, off) {
    const w = new Int32Array(64);
    for (let i = 0; i < 16; i += 1) {
      const j = off + i * 4;
      w[i] = (data[j] << 24) | (data[j + 1] << 16) | (data[j + 2] << 8) | data[j + 3];
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + SHA256_K[i] + w[i]) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h = [(h[0] + a) | 0, (h[1] + b) | 0, (h[2] + c) | 0, (h[3] + d) | 0,
      (h[4] + e) | 0, (h[5] + f) | 0, (h[6] + g) | 0, (h[7] + hh) | 0];
  }
  return {
    update(chunk) {
      const data = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      total += data.length;
      const merged = new Uint8Array(buf.length + data.length);
      merged.set(buf); merged.set(data, buf.length);
      let off = 0;
      while (off + 64 <= merged.length) { processBlock(merged, off); off += 64; }
      buf = merged.slice(off);
    },
    digestHex() {
      const bitLenHi = Math.floor(total / 0x20000000);
      const bitLenLo = (total << 3) >>> 0;
      const padLen = ((56 - (total % 64)) + 64) % 64;
      const tail = new Uint8Array(buf.length + padLen + 8);
      tail.set(buf);
      tail[buf.length] = 0x80;
      const n = tail.length;
      tail[n - 8] = (bitLenHi >>> 24) & 255; tail[n - 7] = (bitLenHi >>> 16) & 255;
      tail[n - 6] = (bitLenHi >>> 8) & 255; tail[n - 5] = bitLenHi & 255;
      tail[n - 4] = (bitLenLo >>> 24) & 255; tail[n - 3] = (bitLenLo >>> 16) & 255;
      tail[n - 2] = (bitLenLo >>> 8) & 255; tail[n - 1] = bitLenLo & 255;
      for (let off = 0; off + 64 <= tail.length; off += 64) processBlock(tail, off);
      return h.map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
    }
  };
}
async function sha256Hex(blob) {
  try {
    if (!blob) return '';
    const hasher = createSha256();
    const STEP = 4 * 1024 * 1024;
    for (let off = 0; off < blob.size; off += STEP) {
      const buf = await blob.slice(off, Math.min(blob.size, off + STEP)).arrayBuffer();
      hasher.update(new Uint8Array(buf));
    }
    return hasher.digestHex();
  } catch (_) { return ''; }
}
// ---------- Gửi hàng chờ ----------
async function resetStuckSending() {
  // iOS đóng/treo app giữa lúc gửi: mục 'sending' dở dang phải về chờ
  // gửi lại khi mở app, thay vì kẹt mãi. Đang gửi thật thì không đụng.
  if (state.processing) return;
  try {
    const items = await queueAllMerged();
    for (const it of items) {
      if (it.status === 'sending') {
        it.status = 'waiting'; it.error = '';
        await persistUploadState(it).catch(() => {});
      }
    }
  } catch (_) {}
}
function scheduleRetryTimer(items) {
  if (state.retryTimer) { clearTimeout(state.retryTimer); state.retryTimer = 0; }
  const future = (items || []).filter(i => i.status !== 'paused').map(i => i.nextRetryAt || 0).filter(t => t > Date.now());
  if (!future.length) return;
  const wait = Math.min(Math.min(...future) - Date.now(), 5 * 60 * 1000);
  state.retryTimer = setTimeout(() => { state.retryTimer = 0; processQueue(false); }, Math.max(1000, wait));
}
async function resumeAutoSync() {
  // Mở app/quay lại foreground: tự gửi hàng chờ còn tồn và cập nhật
  // danh sách dự án/hạng mục nếu còn token, không cần bấm gì.
  await restoreDrafts().catch(() => {});
  await resetStuckSending();
  renderQueue();
  if (state.token && state.tokenExp > Date.now() + 60000) {
    refreshCatalog(false);
    processQueue(false);
  }
}
async function uploadQueuePhoto(item, onProgress) {
  throwIfQueuePaused(item);
  const m = item.meta;
  let blob = stagedBlob(item);
  if (!blob) {
    const data = await queueDataGet(item.id);
    if (data) blob = new Blob([data], { type: item.mime || 'application/octet-stream' });
  }
  if (!blob || !blob.size) {
    throw new Error('File chờ trên điện thoại đã hỏng dữ liệu. Hãy xoá mục chờ đó và chọn lại file.');
  }
  const meta = {
    name: item.name, parents: [state.inboxId],
    mimeType: item.mime || 'application/octet-stream',
    appProperties: {
      bfType: 'photo', bfPhotoId: m.photoId, bfProjectCode: m.projectCode,
      bfCategoryId: m.categoryId, bfCategoryName: String(m.categoryName || '').slice(0, 100),
      bfDate: m.date, bfTakenAt: m.takenAt,
      bfNote: String(m.note || '').slice(0, 100), bfHash: m.hash || '', bfDiaryId: m.diaryId || '',
      bfIsVideo: item.isVideo ? '1' : '0'
    }
  };
  if (!item.driveFileId) {
    // Chống trùng: file đã lên Drive ở lần gửi trước thì không tải lại.
    let found = pickDuplicate(
      await driveFindByAppProp('bfPhotoId', m.photoId, state.inboxId), m);
    if (!found && m.hash) {
      found = pickDuplicate(
        await driveFindByAppProp('bfHash', m.hash, state.inboxId), m);
    }
    if (found) {
      item.driveFileId = found.id;
      item.fileReady = true;
      await persistUploadState(item).catch(() => {});
    }
  }
  if (item.driveFileId && !item.fileReady) {
    // File đã lên Drive nhưng lần trước chưa gắn được tên/thư mục/thông tin.
    state.step = 'gắn thông tin file';
    await drivePatchFile(item.driveFileId, meta);
    item.fileReady = true;
    await persistUploadState(item).catch(() => {});
  }
  throwIfQueuePaused(item);
  if (!item.driveFileId) {
    state.step = item.isVideo ? 'tải video lên' : 'tải ảnh lên';
    const created = blob.size > RESUMABLE_THRESHOLD
      ? await driveUploadResumable(item, meta, blob, onProgress)
      : await driveUpload(meta, blob, null, async (id) => {
          item.driveFileId = id;
          await persistUploadState(item).catch(() => {});
        }, item.id);
    item.driveFileId = created.id;
    item.fileReady = true;
    item.sessionUri = ''; item.uploadedBytes = blob.size;
    await persistUploadState(item).catch(() => {});
  }
  if (onProgress) onProgress(blob.size, blob.size);
  throwIfQueuePaused(item);
  // Sidecar đầy đủ metadata (note dài, tên gốc) để laptop/BuildFlow đối chiếu.
  // Gắn bfPhotoId để tra chống trùng; đã có thì bỏ qua.
  if (!item.sidecarFileId) {
    const sidecars = await driveFindByAppProp('bfPhotoId', m.photoId, state.inboxId);
    const existing = sidecars.find(f => f.appProperties &&
      f.appProperties.bfType === 'photo-meta');
    if (existing) {
      item.sidecarFileId = existing.id;
      item.sidecarReady = true;
      await persistUploadState(item).catch(() => {});
    }
  }
  const sidecarMeta = {
    name: `bf-photo-${m.photoId}.json`, parents: [state.inboxId],
    mimeType: 'application/json',
    appProperties: { bfType: 'photo-meta', bfPhotoId: m.photoId, bfHash: m.hash || '' }
  };
  if (item.sidecarFileId && !item.sidecarReady) {
    state.step = 'gắn thông tin kèm file';
    await drivePatchFile(item.sidecarFileId, sidecarMeta);
    item.sidecarReady = true;
    await persistUploadState(item).catch(() => {});
  }
  if (!item.sidecarFileId) {
    state.step = 'gửi thông tin kèm file';
    const sidecar = await driveUpload(sidecarMeta,
      new Blob([JSON.stringify(Object.assign(
        { type: 'photo', isVideo: Boolean(item.isVideo), driveFileId: item.driveFileId }, m))],
        { type: 'application/json' }),
      null,
      async (id) => {
        item.sidecarFileId = id;
        item.sidecarReady = false;
        await persistUploadState(item).catch(() => {});
      }, item.id);
    item.sidecarFileId = sidecar.id;
    item.sidecarReady = true;
    await persistUploadState(item).catch(() => {});
  }
}
async function uploadQueueRecord(item) {
  throwIfQueuePaused(item);
  const isDiary = item.record && item.record.type === 'construction-diary';
  state.step = isDiary ? 'gửi nhật ký thi công' : 'gửi bản ghi';
  const meta = {
    name: item.fileName, parents: [state.inboxId], mimeType: 'application/json',
    appProperties: isDiary ? {
      bfType: 'diary', bfRecordId: item.id, bfDiaryId: item.id,
      bfRevision: String(item.record.revision || 1),
      bfDate: item.record.date || '',
      bfProjectCode: (item.record.project && item.record.project.code) || ''
    } : { bfType: 'record', bfRecordId: item.id }
  };
  const existing = await driveFindByAppProp('bfRecordId', item.id, state.inboxId);
  const existingFile = existing.find(f => f.appProperties &&
    f.appProperties.bfType === (isDiary ? 'diary' : 'record')) || existing[0];
  if (existingFile) {
    item.driveFileId = existingFile.id;
    if (!isDiary) { item.fileReady = true; await persistUploadState(item).catch(() => {}); return; }
    const remoteRevision = Number(existingFile.appProperties &&
      existingFile.appProperties.bfRevision || 0);
    if (remoteRevision >= Number(item.record.revision || 1)) {
      item.fileReady = true;
      await persistUploadState(item).catch(() => {});
      return;
    }
    const updated = await driveUpdateJson(existingFile.id, meta,
      new Blob([JSON.stringify(item.record)], { type: 'application/json' }));
    item.driveFileId = updated.id || existingFile.id;
    item.fileReady = true;
    await persistUploadState(item).catch(() => {});
    return;
  }
  const byName = await driveFind(item.fileName, state.inboxId, 'application/json');
  if (byName && !isDiary) return;
  if (byName && isDiary) {
    const updated = await driveUpdateJson(byName.id, meta,
      new Blob([JSON.stringify(item.record)], { type: 'application/json' }));
    item.driveFileId = updated.id || byName.id;
    item.fileReady = true;
    await persistUploadState(item).catch(() => {});
    return;
  }
  if (item.driveFileId && !item.fileReady) {
    await drivePatchFile(item.driveFileId, meta);
    item.fileReady = true;
    await persistUploadState(item).catch(() => {});
    return;
  }
  const created = await driveUpload(meta,
    new Blob([JSON.stringify(item.record)], { type: 'application/json' }), null,
    async (id) => {
      item.driveFileId = id;
      item.fileReady = false;
      await persistUploadState(item).catch(() => {});
    }, item.id);
  item.driveFileId = created.id;
  item.fileReady = true;
  await persistUploadState(item).catch(() => {});
}
async function toggleQueuePause(id) {
  const items = await queueAllMerged().catch(() => []);
  const item = items.find(i => i.id === id);
  if (!item || isPendingDelete('queue', id)) return;
  if (isQueuePaused(item)) {
    pausedQueueIds.delete(id);
    item.status = 'waiting'; item.error = ''; item.nextRetryAt = 0;
    await persistUploadState(item).catch(() => {});
    renderQueue();
    if (state.processing) state.queueRerun = true;
    else processQueue(false);
    return;
  }
  pausedQueueIds.add(id);
  item.status = 'paused'; item.error = ''; item.nextRetryAt = 0;
  await persistUploadState(item).catch(() => {});
  abortActiveUpload(id);
  const pct = item.kind === 'photo' ? progressPct(itemLoadedBytes(item, state.progress), item.size || 0) : 0;
  renderQueue();
}
async function processQueue(force) {
  if (state.processing) { state.queueRerun = true; renderQueue(); return; }
  if (!navigator.onLine) { state.sendState = 'offline'; renderQueue(); return; }
  const all = (await queueAllMerged().catch(() => []))
    .filter(it => !isQueueDeleting(it.id));
  const items = selectQueueItems(all, Date.now(), Boolean(force));
  if (!items.length) { scheduleRetryTimer(all); renderQueue(); return; }
  if (!state.token || state.tokenExp <= Date.now() + 60000) {
    state.sendState = 'auth';
    toast('Phiên Google đã hết hạn.');
    renderAuth(); renderQueue(); return;
  }
  state.processing = true;
  state.sendState = 'sending';
  state.sendTotal = items.length;
  state.sendDone = 0;
  state.doneRows = [];
  state.progress = {};
  state.speedSamples = [];
  state.sendStartedAt = Date.now();
  // Mẫu số % là toàn bộ dung lượng đợt; phần đã lên Drive từ trước
  // (uploadedBytes/fileReady) tính vào tử số, không về 0 khi nối tiếp.
  state.batchItems = items.filter(i => i.kind === 'photo').map(i => ({
    id: i.id, size: i.size || 0,
    initialLoaded: i.fileReady ? (i.size || 0) : Math.min(i.size || 0, i.uploadedBytes || 0)
  }));
  state.batchItems.forEach(b => {
    state.progress[b.id] = { loaded: b.initialLoaded, total: b.size || 1 };
  });
  const bp0 = batchProgress(state.batchItems, state.progress, state.doneRows);
  state.sendBytesTotal = bp0 ? bp0.total : 0;
  state.sendBytesDone = bp0 ? bp0.loaded : 0;
  state.speedSamples.push({ t: Date.now(), loaded: state.sendBytesDone });
  updateFxMode();
  renderQueue();
  let stopAll = false;
  let folderRetry = false;
  try {
    state.step = 'tìm thư mục hộp đến';
    await ensureFolders();
    state.folderRetryAttempts = 0;
  } catch (err) {
    toast(err.message);
    stopAll = true;
    // Lỗi bước chuẩn bị (mạng thoáng qua) cũng tự hẹn thử lại, trừ
    // hết phiên/mất mạng hẳn thì chờ đăng nhập/có mạng.
    if ((!err || err.code !== 'auth') && navigator.onLine) {
      folderRetry = true;
      state.folderRetryAttempts = (state.folderRetryAttempts || 0) + 1;
    }
  }
  if (!stopAll) {
    for (const item of items) {
      // Mục đang chờ xoá (đếm ngược hoàn tác) không được gửi lên Drive.
      if (isQueueDeleting(item.id) || isQueuePaused(item)) continue;
      if (!navigator.onLine) {
        state.sendState = 'offline';
        toast('Mất mạng.'); break;
      }
      try {
        item.status = 'sending'; item.error = '';
        await persistUploadState(item).catch(() => {});
        renderQueue();
        state.currentItemSize = item.kind === 'photo' ? (item.size || 0) : 0;
        updateFxMode();
        if (item.kind === 'record') {
          await uploadQueueRecord(item);
        } else {
          const initial = item.fileReady ? (item.size || 0)
            : Math.min(item.size || 0, item.uploadedBytes || 0);
          state.progress[item.id] = { loaded: initial, total: item.size || 1 };
          await uploadQueuePhoto(item, (loaded, total) => {
            const prev = state.progress[item.id] ? state.progress[item.id].loaded : 0;
            // % không bao giờ tụt trong một đợt (nối tiếp giữ nguyên chỗ đã đạt).
            state.progress[item.id] = { loaded: Math.max(prev, Math.min(loaded, total)), total };
            const bp = batchProgress(state.batchItems, state.progress, state.doneRows);
            if (bp) {
              state.sendBytesDone = bp.loaded; state.sendBytesTotal = bp.total;
              const last = state.speedSamples[state.speedSamples.length - 1];
              if (!last || Date.now() - last.t >= 500) {
                state.speedSamples.push({ t: Date.now(), loaded: bp.loaded });
                state.speedSamples = state.speedSamples.filter(x => Date.now() - x.t <= 30000);
              }
            }
            if (!state.progressTimer) {
              state.progressTimer = setTimeout(() => { state.progressTimer = 0; renderQueue(); }, 250);
            }
          });
          state.progress[item.id] = { loaded: item.size || 0, total: item.size || 1, done: true };
        }
        if (isQueueDeleting(item.id)) continue;
        // Chỉ ghi lịch sử + xoá khỏi máy sau khi Drive xác nhận đủ file và sidecar.
        logSent(item);
        await queueDelete(item.id);
        try {
          window.dispatchEvent(new CustomEvent('bf-queue-sent', { detail: {
            id: item.id, kind: item.kind, recordType: item.recordType || '',
            diaryId: (item.meta && item.meta.diaryId) ||
              (item.record && item.record.type === 'construction-diary' ? item.id : ''),
            driveFileId: item.driveFileId || ''
          } }));
        } catch (_) {}
        state.sendDone += 1;
        if (item.kind === 'photo') {
          state.doneRows.push({ id: item.id, label: item.name, size: item.size || 0, at: Date.now() });
          const bp = batchProgress(state.batchItems, state.progress, state.doneRows);
          if (bp) { state.sendBytesDone = bp.loaded; state.sendBytesTotal = bp.total; }
        }
      } catch (err) {
        if (err && err.code === 'paused') {
          if (isQueuePaused(item)) {
            item.status = 'paused'; item.error = ''; item.nextRetryAt = 0;
          } else {
            item.status = 'waiting'; item.error = ''; item.nextRetryAt = 0;
            state.queueRerun = true;
          }
          await persistUploadState(item).catch(() => {});
          renderQueue();
          continue;
        }
        item.attempts = (item.attempts || 0) + 1;
        item.nextRetryAt = Date.now() + backoffMs(item.attempts);
        item.status = 'error'; item.error = err.message;
        await persistUploadState(item).catch(() => {});
        toast(err.message);
        if (err.code === 'auth') state.sendState = 'auth';
        else if (!navigator.onLine) state.sendState = 'offline';
        else state.sendState = 'error';
        // Chỉ dừng cả hàng khi mất mạng/hết phiên; lỗi riêng một mục thì đi tiếp.
        if (err.code === 'auth' || !navigator.onLine) break;
      }
      renderQueue();
    }
  }
  state.processing = false;
  state.currentItemSize = 0;
  updateFxMode();
  const remaining = await queueAllMerged().catch(() => []);
  scheduleRetryTimer(remaining);
  if (folderRetry && remaining.some(it => !isQueueDeleting(it.id) && !isQueuePaused(it))) {
    if (state.retryTimer) clearTimeout(state.retryTimer);
    state.retryTimer = setTimeout(() => {
      state.retryTimer = 0; processQueue(false);
    }, backoffMs(state.folderRetryAttempts || 1));
  }
  const shouldRerun = Boolean(state.queueRerun && navigator.onLine &&
    state.token && state.tokenExp > Date.now() + 60000 &&
    selectQueueItems(remaining.filter(it => !isQueueDeleting(it.id)), Date.now(), false).length);
  state.queueRerun = false;
  if (!remaining.length && state.sendState === 'sending') state.sendState = '';
  const doneCount = state.sendDone;
  if (!remaining.length) {
    // Gửi xong hẳn: dọn panel 100%/danh sách đã xong để hàng chờ trống
    // hiện đúng, không nhìn như còn mục chờ.
    state.doneRows = []; state.batchItems = []; state.progress = {};
    state.sendBytesDone = 0; state.sendBytesTotal = 0; state.speedSamples = [];
  }
  renderQueue();
  if (doneCount > 0 && !remaining.length) {
    toast(`Đã gửi xong ${doneCount} mục ✓ Laptop sẽ tự đồng bộ về.`, 5000);
    celebrateSendDone();
  } else if (doneCount > 0) {
    toast(`Đã gửi ${doneCount} mục. Còn ${remaining.length} mục trong hàng chờ, app sẽ tự thử lại.`, 5000);
  }
  state.sendDone = 0; state.sendTotal = 0;
  if (shouldRerun) processQueue(false);
}
// ---------- Giao diện ----------
let authExpiryTimer = null;
function isLoggedIn() {
  return Boolean(state.token && state.tokenExp > Date.now() + 60000);
}
function renderAuth() {
  const logged = isLoggedIn();
  document.documentElement.dataset.auth = logged ? 'on' : 'off';
  const authEl = $('auth-status');
  authEl.textContent = logged ? 'đã đăng nhập' : 'cần đăng nhập';
  authEl.classList.toggle('is-on', logged);
  authEl.title = logged ? (state.email || 'Đã đăng nhập') : 'Đăng nhập cùng tài khoản Hộp thư';
  // Đã đăng nhập OK thì ẩn hẳn nút; chỉ hiện lại khi cần đăng nhập.
  const loginBtn = $('login-btn');
  loginBtn.hidden = logged;
  loginBtn.textContent = 'Đăng nhập';
  renderHeroSub();
  $('config-warn').hidden = Boolean(state.config.clientId || state.config.workerUrl);
  // Phiên hết hạn giữa chừng khi app đang mở: tự hiện lại nút đúng lúc.
  if (authExpiryTimer) { clearTimeout(authExpiryTimer); authExpiryTimer = null; }
  if (logged) {
    const ms = Math.min(state.tokenExp - 60000 - Date.now(), 2147483647);
    if (ms > 0) authExpiryTimer = setTimeout(() => {
      // Vé sắp hết: tự xin vé mới qua Worker, không bắt đăng nhập lại.
      ensureToken(false).then(() => renderAuth()).catch(() => renderAuth());
    }, ms);
  }
}
function renderHeroSub() {
  const sub = $('hero-sub');
  if (!sub) return;
  // Banner gọn một hàng khi đã đăng nhập và có mạng; mất mạng vẫn hiện
  // dòng báo mạng riêng, không chuyển thành cần đăng nhập.
  sub.hidden = isLoggedIn() && navigator.onLine;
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
        `<option value="${escapeHtmlPhone(p.code)}">${escapeHtmlPhone(p.code)} — ${escapeHtmlPhone(p.name)}</option>`).join('')
    : '<option value="">Chưa có dự án (tạo mới ở dưới)</option>';
  if (state.projects.some(p => p.code === prev)) sel.value = prev;
  const pp = $('project-picker');
  if (pp) {
    const cur = selectedProject();
    pp.textContent = cur ? `${cur.code} — ${cur.name}` : 'Chưa có dự án · chạm để tạo';
  }
  renderCategories();
}
function renderCategories() {
  const proj = selectedProject();
  const sel = $('category-select');
  const prev = sel.value || localStorage.getItem('bfph-last-category') || '';
  const cats = proj ? categoriesOf(proj.code) : [];
  sel.innerHTML = cats.length
    ? cats.map(c => `<option value="${escapeHtmlPhone(c.id)}">${escapeHtmlPhone(c.name)}</option>`).join('')
    : '<option value="">Chưa có hạng mục (thêm ở dưới)</option>';
  if (cats.some(c => c.id === prev)) sel.value = prev;
  try {
    if (proj) localStorage.setItem('bfph-last-project', proj.code);
    if (sel.value) localStorage.setItem('bfph-last-category', sel.value);
  } catch (_) {}
  renderCategoryChips(cats, sel.value);
  const cp = $('category-picker');
  if (cp) {
    const curCat = cats.find(c => c.id === sel.value);
    cp.textContent = curCat ? curCat.name : 'Chưa có hạng mục · chạm để tạo';
  }
  const pp2 = $('project-picker');
  if (pp2 && proj) pp2.textContent = `${proj.code} — ${proj.name}`;
  if (state.staged.length) renderStaged();
}
function recentCategoryIds(projectCode) {
  try {
    const all = JSON.parse(localStorage.getItem('bfph-recent-cats') || '{}');
    return Array.isArray(all[projectCode]) ? all[projectCode] : [];
  } catch (_) { return []; }
}
function recordRecentCategory(projectCode, categoryId) {
  if (!projectCode || !categoryId) return;
  try {
    const all = JSON.parse(localStorage.getItem('bfph-recent-cats') || '{}');
    const list = [categoryId].concat((all[projectCode] || []).filter(id => id !== categoryId));
    all[projectCode] = list.slice(0, 8);
    localStorage.setItem('bfph-recent-cats', JSON.stringify(all));
  } catch (_) {}
}
function renderCategoryChips(cats, activeId) {
  const box = $('category-chips');
  if (!box) return;
  const proj = selectedProject();
  const sentNames = sentLog().filter(x => !proj || x.projectCode === proj.code)
    .map(x => x.categoryName);
  const chips = recentCategories(cats, proj ? recentCategoryIds(proj.code) : [], sentNames, 6);
  box.innerHTML = chips.map(c =>
    `<button type="button" class="cat-recent-chip${c.id === activeId ? ' active' : ''}" data-id="${escapeHtmlPhone(c.id)}">${escapeHtmlPhone(c.name)}</button>`).join('');
  box.hidden = !chips.length;
}
async function deleteStagedWithUndo(it, sourceEl) {
  const idx = state.staged.findIndex(x => x.id === it.id);
  if (idx < 0 || isPendingDelete('staged', it.id)) return;
  const els = [sourceEl ||
    document.querySelector(`.staged[data-id="${it.id}"]`)].filter(Boolean);
  let removed = false;
  const finishRemoval = () => {
    if (removed) return;
    removed = true;
    const at = state.staged.findIndex(x => x.id === it.id);
    if (at >= 0) state.staged.splice(at, 1);
    renderStaged();
    if (typeof renderCamStrip === 'function') renderCamStrip();
  };
  const entry = {
    kind: 'staged', ids: [it.id], phase: 'leaving',
    commit: async () => {
      finishRemoval();
      try {
        await deleteDraft(it.id);
        try { URL.revokeObjectURL(it.previewUrl); } catch (_) {}
      } catch (err) {
        if (!state.staged.some(x => x.id === it.id)) {
          state.staged.splice(Math.min(idx, state.staged.length), 0, it);
        }
        renderStaged();
        if (typeof renderCamStrip === 'function') renderCamStrip();
        toast('Chưa xoá được nháp ' + it.name + ': ' + ((err && err.message) || err), 9000);
      }
    },
    restore: async () => {
      cancelDeleteLeaving(els);
      if (!state.staged.some(x => x.id === it.id)) {
        state.staged.splice(Math.min(idx, state.staged.length), 0, it);
      }
      renderStaged();
      if (typeof renderCamStrip === 'function') renderCamStrip();
    }
  };
  await deleteUndoManager.start(entry);
  await animateDeleteLeaving(els);
  if (pendingDelete === entry) { entry.phase = 'pending'; finishRemoval(); }
}
let lightboxItemId = '';
let lightboxDriveUrl = '';
let lightboxRetry = false;
let lightboxScrollY = 0;
let lightboxLoadSeq = 0;
let lightboxReader = null;
let lightboxObjectUrl = '';
function stopLightboxMedia() {
  lightboxLoadSeq++;
  if (lightboxReader) { try { lightboxReader.cancel(); } catch (_) {} lightboxReader = null; }
  const media = $('lightbox-media');
  const vid = media && media.querySelector('video');
  if (vid) { try { vid.pause(); vid.removeAttribute('src'); vid.load(); } catch (_) {} }
  if (lightboxObjectUrl) {
    try { URL.revokeObjectURL(lightboxObjectUrl); } catch (_) {}
    lightboxObjectUrl = '';
  }
}


/* v63: xem ảnh Lịch sử/BuildFlow — vuốt hai ngón phóng to/thu nhỏ như
   iPhone, kéo một ngón lia khi đã phóng, chạm đúp 1x/2.5x. Chỉ đổi
   transform của ảnh trong khung, giao diện/bố cục giữ nguyên. */
/* lbZoomMath:start */
function lbClampScale(v) { return Math.min(5, Math.max(1, Number(v) || 1)); }
function lbClampPan(v, frameSize, scale, renderedSize) {
  // Ảnh ngang trong màn dọc (hoặc ngược lại) chỉ chiếm một phần khung
  // object-fit:contain; chặn lia theo kích thước ảnh thật đang hiện,
  // không theo toàn khung, để ảnh không trôi khỏi mép khi xoay máy.
  const base = renderedSize > 0 ? Math.min(frameSize, renderedSize) : frameSize;
  const max = Math.max(0, (base * scale - frameSize) / 2);
  return Math.min(max, Math.max(-max, Number(v) || 0));
}
/* lbZoomMath:end */
const lbZoom = { scale: 1, x: 0, y: 0, pointers: new Map(),
  lastDistance: 0, lastMid: null, downAt: 0, downPos: null, moved: false,
  lastTapAt: 0, bound: false };
function lbPhotoImg() {
  const media = $('lightbox-media');
  const img = media && media.querySelector('.vip-photo-frame .vip-photo');
  return img && !img.hidden ? img : null;
}
function paintLightboxZoom() {
  const img = lbPhotoImg(); if (!img) return;
  const frame = img.closest('.vip-photo-frame');
  lbZoom.scale = lbClampScale(lbZoom.scale);
  if (lbZoom.scale <= 1.01) { lbZoom.scale = 1; lbZoom.x = 0; lbZoom.y = 0; }
  else if (frame) {
    const rect = img.getBoundingClientRect();
    const renderedW = lbZoom.scale > 0 ? rect.width / lbZoom.scale : frame.clientWidth;
    const renderedH = lbZoom.scale > 0 ? rect.height / lbZoom.scale : frame.clientHeight;
    lbZoom.x = lbClampPan(lbZoom.x, frame.clientWidth, lbZoom.scale, renderedW);
    lbZoom.y = lbClampPan(lbZoom.y, frame.clientHeight, lbZoom.scale, renderedH);
  }
  img.style.transform = 'translate(' + lbZoom.x + 'px,' + lbZoom.y +
    'px) scale(' + lbZoom.scale + ')';
}
function resetLightboxZoom() {
  lbZoom.scale = 1; lbZoom.x = 0; lbZoom.y = 0;
  lbZoom.pointers.clear(); lbZoom.lastDistance = 0; lbZoom.lastMid = null;
  lbZoom.lastTapAt = 0;
  const img = lbPhotoImg(); if (img) img.style.transform = '';
}
function bindLightboxZoom() {
  if (lbZoom.bound) return;
  const media = $('lightbox-media'); if (!media) return;
  lbZoom.bound = true;
  const pos = (e) => ({ x: e.clientX, y: e.clientY });
  media.addEventListener('pointerdown', (e) => {
    if (!e.target.closest || !e.target.closest('.vip-photo-frame')) return;
    if (!lbPhotoImg()) return;
    e.preventDefault();
    try { media.setPointerCapture(e.pointerId); } catch (_) {}
    lbZoom.pointers.set(e.pointerId, pos(e));
    if (lbZoom.pointers.size === 1) {
      lbZoom.downAt = Date.now(); lbZoom.downPos = pos(e); lbZoom.moved = false;
    } else if (lbZoom.pointers.size === 2) {
      const pts = [...lbZoom.pointers.values()];
      lbZoom.lastDistance = pinchDistance(pts[0], pts[1]);
      lbZoom.lastMid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      lbZoom.moved = true;
    }
  });
  media.addEventListener('pointermove', (e) => {
    if (!lbZoom.pointers.has(e.pointerId)) return;
    e.preventDefault();
    const prev = lbZoom.pointers.get(e.pointerId);
    lbZoom.pointers.set(e.pointerId, pos(e));
    if (lbZoom.pointers.size === 2) {
      const pts = [...lbZoom.pointers.values()];
      const distance = pinchDistance(pts[0], pts[1]);
      const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      lbZoom.scale = lbClampScale(
        pinchZoomStep(lbZoom.scale, lbZoom.lastDistance, distance));
      if (lbZoom.lastMid) {
        lbZoom.x += mid.x - lbZoom.lastMid.x;
        lbZoom.y += mid.y - lbZoom.lastMid.y;
      }
      lbZoom.lastDistance = distance; lbZoom.lastMid = mid; lbZoom.moved = true;
      paintLightboxZoom();
    } else if (lbZoom.pointers.size === 1 && lbZoom.scale > 1) {
      lbZoom.x += e.clientX - prev.x; lbZoom.y += e.clientY - prev.y;
      if (lbZoom.downPos && Math.hypot(e.clientX - lbZoom.downPos.x,
          e.clientY - lbZoom.downPos.y) > 12) lbZoom.moved = true;
      paintLightboxZoom();
    }
  });
  const endPointer = (e) => {
    if (!lbZoom.pointers.has(e.pointerId)) return;
    const wasSingle = lbZoom.pointers.size === 1;
    lbZoom.pointers.delete(e.pointerId);
    if (lbZoom.pointers.size === 2) {
      const pts = [...lbZoom.pointers.values()];
      lbZoom.lastDistance = pinchDistance(pts[0], pts[1]);
      lbZoom.lastMid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
    } else { lbZoom.lastDistance = 0; lbZoom.lastMid = null; }
    if (wasSingle && !lbZoom.moved && Date.now() - lbZoom.downAt < 300) {
      const now = Date.now();
      if (now - lbZoom.lastTapAt < 350) {
        lbZoom.lastTapAt = 0;
        lbZoom.scale = lbZoom.scale > 1 ? 1 : 2.5;
        if (lbZoom.scale === 1) { lbZoom.x = 0; lbZoom.y = 0; }
        paintLightboxZoom();
      } else lbZoom.lastTapAt = now;
    }
    if (!lbZoom.pointers.size) paintLightboxZoom();
  };
  media.addEventListener('pointerup', endPointer);
  media.addEventListener('pointercancel', endPointer);
  // Xoay ngang/dọc khi đang xem ảnh phóng to: tính lại chặn lia theo
  // khung mới, giữ mức zoom, không để ảnh lệch/trôi khỏi màn.
  const repaint = () => requestAnimationFrame(paintLightboxZoom);
  window.addEventListener('resize', repaint);
  window.addEventListener('orientationchange', () => setTimeout(paintLightboxZoom, 160));
  if (window.visualViewport) window.visualViewport.addEventListener('resize', repaint);
}

// v25: trình phát Liquid Glass VIP — khung kính, viên tên file, nút phát lớn,
// thanh điều khiển kính nổi (tua cam-vàng/thời gian/toàn màn hình gốc iPhone).
function fmtPlayerTime(sec) {
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), ss = sec % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? h + ':' : '') + mm + ':' + String(ss).padStart(2, '0');
}
function mountVipPlayer(media, it, src, note, onError) {
  media.innerHTML =
    `<div class="vip-player">` +
    `<video class="lightbox-video" src="${src}" playsinline preload="auto"></video>` +
    `<div class="vip-player-top"><span class="vip-file-pill">${escapeHtmlPhone(it.name || 'Video')}</span></div>` +
    `<button type="button" class="vip-big-play" aria-label="Phát video">` +
    `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg></button>` +
    `<div class="vip-controls">` +
    `<button type="button" class="vip-play-btn" aria-label="Phát hoặc tạm dừng">` +
    `<svg class="vip-ico-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>` +
    `<svg class="vip-ico-pause" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z"/></svg></button>` +
    `<input class="vip-seek" type="range" min="0" max="1000" value="0" aria-label="Tua video">` +
    `<span class="vip-time">0:00 / 0:00</span>` +
    `<button type="button" class="vip-full-btn" aria-label="Toàn màn hình">` +
    `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>` +
    `</div></div>` +
    (note ? `<div class="lightbox-player-note">${note}</div>` : '');
  const frame = media.querySelector('.vip-player');
  const vid = media.querySelector('video');
  const bigPlay = media.querySelector('.vip-big-play');
  const playBtn = media.querySelector('.vip-play-btn');
  const seek = media.querySelector('.vip-seek');
  const time = media.querySelector('.vip-time');
  const fullBtn = media.querySelector('.vip-full-btn');
  function syncState() {
    const playing = !vid.paused && !vid.ended;
    frame.classList.toggle('is-playing', playing);
    bigPlay.hidden = playing;
  }
  function syncTime() {
    const dur = Number(vid.duration) || 0;
    const cur = Number(vid.currentTime) || 0;
    const pct = dur ? Math.min(100, cur / dur * 100) : 0;
    if (document.activeElement !== seek) seek.value = String(Math.round(pct * 10));
    seek.style.setProperty('--seek-pct', pct + '%');
    time.textContent = fmtPlayerTime(cur) + ' / ' + fmtPlayerTime(dur);
  }
  function togglePlay() {
    if (vid.paused || vid.ended) { const pr = vid.play(); if (pr && pr.catch) pr.catch(() => {}); }
    else vid.pause();
  }
  vid.addEventListener('click', togglePlay);
  bigPlay.addEventListener('click', togglePlay);
  playBtn.addEventListener('click', togglePlay);
  ['play', 'pause', 'ended'].forEach(ev => vid.addEventListener(ev, syncState));
  ['loadedmetadata', 'durationchange', 'timeupdate', 'seeked'].forEach(ev =>
    vid.addEventListener(ev, syncTime));
  seek.addEventListener('input', () => {
    const dur = Number(vid.duration) || 0;
    if (dur) vid.currentTime = Number(seek.value) / 1000 * dur;
    seek.style.setProperty('--seek-pct', (Number(seek.value) / 10) + '%');
  });
  fullBtn.addEventListener('click', () => {
    try {
      if (vid.webkitEnterFullscreen) vid.webkitEnterFullscreen();
      else if (vid.requestFullscreen) vid.requestFullscreen();
      else if (frame.requestFullscreen) frame.requestFullscreen();
    } catch (_) {}
  });
  if (onError) vid.addEventListener('error', onError);
  syncState(); syncTime();
  return vid;
}
// Tải file từ Drive theo từng khúc để hiện % thật; đóng hộp là huỷ tải và
// giải phóng bộ nhớ. Chỉ chạy khi anh chạm mở mục, không tải ngầm ở lưới.
async function loadLightboxDriveMedia(it, driveId) {
  const media = $('lightbox-media');
  if (!media) return;
  const seq = ++lightboxLoadSeq;
  const total = Number(it.size) || 0;
  const showWait = Boolean(it.isVideo || total > 5 * 1024 * 1024);
  if (showWait) {
    showBusy({ text: it.isVideo
      ? 'Đang chuẩn bị video nặng… Đừng tắt app, xong em mở ngay.'
      : 'Đang chuẩn bị ảnh lớn… Đừng tắt app, xong em mở ngay.',
      loaded: 0, total, onCancel: () => closeLightbox(), cancelLabel: 'Đóng hộp xem' });
    await busyYield();
    if (seq !== lightboxLoadSeq) { hideBusy(); return; }
  }
  media.innerHTML =
    `<div class="lightbox-player-status" role="status">` +
    `<div class="vip-load-orb" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z"/></svg></div>` +
    `<div class="lightbox-player-title">${it.isVideo ? 'Đang tải video để phát trong app…' : 'Đang tải ảnh thật từ Drive…'}</div>` +
    `<div class="vip-load-pct">0%</div>` +
    `<div class="lightbox-player-bar"><span style="width:0%"></span></div>` +
    `<div class="lightbox-player-detail">0%${total ? ' · 0 / ' + formatMB(total) : ''}</div>` +
    `<div class="lightbox-player-note">Đóng hộp này là dừng tải. Nút Mở trên Drive ở dưới vẫn dùng được.</div></div>`;
  const bar = media.querySelector('.lightbox-player-bar span');
  const pctEl = media.querySelector('.vip-load-pct');
  const detail = media.querySelector('.lightbox-player-detail');
  try {
    const token = await ensureToken(false);
    if (seq !== lightboxLoadSeq) return;
    // Không kèm AbortSignal: iOS có thể tự huỷ fetch file lớn khi có signal.
    // Đóng hộp xem lớn thì stopLightboxMedia huỷ reader + seq chặn kết quả cũ.
    const res = await fetch(driveMediaUrl(driveId), {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (seq !== lightboxLoadSeq) return;
    if (!res.ok) {
      let msg = `HTTP ${res.status}`; let j = null;
      try { j = await res.json(); msg = (j.error && j.error.message) || msg; } catch (_) {}
      if (isAuthFailure(res.status, j)) throw authError();
      throw new Error('Drive chưa trả được file (' + msg + ').');
    }
    const len = Number(res.headers.get('content-length')) || total;
    const chunks = []; let loaded = 0;
    if (res.body && res.body.getReader) {
      const reader = res.body.getReader();
      lightboxReader = reader;
      for (;;) {
        const part = await reader.read();
        if (seq !== lightboxLoadSeq) { try { reader.cancel(); } catch (_) {} return; }
        if (part.done) break;
        chunks.push(part.value); loaded += part.value.length;
        const pct = len ? Math.min(100, Math.round(loaded / len * 100)) : 0;
        if (bar) bar.style.width = pct + '%';
        if (pctEl) pctEl.textContent = len ? pct + '%' : formatMB(loaded);
        if (detail) detail.textContent = (len ? pct + '% · ' : '') +
          formatMB(loaded) + (len ? ' / ' + formatMB(len) : ' đã tải');
        if (showWait) updateBusy({ loaded, total: len });
      }
    } else {
      const buf = await res.arrayBuffer();
      if (seq !== lightboxLoadSeq) return;
      chunks.push(new Uint8Array(buf)); loaded = buf.byteLength;
    }
    if (!loaded) throw new Error('Drive trả về file rỗng.');
    if (len && loaded < len) throw new Error(
      'Tải chưa đủ file (' + formatMB(loaded) + ' / ' + formatMB(len) + '), mạng có thể đã đứt giữa chừng.');
    const mime = lightboxMime(it, res.headers.get('content-type'));
    if (seq !== lightboxLoadSeq) return;
    if (it.isVideo) {
      // Không tự phát: tải xong là mất cử chỉ chạm, iOS chặn autoplay có
      // tiếng. Nút phát lớn ở giữa hiện rõ để anh chạm là phát ngay.
      // Lỗi decode (vd .mov) thử lại một lần với mime thay thế mp4/quicktime.
      let triedAlt = false;
      const mount = (type) => {
        if (lightboxObjectUrl) { try { URL.revokeObjectURL(lightboxObjectUrl); } catch (_) {} }
        lightboxObjectUrl = URL.createObjectURL(new Blob(chunks, { type }));
        mountVipPlayer(media, it, lightboxObjectUrl,
          `Đã tải ${formatMB(loaded)} · chạm nút phát lớn ở giữa để xem, kéo thanh cam-vàng để tua.`,
          () => {
            if (seq !== lightboxLoadSeq) return;
            if (!triedAlt) {
              triedAlt = true;
              mount(type === 'video/quicktime' ? 'video/mp4' : 'video/quicktime');
            } else {
              showLightboxMediaError(it, driveId,
                'iPhone chưa phát được định dạng video này trong app. Chạm Mở trên Drive ở dưới để xem.');
            }
          });
      };
      mount(mime);
    } else {
      lightboxObjectUrl = URL.createObjectURL(new Blob(chunks, { type: mime }));
      media.innerHTML = `<div class="vip-photo-frame"><img class="thumb-sharp vip-photo" src="${lightboxObjectUrl}" alt=""></div>`;
    }
  } catch (err) {
    if (seq !== lightboxLoadSeq) return;
    if (err && err.name === 'AbortError') return;
    const authMsg = (err && err.code === 'auth') ||
      /Đăng nhập|hết hạn/.test(String((err && err.message) || ''));
    showLightboxMediaError(it, driveId,
      'Chưa tải được ' + (it.isVideo ? 'video' : 'ảnh') + ' từ Drive: ' +
      ((err && err.message) || err) +
      (authMsg ? ' Đóng hộp này, chạm Đăng nhập ở màn hình chính rồi mở lại video. Mở bằng Safari thì Safari chưa có phiên đăng nhập của app đã cài.' : ''));
  } finally {
    // Chỉ phiên tải hiện tại mới được dọn reader/hộp chờ; tải cũ kết
    // thúc muộn không xoá tham chiếu của tải mới.
    if (seq === lightboxLoadSeq) {
      lightboxReader = null;
      if (showWait) hideBusy();
    }
  }
}
function showLightboxMediaError(it, driveId, message) {
  const media = $('lightbox-media');
  if (!media) return;
  media.innerHTML =
    `<div class="lightbox-wait">${escapeHtmlPhone(message)}<br>` +
    `<button type="button" class="lightbox-retry">Thử lại</button></div>`;
  const btn = media.querySelector('.lightbox-retry');
  if (btn) btn.addEventListener('click', () => loadLightboxDriveMedia(it, driveId));
}
function askLightboxVideoDownload(it, driveId) {
  const media = $('lightbox-media');
  if (!media) return;
  media.innerHTML =
    `<div class="lightbox-wait">Video này lớn (${formatMB(it.size)}). ` +
    `Phát trong app cần tải về máy trước, có thể tốn mạng và bộ nhớ.<br>` +
    `<button type="button" class="lightbox-retry">Tải để phát trong app</button></div>`;
  const btn = media.querySelector('.lightbox-retry');
  if (btn) btn.addEventListener('click', () => loadLightboxDriveMedia(it, driveId));
}
function openLightbox(it) {
  const box = $('lightbox'); const media = $('lightbox-media');
  if (!box || !media || !it) return;
  stopLightboxMedia();
  bindLightboxZoom();
  resetLightboxZoom();
  lightboxItemId = it.id;
  lightboxScrollY = window.scrollY || 0;
  const driveId = it.driveId || '';
  if (it.previewUrl) {
    if (it.isVideo) mountVipPlayer(media, it, it.previewUrl, '', null);
    else media.innerHTML = `<div class="vip-photo-frame"><img class="thumb-sharp vip-photo" src="${it.previewUrl}" alt=""></div>`;
  } else if (it.isVideo && driveId) {
    // v24: phát trực tiếp trong app bằng thẻ video gốc iPhone; video rất
    // lớn thì hỏi trước, nút Mở trên Drive ở dưới là đường dự phòng.
    if (lightboxVideoNeedsConfirm(it.size)) askLightboxVideoDownload(it, driveId);
    else loadLightboxDriveMedia(it, driveId);
  } else if (it.thumbnailLink) {
    media.innerHTML = `<div class="lightbox-wait">Đang lấy ảnh thật từ Drive…</div>` +
      `<div class="vip-photo-frame"><img class="thumb-sharp vip-photo" alt="" hidden></div>`;
    const img = media.querySelector('img');
    loadDriveThumb(img, { id: driveId, thumbnailLink: it.thumbnailLink }, 1600)
      .then((ok) => {
        const wait = media.querySelector('.lightbox-wait');
        if (wait) wait.textContent = ok ? '' : 'Chưa tải được ảnh lớn, chạm Mở trên Drive để xem.';
        if (wait && ok) wait.hidden = true;
      });
  } else if (driveId) {
    loadLightboxDriveMedia(it, driveId);
  } else {
    media.innerHTML = `<div class="lightbox-wait">${escapeHtmlPhone(it.unavailableText ||
      'Chưa lấy được ảnh thật từ Drive cho mục này.')}</div>`;
  }
  $('lightbox-caption').textContent = it.buildflowOnly
    ? [it.name, it.received ? '✓ Đã vào thư mục' : 'Chờ máy', it.displayPath]
      .filter(Boolean).join(' · ')
    : [it.name, it.projectCode, it.categoryName].filter(Boolean).join(' · ');
  const selBtn = $('lightbox-select');
  lightboxDriveUrl = it.webViewLink || driveViewUrl(driveId);
  lightboxRetry = Boolean(it.historyOnly && !driveId && !it.thumbnailLink);
  selBtn.hidden = !lightboxDriveUrl && !lightboxRetry &&
    Boolean(it.historyOnly || it.buildflowOnly);
  selBtn.textContent = lightboxDriveUrl ? 'Mở trên Drive'
    : lightboxRetry ? 'Thử lại tải ảnh'
    : (it.selected ? 'Bỏ chọn mục này' : 'Chọn mục này để gửi');
  box.hidden = false;
}
function closeLightbox() {
  resetLightboxZoom();
  stopLightboxMedia();
  hideBusy();
  const box = $('lightbox');
  if (box) box.hidden = true;
  const media = $('lightbox-media');
  if (media) media.innerHTML = '';
  lightboxItemId = '';
  lightboxDriveUrl = '';
  lightboxRetry = false;
  // v77: banner co dinh - dong xem anh KHONG scrollTo, KHONG an/hien
  // banner, KHONG doi khoa doc: banner dung yen nguyen vi tri va net
  // nhu truoc khi mo anh. Chi bo trang thai cuon sot.
  document.body.classList.remove('is-scrolling');
  if (window.__bfSyncAppPortraitLock) window.__bfSyncAppPortraitLock();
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
    categoryId: m.categoryId || '', categoryName: m.categoryName, date: m.date,
    sentAt: Date.now(), isVideo: Boolean(item.isVideo),
    driveFileId: item.driveFileId || '', photoId: m.photoId || '', diaryId: m.diaryId || '',
    size: item.size || 0, mime: item.mime || m.mime || '',
    batchId: item.batchId || m.batchId || '', durationSec: item.durationSec || m.durationSec || 0 });
  // Mục mới gửi: danh sách Drive của Lịch sử cần tải lại để hiện ngay.
  state.historyStale = true;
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
function historyDriveItemsAll() {
  return state.historyDriveItems || state.bfItems || [];
}
function historyMatch(x) {
  return matchHistoryDriveItem(x, historyDriveItemsAll());
}
function historyWaitLabel(st) {
  return {
    ready: 'Đang tải ảnh…', loading: 'Đang lấy ảnh từ Drive…',
    auth: 'Chưa đăng nhập Google', offline: 'Đang mất mạng',
    error: 'Chưa tải được ảnh', missing: 'Chưa thấy trên Drive',
    'no-thumb': 'Drive chưa có ảnh thu nhỏ'
  }[st] || 'Đang lấy ảnh…';
}
function historyThumbHtml(x, idx, matched, small) {
  const st = historyDriveState(x, matched, {
    loading: state.historyLoading, error: state.historyError,
    loaded: Boolean(state.historyDriveItems)
  });
  const dur = formatDuration((matched && matched.durationSec) || x.durationSec);
  return `<span class="history-thumb ${small ? 'small ' : ''}state-${st}" aria-hidden="true">` +
    `<span class="history-wait">${historyWaitLabel(st)}</span>` +
    (matched && matched.thumbnailLink
      ? `<img class="history-thumb-img" data-history-thumb="${idx}" alt="" loading="lazy" decoding="async" hidden>` : '') +
    (x.isVideo ? `<span class="bf-play"></span>${dur ? `<span class="media-duration">${dur}</span>` : ''}` : '') +
    `</span>`;
}
function historyStatusHtml(filtered) {
  let text = '';
  if (state.historyLoading) text = 'Đang lấy ảnh thật từ Drive…';
  else if (state.historyError === 'auth') text = 'Chưa đăng nhập Google nên chưa hiện được ảnh thật.';
  else if (state.historyError === 'offline') text = 'Đang mất mạng nên chưa lấy được ảnh thật từ Drive.';
  else if (state.historyError) text = 'Chưa tải được ảnh thật từ Drive.';
  else if (state.historyDriveItems) {
    const missing = filtered.filter(x => {
      const m = historyMatch(x);
      return !m || !m.thumbnailLink;
    }).length;
    if (missing) text = missing + ' mục chưa có ảnh thu nhỏ trên Drive.';
  }
  if (!text) return '';
  return `<div class="history-status"><span>${escapeHtmlPhone(text)}</span>` +
    (state.historyLoading ? '' :
      '<button type="button" class="btn ghost small" data-history-retry>Làm mới</button>') +
    '</div>';
}
function loadHistoryThumbs(log) {
  document.querySelectorAll('[data-history-thumb]').forEach(img => {
    const x = log[Number(img.dataset.historyThumb)];
    const matched = x && historyMatch(x);
    if (matched) loadDriveThumb(img, matched, 400);
  });
}
async function ensureHistoryDrive(force) {
  if (state.historyLoading) return;
  if (!force && state.historyError) return;
  if (!force && state.historyDriveItems && !state.historyStale) return;
  if (state.tab !== 'history' && !force) return;
  if (!navigator.onLine) { state.historyError = 'offline'; renderSent(); return; }
  if (!state.token || state.tokenExp <= Date.now() + 60000) {
    state.historyError = 'auth'; renderSent(); return;
  }
  state.historyLoading = true; state.historyError = ''; renderSent();
  try {
    // Chỉ tìm thư mục có sẵn, Lịch sử không tự tạo thư mục trên Drive.
    if (!state.inboxId) {
      const root = state.rootId ? { id: state.rootId }
        : await driveFind(state.config.folder, '', 'application/vnd.google-apps.folder');
      if (root) {
        state.rootId = root.id;
        const inbox = await driveFind('Hộp đến', root.id,
          'application/vnd.google-apps.folder');
        if (inbox) state.inboxId = inbox.id;
      }
    }
    if (!state.inboxId) {
      state.historyDriveItems = [];
    } else {
      const files = await fetchAllBuildflowFiles(state.inboxId);
      state.historyDriveItems = normalizeBuildflowItems(files, {}, state.projects);
      if (!state.bfLoaded) state.bfItems = state.historyDriveItems;
    }
    state.historyStale = false;
  } catch (err) {
    state.historyError = err && err.code === 'auth' ? 'auth'
      : (!navigator.onLine ? 'offline' : 'error');
  } finally {
    state.historyLoading = false;
    renderSent();
  }
}
function renderSent() {
  const log = sentLog();
  const today = new Date().toDateString();
  const todayCount = log.filter(x => new Date(x.sentAt).toDateString() === today).length;
  $('sent-summary').textContent = log.length ? `${log.length} mục · hôm nay ${todayCount}` : 'Chưa gửi mục nào';
  // #308 lưới/danh sách + #292 lọc hạng mục; nhớ kiểu xem.
  try {
    const savedView = localStorage.getItem('bfph-history-view');
    if (savedView === 'grid' || savedView === 'list') state.historyView = savedView;
  } catch (_) {}
  const cats = historyCategories(log);
  if (state.historyFilter && !cats.includes(state.historyFilter)) state.historyFilter = '';
  const controls = $('history-controls');
  if (controls) {
    controls.hidden = !log.length;
    $('history-filters').innerHTML =
      `<button type="button" class="history-filter${!state.historyFilter ? ' active' : ''}" data-history-filter="">Tất cả</button>` +
      cats.map(n => `<button type="button" class="history-filter${state.historyFilter === n ? ' active' : ''}" data-history-filter="${escapeHtmlPhone(n)}">${escapeHtmlPhone(n)}</button>`).join('');
    document.querySelectorAll('[data-history-view]').forEach(b =>
      b.classList.toggle('active', b.dataset.historyView === state.historyView));
  }
  const filtered = filterHistory(log.slice(0, 100), state.historyFilter);
  if (!log.length) {
    $('sent-list').innerHTML = `<div class="empty-state glass-empty">
      <div class="empty-icon" aria-hidden="true">${lineIcon('history')}</div>
      <b>Chưa có lịch sử gửi</b>
      <span>Chưa có mục nào đã gửi.</span>
      <button class="btn main" type="button" data-empty-capture>Chụp ảnh</button></div>`;
    return;
  }
  // Ảnh thật từ Drive (thumbnail, không tải file gốc nặng cho lưới);
  // mục cũ đối chiếu theo tên + dự án/hạng mục, không bịa ảnh thu nhỏ.
  ensureHistoryDrive(false);
  if (!filtered.length) {
    $('sent-list').innerHTML = `<div class="empty-state glass-empty">
      <div class="empty-icon" aria-hidden="true">${lineIcon('search')}</div>
      <b>Không có mục thuộc hạng mục này</b>
      <span>Không có mục nào khớp bộ lọc.</span></div>`;
    return;
  }
  const statusHtml = historyStatusHtml(filtered);
  if (state.historyView === 'grid') {
    $('sent-list').innerHTML = statusHtml + '<div class="history-grid">' + filtered.map((x, i) => {
      const idx = log.indexOf(x);
      const d = String(x.date || '').split('-').reverse().join('/');
      return `<button type="button" class="history-card fan-card" data-history-index="${idx}" style="--fan:${(i % 5) - 2}">
        ${historyThumbHtml(x, idx, historyMatch(x), false)}
        <b>${escapeHtmlPhone(x.name)}</b>
        <span>${escapeHtmlPhone([x.projectCode, x.categoryName, d].filter(Boolean).join(' · '))}</span>
        <em>✓ Đã gửi</em></button>`;
    }).join('') + '</div>';
    loadHistoryThumbs(log);
    return;
  }
  const batches = sentBatches(filtered);
  const dayLabel = (ts) => {
    const d = new Date(ts); const now = new Date();
    const y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === now.toDateString()) return 'Hôm nay · ' + d.toLocaleDateString('vi-VN');
    if (d.toDateString() === y.toDateString()) return 'Hôm qua · ' + d.toLocaleDateString('vi-VN');
    return d.toLocaleDateString('vi-VN');
  };
  let html = statusHtml; let lastDay = ''; const perDay = {};
  for (const b of batches) {
    const day = dayLabel(b.sentAt);
    perDay[day] = (perDay[day] || 0) + 1;
    if (day !== lastDay) { html += `<div class="sent-day">${day}</div>`; lastDay = day; }
    const catCounts = {};
    b.photos.forEach(x => { catCounts[x.categoryName || 'Khác'] = (catCounts[x.categoryName || 'Khác'] || 0) + 1; });
    const t = new Date(b.sentAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
    const chips = Object.entries(catCounts).map(([n, c]) =>
      `<span class="chip">${escapeHtmlPhone(n)} · ${c} mục</span>`).join('');
    const photos = b.photos.map(x => {
      const idx = log.indexOf(x);
      const d = String(x.date || '').split('-').reverse().join('/');
      return `<button type="button" class="history-row" data-history-index="${idx}">
        ${historyThumbHtml(x, idx, historyMatch(x), true)}
        <span class="history-row-main"><b>${escapeHtmlPhone(x.name)}</b>
        <small>✓ Đã gửi · ${escapeHtmlPhone(x.categoryName || '')}${d ? ' · ' + d : ''}</small></span>
      </button>`;
    }).join('');
    html += `<div class="batch" data-batch="${escapeHtmlPhone(b.key)}">
      <div class="batch-top"><b>Đợt ${perDay[day]} · ${t}</b><span class="batch-count">${b.photos.length} mục ✓</span></div>
      <div class="batch-proj">${escapeHtmlPhone(b.projectCode || '')}${b.projectName ? ' — ' + escapeHtmlPhone(b.projectName) : ''}</div>
      <div class="chips">${chips}</div>
      <div class="batch-photos" hidden>${photos}</div>
    </div>`;
  }
  $('sent-list').innerHTML = html;
  loadHistoryThumbs(log);
}

// ---------- Tab BuildFlow: tải + hiện lưới (chỉ xem, không sửa Drive) ----------
const bfThumbCache = new Map();
const BF_THUMB_CACHE_MAX = 60;
function thumbCacheSet(cache, key, url, revoke) {
  if (cache.has(key)) {
    const old = cache.get(key);
    cache.delete(key);
    if (old !== url && revoke) revoke(old);
  }
  cache.set(key, url);
  while (cache.size > BF_THUMB_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    const evicted = cache.get(oldest);
    cache.delete(oldest);
    if (revoke) revoke(evicted);
  }
}
function bfEmptyHtml(kind, title, text) {
  return `<div class="empty-state glass-empty">
    <div class="empty-icon" aria-hidden="true">${lineIcon(kind)}</div>
    <b>${escapeHtmlPhone(title)}</b><span>${escapeHtmlPhone(text)}</span></div>`;
}
function renderBuildflow() {
  const box = $('bf-content'); const filtersBox = $('bf-filters');
  const summary = $('bf-summary');
  if (!box) return;
  const items = state.bfItems;
  const waiting = items.filter(i => i.status === 'waiting').length;
  const received = items.length - waiting;
  if (summary) summary.textContent = state.bfLoading ? 'Đang tải danh sách từ Drive…'
    : items.length
      ? `${items.length} mục trên Drive · ${received} đã vào thư mục · ${waiting} chờ máy`
      : 'Xem lại ảnh/video đã gửi lên Drive và trạng thái về thư mục BuildFlow.';
  if (filtersBox) {
    const opts = buildflowFilterOptions(items);
    const chip = (attr, val, label, active) =>
      `<button type="button" class="history-filter${active ? ' active' : ''}" ${attr}="${escapeHtmlPhone(val)}">${escapeHtmlPhone(label)}</button>`;
    filtersBox.innerHTML = items.length ? (
      '<div class="bf-filter-row">' +
        chip('data-bf-project', '', 'Tất cả dự án', !state.bfProjectFilter) +
        opts.projects.map(p => chip('data-bf-project', p.code,
          p.code, state.bfProjectFilter === p.code)).join('') + '</div>' +
      '<div class="bf-filter-row">' +
        chip('data-bf-category', '', 'Tất cả hạng mục', !state.bfCategoryFilter) +
        opts.categories.map(n => chip('data-bf-category', n, n,
          state.bfCategoryFilter === n)).join('') +
        `<button type="button" class="history-filter bf-waiting-chip${state.bfWaitingOnly ? ' active' : ''}" data-bf-waiting="1">Chờ về máy · ${waiting}</button></div>`
    ) : '';
  }
  if (state.bfLoading && !items.length) {
    box.innerHTML = bfEmptyHtml('tray', 'Đang tải từ Drive…',
      'Đang lấy danh sách ảnh/video đã gửi, chờ một chút.');
    return;
  }
  if (state.bfError === 'auth') {
    box.innerHTML = bfEmptyHtml('history', 'Chưa đăng nhập Google',
      'Chạm Đăng nhập ở phía trên rồi quay lại tab này để xem ảnh đã gửi.');
    return;
  }
  if (state.bfError === 'offline') {
    box.innerHTML = bfEmptyHtml('offline', 'Đang mất mạng',
      'Tab này đọc danh sách từ Google Drive, có mạng rồi chạm Làm mới.');
    return;
  }
  if (state.bfError) {
    box.innerHTML = bfEmptyHtml('search', 'Chưa tải được danh sách',
      state.bfError + ' Chạm Làm mới để thử lại.');
    return;
  }
  if (!items.length) {
    box.innerHTML = bfEmptyHtml('tray', 'Chưa có ảnh nào trên Drive',
      'Chụp ảnh/video rồi bấm Gửi, mục đã lên Drive sẽ hiện ở đây.');
    return;
  }
  const filtered = filterBuildflowItems(items, {
    project: state.bfProjectFilter, category: state.bfCategoryFilter,
    waitingOnly: state.bfWaitingOnly
  });
  if (!filtered.length) {
    box.innerHTML = bfEmptyHtml('search', 'Không có mục khớp bộ lọc',
      'Chạm “Tất cả” hoặc bỏ lọc Chờ về máy để xem toàn bộ.');
    return;
  }
  box.innerHTML = '<div class="bf-grid">' + filtered.map(it => {
    const d = String(it.date || '').split('-').reverse().join('/');
    return `<button type="button" class="bf-card" data-bf-id="${escapeHtmlPhone(it.id)}">
      <span class="bf-thumb"><span class="history-wait">${it.thumbnailLink ? 'Đang tải ảnh…' : 'Drive chưa có ảnh thu nhỏ'}</span>
        ${it.thumbnailLink ? `<img class="bf-thumb-img" data-bf-thumb="${escapeHtmlPhone(it.id)}" alt="" loading="lazy" decoding="async" hidden>` : ''}
        ${it.isVideo ? '<span class="bf-play" aria-hidden="true"></span>' : ''}
        <span class="bf-badge ${it.received ? 'ok' : 'wait'}">${it.received ? '✓' : 'Chờ máy'}</span>
      </span>
      <b>${escapeHtmlPhone(it.name)}</b>
      <span>${escapeHtmlPhone([it.projectCode, it.categoryName, d].filter(Boolean).join(' · '))}</span>
      <em class="${it.received ? 'ok' : 'wait'}">${it.received ? '✓ Đã vào thư mục' : 'Chờ máy'}</em>
      <small>${escapeHtmlPhone(it.displayPath)}</small>
    </button>`;
  }).join('') + '</div>';
  box.querySelectorAll('[data-bf-thumb]').forEach(img => {
    const it = items.find(x => x.id === img.dataset.bfThumb);
    if (it) loadBfThumb(img, it);
  });
}
async function loadDriveThumb(img, it, size) {
  const url = buildflowThumbUrl(it && it.thumbnailLink, size || 400);
  if (!url || !img) return false;
  const cacheKey = (it.id || url) + '@' + (size || 400);
  const show = (src) => { img.src = src; img.hidden = false; };
  if (bfThumbCache.has(cacheKey)) {
    const hit = bfThumbCache.get(cacheKey);
    bfThumbCache.delete(cacheKey); bfThumbCache.set(cacheKey, hit);
    show(hit); return true;
  }
  try {
    // Thumbnail Drive cần xác thực: tải bằng token rồi hiện blob,
    // không tải file gốc nặng về chỉ để hiện lưới/xem lớn.
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${state.token}` } });
    if (!res.ok) throw new Error('thumb ' + res.status);
    const blobUrl = URL.createObjectURL(await res.blob());
    thumbCacheSet(bfThumbCache, cacheKey, blobUrl, (u) => {
      if (String(u).startsWith('blob:')) { try { URL.revokeObjectURL(u); } catch (_) {} }
    });
    show(blobUrl);
    return true;
  } catch (_) {
    // Dự phòng: để trình duyệt tự tải (có thể có sẵn phiên Google);
    // lỗi nữa thì giữ khung chờ trung thực phía dưới.
    return new Promise((resolve) => {
      img.onload = () => resolve(true);
      img.onerror = () => {
        img.hidden = true;
        const wait = img.parentElement &&
          img.parentElement.querySelector('.history-wait');
        if (wait) wait.textContent = 'Chưa tải được ảnh';
        resolve(false);
      };
      show(url);
    });
  }
}
function loadBfThumb(img, it) { return loadDriveThumb(img, it, 400); }
async function loadBuildflow(showMsg) {
  if (state.bfLoading) return;
  if (!navigator.onLine) { state.bfError = 'offline'; renderBuildflow(); return; }
  if (!state.token || state.tokenExp <= Date.now() + 60000) {
    state.bfError = 'auth'; renderBuildflow(); return;
  }
  state.bfLoading = true; state.bfError = ''; renderBuildflow();
  try {
    // Chỉ tìm thư mục có sẵn, tab xem không tự tạo thư mục trên Drive.
    if (!state.inboxId) {
      const root = state.rootId ? { id: state.rootId }
        : await driveFind(state.config.folder, '', 'application/vnd.google-apps.folder');
      if (root) {
        state.rootId = root.id;
        const inbox = await driveFind('Hộp đến', root.id,
          'application/vnd.google-apps.folder');
        if (inbox) state.inboxId = inbox.id;
      }
    }
    if (!state.inboxId) {
      state.bfItems = []; state.bfLoaded = true; return;
    }
    const files = await fetchAllBuildflowFiles(state.inboxId);
    let items = normalizeBuildflowItems(files, {}, state.projects);
    // Mục đã có dấu xác nhận: đọc sidecar JSON (nhỏ) để lấy đường dẫn
    // đầy đủ + tên dự án. Lỗi từng file thì bỏ qua, giữ đường dẫn suy từ
    // metadata dự án/hạng mục.
    const jsonByPhotoId = {};
    await Promise.all(items.filter(i => i.received && i.sidecarId).map(async (i) => {
      try { jsonByPhotoId[i.photoId] = await driveDownloadJson(i.sidecarId); }
      catch (_) {}
    }));
    if (Object.keys(jsonByPhotoId).length) {
      items = normalizeBuildflowItems(files, jsonByPhotoId, state.projects);
    }
    state.bfItems = items;
    state.bfLoaded = true;
    state.historyDriveItems = items;
    state.historyError = '';
    state.historyStale = false;
    if (state.tab === 'history') renderSent();
  } catch (err) {
    state.bfError = err && err.code === 'auth' ? 'auth'
      : (!navigator.onLine ? 'offline' : (err.message || 'Lỗi không rõ.'));
    if (showMsg) toast(err.message);
  } finally {
    state.bfLoading = false;
    renderBuildflow();
  }
}

async function updateStorageWarning(queueBytes) {
  const el = $('storage-warn');
  const meter = $('storage-meter');
  try {
    if (!navigator.storage || !navigator.storage.estimate) {
      if (el) el.hidden = true;
      if (meter) meter.hidden = true;
      return;
    }
    const est = await navigator.storage.estimate();
    const draftBytes = state.staged.reduce((sum, i) => sum + (i.size || 0), 0);
    const warn = storageRisk(est.usage || 0, est.quota || 0, (queueBytes || 0) + draftBytes);
    if (el) { el.textContent = warn; el.hidden = !warn; }
    if (meter && est.quota) {
      const pct = Math.min(100, Math.round((est.usage || 0) * 100 / est.quota));
      meter.hidden = false;
      $('storage-pct').textContent = pct + '%';
      const bar = $('storage-bar');
      bar.style.width = pct + '%';
      bar.parentElement.classList.toggle('hot', pct >= 80);
      $('storage-text').textContent =
        'Đã dùng ' + formatMB(est.usage || 0) + ' / ' + formatMB(est.quota) +
        (draftBytes ? ' · nháp chưa gửi ' + formatMB(draftBytes) : '');
    } else if (meter) meter.hidden = true;
  } catch (_) { if (el) el.hidden = true; if (meter) meter.hidden = true; }
}
function renderSendPill(items, prog) {
  const pill = $('send-pill');
  if (!pill) return;
  const photos = (items || []).filter(i => i.kind === 'photo');
  const count = state.processing ? Math.max(photos.length, state.sendTotal - state.sendDone) : photos.length;
  let text = '';
  let cls = '';
  if (state.processing) {
    text = 'Đang gửi ' + count + ' mục · ' + prog.pct + '%';
  } else if (photos.length && !navigator.onLine) {
    text = 'Mất mạng · dừng ở ' + prog.pct + '%'; cls = 'offline';
  } else if (photos.length && state.sendState === 'auth') {
    text = 'Hết phiên đăng nhập · dừng ở ' + prog.pct + '%'; cls = 'auth';
  } else if (photos.length && photos.every(i => isQueuePaused(i))) {
    text = 'Đã tạm dừng · giữ ' + prog.pct + '%'; cls = 'paused';
  } else if (photos.length && photos.some(i => i.status === 'error')) {
    text = 'Có mục lỗi · đã đạt ' + prog.pct + '% · app sẽ thử lại'; cls = 'error';
  } else if (photos.length && prog.loaded > 0) {
    text = 'Chờ gửi tiếp · ' + prog.pct + '%';
  }
  pill.hidden = !text;
  pill.className = cls;
  if (text) $('send-pill-text').textContent = text;
}
let renderQueueRunning = false;
let renderQueueAgain = false;
let renderQueueTimer = 0;
let renderQueueLastAt = 0;
function renderQueue() {
  // Gộp nhiều yêu cầu vẽ liên tiếp (tiến độ gửi) để không đọc IndexedDB
  // và dựng lại DOM dồn dập làm giật màn hình.
  if (renderQueueRunning) { renderQueueAgain = true; return Promise.resolve(); }
  const wait = Math.max(0, 90 - (Date.now() - renderQueueLastAt));
  if (wait > 0) {
    if (!renderQueueTimer) {
      renderQueueTimer = setTimeout(() => { renderQueueTimer = 0; renderQueue(); }, wait);
    }
    return Promise.resolve();
  }
  renderQueueRunning = true;
  renderQueueLastAt = Date.now();
  return renderQueueNow().catch(() => {}).finally(() => {
    renderQueueRunning = false;
    if (renderQueueAgain) { renderQueueAgain = false; renderQueue(); }
  });
}
async function renderQueueNow() {
  const items = (await queueAllMerged().catch(() => []))
    .filter(it => !(isPendingDelete('queue', it.id) && pendingDelete.phase !== 'leaving'));
  const sum = queueSummary(items);
  const title = $('queue-title');
  const badge = $('queue-badge');
  if (badge) { badge.hidden = !sum.total; badge.textContent = String(sum.total); }
  // Tiến độ tổng: đợt đang gửi dùng mẫu số cố định của đợt; ngoài đợt
  // (mở lại app/offline/lỗi) tính từ uploadedBytes đã lưu + mục vừa xong.
  const bp = state.batchItems.length
    ? batchProgress(state.batchItems, state.progress, state.doneRows)
    : null;
  const prog = bp || totalProgress(items, state.progress, state.doneRows);
  if (state.processing && (sum.total || state.sendTotal)) {
    const cur = Math.min(state.sendDone + 1, state.sendTotal || sum.total);
    title.textContent = `Đang gửi ${cur}/${state.sendTotal || sum.total}`;
    $('queue-summary').textContent = 'Giữ app mở tới khi xong · % theo dung lượng Drive đã nhận';
  } else {
    title.textContent = 'Hàng chờ gửi';
    const mediaCount = items.filter(i => i.kind === 'photo').length;
    $('queue-summary').textContent = sum.total
      ? `${mediaCount} ảnh/video${sum.total - mediaCount ? ` + ${sum.total - mediaCount} bản ghi` : ''} đang chờ (${formatMB(sum.bytes)})${navigator.onLine ? '' : ' · đang mất mạng'}`
      : 'Không có ảnh/video nào đang chờ.';
  }
  // Panel thanh % tổng + vòng %
  const panel = $('send-panel');
  const showPanel = prog.total > 0 && (state.processing || prog.loaded > 0 ||
    items.some(i => i.status === 'error' || i.status === 'sending' || isQueuePaused(i)) || state.doneRows.length);
  if (panel) {
    panel.hidden = !showPanel;
    if (showPanel) {
      $('send-ring').style.background =
        `conic-gradient(#38bdf8 ${prog.pct}%, var(--progress-track) ${prog.pct}%)`;
      $('send-ring-pct').textContent = prog.pct + '%';
      $('send-total-pct').textContent = prog.pct + '%';
      $('send-total-bar').style.width = prog.pct + '%';
      $('send-total-bar').parentElement.classList.toggle('done', prog.pct >= 100);
      $('send-panel-title').textContent = state.processing ? 'Đang gửi lên Drive'
        : (!navigator.onLine ? 'Mất mạng, dừng tại chỗ đã gửi'
          : (prog.pct >= 100 ? 'Đã gửi xong' : 'Tiến độ gửi'));
      $('send-mb').textContent = 'Đã gửi ' + formatMB(prog.loaded) + ' / ' + formatMB(prog.total);
      const se = state.processing ? speedEta(state.speedSamples, prog.total, Date.now()) : null;
      if (se && se.bps > 200 * 1024) state.lastSendBps = se.bps;
      $('send-speed').textContent = se
        ? (se.bps / 1048576).toFixed(1) + ' MB/s · ' + formatEta(se.etaSec) + ' (ước tính)'
        : '';
    }
  }
  renderSendPill(items, prog);
  const doneHtml = state.doneRows.map(d =>
    `<li><div class="q-top"><span class="q-label">✓ ${escapeHtmlPhone(d.label)}</span><span class="st done q-pct">100%</span></div><div class="progress done"><i style="width:100%"></i></div><div class="q-meta">${formatMB(d.size)} · Drive đã xác nhận</div></li>`).join('');
  $('queue-list').innerHTML = doneHtml + items.map(it => {
    const label = it.kind === 'record'
      ? (it.record.type === 'construction-diary'
          ? `Nhật ký thi công ${String(it.record.date || '').split('-').reverse().join('/')} · ${(it.record.project && it.record.project.code) || ''}`
          : it.record.type === 'project'
          ? `Dự án mới: ${it.record.project.code} — ${it.record.project.name}`
          : `Hạng mục mới: ${it.record.category.name}`)
      : `${it.name} · ${it.meta.projectCode} → ${it.meta.categoryName}`;
    const loaded = itemLoadedBytes(it, state.progress);
    const pct = progressPct(loaded, it.size || 0);
    let st = 'Chờ gửi · 0%';
    if (it.kind === 'record') st = it.status === 'sending' ? 'Đang gửi…' : 'Đang chờ';
    else if (isQueuePaused(it)) st = queuePauseLabel(it, pct);
    else if (it.status === 'sending') st = 'Đang gửi · ' + pct + '%';
    else if (it.status === 'error' && it.nextRetryAt > Date.now()) {
      const t = new Date(it.nextRetryAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      st = `Lỗi · giữ ${pct}% · thử lại ${t}`;
    } else if (it.status === 'error') st = `Lỗi · giữ ${pct}%`;
    else if (loaded > 0) st = `Chờ gửi tiếp · ${pct}%`;
    const mb = it.kind === 'photo'
      ? `${loaded ? formatMB(loaded) + ' / ' : ''}${formatMB(it.size || 0)}${it.isVideo ? ' · video' : ''}`
      : '';
    const barCls = it.status === 'error' ? 'progress error' : 'progress';
    const paused = isQueuePaused(it);
    return `<li data-queue-id="${it.id}" class="swipe-row${paused ? ' is-paused' : ''}${isPendingDelete('queue', it.id) ? ' delete-leaving' : '' }"><div class="q-top"><span class="q-label">${escapeHtmlPhone(label)}${it.error && !paused ? `<br><small>${escapeHtmlPhone(it.error)}</small>` : ''}</span><span class="st${it.status === 'error' ? ' err' : ''} q-pct">${escapeHtmlPhone(st)}</span><span class="q-actions"><button type="button" class="queue-pause${paused ? ' is-paused' : ''}" data-id="${it.id}" aria-label="${paused ? 'Gửi tiếp mục này' : 'Tạm dừng gửi mục này'}" aria-pressed="${paused}">${lineIcon(paused ? 'play' : 'pause')}</button><button type="button" class="queue-del" data-id="${it.id}" aria-label="Xoá mục chờ">${trashIcon()}</button></span></div><div class="${barCls}"><i style="width:${it.kind === 'photo' ? pct : 0}%"></i></div>${mb ? `<div class="q-meta">${mb}${paused ? '' : ''}</div>` : ''}</li>`;
  }).join('');
  const empty = $('queue-empty');
  if (empty) {
    empty.hidden = Boolean(items.length || state.doneRows.length);
    if (!empty.hidden) {
      $('queue-empty-icon').innerHTML = lineIcon(navigator.onLine ? 'tray' : 'offline');
      $('queue-empty-title').textContent = navigator.onLine ? 'Hàng chờ trống' : 'Đang mất mạng, hàng chờ trống';
      $('queue-empty-text').textContent = navigator.onLine
        ? 'Chụp xong bấm Gửi, tiến độ % sẽ chạy ở đây.'
        : 'Cứ chụp bình thường, ảnh/video xếp hàng trong máy và tự gửi khi có mạng lại.';
    }
  }
  const offlineBox = $('queue-offline');
  if (offlineBox) offlineBox.hidden = navigator.onLine || !items.length;
  // Lịch sử ẩn không dựng lại DOM mỗi lần tiến độ gửi; mở tab Lịch sử
  // sẽ vẽ mới. Ước lượng bộ nhớ cũng giãn cách, trừ khi đang xem hàng chờ.
  if (state.tab === 'history') renderSent();
  const nowMs = Date.now();
  if (state.tab === 'queue' || nowMs - (state.lastStorageCheckAt || 0) > 10000) {
    state.lastStorageCheckAt = nowMs;
    updateStorageWarning(sum.bytes);
  }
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
function applyDestinationToSelected(items, proj, cat, note) {
  const changed = [];
  for (const it of items || []) {
    if (!it || !it.selected) continue;
    const next = {
      projectCode: proj ? proj.code : '',
      projectName: proj ? proj.name : '',
      categoryId: cat ? cat.id : '',
      categoryName: cat ? cat.name : ''
    };
    if (note != null) next.note = note;
    if (Object.keys(next).some(k => (it[k] || '') !== next[k])) {
      Object.assign(it, next);
      changed.push(it);
    }
  }
  return changed;
}
async function syncSelectedDestination(includeNote) {
  const proj = selectedProject();
  const cat = categoriesOf(proj ? proj.code : '')
    .find(c => c.id === $('category-select').value) || null;
  const changed = applyDestinationToSelected(
    state.staged, proj, cat, includeNote ? $('note').value.trim() : null);
  if (!changed.length) { renderStaged(); return changed; }
  renderStaged();
  const results = await Promise.allSettled(changed.map(it => persistDraftMeta(it)));
  if (results.some(r => r.status === 'rejected')) {
    toast('Đã đổi nơi gửi trên màn hình nhưng chưa lưu bền được vào nháp. Đừng đóng app vội.', 8000);
  }
  return changed;
}
function selectedDestinationLabel(items) {
  const list = items || [];
  const chosen = list.filter(it => it && it.selected);
  const head = `Đã chọn ${chosen.length}/${list.length}`;
  if (!chosen.length) return head + ' · chạm ô để chọn';
  const dests = [];
  const seen = new Set();
  for (const it of chosen) {
    const proj = it.projectCode || it.projectName || '';
    const cat = it.categoryName || '';
    const key = proj + '|' + cat;
    if (!seen.has(key)) { seen.add(key); dests.push([proj, cat].filter(Boolean).join(' · ')); }
  }
  if (dests.length > 1) return `${head} · ${dests.length} nơi gửi`;
  return dests[0] ? `${head} · ${dests[0]}` : head + ' · chưa có nơi gửi';
}
function renderStaged() {
  const box = $('staging');
  const n = state.staged.length;
  box.hidden = !n;
  $('staging-title').textContent = `Ảnh & video sắp gửi (${n})`;
  const cloud = $('draft-cloud');
  if (cloud) {
    const cloudText = $('draft-cloud-text');
    if (cloudText) cloudText.textContent = n
      ? `Đã lưu nháp ${n} mục trên máy · đóng app mở lại vẫn còn`
      : 'Nháp tự lưu trên máy, đóng app mở lại vẫn còn';
    cloud.classList.toggle('saved', n > 0);
  }
  const selCount = state.staged.filter(it => it.selected).length;
  $('send-staged').textContent = selCount ? `Gửi ${selCount} mục đã chọn` : 'Gửi · chưa chọn ảnh';
  $('selected-count').textContent = selectedDestinationLabel(state.staged);
  $('staging-list').innerHTML = state.staged.map(it => `
    <div class="staged ${it.selected ? 'selected' : 'unselected'}${isPendingDelete('staged', it.id) ? ' delete-leaving' : ''}" data-id="${it.id}" role="button" tabindex="0" aria-pressed="${it.selected ? 'true' : 'false'}" aria-label="${it.selected ? 'Đã chọn, sẽ gửi. Chạm để bỏ chọn' : 'Chưa chọn, giữ lại trong nháp. Chạm để chọn'}">
      ${it.isVideo ? `<video class="thumb-blur" src="${it.previewUrl}" muted playsinline preload="metadata"></video><span class="vid-chip">${lineIcon('play')}${it.recovered ? 'VIDEO KHÔI PHỤC' : 'VIDEO'}</span>` : `<img class="thumb-blur" src="${it.previewUrl}" alt="" loading="lazy" decoding="async">`}
      <button type="button" class="pick" data-id="${it.id}" aria-pressed="${it.selected ? 'true' : 'false'}" aria-label="${it.selected ? 'Đã chọn, sẽ gửi. Chạm để bỏ chọn' : 'Chưa chọn, giữ lại. Chạm để chọn'}">${it.selected ? '✓' : ''}</button>
      ${it.draftError ? '<span class="draft-error-chip" aria-label="Chưa lưu bền được">! CHƯA LƯU BỀN</span>' : ''}
      <span class="cat-chip">${escapeHtmlPhone([it.projectCode, it.categoryName || 'Chưa chọn hạng mục'].filter(Boolean).join(' · '))}</span>
    </div>`).join('');
}
async function addPhotos(files, opts) {
  const list = Array.from(files || []);
  const totalBytes = list.reduce((sum, f) => sum + (f.size || 0), 0);
  if (!opts || !opts.__busyShown) {
    if (isHeavyWork(list.length, totalBytes)) {
      return withBusy({ text: list.some(f => (f.type || '').startsWith('video/'))
        ? 'Đang chuẩn bị video nặng… Đừng tắt app, xong em mở ngay.'
        : 'Đang chuẩn bị nhiều ảnh… Đừng tắt app, xong em mở ngay.',
        loaded: 0, total: totalBytes },
        (update) => addPhotos(list, Object.assign({}, opts, {
          __busyShown: true, __busyUpdate: update, __busyTotal: totalBytes })));
    }
  }
  // Chụp/chọn đưa vào khu sắp gửi VÀ ghi nháp bền ngay xuống máy:
  // đóng app/hết pin/mở lại vẫn còn nguyên, chưa cần bấm Gửi.
  const o = opts || {};
  let busyDoneBytes = 0;
  const proj = selectedProject();
  const cat = categoriesOf(proj ? proj.code : '')
    .find(c => c.id === $('category-select').value);
  let added = 0;
  let draftFailures = 0;
  const skippedUnsupported = [];
  for (const file of Array.from(files || [])) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const isVideo = (file.type && file.type.startsWith('video/')) ||
      ['mp4', 'mov', 'm4v', 'webm'].includes(ext);
    const okType = isVideo || (file.type && file.type.startsWith('image/')) ||
      ['heic', 'heif', 'jpg', 'jpeg', 'png', 'webp', 'gif'].includes(ext);
    if (!okType) { skippedUnsupported.push(file.name); continue; }
    const maxBytes = isVideo ? 500 * 1024 * 1024 : 50 * 1024 * 1024;
    if (file.size > maxBytes) { toast(`${isVideo ? 'Video' : 'Ảnh'} ${file.name} vượt quá ${isVideo ? 500 : 50} MB.`); continue; }
    // Giữ Blob gốc (file-backed) thay vì nạp ArrayBuffer: video lớn
    // không nhân bản sao vào RAM. Chỉ khi ghi nháp bền mới chuyển đổi
    // tạm thời trong persistDraft.
    let blob = file;
    let name = file.name;
    let mime = file.type || '';
    if (ext === 'heic' || ext === 'heif' || /heic|heif/.test(mime)) {
      try {
        const jpegBytes = await heicToJpegBytes(file);
        blob = new Blob([jpegBytes], { type: 'image/jpeg' });
        name = file.name.replace(/\.[^.]+$/, '') + '.jpg';
        mime = 'image/jpeg';
      } catch (err) {
        mime = file.type || 'image/heic';
        toast('Không chuyển được ảnh HEIC ' + file.name + ' sang JPG (' +
          ((err && err.message) || err) + '). App giữ file HEIC gốc; máy tính/BuildFlow có thể chưa xem trước được.', 10000);
      }
    }
    const finalMime = mime || (isVideo ? 'video/mp4' : 'image/jpeg');
    const it = {
      id: uid(), name, mime: finalMime, blob, isVideo,
      size: blob.size, lastModified: file.lastModified || Date.now(),
      createdAt: Date.now() + added,
      previewUrl: URL.createObjectURL(blob),
      selected: o.selected != null ? Boolean(o.selected) : true,
      projectCode: o.projectCode != null ? o.projectCode : (proj ? proj.code : ''),
      projectName: o.projectName != null ? o.projectName : (proj ? proj.name : ''),
      categoryId: o.categoryId != null ? o.categoryId : (cat ? cat.id : ''),
      categoryName: o.categoryName != null ? o.categoryName : (cat ? cat.name : ''),
      note: o.note != null ? o.note : $('note').value.trim(),
      recovered: Boolean(o.recovered)
    };
    state.staged.push(it);
    try {
      await persistDraft(it);
    } catch (err) {
      draftFailures += 1;
      it.draftError = true;
      toast(`Không lưu được nháp ${name} vào máy (${(err && err.name) || 'lỗi bộ nhớ'}). Đừng đóng app, hãy bấm Gửi ngay.`, 10000);
    }
    added += 1;
    busyDoneBytes += file.size || 0;
    if (o.__busyUpdate) o.__busyUpdate({ loaded: busyDoneBytes, total: o.__busyTotal || totalBytes });
    if (added % 3 === 0) await busyYield();
  }
  if (skippedUnsupported.length) {
    toast('Bỏ qua ' + skippedUnsupported.length + ' file không hỗ trợ: ' +
      skippedUnsupported.slice(0, 3).join(', ') +
      (skippedUnsupported.length > 3 ? '…' : ''), 9000);
  }
  renderStaged();
  updateStorageWarning(0);
  return { added, draftFailures };
}
async function restoreDrafts() {
  // Khôi phục nháp sắp gửi khi mở app (kèm dự án/hạng mục/ghi chú đã lưu).
  // Chỉ đánh dấu đã khôi phục sau khi đọc thành công để lần mở/quay lại
  // app sau còn thử lại nếu lần này lỗi.
  if (state.draftsRestored) return;
  try {
    const [metas, datas] = await Promise.all([idbAll('draftMeta'), idbAll('drafts')]);
    const dataById = {};
    datas.forEach(d => { dataById[d.id] = d.data; });
    metas.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    let missingData = 0;
    for (const meta of metas) {
      const data = dataById[meta.id];
      if (!data) { missingData += 1; continue; }
      if (state.staged.some(it => it.id === meta.id)) continue;
      const blob = data instanceof Blob ? data
        : new Blob([data], { type: meta.mime || 'application/octet-stream' });
      state.staged.push(Object.assign({}, meta, {
        blob,
        previewUrl: URL.createObjectURL(blob)
      }));
    }
    state.draftsRestored = true;
    if (missingData) {
      toast(missingData + ' nháp chỉ còn thông tin, mất dữ liệu file trong máy nên không khôi phục được.', 10000);
    }
  } catch (err) {
    toast('Không đọc được nháp đã lưu trong máy: ' + ((err && err.message) || err), 10000);
  }
  renderStaged();
}
// ---------- Hộp thoại kiểm tra nơi gửi ----------
// Chỉ mục đã chọn mới vào hộp thoại và được gửi; mục chưa chọn ở lại
// nháp nguyên vẹn. Xác nhận xong mới đưa vào hàng chờ như luồng cũ.
function stagedDestination(it, ctx) {
  const c = ctx || {};
  const projects = c.projects || [];
  const curProj = c.currentProject || null;
  const curCat = c.currentCategory || null;
  const projCode = it.projectCode || (curProj ? curProj.code : '');
  const proj = projects.find(p => p.code === projCode) ||
    (projCode ? { code: projCode, name: it.projectName || projCode } : null);
  const sameAsCurrent = Boolean(proj && curProj && proj.code === curProj.code);
  const catId = it.categoryId || (sameAsCurrent && curCat ? curCat.id : '');
  let catName = it.categoryName || (sameAsCurrent && curCat ? curCat.name : '');
  if (catId && !catName && c.categories && proj) {
    const found = (c.categories[proj.code] || []).find(x => x.id === catId);
    if (found) catName = found.name;
  }
  const missing = [];
  if (!proj) missing.push('project');
  if (!catId) missing.push('category');
  const projectLabel = proj
    ? (proj.name && proj.name !== proj.code ? `${proj.code} — ${proj.name}` : proj.code)
    : 'Chưa chọn dự án';
  const categoryLabel = catName || (catId ? 'Hạng mục đã chọn' : 'Chưa chọn hạng mục');
  return {
    projectCode: proj ? proj.code : '', projectName: proj ? proj.name : '',
    projectLabel, categoryId: catId || '', categoryName: catName || '',
    categoryLabel, note: it.note || c.currentNote || '',
    missing, valid: missing.length === 0,
    path: ['Quản lý dự án', projectLabel, categoryLabel].join(' › ')
  };
}
function groupStagedForSend(items, ctx, excludedIds) {
  const excluded = new Set(excludedIds || []);
  const groups = [];
  const byKey = {};
  for (const it of items || []) {
    if (!it || !it.selected || excluded.has(it.id)) continue;
    const dest = stagedDestination(it, ctx);
    const key = [dest.projectCode, dest.categoryId, dest.categoryName,
      dest.missing.join('+')].join('|');
    if (!byKey[key]) {
      byKey[key] = Object.assign({}, dest, {
        key, items: [], count: 0, size: 0, notes: []
      });
      groups.push(byKey[key]);
    }
    const g = byKey[key];
    g.items.push(it);
    g.count += 1;
    g.size += it.size || 0;
    if (dest.note && !g.notes.includes(dest.note)) g.notes.push(dest.note);
  }
  return groups;
}
function sendConfirmSummary(groups) {
  const list = groups || [];
  const valid = list.filter(g => g.valid);
  const invalid = list.filter(g => !g.valid);
  const count = (arr) => arr.reduce((s, g) => s + g.count, 0);
  const bytes = (arr) => arr.reduce((s, g) => s + g.size, 0);
  return {
    total: count(list), validCount: count(valid), invalidCount: count(invalid),
    totalSize: bytes(list), validSize: bytes(valid),
    canSend: count(valid) > 0
  };
}
function canConfirmSend(groups) { return sendConfirmSummary(groups).canSend; }
function createSendConfirmManager(onConfirm) {
  let open = false;
  let confirming = false;
  let groups = [];
  return {
    open(nextGroups) {
      if (open || confirming || !(nextGroups || []).length) return false;
      groups = nextGroups;
      open = true;
      return true;
    },
    cancel() {
      if (!open || confirming) return false;
      open = false;
      groups = [];
      return true;
    },
    async confirm() {
      if (!open || confirming || !canConfirmSend(groups)) return false;
      confirming = true;
      const confirmed = groups;
      open = false;
      groups = [];
      try { await onConfirm(confirmed); }
      finally { confirming = false; }
      return true;
    },
    isOpen: () => open,
    isConfirming: () => confirming,
    groups: () => groups
  };
}
const sendConfirmManager = createSendConfirmManager(
  (groups) => executeSendStaged(groups));
function currentSendContext() {
  const curProj = selectedProject();
  const curCat = categoriesOf(curProj ? curProj.code : '')
    .find(c => c.id === $('category-select').value);
  return {
    projects: state.projects, categories: state.categories,
    currentProject: curProj, currentCategory: curCat,
    currentNote: $('note').value.trim()
  };
}
function sendConfirmThumb(it) {
  const media = it.isVideo
    ? `<video src="${it.previewUrl}" muted playsinline preload="metadata"></video><span class="send-confirm-play" aria-hidden="true"></span>`
    : `<img src="${it.previewUrl}" alt="" loading="lazy" decoding="async">`;
  return `<span class="send-confirm-thumb">${media}</span>`;
}
function sendConfirmGroupHtml(g) {
  const shown = g.items.slice(0, 3);
  const extra = g.count - shown.length;
  const missingText = g.missing.map(m =>
    m === 'project' ? 'chưa chọn dự án' : 'chưa chọn hạng mục').join(' và ');
  return `<div class="send-confirm-group${g.valid ? '' : ' invalid'}">
    <div class="send-confirm-group-head">
      <b>${escapeHtmlPhone(g.projectLabel)}</b>
      <span class="send-confirm-cat${g.valid ? '' : ' invalid'}">Hạng mục: ${escapeHtmlPhone(g.categoryLabel)}</span>
    </div>
    <div class="send-confirm-group-main">
      <div class="send-confirm-thumbs">${shown.map(sendConfirmThumb).join('')}${extra > 0 ? `<span class="send-confirm-thumb send-confirm-more">+${extra}</span>` : ''}</div>
      <div class="send-confirm-meta"><b>${g.count} mục · ${formatMB(g.size)}</b>${g.notes.length ? `<span>Ghi chú: ${escapeHtmlPhone(g.notes.join(' • '))}</span>` : ''}</div>
    </div>
    ${g.valid
      ? `<p class="send-confirm-path">Sẽ lưu vào: <b>${escapeHtmlPhone(g.path)}</b></p>`
      : `<p class="send-confirm-missing">Chưa gửi được nhóm này: ${escapeHtmlPhone(missingText)}. Anh kiểm tra lại rồi chọn đủ dự án/hạng mục.</p>`}
  </div>`;
}
function renderSendConfirm(groups) {
  const summary = sendConfirmSummary(groups);
  $('send-confirm-groups').innerHTML = groups.map(sendConfirmGroupHtml).join('');
  const warn = $('send-confirm-warning');
  if (summary.invalidCount) {
    warn.hidden = false;
    warn.textContent = summary.validCount
      ? `${summary.invalidCount} mục chưa đủ dự án/hạng mục sẽ giữ lại trong nháp, chưa gửi.`
      : 'Chưa gửi được: các mục đã chọn còn thiếu dự án hoặc hạng mục.';
  } else warn.hidden = true;
  const okBtn = $('send-confirm-ok');
  okBtn.disabled = !summary.canSend;
  okBtn.textContent = summary.canSend
    ? `Đúng rồi, gửi ${summary.validCount} mục` : 'Chưa gửi được';
  $('send-confirm-cancel').disabled = false;
}
function openSendConfirm() {
  const chosen = state.staged.filter(it => it.selected);
  if (!chosen.length) {
    toast('Chưa chọn mục nào để gửi.');
    return;
  }
  const pendingIds = chosen.filter(it => isPendingDelete('staged', it.id))
    .map(it => it.id);
  const groups = groupStagedForSend(state.staged, currentSendContext(), pendingIds);
  if (!groups.length) {
    toast('Các mục đã chọn đang chờ xoá hoàn tác, chưa gửi được.');
    return;
  }
  if (!sendConfirmManager.open(groups)) return;
  renderSendConfirm(groups);
  const sheet = $('send-confirm-sheet');
  sheet.style.transform = '';
  $('send-confirm-wrap').hidden = false;
  document.body.classList.add('sheet-open');
  const focusEl = sendConfirmSummary(groups).canSend
    ? $('send-confirm-ok') : $('send-confirm-cancel');
  setTimeout(() => { try { focusEl.focus(); } catch (_) {} }, 60);
}
function hideSendConfirm() {
  $('send-confirm-wrap').hidden = true;
  $('send-confirm-sheet').style.transform = '';
  document.body.classList.remove('sheet-open');
}
function closeSendConfirm() {
  if (sendConfirmManager.cancel()) hideSendConfirm();
}
async function confirmSendConfirm() {
  const okBtn = $('send-confirm-ok');
  if (okBtn.disabled || sendConfirmManager.isConfirming()) return;
  okBtn.disabled = true;
  $('send-confirm-cancel').disabled = true;
  hideSendConfirm();
  await sendConfirmManager.confirm();
}
function bindSendConfirm() {
  const wrap = $('send-confirm-wrap');
  if (!wrap || wrap.dataset.bound) return;
  wrap.dataset.bound = '1';
  $('send-confirm-backdrop').addEventListener('click', closeSendConfirm);
  $('send-confirm-close').addEventListener('click', closeSendConfirm);
  $('send-confirm-cancel').addEventListener('click', closeSendConfirm);
  $('send-confirm-ok').addEventListener('click', confirmSendConfirm);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && sendConfirmManager.isOpen()) closeSendConfirm();
  });
  // Vuốt xuống từ tay nắm để đóng, coi như huỷ gửi, nháp giữ nguyên.
  const handle = $('send-confirm-handle');
  const sheet = $('send-confirm-sheet');
  let startY = null, dy = 0;
  handle.addEventListener('pointerdown', (e) => {
    startY = e.clientY; dy = 0;
    try { handle.setPointerCapture(e.pointerId); } catch (_) {}
  });
  handle.addEventListener('pointermove', (e) => {
    if (startY == null) return;
    dy = Math.max(0, e.clientY - startY);
    sheet.style.transform = `translateY(${dy}px)`;
  });
  const finishSwipe = () => {
    if (startY == null) return;
    const shouldClose = dy > 70;
    startY = null; dy = 0;
    sheet.style.transform = '';
    if (shouldClose) closeSendConfirm();
  };
  handle.addEventListener('pointerup', finishSwipe);
  handle.addEventListener('pointercancel', finishSwipe);
}
function sendStaged() {
  // Bấm Gửi chỉ mở hộp thoại kiểm tra nơi gửi, chưa xếp hàng/upload.
  openSendConfirm();
}
let sendStagedExecuting = false;
async function executeSendStaged(groups, busyShown) {
  if (sendStagedExecuting) return;
  const sendSummary0 = sendConfirmSummary(groups);
  if (!busyShown && isHeavyWork(sendSummary0.validCount, sendSummary0.validSize)) {
    return withBusy({ text: 'Đang chuẩn bị file nặng để gửi… Đừng tắt app, xong em mở ngay.',
      loaded: 0, total: sendSummary0.validSize },
      () => executeSendStaged(groups, true));
  }
  sendStagedExecuting = true;
  try {
    const summary = sendConfirmSummary(groups);
    const destById = {};
    (groups || []).filter(g => g.valid).forEach(g => {
      g.items.forEach(it => { destById[it.id] = g; });
    });
    const batchId = uid();
    let added = 0;
    let failed = 0;
    // Gửi đúng các mục đã chọn và đúng nơi đã xác nhận trong hộp thoại.
    for (const it of state.staged.slice()) {
      const dest = destById[it.id];
      if (!dest || isPendingDelete('staged', it.id)) continue;
      const parts = dateParts(it.lastModified || Date.now());
      try {
        await queuePut({
          // Dùng chính mã nháp làm mã file: đóng app giữa chừng rồi gửi lại
          // vẫn cùng một mã, Drive chống trùng được.
          id: it.id, kind: 'photo', name: it.name, mime: it.mime, batchId,
          isVideo: Boolean(it.isVideo),
          size: it.size, blob: stagedBlob(it), status: 'waiting', error: '',
          createdAt: Date.now() + added,
          meta: {
            photoId: it.id, projectCode: dest.projectCode,
            projectName: dest.projectName,
            categoryId: dest.categoryId, categoryName: dest.categoryName, batchId,
            date: parts.date, takenAt: parts.iso,
            note: it.note != null ? it.note : dest.note,
            source: it.recovered ? 'phone-recovered' : 'phone',
            // File rất lớn bỏ qua hash để không nạp cả file vào RAM; chống
            // trùng vẫn dựa vào mã file bfPhotoId.
            hash: it.size <= 64 * 1024 * 1024
              ? await sha256Hex(stagedBlob(it)) : '',
            originalName: it.name
          }
        });
      } catch (err) {
        failed += 1;
        toast(`Chưa xếp hàng được ${it.name} (${(err && err.name) || 'lỗi bộ nhớ'}). Mục này vẫn nằm trong nháp, chưa bị xoá.`, 10000);
        continue;
      }
      // Chỉ xoá nháp sau khi mục đã vào hàng chờ thành công.
      state.staged = state.staged.filter(x => x.id !== it.id);
      try { URL.revokeObjectURL(it.previewUrl); } catch (_) {}
      await deleteDraft(it.id).catch(() => {});
      added += 1;
    }
    renderStaged();
    const kept = summary.invalidCount + failed;
    if (!added && kept) toast('Chưa gửi được mục nào.');
    renderQueue();
    if (added) { setTab('queue'); processQueue(false); }
  } finally {
    sendStagedExecuting = false;
  }
}
// ---------- Âm thanh khi quay: chọn ở màn hình chính, camera giữ nguyên ----------
const AUDIO_MODE_KEY = 'bfph-audio-mode';
const AUDIO_MODES = {
  voice: {
    label: 'Giọng rõ',
    desc: 'Khử tiếng máy/gió, nâng giọng nói khi thuyết minh, nghiệm thu.',
    audioBitsPerSecond: 128000,
    constraints: {
      echoCancellation: { ideal: true }, noiseSuppression: { ideal: true },
      autoGainControl: { ideal: true }, channelCount: { ideal: 1 },
      sampleRate: { ideal: 48000 }
    }
  },
  site: {
    label: 'Hiện trường',
    desc: 'Giữ nguyên tiếng máy, va đập, không gian công trường, không khử ồn.',
    audioBitsPerSecond: 192000,
    constraints: {
      echoCancellation: { ideal: false }, noiseSuppression: { ideal: false },
      autoGainControl: { ideal: false }, channelCount: { ideal: 2 },
      sampleRate: { ideal: 48000 }
    }
  },
  mute: {
    label: 'Tắt tiếng',
    desc: 'Quay hình không thu âm.',
    audioBitsPerSecond: 0,
    constraints: false
  }
};
function normalizeAudioMode(mode) {
  return Object.prototype.hasOwnProperty.call(AUDIO_MODES, mode) ? mode : 'voice';
}
function readAudioMode(storage) {
  try {
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    return normalizeAudioMode(store ? store.getItem(AUDIO_MODE_KEY) : '');
  } catch (_) { return 'voice'; }
}
let audioMode = readAudioMode();
let lastAudioSettings = null;
function audioConstraintsForMode(mode) {
  const c = AUDIO_MODES[normalizeAudioMode(mode)].constraints;
  return c === false ? false : JSON.parse(JSON.stringify(c));
}
function audioBitrateForMode(mode) {
  return AUDIO_MODES[normalizeAudioMode(mode)].audioBitsPerSecond;
}
function recorderOptionsForMode(mime, mode, hasAudio, quality) {
  const q = VIDEO_QUALITIES[normalizeVideoQuality(quality || videoQuality)];
  const opts = { videoBitsPerSecond: q.videoBitsPerSecond };
  if (mime) opts.mimeType = mime;
  const bitrate = audioBitrateForMode(mode);
  if (hasAudio && bitrate) opts.audioBitsPerSecond = bitrate;
  return opts;
}
async function requestCamStream(getUserMedia, videoConstraints, mode) {
  const normalized = normalizeAudioMode(mode);
  const audio = audioConstraintsForMode(normalized);
  try {
    const stream = await getUserMedia({ video: videoConstraints, audio });
    return { stream, fellBack: false, settings: audioTrackSettings(stream) };
  } catch (err) {
    // Tắt tiếng không xin micro; lỗi camera/quyền thì báo thật, không thử lại.
    if (normalized === 'mute' || (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError'))) throw err;
    const stream = await getUserMedia({ video: videoConstraints, audio: true });
    return { stream, fellBack: true, settings: audioTrackSettings(stream) };
  }
}
function audioTrackSettings(stream) {
  try {
    const track = stream && stream.getAudioTracks ? stream.getAudioTracks()[0] : null;
    return track && track.getSettings ? track.getSettings() : null;
  } catch (_) { return null; }
}
function renderAudioMode() {
  document.querySelectorAll('[data-audio-mode]').forEach(btn => {
    const active = btn.dataset.audioMode === audioMode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
  const desc = $('audio-mode-desc');
  if (desc) desc.textContent = AUDIO_MODES[audioMode].desc;
}
function setAudioMode(mode) {
  audioMode = normalizeAudioMode(mode);
  try { localStorage.setItem(AUDIO_MODE_KEY, audioMode); } catch (_) {}
  renderAudioMode();
}
function bindAudioMode() {
  renderAudioMode();
  document.querySelectorAll('[data-audio-mode]').forEach(btn => {
    btn.addEventListener('click', () => setAudioMode(btn.dataset.audioMode));
  });
}
function renderVideoQuality() {
  document.querySelectorAll('[data-video-quality]').forEach(btn => {
    const active = btn.dataset.videoQuality === videoQuality;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
  const desc = $('video-quality-desc');
  if (desc) desc.textContent = VIDEO_QUALITIES[videoQuality].desc;
  const sub = document.querySelector('.capture-video .capture-action-sub');
  if (sub && !isRecordingNow()) {
    sub.textContent = VIDEO_QUALITIES[videoQuality].label + ' · hiện dung lượng';
  }
  const btn = $('record-btn');
  if (btn) btn.setAttribute('aria-label', 'Quay video ' + VIDEO_QUALITIES[videoQuality].label);
}
function setVideoQuality(q) {
  videoQuality = normalizeVideoQuality(q);
  camDiagLog('doi-chat-luong', 'q=' + videoQuality);
  camDiagLater('doi-chat-luong');
  try { localStorage.setItem(VIDEO_QUALITY_KEY, videoQuality); } catch (_) {}
  renderVideoQuality();
}
function bindVideoQuality() {
  renderVideoQuality();
  document.querySelectorAll('[data-video-quality]').forEach(btn => {
    btn.addEventListener('click', () => setVideoQuality(btn.dataset.videoQuality));
  });
}
// Quay video ngay trong app, khóa độ phân giải 1080p (1920x1080).
// Máy/trình duyệt không hỗ trợ quay trong app thì mở máy quay gốc của iPhone.
// Mỗi chunk 1 giây được ghi ngay xuống IndexedDB: app bị đóng/hết pin giữa
// lúc quay thì mở lại vẫn cứu được phần đã quay thành "video khôi phục".
let recStream = null, recRecorder = null, recTimer = null, recStart = 0;
let recSession = null, recJob = null, recStarting = false;
// v50: mỗi lượt quay là một "job" riêng (session/chunk/lưu nền tách hẳn).
// Dừng quay là job cũ tự lưu nền xếp hàng, nút quay sẵn sàng quay video
// mới ngay, không còn bị chặn chờ video trước lưu xong.
const recBackgroundJobs = new Set();
let recFinishChain = Promise.resolve(); // ghép file + đưa vào nháp xếp hàng, không trộn file
let camSessionToken = 0; // đổi mỗi lần mở/đóng camera: lưu nền xong không đụng phiên mới
let camGuideUntil = 0; // dòng báo hướng dẫn đang hiện: ✓ lưu xong không đè mất
let lastFinishedCamItemId = '';
async function openRecorder() {
  // Một màn hình camera kính duy nhất: nút Quay video mở chế độ Video.
  // Cơ chế ghi chunk IndexedDB/cứu quay dở giữ nguyên bên dưới.
  if (recStarting) return;
  openCamera('video');
}
function closeRecorderUI() {
  const lensSub = document.querySelector('.capture-video .capture-action-sub');
  if (lensSub) lensSub.textContent = VIDEO_QUALITIES[videoQuality].label + ' · hiện dung lượng';
  if (recTimer) { clearInterval(recTimer); recTimer = null; }
  $('camera').classList.remove('recording');
  $('cam-cancel-rec').hidden = true;
  $('cam-rec-time').textContent = '00:00';
  $('cam-rec-size').textContent = '0 MB';
  const rb = $('cam-rec-sizebar'); if (rb) { rb.hidden = true; rb.dataset.level = 'ok'; }
  const re = $('cam-rec-estimate'); if (re) { re.hidden = true; re.dataset.level = 'ok'; }
  const ri = $('cam-rec-info'); if (ri) ri.dataset.level = 'ok';
  updateFxMode();
}
async function deleteRecordingSession(sessionId) {
  const chunks = await idbAll('recChunks').catch(() => []);
  for (const c of chunks) {
    if (c.sessionId === sessionId) await idbDelete('recChunks', c.id).catch(() => {});
  }
  await idbDelete('recordings', sessionId).catch(() => {});
}
async function assembleRecording(session, ramFallback) {
  const chunks = (await idbAll('recChunks'))
    .filter(c => c.sessionId === session.id)
    .map(c => ({ seq: c.seq, data: c.data }));
  if (ramFallback && ramFallback.length) {
    for (const entry of ramFallback) {
      // Chunk giữ RAM kèm số thứ tự thật, ghép đúng vị trí trong video.
      if (entry && typeof entry.seq === 'number') {
        chunks.push({ seq: entry.seq, data: entry.blob });
      } else if (entry) {
        chunks.push({ seq: Number.MAX_SAFE_INTEGER, data: entry });
      }
    }
  }
  chunks.sort((a, b) => a.seq - b.seq);
  const seenSeq = new Set();
  const parts = chunks.filter(c => {
    if (!c.data || seenSeq.has(c.seq)) return false;
    seenSeq.add(c.seq); return true;
  }).map(c => c.data);
  if (!parts.length) return null;
  return new Blob(parts, { type: session.mime || 'video/mp4' });
}
async function finishRecording(session, recovered, ramFallback, out) {
  let blob = await assembleRecording(session, ramFallback);
  // Video rất ngắn: chunk cuối iOS có thể ghi xuống chậm hơn onstop.
  // Chờ rồi ghép lại vài nhịp trước khi kết luận rỗng, không xoá phiên vội.
  for (let attempt = 0; (!blob || !blob.size) && attempt < 4; attempt += 1) {
    await new Promise(r => setTimeout(r, 350));
    blob = await assembleRecording(session, ramFallback);
  }
  if (!blob || !blob.size) { await deleteRecordingSession(session.id); return 'empty'; }
  const ext = (session.mime || '').includes('webm') ? 'webm' : 'mp4';
  const stamp = new Date(session.startedAt || Date.now()).toISOString()
    .replace(/[-:T]/g, '').slice(0, 14);
  const name = recovered ? `VID_${stamp}_khoi-phuc.${ext}` : `VID_${stamp}.${ext}`;
  const file = new File([blob], name,
    { type: session.mime || 'video/mp4', lastModified: session.startedAt || Date.now() });
  const beforeIds = new Set(state.staged.map(it => it.id));
  const before = state.staged.length;
  const result = await addPhotos([file], {
    projectCode: session.projectCode || '', projectName: session.projectName || '',
    categoryId: session.categoryId || '', categoryName: session.categoryName || '',
    note: session.note || '', recovered: Boolean(recovered)
  });
  // Chỉ dọn chunk sau khi video đã thành nháp bền trong máy.
  const addedItem = state.staged.find(it => !beforeIds.has(it.id));
  if (addedItem) {
    camSaveState.set(addedItem.id, result && result.draftFailures ? 'error' : 'saved');
    lastFinishedCamItemId = addedItem.id;
    if (out) out.itemId = addedItem.id;
  }
  if (state.staged.length > before && result && !result.draftFailures) {
    await deleteRecordingSession(session.id);
    return true;
  }
  return false;
}
async function recoverRecordings() {
  // Phiên quay dở từ lần mở app trước -> video khôi phục trong khu nháp.
  try {
    const sessions = await idbAll('recordings');
    for (const session of sessions) {
      if (session.status === 'cancelled') { await deleteRecordingSession(session.id); continue; }
      if (recSession && session.id === recSession.id) continue;
      if ([...recBackgroundJobs].some(j => j.session.id === session.id)) continue;
      const ok = await finishRecording(session, true);
      if (ok === true) {
        toast('Đã khôi phục một video quay dở vào nháp.', 8000);
      } else if (ok === false) {
        toast('Một video quay dở chưa khôi phục vào nháp được. Dữ liệu vẫn giữ trong máy, đừng xoá app.', 10000);
      }
    }
  } catch (err) {
    toast('Không kiểm tra được video quay dở đã lưu: ' + ((err && err.message) || err), 10000);
  }
}
// Tách job đang quay khỏi trạng thái hiện tại: giao diện về nút tròn
// ngay, job cũ tự chốt file/lưu nền, quay video mới không phải chờ.
function detachRecordingJob(job) {
  if (recJob === job) { recJob = null; recRecorder = null; recSession = null; }
  if (job.timer) { clearInterval(job.timer); job.timer = null; }
  if (recTimer && recJob === null) { /* timer của job đã tách ở trên */ }
}
async function stopRecordingJob(job, cancelled) {
  if (!job || job.stopping) return job ? job.stopPromise : Promise.resolve();
  job.cancelled = Boolean(cancelled);
  if (job.cancelled && job.session) {
    job.session.status = 'cancelled';
    idbPut('recordings', job.session).catch(() => {});
  }
  job.stopping = true;
  recBackgroundJobs.add(job);
  detachRecordingJob(job);
  closeRecorderUI();
  try {
    // Video 2-3 giây: xin xả chunk cuối trước khi stop, chờ một nhịp
    // ngắn để iOS kịp phát dataavailable, tránh chốt file rỗng/mất đoạn.
    if (!job.cancelled && job.recorder.state === 'recording') {
      try { job.recorder.requestData(); } catch (_) {}
      await new Promise(r => setTimeout(r, 180));
    }
    if (job.recorder.state !== 'inactive') job.recorder.stop();
  } catch (err) {
    job.stopping = false;
    recBackgroundJobs.delete(job);
    if (!recJob) { recJob = job; recRecorder = job.recorder; recSession = job.session; }
    toast('Chưa dừng quay được: ' + ((err && err.message) || err), 9000);
  }
  return job.stopPromise;
}
function cancelRecorder() {
  if (recJob && recRecorder && recRecorder.state === 'recording') {
    stopRecordingJob(recJob, true);
    return;
  }
  closeRecorderUI();
}
// v49/v50: dừng quay và lưu NỀN. Ấn ×/Xong là thoát màn camera ngay,
// không chờ lưu; video tự vào nháp/Hàng chờ khi lưu xong, lỗi lưu
// hiện cảnh báo ở Hàng chờ. Huỷ quay là đường duy nhất bỏ video.
function stopRecordingInBackground() {
  if (recJob && recRecorder && recRecorder.state === 'recording') {
    return stopRecordingJob(recJob, false);
  }
  return Promise.resolve();
}
function flushRecordingChunk() {
  // Trang sắp ẩn/đóng: xả chunk cuối xuống máy nếu làm được.
  if (recRecorder && recRecorder.state === 'recording') {
    try { recRecorder.requestData(); } catch (_) {}
  }
}
let recWarned100 = false, recWarned200 = false;
function updateRecSizeUI(session) {
  // Job cũ lưu nền không được ghi đè REC/dung lượng của lượt quay mới.
  if (session && recSession && session.id !== recSession.id) return;
  let bytes = session ? (session.bytes || 0) : 0;
  // v48: iPhone có thể giữ chunk trong máy quay, không xả ra từng giây
  // nên bytes đứng 0,0 MB dù đã quay 15 giây. Chưa có chunk thật thì
  // hiện dung lượng ước tính theo bitrate (~), có chunk thật thì hiện thật.
  let estimated = false;
  if (session && !(session.chunkCount > 0) && session.estBytesPerSec && session.startedAt) {
    bytes = Math.round(session.estBytesPerSec * Math.max(0, (Date.now() - session.startedAt) / 1000));
    estimated = bytes > 0;
  }
  const mb = bytes / 1048576;
  const level = recSizeLevel(bytes);
  const sizeEl = $('cam-rec-size');
  if (sizeEl) sizeEl.textContent = (estimated ? '~' : '') + formatMB(bytes);
  const bar = $('cam-rec-sizebar');
  const fill = $('cam-rec-sizefill');
  const est = $('cam-rec-estimate');
  // Dưới 100 MB chỉ giữ REC/giờ/MB gọn ở trên; thanh + ước tính chỉ nổi
  // rõ khi chạm ngưỡng cảnh báo để không che cảnh quay.
  if (bar) { bar.hidden = level === 'ok'; bar.dataset.level = level; }
  if (fill) fill.style.width = Math.min(100, mb * 100 / 200) + '%';
  if (est) {
    est.hidden = level === 'ok';
    est.dataset.level = level;
    let warn = '';
    if (level === 'danger') warn = 'Đã quá 200 MB, nên dừng để gửi đỡ lâu. App không tự dừng. · ';
    else if (level === 'warn') warn = 'Đã quá 100 MB, video bắt đầu lớn. · ';
    est.textContent = warn + (recUploadEstimate(bytes, state.lastSendBps) || 'Dung lượng tăng theo từng giây quay');
  }
  // Mỗi ngưỡng chỉ nhắc một lần trong một lượt quay, không toast che nút dừng.
  if (level === 'warn' && !recWarned100) recWarned100 = true;
  if (level === 'danger' && !recWarned200) recWarned200 = true;
  const info = $('cam-rec-info');
  if (info) info.dataset.level = level;
}
async function toggleRecording() {
  if (recJob && recRecorder && recRecorder.state === 'recording') {
    // Anh chốt mới: nút giữa quay, nút giữa dừng+lưu, không hiện hộp/
    // dòng thông báo. Dừng xong ở lại camera, thumbnail bay kèm ✓.
    setCamSaved('');
    stopRecordingInBackground();
    return;
  }
  if (recStarting) return;
  if (!camStream) { toast('Camera chưa sẵn sàng.'); return; }
  if (camKeyFor('video') !== camStreamKey) {
    // Xoay ngang trước khi bấm quay: mở stream đúng hướng trước, file
    // video ngang thật thay vì preview ngang nhưng file dọc.
    recStarting = true;
    try { await startCamStream('video'); }
    catch (err) { toast('Chưa xoay được camera quay video: ' + ((err && err.message) || err), 9000); return; }
    finally { recStarting = false; }
    if (!camStream) { toast('Camera chưa sẵn sàng.'); return; }
  }
  recStream = camStream;
  recStarting = true;
  const mime = ['video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm']
    .find(m => { try { return MediaRecorder.isTypeSupported(m); } catch (_) { return false; } }) || '';
  const proj = selectedProject();
  const cat = categoriesOf(proj ? proj.code : '')
    .find(c => c.id === $('category-select').value);
  const session = {
    id: uid(), startedAt: Date.now(), mime: mime || 'video/mp4', status: 'recording',
    projectCode: proj ? proj.code : '', projectName: proj ? proj.name : '',
    categoryId: cat ? cat.id : '', categoryName: cat ? cat.name : '',
    note: $('note').value.trim(), chunkCount: 0, bytes: 0,
    estBytesPerSec: Math.round((VIDEO_QUALITIES[videoQuality].videoBitsPerSecond +
      audioBitrateForMode(audioMode)) / 8)
  };
  // Job riêng cho lượt quay này: video trước còn lưu nền cũng không
  // chặn/chạm vào chunk, đếm, thumbnail của lượt quay mới.
  const job = {
    session, recorder: null, seq: 0, writeChain: Promise.resolve(),
    ramFallback: [], cancelled: false, stopping: false, timer: null, lastDataAt: 0, dataEvents: 0,
    camToken: camSessionToken, stopPromise: null, stopResolve: null
  };
  job.stopPromise = new Promise(r => { job.stopResolve = r; });
  recJob = job; recSession = session;
  recWarned100 = false; recWarned200 = false;
  try {
    try {
      await idbPut('recordings', session);
    } catch (err) {
      toast(`Không lưu được phiên quay vào máy (${(err && err.name) || 'lỗi bộ nhớ'}). Video vẫn quay được nhưng đóng app giữa chừng có thể mất.`, 10000);
    }
    const recorder = new MediaRecorder(recStream,
      recorderOptionsForMode(mime, audioMode, recStream.getAudioTracks().length > 0, videoQuality));
    job.recorder = recorder; recRecorder = recorder;
    recorder.ondataavailable = (e) => {
      if (!e.data || !e.data.size) return;
      const seq = job.seq++;
      const blob = e.data;
      job.lastDataAt = Date.now(); job.dataEvents += 1;
      // Giữ bản RAM cho video ngắn để chunk cuối không phụ thuộc
      // IndexedDB ghi kịp; assemble khử trùng theo seq.
      if (Date.now() - session.startedAt < 15000 && (session.bytes || 0) < 80 * 1048576) {
        job.ramFallback.push({ seq, blob });
      }
      job.writeChain = job.writeChain.then(async () => {
        try {
          const data = await blob.arrayBuffer();
          await idbPut('recChunks', {
            id: session.id + ':' + seq, sessionId: session.id, seq,
            data, size: data.byteLength, createdAt: Date.now()
          });
          session.chunkCount = Math.max(session.chunkCount || 0, seq + 1);
          session.bytes = (session.bytes || 0) + data.byteLength;
          updateRecSizeUI(session);
          await idbPut('recordings', session).catch(() => {});
        } catch (err) {
          job.ramFallback.push({ seq, blob });
          session.chunkCount = Math.max(session.chunkCount || 0, seq + 1);
          session.bytes = (session.bytes || 0) + blob.size;
          updateRecSizeUI(session);
          toast('Một đoạn video chưa ghi được xuống máy, đang giữ tạm trong bộ nhớ. Đừng đóng app tới khi quay xong.', 10000);
        }
      });
    };
    recorder.onerror = (e) => {
      toast('Quay video lỗi: ' + ((e && e.error && e.error.message) || 'lỗi không rõ') +
        '. Phần đã quay vẫn giữ trong máy.', 10000);
    };
    recorder.onstop = async () => {
      try {
        if (!isRecordingNow()) closeRecorderUI();
        // Chờ writeChain ổn định: dataavailable cuối có thể tới sau
        // onstop trên iOS, nhất là video 2-3 giây.
        const waitUntil = Date.now() + (Date.now() - session.startedAt < 8000 ? 1600 : 500);
        let lastChain = null;
        while (Date.now() < waitUntil) {
          const chain = job.writeChain;
          await chain.catch(() => {});
          if (chain === job.writeChain && Date.now() - (job.lastDataAt || 0) > 250) break;
          lastChain = chain;
          await new Promise(r => setTimeout(r, 120));
        }
        await job.writeChain.catch(() => {});
        if (job.cancelled) {
          await deleteRecordingSession(session.id);
        } else {
          const out = {};
          const finish = () => finishRecording(session, false, job.ramFallback, out);
          recFinishChain = recFinishChain.then(finish, finish);
          const ok = await recFinishChain;
          const vidItem = state.staged.find(it => it.id === out.itemId);
          // Đã thoát camera (×/Xong) hoặc đã mở phiên mới: lưu nền xong
          // chỉ cập nhật Hàng chờ, không kéo thumbnail/đếm vào phiên mới.
          const camStillHere = job.camToken === camSessionToken && !$('camera').hidden;
          if (vidItem && camStillHere) {
            if (!camSessionIds.includes(vidItem.id)) camSessionIds.push(vidItem.id);
            renderCamStrip();
            if (!isRecordingNow()) flyThumbToStrip(vidItem);
          }
          renderStaged();
          if (navigator.vibrate) { try { navigator.vibrate(12); } catch (_) {} }
          if (ok === true) {
            if (camStillHere && !isRecordingNow()) {
              setCamSaved('✓ Đã lưu video vào Ảnh & video sắp gửi', 3500);
            }
            else if (!camStillHere) toast('✓ Đã lưu video vào Ảnh & video sắp gửi.', 4000);
          } else if (ok === 'empty') {
            if (camStillHere && !isRecordingNow()) setCamSaved('');
            toast('Video vừa quay không có dữ liệu nên chưa lưu được.', 9000);
          } else {
            if (camStillHere && !isRecordingNow()) setCamSaved('');
            toast('Video đã quay được giữ trong máy nhưng chưa đưa vào nháp được. Mở lại app để khôi phục, đừng xoá app.', 10000);
          }
        }
      } catch (err) {
        toast('Chưa xử lý xong video vừa quay: ' + ((err && err.message) || err) +
          '. Phần đã quay vẫn giữ trong máy, mở lại app để khôi phục.', 10000);
      } finally {
        recBackgroundJobs.delete(job);
        if (recJob === job) { recJob = null; recRecorder = null; recSession = null; }
        if (job.stopResolve) { job.stopResolve(); job.stopResolve = null; }
        updateFxMode();
      }
    };
    recorder.start(250);
  } catch (err) {
    recBackgroundJobs.delete(job);
    if (recJob === job) { recJob = null; recRecorder = null; recSession = null; }
    if (job.stopResolve) { job.stopResolve(); job.stopResolve = null; }
    await deleteRecordingSession(session.id).catch(() => {});
    closeRecorderUI();
    toast('Chưa bắt đầu quay được: ' + ((err && err.message) || err), 10000);
    return;
  } finally {
    recStarting = false;
  }
  updateFxMode();
  recStart = Date.now();
  $('camera').classList.add('recording');
  $('cam-cancel-rec').hidden = false;
  setCamSaved('');
  updateRecSizeUI(session);
  const lensSub = document.querySelector('.capture-video .capture-action-sub');
  if (lensSub) lensSub.textContent = 'Đang ghi hình · ấn Xong để lưu';
  let recFlushTick = 0;
  job.timer = setInterval(() => {
    if (recJob !== job) return;
    // Mỗi ~4 giây xin máy quay xả chunk xuống máy: dung lượng thật cập
    // nhật và quay dở cứu được nhiều hơn nếu app bị đóng giữa chừng.
    if (++recFlushTick % 8 === 0 && job.recorder && job.recorder.state === 'recording') {
      try { job.recorder.requestData(); } catch (_) {}
    }
    const sec = Math.floor((Date.now() - session.startedAt) / 1000);
    const mmss = String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
    $('cam-rec-time').textContent = mmss;
    updateRecSizeUI(session);
  }, 500);
  recTimer = job.timer;
}

// ---------- Camera A iPhone Pro full chiều cao ----------
// Viewfinder tràn toàn bộ màn hình như Camera gốc: không khung thẻ/dock
// kính/viên thuốc màu mè. Bấm Chụp ảnh mở Ảnh, Quay video mở Video; chụp
// liên tục, mỗi tấm lưu nháp bền ngay. Đóng/Xong không mất ảnh đã chụp.
// Lỗi quyền/không có camera: báo rõ + đường dự phòng Camera iPhone gốc /
// thư viện. HDR/chế độ đêm không có trong getUserMedia nên giữ nút HDR
// kín đáo ở góc trên phải.
let camStream = null, camTrack = null, camBusy = false, camOpening = false;
let camStreamKey = '', camKeepTimer = null;
let camPreviewRebindStream = null;
let camSessionIds = [], camFlashOn = false, camMode = 'photo';
const camSaveState = new Map(); // id -> 'saved'|'error': ✓ chỉ khi lưu bền xong
let camExposureTimer = null, camSuppressFocusUntil = 0;
const CAM_ZOOM_LEVELS = [0.5, 1, 2, 5];
let camZoom = 1, camZoomMode = 1, camNativeZoom = null;
let camZoomFocus = { x: 0.5, y: 0.5 };
let camZoomApplying = false, camZoomPending = false;
let camOrientationTimer = null, camOrientationRestarting = false;
/* ===== NHAT KY CHAN DOAN TAM (25/12, loi preview video co khi chuyen
   che do quay / xoay ngang-doc tren iPhone that) =====
   Cong cu tam de tim goc loi: chi GHI trang thai, khong doi hanh vi
   stream/chat luong/layout. GO TOAN BO khoi nay + cac dong camDiag*
   + CSS #cam-diag-* sau khi tim ra goc va sua xong. */
const camDiagLines = [];
let camDiagSeq = 0;
let camDiagLastLandscape = null;
const camDiagFitThrottle = {};
function camDiagNum(n) { return Math.round((Number(n) || 0) * 10) / 10; }
function camDiagRect(el) {
  if (!el) return '-';
  try {
    const r = el.getBoundingClientRect();
    return [r.x, r.y, r.width, r.height].map(camDiagNum).join(',');
  } catch (_) { return '-'; }
}
function camDiagLog(event, extra) {
  try {
    const v = $('cam-preview');
    const box = $('camera');
    const vv = window.visualViewport;
    let track = '-';
    try {
      const s = camTrack && camTrack.getSettings ? camTrack.getSettings() : null;
      if (s) track = [s.width || '-', s.height || '-',
        s.frameRate ? camDiagNum(s.frameRate) : '-',
        (s.zoom != null ? camDiagNum(s.zoom) : '-')].join('x');
    } catch (_) {}
    let fit = '-', tf = '-', ctf = '-';
    try {
      if (v) {
        const cs = getComputedStyle(v);
        fit = cs.objectFit || '-';
        ctf = cs.transform || '-';
        tf = v.style.transform || '-';
      }
    } catch (_) {}
    const line = [
      new Date().toISOString().slice(11, 23),
      '#' + (++camDiagSeq),
      event,
      extra || '',
      'mode=' + camMode,
      'q=' + videoQuality,
      'key=' + (camStreamKey || '-'),
      'land=' + (camIsLandscape() ? 1 : 0),
      'inner=' + window.innerWidth + 'x' + window.innerHeight,
      'vv=' + (vv ? camDiagNum(vv.width) + 'x' + camDiagNum(vv.height) +
        '@' + camDiagNum(vv.scale) : '-'),
      'camRect=' + camDiagRect(box),
      'vidRect=' + camDiagRect(v),
      'vidWH=' + (v ? (v.videoWidth || 0) + 'x' + (v.videoHeight || 0) : '-'),
      'track=' + track,
      'fit=' + fit,
      'tf=' + tf,
      'ctf=' + ctf,
      'rs=' + (v ? v.readyState : '-'),
      'paused=' + (v ? (v.paused ? 1 : 0) : '-'),
      'zoom=' + camZoom + '/' + camZoomMode,
      'rec=' + (isRecordingNow() ? 1 : 0),
      'hidden=' + (box && box.hidden ? 1 : 0)
    ].filter(Boolean).join(' ');
    camDiagLines.push(line);
    if (camDiagLines.length > 100) camDiagLines.splice(0, camDiagLines.length - 100);
    const pre = $('cam-diag-text');
    const panel = $('cam-diag-panel');
    if (pre && panel && !panel.hidden) {
      pre.textContent = camDiagLines.join('\n');
      pre.scrollTop = pre.scrollHeight;
    }
  } catch (_) {}
}
function camDiagLater(label) {
  [300, 1000].forEach(ms => setTimeout(() => camDiagLog(label + '+' + ms + 'ms'), ms));
}
function ensureCamDiagUI() {
  const box = $('camera');
  if (!box || $('cam-diag-btn')) return;
  const btn = document.createElement('button');
  btn.id = 'cam-diag-btn';
  btn.type = 'button';
  btn.textContent = 'Nhật ký';
  btn.setAttribute('aria-label', 'Mở nhật ký chẩn đoán camera');
  const panel = document.createElement('div');
  panel.id = 'cam-diag-panel';
  panel.hidden = true;
  panel.innerHTML =
    '<div id="cam-diag-head"><b>Nhật ký chẩn đoán</b>' +
    '<span><button id="cam-diag-copy" type="button">Sao chép nhật ký</button>' +
    '<button id="cam-diag-close" type="button">Đóng</button></span></div>' +
    '<pre id="cam-diag-text"></pre>';
  box.appendChild(btn);
  box.appendChild(panel);
  const stop = e => e.stopPropagation();
  [btn, panel].forEach(el => {
    el.addEventListener('touchstart', stop, { passive: true });
    el.addEventListener('touchend', stop, { passive: true });
    el.addEventListener('click', stop);
  });
  btn.addEventListener('click', () => {
    camDiagLog('mo-nhat-ky');
    const pre = $('cam-diag-text');
    if (pre) pre.textContent = camDiagLines.join('\n');
    panel.hidden = false;
    if (pre) pre.scrollTop = pre.scrollHeight;
  });
  $('cam-diag-close').addEventListener('click', () => { panel.hidden = true; });
  $('cam-diag-copy').addEventListener('click', async () => {
    const copyBtn = $('cam-diag-copy');
    const text = camDiagLines.join('\n');
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch (_) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        ta.setSelectionRange(0, text.length);
        ok = document.execCommand('copy');
        ta.remove();
      } catch (_) {}
    }
    if (copyBtn) {
      copyBtn.textContent = ok ? 'Đã sao chép' : 'Chưa chép được';
      setTimeout(() => { copyBtn.textContent = 'Sao chép nhật ký'; }, 2000);
    }
  });
}
/* ===== HET NHAT KY CHAN DOAN TAM ===== */

function clampCamZoom(v, min, max) { return Math.min(max, Math.max(min, v)); }
/* modeForZoom:start */
function modeForZoom(z, prev) {
  if (z >= 3.45) return 5;
  if (prev === 5 && z >= 2.9) return 5;
  if (z >= 1.52) return 2;
  if (prev >= 2 && z >= 1.34) return 2;
  if (z >= 0.78) return 1;
  if (prev >= 1 && z >= 0.66) return 1;
  return 0.5;
}
/* modeForZoom:end */
/* pinchMath:start */
// Khoảng cách hai ngón không phụ thuộc hướng: vuốt ngang, dọc, chéo hay
// xoay tay mà khoảng cách không đổi thì zoom không đổi.
function pinchDistance(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
function pinchZoomStep(zoom, lastDistance, distance) {
  if (!(lastDistance > 0) || !(distance > 0)) return zoom;
  return zoom * distance / lastDistance;
}
/* pinchMath:end */
function camNativeAppliedZoom() {
  return camNativeZoom ? clampCamZoom(camZoom, camNativeZoom.min, camNativeZoom.max) : 1;
}
function camDigitalZoom() {
  const d = camZoom / camNativeAppliedZoom();
  // v77: preview KHONG BAO GIO thu nho duoi 1x, ke ca .5 va khi doi
  // ANH<->VIDEO native zoom lech nhau (anh anh gui 25/12: quay 4K khung
  // co giua man). .5 chi doi nhan/native zoom neu Safari cap, canh van
  // phu kin man nhu Camera iPhone, khong vien den co khung.
  return Math.max(1, d);
}
function paintCamZoom() {
  const preview = $('cam-preview');
  if (preview) {
    preview.style.transformOrigin = (camZoomFocus.x * 100) + '% ' + (camZoomFocus.y * 100) + '%';
    const dz = camDigitalZoom();
    preview.style.transform = dz === 1 ? 'none' : 'scale(' + dz + ')';
  }
  document.querySelectorAll('#cam-zoom button[data-zoom]').forEach(btn => {
    const active = Number(btn.dataset.zoom) === camZoomMode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}
async function applyCamZoom() {
  paintCamZoom();
  if (!camTrack || !camNativeZoom) return;
  if (camZoomApplying) { camZoomPending = true; return; }
  camZoomApplying = true;
  const track = camTrack;
  try {
    do {
      camZoomPending = false;
      let value = camNativeAppliedZoom();
      if (camNativeZoom.step) value = Math.round(value / camNativeZoom.step) * camNativeZoom.step;
      value = clampCamZoom(value, camNativeZoom.min, camNativeZoom.max);
      await track.applyConstraints({ advanced: [{ zoom: value }] });
    } while (camZoomPending && track === camTrack && camNativeZoom);
  } catch (_) {
    // Safari/máy không nhận zoom thật: giữ nguyên vuốt bằng phóng số.
    if (track === camTrack) { camNativeZoom = null; paintCamZoom(); }
  } finally { camZoomApplying = false; }
}
function setCamZoom(next, focus) {
  camZoom = clampCamZoom(Number(next) || 1, 0.5, 5);
  camZoomMode = modeForZoom(camZoom, camZoomMode);
  if (focus) camZoomFocus = {
    x: clampCamZoom(focus.x, 0, 1), y: clampCamZoom(focus.y, 0, 1)
  };
  applyCamZoom();
}
function camSessionItems() {
  return camSessionIds.map(id => state.staged.find(it => it.id === id)).filter(Boolean);
}
let camSavedTimer = null;
function setCamSaved(text, hideAfterMs) {
  const el = $('cam-saved');
  if (!el) return;
  if (camSavedTimer) { clearTimeout(camSavedTimer); camSavedTimer = null; }
  el.textContent = text || '';
  el.hidden = !text;
  if (text && hideAfterMs) {
    camSavedTimer = setTimeout(() => { el.hidden = true; el.textContent = ''; }, hideAfterMs);
  }
}
function updateCamHeader() {
  const proj = selectedProject();
  const cat = categoriesOf(proj ? proj.code : '')
    .find(c => c.id === $('category-select').value);
  const n = camSessionItems().length;
  const actualQ = actualVideoQualityLabel(lastVideoSettings);
  const modeText = camMode === 'video' ? 'Video ' + (actualQ || VIDEO_QUALITIES[videoQuality].label) : `Ảnh${n ? ` · ${n} ảnh` : ''}`;
  const projectEl = $('cam-project');
  if (projectEl) {
    // Một viên gọn trên camera: mã dự án + hạng mục + chế độ/số ảnh.
    // Tên dự án đầy đủ chỉ giữ ở title, không đẩy tràn ngang.
    projectEl.textContent = [proj ? proj.code : 'Hiện trường', cat ? cat.name : '', modeText]
      .filter(Boolean).join(' · ');
    projectEl.title = proj ? `${proj.code} — ${proj.name}` : 'Hiện trường';
  }
  const count = $('cam-count');
  if (count) count.textContent = `Đã chụp ${n} ảnh`;
  const done = $('cam-done');
  if (done) done.textContent = `Xong · ${n}`;
}
function renderCamStrip() {
  const strip = $('cam-strip');
  if (!strip) return;
  const items = camSessionItems();
  const latest = items[items.length - 1];
  // Kiểu iPhone: chỉ ảnh gần nhất ở góc trái nút chụp, chạm xem lớn,
  // nút × nhỏ xoá có Hoàn tác; xoá xong ảnh trước đó thành ảnh gần nhất.
  const saveState = latest ? camSaveState.get(latest.id) : '';
  const badge = saveState === 'saved'
    ? '<span class="cam-thumb-badge saved" aria-label="Đã lưu">✓</span>'
    : saveState === 'error'
      ? '<span class="cam-thumb-badge error" aria-label="Chưa lưu được">!</span>' : '';
  strip.innerHTML = latest
    ? `<div class="cam-thumb${isPendingDelete('staged', latest.id) ? ' delete-leaving' : ''}" data-id="${latest.id}"><img class="thumb-blur" src="${latest.previewUrl}" alt="">${badge}<button type="button" class="cam-thumb-del" data-id="${latest.id}" aria-label="Xoá tấm gần nhất">${trashIcon()}</button></div>`
    : '<div class="cam-thumb cam-thumb-empty" aria-hidden="true"></div>';
  updateCamHeader();
}
function camKeyFor(mode, landscape) {
  const orientation = (landscape === undefined ? camIsLandscape() : landscape)
    ? 'ngang' : 'doc';
  return mode === 'video'
    ? `video|${videoQuality}|${audioMode}|${orientation}`
    : `photo|${orientation}`;
}
function camStreamAlive() {
  return Boolean(camStream && camStream.getVideoTracks().some(t => t.readyState === 'live'));
}
function setCameraChrome(on) {
  // v28: mở camera thì nền gốc + theme-color đen hẳn để vùng đồng hồ
  // liền với cảnh quay, hết dải xám mờ; đóng camera trả lại màu app.
  document.documentElement.classList.toggle('camera-chrome', Boolean(on));
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = on ? '#000000' : (currentTheme() === 'dark' ? '#0b1020' : '#eef6fe');
}
function stopCameraStream() {
  if (camKeepTimer) { clearTimeout(camKeepTimer); camKeepTimer = null; }
  if (camStream) { camStream.getTracks().forEach(t => { try { t.stop(); } catch (_) {} }); }
  camStream = null; camTrack = null; camStreamKey = ''; camFlashOn = false;
  camPreviewRebindStream = null;
  lastVideoSettings = null;
  if (camExposureTimer) { clearTimeout(camExposureTimer); camExposureTimer = null; }
  const expBox = $('cam-exposure'); if (expBox) expBox.hidden = true;
  const flash = $('cam-flash');
  if (flash) { flash.hidden = true; flash.classList.remove('active'); }
  const v = $('cam-preview');
  if (v) { v.srcObject = null; v.style.transform = ''; }
  document.body.classList.remove('camera-open');
  setCameraChrome(false);
  updateFxMode();
}
function keepCameraSessionBriefly() {
  // Giữ phiên 90 giây để mở lại cùng chế độ không xin quyền lại.
  // Đèn camera iPhone vẫn báo trung thực; hết giờ/ẩn app/đóng hẳn là tắt.
  if (!camStreamAlive()) { stopCameraStream(); return; }
  if (camKeepTimer) clearTimeout(camKeepTimer);
  const v = $('cam-preview');
  if (v) v.srcObject = null;
  document.body.classList.remove('camera-open');
  // Trả vùng đồng hồ về màu app ngay khi đóng giao diện camera; phiên
  // stream vẫn giữ ngầm 90 giây để mở lại không xin quyền.
  setCameraChrome(false);
  camKeepTimer = setTimeout(() => { camKeepTimer = null; stopCameraStream(); }, 90000);
  updateFxMode();
}
function isRecordingNow() {
  return Boolean(recRecorder && recRecorder.state === 'recording');
}
function closeCamera(keepSession, action) {
  // v51 (anh chốt 4 ý):
  // - × góc trái khi đang quay: tắt đóng luôn, bỏ đoạn đang quay, KHÔNG
  //   lưu nháp/video gì hết. Ảnh/video đã chụp xong trước đó vẫn giữ
  //   nguyên trong Ảnh & video sắp gửi. Không toast lưu.
  // - Xong khi đang quay: dừng quay, lưu video vào Ảnh & video sắp gửi,
  //   thoát về màn Chụp thấy video trong mục đó (lưu nền, một dòng báo).
  // - Đường khác (camera gốc/thư viện/ẩn app): giữ luật cũ lưu nền.
  const recording = isRecordingNow();
  const discard = recording && action === 'discard';
  const savingInBackground = recording && !discard;
  if (discard) stopRecordingJob(recJob, true);
  else if (savingInBackground) stopRecordingInBackground();
  camSessionToken += 1;
  setCamSaved('');
  closeRecorderUI();
  // Đang chốt file (lưu nền hoặc bỏ đoạn) thì giữ stream sống tới khi máy
  // quay xả xong; hết 90 giây tự tắt như phiên thường.
  if (keepSession === false && !recording) stopCameraStream();
  else keepCameraSessionBriefly();
  $('camera').hidden = true;
  renderStaged();
  if (action === 'save') {
    // Xong: thoát thẳng ra màn gửi file (Ảnh & video sắp gửi).
    setTab('capture');
    requestAnimationFrame(() => {
      const staging = $('staging');
      if (staging && !staging.hidden) staging.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
  if (savingInBackground) toast('Đang lưu video vào Ảnh & video sắp gửi…', 4000);
}
function showCamError(msg) {
  $('cam-error-text').textContent = msg;
  $('cam-error').hidden = false;
  $('cam-shutter').disabled = true;
  setCamSaved('');
}
function renderCamControls(syncNativeZoom) {
  try {
    const caps = camTrack && camTrack.getCapabilities ? camTrack.getCapabilities() : {};
    const support = cameraControlSupport(caps);
    const zoomBox = $('cam-zoom');
    const settings = camTrack && camTrack.getSettings ? camTrack.getSettings() : {};
    const z = caps && caps.zoom;
    camNativeZoom = z && typeof z.min === 'number' && typeof z.max === 'number' && z.max > z.min
      ? { min: z.min, max: z.max, step: z.step || 0 } : null;
    if (syncNativeZoom && camNativeZoom && typeof settings.zoom === 'number') {
      camZoom = clampCamZoom(settings.zoom, 0.5, 5);
      camZoomMode = modeForZoom(camZoom, camZoomMode);
    }
    zoomBox.innerHTML = CAM_ZOOM_LEVELS.map(v =>
      `<button type="button" data-zoom="${v}" class="${v === camZoomMode ? 'active' : ''}" aria-pressed="${v === camZoomMode}">${v === 1 ? '1×' : v === 0.5 ? '.5' : v}</button>`).join('');
    zoomBox.hidden = false;
    applyCamZoom();
    $('cam-flash').hidden = !support.torch;
    const expBox = $('cam-exposure');
    const expRange = $('cam-exposure-range');
    if (expBox && expRange) {
      // Thanh sáng/tối chỉ hiện cạnh điểm chạm lấy nét, không nằm sẵn che cảnh.
      expBox.hidden = true;
      if (support.exposure) {
        expRange.min = support.exposureMin;
        expRange.max = support.exposureMax;
        expRange.step = support.exposureStep;
        expRange.value = settings.exposureCompensation != null ? settings.exposureCompensation : 0;
      }
    }
  } catch (_) {
    $('cam-zoom').hidden = true; $('cam-zoom').innerHTML = ''; $('cam-flash').hidden = true;
    const expBox = $('cam-exposure'); if (expBox) expBox.hidden = true;
  }
  const flashBtn = $('cam-flash');
  if (flashBtn && !flashBtn.hidden) {
    flashBtn.classList.toggle('active', camFlashOn);
    flashBtn.setAttribute('aria-pressed', camFlashOn ? 'true' : 'false');
  }
}
function ensureCamPreviewPlaying() {
  const v = $('cam-preview'); const box = $('camera');
  if (!v || !box || box.hidden || !camStreamAlive()) return;
  if (v.srcObject !== camStream) v.srcObject = camStream;
  // iOS PWA tu pause the video khi xoay may / Siri / gian doan; truoc day
  // chi dua autoplay nen preview den han. Goi play() lai moi lan kiem tra.
  if (v.paused || v.ended || v.readyState < 2) {
    const pr = v.play();
    if (pr && pr.catch) pr.catch(() => {});
  }
}
let camReviveMark = null;
function reviveCamPreviewIfStalled() {
  const v = $('cam-preview'); const box = $('camera');
  if (!v || !box || box.hidden || !camStreamAlive()) return;
  const now = Date.now();
  const stalled = v.paused || v.ended || v.readyState < 2 || !v.videoWidth ||
    (camReviveMark && now - camReviveMark.at >= 600 &&
     Math.abs((v.currentTime || 0) - camReviveMark.time) < 0.01);
  camReviveMark = { at: now, time: v.currentTime || 0 };
  if (!stalled) return;
  // Gan lai srcObject chi dung preview, khong dung stream dang quay/luu
  // nen chat luong va file dang quay khong doi.
  camDiagLog('rebind-revive');
  v.srcObject = null;
  v.srcObject = camStream;
  const pr = v.play();
  if (pr && pr.catch) pr.catch(() => {});
  fitCamPreview('revive');
  camDiagLater('rebind-revive');
}
function handleCamPreviewMetadata() {
  camDiagLog('loadedmetadata');
  fitCamPreview('loadedmetadata');
  const pending = camPreviewRebindStream;
  if (!pending || pending !== camStream) return;
  // Chỉ gắn lại đúng một lần cho luồng mới, mô phỏng thoát-vào lại vốn
  // làm hết co. Đang quay thì bỏ qua hẳn, không chạm preview giữa file.
  camPreviewRebindStream = null;
  if (!shouldRebindCamPreview(pending, camStream, isRecordingNow())) return;
  const v = $('cam-preview');
  if (!v) return;
  camDiagLog('rebind-preview');
  v.srcObject = null;
  v.srcObject = camStream;
  const pr = v.play();
  if (pr && pr.catch) pr.catch(() => {});
  fitCamPreview('rebind');
  camDiagLater('rebind-preview');
}
function fitCamPreview(source) {
  const v = $('cam-preview'); const box = $('camera');
  if (!v || !box) return;
  if (source) {
    const now = Date.now();
    if (!camDiagFitThrottle[source] || now - camDiagFitThrottle[source] > 250) {
      camDiagFitThrottle[source] = now;
      camDiagLog('fit', 'src=' + source);
    }
  }
  // Phu kin bang CSS object-fit:cover theo hop that sau xoay; bo kich
  // thuoc px cung cua huong cu (nguyen nhan co nho/den sau xoay).
  v.style.width = '100%'; v.style.height = '100%';
  v.style.left = '0'; v.style.top = '0';
  v.style.right = '0'; v.style.bottom = '0';
  paintCamZoom();
  ensureCamPreviewPlaying();
}
async function startCamStream(mode) {
  document.body.classList.add('camera-open');
  setCameraChrome(true);
  syncCamViewportSize();
  const landscape = camIsLandscape();
  const wantedKey = camKeyFor(mode, landscape);
  camDiagLog('start-stream', 'want=' + wantedKey + ' mode=' + mode);
  if (camKeepTimer) { clearTimeout(camKeepTimer); camKeepTimer = null; }
  if (camStreamAlive() && camStreamKey === wantedKey) {
    camTrack = camStream.getVideoTracks()[0] || null;
    lastVideoSettings = camTrack && camTrack.getSettings ? camTrack.getSettings() : lastVideoSettings;
    $('cam-preview').srcObject = camStream;
    camDiagLog('stream-tai-su-dung', 'key=' + wantedKey);
    fitCamPreview('start-reuse'); ensureCamPreviewPlaying();
    renderCamControls(true);
    updateCamHeader();
    updateFxMode();
    return;
  }
  stopCameraStream();
  document.body.classList.add('camera-open');
  setCameraChrome(true);
  if (mode === 'video') {
    let lastErr = null;
    for (const q of qualityFallbackOrder(videoQuality)) {
      try {
        const vc = videoConstraintsForQuality(q, landscape);
        camDiagLog('xin-stream-video', 'q=' + q + ' c=' + JSON.stringify(vc));
        const got = await requestCamStream(
          c => navigator.mediaDevices.getUserMedia(c),
          vc, audioMode);
        camStream = got.stream;
        lastAudioSettings = got.settings;
        if (got.fellBack) {
          toast('iPhone không nhận chế độ âm thanh đã chọn, app dùng micro mặc định để vẫn quay được.', 8000);
        }
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) throw err;
        // Mức cao không được cấp thì hạ dần, không ghi giả chất lượng.
      }
    }
    if (!camStream) throw lastErr || new Error('không mở được camera quay video');
  } else {
    const videoConstraints = photoConstraintsForOrientation(landscape);
    camDiagLog('xin-stream-anh', 'c=' + JSON.stringify(videoConstraints));
    camStream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
    lastAudioSettings = null;
  }
  camStreamKey = wantedKey;
  camTrack = camStream.getVideoTracks()[0] || null;
  if (camTrack) {
    lastVideoSettings = camTrack.getSettings ? camTrack.getSettings() : null;
    camTrack.onended = () => { if (camStreamKey === wantedKey) stopCameraStream(); };
    if (mode === 'video') {
      const actual = actualVideoQualityLabel(lastVideoSettings);
      const wanted = VIDEO_QUALITIES[videoQuality].label;
      if (actual && videoQualityRank(actual) < videoQualityRank(wanted)) {
        toast(`iPhone cấp ${actual} thay vì ${wanted} đã chọn. App quay đúng mức thật ${actual}.`, 9000);
      }
    }
  }
  camPreviewRebindStream = camStream;
  $('cam-preview').srcObject = camStream;
  camDiagLog('stream-moi', 'key=' + wantedKey);
  fitCamPreview('start-new'); ensureCamPreviewPlaying();
  camDiagLater('stream-moi');
  renderCamControls();
  updateCamHeader();
  updateFxMode();
}
function setCamModeUI(mode) {
  camMode = mode === 'video' ? 'video' : 'photo';
  $('camera').dataset.mode = camMode;
  document.querySelectorAll('#cam-mode button').forEach(b => {
    const active = b.dataset.camMode === camMode;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  $('cam-rec-info').hidden = camMode !== 'video';
  $('cam-shutter').setAttribute('aria-label',
    camMode === 'video' ? 'Bấm quay video' : 'Chụp một tấm');
  const nativeBtn = $('cam-native');
  if (nativeBtn) {
    // v78: HDR la <label for=...> cham truc tiep vao input goc (cu chi
    // nguoi dung that) nen iOS mo trinh quay/chup; click chuong trinh
    // vao input hidden sau closeCamera tung bi iOS PWA chan, nhat la VIDEO.
    nativeBtn.htmlFor = camMode === 'video' ? 'video-camera-input' : 'camera-input';
    nativeBtn.setAttribute('aria-label', camMode === 'video'
      ? 'Quay bằng Camera iPhone cho HDR' : 'Chụp bằng Camera iPhone cho HDR/chế độ đêm');
    nativeBtn.title = camMode === 'video' ? 'Camera iPhone · quay HDR' : 'Camera iPhone · HDR/đêm';
  }
  const fallbackBtn = $('cam-fallback-native');
  if (fallbackBtn) fallbackBtn.textContent = camMode === 'video'
    ? 'Quay bằng Camera iPhone' : 'Chụp bằng Camera iPhone';
  renderCamStrip();
  setCamSaved('');
}
async function switchCamMode(mode) {
  const next = mode === 'video' ? 'video' : 'photo';
  if (next === camMode) return;
  camDiagLog('chuyen-che-do', camMode + '->' + next);
  camDiagLater('chuyen-che-do');
  const token = camSessionToken;
  // Đang quay mà đổi VIDEO/ẢNH: dừng + lưu nền, giao diện đổi ngay sang
  // chế độ mới (nút tròn, hết Huỷ quay), không trạng thái nửa vời.
  if (isRecordingNow()) stopRecordingInBackground();
  // Đổi chế độ phải đổi stream: chờ các job lưu nền chốt file xong mới
  // tắt stream cũ, giao diện vẫn đổi ngay, không trạng thái nửa vời.
  const saving = recBackgroundJobs.size
    ? Promise.all([...recBackgroundJobs].map(j => j.stopPromise)) : null;
  // v77: doi ANH<->VIDEO ve 1x sach: zoom/native zoom cua stream cu
  // lech stream moi tung lam preview video co giua man, nut zoom bao 2
  // ma canh nho. Anh vuot/cham zoom lai trong che do moi nhu iPhone mo lai.
  camZoom = 1; camZoomMode = 1; camZoomFocus = { x: 0.5, y: 0.5 };
  paintCamZoom();
  setCamModeUI(next);
  if (saving) setCamSaved('Đang lưu video nền…', 20000);
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
  if (saving) await saving;
  // Anh đã đóng/mở lại camera trong lúc lưu nền: không tự mở stream nữa.
  if (token !== camSessionToken || $('camera').hidden || camMode !== next) return;
  setCamSaved('Đang mở camera…');
  try {
    await startCamStream(next);
    camDiagLog('chuyen-che-do-xong', 'mode=' + next);
    if (token !== camSessionToken || $('camera').hidden) return;
    $('cam-error').hidden = true;
    $('cam-shutter').disabled = false;
    setCamModeUI(next);
  } catch (err) {
    if (token !== camSessionToken || $('camera').hidden) return;
    showCamError('Không mở được camera ' + (next === 'video' ? 'quay video' : 'chụp ảnh') +
      ' (' + ((err && err.message) || err) + '). Anh dùng Camera iPhone gốc hoặc chọn từ thư viện nhé.');
  }
}
async function openCamera(mode) {
  if (camOpening || !$('camera').hidden) return;
  camDiagLog('mo-camera', 'mode=' + (mode || 'photo'));
  camDiagLater('mo-camera');
  camSessionToken += 1;
  camSessionIds = [];
  closeRecorderUI();
  $('camera').hidden = false;
  setCamModeUI(mode || 'photo');
  $('cam-error').hidden = true;
  $('cam-shutter').disabled = false;
  $('cam-flash').hidden = true;
  $('cam-zoom').hidden = true;
  $('cam-zoom').innerHTML = '';
  $('cam-exposure').hidden = true;
  setCamSaved('Đang mở camera…');
  renderCamStrip();
  document.body.classList.add('camera-open');
  setCameraChrome(true);
  updateFxMode();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showCamError('Trình duyệt này không mở được camera trong app. Anh chụp bằng Camera iPhone gốc hoặc chọn từ thư viện nhé.');
    return;
  }
  camOpening = true;
  try {
    await startCamStream(camMode);
  } catch (err) {
    camOpening = false;
    const denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
    showCamError(denied
      ? 'Anh chưa cấp quyền camera cho app nên chưa chụp liên tục được. Cấp quyền trong Cài đặt Safari/iPhone, hoặc chụp bằng Camera iPhone gốc bên dưới.'
      : 'Không mở được camera trong app (' + ((err && err.message) || err) + '). Anh chụp bằng Camera iPhone gốc hoặc chọn từ thư viện nhé.');
    return;
  }
  camOpening = false;
  // Không hiện độ phân giải/hướng dẫn ở dải trên: cảnh nét, trạng thái gọn.
  setCamSaved('');
}
async function capturePhoto() {
  if (camBusy || !camStream) return;
  const video = $('cam-preview');
  if (!video.videoWidth || !video.videoHeight) {
    toast('Camera chưa sẵn sàng.');
    return;
  }
  camBusy = true;
  $('cam-shutter').disabled = true;
  try {
    const canvas = document.createElement('canvas');
    if (camZoom <= 1) {
      // Chất lượng gốc như bản đầu tối: lấy trọn khung hình, không cắt vùng nhìn thấy.
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    } else {
    const digitalZoom = Math.max(1, camDigitalZoom());
    const box = $('camera');
    const visible = camCoverVisibleRect(video.videoWidth, video.videoHeight,
      box.clientWidth || window.innerWidth, box.clientHeight || window.innerHeight);
    const cropW = Math.max(1, Math.round(visible.width / digitalZoom));
    const cropH = Math.max(1, Math.round(visible.height / digitalZoom));
    const cropX = Math.round(clampCamZoom(camZoomFocus.x * video.videoWidth - cropW / 2,
      visible.x, visible.x + visible.width - cropW));
    const cropY = Math.round(clampCamZoom(camZoomFocus.y * video.videoHeight - cropH / 2,
      visible.y, visible.y + visible.height - cropH));
    canvas.width = cropW;
    canvas.height = cropH;
    canvas.getContext('2d').drawImage(video, cropX, cropY, cropW, cropH, 0, 0, canvas.width, canvas.height);
    }
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) throw new Error('không tạo được ảnh từ camera');
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const name = `IMG_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_` +
      `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}_${String(now.getMilliseconds()).padStart(3, '0')}.jpg`;
    const beforeIds = new Set(state.staged.map(it => it.id));
    const result = await addPhotos(
      [new File([blob], name, { type: 'image/jpeg', lastModified: now.getTime() })],
      { quiet: true });
    const addedItem = state.staged.find(it => !beforeIds.has(it.id));
    if (addedItem) {
      camSessionIds.push(addedItem.id);
      camSaveState.set(addedItem.id, result && result.draftFailures ? 'error' : 'saved');
    }
    renderCamStrip();
    if (addedItem) flyThumbToStrip(addedItem);
    setCamSaved(result && result.draftFailures
      ? 'Tấm vừa chụp chưa lưu bền được, đừng đóng app' : '');
    if (navigator.vibrate) { try { navigator.vibrate(12); } catch (_) {} }
  } catch (err) {
    toast('Chưa chụp được tấm này: ' + ((err && err.message) || err));
  } finally {
    camBusy = false;
    $('cam-shutter').disabled = false;
  }
}

// ---------- #336/#430 tấm kính chọn dự án/hạng mục ----------
let pickerKind = 'project';
function pickerItems() {
  if (pickerKind === 'project') {
    return state.projects.map(p => ({
      value: p.code, code: p.code, name: p.name,
      label: `${p.code} — ${p.name}`,
      sub: [p.investor, p.location].filter(Boolean).join(' · ')
    }));
  }
  const proj = selectedProject();
  return categoriesOf(proj ? proj.code : '').map(c => ({
    value: c.id, name: c.name, label: c.name, sub: proj ? proj.code : ''
  }));
}
function renderPickerList() {
  const list = $('picker-list');
  if (!list) return;
  const current = pickerKind === 'project' ? $('project-select').value : $('category-select').value;
  const items = filterPickerItems(pickerItems(), $('picker-search').value);
  list.innerHTML = items.length ? items.map(it =>
    `<button type="button" class="picker-item${it.value === current ? ' active' : ''}" role="option" aria-selected="${it.value === current}" data-picker-value="${escapeHtmlPhone(it.value)}">
      <span><b>${escapeHtmlPhone(it.label)}</b>${it.sub ? `<small>${escapeHtmlPhone(it.sub)}</small>` : ''}</span>
      ${it.value === current ? '<em>✓</em>' : ''}</button>`).join('')
    : '<p class="picker-none">Không tìm thấy. Thử gõ không dấu hoặc tạo mới bên dưới.</p>';
}
function openPicker(kind) {
  pickerKind = kind === 'category' ? 'category' : 'project';
  try {
    $('picker-title').textContent = pickerKind === 'project' ? 'Chọn dự án' : 'Chọn hạng mục';
    $('picker-add').textContent = pickerKind === 'project' ? '＋ Tạo dự án mới' : '＋ Tạo hạng mục mới';
    $('picker-search').value = '';
    $('picker-sheet').dataset.level = 'half';
    $('picker-sheet').style.transform = '';
    renderPickerList();
    $('picker-sheet-wrap').hidden = false;
    document.body.classList.add('sheet-open');
  } catch (_) {
    // Sheet lỗi thì mở lại ô chọn gốc làm đường dự phòng.
    const sel = $(pickerKind === 'project' ? 'project-select' : 'category-select');
    if (sel) { sel.hidden = false; sel.focus(); }
    toast('Chưa mở được tấm chọn.');
  }
}
function closePicker() {
  const wrap = $('picker-sheet-wrap');
  if (wrap) wrap.hidden = true;
  document.body.classList.remove('sheet-open');
}
function choosePickerValue(value) {
  if (pickerKind === 'project') {
    $('project-select').value = value;
    renderCategories();
  } else {
    $('category-select').value = value;
    const proj = selectedProject();
    recordRecentCategory(proj ? proj.code : '', value);
    renderCategories();
  }
  syncSelectedDestination(false);
  closePicker();
}
function bindPickerSheet() {
  $('project-picker').addEventListener('click', () => openPicker('project'));
  $('category-picker').addEventListener('click', () => openPicker('category'));
  $('picker-close').addEventListener('click', closePicker);
  $('picker-backdrop').addEventListener('click', closePicker);
  $('picker-search').addEventListener('input', renderPickerList);
  $('picker-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-picker-value]');
    if (btn) choosePickerValue(btn.dataset.pickerValue);
  });
  $('picker-add').addEventListener('click', () => {
    const kind = pickerKind;
    closePicker();
    if (kind === 'project') {
      $('project-form').hidden = false;
      $('np-code').focus();
    } else {
      $('category-form').hidden = false;
      $('new-category').focus();
    }
  });
  // Kéo tay cầm: 3 mức peek/half/full, kéo xuống quá mức thì đóng.
  const sheet = $('picker-sheet');
  const handle = $('picker-handle');
  let startY = null, dy = 0;
  handle.addEventListener('pointerdown', (e) => {
    startY = e.clientY; dy = 0;
    try { handle.setPointerCapture(e.pointerId); } catch (_) {}
  });
  handle.addEventListener('pointermove', (e) => {
    if (startY == null) return;
    dy = e.clientY - startY;
    sheet.style.transform = `translateY(${Math.max(-70, dy)}px)`;
  });
  const finishDrag = () => {
    if (startY == null) return;
    const level = sheet.dataset.level || 'half';
    if (dy > 150 || (dy > 80 && level === 'peek')) { closePicker(); }
    else if (dy > 70) sheet.dataset.level = level === 'full' ? 'half' : 'peek';
    else if (dy < -70) sheet.dataset.level = level === 'peek' ? 'half' : 'full';
    sheet.style.transform = '';
    startY = null; dy = 0;
  };
  handle.addEventListener('pointerup', finishDrag);
  handle.addEventListener('pointercancel', finishDrag);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('picker-sheet-wrap').hidden) closePicker();
  });
}

// ---------- #358 nhấn giữ xem nhanh + #071 vuốt xoá hoàn tác ----------
let suppressNextClick = false;
function bindLongPressSwipe() {
  let timer = 0, startX = 0, startY = 0, targetEl = null, longPressed = false;
  const clearTimer = () => { if (timer) clearTimeout(timer); timer = 0; };
  document.addEventListener('pointerdown', (e) => {
    const cell = e.target.closest('.staged,.cam-thumb');
    if (!cell || e.target.closest('button')) return;
    targetEl = cell; longPressed = false;
    startX = e.clientX; startY = e.clientY;
    clearTimer();
    timer = setTimeout(() => {
      const it = state.staged.find(x => x.id === cell.dataset.id);
      if (it) {
        longPressed = true; suppressNextClick = true;
        setTimeout(() => { suppressNextClick = false; }, 400);
        openLightbox(it);
        if (navigator.vibrate) { try { navigator.vibrate(10); } catch (_) {} }
      }
    }, 450);
  }, { passive: true });
  document.addEventListener('pointermove', (e) => {
    if (!targetEl) return;
    if (Math.abs(e.clientX - startX) > 12 || Math.abs(e.clientY - startY) > 12) clearTimer();
  }, { passive: true });
  document.addEventListener('pointerup', () => { clearTimer(); targetEl = null; }, { passive: true });
  document.addEventListener('pointercancel', () => { clearTimer(); targetEl = null; }, { passive: true });
  document.addEventListener('click', (e) => {
    if (suppressNextClick) {
      suppressNextClick = false;
      e.preventDefault(); e.stopPropagation();
    }
  }, true);

  // Vuốt trái xoá hàng chờ; ô nháp chỉ chạm để chọn/bỏ chọn, không vuốt xoá.
  let swipeEl = null, sx = 0, sy = 0, sdx = 0;
  document.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('#queue-list li[data-queue-id]');
    if (!el || e.target.closest('button')) return;
    swipeEl = el; sx = e.clientX; sy = e.clientY; sdx = 0;
  }, { passive: true });
  document.addEventListener('pointermove', (e) => {
    if (!swipeEl) return;
    const dx = e.clientX - sx, dy = e.clientY - sy;
    if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 14) {
      swipeEl.style.transform = ''; swipeEl = null; return;
    }
    if (dx < 0) {
      sdx = dx;
      swipeEl.style.transform = `translateX(${Math.max(-110, dx)}px)`;
      swipeEl.classList.toggle('swipe-ready', swipeDeleteDecision(dx, dy));
    }
  }, { passive: true });
  const endSwipe = async (e) => {
    if (!swipeEl) return;
    const el = swipeEl; swipeEl = null;
    const dx = e.clientX != null ? e.clientX - sx : sdx;
    const dy = e.clientY != null ? e.clientY - sy : 0;
    el.style.transform = ''; el.classList.remove('swipe-ready');
    if (!swipeDeleteDecision(dx, dy)) return;
    suppressNextClick = true;
    setTimeout(() => { suppressNextClick = false; }, 400);
    if (el.dataset.queueId) {
      await deleteQueueWithUndo(el.dataset.queueId, el);
    }
  };
  document.addEventListener('pointerup', endSwipe, { passive: true });
  document.addEventListener('pointercancel', endSwipe, { passive: true });
}
async function deleteQueueWithUndo(id, sourceEl) {
  if (isQueueDeleting(id)) return;
  deletingQueueIds.add(id);
  const items = await queueAllMerged().catch(() => []);
  const item = items.find(i => i.id === id);
  if (!item) { deletingQueueIds.delete(id); return; }
  // Đang upload thật: chặn xoá tới khi xong/lỗi, tránh hỏng file đang
  // gửi dở hoặc tạo trùng trên Drive. Mục chờ/lỗi xoá bình thường.
  if (item.status === 'sending') {
    deletingQueueIds.delete(id);
    toast('Mục này đang gửi.');
    return;
  }
  const wasPaused = isQueuePaused(item);
  const els = [sourceEl ||
    document.querySelector(`#queue-list li[data-queue-id="${id}"]`)].filter(Boolean);
  const entry = {
    kind: 'queue', ids: [id], phase: 'leaving',
    commit: async () => {
      entry.phase = 'pending';
      abortActiveUpload(id);
      try {
        await queueDelete(id);
        pausedQueueIds.delete(id);
      } catch (err) {
        if (wasPaused) pausedQueueIds.add(id);
        toast('Chưa xoá được mục chờ: ' + ((err && err.message) || err) +
          '. Mục vẫn còn trong hàng chờ.', 9000);
      } finally {
        deletingQueueIds.delete(id);
        renderQueue();
      }
    },
    restore: async () => {
      deletingQueueIds.delete(id);
      cancelDeleteLeaving(els);
      renderQueue();
    }
  };
  try {
    await deleteUndoManager.start(entry);
  } catch (err) {
    deletingQueueIds.delete(id);
    throw err;
  }
  await animateDeleteLeaving(els);
  if (pendingDelete === entry) { entry.phase = 'pending'; renderQueue(); }
}

// ---------- #258 mờ -> nét + #369 ảnh bay vào chồng nháp ----------
function bindThumbSharp() {
  document.addEventListener('load', (e) => {
    const el = e.target;
    if (el && el.classList && el.classList.contains('thumb-blur')) el.classList.add('loaded');
  }, true);
  document.addEventListener('loadeddata', (e) => {
    const el = e.target;
    if (el && el.classList && el.classList.contains('thumb-blur')) el.classList.add('loaded');
  }, true);
}
function flyThumbToStrip(item) {
  try {
    let reduced = false;
    try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) {}
    if (!shouldAnimateThumb({ reducedMotion: reduced, recording: isRecordingNow(),
      heavySending: state.processing && state.currentItemSize > RESUMABLE_THRESHOLD,
      cameraOpen: false })) return;
    const layer = $('fly-layer');
    const shutter = $('cam-shutter');
    const strip = $('cam-strip');
    if (!layer || !shutter || !strip || !item || !item.previewUrl) return;
    const from = shutter.getBoundingClientRect();
    const to = (strip.querySelector('.cam-thumb') || strip).getBoundingClientRect();
    const img = document.createElement('img');
    img.src = item.previewUrl;
    img.className = 'fly-thumb';
    const queueIndex = layer.querySelectorAll('.fly-thumb').length;
    img.style.transitionDelay = (queueIndex * 90) + 'ms';
    img.style.zIndex = String(10 - queueIndex);
    img.style.left = (from.left + from.width / 2 - 29) + 'px';
    img.style.top = (from.top + from.height / 2 - 29) + 'px';
    layer.appendChild(img);
    requestAnimationFrame(() => {
      img.style.transform = `translate(${to.left + to.width / 2 - 29 - (from.left + from.width / 2 - 29)}px,${to.top + to.height / 2 - 29 - (from.top + from.height / 2 - 29)}px) scale(.82)`;
      img.style.opacity = '.25';
    });
    setTimeout(() => img.remove(), 620 + queueIndex * 90);
  } catch (_) {}
}

async function handleCamOrientationChange() {
  camDiagLog('xoay-handle');
  fitCamPreview('xoay-handle');
  const box = $('camera');
  if (!box || box.hidden || !camStreamAlive()) return;
  const wantedKey = camKeyFor(camMode);
  camDiagLog('xoay-handle-key', 'want=' + wantedKey + ' cur=' + camStreamKey +
    ' restarting=' + (camOrientationRestarting ? 1 : 0));
  if (wantedKey === camStreamKey || camOrientationRestarting) return;
  // Đang quay: không đổi stream giữa file (dễ đứt/hỏng đoạn); preview
  // vẫn fit + pinch zoom tiếp, dừng quay xong mở lại sẽ theo hướng mới.
  if (isRecordingNow()) { setCamSaved('Đang quay: giữ hướng file hiện tại, zoom vẫn dùng được', 3500); return; }
  camOrientationRestarting = true;
  const token = camSessionToken;
  try {
    setCamSaved('Đang xoay camera theo máy…');
    await startCamStream(camMode);
    if (token === camSessionToken && !$('camera').hidden) {
      fitCamPreview(); renderCamControls(true); setCamSaved('');
    }
  } catch (err) {
    if (token === camSessionToken && !$('camera').hidden) {
      showCamError('Xoay máy xong chưa mở lại được camera (' + ((err && err.message) || err) + '). Anh đóng camera mở lại nhé.');
    }
  } finally { camOrientationRestarting = false; }
}
function syncCamViewportSize() {
  // v78: KHONG gan px cung cho khung camera nua. Px lay luc mo/chon do
  // phan giai (visualViewport con co) bi giu nguyen khi quay -> preview
  // co giua man. Khung bam inset:0 cua CSS, chi fit lai preview.
  const box = $('camera');
  if (!box || box.hidden) return;
  box.style.width = ''; box.style.height = '';
  fitCamPreview('sync-viewport');
}
function scheduleCamOrientationCheck() {
  const landNow = camIsLandscape();
  if (camDiagLastLandscape !== landNow) {
    camDiagLastLandscape = landNow;
    camDiagLog('xoay-schedule', 'land=' + (landNow ? 1 : 0));
    camDiagLater('xoay');
  }
  // iOS PWA cập nhật viewport chậm sau xoay: đồng bộ kích thước + fit
  // nhiều mốc, chỉ restart stream một lần khi hướng đã ổn định.
  [0, 120, 350, 700].forEach(ms => setTimeout(syncCamViewportSize, ms));
  [350, 900, 1600].forEach(ms => setTimeout(reviveCamPreviewIfStalled, ms));
  if (camOrientationTimer) clearTimeout(camOrientationTimer);
  camOrientationTimer = setTimeout(handleCamOrientationChange, 260);
}
function bindCamera() {
  ensureCamDiagUI();
  bindAudioMode();
  bindVideoQuality();
  bindSendConfirm();
  $('capture-btn').addEventListener('click', () => openCamera('photo'));
  $('cam-shutter').addEventListener('click', () => {
    if (camMode === 'video') toggleRecording().catch(err => toast('Quay video lỗi: ' + ((err && err.message) || err), 9000));
    else capturePhoto();
  });
  document.querySelectorAll('#cam-mode button').forEach(btn => {
    btn.addEventListener('click', () => switchCamMode(btn.dataset.camMode));
  });
  $('cam-cancel-rec').addEventListener('click', cancelRecorder);
  $('cam-done').addEventListener('click', () => closeCamera(true, 'save'));
  const openNativeCamera = () => {
    const inputId = camMode === 'video' ? 'video-camera-input' : 'camera-input';
    // Mo trinh goc TRONG cung cu bam truoc, dong camera sau: dong truoc
    // (dung stream + render) lam mat cu chi nguoi dung, iOS chan mo quay.
    $(inputId).click();
    if (!$('camera').hidden) closeCamera(false);
  };
  // Nut HDR la label: cham la iOS mo thang input goc; dong camera trong
  // su kien click cua input (dang quay thi luu nen nhu luat cu).
  ['camera-input','video-camera-input'].forEach(id => {
    $(id).addEventListener('click', () => {
      if (!$('camera').hidden) closeCamera(false);
    });
  });
  $('cam-fallback-native').addEventListener('click', openNativeCamera);
  $('cam-fallback-gallery').addEventListener('click', async () => { await closeCamera(false); $('gallery-input').click(); });
  $('cam-strip').addEventListener('click', async (e) => {
    const del = e.target.closest('.cam-thumb-del');
    if (del) {
      e.stopPropagation();
      const it = state.staged.find(x => x.id === del.dataset.id);
      if (it) await deleteStagedWithUndo(it, del.closest('.cam-thumb'));
      return;
    }
    const thumb = e.target.closest('.cam-thumb');
    if (!thumb) return;
    const it = state.staged.find(x => x.id === thumb.dataset.id);
    if (it) openLightbox(it);
  });
  $('cam-zoom').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-zoom]');
    if (!btn) return;
    setCamZoom(Number(btn.dataset.zoom), { x: 0.5, y: 0.5 });
  });
  $('cam-flash').addEventListener('click', async () => {
    if (!camTrack) return;
    try {
      camFlashOn = !camFlashOn;
      await camTrack.applyConstraints({ advanced: [{ torch: camFlashOn }] });
      $('cam-flash').classList.toggle('active', camFlashOn);
      $('cam-flash').setAttribute('aria-pressed', camFlashOn ? 'true' : 'false');
    } catch (_) {
      camFlashOn = false;
      toast('Máy này không bật flash trong app được.');
    }
  });
  const expRange = $('cam-exposure-range');
  if (expRange) expRange.addEventListener('input', async () => {
    if (!camTrack || !camTrack.getCapabilities) return;
    let caps = {};
    try { caps = camTrack.getCapabilities() || {}; } catch (_) { return; }
    if (!cameraControlSupport(caps).exposure) { $('cam-exposure').hidden = true; return; }
    const adv = { exposureCompensation: Number(expRange.value) };
    const expModes = caps.exposureMode || [];
    if (expModes.includes('manual')) adv.exposureMode = 'manual';
    else if (expModes.includes('continuous')) adv.exposureMode = 'continuous';
    try { await camTrack.applyConstraints({ advanced: [adv] }); } catch (_) {}
  });
  const preview = $('cam-preview');
  preview.addEventListener('loadedmetadata', handleCamPreviewMetadata);
  preview.addEventListener('resize', () => { camDiagLog('video-resize'); fitCamPreview('video-resize'); });
  preview.addEventListener('canplay', () => { camDiagLog('canplay'); ensureCamPreviewPlaying(); });
  preview.addEventListener('playing', () => camDiagLog('playing'));
  preview.addEventListener('stalled', reviveCamPreviewIfStalled);
  preview.addEventListener('waiting', ensureCamPreviewPlaying);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { fitCamPreview(); reviveCamPreviewIfStalled(); }
  });
  window.addEventListener('pageshow', () => { fitCamPreview(); reviveCamPreviewIfStalled(); });
  window.addEventListener('resize', scheduleCamOrientationCheck);
  window.addEventListener('orientationchange', scheduleCamOrientationCheck);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', scheduleCamOrientationCheck);
  // v75: app chính cố định dọc; camera/lightbox xoay theo máy.
  // Đưa camera + lightbox ra body để main xoay ngược không kéo theo.
  ['camera','lightbox'].forEach(id => { const el = $(id); if (el && el.parentNode !== document.body) document.body.appendChild(el); });
  const syncAppPortraitLock = () => {
    // v79: main ngang bám trực tiếp 100dvh/100dvw trong CSS, không dùng
    // số visualViewport JS đo lúc xoay (iOS cập nhật chậm, dễ giữ khổ cũ).
    const cam = $('camera'), lb = $('lightbox');
    const freeRotate = (cam && !cam.hidden) || (lb && !lb.hidden);
    const landscape = window.innerWidth > window.innerHeight;
    const type = (screen.orientation && screen.orientation.type) || '';
    const angle = typeof window.orientation === 'number' ? window.orientation : 0;
    const secondary = type === 'landscape-secondary' || angle === -90;
    // v77: banner/main CO DINH kho doc ke ca khi camera/xem anh xoay
    // ngang (hai lop do nam ngoai main, phu kin man). Truoc day mo
    // lightbox la main bo xoay nguoc, dong lai xoay tiep -> banner
    // dich vi tri va WebKit giu raster cu nen mo.
    document.body.classList.toggle('app-doc-nguoc', landscape);
    document.body.classList.toggle('app-doc-nguoc-trai', landscape && !secondary);
    document.body.classList.toggle('app-doc-nguoc-phai', landscape && secondary);
    // Camera ngang kiểu iPhone: nghiêng ngược bên thì cột nút gương bên.
    document.body.classList.toggle('cam-ngang-phai', landscape && !!(cam && !cam.hidden) && secondary);
  };
  window.__bfSyncAppPortraitLock = syncAppPortraitLock;
  window.addEventListener('resize', syncAppPortraitLock);
  window.addEventListener('orientationchange', () => [60,250,600].forEach(ms => setTimeout(syncAppPortraitLock, ms)));
  syncAppPortraitLock();
  ['camera','lightbox'].forEach(id => { const el=$(id); if(el) new MutationObserver(syncAppPortraitLock).observe(el,{attributes:true,attributeFilter:['hidden']}); });
  window.addEventListener('orientationchange', () => { camPointers.clear(); camPinchStart = null; camMultiTouch = false; camTouchStart = null; });
  let camTouchStart = null, camMultiTouch = false;
  const camPointers = new Map();
  let camPinchStart = null;
  // Điểm neo tính theo kích thước bố cục (không theo khung đã scale) và
  // cố định suốt một lượt vuốt: hình không trôi/bơi khi tay xoay hoặc
  // điểm giữa hai ngón lệch ngang.
  const camFocusAt = (midX, midY) => {
    const box = $('camera').getBoundingClientRect();
    const left = box.left + preview.offsetLeft;
    const top = box.top + preview.offsetTop;
    return {
      x: preview.offsetWidth ? (midX - left) / preview.offsetWidth : 0.5,
      y: preview.offsetHeight ? (midY - top) / preview.offsetHeight : 0.5
    };
  };
  const beginCamPinch = () => {
    if (camPointers.size !== 2) { camPinchStart = null; return; }
    const pts = [...camPointers.values()];
    camPinchStart = {
      lastDistance: Math.max(1, pinchDistance(pts[0], pts[1])),
      focus: camFocusAt((pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2)
    };
    camTouchStart = null;
    camMultiTouch = true;
    camSuppressFocusUntil = Date.now() + 600;
  };
  // Ngón thứ hai chạm bất cứ đâu trong camera (kể cả trên nút) cũng huỷ
  // vuốt ngang đổi ẢNH/VIDEO, tránh pinch ngang làm lật chế độ.
  $('camera').addEventListener('touchstart', (e) => {
    if (e.touches && e.touches.length > 1) {
      camMultiTouch = true;
      camTouchStart = null;
      camSuppressFocusUntil = Date.now() + 600;
    }
  }, { passive: true, capture: true });
  preview.addEventListener('touchstart', (e) => {
    if (e.touches && e.touches.length > 1) {
      camMultiTouch = true;
      camTouchStart = null;
      camSuppressFocusUntil = Date.now() + 600;
      return;
    }
    if (camMultiTouch) { camTouchStart = null; return; }
    const t = e.changedTouches && e.changedTouches[0];
    camTouchStart = t ? { x: t.clientX, y: t.clientY } : null;
  }, { passive: true });
  preview.addEventListener('touchend', (e) => {
    if (camMultiTouch) {
      camTouchStart = null;
      if (!e.touches || !e.touches.length) camMultiTouch = false;
      return;
    }
    const t = e.changedTouches && e.changedTouches[0];
    if (!t || !camTouchStart) return;
    const dx = t.clientX - camTouchStart.x;
    const dy = t.clientY - camTouchStart.y;
    camTouchStart = null;
    // Vuốt ngang một ngón kiểu Camera gốc: vuốt phải sang VIDEO, trái sang ẢNH.
    if (Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.35) return;
    camSuppressFocusUntil = Date.now() + 450;
    switchCamMode(dx > 0 ? 'video' : 'photo');
  }, { passive: true });
  preview.addEventListener('pointerdown', (e) => {
    camPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { preview.setPointerCapture(e.pointerId); } catch (_) {}
    if (camPointers.size === 2) beginCamPinch();
    else if (camPointers.size > 2) { camPinchStart = null; camMultiTouch = true; camTouchStart = null; }
  });
  preview.addEventListener('pointermove', (e) => {
    if (!camPointers.has(e.pointerId)) return;
    camPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (camPointers.size !== 2 || !camPinchStart) return;
    e.preventDefault();
    const pts = [...camPointers.values()];
    const distance = pinchDistance(pts[0], pts[1]);
    // Zoom từng bước theo tỉ lệ khoảng cách vừa đổi: ngang/dọc/chéo/xoay
    // tay như nhau, chạm trần 5× rồi thu lại ăn ngay, không vùng chết.
    const next = pinchZoomStep(camZoom, camPinchStart.lastDistance, distance);
    camPinchStart.lastDistance = Math.max(1, distance);
    setCamZoom(next, camPinchStart.focus);
    camSuppressFocusUntil = Date.now() + 600;
  }, { passive: false });
  const endCamPointer = (e) => {
    camPointers.delete(e.pointerId);
    // Ba ngón nhấc còn hai: neo lại từ mức hiện tại, pinch sống tiếp
    // thay vì chết tới khi nhấc hết tay.
    if (camPointers.size === 2) beginCamPinch();
    else if (camPointers.size < 2) camPinchStart = null;
    if (!camPointers.size) camSuppressFocusUntil = Date.now() + 450;
  };
  preview.addEventListener('pointerup', endCamPointer);
  preview.addEventListener('pointercancel', endCamPointer);
  preview.addEventListener('click', async (e) => {
    if (Date.now() < camSuppressFocusUntil) return;
    // Chạm lấy nét/kéo sáng tối chỉ khi API máy hỗ trợ thật; không hứa giả.
    if (!camTrack || !camTrack.getCapabilities) return;
    let caps = {};
    try { caps = camTrack.getCapabilities() || {}; } catch (_) { return; }
    const support = cameraControlSupport(caps);
    if (!support.focus && !support.exposure) return;
    const modes = caps.focusMode || [];
    if (support.focus) {
      const focus = $('cam-focus');
      focus.style.left = e.clientX + 'px';
      focus.style.top = e.clientY + 'px';
      focus.hidden = false;
      setTimeout(() => { focus.hidden = true; }, 900);
    }
    if (support.exposure) {
      const expBox = $('cam-exposure');
      expBox.style.left = Math.min(window.innerWidth - 154, Math.max(10, e.clientX + 52)) + 'px';
      expBox.style.top = Math.min(window.innerHeight - 170, Math.max(84, e.clientY - 20)) + 'px';
      expBox.hidden = false;
      if (camExposureTimer) clearTimeout(camExposureTimer);
      camExposureTimer = setTimeout(() => { expBox.hidden = true; }, 3500);
    }
    if (!support.focus) return;
    try {
      const adv = { focusMode: modes.includes('single-shot') ? 'single-shot' : 'continuous' };
      if (caps.pointsOfInterest) {
        const rect = preview.getBoundingClientRect();
        adv.pointsOfInterest = [{
          x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
          y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height))
        }];
      }
      await camTrack.applyConstraints({ advanced: [adv] });
    } catch (_) {}
  });
}
function bind() {
  bindCamera();
  bindPickerSheet();
  bindLongPressSwipe();
  bindThumbSharp();
  const qec = $('queue-empty-capture');
  if (qec) qec.addEventListener('click', () => { setTab('capture'); openCamera('photo'); });
  const hc = $('history-controls');
  if (hc) hc.addEventListener('click', (e) => {
    const f = e.target.closest('[data-history-filter]');
    if (f) { state.historyFilter = f.dataset.historyFilter || ''; renderSent(); return; }
    const v = e.target.closest('[data-history-view]');
    if (v) {
      state.historyView = v.dataset.historyView === 'list' ? 'list' : 'grid';
      try { localStorage.setItem('bfph-history-view', state.historyView); } catch (_) {}
      renderSent();
    }
  });
  const bfRefresh = $('bf-refresh');
  if (bfRefresh) bfRefresh.addEventListener('click', () => loadBuildflow(true));
  const bfFilters = $('bf-filters');
  if (bfFilters) bfFilters.addEventListener('click', (e) => {
    const p = e.target.closest('[data-bf-project]');
    const c = e.target.closest('[data-bf-category]');
    const w = e.target.closest('[data-bf-waiting]');
    if (p) state.bfProjectFilter = p.dataset.bfProject || '';
    else if (c) state.bfCategoryFilter = c.dataset.bfCategory || '';
    else if (w) state.bfWaitingOnly = !state.bfWaitingOnly;
    else return;
    renderBuildflow();
  });
  const bfContent = $('bf-content');
  if (bfContent) bfContent.addEventListener('click', (e) => {
    const card = e.target.closest('.bf-card');
    if (!card) return;
    const it = state.bfItems.find(x => x.id === card.dataset.bfId);
    if (!it) return;
    openLightbox({
      id: 'bf-' + it.id, name: it.name, projectCode: it.projectCode,
      categoryName: it.categoryName, isVideo: it.isVideo,
      durationSec: it.durationSec, buildflowOnly: true,
      received: it.received, displayPath: it.displayPath,
      webViewLink: it.webViewLink, driveId: it.id,
      size: it.size, mimeType: it.mimeType,
      thumbnailLink: it.thumbnailLink
    });
  });
  document.querySelectorAll('.pill-tab').forEach(btn => {
    btn.addEventListener('click', () => setTab(btn.dataset.tab));
  });
  const chipsBox = $('category-chips');
  if (chipsBox) chipsBox.addEventListener('click', (e) => {
    const chip = e.target.closest('.cat-recent-chip');
    if (!chip) return;
    $('category-select').value = chip.dataset.id;
    const proj = selectedProject();
    recordRecentCategory(proj ? proj.code : '', chip.dataset.id);
    renderCategories();
    syncSelectedDestination(false);
  });
  $('lightbox-close').addEventListener('click', closeLightbox);
  $('lightbox').addEventListener('click', (e) => {
    if (e.target === $('lightbox')) closeLightbox();
  });
  $('lightbox-select').addEventListener('click', () => {
    if (lightboxRetry) {
      closeLightbox();
      state.historyError = '';
      ensureHistoryDrive(true);
      return;
    }
    if (lightboxDriveUrl) { window.open(lightboxDriveUrl, '_blank', 'noopener'); return; }
    const it = state.staged.find(x => x.id === lightboxItemId);
    if (!it) { closeLightbox(); return; }
    it.selected = !it.selected;
    persistDraftMeta(it).catch(() => {});
    renderStaged();
    $('lightbox-select').textContent = it.selected ? 'Bỏ chọn mục này' : 'Chọn mục này để gửi';
  });
  // Kéo xuống làm mới danh mục (chỉ khi đang ở đầu trang, không quay/xem lớn).
  let ptrStartY = null, ptrDy = 0, ptrBusy = false;
  document.addEventListener('touchstart', (e) => {
    // v42: trang chính khóa cuộn, danh sách cuộn nội bộ. Chỉ kéo-làm-mới
    // khi không ở trong danh sách đang cuộn dở và không mở sheet/modal,
    // tránh chặn cuộn ngược của Hàng chờ/Lịch sử/BuildFlow.
    let scroller = e.target && e.target.closest
      ? e.target.closest('#queue-list,#sent-list,#bf-content,#staging-list,#picker-list,#send-confirm-groups,#tab-capture')
      : null;
    const sheetOpen = !$('picker-sheet-wrap').hidden ||
      !$('send-confirm-wrap').hidden || !$('busy-dialog').hidden;
    ptrStartY = (window.scrollY <= 0 && $('camera').hidden && $('lightbox').hidden &&
      !sheetOpen && (!scroller || scroller.scrollTop <= 0))
      ? e.touches[0].clientY : null;
    ptrDy = 0;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (ptrStartY == null || ptrBusy) return;
    ptrDy = e.touches[0].clientY - ptrStartY;
    const ptr = $('ptr');
    if (ptrDy > 8 && window.scrollY <= 0) {
      e.preventDefault();
      ptr.style.height = Math.min(56, ptrDy * 0.55) + 'px';
      ptr.classList.toggle('ready', ptrDy > 76);
      $('ptr-text').textContent = ptrDy > 76 ? 'Thả ra để cập nhật danh mục' : 'Kéo xuống để cập nhật danh mục';
    }
  }, { passive: false });
  document.addEventListener('touchend', async () => {
    const ptr = $('ptr');
    if (ptrStartY != null && ptrDy > 76 && !ptrBusy) {
      ptrBusy = true;
      ptr.classList.add('loading');
      ptr.style.height = '44px';
      if (state.tab === 'buildflow') {
        $('ptr-text').textContent = 'Đang tải danh sách BuildFlow…';
        await loadBuildflow(true).catch(() => {});
      } else if (state.tab === 'history') {
        $('ptr-text').textContent = 'Đang lấy ảnh thật từ Drive…';
        state.historyError = '';
        await ensureHistoryDrive(true).catch(() => {});
      } else {
        $('ptr-text').textContent = 'Đang cập nhật danh mục…';
        await refreshCatalog(true).catch(() => {});
      }
      ptr.classList.remove('loading', 'ready');
      ptrBusy = false;
    }
    ptr.style.height = '0';
    ptrStartY = null; ptrDy = 0;
  }, { passive: true });
  $('save-client-id').addEventListener('click', () => {
    const value = $('client-id-input').value.trim();
    if (!/\.apps\.googleusercontent\.com$/.test(value)) {
      toast('Web Client ID phải có dạng …apps.googleusercontent.com');
      return;
    }
    state.config.clientId = value;
    saveConfig(state.config);
    renderAuth();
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
      if (state.historyError === 'auth') state.historyError = '';
      if (state.tab === 'history') renderSent();
      await refreshCatalog(false);
      processQueue();
    } catch (err) { toast(err.message); }
  });
  $('project-select').addEventListener('change', () => {
    renderCategories();
    syncSelectedDestination(false);
  });
  $('category-select').addEventListener('change', () => {
    const proj = selectedProject();
    recordRecentCategory(proj ? proj.code : '', $('category-select').value);
    renderCategories();
    syncSelectedDestination(false);
  });
  let noteSyncTimer = 0;
  $('note').addEventListener('input', () => {
    clearTimeout(noteSyncTimer);
    noteSyncTimer = setTimeout(() => syncSelectedDestination(true), 350);
  });
  $('note').addEventListener('change', () => syncSelectedDestination(true));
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
    syncSelectedDestination(false);
    try {
      await queuePut({
        id: uid(), kind: 'record', fileName: `bf-record-project-${uid()}.json`,
        record: { type: 'project', project: proj },
        status: 'waiting', error: '', createdAt: Date.now()
      });
    } catch (err) {
      toast('Dự án đã tạo trên máy nhưng chưa xếp hàng đồng bộ được: ' +
        ((err && err.message) || err), 10000);
    }
    $('project-form').hidden = true;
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
      try {
        await queuePut({
          id: uid(), kind: 'record', fileName: `bf-record-category-${uid()}.json`,
          record: { type: 'category', projectCode: proj.code, category: cat },
          status: 'waiting', error: '', createdAt: Date.now()
        });
      } catch (err) {
        toast('Hạng mục đã tạo trên máy nhưng chưa xếp hàng đồng bộ được: ' +
          ((err && err.message) || err), 10000);
      }
    }
    renderCategories();
    $('category-select').value = cat.id;
    renderCategories();
    syncSelectedDestination(false);
    $('new-category').value = '';
    $('category-form').hidden = true;
    renderQueue(); processQueue();
  });
  $('camera-input').addEventListener('change', (e) => { const n=e.target.files.length; addPhotos(e.target.files); e.target.value=''; if(n) setTimeout(()=>$('camera-input').click(),350); });
  $('video-camera-input').addEventListener('change', (e) => { const n=e.target.files.length; addPhotos(e.target.files); e.target.value=''; if(n) setTimeout(()=>$('video-camera-input').click(),350); });
  $('gallery-input').addEventListener('change', (e) => { addPhotos(e.target.files); e.target.value = ''; });
  $('record-btn').addEventListener('click', openRecorder);
  $('retry-btn').addEventListener('click', () => processQueue(true));
  $('toggle-history').addEventListener('click', () => { const l=$('sent-list'); l.hidden=!l.hidden; $('toggle-history').textContent=l.hidden?'Chi tiết lịch sử gửi ▸':'Chi tiết lịch sử gửi ▾'; });
  $('sent-list').addEventListener('click', (e) => {
    if (e.target.closest('[data-empty-capture]')) { setTab('capture'); openCamera('photo'); return; }
    if (e.target.closest('[data-history-retry]')) {
      state.historyError = '';
      ensureHistoryDrive(true);
      return;
    }
    const card = e.target.closest('.history-card,.history-row');
    if (card) {
      const x = sentLog()[Number(card.dataset.historyIndex)];
      if (x) {
        const matched = historyMatch(x);
        const st = historyDriveState(x, matched, {
          loading: state.historyLoading, error: state.historyError,
          loaded: Boolean(state.historyDriveItems)
        });
        openLightbox({
          id: 'history-' + card.dataset.historyIndex, name: x.name,
          projectCode: x.projectCode, categoryName: x.categoryName,
          isVideo: Boolean(x.isVideo || (matched && matched.isVideo)),
          durationSec: (matched && matched.durationSec) || x.durationSec,
          historyOnly: true,
          driveId: matched ? matched.id : (x.driveFileId || ''),
          size: (matched && matched.size) || x.size || 0,
          mimeType: (matched && matched.mimeType) || x.mime || '',
          thumbnailLink: matched ? matched.thumbnailLink : '',
          webViewLink: matched ? matched.webViewLink : '',
          unavailableText: historyWaitLabel(st) +
            '. Chạm Thử lại tải ảnh hoặc Làm mới ở Lịch sử.'
        });
      }
      return;
    }
    const batch = e.target.closest('.batch');
    if (!batch) return;
    const photos = batch.querySelector('.batch-photos');
    if (photos) photos.hidden = !photos.hidden;
  });
  $('send-staged').addEventListener('click', sendStaged);
  $('clear-staged').addEventListener('click', async () => {
    const items = state.staged.slice();
    if (!items.length) return;
    const els = Array.from(document.querySelectorAll('#staging-list .staged'));
    let removed = false;
    const finishRemoval = () => {
      if (removed) return;
      removed = true;
      const ids = new Set(items.map(it => it.id));
      state.staged = state.staged.filter(it => !ids.has(it.id));
      renderStaged();
      if (typeof renderCamStrip === 'function') renderCamStrip();
    };
    const entry = {
      kind: 'staged', ids: items.map(it => it.id), phase: 'leaving',
      commit: async () => {
        finishRemoval();
        const failed = [];
        for (const it of items) {
          try {
            await deleteDraft(it.id);
            try { URL.revokeObjectURL(it.previewUrl); } catch (_) {}
          } catch (_) { failed.push(it); }
        }
        if (failed.length) {
          failed.forEach((it) => {
            if (!state.staged.some(x => x.id === it.id)) state.staged.push(it);
          });
          renderStaged();
          if (typeof renderCamStrip === 'function') renderCamStrip();
          toast('Chưa xoá được ' + failed.length + ' nháp, các mục đó vẫn còn trong nháp.', 9000);
        }
      },
      restore: async () => {
        cancelDeleteLeaving(els);
        items.forEach((it, i) => {
          if (!state.staged.some(x => x.id === it.id)) {
            state.staged.splice(Math.min(i, state.staged.length), 0, it);
          }
        });
        renderStaged();
        if (typeof renderCamStrip === 'function') renderCamStrip();
      }
    };
    await deleteUndoManager.start(entry);
    await animateDeleteLeaving(els);
    if (pendingDelete === entry) { entry.phase = 'pending'; finishRemoval(); }
  });
  const toggleStagedSelected = (it) => {
    if (!it) return;
    it.selected = !it.selected;
    renderStaged();
    persistDraftMeta(it).catch(() => {});
  };
  $('staging-list').addEventListener('click', (e) => {
    const cell = e.target.closest('.staged');
    if (!cell) return;
    e.stopPropagation();
    toggleStagedSelected(state.staged.find(x => x.id === cell.dataset.id));
  });
  $('staging-list').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const cell = e.target.closest('.staged');
    if (!cell || e.target.closest('.pick')) return;
    e.preventDefault();
    toggleStagedSelected(state.staged.find(x => x.id === cell.dataset.id));
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { resumeAutoSync(); checkWorkerLoginOnReturn(); }
    else {
      flushRecordingChunk();
      if (!isRecordingNow()) {
        if (!$('camera').hidden) closeCamera(false);
        else stopCameraStream();
      }
    }
  });
  window.addEventListener('pagehide', () => {
    flushRecordingChunk();
    if (!isRecordingNow()) {
      if (!$('camera').hidden) closeCamera(false);
      else stopCameraStream();
    }
  });
  window.addEventListener('pageshow', () => { resumeAutoSync(); checkWorkerLoginOnReturn(); });
  window.addEventListener('focus', () => { checkWorkerLoginOnReturn(); });
  $('delete-undo').addEventListener('click', () => { deleteUndoManager.undo().catch(() => {}); });
  $('queue-list').addEventListener('click', async (e) => {
    const pauseBtn = e.target.closest('.queue-pause');
    if (pauseBtn) { await toggleQueuePause(pauseBtn.dataset.id); return; }
    const btn = e.target.closest('.queue-del');
    if (!btn) return;
    await deleteQueueWithUndo(btn.dataset.id);
  });
  $('refresh-btn').addEventListener('click', () => refreshCatalog(true));
  window.addEventListener('online', () => {
    renderNet();
    if (state.historyError === 'offline') state.historyError = '';
    if (state.tab === 'history') renderSent();
    processQueue(true);
  });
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
function currentTheme() {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}
function applyTheme(theme, save) {
  const t = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
  const btn = $('theme-toggle');
  if (btn) {
    btn.setAttribute('aria-checked', t === 'dark' ? 'true' : 'false');
    btn.setAttribute('aria-label', t === 'dark'
      ? 'Đang giao diện tối, chạm để chuyển sáng'
      : 'Đang giao diện sáng, chạm để chuyển tối');
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = document.documentElement.classList.contains('camera-chrome') ? '#000000' : (t === 'dark' ? '#0b1020' : '#eef6fe');
  if (save) {
    try { localStorage.setItem('bfph-theme', t); } catch (_) {}
  }
}
function bindThemeToggle() {
  applyTheme(currentTheme(), false);
  const btn = $('theme-toggle');
  if (btn) {
    btn.addEventListener('click', () => {
      applyTheme(currentTheme() === 'dark' ? 'light' : 'dark', true);
    });
  }
  // Chưa chọn tay thì đi theo sáng/tối của iPhone khi hệ thống đổi.
  try {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e) => {
      let saved = '';
      try { saved = localStorage.getItem('bfph-theme') || ''; } catch (_) {}
      if (saved !== 'light' && saved !== 'dark') applyTheme(e.matches ? 'dark' : 'light', false);
    };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
  } catch (_) {}
}
function renderNet() {
  $('net-status').textContent = navigator.onLine ? '' : 'Mất mạng — cứ chụp, ảnh xếp hàng trong máy.';
  $('net-status').hidden = navigator.onLine;
  renderHeroSub();
  if (!navigator.onLine && state.processing) state.sendState = 'offline';
  renderQueue();
}
async function init() {
  parseOAuthReturn();
  loadToken();
  loadCatalogCache();
  bind();
  bindFrameLockAndPerf();
  bindThemeToggle();
  setTab('capture');
  updateFxMode();
  renderAuth(); renderProjects(); renderNet(); renderQueue(); renderStaged();
  if (isLoggedIn()) { clearAuthPending(); dismissToast(AUTH_WAIT_MSG); }
  if (state.config.workerUrl && !isLoggedIn()) {
    if (state.authJustOk || authPendingFresh()) checkWorkerLoginOnReturn();
    else requestTokenViaWorker(false).then(() => {
      renderAuth(); refreshCatalog(false); processQueue();
    }).catch(() => { renderAuth(); }); // chưa từng đăng nhập: im lặng, nút Đăng nhập vẫn hiện
  }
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
  // Khôi phục nháp + video quay dở trước, rồi mới tự gửi hàng chờ.
  restoreDrafts()
    .then(() => recoverRecordings())
    .catch(() => {})
    .then(() => resumeAutoSync());
}
document.addEventListener('DOMContentLoaded', init);
if (typeof module !== 'undefined') module.exports = {
  queueOrder, queueSummary, slug, dateParts, backoffMs, selectQueueItems,
  parseRangeHeader, chunkPlan, appPropQuery, pickDuplicate, storageRisk,
  chunkTimeoutMs, RESUMABLE_THRESHOLD, UPLOAD_CHUNK,
  progressPct, itemLoadedBytes, totalProgress, batchProgress, speedEta,
  formatMB, formatEta, recentCategories, shouldReduceFx,
  normalizeSearch, filterPickerItems, historyCategories, filterHistory,
  matchHistoryDriveItem, historyDriveState, driveMediaUrl, driveViewUrl,
  lightboxVideoNeedsConfirm, lightboxMime,
  swipeDeleteDecision, cameraControlSupport, supportedZoomLevels, recSizeLevel, recUploadEstimate,
  shouldAnimateThumb, createDeleteUndoManager, DELETE_UNDO_MS,
  lineIcon, trashIcon, formatDuration, mergeCatalog, createSha256,
  AUDIO_MODES, AUDIO_MODE_KEY, normalizeAudioMode, readAudioMode,
  audioConstraintsForMode, audioBitrateForMode, recorderOptionsForMode,
  requestCamStream,
  VIDEO_QUALITIES, VIDEO_QUALITY_KEY, normalizeVideoQuality, readVideoQuality,
  videoConstraintsForQuality, photoConstraintsForOrientation,
  shouldRebindCamPreview, camKeyFor,
  actualVideoQualityLabel, videoQualityRank,
  qualityFallbackOrder, isQueuePaused, queuePauseLabel, pausedUploadError,
  isHeavyWork, showBusy, updateBusy, hideBusy, withBusy, busyYield,
  buildflowReceipt, buildflowDisplayPath, normalizeBuildflowItems,
  buildflowFilterOptions, filterBuildflowItems, buildflowThumbUrl,
  buildflowListUrl, thumbCacheSet, BF_THUMB_CACHE_MAX,
  applyDestinationToSelected,
  selectedDestinationLabel,
  stagedDestination, groupStagedForSend, sendConfirmSummary,
  canConfirmSend, createSendConfirmManager
};
