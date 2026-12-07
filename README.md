<h1 align="center">Power Timeline</h1>

<p align="center">
  Live hardware twin, battery timeline, game power &amp; runtime tracker, and charge-limit controls for Steam Deck (<a href="https://github.com/SteamDeckHomebrew/decky-loader">Decky Loader</a>).
</p>

<p align="center">
  <a href="./README.md">English</a> · <a href="./docs/readme/README.zh-CN.md">简体中文</a> · <a href="./docs/readme/README.pt.md">Português</a> · <a href="./docs/readme/README.es.md">Español</a> · <a href="./docs/readme/README.ja.md">日本語</a> · <a href="./docs/readme/README.ko.md">한국어</a>
</p>
<p align="center">
  <a href="#features">Features</a> · <a href="#install">Install</a> · <a href="#notes">Notes</a> · <a href="#license">License</a> · <a href="./CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img src="./docs/qam-en.jpg" alt="Power Timeline Quick Access Menu" width="680">
</p>
<p align="center">
  <img src="./docs/hardware-en.jpg" alt="Hardware X-Ray" width="49%">
  <img src="./docs/games-en.jpg" alt="Game History" width="49%">
</p>

## Features

- **Quick Access Menu**: Interactive hardware cutaway (inspect live thermals, power, memory, storage, USB-C, Bluetooth, and controls in place), inline Steam charge-limit slider, 24-hour battery curve, and 6-language switcher.
- **Battery Timeline**: 1 / 3 / 7-day battery level and whole-device power curves with game sessions, power-source changes, and sleep periods.
- **Hardware X-Ray**: Live APU rails and 4-core telemetry, USB-C power split, fan control (System automatic / Maximum speed), and 4-sensor temperature history (chip, battery, Wi-Fi, SSD).
- **Game History**: Sort by full-charge runtime estimate, average power, total energy, or recently played; detail chart plots Whole-System, APU, and Peripheral power together.
- **Power & Battery**: Daily battery health history, Charge Limit, and Sailing Mode (auto-start/stop charging within your upper/lower range without active discharging).
- **Settings**: Per-category storage cleanup, language & °C/°F unit, offline open-source licenses, and data guide.

## Install

Requires [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation).

1. Download **`power-timeline-<version>.zip`** from the [latest release](https://github.com/ZacharyQin/power-timeline/releases/latest) *(not `-sources.zip` or `Source code`)*.
2. Enable **Developer Mode** in **Decky Settings → General**.
3. Open **Developer → Install Plugin from ZIP File** and select the ZIP.

Install a newer ZIP over the old one to update without losing data. Everything is stored locally in `~/homebrew/data/power-timeline/` (auto-trimmed at 256 MiB, preserved on uninstall, clearable by category in Settings).

## Notes

- Whole-device power and full-charge runtime are counted only during pure battery discharge; per-process CPU/GPU figures are activity-weighted estimates.
- The Rust backend runs as root only to read sensors and control fan/charge-limit registers; turning off a mode or unloading restores system defaults.
- All records stay local on your Steam Deck—nothing is uploaded.
- Primarily tested on Steam Deck OLED (`Galileo`); LCD (`Jupiter`) is detected.

<details>
<summary>Build from source</summary>

Requires Node.js 22, pnpm 8, Python 3.12+, Rust 1.89.0, Zig 0.14.1, and Linux `bubblewrap` / `dbus-daemon`.

```sh
python3 -m venv .venv-test && . .venv-test/bin/activate
python -m pip install -r requirements-test.txt -r requirements-build.txt
pnpm install --frozen-lockfile --registry=https://registry.npmjs.org
pnpm check:release && pnpm build && pnpm test:unit && pnpm package
```

See [TESTING.md](./TESTING.md) for E2E tests, coverage gates, and source verification.

</details>

## License

[BSD 3-Clause](./LICENSE) (Copyright © 2026 Zachary). Independent community plugin, not affiliated with Valve, SteamOS, or Decky.

<details>
<summary>Third-party attribution &amp; sources</summary>

Full offline notices are available in **Settings → Open-source licenses** (`dist/notices.json`). Hardware cutaway artwork adapted from Valve's public CAD is separately licensed under **CC-BY-NC-SA-4.0** ([`licenses/`](./licenses/)). Matching rebuild sources ship with each release as `power-timeline-<version>-sources.zip` ([instructions](./licenses/REBUILD.txt)).

</details>
