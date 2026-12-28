#!/usr/bin/env python3
"""Formal exhaustive explicit-state BFS verifier for src/viewState.ts navigation & filter isolation (V1-V2).

Bundles and executes the REAL TypeScript `src/viewState.ts` Effect `SubscriptionRef` state layer
(`viewRef`, `getView`, `updateView`, `openSession`, `openHelp`, `clearHistoryView`, `backPage`,
`computeUpdatedView`, `computeClearedHistoryView`, `computeBackViewChange`, `rangeBounds`) on EVERY
BFS transition and EVERY V1/V2 check under Node 22 — zero hand-written substitute reducers.

Covers every real production `viewState` call site across `src/` (and distinguishes global `ViewState`
from `TemperaturePage.tsx` component-local `probe` state, as well as UI-gated top-level back vs. pure
`viewState.ts` `backPage()` convergence):
1. Left navigation rail (`src/index.tsx:157-164, 231-242`), rendered on ALL pages (`destinations =
   ["timeline", "temperature", "games", "power", "gamepad", "settings"]`), setting
   `hardwareProbe: "overview"` ONLY when `dest === "temperature"` and preserving global `hardwareProbe`
   and `licenses` (`{ entry, document }`) across non-`temperature` / non-`licenses` destinations.
2. QAM deep-link `openPage` (`src/QamSummary.tsx:21-31`) for `"fan"` (`page: "temperature"`,
   `hardwareProbe: "fan"`, `fromQam: true`) and all 7 `DeepPage` routes, plus top-level QAM exit
   `updateView({ fromQam: false })` and right-pane cancel `updateView({ focus: "nav" })`
   (`src/index.tsx:125-144, 207-216`).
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
   - direct `openSession(sessionId, "sessions")` (`data-action="full-detail"`) from `games` AND `sessions`.
6. `SessionDetail` (`src/SessionDetail.tsx:205, 232`): `hardware` toggle and `detailCursors[sessionId]` scrub.
7. `LicensesPage` (`src/LicensesPage.tsx:462, 593, 615`): 3-level `settings -> licenses -> entry -> document`
   AND re-entering `licenses` from `settings` with preserved `{ entry, document }` after left-rail navigation.
8. Hot-reload route handoff restore entry (`src/index.tsx:292-296, 314-319`).
9. Global UI actions from EVERY reachable state: real `openHelp()`, real `clearHistoryView()`, and UI-gated
   `backPage()` (`!TOP_LEVEL_PAGES.has(page)` per `src/index.tsx:125-144, 207-216`), paired with V2a UI-back
   convergence (`-> TOP_LEVEL_PAGES` in `<= 4` steps) and V2b pure `viewState.ts` `backPage()` convergence
   (`-> PURE_BACK_TERMINAL_PAGES` in `<= 4` steps, including `games -> timeline`), plus 100% full-action
   cross-Metric transition isomorphism across all 4 `Metric` values (`system | process | cpu | gpu`) and
   explicit quotient bisimulation verification on every state-key collision.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]


def find_node() -> str:
    found = shutil.which("node")
    if found:
        return found
    for candidate in (
        Path.home() / ".local/share/mise/shims/node",
        Path("/usr/local/bin/node"),
        Path("/usr/bin/node"),
    ):
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    return "node"


NODE_DRIVER = r"""
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

const require = createRequire(path.resolve(process.cwd(), "package.json"));
const esbuild = require("esbuild");

const repoRoot = process.cwd();
const mutationJson = process.env.PT_VIEW_MUTATION_JSON || "";
const mutation = mutationJson ? JSON.parse(mutationJson) : null;

async function loadBundledViewState(bundledCode) {
  const dataUrl = `data:text/javascript;base64,${Buffer.from(bundledCode, "utf8").toString("base64")}`;
  return import(dataUrl);
}

const FIXED_NOW = 1_700_000_000;
const LIVE_REFRESH_NOW = FIXED_NOW + 300;
const MAX_BACK_STEPS = 4;

const RAIL_DESTINATIONS = ["timeline", "temperature", "games", "power", "gamepad", "settings"];
const QAM_DEEP_PAGES = ["timeline", "temperature", "games", "flow", "power", "gamepad", "settings", "fan"];
const TOP_LEVEL_PAGES = new Set(["timeline", "temperature", "games", "power", "flow", "gamepad", "settings"]);
const PURE_BACK_TERMINAL_PAGES = new Set(["timeline", "temperature", "power", "flow", "gamepad", "settings"]);

const ALL_LOCAL_PROBES = ["overview", "apu", "usbc", "fan"];
const ALL_RANGES = ["1d", "3d", "7d"];
const ALL_SORTS = ["recent", "energy", "power"];
const ALL_METRICS = ["system", "process", "cpu", "gpu"];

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
  return parts.join(">");
}

function stateKey(s, localProbe = null) {
  const dcVal = s.detailCursors["sess-42"] !== undefined ? String(s.detailCursors["sess-42"]) : "-";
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
    `lic=${s.licenses.entry ?? "-"}:${s.licenses.document ?? "-"}`,
    `game=${s.gameId ?? "-"}:${s.gameName || "-"}`,
    `sess=${s.sessionId ?? "-"}`,
    `cur=${s.cursor ?? "-"}`,
    `ev=${evKey}`,
    `dc=${dcVal}`,
    `off=${s.gamesOffset},${s.sessionsOffset}`,
  ].join("|");
}

