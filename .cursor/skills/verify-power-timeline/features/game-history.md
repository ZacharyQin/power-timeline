# Game history

Game History displays recorded game sessions in a scrollable left rail with power-tier filters and a right-hand dossier with KPIs, session tabs, and a scrubbable power trace.

## Sub-features

- `history-rail-unclipped` scrolls to the bottom item without `.pt-game-list-wrap` overflow scrolling, shadow bands, or clipped bottom borders.
- `history-workbench-2d` navigates between the left game rail and the right dossier across `.pt-games-workbench`.
- `history-trace-focus` focuses `.pt-history-trace` with `noFocusRing` and a rounded mint inset ring while scrubbing with `DIR_LEFT` / `DIR_RIGHT`.

## How to get to it (user POV)

- Open QAM `Power Timeline` and select `button[data-qam-nav="games"]`, or select the third item in `.pt-page-nav`.

## Driving it with deck-dev

Preconditions:

- Full-page Power Timeline is open and at least one recorded game exists.

- **Open Game History.** Click `button[data-qam-nav="games"]` from QAM (or third item in `.pt-page-nav`). Wait for `.pt-game-list`.
- **Scroll to bottom row.** Run `"$SDDEV" ui scroll --surface steam --selector ".pt-game-list > :last-child .pt-history-row" --into-view`, then `ui focus` and `ui click` on that same selector.
- **Verify zero wrapper overflow.** Run `"$SDDEV" ui inspect --surface steam --selector ".pt-game-list-wrap"`. Assert `scroll.height === scroll.clientHeight`, `scroll.top === 0`, and `after.background-color === "rgba(0, 0, 0, 0)"`.
- **Check trace focus.** If `.pt-history-trace` is visible, focus it and verify rounded mint inset ring.
- **Proof.** Capture `"$SDDEV" screenshot --layers composed --output "evidence/verify-$RUN_ID/game-history-bottom.png"` and visually verify the bottom game card's full border and clean background.

## Gotchas

- Every `.pt-history-row` is inside its own `<Focusable>` wrapper, so use `.pt-game-list > :last-child .pt-history-row` (not `.pt-game-list .pt-history-row:last-child`).
