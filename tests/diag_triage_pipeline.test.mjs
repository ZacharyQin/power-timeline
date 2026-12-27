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
      gamepads: [{ id: "deck:hidraw7", transport: "internal", kind: "handheld_pc", handheld_model: "rog_xbox_ally_x" }],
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
    bug_troubleshooting: { gamepads: [{ id: "deck:hidraw0", transport: "internal", kind: "steam_deck", handheld_model: "steam_deck" }] },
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
    bug_troubleshooting: { gamepads: [{ id: "deck:hidraw1", transport: "internal", kind: "handheld_pc", handheld_model: "msi_claw_a1m" }] },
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
    assert.equal(
      rustBundle.sysfs_tree["class/drm/card0/device/gpu_metrics.raw_source"],
      "synthetic_v3",
      "Replaying synthetic_v3 fixture through Rust collector must preserve synthetic_v3 provenance",
    );
    assert.equal(
      promoted.gpu_metrics.raw_source,
      "synthetic_v3",
      "Re-ingesting bundle replayed from synthetic_v3 fixture must preserve synthetic_v3 provenance",
    );

    // P1-5b: Bundle with raw_b64 but missing raw_source MUST be marked "unknown" (never assumed "captured_sysfs"!)
    const unknownSrcDoc = structuredClone(rustBundle);
    delete unknownSrcDoc.gpu_metrics;
    delete unknownSrcDoc.sysfs_tree["class/drm/card0/device/gpu_metrics.raw_source"];
    const unknownIn = path.join(tmp, "unknown_raw_source_in.json");
    const unknownOut = path.join(tmp, "unknown_raw_source_out.json");
    writeFileSync(unknownIn, JSON.stringify(unknownSrcDoc));
    execFileSync("python3", [INGEST, unknownIn, "--out", unknownOut, "--skip-audit"], { cwd: ROOT, stdio: "pipe" });
    const unknownPromoted = JSON.parse(readFileSync(unknownOut, "utf-8"));
    assert.equal(unknownPromoted.gpu_metrics.raw_source, "unknown");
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

test("triage-diag catches all 5 Astra P1-7 counterexamples (empty cores_w without decoded, zero mask, thermal truncation, wrong internal pad kind/null model, discharge estimate leak)", () => {
  // 1. 8 physical cores, power_flow.cores_w = [], NO gpu_metrics.decoded -> MUST report ANOM-APU-03 ERROR
  const emptyCoresNoDecoded = {
    platform: { dmi: { board_name: "RC73XA", product_name: "ROG Xbox Ally X RC73XA" }, physical_cores: 8 },
    sysfs_tree: {},
    plugin_state: {
      supply: "battery",
      battery_state: "Discharging",
      missing_sensors: [],
      power_summary: { sailing_supported: false, power_flow: { cores_w: [] } },
    },
    bug_troubleshooting: {
      gamepads: [{ id: "deck:hidraw7", transport: "internal", kind: "handheld_pc", handheld_model: "rog_xbox_ally_x" }],
    },
  };
  const r1 = runTriage(emptyCoresNoDecoded);
  assert.equal(r1.code, 1);
  assert.ok(r1.report.findings.some((f) => f.rule_id === "ANOM-APU-03" && f.severity === "ERROR"));

  // 2. 8 physical cores, power_flow.cores_w = [], observed mask = 0x0000 -> MUST report ANOM-APU-03 ERROR
  const emptyCoresZeroMask = structuredClone(emptyCoresNoDecoded);
  emptyCoresZeroMask.sysfs_tree["class/drm/card0/device/gpu_metrics.decoded"] =
    "apu_w=0.000 cpu_w=0.000 gpu_w=0.000 soc_w=null active_cores=0 v3_nonzero_mask=0x0000 v3_observed_nonzero_mask=0x0000 cores_w=[]";
  const r2 = runTriage(emptyCoresZeroMask);
  assert.equal(r2.code, 1);
  assert.ok(r2.report.findings.some((f) => f.rule_id === "ANOM-APU-03" && f.severity === "ERROR"));

  // 3. 61 thermal zones -> sysfs_truncated=true, truncated_categories=["thermal"] -> MUST report ANOM-TRUNC-00 (INSUFFICIENT_EVIDENCE, exit 1)
  const thermalTrunc = {
    plugin_version: "0.7.0-rc.3",
    truncated_sections: [],
    sysfs_truncated: true,
    truncated_categories: ["thermal"],
    platform: { dmi: { board_name: "Galileo", product_name: "Galileo" }, physical_cores: 4 },
    plugin_state: { supply: "battery", missing_sensors: [] },
    bug_troubleshooting: {
      gamepads: [{ id: "deck:hidraw0", transport: "internal", kind: "steam_deck", handheld_model: "steam_deck" }],
    },
  };
  const r3 = runTriage(thermalTrunc);
  assert.equal(r3.code, 1);
  assert.equal(r3.report.status, "INSUFFICIENT_EVIDENCE");
  assert.equal(r3.report.clean, false);
  assert.ok(r3.report.findings.some((f) => f.rule_id === "ANOM-TRUNC-00" && f.severity === "ERROR"));

  // 4. RC73XA with internal record kind="dualsense", handheld_model=null + external gamepad -> MUST report ANOM-PAD-06 ERROR
  const wrongInternalKind = {
    platform: { dmi: { board_name: "RC73XA", product_name: "ROG Xbox Ally X RC73XA" }, physical_cores: 8 },
    plugin_state: {
      supply: "battery",
      battery_state: "Discharging",
      missing_sensors: [],
      power_summary: { sailing_supported: false, power_flow: { cores_w: [0, 0, 0, 0, 0, 0, 0, 0] } },
    },
    bug_troubleshooting: {
      gamepads: [
        { id: "evdev:event5", transport: "internal", kind: "dualsense", handheld_model: null },
        { id: "bt:<mac>", transport: "bluetooth", kind: "xbox", handheld_model: null },
      ],
    },
  };
  const r4 = runTriage(wrongInternalKind);
  assert.equal(r4.code, 1);
  assert.ok(r4.report.findings.some((f) => f.rule_id === "ANOM-PAD-06" && f.severity === "ERROR"));

  // 5. Discharge state still carrying estimate.status="available", seconds=1800 -> MUST report ANOM-UCSI-05 ERROR
  const staleDischargeEstimate = {
    platform: { dmi: { board_name: "RC73XA", product_name: "ROG Xbox Ally X RC73XA" }, physical_cores: 8 },
    plugin_state: {
      supply: "battery",
      battery_state: "Discharging",
      missing_sensors: [],
      power_summary: {
        sailing_supported: false,
        adapter: { voltage_v: null, current_a: null, limit_w: null },
        estimate: { status: "available", seconds: 1800, source: "upower" },
        power_flow: { cores_w: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5] },
      },
    },
    bug_troubleshooting: {
      gamepads: [{ id: "deck:hidraw7", transport: "internal", kind: "handheld_pc", handheld_model: "rog_xbox_ally_x" }],
    },
  };
  const r5 = runTriage(staleDischargeEstimate);
  assert.equal(r5.code, 1);
  assert.ok(r5.report.findings.some((f) => f.rule_id === "ANOM-UCSI-05" && f.severity === "ERROR"));
});

