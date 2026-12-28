import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialEditHoldState, flushRegisteredBackendPolls, reduceEditHoldState, registerBackendPollFlush } from '../src/useEditHoldSync.ts';
import { backPage, clearHistoryView, getView, openHelp, openSession, rangeBounds, rangeBucket, updateView } from '../src/viewState.ts';
import { getPowerBand, hardwareSeries, powerBands } from '../src/displaySemantics.ts';
import { en } from '../src/locales/en.ts';
import { es } from '../src/locales/es.ts';
import { ja } from '../src/locales/ja.ts';
import { ko } from '../src/locales/ko.ts';
import { pt } from '../src/locales/pt.ts';
import { zhCn } from '../src/locales/zh-cn.ts';
import { importSource } from './helpers/import_source.mjs';
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'en-US', languages: ['en-US'] } });
const status = await importSource('powerStatus.ts');
const components = await importSource('components.tsx');

test('day ranges use fixed seconds and preserve supplied clock', () => {
  for (const [range, days] of [['1d', 1], ['3d', 3], ['7d', 7]]) {
    assert.deepEqual(rangeBounds(range, 1000000), { start: 1000000 - days * 86400, end: 1000000 });
    assert.equal(rangeBucket(range), days * 300);
  }
});
test('page transitions retain independent focus and immutable previous snapshots', () => {
  updateView({ page: 'timeline', focus: 'cursor' });
  const before = getView();
  updateView({ page: 'power', focus: 'back' }); updateView({ page: 'timeline' });
  assert.equal(getView().focus, 'cursor'); assert.equal(before.page, 'timeline');
  assert.notEqual(getView(), before);
});
test('session and help return to the correct origin', () => {
  updateView({ page: 'sessions', gameId: '10' }); openSession('fixture-session', 'sessions'); openHelp();
  assert.equal(getView().helpOrigin, 'detail'); backPage(); assert.equal(getView().page, 'detail');
  backPage(); assert.equal(getView().page, 'sessions'); assert.equal(getView().focus, 'session:fixture-session');
  backPage(); assert.equal(getView().page, 'games'); backPage(); assert.equal(getView().page, 'timeline');
  openSession('timeline-session', 'timeline'); backPage(); assert.equal(getView().focus, 'event');
});
test('license back chain preserves selected document and entry focus', () => {
  updateView({ page: 'licenses', licenses: { entry: 'project', document: 2 } });
  backPage(); assert.deepEqual(getView().licenses, { entry: 'project', document: null }); assert.equal(getView().focus, 'license-document-2');
  backPage(); assert.equal(getView().focus, 'license-entry-project');
  backPage(); assert.equal(getView().page, 'settings'); assert.equal(getView().focus, 'licenses');
});
test('history removal drops deleted selections even when help is open', () => {
  updateView({ page: 'help', helpOrigin: 'sessions', gameId: '10', sessionId: 'gone', event: { kind: 'game' }, cursor: 5, detailCursors: { gone: 5 }, gamesOffset: 50, sessionsOffset: 20 });
  clearHistoryView();
  assert.equal(getView().page, 'help'); assert.equal(getView().helpOrigin, 'games'); assert.equal(getView().sessionId, null);
  assert.deepEqual(getView().detailCursors, {}); assert.equal(getView().gamesOffset, 0); assert.equal(getView().cursor, null);
});
test('power colors use raw boundaries instead of rounded text', () => {
  assert.equal(getPowerBand(null), null);
  for (let i = 0; i < powerBands.length; i++) assert.equal(getPowerBand(i * 5), powerBands[i]);
  assert.equal(getPowerBand(4.99999), powerBands[0]); assert.equal(getPowerBand(19.99999), powerBands[3]);
  assert.equal(new Set(hardwareSeries.map(series => series.dash)).size, 4);
});
test('all six catalogs have identical keys and interpolation parameters', () => {
  const parameters = value => [...value.matchAll(/\{([a-zA-Z_]+)\}/g)].map(match => match[1]).sort();
  for (const [locale, catalog] of Object.entries({ es, ja, ko, pt, zhCn })) {
    assert.deepEqual(Object.keys(catalog).sort(), Object.keys(en).sort(), locale);
    for (const key of Object.keys(en)) assert.deepEqual(parameters(catalog[key]), parameters(en[key]), locale + ':' + key);
  }
});
const info = (changes = {}) => ({ timestamp: 100, battery: { state: 'Charging' }, last_charge: { elapsed_seconds: 90, reason: null }, estimate: { status: 'available', seconds: 3661, updated_at: 100 }, ...changes });
test('charge estimates reject stale, future, missing and noncharging observations', () => {
  assert.equal(status.chargeEstimateText(info(), 'Charging', 'external', null, 100), en['charge.expired']);
  assert.equal(status.chargeEstimateText(info(), 'Charging', 'external', 101, 100), en['charge.expired']);
  assert.equal(status.chargeEstimateText(info(), 'Full', 'external', 100, 100), en['charge.full']);
  assert.equal(status.chargeEstimateText(info(), 'Discharging', 'battery', 100, 100), en['charge.notCharging']);
  assert.equal(status.chargeEstimateText(info(), 'Unknown', 'external', 100, 100), en['charge.noEstimate']);
  assert.equal(status.chargeEstimateText(null, 'Charging', 'external', 100, 100), en['charge.noEstimate']);
  assert.equal(status.chargeEstimateText(info({ timestamp: 101 }), 'Charging', 'external', 100, 100), en['charge.estimateStale']);
  assert.equal(status.chargeEstimateText(info({ estimate: { status: 'stale', seconds: 30, updated_at: 100 } }), 'Charging', 'external', 100, 100), en['charge.estimateStale']);
});
test('charge estimates round up remaining minutes and last-charge age remains bounded', () => {
  const estimate = seconds => status.chargeEstimateText(info({ estimate: { status: 'available', seconds, updated_at: 100 } }), 'Charging', 'external', 100, 100);
  assert.equal(estimate(3600), en['common.aboutHours'].replace('{hours}', '1'));
  assert.equal(estimate(3661), en['common.aboutHoursMinutes'].replace('{hours}', '1').replace('{minutes}', '2'));
  assert.equal(estimate(1), en['common.aboutMinutes'].replace('{minutes}', '1'));
  assert.equal(status.lastChargeText(info(), 111), en['charge.unknown']);
  assert.equal(status.lastChargeText(info(), 100), en['charge.charging']);
  assert.equal(status.lastChargeReason(info({ last_charge: { reason: 'charging' } })), en['charge.still']);
  assert.equal(status.lastChargeReason(info()), undefined);
  assert.equal(status.lastChargeReason(info({ last_charge: { reason: 'new_reason' } })), en['charge.unconfirmed']);
});
test('formatters keep zero distinct from missing, clamp negative duration and expose unknown reasons', () => {
  assert.equal(components.valueText(null, 'W'), en['common.unknown']);
  assert.equal(components.valueText(null, 'W', 1, '-'), '-');
  assert.match(components.valueText(0, 'W'), /0\.00 W/);
  assert.equal(components.durationText(-5), components.durationText(0));
  assert.notEqual(components.durationText(3599), components.durationText(3600));
  assert.equal(components.reasonText('future_reason'), 'future_reason');
  assert.equal(components.sessionLabel('future_status'), 'future_status');
});

