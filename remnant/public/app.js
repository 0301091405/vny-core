/* VNY // REMNANT dashboard client — vanilla JS, strict CSP compatible (no inline handlers) */
'use strict';

let _csrf = '';
let DATA = { users: [], keys: [], bans: [], sessions: [], admin_sessions: [], admins: [], log: [], stats: {}, system: {}, me: {} };
let currentPage = 'overview';
let selectedUid = null;
let selectedKeys = new Set();
let editingKey = null;
let _lastHash = '';
let _dumps = [];
let _searchTimer = null;

const $ = (id) => document.getElementById(id);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
function esc(v) {
  return String(v === undefined || v === null ? '' : v).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

// ---------------------------------------------------------------- formatting
function fmtDuration(s) {
  s = num(s);
  if (s < 1) return '-';
  if (s < 60) return Math.floor(s) + 's';
  if (s < 3600) return Math.floor(s / 60) + 'm';
  if (s < 86400) return Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm';
  return Math.floor(s / 86400) + 'd ' + Math.floor((s % 86400) / 3600) + 'h';
}
function fmtDurationLong(s) {
  s = num(s);
  if (s < 1) return '0s';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  let r = '';
  if (d) r += d + 'd ';
  if (h) r += h + 'h ';
  r += m + 'm';
  return r.trim();
}
function ago(iso) {
  if (!iso) return '-';
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '-';
  const d = (Date.now() - t) / 1000;
  if (d < 0) return 'just now';
  if (d < 60) return Math.floor(d) + 's ago';
  if (d < 3600) return Math.floor(d / 60) + 'm ago';
  if (d < 86400) return Math.floor(d / 3600) + 'h ago';
  return Math.floor(d / 86400) + 'd ago';
}
function fmtTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '-';
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}
function shortKey(k) { return k ? String(k).slice(0, 12) + '...' : '-'; }
function until(iso) {
  if (!iso) return '-';
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '-';
  let d = Math.floor((t - Date.now()) / 1000);
  if (d <= 0) return 'expired';
  const days = Math.floor(d / 86400); d %= 86400;
  const h = Math.floor(d / 3600); d %= 3600;
  const m = Math.floor(d / 60);
  if (days) return days + 'd ' + h + 'h';
  if (h) return h + 'h ' + m + 'm';
  return m + 'm';
}

function statusDot(u) {
  if (u.banned) return '<span class="dot-s ban"></span><span class="tag banned">BANNED</span>';
  if (u.online) return '<span class="dot-s on"></span><span class="tag online">ONLINE</span>';
  return '<span class="dot-s off"></span><span class="tag offline">OFFLINE</span>';
}
function deviceTag(d) {
  if (d === 'mobile') return '<span class="tag mobile">MOBILE</span>';
  if (d === 'pc') return '<span class="tag pc">PC</span>';
  return '<span class="tag offline">?</span>';
}
function copyBtn(value, label = 'copy') {
  return `<button type="button" class="copy-btn" data-action="copy" data-copy="${esc(value)}">${esc(label)}</button>`;
}

// ---------------------------------------------------------------- toast / modal
let _toastTimer = null;
function toast(msg, bad = false) {
  const el = $('toast');
  if (!el) return;
  el.textContent = String(msg);
  el.classList.toggle('bad', Boolean(bad));
  el.classList.add('show');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => { el.classList.remove('show'); }, 2200);
}
function openModal(id) { $(id).classList.add('show'); }
function closeModal(id) { $(id).classList.remove('show'); }
function closeAllModals() {
  document.querySelectorAll('.modal-bg.show').forEach((el) => el.classList.remove('show'));
}

// ---------------------------------------------------------------- api
async function api(method, path, body) {
  const opts = { method, headers: {}, credentials: 'same-origin' };
  if (method !== 'GET') {
    opts.headers['X-CSRF-Token'] = _csrf;
    opts.headers['Content-Type'] = 'application/json';
    if (body !== undefined) opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  if (res.status === 401 || res.status === 404) {
    if (path.startsWith('/api/admin')) { location.href = '/auth/login'; }
    throw new Error('session expired');
  }
  let data = null;
  try { data = await res.json(); } catch { /* non-json */ }
  if (!res.ok) throw new Error((data && (data.error || data.message)) || ('HTTP ' + res.status));
  return data;
}

// ---------------------------------------------------------------- auth init
async function initAuth() {
  try {
    const r = await api('GET', '/api/admin/data');
    if (r && Array.isArray(r.users)) {
      applyData(r);
      document.body.classList.remove('locked');
      return true;
    }
  } catch (e) { /* fallthrough */ }
  location.href = '/auth/login';
  return false;
}

function applyData(r) {
  DATA = r;
  _csrf = (r.me && r.me.csrf) || r._csrf || _csrf;
  renderAdminInfo();
}

function renderAdminInfo() {
  const me = DATA.me || {};
  const el = $('admin-info');
  let html = '';
  if (me.avatar && /^https:\/\/cdn\.discordapp\.com\//.test(me.avatar)) {
    html += `<img src="${esc(me.avatar)}" alt="">`;
  }
  html += `<span class="admin-name">${esc(me.discord_name || 'admin')}</span>`;
  el.innerHTML = html;
}

// ---------------------------------------------------------------- pages
function switchPage(page) {
  currentPage = page;
  document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('active', b.dataset.page === page));
  document.querySelectorAll('.page').forEach((p) => p.classList.toggle('active', p.id === 'page-' + page));
  if (page === 'dumps') loadDumps();
  renderPage();
}

