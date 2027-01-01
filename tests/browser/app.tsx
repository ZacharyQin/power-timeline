import { SubscriptionRef } from 'effect';
import React, { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { callable, host, publish, request } from './decky-api';

const meta = await request('/fixture/meta');
host.now = meta.now;
host.clockOffsetMs = 0;
// Visibility, language and time belong to this synthetic host, not the operator's tab.
host.visible = true;
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => host.visible ? 'visible' : 'hidden' });
Object.defineProperty(document, 'hidden', { configurable: true, get: () => !host.visible });
Object.defineProperty(navigator, 'language', { configurable: true, get: () => 'en-US' });
Object.defineProperty(navigator, 'languages', { configurable: true, get: () => ['en-US'] });
const RealDate = Date;
const currentHostNowMs = () => Math.round(host.now * 1000 + (host.clockOffsetMs ?? 0));
class FixtureDate extends RealDate {
  constructor(...args) { super(...(args.length ? args : [currentHostNowMs()])); }
  static now() { return currentHostNowMs(); }
}
globalThis.Date = FixtureDate;
// Synthetic Steam FocusNavController row traversal for horizontal session pill strips
document.addEventListener('keydown', (event: KeyboardEvent) => {
  if (event.defaultPrevented || (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft')) return;
  const active = document.activeElement as HTMLElement | null;
  if (!active) return;
  const row = active.closest<HTMLElement>('.pt-sess-tabs');
  if (!row) return;
  const pills = Array.from(row.querySelectorAll<HTMLElement>('button.pt-sess-pill:not([disabled])'));
  const idx = pills.indexOf(active);
  if (idx < 0) return;
  const next = pills[idx + (event.key === 'ArrowRight' ? 1 : -1)];
  if (!next) return;
  event.preventDefault();
  next.focus({ preventScroll: true });
});
const settings = { steamos_charge_limit_enabled: true, steamos_charge_limit: 80 };
host.settingWrites = [];
host.settingReads = [];
host.editHoldDispatches = [];
let suppressEditHoldProbeSetState = false;
let lastObservedUseRefObj: { current: any } | null = null;
let cachedEditHoldCovEntry: any = undefined;
const setStateWrapperCache = new WeakMap<Function, any>();
const EDIT_HOLD_PROBE_SENTINEL = Symbol('edit_hold_reducer_probe');

function snapshotEditHoldCoverage() {
  if (cachedEditHoldCovEntry === undefined) {
    const covRoot = (globalThis as any).__coverage__;
    if (!covRoot || typeof covRoot !== 'object') return null;
    cachedEditHoldCovEntry = null;
    for (const [file, entry] of Object.entries<any>(covRoot)) {
      if (file.endsWith('/useEditHoldSync.ts') && entry) {
        cachedEditHoldCovEntry = entry;
        break;
      }
    }
  }
  const entry = cachedEditHoldCovEntry;
  if (!entry) return null;
  const bCopy: Record<string, number[]> = {};
  for (const [bk, bv] of Object.entries<number[]>(entry.b ?? {})) {
    bCopy[bk] = Array.isArray(bv) ? [...bv] : bv;
  }
  return [{ entry, s: { ...(entry.s ?? {}) }, f: { ...(entry.f ?? {}) }, b: bCopy }];
}

function restoreEditHoldCoverage(snaps: ReturnType<typeof snapshotEditHoldCoverage>) {
  if (!snaps) return;
  for (const snap of snaps) {
    Object.assign(snap.entry.s, snap.s);
    Object.assign(snap.entry.f, snap.f);
    for (const [bk, bv] of Object.entries(snap.b)) {
      if (Array.isArray(snap.entry.b?.[bk]) && Array.isArray(bv)) {
        snap.entry.b[bk].splice(0, snap.entry.b[bk].length, ...bv);
      }
    }
  }
}

function probeActualReducerPollTickInput(
  fn: (...args: any[]) => any,
  boundStateRef: { current: any } | null,
  prevBefore: any,
  action: Record<string, unknown>,
): { reducerVerified: boolean; reducerActionValue: unknown } {
  if (!boundStateRef || action.type !== 'poll_tick') {
    return { reducerVerified: false, reducerActionValue: undefined };
  }
  const realAfter = boundStateRef.current;
  const covSnap = snapshotEditHoldCoverage();
  suppressEditHoldProbeSetState = true;
  try {
    // Probe 1: idle state + exact unmodified action -> settled.shown exposes actual action.value consumed by reduceEditHoldState
    boundStateRef.current = {
      phase: 'idle',
      shown: EDIT_HOLD_PROBE_SENTINEL,
      baseline: prevBefore?.baseline ?? null,
      pendingValue: null,
      pendingUntil: 0,
    };
    const idleOut = fn(action);
    const idleOk = Boolean(
      idleOut &&
        typeof idleOut === 'object' &&
        idleOut.phase === 'idle' &&
        idleOut.shown !== EDIT_HOLD_PROBE_SENTINEL,
    );
    let reducerVerified = idleOk;
    let reducerActionValue: unknown = idleOk ? idleOut.shown : undefined;

    // Probe 2 & Probe 3: when real state was in editing phase, also uncover in-hook mutations conditioned on prev.phase === "editing"
    // (including mutations additionally conditioned on action.externalEnabled === true)
    if (prevBefore && typeof prevBefore === 'object' && prevBefore.phase === 'editing' && action.externalEnabled !== false) {
      boundStateRef.current = prevBefore;
      const abortOut = fn({ ...action, externalEnabled: false });
      if (!abortOut || typeof abortOut !== 'object' || abortOut.phase !== 'idle' || abortOut.shown === EDIT_HOLD_PROBE_SENTINEL) {
        reducerVerified = false;
        reducerActionValue = undefined;
      } else if (!Object.is(abortOut.shown, action.value)) {
        reducerActionValue = abortOut.shown;
      }

      let phaseReads = 0;
      const getterPrev: Record<string, unknown> = {
        shown: EDIT_HOLD_PROBE_SENTINEL,
        baseline: EDIT_HOLD_PROBE_SENTINEL,
        pendingValue: null,
        pendingUntil: 0,
      };
      Object.defineProperty(getterPrev, 'phase', {
        enumerable: true,
        configurable: true,
        get() {
          phaseReads += 1;
          return phaseReads === 1 ? 'editing' : 'idle';
        },
      });
      boundStateRef.current = getterPrev;
      const splitOut = fn(action);
      if (splitOut !== getterPrev) {
        if (!splitOut || typeof splitOut !== 'object') {
          reducerVerified = false;
          reducerActionValue = undefined;
        } else if (splitOut.shown !== EDIT_HOLD_PROBE_SENTINEL) {
          if (splitOut.phase !== 'idle') {
            reducerVerified = false;
            reducerActionValue = undefined;
          } else if (!Object.is(splitOut.shown, action.value)) {
            reducerActionValue = splitOut.shown;
          }
        } else if (splitOut.baseline !== EDIT_HOLD_PROBE_SENTINEL) {
          if (!Object.is(splitOut.baseline, action.value)) {
            reducerActionValue = splitOut.baseline;
          }
        } else {
          reducerVerified = false;
          reducerActionValue = undefined;
        }
      }
    }

    return { reducerVerified, reducerActionValue };
  } catch {
    return { reducerVerified: false, reducerActionValue: undefined };
  } finally {
    boundStateRef.current = realAfter;
    suppressEditHoldProbeSetState = false;
    restoreEditHoldCoverage(covSnap);
  }
}

const origUseState = React.useState;
React.useState = function patchedUseState(...sArgs: any[]) {
  const tuple = (origUseState as any)(...sArgs);
  const rawSetter = tuple[1];
  if (typeof rawSetter !== 'function') return tuple;
  let wrappedSetter = setStateWrapperCache.get(rawSetter);
  if (!wrappedSetter) {
    wrappedSetter = (...uArgs: any[]) => {
      if (suppressEditHoldProbeSetState) return;
      return rawSetter(...uArgs);
    };
    setStateWrapperCache.set(rawSetter, wrappedSetter);
  }
  return [tuple[0], wrappedSetter];
} as typeof React.useState;

function isEditHoldStateRecord(val: unknown): boolean {
  return Boolean(
    val &&
      typeof val === 'object' &&
      'phase' in val &&
      'shown' in val &&
      'baseline' in val &&
      'pendingValue' in val &&
      'pendingUntil' in val,
  );
}

const origUseRef = React.useRef;
React.useRef = function patchedUseRef(...rArgs: any[]) {
  const refObj = (origUseRef as any)(...rArgs);
  if (refObj && isEditHoldStateRecord(refObj.current)) {
    lastObservedUseRefObj = refObj;
  }
  return refObj;
} as typeof React.useRef;

const origUseCallback = React.useCallback;
React.useCallback = function patchedUseCallback<T extends (...args: any[]) => any>(fn: T, deps: React.DependencyList): T {
  if (!Array.isArray(deps) || deps.length !== 0) {
    return origUseCallback(fn, deps);
  }
  const renderStack = new Error().stack ?? '';
  if (!/\buseEditHoldSync\b/.test(renderStack)) {
    return origUseCallback(fn, deps);
  }
  const boundStateRef = lastObservedUseRefObj;
  const owner: 'QamChargeLimit' | 'SailingControl' | 'other' =
    /\bChargeLimit\b/.test(renderStack)
      ? 'QamChargeLimit'
      : /\bSailingControl\b/.test(renderStack)
        ? 'SailingControl'
        : 'other';
  const wrapped = ((...args: any[]) => {
    const action = args[0];
    const prevBefore = boundStateRef ? boundStateRef.current : null;
    const result = fn(...args);
    if (action && typeof action === 'object' && typeof (action as { type?: unknown }).type === 'string') {
      const dispatchStack = new Error().stack ?? '';
      const probe =
        owner === 'QamChargeLimit' || owner === 'SailingControl'
          ? probeActualReducerPollTickInput(fn, boundStateRef, prevBefore, action as Record<string, unknown>)
          : { reducerVerified: false, reducerActionValue: undefined };
      host.editHoldDispatches.push({
        owner,
        callerInQam: owner === 'QamChargeLimit' && !/\bSailingControl\b/.test(dispatchStack),
        callerInSailing: owner === 'SailingControl' && !/\bChargeLimit\b/.test(dispatchStack),
        action: { ...(action as Record<string, unknown>) },
        reducerVerified: probe.reducerVerified,
        reducerActionValue: probe.reducerActionValue,
        prevState: prevBefore && typeof prevBefore === 'object' ? { ...(prevBefore as Record<string, unknown>) } : null,
        nextState: result && typeof result === 'object' ? { ...(result as Record<string, unknown>) } : null,
        at: Date.now(),
      });
    }
    return result;
  }) as T;
  return origUseCallback(wrapped, deps);
};
let mountedReactRoot: any = null;
function fiberSubtreeContainsDom(rootFiber: any, targetDom: Element): boolean {
  if (!rootFiber) return false;
  const stack: any[] = [rootFiber];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    if (node.stateNode === targetDom) return true;
    // Do not cross into sibling branches above rootFiber; only descend children (and children's siblings)
    let child = node.child;
    while (child) {
      stack.push(child);
      child = child.sibling;
    }
  }
  return false;
}
function isTimelineChartProps(props: any): props is { timeline: Record<string, unknown> } {
  return Boolean(
    props &&
      typeof props === 'object' &&
      'timeline' in props &&
      props.timeline &&
      typeof props.timeline === 'object' &&
      ('showGames' in props || 'v3' in props || 'hardware' in props),
  );
}
function extractMountedTimelineProp(chartRoot: Element | null): Record<string, unknown> | null {
  if (!chartRoot || !chartRoot.isConnected) return null;
  const committedHostRoot = mountedReactRoot?._internalRoot?.current;
  if (committedHostRoot) {
    const stack: any[] = [committedHostRoot];
    let matchedTimeline: Record<string, unknown> | null = null;
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) continue;
      if (isTimelineChartProps(node.memoizedProps) && fiberSubtreeContainsDom(node, chartRoot)) {
        matchedTimeline = node.memoizedProps.timeline;
      }
      let child = node.child;
      while (child) {
        stack.push(child);
        child = child.sibling;
      }
    }
    if (matchedTimeline) return matchedTimeline;
  }
  return null;
}
function classifySettingReadCaller(stack: string): 'QamChargeLimit' | 'SailingBridge' | 'other' {
  if (/\breadClientSetting\b/.test(stack) && !/\breadHostSteamChargeSettings\b/.test(stack)) {
    return 'QamChargeLimit';
  }
  if (/\breadHostSteamChargeSettings\b/.test(stack)) {
    return 'SailingBridge';
  }
  return 'other';
}
globalThis.settingsStore = {
  GetClientSetting(key) {
    const current = settings[key];
    const caller = classifySettingReadCaller(new Error().stack ?? '');
    host.settingReads.push({ key, value: current, caller, at: Date.now() });
    return [current, value => { settings[key] = value; host.settingWrites.push({ key, value }); }];
  },
};
host.metadata = true;
host.metadataCopies = new URLSearchParams(location.search).get('metadata-copies') === '1';
host.testID = new URLSearchParams(location.search).get('test');
(globalThis as { __PT_DEV_PREVIEW__?: boolean }).__PT_DEV_PREVIEW__ =
  !host.testID || new URLSearchParams(location.search).get('dev') === '1';
