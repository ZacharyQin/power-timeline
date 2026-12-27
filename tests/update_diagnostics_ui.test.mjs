import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const ROOT = resolve(import.meta.dirname, "..");

async function buildSharedDiagnosticsRuntimeBundle() {
  const outDir = resolve(ROOT, "test-results/unit-build");
  const outfile = resolve(outDir, "UpdateDiagnostics_shared_runtime.mjs");
  await mkdir(outDir, { recursive: true });
  await build({
    stdin: {
      contents: `
        import { addEventListener, removeEventListener } from "@decky/api";
        import { receiveSnapshot } from "./src/data";
        export * from "./src/UpdateDiagnostics";
        export { receiveSnapshot };
        export function registerSnapshotListener() {
          const cb = addEventListener("snapshot_changed", receiveSnapshot);
          return () => removeEventListener("snapshot_changed", cb);
        }
      `,
      resolveDir: ROOT,
      sourcefile: "update-diagnostics-test-entry.ts",
      loader: "ts",
    },
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    jsx: "automatic",
    sourcemap: "inline",
    external: ["react", "react-dom/client", "react-icons/fa", "effect"],
    alias: {
      "@decky/api": resolve(ROOT, "tests/browser/decky-api.ts"),
      "@decky/ui": resolve(ROOT, "tests/browser/decky-ui.tsx"),
    },
  });
  return import(pathToFileURL(outfile).href);
}

