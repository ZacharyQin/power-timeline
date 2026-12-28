#!/usr/bin/env python3
"""
Exhaustive bounded BFS model checker for:
1) src/effectRuntime.ts QAM hid_watch session-lease and trackpad-haptics RPC concurrency (P1..P3).
2) src/useEditHoldSync.ts + all 4 edit controls (QamChargeLimit.tsx, SailingControl.tsx/sailing.ts,
   QamFanCurve.tsx, HaMqttSettings.tsx) edit-hold vs >3,500ms multi-poll concurrency, commit_failed
   rollback, and mid-drag external-disable cleanup (P4).

Zero external dependencies (Python 3 stdlib only).
"""
from __future__ import annotations

import argparse
from collections import deque
from dataclasses import dataclass
from pathlib import Path
import re
import sys

REPO_ROOT = Path(__file__).resolve().parents[4]
EFFECT_RUNTIME = REPO_ROOT / "src" / "effectRuntime.ts"
EDIT_HOLD_SYNC = REPO_ROOT / "src" / "useEditHoldSync.ts"
QAM_CHARGE_LIMIT = REPO_ROOT / "src" / "QamChargeLimit.tsx"
SAILING_CONTROL = REPO_ROOT / "src" / "SailingControl.tsx"
SAILING_BRIDGE = REPO_ROOT / "src" / "sailing.ts"
QAM_FAN_CURVE = REPO_ROOT / "src" / "QamFanCurve.tsx"
HA_MQTT_SETTINGS = REPO_ROOT / "src" / "HaMqttSettings.tsx"

OWNERS = ("O1", "O2")
MAX_INFLIGHT = 3
HOLD_VALS = (70, 80, 90)
HOLD_TTL = 2


def check_code_anchors(path: Path) -> tuple[bool, bool, list[str]]:
    """Verify that src/effectRuntime.ts and all 4 edit-hold consumers match the modeled protocol anchors."""
    text = path.read_text(encoding="utf-8")
    errors: list[str] = []

    has_refcount = (
        "activeSessionOwners = new Set<symbol>()" in text
        and "activeSessionOwners.add(owner)" in text
        and "activeSessionOwners.delete(owner)" in text
        and "const active = activeSessionOwners.size > 0;" in text
    )
    if not has_refcount:
        errors.append(
            "CODE ANCHOR FAILED: activeSessionOwners Set<symbol> ref-counting missing or altered in src/effectRuntime.ts"
        )

    has_guard = "if (active === qamActive) return;" in text
    if not has_guard:
        errors.append(
            "CODE ANCHOR FAILED: idempotency guard 'if (active === qamActive) return;' missing in reconcileSessionActive"
        )

    has_reconciler = (
        "const scheduleHidWatchSync = () =>" in text
        and "if (hidWatchInFlight) return;" in text
        and "while (hidWatchNeedsSync)" in text
        and "scheduleHidWatchSync();" in text
        and "hidWatchLastAck" in text
        and "status.available !== false" in text
    )
    has_unserialized_haptics = bool(
        re.search(r"syncPadHapticsIfActive[\s\S]{0,220}runtime\.runFork\(", text)
    )
    qam_session_match = re.search(
        r"const qamSessionEffect = Effect\.scoped\([\s\S]*?\n  \);", text
    )
    session_calls_hidwatch = bool(
        qam_session_match and "setHidWatch(" in qam_session_match.group(0)
    )

    serialized = has_reconciler and not has_unserialized_haptics and not session_calls_hidwatch

    if not EDIT_HOLD_SYNC.exists():
        errors.append("CODE ANCHOR FAILED: src/useEditHoldSync.ts is missing")
    else:
        eh_text = EDIT_HOLD_SYNC.read_text(encoding="utf-8")
        for token in (
            "export function reduceEditHoldState",
            'case "commit_failed":',
            "action.externalEnabled === false",
            'if (state.phase === "editing" || action.dragging === true)',
            "action.now < state.pendingUntil",
            "export function registerBackendPollFlush",
            "export async function flushRegisteredBackendPolls(scope?: string)",
        ):
            if token not in eh_text:
                errors.append(f"CODE ANCHOR FAILED: '{token}' missing in src/useEditHoldSync.ts")

    for consumer, required in (
        (
            QAM_CHARGE_LIMIT,
            (
                "useEditHoldSync",
                "registerBackendPollFlush",
                '"qam-charge-limit"',
                'type: "poll_tick"',
                "gesture.current.dragging = false",
                "!isLatestEnabled()",
            ),
        ),
        (
            SAILING_CONTROL,
            (
                "useEditHoldSync",
                'type: "poll_tick"',
                'type: "commit_failed"',
            ),
        ),
        (
            SAILING_BRIDGE,
            (
                "registerBackendPollFlush",
                '"sailing"',
                "runTick(true)",
            ),
        ),
        (
            QAM_FAN_CURVE,
            (
                "useEditHoldSync",
                "registerBackendPollFlush",
                '"fan-curve"',
                'type: "poll_tick"',
            ),
        ),
        (
            HA_MQTT_SETTINGS,
            (
                "useEditHoldSync",
                "registerBackendPollFlush",
                '"ha-mqtt"',
                'type: "poll_tick"',
            ),
        ),
    ):
        if not consumer.exists():
            errors.append(f"CODE ANCHOR FAILED: {consumer.relative_to(REPO_ROOT)} missing")
            continue
        ctext = consumer.read_text(encoding="utf-8")
        for tok in required:
            if tok not in ctext:
                errors.append(
                    f"CODE ANCHOR FAILED: '{tok}' missing in {consumer.relative_to(REPO_ROOT)}"
                )

    return has_refcount, serialized, errors


