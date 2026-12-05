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
