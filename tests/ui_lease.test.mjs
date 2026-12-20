import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Effect, Layer } from 'effect';
import { importSource } from './helpers/import_source.mjs';

const { createPowerApp, PowerRpc } = await importSource('effectRuntime.ts');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('B3: QAM session acquires, renews, and releases the qam UI lease with multi-owner refcounting', async (t) => {
  const leaseCalls = [];
  const TestRpcLayer = Layer.succeed(PowerRpc, {
    getSnapshot: () => Effect.succeed({
      epoch: 'ep-1',
      revision: 1,
      status: 'recording',
      error: null,
      sample: null,
      power_flow: null,
      storage_bytes: 0,
      storage_limit_bytes: 1024,
    }),
    getPowerInfo: () => Effect.fail(new Error('unused')),
    getHardwareTopology: () => Effect.fail(new Error('unused')),
    setHidWatch: () => Effect.succeed({ available: false, enabled: false, haptics: false }),
    setUiActive: (owner, active) => Effect.sync(() => {
      leaseCalls.push({ owner, active });
      return { active };
    }),
  });

  const app = createPowerApp(TestRpcLayer, {
    snapshotMs: 60000,
    powerInfoMs: 60000,
    topologyMs: 60000,
    timelineMs: 60000,
    uiLeaseMs: 25,
  });
  t.after(async () => { await app.dispose(); });

  // Idle state: 0 lease calls.
  await sleep(40);
  assert.equal(leaseCalls.length, 0, 'Idle PowerApp must not emit set_ui_active calls');

  // Two concurrent QAM session owners share the "qam" lease.
  const ownerA = Symbol('qam-a');
  const ownerB = Symbol('qam-b');
  app.setSessionActive(ownerA, true);
  app.setSessionActive(ownerB, true);

  await sleep(65);
  assert.ok(
    leaseCalls.length >= 2,
    `Active QAM session must acquire immediately and renew on heartbeat (got ${leaseCalls.length})`,
  );
  assert.ok(
    leaseCalls.every((c) => c.owner === 'qam' && c.active === true),
    'All active calls must target owner="qam" with active=true',
  );

  // Releasing only ownerA must NOT release the qam lease while ownerB is active.
  app.setSessionActive(ownerA, false);
  await sleep(35);
  assert.ok(
    leaseCalls.every((c) => c.active === true),
    'Releasing one session owner while another remains active must not send active=false',
  );

  // Releasing the last owner must immediately stop heartbeat and send active=false.
  app.setSessionActive(ownerB, false);
  await sleep(20);
  const last = leaseCalls.at(-1);
  assert.deepEqual(last, { owner: 'qam', active: false });

  const countAfterRelease = leaseCalls.length;
  await sleep(60);
  assert.equal(
    leaseCalls.length,
    countAfterRelease,
    'Stopped QAM session must not send any further lease renewals',
  );
});

test('B3: setUiActive RPC failures are silently ignored without disrupting QAM session', async (t) => {
  let snapshotCalls = 0;
  const FailingLeaseLayer = Layer.succeed(PowerRpc, {
    getSnapshot: () => Effect.sync(() => {
      snapshotCalls += 1;
      return {
        epoch: 'ep-1',
        revision: snapshotCalls,
        status: 'recording',
        error: null,
        sample: null,
        power_flow: null,
        storage_bytes: 0,
        storage_limit_bytes: 1024,
      };
    }),
    getPowerInfo: () => Effect.fail(new Error('unused')),
    getHardwareTopology: () => Effect.fail(new Error('unused')),
    setHidWatch: () => Effect.succeed({ available: false, enabled: false, haptics: false }),
    setUiActive: () => Effect.fail(new Error('unsupported RPC')),
  });

  const app = createPowerApp(FailingLeaseLayer, {
    snapshotMs: 60000,
    powerInfoMs: 60000,
    topologyMs: 60000,
    timelineMs: 60000,
    uiLeaseMs: 25,
  });
  t.after(async () => { await app.dispose(); });

  app.setQamActive(true);
  await sleep(40);
  assert.equal(snapshotCalls, 1, 'QAM snapshot polling must succeed even if set_ui_active fails');
  assert.equal(app.getTelemetry().snapshot?.revision, 1);

  app.setQamActive(false);
  await sleep(20);
});