@dataclass(frozen=True)
class State:
    owners: frozenset[str]
    qam_active: bool
    pad_haptics: bool
    active_fiber: int | None
    pending_finalizers: int
    inflight: tuple[tuple[bool, bool | None], ...]
    needs_sync: bool
    last_sent: tuple[bool, bool] | None
    backend_enabled: bool
    backend_haptics: bool


def add_rpc(inflight: tuple[tuple[bool, bool | None], ...], msg: tuple[bool, bool | None]):
    if len(inflight) >= MAX_INFLIGHT:
        return None
    return tuple(sorted(inflight + (msg,), key=lambda m: (m[0], -1 if m[1] is None else int(m[1]))))


def kick_serialized(
    owners: frozenset[str],
    qam_active: bool,
    pad_haptics: bool,
    active_fiber: int | None,
    inflight: tuple[tuple[bool, bool | None], ...],
    last_sent: tuple[bool, bool] | None,
    backend_enabled: bool,
    backend_haptics: bool,
) -> State:
    """Faithfully model scheduleHidWatchSync() async single-in-flight convergence loop."""
    if inflight:
        return State(
            owners, qam_active, pad_haptics, active_fiber, 0,
            inflight, True, last_sent, backend_enabled, backend_haptics,
        )
    if last_sent is not None and last_sent[0] == qam_active and (not qam_active or last_sent[1] == pad_haptics):
        return State(
            owners, qam_active, pad_haptics, active_fiber, 0,
            (), False, last_sent, backend_enabled, backend_haptics,
        )
    msg = (True, pad_haptics) if qam_active else (False, None)
    return State(
        owners, qam_active, pad_haptics, active_fiber, 0,
        (msg,), False, last_sent, backend_enabled, backend_haptics,
    )


