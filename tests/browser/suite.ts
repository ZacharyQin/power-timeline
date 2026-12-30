// Browser-native scenarios run identically in the embedded browser and CI Chromium.
import { en } from '../../src/locales/en';
const frame = document.querySelector('#app') as HTMLIFrameElement;
const rows: { name: string; passed: boolean; error?: string; milliseconds: number }[] = [];
let revision = 0;
const doc = () => frame.contentDocument!;
const host = () => (frame.contentWindow as any).__PT_HOST;
const sleep = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
async function until(predicate, description = 'condition', timeout = 6000) {
  const end = performance.now() + timeout;
  while (performance.now() < end) { const value = predicate(); if (value) return value; await sleep(); }
  throw new Error('Timed out: ' + description + '\n' + doc()?.body?.innerText?.slice(-1800));
}
async function api(path, body?) {
  const response = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error); return result;
}
const control = (action, data = {}) => api('/fixture/control', { action, data });
const state = () => api('/fixture/state');
async function untilAsync(predicate, description) {
  const deadline = performance.now() + 6000;
  while (performance.now() < deadline) { if (await predicate()) return; await sleep(); }
  throw new Error('Timed out: ' + description);
}
async function load() {
  frame.src = '/host.html?LANGUAGE=english&test=' + ++revision;
  await until(() => host()?.ready, 'host startup');
  await until(() => doc().querySelector('.pt-qam-spec')?.textContent?.includes('102'), 'first live power reading');
}
async function fresh(scenario = 'standard') {
  if (host()?.ready) { await host().saveCoverage(); host().stop(); }
  frame.src = 'about:blank';
  await api('/fixture/reset', { scenario });
  localStorage.clear();
  await loadFor(scenario);
}
async function loadFor(scenario, metadataCopies = false) {
  frame.src = '/host.html?LANGUAGE=english&test=' + ++revision + '&metadata-copies=' + Number(metadataCopies);
  await until(() => host()?.ready && host().testID === String(revision) && doc().querySelector('.pt-qam'), 'host startup');
  if (scenario !== 'unsupported-history') await until(() => host().calls.some(call => call.method === 'get_snapshot'), 'snapshot request');
}
function element(selector, within = doc()) { const node = within.querySelector(selector); assert(node, 'Missing ' + selector); return node as HTMLElement; }
async function click(selector, within = doc()) { const node = element(selector, within); assert(!(node as HTMLButtonElement).disabled, 'Disabled ' + selector); if (typeof (node as HTMLElement).click === 'function') (node as HTMLElement).click(); else node.dispatchEvent(new frame.contentWindow!.MouseEvent('click', { bubbles: true, cancelable: true })); await sleep(40); }
async function button(label, within = doc()) {
  const node = Array.from(within.querySelectorAll('button,[role="button"]')).find((node: Element) => node.textContent?.trim() === label || node.getAttribute('aria-label') === label) as HTMLElement;
  assert(node, 'Missing button: ' + label); assert(!(node as HTMLButtonElement).disabled, 'Disabled button: ' + label); node.click(); await sleep(40);
}
async function full() { await until(() => doc().querySelector('[data-qam-nav="timeline"]'), 'QAM timeline button'); await click('[data-qam-nav="timeline"]'); await until(() => doc().querySelector('.pt-page-nav'), 'full page'); }
async function nav(page: string) { await click(`.pt-page-nav button[data-page="${page}"]`); }
async function expandStorage() {
  const btn = doc().querySelector('[data-storage-expand="1"]') as HTMLButtonElement | null;
  if (btn && btn.getAttribute('aria-expanded') === 'false') {
    btn.click();
    await sleep(40);
  }
  await until(() => doc().querySelectorAll('.pt-storage-row').length === 5, 'storage inventory expanded');
}
async function settings() { if (!doc().querySelector('.pt-page-nav')) await full(); await nav('settings'); await until(() => !!doc().querySelector('.pt-storage-card'), 'storage card mounted'); }
function select(selector, value) { const node = element(selector) as HTMLSelectElement; node.value = String(value); node.dispatchEvent(new frame.contentWindow!.Event('change', { bubbles: true })); }
function noOverflow() { const root = element('.pt-fullpage'); assert(root.scrollWidth <= root.clientWidth + 1, 'full-page horizontal overflow'); const content = element('.pt-page-content'); assert(content.scrollWidth <= content.clientWidth + 1, 'content horizontal overflow'); }
function geometry(selector) { return element(selector).getBoundingClientRect(); }
async function modal(category) { await expandStorage(); await button(en['storage.clearItem'].replace('{item}', en['storage.' + category])); await until(() => doc().querySelector('[role="dialog"]'), 'confirmation dialog'); }
async function test(name, run) {
  document.querySelector('#progress')!.textContent = name;
  const start = performance.now();
  try { await run(); assert(!host()?.errors.length, 'Uncaught browser error: ' + host()?.errors.join('\n')); rows.push({ name, passed: true, milliseconds: performance.now() - start }); }
  catch (error) { rows.push({ name, passed: false, error: String(error?.stack ?? error), milliseconds: performance.now() - start }); }
  document.querySelector('#results')!.textContent = rows.map(row => `${row.passed ? 'PASS' : 'FAIL'} ${row.name}${row.error ? '\n' + row.error : ''}`).join('\n');
}

await test('QAM live readings, hardware stage artwork layers and Entry A navigation', async () => {
  await fresh();
  await until(() => doc().querySelector('.pt-sheet[data-sheet-part="battery"]')?.textContent?.includes('102'), 'health ratio');
  await until(() => doc().querySelectorAll('.pt-deck-box img').length === 3 && [...doc().querySelectorAll('.pt-deck-box img')].every((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), 'runtime WebP layers');
  assert(doc().querySelector('.pt-sheet')?.nextElementSibling?.classList.contains('pt-qam-nav') && !doc().querySelector('.pt-qam-nav')?.nextElementSibling, 'nav strip is the only block below detail sheet');
  await click('[data-qam-nav="games"]');
  await until(() => host().calls.some(call => call.method === 'remember_game_icon'), 'icon archive from games page');
});
await test('Stable live power readings remain fresh after the display hold interval', async () => {
  await fresh();
  await until(() => !!doc().querySelector('.pt-deck-box'), 'hardware stage');
  if (!doc().querySelector('.pt-full-sankey-box') && doc().querySelector('[data-part="cable"]')) {
    await click('[data-part="cable"]');
  }
  await until(() => doc().querySelector('.pt-full-sankey-box')?.textContent?.match(/\d+\.\d{2} W/), 'initial flow values');
  const before = await api('/rpc', { method: 'get_snapshot', args: [] });
  const advanced = await control('advance', { seconds: 20 });
  await until(() => host().now >= advanced.now, 'advanced live observation');
  await sleep(100);
  const after = await api('/rpc', { method: 'get_snapshot', args: [] });
  for (const field of ['mode', 'input_w', 'apu_w', 'peripheral_w', 'battery_net_w']) assert(before.power_flow[field] === after.power_flow[field], 'stable flow ' + field);
  assert(after.power_flow.timestamp > before.power_flow.timestamp, 'new observation timestamp');
  assert(!/stale/i.test(element('.pt-full-sankey-box').textContent ?? ''), 'fresh unchanged readings must not expire');
  assert(/\d+\.\d{2} W/.test(element('.pt-full-sankey-box').textContent ?? ''), 'observed values remain visible');
});
await test('Timeline chart and summary align at both edges', async () => {
  await fresh(); frame.style.width = '1280px'; await full();
  await until(() => doc().querySelector('.pt-timeline-side')?.textContent?.includes('Wh'), 'timeline totals'); await sleep(80);
  const plot = geometry('.pt-chart-panel'), aside = geometry('.pt-timeline-side');
  assert(Math.abs(plot.top - aside.top) < 1 && Math.abs(plot.bottom - aside.bottom) < 1, 'chart/summary edges'); noOverflow();
});
await test('Timeline ranges, hardware traces and narrow layout', async () => {
  await fresh(); frame.style.width = '660px'; await full();
  await click('.pt-range-tabs > div:nth-child(3) button');
  await until(() => host().calls.some(call => call.method === 'get_timeline' && Math.round(call.args[1] - call.args[0]) === 604800), 'seven-day query');
  await click('.pt-timeline input[role="switch"]'); noOverflow();
  assert(![...doc().querySelectorAll('svg path')].some(node => /NaN|Infinity/.test(node.getAttribute('d') ?? '')), 'finite chart paths');
});
await test('Temperature page compares four components at 800p and 4K with real gaps', async () => {
  await fresh();
  let latestSample;
  for (const millicelsius of [61_000, 62_000, null, 65_000, 66_000]) latestSample = await control('temperature', { sensor: 'chip', millicelsius });
  await until(() => host().now >= latestSample.now, 'browser clock includes the new fixture samples');
  await full();
  assert(!doc().querySelector('.pt-temperature-page'), 'temperature is absent from battery timeline');
  assert(!host().calls.some(call => call.method === 'get_timeline' && call.args[4] === true), 'battery timeline does not query temperatures');
  await nav('temperature');
  assert(element('[data-page="temperature"]').getAttribute('aria-current') === 'page', 'dedicated left menu entry');
  assert(!doc().querySelector('.pt-temperature-page select'), 'no component dropdown');
  const reading = (sensor) => doc().querySelector(`[data-sensor="${sensor}"] .pt-temperature-value`)?.textContent;
  const chipPaths = () => doc().querySelectorAll('[data-sensor="chip_c"] .pt-temperature-traces path');
  await until(() => reading('chip_c') === '66.0 °C' && chipPaths().length > 0, 'latest recorded chip temperature and traces');
  assert(chipPaths().length === 2, 'chip read failure splits only the chip trace');
  assert(reading('battery_c') === '30.0 °C' && reading('wireless_c') === '45.0 °C' && reading('ssd_c') === '40.0 °C', 'four readings share one timestamp');
  assert(!!doc().querySelector('.pt-temperature-time[datetime]'), 'shared timestamp is visible');
  assert(host().calls.some(call => call.method === 'get_timeline' && call.args[1] - call.args[0] === 3600 && call.args[4] === true), 'default one-hour window');
  const previous = () => element('.pt-temperature-plot').dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  previous(); await until(() => reading('chip_c') === '65.0 °C', 'cursor moves to previous time');
  previous(); await until(() => reading('chip_c') === '—' && reading('battery_c') === '30.0 °C', 'one missing reading does not misreport another timestamp');
  const markers = [...doc().querySelectorAll('.pt-temperature-marker')].map(node => node.getAttribute('x1'));
  assert(markers.length === 1 && markers[0] !== null, 'shared cursor marker across all four sensors');
  const svg = element('.pt-temperature-svg');
  svg.dispatchEvent(new frame.contentWindow!.MouseEvent('click', { clientX: svg.getBoundingClientRect().left + 44, bubbles: true }));
  await until(() => element('.pt-temperature-latest button').getAttribute('aria-pressed') === 'false', 'pointer pins an older time on chart');
  await button(en['temperature.latest']); await until(() => reading('chip_c') === '66.0 °C', 'reset to latest');
  for (const probe of ['apu', 'usbc', 'fan', 'overview']) {
    await click(`[data-probe="${probe}"]`);
    assert(element(`[data-probe="${probe}"]`).getAttribute('aria-pressed') === 'true', `probe ${probe} active`);
  }
  try {
    for (const [w, h] of [[854, 534], [1280, 800], [3840, 2160], [660, 534]]) {
      frame.style.width = `${w}px`; frame.style.height = `${h}px`;
      const plot = element('.pt-temperature-svg').getBoundingClientRect();
      assert(plot.height >= 120, `readable chart height at ${w}×${h}`);
      if (w === 3840) assert(geometry('.pt-temperature-page').width <= 1480, 'charts do not stretch across 4K');
      noOverflow();
    }
  } finally {
    frame.style.width = '854px'; frame.style.height = '534px';
  }
  await button(en['range.7d']);
  await until(() => host().calls.some(call => call.method === 'get_timeline' && Math.round(call.args[1] - call.args[0]) === 604800 && call.args[4] === true), 'temperature query uses seven-day range');
  await host().saveCoverage(); host().stop(); frame.src = 'about:blank';
  await api('/fixture/restart', {}); await loadFor('standard'); await full(); await nav('temperature');
  await until(() => reading('chip_c') === '66.0 °C' && chipPaths().length >= 2, 'the gap survives native restart even if a new segment starts');
  for (let step = 0; step < 3 && reading('chip_c') !== '65.0 °C'; step++) { previous(); await sleep(40); }
  assert(reading('chip_c') === '65.0 °C', 'pre-restart sample can still be selected');

});
await test('Game metrics and sorting use real backend queries', async () => {
  await fresh(); frame.style.width = '854px'; await full(); await nav('games');
  await until(() => doc().querySelectorAll('.pt-history-row').length === 2, 'game groups');
  assert(!doc().querySelector('[data-metric]'), 'metric switcher removed (single system metric)');
  await until(() => !!doc().querySelector('polyline[data-series="system"]') && !!doc().querySelector('polyline[data-series="apu"]'), 'multi-series system & APU power chart');
  for (const s of ['runtime', 'power', 'energy', 'recent']) { await click(`[data-sort="${s}"]`); await sleep(30); }
  await click('[data-sort="power"]');
  await until(() => host().calls.some(call => call.method === 'get_game_history' && call.args[3] === 'system' && call.args[4] === 'power'), 'system sort RPC');
  await click('[data-tier="eco"]'); await click('[data-tier="all"]'); noOverflow();
});
function isMainTimelineRpcArgs(args: unknown, expectedBucket: number): args is [number, number, number, number] {
  if (!Array.isArray(args)) return false;
  // BatteryTimeline.tsx: getTimeline(bounds.start, bounds.end, 600, rangeBucket(current.range))
  // Excludes QAM 24h cache (max_points=120, bucket=300, include_temperatures=false) and TemperaturePage (include_temperatures=true).
  if (args.length !== 4 && !(args.length >= 5 && args[4] === undefined)) return false;
  const [start, end, maxPoints, bucket] = args;
  return (
    typeof start === 'number' &&
    Number.isFinite(start) &&
    typeof end === 'number' &&
    Number.isFinite(end) &&
    end > start &&
    maxPoints === 600 &&
    bucket === expectedBucket
  );
}

const TIMELINE_SAMPLE_KEYS = [
  'timestamp',
  'battery_percent',
  'supply',
  'battery_state',
  'battery_w',
  'system_w',
  'apu_w',
  'cpu_w',
  'soc_w',
  'gpu_w',
  'segment',
  'break_reason',
] as const;

interface SeriesPlotGeometryAudit {
  left: number;
  top: number;
  width: number;
  height: number;
  maximum: number;
  vertices: Array<{ cmd: 'M' | 'L'; x: number; y: number }>;
}

interface MountedTimelineChartAuditState {
  connected: boolean;
  timeline: {
    start?: number;
    end?: number;
    points?: Array<Record<string, unknown>>;
  } | null;
  batAriaLabel: string;
  batStrokePathCount: number;
  powStrokePathCount: number;
  batPlot: SeriesPlotGeometryAudit | null;
  powPlot: SeriesPlotGeometryAudit | null;
  batValText: string;
  powValText: string;
}

function verifySeriesSvgPlotMatchesPoints(
  seriesLabel: 'battery' | 'power',
  plot: SeriesPlotGeometryAudit | null | undefined,
  pts: ReadonlyArray<Record<string, unknown>>,
  valueKey: 'battery_percent' | 'system_w',
  chartStart: number,
  chartEnd: number,
): { ok: boolean; reason: string } {
  const finitePts = pts.filter((p) => typeof p[valueKey] === 'number' && Number.isFinite(p[valueKey] as number));
  if (finitePts.length === 0) return { ok: true, reason: 'ok' };
  if (
    !plot ||
    !Array.isArray(plot.vertices) ||
    !(plot.width > 0) ||
    !(plot.height > 0) ||
    !(plot.maximum > 0) ||
    !Number.isFinite(plot.left) ||
    !Number.isFinite(plot.top)
  ) {
    return { ok: false, reason: `mounted_chart_${seriesLabel}_svg_plot_missing` };
  }
  if (plot.vertices.length !== finitePts.length) {
    return {
      ok: false,
      reason: `mounted_chart_${seriesLabel}_svg_vertex_count_mismatch:${plot.vertices.length}!=${finitePts.length}`,
    };
  }
  const span = Math.max(1, chartEnd - chartStart);
  const bottom = plot.top + plot.height;
  for (let i = 0; i < finitePts.length; i++) {
    const pt = finitePts[i];
    const ts = pt.timestamp as number;
    const val = pt[valueKey] as number;
    const expX = plot.left + ((ts - chartStart) / span) * plot.width;
    const expY = bottom - (Math.min(plot.maximum, Math.max(0, val)) / plot.maximum) * plot.height;
    const v = plot.vertices[i];
    if (!v || Math.abs(v.x - expX) > 0.05 || Math.abs(v.y - expY) > 0.05) {
      return {
        ok: false,
        reason: `mounted_chart_${seriesLabel}_svg_vertex_mismatch_at_${i}:(${v?.x},${v?.y})!=(${expX},${expY})`,
      };
    }
  }
  return { ok: true, reason: 'ok' };
}

function sameTimelinePointsSeries(
  expectedPts: ReadonlyArray<Record<string, unknown>>,
  actualPts: ReadonlyArray<Record<string, unknown>> | null | undefined,
): boolean {
  if (!Array.isArray(actualPts) || expectedPts.length === 0 || expectedPts.length !== actualPts.length) {
    return false;
  }
  for (let i = 0; i < expectedPts.length; i++) {
    const exp = expectedPts[i];
    const act = actualPts[i];
    if (!exp || !act || typeof exp !== 'object' || typeof act !== 'object') return false;
    for (const k of TIMELINE_SAMPLE_KEYS) {
      if (!Object.is(exp[k], act[k])) return false;
    }
  }
  return true;
}

function evaluateTimelinePointsAdvance(params: {
  prevMaxPointTs: number;
  targetMinTs: number;
  expectedBucket: number;
  newCallSlice: Array<{ seq?: number; method: string; args: any[] }>;
  newRecordSlice: Array<{ seq?: number; method: string; args: any[]; ok: boolean; result?: any }>;
  activeTimelineData: { points?: Array<Record<string, unknown>> } | null | undefined;
  mountedChart: MountedTimelineChartAuditState | null | undefined;
  emptyAriaText: string;
  renderedTimeTag: string;
  timeBefore: string;
  formatTime: (ts: number) => string;
}): { valid: boolean; reason: string; maxPointTs: number } {
  const {
    prevMaxPointTs,
    targetMinTs,
    expectedBucket,
    newCallSlice,
    newRecordSlice,
    activeTimelineData,
    mountedChart,
    emptyAriaText,
    renderedTimeTag,
    timeBefore,
    formatTime,
  } = params;
  if (!renderedTimeTag || renderedTimeTag === '—' || renderedTimeTag === timeBefore) {
    return { valid: false, reason: 'rendered_timestamp_unchanged', maxPointTs: prevMaxPointTs };
  }
  const mainCalls = newCallSlice.filter(
    (c) =>
      c.method === 'get_timeline' &&
      typeof c.seq === 'number' &&
      Number.isFinite(c.seq) &&
      isMainTimelineRpcArgs(c.args, expectedBucket),
  );
  if (mainCalls.length === 0) {
    return { valid: false, reason: 'no_new_main_get_timeline_call_after_boundary', maxPointTs: prevMaxPointTs };
  }
  const latestMainCall = mainCalls.reduce((prev, cur) => ((cur.seq as number) > (prev.seq as number) ? cur : prev));
  if (latestMainCall.args[1] < targetMinTs - 1) {
    return { valid: false, reason: 'latest_main_get_timeline_call_predates_target', maxPointTs: prevMaxPointTs };
  }
  const activeRec = newRecordSlice.find(
    (r) =>
      r.seq === latestMainCall.seq &&
      r.method === 'get_timeline' &&
      isMainTimelineRpcArgs(r.args, expectedBucket),
  );
  if (!activeRec) {
    return { valid: false, reason: 'latest_main_get_timeline_response_in_flight', maxPointTs: prevMaxPointTs };
  }
  if (activeRec.ok !== true || !Array.isArray(activeRec.result?.points)) {
    return { valid: false, reason: 'latest_main_get_timeline_response_failed', maxPointTs: prevMaxPointTs };
  }
  const pts = activeRec.result.points as Array<Record<string, unknown> & { timestamp: number }>;
  if (pts.length === 0) {
    return { valid: false, reason: 'latest_main_get_timeline_points_empty', maxPointTs: prevMaxPointTs };
  }
  const lastPt = pts[pts.length - 1];
  if (typeof lastPt?.timestamp !== 'number' || !Number.isFinite(lastPt.timestamp)) {
    return { valid: false, reason: 'latest_main_get_timeline_point_invalid_ts', maxPointTs: prevMaxPointTs };
  }
  const activePts = activeTimelineData?.points;
  if (!Array.isArray(activePts) || activePts.length === 0) {
    return { valid: false, reason: 'active_main_timeline_query_cache_empty', maxPointTs: prevMaxPointTs };
  }
  if (!sameTimelinePointsSeries(pts, activePts)) {
    return {
      valid: false,
      reason: 'active_query_cache_points_content_mismatch',
      maxPointTs: prevMaxPointTs,
    };
  }
  if (!mountedChart || mountedChart.connected !== true) {
    return { valid: false, reason: 'mounted_chart_missing_or_disconnected', maxPointTs: prevMaxPointTs };
  }
  const trimmedEmptyAria = emptyAriaText.trim();
  if (!mountedChart.batAriaLabel || (trimmedEmptyAria.length > 0 && mountedChart.batAriaLabel.includes(trimmedEmptyAria))) {
    return { valid: false, reason: 'mounted_chart_aria_empty', maxPointTs: prevMaxPointTs };
  }
  const mountedPts = mountedChart.timeline?.points;
  if (!Array.isArray(mountedPts) || mountedPts.length === 0) {
    return { valid: false, reason: 'mounted_chart_points_empty', maxPointTs: prevMaxPointTs };
  }
  if (!sameTimelinePointsSeries(pts, mountedPts)) {
    return {
      valid: false,
      reason: 'mounted_chart_points_content_mismatch',
      maxPointTs: prevMaxPointTs,
    };
  }
  const rpcStart = typeof activeRec.result?.start === 'number' ? activeRec.result.start : mountedChart.timeline?.start;
  const rpcEnd = typeof activeRec.result?.end === 'number' ? activeRec.result.end : mountedChart.timeline?.end;
  if (
    typeof rpcStart !== 'number' ||
    !Number.isFinite(rpcStart) ||
    typeof rpcEnd !== 'number' ||
    !Number.isFinite(rpcEnd) ||
    !(rpcEnd > rpcStart)
  ) {
    return { valid: false, reason: 'mounted_chart_bounds_invalid', maxPointTs: prevMaxPointTs };
  }
  if (
    typeof activeRec.result?.start === 'number' &&
    typeof activeRec.result?.end === 'number' &&
    (mountedChart.timeline?.start !== activeRec.result.start || mountedChart.timeline?.end !== activeRec.result.end)
  ) {
    return { valid: false, reason: 'mounted_chart_bounds_mismatch_rpc', maxPointTs: prevMaxPointTs };
  }
  const hasFiniteBatSeries = pts.some((p) => typeof p.battery_percent === 'number' && Number.isFinite(p.battery_percent));
  if (hasFiniteBatSeries && !(mountedChart.batStrokePathCount >= 1)) {
    return { valid: false, reason: 'mounted_chart_battery_svg_path_missing', maxPointTs: prevMaxPointTs };
  }
  const batPlotVerdict = verifySeriesSvgPlotMatchesPoints('battery', mountedChart.batPlot, pts, 'battery_percent', rpcStart, rpcEnd);
  if (!batPlotVerdict.ok) {
    return { valid: false, reason: batPlotVerdict.reason, maxPointTs: prevMaxPointTs };
  }
  const hasFinitePowSeries = pts.some((p) => typeof p.system_w === 'number' && Number.isFinite(p.system_w));
  if (hasFinitePowSeries && !(mountedChart.powStrokePathCount >= 1)) {
    return { valid: false, reason: 'mounted_chart_power_svg_path_missing', maxPointTs: prevMaxPointTs };
  }
  const powPlotVerdict = verifySeriesSvgPlotMatchesPoints('power', mountedChart.powPlot, pts, 'system_w', rpcStart, rpcEnd);
  if (!powPlotVerdict.ok) {
    return { valid: false, reason: powPlotVerdict.reason, maxPointTs: prevMaxPointTs };
  }
  if (typeof lastPt.battery_percent === 'number' && Number.isFinite(lastPt.battery_percent)) {
    const expBatText = `${Math.round(lastPt.battery_percent)}%`;
    if (mountedChart.batValText !== expBatText) {
      return {
        valid: false,
        reason: `mounted_chart_battery_readout_mismatch:${mountedChart.batValText}!=${expBatText}`,
        maxPointTs: prevMaxPointTs,
      };
    }
  }
  if (typeof lastPt.system_w === 'number' && Number.isFinite(lastPt.system_w)) {
    const expPowText = `${lastPt.system_w.toFixed(1)} W`;
    if (mountedChart.powValText !== expPowText) {
      return {
        valid: false,
        reason: `mounted_chart_power_readout_mismatch:${mountedChart.powValText}!=${expPowText}`,
        maxPointTs: prevMaxPointTs,
      };
    }
  }
  if (
    lastPt.timestamp > prevMaxPointTs &&
    lastPt.timestamp >= targetMinTs - 1 &&
    formatTime(lastPt.timestamp) === renderedTimeTag
  ) {
    return { valid: true, reason: 'ok', maxPointTs: lastPt.timestamp };
  }
  return { valid: false, reason: 'points_stale_or_rendered_tag_mismatch', maxPointTs: lastPt.timestamp };
}

async function assertLiveTimelineAdvancesWithNewPoints(label: string) {
  const winCur = frame.contentWindow as any;
  const pt = () => winCur.__PT_TEST__;
  const emptyAriaText = String(en['chart.fullAriaEmpty'] ?? 'No samples in this range.');
  await until(() => {
    const bucket = pt().getExpectedTimelineBucket();
    const view = pt().getViewState();
    const activeData = pt().getActiveTimelineQueryData();
    const mounted = pt().getMountedTimelineChartState();
    const tag = doc().querySelector('.pt-timeline-side .pt-v3-tag.cyan')?.textContent?.trim() ?? '';
    const settledMainRecs = (host().callRecords ?? []).filter(
      (r: any) =>
        r.method === 'get_timeline' &&
        r.ok === true &&
        isMainTimelineRpcArgs(r.args, bucket) &&
        Array.isArray(r.result?.points) &&
        r.result.points.length > 0,
    );
    return (
      view?.live === true &&
      tag.length > 0 &&
      tag !== '—' &&
      settledMainRecs.length > 0 &&
      Array.isArray(activeData?.points) &&
      activeData.points.length > 0 &&
      mounted?.connected === true &&
      Array.isArray(mounted?.timeline?.points) &&
      mounted.timeline.points.length > 0 &&
      !String(mounted.batAriaLabel ?? '').includes(emptyAriaText.trim())
    );
  }, `${label}: initial live main timeline settled with non-empty mounted TimeSeriesChart points`);

  const expectedBucket: number = pt().getExpectedTimelineBucket();
  const formatTime = (ts: number) => host().compat.components.timeText(ts);
  const sampleOldPt = { timestamp: 1000, battery_percent: 80, system_w: 12.0, supply: 'battery', battery_state: 'Discharging', segment: 1, break_reason: null };
  const sampleNewPt = { timestamp: 1004, battery_percent: 79, system_w: 14.2, supply: 'battery', battery_state: 'Discharging', segment: 1, break_reason: null };
  const buildSyntheticSeriesPlot = (
    plottedPts: ReadonlyArray<Record<string, unknown>>,
    valueKey: 'battery_percent' | 'system_w',
    maximum: number,
    chartStart = 1004 - 86400,
    chartEnd = 1004,
  ): SeriesPlotGeometryAudit | null => {
    const finite = plottedPts.filter((p) => typeof p[valueKey] === 'number' && Number.isFinite(p[valueKey] as number));
    if (finite.length === 0) return null;
    const left = 44;
    const top = 10;
    const width = 756;
    const height = 80;
    const span = Math.max(1, chartEnd - chartStart);
    const bottom = top + height;
    const vertices = finite.map((pt, idx) => ({
      cmd: (idx === 0 ? 'M' : 'L') as 'M' | 'L',
      x: left + (((pt.timestamp as number) - chartStart) / span) * width,
      y: bottom - (Math.min(maximum, Math.max(0, pt[valueKey] as number)) / maximum) * height,
    }));
    return { left, top, width, height, maximum, vertices };
  };
  const validMountedMock = (
    pts: Array<Record<string, unknown>>,
    plottedPts: ReadonlyArray<Record<string, unknown>> = pts,
  ): MountedTimelineChartAuditState => {
    const last = pts[pts.length - 1] as { battery_percent?: number; system_w?: number } | undefined;
    const batPlot = buildSyntheticSeriesPlot(plottedPts, 'battery_percent', 100);
    const powPlot = buildSyntheticSeriesPlot(plottedPts, 'system_w', 20);
    return {
      connected: true,
      timeline: { start: 1004 - 86400, end: 1004, points: pts },
      batAriaLabel: pts.length > 0 ? String(en['chart.fullAria'] ?? 'Battery chart') : `${en['chart.fullAria'] ?? 'Battery chart'}${emptyAriaText}`,
      batStrokePathCount: batPlot ? 1 : 0,
      powStrokePathCount: powPlot ? 1 : 0,
      batPlot,
      powPlot,
      batValText: typeof last?.battery_percent === 'number' ? `${Math.round(last.battery_percent)}%` : '—',
      powValText: typeof last?.system_w === 'number' ? `${last.system_w.toFixed(1)} W` : '—',
    };
  };

  // Positive control for evaluateTimelinePointsAdvance
  assert(
    evaluateTimelinePointsAdvance({
      prevMaxPointTs: 1000,
      targetMinTs: 1004,
      expectedBucket,
      newCallSlice: [{ seq: 99, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket] }],
      newRecordSlice: [{ seq: 99, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket], ok: true, result: { points: [sampleOldPt, sampleNewPt] } }],
      activeTimelineData: { points: [sampleOldPt, sampleNewPt] },
      mountedChart: validMountedMock([sampleOldPt, sampleNewPt]),
      emptyAriaText,
      renderedTimeTag: formatTime(1004),
      timeBefore: formatTime(1000),
      formatTime,
    }).valid === true,
    `${label}: positive control with matching RPC, cache, and mounted TimeSeriesChart points must pass`,
  );

  // P0-5 Counterexample 1: Main timeline points=[], QAM 24h query (120, 300, false) has new point -> MUST fail
  assert(
    evaluateTimelinePointsAdvance({
      prevMaxPointTs: 1000,
      targetMinTs: 1004,
      expectedBucket,
      newCallSlice: [
        { seq: 101, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket] },
        { seq: 102, method: 'get_timeline', args: [1004 - 86400, 1004, 120, 300, false] },
      ],
      newRecordSlice: [
        { seq: 101, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket], ok: true, result: { points: [] } },
        { seq: 102, method: 'get_timeline', args: [1004 - 86400, 1004, 120, 300, false], ok: true, result: { points: [sampleNewPt] } },
      ],
      activeTimelineData: { points: [] },
      mountedChart: validMountedMock([]),
      emptyAriaText,
      renderedTimeTag: formatTime(1004),
      timeBefore: formatTime(1000),
      formatTime,
    }).valid === false,
    `${label}: main timeline points=[] with QAM 24h response containing new point must be rejected`,
  );

  // P0-5 Counterexample 2: Main timeline points=[], Temperature query (600, bucket, true) has new point -> MUST fail
  assert(
    evaluateTimelinePointsAdvance({
      prevMaxPointTs: 1000,
      targetMinTs: 1004,
      expectedBucket,
      newCallSlice: [
        { seq: 201, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket] },
        { seq: 202, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket, true] },
      ],
      newRecordSlice: [
        { seq: 201, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket], ok: true, result: { points: [] } },
        { seq: 202, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket, true], ok: true, result: { points: [sampleNewPt] } },
      ],
      activeTimelineData: { points: [] },
      mountedChart: validMountedMock([]),
      emptyAriaText,
      renderedTimeTag: formatTime(1004),
      timeBefore: formatTime(1000),
      formatTime,
    }).valid === false,
    `${label}: main timeline points=[] with Temperature history response containing new point must be rejected`,
  );

  // P0-5 Counterexample 3: Main timeline first returns new point (seq 301), then subsequent active response becomes points=[] (seq 302) -> MUST fail
  assert(
    evaluateTimelinePointsAdvance({
      prevMaxPointTs: 1000,
      targetMinTs: 1004,
      expectedBucket,
      newCallSlice: [
        { seq: 301, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket] },
        { seq: 302, method: 'get_timeline', args: [1005 - 86400, 1005, 600, expectedBucket] },
      ],
      newRecordSlice: [
        { seq: 301, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket], ok: true, result: { points: [sampleNewPt] } },
        { seq: 302, method: 'get_timeline', args: [1005 - 86400, 1005, 600, expectedBucket], ok: true, result: { points: [] } },
      ],
      activeTimelineData: { points: [] },
      mountedChart: validMountedMock([]),
      emptyAriaText,
      renderedTimeTag: formatTime(1004),
      timeBefore: formatTime(1000),
      formatTime,
    }).valid === false,
    `${label}: earlier main timeline response with new point superseded by current points=[] response must be rejected`,
  );

  // P0-5 Counterexample 4: Only live snapshot updates renderedTimeTag (no new main-timeline call OR stale main-timeline points) -> MUST fail
  assert(
    evaluateTimelinePointsAdvance({
      prevMaxPointTs: 1000,
      targetMinTs: 1004,
      expectedBucket,
      newCallSlice: [],
      newRecordSlice: [],
      activeTimelineData: { points: [sampleOldPt] },
      mountedChart: validMountedMock([sampleOldPt]),
      emptyAriaText,
      renderedTimeTag: formatTime(1004),
      timeBefore: formatTime(1000),
      formatTime,
    }).valid === false,
    `${label}: snapshot-only update with zero new main get_timeline calls must be rejected`,
  );
  assert(
    evaluateTimelinePointsAdvance({
      prevMaxPointTs: 1000,
      targetMinTs: 1004,
      expectedBucket,
      newCallSlice: [{ seq: 401, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket] }],
      newRecordSlice: [{ seq: 401, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket], ok: true, result: { points: [sampleOldPt] } }],
      activeTimelineData: { points: [sampleOldPt] },
      mountedChart: validMountedMock([sampleOldPt]),
      emptyAriaText,
      renderedTimeTag: formatTime(1004),
      timeBefore: formatTime(1000),
      formatTime,
    }).valid === false,
    `${label}: stale main get_timeline points with updated snapshot.sample must be rejected`,
  );

  // R4 P0-4 Counterexample 5: Main RPC and query cache both have new points, sidebar tag updated via live snapshot, BUT mounted TimeSeriesChart received points=[] -> MUST fail
  assert(
    evaluateTimelinePointsAdvance({
      prevMaxPointTs: 1000,
      targetMinTs: 1004,
      expectedBucket,
      newCallSlice: [{ seq: 501, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket] }],
      newRecordSlice: [{ seq: 501, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket], ok: true, result: { points: [sampleOldPt, sampleNewPt] } }],
      activeTimelineData: { points: [sampleOldPt, sampleNewPt] },
      mountedChart: {
        ...validMountedMock([sampleOldPt, sampleNewPt]),
        timeline: { start: 1004 - 86400, end: 1004, points: [] },
      },
      emptyAriaText,
      renderedTimeTag: formatTime(1004),
      timeBefore: formatTime(1000),
      formatTime,
    }).valid === false,
    `${label}: cache with new points while mounted TimeSeriesChart has points=[] must be rejected`,
  );

  // R4 P0-4 Counterexample 6: Page displays chart.fullAriaEmpty ("No samples in this range.") or lacks rendered SVG series stroke paths even though sidebar timestamp tag updated -> MUST fail
  assert(
    evaluateTimelinePointsAdvance({
      prevMaxPointTs: 1000,
      targetMinTs: 1004,
      expectedBucket,
      newCallSlice: [{ seq: 601, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket] }],
      newRecordSlice: [{ seq: 601, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket], ok: true, result: { points: [sampleOldPt, sampleNewPt] } }],
      activeTimelineData: { points: [sampleOldPt, sampleNewPt] },
      mountedChart: {
        ...validMountedMock([sampleOldPt, sampleNewPt]),
        batAriaLabel: `${en['chart.fullAria'] ?? 'Battery chart'}${emptyAriaText}`,
      },
      emptyAriaText,
      renderedTimeTag: formatTime(1004),
      timeBefore: formatTime(1000),
      formatTime,
    }).valid === false,
    `${label}: mounted chart displaying chart.fullAriaEmpty must be rejected even when cache and sidebar tag updated`,
  );
  assert(
    evaluateTimelinePointsAdvance({
      prevMaxPointTs: 1000,
      targetMinTs: 1004,
      expectedBucket,
      newCallSlice: [{ seq: 602, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket] }],
      newRecordSlice: [{ seq: 602, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket], ok: true, result: { points: [sampleOldPt, sampleNewPt] } }],
      activeTimelineData: { points: [sampleOldPt, sampleNewPt] },
      mountedChart: {
        ...validMountedMock([sampleOldPt, sampleNewPt]),
        batStrokePathCount: 0,
      },
      emptyAriaText,
      renderedTimeTag: formatTime(1004),
      timeBefore: formatTime(1000),
      formatTime,
    }).valid === false,
    `${label}: mounted chart with 0 rendered SVG series paths must be rejected`,
  );

  // R4 P0-4 Counterexample 7: Query cache updated to [1000, 1004], but mounted TimeSeriesChart still retains stale points [1000] -> MUST fail
  assert(
    evaluateTimelinePointsAdvance({
      prevMaxPointTs: 1000,
      targetMinTs: 1004,
      expectedBucket,
      newCallSlice: [{ seq: 701, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket] }],
      newRecordSlice: [{ seq: 701, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket], ok: true, result: { points: [sampleOldPt, sampleNewPt] } }],
      activeTimelineData: { points: [sampleOldPt, sampleNewPt] },
      mountedChart: validMountedMock([sampleOldPt]),
      emptyAriaText,
      renderedTimeTag: formatTime(1004),
      timeBefore: formatTime(1000),
      formatTime,
    }).valid === false,
    `${label}: mounted TimeSeriesChart retaining stale samples while cache updated must be rejected`,
  );

  // R4 P0-4 Counterexample 8: RPC response and active/mounted points share the exact same last timestamp (1004), but sample content (system_w / earlier point) differs -> MUST fail
  const mismatchedContentPt = { ...sampleNewPt, system_w: 8.5 };
  assert(
    evaluateTimelinePointsAdvance({
      prevMaxPointTs: 1000,
      targetMinTs: 1004,
      expectedBucket,
      newCallSlice: [{ seq: 801, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket] }],
      newRecordSlice: [{ seq: 801, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket], ok: true, result: { points: [sampleOldPt, sampleNewPt] } }],
      activeTimelineData: { points: [sampleOldPt, sampleNewPt] },
      mountedChart: validMountedMock([sampleOldPt, mismatchedContentPt]),
      emptyAriaText,
      renderedTimeTag: formatTime(1004),
      timeBefore: formatTime(1000),
      formatTime,
    }).valid === false,
    `${label}: mounted TimeSeriesChart points matching only final timestamp with mismatched sample content must be rejected`,
  );
  assert(
    evaluateTimelinePointsAdvance({
      prevMaxPointTs: 1000,
      targetMinTs: 1004,
      expectedBucket,
      newCallSlice: [{ seq: 802, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket] }],
      newRecordSlice: [{ seq: 802, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket], ok: true, result: { points: [sampleOldPt, sampleNewPt] } }],
      activeTimelineData: { points: [sampleOldPt, mismatchedContentPt] },
      mountedChart: validMountedMock([sampleOldPt, mismatchedContentPt]),
      emptyAriaText,
      renderedTimeTag: formatTime(1004),
      timeBefore: formatTime(1000),
      formatTime,
    }).valid === false,
    `${label}: active query cache matching only final timestamp with mismatched sample content must be rejected`,
  );

  // R5 P0-3 Counterexample 9: RPC returns 8 W, page mutates returned points object IN PLACE to 99.5 W -> decky-api wire snapshot stays 8 W and audit MUST fail
  {
    const prevOverrides = host().rpcOverrides;
    const probeCallsStart = host().calls.length;
    const probeRecsStart = host().callRecords.length;
    try {
      const wirePtOld = { ...sampleOldPt };
      const wirePtNew = { ...sampleNewPt, system_w: 8.0 };
      host().rpcOverrides = {
        ...(prevOverrides ?? {}),
        get_timeline: async () => ({
          start: 1004 - 86400,
          end: 1004,
          points: [wirePtOld, wirePtNew],
          events: [],
        }),
      };
      const probeGetTimeline = pt().createCallableProbe('get_timeline');
      const pageReceived = await probeGetTimeline(1004 - 86400, 1004, 600, expectedBucket);
      // In-place mutation on the exact object returned to the page!
      pageReceived.points[1].system_w = 99.5;
      const wireCalls = host().calls.slice(probeCallsStart);
      const wireRecords = host().callRecords.slice(probeRecsStart);
      assert(
        wireRecords.length === 1 && wireRecords[0].result?.points?.[1]?.system_w === 8.0,
        `${label}: decky-api RPC boundary must preserve independent wire snapshot 8.0 W when page mutates in place to 99.5 W`,
      );
      const inPlaceVerdict = evaluateTimelinePointsAdvance({
        prevMaxPointTs: 1000,
        targetMinTs: 1004,
        expectedBucket,
        newCallSlice: wireCalls,
        newRecordSlice: wireRecords,
        activeTimelineData: pageReceived,
        mountedChart: validMountedMock(pageReceived.points),
        emptyAriaText,
        renderedTimeTag: formatTime(1004),
        timeBefore: formatTime(1000),
        formatTime,
      });
      assert(
        inPlaceVerdict.valid === false,
        `${label}: in-place page mutation (RPC 8 W -> page 99.5 W) must fail timeline advance audit`,
      );
    } finally {
      host().calls.splice(probeCallsStart);
      host().callRecords.splice(probeRecsStart);
      host().rpcOverrides = prevOverrides;
    }
  }

  // R5 P0-3 Counterexample 10: Query cache, component props, sidebar timestamp, and readouts all received latest point (2/2),
  // BUT rendered SVG curve path omitted the latest point (only plotted old 1/2 points) -> MUST fail on either battery or power curve
  assert(
    evaluateTimelinePointsAdvance({
      prevMaxPointTs: 1000,
      targetMinTs: 1004,
      expectedBucket,
      newCallSlice: [{ seq: 901, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket] }],
      newRecordSlice: [{ seq: 901, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket], ok: true, result: { start: 1004 - 86400, end: 1004, points: [sampleOldPt, sampleNewPt] } }],
      activeTimelineData: { points: [sampleOldPt, sampleNewPt] },
      mountedChart: validMountedMock([sampleOldPt, sampleNewPt], [sampleOldPt]),
      emptyAriaText,
      renderedTimeTag: formatTime(1004),
      timeBefore: formatTime(1000),
      formatTime,
    }).valid === false,
    `${label}: SVG plotted curve omitting latest sample point while props/cache/readouts updated must be rejected`,
  );
  assert(
    evaluateTimelinePointsAdvance({
      prevMaxPointTs: 1000,
      targetMinTs: 1004,
      expectedBucket,
      newCallSlice: [{ seq: 902, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket] }],
      newRecordSlice: [{ seq: 902, method: 'get_timeline', args: [1004 - 86400, 1004, 600, expectedBucket], ok: true, result: { start: 1004 - 86400, end: 1004, points: [sampleOldPt, sampleNewPt] } }],
      activeTimelineData: { points: [sampleOldPt, sampleNewPt] },
      mountedChart: {
        ...validMountedMock([sampleOldPt, sampleNewPt]),
        powPlot: buildSyntheticSeriesPlot([sampleOldPt], 'system_w', 20),
      },
      emptyAriaText,
      renderedTimeTag: formatTime(1004),
      timeBefore: formatTime(1000),
      formatTime,
    }).valid === false,
    `${label}: power SVG curve omitting latest sample point while battery SVG curve plotted all points must be rejected`,
  );

  const initialMounted = pt().getMountedTimelineChartState();
  const initialPts = initialMounted.timeline.points as Array<{ timestamp: number }>;
  const prevMaxPointTs = initialPts[initialPts.length - 1].timestamp;
  const timeBefore = doc().querySelector('.pt-timeline-side .pt-v3-tag.cyan')?.textContent?.trim() ?? '';
  // Full-array call indices (never filtered count!)
  const callsStartIdx = host().calls.length;
  const recordsStartIdx = host().callRecords.length;

  await control('advance', { seconds: 2 });
  const adv = await control('advance', { seconds: 2 });
  await until(() => host().now >= adv.now, `${label}: backend fixture_tick advanced continuous 2s samples`);
  await pt().refreshTelemetry();
  pt().invalidateQueries();

  await until(() => {
    if ((host().inFlightRpcs ?? 0) > 0) return false;
    const renderedTag = doc().querySelector('.pt-timeline-side .pt-v3-tag.cyan')?.textContent?.trim() ?? '';
    if (!doc().querySelector('[data-event-picker]')) return false;
    const verdict = evaluateTimelinePointsAdvance({
      prevMaxPointTs,
      targetMinTs: adv.now,
      expectedBucket: pt().getExpectedTimelineBucket(),
      newCallSlice: host().calls.slice(callsStartIdx),
      newRecordSlice: host().callRecords.slice(recordsStartIdx),
      activeTimelineData: pt().getActiveTimelineQueryData(),
      mountedChart: pt().getMountedTimelineChartState(),
      emptyAriaText,
      renderedTimeTag: renderedTag,
      timeBefore,
      formatTime,
    });
    return verdict.valid;
  }, `${label}: new sample point entered mounted TimeSeriesChart points and rendered on Live timeline`);
}

