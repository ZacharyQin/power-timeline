---
name: verify-power-lifecycle
description: Verify Power Timeline native startup, unload and shutdown ordering when changing lifecycle, RPC exit or worker joins.
---

# Verify Power Timeline lifecycle

Run from the repository root with the tool setup in `docs/verification/README.md`:

```sh
out=$(mktemp -d)
python3 docs/verification/check.py lifecycle --suite --out "$out/check"
python3 -B -m unittest discover -s tests -p test_native_host.py
python3 -B docs/verification/lifecycle/replay.py
```

The suite must pass the reference model and catch each broken variant. The source replay requires cancellation during identity handshake to reap the child without unload. The host suite also cancels an in-flight spawn and checks for a single shutdown after that child is created.

One startup, one child and one shared unload: cancellation and unload both join pending spawn/cleanup; a successful shutdown reply follows all worker joins and resource closure. The model does not measure shutdown time or establish when Decky Loader cancels `_main` in production.

Coverage at `e000cde9a978077a5ea26349a829c2a85e6bda21`: `main.py` (`_main`, `_spawn_native`, `_cleanup_startup`, `_close_after_startup`, `_close_native`, `_unload`), `backend-rs/src/server.rs` (`serve`), `backend-rs/src/engine.rs` (`close`). Use `/statechart` for each result and replay unexpected paths against these anchors. Use `/maintain-formal-verification-skill` after relevant changes; advance the coverage hash only after rechecking model-to-code correspondence and rerunning the checks.
