# Storage and settings

## Sub-features

Five usage categories (history, battery health, icons, backups, settings), category and all-clear confirmation, recovery after lost delivery, resumed recording, icon fallback and scoped preferences. Settings also leads to licenses and language selection.

## How to get to it (user POV)

Open Power Timeline's full page from the QAM chart, then Settings. Inspect usage, open a category or the all-clear confirmation and cancel or confirm on disposable data. Open the licenses card separately.

## Driving it with the browser fixture

- Open Settings and find five usage rows and actions; the timeline has no storage card. Open the backups confirmation and cancel: `clear_submissions` stays unchanged. On fresh synthetic data, confirm each category: exactly one submission, a completion message, and history cleared only by the history action.
- Lose the all-clear response/event after backend completion, reload the frontend, and let it reconcile: pending clears resolve with one total submission and unrelated preferences intact. Missing receipts block new clears; ending tracking performs no additional deletion. Retry inventory after a simulated error. In the unsupported-database scene, clear history, return to timeline and verify the Rust recorder resumes.
- Verify archived artwork after source loss. Verify locale persists across reload and open license group/detail/original text from the separate Settings section when these behaviors change.
- Run `pnpm test` for the page journeys. Check the late-response race directly with:

  ```sh
  node --experimental-strip-types --test tests/storage_operations.test.mjs tests/storage_clear.test.mjs
  node --experimental-strip-types docs/verification/storage/replay.mjs
  ```

  Start B after A completes by event. When A's response arrives late, B keeps its result, error and pending ID; legitimate shared data updates are retained.

## Gotchas

On the Deck, verify the layout and confirmation/cancel with a screenshot when authorized; perform confirmations that delete data only in the synthetic fixture. Match the visible result with audit/state assertions and keep the run's exit receipt. Record an unknown result as unknown; never resend deletion as recovery.
