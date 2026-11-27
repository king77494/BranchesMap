# 六扇門全台分店打卡地圖

在地圖上記錄六扇門全台 104 間分店的造訪進度，多台裝置即時同步。

**線上網址：https://king77494.github.io/BranchesMap/**

![網站截圖](docs/screenshot.png)

## 功能

- 台灣縣市地圖，標示全台 104 間分店，區分已打卡與未打卡
- 點擊分店查看地址、電話，一鍵在 Google 地圖開啟
- 打卡 / 取消打卡，透過 Firestore 在多台裝置即時同步
- 離線也能打卡，恢復連線後自動上傳
- 搜尋店名、地址、縣市（「台」「臺」視為同一字）
- 依縣市篩選，並顯示各縣市打卡進度
- 定位找出離你最近的 3 間未打卡分店
- Email 登入，只有成員名單內的帳號可以打卡，未登入可瀏覽
- 支援手機版，面板可收合

## 使用技術

| 類別 | 技術 |
|---|---|
| 前端 | HTML、CSS、原生 JavaScript（ES Module），不使用框架 |
| 地圖 | [Leaflet](https://leafletjs.com/) 1.9.4，底圖為台灣縣市界線 GeoJSON（不使用線上圖磚） |
| 後端 | [Firebase](https://firebase.google.com/) Authentication、Cloud Firestore（含離線快取） |
| 部署 | GitHub Pages |
| 資料處理 | Python（一次性的資料轉換腳本） |

## 專案結構

```
.
├── index.html              # 頁面結構
├── style.css               # 樣式與手機版排版
├── app.js                  # 主程式（state + render 架構）
├── data/
│   ├── stores.json         # 104 間分店資料
│   ├── counties.json       # 台灣縣市界線 GeoJSON
│   └── county-labels.json  # 縣市名稱標籤位置
└── tools/
    └── extract_data.py     # 從舊版網頁抽出資料的腳本
```

## 本機執行

因為使用 `fetch` 讀取 JSON 與 ES Module，不能直接用 `file://` 開啟，需要開一個本機 HTTP server：

```bash
git clone https://github.com/king77494/BranchesMap.git
cd BranchesMap
python3 -m http.server 8000
```

然後用瀏覽器開啟 http://localhost:8000/

## 設計重點

### State + Render

所有畫面都由一個 `state` 物件決定，任何事件只做兩件事：**修改 state → 呼叫 `render()`**。
`render()` 會一次更新 marker、popup、統計、篩選與列表，避免畫面各部分不同步。

### Firestore 資料結構

```
sixowl/progress   { visited: ["店名", ...] }   ← 打卡紀錄，所有人可讀
members/{uid}     （文件存在即代表有打卡權限）
```

- 打卡 / 取消打卡使用 `arrayUnion` / `arrayRemove`，多台裝置同時操作也不會互相覆蓋
- 寫入權限由 **Firestore Security Rules** 把關，前端的權限檢查只用來決定是否顯示按鈕

## 資料來源

- 分店資訊：[六扇門官網 門市資訊總覽](https://www.6owldoor.com/門市資訊總覽)
- 縣市界線：內政部國土測繪中心
