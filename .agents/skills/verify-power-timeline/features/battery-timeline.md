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

## Verification walkthrough

Preconditions:

- `verify-doctor.sh` passes.

- **Open Battery Timeline.** Open QAM `Power Timeline`, trigger `button[data-qam-nav="timeline"]`, and wait for `.pt-chip-switch` to become visible on the main Steam surface.
- **Check chip focus ring.** Move gamepad/DOM focus to `.pt-chip-switch` and confirm both `.gpfocus` and `document.activeElement` resolve to the chip.
- **Toggle hardware domains.** Activate `.pt-chip-switch`, confirm `.pt-chip-switch.on` toggles cleanly, then restore the original state.
- **Proof.** Capture a screenshot while `.pt-chip-switch` is focused and verify a rounded mint ring with no rectangular Steam white overlay.

## Gotchas

- Wait on `.pt-chip-switch` or `.pt-timeline-chart` rather than localized range tab text so verification works in all 6 locales.