function viewOnlyKey(s) {
  return stateKey(s, syncLocalProbe(s, null, null));
}

function sameEvent(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.kind === b.kind &&
    a.timestamp === b.timestamp &&
    a.end === b.end &&
    a.label === b.label &&
    (a.game_id ?? null) === (b.game_id ?? null) &&
    (a.session_id ?? null) === (b.session_id ?? null)
  );
}

function samePreservedContext(a, b, ignoreLicenses = false) {
  return (
    a.metric === b.metric &&
    a.sort === b.sort &&
    a.range === b.range &&
    a.bounds.start === b.bounds.start &&
    a.bounds.end === b.bounds.end &&
    a.live === b.live &&
    a.cursor === b.cursor &&
    sameEvent(a.event, b.event) &&
    a.hardware === b.hardware &&
    a.hardwareProbe === b.hardwareProbe &&
    a.fromQam === b.fromQam &&
    a.gameId === b.gameId &&
    a.gameName === b.gameName &&
    a.gamesOffset === b.gamesOffset &&
    a.sessionsOffset === b.sessionsOffset &&
    (ignoreLicenses || (a.licenses.entry === b.licenses.entry && a.licenses.document === b.licenses.document)) &&
    deriveGlobalNavTab(a) === deriveGlobalNavTab(b)
  );
}