test('visibleSampleErrors suppresses expected external-power discharge notice while keeping real faults', () => {
  assert.deepEqual(components.visibleSampleErrors({ system_w: 'not_confirmed_battery_discharge' }, 'external'), {});
  assert.deepEqual(
    components.visibleSampleErrors({ system_w: 'not_confirmed_battery_discharge', battery_percent: 'battery_missing_or_ambiguous' }, 'external'),
    { battery_percent: 'battery_missing_or_ambiguous' },
  );
  assert.deepEqual(
    components.visibleSampleErrors({ system_w: 'battery_missing_or_ambiguous' }, 'external'),
    { system_w: 'battery_missing_or_ambiguous' },
  );
  assert.deepEqual(
    components.visibleSampleErrors({ system_w: 'not_confirmed_battery_discharge' }, 'battery'),
    { system_w: 'not_confirmed_battery_discharge' },
  );
});

test('openSession keeps timeline live flag intact when opening full session detail', () => {
  updateView({ page: 'games', live: true });
  openSession('s-live-check', 'sessions');
  assert.equal(getView().page, 'detail');
  assert.equal(getView().live, true);
  backPage();
  assert.equal(getView().live, true);
});


test('reduceEditHoldState guards editing and pending windows against stale poll clobber and exits on external disable', async () => {
  let s = createInitialEditHoldState(null);
  assert.equal(reduceEditHoldState(s, { type: 'start_edit' }), s);
  assert.equal(reduceEditHoldState(s, { type: 'cancel' }), s);
  assert.equal(reduceEditHoldState(s, { type: 'external_disable' }), s);

  s = reduceEditHoldState(s, { type: 'poll_tick', value: 80, now: 1000, externalEnabled: true });
  assert.equal(s.phase, 'idle');
  assert.equal(s.shown, 80);
  assert.equal(reduceEditHoldState(s, { type: 'poll_tick', value: 80, now: 1100, externalEnabled: true }), s);

  s = reduceEditHoldState(s, { type: 'start_edit' });
  assert.equal(s.phase, 'editing');
  assert.equal(s.baseline, 80);

  s = reduceEditHoldState(s, { type: 'step_draft', value: 75 });
  assert.equal(s.shown, 75);
  const blocked = reduceEditHoldState(s, { type: 'poll_tick', value: 80, now: 1500, externalEnabled: true });
  assert.equal(blocked, s);

  const cancelled = reduceEditHoldState(s, { type: 'cancel', holdMs: 3000, now: 1600 });
  assert.equal(cancelled.phase, 'pending');
  assert.equal(cancelled.shown, 80);
  assert.equal(cancelled.pendingUntil, 4600);

  let s2 = reduceEditHoldState(createInitialEditHoldState(10), { type: 'start_edit', current: 12 });
  s2 = reduceEditHoldState(s2, { type: 'step_draft', value: 15 });
  const plainCancel = reduceEditHoldState(s2, { type: 'cancel' });
  assert.equal(plainCancel.phase, 'idle');
  assert.equal(plainCancel.shown, 12);

  let committed = reduceEditHoldState(s, { type: 'commit', value: 75, holdMs: 3000, now: 2000 });
  assert.equal(committed.phase, 'pending');
  assert.equal(committed.shown, 75);
  const staleDuringHold = reduceEditHoldState(committed, { type: 'poll_tick', value: 80, now: 3500, externalEnabled: true });
  assert.equal(staleDuringHold.shown, 75);
  assert.equal(staleDuringHold.phase, 'pending');
  const dragHeld = reduceEditHoldState(committed, { type: 'poll_tick', value: 80, now: 6000, dragging: true, externalEnabled: true });
  assert.equal(dragHeld.shown, 75);
  const acked = reduceEditHoldState(staleDuringHold, { type: 'poll_tick', value: 75, now: 3600, externalEnabled: true });
  assert.equal(acked.phase, 'idle');
  assert.equal(acked.shown, 75);

  let ext = reduceEditHoldState(acked, { type: 'start_edit' });
  ext = reduceEditHoldState(ext, { type: 'step_draft', value: 65, holdMs: 3000, now: 4000 });
  const disabledByPoll = reduceEditHoldState(ext, { type: 'poll_tick', value: 80, now: 4100, externalEnabled: false });
  assert.equal(disabledByPoll.phase, 'idle');
  assert.equal(disabledByPoll.shown, 80);
  assert.equal(disabledByPoll.pendingValue, null);
  const expired = reduceEditHoldState(disabledByPoll, { type: 'poll_tick', value: 80, now: 7500, externalEnabled: false });
  assert.equal(expired.phase, 'idle');
  assert.equal(expired.shown, 80);

  let ext2 = reduceEditHoldState(expired, { type: 'start_edit' });
  ext2 = reduceEditHoldState(ext2, { type: 'external_disable' });
  assert.equal(ext2.phase, 'idle');
  assert.equal(ext2.baseline, null);

  let flushed = 0;
  const off = registerBackendPollFlush(async () => { flushed += 1; });
  assert.equal(await flushRegisteredBackendPolls(), 1);
  assert.equal(flushed, 1);
  off();
  assert.equal(await flushRegisteredBackendPolls(), 0);
});