await test('Game → sessions → detail → back preserves origin', async () => {
  await fresh(); await full(); await nav('games'); await until(() => doc().querySelectorAll('.pt-history-row').length === 2, 'groups'); await click('.pt-history-row');
  await until(() => doc().querySelectorAll('.pt-history-session').length >= 2, 'sessions');
  const ended = [...doc().querySelectorAll('.pt-history-session')].find(row => row.getAttribute('data-status') === 'ended' || row.textContent?.includes(en['session.ended'])) as HTMLElement; assert(ended, 'ended session'); ended.click();
  await until(() => host().calls.some(call => call.method === 'get_session_detail'), 'session detail RPC');
  assert(host().calls.some(call => call.method === 'get_game_history' && call.args[6] === 200), 'game history requests up to 200 sessions');
  await click('[data-action="full-detail"]');
  await until(() => doc().querySelector('.pt-page-heading')?.textContent === en['page.detail'] && !!doc().querySelector('.pt-session-layout'), 'detail heading');
  await click('.pt-header-actions button'); await until(() => !!doc().querySelector('.pt-history-session'), 'back to sessions');
  await nav('timeline');
  await until(
    () =>
      doc().querySelector('.pt-timeline-side')?.textContent?.includes(en['range.live']) &&
      !!doc().querySelector('[data-event-picker]'),
    'timeline remains live and settled after viewing full session detail',
  );
  await assertLiveTimelineAdvancesWithNewPoints('return from Game History session detail');
});
await test('Timeline event opens actual session and returns to timeline', async () => {
  await fresh(); await full(); await until(() => doc().querySelector('[data-event-picker]'), 'events');
  // 1) Direct filmstrip session story card from Live timeline -> detailOrigin="timeline" -> Back preserves Live & advances with new fixture_tick samples
  await until(() => doc().querySelector('.pt-filmstrip .pt-story-card'), 'filmstrip story cards');
  const gameStory = [...doc().querySelectorAll('.pt-filmstrip .pt-story-card')].find(el => el.textContent?.includes(en['events.game'])) as HTMLElement | undefined;
  assert(gameStory, 'expected a game session story card on Live timeline filmstrip');
  gameStory.click();
  await until(() => doc().querySelector('.pt-page-heading')?.textContent === en['page.detail'], 'filmstrip session detail');
  await click('.pt-header-actions button');
  await until(() => !!doc().querySelector('.pt-timeline'), 'timeline return from filmstrip session detail');
  await until(
    () =>
      doc().querySelector('.pt-timeline-side')?.textContent?.includes(en['range.live']) &&
      !!doc().querySelector('[data-event-picker]'),
    'timeline stays Live and initial query settled after returning from direct session detail',
  );
  await assertLiveTimelineAdvancesWithNewPoints('return from direct filmstrip session detail');

  // 2) Scrubbed event picker selection -> session detail -> Back preserves Fixed event cursor
  await until(() => !!doc().querySelector('[data-event-picker]'), 'event picker mounted on returned timeline');
  await click('[data-event-picker]');
  await until(() => doc().querySelector('.pt-ev-item[data-event-kind="game"]'), 'game event option');
  await click('.pt-ev-item[data-event-kind="game"]');
  await until(() => doc().querySelector('.pt-timeline-event button'), 'event session action');
  await click('.pt-timeline-event button');
  await until(() => doc().querySelector('.pt-page-heading')?.textContent === en['page.detail'], 'event detail');
  await click('.pt-header-actions button');
  await until(() => !!doc().querySelector('.pt-timeline'), 'timeline return');
  assert(doc().querySelector('.pt-timeline-side')?.textContent?.includes(en['range.fixed']), 'scrubbed event detail return preserves Fixed inspection state');
});
await test('Full-page entry focuses left nav, hardware probes keep uniform height, and exit reopens QAM', async () => {
  await fresh(); await full();
  assert(!!doc().querySelector('.pt-page-nav [data-preferred="true"]'), 'initial focus lands on left nav menu');
  await nav('temperature');
  await until(() => !!doc().querySelector('.pt-hw-top'), 'hardware top stage');
  const baseH = geometry('.pt-hw-top').height;
  for (const probe of ['apu', 'usbc', 'fan', 'overview']) {
    await click(`[data-probe="${probe}"]`);
    await sleep(30);
    assert(Math.abs(geometry('.pt-hw-top').height - baseH) < 1, 'uniform top height for probe ' + probe);
  }
  element('.pt-page-scroll').dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await sleep(40);
  assert(!!doc().querySelector('.pt-page-nav [data-preferred="true"]'), 'B inside right content returns focus to left nav');
  await click('.pt-header-actions button');
  await until(() => host().qamReopened === 999, 'returning from full page reopens Decky QAM');
});
await test('Help and keyboard cancel retain the originating page', async () => {
  await fresh(); await full(); await nav('settings');
  assert(!doc().querySelector('.pt-page-header .pt-header-btn[data-help]'), 'help lives inside settings');
  await button(en['common.helpLink']);
  await until(() => doc().querySelector('.pt-page-heading')?.textContent === en['page.help'], 'help page');
  element('.pt-page-frame').dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await until(() => doc().querySelector('.pt-page-heading')?.textContent === en['page.settings'], 'help origin');
});
await test('Power information and all battery-health ranges remain compact', async () => {
  await fresh(); await full(); await nav('power');
  await until(() => doc().querySelector('.pt-health-reading')?.textContent?.includes('102.0'), 'health above 100%');
  for (let index = 0; index < 4; index++) { const buttons = doc().querySelectorAll('.pt-health-ranges button'); (buttons[index] as HTMLElement).click(); await sleep(30); assert(buttons[index].getAttribute('aria-pressed') === 'true', 'selected health range'); }
  assert(Math.abs(geometry('.pt-health-chart svg').height - 132) < 1, 'health plot height'); noOverflow();
  const before = element('.pt-health-reading').textContent;
  element('.pt-health-chart').dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); await sleep(30);
  assert(element('.pt-health-reading').textContent !== before, 'health cursor moves');
});
await test('Sailing UI changes and restores only fixture hardware', async () => {
  await fresh(); await full(); await nav('power');
  await until(() => { const el = doc().querySelector('input[aria-label="Sailing Mode"]') as HTMLInputElement | null; return !!el && !el.disabled; }, 'sailing control enabled');
  await click('input[aria-label="Sailing Mode"]'); await until(() => (doc().querySelector('input[aria-label="Sailing Mode"]') as HTMLInputElement)?.checked, 'sailing enabled');
  assert((await state()).hardware_limit === 70, 'lower limit applied');
  await click('input[aria-label="Sailing Mode"]'); await sleep(550); assert((await state()).hardware_limit === 80, 'limit restored');
  const sailFocus = element('.pt-sailing-v3 .pt-d-focus-item');
  sailFocus.dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => sailFocus.classList.contains('is-editing'), 'sailing enters A edit mode');
  sailFocus.dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  sailFocus.dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  sailFocus.dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await until(() => !sailFocus.classList.contains('is-editing'), 'B cancels sailing edit mode');
});
await test('Fan tabs require activation and restore automatic mode', async () => {
  await fresh(); await until(() => !!doc().querySelector('[data-part="fan"]'), 'fan part'); await click('[data-part="fan"]'); await until(() => doc().querySelector('[role="tab"][aria-selected="true"]'), 'fan status');
  const tabs = doc().querySelectorAll('.pt-fan-mode-tabs [role="tab"]'); (tabs[1] as HTMLElement).focus(); assert((await state()).fan_target === 0, 'focus is not activation');
  (tabs[1] as HTMLElement).click();
  await untilAsync(async () => (await state()).fan_target === 7300, 'maximum applied');
  await until(() => !(doc().querySelectorAll('.pt-fan-mode-tabs [role="tab"]')[0] as HTMLButtonElement)?.disabled, 'fan control ready');
  (doc().querySelectorAll('.pt-fan-mode-tabs [role="tab"]')[0] as HTMLElement).click();
  await untilAsync(async () => (await state()).fan_target === 0, 'automatic restored');
});
await test('Settings-only storage card, five actions and separate licenses', async () => {
  await fresh(); await full(); assert(!doc().querySelector('.pt-storage'), 'storage absent from timeline'); await settings();
  assert(doc().querySelector('[data-storage-expand="1"]')?.getAttribute('aria-expanded') === 'false', 'storage collapsed by default');
  await expandStorage();
  assert(doc().querySelectorAll('.pt-storage-clear-item').length === 5, 'five category actions');
  const card = geometry('.pt-storage-card'), about = geometry('.pt-settings-about');
  assert(about.left >= card.right - 1 || about.top >= card.bottom - 1, 'separate non-overlapping settings groups');
  noOverflow();
});
await test('Cancel confirmation performs zero deletion submissions', async () => {
  await fresh(); await settings(); const before = await state(); await modal('backups');
  assert(element('[role="dialog"]').textContent?.includes(en['storage.confirm.backups']), 'category-specific description');
  await button(en['storage.cancel'], element('[role="dialog"]')); assert((await state()).clear_submissions === before.clear_submissions, 'cancel is read only');
});
for (const category of ['history', 'health', 'icons', 'backups', 'settings']) await test('Confirmed category clear: ' + category, async () => {
  await fresh(); await settings(); const before = await state(); await modal(category); await button(en['storage.clear'], element('[role="dialog"]'));
  await until(() => doc().querySelector('.pt-storage-message')?.textContent === en['storage.cleared'], 'clear completion');
  const after = await state(); assert(after.clear_submissions === 1, 'one clear submission');
  if (category === 'history') assert(after.stats.samples < before.stats.samples, 'history replaced');
  else assert(after.stats.samples === before.stats.samples, 'other categories retain history');
});
await test('All-clear lost response reloads and reconciles without resubmission', async () => {
  await fresh(); await settings(); localStorage.setItem('steam.preferences', 'fixture-foreign'); localStorage.setItem('unrelated', 'fixture-foreign');
  await control('events', { enabled: false }); await control('fault', { method: 'clear_storage', kind: 'lose' });
  // Hold status transport offline until the old frontend is gone: background
  // reconciliation must not consume the receipt before the reload assertion.
  await control('fault', { method: 'get_storage_operation', kind: 'throw', count: 20 });
  await expandStorage(); await button(en['storage.clearAll']); await button(en['storage.clear'], element('[role="dialog"]'));
  await until(() => !!localStorage.getItem('power-timeline.storage-pending'), 'durable pending identity');
  await untilAsync(async () => (await state()).audit.some(row => row.method === 'clear_storage' && row.state === 'completed'), 'native clear completed while disconnected');
  await host().saveCoverage(); host().stop(); frame.src = 'about:blank'; await until(() => !host(), 'frontend stopped before reconnect');
  await control('fault', { method: 'get_storage_operation', kind: 'throw', count: 0 }); await loadFor('standard');
  await until(() => !localStorage.getItem('power-timeline.storage-pending'), 'receipt reconciliation'); await settings();
  assert((await state()).clear_submissions === 1, 'reload did not repeat clear');
  assert(localStorage.getItem('steam.preferences') === 'fixture-foreign' && localStorage.getItem('unrelated') === 'fixture-foreign', 'foreign preferences retained');
});
await test('License groups, component documents, source action and back path', async () => {
  await fresh(); await settings(); await click('.pt-settings-about .pt-license-row');
  await until(() => doc().querySelectorAll('.pt-license-list .pt-license-row').length >= 5, 'license catalog'); await click('.pt-license-list .pt-license-row');
  await until(() => !!doc().querySelector('.pt-license-details'), 'component'); await button(en['licenses.source']); assert(host().external.length === 1, 'external action captured at host boundary');
  const documents = [...doc().querySelectorAll('.pt-license-details .pt-license-row')]; (documents.at(-1) as HTMLElement).click();
  await until(() => !!doc().querySelector('.pt-license-text'), 'original document'); assert(element('.pt-license-text').textContent!.length > 100, 'full license text');
  await click('.pt-header-actions button'); await until(() => !!doc().querySelector('.pt-license-details'), 'component return');
});
await test('Query failure exposes retry and recovers real page data', async () => {
  await fresh();
  await untilAsync(async () => (await state()).audit.some(row => row.method === 'get_power_info'), 'initial QAM power_info settled');
  await full();
  await control('fault', { method: 'get_power_info', kind: 'throw' });
  await nav('power');
  await until(() => [...doc().querySelectorAll('[role="alert"]')].some(node => node.textContent?.includes('fixture RPC failure')), 'query error');
  await button(en['common.retry']); await until(() => !!doc().querySelector('.pt-health-reading'), 'retry data');
});
await test('All locales persist across a real frontend reload', async () => {
  await fresh(); await full(); await nav('settings');
  for (const [index, locale] of ['zh-cn', 'zh-tw', 'en', 'pt', 'es', 'ja', 'ko'].entries()) {
    await click('.pt-locale-flags .pt-locale-flag[data-index="' + index + '"]'); assert(localStorage.getItem('power-timeline.locale') === locale, 'locale persisted: ' + locale);
  }
  await host().saveCoverage(); await loadFor('standard'); await full(); await nav('settings');
  assert(localStorage.getItem('power-timeline.locale') === 'ko', 'locale retained across reload');
  assert(element('.pt-page-heading').textContent !== en['page.settings'], 'translated settings');
});
await test('Empty history and unavailable fan render without fabricated values', async () => {
  await fresh('empty'); await full(); await nav('games'); await until(() => doc().querySelector('.pt-history')?.textContent?.includes(en['history.empty']), 'empty history'); noOverflow();
  await fresh('fan-unavailable'); await until(() => !!doc().querySelector('[data-part="fan"]'), 'fan part'); await click('[data-part="fan"]'); await until(() => doc().querySelector('.pt-fan-control [aria-disabled="true"]'), 'unavailable fan');
  assert(!doc().querySelector('.pt-fan-mode-tabs [aria-selected="true"]'), 'no false automatic selection');
});
await test('Unsupported database error recovers through settings history clear', async () => {
  await fresh('unsupported-history'); await full(); await until(() => !!doc().querySelector('[role="alert"]'), 'startup error'); await settings();
  await modal('history'); await button(en['storage.clear'], element('[role="dialog"]')); await until(() => doc().querySelector('.pt-storage-message')?.textContent === en['storage.cleared'], 'recovery');
  await nav('timeline'); await until(() => !doc().querySelector('.pt-page-content > [role="alert"]'), 'recording recovered');
  assert((await api('/rpc', { method: 'get_snapshot', args: [] })).status === 'recording', 'real recorder recovered');
});
await test('Charge-limit preview commits only through the native settings boundary', async () => {
  await fresh(); await until(() => !!doc().querySelector('.pt-qam-charge-bar') && !!doc().querySelector('[role="slider"]'), 'charge slider');
  const bar = element('.pt-qam-charge-bar');
  for (const key of ['Enter', 'ArrowRight']) { bar.dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key, bubbles: true })); await sleep(30); }
  await sleep(1250);
  assert(element('[role="slider"]').getAttribute('aria-valuenow') === '81', 'limit preview persists across background polling');
  assert(host().settingWrites.length === 0, 'preview is not a write');
  bar.dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await sleep(30);
  assert(host().settingWrites.some(write => write.key === 'steamos_charge_limit' && write.value === 81), 'confirmed setting write');
  for (const key of ['Enter', 'ArrowRight', 'Escape']) { bar.dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key, bubbles: true })); await sleep(30); }
  assert(element('[role="slider"]').getAttribute('aria-valuenow') === '81', 'escape reverts unsaved preview');
  await click('.pt-qam-limit input'); assert(host().settingWrites.at(-1).value === false, 'native limit disabled');
  await click('.pt-qam-limit input'); assert(host().settingWrites.at(-1).value === true, 'native limit reenabled');
});
await test('QAM hardware stage switches focused part, toggles temperature unit and updates imperative HID', async () => {
  await fresh();
  await until(() => doc().querySelector('.pt-sheet')?.getAttribute('data-sheet-part') === 'battery', 'default battery focus');
  assert(!!doc().querySelector('.pt-timeline-box'), '24h mini battery timeline rendered');
  const tlCard = doc().querySelector('[data-slot="timeline_24h"]');
  assert(!!tlCard && tlCard.getAttribute('tabindex') === '0', '24h timeline card is focusable');
  const yAxisTicks = [...doc().querySelectorAll('.pt-timeline-box .pt-tl-axis')].map(n => n.textContent?.trim());
  assert(yAxisTicks.join(',') === '100%,50%,0%', '24h timeline renders 100%/50%/0% Y-axis labels: ' + yAxisTicks.join(','));
  const flowCard = doc().querySelector('[data-slot="sankey_flow"]');
  if (flowCard) assert(flowCard.getAttribute('tabindex') === '0', 'power split card is focusable');
  for (const part of ['apu', 'ram', 'nvme', 'wifi', 'tf', 'fan', 'battery']) {
    await click(`[data-part="${part}"]`);
    await until(() => doc().querySelector('.pt-sheet')?.getAttribute('data-sheet-part') === part, 'switched to ' + part);
    if (part === 'ram') await until(() => !!doc().querySelector('.pt-sheet .pt-stack-track'), 'ram distribution bar rendered');
  }
  const stage = element('.pt-hw-stage-wrap');
  for (const key of ['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft']) {
    stage.dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key, bubbles: true }));
    await sleep(25);
  }
  stage.dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => element('.pt-sheet').classList.contains('in-detail'), 'A enters detail focus');
  element('.pt-sheet').dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await until(() => !element('.pt-sheet').classList.contains('in-detail'), 'B exits detail focus');
  await click('[data-qam-locale-trigger="1"]');
  await until(() => !!doc().querySelector('.pt-qam-lang-tray'), 'expanded QAM locale flag tray');
  assert(doc().querySelectorAll('.pt-qam-lang-tray .pt-flag-opt').length === 7, 'seven native-script locale options shown');
  element('.pt-qam-lang-overlay').dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await until(() => !doc().querySelector('.pt-qam-lang-tray'), 'B closes QAM locale flag tray');
  await click('[data-qam-locale-trigger="1"]');
  await until(() => !!doc().querySelector('.pt-qam-lang-tray'), 'reopened QAM locale flag tray');
  element('.pt-qam-lang-overlay').dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  await until(() => !doc().querySelector('.pt-qam-lang-tray'), 'Up closes QAM locale flag tray and moves focus up');
  await click('[data-qam-locale-trigger="1"]');
  await until(() => !!doc().querySelector('.pt-flag-opt[data-qam-locale="zh-cn"]'), 'zh-cn flag option');
  await click('.pt-flag-opt[data-qam-locale="zh-cn"]');
  await until(() => localStorage.getItem('power-timeline.locale') === 'zh-cn' && !doc().querySelector('.pt-qam-lang-tray'), 'locale switched from QAM flag tray');
  await click('[data-qam-locale-trigger="1"]');
  await click('.pt-flag-opt[data-qam-locale="en"]');
  await until(() => localStorage.getItem('power-timeline.locale') === 'en', 'locale restored to en');
  assert(element('[data-qam-haptics-toggle="1"]').getAttribute('aria-pressed') === 'true', 'QAM haptics defaults on');
  await click('[data-qam-haptics-toggle="1"]');
  await until(() => localStorage.getItem('power-timeline.padHaptics') === '0' && element('[data-qam-haptics-toggle="1"]').getAttribute('aria-pressed') === 'false', 'QAM haptics toggled off');
  assert(host().calls.some(call => call.method === 'set_hid_watch' && call.args[0] === true && call.args[1] === false), 'QAM haptics synced to backend');
  await click('[data-qam-nav="settings"]');
  await until(() => element('[data-settings-haptics="1"]').getAttribute('aria-pressed') === 'false', 'Settings switch reflects haptics off');
  await click('[data-settings-haptics="1"]');
  await until(() => localStorage.getItem('power-timeline.padHaptics') === '1' && element('[data-settings-haptics="1"]').getAttribute('aria-pressed') === 'true', 'Settings switch re-enables haptics');
  assert(element('[data-settings-rs-scroll="1"]').getAttribute('aria-pressed') === 'true', 'Settings right-stick scroll defaults on');
  await click('[data-settings-rs-scroll="1"]');
  await until(() => localStorage.getItem('power-timeline.rightStickScroll') === '0' && element('[data-settings-rs-scroll="1"]').getAttribute('aria-pressed') === 'false', 'Settings switch disables right-stick scroll');
  await click('[data-settings-rs-scroll="1"]');
  await until(() => localStorage.getItem('power-timeline.rightStickScroll') === '1' && element('[data-settings-rs-scroll="1"]').getAttribute('aria-pressed') === 'true', 'Settings switch re-enables right-stick scroll');
  await fresh();
  await click('[data-part="fan"]');
  await until(() => !!doc().querySelector('.pt-fan-control'), 'fan control rendered inside fan detail sheet');
  const fanCurve = doc().querySelector('.pt-qam-fan-focus');
  if (fanCurve) {
    for (const key of ['Enter', 'ArrowRight', 'ArrowLeft', 'Enter']) {
      fanCurve.dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key, bubbles: true }));
      await sleep(20);
    }
  }
  host().listeners.get('hid_state')?.forEach(cb => cb({ ls_x: 1, ls_y: 0, rs_x: -0.5, rs_y: 0.5, l2: 75, r2: 50, lp_touched: true, lp_pressed: false, lp_x: 0.3, lp_y: 0.7, rp_touched: true, rp_pressed: true, rp_x: 0.2, rp_y: 0.8, buttons: 0x3ffff }));
  await sleep(30);
  assert(element('#pt-hid-ls').classList.contains('active'), 'imperative HID stick activated');
  assert(element('#pt-hid-rp').classList.contains('pressed'), 'imperative HID trackpad pressed');
  host().listeners.get('hid_state')?.forEach(cb => cb({ ls_x: 0, ls_y: 0, rs_x: 0, rs_y: 0, l2: 0, r2: 0, lp_touched: false, lp_pressed: false, lp_x: 0.5, lp_y: 0.5, rp_touched: false, rp_pressed: false, rp_x: 0.5, rp_y: 0.5, buttons: 0 }));
  await sleep(30);
  assert(!element('#pt-hid-ls').classList.contains('active'), 'imperative HID stick released');
  await click('[data-part="battery"]');
  await click('[data-open-page="power"]');
  await until(() => !!doc().querySelector('.pt-power-page'), 'power page from battery sheet');
  await fresh();
  await click('[data-part="apu"]');
  await until(() => !!doc().querySelector('[data-open-page="temperature"]'), 'apu deep link');
  await click('[data-open-page="temperature"]');
  await until(() => !!doc().querySelector('.pt-temperature-page'), 'temperatures page from apu sheet');
  await fresh();
  await control('supply', { external: true });
  await host().saveCoverage();
  await loadFor('standard', true);
  await until(() => !!doc().querySelector('[data-part="cable"]') && !!doc().querySelector('[data-part="charger"]'), 'external cable and charger on stage');
  await click('[data-part="cable"]');
  await until(() => doc().querySelector('.pt-sheet')?.getAttribute('data-sheet-part') === 'cable' && !!doc().querySelector('.pt-full-sankey-box'), 'cable detail sheet with power flow');
  await click('[data-part="charger"]');
  await until(() => doc().querySelector('.pt-sheet')?.getAttribute('data-sheet-part') === 'charger' && !!doc().querySelector('.pt-load-bar'), 'charger detail sheet with load bar');
  await click('[data-part="nvme"]');
  await click('[data-part="wifi"]');
  await click('[data-part="cable"]');
  await click('[data-slot="sankey_flow"]');
  await until(() => doc().querySelector('.pt-page-heading')?.textContent === en['page.hardware'] && doc().querySelector('[data-probe="usbc"][aria-pressed="true"]'), 'hardware usbc probe from focusable power split card');
  await fresh();
  await click('[data-slot="timeline_24h"]');
  await until(() => !!doc().querySelector('.pt-timeline'), 'timeline page from focusable 24h curve card');
});
await test('Hidden document stops query polling and resumes latest sample', async () => {
  await fresh(); await until(() => doc().querySelector('.pt-sheet[data-sheet-part="battery"]')?.textContent?.includes('102'), 'live power information');
  host().visible = false; doc().dispatchEvent(new frame.contentWindow!.Event('visibilitychange')); await sleep(80);
  assert(host().calls.some(call => call.method === 'set_hid_watch' && call.args[0] === false), 'hid watch released when hidden');
  const queried = () => host().calls.filter(call => ['get_snapshot', 'get_timeline', 'get_power_info', 'get_hardware_topology', 'get_fan_status'].includes(call.method)).length;
  const before = queried(); await control('advance'); await sleep(5200); assert(queried() === before, 'hidden queries stopped');
  host().visible = true; doc().dispatchEvent(new frame.contentWindow!.Event('visibilitychange'));
  await until(() => queried() > before, 'queries resumed');
});
await test('Archived game icon loads after original source disappears', async () => {
  await fresh();
  await click('[data-qam-nav="games"]');
  await untilAsync(async () => (await api('/rpc', { method: 'get_game_icon', args: ['10', '1', null, true] })).cached === true, 'icon persisted in real SQLite');
  await control('remove-icon'); await host().saveCoverage(); await loadFor('standard', true);
  await click('[data-qam-nav="games"]');
  await until(() => { const img = doc().querySelector('.pt-history img') as HTMLImageElement; return img?.src.startsWith('data:image/png;base64,') && img.complete && img.naturalWidth > 0; }, 'archived icon displayed with changing metadata identity');
  await nav('timeline');
  await until(() => !!doc().querySelector('[data-event-picker]'), 'game event picker');
  await click('[data-event-picker]');
  await until(() => !!doc().querySelector('.pt-ev-item[data-event-kind="game"]'), 'game interval for SVG icon');
  await click('.pt-ev-item[data-event-kind="game"]');
  await until(() => [...doc().querySelectorAll('image.pt-game-icon')].some((image: SVGImageElement) => image.href.baseVal.startsWith('data:image/png;base64,')), 'SVG archived icon displayed');
});
await test('Storage inventory errors expose retry without enabling unconfirmed deletion', async () => {
  await fresh(); await full(); await control('fault', { method: 'get_storage_usage' }); await nav('settings');
  await until(() => doc().querySelector('.pt-storage [role="alert"]')?.textContent?.includes('fixture RPC failure'), 'storage query error');
  await button(en['common.retry'], element('.pt-storage'));
  await until(() => doc().querySelectorAll('.pt-storage-row').length === 5, 'storage retry'); assert((await state()).clear_submissions === 0, 'inventory retry is read only');
});
await test('Missing operation receipt blocks new clears and ending tracking is read only', async () => {
  await fresh(); await settings(); await control('events', { enabled: false }); await control('fault', { method: 'clear_storage', kind: 'lose' });
  await expandStorage(); await button(en['storage.clearAll']); await button(en['storage.clear'], element('[role="dialog"]'));
  await until(() => !!localStorage.getItem('power-timeline.storage-pending'), 'pending operation');
  await host().saveCoverage(); host().stop(); frame.src = 'about:blank'; await until(() => !host(), 'frontend stopped');
  await control('forget-receipts'); await api('/fixture/restart', {}); await loadFor('standard'); await settings();
  await until(() => doc().querySelector('.pt-storage-error')?.textContent === en['storage.reconcileUnknown'], 'unknown result');
  assert([...doc().querySelectorAll('.pt-storage-clear-item')].every((button: HTMLButtonElement) => button.disabled), 'new clears blocked');
  await button(en['storage.abandon']); await button(en['storage.abandon'], element('[role="dialog"]'));
  assert(!localStorage.getItem('power-timeline.storage-pending'), 'tracking ended');
  assert((await state()).clear_submissions === 0, 'ending tracking did not submit deletion');
});
await test('Gamepad tester checks Deck and external controllers with lock guard', async () => {
  await fresh(); await full(); await nav('gamepad');
  await until(() => doc().querySelector('.pt-page-heading')?.textContent === en['page.gamepad'], 'gamepad tester page heading');
  await until(() => doc().querySelector('.pt-rail-rec span')?.textContent === en['common.recording'], 'gamepad rail recording status');
  await until(() => {
    const pct = doc().querySelector('.pt-rail-mini-pct')?.textContent ?? '';
    const w = doc().querySelector('.pt-rail-mini-w')?.textContent ?? '';
    const foot = doc().querySelector('.pt-rail-mini-foot')?.textContent ?? '';
    return pct.endsWith('%') && w.endsWith('W') && foot.includes('°C');
  }, 'gamepad rail mini card live telemetry');
  await until(() => doc().querySelector('[data-btn="VIEW"] text')?.getAttribute('y') === '-61.2' && doc().querySelector('[data-btn="MENU"] text')?.getAttribute('y') === '-61.2', 'VIEW and MENU clear top shell outline');
  await until(() => [...doc().querySelectorAll('.pt-gt-devices .pt-gt-pill')].some((b) => b.textContent?.includes('Steam Deck Controller')), 'deck device listed');
  assert([...doc().querySelectorAll('.pt-gt-devices .pt-gt-pill')].some((b) => b.textContent?.includes('DualSense Wireless Controller')), 'external dualsense listed');
  assert([...doc().querySelectorAll('.pt-gt-devices .pt-gt-pill')].some((b) => b.textContent?.includes('Xbox Wireless Controller')), 'external xbox listed');

  // Wait for GamepadTesterPage useEffect([visible, selectedId]) to flush its reset + start RPC before emitting frames.
  const waitSession = (deviceId: string) => until(
    () => host().calls.some((c: any) => c.method === 'set_gamepad_test' && c.args?.[0] === true && c.args?.[1] === deviceId),
    `gamepad session ready: ${deviceId}`,
  );
  await waitSession('deck:hidraw2');

  // Stream Deck live frames: buttons, sticks circularity, triggers, dual trackpads + pressure, gyro, polling
  const emitDeck = (over: Record<string, any>) => host().listeners.get('gamepad_state')?.forEach((cb: any) => cb({
    device_id: 'deck:hidraw2', timestamp_ms: Date.now(), buttons: 0,
    ls: { x: 0, y: 0, raw_x: 0, raw_y: 0 }, rs: { x: 0, y: 0, raw_x: 0, raw_y: 0 },
    triggers: { l2: 0, r2: 0, l2_raw: 0, r2_raw: 0 },
    pads: { left: { touched: false, pressed: false, x: 0.5, y: 0.5, pressure: 0 }, right: { touched: false, pressed: false, x: 0.5, y: 0.5, pressure: 0 } },
    imu: { available: true, gyro: { x: 12.5, y: -4.2, z: 3.1 }, accel: { x: 0.1, y: -0.05, z: 0.98 } },
    polling: { hz: 250.0, interval_ms: 4.0, jitter_ms: 0.12, packets: 25 },
    ...over,
  }));
  for (let i = 0; i < 8; i += 1) {
    const a = (i / 8) * Math.PI * 2;
    emitDeck({
      buttons: (1 << 0) | (1 << 12) | (1 << 16),
      ls: { x: Math.cos(a), y: Math.sin(a), raw_x: Math.round(Math.cos(a) * 32767), raw_y: Math.round(Math.sin(a) * 32767) },
      rs: { x: 0.04, y: -0.02, raw_x: 1310, raw_y: -655 },
      triggers: { l2: 0.85, r2: 0.5, l2_raw: 27850, r2_raw: 16384 },
      pads: {
        left: { touched: true, pressed: true, x: 0.3, y: 0.7, pressure: 0.72 },
        right: { touched: true, pressed: false, x: 0.8, y: 0.2, pressure: 0.35 },
      },
    });
  }
  await until(() => doc().querySelector('[data-btn="A"]')?.classList.contains('active') && doc().querySelector('[data-btn="L4"]')?.classList.contains('active'), 'deck buttons active');
  assert(doc().querySelector('.pt-gt-root')?.textContent?.includes('250.0 Hz'), 'polling rate shown');
  assert(doc().querySelector('.pt-gt-root')?.textContent?.includes('12.5°/s'), 'gyro readout shown');
  assert(doc().querySelectorAll('.pt-gt-pad-box').length === 2, 'dual trackpads shown on Deck');
  assert(doc().querySelectorAll('[data-motor-arch="trackpad_lra"]').length === 2, 'deck renders dual trackpad LRA cutaways');

  // Zero gyro baseline, switch deadzone preset & trigger rumble directly via focusable LRA motor cards + dual/pulse pills
  await button(en['gamepad.zeroGyro'], element('.pt-gt-root'));
  await button('15%', element('.pt-gt-dz-bar'));
  await click('[data-lra-side="left"]');
  await click('[data-lra-side="right"]');
  await button(en['gamepad.rumbleBoth'], element('.pt-gt-rumble-row'));
  await button(en['gamepad.rumblePulse'], element('.pt-gt-rumble-row'));
  await until(() => host().calls.some((c: any) => c.method === 'trigger_gamepad_rumble'), 'rumble rpc called');

  // Enter Scroll Lock mode: bare right-stick global page scroll pauses while locked, L1+R1+RS chord still works
  await button(en['gamepad.lockTest'], element('.pt-gt-actions'));
  await until(() => !!doc().querySelector('.pt-gt-lock-banner'), 'lock banner active');
  const gtScroller = doc().querySelector('.pt-page-scroll') as HTMLElement | null;
  if (gtScroller) {
    const lockedTopBefore = gtScroller.scrollTop;
    host().listeners.get('hid_state')?.forEach(cb => cb({ ls_x: 0, ls_y: 0, rs_x: 0, rs_y: 0.95, l2: 0, r2: 0, lp_touched: false, lp_pressed: false, lp_x: 0.5, lp_y: 0.5, rp_touched: false, rp_pressed: false, rp_x: 0.5, rp_y: 0.5, buttons: 0 }));
    await sleep(60);
    assert(gtScroller.scrollTop === lockedTopBefore, 'Global right-stick page scroll pauses while Gamepad Tester is locked');
    host().listeners.get('hid_state')?.forEach(cb => cb({ ls_x: 0, ls_y: 0, rs_x: 0, rs_y: 0, l2: 0, r2: 0, lp_touched: false, lp_pressed: false, lp_x: 0.5, lp_y: 0.5, rp_touched: false, rp_pressed: false, rp_x: 0.5, rp_y: 0.5, buttons: 0 }));
  }
  emitDeck({ buttons: (1 << 8) | (1 << 9), rs: { x: 0, y: 0.9, raw_x: 0, raw_y: 29000 } });
  await sleep(90);
  emitDeck({ buttons: 0, rs: { x: 0, y: 0, raw_x: 0, raw_y: 0 } });
  await button(en['gamepad.unlockTest'], element('.pt-gt-actions'));
  await until(() => !doc().querySelector('.pt-gt-lock-banner'), 'toolbar unlock button unlocked');

  // Re-lock and verify hold combo (VIEW + MENU) unlocks after 1.2s
  await button(en['gamepad.lockTest'], element('.pt-gt-actions'));
  await until(() => !!doc().querySelector('.pt-gt-lock-banner'), 're-locked for combo test');
  const combo = (1 << 18) | (1 << 19);
  emitDeck({ buttons: combo });
  await sleep(1250);
  emitDeck({ buttons: combo });
  await until(() => !doc().querySelector('.pt-gt-lock-banner'), 'combo hold unlocked');

  // Reset metrics and switch to DualSense & Xbox external views with live telemetry & device-specific models
  await button(en['gamepad.reset'], element('.pt-gt-actions'));
  await click('[data-gamepad-id="evdev:event2"]');
  await until(() => doc().querySelectorAll('.pt-gt-pad-box').length === 1, 'dualsense single wide touchpad');
  assert(doc().querySelector('[data-stage-kind="dualsense"]') !== null, 'dualsense front model rendered');
  assert(doc().querySelectorAll('[data-motor-arch="vcm"]').length === 2, 'dualsense renders dual voice-coil motor cutaways');
  assert(doc().querySelector('[data-gyro-kind="dualsense"]') !== null, 'dualsense 3d gyro model rendered');
  assert(doc().querySelector('.pt-gt-root')?.textContent?.includes('88%'), 'dualsense battery shown');
  assert(doc().querySelector('.pt-gt-root')?.textContent?.includes('0x010d000a'), 'dualsense firmware shown');
  await waitSession('evdev:event2');
  emitDeck({
    device_id: 'evdev:event2',
    buttons: (1 << 0) | (1 << 1) | (1 << 22),
    triggers: { l2: 0.72, r2: 0.45, l2_raw: 184, r2_raw: 115 },
    pads: {
      left: { touched: true, pressed: false, x: 0.32, y: 0.48, pressure: 0 },
      right: { touched: false, pressed: false, x: 0.5, y: 0.5, pressure: 0 },
      second: { touched: true, pressed: false, x: 0.74, y: 0.62, pressure: 0 },
    },
    imu: { available: true, gyro: { x: 2.0, y: -1.5, z: 4.0 }, accel: { x: 0.05, y: 0.08, z: 0.99 } },
  });
  await until(() => doc().querySelector('[data-btn="A"]')?.classList.contains('active') && doc().querySelector('[data-btn="MUTE"]')?.classList.contains('active'), 'dualsense cross & mute active');
  assert(doc().querySelector('.pt-gt-pad-box')?.textContent?.includes(en['gamepad.twoFingers']), 'dualsense 2-finger multitouch active');
  await click('[data-adaptive-mode="slope"]');
  await click('[data-adaptive-mode="rigid"]');
  await click('[data-adaptive-mode="bow"]');
  await click('[data-adaptive-mode="weapon"]');
  await click('[data-adaptive-mode="vibration"]');
  await click('[data-adaptive-mode="machine"]');
  await click('[data-adaptive-mode="galloping"]');
  await click('[data-lightbar-id="red"]');
  await click('[data-player-led="1"]');
  await click('[data-mute-led="pulse"]');
  await until(() => host().calls.some((c: any) => c.method === 'set_gamepad_feature'), 'dualsense feature rpc called');
  await click('[data-lra-side="left"]');
  await button(en['gamepad.reset'], element('.pt-gt-actions'));
  await click('[data-gamepad-id="evdev:event5"]');
  await until(() => doc().querySelector('[data-stage-kind="xbox"]') !== null, 'xbox front model rendered');
  assert(doc().querySelector('[data-telemetry-kind="xbox"]') !== null, 'xbox polling telemetry panel rendered');
  assert(doc().querySelectorAll('[data-motor-arch="erm"]').length === 2, 'xbox renders dual rotor motor cutaways');
  assert(doc().querySelector('[data-guide-led-card="true"]') !== null, 'xbox guide led card rendered');
  assert(doc().querySelector('.pt-gt-root')?.textContent?.includes('LT') && doc().querySelector('.pt-gt-root')?.textContent?.includes('RT'), 'xbox LT/RT trigger labels shown');
  await waitSession('evdev:event5');
  emitDeck({
    device_id: 'evdev:event5',
    buttons: (1 << 2) | (1 << 3) | (1 << 23),
    triggers: { l2: 0.6, r2: 0.8, l2_raw: 153, r2_raw: 204 },
    imu: { available: false, gyro: { x: 0, y: 0, z: 0 }, accel: { x: 0, y: 0, z: 1 } },
    polling: { hz: 125.0, interval_ms: 8.0, jitter_ms: 0.2, packets: 12 },
  });
  await until(() => doc().querySelector('[data-btn="X"]')?.classList.contains('active') && doc().querySelector('[data-btn="SHARE"]')?.classList.contains('active'), 'xbox X & Share buttons active');
  await click('[data-guide-led-pct="80"]');
  await until(() => host().calls.some((c: any) => c.method === 'set_gamepad_feature' && c.args?.[1] === 'guide_led'), 'xbox guide_led rpc called');
  await click('[data-lra-side="right"]');

  // Nintendo Switch Pro Controller: translucent shell, 3D Switch gyro, ZL/ZR, Capture, HOME blue LED & 4 player LEDs
  await button(en['gamepad.reset'], element('.pt-gt-actions'));
  await click('[data-gamepad-id="evdev:event6"]');
  await until(() => doc().querySelector('[data-stage-kind="switch"]') !== null, 'switch pro front model rendered');
  assert(doc().querySelector('[data-gyro-kind="switch"]') !== null, 'switch pro 3d gyro rendered');
  assert(doc().querySelectorAll('[data-motor-arch="hd_lra"]').length === 2, 'switch pro renders dual generic HD linear motor cutaways');
  assert(doc().querySelector('.pt-gt-root')?.textContent?.includes('ZL') && doc().querySelector('.pt-gt-root')?.textContent?.includes('ZR'), 'switch ZL/ZR labels shown');
  assert(doc().querySelectorAll('[data-player-led]').length === 4, 'switch pro shows 4 player leds');
  await waitSession('evdev:event6');
  emitDeck({
    device_id: 'evdev:event6',
    buttons: (1 << 2) | (1 << 23),
    triggers: { l2: 1.0, r2: 0.0, l2_raw: 1, r2_raw: 0 },
    imu: { available: true, gyro: { x: 8.0, y: -3.0, z: 2.0 }, accel: { x: 0.05, y: 0.02, z: 0.99 } },
    polling: { hz: 120.0, interval_ms: 8.33, jitter_ms: 0.3, packets: 16 },
  });
  await until(() => doc().querySelector('[data-btn="X"]')?.classList.contains('active') && doc().querySelector('[data-btn="SHARE"]')?.classList.contains('active'), 'switch X & Capture active');

  // Nintendo Switch Joy-Con (L+R) paired + standalone Joy-Con (L) & Joy-Con (R)
  await click('[data-gamepad-id="joycon_pair:event13+event15"]');
  await until(() => doc().querySelector('[data-stage-kind="joycon_pair"]') !== null, 'joycon pair model rendered');
  assert(doc().querySelector('[data-gyro-kind="joycon_pair"]') !== null, 'joycon pair 3d gyro rendered');
  assert(doc().querySelectorAll('[data-lra-side]').length === 2, 'joycon pair renders dual HD rumble motors');
  assert(doc().querySelectorAll('[data-player-led]').length === 4, 'joycon pair renders 4 player leds');
  await waitSession('joycon_pair:event13+event15');
  emitDeck({
    device_id: 'joycon_pair:event13+event15',
    buttons: (1 << 24) | (1 << 27),
    triggers: { l2: 1.0, r2: 1.0, l2_raw: 1, r2_raw: 1 },
    imu: { available: true, gyro: { x: 10.0, y: -4.0, z: 2.0 }, accel: { x: 0.04, y: 0.02, z: 0.99 } },
    polling: { hz: 66.7, interval_ms: 15.0, jitter_ms: 0.4, packets: 12 },
  });
  await until(() => doc().querySelector('[data-btn="SL_L"]')?.classList.contains('active') && doc().querySelector('[data-btn="SR_R"]')?.classList.contains('active'), 'joycon pair SL_L & SR_R active');

  await click('[data-gamepad-id="evdev:event13"]');
  await until(() => doc().querySelector('[data-stage-kind="joycon_l"]') !== null, 'joycon L model rendered');
  assert(doc().querySelector('[data-gyro-kind="joycon_l"]') !== null, 'joycon L 3d gyro rendered');
  assert(doc().querySelectorAll('[data-lra-side]').length === 1, 'joycon L renders single HD rumble motor');
  assert(doc().querySelectorAll('.pt-gt-sticks .pt-gt-stick-box').length === 1, 'joycon L renders single left stick');
  assert(doc().querySelectorAll('.pt-gt-trig-pair .pt-gt-trig-svg').length === 1, 'joycon L renders single ZL trigger');

  await click('[data-gamepad-id="evdev:event15"]');
  await until(() => doc().querySelector('[data-stage-kind="joycon_r"]') !== null, 'joycon R model rendered');
  assert(doc().querySelector('[data-gyro-kind="joycon_r"]') !== null, 'joycon R 3d gyro rendered');
  assert(doc().querySelectorAll('[data-lra-side]').length === 1, 'joycon R renders single HD rumble motor');
  assert(doc().querySelectorAll('.pt-gt-sticks .pt-gt-stick-box').length === 1, 'joycon R renders single right stick');
  assert(doc().querySelectorAll('.pt-gt-trig-pair .pt-gt-trig-svg').length === 1, 'joycon R renders single ZR trigger');

  // Generic Third-Party Pro Controller (e.g. 8BitDo): polished generic front model, M1-M4 paddles, polling waveform, full-width sticks
  await button(en['gamepad.reset'], element('.pt-gt-actions'));
  await click('[data-gamepad-id="evdev:event8"]');
  await until(() => doc().querySelector('[data-stage-kind="generic"]') !== null, 'generic pro front model rendered');
  assert(doc().querySelector('[data-telemetry-kind="generic"]') !== null, 'generic polling telemetry rendered');
  assert(doc().querySelectorAll('[data-motor-arch="erm"]').length === 2, '8BitDo third-party pad auto-detects ERM rotor motor cutaways');
  assert(doc().querySelector('[data-btn="L4"]') !== null && doc().querySelector('[data-btn="R5"]') !== null, 'generic M1-M4 paddles rendered');
  await waitSession('evdev:event8');
  emitDeck({
    device_id: 'evdev:event8',
    buttons: (1 << 0) | (1 << 12),
    triggers: { l2: 0.4, r2: 0.7, l2_raw: 102, r2_raw: 178 },
    imu: { available: false, gyro: { x: 0, y: 0, z: 0 }, accel: { x: 0, y: 0, z: 1 } },
    polling: { hz: 250.0, interval_ms: 4.0, jitter_ms: 0.15, packets: 20 },
  });
  await until(() => doc().querySelector('[data-btn="A"]')?.classList.contains('active') && doc().querySelector('[data-btn="L4"]')?.classList.contains('active'), 'generic A & M1 paddle active');

  // Capability-composed minimal retro pad: zero Triggers, Rumble, Sticks, Touchpad, Guide LED or Lighting cards
  await button(en['gamepad.reset'], element('.pt-gt-actions'));
  await click('[data-gamepad-id="evdev:event9"]');
  await until(() => doc().querySelector('[data-telemetry-kind="generic"]') !== null && doc().querySelectorAll('[data-module-id]').length === 0, 'minimal retro pad omits unsupported test modules');
  assert(doc().querySelector('[data-btn="L3"]') === null, 'stickless pad omits L3 from stage');

  // Capability-composed super third-party generic pad: renders ALL 6 modules simultaneously (Triggers + Rumble + Sticks + Touchpad + Guide LED + Lighting w/ 3 player LEDs) + 3D Gyro
  await click('[data-gamepad-id="evdev:event10"]');
  await until(() => doc().querySelector('[data-gyro-kind="generic"]') !== null && doc().querySelector('[data-module-id="touchpad"]') !== null && doc().querySelector('[data-module-id="guide_led"]') !== null, 'super third-party pad composes touchpad and guide_led together');
  assert(doc().querySelectorAll('[data-player-led]').length === 3, 'super third-party pad renders exact 3 probed player leds');
  assert(doc().querySelector('[data-gen-touchpad="true"]') !== null, 'super third-party stage renders touchpad overlay');
  assert(doc().querySelectorAll('[data-motor-arch="neutral"]').length === 2, 'unidentified generic rumble pad falls back to neutral actuator capsule');

  // Modern 2026 Steam Controller: dual TMR sticks, angled square dual trackpads, 4 back paddles, QAM, Valve LRA
  await click('[data-gamepad-id="evdev:event17"]');
  await until(() => doc().querySelector('[data-stage-kind="steam_controller"]') !== null && doc().querySelector('[data-btn="QAM"]') !== null, 'modern steam controller stage rendered');
  assert(doc().querySelectorAll('.pt-gt-sticks .pt-gt-stick-box').length === 2, 'modern steam controller renders dual sticks');
  assert(doc().querySelectorAll('.pt-gt-pad-box').length === 2, 'modern steam controller renders dual trackpads');
  assert(doc().querySelector('[data-btn="L5"]') !== null && doc().querySelector('[data-btn="R5"]') !== null, 'modern steam controller renders 4 paddles');
  await waitSession('evdev:event17');
  emitDeck({
    device_id: 'evdev:event17',
    buttons: (1 << 12) | (1 << 21),
    triggers: { l2: 0.8, r2: 0.5, l2_raw: 204, r2_raw: 128 },
    pads: {
      left: { touched: true, pressed: true, x: 0.4, y: 0.6, pressure: 0.7 },
      right: { touched: true, pressed: false, x: 0.65, y: 0.35, pressure: 0.3 },
    },
    imu: { available: true, gyro: { x: 5.0, y: -3.0, z: 8.0 }, accel: { x: 0.05, y: -0.02, z: 0.99 } },
  });
  await until(() => doc().querySelector('[data-btn="L4"]')?.classList.contains('active') && doc().querySelector('[data-btn="QAM"]')?.classList.contains('active'), 'modern steam controller L4 & QAM active');

  // Classic 2015 Steam Controller: iconic dual circular trackpads, single left stick, L4/R4 back paddles
  await click('[data-gamepad-id="evdev:event18"]');
  await until(() => doc().querySelector('[data-stage-kind="steam_controller"]') !== null && doc().querySelector('[data-btn="QAM"]') === null, 'classic steam controller stage rendered');
  assert(doc().querySelectorAll('.pt-gt-sticks .pt-gt-stick-box').length === 1, 'classic steam controller renders single left stick');
  assert(doc().querySelectorAll('.pt-gt-pad-box').length === 2, 'classic steam controller renders dual circular trackpads');
  assert(doc().querySelector('[data-btn="L4"]') !== null && doc().querySelector('[data-btn="L5"]') === null, 'classic steam controller renders L4/R4 paddles only');

  // Switching tabs preserves left-rail DOM identity and restores cached controller stage synchronously on frame 1 (zero black void)
  const navRailBefore = element('.pt-page-nav');
  element('.pt-page-nav button[data-page="timeline"]').click();
  assert(doc().querySelector('.pt-page-nav') === navRailBefore, 'left nav rail stays mounted across tab switches');
  element('.pt-page-nav button[data-page="gamepad"]').click();
  assert(doc().querySelector('.pt-page-nav') === navRailBefore, 'left nav rail stays mounted when returning to gamepad tester');
  assert(doc().querySelector('[data-stage-kind="steam_controller"]') !== null && doc().querySelector('[data-gamepad-loading="1"]') === null, 'cached controller stage renders immediately with zero black-frame gap');

  // Verify QAM brand-differentiated controller SVGs (stage showcase, bottom BT pill, and BT detail rows)
  const btCases: { devices: { address: string; name: string; battery_percent: number }[]; expectStage: string[] }[] = [
    {
      devices: [
        { address: 'AA:01', name: 'DualSense Wireless Controller', battery_percent: 82 },
        { address: 'AA:02', name: 'Xbox Wireless Controller', battery_percent: 45 },
      ],
      expectStage: ['dualsense', 'xbox'],
    },
    {
      devices: [
        { address: 'BB:01', name: 'Joy-Con (L)', battery_percent: 70 },
        { address: 'BB:02', name: 'Joy-Con (R)', battery_percent: 65 },
      ],
      expectStage: ['joycon_pair'],
    },
    {
      devices: [
        { address: 'CC:01', name: 'DualShock 4 Wireless Controller', battery_percent: 55 },
        { address: 'CC:02', name: 'Nintendo Switch Pro Controller', battery_percent: 90 },
      ],
      expectStage: ['dualshock', 'switch'],
    },
    {
      devices: [
        { address: 'DD:01', name: 'Steam Controller', battery_percent: 88 },
        { address: 'DD:02', name: '8BitDo Ultimate 2C Wireless', battery_percent: 30 },
      ],
      expectStage: ['steam_controller', 'generic'],
    },
    {
      devices: [{ address: 'EE:01', name: 'Joy-Con (L)', battery_percent: 60 }],
      expectStage: ['joycon_l'],
    },
    {
      devices: [{ address: 'FF:01', name: 'Joy-Con (R)', battery_percent: 60 }],
      expectStage: ['joycon_r'],
    },
  ];
  let activeBtCase = btCases[0];
  await fresh();
  const win = frame.contentWindow as any;
  const origFetch = win.fetch.bind(win);
  win.fetch = async (input: any, init?: any) => {
    const res = await origFetch(input, init);
    if (String(input).includes('/rpc') && typeof init?.body === 'string' && init.body.includes('"get_hardware_topology"')) {
      const data = await res.json();
      data.usb_c.dock = null;
      data.usb_c.displays = [];
      data.usb_c.peripherals = [];
      data.usb_c.is_direct_charger = false;
      data.bluetooth = {
        powered: true,
        adapter_version: '5.3',
        devices: activeBtCase.devices.map((d) => ({
          address: d.address,
          name: d.name,
          category: 'controller',
          rssi_dbm: -48,
          battery_kind: 'percent',
          battery_percent: d.battery_percent,
          battery_level: null,
          audio: null,
        })),
      };
      return new win.Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return res;
  };
  for (const tc of btCases) {
    activeBtCase = tc;
    // Trigger QAM close -> open so topology refreshes immediately without waiting 8s
    host().quickVisible = false;
    host().subscribers.forEach((cb: any) => cb());
    await sleep(30);
    host().quickVisible = true;
    host().subscribers.forEach((cb: any) => cb());
    await until(
      () => tc.expectStage.every((b) => doc().querySelector(`.pt-qam [data-controller-brand="${b}"]`) !== null),
      `QAM stage renders brand SVG: ${tc.expectStage.join(', ')}`,
    );
  }
  await click('[data-part="bt"]');
  await until(
    () => doc().querySelector('.pt-dev-list [data-controller-brand="joycon_r"]') !== null,
    'QAM BT detail row renders brand SVG icon',
  );
  win.fetch = origFetch;
});

await test('QAM renders direct USB-C controller and dock USB controller by brand/VID/PID', async () => {
  await fresh();
  const win = frame.contentWindow as any;
  const origFetch = win.fetch.bind(win);
  let mode: 'usb_direct' | 'dock_usb' = 'usb_direct';
  win.fetch = async (input: any, init?: any) => {
    const res = await origFetch(input, init);
    if (String(input).includes('/rpc') && typeof init?.body === 'string' && init.body.includes('"get_hardware_topology"')) {
      const data = await res.json();
      data.bluetooth = { powered: true, adapter_version: '5.3', devices: [] };
      data.usb_c.displays = [];
      data.usb_c.is_direct_charger = false;
      if (mode === 'usb_direct') {
        data.usb_c.dock = null;
        data.usb_c.is_reverse_power = true;
        data.usb_c.peripherals = [
          {
            usb_path: '1-1',
            category: 'controller',
            name: 'Microsoft Controller',
            vid: '045e',
            pid: '0b12',
            controller_kind: 'xbox',
            speed_mbps: 12,
            storage: null,
            network: null,
            battery: null,
          },
        ];
      } else {
        data.usb_c.is_reverse_power = false;
        data.usb_c.dock = {
          present: true,
          name: 'USB-C Dock',
          speed_mbps: 5000,
          self_powered: true,
          physical_ports: 4,
          occupied_ports: 1,
          has_ethernet: false,
          has_display_pass: false,
        };
        data.usb_c.peripherals = [
          {
            usb_path: '1-1.2',
            category: 'controller',
            name: 'Wireless Controller',
            vid: '054c',
            pid: '0ce6',
            controller_kind: 'dualsense',
            speed_mbps: 480,
            storage: null,
            network: null,
            battery: { percent: 85, state: 'Discharging' },
          },
        ];
      }
      return new win.Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return res;
  };
  const refreshQam = async () => {
    host().quickVisible = false;
    host().subscribers.forEach((cb: any) => cb());
    await sleep(30);
    host().quickVisible = true;
    host().subscribers.forEach((cb: any) => cb());
  };

  await refreshQam();
  await until(
    () => doc().querySelector('.pt-qam [data-part="ext_pad"] [data-controller-brand="xbox"]') !== null,
    'QAM top stage renders wired USB-C Xbox controller',
  );
  await click('[data-part="ext_pad"]');
  await until(
    () => doc().querySelector('.pt-dev-list [data-controller-brand="xbox"]') !== null,
    'QAM ext_pad detail sheet renders Xbox controller row',
  );

  mode = 'dock_usb';
  await refreshQam();
  await until(
    () => doc().querySelector('.pt-qam [data-part="dock"] [data-controller-brand="dualsense"]') !== null,
    'QAM dock slab renders DualSense brand glyph via VID/PID even with generic name',
  );
  await click('[data-part="dock"]');
  await until(
    () => doc().querySelector('.pt-dev-list [data-controller-brand="dualsense"]') !== null,
    'QAM dock detail row renders DualSense brand glyph',
  );
  win.fetch = origFetch;
});
await test('Settings diagnostics export, LAN QR share, email QR, and updater flow', async () => {
  await fresh(); await settings();
  await until(() => !!doc().querySelector('[data-settings-diagnostics="1"]') && !!doc().querySelector('[data-settings-updater="1"]'), 'diagnostics and updater cards mounted');
  assert(element('[data-diag-email="1"]').textContent?.includes('eliasjohnston2732@gmail.com'), 'feedback email rendered');

  assert(!doc().querySelector('[data-diag-issue="1"]'), 'in-Deck GitHub issue button omitted from Gaming Mode card');
  assert(!doc().querySelector('[data-diag-generate="1"]'), 'redundant local generate button omitted');
  assert(!doc().querySelector('[data-diag-categories="1"]'), 'confusing category pills omitted');

  // Verify 6 distinct dual-state custom SVG icons across the 3-tile Quick Preferences card
  assert(!!doc().querySelector('[data-pref-icon="temp-c"]'), 'Celsius SVG icon rendered');
  await click('[data-settings-temp="1"]');
  await until(() => !!doc().querySelector('[data-pref-icon="temp-f"]'), 'Fahrenheit distinct SVG icon swapped in');
  await click('[data-settings-temp="1"]');
  await until(() => !!doc().querySelector('[data-pref-icon="temp-c"]'), 'Celsius SVG icon restored');

  // Verify global Right-Stick Page Scroll works on Settings FullPage and respects toggle
  const settingsScroller = doc().querySelector('.pt-page-scroll') as HTMLElement | null;
  if (settingsScroller && settingsScroller.scrollHeight > settingsScroller.clientHeight + 8) {
    settingsScroller.scrollTop = 0;
    host().listeners.get('hid_state')?.forEach(cb => cb({ ls_x: 0, ls_y: 0, rs_x: 0, rs_y: 0.92, l2: 0, r2: 0, lp_touched: false, lp_pressed: false, lp_x: 0.5, lp_y: 0.5, rp_touched: false, rp_pressed: false, rp_x: 0.5, rp_y: 0.5, buttons: 0 }));
    await until(() => settingsScroller.scrollTop > 12, 'Global right-stick scroll moves Settings page down');
    host().listeners.get('hid_state')?.forEach(cb => cb({ ls_x: 0, ls_y: 0, rs_x: 0, rs_y: 0, l2: 0, r2: 0, lp_touched: false, lp_pressed: false, lp_x: 0.5, lp_y: 0.5, rp_touched: false, rp_pressed: false, rp_x: 0.5, rp_y: 0.5, buttons: 0 }));
    await sleep(80);
    settingsScroller.scrollTop = 0;
  }

  await click('[data-diag-upload="1"]');
  await until(() => {
    const code = doc().querySelector('[data-diag-upload-code="1"]')?.textContent?.trim() || '';
    return /^PT-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(code) && !!doc().querySelector('[data-diag-report="1"]');
  }, 'one-click diagnostic upload returned PT-XXXX-XXXX code');

  await click('[data-diag-share="1"]');
  await until(() => !!doc().querySelector('[data-diag-qr-panel="lan"] svg path'), 'LAN QR code SVG rendered');
  await click('[data-diag-share="1"]');
  await until(() => !doc().querySelector('[data-diag-qr-panel="lan"]'), 'LAN QR share stopped');

  // Telemetry standalone card (separated from UpdatePanel) + dual-state SVG icon + Opt-Out toggle
  assert(!!doc().querySelector('[data-settings-telemetry="1"]'), 'standalone telemetry card mounted');
  assert(!doc().querySelector('[data-settings-updater="1"] [data-updater-telemetry="1"]'), 'telemetry separated out of updater card');
  const telBtn = doc().querySelector('[data-updater-telemetry-toggle="1"]') as HTMLButtonElement | null;
  assert(telBtn?.getAttribute('aria-pressed') === 'true', 'telemetry enabled by default (Opt-Out)');
  assert(!!doc().querySelector('[data-telemetry-icon="on"]'), 'telemetry ON SVG icon rendered');
  await click('[data-updater-telemetry-disclosure="1"]');
  await until(() => {
    const pre = doc().querySelector('[data-updater-telemetry-json="1"]')?.textContent || '';
    return pre.includes('"install_id"') && pre.includes('"missing_mask"');
  }, 'telemetry minimal disclosure live JSON sample rendered');
  await click('[data-updater-telemetry-toggle="1"]');
  await until(() => doc().querySelector('[data-updater-telemetry-toggle="1"]')?.getAttribute('aria-pressed') === 'false', 'telemetry opted out');
  assert(!!doc().querySelector('[data-telemetry-icon="off"]') && !doc().querySelector('[data-telemetry-icon="on"]'), 'telemetry OFF SVG icon swapped on opt-out');
  await until(() => (doc().querySelector('[data-updater-telemetry-json="1"]')?.textContent || '').includes('"install_id": null'), 'install_id wiped on opt-out');
  await click('[data-updater-telemetry-toggle="1"]');
  await until(() => doc().querySelector('[data-updater-telemetry-toggle="1"]')?.getAttribute('aria-pressed') === 'true', 'telemetry re-enabled with fresh UUID');
  assert(!!doc().querySelector('[data-telemetry-icon="on"]'), 'telemetry ON SVG icon restored');

  // Updater mirror save + clear via real Rust RPC
  await click('[data-updater-mirror-toggle="1"]');
  await until(() => !!doc().querySelector('[data-updater-mirror-box="1"] input'), 'mirror input shown');
  await until(() => !!doc().querySelector('.pt-settings-v3.pt-kb-lift'), 'settings keyboard-lift padding enabled');
  const win = frame.contentWindow!;
  const input = doc().querySelector('[data-updater-mirror-box="1"] input') as HTMLInputElement;
  if (!input.placeholder.includes('https://gh-proxy.com')) throw new Error(`unexpected mirror placeholder: ${input.placeholder}`);
  const nativeSetter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')?.set;
  nativeSetter?.call(input, 'https://mirror.example.com');
  input.dispatchEvent(new win.Event('input', { bubbles: true }));
  await until(() => (doc().querySelector('[data-updater-mirror-preview="1"]')?.textContent || '').includes('https://mirror.example.com/https://raw.githubusercontent.com/'), 'live mirror URL preview updated');
  await until(() => {
    const btn = doc().querySelector('[data-updater-mirror-save="1"]') as HTMLButtonElement | null;
    return !!btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true';
  }, 'mirror save enabled');
  await click('[data-updater-mirror-save="1"]');
  await until(() => {
    const btn = doc().querySelector('[data-updater-mirror-clear="1"]') as HTMLButtonElement | null;
    return !!btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true';
  }, 'mirror saved and clear enabled');
  await click('[data-updater-mirror-clear="1"]');
  await until(() => !doc().querySelector('[data-updater-mirror-clear="1"]'), 'mirror cleared');

  // Mocked update available -> install -> restart UI lifecycle
  const origFetch = win.fetch.bind(win);
  win.fetch = (async (req: any, init?: any) => {
    const url = typeof req === 'string' ? req : req?.url || '';
    if (url.endsWith('/rpc') && init?.body) {
      const parsed = JSON.parse(String(init.body));
      if (parsed.method === 'check_for_updates') {
        return new Response(JSON.stringify({
          current_version: '0.5.2',
          mirror_prefix: '',
          last_checked_at: 1760000000,
          update_available: true,
          latest: {
            version: '0.6.0',
            published_at: '2026-12-20T00:00:00Z',
            asset_name: 'power-timeline-0.6.0.zip',
            sha256: 'a'.repeat(64),
            size: 1400000,
            notes: { en: 'Signed updater & diagnostics', 'zh-cn': '新增自动更新与诊断反馈' },
            mirrors: [],
            source: 'jsdelivr-fastly',
          },
          last_error: null,
          installed_version: null,
          restart_required: false,
          last_source: 'jsdelivr-fastly',
          attempts: [{ source: 'jsdelivr-fastly', ok: true }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (parsed.method === 'install_update') {
        return new Response(JSON.stringify({
          current_version: '0.5.2',
          mirror_prefix: '',
          last_checked_at: 1760000000,
          update_available: false,
          latest: null,
          last_error: null,
          installed_version: '0.6.0',
          restart_required: true,
          last_source: 'jsdelivr-fastly',
          attempts: [{ source: 'jsdelivr-fastly', ok: true }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (parsed.method === 'restart_plugin_loader') {
        return new Response(JSON.stringify({ restarting: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
    }
    return origFetch(req, init);
  }) as typeof win.fetch;
  try {
    await click('[data-updater-check="1"]');
    await until(() => !!doc().querySelector('[data-updater-install="1"]'), 'update available banner and install button rendered');
    await click('[data-updater-install="1"]');
    await until(() => !!doc().querySelector('[data-updater-restart="1"]'), 'installed state and restart button rendered');
    await click('[data-updater-restart="1"]');
    await until(() => doc().querySelector('[data-updater-state="restart"]')?.textContent?.includes('Restarting') === true, 'restarting feedback shown');
  } finally {
    win.fetch = origFetch;
  }
});
await test('Non-Steam Deck ROG Ally reads dual-fan RPM and hides Steam Deck fan controls without toast', async () => {
  await fresh('rog-ally');
  await until(() => !!doc().querySelector('[data-part="fan"]'), 'fan part on stage');
  await click('[data-part="fan"]');
  await until(() => doc().querySelector('.pt-sheet[data-sheet-part="fan"]')?.textContent?.includes('3400') === true, 'ROG Ally faster GPU fan RPM displayed');
  await sleep(150);
  assert(doc().querySelector('.pt-fan-control') === null, 'Steam Deck fan control hidden on non-Deck QAM sheet');
  assert(!doc().querySelector('.pt-sheet[data-sheet-part="fan"]')?.textContent?.includes(en['qam.fanLoad']), 'Steam Deck 7300 RPM fan load hidden on ROG Ally');
  assert(host().toasts.length === 0, 'no false fan error toast on ROG Ally QAM');
  await full();
  await nav('temperature');
  await until(() => doc().querySelector('.pt-temperature-page')?.textContent?.includes('3400') === true, 'ROG Ally RPM displayed on hardware page');
  await sleep(150);
  assert(doc().querySelector('.pt-fan-control') === null, 'Steam Deck fan control hidden on ROG Ally hardware page');
  assert(host().toasts.length === 0, 'no false fan error toast on ROG Ally hardware page');
});
await test('Updater native Decky handoff succeeds without stuck busy state and allows re-check', async () => {
  await fresh();
  await full();
  await nav('settings');
  await until(() => !!doc().querySelector('[data-updater-check="1"]') && /v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.test(doc().querySelector('.pt-upd-card')?.textContent ?? ''), 'updater initial status settled');
  const win = frame.contentWindow as any;
  const origFetch = win.fetch.bind(win);
  const origDeckyBackend = win.DeckyBackend;
  const deckyCalls: unknown[][] = [];
  let checkCount = 0;
  win.DeckyBackend = {
    call: async (...args: unknown[]) => {
      deckyCalls.push(args);
      return true;
    },
  };
  win.fetch = (async (req: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
    if (url.endsWith('/rpc') && init?.body) {
      const parsed = JSON.parse(String(init.body));
      if (parsed.method === 'check_for_updates') {
        checkCount += 1;
        return new Response(JSON.stringify({
          current_version: '0.6.1',
          mirror_prefix: '',
          last_checked_at: 1760000000,
          update_available: true,
          latest: {
            version: '0.6.3',
            published_at: '2026-12-20T00:00:00Z',
            asset_name: 'power-timeline-0.6.3.zip',
            sha256: 'b'.repeat(64),
            size: 1500000,
            notes: { en: 'Native hot reload', 'zh-cn': '原生无感热重载' },
            mirrors: [],
            source: 'github-pages',
          },
          busy: false,
          busy_op: null,
          last_error: null,
          installed_version: null,
          restart_required: false,
          last_source: 'github-pages',
          attempts: [{ source: 'github-pages', ok: true }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (parsed.method === 'prepare_native_install') {
        return new Response(JSON.stringify({
          url: 'http://127.0.0.1:41234/power-timeline-0.6.3.zip',
          name: 'Power Timeline',
          version: '0.6.3',
          sha256: 'b'.repeat(64),
          source: 'github-pages',
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (parsed.method === 'get_update_status') {
        return new Response(JSON.stringify({
          current_version: '0.6.1',
          mirror_prefix: '',
          last_checked_at: 1760000000,
          update_available: true,
          latest: {
            version: '0.6.3',
            published_at: '2026-12-20T00:00:00Z',
            asset_name: 'power-timeline-0.6.3.zip',
            sha256: 'b'.repeat(64),
            size: 1500000,
            notes: { en: 'Native hot reload', 'zh-cn': '原生无感热重载' },
            mirrors: [],
            source: 'github-pages',
          },
          busy: false,
          busy_op: null,
          last_error: null,
          installed_version: null,
          restart_required: false,
          last_source: 'github-pages',
          attempts: [{ source: 'github-pages', ok: true }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
    }
    return origFetch(req, init);
  }) as typeof win.fetch;
  try {
    await click('[data-updater-check="1"]');
    await until(() => !!doc().querySelector('[data-updater-install="1"]'), 'install button ready after check');
    assert(doc().querySelector('[data-updater-state="busy"]') === null, 'no stuck busy banner after check');
    await click('[data-updater-install="1"]');
    await until(() => !!doc().querySelector('[data-updater-state="native-prompt"]'), 'native Decky install prompt state shown');
    assert(deckyCalls.length === 1 && deckyCalls[0][0] === 'utilities/install_plugin' && deckyCalls[0][3] === '0.6.3' && deckyCalls[0][5] === 4, 'DeckyBackend utilities/install_plugin called with verified loopback payload');
    assert(doc().querySelector('[data-updater-state="busy"]') === null, 'no stuck busy banner after native handoff');
    await click('[data-updater-check="1"]');
    await until(() => checkCount === 2, 're-check works immediately after handoff without busy lock');
  } finally {
    win.fetch = origFetch;
    win.DeckyBackend = origDeckyBackend;
  }
});
await test("Home Assistant MQTT settings validate, test connection and persist without password echo", async () => {
  await fresh();
  await settings();
  await until(() => doc().querySelector('.pt-ha-card') !== null, 'Settings page renders Home Assistant MQTT card');
  await until(() => doc().querySelector('[data-ha-state="disabled"]') !== null, 'HA MQTT defaults to disabled');
  assert((doc().body.textContent ?? '').includes('14 entities'), 'HA MQTT defaults to 14 base entities');

  await click('[data-ha-expand="1"]');
  const hostInput = await until(() => doc().querySelector('input[aria-label="Broker Host"]') as HTMLInputElement | null, 'Broker Host input visible');
  const setInput = (el: HTMLInputElement, value: string) => {
    const fw = frame.contentWindow as any;
    const setter = Object.getOwnPropertyDescriptor(fw.HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new fw.Event('input', { bubbles: true }));
    el.dispatchEvent(new fw.Event('change', { bubbles: true }));
  };

  await click('[data-ha-test="1"]');
  await until(() => doc().querySelector('[data-ha-form-error="1"]') !== null, 'Empty host validation error shown');

  setInput(hostInput, '127.0.0.1');
  const portInput = doc().querySelector('input[aria-label="Port"]') as HTMLInputElement;
  setInput(portInput, '1');
  const passInput = doc().querySelector('input[aria-label="Password"]') as HTMLInputElement;
  setInput(passInput, 'topsecret');
  await click('[data-ha-share-games="1"]');

  await click('[data-ha-test="1"]');
  await until(() => doc().querySelector('[data-ha-test-result="err"]') !== null, 'Test connection reports structured error');

  await click('[data-ha-save="1"]');
  await until(() => doc().querySelector('[data-ha-saved="1"]') !== null, 'Saved notice appears');
  await until(() => (doc().body.textContent ?? '').includes('20 entities'), 'Entity count updates to 20 when game activity is shared');

  assert((doc().querySelector('input[aria-label="Password"]') as HTMLInputElement).value === '', 'Password is not echoed back');
  assert(!(doc().body.textContent ?? '').includes('topsecret'), 'Password never appears in page text');
  assert(doc().querySelector('[data-ha-clear-pass="1"]') !== null, 'Clear password control appears when password is stored');
  noOverflow();
});
await test("Dev-only handheld UI preview stays hidden by default and switches MSI Claw A1M, Claw 8 and ROG Ally live", async () => {
  await fresh();
  assert(doc().querySelector('[data-dev-preview-bar="qam"]') === null, 'Dev preview bar hidden by default on QAM');
  await settings();
  assert(doc().querySelector('[data-dev-preview-card="1"]') === null, 'Dev preview card hidden by default in Settings');
  await until(() => doc().querySelector('[data-settings-deck-style="1"]') !== null, 'Steam Deck model style card visible in production Settings on Deck');
  await click('[data-deck-style="dark_xray"]');
  await until(() => doc().querySelector('[data-deck-style="dark_xray"]')?.getAttribute('aria-pressed') === 'true', 'Dark X-Ray Steam Deck style selected');
  const assertNoScreenOutlineRects = (rootSel: string, label: string) => {
    const bezelOutlines = doc().querySelectorAll(`${rootSel} rect[data-bezel-outline="1"]`);
    assert(bezelOutlines.length === 1, `${label} renders outer bezel/grip boundary contour`);
    const innerScreenRects = Array.from(doc().querySelectorAll(`${rootSel} rect`)).filter(r => {
      if (r.closest('mask, clipPath, defs')) return false;
      if (r.getAttribute('data-bezel-outline') === '1') return false;
      const fill = r.getAttribute('fill') ?? '';
      if (fill && fill !== 'none') return false;
      const w = Number(r.getAttribute('width') ?? 0);
      const h = Number(r.getAttribute('height') ?? 0);
      return w >= 120 && w <= 220 && h >= 75 && h <= 115;
    });
    assert(innerScreenRects.length === 0, `${label} omits inner display screenRect outline`);
  };
  await nav('temperature');
  await until(() => doc().querySelector('.pt-hw-twin[data-device-variant="steam_deck_dark"]') !== null, 'Hardware page switches Steam Deck to Dark X-Ray vector cutaway');
  assert(doc().querySelector('.pt-hw-twin[data-device-variant="steam_deck_dark"] svg') !== null, 'Steam Deck Dark X-Ray vector chassis SVG rendered');
  assert(doc().querySelector('.pt-hw-twin [data-fan-rotor-style="shrouded_thin"]') !== null, 'Steam Deck Dark X-Ray renders shrouded 27-blade centrifugal blower');
  assert(doc().querySelector('.pt-hw-twin [data-rotor-shroud-ring="1"]') !== null, 'Steam Deck blower renders outer rotating shroud ring');
  assert(doc().querySelectorAll('.pt-hw-twin [data-accent-blade="1"]').length === 1, 'Steam Deck blower renders signature yellow index blade');
  assert(doc().querySelector('.pt-hw-twin [data-copper-heatpipe="1"]') !== null, 'Steam Deck Dark X-Ray renders L-shaped copper heatpipe to APU die');
  assert(doc().querySelectorAll('.pt-hw-twin [data-fin-stack="bare"] line').length === 23, 'Steam Deck Dark X-Ray renders 23-fin top exhaust heatsink');
  assert(doc().querySelector('#ptHwBatGripGrad') !== null, 'Hardware battery mask uses smooth horizontal fade without bezel rectangle seam');
  assertNoScreenOutlineRects('.pt-hw-twin', 'Steam Deck Dark X-Ray Hardware stage');
  await nav('settings');
  await click('[data-deck-style="classic"]');
  await until(() => doc().querySelector('[data-deck-style="classic"]')?.getAttribute('aria-pressed') === 'true', 'Classic Steam Deck style restored');
  await nav('temperature');
  await until(() => !!doc().querySelector('.pt-hw-twin[data-device-variant="steam_deck"]'), 'Default Classic Steam Deck hardware stage');
  assert(doc().querySelector('[data-dev-preview-cycle="hw"]') === null, 'Dev preview pill hidden by default on Hardware page');

  host().setDevPreview(true);
  try {
    await nav('settings');
    await until(() => doc().querySelector('[data-dev-preview-card="1"]') !== null, 'Dev preview card appears in Settings when enabled');
    await click('[data-dev-preset="msi_claw_a1m"]');
    await until(() => doc().querySelector('[data-dev-preset="msi_claw_a1m"]')?.getAttribute('aria-pressed') === 'true', 'MSI Claw A1M preset active');

    await nav('temperature');
    await until(() => doc().querySelector('.pt-hw-twin[data-device-kind="msi_claw_a1m"]') !== null, 'Hardware page switches to MSI Claw A1M dual-fan vector X-Ray');
    assert(doc().querySelector('.pt-hw-twin[data-device-variant="msi_claw_a1m"]') !== null, 'MSI Claw A1M vector cutaway variant active');
    assertNoScreenOutlineRects('.pt-hw-twin', 'MSI Claw A1M Hardware stage');
    assert(doc().querySelector('[data-sensor="battery_c"] .pt-temperature-value')?.textContent?.trim() === '—', 'MSI Claw A1M null battery_c degrades to em-dash without 0°C');

    assert(doc().querySelector('[data-under-fan-ssd="hw"]') !== null, 'MSI Claw A1M renders under-fan M.2 SSD X-Ray blueprint & callout on Hardware page');
    const baseH = geometry('.pt-hw-top').height;
    await click('[data-hw-fan-hit="1"]');
    await sleep(60);
    assert(doc().querySelector('[data-probe="fan"]')?.getAttribute('aria-pressed') === 'true', 'Clicking right fan on dual-fan handheld enters Fan probe view');
    assert(doc().querySelectorAll('[data-hw-fan-highlight]').length === 2, 'Both fans highlight when Fan probe is active on dual-fan handheld');
    assert(doc().querySelector('[data-fan-readonly="1"]') !== null, 'Read-only EC fan telemetry fills Fan card cleanly when fan control is unsupported');
    assert(Math.abs(geometry('.pt-hw-top').height - baseH) < 1, 'Hardware top height stays uniform with dev pill enabled');
    assert(doc().querySelector('.pt-fan-control') === null, 'Steam Deck fan control hidden in MSI Claw A1M preview');
    assert(host().toasts.length === 0, 'No false fan error toast during MSI Claw A1M preview');

    await click('[data-probe="overview"]');
    await click('[data-dev-preview-cycle="hw"]');
    await until(() => doc().querySelector('.pt-hw-twin[data-device-variant="msi_claw_8"]') !== null, 'Hardware quick-cycle advances to MSI Claw 8 AI+');
    assert(doc().querySelector('[data-sensor="battery_c"] .pt-temperature-value')?.textContent?.trim() !== '—', 'MSI Claw 8 AI+ restores battery temperature reading');

    await click('[data-dev-preview-cycle="hw"]');
    await until(() => doc().querySelector('.pt-hw-twin[data-device-kind="generic_handheld"]') !== null, 'Hardware quick-cycle advances to ROG Ally generic handheld wireframe');
    noOverflow();

    assert(doc().querySelector('.pt-hw-twin[data-device-variant="rog_ally"]') !== null, 'Hardware stage distinguishes ROG Ally CAD X-Ray variant');
    assert(doc().querySelectorAll('.pt-hw-twin [data-hw-fan-hit]').length === 2, 'ROG Ally Zero Gravity dual-fan hitboxes rendered');
    assertNoScreenOutlineRects('.pt-hw-twin', 'ROG Ally Hardware stage');

    await click('.pt-header-actions button');
    await until(() => doc().querySelector('[data-dev-preview-bar="qam"]') !== null, 'QAM dev bar visible on return');
    assert(doc().querySelector('.pt-deck-box[data-device-variant="rog_ally"]') !== null, 'QAM stage synced to ROG Ally CAD variant');
    assert(doc().querySelector('#pt-bat-grip-grad') !== null, 'QAM battery mask uses smooth horizontal fade without bezel rectangle seam');
    assertNoScreenOutlineRects('.pt-deck-box', 'ROG Ally QAM stage');
    assert(doc().querySelector('.pt-hid-svg[data-hid-variant="rog_ally"]') !== null, 'ROG Ally live HID overlay mounted');
    assert(doc().querySelector('#pt-hid-lp') === null, 'ROG Ally omits Steam Deck trackpad overlays');

    host().listeners.get('hid_state')?.forEach(cb => cb({ ls_x: 0.85, ls_y: -0.25, rs_x: 0, rs_y: 0, l2: 80, r2: 0, lp_touched: true, lp_pressed: true, lp_x: 0.4, lp_y: 0.6, rp_touched: false, rp_pressed: false, rp_x: 0.5, rp_y: 0.5, buttons: 0x3ffff }));
    await until(() => element('#pt-hid-ls').classList.contains('active'), 'ROG Ally left stick highlights live');
    assert(element('#pt-hid-l2').classList.contains('active'), 'ROG Ally L2 trigger gauge highlights live');
    assert(element('[data-hid-el="A"]').classList.contains('active'), 'ROG Ally ABXY face button highlights live');
    assert(element('[data-hid-el="M1"]').classList.contains('active'), 'ROG Ally rear M1 macro paddle highlights live');
    host().listeners.get('hid_state')?.forEach(cb => cb({ ls_x: 0, ls_y: 0, rs_x: 0, rs_y: 0, l2: 0, r2: 0, lp_touched: false, lp_pressed: false, lp_x: 0.5, lp_y: 0.5, rp_touched: false, rp_pressed: false, rp_x: 0.5, rp_y: 0.5, buttons: 0 }));
    await until(() => !element('[data-hid-el="M1"]').classList.contains('active'), 'ROG Ally M1 paddle highlight releases cleanly');

    await click('[data-dev-preview-reset="qam"]');
    await until(() => doc().querySelector('.pt-deck-box[data-device-kind="steam_deck"]') !== null, 'QAM Auto reset restores host Steam Deck stage');
    assert(doc().querySelector('#pt-hid-lp') !== null, 'Steam Deck restores dual trackpad HID overlays');
    await click('[data-dev-preview-cycle="qam"]');
    await until(() => doc().querySelector('.pt-deck-box[data-device-variant="msi_claw_a1m"]') !== null, 'QAM quick-cycle switches to MSI Claw A1M');
    assert(doc().querySelector('.pt-hid-svg[data-hid-variant="msi_claw_a1m"]') !== null, 'MSI Claw A1M live HID overlay mounted');
    host().listeners.get('hid_state')?.forEach(cb => cb({ ls_x: 0, ls_y: 0, rs_x: 0.6, rs_y: 0.4, l2: 0, r2: 65, lp_touched: false, lp_pressed: false, lp_x: 0.5, lp_y: 0.5, rp_touched: false, rp_pressed: false, rp_x: 0.5, rp_y: 0.5, buttons: 0x3ffff }));
    await until(() => element('#pt-hid-rs').classList.contains('active'), 'MSI Claw A1M right stick highlights at lower asymmetric position');
    assert(element('[data-hid-el="B"]').classList.contains('active'), 'MSI Claw A1M B button highlights live');
    assert(element('[data-hid-el="M2"]').classList.contains('active'), 'MSI Claw A1M rear M2 paddle highlights live');
    host().listeners.get('hid_state')?.forEach(cb => cb({ ls_x: 0, ls_y: 0, rs_x: 0, rs_y: 0, l2: 0, r2: 0, lp_touched: false, lp_pressed: false, lp_x: 0.5, lp_y: 0.5, rp_touched: false, rp_pressed: false, rp_x: 0.5, rp_y: 0.5, buttons: 0 }));
    await until(() => !element('[data-hid-el="M2"]').classList.contains('active'), 'MSI Claw A1M M2 paddle highlight releases cleanly');
    assert(doc().querySelector('.pt-kpi-row')?.textContent?.includes('—') === true, 'QAM battery KPI sub-label degrades null battery_c to em-dash');

    assert(doc().querySelector('[data-under-fan-ssd="1"]') !== null, 'QAM renders under-fan M.2 SSD X-Ray callout on MSI Claw A1M');
    const a1mSsdText = doc().querySelector('[data-ssd-callout-badge="1"] text');
    assert(a1mSsdText !== null && Number(a1mSsdText.getAttribute('font-size') ?? '0') >= 6.8 && (a1mSsdText.textContent ?? '').includes('M.2'), 'MSI Claw A1M M.2 SSD callout uses legible >=6.8pt typography');
    const a1mTfText = doc().querySelector('[data-tf-placement="top_edge"] text');
    assert(a1mTfText !== null && Number(a1mTfText.getAttribute('font-size') ?? '0') >= 6.8 && (a1mTfText.textContent ?? '').includes('TF'), 'MSI Claw A1M top-edge TF badge uses legible >=6.8pt typography');
    await click('[data-part="nvme"]');
    await until(() => doc().querySelector('.pt-sheet[data-sheet-part="nvme"]') !== null, 'Under-fan SSD callout selects NVMe sheet cleanly');
    await click('[data-part="fan2"][data-fan-idx="1"]');
    await until(() => doc().querySelector('.pt-sheet[data-sheet-part="fan2"]') !== null, 'Clicking right fan on QAM opens fan2 detail sheet without wifi collision');
    assert(doc().querySelector('[data-fan-twin-highlight="fan1"]') !== null, 'Twin fan highlights simultaneously on QAM');
    await sleep(60);
    assert(doc().querySelector('.pt-fan-control') === null, 'QAM fan control hidden on MSI Claw A1M');
    assert(!(doc().querySelector('.pt-sheet[data-sheet-part="fan2"]')?.textContent ?? '').includes(en['qam.maxRpm']), 'Steam Deck Max 7300 RPM tag hidden on MSI Claw A1M');
    assert((doc().querySelector('.pt-sheet[data-sheet-part="fan2"]')?.textContent ?? '').includes(en['fan.dualTopology']), 'MSI Claw A1M dual-fan topology shown');

    await control('supply', { external: true });
    await sleep(80);
    await until(() => doc().querySelector('[data-part="cable"][data-usb-x="118.6"]') !== null, 'External USB-C cable dynamically routes to MSI Claw A1M Thunderbolt 4 port (x=118.6)');
    await control('supply', { external: false });
    await sleep(60);

    await click('[data-open-page="fan"]');
    await until(() => doc().querySelector('.pt-temperature-page') !== null && doc().querySelector('[data-probe="fan"][aria-pressed="true"]') !== null, 'QAM fan deep link opens Hardware page directly on Fan view');
    await nav('settings');
    assert(doc().querySelector('[data-settings-deck-style="1"]') === null, 'Steam Deck model switcher hides when previewing non-Deck handheld');
    const nonDeckBox = doc().querySelector('[data-diag-non-deck-note="1"]');
    const uploadBtn = doc().querySelector('[data-diag-upload="1"]');
    assert(nonDeckBox !== null && nonDeckBox.classList.contains('pt-diag-nondeck-box'), 'Non-Deck compatibility note renders in dedicated inset box');
    assert(Boolean(uploadBtn && nonDeckBox && (uploadBtn.compareDocumentPosition(nonDeckBox) & 4)), 'Non-Deck compatibility note sits below diagnostic action buttons');
    // Verify multi-handheld Gamepad Tester capability-driven stage & dynamic module composition
    await nav('gamepad');
    await until(() => doc().querySelector('[data-stage-kind="handheld_pc"][data-handheld-model="msi_claw_a1m"]') !== null, 'Gamepad Tester renders MSI Claw A1M handheld console stage');
    assert(doc().querySelector('[data-capability-strip="true"]') !== null, 'Gamepad Tester renders auto-detected capability chips');
    assert(doc().querySelector('[data-module-id="touchpad"]') === null, 'Gamepad Tester omits touchpad module on trackpad-less MSI Claw A1M');
    assert(doc().querySelectorAll('[data-stage-kind="handheld_pc"] .pt-v-btn.rear').length === 2, 'MSI Claw A1M renders 2 rear macro paddles M1/M2');

    await click('[data-dev-preview-cycle="gamepad"]');
    await until(() => doc().querySelector('[data-stage-kind="handheld_pc"][data-handheld-model="msi_claw_8"]') !== null, 'Gamepad Tester cycles to MSI Claw 8 AI+ handheld stage');
    await click('[data-dev-preview-cycle="gamepad"]');
    await until(() => doc().querySelector('[data-stage-kind="handheld_pc"][data-handheld-model="rog_ally"]') !== null, 'Gamepad Tester cycles to ROG Ally Glacier White stage');
    await click('[data-dev-preview-cycle="gamepad"]');
    await until(() => doc().querySelector('[data-stage-kind="handheld_pc"][data-handheld-model="rog_ally_x"]') !== null, 'Gamepad Tester cycles to ROG Ally X stage');
    await click('[data-dev-preview-cycle="gamepad"]');
    await until(() => doc().querySelector('[data-stage-kind="handheld_pc"][data-handheld-model="rog_xbox_ally_x"]') !== null, 'Gamepad Tester cycles to ROG Xbox Ally X carbon sculpted-grip handheld stage');
    assert(doc().querySelectorAll('[data-stage-kind="handheld_pc"][data-handheld-model="rog_xbox_ally_x"] .pt-v-btn.rear').length === 2, 'ROG Xbox Ally X renders 2 rear macro buttons M1/M2');
    await click('[data-dev-preview-cycle="gamepad"]');
    await until(() => doc().querySelector('[data-stage-kind="handheld_pc"][data-handheld-model="rog_xbox_ally"]') !== null, 'Gamepad Tester cycles to ROG Xbox Ally White stage');
    await click('[data-dev-preview-cycle="gamepad"]');
    await until(() => doc().querySelector('[data-stage-kind="handheld_pc"][data-handheld-model="legion_go"]') !== null, 'Gamepad Tester cycles to Legion Go TrueStrike stage');
    await click('[data-dev-preview-cycle="gamepad"]');
    await until(() => doc().querySelector('[data-stage-kind="handheld_pc"][data-handheld-model="legion_go_s"]') !== null, 'Gamepad Tester cycles to Legion Go S unibody stage');
    await click('[data-dev-preview-cycle="gamepad"]');
    await until(() => doc().querySelector('[data-stage-kind="handheld_pc"][data-handheld-model="zotac_zone"]') !== null, 'Gamepad Tester cycles to ZOTAC ZONE symmetric radial-dial stage');
    await click('[data-dev-preview-cycle="gamepad"]');
    await until(() => doc().querySelector('[data-stage-kind="handheld_pc"][data-handheld-model="ayaneo_next"]') !== null, 'Gamepad Tester cycles to AYANEO Next organic unibody stage');
    assert(doc().querySelectorAll('[data-stage-kind="handheld_pc"] .pt-v-btn.rear').length === 0, 'AYANEO Next XInput handheld omits rear paddles when capability is absent');
    assert(doc().querySelector('[data-module-id="touchpad"]') === null, 'AYANEO Next omits touchpad module');

    const win = frame.contentWindow as any;
    const origFetch = win.fetch.bind(win);
    win.fetch = async (input: any, init?: any) => {
      const res = await origFetch(input, init);
      if (String(input).includes('/rpc') && typeof init?.body === 'string' && init.body.includes('"get_hardware_topology"')) {
        const data = await res.json();
        data.internal.nvme = { ...data.internal.nvme, model: 'Micron 2400 1TB', capacity_bytes: 1_000_000_000_000, used_bytes: 640_000_000_000 };
        data.internal.tf_card = { device: 'mmcblk0', capacity_bytes: 512_000_000_000, used_bytes: 215_000_000_000 };
        return new win.Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return res;
    };
    try {
      await nav('settings');
      await click('[data-dev-preset="msi_claw_8"]');
      await click('.pt-header-actions button');
      await until(() => doc().querySelector('.pt-deck-box[data-device-variant="msi_claw_8"]') !== null && doc().querySelector('.pt-qam [data-ssd-pct-pill="1"] text') !== null, 'QAM switches to MSI Claw 8 AI+');
      assert(Number(doc().querySelector('.pt-qam [data-ssd-pct-pill="1"] text')?.getAttribute('font-size') ?? '0') >= 7.0 && (doc().querySelector('.pt-qam [data-ssd-pct-pill="1"] text')?.textContent ?? '').includes('64%'), 'MSI Claw 8 AI+ SSD capacity pill uses high-contrast >=7.0pt typography');
      assert((doc().querySelector('.pt-qam [data-tf-placement="top_edge"] text')?.textContent ?? '').includes('TF 42%'), 'MSI Claw 8 AI+ renders crisp top-edge TF 42% badge');

      await click('[data-dev-preview-cycle="qam"]');
      await until(() => doc().querySelector('.pt-deck-box[data-device-variant="rog_ally"]') !== null, 'QAM switches to ROG Ally');
      assert((doc().querySelector('.pt-qam [data-ssd-pct-pill="1"] text')?.textContent ?? '').includes('64%'), 'ROG Ally renders crisp SSD 64% capacity pill');
      assert((doc().querySelector('.pt-qam [data-tf-placement="top_edge"] text')?.textContent ?? '').includes('TF 42%'), 'ROG Ally renders crisp top-edge TF 42% badge');

      await click('[data-dev-preview-cycle="qam"]');
      await until(() => doc().querySelector('.pt-deck-box[data-device-variant="rog_ally_x"]') !== null, 'QAM switches to ROG Ally X');
      await click('[data-dev-preview-cycle="qam"]');
      await until(() => doc().querySelector('.pt-deck-box[data-device-variant="rog_xbox_ally_x"]') !== null, 'QAM switches to ROG Xbox Ally X');
      assert(doc().querySelector('.pt-qam [data-xbox-guide-orb="1"]') !== null, 'ROG Xbox Ally X renders round Xbox Guide button');
      assert((doc().querySelector('.pt-qam [data-ssd-pct-pill="1"] text')?.textContent ?? '').includes('64%'), 'ROG Xbox Ally X horizontal M.2 2280 renders crisp SSD 64% capacity pill');
      assert((doc().querySelector('.pt-qam [data-tf-placement="top_edge"] text')?.textContent ?? '').includes('TF 42%'), 'ROG Xbox Ally X renders crisp top-right TF 42% badge');
      assertNoScreenOutlineRects('.pt-deck-box', 'ROG Xbox Ally X QAM stage');

      // Advance through rog_xbox_ally -> legion_go -> legion_go_s -> zotac_zone -> ayaneo_next
      for (let i = 0; i < 5; i++) await click('[data-dev-preview-cycle="qam"]');
      await until(() => doc().querySelector('.pt-deck-box[data-device-variant="ayaneo_next"]') !== null && doc().querySelector('.pt-qam [data-part="tf"]') === null, 'QAM switches to slotless AYANEO Next');
      assert(doc().querySelector('.pt-qam [data-part="tf"]') === null, 'Slotless handheld never draws a TF card even when host fixture has mmcblk0');
      assertNoScreenOutlineRects('.pt-deck-box', 'Generic Handheld QAM stage');
    } finally {
      win.fetch = origFetch;
    }
  } finally {
    host().setDevPreview(false);
  }
  await until(() => doc().querySelector('[data-dev-preview-bar="qam"]') === null, 'Dev preview bar cleanly removed when disabled');
  assert(doc().querySelector('.pt-deck-box[data-device-kind="steam_deck"]') !== null, 'Stage immediately reverts to host hardware when dev preview disabled');
});
await test("Fan conflicts attribute download and external owners, stay quiet on passive open, lock tabs uniformly, toast on preemption, and auto-recover", async () => {
  await fresh();
  await control('fan', { active: false, downloads: true, target_rpm: 2000, actual_rpm: 1990 });
  await sleep(2100);
  await until(() => !!doc().querySelector('[data-part="fan"]'), 'fan part');
  await click('[data-part="fan"]');
  await until(() => doc().querySelector('.pt-fan-control')?.getAttribute('data-fan-reason') === 'download_mode', 'download_mode attributed on initial QAM open');
  await sleep(120);
  assert(host().toasts.length === 0, 'passive QAM open during download_mode emits zero toasts');
  const qamTabs = [...doc().querySelectorAll('.pt-fan-mode-tabs [role="tab"]')] as HTMLButtonElement[];
  assert(qamTabs.length === 2 && qamTabs.every(btn => btn.disabled && btn.getAttribute('aria-selected') === 'false'), 'both QAM fan tabs disabled with no false active selection');
  assert(qamTabs.every(btn => Number.parseFloat(frame.contentWindow!.getComputedStyle(btn).opacity) < 0.6), 'disabled QAM fan tabs visually grayed out');
  assert(doc().querySelector('.pt-fan-notice')?.textContent?.includes('2000 RPM') === true, 'QAM inline notice reports download mode 2000 RPM');
  assert(doc().querySelector('[data-fan-mode-badge]')?.textContent === en['fan.modeDownload'], 'QAM fan mode badge shows Download mode');
  assert(doc().querySelector('[data-fan-state-badge]')?.textContent === en['fan.stateSystemOwned'], 'QAM fan state badge shows System managed instead of Healthy');

  await full();
  await nav('temperature');
  await until(() => !!doc().querySelector('.pt-hw-top'), 'hardware top stage');
  const baseTopH = geometry('.pt-hw-top').height;
  await click('[data-probe="fan"]');
  await until(() => doc().querySelector('.pt-fan-control')?.getAttribute('data-fan-reason') === 'download_mode', 'hardware page download_mode');
  assert(Math.abs(geometry('.pt-hw-top').height - baseTopH) < 1, 'inline fan notice preserves uniform 196px hardware stage height');
  await until(() => doc().querySelector('[data-hw-fan-status]')?.textContent === en['fan.modeDownload'], 'hardware page status matches QAM attribution');
  const hwTabs = [...doc().querySelectorAll('.pt-hw-fan-box .pt-fan-mode-tabs [role="tab"]')] as HTMLButtonElement[];
  assert(hwTabs.every(btn => btn.disabled && Number.parseFloat(frame.contentWindow!.getComputedStyle(btn).opacity) < 0.6), 'hardware fan tabs disabled and grayed out');
  assert(host().toasts.length === 0, 'passive hardware page browse emits zero toasts');

  await control('fan', { active: false, downloads: false, target_rpm: 4200, actual_rpm: 4180, fantastic: true });
  await until(() => doc().querySelector('.pt-fan-notice')?.textContent?.includes('Fantastic') === true && doc().querySelector('.pt-fan-notice')?.textContent?.includes('4200 RPM') === true, 'Fantastic owner hint and 4200 RPM detected');
  await until(() => doc().querySelector('[data-hw-fan-status]')?.textContent === en['fan.stateYielded'], 'hardware status updates to Yielded');
  assert(host().toasts.length === 0, 'passive external control transition emits zero toasts');

  await control('fan', { active: true, downloads: false, target_rpm: 0, actual_rpm: 2900, fantastic: false });
  await until(() => !(doc().querySelectorAll('.pt-hw-fan-box .pt-fan-mode-tabs [role="tab"]')[0] as HTMLButtonElement)?.disabled, 'auto-recovery unlocks fan tabs when external control releases');
  await until(() => doc().querySelector('[data-hw-fan-status]')?.textContent === en['fan.automatic'], 'hardware status recovers to System automatic');

  (doc().querySelectorAll('.pt-hw-fan-box .pt-fan-mode-tabs [role="tab"]')[1] as HTMLElement).click();
  await untilAsync(async () => (await state()).fan_target === 7300, 'maximum speed acquired after recovery');
  await until(() => doc().querySelector('.pt-fan-control')?.getAttribute('data-fan-phase') === 'maximum', 'UI confirms maximum phase');

  await control('fan', { active: false, downloads: true, target_rpm: 2000, actual_rpm: 2000 });
  await until(() => doc().querySelector('.pt-fan-control')?.getAttribute('data-fan-phase') === 'conflict', 'active maximum session yields on download_mode preemption');
  assert(host().toasts.length === 1 && host().toasts[0].title === en['fan.noticeTitle'], 'active preemption emits exactly one calm yield notice toast');
});
await test("Multi-handheld 4S battery pack, UCSI PD adapter, 16-core adaptive CPU bars and charge status matrices", async () => {
  await fresh();
  const win = frame.contentWindow as any;
  const origFetch = win.fetch.bind(win);
  let externalOnline = true;
  win.fetch = async (input: any, init?: any) => {
    const res = await origFetch(input, init);
    if (String(input).includes('/rpc') && typeof init?.body === 'string') {
      if (init.body.includes('"get_snapshot"')) {
        const data = await res.json();
        if (data.sample) {
          data.sample.supply = externalOnline ? 'external' : 'battery';
          data.sample.battery_state = externalOnline ? 'Charging' : 'Discharging';
        }
        return new win.Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (init.body.includes('"get_power_info"')) {
        const data = await res.json();
        data.battery = {
          ...data.battery,
          supply: externalOnline ? 'external' : 'battery',
          state: externalOnline ? 'Charging' : 'Discharging',
          voltage_v: 17.1,
          energy_design_wh: 80.0,
          pack_layout: 'rect_pack',
          series_cells: 4,
          sailing_supported: false,
        };
        data.adapter = externalOnline
          ? { protocol: 'PD', voltage_v: null, current_a: 3.0, limit_w: null }
          : { voltage_v: null, current_a: null, limit_w: null };
        return new win.Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (init.body.includes('"get_power_flow"')) {
        const data = await res.json();
        data.cpu = {
          ...(data.cpu || { total_w: 18.4 }),
          cores_w: Array.from({ length: 16 }, (_, idx) => Number((0.8 + idx * 0.1).toFixed(2))),
        };
        return new win.Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
    }
    return res;
  };
  try {
    await full();
    await nav('power');
    await until(() => (doc().body.textContent ?? '').includes('4-Cell Series Pack (4S)') && (doc().body.textContent ?? '').includes('PD · 3.0A'), '4S pack and online UCSI PD · 3.0A rendered');
    assert(doc().querySelector('.pt-sailing-v3') === null, 'Non-Deck handheld hides Steam Deck Sailing Mode toggle cleanly');
    assert(doc().querySelector('[data-power-protection-summary="1"]') !== null, 'Limit-only handheld renders compact ACPI protection summary instead of dead whitespace');
    assert(doc().querySelector('.pt-power-bottom.is-limit-only') !== null, 'Bottom grid uses balanced limit-only layout');

    host().setDevPreview(true);
    host().setDevPreset('msi_claw_a1m');
    await until(() => doc().querySelector('[data-pack-variant="msi_claw_a1m"]') !== null, 'DEV preview switches PowerInfoPage to MSI Claw A1M stepped wing pack');
    await until(() => (doc().querySelector('.pt-health-reading')?.textContent ?? '').includes('53.00 Wh'), 'DEV preview scales BatteryHealthChart reading to MSI Claw A1M 53.00 Wh');
    {
      const clawBoxes = [...doc().querySelectorAll('[data-cell-box]')];
      const clawFills = [...doc().querySelectorAll('[data-cell-fill]')];
      assert(clawBoxes.length === 3 && clawFills.length === 3, 'MSI Claw A1M renders 3 independent cell gauges');
      const r0 = Number(clawFills[0].getAttribute('height')) / Number(clawBoxes[0].getAttribute('height'));
      const r1 = Number(clawFills[1].getAttribute('height')) / Number(clawBoxes[1].getAttribute('height'));
      assert(Math.abs(r0 - r1) < 0.02, `MSI Claw side wing and tall center cell fill synchronously (${r0} vs ${r1})`);
      assert(clawFills[0].getAttribute('y') !== clawFills[1].getAttribute('y'), 'MSI Claw stepped cells have per-cell liquid levels rather than one flat waterline');
    }
    host().setDevPreset('zotac_zone');
    await until(() => doc().querySelector('[data-pack-variant="zotac_zone"]') !== null, 'DEV preview switches PowerInfoPage to ZOTAC ZONE vertical 3-stack pack');
    await until(() => (doc().querySelector('.pt-health-reading')?.textContent ?? '').includes('48.50 Wh'), 'DEV preview scales BatteryHealthChart reading to ZOTAC ZONE 48.50 Wh');
    {
      const zBoxes = [...doc().querySelectorAll('[data-cell-box]')];
      const zFills = [...doc().querySelectorAll('[data-cell-fill]')];
      assert(zBoxes.length === 3 && zFills.length === 3, 'ZOTAC ZONE renders 3 vertically stacked cell gauges');
      for (let i = 0; i < 3; i += 1) {
        const ratio = Number(zFills[i].getAttribute('height')) / Number(zBoxes[i].getAttribute('height'));
        assert(ratio > 0.3 && ratio < 0.99, `ZOTAC ZONE stacked cell ${i} discharges synchronously (${ratio})`);
      }
    }
    assert(doc().querySelector('.pt-power-bottom.is-full-health') !== null, 'Device without hardware charge limit expands BatteryHealthChart full width');
    assert(doc().querySelector('.pt-power-controls') === null, 'Zero empty right control card when neither Charge Limit nor Sailing is supported');
    await click('[data-dev-preview-cycle="power"]');
    await until(() => doc().querySelector('[data-pack-variant="ayaneo_next"]') !== null, 'PowerInfoPage DEV pill cycles to AYANEO NEXT vertical dual-bay pack');
    host().setDevPreview(false);
    await until(() => doc().querySelector('.pt-power-bottom.is-limit-only') !== null, 'Restores mocked host battery capability state after exiting DEV preview');
    externalOnline = false;
    await nav('temperature');
    await until(() => !!doc().querySelector('[data-probe="apu"]'), 'temperature apu probe');
    await click('[data-probe="apu"]');
    await until(() => doc().querySelectorAll('.pt-hw-top svg rect').length > 16, 'apu probe rendered');
    for (const r of [...doc().querySelectorAll('.pt-hw-top svg rect')]) {
      const x = Number(r.getAttribute('x') ?? '0');
      const w = Number(r.getAttribute('width') ?? '0');
      if (Number.isFinite(x) && Number.isFinite(w) && w < 30 && x > 140) {
        assert(x + w <= 330.5, `16-core bar stays inside 330px SVG viewBox: x=${x}, w=${w}`);
      }
    }
    await nav('power');
    await until(() => (doc().body.textContent ?? '').includes(en['power.unplugged']), 'Unplugged shown when discharging even on UCSI systems');
  } finally {
    win.fetch = origFetch;
  }

  const ps = host().compat.powerStatus;
  const now = 10_000;
  const mkInfo = (over: any = {}) => ({
    timestamp: over.timestamp ?? (now - 2),
    battery: { state: 'Discharging', supply: 'battery', voltage_v: 15.2, ...(over.battery || {}) },
    adapter: { voltage_v: null, current_a: null, limit_w: null, ...(over.adapter || {}) },
    last_charge: { elapsed_seconds: 3720, reason: null, ...(over.last_charge || {}) },
    estimate: { status: 'available', seconds: 5400, updated_at: now - 5, ...(over.estimate || {}) },
  });
  assert(ps.lastChargeText(mkInfo({ timestamp: now + 5 }), now) === en['charge.unknown'], 'future timestamp rejected');
  assert(ps.lastChargeText(mkInfo({ battery: { state: 'Charging' } }), now) === en['charge.charging'], 'charging state');
  assert(ps.lastChargeText(mkInfo({ last_charge: { elapsed_seconds: null } }), now) === en['charge.unknown'], 'null elapsed');
  assert(ps.lastChargeText(mkInfo(), now).length > 0, 'formatted elapsed');
  for (const r of ['charging', 'charge_end_unobserved', 'sampling_gap', 'suspend', 'clock_discontinuity', 'battery_state_unknown', 'sampling_stale', 'custom_unknown']) {
    assert(Boolean(ps.lastChargeReason(mkInfo({ last_charge: { reason: r } }))), 'charge reason ' + r);
  }
  assert(ps.lastChargeReason(mkInfo()) === undefined, 'empty reason');
  assert(ps.chargeEstimateText(mkInfo(), 'Charging', 'external', null, now) === en['charge.expired'], 'null sampleAt expired');
  assert(ps.chargeEstimateText(mkInfo(), 'Full', 'external', now - 1, now) === en['charge.full'], 'full');
  assert(ps.chargeEstimateText(mkInfo(), 'Discharging', 'battery', now - 1, now) === en['charge.notCharging'], 'not charging');
  assert(ps.chargeEstimateText(mkInfo(), 'Charging', 'battery', now - 1, now) === en['charge.noEstimate'], 'battery supply');
  assert(ps.chargeEstimateText(null, 'Charging', 'external', now - 1, now) === en['charge.noEstimate'], 'null info');
  assert(ps.chargeEstimateText(mkInfo({ battery: { state: 'Charging' }, estimate: { status: 'stale', seconds: 600, updated_at: now - 5 } }), 'Charging', 'external', now - 1, now) === en['charge.estimateStale'], 'stale estimate');
  assert(ps.chargeEstimateText(mkInfo({ battery: { state: 'Charging' }, estimate: { status: 'unavailable', seconds: null, updated_at: now - 5 } }), 'Charging', 'external', now - 1, now) === en['charge.noEstimate'], 'unavailable estimate');
  assert(ps.chargeEstimateText(mkInfo({ battery: { state: 'Charging' }, estimate: { status: 'available', seconds: 5400, updated_at: now - 5 } }), 'Charging', 'external', now - 1, now).includes('1'), '1h 30m');
  assert(ps.chargeEstimateText(mkInfo({ battery: { state: 'Charging' }, estimate: { status: 'available', seconds: 7200, updated_at: now - 5 } }), 'Charging', 'external', now - 1, now).includes('2'), '2h exact');
  assert(ps.chargeEstimateText(mkInfo({ battery: { state: 'Charging' }, estimate: { status: 'available', seconds: 900, updated_at: now - 5 } }), 'Charging', 'external', now - 1, now).includes('15'), '15m only');
  assert(ps.deriveAdapterDisplayText('external', { limit_w: 65, voltage_v: 20, current_a: 3.25 }) === '65W', '65W');
  assert(ps.deriveAdapterDisplayText('external', { protocol: 'PD', current_a: null, voltage_v: null, limit_w: null }) === 'PD', 'PD only');
  assert(ps.deriveAdapterDisplayText('external', { protocol: null, current_a: 2.4, voltage_v: null, limit_w: null }) === '2.4A', '2.4A only');
  assert(ps.deriveAdapterDisplayText('external', { protocol: null, current_a: null, voltage_v: null, limit_w: null }) === en['supply.external'], 'external fallback');
  assert(ps.deriveBatteryPackView({ pack_layout: 'rect_pack', series_cells: null, voltage_v: 11.4 }).cells.length === 3, '3S fallback from voltage');
  assert(ps.deriveBatteryPackView({ pack_layout: 'rect_pack', series_cells: null, voltage_v: 7.4 }).cells.length === 2, '2S fallback from voltage');
});

await test("Interactive QamFanCurve scrubbing, QamChargeLimit pointer/corridor, SailingControl delta commit and nativeCompat host probes", async () => {
  await fresh();
  const win = frame.contentWindow as any;

  await until(() => !!doc().querySelector('[data-part="fan"]'), 'fan part');
  await click('[data-part="fan"]');
  await until(() => !!doc().querySelector('.pt-curve-svg'), 'fan curve svg mounted');
  const unitBtn = doc().querySelector('[data-unit-toggle]') as HTMLElement | null;
  if (unitBtn) unitBtn.click();
  const fanFocus = element('.pt-qam-fan-focus');
  const curveSvg = element('.pt-curve-svg');
  for (let cycle = 0; cycle < 3; cycle++) {
    const r = curveSvg.getBoundingClientRect();
    const cx = r.left + r.width * 0.55;
    const cy = r.top + r.height * 0.5;
    curveSvg.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, pointerId: 1, pointerType: 'mouse', clientX: cx, clientY: cy, isPrimary: true, button: 0 }));
    curveSvg.dispatchEvent(new win.PointerEvent('pointermove', { bubbles: true, pointerId: 1, pointerType: 'mouse', clientX: cx + 18, clientY: cy, isPrimary: true, button: 0 }));
    curveSvg.dispatchEvent(new win.PointerEvent('pointerup', { bubbles: true, pointerId: 1, pointerType: 'mouse', clientX: cx + 18, clientY: cy, isPrimary: true, button: 0 }));
    curveSvg.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, pointerId: 2, pointerType: 'touch', clientX: cx, clientY: cy, isPrimary: true, button: 0 }));
    curveSvg.dispatchEvent(new win.PointerEvent('pointermove', { bubbles: true, pointerId: 2, pointerType: 'touch', clientX: cx + 22, clientY: cy + 2, isPrimary: true, button: 0 }));
    curveSvg.dispatchEvent(new win.PointerEvent('pointercancel', { bubbles: true, pointerId: 2, pointerType: 'touch', clientX: cx + 22, clientY: cy + 2, isPrimary: true, button: 0 }));
    fanFocus.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await sleep(30);
    fanFocus.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await sleep(30);
  }

  await click('[data-part="battery"]');
  await until(() => !!doc().querySelector('.pt-qam-charge-bar .pt-native-rail'), 'charge rail');
  const qamRail = element('.pt-qam-charge-bar .pt-native-rail');
  const qr = qamRail.getBoundingClientRect();
  qamRail.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, pointerId: 3, pointerType: 'mouse', clientX: qr.left + qr.width * 0.75, clientY: qr.top + 4, isPrimary: true, button: 0 }));
  qamRail.dispatchEvent(new win.PointerEvent('pointermove', { bubbles: true, pointerId: 3, pointerType: 'mouse', clientX: qr.left + qr.width * 0.85, clientY: qr.top + 4, isPrimary: true, button: 0 }));
  qamRail.dispatchEvent(new win.PointerEvent('pointerup', { bubbles: true, pointerId: 3, pointerType: 'mouse', clientX: qr.left + qr.width * 0.85, clientY: qr.top + 4, isPrimary: true, button: 0 }));
  await sleep(30);
  qamRail.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, pointerId: 4, pointerType: 'touch', clientX: qr.left + qr.width * 0.70, clientY: qr.top + 4, isPrimary: true, button: 0 }));
  qamRail.dispatchEvent(new win.PointerEvent('pointermove', { bubbles: true, pointerId: 4, pointerType: 'touch', clientX: qr.left + qr.width * 0.70 + 16, clientY: qr.top + 4, isPrimary: true, button: 0 }));
  qamRail.dispatchEvent(new win.PointerEvent('pointerup', { bubbles: true, pointerId: 4, pointerType: 'touch', clientX: qr.left + qr.width * 0.70 + 16, clientY: qr.top + 4, isPrimary: true, button: 0 }));
  await click('.pt-qam-limit input');
  element('.pt-qam-charge-bar').dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await sleep(30);
  assert(host().settingWrites.at(-1).value === true, 'Enter on disabled charge limit re-enables native limit');

  await full();
  await nav('power');
  await until(() => !!doc().querySelector('.pt-sailing-v3 .pt-native-rail'), 'sailing rail');
  const sailFocus = element('.pt-sailing-v3 .pt-d-focus-item');
  sailFocus.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => sailFocus.classList.contains('is-editing'), 'sailing edit start');
  sailFocus.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  sailFocus.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => !sailFocus.classList.contains('is-editing'), 'sailing edit committed');
  const sailRail = element('.pt-sailing-v3 .pt-native-rail');
  const sr = sailRail.getBoundingClientRect();
  sailRail.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, pointerId: 5, pointerType: 'mouse', clientX: sr.left + sr.width * 0.3, clientY: sr.top + 4, isPrimary: true, button: 0 }));
  sailRail.dispatchEvent(new win.PointerEvent('pointermove', { bubbles: true, pointerId: 5, pointerType: 'mouse', clientX: sr.left + sr.width * 0.25, clientY: sr.top + 4, isPrimary: true, button: 0 }));
  sailRail.dispatchEvent(new win.PointerEvent('pointerup', { bubbles: true, pointerId: 5, pointerType: 'mouse', clientX: sr.left + sr.width * 0.25, clientY: sr.top + 4, isPrimary: true, button: 0 }));
  await sleep(60);

  const nc = host().compat.nativeCompat;
  const removed: number[] = [];
  const added: number[] = [];
  const mockStore = {
    AddMinimumCompositionStateRequest: (m: number) => { added.push(m); },
    RemoveMinimumCompositionStateRequest: (m: number) => { removed.push(m); },
  };
  const played: number[] = [];
  const entries = [{ pathname: '/library' }, { pathname: '/power-timeline' }];
  let idx = 0;
  const fakeHistory = {
    get entries() { return entries; },
    get index() { return idx; },
    get location() { return entries[idx]; },
    push: (pathname: string) => { entries.push({ pathname }); idx = entries.length - 1; },
    replace: (pathname: string) => { entries[idx] = { pathname }; },
    go: (delta: number) => { idx = Math.max(0, Math.min(entries.length - 1, idx + delta)); },
    goBack: () => { if (idx > 0) idx -= 1; },
    listen: () => () => {},
  };
  const mockRouter: any = {
    m_GamepadUIAudioStore: { PlayNavSound: (id: number) => played.push(id) },
    m_WindowStore: {
      GamepadUIMainWindowInstance: {
        CompositionStateStore: mockStore,
        Navigate: (p: string) => fakeHistory.push(p),
        NavigateBack: () => fakeHistory.goBack(),
        m_history: fakeHistory,
      },
    },
  };
  const fakeHost: any = {
    DFL: {
      Router: mockRouter,
      ESteamUISound: { SliderUp: 11, SliderDown: 12, ChangeTabs: 13, DefaultOk: 14 },
      Navigation: { Navigate: (p: string) => fakeHistory.push(p), NavigateBack: () => fakeHistory.goBack() },
    },
    DeckyPluginLoader: {
      hasPlugin: () => true,
      routerHook: { routes: ['base', ['decky']], routerState: { _routes: { has: () => true }, notifyUpdate: () => {} } },
    },
  };
  assert(nc.resolveNativeCompositionHook(undefined) === null, 'null composition hook');
  assert(typeof nc.resolveNativeCompositionHook((pred: any) => {
    const fn = function useComp() { return '.AddMinimumCompositionStateRequest( .RemoveMinimumCompositionStateRequest( .useEffect('; };
    return pred(fn) ? fn : undefined;
  }) === 'function', 'legacy composition hook');
  const detach = nc.attachCompositionStateRequest(3, 'Power Timeline', mockRouter, fakeHost);
  assert(typeof detach === 'function' && added.includes(3), 'composition state attached');
  detach!();
  assert(removed.includes(3), 'composition state detached');
  const audio = nc.resolveNavAudioFromHost(mockRouter, fakeHost);
  assert(Boolean(audio), 'direct DFL nav audio');
  audio?.player.PlayNavSound(audio.ids.confirm);
  const wpHost: any = {
    SteamUIStore: { m_GamepadUIAudioStore: { PlayNavSound: (id: number) => played.push(id) } },
    webpackChunksteamui: {
      push: (arr: any) => arr[2]({ m: { a: function mod() { return 'SliderUp=21,SliderDown=22,ChangeTabs=23,DefaultOk=24'; } } }),
    },
  };
  Object.setPrototypeOf(wpHost.webpackChunksteamui, Array.prototype);
  nc.resolveNavAudioFromHost(null, wpHost);
  const report = nc.probeNativeCompat(undefined, mockRouter, fakeHost);
  assert(report.native_composition === 'store' && report.nav_audio === 'direct', 'probeNativeCompat report');
  assert(nc.invalidateDeckyRouteCache(fakeHost) === true, 'invalidateDeckyRouteCache');
  nc.navigateToPowerTimeline('/power-timeline', mockRouter, undefined, fakeHost);
  nc.replacePowerTimelineRoute('/power-timeline', mockRouter, fakeHost);
  nc.exitPowerTimelineRoute('/power-timeline', mockRouter, undefined, fakeHost);
  nc.armHotReloadRouteHandoff({ page: 'settings', fromQam: false, host: fakeHost });
  nc.consumeHotReloadRouteHandoff({ onRestorePage: () => {}, router: mockRouter, host: fakeHost });
  nc.cancelHotReloadWatcher(fakeHost);

  const fu = host().compat.fanUiState;
  for (const tone of ['mint', 'blue', 'warn', 'muted'] as const) assert(fu.fanToneCssVar(tone).startsWith('var('), 'tone var');
  const trFn = (k: string) => en[k as keyof typeof en] ?? k;
  let prevToast: any = { phase: null, reason: null };
  for (const st of [
    null,
    { available: false, supported: false },
    { available: true, phase: 'conflict', reason: 'service_transition', target_rpm: 3000, actual_rpm: 2900 },
    { available: true, phase: 'conflict', reason: 'service_stopped', target_rpm: 0, actual_rpm: 2800 },
    { available: true, phase: 'conflict', reason: 'external_manual', target_rpm: 5000, actual_rpm: 4950 },
    { available: true, phase: 'degraded', mode: 'automatic', actual_rpm: 3200, target_rpm: 0 },
    { available: true, phase: 'fault', reason: 'tach_fault', actual_rpm: 0, target_rpm: 0 },
  ]) {
    const input = { status: st as any, busy: false, actionError: null };
    const model = fu.deriveFanUiModel(input);
    assert(typeof model.tabsDisabled === 'boolean', 'fan model derived');
    if (model.inlineNotice) fu.resolveFanNotice(model.inlineNotice, trFn);
    const dec = fu.evaluateFanToastDecision(prevToast, input, 'passive', 1, null);
    prevToast = dec.nextPrev;
  }
});

await test('Multi-device replayed Rust snapshots, millisecond edit-hold poll injection and 32-session high-cardinality matrix', async () => {
  await fresh();
  const win = frame.contentWindow as any;
  const ptTest = () => win.__PT_TEST__;
  assert(typeof ptTest()?.flushBackendPoll === 'function', '__PT_TEST__.flushBackendPoll exposed');
  assert(typeof ptTest()?.advanceClockMs === 'function', '__PT_TEST__.advanceClockMs exposed');
  assert(typeof ptTest()?.getSailingSnapshot === 'function', '__PT_TEST__.getSailingSnapshot exposed');

  const waitNextFrame = () =>
    new Promise<void>((resolve) => win.requestAnimationFrame(() => win.setTimeout(resolve, 0)));

  const staleSailing = await api('/rpc', { method: 'get_sailing_status', args: [] });
  await until(
    () => (host().inFlightRpcs ?? 0) === 0 && !ptTest().getSailingSnapshot()?.busy,
    'initial RPC transport idle before edit-hold poll injection',
  );

  // 1A) QamChargeLimit: >3.5s (4,000ms) FixtureDate clock advance + 2 consecutive <500ms stale polls delivering distinct values (94% then 91%)
  await until(() => !!doc().querySelector('.pt-qam-charge-bar'), 'QAM charge limit bar');
  const qamBar = element('.pt-qam-charge-bar');
  qamBar.focus();
  qamBar.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => qamBar.classList.contains('is-editing'), 'QAM charge limit enters editing');
  for (let i = 0; i < 5; i++) {
    qamBar.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  }
  await until(() => qamBar.textContent?.includes('75%'), 'QAM draft stepped to 75%');

  const qamClockBefore = win.Date.now();
  const qamClockAfter = ptTest().advanceClockMs(4000);
  assert(qamClockAfter - qamClockBefore >= 4000 && win.Date.now() - qamClockBefore >= 4000, 'FixtureDate advanced by 4000ms (>3.5s hold period)');

  host().rpcOverrides = {
    get_sailing_status: async () => ({ ...staleSailing }),
    update_native_charge_settings: async () => ({ ...staleSailing }),
  };
  const verifyQamStalePollDelivered = (params: {
    newReads: ReadonlyArray<{ key: string; value: unknown; caller?: string }>;
    newDispatches: ReadonlyArray<{
      owner?: string;
      callerInQam?: boolean;
      action?: { type?: string; value?: unknown; now?: unknown; externalEnabled?: unknown };
      reducerVerified?: boolean;
      reducerActionValue?: unknown;
      nextState?: { phase?: string; shown?: unknown; baseline?: unknown } | null;
    }>;
    expectedLimit: number;
    expectedDraft: number;
    minActionNow: number;
    elapsedMs: number;
  }): { valid: boolean; reason: string } => {
    if (!Number.isFinite(params.elapsedMs) || params.elapsedMs >= 500) {
      return { valid: false, reason: `flush_exceeded_500ms:${params.elapsedMs}` };
    }
    const qamLimitReads = params.newReads.filter(
      (r) => r.key === 'steamos_charge_limit' && r.caller === 'QamChargeLimit',
    );
    const qamEnabledReads = params.newReads.filter(
      (r) => r.key === 'steamos_charge_limit_enabled' && r.caller === 'QamChargeLimit',
    );
    if (qamLimitReads.length === 0 || qamEnabledReads.length === 0) {
      return { valid: false, reason: 'target_qam_charge_limit_did_not_poll_client_settings' };
    }
    if (!qamLimitReads.every((r) => r.value === params.expectedLimit)) {
      return {
        valid: false,
        reason: `target_qam_read_wrong_limit:${JSON.stringify(qamLimitReads)}!=${params.expectedLimit}`,
      };
    }
    const qamPollTicks = params.newDispatches.filter(
      (d) => d.owner === 'QamChargeLimit' && d.callerInQam === true && d.action?.type === 'poll_tick',
    );
    if (qamPollTicks.length === 0) {
      return { valid: false, reason: 'target_qam_did_not_dispatch_poll_tick_into_edit_hold_reducer' };
    }
    if (
      !qamPollTicks.every(
        (d) =>
          d.action?.value === params.expectedLimit &&
          d.action?.externalEnabled === true &&
          typeof d.action?.now === 'number' &&
          Number.isFinite(d.action.now) &&
          d.action.now >= params.minActionNow,
      )
    ) {
      return {
        valid: false,
        reason: `target_qam_dispatched_wrong_poll_tick_value_or_clock:${JSON.stringify(qamPollTicks)}!=${params.expectedLimit}@>=${params.minActionNow}`,
      };
    }
    if (
      !qamPollTicks.every(
        (d) => d.reducerVerified === true && Object.is(d.reducerActionValue, params.expectedLimit),
      )
    ) {
      return {
        valid: false,
        reason: `target_qam_reducer_received_wrong_poll_tick_value:${JSON.stringify(qamPollTicks)}!=${params.expectedLimit}`,
      };
    }
    if (!qamPollTicks.every((d) => d.nextState?.phase === 'editing' && d.nextState?.shown === params.expectedDraft)) {
      return {
        valid: false,
        reason: `target_qam_reducer_did_not_preserve_editing_draft:${JSON.stringify(qamPollTicks)}`,
      };
    }
    return { valid: true, reason: 'ok' };
  };

  try {
    // Counterexamples (R2 P0-4 & R4 P0-3):
    // 1) SailingBridge genuinely reads 94 and 91 while QAM uses cached 80 without reading -> MUST fail
    // 2) QAM itself genuinely reads 94 and 91 from host settingsStore, BUT dispatches cached baseline 80 (or skips poll_tick) into reduceEditHoldState during editing -> MUST fail
    {
      const { createInitialEditHoldState, reduceEditHoldState } = host().compat.useEditHoldSync;
      const { readHostSteamChargeSettings } = host().compat.sailing;
      let simState = createInitialEditHoldState(80);
      simState = reduceEditHoldState(simState, { type: 'start_edit', current: 80 });
      simState = reduceEditHoldState(simState, { type: 'step_draft', value: 75, holdMs: 3000, now: 1000 });
      for (const staleCe of [94, 91]) {
        ptTest().setClientSetting('steamos_charge_limit', staleCe);
        const ceReadsBefore = host().settingReads.length;
        const sailingObserved = readHostSteamChargeSettings();
        assert(sailingObserved.limit === staleCe, `SailingBridge counterexample read ${staleCe}%`);
        const qamPollVal = simState.phase === 'editing' ? 80 : staleCe;
        simState = reduceEditHoldState(simState, { type: 'poll_tick', value: qamPollVal, now: 5000, externalEnabled: true });
        const ceSlice = host().settingReads.slice(ceReadsBefore);
        assert(
          ceSlice.some((r: any) => r.key === 'steamos_charge_limit' && r.value === staleCe && r.caller === 'SailingBridge'),
          `global settingReads captured SailingBridge reading ${staleCe}%`,
        );
        assert(
          verifyQamStalePollDelivered({
            newReads: ceSlice,
            newDispatches: [
              {
                owner: 'QamChargeLimit',
                callerInQam: true,
                action: { type: 'poll_tick', value: 80, now: qamClockAfter, externalEnabled: true },
                nextState: simState,
              },
            ],
            expectedLimit: staleCe,
            expectedDraft: 75,
            minActionNow: qamClockAfter,
            elapsedMs: 0.2,
          }).valid === false,
          `P0-4 counterexample (Sailing reads ${staleCe}%, QAM uses cached 80% without reading) must fail target-bound QAM poll verifier`,
        );
        // R4 P0-3 exact counterexample: QAM genuinely reads 94/91 from host settingsStore, THEN passes cached 80 into poll_tick reducer
        const qamReadRealButDispatchedCached80 = verifyQamStalePollDelivered({
          newReads: [
            ...ceSlice,
            { key: 'steamos_charge_limit_enabled', value: true, caller: 'QamChargeLimit' },
            { key: 'steamos_charge_limit', value: staleCe, caller: 'QamChargeLimit' },
          ],
          newDispatches: [
            {
              owner: 'QamChargeLimit',
              callerInQam: true,
              action: { type: 'poll_tick', value: 80, now: qamClockAfter, externalEnabled: true },
              nextState: simState,
            },
          ],
          expectedLimit: staleCe,
          expectedDraft: 75,
          minActionNow: qamClockAfter,
          elapsedMs: 0.2,
        });
        assert(
          qamReadRealButDispatchedCached80.valid === false &&
            qamReadRealButDispatchedCached80.reason.startsWith('target_qam_dispatched_wrong_poll_tick_value_or_clock:'),
          `R4 P0-3 counterexample (QAM reads ${staleCe}% but dispatches cached 80% to edit-hold reducer) must be rejected`,
        );
        // R4 P0-3 counterexample B: QAM reads 94/91 from host settingsStore, THEN short-circuits before dispatching poll_tick
        assert(
          verifyQamStalePollDelivered({
            newReads: [
              { key: 'steamos_charge_limit_enabled', value: true, caller: 'QamChargeLimit' },
              { key: 'steamos_charge_limit', value: staleCe, caller: 'QamChargeLimit' },
            ],
            newDispatches: [],
            expectedLimit: staleCe,
            expectedDraft: 75,
            minActionNow: qamClockAfter,
            elapsedMs: 0.2,
          }).valid === false,
          `R4 P0-3 counterexample (QAM reads ${staleCe}% without dispatching poll_tick into reducer) must be rejected`,
        );
        // R5 P0-2 counterexample C: QAM reads 94/91 AND dispatch callback receives 94/91, BUT in-hook mutation replaces actual reduceEditHoldState input with cached baseline 80
        const inHookReplacedReducerInput = verifyQamStalePollDelivered({
          newReads: [
            { key: 'steamos_charge_limit_enabled', value: true, caller: 'QamChargeLimit' },
            { key: 'steamos_charge_limit', value: staleCe, caller: 'QamChargeLimit' },
          ],
          newDispatches: [
            {
              owner: 'QamChargeLimit',
              callerInQam: true,
              action: { type: 'poll_tick', value: staleCe, now: qamClockAfter, externalEnabled: true },
              reducerVerified: true,
              reducerActionValue: 80,
              nextState: simState,
            },
          ],
          expectedLimit: staleCe,
          expectedDraft: 75,
          minActionNow: qamClockAfter,
          elapsedMs: 0.2,
        });
        assert(
          inHookReplacedReducerInput.valid === false &&
            inHookReplacedReducerInput.reason.startsWith('target_qam_reducer_received_wrong_poll_tick_value:'),
          `R5 P0-2 counterexample (QAM reads & dispatches ${staleCe}%, but reducer receives cached 80%) must be rejected`,
        );
      }
      ptTest().setClientSetting('steamos_charge_limit', 80);
    }

    const qamStaleSequence = [94, 91];
    for (let idx = 0; idx < qamStaleSequence.length; idx++) {
      const pass = idx + 1;
      const staleLimit = qamStaleSequence[idx];
      ptTest().setClientSetting('steamos_charge_limit', staleLimit);
      const readsBefore = host().settingReads.length;
      const dispatchesBefore = host().editHoldDispatches.length;
      const flushStart = performance.now();
      const flushedCount = await ptTest().flushBackendPoll();
      const flushElapsed = performance.now() - flushStart;
      assert(flushedCount >= 2, `QamChargeLimit poll flush #${pass} invoked registered callbacks (${flushedCount})`);
      const newReads = host().settingReads.slice(readsBefore);
      const newDispatches = host().editHoldDispatches.slice(dispatchesBefore);
      const deliveryVerdict = verifyQamStalePollDelivered({
        newReads,
        newDispatches,
        expectedLimit: staleLimit,
        expectedDraft: 75,
        minActionNow: qamClockAfter,
        elapsedMs: flushElapsed,
      });
      assert(
        deliveryVerdict.valid,
        `QamChargeLimit poll flush #${pass} (${flushElapsed.toFixed(2)}ms) failed reducer-bound delivery proof for ${staleLimit}%: ${deliveryVerdict.reason} (reads=${JSON.stringify(newReads)}, dispatches=${JSON.stringify(newDispatches)})`,
      );
      await waitNextFrame();
      assert(
        qamBar.classList.contains('is-editing') &&
          qamBar.textContent?.includes('75%') &&
          !qamBar.textContent?.includes(`${staleLimit}%`),
        `QamChargeLimit 75% draft survived 4000ms advance + reducer-delivered stale ${staleLimit}% poll #${pass} after React commit`,
      );
    }

    // External enabled -> false while editing must immediately abort edit mode
    ptTest().setClientSetting('steamos_charge_limit_enabled', false);
    const disStart = performance.now();
    await ptTest().flushBackendPoll();
    const disElapsed = performance.now() - disStart;
    assert(disElapsed < 500, `QamChargeLimit external disable flush took ${disElapsed.toFixed(2)}ms (< 500ms)`);
    await until(() => !qamBar.classList.contains('is-editing') && qamBar.textContent?.includes(en['qam.chargeUnlimited']), 'external disable cleanly exits QAM editing');

    ptTest().setClientSetting('steamos_charge_limit_enabled', true);
    ptTest().setClientSetting('steamos_charge_limit', 80);
    await ptTest().flushBackendPoll();
    await until(() => qamBar.textContent?.includes('80%'), 'restored 80% native limit');
  } finally {
    host().rpcOverrides = null;
    ptTest().resetClockOffset();
  }

  // 1B) SailingControl: >3.5s (4,000ms) clock advance + occupied-nativeRequest negative proof + 2 consecutive <500ms stale polls delivering 9% then 8%
  await full();
  await nav('power');
  await until(() => !!doc().querySelector('.pt-sailing-v3 .pt-d-focus-item'), 'SailingControl mounted');
  await until(
    () => (host().inFlightRpcs ?? 0) === 0 && !ptTest().getSailingSnapshot()?.busy,
    'Sailing bridge idle before entering SailingControl edit mode',
  );
  const sailItem = element('.pt-sailing-v3 .pt-d-focus-item');
  sailItem.focus();
  sailItem.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => sailItem.classList.contains('is-editing'), 'SailingControl enters editing');
  for (let i = 0; i < 3; i++) {
    sailItem.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  }
  await until(() => sailItem.textContent?.includes('Δ13%'), 'SailingControl draft stepped to Δ13%');

  const sailClockBefore = win.Date.now();
  const sailClockAfter = ptTest().advanceClockMs(4000);
  assert(sailClockAfter - sailClockBefore >= 4000 && win.Date.now() - sailClockBefore >= 4000, 'FixtureDate advanced 4000ms during SailingControl edit');

  const latestSailing = await api('/rpc', { method: 'get_sailing_status', args: [] });
  await until(
    () => (host().inFlightRpcs ?? 0) === 0 && !ptTest().getSailingSnapshot()?.busy,
    'Sailing bridge idle before stale poll delivery checks',
  );

  const evaluateSailingPollDelivery = (params: {
    newCalls: ReadonlyArray<{ method: string; args: any[] }>;
    newRecords: ReadonlyArray<{ method: string; ok: boolean; result?: any }>;
    newDispatches: ReadonlyArray<{
      owner?: string;
      callerInSailing?: boolean;
      action?: { type?: string; value?: unknown; now?: unknown; externalEnabled?: unknown };
      reducerVerified?: boolean;
      reducerActionValue?: unknown;
      nextState?: { phase?: string; shown?: unknown } | null;
    }>;
    liveDelta: unknown;
    expectedDelta: number;
    expectedDraft: number;
    minActionNow: number;
    elapsedMs: number;
  }): { valid: boolean; reason: string } => {
    if (!Number.isFinite(params.elapsedMs) || params.elapsedMs >= 500) {
      return { valid: false, reason: `flush_exceeded_500ms:${params.elapsedMs}` };
    }
    const targetCalls = params.newCalls.filter(
      (c) => c.method === 'update_native_charge_settings' || c.method === 'get_sailing_status',
    );
    const targetRecords = params.newRecords.filter(
      (r) =>
        (r.method === 'update_native_charge_settings' || r.method === 'get_sailing_status') &&
        r.ok === true &&
        r.result?.delta_percent === params.expectedDelta,
    );
    if (targetCalls.length < 1 || targetRecords.length < 1 || params.liveDelta !== params.expectedDelta) {
      return {
        valid: false,
        reason: `sailing_bridge_not_updated:calls=${targetCalls.length},records=${targetRecords.length},live=${params.liveDelta}!=${params.expectedDelta}`,
      };
    }
    const sailingPollTicks = params.newDispatches.filter(
      (d) => d.owner === 'SailingControl' && d.callerInSailing === true && d.action?.type === 'poll_tick',
    );
    if (sailingPollTicks.length === 0) {
      return { valid: false, reason: 'target_sailing_control_did_not_dispatch_poll_tick_into_edit_hold_reducer' };
    }
    if (
      !sailingPollTicks.every(
        (d) =>
          d.action?.value === params.expectedDelta &&
          d.action?.externalEnabled === true &&
          typeof d.action?.now === 'number' &&
          Number.isFinite(d.action.now) &&
          d.action.now >= params.minActionNow,
      )
    ) {
      return {
        valid: false,
        reason: `target_sailing_dispatched_wrong_poll_tick_value_or_clock:${JSON.stringify(sailingPollTicks)}!=${params.expectedDelta}@>=${params.minActionNow}`,
      };
    }
    if (
      !sailingPollTicks.every(
        (d) => d.reducerVerified === true && Object.is(d.reducerActionValue, params.expectedDelta),
      )
    ) {
      return {
        valid: false,
        reason: `target_sailing_reducer_received_wrong_poll_tick_value:${JSON.stringify(sailingPollTicks)}!=${params.expectedDelta}`,
      };
    }
    if (!sailingPollTicks.every((d) => d.nextState?.phase === 'editing' && d.nextState?.shown === params.expectedDraft)) {
      return {
        valid: false,
        reason: `target_sailing_reducer_did_not_preserve_editing_draft:${JSON.stringify(sailingPollTicks)}`,
      };
    }
    return { valid: true, reason: 'ok' };
  };

  const verifySailingPollDelivered = (params: {
    callsBeforeLen: number;
    recordsBeforeLen: number;
    dispatchesBeforeLen: number;
    expectedDelta: number;
    elapsedMs: number;
  }) =>
    evaluateSailingPollDelivery({
      newCalls: host().calls.slice(params.callsBeforeLen),
      newRecords: host().callRecords.slice(params.recordsBeforeLen),
      newDispatches: host().editHoldDispatches.slice(params.dispatchesBeforeLen),
      liveDelta: ptTest().getSailingSnapshot()?.status?.delta_percent,
      expectedDelta: params.expectedDelta,
      expectedDraft: 13,
      minActionNow: sailClockAfter,
      elapsedMs: params.elapsedMs,
    });

  // R5 P0-4 explicit counterexamples:
  // 1) RPC returns 9/8 and sailingViewRef updates to 9/8, while only QamChargeLimit dispatches poll_tick(80) and SailingControl dispatches 0 poll_ticks -> MUST fail
  // 2) SailingControl dispatches 9/8, but actual reducer input was replaced with baseline 10 -> MUST fail
  for (const ceDelta of [9, 8]) {
    const missingControlPollTick = evaluateSailingPollDelivery({
      newCalls: [{ method: 'update_native_charge_settings', args: [true, 80] }],
      newRecords: [{ method: 'update_native_charge_settings', ok: true, result: { delta_percent: ceDelta } }],
      newDispatches: [
        {
          owner: 'QamChargeLimit',
          callerInSailing: false,
          action: { type: 'poll_tick', value: 80, now: sailClockAfter, externalEnabled: true },
          reducerVerified: true,
          reducerActionValue: 80,
          nextState: { phase: 'idle', shown: 80 },
        },
      ],
      liveDelta: ceDelta,
      expectedDelta: ceDelta,
      expectedDraft: 13,
      minActionNow: sailClockAfter,
      elapsedMs: 4.5,
    });
    assert(
      missingControlPollTick.valid === false &&
        missingControlPollTick.reason === 'target_sailing_control_did_not_dispatch_poll_tick_into_edit_hold_reducer',
      `R5 P0-4 counterexample (sailingViewRef updated to ${ceDelta}%, but SailingControl dispatched 0 poll_ticks) must be rejected`,
    );
    const tamperedSailingReducer = evaluateSailingPollDelivery({
      newCalls: [{ method: 'update_native_charge_settings', args: [true, 80] }],
      newRecords: [{ method: 'update_native_charge_settings', ok: true, result: { delta_percent: ceDelta } }],
      newDispatches: [
        {
          owner: 'SailingControl',
          callerInSailing: true,
          action: { type: 'poll_tick', value: ceDelta, now: sailClockAfter, externalEnabled: true },
          reducerVerified: true,
          reducerActionValue: 10,
          nextState: { phase: 'editing', shown: 13 },
        },
      ],
      liveDelta: ceDelta,
      expectedDelta: ceDelta,
      expectedDraft: 13,
      minActionNow: sailClockAfter,
      elapsedMs: 4.5,
    });
    assert(
      tamperedSailingReducer.valid === false &&
        tamperedSailingReducer.reason.startsWith('target_sailing_reducer_received_wrong_poll_tick_value:'),
      `R5 P0-4 counterexample (SailingControl dispatched ${ceDelta}%, but reducer received cached 10%) must be rejected`,
    );
  }

  let injectedDelta = 9;
  let forceExternalSailingOn = false;
  let holdNativeRpcGate: Promise<void> | null = null;

  const buildStaleSailingSnapshot = () => ({
    ...latestSailing,
    enabled: forceExternalSailingOn,
    delta_percent: injectedDelta,
    updated_at: ptTest().getSailingSnapshot()?.status?.updated_at ?? latestSailing.updated_at,
  });

  host().rpcOverrides = {
    get_sailing_status: async () => {
      if (holdNativeRpcGate) await holdNativeRpcGate;
      return buildStaleSailingSnapshot();
    },
    update_native_charge_settings: async () => {
      if (holdNativeRpcGate) await holdNativeRpcGate;
      return buildStaleSailingSnapshot();
    },
  };
  try {
    // Negative counterexample + matched positive control (R4 P1-3 & R5 P0-4):
    // When nativeRequest is occupied in-flight with injectedDelta=7, flushBackendPoll() must issue 0 new target RPC calls
    // and receive 0 responses, and verifySailingPollDelivered(..., expectedDelta: 7) MUST return valid=false;
    // once unblocked and reset to baseline 10, a <500ms flush with the exact same injectedDelta=7 MUST deliver poll_tick(7) into SailingControl!
    let releaseGate!: () => void;
    holdNativeRpcGate = new Promise<void>((resolve) => { releaseGate = resolve; });
    injectedDelta = 7;
    const inflightPromise = ptTest().flushBackendPoll();
    await until(() => (host().inFlightRpcs ?? 0) >= 1, 'occupied nativeRequest in-flight');
    const noopCallsBefore = host().calls.length;
    const noopRecsBefore = host().callRecords.length;
    const noopDispatchesBefore = host().editHoldDispatches.length;
    const noopStart = performance.now();
    await ptTest().flushBackendPoll();
    const noopElapsed = performance.now() - noopStart;
    await waitNextFrame();
    const noopTargetCalls = host().calls
      .slice(noopCallsBefore)
      .filter((c: any) => c.method === 'update_native_charge_settings' || c.method === 'get_sailing_status');
    const noopTargetRecords = host().callRecords
      .slice(noopRecsBefore)
      .filter(
        (r: any) =>
          (r.method === 'update_native_charge_settings' || r.method === 'get_sailing_status') &&
          r.ok === true,
      );
    assert(
      noopTargetCalls.length === 0 && noopTargetRecords.length === 0,
      `occupied nativeRequest flush must issue 0 new target RPC calls and receive 0 responses (calls=${noopTargetCalls.length}, records=${noopTargetRecords.length})`,
    );
    assert(
      verifySailingPollDelivered({
        callsBeforeLen: noopCallsBefore,
        recordsBeforeLen: noopRecsBefore,
        dispatchesBeforeLen: noopDispatchesBefore,
        expectedDelta: injectedDelta,
        elapsedMs: noopElapsed,
      }).valid === false,
      `occupied nativeRequest no-op flush (0 RPCs delivered for injectedDelta=${injectedDelta}%) must be rejected by Sailing poll-delivery verifier`,
    );
    holdNativeRpcGate = null;
    releaseGate();
    await inflightPromise;
    await until(
      () => (host().inFlightRpcs ?? 0) === 0 && ptTest().getSailingSnapshot()?.status?.delta_percent === 7,
      'released occupied nativeRequest and settled delta_percent=7',
    );
    await waitNextFrame();
    // Reset serverDelta back to baseline 10 so the unblocked positive control genuinely transitions serverDelta -> 7 inside SailingControl
    injectedDelta = latestSailing.delta_percent;
    await ptTest().flushBackendPoll();
    await waitNextFrame();
    assert(
      ptTest().getSailingSnapshot()?.status?.delta_percent === latestSailing.delta_percent,
      'reset sailingViewRef to baseline delta before matched positive control for injectedDelta=7',
    );
    injectedDelta = 7;
    const posCallsBefore = host().calls.length;
    const posRecsBefore = host().callRecords.length;
    const posDispatchesBefore = host().editHoldDispatches.length;
    const posStart = performance.now();
    await ptTest().flushBackendPoll();
    const posElapsed = performance.now() - posStart;
    await waitNextFrame();
    const posVerdict = verifySailingPollDelivered({
      callsBeforeLen: posCallsBefore,
      recordsBeforeLen: posRecsBefore,
      dispatchesBeforeLen: posDispatchesBefore,
      expectedDelta: injectedDelta,
      elapsedMs: posElapsed,
    });
    assert(
      posVerdict.valid === true,
      `unblocked positive control flush for same injectedDelta=${injectedDelta}% (${posElapsed.toFixed(2)}ms) must pass verifySailingPollDelivered: ${posVerdict.reason}`,
    );
    assert(sailItem.classList.contains('is-editing') && sailItem.textContent?.includes('Δ13%'), 'SailingControl Δ13% intact before 2-pass <500ms proof');

    // Real 2 consecutive <500ms stale poll flushes delivering distinct values 9% then 8% into sailingViewRef AND SailingControl edit-hold reducer
    const staleDeltas = [9, 8];
    for (let idx = 0; idx < staleDeltas.length; idx++) {
      const pass = idx + 1;
      injectedDelta = staleDeltas[idx];
      const callsBeforeLen = host().calls.length;
      const recordsBeforeLen = host().callRecords.length;
      const dispatchesBeforeLen = host().editHoldDispatches.length;
      const flushStart = performance.now();
      const flushedCount = await ptTest().flushBackendPoll();
      const flushElapsed = performance.now() - flushStart;
      assert(flushedCount >= 1, `SailingControl poll flush #${pass} invoked callbacks (${flushedCount})`);
      await waitNextFrame();
      const sailVerdict = verifySailingPollDelivered({
        callsBeforeLen,
        recordsBeforeLen,
        dispatchesBeforeLen,
        expectedDelta: injectedDelta,
        elapsedMs: flushElapsed,
      });
      assert(
        sailVerdict.valid === true,
        `SailingControl poll flush #${pass} (${flushElapsed.toFixed(2)}ms) failed reducer-bound delivery proof for Δ${injectedDelta}%: ${sailVerdict.reason}`,
      );
      assert(
        sailItem.classList.contains('is-editing') &&
          sailItem.textContent?.includes('Δ13%') &&
          !sailItem.textContent?.includes(`Δ${injectedDelta}%`),
        `SailingControl Δ13% draft survived 4000ms advance + reducer-delivered stale Δ${injectedDelta}% poll #${pass} after React commit`,
      );
    }

    // External sailing activation (externalEnabled -> false for delta editor) cleanly exits editing
    forceExternalSailingOn = true;
    injectedDelta = 6;
    await ptTest().flushBackendPoll();
    await until(() => !sailItem.classList.contains('is-editing'), 'external sailing enable cleanly exits SailingControl delta editing');
  } finally {
    holdNativeRpcGate = null;
    host().rpcOverrides = null;
    ptTest().resetClockOffset();
  }
  await until(() => (host().inFlightRpcs ?? 0) === 0, 'Sailing bridge idle before restoring real backend status');
  await ptTest().flushBackendPoll();
  await until(() => doc().querySelector('.pt-sailing-v3 .pt-d-focus-item')?.classList.contains('pt-qam-charge-bar-off') === true, 'real sailing status restored');

  // 2) Full dynamic replayed-device matrix across ALL /fixture/replayed-devices bundles (zero hardcoded subset)
  const replayed = await api('/fixture/replayed-devices');
  const allSlugs = Object.keys(replayed).sort();
  assert(allSlugs.length > 0, 'bound /fixture/replayed-devices returned zero device bundles');
  for (const slug of allSlugs) {
    const b = replayed[slug];
    assert(b?.snapshot && b?.power_info && b?.topology && b?.platform && Array.isArray(b?.gamepads), `incomplete replayed bundle for ${slug}`);
  }

  // Self-verifying DOM contract helpers with explicit negative counterexample proofs (P1-1)
  const auditQamStageDom = (params: {
    root: ParentNode;
    expectedVariant: string;
    expectedKind: string;
    expectedFans: number;
    expectTf: boolean;
    expectedSupply: string;
    expectChargerNode: boolean;
  }): { valid: boolean; reason: string } => {
    const deckBox = params.root.querySelector('.pt-deck-box');
    if (!deckBox) return { valid: false, reason: 'missing_deck_box' };
    if (deckBox.getAttribute('data-device-variant') !== params.expectedVariant) {
      return { valid: false, reason: `variant_mismatch:${deckBox.getAttribute('data-device-variant')}!=${params.expectedVariant}` };
    }
    if (deckBox.getAttribute('data-device-kind') !== params.expectedKind) {
      return { valid: false, reason: `kind_mismatch:${deckBox.getAttribute('data-device-kind')}!=${params.expectedKind}` };
    }
    for (const reqPart of ['battery', 'fan', 'apu', 'ram', 'wifi', 'nvme']) {
      if (!params.root.querySelector(`[data-part="${reqPart}"]`)) {
        return { valid: false, reason: `missing_part:${reqPart}` };
      }
    }
    const hasFan2 = Boolean(params.root.querySelector('[data-part="fan2"]'));
    if ((params.expectedFans > 1) !== hasFan2) {
      return { valid: false, reason: `fan2_mismatch:expected=${params.expectedFans > 1},actual=${hasFan2}` };
    }
    const hasTf = Boolean(params.root.querySelector('[data-part="tf"]'));
    if (params.expectTf !== hasTf) {
      return { valid: false, reason: `tf_mismatch:expected=${params.expectTf},actual=${hasTf}` };
    }
    if (params.expectedSupply === 'external') {
      if (!params.root.querySelector('[data-part="cable"]')) return { valid: false, reason: 'missing_cable_on_external' };
      if (params.expectChargerNode && !params.root.querySelector('[data-part="charger"]')) {
        return { valid: false, reason: 'missing_charger_on_single_charger' };
      }
      if ((params.root.textContent ?? '').includes(en['power.unplugged'])) {
        return { valid: false, reason: 'contradictory_unplugged_text' };
      }
    } else if (params.expectedSupply === 'battery') {
      if (params.root.querySelector('[data-part="cable"]') || params.root.querySelector('[data-part="charger"]')) {
        return { valid: false, reason: 'unexpected_cable_or_charger_on_battery' };
      }
    }
    return { valid: true, reason: 'ok' };
  };

  // Negative proof: wrong variant, missing fan/APU, cable-only ROG plugged DOM MUST fail auditQamStageDom
  {
    const fakeQam = doc().createElement('div');
    fakeQam.innerHTML = '<div class="pt-deck-box" data-device-variant="steam_deck" data-device-kind="steam_deck"></div><div data-part="cable"></div>';
    assert(
      auditQamStageDom({
        root: fakeQam,
        expectedVariant: 'rog_xbox_ally_x',
        expectedKind: 'generic_handheld',
        expectedFans: 2,
        expectTf: true,
        expectedSupply: 'external',
        expectChargerNode: true,
      }).valid === false,
      'negative QAM audit must reject wrong variant / no fan / no APU / cable-only plugged stage',
    );
  }

  const parseStrictFiniteSvgAttr = (el: Element, attr: string): number => {
    const raw = el.getAttribute(attr);
    if (raw === null || raw.trim() === '') return Number.NaN;
    return Number(raw);
  };

  let colorProbeCtx: CanvasRenderingContext2D | null = null;
  const parseAlphaToken = (raw: string): number => {
    const t = raw.trim();
    if (!t) return Number.NaN;
    if (t.endsWith('%')) return Number(t.slice(0, -1)) / 100;
    return Number(t);
  };
  const computeCssPaintEffectiveAlpha = (paint: string, ownerDoc: Document, viewWin: Window): number => {
    const raw = (paint ?? '').trim();
    const low = raw.toLowerCase();
    if (!low || low === 'none' || low === 'transparent') return 0;
    if (low.startsWith('url(')) {
      const idMatch = /#([^'")\s]+)/.exec(raw);
      if (!idMatch) return 0;
      const server = ownerDoc.getElementById(idMatch[1]);
      if (!server) return 0;
      const tag = server.tagName.toLowerCase();
      if (tag === 'lineargradient' || tag === 'radialgradient') {
        const stops = [...server.querySelectorAll('stop')];
        if (stops.length === 0) return 0;
        let maxAlpha = 0;
        for (const stop of stops) {
          const st = viewWin.getComputedStyle(stop);
          const stopOp = Number(st.getPropertyValue('stop-opacity') || stop.getAttribute('stop-opacity') || '1');
          const stopColor = st.getPropertyValue('stop-color') || stop.getAttribute('stop-color') || '#000';
          const a = (Number.isFinite(stopOp) ? Math.max(0, Math.min(1, stopOp)) : 0) * computeCssPaintEffectiveAlpha(stopColor, ownerDoc, viewWin);
          if (a > maxAlpha) maxAlpha = a;
        }
        return maxAlpha;
      }
      return 1;
    }
    const commaFunc = /^(?:rgba|hsla)\(([^)]+)\)$/i.exec(low);
    if (commaFunc && commaFunc[1].includes(',')) {
      const parts = commaFunc[1].split(',');
      if (parts.length >= 4) {
        const a = parseAlphaToken(parts[3]);
        if (!Number.isFinite(a) || a <= 0) return 0;
      }
    }
    const slashAlpha = /\/\s*(-?\d*\.?\d+%?)\s*\)$/.exec(low);
    if (slashAlpha) {
      const a = parseAlphaToken(slashAlpha[1]);
      if (!Number.isFinite(a) || a <= 0) return 0;
    }
    if (/^#[0-9a-f]{4}$/i.test(low)) {
      return Number.parseInt(low[4] + low[4], 16) / 255;
    }
    if (/^#[0-9a-f]{8}$/i.test(low)) {
      return Number.parseInt(low.slice(7, 9), 16) / 255;
    }
    if (!colorProbeCtx) {
      const canvas = ownerDoc.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      colorProbeCtx = canvas.getContext('2d', { willReadFrequently: true });
    }
    if (!colorProbeCtx) return 1;
    colorProbeCtx.clearRect(0, 0, 1, 1);
    colorProbeCtx.fillStyle = 'rgba(0, 0, 0, 0)';
    colorProbeCtx.fillStyle = raw;
    colorProbeCtx.fillRect(0, 0, 1, 1);
    return colorProbeCtx.getImageData(0, 0, 1, 1).data[3] / 255;
  };

  const auditMountedSvgElementVisible = (
    el: Element,
    viewWin: Window,
    requirePositiveHeight: boolean,
    checkSvgFill: boolean,
    containerSvg: Element | null = null,
  ): { ok: boolean; reason: string } => {
    let cur: Element | null = el;
    while (cur) {
      const cs = viewWin.getComputedStyle(cur);
      if (cs.display === 'none') return { ok: false, reason: 'computed_display_none' };
      if (cs.visibility === 'hidden' || cs.visibility === 'collapse') {
        return { ok: false, reason: `computed_visibility_${cs.visibility}` };
      }
      const op = Number(cs.opacity);
      if (!Number.isFinite(op) || op <= 0) {
        return { ok: false, reason: `computed_opacity_zero:${cs.opacity}` };
      }
      cur = cur.parentElement;
    }
    if (checkSvgFill) {
      const selfStyle = viewWin.getComputedStyle(el);
      const fillOp = Number(selfStyle.fillOpacity);
      if (!Number.isFinite(fillOp) || fillOp <= 0) {
        return { ok: false, reason: `computed_fill_opacity_zero:${selfStyle.fillOpacity}` };
      }
      const fillAlpha = computeCssPaintEffectiveAlpha(selfStyle.fill, el.ownerDocument, viewWin);
      if (!Number.isFinite(fillAlpha) || fillAlpha * fillOp <= 0) {
        return { ok: false, reason: `computed_fill_alpha_zero:${selfStyle.fill}` };
      }
    }
    const box = el.getBoundingClientRect();
    if (!Number.isFinite(box.width) || !Number.isFinite(box.height) || !(box.width > 0)) {
      return { ok: false, reason: `zero_or_invalid_bounding_width:${box.width}x${box.height}` };
    }
    if (requirePositiveHeight && !(box.height > 0)) {
      return { ok: false, reason: `zero_or_invalid_bounding_height:${box.width}x${box.height}` };
    }
    const vpW = viewWin.innerWidth;
    const vpH = viewWin.innerHeight;
    if (!(vpW > 0 && vpH > 0)) {
      return { ok: false, reason: `invalid_viewport_dimensions:${vpW}x${vpH}` };
    }
    if (containerSvg) {
      const svgBox = containerSvg.getBoundingClientRect();
      const svgInterW = Math.min(box.right, svgBox.right) - Math.max(box.left, svgBox.left);
      const svgInterH = Math.min(box.bottom, svgBox.bottom) - Math.max(box.top, svgBox.top);
      if (!(svgInterW >= box.width * 0.5 && svgInterH >= box.height * 0.5)) {
        return { ok: false, reason: `rect_outside_owning_svg:${box.left}..${box.right}_vs_${svgBox.left}..${svgBox.right}` };
      }
      const vpInterW = Math.min(box.right, svgBox.right, vpW) - Math.max(box.left, svgBox.left, 0);
      const vpInterH = Math.min(box.bottom, svgBox.bottom, vpH) - Math.max(box.top, svgBox.top, 0);
      if (!(vpInterW > 0 && vpInterH > 0)) {
        return { ok: false, reason: `rect_outside_viewport:${box.left},${box.top}` };
      }
    } else {
      const vpInterW = Math.min(box.right, vpW) - Math.max(box.left, 0);
      const vpInterH = Math.min(box.bottom, vpH) - Math.max(box.top, 0);
      if (!(vpInterW > 0 && vpInterH > 0)) {
        return { ok: false, reason: `svg_outside_viewport:${box.left},${box.top}` };
      }
    }
    return { ok: true, reason: 'ok' };
  };

  const auditApuCoreBarsSvg = (
    svgEl: Element | null,
    expectedCores: number,
    expectedLayout: ReadonlyArray<{ barX: number; barWidth: number; centerX: number }>,
    expectedCoresW: ReadonlyArray<number | null>,
    options?: { requireMountedLayout?: boolean },
  ): { valid: boolean; reason: string } => {
    if (!svgEl) return { valid: false, reason: 'missing_svg' };
    if (expectedCoresW.length !== expectedCores) {
      return { valid: false, reason: `expected_cores_len:${expectedCoresW.length}!=${expectedCores}` };
    }
    const requireMounted = options?.requireMountedLayout ?? svgEl.isConnected;
    const svgWin = svgEl.ownerDocument?.defaultView ?? win;
    if (requireMounted) {
      if (!svgEl.isConnected) {
        return { valid: false, reason: 'svg_not_connected_to_document' };
      }
      const svgVis = auditMountedSvgElementVisible(svgEl, svgWin, true, false);
      if (!svgVis.ok) {
        return { valid: false, reason: `svg_container_hidden:${svgVis.reason}` };
      }
    }
    const topGroups = [...svgEl.querySelectorAll(':scope > g')];
    if (topGroups.length !== 3 + expectedCores) {
      return { valid: false, reason: `group_count:${topGroups.length}!=${3 + expectedCores}` };
    }
    const finiteWatts = expectedCoresW.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const maxCore = Math.ceil(Math.max(1.0, ...finiteWatts) * 2) / 2;
    const coreGroups = topGroups.slice(3);
    let expectedRectTotal = 0;
    let actualRectTotal = 0;

    for (let idx = 0; idx < expectedCores; idx++) {
      const grp = coreGroups[idx];
      const slot = expectedLayout[idx];
      if (!slot) return { valid: false, reason: `missing_layout_slot:${idx}` };
      const labelTexts = [...grp.querySelectorAll('text')].filter((t) => t.getAttribute('y') === '90');
      if (labelTexts.length !== 1) return { valid: false, reason: `missing_y90_label_at_${idx}` };
      const lbl = labelTexts[0].textContent?.trim() ?? '';
      if (lbl !== `C${idx}`) {
        return { valid: false, reason: `label_sequence_mismatch_at_${idx}:got_${lbl}_expected_C${idx}` };
      }
      const lx = parseStrictFiniteSvgAttr(labelTexts[0], 'x');
      if (!Number.isFinite(lx) || Math.abs(lx - slot.centerX) > 0.35) {
        return { valid: false, reason: `label_x_mismatch_at_${idx}:${lx}!=${slot.centerX}` };
      }

      const rects = [...grp.querySelectorAll('rect')];
      actualRectTotal += rects.length;
      const coreVal = expectedCoresW[idx];
      if (coreVal == null) {
        if (rects.length !== 0) {
          return { valid: false, reason: `null_slot_${idx}_unexpected_rects:${rects.length}` };
        }
        continue;
      }
      if (typeof coreVal !== 'number' || !Number.isFinite(coreVal) || coreVal < 0) {
        return { valid: false, reason: `invalid_core_watt_at_${idx}:${coreVal}` };
      }
      expectedRectTotal += 2;
      if (rects.length !== 2) {
        return { valid: false, reason: `slot_${idx}_rect_count:${rects.length}!=2` };
      }

      for (const r of rects) {
        const rx = parseStrictFiniteSvgAttr(r, 'x');
        const ry = parseStrictFiniteSvgAttr(r, 'y');
        const rw = parseStrictFiniteSvgAttr(r, 'width');
        const rh = parseStrictFiniteSvgAttr(r, 'height');
        if (!Number.isFinite(rx) || !Number.isFinite(ry) || !Number.isFinite(rw) || !Number.isFinite(rh)) {
          return { valid: false, reason: `slot_${idx}_non_finite_rect_geom:${rx},${ry},${rw},${rh}` };
        }
        if (rw <= 0 || Math.abs(rx - slot.barX) > 0.35 || Math.abs(rw - slot.barWidth) > 0.35) {
          return { valid: false, reason: `slot_${idx}_rect_x_width:${rx}/${rw}!=${slot.barX}/${slot.barWidth}` };
        }
        if (ry < 15.5 || ry > 76.5 || rh < 0 || rh > 60.5) {
          return { valid: false, reason: `slot_${idx}_rect_y_height_bounds:${ry}/${rh}` };
        }
      }

      // Distinguish power body bar (fill-opacity="0.72") from top decorative cap rect (height="2.6", no fill-opacity)
      const bodyRect = rects.find((r) => r.getAttribute('fill-opacity') === '0.72');
      const capRect = rects.find((r) => r !== bodyRect && r.getAttribute('fill-opacity') === null);
      if (!bodyRect || !capRect) {
        return { valid: false, reason: `slot_${idx}_missing_distinct_body_and_cap_rects` };
      }
      const bodyY = parseStrictFiniteSvgAttr(bodyRect, 'y');
      const bodyH = parseStrictFiniteSvgAttr(bodyRect, 'height');
      const capY = parseStrictFiniteSvgAttr(capRect, 'y');
      const capH = parseStrictFiniteSvgAttr(capRect, 'height');

      const rawH = Math.min(60, (coreVal / maxCore) * 60);
      const expH = Number(rawH.toFixed(1));
      const expY = Number((76 - rawH).toFixed(1));

      if (coreVal > 0 && !(bodyH > 0)) {
        return { valid: false, reason: `slot_${idx}_positive_watt_${coreVal}_has_zero_body_height:${bodyH}` };
      }
      if (Math.abs(bodyH - expH) > 0.25 || Math.abs(bodyY - expY) > 0.25 || Math.abs(bodyY + bodyH - 76) > 0.35) {
        return { valid: false, reason: `slot_${idx}_body_geom:${bodyY}+${bodyH}_expected_${expY}+${expH}` };
      }
      if (Math.abs(capH - 2.6) > 0.15 || Math.abs(capY - expY) > 0.25) {
        return { valid: false, reason: `slot_${idx}_cap_geom:${capY}/${capH}_expected_${expY}/2.6` };
      }
      if (requireMounted && coreVal > 0) {
        const bodyVis = auditMountedSvgElementVisible(bodyRect, svgWin, true, true, svgEl);
        if (!bodyVis.ok) {
          return { valid: false, reason: `slot_${idx}_positive_body_rect_hidden:${bodyVis.reason}` };
        }
        const capVis = auditMountedSvgElementVisible(capRect, svgWin, true, true, svgEl);
        if (!capVis.ok) {
          return { valid: false, reason: `slot_${idx}_positive_cap_rect_hidden:${capVis.reason}` };
        }
      }
    }

    if (actualRectTotal !== expectedRectTotal) {
      return { valid: false, reason: `total_rects:${actualRectTotal}!=${expectedRectTotal}` };
    }
    return { valid: true, reason: 'ok' };
  };

  // Negative proofs for APU core SVG (P1-1):
  // (a) 8 labels + 0 rects, (b) duplicate C3 / missing C4, (c) all 16 rects height=0 (or zero-height body bar), (d) x=NaN, (e) partial-core slot mismatch
  {
    const layout8 = host().compat.qamHardwareState.deriveCoreBarsLayout(8);
    const sampleWatts8 = [0.79, 0.85, 0.91, 0.98, 1.02, 1.05, 1.08, 1.11];
    const maxCore8 = Math.ceil(Math.max(1.0, ...sampleWatts8) * 2) / 2;
    const buildSyntheticApuSvg = (opts: {
      labels: string[];
      watts: Array<number | null>;
      mode: 'valid' | 'no_rects' | 'all_zero_height' | 'body_zero_height' | 'nan_x';
    }) => {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = doc().createElementNS(ns, 'svg');
      for (let g = 0; g < 3; g++) svg.appendChild(doc().createElementNS(ns, 'g'));
      opts.labels.forEach((lbl, idx) => {
        const grp = doc().createElementNS(ns, 'g');
        const slot = layout8[idx];
        const wVal = opts.watts[idx];
        if (opts.mode !== 'no_rects' && wVal != null) {
          const h = Math.min(60, (wVal / maxCore8) * 60);
          const y = 76 - h;
          const body = doc().createElementNS(ns, 'rect');
          body.setAttribute('x', opts.mode === 'nan_x' ? 'NaN' : String(slot.barX));
          body.setAttribute('y', opts.mode === 'all_zero_height' || opts.mode === 'body_zero_height' ? '76.0' : y.toFixed(1));
          body.setAttribute('width', String(slot.barWidth));
          body.setAttribute('height', opts.mode === 'all_zero_height' || opts.mode === 'body_zero_height' ? '0' : h.toFixed(1));
          body.setAttribute('fill-opacity', '0.72');
          grp.appendChild(body);

          const cap = doc().createElementNS(ns, 'rect');
          cap.setAttribute('x', opts.mode === 'nan_x' ? 'NaN' : String(slot.barX));
          cap.setAttribute('y', opts.mode === 'all_zero_height' ? '76.0' : y.toFixed(1));
          cap.setAttribute('width', String(slot.barWidth));
          cap.setAttribute('height', opts.mode === 'all_zero_height' ? '0' : '2.6');
          grp.appendChild(cap);
        }
        const txt = doc().createElementNS(ns, 'text');
        txt.setAttribute('x', String(slot.centerX));
        txt.setAttribute('y', '90');
        txt.textContent = lbl;
        grp.appendChild(txt);
        svg.appendChild(grp);
      });
      return svg;
    };
    const orderedLabels = ['C0', 'C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7'];
    assert(
      auditApuCoreBarsSvg(buildSyntheticApuSvg({ labels: orderedLabels, watts: sampleWatts8, mode: 'valid' }), 8, layout8, sampleWatts8, { requireMountedLayout: false }).valid === true,
      'synthetic unmounted valid 8-core APU SVG must pass attribute geometry baseline check',
    );
    assert(
      auditApuCoreBarsSvg(buildSyntheticApuSvg({ labels: orderedLabels, watts: sampleWatts8, mode: 'no_rects' }), 8, layout8, sampleWatts8, { requireMountedLayout: false }).valid === false,
      'negative APU SVG audit must reject 8 labels with 0 rendered <rect> bars',
    );
    assert(
      auditApuCoreBarsSvg(
        buildSyntheticApuSvg({ labels: ['C0', 'C1', 'C2', 'C3', 'C3', 'C5', 'C6', 'C7'], watts: sampleWatts8, mode: 'valid' }),
        8,
        layout8,
        sampleWatts8,
        { requireMountedLayout: false },
      ).valid === false,
      'negative APU SVG audit must reject duplicate C3 / missing C4 core label sequence',
    );
    assert(
      auditApuCoreBarsSvg(buildSyntheticApuSvg({ labels: orderedLabels, watts: sampleWatts8, mode: 'all_zero_height' }), 8, layout8, sampleWatts8, { requireMountedLayout: false }).valid === false,
      'negative APU SVG audit must reject 16 <rect> bars with height=0 on positive-watt inputs',
    );
    assert(
      auditApuCoreBarsSvg(buildSyntheticApuSvg({ labels: orderedLabels, watts: sampleWatts8, mode: 'body_zero_height' }), 8, layout8, sampleWatts8, { requireMountedLayout: false }).valid === false,
      'negative APU SVG audit must reject zero-height body <rect> even when 2.6px cap <rect> exists',
    );
    assert(
      auditApuCoreBarsSvg(buildSyntheticApuSvg({ labels: orderedLabels, watts: sampleWatts8, mode: 'nan_x' }), 8, layout8, sampleWatts8, { requireMountedLayout: false }).valid === false,
      'negative APU SVG audit must reject <rect> bars with x=NaN coordinates',
    );
    assert(
      auditApuCoreBarsSvg(buildSyntheticApuSvg({ labels: orderedLabels, watts: sampleWatts8, mode: 'valid' }), 8, layout8, sampleWatts8, { requireMountedLayout: true }).valid === false,
      'requireMountedLayout:true must reject disconnected/unmounted APU SVG elements',
    );
    // Mounted live DOM visibility & layout counterexamples (R4 P1-1): display:none, visibility:hidden, opacity:0, fill-opacity:0
    const mountedProbeHost = doc().createElement('div');
    mountedProbeHost.style.cssText = 'position:fixed;left:0;top:0;width:320px;height:104px;pointer-events:none;z-index:-1;';
    const mountedSvg = buildSyntheticApuSvg({ labels: orderedLabels, watts: sampleWatts8, mode: 'valid' });
    mountedSvg.setAttribute('viewBox', '0 0 320 96');
    mountedSvg.style.cssText = 'width:320px;height:96px;display:block;';
    for (const r of mountedSvg.querySelectorAll('rect')) {
      r.setAttribute('fill', '#e6d58a');
    }
    mountedProbeHost.appendChild(mountedSvg);
    doc().body.appendChild(mountedProbeHost);
    try {
      assert(
        auditApuCoreBarsSvg(mountedSvg, 8, layout8, sampleWatts8, { requireMountedLayout: true }).valid === true,
        'mounted visible 8-core APU SVG with non-zero bounding boxes must pass requireMountedLayout:true baseline',
      );
      const injectCssRule = (cssText: string, label: string) => {
        const styleTag = doc().createElement('style');
        styleTag.textContent = cssText;
        mountedProbeHost.appendChild(styleTag);
        try {
          const res = auditApuCoreBarsSvg(mountedSvg, 8, layout8, sampleWatts8, { requireMountedLayout: true });
          assert(res.valid === false, `mounted APU SVG audit must reject CSS-hidden core bars (${label}), got valid:true`);
        } finally {
          styleTag.remove();
        }
      };
      mountedSvg.classList.add('pt-audit-hide-probe');
      injectCssRule('.pt-audit-hide-probe rect { display: none !important; }', 'rect display:none');
      injectCssRule('.pt-audit-hide-probe rect[fill-opacity="0.72"] { display: none !important; }', 'body rect display:none');
      injectCssRule('.pt-audit-hide-probe rect { visibility: hidden !important; }', 'rect visibility:hidden');
      injectCssRule('.pt-audit-hide-probe rect { opacity: 0 !important; }', 'rect opacity:0');
      injectCssRule('.pt-audit-hide-probe rect { fill-opacity: 0 !important; }', 'rect fill-opacity:0');
      injectCssRule('.pt-audit-hide-probe rect { transform: translateX(2000px) !important; }', 'rect translateX(2000px) offscreen');
      injectCssRule('.pt-audit-hide-probe rect { fill: rgba(255, 0, 0, 0) !important; stroke: none !important; }', 'rect rgba(255,0,0,0) transparent fill');
      injectCssRule('.pt-audit-hide-probe rect { fill: color(srgb 1 0 0 / 0) !important; stroke: none !important; }', 'rect color(srgb 1 0 0 / 0) transparent fill');
    } finally {
      mountedProbeHost.remove();
    }
  }

  let replayRev = 100;
  const buildDeviceRuntimeState = (slug: string, customCoresW?: Array<number | null>) => {
    const bundle = replayed[slug];
    const nowSec = host().now;
    const rev = ++replayRev;
    const baseSample = bundle.snapshot.sample ? { ...bundle.snapshot.sample, timestamp: nowSec } : null;
    const baseFlow = bundle.snapshot.power_flow ? { ...bundle.snapshot.power_flow, timestamp: nowSec } : null;
    if (customCoresW && baseSample) baseSample.cores_w = customCoresW;
    if (customCoresW && baseFlow) baseFlow.cores_w = customCoresW;
    const snap = {
      status: 'recording',
      interval: 1,
      storage_bytes: 1258291,
      storage_limit_bytes: 268435456,
      active_games: [],
      error: null,
      ...bundle.snapshot,
      epoch: `replay-${slug}-${rev}`,
      revision: rev,
      sample: baseSample,
      ...(baseFlow ? { power_flow: baseFlow } : {}),
    };
    const pinfo = { ...bundle.power_info, timestamp: nowSec };
    const rawFanRpm = bundle.snapshot?.sample?.fan_rpm ?? bundle.power_info?.thermals?.fan_rpm ?? null;
    const fanRpm = typeof rawFanRpm === 'number' && Number.isFinite(rawFanRpm) && rawFanRpm >= 0 ? rawFanRpm : null;
    const fanStatus = bundle.fan_status ?? (bundle.supports_deck_fan
      ? {
          available: true,
          mode: 'automatic',
          phase: 'automatic',
          target_rpm: 0,
          actual_rpm: fanRpm ?? 2600,
          fault: false,
          original_mode: null,
          reason: null,
          owner_hint: null,
          error: null,
          updated_at: nowSec,
        }
      : {
          available: false,
          mode: null,
          phase: 'unavailable',
          target_rpm: null,
          actual_rpm: fanRpm,
          fault: null,
          original_mode: null,
          reason: 'unsupported_hardware',
          owner_hint: null,
          error: null,
          updated_at: nowSec,
        });
    return { snap, pinfo, fanStatus };
  };

  const activateDeviceBundle = async (slug: string, customCoresW?: Array<number | null>) => {
    const bundle = replayed[slug];
    const { snap, pinfo, fanStatus } = buildDeviceRuntimeState(slug, customCoresW);
    host().rpcOverrides = {
      get_snapshot: async () => snap,
      get_power_info: async () => pinfo,
      get_hardware_topology: async () => bundle.topology,
      get_fan_status: async () => fanStatus,
      list_gamepads: async () => ({ devices: bundle.gamepads ?? [] }),
      set_gamepad_test: async (enabled: boolean, deviceId: string | null) => ({ active: Boolean(enabled), device_id: deviceId }),
    };
    win.__PT_TEST__.receiveSnapshot(snap);
    await win.__PT_TEST__.refreshTelemetry();
    win.__PT_TEST__.invalidateQueries();
    await sleep(35);
    return { snap, pinfo };
  };

  const ccContractFailures: string[] = [];
  try {
    // 2A) QAM surface across EVERY replayed device snapshot with full identity, fan topology, and APU board detail assertions
    host().path = 'qam';
    host().setQuickVisible(true);
    await until(() => !!doc().querySelector('.pt-qam'), 'returned to QAM');

    const dvp = host().compat.deviceVisualProfile;
    const qhs = host().compat.qamHardwareState;

    for (const slug of allSlugs) {
      const bundle = replayed[slug];
      const { snap, pinfo } = await activateDeviceBundle(slug);
      const expectedProfile = dvp.resolveDeviceVisualProfile(bundle.topology);
      const expectedStageModel = qhs.deriveStageModel(snap, pinfo, bundle.topology);
      const expectTf = !bundle.is_slotless && Boolean(bundle.topology?.internal?.tf_card) && Boolean(expectedProfile.supportsTfSlot);
      const expectChargerNode = expectedStageModel.layoutKind === 'single_charger';

      await until(
        () =>
          auditQamStageDom({
            root: doc(),
            expectedVariant: expectedProfile.variant,
            expectedKind: expectedProfile.kind,
            expectedFans: expectedProfile.fans.length,
            expectTf,
            expectedSupply: bundle.expected_supply,
            expectChargerNode,
          }).valid,
        `QAM stage identity (${expectedProfile.variant}), fan count (${expectedProfile.fans.length}), parts & supply settled for ${slug}`,
      );
      const qamRoot = element('.pt-qam');
      assert(qamRoot.scrollWidth <= qamRoot.clientWidth + 2, `QAM zero horizontal overflow for ${slug}`);

      // Verify dual-fan RPM rows in QAM fan detail sheet when device exposes 2 fans + dual fan_rpms
      const dualRpms = Array.isArray(bundle.power_info?.thermals?.fan_rpms) ? bundle.power_info.thermals.fan_rpms : [];
      if (expectedProfile.fans.length > 1 && dualRpms.length >= 2) {
        await click('[data-part="fan"]');
        await until(
          () =>
            doc().querySelector('.pt-sheet')?.getAttribute('data-sheet-part') === 'fan' &&
            doc().querySelector('.pt-sheet [data-dual-fan-rpm="1"]') !== null &&
            doc().querySelector('.pt-sheet [data-fan-rpm-row="fan"]') !== null &&
            doc().querySelector('.pt-sheet [data-fan-rpm-row="fan2"]') !== null,
          `${slug} QAM fan detail sheet renders dual-fan RPM telemetry`,
        );
      }

      // Verify APU hitbox opens [data-sheet-part="apu"] displaying exact board model on every device
      const expectedBoardModel = String(bundle.topology?.internal?.board?.model ?? '');
      assert(expectedBoardModel.length > 0, `${slug} topology missing board.model`);
      await click('[data-part="apu"]');
      await until(
        () =>
          doc().querySelector('.pt-sheet')?.getAttribute('data-sheet-part') === 'apu' &&
          (doc().querySelector('.pt-sheet[data-sheet-part="apu"]')?.textContent ?? '').includes(expectedBoardModel),
        `${slug} QAM APU detail sheet renders board model "${expectedBoardModel}"`,
      );
    }

    // 2B) FullPage Hardware X-Ray (all 4 probes + ordered C0..C{N-1} & N*2 <rect> bars), Power Info, & Gamepad Tester (actual CC bit 1<<28 audit)
    await full();
    const ps = host().compat.powerStatus;
    const gpt = host().compat.gamepadTester;
    const trEn = (k: string, params?: Record<string, unknown>) => {
      let out = (en as Record<string, string>)[k] ?? k;
      if (params) {
        for (const [pk, pv] of Object.entries(params)) out = out.replaceAll(`{${pk}}`, String(pv));
      }
      return out;
    };

    const auditCcBitDom = (requiresAuxCc: boolean, activatedLabels: string[]) =>
      requiresAuxCc
        ? { valid: activatedLabels.length === 1 && activatedLabels[0] === 'CC', unexpected: activatedLabels.filter((x) => x !== 'CC') }
        : { valid: activatedLabels.length === 0, unexpected: activatedLabels };

    // Synthetic negative proofs for CC bitmask DOM detector (kept independent from real-device assertions per P0-3)
    assert(
      auditCcBitDom(false, ['••']).valid === false && auditCcBitDom(false, ['••']).unexpected[0] === '••',
      'synthetic negative CC detector must flag non-CC auxiliary silkscreen •• bound to HID_BTN.CC',
    );
    assert(
      auditCcBitDom(true, []).valid === false && auditCcBitDom(true, ['CC', '••']).valid === false,
      'synthetic negative CC detector must reject missing or non-unique CC activation on requires_aux_cc handhelds',
    );
    assert(auditCcBitDom(true, ['CC']).valid === true && auditCcBitDom(false, []).valid === true, 'synthetic positive CC detector baseline');

    for (const slug of allSlugs) {
      const bundle = replayed[slug];
      await activateDeviceBundle(slug);
      const expectedProfile = dvp.resolveDeviceVisualProfile(bundle.topology);

      // Hardware X-Ray: cutaway variant + all 4 probes + strict C0..C{N-1} sequence, centerX, and N*2 <rect> bars
      await nav('temperature');
      await until(
        () =>
          doc().querySelector('.pt-temperature-page .pt-hw-twin')?.getAttribute('data-device-variant') === expectedProfile.variant &&
          doc().querySelector('.pt-temperature-page .pt-hw-twin')?.getAttribute('data-device-kind') === expectedProfile.kind,
        `Hardware X-Ray cutaway variant (${expectedProfile.variant}) rendered for ${slug}`,
      );
      const probeBtns = [...doc().querySelectorAll('.pt-hw-probes button[data-probe]')] as HTMLElement[];
      assert(probeBtns.length === 4, `expected 4 Hardware X-Ray probes on ${slug}, got ${probeBtns.length}`);
      const expectedCores = Number(bundle.platform?.physical_cores ?? 0);
      assert(expectedCores >= 4, `missing platform.physical_cores in ${slug}`);
      const expectedCoreLayout = qhs.deriveCoreBarsLayout(expectedCores);

      for (const probeBtn of probeBtns) {
        const probeId = probeBtn.getAttribute('data-probe')!;
        await click(`.pt-hw-probes button[data-probe="${probeId}"]`);
        await until(
          () => doc().querySelector(`.pt-hw-probes button[data-probe="${probeId}"]`)?.getAttribute('aria-pressed') === 'true',
          `${slug} activated Hardware X-Ray probe ${probeId}`,
        );
        if (probeId === 'overview') {
          assert(doc().querySelectorAll('.pt-hw-gauges [data-sensor]').length === 4, `${slug} overview renders 4 thermal gauges`);
        } else if (probeId === 'apu') {
          const rawFlowCores = bundle.snapshot?.power_flow?.cores_w;
          const expectedRawCores: Array<number | null> =
            Array.isArray(rawFlowCores) && rawFlowCores.length === expectedCores
              ? rawFlowCores
              : Array.from({ length: expectedCores }, () => null);
          const rawAllPositive = expectedRawCores.every((v) => typeof v === 'number' && Number.isFinite(v) && v > 0);
          await until(
            () => auditApuCoreBarsSvg(doc().querySelector('.pt-hw-mini-svg'), expectedCores, expectedCoreLayout, expectedRawCores, { requireMountedLayout: true }).valid,
            `${slug} APU probe renders exact per-slot C0..C${expectedCores - 1} visible mounted geometry on raw snapshot`,
          );
          if (!rawAllPositive) {
            // Verify partial valid core readings per slot (even slots positive watts, odd slots null)
            const partialCores = Array.from({ length: expectedCores }, (_, idx) =>
              idx % 2 === 0 ? +(0.65 + (idx % 3) * 0.25).toFixed(2) : null,
            );
            await activateDeviceBundle(slug, partialCores);
            await until(
              () => auditApuCoreBarsSvg(doc().querySelector('.pt-hw-mini-svg'), expectedCores, expectedCoreLayout, partialCores, { requireMountedLayout: true }).valid,
              `${slug} APU probe renders visible non-zero bounding-box body+cap bars exclusively on valid partial core slots`,
            );
            // Verify full N-core positive load renders all N*2 <rect> bars with visible non-zero bounding boxes
            const synthCores = Array.from({ length: expectedCores }, (_, idx) => +(0.55 + (idx % 4) * 0.2).toFixed(2));
            await activateDeviceBundle(slug, synthCores);
            await until(
              () => auditApuCoreBarsSvg(doc().querySelector('.pt-hw-mini-svg'), expectedCores, expectedCoreLayout, synthCores, { requireMountedLayout: true }).valid,
              `${slug} APU probe renders all ${expectedCores * 2} visible non-zero bounding-box <rect> bars matching deriveCoreBarsLayout(${expectedCores})`,
            );
            // Restore raw replayed bundle before subsequent probes/pages
            await activateDeviceBundle(slug);
          }
        } else if (probeId === 'usbc') {
          await until(() => !!doc().querySelector('.pt-hw-mini-svg'), `${slug} USB-C bus Sankey SVG rendered`);
          const busModeTag = doc().querySelector('.pt-hw-top > .pt-v3-card:nth-child(2) .pt-v3-head .pt-v3-tag')?.textContent?.trim() ?? '';
          if (bundle.expected_supply === 'battery') {
            assert(busModeTag === en['hardware.modeBattery'], `${slug} battery supply shows Battery bus mode, got "${busModeTag}"`);
          } else if (bundle.expected_supply === 'external') {
            assert(
              busModeTag === en['hardware.modeExternal'] || busModeTag === en['hardware.modeDeficit'],
              `${slug} external supply shows External/Supplement bus mode, got "${busModeTag}"`,
            );
          }
        } else if (probeId === 'fan') {
          await until(() => !!doc().querySelector('.pt-hw-fan-box'), `${slug} fan probe box rendered`);
          if (bundle.supports_deck_fan) {
            await until(() => !!doc().querySelector('.pt-hw-fan-box .pt-fan-control') && !doc().querySelector('.pt-hw-fan-box [data-fan-readonly="1"]'), `${slug} Deck fan control mounted`);
          } else {
            await until(
              () => !!doc().querySelector('.pt-hw-fan-box [data-fan-readonly="1"]') && !doc().querySelector('.pt-hw-fan-box .pt-fan-control'),
              `${slug} non-Deck fan probe renders read-only EC fan telemetry`,
            );
          }
        }
      }
      noOverflow();

      // Power Info: strict .pt-power-page exclusive sub-structure, cell blueprint & supply state assertions
      await nav('power');
      const packView = ps.deriveBatteryPackView(bundle.power_info.battery, trEn);
      const expectedCells = packView.isDeckLPack ? 2 : packView.cellBoxes.length;
      const expectedAdapter = ps.deriveAdapterDisplayText(bundle.snapshot.sample.supply, bundle.power_info.adapter, trEn);
      await until(
        () =>
          doc().querySelector('.pt-fullpage.pt-power-page .pt-power-info.pt-power-v3')?.getAttribute('data-pack-variant') === packView.variant &&
          doc().querySelectorAll('.pt-power-page .pt-dualcell-box svg [data-cell-box]').length === expectedCells &&
          !!doc().querySelector('.pt-power-page .pt-power-kpis'),
        `Power Info .pt-power-page battery blueprint settled for ${slug} (${packView.variant})`,
      );
      assert(
        doc().querySelectorAll('.pt-power-page .pt-dualcell-box svg [data-cell-fill]').length === expectedCells,
        `${slug} renders ${expectedCells} synchronous cell fill gauges in .pt-power-page`,
      );
      const kvGridText = element('.pt-power-page .pt-v3-kv-grid').textContent ?? '';
      assert(kvGridText.includes(expectedAdapter), `${slug} .pt-power-page displays expected adapter state "${expectedAdapter}"`);
      if (bundle.expected_supply === 'battery') {
        assert(expectedAdapter === en['power.unplugged'], `${slug} battery supply resolves to Unplugged`);
      } else if (bundle.expected_supply === 'external') {
        assert(expectedAdapter !== en['power.unplugged'], `${slug} external supply must not say Unplugged`);
      }
      if (bundle.supports_sailing) {
        assert(!!doc().querySelector('.pt-power-page .pt-sailing-v3'), `${slug} renders Sailing Mode control`);
      } else {
        assert(!doc().querySelector('.pt-power-page .pt-sailing-v3'), `${slug} hides Deck-only Sailing Mode`);
      }
      noOverflow();

      // Gamepad Tester: exclusive SVG stage + standard button bitmasks + isolated HID_BTN.CC (1<<28) bitmask DOM audit
      const internalPad = (bundle.gamepads ?? []).find((g: any) => g.transport === 'internal');
      assert(internalPad, `${slug} must expose 1 internal gamepad in replayed snapshot`);
      await nav('gamepad');
      const expectedStageSel =
        internalPad.kind === 'steam_deck'
          ? ':is(.pt-gp-page, .pt-gt-root) svg.pt-gt-cad-svg[data-stage-kind="steam_deck"]'
          : `:is(.pt-gp-page, .pt-gt-root) svg.pt-gt-cad-svg[data-stage-kind="handheld_pc"][data-handheld-model="${internalPad.handheld_model}"]`;
      await until(
        () =>
          doc().querySelector(expectedStageSel) !== null &&
          doc().querySelector('[data-gamepad-loading="1"]') === null &&
          (doc().querySelector('.pt-gt-devices .pt-gt-pill.active')?.textContent ?? '').includes(internalPad.name),
        `Gamepad Tester exclusive SVG stage loaded for ${slug} (${internalPad.id})`,
      );
      await waitNextFrame();
      assert(
        doc().querySelectorAll(':is(.pt-gp-page, .pt-gt-root) svg.pt-gt-cad-svg .pt-v-btn.rear').length === internalPad.capabilities.rear_button_count,
        `${slug} SVG stage rear button count matches capabilities (${internalPad.capabilities.rear_button_count})`,
      );

      const emitPadFrame = (buttons: number) => {
        host().listeners.get('gamepad_state')?.forEach((cb: any) =>
          cb({
            device_id: internalPad.id,
            timestamp_ms: win.Date.now(),
            buttons,
            ls: { x: 0, y: 0, raw_x: 0, raw_y: 0 },
            rs: { x: 0, y: 0, raw_x: 0, raw_y: 0 },
            triggers: { l2: 0, r2: 0, l2_raw: 0, r2_raw: 0 },
            pads: {
              left: { touched: false, pressed: false, x: 0.5, y: 0.5, pressure: 0 },
              right: { touched: false, pressed: false, x: 0.5, y: 0.5, pressure: 0 },
            },
            imu: { available: Boolean(internalPad.capabilities.gyro), gyro: { x: 0, y: 0, z: 0 }, accel: { x: 0, y: 0, z: 1 } },
            polling: { hz: 250, interval_ms: 4, jitter_ms: 0.1, packets: 10 },
          }),
        );
      };

      const hasRear = internalPad.capabilities.rear_button_count > 0;
      const standardBits =
        qhs.HID_BTN.A |
        qhs.HID_BTN.B |
        qhs.HID_BTN.VIEW |
        qhs.HID_BTN.MENU |
        (hasRear ? qhs.HID_BTN.L4 : 0);

      emitPadFrame(standardBits);
      await until(
        () =>
          doc().querySelector(':is(.pt-gp-page, .pt-gt-root) svg.pt-gt-cad-svg [data-btn="A"]')?.classList.contains('active') === true &&
          doc().querySelector(':is(.pt-gp-page, .pt-gt-root) svg.pt-gt-cad-svg [data-btn="B"]')?.classList.contains('active') === true &&
          doc().querySelector(':is(.pt-gp-page, .pt-gt-root) svg.pt-gt-cad-svg [data-btn="VIEW"]')?.classList.contains('active') === true &&
          doc().querySelector(':is(.pt-gp-page, .pt-gt-root) svg.pt-gt-cad-svg [data-btn="MENU"]')?.classList.contains('active') === true &&
          (!hasRear || doc().querySelector(':is(.pt-gp-page, .pt-gt-root) svg.pt-gt-cad-svg [data-btn="L4"]')?.classList.contains('active') === true),
        `Gamepad Tester standard SVG button highlights activated for ${slug}`,
      );
      emitPadFrame(0);
      await until(
        () => doc().querySelectorAll(':is(.pt-gp-page, .pt-gt-root) svg.pt-gt-cad-svg .pt-v-btn.active').length === 0,
        `Gamepad Tester SVG button highlights cleared before CC bit probe for ${slug}`,
      );

      // Isolated HID_BTN.CC (1 << 28 = 268435456) probe: inspect actual .pt-v-btn.active DOM + blueprint (never infer from [data-btn="CC"] silkscreen!)
      const ccBit = qhs.HID_BTN.CC;
      assert(ccBit === 268435456, 'HID_BTN.CC must be 1 << 28');
      const bp = internalPad.kind === 'handheld_pc' ? gpt.resolveHandheldCadBlueprint(internalPad.handheld_model, internalPad.name) : null;
      const expectedBpCc = bp?.auxBtn && (bp.auxBtn.bit & ccBit) !== 0 ? [bp.auxBtn.label] : [];
      emitPadFrame(ccBit);
      await waitNextFrame();
      await sleep(25);
      const ccActiveDom = [...doc().querySelectorAll(':is(.pt-gp-page, .pt-gt-root) svg.pt-gt-cad-svg .pt-v-btn.active')].map(
        (el) => el.getAttribute('data-btn') ?? el.textContent?.trim() ?? '',
      );
      assert(
        doc().querySelectorAll(':is(.pt-gp-page, .pt-gt-root) svg.pt-gt-cad-svg [data-static-silkscreen].active').length === 0,
        `${slug} passive staticSilkscreens must never highlight on HID_BTN.CC`,
      );
      assert(
        JSON.stringify(ccActiveDom) === JSON.stringify(expectedBpCc),
        `${slug} DOM .pt-v-btn.active on HID_BTN.CC (${JSON.stringify(ccActiveDom)}) must match blueprint bitmask binding (${JSON.stringify(expectedBpCc)})`,
      );
      const requiresAuxCc = internalPad.handheld_model === 'rog_xbox_ally_x' || internalPad.handheld_model === 'rog_xbox_ally';
      const ccAudit = auditCcBitDom(requiresAuxCc, ccActiveDom);
      if (requiresAuxCc) {
        if (!ccAudit.valid) {
          ccContractFailures.push(`${slug} requires_aux_cc must uniquely highlight ["CC"] on HID_BTN.CC, got ${JSON.stringify(ccActiveDom)}`);
        }
      } else {
        if (!ccAudit.valid) {
          ccContractFailures.push(
            `${slug} non-CC handheld must have zero .pt-v-btn.active on HID_BTN.CC (auxiliary silkscreen must not activate), got ${JSON.stringify(ccActiveDom)}`,
          );
        }
      }

      emitPadFrame(0);
      await until(
        () => doc().querySelectorAll(':is(.pt-gp-page, .pt-gt-root) svg.pt-gt-cad-svg .pt-v-btn.active').length === 0,
        `Gamepad Tester CC bit highlights released for ${slug}`,
      );
      noOverflow();
    }
  } finally {
    host().rpcOverrides = null;
    await win.__PT_TEST__.refreshTelemetry();
    win.__PT_TEST__.invalidateQueries();
  }

  // 3) 32-Session real D-Pad ArrowRight continuous step navigation, exact per-index DOM-to-SQLite order proof & focus rect viewport geometry assertion
  await fresh('empty');
  const win32 = frame.contentWindow as any;
  // In native 1s-interval Rust recorder, each seed-many-sessions cycle produces 2 distinct sessions (16 * 2 = exact 32 sessions)
  await control('seed-many-sessions', { count: 16 });
  win32.__PT_TEST__.invalidateQueries();
  await full();
  await nav('games');
  await until(() => doc().querySelectorAll('.pt-history-row').length >= 1, 'game rows loaded');
  const orbitRow = [...doc().querySelectorAll('.pt-history-row')].find(r => r.textContent?.includes('Orbit')) as HTMLElement | undefined;
  if (orbitRow) { orbitRow.click(); await sleep(40); }
  await until(() => doc().querySelectorAll('.pt-sess-pill').length === 32, 'all 32 real Rust game sessions rendered without truncation');

  const gameHist = await api('/rpc', { method: 'get_game_history', args: ['10', null, null, 'system', 'recent', 0, 200] });
  assert(gameHist.sessions.length === 32, `expected 32 sessions in SQLite ledger, got ${gameHist.sessions.length}`);
  const sessionIds = gameHist.sessions.map((s: any) => s.session_id);
  const uniqueSessionIds = new Set(sessionIds);
  assert(
    sessionIds.every((id: unknown) => typeof id === 'string' && id.length > 0) && uniqueSessionIds.size === 32,
    `expected 32 unique non-empty session IDs without duplicates, got ${uniqueSessionIds.size}/${sessionIds.length}`,
  );
  for (let i = 1; i < gameHist.sessions.length; i++) {
    assert(
      gameHist.sessions[i - 1].started_at > gameHist.sessions[i].started_at,
      `sessions must be strictly ordered most-recent-first without duplicate timestamps at index ${i}`,
    );
  }

  const sessWrap = element('.pt-sess-tabs-wrap');
  const sessTabs = element('.pt-sess-tabs');
  await until(() => sessWrap.classList.contains('fade-right') && !!doc().querySelector('.pt-sess-fade.right'), 'right overflow fade active on 32-session strip');
  assert(sessTabs.scrollWidth > sessTabs.clientWidth + 40, '32-session strip overflows internally rather than stretching page');
  noOverflow();

  const pills = [...doc().querySelectorAll('.pt-sess-pill')] as HTMLElement[];
  assert(pills.length === 32 && pills.length === gameHist.sessions.length, `rendered .pt-sess-pill count (${pills.length}) matches 32 SQLite sessions`);
  assert(pills[0].classList.contains('active'), 'session pill #1 (most recent) must be active initially');

  const fmtComp = host().compat.components;
  const statusLabelFor = (st: string) =>
    st === 'active' ? en['session.active'] : st === 'ended' ? en['session.ended'] : en['session.interrupted'];

  const auditSessionPillsPerIndex = (
    rendered: Array<{ text: string; aria: string; status: string }>,
    sqliteSessions: Array<{ started_at: number; ended_at: number | null; last_seen: number; status: string }>,
  ): { valid: boolean; mismatchIndex: number; detail: string } => {
    if (rendered.length !== 32 || sqliteSessions.length !== 32) {
      return { valid: false, mismatchIndex: -1, detail: `count:${rendered.length}/${sqliteSessions.length}` };
    }
    for (let i = 0; i < sqliteSessions.length; i++) {
      const s = sqliteSessions[i];
      const dur = Math.max(0, (s.ended_at ?? s.last_seen) - s.started_at);
      const expectedText = `${fmtComp.timeText(s.started_at)} · ${fmtComp.durationText(dur)}`;
      const expectedAria = `${expectedText} · ${statusLabelFor(s.status)}`;
      const got = rendered[i];
      if (got.status !== s.status || got.text !== expectedText || got.aria !== expectedAria) {
        return {
          valid: false,
          mismatchIndex: i,
          detail: `idx=${i} got="${got.text}"/"${got.aria}"[${got.status}] expected="${expectedText}"/"${expectedAria}"[${s.status}]`,
        };
      }
    }
    return { valid: true, mismatchIndex: -1, detail: 'ok' };
  };

  const renderedPillSnapshots = pills.map((p) => ({
    text: (p.textContent ?? '').trim(),
    aria: p.getAttribute('aria-label') ?? '',
    status: p.getAttribute('data-status') ?? '',
  }));

  // Negative proof (P1-2): swapping two SAME-STATUS sessions (#6 at index 5 and #32 at index 31) MUST fail per-index audit!
  {
    const swapped = renderedPillSnapshots.map((x) => ({ ...x }));
    assert(swapped[5].status === swapped[31].status, `sessions #6 and #32 share same status (${swapped[5].status})`);
    const tmp = swapped[5];
    swapped[5] = swapped[31];
    swapped[31] = tmp;
    const swapVerdict = auditSessionPillsPerIndex(swapped, gameHist.sessions);
    assert(
      swapVerdict.valid === false && swapVerdict.mismatchIndex === 5,
      `negative 32-session audit must reject swapped same-status sessions #6 and #32 (${JSON.stringify(swapVerdict)})`,
    );
  }

  const liveOrderVerdict = auditSessionPillsPerIndex(renderedPillSnapshots, gameHist.sessions);
  assert(liveOrderVerdict.valid, `32-session DOM-to-SQLite per-index mismatch: ${liveOrderVerdict.detail}`);

  pills[0].focus({ preventScroll: true });
  assert(doc().activeElement === pills[0], 'focus anchored on session #1 before D-Pad ArrowRight walk');

  for (let step = 1; step < 32; step++) {
    (doc().activeElement as HTMLElement).dispatchEvent(
      new win32.KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true, cancelable: true }),
    );
    assert(doc().activeElement === pills[step], `D-Pad ArrowRight step #${step} focused session pill ${step + 1}/32`);
    await until(() => {
      const pr = (doc().activeElement as HTMLElement).getBoundingClientRect();
      const cr = sessTabs.getBoundingClientRect();
      return pr.width > 0 && pr.left >= cr.left && pr.right <= cr.right;
    }, `session pill ${step + 1}/32 scrolled strictly within .pt-sess-tabs viewport`, 2000);
    // Hard focus-rect viewport non-clipping assertion at every step from session #6 (step === 5) through session #32 (step === 31)
    if (step >= 5) {
      const pillRect = (doc().activeElement as HTMLElement).getBoundingClientRect();
      const containerRect = sessTabs.getBoundingClientRect();
      assert(
        pillRect.width > 0 &&
          pillRect.height > 0 &&
          pillRect.left >= containerRect.left &&
          pillRect.right <= containerRect.right &&
          pillRect.top >= containerRect.top &&
          pillRect.bottom <= containerRect.bottom,
        `session ${step + 1}/32 focus rect [${pillRect.left.toFixed(2)}, ${pillRect.right.toFixed(2)}]x[${pillRect.top.toFixed(2)}, ${pillRect.bottom.toFixed(2)}] clipped by scroll container [${containerRect.left.toFixed(2)}, ${containerRect.right.toFixed(2)}]x[${containerRect.top.toFixed(2)}, ${containerRect.bottom.toFixed(2)}]`,
      );
    }
  }
  await until(() => sessTabs.scrollLeft > 0 && sessWrap.classList.contains('fade-left') && !!doc().querySelector('.pt-sess-fade.left'), 'D-Pad walk to session #32+ scrolled strip and activated left fade');
  noOverflow();
  assert(
    ccContractFailures.length === 0,
    `Gamepad Tester HID_BTN.CC real-device contract failed: ${ccContractFailures.join(' | ')}`,
  );
});

try { if (host()?.ready) await host().saveCoverage(); } catch (error) { rows.push({ name: 'save browser coverage', passed: false, error: String(error), milliseconds: 0 }); }
const result = { passed: rows.every(row => row.passed), total: rows.length, failures: rows.filter(row => !row.passed).length, cases: rows, userAgent: navigator.userAgent };
await api('/fixture/result', result);
(globalThis as any).__PT_E2E_RESULT = result;
document.querySelector('#progress')!.textContent = `${result.total - result.failures}/${result.total} passed`;