function renderPage() {
  switch (currentPage) {
    case 'overview': renderOverview(); break;
    case 'users': renderUsers(); break;
    case 'keys': renderKeys(); break;
    case 'sessions': renderSessions(); break;
    case 'logs': renderLogs(); break;
    case 'dumps': renderDumps(); break;
    case 'system': renderSystem(); break;
  }
}

// ---------------------------------------------------------------- overview
function renderOverview() {
  const s = DATA.stats || {};
  $('s-players').textContent = num(s.total_players);
  $('s-online').textContent = num(s.online);
  $('s-loads').textContent = num(s.total_loads);
  $('s-playtime').textContent = fmtDuration(s.total_play_time);
  $('s-keys').textContent = num(s.total_keys);
  $('s-banned').textContent = num(s.banned);
  $('s-sessions').textContent = num(s.active_sessions);
  $('s-today').textContent = num(s.new_today);

  const online = (DATA.users || []).filter((u) => u.online);
  $('online-count').textContent = String(online.length);
  $('online-grid').innerHTML = online.length ? online.map((u) => `
      <div class="online-card" data-action="open-profile" data-uid="${esc(u.user_id)}">
        <div class="dot"></div>
        <div class="info">
          <div class="name">${esc(u.player || 'unknown')}</div>
          <div class="sub">
            <span class="device-tag ${esc(u.device || '')}">${esc(String(u.device || '?').toUpperCase())}</span>
            <span>${esc(fmtDuration(u.current_uptime))} session</span>
            <span>${esc(u.executor || '-')}</span>
          </div>
        </div>
      </div>`).join('') : '<div class="empty">no one online</div>';

  $('recent-log').innerHTML = (DATA.log || []).slice(0, 30).map(renderLogEntry).join('') || '<div class="empty">no activity</div>';
}

// ---------------------------------------------------------------- users
function renderUsers() {
  const q = ($('user-search').value || '').toLowerCase();
  const f = $('user-filter').value;
  let users = DATA.users || [];

  if (q) {
    users = users.filter((u) =>
      String(u.player || '').toLowerCase().includes(q) ||
      String(u.key || '').toLowerCase().includes(q) ||
      String(u.user_id || '').toLowerCase().includes(q) ||
      String(u.hwid || '').toLowerCase().includes(q));
  }
  if (f === 'online') users = users.filter((u) => u.online);
  else if (f === 'offline') users = users.filter((u) => !u.online && !u.banned);
  else if (f === 'banned') users = users.filter((u) => u.banned);
  else if (f === 'mobile') users = users.filter((u) => u.device === 'mobile');
  else if (f === 'pc') users = users.filter((u) => u.device === 'pc');

  users = users.slice().sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    if (a.banned !== b.banned) return a.banned ? -1 : 1;
    return num(b.total_play_time) - num(a.total_play_time);
  });

  $('user-count').textContent = users.length + ' / ' + (DATA.users || []).length;
  $('user-table').innerHTML = users.length ? users.map((u) => `
      <tr class="clickable${String(selectedUid) === String(u.user_id) ? ' selected' : ''}" data-action="open-profile" data-uid="${esc(u.user_id)}">
        <td>${statusDot(u)}</td>
        <td data-col="player">${esc(u.player || '-')}</td>
        <td>${deviceTag(u.device)}</td>
        <td data-col="playtime">${esc(fmtDuration(u.total_play_time))}</td>
        <td class="key-mono">${esc(shortKey(u.key))}</td>
        <td>${esc(u.executor || '-')}</td>
        <td>${num(u.loads)}</td>
        <td class="muted">${esc(ago(u.last_seen))}</td>
      </tr>`).join('') : '<tr><td colspan="8" class="empty">no users found</td></tr>';
}

// ---------------------------------------------------------------- keys
function keyStatusTag(k) {
  const tags = [];
  if (k.expired) tags.push('<span class="tag banned">EXPIRED</span>');
  else tags.push('<span class="tag online">ACTIVE</span>');
  if (k.shared) tags.push('<span class="tag shared">SHARED</span>');
  if (!k.hwid && !k.shared) tags.push('<span class="tag offline">UNBOUND</span>');
  if (num(k.active_sessions) > 0) tags.push(`<span class="tag warn">${num(k.active_sessions)} LIVE</span>`);
  return tags.join(' ');
}