function makeHarness(vs) {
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
    if (SubscriptionRef.getUnsafe(viewRef) !== state) {
      Effect.runSync(SubscriptionRef.set(viewRef, state));
    }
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

  const initByMetric = {};
  for (const m of ALL_METRICS) {
    initByMetric[m] = runRealUpdateView(
      { ...createInitialViewState(), metric: m },
      { bounds: rangeBounds("1d", FIXED_NOW) },
    );
  }

  // Unified complete production action generator over ViewState `cur`:
  // Every single UI-reachable ViewState action PLUS pure `backPage` is enumerated here so BFS,
  // quotient bisimulation checks, and V1e cross-Metric commutation checks share 100% action coverage!
  function executeAllViewActions(cur) {
    const out = [];

    // 1) Left navigation rail (`src/index.tsx:231-242`)
    for (const dest of RAIL_DESTINATIONS) {
      if (dest !== cur.page) {
        out.push({
          id: `rail:${dest}`,
          inUiBfs: true,
          isHotReload: false,
          next: runRealUpdateView(cur, {
            page: dest,
            ...(dest === "temperature" ? { hardwareProbe: "overview" } : {}),
            focus: "content",
          }),
        });
      }
    }

    // 2) QAM `openPage` deep links (`src/QamSummary.tsx:21-31`), top-level QAM exit (`src/index.tsx:137`), & right-pane cancel (`src/index.tsx:212`)
    if (!cur.fromQam && TOP_LEVEL_PAGES.has(cur.page)) {
      for (const deep of QAM_DEEP_PAGES) {
        if (deep === "fan") {
          out.push({
            id: "qam:fan",
            inUiBfs: true,
            isHotReload: false,
            next: runRealUpdateView(cur, {
              page: "temperature",
              hardwareProbe: "fan",
              focus: "nav",
              fromQam: true,
            }),
          });
        } else {
          out.push({
            id: `qam:${deep}`,
            inUiBfs: true,
            isHotReload: false,
            next: runRealUpdateView(cur, {
              page: deep,
              ...(deep === "temperature" ? { hardwareProbe: "overview" } : {}),
              focus: "nav",
              fromQam: true,
            }),
          });
        }
      }
    }
    if (cur.fromQam && TOP_LEVEL_PAGES.has(cur.page)) {
      out.push({
        id: "qam:exitTopLevel",
        inUiBfs: true,
        isHotReload: false,
        next: runRealUpdateView(cur, { fromQam: false }),
      });
    }
    if (TOP_LEVEL_PAGES.has(cur.page)) {
      out.push({
        id: "ui:leaveRightFocusNav",
        inUiBfs: true,
        isHotReload: false,
        next: runRealUpdateView(cur, { focus: "nav" }),
      });
    }

    // 4) `BatteryTimeline.tsx` real transitions (`cur.page === "timeline"`) across ALL ranges (`1d | 3d | 7d`)
    if (cur.page === "timeline") {
      const liveBounds = rangeBounds(cur.range, LIVE_REFRESH_NOW);
      if (cur.live && (cur.bounds.start !== liveBounds.start || cur.bounds.end !== liveBounds.end)) {
        out.push({
          id: "timeline:liveBoundsRefresh",
          inUiBfs: true,
          isHotReload: false,
          next: runRealUpdateView(cur, { bounds: liveBounds }),
        });
      }
      for (const r of ALL_RANGES) {
        out.push({
          id: `timeline:range:${r}`,
          inUiBfs: true,
          isHotReload: false,
          next: runRealUpdateView(cur, {
            range: r,
            bounds: rangeBounds(r, FIXED_NOW),
            live: true,
            cursor: null,
            event: null,
            focus: "range",
          }),
        });
      }
      out.push({
        id: "timeline:toggleHardware",
        inUiBfs: true,
        isHotReload: false,
        next: runRealUpdateView(cur, { hardware: !cur.hardware }),
      });
      if (cur.cursor !== FIXED_NOW - 600 || cur.live) {
        out.push({
          id: "timeline:scrubCursor",
          inUiBfs: true,
          isHotReload: false,
          next: runRealUpdateView(cur, {
            cursor: FIXED_NOW - 600,
            live: false,
            focus: "cursor",
          }),
        });
      }
      for (const ev of TIMELINE_EVENTS) {
        if (!cur.event || cur.event.kind !== ev.kind || cur.cursor !== ev.timestamp || cur.live) {
          out.push({
            id: `timeline:event:${ev.kind}`,
            inUiBfs: true,
            isHotReload: false,
            next: runRealUpdateView(cur, {
              event: ev,
              cursor: ev.timestamp,
              live: false,
              focus: "event",
            }),
          });
        }
      }
      out.push({
        id: "timeline:openSession",
        inUiBfs: true,
        isHotReload: false,
        next: runRealOpenSession(cur, "sess-42", "timeline"),
      });
    }

    // 5) `GameHistory.tsx` real transitions (`cur.page === "games" || cur.page === "sessions"`) across ALL sorts (`recent | energy | power`)
    if (cur.page === "games" || cur.page === "sessions") {
      for (const srt of ALL_SORTS) {
        if (srt !== cur.sort || cur.gamesOffset !== 0) {
          out.push({
            id: `games:sort:${srt}`,
            inUiBfs: true,
            isHotReload: false,
            next: runRealUpdateView(cur, { sort: srt, gamesOffset: 0 }),
          });
        }
      }
      if (cur.gameId !== "app:620" || cur.gameName !== "Portal 2") {
        out.push({
          id: "games:selectGame",
          inUiBfs: true,
          isHotReload: false,
          next: runRealUpdateView(cur, {
            gameId: "app:620",
            gameName: "Portal 2",
            focus: "game:app:620",
          }),
        });
      }
      out.push({
        id: "games:openSession",
        inUiBfs: true,
        isHotReload: false,
        next: runRealOpenSession(cur, "sess-42", "sessions"),
      });
    }

    // 6) `SessionDetail.tsx` real transitions (`cur.page === "detail"`)
    if (cur.page === "detail") {
      out.push({
        id: "detail:toggleHardware",
        inUiBfs: true,
        isHotReload: false,
        next: runRealUpdateView(cur, { hardware: !cur.hardware }),
      });
      if (cur.sessionId && cur.detailCursors[cur.sessionId] === undefined) {
        out.push({
          id: "detail:scrubDetailCursor",
          inUiBfs: true,
          isHotReload: false,
          next: runRealUpdateView(cur, {
            detailCursors: { ...cur.detailCursors, [cur.sessionId]: FIXED_NOW - 120 },
          }),
        });
      }
    }

    // 7) `LicensesPage.tsx` 3-level drill-down & re-entry from `settings` preserving `{ entry, document }` (`src/LicensesPage.tsx:462, 593, 615`)
    if (cur.page === "settings") {
      out.push({
        id: "settings:openLicenses",
        inUiBfs: true,
        isHotReload: false,
        next: runRealUpdateView(cur, {
          page: "licenses",
          focus: cur.focusByPage.licenses,
        }),
      });
    }
    if (cur.page === "licenses") {
      if (cur.licenses.entry === null) {
        out.push({
          id: "licenses:selectEntry",
          inUiBfs: true,
          isHotReload: false,
          next: runRealUpdateView(cur, {
            licenses: { entry: "project", document: null },
            focus: "license-document-0",
          }),
        });
      } else if (cur.licenses.document === null) {
        out.push({
          id: "licenses:selectDocument",
          inUiBfs: true,
          isHotReload: false,
          next: runRealUpdateView(cur, {
            licenses: { ...cur.licenses, document: 0 },
            focus: "license-paragraph-0",
          }),
        });
      }
    }

    // 8) Hot-reload route handoff restore (`src/index.tsx:292-296, 314-319`)
    out.push({
      id: "app:hotReloadRestore",
      inUiBfs: true,
      isHotReload: true,
      next: runRealUpdateView(initByMetric[cur.metric], {
        page: cur.page,
        fromQam: cur.fromQam,
        focus: "content",
      }),
    });

    // 9) Global actions: `openHelp()`, `clearHistoryView()`, UI-gated `backPage()` (`!TOP_LEVEL_PAGES.has(cur.page)`), AND pure `viewState.ts` `backPage()`
    if (cur.page !== "help") {
      out.push({
        id: "global:openHelp",
        inUiBfs: true,
        isHotReload: false,
        next: runRealOpenHelp(cur),
      });
    }
    out.push({
      id: "global:clearHistoryView",
      inUiBfs: true,
      isHotReload: false,
      next: runRealClearHistoryView(cur),
    });
    const backRes = runRealBackPage(cur);
    const uiCallsBackPage = !TOP_LEVEL_PAGES.has(cur.page);
    out.push({
      id: uiCallsBackPage ? "global:uiAndPureBackPage" : "pure:backPageFromTopLevel",
      inUiBfs: uiCallsBackPage,
      isHotReload: false,
      isBack: true,
      next: backRes,
    });

    return out;
  }

  return {
    createInitialViewState,
    computeUpdatedView,
    computeBackViewChange,
    computeClearedHistoryView,
    rangeBounds,
    runRealUpdateView,
    runRealOpenSession,
    runRealOpenHelp,
    runRealClearHistoryView,
    runRealBackPage,
    initByMetric,
    executeAllViewActions,
  };
}

