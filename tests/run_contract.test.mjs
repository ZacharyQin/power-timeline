import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { reserveRun, loadRun, sourceFingerprint, browserRun, registerArtifact, runArtifacts } from '../scripts/run-contract.mjs';
import { createOwnedArtifacts, reportDirectory } from '../scripts/fixture-process.mjs';
const project = resolve(import.meta.dirname, '..');
function setup(t) { const root = mkdtempSync(resolve(tmpdir(), 'power-run-contract-')); t.after(() => rmSync(root, { recursive: true, force: true })); writeFileSync(resolve(root, 'main.py'), 'VALUE = 1\n'); return root; }
test('run IDs are exclusive and existing metadata cannot be overwritten', t => {
  const root = setup(t); reserveRun(root, 'exclusive', 'unit'); const file = resolve(root, 'test-results/run-exclusive.json'); const before = readFileSync(file, 'utf8');
  assert.throws(() => reserveRun(root, 'exclusive', 'unit'), /already exists/); assert.equal(readFileSync(file, 'utf8'), before);
});
test('old token artifacts block a new invocation even without its manifest', t => {
  const root = setup(t); mkdirSync(resolve(reportDirectory(root), 'backend-orphan-old'));
  assert.throws(() => reserveRun(root, 'orphan', 'unit'), /already exists/);
});
test('only one browser phase may extend a completed unchanged unit run', t => {
  const root = setup(t), record = reserveRun(root, 'extend', 'unit');
  assert.throws(() => browserRun(root, 'extend'), /cannot start/);
  record.state = 'passed'; writeFileSync(resolve(root, 'test-results/run-extend.json'), JSON.stringify(record));
  assert.equal(browserRun(root, 'extend').owner, record.owner);
  assert.throws(() => browserRun(root, 'extend'), /EEXIST/);
});
test('source edits invalidate an existing run instead of borrowing its coverage', t => {
  const root = setup(t); reserveRun(root, 'changed', 'unit'); writeFileSync(resolve(root, 'main.py'), 'VALUE = 2\n');
  assert.throws(() => loadRun(root, 'changed'), /fingerprint mismatch/);
});
test('artifact proofs reject a different invocation with the same token', t => {
  const root = setup(t), record = reserveRun(root, 'proof', 'unit');
  const directory = createOwnedArtifacts(root, 'e2e-proof'); registerArtifact(root, record, directory, 'browser');
  assert.equal(runArtifacts(root, record).length, 1);
  const file = resolve(directory, '.run.json'), metadata = JSON.parse(readFileSync(file, 'utf8')); metadata.owner = 'a'.repeat(32); writeFileSync(file, JSON.stringify(metadata));
  assert.throws(() => runArtifacts(root, record), /different invocation/);
});
test('Python and Node agree on source identity without reading generated reports', t => {
  const root = setup(t); mkdirSync(resolve(root, 'src')); writeFileSync(resolve(root, 'src/example.ts'), 'export const value = 1;\n');
  const python = process.env.TEST_PYTHON ?? resolve(project, '.venv-test/bin/python');
  const result = spawnSync(python, ['-B', '-c', 'import sys;sys.path.insert(0,sys.argv[2]);from fixtures.run_contract import source_fingerprint;print(source_fingerprint(sys.argv[1]))', root, resolve(project, 'tests')], { cwd: project, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: root, PYTHONDONTWRITEBYTECODE: '1' } });
  assert.equal(result.status, 0, result.stderr); assert.equal(result.stdout.trim(), sourceFingerprint(root));
});
