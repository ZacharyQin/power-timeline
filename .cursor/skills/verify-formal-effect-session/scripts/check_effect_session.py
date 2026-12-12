#!/usr/bin/env python3
"""
Exhaustive bounded BFS model checker for src/effectRuntime.ts QAM hid_watch
session-lease and trackpad-haptics RPC concurrency.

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

OWNERS = ("O1", "O2")
MAX_INFLIGHT = 3


def check_code_anchors(path: Path) -> tuple[bool, bool, list[str]]:
    """Verify that src/effectRuntime.ts still matches the modeled protocol anchors."""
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


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--prove-ability-to-fail", action="store_true", help="Also run broken variants to prove P1/P2/P3 catch regressions.")
    args = ap.parse_args()

    has_refcount, serialized, anchor_errors = check_code_anchors(EFFECT_RUNTIME)
    print(f"Target: {EFFECT_RUNTIME.relative_to(REPO_ROOT)}")
    print(f"Code anchors: refcount={has_refcount}, serialized_rpc={serialized}")
    for err in anchor_errors:
        print(f"  ERROR: {err}")

    states, violations = explore(use_refcount=has_refcount, serialized_rpc=serialized)
    print(f"Explored {states} reachable states (bounds: owners={OWNERS}, max_inflight={MAX_INFLIGHT}).")

    for prop, desc in [
        ("P3", "Multi-mount lease accounting (qamActive == activeSessionOwners.size > 0)"),
        ("P1", "Quiescent liveness/safety: mounted QAM => backend hid_watch enabled with current padHaptics"),
        ("P2", "Quiescent safety: closed QAM => backend hid_watch disabled (no leaked HID thread)"),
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

    if anchor_errors or violations:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
