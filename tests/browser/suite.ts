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
async function click(selector, within = doc()) { const node = element(selector, within); assert(!(node as HTMLButtonElement).disabled, 'Disabled ' + selector); node.click(); await sleep(40); }
async function button(label, within = doc()) {
  const node = Array.from(within.querySelectorAll('button,[role="button"]')).find((node: Element) => node.textContent?.trim() === label || node.getAttribute('aria-label') === label) as HTMLElement;
  assert(node, 'Missing button: ' + label); assert(!(node as HTMLButtonElement).disabled, 'Disabled button: ' + label); node.click(); await sleep(40);
}
async function full() { await until(() => doc().querySelector('.pt-qam-chart:not(.pt-qam-flow)'), 'QAM chart'); await click('.pt-qam-chart:not(.pt-qam-flow)'); await until(() => doc().querySelector('.pt-page-nav'), 'full page'); }
async function nav(index) { const buttons = doc().querySelectorAll('.pt-page-nav button'); assert(buttons[index], 'navigation index'); (buttons[index] as HTMLElement).click(); await sleep(60); }
async function settings() { if (!doc().querySelector('.pt-page-nav')) await full(); await nav(4); await until(() => doc().querySelectorAll('.pt-storage-row').length === 5, 'storage inventory'); }
function select(selector, value) { const node = element(selector) as HTMLSelectElement; node.value = String(value); node.dispatchEvent(new frame.contentWindow!.Event('change', { bubbles: true })); }
function noOverflow() { const root = element('.pt-fullpage'); assert(root.scrollWidth <= root.clientWidth + 1, 'full-page horizontal overflow'); const content = element('.pt-page-content'); assert(content.scrollWidth <= content.clientWidth + 1, 'content horizontal overflow'); }
function geometry(selector) { return element(selector).getBoundingClientRect(); }
async function modal(category) { await button(en['storage.clearItem'].replace('{item}', en['storage.' + category])); await until(() => doc().querySelector('[role="dialog"]'), 'confirmation dialog'); }
async function test(name, run) {
  document.querySelector('#progress')!.textContent = name;
  const start = performance.now();
  try { await run(); assert(!host()?.errors.length, 'Uncaught browser error: ' + host()?.errors.join('\n')); rows.push({ name, passed: true, milliseconds: performance.now() - start }); }
  catch (error) { rows.push({ name, passed: false, error: String(error?.stack ?? error), milliseconds: performance.now() - start }); }
  document.querySelector('#results')!.textContent = rows.map(row => `${row.passed ? 'PASS' : 'FAIL'} ${row.name}${row.error ? '\n' + row.error : ''}`).join('\n');
}

