'use strict';
const TAB_LABELS = {
  dashboard: '總覽', repairManage: '維修單管理', repairs: '維修工單', customers: '客戶', suppliers: '供應商',
  parts: '零件庫存', purchases: '進貨', sales: '銷貨', reports: '報表', users: '使用者', settings: '設定'
};
const ALL_TABS = Object.keys(TAB_LABELS);
const DEFAULT_SITE = { siteName: '電腦維修進銷存系統', siteDescription: '公開版・請登入後使用', siteIcon: '' };
let SITE = { ...DEFAULT_SITE };  // 公開網站品牌資訊（名稱／說明／圖示）
let S = null;          // server state payload
let currentTab = 'dashboard';
let searchText = '';
let partCategoryFilter = '';
let partSupplierFilter = '';
let partsTab = 'filter';          // 零件庫存分頁：categories 分類管理／brands 廠牌管理／filter 零件分類篩選（預設）／movements 庫存異動紀錄
const CATEGORY_PAGE_SIZE = 10;    // 分類管理清單每頁顯示筆數
let categoryPage = 1;             // 分類管理目前頁碼
let categorySearch = '';          // 分類管理分類搜尋（分類名稱）
const BRAND_PAGE_SIZE = 10;       // 廠牌管理清單每頁顯示筆數
let brandPage = 1;                // 廠牌管理目前頁碼
const PART_PAGE_SIZE = 10;        // 零件分類篩選清單每頁顯示筆數
let partPage = 1;                 // 零件分類篩選目前頁碼
const PURCHASE_PAGE_SIZE = 10;    // 進貨單清單每頁顯示筆數
let purchasePage = 1;             // 進貨目前頁碼
let purchasesTab = 'pending';     // 進貨分頁：pending 未進貨管理（預設）／received 已進貨管理
const PENDING_PART_PAGE_SIZE = 10; // 未進貨管理上方零件清單每頁顯示筆數
let pendingPartPage = 1;          // 零件清單目前頁碼
let pendingPartSearch = '';       // 零件清單搜尋（名稱／分類／廠牌／供應商）
let pendingPartMainCategory = ''; // 零件清單主分類篩選
let pendingPartSubCategory = '';  // 零件清單子分類篩選
let pendingPartStockFilter = '1'; // 零件清單庫存量篩選（預設庫存量 1）
const pendingPartSelection = new Set(); // 零件清單勾選（跨頁跨篩選保留）
const pendingPartDraft = new Map();     // 勾選零件進貨數量／單價輸入值
const SALE_PAGE_SIZE = 10;        // 銷貨單清單每頁顯示筆數
let salePage = 1;                 // 銷貨目前頁碼
let settingsSection = 'general';  // 設定子頁面：general 一般設定（預設）／ip IP管理
let ipManagementTab = 'logs';     // IP管理分頁：logs 登入紀錄（預設）／counts IP登入次數／stats IP流量統計／blocked IP封鎖清單
let ipStatsPeriod = 'weekly';     // IP流量統計期間：weekly 每週／monthly 每月／yearly 每年
let ipLoginCountSearch = '';      // IP登入次數搜尋（登入ID／登入IP）

const $ = sel => document.querySelector(sel);
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => 'NT$ ' + Math.round(Number(n) || 0).toLocaleString('zh-TW');
const isAdmin = () => S && S.user && S.user.permission === 9;
const data = key => (S && S.data && S.data[key]) || [];

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 3200);
}
async function api(path, method, body) {
  const r = await fetch(path, {
    method: method || 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || '操作失敗');
  return j;
}
/* 套用一般設定：頁面標題、favicon、meta description */
function applySiteSettings(site) {
  if (!site || typeof site !== 'object') return;
  SITE = {
    siteName: String(site.siteName || '').trim() || DEFAULT_SITE.siteName,
    siteDescription: String(site.siteDescription == null ? DEFAULT_SITE.siteDescription : site.siteDescription).trim(),
    siteIcon: String(site.siteIcon || '').trim()
  };
  document.title = SITE.siteName;
  let meta = document.querySelector('meta[name="description"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'description';
    document.head.appendChild(meta);
  }
  meta.content = SITE.siteDescription;
  let favicon = document.querySelector('link[rel="icon"]');
  if (SITE.siteIcon) {
    if (!favicon) {
      favicon = document.createElement('link');
      favicon.rel = 'icon';
      document.head.appendChild(favicon);
    }
    favicon.href = SITE.siteIcon;
  } else if (favicon) {
    favicon.remove();
  }
}
async function loadSiteSettings() {
  try {
    const j = await api('/api/site');
    applySiteSettings(j.site);
  } catch (e) { /* 讀不到品牌資訊時沿用預設名稱，不阻擋登入 */ }
}
function applyState(j) {
  if (j && j.site) applySiteSettings(j.site);
  if (j && j.data && j.data.settings) applySiteSettings(j.data.settings);
  if (j && j.user) {
    S = j;
    if (!S.tabs.includes(currentTab)) currentTab = S.tabs[0];
  }
}
async function refresh() {
  await loadSiteSettings();
  let j;
  try {
    j = await api('/api/state');
  } catch (e) {
    // 被封鎖 IP 連既有 session 也拒絕存取，顯示原因而非空白頁
    return renderLogin(e.message);
  }
  if (j.site) applySiteSettings(j.site);
  if (j.needsSetup) return renderSetup();
  if (j.needsLogin) return renderLogin();
  applyState(j);
  renderApp();
}
function thumb(src, cls) {
  return src ? `<img class="thumb ${cls || ''}" src="${esc(src)}" onclick="lightbox(this.src)" alt="">` : '';
}
function lightbox(src) {
  const d = document.createElement('div');
  d.className = 'lightbox';
  d.innerHTML = `<img src="${esc(src)}" alt="">`;
  d.onclick = () => d.remove();
  document.body.appendChild(d);
}
/* 圖片上傳：縮小後轉 base64，存入隱藏欄位並預覽 */
function imageField(id, label, current, maxSize) {
  return `<label>${label}</label>
    <input type="file" accept="image/*" data-max="${maxSize || 800}" onchange="pickImage(this,'${id}')">
    <input type="hidden" id="${id}" value="${esc(current || '')}">
    <img id="${id}-preview" class="img-preview" src="${esc(current || '')}"
      style="display:${current ? 'block' : 'none'}" onclick="lightbox(this.src)" alt="">
    <button type="button" class="btn secondary small" onclick="clearImage('${id}')">移除圖片</button>`;
}
function clearImage(id) {
  document.getElementById(id).value = '';
  const p = document.getElementById(id + '-preview');
  p.src = ''; p.style.display = 'none';
}
function pickImage(input, id) {
  const file = input.files && input.files[0];
  if (!file) return;
  const img = new Image();
  img.onload = () => {
    const max = Number(input.dataset && input.dataset.max) || 800;
    const scale = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const url = c.toDataURL('image/jpeg', 0.82);
    document.getElementById(id).value = url;
    const p = document.getElementById(id + '-preview');
    p.src = url; p.style.display = 'block';
    URL.revokeObjectURL(img.src);
  };
  img.src = URL.createObjectURL(file);
}
const val = id => { const e = document.getElementById(id); return e ? e.value.trim() : ''; };
const numVal = id => Number(val(id)) || 0;

/* ---------- modal ---------- */
function openModal(html) {
  $('#modal-root').innerHTML =
    `<div class="modal-back" onclick="if(event.target===this)closeModal()"><div class="modal">${html}</div></div>`;
}
function closeModal() { $('#modal-root').innerHTML = ''; }
function modalFoot(saveLabel, onclick) {
  return `<div class="foot">
    <button class="btn secondary" onclick="closeModal()">取消</button>
    <button class="btn" onclick="${onclick}">${saveLabel}</button></div>
    <div id="modal-error"></div>`;
}
function modalError(e) {
  $('#modal-error').innerHTML = `<div class="error">${esc(e.message)}</div>`;
}
async function submitModal(fn, okMsg) {
  try {
    const j = await fn();
    applyState(j);
    closeModal(); renderApp();
    if (okMsg) toast(okMsg);
    return j;
  } catch (e) { modalError(e); }
}

/* ---------- 登入 / 首次設定 / 忘記密碼 ---------- */
function loginShell(inner) {
  $('#app').innerHTML = `<div class="login-wrap"><div class="login-card">
    ${SITE.siteIcon ? `<img class="site-icon login" src="${esc(SITE.siteIcon)}" alt="">` : ''}
    <h1>${esc(SITE.siteName)}</h1>
    ${SITE.siteDescription ? `<div class="sub">${esc(SITE.siteDescription)}</div>` : '<div class="sub"></div>'}${inner}
    </div></div>`;
}
function renderSetup() {
  loginShell(`
    <div class="notice">第一次使用：請先建立第一位後臺管理者（權限 9）。</div>
    <label>使用者帳號</label><input id="su-username" autocomplete="username">
    <label>使用者密碼（至少 6 個字元）</label>
    <div class="pwd-row"><input id="su-password" type="password" autocomplete="new-password">
      <button type="button" onclick="togglePwd('su-password')">顯示</button></div>
    <div id="login-error"></div>
    <button class="btn" onclick="doSetup()">建立管理者並登入</button>`);
}
async function doSetup() {
  try {
    const j = await api('/api/setup', 'POST',
      { username: val('su-username'), password: val('su-password') });
    applyState(j); currentTab = 'dashboard'; renderApp();
    showRecovery(j.recoveryCode, '管理者建立成功');
  } catch (e) { $('#login-error').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
}
function renderLogin(msg, presetUsername) {
  const remembered = presetUsername || localStorage.getItem('rememberedUsername') || '';
  loginShell(`
    ${msg ? `<div class="notice">${esc(msg)}</div>` : ''}
    <label>帳號</label><input id="li-username" autocomplete="username" value="${esc(remembered)}">
    <label>密碼</label>
    <div class="pwd-row"><input id="li-password" type="password" autocomplete="current-password"
      onkeydown="if(event.key==='Enter')doLogin()">
      <button type="button" onclick="togglePwd('li-password')">顯示</button></div>
    <div class="row-between">
      <label style="margin:0;display:flex;gap:6px;align-items:center">
        <input type="checkbox" id="li-remember" style="width:auto" ${remembered ? 'checked' : ''}>記住帳號</label>
      <button class="link" onclick="renderForgot()">忘記密碼</button>
    </div>
    <div id="login-error"></div>
    <button class="btn" onclick="doLogin()">登入</button>
    <button class="btn secondary" onclick="renderRegister()">新增維修帳號</button>`);
}
function renderRegister() {
  loginShell(`
    <h3 style="margin:0 0 6px">新增維修帳號</h3>
    <p style="font-size:14px;color:#5b6b79">填寫資料送出後建立權限 1 客戶帳號，登入後使用維修單管理。</p>
    <label>維修帳號（必填）</label><input id="rg-username" autocomplete="username">
    <label>維修密碼（必填，至少 6 個字元）</label>
    <div class="pwd-row"><input id="rg-password" type="password" autocomplete="new-password">
      <button type="button" onclick="togglePwd('rg-password')">顯示</button></div>
    <label>姓名（必填）</label><input id="rg-name" autocomplete="name">
    <label>地址</label><input id="rg-address" autocomplete="street-address">
    <label>手機號碼（必填）</label><input id="rg-phone" type="tel" autocomplete="tel">
    <label>E-mail</label><input id="rg-email" type="email" autocomplete="email" placeholder="example@mail.com">
    <label>Line ID</label><input id="rg-line-id">
    <div id="login-error"></div>
    <button class="btn" onclick="doRegister()">送出資料</button>
    <div class="row-between"><button class="link" onclick="renderLogin()">回到登入</button></div>`);
}
async function doRegister() {
  try {
    const username = val('rg-username');
    const email = val('rg-email');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error('E-mail 格式不正確，請輸入含 @ 與網域的完整 E-mail');
    }
    const j = await api('/api/register', 'POST', {
      username,
      password: val('rg-password'),
      name: val('rg-name'),
      address: val('rg-address'),
      phone: val('rg-phone'),
      email,
      lineId: val('rg-line-id')
    });
    renderLogin('維修帳號建立成功，請用新帳號「' + j.username + '」登入。', j.username);
    showRecovery(j.recoveryCode, '維修帳號建立成功');
  } catch (e) { $('#login-error').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
}
function togglePwd(id) {
  const e = document.getElementById(id);
  e.type = e.type === 'password' ? 'text' : 'password';
}
async function doLogin() {
  try {
    const username = val('li-username');
    const j = await api('/api/login', 'POST', { username, password: val('li-password') });
    if ($('#li-remember').checked) localStorage.setItem('rememberedUsername', username);
    else localStorage.removeItem('rememberedUsername');
    applyState(j);
    currentTab = S.user.permission === 1
      ? 'repairManage'
      : (S.tabs.includes('dashboard') ? 'dashboard' : S.tabs[0]);
    renderApp();
    toast(S.user.permission === 9 ? '已登入後臺管理者頁面' : '已登入客戶頁面');
  } catch (e) { $('#login-error').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
}
function renderForgot() {
  loginShell(`
    <h3 style="margin:0 0 6px">忘記密碼</h3>
    <p style="font-size:14px;color:#5b6b79">可用一次性復原碼重設新密碼，或送出申請請後臺管理者重設。</p>
    <label>帳號</label><input id="fg-username">
    <label>復原碼</label><input id="fg-code" placeholder="XXXX-XXXX-XXXX">
    <label>新密碼（至少 6 個字元）</label>
    <div class="pwd-row"><input id="fg-password" type="password" autocomplete="new-password">
      <button type="button" onclick="togglePwd('fg-password')">顯示</button></div>
    <div id="login-error"></div>
    <button class="btn" onclick="doForgotReset()">用復原碼重設並登入</button>
    <button class="btn secondary" onclick="doForgotRequest()">請管理者重設</button>
    <div class="row-between"><button class="link" onclick="renderLogin()">回到登入</button></div>`);
}
async function doForgotReset() {
  try {
    const j = await api('/api/forgot/reset', 'POST', {
      username: val('fg-username'), recoveryCode: val('fg-code'), newPassword: val('fg-password')
    });
    applyState(j); currentTab = S.tabs[0]; renderApp();
    showRecovery(j.recoveryCode, '密碼已重設');
  } catch (e) { $('#login-error').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
}
async function doForgotRequest() {
  try {
    const j = await api('/api/forgot/request', 'POST', { username: val('fg-username') });
    renderLogin(j.message);
  } catch (e) { $('#login-error').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
}
function showRecovery(code, title) {
  if (!code) return;
  openModal(`<h3>${esc(title)}</h3>
    <p>這是你的<b>一次性復原碼</b>，忘記密碼時可用它重設。只顯示這一次，請抄下來保存，不要傳給別人。</p>
    <div class="notice" style="font-size:20px;text-align:center;letter-spacing:2px">${esc(code)}</div>
    <div class="foot"><button class="btn" onclick="closeModal()">我已保存</button></div>`);
}
async function doLogout() {
  await api('/api/logout', 'POST', {});
  S = null; renderLogin('已登出');
}

/* ---------- 主畫面 ---------- */
function renderApp() {
  const permLabel = S.user.permission === 9 ? '權限 9・後臺管理者' : '權限 1・客戶';
  $('#app').innerHTML = `
    <header>
      <div class="title-wrap">
        ${SITE.siteIcon ? `<img class="site-icon" src="${esc(SITE.siteIcon)}" alt="">` : ''}
        <div><div class="title">${esc(SITE.siteName)}</div>
        ${SITE.siteDescription ? `<div class="site-desc">${esc(SITE.siteDescription)}</div>` : ''}</div>
      </div>
      <div class="who"><span>${esc(S.user.username)}（${permLabel}）</span>
        <button class="btn small" onclick="openTabPicker()">選擇分頁</button>
        <button class="btn small" onclick="doLogout()">登出</button></div>
    </header>
    <nav>${S.tabs.map(t => t === 'settings' ? `
      <div class="nav-dropdown" id="settings-menu">
        <button class="${currentTab === 'settings' ? 'active' : ''}" aria-haspopup="true" aria-expanded="false"
          onclick="toggleSettingsMenu(event)">設定 ▾</button>
        <div class="nav-dropdown-menu" role="menu">
          <button role="menuitem" class="${currentTab === 'settings' && settingsSection === 'general' ? 'active' : ''}"
            onclick="goSettings('general')">一般設定</button>
          <button role="menuitem" class="${currentTab === 'settings' && settingsSection === 'ip' ? 'active' : ''}"
            onclick="goSettings('ip')">IP管理</button>
        </div>
      </div>` :
      `<button class="${t === currentTab ? 'active' : ''}" onclick="goTab('${t}')">${TAB_LABELS[t]}</button>`).join('')}
    </nav>
    <main id="main"></main>`;
  renderTab();
}
function goTab(t) { currentTab = t; searchText = ''; partCategoryFilter = ''; partSupplierFilter = ''; ipLoginCountSearch = ''; categorySearch = ''; renderApp(); }
/* 主選單「設定」下拉式選單：點選一般設定／IP管理直接進入對應子頁面 */
function toggleSettingsMenu(event) {
  if (event) event.stopPropagation();
  const wrap = $('#settings-menu');
  if (!wrap) return;
  const open = wrap.classList.toggle('open');
  const btn = wrap.querySelector('button');
  if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) {
    // 手機上避免選單超出畫面右側
    const menu = wrap.querySelector('.nav-dropdown-menu');
    if (menu && btn) {
      menu.style.left = '0px';
      const rect = btn.getBoundingClientRect();
      const width = menu.offsetWidth || 160;
      if (rect.left + width > window.innerWidth - 8) {
        menu.style.left = Math.max(8 - rect.left, window.innerWidth - 8 - width - rect.left) + 'px';
      }
    }
  }
}
function closeSettingsMenu() {
  const wrap = $('#settings-menu');
  if (wrap) {
    wrap.classList.remove('open');
    const btn = wrap.querySelector('button');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }
}
document.addEventListener('click', closeSettingsMenu);
function goSettings(section) {
  settingsSection = section === 'ip' ? 'ip' : 'general';
  currentTab = 'settings';
  searchText = ''; partCategoryFilter = ''; partSupplierFilter = ''; ipLoginCountSearch = ''; categorySearch = '';
  renderApp();
}
function toolbar(title, addButtons) {
  return `<div class="toolbar"><h2>${title}</h2>
    <input type="search" placeholder="搜尋…" value="${esc(searchText)}"
      oninput="searchText=this.value;purchasePage=1;salePage=1;renderTab(true)">
    ${isAdmin() ? (addButtons || '') : '<span class="badge">只能查看</span>'}</div>`;
}
function matchSearch(obj) {
  if (!searchText) return true;
  return JSON.stringify(obj).toLowerCase().includes(searchText.toLowerCase());
}
function renderTab(keepFocus, focusSelector) {
  const el = $('#main');
  const views = {
    dashboard: viewDashboard, repairManage: viewRepairManage, repairs: viewRepairs, customers: viewCustomers,
    suppliers: viewSuppliers, parts: viewParts, purchases: viewPurchases,
    sales: viewSales, reports: viewReports, users: viewUsers, settings: viewSettings
  };
  el.innerHTML = (views[currentTab] || viewDashboard)();
  if (keepFocus) {
    const s = focusSelector ? el.querySelector(focusSelector)
      : el.querySelector('input[type=search]');
    if (s) { s.focus(); s.setSelectionRange(s.value.length, s.value.length); }
  }
}
function openTabPicker() {
  openModal(`<h3>選擇要顯示的分頁</h3>
    <p><small class="hint">勾選後儲存，上方分頁立即依選擇顯示；選擇存在你的帳號，之後登入沿用。至少選一個。</small></p>
    <div class="check-grid">${ALL_TABS.map(t => {
      const denied = !isAdmin() && t !== 'repairManage';
      return `
      <label${denied ? ` title="權限 1 客戶不能查看${TAB_LABELS[t]}"` : ''}><input type="checkbox" class="tab-check" value="${t}" ${!denied && S.tabs.includes(t) ? 'checked' : ''} ${denied ? 'disabled' : ''}>${TAB_LABELS[t]}${denied ? '（權限 1 不能選擇）' : ''}</label>`;
    }).join('')}
    </div>
    <div class="actions" style="margin-top:12px">
      <button class="btn secondary small" onclick="document.querySelectorAll('.tab-check:not(:disabled)').forEach(c=>c.checked=true)">全選</button>
      <button class="btn secondary small" onclick="resetTabChecks()">恢復預設</button>
    </div>
    ${modalFoot('儲存', 'saveTabs()')}`);
}
function resetTabChecks() {
  const def = S.user.permission === 9 ? ALL_TABS : ['repairManage'];
  document.querySelectorAll('.tab-check').forEach(c => { c.checked = def.includes(c.value); });
}
async function saveTabs() {
  const tabs = [...document.querySelectorAll('.tab-check:checked')].map(c => c.value);
  if (!tabs.length) return modalError(new Error('至少選擇一個分頁'));
  await submitModal(() => api('/api/me/tabs', 'POST', { tabs }), '分頁選擇已儲存');
}

/* ---------- 設定（一般設定／IP管理，僅權限 9） ---------- */
function formatLoginTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value || '';
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  }).format(date);
}
/* IP流量統計：依登入紀錄，以 Asia/Taipei 日期分桶。
 * 每週＝最近 7 天每日、每月＝最近 30 天每日、每年＝最近 12 個月每月。 */
function taipeiDateParts(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = {};
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(date).forEach(part => { parts[part.type] = Number(part.value); });
  return { year: parts.year, month: parts.month, day: parts.day };
}
function ipStatsBuckets(period, now) {
  const today = taipeiDateParts(now || new Date());
  const buckets = [];
  if (period === 'yearly') {
    for (let i = 11; i >= 0; i--) {
      const d = new Date(Date.UTC(today.year, today.month - 1 - i, 1));
      const year = d.getUTCFullYear();
      const month = d.getUTCMonth() + 1;
      buckets.push({
        key: year + '-' + String(month).padStart(2, '0'),
        label: year + '/' + String(month).padStart(2, '0'),
        count: 0, ips: new Set()
      });
    }
  } else {
    const days = period === 'monthly' ? 30 : 7;
    const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.UTC(today.year, today.month - 1, today.day - i));
      const year = d.getUTCFullYear();
      const month = d.getUTCMonth() + 1;
      const day = d.getUTCDate();
      buckets.push({
        key: year + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0'),
        label: String(month).padStart(2, '0') + '/' + String(day).padStart(2, '0') +
          (period === 'weekly' ? '（' + weekdays[d.getUTCDay()] + '）' : ''),
        count: 0, ips: new Set()
      });
    }
  }
  return buckets;
}
function buildIpTrafficStats(loginLogs, period, now) {
  const buckets = ipStatsBuckets(period, now);
  const byKey = new Map(buckets.map(bucket => [bucket.key, bucket]));
  const allIps = new Set();
  const ipCounts = new Map();
  let total = 0;
  (loginLogs || []).forEach(log => {
    const parts = taipeiDateParts(log && log.createdAt);
    if (!parts) return;
    const key = period === 'yearly'
      ? parts.year + '-' + String(parts.month).padStart(2, '0')
      : parts.year + '-' + String(parts.month).padStart(2, '0') + '-' + String(parts.day).padStart(2, '0');
    const bucket = byKey.get(key);
    if (!bucket) return;
    total++;
    bucket.count++;
    const ip = String((log && log.ip) || '').trim();
    if (!ip) return;
    bucket.ips.add(ip);
    allIps.add(ip);
    const region = String((log && log.region) || '').trim() || '未知';
    const existing = ipCounts.get(ip);
    if (!existing) {
      ipCounts.set(ip, { ip, count: 1, region });
    } else {
      existing.count++;
      if ((existing.region === '未知' || existing.region === '查詢中') &&
          region !== '未知' && region !== '查詢中') existing.region = region;
    }
  });
  const topIps = [...ipCounts.values()]
    .sort((a, b) => b.count - a.count || a.ip.localeCompare(b.ip))
    .slice(0, 10);
  return {
    buckets: buckets.map(bucket => ({
      key: bucket.key, label: bucket.label,
      count: bucket.count, uniqueIps: bucket.ips.size
    })),
    total,
    uniqueIpCount: allIps.size,
    topIps
  };
}
/* IP登入次數：依登入紀錄彙總每組登入ID＋登入IP。
 * 登入日期與登入設備取該組最近一筆；登入地區優先顯示已知地區（略過未知／查詢中）。
 * 依登入次數由多到少排序，同次數以最近登入時間較新者優先；可搜尋登入ID／登入IP。 */
