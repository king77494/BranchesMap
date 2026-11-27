import { initializeApp } from "https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js";
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  doc,
  getDoc,
  onSnapshot,
  setDoc,
  arrayUnion,
  arrayRemove,
} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js";

// ===== Firebase =====
const firebaseConfig = {
  apiKey: "AIzaSyChFcSijLQEjo70dDF8v16si4q1N5sV-RE",
  authDomain: "restaruantbranchescheckup.firebaseapp.com",
  projectId: "restaruantbranchescheckup",
  storageBucket: "restaruantbranchescheckup.firebasestorage.app",
  messagingSenderId: "784141387237",
  appId: "1:784141387237:web:59b0935d472c3b49705b0c"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
});
const progressRef = doc(db, "sixowl", "progress");

// ===== 地圖 =====
const DEFAULT_VIEW = { center: [23.8, 121], zoom: 8 };

const map = L.map("map", {
  center: DEFAULT_VIEW.center,
  zoom: DEFAULT_VIEW.zoom,
  minZoom: 6,
  zoomControl: false,
});

L.control.zoom({ position: "topright" }).addTo(map);
map.attributionControl.addAttribution("縣市界線：內政部國土測繪中心");

// ===== 讀取資料 =====
async function loadJSON(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`讀取 ${path} 失敗：HTTP ${res.status}`);
  return res.json();
}

const [counties, countyLabels, stores] = await Promise.all([
  loadJSON("data/counties.json"),
  loadJSON("data/county-labels.json"),
  loadJSON("data/stores.json"),
]);

const storesByName = new Map(stores.map((s) => [s.name, s]));

// 縣市清單：依 stores.json 中第一次出現的順序（由北到南），Set 會保留插入順序並去重
const regions = [...new Set(stores.map((s) => s.region))];

// ===== localStorage（可能被瀏覽器停用或在無痕模式下拋錯，所以包 try/catch）=====
const STORAGE_PREFIX = "branchesmap:"; // 新舊網站同一個 origin，localStorage 共用，加前綴避免衝突

function loadSetting(key, fallback) {
  try {
    const value = localStorage.getItem(STORAGE_PREFIX + key);
    return value === null ? fallback : JSON.parse(value);
  } catch {
    return fallback;
  }
}

function saveSetting(key, value) {
  try {
    localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value));
  } catch {
    // 存不了就算了，不影響主要功能
  }
}

const mobileQuery = window.matchMedia("(max-width: 768px)");

// ===== State =====
const state = {
  visited: new Set(),
  statusFilter: "all", // "all" | "visited" | "unvisited"
  keyword: "",          // 搜尋框的文字（已正規化）
  regionFilter: "",     // 選擇的縣市，空字串代表全部
  nearby: {
    status: "idle",     // "idle" | "locating" | "done" | "error"
    position: null,     // { lat, lon }：使用者的位置
    error: "",
  },
  sync: {
    loaded: false,
    fromCache: false,
    hasPendingWrites: false,
    error: null,
  },
  message: "",
  user: null,       // 目前登入的使用者（Firebase User），未登入為 null
  canEdit: false,   // 是否有打卡權限（members 名單內）
  authError: "",
  loggingIn: false,
  panelCollapsed: loadSetting("panelCollapsed", false), // 手機版面板是否收合
};

// ===== DOM =====
const statsEl = document.querySelector("#stats");
const syncStatusEl = document.querySelector("#sync-status");
const messageEl = document.querySelector("#message");
const filtersEl = document.querySelector("#filters");
const listEl = document.querySelector("#store-list");
const clearBtn = document.querySelector("#clear-btn");
const loginForm = document.querySelector("#login-form");
const emailInput = document.querySelector("#login-email");
const passwordInput = document.querySelector("#login-password");
const loginBtn = document.querySelector("#login-btn");
const userInfoEl = document.querySelector("#user-info");
const userEmailEl = document.querySelector("#user-email");
const logoutBtn = document.querySelector("#logout-btn");
const authErrorEl = document.querySelector("#auth-error");
const panelEl = document.querySelector("#panel");
const panelToggleBtn = document.querySelector("#panel-toggle");
const searchInput = document.querySelector("#search");
const regionSelect = document.querySelector("#region-select");
const nearbyBtn = document.querySelector("#nearby-btn");
const nearbyResultEl = document.querySelector("#nearby-result");