await test('QAM live readings, cached icons and all artwork layers', async () => {
  await fresh();
  await until(() => doc().querySelector('.pt-qam-spec')?.textContent?.includes('102'), 'health ratio');
  await until(() => doc().querySelectorAll('.pt-qam-thermal-art img').length === 3 && [...doc().querySelectorAll('.pt-qam-thermal-art img')].every((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), 'runtime WebP layers');
  assert(doc().querySelector('.pt-qam-game-name')?.textContent === 'Fixture Orbit (Steam)', 'current Steam name preferred');
  await until(() => host().calls.some(call => call.method === 'remember_game_icon'), 'icon archive');
});
await test('Stable live power readings remain fresh after the display hold interval', async () => {
  await fresh();
  await until(() => doc().querySelector('.pt-flow-mini')?.textContent?.match(/\d+\.\d{2} W/), 'initial flow values');
  const before = await api('/rpc', { method: 'get_snapshot', args: [] });
  const advanced = await control('advance', { seconds: 20 });
  await until(() => host().now >= advanced.now, 'advanced live observation');
  await sleep(100);
  const after = await api('/rpc', { method: 'get_snapshot', args: [] });
  for (const field of ['mode', 'input_w', 'apu_w', 'peripheral_w', 'battery_net_w']) assert(before.power_flow[field] === after.power_flow[field], 'stable flow ' + field);
  assert(after.power_flow.timestamp > before.power_flow.timestamp, 'new observation timestamp');
  assert(!element('.pt-flow-mini').textContent?.includes(en['flow.captionStale']), 'fresh unchanged readings must not expire');
  assert(/\d+\.\d{2} W/.test(element('.pt-flow-mini').textContent ?? ''), 'observed values remain visible');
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
await test('Temperature history switches components and draws real gaps', async () => {
  await fresh(); frame.style.width = '660px';
  for (const millicelsius of [61_000, 62_000, null, 65_000, 66_000]) await control('temperature', { sensor: 'chip', millicelsius });
  await full();
  const reading = () => doc().querySelector('.pt-temperature-reading')?.textContent;
  const paths = () => [...doc().querySelectorAll('.pt-temperature-traces path')];
  await until(() => reading()?.includes('66.0 °C'), 'latest recorded chip temperature');
  assert(paths().length === 2, 'chip read failure splits the rendered line');
  assert(!!doc().querySelector('.pt-temperature-reading time[datetime]'), 'reading time is visible');
  element('.pt-temperature-plot').dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  await until(() => reading()?.includes('65.0 °C'), 'cursor moves to previous recorded temperature');
  noOverflow();
  select('.pt-temperature-history select', 1);
  await until(() => reading()?.includes('30.0 °C'), 'battery temperature');
  assert(paths().length === 1, 'chip drop does not break the battery line');
  select('.pt-temperature-history select', 2);
  await until(() => reading()?.includes('45.0 °C'), 'wireless temperature');
  select('.pt-temperature-history select', 3);
  await until(() => reading()?.includes('40.0 °C'), 'SSD temperature');
  await click('.pt-range-tabs > div:nth-child(3) button');
  await until(() => host().calls.some(call => call.method === 'get_timeline' && Math.round(call.args[1] - call.args[0]) === 604800 && call.args[4] === true), 'temperature query uses seven-day range');
  await host().saveCoverage(); host().stop(); frame.src = 'about:blank';
  await api('/fixture/restart', {}); await loadFor('standard'); await full();
  await until(() => reading()?.includes('66.0 °C') && paths().length === 2, 'same chip history after native restart');
});
await test('Game metrics and sorting use real backend queries', async () => {
  await fresh(); frame.style.width = '854px'; await full(); await nav(1);
  await until(() => doc().querySelectorAll('.pt-history-row').length === 2, 'game groups');
  for (let metric = 0; metric < 4; metric++) { select('.pt-history select', metric); await sleep(60); }
  select('.pt-history select:nth-of-type(1)', 1);
  const selects = doc().querySelectorAll('.pt-history select'); (selects[1] as HTMLSelectElement).value = '2'; selects[1].dispatchEvent(new frame.contentWindow!.Event('change', { bubbles: true }));
  await until(() => host().calls.some(call => call.method === 'get_game_history' && call.args[3] === 'process' && call.args[4] === 'power'), 'metric/sort RPC'); noOverflow();
});
await test('Game → sessions → detail → back preserves origin', async () => {
  await fresh(); await full(); await nav(1); await until(() => doc().querySelectorAll('.pt-history-row').length === 2, 'groups'); await click('.pt-history-row');
  await until(() => doc().querySelectorAll('.pt-history-session').length >= 2, 'sessions');
  const ended = [...doc().querySelectorAll('.pt-history-session')].find(row => row.textContent?.includes(en['session.ended'])) as HTMLElement; assert(ended, 'ended session'); ended.click();
  await until(() => host().calls.some(call => call.method === 'get_session_detail'), 'session detail RPC');
  await until(() => doc().querySelector('.pt-page-heading')?.textContent === en['page.detail'], 'detail heading');
  await click('.pt-header-actions button'); await until(() => !!doc().querySelector('.pt-history-session'), 'back to sessions');
});
await test('Timeline event opens actual session and returns to timeline', async () => {
  await fresh(); await full(); await until(() => doc().querySelector('.pt-timeline-events select'), 'events');
  const picker = element('.pt-timeline-events select') as HTMLSelectElement;
  const game = [...picker.options].find(option => option.textContent?.includes(' · ' + en['events.game'] + ' · '));
  assert(game, 'game event option'); select('.pt-timeline-events select', game.value);
  await until(() => doc().querySelector('.pt-timeline-event button'), 'event session action');
  await click('.pt-timeline-event button'); await until(() => doc().querySelector('.pt-page-heading')?.textContent === en['page.detail'], 'event detail');
  await click('.pt-header-actions button'); await until(() => !!doc().querySelector('.pt-timeline'), 'timeline return');
});
await test('Help and keyboard cancel retain the originating page', async () => {
  await fresh(); await full(); await nav(2); await button(en['common.helpLink']);
  await until(() => doc().querySelector('.pt-page-heading')?.textContent === en['page.help'], 'help page');
  element('.pt-page-frame').dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await until(() => doc().querySelector('.pt-page-heading')?.textContent === en['page.flow'], 'help origin');
});
await test('Power information and all battery-health ranges remain compact', async () => {
  await fresh(); await full(); await nav(3);
  await until(() => doc().querySelector('.pt-health-reading')?.textContent?.includes('102.0'), 'health above 100%');
  for (let index = 0; index < 4; index++) { const buttons = doc().querySelectorAll('.pt-health-ranges button'); (buttons[index] as HTMLElement).click(); await sleep(30); assert(buttons[index].getAttribute('aria-pressed') === 'true', 'selected health range'); }
  assert(Math.abs(geometry('.pt-health-chart svg').height - 132) < 1, 'health plot height'); noOverflow();
  const before = element('.pt-health-reading').textContent;
  element('.pt-health-chart').dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); await sleep(30);
  assert(element('.pt-health-reading').textContent !== before, 'health cursor moves');
});
await test('Sailing UI changes and restores only fixture hardware', async () => {
  await fresh(); await full(); await nav(3);
  await until(() => doc().querySelector('input[aria-label="Sailing Mode"]'), 'sailing control');
  await click('input[aria-label="Sailing Mode"]'); await until(() => (doc().querySelector('input[aria-label="Sailing Mode"]') as HTMLInputElement)?.checked, 'sailing enabled');
  assert((await state()).hardware_limit === 70, 'lower limit applied');
  await click('input[aria-label="Sailing Mode"]'); await sleep(550); assert((await state()).hardware_limit === 80, 'limit restored');
});
await test('Fan tabs require activation and restore automatic mode', async () => {
  await fresh(); await until(() => doc().querySelector('[role="tab"][aria-selected="true"]'), 'fan status');
  const tabs = doc().querySelectorAll('.pt-fan-mode-tabs [role="tab"]'); (tabs[1] as HTMLElement).focus(); assert((await state()).fan_target === 0, 'focus is not activation');
  (tabs[1] as HTMLElement).click(); await sleep(100); assert((await state()).fan_target === 7300, 'maximum applied');
  (tabs[0] as HTMLElement).click(); await sleep(100); assert((await state()).fan_target === 0, 'automatic restored');
});
await test('Settings-only storage card, five actions and separate licenses', async () => {
  await fresh(); await full(); assert(!doc().querySelector('.pt-storage'), 'storage absent from timeline'); await settings();
  assert(doc().querySelectorAll('.pt-storage-clear-item').length === 5, 'five category actions');
  const card = geometry('.pt-storage-card'), about = geometry('.pt-settings-about');
  assert(Math.abs(about.top - card.bottom - 24) < 1, 'separate settings groups');
  assert(getComputedStyle(element('.pt-settings-about')).paddingTop === '20px', 'license padding'); noOverflow();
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
  await button(en['storage.clearAll']); await button(en['storage.clear'], element('[role="dialog"]'));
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
  await fresh(); await full(); await control('fault', { method: 'get_power_info', kind: 'throw' }); await nav(3);
  await until(() => [...doc().querySelectorAll('[role="alert"]')].some(node => node.textContent?.includes('fixture RPC failure')), 'query error');
  await button(en['common.retry']); await until(() => !!doc().querySelector('.pt-health-reading'), 'retry data');
});
await test('Six locales persist across a real frontend reload', async () => {
  await fresh(); await full(); await nav(4);
  for (const [index, locale] of ['zh-cn', 'en', 'pt', 'es', 'ja', 'ko'].entries()) {
    await click('.pt-locale-flags > div:nth-child(' + (index + 1) + ')'); assert(localStorage.getItem('power-timeline.locale') === locale, 'locale persisted: ' + locale);
  }
  await host().saveCoverage(); await loadFor('standard'); await full(); await nav(4);
  assert(localStorage.getItem('power-timeline.locale') === 'ko', 'locale retained across reload');
  assert(element('.pt-page-heading').textContent !== en['page.settings'], 'translated settings');
});
await test('Empty history and unavailable fan render without fabricated values', async () => {
  await fresh('empty'); await full(); await nav(1); await until(() => doc().querySelector('.pt-history')?.textContent?.includes(en['history.empty']), 'empty history'); noOverflow();
  await fresh('fan-unavailable'); await until(() => doc().querySelector('.pt-fan-control [aria-disabled="true"]'), 'unavailable fan');
  assert(!doc().querySelector('.pt-fan-mode-tabs [aria-selected="true"]'), 'no false automatic selection');
});
await test('Unsupported database error recovers through settings history clear', async () => {
  await fresh('unsupported-history'); await full(); await until(() => !!doc().querySelector('[role="alert"]'), 'startup error'); await settings();
  await modal('history'); await button(en['storage.clear'], element('[role="dialog"]')); await until(() => doc().querySelector('.pt-storage-message')?.textContent === en['storage.cleared'], 'recovery');
  await nav(0); await until(() => !doc().querySelector('.pt-page-content > [role="alert"]'), 'recording recovered');
  assert((await api('/rpc', { method: 'get_snapshot', args: [] })).status === 'recording', 'real recorder recovered');
});
await test('Charge-limit preview commits only through the native settings boundary', async () => {
  await fresh(); await until(() => !!doc().querySelector('.pt-qam-charge-bar'), 'charge slider');
  const bar = element('.pt-qam-charge-bar');
  for (const key of ['Enter', 'ArrowRight']) { bar.dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key, bubbles: true })); await sleep(30); }
  assert(element('[role="slider"]').getAttribute('aria-valuenow') === '81', 'limit preview');
  assert(host().settingWrites.length === 0, 'preview is not a write');
  bar.dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await sleep(30);
  assert(host().settingWrites.some(write => write.key === 'steamos_charge_limit' && write.value === 81), 'confirmed setting write');
  await click('.pt-qam-limit input'); assert(host().settingWrites.at(-1).value === false, 'native limit disabled');
  await click('.pt-qam-limit input'); assert(host().settingWrites.at(-1).value === true, 'native limit reenabled');
});
await test('QAM editor commits reordered blocks across reload', async () => {
  await fresh(); await button(en['qam.orderTitle']);
  await until(() => !!doc().querySelector('.pt-qam-sorting'), 'QAM editor');
  const before = [...doc().querySelectorAll('[data-qam-block]')].map(node => node.getAttribute('data-qam-block'));
  const row = element('[data-qam-block="battery"]');
  for (const key of ['Enter', 'ArrowDown', 'Enter']) { row.dispatchEvent(new frame.contentWindow!.KeyboardEvent('keydown', { key, bubbles: true })); await sleep(30); }
  await button(en['qam.orderSave']);
  const saved = JSON.parse(localStorage.getItem('power-timeline.qam-order')!);
  assert(saved[0] === before[1] && saved[1] === before[0], 'saved block order');
  await host().saveCoverage(); await loadFor('standard');
  assert(element('[data-qam-block]').getAttribute('data-qam-block') === before[1], 'reloaded block order');
});
await test('Hidden document stops query polling and resumes latest sample', async () => {
  await fresh(); await until(() => doc().querySelector('.pt-qam-spec')?.textContent?.includes('102'), 'live power information');
  host().visible = false; doc().dispatchEvent(new frame.contentWindow!.Event('visibilitychange')); await sleep(50);
  const queried = () => host().calls.filter(call => ['get_snapshot', 'get_timeline', 'get_power_info', 'get_fan_status'].includes(call.method)).length;
  const before = queried(); await control('advance'); await sleep(5200); assert(queried() === before, 'hidden queries stopped');
  host().visible = true; doc().dispatchEvent(new frame.contentWindow!.Event('visibilitychange'));
  await until(() => queried() > before, 'queries resumed');
});
await test('Archived game icon loads after original source disappears', async () => {
  await fresh();
  await untilAsync(async () => (await api('/rpc', { method: 'get_game_icon', args: ['10', '1', null, true] })).cached === true, 'icon persisted in real SQLite');
  await control('remove-icon'); await host().saveCoverage(); await loadFor('standard', true);
  await until(() => { const img = doc().querySelector('.pt-qam-game img') as HTMLImageElement; return img?.src.startsWith('data:image/png;base64,') && img.complete && img.naturalWidth > 0; }, 'archived icon displayed with changing metadata identity');
  await full();
  await until(() => !!doc().querySelector('.pt-timeline-events select'), 'game event picker');
  const picker = element('.pt-timeline-events select') as HTMLSelectElement;
  const game = [...picker.options].find(option => option.textContent?.includes(' · ' + en['events.game'] + ' · '));
  assert(game, 'game interval for SVG icon'); select('.pt-timeline-events select', game.value);
  await until(() => [...doc().querySelectorAll('image.pt-game-icon')].some((image: SVGImageElement) => image.href.baseVal.startsWith('data:image/png;base64,')), 'SVG archived icon displayed');
});
await test('Storage inventory errors expose retry without enabling unconfirmed deletion', async () => {
  await fresh(); await full(); await control('fault', { method: 'get_storage_usage' }); await nav(4);
  await until(() => doc().querySelector('.pt-storage [role="alert"]')?.textContent?.includes('fixture RPC failure'), 'storage query error');
  await button(en['common.retry'], element('.pt-storage'));
  await until(() => doc().querySelectorAll('.pt-storage-row').length === 5, 'storage retry'); assert((await state()).clear_submissions === 0, 'inventory retry is read only');
});
await test('Missing operation receipt blocks new clears and ending tracking is read only', async () => {
  await fresh(); await settings(); await control('events', { enabled: false }); await control('fault', { method: 'clear_storage', kind: 'lose' });
  await button(en['storage.clearAll']); await button(en['storage.clear'], element('[role="dialog"]'));
  await until(() => !!localStorage.getItem('power-timeline.storage-pending'), 'pending operation');
  await host().saveCoverage(); host().stop(); frame.src = 'about:blank'; await until(() => !host(), 'frontend stopped');
  await control('forget-receipts'); await api('/fixture/restart', {}); await loadFor('standard'); await settings();
  await until(() => doc().querySelector('.pt-storage-error')?.textContent === en['storage.reconcileUnknown'], 'unknown result');
  assert([...doc().querySelectorAll('.pt-storage-clear-item')].every((button: HTMLButtonElement) => button.disabled), 'new clears blocked');
  await button(en['storage.abandon']); await button(en['storage.abandon'], element('[role="dialog"]'));
  assert(!localStorage.getItem('power-timeline.storage-pending'), 'tracking ended');
  assert((await state()).clear_submissions === 0, 'ending tracking did not submit deletion');
});
try { if (host()?.ready) await host().saveCoverage(); } catch (error) { rows.push({ name: 'save browser coverage', passed: false, error: String(error), milliseconds: 0 }); }
const result = { passed: rows.every(row => row.passed), total: rows.length, failures: rows.filter(row => !row.passed).length, cases: rows, userAgent: navigator.userAgent };
await api('/fixture/result', result);
(globalThis as any).__PT_E2E_RESULT = result;
document.querySelector('#progress')!.textContent = `${result.total - result.failures}/${result.total} passed`;