if (!isMainThread) {
  const { bundledCode, slice, fastFailProp } = workerData;
  const vs = await loadBundledViewState(bundledCode);
  const h = makeHarness(vs);
  let checks = 0;
  const v1Errs = [];
  const v2Errs = [];

  for (let idx = 0; idx < slice.length; idx++) {
    if (fastFailProp === "V1" && v1Errs.length > 0) break;
    if (fastFailProp === "V2" && v2Errs.length > 0) break;
    const s = slice[idx];
    const baseActs = h.executeAllViewActions(s);
    const baseVks = baseActs.map((a) => (a.next === null ? null : viewOnlyKey(a.next)));

    for (const m of ALL_METRICS) {
      if (m === s.metric) continue;
      if (fastFailProp === "V1" && v1Errs.length > 0) break;
      if (fastFailProp === "V2" && v2Errs.length > 0) break;
      const sm = { ...s, metric: m };
      const mutActs = h.executeAllViewActions(sm);
      if (mutActs.length !== baseActs.length) {
        v1Errs.push(`Metric quotient action-set size mismatch for metric="${m}" at ${viewOnlyKey(s)}`);
        break;
      }
      for (let i = 0; i < baseActs.length; i++) {
        checks += 1;
        const bVk = baseVks[i];
        const aMut = mutActs[i];
        if ((bVk === null) !== (aMut.next === null)) {
          const dst = baseActs[i].isBack ? v2Errs : v1Errs;
          dst.push(`Metric quotient nullity mismatch on ${baseActs[i].id} for metric="${m}" at ${viewOnlyKey(s)}`);
        } else if (bVk !== null) {
          const expKey = bVk.replace("|metric=system|", `|metric=${m}|`);
          const gotKey = viewOnlyKey(aMut.next);
          if (aMut.next.metric !== m || expKey !== gotKey) {
            const dst = baseActs[i].isBack ? v2Errs : v1Errs;
            dst.push(`Metric quotient broken on ${baseActs[i].id} for metric="${m}" at ${viewOnlyKey(s)}: got ${gotKey}, expected ${expKey}`);
          }
        }
      }
    }
  }
  parentPort.postMessage({ checks, v1Errs: v1Errs.slice(0, 5), v2Errs: v2Errs.slice(0, 5) });
  process.exit(0);
}

const viewStatePath = path.resolve(repoRoot, "src/viewState.ts");
let viewStateSource = fs.readFileSync(viewStatePath, "utf8");
if (mutation) {
  if (!viewStateSource.includes(mutation.old)) {
    throw new Error(`Mutation anchor not found in src/viewState.ts: ${mutation.old}`);
  }
  viewStateSource = viewStateSource.replace(mutation.old, mutation.new);
}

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
const bundledCode = buildResult.outputFiles[0].text;
const vs = await loadBundledViewState(bundledCode);
const h = makeHarness(vs);

const v1Failures = [];
const v2Failures = [];
const fastFailProp = mutation ? mutation.target_prop : "";
const needV1 = !fastFailProp || fastFailProp === "V1";
const needV2 = !fastFailProp || fastFailProp === "V2";

const init = h.initByMetric.system;
const queue = [];
const visitedKeys = new Set();
const uniqueViews = [];
const uniqueVkToFirst = new Map();
const expandedVk = new Set();
const verifiedBisimPairs = new Set();
let quotientBisimChecks = 0;

function enqueue(prevNode, nextVs, explicitLocalProbe = undefined) {
  const lp =
    explicitLocalProbe !== undefined
      ? explicitLocalProbe
      : syncLocalProbe(nextVs, prevNode ? prevNode.vs : null, prevNode ? prevNode.lp : null);
  const k = stateKey(nextVs, lp);
  if (!visitedKeys.has(k)) {
    visitedKeys.add(k);
    queue.push({ vs: nextVs, lp });
    const vk = viewOnlyKey(nextVs);
    if (!uniqueVkToFirst.has(vk)) {
      uniqueVkToFirst.set(vk, nextVs);
      uniqueViews.push(nextVs);
    }
  } else if (needV1) {
    const vk = viewOnlyKey(nextVs);
    const ex = uniqueVkToFirst.get(vk);
    if (
      ex &&
      (ex.helpOrigin !== nextVs.helpOrigin ||
        ex.detailOrigin !== nextVs.detailOrigin ||
        ex.focus !== nextVs.focus)
    ) {
      const pairSig = [
        ex.page,
        ex.fromQam ? 1 : 0,
        ex.hardwareProbe,
        lp ?? "-",
        ex.licenses.entry ?? "-",
        ex.licenses.document ?? "-",
        `${ex.helpOrigin}:${ex.detailOrigin}:${ex.focus}`,
        `${nextVs.helpOrigin}:${nextVs.detailOrigin}:${nextVs.focus}`,
      ].join("|");
      if (!verifiedBisimPairs.has(pairSig)) {
        verifiedBisimPairs.add(pairSig);
        quotientBisimChecks += 1;
        const a1 = h.executeAllViewActions(ex);
        const a2 = h.executeAllViewActions(nextVs);
        if (a1.length !== a2.length) {
          v1Failures.push(`Quotient bisimulation broken (action count) on merged key ${k}`);
        } else {
          for (let i = 0; i < a1.length; i++) {
            const k1 = a1[i].next ? stateKey(a1[i].next, syncLocalProbe(a1[i].next, ex, lp)) : "null";
            const k2 = a2[i].next ? stateKey(a2[i].next, syncLocalProbe(a2[i].next, nextVs, lp)) : "null";
            if (k1 !== k2) {
              v1Failures.push(`Quotient bisimulation broken on action ${a1[i].id} at merged key ${k}: ${k1} vs ${k2}`);
              break;
            }
          }
        }
      }
    }
  }
}

