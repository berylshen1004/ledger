'use strict';
/* =========================================================
   我的記賬本 — THE VAUDEVILLE DUO 主題記帳 App
   資料只存在本機（IndexedDB），以使用者密碼 AES-GCM 加密
   ========================================================= */
const APP_VER = '1.0.4';

/* ---------- 小工具 ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => (n < 0 ? '-' : '') + '$' + Math.abs(Math.round(n)).toLocaleString('en-US');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const pad = n => String(n).padStart(2, '0');
function todayStr() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
const ymOf = d => d.slice(0, 7);
const WEEK = '日一二三四五六';
function weekday(d) { const [y, m, dd] = d.split('-').map(Number); return WEEK[new Date(y, m - 1, dd).getDay()]; }
const fmtDate = d => d ? d.replace(/-/g, '/') : '';
const fmtDateW = d => `${fmtDate(d)}（${weekday(d)}）`;
const fmtYM = ym => ym.replace('-', '/');
function daysInMonth(ym) { const [y, m] = ym.split('-').map(Number); return new Date(y, m, 0).getDate(); }
function addMonths(ym, n) {
  let [y, m] = ym.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${pad(t % 12 + 1)}`;
}
function addDays(d, n) {
  const [y, m, dd] = d.split('-').map(Number);
  const x = new Date(y, m - 1, dd + n);
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
}
const parseAmount = v => { const n = Number(String(v).replace(/[,\s$]/g, '')); return Number.isFinite(n) ? Math.round(n) : NaN; };
const PALETTE = ['#B0234F', '#1E5B3F', '#2B4C7E', '#B8894A', '#A8322B', '#4E8C7A', '#6B4E9B', '#D07A3A', '#5A7FB5', '#8A1A3D', '#7C8F3E', '#C45C7A', '#3F6E8C', '#9C7A54', '#555555', '#2E8B8B'];

function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, ms);
}

/* ---------- IndexedDB ---------- */
const DB = {
  _db: null,
  open() {
    if (this._db) return Promise.resolve(this._db);
    return new Promise((res, rej) => {
      const r = indexedDB.open('vduo-ledger', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => { this._db = r.result; res(this._db); };
      r.onerror = () => rej(r.error);
    });
  },
  async get(k) {
    const db = await this.open();
    return new Promise((res, rej) => {
      const q = db.transaction('kv').objectStore('kv').get(k);
      q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
    });
  },
  async set(k, v) {
    const db = await this.open();
    return new Promise((res, rej) => {
      const t = db.transaction('kv', 'readwrite');
      t.objectStore('kv').put(v, k);
      t.oncomplete = () => res(); t.onerror = () => rej(t.error);
    });
  },
};

/* ---------- 加密 ---------- */
const ITER = 250000;
const b64 = buf => { let s = ''; const b = new Uint8Array(buf); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function deriveKey(pw, saltB64, iter) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: unb64(saltB64), iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function encryptWith(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj)));
  return { iv: b64(iv), ct: b64(ct) };
}
async function decryptWith(key, iv, ct) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, key, unb64(ct));
  return JSON.parse(new TextDecoder().decode(pt));
}
const newSalt = () => b64(crypto.getRandomValues(new Uint8Array(16)));

/* ---------- 狀態 ---------- */
let S = null;        // 解鎖後的資料
let KEY = null;      // 加密金鑰（只在記憶體）
let SALT = null;
let IMG = {};        // 角色圖片 { home, good, bad }
let HAS_VAULT = false;
const UI = { tab: 'home', mode: 'day', ym: null, year: null, recYm: null, q: '', fCat: '', fPay: '' };

let saveChain = Promise.resolve();
function save() {
  const snapshot = JSON.parse(JSON.stringify(S));
  saveChain = saveChain.then(async () => {
    const enc = await encryptWith(KEY, snapshot);
    await DB.set('vault', { v: 1, salt: SALT, iter: ITER, ...enc });
  }).catch(err => { console.error(err); toast('⚠️ 儲存失敗：' + err.message, 4000); });
  return saveChain;
}

function defaultData() {
  const ym = ymOf(todayStr());
  const payments = [
    { id: 'cash', name: '現金', icon: '💵', active: true },
    { id: 'linepay', name: 'LINE Pay 信用卡', icon: '💚', active: true },
    { id: 'momo', name: 'momo 信用卡', icon: '💗', active: true },
  ];
  const categories = [
    ['food', '餐飲', '🍱'], ['traffic', '交通', '🚌'], ['daily', '日用品', '🧴'], ['home', '居家/水電瓦斯', '🏠'],
    ['phone', '電信網路', '📱'], ['costco', 'Costco', '🛒', 'momo'], ['momoshop', 'momo 購物', '📦', 'momo'],
    ['fashion', '服飾美容', '👗'], ['badminton', '妹妹羽球', '🏸'], ['english', '雙妮英文課', '📚'],
    ['kids', '孩子其他開銷', '🧒'], ['medical', '醫療', '🏥'], ['social', '人情交際', '🎁'], ['fun', '娛樂', '🎬'],
    ['insurance', '保險', '🛡️'], ['other', '其他', '❓'],
  ].map(([id, name, icon, pay]) => ({ id, name, icon, defaultPayment: pay || 'linepay', active: true }));
  return {
    version: 1,
    startMonth: ym,
    settings: {
      incomeHistory: [{ from: ym, amount: 45000 }],
      goalHistory: [{ from: ym, amount: 15000 }],
      lockMinutes: 3,
      lastBackupAt: null,
      backupDismissed: null,
    },
    payments, categories,
    fixed: [{ id: 'f-badminton', name: '妹妹羽球月費', amount: 2500, day: 1, categoryId: 'badminton', paymentId: 'linepay', startMonth: ym, active: true }],
    fixedDone: {},
    expenses: [],
    refunds: [],
  };
}

/* ---------- 查詢 ---------- */
const catOf = id => S.categories.find(c => c.id === id) || { id, name: '（已刪除類型）', icon: '❔' };
const payOf = id => S.payments.find(p => p.id === id) || { id, name: '（已刪除付款方式）', icon: '❔' };
const expOf = id => S.expenses.find(e => e.id === id);
function histAt(hist, ym) {
  const s = [...hist].sort((a, b) => a.from < b.from ? -1 : 1);
  let v = s.length ? s[0].amount : 0;
  for (const h of s) if (h.from <= ym) v = h.amount;
  return v;
}
const incomeOf = ym => histAt(S.settings.incomeHistory, ym);
const goalOf = ym => histAt(S.settings.goalHistory, ym);
function refundMap() {
  const m = new Map();
  for (const r of S.refunds) m.set(r.expenseId, (m.get(r.expenseId) || 0) + r.amount);
  return m;
}
const refundsOf = expId => S.refunds.filter(r => r.expenseId === expId).sort((a, b) => a.date < b.date ? -1 : 1);

/** 某月的支出（退款回算到原支出的月份） */
function monthItems(ym, rm = refundMap()) {
  return S.expenses.filter(e => ymOf(e.date) === ym).map(e => ({ ...e, refunded: rm.get(e.id) || 0, net: e.amount - (rm.get(e.id) || 0) }));
}
function pendingFixed(ym) {
  const t = todayStr();
  if (ym !== ymOf(t)) return 0;
  let sum = 0;
  for (const f of S.fixed) {
    if (!f.active || f.startMonth > ym) continue;
    if (!S.fixedDone[f.id + '|' + ym]) sum += f.amount;
  }
  return sum;
}
const isTracked = ym => ym >= S.startMonth && ym <= ymOf(todayStr());

function monthSummary(ym) {
  const items = monthItems(ym);
  const spent = items.reduce((a, e) => a + e.net, 0);
  const fixedSpent = items.filter(e => e.fixedId).reduce((a, e) => a + e.net, 0);
  const pend = pendingFixed(ym);
  const income = incomeOf(ym), goal = goalOf(ym);
  const budget = income - goal;
  return {
    ym, items, spent, fixedSpent, pend, income, goal, budget,
    remaining: budget - spent - pend,
    surplus: income - spent - pend,
  };
}

/** 依類型或付款方式彙總（期間內，以淨額計） */
function shareBy(items, key) {
  const m = new Map();
  for (const e of items) if (e.net !== 0) m.set(e[key], (m.get(e[key]) || 0) + e.net);
  const total = [...m.values()].reduce((a, b) => a + b, 0);
  return { total, rows: [...m.entries()].map(([id, v]) => ({ id, v })).sort((a, b) => b.v - a.v) };
}

/* ---------- 固定支出自動入帳 ---------- */
function genFixed() {
  const t = todayStr(), cur = ymOf(t);
  let changed = false;
  for (const f of S.fixed) {
    if (!f.active) continue;
    let ym = f.startMonth > S.startMonth ? f.startMonth : S.startMonth;
    for (; ym <= cur; ym = addMonths(ym, 1)) {
      const k = f.id + '|' + ym;
      if (S.fixedDone[k]) continue;
      const d = `${ym}-${pad(Math.min(f.day, daysInMonth(ym)))}`;
      if (d > t) continue;
      const id = uid();
      S.expenses.push({ id, date: d, amount: f.amount, categoryId: f.categoryId, paymentId: f.paymentId, note: f.name, fixedId: f.id, createdAt: Date.now() });
      S.fixedDone[k] = id;
      changed = true;
    }
  }
  return changed;
}

