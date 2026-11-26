// ===== 地圖 =====
const map = L.map("map", {
  center: [23.8, 121],
  zoom: 8,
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

// ===== State：畫面上的一切都由這裡決定 =====
const state = {
  visited: new Set(["中山農安店", "北投懷德店"]), // 假資料，Step 5 改成 Firestore
  statusFilter: "all", // "all" | "visited" | "unvisited"
};

// ===== DOM =====
const statsEl = document.querySelector("#stats");
const filtersEl = document.querySelector("#filters");
const listEl = document.querySelector("#store-list");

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

function isVisited(store) {
  return state.visited.has(store.name);
}

function matchesFilters(store) {
  if (state.statusFilter === "visited") return isVisited(store);
  if (state.statusFilter === "unvisited") return !isVisited(store);
  return true;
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

  const el = document.createElement("div");
  el.className = "popup";
  el.innerHTML = `
    <h3>${escapeHTML(store.name)} ${typeBadge}</h3>
    <p>📍 ${escapeHTML(store.address)}</p>
    <p>📞 <a href="tel:${escapeHTML(store.phone)}">${escapeHTML(store.phone)}</a></p>
    <p>🗺️ ${escapeHTML(store.region)}</p>
    <div class="popup-actions">
      <a class="btn btn-map" href="${googleMapsURL(store)}" target="_blank" rel="noopener">在 Google 地圖開啟</a>
      <button class="btn ${visited ? "btn-unvisit" : "btn-visit"}" type="button" data-action="toggle-visit">
        ${visited ? "取消打卡" : "打卡"}
      </button>
    </div>
  `;

  el.querySelector('[data-action="toggle-visit"]')
    .addEventListener("click", () => toggleVisit(store.name));

  return el;
}

const markers = new Map(); // 店名 → marker

for (const store of stores) {
  const marker = L.marker([store.lat, store.lon], { title: store.name }).bindPopup("");
  markers.set(store.name, marker);
}

// ===== 動作：只改 state，再呼叫 render() =====
function toggleVisit(name) {
  // 暫時只改本機 state，Step 5 改成寫入 Firestore
  if (state.visited.has(name)) state.visited.delete(name);
  else state.visited.add(name);
  render();
}

function flyToStore(name) {
  const store = storesByName.get(name);
  const marker = markers.get(name);
  map.closePopup();
  map.once("moveend", () => marker.openPopup()); // 飛完再開 popup，避免 popup 的自動平移打斷動畫
  map.flyTo([store.lat, store.lon], 13, { duration: 0.8 });
}

filtersEl.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-filter]");
  if (!btn) return;
  state.statusFilter = btn.dataset.filter;
  render();
});

// 事件委派：整個列表只綁一個 listener，不用每個項目各綁一個
listEl.addEventListener("click", (e) => {
  const item = e.target.closest("[data-name]");
  if (!item) return;
  flyToStore(item.dataset.name);
});

// ===== Render：依照 state 更新所有畫面 =====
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
  // 只算「仍存在於 stores」的店名，visited 裡已經不存在的舊店名不列入
  let visitedCount = 0;
  for (const name of state.visited) {
    if (storesByName.has(name)) visitedCount++;
  }
  statsEl.textContent = `已打卡 ${visitedCount} / 共 ${stores.length} 家`;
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
    li.textContent = "沒有符合的分店";
    fragment.append(li);
  }

  listEl.replaceChildren(fragment);
}

function render() {
  renderMarkers();
  renderStats();
  renderFilters();
  renderList();
}

render();

// 暫時掛到 window，方便在 Console 測試，Step 5 移除
window.state = state;
window.render = render;