test("UpdateDiagnostics distinguishes empty 4/0 state from live 8/8 core snapshot, forwards 8/8 + non-empty gamepad_ids_and_models on LAN QR share with zero disk export", async () => {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { language: "en-US", languages: ["en-US"], userAgent: "NodeTest" },
  });
  const React = (await import("react")).default;
  const upd = await buildSharedDiagnosticsRuntimeBundle();
  const host = globalThis.__PT_HOST;
  assert.ok(host, "Decky test host must be initialized");

  // 1. Cold empty telemetry state BEFORE any snapshot arrives:
  // has_telemetry === false, core_bars_count === 4 (matching TemperaturePage 4 placeholder bars), raw_cores_w_count === 0
  const ctxEmpty = upd.buildFrontendContext("en", {
    unit: "C",
    padHaptics: true,
    rightStickScroll: true,
    steamDeckStyle: "classic",
  });
  assert.equal(ctxEmpty.frontend_probe.rendered_state.has_telemetry, false);
  assert.equal(ctxEmpty.frontend_probe.rendered_state.core_bars_count, 4);
  assert.equal(ctxEmpty.frontend_probe.rendered_state.raw_cores_w_count, 0);
  assert.deepEqual(ctxEmpty.frontend_probe.rendered_state.gamepad_ids_and_models, []);

  // 2. Register real snapshot_changed listener inside the SAME runtime bundle and deliver a live 8-core snapshot!
  const unregisterSnapshot = upd.registerSnapshotListener();
  try {
    assert.equal(
      host.listeners.get("snapshot_changed")?.size,
      1,
      "snapshot_changed listener must be registered in the shared frontend runtime bundle",
    );
    host.listeners.get("snapshot_changed").forEach((cb) =>
      cb({
        epoch: "ep-test-8core",
        revision: 1,
        status: "recording",
        active: { revision: 1, games: [] },
        sample: {
          timestamp: 1_798_230_000,
          supply: "external",
          battery_state: "Charging",
          battery_percent: 65,
          apu_w: 15.2,
        },
        power_flow: {
          cores_w: [0.81, 0.0, 0.76, 0.0, 0.84, 0.79, 0.91, 0.95],
        },
      }),
    );

    // Verify live 8-core state immediately transitions from 4/0 -> has_telemetry=true, 8/8!
    const ctxAfterSnap = upd.buildFrontendContext("en", {
      unit: "C",
      padHaptics: true,
      rightStickScroll: true,
      steamDeckStyle: "classic",
    });
    assert.equal(ctxAfterSnap.frontend_probe.rendered_state.has_telemetry, true);
    assert.equal(ctxAfterSnap.frontend_probe.rendered_state.core_bars_count, 8);
    assert.equal(ctxAfterSnap.frontend_probe.rendered_state.raw_cores_w_count, 8);

    let capturedShareArgs = null;
    host.calls.length = 0;
    host.rpcOverrides = {
      list_gamepads: async () => ({
        devices: [
          {
            id: "deck:hidraw7",
            name: "ROG Xbox Ally Controller",
            kind: "handheld_pc",
            handheld_model: "rog_xbox_ally_x",
            transport: "internal",
            vid: 0x0b05,
            pid: 0x1b4c,
          },
          {
            id: "bt:<mac>",
            name: "DualSense Wireless Controller",
            kind: "dualsense",
            handheld_model: null,
            transport: "bluetooth",
            vid: 0x054c,
            pid: 0x0ce6,
          },
        ],
      }),
      get_diagnostic_share_status: async () => ({ ok: true, active: false }),
      start_diagnostic_share: async (...args) => {
        capturedShareArgs = args;
        return {
          ok: true,
          active: true,
          url: "http://192.168.1.50:39871/d/tok123",
          expires_in_sec: 600,
          filename: "power-timeline-diag-deck-20261228-000000.json",
          size_bytes: 2048,
          summary: { device_name: "ROG Xbox Ally X", active_cores: 8, missing_sensors: [] },
        };
      },
      stop_diagnostic_share: async () => ({ ok: true, active: false }),
      generate_diagnostic_report: async () => ({
        ok: true,
        saved_path: "/home/deck/Downloads/power-timeline-diag-deck-20261228-000000.json",
        saved_location: "downloads",
        filename: "power-timeline-diag-deck-20261228-000000.json",
        size_bytes: 2048,
        truncated_sections: [],
        summary: { device_name: "ROG Xbox Ally X", active_cores: 8, missing_sensors: [] },
      }),
    };

    const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
    const hooks = [];
    let cursor = 0;
    let tree = null;
    const depsChanged = (a, b) => !a || !b || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]));
    const dispatcher = {
      useRef(init) {
        const i = cursor++;
        if (!(i in hooks)) hooks[i] = { current: init };
        return hooks[i];
      },
      useState(init) {
        const i = cursor++;
        if (!(i in hooks)) hooks[i] = typeof init === "function" ? init() : init;
        return [
          hooks[i],
          (next) => {
            const val = typeof next === "function" ? next(hooks[i]) : next;
            if (!Object.is(hooks[i], val)) {
              hooks[i] = val;
              renderPanel();
            }
          },
        ];
      },
      useMemo(fn, deps) {
        const i = cursor++;
        if (!(i in hooks) || depsChanged(hooks[i].deps, deps)) hooks[i] = { val: fn(), deps };
        return hooks[i].val;
      },
      useCallback(fn, deps) {
        return dispatcher.useMemo(() => fn, deps);
      },
      useEffect() {
        cursor++;
      },
      useSyncExternalStore(_sub, getSnap) {
        cursor++;
        return getSnap();
      },
    };
    function renderPanel() {
      cursor = 0;
      const prev = internals.H;
      internals.H = dispatcher;
      try {
        tree = upd.DiagnosticsPanel({ visible: true, isSteamDeck: false });
      } finally {
        internals.H = prev;
      }
      return tree;
    }
    function findByProp(node, key, val) {
      if (!node || typeof node !== "object") return null;
      if (Array.isArray(node)) {
        for (const child of node) {
          const hit = findByProp(child, key, val);
          if (hit) return hit;
        }
        return null;
      }
      if (node.props && node.props[key] === val) return node;
      return findByProp(node.props?.children, key, val);
    }

    renderPanel();
    const shareBtn = findByProp(tree, "data-diag-share", "1");
    const exportBtn = findByProp(tree, "data-diag-export-local", "1");
    assert.ok(shareBtn, "DiagnosticsPanel must render zero-disk LAN QR share button");
    assert.ok(exportBtn, "DiagnosticsPanel must render explicit ~/Downloads/ export button");

    // 3. Click LAN QR share when no report exists -> warms list_gamepads, calls start_diagnostic_share directly
    // with ZERO generate_diagnostic_report calls, and forwards has_telemetry=true, 8/8 core bars + 2 gamepads!
    shareBtn.props.onClick();
    await new Promise((r) => setTimeout(r, 20));
    const methodsAfterShare = host.calls.map((c) => c.method);
    assert.deepEqual(methodsAfterShare, ["list_gamepads", "start_diagnostic_share"]);
    assert.ok(!methodsAfterShare.includes("generate_diagnostic_report"));

    const expectedPads = [
      {
        id: "deck:hidraw7",
        kind: "handheld_pc",
        handheld_model: "rog_xbox_ally_x",
        transport: "internal",
      },
      {
        id: "bt:<mac>",
        kind: "dualsense",
        handheld_model: null,
        transport: "bluetooth",
      },
    ];
    assert.ok(capturedShareArgs, "start_diagnostic_share must receive arguments");
    const forwardedCtx = capturedShareArgs[0];
    const feCtxArg =
      typeof forwardedCtx === "object" && forwardedCtx && "frontend_probe" in forwardedCtx
        ? forwardedCtx
        : (forwardedCtx?.fe_ctx ?? capturedShareArgs[2]);
    assert.equal(feCtxArg.frontend_probe.rendered_state.has_telemetry, true);
    assert.equal(feCtxArg.frontend_probe.rendered_state.core_bars_count, 8);
    assert.equal(feCtxArg.frontend_probe.rendered_state.raw_cores_w_count, 8);
    assert.equal(feCtxArg.frontend_probe.rendered_state.gamepad_ids_and_models.length, 2);
    assert.deepEqual(feCtxArg.frontend_probe.rendered_state.gamepad_ids_and_models, expectedPads);

    // Direct buildFrontendContext after warm cache also returns has_telemetry=true, 8/8, and 2 gamepads
    const ctxWarm = upd.buildFrontendContext("en", {
      unit: "C",
      padHaptics: true,
      rightStickScroll: true,
      steamDeckStyle: "classic",
    });
    assert.equal(ctxWarm.frontend_probe.rendered_state.has_telemetry, true);
    assert.equal(ctxWarm.frontend_probe.rendered_state.core_bars_count, 8);
    assert.equal(ctxWarm.frontend_probe.rendered_state.raw_cores_w_count, 8);
    assert.equal(ctxWarm.frontend_probe.rendered_state.gamepad_ids_and_models.length, 2);
    assert.deepEqual(ctxWarm.frontend_probe.rendered_state.gamepad_ids_and_models, expectedPads);

    // 4. Click explicit ~/Downloads/ export -> calls generate_diagnostic_report
    exportBtn.props.onClick();
    await new Promise((r) => setTimeout(r, 20));
    const methodsAfterExport = host.calls.map((c) => c.method);
    assert.deepEqual(methodsAfterExport, ["list_gamepads", "start_diagnostic_share", "list_gamepads", "generate_diagnostic_report"]);
  } finally {
    unregisterSnapshot();
    delete host.rpcOverrides;
  }
});


