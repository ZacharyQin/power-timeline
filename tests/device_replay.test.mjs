import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { importSource } from "./helpers/import_source.mjs";
import { auditGamepadCcBitBinding, expectedReplayBundleNames, loadReplayedDevices, resolveReplayedDevicesDir } from "./helpers/replayed_devices.mjs";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadRun, runArtifacts, sourceFingerprint } from "../scripts/run-contract.mjs";

const { resolveDeviceVisualProfile, isSlotlessHandheldModel } = await importSource("deviceVisualProfile.ts");
const { deriveStageModel, deriveKpiRail, deriveUsbCableView, deriveCoreBarsLayout } = await importSource("qamHardwareState.ts");
const { computeBlueprintCellFill, deriveAdapterDisplayText, deriveBatteryPackView } = await importSource("powerStatus.ts");
const { rememberDisplayedIcon, resetRememberedIcons } = await importSource("iconCache.ts");
import { zhCn } from "../src/locales/zh-cn.ts";
import { en } from "../src/locales/en.ts";

const GROUND_TRUTH = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "fixtures/hardware_ground_truth.json"), "utf8"),
);
const BY_RUST_ID = new Map(GROUND_TRUTH.devices.map((d) => [d.rust_device_id, d]));

const tr = (key, params) => {
  let out = en[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v));
  }
  return out;
};

const trZh = (key, params) => {
  let out = zhCn[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v));
  }
  return out;
};

test("multi-device corpus consumes 100% real Rust replayed snapshots without hand-crafted fake topo or sample", () => {
  const expectedNames = expectedReplayBundleNames();
  const bundles = loadReplayedDevices();
  assert.equal(bundles.length, expectedNames.length, `expected ${expectedNames.length} replayed Rust device bundles, got ${bundles.length}`);
  assert.deepEqual(bundles.map((b) => `${b.slug}.replayed.json`).sort(), expectedNames);

  for (const bundle of bundles) {
    const { fixture_file: file, expected_supply: expectedSupply, snapshot, power_info: powerInfo, topology: topo, gamepads } = bundle;
    const truth = BY_RUST_ID.get(bundle.spec_id);
    assert.ok(truth, `missing hardware_ground_truth.json entry for Rust DeviceId ${bundle.spec_id} (${file})`);

    const boardModel = topo?.internal?.board?.model ?? "";
    const slotless = isSlotlessHandheldModel(boardModel);
    assert.equal(slotless, truth.is_slotless, `slotless mismatch on ${file} (${boardModel})`);

    const profile = resolveDeviceVisualProfile(topo, "classic");
    assert.equal(profile.variant, truth.variant, `variant mismatch on ${file}`);

    const stage = deriveStageModel(snapshot, powerInfo, topo);
    if (slotless) {
      assert.equal(stage.hasTf, false, `slotless handheld ${file} must not expose TF node`);
      assert.equal(topo.internal.tf_card, null, `slotless handheld ${file} must null out tf_card`);
    }

    // Real Rust -> TS USB-C & supply invariants (catches false external peripherals, false reverse 5V, missing charger icon)
    assert.equal(snapshot.sample.supply, expectedSupply, `sample.supply mismatch on ${file}`);
    if (expectedSupply === "battery") {
      assert.equal(topo.usb_c.peripherals.length, 0, `unplugged ${file} leaked internal USB peripheral`);
      assert.equal(topo.usb_c.is_reverse_power, false, `unplugged ${file} falsely reported reverse 5V`);
      assert.equal(topo.usb_c.is_direct_charger, false, `unplugged ${file} falsely reported direct charger`);
      assert.ok(!stage.activeNodes.includes("charger"), `unplugged ${file} must not render charger node`);
      assert.ok(!stage.activeNodes.includes("cable"), `unplugged ${file} must not render cable node`);
      assert.equal(
        deriveAdapterDisplayText(snapshot.sample.supply, powerInfo.adapter, tr),
        tr("power.unplugged"),
        `unplugged ${file} adapter label must say Unplugged`,
      );
    } else if (expectedSupply === "external") {
      const hasDockOrDisplay = Boolean(topo.usb_c.dock?.present) || (topo.usb_c.displays?.length ?? 0) > 0;
      if (!hasDockOrDisplay && (topo.usb_c.peripherals?.length ?? 0) === 0) {
        assert.equal(topo.usb_c.is_direct_charger, true, `plugged-in ${file} must set is_direct_charger=true`);
        assert.ok(stage.activeNodes.includes("charger"), `plugged-in ${file} must activate charger node`);
      }
      const cable = deriveUsbCableView(stage, snapshot.sample, snapshot.power_flow, powerInfo);
      assert.ok(cable.pillText.length > 0, `plugged-in ${file} must render non-empty USB cable pillText`);
      assert.notEqual(
        deriveAdapterDisplayText(snapshot.sample.supply, powerInfo.adapter, tr),
        tr("power.unplugged"),
        `plugged-in ${file} must never fall back to Unplugged`,
      );
    }

    // Real Rust -> TS CPU core bar parity
    const coresW = snapshot.power_flow?.cores_w ?? [];
    assert.ok(coresW.length >= 4 && coresW.length <= 16, `unexpected cores_w length ${coresW.length} on ${file}`);
    if (snapshot.sample.cores_w) {
      assert.equal(coresW.length, truth.physical_cores, `active cores_w length on ${file} must equal physical_cores=${truth.physical_cores}`);
    }
    const barSlots = deriveCoreBarsLayout(coresW.length);
    assert.equal(barSlots.length, coresW.length);
    assert.ok(barSlots.at(-1).barX + barSlots.at(-1).barWidth <= 326, `core bars overflow 330px SVG on ${file}`);

    // Real Rust -> TS battery pack & internal gamepad deduplication
    assert.equal(powerInfo.battery.series_cells, truth.series_cells, `series_cells mismatch on ${file}`);
    assert.equal(powerInfo.battery.sailing_supported, truth.is_steam_deck, `sailing_supported mismatch on ${file}`);
    const internalPads = gamepads.filter((g) => g.transport === "internal");
    assert.equal(internalPads.length, 1, `expected 1 deduplicated internal gamepad on ${file}, got ${internalPads.length}`);

    const kpi = deriveKpiRail(snapshot, powerInfo, tr);
    assert.notEqual(kpi.mainWatts, "—", `KPI mainWatts must not be blank on ${file}`);
  }
});