test("ingest-diag-fixture enforces P0-2 UPower/battery_paths whitelists and P1-11 console_external supply suffixes + IPv4/IPv6 dynamic keys", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "pt-ingest-p02-p111-"));
  try {
    const pluggedSrc = JSON.parse(
      readFileSync(path.join(ROOT, "tests/fixtures/devices/rog_xbox_ally_x_plugged.json"), "utf-8"),
    );
    const unpluggedSrc = JSON.parse(
      readFileSync(path.join(ROOT, "tests/fixtures/devices/rog_xbox_ally_x_unplugged.json"), "utf-8"),
    );

    // P1-11a: `--slug console_external` MUST NOT treat `_external` as a valid supply suffix;
    // external vs battery bundles produce distinct non-colliding filenames!
    const plugFile = path.join(tmp, "in_plug.json");
    const unplFile = path.join(tmp, "in_unpl.json");
    writeFileSync(plugFile, JSON.stringify(pluggedSrc));
    writeFileSync(unplFile, JSON.stringify(unpluggedSrc));
    const outDir = path.join(tmp, "out_devices");
    execFileSync("python3", [INGEST, plugFile, "--slug", "console_external", "--output-dir", outDir, "--skip-audit"], {
      cwd: ROOT,
    });
    execFileSync("python3", [INGEST, unplFile, "--slug", "console_external", "--output-dir", outDir, "--skip-audit"], {
      cwd: ROOT,
    });
    assert.ok(existsSync(path.join(outDir, "console_external_plugged.json")));
    assert.ok(existsSync(path.join(outDir, "console_external_unplugged.json")));

    // P0-2 + P1-11b: Positive check with legitimate ACPI battery_paths, UPower tokens, PCI BDF, and redacted <ip>
    const validPositive = structuredClone(pluggedSrc);
    validPositive.device_capabilities.battery_paths = {
      BAT0: { device_path: "LNXSYSTM:00/LNXSYBUS:00/PNP0A08:00/PNP0C0A:00", acpi_node: "PNP0C0A:00" },
    };
    validPositive.services = { ha_mqtt: "<ip>:1883", pci_xhci: "0000:04:00.3" };
    const validPosFile = path.join(tmp, "valid_pos.json");
    writeFileSync(validPosFile, JSON.stringify(validPositive));
    const posRes = spawnSync("python3", [INGEST, validPosFile, "--dry-run", "--skip-audit"], {
      cwd: ROOT,
      encoding: "utf-8",
    });
    assert.equal(posRes.status, 0, posRes.stderr);

    // P0-2 + P1-11c: Reject UPower traversal, battery_paths arbitrary prefix, dot-prefixed IPv4, and IPv6 dynamic keys!
    for (const [label, mutator, expectedErr] of [
      [
        "UPower battery_../BAT0 traversal",
        (d) => { d.dbus_probes.upower.devices.push("battery_../BAT0"); },
        /Unsafe device node identifier rejected/,
      ],
      [
        "UPower battery_.. bare parent traversal",
        (d) => { d.dbus_probes.upower.devices.push("battery_.."); },
        /Unsafe device node identifier rejected/,
      ],
      [
        "UPower NativePath override traversal",
        (d) => { d.dbus_probes.upower.properties = { battery_BAT0: { NativePath: "../BAT0" } }; },
        /Unsafe device node identifier rejected/,
      ],
      [
        "battery_paths non-sysfs etc/example",
        (d) => { d.device_capabilities.battery_paths = { BAT0: { device_path: "etc/example" } }; },
        /outside whitelisted sysfs prefixes/,
      ],
      [
        "dot-separated IPv4 dynamic key mqtt.192.0.2.5",
        (d) => { d.services = { "mqtt.192.0.2.5": "active" }; },
        /Unredacted IPv4 address rejected/,
      ],
      [
        "bracketed IPv6 dynamic key mqtt_[2001:db8::1]",
        (d) => { d.services = { "mqtt_[2001:db8::1]": "active" }; },
        /Unredacted IPv6 address rejected/,
      ],
      [
        "link-local IPv6 value fe80::1%wlan0",
        (d) => { d.services = { endpoint: "fe80::1%wlan0" }; },
        /Unredacted IPv6 address rejected/,
      ],
    ]) {
      const bad = structuredClone(pluggedSrc);
      mutator(bad);
      const badFile = path.join(tmp, `bad_${label.replace(/\W+/g, "_")}.json`);
      writeFileSync(badFile, JSON.stringify(bad));
      const res = spawnSync("python3", [INGEST, badFile, "--dry-run", "--skip-audit"], {
        cwd: ROOT,
        encoding: "utf-8",
      });
      assert.notEqual(res.status, 0, `Expected non-zero exit for ${label}`);
      assert.match(res.stderr, expectedErr, `Unexpected stderr for ${label}: ${res.stderr}`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});


test("triage-diag P1-5 enforces >16 physical_cores exact slot parity and rejects missing/partial internal gamepad identity", () => {
  // 1. 20 physical cores (no gpu_metrics.decoded): 20 slots -> CLEAN, 16 slots -> ANOM-APU-03 ERROR
  const base20 = {
    platform: {
      dmi: { sys_vendor: "CustomPC", board_name: "Z790_WORKSTATION", product_name: "Desktop 20C" },
      physical_cores: 20,
    },
    sysfs_tree: {},
    plugin_state: {
      supply: "battery",
      battery_state: "Discharging",
      missing_sensors: [],
      power_summary: {
        sailing_supported: false,
        power_flow: { cores_w: Array.from({ length: 20 }, () => null) },
      },
    },
    bug_troubleshooting: {},
  };
  const clean20 = runTriage(base20);
  assert.ok(
    !clean20.report.findings.some((f) => f.rule_id === "ANOM-APU-03"),
    `20-core report with 20 cores_w slots must pass ANOM-APU-03: ${JSON.stringify(clean20.report.findings)}`,
  );

  const clamped16On20 = structuredClone(base20);
  clamped16On20.plugin_state.power_summary.power_flow.cores_w = Array.from({ length: 16 }, () => null);
  const bad16On20 = runTriage(clamped16On20);
  assert.equal(bad16On20.code, 1);
  assert.ok(
    bad16On20.report.findings.some((f) => f.rule_id === "ANOM-APU-03" && f.severity === "ERROR"),
    "20-core report with 16 cores_w slots MUST fail ANOM-APU-03",
  );

  // 2. Known handheld (RC73XA) internal gamepad identity matrix:
  //    a) both kind & handheld_model missing (with Bluetooth pad present) -> ANOM-PAD-06 ERROR
  //    b) only kind missing -> ANOM-PAD-06 ERROR
  //    c) only handheld_model missing / null -> ANOM-PAD-06 ERROR
  //    d) wrong handheld_model -> ANOM-PAD-06 ERROR
  //    e) valid kind + handheld_model coexisting with external Bluetooth pad -> CLEAN!
  const rc73Base = {
    platform: { dmi: { board_name: "RC73XA", product_name: "ROG Xbox Ally X RC73XA" }, physical_cores: 8 },
    plugin_state: {
      supply: "battery",
      battery_state: "Discharging",
      missing_sensors: [],
      power_summary: {
        sailing_supported: false,
        power_flow: { cores_w: [0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6] },
      },
    },
    bug_troubleshooting: { gamepads: [] },
  };

  for (const [caseName, pads] of [
    [
      "both kind and handheld_model missing alongside Bluetooth pad",
      [
        { id: "evdev:event2", transport: "internal" },
        { transport: "bluetooth", kind: "dualsense" },
      ],
    ],
    [
      "only kind missing",
      [{ id: "deck:hidraw7", transport: "internal", handheld_model: "rog_xbox_ally_x" }],
    ],
    [
      "only handheld_model missing",
      [{ id: "deck:hidraw7", transport: "internal", kind: "handheld_pc" }],
    ],
    [
      "handheld_model null",
      [{ id: "deck:hidraw7", transport: "internal", kind: "handheld_pc", handheld_model: null }],
    ],
    [
      "wrong handheld_model",
      [{ id: "deck:hidraw7", transport: "internal", kind: "handheld_pc", handheld_model: "rog_ally" }],
    ],
  ]) {
    const doc = structuredClone(rc73Base);
    doc.bug_troubleshooting.gamepads = pads;
    const res = runTriage(doc);
    assert.equal(res.code, 1, `Expected exit 1 for ${caseName}`);
    assert.ok(
      res.report.findings.some((f) => f.rule_id === "ANOM-PAD-06" && f.severity === "ERROR"),
      `Expected ANOM-PAD-06 ERROR for ${caseName}, got ${JSON.stringify(res.report.findings)}`,
    );
  }

  const validWithExternal = structuredClone(rc73Base);
  validWithExternal.bug_troubleshooting.gamepads = [
    { id: "deck:hidraw7", transport: "internal", kind: "handheld_pc", handheld_model: "rog_xbox_ally_x" },
    { id: "bt:<mac>", transport: "bluetooth", kind: "dualsense", handheld_model: null },
  ];
  const okWithExt = runTriage(validWithExternal);
  assert.equal(okWithExt.code, 0, JSON.stringify(okWithExt.report.findings));
  assert.equal(okWithExt.report.clean, true);
});

test("ingest-diag-fixture P1-8 & P1-9 catches dot-suffixed/colon-prefixed IPv6, allows multi-hop USB nodes, enforces battery_paths parity, and writes zero file on rejection", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "pt-ingest-p18-p19-"));
  try {
    const baseDoc = JSON.parse(
      readFileSync(path.join(ROOT, "tests/fixtures/devices/rog_xbox_ally_x_plugged.json"), "utf-8"),
    );

    // 1. Positive: legitimate 4-hop USB node `1-1.2.3.4` in usb_devices, sysfs_tree, and usb_c.peripherals,
    // plus pci0000:00/... battery_paths with null acpi_node, and Rust/C++ `::` log tokens (`std::io::Error`)
    const validUsbAndPci = structuredClone(baseDoc);
    validUsbAndPci.device_capabilities.usb_devices.push({
      node: "1-1.2.3.4",
      busnum: 1,
      pci_controller: "0000:c4:00.3",
      vid: "0bda",
      pid: "5411",
      device_class: "09",
      removable: "removable",
      is_internal_fixed: false,
      product: "USB3 4-Tier Hub",
    });
    validUsbAndPci.sysfs_tree["bus/usb/devices/1-1.2.3.4/idVendor"] = "0bda";
    validUsbAndPci.sysfs_tree["bus/usb/devices/1-1.2.3.4/removable"] = "removable";
    validUsbAndPci.device_capabilities.battery_paths = {
      BAT0: { device_path: "pci0000:00/0000:00:14.3/PNP0C0A:00", acpi_node: "PNP0C0A:00" },
      BAT1: { device_path: null, acpi_node: null },
    };
    validUsbAndPci.plugin_state = {
      supply: "external",
      battery_state: "Charging",
      errors: { note: "std::io::Error::other" },
      hardware_topology: {
        usb_c: {
          is_direct_charger: false,
          is_reverse_power: false,
          peripherals: [{ usb_path: "1-1.2.3.4", vid: "0bda", pid: "5411" }],
          displays: [],
        },
      },
    };
    const posIn = path.join(tmp, "valid_usb_in.json");
    const posOut = path.join(tmp, "valid_usb_out.json");
    writeFileSync(posIn, JSON.stringify(validUsbAndPci));
    const posRun = spawnSync("python3", [INGEST, posIn, "--out", posOut, "--skip-audit"], {
      cwd: ROOT,
      encoding: "utf-8",
    });
    assert.equal(posRun.status, 0, posRun.stderr);
    assert.ok(existsSync(posOut));
    const savedPos = JSON.parse(readFileSync(posOut, "utf-8"));
    assert.ok(savedPos.device_capabilities.usb_devices.some((u) => u.node === "1-1.2.3.4"));
    assert.equal(savedPos.sysfs_tree["bus/usb/devices/1-1.2.3.4/idVendor"], "0bda");

    // 2. Rejections: EVERY rejected run uses a real `--out` target path and MUST NOT leave any output file!
    for (const [idx, [label, mutator, errRe]] of [
      [
        "dot-wrapped IPv6 dynamic key mqtt.2001:db8::1.service",
        (d) => { d.services = { "mqtt.2001:db8::1.service": "active" }; },
        /Unredacted IPv6 address rejected/,
      ],
      [
        "colon-prefixed IPv6 string value endpoint:2001:db8::1",
        (d) => { d.services = { broker: "endpoint:2001:db8::1" }; },
        /Unredacted IPv6 address rejected/,
      ],
      [
        "dot-suffixed IPv6 string value 2001:db8::1.",
        (d) => { d.services = { broker: "2001:db8::1." }; },
        /Unredacted IPv6 address rejected/,
      ],
      [
        "hex-suffixed label before IPv6 nodea:2001:db8::1",
        (d) => { d.services = { broker: "nodea:2001:db8::1" }; },
        /Unredacted IPv6 address rejected/,
      ],
      [
        "IPv4 disguised inside non-USB field services.vpn-1-1.2.3.4",
        (d) => { d.services = { "vpn-1-1.2.3.4": "active" }; },
        /Unredacted IPv4 address rejected/,
      ],
      [
        "IPv4 disguised as out-of-range USB port 1-192.168.1.5",
        (d) => { d.device_capabilities.usb_devices[0].node = "1-192.168.1.5"; },
        /Unredacted IPv4 address rejected/,
      ],
      [
        "empty battery_paths device_path string",
        (d) => { d.device_capabilities.battery_paths = { BAT1: { device_path: "" } }; },
        /Absolute or malformed path rejected/,
      ],
      [
        "unbounded pci prefix pci-not-a-bus/example in battery_paths",
        (d) => { d.device_capabilities.battery_paths = { BAT1: { device_path: "pci-not-a-bus/example" } }; },
        /outside whitelisted sysfs prefixes/,
      ],
      [
        "unbounded ACPI prefix ACPI-not-hid/example in battery_paths",
        (d) => { d.device_capabilities.battery_paths = { BAT1: { device_path: "ACPI-not-hid/example" } }; },
        /outside whitelisted sysfs prefixes/,
      ],
    ].entries()) {
      const badDoc = structuredClone(baseDoc);
      mutator(badDoc);
      const inFile = path.join(tmp, `reject_in_${idx}.json`);
      const outFile = path.join(tmp, `reject_out_${idx}.json`);
      writeFileSync(inFile, JSON.stringify(badDoc));
      const res = spawnSync("python3", [INGEST, inFile, "--out", outFile, "--skip-audit"], {
        cwd: ROOT,
        encoding: "utf-8",
      });
      assert.notEqual(res.status, 0, `Expected non-zero exit for ${label}`);
      assert.match(res.stderr, errRe, `Unexpected stderr for ${label}: ${res.stderr}`);
      assert.equal(existsSync(outFile), false, `Rejected fixture MUST NOT write target file for ${label}`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});


test("R4 closures: full/compressed/bracketed/labelled IPv6 rejection in keys & values, cross-frame GPU raw_source isolation, unparseable InputPlumber map gate, and derived/peripheral/map path whitelists", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "pt-r4-pipeline-"));
  try {
    const baseDoc = JSON.parse(
      readFileSync(path.join(ROOT, "tests/fixtures/devices/rog_xbox_ally_x_plugged.json"), "utf-8"),
    );

    // 1. P0-2: 5 distinct full 8-group IPv6 addresses + compressed/bracketed/dot-wrapped/label-prefixed forms
    // in BOTH dynamic keys AND string values -> 100% rejected with non-zero exit & zero output file!
    const fullIpv6List = [
      "2001:0db8:0000:0000:0000:0000:0000:0001",
      "fe80:0000:0000:0000:0202:b3ff:fe1e:8329",
      "fd12:3456:789a:0001:0002:0003:0004:0005",
      "2001:0db8:85a3:0000:0000:8a2e:0370:7334",
      "2606:4700:4700:0000:0000:0000:0000:1111",
    ];
    let caseCounter = 0;
    const assertIngestRejected = (label, mutator, errRe) => {
      caseCounter += 1;
      const bad = structuredClone(baseDoc);
      mutator(bad);
      const inFile = path.join(tmp, `r4_bad_in_${caseCounter}.json`);
      const outFile = path.join(tmp, `r4_bad_out_${caseCounter}.json`);
      writeFileSync(inFile, JSON.stringify(bad));
      const res = spawnSync("python3", [INGEST, inFile, "--out", outFile, "--skip-audit"], {
        cwd: ROOT,
        encoding: "utf-8",
      });
      assert.notEqual(res.status, 0, `Expected non-zero exit for ${label}, stdout=${res.stdout}`);
      assert.match(res.stderr, errRe, `Unexpected stderr for ${label}: ${res.stderr}`);
      assert.equal(existsSync(outFile), false, `Rejected input MUST NOT create output file for ${label}`);
    };

    for (const ip of fullIpv6List) {
      assertIngestRejected(
        `full IPv6 dynamic key ${ip}`,
        (d) => { d.services = { [`mqtt.${ip}.service`]: "active" }; },
        /Unredacted IPv6 address rejected/,
      );
      assertIngestRejected(
        `full IPv6 labelled value endpoint:${ip}`,
        (d) => { d.services = { broker: `endpoint:${ip}` }; },
        /Unredacted IPv6 address rejected/,
      );
      assertIngestRejected(
        `bracketed full IPv6 value [${ip}]`,
        (d) => { d.services = { broker: `[${ip}]:8883` }; },
        /Unredacted IPv6 address rejected/,
      );
    }
    assertIngestRejected(
      "hex-ending label before full IPv6 nodef:2001:0db8:0000:0000:0000:0000:0000:0001",
      (d) => { d.services = { broker: "nodef:2001:0db8:0000:0000:0000:0000:0000:0001" }; },
      /Unredacted IPv6 address rejected/,
    );

    // Legitimate HID ID, PCI BDF, and multi-tier USB node still pass cleanly!
    const validHw = structuredClone(baseDoc);
    validHw.services = {
      hid_ctrl: "0003:0B05:1B4C.0007",
      pci_ctrl: "0000:04:00.3",
      redacted_endpoint: "endpoint:<ip>",
    };
    validHw.device_capabilities.usb_devices.push({
      node: "1-1.2.3.4",
      busnum: 1,
      pci_controller: "0000:04:00.3",
      vid: "0bda",
      pid: "5411",
      device_class: "09",
      removable: "removable",
      is_internal_fixed: false,
      product: "USB3 Hub",
    });
    const validHwIn = path.join(tmp, "r4_valid_hw_in.json");
    const validHwOut = path.join(tmp, "r4_valid_hw_out.json");
    writeFileSync(validHwIn, JSON.stringify(validHw));
    const okHw = spawnSync("python3", [INGEST, validHwIn, "--out", validHwOut, "--skip-audit"], {
      cwd: ROOT,
      encoding: "utf-8",
    });
    assert.equal(okHw.status, 0, okHw.stderr);
    assert.equal(existsSync(validHwOut), true);

    // 2. P1-8: Reject all 3 Astra path counterexamples + derived `.raw_b64` variants
    assertIngestRejected(
      "captured_plugin_state.usb_c.peripherals[].usb_path traversal",
      (d) => {
        delete d.plugin_state;
        d.captured_plugin_state = {
          supply: "external",
          usb_c: { peripherals: [{ usb_path: "../../not-a-node" }], displays: [] },
        };
      },
      /Unsafe device node identifier rejected|Invalid USB port topology identifier rejected/,
    );
    assertIngestRejected(
      "plugin_state.hardware_topology.usb_c.peripherals[].usb_path traversal",
      (d) => {
        d.plugin_state = {
          supply: "external",
          hardware_topology: { usb_c: { peripherals: [{ usb_path: "../../not-a-node" }], displays: [] } },
        };
      },
      /Unsafe device node identifier rejected|Invalid USB port topology identifier rejected/,
    );
    assertIngestRejected(
      "inputplumber_maps[].file absolute path /var/log/unknown.yaml",
      (d) => {
        d.device_capabilities.input_and_imu.inputplumber_maps = [
          { file: "/var/log/unknown.yaml", has_guide_x_chord: false, active_chords: [] },
        ];
      },
      /Unsafe device node identifier rejected/,
    );
    for (const badKey of [
      "class/drm/card0/device/.raw_b64",
      "class/drm/card0/device/..raw_b64",
      "class/drm/card0/device/...raw_b64",
    ]) {
      assertIngestRejected(
        `derived sysfs raw_b64 path ${badKey}`,
        (d) => { d.sysfs_tree[badKey] = "YQ=="; },
        /Path traversal or empty segment rejected/,
      );
    }

    // 3. P1-4A: Unlabelled top-level raw_b64 + different sysfs raw_b64 tagged `captured_sysfs` MUST NEVER inherit `captured_sysfs`!
    const crossFrame = structuredClone(baseDoc);
    const allyBytes = Buffer.from(crossFrame.gpu_metrics.raw_b64, "base64");
    const otherBytes = Buffer.from(allyBytes);
    otherBytes.writeUInt32LE(27123, 120);
    crossFrame.gpu_metrics = { raw_b64: allyBytes.toString("base64") }; // no raw_source!
    crossFrame.sysfs_tree["class/drm/card0/device/gpu_metrics.raw_b64"] = otherBytes.toString("base64");
    crossFrame.sysfs_tree["class/drm/card0/device/gpu_metrics.raw_source"] = "captured_sysfs";
    const cfIn = path.join(tmp, "cf_in.json");
    const cfOut = path.join(tmp, "cf_out.json");
    writeFileSync(cfIn, JSON.stringify(crossFrame));
    const cfRes = spawnSync("python3", [INGEST, cfIn, "--out", cfOut, "--skip-audit"], {
      cwd: ROOT,
      encoding: "utf-8",
    });
    assert.equal(cfRes.status, 0, cfRes.stderr);
    const cfSaved = JSON.parse(readFileSync(cfOut, "utf-8"));
    assert.equal(cfSaved.gpu_metrics.raw_b64, allyBytes.toString("base64"));
    assert.equal(
      cfSaved.gpu_metrics.raw_source,
      "unknown",
      "Top-level unlabelled raw_b64 must stay `unknown` when sysfs carries different raw_b64 bytes",
    );
    assert.equal(cfSaved.sysfs_tree["class/drm/card0/device/gpu_metrics.raw_source"], "captured_sysfs");

    // 4. P1-7: triage-diag refuses to certify CLEAN when an active InputPlumber capability map failed parsing
    const unparsedMapBundle = {
      platform: { dmi: { board_name: "RC73XA", product_name: "ROG Xbox Ally X RC73XA" }, physical_cores: 8 },
      sysfs_tree: {},
      device_capabilities: {
        input_and_imu: {
          inputplumber_maps: [
            {
              file: "ally_broken.yaml",
              has_guide_x_chord: null,
              parse_error: "Unclosed quote, brace, or bracket in YAML",
              active_chords: [],
            },
          ],
        },
      },
      plugin_state: {
        supply: "battery",
        battery_state: "Discharging",
        missing_sensors: [],
        power_summary: {
          sailing_supported: false,
          power_flow: { cores_w: [0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6] },
        },
      },
      bug_troubleshooting: {
        gamepads: [{ id: "deck:hidraw7", transport: "internal", kind: "handheld_pc", handheld_model: "rog_xbox_ally_x" }],
      },
    };
    const triUnparsed = runTriage(unparsedMapBundle);
    assert.equal(triUnparsed.code, 1);
    assert.ok(
      triUnparsed.report.findings.some((f) => f.rule_id === "ANOM-HID-04" && f.severity === "ERROR"),
      `Expected ANOM-HID-04 ERROR for unparseable capability map, got ${JSON.stringify(triUnparsed.report.findings)}`,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});


