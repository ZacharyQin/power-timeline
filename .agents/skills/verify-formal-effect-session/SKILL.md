---
name: verify-formal-effect-session
description: "Formally model-check the Power Timeline QAM hid_watch session-lease and haptics RPC concurrency protocol in src/effectRuntime.ts, live 4-control edit-hold & optimistic-enable safety across mounted TSX components, and exhaustive real-action SubscriptionRef ViewState navigation/filter BFS in src/viewState.ts."
---

# Formally verify `effectRuntime` session-lease, 4-control live edit-hold & `ViewState` navigation

This skill provides two exhaustive formal verifiers:
1. `scripts/check_effect_session.py` (`P1`–`P4`): explicit-state BFS over `src/effectRuntime.ts` (`120` `hid_watch` async RPC interleaving states), `src/useEditHoldSync.ts` + 3s optimistic-enable TTL vs. host write-permission (`5,769` edit-hold states), and direct live execution of the **4 mounted production TSX components** (`ChargeLimit`, `SailingControl`, `QamFanCurve`, `HaMqttSettingsPanel`).
2. `scripts/check_view_state.py` (`V1`–`V2`): exhaustive explicit-state BFS executing the **real** bundled `src/viewState.ts` Effect `SubscriptionRef` actions (`updateView`, `openSession`, `openHelp`, `clearHistoryView`, `backPage`, `getView`) across `606,560` UI-reachable primary BFS states (`466,592` distinct `ViewState`s) and `2,426,240` full-action cross-metric bisimilar states (`5,605,550` in-BFS `SubscriptionRef` transition calls + `3 × 5,605,550 = 16,816,650` full-action cross-metric commutation checks across all 4 `Metric` enum values + `3,276` explicit quotient bisimulation checks).

## Coverage record & sync commit

- **Covered files:** `src/effectRuntime.ts`, `src/useEditHoldSync.ts`, `src/QamChargeLimit.tsx`, `src/SailingControl.tsx`, `src/sailing.ts`, `src/QamFanCurve.tsx`, `src/HaMqttSettings.tsx`, `src/viewState.ts`
- **Covered functions:** `setSessionActive`, `reconcileSessionActive`, `scheduleHidWatchSync`, `qamSessionEffect`, `syncPadHapticsIfActive`, `setPadHaptics`, `dispose`, `reduceEditHoldState`, `useEditHoldSync`, `ChargeLimit`, `SailingControl`, `QamFanCurve`, `HaMqttSettingsPanel`, `computeUpdatedView`, `computeClearedHistoryView`, `computeBackViewChange`, `updateView`, `openSession`, `openHelp`, `clearHistoryView`, `backPage`

## Properties verified (plain language)

- **P1 — No dead model while mounted:** When at least one UI surface holds a session lease (`activeSessionOwners` is non-empty) and all in-flight RPCs/interrupts have finished, backend `hid_watch` must be enabled with the current `padHaptics` setting.
- **P2 — No leaked HID thread when closed:** When no UI surface holds a session lease (`activeSessionOwners` is empty) and all in-flight RPCs/interrupts have finished, backend `hid_watch` must be disabled.
- **P3 — Multi-mount lease accounting:** Overlapping mounts (`O1` mounts, `O2` mounts, `O1` unmounts) must keep `qamActive == true` and must not interrupt `sessionFiber` while `O2` still holds a lease.
- **P4 — 4-control live TSX edit-hold poll isolation, `commit_failed` & toggle-write failure rollback, live disable gesture abort & per-field MQTT mid-save draft isolation:**
  - Directly mounts and drives `ChargeLimit`, `SailingControl`, `QamFanCurve`, and `HaMqttSettingsPanel` via their real `registerBackendPollFlush(fn, scope)` callbacks, asserting scope listener count (`1` per scope) and draft retention after each individual stale poll (`> 3,500ms` pauses followed by back-to-back stale polls).
  - Failed commits (`commit_failed`) and failed enable/disable switch writes (`toggleEnabled`) immediately roll back to confirmed server/host values without leaking exceptions or playing confirm feedback across `SailingControl`, `ChargeLimit` (both numeric `writer` and `steamos_charge_limit_enabled` `writer` throwing or missing across `false -> true` and `true -> false`), and `HaMqttSettingsPanel` (ordinary save failure, editing-state toggle failure, and **per-field rollback** when another field is edited while a failing save is in flight).
  - `ChargeLimit` immediately aborts active drag gestures, clears `gesture.current`, and reverts to confirmed host limit as soon as external host `false` is observed, verified across all `8` independent `(initEnabled × observeDisableVia["poll"|"pointerMove"] × pollAfterReenable)` combinations, with single-fault isolation in both BFS model proofs (`Proof 6b` poll-disable cleanup vs. `Proof 6c` move-disable cleanup, keeping `pointer_up` write-permission checks intact) and real-source TSX mutations (`Proof 12` poll cleanup vs. `Proof 16` `abortDisabledCommit` `gesture.current` cleanup).
