import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, openSync, closeSync, writeFileSync, lstatSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

export const fixtureMarker = '.power-timeline-fixture';
export const fixtureMarkerContent = 'power-timeline-fixture-v1\n';
export function reportDirectory(repo) {
  const reports = resolve(realpathSync(repo), 'test-results');
  try {
    const info = lstatSync(reports);
    if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(reports) !== reports) throw new Error('Report root must not be a symlink');
  } catch (error) { if (error.code === 'ENOENT') mkdirSync(reports); else throw error; }
  return reports;
}
export function createOwnedArtifacts(repo, prefix) {
  if (!/^[A-Za-z0-9-]{1,100}$/.test(prefix)) throw new Error('Invalid artifact prefix');
  const reports = reportDirectory(repo);
  const artifacts = mkdtempSync(reports + '/' + prefix + '-');
  writeFileSync(resolve(artifacts, fixtureMarker), fixtureMarkerContent, { flag: 'wx' });
  return artifacts;
}
export function validFixtureUrl(value) {
  if (typeof value !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(value)) return false;
  try { const url = new URL(value); return Number(url.port) >= 1 && Number(url.port) <= 65535; } catch { return false; }
}
function exited(child) { return child.exitCode !== null || child.signalCode !== null; }
export function waitForExit(child, milliseconds) {
  if (exited(child)) return Promise.resolve();
  return new Promise((accept, reject) => {
    const finish = () => { clearTimeout(timeout); accept(); };
    const timeout = setTimeout(() => { child.removeListener('exit', finish); reject(new Error('Owned fixture did not exit')); }, milliseconds);
    child.once('exit', finish);
  });
}
export async function stopOwnedFixture(child, { url, shutdownMs = 5000, graceMs = 10000, termMs = 5000 } = {}) {
  let forced = false;
  try {
    if (child.pid && !exited(child)) {
      if (url && validFixtureUrl(url)) {
        try { await fetch(url + '/fixture/shutdown', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(shutdownMs) }); } catch {}
        try { await waitForExit(child, graceMs); } catch { forced = true; child.kill('SIGTERM'); }
      } else { forced = true; child.kill('SIGTERM'); }
      if (!exited(child)) {
        try { await waitForExit(child, termMs); }
        catch { forced = true; child.kill('SIGKILL'); await waitForExit(child, termMs); }
      }
    }
    return { exitCode: child.exitCode, signal: child.signalCode, forced };
  } finally { child.stdout?.destroy(); child.stderr?.destroy(); }
}
export async function launchFixture({ command, cwd, env, artifacts, startupMs = 15000, termMs = 5000, onSpawn, logName = 'server.log', detached = false }) {
  if (!/^[a-z-]+\.log$/.test(logName)) throw new Error('Invalid fixture log name');
  const log = openSync(resolve(artifacts, logName), 'wx');
  let child;
  try { child = spawn(command[0], command.slice(1), { cwd, env, detached, stdio: ['ignore', 'pipe', log] }); }
  finally { closeSync(log); }
  const lines = createInterface({ input: child.stdout });
  try {
    onSpawn?.(child);
    const ready = await new Promise((accept, reject) => {
      const finish = (error, value) => {
        clearTimeout(timeout); child.removeListener('error', failed); child.removeListener('exit', ended);
        error ? reject(error) : accept(value);
      };
      const failed = error => finish(error);
      const ended = code => finish(new Error('Fixture exited before ready: ' + code));
      const timeout = setTimeout(() => finish(new Error('Fixture startup timed out')), startupMs);
      child.once('error', failed); child.once('exit', ended);
      lines.once('line', line => { try { finish(null, JSON.parse(line)); } catch (error) { finish(error); } });
    });
    if (!validFixtureUrl(ready.url)) throw new Error('Fixture must use ephemeral loopback');
    return {
      child, ready, detached: false,
      detach() { lines.close(); child.stdout.destroy(); child.unref(); this.detached = true; },
    };
  } catch (error) {
    try { error.cleanup = await stopOwnedFixture(child, { termMs }); }
    catch (cleanup) { error.cleanupError = String(cleanup); }
    throw error;
  } finally { lines.close(); }
}
export async function withFixture(options, action) {
  const fixture = await launchFixture(options);
  try { return await action(fixture); }
  finally {
    if (!fixture.detached) {
      const outcome = await stopOwnedFixture(fixture.child, { url: fixture.ready.url, ...options.cleanup });
      options.onLifecycle?.(outcome);
      if (outcome.forced || outcome.exitCode !== 0) throw new Error('Fixture did not unload cleanly: ' + JSON.stringify(outcome));
    }
  }
}
