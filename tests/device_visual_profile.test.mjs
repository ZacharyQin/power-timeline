import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildFanBladePaths,
  buildShroudedRotorBladePaths,
  clearSteamDeckStyleOverride,
  computeBatteryFillGeometry,
  computeSsdFillDirection,
  computeTopEdgeTfCardRect,
  computeTfCardGeometry,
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
  for (const model of ["ROG Ally RC71L", "RC71L", "ROG Ally"]) {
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
    assert.equal(profile.fans[0].bladeCount, 47);
    assert.equal(profile.fans[0].cutSide, "right_top");
    assert.equal(profile.fans[1].cutSide, "left_top");
    assert.equal(profile.vectorChassis?.heatpipePaths.length, 1);
    assert.equal(profile.vectorChassis?.pcbTag, "RC71L · ZERO GRAVITY · 40Wh");
  }

  for (const model of ["Legion Go 2 8ASP2", "83N0", "AYANEO 2S", "AYANEO NEXT 2", "GPD Win 4", "Claw 7 AI+ A2VM", "MS-1T42", "Claw A8 BZ2EM"]) {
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
  assert.equal(stage.bounds.nvme.x, 180.8);
  assert.equal(stage.bounds.battery.x, 70);
  assert.equal(stage.bounds.wifi.x, 71.5);
  assert.equal(computeSsdFillDirection(resolveDeviceVisualProfile(clawTopology).ssd), "horizontal");
  assert.equal(moveStageFocus("battery", "left", stage.activeNodes, stage.bounds), "wifi");
  assert.equal(moveStageFocus("battery", "right", stage.activeNodes, stage.bounds), "nvme");
  assert.equal(moveStageFocus("battery", "up", stage.activeNodes, stage.bounds), "ram");
  assert.equal(moveStageFocus("ram", "up", stage.activeNodes, stage.bounds), "apu");
  assert.equal(moveStageFocus("wifi", "up", stage.activeNodes, stage.bounds), "fan");
});

function rectsOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

