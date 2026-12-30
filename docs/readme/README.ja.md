<h1 align="center">Power Timeline</h1>

<p align="center">
  Steam Deck および SteamOS 携帯機向けリアルタイム・ハードウェア透視、バッテリータイムライン、ゲーム別消費電力、コントローラーテスト、充電制御＆Home Assistant MQTT 連携プラグイン（<a href="https://github.com/SteamDeckHomebrew/decky-loader">Decky Loader</a>）。
</p>

<p align="center">
  <a href="../../README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.zh-TW.md">繁體中文</a> · <a href="./README.pt.md">Português</a> · <a href="./README.es.md">Español</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.ko.md">한국어</a>
</p>
<p align="center">
  <a href="#features">機能</a> · <a href="#install">インストール</a> · <a href="#notes">補足</a> · <a href="#license">ライセンス</a> · <a href="../../CHANGELOG.md">更新履歴</a>
</p>

<p align="center">
  <img src="../qam-en.jpg" alt="Power Timeline クイックアクセスメニュー" width="680">
</p>
<p align="center">
  <img src="../hardware-en.jpg" alt="ハードウェア透視" width="49%">
  <img src="../games-en.jpg" alt="ゲーム履歴" width="49%">
</p>

<h2 id="features">機能</h2>

- **クイックアクセスメニュー**：対話型ハードウェア透視（温度・電力・メモリ・ストレージ・USB-C・Bluetooth・操作部をその場で確認）、充電制限スライダー、24 時間推移グラフ、7 言語切替。
- **バッテリータイムライン**：1 / 3 / 7 日間の残量と本体電力グラフに、ゲーム実行・電源切替・スリープ区間を表示。
- **ハードウェア透視**：APU 電源レールと 4 コア統計、USB-C 電力配分、ファン制御（自動 / 最大速度）、4 系統温度履歴（チップ・バッテリー・Wi-Fi・SSD）。
- **ゲーム履歴**：満充電駆動時間・平均電力・累計電力量・最近プレイ順で並べ替え；詳細グラフで本体全体・APU・周辺機器を同時比較。
- **電源とバッテリー**：日次バッテリー健康度履歴、充電制限、セーリングモード（設定した上下限で充電を自動制御、能動放電なし）。
- **コントローラーテスト**：内蔵および USB/Bluetooth コントローラーのボタン・スティック・トリガー・トラックパッド・3D ジャイロ・振動・LED を検証し、終了時に自動復元。
- **設定＆スマートホーム**：任意の LAN MQTT / Home Assistant 自動検出、署名付きプラグイン内自動更新、プライバシー配慮の診断 QR エクスポート、カテゴリ別ストレージ削除、°C/°F・7 言語切替、オフラインライセンス表示。

<h2 id="install">インストール</h2>

事前に [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation) が必要です。

1. [最新リリース](https://github.com/ZacharyQin/power-timeline/releases/latest)から **`power-timeline-<version>.zip`** をダウンロード（`-sources.zip` や `Source code` ではありません）。
2. **Decky 設定 → 一般** で **開発者モード** をオンにします。
3. **開発者 → ZIP ファイルからプラグインをインストール** で ZIP を選択します。

上書きインストールで履歴を保ったまま更新できます。データは本体内 `~/homebrew/data/power-timeline/` に保存されます（直近 7 日間 1 秒・7〜30 日 1 分・30 日超 5 分の 3 段階高密度履歴、256 MiB 上限、アンインストール時も保持）。

<h2 id="notes">補足</h2>

- 本体全体の電力と満充電駆動時間はバッテリー単独放電時のみ集計します。プロセス別 CPU/GPU は活動重み付け推定です。
- Rust バックエンドはセンサー取得とファン／充電制御のためのみ root で動作し、無効化や終了時にシステム既定へ戻します。
- 記録はすべて端末内に保存され、任意の LAN MQTT ブローカーを有効化しない限り外部送信はありません。
- Steam Deck OLED（`Galileo`）・LCD（`Jupiter`）に加え、ASUS ROG Ally / Ally X、MSI Claw A1M / Claw 8 AI+ などの SteamOS/Bazzite 携帯機向け透視モデルとテレメトリに対応。

<details>
<summary>ソースからビルド</summary>

Node.js 22、pnpm 8、Python 3.12+、Rust 1.89.0、Zig 0.14.1、`bubblewrap` / `dbus-daemon` が必要です。

```sh
python3 -m venv .venv-test && . .venv-test/bin/activate
python -m pip install -r requirements-test.txt -r requirements-build.txt
pnpm install --frozen-lockfile --registry=https://registry.npmjs.org
pnpm check:release && pnpm build && pnpm test:unit && pnpm package
```

E2E テストと検証手順は [TESTING.md](../../TESTING.md) を参照してください。

</details>

<h2 id="license">ライセンス</h2>

[BSD 3-Clause](../../LICENSE)（Copyright © 2026 Zachary）。Valve・SteamOS・Decky とは無関係の独立プラグインです。

<details>
<summary>サードパーティ表記とソース</summary>

詳細はプラグイン内の **設定 → オープンソースライセンス**（`dist/notices.json`）で確認できます。Valve 公開 CAD 由来の図版は **CC-BY-NC-SA-4.0**（[`licenses/`](../../licenses/)）。各リリースに `power-timeline-<version>-sources.zip` と[再ビルド手順](../../licenses/REBUILD.txt)を同梱しています。

</details>
