# Battery timeline

Battery Timeline shows historical battery percentage, system/hardware power domains over 1d/3d/7d, an interactive time scrubber, and supply/sleep/game event cards.

## Sub-features

- `timeline-fast-load` opens with cached/indexed data and renders chart axes without blocking.
- `timeline-ranges` switches cleanly between 1d, 3d, and 7d windows.
- `timeline-hardware-chip` toggles hardware power domains using `.pt-chip-switch` with a rounded mint focus ring (no rectangular Steam white box).
- `timeline-scrub` focuses `.pt-timeline-chart` with `noFocusRing` and moves the cursor with `DIR_LEFT` / `DIR_RIGHT`.

## How to get to it (user POV)

- Open QAM `Power Timeline` and select the `Battery Timeline` nav pill (`button[data-qam-nav="timeline"]`).
- From any full-page view, select the first item in `.pt-page-nav`.

## Driving it with deck-dev

Preconditions:

- `verify-doctor.sh` passes.

- **Open Battery Timeline.** Run `"$SDDEV" qam open --plugin "Power Timeline"` and `"$SDDEV" ui click --surface qam --plugin "Power Timeline" --selector 'button[data-qam-nav="timeline"]'`. Wait for `.pt-chip-switch` via `"$SDDEV" ui wait --surface steam --selector ".pt-chip-switch" --state visible`.
- **Check chip focus ring.** Focus `.pt-chip-switch` via `"$SDDEV" ui focus --surface steam --selector ".pt-chip-switch"`. Confirm `ui focus-state --surface steam` reports the chip in both `native` and `dom`.
- **Toggle hardware domains.** Click `.pt-chip-switch`, confirm `.pt-chip-switch.on` toggles, then restore original state.
- **Proof.** Capture `"$SDDEV" screenshot --layers composed --output "evidence/verify-$RUN_ID/battery-timeline.png"` while `.pt-chip-switch` is focused; visually verify a rounded mint ring with no rectangular Steam white overlay.

## Gotchas

- Wait on `.pt-chip-switch` or `.pt-timeline-chart` rather than localized range tab text so verification works in all 6 locales.
