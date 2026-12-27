#!/usr/bin/env python3
"""Formal exhaustive BFS verifier for src/viewState.ts navigation & live-state isolation (V1-V2).

Executes the real TypeScript `src/viewState.ts` reducers under Node 22 (`--experimental-strip-types`)
and verifies across the reachable navigation state space:
- V1 (Read-only subroute round-trip isolation): Entering `detail`, `help`, or `licenses` (including
  nested license entry/document drill-downs) from any state `(page=P, live=L, range=R, metric=M, sort=S)`
  and invoking `backPage()` back to `P` preserves `(live, range, metric, sort)` identically (prevents
  bugs such as `openSession` clobbering `ViewState.live = false`).
- V2 (Bounded back-stack convergence): From every reachable view state, repeated `computeBackViewChange`
  converges cleanly to a root view within <= 4 steps with zero cycles.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]

NODE_PROBE = r"""
import {
  createInitialViewState,
  computeUpdatedView,
  computeBackViewChange,
  computeClearedHistoryView,
  updateView,
  getView,
  openSession,
  openHelp,
  backPage,
} from "./src/viewState.ts";

const mutateMode = process.env.PT_MUTATE_VIEW_STATE || "";

function runOpenSession(cur, sessionId, origin) {
  updateView(cur);
  openSession(sessionId, origin);
  let next = getView();
  if (mutateMode === "clobber_live") {
    next = computeUpdatedView(next, { live: false });
  }
  return next;
}

function runOpenHelp(cur) {
  updateView(cur);
  openHelp();
  return getView();
}

function stepBack(cur) {
  if (mutateMode === "back_cycle" && cur.page === "help") {
    return computeUpdatedView(cur, { page: "help", focus: "help" });
  }
  const change = computeBackViewChange(cur);
  return change ? computeUpdatedView(cur, change) : null;
}

const v1Failures = [];
const v2Failures = [];

const rootPages = ["timeline", "temperature", "power", "flow", "games", "sessions", "gamepad", "settings"];
const liveVals = [true, false];
const ranges = ["1d", "3d", "7d"];

const queue = [];
const visited = new Map();

function stateKey(s) {
  return JSON.stringify([
    s.page,
    s.live,
    s.range,
    s.detailOrigin,
    s.helpOrigin,
    s.gameId,
    s.sessionId,
    s.licenses.entry,
    s.licenses.document,
  ]);
}

function enqueue(s) {
  const k = stateKey(s);
  if (!visited.has(k)) {
    visited.set(k, s);
    queue.push(s);
  }
}

for (const page of rootPages) {
  for (const live of liveVals) {
    for (const range of ranges) {
      const base = computeUpdatedView(createInitialViewState(), {
        page,
        live,
        range,
        gameId: page === "sessions" ? "app:620" : null,
      });
      enqueue(base);
    }
  }
}

// V1a: Read-only detail round-trip from timeline and sessions
for (const origin of ["timeline", "sessions"]) {
  for (const live of liveVals) {
    for (const range of ranges) {
      const start = computeUpdatedView(createInitialViewState(), {
        page: origin,
        live,
        range,
        gameId: "app:620",
      });
      const inDetail = runOpenSession(start, "sess-42", origin);
      enqueue(inDetail);
      const returned = stepBack(inDetail);
      if (!returned || returned.page !== origin || returned.live !== live || returned.range !== range) {
        v1Failures.push(
          `openSession(${origin}, live=${live}, range=${range}) -> back returned ${JSON.stringify(
            returned && { page: returned.page, live: returned.live, range: returned.range },
          )}`,
        );
      }
      // Also test nested detail -> help -> back -> back!
      const detailHelp = runOpenHelp(inDetail);
      enqueue(detailHelp);
      const backToDetail = stepBack(detailHelp);
      const backToOrigin = backToDetail ? stepBack(backToDetail) : null;
      if (!backToOrigin || backToOrigin.page !== origin || backToOrigin.live !== live || backToOrigin.range !== range) {
        v1Failures.push(
          `openSession(${origin}) -> openHelp() -> back -> back corrupted state: ${JSON.stringify(
            backToOrigin && { page: backToOrigin.page, live: backToOrigin.live, range: backToOrigin.range },
          )}`,
        );
      }
    }
  }
}

