---
name: verify-formal-effect-session
description: "Formally model-check the Power Timeline QAM hid_watch session-lease and haptics RPC concurrency protocol in src/effectRuntime.ts, live 4-control edit-hold & optimistic-enable safety across mounted TSX components, and exhaustive real-action SubscriptionRef ViewState navigation/filter BFS in src/viewState.ts."
---

# Formally verify `effectRuntime` session-lease, 4-control live edit-hold & `ViewState` navigation

This skill provides two exhaustive formal verifiers:
1. `scripts/check_effect_session.py` (`P1`–`P4`): explicit-state BFS over `src/effectRuntime.ts` (`120` `hid_watch` async RPC interleaving states), `src/useEditHoldSync.ts` + 3s optimistic-enable TTL vs. host write-permission (`5,769` edit-hold states), and direct live execution of the **4 mounted production TSX components** (`ChargeLimit`, `SailingControl`, `QamFanCurve`, `HaMqttSettingsPanel`).
2. `scripts/check_view_state.py` (`V1`–`V2`): exhaustive explicit-state BFS executing the **real** bundled `src/viewState.ts` Effect `SubscriptionRef` actions (`updateView`, `openSession`, `openHelp`, `clearHistoryView`, `backPage`, `getView`) across `233,312` reachable primary BFS states / `933,248` metric-isomorphic states (`2,773,358` in-BFS `SubscriptionRef` transition calls + `1,882,068` cross-metric quotient commutation checks across all 4 `Metric` enum values).

## Coverage record & sync commit

- **Covered files:** `src/effectRuntime.ts`, `src/useEditHoldSync.ts`, `src/QamChargeLimit.tsx`, `src/SailingControl.tsx`, `src/sailing.ts`, `src/QamFanCurve.tsx`, `src/HaMqttSettings.tsx`, `src/viewState.ts`
- **Covered functions:** `setSessionActive`, `reconcileSessionActive`, `scheduleHidWatchSync`, `qamSessionEffect`, `syncPadHapticsIfActive`, `setPadHaptics`, `dispose`, `reduceEditHoldState`, `useEditHoldSync`, `ChargeLimit`, `SailingControl`, `QamFanCurve`, `HaMqttSettingsPanel`, `computeUpdatedView`, `computeClearedHistoryView`, `computeBackViewChange`, `updateView`, `openSession`, `openHelp`, `clearHistoryView`, `backPage`

## Properties verified (plain language)

- **P1 — No dead model while mounted:** When at least one UI surface holds a session lease (`activeSessionOwners` is non-empty) and all in-flight RPCs/interrupts have finished, backend `hid_watch` must be enabled with the current `padHaptics` setting.
- **P2 — No leaked HID thread when closed:** When no UI surface holds a session lease (`activeSessionOwners` is empty) and all in-flight RPCs/interrupts have finished, backend `hid_watch` must be disabled.
- **P3 — Multi-mount lease accounting:** Overlapping mounts (`O1` mounts, `O2` mounts, `O1` unmounts) must keep `qamActive == true` and must not interrupt `sessionFiber` while `O2` still holds a lease.
- **P4 — 4-control live TSX edit-hold poll isolation, `commit_failed` rollback, live disable gesture abort & per-field MQTT mid-save draft isolation:**
  - Directly mounts and drives `ChargeLimit`, `SailingControl`, `QamFanCurve`, and `HaMqttSettingsPanel` via their real `registerBackendPollFlush(fn, scope)` callbacks, asserting scope listener count (`1` per scope) and draft retention after each individual stale poll (`> 3,500ms` pauses followed by back-to-back stale polls).
  - Failed commits (`commit_failed`) immediately roll back to confirmed server values across `SailingControl`, `ChargeLimit` (both `writer` throwing and `writer` missing, without playing confirm feedback), and `HaMqttSettingsPanel` (ordinary save failure, editing-state toggle failure, and **per-field rollback** when another field is edited while a failing save is in flight).
  - `ChargeLimit` immediately aborts active drag gestures, clears `gesture.current`, and reverts to confirmed host limit as soon as external host `false` is observed (via either background poll or direct `onPointerMove`), so even if the host re-enables before `onPointerUp`, the aborted zombie gesture produces **zero** writes across all 4 `(initiallyEnabled x viaPoll)` combinations.
- **Companion ViewState model (`scripts/check_view_state.py`, `V1`–`V2`):**
  - Executes real `src/viewState.ts` `SubscriptionRef` actions (`updateView`, `openSession`, `openHelp`, `clearHistoryView`, `backPage`) across all `233,312` reachable primary BFS states (`933,248` metric-isomorphic states), including all active filter enum values (`range`: `1d | 3d | 7d`, `sort`: `recent | energy | power`, component-local `TemperaturePage` `probe`: `overview | apu | usbc | fan` separated from global `ViewState.hardwareProbe`, legal `supply | gap | game` `TimelineEvent` selection, standalone cursor scrub, `GameHistory` in-page selection and direct `openSession(..., "sessions")`, 3-level `LicensesPage`, and `index.tsx` hot-reload route handoff restore).
  - **V1:** Verifies `8/8` mandatory call-site & full-enum witness states, 1:1 `SubscriptionRef` vs. pure reducer fidelity, exact cross-metric quotient isomorphism across all 4 `Metric` values (`system | process | cpu | gpu`), read-only subroute round-trips preserving `(metric, sort, range, bounds, live, hardware, hardwareProbe, tab)`, and `clearHistoryView()` purging deleted selections while preserving filters, `hardware`, and `tab`.
  - **V2:** Verifies repeated real `backPage()` converges without cycles in `<= 4` steps (tight maximum `4/4`) AND terminates strictly on `TERMINAL_ROOT_PAGES = {"timeline", "temperature", "power", "flow", "gamepad", "settings"}`.

## How to run

```bash
python3 .agents/skills/verify-formal-effect-session/scripts/check_effect_session.py --prove-ability-to-fail
python3 .agents/skills/verify-formal-effect-session/scripts/check_view_state.py --prove-ability-to-fail
```

- `check_effect_session.py --prove-ability-to-fail`: runs `16` adversarial proofs (`7` BFS model mutations + `9` real-source in-memory mutations on `src/useEditHoldSync.ts`, `src/HaMqttSettings.tsx`, and `src/QamChargeLimit.tsx`).
- `check_view_state.py --prove-ability-to-fail`: runs `7` real-source in-memory mutations on `src/viewState.ts` (including `7d` scrubbed-cursor `live` corruption, `computeClearedHistoryView` resetting `hardware: false`, `sort === "power" || metric === "gpu"` conditional corruption, and `sessions -> null` back-navigation deadlock).