function renderKeys() {
  const q = ($('key-search').value || '').toLowerCase();
  const f = $('key-filter').value;
  let keys = DATA.keys || [];
  if (q) {
    keys = keys.filter((k) =>
      String(k.key || '').toLowerCase().includes(q) ||
      String(k.note || '').toLowerCase().includes(q) ||
      String(k.player || '').toLowerCase().includes(q) ||
      String(k.hwid || '').toLowerCase().includes(q));
  }
  if (f === 'active') keys = keys.filter((k) => !k.expired);
  else if (f === 'expired') keys = keys.filter((k) => k.expired);
  else if (f === 'shared') keys = keys.filter((k) => k.shared);
  else if (f === 'unbound') keys = keys.filter((k) => !k.hwid && !k.shared);

  keys = keys.slice().sort((a, b) => {
    if (a.expired !== b.expired) return a.expired ? 1 : -1;
    return (new Date(b.created || 0).getTime()) - (new Date(a.created || 0).getTime());
  });

  $('key-count').textContent = keys.length + ' / ' + (DATA.keys || []).length + (selectedKeys.size ? ' · ' + selectedKeys.size + ' selected' : '');
  $('key-table').innerHTML = keys.length ? keys.map((k) => `
      <tr>
        <td><input type="checkbox" data-key-check="${esc(k.key)}" ${selectedKeys.has(k.key) ? 'checked' : ''}></td>
        <td><span class="k-str">${esc(k.key)}</span> ${copyBtn(k.key)}</td>
        <td>${esc(k.note || '')}</td>
        <td>${keyStatusTag(k)}</td>
        <td>${k.expires ? esc(fmtTime(k.expires)) + ' <span class="muted small">(' + (k.expired ? 'expired' : 'in ' + esc(until(k.expires))) + ')</span>' : '<span class="muted">lifetime</span>'}</td>
        <td class="key-mono" title="${esc(k.hwid || '')}">${esc(k.hwid ? String(k.hwid).slice(0, 14) + '...' : '-')}</td>
        <td>${esc(k.player || '-')}</td>
        <td>${num(k.loads)}</td>
        <td><div class="actions-cell">
          <button type="button" class="btn sm" data-action="edit-key" data-key="${esc(k.key)}">edit</button>
          <button type="button" class="btn sm" data-action="kick-key" data-key="${esc(k.key)}">kick</button>
          <button type="button" class="btn danger sm" data-action="delete-key" data-key="${esc(k.key)}">delete</button>
        </div></td>
      </tr>`).join('') : '<tr><td colspan="9" class="empty">no keys found</td></tr>';
}

function updateBulkButtons() {
  const n = selectedKeys.size;
  const txt = n ? ` (${n})` : '';
  $('bulk-delete-btn').textContent = 'delete selected' + txt;
  $('bulk-kick-btn').textContent = 'kick selected' + txt;
  $('bulk-extend-btn').textContent = '+30d selected' + txt;
}

// ---------------------------------------------------------------- sessions
function renderSessions() {
  const ps = DATA.sessions || [];
  $('ps-count').textContent = String(ps.length);
  $('ps-table').innerHTML = ps.length ? ps.map((s) => `
      <tr>
        <td>${s.online ? '<span class="dot-s on"></span><span class="tag online">ONLINE</span>' : '<span class="dot-s off"></span><span class="tag offline">IDLE</span>'}</td>
        <td>${esc(s.player || '-')} <span class="muted small">#${esc(s.user_id || '')}</span></td>
        <td class="key-mono">${esc(shortKey(s.key))}</td>
        <td>${deviceTag(s.device)}</td>
        <td>${esc(s.executor || '-')}</td>
        <td class="key-mono">${esc(s.place_id || '-')}</td>
        <td class="muted">${esc(fmtTime(s.started))}</td>
        <td class="muted">${esc(ago(s.last_hb))}</td>
        <td><button type="button" class="btn danger sm" data-action="kick-session" data-id="${esc(s.id)}">kick</button></td>
      </tr>`).join('') : '<tr><td colspan="9" class="empty">no active player sessions</td></tr>';

  const as = DATA.admin_sessions || [];
  $('as-count').textContent = String(as.length);
  $('as-table').innerHTML = as.length ? as.map((s) => `
      <tr>
        <td>${esc(s.discord_name || s.discord_id)} ${s.current ? '<span class="tag online">THIS DEVICE</span>' : ''}</td>
        <td class="key-mono">${esc(s.ip || '-')}</td>
        <td class="muted">${esc(fmtTime(new Date(s.created || 0).toISOString()))}</td>
        <td class="muted">${esc(ago(new Date(s.last_seen || s.created || 0).toISOString()))}</td>
        <td class="muted small" title="${esc(s.ua || '')}">${esc(String(s.ua || '-').slice(0, 40))}</td>
        <td><button type="button" class="btn danger sm" data-action="revoke-session" data-id="${esc(s.id)}" ${s.current ? 'disabled' : ''}>revoke</button></td>
      </tr>`).join('') : '<tr><td colspan="6" class="empty">no admin sessions</td></tr>';

  const bans = DATA.bans || [];
  $('ban-count').textContent = String(bans.length);
  $('ban-table').innerHTML = bans.length ? bans.map((b) => `
      <tr>
        <td class="key-mono">${esc(b.key || '-')}</td>
        <td class="key-mono">${esc(b.hwid || '-')}</td>
        <td>${esc(b.reason || '-')}</td>
        <td class="muted">${esc(fmtTime(b.at))}</td>
        <td><button type="button" class="btn success sm" data-action="unban" data-key="${esc(b.key || '')}" data-hwid="${esc(b.hwid || '')}">unban</button></td>
      </tr>`).join('') : '<tr><td colspan="5" class="empty">no bans</td></tr>';
}

