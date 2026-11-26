const statusEl = document.querySelector("#status");

const res = await fetch("data/stores.json");
if (!res.ok) throw new Error(`讀取 stores.json 失敗：${res.status}`);
const stores = await res.json();

statusEl.textContent = `成功讀取 ${stores.length} 間分店`;