test("cross-device invariants: external PD never says Unplugged, multi-series battery packs adapt, and 4..16 core bars never overflow 330px SVG", async () => {
  assert.equal(
    deriveAdapterDisplayText("external", { protocol: "PD", voltage_v: null, current_a: 3.0, limit_w: null }, trZh),
    "PD · 3.0A",
  );
  assert.equal(
    deriveAdapterDisplayText("external", { protocol: null, voltage_v: null, current_a: null, limit_w: null }, trZh),
    "外接供电",
  );
  assert.equal(
    deriveAdapterDisplayText("external", { protocol: "PD", voltage_v: 15, current_a: 3, limit_w: 45 }, tr),
    "45W",
  );
  assert.equal(
    deriveAdapterDisplayText("battery", { protocol: null, voltage_v: null, current_a: null, limit_w: null }, trZh),
    "未接",
  );

  const deckPack = deriveBatteryPackView({ pack_layout: "deck_l_2s1p", series_cells: 2, sailing_supported: true, voltage_v: 8.2 }, trZh);
  assert.equal(deckPack.isDeckLPack, true);
  assert.equal(deckPack.sailingSupported, true);
  assert.equal(deckPack.title, "双电芯 L 型模组（2S1P）");

  const allyPack = deriveBatteryPackView({ pack_layout: "rect_pack", series_cells: 4, sailing_supported: false, voltage_v: 17.18 }, trZh);
  assert.equal(allyPack.isDeckLPack, false);
  assert.equal(allyPack.sailingSupported, false);
  assert.equal(allyPack.title, "4 串锂电模组（4S）");
  assert.equal(allyPack.cells.length, 4);
  for (let i = 0; i < allyPack.cells.length; i++) {
    const c = allyPack.cells[i];
    assert.ok(c.x >= 22 && c.x + c.width <= 367, `cell ${i} out of SVG pack frame`);
    if (i > 0) {
      const prev = allyPack.cells[i - 1];
      assert.ok(c.x > prev.x + prev.width, `cell ${i} overlaps previous cell`);
    }
  }

  for (const count of [4, 6, 8, 12, 16]) {
    const slots = deriveCoreBarsLayout(count);
    assert.equal(slots.length, count);
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      assert.ok(s.barX >= 34, `core ${i}/${count} overflows left axis (${s.barX})`);
      assert.ok(s.barX + s.barWidth <= 326, `core ${i}/${count} overflows 330px SVG right edge (${s.barX + s.barWidth})`);
      assert.ok(s.labelFontSize >= 6.2, `core label font below legibility floor`);
      if (i > 0) {
        const prev = slots[i - 1];
        assert.ok(s.barX > prev.barX + prev.barWidth + 1.5, `core ${i}/${count} collides with previous bar`);
      }
    }
  }

  resetRememberedIcons();
  let calls = 0;
  const fakeSave = async () => {
    calls += 1;
    return { stored: false, skipped: true, reason: "curl: (22) The requested URL returned error: 404" };
  };
  const first = await rememberDisplayedIcon("999999", "1", "https://cdn.cloudflare.steamstatic.com/missing.ico", fakeSave);
  assert.equal(first.stored, false);
  const second = await rememberDisplayedIcon("999999", "1", "https://cdn.cloudflare.steamstatic.com/missing.ico", fakeSave);
  assert.equal(second, undefined);
  assert.equal(calls, 1, "permanent 404 structured skip must not re-invoke backend RPC");
  resetRememberedIcons();
});

