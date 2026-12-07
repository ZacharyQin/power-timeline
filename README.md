<h1 align="center">Power Timeline</h1>

<p align="center">
  Live hardware digital twin, battery timeline, game power &amp; runtime tracker, and charge-limit controls for Steam Deck (<a href="https://github.com/SteamDeckHomebrew/decky-loader">Decky Loader</a>).
</p>

<p align="center">
  <a href="./README.md">English</a> · <a href="./docs/readme/README.zh-CN.md">简体中文</a> · <a href="./docs/readme/README.pt.md">Português</a> · <a href="./docs/readme/README.es.md">Español</a> · <a href="./docs/readme/README.ja.md">日本語</a> · <a href="./docs/readme/README.ko.md">한국어</a>
</p>
<p align="center">
  <a href="#features">Features</a> · <a href="#install">Install</a> · <a href="#good-to-know">Good to know</a> · <a href="#license">License</a> · <a href="./CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img src="./docs/qam-menu-en.jpg" alt="Power Timeline Quick Access preview" width="640"><br>
  <sub>Preview from 0.3.x — 0.4.0 upgrades Quick Access with the interactive Hardware Digital Twin stage, inline charge-limit slider, and expandable flag language selector.</sub>
</p>

Power Timeline runs quietly in the background even when the menu is closed, so you can always see how much capacity your battery still holds, where your charge went, and how long each game really lasts on a full charge.

## Features

### Quick Access Menu (QAM)
- **Live Hardware Digital Twin**: A real-time cutaway of your Steam Deck showing live temperatures, fan animation, and connected peripherals. Pick any zone—APU, RAM (active / VRAM / zram), Battery, Fan, Wi-Fi, NVMe SSD, microSD, USB-C / Charger / Dock / External Display, Bluetooth, or onboard controls—to inspect live details right in place.
- **Everyday Controls at Hand**: Toggle and drag **Steam's Charge Limit** right on an inline slider, glance at the **last 24 hours** battery curve, and switch languages from the compact flag button on the bottom-left (expands rightward; press **B** or **Up** to collapse).

### Full-Screen View (5 pages tailored for `1280×800`)
- **Battery Timeline**: Review 1, 3, or 7 days of battery level and whole-device power alongside game sessions, power-source changes, and sleep periods, with quick jumping via the event picker.
- **Hardware X-Ray**: Live hardware cutaway, APU power rails and 4-core telemetry, USB-C power split, fan control (**System automatic** / **Maximum speed**), plus 4-sensor temperature history (chip, battery, Wi-Fi, SSD).
- **Game History**: Sort your library by full-charge runtime estimate, average power, total energy, or recently played. Headline stats use real whole-device battery discharge, while the detail chart plots **Whole-System**, **APU**, and **Peripheral** power together.
- **Power & Battery**: Track current full-charge capacity vs. design capacity and daily battery health history, alongside Charge Limit and **Sailing Mode** (for example, 80% upper limit with a 10% delta waits until battery drops to 70% before charging back to 80%—never actively discharges).
- **Settings**: See storage usage by category and clear any category on demand, switch language or °C/°F, read offline open-source licenses, and view the built-in **How the numbers work** guide.

> **Gamepad tip**: In full-screen view, press **A** on the left menu to enter the page content, **B** to return to the menu, and **B** again to go straight back to QAM.

## Install

Requires [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation).

1. Download **`power-timeline-<version>.zip`** from the [latest release](https://github.com/ZacharyQin/power-timeline/releases/latest) *(do **not** download `-sources.zip` or GitHub's `Source code (zip)`)*.
2. On your Steam Deck, open **Decky Settings → General** and turn on **Developer Mode**.
3. Open **Developer → Install Plugin from ZIP File** and select the downloaded ZIP.

**Updating & Data**
- To update, simply install the newer ZIP over the existing plugin—your history and settings stay intact.
- All data stays locally in `~/homebrew/data/power-timeline/`. Rolling power history is capped at 256 MiB and automatically trims the oldest entries when full, so it will never fill your SSD.
- Uninstalling the plugin keeps your history; you can clear individual categories anytime under **Settings**.

## Good to know

- **Whole-device power & runtime**: Only counted during confirmed battery-only discharge. While plugged in, live input and hardware telemetry are shown instead of substituting charging power for system draw.
- **Game process breakdown**: Per-game CPU/GPU figures are activity-weighted estimates (excluding screen and shared system overhead), while headline game average power and full-charge runtime always come from measured whole-device battery discharge.
- **Permissions & safety**: The native Rust backend runs as root only to read hardware sensors and control fan/charge-limit registers. Charge Limit syncs with Steam's native setting; disabling Sailing Mode or Maximum fan speed—or unloading the plugin—restores system defaults automatically.
- **Privacy**: Everything stays on your Steam Deck. No telemetry or analytics are ever uploaded.
- **Hardware coverage**: Primarily tested on Steam Deck OLED (`Galileo`); LCD (`Jupiter`) is detected and supported, though not every edge case has been tested on physical LCD hardware.
- **Languages**: Available in English, Simplified Chinese, Portuguese, Spanish, Japanese, and Korean. Defaults to your Steam interface language until you pick one manually.

<details>
<summary>Build from source</summary>

Requires Node.js 22, pnpm 8, Python 3.12+, Rust 1.89.0, Zig 0.14.1, and Linux `bubblewrap` / `dbus-daemon` (for fixture tests).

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

See [TESTING.md](./TESTING.md) for the full E2E suite, coverage gates, and matching-source verification.

</details>

## License

Software is licensed under [BSD 3-Clause](./LICENSE) (Copyright © 2026 Zachary). This is an independent community plugin and is not affiliated with Valve, SteamOS, or Decky.

<details>
<summary>Third-party attribution &amp; rebuild sources</summary>

Open **Settings → Open-source licenses** inside the plugin to read full attribution and license texts offline (packaged in `dist/notices.json`). Third-party libraries retain their original licenses; the cutaway hardware artwork adapted from Valve's public Steam Deck CAD is separately licensed under **CC-BY-NC-SA-4.0** (see [`licenses/`](./licenses/)). Every release also ships a matching `power-timeline-<version>-sources.zip` with [rebuild instructions](./licenses/REBUILD.txt).

</details>
