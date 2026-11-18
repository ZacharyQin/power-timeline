import assert from 'node:assert/strict';
import { StorageOperationClient } from '../../../src/storageOperations.ts';

const [first, second] = ['1', '2'].map(n => `53eb2b80-0387-4bc1-b29e-cdd1449076c${n}`);
const data = new Map();
const store = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
const deferred = () => Promise.withResolvers();
const old = deferred();
const current = deferred();
const ids = [first, second];
const result = operation_id => ({ operation_id, category: 'history', state: 'completed', categories: ['history'], completed_categories: ['history'], error: null, usage: null, snapshot: null });
const client = new StorageOperationClient(store, (_, __, id) => id === first ? old.promise : current.promise, () => Promise.resolve(null), () => null, () => ids.shift());

const firstRun = client.run('history');
client.accept(result(first));
const secondRun = client.run('history');
old.resolve(result(first));
await firstRun;
const observed = client.snapshot();
current.resolve(result(second));
await secondRun;
assert.equal(observed.pending?.operation_id, second);
assert.notEqual(observed.result?.operation_id, first, 'TerminalFence: old terminal response replaced the current UI result');
console.log('TerminalFence: PASS');