test("teardown battery blueprints cover horizontal, stepped, U-bridge, and vertical handheld packs within 388x164 SVG bounds", () => {
  const cases = [
    { model: "Galileo", layout: "deck_l_2s1p", series: 2, cl: true, sail: true, orient: "deck_l", boxes: 0 },
    { model: "Claw A1M", layout: "rect_pack", series: 4, cl: true, sail: false, orient: "horizontal", boxes: 3 },
    { model: "Claw 8 AI+ A2VM", layout: "rect_pack", series: 4, cl: true, sail: false, orient: "horizontal", boxes: 3 },
    { model: "ROG Ally RC71L", layout: "rect_pack", series: 4, cl: true, sail: false, orient: "horizontal", boxes: 3 },
    { model: "ROG Xbox Ally X RC73XA", layout: "rect_pack", series: 4, cl: true, sail: false, orient: "horizontal", boxes: 4 },
    { model: "ROG Xbox Ally RC73YA", layout: "rect_pack", series: 3, cl: true, sail: false, orient: "horizontal", boxes: 3 },
    { model: "83E1", layout: "rect_pack", series: 2, cl: false, sail: false, orient: "horizontal", boxes: 2 },
    { model: "83N6", layout: "rect_pack", series: 3, cl: true, sail: false, orient: "vertical", boxes: 2 },
    { model: "ZOTAC GAMING ZONE", layout: "rect_pack", series: 3, cl: false, sail: false, orient: "vertical", boxes: 3 },
    { model: "AYANEO NEXT", layout: "rect_pack", series: 3, cl: false, sail: false, orient: "vertical", boxes: 2 },
  ];
  for (const c of cases) {
    const view = deriveBatteryPackView({
      board_model: c.model,
      pack_layout: c.layout,
      series_cells: c.series,
      charge_limit_supported: c.cl,
      sailing_supported: c.sail,
      voltage_v: c.series * 3.85,
    }, trZh);
    assert.equal(view.orientation, c.orient, `orientation mismatch for ${c.model}`);
    assert.equal(view.chargeLimitSupported, c.cl, `chargeLimitSupported mismatch for ${c.model}`);
    assert.equal(view.sailingSupported, c.sail, `sailingSupported mismatch for ${c.model}`);
    assert.equal(view.cellBoxes.length, c.boxes, `cellBoxes length mismatch for ${c.model}`);
    for (const box of view.cellBoxes) {
      assert.ok(box.x >= 14 && box.x + box.width <= 374, `${c.model} cell x out of bounds: ${JSON.stringify(box)}`);
      assert.ok(box.y >= 10 && box.y + box.height <= 156, `${c.model} cell y out of bounds: ${JSON.stringify(box)}`);
    }
    if (c.model === "Claw A1M") {
      assert.ok(view.cellBoxes[1].y < view.cellBoxes[0].y, "MSI Claw center stepped cell must protrude above side wings");
    }
    if (c.model === "ROG Ally RC71L") {
      assert.ok(view.cellBoxes[1].y > view.cellBoxes[0].y, "ROG Ally RC71L center bridge must dip below side towers");
    }
    if (c.model === "ZOTAC GAMING ZONE") {
      assert.ok(view.cellBoxes[0].y < view.cellBoxes[1].y && view.cellBoxes[1].y < view.cellBoxes[2].y, "ZOTAC ZONE 3 pouches must stack vertically");
    }
  }
});

