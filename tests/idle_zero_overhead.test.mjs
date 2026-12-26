import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import React from 'react';
import { Effect, Layer } from 'effect';
import { importSource } from './helpers/import_source.mjs';

const root = resolve(import.meta.dirname, '..');
async function importCombinedGameIconAndData() {
  const out = resolve(root, 'test-results/unit-build/combined_game_icon_data.mjs');
  await mkdir(resolve(root, 'test-results/unit-build'), { recursive: true });
  await build({
    stdin: {
      contents: `
        export { GameIcon } from './src/GameIcon.tsx';
        export { invalidateQueries, readQueryCache, writeQueryCache, getQueryVersion, primeQuery, useQuery, useDocumentVisible } from './src/data.ts';
      `,
      resolveDir: root,
      loader: 'ts',
    },
    outfile: out,
    bundle: true,
    platform: 'node',
    format: 'esm',
    jsx: 'automatic',
    sourcemap: 'inline',
    external: ['react', 'react-dom/client', 'react-icons/fa', 'effect'],
    alias: {
      '@decky/api': resolve(root, 'tests/browser/decky-api.ts'),
      '@decky/ui': resolve(root, 'tests/browser/decky-ui.tsx'),
    },
  });
  return import(pathToFileURL(out).href);
}

const dataAndIcon = await importCombinedGameIconAndData();
const effectRuntime = await importSource('effectRuntime.ts');
const storageBridge = await importSource('storageBridge.ts');
const sailing = await importSource('sailing.ts');

const turn = () => new Promise((resolve) => setImmediate(resolve));

