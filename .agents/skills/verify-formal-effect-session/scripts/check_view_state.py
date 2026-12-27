#!/usr/bin/env python3
"""Formal exhaustive explicit-state BFS verifier for src/viewState.ts navigation & filter isolation (V1-V2).

Executes the real TypeScript `src/viewState.ts` reducers and imperative actions under Node 22
(`--experimental-strip-types`) with a complete route/filter/stack state key (`page`, `tab`, `metric`,
`sort`, `range`, `bounds`, `live`, `stack`, plus active selection/cursor/offset state) across all real
`viewState.ts` transitions:
- Top-level & QAM route/tab switches (`timeline`, `temperature` + `hardwareProbe` sub-tabs, `power`, `flow`,
  `games`, `gamepad`, `settings`, `hardware` overlay toggle, `fromQam`),
- Filter & cursor mutations (`range` + `rangeBounds`, `live` / pinned `cursor` + `event`, `metric`, `sort`),
- Drill-down & subroute actions (`games -> sessions`, `openSession` from `timeline` & `sessions`,
  `detailCursors`, `settings -> licenses -> entry -> document`, `openHelp` from every non-help route),
- `clearHistoryView()` and `backPage()` (`computeBackViewChange`).

Properties verified:
- V1 (Subroute round-trip & clearHistoryView filter isolation): Entering read-only subroutes (`detail`, `help`,
  `licenses` 3-level drill-down, and nested subroutes) and returning via `backPage()` preserves `(metric, sort,
  range, bounds, live, tab)` identically, imperative `SubscriptionRef` actions (`openSession`, `openHelp`,
  `clearHistoryView`, `backPage`, `updateView`) match pure reducers 1:1, and `clearHistoryView()` purges deleted
  history selections without corrupting `(metric, sort, range, bounds, live)`.
- V2 (Bounded back-stack convergence): From every reachable state in the exhaustive BFS state space, repeated
  `backPage()` converges cleanly to a terminal root view within <= 4 steps with zero cycles.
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
  rangeBounds,
  updateView,
  getView,
  openSession,
  openHelp,
  clearHistoryView,
  backPage,
} from "./src/viewState.ts";

const mutateMode = process.env.PT_MUTATE_VIEW_STATE || "";
const FIXED_NOW = 1_700_000_000;
const MAX_BACK_STEPS = 4;

const TOP_DESTINATIONS = ["timeline", "temperature", "games", "power", "flow", "gamepad", "settings"];
const HARDWARE_PROBES = ["overview", "apu", "usbc", "fan"];
const RANGES = ["1d", "3d", "7d"];
const METRICS = ["system", "process", "cpu", "gpu"];
const SORTS = ["recent", "energy", "power"];

function deriveNavTab(s) {
  const resolveSection = (p) => {
    if (p === "help") return resolveSection(s.helpOrigin);
    if (p === "licenses") return "settings";
    if (p === "detail") return s.detailOrigin === "timeline" ? "timeline" : "games";
    if (p === "sessions" || p === "games") return "games";
    if (p === "temperature" || p === "flow") return "temperature";
    return p;
  };
  return `${resolveSection(s.page)}:${s.hardwareProbe}:${s.hardware ? 1 : 0}`;
}

function deriveStack(s) {
  const parts = [s.fromQam ? "qam" : "full"];
  if (s.page === "help") {
    parts.push(`helpOrigin:${s.helpOrigin}`);
  }
  if (s.page === "detail" || (s.page === "help" && s.helpOrigin === "detail")) {
    parts.push(`detailOrigin:${s.detailOrigin}`);
  }
  if (
    s.page === "sessions" ||
    (s.page === "detail" && s.detailOrigin === "sessions") ||
    (s.page === "help" && s.helpOrigin === "sessions")
  ) {
    parts.push("games->sessions");
  } else if (s.page === "games" || (s.page === "help" && s.helpOrigin === "games")) {
    parts.push("timeline->games");
  }
  if (s.page === "licenses" || (s.page === "help" && s.helpOrigin === "licenses")) {
    parts.push(`licenses:${s.licenses.entry ?? "-"}:${s.licenses.document ?? "-"}`);
  }
  return parts.join(">");
}

function stateKey(s) {
  const dcCount = s.sessionId && s.detailCursors[s.sessionId] !== undefined ? 1 : 0;
  return [
    `page=${s.page}`,
    `tab=${deriveNavTab(s)}`,
    `metric=${s.metric}`,
    `sort=${s.sort}`,
    `range=${s.range}`,
    `bounds=${s.bounds.start}..${s.bounds.end}`,
    `live=${s.live ? 1 : 0}`,
    `stack=${deriveStack(s)}`,
    `game=${s.gameId ?? "-"}`,
    `sess=${s.sessionId ?? "-"}`,
    `cur=${s.cursor ?? "-"}`,
    `ev=${s.event ? 1 : 0}`,
    `dc=${dcCount}`,
    `off=${s.gamesOffset},${s.sessionsOffset}`,
  ].join("|");
}

function pureOpenSession(cur, sessionId, origin) {
  let next = computeUpdatedView(cur, {
    page: "detail",
    sessionId,
    detailOrigin: origin,
    focus: "back",
  });
  if (mutateMode === "clobber_live") {
    next = computeUpdatedView(next, { live: false });
  } else if (mutateMode === "clobber_filter") {
    next = computeUpdatedView(next, { metric: "gpu", sort: "power" });
  }
  return next;
}

function pureOpenHelp(cur) {
  if (cur.page === "help") return cur;
  return computeUpdatedView(cur, { page: "help", helpOrigin: cur.page, focus: "back" });
}

function pureClearHistory(cur) {
  return computeUpdatedView(cur, computeClearedHistoryView(cur));
}

function pureStepBack(cur) {
  if (mutateMode === "back_cycle" && cur.page === "help") {
    return computeUpdatedView(cur, { page: "help", focus: "help" });
  }
  const change = computeBackViewChange(cur);
  return change ? computeUpdatedView(cur, change) : null;
}

function samePreservedContext(a, b) {
  return (
    a.metric === b.metric &&
    a.sort === b.sort &&
    a.range === b.range &&
    a.bounds.start === b.bounds.start &&
    a.bounds.end === b.bounds.end &&
    a.live === b.live &&
    deriveNavTab(a) === deriveNavTab(b)
  );
}

const v1Failures = [];
const v2Failures = [];

// Verify 1:1 equivalence between Effect SubscriptionRef actions (updateView/openSession/openHelp/clearHistoryView/backPage)
// and pure reducers (computeUpdatedView/computeClearedHistoryView/computeBackViewChange) before running O(N) pure BFS.
{
  const seed = computeUpdatedView(createInitialViewState(), {
    page: "sessions",
    range: "3d",
    bounds: rangeBounds("3d", FIXED_NOW),
    live: true,
    metric: "cpu",
    sort: "energy",
    gameId: "app:620",
  });
  updateView(seed);
  openSession("sess-42", "sessions");
  const refAfterOpen = getView();
  const pureAfterOpen = computeUpdatedView(seed, {
    page: "detail",
    sessionId: "sess-42",
    detailOrigin: "sessions",
    focus: "back",
  });
  if (stateKey(refAfterOpen) !== stateKey(pureAfterOpen)) {
    v1Failures.push(`SubscriptionRef openSession diverged from pure reducer: ${stateKey(refAfterOpen)} vs ${stateKey(pureAfterOpen)}`);
  }
  openHelp();
  const refAfterHelp = getView();
  const pureAfterHelp = pureOpenHelp(pureAfterOpen);
  if (stateKey(refAfterHelp) !== stateKey(pureAfterHelp)) {
    v1Failures.push(`SubscriptionRef openHelp diverged from pure reducer: ${stateKey(refAfterHelp)} vs ${stateKey(pureAfterHelp)}`);
  }
  backPage();
  const refAfterBack = getView();
  const pureAfterBack = computeUpdatedView(pureAfterHelp, computeBackViewChange(pureAfterHelp));
  if (stateKey(refAfterBack) !== stateKey(pureAfterBack)) {
    v1Failures.push(`SubscriptionRef backPage diverged from pure reducer: ${stateKey(refAfterBack)} vs ${stateKey(pureAfterBack)}`);
  }
  clearHistoryView();
  const refAfterClear = getView();
  const pureAfterClear = pureClearHistory(pureAfterBack);
  if (stateKey(refAfterClear) !== stateKey(pureAfterClear)) {
    v1Failures.push(`SubscriptionRef clearHistoryView diverged from pure reducer: ${stateKey(refAfterClear)} vs ${stateKey(pureAfterClear)}`);
  }
}

const init = computeUpdatedView(createInitialViewState(), {
  bounds: rangeBounds("1d", FIXED_NOW),
});

const queue = [];
const visited = new Map();

function enqueue(s) {
  const k = stateKey(s);
  if (!visited.has(k)) {
    visited.set(k, s);
    queue.push(s);
  }
}

enqueue(init);

// Keep `hardwareProbe` normalized to "overview" outside `temperature`/`flow` (matching index.tsx entry semantics)
// so orthogonal filter exploration remains crisp, complete, and sub-second across the entire reachable graph.
let head = 0;
while (head < queue.length) {
  const cur = queue[head++];

  // 1) Top-level route navigation (index.tsx left rail & QAM deep-link entry)
  if (
    cur.page === "timeline" ||
    cur.page === "temperature" ||
    cur.page === "games" ||
    cur.page === "power" ||
    cur.page === "flow" ||
    cur.page === "gamepad" ||
    cur.page === "settings"
  ) {
    for (const dest of TOP_DESTINATIONS) {
      if (dest !== cur.page) {
        enqueue(
          computeUpdatedView(cur, {
            page: dest,
            hardwareProbe: "overview",
            focus: "content",
          }),
        );
      }
    }
    if (!cur.fromQam) {
      enqueue(
        computeUpdatedView(cur, {
          page: "temperature",
          hardwareProbe: "fan",
          fromQam: true,
          focus: "nav",
        }),
      );
    } else {
      enqueue(computeUpdatedView(cur, { fromQam: false }));
    }
  }

  // 2) Hardware sub-tab (`hardwareProbe`) switches on `temperature`
  if (cur.page === "temperature") {
    for (const probe of HARDWARE_PROBES) {
      if (probe !== cur.hardwareProbe) {
        enqueue(computeUpdatedView(cur, { hardwareProbe: probe }));
      }
    }
  }

  // 3) Timeline range/bounds/live/cursor/hardware/metric filter actions
  if (cur.page === "timeline") {
    for (const r of RANGES) {
      enqueue(
        computeUpdatedView(cur, {
          range: r,
          bounds: rangeBounds(r, FIXED_NOW),
          live: true,
          cursor: null,
          event: null,
          focus: "range",
        }),
      );
    }
    if (cur.live) {
      enqueue(
        computeUpdatedView(cur, {
          cursor: FIXED_NOW - 600,
          bounds: rangeBounds(cur.range, FIXED_NOW - 300),
          live: false,
          event: { kind: "charge", timestamp: FIXED_NOW - 600 },
          focus: "cursor",
        }),
      );
    }
    enqueue(computeUpdatedView(cur, { hardware: !cur.hardware }));
    for (const m of METRICS) {
      if (m !== cur.metric) {
        enqueue(computeUpdatedView(cur, { metric: m }));
      }
    }
    enqueue(pureOpenSession(cur, "sess-42", "timeline"));
  }

  // 4) Games sort/offset filter & Games -> Sessions -> Detail drill-down actions
  if (cur.page === "games") {
    for (const srt of SORTS) {
      if (srt !== cur.sort) {
        enqueue(computeUpdatedView(cur, { sort: srt, gamesOffset: 0 }));
      }
    }
    enqueue(
      computeUpdatedView(cur, {
        page: "sessions",
        gameId: "app:620",
        gameName: "Portal 2",
        gamesOffset: 20,
        sessionsOffset: 10,
        focus: "history",
      }),
    );
  }

  if (cur.page === "sessions") {
    enqueue(pureOpenSession(cur, "sess-42", "sessions"));
  }

  if (cur.page === "detail" && cur.sessionId && cur.detailCursors[cur.sessionId] === undefined) {
    enqueue(
      computeUpdatedView(cur, {
        detailCursors: { ...cur.detailCursors, [cur.sessionId]: FIXED_NOW - 120 },
      }),
    );
  }

  // 5) Settings -> Licenses 3-level drill-down actions
  if (cur.page === "settings") {
    enqueue(computeUpdatedView(cur, { page: "licenses", licenses: { entry: null, document: null } }));
  }
  if (cur.page === "licenses") {
    if (cur.licenses.entry === null) {
      enqueue(
        computeUpdatedView(cur, {
          licenses: { entry: "project", document: null },
          focus: "license-document-0",
        }),
      );
    } else if (cur.licenses.document === null) {
      enqueue(
        computeUpdatedView(cur, {
          licenses: { entry: cur.licenses.entry, document: 0 },
          focus: "license-paragraph-0",
        }),
      );
    }
  }

  // 6) Global openHelp, clearHistoryView, and backPage transitions from EVERY reachable state
  if (cur.page !== "help") {
    enqueue(pureOpenHelp(cur));
  }
  enqueue(pureClearHistory(cur));
  const nxtBack = pureStepBack(cur);
  if (nxtBack) {
    enqueue(nxtBack);
  }
}

let maxObservedBackSteps = 0;

for (const [k, s] of visited.entries()) {
  // V1a: openHelp round-trip from every non-help state preserves (metric, sort, range, bounds, live, tab)
  if (s.page !== "help") {
    const inHelp = pureOpenHelp(s);
    const returned = pureStepBack(inHelp);
    if (!returned || returned.page !== s.page || !samePreservedContext(s, returned)) {
      v1Failures.push(`openHelp round-trip from ${k} corrupted context -> ${returned ? stateKey(returned) : "null"}`);
    }
  }

  // V1b: openSession round-trip (and nested openSession -> openHelp -> back -> back) from timeline & sessions
  if (s.page === "timeline" || s.page === "sessions") {
    const inDetail = pureOpenSession(s, "sess-42", s.page);
    const back1 = pureStepBack(inDetail);
    if (!back1 || back1.page !== s.page || !samePreservedContext(s, back1)) {
      v1Failures.push(`openSession(${s.page}) round-trip from ${k} corrupted context -> ${back1 ? stateKey(back1) : "null"}`);
    }
    const inDetailHelp = pureOpenHelp(inDetail);
    const backDetail = pureStepBack(inDetailHelp);
    const backOrigin = backDetail ? pureStepBack(backDetail) : null;
    if (!backOrigin || backOrigin.page !== s.page || !samePreservedContext(s, backOrigin)) {
      v1Failures.push(`openSession(${s.page}) -> openHelp round-trip from ${k} corrupted context -> ${backOrigin ? stateKey(backOrigin) : "null"}`);
    }
  }

  // V1c: licenses 3-level drill-down round-trip from settings preserves (metric, sort, range, bounds, live, tab)
  if (s.page === "settings") {
    const l1 = computeUpdatedView(s, { page: "licenses", licenses: { entry: null, document: null } });
    const l2 = computeUpdatedView(l1, { licenses: { entry: "project", document: null } });
    const l3 = computeUpdatedView(l2, { licenses: { entry: "project", document: 0 } });
    const b1 = pureStepBack(l3);
    const b2 = b1 ? pureStepBack(b1) : null;
    const b3 = b2 ? pureStepBack(b2) : null;
    if (!b3 || b3.page !== "settings" || !samePreservedContext(s, b3)) {
      v1Failures.push(`licenses 3-step round-trip from ${k} corrupted context -> ${b3 ? stateKey(b3) : "null"}`);
    }
  }

  // V1d: clearHistoryView purges deleted selections while preserving (metric, sort, range, bounds, live)
  const cleared = pureClearHistory(s);
  if (
    cleared.gameId !== null ||
    cleared.sessionId !== null ||
    cleared.event !== null ||
    cleared.cursor !== null ||
    Object.keys(cleared.detailCursors).length !== 0 ||
    cleared.gamesOffset !== 0 ||
    cleared.sessionsOffset !== 0 ||
    cleared.page === "detail" ||
    cleared.page === "sessions" ||
    cleared.helpOrigin === "detail" ||
    cleared.helpOrigin === "sessions" ||
    cleared.metric !== s.metric ||
    cleared.sort !== s.sort ||
    cleared.range !== s.range ||
    cleared.bounds.start !== s.bounds.start ||
    cleared.bounds.end !== s.bounds.end ||
    cleared.live !== s.live
  ) {
    v1Failures.push(`clearHistoryView from ${k} left dangling state or mutated filters -> ${stateKey(cleared)}`);
  }

  // V2: Bounded back-stack convergence (<= 4 steps to terminal root, zero cycles)
  let cur = s;
  const seen = new Set([k]);
  let steps = 0;
  while (true) {
    const nxt = pureStepBack(cur);
    if (!nxt) break;
    steps += 1;
    const nk = stateKey(nxt);
    if (seen.has(nk) || steps > MAX_BACK_STEPS) {
      v2Failures.push(`backPage non-convergence from ${k} after ${steps} step(s) (bound=${MAX_BACK_STEPS}) -> ${nk}`);
      break;
    }
    seen.add(nk);
    cur = nxt;
  }
  if (steps > maxObservedBackSteps) {
    maxObservedBackSteps = steps;
  }
}

console.log(
  JSON.stringify({
    explored_states: visited.size,
    max_back_steps: maxObservedBackSteps,
    max_back_bound: MAX_BACK_STEPS,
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
    print(
        f"=== Formal Verification: ViewState Full-Key BFS Navigation & Filter Isolation "
        f"({res['explored_states']} states, max_back_steps={res['max_back_steps']}/{res['max_back_bound']}) ==="
    )
    print(
        f"[{'PASS' if res['v1_passed'] else 'FAIL'}] V1 — Read-only subroute round-trips & clearHistoryView "
        f"preserve (metric, sort, range, bounds, live, tab)"
    )
    for f in res["v1_failures"]:
        print(f"       counterexample: {f}")
    print(
        f"[{'PASS' if res['v2_passed'] else 'FAIL'}] V2 — Back-navigation converges without cycles in <= {res['max_back_bound']} steps"
    )
    for f in res["v2_failures"]:
        print(f"       counterexample: {f}")

    ok = bool(res["v1_passed"] and res["v2_passed"] and res["max_back_steps"] <= res["max_back_bound"])

    if args.prove_ability_to_fail:
        print("\n=== Ability-to-Fail Proofs (--prove-ability-to-fail) ===")
        m1 = run_probe("clobber_live")
        if not m1["v1_passed"]:
            print(f"  [CAUGHT] V1 (openSession mutating live=false) -> FAILED as required: {m1['v1_failures'][0][:160]}")
        else:
            print("  [MISSED] V1 live mutation unexpectedly PASSED!")
            ok = False
        m1b = run_probe("clobber_filter")
        if not m1b["v1_passed"]:
            print(f"  [CAUGHT] V1 (openSession mutating metric/sort) -> FAILED as required: {m1b['v1_failures'][0][:160]}")
        else:
            print("  [MISSED] V1 metric/sort mutation unexpectedly PASSED!")
            ok = False
        m2 = run_probe("back_cycle")
        if not m2["v2_passed"]:
            print(f"  [CAUGHT] V2 (cyclic help backPage transition) -> FAILED as required: {m2['v2_failures'][0][:160]}")
        else:
            print("  [MISSED] V2 mutation unexpectedly PASSED!")
            ok = False

    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
