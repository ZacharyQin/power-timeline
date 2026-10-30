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

This picture is the Quick Access menu while the Deck is plugged in. It shows the current battery, the small power-flow picture, Steam's charge limit, and the last 24 hours. The watt figures in the picture are not whole-device power.

<h2 id="what">What you see</h2>

**How much can the battery hold now?**

Compare the current full-charge capacity, design capacity, and capacity ratio for a reference when checking for capacity loss. This is about how much the battery can hold when full, not how much charge is left right now.

On **Power and battery**, the **Battery health history** curve shows the full-charge/design capacity ratio over 30 days, 90 days, one year or all recorded days. The backend keeps the last valid reading for each local calendar day, including with the page closed. Daily health history is stored separately in `battery-health.sqlite3` and survives rolling power-history cleanup; unobserved days stay disconnected.

**How does the battery drain while idle and while gaming?**

Look back over the last 1, 3, or 7 days of battery level alongside game activity, power-source changes, and sleep periods to see when the charge dropped and what was happening then. For sleep periods, you can compare the battery levels before and after sleep; there is no continuous sampling or energy calculation during that interval. Game history also shows each game’s energy estimate.

The Quick Access menu (QAM) also shows the current battery level, a small power-flow picture, and battery details, and lets you turn Steam’s charge limit on or off. While charging, when the system provides an estimate, you can also see about how long until full.

**Sailing Mode** is below the battery information on the **Power and battery** page, not in QAM, and is off by default. Enable Steam's charge limit first; it supplies the upper threshold. With Sailing Mode off, set Delta in percentage points; the lower threshold is calculated as the upper threshold minus Delta, not set separately. For example, an 80% upper limit and a 10-point Delta give a 70% lower limit. The controller waits when enabled or reconnected inside the interval, requests charging at or below the lower threshold, and keeps charging until the upper threshold. It does not actively discharge the battery.

The backend runs independently of open pages. Disabling the mode or unloading the plugin restores its previous hardware limit; changing Steam's charge settings ends control without overwriting the new setting. During sleep only the last hardware limit remains: this is not firmware-level dual-threshold control. Full physical charge-cycle, sleep/wake, and reboot acceptance is still pending; unit tests do not establish those behaviors on the device.

Select **QAM component order** at the bottom to sort all 10 components directly on the QAM page, without a separate dialog. Use up/down to select a component, **A** to pick it up, up/down to move it, then **A** to put it down. **B** undoes the current lift; when nothing is lifted it cancels the entire draft. **X** saves and exits, and **Y** restores the default draft. Native keyboard hints are shown as well. While sorting, the component contents remain visible but their normal actions are disabled; touch/mouse users can tap a component and use its inline movement buttons. Hidden components retain a named slot. Saving remembers the order on this Deck, and new components are appended to saved orders.

**Fan control** shares the existing fan-curve component in QAM: a fan-icon heading followed by only two tabs, **System automatic** and **Maximum speed**. L1/R1 hints, the dropdown, RPM row and explanation paragraph are omitted. Left/right only moves focus; press **A** to confirm the mode. The complete matching chart appears only in confirmed automatic mode and is hidden in maximum mode; moving focus does not change it. The saved component position remains unchanged. Maximum requests 7300 RPM; this is not a guarantee of the measured speed.

Maximum continues with QAM closed. Choosing automatic or unloading the plugin restores the previous OS or EC automatic mode. An independent systemd worker and exit cleanup handle backend loss; low-power download mode and detected external controllers take priority rather than being overwritten. The official curve and service enablement are not changed. A logind delay inhibitor requests restoration before sleep, and maximum is never resumed automatically after restart. Controlled sleep/reboot and physical controller/touchscreen acceptance are still pending.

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
2. Move focus to Last 24 hours and press the confirm button (A) to open the battery timeline.
3. At the top of the page, select Last 1 day, Last 3 days, or Last 7 days. Move focus onto the curve and use left and right to look at a moment. The chart shows battery and power then. If a game was being recorded, its icon and name are shown.
4. Select Game history.
5. Back in the Quick Access menu, focus the small power-flow picture and press confirm to open power flow. Focus Battery and press confirm to open power and battery.

The first time it is turned on, there is no earlier history. Use from before it was enabled is not filled in.

Charts obey their sample budget: 288 in QAM and 600 on timeline and session-detail pages. They retain real endpoints, boundaries and extrema when the budget permits. If those exceed the budget, omitted boundaries stay disconnected rather than creating false continuity. Events, energy and covered time still use the complete history.

Steam and non-Steam games use their current Steam library names and custom icons throughout QAM, history and timelines. Saved shortcut names also fill matching existing records without creating another session or changing energy totals. If library metadata is unavailable, the recorded name remains. Successfully displayed icons are saved per Steam account and game in `game-icons.sqlite3`. Current custom and native icons take priority; when their sources disappear, the saved image is used before the gamepad placeholder, including after plugin restarts.

<details>
<summary>Touchscreen and other controls</summary>

- Tap Last 24 hours to open the timeline. Tap the small power-flow picture to open power flow. Tap Battery to open power and battery.
- Left and right on the 24-hour chart in the Quick Access menu only place a temporary marker. They do not open the timeline.
- On the timeline curve, a sideways drag selects a moment. A tap that does not slide does not.

</details>

<h2 id="limits">Please note</h2>

- Whole-device power is available only when battery discharge is confirmed. While plugged in, it is unknown. Charge power, net battery power, and APU power are not used instead.
- Game energy is an estimate. Two games running at once do not each receive the whole-device total.
- A missing number stays unknown. It is not shown as 0. Time to full comes from the system's estimate. It is not an exact countdown.
- The charge limit only toggles Steam's existing switch. The percentage is still changed in Steam.
- Records stay on the device. They are not uploaded.
- Tried on one Steam Deck (Galileo). Other models are unverified.

<details>
<summary>What the energy estimate includes</summary>

The game-energy estimate covers CPU and GPU energy that can be split by process activity. It is not the whole-device energy of running that game. It does not include the screen, the separately read SoC power, or system use that was not assigned to the game.

</details>

<h2 id="language">Language</h2>

It follows Steam's interface language until you choose one.

You can choose Simplified Chinese, English, Portuguese, Spanish, Japanese, and Korean. By default, a row of flags sits near the bottom of the Quick Access menu; on full pages it stays at the bottom. Left, right, or a sideways swipe only moves the highlight. Confirm switches the language. The hint uses that flag's language. The choice is remembered.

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
