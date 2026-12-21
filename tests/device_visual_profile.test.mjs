import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildFanBladePaths,
  computeBatteryFillGeometry,
  resolveDeviceVisualKind,
  resolveDeviceVisualProfile,
  resolveDeviceVisualVariant,
  STAGE_VIEWBOX,
  STAGE_VIEWBOX_HEIGHT,
  STAGE_VIEWBOX_WIDTH,
} from "../src/deviceVisualProfile.ts";
import {
  deriveStageModel,
  fmtTemp,
  hasValidTemp,
  moveStageFocus,
  tempCloudPalette,
} from "../src/qamHardwareState.ts";

function makeTopologyWithModel(model) {
  return {
    observed_at: 1000,
    usb_c: {
      supply_protocol: "pd",
      is_direct_charger: false,
      is_reverse_power: false,
      displays: [],
      dock: null,
      peripherals: [],
    },
    internal: {
      board: { model, apu: "Test SoC", ram_gb: 16, ram_type: "LPDDR5" },
      nvme: {
        model: "Test NVMe",
        capacity_bytes: 512 * 1073741824,
        used_bytes: 256 * 1073741824,
        home_used_bytes: 200 * 1073741824,
        temp_composite_c: 42,
        temp_ctrl_c: 43,
        temp_nand_c: 40,
        pcie_gen: 4,
        pcie_lanes: 4,
      },
      tf_card: null,
      wifi: {
        iface: "wlan0",
        ssid: "TestNet",
        band_ghz: 5,
        link_mbps: 1200,
        signal_dbm: -52,
        ipv4: "192.168.1.50/24",
        is_default_route: true,
      },
    },
    bluetooth: {
      powered: true,
      adapter_version: "5.4",
      devices: [],
    },
    errors: {},
  };
}

test("resolveDeviceVisualProfile preserves exact Steam Deck profile for empty/null and Valve models", () => {
  for (const input of [
    undefined,
    null,
    makeTopologyWithModel(null),
    makeTopologyWithModel(""),
    makeTopologyWithModel("   "),
    makeTopologyWithModel("Galileo"),
    makeTopologyWithModel("galileo"),
    makeTopologyWithModel("Jupiter"),
    makeTopologyWithModel("Steam Deck"),
    makeTopologyWithModel("Valve Steam Deck OLED"),
  ]) {
    const profile = resolveDeviceVisualProfile(input);
    assert.equal(profile.kind, "steam_deck");
    assert.equal(profile.renderMode, "webp_layers");
    assert.equal(profile.supportsHidOverlay, true);
    assert.equal(profile.viewBox, STAGE_VIEWBOX);
    assert.equal(profile.fans.length, 1);
    assert.equal(profile.fans[0].direction, "ccw");
    assert.equal(
      profile.battery.path,
      "M 66.1 23.6 L 115.2 23.6 L 115.2 69.1 L 165.4 69.1 L 165.4 104.4 L 66.1 104.4 Z",
    );
    assert.equal(profile.battery.stepY, 69.1);
    assert.deepEqual(profile.bounds.battery, { x: 65, y: 23, w: 101, h: 82 });
    assert.deepEqual(profile.bounds.fan, { x: 121, y: 18, w: 47, h: 48 });
    assert.deepEqual(profile.bounds.nvme, { x: 201, y: 75, w: 24, h: 32 });
    assert.equal(profile.vectorChassis, null);
  }
});

