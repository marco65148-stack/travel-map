# 明洲的旅遊地圖（travel-map）

手機優先的個人旅遊地圖。純靜態網站（HTML／CSS／JS），無後端、無建置步驟，可直接放到 GitHub Pages。

- 地圖：Leaflet 1.9.4 ＋ markercluster，底圖為 OpenStreetMap 圖磚。
- 地名搜尋：OpenStreetMap Nominatim（只在按下「搜尋」時查詢，有 debounce 與最少 1.1 秒間隔）。
- 導航：開啟 Google 地圖官方 Maps URL，手機上會直接叫出 Google 地圖 App。

## 本機預覽

Service Worker 與定位需要 `https://` 或 `http://localhost`：

```bash
python3 -m http.server 8000
# 瀏覽 http://localhost:8000/
```

## 資料儲存在哪裡

- **你新增的紀錄只存在目前這個瀏覽器的 localStorage**，不會上傳到任何地方。
  換手機、換瀏覽器、清除網站資料、使用無痕模式，資料都不會跟過去。
- 使用的儲存鍵：
  - `travelmap.records`：紀錄本體（`{ schemaVersion, records: [...] }`）
  - `travelmap.records.bak`：每次寫入前自動保留的上一版
  - `travelmap.meta`：上次匯出時間、未備份變更數
  - `travelmap.nav`：導航交通方式、逐步導航開關
  - `travelmap.navOrient`：導航模式「朝前／北朝上」（`head` 或 `north`）
- 每次寫入前都會先驗證格式，驗證失敗不會寫入；寫入前會把舊資料複製到 `.bak`。
  「資料」面板的「還原上一版」可切回 `.bak`（再按一次可換回來）。
- 第一次儲存時會向瀏覽器要求「持久儲存」（`navigator.storage.persist()`），
  狀態顯示在「資料」面板。即使已啟用，仍請定期匯出。
- 有未匯出的變更且超過 7 天未匯出（或累積 10 筆以上）時，畫面上方會出現提醒。

## 匯出與匯入

- **匯出**：「資料」→「匯出 JSON」，會下載 `travel-map-backup-YYYY-MM-DD.json`。
- **匯入**：「資料」→「匯入 JSON」選檔。會先驗證整份檔案（版本、欄位、座標、評分、日期、照片網址只允許 http/https、id 不可重複），有任何錯誤就整份拒絕並顯示原因。驗證通過後選擇：
  - **合併**：保留現有資料；相同 `id` 以 `updatedAt` 較新者為準，較舊或相同者略過。
  - **取代**：以檔案內容覆蓋目前資料（舊資料會留在 `.bak`，可還原）。

紀錄格式（schemaVersion 1）：

```json
{
  "schemaVersion": 1,
  "records": [
    {
      "id": "唯一識別碼（英數、-、_）",
      "category": "food",
      "name": "店名",
      "lat": 25.0336, "lng": 121.565,
      "rating": 4,
      "note": "心得",
      "date": "2026-12-07",
      "photos": ["https://example.com/photo.jpg"],
      "createdAt": "2026-12-07T10:00:00.000Z",
      "updatedAt": "2026-12-07T10:00:00.000Z"
    }
  ]
}
```

`category` 可為 `sight`（景點）、`food`（美食）、`lodging`（住宿）、`supply`（加油補給）；`rating` 為 1–5 或 `null`。

## 放路線檔

1. 依 `routes/example.schema.md` 的格式寫好路線 JSON，例如 `routes/2027-trip.json`。
2. 在 `routes/index.json` 的 `routes` 陣列加一筆 `{ "file": "2027-trip.json", "name": "顯示名稱" }`。
3. 重新整理頁面，在「路線」面板選取並「載入路線」即可。
4. 若要讓新路線也能離線開啟：載入過一次就會被快取；或把檔名加進 `sw.js` 的 `SHELL` 清單並把 `CACHE` 版本號 +1。

選填欄位（詳見 `routes/example.schema.md`）：

- `routes/index.json` 項目的 `default: true`：下拉選單預設選它，首次開啟頁面時自動載入並縮放到全程範圍；按「清除路線」後本次瀏覽不再自動載入（記在 sessionStorage `travelmap.routeCleared`）。
- 路線檔頂層 `note`（最多 4000 字）：顯示在「路線」面板，可展開／收合。
- `days[].note`（最多 2000 字）：當天備註，保留換行。
- 點物件 `note`（最多 1000 字）：顯示在節點彈出視窗、導航按鈕上方。
- `days[].path`、`days[].distanceKm`、`days[].rideMinutes`：沿路線與里程，見下方「路線沿路 path」。
- 超過字數上限會整份拒絕並顯示中文錯誤。

