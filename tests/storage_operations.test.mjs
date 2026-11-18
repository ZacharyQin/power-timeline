import assert from "node:assert/strict";
import { test } from "node:test";
import { StorageOperationClient, pendingStorageKey } from "../src/storageOperations.ts";

const operationId = "53eb2b80-0387-4bc1-b29e-cdd1449076c1";
function fixture() {
  const values = new Map();
  return { values, getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
}
function outcome(change = {}) {
  return { operation_id: operationId, category: "settings", state: "completed", categories: ["settings"],
    completed_categories: ["settings"], error: null, usage: null, snapshot: null, ...change };
}
const disconnected = async () => { throw new Error("disconnected"); };

test("reloading after a lost response and event reconciles the same operation without a second delete", async () => {
  const store = fixture(); let deletes = 0; let resets = 0;
  store.values.set("power-timeline.locale", "en");
  store.values.set("steam.preferences", "keep");
  const first = new StorageOperationClient(store, async () => { deletes += 1; throw new Error("lost response"); }, async () => null, () => null, () => operationId);
  await assert.rejects(first.run("settings"), /lost response/);
  assert.equal(JSON.parse(store.getItem(pendingStorageKey)).operation_id, operationId);
  const reloaded = new StorageOperationClient(store, async () => { deletes += 1; throw new Error("must not send"); }, async (id) => { assert.equal(id, operationId); return outcome(); }, () => {
    resets += 1; store.removeItem("power-timeline.locale"); return null;
  });
  await reloaded.reconcile();
  assert.equal(deletes, 1);
  assert.equal(resets, 1);
  assert.equal(store.getItem("power-timeline.locale"), null);
  assert.equal(store.getItem("steam.preferences"), "keep");
  assert.equal(store.getItem(pendingStorageKey), null);
  assert.equal(reloaded.snapshot().result.state, "completed");
});

test("unknown results block new clears and ending tracking never submits a clear", async () => {
  const store = fixture(); let sends = 0;
  const client = new StorageOperationClient(store, async () => { sends += 1; throw new Error("lost"); }, async () => null, () => null, () => operationId);
  await assert.rejects(client.run("all"));
  await client.reconcile();
  assert.equal(client.snapshot().unknown, true);
  await assert.rejects(client.run("history"), /previous/);
  assert.equal(sends, 1);
  client.abandon(operationId);
  assert.equal(client.snapshot().pending, null);
  assert.equal(sends, 1);
});

test("pending receipts are not applied and partial completion is reconciled without another submission", async () => {
  const store = fixture(); let checks = 0; let resets = 0;
  const client = new StorageOperationClient(store, disconnected, async () => ++checks === 1
    ? outcome({ state: "pending", categories: [] })
    : outcome({ state: "partial", error: "remaining files could not be removed" }), () => { resets += 1; return null; }, () => operationId);
  await assert.rejects(client.run("settings"));
  await client.reconcile();
  assert.equal(resets, 0);
  assert.notEqual(client.snapshot().pending, null);
  await client.reconcile();
  assert.equal(resets, 1);
  assert.equal(client.snapshot().pending, null);
  assert.equal(client.snapshot().result.state, "partial");
});

test("failed preference reset retains the operation ID and retries only local application", async () => {
  const store = fixture(); let applies = 0; let sends = 0;
  const client = new StorageOperationClient(store, async () => { sends += 1; return outcome(); }, async () => outcome(), () => ++applies === 1 ? "storage inaccessible" : null, () => operationId);
  await client.run("settings");
  assert.notEqual(client.snapshot().pending, null);
  assert.match(client.snapshot().error, /inaccessible/);
  await client.reconcile();
  assert.equal(client.snapshot().pending, null);
  assert.equal(applies, 2);
  assert.equal(sends, 1);
});

test("local persistence failure cannot start deletion", async () => {
  const store = fixture(); let sends = 0;
  store.setItem = () => { throw new Error("local storage unavailable"); };
  const client = new StorageOperationClient(store, async () => { sends += 1; return outcome(); }, async () => null, () => null, () => operationId);
  await assert.rejects(client.run("all"), /unavailable/);
  assert.equal(sends, 0);
});

test("an event followed by the response applies preferences once", async () => {
  const store = fixture(); let applies = 0;
  let client;
  client = new StorageOperationClient(store, async () => { client.accept(outcome()); return outcome(); }, async () => null, () => { applies += 1; return null; }, () => operationId);
  await client.run("settings");
  assert.equal(applies, 1);
  assert.equal(client.snapshot().pending, null);
});

test("a delivered completion event remains authoritative if the response is lost", async () => {
  const store = fixture(); let client;
  client = new StorageOperationClient(store, async () => { client.accept(outcome()); throw new Error("response lost"); }, async () => null, () => null, () => operationId);
  const result = await client.run("settings");
  assert.equal(result.state, "completed");
  assert.equal(client.snapshot().error, null);
  assert.equal(client.snapshot().pending, null);
});

for (const [name, late] of [["pending", outcome({ state: "pending" })], ["unknown", null]]) {
  test(`a late ${name} reconciliation cannot replace a delivered completion`, async () => {
    const store = fixture(); let reply;
    const client = new StorageOperationClient(store, disconnected,
      () => new Promise(resolve => { reply = resolve; }), () => null, () => operationId);
    await assert.rejects(client.run("settings"));
    const checking = client.reconcile();
    client.accept(outcome());
    const completed = client.snapshot();
    reply(late);
    await checking;
    assert.equal(client.snapshot(), completed);
    assert.equal(client.snapshot().unknown, false);
    assert.equal(client.snapshot().pending, null);
  });
}

test("a delayed pending receipt cannot roll back an applied terminal receipt", () => {
  const client = new StorageOperationClient(fixture(), disconnected, async () => null, () => null);
  client.accept(outcome());
  const completed = client.snapshot();
  client.accept(outcome({ state: "pending" }));
  assert.equal(client.snapshot(), completed);
});

test("a failed old status read cannot overwrite a newer operation", async () => {
  const nextId = "53eb2b80-0387-4bc1-b29e-cdd1449076c2";
  const ids = [operationId, nextId]; let reject;
  const client = new StorageOperationClient(fixture(), disconnected,
    () => new Promise((_resolve, fail) => { reject = fail; }), () => null, () => ids.shift());
  await assert.rejects(client.run("settings"));
  const checking = client.reconcile();
  client.accept(outcome());
  await assert.rejects(client.run("history"));
  const current = client.snapshot();
  reject(new Error("old status read failed"));
  await checking;
  assert.equal(client.snapshot(), current);
  assert.equal(client.snapshot().pending.operation_id, nextId);
});

test("a delayed completion cannot replace a newer operation, before or after it finishes", async () => {
  const nextId = "53eb2b80-0389-4bc1-b29e-cdd1449076c2";
  const ids = [operationId, nextId];
  const replies = new Map(), applied = [];
  const client = new StorageOperationClient(fixture(), (_category, _confirmed, id) =>
    new Promise(resolve => replies.set(id, resolve)), async () => null,
    receipt => { applied.push(receipt.operation_id); return null; }, () => ids.shift());
  const first = client.run("settings");
  client.accept(outcome());
  const second = client.run("history");
  const waiting = client.snapshot();
  client.accept(outcome({ state: "pending" }));
  replies.get(operationId)(outcome());
  assert.equal((await first).operation_id, operationId);
  assert.equal(client.snapshot(), waiting);
  assert.equal(client.snapshot().pending.operation_id, nextId);
  replies.get(nextId)(outcome({ operation_id: nextId, category: "history" }));
  await second;
  const completed = client.snapshot();
  client.accept(outcome());
  assert.equal(client.snapshot(), completed);
  assert.equal(completed.result.operation_id, nextId);
  assert.deepEqual(applied, [operationId, nextId]);
});

test("an untracked receipt can apply its effects without changing a newer UI result", async () => {
  const nextId = "53eb2b80-0389-4bc1-b29e-cdd1449076c2";
  const ids = [operationId, nextId], applied = [];
  const client = new StorageOperationClient(fixture(), async (_category, _confirmed, id) => {
    if (id === operationId) throw new Error("response lost");
    return outcome({ operation_id: id, category: "history" });
  }, async () => null, receipt => { applied.push(receipt.operation_id); return null; }, () => ids.shift());
  await assert.rejects(client.run("settings"), /response lost/);
  client.abandon(operationId);
  await client.run("history");
  const completed = client.snapshot();
  client.accept(outcome());
  assert.equal(client.snapshot(), completed);
  assert.deepEqual(applied, [nextId, operationId]);
});

test("unreadable tracking storage does not prevent applying a terminal receipt", () => {
  let applied = 0;
  const store = fixture();
  const getItem = store.getItem;
  store.getItem = () => { throw new Error("local tracking unavailable"); };
  const client = new StorageOperationClient(store, disconnected, async () => null, () => { applied += 1; return null; });
  assert.throws(() => client.accept(outcome()), /local tracking unavailable/);
  store.getItem = getItem;
  client.accept(outcome());
  assert.equal(applied, 1);
});

test("a lost old submit response cannot overwrite a newer operation's error", async () => {
  const ids = [operationId, "53eb2b80-0387-4bc1-b29e-cdd1449076c2"]; let reject;
  const client = new StorageOperationClient(fixture(), (_category, _confirmed, id) => id === operationId
    ? new Promise((_resolve, fail) => { reject = fail; }) : disconnected(), async () => null, () => null, () => ids.shift());
  const first = client.run("settings");
  client.accept(outcome());
  await assert.rejects(client.run("history"));
  const current = client.snapshot();
  reject(new Error("old response lost"));
  await assert.rejects(first, /old response lost/);
  assert.equal(client.snapshot(), current);
});
