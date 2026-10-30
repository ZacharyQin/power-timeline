import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createOwnedArtifacts, fixtureMarker, fixtureMarkerContent } from '../scripts/fixture-process.mjs';
import { superviseFixture } from '../scripts/fixture-supervisor.mjs';
import { requireFixtureExit, validateFixtureExit } from '../scripts/fixture-exit.mjs';
function setup(t, mode = 'ok') {
  const repo = mkdtempSync(resolve(tmpdir(), 'power-supervision-test-')); t.after(() => rmSync(repo, { recursive: true, force: true }));
  const artifacts = createOwnedArtifacts(repo, 'probe'), root = resolve(repo, 'sysroot'); mkdirSync(root); writeFileSync(resolve(root, fixtureMarker), fixtureMarkerContent);
  const record = { run_id: 'ownedprobe', owner: 'a'.repeat(32), source_fingerprint: 'b'.repeat(64) };
  const metadata = { ...record, role: 'browser', instance: 'c'.repeat(32) };
  writeFileSync(resolve(artifacts, '.run.json'), JSON.stringify(metadata));
  const peer = `import http from 'node:http';import fs from 'node:fs';const cfg=JSON.parse(process.argv[1]);
    if(cfg.mode==='ignore')process.on('SIGTERM',()=>{});
    const server=http.createServer((req,res)=>{res.setHeader('Connection','close');res.end('{}');if(cfg.mode==='ignore')return;
      fs.writeFileSync(cfg.artifacts+'/final-state.json','{"runtime_closed":true}');
      if(cfg.mode!=='incomplete')fs.rmSync(cfg.root,{recursive:true});
      if(cfg.mode!=='no-proof')fs.writeFileSync(cfg.artifacts+'/server-cleanup.json',JSON.stringify({...cfg.metadata,version:1,pid:process.pid,root:cfg.root,runtime_closed:true,coverage_saved:true,root_removed:true}));
      server.close(()=>process.exit(cfg.mode==='late-error'?7:0));});
    server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({url:'http://127.0.0.1:'+server.address().port,pid:process.pid,root:cfg.root,instance:cfg.metadata.instance,artifacts:cfg.artifacts})));`;
  const options = { record, metadata, artifacts, command: [process.execPath, '--input-type=module', '-e', peer, JSON.stringify({ mode, artifacts, root, metadata })],
    cwd: repo, env: { HOME: repo, PATH: '/usr/bin:/bin' }, lifetimeMs: 2000,
    cleanup: { shutdownMs: 100, graceMs: 40, termMs: 100 }, onReady: async ready => {
      await fetch(ready.url + '/fixture/shutdown', { method: 'POST', body: '{}' });
    } };
  return { repo, artifacts, root, record, metadata, options };
}
test('supervisor records real zero exit only after complete owned cleanup', async t => {
  const s = setup(t); const receipt = await superviseFixture(s.options);
  assert.equal(receipt.passed, true); assert.equal(receipt.observed_exit, true); assert.equal(receipt.exit_code, 0);
  assert.equal(existsSync(s.root), false); assert.equal((await requireFixtureExit(s.record, s.artifacts)).pid, receipt.pid);
});
test('late nonzero exit, missing cleanup and incomplete deletion reject a final snapshot', async t => {
  for (const mode of ['late-error', 'no-proof', 'incomplete']) {
    const s = setup(t, mode); const receipt = await superviseFixture(s.options);
    assert.equal(existsSync(resolve(s.artifacts, 'final-state.json')), true);
    assert.equal(receipt.passed, false, mode); assert.equal(receipt.observed_exit, true);
    await assert.rejects(() => requireFixtureExit(s.record, s.artifacts, 100));
  }
});
test('supervised lifetime expiry reaps a SIGTERM-ignoring child and fails', async t => {
  const s = setup(t, 'ignore'); s.options.lifetimeMs = 100;
  const receipt = await superviseFixture(s.options);
  assert.equal(receipt.passed, false); assert.equal(receipt.observed_exit, true); assert.equal(receipt.forced, true); assert.equal(receipt.signal, 'SIGKILL');
});
test('receipts bind invocation, instance, PID and cleanup; a final-state file alone fails', async t => {
  const s = setup(t); const receipt = await superviseFixture(s.options);
  const ready = JSON.parse(readFileSync(resolve(s.artifacts, 'server.json'), 'utf8'));
  const cleanup = JSON.parse(readFileSync(resolve(s.artifacts, 'server-cleanup.json'), 'utf8'));
  for (const change of [{ owner: 'd'.repeat(32) }, { run_id: 'other' }, { instance: 'e'.repeat(32) }, { source_fingerprint: 'f'.repeat(64) }, { exit_code: 1 }, { forced: true }, { observed_exit: false }, { pid: ready.pid + 1 }, { cleanup_passed: false }]) {
    assert.throws(() => validateFixtureExit(s.record, s.metadata, ready, cleanup, { ...receipt, ...change }, false));
  }
  assert.throws(() => validateFixtureExit(s.record, s.metadata, ready, { ...cleanup, runtime_closed: false }, receipt, false));
  assert.throws(() => validateFixtureExit(s.record, s.metadata, ready, cleanup, receipt, true));
  unlinkSync(resolve(s.artifacts, 'fixture-exit.json'));
  await assert.rejects(() => requireFixtureExit(s.record, s.artifacts, 30), /awaiting supervised/);
});