test("multi-cell battery packs discharge synchronously per cell by percentage rather than global waterline", () => {
  const claw = deriveBatteryPackView({ board_model: "Claw A1M", pack_layout: "rect_pack", series_cells: 4, voltage_v: 15.4 }, tr);
  const ally = deriveBatteryPackView({ board_model: "ROG Ally RC71L", pack_layout: "rect_pack", series_cells: 4, voltage_v: 15.48 }, tr);
  const zotac = deriveBatteryPackView({ board_model: "ZOTAC GAMING ZONE", pack_layout: "rect_pack", series_cells: 3, voltage_v: 11.55 }, tr);

  for (const pack of [claw, ally, zotac]) {
    for (const pct of [85, 50, 12]) {
      const fills = pack.cellBoxes.map((cell) => ({ cell, geom: computeBlueprintCellFill(cell, pct, 80) }));
      for (const { cell, geom } of fills) {
        const ratio = geom.fillHeight / cell.height;
        assert.ok(Math.abs(ratio - pct / 100) <= 0.015, `${pack.variant} cell ${cell.label} ratio ${ratio} != ${pct / 100}`);
        assert.ok(geom.fillHeight > 0 && geom.fillHeight < cell.height, `${pack.variant} cell ${cell.label} must partially fill at ${pct}%`);
        assert.ok(geom.limitY !== null, `${pack.variant} cell ${cell.label} limitY missing`);
        const limRatio = (cell.y + cell.height - geom.limitY) / cell.height;
        assert.ok(Math.abs(limRatio - 0.8) <= 0.015, `${pack.variant} cell ${cell.label} limit ratio ${limRatio} != 0.8`);
      }
      if (pack.variant === "msi_claw_a1m" || pack.variant === "rog_ally" || pack.variant === "zotac_zone") {
        assert.notEqual(fills[0].geom.fillY, fills[1].geom.fillY, `${pack.variant} unequal/stacked cells must not share a flat global waterline at ${pct}%`);
      }
    }
  }
  assert.deepEqual(computeBlueprintCellFill({ y: 20, height: 80 }, 0, null), { fillY: 100, fillHeight: 0, limitY: null });
  assert.deepEqual(computeBlueprintCellFill({ y: 20, height: 80 }, 100, 15), { fillY: 20, fillHeight: 80, limitY: null });
  assert.deepEqual(computeBlueprintCellFill({ y: 20, height: 80 }, Number.NaN, 80), { fillY: 100, fillHeight: 0, limitY: 36 });
});