// ---------------------------------------------------------------- logs
function metaStr(m) {
  if (!m || typeof m !== 'object') return '';
  return Object.keys(m).map((k) => esc(k) + '=' + esc(m[k])).join(' ');
}
function renderLogEntry(l) {
  if (!l) return '';
  const t = new Date(l.at);
  const time = Number.isFinite(t.getTime()) ? t.toLocaleTimeString() : '';
  const meta = l.meta ? ' <span class="meta">' + metaStr(l.meta) + '</span>' : '';
  return `<div class="entry"><span class="time">${esc(time)}</span><span class="act ${esc(l.action || '')}">${esc(l.action || '')}</span><span class="detail">${esc(l.detail || '')}${meta}</span></div>`;
}
function renderLogs() {
  const type = $('log-type').value;
  const q = ($('log-search').value || '').toLowerCase();
  let logs = DATA.log || [];
  if (type !== 'all') logs = logs.filter((l) => l.action === type);
  if (q) {
    logs = logs.filter((l) =>
      String(l.detail || '').toLowerCase().includes(q) ||
      String(l.action || '').toLowerCase().includes(q) ||
      metaStr(l.meta).toLowerCase().includes(q));
  }
  $('log-count').textContent = logs.length + ' entries';
  $('full-log').innerHTML = logs.length ? logs.slice(0, 600).map(renderLogEntry).join('') : '<div class="empty">no matching logs</div>';
}