// ===== 工具函式 =====
function escapeHTML(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function googleMapsURL(store) {
  const query = `六扇門 ${store.name} ${store.address}`;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

// 搜尋用的正規化：去頭尾空白、轉小寫、「臺」視為「台」
function normalizeText(text) {
  return text.trim().toLowerCase().replaceAll("臺", "台");
}

// 每間店可被搜尋的文字（店名＋地址＋縣市），先算好，不用每次打字都重算
const searchTextByName = new Map(
  stores.map((s) => [s.name, normalizeText(`${s.name} ${s.address} ${s.region}`)]),
);

// Haversine 公式：地球表面兩點的大圓距離（公里）
// 經緯度是「角度」不是平面座標，而且經度 1 度的長度會隨緯度變化，所以不能直接用畢氏定理
function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371; // 地球平均半徑（公里）
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function isVisited(store) {
  return state.visited.has(store.name);
}

function matchesStatus(store) {
  if (state.statusFilter === "visited") return isVisited(store);
  if (state.statusFilter === "unvisited") return !isVisited(store);
  return true;
}

function matchesRegion(store) {
  return !state.regionFilter || store.region === state.regionFilter;
}

function matchesKeyword(store) {
  if (!state.keyword) return true;
  return searchTextByName.get(store.name).includes(state.keyword);
}

// 所有篩選條件都要成立（AND）
function matchesFilters(store) {
  return matchesStatus(store) && matchesRegion(store) && matchesKeyword(store);
}

function errorToMessage(err) {
  if (err?.code === "permission-denied") return "沒有寫入權限，請確認帳號是否有打卡權限";
  if (err?.code === "unavailable") return "目前無法連線到伺服器，請稍後再試";
  return `操作失敗：${err?.code ?? err?.message ?? err}`;
}

let messageTimer = null;
function showMessage(text) {
  state.message = text;
  render();
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => {
    state.message = "";
    render();
  }, 5000);
}

// ===== 縣市界線與名稱 =====
L.geoJSON(counties, {
  interactive: false,
  style: {
    color: "#999",
    weight: 1,
    fillColor: "#fdfaf3",
    fillOpacity: 1,
  },
}).addTo(map);

for (const { name, lat, lon } of countyLabels) {
  L.marker([lat, lon], {
    interactive: false,
    keyboard: false,
    icon: L.divIcon({
      className: "county-label",
      html: `<span>${escapeHTML(name)}</span>`,
      iconSize: null,
    }),
  }).addTo(map);
}

function updateLabelVisibility() {
  map.getContainer().classList.toggle("hide-county-labels", map.getZoom() < 8);
}

map.on("zoomend", updateLabelVisibility);
updateLabelVisibility();

// ===== 分店 marker 與 popup =====
function createMarkerIcon(visited) {
  return L.divIcon({
    className: `store-marker ${visited ? "visited" : "unvisited"}`,
    html: visited ? "✓" : "?",
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    popupAnchor: [0, -12],
  });
}

function createPopupContent(store) {
  const visited = isVisited(store);
  const typeBadge = store.type !== "一般"
    ? `<span class="type-badge">${escapeHTML(store.type)}</span>`
    : "";

  const visitButton = state.canEdit
    ? `<button class="btn ${visited ? "btn-unvisit" : "btn-visit"}" type="button" data-action="toggle-visit">
         ${visited ? "取消打卡" : "打卡"}
       </button>`
    : "";

  const el = document.createElement("div");
  el.className = "popup";
  el.innerHTML = `
    <h3>${escapeHTML(store.name)} ${typeBadge}</h3>
    <p>📍 ${escapeHTML(store.address)}</p>
    <p>📞 <a href="tel:${escapeHTML(store.phone)}">${escapeHTML(store.phone)}</a></p>
    <p>🗺️ ${escapeHTML(store.region)}</p>
    <div class="popup-actions">
      <a class="btn btn-map" href="${googleMapsURL(store)}" target="_blank" rel="noopener">在 Google 地圖開啟</a>
      ${visitButton}
    </div>
    ${state.canEdit ? "" : `<p class="login-hint">登入後才能打卡</p>`}
  `;

  el.querySelector('[data-action="toggle-visit"]')
    ?.addEventListener("click", () => toggleVisit(store.name));

  return el;
}

const markers = new Map(); // 店名 → marker

for (const store of stores) {
  const marker = L.marker([store.lat, store.lon], { title: store.name }).bindPopup("");
  markers.set(store.name, marker);
}

// ===== Firestore 即時同步 =====
onSnapshot(
  progressRef,
  { includeMetadataChanges: true },
  (snap) => {
    const visited = snap.data()?.visited;
    state.visited = new Set(Array.isArray(visited) ? visited : []);
    state.sync = {
      loaded: true,
      fromCache: snap.metadata.fromCache,
      hasPendingWrites: snap.metadata.hasPendingWrites,
      error: null,
    };
    render();
  },
  (err) => {
    console.error("讀取打卡紀錄失敗：", err);
    state.sync.error = err;
    render();
  },
);

window.addEventListener("online", render);
window.addEventListener("offline", render);

// ===== 登入狀態與權限 =====
onAuthStateChanged(auth, async (user) => {
  state.user = user;
  state.canEdit = false;

  if (!user) {
    render();
    return;
  }

  render(); // 先顯示已登入，再去檢查權限

  try {
    const memberSnap = await getDoc(doc(db, "members", user.uid));
    if (auth.currentUser?.uid !== user.uid) return; // 檢查期間已經換帳號或登出

    if (!memberSnap.exists()) {
      state.authError = "此帳號沒有打卡權限";
      await signOut(auth); // 會再觸發 onAuthStateChanged(null)
      return;
    }
    state.canEdit = true;
  } catch (err) {
    if (err?.code === "permission-denied") {
      state.authError = "此帳號沒有打卡權限";
      await signOut(auth);
      return;
    }
    // 離線等原因讀不到名單：先允許，真正的權限由 Firestore Rules 把關
    console.warn("無法確認 members，暫時允許打卡：", err);
    state.canEdit = true;
  }

  render();
});

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault(); // 阻止表單預設的整頁送出
  state.authError = "";
  state.loggingIn = true;
  render();

  try {
    await signInWithEmailAndPassword(auth, emailInput.value.trim(), passwordInput.value);
    passwordInput.value = "";
  } catch (err) {
    console.error("登入失敗：", err);
    state.authError = err?.code === "auth/too-many-requests"
      ? "嘗試次數過多，請稍後再試"
      : "登入失敗，請確認 Email 與密碼";
  } finally {
    state.loggingIn = false;
    render();
  }
});