- **Companion ViewState model (`scripts/check_view_state.py`, `V1`–`V2`):**
  - Executes real `src/viewState.ts` `SubscriptionRef` actions (`updateView`, `openSession`, `openHelp`, `clearHistoryView`, `backPage`) across all `606,560` UI-reachable primary BFS states (`466,592` distinct `ViewState`s), preserving unmerged `licenses` (`{ entry, document }`) across non-licenses navigation, separating component-local `TemperaturePage` `probe` (`overview | apu | usbc | fan`) from global `ViewState.hardwareProbe`, and distinguishing production UI-gated top-level back (`!TOP_LEVEL_PAGES.has(page)`, where `"games"` is top-level per `src/index.tsx:125-144, 207-216`) from pure `src/viewState.ts` `backPage()` (`games -> timeline`).
  - **V1:** Verifies `9/9` mandatory call-site & full-enum witness states (including `settings -> licenses -> project -> document 0 -> left-rail settings -> re-enter licenses` preserving `{ entry: "project", document: 0 }`), `3,276` explicit quotient bisimulation checks proving reduced fields (`focus`, inactive `helpOrigin`, inactive `detailOrigin`) never alter outgoing transition images, `16,816,650` full-action cross-metric commutation checks proving exact transition isomorphism across all 4 `Metric` values (`system | process | cpu | gpu`) for **every** action (`2,426,240` full-action metric-bisimilar states), read-only `openHelp` / `openSession` / `licenses` round-trips preserving `(metric, sort, range, bounds, live, cursor, event, hardware, hardwareProbe, fromQam, gameId, gameName, offsets, licenses, tab)`, and `clearHistoryView()` purging deleted selections while preserving filters, `hardware`, `licenses`, and `tab`.
  - **V2:** Verifies cycle-free convergence in `<= 4` steps for **both** V2a production UI-gated back (`!TOP_LEVEL_PAGES` -> `TOP_LEVEL_PAGES = {"timeline", "temperature", "games", "power", "flow", "gamepad", "settings"}`, tight maximum `4/4`) and V2b pure `viewState.ts` `backPage()` (`-> PURE_BACK_TERMINAL_PAGES = {"timeline", "temperature", "power", "flow", "gamepad", "settings"}`, tight maximum `4/4`).

## How to run

```bash
python3 .agents/skills/verify-formal-effect-session/scripts/check_effect_session.py --prove-ability-to-fail
python3 .agents/skills/verify-formal-effect-session/scripts/check_view_state.py --prove-ability-to-fail
```

- `check_effect_session.py --prove-ability-to-fail`: runs `19` adversarial proofs (`8` single-fault BFS model mutations + `11` real-source in-memory mutations on `src/useEditHoldSync.ts`, `src/HaMqttSettings.tsx`, and `src/QamChargeLimit.tsx`).
- `check_view_state.py --prove-ability-to-fail`: runs `11` real-source in-memory mutations on `src/viewState.ts` (including `metric === "gpu" && change.sort === "power"` filter corruption, `settings -> licenses` open-document re-entry `sort` corruption, `openSession` wiping `cursor`/`event`, `7d` scrubbed-cursor `live` corruption, `computeClearedHistoryView` resetting `hardware: false`, `sessions -> null` UI/pure back deadlock, and `games -> null` pure `backPage` regression).
