import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const TRIAGE = path.join(ROOT, "scripts", "triage-diag.py");
const INGEST = path.join(ROOT, "scripts", "ingest-diag-fixture.py");

function runTriage(doc, extraArgs = []) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "pt-triage-test-"));
  try {
    const file = path.join(tmp, "bundle.json");
    writeFileSync(file, JSON.stringify(doc, null, 2));
    const res = spawnSync("python3", [TRIAGE, file, "--json", ...extraArgs], {
      cwd: ROOT,
      encoding: "utf-8",
    });
    assert.ok(res.stdout, `Expected JSON stdout, stderr=${res.stderr}`);
    return { code: res.status, report: JSON.parse(res.stdout), stderr: res.stderr };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

test("triage-diag passes genuine C6 core-parking dips (active_cores=6, union_mask=8, power_flow.cores_w=8) and flags mismatching power_flow or >8 mask", () => {
  const rc73Plugged = JSON.parse(
    readFileSync(path.join(ROOT, "tests/fixtures/devices/rog_xbox_ally_x_plugged.json"), "utf-8"),
  );
  // Real decode_v3_0 semantics: 8-core Strix Point with 2 cores in C6 sleep (0 mW) on the last burst frame
  // drops sparse 0 mW slots -> last-frame active_cores === 6 (popcount(0x9c44)=6), while 4-frame union
  // v3_observed_nonzero_mask=0xdc54 (popcount=8) and Telemetry's sticky power_flow.cores_w keeps len === 8!
  const cleanC6Live = {
    ...rc73Plugged,
    plugin_version: "0.7.0-rc.3",
    truncated_sections: [],
    sysfs_tree: {
      ...rc73Plugged.sysfs_tree,
      "class/drm/card0/device/gpu_metrics.decoded":
        "apu_w=12.400 cpu_w=5.100 gpu_w=6.200 soc_w=null active_cores=6 v3_nonzero_mask=0x9c44 v3_observed_nonzero_mask=0xdc54 cores_w=[0.800,0.750,0.810,0.790,0.920,0.950]",
    },
    plugin_state: {
      supply: "external",
      missing_sensors: [],
      engine_errors: {},
      hardware_topology: {
        usb_c: {
          is_direct_charger: true,
          is_reverse_power: false,
          dock_present: false,
          displays: [],
          peripherals: [],
        },
      },
      power_summary: {
        charge_limit_supported: true,
        sailing_supported: false,
        adapter: { protocol: "PD", voltage_v: 20.0, current_a: 3.0, limit_w: 60.0 },
        estimate: { status: "available", seconds: 1800, source: "upower" },
        power_flow: {
          cores_w: [0.8, 0.0, 0.75, 0.0, 0.81, 0.79, 0.92, 0.95],
        },
      },
    },
    bug_troubleshooting: {
      database: {
        timeline: { journal_mode: "wal", auto_vacuum: 2, page_size: 4096, freelist_count: 10, bytes: 35_000_000 },
        battery_health: { daily_rows: 14 },
        io_stats: { last_open_staged_copy_bytes: 0, health_writes_count: 1 },
      },
      gamepads: [{ id: "deck:hidraw7", transport: "internal", kind: "handheld_pc" }],
      frontend: {
        recent_errors: [],
        frontend_probe: {
          rendered_state: {
            has_telemetry: true,
            device_variant: "rog_xbox_ally_x",
            core_bars_count: 8,
            raw_cores_w_count: 8,
            gamepad_ids_and_models: [{ id: "deck:hidraw7", kind: "handheld_pc", handheld_model: "rog_xbox_ally_x", transport: "internal" }],
            sailing_supported: false,
          },
        },
      },
    },
  };
  const { code, report } = runTriage(cleanC6Live);
  assert.equal(code, 0, JSON.stringify(report.findings));
  assert.equal(report.clean, true);
  assert.equal(report.status, "CLEAN");
  assert.equal(report.errors_count, 0);

  // Negative case A: power_flow.cores_w shrunk to 6 instead of staying pinned to physical_cores=8 -> MUST fail ANOM-APU-03!
  const shrunkFlow = structuredClone(cleanC6Live);
  shrunkFlow.plugin_state.power_summary.power_flow.cores_w = [0.8, 0.75, 0.81, 0.79, 0.92, 0.95];
  const shrunkRes = runTriage(shrunkFlow);
  assert.equal(shrunkRes.code, 1);
  assert.ok(shrunkRes.report.findings.some((f) => f.rule_id === "ANOM-APU-03" && f.severity === "ERROR"));

  // Negative case B: power_flow.cores_w dropped to [] (len 0 != 8) while gpu_metrics has active cores -> MUST fail ANOM-APU-03!
  const emptyFlow = structuredClone(cleanC6Live);
  emptyFlow.plugin_state.power_summary.power_flow.cores_w = [];
  const emptyFlowRes = runTriage(emptyFlow);
  assert.equal(emptyFlowRes.code, 1);
  assert.ok(emptyFlowRes.report.findings.some((f) => f.rule_id === "ANOM-APU-03" && f.severity === "ERROR"));

  // Negative case C: union mask popcount (0xdff4 -> 11 bits) > physical_cores (8) -> MUST fail ANOM-APU-03!
  const overflowMask = structuredClone(cleanC6Live);
  overflowMask.sysfs_tree["class/drm/card0/device/gpu_metrics.decoded"] =
    "apu_w=12.400 cpu_w=5.100 gpu_w=6.200 soc_w=null active_cores=6 v3_nonzero_mask=0x9c44 v3_observed_nonzero_mask=0xdff4 cores_w=[0.800,0.750,0.810,0.790,0.920,0.950]";
  const overflowRes = runTriage(overflowMask);
  assert.equal(overflowRes.code, 1);
  assert.ok(overflowRes.report.findings.some((f) => f.rule_id === "ANOM-APU-03" && f.severity === "ERROR"));
});

test("triage-diag blocks truncated hardware sections as ANOM-TRUNC-00 INSUFFICIENT_EVIDENCE and renders --markdown", () => {
  const truncatedBundle = {
    plugin_version: "0.7.0-rc.3",
    truncated_sections: ["backend_logs", "evdev_hidraw", "sysfs_tree"],
    platform: {
      dmi: { sys_vendor: "Valve", board_name: "Galileo", product_name: "Galileo" },
      physical_cores: 4,
    },
    plugin_state: { supply: "battery", missing_sensors: [] },
    bug_troubleshooting: { gamepads: [{ id: "deck:hidraw0", transport: "internal" }] },
  };
  const { code, report } = runTriage(truncatedBundle);
  assert.equal(code, 1, "Truncated critical hardware sections must never exit 0 as CLEAN");
  assert.equal(report.clean, false);
  assert.equal(report.status, "INSUFFICIENT_EVIDENCE");
  assert.equal(report.insufficient_evidence, true);
  assert.ok(report.findings.some((f) => f.rule_id === "ANOM-TRUNC-00" && f.severity === "ERROR"));

  // Verify --markdown CLI output format
  const tmp = mkdtempSync(path.join(os.tmpdir(), "pt-triage-md-"));
  try {
    const file = path.join(tmp, "trunc.json");
    writeFileSync(file, JSON.stringify(truncatedBundle, null, 2));
    const mdRes = spawnSync("python3", [TRIAGE, file, "--markdown"], { cwd: ROOT, encoding: "utf-8" });
    assert.equal(mdRes.status, 1);
    assert.match(mdRes.stdout, /## Diagnostic Triage Report — Galileo \(`INSUFFICIENT_EVIDENCE`\)/);
    assert.match(mdRes.stdout, /`ANOM-TRUNC-00`/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("triage-diag catches Issue #14 anomalies, empty/external-only handheld gamepads, per-session DB writes, and exempts rapl_baseline_pending", () => {
  const brokenBundle = {
    plugin_version: "0.7.0-rc.3",
    platform: {
      dmi: { sys_vendor: "ASUSTeK", board_name: "RC71L", product_name: "ROG Ally RC71L" },
      cpu_model: "AMD Ryzen Z1 Extreme",
      cpu_cores: 16,
      physical_cores: 8,
    },
    services: { "inputplumber.service": "active" },
    sysfs_tree: {
      "class/drm/card0/device/gpu_metrics.decoded":
        "apu_w=18.500 cpu_w=9.200 gpu_w=7.400 soc_w=null active_cores=16 v3_nonzero_mask=0xdc54 v3_observed_nonzero_mask=0xdc54 cores_w=[0,0,0.9,0,0.8,0,0.9,0,0,0,0.8,0.7,0.8,0,1.1,1.1]",
      "class/hwmon/hwmon4/fan1_input": "3450",
    },
    device_capabilities: {
      usb_devices: [
        { node: "1-3", vid: "0b05", pid: "1b4c", removable: "fixed", is_internal_fixed: true, device_class: "00" },
      ],
      input_and_imu: {
        inputplumber_maps: [{ file: "ally.yaml", has_guide_x_chord: true, active_chords: [{ source: "CC", targets: ["Guide", "North"] }] }],
      },
      writable_nodes: {
        "class/power_supply/BAT0/charge_control_end_threshold": { exists: true, readable: true, writable: true },
      },
    },
    plugin_state: {
      supply: "battery",
      missing_sensors: ["fan_rpm"],
      engine_errors: { recorder: "lock_busy" },
      hardware_topology: {
        usb_c: {
          is_direct_charger: false,
          is_reverse_power: true,
          dock_present: false,
          displays: [],
          peripherals: [{ usb_path: "1-3", vid: "0b05", pid: "1b4c" }],
        },
      },
      power_summary: {
        charge_limit_supported: false,
        sailing_supported: true,
        adapter: { protocol: "PD", voltage_v: 20.0, current_a: 3.25 },
      },
    },
    bug_troubleshooting: {
      database: {
        timeline: { journal_mode: "wal", auto_vacuum: 2, page_size: 4096, freelist_count: 12, bytes: 35_651_584 },
        // Even with 180 historical daily_rows, 15 writes in a SINGLE daemon session is write amplification!
        battery_health: { daily_rows: 180 },
        io_stats: { last_open_staged_copy_bytes: 35_651_584, health_writes_count: 15 },
      },
      gamepads: [
        { id: "deck:hidraw7", transport: "internal" },
        { id: "evdev:event13", transport: "internal" },
      ],
      frontend: {
        recent_errors: [{ source: "window.error", message: "Boom" }],
        frontend_probe: {
          rendered_state: {
            has_telemetry: true,
            device_variant: "rog_ally",
            core_bars_count: 16,
            sailing_supported: true,
          },
        },
      },
    },
  };
  const { code, report } = runTriage(brokenBundle);
  assert.equal(code, 1);
  const rules = new Set(report.findings.map((f) => f.rule_id));
  for (const expected of [
    "ANOM-USB-01",
    "ANOM-APU-03",
    "ANOM-HID-04",
    "ANOM-UCSI-05",
    "ANOM-PAD-06",
    "ANOM-DB-07",
    "ANOM-DB-08",
    "ANOM-CAP-09",
    "ANOM-SENS-10",
    "ANOM-UI-11",
  ]) {
    assert.ok(rules.has(expected), `Expected rule ${expected} in ${[...rules].join(", ")}`);
  }

  // ANOM-PAD-06: len(gamepads) === 0 on known handheld MUST report ERROR
  const zeroPads = {
    platform: { dmi: { board_name: "Galileo", product_name: "Galileo" }, physical_cores: 4 },
    plugin_state: { supply: "battery", missing_sensors: [] },
    bug_troubleshooting: { gamepads: [] },
  };
  assert.ok(runTriage(zeroPads).report.findings.some((f) => f.rule_id === "ANOM-PAD-06"));

  // ANOM-PAD-06: External Bluetooth pad connected while internal handheld pad is missing MUST report ERROR
  const extOnlyPads = {
    platform: { dmi: { board_name: "Galileo", product_name: "Galileo" }, physical_cores: 4 },
    plugin_state: { supply: "battery", missing_sensors: [] },
    bug_troubleshooting: { gamepads: [{ id: "bt:<mac>", transport: "bluetooth", kind: "dualsense" }] },
  };
  assert.ok(runTriage(extOnlyPads).report.findings.some((f) => f.rule_id === "ANOM-PAD-06"));

  // ANOM-SENS-10: Intel handheld cold-start `rapl_baseline_pending` is legitimate and MUST NOT false-positive
  const clawRaplPending = {
    platform: { dmi: { board_name: "MS-1T41", product_name: "Claw A1M" }, physical_cores: 16 },
    sysfs_tree: {
      "class/powercap/intel-rapl:0/energy_uj": "987654321",
      "class/power_supply/BAT1/capacity": "80",
      "class/power_supply/BAT1/power_now": "12000000",
    },
    plugin_state: {
      supply: "battery",
      missing_sensors: ["apu_w"],
      errors: { apu_w: "rapl_baseline_pending" },
      power_summary: { sailing_supported: false },
    },
    bug_troubleshooting: { gamepads: [{ id: "deck:hidraw1", transport: "internal" }] },
  };
  const raplRes = runTriage(clawRaplPending);
  assert.equal(raplRes.code, 0, JSON.stringify(raplRes.report.findings));

  // Unknown DMI board check (ANOM-USB-02 + ANOM-DMI-12)
  const unknownBoard = {
    platform: { dmi: { board_name: "GPD_WIN5_PROTO", product_name: "GPD WIN 5" }, physical_cores: 12 },
    device_capabilities: { usb_devices: [] },
    plugin_state: {
      supply: "external",
      hardware_topology: {
        usb_c: { is_direct_charger: false, is_reverse_power: false, dock_present: false, displays: [], peripherals: [] },
      },
    },
    bug_troubleshooting: {
      frontend: { frontend_probe: { rendered_state: { has_telemetry: true, device_variant: "rog_ally", core_bars_count: 12 } } },
    },
  };
  const uRes = runTriage(unknownBoard);
  assert.equal(uRes.code, 1);
  const uRules = new Set(uRes.report.findings.map((f) => f.rule_id));
  assert.ok(uRules.has("ANOM-USB-02"));
  assert.ok(uRules.has("ANOM-DMI-12"));
});

test("real Rust diagnostics collector JSON feeds directly into triage-diag.py and ingest-diag-fixture.py", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "pt-real-rust-diag-"));
  try {
    const rustDiagPath = path.join(tmp, "rust_collected_bundle.json");
    const env = { ...process.env, PT_REAL_RUST_DIAG_OUT: rustDiagPath };
    if (env.POWER_RUSTC) env.RUSTC = env.POWER_RUSTC;
    execFileSync(
      "cargo",
      [
        "test",
        "--lib",
        "--locked",
        "--features",
        "fixture",
        "--manifest-path",
        path.join(ROOT, "backend-rs", "Cargo.toml"),
        "device_replay_tests::real_rust_diagnostics_collector_bundle_passes_python_triage_end_to_end",
        "--",
        "--exact",
      ],
      { cwd: ROOT, env, stdio: "pipe" },
    );
    assert.ok(existsSync(rustDiagPath), "Rust collector test must emit real diagnostic bundle JSON");
    const rustBundle = JSON.parse(readFileSync(rustDiagPath, "utf-8"));

    // Verify exact production power_summary contract produced by Rust diagnostics.rs
    assert.equal(rustBundle.plugin_state.power_summary.adapter.protocol, "PD");
    assert.equal(rustBundle.plugin_state.power_summary.estimate.status, "available");
    assert.equal(rustBundle.plugin_state.power_summary.charge_limit_supported, true);
    assert.equal(rustBundle.plugin_state.power_summary.sailing_supported, false);

    // Feed real Rust bundle into triage-diag.py
    const triageRes = spawnSync("python3", [TRIAGE, rustDiagPath, "--json", "--strict-warn"], {
      cwd: ROOT,
      encoding: "utf-8",
    });
    assert.equal(triageRes.status, 0, triageRes.stderr || triageRes.stdout);
    const parsedAudit = JSON.parse(triageRes.stdout);
    assert.equal(parsedAudit.status, "CLEAN");
    assert.equal(parsedAudit.errors_count, 0);

    // Feed real Rust bundle into ingest-diag-fixture.py with --slug rog_ally (no suffix) + --output-dir
    // Must auto-append _plugged.json!
    const outDir = path.join(tmp, "devices");
    execFileSync("python3", [INGEST, rustDiagPath, "--slug", "rog_ally", "--output-dir", outDir], {
      cwd: ROOT,
      stdio: "pipe",
    });
    const autoSuffixed = path.join(outDir, "rog_ally_plugged.json");
    assert.ok(existsSync(autoSuffixed), "Explicit --slug without supply suffix must auto-append _plugged.json");
    const promoted = JSON.parse(readFileSync(autoSuffixed, "utf-8"));
    assert.equal(promoted.expected_supply, "external");
    assert.equal(promoted.gpu_metrics.raw_source, "captured_sysfs");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("ingest-diag-fixture enforces triage ERROR gate, --dry-run, privacy denylist in dynamic keys, and relative path whitelist", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "pt-ingest-test-"));
  try {
    const srcPath = path.join(ROOT, "tests/fixtures/devices/rog_xbox_ally_x_plugged.json");
    const srcDoc = JSON.parse(readFileSync(srcPath, "utf-8"));

    // 1. Default destination is tests/fixtures/devices/<slug>_<supply>.json (verified safely via --dry-run)
    const dry = spawnSync("python3", [INGEST, srcPath, "--slug", "dry_check_ally", "--dry-run"], {
      cwd: ROOT,
      encoding: "utf-8",
    });
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /tests\/fixtures\/devices\/dry_check_ally_plugged\.json/);
    assert.ok(!existsSync(path.join(ROOT, "tests/fixtures/devices/dry_check_ally_plugged.json")));

    // 2. Bundle with triage ERROR is blocked by default unless --allow-known-anomalies is passed
    const anomalousPath = path.join(tmp, "anomalous.json");
    const anomalous = {
      ...srcDoc,
      plugin_state: {
        supply: "battery",
        power_summary: { adapter: { protocol: "PD" } }, // triggers ANOM-UCSI-05 ERROR
      },
    };
    writeFileSync(anomalousPath, JSON.stringify(anomalous));
    const blocked = spawnSync("python3", [INGEST, anomalousPath, "--output-dir", tmp, "--skip-audit"], {
      cwd: ROOT,
      encoding: "utf-8",
    });
    assert.notEqual(blocked.status, 0, "Bundle with triage ERROR must be rejected without --allow-known-anomalies");
    assert.match(blocked.stderr, /ANOM-UCSI-05/);

    const allowedOut = path.join(tmp, "allowed_anomalous.json");
    const allowed = spawnSync(
      "python3",
      [INGEST, anomalousPath, "--out", allowedOut, "--allow-known-anomalies", "--skip-audit"],
      { cwd: ROOT, encoding: "utf-8" },
    );
    assert.equal(allowed.status, 0, allowed.stderr);
    const allowedJson = JSON.parse(readFileSync(allowedOut, "utf-8"));
    assert.ok(
      allowedJson.captured_plugin_state.known_anomalies.some((a) => a.rule_id === "ANOM-UCSI-05"),
      "Allowed anomalies must be recorded in captured_plugin_state.known_anomalies",
    );

    // 3. Full PRIVACY_EXCLUDED keys (board_serial, product_uuid, credentials) & dynamic key MAC/IP/home path leaks rejected
    for (const [label, mutator, pattern] of [
      [
        "board_serial",
        (d) => { d.platform.dmi.board_serial = "SN-999"; },
        /Privacy denylist key rejected/,
      ],
      [
        "credentials",
        (d) => { d.services.credentials = "secret"; },
        /Privacy denylist key rejected/,
      ],
      [
        "MAC in dynamic sysfs key",
        (d) => { d.sysfs_tree["class/power_supply/hid-aa:bb:cc:dd:ee:ff-battery/capacity"] = "80"; },
        /Unredacted MAC address rejected/,
      ],
      [
        "IPv4 in dynamic key",
        (d) => { d.services["mqtt_192.168.1.50"] = "active"; },
        /Unredacted IPv4 address rejected/,
      ],
      [
        "Home username path",
        (d) => { d.sysfs_tree["class/hwmon/hwmon0/label"] = "/home/zachary/secret"; },
        /Unredacted \/home\/<username> path rejected/,
      ],
      [
        "Path traversal .. in sysfs_tree",
        (d) => { d.sysfs_tree["class/hwmon/../../etc/passwd"] = "root"; },
        /Path traversal or empty segment rejected/,
      ],
      [
        "Absolute path in sysfs_tree",
        (d) => { d.sysfs_tree["/sys/class/hwmon/hwmon0/name"] = "k10temp"; },
        /Absolute or malformed path rejected/,
      ],
    ]) {
      const dirty = structuredClone(srcDoc);
      mutator(dirty);
      const dirtyFile = path.join(tmp, `dirty_${label.replace(/\W+/g, "_")}.json`);
      writeFileSync(dirtyFile, JSON.stringify(dirty));
      const res = spawnSync("python3", [INGEST, dirtyFile, "--out", path.join(tmp, "never.json"), "--skip-audit"], {
        cwd: ROOT,
        encoding: "utf-8",
      });
      assert.notEqual(res.status, 0, `Expected rejection for ${label}`);
      assert.match(res.stderr, pattern, `Unexpected stderr for ${label}: ${res.stderr}`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("UpdateDiagnostics buildFrontendContext aligns 4-slot empty core_bars_count + gamepad_ids_and_models, and LAN QR share skips generateDiagnosticReport", async () => {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { language: "en-US", languages: ["en-US"], userAgent: "NodeTest" },
  });
  const { importSource } = await import("./helpers/import_source.mjs");
  const React = (await import("react")).default;

  const upd = await importSource("UpdateDiagnostics.tsx");
  const host = globalThis.__PT_HOST;
  assert.ok(host, "Decky test host must be initialized");

  // 1. Runtime proof: buildFrontendContext reports core_bars_count=4 when cores_w is empty (matching TemperaturePage 4 empty slots)
  // and populates gamepad_ids_and_models
  const ctxEmpty = upd.buildFrontendContext("en", {
    unit: "C",
    padHaptics: true,
    rightStickScroll: true,
    steamDeckStyle: "classic",
  });
  assert.equal(ctxEmpty.frontend_probe.rendered_state.core_bars_count, 4);
  assert.equal(ctxEmpty.frontend_probe.rendered_state.raw_cores_w_count, 0);
  assert.ok(Array.isArray(ctxEmpty.frontend_probe.rendered_state.gamepad_ids_and_models));

  // 2. Real mounted component behavioral proof: clicking QR share calls ONLY start_diagnostic_share (zero generate_diagnostic_report!),
  // while clicking explicit ~/Downloads/ export calls generate_diagnostic_report.
  host.calls.length = 0;
  host.rpcOverrides = {
    get_diagnostic_share_status: async () => ({ ok: true, active: false }),
    start_diagnostic_share: async (ctx) => ({
      ok: true,
      active: true,
      url: "http://192.168.1.50:39871/d/tok123",
      expires_in_sec: 600,
      filename: "power-timeline-diag-deck.json",
      size_bytes: 2048,
      summary: { device_name: "Steam Deck OLED", active_cores: 8, missing_sensors: [] },
      echo_ctx: ctx,
    }),
    stop_diagnostic_share: async () => ({ ok: true, active: false }),
    generate_diagnostic_report: async () => ({
      ok: true,
      saved_path: "/home/deck/Downloads/power-timeline-diag-deck.json",
      saved_location: "downloads",
      filename: "power-timeline-diag-deck.json",
      size_bytes: 2048,
      truncated_sections: [],
      summary: { device_name: "Steam Deck OLED", active_cores: 8, missing_sensors: [] },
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

  // Click LAN QR share when no report exists -> MUST call start_diagnostic_share directly with ZERO generate_diagnostic_report calls!
  shareBtn.props.onClick();
  await new Promise((r) => setImmediate(r));
  const methodsAfterShare = host.calls.map((c) => c.method);
  assert.deepEqual(methodsAfterShare, ["start_diagnostic_share"]);
  assert.ok(!methodsAfterShare.includes("generate_diagnostic_report"));

  // Click explicit ~/Downloads/ export -> calls generate_diagnostic_report
  exportBtn.props.onClick();
  await new Promise((r) => setImmediate(r));
  const methodsAfterExport = host.calls.map((c) => c.method);
  assert.deepEqual(methodsAfterExport, ["start_diagnostic_share", "generate_diagnostic_report"]);
  delete host.rpcOverrides;
});
