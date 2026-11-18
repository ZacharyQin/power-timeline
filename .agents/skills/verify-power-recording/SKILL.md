---
name: verify-power-recording
description: Verify Power Timeline sample continuity and transactional publication when changing recorder ingestion, rollback, reset or energy accounting.
---

# Verify recording and publication

Run from the repository root after `docs/verification/README.md` tool setup:

```sh
out=$(mktemp -d)
python3 docs/verification/check.py recording --suite --out "$out/check"
```

Three accepted samples per epoch, two epochs, one ingest at a time. Duplicate samples take no write path; a discontinuity cannot create an energy interval, and a published recording revision cannot include an uncommitted sample. Check failures here against the isolated native cases `every_discontinuity_breaks_measured_and_estimated_sessions` and `busy_commit_rolls_back_new_dictionary_entries_before_retry` in `TESTING.md`. The model abstracts clock classification to continuous/break/duplicate and counts only sample publications. It does not check numeric thresholds, energy integrals, schema migration or SQLite crash atomicity.

Coverage at `f5281438c28d18b71254e7b2808131a76eb84a7e`: `backend-rs/src/recorder.rs` (`ingest`, `snapshot` and recording reset), `backend-rs/src/model.rs` (sample/break classification), `backend-rs/src/storage.rs` (write transaction). Read every result with `/statechart`; first reproduce a new path with the actual clocks/rollback fixture. Use `/maintain-formal-verification-skill` on covered changes and advance its hash after rechecking model-to-code correspondence.
