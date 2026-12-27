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