function verifySingleViewProperties(s, vk) {
  // V1a: REAL `openHelp()` -> REAL `backPage()` round-trip
  if (needV1 && s.page !== "help") {
    const inHelp = h.runRealOpenHelp(s);
    const pureHelp = h.computeUpdatedView(s, { page: "help", helpOrigin: s.page, focus: "back" });
    if (viewOnlyKey(inHelp) !== viewOnlyKey(pureHelp)) {
      v1Failures.push(`openHelp() diverged from computeUpdatedView on ${vk}: ${viewOnlyKey(inHelp)} vs ${viewOnlyKey(pureHelp)}`);
    }
    const returned = h.runRealBackPage(inHelp);
    if (!returned || returned.page !== s.page || !samePreservedContext(s, returned)) {
      v1Failures.push(`openHelp() -> backPage() round-trip from ${vk} corrupted context -> ${returned ? viewOnlyKey(returned) : "null"}`);
    }
  }

  // V1b: REAL `openSession()` round-trip preserving cursor, event, filters & history
  if (needV1 && (s.page === "timeline" || s.page === "sessions")) {
    const origin = s.page;
    const inDetail = h.runRealOpenSession(s, "sess-42", origin);
    const back1 = h.runRealBackPage(inDetail);
    if (!back1 || back1.page !== s.page || !samePreservedContext(s, back1)) {
      v1Failures.push(`openSession("${origin}") -> backPage() from ${vk} corrupted cursor/event/context -> ${back1 ? viewOnlyKey(back1) : "null"}`);
    }
    const inDetailHelp = h.runRealOpenHelp(inDetail);
    const backDetail = h.runRealBackPage(inDetailHelp);
    const backOrigin = backDetail ? h.runRealBackPage(backDetail) : null;
    if (!backOrigin || backOrigin.page !== s.page || !samePreservedContext(s, backOrigin)) {
      v1Failures.push(`openSession("${origin}") -> openHelp() -> backPage()x2 from ${vk} corrupted cursor/event/context -> ${backOrigin ? viewOnlyKey(backOrigin) : "null"}`);
    }
  } else if (needV1 && s.page === "games") {
    const inDetail = h.runRealOpenSession(s, "sess-42", "sessions");
    const backSessions = h.runRealBackPage(inDetail);
    const backGames = backSessions ? h.runRealBackPage(backSessions) : null;
    if (
      !backSessions ||
      backSessions.page !== "sessions" ||
      !backGames ||
      backGames.page !== "games" ||
      !samePreservedContext(s, backGames)
    ) {
      v1Failures.push(`games -> openSession("sessions") -> backPage()x2 from ${vk} corrupted context -> ${backGames ? viewOnlyKey(backGames) : "null"}`);
    }
  }

  // V1c: REAL `LicensesPage.tsx:462` re-entry preserving `{ entry, document }` + 3-level unwind
  if (needV1 && s.page === "settings") {
    const lReenter = h.runRealUpdateView(s, { page: "licenses", focus: s.focusByPage.licenses });
    if (
      lReenter.page !== "licenses" ||
      lReenter.licenses.entry !== s.licenses.entry ||
      lReenter.licenses.document !== s.licenses.document ||
      !samePreservedContext(s, lReenter)
    ) {
      v1Failures.push(`settings -> licenses actual re-entry from ${vk} corrupted preserved licenses/context -> ${viewOnlyKey(lReenter)}`);
    }
    const lEntry =
      lReenter.licenses.entry === null
        ? h.runRealUpdateView(lReenter, { licenses: { entry: "project", document: null }, focus: "license-document-0" })
        : lReenter;
    const lDoc =
      lEntry.licenses.document === null
        ? h.runRealUpdateView(lEntry, { licenses: { ...lEntry.licenses, document: 0 }, focus: "license-paragraph-0" })
        : lEntry;
    const b1 = h.runRealBackPage(lDoc);
    const b2 = b1 ? h.runRealBackPage(b1) : null;
    const b3 = b2 ? h.runRealBackPage(b2) : null;
    if (
      !b3 ||
      b3.page !== "settings" ||
      b3.licenses.entry !== null ||
      b3.licenses.document !== null ||
      !samePreservedContext(s, b3, true)
    ) {
      v1Failures.push(`licenses 3-level unwind from ${vk} corrupted context -> ${b3 ? viewOnlyKey(b3) : "null"}`);
    }
  }

  // V1d: REAL `clearHistoryView()` purges deleted selections while preserving filters, hardware, licenses & tab
  if (needV1) {
    const cleared = h.runRealClearHistoryView(s);
    const pureCleared = h.computeUpdatedView(s, h.computeClearedHistoryView(s));
    if (viewOnlyKey(cleared) !== viewOnlyKey(pureCleared)) {
      v1Failures.push(`clearHistoryView() diverged from computeClearedHistoryView on ${vk}`);
    }
    const deletedRoute =
      s.page === "detail" ||
      s.page === "sessions" ||
      (s.page === "help" && (s.helpOrigin === "detail" || s.helpOrigin === "sessions"));
    const expectedSectionAfterClear = deletedRoute ? "games" : resolveSection(s);
    const lps = s.page === "temperature" || s.page === "flow" ? ALL_LOCAL_PROBES : [null];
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
      cleared.licenses.entry !== s.licenses.entry ||
      cleared.licenses.document !== s.licenses.document ||
      resolveSection(cleared) !== expectedSectionAfterClear
    ) {
      v1Failures.push(`clearHistoryView() from ${vk} left dangling state or mutated filters/hardware/licenses -> ${viewOnlyKey(cleared)}`);
    } else {
      for (const lp of lps) {
        const clearedLp = syncLocalProbe(cleared, s, lp);
        const expectedClearedTab = `${expectedSectionAfterClear}:${s.hardwareProbe}:${lp ?? "-"}:${s.hardware ? 1 : 0}`;
        if (clearedLp !== lp || deriveFullNavTab(cleared, clearedLp) !== expectedClearedTab) {
          v1Failures.push(`clearHistoryView() from ${stateKey(s, lp)} corrupted localProbe/tab -> ${stateKey(cleared, clearedLp)}`);
          break;
        }
      }
    }
  }

  // V2a (UI-gated back -> TOP_LEVEL_PAGES in <= 4 steps) & V2b (pure viewState.ts backPage() -> PURE_BACK_TERMINAL_PAGES in <= 4 steps)
  if (needV2) {
    {
      let cur = s;
      const seen = new Set([vk]);
      let steps = 0;
      let failed = false;
      while (!TOP_LEVEL_PAGES.has(cur.page)) {
        const nxt = h.runRealBackPage(cur);
        if (!nxt) break;
        steps += 1;
        const nvk = viewOnlyKey(nxt);
        if (seen.has(nvk) || steps > MAX_BACK_STEPS) {
          v2Failures.push(`UI back non-convergence from ${vk} after ${steps} step(s) (bound=${MAX_BACK_STEPS}) -> ${nvk}`);
          failed = true;
          break;
        }
        seen.add(nvk);
        cur = nxt;
      }
      if (!failed && !TOP_LEVEL_PAGES.has(cur.page)) {
        v2Failures.push(`UI back deadlocked on non-top-level page "${cur.page}" after ${steps} step(s) from ${vk}`);
      }
      if (steps > maxUiBackSteps) maxUiBackSteps = steps;
    }
    {
      let cur = s;
      const seen = new Set([vk]);
      let steps = 0;
      let failed = false;
      while (true) {
        const pureChange = h.computeBackViewChange(cur);
        const nxt = h.runRealBackPage(cur);
        if ((pureChange === null) !== (nxt === null)) {
          v2Failures.push(`backPage() nullity diverged from computeBackViewChange on ${viewOnlyKey(cur)}`);
          failed = true;
          break;
        }
        if (!nxt) break;
        steps += 1;
        const nvk = viewOnlyKey(nxt);
        if (seen.has(nvk) || steps > MAX_BACK_STEPS) {
          v2Failures.push(`pure backPage() non-convergence from ${vk} after ${steps} step(s) (bound=${MAX_BACK_STEPS}) -> ${nvk}`);
          failed = true;
          break;
        }
        seen.add(nvk);
        cur = nxt;
      }
      if (!failed && !PURE_BACK_TERMINAL_PAGES.has(cur.page)) {
        v2Failures.push(
          `pure backPage() deadlocked on non-root page "${cur.page}" after ${steps} step(s) from ${vk} (allowed roots: ${Array.from(PURE_BACK_TERMINAL_PAGES).join(", ")})`,
        );
      }
      if (steps > maxPureBackSteps) maxPureBackSteps = steps;
    }
  }
}

