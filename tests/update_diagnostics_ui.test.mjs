import assert from "node:assert/strict";
import test from "node:test";

test("UpdateDiagnostics buildFrontendContext populates non-empty gamepad_ids_and_models, aligns core_bars_count, and LAN QR share skips generateDiagnosticReport", async () => {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { language: "en-US", languages: ["en-US"], userAgent: "NodeTest" },
  });
  const { importSource } = await import("./helpers/import_source.mjs");
  const React = (await import("react")).default;

  const upd = await importSource("UpdateDiagnostics.tsx");
  const host = globalThis.__PT_HOST;
  assert.ok(host, "Decky test host must be initialized");

  // 1. Cold empty telemetry state: core_bars_count === 4 (matching TemperaturePage 4 empty placeholder slots), raw_cores_w_count === 0
  const ctxEmpty = upd.buildFrontendContext("en", {
    unit: "C",
    padHaptics: true,
    rightStickScroll: true,
    steamDeckStyle: "classic",
  });
  assert.equal(ctxEmpty.frontend_probe.rendered_state.core_bars_count, 4);
  assert.equal(ctxEmpty.frontend_probe.rendered_state.raw_cores_w_count, 0);
  assert.deepEqual(ctxEmpty.frontend_probe.rendered_state.gamepad_ids_and_models, []);

  // 2. Emit live 8-core snapshot over Decky snapshot_changed listener & mock list_gamepads with internal + Bluetooth pads
  host.listeners.get("snapshot_changed")?.forEach((cb) =>
    cb({
      epoch: "ep-test-1",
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
  let hooks = [];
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
      return [hooks[i], (next) => {
        const val = typeof next === "function" ? next(hooks[i]) : next;
        if (!Object.is(hooks[i], val)) {
          hooks[i] = val;
          renderPanel();
        }
      }];
    },
    useMemo(fn, deps) {
      const i = cursor++;
      if (!(i in hooks) || depsChanged(hooks[i].deps, deps)) hooks[i] = { val: fn(), deps };
      return hooks[i].val;
    },
    useCallback(fn, deps) { return dispatcher.useMemo(() => fn, deps); },
    useEffect() { cursor++; },
    useSyncExternalStore(_sub, getSnap) { cursor++; return getSnap(); },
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
  // with ZERO generate_diagnostic_report calls, and forwards non-empty gamepad_ids_and_models + 8 core bars!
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
  const feCtxArg = typeof forwardedCtx === "object" && forwardedCtx && "frontend_probe" in forwardedCtx
    ? forwardedCtx
    : (forwardedCtx?.fe_ctx ?? capturedShareArgs[2]);
  assert.equal(feCtxArg.frontend_probe.rendered_state.core_bars_count, 4);
  assert.equal(feCtxArg.frontend_probe.rendered_state.raw_cores_w_count, 0);
  assert.equal(feCtxArg.frontend_probe.rendered_state.gamepad_ids_and_models.length, 2);
  assert.deepEqual(feCtxArg.frontend_probe.rendered_state.gamepad_ids_and_models, expectedPads);

  // Direct buildFrontendContext after warm cache also returns the exact non-empty 2-entry gamepad_ids_and_models
  const ctxWarm = upd.buildFrontendContext("en", {
    unit: "C",
    padHaptics: true,
    rightStickScroll: true,
    steamDeckStyle: "classic",
  });
  assert.equal(ctxWarm.frontend_probe.rendered_state.gamepad_ids_and_models.length, 2);
  assert.deepEqual(ctxWarm.frontend_probe.rendered_state.gamepad_ids_and_models, expectedPads);
  assert.equal(ctxWarm.frontend_probe.rendered_state.core_bars_count, 4);

  // 4. Click explicit ~/Downloads/ export -> calls generate_diagnostic_report (without re-fetching warm gamepad:devices)
  exportBtn.props.onClick();
  await new Promise((r) => setTimeout(r, 20));
  const methodsAfterExport = host.calls.map((c) => c.method);
  assert.deepEqual(methodsAfterExport, ["list_gamepads", "start_diagnostic_share", "generate_diagnostic_report"]);
  delete host.rpcOverrides;
});