function buildIpLoginCounts(loginLogs, search) {
  const groups = new Map();
  (loginLogs || []).forEach(log => {
    if (!log || typeof log !== 'object') return;
    const username = String(log.username || '').trim();
    const ip = String(log.ip || '').trim();
    const key = username + '\u0000' + ip;
    const time = new Date(log.createdAt).getTime();
    const validTime = Number.isNaN(time) ? null : time;
    const region = String(log.region || '').trim() || '未知';
    const device = String(log.device || '').trim() || '未知設備';
    let group = groups.get(key);
    if (!group) {
      group = {
        username, ip, count: 0,
        latestCreatedAt: '', latestTime: null,
        region: '未知', device: '未知設備'
      };
      groups.set(key, group);
    }
    group.count++;
    const isLatest = validTime !== null &&
      (group.latestTime === null || validTime >= group.latestTime);
    if (isLatest) {
      group.latestTime = validTime;
      group.latestCreatedAt = log.createdAt;
      group.device = device;
      if (region !== '未知' && region !== '查詢中') group.region = region;
      else if (group.region === '未知' || group.region === '查詢中') group.region = region;
    } else if (group.latestTime === null && !group.latestCreatedAt) {
      // 尚無可解析的登入時間時，先保留一筆原始值供顯示
      group.latestCreatedAt = log.createdAt || '';
      group.device = device;
      group.region = region;
    } else if ((group.region === '未知' || group.region === '查詢中') &&
        region !== '未知' && region !== '查詢中') {
      group.region = region;
    }
  });
  const query = String(search || '').trim().toLowerCase();
  return [...groups.values()]
    .filter(group => !query ||
      group.username.toLowerCase().includes(query) ||
      group.ip.toLowerCase().includes(query))
    .sort((a, b) => b.count - a.count ||
      (b.latestTime || 0) - (a.latestTime || 0) ||
      a.username.localeCompare(b.username) ||
      a.ip.localeCompare(b.ip));
}
function ipLoginCountsHtml(loginLogs) {
  const rows = buildIpLoginCounts(loginLogs, ipLoginCountSearch);
  const hasLogs = Array.isArray(loginLogs) && loginLogs.length > 0;
  return `<div class="ip-login-counts">
      <div class="ip-count-toolbar">
        <input type="search" class="ip-count-search" placeholder="搜尋登入ID或登入IP…"
          aria-label="搜尋登入ID或登入IP" value="${esc(ipLoginCountSearch)}"
          oninput="ipLoginCountSearch=this.value;renderTab(true)">
      </div>
      <p><small class="hint">依目前保留的最近 200 筆登入紀錄，彙總每組登入ID＋登入IP；登入日期為最近登入日期與時間（Asia/Taipei），登入設備為最近設備，依登入次數由多到少排序。</small></p>
      ${rows.length ? `<div class="table-wrap"><table class="ip-count-table">
        <thead><tr><th>登入ID</th><th>登入IP</th><th>登入日期</th><th>登入次數</th><th>登入地區</th><th>登入設備</th></tr></thead>
        <tbody>${rows.map(row => `<tr>
          <td>${esc(row.username)}</td>
          <td>${esc(row.ip)}</td>
          <td>${esc(formatLoginTime(row.latestCreatedAt))}</td>
          <td>${row.count}</td>
          <td>${esc(row.region || '未知')}</td>
          <td>${esc(row.device || '未知設備')}</td>
        </tr>`).join('')}</tbody>
      </table></div>` : `<div class="empty">${hasLogs ? '查無符合的登入ID或登入IP' : '尚無登入紀錄'}</div>`}
    </div>`;
}
function changeIpManagementTab(tab) {
  ipManagementTab = ['logs', 'counts', 'stats', 'blocked'].includes(tab) ? tab : 'logs';
  renderApp();
}
function changeIpStatsPeriod(period) {
  ipStatsPeriod = ['weekly', 'monthly', 'yearly'].includes(period) ? period : 'weekly';
  renderApp();
}
function ipTrafficStatsHtml(loginLogs) {
  const periodLabels = { weekly: '每週（最近 7 天）', monthly: '每月（最近 30 天）', yearly: '每年（最近 12 個月）' };
  const stats = buildIpTrafficStats(loginLogs, ipStatsPeriod);
  const maxCount = Math.max(1, ...stats.buckets.map(bucket => bucket.count));
  const barWidth = value => value > 0 ? Math.max(2, Math.round(value / maxCount * 100)) : 0;
  const bucketTitle = ipStatsPeriod === 'yearly' ? '月份' : '日期';
  return `<div class="ip-stats">
      <div class="segmented" role="group" aria-label="IP流量統計期間">
        ${Object.entries(periodLabels).map(([value, label]) =>
          `<button class="${ipStatsPeriod === value ? 'active' : ''}" aria-pressed="${ipStatsPeriod === value}"
            onclick="changeIpStatsPeriod('${value}')">${label}</button>`).join('')}
      </div>
      <p><small class="hint">依目前保留的最近 200 筆登入紀錄統計，日期以 Asia/Taipei 計算；清除登入紀錄後統計也會歸零。</small></p>
      <div class="cards ip-stats-summary">
        <div class="card"><div class="lbl">${esc(periodLabels[ipStatsPeriod])}總登入次數</div><div class="num">${stats.total}</div></div>
        <div class="card"><div class="lbl">不重複IP</div><div class="num">${stats.uniqueIpCount}</div></div>
      </div>
      <h4>登入趨勢</h4>
      <div class="bar-legend"><span><i class="bar-swatch count"></i>登入次數</span><span><i class="bar-swatch unique"></i>不重複IP</span></div>
      <div class="bar-chart">${stats.buckets.map(bucket => `<div class="bar-row">
          <div class="bar-label">${esc(bucket.label)}</div>
          <div class="bar-tracks">
            <div class="bar-track"><div class="bar-fill count" style="width:${barWidth(bucket.count)}%"></div></div>
            <div class="bar-track"><div class="bar-fill unique" style="width:${barWidth(bucket.uniqueIps)}%"></div></div>
          </div>
          <div class="bar-value">${bucket.count} 次・${bucket.uniqueIps} IP</div>
        </div>`).join('')}</div>
      <div class="table-wrap"><table class="stats-table">
        <thead><tr><th>${bucketTitle}</th><th>登入次數</th><th>不重複IP</th></tr></thead>
        <tbody>${stats.buckets.map(bucket => `<tr>
          <td>${esc(bucket.label)}</td><td>${bucket.count}</td><td>${bucket.uniqueIps}</td>
        </tr>`).join('')}</tbody>
      </table></div>
      <h4 style="margin:20px 0 8px">熱門IP排行（前 10 名）</h4>
      ${stats.topIps.length ? `<div class="table-wrap"><table class="stats-table">
        <thead><tr><th>排名</th><th>IP</th><th>登入次數</th><th>地區</th></tr></thead>
        <tbody>${stats.topIps.map((item, index) => `<tr>
          <td>${index + 1}</td><td>${esc(item.ip)}</td><td>${item.count}</td><td>${esc(item.region || '未知')}</td>
        </tr>`).join('')}</tbody>
      </table></div>` : '<div class="empty">此期間尚無登入紀錄</div>'}
    </div>`;
}
function viewSettings() {
  if (!isAdmin()) return '<div class="empty">權限 1 客戶不能查看設定</div>';
  const st = (S.data && S.data.settings) || SITE;
  const loginLogs = data('loginLogs');
  const blockedIps = data('blockedIps');
  const blockedByIp = new Map(blockedIps.map(item => [item.ip, item]));
  const currentIp = (S.data && S.data.currentIp) || '';
  return `<div class="toolbar"><h2>設定</h2></div>
    <div class="section settings-section" id="settings-general-section" ${settingsSection === 'general' ? '' : 'hidden'}>
      <h3>一般設定</h3>
      <p><small class="hint">儲存後立即套用：網站名稱顯示在頁面標題、登入頁與主畫面標題，網站說明顯示在標題下方，網站圖示設為 favicon 並顯示在標題旁。</small></p>
      <label>網站名稱</label>
      <input id="st-site-name" maxlength="80" value="${esc(st.siteName || '')}" placeholder="電腦維修進銷存系統">
      <label>網站說明</label>
      <textarea id="st-site-description" rows="3" maxlength="300" placeholder="公開版・請登入後使用">${esc(st.siteDescription || '')}</textarea>
      ${imageField('st-site-icon', '網站圖示與預覽', st.siteIcon || '', 256)}
      <div id="settings-error"></div>
      <div class="actions" style="margin-top:16px">
        <button class="btn" onclick="saveSettings()">儲存設定</button>
      </div>
    </div>
    <div class="section ip-management-section" id="settings-ip-section" ${settingsSection === 'ip' ? '' : 'hidden'}>
      <div class="section-head">
        <div>
          <h3>IP管理</h3>
          <small class="hint">顯示最近 200 筆登入紀錄，登入日期與時間以 Asia/Taipei 顯示。封鎖後該 IP 無法登入，已登入也會被拒絕存取；不能手動封鎖自己目前的 IP。同一 IP 或同一帳號登入失敗達 3 次會自動封鎖該 IP，需在此解除。</small>
        </div>
      </div>
      <div class="segmented ip-tabs" role="group" aria-label="IP管理分頁">
        <button class="${ipManagementTab === 'logs' ? 'active' : ''}" aria-pressed="${ipManagementTab === 'logs'}"
          onclick="changeIpManagementTab('logs')">登入紀錄</button>
        <button class="${ipManagementTab === 'counts' ? 'active' : ''}" aria-pressed="${ipManagementTab === 'counts'}"
          onclick="changeIpManagementTab('counts')">IP登入次數</button>
        <button class="${ipManagementTab === 'stats' ? 'active' : ''}" aria-pressed="${ipManagementTab === 'stats'}"
          onclick="changeIpManagementTab('stats')">IP流量統計</button>
        <button class="${ipManagementTab === 'blocked' ? 'active' : ''}" aria-pressed="${ipManagementTab === 'blocked'}"
          onclick="changeIpManagementTab('blocked')">IP封鎖清單</button>
      </div>
      <div id="ip-logs-panel" ${ipManagementTab === 'logs' ? '' : 'hidden'}>
      <div class="actions" style="justify-content:flex-end;margin-bottom:12px">
        <button class="btn danger small" onclick="clearLoginLogs()" ${loginLogs.length ? '' : 'disabled'}>清除紀錄</button>
      </div>
      ${loginLogs.length ? `<div class="table-wrap"><table>
        <thead><tr><th>登入ID</th><th>登入IP</th><th>登入地區</th><th>登入日期與時間</th><th>使用設備</th><th>狀態</th><th>操作</th></tr></thead>
        <tbody>${loginLogs.map(log => {
          const blocked = blockedByIp.get(log.ip);
          const isCurrent = currentIp && log.ip === currentIp;
          return `<tr>
          <td>${esc(log.username || '')}</td>
          <td>${esc(log.ip || '')}${isCurrent ? ' <span class="badge">目前IP</span>' : ''}</td>
          <td>${esc(log.region || '未知')}</td>
          <td>${esc(formatLoginTime(log.createdAt))}</td>
          <td>${esc(log.device || '未知設備')}</td>
          <td>${blocked ? '<span class="badge warn">已封鎖</span>' : '<span class="badge">未封鎖</span>'}</td>
          <td>${blocked
            ? `<button class="btn secondary small" onclick="unblockIp('${esc(blocked.id)}')">解除</button>`
            : isCurrent
              ? '<button class="btn danger small" disabled title="不能封鎖自己目前的 IP">封鎖</button>'
              : `<button class="btn danger small" onclick="blockIp('${esc(log.id)}')">封鎖</button>`}</td>
        </tr>`;
        }).join('')}</tbody>
      </table></div>` : '<div class="empty">尚無登入紀錄</div>'}
      </div>
      <div id="ip-counts-panel" ${ipManagementTab === 'counts' ? '' : 'hidden'}>
        ${ipLoginCountsHtml(loginLogs)}
      </div>
      <div id="ip-stats-panel" ${ipManagementTab === 'stats' ? '' : 'hidden'}>
        ${ipTrafficStatsHtml(loginLogs)}
      </div>
      <div id="ip-blocked-panel" ${ipManagementTab === 'blocked' ? '' : 'hidden'}>
      <h4 style="margin:20px 0 8px">已封鎖IP清單</h4>
      ${blockedIps.length ? `<div class="table-wrap"><table>
        <thead><tr><th>封鎖IP</th><th>來源登入ID</th><th>封鎖來源</th><th>登入地區</th><th>使用設備</th><th>封鎖者</th><th>封鎖時間</th><th>操作</th></tr></thead>
        <tbody>${blockedIps.map(item => `<tr>
          <td>${esc(item.ip || '')} <span class="badge warn">已封鎖</span></td>
          <td>${esc(item.username || '')}</td>
          <td>${esc(item.source || '手動封鎖')}</td>
          <td>${esc(item.region || '未知')}</td>
          <td>${esc(item.device || '未知設備')}</td>
          <td>${esc(item.blockedBy || '')}</td>
          <td>${esc(formatLoginTime(item.createdAt))}</td>
          <td><button class="btn secondary small" onclick="unblockIp('${esc(item.id)}')">解除</button></td>
        </tr>`).join('')}</tbody>
      </table></div>` : '<div class="empty">尚無已封鎖IP</div>'}
      </div>
    </div>`;
}
async function clearLoginLogs() {
  if (!confirm('確定清除全部登入紀錄？')) return;
  try {
    const j = await api('/api/login-logs', 'DELETE');
    applyState(j);
    renderApp();
    toast('登入紀錄已清除');
  } catch (e) { toast(e.message); }
}
async function blockIp(logId) {
  const log = data('loginLogs').find(x => x.id === logId);
  const ip = log ? log.ip : '';
  if (!confirm(`確定封鎖 IP「${ip}」？封鎖後該 IP 無法登入，已登入也會被拒絕存取。`)) return;
  try {
    const j = await api('/api/blocked-ips', 'POST', { logId });
    applyState(j);
    renderApp();
    toast(`IP ${ip} 已封鎖`);
  } catch (e) { toast(e.message); }
}
async function unblockIp(blockedId) {
  const item = data('blockedIps').find(x => x.id === blockedId);
  const ip = item ? item.ip : '';
  if (!confirm(`確定解除封鎖 IP「${ip}」？解除後該 IP 可重新登入。`)) return;
  try {
    const j = await api('/api/blocked-ips/' + encodeURIComponent(blockedId), 'DELETE');
    applyState(j);
    renderApp();
    toast(`IP ${ip} 已解除封鎖`);
  } catch (e) { toast(e.message); }
}
async function saveSettings() {
  try {
    const j = await api('/api/settings', 'PUT', {
      siteName: val('st-site-name'),
      siteDescription: val('st-site-description'),
      siteIcon: val('st-site-icon')
    });
    applyState(j);
    if (j.settings) applySiteSettings(j.settings);
    renderApp();
    toast('一般設定已儲存');
  } catch (e) {
    const el = $('#settings-error');
    if (el) el.innerHTML = `<div class="error">${esc(e.message)}</div>`;
    else toast(e.message);
  }
}

