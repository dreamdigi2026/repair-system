'use strict';
/*
 * 電腦維修進銷存系統（公開版）
 * Node.js 原生 http 單一服務；資料存 Neon Postgres（DATABASE_URL），
 * 未設定 DATABASE_URL 時改存本機 data.json，方便本機測試。
 * 圖片以 base64 data URL 存在資料中。
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('net');

const PORT = process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const TABS = ['dashboard', 'repairManage', 'repairs', 'customers', 'suppliers', 'parts', 'purchases', 'sales', 'reports', 'users', 'settings'];
const DEFAULT_TABS_1 = ['repairManage'];
const DEFAULT_TABS_9 = TABS.slice();
const DEFAULT_SETTINGS = {
  siteName: '電腦維修進銷存系統',
  siteDescription: '公開版・請登入後使用',
  siteIcon: ''
};

function emptyState() {
  return {
    users: [], sessions: [], customers: [], suppliers: [], categories: [], brands: [], parts: [],
    purchases: [], sales: [], repairs: [], repairSheets: [], stockMovements: [], resetRequests: [], loginLogs: [], blockedIps: [], loginFailures: [],
    settings: { ...DEFAULT_SETTINGS }
  };
}

/* 獨立維修單（與維修工單無關）：舊版曾把維修單存進 repairs（source='維修單'），
 * 啟動時遷移到 repairSheets，避免遺失，也不再出現在維修工單分頁。 */
const REPAIR_SHEET_STATUSES = ['已接收', '處理中', '已完成', '取消'];
function normalizeRepairSheetStatus(status) {
  if (!status || ['收件', '送出中', '已送出'].includes(status)) return '已接收';
  return status;
}
function normalizeRepairSheet(r) {
  const name = r.name || r.customerName || '';
  return {
    id: r.id || uid(), number: r.number || '', source: '維修單',
    username: r.username || '', customerId: r.customerId || '',
    name, customerName: name, phone: r.phone || '',
    device: r.device || '', serialNumber: r.serialNumber || '',
    address: r.address || '', email: r.email || '', lineId: r.lineId || '',
    company: r.company || '', companyPhone: r.companyPhone || '',
    appointmentDate: r.appointmentDate || '', subject: r.subject || '',
    repairContent: r.repairContent || r.issue || '',
    screenshots: Array.isArray(r.screenshots) ? r.screenshots : [],
    status: normalizeRepairSheetStatus(r.status),
    createdAt: r.createdAt || now(), updatedAt: r.updatedAt || r.createdAt || now()
  };
}
function migrateRepairSheets() {
  let changed = false;
  if (!Array.isArray(state.repairSheets)) { state.repairSheets = []; changed = true; }
  if (!Array.isArray(state.repairs)) { state.repairs = []; changed = true; }
  const before = JSON.stringify(state.repairSheets);
  state.repairSheets = state.repairSheets.map(normalizeRepairSheet);
  if (JSON.stringify(state.repairSheets) !== before) changed = true;
  const legacy = state.repairs.filter(r => r.source === '維修單');
  if (legacy.length) {
    const ids = new Set(state.repairSheets.map(r => r.id));
    legacy.forEach(r => { if (!ids.has(r.id)) state.repairSheets.push(normalizeRepairSheet(r)); });
    state.repairs = state.repairs.filter(r => r.source !== '維修單');
    changed = true;
  }
  state.repairSheets.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return changed;
}

/* 進貨狀態：未進貨／已進貨；舊進貨單無狀態預設已進貨（已入庫），不遺失 */
function normalizePurchaseStatus(v){return v==='未進貨'?'未進貨':'已進貨';}
function migratePurchases(){
  let changed=false;
  if(!Array.isArray(state.purchases)){state.purchases=[];changed=true;}
  state.purchases.forEach(d=>{
    const st=normalizePurchaseStatus(d.status);
    if(d.status!==st){d.status=st;changed=true;}
    if(st==='已進貨'&&!d.receivedAt){d.receivedAt=d.createdAt||d.date||now();changed=true;}
    const shortage=st==='未進貨'&&d.shortage===true;
    if(d.shortage!==shortage){d.shortage=shortage;changed=true;}
  });
  return changed;
}
/* 銷貨狀態：未銷貨／已銷貨；舊銷貨單無狀態預設已銷貨。庫存照舊於建立銷貨單時扣除，
 * 標記已銷貨只改狀態與 soldAt，不重複扣庫存；刪除銷貨單照舊退回庫存。 */
function normalizeSaleStatus(v){return v==='未銷貨'?'未銷貨':'已銷貨';}
function migrateSales(){
  let changed=false;
  if(!Array.isArray(state.sales)){state.sales=[];changed=true;}
  state.sales.forEach(d=>{
    const st=normalizeSaleStatus(d.status);
    if(d.status!==st){d.status=st;changed=true;}
    if(st==='已銷貨'&&!d.soldAt){d.soldAt=d.createdAt||d.date||now();changed=true;}
    if(st==='未銷貨'&&d.soldAt){d.soldAt='';changed=true;}
  });
  return changed;
}
function receivePurchase(doc,norm){
  // 已進貨才入庫並更新成本（零件單價=進貨單價）
  if(norm){applyItemImages(norm);norm.forEach(n=>{n.part.price=n.price;moveStock(n.part,n.quantity,'進貨入庫',doc.id);});}
  else{(doc.items||[]).forEach(i=>{const part=state.parts.find(x=>x.id===i.partId);if(part){part.price=num(i.price);moveStock(part,num(i.quantity),'進貨入庫',doc.id);}});}
  doc.status='已進貨';doc.receivedAt=now();doc.shortage=false;
}

/* 零件分類：分類ID 為純數字、從 0 開始依建立順序排列（0、1、2…），
 * 不參雜英文，唯讀且唯一；分類名稱不可重複。舊版 cat＋8 位數字 ID
 * 啟動時自動轉換為數字序號。零件以內部 id 連結分類（part.categoryId），
 * 重新編號不影響連結；舊零件只有分類文字時自動建立對應分類並連結，
 * 舊分類文字同步保留在 part.category，不遺失。 */
function makeCategoryId() {
  const ids = (state.categories || [])
    .map(c => c.categoryId)
    .filter(v => Number.isInteger(v) && v >= 0);
  return ids.length ? Math.max(...ids) + 1 : 0;
}
function normalizeCategory(c) {
  return {
    id: c.id || uid(),
    categoryId: Number.isInteger(c.categoryId) && c.categoryId >= 0
      ? c.categoryId : makeCategoryId(),
    name: str(c.name),
    image: str(c.image),
    // 上層分類內部 id；空字串＝主分類，有值＝該分類的子分類
    parentId: str(c.parentId),
    // 子分類ID：純數字、從 0 開始依子分類建立順序排列，不參雜英文，唯讀；
    // 主分類為 null，子分類由 renumberSubCategories() 自動編號／重排
    subCategoryId: str(c.parentId) &&
      Number.isInteger(c.subCategoryId) && c.subCategoryId >= 0
      ? c.subCategoryId : null,
    createdAt: c.createdAt || now(),
    updatedAt: c.updatedAt || c.createdAt || now()
  };
}
/* 清理無效上層分類：上層不存在、選自己或形成循環時改回主分類，
 * 舊分類沒有 parentId 時預設主分類，資料不遺失。 */
function sanitizeCategoryParents() {
  const byId = new Map((state.categories || []).map(c => [c.id, c]));
  (state.categories || []).forEach(cat => {
    if (!cat.parentId || cat.parentId === cat.id || !byId.has(cat.parentId)) {
      cat.parentId = '';
      return;
    }
    const seen = new Set([cat.id]);
    let cur = byId.get(cat.parentId);
    while (cur) {
      if (seen.has(cur.id)) { cat.parentId = ''; return; }
      seen.add(cur.id);
      cur = cur.parentId ? byId.get(cur.parentId) : null;
    }
  });
}
/* 依建立順序（清單順序）把分類ID 重新排成 0、1、2…，確保連續不跳號 */
function renumberCategories() {
  (state.categories || []).forEach((c, i) => { c.categoryId = i; });
}
/* 子分類ID：只編給子分類（有上層分類者），純數字從 0 開始依序排列，
 * 不參雜英文，唯讀；主分類固定 null。既有子分類保留原編號順序，
 * 新子分類建立時給最大號＋1 接續；刪除子分類或改回
 * 主分類後，其餘子分類重新排齊 0、1、2… 不跳號。 */
function makeSubCategoryId() {
  const ids = (state.categories || [])
    .filter(c => c.parentId)
    .map(c => c.subCategoryId)
    .filter(v => Number.isInteger(v) && v >= 0);
  return ids.length ? Math.max(...ids) + 1 : 0;
}
function renumberSubCategories() {
  const subs = (state.categories || [])
    .map((c, index) => ({ c, index }))
    .filter(({ c }) => c.parentId);
  subs.sort((a, b) => {
    // 尚無編號的既有子分類（舊資料遷移）依建立順序排在前面補號；
    // 新建立／新轉入的子分類建立時已給最大號＋1，會排在最後接續
    const av = Number.isInteger(a.c.subCategoryId) && a.c.subCategoryId >= 0
      ? a.c.subCategoryId : -1;
    const bv = Number.isInteger(b.c.subCategoryId) && b.c.subCategoryId >= 0
      ? b.c.subCategoryId : -1;
    return av - bv || a.index - b.index;
  });
  subs.forEach(({ c }, i) => { c.subCategoryId = i; });
  (state.categories || []).forEach(c => {
    if (!c.parentId) c.subCategoryId = null;
  });
}
/* 零件主／子分類連結：part.mainCategoryId 連結主分類（最上層）、
 * part.childCategoryId 連結零件子分類（可空白＝只選主分類）；
 * part.categoryId／part.category 保留為實際分類（有子分類時為子分類，
 * 否則為主分類），供既有篩選、進銷貨快照與刪除保護相容使用。 */
function categoryRootOf(cat) {
  if (!cat) return null;
  const byId = new Map((state.categories || []).map(c => [c.id, c]));
  const seen = new Set();
  let cur = cat;
  while (cur && cur.parentId && byId.has(cur.parentId) && !seen.has(cur.id)) {
    seen.add(cur.id);
    cur = byId.get(cur.parentId);
  }
  return cur || cat;
}
function setPartCategoryLinks(part, cat) {
  if (!cat) {
    part.categoryId = '';
    part.category = str(part.category);
    part.mainCategoryId = '';
    part.mainCategory = '';
    part.childCategoryId = '';
    part.childCategory = '';
    return;
  }
  const root = categoryRootOf(cat) || cat;
  part.categoryId = cat.id;
  part.category = cat.name;
  part.mainCategoryId = root.id;
  part.mainCategory = root.name;
  part.childCategoryId = cat.id === root.id ? '' : cat.id;
  part.childCategory = cat.id === root.id ? '' : cat.name;
}
/* 分類改名／換上層後，依零件實際分類重新同步主／子分類連結與名稱快照 */
function syncAllPartCategoryLinks() {
  (state.parts || []).forEach(part => {
    const cat = (state.categories || []).find(c => c.id === part.childCategoryId) ||
      (state.categories || []).find(c => c.id === part.categoryId) ||
      (state.categories || []).find(c => c.id === part.mainCategoryId) ||
      (str(part.category)
        ? (state.categories || []).find(c => c.name === str(part.category))
        : null);
    if (cat) setPartCategoryLinks(part, cat);
  });
}
function migrateCategories() {
  let changed = false;
  if (!Array.isArray(state.categories)) { state.categories = []; changed = true; }
  if (!Array.isArray(state.parts)) { state.parts = []; changed = true; }
  const before = JSON.stringify(state.categories);
  const catPairs = state.categories
    .map(c => ({ raw: c || {}, cat: normalizeCategory(c || {}) }))
    .filter(p => p.cat.name);
  state.categories = catPairs.map(p => p.cat);
  // 重新編號前先記下舊分類ID 對應，零件若以舊 ID 連結也能同步對應到同一分類
  const catByOldKey = new Map();
  catPairs.forEach(({ raw, cat }) => {
    catByOldKey.set(cat.id, cat);
    if (raw.categoryId != null && !catByOldKey.has(String(raw.categoryId))) {
      catByOldKey.set(String(raw.categoryId), cat);
    }
  });
  // 舊版 cat＋數字 ID（含重複／跳號）依建立順序轉換為 0、1、2…
  renumberCategories();
  sanitizeCategoryParents();
  // 既有子分類啟動時自動編子分類ID（0、1、2…），主分類維持 null
  renumberSubCategories();
  if (JSON.stringify(state.categories) !== before) changed = true;
  state.parts.forEach(part => {
    // 舊零件自動對應主／子分類：優先子分類連結，其次實際分類、主分類連結，
    // 再其次舊分類文字（自動建立主分類並連結，文字不遺失）
    let cat = [part.childCategoryId, part.categoryId, part.mainCategoryId]
      .map(key => key
        ? (catByOldKey.get(key) || state.categories.find(c => c.id === key))
        : null)
      .find(Boolean) || null;
    if (!cat && str(part.category)) {
      cat = state.categories.find(c => c.name === str(part.category));
      if (!cat) {
        cat = normalizeCategory({ name: str(part.category), image: '' });
        state.categories.push(cat);
        changed = true;
      }
    }
    const beforePart = JSON.stringify([
      part.categoryId, part.category, part.mainCategoryId, part.mainCategory,
      part.childCategoryId, part.childCategory]);
    setPartCategoryLinks(part, cat);
    const afterPart = JSON.stringify([
      part.categoryId, part.category, part.mainCategoryId, part.mainCategory,
      part.childCategoryId, part.childCategory]);
    if (beforePart !== afterPart) changed = true;
  });
  return changed;
}


