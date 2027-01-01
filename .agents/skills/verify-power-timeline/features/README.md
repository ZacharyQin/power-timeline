# Power Timeline verification map

This directory documents the user-facing behavior and DOM/focus contracts of Power Timeline across its QAM panel and 6 full-page views. Read this index before editing a view, then follow the matching feature recipe.

## Baseline preconditions

- `.agents/skills/verify-power-timeline/scripts/verify-doctor.sh` exits `0`.
- For headless verification, run `pnpm test` (`tests/browser/suite.ts`); for live SteamOS verification, install `dist/power-timeline-<version>.zip` and connect via Steam CEF Remote Debugging (`:8080`) or a compatible CDP client.
- Set `RUN_ID=$(date -u +%Y%m%dT%H%M%SZ)` when archiving screenshots under `evidence/verify-$RUN_ID/`.

## Walkthrough conventions

- Start from QAM closed unless the feature states otherwise.
- Prefer stable `data-*` attributes and exact ARIA roles/names over positional `nth-child` selectors when UI language may vary across the 6 locales.
- Inspect both Steam native focus (`.gpfocus`) and DOM focus (`document.activeElement`) when verifying gamepad navigation.
- Restore any mutated user settings (locale, haptics, right-stick scroll, charge limit) after testing.

## Proof and skip reporting

- Capture both DOM/focus state and a rendered screenshot for visual layout changes.
- Inspect every captured PNG visually before marking a check passed.
- Report any skipped or unreachable hardware entry point with the exact unmet precondition (for example, AC charger unplugged when verifying external-power flow arrows).

## Feature entry contract

Each feature file uses four H2 sections in order:
1. `Sub-features`
2. `How to get to it (user POV)`
3. `Verification walkthrough`
4. `Gotchas`

## Features

- [QAM hardware stage](./qam-hardware-stage.md) covers interactive hardware twin, inline charge limit, haptics toggle, and single-flag language tray.
- [Battery timeline](./battery-timeline.md) covers 1d/3d/7d ranges, hardware power domains chip toggle, chart scrub, and event filmstrip.
- [Hardware X-Ray](./hardware-xray.md) covers 4 hardware probes (overview, APU, USB-C, fan), gauges, energy-flow directions, and 4-channel temperature plot.
- [Game history](./game-history.md) covers sort/tier filters, unclipped game rail scrolling, dossier metrics, and session trace scrubber.
- [Settings and licenses](./settings-and-licenses.md) covers 2-column settings navigation, 3x2 locale grid 2D focus + unified mint ring, toggles, storage management, and 2-column licenses catalog.
- [Gamepad tester](./gamepad-tester.md) covers built-in handheld & external controllers (DualSense, Xbox, Switch Pro, Joy-Con L/R/L+R, generic third-party), capability-composed layout, scroll lock, independent haptics/LED restore, and evdev-first Joy-Con fidelity.
