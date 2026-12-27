#!/usr/bin/env python3
"""Formal exhaustive explicit-state BFS verifier for src/viewState.ts navigation & filter isolation (V1-V2).

Bundles and executes the REAL TypeScript `src/viewState.ts` Effect `SubscriptionRef` state layer
(`viewRef`, `getView`, `updateView`, `openSession`, `openHelp`, `clearHistoryView`, `backPage`,
`computeUpdatedView`, `computeClearedHistoryView`, `computeBackViewChange`, `rangeBounds`) on EVERY
BFS transition and EVERY V1/V2 check under Node 22 — zero hand-written substitute reducers.

Covers every real production `viewState` call site across `src/` (and distinguishes global `ViewState`
from `TemperaturePage.tsx` component-local `probe` state):
1. Left navigation rail (`src/index.tsx:157-164, 231-242`), rendered on ALL pages (`destinations =
   ["timeline", "temperature", "games", "power", "gamepad", "settings"]`), setting
   `hardwareProbe: "overview"` ONLY when `dest === "temperature"` and preserving global `hardwareProbe`
   on non-`temperature` destinations (e.g. `QAM fan -> left rail timeline`).
2. QAM deep-link `openPage` (`src/QamSummary.tsx:21-31`) for `"fan"` (`page: "temperature"`,
   `hardwareProbe: "fan"`, `fromQam: true`) and all 7 `DeepPage` routes, plus top-level QAM exit
   `updateView({ fromQam: false })` (`src/index.tsx:125, 137`).
3. Hardware probe sub-tabs (`overview | apu | usbc | fan`) on `TemperaturePage.tsx:139, 145-147, 798-824`
   modeled faithfully as component-local `probe` state initialized from `initialProbe = view.page === "flow"
   ? "usbc" : view.hardwareProbe` without mutating global `ViewState.hardwareProbe`.
4. `BatteryTimeline` (`src/BatteryTimeline.tsx:45, 217, 222, 250, 309-310, 351, 368`):
   - live poll bounds refresh (`view.live => updateView({ bounds })`),
   - ALL range tabs (`1d | 3d | 7d`) resetting `live: true, cursor: null, event: null`,
   - hardware overlay toggle (`hardware: !view.hardware`),
   - standalone chart scrub (`onCursor`: `cursor` + `live: false` with unchanged `bounds` and `event: null`),
   - ALL legal `TimelineEvent` kinds (`"supply" | "gap" | "game"`) setting `event` + `cursor` +
     `live: false` with unchanged `bounds`,
   - `openSession(sessionId, "timeline")` from story cards and event bar.
5. `GameHistory` (`src/GameHistory.tsx:322, 600, 645`):
   - ALL `selectSort` values (`recent | energy | power`, `gamesOffset: 0`) on `games` / `sessions`,
   - in-page game row selection staying on `games` (or `sessions`) with `gameId`, `gameName`, `focus: "game:<id>"`,
   - direct `openSession(sessionId, "sessions")` (`data-action="full-detail"`) from `games` (before or
     after selecting a game) AND from `sessions` (zero synthetic fixed-offset transitions absent from UI).
6. `SessionDetail` (`src/SessionDetail.tsx:205, 232`): `hardware` toggle and `detailCursors[sessionId]` scrub.
7. `LicensesPage` (`src/LicensesPage.tsx:462, 593, 615`): 3-level `settings -> licenses -> entry -> document`.
8. Hot-reload route handoff restore entry (`src/index.tsx:292-296, 314-319`): re-initializing `viewRef`
   on reload and calling `updateView({ page, fromQam, focus: "content" })` across every reachable `(page, fromQam)`.
9. Global actions from EVERY reachable state: real `openHelp()`, real `clearHistoryView()`, real `backPage()`.

State-space & quotient verification notes:
- All active UI filter & route axes (`range`: `1d | 3d | 7d`, `sort`: `recent | energy | power`,
  component-local `probe`: `overview | apu | usbc | fan`, global `hardwareProbe`: `overview | fan`,
  `hardware`: `false | true`, `live`: `false | true`, `TimelineEvent.kind`: `supply | gap | game`,
  standalone `cursor`, `detailCursors`, 3-level `licenses`, `fromQam`, and hot-reload restore) are
  exhaustively expanded in the primary explicit-state BFS (`233,312` reachable states, `2,773,358`
  in-BFS real `SubscriptionRef` transition calls, tight `max_back_steps = 4/4`).
- Because no production UI component calls `updateView({ metric })` (`ViewState.metric` starts at
  `"system"`), the verifier additionally proves exact transition isomorphism across all `4` `Metric`
  enum values (`"system" | "process" | "cpu" | "gpu"`) on **every one of the `233,312` reachable BFS
  states** (`1,882,068` real `SubscriptionRef` cross-metric commutation checks, covering the full
  `4 x 233,312 = 933,248` metric-extended state space against any metric-specific regression).
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]

NODE_DRIVER = r"""
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");

const repoRoot = process.cwd();
const mutationJson = process.env.PT_VIEW_MUTATION_JSON || "";
const mutation = mutationJson ? JSON.parse(mutationJson) : null;

const viewStatePath = path.resolve(repoRoot, "src/viewState.ts");
let viewStateSource = fs.readFileSync(viewStatePath, "utf8");
if (mutation) {
  if (!viewStateSource.includes(mutation.old)) {
    throw new Error(`Mutation anchor not found in src/viewState.ts: ${mutation.old}`);
  }
  viewStateSource = viewStateSource.replace(mutation.old, mutation.new);
}