/* 零件廠牌：廠牌ID 為純數字、從 0 開始依建立順序排列（0、1、2…），
 * 不參雜英文，唯讀且唯一；廠牌名稱不可重複。零件以內部 id 連結廠牌
 * （part.brandId），重新編號不影響連結；舊零件只有廠牌文字與同廠牌
 * 共用圖片（part.brand／part.brandImage）時，啟動時自動建立對應廠牌
 * 並連結、圖片一併遷移，舊廠牌文字同步保留在 part.brand，不遺失。 */
function makeBrandId() {
  const ids = (state.brands || [])
    .map(b => b.brandId)
    .filter(v => Number.isInteger(v) && v >= 0);
  return ids.length ? Math.max(...ids) + 1 : 0;
}
function normalizeBrand(b) {
  return {
    id: b.id || uid(),
    brandId: Number.isInteger(b.brandId) && b.brandId >= 0
      ? b.brandId : makeBrandId(),
    name: str(b.name),
    image: str(b.image),
    createdAt: b.createdAt || now(),
    updatedAt: b.updatedAt || b.createdAt || now()
  };
}
/* 依建立順序（清單順序）把廠牌ID 重新排成 0、1、2…，確保連續不跳號 */
function renumberBrands() {
  (state.brands || []).forEach((b, i) => { b.brandId = i; });
}
function migrateBrands() {
  let changed = false;
  if (!Array.isArray(state.brands)) { state.brands = []; changed = true; }
  if (!Array.isArray(state.parts)) { state.parts = []; changed = true; }
  const before = JSON.stringify(state.brands);
  // 正規化既有廠牌；同名（不分大小寫）合併為一筆，圖片保留先有的一張
  const brandPairs = [];
  const brandByName = new Map();
  const brandByOldKey = new Map();
  (state.brands || []).forEach(raw0 => {
    const raw = raw0 || {};
    const brand = normalizeBrand(raw);
    if (!brand.name) return;
    const key = brand.name.toLowerCase();
    let kept = brandByName.get(key);
    if (!kept) {
      kept = brand;
      brandByName.set(key, kept);
      brandPairs.push({ raw, brand: kept });
    } else if (!kept.image && brand.image) {
      kept.image = brand.image;
    }
    // 重新編號前先記下舊廠牌ID 對應，零件若以舊 ID 連結也能對應到同一廠牌
    brandByOldKey.set(brand.id, kept);
    if (raw.brandId != null && !brandByOldKey.has(String(raw.brandId))) {
      brandByOldKey.set(String(raw.brandId), kept);
    }
  });
  state.brands = brandPairs.map(p => p.brand);
  renumberBrands();
  if (JSON.stringify(state.brands) !== before) changed = true;
  state.parts.forEach(part => {
    let brand = part.brandId
      ? (brandByOldKey.get(part.brandId) ||
         state.brands.find(b => b.id === part.brandId))
      : null;
    if (!brand && str(part.brand)) {
      brand = brandByName.get(str(part.brand).toLowerCase()) || null;
      if (!brand) {
        // 舊廠牌文字＋共用圖片自動建立廠牌資料，依零件出現順序編號
        brand = normalizeBrand({ name: str(part.brand), image: str(part.brandImage) });
        state.brands.push(brand);
        brandByName.set(brand.name.toLowerCase(), brand);
        changed = true;
      }
    }
    // 舊同廠牌共用圖片遷移：廠牌尚無圖片時以零件上的舊圖片補上
    if (brand && !brand.image && str(part.brandImage)) {
      brand.image = str(part.brandImage);
      changed = true;
    }
    const nextId = brand ? brand.id : '';
    const nextName = brand ? brand.name : str(part.brand);
    const nextImage = brand ? brand.image : str(part.brandImage);
    if (part.brandId !== nextId || part.brand !== nextName || part.brandImage !== nextImage) {
      part.brandId = nextId;
      part.brand = nextName;
      part.brandImage = nextImage;
      changed = true;
    }
  });
  return changed;
}

/* 供應商公司ID：純數字、從 0 開始依建立順序排列（0、1、2…），
 * 不參雜英文，系統自動產生、唯讀且唯一。供應商內部連結仍用 id，
 * 進貨／零件以 supplierId 連結，重新編號不影響連結；既有供應商
 * 啟動時依建立順序（清單順序）自動編號並寫回儲存。 */
function makeCompanyId() {
  const ids = (state.suppliers || [])
    .map(x => x.companyId)
    .filter(v => Number.isInteger(v) && v >= 0);
  return ids.length ? Math.max(...ids) + 1 : 0;
}
function normalizeSupplier(x) {
  const supplier = x || {};
  return {
    ...supplier,
    id: supplier.id || uid(),
    companyId: Number.isInteger(supplier.companyId) && supplier.companyId >= 0
      ? supplier.companyId : makeCompanyId()
  };
}
/* 依建立順序（清單順序）把公司ID 重新排成 0、1、2…，確保連續不跳號 */
function renumberSuppliers() {
  (state.suppliers || []).forEach((x, i) => { x.companyId = i; });
}
function migrateSuppliers() {
  let changed = false;
  if (!Array.isArray(state.suppliers)) { state.suppliers = []; changed = true; }
  const before = JSON.stringify(state.suppliers);
  state.suppliers = state.suppliers.map(normalizeSupplier);
  renumberSuppliers();
  if (JSON.stringify(state.suppliers) !== before) changed = true;
  return changed;
}

/* 零件ID：純數字、從 0 開始依建立順序排列（0、1、2…），
 * 不參雜英文，系統自動產生、唯讀且唯一。零件內部連結仍用 id，
 * 進貨／銷貨／工單明細以 partId（內部 id）連結零件，重新編號
 * 不影響連結；既有零件啟動時依建立順序（清單順序）自動編號
 * 並寫回儲存。 */
function makePartId() {
  const ids = (state.parts || [])
    .map(p => p.partId)
    .filter(v => Number.isInteger(v) && v >= 0);
  return ids.length ? Math.max(...ids) + 1 : 0;
}
function normalizePart(p) {
  const part = p || {};
  return {
    ...part,
    id: part.id || uid(),
    partId: Number.isInteger(part.partId) && part.partId >= 0
      ? part.partId : makePartId()
  };
}
/* 依建立順序（清單順序）把零件ID 重新排成 0、1、2…，確保連續不跳號 */
function renumberParts() {
  (state.parts || []).forEach((p, i) => { p.partId = i; });
}
function migrateParts() {
  let changed = false;
  if (!Array.isArray(state.parts)) { state.parts = []; changed = true; }
  const before = JSON.stringify(state.parts);
  state.parts = state.parts.map(normalizePart);
  renumberParts();
  if (JSON.stringify(state.parts) !== before) changed = true;
  return changed;
}

/* 一般設定：網站名稱／網站說明／網站圖示。舊資料無 settings 時補預設值；
 * 既有權限 9 帳號第一次升級時自動加入「設定」分頁（之後可自行在選擇分頁隱藏，
 * 以 settingsTabAdded 旗標避免每次啟動又加回來）。 */
function normalizeSettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    siteName: String(s.siteName || '').trim() || DEFAULT_SETTINGS.siteName,
    siteDescription: String(s.siteDescription == null ? DEFAULT_SETTINGS.siteDescription : s.siteDescription).trim(),
    siteIcon: String(s.siteIcon || '').trim()
  };
}
function migrateSettings() {
  let changed = false;
  const before = JSON.stringify(state.settings || null);
  state.settings = normalizeSettings(state.settings);
  if (JSON.stringify(state.settings) !== before) changed = true;
  (state.users || []).forEach(u => {
    if (u.permission === 9 && !u.settingsTabAdded) {
      if (Array.isArray(u.tabs) && u.tabs.length && !u.tabs.includes('settings')) {
        u.tabs = TABS.filter(t => u.tabs.includes(t) || t === 'settings');
      }
      u.settingsTabAdded = true;
      changed = true;
    }
  });
  return changed;
}
function publicSiteSettings() {
  return { ...normalizeSettings(state.settings) };
}

/* IP管理：登入成功紀錄（登入ID／登入IP／登入地區／登入日期與時間／使用設備）。
 * 只保留最近 200 筆，僅權限 9 可查看與清除。地區以 IP 非同步查詢並快取，
 * 不等待查詢完成才回應登入；查詢失敗顯示「未知」。 */
