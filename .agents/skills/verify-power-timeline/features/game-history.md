# Game history

Game History displays recorded game sessions in a scrollable left rail with power-tier filters and a right-hand dossier with KPIs, session tabs, and a scrubbable power trace.

## Sub-features

- `history-rail-unclipped` scrolls to the bottom item without `.pt-game-list-wrap` overflow scrolling, shadow bands, or clipped bottom borders.
- `history-workbench-2d` navigates between the left game rail and the right dossier across `.pt-games-workbench`.
- `history-trace-focus` focuses `.pt-history-trace` with `noFocusRing` and a rounded mint outer border while scrubbing with `DIR_LEFT` / `DIR_RIGHT`.

## How to get to it (user POV)

- Open QAM `Power Timeline` and select `button[data-qam-nav="games"]`, or select the third item in `.pt-page-nav`.

## Verification walkthrough

Preconditions:

- Full-page Power Timeline is open and at least one recorded game exists.

- **Open Game History.** Trigger `button[data-qam-nav="games"]` from QAM (or the third item in `.pt-page-nav`) and wait for `.pt-game-list`.
- **Scroll to bottom row.** Scroll `.pt-game-list > :last-child .pt-history-row` into view, then focus and activate that row.
- **Verify zero wrapper overflow.** Inspect `.pt-game-list-wrap` and confirm `scrollHeight === clientHeight` and `scrollTop === 0` (scrolling stays inside the inner rail without clipping bottom card borders).
- **Check trace focus.** If `.pt-history-trace` is visible, focus it and verify a clean rounded mint focus ring without crowd-clipping axis ticks.
- **Proof.** Capture a screenshot of the bottom row and verify full card borders and clean background styling.

## Gotchas

- Every `.pt-history-row` is inside its own `<Focusable>` wrapper, so target `.pt-game-list > :last-child .pt-history-row` (not `.pt-game-list .pt-history-row:last-child`).