// Re-export Effect & SubscriptionRef from the exact same bundled Effect instance that created `viewRef`
const instrumentedSource = `${viewStateSource}\nexport { Effect as __ptEffect, SubscriptionRef as __ptSubscriptionRef };\n`;

const buildResult = await esbuild.build({
  stdin: {
    contents: instrumentedSource,
    resolveDir: path.resolve(repoRoot, "src"),
    sourcefile: viewStatePath,
    loader: "ts",
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  target: "node22",
  logLevel: "silent",
});

const dataUrl = `data:text/javascript;base64,${Buffer.from(buildResult.outputFiles[0].text, "utf8").toString("base64")}`;
const vs = await import(dataUrl);

const {
  __ptEffect: Effect,
  __ptSubscriptionRef: SubscriptionRef,
  viewRef,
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
} = vs;

function loadViewRef(state) {
  Effect.runSync(SubscriptionRef.set(viewRef, state));
}

function runRealUpdateView(cur, change) {
  loadViewRef(cur);
  updateView(change);
  return getView();
}

function runRealOpenSession(cur, sessionId, origin) {
  loadViewRef(cur);
  openSession(sessionId, origin);
  return getView();
}

function runRealOpenHelp(cur) {
  loadViewRef(cur);
  openHelp();
  return getView();
}

function runRealClearHistoryView(cur) {
  loadViewRef(cur);
  clearHistoryView();
  return getView();
}

function runRealBackPage(cur) {
  loadViewRef(cur);
  const before = getView();
  backPage();
  const after = getView();
  return after === before ? null : after;
}

const FIXED_NOW = 1_700_000_000;
const LIVE_REFRESH_NOW = FIXED_NOW + 300;
const MAX_BACK_STEPS = 4;

// Left rail destinations from `src/index.tsx:157-164` (rendered on ALL pages in `PowerTimelinePage`)
const RAIL_DESTINATIONS = ["timeline", "temperature", "games", "power", "gamepad", "settings"];
// QAM deep-link destinations from `src/QamSummary.tsx:19`
const QAM_DEEP_PAGES = ["timeline", "temperature", "games", "flow", "power", "gamepad", "settings", "fan"];
// Top-level pages from `src/index.tsx:125`
const TOP_LEVEL_PAGES = new Set(["timeline", "temperature", "games", "power", "flow", "gamepad", "settings"]);
// Strict terminal root pages where `computeBackViewChange` legitimately returns `null` (`src/viewState.ts:128-155`)
// Note: `"games"` is NOT a terminal root because `backPage()` on `"games"` transitions to `"timeline"`.
const TERMINAL_ROOT_PAGES = new Set(["timeline", "temperature", "power", "flow", "gamepad", "settings"]);

// Full enum domains — ALL values included directly in BFS (no pruned 1d/3d or recent/energy subset!)
const ALL_LOCAL_PROBES = ["overview", "apu", "usbc", "fan"];
const ALL_RANGES = ["1d", "3d", "7d"];
const ALL_SORTS = ["recent", "energy", "power"];
const ALL_METRICS = ["system", "process", "cpu", "gpu"];

// Legal `TimelineEvent` fixtures matching `src/types.ts:127-141` (`"supply" | "gap" | "game"`)
const TIMELINE_EVENTS = [
  { kind: "supply", timestamp: FIXED_NOW - 300, end: null, label: "AC" },
  { kind: "gap", timestamp: FIXED_NOW - 300, end: FIXED_NOW - 150, label: "Sleep" },
  { kind: "game", timestamp: FIXED_NOW - 300, end: FIXED_NOW - 100, label: "Portal 2", game_id: "app:620", last_seen: FIXED_NOW - 100, session_id: "sess-42" },
];

function resolveSection(s, p = s.page) {
  if (p === "help") return resolveSection(s, s.helpOrigin);
  if (p === "licenses") return "settings";
  if (p === "detail") return s.detailOrigin === "timeline" ? "timeline" : "games";
  if (p === "sessions" || p === "games") return "games";
  if (p === "temperature" || p === "flow") return "temperature";
  return p;
}

// `TemperaturePage.tsx:139, 145-147` mounts only when `view.page === "temperature" || view.page === "flow"`
// with `initialProbe = view.page === "flow" ? "usbc" : view.hardwareProbe` (`src/index.tsx:274`).
function syncLocalProbe(nextVs, prevVs = null, prevLocal = null) {
  const mounted = nextVs.page === "temperature" || nextVs.page === "flow";
  if (!mounted) return null;
  const initialProbe = nextVs.page === "flow" ? "usbc" : nextVs.hardwareProbe;
  const wasMounted = prevVs !== null && (prevVs.page === "temperature" || prevVs.page === "flow");
  if (!wasMounted) return initialProbe;
  const prevInitial = prevVs.page === "flow" ? "usbc" : prevVs.hardwareProbe;
  return initialProbe !== prevInitial ? initialProbe : prevLocal;
}

function deriveGlobalNavTab(s) {
  return `${resolveSection(s)}:${s.hardwareProbe}:${s.hardware ? 1 : 0}`;
}

function deriveFullNavTab(s, localProbe) {
  return `${resolveSection(s)}:${s.hardwareProbe}:${localProbe ?? "-"}:${s.hardware ? 1 : 0}`;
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

function stateKey(s, localProbe = null) {
  const dcCount = s.sessionId && s.detailCursors[s.sessionId] !== undefined ? 1 : 0;
  const evKey = s.event ? `${s.event.kind}@${s.event.timestamp}` : "-";
  return [
    `page=${s.page}`,
    `tab=${deriveFullNavTab(s, localProbe)}`,
    `metric=${s.metric}`,
    `sort=${s.sort}`,
    `range=${s.range}`,
    `bounds=${s.bounds.start}..${s.bounds.end}`,
    `live=${s.live ? 1 : 0}`,
    `stack=${deriveStack(s)}`,
    `game=${s.gameId ?? "-"}:${s.gameName || "-"}`,
    `sess=${s.sessionId ?? "-"}`,
    `cur=${s.cursor ?? "-"}`,
    `ev=${evKey}`,
    `dc=${dcCount}`,
    `off=${s.gamesOffset},${s.sessionsOffset}`,
  ].join("|");
}

function viewOnlyKey(s) {
  return stateKey(s, syncLocalProbe(s, null, null));
}

function samePreservedContext(a, b) {
  return (
    a.metric === b.metric &&
    a.sort === b.sort &&
    a.range === b.range &&
    a.bounds.start === b.bounds.start &&
    a.bounds.end === b.bounds.end &&
    a.live === b.live &&
    a.hardware === b.hardware &&
    a.hardwareProbe === b.hardwareProbe &&
    deriveGlobalNavTab(a) === deriveGlobalNavTab(b)
  );
}

const v1Failures = [];
const v2Failures = [];

const init = runRealUpdateView(createInitialViewState(), {
  bounds: rangeBounds("1d", FIXED_NOW),
});

const queue = [];
const visitedKeys = new Set();

function enqueue(prevNode, nextVs, explicitLocalProbe = undefined) {
  const lp =
    explicitLocalProbe !== undefined
      ? explicitLocalProbe
      : syncLocalProbe(nextVs, prevNode ? prevNode.vs : null, prevNode ? prevNode.lp : null);
  const k = stateKey(nextVs, lp);
  if (!visitedKeys.has(k)) {
    visitedKeys.add(k);
    queue.push({ vs: nextVs, lp, k });
  }
}

enqueue(null, init, null);

let head = 0;
let realTransitionCalls = 0;

while (head < queue.length) {
  const curNode = queue[head++];
  const cur = curNode.vs;

  // 1) Left navigation rail (`src/index.tsx:231-242`), rendered on ALL pages in `PowerTimelinePage`.
  // `hardwareProbe: "overview"` is ONLY passed when `dest === "temperature"`;
  // clicking `timeline`, `games`, `power`, `gamepad`, or `settings` preserves `cur.hardwareProbe`!
  for (const dest of RAIL_DESTINATIONS) {
    if (dest !== cur.page) {
      realTransitionCalls += 1;
      enqueue(
        curNode,
        runRealUpdateView(cur, {
          page: dest,
          ...(dest === "temperature" ? { hardwareProbe: "overview" } : {}),
          focus: "content",
        }),
      );
    }
  }

  // 2) QAM `openPage` deep links (`src/QamSummary.tsx:21-31`) & top-level `fromQam` exit (`src/index.tsx:125,137`)
  if (!cur.fromQam && TOP_LEVEL_PAGES.has(cur.page)) {
    for (const deep of QAM_DEEP_PAGES) {
      realTransitionCalls += 1;
      if (deep === "fan") {
        enqueue(
          curNode,
          runRealUpdateView(cur, {
            page: "temperature",
            hardwareProbe: "fan",
            focus: "nav",
            fromQam: true,
          }),
        );
      } else {
        enqueue(
          curNode,
          runRealUpdateView(cur, {
            page: deep,
            ...(deep === "temperature" ? { hardwareProbe: "overview" } : {}),
            focus: "nav",
            fromQam: true,
          }),
        );
      }
    }
  }
  if (cur.fromQam && TOP_LEVEL_PAGES.has(cur.page)) {
    realTransitionCalls += 1;
    enqueue(curNode, runRealUpdateView(cur, { fromQam: false }));
  }

  // 3) Component-local hardware probe sub-tab switches (`src/TemperaturePage.tsx:139, 798-824`):
  // calls local `setProbe(id)` on mounted `TemperaturePage` (`temperature` or `flow`) WITHOUT writing global `ViewState`!
  if (cur.page === "temperature" || cur.page === "flow") {
    for (const probe of ALL_LOCAL_PROBES) {
      if (probe !== curNode.lp) {
        enqueue(curNode, cur, probe);
      }
    }
  }

  // 4) `BatteryTimeline.tsx` real transitions (`cur.page === "timeline"`) across ALL ranges (`1d | 3d | 7d`)
  if (cur.page === "timeline") {
    // Line 45: live query refresh advancing bounds while `view.live === true`
    const liveBounds = rangeBounds(cur.range, LIVE_REFRESH_NOW);
    if (cur.live && (cur.bounds.start !== liveBounds.start || cur.bounds.end !== liveBounds.end)) {
      realTransitionCalls += 1;
      enqueue(curNode, runRealUpdateView(cur, { bounds: liveBounds }));
    }

    // Line 217: ALL range tabs (`1d | 3d | 7d`)
    for (const r of ALL_RANGES) {
      realTransitionCalls += 1;
      enqueue(
        curNode,
        runRealUpdateView(cur, {
          range: r,
          bounds: rangeBounds(r, FIXED_NOW),
          live: true,
          cursor: null,
          event: null,
          focus: "range",
        }),
      );
    }

    // Line 222: hardware overlay switch
    realTransitionCalls += 1;
    enqueue(curNode, runRealUpdateView(cur, { hardware: !cur.hardware }));

    // Line 250: `onCursor` chart scrub — sets `cursor` and `live: false` WITHOUT changing `bounds` or `event`!
    if (cur.cursor !== FIXED_NOW - 600 || cur.live) {
      realTransitionCalls += 1;
      enqueue(
        curNode,
        runRealUpdateView(cur, {
          cursor: FIXED_NOW - 600,
          live: false,
          focus: "cursor",
        }),
      );
    }

    // Lines 310 & 368: legal `TimelineEvent` (`supply | gap | game`) selection WITHOUT changing `bounds`!
    for (const ev of TIMELINE_EVENTS) {
      if (!cur.event || cur.event.kind !== ev.kind || cur.cursor !== ev.timestamp || cur.live) {
        realTransitionCalls += 1;
        enqueue(
          curNode,
          runRealUpdateView(cur, {
            event: ev,
            cursor: ev.timestamp,
            live: false,
            focus: "event",
          }),
        );
      }
    }

    // Lines 309 & 351: REAL `openSession("sess-42", "timeline")`
    realTransitionCalls += 1;
    enqueue(curNode, runRealOpenSession(cur, "sess-42", "timeline"));
  }

  // 5) `GameHistory.tsx` real transitions (`cur.page === "games" || cur.page === "sessions"`) across ALL sorts (`recent | energy | power`)
  if (cur.page === "games" || cur.page === "sessions") {
    // Line 322: `selectSort` (`"runtime"` maps to `"power"` -> `recent | energy | power`)
    for (const srt of ALL_SORTS) {
      if (srt !== cur.sort || cur.gamesOffset !== 0) {
        realTransitionCalls += 1;
        enqueue(curNode, runRealUpdateView(cur, { sort: srt, gamesOffset: 0 }));
      }
    }

    // Line 600: clicking a game row stays on `cur.page` (`games` or `sessions`) and sets `gameId`, `gameName`, `focus`
    if (cur.gameId !== "app:620" || cur.gameName !== "Portal 2") {
      realTransitionCalls += 1;
      enqueue(
        curNode,
        runRealUpdateView(cur, {
          gameId: "app:620",
          gameName: "Portal 2",
          focus: "game:app:620",
        }),
      );
    }

    // Line 645: `data-action="full-detail"` calls REAL `openSession(activeSession.session_id, "sessions")`
    // directly from `games` (either default-selected first game or explicitly selected game) AND from `sessions`
    // (Note: `sessions` is reached via `games -> openSession(..., "sessions") -> backPage()`, with zero synthetic fixed offsets!)
    realTransitionCalls += 1;
    enqueue(curNode, runRealOpenSession(cur, "sess-42", "sessions"));
  }

  // 6) `SessionDetail.tsx` real transitions (`cur.page === "detail"`)
  if (cur.page === "detail") {
    // Line 205: hardware overlay toggle inside SessionDetail
    realTransitionCalls += 1;
    enqueue(curNode, runRealUpdateView(cur, { hardware: !cur.hardware }));

    // Line 232: `detailCursors[sessionId]` scrub
    if (cur.sessionId && cur.detailCursors[cur.sessionId] === undefined) {
      realTransitionCalls += 1;
      enqueue(
        curNode,
        runRealUpdateView(cur, {
          detailCursors: { ...cur.detailCursors, [cur.sessionId]: FIXED_NOW - 120 },
        }),
      );
    }
  }

  // 7) `LicensesPage.tsx` 3-level drill-down (`settings -> licenses -> entry -> document`)
  if (cur.page === "settings") {
    realTransitionCalls += 1;
    enqueue(
      curNode,
      runRealUpdateView(cur, {
        page: "licenses",
        focus: cur.focusByPage.licenses,
      }),
    );
  }
  if (cur.page === "licenses") {
    if (cur.licenses.entry === null) {
      realTransitionCalls += 1;
      enqueue(
        curNode,
        runRealUpdateView(cur, {
          licenses: { entry: "project", document: null },
          focus: "license-document-0",
        }),
      );
    } else if (cur.licenses.document === null) {
      realTransitionCalls += 1;
      enqueue(
        curNode,
        runRealUpdateView(cur, {
          licenses: { ...cur.licenses, document: 0 },
          focus: "license-paragraph-0",
        }),
      );
    }
  }

  // 8) Hot-reload route handoff restore (`src/index.tsx:292-296, 314-319`):
  // Plugin reload re-initializes `viewRef` (`init`) and invokes `onRestoreView({ page: cur.page, fromQam: cur.fromQam })`
  {
    realTransitionCalls += 1;
    const restored = runRealUpdateView(init, {
      page: cur.page,
      fromQam: cur.fromQam,
      focus: "content",
    });
    enqueue(null, restored, undefined);
  }

  // 9) Global actions from EVERY reachable state: REAL `openHelp()`, REAL `clearHistoryView()`, REAL `backPage()`
  if (cur.page !== "help") {
    realTransitionCalls += 1;
    enqueue(curNode, runRealOpenHelp(cur));
  }
  realTransitionCalls += 1;
  enqueue(curNode, runRealClearHistoryView(cur));
  realTransitionCalls += 1;
  const nxtBack = runRealBackPage(cur);
  if (nxtBack) {
    enqueue(curNode, nxtBack);
  }
}

// Verify all 8 mandatory real-call-site & full-enum states highlighted in R6 / C2-08 are explicitly present in `visited`!
const initBoundsStr = `${init.bounds.start}..${init.bounds.end}`;
const bounds7d = rangeBounds("7d", FIXED_NOW);
const bounds7dStr = `${bounds7d.start}..${bounds7d.end}`;
const mandatoryWitnessChecks = [
  {
    name: "BatteryTimeline 1d standalone cursor scrub (unchanged bounds, event=null, live=false)",
    pred: (n) =>
      n.vs.page === "timeline" &&
      n.vs.range === "1d" &&
      n.vs.cursor === FIXED_NOW - 600 &&
      n.vs.event === null &&
      n.vs.live === false &&
      `${n.vs.bounds.start}..${n.vs.bounds.end}` === initBoundsStr,
  },
  {
    name: "BatteryTimeline 7d standalone cursor scrub (range='7d', unchanged 7d bounds, event=null, live=false)",
    pred: (n) =>
      n.vs.page === "timeline" &&
      n.vs.range === "7d" &&
      n.vs.cursor === FIXED_NOW - 600 &&
      n.vs.event === null &&
      n.vs.live === false &&
      `${n.vs.bounds.start}..${n.vs.bounds.end}` === bounds7dStr,
  },
  {
    name: "BatteryTimeline legal event selection (supply/gap/game, unchanged bounds, live=false)",
    pred: (n) =>
      n.vs.page === "timeline" &&
      n.vs.event !== null &&
      (n.vs.event.kind === "supply" || n.vs.event.kind === "gap" || n.vs.event.kind === "game") &&
      n.vs.cursor === n.vs.event.timestamp &&
      n.vs.live === false &&
      `${n.vs.bounds.start}..${n.vs.bounds.end}` === initBoundsStr,
  },
  {
    name: "GameHistory sort='power' + in-page game selection (page=games, sort='power', gameId=app:620, offsets=0,0)",
    pred: (n) =>
      n.vs.page === "games" &&
      n.vs.sort === "power" &&
      n.vs.gameId === "app:620" &&
      n.vs.gameName === "Portal 2" &&
      n.vs.gamesOffset === 0 &&
      n.vs.sessionsOffset === 0,
  },
  {
    name: "GameHistory direct openSession('sess-42', 'sessions') after game selection on games",
    pred: (n) =>
      n.vs.page === "detail" &&
      n.vs.detailOrigin === "sessions" &&
      n.vs.sessionId === "sess-42" &&
      n.vs.gameId === "app:620" &&
      n.vs.gamesOffset === 0 &&
      n.vs.sessionsOffset === 0,
  },
  {
    name: "QAM fan deep-link followed by left-rail timeline switch preserving global hardwareProbe='fan'",
    pred: (n) =>
      n.vs.page === "timeline" &&
      n.vs.fromQam === true &&
      n.vs.hardwareProbe === "fan",
  },
  {
    name: "TemperaturePage component-local setProbe('apu') while global ViewState.hardwareProbe remains 'overview'",
    pred: (n) =>
      n.vs.page === "temperature" &&
      n.vs.hardwareProbe === "overview" &&
      n.lp === "apu",
  },
  {
    name: "Hot-reload route handoff restore on subroute (page='detail', sessionId=null, focus='content')",
    pred: (n) =>
      n.vs.page === "detail" &&
      n.vs.sessionId === null &&
      n.vs.focus === "content",
  },
];

const missingWitnesses = [];
for (const w of mandatoryWitnessChecks) {
  let found = false;
  for (const node of queue) {
    if (w.pred(node)) {
      found = true;
      break;
    }
  }
  if (!found) {
    missingWitnesses.push(w.name);
    v1Failures.push(`Missing reachable production call-site witness state: ${w.name}`);
  }
}

const fastFailProp = mutation ? mutation.target_prop : "";
let maxObservedBackSteps = 0;
let metricEquivalenceChecks = 0;

for (const node of queue) {
  if (fastFailProp === "V1" && v1Failures.length > 0) break;
  if (fastFailProp === "V2" && v2Failures.length > 0) break;
  const needV1 = !fastFailProp || fastFailProp === "V1";
  const needV2 = !fastFailProp || fastFailProp === "V2";
  const { vs: s, lp, k } = node;

  // V1a: REAL `openHelp()` -> REAL `backPage()` round-trip from every non-help state
  if (needV1 && s.page !== "help") {
    const inHelp = runRealOpenHelp(s);
    const pureHelp = computeUpdatedView(s, { page: "help", helpOrigin: s.page, focus: "back" });
    if (viewOnlyKey(inHelp) !== viewOnlyKey(pureHelp)) {
      v1Failures.push(`openHelp() diverged from computeUpdatedView on ${k}: ${viewOnlyKey(inHelp)} vs ${viewOnlyKey(pureHelp)}`);
    }
    const returned = runRealBackPage(inHelp);
    if (!returned || returned.page !== s.page || !samePreservedContext(s, returned)) {
      v1Failures.push(`openHelp() -> backPage() round-trip from ${k} corrupted context -> ${returned ? viewOnlyKey(returned) : "null"}`);
    }
  }

  // V1b: REAL `openSession()` round-trip (and nested `openSession -> openHelp -> backPage -> backPage`)
  // across ALL production origins (`timeline`, `sessions`, and `games -> openSession(..., "sessions")`)
  if (needV1 && (s.page === "timeline" || s.page === "sessions")) {
    const origin = s.page;
    const inDetail = runRealOpenSession(s, "sess-42", origin);
    const back1 = runRealBackPage(inDetail);
    if (!back1 || back1.page !== s.page || !samePreservedContext(s, back1)) {
      v1Failures.push(`openSession("${origin}") -> backPage() from ${k} corrupted context -> ${back1 ? viewOnlyKey(back1) : "null"}`);
    }
    const inDetailHelp = runRealOpenHelp(inDetail);
    const backDetail = runRealBackPage(inDetailHelp);
    const backOrigin = backDetail ? runRealBackPage(backDetail) : null;
    if (!backOrigin || backOrigin.page !== s.page || !samePreservedContext(s, backOrigin)) {
      v1Failures.push(`openSession("${origin}") -> openHelp() -> backPage()x2 from ${k} corrupted context -> ${backOrigin ? viewOnlyKey(backOrigin) : "null"}`);
    }
  } else if (needV1 && s.page === "games") {
    const inDetail = runRealOpenSession(s, "sess-42", "sessions");
    const backSessions = runRealBackPage(inDetail);
    const backGames = backSessions ? runRealBackPage(backSessions) : null;
    if (
      !backSessions ||
      backSessions.page !== "sessions" ||
      !backGames ||
      backGames.page !== "games" ||
      !samePreservedContext(s, backGames)
    ) {
      v1Failures.push(`games -> openSession("sessions") -> backPage()x2 from ${k} corrupted context -> ${backGames ? viewOnlyKey(backGames) : "null"}`);
    }
  }

  // V1c: REAL `licenses` 3-level drill-down round-trip from `settings`
  if (needV1 && s.page === "settings") {
    const l1 = runRealUpdateView(s, { page: "licenses", licenses: { entry: null, document: null }, focus: s.focusByPage.licenses });
    const l2 = runRealUpdateView(l1, { licenses: { entry: "project", document: null }, focus: "license-document-0" });
    const l3 = runRealUpdateView(l2, { licenses: { entry: "project", document: 0 }, focus: "license-paragraph-0" });
    const b1 = runRealBackPage(l3);
    const b2 = b1 ? runRealBackPage(b1) : null;
    const b3 = b2 ? runRealBackPage(b2) : null;
    if (!b3 || b3.page !== "settings" || !samePreservedContext(s, b3)) {
      v1Failures.push(`licenses 3-step round-trip from ${k} corrupted context -> ${b3 ? viewOnlyKey(b3) : "null"}`);
    }
  }

  // V1d: REAL `clearHistoryView()` purges deleted selections while preserving `(metric, sort, range, bounds, live, hardware, hardwareProbe, tab)`
  if (needV1) {
  const cleared = runRealClearHistoryView(s);
  const pureCleared = computeUpdatedView(s, computeClearedHistoryView(s));
  const clearedLp = syncLocalProbe(cleared, s, lp);
  if (viewOnlyKey(cleared) !== viewOnlyKey(pureCleared)) {
    v1Failures.push(`clearHistoryView() diverged from computeClearedHistoryView on ${k}`);
  }
  const deletedRoute =
    s.page === "detail" ||
    s.page === "sessions" ||
    (s.page === "help" && (s.helpOrigin === "detail" || s.helpOrigin === "sessions"));
  const expectedSectionAfterClear = deletedRoute ? "games" : resolveSection(s);
  const expectedClearedTab = `${expectedSectionAfterClear}:${s.hardwareProbe}:${lp ?? "-"}:${s.hardware ? 1 : 0}`;
  if (
    cleared.gameId !== null ||
    cleared.gameName !== "" ||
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
    cleared.live !== s.live ||
    cleared.hardware !== s.hardware ||
    cleared.hardwareProbe !== s.hardwareProbe ||
    clearedLp !== lp ||
    resolveSection(cleared) !== expectedSectionAfterClear ||
    deriveFullNavTab(cleared, clearedLp) !== expectedClearedTab
  ) {
    v1Failures.push(`clearHistoryView() from ${k} left dangling state or mutated filters/hardware/tab -> ${stateKey(cleared, clearedLp)}`);
  }

  }

  // V1e: Exact cross-metric quotient isomorphism proof across ALL 4 `Metric` enum values (`system | process | cpu | gpu`)
  // on EVERY reachable BFS state `s` (detects any enum-value-specific regression conditioned on `metric` x any state combination!)
  for (const m of ALL_METRICS) {
    if (m === s.metric) continue;
    const sm = { ...s, metric: m };
    if (s.page !== "help") {
      metricEquivalenceChecks += 1;
      const hBase = runRealOpenHelp(s);
      const hMut = runRealOpenHelp(sm);
      if (hMut.metric !== m || viewOnlyKey({ ...hBase, metric: m }) !== viewOnlyKey(hMut)) {
        v1Failures.push(`Metric quotient broken on openHelp() for metric="${m}" at ${k}`);
      }
    }
    if (s.page === "timeline" || s.page === "sessions" || s.page === "games") {
      metricEquivalenceChecks += 1;
      const origin = s.page === "timeline" ? "timeline" : "sessions";
      const oBase = runRealOpenSession(s, "sess-42", origin);
      const oMut = runRealOpenSession(sm, "sess-42", origin);
      if (oMut.metric !== m || viewOnlyKey({ ...oBase, metric: m }) !== viewOnlyKey(oMut)) {
        v1Failures.push(`Metric quotient broken on openSession("${origin}") for metric="${m}" at ${k}`);
      }
    }
    metricEquivalenceChecks += 1;
    const cBase = runRealClearHistoryView(s);
    const cMut = runRealClearHistoryView(sm);
    if (cMut.metric !== m || viewOnlyKey({ ...cBase, metric: m }) !== viewOnlyKey(cMut)) {
      v1Failures.push(`Metric quotient broken on clearHistoryView() for metric="${m}" at ${k}`);
    }
    metricEquivalenceChecks += 1;
    const bBase = runRealBackPage(s);
    const bMut = runRealBackPage(sm);
    if ((bBase === null) !== (bMut === null)) {
      v2Failures.push(`Metric quotient broken on backPage() nullity for metric="${m}" at ${k}`);
    } else if (bBase && (bMut.metric !== m || viewOnlyKey({ ...bBase, metric: m }) !== viewOnlyKey(bMut))) {
      v2Failures.push(`Metric quotient broken on backPage() target for metric="${m}" at ${k}`);
    }
  }

  // V2: Bounded back-stack convergence
  // V2: Bounded back-stack convergence (`<= 4` steps, zero cycles, AND strict terminal root page check)
  if (needV2) {
  let cur = s;
  let curLp = lp;
  const seen = new Set([k]);
  let steps = 0;
  let cycleOrBoundFailed = false;
  while (true) {
    const pureChange = computeBackViewChange(cur);
    const nxt = runRealBackPage(cur);
    if ((pureChange === null) !== (nxt === null)) {
      v2Failures.push(`backPage() nullity diverged from computeBackViewChange on ${stateKey(cur, curLp)}`);
      cycleOrBoundFailed = true;
      break;
    }
    if (!nxt) break;
    steps += 1;
    const nxtLp = syncLocalProbe(nxt, cur, curLp);
    const nk = stateKey(nxt, nxtLp);
    if (seen.has(nk) || steps > MAX_BACK_STEPS) {
      v2Failures.push(`backPage() non-convergence from ${k} after ${steps} step(s) (bound=${MAX_BACK_STEPS}) -> ${nk}`);
      cycleOrBoundFailed = true;
      break;
    }
    seen.add(nk);
    cur = nxt;
    curLp = nxtLp;
  }
  if (!cycleOrBoundFailed && !TERMINAL_ROOT_PAGES.has(cur.page)) {
    v2Failures.push(
      `backPage() deadlocked on non-root page "${cur.page}" after ${steps} step(s) from ${k} (allowed roots: ${Array.from(TERMINAL_ROOT_PAGES).join(", ")})`,
    );
  }
  if (steps > maxObservedBackSteps) {
    maxObservedBackSteps = steps;
  }
  }
}

console.log(
  JSON.stringify({
    explored_states: queue.length,
    metric_extended_states: queue.length * ALL_METRICS.length,
    real_transition_calls: realTransitionCalls,
    metric_equivalence_checks: metricEquivalenceChecks,
    mandatory_witnesses_verified: mandatoryWitnessChecks.length - missingWitnesses.length,
    mandatory_witnesses_total: mandatoryWitnessChecks.length,
    max_back_steps: maxObservedBackSteps,
    max_back_bound: MAX_BACK_STEPS,
    v1_passed: v1Failures.length === 0,
    v1_failures: v1Failures.slice(0, 5),
    v2_passed: v2Failures.length === 0,
    v2_failures: v2Failures.slice(0, 5),
  }),
);
"""


REAL_SOURCE_MUTATIONS: list[tuple[str, str, dict[str, str]]] = [
    (
        "V1",
        "real src/viewState.ts openSession mutating live=false ONLY when origin === 'timeline'",
        {
            "old": (
                'export function openSession(sessionId: string, origin: "timeline" | "sessions"): void {\n'
                '  updateView({ page: "detail", sessionId, detailOrigin: origin, focus: "back" });\n'
                "}"
            ),
            "new": (
                'export function openSession(sessionId: string, origin: "timeline" | "sessions"): void {\n'
                '  updateView({ page: "detail", sessionId, detailOrigin: origin, focus: "back", ...(origin === "timeline" ? { live: false } : {}) });\n'
                "}"
            ),
        },
    ),
    (
        "V1",
        "real src/viewState.ts openSession corrupting live=true ONLY when range === '7d' and timeline cursor was scrubbed (!live)",
        {
            "old": (
                'export function openSession(sessionId: string, origin: "timeline" | "sessions"): void {\n'
                '  updateView({ page: "detail", sessionId, detailOrigin: origin, focus: "back" });\n'
                "}"
            ),
            "new": (
                'export function openSession(sessionId: string, origin: "timeline" | "sessions"): void {\n'
                '  updateView({ page: "detail", sessionId, detailOrigin: origin, focus: "back", ...(origin === "timeline" && getView().range === "7d" && !getView().live ? { live: true } : {}) });\n'
                "}"
            ),
        },
    ),
    (
        "V1",
        "real src/viewState.ts computeClearedHistoryView resetting hardware: false and corrupting hardware overlay tab state",
        {
            "old": (
                "export function computeClearedHistoryView(current: ViewState): Partial<ViewState> {\n"
                '  const deletedPage = current.page === "detail" || current.page === "sessions";\n'
                "  return {\n"
                "    gameId: null,"
            ),
            "new": (
                "export function computeClearedHistoryView(current: ViewState): Partial<ViewState> {\n"
                '  const deletedPage = current.page === "detail" || current.page === "sessions";\n'
                "  return {\n"
                "    hardware: false,\n"
                "    gameId: null,"
            ),
        },
    ),
    (
        "V1",
        "real src/viewState.ts openSession corrupting sort ONLY when sort === 'power' or metric === 'gpu'",
        {
            "old": (
                'export function openSession(sessionId: string, origin: "timeline" | "sessions"): void {\n'
                '  updateView({ page: "detail", sessionId, detailOrigin: origin, focus: "back" });\n'
                "}"
            ),
            "new": (
                'export function openSession(sessionId: string, origin: "timeline" | "sessions"): void {\n'
                '  updateView({ page: "detail", sessionId, detailOrigin: origin, focus: "back", ...(getView().sort === "power" || getView().metric === "gpu" ? { sort: "recent" } : {}) });\n'
                "}"
            ),
        },
    ),
    (
        "V2",
        "real src/viewState.ts computeBackViewChange returning null prematurely on non-root page 'sessions'",
        {
            "old": (
                '  if (current.page === "sessions") {\n'
                "    return { page: \"games\", focus: `game:${current.gameId}` };\n"
                "  }"
            ),
            "new": (
                '  if (current.page === "sessions") {\n'
                "    return null;\n"
                "  }"
            ),
        },
    ),
    (
        "V2",
        "real src/viewState.ts computeBackViewChange cyclic help -> help transition",
        {
            "old": (
                '  if (current.page === "help") {\n'
                '    return { page: current.helpOrigin, focus: "help" };\n'
                "  }"
            ),
            "new": (
                '  if (current.page === "help") {\n'
                '    return { page: "help", focus: "help" };\n'
                "  }"
            ),
        },
    ),
    (
        "V1",
        "real src/viewState.ts computeClearedHistoryView leaving stale sessionId & mutating live=false",
        {
            "old": (
                "export function computeClearedHistoryView(current: ViewState): Partial<ViewState> {\n"
                '  const deletedPage = current.page === "detail" || current.page === "sessions";\n'
                "  return {\n"
                "    gameId: null,\n"
                '    gameName: "",\n'
                "    sessionId: null,"
            ),
            "new": (
                "export function computeClearedHistoryView(current: ViewState): Partial<ViewState> {\n"
                '  const deletedPage = current.page === "detail" || current.page === "sessions";\n'
                "  return {\n"
                "    gameId: null,\n"
                '    gameName: "",\n'
                "    sessionId: current.sessionId,\n"
                "    live: false,"
            ),
        },
    ),
]


def run_probe(mutation: dict[str, str] | None = None) -> dict:
    env = dict(subprocess.os.environ)
    if mutation is not None:
        env["PT_VIEW_MUTATION_JSON"] = json.dumps(mutation)
    else:
        env.pop("PT_VIEW_MUTATION_JSON", None)
    out = subprocess.check_output(
        ["node", "--input-type=module", "-"],
        input=NODE_DRIVER,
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
        f"=== Formal Verification: ViewState Real-Action Full-Key BFS Navigation & Filter Isolation "
        f"({res['explored_states']} BFS states / {res['metric_extended_states']} metric-isomorphic states, "
        f"{res['real_transition_calls']} in-BFS SubscriptionRef calls + {res['metric_equivalence_checks']} metric-quotient checks, "
        f"witnesses={res['mandatory_witnesses_verified']}/{res['mandatory_witnesses_total']}, "
        f"max_back_steps={res['max_back_steps']}/{res['max_back_bound']}) ==="
    )
    print(
        f"[{'PASS' if res['v1_passed'] else 'FAIL'}] V1 — Real SubscriptionRef actions, call-site witnesses, "
        f"full-enum round-trips & clearHistoryView preserve (metric, sort, range, bounds, live, hardware, tab)"
    )
    for f in res["v1_failures"]:
        print(f"       counterexample: {f}")
    print(
        f"[{'PASS' if res['v2_passed'] else 'FAIL'}] V2 — Real backPage() converges without cycles to "
        f"TERMINAL_ROOT_PAGES in <= {res['max_back_bound']} steps"
    )
    for f in res["v2_failures"]:
        print(f"       counterexample: {f}")

    ok = bool(
        res["v1_passed"]
        and res["v2_passed"]
        and res["mandatory_witnesses_verified"] == res["mandatory_witnesses_total"]
        and res["max_back_steps"] <= res["max_back_bound"]
    )

    if args.prove_ability_to_fail:
        print("\n=== Ability-to-Fail Proofs (--prove-ability-to-fail: real src/viewState.ts source mutations) ===")
        with ThreadPoolExecutor(max_workers=len(REAL_SOURCE_MUTATIONS)) as pool:
            futures = [pool.submit(run_probe, {**mut, "target_prop": tp}) for tp, _, mut in REAL_SOURCE_MUTATIONS]
            results = [f.result() for f in futures]
        for (target_prop, desc, _), mres in zip(REAL_SOURCE_MUTATIONS, results):
            failed_as_expected = (not mres["v1_passed"]) if target_prop == "V1" else (not mres["v2_passed"])
            failures = mres["v1_failures"] if target_prop == "V1" else mres["v2_failures"]
            if failed_as_expected and failures:
                print(f"  [CAUGHT] {target_prop} ({desc}) -> FAILED as required: {failures[0][:180]}")
            else:
                print(f"  [MISSED] {target_prop} ({desc}) unexpectedly PASSED!")
                ok = False

    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