test("replayed_devices locks bound POWER_TEST_RUN_ID to exact owned run and 100% EXPECTED_BUNDLES with zero cross-run or /tmp fallback", () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), "pt-replay-contract-"));
  try {
    const repo = path.join(temp, "repo");
    const tmpCache = path.join(temp, "tmp");
    mkdirSync(path.join(repo, "tests", "fixtures", "devices"), { recursive: true });
    mkdirSync(tmpCache, { recursive: true });
    writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "power-timeline", version: "0.7.0" }));
    writeFileSync(path.join(repo, "tests", "fixtures", "devices", "alpha_dev.json"), JSON.stringify({ expected_supply: "battery" }));
    writeFileSync(path.join(repo, "tests", "fixtures", "devices", "beta_dev.json"), JSON.stringify({ expected_supply: "external" }));

    const expected = expectedReplayBundleNames(repo);
    assert.deepEqual(expected, ["alpha_dev.replayed.json", "beta_dev.replayed.json"]);

    const fp = sourceFingerprint(repo);
    const reports = path.join(repo, "test-results");
    mkdirSync(reports, { recursive: true });

    // Decoy 1: full valid bundles in another run's native-other-* directory
    const decoyRunDir = path.join(reports, "native-otherrun-1111", "replayed-devices");
    mkdirSync(decoyRunDir, { recursive: true });
    writeFileSync(path.join(decoyRunDir, "alpha_dev.replayed.json"), '{"slug":"alpha_dev"}\n');
    writeFileSync(path.join(decoyRunDir, "beta_dev.replayed.json"), '{"slug":"beta_dev"}\n');

    // Decoy 2: full valid bundles in /tmp fingerprint cache
    const decoyTmpDir = path.join(tmpCache, `pt-replayed-devices-${fp}`);
    mkdirSync(decoyTmpDir, { recursive: true });
    writeFileSync(path.join(decoyTmpDir, "alpha_dev.replayed.json"), '{"slug":"alpha_dev"}\n');
    writeFileSync(path.join(decoyTmpDir, "beta_dev.replayed.json"), '{"slug":"beta_dev"}\n');

    const runId = "boundrun01";
    const owner = "a".repeat(32);
    writeFileSync(
      path.join(reports, `run-${runId}.json`),
      JSON.stringify({ version: 1, run_id: runId, owner, mode: "full", state: "running", source_fingerprint: fp, steps: [] }),
    );
    const boundNative = path.join(reports, `native-${runId}-9999`);
    mkdirSync(path.join(boundNative, "replayed-devices"), { recursive: true });
    writeFileSync(path.join(boundNative, ".power-timeline-fixture"), "power-timeline-fixture-v1\n");
    writeFileSync(
      path.join(boundNative, ".run.json"),
      JSON.stringify({ run_id: runId, owner, source_fingerprint: fp, role: "native" }),
    );
    // Only 1 of 2 expected bundles present in bound run -> MUST fail without falling back to decoyRunDir or decoyTmpDir!
    writeFileSync(path.join(boundNative, "replayed-devices", "alpha_dev.replayed.json"), '{"slug":"alpha_dev"}\n');

    assert.throws(
      () => resolveReplayedDevicesDir({ root: repo, tmpRoot: tmpCache, env: { POWER_TEST_RUN_ID: runId, POWER_TEST_RUN_OWNER: owner } }),
      /Incomplete or unexpected replayed-devices.*beta_dev\.replayed\.json/,
    );

    // Complete 100% bundles in bound run -> succeeds and resolves ONLY boundNative/replayed-devices
    writeFileSync(path.join(boundNative, "replayed-devices", "beta_dev.replayed.json"), '{"slug":"beta_dev"}\n');
    assert.equal(
      resolveReplayedDevicesDir({ root: repo, tmpRoot: tmpCache, env: { POWER_TEST_RUN_ID: runId, POWER_TEST_RUN_OWNER: owner } }),
      path.join(boundNative, "replayed-devices"),
    );

    // Wrong owner -> MUST fail immediately
    assert.throws(
      () => resolveReplayedDevicesDir({ root: repo, tmpRoot: tmpCache, env: { POWER_TEST_RUN_ID: runId, POWER_TEST_RUN_OWNER: "b".repeat(32) } }),
      /ownership mismatch/i,
    );

    // Unbound standalone mode: partial /tmp cache (1 of 2 files) is rejected and regenerated via test-native.py hook
    rmSync(path.join(decoyTmpDir, "beta_dev.replayed.json"));
    let nativeInvocations = 0;
    const standaloneDir = resolveReplayedDevicesDir({
      root: repo,
      tmpRoot: tmpCache,
      env: {},
      runNative: ({ root: r, env: childEnv }) => {
        nativeInvocations += 1;
        assert.equal(childEnv.POWER_TEST_RUN_ID, undefined);
        const outDir = path.join(r, "test-results", "native-standalone-1234");
        mkdirSync(path.join(outDir, "replayed-devices"), { recursive: true });
        writeFileSync(path.join(outDir, "replayed-devices", "alpha_dev.replayed.json"), '{"slug":"alpha_dev"}\n');
        writeFileSync(path.join(outDir, "replayed-devices", "beta_dev.replayed.json"), '{"slug":"beta_dev"}\n');
        return JSON.stringify({ artifacts: outDir, passed: true });
      },
    });
    assert.equal(nativeInvocations, 1, "partial /tmp cache must trigger bwrap test-native.py regeneration");
    assert.equal(standaloneDir, decoyTmpDir);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("server.py _load_bound_replayed_devices enforces exact run ownership, source_fingerprint, and 100% bundle completeness", async () => {
  const { spawnSync } = await import("node:child_process");
  const temp = mkdtempSync(path.join(os.tmpdir(), "pt-server-replay-contract-"));
  try {
    const repo = path.join(temp, "repo");
    mkdirSync(path.join(repo, "tests", "fixtures", "devices"), { recursive: true });
    writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "power-timeline", version: "0.7.0" }));
    writeFileSync(path.join(repo, "tests", "fixtures", "devices", "d1.json"), "{}\n");
    writeFileSync(path.join(repo, "tests", "fixtures", "devices", "d2.json"), "{}\n");

    const fp = sourceFingerprint(repo);
    const reports = path.join(repo, "test-results");
    mkdirSync(reports, { recursive: true });
    const runId = "srvrun01";
    const owner = "c".repeat(32);
    writeFileSync(
      path.join(reports, `run-${runId}.json`),
      JSON.stringify({ version: 1, run_id: runId, owner, mode: "full", state: "running", source_fingerprint: fp, steps: [] }),
    );

    // Sibling decoy run has complete files, while bound run is missing d2.replayed.json
    const sibling = path.join(reports, "native-other-0001", "replayed-devices");
    mkdirSync(sibling, { recursive: true });
    writeFileSync(path.join(sibling, "d1.replayed.json"), '{"slug":"d1"}\n');
    writeFileSync(path.join(sibling, "d2.replayed.json"), '{"slug":"d2"}\n');

    const bound = path.join(reports, `native-${runId}-0002`);
    mkdirSync(path.join(bound, "replayed-devices"), { recursive: true });
    writeFileSync(path.join(bound, ".power-timeline-fixture"), "power-timeline-fixture-v1\n");
    writeFileSync(path.join(bound, ".run.json"), JSON.stringify({ run_id: runId, owner, source_fingerprint: fp, role: "native" }));
    writeFileSync(path.join(bound, "replayed-devices", "d1.replayed.json"), '{"slug":"d1"}\n');

    const pyCheck = (bindingObj) =>
      spawnSync(
        "python3",
        [
          "-c",
          `import json, sys; from pathlib import Path; sys.path[:0] = [${JSON.stringify(resolve(import.meta.dirname, ".."))}, ${JSON.stringify(resolve(import.meta.dirname, "..", "tests"))}]; from fixtures.server import _load_bound_replayed_devices; res = _load_bound_replayed_devices(Path(sys.argv[1]), json.loads(sys.argv[2])); print(json.dumps(sorted(res.keys())))`,
          repo,
          JSON.stringify(bindingObj),
        ],
        { encoding: "utf8" },
      );

    const incomplete = pyCheck({ run_id: runId, owner, source_fingerprint: fp });
    assert.notEqual(incomplete.status, 0);
    assert.match(incomplete.stderr, /incomplete or unexpected bound replayed-devices.*d2\.replayed\.json/);

    writeFileSync(path.join(bound, "replayed-devices", "d2.replayed.json"), '{"slug":"d2"}\n');
    const wrongOwner = pyCheck({ run_id: runId, owner: "d".repeat(32), source_fingerprint: fp });
    assert.notEqual(wrongOwner.status, 0);
    assert.match(wrongOwner.stderr, /run owner mismatch/);

    const complete = pyCheck({ run_id: runId, owner, source_fingerprint: fp });
    assert.equal(complete.status, 0, complete.stderr);
    assert.deepEqual(JSON.parse(complete.stdout.trim()), ["d1", "d2"]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("P0-1 counterexample: .run.json directory field or symlink cannot redirect bound run to foreign replayed snapshots", () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), "pt-replay-redirect-ce-"));
  try {
    const repo = path.join(temp, "repo");
    const foreignParent = path.join(temp, "external");
    mkdirSync(path.join(repo, "tests", "fixtures", "devices"), { recursive: true });
    mkdirSync(foreignParent, { recursive: true });
    writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "power-timeline", version: "0.7.0" }));
    writeFileSync(path.join(repo, "tests", "fixtures", "devices", "alpha_dev.json"), JSON.stringify({ expected_supply: "battery" }));
    writeFileSync(path.join(repo, "tests", "fixtures", "devices", "beta_dev.json"), JSON.stringify({ expected_supply: "external" }));

    const fp = sourceFingerprint(repo);
    const runId = "redirrun01";
    const owner = "e".repeat(32);
    const reports = path.join(repo, "test-results");
    mkdirSync(reports, { recursive: true });
    writeFileSync(
      path.join(reports, `run-${runId}.json`),
      JSON.stringify({ version: 1, run_id: runId, owner, mode: "full", state: "running", source_fingerprint: fp, steps: [] }),
    );

    // Foreign directory with matching native-<runId>-* prefix and complete snapshots
    const foreignNative = path.join(foreignParent, `native-${runId}-foreign`);
    mkdirSync(path.join(foreignNative, "replayed-devices"), { recursive: true });
    writeFileSync(path.join(foreignNative, "replayed-devices", "alpha_dev.replayed.json"), JSON.stringify({ slug: "alpha_dev", from: "foreign" }));
    writeFileSync(path.join(foreignNative, "replayed-devices", "beta_dev.replayed.json"), JSON.stringify({ slug: "beta_dev", from: "foreign" }));

    // Current bound native directory has ZERO snapshots, and .run.json attempts to smuggle `directory: foreignNative`
    const boundNative = path.join(reports, `native-${runId}-0001`);
    mkdirSync(path.join(boundNative, "replayed-devices"), { recursive: true });
    writeFileSync(path.join(boundNative, ".power-timeline-fixture"), "power-timeline-fixture-v1\n");
    writeFileSync(
      path.join(boundNative, ".run.json"),
      JSON.stringify({
        run_id: runId,
        owner,
        source_fingerprint: fp,
        role: "native",
        directory: foreignNative,
      }),
    );

    const record = loadRun(repo, runId);
    assert.throws(
      () => runArtifacts(repo, record),
      /cannot override scanned directory/,
    );
    assert.throws(
      () => loadReplayedDevices({ root: repo, env: { POWER_TEST_RUN_ID: runId, POWER_TEST_RUN_OWNER: owner } }),
      /cannot override scanned directory/,
    );

    // Even if .run.json has no `directory` override, a symlinked replayed-devices pointing to foreignNative/replayed-devices MUST fail
    writeFileSync(
      path.join(boundNative, ".run.json"),
      JSON.stringify({ run_id: runId, owner, source_fingerprint: fp, role: "native" }),
    );
    rmSync(path.join(boundNative, "replayed-devices"), { recursive: true, force: true });
    symlinkSync(path.join(foreignNative, "replayed-devices"), path.join(boundNative, "replayed-devices"));
    assert.throws(
      () => loadReplayedDevices({ root: repo, env: { POWER_TEST_RUN_ID: runId, POWER_TEST_RUN_OWNER: owner } }),
      /linked replayed-devices/,
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("P1-1 synthetic negative detector: CC bitmask audit inspects actual HID bit (1 << 28) rather than silkscreen text and flags invalid bindings", async () => {
  const { HID_BTN } = await importSource("qamHardwareState.ts");
  assert.equal(HID_BTN.CC, 268435456);

  // Synthetic negative proof: non-CC device binding silkscreen "••" to HID_BTN.CC MUST be flagged invalid
  const fakeBound = auditGamepadCcBitBinding({ requiresAuxCc: false, activatedLabels: ["••"] });
  assert.equal(fakeBound.valid, false);
  assert.deepEqual(fakeBound.unexpectedLabels, ["••"]);

  // Synthetic negative proof: requires_aux_cc device missing CC activation or activating extra buttons MUST be flagged invalid
  const missingCc = auditGamepadCcBitBinding({ requiresAuxCc: true, activatedLabels: [] });
  assert.equal(missingCc.valid, false);
  const extraCc = auditGamepadCcBitBinding({ requiresAuxCc: true, activatedLabels: ["CC", "••"] });
  assert.equal(extraCc.valid, false);
  assert.deepEqual(extraCc.unexpectedLabels, ["••"]);

  // Valid contracts
  assert.equal(auditGamepadCcBitBinding({ requiresAuxCc: true, activatedLabels: ["CC"] }).valid, true);
  assert.equal(auditGamepadCcBitBinding({ requiresAuxCc: false, activatedLabels: [] }).valid, true);
});

test("P0-3 real hardware ground-truth contract: requires_aux_cc handhelds uniquely bind HID_BTN.CC to CC and non-CC handhelds (including ayaneo_next) never activate auxiliary silkscreens on HID_BTN.CC", async () => {
  const { resolveHandheldCadBlueprint } = await importSource("GamepadTesterPage.tsx");
  const { HID_BTN } = await importSource("qamHardwareState.ts");
  assert.equal(HID_BTN.CC, 268435456);

  const failures = [];
  for (const dev of GROUND_TRUTH.devices) {
    if (dev.is_steam_deck || dev.variant === "generic_handheld") continue;
    const bp = resolveHandheldCadBlueprint(dev.variant, `${dev.canonical_model} Controller`);
    const activated = bp.auxBtn && (bp.auxBtn.bit & HID_BTN.CC) !== 0 ? [bp.auxBtn.label] : [];
    const audit = auditGamepadCcBitBinding({ requiresAuxCc: Boolean(dev.requires_aux_cc), activatedLabels: activated });
    if (dev.requires_aux_cc) {
      if (!audit.valid || JSON.stringify(audit.activatedLabels) !== JSON.stringify(["CC"])) {
        failures.push(`${dev.variant} requires_aux_cc must uniquely bind HID_BTN.CC to ["CC"] (got ${JSON.stringify(audit)})`);
      }
    } else if (!audit.valid || audit.unexpectedLabels.length > 0) {
      failures.push(`${dev.variant} must not bind HID_BTN.CC to auxiliary buttons (got ${JSON.stringify(audit)})`);
    }
  }
  assert.deepEqual(failures, []);
});