// In-memory React Fiber Hook Test Renderer to mount & drive real TSX components without parallel test stubs
const REACT_HARNESS_SOURCE = `
export const Fragment = Symbol.for("pt.fragment");
let activeFiber = null;
let activeRenderer = null;

function depsEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

export function createElement(type, props, ...children) {
  const nextProps = { ...(props || {}) };
  const key = nextProps.key !== undefined ? String(nextProps.key) : null;
  const ref = nextProps.ref !== undefined ? nextProps.ref : null;
  delete nextProps.key;
  delete nextProps.ref;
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

export function forwardRef(render) {
  return { $$typeof: "pt.forward_ref", render };
}

export function memo(comp) {
  return comp;
}

function nextHook(kind) {
  if (!activeFiber) throw new Error("Hook called outside component render");
  const idx = activeFiber.hookIndex++;
  if (idx >= activeFiber.hooks.length) {
    activeFiber.hooks.push({ kind });
  }
  return activeFiber.hooks[idx];
}

export function useState(initial) {
  const h = nextHook("state");
  const renderer = activeRenderer;
  if (!("value" in h)) {
    h.value = typeof initial === "function" ? initial() : initial;
    h.set = (updater) => {
      const next = typeof updater === "function" ? updater(h.value) : updater;
      if (!Object.is(h.value, next)) {
        h.value = next;
        renderer.scheduleRender();
      }
    };
  }
  return [h.value, h.set];
}

export function useRef(initial) {
  const h = nextHook("ref");
  if (!("ref" in h)) {
    h.ref = { current: initial };
  }
  return h.ref;
}

export function useMemo(factory, deps) {
  const h = nextHook("memo");
  if (!("value" in h) || !deps || !depsEqual(h.deps, deps)) {
    h.value = factory();
    h.deps = deps;
  }
  return h.value;
}

export function useCallback(fn, deps) {
  return useMemo(() => fn, deps);
}

export function useEffect(effect, deps) {
  const h = nextHook("effect");
  if (!("ran" in h) || !deps || !depsEqual(h.deps, deps)) {
    h.deps = deps;
    activeRenderer.pendingEffects.push(() => {
      if (typeof h.cleanup === "function") {
        const prev = h.cleanup;
        h.cleanup = undefined;
        prev();
      }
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
  h.getSnapshot = getSnapshot;
  h.value = snap;
  if (!("subscribed" in h) || h.subscribeFn !== subscribe) {
    h.subscribeFn = subscribe;
    activeRenderer.pendingEffects.push(() => {
      if (typeof h.cleanup === "function") h.cleanup();
      const unsub = subscribe(() => {
        const latest = h.getSnapshot();
        if (!Object.is(h.value, latest)) {
          h.value = latest;
          renderer.scheduleRender();
        }
      });
      h.cleanup = typeof unsub === "function" ? unsub : undefined;
      h.subscribed = true;
    });
  }
  return snap;
}

export function __mountComponent(Component, initialProps) {
  const fibers = new Map();
  let props = initialProps;
  let tree = null;
  let unmounted = false;
  let rendering = false;
  let flushingEffects = false;
  let dirty = false;

  const renderer = {
    pendingEffects: [],
    scheduleRender() {
      if (unmounted) return;
      if (rendering || flushingEffects) {
        dirty = true;
        return;
      }
      runRender();
    },
  };

  function evalNode(node, path) {
    if (node == null || typeof node === "boolean" || typeof node === "string" || typeof node === "number") {
      return node;
    }
    if (Array.isArray(node)) {
      return node.map((child, idx) => evalNode(child, path + "[" + (child?.key ?? idx) + "]"));
    }
    if (node.type === Fragment) {
      return evalNode(node.props?.children, path + "/frag");
    }
    if (typeof node.type === "function" || node.type?.$$typeof === "pt.forward_ref") {
      const fKey = path + "::" + (node.type.name || "comp");
      let fiber = fibers.get(fKey);
      if (!fiber) {
        fiber = { hooks: [], hookIndex: 0, seen: true };
        fibers.set(fKey, fiber);
      } else {
        fiber.hookIndex = 0;
        fiber.seen = true;
      }
      const prevFiber = activeFiber;
      const prevRenderer = activeRenderer;
      activeFiber = fiber;
      activeRenderer = renderer;
      let rendered;
      try {
        rendered = node.type?.$$typeof === "pt.forward_ref"
          ? node.type.render(node.props || {}, node.ref ?? null)
          : node.type(node.props || {});
      } finally {
        activeFiber = prevFiber;
        activeRenderer = prevRenderer;
      }
      return evalNode(rendered, fKey);
    }
    if (node.ref) {
      const domStub = {
        tagName: String(node.type || "div").toUpperCase(),
        focus() {},
        scrollIntoView() {},
        contains: () => false,
        querySelector: () => null,
        closest: () => null,
        setPointerCapture() {},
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
      if (typeof h.cleanup === "function") {
        const fn = h.cleanup;
        h.cleanup = undefined;
        fn();
      }
    }
  }

  function runRender() {
    if (unmounted) return;
    do {
      dirty = false;
      rendering = true;
      renderer.pendingEffects = [];
      for (const f of fibers.values()) f.seen = false;
      tree = evalNode(createElement(Component, props), "root");
      rendering = false;
      for (const [k, f] of [...fibers.entries()]) {
        if (!f.seen) {
          cleanupFiber(f);
          fibers.delete(k);
        }
      }
      const effects = renderer.pendingEffects.splice(0);
      flushingEffects = true;
      try {
        for (const eff of effects) {
          if (!unmounted) eff();
        }
      } finally {
        flushingEffects = false;
      }
    } while (dirty && !unmounted);
  }

  runRender();

  return {
    get tree() {
      return tree;
    },
    rerender(nextProps = props) {
      props = nextProps;
      runRender();
    },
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

export default {
  Fragment,
  createElement,
  cloneElement,
  forwardRef,
  memo,
  useState,
  useRef,
  useMemo,
  useCallback,
  useEffect,
  useSyncExternalStore,
};
`;

async function loadRealEditControlsBundle() {
  const { build } = await import('esbuild');
  const { resolve } = await import('node:path');
  const root = resolve(import.meta.dirname, '..');
  const built = await build({
    stdin: {
      contents: `
        export { __mountComponent } from "react";
        export { GamepadButton } from "@decky/ui";
        export { host } from "@decky/api";
        export { flushRegisteredBackendPolls } from "./src/useEditHoldSync.ts";
        export { ChargeLimit } from "./src/QamChargeLimit.tsx";
        export { SailingControl } from "./src/SailingControl.tsx";
        export { startSailingBridge, changeSailing } from "./src/sailing.ts";
        export { QamFanCurve } from "./src/QamFanCurve.tsx";
        export { HaMqttSettingsPanel } from "./src/HaMqttSettings.tsx";
      `,
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    jsx: 'automatic',
    alias: {
      '@decky/api': resolve(root, 'tests/browser/decky-api.ts'),
      '@decky/ui': resolve(root, 'tests/browser/decky-ui.tsx'),
    },
    plugins: [
      {
        name: 'in-memory-react-hook-harness',
        setup(b) {
          b.onResolve({ filter: /^react(\/jsx-runtime|\/jsx-dev-runtime)?$/ }, () => ({
            path: 'pt-react-harness',
            namespace: 'pt-react-harness',
          }));
          b.onResolve({ filter: /^react-dom\/client$/ }, () => ({
            path: 'pt-react-dom-stub',
            namespace: 'pt-react-harness',
          }));
          b.onLoad({ filter: /^pt-react-harness$/, namespace: 'pt-react-harness' }, () => ({
            contents: REACT_HARNESS_SOURCE,
            loader: 'js',
          }));
          b.onLoad({ filter: /^pt-react-dom-stub$/, namespace: 'pt-react-harness' }, () => ({
            contents: 'export const createRoot = () => ({ render() {}, unmount() {} });',
            loader: 'js',
          }));
        },
      },
    ],
  });
  const b64 = Buffer.from(built.outputFiles[0].text, 'utf8').toString('base64');
  return import(`data:text/javascript;base64,${b64}`);
}

function findNodes(node, pred, acc = []) {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) {
    for (const c of node) findNodes(c, pred, acc);
    return acc;
  }
  if (pred(node)) acc.push(node);
  if (node.props?.children !== undefined) findNodes(node.props.children, pred, acc);
  return acc;
}

function findFirst(node, pred) {
  return findNodes(node, pred)[0] ?? null;
}

function collectText(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join('');
  return collectText(node.props?.children);
}

const flushTurn = () => new Promise((r) => setImmediate(r));

