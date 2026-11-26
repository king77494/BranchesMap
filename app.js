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

// ===== 暫時的假資料（Step 5 改成 Firestore）=====
const visited = new Set(["中山農安店", "北投懷德店"]);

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

// ===== 縣市界線 =====
L.geoJSON(counties, {
  interactive: false,
  style: {
    color: "#999",
    weight: 1,
    fillColor: "#fdfaf3",
    fillOpacity: 1,
  },
}).addTo(map);

// ===== 縣市名稱 =====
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

// ===== 分店 marker =====
function createMarkerIcon(isVisited) {
  return L.divIcon({
    className: `store-marker ${isVisited ? "visited" : "unvisited"}`,
    html: isVisited ? "✓" : "?",
    iconSize: [24, 24],
    iconAnchor: [12, 12],   // 圓心對準座標
    popupAnchor: [0, -12],  // popup 從圓的上緣彈出
  });
}

function createPopupContent(store) {
  const isVisited = visited.has(store.name);
  const typeBadge = store.type !== "一般"
    ? `<span class="type-badge">${escapeHTML(store.type)}</span>`
    : "";

  // 用 DOM 元素當 popup 內容，按鈕就能用 addEventListener 綁定，
  // 不需要把函式掛到 window 給 inline onclick 呼叫
  const el = document.createElement("div");
  el.className = "popup";
  el.innerHTML = `
    <h3>${escapeHTML(store.name)} ${typeBadge}</h3>
    <p>📍 ${escapeHTML(store.address)}</p>
    <p>📞 <a href="tel:${escapeHTML(store.phone)}">${escapeHTML(store.phone)}</a></p>
    <p>🗺️ ${escapeHTML(store.region)}</p>
    <div class="popup-actions">
      <a class="btn btn-map" href="${googleMapsURL(store)}" target="_blank" rel="noopener">在 Google 地圖開啟</a>
      <button class="btn ${isVisited ? "btn-unvisit" : "btn-visit"}" type="button" data-action="toggle-visit">
        ${isVisited ? "取消打卡" : "打卡"}
      </button>
    </div>
  `;

  el.querySelector('[data-action="toggle-visit"]').addEventListener("click", () => {
    console.log("打卡按鈕（Step 5 才會有功能）：", store.name);
  });

  return el;
}

const markers = new Map(); // 店名 → marker，之後用來更新圖示、打開 popup

for (const store of stores) {
  const marker = L.marker([store.lat, store.lon], {
    icon: createMarkerIcon(visited.has(store.name)),
    title: store.name,
  })
    .bindPopup(createPopupContent(store))
    .addTo(map);

  markers.set(store.name, marker);
}

console.log(`已建立 ${markers.size} 個分店 marker`);