// Minimal synchronous React 19 hook harness for testing custom hooks & components in Node without jsdom.
function mountHookComponent(renderFn) {
  const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  let hooks = [];
  let cursor = 0;
  let renders = 0;
  let unmounted = false;
  let lastResult;
  let currentProps;
  const pendingEffects = [];
  const storeCleanups = new Map();

  function depsChanged(prev, next) {
    if (!prev || !next || prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  }

  const dispatcher = {
    useRef(initial) {
      const idx = cursor++;
      if (!(idx in hooks)) hooks[idx] = { current: initial };
      return hooks[idx];
    },
    useState(initial) {
      const idx = cursor++;
      if (!(idx in hooks)) {
        hooks[idx] = typeof initial === 'function' ? initial() : initial;
      }
      const setState = (next) => {
        if (unmounted) return;
        const value = typeof next === 'function' ? next(hooks[idx]) : next;
        if (!Object.is(hooks[idx], value)) {
          hooks[idx] = value;
          render(currentProps);
        }
      };
      return [hooks[idx], setState];
    },
    useMemo(factory, deps) {
      const idx = cursor++;
      if (!(idx in hooks) || depsChanged(hooks[idx].deps, deps)) {
        hooks[idx] = { value: factory(), deps };
      }
      return hooks[idx].value;
    },
    useCallback(fn, deps) {
      return dispatcher.useMemo(() => fn, deps);
    },
    useEffect(effect, deps) {
      const idx = cursor++;
      const prev = hooks[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        hooks[idx] = { deps, cleanup: prev?.cleanup };
        pendingEffects.push({ idx, effect });
      }
    },
    useSyncExternalStore(subscribe, getSnapshot) {
      const idx = cursor++;
      const snap = getSnapshot();
      const prev = hooks[idx];
      if (!prev || prev.subscribe !== subscribe) {
        if (storeCleanups.has(idx)) {
          storeCleanups.get(idx)();
          storeCleanups.delete(idx);
        }
        const unsub = subscribe(() => {
          if (unmounted) return;
          const nextSnap = getSnapshot();
          if (!Object.is(hooks[idx]?.snap, nextSnap)) {
            render(currentProps);
          }
        });
        storeCleanups.set(idx, unsub);
      }
      hooks[idx] = { subscribe, snap };
      return snap;
    },
  };

  function render(props) {
    if (unmounted) return lastResult;
    currentProps = props;
    cursor = 0;
    renders += 1;
    const prevDispatcher = internals.H;
    internals.H = dispatcher;
    try {
      lastResult = renderFn(props);
    } finally {
      internals.H = prevDispatcher;
    }
    while (pendingEffects.length > 0) {
      const { idx, effect } = pendingEffects.shift();
      if (typeof hooks[idx]?.cleanup === 'function') {
        hooks[idx].cleanup();
        hooks[idx].cleanup = undefined;
      }
      const cleanup = effect();
      if (typeof cleanup === 'function') {
        hooks[idx].cleanup = cleanup;
      }
    }
    return lastResult;
  }

  function unmount() {
    if (unmounted) return;
    unmounted = true;
    for (const unsub of storeCleanups.values()) unsub();
    storeCleanups.clear();
    for (const hook of hooks) {
      if (hook && typeof hook.cleanup === 'function') hook.cleanup();
    }
    hooks = [];
  }

  return {
    render,
    unmount,
    get renders() { return renders; },
    get result() { return lastResult; },
  };
}

test('B8: game-icon:* uses independent 256-slot true LRU bucket without evicting general queries', () => {
  dataAndIcon.invalidateQueries();
  const v0 = dataAndIcon.getQueryVersion();

  dataAndIcon.writeQueryCache('snapshot', { epoch: 'e1' });
  dataAndIcon.writeQueryCache('timeline:1d', { samples: [1, 2, 3] });

  // Writing >24 icon entries must not evict general queries.
  for (let i = 0; i < 40; i += 1) {
    dataAndIcon.writeQueryCache(`game-icon:100:${i}`, { source: `icon-${i}` });
  }
  assert.deepEqual(dataAndIcon.readQueryCache('snapshot'), { epoch: 'e1' });
  assert.deepEqual(dataAndIcon.readQueryCache('timeline:1d'), { samples: [1, 2, 3] });

  // General query bucket enforces 24-slot true LRU.
  dataAndIcon.invalidateQueries();
  for (let i = 0; i < 24; i += 1) {
    dataAndIcon.writeQueryCache(`q:${i}`, i);
  }
  assert.equal(dataAndIcon.readQueryCache('q:0'), 0); // promote q:0 to MRU
  dataAndIcon.writeQueryCache('q:24', 24);
  assert.equal(dataAndIcon.readQueryCache('q:0'), 0, 'MRU general entry must survive eviction');
  assert.equal(dataAndIcon.readQueryCache('q:1'), undefined, 'LRU general entry must be evicted');

  // Game icon bucket enforces 256-slot true LRU.
  dataAndIcon.invalidateQueries();
  for (let i = 0; i < 256; i += 1) {
    dataAndIcon.writeQueryCache(`game-icon:acc:${i}`, i);
  }
  assert.equal(dataAndIcon.readQueryCache('game-icon:acc:0'), 0); // promote icon 0 to MRU
  dataAndIcon.writeQueryCache('game-icon:acc:256', 256);
  assert.equal(dataAndIcon.readQueryCache('game-icon:acc:0'), 0, 'MRU icon entry must survive eviction');
  assert.equal(dataAndIcon.readQueryCache('game-icon:acc:1'), undefined, 'LRU icon entry must be evicted');

  // invalidateQueries clears both buckets and increments version.
  dataAndIcon.writeQueryCache('snapshot', { epoch: 'e2' });
  dataAndIcon.invalidateQueries();
  assert.equal(dataAndIcon.readQueryCache('snapshot'), undefined);
  assert.equal(dataAndIcon.readQueryCache('game-icon:acc:0'), undefined);
  assert.ok(dataAndIcon.getQueryVersion() > v0);
});

test('B8: GameIcon registers zero polling intervals and drops stale revision after invalidateQueries', async (t) => {
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    fetch: globalThis.fetch,
    appStore: globalThis.appStore,
  };
  const intervals = new Set();
  const iconCalls = [];
  let rev = 1;

  globalThis.window = {
    App: { m_CurrentUser: { strSteamID: '76561198000000001' } },
    appStore: { GetAppOverviewByAppID: () => null },
    setInterval: (cb, ms) => { const entry = { cb, ms }; intervals.add(entry); return entry; },
    clearInterval: (entry) => intervals.delete(entry),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  globalThis.document = {
    hidden: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  globalThis.appStore = { GetAppOverviewByAppID: () => null };
  globalThis.fetch = async (_path, options) => {
    const body = JSON.parse(options.body);
    if (body.method === 'get_game_icon') {
      iconCalls.push(body.args);
      const currentRev = `rev-${rev++}`;
      return {
        ok: true,
        json: async () => ({
          revision: currentRev,
          source: `data:image/png;base64,${currentRev}`,
          cached: true,
        }),
      };
    }
    return { ok: true, json: async () => null };
  };

  dataAndIcon.invalidateQueries();
  const mounted = mountHookComponent((props) => dataAndIcon.GameIcon(props));
  t.after(() => {
    mounted.unmount();
    Object.assign(globalThis, prev);
  });

  mounted.render({ gameId: '400' });
  await turn();
  await turn();

  assert.equal(intervals.size, 0, 'GameIcon must not create any setInterval polling timer');
  assert.equal(iconCalls.length, 1);
  assert.equal(iconCalls[0][2], null, 'Initial fetch should not pass a prior revision');
  assert.equal(mounted.result?.props?.src, 'data:image/png;base64,rev-1');

  // Mounting a new GameIcon instance for the same game within the same queryVersion must hit 256-slot LRU cache with 0 extra RPCs!
  const remounted = mountHookComponent((props) => dataAndIcon.GameIcon(props));
  t.after(() => remounted.unmount());
  remounted.render({ gameId: '400' });
  await turn();
  assert.equal(iconCalls.length, 1, 'Remounting GameIcon on warm LRU cache must issue 0 duplicate get_game_icon RPCs');
  assert.equal(remounted.result?.props?.src, 'data:image/png;base64,rev-1');
  remounted.unmount();

  // Clearing icon cache via invalidateQueries must discard cached.current revision and refetch fresh.
  dataAndIcon.invalidateQueries();
  await turn();
  await turn();

  assert.equal(intervals.size, 0, 'GameIcon must still create zero polling timers after invalidation');
  assert.equal(iconCalls.length, 2);
  assert.equal(iconCalls[1][2], null, 'Post-invalidation fetch must drop stale previous revision');
  assert.equal(mounted.result?.props?.src, 'data:image/png;base64,rev-2');
});

test('B9: useTelemetry(app, false) triggers zero re-renders on snapshot pushes and syncs on re-enable', async (t) => {
  const TestRpcLayer = Layer.succeed(effectRuntime.PowerRpc, {
    getSnapshot: () => Effect.fail(new Error('unused')),
    getPowerInfo: () => Effect.fail(new Error('unused')),
    getHardwareTopology: () => Effect.fail(new Error('unused')),
    setHidWatch: () => Effect.succeed({ active: false, polling: false }),
  });
  const app = effectRuntime.createPowerApp(TestRpcLayer, { snapshotMs: 60000, powerInfoMs: 60000, topologyMs: 60000 });
  t.after(async () => { await app.dispose(); });

  const mounted = mountHookComponent(({ enabled }) => effectRuntime.useTelemetry(app, enabled));
  t.after(() => mounted.unmount());

  mounted.render({ enabled: false });
  assert.equal(mounted.renders, 1);
  assert.equal(mounted.result.snapshot, null);

  const makeSnap = (revision) => ({
    epoch: 'ep-1',
    revision,
    ts: 1000 + revision,
    battery_percent: 80 - revision,
    power_mw: 12000,
    charging: false,
    external_power: false,
    status: 'Discharging',
  });

  app.receiveSnapshot(makeSnap(1));
  app.receiveSnapshot(makeSnap(2));
  assert.equal(mounted.renders, 1, 'Hidden useTelemetry(app, false) must trigger 0 re-renders');

  // Re-enabling immediately reads the latest snapshot and subscribes to future pushes.
  mounted.render({ enabled: true });
  assert.equal(mounted.renders, 2);
  assert.equal(mounted.result.snapshot?.revision, 2);

  app.receiveSnapshot(makeSnap(3));
  assert.equal(mounted.renders, 3, 'Enabled useTelemetry(app, true) must re-render on new snapshots');
  assert.equal(mounted.result.snapshot?.revision, 3);

  // Disabling again unsubscribes and stops re-renders.
  mounted.render({ enabled: false });
  const rendersAfterDisable = mounted.renders;
  app.receiveSnapshot(makeSnap(4));
  assert.equal(mounted.renders, rendersAfterDisable, 'Re-disabled useTelemetry must trigger 0 re-renders');
});

test('B9: storageBridge has 0 idle timers, wakes on run(), and self-stops upon terminal completion', async (t) => {
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    localStorage: globalThis.localStorage,
    fetch: globalThis.fetch,
  };
  const store = new Map();
  const intervals = new Set();
  const winListeners = new Map();
  const docListeners = new Map();

  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  globalThis.window = {
    setInterval: (cb, ms) => { const entry = { cb, ms }; intervals.add(entry); return entry; },
    clearInterval: (entry) => intervals.delete(entry),
    addEventListener: (ev, cb) => {
      if (!winListeners.has(ev)) winListeners.set(ev, new Set());
      winListeners.get(ev).add(cb);
    },
    removeEventListener: (ev, cb) => winListeners.get(ev)?.delete(cb),
  };
  globalThis.document = {
    hidden: false,
    addEventListener: (ev, cb) => {
      if (!docListeners.has(ev)) docListeners.set(ev, new Set());
      docListeners.get(ev).add(cb);
    },
    removeEventListener: (ev, cb) => docListeners.get(ev)?.delete(cb),
  };

  let pendingOpId = null;
  globalThis.fetch = async (_path, options) => {
    const body = JSON.parse(options.body);
    if (body.method === 'clear_storage') {
      pendingOpId = body.args[2];
      return {
        ok: true,
        json: async () => ({
          operation_id: pendingOpId,
          category: 'icons',
          categories: ['icons'],
          state: 'pending',
          failed: [],
        }),
      };
    }
    if (body.method === 'get_storage_operation') {
      return {
        ok: true,
        json: async () => ({
          operation_id: body.args[0],
          category: 'icons',
          categories: ['icons'],
          state: 'pending',
          failed: [],
        }),
      };
    }
    return { ok: true, json: async () => null };
  };

  let stop = () => {};
  t.after(() => {
    stop();
    Object.assign(globalThis, prev);
  });

  stop = storageBridge.startStorageBridge();
  await turn();
  await turn();
  assert.equal(intervals.size, 0, 'Idle storageBridge with no pending op must have 0 active intervals');

  // Online event while idle must not start any timer.
  for (const cb of winListeners.get('online') ?? []) cb();
  await turn();
  assert.equal(intervals.size, 0);

  // Starting a storage operation that stays pending must wake a single 5s timer.
  await storageBridge.storageOperations.run('icons');
  await turn();
  assert.equal(intervals.size, 1, 'Pending storage operation must start exactly 1 reconcile interval');

  // Online event while pending must remain idempotent (still 1 timer).
  for (const cb of winListeners.get('online') ?? []) cb();
  await turn();
  assert.equal(intervals.size, 1, 'Online event must not create duplicate reconcile intervals');

  // Terminal receipt clears pending and automatically stops the interval.
  storageBridge.receiveStorageOperation({
    operation_id: pendingOpId,
    category: 'icons',
    categories: ['icons'],
    state: 'completed',
    failed: [],
  });
  await turn();
  assert.equal(intervals.size, 0, 'Completed storage operation must self-stop the reconcile interval');
});

test('B4: sailing stops timer when disabled without UI, reports <2s native changes, and keepalives every 8s when enabled', async (t) => {
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    fetch: globalThis.fetch,
    settingsStore: globalThis.settingsStore,
    dateNow: Date.now,
  };
  let now = 1_000_000;
  Date.now = () => now;

  const intervals = new Set();
  const docListeners = new Map();
  let nativeEnabled = true;
  let nativeLimit = 80;
  let backendStatus = { updated_at: 100, enabled: false };
  const rpcCalls = [];

  globalThis.window = {
    setInterval: (cb, ms) => { const entry = { cb, ms }; intervals.add(entry); return entry; },
    clearInterval: (entry) => intervals.delete(entry),
  };
  globalThis.document = {
    hidden: false,
    addEventListener: (ev, cb) => {
      if (!docListeners.has(ev)) docListeners.set(ev, new Set());
      docListeners.get(ev).add(cb);
    },
    removeEventListener: (ev, cb) => docListeners.get(ev)?.delete(cb),
  };
  globalThis.settingsStore = {
    GetClientSetting: (key) => [key.endsWith('_enabled') ? nativeEnabled : nativeLimit],
  };
  globalThis.fetch = async (_path, options) => {
    const body = JSON.parse(options.body);
    rpcCalls.push(body);
    if (body.method === 'set_sailing_mode') {
      backendStatus = { updated_at: backendStatus.updated_at + 1, enabled: Boolean(body.args[0]) };
    }
    return { ok: true, json: async () => backendStatus };
  };

  let stop = () => {};
  const mounted = mountHookComponent(() => sailing.useSailing());
  t.after(() => {
    mounted.unmount();
    stop();
    Date.now = prev.dateNow;
    Object.assign(globalThis, {
      window: prev.window,
      document: prev.document,
      fetch: prev.fetch,
      settingsStore: prev.settingsStore,
    });
  });

  // 1. Disabled + no UI subscriber: 1 initial sync, then 0 timers.
  stop = sailing.startSailingBridge();
  await turn();
  await turn();
  assert.equal(rpcCalls.filter((c) => c.method === 'update_native_charge_settings').length, 1);
  assert.equal(intervals.size, 0, 'Disabled sailing with no UI subscribers must stop its 2s timer');

  // 2. Mounting UI subscriber wakes sync & polling; unmounting while disabled stops timer again.
  mounted.render();
  await turn();
  await turn();
  assert.equal(intervals.size, 1, 'Active visible UI subscriber must run 2s timer');
  mounted.unmount();
  assert.equal(intervals.size, 0, 'Unmounting last UI subscriber while disabled must stop timer');

  // 3. Enabling sailing keeps timer active even without UI subscribers.
  await sailing.changeSailing(true, 10);
  await turn();
  assert.equal(intervals.size, 1, 'Enabled sailing must keep 2s timer active');

  const syncCountAfterEnable = rpcCalls.filter((c) => c.method === 'update_native_charge_settings').length;

  // Ticks before 8000ms with unchanged native settings must emit 0 RPCs.
  now += 2000;
  for (const entry of [...intervals]) await entry.cb();
  now += 2000;
  for (const entry of [...intervals]) await entry.cb();
  now += 2000;
  for (const entry of [...intervals]) await entry.cb();
  assert.equal(
    rpcCalls.filter((c) => c.method === 'update_native_charge_settings').length,
    syncCountAfterEnable,
    'Unchanged native settings before 8s keepalive must not emit backend RPCs',
  );

  // At >= 8000ms elapsed, keepalive emits 1 sync RPC.
  now += 2000;
  for (const entry of [...intervals]) await entry.cb();
  assert.equal(
    rpcCalls.filter((c) => c.method === 'update_native_charge_settings').length,
    syncCountAfterEnable + 1,
    'Enabled sailing must emit keepalive RPC every 8s',
  );

  // External Steam setting change is reported immediately on the very next 2s tick (<2s contract).
  now += 1000;
  nativeLimit = 90;
  for (const entry of [...intervals]) await entry.cb();
  const nativeCalls = rpcCalls.filter((c) => c.method === 'update_native_charge_settings');
  assert.equal(nativeCalls.length, syncCountAfterEnable + 2, 'External native setting change must sync immediately');
  assert.deepEqual(nativeCalls.at(-1).args, [true, 90]);
});