`routes/demo.json` 是**範例測試資料**（座標隨意、地點名稱皆為「範例」），正式使用時可從 `index.json` 移除。
也可以用「匯入本機路線」直接開啟手機裡的路線 JSON（只顯示，不會儲存）。

## 目前內建路線：機車環島 2026/12/14–19

- 檔案：`routes/taiwan-ring-2026-12.json`（在 `routes/index.json` 設為 `default`，開啟網站即自動顯示）。
- 6 天，土城出發、以台3線為主，經台南、墾丁、南迴、花東縱谷、蘇花、北宜回土城。
- **浪漫台三線（12/14 替代參考）**：`routes/taiwan-3-romantic-d1.json`，Valhalla 機車模式沿台3線算出的獨立靜態檔，不取代主路線。預設關閉，可在「篩選 → 其他圖層」或 12/14 卡片開啟（橘色虛線），卡片顯示里程時間與主線差異，並附 Google 地圖機車導航連結。
- **里程是 OSRM（開放路網、汽車路網）估算的約略值**，機車騎乘時間亦為推估，非官方數字。
- **住宿與店家皆未確認**：「宿」只標示城市區域，不是已訂旅館；店家營業時間與公休請自行查證。
- **車種規定需自行確認**：南迴草埔隧道、蘇花改對普通重型（白牌）與大型重型（黃/紅牌）機車規定不同，出發前請查公路局最新公告與即時路況。
- 地圖上的線是預先算好的沿路 path（約略路線），與實際機車可行路線可能有出入，以現場路標與公告為準。

### 白牌（50–250cc）專用

本路線依普通重型機車（白牌）規劃：

- **南迴**：白牌不能走草埔隧道，改走台9戊線經壽卡。
- **蘇花**：蘇花改只有仁水隧道、中仁隧道（試辦中）開放白牌，其他路段走舊蘇花公路（台9丁）。出發前請查公路局最新公告與即時路況。
- **台鐵機車託運已於 2020/4/1 停辦**，不能把車託運到半途再騎。

## 路線沿路 path

- 路線檔每天可加 `path: [[緯度, 經度], ...]`（最多 5000 點）、`distanceKm`、`rideMinutes`（皆選填，非負數字）。
- path 需**事先算好**寫進 JSON；網站本身不呼叫任何路由 API。
- 有 path 的天數沿道路畫線，並縮放到涵蓋整條 path；沒有 path（例如舊的或匯入的路線檔）就維持依序連接起點 → 途經點 → 終點的直線。標記位置不變。
- 有 `distanceKm` 時，「路線」面板當天說明顯示「里程：約 N km」（有 `rideMinutes` 一併顯示騎乘時間）。
- 匯入時會驗證：path 必須是 [緯度, 經度] 數字陣列且座標在合法範圍，格式錯誤整份拒絕並顯示原因。

## 導航模式

右下角的定位按鈕（行為移植自 sw-map）：

- **按一下開啟**：持續定位（`watchPosition`，高精度）並跟隨，地圖至少縮放到 17；顯示藍點、精度圈與方向扇形。**跟隨中再按一下關閉**，會停止定位、清除藍點並把地圖轉回北朝上。
- **朝前／北** 按鈕（定位後出現）：「朝前」時地圖旋轉讓行進方向朝上；方向取自 GPS（速度 ≥ 1.5 m/s）或相鄰定位點，靜止時才用手機羅盤輔助（iOS 會先詢問動作與方向權限）。選擇記在 `travelmap.navOrient`。
- **暫停跟隨**：拖曳、縮放或雙指觸控地圖時暫停自動置中與轉向，定位按鈕變橘色並出現「重新置中」；按「重新置中」（或橘色定位按鈕）才恢復跟隨，不會自動回正。
- 需要 HTTPS（或 localhost）與定位權限；不支援或被拒時以中文提示。地圖選點時會先轉回北朝上。

## 預置景點

`data/places.json`：目前只放 5 個台灣知名景點（台北 101、中正紀念堂、國立故宮博物院、野柳地質公園、赤崁樓）。格式：`{ "schemaVersion": 1, "places": [{ "id", "category", "name", "lat", "lng", "description" }] }`。

## 更新網站