// ---------------------------------------------------------------- profile
function closeProfile() {
  selectedUid = null;
  $('panel-overlay').classList.remove('open');
  $('profile-panel').classList.remove('open');
  if (currentPage === 'users') renderUsers();
}
function openProfile(uid) {
  const u = (DATA.users || []).find((x) => String(x.user_id) === String(uid));
  if (!u) { toast('user not found', true); return; }
  selectedUid = u.user_id;

  const userLogs = (DATA.log || []).filter((l) => {
    const m = l.meta || {};
    if (m.user_id && String(m.user_id) === String(u.user_id)) return true;
    if (m.hwid && u.hwid && m.hwid === u.hwid) return true;
    if (u.player && String(l.detail || '').includes(u.player)) return true;
    return false;
  });

  const numId = num(u.user_id);
  const profileLink = u.user_id
    ? `<a class="profile-link" href="https://www.roblox.com/users/${numId}/profile" target="_blank" rel="noopener noreferrer">view roblox profile &rarr;</a>` : '';

  $('profile-body').innerHTML = `
    <div class="profile-header">
      <div class="profile-avatar" id="profile-avatar"><span>${esc(String(u.player || '?').charAt(0).toUpperCase())}</span></div>
      <div>
        <div class="profile-name">${esc(u.player || 'unknown')}</div>
        <div class="profile-id">#${esc(u.user_id || '-')} ${deviceTag(u.device)}</div>
      </div>
    </div>
    <div class="profile-status">${statusDot(u)}</div>
    ${profileLink}
    <div class="play-time-bar">
      <div class="pt-row"><span class="pt-label">total play time</span><span class="pt-val">${esc(fmtDurationLong(u.total_play_time))}</span></div>
      ${u.online ? `<div class="pt-row"><span class="pt-label">current session</span><span class="pt-sub">${esc(fmtDuration(u.current_uptime))} (live)</span></div>` : ''}
      <div class="pt-row"><span class="pt-label">avg session</span><span class="pt-sub">${u.loads ? esc(fmtDuration(Math.floor(num(u.total_play_time) / num(u.loads, 1)))) : '-'}</span></div>
      <div class="pt-row"><span class="pt-label">active sessions</span><span class="pt-sub">${num(u.sessions)}</span></div>
    </div>
    <div class="field-grid">
      <div class="fk">user id</div><div class="fv">${esc(u.user_id || '-')} ${copyBtn(u.user_id || '')}</div>
      <div class="fk">hwid</div><div class="fv">${esc(u.hwid || 'not bound')} ${u.hwid ? copyBtn(u.hwid) : ''}</div>
      <div class="fk">key</div><div class="fv">${esc(u.key || '-')} ${u.key ? copyBtn(u.key) : ''}</div>
      <div class="fk">executor</div><div class="fv">${esc(u.executor || '-')}</div>
      <div class="fk">device</div><div class="fv">${deviceTag(u.device)}</div>
      <div class="fk">place id</div><div class="fv">${esc(u.place_id || '-')}</div>
      <div class="fk">first seen</div><div class="fv">${esc(fmtTime(u.first_seen))}</div>
      <div class="fk">last seen</div><div class="fv">${esc(fmtTime(u.last_seen))} (${esc(ago(u.last_seen))})</div>
      <div class="fk">loads</div><div class="fv">${num(u.loads)}</div>
    </div>
    <div class="section-title">actions</div>
    <div class="profile-actions">
      ${u.banned
        ? `<button type="button" class="btn success sm" data-action="unban" data-key="${esc(u.key || '')}" data-hwid="${esc(u.hwid || '')}">unban</button>`
        : `<button type="button" class="btn danger sm" data-action="ban" data-key="${esc(u.key || '')}" data-hwid="${esc(u.hwid || '')}">ban</button>`}
      <button type="button" class="btn sm" data-action="kick-user" data-uid="${esc(u.user_id || '')}">kick session</button>
      <button type="button" class="btn sm" data-action="reset-hwid" data-key="${esc(u.key || '')}">reset hwid</button>
    </div>
    <div class="section-title">activity <span class="count">${userLogs.length}</span></div>
    <div class="profile-log">
      ${userLogs.length ? userLogs.slice(0, 80).map((l) => {
        const t = new Date(l.at);
        return `<div class="entry"><span class="time">${esc(Number.isFinite(t.getTime()) ? t.toLocaleTimeString() : '')}</span><span class="act ${esc(l.action || '')}">${esc(l.action || '')}</span><span class="detail">${esc(l.detail || '')}</span></div>`;
      }).join('') : '<div class="empty">no activity</div>'}
    </div>`;

  $('panel-overlay').classList.add('open');
  $('profile-panel').classList.add('open');

  // load roblox avatar (DOM-created, CSP-safe)
  if (u.user_id) {
    const url = `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${numId}&size=150x150&format=Png&isCircular=true`;
    fetch(url).then((r) => r.json()).then((d) => {
      const imgUrl = d && d.data && d.data[0] && d.data[0].imageUrl;
      if (imgUrl && /^https:\/\/[\w.-]*rbxcdn\.com\//.test(imgUrl)) {
        const holder = $('profile-avatar');
        if (holder) {
          holder.textContent = '';
          const img = document.createElement('img');
          img.src = imgUrl;
          img.alt = '';
          holder.appendChild(img);
        }
      }
    }).catch(() => {});
  }
  if (currentPage === 'users') renderUsers();
}