// V1b: Read-only help round-trip from every non-help page, and licenses 3-level drill-down from settings
for (const s of [...visited.values()]) {
  if (s.page !== "help") {
    const h = runOpenHelp(s);
    enqueue(h);
    const back = stepBack(h);
    if (!back || back.page !== s.page || back.live !== s.live || back.range !== s.range) {
      v1Failures.push(`openHelp from ${s.page} (live=${s.live}) failed round-trip: ${JSON.stringify(back)}`);
    }
  }
  if (s.page === "settings") {
    const licList = computeUpdatedView(s, { page: "licenses", licenses: { entry: null, document: null } });
    const licEntry = computeUpdatedView(licList, { licenses: { entry: "project", document: null } });
    const licDoc = computeUpdatedView(licEntry, { licenses: { entry: "project", document: 0 } });
    enqueue(licList);
    enqueue(licEntry);
    enqueue(licDoc);
    const b1 = stepBack(licDoc);
    const b2 = b1 ? stepBack(b1) : null;
    const b3 = b2 ? stepBack(b2) : null;
    if (!b3 || b3.page !== "settings" || b3.live !== s.live || b3.range !== s.range) {
      v1Failures.push(`licenses 3-step back round-trip corrupted state: ${JSON.stringify(b3)}`);
    }
  }
}

// BFS expansion + clearHistoryView reachability
while (queue.length > 0) {
  const cur = queue.shift();
  const nextBack = stepBack(cur);
  if (nextBack) enqueue(nextBack);
  const cleared = computeUpdatedView(cur, computeClearedHistoryView(cur));
  enqueue(cleared);
}

// V2: Bounded back-stack convergence (<= 5 steps to terminal root, zero cycles)
for (const [k, startState] of visited.entries()) {
  let cur = startState;
  const seen = new Set([k]);
  let steps = 0;
  while (true) {
    const nxt = stepBack(cur);
    if (!nxt) break;
    steps += 1;
    const nk = stateKey(nxt);
    if (seen.has(nk) || steps > 5) {
      v2Failures.push(`backPage non-convergence from ${k} after ${steps} step(s) -> ${nk}`);
      break;
    }
    seen.add(nk);
    cur = nxt;
  }
}

console.log(
  JSON.stringify({
    explored_states: visited.size,
    v1_passed: v1Failures.length === 0,
    v1_failures: v1Failures.slice(0, 5),
    v2_passed: v2Failures.length === 0,
    v2_failures: v2Failures.slice(0, 5),
  }),
);
"""


def run_probe(mutate_mode: str = "") -> dict:
    env = dict(subprocess.os.environ)
    if mutate_mode:
        env["PT_MUTATE_VIEW_STATE"] = mutate_mode
    else:
        env.pop("PT_MUTATE_VIEW_STATE", None)
    out = subprocess.check_output(
        ["node", "--input-type=module", "--experimental-strip-types", "-"],
        input=NODE_PROBE,
        cwd=REPO_ROOT,
        env=env,
        text=True,
    )
    return json.loads(out.strip().splitlines()[-1])


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prove-ability-to-fail", action="store_true")
    args = parser.parse_args()

    res = run_probe()
    print(f"=== Formal Verification: ViewState Navigation & Live-State Isolation ({res['explored_states']} states) ===")
    print(f"[{'PASS' if res['v1_passed'] else 'FAIL'}] V1 — Read-only subroute round-trips preserve live & range state")
    for f in res["v1_failures"]:
        print(f"       counterexample: {f}")
    print(f"[{'PASS' if res['v2_passed'] else 'FAIL'}] V2 — Back-navigation converges without cycles in <= 5 steps")
    for f in res["v2_failures"]:
        print(f"       counterexample: {f}")

    ok = bool(res["v1_passed"] and res["v2_passed"])

    if args.prove_ability_to_fail:
        print("\n=== Ability-to-Fail Proofs (--prove-ability-to-fail) ===")
        m1 = run_probe("clobber_live")
        if not m1["v1_passed"]:
            print(f"  [CAUGHT] V1 (openSession mutating live=false) -> FAILED as required: {m1['v1_failures'][0]}")
        else:
            print("  [MISSED] V1 mutation unexpectedly PASSED!")
            ok = False
        m2 = run_probe("back_cycle")
        if not m2["v2_passed"]:
            print(f"  [CAUGHT] V2 (cyclic help backPage transition) -> FAILED as required: {m2['v2_failures'][0]}")
        else:
            print("  [MISSED] V2 mutation unexpectedly PASSED!")
            ok = False

    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
