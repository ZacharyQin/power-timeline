import test from "node:test";
import assert from "node:assert/strict";
import { Effect, Layer } from "effect";
import { importSource } from "./helpers/import_source.mjs";
const { createPowerApp, PowerRpc } = await importSource("effectRuntime.ts");
const { findScrollContainer, isVerticallyScrollable, resolveFullPageScroller } = await importSource("rightStickScroll.ts");

function fakeEl({ scrollHeight = 400, clientHeight = 400, overflowY = "visible", parent = null, children = {} } = {}) {
  const node = {
    scrollHeight,
    clientHeight,
    overflowY,
    parentElement: parent,
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === node) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    querySelector(sel) {
      return children[sel] ?? null;
    },
  };
  return node;
}

const getOv = (el) => el.overflowY;

test("resolveFullPageScroller prefers focused nested scroller, then overflowing page root, then .pt-game-list fallback", () => {
  assert.equal(resolveFullPageScroller(null, null, getOv), null);

  // 1. Focused nested scrollable box inside overflowing page root
  const pageRoot = fakeEl({ scrollHeight: 1200, clientHeight: 720, overflowY: "auto" });
  const nestedJson = fakeEl({ scrollHeight: 320, clientHeight: 132, overflowY: "auto", parent: pageRoot });
  const leaf = fakeEl({ scrollHeight: 20, clientHeight: 20, overflowY: "visible", parent: nestedJson });
  assert.equal(isVerticallyScrollable(nestedJson, getOv), true);
  assert.equal(resolveFullPageScroller(pageRoot, leaf, getOv), nestedJson);

  // 2. Focused control without nested scroller falls back to overflowing pageRoot
  const plainBtn = fakeEl({ scrollHeight: 28, clientHeight: 28, overflowY: "visible", parent: pageRoot });
  assert.equal(resolveFullPageScroller(pageRoot, plainBtn, getOv), pageRoot);

  // 3. Single-screen workbench (GameHistory): outer root fits 1 screen, .pt-game-list overflows
  const gameList = fakeEl({ scrollHeight: 900, clientHeight: 500, overflowY: "auto" });
  const workbenchRoot = fakeEl({
    scrollHeight: 720,
    clientHeight: 720,
    overflowY: "auto",
    children: { ".pt-game-list": gameList },
  });
  gameList.parentElement = workbenchRoot;
  assert.equal(resolveFullPageScroller(workbenchRoot, null, getOv), gameList);

  // 4. findScrollContainer walks ancestors cleanly
  assert.equal(findScrollContainer(leaf, getOv), nestedJson);
});

test("Global FullPage HidSession activates without heavy QAM telemetry timers and demand-sleeps when both toggles are off", async () => {
  const hidCalls = [];
  let telemetryPolls = 0;

  const MockRpc = Layer.succeed(PowerRpc, {
    getSnapshot: () => {
      telemetryPolls += 1;
      return Effect.succeed({ status: "recording", sample: null, power_flow: null, storage_bytes: 0, storage_limit_bytes: 1 });
    },
    getPowerInfo: () => {
      telemetryPolls += 1;
      return Effect.succeed({});
    },
    getHardwareTopology: () => {
      telemetryPolls += 1;
      return Effect.succeed({});
    },
    setHidWatch: (enabled, haptics) => {
      hidCalls.push({ enabled, haptics: enabled ? Boolean(haptics) : false });
      return Effect.succeed({ enabled, available: true, haptics: Boolean(haptics) });
    },
  });

  const app = createPowerApp(MockRpc, { snapshotMs: 30, powerInfoMs: 30, topologyMs: 30 });
  app.resetForTests();

  const fullpageOwner = Symbol("fullpage");
  const qamOwner = Symbol("qam");

  // 1. Mount FullPage (Settings / Licenses / Help / Gamepad): hid_watch starts, zero telemetry timers wake
  app.setGlobalHidActive(fullpageOwner, true);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(telemetryPolls, 0, "Global HidSession must not start QAM 4-endpoint telemetry polling");
  assert.deepEqual(hidCalls.at(-1), { enabled: true, haptics: true });

  // Live hid_state frames flow to subscribers (for Right-Stick Scroll) while globalHidActive is held
  let observedRsY = 0;
  const unsub = app.subscribeHid((h) => {
    observedRsY = h.rs_y;
  });
  app.receiveHid({ ...app.getHid(), rs_y: 0.75 });
  assert.equal(observedRsY, 0.75);

  // 2. Turn padHaptics OFF while rightStickScroll remains ON -> updates haptics=false, stays enabled
  app.setPadHaptics(false);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(hidCalls.at(-1), { enabled: true, haptics: false });

  // 3. Turn rightStickScroll OFF too (both toggles OFF on non-stage FullPage) -> demand-sleeps setHidWatch(false) & resets hid state
  app.setRightStickScroll(false);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(hidCalls.at(-1), { enabled: false, haptics: false });
  assert.equal(app.getHid().rs_y, 0, "demand-sleep resets held HID state to neutral");

  // 4. While both toggles are OFF, mounting QAM (or Hardware X-Ray stage) still enables hid_watch for live button overlays
  app.setSessionActive(qamOwner, true);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(hidCalls.at(-1), { enabled: true, haptics: false });
  app.setSessionActive(qamOwner, false);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(hidCalls.at(-1), { enabled: false, haptics: false });

  // 5. Re-enabling rightStickScroll on FullPage wakes hid_watch immediately
  app.setRightStickScroll(true);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(hidCalls.at(-1), { enabled: true, haptics: false });

  // 6. Unmounting FullPage stops hid_watch cleanly
  app.setGlobalHidActive(fullpageOwner, false);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(hidCalls.at(-1), { enabled: false, haptics: false });

  unsub();
  app.setPadHaptics(true);
  await app.dispose();
});