const LOGIN_LOG_LIMIT = 200;
const ipRegionCache = new Map();
function normalizeLoginLog(raw) {
  const log = raw && typeof raw === 'object' ? raw : {};
  return {
    id: log.id || uid(),
    username: str(log.username || log.loginId),
    ip: str(log.ip),
    region: str(log.region) || '未知',
    device: str(log.device) || '未知設備',
    createdAt: log.createdAt || log.loginAt || now()
  };
}
function migrateLoginLogs() {
  let changed = false;
  if (!Array.isArray(state.loginLogs)) { state.loginLogs = []; changed = true; }
  const before = JSON.stringify(state.loginLogs);
  state.loginLogs = state.loginLogs
    .map(normalizeLoginLog)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, LOGIN_LOG_LIMIT);
  if (JSON.stringify(state.loginLogs) !== before) changed = true;
  return changed;
}
function normalizeIp(value) {
  let ip = str(value).replace(/^"|"$/g, '');
  const bracketed = ip.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracketed) ip = bracketed[1];
  else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(ip)) ip = ip.replace(/:\d+$/, '');
  ip = ip.split('%')[0];
  if (/^::ffff:\d{1,3}(?:\.\d{1,3}){3}$/i.test(ip)) ip = ip.slice(7);
  return ip.slice(0, 64);
}
function requestIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  const firstForwarded = Array.isArray(forwarded) ? forwarded[0] : str(forwarded).split(',')[0];
  return normalizeIp(firstForwarded || req.headers['x-real-ip'] ||
    (req.socket && req.socket.remoteAddress) || '');
}
function isPrivateIp(ip) {
  if (!net.isIP(ip)) return false;
  if (net.isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224;
  }
  const lower = ip.toLowerCase();
  return lower === '::' || lower === '::1' || lower.startsWith('fe8') ||
    lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb') ||
    lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('ff');
}
function parseDevice(userAgent) {
  const ua = str(userAgent);
  let device = '未知設備';
  if (/iPhone|iPod/i.test(ua)) device = '手機（iPhone）';
  else if (/iPad/i.test(ua)) device = '平板（iPad）';
  else if (/Android/i.test(ua)) device = /Mobile/i.test(ua) ? '手機（Android）' : '平板（Android）';
  else if (/Windows/i.test(ua)) device = '電腦（Windows）';
  else if (/Macintosh|Mac OS X/i.test(ua)) device = '電腦（Mac）';
  else if (/CrOS/i.test(ua)) device = '電腦（ChromeOS）';
  else if (/Linux/i.test(ua)) device = '電腦（Linux）';
  else if (/Mobile/i.test(ua)) device = '手機';

  let browser = '';
  if (/Line\//i.test(ua)) browser = 'LINE 內建瀏覽器';
  else if (/EdgA?\/|Edge\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/SamsungBrowser\//i.test(ua)) browser = 'Samsung Internet';
  else if (/CriOS\/|Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/FxiOS\/|Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Safari';
  return browser ? device + '・' + browser : device;
}
function fetchIpRegion(ip) {
  return new Promise(resolve => {
    const template = process.env.IP_REGION_LOOKUP_URL || 'https://ipapi.co/{ip}/json/';
    let target;
    try {
      target = new URL(template.replace('{ip}', encodeURIComponent(ip)));
    } catch (e) { return resolve('未知'); }
    const client = target.protocol === 'http:' ? http : https;
    const request = client.get(target, {
      headers: { Accept: 'application/json', 'User-Agent': 'repair-system-login-log/1.0' }
    }, response => {
      let size = 0;
      const chunks = [];
      response.on('data', chunk => {
        size += chunk.length;
        if (size <= 64 * 1024) chunks.push(chunk);
      });
      response.on('end', () => {
        if (response.statusCode < 200 || response.statusCode >= 300) return resolve('未知');
        try {
          const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (data.error || data.success === false || data.status === 'fail') return resolve('未知');
          const parts = [data.country_name || data.country, data.region || data.regionName, data.city]
            .map(str).filter(Boolean);
          resolve([...new Set(parts)].join('・') || '未知');
        } catch (e) { resolve('未知'); }
      });
    });
    request.setTimeout(3000, () => request.destroy(new Error('IP 地區查詢逾時')));
    request.on('error', () => resolve('未知'));
  });
}
async function lookupIpRegion(ip) {
  const cached = ipRegionCache.get(ip);
  if (cached && cached.expiresAt > Date.now()) return cached.region;
  const region = await fetchIpRegion(ip);
  ipRegionCache.set(ip, {
    region,
    expiresAt: Date.now() + (region === '未知' ? 60 * 60 * 1000 : 24 * 60 * 60 * 1000)
  });
  return region;
}
function recordLogin(req, user) {
  if (!Array.isArray(state.loginLogs)) state.loginLogs = [];
  const ip = requestIp(req);
  let region = '未知';
  let shouldLookup = false;
  if (ip && isPrivateIp(ip)) {
    region = '本機／區域網路';
  } else if (ip && net.isIP(ip)) {
    const cached = ipRegionCache.get(ip);
    if (cached && cached.expiresAt > Date.now()) region = cached.region;
    else { region = '查詢中'; shouldLookup = true; }
  }
  const log = normalizeLoginLog({
    username: user.username,
    ip,
    region,
    device: parseDevice(req.headers['user-agent']),
    createdAt: now()
  });
  state.loginLogs.unshift(log);
  state.loginLogs = state.loginLogs.slice(0, LOGIN_LOG_LIMIT);
  if (shouldLookup) {
    // 登入回應不等待外部查詢；完成後只更新仍存在的同一筆紀錄。
    setImmediate(async () => {
      const resolvedRegion = await lookupIpRegion(ip);
      const target = (state.loginLogs || []).find(x => x.id === log.id);
      if (target && target.region !== resolvedRegion) {
        target.region = resolvedRegion;
        await save();
      }
    });
  }
  return log;
}

/* IP封鎖：封鎖清單持久保存於 state.blockedIps。被封鎖 IP 無法登入，
 * 已登入 session 從該 IP 存取 API 也一律回 403；管理者不能封鎖自己目前 IP。 */
function normalizeBlockedIp(raw) {
  const item = typeof raw === 'string' ? { ip: raw } : (raw && typeof raw === 'object' ? raw : {});
  const ip = normalizeIp(item.ip);
  if (!net.isIP(ip)) return null;
  return {
    id: item.id || uid(),
    ip,
    username: str(item.username || item.loginId),
    region: str(item.region),
    device: str(item.device),
    source: str(item.source || item.reason) || '手動封鎖',
    blockedBy: str(item.blockedBy),
    createdAt: item.createdAt || item.blockedAt || now()
  };
}
function migrateBlockedIps() {
  let changed = false;
  if (!Array.isArray(state.blockedIps)) { state.blockedIps = []; changed = true; }
  const before = JSON.stringify(state.blockedIps);
  const seen = new Set();
  state.blockedIps = state.blockedIps
    .map(normalizeBlockedIp)
    .filter(item => {
      if (!item || seen.has(item.ip)) return false;
      seen.add(item.ip);
      return true;
    })
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  if (JSON.stringify(state.blockedIps) !== before) changed = true;
  return changed;
}
function blockedIpRecord(ip) {
  const normalized = normalizeIp(ip);
  if (!normalized) return null;
  return (state.blockedIps || []).find(item => normalizeIp(item.ip) === normalized) || null;
}
function assertIpNotBlocked(req) {
  const blocked = blockedIpRecord(requestIp(req));
  if (blocked) {
    throw new HttpError(403, blocked.source === '登入失敗3次'
      ? '此 IP 因登入失敗 3 次已被封鎖，無法登入或存取系統。請管理者到「設定／IP管理」解除；若您是管理者，請改用其他網路登入後解除。'
      : '此 IP 已被封鎖，無法登入或存取系統。請管理者到「設定／IP管理」解除；若您是管理者，請改用其他網路登入後解除。');
  }
}

/* 登入失敗封鎖：同一 IP 或同一帳號連續失敗達 3 次，自動封鎖目前 IP。
 * 計數只在伺服器端 state.loginFailures 持久保存（Neon／JSON），前端不能竄改；
 * 帳號不存在也計入 IP（與輸入帳號）失敗次數。登入成功或管理者解除封鎖時清零。
 * 自動封鎖不因是管理者目前 IP 而例外，避免規則不一致；提示改用其他網路解除。 */
const LOGIN_FAILURE_LIMIT = 3;
const LOGIN_FAILURE_RECORD_LIMIT = 1000;
function normalizeLoginFailure(raw) {
  const item = raw && typeof raw === 'object' ? raw : {};
  const keyType = item.keyType === 'username' ? 'username' : 'ip';
  const key = keyType === 'ip'
    ? normalizeIp(item.key || item.ip)
    : str(item.key || item.username);
  const count = Math.floor(Number(item.count));
  if (!key || !Number.isFinite(count) || count <= 0) return null;
  if (keyType === 'ip' && !net.isIP(key)) return null;
  const updatedAt = item.updatedAt || item.lastFailedAt || item.createdAt || now();
  return {
    id: item.id || uid(),
    keyType,
    key,
    ip: keyType === 'ip' ? key : normalizeIp(item.ip),
    username: keyType === 'username' ? key : str(item.username),
    count,
    lastFailedAt: item.lastFailedAt || updatedAt,
    createdAt: item.createdAt || updatedAt,
    updatedAt
  };
}
function migrateLoginFailures() {
  let changed = false;
  if (!Array.isArray(state.loginFailures)) { state.loginFailures = []; changed = true; }
  const before = JSON.stringify(state.loginFailures);
  const byKey = new Map();
  state.loginFailures.map(normalizeLoginFailure).filter(Boolean).forEach(item => {
    const mapKey = item.keyType + ':' + item.key;
    const old = byKey.get(mapKey);
    if (!old || item.count > old.count ||
        (item.count === old.count && String(item.updatedAt) > String(old.updatedAt))) {
      byKey.set(mapKey, item);
    }
  });
  state.loginFailures = [...byKey.values()]
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .slice(0, LOGIN_FAILURE_RECORD_LIMIT);
  if (JSON.stringify(state.loginFailures) !== before) changed = true;
  return changed;
}
function incrementLoginFailure(keyType, key, meta) {
  if (!key) return null;
  if (!Array.isArray(state.loginFailures)) state.loginFailures = [];
  let item = state.loginFailures.find(x => x.keyType === keyType && x.key === key);
  if (!item) {
    item = {
      id: uid(), keyType, key,
      ip: meta.ip || '', username: meta.username || '',
      count: 0, lastFailedAt: now(), createdAt: now(), updatedAt: now()
    };
    state.loginFailures.unshift(item);
  }
  item.count = Math.floor(Number(item.count) || 0) + 1;
  if (meta.ip) item.ip = meta.ip;
  if (meta.username) item.username = meta.username;
  item.lastFailedAt = now();
  item.updatedAt = item.lastFailedAt;
  state.loginFailures.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  state.loginFailures = state.loginFailures.slice(0, LOGIN_FAILURE_RECORD_LIMIT);
  return item;
}
function clearLoginFailures(ip, username) {
  const normalizedIp = normalizeIp(ip);
  const name = str(username);
  if (!Array.isArray(state.loginFailures)) { state.loginFailures = []; return; }
  state.loginFailures = state.loginFailures.filter(item =>
    !(item.keyType === 'ip' && normalizedIp && item.key === normalizedIp) &&
    !(item.keyType === 'username' && name && item.key === name));
}
function registerLoginFailure(req, username) {
  const ip = requestIp(req);
  const validIp = net.isIP(ip) ? ip : '';
  const meta = { ip: validIp, username: str(username) };
  const ipFailure = validIp ? incrementLoginFailure('ip', validIp, meta) : null;
  const usernameFailure = meta.username
    ? incrementLoginFailure('username', meta.username, meta) : null;
  const count = Math.max(
    ipFailure ? ipFailure.count : 0,
    usernameFailure ? usernameFailure.count : 0
  );
  let blocked = null;
  if (count >= LOGIN_FAILURE_LIMIT && validIp) {
    blocked = blockedIpRecord(validIp);
    if (!blocked) {
      if (!Array.isArray(state.blockedIps)) state.blockedIps = [];
      let region = '未知';
      let shouldLookup = false;
      if (isPrivateIp(validIp)) region = '本機／區域網路';
      else {
        const cached = ipRegionCache.get(validIp);
        if (cached && cached.expiresAt > Date.now()) region = cached.region;
        else { region = '查詢中'; shouldLookup = true; }
      }
      blocked = normalizeBlockedIp({
        ip: validIp,
        username: meta.username,
        region,
        device: parseDevice(req.headers['user-agent']),
        source: '登入失敗3次',
        blockedBy: '系統自動封鎖',
        createdAt: now()
      });
      state.blockedIps.unshift(blocked);
      if (shouldLookup) {
        const blockedId = blocked.id;
        setImmediate(async () => {
          const resolvedRegion = await lookupIpRegion(validIp);
          const target = (state.blockedIps || []).find(x => x.id === blockedId);
          if (target && target.region !== resolvedRegion) {
            target.region = resolvedRegion;
            await save();
          }
        });
      }
    }
  }
  return {
    ip: validIp,
    count,
    remaining: Math.max(0, LOGIN_FAILURE_LIMIT - count),
    blocked
  };
}

/* ---------- 儲存層 ---------- */
let state = emptyState();
let pgPool = null;
let saveQueue = Promise.resolve();

async function initStorage() {
  if (process.env.DATABASE_URL) {
    const { Pool } = require('pg');
    pgPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: /sslmode=require|neon\.tech/.test(process.env.DATABASE_URL)
        ? { rejectUnauthorized: false } : undefined
    });
    await pgPool.query('CREATE TABLE IF NOT EXISTS app_state (id INT PRIMARY KEY, data JSONB NOT NULL)');
    const r = await pgPool.query('SELECT data FROM app_state WHERE id = 1');
    if (r.rows.length) state = Object.assign(emptyState(), r.rows[0].data);
    else await pgPool.query('INSERT INTO app_state (id, data) VALUES (1, $1)', [JSON.stringify(state)]);
    const migrated = migrateRepairSheets();
    const migratedCats = migrateCategories();
    const migratedBrands = migrateBrands();
    const migratedSuppliers = migrateSuppliers();
    const migratedParts = migrateParts();
    const migratedSettings = migrateSettings();
    const migratedLoginLogs = migrateLoginLogs();
    const migratedBlockedIps = migrateBlockedIps();
    const migratedLoginFailures = migrateLoginFailures();
    const migratedPurchases = migratePurchases();
    const migratedSales = migrateSales();
    if (migrated || migratedCats || migratedBrands || migratedSuppliers || migratedParts || migratedSettings || migratedLoginLogs || migratedBlockedIps || migratedLoginFailures || migratedPurchases || migratedSales) await save();
    console.log('資料儲存：Neon Postgres');
  } else {
    try {
      state = Object.assign(emptyState(), JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')));
    } catch (e) { /* 首次啟動尚無檔案 */ }
    const migrated = migrateRepairSheets();
    const migratedCats = migrateCategories();
    const migratedBrands = migrateBrands();
    const migratedSuppliers = migrateSuppliers();
    const migratedParts = migrateParts();
    const migratedSettings = migrateSettings();
    const migratedLoginLogs = migrateLoginLogs();
    const migratedBlockedIps = migrateBlockedIps();
    const migratedLoginFailures = migrateLoginFailures();
    const migratedPurchases = migratePurchases();
    const migratedSales = migrateSales();
    if (migrated || migratedCats || migratedBrands || migratedSuppliers || migratedParts || migratedSettings || migratedLoginLogs || migratedBlockedIps || migratedLoginFailures || migratedPurchases || migratedSales) save();
    console.log('資料儲存：本機 JSON 檔 ' + DATA_FILE);
  }
}

function save() {
  const snapshot = JSON.stringify(state);
  saveQueue = saveQueue.then(async () => {
    if (pgPool) {
      await pgPool.query(
        'INSERT INTO app_state (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = $1',
        [snapshot]);
    } else {
      const tmp = DATA_FILE + '.tmp';
      fs.writeFileSync(tmp, snapshot);
      fs.renameSync(tmp, DATA_FILE);
    }
  }).catch(err => console.error('儲存失敗', err));
  return saveQueue;
}

/* ---------- 工具 ---------- */
const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const str = v => (v == null ? '' : String(v)).trim();
const isValidEmail = v => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

function hashSecret(secret) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(secret), salt, 64).toString('hex');
  return salt + ':' + hash;
}
function verifySecret(secret, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const calc = crypto.scryptSync(String(secret), salt, 64);
  const orig = Buffer.from(hash, 'hex');
  return calc.length === orig.length && crypto.timingSafeEqual(calc, orig);
}
function makeRecoveryCode() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const pick = () => Array.from(crypto.randomBytes(4), b => chars[b % chars.length]).join('');
  return pick() + '-' + pick() + '-' + pick();
}
function repairNumber() {
  let n;
  do { n = 'dr' + String(crypto.randomInt(0, 10000000000)).padStart(10, '0'); }
  while (state.repairs.some(r => r.number === n) ||
         (state.repairSheets || []).some(r => r.number === n));
  return n;
}
/* 維修單 LINE 通知：需同時設定 LINE_CHANNEL_ACCESS_TOKEN 與
 * LINE_NOTIFY_USER_ID（在 Render Environment 設定，勿寫入程式碼或貼聊天）。
 * 未設定或發送失敗只記錄 log（不含 token），不影響維修單建立或編輯儲存。 */