/* ---------- 總覽 ---------- */
function viewDashboard() {
  const st = S.stats || {};
  const card = (lbl, num) => `<div class="card"><div class="lbl">${lbl}</div><div class="num">${num}</div></div>`;
  const recent = data('repairs').slice(0, 5);
  return `<div class="toolbar"><h2>總覽</h2>
    ${isAdmin() ? `<button class="btn" onclick="openRepairSheetForm()">新增維修</button>
      <button class="btn secondary" onclick="openRepairForm()">新增維修工單</button>
      <button class="btn secondary" onclick="openSupplierForm()">新增供應商</button>
      <button class="btn secondary" onclick="openPartForm()">新增零件</button>`
      : `<button class="btn" onclick="openRepairSheetForm()">新增維修</button>`}
    </div>
    <div class="cards">
      ${card('進行中工單', st.activeRepairs ?? '-')}
      ${card('待取件', st.readyRepairs ?? '-')}
      ${isAdmin() ? card('零件種類', st.partCount ?? '-') + card('低庫存零件', st.lowStock ?? '-') : ''}
      ${card('客戶數', st.customerCount ?? '-')}
      ${card('供應商數', st.supplierCount ?? '-')}
      ${card('本月銷貨', money(st.monthSales))}
      ${card('本月維修收入', money(st.monthRepairRevenue))}
      ${card('本月進貨成本', money(st.monthPurchases))}
      ${card('應收餘額', money(st.receivable))}
    </div>
    <div class="section"><h3>最近維修工單</h3>
      ${recent.length ? repairTable(recent, true) : '<div class="empty">尚無維修工單</div>'}
    </div>`;
}

/* ---------- 維修工單 ---------- */
const REPAIR_STATUSES = ['收件', '檢測中', '維修中', '待料', '待取件', '已取件', '取消'];
function repairTotalClient(r) {
  const partsAmt = (r.items || []).reduce((s, i) => s + (Number(i.price) || 0) * (Number(i.quantity) || 0), 0);
  return Math.round((partsAmt + (Number(r.labor) || 0) + (Number(r.deposit) || 0)) * 1.05);
}
function repairTable(list, compact) {
  return `<table><thead><tr><th>維修單號</th><th>客戶</th><th>送修設備／問題主旨</th><th>狀態</th>
    <th>預約／預計日期</th><th>總金額（含稅金 5%）</th>${compact ? '' : '<th>操作</th>'}</tr></thead>
    <tbody>${list.map(r => `<tr>
      <td><b>${esc(r.number)}</b></td><td>${esc(r.customerName)}${r.username ? `<br><small class="hint">${esc(r.username)}</small>` : ''}</td>
      <td>${esc(r.device)}${r.subject ? `<br><small class="hint">${esc(r.subject)}</small>` : ''}</td>
      <td><span class="badge">${esc(r.status)}</span></td><td>${esc(r.appointmentDate || r.dueDate)}</td>
      <td>${money(repairTotalClient(r))}</td>
      ${compact ? '' : `<td><div class="actions">
        <button class="btn secondary small" onclick="viewRepair('${r.id}')">明細</button>
        ${isAdmin() ? `<button class="btn secondary small" onclick="openRepairEdit('${r.id}')">編輯</button>
        <button class="btn danger small" onclick="deleteDoc('repairs','${r.id}','確定刪除此工單？用料會退回庫存。')">刪除</button>` : ''}
      </div></td>`}
    </tr>`).join('')}</tbody></table>`;
}
function viewRepairs() {
  const list = data('repairs').filter(matchSearch);
  const head = `<div class="toolbar"><h2>維修工單</h2>
    <input type="search" placeholder="搜尋…" value="${esc(searchText)}"
      oninput="searchText=this.value;renderTab(true)">
    ${isAdmin() ? `<button class="btn" onclick="openRepairForm()">新增維修工單</button>` : ''}
    </div>`;
  return head + (list.length ? repairTable(list) : '<div class="empty">尚無維修工單</div>');
}
/* ---------- 維修單管理（獨立維修單，與維修工單無關） ---------- */
function repairSheetStatus(status) {
  return !status || ['收件', '送出中', '已送出'].includes(status) ? '已接收' : status;
}
function repairSheetTable(list) {
  return `<table><thead><tr><th>維修單號</th><th>姓名／帳號</th><th>送修設備／送修主旨</th><th>狀態</th>
    <th>預約送修日期</th><th>操作</th></tr></thead>
    <tbody>${list.map(r => `<tr>
      <td><b>${esc(r.number)}</b></td>
      <td>${esc(r.name || r.customerName)}${r.username ? `<br><small class="hint">${esc(r.username)}</small>` : ''}</td>
      <td>${esc(r.device)}${r.subject ? `<br><small class="hint">${esc(r.subject)}</small>` : ''}</td>
      <td><span class="badge">${esc(repairSheetStatus(r.status))}</span></td>
      <td>${esc(r.appointmentDate)}</td>
      <td><div class="actions">
        <button class="btn secondary small" onclick="viewRepairSheet('${r.id}')">明細</button>
        ${isAdmin() ? `<button class="btn secondary small" onclick="openRepairSheetForm('${r.id}')">編輯</button>
        <button class="btn danger small" onclick="deleteDoc('repair-sheets','${r.id}','確定刪除此維修單？')">刪除</button>` : ''}
      </div></td>
    </tr>`).join('')}</tbody></table>`;
}
function viewRepairManage() {
  const list = data('repairSheets').filter(matchSearch);
  const head = `<div class="toolbar"><h2>維修單管理</h2>
    <input type="search" placeholder="搜尋…" value="${esc(searchText)}"
      oninput="searchText=this.value;renderTab(true)">
    <button class="btn" onclick="openRepairSheetForm()">新增維修</button>
    </div>`;
  return head + (list.length ? repairSheetTable(list) : '<div class="empty">尚無維修單</div>');
}
function viewRepairSheet(id) {
  const r = data('repairSheets').find(x => x.id === id);
  if (!r) return;
  openModal(`<h3>維修單 ${esc(r.number)}</h3>
    <p>維修單號：${esc(r.number)}<br>
    帳號：${esc(r.username)}　姓名：${esc(r.name || r.customerName)}<br>
    送修設備：${esc(r.device)}　機器序號：${esc(r.serialNumber)}<br>
    地址：${esc(r.address)}<br>
    電子信箱：${r.email ? `<a href="mailto:${esc(r.email)}">${esc(r.email)}</a>` : ''}<br>
    公司名稱：${esc(r.company)}　公司電話：${esc(r.companyPhone)}<br>
    預約送修日期：${esc(r.appointmentDate)}<br>
    Line ID：${esc(r.lineId)}<br>
    送修主旨：${esc(r.subject)}<br>
    送修內容：${esc(r.repairContent)}<br>
    狀態：<span class="badge">${esc(repairSheetStatus(r.status))}</span></p>
    ${(r.screenshots || []).length ? `<h4>問題截圖</h4>
      <div class="shot-grid">${r.screenshots.map(x => thumb(x, 'shot')).join('')}</div>` : ''}
    <div class="foot"><button class="btn" onclick="closeModal()">關閉</button></div>`);
}
function viewRepair(id) {
  const r = data('repairs').find(x => x.id === id);
  if (!r) return;
  const tax = repairTotalClient(r) - Math.round(repairTotalClient(r) / 1.05);
  openModal(`<h3>維修工單 ${esc(r.number)}</h3>
    <p>帳號：${esc(r.username)}　姓名：${esc(r.customerName)}　電話：${esc(r.phone)}<br>
    送修設備：${esc(r.device)}　機器序號：${esc(r.serialNumber)}<br>
    地址：${esc(r.address)}<br>
    電子信箱：${r.email ? `<a href="mailto:${esc(r.email)}">${esc(r.email)}</a>` : ''}<br>
    公司名稱：${esc(r.company)}　公司電話：${esc(r.companyPhone)}<br>
    預約送修日期：${esc(r.appointmentDate)}<br>
    送修主旨：${esc(r.subject)}<br>
    送修內容：${esc(r.repairContent || r.issue)}<br>
    隨附配件：${esc(r.accessories)}<br>
    狀態：<span class="badge">${esc(r.status)}</span>　預計完成日：${esc(r.dueDate)}<br>
    備註：${esc(r.note)}</p>
    ${(r.screenshots || []).length ? `<h4>問題截圖</h4>
      <div class="shot-grid">${r.screenshots.map(s => thumb(s, 'shot')).join('')}</div>` : ''}
    <h4>使用零件</h4>
    ${(r.items || []).length ? `<table><thead><tr><th>圖片</th><th>零件</th><th>數量</th><th>金額</th></tr></thead>
      <tbody>${r.items.map(i => `<tr><td>${thumb(i.image)}</td><td>${esc(i.brand)} ${esc(i.name)}</td>
      <td>${i.quantity}</td><td>${money(i.price * i.quantity)}</td></tr>`).join('')}</tbody></table>`
      : '<p>未使用零件</p>'}
    <p>工資：${money(r.labor)}　訂金：${money(r.deposit)}　稅金 5%：${money(tax)}<br>
    已收：${money(r.paid)}　未收餘額：${money(Math.max(0, repairTotalClient(r) - (Number(r.paid) || 0)))}</p>
    <div class="total-box"><span>總金額（含稅金 5%）</span><span class="amt">${money(repairTotalClient(r))}</span></div>
    <div class="foot"><button class="btn secondary" onclick="copyRepair('${r.id}')">複製工單摘要</button>
    <button class="btn" onclick="closeModal()">關閉</button></div>`);
}
function copyRepair(id) {
  const r = data('repairs').find(x => x.id === id);
  const text = `維修單號：${r.number}\n客戶：${r.customerName}\n設備：${r.device}\n狀態：${r.status}\n總金額（含稅金 5%）：${money(repairTotalClient(r))}`;
  navigator.clipboard && navigator.clipboard.writeText(text);
  toast('工單摘要已複製');
}
/* 明細零件列（工單/進貨/銷貨共用） */
/* 進貨表單 ID 顯示：ID 為 0 不顯示、只顯示名稱；ID 大於 0 顯示「ID - 名稱」 */
function purchaseIdLabel(id, name) {
  const n = Number(id);
  return Number.isFinite(n) && n > 0 ? `${n} - ${esc(name)}` : esc(name);
}
/* 新增進貨單明細零件篩選：只依供應商篩選（未選顯示全部） */
function purchasePartMatches(p) {
  const supplierId = val('pu-supplier');
  if (supplierId && p.supplierId !== supplierId) return false;
  return true;
}
function purchasePartOptions(selectedId = '') {
  return data('parts')
    // 已選零件即使不符合目前篩選也保留選項，避免篩選改變時遺失
    .filter(p => p.id === selectedId || purchasePartMatches(p))
    .map(p => `<option value="${p.id}"${p.id === selectedId ? ' selected' : ''}>${purchaseIdLabel(p.partId, p.name)}</option>`)
    .join('');
}
function refreshPurchasePartOptions() {
  document.querySelectorAll('.item-row[data-purchase="1"]').forEach(row => {
    const n = row.id.replace('item-row-', '');
    const sel = document.getElementById('item-part-' + n);
    if (!sel) return;
    const selectedId = sel.value;
    sel.innerHTML = `<option value="">請選擇零件</option>${purchasePartOptions(selectedId)}`;
    sel.value = selectedId;
  });
}
/* 維修工單選零件搜尋：搜尋框（名稱／分類／廠牌）與分類／子分類下拉
 * 同時篩選零件下拉選項；先選主分類，再選子分類（每一列各自篩選） */