logoutBtn.addEventListener("click", async () => {
  state.authError = "";
  try {
    await signOut(auth);
  } catch (err) {
    console.error("登出失敗：", err);
    showMessage("登出失敗，請稍後再試");
  }
});

// ===== 動作 =====
async function toggleVisit(name) {
  if (!state.canEdit) return;
  const change = state.visited.has(name) ? arrayRemove(name) : arrayUnion(name);
  try {
    await setDoc(progressRef, { visited: change }, { merge: true });
  } catch (err) {
    console.error("打卡失敗：", err);
    showMessage(errorToMessage(err));
  }
}

async function clearAll() {
  if (!state.canEdit) return;
  if (!confirm("確定要清空所有打卡紀錄嗎？這個動作無法復原。")) return;
  try {
    await setDoc(progressRef, { visited: [] }, { merge: true });
  } catch (err) {
    console.error("清空失敗：", err);
    showMessage(errorToMessage(err));
  }
}

function flyToStore(name) {
  const store = storesByName.get(name);
  const marker = markers.get(name);
  map.closePopup();
  map.once("moveend", () => marker.openPopup());
  map.flyTo([store.lat, store.lon], 13, { duration: 0.8 });
}

filtersEl.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-filter]");
  if (!btn) return;
  state.statusFilter = btn.dataset.filter;
  render();
});