test("resolveDeviceVisualProfile resolves MSI Claw A1M & Claw 8 AI+ 3D X-Ray variants with dual HyperFlow fans and live HID layout", () => {
  for (const model of ["Claw A1M", "claw a1m", "MSI Claw A1M", "MS-1T41", "ms-1t41", "Claw 8", "CLAW 8 AI+", "MS-1T52"]) {
    const isClaw8 = model.includes("8") || model.includes("52");
    assert.equal(resolveDeviceVisualKind(model), "msi_claw_a1m");
    assert.equal(resolveDeviceVisualVariant(model), isClaw8 ? "msi_claw_8" : "msi_claw_a1m");
    const profile = resolveDeviceVisualProfile(makeTopologyWithModel(model));
    assert.equal(profile.kind, "msi_claw_a1m");
    assert.equal(profile.variant, isClaw8 ? "msi_claw_8" : "msi_claw_a1m");
    assert.equal(profile.renderMode, "vector_xray");
    assert.equal(profile.supportsHidOverlay, true);
    assert.equal(profile.hidLayout.trackpads, null);
    assert.ok(profile.hidLayout.ls.cy < profile.hidLayout.rs.cy);
    assert.deepEqual(profile.hidLayout.backPaddles.map((p) => p.id), ["M1", "M2"]);
    assert.equal(profile.viewBox, STAGE_VIEWBOX);
    assert.ok(profile.vectorChassis !== null);
    assert.equal(profile.vectorChassis.socStyle, isClaw8 ? "lunar_lake_mop" : "meteor_lake_tiles");
    assert.equal(profile.vectorChassis.theme, isClaw8 ? "sandstorm_claw8" : "obsidian_claw");
    assert.equal(profile.fans[0].bladeCount, 37);
    assert.ok(profile.fans[0].hyperFlowNeck !== undefined);
    assert.ok(profile.fans[0].foamRingPath !== undefined);
    assert.equal(profile.fans[0].cutSide, "circle");

    // Symmetrical Cooler Boost HyperFlow dual fans: left ccw, right cw
    assert.equal(profile.fans.length, 2);
    const [leftFan, rightFan] = profile.fans;
    assert.equal(leftFan.id, "fan1");
    assert.equal(leftFan.direction, "ccw");
    assert.equal(rightFan.id, "fan2");
    assert.equal(rightFan.direction, "cw");
    assert.equal(leftFan.cy, rightFan.cy);
    assert.equal(leftFan.r, rightFan.r);
    assert.equal(leftFan.cx + rightFan.cx, STAGE_VIEWBOX_WIDTH);

    // Central Core Ultra SoC + dual heatpipes + dual fin stacks
    assert.equal(profile.apu.cloud.cx, STAGE_VIEWBOX_WIDTH / 2);
    assert.equal(profile.vectorChassis.heatpipePaths.length, 2);
    assert.equal(profile.vectorChassis.finStacks.length, 2);

    // Lower centered rectangular battery bay + M.2 2230 NVMe
    assert.equal(profile.battery.stepY, null);
    assert.equal(profile.battery.labelX, STAGE_VIEWBOX_WIDTH / 2);
    assert.ok(profile.ssd.w > 0 && profile.ssd.h > 0);

    // All internal bounds fit inside 292 x 118 viewBox
    for (const rect of Object.values(profile.bounds)) {
      assert.ok(rect.x >= 0 && rect.y >= 0);
      assert.ok(rect.x + rect.w <= STAGE_VIEWBOX_WIDTH);
      assert.ok(rect.y + rect.h <= STAGE_VIEWBOX_HEIGHT);
    }
  }
});

test("resolveDeviceVisualProfile resolves ROG Ally Mecha X-Ray with dual Zero Gravity fans and generic_handheld for other handhelds", () => {
  for (const model of ["ROG Ally RC71L", "RC71L", "ROG Ally X"]) {
    assert.equal(resolveDeviceVisualVariant(model), "rog_ally");
    const profile = resolveDeviceVisualProfile(makeTopologyWithModel(model));
    assert.equal(profile.kind, "generic_handheld");
    assert.equal(profile.variant, "rog_ally");
    assert.equal(profile.displayName, model);
    assert.equal(profile.renderMode, "vector_xray");
    assert.equal(profile.supportsHidOverlay, true);
    assert.equal(profile.hidLayout.trackpads, null);
    assert.ok(profile.hidLayout.ls.cy < profile.hidLayout.rs.cy);
    assert.deepEqual(profile.hidLayout.backPaddles.map((p) => p.id), ["M1", "M2"]);
    assert.equal(profile.fans.length, 2);
    assert.equal(profile.vectorChassis?.socStyle, "ryzen_phoenix");
    assert.equal(profile.vectorChassis?.theme, "mecha_rog");
    assert.equal(profile.fans[0].bladeCount, 35);
    assert.equal(profile.fans[0].cutSide, "right_top");
    assert.equal(profile.fans[1].cutSide, "left_top");
    assert.equal(profile.vectorChassis?.heatpipePaths.length, 1);
    assert.equal(profile.vectorChassis?.pcbTag, "RC71L · ZERO GRAVITY · 40Wh");
  }

  for (const model of ["Legion Go", "83E1", "AYANEO 2S", "GPD Win 4"]) {
    assert.equal(resolveDeviceVisualVariant(model), "generic_handheld");
    const profile = resolveDeviceVisualProfile(makeTopologyWithModel(model));
    assert.equal(profile.kind, "generic_handheld");
    assert.equal(profile.variant, "generic_handheld");
    assert.equal(profile.displayName, model);
    assert.equal(profile.renderMode, "vector_xray");
    assert.equal(profile.supportsHidOverlay, true);
    assert.equal(profile.hidLayout.trackpads, null);
    assert.equal(profile.viewBox, STAGE_VIEWBOX);
    assert.ok(profile.vectorChassis !== null);
    assert.equal(profile.fans.length, 1);
    assert.equal(profile.battery.stepY, null);
    assert.equal(profile.apu.cloud.cx, STAGE_VIEWBOX_WIDTH / 2);
  }
});

