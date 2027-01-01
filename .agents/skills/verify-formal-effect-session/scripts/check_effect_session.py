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
import tempfile
import subprocess
import shutil
import json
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
                "!hasLiveWritePermission()",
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

    if QAM_CHARGE_LIMIT.exists():
        qtext = QAM_CHARGE_LIMIT.read_text(encoding="utf-8")
        for forbidden in ("syncChargeLimitPollState", "finalizeChargeLimitPointerUp"):
            if forbidden in qtext:
                errors.append(f"PARALLEL TEST STUB FORBIDDEN: '{forbidden}' found in src/QamChargeLimit.tsx")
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
    optimistic_enable_ttl: int
    optimistic_confirmed: bool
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
    clear_drag_on_poll_disable: bool = True,
    clear_drag_on_move_disable: bool = True,
    trust_optimistic_for_write: bool = False,
) -> EditHoldModelState:
    kind = action[0]
    display_on = (
        True
        if (s.optimistic_enable_ttl > 0 and not s.optimistic_confirmed and not s.external_enabled)
        else s.external_enabled
    )

    if kind == "user_enable_toggle":
        # User toggles ChargeLimit ON: optimistic UI display turns on for HOLD_TTL, confirmed immediately if host accepts
        host_accepts = action[1]
        next_ext = True if host_accepts else s.external_enabled
        next_opt_ttl = 0 if (next_ext and not trust_optimistic_for_write) else HOLD_TTL
        next_confirmed = bool(next_ext)
        return EditHoldModelState(
            s.phase, s.shown, s.baseline, s.pending_value, s.pending_ttl,
            s.dragging, next_ext, next_opt_ttl, next_confirmed,
            s.backend_value, s.inflight_commit, s.illegal_disabled_write,
        )

    if kind == "start_edit":
        if not display_on or s.shown is None or s.inflight_commit is not None:
            return s
        if not trust_optimistic_for_write and not s.external_enabled:
            return EditHoldModelState(
                "idle", s.backend_value, None, None, 0,
                False, False, 0, False, s.backend_value, None, False,
            )
        return EditHoldModelState(
            "editing", s.shown, s.shown, s.pending_value, s.pending_ttl,
            s.dragging, s.external_enabled, s.optimistic_enable_ttl, s.optimistic_confirmed,
            s.backend_value, None, s.illegal_disabled_write,
        )

    if kind == "step_draft":
        val = action[1]
        if (s.phase != "editing" and not s.dragging) or s.inflight_commit is not None:
            return s
        if not s.external_enabled and (s.optimistic_confirmed or s.optimistic_enable_ttl == 0) and not trust_optimistic_for_write:
            next_drag = False if clear_drag_on_move_disable else s.dragging
            if honor_external_disable:
                return EditHoldModelState(
                    "idle", s.backend_value, None, None, 0,
                    next_drag, False, 0, s.optimistic_confirmed,
                    s.backend_value, None, s.illegal_disabled_write,
                )
            return EditHoldModelState(
                s.phase, s.shown, s.baseline, s.pending_value, s.pending_ttl,
                next_drag, False, 0, s.optimistic_confirmed,
                s.backend_value, None, s.illegal_disabled_write,
            )
        next_phase = "editing" if s.phase == "editing" else "pending"
        prior_base = s.baseline if s.baseline is not None else (s.shown if s.phase == "idle" else None)
        next_opt_ttl = 0 if (s.external_enabled and not trust_optimistic_for_write) else s.optimistic_enable_ttl
        return EditHoldModelState(
            next_phase, val, prior_base,
            val if next_phase == "pending" else s.pending_value,
            HOLD_TTL if next_phase == "pending" else s.pending_ttl,
            s.dragging, s.external_enabled, next_opt_ttl, s.optimistic_confirmed or s.external_enabled,
            s.backend_value, None, s.illegal_disabled_write,
        )

    if kind == "commit":
        val = action[1]
        if s.inflight_commit is not None or not display_on:
            return s
        write_permitted = (display_on if trust_optimistic_for_write else s.external_enabled)
        if not write_permitted:
            return EditHoldModelState(
                "idle", s.backend_value, None, None, 0,
                False, s.external_enabled, 0, False, s.backend_value, None, s.illegal_disabled_write,
            )
        illegal = not s.external_enabled
        prior_confirmed = s.baseline if s.baseline is not None else (s.shown if s.phase == "idle" else s.backend_value)
        return EditHoldModelState(
            "pending", val, prior_confirmed, val, HOLD_TTL,
            False, s.external_enabled, s.optimistic_enable_ttl, s.optimistic_confirmed,
            s.backend_value, val, s.illegal_disabled_write or illegal,
        )

    if kind == "commit_ack":
        if s.inflight_commit is None:
            return s
        return EditHoldModelState(
            s.phase, s.shown, s.baseline, s.pending_value, s.pending_ttl,
            s.dragging, s.external_enabled, s.optimistic_enable_ttl, s.optimistic_confirmed,
            s.inflight_commit, None, s.illegal_disabled_write,
        )

    if kind == "commit_failed":
        if s.inflight_commit is None:
            return s
        if not rollback_on_commit_fail:
            return EditHoldModelState(
                s.phase, s.shown, s.baseline, s.pending_value, s.pending_ttl,
                s.dragging, s.external_enabled, s.optimistic_enable_ttl, s.optimistic_confirmed,
                s.backend_value, None, s.illegal_disabled_write,
            )
        return EditHoldModelState(
            "idle", s.backend_value, None, None, 0,
            False, s.external_enabled, s.optimistic_enable_ttl, s.optimistic_confirmed,
            s.backend_value, None, s.illegal_disabled_write,
        )

    if kind == "cancel":
        if s.phase != "editing":
            return s
        rev = s.baseline if s.baseline is not None else s.shown
        return EditHoldModelState(
            "idle", rev, None, None, 0,
            s.dragging, s.external_enabled, s.optimistic_enable_ttl, s.optimistic_confirmed,
            s.backend_value, s.inflight_commit, s.illegal_disabled_write,
        )

    if kind == "set_drag":
        drag = action[1]
        if drag and (not display_on or s.inflight_commit is not None):
            return s
        next_opt_ttl = 0 if (s.external_enabled and not trust_optimistic_for_write) else s.optimistic_enable_ttl
        return EditHoldModelState(
            s.phase, s.shown, s.baseline, s.pending_value, s.pending_ttl,
            drag, s.external_enabled, next_opt_ttl, s.optimistic_confirmed or s.external_enabled,
            s.backend_value, s.inflight_commit, s.illegal_disabled_write,
        )

    if kind == "pointer_up":
        if not s.dragging:
            return s
        write_permitted = (display_on if trust_optimistic_for_write else s.external_enabled)
        if not write_permitted:
            return EditHoldModelState(
                "idle", s.backend_value, None, None, 0,
                False, s.external_enabled, 0, False, s.backend_value, s.inflight_commit, s.illegal_disabled_write,
            )
        if s.shown is None:
            return EditHoldModelState(
                s.phase, s.shown, s.baseline, s.pending_value, s.pending_ttl,
                False, s.external_enabled, s.optimistic_enable_ttl, s.optimistic_confirmed,
                s.backend_value, s.inflight_commit, s.illegal_disabled_write,
            )
        illegal = not s.external_enabled
        prior_confirmed = s.baseline if s.baseline is not None else s.backend_value
        return EditHoldModelState(
            "pending", s.shown, prior_confirmed, s.shown, HOLD_TTL,
            False, s.external_enabled, s.optimistic_enable_ttl, s.optimistic_confirmed,
            s.backend_value, s.shown, s.illegal_disabled_write or illegal,
        )

    if kind == "backend_change":
        new_be, new_en = action[1], action[2]
        if s.inflight_commit is not None:
            return s
        return EditHoldModelState(
            s.phase, s.shown, s.baseline, s.pending_value, s.pending_ttl,
            s.dragging, new_en, s.optimistic_enable_ttl, s.optimistic_confirmed or new_en,
            new_be, s.inflight_commit, s.illegal_disabled_write,
        )

    if kind == "clock_tick":
        next_ttl = max(0, s.pending_ttl - 1)
        next_opt = max(0, s.optimistic_enable_ttl - 1)
        return EditHoldModelState(
            s.phase, s.shown, s.baseline, s.pending_value, next_ttl,
            s.dragging, s.external_enabled, next_opt, s.optimistic_confirmed,
            s.backend_value, s.inflight_commit, s.illegal_disabled_write,
        )

    if kind == "poll_tick":
        next_opt = 0 if (s.external_enabled and not trust_optimistic_for_write) else s.optimistic_enable_ttl
        next_conf = s.optimistic_confirmed or s.external_enabled
        masked_on = (
            True
            if (
                next_opt > 0
                and (trust_optimistic_for_write or not next_conf)
                and not s.external_enabled
            )
            else s.external_enabled
        )
        next_drag = False if (clear_drag_on_poll_disable and not masked_on) else s.dragging
        if (
            honor_external_disable
            and not masked_on
            and s.inflight_commit is None
            and (s.phase == "editing" or s.pending_value is not None)
        ):
            return EditHoldModelState(
                "idle", s.backend_value, None, None, 0,
                next_drag, s.external_enabled, 0, next_conf, s.backend_value, None, s.illegal_disabled_write,
            )
        next_phase = s.phase
        next_baseline = s.backend_value if (s.baseline is not None and s.backend_value is not None) else s.baseline
        if (guard_editing and next_phase == "editing") or next_drag:
            return EditHoldModelState(
                next_phase, s.shown, next_baseline, s.pending_value, s.pending_ttl,
                next_drag, s.external_enabled, next_opt, next_conf, s.backend_value, s.inflight_commit, s.illegal_disabled_write,
            )
        if s.pending_value is not None and s.pending_ttl > 0 and s.backend_value != s.pending_value:
            return EditHoldModelState(
                "pending", s.pending_value, next_baseline, s.pending_value, s.pending_ttl,
                next_drag, s.external_enabled, next_opt, next_conf, s.backend_value, s.inflight_commit, s.illegal_disabled_write,
            )
        return EditHoldModelState(
            "idle", s.backend_value, None, None, 0,
            next_drag, s.external_enabled, next_opt, next_conf, s.backend_value, s.inflight_commit, s.illegal_disabled_write,
        )
    raise ValueError(f"unknown action {action}")