/* =========================================================
   畫面
   ========================================================= */
const app = $('#app');

function ribbon(text, small) { return `<div class="ribbon-wrap"><div class="ribbon${small ? ' small' : ''}">${esc(text)}</div></div>`; }

function render() {
  if (!S) return renderLock();
  const tabs = [['home', '📊', '報告'], ['records', '📒', '紀錄'], null, ['backup', '💾', '備份'], ['settings', '⚙️', '設定']];
  const bar = tabs.map(t => t
    ? `<button class="${UI.tab === t[0] ? 'on' : ''}" data-act="tab" data-id="${t[0]}"><span class="i">${t[1]}</span>${t[2]}</button>`
    : `<button class="fab" data-act="add" aria-label="記一筆">＋</button>`).join('');
  let body = '';
  if (UI.tab === 'home') body = viewHome();
  else if (UI.tab === 'records') body = viewRecords();
  else if (UI.tab === 'backup') body = viewBackup();
  else body = viewSettings();
  app.innerHTML = `<div class="shell">${body}</div><nav class="tabbar">${bar}</nav>`;
  if (UI.tab === 'records') renderRecList();
}

/* ---------- 鎖定畫面 ---------- */
function lockArt() {
  return IMG.home
    ? `<div class="center"><img class="hero-img" style="width:140px;height:140px" src="${IMG.home}" alt=""></div>`
    : `<div class="duo"><div class="tile berry"><img src="icons/boy.png" alt="男生"></div><div class="tile green"><img src="icons/girl.png" alt="女生"></div></div>`;
}
function renderLock() {
  if (!HAS_VAULT) {
    app.innerHTML = `<div class="lock">
      ${ribbon('Beryl 收支記帳本')}
      <div class="card framed">
        ${lockArt()}
        <h3 class="center" style="justify-content:center">歡迎使用我的記賬本</h3>
        <p class="small muted">請設定開啟密碼。記帳資料會用這組密碼加密，<b class="neg">忘記密碼就無法打開資料</b>，請務必記好。</p>
        <form data-submit="setup">
          <div class="field"><label>設定密碼（至少 4 碼）</label><input class="input" type="password" id="pw1" autocomplete="new-password" required></div>
          <div class="field"><label>再輸入一次</label><input class="input" type="password" id="pw2" autocomplete="new-password" required></div>
          <button class="btn primary block" type="submit">開始使用</button>
        </form>
        <div class="center small muted" style="margin:14px 0 6px">── 換新手機嗎？ ──</div>
        <button class="btn navy block" data-act="importBackup">從備份檔還原</button>
      </div></div>`;
    return;
  }
  app.innerHTML = `<div class="lock">
    ${ribbon('Beryl 收支記帳本')}
    <div class="card framed">
      ${lockArt()}
      <h3 class="center" style="justify-content:center">我的記賬本</h3>
      <form data-submit="unlock">
        <div class="field"><label>密碼</label><input class="input" type="password" id="pw" autocomplete="current-password" required autofocus></div>
        <div id="lock-err" class="small neg" hidden>密碼錯誤，請再試一次</div>
        <button class="btn primary block" type="submit" id="unlock-btn">解鎖</button>
      </form>
    </div></div>`;
  setTimeout(() => $('#pw')?.focus(), 50);
}

async function doSetup() {
  const a = $('#pw1').value, b = $('#pw2').value;
  if (a.length < 4) return toast('密碼至少 4 碼');
  if (a !== b) return toast('兩次輸入的密碼不一樣');
  SALT = newSalt();
  KEY = await deriveKey(a, SALT, ITER);
  S = defaultData();
  genFixed();
  await save();
  HAS_VAULT = true;
  afterUnlock();
  toast('設定完成！先到「設定」確認收入與固定支出吧');
}

async function doUnlock() {
  const pw = $('#pw').value;
  const btn = $('#unlock-btn');
  btn.disabled = true; btn.textContent = '解鎖中…';
  try {
    const v = await DB.get('vault');
    const key = await deriveKey(pw, v.salt, v.iter);
    const data = await decryptWith(key, v.iv, v.ct);
    KEY = key; SALT = v.salt; S = migrate(data);
    if (genFixed()) save();
    afterUnlock();
  } catch (e) {
    btn.disabled = false; btn.textContent = '解鎖';
    $('#lock-err').hidden = false;
    $('#pw').value = ''; $('#pw').focus();
  }
}

function migrate(d) {
  d.settings = Object.assign({ lockMinutes: 3, lastBackupAt: null, backupDismissed: null }, d.settings || {});
  d.fixedDone = d.fixedDone || {};
  d.refunds = d.refunds || [];
  return d;
}

function afterUnlock() {
  const cur = ymOf(todayStr());
  Object.assign(UI, { tab: 'home', mode: 'day', ym: cur, year: Number(cur.slice(0, 4)), recYm: cur, q: '', fCat: '', fPay: '' });
  render();
}

function lock() {
  S = null; KEY = null;
  closeModal();
  render();
}

/* ---------- 報告（日/月/年） ---------- */
function viewHome() {
  const seg = `<div class="seg">${[['day', '日計算'], ['month', '月計算'], ['year', '年計算']].map(([k, t]) =>
    `<button class="${UI.mode === k ? 'on' : ''}" data-act="mode" data-id="${k}">${t}</button>`).join('')}</div>`;
  let backupBanner = '';
  const cur = ymOf(todayStr());
  const lb = S.settings.lastBackupAt;
  if ((!lb || ymOf(lb) !== cur) && S.settings.backupDismissed !== cur && S.expenses.length > 0) {
    backupBanner = `<div class="banner"><span>💾</span><span class="grow">本月還沒備份喔！資料只存在這支手機，記得匯出備份。</span>
      <button class="btn sm" data-act="tab" data-id="backup">去備份</button><button class="btn sm" data-act="dismissBackup">✕</button></div>`;
  }
  let body;
  if (UI.mode === 'day') body = viewDay();
  else if (UI.mode === 'month') body = viewMonth();
  else body = viewYear();
  return ribbon('Beryl 收支記帳本') + seg + backupBanner + body;
}

function heroImg(good) {
  const src = good ? (IMG.good || IMG.home) : (IMG.bad || IMG.home);
  return src ? `<img class="hero-img" src="${src}" alt="">` : `<div class="hero-img placeholder">${good ? '🎩' : '☔'}</div>`;
}

function viewDay() {
  const t = todayStr(), ym = ymOf(t);
  const m = monthSummary(ym);
  const dim = daysInMonth(ym), day = Number(t.slice(8));
  const daysLeft = dim - day + 1;
  const disc = m.items.filter(e => !e.fixedId);
  const todayItems = m.items.filter(e => e.date === t);
  const todaySpent = disc.filter(e => e.date === t).reduce((a, e) => a + e.net, 0);
  const discBefore = disc.filter(e => e.date < t).reduce((a, e) => a + e.net, 0);
  const fixedAll = m.fixedSpent + m.pend;
  const pool = m.budget - fixedAll - discBefore;            // 今天開始可用的錢
  const dailyAllow = pool / daysLeft;
  const todayLeft = dailyAllow - todaySpent;
  const y = addDays(t, -1);
  const rm = refundMap();
  const ySpent = S.expenses.filter(e => e.date === y && !e.fixedId).reduce((a, e) => a + e.amount - (rm.get(e.id) || 0), 0);
  const good = m.remaining >= 0;
  const usedPct = m.budget > 0 ? Math.min(100, (m.spent + m.pend) / m.budget * 100) : 100;

  return `
  <div class="card framed">
    <div class="small muted">${fmtDateW(t)}　早安！</div>
    <div class="hero" style="margin-top:6px">
      <div>
        <div class="label">本月還剩可花</div>
        <div class="big ${good ? '' : 'neg'}">${money(m.remaining)}</div>
        <div class="small" style="margin-top:4px">${good
          ? `<span class="badge ok">照計畫可存 ${money(m.goal)}</span>`
          : `<span class="badge bad">已超出 ${money(-m.remaining)}，會少存這麼多</span>`}</div>
      </div>
      ${heroImg(good)}
    </div>
    <div class="progress ${good ? '' : 'over'}"><div style="width:${usedPct}%"></div></div>
    <div class="small muted">本月可花 ${money(m.budget)}（收入 ${money(m.income)} − 存錢 ${money(m.goal)}），已用 ${Math.round(usedPct)}%</div>
  </div>

  <div class="stat-grid">
    <div class="stat berry"><div class="k">今天還能花</div><div class="v">${money(todayLeft)}</div></div>
    <div class="stat green"><div class="k">今天起每日可花</div><div class="v">${money(dailyAllow)}</div></div>
    <div class="stat navy"><div class="k">本月已花（含固定）</div><div class="v">${money(m.spent)}</div></div>
    <div class="stat mustard"><div class="k">昨天花了</div><div class="v">${money(ySpent)}</div></div>
  </div>

  <div class="card">
    <h3><span class="dots">◆◆</span>本月概況</h3>
    <table class="tbl">
      <tr><td>固定收入</td><td>${money(m.income)}</td></tr>
      <tr><td>存錢目標</td><td>− ${money(m.goal)}</td></tr>
      <tr><td>固定支出（已入帳）</td><td>− ${money(m.fixedSpent)}</td></tr>
      ${m.pend ? `<tr><td>固定支出（本月待入帳）</td><td>− ${money(m.pend)}</td></tr>` : ''}
      <tr><td>其他支出</td><td>− ${money(m.spent - m.fixedSpent)}</td></tr>
      <tr><th style="text-align:left">本月還剩可花</th><th class="${good ? 'pos' : 'neg'}" style="font-size:15px">${money(m.remaining)}</th></tr>
    </table>
    <div class="small muted" style="margin-top:6px">本月剩 ${daysLeft} 天（含今天）</div>
  </div>

  <div class="card">
    <h3><span class="dots">◆◆</span>今天的紀錄 <span class="muted small" style="margin-left:auto">${money(todayItems.reduce((a, e) => a + e.net, 0))}</span></h3>
    ${todayItems.length ? `<ul class="list">${todayItems.sort((a, b) => b.createdAt - a.createdAt).map(expRow).join('')}</ul>`
      : `<div class="empty">今天還沒有記帳 ✨<br><button class="btn primary" style="margin-top:10px" data-act="add">＋ 記一筆</button></div>`}
  </div>`;
}