function sendLinePush(lines, logLabel, number) {
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  const userId = process.env.LINE_NOTIFY_USER_ID;
  if (!token || !userId) {
    console.log('LINE 通知未設定（缺 LINE_CHANNEL_ACCESS_TOKEN 或 LINE_NOTIFY_USER_ID），略過推播：' + number);
    return;
  }
  const payload = JSON.stringify({
    to: userId,
    messages: [{ type: 'text', text: lines.join('\n').slice(0, 5000) }]
  });
  const req = https.request({
    hostname: 'api.line.me',
    path: '/v2/bot/message/push',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload),
      Authorization: 'Bearer ' + token
    },
    timeout: 10000
  }, res => {
    let body = '';
    res.on('data', chunk => { body += chunk; });
    res.on('end', () => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        console.log('LINE ' + logLabel + '通知已推播：' + number);
      } else {
        console.error('LINE ' + logLabel + '通知失敗（HTTP ' + res.statusCode + '）：' + number + ' ' + body.slice(0, 200));
      }
    });
  });
  req.on('timeout', () => req.destroy(new Error('LINE API 連線逾時')));
  req.on('error', err => console.error('LINE ' + logLabel + '通知失敗：' + number + ' ' + err.message));
  req.end(payload);
}
function notifyLineNewRepair(doc) {
  const lines = ['🔧 新維修單通知'];
  const add = (label, value) => { if (str(value)) lines.push(label + '：' + str(value)); };
  add('維修單號', doc.number);
  add('帳號', doc.username);
  add('姓名', doc.name || doc.customerName);
  add('送修設備', doc.device);
  add('機器序號', doc.serialNumber);
  add('公司名稱', doc.company);
  add('公司電話', doc.companyPhone);
  add('預約送修日期', doc.appointmentDate);
  add('Line ID', doc.lineId);
  add('送修主旨', doc.subject);
  add('送修內容', doc.repairContent);
  sendLinePush(lines, '新維修單', doc.number);
}
/* 編輯維修單狀態由非已完成變更為已完成時通知管理者（只通知一次，
 * 狀態本來就是已完成或編輯其他欄位不重複通知；由呼叫端判斷狀態變更）。 */
function notifyLineRepairCompleted(doc) {
  const lines = ['✅ 維修單已完成'];
  const add = (label, value) => { if (str(value)) lines.push(label + '：' + str(value)); };
  add('維修單號', doc.number);
  add('帳號', doc.username);
  add('姓名', doc.name || doc.customerName);
  add('送修設備', doc.device);
  add('送修主旨', doc.subject);
  add('狀態', doc.status);
  sendLinePush(lines, '維修單已完成', doc.number);
}
function publicUser(u) {
  return { id: u.id, username: u.username, permission: u.permission, tabs: cleanTabs(u.tabs, u.permission), createdAt: u.createdAt };
}
function cleanTabs(tabs, permission) {
  // 權限 1 客戶只保留維修單管理：即使既有帳號已選其他分頁或請求夾帶，
  // 一律移除 dashboard／repairs／parts 等其他分頁，強制只剩 repairManage。
  if (permission !== 9) return DEFAULT_TABS_1.slice();
  if (!Array.isArray(tabs)) return DEFAULT_TABS_9.slice();
  const t = TABS.filter(x => tabs.includes(x));
  return t.length ? t : DEFAULT_TABS_9.slice();
}
function moveStock(part, delta, reason, ref) {
  part.quantity = num(part.quantity) + delta;
  state.stockMovements.push({
    id: uid(), partId: part.id, partName: part.name, delta,
    balance: part.quantity, reason, ref: ref || '', createdAt: now()
  });
}
function repairTotal(r) {
  const partsAmount = (r.items || []).reduce((s, i) => s + num(i.price) * num(i.quantity), 0);
  return Math.round((partsAmount + num(r.labor) + num(r.deposit)) * 1.05);
}
function stats() {
  const month = now().slice(0, 7);
  const active = state.repairs.filter(r => !['已取件', '取消'].includes(r.status));
  return {
    repairCount: state.repairs.length,
    activeRepairs: active.length,
    readyRepairs: state.repairs.filter(r => r.status === '待取件').length,
    customerCount: state.customers.length,
    supplierCount: state.suppliers.length,
    partCount: state.parts.length,
    categoryCount: (state.categories || []).length,
    brandCount: (state.brands || []).length,
    lowStock: state.parts.filter(p => num(p.quantity) <= num(p.safetyStock)).length,
    monthSales: state.sales.filter(s => (s.date || '').startsWith(month))
      .reduce((a, s) => a + num(s.total), 0),
    monthPurchases: state.purchases.filter(s => normalizePurchaseStatus(s.status) === '已進貨' && (s.date || '').startsWith(month))
      .reduce((a, s) => a + num(s.total), 0),
    monthRepairRevenue: state.repairs.filter(r => (r.createdAt || '').startsWith(month))
      .reduce((a, r) => a + repairTotal(r), 0),
    receivable: state.repairs.filter(r => r.status !== '取消')
      .reduce((a, r) => a + Math.max(0, repairTotal(r) - num(r.paid)), 0)
  };
}

/* ---------- session ---------- */
function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
function currentUser(req) {
  const token = parseCookies(req).session;
  if (!token) return null;
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const s = state.sessions.find(x => x.tokenHash === hash && x.expiresAt > now());
  if (!s) return null;
  return state.users.find(u => u.id === s.userId) || null;
}
function startSession(res, user) {
  const token = crypto.randomBytes(32).toString('hex');
  state.sessions = state.sessions.filter(s => s.expiresAt > now());
  state.sessions.push({
    tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
    userId: user.id,
    expiresAt: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString()
  });
  res.setHeader('Set-Cookie',
    `session=${token}; HttpOnly; Path=/; Max-Age=${30 * 24 * 3600}; SameSite=Lax` +
    (process.env.NODE_ENV === 'production' ? '; Secure' : ''));
}

/* ---------- HTTP 基礎 ---------- */
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > 25 * 1024 * 1024) { reject(new Error('資料太大，圖片請縮小後再上傳')); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new Error('請求格式錯誤')); }
    });
    req.on('error', reject);
  });
}
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const bad = msg => { throw new HttpError(400, msg); };

function requireLogin(req) {
  const u = currentUser(req);
  if (!u) throw new HttpError(401, '請先登入');
  return u;
}
function requireAdmin(req) {
  const u = requireLogin(req);
  if (u.permission !== 9) throw new HttpError(403, '權限 1 客戶只能查看，不能新增、修改或刪除');
  return u;
}

/* ---------- 資料回傳（依選擇分頁過濾） ---------- */
function statePayload(user, req) {
  const tabs = cleanTabs(user.tabs, user.permission);
  const data = {};
  const map = {
    repairManage: 'repairSheets', repairs: 'repairs', customers: 'customers', suppliers: 'suppliers',
    parts: 'parts', purchases: 'purchases', sales: 'sales'
  };
  for (const [tab, key] of Object.entries(map)) if (tabs.includes(tab)) data[key] = state[key];
  // 權限 1 客戶：只有維修單管理，只回傳自己帳號的獨立維修單
  // （帳號相符，或連結到註冊客戶資料）；不回傳維修工單
  if (user.permission === 1) {
    delete data.repairs;
    if (!tabs.includes('repairManage')) delete data.repairSheets;
    if (data.repairSheets) {
      const myCustomerIds = state.customers.filter(c => c.username === user.username).map(c => c.id);
      data.repairSheets = data.repairSheets.filter(r =>
        r.username === user.username || myCustomerIds.includes(r.customerId));
    }
  }
  // 權限 1 不回傳任何客戶清單（新增維修直接帶入下方本人 profile）
  if (user.permission === 1) {
    delete data.parts; delete data.stockMovements; delete data.customers; delete data.categories; delete data.brands; delete data.suppliers;
  }
  if (tabs.includes('users')) {
    data.users = state.users.map(publicUser);
    if (user.permission === 9) data.resetRequests = state.resetRequests;
  }
  // 一般設定只回傳給權限 9 且已選擇「設定」分頁的管理者；權限 1 不回傳設定資料
  if (user.permission === 9 && tabs.includes('settings')) {
    data.settings = publicSiteSettings();
    data.loginLogs = (state.loginLogs || []).slice(0, LOGIN_LOG_LIMIT);
    data.blockedIps = state.blockedIps || [];
    data.currentIp = req ? requestIp(req) : '';
  }
  if (tabs.includes('parts')) data.stockMovements = state.stockMovements.slice(-200);
  // 管理者操作進貨/銷貨/工單/新增維修選擇客戶時需要選項清單，即使該分頁被隱藏
  if (user.permission === 9) {
    data.parts = data.parts || state.parts;
    data.customers = data.customers || state.customers;
    data.suppliers = data.suppliers || state.suppliers;
    data.categories = state.categories || [];
    data.brands = state.brands || [];
  }
  return {
    user: publicUser(user), tabs, data,
    // 本人註冊資料（供新增維修單預填，只回傳給本人）
    profile: (() => {
      const c = state.customers.find(x => x.username === user.username) || {};
      return {
        // 本人識別（供權限 1 新增維修直接帶入本人資料，只含自己）
        id: c.id || '', customerId: c.id || '', username: user.username,
        name: user.name || c.name || '', address: user.address || c.address || '',
        phone: user.phone || c.phone || '', email: user.email || c.email || '',
        lineId: user.lineId || c.lineId || '',
        company: c.company || '', companyPhone: c.companyPhone || c.phone || user.phone || ''
      };
    })(),
    // 權限 1 沒有總覽權限，不回傳 stats／報表等營收資料
    stats: (user.permission === 9 && (tabs.includes('dashboard') || tabs.includes('reports')))
      ? stats()
      : null,
    report: (user.permission === 9 && tabs.includes('reports')) ? buildReport() : null
  };
}
function buildReport() {
  const months = {};
  const bump = (date, key, amt) => {
    const m = (date || '').slice(0, 7); if (!m) return;
    months[m] = months[m] || { month: m, sales: 0, purchases: 0, repairs: 0 };
    months[m][key] += amt;
  };
  state.sales.forEach(s => bump(s.date, 'sales', num(s.total)));
  state.purchases.filter(s => normalizePurchaseStatus(s.status) === '已進貨').forEach(s => bump(s.date, 'purchases', num(s.total)));
  state.repairs.forEach(r => bump(r.createdAt, 'repairs', repairTotal(r)));
  const topParts = {};
  [...state.sales, ...state.repairs].forEach(doc => (doc.items || []).forEach(i => {
    topParts[i.name] = (topParts[i.name] || 0) + num(i.quantity);
  }));
  return {
    months: Object.values(months).sort((a, b) => b.month.localeCompare(a.month)).slice(0, 12),
    topParts: Object.entries(topParts).map(([name, quantity]) => ({ name, quantity }))
      .sort((a, b) => b.quantity - a.quantity).slice(0, 10),
    totalSales: state.sales.reduce((a, s) => a + num(s.total), 0),
    totalPurchases: state.purchases.filter(s => normalizePurchaseStatus(s.status) === '已進貨').reduce((a, s) => a + num(s.total), 0),
    totalRepairs: state.repairs.reduce((a, r) => a + repairTotal(r), 0)
  };
}