// ---------------------------------------------------------------- dumps
async function loadDumps() {
  try {
    const dumps = await api('GET', '/api/admin/dumps');
    _dumps = Array.isArray(dumps) ? dumps : [];
    renderDumps();
  } catch (e) {
    $('dump-list').innerHTML = '<div class="empty">failed to load dumps</div>';
  }
}
function renderDumps() {
  const dumps = _dumps || [];
  $('dump-count').textContent = String(dumps.length);
  if (!dumps.length) { $('dump-list').innerHTML = '<div class="empty">no dumps yet</div>'; return; }
  $('dump-list').innerHTML = dumps.slice().reverse().map((d) => {
    if (!d || typeof d !== 'object') return '';
    const cas = Array.isArray(d.cas_actions) ? d.cas_actions : [];
    const gui = Array.isArray(d.gui_buttons) ? d.gui_buttons : [];
    const casHtml = cas.map((a) => `<tr>
        <td class="muted">${esc(a && a.action || '')}</td>
        <td>${esc(Array.isArray(a && a.inputs) ? a.inputs.join(', ') : '')}</td>
        <td>${a && a.has_button ? '<span class="muted">YES</span>' : '<span class="muted">NO</span>'}</td>
        <td class="small muted">${esc(a && a.button && a.button.path || '-')}</td></tr>`).join('');
    const guiHtml = gui.map((b) => `<tr>
        <td class="muted">${esc(b && b.name || '')}</td>
        <td>${esc(b && b.class || '')}</td>
        <td class="small muted">${esc(b && b.path || '')}</td>
        <td class="muted">${num(b && b.pos_x)},${num(b && b.pos_y)} (${num(b && b.size_x)}x${num(b && b.size_y)})</td></tr>`).join('');
    const screen = d.screen && typeof d.screen === 'object' ? num(d.screen.x) + 'x' + num(d.screen.y) : '-';
    return `<div class="dump-card">
      <div class="dump-head">
        <span class="dump-title">${esc(d.player || '?')} (${esc(d.user_id || '?')})</span>
        <span class="muted small">${esc(d._ts || '')}</span>
      </div>
      <div class="dump-meta">
        <span class="k">platform</span><span>${esc(d.platform || '?')}</span>
        <span class="k">touch/kb/mouse</span><span>${esc(d.touch)}/${esc(d.keyboard)}/${esc(d.mouse)}</span>
        <span class="k">screen</span><span>${esc(screen)}</span>
        <span class="k">ip</span><span>${esc(d._ip || '-')}</span>
      </div>
      ${casHtml ? `<div class="dump-sub">CAS Actions</div><div class="table-wrap"><table><thead><tr><th>action</th><th>inputs</th><th>btn</th><th>path</th></tr></thead><tbody>${casHtml}</tbody></table></div>` : ''}
      ${guiHtml ? `<div class="dump-sub">GUI Buttons</div><div class="table-wrap"><table><thead><tr><th>name</th><th>class</th><th>path</th><th>pos/size</th></tr></thead><tbody>${guiHtml}</tbody></table></div>` : ''}
    </div>`;
  }).join('');
}

// ---------------------------------------------------------------- system
function renderSystem() {
  const s = DATA.system || {};
  const stats = DATA.stats || {};
  $('sys-info').innerHTML = `
    <div class="kv"><span class="k">version</span><span class="v">v${esc(s.version || '-')}</span></div>
    <div class="kv"><span class="k">node</span><span class="v">${esc(s.node || '-')}</span></div>
    <div class="kv"><span class="k">uptime</span><span class="v">${esc(fmtDuration(s.uptime_s))}</span></div>
    <div class="kv"><span class="k">storage</span><span class="v">${esc(s.storage || '-')}</span></div>
    <div class="kv"><span class="k">last sync</span><span class="v">${s.last_sync_age_s === null || s.last_sync_age_s === undefined ? '-' : esc(s.last_sync_age_s) + 's ago'}</span></div>
    <div class="kv"><span class="k">sync error</span><span class="v">${s.sync_error ? '<span class="tag banned">YES</span>' : '<span class="tag online">NO</span>'}</span></div>
    <div class="kv"><span class="k">admin session ttl</span><span class="v">${esc(s.admin_session_ttl_h)}h</span></div>`;

  $('data-info').innerHTML = `
    <div class="kv"><span class="k">players</span><span class="v">${num(stats.total_players)}</span></div>
    <div class="kv"><span class="k">keys</span><span class="v">${num(stats.keys_active)} active / ${num(stats.keys_expired)} expired</span></div>
    <div class="kv"><span class="k">bans</span><span class="v">${num(stats.banned)}</span></div>
    <div class="kv"><span class="k">loads today</span><span class="v">${num(stats.loads_today)}</span></div>
    <div class="kv"><span class="k">new today</span><span class="v">${num(stats.new_today)}</span></div>`;

  const admins = DATA.admins || [];
  $('admin-list').innerHTML = admins.map((a) => `
      <span class="chip ${a.source === 'env' ? 'env' : ''}">
        ${esc(a.id)} <span class="muted small">${a.source === 'env' ? 'env' : 'runtime'}</span>
        ${a.source === 'env' ? '' : `<button type="button" data-action="admin-remove" data-id="${esc(a.id)}" title="remove">&times;</button>`}
      </span>`).join('') || '<span class="muted small">no admins configured</span>';

  const audit = (DATA.log || []).filter((l) => l.meta && l.meta.admin);
  $('audit-count').textContent = String(audit.length);
  $('audit-log').innerHTML = audit.length ? audit.slice(0, 200).map(renderLogEntry).join('') : '<div class="empty">no admin actions logged yet</div>';
}