test('B4: sailing retries pure-memory settingsStore readiness on cold boot before stopping timer so orphan recovery completes', async (t) => {
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    fetch: globalThis.fetch,
    settingsStore: globalThis.settingsStore,
  };
  const intervals = new Set();
  let settingsReady = false;
  const rpcCalls = [];

  globalThis.window = {
    setInterval: (cb, ms) => { const entry = { cb, ms }; intervals.add(entry); return entry; },
    clearInterval: (entry) => intervals.delete(entry),
  };
  globalThis.document = { hidden: false, addEventListener: () => {}, removeEventListener: () => {} };
  globalThis.settingsStore = {
    GetClientSetting: (key) => {
      if (!settingsReady) return undefined;
      return [key.endsWith('_enabled') ? false : 80];
    },
  };
  globalThis.fetch = async (_path, options) => {
    const body = JSON.parse(options.body);
    rpcCalls.push(body);
    return { ok: true, json: async () => ({ updated_at: 999, enabled: false }) };
  };

  let stop = () => {};
  t.after(() => {
    stop();
    Object.assign(globalThis, prev);
  });

  await sailing.changeSailing(false, 10);
  rpcCalls.length = 0;
  stop = sailing.startSailingBridge();
  await turn();
  await turn();
  assert.equal(rpcCalls.filter((c) => c.method === 'update_native_charge_settings').length, 0);
  assert.equal(intervals.size, 1, 'Cold boot with unready settingsStore must keep retry timer alive briefly');

  for (const entry of [...intervals]) await entry.cb();
  assert.equal(rpcCalls.filter((c) => c.method === 'update_native_charge_settings').length, 0);

  settingsReady = true;
  for (const entry of [...intervals]) await entry.cb();
  assert.equal(rpcCalls.filter((c) => c.method === 'update_native_charge_settings').length, 1);
  assert.equal(intervals.size, 0, 'Once initial native sync succeeds and sailing is disabled, timer stops completely');
});