function periodNav(title, prev, next) {
  return `<div class="period-nav"><button data-act="${prev}">‹</button><div class="title">${title}</div><button data-act="${next}">›</button></div>`;
}

function shareCard(title, items, key, period) {
  const { total, rows } = shareBy(items, key);
  if (!rows.length) return `<div class="card"><h3><span class="dots">◆◆</span>${title}</h3><div class="empty">沒有支出紀錄</div></div>`;
  const lookup = key === 'categoryId' ? catOf : payOf;
  const parts = rows.map((r, i) => ({ ...r, color: PALETTE[i % PALETTE.length] }));
  const donut = donutSvg(parts, total);
  const list = parts.map(p => {
    const o = lookup(p.id), pct = p.v / total * 100;
    return `<div class="share-row" data-act="drill" data-key="${key}" data-id="${esc(p.id)}" data-period="${period}">
      <div style="font-size:20px">${esc(o.icon)}</div>
      <div><div class="nm">${esc(o.name)}</div><div class="bar"><div style="width:${pct}%;background:${p.color}"></div></div></div>
      <div class="val">${money(p.v)}<span class="pct">${pct.toFixed(1)}%</span></div>
    </div>`;
  }).join('');
  return `<div class="card"><h3><span class="dots">◆◆</span>${title}</h3><div class="donut-wrap">${donut}</div>${list}
    <div class="small muted center" style="margin-top:6px">點一下項目可看明細</div></div>`;
}

function donutSvg(parts, total) {
  const r = 54, C = 2 * Math.PI * r;
  let off = 0;
  const segs = parts.map(p => {
    const len = C * p.v / total;
    const s = `<circle r="${r}" cx="80" cy="80" fill="none" stroke="${p.color}" stroke-width="24" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 80 80)"/>`;
    off += len; return s;
  }).join('');
  return `<svg width="160" height="160" viewBox="0 0 160 160"><circle r="${r}" cx="80" cy="80" fill="none" stroke="#E4D9C5" stroke-width="24"/>${segs}
    <circle r="42" cx="80" cy="80" fill="#FFFDF8" stroke="#2A2320" stroke-width="1.5"/>
    <text x="80" y="75" text-anchor="middle" font-size="11" fill="#7A6E62">總支出</text>
    <text x="80" y="94" text-anchor="middle" font-size="16" font-weight="800" fill="#2A2320">${money(total)}</text></svg>`;
}

function viewMonth() {
  const ym = UI.ym, cur = ymOf(todayStr());
  const m = monthSummary(ym);
  const tracked = isTracked(ym);
  const diff = m.surplus - m.goal;
  const isCur = ym === cur;
  const good = m.surplus >= 0;
  let hero;
  if (!tracked && !m.items.length) {
    hero = `<div class="card framed"><div class="empty">${ym > cur ? '這個月還沒到喔' : `${fmtYM(ym)} 在記帳起始月（${fmtYM(S.startMonth)}）之前，沒有資料`}</div></div>`;
    return periodNav(fmtYM(ym), 'prev', 'next') + hero;
  }
  hero = `<div class="card framed">
    <div class="hero">
      <div>
        <div class="label">${isCur ? '本月到目前為止' : fmtYM(ym)}${good ? '盈餘' : '透支'}</div>
        <div class="big ${good ? 'pos' : 'neg'}">${good ? '+' : ''}${money(m.surplus)}</div>
        <div style="margin-top:6px">${isCur
          ? (diff >= 0
            ? `<span class="badge info">月底前再花 ${money(diff)} 以內，就能存到 ${money(m.goal)}</span>`
            : `<span class="badge bad">已超支 ${money(-diff)}，本月存不到目標</span>`)
          : (diff >= 0
            ? `<span class="badge ok">✓ 達成存錢目標，多存 ${money(diff)}</span>`
            : `<span class="badge bad">距存錢目標還差 ${money(-diff)}</span>`)}</div>
      </div>
      ${heroImg(diff >= 0)}
    </div>
  </div>
  <div class="stat-grid">
    <div class="stat green"><div class="k">收入</div><div class="v">${money(m.income)}</div></div>
    <div class="stat berry"><div class="k">支出${m.pend ? '（含待入帳固定）' : ''}</div><div class="v">${money(m.spent + m.pend)}</div></div>
    <div class="stat navy"><div class="k">存錢目標</div><div class="v">${money(m.goal)}</div></div>
    <div class="stat mustard"><div class="k">${isCur ? '還剩可花' : '可花額度結餘'}</div><div class="v">${money(m.remaining)}</div></div>
  </div>`;
  return periodNav(fmtYM(ym), 'prev', 'next') + hero
    + shareCard('支出類型占比', m.items, 'categoryId', 'm:' + ym)
    + shareCard('付款方式占比', m.items, 'paymentId', 'm:' + ym);
}

function viewYear() {
  const yr = UI.year, cur = ymOf(todayStr());
  const months = Array.from({ length: 12 }, (_, i) => `${yr}-${pad(i + 1)}`);
  const sums = months.map(ym => isTracked(ym) ? monthSummary(ym) : null);
  const valid = sums.filter(Boolean);
  if (!valid.length) {
    return periodNav(`${yr} 年`, 'prev', 'next') + `<div class="card framed"><div class="empty">${yr} 年沒有記帳資料</div></div>`;
  }
  const inc = valid.reduce((a, m) => a + m.income, 0);
  const sp = valid.reduce((a, m) => a + m.spent + m.pend, 0);
  const sav = inc - sp;
  const goal = valid.reduce((a, m) => a + m.goal, 0);
  const maxAbs = Math.max(1, ...valid.map(m => Math.abs(m.surplus)));
  const bars = sums.map((m, i) => {
    if (!m) return `<div class="col none"><div class="half top"></div><div class="half bot"></div><div class="lbl">${i + 1}月</div></div>`;
    const h = Math.abs(m.surplus) / maxAbs * 100;
    return `<div class="col"><div class="half top">${m.surplus >= 0 ? `<div class="b" style="height:${h}%"></div>` : ''}</div>
      <div class="half bot">${m.surplus < 0 ? `<div class="b" style="height:${h}%"></div>` : ''}</div><div class="lbl">${i + 1}月</div></div>`;
  }).join('');
  const rows = sums.map((m, i) => m ? `<tr data-act="gotoMonth" data-id="${months[i]}" style="cursor:pointer">
      <td>${i + 1} 月${months[i] === cur ? ' <span class="badge info">本月</span>' : ''}</td>
      <td>${money(m.spent + m.pend)}</td>
      <td class="${m.surplus >= 0 ? 'pos' : 'neg'}">${m.surplus >= 0 ? '+' : ''}${money(m.surplus)}</td>
      <td>${months[i] === cur ? '⏳' : m.surplus >= m.goal ? '✅' : '⚠️'}</td></tr>` : '').join('');
  const allItems = valid.flatMap(m => m.items);
  return periodNav(`${yr} 年`, 'prev', 'next') + `
  <div class="card framed">
    <div class="hero">
      <div>
        <div class="label">${yr} 年${String(yr) === cur.slice(0, 4) ? '到目前為止' : ''}累積存下</div>
        <div class="big ${sav >= 0 ? 'pos' : 'neg'}">${money(sav)}</div>
        <div style="margin-top:6px">${sav >= goal ? `<span class="badge ok">✓ 達成年度目標 ${money(goal)}</span>` : `<span class="badge bad">年度目標 ${money(goal)}，還差 ${money(goal - sav)}</span>`}</div>
      </div>
      ${heroImg(sav >= goal)}
    </div>
  </div>
  <div class="stat-grid">
    <div class="stat green"><div class="k">全年收入</div><div class="v">${money(inc)}</div></div>
    <div class="stat berry"><div class="k">全年支出</div><div class="v">${money(sp)}</div></div>
  </div>
  <div class="card">
    <h3><span class="dots">◆◆</span>每月盈餘／透支</h3>
    <div class="bar-chart">${bars}</div>
    <table class="tbl" style="margin-top:10px">
      <tr><th>月份</th><th>支出</th><th>盈餘/透支</th><th>目標</th></tr>${rows}
    </table>
    <div class="small muted center" style="margin-top:6px">✅ 達成存錢目標　⚠️ 未達成　⏳ 本月進行中<br>點月份可看該月詳細</div>
  </div>
  ${shareCard('全年支出類型排行', allItems, 'categoryId', 'y:' + yr)}`;
}