// ---------------------------------------------------------------- actions
async function doAction(action, el) {
  const ds = el.dataset || {};
  try {
    if (action === 'copy') {
      const val = ds.copy || '';
      try { await navigator.clipboard.writeText(val); toast('copied ' + val); }
      catch { toast('copy failed', true); }
      return;
    }
    if (action === 'open-profile') { openProfile(ds.uid); return; }
    if (action === 'close-profile') { closeProfile(); return; }
    if (action === 'close-modal') { closeModal(ds.modal); return; }
    if (action === 'new-key') { openModal('modal-key'); return; }
    if (action === 'create-key') {
      const days = num($('key-days').value, 0);
      const note = $('key-note').value;
      const shared = $('key-shared').checked;
      const data = await api('POST', '/api/admin/key', { days: days || null, note, shared });
      closeModal('modal-key');
      $('result-key').value = data.key || '';
      openModal('modal-result');
      $('key-days').value = '30'; $('key-note').value = ''; $('key-shared').checked = false;
      await refresh(true);
      return;
    }
    if (action === 'edit-key') {
      const k = (DATA.keys || []).find((x) => x.key === ds.key);
      if (!k) return;
      editingKey = k.key;
      $('edit-key-id').value = k.key;
      $('edit-note').value = k.note || '';
      $('edit-days').value = '';
      $('edit-shared').checked = Boolean(k.shared);
      openModal('modal-edit');
      return;
    }
    if (action === 'save-key-edit') {
      if (!editingKey) return;
      const body = { key: editingKey, note: $('edit-note').value, shared: $('edit-shared').checked };
      const daysVal = $('edit-days').value.trim();
      if (daysVal !== '') body.days = num(daysVal, 0);
      await api('POST', '/api/admin/key/update', body);
      closeModal('modal-edit');
      toast('key updated');
      await refresh(true);
      return;
    }
    if (action === 'delete-key') {
      if (!confirm('delete key ' + ds.key + ' ? this also removes its sessions and bans')) return;
      await api('POST', '/api/admin/key/delete', { key: ds.key });
      selectedKeys.delete(ds.key);
      toast('key deleted');
      await refresh(true);
      return;
    }
    if (action === 'kick-key') {
      if (!confirm('kick active sessions for ' + ds.key + ' ?')) return;
      const r = await api('POST', '/api/admin/kick', { key: ds.key });
      toast('kicked ' + num(r && r.kicked) + ' session(s)');
      await refresh(true);
      return;
    }
    if (action === 'kick-session') {
      if (!confirm('kick this session?')) return;
      await api('POST', '/api/admin/kick', { id: ds.id });
      toast('session kicked');
      await refresh(true);
      return;
    }
    if (action === 'kick-user') {
      if (!ds.uid) return;
      if (!confirm('kick active sessions for user ' + ds.uid + ' ?')) return;
      const r = await api('POST', '/api/admin/kick', { user_id: ds.uid });
      toast('kicked ' + num(r && r.kicked) + ' session(s)');
      await refresh(true);
      return;
    }
    if (action === 'ban') {
      const reason = prompt('ban reason (optional):');
      if (reason === null) return;
      await api('POST', '/api/admin/ban', { key: ds.key || '', hwid: ds.hwid || '', reason });
      toast('banned');
      await refresh(true);
      if (selectedUid) openProfile(selectedUid);
      return;
    }
    if (action === 'unban') {
      await api('POST', '/api/admin/unban', { key: ds.key || '', hwid: ds.hwid || '' });
      toast('unbanned');
      await refresh(true);
      if (selectedUid) openProfile(selectedUid);
      return;
    }
    if (action === 'reset-hwid') {
      if (!ds.key) return;
      if (!confirm('reset hwid for ' + ds.key + ' ? the user will rebind on next load')) return;
      await api('POST', '/api/admin/reset-hwid', { key: ds.key });
      toast('hwid reset');
      await refresh(true);
      if (selectedUid) openProfile(selectedUid);
      return;
    }
    if (action === 'bulk-delete') {
      if (!selectedKeys.size) return toast('select keys first', true);
      if (!confirm('delete ' + selectedKeys.size + ' selected key(s)?')) return;
      const r = await api('POST', '/api/admin/bulk', { action: 'delete', keys: Array.from(selectedKeys) });
      selectedKeys.clear();
      toast('deleted ' + num(r && r.affected) + ' key(s)');
      await refresh(true);
      return;
    }
    if (action === 'bulk-kick') {
      if (!selectedKeys.size) return toast('select keys first', true);
      const r = await api('POST', '/api/admin/bulk', { action: 'kick', keys: Array.from(selectedKeys) });
      toast('kicked ' + num(r && r.affected) + ' session(s)');
      await refresh(true);
      return;
    }
    if (action === 'bulk-extend') {
      if (!selectedKeys.size) return toast('select keys first', true);
      const r = await api('POST', '/api/admin/bulk', { action: 'extend', keys: Array.from(selectedKeys), days: 30 });
      toast('extended ' + num(r && r.affected) + ' key(s) by 30d');
      await refresh(true);
      return;
    }
    if (action === 'revoke-session') {
      if (!confirm('revoke this admin session?')) return;
      await api('POST', '/api/admin/sessions/revoke', { id: ds.id });
      toast('session revoked');
      await refresh(true);
      return;
    }
    if (action === 'revoke-others') {
      if (!confirm('revoke all other admin sessions?')) return;
      const r = await api('POST', '/api/admin/sessions/revoke', { others: true });
      toast('revoked ' + num(r && r.revoked) + ' session(s)');
      await refresh(true);
      return;
    }
    if (action === 'clear-dumps') {
      if (!confirm('clear all stored dumps?')) return;
      await api('POST', '/api/admin/dumps/clear', {});
      await loadDumps();
      toast('dumps cleared');
      return;
    }
    if (action === 'reload-dumps') { await loadDumps(); return; }
    if (action === 'admin-add') {
      const id = $('new-admin-id').value.trim();
      if (!/^\d{17,20}$/.test(id)) return toast('enter a valid discord user id', true);
      await api('POST', '/api/admin/admins', { action: 'add', id });
      $('new-admin-id').value = '';
      toast('admin added');
      await refresh(true);
      return;
    }
    if (action === 'admin-remove') {
      if (!confirm('remove admin ' + ds.id + ' ?')) return;
      await api('POST', '/api/admin/admins', { action: 'remove', id: ds.id });
      toast('admin removed');
      await refresh(true);
      return;
    }
    if (action === 'export-db') {
      location.href = '/api/admin/export';
      return;
    }
  } catch (e) {
    toast(String((e && e.message) || e), true);
  }
}