let maxUiBackSteps = 0;
let maxPureBackSteps = 0;

enqueue(null, init, null);

let head = 0;
let realTransitionCalls = 0;

while (head < queue.length) {
  if (fastFailProp === "V1" && v1Failures.length > 0) break;
  if (fastFailProp === "V2" && v2Failures.length > 0) break;

  const curNode = queue[head++];
  const cur = curNode.vs;

  if (cur.page === "temperature" || cur.page === "flow") {
    for (const probe of ALL_LOCAL_PROBES) {
      if (probe !== curNode.lp) {
        enqueue(curNode, cur, probe);
      }
    }
  }

  const vk = viewOnlyKey(cur);
  if (!expandedVk.has(vk)) {
    expandedVk.add(vk);
    const acts = h.executeAllViewActions(cur);
    realTransitionCalls += acts.length;
    for (const act of acts) {
      if (act.inUiBfs && act.next !== null) {
        if (act.isHotReload) {
          enqueue(null, act.next, undefined);
        } else {
          enqueue(curNode, act.next);
        }
      }
    }
    verifySingleViewProperties(cur, vk);
    if (fastFailProp && v1Failures.length === 0 && v2Failures.length === 0) {
      const baseVks = acts.map((a) => (a.next === null ? null : viewOnlyKey(a.next)));
      for (const m of ALL_METRICS) {
        if (m === cur.metric) continue;
        const mutActs = h.executeAllViewActions({ ...cur, metric: m });
        if (mutActs.length !== acts.length) {
          v1Failures.push(`Metric quotient action-set size mismatch for metric="${m}" at ${vk}`);
          break;
        }
        for (let i = 0; i < acts.length; i++) {
          const bVk = baseVks[i];
          const aMut = mutActs[i];
          if ((bVk === null) !== (aMut.next === null)) {
            (acts[i].isBack ? v2Failures : v1Failures).push(
              `Metric quotient nullity mismatch on ${acts[i].id} for metric="${m}" at ${vk}`,
            );
            break;
          } else if (bVk !== null) {
            const expKey = bVk.replace("|metric=system|", `|metric=${m}|`);
            const gotKey = viewOnlyKey(aMut.next);
            if (aMut.next.metric !== m || expKey !== gotKey) {
              (acts[i].isBack ? v2Failures : v1Failures).push(
                `Metric quotient broken on ${acts[i].id} for metric="${m}" at ${vk}: got ${gotKey}, expected ${expKey}`,
              );
              break;
            }
          }
        }
        if (v1Failures.length > 0 || v2Failures.length > 0) break;
      }
    }
  }
}