/* ---------- 明細處理（進貨/銷貨/工單共用） ---------- */
function normalizeItems(items, priceField) {
  if (!Array.isArray(items) || !items.length) bad('請至少加入一項零件');
  return items.map(i => {
    const part = state.parts.find(p => p.id === i.partId);
    if (!part) bad('找不到所選零件');
    const quantity = num(i.quantity);
    if (quantity <= 0) bad('零件數量必須大於 0');
    return {
      part, quantity,
      price: i[priceField] == null || i[priceField] === '' ? num(part.price) : num(i[priceField]),
      image: str(i.image)
    };
  });
}
function snapshotItems(norm) {
  return norm.map(n => ({
    partId: n.part.id, name: n.part.name, category: n.part.category || '',
    categoryId: n.part.categoryId || '',
    mainCategory: n.part.mainCategory || '', mainCategoryId: n.part.mainCategoryId || '',
    childCategory: n.part.childCategory || '', childCategoryId: n.part.childCategoryId || '',
    categoryImage: ((state.categories || []).find(c => c.id === n.part.categoryId) || {}).image || '',
    brand: n.part.brand || '', brandId: n.part.brandId || '',
    brandImage: ((state.brands || []).find(b => b.id === n.part.brandId) || {}).image || n.part.brandImage || '',
    quantity: n.quantity, price: n.price,
    image: n.image || n.part.image || ''
  }));
}
function applyItemImages(norm) {
  norm.forEach(n => { if (n.image) n.part.image = n.image; });
}