test('Effect unification: useQuery pauses interval ticks while document is hidden, wakes on visibilitychange, and closes Scope on unmount', async (t) => {
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
  };
  const intervals = new Set();
  const docListeners = new Map();
  let hidden = false;
  let loads = 0;

  globalThis.window = {
    setInterval: (cb, ms) => { const entry = { cb, ms }; intervals.add(entry); return entry; },
    clearInterval: (entry) => intervals.delete(entry),
  };
  globalThis.document = {
    get hidden() { return hidden; },
    addEventListener: (ev, cb) => {
      if (!docListeners.has(ev)) docListeners.set(ev, new Set());
      docListeners.get(ev).add(cb);
    },
    removeEventListener: (ev, cb) => docListeners.get(ev)?.delete(cb),
  };

  dataAndIcon.invalidateQueries();
  const mounted = mountHookComponent(({ enabled }) =>
    dataAndIcon.useQuery('eff:vis-probe', async () => ({ count: ++loads }), enabled, 3000),
  );
  t.after(() => {
    mounted.unmount();
    Object.assign(globalThis, prev);
  });

  mounted.render({ enabled: true });
  await turn();
  await turn();
  assert.equal(loads, 1);
  assert.equal(intervals.size, 1);
  assert.deepEqual(mounted.result.data, { count: 1 });

  // While document is hidden, scheduled interval ticks skip RPC execution.
  hidden = true;
  for (const entry of [...intervals]) await entry.cb();
  assert.equal(loads, 1, 'Hidden document must pause background useQuery interval RPCs');

  // Returning to visible triggers immediate catch-up refresh.
  hidden = false;
  for (const cb of docListeners.get('visibilitychange') ?? []) cb();
  await turn();
  await turn();
  assert.equal(loads, 2, 'Returning to visible must trigger catch-up refresh');
  assert.deepEqual(mounted.result.data, { count: 2 });

  // Unmounting closes Effect Scope synchronously (0 intervals, 0 visibility listeners).
  mounted.unmount();
  assert.equal(intervals.size, 0, 'Unmounting useQuery must close Effect interval scope synchronously');
  assert.equal(docListeners.get('visibilitychange')?.size ?? 0, 0, 'Unmounting useQuery must release visibility listener');
});

