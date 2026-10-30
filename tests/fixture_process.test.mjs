import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, symlinkSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { createOwnedArtifacts, fixtureMarker, fixtureMarkerContent, launchFixture, stopOwnedFixture, withFixture } from '../scripts/fixture-process.mjs';
function setup(t, program) {
  const repo = mkdtempSync(resolve(tmpdir(), 'power-node-fixture-'));
  const children = [];
  t.after(async () => { for (const child of children) if (child.exitCode === null && child.signalCode === null) await stopOwnedFixture(child, { termMs: 100 }); rmSync(repo, { recursive: true, force: true }); });
  const artifacts = createOwnedArtifacts(repo, 'probe');
  return { repo, artifacts, children, options: { command: [process.execPath, '--input-type=module', '-e', program], cwd: repo,
    env: { HOME: repo, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }, artifacts, startupMs: 1500, termMs: 100,
    cleanup: { shutdownMs: 100, graceMs: 500, termMs: 100 }, onSpawn: child => children.push(child) } };
}
const peer = exit => `import http from 'node:http';const server=http.createServer((req,res)=>{res.setHeader('Connection','close');res.end('{}');server.close(()=>process.exit(${exit}));});server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({url:'http://127.0.0.1:'+server.address().port})));`;
test('artifact factory rejects symlink report roots before any write', t => {
  const repo = mkdtempSync(resolve(tmpdir(), 'power-artifact-probe-')); t.after(() => rmSync(repo, { recursive: true, force: true }));
  const outside = resolve(repo, 'outside'); mkdirSync(outside); symlinkSync(outside, resolve(repo, 'test-results'), 'dir');
  assert.throws(() => createOwnedArtifacts(repo, 'probe'), /symlink/); assert.deepEqual(readdirSync(outside), []);
});
test('owned fixture starts and exits cleanly through its loopback endpoint', async t => {
  const s = setup(t, peer(0));
  assert.equal(readFileSync(resolve(s.artifacts, fixtureMarker), 'utf8'), fixtureMarkerContent);
  assert.equal(await withFixture(s.options, async () => 'complete'), 'complete');
  assert.equal(s.children[0].exitCode, 0); assert.equal(s.children[0].stdout.destroyed, true);
});
test('malformed or nonloopback ready metadata is rejected and child is reaped', async t => {
  for (const line of ['not-json', JSON.stringify({ url: 'http://127.0.0.1:1234@example.invalid' })]) {
    const s = setup(t, `console.log(${JSON.stringify(line)});setInterval(()=>{},1000);`);
    await assert.rejects(() => launchFixture(s.options));
    assert.notEqual(s.children[0].signalCode, null); assert.equal(s.children[0].stdout.destroyed, true);
  }
});
test('startup failure escalates when its owned child ignores SIGTERM', async t => {
  const s = setup(t, "process.on('SIGTERM',()=>{});console.log('bad-json');setInterval(()=>{},1000);");
  await assert.rejects(() => launchFixture(s.options)); assert.equal(s.children[0].signalCode, 'SIGKILL');
});
test('partial startup line times out and does not leave a child behind', async t => {
  const s = setup(t, "process.stdout.write('{\"url\":');setInterval(()=>{},1000);");
  s.options.startupMs = 250;
  await assert.rejects(() => launchFixture(s.options), /timed out/); assert.notEqual(s.children[0].signalCode, null);
});
test('artifact and browser cleanup exceptions cannot skip outer fixture cleanup', async t => {
  const s = setup(t, peer(0));
  await assert.rejects(() => withFixture(s.options, async () => {
    try { throw new Error('artifact write failed'); } finally { throw new Error('browser.close failed'); }
  }), /browser.close failed/);
  assert.equal(s.children[0].exitCode, 0);
  const next = setup(t, peer(0)); next.options.onLifecycle = () => { throw new Error('lifecycle log failed'); };
  await assert.rejects(() => withFixture(next.options, async () => 'ok'), /lifecycle log failed/);
  assert.equal(next.children[0].exitCode, 0);
});
test('nonzero shutdown is a failure even when all browser work succeeded', async t => {
  const s = setup(t, peer(7));
  await assert.rejects(() => withFixture(s.options, async () => 'browser passed'), /did not unload cleanly/);
  assert.equal(s.children[0].exitCode, 7);
});