/* ---------- 紀錄列表 ---------- */
function expRow(e) {
  const c = catOf(e.categoryId), p = payOf(e.paymentId);
  const refunded = e.refunded ?? (refundMap().get(e.id) || 0);
  return `<li class="tap" data-act="editExp" data-id="${e.id}">
    <div class="ico" style="background:#fff">${esc(c.icon)}</div>
    <div class="main"><div class="title">${esc(e.note || c.name)}</div>
      <div class="sub">${esc(c.name)} · ${esc(p.name)}${e.fixedId ? ' · <span class="fixed-tag">固定</span>' : ''}</div></div>
    <div class="amt">${money(e.amount)}${refunded ? `<div class="refund-tag">已退 ${money(refunded)}</div>` : ''}</div>
  </li>`;
}
function refundRow(r) {
  const e = expOf(r.expenseId);
  const c = e ? catOf(e.categoryId) : { icon: '↩️', name: '' };
  return `<li class="tap" data-act="editRefund" data-id="${r.id}">
    <div class="ico" style="background:#E6EEF8">↩️</div>
    <div class="main"><div class="title">退款：${esc(r.note || e?.note || c.name)}</div>
      <div class="sub">回算到 ${e ? fmtDate(e.date) : '?'} 的「${esc(e?.note || c.name)}」</div></div>
    <div class="amt pos">+${money(r.amount)}</div>
  </li>`;
}

function viewRecords() {
  const cats = S.categories.map(c => `<option value="${c.id}" ${UI.fCat === c.id ? 'selected' : ''}>${esc(c.icon + ' ' + c.name)}</option>`).join('');
  const pays = S.payments.map(p => `<option value="${p.id}" ${UI.fPay === p.id ? 'selected' : ''}>${esc(p.icon + ' ' + p.name)}</option>`).join('');
  return ribbon('紀錄', true) + periodNav(UI.recYm === 'all' ? '全部月份' : fmtYM(UI.recYm), 'recPrev', 'recNext') + `
  <div class="card">
    <input class="input" type="search" id="rec-q" placeholder="🔍 搜尋明細說明、類型、金額" value="${esc(UI.q)}">
    <div class="filter-row">
      <select class="input" id="rec-cat"><option value="">全部類型</option>${cats}</select>
      <select class="input" id="rec-pay"><option value="">全部付款方式</option>${pays}</select>
    </div>
    <div class="row between" style="margin-top:8px">
      <span class="small muted" id="rec-sum"></span>
      <button class="btn sm" data-act="recAll">${UI.recYm === 'all' ? '回到本月' : '搜尋全部月份'}</button>
    </div>
    <div id="rec-list"></div>
  </div>`;
}

function renderRecList() {
  const box = $('#rec-list'); if (!box) return;
  const rm = refundMap();
  const q = UI.q.trim().toLowerCase();
  const inPeriod = d => UI.recYm === 'all' || ymOf(d) === UI.recYm;
  const matchExp = e => {
    if (UI.fCat && e.categoryId !== UI.fCat) return false;
    if (UI.fPay && e.paymentId !== UI.fPay) return false;
    if (!q) return true;
    const c = catOf(e.categoryId), p = payOf(e.paymentId);
    return [e.note, c.name, p.name, String(e.amount)].some(s => String(s || '').toLowerCase().includes(q));
  };
  const exps = S.expenses.filter(e => inPeriod(e.date) && matchExp(e)).map(e => ({ kind: 'e', date: e.date, ts: e.createdAt, o: { ...e, refunded: rm.get(e.id) || 0 } }));
  const refs = S.refunds.filter(r => inPeriod(r.date)).filter(r => {
    const e = expOf(r.expenseId); if (!e) return !UI.fCat && !UI.fPay && !q;
    if (!matchExp(e)) return q ? String(r.note || '').toLowerCase().includes(q) && (!UI.fCat || e.categoryId === UI.fCat) && (!UI.fPay || e.paymentId === UI.fPay) : false;
    return true;
  }).map(r => ({ kind: 'r', date: r.date, ts: r.createdAt || 0, o: r }));
  const all = [...exps, ...refs].sort((a, b) => a.date === b.date ? b.ts - a.ts : (a.date < b.date ? 1 : -1));
  const total = exps.reduce((a, x) => a + x.o.amount, 0);
  $('#rec-sum').textContent = `共 ${exps.length} 筆支出，合計 ${money(total)}` + (refs.length ? `；${refs.length} 筆退款` : '');
  if (!all.length) { box.innerHTML = `<div class="empty">沒有符合的紀錄</div>`; return; }
  let html = '', curDate = null;
  for (const x of all) {
    if (x.date !== curDate) {
      if (curDate) html += '</ul>';
      curDate = x.date;
      const dayTotal = exps.filter(e => e.date === curDate).reduce((a, e) => a + e.o.amount, 0);
      html += `<div class="day-head"><span>${fmtDateW(curDate)}</span><span>${money(dayTotal)}</span></div><ul class="list">`;
    }
    html += x.kind === 'e' ? expRow(x.o) : refundRow(x.o);
  }
  box.innerHTML = html + '</ul>';
}

/* ---------- 備份 ---------- */
function viewBackup() {
  const lb = S.settings.lastBackupAt;
  const canShare = !!(navigator.canShare && window.File);
  return ribbon('備份與搬家', true) + `
  <div class="card framed">
    <h3><span class="dots">◆◆</span>資料備份</h3>
    <p class="small">上次備份：<b>${lb ? fmtDate(lb.slice(0, 10)) : '從未備份'}</b></p>
    <p class="small muted">備份檔用你的開啟密碼加密，沒有密碼的人打不開。建議每月存一份到 Google 雲端硬碟或傳給自己的 LINE。</p>
    <button class="btn primary block" data-act="exportBackup">⬇️ 下載備份檔</button>
    ${canShare ? `<button class="btn green block" style="margin-top:10px" data-act="shareBackup">📤 分享備份檔（存到雲端硬碟／LINE）</button>` : ''}
  </div>
  <div class="card">
    <h3><span class="dots">◆◆</span>從備份還原</h3>
    <p class="small muted">會用備份檔的內容<b class="neg">取代</b>這支手機目前所有的記帳資料。需要輸入「製作備份時的密碼」。</p>
    <button class="btn navy block" data-act="importBackup">📂 選擇備份檔還原</button>
  </div>
  <div class="card">
    <h3><span class="dots">◆◆</span>匯出 Excel 用的 CSV</h3>
    <p class="small muted">CSV 不加密，任何人都能打開，請小心保管。</p>
    <button class="btn block" data-act="exportCsv">📄 匯出全部紀錄 CSV</button>
  </div>
  <div class="card">
    <h3><span class="dots">◆◆</span>換新手機怎麼搬？</h3>
    <ol class="small" style="padding-left:20px;margin:0">
      <li>舊手機：按「下載備份檔」或「分享備份檔」，存到雲端硬碟。</li>
      <li>新手機：用 Chrome 打開 App 網址，加入主畫面。</li>
      <li>新手機第一次開啟時，按「從備份檔還原」，選備份檔並輸入舊密碼。</li>
    </ol>
  </div>`;
}

async function makeBackupJson() {
  const enc = await encryptWith(KEY, { data: S, images: IMG });
  return JSON.stringify({ format: 'vduo-ledger-backup', version: 1, exportedAt: new Date().toISOString(), salt: SALT, iter: ITER, ...enc });
}
function backupName() { return `記賬本備份_${todayStr().replace(/-/g, '')}.json`; }
function download(name, text, type) {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}
async function markBackedUp() {
  S.settings.lastBackupAt = new Date().toISOString();
  await save(); render();
}

