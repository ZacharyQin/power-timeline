import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildFanBladePaths,
  buildShroudedRotorBladePaths,
  clearSteamDeckStyleOverride,
  computeBatteryFillGeometry,
  computeTopEdgeTfCardRect,
  isSlotlessHandheldModel,
  readSteamDeckStyle,
  resolveDeviceVisualKind,
  resolveDeviceVisualProfile,
  resolveDeviceVisualVariant,
  STAGE_VIEWBOX,
  STAGE_VIEWBOX_HEIGHT,
  STAGE_VIEWBOX_WIDTH,
  writeSteamDeckStyle,
} from "../src/deviceVisualProfile.ts";
import {
  computeExternalCableRouting,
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
  const stage = deriveStageModel(null, null, clawTopology);
  assert.equal(stage.bounds.nvme.x, 71.5);
  assert.equal(stage.bounds.battery.x, 70);
  assert.equal(stage.bounds.wifi.x, 185.5);
  assert.equal(moveStageFocus("battery", "left", stage.activeNodes, stage.bounds), "nvme");
  assert.equal(moveStageFocus("battery", "right", stage.activeNodes, stage.bounds), "wifi");
  assert.equal(moveStageFocus("battery", "up", stage.activeNodes, stage.bounds), "ram");
  assert.equal(moveStageFocus("ram", "up", stage.activeNodes, stage.bounds), "apu");
  assert.equal(moveStageFocus("nvme", "up", stage.activeNodes, stage.bounds), "fan");
});

function rectsOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

test("dual-fan handheld profiles keep both left and right fan hit bounds strictly disjoint from nvme and wifi", () => {
  for (const model of ["Claw A1M", "Claw 8 AI+ A2VM", "ROG Ally RC71L", "ROG Xbox Ally X RC73XA_RC73XA"]) {
    const profile = resolveDeviceVisualProfile(makeTopologyWithModel(model));
    assert.equal(profile.fans.length, 2);
    for (const fan of profile.fans) {
      assert.equal(rectsOverlap(fan.bounds, profile.bounds.nvme), false, `${model} ${fan.id} must not overlap nvme`);
      assert.equal(rectsOverlap(fan.bounds, profile.bounds.wifi), false, `${model} ${fan.id} must not overlap wifi`);
    }
  }
  const clawA1m = resolveDeviceVisualProfile(makeTopologyWithModel("Claw A1M"));
  assert.equal(clawA1m.ssd.underFan, true);
  assert.ok(clawA1m.ssd.calloutRect !== undefined);
});

test("slotless handhelds suppress TF card slot and ignore host tf_card, while USB-C cable routes to each model port", () => {
  for (const slotlessModel of ["AYANEO NEXT", "AYANEO 2021 Pro", "AYANEO Next Lite", "OneXPlayer Mini Pro"]) {
    assert.equal(isSlotlessHandheldModel(slotlessModel), true);
    const topo = makeTopologyWithModel(slotlessModel);
    topo.internal.tf_card = {
      name: "HostDeckTF",
      capacity_bytes: 512 * 1073741824,
      used_bytes: 128 * 1073741824,
      fs: "ext4",
      speed_class: "A2",
      mounted: true,
    };
    const profile = resolveDeviceVisualProfile(topo);
    assert.equal(profile.supportsTfSlot, false);
    assert.equal(profile.tfSlotPlacement, "none");
    const stage = deriveStageModel(null, null, topo);
    assert.equal(stage.hasTf, false);
    assert.equal(stage.activeNodes.includes("tf"), false);
    assert.equal(stage.bounds.tf, undefined);
  }

  for (const [model, expectedUsbX] of [
    ["Galileo", 188],
    ["Claw A1M", 118.6],
    ["Claw 8 AI+", 126],
    ["ROG Ally RC71L", 137.8],
    ["Legion Go", 146],
  ]) {
    const profile = resolveDeviceVisualProfile(makeTopologyWithModel(model));
    assert.equal(profile.powerVeins.usbPort.cx, expectedUsbX);
    for (const layout of ["single_charger", "dual_dock"]) {
      const route = computeExternalCableRouting(layout, profile.powerVeins.usbPort);
      assert.ok(route !== null);
      assert.equal(route.usbX, expectedUsbX);
      assert.equal(+(route.plugRect.x + route.plugRect.w / 2).toFixed(1), expectedUsbX);
    }
  }
});