if (!fastFailProp || (fastFailProp === "V1" && v1Failures.length === 0)) {
  const initBoundsStr = `${init.bounds.start}..${init.bounds.end}`;
  const bounds7d = h.rangeBounds("7d", FIXED_NOW);
  const bounds7dStr = `${bounds7d.start}..${bounds7d.end}`;
  var mandatoryWitnessChecks = [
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
    {
      name: "Settings left-rail return & Licenses re-entry preserving open document { entry: 'project', document: 0 }",
      pred: (n) =>
        n.vs.page === "settings" &&
        n.vs.licenses.entry === "project" &&
        n.vs.licenses.document === 0,
    },
  ];
} else {
  var mandatoryWitnessChecks = [];
}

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

let metricEquivalenceChecks = 0;
const shouldRunMetricIso =
  (needV1 && v1Failures.length === 0) || (needV2 && v2Failures.length === 0);

if (shouldRunMetricIso) {
  const workerCount = mutation ? 2 : Math.min(8, Math.max(2, os.cpus().length));
  const chunkSize = Math.ceil(uniqueViews.length / workerCount);
  const workerPromises = [];
  const selfScriptUrl = new URL(import.meta.url);

  for (let w = 0; w < workerCount; w++) {
    const slice = uniqueViews.slice(w * chunkSize, (w + 1) * chunkSize);
    if (slice.length === 0) continue;
    workerPromises.push(
      new Promise((resolve, reject) => {
        const worker = new Worker(selfScriptUrl, {
          workerData: { bundledCode, slice, fastFailProp },
        });
        worker.on("message", resolve);
        worker.on("error", reject);
        worker.on("exit", (code) => {
          if (code !== 0) reject(new Error(`V1e worker exited with code ${code}`));
        });
      }),
    );
  }
  const workerResults = await Promise.all(workerPromises);
  for (const wr of workerResults) {
    metricEquivalenceChecks += wr.checks;
    v1Failures.push(...wr.v1Errs);
    v2Failures.push(...wr.v2Errs);
  }
}

