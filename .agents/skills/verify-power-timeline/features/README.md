# Power Timeline verification map

This directory is the maintained source for verifying the user-facing behavior of Power Timeline on Steam Deck. Read this index before driving the plugin, then follow the matching feature recipe.

## Baseline preconditions

- `node .agents/skills/verify-power-timeline/scripts/check-ui-invariants.mjs` exits `0`.
- The latest build is deployed via `deck-dev deploy --zip dist/power-timeline-<version>.zip --folder power-timeline --plugin "Power Timeline"` with `diskMatch: true` and `frontendMatch: true`.
- `.agents/skills/verify-power-timeline/scripts/verify-doctor.sh` reports a single active backend PID and clean QAM state.
- Set `RUN_ID=$(date -u +%Y%m%dT%H%M%SZ)` and save artifacts under `evidence/verify-$RUN_ID/`.

## Driving conventions

- Start from QAM closed (`page: "closed"`) unless the feature states otherwise.
- Prefer stable `data-*` attributes and exact ARIA roles/names over positional `nth-child` selectors when UI language may vary across the 6 locales.
- Treat every command as literal and inspect both `native` (`.gpfocus`) and `dom` focus from `deck-dev ui focus-state`.
- Restore any mutated user settings (locale, haptics, right-stick scroll, charge limit) after testing, while retaining `evidence/verify-$RUN_ID/`.

## Proof and skip reporting

- Capture action + resulting state: `ui focus-state` / `ui inspect` JSON plus a composed Gamescope screenshot (`screenshot --layers composed`).
- Inspect every PNG visually before marking a check passed.
- Report any skipped or unreachable entry point with the exact unmet precondition (for example, AC charger unplugged when verifying external-power flow arrows).

## Feature entry contract

Each feature file uses four H2 sections in order:
1. `Sub-features`
2. `How to get to it (user POV)`
3. `Driving it with deck-dev`
4. `Gotchas`

## Features

- [QAM hardware stage](./qam-hardware-stage.md) covers interactive hardware twin, inline charge limit, haptics toggle, and single-flag language tray.
- [Battery timeline](./battery-timeline.md) covers 1d/3d/7d ranges, hardware power domains chip toggle, chart scrub, and event filmstrip.
- [Hardware X-Ray](./hardware-xray.md) covers 4 hardware probes (overview, APU, USB-C, fan), gauges, energy-flow directions, and 4-channel temperature plot.
- [Game history](./game-history.md) covers sort/tier filters, unclipped game rail scrolling, dossier metrics, and session trace scrubber.
- [Settings and licenses](./settings-and-licenses.md) covers 2-column settings navigation, 3x2 locale grid 2D focus + unified mint ring, toggles, storage management, and 2-column licenses catalog.
- [Gamepad tester](./gamepad-tester.md) covers built-in Deck & external controllers (DualSense, Xbox, Switch Pro, Joy-Con L/R/L+R, generic third-party), capability-composed layout, scroll lock, independent haptics/LED restore, and evdev-first Joy-Con fidelity.
