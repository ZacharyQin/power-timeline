# Settings and licenses

Settings provides storage breakdown/cleanup on the left column and interface language (3x2 grid), temperature unit, trackpad haptics switch, right-stick page scroll switch, and open-source licenses on the right column.

## Sub-features

- `settings-locale-2d-focus` moves across the 3x2 language grid strictly by column/row (`zh-cn` DOWN -> `es`, `en` DOWN -> `ja`, `pt` DOWN -> `ko`, and reverse on UP) and exits left cleanly to Storage.
- `settings-focus-ring-parity` renders a rounded mint focus ring (`noFocusRing`) on every language pill matching `°C/°F` and the two switches below it.
- `settings-switches` toggles `data-settings-haptics` and `data-settings-rs-scroll` and persists across reload.
- `licenses-2d-grid` navigates the 2-column open-source licenses catalog via `DIR_RIGHT` / `DIR_LEFT` / `DIR_DOWN` / `DIR_UP` and displays `.pt-license-paragraph` with `noFocusRing`.

## How to get to it (user POV)

- Open QAM `Power Timeline` and select `button[data-qam-nav="settings"]`, or select the fifth item in `.pt-page-nav`.
- Open Licenses from `.pt-settings-about .pt-license-row`.

## Verification walkthrough

Preconditions:

- `verify-doctor.sh` passes.

- **Open Settings.** Trigger `button[data-qam-nav="settings"]` from QAM and wait for `.pt-locale-flags`.
- **Verify 2D locale focus.** Focus `.pt-locale-flag[data-locale="zh-cn"]`. Navigate `DIR_DOWN` (`ES`), `DIR_UP` (`中文`), `DIR_RIGHT` (`EN`), `DIR_DOWN` (`日本語`), `DIR_RIGHT` (`한국어`), `DIR_UP` (`PT`), `DIR_DOWN` (`한국어`), `DIR_DOWN` (`°C`), `DIR_UP` (`한국어`), `DIR_LEFT`, `DIR_LEFT` (`ES`), `DIR_LEFT` (left storage column), confirming `.gpfocus` and `document.activeElement` match at each step.
- **Verify focus ring parity.** Focus `.pt-locale-flag[data-locale="zh-cn"]`, capture a screenshot, and confirm zero rectangular white Steam focus box and exact rounded mint border parity with `°C/°F` and the switches.
- **Verify Licenses 2D grid.** Activate `.pt-settings-about .pt-license-row`, wait for `.pt-license-list`, focus `.pt-license-list > section:nth-child(2) .pt-lic-grid-row:first-child > div:first-child button`, navigate `DIR_RIGHT` then `DIR_DOWN`, confirm column-aligned vertical movement, and capture a screenshot.

## Gotchas

- Move focus without activating locale pills when checking 2D navigation so the user's chosen UI language is not mutated.
- On the Licenses page, `.pt-lic-grid-row` matches many rows; wait on `.pt-license-list` (unique) instead.