def explore(use_refcount: bool = True, serialized_rpc: bool = False):
    init = State(
        owners=frozenset(),
        qam_active=False,
        pad_haptics=True,
        active_fiber=None,
        pending_finalizers=0,
        inflight=(),
        needs_sync=False,
        last_sent=None,
        backend_enabled=False,
        backend_haptics=True,
    )

    visited: set[State] = {init}
    parent: dict[State, tuple[State | None, str]] = {init: (None, "INIT")}
    q: deque[State] = deque([init])

    violations: dict[str, list[str]] = {}

    def trace_of(s: State) -> list[str]:
        steps = []
        cur: State | None = s
        while cur is not None:
            prev, action = parent[cur]
            if action != "INIT":
                steps.append(
                    f"{action}  ->  owners={sorted(cur.owners)}, qamActive={cur.qam_active}, "
                    f"ui.padHaptics={cur.pad_haptics}, inflight={list(cur.inflight)}, "
                    f"needsSync={cur.needs_sync}, backend=(enabled={cur.backend_enabled}, haptics={cur.backend_haptics})"
                )
            cur = prev
        steps.reverse()
        return steps

    def check_invariants(s: State):
        expected_active = len(s.owners) > 0
        if "P3" not in violations and s.qam_active != expected_active:
            violations["P3"] = trace_of(s)

        if s.pending_finalizers == 0 and len(s.inflight) == 0 and not s.needs_sync:
            if len(s.owners) > 0:
                if "P1" not in violations and (not s.backend_enabled or s.backend_haptics != s.pad_haptics):
                    violations["P1"] = trace_of(s)
            else:
                if "P2" not in violations and s.backend_enabled:
                    violations["P2"] = trace_of(s)

    while q:
        s = q.popleft()
        check_invariants(s)

        next_states: list[tuple[str, State]] = []

        for owner in OWNERS:
            if owner not in s.owners:
                new_owners = s.owners | {owner}
                new_active = True
                if not s.qam_active and new_active:
                    next_fid = 1 if s.active_fiber is None else ((s.active_fiber % 3) + 1)
                    if serialized_rpc:
                        ns = kick_serialized(
                            new_owners, True, s.pad_haptics, next_fid,
                            s.inflight, s.last_sent, s.backend_enabled, s.backend_haptics,
                        )
                        next_states.append((f"setSessionActive({owner}, true) [scheduleHidWatchSync]", ns))
                    else:
                        inf = add_rpc(s.inflight, (True, s.pad_haptics))
                        if inf is not None:
                            next_states.append((
                                f"setSessionActive({owner}, true) [reconcile -> fork qamSessionEffect -> setHidWatch(true, {str(s.pad_haptics).lower()})]",
                                State(new_owners, True, s.pad_haptics, next_fid, s.pending_finalizers, inf, False, s.last_sent, s.backend_enabled, s.backend_haptics),
                            ))
                else:
                    next_states.append((
                        f"setSessionActive({owner}, true) [already active]",
                        State(new_owners, s.qam_active, s.pad_haptics, s.active_fiber, s.pending_finalizers, s.inflight, s.needs_sync, s.last_sent, s.backend_enabled, s.backend_haptics),
                    ))
            else:
                new_owners = s.owners - {owner}
                new_active = (len(new_owners) > 0) if use_refcount else False
                if s.qam_active and not new_active:
                    if serialized_rpc:
                        ns = kick_serialized(
                            new_owners, False, s.pad_haptics, None,
                            s.inflight, s.last_sent, s.backend_enabled, s.backend_haptics,
                        )
                        next_states.append((f"setSessionActive({owner}, false) [scheduleHidWatchSync]", ns))
                    else:
                        pf = s.pending_finalizers + (1 if s.active_fiber is not None else 0)
                        if pf <= 2:
                            next_states.append((
                                f"setSessionActive({owner}, false) [reconcile -> unawaited Fiber.interrupt(fiber)]",
                                State(new_owners, False, s.pad_haptics, None, pf, s.inflight, False, s.last_sent, s.backend_enabled, s.backend_haptics),
                            ))
                else:
                    next_states.append((
                        f"setSessionActive({owner}, false) [still held by {sorted(new_owners)}]",
                        State(new_owners, s.qam_active, s.pad_haptics, s.active_fiber, s.pending_finalizers, s.inflight, s.needs_sync, s.last_sent, s.backend_enabled, s.backend_haptics),
                    ))

        new_hap = not s.pad_haptics
        if s.qam_active:
            if serialized_rpc:
                ns = kick_serialized(
                    s.owners, s.qam_active, new_hap, s.active_fiber,
                    s.inflight, s.last_sent, s.backend_enabled, s.backend_haptics,
                )
                next_states.append((f"setPadHaptics({str(new_hap).lower()}) [scheduleHidWatchSync]", ns))
            else:
                inf = add_rpc(s.inflight, (True, new_hap))
                if inf is not None:
                    next_states.append((
                        f"setPadHaptics({str(new_hap).lower()}) [syncPadHapticsIfActive -> runFork setHidWatch(true, {str(new_hap).lower()})]",
                        State(s.owners, s.qam_active, new_hap, s.active_fiber, s.pending_finalizers, inf, False, s.last_sent, s.backend_enabled, s.backend_haptics),
                    ))
        else:
            next_states.append((
                f"setPadHaptics({str(new_hap).lower()}) [qamActive=false, no RPC]",
                State(s.owners, s.qam_active, new_hap, s.active_fiber, s.pending_finalizers, s.inflight, s.needs_sync, s.last_sent, s.backend_enabled, s.backend_haptics),
            ))

        if not serialized_rpc and s.pending_finalizers > 0:
            inf = add_rpc(s.inflight, (False, None))
            if inf is not None:
                next_states.append((
                    "Fiber.interrupt finalizer emits setHidWatch(false)",
                    State(s.owners, s.qam_active, s.pad_haptics, s.active_fiber, s.pending_finalizers - 1, inf, False, s.last_sent, s.backend_enabled, s.backend_haptics),
                ))

        seen_msgs = set()
        for idx, msg in enumerate(s.inflight):
            if msg in seen_msgs:
                continue
            seen_msgs.add(msg)
            rem = s.inflight[:idx] + s.inflight[idx + 1:]
            en, hap = msg
            new_be_hap = s.backend_haptics if hap is None else hap
            if serialized_rpc:
                new_last_sent = (en, new_be_hap)
                if s.needs_sync:
                    ns = kick_serialized(
                        s.owners, s.qam_active, s.pad_haptics, s.active_fiber,
                        (), new_last_sent, en, new_be_hap,
                    )
                else:
                    ns = State(
                        s.owners, s.qam_active, s.pad_haptics, s.active_fiber, 0,
                        (), False, new_last_sent, en, new_be_hap,
                    )
                next_states.append((
                    f"Backend completes setHidWatch({str(en).lower()}{'' if hap is None else ', ' + str(hap).lower()})",
                    ns,
                ))
            else:
                next_states.append((
                    f"Backend receives setHidWatch({str(en).lower()}{'' if hap is None else ', ' + str(hap).lower()})",
                    State(s.owners, s.qam_active, s.pad_haptics, s.active_fiber, s.pending_finalizers, rem, False, s.last_sent, en, new_be_hap),
                ))

        for action, ns in next_states:
            if ns not in visited:
                visited.add(ns)
                parent[ns] = (s, action)
                q.append(ns)

    return len(visited), violations