def explore_edit_hold(
    *,
    guard_editing: bool = True,
    honor_external_disable: bool = True,
    rollback_on_commit_fail: bool = True,
    clear_drag_on_poll_disable: bool = True,
    clear_drag_on_move_disable: bool = True,
    trust_optimistic_for_write: bool = False,
):
    init = EditHoldModelState(
        phase="idle",
        shown=80,
        baseline=None,
        pending_value=None,
        pending_ttl=0,
        dragging=False,
        external_enabled=False,
        optimistic_enable_ttl=0,
        optimistic_confirmed=False,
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
                    f"drag={cur.dragging}, extEnabled={cur.external_enabled}, optTtl={cur.optimistic_enable_ttl}, "
                    f"backend={cur.backend_value}, inflight={cur.inflight_commit}"
                )
            cur = prev
        steps.reverse()
        steps.append(tail_msg)
        return steps

    while q:
        s = q.popleft()
        candidate_actions: list[tuple[str, tuple]] = [
            ("user_enable_toggle(host_accepts=true)", ("user_enable_toggle", True)),
            ("user_enable_toggle(host_accepts=false)", ("user_enable_toggle", False)),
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
                clear_drag_on_poll_disable=clear_drag_on_poll_disable,
                clear_drag_on_move_disable=clear_drag_on_move_disable,
                trust_optimistic_for_write=trust_optimistic_for_write,
            )
            if violation is None:
                if ns.illegal_disabled_write:
                    violation = trace_of(
                        s,
                        f"{label} VIOLATED P4d (commit/writeLimit fired while live external_enabled=false)",
                    )
                elif act[0] == "commit_failed" and s.inflight_commit is not None:
                    if ns.phase != "idle" or ns.shown != s.backend_value or ns.pending_value is not None:
                        violation = trace_of(
                            s,
                            f"{label} VIOLATED P4e (failed commit stayed on draft {ns.shown} instead of rolling back to server {s.backend_value})",
                        )
                elif act[0] == "step_draft" and (s.phase == "editing" or s.dragging) and not s.external_enabled and (s.optimistic_confirmed or s.optimistic_enable_ttl == 0) and s.inflight_commit is None:
                    if ns.phase != "idle" or ns.dragging or ns.shown != s.backend_value:
                        violation = trace_of(
                            s,
                            f"{label} VIOLATED P4d (live pointerMove/step_draft observed external disable but failed to abort gesture & revert: phase={ns.phase}, drag={ns.dragging}, shown={ns.shown})",
                        )
                elif act[0] == "poll_tick":
                    if s.phase == "editing" and s.external_enabled:
                        if ns.phase != "editing" or ns.shown != s.shown:
                            violation = trace_of(
                                s,
                                f"{label} VIOLATED P4a (draft clobbered while editing: {s.shown} -> {ns.shown}, phase {s.phase} -> {ns.phase})",
                            )
                    elif s.dragging and s.external_enabled and ns.shown != s.shown:
                        violation = trace_of(
                            s,
                            f"{label} VIOLATED P4b (drag preview clobbered: {s.shown} -> {ns.shown})",
                        )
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
                    if (
                        not s.external_enabled
                        and (s.optimistic_confirmed or s.optimistic_enable_ttl == 0)
                        and s.inflight_commit is None
                    ):
                        if (s.phase == "editing" or s.dragging) and (
                            ns.phase != "idle" or ns.dragging or ns.shown != s.backend_value
                        ):
                            violation = trace_of(
                                s,
                                f"{label} VIOLATED P4d (external disable failed to clear editing/dragging cleanly: phase={ns.phase}, drag={ns.dragging}, shown={ns.shown})",
                            )
            if ns not in visited:
                visited.add(ns)
                parent[ns] = (s, label)
                q.append(ns)

    return len(visited), violation


