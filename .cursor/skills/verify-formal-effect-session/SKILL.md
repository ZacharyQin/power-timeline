---
name: verify-formal-effect-session
description: "Formally model-check the Power Timeline QAM hid_watch session-lease and haptics RPC concurrency protocol in src/effectRuntime.ts. Use whenever editing src/effectRuntime.ts (setSessionActive, reconcileSessionActive, qamSessionEffect, syncPadHapticsIfActive, setPadHaptics, dispose) or hid_watch RPC ordering."
---

# Formally verify `effectRuntime` session-lease & `hid_watch` concurrency

This skill runs an exhaustive bounded explicit-state BFS model checker over the QAM `hid_watch` session-lease and trackpad-haptics RPC protocol in `src/effectRuntime.ts`.

## Coverage record & sync commit

- **Covered file:** `src/effectRuntime.ts`
- **Covered functions:** `setSessionActive`, `reconcileSessionActive`, `qamSessionEffect`, `syncPadHapticsIfActive`, `setPadHaptics`, `dispose`
- **Last confirmed sync commit (`src/effectRuntime.ts`):** `7a6a166` (verified unchanged at repo HEAD `3aa1acb`)
- **Check whether covered code drifted before trusting a run:**
  ```bash
  git log -1 --format="%h %s" -- src/effectRuntime.ts
  ```
  Move the sync commit forward ONLY after confirming the Python model in `scripts/check_effect_session.py` still describes the exact steps in `src/effectRuntime.ts`.

## Properties verified (plain language)

- **P1 — No dead model while mounted:** When at least one UI surface holds a session lease (`activeSessionOwners` is non-empty) and all in-flight RPCs/interrupts have finished, backend `hid_watch` must be enabled with the current `padHaptics` setting.
  *Harm if broken:* QAM opens with an unresponsive hardware stage and dead trackpad haptics.
- **P2 — No leaked HID thread when closed:** When no UI surface holds a session lease (`activeSessionOwners` is empty) and all in-flight RPCs/interrupts have finished, backend `hid_watch` must be disabled.
  *Harm if broken:* the backend HID polling thread stays alive indefinitely after QAM closes, burning CPU/battery.
- **P3 — Multi-mount lease accounting:** Overlapping mounts (`O1` mounts, `O2` mounts, `O1` unmounts) must keep `qamActive == true` and must not interrupt `sessionFiber` while `O2` still holds a lease.
  *Harm if broken:* closing Settings while returning to QAM kills QAM's live HID thread.

## Tool choice & bounds

- **Tool:** Pure Python 3 explicit-state BFS model checker (`scripts/check_effect_session.py`, Python 3.14 standard library, zero extra dependencies, <0.2s runtime).
- **Why chosen:** `java`, `tlc` (TLA+), and `z3` are not installed on the `office` build host, whereas `python3` is always available locally and in CI. Every reachable interleaving within the bound is explored exhaustively, producing shortest-path counterexamples in exact `effectRuntime.ts` function names.
- **Bounds & assumptions:**
  - Up to 2 distinct mount owners (`O1`, `O2`).
  - Up to 3 concurrent in-flight `setHidWatch` RPC messages.
  - Each `setHidWatch` RPC is atomic at the backend (`enabled`, `haptics` applied on delivery); arbitrary async arrival order between independent Effect fibers (`qamSessionEffect` acquire, `Fiber.interrupt` release finalizer, `syncPadHapticsIfActive` forked fiber).
  - **Not covered:** Backend Rust `hid_watch.rs` OS-level `EINTR`/hidraw device reconnects, more than 2 simultaneous mount owners, or IPC transport crashes that drop RPCs permanently.

## How to run

```bash
python3 .cursor/skills/verify-formal-effect-session/scripts/check_effect_session.py
```

Flags:
- Default: checks code anchors in `src/effectRuntime.ts`, explores the full state space, reports every passing and failing property with shortest counterexamples, and exits `1` if any property fails.
- `--prove-ability-to-fail`: also runs a broken single-boolean variant (no `activeSessionOwners` ref-count) to prove P3 catches that regression.

## Current findings in `src/effectRuntime.ts` (commit `7a6a166`)

Running the checker against the current code passes **P3 (Multi-mount lease accounting)** across all explored states, and **finds two real concurrency bugs** violating **P1** and **P2**:

1. **Finding 1 (violates P1 in 4 steps — UI/backend haptics divergence while QAM is open):**
   - `setSessionActive(O1, true)` forks `qamSessionEffect` (`setHidWatch(true, true)` in-flight).
   - `setPadHaptics(false)` calls `syncPadHapticsIfActive(false)` (`setHidWatch(true, false)` in-flight).
   - Backend receives `setHidWatch(true, false)` first, then stale `setHidWatch(true, true)` second → QAM is open with `ui.padHaptics = false`, while backend settles at `haptics = true` (and an unawaited `Fiber.interrupt` finalizer from fast close/reopen can likewise leave `backend.enabled = false` while mounted).
2. **Finding 2 (violates P2 in 5 steps — leaked HID thread after QAM closes):**
   - `setSessionActive(O1, true)` forks `qamSessionEffect` (`setHidWatch(true, true)` in-flight).
   - `setSessionActive(O1, false)` sets `qamActive = false` and starts unawaited `Fiber.interrupt(fiber)`.
   - The interrupt finalizer emits `setHidWatch(false)` and backend receives it BEFORE the stale `setHidWatch(true, true)` arrives.
   - Stale `setHidWatch(true, true)` arrives last → QAM is closed (`activeSessionOwners = {}`), while backend settles at `hid_watch_enabled = true`.

*(Root fix if requested: serialize all `setHidWatch` RPCs through a single monotonic-sequence queue / single reconciler fiber that always converges backend state to `(qamActive, padHaptics)` rather than firing independent `runFork` + unawaited `Fiber.interrupt` calls.)*

## Telling a real bug from a modeling error

1. Open the cited lines in `src/effectRuntime.ts` (`reconcileSessionActive`, `syncPadHapticsIfActive`, `qamSessionEffect`).
2. Replay the printed counterexample step by step against the real code.
   - If the code genuinely allows those steps in that order (for example, `void runtime.runPromise(Fiber.interrupt(fiber))` is unawaited and `syncPadHapticsIfActive` calls `runtime.runFork`), the counterexample is a **real bug**.
   - If the code has since added a barrier/queue that makes a modeled transition impossible, update `scripts/check_effect_session.py` to model the new mechanism truthfully and advance the sync commit above.
