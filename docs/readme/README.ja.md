<h1 align="center">Power Timeline</h1>

<p align="center">
  Steam Deck 向けのリアルタイム・ハードウェア透視、バッテリータイムライン、ゲーム別消費電力＆駆動時間、充電制御プラグイン（<a href="https://github.com/SteamDeckHomebrew/decky-loader">Decky Loader</a>）。
</p>

<p align="center">
  <a href="../../README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.pt.md">Português</a> · <a href="./README.es.md">Español</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.ko.md">한국어</a>
</p>
<p align="center">
  <a href="#features">主な機能</a> · <a href="#install">インストール</a> · <a href="#good-to-know">知っておきたいこと</a> · <a href="#license">ライセンス</a> · <a href="../../CHANGELOG.md">更新履歴</a>
</p>

<p align="center">
  <img src="../qam-menu-ja.jpg" alt="Power Timeline クイックアクセスメニューのプレビュー" width="640"><br>
  <sub>画像は 0.3.x のものです。0.4.0 では対話型のハードウェア透視ステージ、インライン充電制限スライダー、折りたたみ式国旗言語ボタンへ刷新されました。</sub>
</p>

メニューを閉じてもバックグラウンドで記録が続くため、バッテリーの劣化具合、電力の使われ方、各ゲームの満充電あたりの実測駆動時間をいつでも振り返れます。

<h2 id="features">主な機能</h2>

### クイックアクセスメニュー（QAM）
- **リアルタイム・ハードウェア透視**：本体の温度、ファン動作、接続中の周辺機器をひと目で確認。APU、メモリ（使用中 / VRAM / zram）、バッテリー、ファン、Wi-Fi、NVMe SSD、microSD、USB-C / 充電器 / ドック / 外部ディスプレイ、Bluetooth、操作部を選ぶと、その場で詳細シートを開けます。
- **よく使う操作をすぐ手元に**：**Steam 充電制限**のオン/オフと上限スライダー、**直近 24 時間のバッテリー推移**、左下端の国旗ボタンから右へ開く 6 言語切替（**B** または **上** で閉じる）をまとめて配置しています。

### フル画面ページ（`1280×800` に最適化された 5 ページ）
- **バッテリータイムライン**：直近 1・3・7 日間の残量と本体電力を、ゲーム実行・電源切替・スリープと重ねて表示。イベントピッカーで目的の時点へすぐ移動できます。
- **ハードウェア透視**：リアルタイム透視図、APU 電源レール＆4 コア統計、USB-C 電力配分、ファン制御（**システム自動** / **最大速度**）、チップ・バッテリー・Wi-Fi・SSD の 4 系統温度履歴を統合。
- **ゲーム履歴**：満充電時の駆動時間推定、平均電力、累計電力量、最近プレイ順で並べ替え。一覧の主要値は本体全体のバッテリー放電実測に統一し、詳細グラフに **本体全体 / APU / 周辺機器** を同時描画します。
- **電源とバッテリー**：現在の満充電容量と設計容量の比較、日次バッテリー健康度履歴に加え、充電制限と**セーリングモード**（例：上限 80%・差 10% なら 70% まで下がってから 80% まで充電し、能動放電はしません）を備えます。
- **設定**：カテゴリ別のストレージ使用量確認と個別削除、言語や °C/°F の切替、オフラインのオープンソースライセンスと**数値の説明**を収録。

> **コントローラー操作**：フル画面では左メニューで **A** を押すと右の本文へ移り、**B** で左メニューへ戻り、もう一度 **B** でそのまま QAM へ戻れます。

<h2 id="install">インストール</h2>

事前に [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation) が必要です。

1. [最新リリース](https://github.com/ZacharyQin/power-timeline/releases/latest) から **`power-timeline-<version>.zip`** をダウンロードします（`-sources.zip` や `Source code (zip)` ではありません）。
2. Steam Deck で **Decky 設定 → 一般** を開き、**開発者モード**を有効にします。
3. **開発者 → ZIP ファイルからプラグインをインストール** からダウンロードした ZIP を選択します。

**更新とデータ**
- アップデートは新しい ZIP を上書きインストールするだけで、履歴と設定が引き継がれます。
- データはすべて本体内の `~/homebrew/data/power-timeline/` に保存されます。電力履歴は上限 256 MiB に達すると古い記録から自動整理されるため、ストレージを圧迫しません。
- プラグインをアンインストールしても履歴は残ります。不要なデータは**設定**画面からカテゴリ別に削除できます。

<h2 id="good-to-know">知っておきたいこと</h2>

- **本体全体の電力と駆動時間**：バッテリー単独で放電している区間のみ集計します。電源接続中は充電電力を本体消費とみなさず、入力電力とハードウェア統計を表示します。
- **ゲーム別消費電力**：プロセスごとの CPU/GPU 値は活動重み付けによる推定です（画面などの周辺消費は含みません）。一覧の平均電力と満充電駆動時間は本体全体の実測放電に基づきます。
- **権限と安全性**：ネイティブ Rust バックエンドはセンサー読み取りとファン／充電制御のためのみ root で動作します。充電制限は Steam 本体と連動し、セーリングモードや最大ファン速度をオフにするかプラグインを終了するとシステム既定へ戻ります。
- **プライバシー**：データはすべて Steam Deck 本体にのみ保存され、外部へ送信されません。
- **対応機種**：主に Steam Deck OLED（`Galileo`）で実機検証しています。LCD（`Jupiter`）も識別しますが、全シナリオの実機確認は未完了です。
- **多言語対応**：英語、簡体字中国語、ポルトガル語、スペイン語、日本語、韓国語に対応。手動で選ぶまでは Steam の表示言語に従います。

<details>
<summary>ソースからのビルド（開発者向け）</summary>

Node.js 22、pnpm 8、Python 3.12+、Rust 1.89.0、Zig 0.14.1、および Linux の `bubblewrap` / `dbus-daemon` が必要です。

```sh
python3 -m venv .venv-test
. .venv-test/bin/activate
python -m pip install -r requirements-test.txt -r requirements-build.txt
pnpm install --frozen-lockfile --registry=https://registry.npmjs.org
pnpm check:release
pnpm build
pnpm test:unit
pnpm package
```

E2E テスト、カバレッジ基準、ソース再ビルド検証については [TESTING.md](../../TESTING.md) を参照してください。

</details>

<h2 id="license">ライセンス</h2>

ソフトウェアは [BSD 3-Clause](../../LICENSE) ライセンスです（Copyright © 2026 Zachary）。Valve・SteamOS・Decky とは無関係の独立したコミュニティプラグインです。

<details>
<summary>サードパーティ表記と再ビルド用ソース</summary>

プラグイン内の **設定 → オープンソースライセンス** からすべてのクレジットとライセンス全文をオフラインで閲覧できます（`dist/notices.json` 同梱）。Valve 公開 CAD を基にしたハードウェア図版は別途 **CC-BY-NC-SA-4.0** が適用されます（[`licenses/`](../../licenses/) 参照）。各リリースには対応する `power-timeline-<version>-sources.zip` と[再ビルド手順](../../licenses/REBUILD.txt)を同梱しています。

</details>