function exportCsv() {
  const q = s => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const lines = [['種類', '日期', '金額', '支出類型', '付款方式', '明細說明', '退款回算到（原支出日期）'].join(',')];
  const rm = refundMap();
  for (const e of [...S.expenses].sort((a, b) => a.date < b.date ? -1 : 1)) {
    lines.push(['支出', fmtDate(e.date), e.amount, q(catOf(e.categoryId).name), q(payOf(e.paymentId).name), q((e.note || '') + (rm.get(e.id) ? `（已退 ${rm.get(e.id)}）` : '')), ''].join(','));
  }
  for (const r of [...S.refunds].sort((a, b) => a.date < b.date ? -1 : 1)) {
    const e = expOf(r.expenseId);
    lines.push(['退款', fmtDate(r.date), -r.amount, q(e ? catOf(e.categoryId).name : ''), q(e ? payOf(e.paymentId).name : ''), q(r.note || ''), e ? fmtDate(e.date) : ''].join(','));
  }
  suppressLock();
  download(`記賬本紀錄_${todayStr().replace(/-/g, '')}.csv`, '﻿' + lines.join('\r\n'), 'text/csv;charset=utf-8');
}

function pickFile(accept) {
  return new Promise(res => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = accept;
    inp.onchange = () => res(inp.files[0] || null);
    suppressLock();
    inp.click();
  });
}

async function importBackup() {
  const f = await pickFile('.json,application/json');
  if (!f) return;
  let obj;
  try { obj = JSON.parse(await f.text()); } catch { return toast('這不是正確的備份檔'); }
  if (obj.format !== 'vduo-ledger-backup') return toast('這不是記賬本的備份檔');
  openModal('輸入備份檔的密碼', `
    <p class="small muted">備份時間：${fmtDate(obj.exportedAt.slice(0, 10))}</p>
    ${S ? `<p class="small neg"><b>注意：</b>還原後，這支手機目前的資料會被備份內容取代。開啟密碼維持你現在的密碼。</p>` : `<p class="small muted">還原後，開啟密碼就是這個備份檔的密碼。</p>`}
    <form id="imp-form"><div class="field"><label>製作備份時的密碼</label><input class="input" type="password" id="imp-pw" required></div>
    <div id="imp-err" class="small neg" hidden>密碼錯誤</div>
    <div class="btn-row"><button type="button" class="btn" data-close>取消</button><button class="btn primary" type="submit">還原</button></div></form>`, root => {
    $('#imp-pw', root).focus();
    $('#imp-form', root).onsubmit = async ev => {
      ev.preventDefault();
      let payload, key;
      try {
        key = await deriveKey($('#imp-pw', root).value, obj.salt, obj.iter);
        payload = await decryptWith(key, obj.iv, obj.ct);
      } catch { $('#imp-err', root).hidden = false; return; }
      if (!payload?.data?.expenses) return toast('備份內容損壞');
      if (!S) { KEY = key; SALT = obj.salt; }
      S = migrate(payload.data);
      IMG = payload.images || {};
      await DB.set('img', IMG);
      genFixed();
      await save();
      HAS_VAULT = true;
      closeModal();
      afterUnlock();
      toast('✅ 還原完成！');
    };
  });
}

/* ---------- 設定 ---------- */
function viewSettings() {
  const cur = ymOf(todayStr());
  const item = (act, ico, title, val) => `<li data-act="${act}"><div class="ico" style="background:#fff">${ico}</div>
    <div class="main"><div class="title">${title}</div></div><div class="amt small">${val}</div><span class="chev">›</span></li>`;
  return ribbon('設定', true) + `
  <div class="card"><ul class="list set-list">
    ${item('setIncome', '💰', '固定月收入', money(incomeOf(cur)))}
    ${item('setGoal', '🐷', '每月存錢目標', money(goalOf(cur)))}
    ${item('setFixed', '📌', '固定支出（每月自動入帳）', S.fixed.filter(f => f.active).length + ' 項')}
  </ul></div>
  <div class="card"><ul class="list set-list">
    ${item('setCats', '🗂️', '支出類型', S.categories.filter(c => c.active).length + ' 種')}
    ${item('setPays', '💳', '付款方式', S.payments.filter(p => p.active).length + ' 種')}
  </ul></div>
  <div class="card"><ul class="list set-list">
    ${item('setImages', '🖼️', '角色圖片', (IMG.home || IMG.good || IMG.bad) ? '已設定' : '未設定')}
    ${item('setPassword', '🔒', '變更密碼', '')}
    ${item('setLock', '⏱️', '離開 App 多久後自動上鎖', S.settings.lockMinutes === 0 ? '立即' : S.settings.lockMinutes + ' 分鐘')}
    ${item('setStart', '📅', '記帳起始月份', fmtYM(S.startMonth))}
  </ul></div>
  <button class="btn block" data-act="lockNow">🔐 立即上鎖</button>
  <p class="center small" style="color:#fff;opacity:.8;margin-top:16px">我的記賬本 v${APP_VER}　資料只存在這支手機</p>`;
}

/* 收入／存錢目標：有生效月份的歷史 */
function historyModal(kind) {
  const isInc = kind === 'income';
  const hist = isInc ? S.settings.incomeHistory : S.settings.goalHistory;
  const title = isInc ? '固定月收入' : '每月存錢目標';
  const draw = () => {
    const sorted = [...hist].sort((a, b) => a.from < b.from ? 1 : -1);
    return `<p class="small muted">修改金額時請選「從哪個月開始」，之前月份的結算不會改變。</p>
    <ul class="list">${sorted.map(h => `<li><div class="main"><div class="title">${money(h.amount)}</div><div class="sub">從 ${fmtYM(h.from)} 起</div></div>
      ${hist.length > 1 ? `<button class="btn sm danger" data-del="${h.from}">刪除</button>` : ''}</li>`).join('')}</ul>
    <div class="card" style="margin-top:8px"><h3>新增／修改</h3>
      <div class="field"><label>金額</label><input class="input" id="h-amt" inputmode="numeric" placeholder="例：45000"></div>
      <div class="field"><label>從哪個月開始</label><input class="input" type="month" id="h-from" value="${ymOf(todayStr())}"></div>
      <button class="btn primary block" id="h-save">儲存</button></div>`;
  };
  openModal(title, draw(), function mount(root) {
    $$('[data-del]', root).forEach(b => b.onclick = async () => {
      const i = hist.findIndex(h => h.from === b.dataset.del);
      hist.splice(i, 1); await save(); root.innerHTML = draw(); mount(root); render();
    });
    $('#h-save', root).onclick = async () => {
      const amt = parseAmount($('#h-amt', root).value), from = $('#h-from', root).value;
      if (!(amt >= 0) || !from) return toast('請輸入金額與月份');
      const ex = hist.find(h => h.from === from);
      if (ex) ex.amount = amt; else hist.push({ from, amount: amt });
      await save(); toast('已儲存'); root.innerHTML = draw(); mount(root); render();
    };
  }, true);
}

const EMOJIS = ['🍱', '🍜', '☕', '🧋', '🍰', '🚌', '🚗', '⛽', '🅿️', '🧴', '🧻', '🏠', '💡', '📱', '🛒', '📦', '👗', '💄', '💇', '🏸', '📚', '✏️', '🧒', '👶', '🐶', '🏥', '💊', '🎁', '🎬', '🎮', '✈️', '🛡️', '💵', '💳', '💚', '💗', '💙', '🏦', '🎓', '🧾', '🔧', '🎀', '🎩', '❓'];
function emojiPicker(id, val) {
  return `<div class="row"><input class="input" id="${id}" value="${esc(val)}" style="width:70px;text-align:center;font-size:22px" maxlength="4">
    <span class="small muted">可直接輸入表情符號，或點下面選</span></div>
    <div class="chips" style="margin-top:8px">${EMOJIS.map(e => `<button type="button" class="chip" data-emoji="${e}" data-for="${id}">${e}</button>`).join('')}</div>`;
}
function bindEmoji(root) {
  $$('[data-emoji]', root).forEach(b => b.onclick = () => { $('#' + b.dataset.for, root).value = b.dataset.emoji; });
}

function catsModal() {
  const draw = () => `<p class="small muted">點類型可編輯；停用的類型不會出現在記帳選單，但舊紀錄保留。</p>
    <ul class="list">${S.categories.map(c => `<li class="tap" data-cat="${c.id}" style="${c.active ? '' : 'opacity:.45'}">
      <div class="ico" style="background:#fff">${esc(c.icon)}</div>
      <div class="main"><div class="title">${esc(c.name)}${c.active ? '' : '（停用）'}</div><div class="sub">預設付款：${esc(payOf(c.defaultPayment).name)}</div></div><span class="chev">›</span></li>`).join('')}</ul>
    <button class="btn primary block" id="cat-add" style="margin-top:10px">＋ 新增支出類型</button>`;
  openModal('支出類型', draw(), function mount(root) {
    $$('[data-cat]', root).forEach(li => li.onclick = () => catEdit(li.dataset.cat));
    $('#cat-add', root).onclick = () => catEdit(null);
  }, true);
}
function catEdit(id) {
  const c = id ? catOf(id) : { name: '', icon: '🧾', defaultPayment: 'linepay', active: true };
  const used = id && S.expenses.some(e => e.categoryId === id);
  const payOpts = S.payments.map(p => `<option value="${p.id}" ${p.id === c.defaultPayment ? 'selected' : ''}>${esc(p.icon + ' ' + p.name)}</option>`).join('');
  openModal(id ? '編輯支出類型' : '新增支出類型', `
    <div class="field"><label>名稱</label><input class="input" id="c-name" value="${esc(c.name)}"></div>
    <div class="field"><label>圖示</label>${emojiPicker('c-icon', c.icon)}</div>
    <div class="field"><label>預設付款方式</label><select class="input" id="c-pay">${payOpts}</select></div>
    ${id ? `<div class="field"><label><input type="checkbox" id="c-active" ${c.active ? 'checked' : ''}> 啟用中</label></div>` : ''}
    <div class="btn-row">${id ? `<button class="btn danger" id="c-del">${used ? '已有紀錄，只能停用' : '刪除'}</button>` : ''}<button class="btn primary" id="c-save">儲存</button></div>`, root => {
    bindEmoji(root);
    $('#c-save', root).onclick = async () => {
      const name = $('#c-name', root).value.trim(); if (!name) return toast('請輸入名稱');
      const o = { name, icon: $('#c-icon', root).value.trim() || '🧾', defaultPayment: $('#c-pay', root).value };
      if (id) Object.assign(c, o, { active: $('#c-active', root).checked });
      else S.categories.push({ id: uid(), active: true, ...o });
      await save(); toast('已儲存'); catsModal(); render();
    };
    const del = $('#c-del', root);
    if (del) { if (used) del.disabled = true; else del.onclick = async () => {
      if (!confirm(`確定刪除「${c.name}」？`)) return;
      S.categories = S.categories.filter(x => x.id !== id);
      await save(); catsModal(); render();
    }; }
  }, true);
}

