// The external launcher may detach this supervisor, never the backend it owns.
import { existsSync, readFileSync, realpathSync, writeFileSync, renameSync, unlinkSync, writeSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { launchFixture, stopOwnedFixture, waitForExit, fixtureMarker, fixtureMarkerContent } from './fixture-process.mjs';
import { loadRun } from './run-contract.mjs';
import { readOwnedJson, validateCleanup } from './fixture-exit.mjs';
function publishReceipt(artifacts, receipt) {
  const file = resolve(artifacts, 'fixture-exit.json');
  if (existsSync(file)) throw new Error('Fixture exit receipt already exists');
  const temporary = resolve(artifacts, '.fixture-exit-' + randomUUID() + '.tmp');
  try { writeFileSync(temporary, JSON.stringify(receipt, null, 2), { flag: 'wx' }); renameSync(temporary, file); }
  finally { if (existsSync(temporary)) unlinkSync(temporary); }
}
export async function superviseFixture(options) {
  const { record, metadata, artifacts, onReady, lifetimeMs = 615000, installSignals = false } = options;
  if (realpathSync(artifacts) !== artifacts || readFileSync(resolve(artifacts, fixtureMarker), 'utf8') !== fixtureMarkerContent
      || metadata.run_id !== record.run_id || metadata.owner !== record.owner || metadata.source_fingerprint !== record.source_fingerprint
      || !/^[a-f0-9]{32}$/.test(metadata.instance ?? '')) throw new Error('Invalid supervisor ownership');
  let child, ready, failure, forced = false, stopRequested = false, stopping;
  const requestStop = () => {
    stopRequested = true;
    if (child && !stopping) stopping = stopOwnedFixture(child, { url: ready?.url, ...options.cleanup }).catch(error => { failure ??= error; });
  };
  if (installSignals) { process.on('SIGTERM', requestStop); process.on('SIGINT', requestStop); }
  try {
    const fixture = await launchFixture({ ...options, onSpawn: value => { child = value; options.onSpawn?.(value); if (stopRequested) requestStop(); } });
    const raw = fixture.ready;
    const temp = realpathSync(tmpdir());
    if (raw.pid !== child.pid || raw.instance !== metadata.instance || !isAbsolute(raw.root ?? '')
        || raw.root === temp || !raw.root.startsWith(temp + '/') || realpathSync(raw.root) !== raw.root
        || readFileSync(resolve(raw.root, fixtureMarker), 'utf8') !== fixtureMarkerContent) throw new Error('Backend readiness identity mismatch');
    ready = { ...raw, supervisor_pid: process.pid };
    writeFileSync(resolve(artifacts, 'server.json'), JSON.stringify(ready, null, 2), { flag: 'wx' });
    await onReady?.(ready);
    try { await waitForExit(child, lifetimeMs); }
    catch {
      forced = true;
      const stopped = await stopOwnedFixture(child, { url: ready.url, ...options.cleanup });
      forced ||= stopped.forced;
    }
    if (stopping) await stopping;
    forced ||= stopRequested;
    if (child.exitCode !== 0 || child.signalCode !== null || forced) throw new Error('Backend exit was nonzero, signalled or forced');
    validateCleanup(record, metadata, ready, readOwnedJson(resolve(artifacts, 'server-cleanup.json')), existsSync(ready.root));
  } catch (error) {
    failure ??= error;
    if (child && child.exitCode === null && child.signalCode === null) {
      const stopped = await stopOwnedFixture(child, { url: ready?.url, ...options.cleanup }); forced ||= stopped.forced;
    }
    if (stopping) await stopping;
  } finally {
    if (installSignals) { process.removeListener('SIGTERM', requestStop); process.removeListener('SIGINT', requestStop); }
    child?.stdout?.destroy(); child?.stderr?.destroy();
  }
  const receipt = { version: 1, run_id: record.run_id, owner: record.owner, source_fingerprint: record.source_fingerprint,
    instance: metadata.instance, pid: child?.pid ?? null, supervisor_pid: process.pid, root: ready?.root ?? null,
    observed_exit: !!child && (child.exitCode !== null || child.signalCode !== null), exit_code: child?.exitCode ?? null,
    signal: child?.signalCode ?? null, forced: forced || stopRequested, cleanup_passed: !failure,
    passed: !failure, error: failure ? String(failure.stack ?? failure) : null };
  publishReceipt(artifacts, receipt);
  return receipt;
}
async function main() {
  const repo = realpathSync(resolve(import.meta.dirname, '..'));
  const artifacts = realpathSync(process.argv[2]);
  if (!artifacts.startsWith(resolve(repo, 'test-results') + '/')) throw new Error('Supervisor artifacts outside reports');
  const config = readOwnedJson(resolve(artifacts, 'supervisor-config.json'));
  const record = loadRun(repo, config.run_id);
  const metadata = readOwnedJson(resolve(artifacts, '.run.json'));
  if (config.owner !== record.owner || config.source_fingerprint !== record.source_fingerprint || config.instance !== metadata.instance || metadata.role !== 'browser') throw new Error('Supervisor configuration mismatch');
  const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: artifacts, LANG: 'C.UTF-8', TZ: 'UTC', PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1',
    COVERAGE_PROCESS_START: resolve(repo, '.coveragerc'), COVERAGE_FILE: resolve(artifacts, '.coverage.backend') };
  const receipt = await superviseFixture({ record, metadata, artifacts, cwd: repo, env, installSignals: true, cleanup: { shutdownMs: 15000, graceMs: 25000 },
    command: [config.python, '-B', 'tests/fixtures/server.py', '--artifacts', artifacts, '--instance', config.instance],
    onReady: ready => { writeSync(1, JSON.stringify(ready) + '\n'); closeSync(1); } });
  if (!receipt.passed) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.stack ?? error); process.exitCode = 1; });
}