@dataclass(frozen=True)
class EditHoldModelState:
    phase: str
    shown: int | None
    baseline: int | None
    pending_value: int | None
    pending_ttl: int
    dragging: bool
    external_enabled: bool
    backend_value: int
    inflight_commit: int | None
    illegal_disabled_write: bool


def reduce_edit_hold_model(
    s: EditHoldModelState,
    action: tuple,
    *,
    guard_editing: bool = True,
    honor_external_disable: bool = True,
    rollback_on_commit_fail: bool = True,
    clear_drag_on_disable: bool = True,
) -> EditHoldModelState:
    kind = action[0]
    if kind == "start_edit":
        if not s.external_enabled or s.shown is None or s.inflight_commit is not None:
            return s
        return EditHoldModelState(
            "editing", s.shown, s.shown, s.pending_value, s.pending_ttl,
            s.dragging, s.external_enabled, s.backend_value, None, s.illegal_disabled_write,
        )
    if kind == "step_draft":
        val = action[1]
        if (s.phase != "editing" and not s.dragging) or s.inflight_commit is not None:
            return s
        next_phase = "editing" if s.phase == "editing" else "pending"
        prior_base = s.baseline if s.baseline is not None else (s.shown if s.phase == "idle" else None)
        return EditHoldModelState(
            next_phase, val, prior_base,
            val if next_phase == "pending" else s.pending_value,
            HOLD_TTL if next_phase == "pending" else s.pending_ttl,
            s.dragging, s.external_enabled, s.backend_value, None, s.illegal_disabled_write,
        )
    if kind == "commit":
        val = action[1]
        if not s.external_enabled or s.inflight_commit is not None:
            return s
        prior_confirmed = s.baseline if s.baseline is not None else (s.shown if s.phase == "idle" else s.backend_value)
        return EditHoldModelState(
            "pending", val, prior_confirmed, val, HOLD_TTL,
            False, s.external_enabled, s.backend_value, val, s.illegal_disabled_write,
        )
    if kind == "commit_ack":
        if s.inflight_commit is None:
            return s
        return EditHoldModelState(
            s.phase, s.shown, s.baseline, s.pending_value, s.pending_ttl,
            s.dragging, s.external_enabled, s.inflight_commit, None, s.illegal_disabled_write,
        )
    if kind == "commit_failed":
        if s.inflight_commit is None:
            return s
        if not rollback_on_commit_fail:
            return EditHoldModelState(
                s.phase, s.shown, s.baseline, s.pending_value, s.pending_ttl,
                s.dragging, s.external_enabled, s.backend_value, None, s.illegal_disabled_write,
            )
        return EditHoldModelState(
            "idle", s.backend_value, None, None, 0,
            False, s.external_enabled, s.backend_value, None, s.illegal_disabled_write,
        )
    if kind == "cancel":
        if s.phase != "editing":
            return s
        rev = s.baseline if s.baseline is not None else s.shown
        return EditHoldModelState(
            "idle", rev, None, None, 0,
            s.dragging, s.external_enabled, s.backend_value, s.inflight_commit, s.illegal_disabled_write,
        )
    if kind == "set_drag":
        drag = action[1]
        if drag and (not s.external_enabled or s.inflight_commit is not None):
            return s
        return EditHoldModelState(
            s.phase, s.shown, s.baseline, s.pending_value, s.pending_ttl,
            drag, s.external_enabled, s.backend_value, s.inflight_commit, s.illegal_disabled_write,
        )
    if kind == "pointer_up":
        if not s.dragging:
            return s
        if clear_drag_on_disable:
            if not s.external_enabled:
                rev = s.baseline if s.baseline is not None else s.backend_value
                return EditHoldModelState(
                    "idle", rev, None, None, 0,
                    False, s.external_enabled, s.backend_value, s.inflight_commit, s.illegal_disabled_write,
                )
        else:
            if not s.external_enabled and s.shown is not None:
                # Buggy QamChargeLimit pointerUp without latest enabled check sends disabled write!
                return EditHoldModelState(
                    "pending", s.shown, s.shown, s.shown, HOLD_TTL,
                    False, s.external_enabled, s.backend_value, s.shown, True,
                )
        if s.shown is None:
            return EditHoldModelState(
                s.phase, s.shown, s.baseline, s.pending_value, s.pending_ttl,
                False, s.external_enabled, s.backend_value, s.inflight_commit, s.illegal_disabled_write,
            )
        prior_confirmed = s.baseline if s.baseline is not None else s.backend_value
        return EditHoldModelState(
            "pending", s.shown, prior_confirmed, s.shown, HOLD_TTL,
            False, s.external_enabled, s.backend_value, s.shown, s.illegal_disabled_write,
        )
    if kind == "backend_change":
        new_be, new_en = action[1], action[2]
        if s.inflight_commit is not None:
            return s
        return EditHoldModelState(
            s.phase, s.shown, s.baseline, s.pending_value, s.pending_ttl,
            s.dragging, new_en, new_be, s.inflight_commit, s.illegal_disabled_write,
        )
    if kind == "clock_tick":
        next_ttl = max(0, s.pending_ttl - 1)
        return EditHoldModelState(
            s.phase, s.shown, s.baseline, s.pending_value, next_ttl,
            s.dragging, s.external_enabled, s.backend_value, s.inflight_commit, s.illegal_disabled_write,
        )
    if kind == "poll_tick":
        next_drag = False if (clear_drag_on_disable and not s.external_enabled) else s.dragging
        if (
            honor_external_disable
            and not s.external_enabled
            and s.inflight_commit is None
            and (s.phase == "editing" or s.pending_value is not None)
        ):
            return EditHoldModelState(
                "idle", s.backend_value, None, None, 0,
                next_drag, s.external_enabled, s.backend_value, None, s.illegal_disabled_write,
            )
        next_phase = s.phase
        next_baseline = s.baseline
        if (guard_editing and next_phase == "editing") or next_drag:
            return EditHoldModelState(
                next_phase, s.shown, next_baseline, s.pending_value, s.pending_ttl,
                next_drag, s.external_enabled, s.backend_value, s.inflight_commit, s.illegal_disabled_write,
            )
        if s.pending_value is not None and s.pending_ttl > 0 and s.backend_value != s.pending_value:
            return EditHoldModelState(
                "pending", s.pending_value, next_baseline, s.pending_value, s.pending_ttl,
                next_drag, s.external_enabled, s.backend_value, s.inflight_commit, s.illegal_disabled_write,
            )
        return EditHoldModelState(
            "idle", s.backend_value, None, None, 0,
            next_drag, s.external_enabled, s.backend_value, s.inflight_commit, s.illegal_disabled_write,
        )
    raise ValueError(f"unknown action {action}")


