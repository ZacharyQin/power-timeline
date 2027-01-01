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
    gamepads: [
      {
        id: "deck:hidraw7",
        transport: "internal",
        kind: "handheld_pc",
        handheld_model: overrides.handheld_model ?? overrides.device_variant ?? "rog_xbox_ally_x",
      },
    ],
    frontend: {
      recent_errors: [],
      frontend_probe: {
        rendered_state: {
          has_telemetry: true,
          device_variant: overrides.device_variant ?? "rog_xbox_ally_x",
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

test("7) P0-5: unregistered board_name NEWBOARD-912 paired with known product_name ROG Xbox Ally X is blocked on both stats and report bundle", async () => {
  const nowSec = 1_798_300_000;

  // 7A: stats hardware_matrix masking attempt
  await withMockGateway(
    (url, req, res) => {
      if (url.pathname === "/v1/admin/stats") {
        res.end(
          JSON.stringify({
            ok: true,
            hardware_matrix: [
              { board_vendor: "ASUSTeK", board_name: "NEWBOARD-912", product_name: "ROG Xbox Ally X", installs: 1 },
            ],
            sensor_gaps: [],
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
      assert.equal(res.status, 1, `Expected stats NEWBOARD-912 to fail, got: ${res.stdout}`);
      const report = JSON.parse(res.stdout);
      assert.equal(report.ok, false);
      assert.ok(
        report.issues.some((i) => i.source === "admin/stats:untracked_hardware" && i.board_name === "NEWBOARD-912"),
        `Expected untracked_hardware for NEWBOARD-912, got: ${JSON.stringify(report.issues)}`,
      );
    },
  );

  // 7B: report bundle platform.dmi masking attempt (stats clean)
  const maskedBundle = makeCleanProductionBundle({
    dmi: {
      sys_vendor: "ASUSTeK COMPUTER INC.",
      board_vendor: "ASUSTeK COMPUTER INC.",
      board_name: "NEWBOARD-912",
      product_name: "ROG Xbox Ally X",
    },
  });
  await withMockGateway(
    (url, req, res) => {
      if (url.pathname === "/v1/admin/stats") {
        res.end(JSON.stringify({ ok: true, hardware_matrix: [], sensor_gaps: [] }));
        return;
      }
      if (url.pathname === "/v1/admin/diagnostics") {
        res.end(
          JSON.stringify({
            ok: true,
            reports: [{ code: "PT-MASK-0912", created_at: nowSec - 120, device_name: "ROG Xbox Ally X" }],
          }),
        );
        return;
      }
      if (url.pathname === "/v1/admin/diagnostics/PT-MASK-0912") {
        res.end(JSON.stringify(maskedBundle));
        return;
      }
      res.writeHead(404);
      res.end("{}");
    },
    async ({ baseUrl, token }) => {
      const res = await runSweep(
        ["--gateway-url", baseUrl, "--require-credentials", "--now", String(nowSec), "--json"],
        { PT_ADMIN_TOKEN: token },
      );
      assert.equal(res.status, 1, `Expected bundle NEWBOARD-912 to fail, got: ${res.stdout}`);
      const report = JSON.parse(res.stdout);
      assert.equal(report.ok, false);
      assert.ok(
        report.issues.some((i) => i.source === "admin/diagnostics:untracked_device" && i.code === "PT-MASK-0912" && i.board_name === "NEWBOARD-912"),
        `Expected untracked_device for PT-MASK-0912, got: ${JSON.stringify(report.issues)}`,
      );
    },
  );
});

test("8) P0-5: real Worker product-less sensor_gaps for AYANEO NEXT (NEXT) and Legion Go S (LNVNB161216) pass when EXPECTED in ledger and block on undisposed mask or board ambiguity", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "pt-gap-ledger-"));
  try {
    const ledgerFile = path.join(tmpDir, "ledger.json");
    writeFileSync(
      ledgerFile,
      JSON.stringify({
        version: 1,
        dispositions: [],
        sensor_gap_dispositions: [
          {
            board_name: "NEXT",
            missing_mask: "fan_rpm",
            status: "EXPECTED",
            summary: "AYANEO NEXT mainline kernel without ec fan hwmon driver exposes no fan_rpm",
          },
          {
            board_name: "LNVNB161216",
            missing_mask: "fan_rpm",
            status: "EXPECTED",
            summary: "Legion Go S 83N6 BIOS mode without fan tach node",
          },
        ],
      }),
    );

    // 8A: Both NEXT / AYANEO NEXT and LNVNB161216 / 83N6 pass with real product-less Worker sensor_gaps rows
    await withMockGateway(
      (url, req, res) => {
        if (url.pathname === "/v1/admin/stats") {
          res.end(
            JSON.stringify({
              ok: true,
              hardware_matrix: [
                { board_vendor: "AYANEO", board_name: "NEXT", product_name: "AYANEO NEXT", installs: 2 },
                { board_vendor: "LENOVO", board_name: "LNVNB161216", product_name: "83N6", installs: 3 },
              ],
              // Worker SQL: SELECT board_name, power_path, gpu_metrics_kind, missing_mask, COUNT(*) AS installs
              sensor_gaps: [
                { board_name: "NEXT", power_path: "battery_power_now", gpu_metrics_kind: "none", missing_mask: "fan_rpm", installs: 2 },
                { board_name: "LNVNB161216", power_path: "battery_current_voltage", gpu_metrics_kind: "v1_3", missing_mask: "fan_rpm", installs: 3 },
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
        const res = await runSweep(
          ["--gateway-url", baseUrl, "--ledger", ledgerFile, "--require-credentials", "--json"],
          { PT_ADMIN_TOKEN: token },
        );
        assert.equal(res.status, 0, `Expected disposed NEXT & LNVNB161216 gaps to pass, got: ${res.stdout} ${res.stderr}`);
        const report = JSON.parse(res.stdout);
        assert.equal(report.ok, true);
        assert.equal(report.issues.length, 0);
      },
    );

    // 8B: Ambiguous board_name shared by conflicting variants in hardware_matrix is blocked with ambiguous=true
    await withMockGateway(
      (url, req, res) => {
        if (url.pathname === "/v1/admin/stats") {
          res.end(
            JSON.stringify({
              ok: true,
              hardware_matrix: [
                { board_vendor: "LENOVO", board_name: "LNVNB161216", product_name: "83N6", installs: 2 },
                { board_vendor: "LENOVO", board_name: "LNVNB161216", product_name: "IdeaPad Slim 5", installs: 1 },
              ],
              sensor_gaps: [
                { board_name: "LNVNB161216", missing_mask: "fan_rpm", installs: 3 },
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
        const res = await runSweep(
          ["--gateway-url", baseUrl, "--ledger", ledgerFile, "--require-credentials", "--json"],
          { PT_ADMIN_TOKEN: token },
        );
        assert.equal(res.status, 1, `Expected conflicting LNVNB161216 rows to block, got: ${res.stdout}`);
        const report = JSON.parse(res.stdout);
        assert.equal(report.ok, false);
        const untrackedHw = report.issues.find(
          (i) => i.source === "admin/stats:untracked_hardware" && i.board_name === "LNVNB161216" && i.product_name === "IdeaPad Slim 5",
        );
        assert.ok(untrackedHw, `Expected untracked_hardware for IdeaPad Slim 5 in ${JSON.stringify(report.issues)}`);
        assert.equal(untrackedHw.ambiguous, true, `Expected ambiguous=true on conflicting LNVNB161216 hardware_matrix row: ${JSON.stringify(untrackedHw)}`);
        const ambigGap = report.issues.find(
          (i) => i.source === "admin/stats:sensor_gaps" && i.board_name === "LNVNB161216",
        );
        assert.ok(ambigGap, `Expected sensor_gaps issue on mixed LNVNB161216 board in ${JSON.stringify(report.issues)}`);
        assert.equal(ambigGap.known_board, false);
        assert.equal(ambigGap.ambiguous, true, `Expected ambiguous=true on mixed LNVNB161216 sensor_gaps row: ${JSON.stringify(ambigGap)}`);
      },
    );

    // 8C: NEXT shared between AYANEO NEXT and AYANEO NEXT 2 must NOT conflate via substring even when NEXT/fan_rpm is disposed
    await withMockGateway(
      (url, req, res) => {
        if (url.pathname === "/v1/admin/stats") {
          res.end(
            JSON.stringify({
              ok: true,
              hardware_matrix: [
                { board_vendor: "AYANEO", board_name: "NEXT", product_name: "AYANEO NEXT", installs: 2 },
                { board_vendor: "AYANEO", board_name: "NEXT", product_name: "AYANEO NEXT 2", installs: 1 },
              ],
              sensor_gaps: [
                { board_name: "NEXT", missing_mask: "fan_rpm", installs: 3 },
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
        const res = await runSweep(
          ["--gateway-url", baseUrl, "--ledger", ledgerFile, "--require-credentials", "--json"],
          { PT_ADMIN_TOKEN: token },
        );
        assert.equal(res.status, 1, `Expected mixed NEXT + AYANEO NEXT 2 to block, got: ${res.stdout}`);
        const report = JSON.parse(res.stdout);
        assert.equal(report.ok, false);
        const next2Hw = report.issues.find(
          (i) => i.source === "admin/stats:untracked_hardware" && i.board_name === "NEXT" && i.product_name === "AYANEO NEXT 2",
        );
        assert.ok(next2Hw, `Expected untracked_hardware for AYANEO NEXT 2 in ${JSON.stringify(report.issues)}`);
        assert.equal(next2Hw.ambiguous, true);
        const nextGap = report.issues.find(
          (i) => i.source === "admin/stats:sensor_gaps" && i.board_name === "NEXT",
        );
        assert.ok(nextGap, `Expected sensor_gaps block for ambiguous NEXT board in ${JSON.stringify(report.issues)}`);
        assert.equal(nextGap.known_board, false);
        assert.equal(nextGap.ambiguous, true);
      },
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("9) P0-4: undisposed WARN triage findings (such as ANOM-HID-04) block by default without --strict-warn", async () => {
  const nowSec = 1_798_300_000;
  // Trigger ANOM-HID-04 (WARN) on an otherwise 0-ERROR bundle: InputPlumber active with Guide+North chord unmapped/unhandled on RC71L
  const warnOnlyBundle = makeCleanProductionBundle({
    dmi: {
      sys_vendor: "ASUSTeK COMPUTER INC.",
      board_vendor: "ASUSTeK COMPUTER INC.",
      board_name: "RC71L",
      product_name: "ROG Ally RC71L",
    },
    device_variant: "rog_ally",
    handheld_model: "rog_ally",
  });
  warnOnlyBundle.services = { "inputplumber.service": "active" };
  warnOnlyBundle.device_capabilities = {
    ...(warnOnlyBundle.device_capabilities || {}),
    input_and_imu: {
      ...(warnOnlyBundle.device_capabilities?.input_and_imu || {}),
      inputplumber_maps: [
        {
          file: "ally.yaml",
          has_guide_x_chord: false,
          active_chords: [{ source: "Custom", targets: ["Guide", "South"] }],
        },
      ],
    },
  };
  warnOnlyBundle.bug_troubleshooting.frontend.frontend_probe.rendered_state.device_variant = "rog_ally";

  await withMockGateway(
    (url, req, res) => {
      if (url.pathname === "/v1/admin/stats") {
        res.end(JSON.stringify({ ok: true, hardware_matrix: [], sensor_gaps: [] }));
        return;
      }
      if (url.pathname === "/v1/admin/diagnostics") {
        res.end(
          JSON.stringify({
            ok: true,
            reports: [{ code: "PT-WARN-0004", created_at: nowSec - 60, device_name: "ROG Ally RC71L" }],
          }),
        );
        return;
      }
      if (url.pathname === "/v1/admin/diagnostics/PT-WARN-0004") {
        res.end(JSON.stringify(warnOnlyBundle));
        return;
      }
      res.writeHead(404);
      res.end("{}");
    },
    async ({ baseUrl, token }) => {
      // Run with default flags (NO --strict-warn), matching package.json verify:pre-release
      const res = await runSweep(
        ["--gateway-url", baseUrl, "--require-credentials", "--now", String(nowSec), "--json"],
        { PT_ADMIN_TOKEN: token },
      );
      assert.equal(res.status, 1, `Expected WARN finding ANOM-HID-04 to block by default, got: ${res.stdout}`);
      const report = JSON.parse(res.stdout);
      assert.equal(report.ok, false);
      const anom = report.issues.find((i) => i.source === "admin/diagnostics:anomalies" && i.code === "PT-WARN-0004");
      assert.ok(anom, `Expected anomalies issue for PT-WARN-0004, got: ${JSON.stringify(report.issues)}`);
      assert.ok(
        anom.findings.every((f) => f.severity === "WARN") && anom.findings.some((f) => f.rule_id === "ANOM-HID-04" && f.severity === "WARN"),
        `Expected ANOM-HID-04 WARN in findings, got: ${JSON.stringify(anom.findings)}`,
      );
    },
  );
});

test("10) P0-4: malformed gateway reports:{} is rejected, and IncompleteRead on report #1 is recorded while reports #2 (malformed platform) and #3 (anomaly) are still audited", async () => {
  const nowSec = 1_798_300_000;

  // 10A: reports: {} (wrong schema type) must NOT be coerced to empty list and pass
  await withMockGateway(
    (url, req, res) => {
      if (url.pathname === "/v1/admin/stats") {
        res.end(JSON.stringify({ ok: true, hardware_matrix: [], sensor_gaps: [] }));
        return;
      }
      if (url.pathname === "/v1/admin/diagnostics") {
        res.end(JSON.stringify({ ok: true, reports: {} }));
        return;
      }
      res.writeHead(404);
      res.end("{}");
    },
    async ({ baseUrl, token }) => {
      const res = await runSweep(["--gateway-url", baseUrl, "--require-credentials", "--json"], {
        PT_ADMIN_TOKEN: token,
      });
      assert.equal(res.status, 1, `Expected reports:{} to fail schema check, got: ${res.stdout}`);
      const report = JSON.parse(res.stdout);
      assert.equal(report.ok, false);
      assert.ok(report.issues.some((i) => i.source === "admin/diagnostics:invalid_schema" && i.field === "reports"));
    },
  );

  // 10B: Report #1 truncated mid-body (real http.client.IncompleteRead), Report #2 malformed platform string, Report #3 DB staged copy anomaly
  const thirdBundle = makeCleanProductionBundle({
    database: {
      timeline: { journal_mode: "wal", auto_vacuum: 2, page_size: 4096, freelist_count: 8, bytes: 35_000_000 },
      battery_health: { daily_rows: 10 },
      io_stats: { last_open_staged_copy_bytes: 35_000_000, health_writes_count: 1 },
    },
  });
  const requestedPaths = [];

  await withMockGateway(
    (url, req, res) => {
      requestedPaths.push(url.pathname);
      if (url.pathname === "/v1/admin/stats") {
        res.end(JSON.stringify({ ok: true, hardware_matrix: [], sensor_gaps: [] }));
        return;
      }
      if (url.pathname === "/v1/admin/diagnostics") {
        res.end(
          JSON.stringify({
            ok: true,
            reports: [
              { code: "PT-TRUNC-0001", created_at: nowSec - 30, device_name: "Galileo" },
              { code: "PT-BADP-0002", created_at: nowSec - 40, device_name: "Galileo" },
              { code: "PT-ANOM-0003", created_at: nowSec - 50, device_name: "ROG Xbox Ally X" },
            ],
          }),
        );
        return;
      }
      if (url.pathname === "/v1/admin/diagnostics/PT-TRUNC-0001") {
        // Force real http.client.IncompleteRead by advertising 512 bytes and closing socket after 24 bytes
        req.socket.write(
          "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 512\r\nConnection: close\r\n\r\n{\"truncated_bundle\":true",
        );
        req.socket.destroy();
        return;
      }
      if (url.pathname === "/v1/admin/diagnostics/PT-BADP-0002") {
        res.end(JSON.stringify({ platform: "not-an-object", plugin_version: "0.7.0-rc.3" }));
        return;
      }
      if (url.pathname === "/v1/admin/diagnostics/PT-ANOM-0003") {
        res.end(JSON.stringify(thirdBundle));
        return;
      }
      res.writeHead(404);
      res.end("{}");
    },
    async ({ baseUrl, token }) => {
      const res = await runSweep(
        ["--gateway-url", baseUrl, "--require-credentials", "--now", String(nowSec), "--json"],
        { PT_ADMIN_TOKEN: token },
      );
      assert.equal(res.status, 1, `Expected exit 1 (not crash exit 2), stdout=${res.stdout} stderr=${res.stderr}`);
      const report = JSON.parse(res.stdout);
      assert.equal(report.ok, false);
      assert.ok(requestedPaths.includes("/v1/admin/diagnostics/PT-TRUNC-0001"));
      assert.ok(requestedPaths.includes("/v1/admin/diagnostics/PT-BADP-0002"), "sweep must continue to report #2 after IncompleteRead");
      assert.ok(requestedPaths.includes("/v1/admin/diagnostics/PT-ANOM-0003"), "sweep must continue to report #3 after malformed report #2");
      assert.ok(
        report.issues.some((i) => i.source === "admin/diagnostics:fetch_failed" && i.code === "PT-TRUNC-0001" && /IncompleteRead/i.test(i.error)),
        `Expected IncompleteRead recorded for PT-TRUNC-0001, got: ${JSON.stringify(report.issues)}`,
      );
      assert.ok(
        report.issues.some((i) => i.source === "admin/diagnostics:malformed_bundle" && i.code === "PT-BADP-0002"),
        `Expected malformed_bundle recorded for PT-BADP-0002, got: ${JSON.stringify(report.issues)}`,
      );
      assert.ok(
        report.issues.some((i) => i.source === "admin/diagnostics:anomalies" && i.code === "PT-ANOM-0003"),
        `Expected anomalies recorded for PT-ANOM-0003, got: ${JSON.stringify(report.issues)}`,
      );
    },
  );
});

test("11) P0-1: sensor-gap ledger disposition for a specific board (Galileo vs F7A/Jupiter) never leaks across distinct motherboards sharing display variant steam_deck, while preserving same-device aliases", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "pt-p01-board-iso-"));
  try {
    const galileoLedger = path.join(tmpDir, "galileo_only.json");
    writeFileSync(
      galileoLedger,
      JSON.stringify({
        version: 1,
        dispositions: [],
        sensor_gap_dispositions: [
          {
            board_name: "Galileo",
            missing_mask: "fan_rpm",
            status: "EXPECTED",
            summary: "Temporary Galileo-only fan_rpm disposition for isolation verification",
          },
        ],
      }),
    );
    const f7aLedger = path.join(tmpDir, "f7a_only.json");
    writeFileSync(
      f7aLedger,
      JSON.stringify({
        version: 1,
        dispositions: [],
        sensor_gap_dispositions: [
          {
            board_name: "F7A",
            missing_mask: "fan_rpm",
            status: "EXPECTED",
            summary: "Temporary Jupiter/F7A-only fan_rpm disposition for isolation verification",
          },
        ],
      }),
    );
    const ambigVariantLedger = path.join(tmpDir, "ambig_variant.json");
    writeFileSync(
      ambigVariantLedger,
      JSON.stringify({
        version: 1,
        dispositions: [],
        sensor_gap_dispositions: [
          {
            variant: "steam_deck",
            missing_mask: "fan_rpm",
            status: "EXPECTED",
            summary: "Multi-motherboard display variant without board_name must be rejected",
          },
        ],
      }),
    );

    let reportedGapBoard = "F7A";
    await withMockGateway(
      (url, _req, res) => {
        res.setHeader("Content-Type", "application/json");
        if (url.pathname === "/v1/admin/stats") {
          res.end(
            JSON.stringify({
              ok: true,
              hardware_matrix: [],
              sensor_gaps: [{ board_name: reportedGapBoard, missing_mask: "fan_rpm", installs: 1 }],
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
        // Galileo disposed, F7A reported -> MUST block (exit 1)
        reportedGapBoard = "F7A";
        const galVsF7a = await runSweep(
          ["--gateway-url", baseUrl, "--ledger", galileoLedger, "--require-credentials", "--json"],
          { PT_ADMIN_TOKEN: token },
        );
        assert.equal(galVsF7a.status, 1, `Galileo ledger must NOT exempt F7A: ${galVsF7a.stdout}`);
        const galVsF7aJson = JSON.parse(galVsF7a.stdout);
        assert.equal(galVsF7aJson.issues.length, 1);
        assert.equal(galVsF7aJson.issues[0].source, "admin/stats:sensor_gaps");
        assert.equal(galVsF7aJson.issues[0].known_board, true);
        assert.equal(galVsF7aJson.issues[0].device_id, "SteamDeckJupiter");
        assert.equal(galVsF7aJson.issues[0].board_name, "F7A");

        // F7A disposed, Galileo reported -> MUST block (exit 1)
        reportedGapBoard = "Galileo";
        const f7aVsGal = await runSweep(
          ["--gateway-url", baseUrl, "--ledger", f7aLedger, "--require-credentials", "--json"],
          { PT_ADMIN_TOKEN: token },
        );
        assert.equal(f7aVsGal.status, 1, `F7A ledger must NOT exempt Galileo: ${f7aVsGal.stdout}`);
        const f7aVsGalJson = JSON.parse(f7aVsGal.stdout);
        assert.equal(f7aVsGalJson.issues.length, 1);
        assert.equal(f7aVsGalJson.issues[0].source, "admin/stats:sensor_gaps");
        assert.equal(f7aVsGalJson.issues[0].known_board, true);
        assert.equal(f7aVsGalJson.issues[0].device_id, "SteamDeckGalileo");
        assert.equal(f7aVsGalJson.issues[0].board_name, "Galileo");

        // Same-board Galileo -> Galileo and genuine hardware alias Galileo -> F7G MUST pass (exit 0)
        for (const sameGalileoBoard of ["Galileo", "F7G"]) {
          reportedGapBoard = sameGalileoBoard;
          const okGal = await runSweep(
            ["--gateway-url", baseUrl, "--ledger", galileoLedger, "--require-credentials", "--json"],
            { PT_ADMIN_TOKEN: token },
          );
          assert.equal(okGal.status, 0, `Expected ${sameGalileoBoard} to match Galileo physical device: ${okGal.stdout}`);
        }

        // Same-board F7A -> F7A and genuine hardware alias F7A -> Jupiter MUST pass (exit 0)
        for (const sameJupiterBoard of ["F7A", "Jupiter"]) {
          reportedGapBoard = sameJupiterBoard;
          const okJup = await runSweep(
            ["--gateway-url", baseUrl, "--ledger", f7aLedger, "--require-credentials", "--json"],
            { PT_ADMIN_TOKEN: token },
          );
          assert.equal(okJup.status, 0, `Expected ${sameJupiterBoard} to match Jupiter physical device: ${okJup.stdout}`);
        }

        // Shared variant "steam_deck" without board_name/device_id MUST fail closed
        reportedGapBoard = "Galileo";
        const ambigRes = await runSweep(
          ["--gateway-url", baseUrl, "--ledger", ambigVariantLedger, "--require-credentials", "--json"],
          { PT_ADMIN_TOKEN: token },
        );
        assert.equal(ambigRes.status, 1);
        const ambigJson = JSON.parse(ambigRes.stdout);
        assert.ok(ambigJson.issues.some((i) => i.source === "ledger:ambiguous_sensor_gap"));
      },
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("12) P0-2: registered generic-variant DMI pairs (MS-1T42 / Claw 7 AI+ A2VM, MS-1T8K / Claw A8 BZ2EM, Legion Go 8ASP2 / 83N0) pass both /v1/admin/stats and /v1/admin/diagnostics bundles cleanly", async () => {
  const nowSec = 1_798_300_000;
  const registeredDmis = [
    {
      code: "PT-MSI7-1T42",
      sys_vendor: "Micro-Star International Co., Ltd.",
      board_vendor: "Micro-Star International Co., Ltd.",
      board_name: "MS-1T42",
      product_name: "Claw 7 AI+ A2VM",
      handheld_model: "msi_claw_a1m",
    },
    {
      code: "PT-MSIA-1T8K",
      sys_vendor: "Micro-Star International Co., Ltd.",
      board_vendor: "Micro-Star International Co., Ltd.",
      board_name: "MS-1T8K",
      product_name: "Claw A8 BZ2EM",
      handheld_model: "msi_claw_a1m",
    },
    {
      code: "PT-LGO2-83N0",
      sys_vendor: "LENOVO",
      board_vendor: "LENOVO",
      board_name: "Legion Go 8ASP2",
      product_name: "83N0",
      handheld_model: "legion_go",
    },
  ];
  const bundlesByCode = new Map(
    registeredDmis.map((d) => {
      const b = makeCleanProductionBundle({
        dmi: {
          sys_vendor: d.sys_vendor,
          board_vendor: d.board_vendor,
          board_name: d.board_name,
          product_name: d.product_name,
        },
        device_variant: "generic_handheld",
        handheld_model: d.handheld_model,
      });
      return [d.code, b];
    }),
  );

  await withMockGateway(
    (url, _req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (url.pathname === "/v1/admin/stats") {
        res.end(
          JSON.stringify({
            ok: true,
            hardware_matrix: registeredDmis.map((d) => ({
              board_vendor: d.board_vendor,
              board_name: d.board_name,
              product_name: d.product_name,
              installs: 2,
            })),
            sensor_gaps: [],
          }),
        );
        return;
      }
      if (url.pathname === "/v1/admin/diagnostics") {
        res.end(
          JSON.stringify({
            ok: true,
            reports: registeredDmis.map((d, idx) => ({
              code: d.code,
              created_at: nowSec - (idx + 1) * 120,
              device_name: d.product_name,
            })),
          }),
        );
        return;
      }
      if (url.pathname.startsWith("/v1/admin/diagnostics/")) {
        const code = decodeURIComponent(url.pathname.split("/").pop());
        const bundle = bundlesByCode.get(code);
        if (bundle) {
          res.end(JSON.stringify(bundle));
          return;
        }
      }
      res.writeHead(404);
      res.end("{}");
    },
    async ({ baseUrl, token }) => {
      const res = await runSweep(
        ["--gateway-url", baseUrl, "--now", String(nowSec), "--require-credentials", "--json"],
        { PT_ADMIN_TOKEN: token },
      );
      assert.equal(res.status, 0, `Expected registered MSI/Lenovo generic-variant handhelds to pass, got: ${res.stdout} ${res.stderr}`);
      const report = JSON.parse(res.stdout);
      assert.equal(report.ok, true);
      assert.equal(report.checked_reports, 3);
      assert.deepEqual(report.issues, []);
    },
  );
});

test("13) P1-2: malformed /v1/admin/stats rows (hardware_matrix:[{}], sensor_gaps:[{}], and known-board sensor_gaps row missing missing_mask) fail explicitly with row index metadata", async () => {
  const cases = [
    {
      label: "hardware_matrix:[{}]",
      stats: { ok: true, hardware_matrix: [{}], sensor_gaps: [] },
      expectedField: "hardware_matrix",
      expectedIndex: 0,
    },
    {
      label: "sensor_gaps:[{}]",
      stats: { ok: true, hardware_matrix: [], sensor_gaps: [{}] },
      expectedField: "sensor_gaps",
      expectedIndex: 0,
    },
    {
      label: "sensor_gaps known board missing missing_mask",
      stats: {
        ok: true,
        hardware_matrix: [{ board_vendor: "Valve", board_name: "Galileo", product_name: "Galileo", installs: 5 }],
        sensor_gaps: [{ board_name: "Galileo", installs: 1 }],
      },
      expectedField: "sensor_gaps",
      expectedIndex: 0,
    },
  ];

  for (const tc of cases) {
    await withMockGateway(
      (url, _req, res) => {
        res.setHeader("Content-Type", "application/json");
        if (url.pathname === "/v1/admin/stats") {
          res.end(JSON.stringify(tc.stats));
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
        assert.equal(res.status, 1, `Expected ${tc.label} to block with exit 1, got: ${res.stdout}`);
        const report = JSON.parse(res.stdout);
        assert.equal(report.ok, false);
        const entryIssue = report.issues.find(
          (i) => i.source === "admin/stats:invalid_entry" && i.field === tc.expectedField && i.index === tc.expectedIndex,
        );
        assert.ok(entryIssue, `Expected admin/stats:invalid_entry for ${tc.label}, got: ${JSON.stringify(report.issues)}`);
      },
    );
  }
});

test("14) R4 P0-1: conflicting multi-field sensor_gap_dispositions (board_name vs rust_device_id/device_id/product/variant) and unregistered board_name with product tokens fail closed without cross-board leakage", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "pt-r4-p01-"));
  try {
    const cases = [
      {
        name: "Galileo + SteamDeckJupiter conflict against Galileo & F7A gaps",
        entry: {
          board_name: "Galileo",
          rust_device_id: "SteamDeckJupiter",
          missing_mask: "fan_rpm",
          status: "EXPECTED",
          summary: "conflicting board and rust_device_id must fail closed",
        },
        sensorGaps: [
          { board_name: "Galileo", missing_mask: "fan_rpm", installs: 1 },
          { board_name: "F7A", missing_mask: "fan_rpm", installs: 1 },
        ],
        expectedExit: 1,
        assertReport: (report) => {
          assert.ok(
            report.issues.some((i) => i.source === "ledger:conflicting_sensor_gap_identity"),
            `Expected ledger:conflicting_sensor_gap_identity in ${JSON.stringify(report.issues)}`,
          );
          for (const b of ["Galileo", "F7A"]) {
            assert.ok(
              report.issues.some((i) => i.source === "admin/stats:sensor_gaps" && i.board_name === b),
              `Conflicting ledger entry must NOT exempt ${b}: ${JSON.stringify(report.issues)}`,
            );
          }
        },
      },
      {
        name: "F7A + SteamDeckGalileo conflict against Galileo & F7A gaps",
        entry: {
          board_name: "F7A",
          rust_device_id: "SteamDeckGalileo",
          missing_mask: "fan_rpm",
          status: "EXPECTED",
          summary: "reverse conflicting board and rust_device_id must fail closed",
        },
        sensorGaps: [
          { board_name: "Galileo", missing_mask: "fan_rpm", installs: 1 },
          { board_name: "F7A", missing_mask: "fan_rpm", installs: 1 },
        ],
        expectedExit: 1,
        assertReport: (report) => {
          assert.ok(
            report.issues.some((i) => i.source === "ledger:conflicting_sensor_gap_identity"),
            `Expected ledger:conflicting_sensor_gap_identity in ${JSON.stringify(report.issues)}`,
          );
          for (const b of ["Galileo", "F7A"]) {
            assert.ok(
              report.issues.some((i) => i.source === "admin/stats:sensor_gaps" && i.board_name === b),
              `Conflicting ledger entry must NOT exempt ${b}: ${JSON.stringify(report.issues)}`,
            );
          }
        },
      },
      {
        name: "unregistered board_name NEWBOARD-912 Galileo must NOT match Galileo via product token",
        entry: {
          board_name: "NEWBOARD-912 Galileo",
          missing_mask: "fan_rpm",
          status: "EXPECTED",
          summary: "unregistered concrete board_name embedding product word must be rejected",
        },
        sensorGaps: [{ board_name: "Galileo", missing_mask: "fan_rpm", installs: 1 }],
        expectedExit: 1,
        assertReport: (report) => {
          assert.ok(
            report.issues.some((i) => i.source === "ledger:invalid_sensor_gap"),
            `Expected ledger:invalid_sensor_gap for NEWBOARD-912 Galileo in ${JSON.stringify(report.issues)}`,
          );
          assert.ok(
            report.issues.some((i) => i.source === "admin/stats:sensor_gaps" && i.board_name === "Galileo"),
            `Unregistered board_name must NOT exempt real Galileo gap: ${JSON.stringify(report.issues)}`,
          );
        },
      },
      {
        name: "consistent Galileo + SteamDeckGalileo preserves genuine F7G same-device alias",
        entry: {
          board_name: "Galileo",
          rust_device_id: "SteamDeckGalileo",
          missing_mask: "fan_rpm",
          status: "EXPECTED",
          summary: "consistent Galileo + SteamDeckGalileo disposition",
        },
        sensorGaps: [{ board_name: "F7G", missing_mask: "fan_rpm", installs: 1 }],
        expectedExit: 0,
        assertReport: (report) => {
          assert.equal(report.ok, true);
          assert.deepEqual(report.issues, []);
        },
      },
      {
        name: "consistent Galileo + SteamDeckGalileo blocks distinct physical motherboard F7A",
        entry: {
          board_name: "Galileo",
          rust_device_id: "SteamDeckGalileo",
          missing_mask: "fan_rpm",
          status: "EXPECTED",
          summary: "consistent Galileo + SteamDeckGalileo disposition",
        },
        sensorGaps: [{ board_name: "F7A", missing_mask: "fan_rpm", installs: 1 }],
        expectedExit: 1,
        assertReport: (report) => {
          assert.equal(report.issues.length, 1);
          assert.equal(report.issues[0].source, "admin/stats:sensor_gaps");
          assert.equal(report.issues[0].device_id, "SteamDeckJupiter");
          assert.equal(report.issues[0].board_name, "F7A");
        },
      },
      {
        name: "conflicting device_id vs rust_device_id and board_name vs variant fail closed",
        entry: {
          device_id: "SteamDeckGalileo",
          rust_device_id: "SteamDeckJupiter",
          variant: "rog_ally",
          missing_mask: "fan_rpm",
          status: "EXPECTED",
          summary: "multi-field conflict",
        },
        sensorGaps: [{ board_name: "Galileo", missing_mask: "fan_rpm", installs: 1 }],
        expectedExit: 1,
        assertReport: (report) => {
          assert.ok(report.issues.some((i) => i.source === "ledger:conflicting_sensor_gap_identity"));
          assert.ok(report.issues.some((i) => i.source === "admin/stats:sensor_gaps" && i.board_name === "Galileo"));
        },
      },
    ];

    for (let idx = 0; idx < cases.length; idx++) {
      const tc = cases[idx];
      const ledgerPath = path.join(tmpDir, `p01_${idx}.json`);
      writeFileSync(
        ledgerPath,
        JSON.stringify({
          version: 1,
          dispositions: [],
          sensor_gap_dispositions: [tc.entry],
        }),
      );
      await withMockGateway(
        (url, _req, res) => {
          res.setHeader("Content-Type", "application/json");
          if (url.pathname === "/v1/admin/stats") {
            res.end(JSON.stringify({ ok: true, hardware_matrix: [], sensor_gaps: tc.sensorGaps }));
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
          const res = await runSweep(
            ["--gateway-url", baseUrl, "--ledger", ledgerPath, "--require-credentials", "--json"],
            { PT_ADMIN_TOKEN: token },
          );
          assert.equal(res.status, tc.expectedExit, `${tc.name}: expected exit ${tc.expectedExit}, got ${res.status}: ${res.stdout}`);
          tc.assertReport(JSON.parse(res.stdout));
        },
      );
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("15) R4 P0-2: VERIFIED ledger entries require a valid replayable device fixture under tests/fixtures/devices/*.json and reject package.json / AGENTS.md", async () => {
  const nowSec = 1_798_300_000;
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "pt-r4-p02-"));
  const anomalyBundle = makeCleanProductionBundle({
    database: {
      timeline: { journal_mode: "wal", auto_vacuum: 2, page_size: 4096, freelist_count: 8, bytes: 35_651_584 },
      battery_health: { daily_rows: 10 },
      io_stats: { last_open_staged_copy_bytes: 35_651_584, health_writes_count: 1 },
    },
  });

  try {
    const cases = [
      {
        fixture: "tests/fixtures/devices/rog_xbox_ally_x_plugged.json",
        expectedExit: 0,
        expectedDownloads: 0,
        expectedIssueSource: null,
      },
      {
        fixture: "tests/fixtures/devices/does_not_exist.json",
        expectedExit: 1,
        expectedDownloads: 1,
        expectedIssueSource: "ledger:missing_fixture",
      },
      {
        fixture: "package.json",
        expectedExit: 1,
        expectedDownloads: 1,
        expectedIssueSource: "ledger:invalid_fixture",
      },
      {
        fixture: "AGENTS.md",
        expectedExit: 1,
        expectedDownloads: 1,
        expectedIssueSource: "ledger:invalid_fixture",
      },
      {
        fixture: "tests/fixtures/hardware_ground_truth.json",
        expectedExit: 1,
        expectedDownloads: 1,
        expectedIssueSource: "ledger:invalid_fixture",
      },
    ];

    for (let idx = 0; idx < cases.length; idx++) {
      const tc = cases[idx];
      let bundleDownloads = 0;
      const ledgerPath = path.join(tmpDir, `p02_${idx}.json`);
      writeFileSync(
        ledgerPath,
        JSON.stringify({
          version: 1,
          dispositions: [
            {
              code: "PT-FIXD-0014",
              status: "VERIFIED",
              version_reported: "0.7.0-rc.2",
              fix_commit: "b2dc32b",
              fixture: tc.fixture,
              summary: `Testing fixture reference ${tc.fixture}`,
            },
          ],
        }),
      );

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
            bundleDownloads += 1;
            res.end(JSON.stringify(anomalyBundle));
            return;
          }
          res.writeHead(404);
          res.end("{}");
        },
        async ({ baseUrl, token }) => {
          const res = await runSweep(
            ["--gateway-url", baseUrl, "--ledger", ledgerPath, "--now", String(nowSec), "--require-credentials", "--json"],
            { PT_ADMIN_TOKEN: token },
          );
          assert.equal(res.status, tc.expectedExit, `fixture=${tc.fixture} expected exit ${tc.expectedExit}, got ${res.status}: ${res.stdout}`);
          assert.equal(bundleDownloads, tc.expectedDownloads, `fixture=${tc.fixture} expected ${tc.expectedDownloads} downloads, got ${bundleDownloads}`);
          const report = JSON.parse(res.stdout);
          if (tc.expectedExit === 0) {
            assert.equal(report.ok, true);
            assert.equal(report.dispositioned_reports, 1);
          } else {
            assert.equal(report.ok, false);
            assert.ok(
              report.issues.some((i) => i.source === tc.expectedIssueSource),
              `Expected ${tc.expectedIssueSource} for ${tc.fixture} in ${JSON.stringify(report.issues)}`,
            );
            assert.ok(
              report.issues.some((i) => i.source === "admin/diagnostics:anomalies" && i.code === "PT-FIXD-0014"),
              `Invalid/missing VERIFIED fixture ${tc.fixture} must not skip auditing PT-FIXD-0014: ${JSON.stringify(report.issues)}`,
            );
          }
        },
      );
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("16) R4 P1-2: malformed hardware_matrix board_name (missing/null), non-string platform.dmi.board_name ([], false, 0), and HTTP 200 ok:false admin payloads all fail closed", async () => {
  const nowSec = 1_798_300_000;

  // 16A: hardware_matrix missing board_name or board_name: null paired with known product_name
  for (const badHwRow of [{ product_name: "Galileo" }, { board_name: null, product_name: "Galileo" }]) {
    await withMockGateway(
      (url, _req, res) => {
        res.setHeader("Content-Type", "application/json");
        if (url.pathname === "/v1/admin/stats") {
          res.end(JSON.stringify({ ok: true, hardware_matrix: [badHwRow], sensor_gaps: [] }));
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
        assert.equal(res.status, 1, `Expected hardware_matrix row ${JSON.stringify(badHwRow)} to exit 1: ${res.stdout}`);
        const report = JSON.parse(res.stdout);
        assert.equal(report.ok, false);
        assert.ok(
          report.issues.some((i) => i.source === "admin/stats:invalid_entry" && i.field === "hardware_matrix" && i.index === 0),
          `Expected admin/stats:invalid_entry for ${JSON.stringify(badHwRow)}, got: ${JSON.stringify(report.issues)}`,
        );
      },
    );
  }

  // 16B: report bundle with known product_name and corrupted platform.dmi.board_name ([], false, 0)
  for (const badBoardVal of [[], false, 0]) {
    const malformedDmiBundle = makeCleanProductionBundle();
    malformedDmiBundle.platform.dmi.board_name = badBoardVal;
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
              reports: [{ code: "PT-BDMI-0001", created_at: nowSec - 60, device_name: "ROG Xbox Ally X" }],
            }),
          );
          return;
        }
        if (url.pathname === "/v1/admin/diagnostics/PT-BDMI-0001") {
          res.end(JSON.stringify(malformedDmiBundle));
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
        assert.equal(res.status, 1, `Expected platform.dmi.board_name=${JSON.stringify(badBoardVal)} to exit 1: ${res.stdout}`);
        const report = JSON.parse(res.stdout);
        assert.equal(report.ok, false);
        assert.ok(
          report.issues.some((i) => i.source === "admin/diagnostics:malformed_bundle" && i.code === "PT-BDMI-0001"),
          `Expected admin/diagnostics:malformed_bundle for board_name=${JSON.stringify(badBoardVal)}, got: ${JSON.stringify(report.issues)}`,
        );
      },
    );
  }

  // 16C: HTTP 200 with explicit ok:false + empty arrays on /v1/admin/stats, /v1/admin/diagnostics, or both
  const endpointFailureCases = [
    {
      label: "stats ok:false with empty arrays",
      stats: { ok: false, hardware_matrix: [], sensor_gaps: [] },
      diags: { ok: true, reports: [] },
      expectedSources: ["admin/stats:endpoint_failed"],
    },
    {
      label: "diagnostics ok:false with empty reports",
      stats: { ok: true, hardware_matrix: [], sensor_gaps: [] },
      diags: { ok: false, reports: [] },
      expectedSources: ["admin/diagnostics:endpoint_failed"],
    },
    {
      label: "both admin endpoints ok:false with empty arrays",
      stats: { ok: false, hardware_matrix: [], sensor_gaps: [] },
      diags: { ok: false, reports: [] },
      expectedSources: ["admin/stats:endpoint_failed", "admin/diagnostics:endpoint_failed"],
    },
  ];
  for (const tc of endpointFailureCases) {
    await withMockGateway(
      (url, _req, res) => {
        res.setHeader("Content-Type", "application/json");
        if (url.pathname === "/v1/admin/stats") {
          res.end(JSON.stringify(tc.stats));
          return;
        }
        if (url.pathname === "/v1/admin/diagnostics") {
          res.end(JSON.stringify(tc.diags));
          return;
        }
        res.writeHead(404);
        res.end("{}");
      },
      async ({ baseUrl, token }) => {
        const res = await runSweep(["--gateway-url", baseUrl, "--require-credentials", "--json"], {
          PT_ADMIN_TOKEN: token,
        });
        assert.equal(res.status, 1, `Expected ${tc.label} to exit 1: ${res.stdout}`);
        const report = JSON.parse(res.stdout);
        assert.equal(report.ok, false);
        for (const expectedSource of tc.expectedSources) {
          assert.ok(
            report.issues.some((i) => i.source === expectedSource),
            `Expected ${expectedSource} for ${tc.label}, got: ${JSON.stringify(report.issues)}`,
          );
        }
      },
    );
  }
});

test("17) R5 P0-1: VERIFIED ledger entries strictly validate replayable device fixture structure (DMI, positive int physical_cores, power_supply sysfs_tree) and never skip report download/audit on corrupt device JSONs", async () => {
  const nowSec = 1_798_300_000;
  const tmpRepo = mkdtempSync(path.join(os.tmpdir(), "pt-r5-p01-repo-"));
  const devicesDir = path.join(tmpRepo, "tests", "fixtures", "devices");
  const docsVerifDir = path.join(tmpRepo, "docs", "verification");
  mkdirSync(devicesDir, { recursive: true });
  mkdirSync(docsVerifDir, { recursive: true });

  writeFileSync(path.join(tmpRepo, "package.json"), readFileSync(path.join(ROOT, "package.json"), "utf8"));
  writeFileSync(path.join(tmpRepo, "AGENTS.md"), "# Agent instructions\n");
  writeFileSync(
    path.join(devicesDir, "rog_xbox_ally_x_plugged.json"),
    readFileSync(path.join(ROOT, "tests", "fixtures", "devices", "rog_xbox_ally_x_plugged.json"), "utf8"),
  );
  writeFileSync(
    path.join(devicesDir, "empty_device.json"),
    JSON.stringify({ platform: {}, sysfs_tree: {} }),
  );
  writeFileSync(
    path.join(devicesDir, "corrupt_dmi_cores.json"),
    JSON.stringify({
      platform: { dmi: { board_name: false }, physical_cores: "broken" },
      sysfs_tree: {},
    }),
  );
  writeFileSync(
    path.join(devicesDir, "bool_cores_empty_sysfs.json"),
    JSON.stringify({
      expected_supply: "external",
      platform: {
        dmi: { board_name: "RC73XA", product_name: "ROG Xbox Ally X RC73XA_RC73XA" },
        physical_cores: true,
      },
      sysfs_tree: {},
    }),
  );
  writeFileSync(
    path.join(devicesDir, "unregistered_board_fixture.json"),
    JSON.stringify({
      expected_supply: "battery",
      platform: {
        dmi: { board_name: "TOTALLY-FAKE-BOARD-999", product_name: "Mystery Box" },
        physical_cores: 8,
      },
      sysfs_tree: { "class/power_supply/BAT0/status": "Discharging" },
    }),
  );

  const anomalyBundle = makeCleanProductionBundle({
    database: {
      timeline: { journal_mode: "wal", auto_vacuum: 2, page_size: 4096, freelist_count: 8, bytes: 35_651_584 },
      battery_health: { daily_rows: 10 },
      io_stats: { last_open_staged_copy_bytes: 35_651_584, health_writes_count: 1 },
    },
  });

  try {
    const tableCases = [
      {
        label: "valid real ROG device fixture",
        fixture: "tests/fixtures/devices/rog_xbox_ally_x_plugged.json",
        expectedExit: 0,
        expectedDownloads: 0,
        expectedIssueSource: null,
      },
      {
        label: "package.json",
        fixture: "package.json",
        expectedExit: 1,
        expectedDownloads: 1,
        expectedIssueSource: "ledger:invalid_fixture",
      },
      {
        label: "AGENTS.md",
        fixture: "AGENTS.md",
        expectedExit: 1,
        expectedDownloads: 1,
        expectedIssueSource: "ledger:invalid_fixture",
      },
      {
        label: "non-existent device fixture",
        fixture: "tests/fixtures/devices/does_not_exist.json",
        expectedExit: 1,
        expectedDownloads: 1,
        expectedIssueSource: "ledger:missing_fixture",
      },
      {
        label: "{\"platform\":{},\"sysfs_tree\":{}}",
        fixture: "tests/fixtures/devices/empty_device.json",
        expectedExit: 1,
        expectedDownloads: 1,
        expectedIssueSource: "ledger:invalid_fixture",
      },
      {
        label: "board_name:false & physical_cores:\"broken\"",
        fixture: "tests/fixtures/devices/corrupt_dmi_cores.json",
        expectedExit: 1,
        expectedDownloads: 1,
        expectedIssueSource: "ledger:invalid_fixture",
      },
      {
        label: "boolean physical_cores & empty sysfs_tree",
        fixture: "tests/fixtures/devices/bool_cores_empty_sysfs.json",
        expectedExit: 1,
        expectedDownloads: 1,
        expectedIssueSource: "ledger:invalid_fixture",
      },
      {
        label: "unregistered board_name inside devices/*.json",
        fixture: "tests/fixtures/devices/unregistered_board_fixture.json",
        expectedExit: 1,
        expectedDownloads: 1,
        expectedIssueSource: "ledger:invalid_fixture",
      },
    ];

    for (let idx = 0; idx < tableCases.length; idx++) {
      const tc = tableCases[idx];
      let bundleDownloads = 0;
      const ledgerPath = path.join(docsVerifDir, `r5_p01_${idx}.json`);
      writeFileSync(
        ledgerPath,
        JSON.stringify({
          version: 1,
          dispositions: [
            {
              code: "PT-R5P0-0001",
              status: "VERIFIED",
              version_reported: "0.7.0-rc.3",
              fix_commit: "b2dc32b",
              fixture: tc.fixture,
              summary: `R5 P0-1 fixture check: ${tc.label}`,
            },
          ],
        }),
      );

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
                reports: [{ code: "PT-R5P0-0001", created_at: nowSec - 600, device_name: "ROG Xbox Ally X" }],
              }),
            );
            return;
          }
          if (url.pathname === "/v1/admin/diagnostics/PT-R5P0-0001") {
            bundleDownloads += 1;
            res.end(JSON.stringify(anomalyBundle));
            return;
          }
          res.writeHead(404);
          res.end("{}");
        },
        async ({ baseUrl, token }) => {
          const res = await runSweep(
            [
              "--gateway-url",
              baseUrl,
              "--repo-root",
              tmpRepo,
              "--ledger",
              ledgerPath,
              "--now",
              String(nowSec),
              "--require-credentials",
              "--json",
            ],
            { PT_ADMIN_TOKEN: token },
          );
          assert.equal(
            res.status,
            tc.expectedExit,
            `${tc.label} (${tc.fixture}) expected exit ${tc.expectedExit}, got ${res.status}: ${res.stdout}`,
          );
          assert.equal(
            bundleDownloads,
            tc.expectedDownloads,
            `${tc.label} (${tc.fixture}) expected ${tc.expectedDownloads} report downloads, got ${bundleDownloads}`,
          );
          const report = JSON.parse(res.stdout);
          if (tc.expectedExit === 0) {
            assert.equal(report.ok, true);
            assert.equal(report.dispositioned_reports, 1);
            assert.equal(report.checked_reports, 0);
            assert.deepEqual(report.issues, []);
          } else {
            assert.equal(report.ok, false);
            assert.equal(report.checked_reports, 1);
            assert.ok(
              report.issues.some((i) => i.source === tc.expectedIssueSource),
              `${tc.label}: expected ${tc.expectedIssueSource}, got ${JSON.stringify(report.issues)}`,
            );
            assert.ok(
              report.issues.some(
                (i) =>
                  i.source === "admin/diagnostics:anomalies" &&
                  i.code === "PT-R5P0-0001" &&
                  i.findings.some((f) => f.rule_id === "ANOM-DB-07"),
              ),
              `${tc.label}: invalid VERIFIED entry must still download and audit PT-R5P0-0001 (ANOM-DB-07), got ${JSON.stringify(report.issues)}`,
            );
          }
        },
      );
    }

    // Sensor-gap VERIFIED entry referencing empty_device.json must also fail closed and keep gap undisposed
    const badGapLedgerPath = path.join(docsVerifDir, "r5_p01_gap.json");
    writeFileSync(
      badGapLedgerPath,
      JSON.stringify({
        version: 1,
        dispositions: [],
        sensor_gap_dispositions: [
          {
            board_name: "RC73XA",
            missing_mask: "0x04",
            status: "VERIFIED",
            fixture: "tests/fixtures/devices/empty_device.json",
            summary: "Corrupt fixture must not authorize VERIFIED sensor gap",
          },
        ],
      }),
    );
    await withMockGateway(
      (url, _req, res) => {
        res.setHeader("Content-Type", "application/json");
        if (url.pathname === "/v1/admin/stats") {
          res.end(
            JSON.stringify({
              ok: true,
              hardware_matrix: [{ board_name: "RC73XA", product_name: "ROG Xbox Ally X RC73XA_RC73XA", installs: 3 }],
              sensor_gaps: [{ board_name: "RC73XA", missing_mask: "0x04", installs: 3 }],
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
        const res = await runSweep(
          ["--gateway-url", baseUrl, "--repo-root", tmpRepo, "--ledger", badGapLedgerPath, "--require-credentials", "--json"],
          { PT_ADMIN_TOKEN: token },
        );
        assert.equal(res.status, 1);
        const report = JSON.parse(res.stdout);
        assert.ok(report.issues.some((i) => i.source === "ledger:invalid_fixture"));
        assert.ok(report.issues.some((i) => i.source === "admin/stats:sensor_gaps" && i.board_name === "RC73XA"));
      },
    );
  } finally {
    rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test("18) R5 P1-2: production bundle identity strictly uses platform.dmi and never falls back to legacy hardware.dmi to mask broken identity or ANOM-UI-11", async () => {
  const nowSec = 1_798_300_000;
  const validRogDmi = {
    sys_vendor: "ASUSTeK COMPUTER INC.",
    board_name: "RC73XA",
    product_name: "ROG Xbox Ally X RC73XA_RC73XA",
  };

  const buildMismatchedVariantRogBundle = (mutatePlatform) => {
    const doc = makeCleanProductionBundle();
    doc.hardware = { dmi: { ...validRogDmi } };
    doc.bug_troubleshooting.frontend.frontend_probe.rendered_state.device_variant = "steam_deck";
    mutatePlatform(doc);
    return doc;
  };

  const cases = [
    {
      label: "valid ROG platform.dmi + valid ROG hardware.dmi + rendered steam_deck -> ANOM-UI-11",
      bundle: buildMismatchedVariantRogBundle(() => {}),
      expectFinding: "ANOM-UI-11",
      expectMalformedField: null,
    },
    {
      label: "empty platform.dmi ({}) + valid ROG hardware.dmi + rendered steam_deck -> malformed_bundle",
      bundle: buildMismatchedVariantRogBundle((doc) => {
        doc.platform.dmi = {};
      }),
      expectFinding: null,
      expectMalformedField: "platform.dmi",
    },
    {
      label: "null platform.dmi + valid ROG hardware.dmi + rendered steam_deck -> malformed_bundle",
      bundle: buildMismatchedVariantRogBundle((doc) => {
        doc.platform.dmi = null;
      }),
      expectFinding: null,
      expectMalformedField: "platform.dmi",
    },
    {
      label: "missing platform.dmi + valid ROG hardware.dmi + rendered steam_deck -> malformed_bundle",
      bundle: buildMismatchedVariantRogBundle((doc) => {
        delete doc.platform.dmi;
      }),
      expectFinding: null,
      expectMalformedField: "platform.dmi",
    },
    {
      label: "missing platform object + valid ROG hardware.dmi + rendered steam_deck -> malformed_bundle",
      bundle: buildMismatchedVariantRogBundle((doc) => {
        delete doc.platform;
      }),
      expectFinding: null,
      expectMalformedField: "platform",
    },
  ];

  for (const tc of cases) {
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
              reports: [{ code: "PT-R5P1-0002", created_at: nowSec - 120, device_name: "ROG Xbox Ally X" }],
            }),
          );
          return;
        }
        if (url.pathname === "/v1/admin/diagnostics/PT-R5P1-0002") {
          res.end(JSON.stringify(tc.bundle));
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
        assert.equal(res.status, 1, `${tc.label}: expected exit 1, got ${res.status}: ${res.stdout}`);
        const report = JSON.parse(res.stdout);
        assert.equal(report.ok, false);
        assert.equal(report.checked_reports, 1);
        if (tc.expectFinding) {
          assert.ok(
            report.issues.some(
              (i) =>
                i.source === "admin/diagnostics:anomalies" &&
                i.code === "PT-R5P1-0002" &&
                i.findings.some((f) => f.rule_id === tc.expectFinding),
            ),
            `${tc.label}: expected ${tc.expectFinding}, got ${JSON.stringify(report.issues)}`,
          );
        }
        if (tc.expectMalformedField) {
          assert.ok(
            report.issues.some(
              (i) =>
                i.source === "admin/diagnostics:malformed_bundle" &&
                i.code === "PT-R5P1-0002" &&
                i.field === tc.expectMalformedField,
            ),
            `${tc.label}: expected malformed_bundle(${tc.expectMalformedField}), got ${JSON.stringify(report.issues)}`,
          );
        }
      },
    );
  }
});