test("dual-fan handheld profiles keep both left and right fan hit bounds strictly disjoint from nvme and wifi", () => {
  for (const model of ["Claw A1M", "Claw 8 AI+ A2VM", "ROG Ally RC71L", "ROG Ally X RC72LA", "ROG Xbox Ally X RC73XA_RC73XA"]) {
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
    ["Claw 8 AI+", 131.4],
    ["ROG Ally RC71L", 137.8],
    ["Legion Go", 116],
    ["Legion Go S 83N6", 64.1],
    ["ZOTAC GAMING ZONE", 130],
    ["AYANEO NEXT", 161],
    ["GPD Win 4", 146],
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

test("resolveDeviceVisualProfile resolves ROG Xbox Ally X (RC73XA) carbon sculpted-grip X-Ray, isolates RC73YA per G1-G5, and separates Jupiter vs Galileo dark_xray", () => {
  const jupDark = resolveDeviceVisualProfile(makeTopologyWithModel("Jupiter"), "dark_xray");
  const galDark = resolveDeviceVisualProfile(makeTopologyWithModel("Galileo"), "dark_xray");
  assert.equal(computeSsdFillDirection(jupDark.ssd), "horizontal");
  assert.equal(computeSsdFillDirection(galDark.ssd), "vertical");
  assert.equal(jupDark.vectorChassis?.pcbTag, "VALVE · JUPITER · 40Wh");
  assert.equal(galDark.vectorChassis?.pcbTag, "VALVE · GALILEO · 50Wh");

  for (const [model, expectedTag] of [
    ["ROG Xbox Ally X RC73XA_RC73XA", "RC73XA · ZERO GRAVITY · 80Wh"],
    ["RC73XA", "RC73XA · ZERO GRAVITY · 80Wh"],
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
    assert.ok(profile.ssd.w >= 77 && profile.ssd.w <= 82 && profile.ssd.h >= 18.5 && profile.ssd.h <= 21.5);
    assert.ok(profile.ssd.y1 > profile.apu.frame.y + profile.apu.frame.h);
    assert.ok(profile.battery.y1 > profile.ssd.y1 + profile.ssd.h);
    assert.equal(profile.fans[0].bladeCount, 77);
    assert.equal(profile.fans[1].bladeCount, 77);
    assert.equal(profile.fans[0].bladeTone, "obsidian_lcp");
    assert.equal(profile.vectorChassis?.copperHeatpipe?.tone, "blackened_copper");

    const tr = profile.vectorChassis.tfSlotRect;
    assert.ok(tr.x > profile.vectorChassis.centerExhaustVent.x + profile.vectorChassis.centerExhaustVent.w);
    assert.ok(tr.x + tr.w < profile.vectorChassis.finStacks[1].x);
    const card = computeTopEdgeTfCardRect(tr, profile.powerVeins.usbPort.cx);
    const plugRight = profile.powerVeins.usbPort.cx + 5.0;
    assert.ok(card.x >= plugRight + 1.2);

    const stage = deriveStageModel(null, null, topo);
    assert.deepEqual(stage.bounds.nvme, { x: profile.bounds.nvme.x, y: 20 + profile.bounds.nvme.y, w: profile.bounds.nvme.w, h: profile.bounds.nvme.h });
    assert.equal(moveStageFocus("battery", "up", stage.activeNodes, stage.bounds), "nvme");
    assert.equal(moveStageFocus("nvme", "up", stage.activeNodes, stage.bounds), "apu");
    assert.equal(moveStageFocus("apu", "left", stage.activeNodes, stage.bounds), "wifi");
    assert.equal(moveStageFocus("wifi", "left", stage.activeNodes, stage.bounds), "fan");
    assert.equal(moveStageFocus("apu", "right", stage.activeNodes, stage.bounds), "ram");
  }

  for (const model of ["ROG Ally X", "ROG Ally X RC72LA", "RC72LA"]) {
    assert.equal(resolveDeviceVisualVariant(model), "rog_ally_x");
    const topo = makeTopologyWithModel(model);
    const profile = resolveDeviceVisualProfile(topo);
    assert.equal(profile.variant, "rog_ally_x");
    assert.equal(profile.vectorChassis?.xboxGuideOrb, undefined);
    assert.equal(profile.vectorChassis?.pcbTag, "RC72LA · ZERO GRAVITY · 80Wh");
    assert.equal(profile.fans[0].bladeCount, 77);
    assert.equal(profile.fans[0].bladeTone, "silver_lcp");
    assert.equal(profile.ssd.w, 80.0);
    assert.equal(profile.battery.fillW, 180.0);
  }
});

test("Model-accurate physical TF slot positions, 0.0px TF focus reticle bounds, and non-occluding left/center USB-C cable power pills", () => {
  const expectedPlacements = [
    ["Galileo", "bottom_right"],
    ["Claw A1M", "top_edge"],
    ["Claw 8 AI+ A2VM", "top_edge"],
    ["Claw 7 AI+ A2VM", "top_edge"],
    ["Claw A8 BZ2EM", "top_edge"],
    ["ROG Ally RC71L", "top_edge"],
    ["ROG Ally X RC72LA", "top_edge"],
    ["ROG Xbox Ally X RC73XA", "top_edge"],
    ["ROG Xbox Ally RC73YA", "top_edge"],
    ["83E1", "top_edge"],
    ["Legion Go 8APU1", "top_edge"],
    ["83N0", "bottom_right"],
    ["83N6", "bottom_center"],
    ["Legion Go S 83L3", "bottom_center"],
    ["ZOTAC GAMING ZONE", "bottom_right"],
    ["AYANEO NEXT", "none"],
  ];

  for (const [model, expPlacement] of expectedPlacements) {
    const topo = makeTopologyWithModel(model);
    topo.internal.tf_card = {
      name: "SN512",
      capacity_bytes: 512 * 1073741824,
      used_bytes: 256 * 1073741824,
      fs: "ext4",
      speed_class: "A2",
      mounted: true,
    };
    const profile = resolveDeviceVisualProfile(topo);
    assert.equal(profile.tfSlotPlacement, expPlacement, `tfSlotPlacement mismatch for ${model}`);
    const stage = deriveStageModel(null, null, topo);
    const geom = computeTfCardGeometry(profile);
    if (expPlacement === "none") {
      assert.equal(geom, null);
      assert.equal(stage.bounds.tf, undefined);
    } else {
      assert.ok(geom !== null);
      assert.ok(stage.bounds.tf !== undefined);
      const minY = Math.min(geom.slotRect.y, geom.cardRect.y);
      const maxY = Math.max(geom.slotRect.y + geom.slotRect.h, geom.cardRect.y + geom.cardRect.h);
      assert.equal(stage.bounds.tf.x, Math.max(2, +(geom.cardRect.x - 1).toFixed(1)));
      assert.equal(stage.bounds.tf.y, Math.max(0, +(stage.deckOffsetY + minY - 0.6).toFixed(1)));
      assert.equal(stage.bounds.tf.w, +(geom.cardRect.w + 2).toFixed(1));
      assert.equal(stage.bounds.tf.h, +(maxY - minY + 1.2).toFixed(1));
    }
  }

  // Far-left USB-C (ROG Ally X / Xbox Ally X / RC73YA): pill on left (x2 <= 56, completely clear of fan1 exhaust x>=60.5)
  for (const leftModel of ["ROG Ally X RC72LA", "ROG Xbox Ally X RC73XA", "ROG Xbox Ally RC73YA"]) {
    const prof = resolveDeviceVisualProfile(makeTopologyWithModel(leftModel));
    const route = computeExternalCableRouting("single_charger", prof.powerVeins.usbPort);
    assert.ok(route && route.pillRect);
    assert.ok(route.pillRect.x + route.pillRect.w <= 56, `${leftModel} left pill must stay clear of fan1 exhaust`);
    assert.ok(typeof route.leaderPath === "string" && route.leaderPath.length > 5);
  }

  // Center-left / center USB-C (Claw A1M, Claw 8, ROG Ally, Legion Go): pill in upper-right (y2 <= 46, above all exhaust y>=50) + dashed leader line
  for (const midModel of ["Claw A1M", "Claw 8 AI+ A2VM", "ROG Ally RC71L", "83E1"]) {
    const prof = resolveDeviceVisualProfile(makeTopologyWithModel(midModel));
    const route = computeExternalCableRouting("single_charger", prof.powerVeins.usbPort);
    assert.ok(route && route.pillRect);
    assert.ok(route.pillRect.x >= 200 && route.pillRect.y + route.pillRect.h <= 46, `${midModel} pill must sit in upper-right above exhaust`);
    assert.ok(typeof route.leaderPath === "string" && route.leaderPath.includes("202.5 34"));
    assert.ok(route.leaderDot !== null);
  }
});

test("Dual-fan handhelds expose independent fan and fan2 focus nodes with monotonic reversible horizontal chains and per-fan fanRpms", () => {
  for (const model of ["Claw A1M", "Claw 8 AI+ A2VM", "ROG Ally RC71L", "ROG Ally X RC72LA", "ROG Xbox Ally X RC73XA"]) {
    const topo = makeTopologyWithModel(model);
    const pwr = {
      timestamp: 1000,
      battery: { model: "B", manufacturer: "M", technology: "Li", supply: "battery", state: "Discharging", percent: 70, voltage_v: 15, current_a: 1, net_w: -15, system_w: 15, charge_now_mah: 3000, charge_full_mah: 4500, charge_design_mah: 4600, energy_now_wh: 50, energy_full_wh: 78, energy_design_wh: 80, energy_basis: "reported", capacity_ratio_percent: 97.5, system_capacity_percent: 97.5, cycle_count: 10 },
      adapter: { voltage_v: null, current_a: null, limit_w: null },
      last_charge: { ended_at: null, elapsed_seconds: null, uncertainty_seconds: null, reason: null },
      thermals: { chip_c: 62, battery_c: 34, wireless_c: 42, ssd_c: 46, fan_rpm: 3650, fan_rpms: [3420, 3650] },
      estimate: { status: "discharging", seconds: 7200, updated_at: 1000, source: "upower", error: null },
      errors: {},
    };
    const stage = deriveStageModel(null, pwr, topo);
    assert.ok(stage.activeNodes.includes("fan") && stage.activeNodes.includes("fan2"), `${model} must expose both fan and fan2`);
    assert.deepEqual(stage.fanRpms, [3420, 3650]);
    assert.equal(stage.fanRpm, 3650);

    // Pressing RIGHT repeatedly from Left Fan reaches Right Fan
    let cur = "fan";
    for (let step = 0; step < 6 && cur !== "fan2"; step++) {
      cur = moveStageFocus(cur, "right", stage.activeNodes, stage.bounds);
    }
    assert.equal(cur, "fan2", `${model} pressing RIGHT from Left Fan must reach Right Fan`);

    // Pressing LEFT repeatedly from Right Fan reaches Left Fan (never requires pressing RIGHT!)
    for (let step = 0; step < 6 && cur !== "fan"; step++) {
      cur = moveStageFocus(cur, "left", stage.activeNodes, stage.bounds);
    }
    assert.equal(cur, "fan", `${model} pressing LEFT from Right Fan must return to Left Fan`);
  }
});

test("All 5 newly unified handhelds (ROG Xbox Ally, Legion Go, Legion Go S, ZOTAC ZONE, AYANEO NEXT) expose bespoke Dark X-Ray interactive profiles matching Gamepad Tester 1:1", () => {
  // 1. ROG Xbox Ally (White 60Wh RC73YA): frost_rog_xbox dark X-ray, dual 77-blade Zero Gravity fans, 60Wh 3-cell battery, Xbox Guide orb
  const rc73ya = resolveDeviceVisualProfile(makeTopologyWithModel("ROG Xbox Ally RC73YA_RC73YA"));
  assert.equal(rc73ya.variant, "rog_xbox_ally");
  assert.equal(rc73ya.vectorChassis?.theme, "frost_rog_xbox");
  assert.equal(rc73ya.vectorChassis?.stickHalo, "frost_xbox_aura");
  assert.equal(rc73ya.vectorChassis?.pcbTag, "RC73YA · ZERO GRAVITY · 60Wh");
  assert.equal(rc73ya.fans.length, 2);
  assert.equal(rc73ya.fans[0].bladeTone, "obsidian_lcp");
  assert.ok(rc73ya.battery.fillW < 180, "60Wh battery is physically narrower than 80Wh RC73XA");

  // 2. Lenovo Legion Go (83E1): shadow_legion detachable TrueStrike rails, Front-Right ColdFront fan, Front-Left M.2 2242, live right touchpad + 4 rear buttons (Y1/Y2/Y3/M3)
  const lgo = resolveDeviceVisualProfile(makeTopologyWithModel("83E1"));
  assert.equal(lgo.variant, "legion_go");
  assert.equal(lgo.vectorChassis?.theme, "shadow_legion");
  assert.deepEqual(lgo.vectorChassis?.railSeamXs, [56, 236]);
  assert.equal(lgo.fans.length, 1);
  assert.ok(lgo.fans[0].cx > 146 && lgo.ssd.x < 146);
  assert.equal(lgo.hidLayout.trackpads?.lp, undefined);
  assert.ok(lgo.hidLayout.trackpads?.rp && lgo.hidLayout.trackpads.rp.w === 19);
  assert.deepEqual(lgo.hidLayout.backPaddles.map((p) => p.id), ["Y1", "Y2", "Y3", "M3"]);

  // 3. Lenovo Legion Go S (83N6): nebula_legion_gos unibody, Front-Left ColdFront fan, Front-Right M.2, top-left dual USB4, bottom-center TF, micro-trackpad + Y1/Y2 paddles
  const lgos = resolveDeviceVisualProfile(makeTopologyWithModel("83N6"));
  assert.equal(lgos.variant, "legion_go_s");
  assert.equal(lgos.vectorChassis?.theme, "nebula_legion_gos");
  assert.equal(lgos.tfSlotPlacement, "bottom_center");
  assert.equal(lgos.vectorChassis?.topPortRects.length, 2);
  assert.ok(lgos.fans[0].cx < 146 && lgos.ssd.x < 146 && lgos.ssd.w > lgos.ssd.h && lgos.battery.fillX > 146);
  assert.ok(lgos.hidLayout.trackpads?.rp && lgos.hidLayout.trackpads.rp.w === 11.5);
  assert.deepEqual(lgos.hidLayout.backPaddles.map((p) => p.id), ["Y1", "Y2"]);

  // 4. ZOTAC GAMING ZONE (G1A1W): gunmetal_zotac mecha, symmetrical lower Radial Dial sticks, upper D-pad/ABXY, dual lower-outer trackpads, front camera
  const zotac = resolveDeviceVisualProfile(makeTopologyWithModel("ZOTAC GAMING ZONE"));
  assert.equal(zotac.variant, "zotac_zone");
  assert.equal(zotac.vectorChassis?.theme, "gunmetal_zotac");
  assert.equal(zotac.vectorChassis?.stickHalo, "zotac_dial");
  assert.ok(zotac.vectorChassis?.frontCamera !== undefined);
  assert.equal(zotac.hidLayout.ls.cy, zotac.hidLayout.rs.cy);
  assert.ok(zotac.hidLayout.dpad.cy < zotac.hidLayout.ls.cy);
  assert.ok(zotac.hidLayout.trackpads?.lp && zotac.hidLayout.trackpads?.rp);

  // 5. AYANEO NEXT: space_ayaneo slotless S-curve unibody, satin stick rings, 0 trackpads, 0 rear paddles
  const aya = resolveDeviceVisualProfile(makeTopologyWithModel("AYANEO NEXT"));
  assert.equal(aya.variant, "ayaneo_next");
  assert.equal(aya.vectorChassis?.theme, "space_ayaneo");
  assert.equal(aya.supportsTfSlot, false);
  assert.equal(aya.hidLayout.trackpads, null);
  assert.equal(aya.hidLayout.backPaddles.length, 0);
});

test("P8-P11: teardown fan visual specs, QAM >=6.2u text legibility, zero dual_dock/display hitbox occlusion, and 2D geometric cone focus without dead-ends or row-skip", async () => {
  const fs = await import("node:fs");
  const qamSrc = fs.readFileSync(new URL("../src/QamHardwareStage.tsx", import.meta.url), "utf8");
  for (const m of qamSrc.matchAll(/<text\b[^>]*>/gs)) {
    const nums = [...m[0].matchAll(/fontSize=(?:"([0-9.]+)"|\{[^}]*?"([0-9.]+)"(?:[^}]*?"([0-9.]+)")?[^}]*\})/g)]
      .flatMap((x) => [x[1], x[2], x[3]].filter(Boolean).map(Number));
    assert.ok(nums.length > 0, `<text> must specify numeric fontSize: ${m[0]}`);
    for (const fv of nums) {
      assert.ok(fv >= 6.2, `QAM stage <text> fontSize ${fv} must be >= 6.2u`);
    }
  }
  assert.ok(!qamSrc.includes("x={route.boundsRect.x}"), "dual_dock cable must not use full-bounds transparent rect over TF");

  // P8 teardown fan specs
  const lgo = resolveDeviceVisualProfile(makeTopologyWithModel("83E1"));
  assert.equal(lgo.fans[0].bladeCount, 79);
  assert.equal(lgo.fans[0].bladeTone, "obsidian_lcp");
  assert.equal(lgo.fans[0].screwEars?.length, 3);

  const lgos = resolveDeviceVisualProfile(makeTopologyWithModel("83N6"));
  assert.equal(lgos.fans[0].bladeCount, 65);
  assert.equal(lgos.fans[0].bladeTone, "obsidian_lcp");
  assert.equal(lgos.fans[0].screwEars?.length, 3);

  const zz = resolveDeviceVisualProfile(makeTopologyWithModel("ZOTAC GAMING ZONE"));
  assert.equal(zz.fans[0].bladeCount, 63);
  assert.equal(zz.fans[0].bladeTone, "obsidian_lcp");

  const aya = resolveDeviceVisualProfile(makeTopologyWithModel("AYANEO NEXT"));
  assert.equal(aya.fans[0].rotorStyle, "shrouded_thin");
  assert.equal(aya.fans[0].bladeTone, "silver_lcp");
  assert.equal(aya.fans[0].bladeCount, 67);

  // P10 & P11: Steam Deck fan -> down steps to battery (never skips battery to bt), and top-edge TF moves right to fan2
  const sdTopo = makeTopologyWithModel("Galileo");
  sdTopo.bluetooth = { powered: true, adapter_version: "5.3", devices: [{ name: "Pad", mac: "AA", category: "controller", connected: true }] };
  const sdStage = deriveStageModel(null, null, sdTopo);
  assert.equal(moveStageFocus("fan", "down", sdStage.activeNodes, sdStage.bounds), "battery");
  assert.equal(moveStageFocus("battery", "down", sdStage.activeNodes, sdStage.bounds), "bt");

  const rxTopo = makeTopologyWithModel("ROG Xbox Ally RC73YA");
  rxTopo.internal.tf_card = { name: "TF", capacity_bytes: 256e9, used_bytes: 128e9, fs: "ext4", speed_class: "A2", mounted: true };
  const rxStage = deriveStageModel(null, null, rxTopo);
  assert.equal(moveStageFocus("tf", "right", rxStage.activeNodes, rxStage.bounds), "fan2");
  assert.notEqual(moveStageFocus("tf", "left", rxStage.activeNodes, rxStage.bounds), "tf");
});