function selectStore(name) {
  // 手機版點了列表後自動收合，才看得到地圖
  if (mobileQuery.matches) setPanelCollapsed(true);
  flyToStore(name);
}

listEl.addEventListener("click", (e) => {
  const item = e.target.closest("[data-name]");
  if (!item) return;
  selectStore(item.dataset.name);
});

function setPanelCollapsed(collapsed) {
  state.panelCollapsed = collapsed;
  saveSetting("panelCollapsed", collapsed);
  render();
}

panelToggleBtn.addEventListener("click", () => setPanelCollapsed(!state.panelCollapsed));

// 螢幕寬度跨過 768px 時（例如手機轉橫向）重新 render
mobileQuery.addEventListener("change", render);

clearBtn.addEventListener("click", clearAll);

// 搜尋：用 input 事件，每打一個字就更新
function updateKeyword() {
  state.keyword = normalizeText(searchInput.value);
  render();
}

searchInput.addEventListener("input", (e) => {
  // 注音／倉頡等輸入法組字中（還沒選字）先不搜尋，等 compositionend 再處理
  if (e.isComposing) return;
  updateKeyword();
});
searchInput.addEventListener("compositionend", updateKeyword);

// ===== 縣市篩選 =====
// 選項只建立一次，之後 render 只更新文字（進度），避免重建 <select> 時把使用者打開的下拉選單關掉
function createRegionOptions() {
  const allOption = new Option("", "");
  regionSelect.append(allOption);
  for (const region of regions) {
    regionSelect.append(new Option("", region));
  }
}
createRegionOptions();

function fitToRegion(region) {
  if (!region) {
    map.flyTo(DEFAULT_VIEW.center, DEFAULT_VIEW.zoom, { duration: 0.8 });
    return;
  }
  const points = stores.filter((s) => s.region === region).map((s) => [s.lat, s.lon]);
  const bounds = L.latLngBounds(points);
  // 電腦版左邊有面板，左側多留空間，分店才不會被面板擋住
  const paddingTopLeft = mobileQuery.matches ? [20, 80] : [330, 20];
  map.flyToBounds(bounds, { paddingTopLeft, paddingBottomRight: [20, 40], maxZoom: 13, duration: 0.8 });
}

// ===== 定位：附近未打卡 =====
const GEO_ERROR_MESSAGES = {
  1: "你拒絕了定位權限，請到瀏覽器設定允許此網站使用位置資訊",  // PERMISSION_DENIED
  2: "目前無法取得位置，請確認裝置的定位功能已開啟",              // POSITION_UNAVAILABLE
  3: "定位逾時，請到訊號較好的地方再試一次",                      // TIMEOUT
};

function findNearestUnvisited(position, count = 3) {
  // 104 間全部算距離再排序：O(n log n)，n 這麼小不需要優化
  return stores
    .filter((store) => !isVisited(store))
    .map((store) => ({
      store,
      distance: haversineKm(position.lat, position.lon, store.lat, store.lon),
    }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, count);
}

function locate() {
  if (!window.isSecureContext) {
    state.nearby = { status: "error", position: null, error: "定位功能需要 HTTPS 連線" };
    render();
    return;
  }
  if (!("geolocation" in navigator)) {
    state.nearby = { status: "error", position: null, error: "這個瀏覽器不支援定位功能" };
    render();
    return;
  }

  state.nearby = { ...state.nearby, status: "locating", error: "" };
  render();

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const position = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      state.nearby = { status: "done", position, error: "" };
      render();

      // 把「我的位置」和最近的店都放進畫面（一次性動作，不放在 render 裡）
      const points = [[position.lat, position.lon]];
      for (const { store } of findNearestUnvisited(position)) points.push([store.lat, store.lon]);
      const paddingTopLeft = mobileQuery.matches ? [20, 80] : [330, 20];
      map.flyToBounds(L.latLngBounds(points), {
        paddingTopLeft, paddingBottomRight: [20, 40], maxZoom: 14, duration: 0.8,
      });
    },
    (err) => {
      console.warn("定位失敗：", err);
      state.nearby = {
        status: "error",
        position: state.nearby.position,
        error: GEO_ERROR_MESSAGES[err.code] ?? "定位失敗，請稍後再試",
      };
      render();
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
  );
}

