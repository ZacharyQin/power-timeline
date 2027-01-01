<h1 align="center">Power Timeline</h1>

<p align="center">
  面向 Steam Deck 與多款 SteamOS 掌機的即時硬體透視、電量時間線、遊戲功耗續航、控制器測試、充電控制與 Home Assistant MQTT 遙測外掛程式（<a href="https://github.com/SteamDeckHomebrew/decky-loader">Decky Loader</a>）。
</p>

<p align="center">
  <a href="../../README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.zh-TW.md">繁體中文</a> · <a href="./README.pt.md">Português</a> · <a href="./README.es.md">Español</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.ko.md">한국어</a>
</p>
<p align="center">
  <a href="#features">功能</a> · <a href="#install">安裝</a> · <a href="#notes">說明</a> · <a href="#license">授權</a> · <a href="../../CHANGELOG.md">更新記錄</a>
</p>

<p align="center">
  <img src="../qam-zh-CN.jpg" alt="Power Timeline 快捷選單" width="680">
</p>
<p align="center">
  <img src="../hardware-zh-CN.jpg" alt="硬體透視" width="49%">
  <img src="../games-zh-CN.jpg" alt="遊戲歷史" width="49%">
</p>

<h2 id="features">功能</h2>

- **快捷選單**：支援 Steam Deck、華碩 ROG Ally 與微星 Claw A1M / 8 AI+ 的 1:1 即時硬體透視（原地查看溫度、功耗、記憶體、儲存空間、USB-C、藍牙與即時按鍵高亮）、充電限制滑桿、24 小時電量曲線與 7 種語言切換。
- **電池時間線**：1 / 3 / 7 天電量與整機功耗曲線，標註遊戲時段、插拔電源與休眠區間。
- **硬體透視**：APU / Intel RAPL 功耗軌與核心遙測、USB-C 功率分流、雙風扇轉速辨識與 Steam Deck 風扇控制，以及晶片、電池、Wi-Fi、SSD 四路溫度歷史。
- **遊戲歷史**：支援 AMD 與 Intel 內顯歸因，可依預估滿電續航時間、平均功率、累計耗電量或最近遊玩時間排序；詳細圖表同時顯示整機、APU 與周邊裝置功耗。
- **電源與電池**：每日電池健康度曲線、充電限制與航行模式（設定上下限自動啟停充電，減少反覆淺充，不主動放電）。
- **控制器測試**：支援內建與 USB / 藍牙外接控制器全按鍵、搖桿死區/圓度、扳機、觸控板、3D 陀螺儀、震動及多品牌燈效/自適應扳機測試，離開時自動還原狀態。
- **設定與智慧家庭**：選用區域網路 MQTT 與 Home Assistant 自動探索、簽章多來源外掛程式內自動更新、去識別化診斷包手機掃碼匯出、依類別清除儲存空間、°C/°F 與離線開源授權。

<h2 id="install">安裝</h2>

需先安裝 [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation)。

1. 前往 [最新 Release](https://github.com/ZacharyQin/power-timeline/releases/latest) 下載 **`power-timeline-<version>.zip`**（不要選 `-sources.zip` 或 `Source code`）。
2. 在 **Decky 設定 → 一般** 中開啟**開發者模式**。
3. 進入 **開發者 → 從 ZIP 檔案安裝外掛程式**，選取 ZIP 完成安裝。

覆蓋安裝即可升級並保留歷史記錄。資料儲存在本機 `~/homebrew/data/power-timeline/`（三層稠密儲存：7 天內 1 秒級、7–30 天 1 分鐘級、30 天以上 5 分鐘級無損統計歸併，上限 256 MiB，解除安裝後仍會保留資料，可在設定中依類別清除）。

<h2 id="notes">說明</h2>

- 整機功耗與滿電續航僅在純電池放電時統計；多程序 CPU/GPU 耗電量為活動加權估算。
- Rust 後端僅以 root 權限讀取硬體感測器及控制風扇與充電上限暫存器，關閉模式或停止載入外掛程式後會自動恢復系統預設值。
- 所有記錄預設僅留在本機，除使用者主動開啟自建區域網路 MQTT 外不傳送資料。
- 已在 Steam Deck OLED（Galileo）與 LCD（Jupiter）實機驗證，並提供華碩 ROG Ally / Ally X、微星 Claw A1M / Claw 8 AI+ 等 SteamOS/Bazzite 掌機的專屬透視模型與感測器支援。

<details>
<summary>從原始碼建置</summary>

需要 Node.js 22、pnpm 8、Python 3.12+、Rust 1.89.0、Zig 0.14.1 及 Linux `bubblewrap` / `dbus-daemon`。

```sh
python3 -m venv .venv-test && . .venv-test/bin/activate
python -m pip install -r requirements-test.txt -r requirements-build.txt
pnpm install --frozen-lockfile --registry=https://registry.npmjs.org
pnpm check:release && pnpm build && pnpm test:unit && pnpm package
```

完整測試與原始碼重建驗證見 [TESTING.md](../../TESTING.md)。

</details>

<h2 id="license">授權</h2>

[BSD 3-Clause](../../LICENSE)（Copyright © 2026 Zachary）。獨立社群外掛程式，與 Valve、SteamOS 或 Decky 官方無關。

<details>
<summary>第三方署名與原始碼包</summary>

在外掛程式內 **設定 → 開源授權** 可離線閱讀全部授權全文（`dist/notices.json`）。改編自 Valve 公開 CAD 的硬體素材另適用 **CC-BY-NC-SA-4.0**（[`licenses/`](../../licenses/)）。每個 Release 均附帶對應原始碼包 `power-timeline-<version>-sources.zip` 與[重建說明](../../licenses/REBUILD.txt)。

</details>