def explore_edit_hold(
    *,
    guard_editing: bool = True,
    honor_external_disable: bool = True,
    rollback_on_commit_fail: bool = True,
    clear_drag_on_disable: bool = True,
):
    init = EditHoldModelState(
        phase="idle",
        shown=80,
        baseline=None,
        pending_value=None,
        pending_ttl=0,
        dragging=False,
        external_enabled=True,
        backend_value=80,
        inflight_commit=None,
        illegal_disabled_write=False,
    )
    visited: set[EditHoldModelState] = {init}
    parent: dict[EditHoldModelState, tuple[EditHoldModelState | None, str]] = {init: (None, "INIT")}
    q: deque[EditHoldModelState] = deque([init])
    violation: list[str] | None = None

    def trace_of(s: EditHoldModelState, tail_msg: str) -> list[str]:
        steps = []
        cur: EditHoldModelState | None = s
        while cur is not None:
            prev, act = parent[cur]
            if act != "INIT":
                steps.append(
                    f"{act} -> phase={cur.phase}, shown={cur.shown}, pending=({cur.pending_value}, ttl={cur.pending_ttl}), "
                    f"drag={cur.dragging}, extEnabled={cur.external_enabled}, backend={cur.backend_value}, inflight={cur.inflight_commit}"
                )
            cur = prev
        steps.reverse()
        steps.append(tail_msg)
        return steps

    while q:
        s = q.popleft()
        candidate_actions: list[tuple[str, tuple]] = [
            ("start_edit()", ("start_edit",)),
            ("cancel()", ("cancel",)),
            ("poll_tick()", ("poll_tick",)),
            ("clock_tick()", ("clock_tick",)),
            ("set_drag(true)", ("set_drag", True)),
            ("pointer_up()", ("pointer_up",)),
            ("commit_ack()", ("commit_ack",)),
            ("commit_failed()", ("commit_failed",)),
        ]
        for v in HOLD_VALS:
            candidate_actions.append((f"step_draft({v})", ("step_draft", v)))
            candidate_actions.append((f"commit({v})", ("commit", v)))
            for en in (True, False):
                candidate_actions.append((f"backend_change(val={v}, enabled={str(en).lower()})", ("backend_change", v, en)))

        for label, act in candidate_actions:
            ns = reduce_edit_hold_model(
                s,
                act,
                guard_editing=guard_editing,
                honor_external_disable=honor_external_disable,
                rollback_on_commit_fail=rollback_on_commit_fail,
                clear_drag_on_disable=clear_drag_on_disable,
            )
            if violation is None:
                if ns.illegal_disabled_write:
                    violation = trace_of(
                        s,
                        f"{label} VIOLATED P4d (pointerUp fired commit while external_enabled=false)",
                    )
                elif act[0] == "commit_failed" and s.inflight_commit is not None:
                    # P4e: Commit failure with unchanged server value must immediately roll back to backend_value.
                    if ns.phase != "idle" or ns.shown != s.backend_value or ns.pending_value is not None:
                        violation = trace_of(
                            s,
                            f"{label} VIOLATED P4e (failed commit stayed on draft {ns.shown} instead of rolling back to server {s.backend_value})",
                        )
                elif act[0] == "poll_tick":
                    # P4a: While editing and externally enabled (even after >3,500ms / ttl==0 and multiple polls), poll_tick must never overwrite draft.
                    if s.phase == "editing" and s.external_enabled:
                        if ns.phase != "editing" or ns.shown != s.shown:
                            violation = trace_of(
                                s,
                                f"{label} VIOLATED P4a (draft clobbered while editing: {s.shown} -> {ns.shown}, phase {s.phase} -> {ns.phase})",
                            )
                    # P4b: While dragging and externally enabled, poll_tick must never overwrite shown.
                    elif s.dragging and s.external_enabled and ns.shown != s.shown:
                        violation = trace_of(
                            s,
                            f"{label} VIOLATED P4b (drag preview clobbered: {s.shown} -> {ns.shown})",
                        )
                    # P4c: While pending hold TTL > 0 and externally enabled, stale poll_tick must not snap back to old backend_value.
                    elif (
                        s.external_enabled
                        and s.phase != "editing"
                        and not s.dragging
                        and s.pending_value is not None
                        and s.pending_ttl > 0
                        and ns.shown != s.pending_value
                    ):
                        violation = trace_of(
                            s,
                            f"{label} VIOLATED P4c (pending commit snapped back: expected {s.pending_value}, got {ns.shown})",
                        )
                    # P4d: If externally disabled during editing or dragging (with no inflight commit), poll_tick MUST clear dragging & exit to confirmed backend_value.
                    if not s.external_enabled and s.inflight_commit is None:
                        if (s.phase == "editing" or s.dragging) and (ns.phase != "idle" or ns.dragging or ns.shown != s.backend_value):
                            violation = trace_of(
                                s,
                                f"{label} VIOLATED P4d (external disable failed to clear editing/dragging cleanly: phase={ns.phase}, drag={ns.dragging}, shown={ns.shown})",
                            )
            if ns not in visited:
                visited.add(ns)
                parent[ns] = (s, label)
                q.append(ns)

    return len(visited), violation


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--prove-ability-to-fail", action="store_true", help="Also run broken variants to prove P1..P4 catch regressions.")
    args = ap.parse_args()

    has_refcount, serialized, anchor_errors = check_code_anchors(EFFECT_RUNTIME)
    print(f"Target: {EFFECT_RUNTIME.relative_to(REPO_ROOT)} + {EDIT_HOLD_SYNC.relative_to(REPO_ROOT)} (4 controls)")
    print(f"Code anchors: refcount={has_refcount}, serialized_rpc={serialized}, anchor_errors={len(anchor_errors)}")
    for err in anchor_errors:
        print(f"  ERROR: {err}")

    states, violations = explore(use_refcount=has_refcount, serialized_rpc=serialized)
    eh_states, p4_violation = explore_edit_hold(
        guard_editing=True,
        honor_external_disable=True,
        rollback_on_commit_fail=True,
        clear_drag_on_disable=True,
    )
    if p4_violation is not None:
        violations["P4"] = p4_violation
    print(
        f"Explored {states} hid_watch states + {eh_states} edit-hold states "
        f"(bounds: owners={OWNERS}, max_inflight={MAX_INFLIGHT}, hold_vals={HOLD_VALS})."
    )

    for prop, desc in [
        ("P3", "Multi-mount lease accounting (qamActive == activeSessionOwners.size > 0)"),
        ("P1", "Quiescent liveness/safety: mounted QAM => backend hid_watch enabled with current padHaptics"),
        ("P2", "Quiescent safety: closed QAM => backend hid_watch disabled (no leaked HID thread)"),
        ("P4", "4-control edit-hold isolation (>3.5s multi-poll zero bounce, commit_failed rollback & mid-drag disable abort)"),
    ]:
        if prop not in violations:
            print(f"  [PASS] {prop}: {desc}")
        else:
            print(f"  [FAIL] {prop}: {desc}")
            print("    Shortest counterexample:")
            for i, step in enumerate(violations[prop], 1):
                print(f"      {i}. {step}")

    if args.prove_ability_to_fail:
        print("\n=== Ability-to-fail proof 1 (broken single-boolean variant without ref-counting) ===")
        b1_states, b1_viol = explore(use_refcount=False, serialized_rpc=False)
        print(f"Explored {b1_states} states; failed={sorted(b1_viol.keys())}")
        if "P3" not in b1_viol:
            print("ERROR: broken refcount variant did not fail P3!")
            return 2

        print("\n=== Ability-to-fail proof 2 (legacy unserialized runFork + unawaited interrupt) ===")
        b2_states, b2_viol = explore(use_refcount=True, serialized_rpc=False)
        print(f"Explored {b2_states} states; failed={sorted(b2_viol.keys())}")
        if "P1" not in b2_viol or "P2" not in b2_viol:
            print("ERROR: legacy unserialized variant did not fail P1 & P2!")
            return 2

        print("\n=== Ability-to-fail proof 3 (unprotected poll_tick overwriting active user edit draft) ===")
        b3_states, b3_p4 = explore_edit_hold(guard_editing=False)
        print(f"Explored {b3_states} edit-hold states; caught_P4={b3_p4 is not None}")
        if b3_p4 is None:
            print("ERROR: unprotected poll_tick variant did not fail P4!")
            return 2

        print("\n=== Ability-to-fail proof 4 (missing external-disable escape leaving stuck edit mode) ===")
        b4_states, b4_p4 = explore_edit_hold(honor_external_disable=False)
        print(f"Explored {b4_states} edit-hold states; caught_P4={b4_p4 is not None}")
        if b4_p4 is None:
            print("ERROR: stuck external-disable variant did not fail P4!")
            return 2

        print("\n=== Ability-to-fail proof 5 (missing commit_failed rollback leaving stuck draft on unchanged server value) ===")
        b5_states, b5_p4 = explore_edit_hold(rollback_on_commit_fail=False)
        print(f"Explored {b5_states} edit-hold states; caught_P4={b5_p4 is not None}")
        if b5_p4 is None:
            print("ERROR: missing commit_failed rollback variant did not fail P4!")
            return 2

        print("\n=== Ability-to-fail proof 6 (missing mid-drag enabled->false dragging reset & pointerUp guard) ===")
        b6_states, b6_p4 = explore_edit_hold(clear_drag_on_disable=False)
        print(f"Explored {b6_states} edit-hold states; caught_P4={b6_p4 is not None}")
        if b6_p4 is None:
            print("ERROR: mid-drag external-disable variant did not fail P4!")
            return 2

    if anchor_errors or violations:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
