import { existsSync, lstatSync, readFileSync, watch } from 'node:fs';
import { resolve } from 'node:path';
function sameIdentity(value, record, metadata) {
  return value?.version === 1 && value.run_id === record.run_id && value.owner === record.owner
    && value.source_fingerprint === record.source_fingerprint && value.instance === metadata.instance;
}
export function validateCleanup(record, metadata, ready, cleanup, rootExists) {
  if (!/^[a-f0-9]{32}$/.test(metadata.instance ?? '') || !sameIdentity(cleanup, record, metadata)
      || cleanup.pid !== ready.pid || cleanup.root !== ready.root || cleanup.runtime_closed !== true
      || cleanup.coverage_saved !== true || cleanup.root_removed !== true || rootExists !== false) {
    throw new Error('Fixture cleanup is incomplete or belongs to another invocation');
  }
  return cleanup;
}
export function validateFixtureExit(record, metadata, ready, cleanup, receipt, rootExists) {
  validateCleanup(record, metadata, ready, cleanup, rootExists);
  if (!sameIdentity(receipt, record, metadata) || receipt.passed !== true || receipt.observed_exit !== true
      || receipt.exit_code !== 0 || receipt.signal !== null || receipt.forced !== false || receipt.cleanup_passed !== true
      || receipt.pid !== ready.pid || receipt.root !== ready.root || receipt.supervisor_pid !== ready.supervisor_pid
      || !Number.isInteger(ready.supervisor_pid) || ready.supervisor_pid <= 0 || !Number.isInteger(ready.pid) || ready.pid <= 0) {
    throw new Error('Fixture has no successful supervised process-exit receipt');
  }
  return receipt;
}
export function readOwnedJson(file) {
  const info = lstatSync(file);
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('Lifecycle evidence must be a regular file');
  return JSON.parse(readFileSync(file, 'utf8'));
}
async function waitForReceipt(directory, milliseconds) {
  const file = resolve(directory, 'fixture-exit.json');
  if (existsSync(file)) return readOwnedJson(file);
  return new Promise((accept, reject) => {
    let observer, timer;
    const finish = (error, value) => { clearTimeout(timer); observer?.close(); error ? reject(error) : accept(value); };
    const inspect = () => { try { if (existsSync(file)) finish(null, readOwnedJson(file)); } catch (error) { finish(error); } };
    observer = watch(directory, (_, name) => { if (name === 'fixture-exit.json') inspect(); });
    observer.once('error', error => finish(error));
    timer = setTimeout(() => finish(new Error('Timed out awaiting supervised fixture exit')), milliseconds);
    inspect(); // Close the race between the initial lookup and watcher creation.
  });
}
export async function requireFixtureExit(record, directory, waitMs = 10000) {
  const receipt = await waitForReceipt(directory, waitMs);
  const metadata = readOwnedJson(resolve(directory, '.run.json'));
  const ready = readOwnedJson(resolve(directory, 'server.json'));
  const cleanup = readOwnedJson(resolve(directory, 'server-cleanup.json'));
  return validateFixtureExit(record, metadata, ready, cleanup, receipt, existsSync(ready.root));
}
