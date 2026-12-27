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


test('scoped and unscoped flushRegisteredBackendPolls & __PT_TEST__.flushBackendPoll stay backward-compatible across all 4 edit controls', async () => {
  const prevPtTest = globalThis.__PT_TEST__;
  const hits = { qam: 0, sailing: 0, fan: 0, mqtt: 0 };
  globalThis.__PT_TEST__ = {
    flushBackendPoll: () => flushRegisteredBackendPolls(),
  };
  const offQam = registerBackendPollFlush(() => { hits.qam += 1; }, 'qam-charge-limit');
  const offSail = registerBackendPollFlush(() => { hits.sailing += 1; }, 'sailing');
  const offFan = registerBackendPollFlush(() => { hits.fan += 1; }, 'fan-curve');
  const offMqtt = registerBackendPollFlush(() => { hits.mqtt += 1; }, 'ha-mqtt');
  try {
    // Scoped flush hits ONLY the targeted control
    assert.equal(await globalThis.__PT_TEST__.flushBackendPoll('ha-mqtt'), 1);
    assert.deepEqual(hits, { qam: 0, sailing: 0, fan: 0, mqtt: 1 });

    assert.equal(await globalThis.__PT_TEST__.flushBackendPoll('fan-curve'), 1);
    assert.deepEqual(hits, { qam: 0, sailing: 0, fan: 1, mqtt: 1 });

    // Unscoped no-arg flush triggers all 4 registered controls and returns count=4
    assert.equal(await globalThis.__PT_TEST__.flushBackendPoll(), 4);
    assert.deepEqual(hits, { qam: 1, sailing: 1, fan: 2, mqtt: 2 });
  } finally {
    offQam();
    offSail();
    offFan();
    offMqtt();
    if (prevPtTest === undefined) delete globalThis.__PT_TEST__;
    else globalThis.__PT_TEST__ = prevPtTest;
  }
});

