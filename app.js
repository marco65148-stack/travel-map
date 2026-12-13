[... earlier output omitted: 1997 lines, 87922 characters dropped from the start ...]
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