test("computeBatteryFillGeometry and buildFanBladePaths handle L-shaped vs rectangular bays and ccw/cw rotation", () => {
  const deck = resolveDeviceVisualProfile(makeTopologyWithModel("Galileo"));
  const deckLow = computeBatteryFillGeometry(deck.battery, 20, 80);
  const deckHigh = computeBatteryFillGeometry(deck.battery, 85, 80);
  assert.equal(deckLow.meniscusX2, deck.battery.meniscusLowerX2);
  assert.equal(deckHigh.meniscusX2, deck.battery.meniscusUpperX2);
  assert.ok(deckHigh.limitY !== null && deckHigh.limitX2 === deck.battery.limitUpperX2);

  const claw = resolveDeviceVisualProfile(makeTopologyWithModel("Claw A1M"));
  const clawLow = computeBatteryFillGeometry(claw.battery, 20, 80);
  const clawHigh = computeBatteryFillGeometry(claw.battery, 85, 80);
  assert.equal(clawLow.meniscusX2, clawHigh.meniscusX2);
  assert.ok(clawHigh.fillY < clawLow.fillY);
  assert.equal(computeBatteryFillGeometry(claw.battery, null).fillH, 0);

  const ccwBlades = buildFanBladePaths(15.5, 29, "ccw");
  const cwBlades = buildFanBladePaths(15.5, 29, "cw");
  assert.equal(ccwBlades.length, 29);
  assert.equal(cwBlades.length, 29);
  assert.ok(ccwBlades.every((p) => p.startsWith("M ") && p.endsWith(" Z")));
  assert.notDeepEqual(ccwBlades, cwBlades);
});

test("missing battery_c sensor degrades gracefully without fake 0C values or thermal hotspot", () => {
  assert.equal(hasValidTemp(null), false);
  assert.equal(hasValidTemp(undefined), false);
  assert.equal(hasValidTemp(Number.NaN), false);
  assert.equal(hasValidTemp(0), true);

  assert.equal(fmtTemp(null, "C"), "—");
  assert.equal(fmtTemp(null, "F"), "—");
  assert.equal(tempCloudPalette(null, "bat").op, 0);

  const clawTopology = makeTopologyWithModel("Claw A1M");
  const powerInfo = {
    timestamp: 1000,
    battery: {
      model: "BIF0_9",
      manufacturer: "MSI",
      technology: "Li-ion",
      supply: "battery",
      state: "Discharging",
      percent: 72,
      voltage_v: 11.8,
      current_a: 1.5,
      net_w: -17.7,
      system_w: 17.7,
      charge_now_mah: 3200,
      charge_full_mah: 4450,
      charge_design_mah: 4550,
      energy_now_wh: 38.2,
      energy_full_wh: 53.0,
      energy_design_wh: 53.0,
      energy_basis: "reported",
      capacity_ratio_percent: 100,
      system_capacity_percent: 72,
      cycle_count: 14,
    },
    adapter: { voltage_v: null, current_a: null, limit_w: null },
    last_charge: { ended_at: null, elapsed_seconds: null, uncertainty_seconds: null, reason: null },
    thermals: { chip_c: 64, battery_c: null, wireless_c: 45, ssd_c: 41, fan_rpm: 3200 },
    estimate: { status: "discharging", seconds: 7200, updated_at: 1000, source: "upower", error: null },
    errors: {},
  };
  const stage = deriveStageModel(null, powerInfo, clawTopology);
  assert.equal(stage.thermals.battery, null);
  assert.equal(stage.thermals.chip, 64);
  assert.equal(stage.fanRpm, 3200);
});

test("deriveStageModel aligns 45-degree cone D-pad bounds with MSI Claw A1M visual coordinates", () => {
  const clawTopology = {
    observed_at: 1000,
    usb_c: { supply_protocol: "unknown", is_direct_charger: false, is_reverse_power: false, displays: [], dock: null, peripherals: [] },
    bluetooth: { adapter_powered: true, devices: [] },
    storage_cards: [],
    internal: {
      board: { model: "Claw A1M", apu: "Intel Core Ultra 7 155H", ram_gb: 16, ram_type: "LPDDR5" },
      nvme: { model: "NVMe", capacity_bytes: 512e9, used_bytes: 200e9, pcie_gen: 4, pcie_lanes: 4, temp_composite_c: null },
      wifi: { model: "Intel BE200", driver: "iwlwifi", connected: true, band_ghz: 5, link_mbps: 1200 },
      fan: { count: 2, control_supported: false },
    },
  };
  const stage = deriveStageModel(null, null, clawTopology, null);
  assert.equal(stage.bounds.nvme.x, 74);
  assert.equal(stage.bounds.battery.x, 70);
  assert.equal(stage.bounds.wifi.x, 189);
  assert.equal(moveStageFocus("battery", "left", stage.activeNodes, stage.bounds), "nvme");
  assert.equal(moveStageFocus("battery", "right", stage.activeNodes, stage.bounds), "wifi");
  assert.equal(moveStageFocus("battery", "up", stage.activeNodes, stage.bounds), "ram");
  assert.equal(moveStageFocus("ram", "up", stage.activeNodes, stage.bounds), "apu");
});
