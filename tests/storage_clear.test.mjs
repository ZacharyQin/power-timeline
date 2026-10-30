import assert from "node:assert/strict";
import { test } from "node:test";
import { rememberDisplayedIcon, resetRememberedIcons } from "../src/iconCache.ts";

test("clearing icons permits a displayed icon to be archived again", async () => {
  let calls = 0;
  const save = async () => { calls += 1; return { stored: true }; };
  await rememberDisplayedIcon("71", "81", "data:fixture-icon", save);
  await rememberDisplayedIcon("71", "81", "data:fixture-icon", save);
  assert.equal(calls, 1);
  resetRememberedIcons();
  await rememberDisplayedIcon("71", "81", "data:fixture-icon", save);
  assert.equal(calls, 2);
});

test("a pre-clear icon digest cannot schedule an archive after the cache was cleared", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  const original = globalThis.crypto;
  let release;
  const ready = new Promise((resolve) => { release = resolve; });
  Object.defineProperty(globalThis, "crypto", { configurable: true, value: {
    subtle: { digest: async (...args) => { await ready; return original.subtle.digest(...args); } },
  } });
  let calls = 0;
  try {
    const pending = rememberDisplayedIcon("72", "82", "data:old-image", async () => { calls += 1; });
    resetRememberedIcons();
    release();
    await pending;
    assert.equal(calls, 0);
  } finally {
    Object.defineProperty(globalThis, "crypto", descriptor);
  }
});

test("resetting component preferences removes only this plugin key and restores live/default order", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map([["steam.preferences", "keep"], ["power-timeline.locale", "zh-cn"]]);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  } });
  try {
    const order = await import("../src/qamOrder.ts?storage-clear");
    order.saveQamOrder(["language", "fan"]);
    let changes = 0;
    const unsubscribe = order.subscribeQamOrder(() => { changes += 1; });
    order.resetQamOrder();
    unsubscribe();
    assert.deepEqual(order.getQamOrder(), order.DEFAULT_QAM_ORDER);
    assert.equal(values.has("power-timeline.qam-order"), false);
    assert.equal(values.get("steam.preferences"), "keep");
    assert.equal(values.get("power-timeline.locale"), "zh-cn");
    assert.equal(changes, 1);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    else delete globalThis.localStorage;
  }
});
