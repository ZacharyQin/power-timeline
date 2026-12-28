import { SubscriptionRef } from 'effect';
import React, { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { host, publish, request } from './decky-api';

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