function repairPartMatches(p, keyword, mainId = '', childId = '') {
  if (mainId || childId) {
    const { main, child, effective } = partCategorySelection(p);
    if (mainId && (!main || main.id !== mainId)) return false;
    if (childId) {
      const ids = categorySubtreeIds(childId);
      const hit = (child && ids.has(child.id)) ||
        (effective && ids.has(effective.id));
      if (!hit) return false;
    }
  }
  const kw = String(keyword || '').trim().toLowerCase();
  if (!kw) return true;
  const brand = partBrandInfo(p);
  const haystack = [
    p.name, p.category, p.mainCategory, p.childCategory,
    partCategoryLabel(p), p.brand, brand ? brand.name : ''
  ].join(' ').toLowerCase();
  return kw.split(/\s+/).every(word => haystack.includes(word));
}
function repairPartOptions(keyword = '', selectedId = '', mainId = '', childId = '') {
  return data('parts')
    // 已選零件即使不符合目前篩選也保留選項，避免篩選改變時遺失已選零件
    .filter(p => p.id === selectedId || repairPartMatches(p, keyword, mainId, childId))
    .map(p => `<option value="${p.id}"${p.id === selectedId ? ' selected' : ''}>${esc(partCategoryLabel(p) || p.category)}｜${esc(p.brand)} ${esc(p.name)}（庫存 ${p.quantity}）</option>`)
    .join('');
}
function filterRepairPartOptions(n) {
  const sel = document.getElementById('item-part-' + n);
  if (!sel) return;
  const selectedId = sel.value;
  sel.innerHTML = `<option value="">請選擇零件</option>${repairPartOptions(
    val('item-search-' + n), selectedId,
    val('item-maincat-' + n), val('item-subcat-' + n))}`;
  sel.value = selectedId;
}
/* 主分類改變時刷新該列子分類下拉（無主分類／無子分類時停用），再重新篩選 */
function onRepairMainCategoryChange(n) {
  const mainId = val('item-maincat-' + n);
  const subSel = document.getElementById('item-subcat-' + n);
  if (subSel) {
    const subs = subCategoriesOf(mainId);
    subSel.innerHTML = '<option value="">全部子分類</option>' +
      subs.map(({ cat: c, depth }) =>
        `<option value="${c.id}">${esc(categoryIndentLabel(c.name, depth - 1))}</option>`).join('');
    subSel.disabled = !mainId || !subs.length;
  }
  filterRepairPartOptions(n);
}
let itemRowSeq = 0;
function itemRowHtml(priceLabel, isPurchase = false, isRepair = false, preset = null, isSale = false) {
  const n = ++itemRowSeq;
  const options = isPurchase
    ? purchasePartOptions(preset ? preset.partId : '')
    : isRepair
      ? repairPartOptions()
      : data('parts').map(p =>
          `<option value="${p.id}">${esc(p.category)}｜${esc(p.brand)} ${esc(p.name)}（庫存 ${p.quantity}）</option>`
        ).join('');
  return `<div class="item-row" id="item-row-${n}"${isPurchase ? ' data-purchase="1"' : ''}${isRepair ? ' data-repair="1"' : ''}${isSale ? ' data-sale="1"' : ''}${preset && preset.showPreview ? ' data-preview="1"' : ''}>
    <div class="grid">
      <div><label>從零件庫存選零件</label>
        ${isRepair ? `<div class="repair-part-filters">
          <input id="item-search-${n}" class="repair-part-search" type="search" placeholder="搜尋零件名稱／分類／廠牌…" oninput="filterRepairPartOptions(${n})">
          <select id="item-maincat-${n}" title="主分類" onchange="onRepairMainCategoryChange(${n})">
            <option value="">全部主分類</option>${mainCategories().map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}
          </select>
          <select id="item-subcat-${n}" title="子分類" onchange="filterRepairPartOptions(${n})" disabled>
            <option value="">全部子分類</option>
          </select>
        </div>` : ''}
        <select id="item-part-${n}" onchange="onItemPartChange(${n})">
          <option value="">請選擇零件</option>${options}</select></div>
      <div><label>數量</label><input id="item-qty-${n}" type="number" min="1" value="${preset && preset.quantity != null ? esc(preset.quantity) : 1}" oninput="updateRepairTotal()"></div>
      <div><label>${priceLabel}</label><input id="item-price-${n}" type="number" min="0" value="${preset && preset.price != null ? esc(preset.price) : ''}" oninput="updateRepairTotal()"></div>
      ${(isPurchase && !(preset && preset.allowRemove)) ? '' : `<button type="button" class="btn danger small" onclick="document.getElementById('item-row-${n}').remove();updateRepairTotal()">移除</button>`}
    </div>
    <div class="part-info" id="item-info-${n}"></div>
    ${(isPurchase || isRepair || isSale) ? '' : imageField('item-image-' + n, '零件圖片上傳與預覽', '')}
  </div>`;
}
function onItemPartChange(n) {
  const p = data('parts').find(x => x.id === val('item-part-' + n));
  const info = document.getElementById('item-info-' + n);
  if (!p) { info.innerHTML = ''; return; }
  document.getElementById('item-price-' + n).value = p.price;
  const row = document.getElementById('item-row-' + n);
  const isPurchase = !!(row && row.dataset && row.dataset.purchase);
  const isRepair = !!(row && row.dataset && row.dataset.repair);
  const isSale = !!(row && row.dataset && row.dataset.sale);
  const displayName = isPurchase ? purchaseIdLabel(p.partId, p.name) : esc(p.name);
  // 進貨明細資訊：供應商ID／零件ID 為 0 不顯示（purchaseIdLabel 處理），
  // 庫存數量／金額為 0 亦不顯示，避免提示文字出現 0
  const supplier = isPurchase ? data('suppliers').find(s => s.id === p.supplierId) : null;
  const segments = [`庫存名稱：${displayName}`];
  if (supplier) segments.push(`供應商：${purchaseIdLabel(supplier.companyId, supplier.company)}`);
  if (!isPurchase || Number(p.quantity) > 0) segments.push(`庫存數量：${p.quantity}`);
  if (!isPurchase || Number(p.price) > 0) segments.push(`庫存金額：${money(p.price)}`);
  // 維修工單與編輯未進貨單選零件後顯示零件預覽圖（縮圖可點放大，無圖顯示預設「無圖」），不恢復圖片上傳
  const showPreview = isRepair || !!(row && row.dataset && row.dataset.preview);
  const preview = showPreview
    ? (p.image ? thumb(p.image, 'repair-part-preview') : '<span class="thumb repair-part-preview empty">無圖</span>')
    : (isPurchase || isSale) ? '' : thumb(p.image);
  info.innerHTML = `${preview}<span>${segments.join('　')}</span>`;
  if (!isPurchase && !isRepair && !isSale && p.image) {
    document.getElementById('item-image-' + n).value = p.image;
    const prev = document.getElementById('item-image-' + n + '-preview');
    prev.src = p.image; prev.style.display = 'block';
  }
  updateRepairTotal();
}
function collectItems() {
  const items = [];
  document.querySelectorAll('.item-row').forEach(row => {
    const n = row.id.replace('item-row-', '');
    const partId = val('item-part-' + n);
    if (!partId) return;
    items.push({
      partId, quantity: numVal('item-qty-' + n),
      price: val('item-price-' + n) === '' ? null : numVal('item-price-' + n),
      image: (row.dataset && row.dataset.sale) ? '' : val('item-image-' + n)
    });
  });
  return items;
}
function updateRepairTotal() {
  const box = document.getElementById('repair-total');
  if (!box) return;
  const partsAmt = collectItems().reduce((s, i) => {
    const p = data('parts').find(x => x.id === i.partId);
    return s + (i.price == null ? (p ? Number(p.price) : 0) : i.price) * i.quantity;
  }, 0);
  const total = Math.round((partsAmt + numVal('rp-labor') + numVal('rp-deposit')) * 1.05);
  box.textContent = money(total);
}
function openRepairForm() {
  itemRowSeq = 0;
  const customers = data('customers').map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  openModal(`<h3>新增維修工單</h3>
    <label>維修單號</label>
    <input class="readonly" value="dr＋10 位隨機數字（建立時由系統自動產生）" readonly>
    <small class="hint">維修單號由系統自動產生，不能編輯與刪除。</small>
    <div class="grid2">
      <div><label>客戶（從客戶清單選）</label><select id="rp-customer"><option value="">手動輸入</option>${customers}</select></div>
      <div><label>客戶名稱</label><input id="rp-customerName"></div>
      <div><label>電話</label><input id="rp-phone"></div>
      <div><label>設備</label><input id="rp-device" placeholder="例如：ASUS 筆電"></div>
    </div>
    <label>故障描述</label><textarea id="rp-issue" rows="2"></textarea>
    <label>隨附配件</label><input id="rp-accessories" placeholder="例如：充電器、滑鼠">
    <div id="item-rows">${itemRowHtml('庫存金額（單價）', false, true)}</div>
    <button type="button" class="btn secondary small" style="margin:6px 0"
      onclick="document.getElementById('item-rows').insertAdjacentHTML('beforeend', itemRowHtml('庫存金額（單價）', false, true))">＋ 加零件</button>
    <div class="grid2">
      <div><label>工資</label><input id="rp-labor" type="number" min="0" value="0" oninput="updateRepairTotal()"></div>
      <div><label>訂金</label><input id="rp-deposit" type="number" min="0" value="0" oninput="updateRepairTotal()"></div>
      <div><label>預計完成日</label><input id="rp-dueDate" type="date"></div>
      <div><label>狀態</label><select id="rp-status">${REPAIR_STATUSES.map(s => `<option>${s}</option>`).join('')}</select></div>
    </div>
    <label>備註</label><input id="rp-note">
    <div class="total-box"><span>總金額（含稅金 5%）</span><span class="amt" id="repair-total">NT$ 0</span></div>
    ${modalFoot('建立工單', 'saveRepair()')}`);
}
async function saveRepair() {
  const j = await submitModal(() => api('/api/repairs', 'POST', {
    customerId: val('rp-customer'), customerName: val('rp-customerName'),
    phone: val('rp-phone'), device: val('rp-device'), issue: val('rp-issue'),
    accessories: val('rp-accessories'), items: collectItems(),
    labor: numVal('rp-labor'), deposit: numVal('rp-deposit'),
    dueDate: val('rp-dueDate'), status: val('rp-status'), note: val('rp-note')
  }), '維修工單已建立，零件已扣庫存');
  if (j && j.item) toast('維修單號：' + j.item.number);
}
/* ---------- 新增維修（獨立維修單，與維修工單無關） ---------- */
let sheetScreenshots = [];
let sheetCustomerId = '';
let sheetSelfCustomer = null; // 權限 1 本人資料（開啟表單直接帶入，不顯示選擇客戶）
function newSheetNumber() {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 10000000000;
  return 'dr' + String(n).padStart(10, '0');
}
function openRepairSheetForm(editId) {
  const existing = editId ? data('repairSheets').find(x => x.id === editId) : null;
  sheetScreenshots = existing ? [...(existing.screenshots || [])] : [];
  sheetCustomerId = existing ? (existing.customerId || '') : '';
  const admin = isAdmin();
  // 權限 1 不顯示「選擇客戶」，開啟表單直接帶入本人 profile 全部資料（不拿其他客戶資料）。
  const selfProfile = S.profile || {};
  sheetSelfCustomer = admin ? null : {
    id: selfProfile.customerId || selfProfile.id || S.user.username,
    username: S.user.username,
    name: selfProfile.name || S.user.username,
    phone: selfProfile.phone || '', address: selfProfile.address || '',
    email: selfProfile.email || '', lineId: selfProfile.lineId || '',
    company: selfProfile.company || '', companyPhone: selfProfile.companyPhone || ''
  };
  const customerList = admin ? [...data('customers')] : [];
  if (!admin) sheetCustomerId = sheetSelfCustomer.id;
  // 編輯時預選已連結客戶；舊單若只有帳號，也依帳號找出對應客戶。
  if (admin && existing && !customerList.some(c => c.id === sheetCustomerId)) {
    const linked = customerList.find(c => existing.username && c.username === existing.username);
    sheetCustomerId = linked ? linked.id : '';
  }
  const customers = customerList
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hant'))
    .map(c => {
      const details = [
        c.username ? '帳號：' + c.username : '',
        (c.phone || c.companyPhone) ? '手機：' + (c.phone || c.companyPhone) : ''
      ].filter(Boolean).join('；');
      return `<option value="${esc(c.id)}" ${sheetCustomerId === c.id ? 'selected' : ''}>${esc(c.name || '未命名客戶')}${details ? '（' + esc(details) + '）' : ''}</option>`;
    }).join('');
  const v = f => esc(existing ? (existing[f] || '') : '');
  // 客戶新增時自動預填本人註冊資料（可再修改）；編輯時以既有維修單資料為準
  const profile = (!admin && !existing) ? (S.profile || {}) : {};
  const pv = f => esc(existing ? (existing[f] || '') : (profile[f] || ''));
  openModal(`<h3>${existing ? '編輯維修單' : '新增維修'}</h3>
    <label>維修單號</label>
    <input id="rs-number" class="readonly" value="${esc(existing ? existing.number : newSheetNumber())}" readonly>
    <small class="hint">維修單號由系統自動產生（dr＋10 位亂數），不能編輯。</small>
    ${admin ? `<div class="customer-picker">
      <label for="rs-customer">選擇客戶</label>
      <select id="rs-customer" onchange="fillSheetCustomerData()" ${customerList.length ? '' : 'disabled'}>
        <option value="">${customerList.length ? '請選擇客戶（選填，也可不選直接手填）' : '尚無客戶資料，請直接手填'}</option>${customers}
      </select>
      <small class="hint">選擇後會自動帶入帳號、姓名、地址、E-mail、Line ID、公司名稱與公司電話，帶入後仍可修改。</small>
    </div>` : ''}
    <label>帳號</label>
    <input id="rs-username" class="${admin ? '' : 'readonly'}"
      value="${esc(existing ? existing.username : (admin ? '' : S.user.username))}"
      ${admin ? 'placeholder="客戶登入帳號（選填）"' : 'readonly'}>
    <div class="grid2">
      <div><label>姓名（必填）</label><input id="rs-name" value="${esc(existing ? (existing.name || existing.customerName || '') : (profile.name || ''))}"></div>
      <div><label>送修設備（必填）</label><input id="rs-device" placeholder="例如：ASUS 筆電" value="${v('device')}"></div>
      <div><label>機器序號</label><input id="rs-serialNumber" value="${v('serialNumber')}"></div>
      <div><label>地址</label><input id="rs-address" value="${pv('address')}"></div>
      <div><label>電子信箱</label><input id="rs-email" type="email" autocomplete="email"
        placeholder="example@mail.com" value="${pv('email')}"></div>
      <div><label>公司名稱</label><input id="rs-company" value="${pv('company')}"></div>
      <div><label>公司電話</label><input id="rs-companyPhone" type="tel" value="${esc(existing ? (existing.companyPhone || '') : (profile.companyPhone || profile.phone || ''))}"></div>
      <div><label>預約送修日期（必填）</label><input id="rs-appointmentDate" type="date" value="${v('appointmentDate')}"></div>
    </div>
    <label>Line ID</label><input id="rs-lineId" placeholder="例如：@example 或個人 Line ID" value="${pv('lineId')}">
    <label>送修主旨（必填）</label><input id="rs-subject" placeholder="例如：開機無畫面" value="${v('subject')}">
    <label>送修內容（必填）</label><textarea id="rs-repairContent" rows="3"
      placeholder="請描述故障情形、發生時間與已嘗試的處理方式">${v('repairContent')}</textarea>
    ${admin && existing ? `<label>狀態</label><select id="rs-status">
      ${['已接收', '處理中', '已完成', '取消'].map(x =>
        `<option ${x === repairSheetStatus(existing.status) ? 'selected' : ''}>${x}</option>`).join('')}</select>` : ''}
    <label>問題截圖與預覽（最多 6 張，可多選）</label>
    <input type="file" accept="image/*" multiple onchange="pickScreenshots(this)">
    <div class="shot-grid" id="rs-shots"></div>
    ${modalFoot(existing ? '儲存' : '送出維修單', `saveRepairSheet('${existing ? existing.id : ''}')`)}`);
  renderSheetShots();
}
// 管理者從下拉選單選擇客戶時帶入資料（帶入後可修改）；未選客戶則保留手填內容。
// 權限 1 無選擇客戶選單，開啟表單直接帶入本人資料。
function fillSheetCustomerData() {
  const selectedId = val('rs-customer');
  const c = data('customers').find(x => x.id === selectedId) || null;
  if (!c) { sheetCustomerId = ''; return; }
  const set = (id, value) => { const e = document.getElementById(id); if (e) e.value = value || ''; };
  sheetCustomerId = c.id;
  set('rs-username', c.username); set('rs-name', c.name); set('rs-address', c.address);
  set('rs-email', c.email); set('rs-lineId', c.lineId); set('rs-company', c.company);
  set('rs-companyPhone', c.companyPhone || c.phone);
}
function renderSheetShots() {
  const box = document.getElementById('rs-shots');
  if (!box) return;
  box.innerHTML = sheetScreenshots.map((x, i) => `
    <div class="shot-item"><img class="thumb shot" src="${esc(x)}" onclick="lightbox(this.src)" alt="">
    <button type="button" class="btn danger small" onclick="removeScreenshot(${i})">移除</button></div>`).join('');
}
function removeScreenshot(i) { sheetScreenshots.splice(i, 1); renderSheetShots(); }
function pickScreenshots(input) {
  const files = [...(input.files || [])];
  files.forEach(file => {
    if (sheetScreenshots.length >= 6) { toast('問題截圖最多上傳 6 張'); return; }
    const img = new Image();
    img.onload = () => {
      const max = 1000;
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      if (sheetScreenshots.length < 6) sheetScreenshots.push(c.toDataURL('image/jpeg', 0.82));
      renderSheetShots();
      URL.revokeObjectURL(img.src);
    };
    img.src = URL.createObjectURL(file);
  });
  input.value = '';
}
async function saveRepairSheet(editId) {
  const email = val('rs-email');
  if (!val('rs-name')) return modalError(new Error('請輸入姓名'));
  if (!val('rs-device')) return modalError(new Error('請輸入送修設備'));
  if (!val('rs-appointmentDate')) return modalError(new Error('請選擇預約送修日期'));
  if (!val('rs-subject')) return modalError(new Error('請輸入送修主旨'));
  if (!val('rs-repairContent')) return modalError(new Error('請輸入送修內容'));
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return modalError(new Error('電子信箱格式不正確，請輸入含 @ 與網域的完整 E-mail'));
  }
  const body = {
    number: val('rs-number'),
    customerId: document.getElementById('rs-customer') ? val('rs-customer') : sheetCustomerId,
    username: val('rs-username'), name: val('rs-name'), device: val('rs-device'),
    serialNumber: val('rs-serialNumber'), address: val('rs-address'), email,
    lineId: val('rs-lineId'),
    company: val('rs-company'), companyPhone: val('rs-companyPhone'),
    appointmentDate: val('rs-appointmentDate'), subject: val('rs-subject'),
    repairContent: val('rs-repairContent'), screenshots: sheetScreenshots,
    status: document.getElementById('rs-status') ? val('rs-status') : undefined
  };
  const j = await submitModal(
    () => api('/api/repair-sheets' + (editId ? '/' + editId : ''), editId ? 'PUT' : 'POST', body),
    editId ? '維修單已更新' : '維修單已接收');
  if (j && j.item) toast('維修單號：' + j.item.number);
}
function openRepairEdit(id) {
  const r = data('repairs').find(x => x.id === id);
  openModal(`<h3>編輯維修工單</h3>
    <label>維修單號</label><input class="readonly" value="${esc(r.number)}" readonly>
    <small class="hint">維修單號不能編輯與刪除。</small>
    <div class="grid2">
      <div><label>客戶名稱</label><input id="rp-customerName" value="${esc(r.customerName)}"></div>
      <div><label>電話</label><input id="rp-phone" value="${esc(r.phone)}"></div>
      <div><label>設備</label><input id="rp-device" value="${esc(r.device)}"></div>
      <div><label>狀態</label><select id="rp-status">${REPAIR_STATUSES.map(s =>
        `<option ${s === r.status ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
      <div><label>工資</label><input id="rp-labor" type="number" min="0" value="${r.labor}"></div>
      <div><label>訂金</label><input id="rp-deposit" type="number" min="0" value="${r.deposit}"></div>
      <div><label>已收金額</label><input id="rp-paid" type="number" min="0" value="${r.paid}"></div>
      <div><label>預計完成日</label><input id="rp-dueDate" type="date" value="${esc(r.dueDate)}"></div>
    </div>
    <label>故障描述</label><textarea id="rp-issue" rows="2">${esc(r.issue)}</textarea>
    <div class="grid2">
      <div><label>帳號</label><input id="rp-username" value="${esc(r.username)}"></div>
      <div><label>機器序號</label><input id="rp-serialNumber" value="${esc(r.serialNumber)}"></div>
      <div><label>地址</label><input id="rp-address" value="${esc(r.address)}"></div>
      <div><label>電子信箱</label><input id="rp-email" type="email" value="${esc(r.email)}"></div>
      <div><label>公司名稱</label><input id="rp-company" value="${esc(r.company)}"></div>
      <div><label>公司電話</label><input id="rp-companyPhone" value="${esc(r.companyPhone)}"></div>
      <div><label>預約送修日期</label><input id="rp-appointmentDate" type="date" value="${esc(r.appointmentDate)}"></div>
      <div><label>送修主旨</label><input id="rp-subject" value="${esc(r.subject)}"></div>
    </div>
    <label>送修內容</label><textarea id="rp-repairContent" rows="2">${esc(r.repairContent)}</textarea>
    ${(r.screenshots || []).length ? `<label>問題截圖</label>
      <div class="shot-grid">${r.screenshots.map(s => thumb(s, 'shot')).join('')}</div>` : ''}
    <label>隨附配件</label><input id="rp-accessories" value="${esc(r.accessories)}">
    <label>備註</label><input id="rp-note" value="${esc(r.note)}">
    <div class="total-box"><span>總金額（含稅金 5%）</span><span class="amt">${money(repairTotalClient(r))}</span></div>
    ${modalFoot('儲存', `saveRepairEdit('${id}')`)}`);
}
async function saveRepairEdit(id) {
  await submitModal(() => api('/api/repairs/' + id, 'PUT', {
    customerName: val('rp-customerName'), phone: val('rp-phone'), device: val('rp-device'),
    status: val('rp-status'), labor: numVal('rp-labor'), deposit: numVal('rp-deposit'),
    paid: numVal('rp-paid'), dueDate: val('rp-dueDate'), issue: val('rp-issue'),
    username: val('rp-username'), serialNumber: val('rp-serialNumber'),
    address: val('rp-address'), email: val('rp-email'), company: val('rp-company'),
    companyPhone: val('rp-companyPhone'), appointmentDate: val('rp-appointmentDate'),
    subject: val('rp-subject'), repairContent: val('rp-repairContent'),
    accessories: val('rp-accessories'), note: val('rp-note')
  }), '工單已更新');
}
async function deleteDoc(seg, id, confirmMsg) {
  if (!confirm(confirmMsg)) return;
  try {
    applyState(await api(`/api/${seg}/${id}`, 'DELETE'));
    if (seg === 'suppliers' && partSupplierFilter === id) {
      partSupplierFilter = ''; partPage = 1;
    }
    // 刪除零件後頁碼夾回有效範圍（例如刪掉最後一頁唯一一筆）
    if (seg === 'parts') clampPartPage();
    // 刪除進貨單後頁碼夾回有效範圍（例如刪掉最後一頁唯一一筆）
    if (seg === 'purchases') clampPurchasePage();
    if (seg === 'sales') clampSalePage();
    renderApp(); toast('已刪除');
  } catch (e) { toast(e.message); }
}

/* ---------- 客戶 ---------- */
function viewCustomers() {
  const list = data('customers').filter(matchSearch);
  return toolbar('客戶', `<button class="btn" onclick="openCustomerForm()">新增客戶</button>`) +
    (list.length ? `<table><thead><tr><th>名稱</th><th>手機號碼</th><th>E-mail</th><th>地址</th><th>公司名稱</th><th>公司電話</th><th>Line ID</th><th>備註</th><th>操作</th></tr></thead>
      <tbody>${list.map(c => `<tr><td><b>${esc(c.name)}</b></td><td>${c.phone ? `<a href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : ''}</td><td>${c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : ''}</td>
      <td>${esc(c.address)}</td><td>${esc(c.company)}</td><td>${esc(c.companyPhone)}</td><td>${esc(c.lineId)}</td><td>${esc(c.note)}</td>
      <td>${isAdmin() ? `<div class="actions">
        <button class="btn secondary small" onclick="openCustomerForm('${c.id}')">編輯</button>
        <button class="btn danger small" onclick="deleteDoc('customers','${c.id}','確定刪除此客戶？')">刪除</button></div>` : ''}</td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">尚無客戶</div>');
}
function openCustomerForm(id) {
  const c = data('customers').find(x => x.id === id) || {};
  openModal(`<h3>${id ? '編輯' : '新增'}客戶</h3>
    <label>客戶名稱</label><input id="cu-name" value="${esc(c.name)}">
    <div class="grid2">
      <div><label>手機號碼</label><input id="cu-phone" type="tel" value="${esc(c.phone)}"></div>
      <div><label>E-mail</label><input id="cu-email" type="email" autocomplete="email" placeholder="example@mail.com" value="${esc(c.email)}"></div>
    </div>
    <label>地址</label><input id="cu-address" value="${esc(c.address)}">
    <div class="grid2">
      <div><label>公司名稱</label><input id="cu-company" value="${esc(c.company)}"></div>
      <div><label>公司電話</label><input id="cu-companyPhone" type="tel" value="${esc(c.companyPhone)}"></div>
    </div>
    <label>Line ID</label><input id="cu-line-id" value="${esc(c.lineId)}">
    <label>備註</label><input id="cu-note" value="${esc(c.note)}">
    ${modalFoot('儲存', `saveCustomer('${id || ''}')`)}`);
}
async function saveCustomer(id) {
  const existing = data('customers').find(x => x.id === id) || {};
  const body = { name: val('cu-name'), phone: val('cu-phone'), email: val('cu-email'),
    address: val('cu-address'), company: val('cu-company'), companyPhone: val('cu-companyPhone'),
    lineId: val('cu-line-id'), username: existing.username || '', note: val('cu-note') };
  if (body.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email)) {
    toast('E-mail 格式不正確，請輸入含 @ 與網域的完整 E-mail');
    return;
  }
  await submitModal(() => api('/api/customers' + (id ? '/' + id : ''), id ? 'PUT' : 'POST', body), '客戶已儲存');
}

/* ---------- 供應商（獨立分頁） ---------- */
function viewSuppliers() {
  const list = data('suppliers').filter(matchSearch);
  return toolbar('供應商', `<button class="btn" onclick="openSupplierForm()">新增供應商</button>`) +
    (list.length ? `<table><thead><tr><th>公司ID</th><th>公司名稱</th><th>公司電話</th><th>手機號碼</th><th>Line ID</th><th>公司地址</th><th>聯絡人</th><th>操作</th></tr></thead>
      <tbody>${list.map(s => `<tr><td>${esc(s.companyId ?? '')}</td><td><b>${esc(s.company)}</b></td><td>${esc(s.companyPhone)}</td>
      <td>${s.mobile ? `<a href="tel:${esc(s.mobile)}">${esc(s.mobile)}</a>` : ''}</td>
      <td>${esc(s.lineId)}</td><td>${esc(s.address)}</td><td>${esc(s.contact)}</td>
      <td>${isAdmin() ? `<div class="actions">
        <button class="btn secondary small" onclick="openSupplierForm('${s.id}')">編輯</button>
        <button class="btn danger small" onclick="deleteDoc('suppliers','${s.id}','確定刪除此供應商？')">刪除</button></div>` : ''}</td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">尚無供應商</div>');
}
function openSupplierForm(id) {
  const s = data('suppliers').find(x => x.id === id) || {};
  openModal(`<h3>${id ? '編輯' : '新增'}供應商</h3>
    <label>公司ID</label>
    <input class="readonly" value="${esc(s.companyId ?? '系統自動產生（從 0 開始）')}" readonly>
    <label>公司名稱</label><input id="sp-company" value="${esc(s.company)}">
    <div class="grid2">
      <div><label>公司電話</label><input id="sp-companyPhone" value="${esc(s.companyPhone)}"></div>
      <div><label>手機號碼</label><input id="sp-mobile" value="${esc(s.mobile)}"></div>
      <div><label>Line ID</label><input id="sp-lineId" value="${esc(s.lineId)}"></div>
      <div><label>聯絡人</label><input id="sp-contact" value="${esc(s.contact)}"></div>
    </div>
    <label>公司地址</label><input id="sp-address" value="${esc(s.address)}">
    <label>備註</label><input id="sp-note" value="${esc(s.note)}">
    ${modalFoot('儲存', `saveSupplier('${id || ''}')`)}`);
}
async function saveSupplier(id) {
  const body = { company: val('sp-company'), companyPhone: val('sp-companyPhone'),
    mobile: val('sp-mobile'), lineId: val('sp-lineId'), address: val('sp-address'),
    contact: val('sp-contact'), note: val('sp-note') };
  await submitModal(() => api('/api/suppliers' + (id ? '/' + id : ''), id ? 'PUT' : 'POST', body), '供應商已儲存');
}

/* ---------- 零件庫存 ---------- */
function categoryById(id) {
  return data('categories').find(c => c.id === id) || null;
}
/* 分類階層：主分類（無上層）與子分類（有上層分類）。
 * orderedCategories 依階層排序（主分類後接其子分類，遞迴），
 * 回傳 [{ cat, depth }]；上層不存在或循環的分類視為主分類不遺失。 */
function orderedCategories() {
  const cats = data('categories');
  const ids = new Set(cats.map(c => c.id));
  const childrenOf = new Map();
  cats.forEach(c => {
    const pid = c.parentId && ids.has(c.parentId) && c.parentId !== c.id
      ? c.parentId : '';
    if (!childrenOf.has(pid)) childrenOf.set(pid, []);
    childrenOf.get(pid).push(c);
  });
  const out = [];
  const seen = new Set();
  const walk = (pid, depth) => {
    (childrenOf.get(pid) || []).forEach(c => {
      if (seen.has(c.id)) return;
      seen.add(c.id);
      out.push({ cat: c, depth });
      walk(c.id, depth + 1);
    });
  };
  walk('', 0);
  cats.forEach(c => { if (!seen.has(c.id)) out.push({ cat: c, depth: 0 }); });
  return out;
}
function categorySubtreeIds(id) {
  const ids = new Set();
  const walk = pid => {
    if (!pid || ids.has(pid)) return;
    ids.add(pid);
    data('categories').filter(c => c.parentId === pid)
      .forEach(c => walk(c.id));
  };
  walk(id);
  return ids;
}
function categoryParentName(cat) {
  const parent = cat && cat.parentId ? categoryById(cat.parentId) : null;
  return parent ? parent.name : '';
}
function categoryIndentLabel(name, depth) {
  return '\u00a0\u00a0\u00a0\u00a0'.repeat(depth) +
    (depth ? '└ ' : '') + name;
}
function brandById(id) {
  return data('brands').find(b => b.id === id) || null;
}
function supplierById(id) {
  return data('suppliers').find(x => x.id === id) || null;
}
function partSupplierInfo(part) {
  // 以內部 id 連結供應商，公司ID（供應商ID）即時取目前編號，
  // 供應商刪除重排後顯示自動同步更新
  return supplierById(part.supplierId);
}
function partBrandInfo(part) {
  const brand = brandById(part.brandId) ||
    data('brands').find(b => b.name === part.brand) || null;
  if (brand) return brand;
  // 舊零件只有廠牌文字、尚無對應廠牌時，仍顯示原廠牌文字與圖片不遺失
  return part.brand ? { id: '', brandId: '', name: part.brand, image: part.brandImage || '' } : null;
}
function partCategoryInfo(part) {
  const cat = categoryById(part.childCategoryId) ||
    categoryById(part.categoryId) ||
    categoryById(part.mainCategoryId) ||
    data('categories').find(c => c.name === part.category) || null;
  if (cat) return cat;
  // 舊零件只有分類文字、尚無對應分類時，仍顯示原分類文字不遺失
  return part.category ? { id: '', categoryId: '', name: part.category, image: '' } : null;
}
/* 主分類＝最上層分類；子分類下拉顯示主分類底下的子分類（含更下層，縮排） */
function categoryRootInfo(cat) {
  if (!cat || !cat.id) return null;
  const seen = new Set();
  let cur = cat;
  while (cur && cur.parentId && !seen.has(cur.id)) {
    seen.add(cur.id);
    cur = categoryById(cur.parentId);
  }
  return cur || cat;
}
function mainCategories() {
  return orderedCategories().filter(({ depth }) => depth === 0)
    .map(({ cat }) => cat);
}
function subCategoriesOf(mainId) {
  if (!mainId) return [];
  const subtree = categorySubtreeIds(mainId);
  return orderedCategories()
    .filter(({ cat, depth }) => depth > 0 && subtree.has(cat.id));
}
/* 零件主／子分類選擇：舊零件只有 categoryId／分類文字時自動對應主／子 */
function partCategorySelection(part) {
  const effective = partCategoryInfo(part);
  if (!effective || !effective.id) {
    return { main: null, child: null, effective: null,
      legacy: part && part.category ? part.category : '' };
  }
  const main = categoryById(part.mainCategoryId) || categoryRootInfo(effective);
  const child = categoryById(part.childCategoryId) ||
    (main && effective.id !== main.id ? effective : null);
  return { main, child, effective, legacy: '' };
}
function partCategoryLabel(part) {
  const { main, child, effective, legacy } = partCategorySelection(part);
  if (legacy) return legacy;
  if (main && child) return `${main.name} / ${child.name}`;
  if (main) return main.name;
  return effective ? effective.name : '';
}
function partCategoryImage(part) {
  const { main, child, effective } = partCategorySelection(part);
  return (child && child.image) || (main && main.image) ||
    (effective && effective.image) || '';
}
function stockWarningHtml(part) {
  const quantity = Number(part && part.quantity) || 0;
  return quantity < 2
    ? `<span class="badge warn">庫存不足（${quantity}）</span>` : '';
}
function changePartsTab(tab) {
  partsTab = ['categories', 'brands', 'filter', 'movements'].includes(tab) ? tab : 'filter';
  renderTab();
}
function filteredOrderedCategories() {
  const keyword = categorySearch.trim().toLowerCase();
  const ordered = orderedCategories();
  if (!keyword) return ordered;
  // 依分類名稱搜尋（主/子分類皆可），保留原階層 depth 顯示縮排
  return ordered.filter(({ cat }) =>
    String(cat.name || '').toLowerCase().includes(keyword));
}
function categoryTotalPages() {
  return Math.max(1, Math.ceil(filteredOrderedCategories().length / CATEGORY_PAGE_SIZE));
}
function clampCategoryPage() {
  categoryPage = Math.min(Math.max(1, Number(categoryPage) || 1), categoryTotalPages());
  return categoryPage;
}
function changeCategoryPage(page) {
  categoryPage = Number(page) || 1;
  clampCategoryPage();
  renderTab();
}
function categoryPaginationHtml(totalPages) {
  if (filteredOrderedCategories().length <= CATEGORY_PAGE_SIZE) return '';
  const pageButtons = Array.from({ length: totalPages }, (_, index) => {
    const page = index + 1;
    const active = page === categoryPage;
    return `<button type="button" class="${active ? 'active' : ''}" ${active ? 'aria-current="page"' : ''}
      aria-label="分類管理第 ${page} 頁" onclick="changeCategoryPage(${page})">${page}</button>`;
  }).join('');
  return `<nav class="pagination" aria-label="分類管理分頁">
    <button type="button" onclick="changeCategoryPage(${categoryPage - 1})" ${categoryPage <= 1 ? 'disabled' : ''}>上一頁</button>
    ${pageButtons}
    <button type="button" onclick="changeCategoryPage(${categoryPage + 1})" ${categoryPage >= totalPages ? 'disabled' : ''}>下一頁</button>
  </nav>`;
}
function brandTotalPages() {
  return Math.max(1, Math.ceil(data('brands').length / BRAND_PAGE_SIZE));
}
function clampBrandPage() {
  brandPage = Math.min(Math.max(1, Number(brandPage) || 1), brandTotalPages());
  return brandPage;
}
function changeBrandPage(page) {
  brandPage = Number(page) || 1;
  clampBrandPage();
  renderTab();
}
function brandPaginationHtml(totalPages) {
  if (data('brands').length <= BRAND_PAGE_SIZE) return '';
  const pageButtons = Array.from({ length: totalPages }, (_, index) => {
    const page = index + 1;
    const active = page === brandPage;
    return `<button type="button" class="${active ? 'active' : ''}" ${active ? 'aria-current="page"' : ''}
      aria-label="廠牌管理第 ${page} 頁" onclick="changeBrandPage(${page})">${page}</button>`;
  }).join('');
  return `<nav class="pagination" aria-label="廠牌管理分頁">
    <button type="button" onclick="changeBrandPage(${brandPage - 1})" ${brandPage <= 1 ? 'disabled' : ''}>上一頁</button>
    ${pageButtons}
    <button type="button" onclick="changeBrandPage(${brandPage + 1})" ${brandPage >= totalPages ? 'disabled' : ''}>下一頁</button>
  </nav>`;
}
/* 零件分類篩選清單：分類／供應商篩選與搜尋同時生效；
 * 排序從最新到最舊（依建立時間新到舊，無建立時間以建立順序反序） */
function filteredParts() {
  return data('parts')
    .map((part, index) => ({ part, index }))
    .filter(({ part }) => {
    const cat = partCategoryInfo(part);
    const brand = partBrandInfo(part);
    const supplier = partSupplierInfo(part);
    if (partCategoryFilter === '__none__' && cat) return false;
    // 選主分類時包含其子分類零件；選子分類只顯示該子分類零件
    if (partCategoryFilter && partCategoryFilter !== '__none__') {
      const filterCat = categoryById(partCategoryFilter);
      if (!cat || !filterCat) return false;
      const matches = filterCat.parentId
        ? cat.id === filterCat.id
        : categorySubtreeIds(partCategoryFilter).has(cat.id);
      if (!matches) return false;
    }
    if (partSupplierFilter === '__none__' && supplier) return false;
    if (partSupplierFilter && partSupplierFilter !== '__none__' &&
        (!supplier || supplier.id !== partSupplierFilter)) return false;
    return matchSearch({
      ...part,
      partCode: part.partId ?? '',
      categoryName: cat ? cat.name : '',
      mainCategoryName: partCategorySelection(part).main
        ? partCategorySelection(part).main.name : '',
      childCategoryName: partCategorySelection(part).child
        ? partCategorySelection(part).child.name : '',
      categoryLabel: partCategoryLabel(part),
      categoryParentName: cat ? categoryParentName(cat) : '',
      categoryCode: cat ? cat.categoryId : '',
      brandName: brand ? brand.name : '',
      brandCode: brand ? brand.brandId : '',
      supplierName: supplier ? supplier.company : '',
      supplierCode: supplier ? supplier.companyId : ''
    });
    })
    .sort((a, b) => {
      const timeA = Date.parse(a.part.createdAt || '');
      const timeB = Date.parse(b.part.createdAt || '');
      const hasA = Number.isFinite(timeA);
      const hasB = Number.isFinite(timeB);
      if (hasA && hasB && timeA !== timeB) return timeB - timeA;
      if (hasA !== hasB) return hasA ? -1 : 1;
      return b.index - a.index;
    })
    .map(({ part }) => part);
}
function partTotalPages() {
  return Math.max(1, Math.ceil(filteredParts().length / PART_PAGE_SIZE));
}
function clampPartPage() {
  partPage = Math.min(Math.max(1, Number(partPage) || 1), partTotalPages());
  return partPage;
}
function changePartPage(page) {
  partPage = Number(page) || 1;
  clampPartPage();
  renderTab();
}
function partPaginationHtml(totalPages, totalCount) {
  if (totalCount <= PART_PAGE_SIZE) return '';
  const pageButtons = Array.from({ length: totalPages }, (_, index) => {
    const page = index + 1;
    const active = page === partPage;
    return `<button type="button" class="${active ? 'active' : ''}" ${active ? 'aria-current="page"' : ''}
      aria-label="零件分類篩選第 ${page} 頁" onclick="changePartPage(${page})">${page}</button>`;
  }).join('');
  return `<nav class="pagination" aria-label="零件分類篩選分頁">
    <button type="button" onclick="changePartPage(${partPage - 1})" ${partPage <= 1 ? 'disabled' : ''}>上一頁</button>
    ${pageButtons}
    <button type="button" onclick="changePartPage(${partPage + 1})" ${partPage >= totalPages ? 'disabled' : ''}>下一頁</button>
  </nav>`;
}
function viewParts() {
  const categories = data('categories');
  const brands = data('brands');
  const suppliers = data('suppliers');
  const list = filteredParts();
  // 目前篩選/搜尋結果中有任一零件庫存低於 2，才顯示整個庫存警示欄位
  const showStockWarning = list.some(part => (Number(part.quantity) || 0) < 2);
  const totalPartPages = partTotalPages();
  clampPartPage();
  const pagedParts = list.slice(
    (partPage - 1) * PART_PAGE_SIZE,
    partPage * PART_PAGE_SIZE);
  const partPagination = partPaginationHtml(totalPartPages, list.length);
  const moves = (S.data.stockMovements || []).slice(-20).reverse();
  const totalCategoryPages = categoryTotalPages();
  clampCategoryPage();
  const orderedCats = filteredOrderedCategories();
  const pagedCategories = orderedCats.slice(
    (categoryPage - 1) * CATEGORY_PAGE_SIZE,
    categoryPage * CATEGORY_PAGE_SIZE);
  const categoryPagination = categoryPaginationHtml(totalCategoryPages);
  const categoryRows = pagedCategories.map(({ cat: c, depth }) => {
    return `<tr><td>${thumb(c.image)}</td>
      <td style="padding-left:${12 + depth * 28}px">${depth ? '└ ' : ''}<b>${esc(c.name)}</b>
        <span class="badge">${depth ? '子分類' : '主分類'}</span></td>
      <td>${isAdmin() ? `<div class="actions">
        <button class="btn secondary small" onclick="openCategoryForm('', '${c.id}')">新增子分類</button>
        <button class="btn secondary small" onclick="openCategoryForm('${c.id}')">編輯</button>
        <button class="btn danger small" onclick="deleteCategory('${c.id}','${esc(c.name)}')">刪除</button></div>` : ''}</td></tr>`;
  }).join('');
  const totalBrandPages = brandTotalPages();
  clampBrandPage();
  const pagedBrands = brands.slice(
    (brandPage - 1) * BRAND_PAGE_SIZE,
    brandPage * BRAND_PAGE_SIZE);
  const brandPagination = brandPaginationHtml(totalBrandPages);
  const brandRows = pagedBrands.map(b => {
    return `<tr><td>${thumb(b.image)}</td><td>${esc(b.brandId)}</td>
      <td><b>${esc(b.name)}</b></td>
      <td>${isAdmin() ? `<div class="actions">
        <button class="btn secondary small" onclick="openBrandForm('${b.id}')">編輯</button>
        <button class="btn danger small" onclick="deleteBrand('${b.id}','${esc(b.name)}')">刪除</button></div>` : ''}</td></tr>`;
  }).join('');
  const tabButtons = isAdmin()
    ? (partsTab === 'categories'
        ? '<button class="btn secondary" onclick="openCategoryForm()">新增分類</button>'
        : partsTab === 'brands'
          ? '<button class="btn secondary" onclick="openBrandForm()">新增廠牌</button>'
          : partsTab === 'filter'
            ? '<button class="btn" onclick="openPartForm()">新增零件</button>'
            : '')
    : '<span class="badge">只能查看</span>';
  return `<div class="toolbar"><h2>零件庫存</h2>
      ${partsTab === 'filter' ? `<input type="search" placeholder="搜尋…" value="${esc(searchText)}"
        oninput="searchText=this.value;partPage=1;renderTab(true)">` : ''}
      ${tabButtons}</div>
    <div class="segmented" role="group" aria-label="零件庫存分頁">
      <button class="${partsTab === 'categories' ? 'active' : ''}" aria-pressed="${partsTab === 'categories'}"
        onclick="changePartsTab('categories')">分類管理</button>
      <button class="${partsTab === 'brands' ? 'active' : ''}" aria-pressed="${partsTab === 'brands'}"
        onclick="changePartsTab('brands')">廠牌管理</button>
      <button class="${partsTab === 'filter' ? 'active' : ''}" aria-pressed="${partsTab === 'filter'}"
        onclick="changePartsTab('filter')">零件分類篩選</button>
      <button class="${partsTab === 'movements' ? 'active' : ''}" aria-pressed="${partsTab === 'movements'}"
        onclick="changePartsTab('movements')">庫存異動紀錄</button>
    </div>
    <div id="parts-categories-panel" ${partsTab === 'categories' ? '' : 'hidden'}>
      <div class="section">
        <div class="category-head">
          <h3>分類管理</h3>
          <label class="category-search">
            <input type="search" placeholder="搜尋分類名稱…" aria-label="分類搜尋"
              value="${esc(categorySearch)}"
              oninput="categorySearch=this.value;categoryPage=1;renderTab(true)">
          </label>
        </div>
        ${!categories.length ? '<div class="empty">尚無分類，請按「新增分類」建立</div>'
          : orderedCats.length ? `<table><thead><tr><th>分類圖片</th><th>分類名稱</th>
          <th>操作</th></tr></thead><tbody>${categoryRows}</tbody></table>${categoryPagination}`
          : '<div class="empty">查無符合的分類</div>'}
      </div>
    </div>
    <div id="parts-brands-panel" ${partsTab === 'brands' ? '' : 'hidden'}>
      <div class="section">
        <h3>廠牌管理</h3>
        ${brands.length ? `<table><thead><tr><th>廠牌圖片</th><th>廠牌ID</th><th>廠牌名稱</th>
          <th>操作</th></tr></thead><tbody>${brandRows}</tbody></table>${brandPagination}`
          : '<div class="empty">尚無廠牌，請按「新增廠牌」建立</div>'}
      </div>
    </div>
    <div id="parts-filter-panel" ${partsTab === 'filter' ? '' : 'hidden'}>` +
    `<div class="toolbar">
      <label>零件分類篩選</label>
      <select style="max-width:280px" onchange="partCategoryFilter=this.value;partPage=1;renderTab()">
        <option value="" ${!partCategoryFilter ? 'selected' : ''}>全部分類</option>
        ${orderedCategories().map(({ cat: c, depth }) => `<option value="${c.id}" ${partCategoryFilter === c.id ? 'selected' : ''}>${esc(categoryIndentLabel(c.name, depth))}</option>`).join('')}
      </select>
      <label>供應商分類篩選</label>
      <select style="max-width:280px" onchange="partSupplierFilter=this.value;partPage=1;renderTab()">
        <option value="" ${!partSupplierFilter ? 'selected' : ''}>全部供應商</option>
        ${suppliers.map(s => `<option value="${s.id}" ${partSupplierFilter === s.id ? 'selected' : ''}>${esc(s.company)}</option>`).join('')}
      </select>
    </div>` +
    (list.length ? `<div class="table-wrap"><table><thead><tr><th>零件圖示</th><th>零件分類</th><th>子分類</th>
      <th>廠牌圖示</th><th>廠牌名稱</th><th>零件名稱</th>
      <th>供應商名稱</th><th>零件單價</th>${showStockWarning ? '<th>庫存警示</th>' : ''}<th>操作</th></tr></thead>
      <tbody>${pagedParts.map(part => {
        const brand = partBrandInfo(part);
        const supplier = partSupplierInfo(part);
        const { main, child, legacy } = partCategorySelection(part);
        return `<tr>
      <td>${thumb(part.image)}</td>
      <td>${esc(main ? main.name : legacy)}</td>
      <td>${esc(child ? child.name : '')}</td>
      <td>${brand ? thumb(brand.image, 'brand-icon') : ''}</td>
      <td>${brand ? esc(brand.name) : ''}</td><td><b>${esc(part.name)}</b></td>
      <td>${supplier ? esc(supplier.company) : ''}</td>
      <td>${money(part.price)}</td>
      ${showStockWarning ? `<td>${stockWarningHtml(part)}</td>` : ''}
      <td>${isAdmin() ? `<div class="actions">
        <button class="btn secondary small" onclick="openPartForm('${part.id}')">編輯</button>
        <button class="btn danger small" onclick="deleteDoc('parts','${part.id}','確定刪除此零件？')">刪除</button></div>` : ''}</td></tr>`;
      }).join('')}
      </tbody></table></div>${partPagination}` : '<div class="empty">尚無零件</div>') +
    `</div>
    <div id="parts-movements-panel" ${partsTab === 'movements' ? '' : 'hidden'}>
    <div class="section">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
        <h3>庫存異動紀錄</h3>
        ${isAdmin() ? `<button class="btn danger small" onclick="clearStockMovements()" ${moves.length ? '' : 'disabled'}>清除紀錄</button>` : ''}
      </div>
      ${moves.length ? `<table><thead><tr><th>時間</th><th>零件</th><th>異動</th><th>結存</th><th>原因</th></tr></thead>
      <tbody>${moves.map(m => `<tr><td>${esc((m.createdAt || '').slice(0, 16).replace('T', ' '))}</td>
      <td>${esc(m.partName)}</td><td>${m.delta > 0 ? '+' : ''}${m.delta}</td><td>${m.balance}</td>
      <td>${esc(m.reason)}</td></tr>`).join('')}</tbody></table>`
      : '<div class="empty">無庫存異動紀錄</div>'}
    </div>
    </div>`;
}
async function clearStockMovements() {
  if (!confirm('確定清除全部庫存異動紀錄？\n只清除異動紀錄，不會影響零件庫存數量。')) return;
  try {
    applyState(await api('/api/stock-movements', 'DELETE'));
    renderApp(); toast('庫存異動紀錄已清除');
  } catch (e) { toast(e.message); }
}
/* 子分類ID 唯讀顯示：選上層分類（子分類）時顯示現有編號或自動產生提示，
 * 無上層（主分類）顯示 —。實際編號由伺服器自動產生。 */
function updateCategorySubIdField() {
  const sel = document.getElementById('cat-parentId');
  const input = document.getElementById('cat-subCategoryId');
  if (!sel || !input) return;
  input.value = sel.value
    ? (input.dataset.current || '系統自動產生（從 0 開始）')
    : '—（主分類）';
}
function openCategoryForm(id, presetParentId) {
  const c = data('categories').find(x => x.id === id) || {};
  // 從操作欄「新增子分類」開啟時，自動預選該分類為上層分類
  const selectedParentId = c.parentId || presetParentId || '';
  // 上層分類不能選自己或自己的子分類，避免循環
  const excluded = id ? categorySubtreeIds(id) : new Set();
  const parentOptions = orderedCategories()
    .filter(({ cat }) => !excluded.has(cat.id))
    .map(({ cat, depth }) => `<option value="${cat.id}" ${selectedParentId === cat.id ? 'selected' : ''}>${esc(categoryIndentLabel(cat.name, depth))}</option>`)
    .join('');
  openModal(`<h3>${id ? '編輯' : presetParentId ? '新增子分類' : '新增分類'}</h3>
    <label>分類ID</label>
    <input class="readonly" value="${esc(c.categoryId ?? '系統自動產生（從 0 開始）')}" readonly>
    <label>子分類ID</label>
    <input class="readonly" id="cat-subCategoryId" data-current="${esc(c.subCategoryId ?? '')}"
      value="${esc(c.subCategoryId ?? (selectedParentId ? '系統自動產生（從 0 開始）' : '—（主分類）'))}" readonly>
    <label>分類名稱（必填，不可重複）</label>
    <input id="cat-name" value="${esc(c.name)}" placeholder="例如：SSD、記憶體">
    <label>上層分類</label>
    <select id="cat-parentId" onchange="updateCategorySubIdField()">
      <option value="" ${!selectedParentId ? 'selected' : ''}>無上層（主分類）</option>
      ${parentOptions}
    </select>
    <small class="hint">選其他分類時，本分類會成為其子分類；不能選自己或自己的子分類。</small>
    ${imageField('cat-image', '分類圖片上傳與預覽', c.image)}
    ${modalFoot('儲存', `saveCategory('${id || ''}')`)}`);
}
async function saveCategory(id) {
  const body = { name: val('cat-name'), image: val('cat-image'),
    parentId: val('cat-parentId') };
  if (!body.name) return modalError(new Error('請輸入分類名稱'));
  const saved = await submitModal(
    () => api('/api/categories' + (id ? '/' + id : ''), id ? 'PUT' : 'POST', body),
    '分類已儲存');
  if (saved) {
    // 跳到儲存分類在階層清單所在頁（子分類會排在上層分類下方）
    const idx = saved.item
      ? filteredOrderedCategories().findIndex(({ cat }) => cat.id === saved.item.id)
      : -1;
    categoryPage = idx >= 0
      ? Math.floor(idx / CATEGORY_PAGE_SIZE) + 1 : categoryPage;
    clampCategoryPage();
    renderTab();
  }
}
async function deleteCategory(id, name) {
  if (!confirm(`確定刪除分類「${name}」？\n若有子分類或零件使用此分類，系統會阻止刪除。`)) return;
  try {
    applyState(await api('/api/categories/' + id, 'DELETE'));
    if (partCategoryFilter === id) { partCategoryFilter = ''; partPage = 1; }
    clampCategoryPage();
    renderApp(); toast('分類已刪除');
  } catch (e) { toast(e.message); }
}
function openBrandForm(id) {
  const b = data('brands').find(x => x.id === id) || {};
  openModal(`<h3>${id ? '編輯' : '新增'}廠牌</h3>
    <label>廠牌ID</label>
    <input class="readonly" value="${esc(b.brandId ?? '系統自動產生（從 0 開始）')}" readonly>
    <label>廠牌名稱（必填，不可重複）</label>
    <input id="br-name" value="${esc(b.name)}" placeholder="例如：Samsung、Kingston">
    ${imageField('br-image', '廠牌圖片上傳與預覽', b.image)}
    ${modalFoot('儲存', `saveBrand('${id || ''}')`)}`);
}
async function saveBrand(id) {
  const body = { name: val('br-name'), image: val('br-image') };
  if (!body.name) return modalError(new Error('請輸入廠牌名稱'));
  const saved = await submitModal(
    () => api('/api/brands' + (id ? '/' + id : ''), id ? 'PUT' : 'POST', body),
    '廠牌已儲存');
  if (saved) {
    // 新增廠牌後跳到最後一頁顯示新廠牌；編輯則維持目前頁並確保不超出範圍
    brandPage = id ? brandPage : brandTotalPages();
    clampBrandPage();
    renderTab();
  }
}
async function deleteBrand(id, name) {
  if (!confirm(`確定刪除廠牌「${name}」？\n若有零件使用此廠牌，系統會阻止刪除。`)) return;
  try {
    applyState(await api('/api/brands/' + id, 'DELETE'));
    clampBrandPage();
    renderApp(); toast('廠牌已刪除');
  } catch (e) { toast(e.message); }
}
function updatePartBrandPreview() {
  const sel = document.getElementById('pt-brandId');
  const img = document.getElementById('pt-brand-preview');
  if (!sel || !img) return;
  const brand = brandById(sel.value);
  if (brand && brand.image) { img.src = brand.image; img.style.display = 'block'; }
  else { img.src = ''; img.style.display = 'none'; }
}
function partSubCategoryOptionsHtml(mainId, selectedChildId) {
  const subs = subCategoriesOf(mainId);
  return `<option value="" ${!selectedChildId ? 'selected' : ''}>不選子分類</option>` +
    subs.map(({ cat: c, depth }) =>
      `<option value="${c.id}" ${selectedChildId === c.id ? 'selected' : ''}>${esc(categoryIndentLabel(c.name, depth - 1))}</option>`).join('');
}
function updatePartCategoryPreview() {
  const mainSel = document.getElementById('pt-mainCategoryId');
  const subSel = document.getElementById('pt-childCategoryId');
  const img = document.getElementById('pt-category-preview');
  if (!img) return;
  const cat = (subSel && categoryById(subSel.value)) ||
    (mainSel && categoryById(mainSel.value)) || null;
  if (cat && cat.image) { img.src = cat.image; img.style.display = 'block'; }
  else { img.src = ''; img.style.display = 'none'; }
}
/* 先選主分類，再依主分類刷新零件子分類下拉；無子分類可不選 */
function refreshPartSubCategories() {
  const mainSel = document.getElementById('pt-mainCategoryId');
  const subSel = document.getElementById('pt-childCategoryId');
  const hint = document.getElementById('pt-subcategory-hint');
  if (!mainSel || !subSel) return;
  const mainId = mainSel.value.startsWith('legacy:') ? '' : mainSel.value;
  const subs = subCategoriesOf(mainId);
  subSel.innerHTML = partSubCategoryOptionsHtml(mainId, '');
  subSel.disabled = !mainId || !subs.length;
  if (hint) {
    hint.textContent = !mainId
      ? '先選主分類，再選零件子分類。'
      : subs.length
        ? '子分類可不選，只選主分類也可以。'
        : '此主分類尚無子分類，可不選。';
  }
  updatePartCategoryPreview();
}
function openPartForm(id) {
  const p = data('parts').find(x => x.id === id) || {};
  const currentSupplier = partSupplierInfo(p);
  const suppliers = data('suppliers').map(s =>
    `<option value="${s.id}" ${p.supplierId === s.id ? 'selected' : ''}>${esc(s.company)}</option>`).join('');
  const selection = partCategorySelection(p);
  const currentMain = selection.main;
  const currentChild = selection.child;
  const legacyCategory = selection.legacy;
  const mainCategoryOptions = mainCategories().map(c =>
    `<option value="${c.id}" ${currentMain && currentMain.id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  const currentSubs = currentMain ? subCategoriesOf(currentMain.id) : [];
  const subCategoryOptions = partSubCategoryOptionsHtml(
    currentMain ? currentMain.id : '', currentChild ? currentChild.id : '');
  const categoryPreviewImage = partCategoryImage(p);
  const currentBrand = partBrandInfo(p);
  const legacyBrand = p.brand && (!currentBrand || !currentBrand.id) ? p.brand : '';
  const brandOptions = data('brands').map(b =>
    `<option value="${b.id}" ${currentBrand && currentBrand.id === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('');
  openModal(`<h3>${id ? '編輯' : '新增'}零件</h3>
    ${id ? '' : '<small class="hint">儲存後會自動建立一筆未進貨單（數量 1、單價帶零件單價、供應商帶零件供應商），並跳到進貨「未進貨管理」。</small>'}
    <label>零件ID</label>
    <input class="readonly" value="${esc(p.partId ?? '系統自動產生（從 0 開始）')}" readonly>
    <div class="grid2">
      <div><label>主分類</label>
        <select id="pt-mainCategoryId" onchange="refreshPartSubCategories()">
          <option value="" ${!currentMain && !legacyCategory ? 'selected' : ''}>未分類</option>
          ${legacyCategory ? `<option value="legacy:${esc(legacyCategory)}" selected>${esc(legacyCategory)}（舊分類）</option>` : ''}
          ${mainCategoryOptions}
        </select>
        <label>零件子分類</label>
        <select id="pt-childCategoryId" onchange="updatePartCategoryPreview()"
          ${!currentMain || !currentSubs.length ? 'disabled' : ''}>
          ${subCategoryOptions}
        </select>
        <small class="hint" id="pt-subcategory-hint">${!currentMain
          ? '先選主分類，再選零件子分類。'
          : currentSubs.length
            ? '子分類可不選，只選主分類也可以。'
            : '此主分類尚無子分類，可不選。'}</small>
        <img id="pt-category-preview" class="img-preview"
          src="${esc(categoryPreviewImage)}"
          style="display:${categoryPreviewImage ? 'block' : 'none'}"
          onclick="lightbox(this.src)" alt="">
        ${!data('categories').length ? '<small class="hint">尚無分類，可先到「分類管理」建立。</small>' : ''}
      </div>
      <div><label>廠牌</label>
        <select id="pt-brandId" onchange="updatePartBrandPreview()">
          <option value="" ${!currentBrand && !legacyBrand ? 'selected' : ''}>未指定廠牌</option>
          ${legacyBrand ? `<option value="legacy:${esc(legacyBrand)}" selected>${esc(legacyBrand)}（舊廠牌）</option>` : ''}
          ${brandOptions}
        </select>
        <img id="pt-brand-preview" class="img-preview"
          src="${esc(currentBrand && currentBrand.image ? currentBrand.image : '')}"
          style="display:${currentBrand && currentBrand.image ? 'block' : 'none'}"
          onclick="lightbox(this.src)" alt="">
        ${legacyBrand ? `<input type="hidden" id="pt-legacyBrandImage" value="${esc(p.brandImage || '')}">` : ''}
        ${!data('brands').length ? '<small class="hint">尚無廠牌，可先按「新增廠牌」建立。</small>' : ''}
      </div>
    </div>
    <div class="part-name-image-row">
      <div class="part-name-field"><label>零件名稱</label><input id="pt-name" value="${esc(p.name)}"></div>
      <div class="part-image-field">${imageField('pt-image', '零件圖片上傳與預覽', p.image)}</div>
    </div>
    <div class="grid2">
      <div><label>零件單價</label><input id="pt-price" type="number" min="0" value="${p.price ?? 0}"></div>
      <div><label>安全庫存</label><input id="pt-safetyStock" type="number" min="0" value="${p.safetyStock ?? 0}"></div>
      <div><label>供應商</label><select id="pt-supplierId"><option value="" ${!currentSupplier ? 'selected' : ''}>未指定</option>${suppliers}</select></div>
    </div>
    ${!data('suppliers').length ? '<small class="hint">尚無供應商，可先到「供應商」分頁新增。</small>' : ''}
    <label>備註</label><input id="pt-note" value="${esc(p.note)}">
    ${modalFoot('儲存', `savePart('${id || ''}')`)}`);
}
async function savePart(id) {
  const selectedMain = val('pt-mainCategoryId');
  const isLegacy = selectedMain.startsWith('legacy:');
  const mainCat = isLegacy ? null : categoryById(selectedMain);
  const selectedChild = isLegacy ? '' : val('pt-childCategoryId');
  const childCat = selectedChild ? categoryById(selectedChild) : null;
  const cat = childCat || mainCat;
  const selectedBrand = val('pt-brandId');
  const isLegacyBrand = selectedBrand.startsWith('legacy:');
  const brand = isLegacyBrand ? null : brandById(selectedBrand);
  const body = { image: val('pt-image'),
    mainCategoryId: isLegacy ? '' : selectedMain,
    mainCategory: isLegacy ? '' : (mainCat ? mainCat.name : ''),
    childCategoryId: childCat ? childCat.id : '',
    childCategory: childCat ? childCat.name : '',
    categoryId: isLegacy ? '' : (cat ? cat.id : ''),
    category: isLegacy ? selectedMain.slice('legacy:'.length) : (cat ? cat.name : ''),
    brandId: isLegacyBrand ? '' : selectedBrand,
    brand: isLegacyBrand ? selectedBrand.slice('legacy:'.length) : (brand ? brand.name : ''),
    brandImage: isLegacyBrand ? val('pt-legacyBrandImage') : (brand ? brand.image : ''),
    name: val('pt-name'),
    price: numVal('pt-price'), safetyStock: numVal('pt-safetyStock'),
    supplierId: val('pt-supplierId'), note: val('pt-note') };
  const saved = await submitModal(
    () => api('/api/parts' + (id ? '/' + id : ''), id ? 'PUT' : 'POST', body),
    id ? '零件已儲存' : '零件已儲存，已自動建立未進貨單');
  if (saved) {
    // 新增零件：零件清單最新在最前，回到第一頁
    if (!id) partPage = 1;
    // 新增零件：伺服器已自動建立未進貨單，跳轉進貨「未進貨管理」顯示該筆
    if (!id && saved.autoPurchase) {
      searchText = '';
      purchasesTab = 'pending';
      currentTab = 'purchases';
      const idx = filteredPurchases()
        .findIndex(doc => doc.id === saved.autoPurchase.id);
      purchasePage = idx >= 0 ? Math.floor(idx / PURCHASE_PAGE_SIZE) + 1 : 1;
      clampPurchasePage();
      renderApp();
      return;
    }
    // 編輯零件（或無自動進貨單時）留在零件清單，跳到其所在頁
    let idx = saved.item
      ? filteredParts().findIndex(part => part.id === saved.item.id) : -1;
    if (!id && idx < 0 && saved.item) {
      searchText = ''; partCategoryFilter = ''; partSupplierFilter = '';
      idx = filteredParts().findIndex(part => part.id === saved.item.id);
    }
    partPage = !id ? 1
      : (idx >= 0 ? Math.floor(idx / PART_PAGE_SIZE) + 1 : partPage);
    clampPartPage();
    renderTab();
  }
}

/* ---------- 進貨 / 銷貨 ---------- */
function purchaseStatus(d) { return d && d.status === '未進貨' ? '未進貨' : '已進貨'; }
function docTable(list, seg, partyLabel, partyField, pendingOnly = false) {
  const isPurchase = seg === 'purchases';
  // 未進貨管理清單完整欄位；已進貨管理與銷貨維持原欄位
  if (isPurchase && pendingOnly) {
    const rows = list.flatMap(d => {
      const items = (d.items || []).length ? d.items : [{}];
      return items.map((i, idx) => {
        const part = data('parts').find(p => p.id === i.partId) || null;
        const brand = part ? partBrandInfo(part) : null;
        const supplier = part ? partSupplierInfo(part) : null;
        const sel = part ? partCategorySelection(part) : null;
        const img = (part && part.image) || i.image || '';
        const brandImg = (brand && brand.image) || i.brandImage || '';
        return `<tr>
      <td>${thumb(img)}</td>
      <td>${esc(sel ? (sel.main ? sel.main.name : sel.legacy) : (i.mainCategory || i.category || ''))}</td>
      <td>${esc(sel && sel.child ? sel.child.name : (i.childCategory || ''))}</td>
      <td>${thumb(brandImg, 'brand-icon')}</td>
      <td>${esc(brand ? brand.name : (i.brand || ''))}</td>
      <td><b>${esc(part ? part.name : (i.name || ''))}</b></td>
      <td>${esc(supplier ? supplier.company : (d.supplierName || ''))}</td>
      <td>${money(part ? part.price : i.price)}</td>
      <td>${i.quantity ?? ''}</td>
      <td>${money(i.price)}</td>
      <td>${money((Number(i.price) || 0) * (Number(i.quantity) || 0))}</td>
      ${idx === 0 ? `<td rowspan="${items.length}">${isAdmin() ? `<div class="actions">
        <button class="btn secondary small" onclick="openPurchaseForm('${d.id}')">編輯</button>
        <button class="btn small" onclick="markPurchaseReceived('${d.id}')">標記已進貨</button>
        <button class="btn danger small" onclick="deleteDoc('purchases','${d.id}','確定刪除此未進貨單？不影響庫存。')">刪除</button></div>` : ''}</td>` : ''}
    </tr>`;
      });
    }).join('');
    return `<div class="table-wrap"><table><thead><tr>
      <th>零件圖示</th><th>零件分類</th><th>子分類</th><th>廠牌圖示</th><th>廠牌名稱</th>
      <th>零件名稱</th><th>供應商名稱</th><th>零件單價</th>
      <th>進貨數量</th><th>進貨單價</th><th>小計</th><th>操作</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
  }
  const showMeta = !pendingOnly;
  return `<table><thead><tr>${showMeta ? `<th>日期</th><th>${partyLabel}</th>` : ''}<th>${isPurchase ? '進貨明細' : '明細'}</th>${showMeta && isPurchase ? '<th>狀態</th>' : ''}${showMeta ? '<th>總金額</th>' : ''}<th>操作</th></tr></thead>
    <tbody>${list.map(d => `<tr>${showMeta ? `<td>${esc(d.date)}</td><td>${esc(d[partyField])}</td>` : ''}
    <td>${(d.items || []).map(i => isPurchase
      ? `${thumb(i.image, 'sm')}${esc(i.brand)} ${esc(i.name)} × ${i.quantity}，進貨單價 ${money(i.price)}，小計 ${money((Number(i.price) || 0) * (Number(i.quantity) || 0))}`
      : `${thumb(i.image, 'sm')}${esc(i.brand)} ${esc(i.name)} × ${i.quantity}`).join('<br>')}</td>
    ${showMeta && isPurchase ? `<td><span class="badge">${purchaseStatus(d)}</span></td>` : ''}
    ${showMeta ? `<td>${money(d.total)}</td>` : ''}
    <td>${isAdmin() ? `<div class="actions">${isPurchase && purchaseStatus(d) === '未進貨'
      ? `<button class="btn secondary small" onclick="openPurchaseForm('${d.id}')">編輯</button>` : ''}
      <button class="btn danger small"
      onclick="deleteDoc('${seg}','${d.id}','${isPurchase && purchaseStatus(d) === '未進貨' ? '確定刪除此未進貨單？不影響庫存。' : '確定刪除？庫存會還原。'}')">刪除</button></div>` : ''}</td></tr>`).join('')}
    </tbody></table>`;
}
async function markPurchaseReceived(id) {
  if (!confirm('確定標記已進貨？零件將入庫並更新成本。')) return;
  try {
    applyState(await api('/api/purchases/' + id, 'PUT', { status: '已進貨' }));
    purchasesTab = 'received'; purchasePage = 1; renderApp();
    toast('已標記已進貨，零件已入庫');
  } catch (e) { toast(e.message); }
}
/* 未進貨管理上方零件清單：全部零件可勾選加入未進貨；
 * 搜尋與主／子分類篩選同時生效，每頁 10 筆數字分頁，勾選跨頁跨篩選保留 */
function pendingPartStockMatches(part) {
  const qty = Number(part.quantity) || 0;
  if (pendingPartStockFilter === '0') return qty === 0;
  if (pendingPartStockFilter === '1') return qty === 1;
  if (pendingPartStockFilter === '2plus') return qty >= 2;
  return true;
}
function filteredPendingParts() {
  const kw = pendingPartSearch.trim().toLowerCase();
  return data('parts').filter(part => {
    if (!pendingPartStockMatches(part)) return false;
    if (!repairPartMatches(part, '', pendingPartMainCategory, pendingPartSubCategory))
      return false;
    if (!kw) return true;
    const supplier = partSupplierInfo(part);
    const brand = partBrandInfo(part);
    const haystack = [part.name, part.category, partCategoryLabel(part),
      part.brand, brand ? brand.name : '', supplier ? supplier.company : '']
      .join(' ').toLowerCase();
    return kw.split(/\s+/).every(word => haystack.includes(word));
  });
}
function pendingPartTotalPages() {
  return Math.max(1, Math.ceil(filteredPendingParts().length / PENDING_PART_PAGE_SIZE));
}
function clampPendingPartPage() {
  pendingPartPage = Math.min(Math.max(1, Number(pendingPartPage) || 1),
    pendingPartTotalPages());
  return pendingPartPage;
}
function changePendingPartPage(page) {
  pendingPartPage = Number(page) || 1;
  clampPendingPartPage();
  renderTab();
}
function pendingPartPaginationHtml(totalPages, totalCount) {
  if (totalCount <= PENDING_PART_PAGE_SIZE) return '';
  const pageButtons = Array.from({ length: totalPages }, (_, index) => {
    const page = index + 1;
    const active = page === pendingPartPage;
    return `<button type="button" class="${active ? 'active' : ''}" ${active ? 'aria-current="page"' : ''}
      aria-label="零件清單第 ${page} 頁" onclick="changePendingPartPage(${page})">${page}</button>`;
  }).join('');
  return `<nav class="pagination" aria-label="零件清單分頁">
    <button type="button" onclick="changePendingPartPage(${pendingPartPage - 1})" ${pendingPartPage <= 1 ? 'disabled' : ''}>上一頁</button>
    ${pageButtons}
    <button type="button" onclick="changePendingPartPage(${pendingPartPage + 1})" ${pendingPartPage >= totalPages ? 'disabled' : ''}>下一頁</button>
  </nav>`;
}
function pendingPartEntry(part) {
  const draft = pendingPartDraft.get(part.id) || {};
  return {
    quantity: draft.quantity == null ? 1 : draft.quantity,
    price: draft.price == null ? (Number(part.price) || 0) : draft.price
  };
}
function updatePendingPartSelection(id) {
  const qtyEl = document.getElementById('pending-part-qty-' + id);
  const priceEl = document.getElementById('pending-part-price-' + id);
  if (!qtyEl || !priceEl) return;
  pendingPartDraft.set(id, { quantity: qtyEl.value, price: priceEl.value });
}
function togglePendingPartSelection(id, checked) {
  updatePendingPartSelection(id);
  if (checked) pendingPartSelection.add(id);
  else pendingPartSelection.delete(id);
  renderTab();
}
function clearPendingPartSelection() {
  pendingPartSelection.clear();
  pendingPartDraft.clear();
  renderTab();
}
function onPendingPartMainCategoryChange(value) {
  pendingPartMainCategory = value;
  pendingPartSubCategory = '';
  pendingPartPage = 1;
  renderTab();
}
async function addSelectedPartsToPending() {
  const parts = [...pendingPartSelection]
    .map(id => data('parts').find(p => p.id === id)).filter(Boolean);
  if (!parts.length) { toast('請先勾選零件'); return; }
  const groups = new Map();
  for (const part of parts) {
    const entry = pendingPartEntry(part);
    const quantity = Number(entry.quantity);
    const price = Number(entry.price);
    if (!(quantity > 0)) { toast(`零件「${part.name}」進貨數量必須大於 0`); return; }
    if (!(price >= 0)) { toast(`零件「${part.name}」進貨單價不可小於 0`); return; }
    const supplierId = part.supplierId || '';
    if (!groups.has(supplierId)) groups.set(supplierId, []);
    groups.get(supplierId).push({ partId: part.id, quantity, price });
  }
  let done = 0;
  try {
    for (const [supplierId, items] of groups) {
      applyState(await api('/api/purchases', 'POST', {
        supplierId, date: new Date().toISOString().slice(0, 10),
        status: '未進貨', items, note: ''
      }));
      done += items.length;
    }
    pendingPartSelection.clear();
    pendingPartDraft.clear();
    purchasesTab = 'pending'; purchasePage = 1; renderApp();
    toast(`已加入未進貨 ${done} 項零件，尚未入庫`);
  } catch (e) {
    renderApp();
    toast(done ? `已加入 ${done} 項，其餘失敗：${e.message}` : e.message);
  }
}
function pendingPartsPickerHtml() {
  // 清除已不存在零件的勾選
  [...pendingPartSelection].forEach(id => {
    if (!data('parts').some(p => p.id === id)) {
      pendingPartSelection.delete(id);
      pendingPartDraft.delete(id);
    }
  });
  const list = filteredPendingParts();
  const totalPages = pendingPartTotalPages();
  clampPendingPartPage();
  const paged = list.slice((pendingPartPage - 1) * PENDING_PART_PAGE_SIZE,
    pendingPartPage * PENDING_PART_PAGE_SIZE);
  const subs = subCategoriesOf(pendingPartMainCategory);
  const rows = paged.map(part => {
    const brand = partBrandInfo(part);
    const supplier = partSupplierInfo(part);
    const entry = pendingPartEntry(part);
    return `<tr>
      <td><input type="checkbox" aria-label="選取零件"
        ${pendingPartSelection.has(part.id) ? 'checked' : ''}
        onchange="togglePendingPartSelection('${part.id}', this.checked)"></td>
      <td>${thumb(part.image)}</td>
      <td>${brand ? thumb(brand.image, 'brand-icon') : ''}</td>
      <td>${brand ? esc(brand.name) : ''}</td>
      <td>${supplier ? esc(supplier.company) : ''}</td>
      <td>${Number(part.quantity) || 0}</td>
      <td><input type="number" min="0" step="any" class="pending-part-input"
        id="pending-part-qty-${part.id}" value="${esc(entry.quantity)}"
        aria-label="進貨數量" onchange="updatePendingPartSelection('${part.id}')"></td>
      <td><input type="number" min="0" step="any" class="pending-part-input"
        id="pending-part-price-${part.id}" value="${esc(entry.price)}"
        aria-label="進貨單價" onchange="updatePendingPartSelection('${part.id}')"></td>
    </tr>`;
  }).join('');
  return `<div class="section"><div class="section-head"><h3>零件清單</h3>
    ${isAdmin() ? `<div class="actions">
      <button class="btn secondary" onclick="clearPendingPartSelection()"
        ${pendingPartSelection.size ? '' : 'disabled'}>清除勾選</button>
      <button class="btn" onclick="addSelectedPartsToPending()"
        ${pendingPartSelection.size ? '' : 'disabled'}>加入未進貨${pendingPartSelection.size ? `（${pendingPartSelection.size}）` : ''}</button>
    </div>` : ''}</div>
    <div class="toolbar">
      <input type="search" id="pending-part-search" placeholder="搜尋零件名稱／分類／廠牌／供應商…"
        value="${esc(pendingPartSearch)}" aria-label="零件清單搜尋"
        oninput="pendingPartSearch=this.value;pendingPartPage=1;renderTab(true,'#pending-part-search')">
      <select style="max-width:280px" aria-label="主分類篩選"
        onchange="onPendingPartMainCategoryChange(this.value)">
        <option value="" ${!pendingPartMainCategory ? 'selected' : ''}>全部主分類</option>
        ${mainCategories().map(c => `<option value="${c.id}" ${pendingPartMainCategory === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
      </select>
      <select style="max-width:280px" aria-label="子分類篩選"
        ${!pendingPartMainCategory || !subs.length ? 'disabled' : ''}
        onchange="pendingPartSubCategory=this.value;pendingPartPage=1;renderTab()">
        <option value="" ${!pendingPartSubCategory ? 'selected' : ''}>全部子分類</option>
        ${subs.map(({ cat: c, depth }) => `<option value="${c.id}" ${pendingPartSubCategory === c.id ? 'selected' : ''}>${esc(categoryIndentLabel(c.name, depth - 1))}</option>`).join('')}
      </select>
      <select style="max-width:280px" aria-label="庫存量篩選"
        onchange="pendingPartStockFilter=this.value;pendingPartPage=1;renderTab()">
        <option value="" ${!pendingPartStockFilter ? 'selected' : ''}>全部庫存量</option>
        <option value="0" ${pendingPartStockFilter === '0' ? 'selected' : ''}>庫存量 0</option>
        <option value="1" ${pendingPartStockFilter === '1' ? 'selected' : ''}>庫存量 1</option>
        <option value="2plus" ${pendingPartStockFilter === '2plus' ? 'selected' : ''}>庫存量 2 以上</option>
      </select>
    </div>
    ${list.length ? `<div class="table-wrap"><table><thead><tr><th>選取</th>
      <th>零件圖示</th><th>廠牌圖示</th><th>廠牌名稱</th>
      <th>供應商名稱</th><th>庫存數量</th>
      <th>進貨數量</th><th>進貨單價</th></tr></thead>
      <tbody>${rows}</tbody></table></div>${pendingPartPaginationHtml(totalPages, list.length)}`
      : '<div class="empty">查無符合的零件</div>'}
  </div>`;
}
function setPurchasesTab(tab) {
  purchasesTab = tab === 'received' ? 'received' : 'pending';
  purchasePage = 1; renderTab();
}
/* 進貨單清單：搜尋同時生效，每頁顯示 10 筆 */
function filteredPurchases() {
  const want = purchasesTab === 'received' ? '已進貨' : '未進貨';
  return data('purchases').filter(d => purchaseStatus(d) === want).filter(matchSearch);
}
function purchaseTabListLength() {
  return filteredPurchases().length;
}
function purchaseTotalPages() {
  return Math.max(1, Math.ceil(purchaseTabListLength() / PURCHASE_PAGE_SIZE));
}
function clampPurchasePage() {
  purchasePage = Math.min(Math.max(1, Number(purchasePage) || 1), purchaseTotalPages());
  return purchasePage;
}
function changePurchasePage(page) {
  purchasePage = Number(page) || 1;
  clampPurchasePage();
  renderTab();
}
function purchasePaginationHtml(totalPages, totalCount) {
  if (totalCount <= PURCHASE_PAGE_SIZE) return '';
  const pageButtons = Array.from({ length: totalPages }, (_, index) => {
    const page = index + 1;
    const active = page === purchasePage;
    return `<button type="button" class="${active ? 'active' : ''}" ${active ? 'aria-current="page"' : ''}
      aria-label="進貨第 ${page} 頁" onclick="changePurchasePage(${page})">${page}</button>`;
  }).join('');
  return `<nav class="pagination" aria-label="進貨分頁">
    <button type="button" onclick="changePurchasePage(${purchasePage - 1})" ${purchasePage <= 1 ? 'disabled' : ''}>上一頁</button>
    ${pageButtons}
    <button type="button" onclick="changePurchasePage(${purchasePage + 1})" ${purchasePage >= totalPages ? 'disabled' : ''}>下一頁</button>
  </nav>`;
}
function viewPurchases() {
  const list = filteredPurchases();
  const totalPages = purchaseTotalPages();
  clampPurchasePage();
  const pagedPurchases = list.slice(
    (purchasePage - 1) * PURCHASE_PAGE_SIZE,
    purchasePage * PURCHASE_PAGE_SIZE);
  const pagination = purchasePaginationHtml(totalPages, list.length);
  const pendingCount = data('purchases').filter(d => purchaseStatus(d) === '未進貨').length;
  const receivedCount = data('purchases').filter(d => purchaseStatus(d) === '已進貨').length;
  return toolbar('進貨', `<button class="btn" onclick="openPurchaseForm()">新增進貨單</button>`) +
    `<div class="segmented" role="group" aria-label="進貨管理分頁">
      <button class="${purchasesTab === 'pending' ? 'active' : ''}" aria-pressed="${purchasesTab === 'pending'}"
        onclick="setPurchasesTab('pending')">未進貨管理（${pendingCount}）</button>
      <button class="${purchasesTab === 'received' ? 'active' : ''}" aria-pressed="${purchasesTab === 'received'}"
        onclick="setPurchasesTab('received')">已進貨管理（${receivedCount}）</button>
    </div>` +
    (purchasesTab === 'pending' ? pendingPartsPickerHtml() : '') +
    (purchasesTab === 'pending' ? '<h3>未進貨單</h3>' : '') +
    (list.length
      ? docTable(pagedPurchases, 'purchases', '供應商', 'supplierName', purchasesTab !== 'received') + pagination
      : `<div class="empty">尚無${purchasesTab === 'received' ? '已進貨' : '未進貨'}單</div>`);
}
function openPurchaseForm(id = '') {
  closeModal();
  itemRowSeq = 0;
  const doc = id ? data('purchases').find(d => d.id === id) : null;
  if (id && !doc) { toast('找不到進貨單'); return; }
  if (doc && purchaseStatus(doc) !== '未進貨') { toast('已進貨單不可編輯'); return; }
  const suppliers = data('suppliers').map(s =>
    `<option value="${s.id}"${doc && doc.supplierId === s.id ? ' selected' : ''}>${purchaseIdLabel(s.companyId, s.company)}</option>`).join('');
  const items = doc && (doc.items || []).length ? doc.items : [null];
  const rows = items.map(i => itemRowHtml('進貨單價', true, false,
    i ? { partId: i.partId, quantity: i.quantity, price: i.price, allowRemove: items.length > 1, showPreview: !!doc }
      : (doc ? { showPreview: true } : null))).join('');
  openModal(`<h3>${doc ? '編輯未進貨單' : '新增進貨單'}</h3>
    <div class="grid2">
      <div><label>供應商</label><select id="pu-supplier" onchange="refreshPurchasePartOptions()"><option value="">未指定</option>${suppliers}</select></div>
      <div><label>日期</label><input id="pu-date" type="date" value="${doc ? esc(doc.date) : new Date().toISOString().slice(0, 10)}"></div>
      <div><label>進貨狀態</label><select id="pu-status"${doc ? ' disabled' : ''}>
        <option value="未進貨" selected>未進貨（不入庫）</option>
        ${doc ? '' : '<option value="已進貨">已進貨（入庫並更新成本）</option>'}</select></div>
    </div>
    ${!data('suppliers').length ? '<small class="hint">尚無供應商，可先到「供應商」分頁新增。</small>' : ''}
    <small class="hint">明細零件依供應商篩選；未選供應商顯示全部零件。${doc ? '編輯儲存不會入庫，標記已進貨後才入庫。' : ''}</small>
    <label>進貨明細</label>
    <div id="item-rows">${rows}</div>
    <label>備註</label><input id="pu-note" value="${doc ? esc(doc.note || '') : ''}">
    ${modalFoot(doc ? '儲存變更' : '建立進貨單', doc ? `savePurchase('${doc.id}')` : 'savePurchase()')}`);
  if (doc) {
    refreshPurchasePartOptions();
    // 顯示已選零件資訊，但保留原進貨單價（onItemPartChange 會帶入庫存單價）
    items.forEach((i, idx) => {
      if (!i) return;
      onItemPartChange(idx + 1);
      const priceEl = document.getElementById('item-price-' + (idx + 1));
      if (priceEl) priceEl.value = i.price;
    });
  }
}
async function savePurchase(id = '') {
  const status = id ? '未進貨' : (val('pu-status') || '未進貨');
  const payload = {
    supplierId: val('pu-supplier'), date: val('pu-date'), status,
    items: collectItems(), note: val('pu-note')
  };
  const saved = await submitModal(() => id
    ? api('/api/purchases/' + id, 'PUT', payload)
    : api('/api/purchases', 'POST', payload),
    id ? '未進貨單已更新，尚未入庫'
      : status === '已進貨' ? '進貨單已建立，零件已入庫' : '未進貨單已建立，尚未入庫');
  if (saved) {
    purchasesTab = status === '已進貨' ? 'received' : 'pending';
    // 新增／編輯進貨跳到其所在頁；若目前搜尋看不到該進貨單，先清除搜尋再跳頁
    let idx = saved.item
      ? filteredPurchases().findIndex(doc => doc.id === saved.item.id) : -1;
    if (idx < 0 && saved.item) {
      searchText = '';
      idx = filteredPurchases().findIndex(doc => doc.id === saved.item.id);
    }
    purchasePage = idx >= 0 ? Math.floor(idx / PURCHASE_PAGE_SIZE) + 1 : purchasePage;
    clampPurchasePage();
    renderTab();
  }
}
/* 銷貨單清單：單一清單，搜尋同時生效，每頁顯示 10 筆 */
function filteredSales() {
  return data('sales').filter(matchSearch);
}
function saleTotalPages() {
  return Math.max(1, Math.ceil(filteredSales().length / SALE_PAGE_SIZE));
}
function clampSalePage() {
  salePage = Math.min(Math.max(1, Number(salePage) || 1), saleTotalPages());
  return salePage;
}
function changeSalePage(page) {
  salePage = Number(page) || 1;
  clampSalePage();
  renderTab();
}
function salePaginationHtml(totalPages, totalCount) {
  if (totalCount <= SALE_PAGE_SIZE) return '';
  const pageButtons = Array.from({ length: totalPages }, (_, index) => {
    const page = index + 1;
    const active = page === salePage;
    return `<button type="button" class="${active ? 'active' : ''}" ${active ? 'aria-current="page"' : ''}
      aria-label="銷貨第 ${page} 頁" onclick="changeSalePage(${page})">${page}</button>`;
  }).join('');
  return `<nav class="pagination" aria-label="銷貨分頁">
    <button type="button" onclick="changeSalePage(${salePage - 1})" ${salePage <= 1 ? 'disabled' : ''}>上一頁</button>
    ${pageButtons}
    <button type="button" onclick="changeSalePage(${salePage + 1})" ${salePage >= totalPages ? 'disabled' : ''}>下一頁</button>
  </nav>`;
}
function viewSales() {
  const list = filteredSales();
  const totalPages = saleTotalPages();
  clampSalePage();
  const pagedSales = list.slice(
    (salePage - 1) * SALE_PAGE_SIZE,
    salePage * SALE_PAGE_SIZE);
  const pagination = salePaginationHtml(totalPages, list.length);
  return toolbar('銷貨', `<button class="btn" onclick="openSaleForm()">新增銷貨單</button>`) +
    (list.length ? docTable(pagedSales, 'sales', '客戶', 'customerName') + pagination
      : '<div class="empty">尚無銷貨單</div>');
}
function openSaleForm() {
  itemRowSeq = 0;
  const customers = data('customers').map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  openModal(`<h3>新增銷貨單</h3>
    <div class="grid2">
      <div><label>客戶</label><select id="sa-customer"><option value="">未指定</option>${customers}</select></div>
      <div><label>日期</label><input id="sa-date" type="date" value="${new Date().toISOString().slice(0, 10)}"></div>
    </div>
    <small class="hint">庫存於建立銷貨單時扣除。</small>
    <label>銷貨明細</label>
    <div id="item-rows">${itemRowHtml('銷貨單價', false, false, null, true)}</div>
    <button type="button" class="btn secondary small" style="margin-top:10px"
      onclick="document.getElementById('item-rows').insertAdjacentHTML('beforeend', itemRowHtml('銷貨單價', false, false, null, true))">＋ 加零件</button>
    <label>備註</label><input id="sa-note">
    ${modalFoot('建立銷貨單', 'saveSale()')}`);
}
async function saveSale() {
  const saved = await submitModal(() => api('/api/sales', 'POST', {
    customerId: val('sa-customer'), date: val('sa-date'), status: '已銷貨',
    items: collectItems(), note: val('sa-note')
  }), '銷貨單已建立，零件已扣庫存');
  if (saved) {
    let idx = saved.item
      ? filteredSales().findIndex(doc => doc.id === saved.item.id) : -1;
    if (idx < 0 && saved.item) {
      searchText = '';
      idx = filteredSales().findIndex(doc => doc.id === saved.item.id);
    }
    salePage = idx >= 0 ? Math.floor(idx / SALE_PAGE_SIZE) + 1 : salePage;
    clampSalePage();
    renderTab();
  }
}

/* ---------- 報表 ---------- */
function viewReports() {
  const r = S.report || { months: [], topParts: [] };
  const st = S.stats || {};
  const card = (lbl, num) => `<div class="card"><div class="lbl">${lbl}</div><div class="num">${num}</div></div>`;
  return `<div class="toolbar"><h2>報表</h2>
    <button class="btn secondary" onclick="exportCsv()">匯出 CSV</button></div>
    <div class="cards">
      ${card('銷貨總額', money(r.totalSales))}
      ${card('維修總額（含稅）', money(r.totalRepairs))}
      ${card('進貨總成本', money(r.totalPurchases))}
      ${card('應收餘額', money(st.receivable))}
    </div>
    <div class="section"><h3>每月營收</h3>
      ${r.months.length ? `<table><thead><tr><th>月份</th><th>銷貨</th><th>維修收入</th><th>進貨成本</th></tr></thead>
      <tbody>${r.months.map(m => `<tr><td>${esc(m.month)}</td><td>${money(m.sales)}</td>
      <td>${money(m.repairs)}</td><td>${money(m.purchases)}</td></tr>`).join('')}</tbody></table>`
      : '<div class="empty">尚無資料</div>'}
    </div>
    <div class="section"><h3>熱銷零件</h3>
      ${r.topParts.length ? `<table><thead><tr><th>零件</th><th>使用／銷售數量</th></tr></thead>
      <tbody>${r.topParts.map(p => `<tr><td>${esc(p.name)}</td><td>${p.quantity}</td></tr>`).join('')}</tbody></table>`
      : '<div class="empty">尚無資料</div>'}
    </div>`;
}
function exportCsv() {
  const rows = [['類型', '日期', '對象', '金額']];
  data('sales').forEach(s => rows.push(['銷貨', s.date, s.customerName, s.total]));
  data('purchases').forEach(s => rows.push(['進貨（' + purchaseStatus(s) + '）', s.date, s.supplierName, s.total]));
  data('repairs').forEach(s => rows.push(['維修', (s.createdAt || '').slice(0, 10), s.customerName, repairTotalClient(s)]));
  const csv = '﻿' + rows.map(r => r.map(c => `"${String(c == null ? '' : c).replace(/"/g, '""')}"`).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = '進銷存報表.csv'; a.click();
  URL.revokeObjectURL(a.href);
}

/* ---------- 使用者 ---------- */
let permFilter = 0;
function viewUsers() {
  let list = data('users').filter(matchSearch);
  if (permFilter) list = list.filter(u => u.permission === permFilter);
  const requests = S.data.resetRequests || [];
  return `<div class="toolbar"><h2>使用者</h2>
    <select style="max-width:160px" onchange="permFilter=Number(this.value);renderTab()">
      <option value="0" ${permFilter === 0 ? 'selected' : ''}>全部權限</option>
      <option value="1" ${permFilter === 1 ? 'selected' : ''}>權限 1・客戶</option>
      <option value="9" ${permFilter === 9 ? 'selected' : ''}>權限 9・後臺管理者</option>
    </select>
    ${isAdmin() ? `<button class="btn" onclick="openUserForm(null,9)">新增使用者</button>` : '<span class="badge">只能查看</span>'}
    </div>
    ${requests.length && isAdmin() ? `<div class="section"><h3>忘記密碼申請</h3>
      ${requests.map(r => `<p>${esc(r.username)}（${esc((r.createdAt || '').slice(0, 16).replace('T', ' '))}）
      <button class="btn secondary small" onclick="resetUserPasswordByName('${esc(r.username)}')">重設密碼</button></p>`).join('')}
      </div>` : ''}
    ${list.length ? `<table><thead><tr><th>帳號</th><th>權限</th><th>選擇的分頁</th><th>建立時間</th><th>操作</th></tr></thead>
    <tbody>${list.map(u => `<tr><td><b>${esc(u.username)}</b></td>
      <td><span class="badge">${u.permission === 9 ? '權限 9・後臺管理者' : '權限 1・客戶'}</span></td>
      <td>${(u.tabs || []).map(t => TAB_LABELS[t]).join('、')}</td>
      <td>${esc((u.createdAt || '').slice(0, 10))}</td>
      <td>${isAdmin() ? `<div class="actions">
        <button class="btn secondary small" onclick="switchPermission('${u.id}',${u.permission === 9 ? 1 : 9})">改為權限 ${u.permission === 9 ? 1 : 9}</button>
        <button class="btn secondary small" onclick="openUserForm('${u.id}')">編輯</button>
        <button class="btn secondary small" onclick="resetUserPassword('${u.id}','${esc(u.username)}')">重設密碼</button>
        <button class="btn secondary small" onclick="regenRecovery('${u.id}','${esc(u.username)}')">復原碼</button>
        <button class="btn danger small" onclick="deleteDoc('users','${u.id}','確定刪除此使用者？')">刪除</button>
      </div>` : ''}</td></tr>`).join('')}</tbody></table>`
    : '<div class="empty">尚無使用者</div>'}`;
}
let selectedPermission = null;
function permissionCards(current) {
  selectedPermission = current || null;
  const card = (p, title, desc) => `
    <button type="button" class="radio-card ${selectedPermission === p ? 'selected' : ''}"
      id="perm-card-${p}" onclick="pickPermission(${p})"><b>${title}</b><span>${desc}</span></button>`;
  return `<label>啟用權限（點選）</label><div class="radio-cards">
    ${card(1, '權限 1・客戶', '只保留維修單管理，可新增與查看自己的維修單')}
    ${card(9, '權限 9・後臺管理者', '可使用全部功能並管理使用者，可自己選擇分頁')}
    </div>`;
}
function pickPermission(p) {
  selectedPermission = p;
  [1, 9].forEach(x => document.getElementById('perm-card-' + x)
    .classList.toggle('selected', x === p));
}
function openUserForm(id, presetPermission) {
  const u = data('users').find(x => x.id === id) || {};
  openModal(`<h3>${id ? '編輯' : '新增'}使用者</h3>
    ${permissionCards(id ? u.permission : presetPermission)}
    <label>使用者帳號</label><input id="us-username" value="${esc(u.username)}">
    <label>使用者密碼${id ? '（留空不變更）' : '（至少 6 個字元）'}</label>
    <div class="pwd-row"><input id="us-password" type="password" autocomplete="new-password">
      <button type="button" onclick="togglePwd('us-password')">顯示</button></div>
    ${modalFoot(id ? '儲存' : '建立使用者', `saveUser('${id || ''}')`)}`);
}
async function saveUser(id) {
  if (!selectedPermission) return modalError(new Error('請先選擇啟用權限 1 或權限 9'));
  const body = { username: val('us-username'), password: val('us-password'),
    permission: selectedPermission };
  const j = await submitModal(
    () => api('/api/users' + (id ? '/' + id : ''), id ? 'PUT' : 'POST', body), '使用者已儲存');
  if (j && j.recoveryCode) showRecovery(j.recoveryCode, '使用者建立成功');
}
async function switchPermission(id, permission) {
  try {
    applyState(await api(`/api/users/${id}/permission`, 'POST', { permission }));
    renderApp(); toast('權限已改為 ' + permission);
  } catch (e) { toast(e.message); }
}
function resetUserPassword(id, username) {
  openModal(`<h3>重設密碼：${esc(username)}</h3>
    <label>新密碼（至少 6 個字元）</label>
    <div class="pwd-row"><input id="us-newpassword" type="password" autocomplete="new-password">
      <button type="button" onclick="togglePwd('us-newpassword')">顯示</button></div>
    ${modalFoot('重設', `doResetUserPassword('${id}')`)}`);
}
function resetUserPasswordByName(username) {
  const u = data('users').find(x => x.username === username);
  if (u) resetUserPassword(u.id, username);
}
async function doResetUserPassword(id) {
  await submitModal(() => api(`/api/users/${id}/reset-password`, 'POST',
    { password: val('us-newpassword') }), '密碼已重設');
}
async function regenRecovery(id, username) {
  try {
    const j = await api(`/api/users/${id}/recovery`, 'POST', {});
    applyState(j); renderApp();
    showRecovery(j.recoveryCode, `「${username}」的新復原碼`);
  } catch (e) { toast(e.message); }
}

refresh().catch(e => { $('#app').innerHTML = `<div class="login-wrap"><div class="login-card">
  <div class="error">載入失敗：${esc(e.message)}</div></div></div>`; });