test('Effect unification: setFullPageSessionActive ref-counts fullpage UI lease via Effect fiber', async (t) => {
  const leaseCalls = [];
  const TestRpcLayer = Layer.succeed(effectRuntime.PowerRpc, {
    getSnapshot: () => Effect.fail(new Error('unused')),
    getPowerInfo: () => Effect.fail(new Error('unused')),
    getHardwareTopology: () => Effect.fail(new Error('unused')),
    setHidWatch: () => Effect.succeed({ enabled: false }),
    setUiActive: (owner, active) =>
      Effect.sync(() => {
        leaseCalls.push([owner, active]);
        return { active };
      }),
  });
  const app = effectRuntime.createPowerApp(TestRpcLayer, {
    snapshotMs: 60000,
    powerInfoMs: 60000,
    topologyMs: 60000,
    uiLeaseMs: 40,
  });
  t.after(async () => { await app.dispose(); });

  const o1 = Symbol('fp-1');
  const o2 = Symbol('fp-2');
  app.setFullPageSessionActive(o1, true);
  app.setFullPageSessionActive(o2, true);
  await new Promise((r) => setTimeout(r, 65));
  assert.ok(
    leaseCalls.filter(([o, a]) => o === 'fullpage' && a === true).length >= 2,
    'Active fullpage session must acquire and renew lease',
  );

  // Releasing one owner while second remains active must not drop lease.
  app.setFullPageSessionActive(o1, false);
  await turn();
  assert.equal(leaseCalls.filter(([o, a]) => o === 'fullpage' && a === false).length, 0);

  // Releasing last owner interrupts fiber and emits fullpage=false release.
  app.setFullPageSessionActive(o2, false);
  await turn();
  await turn();
  assert.equal(leaseCalls.filter(([o, a]) => o === 'fullpage' && a === false).length, 1);
});

test("Effect unification: primeQuery never forwards Effect AbortSignal to zero-arg Decky callables", async () => {
  const mod = await importCombinedGameIconAndData();
  mod.invalidateQueries();
  const observedArity = [];
  const result = await mod.primeQuery("zero-arg-rpc", (...args) => {
    observedArity.push(args.length);
    return Promise.resolve({ ok: true });
  });
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(observedArity, [0], "primeQuery must invoke bare callable with 0 positional args");
});
