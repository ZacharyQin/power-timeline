import assert from "node:assert/strict";
import { test } from "node:test";
import { rememberDisplayedIcon, resetRememberedIcons } from "../src/iconCache.ts";

test("duplicate displayed-icon events share a write and distinct accounts or revisions do not", async () => {
  let writes = 0;
  const save = async (app, account, source) => { writes += 1; return { app, account, source }; };
  await Promise.all([
    rememberDisplayedIcon("220", "1", "first", save),
    rememberDisplayedIcon("220", "1", "first", save),
    rememberDisplayedIcon("220", "1", "first", save),
  ]);
  assert.equal(writes, 1);
  await rememberDisplayedIcon("220", "1", "first", save);
  assert.equal(writes, 1);
  await rememberDisplayedIcon("220", "2", "first", save);
  await rememberDisplayedIcon("220", "1", "updated", save);
  assert.equal(writes, 3);
});

test("a failed archive can retry instead of being marked saved for the rest of the session", async () => {
  let attempts = 0;
  const save = async () => { if (++attempts === 1) throw new Error("disk full"); return true; };
  await assert.rejects(rememberDisplayedIcon("221", "1", "retry", save), /disk full/);
  assert.equal(await rememberDisplayedIcon("221", "1", "retry", save), true);
  assert.equal(attempts, 2);
});

test("permanent 404 icon archive errors are suppressed until icon cache reset", async () => {
  let attempts = 0;
  const save = async () => { attempts += 1; throw new Error("curl: (22) The requested URL returned error: 404"); };
  await assert.rejects(rememberDisplayedIcon("222", "1", "https://cdn.example/missing.jpg", save), /404/);
  assert.equal(await rememberDisplayedIcon("222", "1", "https://cdn.example/missing.jpg", save), undefined);
  assert.equal(attempts, 1);
  resetRememberedIcons();
  await assert.rejects(rememberDisplayedIcon("222", "1", "https://cdn.example/missing.jpg", save), /404/);
  assert.equal(attempts, 2);
});

test("Decky Python Exception wrapping curl 404 in stack is suppressed within session", async () => {
  let attempts = 0;
  const save = async () => {
    attempts += 1;
    const err = new Error("Python Exception");
    err.stack = "Python Exception\n  at WSRouter.onMessage\n\nException: curl: (22) The requested URL returned error: 404\n";
    throw err;
  };
  await assert.rejects(rememberDisplayedIcon("223", "1", "https://cdn.example/decky404.jpg", save), /Python Exception/);
  assert.equal(await rememberDisplayedIcon("223", "1", "https://cdn.example/decky404.jpg", save), undefined);
  assert.equal(attempts, 1);
  resetRememberedIcons();
});