/* ---------- API ---------- */
async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const seg = parts[1] || '';
  const id = parts[2] || '';
  const action = parts[3] || '';
  const method = req.method;
  const body = method === 'GET' ? {} : await readBody(req);
  // 被封鎖 IP 連登入與既有 session 存取都拒絕（公開品牌資訊也不例外）。
  assertIpNotBlocked(req);

  // 公開網站品牌資訊（名稱／說明／圖示）：供登入頁、頁面標題與 favicon 套用；
  // 這是公開顯示資訊，不含任何帳號或業務資料，修改仍限權限 9（見 /api/settings）。
  if (seg === 'site' && method === 'GET') {
    return sendJson(res, 200, { site: publicSiteSettings() });
  }

  if (seg === 'state' && method === 'GET') {
    if (!state.users.length) return sendJson(res, 200, { needsSetup: true, site: publicSiteSettings() });
    const user = currentUser(req);
    if (!user) return sendJson(res, 200, { needsLogin: true, site: publicSiteSettings() });
    return sendJson(res, 200, statePayload(user, req));
  }

  /* 一般設定（權限 9；權限 1 不能查看或修改，state 也不回傳設定資料） */
  if (seg === 'settings') {
    const me = requireAdmin(req);
    if (method === 'GET' && !id) {
      return sendJson(res, 200, { ok: true, settings: publicSiteSettings() });
    }
    if ((method === 'PUT' || method === 'POST') && !id) {
      const siteName = str(body.siteName);
      const siteDescription = str(body.siteDescription);
      const siteIcon = str(body.siteIcon);
      if (!siteName) bad('請輸入網站名稱');
      if (siteName.length > 80) bad('網站名稱太長，請控制在 80 個字元以內');
      if (siteDescription.length > 300) bad('網站說明太長，請控制在 300 個字元以內');
      if (siteIcon && !/^data:image\/(png|jpeg|jpg|webp|gif);base64,/.test(siteIcon)) {
        bad('網站圖示格式不正確，請重新上傳圖片');
      }
      if (siteIcon.length > 2 * 1024 * 1024) bad('網站圖示檔案太大，請縮小後再上傳');
      state.settings = { siteName, siteDescription, siteIcon };
      await save();
      return sendJson(res, 200, { ok: true, settings: publicSiteSettings(), site: publicSiteSettings(), ...statePayload(me, req) });
    }
    throw new HttpError(404, '找不到操作');
  }

  /* IP管理登入紀錄清除（僅權限 9；權限 1 不回傳紀錄也不能清除） */
  if (seg === 'login-logs') {
    const me = requireAdmin(req);
    if (method === 'DELETE' && !id) {
      state.loginLogs = [];
      await save();
      return sendJson(res, 200, { ok: true, ...statePayload(me, req) });
    }
    throw new HttpError(404, '找不到操作');
  }

  /* IP封鎖／解除（僅權限 9；權限 1 不回傳封鎖清單也不能操作） */
  if (seg === 'blocked-ips') {
    const me = requireAdmin(req);
    if (!Array.isArray(state.blockedIps)) state.blockedIps = [];
    if (method === 'GET' && !id) {
      return sendJson(res, 200, { ok: true, blockedIps: state.blockedIps, ...statePayload(me, req) });
    }
    if (method === 'POST' && !id) {
      const log = body.logId
        ? (state.loginLogs || []).find(x => x.id === str(body.logId))
        : null;
      if (body.logId && !log) throw new HttpError(404, '找不到登入紀錄');
      const ip = normalizeIp(log ? log.ip : body.ip);
      if (!net.isIP(ip)) bad('IP 格式不正確，無法封鎖');
      if (ip === requestIp(req)) {
        bad('不能封鎖自己目前的 IP，以免把自己鎖在系統外');
      }
      let record = blockedIpRecord(ip);
      if (!record) {
        const source = log || (state.loginLogs || []).find(x => normalizeIp(x.ip) === ip) || {};
        record = normalizeBlockedIp({
          ip,
          username: source.username,
          region: source.region,
          device: source.device,
          source: '手動封鎖',
          blockedBy: me.username,
          createdAt: now()
        });
        state.blockedIps.unshift(record);
        await save();
      }
      return sendJson(res, 200, { ok: true, blockedIp: record, blockedIps: state.blockedIps, ...statePayload(me, req) });
    }
    if (method === 'DELETE' && (id || body.ip)) {
      const ip = normalizeIp(body.ip);
      const idx = state.blockedIps.findIndex(x => x.id === id || (ip && normalizeIp(x.ip) === ip));
      if (idx < 0) throw new HttpError(404, '找不到已封鎖 IP');
      const [removed] = state.blockedIps.splice(idx, 1);
      // 解除後重新給予 3 次嘗試機會，避免下一次失敗立即再次封鎖。
      clearLoginFailures(removed.ip, removed.username);
      await save();
      return sendJson(res, 200, { ok: true, unblockedIp: removed, blockedIps: state.blockedIps, ...statePayload(me, req) });
    }
    throw new HttpError(404, '找不到操作');
  }

  if (seg === 'setup' && method === 'POST') {
    if (state.users.length) bad('系統已建立第一位管理者，請直接登入');
    const username = str(body.username), password = String(body.password || '');
    if (!username || password.length < 6) bad('請輸入帳號，密碼至少 6 個字元');
    const recoveryCode = makeRecoveryCode();
    const user = {
      id: uid(), username, passwordHash: hashSecret(password),
      recoveryHash: hashSecret(recoveryCode.toUpperCase()),
      permission: 9, tabs: DEFAULT_TABS_9.slice(), settingsTabAdded: true, createdAt: now()
    };
    state.users.push(user);
    startSession(res, user);
    recordLogin(req, user);
    await save();
    return sendJson(res, 200, { ok: true, recoveryCode, ...statePayload(user, req) });
  }

  if (seg === 'login' && method === 'POST') {
    const username = str(body.username);
    const user = state.users.find(u => u.username === username);
    if (!user || !verifySecret(String(body.password || ''), user.passwordHash)) {
      const failure = registerLoginFailure(req, username);
      await save();
      if (failure.blocked) {
        throw new HttpError(403,
          '使用者帳號或密碼不正確已達 3 次，此 IP 已被封鎖，無法登入。' +
          '請管理者到「設定／IP管理」解除；若您是管理者，請改用其他網路登入後解除。');
      }
      if (failure.count >= LOGIN_FAILURE_LIMIT) {
        throw new HttpError(403,
          '使用者帳號或密碼不正確已達 3 次，無法登入。' +
          '請管理者到「設定／IP管理」確認封鎖狀態；若您是管理者，請改用其他網路登入後解除。');
      }
      throw new HttpError(401,
        '使用者帳號或密碼不正確（已連續失敗 ' + failure.count +
        ' 次，還可嘗試 ' + failure.remaining + ' 次，達 3 次將封鎖此 IP）');
    }
    clearLoginFailures(requestIp(req), user.username);
    startSession(res, user);
    recordLogin(req, user);
    await save();
    return sendJson(res, 200, { ok: true, ...statePayload(user, req) });
  }

  /* 新增維修帳號（未登入註冊，固定權限 1 客戶） */
  if (seg === 'register' && method === 'POST') {
    if (!state.users.length) bad('系統尚未建立第一位後臺管理者，請先完成首次設定');
    const username = str(body.username);
    const password = String(body.password || '');
    const name = str(body.name);
    const address = str(body.address);
    const phone = str(body.phone);
    const email = str(body.email);
    const lineId = str(body.lineId);
    if (!username) bad('請輸入維修帳號');
    if (password.length < 6) bad('維修密碼至少 6 個字元');
    if (!name) bad('請輸入姓名');
    if (!phone) bad('請輸入手機號碼');
    if (!isValidEmail(email)) bad('E-mail 格式不正確，請輸入含 @ 與網域的完整 E-mail');
    if (state.users.some(u => u.username === username)) bad('維修帳號已存在，請換一個帳號');
    const recoveryCode = makeRecoveryCode();
    const user = {
      id: uid(), username, passwordHash: hashSecret(password),
      recoveryHash: hashSecret(recoveryCode.toUpperCase()),
      permission: 1, tabs: DEFAULT_TABS_1.slice(), createdAt: now(),
      name, address, phone, email, lineId
    };
    state.users.push(user);
    state.customers.push({
      id: uid(), name, phone, email, address, lineId,
      username, note: '維修帳號：' + username, createdAt: now()
    });
    await save();
    return sendJson(res, 200, { ok: true, username, recoveryCode });
  }

  if (seg === 'logout' && method === 'POST') {
    const token = parseCookies(req).session;
    if (token) {
      const hash = crypto.createHash('sha256').update(token).digest('hex');
      state.sessions = state.sessions.filter(s => s.tokenHash !== hash);
      await save();
    }
    res.setHeader('Set-Cookie', 'session=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax');
    return sendJson(res, 200, { ok: true });
  }

  if (seg === 'forgot' && id === 'request' && method === 'POST') {
    const username = str(body.username);
    if (username && state.users.some(u => u.username === username) &&
        !state.resetRequests.some(r => r.username === username)) {
      state.resetRequests.push({ id: uid(), username, createdAt: now() });
      await save();
    }
    return sendJson(res, 200, { ok: true, message: '若帳號存在，已送出申請，請後臺管理者確認身分後重設密碼。' });
  }

  if (seg === 'forgot' && id === 'reset' && method === 'POST') {
    const user = state.users.find(u => u.username === str(body.username));
    const code = str(body.recoveryCode).toUpperCase();
    const password = String(body.newPassword || '');
    if (!user || !verifySecret(code, user.recoveryHash)) {
      throw new HttpError(400, '帳號或復原碼不正確');
    }
    if (password.length < 6) bad('新密碼至少 6 個字元');
    const recoveryCode = makeRecoveryCode();
    user.passwordHash = hashSecret(password);
    user.recoveryHash = hashSecret(recoveryCode.toUpperCase());
    state.sessions = state.sessions.filter(s => s.userId !== user.id);
    state.resetRequests = state.resetRequests.filter(r => r.username !== user.username);
    startSession(res, user);
    recordLogin(req, user);
    await save();
    return sendJson(res, 200, { ok: true, recoveryCode, ...statePayload(user, req) });
  }

  if (seg === 'me' && id === 'tabs' && method === 'POST') {
    const user = requireLogin(req);
    if (!Array.isArray(body.tabs) || !body.tabs.some(t => TABS.includes(t))) bad('至少選擇一個分頁');
    user.tabs = cleanTabs(body.tabs, user.permission);
    await save();
    return sendJson(res, 200, { ok: true, ...statePayload(user, req) });
  }

  /* 使用者管理（權限 9） */
  if (seg === 'users') {
    const me = requireAdmin(req);
    if (method === 'POST' && !id) {
      const username = str(body.username), password = String(body.password || '');
      if (!username || password.length < 6) bad('請輸入帳號，密碼至少 6 個字元');
      if (state.users.some(u => u.username === username)) bad('帳號已存在');
      if (![1, 9].includes(num(body.permission))) bad('請先選擇啟用權限 1 或權限 9');
      const permission = num(body.permission);
      const recoveryCode = makeRecoveryCode();
      const user = {
        id: uid(), username, passwordHash: hashSecret(password),
        recoveryHash: hashSecret(recoveryCode.toUpperCase()),
        permission, tabs: cleanTabs(body.tabs, permission), settingsTabAdded: true, createdAt: now()
      };
      state.users.push(user);
      await save();
      return sendJson(res, 200, { ok: true, ...statePayload(me, req), recoveryCode, createdUser: publicUser(user) });
    }
    const target = state.users.find(u => u.id === id);
    if (!target) throw new HttpError(404, '找不到使用者');
    const admins = state.users.filter(u => u.permission === 9);
    if (method === 'PUT' && !action) {
      const username = str(body.username) || target.username;
      if (state.users.some(u => u.id !== id && u.username === username)) bad('帳號已存在');
      if ([1, 9].includes(num(body.permission)) && num(body.permission) !== target.permission) {
        if (target.permission === 9 && admins.length <= 1) bad('最後一位後臺管理者不能改為權限 1');
        target.permission = num(body.permission);
      }
      target.username = username;
      target.tabs = cleanTabs(body.tabs || target.tabs, target.permission);
      if (target.permission === 9 && !target.settingsTabAdded) {
        if (!target.tabs.includes('settings')) target.tabs = TABS.filter(t => target.tabs.includes(t) || t === 'settings');
        target.settingsTabAdded = true;
      }
      if (body.password) {
        if (String(body.password).length < 6) bad('密碼至少 6 個字元');
        target.passwordHash = hashSecret(String(body.password));
      }
      await save();
      return sendJson(res, 200, { ok: true, ...statePayload(me, req) });
    }
    if (method === 'POST' && action === 'permission') {
      if (![1, 9].includes(num(body.permission))) bad('請選擇權限 1 或權限 9');
      if (target.permission === 9 && num(body.permission) === 1 && admins.length <= 1) {
        bad('最後一位後臺管理者不能改為權限 1');
      }
      target.permission = num(body.permission);
      target.tabs = cleanTabs(target.tabs, target.permission);
      if (target.permission === 9 && !target.settingsTabAdded) {
        if (!target.tabs.includes('settings')) target.tabs = TABS.filter(t => target.tabs.includes(t) || t === 'settings');
        target.settingsTabAdded = true;
      }
      await save();
      return sendJson(res, 200, { ok: true, ...statePayload(me, req) });
    }
    if (method === 'POST' && action === 'reset-password') {
      if (String(body.password || '').length < 6) bad('新密碼至少 6 個字元');
      target.passwordHash = hashSecret(String(body.password));
      state.sessions = state.sessions.filter(s => s.userId !== target.id);
      state.resetRequests = state.resetRequests.filter(r => r.username !== target.username);
      await save();
      return sendJson(res, 200, { ok: true, ...statePayload(me, req) });
    }
    if (method === 'POST' && action === 'recovery') {
      const recoveryCode = makeRecoveryCode();
      target.recoveryHash = hashSecret(recoveryCode.toUpperCase());
      await save();
      return sendJson(res, 200, { ok: true, recoveryCode, ...statePayload(me, req) });
    }
    if (method === 'DELETE' && !action) {
      if (target.id === me.id) bad('不能刪除自己的帳號');
      if (target.permission === 9 && admins.length <= 1) bad('不能刪除最後一位後臺管理者');
      state.users = state.users.filter(u => u.id !== id);
      state.sessions = state.sessions.filter(s => s.userId !== id);
      await save();
      return sendJson(res, 200, { ok: true, ...statePayload(me, req) });
    }
    throw new HttpError(404, '找不到操作');
  }

  /* 清除庫存異動紀錄（權限 9；只清除紀錄，不影響零件庫存數量） */
  if (seg === 'stock-movements') {
    const me = requireAdmin(req);
    if (method === 'DELETE' && !id) {
      state.stockMovements = [];
      await save();
      return sendJson(res, 200, { ok: true, ...statePayload(me, req) });
    }
    throw new HttpError(404, '找不到操作');
  }

  /* 零件分類 CRUD（權限 9；權限 1 不回傳分類、也不能新增/編輯/刪除） */
  if (seg === 'categories') {
    const me = requireAdmin(req);
    if (!Array.isArray(state.categories)) state.categories = [];
    const validateCategoryImage = image => {
      if (!image) return '';
      if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,/.test(image)) {
        bad('分類圖片格式不正確，請重新上傳圖片');
      }
      if (image.length > 2 * 1024 * 1024) bad('分類圖片檔案太大，請縮小後再上傳');
      return image;
    };
    const validateCategoryParent = (parentId, selfId) => {
      const pid = str(parentId);
      if (!pid) return '';
      if (pid === selfId) bad('上層分類不能選自己');
      const parent = state.categories.find(c => c.id === pid);
      if (!parent) bad('上層分類不存在，請重新選擇上層分類');
      // 不能選自己的子分類（沿上層往上走會回到自己）避免循環
      const seen = new Set();
      let cur = parent;
      while (cur && !seen.has(cur.id)) {
        if (cur.id === selfId) bad('上層分類不能選自己的子分類');
        seen.add(cur.id);
        cur = cur.parentId
          ? state.categories.find(c => c.id === cur.parentId) : null;
      }
      return pid;
    };
    const validateCategoryName = (name, excludeId) => {
      if (!name) bad('請輸入分類名稱');
      if (state.categories.some(c => c.id !== excludeId &&
          c.name.trim().toLowerCase() === name.toLowerCase())) {
        bad('分類名稱已存在，請換一個分類名稱');
      }
    };
    if (method === 'POST' && !id) {
      const name = str(body.name);
      validateCategoryName(name, '');
      const cat = normalizeCategory({
        name,
        image: validateCategoryImage(str(body.image)),
        parentId: validateCategoryParent(body.parentId, '')
      });
      // 子分類ID 系統自動產生（唯讀，忽略請求夾帶）：新子分類接續下一個號碼
      if (cat.parentId) cat.subCategoryId = makeSubCategoryId();
      state.categories.push(cat);
      renumberSubCategories();
      await save();
      return sendJson(res, 200, { ok: true, item: cat, ...statePayload(me, req) });
    }
    const cat = state.categories.find(x => x.id === id);
    if (!cat) throw new HttpError(404, '找不到分類');
    if (method === 'PUT') {
      const name = str(body.name);
      validateCategoryName(name, cat.id);
      // 分類ID（id、categoryId 與 subCategoryId）唯讀：忽略請求夾帶的變更
      const wasSubCategory = !!cat.parentId;
      cat.name = name;
      cat.image = validateCategoryImage(str(body.image));
      if (body.parentId !== undefined) {
        cat.parentId = validateCategoryParent(body.parentId, cat.id);
      }
      // 主分類改成子分類時排到最後接續編號；改回主分類時清除子分類ID，
      // 其餘子分類重新排齊。原本就是子分類（只換上層）保留原編號順序。
      if (cat.parentId && !wasSubCategory) cat.subCategoryId = makeSubCategoryId();
      renumberSubCategories();
      cat.updatedAt = now();
      // 分類改名／換上層時，同步零件主／子分類連結與名稱快照
      syncAllPartCategoryLinks();
      await save();
      return sendJson(res, 200, { ok: true, item: cat, ...statePayload(me, req) });
    }
    if (method === 'DELETE') {
      const children = state.categories.filter(c => c.parentId === cat.id);
      if (children.length) {
        bad(`此分類尚有 ${children.length} 個子分類，請先把子分類改到其他上層分類或刪除子分類後再刪除`);
      }
      const used = state.parts.filter(part =>
        part.categoryId === cat.id || part.mainCategoryId === cat.id ||
        part.childCategoryId === cat.id ||
        (!part.categoryId && str(part.category) === cat.name));
      if (used.length) {
        bad(`此分類尚有 ${used.length} 個零件使用中，請先把零件改到其他分類後再刪除`);
      }
      state.categories = state.categories.filter(x => x.id !== id);
      // 刪除後分類ID 與子分類ID 都重新排成 0、1、2…，不跳號；
      // 零件以內部 id 連結，不受影響
      renumberCategories();
      renumberSubCategories();
      await save();
      return sendJson(res, 200, { ok: true, ...statePayload(me, req) });
    }
    throw new HttpError(404, '找不到操作');
  }

  /* 零件廠牌 CRUD（權限 9；權限 1 不回傳廠牌、也不能新增/編輯/刪除） */
  if (seg === 'brands') {
    const me = requireAdmin(req);
    if (!Array.isArray(state.brands)) state.brands = [];
    const validateBrandImage = image => {
      if (!image) return '';
      if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,/.test(image)) {
        bad('廠牌圖片格式不正確，請重新上傳圖片');
      }
      if (image.length > 2 * 1024 * 1024) bad('廠牌圖片檔案太大，請縮小後再上傳');
      return image;
    };
    const validateBrandName = (name, excludeId) => {
      if (!name) bad('請輸入廠牌名稱');
      if (state.brands.some(b => b.id !== excludeId &&
          b.name.trim().toLowerCase() === name.toLowerCase())) {
        bad('廠牌名稱已存在，請換一個廠牌名稱');
      }
    };
    if (method === 'POST' && !id) {
      const name = str(body.name);
      validateBrandName(name, '');
      const brand = normalizeBrand({
        name,
        image: validateBrandImage(str(body.image))
      });
      state.brands.push(brand);
      await save();
      return sendJson(res, 200, { ok: true, item: brand, ...statePayload(me, req) });
    }
    const brand = state.brands.find(x => x.id === id);
    if (!brand) throw new HttpError(404, '找不到廠牌');
    if (method === 'PUT') {
      const name = str(body.name);
      validateBrandName(name, brand.id);
      // 廠牌ID（id 與 brandId）唯讀：忽略請求夾帶的變更
      brand.name = name;
      brand.image = validateBrandImage(str(body.image));
      brand.updatedAt = now();
      // 廠牌改名／換圖時同步零件上的廠牌名稱與圖片快照
      state.parts.forEach(part => {
        if (part.brandId === brand.id) {
          part.brand = brand.name;
          part.brandImage = brand.image;
        }
      });
      await save();
      return sendJson(res, 200, { ok: true, item: brand, ...statePayload(me, req) });
    }
    if (method === 'DELETE') {
      const used = state.parts.filter(part =>
        part.brandId === brand.id || (!part.brandId && str(part.brand) === brand.name));
      if (used.length) {
        bad(`此廠牌尚有 ${used.length} 個零件使用中，請先把零件改到其他廠牌後再刪除`);
      }
      state.brands = state.brands.filter(x => x.id !== id);
      // 刪除後重新排成 0、1、2…，不跳號；零件以內部 id 連結，不受影響
      renumberBrands();
      await save();
      return sendJson(res, 200, { ok: true, ...statePayload(me, req) });
    }
    throw new HttpError(404, '找不到操作');
  }

  /* 客戶 / 供應商 / 零件 CRUD（權限 9） */
  const collections = {
    customers: ['name', 'phone', 'email', 'address', 'lineId', 'username', 'company', 'companyPhone', 'note'],
    suppliers: ['company', 'companyPhone', 'mobile', 'lineId', 'address', 'contact', 'note'],
    parts: ['category', 'categoryId', 'mainCategory', 'mainCategoryId',
      'childCategory', 'childCategoryId', 'brand', 'brandId', 'name', 'image',
      'brandImage', 'supplierId', 'note']
  };
  if (collections[seg]) {
    const me = requireAdmin(req);
    const list = state[seg];
    const pick = src => {
      const o = {};
      collections[seg].forEach(f => { o[f] = str(src[f]); });
      if (seg === 'parts') {
        // 表單已刪除零件數量欄位：未送 quantity 時不覆蓋，編輯保留原庫存、新增預設 0
        if (src.quantity !== undefined && src.quantity !== null && src.quantity !== '') o.quantity = num(src.quantity);
        o.price = num(src.price);
        o.safetyStock = num(src.safetyStock);
      }
      return o;
    };
    const validate = o => {
      if (seg === 'customers' && !o.name) bad('請輸入客戶名稱');
      if (seg === 'customers' && !isValidEmail(o.email)) bad('E-mail 格式不正確，請輸入含 @ 與網域的完整 E-mail');
      if (seg === 'suppliers' && !o.company) bad('請輸入公司名稱');
      if (seg === 'parts' && !o.name) bad('請輸入零件名稱');
    };
    /* 零件分類兩段選擇：先選主分類（mainCategoryId），再選零件子分類
     * （childCategoryId，可不選）。子分類必須屬於所選主分類之下；
     * 舊版只送 categoryId 或分類文字時，自動對應主／子分類，
     * 分類文字找不到對應分類時自動建立主分類並連結，不遺失。 */
    const resolvePartCategory = o => {
      if (seg !== 'parts') return o;
      if (!Array.isArray(state.categories)) state.categories = [];
      const findCat = id => state.categories.find(c => c.id === id) || null;
      if (o.childCategoryId) {
        const child = findCat(o.childCategoryId);
        if (!child) bad('找不到所選零件子分類，請重新選擇');
        if (!child.parentId) bad('所選零件子分類不是子分類，請重新選擇');
        const root = categoryRootOf(child);
        if (o.mainCategoryId && root.id !== o.mainCategoryId) {
          bad('零件子分類不屬於所選主分類，請重新選擇');
        }
        setPartCategoryLinks(o, child);
        return o;
      }
      if (o.mainCategoryId) {
        const main = findCat(o.mainCategoryId);
        if (!main) bad('找不到所選主分類，請重新選擇');
        // 若誤送子分類當主分類，自動對應其主分類＋子分類
        setPartCategoryLinks(o, main);
        return o;
      }
      if (o.categoryId) {
        const cat = findCat(o.categoryId);
        if (!cat) bad('找不到所選零件分類，請重新選擇');
        setPartCategoryLinks(o, cat);
        return o;
      }
      if (o.category) {
        let cat = state.categories.find(c => c.name === o.category);
        if (!cat) {
          cat = normalizeCategory({ name: o.category, image: '' });
          state.categories.push(cat);
        }
        setPartCategoryLinks(o, cat);
      } else {
        o.category = '';
        setPartCategoryLinks(o, null);
      }
      return o;
    };
    /* 零件廠牌：優先用下拉選擇的 brandId；舊版只送廠牌文字時，
     * 找同名廠牌、沒有就自動建立（帶入舊共用圖片）並連結，舊廠牌文字不遺失。 */
    const resolvePartBrand = o => {
      if (seg !== 'parts') return o;
      if (!Array.isArray(state.brands)) state.brands = [];
      if (o.brandId) {
        const brand = state.brands.find(b => b.id === o.brandId);
        if (!brand) bad('找不到所選零件廠牌，請重新選擇');
        o.brand = brand.name;
        o.brandImage = brand.image;
        return o;
      }
      if (o.brand) {
        let brand = state.brands.find(b => b.name.toLowerCase() === o.brand.toLowerCase());
        if (!brand) {
          brand = normalizeBrand({ name: o.brand, image: o.brandImage || '' });
          state.brands.push(brand);
        } else if (!brand.image && o.brandImage) {
          brand.image = o.brandImage;
          state.parts.forEach(p => { if (p.brandId === brand.id) p.brandImage = brand.image; });
        }
        o.brandId = brand.id;
        o.brand = brand.name;
        o.brandImage = brand.image;
      } else {
        o.brandId = '';
        o.brand = '';
        o.brandImage = '';
      }
      return o;
    };
    /* 零件供應商串接：下拉選擇的 supplierId 為供應商內部 id，
     * 顯示的供應商ID 即該供應商目前的公司ID，刪除重排後自動同步；
     * 未選供應商可空白，選了不存在的供應商則擋下。 */
    const resolvePartSupplier = o => {
      if (seg !== 'parts') return o;
      if (!o.supplierId) { o.supplierId = ''; return o; }
      const supplier = state.suppliers.find(x => x.id === o.supplierId);
      if (!supplier) bad('找不到所選供應商，請重新選擇');
      o.supplierId = supplier.id;
      return o;
    };
    if (method === 'POST' && !id) {
      // 供應商公司ID／零件ID 系統自動產生（純數字從 0 開始）；
      // pick 不含 companyId／partId，請求夾帶會被忽略
      const o = { id: uid(), ...(seg === 'parts' ? { quantity: 0, partId: makePartId() } : {}),
        ...(seg === 'suppliers' ? { companyId: makeCompanyId() } : {}), ...pick(body), createdAt: now() };
      validate(o);
      resolvePartCategory(o);
      resolvePartBrand(o);
      resolvePartSupplier(o);
      list.push(o);
      let autoPurchase = null;
      if (seg === 'parts') {
        moveStock(o, 0, '新增零件', '');
        // 新增零件自動導入進貨「未進貨管理」：建立一筆未進貨進貨單
        // （數量 1、單價帶零件單價、供應商帶零件供應商），未進貨不入庫；
        // 編輯零件（PUT）不觸發。與零件同一次 save()，不會只建一半。
        const supplier = state.suppliers.find(s => s.id === o.supplierId);
        const norm = [{ part: o, quantity: 1, price: num(o.price), image: '' }];
        autoPurchase = {
          id: uid(), supplierId: o.supplierId || '',
          supplierName: supplier ? supplier.company : '',
          date: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' }),
          note: '新增零件自動建立',
          items: snapshotItems(norm),
          total: norm.reduce((a, n) => a + n.price * n.quantity, 0),
          createdAt: now(), status: '未進貨', receivedAt: '', shortage: false
        };
        state.purchases.unshift(autoPurchase);
      }
      await save();
      return sendJson(res, 200, { ok: true, item: o, autoPurchase, ...statePayload(me, req) });
    }
    const item = list.find(x => x.id === id);
    if (!item) throw new HttpError(404, '找不到資料');
    if (method === 'PUT') {
      const beforeQty = seg === 'parts' ? num(item.quantity) : 0;
      const updated = { ...item, ...pick(body) };
      validate(updated);
      resolvePartCategory(updated);
      resolvePartBrand(updated);
      resolvePartSupplier(updated);
      Object.assign(item, updated);
      // 公司ID 唯讀：pick 不含 companyId，編輯保留原編號；舊資料缺編號時補下一個號碼
      if (seg === 'suppliers' && !(Number.isInteger(item.companyId) && item.companyId >= 0)) {
        item.companyId = makeCompanyId();
      }
      // 零件ID 唯讀：pick 不含 partId，編輯保留原編號；舊資料缺編號時補下一個號碼
      if (seg === 'parts' && !(Number.isInteger(item.partId) && item.partId >= 0)) {
        item.partId = makePartId();
      }
      if (seg === 'parts') {
        if (item.quantity !== beforeQty) moveStock(item, 0, '盤點調整', '');
      }
      await save();
      return sendJson(res, 200, { ok: true, item, ...statePayload(me, req) });
    }
    if (method === 'DELETE') {
      state[seg] = list.filter(x => x.id !== id);
      // 刪除供應商後公司ID 重新排成 0、1、2…，不跳號；內部 id 連結不受影響
      if (seg === 'suppliers') renumberSuppliers();
      // 刪除零件後零件ID 重新排成 0、1、2…，不跳號；內部 id 連結不受影響
      if (seg === 'parts') {
        renumberParts();
        // 同步刪除未進貨單中該零件明細；明細空了刪整單。已進貨單保留歷史。
        state.purchases = (state.purchases || []).filter(doc => {
          if (normalizePurchaseStatus(doc.status) !== '未進貨') return true;
          const before = (doc.items || []).length;
          doc.items = (doc.items || []).filter(i => i.partId !== id);
          if (doc.items.length !== before) {
            doc.total = doc.items.reduce((a, i) => a + num(i.price) * num(i.quantity), 0);
          }
          return doc.items.length > 0;
        });
      }
      await save();
      return sendJson(res, 200, { ok: true, ...statePayload(me, req) });
    }
    throw new HttpError(404, '找不到操作');
  }

  /* 進貨（入庫） */
  if (seg === 'purchases') {
    const me = requireAdmin(req);
    if (method === 'POST' && !id) {
      const norm = normalizeItems(body.items, 'price');
      const doc = {
        id: uid(), supplierId: str(body.supplierId),
        supplierName: (state.suppliers.find(s => s.id === body.supplierId) || {}).company || str(body.supplierName),
        date: str(body.date) || now().slice(0, 10), note: str(body.note),
        items: snapshotItems(norm),
        total: norm.reduce((a, n) => a + n.price * n.quantity, 0), createdAt: now(),
        status: body.status === '已進貨' ? '已進貨' : '未進貨', receivedAt: '', shortage: false
      };
      if (doc.status === '已進貨') receivePurchase(doc, norm);
      state.purchases.unshift(doc);
      await save();
      return sendJson(res, 200, { ok: true, item: doc, ...statePayload(me, req) });
    }
    if (method === 'PUT' && id === 'batch-edit') {
      // 批次修改未進貨單進貨數量／單價：全部驗證通過才一次更新，不入庫
      const list = body.purchases;
      if (!Array.isArray(list) || !list.length) bad('請至少勾選一筆未進貨單');
      const seen = new Set();
      const updates = list.map(entry => {
        const docId = str(entry && entry.id);
        if (!docId || seen.has(docId)) bad('批次修改資料不正確');
        seen.add(docId);
        const doc = state.purchases.find(x => x.id === docId);
        if (!doc) bad('找不到進貨單');
        if (normalizePurchaseStatus(doc.status) !== '未進貨') bad('已進貨單不可批次修改');
        if (doc.shortage) bad('缺貨管理中的單不可批次修改，請先移回未進貨管理');
        const items = entry.items;
        if (!Array.isArray(items) || items.length !== (doc.items || []).length) {
          bad('批次修改明細筆數不相符');
        }
        const values = items.map(i => {
          const quantity = Number(i && i.quantity);
          const price = Number(i && i.price);
          if (!Number.isFinite(quantity) || quantity <= 0) bad('進貨數量必須大於 0');
          if (!Number.isFinite(price) || price < 0) bad('進貨單價不可小於 0');
          return { quantity, price };
        });
        return { doc, values };
      });
      updates.forEach(({ doc, values }) => {
        doc.items.forEach((item, idx) => {
          item.quantity = values[idx].quantity;
          item.price = values[idx].price;
        });
        doc.total = doc.items.reduce((a, i) => a + num(i.price) * num(i.quantity), 0);
      });
      await save();
      return sendJson(res, 200, { ok: true, ...statePayload(me, req) });
    }
    if (method === 'PUT' && id) {
      const doc = state.purchases.find(x => x.id === id);
      if (!doc) throw new HttpError(404, '找不到進貨單');
      // 缺貨管理標記／移回：僅未進貨單可標記，持久保存 shortage
      if ('shortage' in body && !['supplierId', 'items', 'date', 'note', 'status'].some(k => k in body)) {
        if (typeof body.shortage !== 'boolean') bad('缺貨標記不正確');
        if (normalizePurchaseStatus(doc.status) !== '未進貨') bad('已進貨單不可移至缺貨管理');
        doc.shortage = body.shortage;
        await save();
        return sendJson(res, 200, { ok: true, item: doc, ...statePayload(me, req) });
      }
      // 編輯未進貨單：帶供應商／明細／日期／備註時更新內容，儲存不入庫；
      // 已進貨單不可編輯（避免庫存與成本不一致）
      const isEdit = ['supplierId', 'items', 'date', 'note'].some(k => k in body);
      if (isEdit) {
        if (normalizePurchaseStatus(doc.status) === '已進貨') bad('已進貨單不可編輯');
        if (doc.shortage) bad('缺貨管理中的單不可編輯，請先移回未進貨管理');
        if (body.status === '已進貨') bad('編輯未進貨單不會入庫，請先儲存再標記已進貨');
        const supplierId = 'supplierId' in body ? str(body.supplierId) : str(doc.supplierId);
        const supplier = supplierId ? state.suppliers.find(s => s.id === supplierId) : null;
        if (supplierId && !supplier) bad('找不到所選供應商，請重新選擇');
        // 未帶明細時保留原明細快照（零件已刪除也能改供應商／日期／備註）
        const norm = 'items' in body ? normalizeItems(body.items, 'price') : null;
        if (norm) norm.forEach(n => { if (n.price < 0) bad('進貨單價不可小於 0'); });
        doc.supplierId = supplierId;
        doc.supplierName = supplier ? supplier.company : '';
        if ('date' in body) doc.date = str(body.date) || doc.date;
        if ('note' in body) doc.note = str(body.note);
        if (norm) {
          doc.items = snapshotItems(norm);
          doc.total = norm.reduce((a, n) => a + n.price * n.quantity, 0);
        }
        doc.status = '未進貨'; doc.receivedAt = '';
        await save();
        return sendJson(res, 200, { ok: true, item: doc, ...statePayload(me, req) });
      }
      if (body.status === '已進貨') {
        if (doc.shortage) bad('缺貨管理中的單不可送出進貨，請先移回未進貨管理');
        if (normalizePurchaseStatus(doc.status) !== '已進貨') receivePurchase(doc);
      } else if (body.status === '未進貨') {
        if (normalizePurchaseStatus(doc.status) === '已進貨') bad('已進貨單不可改回未進貨');
      } else bad('進貨狀態不正確');
      await save();
      return sendJson(res, 200, { ok: true, item: doc, ...statePayload(me, req) });
    }
    if (method === 'DELETE' && id) {
      const doc = state.purchases.find(x => x.id === id);
      if (!doc) throw new HttpError(404, '找不到進貨單');
      if (normalizePurchaseStatus(doc.status) === '已進貨') doc.items.forEach(i => {
        const p = state.parts.find(x => x.id === i.partId);
        if (p) moveStock(p, -num(i.quantity), '刪除進貨單', doc.id);
      });
      state.purchases = state.purchases.filter(x => x.id !== id);
      await save();
      return sendJson(res, 200, { ok: true, ...statePayload(me, req) });
    }
    throw new HttpError(404, '找不到操作');
  }

  /* 銷貨（扣庫存） */
  if (seg === 'sales') {
    const me = requireAdmin(req);
    if (method === 'POST' && !id) {
      const norm = normalizeItems(body.items, 'price');
      norm.forEach(n => { if (num(n.part.quantity) < n.quantity) bad(`零件「${n.part.name}」庫存不足`); });
      const doc = {
        id: uid(), customerId: str(body.customerId),
        customerName: (state.customers.find(c => c.id === body.customerId) || {}).name || str(body.customerName),
        date: str(body.date) || now().slice(0, 10), note: str(body.note),
        items: snapshotItems(norm),
        total: norm.reduce((a, n) => a + n.price * n.quantity, 0), createdAt: now(),
        status: body.status === '已銷貨' ? '已銷貨' : '未銷貨',
        soldAt: body.status === '已銷貨' ? now() : ''
      };
      applyItemImages(norm);
      norm.forEach(n => moveStock(n.part, -n.quantity, '銷貨出庫', doc.id));
      state.sales.unshift(doc);
      await save();
      return sendJson(res, 200, { ok: true, item: doc, ...statePayload(me, req) });
    }
    if (method === 'PUT' && id) {
      const doc = state.sales.find(x => x.id === id);
      if (!doc) throw new HttpError(404, '找不到銷貨單');
      if (body.status === '已銷貨') {
        // 建立時已扣庫存，標記已銷貨不重複扣；重複標記保留原 soldAt
        if (normalizeSaleStatus(doc.status) !== '已銷貨') { doc.status = '已銷貨'; doc.soldAt = now(); }
      } else if (body.status === '未銷貨') {
        if (normalizeSaleStatus(doc.status) === '已銷貨') bad('已銷貨單不可改回未銷貨');
      } else bad('銷貨狀態不正確');
      await save();
      return sendJson(res, 200, { ok: true, item: doc, ...statePayload(me, req) });
    }
    if (method === 'DELETE' && id) {
      const doc = state.sales.find(x => x.id === id);
      if (!doc) throw new HttpError(404, '找不到銷貨單');
      doc.items.forEach(i => {
        const p = state.parts.find(x => x.id === i.partId);
        if (p) moveStock(p, num(i.quantity), '刪除銷貨單', doc.id);
      });
      state.sales = state.sales.filter(x => x.id !== id);
      await save();
      return sendJson(res, 200, { ok: true, ...statePayload(me, req) });
    }
    throw new HttpError(404, '找不到操作');
  }

  /* 獨立維修單（維修單管理／新增維修；與維修工單無關，不扣庫存） */
  const validateScreenshots = value => {
    let shots = Array.isArray(value) ? value : [];
    if (shots.length > 6) bad('問題截圖最多上傳 6 張');
    shots = shots.map(x => str(x));
    shots.forEach(x => {
      if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,/.test(x)) bad('問題截圖格式不正確，請重新上傳圖片');
      if (x.length > 2 * 1024 * 1024) bad('問題截圖檔案太大，請縮小後再上傳');
    });
    return shots;
  };
  const buildRepairSheet = (me, input, existing) => {
    const name = str(input.name) || str(input.customerName);
    const device = str(input.device);
    const appointmentDate = str(input.appointmentDate);
    const subject = str(input.subject);
    const repairContent = str(input.repairContent);
    const email = str(input.email);
    if (!name) bad('請輸入姓名');
    if (!device) bad('請輸入送修設備');
    if (!appointmentDate) bad('請選擇預約送修日期');
    if (!subject) bad('請輸入送修主旨');
    if (!repairContent) bad('請輸入送修內容');
    if (!isValidEmail(email)) bad('電子信箱格式不正確，請輸入含 @ 與網域的完整 E-mail');
    // 帳號：客戶固定為登入帳號；管理者可從「選擇客戶」帶入，也可不選直接手填。
    // 管理者明確選了客戶時以該客戶為連結對象；清除選擇且帳號未對應客戶時解除連結。
    let username = me.permission === 1 ? me.username : str(input.username);
    let customer = null;
    if (me.permission === 1) {
      // 權限 1 完全忽略請求夾帶的 customerId（偽造其他客戶 id 無效），
      // 一律連結本人帳號對應的客戶資料。
      customer = state.customers.find(c => c.username === me.username) || null;
    } else {
      const selectedCustomer = input.customerId
        ? state.customers.find(c => c.id === input.customerId) || null
        : null;
      const usernameCustomer = username
        ? state.customers.find(c => c.username === username) || null
        : null;
      customer = selectedCustomer || usernameCustomer;
      if (customer && !username) username = customer.username || '';
    }
    // 維修單號：表單開啟時自動產生 dr+10 位亂數並唯讀顯示；
    // 伺服器驗證格式與不重複，不合格或撞號時重新產生，編輯時不可更改。
    let number = existing ? existing.number : str(input.number);
    const numberTaken = n => state.repairs.some(r => r.number === n) ||
      state.repairSheets.some(r => r.number === n && (!existing || r.id !== existing.id));
    if (!/^dr\d{10}$/.test(number) || numberTaken(number)) {
      if (existing) number = existing.number;
      else number = repairNumber();
    }
    const inputStatus = str(input.status);
    const normalizedInputStatus = inputStatus ? normalizeRepairSheetStatus(inputStatus) : '';
    const status = REPAIR_SHEET_STATUSES.includes(normalizedInputStatus)
      ? normalizedInputStatus
      : (existing ? normalizeRepairSheetStatus(existing.status) : '已接收');
    return normalizeRepairSheet({
      ...(existing || {}),
      id: existing ? existing.id : uid(), number, username,
      customerId: customer ? customer.id : '',
      name, customerName: name,
      phone: me.permission === 1 ? (me.phone || str(input.companyPhone)) : str(input.phone),
      device, serialNumber: str(input.serialNumber), address: str(input.address), email,
      lineId: str(input.lineId),
      company: str(input.company), companyPhone: str(input.companyPhone),
      appointmentDate, subject, repairContent,
      screenshots: validateScreenshots(input.screenshots),
      status,
      createdAt: existing ? existing.createdAt : now(), updatedAt: now()
    });
  };
  if (seg === 'repair-sheets') {
    if (method === 'POST' && !id) {
      const me = requireLogin(req);
      const doc = buildRepairSheet(me, body, null);
      state.repairSheets.unshift(doc);
      await save();
      notifyLineNewRepair(doc);
      return sendJson(res, 200, { ok: true, item: doc, ...statePayload(me, req) });
    }
    const me = requireAdmin(req);
    const idx = state.repairSheets.findIndex(x => x.id === id);
    if (idx < 0) throw new HttpError(404, '找不到維修單');
    if (method === 'PUT') {
      if (body.number && body.number !== state.repairSheets[idx].number) bad('維修單號不能編輯');
      const previousStatus = normalizeRepairSheetStatus(state.repairSheets[idx].status);
      const doc = buildRepairSheet(me, { ...state.repairSheets[idx], ...body }, state.repairSheets[idx]);
      state.repairSheets[idx] = doc;
      await save();
      // 只在狀態由非已完成變更為已完成時推播一次；本來就是已完成
      // 或只編輯其他欄位不重複通知。未設定/失敗不影響編輯儲存。
      if (previousStatus !== '已完成' && doc.status === '已完成') {
        notifyLineRepairCompleted(doc);
      }
      return sendJson(res, 200, { ok: true, item: doc, ...statePayload(me, req) });
    }
    if (method === 'DELETE') {
      state.repairSheets = state.repairSheets.filter(x => x.id !== id);
      await save();
      return sendJson(res, 200, { ok: true, ...statePayload(me, req) });
    }
    throw new HttpError(404, '找不到操作');
  }

  /* 維修工單（管理者；舊版 sheet 請求相容轉到獨立維修單，不建工單） */
  if (seg === 'repairs') {
    if (method === 'POST' && !id) {
      const me = requireLogin(req);
      const isSheet = me.permission === 1 || body.sheet === true;
      if (isSheet) {
        const doc = buildRepairSheet(me, body, null);
        state.repairSheets.unshift(doc);
        await save();
        notifyLineNewRepair(doc);
        return sendJson(res, 200, { ok: true, item: doc, ...statePayload(me, req) });
      }
      if (me.permission !== 9) throw new HttpError(403, '權限 1 客戶只能新增自己的維修單');
      const norm = body.items && body.items.length ? normalizeItems(body.items, 'price') : [];
      norm.forEach(n => { if (num(n.part.quantity) < n.quantity) bad(`零件「${n.part.name}」庫存不足`); });
      const doc = {
        id: uid(), number: repairNumber(), source: '工單',
        username: str(body.username),
        customerId: str(body.customerId),
        customerName: (state.customers.find(c => c.id === body.customerId) || {}).name || str(body.customerName),
        phone: str(body.phone), device: str(body.device), issue: str(body.issue),
        serialNumber: str(body.serialNumber), address: str(body.address),
        email: str(body.email), company: str(body.company),
        companyPhone: str(body.companyPhone), appointmentDate: str(body.appointmentDate),
        subject: str(body.subject), repairContent: str(body.repairContent),
        screenshots: Array.isArray(body.screenshots) ? body.screenshots.map(s => str(s)) : [],
        accessories: str(body.accessories), status: str(body.status) || '收件',
        dueDate: str(body.dueDate), labor: num(body.labor), deposit: num(body.deposit),
        paid: num(body.paid), note: str(body.note),
        items: snapshotItems(norm), createdAt: now(), updatedAt: now()
      };
      if (!doc.customerName) bad('請選擇或輸入客戶');
      if (!isValidEmail(doc.email)) bad('電子信箱格式不正確，請輸入含 @ 與網域的完整 E-mail');
      doc.total = repairTotal(doc);
      applyItemImages(norm);
      norm.forEach(n => moveStock(n.part, -n.quantity, '維修用料', doc.number));
      state.repairs.unshift(doc);
      await save();
      return sendJson(res, 200, { ok: true, item: doc, ...statePayload(me, req) });
    }
    const me = requireAdmin(req);
    const doc = state.repairs.find(x => x.id === id);
    if (!doc) throw new HttpError(404, '找不到維修工單');
    if (method === 'PUT') {
      if (body.number && body.number !== doc.number) bad('維修單號不能編輯');
      ['customerName', 'phone', 'device', 'issue', 'accessories', 'status', 'dueDate', 'note',
       'username', 'serialNumber', 'address', 'email', 'company', 'companyPhone',
       'appointmentDate', 'subject', 'repairContent']
        .forEach(f => { if (body[f] != null) doc[f] = str(body[f]); });
      if (doc.email && !isValidEmail(doc.email)) bad('電子信箱格式不正確，請輸入含 @ 與網域的完整 E-mail');
      ['labor', 'deposit', 'paid'].forEach(f => { if (body[f] != null) doc[f] = num(body[f]); });
      doc.total = repairTotal(doc);
      doc.updatedAt = now();
      await save();
      return sendJson(res, 200, { ok: true, item: doc, ...statePayload(me, req) });
    }
    if (method === 'DELETE') {
      doc.items.forEach(i => {
        const p = state.parts.find(x => x.id === i.partId);
        if (p) moveStock(p, num(i.quantity), '刪除工單退料', doc.number);
      });
      state.repairs = state.repairs.filter(x => x.id !== id);
      await save();
      return sendJson(res, 200, { ok: true, ...statePayload(me, req) });
    }
    throw new HttpError(404, '找不到操作');
  }

  throw new HttpError(404, '找不到 API');
}

/* ---------- 靜態檔案 ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function serveStatic(req, res, url) {
  let file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  file = path.normalize(file);
  if (file.startsWith('..')) { res.writeHead(403); return res.end(); }
  const full = path.join(PUBLIC_DIR, file);
  fs.readFile(full, (err, data) => {
    if (err) {
      // SPA fallback
      return fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, d2) => {
        if (e2) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'Content-Type': MIME['.html'] }); res.end(d2);
      });
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/healthz') return sendJson(res, 200, { ok: true });
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    return serveStatic(req, res, url);
  } catch (err) {
    const code = err instanceof HttpError ? err.code : 500;
    if (code === 500) console.error(err);
    return sendJson(res, code, { ok: false, error: err.message || '伺服器錯誤' });
  }
});

initStorage().then(() => {
  server.listen(PORT, () => console.log(`電腦維修進銷存系統啟動：http://localhost:${PORT}`));
}).catch(err => { console.error('啟動失敗', err); process.exit(1); });