console.log(
  JSON.stringify({
    explored_states: queue.length,
    unique_view_states: uniqueViews.length,
    metric_isomorphic_states: queue.length * ALL_METRICS.length,
    real_transition_calls: realTransitionCalls,
    metric_equivalence_checks: metricEquivalenceChecks,
    quotient_bisim_checks: quotientBisimChecks,
    mandatory_witnesses_verified: mandatoryWitnessChecks.length - missingWitnesses.length,
    mandatory_witnesses_total: mandatoryWitnessChecks.length,
    max_ui_back_steps: maxUiBackSteps,
    max_pure_back_steps: maxPureBackSteps,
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
                '    return { page: "games", focus: `game:${current.gameId}` };\n'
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
    (
        "V1",
        "real src/viewState.ts C3-07A computeUpdatedView corrupting sort='power' to 'recent' ONLY when current.metric === 'gpu'",
        {
            "old": (
                "  return {\n"
                "    ...current,\n"
                "    ...change,"
            ),
            "new": (
                "  return {\n"
                "    ...current,\n"
                "    ...change,\n"
                '    ...(current.metric === "gpu" && change.sort === "power" ? { sort: "recent" } : {}),'
            ),
        },
    ),
    (
        "V1",
        "real src/viewState.ts C3-07B computeUpdatedView corrupting sort to 'energy' ONLY when re-entering licenses from settings with open document",
        {
            "old": (
                "  return {\n"
                "    ...current,\n"
                "    ...change,"
            ),
            "new": (
                "  return {\n"
                "    ...current,\n"
                "    ...change,\n"
                '    ...(current.page === "settings" && change.page === "licenses" && current.licenses.document !== null ? { sort: "energy" } : {}),'
            ),
        },
    ),
    (
        "V1",
        "real src/viewState.ts C3-07C openSession wiping timeline cursor=null and event=null",
        {
            "old": (
                'export function openSession(sessionId: string, origin: "timeline" | "sessions"): void {\n'
                '  updateView({ page: "detail", sessionId, detailOrigin: origin, focus: "back" });\n'
                "}"
            ),
            "new": (
                'export function openSession(sessionId: string, origin: "timeline" | "sessions"): void {\n'
                '  updateView({ page: "detail", sessionId, detailOrigin: origin, focus: "back", cursor: null, event: null });\n'
                "}"
            ),
        },
    ),
    (
        "V2",
        "real src/viewState.ts C3-07D computeBackViewChange dropping pure games -> timeline branch (caught by V2b pure backPage convergence)",
        {
            "old": (
                '  if (current.page === "games") {\n'
                '    return { page: "timeline", focus: "games" };\n'
                "  }"
            ),
            "new": (
                '  if (current.page === "games") {\n'
                "    return null;\n"
                "  }"
            ),
        },
    ),
]


def run_probe(driver_file: Path, mutation: dict[str, str] | None = None) -> dict:
    env = dict(os.environ)
    if mutation is not None:
        env["PT_VIEW_MUTATION_JSON"] = json.dumps(mutation)
    else:
        env.pop("PT_VIEW_MUTATION_JSON", None)
    out = subprocess.check_output(
        [find_node(), str(driver_file)],
        cwd=REPO_ROOT,
        env=env,
        text=True,
    )
    return json.loads(out.strip().splitlines()[-1])


def main() -> int:
    import tempfile

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prove-ability-to-fail", action="store_true")
    args = parser.parse_args()

    with tempfile.TemporaryDirectory(prefix="pt_view_bfs_") as td:
        driver_file = Path(td) / "view_bfs_driver.mjs"
        driver_file.write_text(NODE_DRIVER, encoding="utf-8")

        res = run_probe(driver_file)
        print(
            f"=== Formal Verification: ViewState Full-Action BFS, Unmerged Licenses History & Cross-Metric Bisimulation "
            f"({res['explored_states']} UI-reachable BFS states [{res['unique_view_states']} distinct ViewStates] / "
            f"{res['metric_isomorphic_states']} full-action metric-bisimilar states, "
            f"{res['real_transition_calls']} in-BFS SubscriptionRef calls + {res['metric_equivalence_checks']} full-action cross-metric checks + "
            f"{res['quotient_bisim_checks']} quotient bisimulation checks, "
            f"witnesses={res['mandatory_witnesses_verified']}/{res['mandatory_witnesses_total']}, "
            f"ui_back_steps={res['max_ui_back_steps']}/{res['max_back_bound']}, "
            f"pure_back_steps={res['max_pure_back_steps']}/{res['max_back_bound']}) ==="
        )
        print(
            f"[{'PASS' if res['v1_passed'] else 'FAIL'}] V1 — Real SubscriptionRef full-action cross-metric isomorphism, "
            f"quotient bisimulation, licenses document re-entry, cursor/event round-trip preservation & clearHistoryView safety"
        )
        for f in res["v1_failures"]:
            print(f"       counterexample: {f}")
        print(
            f"[{'PASS' if res['v2_passed'] else 'FAIL'}] V2 — Bounded cycle-free convergence for BOTH UI-gated back "
            f"(-> TOP_LEVEL_PAGES in <= {res['max_back_bound']} steps) and pure viewState.ts backPage() (-> PURE_BACK_TERMINAL_PAGES in <= {res['max_back_bound']} steps)"
        )
        for f in res["v2_failures"]:
            print(f"       counterexample: {f}")

        ok = bool(
            res["v1_passed"]
            and res["v2_passed"]
            and res["mandatory_witnesses_verified"] == res["mandatory_witnesses_total"]
            and res["max_ui_back_steps"] <= res["max_back_bound"]
            and res["max_pure_back_steps"] <= res["max_back_bound"]
        )

        if args.prove_ability_to_fail:
            print("\n=== Ability-to-Fail Proofs (--prove-ability-to-fail: 11 real src/viewState.ts source mutations) ===")
            with ThreadPoolExecutor(max_workers=min(5, len(REAL_SOURCE_MUTATIONS))) as pool:
                futures = [
                    pool.submit(run_probe, driver_file, {**mut, "target_prop": tp})
                    for tp, _, mut in REAL_SOURCE_MUTATIONS
                ]
                results = [f.result() for f in futures]
            for (target_prop, desc, _), mres in zip(REAL_SOURCE_MUTATIONS, results):
                failed_as_expected = (not mres["v1_passed"]) if target_prop == "V1" else (not mres["v2_passed"])
                failures = mres["v1_failures"] if target_prop == "V1" else mres["v2_failures"]
                if failed_as_expected and failures:
                    print(f"  [CAUGHT] {target_prop} ({desc}) -> FAILED as required: {failures[0][:190]}")
                else:
                    print(f"  [MISSED] {target_prop} ({desc}) unexpectedly PASSED!")
                    ok = False

    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
