---
name: verify-formal-effect-session
description: "Formally model-check the Power Timeline QAM hid_watch session-lease and haptics RPC concurrency protocol in src/effectRuntime.ts, live 4-control edit-hold & optimistic-enable safety across mounted TSX components, and exhaustive real-action SubscriptionRef ViewState navigation/filter BFS in src/viewState.ts."
---

# Formally verify `effectRuntime` session-lease, 4-control live edit-hold & `ViewState` navigation

This skill provides two exhaustive formal verifiers:
1. `scripts/check_effect_session.py` (`P1`–`P4`): explicit-state BFS over `src/effectRuntime.ts` (`120` `hid_watch` async RPC interleaving states), `src/useEditHoldSync.ts` + 3s optimistic-enable TTL vs. host write-permission (`6,084` edit-hold states), and direct live execution of the **4 mounted production TSX components** (`ChargeLimit`, `SailingControl`, `QamFanCurve`, `HaMqttSettingsPanel`).
2. `scripts/check_view_state.py` (`V1`–`V2`): exhaustive explicit-state BFS executing the **real** bundled `src/viewState.ts` Effect `SubscriptionRef` actions (`updateView`, `openSession`, `openHelp`, `clearHistoryView`, `backPage`, `getView`) across `336,384` reachable product states (`3,486,336` real `SubscriptionRef` transition calls) plus full-enum domain sweep across every `(range, hardwareProbe, metric, sort)` value.

## Coverage record & sync commit

- **Covered files:** `src/effectRuntime.ts`, `src/useEditHoldSync.ts`, `src/QamChargeLimit.tsx`, `src/SailingControl.tsx`, `src/sailing.ts`, `src/QamFanCurve.tsx`, `src/HaMqttSettings.tsx`, `src/viewState.ts`
- **Covered functions:** `setSessionActive`, `reconcileSessionActive`, `scheduleHidWatchSync`, `qamSessionEffect`, `syncPadHapticsIfActive`, `setPadHaptics`, `dispose`, `reduceEditHoldState`, `useEditHoldSync`, `ChargeLimit`, `SailingControl`, `QamFanCurve`, `HaMqttSettingsPanel`, `computeUpdatedView`, `computeClearedHistoryView`, `computeBackViewChange`, `updateView`, `openSession`, `openHelp`, `clearHistoryView`, `backPage`

## Properties verified (plain language)

- **P1 — No dead model while mounted:** When at least one UI surface holds a session lease (`activeSessionOwners` is non-empty) and all in-flight RPCs/interrupts have finished, backend `hid_watch` must be enabled with the current `padHaptics` setting.
- **P2 — No leaked HID thread when closed:** When no UI surface holds a session lease (`activeSessionOwners` is empty) and all in-flight RPCs/interrupts have finished, backend `hid_watch` must be disabled.
- **P3 — Multi-mount lease accounting:** Overlapping mounts (`O1` mounts, `O2` mounts, `O1` unmounts) must keep `qamActive == true` and must not interrupt `sessionFiber` while `O2` still holds a lease.
- **P4 — 4-control live TSX edit-hold poll isolation, `commit_failed` rollback, 3s optimistic-enable write-permission gate & MQTT mid-save draft preservation:**
  - Directly mounts and drives `ChargeLimit`, `SailingControl`, `QamFanCurve`, and `HaMqttSettingsPanel` via their real `registerBackendPollRefresh(scope, fn)` callbacks.
  - Background polls (including `> 3,500ms` pauses followed by back-to-back stale polls) never overwrite active user edits, drags, or pending commit holds.
  - Failed commits (`commit_failed`) immediately roll back to confirmed server values (including MQTT ordinary save failure and editing-state switch toggle failure).
  - Typing a newer MQTT draft (`second.local`) while an older save (`first.local`) is in flight preserves the newer draft when the older request resolves or rejects.
  - `ChargeLimit` strictly separates optimistic switch display (`pendingEnabled` 3,000ms window, cleared as soon as host confirms) from write permission (`steamos_charge_limit_enabled === true && on === true && pendingEnabled?.value !== false`): external disable within 3,000ms of enabling produces **zero** `writeLimit` calls under both `re-enable-poll` (poll before pointerUp) and `re-enable-before-poll` (pointerUp before poll), clearing drag/edit/pending state back to confirmed value `80`.
- **Companion ViewState model (`scripts/check_view_state.py`, `V1`–`V2`):**
  - Executes real `src/viewState.ts` `SubscriptionRef` actions (`updateView`, `openSession`, `openHelp`, `clearHistoryView`, `backPage`) across all `336,384` reachable product states covering every production call site (`index.tsx` left rail preserving `hardwareProbe` on non-`temperature` destinations such as `QAM fan -> rail timeline`, `QamSummary.tsx` `openPage`, `BatteryTimeline.tsx` live bounds refresh, standalone `onCursor` scrub with unchanged `bounds`, legal `supply|gap|game` `TimelineEvent` selection with unchanged `bounds`, `GameHistory.tsx` in-page game selection and direct `openSession(..., "sessions")` from both `games` and `sessions`, `SessionDetail.tsx` `hardware` & `detailCursors`, and 3-level `LicensesPage.tsx`).
  - **V1:** Verifies 5/5 mandatory call-site witness states, 1:1 `SubscriptionRef` vs. pure reducer fidelity across all visited states, read-only subroute round-trips (`detail` from `timeline`/`games`/`sessions`, `help`, 3-level `licenses`, and nested `detail -> help`) preserving `(metric, sort, range, bounds, live, tab)`, and `clearHistoryView()` purging deleted selections without mutating filters.
  - **V2:** Verifies repeated real `backPage()` converges without cycles in `<= 4` steps (tight maximum `4`) AND terminates strictly on `TERMINAL_ROOT_PAGES = {"timeline", "temperature", "power", "flow", "gamepad", "settings"}` (any non-root early `null`/no-op such as `sessions -> null` fails immediately as a deadlock).

## How to run

```bash
python3 .agents/skills/verify-formal-effect-session/scripts/check_effect_session.py --prove-ability-to-fail
python3 .agents/skills/verify-formal-effect-session/scripts/check_view_state.py --prove-ability-to-fail
```

- `check_effect_session.py --prove-ability-to-fail`: runs 11 adversarial proofs (6 BFS model mutations + 5 real-source in-memory mutations on `src/useEditHoldSync.ts`, `src/HaMqttSettings.tsx`, and `src/QamChargeLimit.tsx`).
- `check_view_state.py --prove-ability-to-fail`: runs 5 real-source in-memory mutations on `src/viewState.ts` (including `openSession` mutating `live=false` only when `origin === "timeline"` and `computeBackViewChange` returning `null` prematurely on `"sessions"`).
