// --external serves the identical suite for an external browser runner.
// The default is the unattended CI driver, with its version-pinned Playwright.
import { existsSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { browserRun, registerArtifact } from './run-contract.mjs';
import { validateBrowserResult } from './browser-result.mjs';
import { createOwnedArtifacts, withFixture } from './fixture-process.mjs';
const repo = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
if (args.includes('--check-results')) {
  const result = JSON.parse(readFileSync(args[args.indexOf('--check-results') + 1], 'utf8'));
  validateBrowserResult(result);
  console.log(`${result.total}/${result.total} browser scenarios passed`);
  process.exit(0);
}
const token = process.env.POWER_TEST_RUN_ID ?? randomUUID().replaceAll('-', '');
const record = browserRun(repo, token, process.env.POWER_TEST_RUN_OWNER);
const artifacts = createOwnedArtifacts(repo, 'e2e-' + token);
const python = process.env.TEST_PYTHON ?? (existsSync(resolve(repo, '.venv-test/bin/python')) ? resolve(repo, '.venv-test/bin/python') : 'python3');
const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: artifacts, LANG: 'C.UTF-8', TZ: 'UTC' };
const save = (name, data) => writeFileSync(resolve(artifacts, name), JSON.stringify(data, null, 2));
const instance = randomUUID().replaceAll('-', '');
registerArtifact(repo, record, artifacts, 'browser', { instance });
save('supervisor-config.json', { run_id: record.run_id, owner: record.owner, source_fingerprint: record.source_fingerprint, instance, python });
await withFixture({ command: [process.execPath, 'scripts/fixture-supervisor.mjs', artifacts], cwd: repo, env, artifacts,
  logName: 'supervisor.log', detached: args.includes('--external'), startupMs: 20000, cleanup: { shutdownMs: 15000, graceMs: 25000 },
  onLifecycle: result => save('driver-lifecycle.json', result) }, async fixture => {
  const { ready } = fixture;
  let browser, context, page, tracing = false;
  const errors = [];
  try {
    console.log(JSON.stringify(ready));
    if (args.includes('--external')) { save('driver-errors.json', errors); fixture.detach(); return; }
    const { chromium } = await import('playwright');
    browser = await chromium.launch({ headless: true });
    context = await browser.newContext({ viewport: { width: 1500, height: 1000 }, timezoneId: 'UTC' });
    await context.route('**/*', route => new URL(route.request().url()).origin === ready.url ? route.continue() : route.abort('blockedbyclient'));
    await context.tracing.start({ screenshots: true, snapshots: true, sources: false }); tracing = true;
    page = await context.newPage();
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto(ready.url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!globalThis.__PT_E2E_RESULT, undefined, { timeout: 300000 });
    const result = await page.evaluate(() => globalThis.__PT_E2E_RESULT);
    validateBrowserResult(result);
    if (errors.length) throw new Error(`${errors.length} uncaught browser errors; ${artifacts}`);
    await context.tracing.stop(); tracing = false;
    console.log(`${result.total}/${result.total} browser scenarios passed; artifacts: ${artifacts}`);
  } catch (error) {
    try { if (page && !page.isClosed()) await page.screenshot({ path: resolve(artifacts, 'failure.png'), fullPage: true }); } catch {}
    try { if (context && tracing) await context.tracing.stop({ path: resolve(artifacts, 'trace.zip') }); } catch {}
    save('driver-failure.json', { error: String(error.stack ?? error) });
    throw error;
  } finally {
    // withFixture owns the outermost finally, including when logging or this
    // browser cleanup throws. Neither can skip bounded child-process cleanup.
    if (!fixture.detached) {
      try { save('driver-errors.json', errors); }
      finally { if (browser) await browser.close(); }
    }
  }
});
