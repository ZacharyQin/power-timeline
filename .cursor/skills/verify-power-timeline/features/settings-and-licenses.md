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

## Driving it with deck-dev

Preconditions:

- `verify-doctor.sh` passes.

- **Open Settings.** Run `"$SDDEV" qam open --plugin "Power Timeline"` and `"$SDDEV" ui click --surface qam --plugin "Power Timeline" --selector 'button[data-qam-nav="settings"]'`. Wait for `.pt-locale-flags`.
- **Verify 2D locale focus.** Focus `.pt-locale-flag[data-locale="zh-cn"]`. Press `DIR_DOWN` (expect `ES`), `DIR_UP` (expect `中文`), `DIR_RIGHT` (expect `EN`), `DIR_DOWN` (expect `日本語`), `DIR_RIGHT` (expect `한국어`), `DIR_UP` (expect `PT`), `DIR_DOWN` (expect `한국어`), `DIR_DOWN` (expect `°C`), `DIR_UP` (expect `한국어`), `DIR_LEFT`, `DIR_LEFT` (expect `ES`), `DIR_LEFT` (expect left storage column). Assert every step with `ui focus-state --surface steam`.
- **Verify focus ring parity.** Return focus to `.pt-locale-flag[data-locale="zh-cn"]` and capture `"$SDDEV" screenshot --layers composed --output "evidence/verify-$RUN_ID/settings-locale-focus.png"`. Visually confirm zero rectangular white Steam focus box and exact rounded mint border parity with `°C/°F` and the switches.
- **Verify Licenses 2D grid.** Click `.pt-settings-about .pt-license-row`, wait for `.pt-license-list`, focus `.pt-license-list > section:nth-child(2) .pt-lic-grid-row:first-child > div:first-child button`, press `DIR_RIGHT` then `DIR_DOWN`, confirm column-aligned vertical move, and capture `"$SDDEV" screenshot --layers composed --output "evidence/verify-$RUN_ID/licenses-grid.png"`.

## Gotchas

- Do not click a locale pill if you only want to verify focus; use `ui focus` + `ui press` so the user's chosen UI language is not mutated.
- On the Licenses page, `.pt-lic-grid-row` matches many rows; wait on `.pt-license-list` (unique) instead.