test("R5 closures: BlueZ & dotted MAC ingest rejection, file/dir & >255B path segment collision rejection, DMI _plugged default naming non-overwrite, and PWM capability truncation gate", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "pt-r5-pipeline-"));
  try {
    const baseDoc = JSON.parse(
      readFileSync(path.join(ROOT, "tests/fixtures/devices/rog_xbox_ally_x_plugged.json"), "utf-8"),
    );

    let seq = 0;
    const assertIngestFails = (label, mutator, errRe) => {
      seq += 1;
      const bad = structuredClone(baseDoc);
      mutator(bad);
      const inFile = path.join(tmp, `r5_bad_in_${seq}.json`);
      const outFile = path.join(tmp, `r5_bad_out_${seq}.json`);
      writeFileSync(inFile, JSON.stringify(bad));
      const res = spawnSync("python3", [INGEST, inFile, "--out", outFile, "--skip-audit"], {
        cwd: ROOT,
        encoding: "utf-8",
      });
      assert.notEqual(res.status, 0, `Expected non-zero exit for ${label}, stdout=${res.stdout}`);
      assert.match(res.stderr, errRe, `Unexpected stderr for ${label}: ${res.stderr}`);
      assert.equal(existsSync(outFile), false, `Rejected bundle MUST NOT create output file for ${label}`);
    };

    // 1. P0-1: BlueZ `dev_AA_BB_CC_DD_EE_FF`, compact BlueZ `dev_112233445566`, and dotted `mqtt.aabb.ccdd.eeff.service`
    for (const [label, sample] of [
      ["BlueZ underscore MAC path", "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF"],
      ["Dotted 4-hex MAC service", "mqtt.aabb.ccdd.eeff.service"],
      ["Compact BlueZ dev_12hex MAC", "/org/bluez/hci0/dev_a1b2c3d4e5f6"],
    ]) {
      assertIngestFails(
        `${label} in value`,
        (d) => { d.services = { bt_probe: sample }; },
        /Unredacted MAC address rejected/,
      );
      assertIngestFails(
        `${label} in dynamic key`,
        (d) => { d.services = { [sample]: "active" }; },
        /Unredacted MAC address rejected/,
      );
    }

    // 2. P1-9: File/directory target collisions and >255-byte segments MUST be rejected by ingest with zero output file!
    assertIngestFails(
      "plain file/dir collision vendor + vendor/value",
      (d) => {
        d.sysfs_tree["class/drm/card0/device/vendor"] = "0x1002";
        d.sysfs_tree["class/drm/card0/device/vendor/value"] = "1";
      },
      /File\/directory path collision/,
    );
    assertIngestFails(
      "derived raw_b64 file/dir collision vendor + vendor/value.raw_b64",
      (d) => {
        d.sysfs_tree["class/drm/card0/device/vendor"] = "0x1002";
        d.sysfs_tree["class/drm/card0/device/vendor/value.raw_b64"] = "YQ==";
      },
      /File\/directory path collision/,
    );
    assertIngestFails(
      "256-byte single path segment",
      (d) => {
        d.sysfs_tree[`class/drm/card0/device/${"a".repeat(256)}`] = "1";
      },
      /255-byte filesystem limit/,
    );
    assertIngestFails(
      "246-byte .raw_b64 stem whose derived .raw_source exceeds 255 bytes",
      (d) => {
        d.sysfs_tree[`class/drm/card0/device/${"b".repeat(246)}.raw_b64`] = "YQ==";
      },
      /255-byte filesystem limit/,
    );

    // 3. P1-11: DMI board_name ending in `_plugged` written for external AND battery into same `--output-dir`
    // MUST produce TWO distinct files (`*_plugged_plugged.json` and `*_plugged_unplugged.json`) without overwriting!
    const outDir = path.join(tmp, "dmi_supply_dir");
    const extDoc = structuredClone(baseDoc);
    extDoc.platform.dmi = { sys_vendor: "ASUSTeK", board_name: "Custom_Handheld_plugged", product_name: "Custom_Handheld_plugged" };
    extDoc.plugin_state = { supply: "external", battery_state: "Charging" };
    extDoc.expected_supply = "external";

    const batDoc = structuredClone(baseDoc);
    batDoc.platform.dmi = { sys_vendor: "ASUSTeK", board_name: "Custom_Handheld_plugged", product_name: "Custom_Handheld_plugged" };
    batDoc.plugin_state = { supply: "battery", battery_state: "Discharging" };
    batDoc.expected_supply = "battery";

    const extIn = path.join(tmp, "dmi_ext_in.json");
    const batIn = path.join(tmp, "dmi_bat_in.json");
    writeFileSync(extIn, JSON.stringify(extDoc));
    writeFileSync(batIn, JSON.stringify(batDoc));

    const rExt = spawnSync("python3", [INGEST, extIn, "--output-dir", outDir, "--skip-audit"], { cwd: ROOT, encoding: "utf-8" });
    assert.equal(rExt.status, 0, rExt.stderr);
    const rBat = spawnSync("python3", [INGEST, batIn, "--output-dir", outDir, "--skip-audit"], { cwd: ROOT, encoding: "utf-8" });
    assert.equal(rBat.status, 0, rBat.stderr);

    const extOutPath = path.join(outDir, "asustek_custom_handheld_plugged_plugged.json");
    const batOutPath = path.join(outDir, "asustek_custom_handheld_plugged_unplugged.json");
    assert.equal(existsSync(extOutPath), true, "External DMI bundle must be retained");
    assert.equal(existsSync(batOutPath), true, "Battery DMI bundle must be saved separately");
    assert.equal(JSON.parse(readFileSync(extOutPath, "utf-8")).expected_supply, "external");
    assert.equal(JSON.parse(readFileSync(batOutPath, "utf-8")).expected_supply, "battery");

    // 4. P1-10: Truncated `device_capabilities` / `writable_nodes` MUST trigger ANOM-TRUNC-00 (INSUFFICIENT_EVIDENCE, exit 1)
    const pwmTruncBundle = {
      truncated_sections: ["device_capabilities"],
      truncated_categories: [],
      sysfs_truncated: false,
      platform: { dmi: { board_name: "RC73XA", product_name: "ROG Xbox Ally X RC73XA" }, physical_cores: 8 },
      sysfs_tree: {},
      device_capabilities: { writable_nodes: {} },
      plugin_state: {
        supply: "battery",
        battery_state: "Discharging",
        missing_sensors: [],
        power_summary: { sailing_supported: false, power_flow: { cores_w: [0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6] } },
      },
      bug_troubleshooting: {
        gamepads: [{ id: "deck:hidraw7", transport: "internal", kind: "handheld_pc", handheld_model: "rog_xbox_ally_x" }],
      },
    };
    const triPwm = runTriage(pwmTruncBundle);
    assert.equal(triPwm.code, 1);
    assert.equal(triPwm.report.insufficient_evidence, true);
    assert.ok(triPwm.report.findings.some((f) => f.rule_id === "ANOM-TRUNC-00" && f.severity === "ERROR"));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
