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

    has_unserialized_haptics = bool(
        re.search(r"syncPadHapticsIfActive[\s\S]{0,220}runtime\.runFork\(", text)
    )
    has_unawaited_interrupt = "void runtime.runPromise(Fiber.interrupt(fiber));" in text

    serialized = not (has_unserialized_haptics or has_unawaited_interrupt)
    return has_refcount, serialized, errors


@dataclass(frozen=True)
class State:
    owners: frozenset[str]
    qam_active: bool
    pad_haptics: bool
    # Active session fiber ID (None if stopped), monotonic next_fid (capped mod 4 for boundedness)
    active_fiber: int | None
    # Pending finalizers from interrupted fibers that haven't enqueued setHidWatch(false) yet
    pending_finalizers: int
    # Unordered multiset (sorted tuple) of in-flight RPCs: (enabled: bool, haptics: bool | None)
    inflight: tuple[tuple[bool, bool | None], ...]
    # Backend hid_watch state
    backend_enabled: bool
    backend_haptics: bool


def add_rpc(inflight: tuple[tuple[bool, bool | None], ...], msg: tuple[bool, bool | None]):
    if len(inflight) >= MAX_INFLIGHT:
        return None
    return tuple(sorted(inflight + (msg,), key=lambda m: (m[0], -1 if m[1] is None else int(m[1]))))


def explore(use_refcount: bool = True, serialized_rpc: bool = False):
    init = State(
        owners=frozenset(),
        qam_active=False,
        pad_haptics=True,
        active_fiber=None,
        pending_finalizers=0,
        inflight=(),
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
                    f"backend=(enabled={cur.backend_enabled}, haptics={cur.backend_haptics})"
                )
            cur = prev
        steps.reverse()
        return steps

    def check_invariants(s: State):
        # P3: Multi-mount lease accounting (always)
        expected_active = len(s.owners) > 0
        if "P3" not in violations and s.qam_active != expected_active:
            violations["P3"] = trace_of(s)

        # Quiescent invariants (no pending finalizers, no in-flight RPCs)
        if s.pending_finalizers == 0 and len(s.inflight) == 0:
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

        # 1. Mount / unmount transitions: setSessionActive(owner, True/False)
        for owner in OWNERS:
            if owner not in s.owners:
                new_owners = s.owners | {owner}
                if use_refcount:
                    want_active = len(new_owners) > 0
                else:
                    want_active = True
                if want_active != s.qam_active:
                    if serialized_rpc:
                        next_states.append((
                            f"setSessionActive({owner}, true)",
                            State(new_owners, True, s.pad_haptics, 1, 0, (), True, s.pad_haptics),
                        ))
                    else:
                        inf = add_rpc(s.inflight, (True, s.pad_haptics))
                        if inf is not None:
                            next_states.append((
                                f"setSessionActive({owner}, true) [reconcile -> fork qamSessionEffect -> setHidWatch(true, {str(s.pad_haptics).lower()})]",
                                State(new_owners, True, s.pad_haptics, 1, s.pending_finalizers, inf, s.backend_enabled, s.backend_haptics),
                            ))
                else:
                    next_states.append((
                        f"setSessionActive({owner}, true) [already active]",
                        State(new_owners, s.qam_active, s.pad_haptics, s.active_fiber, s.pending_finalizers, s.inflight, s.backend_enabled, s.backend_haptics),
                    ))
            else:
                new_owners = s.owners - {owner}
                if use_refcount:
                    want_active = len(new_owners) > 0
                else:
                    # Broken variant: boolean setQamActive(false) ignores remaining mounted owner
                    want_active = False
                if want_active != s.qam_active:
                    if serialized_rpc:
                        next_states.append((
                            f"setSessionActive({owner}, false)",
                            State(new_owners, False, s.pad_haptics, None, 0, (), False, s.backend_haptics),
                        ))
                    else:
                        if s.pending_finalizers < 2:
                            next_states.append((
                                f"setSessionActive({owner}, false) [reconcile -> unawaited Fiber.interrupt(fiber)]",
                                State(new_owners, False, s.pad_haptics, None, s.pending_finalizers + 1, s.inflight, s.backend_enabled, s.backend_haptics),
                            ))
                else:
                    next_states.append((
                        f"setSessionActive({owner}, false) [still held by {sorted(new_owners)}]",
                        State(new_owners, s.qam_active, s.pad_haptics, s.active_fiber, s.pending_finalizers, s.inflight, s.backend_enabled, s.backend_haptics),
                    ))

        # 2. setPadHaptics(!pad_haptics)
        new_hap = not s.pad_haptics
        if s.qam_active:
            if serialized_rpc:
                next_states.append((
                    f"setPadHaptics({str(new_hap).lower()})",
                    State(s.owners, s.qam_active, new_hap, s.active_fiber, 0, (), True, new_hap),
                ))
            else:
                inf = add_rpc(s.inflight, (True, new_hap))
                if inf is not None:
                    next_states.append((
                        f"setPadHaptics({str(new_hap).lower()}) [syncPadHapticsIfActive -> runFork setHidWatch(true, {str(new_hap).lower()})]",
                        State(s.owners, s.qam_active, new_hap, s.active_fiber, s.pending_finalizers, inf, s.backend_enabled, s.backend_haptics),
                    ))
        else:
            next_states.append((
                f"setPadHaptics({str(new_hap).lower()}) [qamActive=false, no RPC]",
                State(s.owners, s.qam_active, new_hap, s.active_fiber, s.pending_finalizers, s.inflight, s.backend_enabled, s.backend_haptics),
            ))

        # 3. Interrupted fiber finalizer emits setHidWatch(false)
        if s.pending_finalizers > 0:
            inf = add_rpc(s.inflight, (False, None))
            if inf is not None:
                next_states.append((
                    "Fiber.interrupt finalizer emits setHidWatch(false)",
                    State(s.owners, s.qam_active, s.pad_haptics, s.active_fiber, s.pending_finalizers - 1, inf, s.backend_enabled, s.backend_haptics),
                ))

        # 4. Async delivery of ANY in-flight setHidWatch RPC to backend
        seen_msgs = set()
        for idx, msg in enumerate(s.inflight):
            if msg in seen_msgs:
                continue
            seen_msgs.add(msg)
            rem = s.inflight[:idx] + s.inflight[idx + 1:]
            en, hap = msg
            new_be_hap = s.backend_haptics if hap is None else hap
            next_states.append((
                f"Backend receives setHidWatch({str(en).lower()}{'' if hap is None else ', ' + str(hap).lower()})",
                State(s.owners, s.qam_active, s.pad_haptics, s.active_fiber, s.pending_finalizers, rem, en, new_be_hap),
            ))

        for action, ns in next_states:
            if ns not in visited:
                visited.add(ns)
                parent[ns] = (s, action)
                q.append(ns)

    return len(visited), violations


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--prove-ability-to-fail", action="store_true", help="Also run broken non-refcounted variant to prove P3 catches it.")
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
        print("\n=== Ability-to-fail proof (broken single-boolean variant without ref-counting) ===")
        b_states, b_viol = explore(use_refcount=False, serialized_rpc=False)
        print(f"Explored {b_states} states; P3 failed={('P3' in b_viol)}")
        if "P3" in b_viol:
            for i, step in enumerate(b_viol["P3"], 1):
                print(f"  {i}. {step}")
        else:
            print("ERROR: broken variant did not fail P3!")
            return 2

    if anchor_errors or violations:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
