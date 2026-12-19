import test from "node:test";
import assert from "node:assert/strict";
import {
  attachCompositionStateRequest,
  getCompositionStateStore,
  probeNativeCompat,
  resolveNativeCompositionHook,
  resolveNavAudioFromHost,
} from "../src/nativeCompat.ts";

test("resolveNativeCompositionHook returns null safely when Decky v4 findModuleExport returns undefined", () => {
  assert.equal(resolveNativeCompositionHook(() => undefined), null);
  assert.equal(resolveNativeCompositionHook(undefined), null);
  assert.equal(
    resolveNativeCompositionHook(() => {
      throw new Error("resolver unavailable");
    }),
    null,
  );
});

test("resolveNativeCompositionHook matches legacy Decky v3 native hook", () => {
  function fakeNativeHook() {}
  fakeNativeHook.toString = () =>
    "function(e,t){r.useEffect(()=>{a.AddMinimumCompositionStateRequest(e,t);return()=>a.RemoveMinimumCompositionStateRequest(e,t)},[e,t])}";
  assert.equal(resolveNativeCompositionHook((pred) => (pred(fakeNativeHook) ? fakeNativeHook : undefined)), fakeNativeHook);
});

test("attachCompositionStateRequest uses Decky v4 CompositionStateStore and cleans up safely", () => {
  const calls = [];
  const store = {
    AddMinimumCompositionStateRequest(mode, source) {
      calls.push(["add", mode, source]);
    },
    RemoveMinimumCompositionStateRequest(mode, source) {
      calls.push(["remove", mode, source]);
    },
  };
  const router = {
    m_WindowStore: {
      GamepadUIMainWindowInstance: {
        CompositionStateStore: store,
      },
    },
  };
  assert.equal(getCompositionStateStore(router, {}), store);
  const cleanup = attachCompositionStateRequest(3, "Power Timeline", router, {});
  assert.equal(typeof cleanup, "function");
  assert.deepEqual(calls, [["add", 3, "Power Timeline"]]);
  cleanup();
  assert.deepEqual(calls, [
    ["add", 3, "Power Timeline"],
    ["remove", 3, "Power Timeline"],
  ]);
});

test("attachCompositionStateRequest no-ops cleanly when store is absent or throws", () => {
  assert.equal(attachCompositionStateRequest(3, "Power Timeline", {}, {}), undefined);
  const broken = {
    m_WindowStore: {
      GamepadUIMainWindowInstance: {
        m_CompositionStateStore: {
          AddMinimumCompositionStateRequest() {
            throw new Error("boom");
          },
          RemoveMinimumCompositionStateRequest() {},
        },
      },
    },
  };
  assert.equal(attachCompositionStateRequest(3, "Power Timeline", broken, {}), undefined);
});

test("resolveNavAudioFromHost resolves Decky v4 DFL.ESteamUISound without webpackChunksteamui", () => {
  const played = [];
  const host = {
    DFL: {
      Router: {
        m_GamepadUIAudioStore: {
          PlayNavSound(id) {
            played.push(id);
          },
        },
      },
      ESteamUISound: {
        SliderUp: 18,
        SliderDown: 19,
        ChangeTabs: 20,
        DefaultOk: 21,
      },
    },
  };
  const audio = resolveNavAudioFromHost(null, host);
  assert.ok(audio);
  assert.deepEqual(audio.ids, { up: 18, down: 19, decade: 20, confirm: 21 });
  audio.player.PlayNavSound(audio.ids.confirm);
  assert.deepEqual(played, [21]);
});

test("resolveNavAudioFromHost falls back to legacy webpackChunksteamui on Decky v3", () => {
  const played = [];
  const fakeChunk = {
    push(entry) {
      const fn = entry[2];
      fn({
        m: {
          1: function () {
            return "SliderUp=18 SliderDown=19 ChangeTabs=20 DefaultOk=21";
          },
        },
      });
    },
  };
  const host = {
    SteamUIStore: {
      m_GamepadUIAudioStore: {
        PlayNavSound(id) {
          played.push(id);
        },
      },
    },
    webpackChunksteamui: Object.assign([], fakeChunk),
  };
  // Use plain Array with overridden push so Array.isArray passes
  const arr = [];
  arr.push = fakeChunk.push;
  host.webpackChunksteamui = arr;
  const audio = resolveNavAudioFromHost(null, host);
  assert.ok(audio);
  assert.deepEqual(audio.ids, { up: 18, down: 19, decade: 20, confirm: 21 });
  audio.player.PlayNavSound(audio.ids.up);
  assert.deepEqual(played, [18]);
});

test("probeNativeCompat reports legacy, store, direct, and unavailable modes", () => {
  const unavailable = probeNativeCompat(undefined, null, {});
  assert.deepEqual(unavailable, { native_composition: "unavailable", nav_audio: "unavailable" });
  const storeHost = {
    m_WindowStore: {
      GamepadUIMainWindowInstance: {
        CompositionStateStore: {
          AddMinimumCompositionStateRequest() {},
          RemoveMinimumCompositionStateRequest() {},
        },
      },
    },
    m_GamepadUIAudioStore: { PlayNavSound() {} },
  };
  assert.deepEqual(probeNativeCompat(undefined, storeHost, {}), {
    native_composition: "store",
    nav_audio: "direct",
  });
});