test("Steam Deck Dark X-Ray vector profile preserves 1:1 Deck geometry, dual trackpads, L-shaped battery and style persistence", () => {
  const deckTopo = makeTopologyWithModel("Galileo");
  const dark = resolveDeviceVisualProfile(deckTopo, "dark_xray");
  assert.equal(dark.kind, "steam_deck");
  assert.equal(dark.variant, "steam_deck_dark");
  assert.equal(dark.renderMode, "vector_xray");
  assert.equal(dark.supportsTfSlot, true);
  assert.equal(dark.tfSlotPlacement, "bottom_right");
  assert.equal(dark.battery.stepY, 69.1);
  assert.ok(dark.hidLayout.trackpads !== null);
  assert.equal(dark.vectorChassis?.theme, "obsidian_deck");
  assert.equal(dark.vectorChassis?.trackpadRects?.length, 2);
  assert.equal(dark.powerVeins.usbPort.cx, 188);
  assert.equal(dark.fans.length, 1);
  assert.equal(dark.fans[0].rotorStyle, "shrouded_thin");
  assert.equal(dark.fans[0].bladeCount, 27);
  assert.equal(dark.fans[0].shroudRingR, 15.72);
  assert.equal(dark.fans[0].accentBladeIndex, 1);
  assert.equal(dark.fans[0].hideBalanceDot, true);
  assert.equal(typeof dark.fans[0].backplatePath, "string");
  const shroudedBlades = buildShroudedRotorBladePaths(dark.fans[0].shroudRingR, dark.fans[0].bladeCount, dark.fans[0].hubR);
  assert.equal(shroudedBlades.length, 27);
  assert.ok(shroudedBlades.every((d) => d.startsWith("M ") && d.includes(" Q ")));
  assert.equal(dark.vectorChassis?.finStacks?.[0]?.finCount, 23);
  assert.equal(dark.vectorChassis?.finStacks?.[0]?.bareFins, true);
  assert.ok((dark.vectorChassis?.copperHeatpipe?.bodyPath?.length ?? 0) > 20);
  assert.ok((dark.vectorChassis?.copperHeatpipe?.creasePath?.length ?? 0) > 10);
  assert.equal(dark.vectorChassis?.apuTabs?.length, 4);
  assert.ok((dark.vectorChassis?.boardPaths?.length ?? 0) >= 1);

  const claw8 = resolveDeviceVisualProfile(makeTopologyWithModel("Claw 8 AI+"));
  assert.equal(typeof claw8.vectorChassis?.leftGripPlatePath, "string");
  assert.equal(typeof claw8.vectorChassis?.rightGripPlatePath, "string");
  for (const vp of [
    dark,
    resolveDeviceVisualProfile(makeTopologyWithModel("Claw A1M")),
    claw8,
    resolveDeviceVisualProfile(makeTopologyWithModel("ROG Ally RC71L")),
    resolveDeviceVisualProfile(makeTopologyWithModel("Legion Go")),
  ]) {
    assert.equal(vp.renderMode, "vector_xray");
    assert.ok(vp.vectorChassis !== null);
    for (const fin of vp.vectorChassis.finStacks) {
      assert.ok(fin.y >= vp.vectorChassis.bezelRect.y, `${vp.variant} finStack fits inside bezelRect top`);
    }
  }

  const store = new Map();
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  try {
    assert.equal(readSteamDeckStyle(), "classic");
    writeSteamDeckStyle("dark_xray");
    assert.equal(readSteamDeckStyle(), "dark_xray");
    assert.equal(resolveDeviceVisualProfile(deckTopo).variant, "steam_deck_dark");
    clearSteamDeckStyleOverride();
    assert.equal(readSteamDeckStyle(), "classic");
    assert.equal(resolveDeviceVisualProfile(deckTopo).variant, "steam_deck");
  } finally {
    if (prevStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevStorage;
  }
});

test("top-edge TF card badge and under-fan M.2 SSD callout maintain legible dimensions and USB-C plug clearance", () => {
  const clawA1m = resolveDeviceVisualProfile(makeTopologyWithModel("Claw A1M"));
  const claw8 = resolveDeviceVisualProfile(makeTopologyWithModel("Claw 8 AI+ A2VM"));
  const ally = resolveDeviceVisualProfile(makeTopologyWithModel("ROG Ally RC71L"));

  // Under-fan M.2 callout on MSI Claw A1M has >= 12 SVG units height & >= 40 width for 7.0pt text
  assert.ok(clawA1m.ssd.calloutRect && clawA1m.ssd.calloutRect.w >= 40 && clawA1m.ssd.calloutRect.h >= 11.8);

  // Claw 8 AI+ & ROG Ally 2230 SSD bays provide >= 18 SVG units width for percentage pill legibility
  assert.ok(claw8.ssd.w >= 18.0);
  assert.ok(ally.ssd.w >= 18.0);

  for (const vp of [clawA1m, claw8, ally]) {
    const tr = vp.vectorChassis?.tfSlotRect;
    assert.ok(tr, `${vp.variant} has top-edge tfSlotRect`);
    const card = computeTopEdgeTfCardRect(tr, vp.powerVeins.usbPort.cx);
    assert.equal(card.w, 36.0);
    assert.equal(card.h, 11.8);
    // Physical slot center sits inside the badge horizontal span
    const slotMid = tr.x + tr.w * 0.5;
    assert.ok(slotMid >= card.x && slotMid <= card.x + card.w, `${vp.variant} TF badge covers physical slot`);
    // Strictly clears external 10-unit USB-C plug (usbPort.cx +- 5.0)
    const plugLeft = vp.powerVeins.usbPort.cx - 5.0;
    assert.ok(card.x + card.w <= plugLeft - 1.2, `${vp.variant} TF badge clears USB-C plug without overlap`);
    // Fits comfortably inside QAM handheld deckOffsetY=20 headroom
    assert.ok(20 + card.y >= 10, `${vp.variant} TF badge never clips top of QAM stage`);
  }
});

test("resolveDeviceVisualProfile resolves ROG Xbox Ally X (RC73XA) & ROG Xbox Ally (RC73YA) carbon sculpted-grip X-Ray without borrowing RC71L shell", () => {
  for (const [model, expectedTag] of [
    ["ROG Xbox Ally X RC73XA_RC73XA", "RC73XA · ZERO GRAVITY · 80Wh"],
    ["RC73XA", "RC73XA · ZERO GRAVITY · 80Wh"],
    ["ROG Xbox Ally RC73YA_RC73YA", "RC73YA · ZERO GRAVITY · 60Wh"],
    ["RC73YA", "RC73YA · ZERO GRAVITY · 60Wh"],
  ]) {
    assert.equal(resolveDeviceVisualVariant(model), "rog_xbox_ally_x");
    const topo = makeTopologyWithModel(model);
    const profile = resolveDeviceVisualProfile(topo);
    assert.equal(profile.variant, "rog_xbox_ally_x");
    assert.equal(profile.renderMode, "vector_xray");
    assert.equal(profile.supportsTfSlot, true);
    assert.equal(profile.tfSlotPlacement, "top_edge");
    assert.equal(profile.vectorChassis?.theme, "obsidian_rog_xbox");
    assert.equal(profile.vectorChassis?.stickHalo, "xbox_rog_aura");
    assert.equal(profile.vectorChassis?.socStyle, "ryzen_strix_point");
    assert.ok(profile.vectorChassis?.xboxGuideOrb !== undefined);
    assert.equal(profile.vectorChassis?.topPortRects.length, 2);
    assert.equal(profile.vectorChassis?.pcbTag, expectedTag);
    assert.equal(profile.fans.length, 2);
    assert.ok(profile.ssd.w >= 50 && profile.ssd.y1 > profile.apu.frame.y + profile.apu.frame.h);
    assert.ok(profile.battery.y1 > profile.ssd.y1 + profile.ssd.h);

    const tr = profile.vectorChassis.tfSlotRect;
    const card = computeTopEdgeTfCardRect(tr, profile.powerVeins.usbPort.cx);
    const plugRight = profile.powerVeins.usbPort.cx + 5.0;
    assert.ok(card.x >= plugRight + 1.2);

    const stage = deriveStageModel(null, null, topo);
    assert.equal(moveStageFocus("battery", "up", stage.activeNodes, stage.bounds), "nvme");
    assert.equal(moveStageFocus("nvme", "up", stage.activeNodes, stage.bounds), "apu");
    assert.equal(moveStageFocus("nvme", "right", stage.activeNodes, stage.bounds), "wifi");
    assert.equal(moveStageFocus("apu", "left", stage.activeNodes, stage.bounds), "fan");
    assert.equal(moveStageFocus("apu", "right", stage.activeNodes, stage.bounds), "ram");
  }
});
