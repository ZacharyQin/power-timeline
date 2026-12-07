<h1 align="center">Power Timeline</h1>

> “Has my Steam Deck’s battery lost capacity? How much can it hold on a full charge now?”
>
> “Where did all my battery charge go? How much drained while the Deck was idle, and how much did gaming use?”

Power Timeline is a Decky plugin for Steam Deck. It lets you compare the battery’s full-charge capacity with its design capacity and puts battery level, game activity, and sleep periods on a single timeline. See how much energy your battery can hold now, then look back at when its charge was used. Recording continues after you close the page.

<p align="center">
  <a href="./README.md">English</a> · <a href="./docs/readme/README.zh-CN.md">简体中文</a> · <a href="./docs/readme/README.pt.md">Português</a> · <a href="./docs/readme/README.es.md">Español</a> · <a href="./docs/readme/README.ja.md">日本語</a> · <a href="./docs/readme/README.ko.md">한국어</a>
</p>
<p align="center">
  <a href="#what">What you see</a> · <a href="#install">Install</a> · <a href="#try-it">First use</a> · <a href="#limits">Please note</a> · <a href="#language">Language</a> · <a href="./CHANGELOG.md">Changelog</a>
</p>
<p align="center">
  <img src="./docs/qam-menu-en.jpg" alt="Power Timeline in the Quick Access menu: battery, the small power-flow picture, Steam's charge limit, and the last 24 hours" width="640">
</p>

Quick Access menu preview (screenshots from 0.3.x; 0.4.0 introduces the interactive Hardware Digital Twin stage, inline charge-limit slider, and compact flag language selector).

<h2 id="what">What you see</h2>

**Interactive Hardware Digital Twin in the Quick Access menu (QAM)**

Open **Power Timeline** in the Quick Access menu to inspect a live cutaway stage of your Steam Deck with thermal visualization and animated fan speed. Select individual zones—APU, system memory (active / VRAM / zram), battery, cooling fan, Wi-Fi, NVMe SSD, microSD, USB-C / charger / dock / external display, Bluetooth peripherals, and onboard controls—to open an in-place detail sheet without leaving QAM.

Below the stage, QAM also shows live battery status, an inline **Steam Charge Limit** toggle and slider rail, the **24-hour battery curve**, and a compact bottom navigation bar (**Language flag**, **Battery Timeline**, **Game History**, **Settings**).

**Five full-screen views tailored for Steam Deck (`1280×800`)**

- **Battery Timeline**: Look back over the last 1, 3, or 7 days of battery level and whole-device power alongside game activity, power-source changes, and sleep periods, with a dedicated event picker.
- **Hardware X-Ray**: Compare the live hardware cutaway, APU rails and four-core telemetry, USB-C power split, fan control (**System automatic** / **Maximum speed**), and four-sensor temperature history (chip, battery, Wi-Fi, SSD) over 1h, 1d, 3d, or 7d.
- **Game History**: Browse a compact game library sorted by full-charge runtime estimate, effective average power, cumulative energy, or recently played. All headline figures use measured whole-device battery discharge, while the detail chart plots **Whole-System**, **APU**, and **Peripheral** power together.
- **Power & Battery**: Compare current full-charge capacity, design capacity, and daily **Battery health history** (stored separately in `battery-health.sqlite3`), alongside Steam's Charge Limit and **Sailing Mode** (hysteresis upper/lower charging range; off by default, never actively discharges).
- **Settings**: Inspect storage usage by category and clear individual data stores (power & game history, battery health, icon cache, migration backups, or settings), switch language or °C/°F units, read offline **Open-source licenses**, and open **How the numbers work**.

**Fan control & Sailing Mode safety**

Both **Maximum fan speed** (requests 7300 RPM) and **Sailing Mode** run in the native Rust backend independently of open pages. Disabling either mode or unloading the plugin restores the previous OS/EC automatic fan mode or hardware charge limit, and external changes in Steam settings take priority rather than being overwritten.

<h2 id="install">Install</h2>

### Install Decky first