nearbyBtn.addEventListener("click", locate);

nearbyResultEl.addEventListener("click", (e) => {
  if (e.target.closest('[data-action="close-nearby"]')) {
    state.nearby = { status: "idle", position: null, error: "" };
    render();
    return;
  }
  const item = e.target.closest("[data-name]");
  if (item) selectStore(item.dataset.name);
});

regionSelect.addEventListener("change", () => {
  state.regionFilter = regionSelect.value;
  map.closePopup();
  render();
  fitToRegion(state.regionFilter); // 移動地圖是一次性的動作，不放在 render() 裡
});

// ===== Render =====
function syncStatusText() {
  const { loaded, fromCache, hasPendingWrites, error } = state.sync;
  if (error) return "⚠️ 無法讀取雲端資料";
  if (!loaded) return "🔄 讀取中…";
  if (hasPendingWrites) return "⏳ 等待上傳…";
  if (fromCache) return navigator.onLine ? "🔄 連線中…" : "📴 離線（顯示本機快取）";
  return "☁️ 已同步";
}

function renderMarkers() {
  for (const store of stores) {
    const marker = markers.get(store.name);
    marker.setIcon(createMarkerIcon(isVisited(store)));
    marker.setPopupContent(createPopupContent(store));

    if (matchesFilters(store)) marker.addTo(map);
    else marker.remove();
  }
}

function renderStats() {
  let visitedCount = 0;
  for (const name of state.visited) {
    if (storesByName.has(name)) visitedCount++;
  }
  statsEl.textContent = `已打卡 ${visitedCount} / 共 ${stores.length} 家`;
}

function renderSyncStatus() {
  syncStatusEl.textContent = syncStatusText();
  messageEl.textContent = state.message;
  messageEl.hidden = !state.message;
}

function renderAuth() {
  const loggedIn = Boolean(state.user);
  loginForm.hidden = loggedIn;
  userInfoEl.hidden = !loggedIn;
  userEmailEl.textContent = state.user?.email ?? "";

  loginBtn.disabled = state.loggingIn;
  loginBtn.textContent = state.loggingIn ? "登入中…" : "登入";

  authErrorEl.textContent = state.authError;
  authErrorEl.hidden = !state.authError;

  clearBtn.hidden = !state.canEdit;
}

function renderFilters() {
  for (const btn of filtersEl.querySelectorAll("[data-filter]")) {
    const active = btn.dataset.filter === state.statusFilter;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", active);
  }
}

function renderList() {
  const filtered = stores.filter(matchesFilters);
  const fragment = document.createDocumentFragment();

  for (const store of filtered) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `store-item ${isVisited(store) ? "visited" : "unvisited"}`;
    btn.dataset.name = store.name;

    const nameEl = document.createElement("span");
    nameEl.className = "store-name";
    nameEl.textContent = store.name;

    const regionEl = document.createElement("span");
    regionEl.className = "store-region";
    regionEl.textContent = store.region;

    btn.append(nameEl, regionEl);
    li.append(btn);
    fragment.append(li);
  }

  if (filtered.length === 0) {
    const li = document.createElement("li");
    li.className = "empty";
    // 包含使用者輸入的文字，一定要用 textContent，不能用 innerHTML（避免 XSS）
    if (!state.sync.loaded) li.textContent = "讀取中…";
    else if (state.keyword) li.textContent = `找不到符合「${searchInput.value.trim()}」的分店`;
    else li.textContent = "沒有符合的分店";
    fragment.append(li);
  }

  listEl.replaceChildren(fragment);
}

