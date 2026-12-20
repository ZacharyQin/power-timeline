import test from "node:test";
import assert from "node:assert/strict";
import {
  armHotReloadRouteHandoff,
  attachCompositionStateRequest,
  cancelHotReloadWatcher,
  consumeHotReloadRouteHandoff,
  exitPowerTimelineRoute,
  getCompositionStateStore,
  getMainSteamWindow,
  invalidateDeckyRouteCache,
  navigateToPowerTimeline,
  probeNativeCompat,
  replacePowerTimelineRoute,
  resolveNativeCompositionHook,
  resolveNavAudioFromHost,
} from "../src/nativeCompat.ts";

test("resolveNativeCompositionHook returns null safely when Decky v4 findModuleExport returns undefined", () => {
  assert.equal(resolveNativeCompositionHook(() => undefined), null);
  assert.equal(resolveNativeCompositionHook(undefined), null);
  assert.equal(
    resolveNativeCompositionHook(() => {
      throw new Error("resolver unavailable");
    }),
    null,
  );
});

test("resolveNativeCompositionHook matches legacy Decky v3 native hook", () => {
  function fakeNativeHook() {}
  fakeNativeHook.toString = () =>
    "function(e,t){r.useEffect(()=>{a.AddMinimumCompositionStateRequest(e,t);return()=>a.RemoveMinimumCompositionStateRequest(e,t)},[e,t])}";
  assert.equal(resolveNativeCompositionHook((pred) => (pred(fakeNativeHook) ? fakeNativeHook : undefined)), fakeNativeHook);
});

test("attachCompositionStateRequest uses Decky v4 CompositionStateStore and cleans up safely", () => {
  const calls = [];
  const store = {
    AddMinimumCompositionStateRequest(mode, source) {
      calls.push(["add", mode, source]);
    },
    RemoveMinimumCompositionStateRequest(mode, source) {
      calls.push(["remove", mode, source]);
    },
  };
  const router = {
    m_WindowStore: {
      GamepadUIMainWindowInstance: {
        CompositionStateStore: store,
      },
    },
  };
  assert.equal(getCompositionStateStore(router, {}), store);
  const cleanup = attachCompositionStateRequest(3, "Power Timeline", router, {});
  assert.equal(typeof cleanup, "function");
  assert.deepEqual(calls, [["add", 3, "Power Timeline"]]);
  cleanup();
  assert.deepEqual(calls, [
    ["add", 3, "Power Timeline"],
    ["remove", 3, "Power Timeline"],
  ]);
});

test("attachCompositionStateRequest no-ops cleanly when store is absent or throws", () => {
  assert.equal(attachCompositionStateRequest(3, "Power Timeline", {}, {}), undefined);
  const broken = {
    m_WindowStore: {
      GamepadUIMainWindowInstance: {
        m_CompositionStateStore: {
          AddMinimumCompositionStateRequest() {
            throw new Error("boom");
          },
          RemoveMinimumCompositionStateRequest() {},
        },
      },
    },
  };
  assert.equal(attachCompositionStateRequest(3, "Power Timeline", broken, {}), undefined);
});

test("resolveNavAudioFromHost resolves Decky v4 DFL.ESteamUISound without webpackChunksteamui", () => {
  const played = [];
  const host = {
    DFL: {
      Router: {
        m_GamepadUIAudioStore: {
          PlayNavSound(id) {
            played.push(id);
          },
        },
      },
      ESteamUISound: {
        SliderUp: 18,
        SliderDown: 19,
        ChangeTabs: 20,
        DefaultOk: 21,
      },
    },
  };
  const audio = resolveNavAudioFromHost(null, host);
  assert.ok(audio);
  assert.deepEqual(audio.ids, { up: 18, down: 19, decade: 20, confirm: 21 });
  audio.player.PlayNavSound(audio.ids.confirm);
  assert.deepEqual(played, [21]);
});

test("resolveNavAudioFromHost falls back to legacy webpackChunksteamui on Decky v3", () => {
  const played = [];
  const fakeChunk = {
    push(entry) {
      const fn = entry[2];
      fn({
        m: {
          1: function () {
            return "SliderUp=18 SliderDown=19 ChangeTabs=20 DefaultOk=21";
          },
        },
      });
    },
  };
  const host = {
    SteamUIStore: {
      m_GamepadUIAudioStore: {
        PlayNavSound(id) {
          played.push(id);
        },
      },
    },
    webpackChunksteamui: Object.assign([], fakeChunk),
  };
  // Use plain Array with overridden push so Array.isArray passes
  const arr = [];
  arr.push = fakeChunk.push;
  host.webpackChunksteamui = arr;
  const audio = resolveNavAudioFromHost(null, host);
  assert.ok(audio);
  assert.deepEqual(audio.ids, { up: 18, down: 19, decade: 20, confirm: 21 });
  audio.player.PlayNavSound(audio.ids.up);
  assert.deepEqual(played, [18]);
});

