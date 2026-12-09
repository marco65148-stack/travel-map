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
  var DAY_COLORS = ['#c0262d', '#0a58ca', '#157347', '#7a3fc2', '#a35200', '#0f7c86', '#b0306f', '#4d5b16'];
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
  var NAV_ORIENT_KEY = 'travelmap.navOrient'; // 導航模式：'head'（朝前）或 'north'（北朝上）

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

  function fmtDateTime(iso) {
    if (!iso) return '從未';
    var d = new Date(iso);
    if (isNaN(d)) return '從未';
    return d.toLocaleString('zh-TW', { hour12: false });
  }

  var toastTimer = null;
  function toast(msg, ms) {
    var t = $('toast');
    t.textContent = msg;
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
        toast('本機資料異常，已改讀備份（.bak）。建議立即匯出。', 6000);
        return bak;
      } catch (e2) {
        toast('本機資料異常且無法讀取備份，原始資料仍保留在瀏覽器中。', 6000);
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
    return el('div', { className: 'nav-block' }, [el('div', { className: 'nav-row' }, [link, sel]), hint]);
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
      iconSize: [40, 40], iconAnchor: [20, 20], popupAnchor: [0, -18]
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
    box.appendChild(el('p', { className: 'tag', text: CATEGORIES[item.category].label + (mine ? '・我的紀錄' : '・預置景點') }));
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
    if (name === 'data') updateBackupUI();
    $('sheet-title').focus();
  }
  function closePanel() {
    if (currentPanel === 'form') clearTempMarker();
    currentPanel = null;
    setSheetCollapsed(false);
    $('sheet').hidden = true;
    document.body.classList.remove('sheet-open');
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
    btn.title = sheetCollapsed ? '展開面板' : '收合面板';
    btn.firstElementChild.textContent = sheetCollapsed ? '▴' : '▾';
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
    $('d-count').textContent = '我的紀錄：' + records.length + ' 筆';
    $('d-last-export').textContent = '上次匯出：' + fmtDateTime(meta.lastExportAt);
    $('d-changes').textContent = '上次匯出後的變更：' + meta.changesSinceExport + ' 筆';
    var pe = $('d-persist');
    if (navigator.storage && navigator.storage.persisted) {
      navigator.storage.persisted().then(function (p) {
        pe.textContent = p ? '儲存保護：已啟用（瀏覽器不會自動清除）' : '儲存保護：未啟用（空間不足時瀏覽器可能清除資料）';
      }).catch(function () { pe.textContent = '儲存保護：無法確認'; });
    } else {
      pe.textContent = '儲存保護：此瀏覽器不支援';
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
  var HU = { mode: 'head', rot: 0, bearing: null, anchor: null, follow: false, tracking: false, src: '',
    lastMoveT: 0, cmp: null, cmpT: 0, cmpOn: false, last: null, wide: false, auto: false };
  var TRK = { on: false, id: null };
  try { if (localStorage.getItem(NAV_ORIENT_KEY) === 'north') HU.mode = 'north'; } catch (e) { /* 忽略 */ }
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
    if (cluster.options && 'removeOutsideVisibleBounds' in cluster.options) {
      if (on) { cluster._rovb = cluster.options.removeOutsideVisibleBounds; cluster.options.removeOutsideVisibleBounds = false; }
      else if (cluster._rovb !== undefined) cluster.options.removeOutsideVisibleBounds = cluster._rovb;
    }
    map.fire('moveend');
  }
  function applyRot(deg, instant) {
    var pane = map.getPanes().mapPane, c = map.getContainer(), s = map.getSize();
    HU.rot = HU.rot + difDeg(HU.rot, deg);
    pane.style.transformOrigin = (s.x / 2) + 'px ' + (s.y / 2) + 'px';
    pane.style.transition = instant ? 'none' : 'rotate .6s ease-out';
    pane.style.rotate = (-HU.rot) + 'deg';
    c.style.setProperty('--hu', HU.rot + 'deg');
    c.classList.toggle('hu-rot', isTurned(HU.rot));
    setWide(isTurned(HU.rot) || rotOn());
    navUI();
  }
  map.on('resize', function () {
    var s = map.getSize();
    map.getPanes().mapPane.style.transformOrigin = (s.x / 2) + 'px ' + (s.y / 2) + 'px';
  });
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
    var show = HU.bearing !== null && (Date.now() - HU.lastMoveT < 60000 || HU.cmpOn);
    c.style.display = show ? '' : 'none';
    if (show) c.style.transform = 'rotate(' + HU.bearing + 'deg)';
  }
  function meDotSet(ll, acc) {
    if (!ME.mk) {
      ME.mk = L.marker(ll, { pane: 'meP', interactive: false, keyboard: false, icon: L.divIcon({
        className: 'me41-wrap', iconSize: [56, 56], iconAnchor: [28, 28],
        html: '<div class="me41"><i class="pl"></i><b class="cone" style="display:none"></b><i class="dt"></i></div>'
      }) }).addTo(map);
      ME.acc = L.circle(ll, { pane: 'meAccP', radius: acc || 0, color: '#1a73e8', weight: 1.5, opacity: 0.7,
        fillColor: '#1a73e8', fillOpacity: 0.12, interactive: false }).addTo(map);
    } else {
      ME.mk.setLatLng(ll);
      ME.acc.setLatLng(ll).setRadius(acc || 0);
    }
    cone();
  }
  function meDotClear() {
    if (ME.mk) { map.removeLayer(ME.mk); map.removeLayer(ME.acc); ME.mk = ME.acc = null; }
  }

  // 餵 GPS：GPS heading（速度 ≥ 1.5 m/s）或前後定位點算行進方向；低速／靜止不轉
  function feed(p) {
    var ll = [p.coords.latitude, p.coords.longitude], acc = p.coords.accuracy || 0;
    var sp = p.coords.speed, hd = p.coords.heading, t = Date.now();
    HU.tracking = true; HU.last = ll;
    if (!HU.anchor) HU.anchor = ll;
    var d = distM(HU.anchor, ll), th = Math.max(12, Math.min(acc, 40) * 0.6);
    if (hd !== null && hd !== undefined && !isNaN(hd) && sp !== null && sp !== undefined && sp >= 1.5) {
      HU.lastMoveT = t; setBearing(hd, 'gps-heading');
      if (d >= th) HU.anchor = ll;
    } else if (d >= th) {
      HU.lastMoveT = t; setBearing(bearingDeg(HU.anchor, ll), 'gps-course'); HU.anchor = ll;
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
    applyRot(0, true);
    meDotClear();
    setLocBtn('off');
    navUI();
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

  // 裝置方位（羅盤）：只在靜止／低速時輔助；iOS 需在使用者點按時要求權限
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
    if (now - HU.lastMoveT > 5000 && HU.tracking && (HU.bearing === null || Math.abs(difDeg(HU.bearing, HU.cmp)) >= 12)) {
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
  }
  function onPosErr(err) {
    if (err.code === 1) { navStop(); toast(GEO_ERRORS[1], 6000); return; }
    toast(GEO_ERRORS[err.code] || '定位失敗，請稍後再試。', 6000);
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
    b.querySelector('.ndl').style.transform = 'rotate(' + (-HU.rot) + 'deg)';
    b.querySelector('small').textContent = HU.mode === 'head' ? '朝前' : '北';
    var t = HU.mode === 'head' ? '目前：行進方向朝上（按一下改北朝上）' : '目前：北朝上（按一下改行進方向朝上）';
    b.title = t;
    b.setAttribute('aria-label', t);
  }
  $('bnorth').addEventListener('click', function () {
    askOri();
    HU.mode = HU.mode === 'head' ? 'north' : 'head';
    try { localStorage.setItem(NAV_ORIENT_KEY, HU.mode); } catch (e) { /* 忽略 */ }
    if (HU.mode === 'head' && HU.tracking && !HU.follow && TRK.on) navResume();
    syncRot();
    navUI();
  });
  setLocBtn('off');
  navUI();

  // ===== 行程路線 =====
  var routeLayer = L.layerGroup().addTo(map);
  var currentRoute = null;
  var currentDay = 'all';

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
    return { name: name, lat: p.lat, lng: p.lng, note: note };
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

  function nodeIcon(label, color, shifted) {
    // label 為固定字或數字、color 取自 DAY_COLORS，皆非使用者輸入
    // shifted：與終點同座標的住宿標記，縮小並往右上偏移，避免完全遮住
    if (shifted) {
      return L.divIcon({
        className: 'rnode rnode-shift',
        html: '<span style="background:' + color + '">' + label + '</span>',
        iconSize: [28, 28], iconAnchor: [-6, 34], popupAnchor: [20, -32]
      });
    }
    return L.divIcon({
      className: 'rnode',
      html: '<span style="background:' + color + '">' + label + '</span>',
      iconSize: [36, 36], iconAnchor: [18, 18], popupAnchor: [0, -16]
    });
  }

  function samePlace(a, b) {
    return Math.abs(a.lat - b.lat) < 1e-5 && Math.abs(a.lng - b.lng) < 1e-5;
  }

  function routePopup(dayIdx, day, kind, p) {
    var box = el('div', { className: 'popup' });
    box.appendChild(el('p', { className: 'tag', text: '第 ' + (dayIdx + 1) + ' 天' + (day.date ? '・' + day.date : '') + '・' + kind }));
    box.appendChild(el('h3', { text: p.name || kind }));
    if (p.note) box.appendChild(el('p', { className: 'note', text: p.note }));
    box.appendChild(navBlock(p.lat, p.lng));
    return box;
  }

  function addNode(dayIdx, day, kind, label, p, color, shifted) {
    var m = L.marker([p.lat, p.lng], { icon: nodeIcon(label, color, shifted), title: (p.name || kind), alt: kind + '：' + (p.name || ''), keyboard: true, zIndexOffset: shifted ? 600 : 500 });
    m.bindPopup(function () { return routePopup(dayIdx, day, kind, p); }, { maxWidth: 300, minWidth: 220 });
    routeLayer.addLayer(m);
  }

  function renderRoute() {
    routeLayer.clearLayers();
    if (!currentRoute) return;
    var bounds = [];
    currentRoute.days.forEach(function (day, i) {
      if (currentDay !== 'all' && currentDay !== i) return;
      var color = DAY_COLORS[i % DAY_COLORS.length];
      var pts = [day.start].concat(day.waypoints, [day.end]);
      var lls = pts.map(function (p) { return [p.lat, p.lng]; });
      // 有預先算好的沿路 path 就畫 path，否則依序連接節點的直線
      var line = day.path || lls;
      routeLayer.addLayer(L.polyline(line, { color: color, weight: 5, opacity: 0.85 }));
      bounds = bounds.concat(lls);
      if (day.path) bounds = bounds.concat(day.path);
      addNode(i, day, '起點', '起', day.start, color);
      day.waypoints.forEach(function (p, j) { addNode(i, day, '途經點 ' + (j + 1), String(j + 1), p, color); });
      addNode(i, day, '終點', '終', day.end, color);
      if (day.lodging) {
        addNode(i, day, '住宿', '宿', day.lodging, color, samePlace(day.lodging, day.end));
        bounds.push([day.lodging.lat, day.lodging.lng]);
      }
    });
    if (bounds.length) map.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });
    renderRouteInfo();
  }

  function renderRouteInfo() {
    var r = currentRoute;
    $('r-info').hidden = !r;
    if (!r) return;
    $('r-name').textContent = (r.demo ? '【範例】' : '') + r.name;
    $('r-range').textContent = r.dateRange.start || r.dateRange.end ? '日期：' + (r.dateRange.start || '?') + ' ～ ' + (r.dateRange.end || '?') : '';
    $('r-note-box').hidden = !r.note;
    $('r-note').textContent = r.note || '';
    var box = $('r-days');
    box.textContent = '';
    function dayBtn(label, val, color) {
      var b = el('button', { type: 'button', className: 'chip chip-btn', 'aria-pressed': String(currentDay === val) }, [
        color ? el('span', { className: 'swatch', 'aria-hidden': 'true' }) : null, label
      ]);
      if (color) b.firstChild.style.background = color;
      b.addEventListener('click', function () { currentDay = val; renderRoute(); });
      return b;
    }
    box.appendChild(dayBtn('全部', 'all'));
    r.days.forEach(function (d, i) {
      box.appendChild(dayBtn('第 ' + (i + 1) + ' 天' + (d.date ? '（' + d.date.slice(5) + '）' : ''), i, DAY_COLORS[i % DAY_COLORS.length]));
    });
    var notes = $('r-notes');
    notes.textContent = '';
    var shownPath = false, shownLine = false;
    r.days.forEach(function (d, i) {
      if (currentDay !== 'all' && currentDay !== i) return;
      if (d.path) shownPath = true; else shownLine = true;
      var lines = [
        '起點：' + (d.start.name || '—') + '　終點：' + (d.end.name || '—'),
        d.distanceKm !== null ? '里程：' + fmtKm(d.distanceKm) + (d.rideMinutes !== null ? '・騎乘約 ' + fmtMinutes(d.rideMinutes) : '') : null,
        d.lodging ? '住宿：' + (d.lodging.name || '—') : null,
        d.waypoints.length ? '途經：' + d.waypoints.map(function (p) { return p.name || '—'; }).join('、') : null,
        d.note ? '備註：' + d.note : null
      ].filter(Boolean);
      notes.appendChild(el('div', { className: 'day-note' }, [
        el('h4', { text: '第 ' + (i + 1) + ' 天' + (d.date ? '・' + d.date : '') })
      ].concat(lines.map(function (t) { return el('p', { text: t }); }))));
    });
    $('r-line-hint').textContent = shownPath
      ? '路線沿道路描繪（事先估算，里程為約略值）' + (shownLine ? '；未提供沿路資料的天數以直線連接節點示意' : '') + '。實際道路請按節點的「導航」。'
      : '路線以直線連接各節點，僅供示意；實際道路請按節點的「導航」。';
  }

  function showRoute(route) {
    currentRoute = route;
    currentDay = 'all';
    $('r-note-box').open = true; // 新載入的路線預設展開說明，可自行收合
    renderRoute();
    toast('已載入路線：' + (route.demo ? '【範例】' : '') + route.name);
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
        return route;
      });
  }

  // 首次開啟時自動載入 default 路線；失敗只記錄到主控台
  function autoLoadDefault(entry) {
    if (!entry || routeTouched || routeClearedThisSession()) return;
    fetchRoute(entry)
      .then(function (route) {
        if (routeTouched || routeClearedThisSession() || currentRoute) return;
        showRoute(route);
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
      .catch(function (e) { toast('路線載入失敗：' + e.message, 6000); });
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
    }).catch(function (err) { toast('路線匯入失敗：' + err.message, 6000); });
  });

  $('r-clear').addEventListener('click', function () {
    routeTouched = true;
    try { sessionStorage.setItem(ROUTE_CLEARED_KEY, '1'); } catch (e) { /* 無法使用 sessionStorage 時只影響本頁 */ }
    currentRoute = null;
    routeLayer.clearLayers();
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
      .catch(function () { toast('無法載入預置景點'); });
  }

  // ===== 啟動 =====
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