function paysModal() {
  const draw = () => `<p class="small muted">點付款方式可編輯；停用的不會出現在記帳選單，但舊紀錄保留。</p>
    <ul class="list">${S.payments.map(p => `<li class="tap" data-pay="${p.id}" style="${p.active ? '' : 'opacity:.45'}">
      <div class="ico" style="background:#fff">${esc(p.icon)}</div>
      <div class="main"><div class="title">${esc(p.name)}${p.active ? '' : '（停用）'}</div></div><span class="chev">›</span></li>`).join('')}</ul>
    <button class="btn primary block" id="pay-add" style="margin-top:10px">＋ 新增付款方式</button>`;
  openModal('付款方式', draw(), root => {
    $$('[data-pay]', root).forEach(li => li.onclick = () => payEdit(li.dataset.pay));
    $('#pay-add', root).onclick = () => payEdit(null);
  }, true);
}
function payEdit(id) {
  const p = id ? payOf(id) : { name: '', icon: '💳', active: true };
  const used = id && (S.expenses.some(e => e.paymentId === id) || S.categories.some(c => c.defaultPayment === id) || S.fixed.some(f => f.paymentId === id));
  openModal(id ? '編輯付款方式' : '新增付款方式', `
    <div class="field"><label>名稱</label><input class="input" id="p-name" value="${esc(p.name)}"></div>
    <div class="field"><label>圖示</label>${emojiPicker('p-icon', p.icon)}</div>
    ${id ? `<div class="field"><label><input type="checkbox" id="p-active" ${p.active ? 'checked' : ''}> 啟用中</label></div>` : ''}
    <div class="btn-row">${id ? `<button class="btn danger" id="p-del">${used ? '使用中，只能停用' : '刪除'}</button>` : ''}<button class="btn primary" id="p-save">儲存</button></div>`, root => {
    bindEmoji(root);
    $('#p-save', root).onclick = async () => {
      const name = $('#p-name', root).value.trim(); if (!name) return toast('請輸入名稱');
      const o = { name, icon: $('#p-icon', root).value.trim() || '💳' };
      if (id) Object.assign(p, o, { active: $('#p-active', root).checked });
      else S.payments.push({ id: uid(), active: true, ...o });
      await save(); toast('已儲存'); paysModal(); render();
    };
    const del = $('#p-del', root);
    if (del) { if (used) del.disabled = true; else del.onclick = async () => {
      if (!confirm(`確定刪除「${p.name}」？`)) return;
      S.payments = S.payments.filter(x => x.id !== id);
      await save(); paysModal(); render();
    }; }
  }, true);
}

function fixedModal() {
  openModal('固定支出', `<p class="small muted">每月到了設定的日期，會自動幫你記一筆支出。改金額只影響之後的月份。</p>
    <ul class="list">${S.fixed.map(f => `<li class="tap" data-fx="${f.id}" style="${f.active ? '' : 'opacity:.45'}">
      <div class="ico" style="background:#fff">${esc(catOf(f.categoryId).icon)}</div>
      <div class="main"><div class="title">${esc(f.name)}${f.active ? '' : '（暫停）'}</div><div class="sub">每月 ${f.day} 號 · ${esc(payOf(f.paymentId).name)}</div></div>
      <div class="amt">${money(f.amount)}</div><span class="chev">›</span></li>`).join('') || '<div class="empty">沒有固定支出</div>'}</ul>
    <button class="btn primary block" id="fx-add" style="margin-top:10px">＋ 新增固定支出</button>`, root => {
    $$('[data-fx]', root).forEach(li => li.onclick = () => fixedEdit(li.dataset.fx));
    $('#fx-add', root).onclick = () => fixedEdit(null);
  }, true);
}
function fixedEdit(id) {
  const cur = ymOf(todayStr());
  const f = id ? S.fixed.find(x => x.id === id) : { name: '', amount: '', day: 1, categoryId: S.categories[0].id, paymentId: 'linepay', startMonth: cur, active: true };
  const catOpts = S.categories.filter(c => c.active || c.id === f.categoryId).map(c => `<option value="${c.id}" ${c.id === f.categoryId ? 'selected' : ''}>${esc(c.icon + ' ' + c.name)}</option>`).join('');
  const payOpts = S.payments.filter(p => p.active || p.id === f.paymentId).map(p => `<option value="${p.id}" ${p.id === f.paymentId ? 'selected' : ''}>${esc(p.icon + ' ' + p.name)}</option>`).join('');
  const dayOpts = Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}" ${i + 1 === f.day ? 'selected' : ''}>${i + 1} 號${i + 1 >= 29 ? '（小月取月底）' : ''}</option>`).join('');
  openModal(id ? '編輯固定支出' : '新增固定支出', `
    <div class="field"><label>名稱</label><input class="input" id="x-name" value="${esc(f.name)}" placeholder="例：妹妹羽球月費"></div>
    <div class="field"><label>每月金額</label><input class="input" id="x-amt" inputmode="numeric" value="${f.amount}"></div>
    <div class="field"><label>每月幾號入帳</label><select class="input" id="x-day">${dayOpts}</select></div>
    <div class="field"><label>支出類型</label><select class="input" id="x-cat">${catOpts}</select></div>
    <div class="field"><label>付款方式</label><select class="input" id="x-pay">${payOpts}</select></div>
    <div class="field"><label>從哪個月開始</label><input class="input" type="month" id="x-start" value="${f.startMonth}"></div>
    ${id ? `<div class="field"><label><input type="checkbox" id="x-active" ${f.active ? 'checked' : ''}> 啟用中（取消就暫停自動入帳）</label></div>` : ''}
    <div class="btn-row">${id ? `<button class="btn danger" id="x-del">刪除</button>` : ''}<button class="btn primary" id="x-save">儲存</button></div>
    ${id ? '<p class="small muted">刪除只會停止之後的自動入帳，已經記下的紀錄會保留。</p>' : ''}`, root => {
    $('#x-save', root).onclick = async () => {
      const name = $('#x-name', root).value.trim(), amt = parseAmount($('#x-amt', root).value);
      if (!name || !(amt > 0)) return toast('請輸入名稱與金額');
      const o = { name, amount: amt, day: Number($('#x-day', root).value), categoryId: $('#x-cat', root).value, paymentId: $('#x-pay', root).value, startMonth: $('#x-start', root).value || cur };
      if (id) {
        const wasActive = f.active, nowActive = $('#x-active', root).checked;
        Object.assign(f, o, { active: nowActive });
        if (!wasActive && nowActive && f.startMonth < cur) f.startMonth = cur; // 重新啟用不補記暫停期間
      } else S.fixed.push({ id: uid(), active: true, ...o });
      genFixed();
      await save(); toast('已儲存'); fixedModal(); render();
    };
    const del = $('#x-del', root);
    if (del) del.onclick = async () => {
      if (!confirm(`確定刪除固定支出「${f.name}」？`)) return;
      S.fixed = S.fixed.filter(x => x.id !== id);
      await save(); fixedModal(); render();
    };
  }, true);
}

