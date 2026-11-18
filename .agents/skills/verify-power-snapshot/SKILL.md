---
name: verify-power-snapshot
description: Verify Power Timeline snapshot epoch and revision ordering when changing polling, event delivery or recording resets.
---

# Verify snapshot acceptance

Run from the repository root after `docs/verification/README.md` tool setup:

```sh
out=$(mktemp -d)
python3 docs/verification/check.py snapshot --suite --out "$out/check"
```

Two epochs, revisions 0–2, one delayed pull, arbitrary accepted event interleavings. Replacement retires an epoch; a lower same-epoch revision cannot move the accepted value backward; a late pull cannot replace a newer event from another epoch. Check any failure by driving events and delayed pull responses through the actual frontend, observing the snapshot returned by `useSnapshot`, not just the query result. Equal revisions are allowed. The model does not check subscription disposal, multiple hook instances, the generic query cache, or freshness/hold timing in the power flow UI.

Coverage at `f5281438c28d18b71254e7b2808131a76eb84a7e`: `src/data.ts` (`receiveSnapshot`, `useSnapshot`) and epoch/revision production in `backend-rs/src/recorder.rs` (`snapshot`). Use `/statechart` for every result and `/maintain-formal-verification-skill` when changing the contract. Advance the hash after rechecking correspondence and rerunning the relevant checks.