// ---------------------------------------------------------------- refresh
async function refresh(force = false) {
  if (!force && document.visibilityState === 'hidden') return;
  try {
    const r = await api('GET', '/api/admin/data');
    if (!r || !Array.isArray(r.users)) return;
    const hash = [r.users.length, r.stats && r.stats.online, r.stats && r.stats.total_keys, r.log && r.log.length, r.keys && r.keys.length, r.sessions && r.sessions.length, r.admin_sessions && r.admin_sessions.length, r.bans && r.bans.length, r.admins && r.admins.length].join('_');
    if (!force && hash === _lastHash) return;
    _lastHash = hash;
    applyData(r);
    renderPage();
    if (selectedUid) {
      const still = (DATA.users || []).find((x) => String(x.user_id) === String(selectedUid));
      if (still && document.querySelector('.panel.open')) { /* refresh profile content silently */ }
    }
  } catch (e) { /* keep last data */ }
}

// ---------------------------------------------------------------- wiring
function wire() {
  document.querySelectorAll('#nav button').forEach((btn) => {
    btn.addEventListener('click', () => switchPage(btn.dataset.page));
  });

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    if (el.tagName === 'INPUT') return;
    e.preventDefault();
    doAction(el.dataset.action, el);
  });

  document.addEventListener('change', (e) => {
    const cb = e.target.closest('[data-key-check]');
    if (cb) {
      const key = cb.getAttribute('data-key-check') || '';
      if (cb.checked) selectedKeys.add(key); else selectedKeys.delete(key);
      updateBulkButtons();
      return;
    }
    if (e.target && e.target.id === 'keys-select-all') {
      const checked = e.target.checked;
      document.querySelectorAll('[data-key-check]').forEach((box) => {
        box.checked = checked;
        const key = box.getAttribute('data-key-check') || '';
        if (checked) selectedKeys.add(key); else selectedKeys.delete(key);
      });
      updateBulkButtons();
    }
  });

  $('user-search').addEventListener('input', () => { clearTimeout(_searchTimer); _searchTimer = setTimeout(renderUsers, 150); });
  $('user-filter').addEventListener('change', renderUsers);
  $('key-search').addEventListener('input', () => { clearTimeout(_searchTimer); _searchTimer = setTimeout(renderKeys, 150); });
  $('key-filter').addEventListener('change', renderKeys);
  $('log-search').addEventListener('input', () => { clearTimeout(_searchTimer); _searchTimer = setTimeout(renderLogs, 150); });
  $('log-type').addEventListener('change', renderLogs);

  $('logout-btn').addEventListener('click', () => { location.href = '/auth/logout'; });
  $('result-key').addEventListener('click', (e) => { e.target.select(); copyValue(e.target.value); });
  $('panel-overlay').addEventListener('click', closeProfile);

  document.querySelectorAll('.modal-bg').forEach((el) => {
    el.addEventListener('click', (e) => { if (e.target === el) el.classList.remove('show'); });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeAllModals(); closeProfile(); }
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(true); });
}

async function copyValue(val) {
  try { await navigator.clipboard.writeText(String(val || '')); toast('copied ' + val); }
  catch { toast('copy failed', true); }
}

(async () => {
  wire();
  const ok = await initAuth();
  if (!ok) return;
  renderPage();
  setInterval(() => { $('clock').textContent = new Date().toLocaleTimeString(); }, 1000);
  $('clock').textContent = new Date().toLocaleTimeString();
  setInterval(() => refresh(false), 5000);
})();