test('all 4 edit controls survive >3,500ms edit pause followed by two consecutive stale snapshot polls with zero bounce', async () => {
  const { createLiveFanCurveValue, sameFanCurveEditValue } = await importSource('QamFanCurve.tsx');
  const { sameHaMqttDraft } = await importSource('HaMqttSettings.tsx');
  const { draftFromConfig } = await import('../src/haMqttState.ts');

  // 1) QamChargeLimit (qam-charge-limit): user steps 80% -> 68%, pauses 4,500ms (>3,500ms), 2 stale 80% polls arrive
  let qamState = reduceEditHoldState(createInitialEditHoldState(null), {
    type: 'poll_tick',
    value: 80,
    now: 1000,
    externalEnabled: true,
  });
  qamState = reduceEditHoldState(qamState, { type: 'start_edit' });
  qamState = reduceEditHoldState(qamState, { type: 'step_draft', value: 68, holdMs: 3000, now: 1200 });
  const offQam = registerBackendPollFlush(() => {
    qamState = reduceEditHoldState(qamState, {
      type: 'poll_tick',
      value: 80,
      now: qamPollClock,
      externalEnabled: true,
    });
  }, 'qam-charge-limit');
  let qamPollClock = 5800; // +4,600ms pause (> 3,500ms)
  await flushRegisteredBackendPolls('qam-charge-limit');
  qamPollClock = 9600; // second consecutive stale poll (+8,400ms)
  await flushRegisteredBackendPolls('qam-charge-limit');
  offQam();
  assert.equal(qamState.phase, 'editing');
  assert.equal(qamState.shown, 68, 'QamChargeLimit must not bounce back to 80% after >3.5s pause and 2 stale polls');

  // 2) SailingControl (sailing): user steps Δ10% -> Δ17%, pauses 5,000ms (>3,500ms), 2 stale Δ10% polls arrive
  let sailState = reduceEditHoldState(createInitialEditHoldState(10), {
    type: 'poll_tick',
    value: 10,
    now: 1000,
    externalEnabled: true,
  });
  sailState = reduceEditHoldState(sailState, { type: 'start_edit', current: 10 });
  sailState = reduceEditHoldState(sailState, { type: 'step_draft', value: 17 });
  let sailPollClock = 6200;
  const offSail = registerBackendPollFlush(() => {
    sailState = reduceEditHoldState(sailState, {
      type: 'poll_tick',
      value: 10,
      now: sailPollClock,
      externalEnabled: true,
    });
  }, 'sailing');
  await flushRegisteredBackendPolls('sailing');
  sailPollClock = 10400;
  await flushRegisteredBackendPolls('sailing');
  offSail();
  assert.equal(sailState.phase, 'editing');
  assert.equal(sailState.shown, 17, 'SailingControl must not bounce back to Δ10% after >3.5s pause and 2 stale polls');

  // 3) QamFanCurve (fan-curve): user scrubs chip point to 78°C, pauses 4,800ms (>3,500ms), 2 live 61°C/62°C telemetry polls arrive
  const initialCurve = createLiveFanCurveValue(60, 45, 11);
  let fanState = createInitialEditHoldState(initialCurve);
  fanState = reduceEditHoldState(fanState, { type: 'start_edit', current: initialCurve }, sameFanCurveEditValue);
  fanState = reduceEditHoldState(
    fanState,
    {
      type: 'step_draft',
      value: { ...initialCurve, manual: 'chip', override: { chip: 78 } },
    },
    sameFanCurveEditValue,
  );
  let fanPollIdx = 0;
  const offFan = registerBackendPollFlush(() => {
    fanPollIdx += 1;
    fanState = reduceEditHoldState(
      fanState,
      {
        type: 'poll_tick',
        value: createLiveFanCurveValue(60 + fanPollIdx, 45, 11),
        now: 1000 + 4800 * fanPollIdx,
        externalEnabled: true,
      },
      sameFanCurveEditValue,
    );
  }, 'fan-curve');
  await flushRegisteredBackendPolls('fan-curve');
  await flushRegisteredBackendPolls('fan-curve');
  offFan();
  assert.equal(fanState.phase, 'editing');
  assert.equal(fanState.shown?.manual, 'chip');
  assert.equal(fanState.shown?.override.chip, 78, 'QamFanCurve must preserve 78°C draft point across >3.5s pause and 2 telemetry polls');

  // 4) HaMqttSettings (ha-mqtt): user types broker host, pauses 5,500ms (>3,500ms), 2 stale server config polls arrive
  const serverCfg = {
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
  };
  let mqttState = reduceEditHoldState(
    createInitialEditHoldState(null),
    { type: 'poll_tick', value: draftFromConfig(serverCfg), now: 1000 },
    sameHaMqttDraft,
  );
  mqttState = reduceEditHoldState(mqttState, { type: 'start_edit', current: draftFromConfig(serverCfg) }, sameHaMqttDraft);
  mqttState = reduceEditHoldState(
    mqttState,
    { type: 'step_draft', value: { ...draftFromConfig(serverCfg), host: '10.10.0.42', port: '8883' } },
    sameHaMqttDraft,
  );
  let mqttClock = 6500;
  const offMqtt = registerBackendPollFlush(() => {
    mqttState = reduceEditHoldState(
      mqttState,
      { type: 'poll_tick', value: draftFromConfig({ ...serverCfg }), now: mqttClock },
      sameHaMqttDraft,
    );
  }, 'ha-mqtt');
  await flushRegisteredBackendPolls('ha-mqtt');
  mqttClock = 12000;
  await flushRegisteredBackendPolls('ha-mqtt');
  offMqtt();
  assert.equal(mqttState.phase, 'editing');
  assert.equal(mqttState.shown?.host, '10.10.0.42');
  assert.equal(mqttState.shown?.port, '8883', 'HaMqttSettings must preserve uncommitted draft across >3.5s pause and 2 stale polls');
});

