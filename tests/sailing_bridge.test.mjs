import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { importSource } from './helpers/import_source.mjs';

const sailing = await importSource('sailing.ts');
const turn = () => new Promise(resolve => setImmediate(resolve));
function snapshot() {
  let current;
  function Probe() { current = sailing.useSailing(); return null; }
  renderToStaticMarkup(createElement(Probe));
  return current;
}

test('restarting the bridge retains mutation exclusion until completion, then releases busy', async (t) => {
  const previous = { window: globalThis.window, fetch: globalThis.fetch, settingsStore: globalThis.settingsStore };
  const timers = new Set(); const calls = [];
  let finish, status = { updated_at: 1, enabled: false };
  globalThis.window = { setInterval: callback => { timers.add(callback); return callback; }, clearInterval: callback => timers.delete(callback) };
  globalThis.settingsStore = { GetClientSetting: key => [key.endsWith('_enabled') ? true : 80] };
  const response = () => ({ ok: true, json: async () => status });
  globalThis.fetch = async (_path, options) => {
    const { method } = JSON.parse(options.body); calls.push(method);
    if (method === 'set_sailing_mode') return new Promise(resolve => { finish = () => { status = { updated_at: 2, enabled: true }; resolve(response()); }; });
    return response();
  };
  let stop = () => {};
  t.after(() => { stop(); Object.assign(globalThis, previous); });
  stop = sailing.startSailingBridge();
  await turn();
  const mutation = sailing.changeSailing(true, 10);
  await turn();
  assert.equal(snapshot().busy, true);
  assert.equal(calls.filter(method => method === 'set_sailing_mode').length, 1);
  stop();
  stop = sailing.startSailingBridge();
  assert.equal(snapshot().busy, true, 'Restart must not permit overlapping hardware mutations');
  await sailing.changeSailing(false, 10);
  assert.equal(calls.filter(method => method === 'set_sailing_mode').length, 1);
  finish();
  await mutation;
  assert.equal(snapshot().busy, false, 'The settled mutation must release its lock across bridge generations');
  assert.equal(snapshot().status.enabled, false, 'An old generation must not publish its response');
  for (const refresh of timers) await refresh();
  assert.equal(snapshot().status.enabled, true, 'The new bridge must be able to refresh after completion');
});