test("UpdateDiagnostics consecutive QR shares forward updated snapshot context without reuse_report", async () => {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { language: "en-US", languages: ["en-US"], userAgent: "NodeTest" },
  });
  const React = (await import("react")).default;
  const upd = await buildSharedDiagnosticsRuntimeBundle();
  const host = globalThis.__PT_HOST;

  const unregisterSnapshot = upd.registerSnapshotListener();
  try {
    // Start with 4-core plugged-in snapshot
    host.listeners.get("snapshot_changed").forEach((cb) =>
      cb({
        epoch: "ep-reshare-1",
        revision: 1,
        status: "recording",
        active: { revision: 1, games: [] },
        sample: { timestamp: 1_798_600_000, supply: "external", battery_state: "Charging", battery_percent: 70, apu_w: 14.0 },
        power_flow: { cores_w: [0.7, 0.7, 0.7, 0.7] },
      }),
    );

    const shareCalls = [];
    let shareActive = false;
    host.calls.length = 0;
    host.rpcOverrides = {
      list_gamepads: async () => ({
        devices: [
          {
            id: "deck:hidraw7",
            name: "ROG Xbox Ally Controller",
            kind: "handheld_pc",
            handheld_model: "rog_xbox_ally_x",
            transport: "internal",
            vid: 0x0b05,
            pid: 0x1b4c,
          },
        ],
      }),
      get_diagnostic_share_status: async () => ({ ok: true, active: shareActive }),
      start_diagnostic_share: async (...args) => {
        shareCalls.push(args);
        shareActive = true;
        return {
          active: true,
          url: `http://127.0.0.1:41234/d/tok_${shareCalls.length}`,
          download_url: `http://127.0.0.1:41234/d/tok_${shareCalls.length}/report.json`,
          ttl_seconds: 600,
          filename: `power-timeline-diag-ally-20261228-00000${shareCalls.length}.json`,
        };
      },
      stop_diagnostic_share: async () => {
        shareActive = false;
        return { active: false, url: null };
      },
    };

    const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
    const hooks = [];
    let cursor = 0;
    let tree = null;
    const depsChanged = (a, b) => !a || !b || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]));
    const dispatcher = {
      useRef(init) {
        const i = cursor++;
        if (!(i in hooks)) hooks[i] = { current: init };
        return hooks[i];
      },
      useState(init) {
        const i = cursor++;
        if (!(i in hooks)) hooks[i] = typeof init === "function" ? init() : init;
        return [
          hooks[i],
          (next) => {
            const val = typeof next === "function" ? next(hooks[i]) : next;
            if (!Object.is(hooks[i], val)) {
              hooks[i] = val;
              renderPanel();
            }
          },
        ];
      },
      useMemo(fn, deps) {
        const i = cursor++;
        if (!(i in hooks) || depsChanged(hooks[i].deps, deps)) hooks[i] = { val: fn(), deps };
        return hooks[i].val;
      },
      useCallback(fn, deps) {
        return dispatcher.useMemo(() => fn, deps);
      },
      useEffect() {
        cursor++;
      },
      useSyncExternalStore(_sub, getSnap) {
        cursor++;
        return getSnap();
      },
    };
    function renderPanel() {
      cursor = 0;
      const prev = internals.H;
      internals.H = dispatcher;
      try {
        tree = upd.DiagnosticsPanel({ visible: true, isSteamDeck: false });
      } finally {
        internals.H = prev;
      }
      return tree;
    }
    function findByProp(node, key, val) {
      if (!node || typeof node !== "object") return null;
      if (Array.isArray(node)) {
        for (const child of node) {
          const hit = findByProp(child, key, val);
          if (hit) return hit;
        }
        return null;
      }
      if (node.props && node.props[key] === val) return node;
      return findByProp(node.props?.children, key, val);
    }

    renderPanel();

    // 1. First QR share -> 4 core bars, reuse_report absent/falsy
    findByProp(tree, "data-diag-share", "1").props.onClick();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(shareCalls.length, 1);
    const ctx1 = shareCalls[0][2] ?? shareCalls[0][0]?.frontend_context ?? shareCalls[0][0];
    assert.equal(ctx1.frontend_probe.rendered_state.core_bars_count, 4);
    assert.ok(!ctx1.reuse_report, "Active user QR share must never request stale report reuse");

    // 2. Stop first QR share
    findByProp(tree, "data-diag-share", "1").props.onClick();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(shareActive, false);

    // 3. Deliver unplugged 8-core live snapshot and trigger second QR share
    host.listeners.get("snapshot_changed").forEach((cb) =>
      cb({
        epoch: "ep-reshare-2",
        revision: 2,
        status: "recording",
        active: { revision: 2, games: [] },
        sample: { timestamp: 1_798_600_010, supply: "battery", battery_state: "Discharging", battery_percent: 69, apu_w: 11.5 },
        power_flow: { cores_w: [0.6, 0.0, 0.6, 0.6, 0.0, 0.7, 0.8, 0.8] },
      }),
    );
    findByProp(tree, "data-diag-share", "1").props.onClick();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(shareCalls.length, 2);
    const ctx2 = shareCalls[1][2] ?? shareCalls[1][0]?.frontend_context ?? shareCalls[1][0];
    assert.equal(ctx2.frontend_probe.rendered_state.core_bars_count, 8);
    assert.equal(ctx2.frontend_probe.rendered_state.raw_cores_w_count, 8);
    assert.equal(ctx2.frontend_probe.rendered_state.gamepad_ids_and_models[0].handheld_model, "rog_xbox_ally_x");
    assert.ok(!ctx2.reuse_report, "Second QR share must collect fresh report rather than reusing first share");
    assert.ok(!host.calls.some((c) => c.method === "generate_diagnostic_report"));
  } finally {
    unregisterSnapshot();
    delete host.rpcOverrides;
  }
});


