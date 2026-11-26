"""從 old.html 抽出三份資料，輸出成 data/*.json。

用法（在專案根目錄）：python3 tools/extract_data.py
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OLD_HTML = ROOT / "old.html"
DATA_DIR = ROOT / "data"

EXPECTED_STORE_COUNT = 104

# 官網新增的店（name 不含後綴）。lat/lon 請用 Google 地圖查好後填入
NEW_STORE = {
    "name": "台南新市店",
    "address": "台南市新市區仁愛街74號",
    "phone": "06-5891312",
    "lat": 23.07196325136037,
    "lon": 120.29276042538967,
}

# 官網店名帶後綴的店（key 是不含後綴的店名），其餘一律為「一般」
STORE_TYPES = {
    "永和福和店": "現切肉plus",
    "板橋溪北店": "現切肉plus",
    "新竹延平店": "現切肉plus",
    "新竹民權店": "現切肉plus",
    "新竹南寮店": "現切肉plus",
    "台中高工店": "現切肉plus",
    "沙鹿北勢東店": "現切肉plus",
    "台南新市店": "現切肉plus",
    "三民鼎山店": "現切肉plus",
    "仁武仁雄店": "現切肉plus",
    "羅東公正店": "現切肉plus",
    "西螺福興店": "吃到飽plus",
}

# 舊資料欄位名稱可能不同，統一成新名稱
KEY_ALIASES = {"lng": "lon", "long": "lon", "tel": "phone", "addr": "address"}
FIELD_ORDER = ["name", "address", "phone", "lat", "lon", "region", "type"]


def extract_literal(source, var_name):
    """找到 `const var_name = ...`，回傳等號後完整的 {...} 或 [...] 字串。"""
    m = re.search(rf"\b(?:const|let|var)\s+{var_name}\s*=", source)
    if not m:
        sys.exit(f"找不到變數 {var_name}")

    start = m.end()
    while source[start] not in "[{":
        if not source[start].isspace():
            sys.exit(f"{var_name} 的值不是 {{...}} 或 [...]：{source[start:start + 50]!r}")
        start += 1

    # 括號配對，略過字串內的括號
    depth = 0
    quote = None
    i = start
    while i < len(source):
        ch = source[i]
        if quote:
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                quote = None
        elif ch in "\"'`":
            quote = ch
        elif ch in "[{":
            depth += 1
        elif ch in "]}":
            depth -= 1
            if depth == 0:
                return source[start:i + 1]
        i += 1
    sys.exit(f"{var_name} 的括號沒有對上")


def parse_js_literal(text, var_name):
    """先當 JSON 解析；失敗時把 JS 寫法（key 沒引號、結尾逗號）修正後再試。"""
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass

    fixed = re.sub(r"([{,]\s*)([A-Za-z_$][\w$]*)\s*:", r'\1"\2":', text)
    fixed = re.sub(r",\s*([}\]])", r"\1", fixed)
    try:
        return json.loads(fixed)
    except json.JSONDecodeError as e:
        context = fixed[max(0, e.pos - 60):e.pos + 60]
        sys.exit(f"{var_name} 無法轉成 JSON：{e}\n附近內容：{context!r}")


def normalize_store(raw):
    store = {KEY_ALIASES.get(k, k): v for k, v in raw.items()}
    store["name"] = store["name"].strip()
    for key in ("lat", "lon"):
        if store.get(key) is not None:
            store[key] = float(store[key])
    store["type"] = STORE_TYPES.get(store["name"], "一般")

    ordered = {k: store[k] for k in FIELD_ORDER if k in store}
    ordered.update({k: v for k, v in store.items() if k not in ordered})
    return ordered


def insert_new_store(stores):
    """把新店插在同縣市最後一間店的後面，region 沿用舊資料的寫法（台／臺）。"""
    if any(s["name"] == NEW_STORE["name"] for s in stores):
        return

    region = "台南市"
    insert_at = len(stores)
    for i, s in enumerate(stores):
        if s.get("region", "").replace("臺", "台").startswith("台南"):
            region = s["region"]
            insert_at = i + 1

    stores.insert(insert_at, normalize_store({**NEW_STORE, "region": region}))


def validate(stores):
    problems = []

    if len(stores) != EXPECTED_STORE_COUNT:
        problems.append(f"分店數量是 {len(stores)}，應該是 {EXPECTED_STORE_COUNT}")

    names = [s["name"] for s in stores]
    duplicates = sorted({n for n in names if names.count(n) > 1})
    if duplicates:
        problems.append(f"店名重複：{duplicates}")

    for s in stores:
        missing = set(FIELD_ORDER) - s.keys()
        if missing:
            problems.append(f"{s['name']} 缺少欄位：{sorted(missing)}")
            continue
        if not (21 <= s["lat"] <= 26.5 and 118 <= s["lon"] <= 122.5):
            problems.append(f"{s['name']} 座標不在台灣範圍（lat/lon 寫反？）：{s['lat']}, {s['lon']}")

    unknown = sorted(set(STORE_TYPES) - set(names))
    if unknown:
        problems.append(f"STORE_TYPES 中這些店名在資料裡找不到：{unknown}")

    return problems


def write_json(path, data, compact=False):
    with path.open("w", encoding="utf-8") as f:
        if compact:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
        else:
            json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")


def main():
    if NEW_STORE["lat"] is None or NEW_STORE["lon"] is None:
        sys.exit("請先在 NEW_STORE 填入台南新市店的 lat / lon")

    source = OLD_HTML.read_text(encoding="utf-8")

    counties = parse_js_literal(extract_literal(source, "TAIWAN_COUNTIES"), "TAIWAN_COUNTIES")
    labels = parse_js_literal(extract_literal(source, "COUNTY_LABELS"), "COUNTY_LABELS")
    raw_stores = parse_js_literal(extract_literal(source, "stores"), "stores")

    stores = [normalize_store(s) for s in raw_stores]
    insert_new_store(stores)

    problems = validate(stores)
    if problems:
        print("資料有問題，沒有寫入檔案：")
        for p in problems:
            print(" -", p)
        sys.exit(1)

    DATA_DIR.mkdir(exist_ok=True)
    write_json(DATA_DIR / "counties.json", counties, compact=True)
    write_json(DATA_DIR / "county-labels.json", labels)
    write_json(DATA_DIR / "stores.json", stores)

    type_counts = {}
    for s in stores:
        type_counts[s["type"]] = type_counts.get(s["type"], 0) + 1
    print(f"完成：{len(stores)} 間分店，類型統計 {type_counts}")


if __name__ == "__main__":
    main()