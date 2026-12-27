import http from "node:http";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    return { code: res.status, report: JSON.parse(res.stdout) };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

test("triage-diag passes clean existing device fixtures and C6 core-parking dips with zero false positives", () => {
  const rc73Plugged = JSON.parse(
    readFileSync(path.join(ROOT, "tests/fixtures/devices/rog_xbox_ally_x_plugged.json"), "utf-8"),
  );
  // Simulate C6 core-parking dip on 2 of 8 physical cores while union mask records 8 active slots
  const cleanLive = {
    ...rc73Plugged,
    plugin_version: "0.7.0-rc.3",
    sysfs_tree: {
      ...rc73Plugged.sysfs_tree,
      "class/drm/card0/device/gpu_metrics.decoded":
        "apu_w=12.400 cpu_w=5.100 gpu_w=6.200 soc_w=null active_cores=8 v3_nonzero_mask=0x9c44 v3_observed_nonzero_mask=0xdc54 cores_w=[0.800,0.000,0.750,0.000,0.810,0.790,0.920,0.950]",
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
        pd_contract: { protocol: "PD" },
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
            sailing_supported: false,
          },
        },
      },
    },
  };
  const { code, report } = runTriage(cleanLive);
  assert.equal(code, 0, JSON.stringify(report.findings));
  assert.equal(report.clean, true);
  assert.equal(report.errors_count, 0);
});

test("triage-diag catches all Issue #14 hardware, sensor, UI-drift, and DB write-amplification anomalies in one pass", () => {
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
        pd_contract: { protocol: "PD" },
      },
    },
    bug_troubleshooting: {
      database: {
        timeline: { journal_mode: "wal", auto_vacuum: 2, page_size: 4096, freelist_count: 12, bytes: 35_651_584 },
        battery_health: { daily_rows: 3 },
        io_stats: { last_open_staged_copy_bytes: 35_651_584, health_writes_count: 1440 },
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

  // Also check ANOM-USB-02 (direct charger icon suppressed) & ANOM-DMI-12 (unknown board borrowing non-generic variant)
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

test("ingest-diag-fixture normalizes replay fields and rejects unredacted MAC / forbidden privacy keys", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "pt-ingest-test-"));
  try {
    const srcPath = path.join(ROOT, "tests/fixtures/devices/rog_xbox_ally_x_plugged.json");
    const outPath = path.join(tmp, "promoted.json");
    execFileSync("python3", [INGEST, srcPath, "--out", outPath, "--skip-audit"], { cwd: ROOT });
    const normalized = JSON.parse(readFileSync(outPath, "utf-8"));
    assert.equal(normalized.expected_supply, "external");
    assert.equal(normalized.platform.physical_cores, 8);
    assert.ok(normalized.sysfs_tree["class/drm/card0/device/gpu_metrics.raw_b64"]);

    // Planting an unredacted MAC must be rejected before writing
    const dirtyPath = path.join(tmp, "dirty.json");
    const dirty = structuredClone(normalized);
    dirty.sysfs_tree["class/net/wlan0/address"] = "AA:BB:CC:DD:EE:FF";
    writeFileSync(dirtyPath, JSON.stringify(dirty));
    const bad = spawnSync("python3", [INGEST, dirtyPath, "--out", path.join(tmp, "bad.json"), "--skip-audit"], {
      cwd: ROOT,
      encoding: "utf-8",
    });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /Unredacted MAC address rejected/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});


test('check-untracked-diags sweeps /v1/admin/stats and /v1/admin/diagnostics and catches untracked boards or bundle anomalies', async () => {
  const sweepScript = path.resolve(ROOT, 'scripts/check-untracked-diags.py');

  const envNoCred = { ...process.env };
  delete envNoCred.PT_ADMIN_TOKEN;
  delete envNoCred.ADMIN_BEARER_TOKEN;
  const skipped = spawnSync('python3', [sweepScript, '--json'], { env: envNoCred, encoding: 'utf8' });
  assert.equal(skipped.status, 0);
  assert.equal(JSON.parse(skipped.stdout).skipped, true);

  const enforced = spawnSync('python3', [sweepScript, '--require-credentials', '--json'], { env: envNoCred, encoding: 'utf8' });
  assert.equal(enforced.status, 2);

  const cleanBundle = JSON.parse(readFileSync(path.resolve(ROOT, 'tests/fixtures/devices/rog_xbox_ally_x_plugged.json'), 'utf8'));
  let mode = 'clean';
  const token = 'test-admin-secret-token-0123456789';
  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
      return;
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/v1/admin/stats') {
      res.end(JSON.stringify(mode === 'clean'
        ? {
            ok: true,
            hardware_matrix: [{ board_vendor: 'ASUSTeK', board_name: 'RC73XA', product_name: 'ROG Xbox Ally X', installs: 3 }],
            sensor_gaps: [],
          }
        : {
            ok: true,
            hardware_matrix: [{ board_vendor: 'NewVendor', board_name: 'UNTRACKED_BOARD_99', product_name: 'Mystery Handheld', installs: 2 }],
            sensor_gaps: [{ board_name: 'UNTRACKED_BOARD_99', missing_mask: 'fan_rpm', installs: 2 }],
          }));
      return;
    }
    if (url.pathname === '/v1/admin/diagnostics') {
      res.end(JSON.stringify({
        ok: true,
        reports: [{ code: 'PT-2345-6789', device_name: 'ROG Xbox Ally X', category: 'hardware' }],
      }));
      return;
    }
    if (url.pathname === '/v1/admin/diagnostics/PT-2345-6789') {
      if (mode === 'clean') {
        res.end(JSON.stringify(cleanBundle));
      } else {
        const broken = structuredClone(cleanBundle);
        broken.plugin_state = { ...(broken.plugin_state || {}), db_io_stats: { timeline_last_open_staged_copy_bytes: 35651584 } };
        res.end(JSON.stringify(broken));
      }
      return;
    }
    res.writeHead(404);
    res.end(JSON.stringify({ ok: false }));
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const runAsync = (args, env) => new Promise((resolve) => {
    execFile('python3', args, { env, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ status: err ? (err.code ?? 1) : 0, stdout, stderr });
    });
  });
  try {
    const envWithCred = { ...envNoCred, PT_ADMIN_TOKEN: token };
    const passRes = await runAsync([sweepScript, '--gateway-url', baseUrl, '--require-credentials', '--json'], envWithCred);
    assert.equal(passRes.status, 0, passRes.stderr || passRes.stdout);
    const passJson = JSON.parse(passRes.stdout);
    assert.equal(passJson.ok, true);
    assert.equal(passJson.checked_reports, 1);

    mode = 'dirty';
    const failRes = await runAsync([sweepScript, '--gateway-url', baseUrl, '--require-credentials', '--json'], envWithCred);
    assert.equal(failRes.status, 1);
    const failJson = JSON.parse(failRes.stdout);
    assert.equal(failJson.ok, false);
    assert.ok(failJson.issues.length >= 2);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