test("UpdateDiagnostics refreshes list_gamepads on every active share, local export, and cloud upload (0 -> non-empty -> 0 transitions)", async () => {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { language: "en-US", languages: ["en-US"], userAgent: "NodeTest" },
  });
  const React = (await import("react")).default;
  const upd = await buildSharedDiagnosticsRuntimeBundle();
  const host = globalThis.__PT_HOST;

  const unregisterSnapshot = upd.registerSnapshotListener();
  try {
    host.listeners.get("snapshot_changed").forEach((cb) =>
      cb({
        epoch: "ep-pad-transition-1",
        revision: 1,
        status: "recording",
        active: { revision: 1, games: [] },
        sample: { timestamp: 1_798_700_000, supply: "external", battery_state: "Charging", battery_percent: 75, apu_w: 13.0 },
        power_flow: { cores_w: [0.5, 0.5, 0.5, 0.5] },
      }),
    );

    let liveDevices = [];
    const shareContexts = [];
    const exportContexts = [];
    const uploadContexts = [];
    let shareActive = false;
    host.calls.length = 0;
    host.rpcOverrides = {
      list_gamepads: async () => ({ devices: [...liveDevices] }),
      get_diagnostic_share_status: async () => ({ ok: true, active: shareActive }),
      start_diagnostic_share: async (...args) => {
        const ctx = args[2] ?? args[0]?.frontend_context ?? args[0];
        shareContexts.push(ctx);
        shareActive = true;
        return {
          active: true,
          url: `http://127.0.0.1:41234/d/tok_pad_${shareContexts.length}`,
          download_url: `http://127.0.0.1:41234/d/tok_pad_${shareContexts.length}/report.json`,
          ttl_seconds: 600,
          filename: `power-timeline-diag-ally-20261228-00010${shareContexts.length}.json`,
        };
      },
      stop_diagnostic_share: async () => {
        shareActive = false;
        return { active: false, url: null };
      },
      generate_diagnostic_report: async (...args) => {
        const ctx = args[1] ?? args[0]?.frontend_context ?? args[0];
        exportContexts.push(ctx);
        return {
          ok: true,
          saved_path: "/home/deck/Downloads/power-timeline-diag-ally-20261228-000200.json",
          saved_location: "downloads",
          filename: "power-timeline-diag-ally-20261228-000200.json",
          size_bytes: 2048,
          truncated_sections: [],
          summary: { device_name: "ROG Xbox Ally X", active_cores: 8, missing_sensors: [] },
        };
      },
      upload_diagnostic_report: async (...args) => {
        const ctx = args[2] ?? args[0]?.frontend_context ?? args[0];
        uploadContexts.push(ctx);
        return {
          code: "PT-ABCD-1234",
          category: "hardware",
          expires_at: 1_799_000_000,
          retention_days: 14,
          deduped: false,
          report: {
            ok: true,
            saved_path: "",
            saved_location: "memory",
            filename: "power-timeline-diag-ally-20261228-000300.json",
            size_bytes: 2048,
            truncated_sections: [],
            summary: { device_name: "ROG Xbox Ally X", active_cores: 8, missing_sensors: [] },
          },
        };
      },
    };

    const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
    const hooks = [];
    let cursor = 0;
    let tree = null;
    const depsChanged = (a, b) => !a || !b || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]));
    const dispatcher = {
      useRef(init) {
        const i = cursor++;
        if (!(i in hooks)) hooks[i] = { current: init };
        return hooks[i];
      },
      useState(init) {
        const i = cursor++;
        if (!(i in hooks)) hooks[i] = typeof init === "function" ? init() : init;
        return [
          hooks[i],
          (next) => {
            const val = typeof next === "function" ? next(hooks[i]) : next;
            if (!Object.is(hooks[i], val)) {
              hooks[i] = val;
              renderPanel();
            }
          },
        ];
      },
      useMemo(fn, deps) {
        const i = cursor++;
        if (!(i in hooks) || depsChanged(hooks[i].deps, deps)) hooks[i] = { val: fn(), deps };
        return hooks[i].val;
      },
      useCallback(fn, deps) {
        return dispatcher.useMemo(() => fn, deps);
      },
      useEffect() {
        cursor++;
      },
      useSyncExternalStore(_sub, getSnap) {
        cursor++;
        return getSnap();
      },
    };
    function renderPanel() {
      cursor = 0;
      const prev = internals.H;
      internals.H = dispatcher;
      try {
        tree = upd.DiagnosticsPanel({ visible: true, isSteamDeck: false });
      } finally {
        internals.H = prev;
      }
      return tree;
    }
    function findByProp(node, key, val) {
      if (!node || typeof node !== "object") return null;
      if (Array.isArray(node)) {
        for (const child of node) {
          const hit = findByProp(child, key, val);
          if (hit) return hit;
        }
        return null;
      }
      if (node.props && node.props[key] === val) return node;
      return findByProp(node.props?.children, key, val);
    }

    renderPanel();

    // 1. Initial QR share with ZERO gamepads -> caches { devices: [] } and sends []
    findByProp(tree, "data-diag-share", "1").props.onClick();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(shareContexts.length, 1);
    assert.deepEqual(shareContexts[0].frontend_probe.rendered_state.gamepad_ids_and_models, []);

    // Stop share, connect built-in gamepad + deliver 8-core snapshot, start 2nd QR share -> MUST refresh list_gamepads (0 -> 1)!
    findByProp(tree, "data-diag-share", "1").props.onClick();
    await new Promise((r) => setTimeout(r, 20));
    liveDevices = [
      {
        id: "deck:hidraw7",
        name: "ROG Xbox Ally Controller",
        kind: "handheld_pc",
        handheld_model: "rog_xbox_ally_x",
        transport: "internal",
        vid: 0x0b05,
        pid: 0x1b4c,
      },
    ];
    host.listeners.get("snapshot_changed").forEach((cb) =>
      cb({
        epoch: "ep-pad-transition-2",
        revision: 2,
        status: "recording",
        active: { revision: 2, games: [] },
        sample: { timestamp: 1_798_700_010, supply: "battery", battery_state: "Discharging", battery_percent: 74, apu_w: 11.2 },
        power_flow: { cores_w: [0.6, 0.0, 0.6, 0.6, 0.0, 0.7, 0.8, 0.8] },
      }),
    );
    findByProp(tree, "data-diag-share", "1").props.onClick();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(shareContexts.length, 2);
    assert.equal(shareContexts[1].frontend_probe.rendered_state.core_bars_count, 8);
    assert.deepEqual(shareContexts[1].frontend_probe.rendered_state.gamepad_ids_and_models, [
      {
        id: "deck:hidraw7",
        kind: "handheld_pc",
        handheld_model: "rog_xbox_ally_x",
        transport: "internal",
      },
    ]);

    // 2. Disconnect all gamepads (1 -> 0) and click Local Export -> MUST refresh list_gamepads and send []!
    liveDevices = [];
    findByProp(tree, "data-diag-export-local", "1").props.onClick();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(exportContexts.length, 1);
    assert.deepEqual(exportContexts[0].frontend_probe.rendered_state.gamepad_ids_and_models, []);

    // 3. Connect Bluetooth gamepad (0 -> 1) and click Cloud Upload -> MUST refresh list_gamepads and send [bt:<mac>]!
    liveDevices = [
      {
        id: "bt:<mac>",
        name: "DualSense Wireless Controller",
        kind: "dualsense",
        handheld_model: null,
        transport: "bluetooth",
        vid: 0x054c,
        pid: 0x0ce6,
      },
    ];
    findByProp(tree, "data-diag-upload", "1").props.onClick();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(uploadContexts.length, 1);
    assert.deepEqual(uploadContexts[0].frontend_probe.rendered_state.gamepad_ids_and_models, [
      {
        id: "bt:<mac>",
        kind: "dualsense",
        handheld_model: null,
        transport: "bluetooth",
      },
    ]);
  } finally {
    unregisterSnapshot();
    delete host.rpcOverrides;
  }
});
