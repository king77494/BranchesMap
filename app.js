// ===== 地圖 =====
const map = L.map("map", {
  center: [23.8, 121],
  zoom: 8,
  minZoom: 6,
  zoomControl: false, // 預設在左上，改成自己加在右上
});

L.control.zoom({ position: "topright" }).addTo(map);
map.attributionControl.addAttribution("縣市界線：內政部國土測繪中心");

// ===== 讀取資料 =====
async function loadJSON(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`讀取 ${path} 失敗：HTTP ${res.status}`);
  return res.json();
}

const [counties, countyLabels] = await Promise.all([
  loadJSON("data/counties.json"),
  loadJSON("data/county-labels.json"),
]);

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
      html: `<span>${name}</span>`,
      iconSize: null, // 交給 CSS 決定大小
    }),
  }).addTo(map);
}

function updateLabelVisibility() {
  map.getContainer().classList.toggle("hide-county-labels", map.getZoom() < 8);
}

map.on("zoomend", updateLabelVisibility);
updateLabelVisibility();