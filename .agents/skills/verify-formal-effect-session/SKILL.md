---
name: verify-formal-effect-session
description: "Formally model-check the Power Timeline QAM hid_watch session-lease and haptics RPC concurrency protocol in src/effectRuntime.ts. Use whenever editing src/effectRuntime.ts (setSessionActive, reconcileSessionActive, qamSessionEffect, syncPadHapticsIfActive, setPadHaptics, dispose) or hid_watch RPC ordering."
---

# Formally verify `effectRuntime` session-lease & `hid_watch` concurrency

This skill runs an exhaustive bounded explicit-state BFS model checker over the QAM `hid_watch` session-lease and trackpad-haptics RPC protocol in `src/effectRuntime.ts`.

## Coverage record & sync commit

- **Covered file:** `src/effectRuntime.ts`
- **Covered functions:** `setSessionActive`, `reconcileSessionActive`, `scheduleHidWatchSync`, `qamSessionEffect`, `syncPadHapticsIfActive`, `setPadHaptics`, `dispose`
- **Last confirmed sync commit (`src/effectRuntime.ts`):** updated with serialized `scheduleHidWatchSync` reconciler (verified on `feat/gamepad-tester`)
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
- **P4 — 4-control edit-hold poll isolation, `commit_failed` rollback & mid-drag disable cleanup (`src/useEditHoldSync.ts`, `QamChargeLimit.tsx`, `SailingControl.tsx` / `sailing.ts`, `QamFanCurve.tsx`, `HaMqttSettings.tsx`):** Background `poll_tick` updates (and scoped/unscoped `flushRegisteredBackendPolls(scope?: string)`) must never overwrite an active user edit draft (even across pauses `> 3,500ms` followed by repeated stale polls), drag preview, or uncommitted pending commit hold window; failed commits (`commit_failed`) must immediately roll back to the confirmed server value even when the server value did not change; and an external disable (`externalEnabled === false`) mid-edit or mid-drag must synchronously reset `gesture.dragging`, exit to `idle`, and prevent `onPointerUp` from sending a disabled commit.
- **Companion ViewState model (`scripts/check_view_state.py`, `V1`–`V2`):** Exhaustively explores `src/viewState.ts` via explicit-state BFS across `110,592` reachable navigation/filter states keyed by `(page, tab, metric, sort, range, bounds, live, stack, gameId, sessionId, cursor, event, detailCursors, offsets)` to prove read-only subroute round-trips (`detail`, `help`, 3-level `licenses`, and nested subroutes) and `clearHistoryView()` preserve `(metric, sort, range, bounds, live, tab)` (`V1`), and repeated `backPage()` converges without cycles to a terminal root view in `<= 4` steps (`V2`, tight maximum `4` steps).

## Tool choice & bounds

- **Tool:** Pure Python 3 explicit-state BFS model checker (`scripts/check_effect_session.py`, Python 3.14 standard library, zero extra dependencies, <0.2s runtime).
- **Why chosen:** Separate external binaries such as `java`/`tlc` or `z3` are not required on contributor machines, whereas `python3` is always available locally and in CI. Every reachable interleaving within the bound is explored exhaustively, producing shortest-path counterexamples in exact `effectRuntime.ts` function names.
- **Bounds & assumptions:**
  - Up to 2 distinct mount owners (`O1`, `O2`).
  - Up to 3 concurrent in-flight `setHidWatch` RPC messages.
  - Each `setHidWatch` RPC is atomic at the backend (`enabled`, `haptics` applied on delivery); arbitrary async arrival order between independent Effect fibers (`qamSessionEffect` acquire, `Fiber.interrupt` release finalizer, `syncPadHapticsIfActive` forked fiber).
  - **Not covered:** Backend Rust `hid_watch.rs` OS-level `EINTR`/hidraw device reconnects, more than 2 simultaneous mount owners, or IPC transport crashes that drop RPCs permanently.

## How to run

```bash
python3 .agents/skills/verify-formal-effect-session/scripts/check_effect_session.py
```

Flags:
- Default: checks code anchors in `src/effectRuntime.ts`, explores the full state space, reports every passing and failing property with shortest counterexamples, and exits `1` if any property fails.
- `--prove-ability-to-fail`: runs 6 broken variants across `P1`..`P4` (broken single-boolean ref-count, unserialized `runFork` + unawaited `Fiber.interrupt`, unprotected `poll_tick` clobbering active drafts, missing external-disable escape, missing `commit_failed` rollback on unchanged server value, and missing mid-drag `enabled -> false` `dragging` reset / `pointerUp` guard).

## Current verification status in `src/effectRuntime.ts`

`src/effectRuntime.ts` now routes every `setHidWatch` transition (`reconcileSessionActive`, `syncPadHapticsIfActive`, `onPadHapticsReset`, `dispose`) through a single serialized state-converging reconciler (`scheduleHidWatchSync`), with at most one in-flight RPC and a `while (hidWatchNeedsSync)` convergence loop.

Running `check_effect_session.py --prove-ability-to-fail` now verifies:
- **P1 (No dead model / haptics divergence while mounted):** **PASS** across all reachable async interleavings.
- **P2 (No leaked HID thread when closed):** **PASS** across all reachable async interleavings.
- **P3 (Multi-mount lease accounting):** **PASS** across all reachable async interleavings.
- **Ability-to-fail proofs:** Legacy unserialized (`runFork` + unawaited `Fiber.interrupt`) still fails **P1 & P2**, and single-boolean non-refcounted variant still fails **P3**.

## Telling a real bug from a modeling error

1. Open the cited lines in `src/effectRuntime.ts` (`reconcileSessionActive`, `syncPadHapticsIfActive`, `qamSessionEffect`).
2. Replay the printed counterexample step by step against the real code.
   - If the code genuinely allows those steps in that order (for example, `void runtime.runPromise(Fiber.interrupt(fiber))` is unawaited and `syncPadHapticsIfActive` calls `runtime.runFork`), the counterexample is a **real bug**.
   - If the code has since added a barrier/queue that makes a modeled transition impossible, update `scripts/check_effect_session.py` to model the new mechanism truthfully and advance the sync commit above.