If Decky is not installed, follow the official [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation) instructions. The same instructions are on the [wiki](https://wiki.deckbrew.xyz/en/user-guide/install).

### Download the package

Open the [latest release](https://github.com/ZacharyQin/power-timeline/releases/latest). Download `power-timeline-<version>.zip` for installation. The separate `power-timeline-<version>-sources.zip` is for rebuilding. Do not download Source code (zip). That archive is the source tree, and Decky cannot install it.

If you downloaded the ZIP on another computer, copy it onto the Steam Deck.

### Install it in Decky

The menu names below are the English labels in Decky's interface. This plugin is not in the store, so it has to be installed from a ZIP.

1. Press the Quick Access button, open the Quick Access menu, and move to the plug icon. The title should say Decky. If a plugin is already open, press the arrow on the left of the title until it says Decky.
2. Select the gear. Its hint is "Open Decky Settings".
3. Open General. Under Other, turn on Developer mode.
4. Developer then appears in the list on the left. Open it.
5. Under Third-Party Plugins, find Install Plugin from ZIP File and select Browse.
6. The dialog says the Decky team has not reviewed this plugin. The first time, wait about 5 seconds before you can continue.
7. Select `power-timeline-<version>.zip`.

After it is installed, go back to the list under the plug icon and open **Power Timeline**.

The backend runs as root so it can read hardware. It does not change system power policy by itself, and it does not change other plugins.

### Update and uninstall

To update, download the new `power-timeline-` ZIP from the same latest-release page and install it again with the steps above.

Uninstall from Plugins in Decky's settings. Uninstalling does not delete history. History is usually in `~/homebrew/data/power-timeline/`. To clear the history as well, you can delete that data directory.

History uses native SQLite numeric columns, a string dictionary, and relational error/reason tables, not per-sample JSON. Upgrading an old JSON database validates a separate new database and keeps a complete `timeline.pre-typed-*.sqlite3` backup before switching atomically, without reducing sampling precision. Since 0.3.3, the active database is capped at 256 MiB: when full, it evicts the oldest batch in ingestion order together with related records, reuses freed pages, and keeps recording. Truncated sessions are marked partial and their energy totals cover only retained intervals; the latest sample endpoint is kept. Rollback backups are not automatically deleted; backups and transaction journals use additional disk space. Before downgrading, stop the plugin and restore the matching old database backup as well—do not downgrade only the code.

<h2 id="try-it">First use</h2>

1. Open the Quick Access menu, move to the plug icon, and select **Power Timeline**.
2. Focus the hardware stage to inspect individual components in place, or move down to adjust Steam's charge limit and view the 24-hour battery curve.
3. Use the bottom bar to jump into **Battery Timeline**, **Game History**, or **Settings** (or open **Power & Battery** from the Battery card).
4. Inside the full-page interface, press **A** on the left navigation menu to enter the page content, **B** to return to the left menu, and **B** again to return straight back to QAM.

The first time it is turned on, there is no earlier history. Use from before it was enabled is not filled in.

Charts obey their sample budget: 288 in QAM and 600 on timeline and session-detail pages. They retain real endpoints, boundaries and extrema when the budget permits. If those exceed the budget, omitted boundaries stay disconnected rather than creating false continuity. Events, energy and covered time still use the complete history.

Steam and non-Steam games use their current Steam library names and custom icons throughout QAM, history and timelines. Saved shortcut names also fill matching existing records without creating another session or changing energy totals. If library metadata is unavailable, the recorded name remains. Successfully displayed icons are saved per Steam account and game in `game-icons.sqlite3`. Current custom and native icons take priority; when their sources disappear, the saved image is used before the gamepad placeholder, including after plugin restarts.

<h2 id="limits">Please note</h2>

- Whole-device power is available only when battery discharge is confirmed. While plugged in, it is unknown. Charge power, net battery power, and APU power are not used instead.
- Game energy is an estimate. Two games running at once do not each receive the whole-device total.
- A missing number stays unknown. It is not shown as 0. Time to full comes from the system's estimate. It is not an exact countdown.
- Steam's charge limit toggle and percentage slider sync with Steam's native setting; Sailing Mode uses that native upper limit together with your configured Delta.
- Records stay on the device. They are not uploaded.
- Tried on one Steam Deck (Galileo). Other models are unverified.

<details>
<summary>What the energy estimate includes</summary>

The game-energy estimate covers CPU and GPU energy that can be split by process activity. It is not the whole-device energy of running that game. It does not include the screen, the separately read SoC power, or system use that was not assigned to the game.

</details>

<h2 id="language">Language</h2>

It follows Steam's interface language until you choose one.

You can choose Simplified Chinese, English, Portuguese, Spanish, Japanese, and Korean. In the Quick Access menu, select the single flag button on the far left of the bottom bar to expand the scrollable language tray rightward (**B** or **Up** collapses it). You can also switch languages at any time in **Settings**. The choice is remembered.

This document is in the same six languages. Use the links at the top.

<details>
<summary>How Steam languages map</summary>

| Flag | Interface | Steam language |
| --- | --- | --- |
| China | Simplified Chinese | Simplified, Traditional, and other Chinese |
| United States | English | English, and any language not listed below |
| Portugal | Portuguese | Portuguese and Brazilian Portuguese share this text |
| Spain | Spanish | Spanish and Latin American Spanish share this text |
| Japan | Japanese | Japanese |
| South Korea | Korean | Korean |

</details>

<details>
<summary>Build from source</summary>

Node.js 22, pnpm 8, Python 3.12+, Rust 1.89.0, Linux bubblewrap/DBus, and Zig 0.14.1 are required.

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

`pnpm build` writes the size-optimized Rust backend and frontend. `pnpm package` creates the runtime ZIP and separate matching-source ZIP. Do not put the database in the plugin directory.

See [Testing Power Timeline](./TESTING.md) for deterministic fixtures, unit/integration tests, full-page E2E, coverage gates and matching-source verification.

</details>

## License

[BSD 3-Clause](./LICENSE) covers this project's software. Copyright (c) 2026, Zachary. This is an independent plugin, not an official Valve, SteamOS, or Decky project.

Open **Settings → Open-source licenses** inside the full-page interface to read component attribution and original license texts offline. The build derives the list from bundled code and separates host/system components and icon/artwork licenses. Third-party code retains its own terms; the Valve-CAD-derived hardware artwork is under separate **CC-BY-NC-SA-4.0** terms, not BSD. Original notices are in [`licenses/`](./licenses/), and the installed package includes `dist/notices.json`. The same release provides `power-timeline-<version>-sources.zip` with matching application/Decky API source and [rebuild instructions](./licenses/REBUILD.txt).