LIVE_P4_NODE_PROBE = r"""
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { language: "en-US", languages: ["en-US"] },
});

const overrides = JSON.parse(readFileSync(process.argv[2], "utf8"));
const root = process.cwd();

const REACT_HARNESS = `
export const Fragment = Symbol.for("pt.fragment");
let activeFiber = null;
let activeRenderer = null;
function depsEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}
export function createElement(type, props, ...children) {
  const nextProps = { ...(props || {}) };
  const key = nextProps.key !== undefined ? String(nextProps.key) : null;
  const ref = nextProps.ref !== undefined ? nextProps.ref : null;
  delete nextProps.key; delete nextProps.ref;
  if (children.length === 1) nextProps.children = children[0];
  else if (children.length > 1) nextProps.children = children;
  return { $$typeof: "pt.element", type, props: nextProps, key, ref };
}
export function jsx(type, props, key) {
  const nextProps = { ...(props || {}) };
  const ref = nextProps.ref !== undefined ? nextProps.ref : null;
  delete nextProps.ref;
  return { $$typeof: "pt.element", type, props: nextProps, key: key !== undefined ? String(key) : null, ref };
}
export const jsxs = jsx;
export const jsxDEV = jsx;
export function cloneElement(el, extraProps, ...children) {
  const merged = { ...(el?.props || {}), ...(extraProps || {}) };
  if (children.length === 1) merged.children = children[0];
  else if (children.length > 1) merged.children = children;
  return { ...el, props: merged };
}
export function forwardRef(render) { return { $$typeof: "pt.forward_ref", render }; }
export function memo(comp) { return comp; }
function nextHook(kind) {
  const idx = activeFiber.hookIndex++;
  if (idx >= activeFiber.hooks.length) activeFiber.hooks.push({ kind });
  return activeFiber.hooks[idx];
}
export function useState(initial) {
  const h = nextHook("state");
  const renderer = activeRenderer;
  if (!("value" in h)) {
    h.value = typeof initial === "function" ? initial() : initial;
    h.set = (u) => {
      const next = typeof u === "function" ? u(h.value) : u;
      if (!Object.is(h.value, next)) { h.value = next; renderer.scheduleRender(); }
    };
  }
  return [h.value, h.set];
}
export function useRef(initial) {
  const h = nextHook("ref");
  if (!("ref" in h)) h.ref = { current: initial };
  return h.ref;
}
export function useMemo(factory, deps) {
  const h = nextHook("memo");
  if (!("value" in h) || !deps || !depsEqual(h.deps, deps)) { h.value = factory(); h.deps = deps; }
  return h.value;
}
export function useCallback(fn, deps) { return useMemo(() => fn, deps); }
export function useEffect(effect, deps) {
  const h = nextHook("effect");
  if (!("ran" in h) || !deps || !depsEqual(h.deps, deps)) {
    h.deps = deps;
    activeRenderer.pendingEffects.push(() => {
      if (typeof h.cleanup === "function") { const prev = h.cleanup; h.cleanup = undefined; prev(); }
      const cl = effect();
      h.cleanup = typeof cl === "function" ? cl : undefined;
      h.ran = true;
    });
  }
}
export function useSyncExternalStore(subscribe, getSnapshot) {
  const h = nextHook("store");
  const renderer = activeRenderer;
  const snap = getSnapshot();
  h.getSnapshot = getSnapshot; h.value = snap;
  if (!("subscribed" in h) || h.subscribeFn !== subscribe) {
    h.subscribeFn = subscribe;
    activeRenderer.pendingEffects.push(() => {
      if (typeof h.cleanup === "function") h.cleanup();
      const unsub = subscribe(() => {
        const latest = h.getSnapshot();
        if (!Object.is(h.value, latest)) { h.value = latest; renderer.scheduleRender(); }
      });
      h.cleanup = typeof unsub === "function" ? unsub : undefined;
      h.subscribed = true;
    });
  }
  return snap;
}
export function __mountComponent(Component, initialProps) {
  const fibers = new Map();
  let props = initialProps, tree = null, unmounted = false, rendering = false, flushing = false, dirty = false;
  const renderer = {
    pendingEffects: [],
    scheduleRender() {
      if (unmounted) return;
      if (rendering || flushing) { dirty = true; return; }
      runRender();
    },
  };
  function evalNode(node, path) {
    if (node == null || typeof node === "boolean" || typeof node === "string" || typeof node === "number") return node;
    if (Array.isArray(node)) return node.map((c, i) => evalNode(c, path + "[" + (c?.key ?? i) + "]"));
    if (node.type === Fragment) return evalNode(node.props?.children, path + "/frag");
    if (typeof node.type === "function" || node.type?.$$typeof === "pt.forward_ref") {
      const fKey = path + "::" + (node.type.name || "comp");
      let fiber = fibers.get(fKey);
      if (!fiber) { fiber = { hooks: [], hookIndex: 0, seen: true }; fibers.set(fKey, fiber); }
      else { fiber.hookIndex = 0; fiber.seen = true; }
      const pF = activeFiber, pR = activeRenderer;
      activeFiber = fiber; activeRenderer = renderer;
      let rendered;
      try {
        rendered = node.type?.$$typeof === "pt.forward_ref"
          ? node.type.render(node.props || {}, node.ref ?? null)
          : node.type(node.props || {});
      } finally { activeFiber = pF; activeRenderer = pR; }
      return evalNode(rendered, fKey);
    }
    if (node.ref) {
      const domStub = {
        tagName: String(node.type || "div").toUpperCase(),
        focus() {}, scrollIntoView() {}, contains: () => false, querySelector: () => null, closest: () => null, setPointerCapture() {},
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100 }),
      };
      if (typeof node.ref === "function") node.ref(domStub);
      else if (typeof node.ref === "object") node.ref.current = domStub;
    }
    const children = evalNode(node.props?.children, path + "/" + String(node.type));
    return { ...node, props: { ...(node.props || {}), children } };
  }
  function cleanupFiber(fiber) {
    for (let i = fiber.hooks.length - 1; i >= 0; i--) {
      const h = fiber.hooks[i];
      if (typeof h.cleanup === "function") { const fn = h.cleanup; h.cleanup = undefined; fn(); }
    }
  }
  function runRender() {
    if (unmounted) return;
    do {
      dirty = false; rendering = true; renderer.pendingEffects = [];
      for (const f of fibers.values()) f.seen = false;
      tree = evalNode(createElement(Component, props), "root");
      rendering = false;
      for (const [k, f] of [...fibers.entries()]) { if (!f.seen) { cleanupFiber(f); fibers.delete(k); } }
      const effects = renderer.pendingEffects.splice(0);
      flushing = true;
      try { for (const eff of effects) if (!unmounted) eff(); } finally { flushing = false; }
    } while (dirty && !unmounted);
  }
  runRender();
  return {
    get tree() { return tree; },
    rerender(nextProps = props) { props = nextProps; runRender(); },
    unmount() {
      if (unmounted) return;
      unmounted = true;
      const all = [...fibers.values()].reverse();
      fibers.clear();
      for (const f of all) cleanupFiber(f);
      tree = null;
    },
  };
}
export default { Fragment, createElement, cloneElement, forwardRef, memo, useState, useRef, useMemo, useCallback, useEffect, useSyncExternalStore };
`;

const overrideMap = new Map(Object.entries(overrides).map(([rel, code]) => [resolve(root, rel), code]));

const built = await build({
  stdin: {
    contents: `
      export { __mountComponent } from "react";
      export { host } from "@decky/api";
      export { createInitialEditHoldState, reduceEditHoldState, flushRegisteredBackendPolls } from "./src/useEditHoldSync.ts";
      export { ChargeLimit } from "./src/QamChargeLimit.tsx";
      export { SailingControl } from "./src/SailingControl.tsx";
      export { startSailingBridge } from "./src/sailing.ts";
      export { QamFanCurve } from "./src/QamFanCurve.tsx";
      export { HaMqttSettingsPanel } from "./src/HaMqttSettings.tsx";
    `,
    resolveDir: root,
    loader: "ts",
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  jsx: "automatic",
  alias: {
    "@decky/api": resolve(root, "tests/browser/decky-api.ts"),
    "@decky/ui": resolve(root, "tests/browser/decky-ui.tsx"),
  },
  plugins: [
    {
      name: "p4-live-overrides-and-harness",
      setup(b) {
        b.onResolve({ filter: /^react(\/jsx-runtime|\/jsx-dev-runtime)?$/ }, () => ({
          path: "pt-react-harness",
          namespace: "pt-react-harness",
        }));
        b.onResolve({ filter: /^react-dom\/client$/ }, () => ({
          path: "pt-react-dom-stub",
          namespace: "pt-react-harness",
        }));
        b.onLoad({ filter: /^pt-react-harness$/, namespace: "pt-react-harness" }, () => ({
          contents: REACT_HARNESS,
          loader: "js",
        }));
        b.onLoad({ filter: /^pt-react-dom-stub$/, namespace: "pt-react-harness" }, () => ({
          contents: "export const createRoot = () => ({ render() {}, unmount() {} });",
          loader: "js",
        }));
        b.onLoad({ filter: /\.(ts|tsx)$/ }, (args) => {
          const full = resolve(args.path);
          if (overrideMap.has(full)) {
            return {
              contents: overrideMap.get(full),
              loader: full.endsWith(".tsx") ? "tsx" : "ts",
              resolveDir: resolve(full, ".."),
            };
          }
          return null;
        });
      },
    },
  ],
});

const mod = await import("data:text/javascript;base64," + Buffer.from(built.outputFiles[0].text, "utf8").toString("base64"));

function findNodes(node, pred, acc = []) {
  if (!node || typeof node !== "object") return acc;
  if (Array.isArray(node)) { for (const c of node) findNodes(c, pred, acc); return acc; }
  if (pred(node)) acc.push(node);
  if (node.props?.children !== undefined) findNodes(node.props.children, pred, acc);
  return acc;
}
const findFirst = (node, pred) => findNodes(node, pred)[0] ?? null;
const turn = () => new Promise((r) => setImmediate(r));

const errors = [];
let fakeNow = 50_000;
Date.now = () => fakeNow;
globalThis.requestAnimationFrame = (cb) => { cb(); return 1; };
globalThis.window = {
  location: { search: "" },
  setInterval: () => 1,
  clearInterval: () => {},
  setTimeout: (cb) => { cb(); return 1; },
  clearTimeout: () => {},
  requestAnimationFrame: globalThis.requestAnimationFrame,
};
globalThis.document = { hidden: false, documentElement: { lang: "en" }, addEventListener() {}, removeEventListener() {} };
globalThis.__PT_TEST__ = { flushBackendPoll: async () => 0 };

// 1) Pure reducer commit_failed check directly on production reduceEditHoldState
{
  let st = mod.reduceEditHoldState(mod.createInitialEditHoldState(80), { type: "start_edit", current: 80 });
  st = mod.reduceEditHoldState(st, { type: "step_draft", value: 92 });
  st = mod.reduceEditHoldState(st, { type: "commit", value: 92, holdMs: 3000, now: fakeNow });
  st = mod.reduceEditHoldState(st, { type: "commit_failed", confirmedValue: 80 });
  if (st.phase !== "idle" || st.shown !== 80 || st.pendingValue !== null) {
    errors.push(`reduceEditHoldState commit_failed did not revert shown to 80 (got phase=${st.phase}, shown=${st.shown})`);
  }
}

// 2) ChargeLimit: >3.5s double-poll zero-bounce (each poll checked + scope count=1) + mid-drag disable + re-enable before pointerUp (poll & direct move) + writer failure/missing rollback + unconfirmed optimistic enable
{
  let hostEn = true, hostLim = 80, acceptEn = true, writerMode = "ok", enableWriterMode = "ok";
  const writes = [], confirmPulses = [];
  globalThis.SteamClient = {
    Input: {
      TriggerSimpleHapticEvent: (_idx, loc, hType, intensity, gain) => {
        if (loc === 2) confirmPulses.push([loc, hType, intensity, gain]);
      },
    },
  };
  globalThis.settingsStore = {
    GetClientSetting: (k) =>
      k === "steamos_charge_limit_enabled"
        ? [
            hostEn,
            enableWriterMode === "missing"
              ? null
              : (v) => {
                  if (enableWriterMode === "throws") throw new Error("toggle rejected");
                  if (enableWriterMode === "rejects") return Promise.reject(new Error("async toggle rejected"));
                  if (enableWriterMode === "async_ok") {
                    return Promise.resolve().then(() => {
                      if (acceptEn) hostEn = Boolean(v);
                    });
                  }
                  if (acceptEn) hostEn = Boolean(v);
                },
          ]
        : [
            hostLim,
            writerMode === "missing"
              ? null
              : (v) => {
                  if (writerMode === "throws") throw new Error("write rejected");
                  if (writerMode === "rejects") return Promise.reject(new Error("numeric rejected"));
                  if (writerMode === "async_ok") {
                    return Promise.resolve().then(() => {
                      writes.push(Number(v));
                      hostLim = Number(v);
                    });
                  }
                  writes.push(Number(v));
                  hostLim = Number(v);
                },
          ],
  };
  const m = mod.__mountComponent(mod.ChargeLimit, { active: true, supported: true, percent: 75 });
  findFirst(m.tree, (n) => n.props?.["data-slot"] === "limit_slider").props.onClick();
  for (let i = 0; i < 10; i++) {
    findFirst(m.tree, (n) => n.props?.["data-slot"] === "limit_slider").props.onKeyDown({ key: "ArrowLeft", preventDefault() {}, stopPropagation() {} });
  }
  fakeNow += 4500;
  const cPoll1 = await globalThis.__PT_TEST__.flushBackendPoll("qam-charge-limit");
  if (cPoll1 !== 1 || findFirst(m.tree, (n) => n.props?.role === "slider")?.props["aria-valuenow"] !== 70) {
    errors.push(`ChargeLimit failed >3,500ms poll #1 draft retention (count=${cPoll1}, val=${findFirst(m.tree, (n) => n.props?.role === "slider")?.props["aria-valuenow"]})`);
  }
  fakeNow += 4500;
  const cPoll2 = await globalThis.__PT_TEST__.flushBackendPoll("qam-charge-limit");
  if (cPoll2 !== 1 || findFirst(m.tree, (n) => n.props?.role === "slider")?.props["aria-valuenow"] !== 70) {
    errors.push(`ChargeLimit failed >3,500ms poll #2 draft retention (count=${cPoll2}, val=${findFirst(m.tree, (n) => n.props?.role === "slider")?.props["aria-valuenow"]})`);
  }
  m.unmount();

  for (const pollFirst of [true, false]) {
    hostEn = false; hostLim = 80; acceptEn = true; writerMode = "ok"; writes.length = 0;
    const m2 = mod.__mountComponent(mod.ChargeLimit, { active: true, supported: true, percent: 75 });
    findFirst(m2.tree, (n) => n.type === "input" && n.props?.type === "checkbox").props.onChange({ target: { checked: true } });
    const sl = () => findFirst(m2.tree, (n) => n.props?.role === "slider");
    sl().props.onPointerDown({ isPrimary: true, button: 0, pointerType: "mouse", pointerId: 1, clientX: 144, clientY: 10, currentTarget: { setPointerCapture() {} } });
    fakeNow += 100;
    hostEn = false;
    if (pollFirst) await globalThis.__PT_TEST__.flushBackendPoll("qam-charge-limit");
    sl()?.props.onPointerUp();
    if (writes.length > 0 || hostLim !== 80) {
      errors.push(`ChargeLimit illegally wrote ${JSON.stringify(writes)} while disabled (${pollFirst ? "re-enable-poll" : "re-enable-before-poll"})`);
    }
    m2.unmount();
  }

  // C2-02, C2-07 & C3-06: Independent 2x2x2=8 combinations: initEn x observeDisableVia ("poll" | "pointerMove") x pollAfterReenable
  for (const initEn of [true, false]) {
    for (const observeDisableVia of ["poll", "pointerMove"]) {
      for (const pollAfterReenable of [true, false]) {
        hostEn = initEn; hostLim = 80; acceptEn = true; writerMode = "ok"; enableWriterMode = "ok"; writes.length = 0;
        const md = mod.__mountComponent(mod.ChargeLimit, { active: true, supported: true, percent: 75 });
        if (!initEn) {
          findFirst(md.tree, (n) => n.type === "input" && n.props?.type === "checkbox").props.onChange({ target: { checked: true } });
        }
        const sl = () => findFirst(md.tree, (n) => n.props?.role === "slider");
        sl().props.onPointerDown({ isPrimary: true, button: 0, pointerType: "mouse", pointerId: 9, clientX: 144, clientY: 10, currentTarget: { setPointerCapture() {} } });
        fakeNow += 100;
        hostEn = false;
        if (observeDisableVia === "poll") {
          await globalThis.__PT_TEST__.flushBackendPoll("qam-charge-limit");
        } else {
          sl().props.onPointerMove({ isPrimary: true, button: 0, pointerType: "mouse", pointerId: 9, clientX: 124, clientY: 10, currentTarget: { setPointerCapture() {} } });
        }
        hostEn = true;
        if (pollAfterReenable) {
          await globalThis.__PT_TEST__.flushBackendPoll("qam-charge-limit");
        }
        sl()?.props.onPointerUp();
        if (writes.length > 0 || hostLim !== 80) {
          errors.push(`ChargeLimit zombie gesture committed ${JSON.stringify(writes)} after disable->reenable (initEn=${initEn}, observeVia=${observeDisableVia}, pollAfter=${pollAfterReenable})`);
        }
        md.unmount();
      }
    }
  }

  // C3-05 & C4-05: ChargeLimit enable/disable toggle writer throws / missing / async Promise rejects -> immediate rollback, zero unhandledRejection, zero confirm feedback
  const unhandled = [];
  const onUnhandled = (reason) => { unhandled.push(String(reason)); };
  process.on("unhandledRejection", onUnhandled);
  try {
    for (const startEn of [false, true]) {
      for (const eMode of ["throws", "missing", "rejects", "async_ok"]) {
        for (const trig of ["checkbox", "activate"]) {
          if (trig === "activate" && startEn) continue;
          if (eMode === "async_ok" && (startEn || trig !== "activate")) continue;
          hostEn = startEn; hostLim = 80; acceptEn = true; writerMode = "ok"; enableWriterMode = "ok"; writes.length = 0; confirmPulses.length = 0; unhandled.length = 0;
          const mt = mod.__mountComponent(mod.ChargeLimit, { active: true, supported: true, percent: 75 });
          enableWriterMode = eMode;
          const cb = () => findFirst(mt.tree, (n) => n.type === "input" && n.props?.type === "checkbox");
          const root = () => findFirst(mt.tree, (n) => n.props?.["data-slot"] === "limit_slider");
          try {
            if (trig === "checkbox") {
              cb().props.onChange({ target: { checked: !startEn } });
            } else {
              root().props.onClick();
            }
          } catch (err) {
            errors.push(`ChargeLimit toggleEnabled (${startEn}->${!startEn}, ${eMode}, ${trig}) leaked exception: ${err}`);
          }
          if (eMode === "async_ok" && confirmPulses.length > 0) {
            errors.push("ChargeLimit toggleEnabled async_ok pulsed confirm before Promise resolved");
          }
          await new Promise((r) => setImmediate(r));
          if (unhandled.length > 0) {
            errors.push(`ChargeLimit toggleEnabled (${eMode}, ${trig}) leaked unhandledRejection: ${JSON.stringify(unhandled)}`);
          }
          if (eMode === "async_ok") {
            if (cb()?.props.checked !== true || confirmPulses.length !== 1) {
              errors.push(`ChargeLimit toggleEnabled async_ok failed (checked=${cb()?.props.checked}, pulses=${confirmPulses.length})`);
            }
          } else {
            if (cb()?.props.checked !== startEn) {
              errors.push(`ChargeLimit toggleEnabled (${startEn}->${!startEn}, ${eMode}, ${trig}) failed rollback (checked=${cb()?.props.checked})`);
            }
            if (confirmPulses.length > 0) {
              errors.push(`ChargeLimit toggleEnabled (${startEn}->${!startEn}, ${eMode}, ${trig}) emitted confirm feedback on failure`);
            }
            fakeNow += 1000;
            enableWriterMode = "ok";
            await globalThis.__PT_TEST__.flushBackendPoll("qam-charge-limit");
            if (cb()?.props.checked !== startEn) {
              errors.push(`ChargeLimit toggleEnabled (${startEn}->${!startEn}, ${eMode}, ${trig}) drifted after 1s poll (checked=${cb()?.props.checked})`);
            }
          }
          mt.unmount();
        }
      }
    }
    enableWriterMode = "ok";

    // C2-05 & C4-05: ChargeLimit numeric writer throws / missing / async Promise rejects -> immediate rollback to 80, zero unhandledRejection, zero confirm feedback
    for (const wMode of ["throws", "missing", "rejects", "async_ok"]) {
      hostEn = true; hostLim = 80; acceptEn = true; writerMode = wMode; writes.length = 0; confirmPulses.length = 0; unhandled.length = 0;
      const mw = mod.__mountComponent(mod.ChargeLimit, { active: true, supported: true, percent: 75 });
      const sl = () => findFirst(mw.tree, (n) => n.props?.role === "slider");
      sl().props.onPointerDown({ isPrimary: true, button: 0, pointerType: "mouse", pointerId: 12, clientX: 144, clientY: 10, currentTarget: { setPointerCapture() {} } });
      try {
        sl().props.onPointerUp();
      } catch (err) {
        errors.push(`ChargeLimit writer (${wMode}) threw uncaught error: ${err}`);
      }
      if (wMode === "async_ok" && confirmPulses.length > 0) {
        errors.push("ChargeLimit numeric writer async_ok pulsed confirm before Promise resolved");
      }
      await new Promise((r) => setImmediate(r));
      if (unhandled.length > 0) {
        errors.push(`ChargeLimit numeric writer (${wMode}) leaked unhandledRejection: ${JSON.stringify(unhandled)}`);
      }
      if (wMode === "async_ok") {
        if (sl()?.props["aria-valuenow"] !== 72 || confirmPulses.length !== 1) {
          errors.push(`ChargeLimit numeric writer async_ok failed (val=${sl()?.props["aria-valuenow"]}, pulses=${confirmPulses.length})`);
        }
      } else {
        if (sl()?.props["aria-valuenow"] !== 80) {
          errors.push(`ChargeLimit writer (${wMode}) failed rollback to 80 (got ${sl()?.props["aria-valuenow"]})`);
        }
        if (confirmPulses.length > 0) {
          errors.push(`ChargeLimit writer (${wMode}) emitted confirm feedback on failure`);
        }
        fakeNow += 1000;
        await globalThis.__PT_TEST__.flushBackendPoll("qam-charge-limit");
        if (sl()?.props["aria-valuenow"] !== 80) {
          errors.push(`ChargeLimit writer (${wMode}) stayed on stale value after poll (got ${sl()?.props["aria-valuenow"]})`);
        }
      }
      mw.unmount();
    }
    writerMode = "ok";
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }

  // Unconfirmed optimistic enable
  hostEn = false; hostLim = 80; acceptEn = false; writes.length = 0;
  const m3 = mod.__mountComponent(mod.ChargeLimit, { active: true, supported: true, percent: 75 });
  findFirst(m3.tree, (n) => n.type === "input" && n.props?.type === "checkbox").props.onChange({ target: { checked: true } });
  const sl3 = () => findFirst(m3.tree, (n) => n.props?.role === "slider");
  sl3().props.onPointerDown({ isPrimary: true, button: 0, pointerType: "mouse", pointerId: 2, clientX: 144, clientY: 10, currentTarget: { setPointerCapture() {} } });
  sl3()?.props.onPointerUp();
  if (writes.length > 0) {
    errors.push(`ChargeLimit illegally wrote ${JSON.stringify(writes)} during unconfirmed optimistic enable`);
  }
  m3.unmount();
}

// 3) SailingControl: >3.5s double-poll zero-bounce (each poll checked + scope count=1) + RPC failure immediate rollback
{
  globalThis.settingsStore = { GetClientSetting: (k) => [k.endsWith("_enabled") ? true : 80] };
  let failSet = false;
  const sailSt = { supported: true, enabled: false, delta_percent: 10, upper_percent: 80, lower_percent: 70, native_enabled: true, native_limit_percent: 80, state: "idle", updated_at: 1 };
  globalThis.fetch = async (_p, opt) => {
    const b = opt?.body ? JSON.parse(opt.body) : {};
    if (b.method === "set_sailing_mode" && failSet) return { ok: false, status: 500, json: async () => ({ error: "ec_fail" }) };
    return { ok: true, status: 200, json: async () => ({ ...sailSt }) };
  };
  const stop = mod.startSailingBridge();
  await turn();
  const m = mod.__mountComponent(mod.SailingControl, {});
  await turn();
  const card = () => findFirst(m.tree, (n) => String(n.props?.className || "").includes("pt-qam-charge-bar"));
  const sl = () => findFirst(m.tree, (n) => n.props?.role === "slider");
  card().props.onClick();
  for (let i = 0; i < 8; i++) card().props.onKeyDown({ key: "ArrowRight", preventDefault() {}, stopPropagation() {} });
  fakeNow += 4800;
  const sPoll1 = await globalThis.__PT_TEST__.flushBackendPoll("sailing");
  await turn();
  if (sPoll1 !== 1 || sl()?.props["aria-valuenow"] !== 18) {
    errors.push(`SailingControl failed >3,500ms poll #1 retention (count=${sPoll1}, val=${sl()?.props["aria-valuenow"]})`);
  }
  fakeNow += 4800;
  const sPoll2 = await globalThis.__PT_TEST__.flushBackendPoll("sailing");
  await turn();
  if (sPoll2 !== 1 || sl()?.props["aria-valuenow"] !== 18) {
    errors.push(`SailingControl failed >3,500ms poll #2 retention (count=${sPoll2}, val=${sl()?.props["aria-valuenow"]})`);
  }
  failSet = true;
  card().props.onClick();
  await turn(); await turn();
  if (sl()?.props["aria-valuenow"] !== 10 || String(card().props.className).includes("is-editing")) {
    errors.push(`SailingControl failed immediate rollback to 10 on RPC failure (got ${sl()?.props["aria-valuenow"]})`);
  }
  m.unmount();
  stop();
}

// 4) QamFanCurve: >3.5s double-poll zero-bounce (each poll checked + scope count=1)
{
  const m = mod.__mountComponent(mod.QamFanCurve, { chip: 60, ssd: 45, watts: 11, rpm: 2400, open: true, boardModel: "Galileo" });
  for (let i = 0; i < 21; i++) {
    findFirst(m.tree, (n) => String(n.props?.className || "").includes("pt-qam-fan-focus")).props.onKeyDown({ key: "ArrowRight", preventDefault() {}, stopPropagation() {} });
  }
  fakeNow += 5000;
  m.rerender({ chip: 62, ssd: 46, watts: 12, rpm: 2500, open: true, boardModel: "Galileo" });
  const fPoll1 = await globalThis.__PT_TEST__.flushBackendPoll("fan-curve");
  if (fPoll1 !== 1 || findFirst(m.tree, (n) => n.type === "svg")?.props["data-active-chip"] !== 81) {
    errors.push(`QamFanCurve failed >3,500ms poll #1 draft retention (count=${fPoll1}, chip=${findFirst(m.tree, (n) => n.type === "svg")?.props["data-active-chip"]})`);
  }
  fakeNow += 5000;
  m.rerender({ chip: 63, ssd: 47, watts: 13, rpm: 2600, open: true, boardModel: "Galileo" });
  const fPoll2 = await globalThis.__PT_TEST__.flushBackendPoll("fan-curve");
  if (fPoll2 !== 1 || findFirst(m.tree, (n) => n.type === "svg")?.props["data-active-chip"] !== 81) {
    errors.push(`QamFanCurve failed >3,500ms poll #2 draft retention (count=${fPoll2}, chip=${findFirst(m.tree, (n) => n.type === "svg")?.props["data-active-chip"]})`);
  }
  m.unmount();
}

// 5) HaMqttSettingsPanel: >3.5s double-poll zero-bounce (each poll checked + scope count=1) + ordinary/toggle save failure rollback + same-field & cross-field in-flight save draft isolation
{
  let cfg = { enabled: false, host: "old.local", port: 1883, username: "", has_password: false, interval_seconds: 30, discovery_prefix: "homeassistant", base_topic: "power_timeline", device_name: "Steam Deck", share_game_activity: false, device_id: "d1" };
  const mkSt = () => ({ state: cfg.enabled ? "connected" : "disabled", broker: `${cfg.host}:${cfg.port}`, entity_count: 18, base_topic_effective: cfg.base_topic, last_publish_ts: null, last_error: null, config: { ...cfg } });
  let saveImpl = async () => { throw new Error("save_failed"); };
  mod.host.rpcOverrides = {
    get_ha_mqtt_status: async () => mkSt(),
    set_ha_mqtt_config: async (p) => saveImpl(p),
  };
  const m = mod.__mountComponent(mod.HaMqttSettingsPanel, { visible: true });
  await turn(); await turn();
  findFirst(m.tree, (n) => n.props?.["data-ha-expand"] === "1").props.onClick();
  const hostIn = () => findNodes(m.tree, (n) => n.type === "input" && n.props?.type === "text")[0];
  const portIn = () => findNodes(m.tree, (n) => n.type === "input" && n.props?.type === "text")[1];
  const enBtn = () => findFirst(m.tree, (n) => n.props?.["data-ha-enable"] === "1");
  const svBtn = () => findFirst(m.tree, (n) => n.props?.["data-ha-save"] === "1");

  // >3.5s double-poll retention
  hostIn().props.onChange({ target: { value: "draft.local" } });
  fakeNow += 5500;
  const hPoll1 = await globalThis.__PT_TEST__.flushBackendPoll("ha-mqtt");
  await turn();
  if (hPoll1 !== 1 || hostIn().props.value !== "draft.local") {
    errors.push(`HaMqttSettings failed >3,500ms poll #1 draft retention (count=${hPoll1}, got ${hostIn().props.value})`);
  }
  fakeNow += 5500;
  const hPoll2 = await globalThis.__PT_TEST__.flushBackendPoll("ha-mqtt");
  await turn();
  if (hPoll2 !== 1 || hostIn().props.value !== "draft.local") {
    errors.push(`HaMqttSettings failed >3,500ms poll #2 draft retention (count=${hPoll2}, got ${hostIn().props.value})`);
  }

  // Ordinary save failure rollback
  svBtn().props.onClick();
  await turn(); await turn();
  if (hostIn().props.value !== "old.local" || enBtn().props["aria-pressed"] !== false) {
    errors.push(`HaMqttSettings ordinary save failure did not roll back to old.local/false (got host=${hostIn().props.value}, enabled=${enBtn().props["aria-pressed"]})`);
  }

  // Editing toggle failure rollback
  hostIn().props.onChange({ target: { value: "edit2.local" } });
  enBtn().props.onClick();
  await turn(); await turn();
  if (enBtn().props["aria-pressed"] !== false || hostIn().props.value !== "old.local") {
    errors.push(`HaMqttSettings toggle failure while editing left divergent UI state (host=${hostIn().props.value}, enabled=${enBtn().props["aria-pressed"]})`);
  }

  // C2-06: Cross-field mid-save failure (submit host="first.local", then edit port="2883", then save fails -> host rolls back to "old.local", port stays "2883", enabled stays false)
  let rejectCrossSave;
  saveImpl = () => new Promise((_res, rej) => { rejectCrossSave = () => rej(new Error("cross_fail")); });
  hostIn().props.onChange({ target: { value: "first.local" } });
  svBtn().props.onClick();
  await turn();
  portIn().props.onChange({ target: { value: "2883" } });
  rejectCrossSave();
  await turn(); await turn();
  if (hostIn().props.value !== "old.local" || portIn().props.value !== "2883" || enBtn().props["aria-pressed"] !== false) {
    errors.push(`HaMqttSettings cross-field save failure failed per-field rollback (host=${hostIn().props.value}, port=${portIn().props.value}, enabled=${enBtn().props["aria-pressed"]})`);
  }
  portIn().props.onChange({ target: { value: "1883" } });

  // Newer draft typed during in-flight save must not be clobbered by older ACK
  let finishSave;
  saveImpl = (p) => new Promise((res) => {
    finishSave = () => { cfg = { ...cfg, host: p.host ?? cfg.host }; res(mkSt()); };
  });
  hostIn().props.onChange({ target: { value: "first.local" } });
  svBtn().props.onClick();
  await turn();
  hostIn().props.onChange({ target: { value: "second.local" } });
  finishSave();
  await turn(); await turn();
  if (hostIn().props.value !== "second.local") {
    errors.push(`HaMqttSettings older save ACK clobbered newer draft second.local with ${hostIn().props.value}`);
  }
  m.unmount();
}

console.log(JSON.stringify({ errors }));
"""


