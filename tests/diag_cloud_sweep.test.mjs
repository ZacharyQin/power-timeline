import http from "node:http";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const SWEEP_SCRIPT = path.join(ROOT, "scripts", "check-untracked-diags.py");
const BASE_BUNDLE = JSON.parse(
  readFileSync(path.join(ROOT, "tests", "fixtures", "devices", "rog_xbox_ally_x_plugged.json"), "utf8"),
);

function makeCleanProductionBundle(overrides = {}) {
  const doc = structuredClone(BASE_BUNDLE);
  doc.plugin_version = "0.7.0-rc.3";
  doc.platform = {
    ...(doc.platform || {}),
    physical_cores: 8,
    dmi: {
      sys_vendor: "ASUSTeK COMPUTER INC.",
      board_name: "RC73XA",
      product_name: "ROG Xbox Ally X RC73XA_RC73XA",
      ...(overrides.dmi || {}),
    },
  };
  // Ensure legacy hardware.dmi does not exist so tests prove real platform.dmi parsing
  delete doc.hardware;
  doc.plugin_state = {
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
    ...(overrides.plugin_state || {}),
  };
  doc.bug_troubleshooting = {
    database: {
      timeline: {
        journal_mode: "wal",
        auto_vacuum: 2,
        page_size: 4096,
        freelist_count: 10,
        bytes: 35_651_584,
      },
      battery_health: { daily_rows: 10 },
      io_stats: {
        last_open_staged_copy_bytes: 0,
        health_writes_count: 1,
      },
      ...(overrides.database || {}),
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
    ...(overrides.bug_troubleshooting || {}),
  };
  return doc;
}

function runSweep(args, envOverrides = {}) {
  const env = { ...process.env };
  delete env.PT_ADMIN_TOKEN;
  delete env.ADMIN_BEARER_TOKEN;
  delete env.PT_GATEWAY_URL;
  delete env.PT_GATEWAY_ENV_FILE;
  Object.assign(env, envOverrides);
  return new Promise((resolve) => {
    execFile("python3", [SWEEP_SCRIPT, ...args], { cwd: ROOT, env, encoding: "utf8" }, (err, stdout, stderr) => {
      resolve({
        status: err ? (typeof err.code === "number" ? err.code : 1) : 0,
        stdout,
        stderr,
      });
    });
  });
}

async function withMockGateway(handler, fn) {
  const token = "pt-admin-test-token-9876543210";
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url });
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
      return;
    }
    const parsedUrl = new URL(req.url, "http://127.0.0.1");
    handler(parsedUrl, req, res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ baseUrl, token, requests });
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test("1) missing credentials immediately blocks under --require-credentials and shares gateway-admin.env discovery with fetch-diag.py", async () => {
  const tmpHome = mkdtempSync(path.join(os.tmpdir(), "pt-sweep-nocred-"));
  try {
    const blocked = await runSweep(["--require-credentials", "--json"], { HOME: tmpHome });
    assert.equal(blocked.status, 2, `Expected exit 2 without credentials, got ${blocked.status}: ${blocked.stdout}`);
    const body = JSON.parse(blocked.stdout);
    assert.equal(body.ok, false);
    assert.equal(body.error, "missing_credentials");

    const skipped = await runSweep(["--json"], { HOME: tmpHome });
    assert.equal(skipped.status, 0);
    assert.equal(JSON.parse(skipped.stdout).skipped, true);

    // Verify shared ~/.config/power-timeline/gateway-admin.env credential & URL discovery + limit=100 default
    await withMockGateway(
      (url, _req, res) => {
        res.setHeader("Content-Type", "application/json");
        if (url.pathname === "/v1/admin/stats") {
          res.end(JSON.stringify({ ok: true, hardware_matrix: [], sensor_gaps: [] }));
          return;
        }
        if (url.pathname === "/v1/admin/diagnostics") {
          res.end(JSON.stringify({ ok: true, reports: [] }));
          return;
        }
        res.writeHead(404);
        res.end("{}");
      },
      async ({ baseUrl, token, requests }) => {
        const cfgDir = path.join(tmpHome, ".config", "power-timeline");
        mkdirSync(cfgDir, { recursive: true });
        writeFileSync(
          path.join(cfgDir, "gateway-admin.env"),
          `PT_GATEWAY_URL=${baseUrl}\nPT_ADMIN_TOKEN=${token}\n`,
          "utf8",
        );
        const okRes = await runSweep(["--require-credentials", "--json"], { HOME: tmpHome });
        assert.equal(okRes.status, 0, okRes.stderr || okRes.stdout);
        const parsed = JSON.parse(okRes.stdout);
        assert.equal(parsed.ok, true);
        assert.equal(parsed.gateway_url, baseUrl);
        assert.ok(
          requests.some((r) => r.url === "/v1/admin/diagnostics?limit=100"),
          `Expected /v1/admin/diagnostics?limit=100 in ${JSON.stringify(requests)}`,
        );
      },
    );
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("2) unknown motherboard at real bundle path platform.dmi independently fails even when /v1/admin/stats is empty", async () => {
  const nowSec = 1_798_300_000;
  const unknownBoardBundle = makeCleanProductionBundle({
    dmi: {
      sys_vendor: "GPD",
      board_name: "G1619-05",
      product_name: "GPD WIN Max 3",
    },
  });
  // Keep rendered_state on generic_handheld so ONLY platform.dmi untracked-board detection triggers
  unknownBoardBundle.bug_troubleshooting.frontend.frontend_probe.rendered_state.device_variant = "generic_handheld";

  await withMockGateway(
    (url, _req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (url.pathname === "/v1/admin/stats") {
        res.end(JSON.stringify({ ok: true, hardware_matrix: [], sensor_gaps: [] }));
        return;
      }
      if (url.pathname === "/v1/admin/diagnostics") {
        // Deliberately omit device_name from list metadata so only bundle.platform.dmi can reveal G1619-05
        res.end(
          JSON.stringify({
            ok: true,
            reports: [{ code: "PT-UNKN-0001", created_at: nowSec - 3600, category: "hardware" }],
          }),
        );
        return;
      }
      if (url.pathname === "/v1/admin/diagnostics/PT-UNKN-0001") {
        res.end(JSON.stringify(unknownBoardBundle));
        return;
      }
      res.writeHead(404);
      res.end("{}");
    },
    async ({ baseUrl, token }) => {
      const res = await runSweep(
        ["--gateway-url", baseUrl, "--now", String(nowSec), "--require-credentials", "--json"],
        { PT_ADMIN_TOKEN: token },
      );
      assert.equal(res.status, 1, `Expected exit 1 for unknown platform.dmi board, got: ${res.stdout}`);
      const report = JSON.parse(res.stdout);
      assert.equal(report.ok, false);
      assert.equal(report.checked_reports, 1);
      const untracked = report.issues.find((i) => i.source === "admin/diagnostics:untracked_device");
      assert.ok(untracked, `Expected admin/diagnostics:untracked_device in ${JSON.stringify(report.issues)}`);
      assert.equal(untracked.code, "PT-UNKN-0001");
      assert.equal(untracked.board_name, "G1619-05");
      assert.equal(untracked.product_name, "GPD WIN Max 3");
    },
  );
});

test("3) known device reporting an unregistered non-zero missing_mask in /v1/admin/stats independently fails", async () => {
  await withMockGateway(
    (url, _req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (url.pathname === "/v1/admin/stats") {
        res.end(
          JSON.stringify({
            ok: true,
            hardware_matrix: [
              { board_vendor: "ASUSTeK", board_name: "RC73XA", product_name: "ROG Xbox Ally X", installs: 4 },
            ],
            sensor_gaps: [
              { board_name: "RC73XA", missing_mask: "fan_rpm", installs: 2 },
            ],
          }),
        );
        return;
      }
      if (url.pathname === "/v1/admin/diagnostics") {
        res.end(JSON.stringify({ ok: true, reports: [] }));
        return;
      }
      res.writeHead(404);
      res.end("{}");
    },
    async ({ baseUrl, token }) => {
      const res = await runSweep(["--gateway-url", baseUrl, "--require-credentials", "--json"], {
        PT_ADMIN_TOKEN: token,
      });
      assert.equal(res.status, 1, `Expected exit 1 for known-board sensor gap, got: ${res.stdout}`);
      const report = JSON.parse(res.stdout);
      assert.equal(report.ok, false);
      assert.equal(report.issues.length, 1);
      assert.equal(report.issues[0].source, "admin/stats:sensor_gaps");
      assert.equal(report.issues[0].known_board, true);
      assert.equal(report.issues[0].board_name, "RC73XA");
      assert.equal(report.issues[0].missing_mask, "fan_rpm");
    },
  );
});

test("4) report-level DB staged copy anomaly at bug_troubleshooting.database.io_stats.last_open_staged_copy_bytes independently fails", async () => {
  const nowSec = 1_798_300_000;
  const dbCopyAnomalyBundle = makeCleanProductionBundle({
    database: {
      timeline: {
        journal_mode: "wal",
        auto_vacuum: 2,
        page_size: 4096,
        freelist_count: 8,
        bytes: 35_651_584,
      },
      battery_health: { daily_rows: 10 },
      io_stats: {
        last_open_staged_copy_bytes: 35_651_584,
        health_writes_count: 1,
      },
    },
  });

  await withMockGateway(
    (url, _req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (url.pathname === "/v1/admin/stats") {
        res.end(
          JSON.stringify({
            ok: true,
            hardware_matrix: [
              { board_vendor: "ASUSTeK", board_name: "RC73XA", product_name: "ROG Xbox Ally X", installs: 4 },
            ],
            sensor_gaps: [],
          }),
        );
        return;
      }
      if (url.pathname === "/v1/admin/diagnostics") {
        res.end(
          JSON.stringify({
            ok: true,
            reports: [{ code: "PT-DB07-3565", created_at: nowSec - 7200, device_name: "ROG Xbox Ally X" }],
          }),
        );
        return;
      }
      if (url.pathname === "/v1/admin/diagnostics/PT-DB07-3565") {
        res.end(JSON.stringify(dbCopyAnomalyBundle));
        return;
      }
      res.writeHead(404);
      res.end("{}");
    },
    async ({ baseUrl, token }) => {
      const res = await runSweep(
        ["--gateway-url", baseUrl, "--now", String(nowSec), "--require-credentials", "--json"],
        { PT_ADMIN_TOKEN: token },
      );
      assert.equal(res.status, 1, `Expected exit 1 for ANOM-DB-07 staged copy anomaly, got: ${res.stdout}`);
      const report = JSON.parse(res.stdout);
      assert.equal(report.ok, false);
      assert.equal(report.issues.length, 1);
      assert.equal(report.issues[0].source, "admin/diagnostics:anomalies");
      assert.equal(report.issues[0].code, "PT-DB07-3565");
      assert.ok(
        report.issues[0].findings.some((f) => f.rule_id === "ANOM-DB-07"),
        `Expected ANOM-DB-07 in ${JSON.stringify(report.issues[0].findings)}`,
      );
    },
  );
});

test("5) diag_disposition_ledger.json VERIFIED entry allows closed-loop report when fixture exists and blocks if fixture is missing", async () => {
  const nowSec = 1_798_300_000;
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "pt-sweep-ledger-"));
  const oldBugBundle = makeCleanProductionBundle({
    database: {
      timeline: {
        journal_mode: "wal",
        auto_vacuum: 2,
        page_size: 4096,
        freelist_count: 8,
        bytes: 35_651_584,
      },
      battery_health: { daily_rows: 10 },
      io_stats: {
        last_open_staged_copy_bytes: 35_651_584,
        health_writes_count: 1,
      },
    },
  });

  try {
    await withMockGateway(
      (url, _req, res) => {
        res.setHeader("Content-Type", "application/json");
        if (url.pathname === "/v1/admin/stats") {
          res.end(JSON.stringify({ ok: true, hardware_matrix: [], sensor_gaps: [] }));
          return;
        }
        if (url.pathname === "/v1/admin/diagnostics") {
          res.end(
            JSON.stringify({
              ok: true,
              reports: [{ code: "PT-FIXD-0014", created_at: nowSec - 1800, device_name: "ROG Xbox Ally X" }],
            }),
          );
          return;
        }
        if (url.pathname === "/v1/admin/diagnostics/PT-FIXD-0014") {
          res.end(JSON.stringify(oldBugBundle));
          return;
        }
        res.writeHead(404);
        res.end("{}");
      },
      async ({ baseUrl, token }) => {
        const validLedger = path.join(tmpDir, "valid_ledger.json");
        writeFileSync(
          validLedger,
          JSON.stringify({
            version: 1,
            dispositions: [
              {
                code: "PT-FIXD-0014",
                status: "VERIFIED",
                version_reported: "0.7.0-rc.2",
                fix_commit: "1439fb9",
                fixture: "tests/fixtures/devices/rog_xbox_ally_x_plugged.json",
                summary: "Fixed redundant WAL cold-start staged copy and locked in RC73XA fixture.",
              },
            ],
          }),
        );
        const passRes = await runSweep(
          [
            "--gateway-url",
            baseUrl,
            "--ledger",
            validLedger,
            "--now",
            String(nowSec),
            "--require-credentials",
            "--json",
          ],
          { PT_ADMIN_TOKEN: token },
        );
        assert.equal(passRes.status, 0, passRes.stderr || passRes.stdout);
        const passJson = JSON.parse(passRes.stdout);
        assert.equal(passJson.ok, true);
        assert.equal(passJson.dispositioned_reports, 1);

        // Missing fixture path on VERIFIED entry MUST fail non-zero instead of allowing silent bypass
        const brokenLedger = path.join(tmpDir, "broken_ledger.json");
        writeFileSync(
          brokenLedger,
          JSON.stringify({
            version: 1,
            dispositions: [
              {
                code: "PT-FIXD-0014",
                status: "VERIFIED",
                version_reported: "0.7.0-rc.2",
                fix_commit: "1439fb9",
                fixture: "tests/fixtures/devices/does_not_exist.json",
                summary: "Broken fixture pointer must be rejected.",
              },
            ],
          }),
        );
        const failRes = await runSweep(
          [
            "--gateway-url",
            baseUrl,
            "--ledger",
            brokenLedger,
            "--now",
            String(nowSec),
            "--require-credentials",
            "--json",
          ],
          { PT_ADMIN_TOKEN: token },
        );
        assert.equal(failRes.status, 1);
        const failJson = JSON.parse(failRes.stdout);
        assert.equal(failJson.ok, false);
        assert.ok(failJson.issues.some((i) => i.source === "ledger:missing_fixture"));
      },
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("6) 14-day window limit=100 saturation fails explicitly and per-bundle fetch errors are captured without aborting sweep", async () => {
  const nowSec = 1_798_300_000;
  let scenario = "saturated_100";
  const cleanBundle = makeCleanProductionBundle();

  await withMockGateway(
    (url, _req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (url.pathname === "/v1/admin/stats") {
        res.end(JSON.stringify({ ok: true, hardware_matrix: [], sensor_gaps: [] }));
        return;
      }
      if (url.pathname === "/v1/admin/diagnostics") {
        if (scenario === "saturated_100") {
          const reports = Array.from({ length: 100 }, (_, i) => ({
            code: `PT-SAT0-${String(i).padStart(4, "0")}`,
            created_at: nowSec - (i + 1) * 3600, // all 100 within last ~4 days (< 14d window)
            device_name: "ROG Xbox Ally X",
          }));
          res.end(JSON.stringify({ ok: true, reports }));
          return;
        }
        res.end(
          JSON.stringify({
            ok: true,
            reports: [
              { code: "PT-HTTP-5000", created_at: nowSec - 600, device_name: "ROG Xbox Ally X" },
              { code: "PT-GOOD-0001", created_at: nowSec - 1200, device_name: "ROG Xbox Ally X" },
            ],
          }),
        );
        return;
      }
      if (url.pathname === "/v1/admin/diagnostics/PT-HTTP-5000") {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "upstream R2 read error" }));
        return;
      }
      if (url.pathname.startsWith("/v1/admin/diagnostics/")) {
        res.end(JSON.stringify(cleanBundle));
        return;
      }
      res.writeHead(404);
      res.end("{}");
    },
    async ({ baseUrl, token }) => {
      const satRes = await runSweep(
        ["--gateway-url", baseUrl, "--now", String(nowSec), "--require-credentials", "--json"],
        { PT_ADMIN_TOKEN: token },
      );
      assert.equal(satRes.status, 1);
      const satJson = JSON.parse(satRes.stdout);
      assert.ok(satJson.issues.some((i) => i.source === "admin/diagnostics:window_truncated"));

      scenario = "single_fetch_error";
      const fetchErrRes = await runSweep(
        ["--gateway-url", baseUrl, "--now", String(nowSec), "--require-credentials", "--json"],
        { PT_ADMIN_TOKEN: token },
      );
      assert.equal(fetchErrRes.status, 1);
      const fetchErrJson = JSON.parse(fetchErrRes.stdout);
      assert.equal(fetchErrJson.checked_reports, 1, "Sweep must continue checking sibling bundles after one fetch error");
      assert.ok(
        fetchErrJson.issues.some((i) => i.source === "admin/diagnostics:fetch_failed" && i.code === "PT-HTTP-5000"),
      );
    },
  );
});