改了任何檔案後，請把 `sw.js` 裡的 `CACHE`（目前為 `'travel-map-v16'`）版本號 +1，使用者下次開啟就會更新離線快取。localStorage 的使用者資料不受影響。

## 導航

- 連結格式：`https://www.google.com/maps/dir/?api=1&destination=緯度,經度&travelmode=…`（座標取小數 6 位並 `encodeURIComponent`）。
- 交通方式：機車 `two-wheeler`（預設）、開車 `driving`、步行 `walking`、自行車 `bicycling`、大眾運輸 `transit`。
- 只有使用者自己選過交通方式才會記住；沒選過就一直用預設的機車。
- 機車路線 Google 只在部分地區支援，介面會提示：若 App 未顯示機車路線，請在 App 內切換。
- 「開始逐步導航」開關（預設關）：開啟後連結會加上 `dir_action=navigate`，直接進入導航畫面。

## 授權與出處

- 地圖資料 © OpenStreetMap 貢獻者（ODbL），地名搜尋由 Nominatim 提供。
- Leaflet（BSD-2-Clause）、Leaflet.markercluster（MIT）。

---

## 已完成功能

- 景點／美食／住宿／加油補給四類標記、分類篩選、預置景點／我的紀錄來源切換、標記群集。
- 手機優先介面：底部導覽列＋底部抽屜面板（寬螢幕改為左側面板）、觸控目標 ≥ 44px、按鈕皆有 aria-label。
- 新增／編輯／刪除紀錄：類別、名稱、位置（地圖點選或 Nominatim 搜尋）、評分 1–5、心得、日期、照片連結（只存 http/https URL）。
- localStorage 儲存、匯出 JSON、匯入 JSON（完整驗證、合併或取代、依 id＋updatedAt 去重）、資料 `schemaVersion`。
- 防遺失：上次匯出時間與未備份變更數、提醒橫幅、`navigator.storage.persist()`、寫入前驗證、`.bak` 備份鍵與「還原上一版」。
- 每個點（含路線節點）一鍵 Google 地圖導航；五種交通方式、預設機車、使用者自選才記住；機車備援提示；逐步導航開關（預設關）。
- 導航模式：持續定位＋跟隨、藍點＋精度圈＋方向扇形、朝前／北朝上、拖曳縮放暫停跟隨與「重新置中」，錯誤以中文提示。
- 路線沿路 path 與每日里程顯示（無 path 時退回直線）。
- 行程路線圖層：讀取 `routes/index.json` 清單、載入多日路線、依天數著色、可切換單日／全部、節點可導航、可匯入本機路線 JSON；附 `routes/demo.json` 範例與格式說明。
- 路線檔支援頂層／每天／每個節點的 `note`，`index.json` 的 `default` 路線首次開啟自動載入；住宿與終點同座標時標記錯開。
- 加油站圖層（預設開啟，`data/fuel.json`，只收離路線 1 km 內）：彈窗顯示營業時間與來源，查不到就寫「查不到」不臆測；標出站在當天路線約第幾 km；每日卡片顯示沿線站數與最長沒油段，≥ 60 km 時黃色提醒並在地圖以紅色虛線標出該段。
- 已訂住宿（v16）：路線檔 `lodging` 可帶 `address`、`checkInDate`、`checkIn`、`checkOut`、`checkOutDate`、`priceTWD`、`note`；有這些欄位的住宿在地圖上畫成獨立的深色「宿」標記（同一間的前晚終點／隔天起點合併成一個），popup 顯示地址、入住／退房、價格、注意事項、Google 地圖與導航；每日卡片顯示「今晚住」（已訂／未訂）。篩選面板可開關「已訂住宿」圖層。
- Service Worker 離線外殼快取（`travel-map-v16`，帶版本），不快取外部請求，不影響 localStorage。
- 防 XSS：所有使用者輸入與外部資料以 `textContent` 渲染，照片連結只允許 http/https，另加 Content-Security-Policy。
- PWA manifest 與 SVG 圖示。

## 未做（刻意不做或超出範圍）

- 圖磚離線快取（補充需求 #6，不做）、補充需求 #8（不做）。
- 照片上傳（只存 URL）、雲端同步、帳號。
- 網站內即時路線規劃（沿路 path 需事先算好寫進路線檔）；本機匯入的路線不會被儲存。
- 路線檔的線上編輯介面（需手動編輯 JSON）。
- 美食紀錄資料（未預置）。
- PNG 格式的 App 圖示（目前只有 SVG，部分舊版 iOS 主畫面圖示可能不顯示）。