test("probeNativeCompat reports legacy, store, direct, and unavailable modes", () => {
  const unavailable = probeNativeCompat(undefined, null, {});
  assert.deepEqual(unavailable, { native_composition: "unavailable", nav_audio: "unavailable" });
  const storeHost = {
    m_WindowStore: {
      GamepadUIMainWindowInstance: {
        CompositionStateStore: {
          AddMinimumCompositionStateRequest() {},
          RemoveMinimumCompositionStateRequest() {},
        },
      },
    },
    m_GamepadUIAudioStore: { PlayNavSound() {} },
  };
  assert.deepEqual(probeNativeCompat(undefined, storeHost, {}), {
    native_composition: "store",
    nav_audio: "direct",
  });
});

function createFakeTimers() {
  let nextId = 1;
  let now = 1_000;
  const timers = new Map();
  return {
    now: () => now,
    advance(ms) {
      const target = now + ms;
      while (true) {
        let earliest = null;
        for (const [id, entry] of timers.entries()) {
          if (entry.at <= target && (!earliest || entry.at < earliest.at || (entry.at === earliest.at && id < earliest.id))) {
            earliest = { id, ...entry };
          }
        }
        if (!earliest) break;
        now = earliest.at;
        if (earliest.interval !== null) {
          const item = timers.get(earliest.id);
          if (item) item.at = now + earliest.interval;
        } else {
          timers.delete(earliest.id);
        }
        earliest.fn();
      }
      now = target;
    },
    setTimeout(fn, delay = 0) {
      const id = nextId++;
      timers.set(id, { fn, at: now + Math.max(0, delay), interval: null });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    setInterval(fn, delay = 0) {
      const id = nextId++;
      const step = Math.max(1, delay);
      timers.set(id, { fn, at: now + step, interval: step });
      return id;
    },
    clearInterval(id) {
      timers.delete(id);
    },
    pendingCount: () => timers.size,
  };
}

test("invalidateDeckyRouteCache pops only trailing Decky route array and notifies routerState", () => {
  let notified = 0;
  const host = {
    DeckyPluginLoader: {
      routerHook: {
        routes: [{ props: { path: "/library/home" } }, [{ props: { path: "/power-timeline" } }]],
        routerState: { notifyUpdate() { notified += 1; } },
      },
    },
  };
  assert.equal(invalidateDeckyRouteCache(host), true);
  assert.equal(host.DeckyPluginLoader.routerHook.routes.length, 1);
  assert.equal(notified, 1);
  // Second call sees only native non-array route object and leaves it intact
  assert.equal(invalidateDeckyRouteCache(host), false);
  assert.equal(host.DeckyPluginLoader.routerHook.routes.length, 1);
});

test("navigateToPowerTimeline avoids duplicate history push when already on /power-timeline", () => {
  const pushed = [];
  const main = {
    m_history: { location: { pathname: "/power-timeline" } },
    Navigate(path) { pushed.push(path); },
  };
  const host = { DFL: { Router: { WindowStore: { GamepadUIMainWindowInstance: main } } } };
  assert.equal(getMainSteamWindow(null, host), main);
  assert.equal(navigateToPowerTimeline("/power-timeline", (p) => pushed.push(p), null, host), "already-mounted");
  assert.deepEqual(pushed, []);

  main.m_history.location.pathname = "/library/home";
  assert.equal(navigateToPowerTimeline("/power-timeline", (p) => pushed.push(p), null, host), "navigated");
  assert.deepEqual(pushed, ["/power-timeline"]);
});

test("exitPowerTimelineRoute escapes duplicate /power-timeline history entries via backstack fallback", () => {
  const clock = createFakeTimers();
  const navCalls = [];
  const main = {
    m_history: { location: { pathname: "/power-timeline" } },
    m_arrBackstack: ["/library/home", "/library/app/2810696082", "/power-timeline"],
    Navigate(path, replace, skipIfMatch) {
      navCalls.push(["replace", path, replace, skipIfMatch]);
      this.m_history.location.pathname = path;
    },
  };
  const host = {
    DFL: { Router: { WindowStore: { GamepadUIMainWindowInstance: main } } },
    setTimeout: clock.setTimeout,
  };
  // Simulate NavigateBack landing on an older duplicate /power-timeline entry
  exitPowerTimelineRoute("/power-timeline", () => { navCalls.push(["back"]); }, null, null, host);
  assert.deepEqual(navCalls, [["back"]]);
  clock.advance(100);
  assert.deepEqual(navCalls, [
    ["back"],
    ["replace", "/library/app/2810696082", true, false],
  ]);
  assert.equal(main.m_history.location.pathname, "/library/app/2810696082");
});

test("hot-reload handoff preserves subpage across double inotify reload without calling NavigateBack", () => {
  const clock = createFakeTimers();
  const calls = [];
  const main = {
    m_history: { location: { pathname: "/power-timeline" } },
    m_arrBackstack: ["/library/home", "/power-timeline"],
    Navigate(path, replace, skipIfMatch) {
      calls.push(["navigate", path, replace, skipIfMatch]);
    },
    NavigateBack() {
      calls.push(["back"]);
    },
  };
  const host = {
    DFL: { Router: { WindowStore: { GamepadUIMainWindowInstance: main } } },
    DeckyPluginLoader: {
      hasPlugin: () => true,
      routerHook: {
        routes: [{ props: { path: "/library/home" } }, [{ props: { path: "/power-timeline" } }]],
        routerState: { _routes: new Map([["/power-timeline", {}]]), notifyUpdate() { calls.push(["notify"]); } },
      },
    },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
  };

  // 1. Old plugin dismounts while Settings full page is mounted
  const armed = armHotReloadRouteHandoff({
    routePath: "/power-timeline",
    page: "settings",
    fromQam: true,
    isMounted: true,
    fallbackNavigateBack: () => calls.push(["back"]),
    host,
    now: clock.now,
  });
  assert.equal(armed, true);
  assert.equal(calls.some((c) => c[0] === "back"), false);

  // 2. Load #1 starts, restores view, then gets interrupted 50ms later by Decky inotify Load #2!
  const restored1 = [];
  const cancel1 = consumeHotReloadRouteHandoff({
    routePath: "/power-timeline",
    onRestoreView: (v) => restored1.push(v),
    host,
    now: clock.now,
  });
  assert.deepEqual(restored1, [{ page: "settings", fromQam: true }]);
  clock.advance(50);

  // Load #1 dismounts before its 120ms timer fires
  cancel1();
  armHotReloadRouteHandoff({
    routePath: "/power-timeline",
    page: "timeline",
    fromQam: false,
    isMounted: false,
    host,
    now: clock.now,
  });

  // 3. Load #2 consumes preserved handoff and completes in-place replace
  host.DeckyPluginLoader.routerHook.routes.push([{ props: { path: "/power-timeline" } }]);
  const restored2 = [];
  consumeHotReloadRouteHandoff({
    routePath: "/power-timeline",
    onRestoreView: (v) => restored2.push(v),
    host,
    now: clock.now,
  });
  assert.deepEqual(restored2, [{ page: "settings", fromQam: true }]);
  clock.advance(250);
  assert.equal(calls.some((c) => c[0] === "back"), false);
  assert.ok(calls.some((c) => c[0] === "navigate" && c[1] === "/power-timeline" && c[2] === true));
  assert.equal(clock.pendingCount(), 0);
});

test("hot-reload watcher hot-swaps legacy target version (v0.6.2) in place and exits cleanly on real uninstall", () => {
  const clock = createFakeTimers();
  const calls = [];
  let loaded = false;
  const routeMap = new Map();
  const main = {
    m_history: { location: { pathname: "/power-timeline" } },
    m_arrBackstack: ["/library/home", "/power-timeline"],
    Navigate(path, replace, skipIfMatch) {
      calls.push(["navigate", path, replace, skipIfMatch]);
      this.m_history.location.pathname = path;
    },
    NavigateBack() {
      calls.push(["back"]);
      this.m_history.location.pathname = "/library/home";
    },
  };
  const host = {
    DFL: { Router: { WindowStore: { GamepadUIMainWindowInstance: main } } },
    DeckyPluginLoader: {
      hasPlugin: () => loaded,
      routerHook: {
        routes: [{ props: { path: "/library/home" } }, [{ props: { path: "/power-timeline" } }]],
        routerState: { _routes: routeMap, notifyUpdate() {} },
      },
    },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
  };

  // Case A: 0.6.1 -> legacy 0.6.2 (does not call consumeHotReloadRouteHandoff)
  armHotReloadRouteHandoff({
    routePath: "/power-timeline",
    page: "settings",
    fromQam: true,
    isMounted: true,
    host,
    now: clock.now,
    settleMs: 1_000,
    pollMs: 200,
  });
  clock.advance(600);
  loaded = true;
  routeMap.set("/power-timeline", {});
  clock.advance(400);
  // Simulate brief inotify second reload resetting settle window
  loaded = false;
  routeMap.delete("/power-timeline");
  clock.advance(200);
  loaded = true;
  routeMap.set("/power-timeline", {});
  host.DeckyPluginLoader.routerHook.routes.push([{ props: { path: "/power-timeline" } }]);
  clock.advance(1_400);
  assert.deepEqual(calls, [["navigate", "/power-timeline", true, false]]);

  // Case B: Genuine uninstall (plugin never reloads within TTL) -> exits cleanly to /library/home
  calls.length = 0;
  loaded = false;
  routeMap.delete("/power-timeline");
  armHotReloadRouteHandoff({
    routePath: "/power-timeline",
    page: "settings",
    fromQam: false,
    isMounted: true,
    host,
    now: clock.now,
    ttlMs: 3_000,
    pollMs: 500,
  });
  clock.advance(3_500);
  assert.equal(main.m_history.location.pathname, "/library/home");
  cancelHotReloadWatcher(host);
  assert.equal(clock.pendingCount(), 0);
});
