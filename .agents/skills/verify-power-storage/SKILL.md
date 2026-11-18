---
name: verify-power-storage
description: Verify Power Timeline clear-operation durability, idempotency and frontend reconciliation when changing clear data, reconnect or receipt delivery.
---

# Verify Power Timeline storage clear

Run from the repository root after `docs/verification/README.md` tool setup:

```sh
out=$(mktemp -d)
python3 docs/verification/check.py storage --suite --out "$out/check"
node --experimental-strip-types --test tests/storage_operations.test.mjs
node --experimental-strip-types docs/verification/storage/replay.mjs
```

Two operation IDs, one destructive worker and one in-flight status read: journal before deletion, release charging control before deleting settings, never delete twice for one ID, and never let an old response overwrite a newer operation. Restart turns a pending receipt into an interrupted terminal; polling does not replay deletion. The model collapses terminal outcomes and does not check partial category sets, retention eviction or local storage failures. Existing tests cover many of those branches.

The replay sends an old submit completion after a second clear starts. It must preserve the second clear's result, pending ID and error. The unit suite also checks late events after the second operation finishes and verifies that an unseen older terminal receipt can apply shared effects without replacing the current view.

Coverage at `4ca3285a2a470e818db2719ac49f7fa4757d597e`: `src/storageOperations.ts` (`run`, `accept`, `reconcile`, `abandon`), `backend-rs/src/engine.rs` (`clear_storage`), `backend-rs/src/storage_operations.rs` (`new`, `begin`, `get`, `finish`). Read every result with `/statechart`; replay unexpected paths before classifying them. Use `/maintain-formal-verification-skill` on covered changes and advance the hash after rechecking correspondence and running both layers.