// 各縣市進度：{ region → { visited, total } }
// 每次 render 重算：資料只有 104 筆，重算很便宜，而且永遠和 state.visited 一致，不會有忘記更新的問題
function computeRegionProgress() {
  const progress = new Map(regions.map((r) => [r, { visited: 0, total: 0 }]));
  for (const store of stores) {
    const p = progress.get(store.region);
    p.total++;
    if (isVisited(store)) p.visited++;
  }
  return progress;
}

function renderRegionSelect() {
  const progress = computeRegionProgress();
  let allVisited = 0;
  for (const p of progress.values()) allVisited += p.visited;

  for (const option of regionSelect.options) {
    if (option.value === "") {
      option.textContent = `全部縣市（${allVisited}/${stores.length}）`;
      continue;
    }
    const { visited, total } = progress.get(option.value);
    const trophy = visited === total ? " 🏆" : "";
    option.textContent = `${option.value} ${visited}/${total}${trophy}`;
  }
  regionSelect.value = state.regionFilter;
}

let userMarker = null; // 「我的位置」的藍點，第一次需要時才建立

function renderNearby() {
  const { status, position, error } = state.nearby;

  nearbyBtn.disabled = status === "locating";
  nearbyBtn.textContent = status === "locating" ? "📍 定位中…" : "📍 附近未打卡";

  // 我的位置
  if (position) {
    if (!userMarker) {
      userMarker = L.circleMarker([position.lat, position.lon], {
        radius: 8, color: "#fff", weight: 2, fillColor: "#1a73e8", fillOpacity: 1,
      }).bindTooltip("我的位置");
    }
    userMarker.setLatLng([position.lat, position.lon]).addTo(map);
  } else {
    userMarker?.remove();
  }

  // 結果區塊
  if (status === "idle" || status === "locating") {
    nearbyResultEl.hidden = true;
    nearbyResultEl.replaceChildren();
    return;
  }

  const fragment = document.createDocumentFragment();

  const header = document.createElement("div");
  header.className = "nearby-header";
  const title = document.createElement("span");
  title.textContent = status === "error" ? "⚠️ 定位失敗" : "離你最近的未打卡分店";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "nearby-close";
  closeBtn.dataset.action = "close-nearby";
  closeBtn.setAttribute("aria-label", "關閉");
  closeBtn.textContent = "✕";
  header.append(title, closeBtn);
  fragment.append(header);

  if (status === "error") {
    const p = document.createElement("p");
    p.className = "nearby-error";
    p.textContent = error;
    fragment.append(p);
  } else {
    // 每次 render 重算：打卡後最近的未打卡店會自動遞補
    const nearest = findNearestUnvisited(position);
    if (nearest.length === 0) {
      const p = document.createElement("p");
      p.className = "nearby-error";
      p.textContent = "🎉 所有分店都打卡完了！";
      fragment.append(p);
    } else {
      const ol = document.createElement("ol");
      ol.className = "nearby-list";
      for (const { store, distance } of nearest) {
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "nearby-item";
        btn.dataset.name = store.name;

        const nameEl = document.createElement("span");
        nameEl.textContent = store.name;
        const distEl = document.createElement("span");
        distEl.className = "nearby-distance";
        distEl.textContent = `${distance.toFixed(1)} km`;

        btn.append(nameEl, distEl);
        li.append(btn);
        ol.append(li);
      }
      fragment.append(ol);
    }
  }

  nearbyResultEl.replaceChildren(fragment);
  nearbyResultEl.hidden = false;
}

function renderPanel() {
  // 只有手機版才會收合，電腦版永遠展開
  const collapsed = mobileQuery.matches && state.panelCollapsed;
  panelEl.classList.toggle("collapsed", collapsed);
  panelToggleBtn.setAttribute("aria-expanded", String(!collapsed));
  panelToggleBtn.textContent = collapsed ? "展開 ▼" : "收合 ▲";
}

function render() {
  renderPanel();
  renderMarkers();
  renderStats();
  renderSyncStatus();
  renderAuth();
  renderRegionSelect();
  renderNearby();
  renderFilters();
  renderList();
}

render();