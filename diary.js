'use strict';
/* Nhật ký thi công đợt 1 — module riêng gắn vào Hiện trường PRO v51.
   Ghi trên điện thoại, lưu nháp/hàng chờ offline, gửi JSON + media qua
   Drive Hộp đến bằng hàng chờ hiện có. Không đụng luồng chụp/quay. */
(function () {
  const ENTRIES_KEY = 'bfph-diary-entries-v1';
  const DRAFT_KEY = 'bfph-diary-draft-v1';
  const SETTINGS_KEY = 'bfph-diary-settings-v1';
  const REST_KEY = 'bfph-diary-rest-days-v1';
  const NOTIFIED_KEY = 'bfph-diary-notified-v1';
  const EXTRA_FIELDS = [
    ['materials', 'Vật liệu', 'Vd: Đất đắp 420 m³, cấp phối đá dăm 180 m³…'],
    ['acceptance', 'Nghiệm thu độ chặt', 'Vd: Kiểm tra K98 tại Km2+450, Km2+600 đạt yêu cầu…'],
    ['survey', 'Cao độ / trắc đạc', 'Vd: Kiểm tra cao độ tim tuyến, độ dốc ngang…'],
    ['safety', 'Sự cố / an toàn', 'Vd: Bố trí biển báo, cọc tiêu, người cảnh giới…'],
    ['recommendation', 'Kiến nghị', 'Vd: Kiến nghị TVGS kiểm tra đoạn đất yếu…'],
    ['note', 'Ghi chú', 'Ghi chú thêm cho hồ sơ…']
  ];
  const ROAD_TEMPLATES = [
    ['Nền đường K95', 'Đào/đắp nền đường, san gạt, tưới ẩm và lu lèn đạt độ chặt K95 tại lý trình …'],
    ['Nền đường K98', 'Đắp nền đường lớp cuối, san gạt, tưới ẩm và lu lèn đạt độ chặt K98 tại lý trình …'],
    ['Cấp phối đá dăm', 'Rải cấp phối đá dăm, san gạt đúng cao độ, tưới ẩm và lu lèn chặt tại lý trình …'],
    ['Bê tông nhựa', 'Tưới nhựa dính bám, thảm bê tông nhựa, kiểm tra nhiệt độ và lu lèn mặt đường tại lý trình …'],
    ['Cống / rãnh', 'Thi công cống/rãnh thoát nước, kiểm tra cao độ đáy, độ dốc và mối nối tại lý trình …'],
    ['Taluy', 'Bạt mái taluy, kiểm tra độ dốc mái và gia cố chống xói tại lý trình …'],
    ['An toàn giao thông', 'Lắp đặt/bổ sung biển báo, cọc tiêu, hộ lan và bố trí an toàn giao thông tại lý trình …']
  ];

  function pad2(n) { return String(n).padStart(2, '0'); }
  function dateKeyOf(d) {
    const x = d instanceof Date ? d : new Date(d || Date.now());
    return x.getFullYear() + '-' + pad2(x.getMonth() + 1) + '-' + pad2(x.getDate());
  }
  function parseDateKey(key) {
    const p = String(key || '').split('-').map(Number);
    return new Date(p[0] || 1970, (p[1] || 1) - 1, p[2] || 1);
  }
  function addDaysKey(key, days) {
    const d = parseDateKey(key);
    d.setDate(d.getDate() + days);
    return dateKeyOf(d);
  }
  function formatDateDisplay(key) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
    return m ? m[3] + '/' + m[2] + '/' + m[1] : '';
  }
  function formatTimeDisplay(hhmm) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
    if (!m) return '';
    return pad2(Math.min(23, Number(m[1]))) + ':' + m[2];
  }
  function minutesOf(hhmm, fallback) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
    if (!m) return fallback;
    return Math.min(1439, Math.max(0, Number(m[1]) * 60 + Number(m[2])));
  }
  function defaultSettings() {
    return { enabled: true, firstTime: '17:30', secondTime: '20:00', snoozeUntil: 0 };
  }
  function normalizeSettings(raw) {
    const s = Object.assign(defaultSettings(), raw || {});
    s.enabled = s.enabled !== false;
    if (!/^\d{2}:\d{2}$/.test(s.firstTime)) s.firstTime = '17:30';
    if (!/^\d{2}:\d{2}$/.test(s.secondTime)) s.secondTime = '20:00';
    s.snoozeUntil = Number(s.snoozeUntil) || 0;
    return s;
  }
  function diaryStreak(doneDates, restDates, todayKey) {
    const done = new Set(doneDates || []);
    const rest = new Set(restDates || []);
    let cursor = todayKey;
    if (!done.has(cursor) && !rest.has(cursor)) cursor = addDaysKey(cursor, -1);
    let streak = 0;
    while (done.has(cursor) || rest.has(cursor)) {
      if (done.has(cursor)) streak += 1;
      cursor = addDaysKey(cursor, -1);
      if (streak > 3650) break;
    }
    return streak;
  }
  function reminderDecision(opts) {
    const o = opts || {};
    const settings = normalizeSettings(o.settings);
    if (!settings.enabled || o.doneToday || o.restToday) return { due: false, slot: '' };
    const now = o.now instanceof Date ? o.now : new Date(o.now || Date.now());
    if (settings.snoozeUntil && now.getTime() < settings.snoozeUntil) {
      return { due: false, slot: '', snoozed: true };
    }
    const mins = now.getHours() * 60 + now.getMinutes();
    const first = minutesOf(settings.firstTime, 17 * 60 + 30);
    const second = minutesOf(settings.secondTime, 20 * 60);
    let slot = '';
    if (mins >= second && second > first) slot = 'second';
    else if (mins >= first) slot = 'first';
    if (!slot) return { due: false, slot: '' };
    const notified = o.notified || {};
    if (notified.date === dateKeyOf(now) && notified.slot === slot) {
      return { due: false, slot, already: true };
    }
    // Đã qua giờ nhắc lại mà chưa từng nhắc lần đầu (app đóng): chỉ nhắc
    // một lần ở mốc thứ hai, không dồn hai thông báo.
    return { due: true, slot };
  }
  function cleanText(v, max) {
    return String(v == null ? '' : v).trim().slice(0, max || 4000);
  }
  function normalizeQuantities(rows) {
    return (rows || []).map(r => {
      const amount = r && r.amount !== '' && r.amount != null && isFinite(Number(r.amount))
        ? Number(r.amount) : null;
      return {
        label: cleanText(r && r.label, 160),
        amount,
        unit: cleanText(r && r.unit, 30),
        note: cleanText(r && r.note, 300)
      };
    }).filter(r => r.label || r.amount != null || r.note);
  }
  function normalizeDiaryPayload(raw, nowIso) {
    const r = raw || {};
    const extras = {};
    EXTRA_FIELDS.forEach(([key]) => {
      extras[key] = cleanText(r.extras && r.extras[key], 3000);
    });
    return {
      schemaVersion: 1,
      type: 'construction-diary',
      id: cleanText(r.id, 80),
      revision: Math.max(1, Number(r.revision) || 1),
      date: /^\d{4}-\d{2}-\d{2}$/.test(r.date || '') ? r.date : dateKeyOf(new Date()),
      shift: r.shift === 'night' ? 'night' : 'day',
      startTime: /^\d{2}:\d{2}$/.test(r.startTime || '') ? r.startTime : '07:30',
      endTime: /^\d{2}:\d{2}$/.test(r.endTime || '') ? r.endTime : '17:00',
      project: {
        code: cleanText(r.project && r.project.code, 60),
        name: cleanText(r.project && r.project.name, 240)
      },
      category: {
        id: cleanText(r.category && r.category.id, 100),
        name: cleanText(r.category && r.category.name, 240)
      },
      location: cleanText(r.location, 240),
      content: cleanText(r.content, 6000),
      quantities: normalizeQuantities(r.quantities),
      manpower: {
        total: r.manpower && r.manpower.total !== '' && isFinite(Number(r.manpower.total))
          ? Number(r.manpower.total) : null,
        detail: cleanText(r.manpower && r.manpower.detail, 400)
      },
      equipment: (r.equipment || []).map(x => cleanText(x, 160)).filter(Boolean).slice(0, 30),
      weather: {
        summary: cleanText(r.weather && r.weather.summary, 160),
        temperatureC: r.weather && r.weather.temperatureC !== '' &&
          isFinite(Number(r.weather.temperatureC)) ? Number(r.weather.temperatureC) : null,
        note: cleanText(r.weather && r.weather.note, 500)
      },
      issue: cleanText(r.issue, 3000),
      extras,
      media: (r.media || []).map(m => ({
        id: cleanText(m && m.id, 80),
        name: cleanText(m && m.name, 260),
        mime: cleanText(m && m.mime, 100),
        size: Math.max(0, Number(m && m.size) || 0),
        isVideo: Boolean(m && m.isVideo),
        driveFileId: cleanText(m && m.driveFileId, 120)
      })).filter(m => m.id),
      source: 'hien-truong-pro',
      createdAt: r.createdAt || nowIso || new Date().toISOString(),
      updatedAt: nowIso || new Date().toISOString(),
      sync: { status: 'queued' }
    };
  }
  function validateDiary(payload) {
    const errors = [];
    if (!payload.id) errors.push('Thiếu mã bản ghi.');
    if (!payload.project.code && !payload.project.name) errors.push('Anh chọn dự án trước nhé.');
    if (!payload.category.name) errors.push('Anh chọn hạng mục trước nhé.');
    if (!payload.content) errors.push('Anh ghi nội dung thi công hôm nay nhé.');
    return errors;
  }
  function statusLabel(entry) {
    if (!entry) return '';
    if (entry.localStatus === 'received' &&
      Number(entry.receivedRevision || 0) >= Number(entry.payload.revision || 1)) {
      return 'BuildFlow đã nhận';
    }
    if (entry.localStatus === 'drive') return 'Đã lên Drive · chờ máy';
    if (entry.localStatus === 'error') return 'Chờ gửi lại';
    return 'Đang chờ gửi';
  }

  const pure = {
    dateKeyOf, addDaysKey, formatDateDisplay, formatTimeDisplay, minutesOf, normalizeSettings, diaryStreak,
    reminderDecision, normalizeQuantities, normalizeDiaryPayload,
    validateDiary, statusLabel, ROAD_TEMPLATES, EXTRA_FIELDS
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = pure;
    return;
  }
  if (typeof document === 'undefined') return;

  const esc = (v) => (typeof escapeHtmlPhone === 'function'
    ? escapeHtmlPhone(v)
    : String(v == null ? '' : v).replace(/[&<>\"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const el = (id) => document.getElementById(id);
  let entries = loadJson(ENTRIES_KEY, []);
  let restDays = loadJson(REST_KEY, []);
  let settings = normalizeSettings(loadJson(SETTINGS_KEY, {}));
  let draft = loadJson(DRAFT_KEY, null);
  let view = 'home';
  let reminderTimer = 0;
  let draftSaveTimer = 0;
  let objectUrls = [];

  function loadJson(key, fallback) {
    try {
      const v = JSON.parse(localStorage.getItem(key) || 'null');
      return v == null ? fallback : v;
    } catch (_) { return fallback; }
  }
  function saveJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
  }
  function saveEntries() { saveJson(ENTRIES_KEY, entries.slice(0, 400)); }
  function saveSettings() { saveJson(SETTINGS_KEY, settings); }
  function todayKey() { return dateKeyOf(new Date()); }
  function doneToday() { return entries.some(e => e.payload && e.payload.date === todayKey()); }
  function restToday() { return restDays.includes(todayKey()); }
  function newDraft(fromEntry) {
    const now = new Date();
    const proj = typeof selectedProject === 'function' ? selectedProject() : null;
    const catSel = el('category-select');
    const cats = proj && typeof categoriesOf === 'function' ? categoriesOf(proj.code) : [];
    const cat = cats.find(c => catSel && c.id === catSel.value) || cats[0] || null;
    const base = fromEntry ? JSON.parse(JSON.stringify(fromEntry.payload)) : null;
    return {
      id: base ? base.id : uid(),
      editingId: base ? base.id : '',
      date: base ? base.date : todayKey(),
      shift: base ? base.shift : 'day',
      startTime: base ? base.startTime : '07:30',
      endTime: base ? base.endTime : '17:00',
      project: base ? base.project : { code: proj ? proj.code : '', name: proj ? proj.name : '' },
      category: base ? base.category : { id: cat ? cat.id : '', name: cat ? cat.name : '' },
      location: base ? base.location : '',
      content: base ? base.content : '',
      quantities: base && base.quantities.length ? base.quantities : [{ label: '', amount: '', unit: '', note: '' }],
      manpower: base ? base.manpower : { total: '', detail: '' },
      equipmentText: base ? (base.equipment || []).join(', ') : '',
      weather: base ? base.weather : { summary: '', temperatureC: '', note: '' },
      issue: base ? base.issue : '',
      extras: base ? base.extras : {},
      openExtras: base ? EXTRA_FIELDS.filter(([k]) => base.extras && base.extras[k]).map(([k]) => k) : [],
      media: base ? (base.media || []).map(m => Object.assign({}, m, { existing: true })) : [],
      createdAt: base ? base.createdAt : now.toISOString()
    };
  }
  function ensureDraft() {
    if (!draft || !draft.id) draft = newDraft(null);
    return draft;
  }
  function persistDraftSoon() {
    const mark = el('diary-draft-state');
    if (mark) mark.textContent = 'Đang lưu nháp…';
    clearTimeout(draftSaveTimer);
    draftSaveTimer = setTimeout(() => {
      saveJson(DRAFT_KEY, draft);
      const m = el('diary-draft-state');
      if (m) m.textContent = 'Đã lưu nháp';
      renderBadge();
    }, 250);
  }
  function clearDraft() {
    draft = null;
    try { localStorage.removeItem(DRAFT_KEY); } catch (_) {}
  }
  function projectOptions(selectedCode) {
    const list = (typeof state !== 'undefined' && state.projects) || [];
    if (!list.length) return '<option value="">Chưa có dự án · tạo ở tab Chụp</option>';
    return list.map(p =>
      `<option value="${esc(p.code)}"${p.code === selectedCode ? ' selected' : ''}>${esc(p.code)} — ${esc(p.name)}</option>`).join('');
  }
  function categoryOptions(projectCode, selectedId, selectedName) {
    const list = typeof categoriesOf === 'function' ? categoriesOf(projectCode) : [];
    if (!list.length) {
      return selectedName
        ? `<option value="${esc(selectedId || '')}" selected>${esc(selectedName)}</option>`
        : '<option value="">Chưa có hạng mục · tạo ở tab Chụp</option>';
    }
    return list.map(c =>
      `<option value="${esc(c.id)}"${c.id === selectedId || c.name === selectedName ? ' selected' : ''}>${esc(c.name)}</option>`).join('');
  }
  function weekHtml() {
    const today = todayKey();
    const dow = (parseDateKey(today).getDay() + 6) % 7; // thứ Hai = 0
    const monday = addDaysKey(today, -dow);
    const labels = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
    return labels.map((label, i) => {
      const key = addDaysKey(monday, i);
      const done = entries.some(e => e.payload.date === key);
      const rest = restDays.includes(key);
      const cls = done ? 'done' : (rest ? 'rest' : '');
      const mark = done ? '✓' : (rest ? 'Nghỉ' : String(parseDateKey(key).getDate()));
      return `<div class="diary-day"><span class="diary-dot ${cls}${key === today ? ' today' : ''}">${esc(mark)}</span><small>${label}</small></div>`;
    }).join('');
  }
  function entrySummary(e) {
    const p = e.payload;
    const bits = [p.category.name, p.location].filter(Boolean).join(' · ');
    return `<button type="button" class="diary-entry" data-diary-open="${esc(p.id)}">
      <span class="diary-entry-top"><b>${esc(p.date.split('-').reverse().join('/'))}</b><em>${esc(statusLabel(e))}</em></span>
      <span class="diary-entry-title">${esc(p.content)}</span>
      <span class="diary-entry-sub">${esc([p.project.code, bits].filter(Boolean).join(' · '))}${p.media.length ? ' · ' + p.media.length + ' ảnh/video' : ''}</span>
    </button>`;
  }
  function dateTimeFieldHtml(type, id, value) {
    const display = type === 'date' ? formatDateDisplay(value) : formatTimeDisplay(value);
    return `<span class="diary-datetime"><span class="diary-datetime-value" data-datetime-value="${id}">${esc(display)}</span><span class="diary-datetime-icon" aria-hidden="true">${type === 'date' ? '▦' : '◷'}</span><input type="${type}" id="${id}" value="${esc(value)}" aria-label="${type === 'date' ? 'Chọn ngày' : 'Chọn giờ'}"></span>`;
  }
  function syncDateTimeDisplays(root) {
    (root || document).querySelectorAll('.diary-datetime input').forEach(input => {
      const out = document.querySelector('[data-datetime-value="' + input.id + '"]');
      if (out) out.textContent = input.type === 'date'
        ? formatDateDisplay(input.value) : formatTimeDisplay(input.value);
    });
  }
  function renderHome() {
    const root = el('diary-root');
    if (!root) return;
    const streak = diaryStreak(entries.map(e => e.payload.date), restDays, todayKey());
    const done = doneToday();
    const rest = restToday();
    const recent = entries.slice().sort((a, b) =>
      String(b.payload.date).localeCompare(String(a.payload.date)) ||
      String(b.payload.updatedAt).localeCompare(String(a.payload.updatedAt))).slice(0, 14);
    root.innerHTML = `
      <div class="diary-head"><div><p class="diary-kicker">Hiện trường PRO</p><h2>Nhật ký hôm nay</h2>
      <p class="diary-sub">${esc(['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'][new Date().getDay()] + ', ' + formatDateDisplay(todayKey()))}</p></div>
      <button type="button" class="diary-refresh" id="diary-refresh">Làm mới</button></div>
      <section class="diary-hero">
        <div class="diary-streak"><strong>${streak} ngày</strong><span>chuỗi ghi liên tục</span></div>
        <p>${done ? 'Hôm nay anh đã ghi rồi. Máy tính sẽ nhận qua Drive.' :
          rest ? 'Hôm nay anh đánh dấu nghỉ, app không nhắc nữa.' :
          'Hôm nay chưa ghi. Ghi nhanh khoảng một phút là giữ được chuỗi.'}</p>
        <div class="diary-week">${weekHtml()}</div>
      </section>
      <section class="diary-card diary-reminder">
        <div class="diary-row"><div><b>Nhắc ghi nhật ký</b><p class="diary-sub">Đã ghi hoặc hôm nay nghỉ thì không nhắc.</p></div>
        <label class="diary-switch"><input type="checkbox" id="diary-remind-on"${settings.enabled ? ' checked' : ''}><span></span></label></div>
        <div class="diary-time-grid">
          <label>Nhắc lần đầu${dateTimeFieldHtml('time', 'diary-first-time', settings.firstTime)}</label>
          <label>Chưa ghi nhắc lại${dateTimeFieldHtml('time', 'diary-second-time', settings.secondTime)}</label>
        </div>
        <p class="diary-note" id="diary-push-note"></p>
      </section>
      <button type="button" class="diary-save-main" id="diary-write-now">${done ? 'Ghi thêm / sửa nhật ký hôm nay' : 'Ghi nhật ký ngay'}</button>
      <div class="diary-actions">
        <button type="button" id="diary-rest">${rest ? 'Bỏ đánh dấu nghỉ' : 'Hôm nay nghỉ'}</button>
        <button type="button" id="diary-snooze">Nhắc sau 1 giờ</button>
      </div>
      <div class="diary-section-head"><h3>Bản ghi gần đây</h3><span>${entries.length} bản</span></div>
      <div class="diary-list">${recent.length ? recent.map(entrySummary).join('') :
        '<p class="diary-empty">Chưa có bản ghi nào. Bấm Ghi nhật ký ngay để bắt đầu.</p>'}</div>`;
    bindHome();
    updatePushNote();
    renderBadge();
  }
  function updatePushNote() {
    const note = el('diary-push-note');
    if (!note) return;
    const hasNotification = typeof Notification !== 'undefined';
    note.textContent = hasNotification && Notification.permission === 'granted'
      ? 'Nhắc trong app đang bật. Nhắc khi app đóng hẳn cần kiểm chứng riêng trên iPhone.'
      : 'Nhắc chạy khi app đang mở hoặc quay lại app. Nhắc khi app đóng hẳn chưa khẳng định được trên bản hiện tại.';
  }
  function bindHome() {
    el('diary-write-now').addEventListener('click', () => {
      if (!draft || draft.date !== todayKey()) {
        const todayEntry = entries.find(e => e.payload.date === todayKey());
        draft = newDraft(todayEntry || null);
        if (!todayEntry) draft.date = todayKey();
        saveJson(DRAFT_KEY, draft);
      }
      view = 'form';
      renderForm();
    });
    el('diary-rest').addEventListener('click', () => {
      const key = todayKey();
      restDays = restDays.includes(key) ? restDays.filter(x => x !== key) : restDays.concat(key);
      saveJson(REST_KEY, restDays.slice(-400));
      renderHome();
      toast(restDays.includes(key) ? 'Đã đánh dấu hôm nay nghỉ.' : 'Đã bỏ đánh dấu nghỉ.');
    });
    el('diary-snooze').addEventListener('click', () => {
      settings.snoozeUntil = Date.now() + 60 * 60 * 1000;
      saveSettings();
      toast('Em sẽ nhắc lại sau 1 giờ nếu anh chưa ghi.');
      renderHome();
    });
    el('diary-refresh').addEventListener('click', async () => {
      await reconcileStatuses(true);
      renderHome();
    });
    el('diary-remind-on').addEventListener('change', async (e) => {
      settings.enabled = e.target.checked;
      saveSettings();
      if (settings.enabled && typeof Notification !== 'undefined' &&
        Notification.permission === 'default') {
        try { await Notification.requestPermission(); } catch (_) {}
      }
      updatePushNote();
      checkReminder(true);
    });
    ['diary-first-time', 'diary-second-time'].forEach(id => {
      el(id).addEventListener('change', (e) => {
        if (id === 'diary-first-time') settings.firstTime = e.target.value || '17:30';
        else settings.secondTime = e.target.value || '20:00';
        settings = normalizeSettings(settings);
        syncDateTimeDisplays(document);
        saveSettings();
        checkReminder(true);
      });
    });
    document.querySelectorAll('[data-diary-open]').forEach(btn => {
      btn.addEventListener('click', () => {
        const entry = entries.find(e => e.payload.id === btn.dataset.diaryOpen);
        if (!entry) return;
        draft = newDraft(entry);
        saveJson(DRAFT_KEY, draft);
        view = 'form';
        renderForm();
      });
    });
  }

  function quantityRowsHtml() {
    return ensureDraft().quantities.map((q, i) => `
      <div class="diary-qrow" data-qrow="${i}">
        <input data-q="label" value="${esc(q.label || '')}" placeholder="Vd: Đắp đất">
        <input data-q="amount" inputmode="decimal" value="${esc(q.amount == null ? '' : q.amount)}" placeholder="420">
        <input data-q="unit" value="${esc(q.unit || '')}" placeholder="m³">
        <input data-q="note" value="${esc(q.note || '')}" placeholder="Dài, lớp dày…">
        <button type="button" data-q-del="${i}" aria-label="Xoá dòng khối lượng">×</button>
      </div>`).join('');
  }
  function extrasHtml() {
    const d = ensureDraft();
    return EXTRA_FIELDS.map(([key, label, placeholder]) => {
      const open = d.openExtras.includes(key) || Boolean(d.extras && d.extras[key]);
      return `<div class="diary-extra${open ? ' open' : ''}" data-extra-wrap="${key}">
        <button type="button" class="diary-chip${open ? ' on' : ''}" data-extra-toggle="${key}">${esc(label)}</button>
        <textarea data-extra="${key}" rows="2" placeholder="${esc(placeholder)}"${open ? '' : ' hidden'}>${esc((d.extras && d.extras[key]) || '')}</textarea>
      </div>`;
    }).join('');
  }
  function mediaHtml() {
    const d = ensureDraft();
    if (!d.media.length) return '<p class="diary-empty">Chưa gắn ảnh/video.</p>';
    return d.media.map((m, i) => `
      <div class="diary-media-item">
        <span>${m.isVideo ? 'Video' : 'Ảnh'} · ${esc(m.name)}${m.size ? ' · ' + esc(formatMB(m.size)) : ''}</span>
        <button type="button" data-media-del="${i}" aria-label="Bỏ ảnh/video">×</button>
      </div>`).join('');
  }
  function renderForm() {
    const root = el('diary-root');
    if (!root) return;
    const d = ensureDraft();
    root.innerHTML = `
      <div class="diary-head">
        <button type="button" class="diary-back" id="diary-back" aria-label="Quay lại">‹</button>
        <div class="diary-form-title"><h2>Nhật ký ${esc(d.date.split('-').reverse().join('/'))}</h2>
        <p class="diary-sub">Ghi nhanh tại hiện trường</p></div>
        <span class="diary-draft-state" id="diary-draft-state">Đã lưu nháp</span>
      </div>
      <section class="diary-card diary-project-card">
        <div class="diary-grid-3">
          <label>Ngày${dateTimeFieldHtml('date', 'diary-date', d.date)}</label>
          <label>Ca<select id="diary-shift"><option value="day"${d.shift === 'day' ? ' selected' : ''}>Ca ngày</option><option value="night"${d.shift === 'night' ? ' selected' : ''}>Ca đêm</option></select></label>
          <label>Giờ${dateTimeFieldHtml('time', 'diary-start', d.startTime)}</label>
        </div>
        <div class="diary-grid-2">
          <label>Dự án<select id="diary-project">${projectOptions(d.project.code)}</select></label>
          <label>Hạng mục<select id="diary-category">${categoryOptions(d.project.code, d.category.id, d.category.name)}</select></label>
        </div>
        <div class="diary-grid-2">
          <label>Lý trình / vị trí<input id="diary-location" value="${esc(d.location)}" placeholder="Km2+300–Km2+650"></label>
          <label>Giờ kết thúc${dateTimeFieldHtml('time', 'diary-end', d.endTime)}</label>
        </div>
      </section>
      <label class="diary-label" for="diary-content">Nội dung thi công hôm nay</label>
      <section class="diary-card">
        <textarea id="diary-content" rows="4" placeholder="Vd: Đắp nền đường lớp cuối, san gạt, tưới ẩm và lu lèn K98…">${esc(d.content)}</textarea>
        <div class="diary-tools">
          <button type="button" id="diary-voice">Nói để ghi</button>
          <button type="button" id="diary-template-btn">Mẫu câu đường</button>
          <button type="button" id="diary-copy-yesterday">Sao chép hôm qua</button>
        </div>
        <div class="diary-templates" id="diary-templates" hidden>
          ${ROAD_TEMPLATES.map(([label], i) => `<button type="button" data-template="${i}">${esc(label)}</button>`).join('')}
        </div>
      </section>
      <p class="diary-label">Thông tin chính trong ngày</p>
      <section class="diary-card">
        <div class="diary-qhead"><span>Khối lượng</span><button type="button" id="diary-q-add">Thêm dòng</button></div>
        <div id="diary-quantities">${quantityRowsHtml()}</div>
        <div class="diary-grid-2">
          <label>Nhân lực (người)<input id="diary-manpower-total" inputmode="numeric" value="${esc(d.manpower.total == null ? '' : d.manpower.total)}" placeholder="12"></label>
          <label>Chi tiết nhân lực<input id="diary-manpower-detail" value="${esc(d.manpower.detail || '')}" placeholder="2 kỹ sư, 10 công nhân"></label>
        </div>
        <label>Thiết bị<input id="diary-equipment" value="${esc(d.equipmentText || '')}" placeholder="Lu rung, máy san, xe tưới nước, 6 ô tô ben"></label>
        <div class="diary-grid-3">
          <label>Thời tiết<input id="diary-weather" value="${esc(d.weather.summary || '')}" placeholder="Nắng"></label>
          <label>Nhiệt độ °C<input id="diary-temp" inputmode="decimal" value="${esc(d.weather.temperatureC == null ? '' : d.weather.temperatureC)}" placeholder="29"></label>
          <label>Điều kiện<input id="diary-weather-note" value="${esc(d.weather.note || '')}" placeholder="Đất khô"></label>
        </div>
        <label>Vướng mắc / chỉ đạo<textarea id="diary-issue" rows="2" placeholder="Vd: Km2+520 đất còn ẩm, lu bổ sung và kiểm tra lại độ chặt…">${esc(d.issue)}</textarea></label>
      </section>
      <p class="diary-label">Thêm khi có</p>
      <section class="diary-card diary-extras">${extrasHtml()}</section>
      <p class="diary-label">Ảnh / video hiện trường</p>
      <section class="diary-card">
        <div id="diary-media-list">${mediaHtml()}</div>
        <label class="diary-media-add" for="diary-media-input">Thêm ảnh / video</label>
        <input id="diary-media-input" type="file" accept="image/*,video/*,.heic,.heif,.mov,.mp4" multiple hidden>
      </section>
      <div class="diary-savebar">
        <button type="button" class="diary-save-main" id="diary-save">Lưu nhật ký</button>
        <p>Trường trống không bắt buộc · offline vẫn lưu, có mạng tự gửi Drive</p>
      </div>`;
    bindForm();
    renderBadge();
  }
  function readFormIntoDraft() {
    const d = ensureDraft();
    const projSel = el('diary-project');
    const catSel = el('diary-category');
    const proj = ((typeof state !== 'undefined' && state.projects) || [])
      .find(p => projSel && p.code === projSel.value);
    if (proj) d.project = { code: proj.code, name: proj.name };
    else if (projSel && projSel.value) d.project.code = projSel.value;
    if (catSel) {
      d.category = {
        id: catSel.value || '',
        name: catSel.selectedOptions && catSel.selectedOptions[0]
          ? catSel.selectedOptions[0].textContent.trim() : d.category.name
      };
      if (/^Chưa có hạng mục/.test(d.category.name)) d.category.name = '';
    }
    d.date = el('diary-date').value || todayKey();
    d.shift = el('diary-shift').value;
    d.startTime = el('diary-start').value || '07:30';
    d.endTime = el('diary-end').value || '17:00';
    d.location = el('diary-location').value;
    d.content = el('diary-content').value;
    d.quantities = Array.from(document.querySelectorAll('[data-qrow]')).map(row => ({
      label: row.querySelector('[data-q="label"]').value,
      amount: row.querySelector('[data-q="amount"]').value,
      unit: row.querySelector('[data-q="unit"]').value,
      note: row.querySelector('[data-q="note"]').value
    }));
    d.manpower = {
      total: el('diary-manpower-total').value,
      detail: el('diary-manpower-detail').value
    };
    d.equipmentText = el('diary-equipment').value;
    d.weather = {
      summary: el('diary-weather').value,
      temperatureC: el('diary-temp').value,
      note: el('diary-weather-note').value
    };
    d.issue = el('diary-issue').value;
    d.extras = {};
    document.querySelectorAll('[data-extra]').forEach(input => {
      d.extras[input.dataset.extra] = input.value;
    });
    return d;
  }
  function bindForm() {
    const root = el('diary-root');
    el('diary-back').addEventListener('click', () => {
      readFormIntoDraft();
      saveJson(DRAFT_KEY, draft);
      view = 'home';
      renderHome();
    });
    if (!root.dataset.diaryInputBound) {
      root.dataset.diaryInputBound = '1';
      root.addEventListener('input', (e) => {
        if (view === 'form' && e.target.closest('#diary-root')) {
          syncDateTimeDisplays(root);
          readFormIntoDraft();
          persistDraftSoon();
        }
      });
    }
    el('diary-project').addEventListener('change', () => {
      readFormIntoDraft();
      const cats = typeof categoriesOf === 'function' ? categoriesOf(draft.project.code) : [];
      draft.category = cats[0] ? { id: cats[0].id, name: cats[0].name } : { id: '', name: '' };
      saveJson(DRAFT_KEY, draft);
      renderForm();
    });
    el('diary-template-btn').addEventListener('click', () => {
      const box = el('diary-templates');
      box.hidden = !box.hidden;
    });
    document.querySelectorAll('[data-template]').forEach(btn => {
      btn.addEventListener('click', () => {
        readFormIntoDraft();
        const tpl = ROAD_TEMPLATES[Number(btn.dataset.template)];
        draft.content = draft.content ? draft.content.replace(/\s*$/, ' ') + tpl[1] : tpl[1];
        saveJson(DRAFT_KEY, draft);
        renderForm();
        el('diary-content').focus();
      });
    });
    el('diary-copy-yesterday').addEventListener('click', () => {
      const prev = entries.filter(e => e.payload.date < todayKey())
        .sort((a, b) => String(b.payload.date).localeCompare(String(a.payload.date)))[0];
      if (!prev) { toast('Chưa có nhật ký hôm trước để sao chép.'); return; }
      const keepId = draft.id;
      const copied = newDraft(prev);
      copied.id = keepId;
      copied.editingId = '';
      copied.date = todayKey();
      copied.media = [];
      copied.createdAt = new Date().toISOString();
      draft = copied;
      saveJson(DRAFT_KEY, draft);
      renderForm();
      toast('Đã sao chép nội dung hôm trước, anh sửa phần thay đổi nhé.');
    });
    el('diary-voice').addEventListener('click', startVoice);
    el('diary-q-add').addEventListener('click', () => {
      readFormIntoDraft();
      draft.quantities.push({ label: '', amount: '', unit: '', note: '' });
      saveJson(DRAFT_KEY, draft);
      renderForm();
    });
    document.querySelectorAll('[data-q-del]').forEach(btn => {
      btn.addEventListener('click', () => {
        readFormIntoDraft();
        draft.quantities.splice(Number(btn.dataset.qDel), 1);
        if (!draft.quantities.length) draft.quantities.push({ label: '', amount: '', unit: '', note: '' });
        saveJson(DRAFT_KEY, draft);
        renderForm();
      });
    });
    document.querySelectorAll('[data-extra-toggle]').forEach(btn => {
      btn.addEventListener('click', () => {
        readFormIntoDraft();
        const key = btn.dataset.extraToggle;
        draft.openExtras = draft.openExtras.includes(key)
          ? draft.openExtras.filter(x => x !== key) : draft.openExtras.concat(key);
        saveJson(DRAFT_KEY, draft);
        renderForm();
        const input = document.querySelector(`[data-extra="${key}"]`);
        if (input && !input.hidden) input.focus();
      });
    });
    el('diary-media-input').addEventListener('change', async (e) => {
      readFormIntoDraft();
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      for (const file of files) await addDraftMedia(file);
      saveJson(DRAFT_KEY, draft);
      renderForm();
    });
    document.querySelectorAll('[data-media-del]').forEach(btn => {
      btn.addEventListener('click', async () => {
        readFormIntoDraft();
        const [removed] = draft.media.splice(Number(btn.dataset.mediaDel), 1);
        if (removed && !removed.existing && typeof idbDelete === 'function') {
          await idbDelete('queueData', removed.id).catch(() => {});
        }
        saveJson(DRAFT_KEY, draft);
        renderForm();
      });
    });
    el('diary-save').addEventListener('click', saveDiary);
  }
  function startVoice() {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      toast('Máy này chưa cho ghi bằng giọng nói trong app. Anh chạm ô nội dung rồi dùng micro trên bàn phím nhé.', 8000);
      el('diary-content').focus();
      return;
    }
    const rec = new Recognition();
    rec.lang = 'vi-VN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    toast('Anh nói nội dung thi công nhé…', 5000);
    rec.onresult = (event) => {
      const text = event.results && event.results[0] && event.results[0][0]
        ? event.results[0][0].transcript : '';
      if (!text) return;
      readFormIntoDraft();
      draft.content = draft.content ? draft.content.replace(/\s*$/, ' ') + text : text;
      saveJson(DRAFT_KEY, draft);
      renderForm();
    };
    rec.onerror = () => toast('Chưa nghe rõ. Anh thử lại hoặc gõ tay nhé.', 6000);
    try { rec.start(); } catch (_) { toast('Chưa mở được micro. Anh kiểm tra quyền micro nhé.', 6000); }
  }
  async function addDraftMedia(file) {
    let blob = file;
    let name = file.name || ('hien-truong-' + Date.now() + '.jpg');
    let mime = file.type || 'application/octet-stream';
    const isHeic = /heic|heif/i.test(mime) || /\.(heic|heif)$/i.test(name);
    if (isHeic && typeof heicToJpegBytes === 'function') {
      try {
        const bytes = await heicToJpegBytes(file);
        blob = new Blob([bytes], { type: 'image/jpeg' });
        name = name.replace(/\.(heic|heif)$/i, '.jpg');
        mime = 'image/jpeg';
      } catch (_) { /* giữ file gốc, không làm mất ảnh */ }
    }
    const id = uid();
    const data = await blob.arrayBuffer();
    await idbPut('queueData', { id, data });
    draft.media.push({
      id, name, mime, size: blob.size,
      isVideo: /^video\//.test(mime) || /\.(mov|mp4|m4v)$/i.test(name),
      existing: false, driveFileId: ''
    });
  }
  async function queueDiaryMedia(payload, draftMedia) {
    for (const media of draftMedia) {
      if (media.existing) continue;
      const data = await queueDataGet(media.id);
      if (!data) throw new Error('Ảnh/video đính kèm đã hỏng dữ liệu trong máy: ' + media.name);
      const blob = new Blob([data], { type: media.mime || 'application/octet-stream' });
      await queuePut({
        id: media.id, kind: 'photo', name: media.name, mime: media.mime,
        batchId: payload.id, isVideo: Boolean(media.isVideo), size: blob.size,
        blob, status: 'waiting', error: '', createdAt: Date.now(),
        meta: {
          photoId: media.id, diaryId: payload.id,
          projectCode: payload.project.code, projectName: payload.project.name,
          categoryId: payload.category.id, categoryName: payload.category.name,
          batchId: payload.id, date: payload.date,
          takenAt: new Date().toISOString(),
          note: 'Nhật ký thi công ' + payload.date + (payload.location ? ' · ' + payload.location : ''),
          source: 'phone-diary',
          hash: blob.size <= 64 * 1024 * 1024 && typeof sha256Hex === 'function'
            ? await sha256Hex(blob) : '',
          originalName: media.name
        }
      });
    }
  }
  async function saveDiary() {
    readFormIntoDraft();
    const existing = entries.find(e => e.payload.id === draft.id);
    const alreadyUploaded = existing &&
      (existing.localStatus === 'drive' || existing.localStatus === 'received' ||
        Number(existing.uploadedRevision || 0) >= Number(existing.payload.revision || 1));
    const revision = existing
      ? Number(existing.payload.revision || 1) + (alreadyUploaded ? 1 : 0)
      : 1;
    const payload = normalizeDiaryPayload({
      id: draft.id, revision, date: draft.date, shift: draft.shift,
      startTime: draft.startTime, endTime: draft.endTime,
      project: draft.project, category: draft.category, location: draft.location,
      content: draft.content, quantities: draft.quantities,
      manpower: draft.manpower,
      equipment: String(draft.equipmentText || '').split(',').map(x => x.trim()).filter(Boolean),
      weather: draft.weather, issue: draft.issue, extras: draft.extras,
      media: draft.media, createdAt: draft.createdAt
    }, new Date().toISOString());
    const errors = validateDiary(payload);
    if (errors.length) { toast(errors[0], 7000); return; }
    const queuedNow = typeof queueAllMerged === 'function'
      ? await queueAllMerged().catch(() => []) : [];
    if (queuedNow.some(x => x.id === payload.id && x.status === 'sending')) {
      toast('Bản ghi này đang gửi lên Drive. Anh đợi gửi xong rồi sửa tiếp nhé.', 7000);
      return;
    }
    const saveBtn = el('diary-save');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Đang lưu…';
    try {
      await queueDiaryMedia(payload, draft.media);
      await queuePut({
        id: payload.id, kind: 'record', recordType: 'diary',
        fileName: 'bf-diary-' + payload.id + '.json',
        record: payload, status: 'waiting', error: '', createdAt: Date.now()
      });
      const entry = {
        payload,
        localStatus: 'queued',
        uploadedRevision: existing ? Number(existing.uploadedRevision || 0) : 0,
        receivedRevision: existing ? Number(existing.receivedRevision || 0) : 0,
        driveFileId: existing ? existing.driveFileId || '' : '',
        updatedAt: Date.now()
      };
      entries = [entry].concat(entries.filter(e => e.payload.id !== payload.id));
      saveEntries();
      clearDraft();
      view = 'home';
      renderHome();
      toast(navigator.onLine
        ? 'Đã lưu nhật ký. Đang đồng bộ lên Drive…'
        : 'Đã lưu nhật ký trong máy. Có mạng app tự gửi Drive.', 6000);
      if (typeof processQueue === 'function') processQueue(false);
      if (typeof renderQueue === 'function') renderQueue();
    } catch (err) {
      toast('Chưa lưu được nhật ký: ' + ((err && err.message) || err), 9000);
      saveBtn.disabled = false;
      saveBtn.textContent = 'Lưu nhật ký';
    }
  }
  async function reconcileStatuses(checkDrive) {
    const queued = typeof queueAllMerged === 'function'
      ? await queueAllMerged().catch(() => []) : [];
    const queuedIds = new Set(queued.map(x => x.id));
    let changed = false;
    for (const entry of entries) {
      if (queuedIds.has(entry.payload.id)) {
        if (entry.localStatus !== 'queued') { entry.localStatus = 'queued'; changed = true; }
      } else if (entry.localStatus === 'queued' && entry.uploadedRevision >= entry.payload.revision) {
        entry.localStatus = entry.receivedRevision >= entry.payload.revision ? 'received' : 'drive';
        changed = true;
      }
    }
    if (changed) saveEntries();
    if (!checkDrive || !navigator.onLine || typeof driveFindByAppProp !== 'function' ||
      typeof isLoggedIn !== 'function' || !isLoggedIn()) return;
    try {
      await ensureFolders();
      for (const entry of entries.slice(0, 30)) {
        if (queuedIds.has(entry.payload.id)) continue;
        const files = await driveFindByAppProp('bfDiaryId', entry.payload.id, state.inboxId);
        const file = files.find(f => f.appProperties && f.appProperties.bfType === 'diary');
        if (!file) continue;
        entry.driveFileId = file.id;
        entry.uploadedRevision = Math.max(entry.uploadedRevision || 0,
          Number(file.appProperties.bfRevision || entry.payload.revision));
        let receivedRevision = Number(file.appProperties.bfBuildflowRevision || 0);
        if (file.appProperties.bfBuildflowReceivedAt && !receivedRevision) {
          receivedRevision = entry.payload.revision;
        }
        if (!receivedRevision && typeof driveDownloadJson === 'function') {
          const json = await driveDownloadJson(file.id).catch(() => null);
          if (json && json.buildflow) {
            receivedRevision = Number(json.buildflow.receivedRevision || 0);
            if (json.buildflow.receivedAt && !receivedRevision) {
              receivedRevision = Number(json.revision || entry.payload.revision);
            }
          }
        }
        entry.receivedRevision = Math.max(entry.receivedRevision || 0, receivedRevision);
        entry.localStatus = entry.receivedRevision >= entry.payload.revision
          ? 'received' : 'drive';
      }
      saveEntries();
    } catch (_) { /* trạng thái local vẫn đúng phần chờ gửi */ }
  }
  function renderBadge() {
    const badge = el('diary-badge');
    if (!badge) return;
    const decision = reminderDecision({
      settings, doneToday: doneToday(), restToday: restToday(), now: new Date(),
      notified: { date: '', slot: '' }
    });
    badge.hidden = !decision.due;
    badge.textContent = '!';
  }
  function checkReminder(forceRender) {
    const notified = loadJson(NOTIFIED_KEY, {});
    const decision = reminderDecision({
      settings, doneToday: doneToday(), restToday: restToday(),
      now: new Date(), notified
    });
    renderBadge();
    if (!decision.due) {
      if (forceRender && view === 'home' && el('diary-root')) renderHome();
      return;
    }
    saveJson(NOTIFIED_KEY, { date: todayKey(), slot: decision.slot });
    toast('Anh ghi nhật ký thi công hôm nay nhé.', 12000, {
      label: 'Ghi ngay',
      fn: () => {
        if (typeof setTab === 'function') setTab('diary');
        const btn = el('diary-write-now');
        if (btn) btn.click();
      }
    });
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        new Notification('Nhật ký thi công', {
          body: 'Anh ghi nhật ký hôm nay nhé.',
          tag: 'bf-diary-' + todayKey() + '-' + decision.slot
        });
      } catch (_) {}
    }
  }
  function onShow() {
    if (view === 'form') renderForm();
    else renderHome();
    reconcileStatuses(false).then(() => {
      if (view === 'home') renderHome();
    });
  }
  function initDiary() {
    if (!el('tab-diary') || !el('diary-root')) return;
    renderHome();
    checkReminder(false);
    clearInterval(reminderTimer);
    reminderTimer = setInterval(() => checkReminder(false), 30000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        checkReminder(false);
        reconcileStatuses(false).then(() => { if (view === 'home') renderHome(); });
      }
    });
    window.addEventListener('bf-queue-sent', (event) => {
      const detail = event.detail || {};
      const entry = entries.find(e => e.payload.id === detail.id ||
        e.payload.id === detail.diaryId);
      if (detail.kind === 'record' && detail.recordType === 'diary' && entry) {
        entry.uploadedRevision = Math.max(entry.uploadedRevision || 0, entry.payload.revision);
        entry.localStatus = entry.receivedRevision >= entry.payload.revision
          ? 'received' : 'drive';
        entry.driveFileId = detail.driveFileId || entry.driveFileId || '';
        saveEntries();
      }
      if (view === 'home') renderHome();
      renderBadge();
    });
    window.addEventListener('online', () => reconcileStatuses(true).then(() => {
      if (view === 'home') renderHome();
    }));
  }
  window.BFDiary = { onShow, checkReminder, reconcileStatuses, pure };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initDiary);
  } else initDiary();
})();