function imagesModal() {
  const slots = [['home', '首頁／鎖定畫面'], ['good', '達標時'], ['bad', '超支時']];
  const draw = () => `<p class="small muted">從手機相簿選你喜歡的角色圖片。圖片只存在這支手機，也會一起放進備份檔。</p>
    <div class="img-slots">${slots.map(([k, t]) => `<div class="img-slot"><div class="box" data-pick="${k}">${IMG[k] ? `<img src="${IMG[k]}" alt="">` : '＋'}</div>${t}
      ${IMG[k] ? `<div><button class="btn sm" style="margin-top:4px" data-rm="${k}">移除</button></div>` : ''}</div>`).join('')}</div>`;
  openModal('角色圖片', draw(), function mount(root) {
    $$('[data-pick]', root).forEach(b => b.onclick = async () => {
      const f = await pickFile('image/*'); if (!f) return;
      try { IMG[b.dataset.pick] = await readImage(f); } catch { return toast('無法讀取這張圖片'); }
      await DB.set('img', IMG); root.innerHTML = draw(); mount(root); render();
    });
    $$('[data-rm]', root).forEach(b => b.onclick = async () => {
      delete IMG[b.dataset.rm]; await DB.set('img', IMG); root.innerHTML = draw(); mount(root); render();
    });
  }, true);
}
function readImage(file) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => {
      const img = new Image();
      img.onload = () => {
        const max = 600, s = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        res(c.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = rej; img.src = fr.result;
    };
    fr.onerror = rej; fr.readAsDataURL(file);
  });
}

function passwordModal() {
  openModal('變更密碼', `<form id="pw-form">
    <div class="field"><label>目前密碼</label><input class="input" type="password" id="o-pw" required></div>
    <div class="field"><label>新密碼（至少 4 碼）</label><input class="input" type="password" id="n-pw1" required></div>
    <div class="field"><label>再輸入一次新密碼</label><input class="input" type="password" id="n-pw2" required></div>
    <p class="small muted">之前匯出的備份檔，仍然要用「當時的密碼」才能打開。</p>
    <button class="btn primary block" type="submit">變更</button></form>`, root => {
    $('#pw-form', root).onsubmit = async ev => {
      ev.preventDefault();
      const a = $('#n-pw1', root).value, b = $('#n-pw2', root).value;
      try {
        const v = await DB.get('vault');
        await decryptWith(await deriveKey($('#o-pw', root).value, v.salt, v.iter), v.iv, v.ct);
      } catch { return toast('目前密碼不正確'); }
      if (a.length < 4) return toast('新密碼至少 4 碼');
      if (a !== b) return toast('兩次輸入的新密碼不一樣');
      SALT = newSalt(); KEY = await deriveKey(a, SALT, ITER);
      await save(); closeModal(); toast('✅ 密碼已變更');
    };
  });
}

function lockSettingModal() {
  const opts = [0, 1, 3, 5, 15, 30];
  openModal('自動上鎖', `<p class="small muted">切換到別的 App 超過這個時間，回來時就要重新輸入密碼。</p>
    <div class="chips">${opts.map(m => `<button class="chip ${S.settings.lockMinutes === m ? 'on' : ''}" data-min="${m}">${m === 0 ? '立即' : m + ' 分鐘'}</button>`).join('')}</div>`, root => {
    $$('[data-min]', root).forEach(b => b.onclick = async () => {
      S.settings.lockMinutes = Number(b.dataset.min); await save(); closeModal(); render();
    });
  });
}

function startMonthModal() {
  openModal('記帳起始月份', `<p class="small muted">月計算、年計算從這個月開始算。固定支出也從這個月開始自動入帳。</p>
    <div class="field"><input class="input" type="month" id="s-m" value="${S.startMonth}" max="${ymOf(todayStr())}"></div>
    <button class="btn primary block" id="s-save">儲存</button>`, root => {
    $('#s-save', root).onclick = async () => {
      const v = $('#s-m', root).value; if (!v) return;
      S.startMonth = v; genFixed(); await save(); closeModal(); render(); toast('已儲存');
    };
  });
}

/* ---------- 記帳／編輯支出 ---------- */
function expenseModal(id) {
  const e = id ? expOf(id) : null;
  const st = {
    amount: e ? e.amount : '',
    cat: e ? e.categoryId : null,
    pay: e ? e.paymentId : 'linepay',
    date: e ? e.date : todayStr(),
    note: e ? e.note : '',
  };
  const cats = S.categories.filter(c => c.active || c.id === st.cat);
  const pays = S.payments.filter(p => p.active || p.id === st.pay);
  const refs = e ? refundsOf(e.id) : [];
  const refunded = refs.reduce((a, r) => a + r.amount, 0);
  openModal(e ? '編輯支出' : '記一筆', `
    <div class="field"><label>金額</label><div class="amount-wrap"><input class="input amount-input" id="f-amt" inputmode="numeric" value="${st.amount}" placeholder="0"></div></div>
    <div class="field"><label>支出類型</label><div class="chips" id="f-cats">${cats.map(c => `<button type="button" class="chip ${c.id === st.cat ? 'on' : ''}" data-c="${c.id}">${esc(c.icon)} ${esc(c.name)}</button>`).join('')}</div></div>
    <div class="field"><label>付款方式</label><div class="chips" id="f-pays">${pays.map(p => `<button type="button" class="chip pay ${p.id === st.pay ? 'on' : ''}" data-p="${p.id}">${esc(p.icon)} ${esc(p.name)}</button>`).join('')}</div></div>
    <div class="field"><label>明細說明</label><input class="input" id="f-note" value="${esc(st.note)}" placeholder="例：全聯 牛奶、雞蛋"></div>
    <div class="field"><label>日期　<span class="muted" id="f-date-lbl">${fmtDateW(st.date)}</span></label><input class="input" type="date" id="f-date" value="${st.date}"></div>
    ${e?.fixedId ? '<p class="small fixed-tag">這筆是固定支出自動記的，可以修改金額或刪除。</p>' : ''}
    ${e ? `<div class="card" style="margin:12px 0 0;padding:12px"><div class="row between"><b>退貨／退款</b>
        <button type="button" class="btn sm navy" id="f-refund" ${refunded >= e.amount ? 'disabled' : ''}>＋ 新增退款</button></div>
        ${refs.length ? `<ul class="list">${refs.map(r => `<li class="tap" data-r="${r.id}"><div class="main"><div class="title">${fmtDate(r.date)} 退 ${money(r.amount)}</div><div class="sub">${esc(r.note || '')}</div></div><span class="chev">›</span></li>`).join('')}</ul>
          <div class="small muted">已退 ${money(refunded)}，這筆實際支出 ${money(e.amount - refunded)}（算在 ${fmtYM(ymOf(e.date))}）</div>`
          : '<div class="small muted" style="margin-top:6px">退款金額會回算到這筆支出的月份。</div>'}</div>` : ''}
    <div class="btn-row">${e ? '<button type="button" class="btn danger" id="f-del">刪除</button>' : ''}<button type="button" class="btn primary" id="f-save">${e ? '儲存' : '記下來'}</button></div>`, root => {
    if (!e) setTimeout(() => $('#f-amt', root).focus(), 80);
    $$('[data-c]', root).forEach(b => b.onclick = () => {
      st.cat = b.dataset.c;
      $$('[data-c]', root).forEach(x => x.classList.toggle('on', x === b));
      const dp = catOf(st.cat).defaultPayment;
      if (dp && S.payments.some(p => p.id === dp && p.active)) {
        st.pay = dp;
        $$('[data-p]', root).forEach(x => x.classList.toggle('on', x.dataset.p === dp));
      }
    });
    $$('[data-p]', root).forEach(b => b.onclick = () => {
      st.pay = b.dataset.p;
      $$('[data-p]', root).forEach(x => x.classList.toggle('on', x === b));
    });
    $('#f-date', root).onchange = ev => { if (ev.target.value) $('#f-date-lbl', root).textContent = fmtDateW(ev.target.value); };
    $('#f-save', root).onclick = async ev => {
      if (ev.currentTarget.disabled) return;
      const amt = parseAmount($('#f-amt', root).value);
      const date = $('#f-date', root).value;
      if (!(amt > 0)) return toast('請輸入金額');
      if (!st.cat) return toast('請選支出類型');
      if (!date) return toast('請選日期');
      if (e && amt < refunded) return toast(`金額不能小於已退款的 ${money(refunded)}`);
      ev.currentTarget.disabled = true;
      const o = { amount: amt, categoryId: st.cat, paymentId: st.pay, date, note: $('#f-note', root).value.trim() };
      if (e) Object.assign(e, o);
      else S.expenses.push({ id: uid(), createdAt: Date.now(), ...o });
      await save();
      closeModal(); render();
      toast(e ? '已儲存' : `✅ 記下 ${money(amt)}`);
    };
    if (e) {
      $('#f-del', root).onclick = async () => {
        if (!confirm(`確定刪除這筆 ${money(e.amount)} 的支出？${refs.length ? '\n它的退款紀錄也會一起刪除。' : ''}`)) return;
        S.expenses = S.expenses.filter(x => x.id !== e.id);
        S.refunds = S.refunds.filter(r => r.expenseId !== e.id);
        await save(); closeModal(); render(); toast('已刪除');
      };
      const rb = $('#f-refund', root); if (rb) rb.onclick = () => refundModal(e.id, null);
      $$('[data-r]', root).forEach(li => li.onclick = () => refundModal(e.id, li.dataset.r));
    }
  }, true);
}