test('SailingControl commit failure immediately rolls back to confirmed serverDelta even when serverDelta did not change', async () => {
  const { applySailingDeltaWithRollback } = await importSource('SailingControl.tsx');

  let state = reduceEditHoldState(createInitialEditHoldState(10), {
    type: 'poll_tick',
    value: 10,
    now: 1000,
    externalEnabled: true,
  });
  const dispatch = (action) => {
    state = reduceEditHoldState(state, action);
    return state;
  };

  // User edits Δ10% -> Δ18% and commits, but backend applySailing fails while serverDelta remains 10
  dispatch({ type: 'start_edit', current: 10 });
  dispatch({ type: 'step_draft', value: 18 });
  assert.equal(state.shown, 18);

  const okFalse = await applySailingDeltaWithRollback(
    18,
    () => 10,
    dispatch,
    async () => false,
    2000,
  );
  assert.equal(okFalse, false);
  assert.equal(state.phase, 'idle');
  assert.equal(state.shown, 10, 'failed Sailing commit returning false must immediately roll back to serverDelta=10');
  assert.equal(state.pendingValue, null);
  assert.equal(state.pendingUntil, 0);

  // Direct pointer drag commit (from idle without start_edit) throwing error also immediately rolls back to serverDelta=10
  const okThrow = await applySailingDeltaWithRollback(
    24,
    () => 10,
    dispatch,
    async () => {
      throw new Error('ec_write_failed');
    },
    2500,
  );
  assert.equal(okThrow, false);
  assert.equal(state.phase, 'idle');
  assert.equal(state.shown, 10, 'rejected Sailing commit must immediately roll back to serverDelta=10');
});

test('QamChargeLimit mid-drag external enabled -> false resets gesture.dragging cleanly and pointerUp sends zero requests', async () => {
  const { finalizeChargeLimitPointerUp, syncChargeLimitPollState } = await importSource('QamChargeLimit.tsx');

  let state = reduceEditHoldState(createInitialEditHoldState(null), {
    type: 'poll_tick',
    value: 80,
    now: 1000,
    externalEnabled: true,
  });
  const dispatch = (action) => {
    state = reduceEditHoldState(state, action);
    return state;
  };

  // 1) User starts pointer drag and previews 72%
  const gestureRef = { current: { dragging: true } };
  dispatch({ type: 'step_draft', value: 72, holdMs: 3000, now: 1200 });
  assert.equal(state.shown, 72);

  // 2) Mid-drag external poll reports enabled = false (limit still 80 on backend)
  syncChargeLimitPollState(state, gestureRef, 80, false, 1500, dispatch);
  assert.equal(gestureRef.current, null, 'external disable must synchronously clear gesture.dragging');
  assert.equal(state.phase, 'idle');
  assert.equal(state.shown, 80, 'uncommitted drag preview must revert cleanly to server value on external disable');
  assert.equal(state.pendingValue, null);

  // 3) User releases pointer after external disable -> zero writeLimit calls
  const writes = [];
  const committed = finalizeChargeLimitPointerUp(gestureRef, false, state.shown, 1600, dispatch, (v) => writes.push(v));
  assert.equal(committed, false);
  assert.deepEqual(writes, [], 'pointer release after mid-drag external disable must send zero write requests');

  // 4) Even if external enabled becomes false right before pointerUp (before next 1s poll tick), pointerUp checks latestEnabled and blocks write
  const raceGestureRef = { current: { dragging: true } };
  dispatch({ type: 'step_draft', value: 65, holdMs: 3000, now: 2000 });
  const raceCommitted = finalizeChargeLimitPointerUp(raceGestureRef, false, state.shown, 2050, dispatch, (v) => writes.push(v));
  assert.equal(raceCommitted, false);
  assert.equal(raceGestureRef.current, null);
  assert.equal(state.phase, 'idle');
  assert.equal(state.shown, 80);
  assert.deepEqual(writes, [], 'pointerUp race against external disable must still send zero write requests');
});