window.App = { m_CurrentUser: { strSteamID: '76561197960265729' } };
const applications = new Map([[10, { appid: 10, display_name: 'Fixture Orbit (Steam)' }], [20, { appid: 20, display_name: 'Fixture Harbor (Steam)' }]]);
window.appStore = {
  GetAppOverviewByAppID(id) {
    const app = host.metadata ? applications.get(id) : null;
    return app ? host.metadataCopies ? { ...app } : app : null;
  },
  GetIconURLForApp(app) { return app.appid === 10 ? '/customimages/10_icon.png' : null; },
  GetCustomImageURLs(app) { return app.appid === 10 ? ['/customimages/10_icon.png'] : []; },
};
globalThis.SteamClient = { Input: { TriggerSimpleHapticEvent() {}, RegisterForControllerListChanges(callback) { callback([{ nControllerIndex: 0, eControllerType: 4 }]); return { unregister() {} }; } } };
window.addEventListener('error', event => host.errors.push(event.message));
window.addEventListener('unhandledrejection', event => host.errors.push(String(event.reason?.stack ?? event.reason)));
const { notifyDevPreviewEnvironmentChanged, setDevDevicePreview } = await import('../../src/devPreview');
const powerStatusMod = await import('../../src/powerStatus');
const nativeCompatMod = await import('../../src/nativeCompat');
const fanUiStateMod = await import('../../src/fanUiState');
const deviceVisualProfileMod = await import('../../src/deviceVisualProfile');
const qamHardwareStateMod = await import('../../src/qamHardwareState');
const gamepadTesterMod = await import('../../src/GamepadTesterPage');
const componentsMod = await import('../../src/components');
const sailingMod = await import('../../src/sailing');
const { sailingViewRef } = sailingMod;
const editHoldSyncMod = await import('../../src/useEditHoldSync');
const { flushRegisteredBackendPolls } = editHoldSyncMod;
const { invalidateQueries, readQueryCache, receiveSnapshot } = await import('../../src/data');
const { getView, rangeBucket } = await import('../../src/viewState');
host.compat = {
  powerStatus: powerStatusMod,
  nativeCompat: nativeCompatMod,
  fanUiState: fanUiStateMod,
  deviceVisualProfile: deviceVisualProfileMod,
  qamHardwareState: qamHardwareStateMod,
  gamepadTester: gamepadTesterMod,
  components: componentsMod,
  sailing: sailingMod,
  useEditHoldSync: editHoldSyncMod,
};
host.setDevPreset = setDevDevicePreview;
host.setDevPreview = (enabled: boolean) => {
  (globalThis as { __PT_DEV_PREVIEW__?: boolean }).__PT_DEV_PREVIEW__ = Boolean(enabled);
  if (!enabled) setDevDevicePreview('auto');
  notifyDevPreviewEnvironmentChanged();
};
const { powerApp } = await import('../../src/liveRuntime');
(window as any).__PT_TEST__ = {
  flushBackendPoll: () => flushRegisteredBackendPolls(),
  createCallableProbe: (method: string) => callable(method),
  advanceClockMs: (ms: number) => {
    if (!Number.isFinite(ms) || ms < 0) throw new Error(`Invalid advanceClockMs: ${ms}`);
    host.clockOffsetMs = (host.clockOffsetMs ?? 0) + ms;
    return Date.now();
  },
  resetClockOffset: () => {
    host.clockOffsetMs = 0;
    return Date.now();
  },
  receiveSnapshot,
  invalidateQueries,
  refreshTelemetry: () => powerApp.refreshNow(),
  getSailingSnapshot: () => SubscriptionRef.getUnsafe(sailingViewRef),
  getViewState: () => getView(),
  getExpectedTimelineBucket: () => rangeBucket(getView().range),
  getActiveTimelineQueryData: () => {
    const current = getView();
    return readQueryCache(`timeline:${current.range}`) ?? null;
  },
  getMountedTimelineChartState: () => {
    const panel = document.querySelector('.pt-timeline .pt-chart-panel');
    const chartEl = panel?.querySelector('.pt-timeline-chart') ?? null;
    if (!panel || !chartEl || !chartEl.isConnected) return null;
    const parseSvgMoveLineVertices = (rawD: string): Array<{ cmd: 'M' | 'L'; x: number; y: number }> | null => {
      const trimmed = rawD.trim();
      if (!trimmed) return [];
      const tokenRe = /([ML])\s*(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s+(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/gi;
      if (trimmed.replace(tokenRe, '').trim().length > 0) return null;
      const vertices: Array<{ cmd: 'M' | 'L'; x: number; y: number }> = [];
      tokenRe.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = tokenRe.exec(trimmed)) !== null) {
        const vx = Number(m[2]);
        const vy = Number(m[3]);
        if (!Number.isFinite(vx) || !Number.isFinite(vy)) return null;
        vertices.push({ cmd: m[1].toUpperCase() as 'M' | 'L', x: vx, y: vy });
      }
      return vertices.length > 0 ? vertices : null;
    };
    const extractPrimarySeriesPlot = (svgRoot: Element | null, fixedMaximum?: number) => {
      if (!svgRoot) return null;
      const primaryPaths = Array.from(
        svgRoot.querySelectorAll(':scope > g > path[fill="none"][stroke="currentColor"]'),
      ).filter((p) => {
        const sw = p.getAttribute('stroke-width');
        return (sw === '1.8' || sw === null) && (p.getAttribute('d') ?? '').trim().startsWith('M ');
      });
      if (primaryPaths.length === 0) return null;
      const primaryPath = primaryPaths[0];
      const seriesGroup = primaryPath.parentElement;
      const clipSvg = seriesGroup?.querySelector(':scope > svg[x][y][width][height]') ?? null;
      const left = Number(clipSvg?.getAttribute('x') ?? Number.NaN);
      const top = Number(clipSvg?.getAttribute('y') ?? Number.NaN);
      const width = Number(clipSvg?.getAttribute('width') ?? Number.NaN);
      const height = Number(clipSvg?.getAttribute('height') ?? Number.NaN);
      let maximum = fixedMaximum ?? Number.NaN;
      if (!Number.isFinite(maximum)) {
        for (const txt of svgRoot.querySelectorAll(':scope > g > text')) {
          const m = /^(\d+(?:\.\d+)?)W$/.exec((txt.textContent ?? '').trim());
          if (m) {
            const parsed = Number(m[1]);
            if (Number.isFinite(parsed) && parsed > 0) {
              maximum = parsed;
              break;
            }
          }
        }
      }
      const vertices = parseSvgMoveLineVertices(primaryPath.getAttribute('d') ?? '');
      if (
        vertices === null ||
        !Number.isFinite(left) ||
        !Number.isFinite(top) ||
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        !Number.isFinite(maximum)
      ) {
        return null;
      }
      return { left, top, width, height, maximum, vertices };
    };
    const batSvg = chartEl.querySelector('.pt-v3-chart-well-inner.bat > svg');
    const powSvg = chartEl.querySelector('.pt-v3-chart-well-inner.pow > svg');
    const batStrokePaths = batSvg
      ? Array.from(batSvg.querySelectorAll(':scope > g > path[fill="none"][stroke="currentColor"]')).filter(
          (p) => (p.getAttribute('d') ?? '').trim().startsWith('M '),
        )
      : [];
    const powStrokePaths = powSvg
      ? Array.from(powSvg.querySelectorAll(':scope > g > path[fill="none"][stroke="currentColor"]')).filter(
          (p) => (p.getAttribute('d') ?? '').trim().startsWith('M '),
        )
      : [];
    return {
      connected: true,
      timeline: extractMountedTimelineProp(chartEl),
      batAriaLabel: batSvg?.getAttribute('aria-label') ?? '',
      batStrokePathCount: batStrokePaths.length,
      powStrokePathCount: powStrokePaths.length,
      batPlot: extractPrimarySeriesPlot(batSvg, 100),
      powPlot: extractPrimarySeriesPlot(powSvg),
      batValText: chartEl.querySelector('.pt-v3-chart-block.bat .pt-v3-chart-val')?.textContent?.trim() ?? '',
      powValText: chartEl.querySelector('.pt-v3-chart-block.pow .pt-v3-chart-val')?.textContent?.trim() ?? '',
    };
  },
  setClientSetting: (key: string, value: boolean | number) => { (settings as Record<string, unknown>)[key] = value; },
  getClientSetting: (key: string) => (settings as Record<string, unknown>)[key],
};
const { default: factory } = await import('../../src/index');
const plugin = factory();
function App() {
  const path = useSyncExternalStore(callback => { host.subscribers.add(callback); return () => host.subscribers.delete(callback); }, () => host.path);
  const Page = host.routes.get(path);
  return Page ? <Page /> : <div className="fixture-qam">{plugin.content}</div>;
}
const root = createRoot(document.getElementById('root'));
mountedReactRoot = root;
root.render(<App />);
let stopped = false, after = 0;
async function poll() {
  if (stopped) return;
  try {
    const result = await request('/fixture/events?after=' + after);
    host.now = result.now;
    for (const event of result.events) { after = event.id; publish(event.name, ...event.args); }
  } catch (error) { if (!stopped) host.errors.push(String(error)); }
  if (!stopped) host.eventTimer = setTimeout(poll, 100);
}
void poll();
host.saveCoverage = () => globalThis.__coverage__ ? request('/fixture/coverage', globalThis.__coverage__) : Promise.resolve();
host.setQuickVisible = value => { host.quickVisible = value; host.subscribers.forEach(callback => callback()); };
host.stop = () => { stopped = true; clearTimeout(host.eventTimer); root.unmount(); plugin.onDismount(); };
host.ready = true;
window.addEventListener('pagehide', () => { stopped = true; clearTimeout(host.eventTimer); plugin.onDismount(); });
