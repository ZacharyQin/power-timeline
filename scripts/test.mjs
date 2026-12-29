import { spawn } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { reportDirectory } from './fixture-process.mjs';
import { reserveRun, sourceFingerprint } from './run-contract.mjs';
const root = resolve(import.meta.dirname, '..');
const python = process.env.TEST_PYTHON ?? (existsSync(resolve(root, '.venv-test/bin/python')) ? resolve(root, '.venv-test/bin/python') : 'python3');
const token = process.env.POWER_TEST_RUN_ID ?? randomUUID().replaceAll('-', '');
const sourcesRebuild = process.argv.includes('--sources-rebuild');
const forceFormal = process.argv.includes('--force-formal');
const mode = (sourcesRebuild || process.argv.includes('--sources')) ? 'sources' : process.argv.includes('--python') ? 'python' : process.argv.includes('--unit') ? 'unit' : 'full';
const record = reserveRun(root, token, mode);
const env = { ...process.env, POWER_TEST_RUN_ID: token, POWER_TEST_RUN_OWNER: record.owner, TEST_PYTHON: python };
const metadata = resolve(root, 'test-results/run-' + token + '.json');
function save() { writeFileSync(metadata, JSON.stringify(record, null, 2)); }
async function run(command, args) {
  console.log('\n' + command + ' ' + args.join(' '));
  const step = { command, args, passed: false }; record.steps.push(step); save();
  await new Promise((accept, reject) => {
    const child = spawn(command, args, { cwd: root, env, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? accept() : reject(new Error(command + ' exited ' + code)));
  });
  step.passed = true; save();
}
const REQUIRED_FORMAL_GATES = [
  '.agents/skills/verify-power-timeline/scripts/check-ui-invariants.mjs',
  '.agents/skills/verify-formal-effect-session/scripts/check_effect_session.py',
  '.agents/skills/verify-formal-effect-session/scripts/check_view_state.py',
  '.agents/skills/verify-formal-third-party-hardware/scripts/check_third_party_hardware.py',
];
try {
  if (mode === 'sources') await run(python, ['-B', 'scripts/test-sources.py', ...(sourcesRebuild ? ['--rebuild-only'] : [])]);
  else {
    await run(python, ['-B', 'scripts/test-matrix.py']);
    if (mode !== 'python') {
      for (const gate of REQUIRED_FORMAL_GATES) {
        if (!existsSync(resolve(root, gate))) {
          throw new Error('Missing required formal/UI verification gate: ' + gate);
        }
      }
      const stampPath = resolve(reportDirectory(root), '.formal-verified.stamp');
      let formalAlreadyVerified = false;
      if (!forceFormal && existsSync(stampPath)) {
        if (lstatSync(stampPath).isSymbolicLink()) {
          throw new Error('Formal verification stamp must not be a symlink');
        }
        try {
          const stamp = JSON.parse(readFileSync(stampPath, 'utf8'));
          formalAlreadyVerified = stamp?.source_fingerprint === record.source_fingerprint;
        } catch {
          formalAlreadyVerified = false;
        }
      }
      if (formalAlreadyVerified) {
        console.log('\nFormal/UI gates already verified for current source fingerprint (' + record.source_fingerprint + '); skipping duplicate run.');
      } else {
        await run('node', ['.agents/skills/verify-power-timeline/scripts/check-ui-invariants.mjs']);
        await run(python, ['-B', '.agents/skills/verify-formal-effect-session/scripts/check_effect_session.py', '--prove-ability-to-fail']);
        await run(python, ['-B', '.agents/skills/verify-formal-effect-session/scripts/check_view_state.py', '--prove-ability-to-fail']);
        await run(python, ['-B', '.agents/skills/verify-formal-third-party-hardware/scripts/check_third_party_hardware.py', '--prove-ability-to-fail']);
        if (existsSync(stampPath) && lstatSync(stampPath).isSymbolicLink()) {
          throw new Error('Formal verification stamp must not be a symlink');
        }
        writeFileSync(stampPath, JSON.stringify({ source_fingerprint: record.source_fingerprint }, null, 2) + '\n');
      }
    }
    if (mode !== 'python') await run('pnpm', ['typecheck']);
    await run(python, ['-B', 'scripts/test-native.py']);
    await run(python, ['-B', 'scripts/test-python.py']);
    if (mode !== 'python') {
      const files = (await readdir(resolve(root, 'tests'))).filter(name => name.endsWith('.test.mjs')).map(name => 'tests/' + name);
      await run('pnpm', ['exec', 'c8', '--include=src/**', '--reporter=text', '--reporter=json', '--reports-dir=coverage/unit-frontend/' + token, 'node', '--experimental-strip-types', '--test', ...files]);
    }
    if (mode === 'full') {
      await run('pnpm', ['build']);
      await run('node', ['scripts/test-ui-build.mjs']);
      await run('node', ['scripts/test-e2e.mjs']);
      await run('node', ['scripts/report-frontend-coverage.mjs', '--run-id', token]);
    }
    await run(python, ['-B', 'scripts/report-coverage.py', '--run-id', token]);
    await run(python, ['-B', 'scripts/report-native-coverage.py', '--run-id', token]);
  }
  if (record.source_fingerprint !== sourceFingerprint(root)) throw new Error('Sources changed during this run; use a new run ID');
  record.state = 'passed'; save();
  console.log('Test run passed: ' + token);
} catch (error) { record.state = 'failed'; save(); throw error; }
