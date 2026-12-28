// Run IDs are single-use; a browser phase may extend one completed unit run.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync, lstatSync, realpathSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { reportDirectory, fixtureMarker, fixtureMarkerContent } from './fixture-process.mjs';
const inputs = [
  '.coveragerc', '.gitignore', '.packageignore', 'package.json', 'pnpm-lock.yaml', 'plugin.json',
  'tsconfig.json', 'rollup.config.js', 'requirements-test.txt', 'TESTING.md', 'README.md',
  'CHANGELOG.md', 'main.py', '.cargo/config.toml', 'backend-rs/Cargo.toml', 'backend-rs/Cargo.lock',
  'backend-rs/build.rs', 'requirements-build.txt', 'rust-toolchain.toml',
  'docs/verification/diag_disposition_ledger.json',
];
const trees = ['src', 'py_modules', 'scripts', 'tests', 'backend-rs/src', '.agents/skills'];
const extensions = new Set(['py', 'ts', 'tsx', 'js', 'mjs', 'json', 'html', 'txt', 'md', 'png', 'webp', 'svg', 'rs', 'sql', 'sh']);
export function sourceFingerprint(root) {
  root = realpathSync(root);
  const names = new Set(inputs.filter(name => existsSync(resolve(root, name))));
  function walk(directory) {
    if (!existsSync(directory)) return;
    if (lstatSync(directory).isSymbolicLink()) throw new Error('Source fingerprint rejects symlinks: ' + directory);
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error('Source fingerprint rejects symlinks: ' + path);
      if (entry.isDirectory() && !['__pycache__', 'node_modules'].includes(entry.name)) walk(path);
      else if (entry.isFile() && entry.name.includes('.') && extensions.has(entry.name.split('.').at(-1))) {
        names.add(relative(root, path).replaceAll('\\', '/'));
      }
    }
  }
  for (const tree of trees) walk(resolve(root, tree));
  const hash = createHash('sha256');
  for (const name of [...names].sort()) {
    const target = resolve(root, name);
    if (lstatSync(target).isSymbolicLink()) throw new Error('Source fingerprint rejects symlinks: ' + target);
    hash.update(name).update('\0').update(readFileSync(target)).update('\0');
  }
  return hash.digest('hex');
}
export function validateRunId(token) { if (!/^[A-Za-z0-9]{1,64}$/.test(token)) throw new Error('Invalid run ID'); }
export function reserveRun(root, token, mode) {
  validateRunId(token);
  const reports = reportDirectory(root);
  if (readdirSync(reports).some(name => name === `run-${token}.json` || name.includes('-' + token + '-') || name.endsWith('-' + token + '.json') || name.endsWith('-' + token + '.log'))
      || ['python', 'browser', 'unit-frontend'].some(kind => existsSync(resolve(root, 'coverage', kind, token)))) throw new Error('Run ID already exists: ' + token);
  const record = { version: 1, run_id: token, owner: randomUUID().replaceAll('-', ''), mode, state: 'running', source_fingerprint: sourceFingerprint(root), steps: [] };
  writeFileSync(resolve(reports, `run-${token}.json`), JSON.stringify(record, null, 2), { flag: 'wx' });
  return record;
}
export function loadRun(root, token) {
  validateRunId(token);
  const file = resolve(reportDirectory(root), `run-${token}.json`);
  if (lstatSync(file).isSymbolicLink()) throw new Error('Run manifest must not be a symlink');
  const record = JSON.parse(readFileSync(file, 'utf8'));
  if (record.version !== 1 || record.run_id !== token || !/^[a-f0-9]{32}$/.test(record.owner) || record.source_fingerprint !== sourceFingerprint(root)) throw new Error('Run ownership or source fingerprint mismatch');
  return record;
}
export function claimPhase(root, record, phase) {
  writeFileSync(resolve(reportDirectory(root), `${phase}-${record.run_id}.json`), JSON.stringify({ owner: record.owner, run_id: record.run_id }), { flag: 'wx' });
}
export function browserRun(root, token, owner) {
  const file = resolve(reportDirectory(root), `run-${token}.json`);
  const record = existsSync(file) ? loadRun(root, token) : reserveRun(root, token, 'browser');
  if (!((owner === record.owner && record.state === 'running' && record.mode === 'full')
      || (record.state === 'passed' && ['unit', 'python'].includes(record.mode)) || (record.mode === 'browser' && record.state === 'running'))) throw new Error('Run cannot start a browser phase');
  claimPhase(root, record, 'browser');
  return record;
}
export function registerArtifact(root, record, directory, role, extra = {}) {
  if (realpathSync(directory) !== directory || relative(reportDirectory(root), directory).startsWith('..')
      || readFileSync(resolve(directory, fixtureMarker), 'utf8') !== fixtureMarkerContent) throw new Error('Invalid artifact ownership');
  writeFileSync(resolve(directory, '.run.json'), JSON.stringify({ ...extra, run_id: record.run_id, owner: record.owner, source_fingerprint: record.source_fingerprint, role }), { flag: 'wx' });
}
export function runArtifacts(root, record) {
  const reports = reportDirectory(root), realReports = realpathSync(reports), result = [];
  for (const entry of readdirSync(reports, { withFileTypes: true })) {
    if (!entry.name.includes('-' + record.run_id + '-')) continue;
    const candidate = resolve(reports, entry.name);
    if (entry.isSymbolicLink() || lstatSync(candidate).isSymbolicLink()) throw new Error('Invalid artifact directory symlink');
    if (!entry.isDirectory()) continue;
    const directory = realpathSync(candidate);
    if (directory !== resolve(realReports, entry.name) || relative(realReports, directory).startsWith('..')) {
      throw new Error('Invalid artifact ownership');
    }
    const proof = resolve(directory, '.run.json'), marker = resolve(directory, fixtureMarker);
    if (!existsSync(proof)) continue; // Rejected startup probes are not data sources.
    if (lstatSync(proof).isSymbolicLink() || !existsSync(marker) || lstatSync(marker).isSymbolicLink() || readFileSync(marker, 'utf8') !== fixtureMarkerContent) {
      throw new Error('Invalid artifact marker');
    }
    const metadata = JSON.parse(readFileSync(proof, 'utf8'));
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw new Error('Invalid artifact metadata');
    if (metadata.run_id !== record.run_id || metadata.owner !== record.owner || metadata.source_fingerprint !== record.source_fingerprint) {
      throw new Error('Artifact belongs to a different invocation');
    }
    if (metadata.directory !== undefined && metadata.directory !== directory) {
      throw new Error('Artifact metadata cannot override scanned directory');
    }
    result.push({ ...metadata, directory });
  }
  return result;
}
