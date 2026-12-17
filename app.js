/* 明洲的旅遊地圖 — 純前端、無建置步驟 */
(function () {
  'use strict';

  // ===== 常數 =====
  var SCHEMA_VERSION = 1;
  var KEYS = {
    records: 'travelmap.records',
    bak: 'travelmap.records.bak',
    meta: 'travelmap.meta',
    nav: 'travelmap.nav'
  };
  var CATEGORIES = {
    sight: { label: '景點', icon: '景' },
    food: { label: '美食', icon: '食' },
    lodging: { label: '住宿', icon: '宿' },
    supply: { label: '加油補給', icon: '油' }
  };
  var NAV_MODES = [
    ['two-wheeler', '機車'],
    ['driving', '開車'],
    ['walking', '步行'],
    ['bicycling', '自行車'],
    ['transit', '大眾運輸']
  ];
  var DEFAULT_MODE = 'two-wheeler';
  // 每日路線色與路線外框色定義在 style.css 的 CSS 變數；這裡讀出實際色值給 SVG 線條用（讀不到時用備援值）
  var ROOT_CSS = window.getComputedStyle(document.documentElement);
  function cssVar(name, fallback) {
    var v = ROOT_CSS.getPropertyValue(name).trim();
    return v || fallback;
  }
  var DAY_COLORS = ['#a1366e', '#0a58ca', '#3d7a1f', '#7a3fc2', '#a35200', '#0f7c86', '#4d5b16', '#6b3a2a']
    .map(function (c, i) { return cssVar('--day-' + (i + 1), c); });
  var CASING_COLOR = cssVar('--route-casing', '#ffffff');
  var FAINT_COLOR = cssVar('--route-faint', '#9aa1a9');
  var ROUTE_W = 5; // 彩色路線寬度；白外框 = ROUTE_W + 4
  var LOC_COLOR = cssVar('--loc', '#1f5fae');
  var FUEL_KEY = 'travel-map-fuel';
  var WP_MIN_ZOOM = 11;      // 途經點編號在此縮放以上才顯示
  var FUEL_MIN_CLUSTER_OFF = 13; // 此縮放以上加油站不再聚合
  var OFF_ROUTE_M = 1000;    // 離路線超過此距離視為偏離
  var REMIND_DAYS = 7;
  var MAX_IMPORT_BYTES = 5 * 1024 * 1024;
  var ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
  var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  var ROUTE_FILE_RE = /^[A-Za-z0-9_-]+\.json$/;
  var ROUTE_CLEARED_KEY = 'travelmap.routeCleared'; // sessionStorage：本次瀏覽使用者已清除路線
  var MAX_POINT_NOTE = 1000;
  var MAX_DAY_NOTE = 2000;
  var MAX_ROUTE_NOTE = 4000;
  var MAX_PATH_POINTS = 5000;
  // v19：舊的 'travelmap.navOrient'（朝前／北朝上記憶）已停用：每次開導航都從朝前開始，北朝上只在當次有效
  var ALT3_DATE = '2026-12-14'; // 浪漫台三線替代路線只對應這一天（預設環島路線的第 1 天）

  // ===== 小工具 =====
  function $(id) { return document.getElementById(id); }

  // 建立元素；文字一律用 textContent，避免 XSS
  function el(tag, props, children) {
    var node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (v === undefined || v === null) return;
        if (k === 'text') node.textContent = v;
        else if (k === 'className') node.className = v;
        else if (k === 'onclick') node.addEventListener('click', v);
        else if (k === 'onchange') node.addEventListener('change', v);
        else node.setAttribute(k, v);
      });
    }
    (children || []).forEach(function (c) {
      if (c === null || c === undefined) return;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }

  function safeUrl(u) {
    if (typeof u !== 'string') return null;
    try {
      var url = new URL(u.trim());
      if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
    } catch (e) { /* 非合法網址 */ }
    return null;
  }

  function isFiniteNum(n) { return typeof n === 'number' && isFinite(n); }
  function validLat(n) { return isFiniteNum(n) && n >= -90 && n <= 90; }
  function validLng(n) { return isFiniteNum(n) && n >= -180 && n <= 180; }
  function validDate(s) { return typeof s === 'string' && DATE_RE.test(s) && !isNaN(Date.parse(s)); }
  function validIso(s) { return typeof s === 'string' && s.length <= 40 && !isNaN(Date.parse(s)); }

  function newId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  // 今天（Asia/Taipei 時區）的 YYYY-MM-DD；網址 ?today=YYYY-MM-DD 可覆蓋（測試用）
  function tripToday() {
    try {
      var q = new URLSearchParams(location.search).get('today');
      if (q && validDate(q)) return q;
    } catch (e) { /* 忽略 */ }
    try {
      var s = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      if (DATE_RE.test(s)) return s;
    } catch (e2) { /* 舊瀏覽器 */ }
    return todayStr();
  }
  // 實際今天（不受 ?today 覆蓋），用於日落倒數是否有意義
  function realTaipeiToday() {
    try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); } catch (e) { return todayStr(); }
  }
  var WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
  function fmtMonthDay(ymd) {
    if (!validDate(ymd)) return '';
    var p = ymd.split('-').map(Number);
    var wd = new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay();
    return p[1] + '/' + p[2] + ' 週' + WEEKDAYS[wd];
  }

  // ===== 省道／縣道盾牌標籤 =====
  // 省道「台9戊」、縣道「縣道199甲」；縣道一定要有「縣道」前綴，避免把台9戊、8K+211、342K 等數字誤判成路號
  var ROAD_RE = /台\d+[甲乙丙丁戊己庚辛]?|縣道\d+[甲乙丙丁戊己庚辛]?/g;
  var COUNTY_PREFIX = '縣道';
  function shield(name) {
    if (name.indexOf(COUNTY_PREFIX) === 0) {
      // 路牌只顯示路號（199、199甲），讀屏念「縣道199」
      return el('span', { className: 'shield shield-county', text: name.slice(COUNTY_PREFIX.length), 'aria-label': name });
    }
    return el('span', { className: 'shield', text: name, 'aria-label': '省道' + name });
  }
  // 將文字切成「文字節點＋粗體路號」附加到 parent（不使用 innerHTML）。
  // 盾牌只畫在每日卡片的「主要道路」那一列，內文路號一律用粗體純文字。
  function appendRoadText(parent, text) {
    var s = String(text || ''), last = 0, m;
    ROAD_RE.lastIndex = 0;
    while ((m = ROAD_RE.exec(s)) !== null) {
      if (m.index > last) parent.appendChild(document.createTextNode(s.slice(last, m.index)));
      parent.appendChild(el('b', { className: 'road', text: m[0] }));
      last = m.index + m[0].length;
    }
    if (last < s.length) parent.appendChild(document.createTextNode(s.slice(last)));
    return parent;
  }
  function textWithRoads(tag, className, text) { return appendRoadText(el(tag, { className: className }), text); }
  // v18：每日 note 內的 https:// 來源網址轉成可點連結（只用 DOM 建節點，不使用 innerHTML）；
  // 其餘文字照舊走 appendRoadText（路號粗體）。網址結尾的標點（。、，等）不包進連結。
  var URL_RE = /https:\/\/[^\s、。，；：「」『』（）【】<>"'`]+/g;
  var URL_TRAIL_RE = /[.,;:!?)\]}]+$/;
  function appendNoteText(parent, text) {
    var s = String(text || ''), last = 0, m;
    URL_RE.lastIndex = 0;
    while ((m = URL_RE.exec(s)) !== null) {
      var raw = m[0].replace(URL_TRAIL_RE, '');
      var href = safeUrl(raw);
      if (!href || raw.length <= 'https://'.length) continue; // 不合法就當一般文字
      if (m.index > last) appendRoadText(parent, s.slice(last, m.index));
      parent.appendChild(el('a', { href: href, target: '_blank', rel: 'noopener', className: 'note-link', text: raw }));
      last = m.index + raw.length;
      URL_RE.lastIndex = last; // 被剝掉的結尾標點交回一般文字
    }
    if (last < s.length) appendRoadText(parent, s.slice(last));
    return parent;
  }
  function noteWithLinks(tag, className, text) { return appendNoteText(el(tag, { className: className }), text); }

  // 每日 note 切句：警告句（黃黑區塊）與其他說明
  var WARN_RE = /刨鋪|封閉|封路|施工|補給|預警|注意|未確認|不能|禁|改道/;
  var ALT_RE = /^(【?替代|【?備選|縮短備案|【路線說明】|【來源】|・|[A-Z]\.)/;
  function splitSentences(text) {
    return (String(text || '').match(/[^。\n]+。?/g) || []).map(function (s) { return s.trim(); }).filter(function (s) { return s && s !== '。'; });
  }
  function classifyNote(text) {
    var warn = [], rest = [];
    splitSentences(text).forEach(function (s) { (WARN_RE.test(s) ? warn : rest).push(s); });
    return { warn: warn, rest: rest };
  }
  // 主要道路：由 note 抽出（略過警告句、替代方案與共同說明），去重保留順序
  function mainRoads(text) {
    var seen = Object.create(null), out = [];
    String(text || '').split('\n').forEach(function (line) {
      var t = line.trim();
      if (ALT_RE.test(t)) return;
      splitSentences(t).forEach(function (s) {
        if (WARN_RE.test(s)) return;
        (s.match(ROAD_RE) || []).forEach(function (r) { if (!seen[r]) { seen[r] = true; out.push(r); } });
      });
    });
    return out;
  }

  // 起訖簡稱：去掉括號說明，取到「市」「區」等
  function shortPlace(name) {
    var s = String(name || '').replace(/[（(][^）)]*[）)]/g, '').trim();
    var m = s.match(/^[^市縣]{2,3}[市縣]立(.{2})/);
    if (m) return m[1];
    s = s.replace(/周邊$/, '').replace(/(火車站|車站)$/, '').replace(/(市區|大街)$/, '').replace(/(鄉|鎮|市|區)公所$/, '');
    if (s.length > 4) s = s.slice(0, 2); // 「台南赤崁樓」→「台南」
    return s || String(name || '');
  }

  // ===== 地理計算 =====
  var EARTH_R = 6371008.8;
  function haversine(a, b) {
    var p1 = a[0] * Math.PI / 180, p2 = b[0] * Math.PI / 180;
    var dp = p2 - p1, dl = (b[1] - a[1]) * Math.PI / 180;
    var h = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  // path 累計大圓距離（公尺）
  function buildPathInfo(path) {
    var cum = [0];
    for (var i = 1; i < path.length; i++) cum.push(cum[i - 1] + haversine(path[i - 1], path[i]));
    return { path: path, cum: cum, total: cum[cum.length - 1] };
  }
  // 投影到 path：找最近線段（以該點為中心的局部平面近似），回傳沿線距離與離線距離（公尺）
  function projectOnPath(info, ll) {
    var path = info.path, kx = 111320 * Math.cos(ll[0] * Math.PI / 180), ky = 110540;
    var best = { off: Infinity, along: 0 };
    for (var i = 0; i < path.length - 1; i++) {
      var ax = (path[i][1] - ll[1]) * kx, ay = (path[i][0] - ll[0]) * ky;
      var bx = (path[i + 1][1] - ll[1]) * kx, by = (path[i + 1][0] - ll[0]) * ky;
      var dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
      var t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      var px = ax + t * dx, py = ay + t * dy, off = Math.sqrt(px * px + py * py);
      if (off < best.off) best = { off: off, along: info.cum[i] + t * (info.cum[i + 1] - info.cum[i]) };
    }
    return best;
  }

  // 日落時間（NOAA 太陽位置公式，本機計算）：回傳該日 UTC 午夜起算的分鐘數；極區無日落回 null
  function sunsetUtcMinutes(lat, lng, ymd) {
    var p = ymd.split('-').map(Number);
    var rad = Math.PI / 180;
    function calc(minUtc) {
      var jd = Date.UTC(p[0], p[1] - 1, p[2]) / 86400000 + 2440587.5 + minUtc / 1440;
      var T = (jd - 2451545) / 36525;
      var L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360;
      var M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
      var e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
      var C = Math.sin(M * rad) * (1.914602 - T * (0.004817 + 0.000014 * T)) + Math.sin(2 * M * rad) * (0.019993 - 0.000101 * T) + Math.sin(3 * M * rad) * 0.000289;
      var lambda = L0 + C - 0.00569 - 0.00478 * Math.sin((125.04 - 1934.136 * T) * rad);
      var eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
      var eps = eps0 + 0.00256 * Math.cos((125.04 - 1934.136 * T) * rad);
      var decl = Math.asin(Math.sin(eps * rad) * Math.sin(lambda * rad));
      var y = Math.tan(eps * rad / 2); y *= y;
      var eqT = 4 / rad * (y * Math.sin(2 * L0 * rad) - 2 * e * Math.sin(M * rad) + 4 * e * y * Math.sin(M * rad) * Math.cos(2 * L0 * rad) -
        0.5 * y * y * Math.sin(4 * L0 * rad) - 1.25 * e * e * Math.sin(2 * M * rad));
      var cosH = Math.cos(90.833 * rad) / (Math.cos(lat * rad) * Math.cos(decl)) - Math.tan(lat * rad) * Math.tan(decl);
      if (cosH < -1 || cosH > 1) return null;
      var H = Math.acos(cosH) / rad;
      return 720 - 4 * lng - eqT + 4 * H;
    }
    var first = calc(720 - 4 * lng); // 先以當地正午估算，再以估得的日落時刻修正一次
    return first === null ? null : calc(first);
  }
  function sunsetInfo(lat, lng, ymd) {
    var m = sunsetUtcMinutes(lat, lng, ymd);
    if (m === null) return null;
    var p = ymd.split('-').map(Number);
    var at = Date.UTC(p[0], p[1] - 1, p[2]) + m * 60000;
    var local = Math.round(m + 480); // Asia/Taipei = UTC+8，無夏令時間
    var hh = Math.floor(((local % 1440) + 1440) % 1440 / 60), mm = ((local % 60) + 60) % 60;
    return { at: at, text: String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0') };
  }

  function fmtDateTime(iso) {
    if (!iso) return '從未';
    var d = new Date(iso);
    if (isNaN(d)) return '從未';
    return d.toLocaleString('zh-TW', { hour12: false });
  }

  var toastTimer = null;
  // kind === 'err'：錯誤吐司（左側琥珀小方塊、可到兩行）；其他一律單行
  function toast(msg, ms, kind) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.toggle('err', kind === 'err');
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, ms || 3500);
  }

  function readJSON(key) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  function writeJSON(key, obj) {
    try { localStorage.setItem(key, JSON.stringify(obj)); return true; } catch (e) { return false; }
  }

  // ===== 資料驗證 =====
  function normalizeRecord(r, where) {
    var p = where ? where + '：' : '';
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error(p + '不是物件');
    if (typeof r.id !== 'string' || !ID_RE.test(r.id)) throw new Error(p + 'id 格式錯誤');
    if (!Object.prototype.hasOwnProperty.call(CATEGORIES, r.category)) throw new Error(p + '類別不正確');
    var name = typeof r.name === 'string' ? r.name.trim() : '';
    if (!name || name.length > 100) throw new Error(p + '名稱需為 1–100 字');
    if (!validLat(r.lat) || !validLng(r.lng)) throw new Error(p + '座標不正確');
    var rating = r.rating === undefined ? null : r.rating;
    if (rating !== null && !(Number.isInteger(rating) && rating >= 1 && rating <= 5)) throw new Error(p + '評分需為 1–5');
    var note = r.note === undefined ? '' : r.note;
    if (typeof note !== 'string' || note.length > 2000) throw new Error(p + '心得格式錯誤或超過 2000 字');
    var date = r.date === undefined ? '' : r.date;
    if (date !== '' && !validDate(date)) throw new Error(p + '日期格式需為 YYYY-MM-DD');
    var photos = r.photos === undefined ? [] : r.photos;
    if (!Array.isArray(photos) || photos.length > 10) throw new Error(p + '照片連結需為陣列且最多 10 個');
    var cleanPhotos = photos.map(function (u) {
      var s = safeUrl(u);
      if (!s) throw new Error(p + '照片連結只允許 http／https 網址');
      return s;
    });
    if (!validIso(r.createdAt) || !validIso(r.updatedAt)) throw new Error(p + '建立／更新時間格式錯誤');
    return {
      id: r.id, category: r.category, name: name, lat: r.lat, lng: r.lng,
      rating: rating, note: note, date: date, photos: cleanPhotos,
      createdAt: r.createdAt, updatedAt: r.updatedAt
    };
  }

  function validateDataset(d) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('檔案內容不是預期的物件格式');
    if (!Number.isInteger(d.schemaVersion)) throw new Error('缺少 schemaVersion');
    if (d.schemaVersion < 1 || d.schemaVersion > SCHEMA_VERSION) throw new Error('不支援的資料版本：' + d.schemaVersion);
    if (!Array.isArray(d.records)) throw new Error('缺少 records 陣列');
    if (d.records.length > 10000) throw new Error('紀錄數量過多');
    var seen = Object.create(null);
    return d.records.map(function (r, i) {
      var n = normalizeRecord(r, '第 ' + (i + 1) + ' 筆');
      if (seen[n.id]) throw new Error('第 ' + (i + 1) + ' 筆：id 重複');
      seen[n.id] = true;
      return n;
    });
  }

  // ===== 儲存（寫入前驗證，並保留 .bak）=====
  var meta = Object.assign({ lastExportAt: null, changesSinceExport: 0, persistAsked: false }, readJSON(KEYS.meta) || {});
  function saveMeta() { writeJSON(KEYS.meta, meta); }

  function loadRecords() {
    var raw = readJSON(KEYS.records);
    if (raw === null) return [];
    try { return validateDataset(raw); } catch (e) {
      console.warn('主資料格式異常：', e.message);
      try {
        var bak = validateDataset(readJSON(KEYS.bak));
        toast('本機資料異常，已改讀備份（.bak）。建議立即匯出。', 6000, 'err');
        return bak;
      } catch (e2) {
        toast('本機資料異常且無法讀取備份，原始資料仍保留在瀏覽器中。', 6000, 'err');
        return [];
      }
    }
  }

  function saveRecords(list) {
    var data = { schemaVersion: SCHEMA_VERSION, records: list };
    validateDataset(data); // 驗證失敗會丟出錯誤，不寫入
    var json = JSON.stringify(data);
    try {
      var prev = localStorage.getItem(KEYS.records);
      if (prev !== null) localStorage.setItem(KEYS.bak, prev);
      localStorage.setItem(KEYS.records, json);
    } catch (e) {
      throw new Error('儲存失敗：瀏覽器儲存空間不足或被停用');
    }
    records = list;
    requestPersist();
    return true;
  }

  function markChanged(n) {
    meta.changesSinceExport += n;
    saveMeta();
    updateBackupUI();
  }

  function requestPersist() {
    if (meta.persistAsked || !navigator.storage || !navigator.storage.persist) return;
    meta.persistAsked = true;
    saveMeta();
    navigator.storage.persisted().then(function (already) {
      return already || navigator.storage.persist();
    }).then(updateBackupUI).catch(function () { /* 忽略 */ });
  }

  var records = loadRecords();
  var places = [];

  // ===== 導航 =====
  var nav = Object.assign({ mode: null, navigate: false }, readJSON(KEYS.nav) || {});
  if (nav.mode && !NAV_MODES.some(function (m) { return m[0] === nav.mode; })) nav.mode = null;

  function currentMode() { return nav.mode || DEFAULT_MODE; }
  function modeLabel(m) {
    for (var i = 0; i < NAV_MODES.length; i++) if (NAV_MODES[i][0] === m) return NAV_MODES[i][1];
    return m;
  }
  // 只有使用者自己選擇時才記住
  function setMode(m) {
    nav.mode = m;
    writeJSON(KEYS.nav, nav);
    renderNavSettings();
  }
  function modeHint(m) {
    if (m === 'two-wheeler') return '機車路線僅部分地區支援；若 Google Maps 顯示的不是機車路線，請在 App 內改選機車或其他交通方式。';
    if (m === 'transit') return '大眾運輸路線視當地資料而定，部分地區可能無結果。';
    return '';
  }

  function buildNavUrl(lat, lng) {
    var dest = encodeURIComponent(Number(lat).toFixed(6) + ',' + Number(lng).toFixed(6));
    var url = 'https://www.google.com/maps/dir/?api=1&destination=' + dest +
      '&travelmode=' + encodeURIComponent(currentMode());
    if (nav.navigate) url += '&dir_action=navigate';
    return url;
  }

  // 彈出視窗中的導航區塊：大按鈕＋交通方式選單
  function navBlock(lat, lng) {
    var link = el('a', { className: 'btn btn-primary btn-nav', target: '_blank', rel: 'noopener noreferrer' });
    var hint = el('p', { className: 'muted small' });
    function refresh() {
      link.href = buildNavUrl(lat, lng);
      link.textContent = '導航（' + modeLabel(currentMode()) + '）';
      link.setAttribute('aria-label', '用 Google 地圖導航，交通方式：' + modeLabel(currentMode()));
      hint.textContent = modeHint(currentMode());
    }
    var sel = el('select', { 'aria-label': '導航交通方式', className: 'nav-select' });
    NAV_MODES.forEach(function (m) {
      var o = el('option', { value: m[0], text: m[1] });
      if (m[0] === currentMode()) o.selected = true;
      sel.appendChild(o);
    });
    sel.addEventListener('change', function () { setMode(sel.value); refresh(); });
    refresh();
    // v15：交通方式與提示在上，整列寬的「導航」放最底（網址與邏輯不變）
    return el('div', { className: 'nav-block' }, [
      el('label', { className: 'nav-row' }, [el('span', { className: 'nav-k', text: '交通方式' }), sel]),
      hint, link
    ]);
  }

  // ===== 地圖 =====
  var map = L.map('map', { zoomControl: false }).setView([23.7, 120.95], 7);
  L.control.zoom({ position: 'topright', zoomInTitle: '放大', zoomOutTitle: '縮小' }).addTo(map);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> 貢獻者'
  }).addTo(map);
  map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>');

  var cluster = L.markerClusterGroup({
    showCoverageOnHover: false,
    maxClusterRadius: 50,
    iconCreateFunction: function (c) {
      var n = c.getChildCount();
      return L.divIcon({ className: 'cluster', html: '<span>' + n + '</span>', iconSize: [44, 44] });
    }
  });
  map.addLayer(cluster);

  function pinIcon(cat, mine) {
    return L.divIcon({
      className: 'pin pin-' + cat + (mine ? ' pin-mine' : ''),
      html: '<span>' + CATEGORIES[cat].icon + '</span>', // 固定字元，非使用者輸入
      iconSize: [44, 44], iconAnchor: [22, 22], popupAnchor: [0, -18] // 外框 44px 為觸控範圍，看得到的圓仍 40px
    });
  }

  function stars(n) {
    var s = '';
    for (var i = 1; i <= 5; i++) s += i <= n ? '★' : '☆';
    return el('p', { className: 'stars', text: s, 'aria-label': '評分 ' + n + ' 分（滿分 5 分）' });
  }

  function buildPopup(item, mine) {
    var box = el('div', { className: 'popup' });
    box.appendChild(el('h3', { text: item.name }));
    box.appendChild(el('p', { className: 'tag' }, [el('span', { text: CATEGORIES[item.category].label }), el('span', { text: mine ? '我的紀錄' : '預置景點' })]));
    if (mine) {
      if (item.rating) box.appendChild(stars(item.rating));
      if (item.date) box.appendChild(el('p', { className: 'muted', text: item.date }));
      if (item.note) box.appendChild(el('p', { className: 'note', text: item.note }));
      if (item.photos.length) {
        var ul = el('ul', { className: 'photos' });
        item.photos.forEach(function (u, i) {
          var href = safeUrl(u);
          if (href) ul.appendChild(el('li', null, [el('a', { href: href, target: '_blank', rel: 'noopener noreferrer nofollow', text: '照片 ' + (i + 1) })]));
        });
        box.appendChild(ul);
      }
    } else if (item.description) {
      box.appendChild(el('p', { className: 'note', text: item.description }));
    }
    box.appendChild(navBlock(item.lat, item.lng));
    if (mine) {
      box.appendChild(el('div', { className: 'actions' }, [
        el('button', { type: 'button', className: 'btn', text: '編輯', 'aria-label': '編輯「' + item.name + '」', onclick: function () { map.closePopup(); openForm(item.id); } }),
        el('button', { type: 'button', className: 'btn btn-danger', text: '刪除', 'aria-label': '刪除「' + item.name + '」', onclick: function () { deleteRecord(item.id); } })
      ]));
    }
    return box;
  }

  // ===== 篩選 =====
  var filter = { cats: {}, preset: true, mine: true };
  Object.keys(CATEGORIES).forEach(function (k) { filter.cats[k] = true; });

  function refreshMarkers() {
    cluster.clearLayers();
    var list = [];
    var count = 0;
    function add(item, mine) {
      if (!filter.cats[item.category]) return;
      var m = L.marker([item.lat, item.lng], { icon: pinIcon(item.category, mine), title: item.name, alt: item.name, keyboard: true });
      m.bindPopup(function () { return buildPopup(item, mine); }, { maxWidth: 300, minWidth: 220 });
      list.push(m);
      count++;
    }
    if (filter.preset) places.forEach(function (p) { add(p, false); });
    if (filter.mine) records.forEach(function (r) { add(r, true); });
    cluster.addLayers(list);
    $('filter-count').textContent = '目前顯示 ' + count + ' 個地點（我的紀錄共 ' + records.length + ' 筆）';
  }

  function buildFilterUI() {
    var box = $('filter-cats');
    Object.keys(CATEGORIES).forEach(function (k) {
      var cb = el('input', { type: 'checkbox' });
      cb.checked = true;
      cb.addEventListener('change', function () { filter.cats[k] = cb.checked; refreshMarkers(); });
      box.appendChild(el('label', { className: 'chip chip-' + k }, [cb, el('span', { text: CATEGORIES[k].label })]));
    });
    $('filter-preset').addEventListener('change', function (e) { filter.preset = e.target.checked; refreshMarkers(); });
    $('filter-mine').addEventListener('change', function (e) { filter.mine = e.target.checked; refreshMarkers(); });
  }

  // ===== 底部面板 =====
  var TITLES = { filter: '分類篩選', form: '新增紀錄', routes: '行程路線', data: '資料與設定' };
  var currentPanel = null;

  function openPanel(name, title) {
    if (currentPanel === 'form' && name !== 'form') clearTempMarker();
    currentPanel = name;
    document.querySelectorAll('.panel').forEach(function (p) { p.hidden = p.getAttribute('data-panel') !== name; });
    $('sheet-title').textContent = title || TITLES[name];
    setSheetCollapsed(false);
    $('sheet').hidden = false;
    document.body.classList.add('sheet-open');
    markTab(name);
    if (name === 'data') updateBackupUI();
    if (name === 'routes') scrollDayChip();
    $('sheet-title').focus();
  }
  function closePanel() {
    if (currentPanel === 'form') clearTempMarker();
    currentPanel = null;
    setSheetCollapsed(false);
    $('sheet').hidden = true;
    document.body.classList.remove('sheet-open');
    markTab(null);
  }
  // 底部列：目前開啟的分頁加 aria-current（樣式用主色文字＋上緣 2px 線）
  function markTab(name) {
    document.querySelectorAll('.bb-btn').forEach(function (b) {
      var key = b.id === 'btn-add' ? 'form' : b.getAttribute('data-open');
      if (name && key === name) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
  }

  // 收合／展開：收合時只剩標題列，地圖可見可拖曳
  var sheetCollapsed = false;
  function setSheetCollapsed(on) {
    sheetCollapsed = !!on;
    var btn = $('sheet-toggle');
    $('sheet').classList.toggle('collapsed', sheetCollapsed);
    $('sheet-body').hidden = sheetCollapsed;
    document.body.classList.toggle('sheet-collapsed', sheetCollapsed);
    btn.setAttribute('aria-expanded', String(!sheetCollapsed));
    btn.setAttribute('aria-label', sheetCollapsed ? '展開面板' : '收合面板');
    btn.title = sheetCollapsed ? '展開面板' : '收合面板'; // 箭頭方向由 CSS 依 .collapsed 旋轉
    if (!sheetCollapsed && currentPanel === 'routes') scrollDayChip();
  }

  document.querySelectorAll('[data-open]').forEach(function (b) {
    b.addEventListener('click', function () {
      var name = b.getAttribute('data-open');
      if (currentPanel === name) {
        if (sheetCollapsed) setSheetCollapsed(false); else closePanel();
      } else openPanel(name);
    });
  });
  $('sheet-toggle').addEventListener('click', function (e) {
    e.preventDefault();
    e.stopPropagation();
    setSheetCollapsed(!sheetCollapsed);
  });
  $('sheet-close').addEventListener('click', function (e) {
    e.preventDefault();
    e.stopPropagation();
    closePanel();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (picking) stopPick(); else if (currentPanel) closePanel();
  });

  // ===== 新增／編輯表單 =====
  var editingId = null;
  var formLoc = null;
  var tempMarker = null;
  var picking = false;

  (function buildCategorySelect() {
    var sel = $('f-category');
    Object.keys(CATEGORIES).forEach(function (k) { sel.appendChild(el('option', { value: k, text: CATEGORIES[k].label })); });
  })();

  function setFormLoc(lat, lng, label) {
    formLoc = { lat: Number(Number(lat).toFixed(6)), lng: Number(Number(lng).toFixed(6)) };
    $('f-loc-text').textContent = (label ? label + '（' : '') + formLoc.lat.toFixed(6) + ', ' + formLoc.lng.toFixed(6) + (label ? '）' : '');
    if (!tempMarker) {
      tempMarker = L.marker([formLoc.lat, formLoc.lng], {
        icon: L.divIcon({ className: 'pin pin-temp', html: '<span>＋</span>', iconSize: [40, 40], iconAnchor: [20, 20] }),
        interactive: false
      }).addTo(map);
    } else {
      tempMarker.setLatLng([formLoc.lat, formLoc.lng]);
    }
  }
  function clearTempMarker() {
    if (tempMarker) { map.removeLayer(tempMarker); tempMarker = null; }
  }

  function openForm(id) {
    var r = id ? records.find(function (x) { return x.id === id; }) : null;
    editingId = r ? r.id : null;
    formLoc = null;
    clearTempMarker();
    $('f-category').value = r ? r.category : 'food';
    $('f-name').value = r ? r.name : '';
    $('f-date').value = r ? r.date : todayStr();
    $('f-note').value = r ? r.note : '';
    $('f-photos').value = r ? r.photos.join('\n') : '';
    var rv = r && r.rating ? String(r.rating) : '';
    document.querySelectorAll('#f-rating input').forEach(function (i) { i.checked = i.value === rv; });
    $('f-search').value = '';
    $('f-search-results').textContent = '';
    $('f-error').textContent = '';
    $('f-loc-text').textContent = '尚未選擇';
    $('f-delete').hidden = !r;
    if (r) { setFormLoc(r.lat, r.lng); map.setView([r.lat, r.lng], Math.max(map.getZoom(), 15)); }
    openPanel('form', r ? '編輯紀錄' : '新增紀錄');
  }

  $('btn-add').addEventListener('click', function () { openForm(null); });
  $('f-cancel').addEventListener('click', closePanel);
  $('f-delete').addEventListener('click', function () { if (editingId) deleteRecord(editingId); });

  // 地圖選點
  function startPick() {
    navNorthUp();
    picking = true;
    $('sheet').hidden = true;
    $('pick-hint').hidden = false;
    document.body.classList.add('picking');
    map.on('click', onPickClick);
  }
  function stopPick() {
    picking = false;
    map.off('click', onPickClick);
    $('pick-hint').hidden = true;
    document.body.classList.remove('picking');
    $('sheet').hidden = false;
  }
  function onPickClick(e) {
    setFormLoc(e.latlng.lat, e.latlng.lng, '地圖選點');
    stopPick();
    $('f-pick').focus();
  }
  $('f-pick').addEventListener('click', startPick);
  $('pick-cancel').addEventListener('click', stopPick);

  // Nominatim 搜尋：只在按下搜尋時查詢，含 debounce 與最少 1.1 秒間隔
  var searchTimer = null;
  var lastSearchAt = 0;
  var searching = false;
  function scheduleSearch() {
    var q = $('f-search').value.trim();
    if (q.length < 2) { toast('請輸入至少 2 個字'); return; }
    if (searching) return;
    clearTimeout(searchTimer);
    var wait = Math.max(300, 1100 - (Date.now() - lastSearchAt));
    $('f-search-results').textContent = '搜尋中…';
    searchTimer = setTimeout(function () { doSearch(q); }, wait);
  }
  function doSearch(q) {
    searching = true;
    lastSearchAt = Date.now();
    $('f-search-btn').disabled = true;
    var url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&accept-language=zh-TW&q=' + encodeURIComponent(q);
    fetch(url, { headers: { 'Accept': 'application/json' } })
      .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
      .then(function (list) {
        var ul = $('f-search-results');
        ul.textContent = '';
        if (!Array.isArray(list) || !list.length) { ul.textContent = '找不到結果，請換個關鍵字或改用地圖選點。'; return; }
        list.forEach(function (it) {
          var lat = parseFloat(it.lat), lng = parseFloat(it.lon);
          if (!validLat(lat) || !validLng(lng)) return;
          var name = String(it.display_name || '').slice(0, 200);
          ul.appendChild(el('li', null, [el('button', {
            type: 'button', className: 'btn result-btn', text: name, 'aria-label': '選擇：' + name,
            onclick: function () {
              setFormLoc(lat, lng, '搜尋結果');
              map.setView([lat, lng], 16);
              ul.textContent = '';
            }
          })]));
        });
      })
      .catch(function () { $('f-search-results').textContent = '搜尋失敗，請檢查網路後再試。'; })
      .then(function () { searching = false; $('f-search-btn').disabled = false; });
  }
  $('f-search-btn').addEventListener('click', scheduleSearch);
  $('f-search').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); scheduleSearch(); } });

  $('record-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var err = $('f-error');
    err.textContent = '';
    var name = $('f-name').value.trim();
    if (!name) { err.textContent = '請輸入名稱'; $('f-name').focus(); return; }
    if (!formLoc) { err.textContent = '請在地圖上點選或搜尋位置'; return; }
    var photos = $('f-photos').value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
    if (photos.length > 10) { err.textContent = '照片連結最多 10 個'; return; }
    for (var i = 0; i < photos.length; i++) {
      var s = safeUrl(photos[i]);
      if (!s) { err.textContent = '第 ' + (i + 1) + ' 個照片連結不是 http／https 網址'; return; }
      photos[i] = s;
    }
    var ratingInput = document.querySelector('#f-rating input:checked');
    var rating = ratingInput && ratingInput.value ? parseInt(ratingInput.value, 10) : null;
    var now = new Date().toISOString();
    var old = editingId ? records.find(function (x) { return x.id === editingId; }) : null;
    var rec = {
      id: old ? old.id : newId(),
      category: $('f-category').value,
      name: name, lat: formLoc.lat, lng: formLoc.lng,
      rating: rating, note: $('f-note').value, date: $('f-date').value || '',
      photos: photos,
      createdAt: old ? old.createdAt : now, updatedAt: now
    };
    var next = old ? records.map(function (x) { return x.id === old.id ? rec : x; }) : records.concat([rec]);
    try { saveRecords(next); } catch (ex) { err.textContent = ex.message; return; }
    markChanged(1);
    closePanel();
    refreshMarkers();
    map.setView([rec.lat, rec.lng], Math.max(map.getZoom(), 15));
    toast(old ? '已更新紀錄' : '已新增紀錄');
  });

  function deleteRecord(id) {
    var r = records.find(function (x) { return x.id === id; });
    if (!r) return;
    if (!confirm('確定要刪除「' + r.name + '」嗎？')) return;
    try { saveRecords(records.filter(function (x) { return x.id !== id; })); } catch (ex) { toast(ex.message); return; }
    markChanged(1);
    map.closePopup();
    if (currentPanel === 'form') closePanel();
    refreshMarkers();
    toast('已刪除（可在「資料」中還原上一版）');
  }

  // ===== 匯出／匯入 =====
  function exportJSON() {
    var data = { schemaVersion: SCHEMA_VERSION, app: 'travel-map', exportedAt: new Date().toISOString(), records: records };
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    var a = el('a', { href: URL.createObjectURL(blob), download: 'travel-map-backup-' + todayStr() + '.json' });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
    meta.lastExportAt = new Date().toISOString();
    meta.changesSinceExport = 0;
    saveMeta();
    updateBackupUI();
    toast('已匯出 ' + records.length + ' 筆紀錄');
  }
  $('d-export').addEventListener('click', exportJSON);
  $('banner-export').addEventListener('click', exportJSON);

  function readFileJSON(file) {
    if (file.size > MAX_IMPORT_BYTES) return Promise.reject(new Error('檔案太大（上限 5 MB）'));
    return file.text().then(function (txt) {
      try { return JSON.parse(txt); } catch (e) { throw new Error('不是有效的 JSON 檔'); }
    });
  }

  var pendingImport = null;
  $('d-file').addEventListener('change', function (e) {
    var file = e.target.files[0];
    e.target.value = '';
    $('d-error').textContent = '';
    $('d-import').hidden = true;
    pendingImport = null;
    if (!file) return;
    readFileJSON(file).then(function (data) {
      pendingImport = validateDataset(data);
      $('d-import-text').textContent = '檔案「' + file.name + '」共 ' + pendingImport.length + ' 筆紀錄，格式正確。' +
        '「合併」會保留現有資料（相同 id 以較新的為準）；「取代」會以檔案內容覆蓋目前 ' + records.length + ' 筆。';
      $('d-import').hidden = false;
    }).catch(function (err) { $('d-error').textContent = '匯入失敗：' + err.message; });
  });

  $('d-merge').addEventListener('click', function () {
    if (!pendingImport) return;
    var byId = Object.create(null);
    records.forEach(function (r) { byId[r.id] = r; });
    var added = 0, updated = 0, skipped = 0;
    pendingImport.forEach(function (r) {
      var ex = byId[r.id];
      if (!ex) { byId[r.id] = r; added++; }
      else if (Date.parse(r.updatedAt) > Date.parse(ex.updatedAt)) { byId[r.id] = r; updated++; }
      else skipped++;
    });
    var merged = records.map(function (r) { return byId[r.id]; });
    pendingImport.forEach(function (r) { if (!records.some(function (x) { return x.id === r.id; })) merged.push(byId[r.id]); });
    try { saveRecords(merged); } catch (ex2) { $('d-error').textContent = ex2.message; return; }
    if (added + updated) markChanged(added + updated);
    finishImport('合併完成：新增 ' + added + ' 筆、更新 ' + updated + ' 筆、略過 ' + skipped + ' 筆（重複或較舊）');
  });

  $('d-replace').addEventListener('click', function () {
    if (!pendingImport) return;
    if (!confirm('確定以匯入檔案取代目前的 ' + records.length + ' 筆紀錄？（會保留一份上一版可還原）')) return;
    try { saveRecords(pendingImport); } catch (ex) { $('d-error').textContent = ex.message; return; }
    meta.changesSinceExport = 0; // 目前資料與匯入檔相同，已有外部備份
    saveMeta();
    finishImport('已取代為 ' + pendingImport.length + ' 筆紀錄');
  });

  $('d-import-cancel').addEventListener('click', function () { pendingImport = null; $('d-import').hidden = true; });

  function finishImport(msg) {
    pendingImport = null;
    $('d-import').hidden = true;
    refreshMarkers();
    updateBackupUI();
    toast(msg, 5000);
  }

  $('d-restore').addEventListener('click', function () {
    var bak;
    try { bak = validateDataset(readJSON(KEYS.bak)); } catch (e) { toast('沒有可還原的上一版'); return; }
    if (!confirm('還原到上一次寫入前的資料（共 ' + bak.length + ' 筆）？目前資料會成為新的上一版，可再還原回來。')) return;
    try { saveRecords(bak); } catch (ex) { toast(ex.message); return; }
    markChanged(1);
    refreshMarkers();
    toast('已還原上一版（' + bak.length + ' 筆）');
  });

  // ===== 備份提醒 =====
  var bannerDismissed = false;
  function updateBackupUI() {
    $('d-count').textContent = records.length + ' 筆';
    $('d-last-export').textContent = fmtDateTime(meta.lastExportAt);
    $('d-changes').textContent = meta.changesSinceExport + ' 筆';
    var pe = $('d-persist');
    if (navigator.storage && navigator.storage.persisted) {
      navigator.storage.persisted().then(function (p) {
        pe.textContent = p ? '已啟用（瀏覽器不會自動清除）' : '未啟用（空間不足時瀏覽器可能清除資料）';
      }).catch(function () { pe.textContent = '無法確認'; });
    } else {
      pe.textContent = '此瀏覽器不支援';
    }

    var stale = !meta.lastExportAt || (Date.now() - Date.parse(meta.lastExportAt)) > REMIND_DAYS * 86400000;
    var show = !bannerDismissed && meta.changesSinceExport > 0 && (stale || meta.changesSinceExport >= 10);
    if (show) {
      $('banner-text').textContent = '有 ' + meta.changesSinceExport + ' 筆變更尚未匯出備份（上次匯出：' +
        (meta.lastExportAt ? new Date(meta.lastExportAt).toLocaleDateString('zh-TW') : '從未') + '）';
    }
    $('banner').hidden = !show;
  }
  $('banner-close').addEventListener('click', function () { bannerDismissed = true; $('banner').hidden = true; });

  // ===== 導航設定 =====
  function renderNavSettings() {
    var box = $('d-modes');
    box.textContent = '';
    NAV_MODES.forEach(function (m) {
      var r = el('input', { type: 'radio', name: 'navmode', value: m[0] });
      r.checked = m[0] === currentMode();
      r.addEventListener('change', function () { if (r.checked) setMode(m[0]); });
      box.appendChild(el('label', { className: 'chip' }, [r, el('span', { text: m[1] })]));
    });
    $('d-navigate').checked = !!nav.navigate;
    $('d-mode-hint').textContent = (nav.mode ? '' : '目前使用預設：機車。') + modeHint(currentMode());
  }
  $('d-navigate').addEventListener('change', function (e) {
    nav.navigate = e.target.checked;
    writeJSON(KEYS.nav, nav);
  });

  // ===== 導航模式（移植自 sw-map v41–v58）=====
  // 定位按鈕：持續定位＋跟隨；GPS 藍點＋精度圈＋方向扇形；朝前／北朝上；
  // 使用者拖曳／縮放／雙指觸控即暫停跟隨，按「重新置中」才恢復（不自動回正）。
  var GEO_ERRORS = {
    1: '已拒絕定位權限。請到瀏覽器或系統設定允許此網站使用位置。',
    2: '目前無法取得位置，請確認定位服務已開啟、訊號良好。',
    3: '定位逾時，請移到空曠處後再試一次。'
  };
  var meP = map.createPane('meP'); meP.style.zIndex = 690; meP.style.pointerEvents = 'none';
  var meAccP = map.createPane('meAccP'); meAccP.style.zIndex = 640; meAccP.style.pointerEvents = 'none';
  var R2D = 180 / Math.PI, D2R = Math.PI / 180;
  function wrapDeg(a) { return ((a % 360) + 360) % 360; }
  function difDeg(a, b) { return ((b - a) % 360 + 540) % 360 - 180; }
  function isTurned(deg) { var r = wrapDeg(deg); return r > 0.5 && r < 359.5; }
  function distM(a, b) {
    var k = 111320, x = (b[1] - a[1]) * k * Math.cos(a[0] * D2R), y = (b[0] - a[0]) * k;
    return Math.hypot(x, y);
  }
  function bearingDeg(a, b) {
    var p1 = a[0] * D2R, p2 = b[0] * D2R, dl = (b[1] - a[1]) * D2R;
    return wrapDeg(Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) * R2D);
  }

  // heading-up 狀態
  // v19：course＝前後定位點算出的實際行進方位；hdTrust＝GPS heading 最近一次是否與 course 相符；
  // gpsDir＝本次導航已有移動得來的方向（之後羅盤不再覆蓋）；coneDeg＝扇形角度（不取模，走最短方向）
  var HU = { mode: 'head', rot: 0, bearing: null, anchor: null, follow: false, tracking: false, src: '',
    lastMoveT: 0, cmp: null, cmpT: 0, cmpOn: false, last: null, wide: false, auto: false,
    course: null, courseT: 0, hdTrust: true, gpsDir: false, coneDeg: null };
  var TRK = { on: false, id: null };
  function rotOn() { return HU.tracking && HU.follow && HU.mode === 'head' && HU.bearing !== null; }

  // 旋轉時多載入四角的圖磚與向量範圍，避免轉角露白
  var GP = L.GridLayer.prototype, origTiledBounds = GP._getTiledPixelBounds;
  GP._getTiledPixelBounds = function (c) {
    var b = origTiledBounds.call(this, c);
    if (!HU.wide) return b;
    var m = b.getCenter(), h = b.getSize().divideBy(2), r = Math.hypot(h.x, h.y);
    return L.bounds([m.x - r, m.y - r], [m.x + r, m.y + r]);
  };
  function setWide(on) {
    if (HU.wide === on) return;
    HU.wide = on;
    var pad = on ? 0.8 : 0.1;
    if (map._renderer) map._renderer.options.padding = pad;
    Object.keys(map._paneRenderers || {}).forEach(function (k) { map._paneRenderers[k].options.padding = pad; });
    if (alt3) alt3.renderers.forEach(function (r) { r.options.padding = pad; });
    [cluster, poi && poi.layer].forEach(function (g) {
      if (!g || !g.options || !('removeOutsideVisibleBounds' in g.options)) return;
      if (on) { g._rovb = g.options.removeOutsideVisibleBounds; g.options.removeOutsideVisibleBounds = false; }
      else if (g._rovb !== undefined) g.options.removeOutsideVisibleBounds = g._rovb;
    });
    map.fire('moveend');
  }
  function applyRot(deg, instant) {
    var pane = map.getPanes().mapPane, c = map.getContainer(), s = map.getSize();
    // 有動畫時沿用累計角度，跨 0/360 走最短方向；瞬間切換時順便歸一，避免角度無限累加
    HU.rot = instant ? wrapDeg(deg) : HU.rot + difDeg(HU.rot, deg);
    pane.style.transformOrigin = (s.x / 2) + 'px ' + (s.y / 2) + 'px';
    pane.style.transition = instant ? 'none' : 'rotate .6s ease-out';
    pane.style.rotate = (-HU.rot) + 'deg';
    c.style.setProperty('--hu', HU.rot + 'deg');
    c.classList.toggle('hu-rot', isTurned(HU.rot));
    if (isTurned(HU.rot) && !HU.upInit) { // 補上在反轉修正之前就定位好的標記
      HU.upInit = true;
      map.eachLayer(function (l) { if (l instanceof L.Marker && l._icon) l.update(); });
    }
    setWide(isTurned(HU.rot) || rotOn());
    navUI();
  }
  map.on('resize', function () {
    var s = map.getSize();
    map.getPanes().mapPane.style.transformOrigin = (s.x / 2) + 'px ' + (s.y / 2) + 'px';
  });
  // v19：標記與彈出視窗保持正立。Leaflet 以 transform: translate3d() 定位；
  // CSS 的 rotate 屬性會套在 transform 外層（連位置一起繞原點轉走，標記會偏離實際座標），
  // 所以改成把 rotate(var(--hu)) 接在 transform 後面、並以錨點為旋轉中心。--hu 由 applyRot 設定。
  // 自己的位置點（meP）不反轉：它跟著地圖轉，扇形才會固定朝上。
  var HU_UP = ' rotate(var(--hu, 0deg))';
  function huUpright(e, ox, oy) {
    if (!e || !L.Browser.any3d) return;
    if (e.style.transform.indexOf(HU_UP) < 0) e.style.transform += HU_UP;
    e.style.transformOrigin = ox + ' ' + oy;
  }
  var mkSetPos = L.Marker.prototype._setPos;
  L.Marker.prototype._setPos = function (pos) {
    mkSetPos.call(this, pos);
    var ic = this._icon;
    if (!ic || this.options.pane === 'meP') return;
    huUpright(ic, -(parseFloat(ic.style.marginLeft) || 0) + 'px', -(parseFloat(ic.style.marginTop) || 0) + 'px');
  };
  function popUpright(pp) {
    var ct = pp._container;
    if (!ct || !pp._zoomAnimated) return;
    var o = L.point(pp.options.offset), mb = parseFloat(window.getComputedStyle(ct).marginBottom) || 0;
    huUpright(ct, 'calc(50% - ' + o.x + 'px)', 'calc(100% + ' + (mb - o.y) + 'px)'); // 繞箭頭尖端轉
  }
  ['_updatePosition', '_animateZoom'].forEach(function (k) {
    var f = L.Popup.prototype[k];
    L.Popup.prototype[k] = function () { f.apply(this, arguments); popUpright(this); };
  });
  var ttSetPos = L.Tooltip.prototype._setPosition;
  L.Tooltip.prototype._setPosition = function (pos) {
    ttSetPos.call(this, pos);
    huUpright(this._container, '50%', '50%');
  };
  // 旋轉中開彈出視窗不自動平移（Leaflet 以未旋轉的座標計算，會往錯的方向移）
  var popAdjust = L.Popup.prototype._adjustPan;
  L.Popup.prototype._adjustPan = function () {
    if (isTurned(HU.rot)) return;
    popAdjust.apply(this, arguments);
  };
  // 旋轉中拖曳：把手指位移換算回地圖座標，地圖才會跟著手指走
  if (map.dragging && map.dragging._draggable) {
    map.dragging._draggable.on('predrag', function () {
      var dr = map.dragging._draggable;
      if (!isTurned(HU.rot) || !dr._startPos || !dr._newPos) return;
      var r = HU.rot * D2R, cs = Math.cos(r), sn = Math.sin(r);
      var dx = dr._newPos.x - dr._startPos.x, dy = dr._newPos.y - dr._startPos.y;
      dr._newPos = dr._startPos.add(L.point(dx * cs - dy * sn, dx * sn + dy * cs));
    });
  }

  function syncRot(instant) { applyRot(rotOn() ? HU.bearing : 0, instant); }
  function setBearing(b, src) {
    b = wrapDeg(b);
    if (HU.bearing !== null && Math.abs(difDeg(HU.bearing, b)) < 6) return;
    HU.bearing = b; HU.src = src;
    cone();
    if (rotOn()) applyRot(b);
  }

  // GPS 位置點（藍點＋脈衝＋方向扇形）與精度圈
  var ME = { mk: null, acc: null };
  function cone() {
    if (!ME.mk) return;
    var e = ME.mk.getElement();
    if (!e) return;
    var c = e.querySelector('.cone');
    // 朝前旋轉中一律顯示（地圖已轉到行進方向，扇形固定朝上）
    var show = HU.bearing !== null && (rotOn() || Date.now() - HU.lastMoveT < 60000 || HU.cmpOn);
    c.style.display = show ? '' : 'none';
    if (!show) return;
    HU.coneDeg = HU.coneDeg === null ? HU.bearing : HU.coneDeg + difDeg(HU.coneDeg, HU.bearing);
    c.style.transform = 'rotate(' + HU.coneDeg + 'deg)';
  }
  function meDotSet(ll, acc) {
    if (!ME.mk) {
      ME.mk = L.marker(ll, { pane: 'meP', interactive: false, keyboard: false, icon: L.divIcon({
        className: 'me41-wrap', iconSize: [56, 56], iconAnchor: [28, 28],
        html: '<div class="me41"><i class="pl"></i><b class="cone" style="display:none"></b><i class="dt"></i></div>'
      }) }).addTo(map);
      ME.acc = L.circle(ll, { pane: 'meAccP', radius: acc || 0, color: LOC_COLOR, weight: 1.5, opacity: 0.7,
        fillColor: LOC_COLOR, fillOpacity: 0.12, interactive: false }).addTo(map);
    } else {
      ME.mk.setLatLng(ll);
      ME.acc.setLatLng(ll).setRadius(acc || 0);
    }
    cone();
  }
  function meDotClear() {
    if (ME.mk) { map.removeLayer(ME.mk); map.removeLayer(ME.acc); ME.mk = ME.acc = null; }
    HU.coneDeg = null;
  }

  // 餵 GPS（v19）：以「實際移動軌跡」為準
  // - 位移超過門檻就用前後定位點算 course（主要依據）
  // - GPS heading 只在與 course 相差 ≤ 35° 時採用（轉向較即時）；不一致以 course 為準
  //   （有些裝置 heading 固定回報 0 或是手機朝向，不可盡信）
  // - 尚無 course 時，速度夠且 heading 有效、且最近沒被判定不可信，才暫時用 heading
  // - 低速／靜止：不更新，保持最後的行進方向
  var HD_TOL = 35, COURSE_TTL = 20000;
  function feed(p) {
    var ll = [p.coords.latitude, p.coords.longitude], acc = p.coords.accuracy || 0;
    var sp = p.coords.speed, hd = p.coords.heading, t = Date.now();
    HU.tracking = true; HU.last = ll;
    if (!HU.anchor) HU.anchor = ll;
    var d = distM(HU.anchor, ll), th = Math.max(12, Math.min(acc, 40) * 0.6);
    var fast = typeof sp === 'number' && isFinite(sp) && sp >= 1.5;
    var hdOk = fast && typeof hd === 'number' && isFinite(hd);
    if (d >= th) {
      HU.course = bearingDeg(HU.anchor, ll); HU.courseT = t; HU.anchor = ll;
      if (hdOk) HU.hdTrust = Math.abs(difDeg(HU.course, hd)) <= HD_TOL;
    }
    if (d >= th || fast) {
      var fresh = HU.course !== null && t - HU.courseT < COURSE_TTL;
      var b = null, src = '';
      if (fresh) {
        if (hdOk && Math.abs(difDeg(HU.course, hd)) <= HD_TOL) { b = hd; src = 'gps-heading'; }
        else { b = HU.course; src = 'gps-course'; }
      } else if (hdOk && HU.hdTrust) {
        b = hd; src = 'gps-heading-tmp';
      }
      if (b !== null) {
        HU.lastMoveT = t; HU.gpsDir = true;
        setBearing(b, src);
      }
    }
    cone();
    navUI();
  }

  // 跟隨：縮放至少 17；朝前模式時位置點偏下，前方留較多畫面
  function followTo(ll) {
    HU.follow = true;
    HU.auto = true; // 程式自己移動地圖，不算使用者操作
    markFollow();
    try {
      var z = Math.max(map.getZoom(), 17);
      if (rotOn()) {
        var p = map.project(ll, z), off = map.getSize().y * 0.22, b = HU.bearing * D2R;
        map.setView(map.unproject(p.add([off * Math.sin(b), -off * Math.cos(b)]), z), z, { animate: true });
        if (Math.abs(difDeg(HU.rot, HU.bearing)) > 0.5) applyRot(HU.bearing);
      } else {
        map.setView(ll, z, { animate: true });
        if (isTurned(HU.rot)) applyRot(0);
      }
    } finally {
      var done = false;
      var clear = function () {
        if (done) return;
        done = true; HU.auto = false;
        map.off('moveend', clear); map.off('zoomend', clear);
      };
      map.once('moveend', clear);
      map.once('zoomend', clear);
      setTimeout(clear, 900);
    }
  }

  function setLocBtn(state) { // 'off' | 'on' | 'paused'
    var b = $('btn-locate');
    b.classList.toggle('on', state === 'on');
    b.classList.toggle('paused', state === 'paused');
    var label = state === 'on' ? '跟隨中（再按一下關閉導航模式）'
      : state === 'paused' ? '重新置中（回到我的位置並恢復跟隨）'
        : '導航模式（持續定位並跟隨）';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.setAttribute('aria-pressed', String(state !== 'off'));
    $('brecenter').classList.toggle('show', state === 'paused');
  }
  function markFollow() { if (TRK.on) setLocBtn('on'); }

  // 暫停跟隨：只停自動置中／轉向，地圖停在使用者移到的位置與角度
  function navPause() {
    if (!HU.follow) return;
    HU.follow = false;
    navUI();
    setLocBtn('paused');
  }
  function navResume() {
    HU.follow = true;
    setLocBtn('on');
    if (HU.last) followTo(HU.last);
    syncRot();
  }
  function navStop() {
    if (TRK.id !== null) navigator.geolocation.clearWatch(TRK.id);
    TRK.id = null; TRK.on = false;
    HU.tracking = false; HU.follow = false; HU.anchor = null; HU.bearing = null; HU.last = null;
    HU.course = null; HU.courseT = 0; HU.hdTrust = true; HU.gpsDir = false; HU.lastMoveT = 0; HU.src = '';
    applyRot(0, true);
    meDotClear();
    setLocBtn('off');
    navUI();
    updateProgress();
  }
  // 地圖選點時須北朝上，否則點到的座標會偏
  function navNorthUp() {
    if (!isTurned(HU.rot)) return;
    navPause();
    applyRot(0, true);
  }

  function userBreak() {
    if (HU.auto) return;
    if (HU.tracking && HU.follow) navPause();
  }
  map.on('dragstart', userBreak);
  map.on('zoomstart', userBreak);
  // Leaflet 沒有旋轉手勢；雙指觸控通常會進 zoomstart，這裡再保險聽 touch
  map.getContainer().addEventListener('touchstart', function (e) {
    if (e.touches && e.touches.length >= 2) userBreak();
  }, { passive: true, capture: true });

  // 裝置方位（羅盤）：只當備援——本次導航還沒有任何移動得來的方向、且已靜止 5 秒以上才用；
  // 低通（0.2）＋每 300ms 最多一次＋變化 ≥ 12° 才更新，避免地圖抖動。
  // 一旦有 GPS 行進方向（HU.gpsDir），靜止時保持最後行進方向，不讓羅盤蓋掉。iOS 需在使用者點按時要求權限
  function onOri(e) {
    var h = null;
    if (e.webkitCompassHeading !== undefined && e.webkitCompassHeading !== null) h = e.webkitCompassHeading;
    else if (e.absolute && e.alpha !== null) h = 360 - e.alpha;
    if (h === null || isNaN(h)) return;
    var so = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
    h = wrapDeg(h + so);
    HU.cmpOn = true;
    HU.cmp = HU.cmp === null ? h : wrapDeg(HU.cmp + difDeg(HU.cmp, h) * 0.2);
    var now = Date.now();
    if (now - HU.cmpT < 300) return;
    HU.cmpT = now;
    if (!HU.gpsDir && now - HU.lastMoveT > 5000 && HU.tracking && (HU.bearing === null || Math.abs(difDeg(HU.bearing, HU.cmp)) >= 12)) {
      HU.bearing = null;
      setBearing(HU.cmp, 'compass');
    }
  }
  var oriOn = false;
  function listenOri() {
    if (oriOn) return;
    oriOn = true;
    if ('ondeviceorientationabsolute' in window) window.addEventListener('deviceorientationabsolute', onOri);
    else window.addEventListener('deviceorientation', onOri);
  }
  function askOri() {
    try {
      if (window.DeviceOrientationEvent && typeof DeviceOrientationEvent.requestPermission === 'function') {
        DeviceOrientationEvent.requestPermission().then(function (s) { if (s === 'granted') listenOri(); }).catch(function () { /* 拒絕就只用 GPS */ });
      } else if (window.DeviceOrientationEvent) {
        listenOri();
      }
    } catch (e) { /* 忽略 */ }
  }

  function onPos(p) {
    if (!TRK.on) return;
    var ll = [p.coords.latitude, p.coords.longitude];
    meDotSet(ll, p.coords.accuracy);
    feed(p);
    if (HU.follow) followTo(ll);
    updateProgress();
  }
  function onPosErr(err) {
    if (err.code === 1) { navStop(); toast(GEO_ERRORS[1], 6000, 'err'); return; }
    toast(GEO_ERRORS[err.code] || '定位失敗，請稍後再試。', 6000, 'err');
  }

  // 定位按鈕：關閉 → 開啟（持續定位＋跟隨）；跟隨中 → 關閉；暫停中 → 恢復跟隨
  $('btn-locate').addEventListener('click', function () {
    if (!('geolocation' in navigator)) { toast('此瀏覽器不支援定位功能'); return; }
    if (!window.isSecureContext) { toast('定位需要 HTTPS 安全連線'); return; }
    askOri();
    if (TRK.on && !HU.follow) { navResume(); return; }
    if (TRK.on) { navStop(); return; }
    TRK.on = true;
    HU.follow = true;
    HU.mode = 'head'; // v19：每次開導航都從「行進方向朝上」開始，不延續上次的北朝上
    setLocBtn('on');
    toast('定位中…');
    TRK.id = navigator.geolocation.watchPosition(onPos, onPosErr, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
    navUI();
  });

  $('brecenter').addEventListener('click', function (e) {
    e.preventDefault();
    if (TRK.on && !HU.follow) navResume();
  });

  // 朝前／北朝上 切換
  function navUI() {
    var b = $('bnorth');
    b.classList.toggle('show', HU.tracking);
    b.classList.toggle('head', HU.mode === 'head');
    b.classList.toggle('north', HU.mode === 'north');
    b.querySelector('.ndl').style.transform = 'rotate(' + (-HU.rot) + 'deg)';
    b.querySelector('small').textContent = HU.mode === 'head' ? '朝前' : '北';
    var t = HU.mode === 'head' ? '目前：行進方向朝上（按一下改北朝上）' : '目前：北朝上（按一下改行進方向朝上）';
    b.title = t;
    b.setAttribute('aria-label', t);
  }
  $('bnorth').addEventListener('click', function () {
    askOri();
    HU.mode = HU.mode === 'head' ? 'north' : 'head';
    // v19：只在這次導航有效（不再存 localStorage，下次開導航回到朝前）
    toast(HU.mode === 'head' ? '行進方向朝上' : '北朝上（本次導航）· 再按一下切回朝前', 2500);
    if (HU.mode === 'head' && HU.tracking && !HU.follow && TRK.on) navResume();
    syncRot();
    navUI();
  });
  setLocBtn('off');
  navUI();

  // ===== 行程路線 =====
  // 淡灰的其他天與白色外框放在自建 pane（低於 overlayPane 的彩色路線）
  var faintPane = map.createPane('routeFaint'); faintPane.style.zIndex = 380; faintPane.style.pointerEvents = 'none';
  var casingPane = map.createPane('routeCasing'); casingPane.style.zIndex = 390; casingPane.style.pointerEvents = 'none';
  var routeLayer = L.layerGroup().addTo(map);
  var wpLayer = L.layerGroup(); // 途經點（依縮放顯示）
  // v16：已訂住宿圖層（獨立標記，可在篩選面板開關；預設開）
  var LODGE_KEY = 'travelmap.lodgeLayer';
  var lodge = { on: true, layer: L.layerGroup().addTo(map), markers: {} };
  try { var lodgeSaved = localStorage.getItem(LODGE_KEY); if (lodgeSaved !== null) lodge.on = lodgeSaved === '1'; } catch (e) { /* 忽略 */ }
  var currentRoute = null;
  var currentDay = 'all';
  var todayIdx = null; // 今天在路線中的第幾天（不在期間內為 null）

  function normPoint(p, where, optional) {
    if (p === null || p === undefined) {
      if (optional) return null;
      throw new Error(where + '缺少');
    }
    if (typeof p !== 'object') throw new Error(where + '格式錯誤');
    var name = typeof p.name === 'string' ? p.name.trim().slice(0, 100) : '';
    if (!validLat(p.lat) || !validLng(p.lng)) throw new Error(where + '座標不正確');
    var note = p.note === undefined || p.note === null ? '' : p.note;
    if (typeof note !== 'string') throw new Error(where + '的備註 note 必須是文字');
    if (note.length > MAX_POINT_NOTE) throw new Error(where + '的備註 note 超過 ' + MAX_POINT_NOTE + ' 字（目前 ' + note.length + ' 字）');
    var out = { name: name, lat: p.lat, lng: p.lng, note: note };
    // v16：已訂住宿的選填欄位；型別不對或太長就略過（不報錯），舊資料沒有這些欄位照舊
    function optStr(v, max) { return typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : ''; }
    var address = optStr(p.address, 200), checkIn = optStr(p.checkIn, 40), checkOut = optStr(p.checkOut, 40);
    if (address) out.address = address;
    if (checkIn) out.checkIn = checkIn;
    if (checkOut) out.checkOut = checkOut;
    if (validDate(p.checkInDate)) out.checkInDate = p.checkInDate;
    if (validDate(p.checkOutDate)) out.checkOutDate = p.checkOutDate;
    if (isFiniteNum(p.priceTWD) && p.priceTWD >= 0) out.priceTWD = p.priceTWD;
    return out;
  }
  // 已訂住宿：有地址／入住日期／價格任一欄，且名稱不是「待訂・未確認」的區域位置
  function isBooked(l) {
    return !!l && !!(l.address || l.checkInDate || l.priceTWD !== undefined) && !/待訂|未確認/.test(l.name || '');
  }

  // 選填 path：沿道路的 [緯度, 經度] 陣列（預先算好，前端不呼叫路由 API）
  function normPath(path, w) {
    if (path === undefined || path === null) return null;
    if (!Array.isArray(path)) throw new Error(w + ' path 必須是 [緯度, 經度] 的陣列');
    if (path.length > MAX_PATH_POINTS) throw new Error(w + ' path 超過 ' + MAX_PATH_POINTS + ' 點（目前 ' + path.length + ' 點）');
    var out = path.map(function (pt, k) {
      if (!Array.isArray(pt) || pt.length < 2 || !validLat(pt[0]) || !validLng(pt[1])) {
        throw new Error(w + ' path 第 ' + (k + 1) + ' 點座標不正確（需為 [緯度, 經度] 數字）');
      }
      return [pt[0], pt[1]];
    });
    return out.length >= 2 ? out : null; // 少於 2 點畫不成線，退回直線
  }

  // 選填非負數字（distanceKm、rideMinutes）
  function optNonNeg(v, where) {
    if (v === undefined || v === null) return null;
    if (!isFiniteNum(v) || v < 0) throw new Error(where + ' 必須是 0 以上的數字');
    return v;
  }

  function fmtKm(km) { return '約 ' + (km >= 10 ? Math.round(km) : Math.round(km * 10) / 10) + ' km'; }
  function fmtMinutes(min) {
    var m = Math.round(min), h = Math.floor(m / 60);
    return (h ? h + ' 小時 ' : '') + (m % 60) + ' 分';
  }

  function validateRoute(d) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('路線檔不是物件');
    if (d.schemaVersion !== undefined && d.schemaVersion !== 1) throw new Error('不支援的路線版本');
    var name = typeof d.name === 'string' ? d.name.trim().slice(0, 100) : '';
    if (!name) throw new Error('缺少路線名稱 name');
    var routeNote = d.note === undefined || d.note === null ? '' : d.note;
    if (typeof routeNote !== 'string') throw new Error('路線備註 note 必須是文字');
    if (routeNote.length > MAX_ROUTE_NOTE) throw new Error('路線備註 note 超過 ' + MAX_ROUTE_NOTE + ' 字（目前 ' + routeNote.length + ' 字）');
    var range = d.dateRange || {};
    if ((range.start && !validDate(range.start)) || (range.end && !validDate(range.end))) throw new Error('dateRange 日期格式需為 YYYY-MM-DD');
    if (!Array.isArray(d.days) || !d.days.length || d.days.length > 60) throw new Error('days 需為 1–60 天的陣列');
    var days = d.days.map(function (day, i) {
      var w = '第 ' + (i + 1) + ' 天';
      if (!day || typeof day !== 'object') throw new Error(w + '格式錯誤');
      if (day.date !== undefined && day.date !== '' && !validDate(day.date)) throw new Error(w + '日期格式錯誤');
      var wps = day.waypoints === undefined ? [] : day.waypoints;
      if (!Array.isArray(wps) || wps.length > 100) throw new Error(w + 'waypoints 需為陣列（最多 100 個）');
      var note = day.note === undefined || day.note === null ? '' : day.note;
      if (typeof note !== 'string') throw new Error(w + '備註 note 必須是文字');
      if (note.length > MAX_DAY_NOTE) throw new Error(w + '備註 note 超過 ' + MAX_DAY_NOTE + ' 字（目前 ' + note.length + ' 字）');
      return {
        date: day.date || '',
        start: normPoint(day.start, w + '起點'),
        end: normPoint(day.end, w + '終點'),
        lodging: normPoint(day.lodging, w + '住宿點', true),
        waypoints: wps.map(function (p, j) { return normPoint(p, w + '途經點 ' + (j + 1)); }),
        note: note,
        path: normPath(day.path, w),
        distanceKm: optNonNeg(day.distanceKm, w + ' distanceKm'),
        rideMinutes: optNonNeg(day.rideMinutes, w + ' rideMinutes')
      };
    });
    // 頂層 default 只在 routes/index.json 有作用，路線檔內的值忽略
    return { name: name, demo: d.demo === true, note: routeNote, dateRange: { start: range.start || '', end: range.end || '' }, days: days };
  }

  function dayClass(i) { return 'd' + ((i % DAY_COLORS.length) + 1); }

  function nodeIcon(label, dayIdx, shifted) {
    // label 為固定字或數字（非使用者輸入）；顏色由 CSS 類別 .d1–.d8 對應 --day-N 變數
    // shifted：與終點同座標的住宿標記，縮小並往右上偏移，避免完全遮住
    if (shifted) {
      return L.divIcon({
        className: 'rnode rnode-shift ' + dayClass(dayIdx),
        html: '<span>' + label + '</span>',
        iconSize: [28, 28], iconAnchor: [-6, 34], popupAnchor: [20, -32]
      });
    }
    return L.divIcon({
      className: 'rnode ' + dayClass(dayIdx),
      html: '<span>' + label + '</span>',
      iconSize: [44, 44], iconAnchor: [22, 22], popupAnchor: [0, -16] // 觸控範圍 44px，看得到的圓 36px
    });
  }

  function samePlace(a, b) {
    return Math.abs(a.lat - b.lat) < 1e-5 && Math.abs(a.lng - b.lng) < 1e-5;
  }

  function routePopup(dayIdx, day, kind, p) {
    var box = el('div', { className: 'popup' });
    box.appendChild(el('p', { className: 'tag' }, [
      el('span', { text: '第 ' + (dayIdx + 1) + ' 天' }),
      day.date ? el('span', { text: fmtMonthDay(day.date) }) : null,
      el('span', { text: kind })
    ]));
    box.appendChild(el('h3', { text: p.name || kind }));
    if (p.note) box.appendChild(textWithRoads('p', 'note', p.note));
    box.appendChild(navBlock(p.lat, p.lng));
    return box;
  }

  function addNode(layer, dayIdx, day, kind, label, p, shifted) {
    var m = L.marker([p.lat, p.lng], { icon: nodeIcon(label, dayIdx, shifted), title: (p.name || kind), alt: kind + '：' + (p.name || ''), keyboard: true, zIndexOffset: shifted ? 600 : 500 });
    m.bindPopup(function () { return routePopup(dayIdx, day, kind, p); }, { maxWidth: 300, minWidth: 220 });
    layer.addLayer(m);
  }

  // ===== v16：已訂住宿標記 =====
  function lodgeKey(p) { return p.lat.toFixed(5) + ',' + p.lng.toFixed(5); }
  // 全程的已訂住宿（同座標合併成一筆）：{ key, p, nights: [日期], departs: [日期] }
  function bookedLodgings(route) {
    var map0 = {}, out = [];
    (route ? route.days : []).forEach(function (d, i) {
      if (!isBooked(d.lodging)) return;
      var k = lodgeKey(d.lodging);
      if (!map0[k]) { map0[k] = { key: k, p: d.lodging, nights: [], departs: [] }; out.push(map0[k]); }
      map0[k].nights.push(d.date || '第 ' + (i + 1) + ' 天');
      var nx = route.days[i + 1];
      if (nx && samePlace(nx.start, d.lodging)) map0[k].departs.push(nx.date || '第 ' + (i + 2) + ' 天');
    });
    return out;
  }
  function mdShort(s) { return validDate(s) ? fmtMonthDay(s).split(' ')[0] : s; }
  function lodgeIcon() {
    return L.divIcon({ className: 'lodge', html: '<span aria-hidden="true">宿</span>', iconSize: [44, 44], iconAnchor: [22, 22], popupAnchor: [0, -18] });
  }
  function lodgePopup(b) {
    var p = b.p;
    var box = el('div', { className: 'popup popup-lodge' });
    box.appendChild(el('p', { className: 'tag' }, [el('span', { text: '已訂住宿' })]
      .concat(b.nights.map(function (s) { return el('span', { text: mdShort(s) + ' 住宿' }); }))
      .concat(b.departs.map(function (s) { return el('span', { text: mdShort(s) + ' 出發' }); }))));
    box.appendChild(el('h3', { text: p.name || '住宿' }));
    var dl = el('dl');
    function row(k, v) { if (v) { dl.appendChild(el('dt', { text: k })); dl.appendChild(el('dd', { text: v })); } }
    row('地址', p.address);
    row('入住', [p.checkInDate ? fmtMonthDay(p.checkInDate) : '', p.checkIn || ''].join(' ').trim());
    row('退房', [p.checkOutDate ? fmtMonthDay(p.checkOutDate) : '', p.checkOut || ''].join(' ').trim());
    if (p.priceTWD !== undefined) {
      var nights = p.checkInDate && p.checkOutDate ? Math.round((Date.parse(p.checkOutDate) - Date.parse(p.checkInDate)) / 86400000) : 1;
      row('價格', 'TWD ' + Math.round(p.priceTWD).toLocaleString('en-US') + (nights > 1 ? '（' + nights + ' 晚總價）' : '／晚'));
    }
    if (dl.childNodes.length) box.appendChild(dl);
    if (p.note) box.appendChild(el('p', { className: 'note', text: p.note }));
    box.appendChild(el('p', { className: 'pop-links' }, [
      el('a', { className: 'text-link', target: '_blank', rel: 'noopener noreferrer', text: '在 Google 地圖查看',
        href: 'https://www.google.com/maps/search/?api=1&query=' + p.lat.toFixed(6) + ',' + p.lng.toFixed(6) })
    ]));
    box.appendChild(navBlock(p.lat, p.lng));
    return box;
  }
  function renderLodgings() {
    lodge.layer.clearLayers();
    lodge.markers = {};
    if (!lodge.on || !currentRoute) return;
    bookedLodgings(currentRoute).forEach(function (b) {
      var m = L.marker([b.p.lat, b.p.lng], { icon: lodgeIcon(), title: '已訂住宿：' + (b.p.name || ''), alt: '已訂住宿：' + (b.p.name || ''), keyboard: true, zIndexOffset: 800 });
      m.bindPopup(function () { return lodgePopup(b); }, { maxWidth: 300, minWidth: 220 });
      lodge.markers[b.key] = m;
      lodge.layer.addLayer(m);
    });
  }
  // 卡片「在地圖上看」：收合面板、飛到旅館並開 popup（圖層關著時開獨立 popup，不偷開圖層）
  function focusLodging(p) {
    if (HU.tracking && HU.follow) navPause();
    setSheetCollapsed(true);
    map.setView([p.lat, p.lng], Math.max(map.getZoom(), 15), { animate: false });
    var m = lodge.markers[lodgeKey(p)];
    if (m && lodge.layer.hasLayer(m)) { m.openPopup(); return; }
    var b = bookedLodgings(currentRoute).filter(function (x) { return x.key === lodgeKey(p); })[0];
    if (b) L.popup({ maxWidth: 300, minWidth: 220 }).setLatLng([p.lat, p.lng]).setContent(lodgePopup(b)).openOn(map);
  }
  function setLodgeLayer(on) {
    lodge.on = !!on;
    try { localStorage.setItem(LODGE_KEY, lodge.on ? '1' : '0'); } catch (e) { /* 忽略 */ }
    renderRoute(true);
  }
  $('filter-lodging').checked = lodge.on;
  $('filter-lodging').addEventListener('change', function (e) { setLodgeLayer(e.target.checked); });

  // 每天的線（path 或節點直線）、累計距離與各站在線上的位置（延遲計算後快取）
  function dayLine(day) {
    return day.path || [day.start].concat(day.waypoints, [day.end]).map(function (p) { return [p.lat, p.lng]; });
  }
  function dayInfo(day) {
    if (day._info) return day._info;
    var info = buildPathInfo(dayLine(day));
    info.stops = day.waypoints.concat([day.end]).map(function (p) {
      return { p: p, along: projectOnPath(info, [p.lat, p.lng]).along };
    }).sort(function (a, b) { return a.along - b.along; });
    Object.defineProperty(day, '_info', { value: info, enumerable: false });
    return info;
  }

  // 途經點只在縮放 >= WP_MIN_ZOOM 時顯示；起訖與住宿一直顯示。只切換途經點圖層，不重建路線
  function syncWaypointLayer() {
    var want = !!currentRoute && map.getZoom() >= WP_MIN_ZOOM;
    if (want && !map.hasLayer(wpLayer)) map.addLayer(wpLayer);
    else if (!want && map.hasLayer(wpLayer)) map.removeLayer(wpLayer);
  }
  map.on('zoomend', syncWaypointLayer);

  // keepView：只切換住宿圖層時不重設地圖視野
  function renderRoute(keepView) {
    routeLayer.clearLayers();
    wpLayer.clearLayers();
    renderLodgings();
    if (!currentRoute) { syncWaypointLayer(); updateProgress(); refreshFuel(); safeRefreshStores(); safeRefreshPois(); syncAlt3(); return; }
    var bounds = [];
    // 已訂住宿標記開著時，同點的「終」「起」不再疊畫（一個標記就好）
    function underLodge(p) { return !!lodge.markers[lodgeKey(p)]; }
    currentRoute.days.forEach(function (day, i) {
      var line = dayLine(day);
      var active = currentDay === 'all' || currentDay === i;
      if (!active) {
        // 非選定的天：淡灰細線，不畫外框、途經點與編號
        routeLayer.addLayer(L.polyline(line, { pane: 'routeFaint', color: FAINT_COLOR, weight: 2.5, opacity: 0.8, interactive: false }));
        return;
      }
      var color = DAY_COLORS[i % DAY_COLORS.length];
      // 白色外框放在自建 pane（低於 overlayPane），彩色線仍在 overlayPane。
      // 外框：純白、不透明、比彩色線寬 4px、無填色。彩色線不互動（沒有點擊功能），
      // 避免點到時瀏覽器在 SVG path 外圍畫出橘＋白兩圈的焦點框。
      routeLayer.addLayer(L.polyline(line, { pane: 'routeCasing', className: 'route-casing', color: CASING_COLOR,
        weight: ROUTE_W + 4, opacity: 1, fill: false, lineCap: 'round', lineJoin: 'round', interactive: false }));
      routeLayer.addLayer(L.polyline(line, { className: 'route-line', color: color,
        weight: ROUTE_W, opacity: 1, fill: false, lineCap: 'round', lineJoin: 'round', interactive: false }));
      bounds = bounds.concat(line);
      if (!underLodge(day.start)) addNode(routeLayer, i, day, '起點', '起', day.start);
      day.waypoints.forEach(function (p, j) {
        addNode(wpLayer, i, day, '途經點 ' + (j + 1), String(j + 1), p);
        bounds.push([p.lat, p.lng]);
      });
      if (!underLodge(day.end)) addNode(routeLayer, i, day, '終點', '終', day.end);
      bounds.push([day.start.lat, day.start.lng], [day.end.lat, day.end.lng]);
      if (day.lodging) {
        // 已訂住宿由住宿圖層畫（圖層關著就不畫）；未訂的區域位置「宿」維持原樣
        if (!isBooked(day.lodging)) addNode(routeLayer, i, day, '住宿', '宿', day.lodging, samePlace(day.lodging, day.end));
        bounds.push([day.lodging.lat, day.lodging.lng]);
      }
    });
    if (bounds.length && keepView !== true) map.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });
    syncWaypointLayer();
    renderRouteInfo();
    updateProgress();
    refreshFuel();
    safeRefreshStores();
    safeRefreshPois();
    syncAlt3();
  }

  // ===== 今日進度：剩餘里程、下一站、日落 =====
  var progressTimer = null;
  function progressDayIdx() {
    if (!currentRoute) return null;
    if (typeof currentDay === 'number' && currentRoute.days[currentDay]) return currentDay;
    if (todayIdx !== null && currentRoute.days[todayIdx]) return todayIdx;
    return null;
  }
  function myPos() { return TRK.on && HU.last ? HU.last : null; }
  function fmtKmShort(m) { var km = m / 1000; return (km >= 10 ? Math.round(km) : Math.round(km * 10) / 10) + ' km'; }

  // 目前狀況：剩餘、偏離、下一站（沒有定位時＝起點之後的第一個點）
  function computeProgress(day) {
    var info = dayInfo(day), pos = myPos();
    var res = { info: info, pos: pos, next: null, nextDist: null, left: null, off: null };
    if (!pos) {
      res.next = day.waypoints[0] || day.end;
      return res;
    }
    var pr = projectOnPath(info, pos);
    res.left = Math.max(0, info.total - pr.along);
    if (pr.off > OFF_ROUTE_M) res.off = pr.off;
    for (var i = 0; i < info.stops.length; i++) {
      if (info.stops[i].along > pr.along + 30) { res.next = info.stops[i].p; res.nextDist = info.stops[i].along - pr.along; break; }
    }
    if (!res.next) { res.next = day.end; res.nextDist = Math.max(0, info.total - pr.along); }
    return res;
  }
  function nextStopUrl(p) {
    return 'https://www.google.com/maps/dir/?api=1&destination=' +
      encodeURIComponent(Number(p.lat).toFixed(6) + ',' + Number(p.lng).toFixed(6)) + '&travelmode=two-wheeler';
  }
  function setNextLinks(p) {
    document.querySelectorAll('.btn-next').forEach(function (a) {
      if (p) {
        a.href = nextStopUrl(p);
        a.setAttribute('aria-label', '用 Google 地圖導航到下一站：' + (p.name || '下一站') + '（機車）');
        a.removeAttribute('aria-disabled');
      } else {
        a.removeAttribute('href');
        a.setAttribute('aria-disabled', 'true');
      }
    });
  }

  function updateProgress() {
    var box = $('progress');
    var idx = progressDayIdx();
    if (idx === null) {
      box.hidden = true;
      clearInterval(progressTimer); progressTimer = null;
      setNextLinks(null);
      return;
    }
    var day = currentRoute.days[idx];
    var st = computeProgress(day);
    var totalKm = day.distanceKm !== null ? day.distanceKm : st.info.total / 1000;
    $('pg-day').textContent = (idx === todayIdx ? '今天' : '第 ' + (idx + 1) + ' 天') + (day.date ? ' ' + fmtMonthDay(day.date).split(' ')[0] : '');
    var left = $('pg-left');
    left.classList.toggle('off', st.off !== null);
    if (!st.pos) left.textContent = '全程 ' + fmtKmShort(totalKm * 1000);
    else if (st.off !== null) left.textContent = '偏離路線 約 ' + (st.off >= 10000 ? fmtKmShort(st.off) : Math.round(st.off / 10) * 10 + ' m');
    else left.textContent = '還剩 ' + fmtKmShort(st.left);
    // 下一站：名稱可省略號截斷，距離固定顯示
    var pn = $('pg-next');
    pn.textContent = '';
    if (st.pos && st.next) {
      pn.appendChild(el('span', { className: 'pg-k', text: '下一站' }));
      pn.appendChild(el('span', { className: 'pg-name', text: st.next.name || '終點' }));
      if (st.nextDist !== null) pn.appendChild(el('span', { className: 'pg-dist', text: '約 ' + fmtKmShort(st.nextDist) }));
    }
    // 日落：有定位用目前位置，否則用該天起點
    var at = st.pos || [day.start.lat, day.start.lng];
    var sun = day.date ? sunsetInfo(at[0], at[1], day.date) : null;
    $('pg-sunset').textContent = sun ? '日落 ' + sun.text : '';
    var cnt = '';
    if (sun && day.date === realTaipeiToday()) {
      var diff = sun.at - Date.now();
      if (diff <= 0) cnt = '已日落';
      else {
        var mins = Math.floor(diff / 60000);
        cnt = '還有 ' + Math.floor(mins / 60) + ':' + String(mins % 60).padStart(2, '0');
      }
    }
    $('pg-count').textContent = cnt;
    setNextLinks(st.next);
    box.hidden = false;
    if (!progressTimer) progressTimer = setInterval(updateProgress, 30000);
  }

  function renderRouteInfo() {
    var r = currentRoute;
    $('r-info').hidden = !r;
    $('r-dayview').hidden = !r;
    if (!r) return;
    $('r-name').textContent = (r.demo ? '【範例】' : '') + r.name;
    $('r-range').textContent = r.dateRange.start || r.dateRange.end ? '日期：' + (r.dateRange.start || '?') + ' ～ ' + (r.dateRange.end || '?') : '';
    $('r-note-box').hidden = !r.note;
    var rn = $('r-note');
    rn.textContent = '';
    appendRoadText(rn, r.note || '');
    var box = $('r-days');
    box.textContent = '';
    function dayBtn(label, val, swatchCls) {
      var b = el('button', { type: 'button', className: 'chip chip-btn', 'aria-pressed': String(currentDay === val) }, [
        swatchCls ? el('span', { className: 'swatch ' + swatchCls, 'aria-hidden': 'true' }) : null, label
      ]);
      b.addEventListener('click', function () {
        currentDay = val;
        renderRoute();
        // 選完回到面板頂端，卡片緊接在 chip 列下方；焦點留在新的同一顆 chip
        $('sheet-body').scrollTop = 0;
        var nb = $('r-days').querySelector('[aria-pressed="true"]');
        if (nb) nb.focus({ preventScroll: true });
      });
      return b;
    }
    box.appendChild(dayBtn('全部', 'all'));
    r.days.forEach(function (d, i) {
      box.appendChild(dayBtn('第 ' + (i + 1) + ' 天' + (d.date ? '（' + d.date.slice(5) + '）' : ''), i, dayClass(i)));
    });
    scrollDayChip();
    var notes = $('r-notes');
    notes.textContent = '';
    var shownPath = false, shownLine = false;
    r.days.forEach(function (d, i) {
      if (currentDay !== 'all' && currentDay !== i) return;
      if (d.path) shownPath = true; else shownLine = true;
      var lines = [
        '起點：' + (d.start.name || '—') + '　終點：' + (d.end.name || '—'),
        d.distanceKm !== null ? '里程：' + fmtKm(d.distanceKm) + (d.rideMinutes !== null ? '，騎乘約 ' + fmtMinutes(d.rideMinutes) + '（不含等候與休息）' : '') : null,
        d.lodging ? '住宿：' + (d.lodging.name || '—') : null,
        d.waypoints.length ? '途經：' + d.waypoints.map(function (p) { return p.name || '—'; }).join('、') : null
      ].filter(Boolean);
      if (currentDay === i) {
        notes.appendChild(dayCard(d, i, lines));
        return;
      }
      var block = el('div', { className: 'day-note' }, [
        el('h4', { text: '第 ' + (i + 1) + ' 天' + (d.date ? '（' + fmtMonthDay(d.date) + '）' : '') })
      ].concat(lines.map(function (t) { return el('p', { text: t }); })));
      if (d.note) block.appendChild(appendRoadText(el('p', null, ['備註：']), d.note));
      notes.appendChild(block);
    });
    $('r-line-hint').textContent = shownPath
      ? '路線沿道路描繪（事先估算，里程為約略值）' + (shownLine ? '；未提供沿路資料的天數以直線連接節點示意' : '') + '。實際道路請按節點的「導航」。'
      : '路線以直線連接各節點，僅供示意；實際道路請按節點的「導航」。';
  }

  // 把選到的天數 chip 水平捲到 chip 列中央（只動水平，不影響面板的垂直捲動）
  function scrollDayChip() {
    var box = $('r-days');
    var b = box && box.querySelector('[aria-pressed="true"]');
    if (!b || !box.clientWidth) return; // 面板隱藏時量不到寬度，開面板時再捲
    var target = b.offsetLeft - (box.clientWidth - b.offsetWidth) / 2;
    box.scrollLeft = Math.max(0, Math.min(target, box.scrollWidth - box.clientWidth));
  }

  // 選定某一天時的大字卡片
  function dayCard(d, i, lines) {
    var card = el('article', { className: 'day-card', 'aria-label': '第 ' + (i + 1) + ' 天行程' });
    // 日期列前加一段該天路線色的線段（與地圖上的線同色：--day-N）
    card.appendChild(el('p', { className: 'dc-date' }, [
      el('span', { className: 'dc-line ' + dayClass(i), 'aria-hidden': 'true' }),
      (d.date ? fmtMonthDay(d.date) : '第 ' + (i + 1) + ' 天') + (i === todayIdx ? '（今天）' : '')
    ]));
    // 終點簡稱優先用住宿點（多為城市區域名），沒有住宿再用終點
    // v16：已訂旅館（今晚住／昨晚住）顯示完整名稱，不經 shortPlace 截短
    var prev = i > 0 ? currentRoute.days[i - 1] : null;
    var booked = isBooked(d.lodging);
    var fromName = prev && isBooked(prev.lodging) && samePlace(prev.lodging, d.start) ? prev.lodging.name : shortPlace(d.start.name);
    var toName = booked ? d.lodging.name : shortPlace((d.lodging || d.end).name);
    card.appendChild(el('p', { className: 'dc-od', text: fromName + ' → ' + toName }));
    if (d.lodging) {
      var lodgeRow = el('p', { className: 'dc-lodge' }, [
        el('span', { className: 'dc-label', text: '今晚住' }),
        el('span', { className: 'dc-lodge-name', text: booked ? d.lodging.name : String(d.lodging.name || '').replace(/[（(][^）)]*[）)]/g, '').trim() }),
        el('span', { className: 'dc-badge' + (booked ? ' dc-badge-booked' : ''), text: booked ? '已訂' : '未訂' })
      ]);
      if (booked) {
        lodgeRow.appendChild(el('button', { type: 'button', className: 'btn btn-small dc-lodge-go', text: '在地圖上看',
          'aria-label': '在地圖上看住宿：' + d.lodging.name, onclick: function () { focusLodging(d.lodging); } }));
      }
      card.appendChild(lodgeRow);
    }
    var km = d.distanceKm !== null ? d.distanceKm : dayInfo(d).total / 1000;
    // 數字大字；標籤與單位淡一點
    function stat(label, aria, parts, sub) {
      return el('span', { className: 'dc-stat', role: 'group', 'aria-label': aria }, [
        el('span', { className: 'dc-k', text: label, 'aria-hidden': 'true' }),
        el('span', { className: 'dc-v', 'aria-hidden': 'true' }, parts),
        sub ? el('span', { className: 'dc-sub', text: sub, 'aria-hidden': 'true' }) : null
      ]);
    }
    var stats = el('div', { className: 'dc-stats' }, [
      stat('里程', '里程約 ' + Math.round(km) + ' 公里', [String(Math.round(km)), el('small', { text: 'km' })])
    ]);
    if (d.rideMinutes !== null) {
      var m = Math.round(d.rideMinutes);
      stats.appendChild(stat('騎乘', '騎乘約 ' + Math.floor(m / 60) + ' 小時 ' + (m % 60) + ' 分，不含等候與休息', [
        String(Math.floor(m / 60)), el('small', { text: 'h' }), ' ' + (m % 60), el('small', { text: 'm' })
      ], '不含等候與休息'));
    }
    card.appendChild(stats);
    var roads = mainRoads(d.note);
    if (roads.length) {
      card.appendChild(el('div', { className: 'shields' },
        [el('span', { className: 'dc-label', text: '主要道路' })].concat(roads.map(shield))));
    }
    card.appendChild(supplyAlertBlock(d)); // v17：補給空檔警示卡（南迴、蘇花、北宜）
    card.appendChild(fuelBlock(d));
    var parts = classifyNote(d.note);
    if (parts.warn.length) {
      var ul = el('ul');
      parts.warn.forEach(function (s) { ul.appendChild(noteWithLinks('li', null, s)); }); // 路號為粗體純文字；v18：來源網址可點
      card.appendChild(el('section', { className: 'dc-warn', 'aria-label': '注意事項' }, [el('h4', { text: '注意' }), ul]));
    }
    if (d.date) card.appendChild(picksBlock(d));
    if (currentRoute && currentRoute.isDefault && d.date === ALT3_DATE) card.appendChild(alt3Block());
    var more = el('details', { className: 'dc-more' }, [el('summary', { text: '更多' })]);
    lines.forEach(function (t) { more.appendChild(el('p', { text: t })); });
    parts.rest.forEach(function (s) { more.appendChild(noteWithLinks('p', null, s)); }); // v18：來源網址可點
    card.appendChild(more);
    // v15：「導航到下一站」放卡片最後，以 sticky 貼在面板底部，捲到哪都按得到（href 仍由 setNextLinks 設定）
    card.appendChild(el('div', { className: 'dc-navbar' }, [
      el('a', { className: 'btn btn-primary btn-next', target: '_blank', rel: 'noopener', text: '導航到下一站' })
    ]));
    return card;
  }

  // opts.quiet：開頁自動載入時不顯示吐司（路線已畫在地圖上）；手動載入／匯入才顯示「已載入路線」
  function showRoute(route, opts) {
    currentRoute = route;
    todayIdx = null;
    var today = tripToday();
    route.days.forEach(function (d, i) { if (todayIdx === null && d.date === today) todayIdx = i; });
    currentDay = todayIdx !== null ? todayIdx : 'all';
    $('r-note-box').open = todayIdx === null; // 今日模式時說明預設收合，讓每日卡片優先
    renderRoute();
    if (!(opts && opts.quiet)) toast('已載入路線');
  }

  var routeIndex = [];
  var routeTouched = false; // 使用者已手動載入／匯入／清除，就不再自動載入

  function routeClearedThisSession() {
    try { return sessionStorage.getItem(ROUTE_CLEARED_KEY) === '1'; } catch (e) { return false; }
  }

  function fetchRoute(entry) {
    return fetch('routes/' + encodeURIComponent(entry.file), { cache: 'no-cache' })
      .then(function (res) { if (!res.ok) throw new Error('讀取失敗（HTTP ' + res.status + '）'); return res.json(); })
      .then(function (d) {
        var route = validateRoute(d);
        if (entry.demo) route.demo = true;
        // 預設環島路線（index.json 的 default）才提供 12/14 台三線替代
        if (entry.default === true && entry.demo !== true) route.isDefault = true;
        return route;
      });
  }

  // 首次開啟時自動載入 default 路線；失敗只記錄到主控台
  function autoLoadDefault(entry) {
    if (!entry || routeTouched || routeClearedThisSession()) return;
    fetchRoute(entry)
      .then(function (route) {
        if (routeTouched || routeClearedThisSession() || currentRoute) return;
        showRoute(route, { quiet: true });
      })
      .catch(function (e) { console.warn('預設路線自動載入失敗：', e && e.message); });
  }

  function loadRouteIndex() {
    var sel = $('r-select');
    fetch('routes/index.json', { cache: 'no-cache' })
      .then(function (res) { if (!res.ok) throw new Error(); return res.json(); })
      .then(function (data) {
        var list = data && Array.isArray(data.routes) ? data.routes : [];
        routeIndex = list.filter(function (r) { return r && typeof r.file === 'string' && ROUTE_FILE_RE.test(r.file) && r.file !== 'index.json'; });
        sel.textContent = '';
        if (!routeIndex.length) { sel.appendChild(el('option', { value: '', text: '（沒有可載入的路線）' })); return; }
        var defIdx = -1;
        routeIndex.forEach(function (r, i) {
          var label = (r.demo ? '【範例】' : '') + (typeof r.name === 'string' && r.name ? r.name.slice(0, 100) : r.file);
          sel.appendChild(el('option', { value: String(i), text: label }));
          if (defIdx < 0 && r.default === true && r.demo !== true) defIdx = i;
        });
        if (defIdx >= 0) sel.value = String(defIdx);
        showSelectedName();
        if (defIdx >= 0) autoLoadDefault(routeIndex[defIdx]);
      })
      .catch(function () {
        sel.textContent = '';
        sel.appendChild(el('option', { value: '', text: '（無法讀取路線清單）' }));
        showSelectedName();
      });
  }

  // 手機上原生下拉選單收合時會以「…」截斷長名稱，在下方另顯示完整名稱（可換行）
  function showSelectedName() {
    var sel = $('r-select');
    var opt = sel.options[sel.selectedIndex];
    $('r-select-full').textContent = opt && opt.value !== '' ? opt.textContent : '';
  }
  $('r-select').addEventListener('change', showSelectedName);

  $('r-load').addEventListener('click', function () {
    var entry = routeIndex[parseInt($('r-select').value, 10)];
    if (!entry) { toast('請先選擇路線'); return; }
    routeTouched = true;
    fetchRoute(entry)
      .then(showRoute)
      .catch(function (e) { toast('路線載入失敗：' + e.message, 6000, 'err'); });
  });

  $('r-file').addEventListener('change', function (e) {
    var file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    routeTouched = true;
    readFileJSON(file).then(function (d) {
      var route = validateRoute(d);
      route.name += '（本機匯入）';
      showRoute(route);
    }).catch(function (err) { toast('路線匯入失敗：' + err.message, 6000, 'err'); });
  });

  $('r-clear').addEventListener('click', function () {
    routeTouched = true;
    try { sessionStorage.setItem(ROUTE_CLEARED_KEY, '1'); } catch (e) { /* 無法使用 sessionStorage 時只影響本頁 */ }
    currentRoute = null;
    todayIdx = null;
    currentDay = 'all';
    renderRoute();
    renderRouteInfo();
  });

  // ===== 預置景點 =====
  function loadPlaces() {
    return fetch('data/places.json', { cache: 'no-cache' })
      .then(function (res) { if (!res.ok) throw new Error(); return res.json(); })
      .then(function (data) {
        var list = data && Array.isArray(data.places) ? data.places : [];
        places = list.filter(function (p) {
          return p && typeof p.name === 'string' && p.name.trim() && validLat(p.lat) && validLng(p.lng) &&
            Object.prototype.hasOwnProperty.call(CATEGORIES, p.category);
        }).map(function (p) {
          return { id: String(p.id || ''), category: p.category, name: p.name.trim().slice(0, 100), lat: p.lat, lng: p.lng,
            description: typeof p.description === 'string' ? p.description.slice(0, 500) : '' };
        });
      })
      .catch(function () { toast('無法載入預置景點', 4000, 'err'); });
  }

  // ===== 加油站圖層（data/fuel.json，同源靜態檔；第一次開啟才載入）=====
  var fuel = { on: true, stations: null, loading: null, failed: false, layer: null, gapLayer: null };
  // 沒存過偏好時預設開啟；存過 '0'／'1' 就照存的
  try { var fuelSaved = localStorage.getItem(FUEL_KEY); if (fuelSaved !== null) fuel.on = fuelSaved === '1'; } catch (e) { /* 忽略 */ }
  var FUEL_GAP_WARN_KM = 60; // 最長沒油段 ≥ 此值時提醒＋地圖標示
  var FUEL_GAP_COLOR = cssVar('--danger', '#c62828');

  function fuelIcon(s) {
    // 觸控範圍 44px，看得到的方章 26px；24 小時的站右上角加「24」小徽章；未確認的站框線改虛線
    var cls = 'fuel' + (s && s.verified === false ? ' fuel-unverified' : '');
    var html = el('span', { className: 'fuel-mark' }, ['油']);
    if (s && s.is24 === true) html.appendChild(el('b', { className: 'mk-24', text: '24' }));
    return L.divIcon({ className: cls, html: html, iconSize: [44, 44], iconAnchor: [22, 22], popupAnchor: [0, -12] });
  }
  function fuelStr(v, max) { return typeof v === 'string' ? v.trim().slice(0, max) : ''; }
  function tri(v) { return v === true || v === false ? v : null; } // true／false／null（不是布林就當不知道）

  function loadFuel() {
    if (fuel.stations) return Promise.resolve(fuel.stations);
    if (fuel.loading) return fuel.loading;
    fuel.failed = false;
    if (fuel.on) { // 卡片單獨載入（開關關著）時不在篩選面板冒訊息
      $('fuel-status').classList.remove('err');
      $('fuel-status').textContent = '加油站資料載入中…';
    }
    fuel.loading = fetch('data/fuel.json', { cache: 'no-cache' })
      .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
      .then(function (data) {
        var list = data && Array.isArray(data.stations) ? data.stations : null;
        if (!list) throw new Error('格式不正確');
        fuel.stations = list.filter(function (s) { return s && validLat(s.lat) && validLng(s.lng); }).slice(0, 20000).map(function (s) {
          return {
            name: fuelStr(s.name, 100) || '加油站', brand: fuelStr(s.brand, 60), hours: fuelStr(s.hours, 120),
            day: validDate(s.day) ? s.day : '', off: isFiniteNum(s.off) && s.off >= 0 ? s.off : null,
            km: isFiniteNum(s.km) && s.km >= 0 ? s.km : null, hoursSrc: fuelStr(s.hoursSrc, 60),
            hoursUrl: poiUrl(s.hoursUrl), checkedAt: validDate(s.checkedAt) ? s.checkedAt : '',
            lat: s.lat, lng: s.lng,
            // v17 新欄位；舊資料沒有就是空字串／null，popup 照舊顯示
            addr: fuelStr(s.addr, 150), is24: tri(s.is24), verified: tri(s.verified),
            src: fuelStr(s.src, 60), srcUrl: poiUrl(s.srcUrl), stnId: fuelStr(s.stnId, 30),
            note: fuelStr(s.note, 150), hoursNote: fuelStr(s.hoursNote, 150)
          };
        });
        fuel.generated = validDate(data.generated) ? data.generated : '';
        return fuel.stations;
      })
      .catch(function (err) {
        fuel.loading = null; // 下次開啟可重試
        fuel.failed = true;
        throw err;
      });
    return fuel.loading;
  }

  // ===== popup 共用（v15）：標題、一行摘要、營業時間醒目一列、最底整列寬導航 =====
  // 營業時間區塊：kind = 'closed'（當天公休，整塊黃底）／'side'（未確認、查不到，左側色塊）／''（一般）
  function hoursUnconfirmed(h) { return typeof h === 'string' && h.indexOf('營業時間未確認') === 0; }
  function popHours(value, kind, extra) {
    var box = el('div', { className: 'pop-hours' + (kind === 'closed' ? ' warn-block' : kind === 'side' ? ' warn-side' : '') }, [
      el('p', { className: 'pop-hours-k', text: '營業時間' }),
      el('p', { className: 'pop-hours-v', text: value })
    ]);
    (extra || []).forEach(function (n) { if (n) box.appendChild(n); });
    return box;
  }
  // 「標籤：網域」可點連結（網址須已過 poiUrl）；沒有網址就只回傳 null
  function hostLink(u) {
    var host = u && urlHost(u);
    return host ? el('a', { href: u, target: '_blank', rel: 'noopener noreferrer nofollow', text: host }) : null;
  }

  // ===== v17：加油站／超商共用 popup =====
  // 順序：分類小字 → 店名（大）＋「未確認」→ 品牌＋24 小時 → 營業時間 → 地址、位置 → 備註小字 → 來源 → 導航
  function fmtRouteKm(km) { return km < 10 ? (Math.round(km * 10) / 10) + ' km' : Math.round(km) + ' km'; }
  function isOsmSrc(src) { return /openstreetmap|^osm\b/i.test(src || ''); }
  // 品牌色點只給超商；kind = 'fuel' | 'store'
  function supplyPopup(kind, s, opts) {
    opts = opts || {};
    var box = el('div', { className: 'popup popup-supply popup-' + kind });
    box.appendChild(el('p', { className: 'tag' }, [
      el('span', { text: kind === 'fuel' ? '加油站' : '超商' }),
      s.day ? el('span', { text: fmtMonthDay(s.day) }) : null
    ]));
    var h = el('h3', { className: 'pop-title' }, [el('span', { text: s.name })]);
    if (s.verified === false) h.appendChild(el('span', { className: 'pop-unverified', text: '未確認' }));
    box.appendChild(h);
    var brandRow = el('p', { className: 'pop-brand' });
    if (s.brand && (kind === 'store' || s.brand !== s.name)) {
      brandRow.appendChild(el('span', { className: 'pop-brand-name' + (kind === 'store' ? ' ' + storeBrandClass(s.brand) : '') }, [
        kind === 'store' ? el('i', { 'aria-hidden': 'true' }) : null, s.brand
      ]));
    }
    if (s.is24 === true) brandRow.appendChild(el('span', { className: 'pop-24', text: '24 小時' }));
    if (brandRow.childNodes.length) box.appendChild(brandRow);
    // 營業時間：原文照登；空的就寫「營業時間未確認」，左側色塊提醒
    var hours = s.hours === '24/7' ? '24 小時' : s.hours;
    var extra = [];
    if (s.hoursNote) extra.push(el('p', { className: 'pop-hours-src', text: s.hoursNote }));
    // 舊欄位：營業時間另有來源（hoursSrc／hoursUrl）時照舊附上
    if (s.hoursSrc || s.hoursUrl) {
      var hs = el('p', { className: 'pop-hours-src' }, ['營業時間來源：' + (s.hoursSrc || '官網')]);
      var hl = hostLink(s.hoursUrl);
      if (hl) hs.append('（', hl, '）');
      extra.push(hs);
    }
    box.appendChild(popHours(hours || '營業時間未確認', !hours || hoursUnconfirmed(hours) ? 'side' : '', extra));
    var dl = el('dl');
    function row(k, v) { dl.appendChild(el('dt', { text: k })); dl.appendChild(el('dd', { text: v })); }
    if (s.addr) row('地址', s.addr);
    var pos = [];
    if (s.off !== null && s.off !== undefined) pos.push('離路線約 ' + Math.round(s.off) + ' m');
    if (s.km !== null && s.km !== undefined) pos.push('當天約第 ' + fmtRouteKm(s.km));
    if (pos.length) row('位置', pos.join('・'));
    if (dl.childNodes.length) box.appendChild(dl);
    if (s.note) box.appendChild(el('p', { className: 'pop-note', text: s.note }));
    // 來源一行：OSM 保留 ODbL 標示；有官方網址就做成連結；舊資料沒有 src 時維持原本的 OSM 標示
    var src = el('p', { className: 'src' }, ['來源：']);
    var srcName = s.src || (kind === 'fuel' ? 'OpenStreetMap' : '');
    var srcUrl = opts.srcUrl !== undefined ? opts.srcUrl : s.srcUrl;
    if (isOsmSrc(srcName)) src.appendChild(document.createTextNode('OpenStreetMap 貢獻者（ODbL）'));
    else if (srcUrl) src.appendChild(el('a', { href: srcUrl, target: '_blank', rel: 'noopener', text: srcName }));
    else src.appendChild(document.createTextNode(srcName || '未註明'));
    var when = s.checkedAt || opts.generated || '';
    src.appendChild(document.createTextNode((when ? '（' + when + ' 查核）' : '') + '。' + (opts.rule || '') + '營業時間以現場為準。'));
    box.appendChild(src);
    box.appendChild(el('div', { className: 'nav-block' }, [el('a', {
      className: 'btn btn-primary btn-nav', target: '_blank', rel: 'noopener noreferrer', text: '導航（機車）',
      href: nextStopUrl(s), 'aria-label': '用 Google 地圖導航到 ' + s.name + '（機車）'
    })]));
    return box;
  }

  function fuelPopup(s) {
    return supplyPopup('fuel', s, { generated: fuel.generated, rule: '只收離路線 1 km 內；' });
  }

  // 依路線面板選的天篩選（今日模式預設就是今天）；「全部」時顯示全部
  function fuelDayFilter() {
    if (currentRoute && typeof currentDay === 'number' && currentRoute.days[currentDay] && currentRoute.days[currentDay].date) {
      return currentRoute.days[currentDay].date;
    }
    return null;
  }

  function refreshFuel() {
    if (fuel.layer) fuel.layer.clearLayers();
    syncFuelGap(); // 換天、關開關、換路線檔都會經過這裡
    syncSupplyMarkers(); // v17「最後加油」警示標記：跟著加油站開關、依天過濾
    syncFuelCard();
    if (!fuel.on || !fuel.stations) {
      if (fuel.layer && map.hasLayer(fuel.layer)) map.removeLayer(fuel.layer);
      return;
    }
    if (!fuel.layer) {
      fuel.layer = L.markerClusterGroup({
        showCoverageOnHover: false, maxClusterRadius: 45, disableClusteringAtZoom: FUEL_MIN_CLUSTER_OFF, chunkedLoading: true,
        iconCreateFunction: function (c) {
          return L.divIcon({ className: 'fuel-cluster', html: '<span>油 ' + Number(c.getChildCount()) + '</span>', iconSize: [44, 44] });
        }
      });
    }
    var day = fuelDayFilter();
    var list = fuel.stations.filter(function (s) { return !day || s.day === day; }).map(function (s) {
      var m = L.marker([s.lat, s.lng], { icon: fuelIcon(s), title: s.name, alt: '加油站：' + s.name, keyboard: true });
      m.bindPopup(function () { return fuelPopup(s); }, { maxWidth: 300, minWidth: 220 });
      return m;
    });
    fuel.layer.addLayers(list);
    if (!map.hasLayer(fuel.layer)) map.addLayer(fuel.layer);
    $('fuel-status').classList.remove('err');
    $('fuel-status').textContent = '顯示 ' + list.length + ' 個加油站' + (day ? '（' + fmtMonthDay(day) + ' 沿線）' : '（全程沿線）');
  }

  // opts.noSave：開頁套用預設值時不寫 localStorage（使用者沒選過就維持「沒存過」）
  function setFuel(on, opts) {
    fuel.on = !!on;
    if (!(opts && opts.noSave)) {
      try { localStorage.setItem(FUEL_KEY, fuel.on ? '1' : '0'); } catch (e) { /* 忽略 */ }
    }
    $('filter-fuel').checked = fuel.on;
    syncFuelCard();
    if (!fuel.on) { refreshFuel(); $('fuel-status').textContent = ''; return; }
    loadFuel().then(refreshFuel).catch(function (err) {
      if (!fuel.on) return;
      var msg = '加油站資料載入失敗（' + (err && err.message ? err.message : '未知錯誤') + '），其他功能不受影響，可稍後再勾選一次重試。';
      $('fuel-status').classList.add('err');
      $('fuel-status').textContent = msg;
      toast('加油站資料載入失敗', 4000, 'err');
    });
  }
  $('filter-fuel').addEventListener('change', function (e) { setFuel(e.target.checked); });

  // ===== 最長沒油段（每日卡片摘要＋地圖紅色虛線）=====
  // 站的 km 與 day.distanceKm 同一把尺；前後各加「出發」（0）與「終點」（distanceKm）兩個邊界點
  function dayKm(d) { return d.distanceKm !== null ? d.distanceKm : dayInfo(d).total / 1000; }
  function fuelShortName(n) { return n.length > 8 ? n.slice(0, 8) + '…' : n; }
  function fuelGap(d) {
    if (!fuel.stations || !d.date) return null;
    var total = dayKm(d);
    var list = fuel.stations.filter(function (s) { return s.day === d.date; });
    var pts = list.filter(function (s) { return s.km !== null; })
      .map(function (s) { return { km: Math.min(Math.max(s.km, 0), total), name: s.name }; })
      .sort(function (a, b) { return a.km - b.km; });
    pts = [{ km: 0, name: '出發' }].concat(pts, [{ km: total, name: '終點' }]);
    var best = { count: list.length, km: -1, a: pts[0], b: pts[1] };
    for (var i = 1; i < pts.length; i++) {
      var g = pts[i].km - pts[i - 1].km;
      if (g > best.km) { best.km = g; best.a = pts[i - 1]; best.b = pts[i]; }
    }
    return best;
  }

  // 該天 path 上 [kmA, kmB] 的子路徑（path 累計長度 × distanceKm ／ path 總長 換成同一把尺）
  function subPathKm(d, kmA, kmB) {
    var info = dayInfo(d), path = info.path, cum = info.cum;
    if (!(info.total > 0) || path.length < 2) return [];
    var scale = info.total / (dayKm(d) * 1000 || info.total); // km → path 公尺
    var mA = Math.max(0, kmA * 1000 * scale), mB = Math.min(info.total, kmB * 1000 * scale);
    if (mB <= mA) return [];
    function at(m) {
      for (var i = 1; i < cum.length; i++) {
        if (cum[i] >= m) {
          var seg = cum[i] - cum[i - 1], t = seg > 0 ? (m - cum[i - 1]) / seg : 0;
          return [path[i - 1][0] + t * (path[i][0] - path[i - 1][0]), path[i - 1][1] + t * (path[i][1] - path[i - 1][1])];
        }
      }
      return path[path.length - 1];
    }
    var out = [at(mA)];
    for (var i = 0; i < cum.length; i++) if (cum[i] > mA && cum[i] < mB) out.push(path[i]);
    out.push(at(mB));
    return out;
  }

  var fuelGapRenderer = null;
  function syncFuelGap() {
    if (fuel.gapLayer) { map.removeLayer(fuel.gapLayer); fuel.gapLayer = null; }
    if (!fuel.on || !fuel.stations || !currentRoute || typeof currentDay !== 'number') return;
    var d = currentRoute.days[currentDay];
    var g = d && fuelGap(d);
    if (!g || g.km < FUEL_GAP_WARN_KM) return;
    var line = subPathKm(d, g.a.km, g.b.km);
    if (line.length < 2) return;
    if (!fuelGapRenderer) {
      // 自建 pane（402）：在路線線條（overlayPane 400）之上、台三線虛線與標記之下，不攔截點擊
      var pane = map.createPane('fuelGap');
      pane.style.zIndex = 402;
      pane.style.pointerEvents = 'none';
      fuelGapRenderer = L.svg({ pane: 'fuelGap' });
    }
    fuel.gapLayer = L.polyline(line, { pane: 'fuelGap', renderer: fuelGapRenderer, className: 'fuel-gap',
      color: FUEL_GAP_COLOR, weight: 6, opacity: 0.9, dashArray: '10 8', fill: false, lineCap: 'butt', lineJoin: 'round', interactive: false
    }).addTo(map);
  }

  // 每日卡片「加油站」區塊：開關按鈕＋沿線摘要。只更新這個區塊，不重畫整張卡片
  function fuelBlock(d) {
    var box = el('section', { className: 'dc-fuel', 'aria-label': '加油站' });
    box.appendChild(el('p', { className: 'dc-fuel-sum', 'aria-live': 'polite' }));
    box.appendChild(el('button', { type: 'button', className: 'btn dc-fuel-toggle', onclick: function () { setFuel(!fuel.on); } }));
    box._day = d;
    fillFuelBlock(box);
    if (!fuel.stations) loadFuel().then(syncFuelCard, syncFuelCard);
    return box;
  }
  function fillFuelBlock(box) {
    var d = box._day, btn = box.querySelector('.dc-fuel-toggle'), sum = box.querySelector('.dc-fuel-sum');
    btn.textContent = fuel.on ? '隱藏加油站' : '在地圖顯示加油站';
    btn.setAttribute('aria-pressed', String(fuel.on));
    var g = d ? fuelGap(d) : null, warn = false, txt;
    if (!fuel.stations) txt = fuel.failed ? '加油站資料載入失敗' : '加油站資料載入中…';
    else if (!g || !g.count) {
      warn = !!g && g.km >= FUEL_GAP_WARN_KM;
      txt = '沿線 1 km 內查不到加油站';
    } else {
      warn = g.km >= FUEL_GAP_WARN_KM;
      var endName = function (p) {
        return p.name === '出發' || p.name === '終點' ? p.name : fuelShortName(p.name) + '（第 ' + Math.round(p.km) + ' km）';
      };
      txt = '沿線 ' + g.count + ' 站（離路線 1 km 內）；最長沒油段 ' + Math.round(g.km) + ' km（' +
        endName(g.a) + ' → ' + endName(g.b) + '）';
    }
    if (warn) txt = '偏遠路段：' + txt + '，出發前把油加滿。';
    sum.textContent = txt;
    box.classList.toggle('warn', warn);
    // v17：data/supply.json 的空檔（沒加油站 ≥ 20 km、沒有連鎖超商）逐條列出
    var old = box.querySelector('.dc-fuel-gaps');
    if (old) old.remove();
    var gaps = d && d.date ? supplyGaps(d.date) : [];
    if (gaps.length) {
      var ul = el('ul', { className: 'dc-fuel-gaps' });
      gaps.forEach(function (g) {
        ul.appendChild(el('li', { className: 'gap-' + g.kind }, [
          el('span', { className: 'gap-k', text: g.kind === 'fuel' ? '最長沒加油站' : '沒有連鎖超商' }),
          el('span', { className: 'gap-v' }, [
            g.fromName + ' → ' + g.toName + ' ',
            el('b', { className: 'nowrap', text: '約 ' + fmtGapKm(g.gapKm) })
          ])
        ]));
      });
      box.appendChild(ul);
    }
  }
  function syncFuelCard() {
    var box = document.querySelector('.dc-fuel');
    if (box) fillFuelBlock(box);
  }

  // ===== v17 超商圖層（data/stores.json，同源靜態檔；第一次開啟才載入）=====
  // 天數跟加油站同一個 fuelDayFilter；偏好只存在 travel-map-stores（'1'／'0'，沒存過＝預設開）
  var STORES_KEY = 'travel-map-stores';
  var STORE_BRANDS = {
    '7-ELEVEN': { cls: 'st-711', mark: '7' },
    '全家': { cls: 'st-fm', mark: '全' },
    'OK': { cls: 'st-ok', mark: 'OK' },
    '萊爾富': { cls: 'st-hl', mark: '萊' }
  };
  var stores = { on: true, list: null, loading: null, failed: false, layer: null, srcUrls: Object.create(null), generated: '' };
  try { var storesSaved = localStorage.getItem(STORES_KEY); if (storesSaved !== null) stores.on = storesSaved === '1'; } catch (e) { /* 忽略 */ }

  function storeBrandClass(b) { return Object.prototype.hasOwnProperty.call(STORE_BRANDS, b) ? STORE_BRANDS[b].cls : 'st-other'; }
  function storeIcon(s) {
    // 觸控範圍 44px；看得到的是品牌色圓角膠囊（加油站是白底方章），24 小時右上角加「24」
    var b = Object.prototype.hasOwnProperty.call(STORE_BRANDS, s.brand) ? STORE_BRANDS[s.brand] : null;
    var html = el('span', { className: 'store-mark' }, [b ? b.mark : '店']);
    if (s.is24 === true) html.appendChild(el('b', { className: 'mk-24', text: '24' }));
    return L.divIcon({ className: 'store ' + storeBrandClass(s.brand) + (s.verified === false ? ' store-unverified' : ''),
      html: html, iconSize: [44, 44], iconAnchor: [22, 22], popupAnchor: [0, -12] });
  }

  function loadStores() {
    if (stores.list) return Promise.resolve(stores.list);
    if (stores.loading) return stores.loading;
    stores.failed = false;
    if (stores.on) {
      $('stores-status').classList.remove('err');
      $('stores-status').textContent = '超商資料載入中…';
    }
    stores.loading = fetch('data/stores.json', { cache: 'no-cache' })
      .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
      .then(function (data) {
        var list = data && Array.isArray(data.stores) ? data.stores : null;
        if (!list) throw new Error('格式不正確');
        var meta = data.meta && typeof data.meta === 'object' ? data.meta : {};
        if (meta.srcUrls && typeof meta.srcUrls === 'object') {
          Object.keys(meta.srcUrls).slice(0, 50).forEach(function (k) {
            var u = poiUrl(meta.srcUrls[k]);
            if (u) stores.srcUrls[k] = u;
          });
        }
        stores.generated = validDate(meta.checkedAt) ? meta.checkedAt : '';
        stores.list = list.filter(function (s) { return s && validLat(s.lat) && validLng(s.lng); }).slice(0, 20000).map(function (s) {
          return {
            name: fuelStr(s.name, 100) || '超商', brand: fuelStr(s.brand, 30), addr: fuelStr(s.addr, 150),
            lat: s.lat, lng: s.lng, hours: fuelStr(s.hours, 120), hoursNote: fuelStr(s.hoursNote, 150),
            is24: tri(s.is24), verified: tri(s.verified), src: fuelStr(s.src, 60),
            day: validDate(s.day) ? s.day : '', off: isFiniteNum(s.off) && s.off >= 0 ? s.off : null,
            km: isFiniteNum(s.km) && s.km >= 0 ? s.km : null, checkedAt: validDate(s.checkedAt) ? s.checkedAt : ''
          };
        });
        return stores.list;
      })
      .catch(function (err) {
        stores.loading = null; // 下次開啟可重試
        stores.failed = true;
        throw err;
      });
    return stores.loading;
  }

  function storePopup(s) {
    return supplyPopup('store', s, {
      srcUrl: stores.srcUrls[s.src] || null, generated: stores.generated,
      rule: '只收離路線 300 m 內（偏遠路段放寬到 1 km）；'
    });
  }

  function refreshStores() {
    if (stores.layer) stores.layer.clearLayers();
    if (!stores.on || !stores.list) {
      if (stores.layer && map.hasLayer(stores.layer)) map.removeLayer(stores.layer);
      return;
    }
    if (!stores.layer) {
      stores.layer = L.markerClusterGroup({
        showCoverageOnHover: false, maxClusterRadius: 45, disableClusteringAtZoom: FUEL_MIN_CLUSTER_OFF, chunkedLoading: true,
        iconCreateFunction: function (c) {
          return L.divIcon({ className: 'store-cluster', html: el('span', { text: '店 ' + Number(c.getChildCount()) }), iconSize: [44, 44] });
        }
      });
    }
    var day = fuelDayFilter();
    var list = stores.list.filter(function (s) { return !day || s.day === day; }).map(function (s) {
      var m = L.marker([s.lat, s.lng], { icon: storeIcon(s), title: s.name, alt: '超商：' + s.name, keyboard: true });
      m.bindPopup(function () { return storePopup(s); }, { maxWidth: 300, minWidth: 220 });
      return m;
    });
    stores.layer.addLayers(list);
    if (!map.hasLayer(stores.layer)) map.addLayer(stores.layer);
    $('stores-status').classList.remove('err');
    $('stores-status').textContent = '顯示 ' + list.length + ' 間超商' + (day ? '（' + fmtMonthDay(day) + ' 沿線）' : '（全程沿線）');
  }
  // 換天、清除路線時呼叫；超商圖層出錯不影響路線、加油站與紀錄
  function safeRefreshStores() {
    try { refreshStores(); } catch (e) { console.warn('超商圖層更新失敗：', e && e.message); }
  }

  function setStores(on, opts) {
    stores.on = !!on;
    if (!(opts && opts.noSave)) {
      try { localStorage.setItem(STORES_KEY, stores.on ? '1' : '0'); } catch (e) { /* 忽略 */ }
    }
    $('filter-stores').checked = stores.on;
    if (!stores.on) { safeRefreshStores(); $('stores-status').textContent = ''; return; }
    loadStores().then(safeRefreshStores).catch(function (err) {
      if (!stores.on) return;
      $('stores-status').classList.add('err');
      $('stores-status').textContent = '超商資料載入失敗（' + (err && err.message ? err.message : '未知錯誤') + '），其他功能不受影響，可稍後再勾選一次重試。';
      toast('超商資料載入失敗', 4000, 'err');
    });
  }
  $('filter-stores').addEventListener('change', function (e) { setStores(e.target.checked); });

  // ===== v17 補給空檔（data/supply.json）：每日卡片警示卡＋地圖「最後加油」標記＋加油站區塊的空檔清單 =====
  var supply = { data: null, loading: null, failed: false, layer: null, markers: {} };
  var SUPPLY_LEVELS = { danger: '重要', warn: '注意' };

  function loadSupply() {
    if (supply.data) return Promise.resolve(supply.data);
    if (supply.loading) return supply.loading;
    supply.failed = false;
    supply.loading = fetch('data/supply.json', { cache: 'no-cache' })
      .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
      .then(function (data) {
        if (!data || typeof data !== 'object') throw new Error('格式不正確');
        function num(n) { return isFiniteNum(n) && n >= 0 ? n : null; }
        var alerts = (Array.isArray(data.alerts) ? data.alerts : []).slice(0, 100).filter(function (a) {
          return a && validDate(a.day) && validLat(a.lat) && validLng(a.lng) && fuelStr(a.title, 80);
        }).map(function (a, i) {
          return {
            id: typeof a.id === 'string' && ID_RE.test(a.id) ? a.id : 'alert-' + i,
            day: a.day, title: fuelStr(a.title, 80), level: a.level === 'danger' ? 'danger' : 'warn',
            lastKm: num(a.lastKm), nextKm: num(a.nextKm), gapKm: num(a.gapKm), lat: a.lat, lng: a.lng,
            lines: (Array.isArray(a.lines) ? a.lines : []).slice(0, 12).map(function (t) { return fuelStr(t, 300); }).filter(Boolean)
          };
        });
        var gaps = (Array.isArray(data.gaps) ? data.gaps : []).slice(0, 500).filter(function (g) {
          return g && validDate(g.day) && (g.kind === 'fuel' || g.kind === 'store') && num(g.gapKm) !== null;
        }).map(function (g) {
          return {
            day: g.day, kind: g.kind, gapKm: g.gapKm,
            fromName: fuelStr(g.fromName, 60) || '—', fromKm: num(g.fromKm),
            toName: fuelStr(g.toName, 60) || '—', toKm: num(g.toKm)
          };
        });
        supply.data = { alerts: alerts, gaps: gaps };
        return supply.data;
      })
      .catch(function (err) { supply.loading = null; supply.failed = true; throw err; });
    return supply.loading;
  }

  function fmtGapKm(km) { return Math.round(km) + ' km'; }
  function supplyAlerts(date) {
    return supply.data ? supply.data.alerts.filter(function (a) { return a.day === date; }) : [];
  }
  // 沒加油站 ≥ 20 km 的段、沒有連鎖超商的段（照里程排序，加油站在前）
  function supplyGaps(date) {
    if (!supply.data) return [];
    return supply.data.gaps.filter(function (g) {
      return g.day === date && (g.kind === 'store' || g.gapKm >= 20);
    }).sort(function (a, b) {
      return a.kind === b.kind ? (a.fromKm || 0) - (b.fromKm || 0) : (a.kind === 'fuel' ? -1 : 1);
    });
  }
  function alertGapText(a) {
    if (a.lastKm !== null && a.nextKm !== null) {
      return '當天約第 ' + Math.round(a.lastKm) + ' → ' + Math.round(a.nextKm) + ' km' + (a.gapKm !== null ? '，約 ' + fmtGapKm(a.gapKm) + ' 要先想好在哪加油' : '');
    }
    return a.gapKm !== null ? '約 ' + fmtGapKm(a.gapKm) + ' 要先想好在哪加油' : '';
  }

  // 地圖標記：膠囊「! 最後加油」，尖角指在座標上（錨點在下緣中央，不蓋住加油站的「油」）
  function alertIcon(a) {
    var html = el('span', { className: 'sa-mark' }, [el('b', { 'aria-hidden': 'true', text: '!' }), '最後加油']);
    return L.divIcon({ className: 'supply-alert sa-' + a.level, html: html, iconSize: [104, 44], iconAnchor: [52, 44], popupAnchor: [0, -40] });
  }
  function alertPopup(a) {
    var box = el('div', { className: 'popup popup-alert sa-' + a.level });
    box.appendChild(el('p', { className: 'tag' }, [
      el('span', { text: '補給警示・' + SUPPLY_LEVELS[a.level] }),
      el('span', { text: fmtMonthDay(a.day) })
    ]));
    box.appendChild(el('h3', { text: a.title }));
    var gap = alertGapText(a);
    if (gap) box.appendChild(el('p', { className: 'pop-alert-gap', text: gap }));
    if (a.lines.length) {
      var ul = el('ul', { className: 'pop-alert-lines' });
      a.lines.forEach(function (t) { ul.appendChild(el('li', { text: t })); });
      box.appendChild(ul);
    }
    box.appendChild(el('div', { className: 'nav-block' }, [el('a', {
      className: 'btn btn-primary btn-nav', target: '_blank', rel: 'noopener noreferrer', text: '導航到這裡（機車）',
      href: nextStopUrl(a), 'aria-label': '用 Google 地圖導航到「' + a.title + '」標記處（機車）'
    })]));
    return box;
  }

  function syncSupplyMarkers() {
    if (supply.layer) supply.layer.clearLayers();
    supply.markers = {};
    if (!fuel.on || !supply.data) return;
    if (!supply.layer) supply.layer = L.layerGroup().addTo(map);
    var day = fuelDayFilter();
    supply.data.alerts.forEach(function (a) {
      if (day && a.day !== day) return;
      var m = L.marker([a.lat, a.lng], { icon: alertIcon(a), title: a.title, alt: '補給警示：' + a.title, keyboard: true, zIndexOffset: 900 });
      m.bindPopup(function () { return alertPopup(a); }, { maxWidth: 320, minWidth: 240 });
      supply.markers[a.id] = m;
      supply.layer.addLayer(m);
    });
  }

  // 卡片「在地圖上看」：收合面板、飛過去開 popup（加油站關著時開獨立 popup，不偷開圖層）
  function focusSupplyAlert(a) {
    if (HU.tracking && HU.follow) navPause();
    setSheetCollapsed(true);
    map.setView([a.lat, a.lng], Math.max(map.getZoom(), 13), { animate: false });
    var m = supply.markers[a.id];
    if (m && supply.layer && supply.layer.hasLayer(m)) { m.openPopup(); return; }
    L.popup({ maxWidth: 320, minWidth: 240 }).setLatLng([a.lat, a.lng]).setContent(alertPopup(a)).openOn(map);
  }

  // 每日卡片的警示卡：放在加油站區塊上方；當天沒有警示就整塊隱藏
  function supplyAlertBlock(d) {
    var box = el('section', { className: 'dc-alerts', 'aria-label': '補給警示' });
    box._day = d;
    fillSupplyAlertBlock(box);
    if (!supply.data && !supply.loading) loadSupply().then(syncSupplyCard, function () { /* 載入失敗：卡片不顯示警示，其他照常 */ });
    return box;
  }
  function fillSupplyAlertBlock(box) {
    var d = box._day;
    box.textContent = '';
    var list = d && d.date ? supplyAlerts(d.date) : [];
    box.hidden = !list.length;
    list.forEach(function (a) {
      var card = el('article', { className: 'dc-alert dc-alert-' + a.level, 'aria-label': '補給警示：' + a.title });
      card.appendChild(el('p', { className: 'dc-alert-head' }, [
        el('span', { className: 'dc-alert-lvl', text: SUPPLY_LEVELS[a.level] }),
        el('span', { className: 'dc-alert-title', text: a.title })
      ]));
      var gap = alertGapText(a);
      if (gap) card.appendChild(el('p', { className: 'dc-alert-gap', text: gap }));
      if (a.lines.length) {
        var ul = el('ul');
        a.lines.forEach(function (t) { ul.appendChild(el('li', { text: t })); });
        card.appendChild(ul);
      }
      card.appendChild(el('button', { type: 'button', className: 'btn btn-small dc-alert-go', text: '在地圖上看',
        'aria-label': '在地圖上看：' + a.title, onclick: function () { focusSupplyAlert(a); } }));
      box.appendChild(card);
    });
  }
  function syncSupplyCard() {
    var box = document.querySelector('.dc-alerts');
    if (box) fillSupplyAlertBlock(box);
    syncFuelCard(); // 加油站區塊的空檔清單
  }

  // ===== 順路推薦：景點／美食（data/pois.json，同源靜態檔）=====
  // 只是參考圖層：不改路線、不讀寫「我的紀錄」（KEYS.*）；偏好只存在 travelmap.poiLayers。
  // 天數跟著路線面板選的天走（與加油站同一個 fuelDayFilter）。
  var POI_KEY = 'travelmap.poiLayers';
  var POI_CATS = { spot: '景點', food: '美食' };
  var POI_TOP = 3;           // 卡片每類先列幾筆，其餘收進「其他 N 個」
  var POI_MAX = 2000;
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var poi = { list: null, loading: null, failed: false, generated: '', layer: null, markers: {}, spot: true, food: true, hideDetour: false };
  (function () {
    var s = readJSON(POI_KEY);
    if (!s || typeof s !== 'object') return;
    ['spot', 'food', 'hideDetour'].forEach(function (k) { if (typeof s[k] === 'boolean') poi[k] = s[k]; });
  })();
  function savePoiPrefs() { writeJSON(POI_KEY, { spot: poi.spot, food: poi.food, hideDetour: poi.hideDetour }); }

  function poiUrl(u) { var s = safeUrl(u); return s && s.length <= 500 ? s : ''; }
  // Google 地圖連結：先過 safeUrl，再限定主機是 google.com（或其子網域）
  function gmapsUrl(p) {
    var s = poiUrl(p.gmaps);
    if (s) {
      var h = new URL(s).hostname;
      if (h === 'google.com' || /\.google\.com$/.test(h)) return s;
    }
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(p.lat.toFixed(6) + ',' + p.lng.toFixed(6));
  }
  function urlHost(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } }

  function normalizePois(data) {
    var list = data && Array.isArray(data.pois) ? data.pois : null;
    if (!list) throw new Error('格式不正確');
    var seen = Object.create(null);
    return list.slice(0, POI_MAX).filter(function (p) {
      return p && typeof p === 'object' && Object.prototype.hasOwnProperty.call(POI_CATS, p.cat) &&
        validLat(p.lat) && validLng(p.lng) && validDate(p.date) && fuelStr(p.name, 100);
    }).map(function (p, i) {
      var id = typeof p.id === 'string' && ID_RE.test(p.id) && !seen[p.id] ? p.id : 'poi-' + i;
      seen[id] = true;
      return {
        id: id, cat: p.cat, date: p.date, name: fuelStr(p.name, 100), town: fuelStr(p.town, 30),
        address: fuelStr(p.address, 150), lat: p.lat, lng: p.lng,
        hours: fuelStr(p.hours, 150), hoursSrc: poiUrl(p.hoursSrc), closed: fuelStr(p.closed, 60),
        closedOnDay: p.closedOnDay === true, detour: p.detour === true,
        why: fuelStr(p.why, 200), source: poiUrl(p.source), gmaps: fuelStr(p.gmaps, 500),
        confidence: ['高', '中', '低'].indexOf(p.confidence) >= 0 ? p.confidence : '',
        offKm: isFiniteNum(p.routeKm) && p.routeKm >= 0 ? p.routeKm : null,
        // 2026-12-11 查核紀錄：日期、來源網址（同樣過 poiUrl）、說明
        checkedAt: validDate(p.checkedAt) ? p.checkedAt : '', checkSrc: poiUrl(p.checkSrc), checkNote: fuelStr(p.checkNote, 150)
      };
    });
  }

  function loadPois() {
    if (poi.list) return Promise.resolve(poi.list);
    if (poi.loading) return poi.loading;
    poi.failed = false;
    poi.loading = fetch('data/pois.json', { cache: 'no-cache' })
      .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
      .then(function (data) {
        poi.list = normalizePois(data);
        poi.generated = validDate(data.generated) ? data.generated : '';
        return poi.list;
      })
      .catch(function (err) { poi.loading = null; poi.failed = true; throw err; }); // 下次可重試
    return poi.loading;
  }

  function hoursUnknown(p) { return !p.hours || p.hours === '未查證' || p.hours.indexOf('查不到') === 0; }
  function fmtOffKm(km) { return (Math.round(km * 10) / 10) + ' km'; }

  // 沿當天路線約第幾 km（與加油站同一把尺；只讀 currentRoute，結果快取在該天物件上、不寫回路線）
  function poiDayKm(p) {
    if (!currentRoute) return null;
    var d = null;
    currentRoute.days.forEach(function (x) { if (!d && x.date === p.date) d = x; });
    if (!d) return null;
    if (!d._poiKm) Object.defineProperty(d, '_poiKm', { value: Object.create(null), enumerable: false });
    if (!(p.id in d._poiKm)) {
      var info = dayInfo(d);
      d._poiKm[p.id] = info.total > 0 ? projectOnPath(info, [p.lat, p.lng]).along / info.total * dayKm(d) : null;
    }
    return d._poiKm[p.id];
  }

  // 狀態標籤（文字，不用色點）；popup 已有醒目的營業時間列，long 時不重複「未查證／未確認」、也不重複「當天公休」。
  // 樣式：真正要注意（當天公休）＝黃底；次要提示（需繞路、未查證）＝左側色塊
  function poiTags(p, long) {
    var out = [];
    function tag(text, kind) { out.push(el('span', { className: 'pk-tag' + (kind ? ' ' + kind : ''), text: text })); }
    if (p.closedOnDay && !long) tag('當天公休', 'warn');
    if (p.detour) tag('需繞路' + (p.offKm !== null ? '，離路線 ' + fmtOffKm(p.offKm) : ''), 'side');
    if (!long && hoursUnknown(p)) tag('營業時間未查證', 'side');
    else if (!long && hoursUnconfirmed(p.hours)) tag('營業時間未確認', 'side');
    if (p.confidence === '低') tag('可信度低，出發前再確認', 'side');
    return out;
  }

  // 標記圖示：景點＝山形、美食＝碗（inline SVG，以 createElementNS 建立，不用 HTML 字串）
  function poiGlyph(cat) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    (cat === 'spot'
      ? ['M2.5 19 9 8.5l3.6 5.6 2.4-3.4 6.5 8.3z']
      : ['M3.5 11.5h17a8.5 8 0 0 1-17 0z', 'M13.5 3.5 10.8 9', 'M18.5 4.5 14.5 9']
    ).forEach(function (d) {
      var path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    });
    return svg;
  }
  function poiIcon(p) {
    var cls = 'poi poi-' + p.cat + (p.detour ? ' poi-detour' : '') + (p.closedOnDay ? ' poi-closed' : '');
    return L.divIcon({ className: cls, html: el('span', null, [poiGlyph(p.cat)]), iconSize: [44, 44], iconAnchor: [22, 22], popupAnchor: [0, -14] });
  }

  function poiPopup(p) {
    var box = el('div', { className: 'popup popup-poi' });
    box.appendChild(el('p', { className: 'tag' }, [
      el('span', { text: '順路' + POI_CATS[p.cat] }),
      p.town ? el('span', { text: p.town }) : null,
      el('span', { text: fmtMonthDay(p.date) })
    ]));
    box.appendChild(el('h3', { text: p.name }));
    if (p.why) box.appendChild(el('p', { className: 'pop-sum', text: p.why }));
    // 營業時間單獨一列：當天公休＝整塊黃底；未查證、未確認＝左側色塊。「營業時間未確認…」照原文顯示
    var closedLine = p.closedOnDay ? el('p', { className: 'pop-closed', text: '當天公休' + (p.closed ? '（' + p.closed + '）' : '') }) : null;
    var hoursKind = p.closedOnDay ? 'closed' : (hoursUnknown(p) || hoursUnconfirmed(p.hours)) ? 'side' : '';
    box.appendChild(popHours(hoursUnknown(p) ? '未查證（找不到官方來源，請以現場為準）' : p.hours, hoursKind, [closedLine]));
    var tags = poiTags(p, true);
    if (tags.length) box.appendChild(el('p', { className: 'badges' }, tags));
    var dl = el('dl');
    function row(k, v) { dl.appendChild(el('dt', { text: k })); dl.appendChild(el('dd', { text: v })); }
    if (p.closed && !p.closedOnDay) row('公休', p.closed);
    if (p.address) row('地址', p.address);
    var km = poiDayKm(p);
    if (km !== null) row('路線位置', '當天約第 ' + Math.round(km) + ' km');
    if (p.offKm !== null) row('離路線', '約 ' + fmtOffKm(p.offKm));
    if (dl.childNodes.length) box.appendChild(dl);
    var src = el('p', { className: 'src' });
    function srcLink(label, u) {
      var host = u && urlHost(u);
      if (!host) return;
      if (src.childNodes.length) src.appendChild(document.createTextNode('；'));
      src.appendChild(document.createTextNode(label));
      src.appendChild(el('a', { href: u, target: '_blank', rel: 'noopener noreferrer nofollow', text: host }));
    }
    srcLink('推薦來源：', p.source);
    srcLink('營業時間：', p.hoursSrc);
    src.appendChild(document.createTextNode((src.childNodes.length ? '。' : '') + '參考用，不影響路線' + (poi.generated ? '（' + poi.generated + ' 整理）' : '') + '。'));
    box.appendChild(src);
    // 查核紀錄：「查核 2026-12-11：說明（來源連結）」；來源網址已過 poiUrl
    if (p.checkedAt || p.checkNote) {
      var chk = el('p', { className: 'src src-check' }, [
        '查核' + (p.checkedAt ? ' ' + p.checkedAt : '') + (p.checkNote ? '：' + p.checkNote : '')
      ]);
      var cl = hostLink(p.checkSrc);
      if (cl) chk.append('（', cl, '）');
      box.appendChild(chk);
    }
    // Google 地圖降為文字連結；整列寬「導航」放最底
    box.appendChild(el('p', { className: 'pop-links' }, [
      el('a', { className: 'text-link', href: gmapsUrl(p), target: '_blank', rel: 'noopener noreferrer', text: '在 Google 地圖查看' })
    ]));
    box.appendChild(navBlock(p.lat, p.lng));
    return box;
  }

  function poiShown(p, day) {
    return poi[p.cat] && !(poi.hideDetour && p.detour) && (!day || p.date === day);
  }

  function setPoiStatus(day, counts, hiddenN) {
    var s = $('poi-status');
    s.classList.toggle('err', !!(poi.failed && (poi.spot || poi.food)));
    if (!(poi.spot || poi.food)) { s.textContent = ''; return; }
    if (!poi.list) { s.textContent = poi.failed ? '順路推薦資料載入失敗，其他功能不受影響；可稍後再勾選一次重試。' : '順路推薦載入中…'; return; }
    var parts = [];
    if (poi.spot) parts.push('景點 ' + counts.spot);
    if (poi.food) parts.push('美食 ' + counts.food);
    s.textContent = (day ? fmtMonthDay(day) + ' 沿線' : '全程') + '：' + parts.join('、') +
      (hiddenN ? '（已隱藏 ' + hiddenN + ' 個需繞路）' : '') + '。天數跟著路線面板選的天走。';
  }

  function refreshPois() {
    if (poi.layer) poi.layer.clearLayers();
    poi.markers = {};
    syncPicksCard();
    var day = fuelDayFilter();
    if (!(poi.spot || poi.food) || !poi.list) {
      if (poi.layer && map.hasLayer(poi.layer)) map.removeLayer(poi.layer);
      setPoiStatus(day);
      return;
    }
    if (!poi.layer) {
      poi.layer = L.markerClusterGroup({
        showCoverageOnHover: false, maxClusterRadius: 40, disableClusteringAtZoom: FUEL_MIN_CLUSTER_OFF,
        iconCreateFunction: function (c) {
          return L.divIcon({ className: 'poi-cluster', html: el('span', { text: String(c.getChildCount()) }), iconSize: [44, 44] });
        }
      });
    }
    var counts = { spot: 0, food: 0 }, hiddenN = 0;
    var markers = poi.list.filter(function (p) {
      if (poi[p.cat] && poi.hideDetour && p.detour && (!day || p.date === day)) hiddenN++;
      return poiShown(p, day);
    }).map(function (p) {
      counts[p.cat]++;
      var m = L.marker([p.lat, p.lng], { icon: poiIcon(p), title: p.name, alt: '順路' + POI_CATS[p.cat] + '：' + p.name, keyboard: true });
      m.bindPopup(function () { return poiPopup(p); }, { maxWidth: 300, minWidth: 220 });
      poi.markers[p.id] = m;
      return m;
    });
    poi.layer.addLayers(markers);
    if (!map.hasLayer(poi.layer)) map.addLayer(poi.layer);
    setPoiStatus(day, counts, hiddenN);
  }
  // 換天、清除路線時呼叫；推薦圖層出錯不影響路線、加油站與紀錄
  function safeRefreshPois() {
    try { refreshPois(); } catch (e) { console.warn('順路推薦更新失敗：', e && e.message); }
  }

  function syncPois(fromUser) {
    $('filter-spot').checked = poi.spot;
    $('filter-food').checked = poi.food;
    $('filter-hide-detour').checked = poi.hideDetour;
    if ((poi.spot || poi.food) && !poi.list) {
      loadPois().then(safeRefreshPois).catch(function () {
        safeRefreshPois();
        if (fromUser) toast('順路推薦資料載入失敗', 4000, 'err');
      });
    }
    safeRefreshPois();
  }
  function setPoiLayer(key, on) {
    poi[key] = !!on;
    savePoiPrefs();
    syncPois(true);
  }
  $('filter-spot').addEventListener('change', function (e) { setPoiLayer('spot', e.target.checked); });
  $('filter-food').addEventListener('change', function (e) { setPoiLayer('food', e.target.checked); });
  $('filter-hide-detour').addEventListener('change', function (e) { setPoiLayer('hideDetour', e.target.checked); });

  // 點清單列：暫停導航跟隨（同手動拖動地圖）、收合面板、飛到該點並開 popup。
  // 該類圖層關著時沒有標記，改開一個獨立 popup，不偷偷打開圖層。
  function focusPoi(p) {
    if (HU.tracking && HU.follow) navPause();
    setSheetCollapsed(true);
    map.setView([p.lat, p.lng], Math.max(map.getZoom(), 15), { animate: false });
    var m = poi.markers[p.id];
    if (m && poi.layer && map.hasLayer(poi.layer) && poi.layer.hasLayer(m)) {
      poi.layer.zoomToShowLayer(m, function () { m.openPopup(); });
    } else {
      L.popup({ maxWidth: 300, minWidth: 220 })
        .setLatLng([p.lat, p.lng]).setContent(poiPopup(p)).openOn(map);
    }
  }

  // ===== 所有 popup（景點、美食、加油站、路線節點、我的紀錄、清單開的）共用：窄螢幕避開浮動元件 =====
  // 開 popup 後才量（轉向、縮放鈕、進度列是否顯示、面板收合都算得到），設好邊距再重新排版＋平移：
  //   上緣：右上角縮放鈕（+ −）、備份提醒列的下緣；
  //   下緣：今日進度浮動列（「今天 … 導航」）、收合的面板標題列、底部分頁列的上緣。
  // Leaflet 1.9.4 只有 autoPanPaddingTopLeft／BottomRight（沒有 TopRight），TopLeft 的 y 管整條上緣、BottomRight 的 y 管整條下緣。
  // popup 太高放不下：設 maxHeight（Leaflet 會加 .leaflet-popup-scrolled，內容可捲動），整個 popup 不超過可用高度。
  // 桌機（> 600px）：清回 Leaflet 預設（autoPanPadding [5, 5]、不限高），行為不變。
  var POPUP_NARROW = '(max-width: 600px)';
  function visibleRect(node) {
    if (!node || node.hidden) return null;
    var r = node.getBoundingClientRect();
    return (r.width && r.height) ? r : null;
  }
  function popupSafeArea() {
    var c = map.getContainer(), mr = c.getBoundingClientRect(), gap = 8;
    var top = 5, bottom = 5;
    [c.querySelector('.leaflet-control-zoom'), $('banner')].forEach(function (n) {
      var r = visibleRect(n);
      if (r && r.top < mr.top + mr.height / 2) top = Math.max(top, Math.round(r.bottom - mr.top) + gap);
    });
    function addBottom(n) {
      var r = visibleRect(n);
      if (r && r.bottom > mr.top + mr.height / 2) bottom = Math.max(bottom, Math.round(mr.bottom - r.top) + gap);
    }
    addBottom($('progress'));
    addBottom(document.querySelector('.bottombar'));
    // 面板：收合時只剩標題列，一定避開；展開時（佔大半畫面）只有避開後仍留得下 240px 才避開，否則 popup 會被擠到沒地方放
    var sh = $('sheet'), sr = visibleRect(sh);
    if (sr && sr.bottom > mr.top + mr.height / 2) {
      var sb = Math.round(mr.bottom - sr.top) + gap;
      if (sh.classList.contains('collapsed') || mr.height - top - Math.max(bottom, sb) >= 240) bottom = Math.max(bottom, sb);
    }
    return { top: top, bottom: bottom, avail: Math.round(mr.height) - top - bottom };
  }
  map.on('popupopen', function (e) {
    var pp = e.popup, o = pp.options;
    if (!window.matchMedia || !window.matchMedia(POPUP_NARROW).matches) {
      if (!pp._hmNarrow) return;                    // 從沒在窄螢幕調過：完全不碰
      pp._hmNarrow = false;                         // 曾在窄螢幕開過（之後轉橫／放寬）：清回預設
      o.autoPanPaddingTopLeft = o.autoPanPaddingBottomRight = null;
      o.maxHeight = null;
      pp.update();
      return;
    }
    var a = popupSafeArea(), box = pp.getElement();
    var content = box && box.querySelector('.leaflet-popup-content');
    // popup 外框、內距、下方尖角佔的高度（不含內容）；先清掉上次的限高再量
    var extra = 60;
    if (content) {
      content.style.height = '';
      extra = Math.max(0, box.offsetHeight - content.offsetHeight);
    }
    pp._hmNarrow = true;
    o.autoPanPaddingTopLeft = L.point(5, a.top);
    o.autoPanPaddingBottomRight = L.point(5, a.bottom);
    o.maxHeight = Math.max(120, a.avail - extra - 4);
    pp.update(); // 重新排版（套用 maxHeight）＋依新邊距重新平移（會停掉第一次的平移動畫）
  });

  function pickRow(p) {
    var km = poiDayKm(p), tags = poiTags(p, false);
    var btn = el('button', { type: 'button', className: 'pk-row' + (p.closedOnDay ? ' pk-closed' : ''), onclick: function () { focusPoi(p); } }, [
      el('span', { className: 'pk-name', text: p.name }),
      el('span', { className: 'pk-meta' }, [
        p.town ? el('span', { text: p.town }) : null,
        km !== null ? el('span', { text: '約第 ' + Math.round(km) + ' km' }) : null
      ]),
      tags.length ? el('span', { className: 'pk-tags' }, tags) : null
    ]);
    return el('li', null, [btn]);
  }

  // 每日卡片「順路推薦」：放在注意事項之後、台三線區塊之前（「導航到下一站」v15 起貼在卡片底部）；只更新這個區塊
  function picksBlock(d) {
    var box = el('section', { className: 'dc-picks', 'aria-label': '順路推薦（參考）' });
    box._day = d;
    fillPicksBlock(box);
    if (!poi.list && !poi.loading) loadPois().then(syncPicksCard, syncPicksCard);
    return box;
  }
  function fillPicksBlock(box) {
    var d = box._day;
    var openCats = {};
    box.querySelectorAll('details[open]').forEach(function (x) { openCats[x.getAttribute('data-cat')] = true; });
    box.textContent = '';
    var head = el('h4', { className: 'pk-head' }, [el('span', { text: '順路推薦' })]);
    box.appendChild(head);
    if (!poi.list) {
      box.hidden = false;
      box.appendChild(el('p', { className: 'pk-note muted small', text: poi.failed ? '順路推薦資料暫時無法讀取。' : '順路推薦載入中…' }));
      return;
    }
    var all = poi.list.filter(function (p) { return p.date === d.date; });
    box.hidden = !all.length;
    if (!all.length) return;
    var shown = all.filter(function (p) { return !(poi.hideDetour && p.detour); });
    var hiddenN = all.length - shown.length;
    function along(p) { var k = poiDayKm(p); return k === null ? Infinity : k; }
    shown.sort(function (a, b) { return along(a) - along(b); });
    var counts = [];
    Object.keys(POI_CATS).forEach(function (cat) {
      var items = shown.filter(function (p) { return p.cat === cat; });
      if (!items.length) return;
      counts.push(POI_CATS[cat] + ' ' + items.length);
      var sec = el('div', { className: 'pk-group pk-group-' + cat });
      sec.appendChild(el('h5', { className: 'pk-cat', text: POI_CATS[cat] }));
      var ul = el('ul', { className: 'pk-list' });
      items.slice(0, POI_TOP).forEach(function (p) { ul.appendChild(pickRow(p)); });
      sec.appendChild(ul);
      if (items.length > POI_TOP) {
        var more = el('details', { className: 'pk-more', 'data-cat': cat }, [el('summary', { text: '其他 ' + (items.length - POI_TOP) + ' 個' + POI_CATS[cat] })]);
        var ul2 = el('ul', { className: 'pk-list' });
        items.slice(POI_TOP).forEach(function (p) { ul2.appendChild(pickRow(p)); });
        more.appendChild(ul2);
        if (openCats[cat]) more.open = true;
        sec.appendChild(more);
      }
      box.appendChild(sec);
    });
    if (counts.length) head.appendChild(el('span', { className: 'pk-count', text: counts.join('、') }));
    box.appendChild(el('p', { className: 'pk-note muted small', text:
      (hiddenN ? '已隱藏 ' + hiddenN + ' 個需繞路的點。' : '') + '依沿路先後排序，只供參考，不改路線。' }));
  }
  function syncPicksCard() {
    var box = document.querySelector('.dc-picks');
    if (box) fillPicksBlock(box);
  }

  // ===== 浪漫台三線替代路線（12/14 參考用，預設關閉）=====
  // 資料：routes/taiwan-3-romantic-d1.json（同源靜態檔，第一次需要時才載入；不呼叫任何路線 API）。
  // 圖層放在自建 pane「alt3」（介於淡灰線與白外框之間），不進 overlayPane；關閉時連 pane 一起移除。
  var ALT3_FILE = 'routes/taiwan-3-romantic-d1.json';
  var ALT3_KEY = 'alt3On';
  var ALT3_Z = 405;        // 虛線：略高於實色路線（overlayPane 400），低於標記
  var ALT3_CASING_Z = 385; // 白外框：介於淡灰線（380）與主線白框（390）之間
  var ALT3_COLOR = cssVar('--alt3', '#e0480b');
  var ALT3_W = 3;
  var ALT3_DASH = '8 8';
  var ALT3_MAX_VIA = 9;
  var alt3 = { on: false, data: null, loading: null, layer: null, renderers: [] };
  try { alt3.on = localStorage.getItem(ALT3_KEY) === '1'; } catch (e) { /* 忽略 */ }

  function alt3Available() { return !!(currentRoute && currentRoute.isDefault); }

  function validateAlt3(d) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('格式不正確');
    if (d.baseDate !== ALT3_DATE) throw new Error('日期不符');
    ['distanceKm', 'rideMinutes'].forEach(function (k) { if (!isFiniteNum(d[k]) || d[k] < 0) throw new Error(k + ' 不正確'); });
    ['deltaKm', 'deltaMinutes'].forEach(function (k) { if (!isFiniteNum(d[k])) throw new Error(k + ' 不正確'); });
    var path = normPath(d.path, '台三線');
    if (!path) throw new Error('缺少 path');
    var via = Array.isArray(d.via) ? d.via.slice(0, ALT3_MAX_VIA).map(function (p, j) { return normPoint(p, '途經點 ' + (j + 1)); }) : [];
    var note = typeof d.note === 'string' ? d.note : '';
    var lead = (note.match(/^[^。\n]*。/) || [''])[0].slice(0, 120); // 只取第一句
    return {
      distanceKm: d.distanceKm, rideMinutes: d.rideMinutes, deltaKm: d.deltaKm, deltaMinutes: d.deltaMinutes,
      start: normPoint(d.start, '起點'), end: normPoint(d.end, '終點'), via: via, lead: lead, path: path
    };
  }

  function loadAlt3() {
    if (alt3.data) return Promise.resolve(alt3.data);
    if (alt3.loading) return alt3.loading;
    alt3.loading = fetch(ALT3_FILE, { cache: 'no-cache' })
      .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
      .then(function (d) { alt3.data = validateAlt3(d); return alt3.data; })
      .catch(function (err) { alt3.loading = null; throw err; }); // 下次可重試
    return alt3.loading;
  }

  // 兩層：白外框在 alt3Casing（385，壓在主線白框之下，分歧段才看得到）；
  // 虛線在 alt3（405，略高於主線 400、低於標記），與主線重疊的路段也看得出「這段兩條路線共用」。
  function alt3Pane(name, z) {
    if (!map.getPane(name)) {
      var pane = map.createPane(name);
      pane.style.zIndex = z;
      pane.style.pointerEvents = 'none';
    }
    var r = L.svg({ pane: name, padding: HU.wide ? 0.8 : 0.1 });
    alt3.renderers.push(r);
    return r;
  }
  function drawAlt3() {
    if (alt3.layer || !alt3.data) return;
    var line = alt3.data.path, common = { fill: false, interactive: false, lineJoin: 'round' };
    alt3.layer = L.layerGroup([
      L.polyline(line, Object.assign({ pane: 'alt3Casing', renderer: alt3Pane('alt3Casing', ALT3_CASING_Z), className: 'alt3-casing',
        color: CASING_COLOR, weight: ALT3_W + 4, opacity: 0.95, lineCap: 'round' }, common)),
      L.polyline(line, Object.assign({ pane: 'alt3', renderer: alt3Pane('alt3', ALT3_Z), className: 'alt3-line',
        color: ALT3_COLOR, weight: ALT3_W, opacity: 1, dashArray: ALT3_DASH, lineCap: 'butt' }, common))
    ]).addTo(map); // 不 fitBounds：開啟時地圖停在原處
  }

  // 關閉：線、SVG 與 pane 都移除，不留 DOM
  function removeAlt3() {
    if (alt3.layer) { map.removeLayer(alt3.layer); alt3.layer = null; }
    alt3.renderers.forEach(function (r) { if (map.hasLayer(r)) map.removeLayer(r); });
    alt3.renderers = [];
    ['alt3', 'alt3Casing'].forEach(function (name) {
      var pane = map.getPane(name);
      if (pane) { L.DomUtil.remove(pane); delete map._panes[name]; }
    });
  }

  function setAlt3(on) {
    alt3.on = !!on;
    try { localStorage.setItem(ALT3_KEY, alt3.on ? '1' : '0'); } catch (e) { /* 忽略 */ }
    syncAlt3();
  }

  // 依「開關＋目前路線是否為預設環島」同步圖層、篩選面板開關與 12/14 卡片
  function syncAlt3() {
    var avail = alt3Available();
    $('filter-alt3-wrap').hidden = !avail;
    $('filter-other').hidden = !avail;
    $('filter-alt3').checked = alt3.on;
    if (!(avail && alt3.on)) removeAlt3();
    else if (alt3.data) drawAlt3();
    else {
      loadAlt3().then(function () {
        if (alt3.on && alt3Available()) drawAlt3();
        syncAlt3Card();
      }).catch(function (err) {
        if (!alt3.on) return;
        toast('台三線替代路線載入失敗（' + (err && err.message ? err.message : '未知錯誤') + '）', 5000, 'err');
        setAlt3(false); // 開關還原
      });
    }
    syncAlt3Card();
  }

  function fmtKm1(km) { return (Math.round(km * 10) / 10) + ' km'; }
  function fmtHm(min) { var m = Math.round(min); return Math.floor(m / 60) + ' h ' + (m % 60) + ' m'; }
  function alt3Summary(d) {
    var dk = d.deltaKm, dm = d.deltaMinutes, delta;
    if (dk === 0 && Math.round(dm) === 0) delta = '與主線相同';
    else {
      var kmPart = (dk < 0 ? '少 ' : '多 ') + fmtKm1(Math.abs(dk));
      // 分鐘與里程同向時省略「多／少」，例：比主線多 8.2 km／15 分
      var minPart = ((dm < 0) === (dk < 0) ? '' : (dm < 0 ? '少 ' : '多 ')) + fmtMinutes(Math.abs(dm));
      delta = '比主線' + kmPart + '／' + minPart;
    }
    return '台三線替代：' + fmtKm1(d.distanceKm) + '、' + fmtHm(d.rideMinutes) + '（' + delta + '）';
  }
  function alt3NavUrl(d) {
    function ll(p) { return Number(p.lat).toFixed(6) + ',' + Number(p.lng).toFixed(6); }
    return 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(ll(d.end)) +
      (d.via.length ? '&waypoints=' + encodeURIComponent(d.via.map(ll).join('|')) : '') +
      '&travelmode=two-wheeler';
  }

  // 圖例：與地圖同樣的白底虛線小色條（SVG 以 DOM API 建立）
  function alt3Legend() {
    var NS = 'http://www.w3.org/2000/svg';
    function node(tag, attrs) {
      var n = document.createElementNS(NS, tag);
      Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
      return n;
    }
    var svg = node('svg', { width: '40', height: '14', viewBox: '0 0 40 14', 'aria-hidden': 'true', focusable: 'false' });
    svg.appendChild(node('rect', { 'class': 'lg-bg', x: '0', y: '0', width: '40', height: '14', rx: '3' }));
    svg.appendChild(node('line', { 'class': 'lg-casing', x1: '4', y1: '7', x2: '36', y2: '7', 'stroke-width': String(ALT3_W + 4), 'stroke-linecap': 'round' }));
    svg.appendChild(node('line', { 'class': 'lg-line', x1: '4', y1: '7', x2: '36', y2: '7', 'stroke-width': String(ALT3_W), 'stroke-dasharray': ALT3_DASH }));
    return el('p', { className: 'alt3-legend' }, [svg, '虛線＝台三線替代']);
  }

  // 12/14 卡片區塊：文字不論開關都顯示；圖例只在圖層真的畫出來時出現
  function alt3Block() {
    var box = el('section', { className: 'dc-alt', 'aria-label': '浪漫台三線替代路線（參考）' });
    box.appendChild(el('p', { className: 'dc-alt-sum', text: '台三線替代：讀取中…' }));
    var btn = el('button', { type: 'button', id: 'alt3-toggle', className: 'btn', onclick: function () { setAlt3(!alt3.on); } });
    var nav = el('a', { id: 'alt3-nav', className: 'btn', target: '_blank', rel: 'noopener', text: '導航台三線到台中', 'aria-disabled': 'true' });
    box.appendChild(el('div', { className: 'actions' }, [btn, nav]));
    fillAlt3Block(box);
    if (!alt3.data) {
      loadAlt3().then(syncAlt3Card).catch(function () {
        var s = box.querySelector('.dc-alt-sum');
        if (s) s.textContent = '台三線替代：資料暫時無法讀取';
      });
    }
    return box;
  }
  function fillAlt3Block(box) {
    var d = alt3.data;
    var btn = box.querySelector('#alt3-toggle'), nav = box.querySelector('#alt3-nav'), acts = box.querySelector('.actions');
    btn.textContent = alt3.on ? '隱藏台三線替代' : '顯示台三線替代';
    btn.setAttribute('aria-pressed', String(alt3.on));
    if (d) {
      // 括號內的差值整段不拆行（textContent 仍是完整一句）
      var sum = box.querySelector('.dc-alt-sum'), txt = alt3Summary(d), cut = txt.indexOf('（');
      sum.textContent = '';
      if (cut > 0) { sum.appendChild(document.createTextNode(txt.slice(0, cut))); sum.appendChild(el('span', { className: 'nowrap', text: txt.slice(cut) })); }
      else sum.textContent = txt;
      if (d.lead && !box.querySelector('.dc-alt-note')) box.insertBefore(el('p', { className: 'dc-alt-note muted small', text: d.lead }), acts);
      nav.href = alt3NavUrl(d);
      nav.removeAttribute('aria-disabled');
      nav.setAttribute('aria-label', '用 Google 地圖機車導航，沿台三線到台中（經 ' + d.via.map(function (p) { return p.name; }).join('、') + '）');
    }
    var lg = box.querySelector('.alt3-legend');
    var showLg = alt3.on && !!alt3.layer;
    if (showLg && !lg) box.insertBefore(alt3Legend(), acts);
    else if (!showLg && lg) lg.remove();
  }
  function syncAlt3Card() {
    var box = document.querySelector('.dc-alt');
    if (box) fillAlt3Block(box);
  }
  $('filter-alt3').addEventListener('change', function (e) { setAlt3(e.target.checked); });

  // ===== 啟動 =====
  if (fuel.on) setFuel(true, { noSave: true }); else $('filter-fuel').checked = false;
  if (stores.on) setStores(true, { noSave: true }); else $('filter-stores').checked = false;
  // 補給警示資料很小，開頁就讀（地圖標記跟著加油站開關；卡片不論開關都顯示）
  loadSupply().then(function () { syncSupplyMarkers(); syncSupplyCard(); })
    .catch(function (e) { console.warn('補給警示資料載入失敗：', e && e.message); });
  syncPois(false);
  buildFilterUI();
  renderNavSettings();
  updateBackupUI();
  refreshMarkers();
  loadPlaces().then(refreshMarkers);
  loadRouteIndex();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function (e) { console.warn('Service Worker 註冊失敗', e); });
    });
  }
})();