function refundModal(expId, refId) {
  const e = expOf(expId);
  const r = refId ? S.refunds.find(x => x.id === refId) : null;
  const others = refundsOf(expId).filter(x => x.id !== refId).reduce((a, x) => a + x.amount, 0);
  const maxAmt = e.amount - others;
  const c = catOf(e.categoryId);
  openModal(r ? '編輯退款' : '新增退款', `
    <div class="card" style="margin:6px 0;padding:12px">
      <div class="small muted">原本的支出</div>
      <div><b>${esc(c.icon)} ${esc(e.note || c.name)}</b></div>
      <div class="small">${fmtDateW(e.date)} · ${esc(payOf(e.paymentId).name)} · ${money(e.amount)}</div>
      ${others ? `<div class="small muted">其他退款已退 ${money(others)}</div>` : ''}
    </div>
    <div class="field"><label>退款金額（最多 ${money(maxAmt)}）</label><div class="amount-wrap"><input class="input amount-input" id="r-amt" inputmode="numeric" value="${r ? r.amount : maxAmt}"></div></div>
    <div class="field"><label>收到退款的日期　<span class="muted" id="r-date-lbl">${fmtDateW(r ? r.date : todayStr())}</span></label><input class="input" type="date" id="r-date" value="${r ? r.date : todayStr()}"></div>
    <div class="field"><label>說明</label><input class="input" id="r-note" value="${esc(r ? r.note : '')}" placeholder="例：退貨一件"></div>
    <p class="small muted">💡 退款金額會回算到 <b>${fmtYM(ymOf(e.date))}</b>（原支出的月份），那個月的支出會減少。</p>
    <div class="btn-row">${r ? '<button type="button" class="btn danger" id="r-del">刪除退款</button>' : ''}<button type="button" class="btn primary" id="r-save">儲存</button></div>`, root => {
    $('#r-date', root).onchange = ev => { if (ev.target.value) $('#r-date-lbl', root).textContent = fmtDateW(ev.target.value); };
    $('#r-save', root).onclick = async ev => {
      if (ev.currentTarget.disabled) return;
      const amt = parseAmount($('#r-amt', root).value), date = $('#r-date', root).value;
      if (!(amt > 0)) return toast('請輸入退款金額');
      if (amt > maxAmt) return toast(`退款不能超過 ${money(maxAmt)}`);
      if (!date) return toast('請選日期');
      ev.currentTarget.disabled = true;
      const o = { amount: amt, date, note: $('#r-note', root).value.trim() };
      if (r) Object.assign(r, o); else S.refunds.push({ id: uid(), expenseId: expId, createdAt: Date.now(), ...o });
      await save(); toast(`✅ 已記錄退款，${fmtYM(ymOf(e.date))} 支出減少 ${money(amt)}`, 3000);
      expenseModal(expId); render();
    };
    if (r) $('#r-del', root).onclick = async () => {
      if (!confirm('確定刪除這筆退款？')) return;
      S.refunds = S.refunds.filter(x => x.id !== r.id);
      await save(); expenseModal(expId); render();
    };
  }, true);
}

/* 點類型占比 → 明細 */
function drillModal(key, id, period) {
  let items, label;
  const rm = refundMap();
  if (period.startsWith('m:')) { const ym = period.slice(2); items = monthItems(ym, rm); label = fmtYM(ym); }
  else {
    const yr = period.slice(2);
    items = Array.from({ length: 12 }, (_, i) => `${yr}-${pad(i + 1)}`).filter(isTracked).flatMap(ym => monthItems(ym, rm));
    label = `${yr} 年`;
  }
  items = items.filter(e => e[key] === id).sort((a, b) => a.date < b.date ? 1 : -1);
  const o = key === 'categoryId' ? catOf(id) : payOf(id);
  const total = items.reduce((a, e) => a + e.net, 0);
  openModal(`${o.icon} ${o.name}`, `<p class="small muted">${label}　共 ${items.length} 筆，實際支出 ${money(total)}</p>
    <ul class="list">${items.map(e => expRow(e).replace('<div class="sub">', `<div class="sub">${fmtDate(e.date)} · `)).join('')}</ul>`, null, true);
}

/* ---------- 彈窗 ---------- */
function openModal(title, html, onMount) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="modal-back"><div class="modal" role="dialog" aria-modal="true">
    <div class="modal-title"><span>${esc(title)}</span><button class="x" data-close aria-label="關閉">×</button></div>
    <div class="modal-body">${html}</div></div></div>`;
  const back = $('.modal-back', root);
  back.addEventListener('click', ev => {
    if (ev.target === back || ev.target.closest('[data-close]')) closeModal();
  });
  const body = $('.modal-body', root);
  if (onMount) onMount(body);
}
function closeModal() { $('#modal-root').innerHTML = ''; }

/* ---------- 事件 ---------- */
const ACT = {
  tab: el => { UI.tab = el.dataset.id; closeModal(); render(); window.scrollTo(0, 0); },
  mode: el => { UI.mode = el.dataset.id; render(); },
  add: () => expenseModal(null),
  editExp: el => expenseModal(el.dataset.id),
  editRefund: el => { const r = S.refunds.find(x => x.id === el.dataset.id); if (r) refundModal(r.expenseId, r.id); },
  prev: () => { if (UI.mode === 'month') UI.ym = addMonths(UI.ym, -1); else UI.year--; render(); },
  next: () => { if (UI.mode === 'month') UI.ym = addMonths(UI.ym, 1); else UI.year++; render(); },
  gotoMonth: el => { UI.mode = 'month'; UI.ym = el.dataset.id; render(); window.scrollTo(0, 0); },
  recPrev: () => { UI.recYm = addMonths(UI.recYm === 'all' ? ymOf(todayStr()) : UI.recYm, -1); render(); },
  recNext: () => { UI.recYm = addMonths(UI.recYm === 'all' ? ymOf(todayStr()) : UI.recYm, 1); render(); },
  recAll: () => { UI.recYm = UI.recYm === 'all' ? ymOf(todayStr()) : 'all'; render(); },
  drill: el => drillModal(el.dataset.key, el.dataset.id, el.dataset.period),
  dismissBackup: async () => { S.settings.backupDismissed = ymOf(todayStr()); await save(); render(); },
  exportBackup: async () => { suppressLock(); download(backupName(), await makeBackupJson(), 'application/json'); await markBackedUp(); toast('✅ 備份檔已下載'); },
  shareBackup: async () => {
    const file = new File([await makeBackupJson()], backupName(), { type: 'application/json' });
    if (!navigator.canShare({ files: [file] })) return toast('這支手機不支援分享檔案，請用下載');
    suppressLock();
    try { await navigator.share({ files: [file], title: '記賬本備份' }); await markBackedUp(); toast('✅ 已分享備份'); }
    catch (err) { if (err.name !== 'AbortError') toast('分享失敗：' + err.message); }
  },
  importBackup: () => importBackup(),
  exportCsv: () => exportCsv(),
  setIncome: () => historyModal('income'),
  setGoal: () => historyModal('goal'),
  setFixed: () => fixedModal(),
  setCats: () => catsModal(),
  setPays: () => paysModal(),
  setImages: () => imagesModal(),
  setPassword: () => passwordModal(),
  setLock: () => lockSettingModal(),
  setStart: () => startMonthModal(),
  lockNow: () => lock(),
};
document.addEventListener('click', ev => {
  const el = ev.target.closest('[data-act]');
  if (!el || !ACT[el.dataset.act]) return;
  if (el.closest('#modal-root') && !el.closest('.modal')) return;
  ev.preventDefault();
  ACT[el.dataset.act](el, ev);
});
document.addEventListener('submit', ev => {
  const f = ev.target.closest('[data-submit]'); if (!f) return;
  ev.preventDefault();
  if (f.dataset.submit === 'setup') doSetup();
  else if (f.dataset.submit === 'unlock') doUnlock();
});
document.addEventListener('input', ev => {
  if (ev.target.id === 'rec-q') { UI.q = ev.target.value; renderRecList(); }
});
document.addEventListener('change', ev => {
  if (ev.target.id === 'rec-cat') { UI.fCat = ev.target.value; renderRecList(); }
  if (ev.target.id === 'rec-pay') { UI.fPay = ev.target.value; renderRecList(); }
});

/* ---------- 自動上鎖 ---------- */
let hiddenAt = 0, lockSuppressed = false;
function suppressLock() { lockSuppressed = true; }
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (!S) return;
  if (lockSuppressed) { lockSuppressed = false; return; }
  const mins = S.settings.lockMinutes;
  if (Date.now() - hiddenAt >= mins * 60000) { lock(); return; }
  if (genFixed()) save();
  if (!$('#modal-root').innerHTML) render();
});

/* ---------- 啟動 ---------- */
(async function boot() {
  if (!window.crypto?.subtle) {
    app.innerHTML = `<div class="lock"><div class="card"><h3>無法啟動</h3><p>這個瀏覽器不支援加密功能，請用 Chrome 從 https 網址開啟。</p></div></div>`;
    return;
  }
  try {
    HAS_VAULT = !!(await DB.get('vault'));
    IMG = (await DB.get('img')) || {};
  } catch (e) {
    app.innerHTML = `<div class="lock"><div class="card"><h3>無法讀取資料</h3><p>${esc(e.message)}</p></div></div>`;
    return;
  }
  render();
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW', err));
  }
})();