test('real mounted 4 edit controls register scoped/unscoped __PT_TEST__.flushBackendPoll and survive >3,500ms edit pause + two consecutive stale polls with zero bounce', async (t) => {
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    fetch: globalThis.fetch,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    settingsStore: globalThis.settingsStore,
    __PT_TEST__: globalThis.__PT_TEST__,
    __PT_HOST: globalThis.__PT_HOST,
    now: Date.now,
  };
  globalThis.requestAnimationFrame = (cb) => { cb(); return 1; };
  let fakeNow = 10_000;
  Date.now = () => fakeNow;
  const intervals = new Set();
  globalThis.window = { location: { search: "" },
    setInterval: (cb) => { intervals.add(cb); return cb; },
    clearInterval: (cb) => { intervals.delete(cb); },
    setTimeout: (cb) => { cb(); return 1; },
    clearTimeout: () => {},
    requestAnimationFrame: (cb) => { cb(); return 1; },
  };
  globalThis.document = { hidden: false, documentElement: { lang: "en" }, addEventListener() {}, removeEventListener() {} };

  let hostLimitEnabled = true;
  let hostLimitValue = 80;
  globalThis.settingsStore = {
    GetClientSetting: (key) =>
      key === 'steamos_charge_limit_enabled'
        ? [hostLimitEnabled, (v) => { hostLimitEnabled = Boolean(v); }]
        : [hostLimitValue, (v) => { hostLimitValue = Number(v); }],
  };

  const bundle = await loadRealEditControlsBundle();
  let sailingStatus = {
    supported: true,
    enabled: false,
    delta_percent: 10,
    upper_percent: 80,
    lower_percent: 70,
    native_enabled: true,
    native_limit_percent: 80,
    state: 'idle',
    updated_at: 1,
  };
  let mqttConfig = {
    enabled: false,
    host: '192.168.1.10',
    port: 1883,
    username: '',
    has_password: false,
    interval_seconds: 30,
    discovery_prefix: 'homeassistant',
    base_topic: 'power_timeline',
    device_name: 'Steam Deck',
    share_game_activity: false,
    device_id: 'deck_1',
  };
  const mqttStatus = () => ({
    state: 'disabled',
    broker: `${mqttConfig.host}:${mqttConfig.port}`,
    entity_count: 18,
    base_topic_effective: mqttConfig.base_topic,
    last_publish_ts: null,
    last_error: null,
    config: { ...mqttConfig },
  });

  globalThis.fetch = async (_path, options) => {
    const body = options?.body ? JSON.parse(options.body) : {};
    if (body.method === 'get_sailing_status' || body.method === 'update_native_charge_settings') {
      return { ok: true, status: 200, json: async () => ({ ...sailingStatus }) };
    }
    if (body.method === 'set_sailing_mode') {
      const [enabled, delta] = body.args || [false, 10];
      sailingStatus = { ...sailingStatus, enabled, delta_percent: delta, lower_percent: 80 - delta, updated_at: sailingStatus.updated_at + 1 };
      return { ok: true, status: 200, json: async () => ({ ...sailingStatus }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  bundle.host.rpcOverrides = {
    get_sailing_status: async () => ({ ...sailingStatus }),
    update_native_charge_settings: async () => ({ ...sailingStatus }),
    set_sailing_mode: async (enabled, delta) => {
      sailingStatus = { ...sailingStatus, enabled, delta_percent: delta, lower_percent: 80 - delta, updated_at: sailingStatus.updated_at + 1 };
      return { ...sailingStatus };
    },
    get_ha_mqtt_status: async () => mqttStatus(),
    set_ha_mqtt_config: async (payload) => {
      mqttConfig = { ...mqttConfig, host: payload.host ?? mqttConfig.host, port: payload.port ?? mqttConfig.port, enabled: payload.enabled ?? mqttConfig.enabled };
      return mqttStatus();
    },
  };

  // Start with legacy zero-arg __PT_TEST__.flushBackendPoll stub to prove auto-upgrade to scoped flush
  globalThis.__PT_TEST__ = { flushBackendPoll: async () => 0 };

  let stopBridge = () => {};
  let mQam = null;
  let mSail = null;
  let mFan = null;
  let mMqtt = null;
  t.after(() => {
    mQam?.unmount();
    mSail?.unmount();
    mFan?.unmount();
    mMqtt?.unmount();
    stopBridge();
    Date.now = prev.now;
    for (const [k, v] of Object.entries(prev)) {
      if (k === 'now') continue;
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  });

  stopBridge = bundle.startSailingBridge();
  await flushTurn();
  mQam = bundle.__mountComponent(bundle.ChargeLimit, { active: true, supported: true, percent: 75 });
  mSail = bundle.__mountComponent(bundle.SailingControl, {});
  mFan = bundle.__mountComponent(bundle.QamFanCurve, { chip: 60, ssd: 45, watts: 11, rpm: 2400, open: true, boardModel: 'Galileo' });
  mMqtt = bundle.__mountComponent(bundle.HaMqttSettingsPanel, { visible: true });
  await flushTurn();
  await flushTurn();

  // Verify real scope registration counts & backward-compatible unscoped flush
  assert.equal(await globalThis.__PT_TEST__.flushBackendPoll('qam-charge-limit'), 1);
  assert.equal(await globalThis.__PT_TEST__.flushBackendPoll('sailing'), 1);
  assert.equal(await globalThis.__PT_TEST__.flushBackendPoll('fan-curve'), 1);
  assert.equal(await globalThis.__PT_TEST__.flushBackendPoll('ha-mqtt'), 1);
  assert.equal(await globalThis.__PT_TEST__.flushBackendPoll('unknown-scope'), 0);
  assert.equal(await globalThis.__PT_TEST__.flushBackendPoll(), 4);

  // 1) ChargeLimit: enter edit mode & step 80 -> 68, pause >3,500ms, 2 consecutive 'qam-charge-limit' stale polls
  const qamFocusable = findFirst(mQam.tree, (n) => n.props?.['data-slot'] === 'limit_slider');
  qamFocusable.props.onClick(); // start_edit
  await flushTurn();
  for (let i = 0; i < 12; i++) {
    findFirst(mQam.tree, (n) => n.props?.['data-slot'] === 'limit_slider').props.onKeyDown({
      key: 'ArrowLeft',
      preventDefault() {},
      stopPropagation() {},
    });
  }
  assert.equal(findFirst(mQam.tree, (n) => n.props?.role === 'slider').props['aria-valuenow'], 68);
  fakeNow += 4_600; // > 3,500ms pause
  assert.equal(await globalThis.__PT_TEST__.flushBackendPoll('qam-charge-limit'), 1);
  assert.equal(findFirst(mQam.tree, (n) => n.props?.role === 'slider').props['aria-valuenow'], 68, 'ChargeLimit draft must survive poll #1 after >3.5s');
  fakeNow += 4_600;
  assert.equal(await globalThis.__PT_TEST__.flushBackendPoll('qam-charge-limit'), 1);
  assert.equal(findFirst(mQam.tree, (n) => n.props?.role === 'slider').props['aria-valuenow'], 68, 'ChargeLimit draft must survive poll #2 after >3.5s');

  // 2) SailingControl: enter edit mode & step Δ10% -> Δ17%, pause >3,500ms, 2 consecutive 'sailing' stale polls
  findFirst(mSail.tree, (n) => String(n.props?.className || '').includes('pt-qam-charge-bar')).props.onClick();
  for (let i = 0; i < 7; i++) {
    findFirst(mSail.tree, (n) => String(n.props?.className || '').includes('pt-qam-charge-bar')).props.onKeyDown({
      key: 'ArrowRight',
      preventDefault() {},
      stopPropagation() {},
    });
  }
  assert.equal(findFirst(mSail.tree, (n) => n.props?.role === 'slider').props['aria-valuenow'], 17);
  fakeNow += 5_000;
  assert.equal(await globalThis.__PT_TEST__.flushBackendPoll('sailing'), 1);
  await flushTurn();
  assert.equal(findFirst(mSail.tree, (n) => n.props?.role === 'slider').props['aria-valuenow'], 17, 'SailingControl draft must survive poll #1 after >3.5s');
  fakeNow += 5_000;
  assert.equal(await globalThis.__PT_TEST__.flushBackendPoll('sailing'), 1);
  await flushTurn();
  assert.equal(findFirst(mSail.tree, (n) => n.props?.role === 'slider').props['aria-valuenow'], 17, 'SailingControl draft must survive poll #2 after >3.5s');

  // 3) QamFanCurve: step chip point 60°C -> 81°C, pause >3,500ms, 2 consecutive 'fan-curve' telemetry polls (61°C, 62°C)
  for (let i = 0; i < 21; i++) {
    findFirst(mFan.tree, (n) => String(n.props?.className || '').includes('pt-qam-fan-focus')).props.onKeyDown({
      key: 'ArrowRight',
      preventDefault() {},
      stopPropagation() {},
    });
  }
  assert.equal(findFirst(mFan.tree, (n) => n.type === 'svg').props['data-active-chip'], 81);
  fakeNow += 4_800;
  mFan.rerender({ chip: 61, ssd: 46, watts: 12, rpm: 2500, open: true, boardModel: 'Galileo' });
  assert.equal(await globalThis.__PT_TEST__.flushBackendPoll('fan-curve'), 1);
  assert.equal(findFirst(mFan.tree, (n) => n.type === 'svg').props['data-active-chip'], 81, 'QamFanCurve 81°C draft must survive poll #1 after >3.5s');
  fakeNow += 4_800;
  mFan.rerender({ chip: 62, ssd: 47, watts: 12.5, rpm: 2600, open: true, boardModel: 'Galileo' });
  assert.equal(await globalThis.__PT_TEST__.flushBackendPoll('fan-curve'), 1);
  assert.equal(findFirst(mFan.tree, (n) => n.type === 'svg').props['data-active-chip'], 81, 'QamFanCurve 81°C draft must survive poll #2 after >3.5s');

  // 4) HaMqttSettingsPanel: expand form, edit host -> 10.10.0.42, pause >3,500ms, 2 consecutive 'ha-mqtt' polls
  findFirst(mMqtt.tree, (n) => n.props?.['data-ha-expand'] === '1').props.onClick();
  const getHostInput = () => findNodes(mMqtt.tree, (n) => n.type === 'input' && n.props?.type === 'text')[0];
  getHostInput().props.onChange({ target: { value: '10.10.0.42' } });
  assert.equal(getHostInput().props.value, '10.10.0.42');
  fakeNow += 5_500;
  assert.equal(await globalThis.__PT_TEST__.flushBackendPoll('ha-mqtt'), 1);
  await flushTurn();
  assert.equal(getHostInput().props.value, '10.10.0.42', 'HaMqttSettings draft must survive poll #1 after >3.5s');
  fakeNow += 5_500;
  assert.equal(await globalThis.__PT_TEST__.flushBackendPoll('ha-mqtt'), 1);
  await flushTurn();
  assert.equal(getHostInput().props.value, '10.10.0.42', 'HaMqttSettings draft must survive poll #2 after >3.5s');

  // Unmounting all 4 controls unregisters all listeners cleanly (0 remaining)
  mQam.unmount(); mQam = null;
  mSail.unmount(); mSail = null;
  mFan.unmount(); mFan = null;
  mMqtt.unmount(); mMqtt = null;
  stopBridge(); stopBridge = () => {};
  assert.equal(await globalThis.__PT_TEST__.flushBackendPoll(), 0);
});

test('real ChargeLimit blocks disabled writes across mid-drag external disable, 3s post-re-enable window (pre-poll & post-poll), and unconfirmed optimistic enable', async (t) => {
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    settingsStore: globalThis.settingsStore,
    now: Date.now,
  };
  let fakeNow = 20_000;
  Date.now = () => fakeNow;
  globalThis.window = { location: { search: "" }, setInterval: () => 1, clearInterval: () => {} };
  globalThis.document = { hidden: false, documentElement: { lang: "en" }, addEventListener() {}, removeEventListener() {} };

  let hostEnabled = false;
  let hostLimit = 80;
  let acceptEnableWrite = true;
  const limitWrites = [];
  globalThis.settingsStore = {
    GetClientSetting: (key) =>
      key === 'steamos_charge_limit_enabled'
        ? [hostEnabled, (v) => { if (acceptEnableWrite) hostEnabled = Boolean(v); }]
        : [hostLimit, (v) => { limitWrites.push(Number(v)); hostLimit = Number(v); }],
  };

  const bundle = await loadRealEditControlsBundle();
  t.after(() => {
    Date.now = prev.now;
    for (const [k, v] of Object.entries(prev)) {
      if (k === 'now') continue;
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  });

  async function runReEnableScenario(pollBeforePointerUp) {
    hostEnabled = false;
    hostLimit = 80;
    acceptEnableWrite = true;
    limitWrites.length = 0;

    const mounted = bundle.__mountComponent(bundle.ChargeLimit, { active: true, supported: true, percent: 75 });
    try {
      // 1) Initial enabled=false, server limit 80 -> user turns switch ON, host accepts true
      const toggle = findFirst(mounted.tree, (n) => n.type === 'input' && n.props?.type === 'checkbox');
      assert.equal(toggle.props.checked, false);
      toggle.props.onChange({ target: { checked: true } });
      assert.equal(hostEnabled, true);

      // 2) User drags slider to 72% (clientX = 144 on 200px rail -> 72%)
      const slider = () => findFirst(mounted.tree, (n) => n.props?.role === 'slider');
      slider().props.onPointerDown({ isPrimary: true, button: 0, pointerType: 'mouse', pointerId: 1, clientX: 144, clientY: 10, currentTarget: { setPointerCapture() {} } });
      assert.equal(slider().props['aria-valuenow'], 72);

      // 3) +100ms later (well inside 3,000ms window!), external sets enabled=false
      fakeNow += 100;
      hostEnabled = false;

      if (pollBeforePointerUp) {
        await bundle.flushRegisteredBackendPolls('qam-charge-limit');
      }
      slider()?.props.onPointerUp();

      const toggleAfter = findFirst(mounted.tree, (n) => n.type === 'input' && n.props?.type === 'checkbox');
      assert.equal(toggleAfter.props.checked, false, `UI switch must reflect external false (${pollBeforePointerUp ? 're-enable-poll' : 're-enable-before-poll'})`);
      assert.deepEqual(limitWrites, [], `must produce zero writeLimit calls (${pollBeforePointerUp ? 're-enable-poll' : 're-enable-before-poll'})`);
      assert.equal(hostLimit, 80);

      // Re-enabling shows confirmed value 80 restored with no leftover 72 draft
      hostEnabled = true;
      await bundle.flushRegisteredBackendPolls('qam-charge-limit');
      assert.equal(slider().props['aria-valuenow'], 80);
      assert.equal(String(findFirst(mounted.tree, (n) => n.props?.['data-slot'] === 'limit_slider').props.className).includes('is-editing'), false);
    } finally {
      mounted.unmount();
    }
  }

  // R1 exact counterexample 1: poll first then pointerUp within 100ms of re-enable
  await runReEnableScenario(true);
  // R1 exact counterexample 2: pointerUp directly before poll within 100ms of re-enable
  await runReEnableScenario(false);

  // Unconfirmed optimistic enable: host never accepts true (remains false), user drags to 72 and releases -> 0 writes, reverts to 80
  {
    hostEnabled = false;
    hostLimit = 80;
    acceptEnableWrite = false;
    limitWrites.length = 0;
    const mounted = bundle.__mountComponent(bundle.ChargeLimit, { active: true, supported: true, percent: 75 });
    try {
      const toggle = findFirst(mounted.tree, (n) => n.type === 'input' && n.props?.type === 'checkbox');
      toggle.props.onChange({ target: { checked: true } });
      assert.equal(hostEnabled, false);
      const slider = () => findFirst(mounted.tree, (n) => n.props?.role === 'slider');
      slider().props.onPointerDown({ isPrimary: true, button: 0, pointerType: 'mouse', pointerId: 2, clientX: 144, clientY: 10, currentTarget: { setPointerCapture() {} } });
      slider().props.onPointerUp();
      assert.deepEqual(limitWrites, [], 'unconfirmed optimistic enable must never grant write permission');
      assert.equal(findFirst(mounted.tree, (n) => n.type === 'input' && n.props?.type === 'checkbox').props.checked, false);
    } finally {
      mounted.unmount();
    }
  }

  // C2-02, C2-07 & C3-06: Mid-drag external disable -> move/poll while disabled -> host re-enables (with OR without pre-pointerUp poll) -> old gesture MUST NOT commit!
  // Independently splits all 3 axes (2 x 2 x 2 = 8 combinations): initiallyEnabled x observeDisableVia ('poll' vs 'pointerMove') x pollAfterReenable
  for (const initiallyEnabled of [true, false]) {
    for (const observeDisableVia of ['poll', 'pointerMove']) {
      for (const pollAfterReenable of [true, false]) {
        hostEnabled = initiallyEnabled;
        hostLimit = 80;
        acceptEnableWrite = true;
        limitWrites.length = 0;
        const mounted = bundle.__mountComponent(bundle.ChargeLimit, { active: true, supported: true, percent: 75 });
        try {
          if (!initiallyEnabled) {
            findFirst(mounted.tree, (n) => n.type === 'input' && n.props?.type === 'checkbox').props.onChange({ target: { checked: true } });
            assert.equal(hostEnabled, true);
          }
          const slider = () => findFirst(mounted.tree, (n) => n.props?.role === 'slider');
          slider().props.onPointerDown({ isPrimary: true, button: 0, pointerType: 'mouse', pointerId: 11, clientX: 144, clientY: 10, currentTarget: { setPointerCapture() {} } });
          assert.equal(slider().props['aria-valuenow'], 72);

          // External disable after 100ms
          fakeNow += 100;
          hostEnabled = false;

          if (observeDisableVia === 'poll') {
            assert.equal(await bundle.flushRegisteredBackendPolls('qam-charge-limit'), 1);
          } else {
            // Direct pointerMove while disabled without any intervening poll -> must immediately observe false, abort gesture & revert!
            slider().props.onPointerMove({ isPrimary: true, button: 0, pointerType: 'mouse', pointerId: 11, clientX: 124, clientY: 10, currentTarget: { setPointerCapture() {} } });
          }
          assert.equal(slider().props['aria-disabled'], true);
          assert.equal(findFirst(mounted.tree, (n) => n.type === 'input' && n.props?.type === 'checkbox').props.checked, false);

          // Host re-enables BEFORE user releases pointer!
          hostEnabled = true;
          if (pollAfterReenable) {
            assert.equal(await bundle.flushRegisteredBackendPolls('qam-charge-limit'), 1);
          }
          slider()?.props.onPointerUp();
          assert.deepEqual(
            limitWrites,
            [],
            `aborted drag must never commit after host re-enables (init=${initiallyEnabled}, via=${observeDisableVia}, pollAfter=${pollAfterReenable})`,
          );
          assert.equal(hostLimit, 80);
          await bundle.flushRegisteredBackendPolls('qam-charge-limit');
          assert.equal(slider().props['aria-valuenow'], 80);
        } finally {
          mounted.unmount();
        }
      }
    }
  }

  // C3-05 & C4-05: ChargeLimit enable/disable toggle writer (throws, missing, or async Promise rejection) must roll back to hostEnabled, emit 0 unhandledRejection, and suppress confirm feedback
  for (const startEnabled of [false, true]) {
    for (const mode of ['throws', 'missing', 'rejects', 'async_ok']) {
      for (const trigger of ['checkbox', 'enter_ok', 'click_activate']) {
        if (trigger !== 'checkbox' && startEnabled) continue;
        if (mode === 'async_ok' && (startEnabled || trigger !== 'click_activate')) continue;
        hostEnabled = startEnabled;
        hostLimit = 80;
        let failToggleNow = false;
        const confirmPulses = [];
        const unhandled = [];
        const onUnhandled = (reason) => { unhandled.push(String(reason)); };
        process.on('unhandledRejection', onUnhandled);
        const prevSteamClient = globalThis.SteamClient;
        globalThis.SteamClient = {
          Input: {
            TriggerSimpleHapticEvent: (_idx, loc, hType, intensity, gain) => {
              if (loc === 2) confirmPulses.push([loc, hType, intensity, gain]);
            },
          },
        };
        const prevStore = globalThis.settingsStore;
        globalThis.settingsStore = {
          GetClientSetting: (key) =>
            key === 'steamos_charge_limit_enabled'
              ? [
                  hostEnabled,
                  failToggleNow && mode === 'missing'
                    ? null
                    : (v) => {
                        if (failToggleNow && mode === 'throws') throw new Error('toggle write rejected');
                        if (failToggleNow && mode === 'rejects') return Promise.reject(new Error('async toggle rejected'));
                        if (failToggleNow && mode === 'async_ok') {
                          return Promise.resolve().then(() => {
                            hostEnabled = Boolean(v);
                          });
                        }
                        hostEnabled = Boolean(v);
                      },
                ]
              : [hostLimit, (v) => { hostLimit = Number(v); }],
        };
        const mounted = bundle.__mountComponent(bundle.ChargeLimit, { active: true, supported: true, percent: 75 });
        try {
          failToggleNow = true;
          const focusRoot = () => findFirst(mounted.tree, (n) => n.props?.['data-slot'] === 'limit_slider');
          const checkbox = () => findFirst(mounted.tree, (n) => n.type === 'input' && n.props?.type === 'checkbox');
          assert.doesNotThrow(() => {
            if (trigger === 'checkbox') {
              checkbox().props.onChange({ target: { checked: !startEnabled } });
            } else if (trigger === 'enter_ok') {
              focusRoot().props.onKeyDown({ key: 'Enter', preventDefault() {} });
            } else {
              focusRoot().props.onClick();
            }
          });
          if (mode === 'async_ok') {
            assert.deepEqual(confirmPulses, [], 'async toggle must wait for Promise resolution before confirm pulse');
          }
          await new Promise((r) => setImmediate(r));
          assert.deepEqual(unhandled, [], `ChargeLimit toggle (mode=${mode}, trigger=${trigger}) leaked unhandledRejection`);
          if (mode === 'async_ok') {
            assert.equal(checkbox().props.checked, true);
            assert.equal(confirmPulses.length, 1, 'async toggle resolve must emit 1 confirm pulse');
          } else {
            assert.equal(
              checkbox().props.checked,
              startEnabled,
              `ChargeLimit toggle (${startEnabled}->${!startEnabled}, mode=${mode}, trigger=${trigger}) must immediately roll back`,
            );
            fakeNow += 1000;
            await bundle.flushRegisteredBackendPolls('qam-charge-limit');
            assert.equal(
              checkbox().props.checked,
              startEnabled,
              `ChargeLimit toggle (${startEnabled}->${!startEnabled}, mode=${mode}, trigger=${trigger}) must stay rolled back after 1s poll`,
            );
            assert.deepEqual(confirmPulses, [], `ChargeLimit toggle failure (mode=${mode}) must emit 0 confirm pulses`);
          }
        } finally {
          process.off('unhandledRejection', onUnhandled);
          mounted.unmount();
          globalThis.settingsStore = prevStore;
          globalThis.SteamClient = prevSteamClient;
        }
      }
    }
  }

  // C2-05 & C4-05: ChargeLimit numeric writer (throws, missing, or async Promise rejection) must roll back to hostLimit=80, clear pending/editing, emit 0 unhandledRejection, and suppress confirm feedback
  for (const mode of ['throws', 'missing', 'rejects', 'async_ok']) {
    hostEnabled = true;
    hostLimit = 80;
    limitWrites.length = 0;
    const confirmPulses = [];
    const unhandled = [];
    const onUnhandled = (reason) => { unhandled.push(String(reason)); };
    process.on('unhandledRejection', onUnhandled);
    const prevSteamClient = globalThis.SteamClient;
    globalThis.SteamClient = {
      Input: {
        TriggerSimpleHapticEvent: (_idx, loc, hType, intensity, gain) => {
          if (loc === 2) confirmPulses.push([loc, hType, intensity, gain]);
        },
      },
    };
    const prevStore = globalThis.settingsStore;
    globalThis.settingsStore = {
      GetClientSetting: (key) =>
        key === 'steamos_charge_limit_enabled'
          ? [hostEnabled, (v) => { hostEnabled = Boolean(v); }]
          : [
              hostLimit,
              mode === 'missing'
                ? null
                : (v) => {
                    if (mode === 'throws') throw new Error('write rejected');
                    if (mode === 'rejects') return Promise.reject(new Error('numeric rejected'));
                    return Promise.resolve().then(() => {
                      limitWrites.push(Number(v));
                      hostLimit = Number(v);
                    });
                  },
            ],
    };
    const mounted = bundle.__mountComponent(bundle.ChargeLimit, { active: true, supported: true, percent: 75 });
    try {
      const slider = () => findFirst(mounted.tree, (n) => n.props?.role === 'slider');
      slider().props.onPointerDown({ isPrimary: true, button: 0, pointerType: 'mouse', pointerId: 21, clientX: 144, clientY: 10, currentTarget: { setPointerCapture() {} } });
      assert.equal(slider().props['aria-valuenow'], 72);
      assert.doesNotThrow(() => {
        slider().props.onPointerUp();
      });
      if (mode === 'async_ok') {
        assert.deepEqual(confirmPulses, [], 'async numeric writer must wait for Promise resolution before confirm pulse');
      }
      await new Promise((r) => setImmediate(r));
      assert.deepEqual(unhandled, [], `ChargeLimit numeric writer (${mode}) leaked unhandledRejection`);
      if (mode === 'async_ok') {
        assert.equal(slider().props['aria-valuenow'], 72);
        assert.deepEqual(limitWrites, [72]);
        assert.equal(confirmPulses.length, 1, 'async numeric writer resolve must emit 1 confirm pulse');
      } else {
        assert.equal(slider().props['aria-valuenow'], 80, `ChargeLimit must roll back to 80 when writer ${mode}`);
        fakeNow += 1000;
        await bundle.flushRegisteredBackendPolls('qam-charge-limit');
        assert.equal(slider().props['aria-valuenow'], 80, `ChargeLimit must stay at 80 after 1s poll when writer ${mode}`);
        assert.equal(String(findFirst(mounted.tree, (n) => n.props?.['data-slot'] === 'limit_slider').props.className).includes('is-editing'), false);
        assert.deepEqual(confirmPulses, [], `ChargeLimit must NOT play confirm feedback when writer ${mode}`);
      }
    } finally {
      process.off('unhandledRejection', onUnhandled);
      mounted.unmount();
      globalThis.settingsStore = prevStore;
      globalThis.SteamClient = prevSteamClient;
    }
  }

  // Normal enabled drag-commit & post-re-enable valid drag-commit still write [72] cleanly when host remains enabled
  {
    hostEnabled = false;
    hostLimit = 80;
    acceptEnableWrite = true;
    limitWrites.length = 0;
    const mounted = bundle.__mountComponent(bundle.ChargeLimit, { active: true, supported: true, percent: 75 });
    try {
      findFirst(mounted.tree, (n) => n.type === 'input' && n.props?.type === 'checkbox').props.onChange({ target: { checked: true } });
      const slider = () => findFirst(mounted.tree, (n) => n.props?.role === 'slider');
      slider().props.onPointerDown({ isPrimary: true, button: 0, pointerType: 'mouse', pointerId: 3, clientX: 144, clientY: 10, currentTarget: { setPointerCapture() {} } });
      fakeNow += 100;
      slider().props.onPointerUp();
      assert.deepEqual(limitWrites, [72]);
      assert.equal(slider().props['aria-valuenow'], 72);
    } finally {
      mounted.unmount();
    }
  }
});

test('real SailingControl immediately rolls back to confirmed serverDelta when RPC rejects on unchanged serverDelta', async (t) => {
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    fetch: globalThis.fetch,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    settingsStore: globalThis.settingsStore,
    __PT_HOST: globalThis.__PT_HOST,
  };
  globalThis.requestAnimationFrame = (cb) => { cb(); return 1; };
  globalThis.window = { location: { search: "" }, setInterval: () => 1, clearInterval: () => {} };
  globalThis.document = { hidden: false, documentElement: { lang: "en" }, addEventListener() {}, removeEventListener() {} };
  globalThis.settingsStore = { GetClientSetting: (k) => [k.endsWith('_enabled') ? true : 80] };

  const bundle = await loadRealEditControlsBundle();
  const status = {
    supported: true,
    enabled: false,
    delta_percent: 10,
    upper_percent: 80,
    lower_percent: 70,
    native_enabled: true,
    native_limit_percent: 80,
    state: 'idle',
    updated_at: 1,
  };
  globalThis.fetch = async (_path, options) => {
    const body = options?.body ? JSON.parse(options.body) : {};
    if (body.method === 'get_sailing_status' || body.method === 'update_native_charge_settings') {
      return { ok: true, status: 200, json: async () => ({ ...status }) };
    }
    if (body.method === 'set_sailing_mode') {
      return { ok: false, status: 500, json: async () => ({ error: 'ec_write_rejected' }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  bundle.host.rpcOverrides = {
    get_sailing_status: async () => ({ ...status }),
    update_native_charge_settings: async () => ({ ...status }),
    set_sailing_mode: async () => {
      throw new Error('ec_write_rejected');
    },
  };

  let stop = () => {};
  let mounted = null;
  t.after(() => {
    mounted?.unmount();
    stop();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  });

  stop = bundle.startSailingBridge();
  await flushTurn();
  mounted = bundle.__mountComponent(bundle.SailingControl, {});
  await flushTurn();

  // Enter edit mode, step Δ10% -> Δ18%, press OK to commit -> RPC rejects -> immediately rolls back to Δ10% & idle
  const rootCard = () => findFirst(mounted.tree, (n) => String(n.props?.className || '').includes('pt-qam-charge-bar'));
  const slider = () => findFirst(mounted.tree, (n) => n.props?.role === 'slider');
  rootCard().props.onClick(); // start_edit
  for (let i = 0; i < 8; i++) {
    rootCard().props.onKeyDown({ key: 'ArrowRight', preventDefault() {}, stopPropagation() {} });
  }
  assert.equal(slider().props['aria-valuenow'], 18);
  assert.equal(String(rootCard().props.className).includes('is-editing'), true);

  rootCard().props.onClick(); // commit
  await flushTurn();
  await flushTurn();

  assert.equal(slider().props['aria-valuenow'], 10, 'SailingControl must roll back from 18 to serverDelta=10 after failed commit');
  assert.equal(String(rootCard().props.className).includes('is-editing'), false);
});

test('real HaMqttSettingsPanel rolls back ordinary save failure & editing-toggle failure, and preserves newer draft typed during in-flight save', async (t) => {
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    __PT_HOST: globalThis.__PT_HOST,
  };
  globalThis.requestAnimationFrame = (cb) => { cb(); return 1; };
  globalThis.window = { location: { search: "" },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: (cb) => { cb(); return 1; },
    clearTimeout: () => {},
  };
  globalThis.document = { hidden: false, documentElement: { lang: "en" }, addEventListener() {}, removeEventListener() {} };

  const bundle = await loadRealEditControlsBundle();
  let serverConfig = {
    enabled: false,
    host: 'old.local',
    port: 1883,
    username: '',
    has_password: false,
    interval_seconds: 30,
    discovery_prefix: 'homeassistant',
    base_topic: 'power_timeline',
    device_name: 'Steam Deck',
    share_game_activity: false,
    device_id: 'deck_1',
  };
  const makeStatus = () => ({
    state: serverConfig.enabled ? 'connected' : 'disabled',
    broker: `${serverConfig.host}:${serverConfig.port}`,
    entity_count: 18,
    base_topic_effective: serverConfig.base_topic,
    last_publish_ts: null,
    last_error: null,
    config: { ...serverConfig },
  });

  let setConfigImpl = async () => {
    throw new Error('broker_save_failed');
  };
  bundle.host.rpcOverrides = {
    get_ha_mqtt_status: async () => makeStatus(),
    set_ha_mqtt_config: async (payload) => setConfigImpl(payload),
  };

  let mounted = null;
  t.after(() => {
    mounted?.unmount();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  });

  mounted = bundle.__mountComponent(bundle.HaMqttSettingsPanel, { visible: true });
  await flushTurn();
  await flushTurn();

  // Expand form
  findFirst(mounted.tree, (n) => n.props?.['data-ha-expand'] === '1').props.onClick();
  const hostInput = () => findNodes(mounted.tree, (n) => n.type === 'input' && n.props?.type === 'text')[0];
  const enableBtn = () => findFirst(mounted.tree, (n) => n.props?.['data-ha-enable'] === '1');
  const saveBtn = () => findFirst(mounted.tree, (n) => n.props?.['data-ha-save'] === '1');

  assert.equal(hostInput().props.value, 'old.local');
  assert.equal(enableBtn().props['aria-pressed'], false);

  // 1) Ordinary save failure: edit old.local -> new.local, click Save -> rejects -> reverts to old.local
  hostInput().props.onChange({ target: { value: 'new.local' } });
  assert.equal(hostInput().props.value, 'new.local');
  saveBtn().props.onClick();
  await flushTurn();
  await flushTurn();
  assert.equal(hostInput().props.value, 'old.local', 'failed ordinary MQTT save must restore confirmed host');
  assert.equal(enableBtn().props['aria-pressed'], false);

  // 2) Toggle failure while editing: edit old.local -> staged.local, click Enable switch -> rejects -> UI enabled matches server false & host reverts to old.local
  hostInput().props.onChange({ target: { value: 'staged.local' } });
  assert.equal(hostInput().props.value, 'staged.local');
  enableBtn().props.onClick();
  await flushTurn();
  await flushTurn();
  assert.equal(enableBtn().props['aria-pressed'], false, 'failed toggle while editing must revert switch to server enabled=false');
  assert.equal(hostInput().props.value, 'old.local', 'failed toggle while editing must revert submitted fields to server state');
  await bundle.flushRegisteredBackendPolls('ha-mqtt');
  await flushTurn();
  assert.equal(enableBtn().props['aria-pressed'], false);
  assert.equal(hostInput().props.value, 'old.local');

  // 3a) Continue typing during in-flight save (save of first.local SUCCEEDS after user already typed second.local):
  let resolveFirstSave;
  setConfigImpl = (payload) =>
    new Promise((resolve) => {
      resolveFirstSave = () => {
        serverConfig = { ...serverConfig, host: payload.host ?? serverConfig.host };
        resolve(makeStatus());
      };
    });
  hostInput().props.onChange({ target: { value: 'first.local' } });
  saveBtn().props.onClick();
  await flushTurn();
  // Input remains editable during in-flight save; user types second.local before ACK
  assert.equal(Boolean(hostInput().props.disabled), false);
  hostInput().props.onChange({ target: { value: 'second.local' } });
  assert.equal(hostInput().props.value, 'second.local');

  resolveFirstSave();
  await flushTurn();
  await flushTurn();
  assert.equal(hostInput().props.value, 'second.local', 'older save ACK for first.local must NOT clobber newer draft second.local');

  // Consecutive stale polls still keep newer draft second.local intact!
  await bundle.flushRegisteredBackendPolls('ha-mqtt');
  await flushTurn();
  await bundle.flushRegisteredBackendPolls('ha-mqtt');
  await flushTurn();
  assert.equal(hostInput().props.value, 'second.local');

  // 3b) Continue typing during in-flight save (save of second.local FAILS after user already typed third.local):
  let rejectSecondSave;
  setConfigImpl = () =>
    new Promise((_resolve, reject) => {
      rejectSecondSave = () => reject(new Error('timeout'));
    });
  saveBtn().props.onClick();
  await flushTurn();
  hostInput().props.onChange({ target: { value: 'third.local' } });
  assert.equal(hostInput().props.value, 'third.local');
  rejectSecondSave();
  await flushTurn();
  await flushTurn();
  assert.equal(hostInput().props.value, 'third.local', 'older save failure must NOT clobber newer draft third.local');

  // 4) C2-06: Cross-field edit during in-flight save failure:
  // Server confirmed = ("old-base.local", 1883, false).
  // Submit ("first.local", 1883, false/true); while in flight, user edits ONLY port -> "2883"; save FAILS.
  // Unedited submitted host & enabled MUST roll back to ("old-base.local", false) while newer port draft "2883" survives two >5.5s polls!
  for (const viaToggle of [false, true]) {
    serverConfig = { ...serverConfig, enabled: false, host: 'old-base.local', port: 1883 };
    let rejectCross;
    setConfigImpl = () =>
      new Promise((_resolve, reject) => {
        rejectCross = () => reject(new Error('cross_field_save_failed'));
      });
    const mCross = bundle.__mountComponent(bundle.HaMqttSettingsPanel, { visible: true });
    try {
      await flushTurn();
      await flushTurn();
      findFirst(mCross.tree, (n) => n.props?.['data-ha-expand'] === '1').props.onClick();
      const cHost = () => findNodes(mCross.tree, (n) => n.type === 'input' && n.props?.type === 'text')[0];
      const cPort = () => findNodes(mCross.tree, (n) => n.type === 'input' && n.props?.type === 'text')[1];
      const cEn = () => findFirst(mCross.tree, (n) => n.props?.['data-ha-enable'] === '1');
      const cSave = () => findFirst(mCross.tree, (n) => n.props?.['data-ha-save'] === '1');

      cHost().props.onChange({ target: { value: 'first.local' } });
      if (viaToggle) {
        cEn().props.onClick();
      } else {
        cSave().props.onClick();
      }
      await flushTurn();
      // While save is in flight, user modifies ONLY port -> 2883
      cPort().props.onChange({ target: { value: '2883' } });
      assert.equal(cPort().props.value, '2883');

      rejectCross();
      await flushTurn();
      await flushTurn();

      assert.equal(cHost().props.value, 'old-base.local', `cross-field failed save (viaToggle=${viaToggle}) must roll back unedited submitted host`);
      assert.equal(cPort().props.value, '2883', `cross-field failed save (viaToggle=${viaToggle}) must preserve newly edited port`);
      assert.equal(cEn().props['aria-pressed'], false, `cross-field failed save (viaToggle=${viaToggle}) must roll back enabled`);

      await bundle.flushRegisteredBackendPolls('ha-mqtt');
      await flushTurn();
      await bundle.flushRegisteredBackendPolls('ha-mqtt');
      await flushTurn();
      assert.equal(cHost().props.value, 'old-base.local');
      assert.equal(cPort().props.value, '2883');
      assert.equal(cEn().props['aria-pressed'], false);
    } finally {
      mCross.unmount();
    }
  }
});