def run_live_p4_component_verifier(overrides: dict[str, str] | None = None) -> list[str]:
    node = shutil.which("node")
    if not node:
        for cand in (
            Path.home() / ".local/share/mise/shims/node",
            Path.home() / ".local/bin/node",
        ):
            if cand.exists():
                node = str(cand)
                break
    if not node:
        return ["Node.js binary not found for P4 live component verification"]

    with tempfile.TemporaryDirectory(prefix="pt_p4_live_") as td:
        ov_path = Path(td) / "overrides.json"
        ov_path.write_text(json.dumps(overrides or {}), encoding="utf-8")
        proc = subprocess.run(
            [node, "--input-type=module", "-", str(ov_path)],
            input=LIVE_P4_NODE_PROBE,
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=False,
        )
    if proc.returncode != 0:
        return [f"Live P4 component probe crashed: {(proc.stderr or proc.stdout).strip()[:320]}"]
    data = json.loads(proc.stdout.strip().splitlines()[-1])
    return list(data.get("errors") or [])


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--prove-ability-to-fail", action="store_true", help="Also run model + real-source mutations to prove P1..P4 catch regressions.")
    args = ap.parse_args()

    has_refcount, serialized, anchor_errors = check_code_anchors(EFFECT_RUNTIME)
    print(f"Target: {EFFECT_RUNTIME.relative_to(REPO_ROOT)} + {EDIT_HOLD_SYNC.relative_to(REPO_ROOT)} (4 live controls)")
    print(f"Code anchors: refcount={has_refcount}, serialized_rpc={serialized}, anchor_errors={len(anchor_errors)}")
    for err in anchor_errors:
        print(f"  ERROR: {err}")

    states, violations = explore(use_refcount=has_refcount, serialized_rpc=serialized)
    eh_states, p4_violation = explore_edit_hold()
    live_p4_errors = run_live_p4_component_verifier()
    if p4_violation is not None:
        violations["P4"] = p4_violation
    elif live_p4_errors:
        violations["P4"] = live_p4_errors

    print(
        f"Explored {states} hid_watch states + {eh_states} edit-hold states + 4 mounted production TSX components "
        f"(bounds: owners={OWNERS}, max_inflight={MAX_INFLIGHT}, hold_vals={HOLD_VALS})."
    )

    for prop, desc in [
        ("P3", "Multi-mount lease accounting (qamActive == activeSessionOwners.size > 0)"),
        ("P1", "Quiescent liveness/safety: mounted QAM => backend hid_watch enabled with current padHaptics"),
        ("P2", "Quiescent safety: closed QAM => backend hid_watch disabled (no leaked HID thread)"),
        ("P4", "4-control live edit-hold safety (>3.5s multi-poll zero bounce, commit_failed rollback, 3s optimistic-enable vs write-permission & MQTT in-flight draft isolation)"),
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

        print("\n=== Ability-to-fail proof 3 (BFS model: unprotected poll_tick overwriting active user edit draft) ===")
        b3_states, b3_p4 = explore_edit_hold(guard_editing=False)
        print(f"Explored {b3_states} edit-hold states; caught_P4={b3_p4 is not None}")
        if b3_p4 is None:
            return 2

        print("\n=== Ability-to-fail proof 4 (BFS model: missing external-disable escape leaving stuck edit mode) ===")
        b4_states, b4_p4 = explore_edit_hold(honor_external_disable=False)
        print(f"Explored {b4_states} edit-hold states; caught_P4={b4_p4 is not None}")
        if b4_p4 is None:
            return 2

        print("\n=== Ability-to-fail proof 5 (BFS model: missing commit_failed rollback on unchanged server value) ===")
        b5_states, b5_p4 = explore_edit_hold(rollback_on_commit_fail=False)
        print(f"Explored {b5_states} edit-hold states; caught_P4={b5_p4 is not None}")
        if b5_p4 is None:
            return 2

        print("\n=== Ability-to-fail proof 6 (BFS model: optimistic enable 3s window granting illegal disabled write permission) ===")
        b6_states, b6_p4 = explore_edit_hold(trust_optimistic_for_write=True)
        print(f"Explored {b6_states} edit-hold states; caught_P4={b6_p4 is not None}")
        if b6_p4 is None:
            return 2

        print("\n=== Ability-to-fail proof 6b (BFS single-fault model: missing clear_drag_on_poll_disable while keeping pointer_up permission guard) ===")
        b6b_states, b6b_p4 = explore_edit_hold(clear_drag_on_poll_disable=False)
        print(f"Explored {b6b_states} edit-hold states; caught_P4={b6b_p4 is not None}")
        if b6b_p4 is None or not any("poll_tick() VIOLATED P4d" in line for line in b6b_p4):
            print(f"Unexpected Proof 6b witness: {b6b_p4}")
            return 2

        print("\n=== Ability-to-fail proof 6c (BFS single-fault model: missing clear_drag_on_move_disable while keeping pointer_up permission guard) ===")
        b6c_states, b6c_p4 = explore_edit_hold(clear_drag_on_move_disable=False)
        print(f"Explored {b6c_states} edit-hold states; caught_P4={b6c_p4 is not None}")
        if b6c_p4 is None or not any("VIOLATED P4d (live pointerMove/step_draft" in line for line in b6c_p4):
            print(f"Unexpected Proof 6c witness: {b6c_p4}")
            return 2

        # Real-source mutations on actual production TS/TSX files:
        eh_src = EDIT_HOLD_SYNC.read_text(encoding="utf-8")
        ha_src = HA_MQTT_SETTINGS.read_text(encoding="utf-8")
        qc_src = QAM_CHARGE_LIMIT.read_text(encoding="utf-8")

        real_mutations = [
            (
                "Proof 7 (real src/useEditHoldSync.ts mutation: commit_failed retains stale draft instead of rolling back)",
                {"src/useEditHoldSync.ts": eh_src.replace("shown: rollback,", "shown: state.shown,", 1)},
            ),
            (
                "Proof 8 (real src/HaMqttSettings.tsx mutation: remove start_edit dispatch in editDraft)",
                {"src/HaMqttSettings.tsx": ha_src.replace('dispatch({ type: "start_edit", current: baseline });', "", 1)},
            ),
            (
                "Proof 9 (real src/QamChargeLimit.tsx mutation: bypass live hasLiveWritePermission check on pointerUp/commit)",
                {
                    "src/QamChargeLimit.tsx": qc_src.replace(
                        "if (!hasLiveWritePermission()) {",
                        "if (false) {",
                    )
                },
            ),
            (
                "Proof 10 (real src/QamChargeLimit.tsx mutation: 3s pendingEnabled optimistic true masks external disable & grants write)",
                {
                    "src/QamChargeLimit.tsx": qc_src
                    .replace("if (liveAfterWrite === next) {\n      pendingEnabled.current = null;\n    }", "", 1)
                    .replace(
                        "function hasLiveWritePermission(): boolean {",
                        "function hasLiveWritePermission(): boolean {\n    if (pendingEnabled.current && Date.now() < pendingEnabled.current.until) return pendingEnabled.current.value;",
                        1,
                    )
                },
            ),
            (
                "Proof 11 (real src/HaMqttSettings.tsx mutation: older save response overwrites newer draft typed mid-save)",
                {
                    "src/HaMqttSettings.tsx": ha_src.replace(
                        "if (editSeqRef.current === submitSeq) {",
                        "if (true) {",
                        1,
                    )
                },
            ),
            (
                "Proof 12 (real src/QamChargeLimit.tsx mutation: remove poll-time gesture cleanup on external disable -> zombie drag commits after re-enable)",
                {
                    "src/QamChargeLimit.tsx": qc_src.replace(
                        "if (displayOn === false && gesture.current) {",
                        "if (false && gesture.current) {",
                        1,
                    )
                },
            ),
            (
                "Proof 13 (real src/QamChargeLimit.tsx mutation: ignore live host false in observeHostConfirmation during direct pointerMove)",
                {
                    "src/QamChargeLimit.tsx": qc_src.replace(
                        "if (liveEnabled === false && pendingEnabled.current?.value !== true) {",
                        "if (false) {",
                        1,
                    )
                },
            ),
            (
                "Proof 14 (real src/QamChargeLimit.tsx mutation: swallow writer throw without commit_failed rollback)",
                {
                    "src/QamChargeLimit.tsx": qc_src.replace(
                        'dispatch({ type: "commit_failed", confirmedValue: rollbackVal });',
                        "",
                        1,
                    )
                },
            ),
            (
                "Proof 15 (real src/HaMqttSettings.tsx mutation: keep unedited submitted field instead of rolling back on cross-field save failure)",
                {
                    "src/HaMqttSettings.tsx": ha_src.replace(
                        "host: currentFieldSeqs.host > submitFieldSeqs.host ? newerDraft.host : confirmed.host,",
                        "host: newerDraft.host,",
                        1,
                    )
                },
            ),
            (
                "Proof 16 (real src/QamChargeLimit.tsx C3-06 mutation: delete ONLY gesture.current cleanup inside abortDisabledCommit while keeping all permission guards)",
                {
                    "src/QamChargeLimit.tsx": qc_src.replace(
                        "  function abortDisabledCommit(now = Date.now()): void {\n    if (gesture.current) {\n      gesture.current.dragging = false;\n      gesture.current = null;\n    }",
                        "  function abortDisabledCommit(now = Date.now()): void {",
                        1,
                    )
                },
            ),
            (
                "Proof 17 (real src/QamChargeLimit.tsx C3-05 mutation: swallow toggleEnabled writer throw without rolling back optimistic switch state)",
                {
                    "src/QamChargeLimit.tsx": qc_src.replace(
                        "    } catch {\n      rollbackToggle();\n      return;\n    }",
                        "    } catch {\n      return;\n    }",
                        1,
                    )
                },
            ),
            (
                "Proof 18 (real src/QamChargeLimit.tsx C4-05 mutation: pulse confirm before toggleEnabled Promise settles -> false confirm haptic on async rejection)",
                {
                    "src/QamChargeLimit.tsx": qc_src.replace(
                        "      const maybePromise: unknown = liveWriter(next);\n      if (isPromiseLike(maybePromise)) {",
                        "      const maybePromise: unknown = liveWriter(next);\n      if (isPromiseLike(maybePromise)) {\n        if (confirmOnSuccess) playLimitConfirm();",
                        1,
                    )
                },
            ),
            (
                "Proof 19 (real src/QamChargeLimit.tsx C4-05 mutation: ignore Promise return from numeric writer -> stuck 72 draft & unhandledRejection on async reject)",
                {
                    "src/QamChargeLimit.tsx": qc_src.replace(
                        "      const maybePromise: unknown = writer(value);\n      if (isPromiseLike(maybePromise)) {",
                        "      const maybePromise: unknown = writer(value);\n      if (false && isPromiseLike(maybePromise)) {",
                        1,
                    )
                },
            ),
        ]

        base_map = {
            "src/useEditHoldSync.ts": eh_src,
            "src/HaMqttSettings.tsx": ha_src,
            "src/QamChargeLimit.tsx": qc_src,
        }
        for title, ov in real_mutations:
            for k, v in ov.items():
                assert v != base_map[k], f"Real-source mutation {title} failed to modify {k}"
            print(f"\n=== Ability-to-fail {title} ===")
            errs = run_live_p4_component_verifier(ov)
            if not errs:
                print(f"ERROR: {title} unexpectedly PASSED P4!")
                return 2
            print(f"  [CAUGHT] P4 failed as required: {errs[0]}")

    if anchor_errors or violations:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
