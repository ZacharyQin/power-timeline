import assert from "node:assert/strict";
import { test } from "node:test";
import { Effect, Layer } from "effect";
import {
  btLevelSegments,
  buildPowerSplitLayout,
  deckChipTargetRpm,
  deckFanHasPowerFeedForward,
  deckHardwareBaseAsset,
  deckPowerFeedForwardRpm,
  deckSsdTargetRpm,
  deriveKpiRail,
  deriveUsbCableView,
  formatRailMiniWatts,
  deriveStageModel,
  fanSpinDuration,
  isJupiterBoard,
  nextDeckFanCurveView,
  fmtTemp,
  formatBytes,
  HID_BTN,
  INITIAL_HID_STATE,
  moveStageFocus,
  reconcileFocus,
  rssiToBars,
  tempCloudPalette,
} from "../src/qamHardwareState.ts";
import { importSource } from "./helpers/import_source.mjs";
const { createPowerApp, PowerRpc } = await importSource("effectRuntime.ts");

function baseSnapshot(supply = "external") {
  return {
    epoch: "ep-1",
    revision: 1,
    status: "recording",
    error: null,
    sample: {
      timestamp: 1000,
      battery_percent: 80,
      supply,
      battery_state: supply === "external" ? "Charging" : "Discharging",
      battery_w: supply === "external" ? 18.2 : -9.4,
      system_w: 14.5,
      apu_w: 8.2,
      cpu_w: 3.1,
      soc_w: 1.5,
      gpu_w: 3.6,
      errors: {},
      segment: 1,
      break_reason: null,
    },
    power_flow: {
      timestamp: 1000,
      mode: supply,
      battery_state: supply === "external" ? "Charging" : "Discharging",
      input_w: supply === "external" ? 32.5 : null,
      input_v: supply === "external" ? 14.9 : null,
      input_a: supply === "external" ? 2.18 : null,
      battery_net_w: supply === "external" ? 18.0 : -9.4,
      battery_v: 8.2,
      battery_a: 2.2,
      apu_w: 8.2,
      apu_source: "gpu_metrics",
      peripheral_w: 6.3,
      difference_w: 0,
      pd_voltage_v: 15,
      pd_current_a: 3,
      rails: {
        cpu: { w: 3.1, voltage_v: 1, current_a: 3.1 },
        soc: { w: 1.5, voltage_v: 1, current_a: 1.5 },
        gpu: { w: 3.6, voltage_v: 1, current_a: 3.6 },
      },
      cores_w: [1, 1, 0.6, 0.5],
      read_span_ms: 4,
      errors: {},
    },
    sessions: [],
    model: "Galileo",
    storage_bytes: 1024,
    storage_limit_bytes: 1048576,
  };
}

function basePowerInfo() {
  return {
    timestamp: 1000,
    battery: {
      model: "VLV",
      manufacturer: "Getac",
      technology: "Li-ion",
      supply: "external",
      state: "Charging",
      percent: 80,
      voltage_v: 8.2,
      current_a: 2.2,
      net_w: 18,
      system_w: 14.5,
      charge_now_mah: 4000,
      charge_full_mah: 5000,
      charge_design_mah: 5000,
      energy_now_wh: 40,
      energy_full_wh: 50,
      energy_design_wh: 50,
      energy_basis: "reported",
      capacity_ratio_percent: 100,
      system_capacity_percent: 80,
      cycle_count: 12,
    },
    adapter: { voltage_v: 15, current_a: 3, limit_w: 45 },
    last_charge: { ended_at: null, elapsed_seconds: null, uncertainty_seconds: null, reason: null },
    thermals: { chip_c: 68, battery_c: 31, wireless_c: 44, ssd_c: 39, fan_rpm: 3600 },
    estimate: { status: "available", seconds: 1800, updated_at: 1000, source: "upower", error: null },
    errors: {},
  };
}

function makeTopology(overrides = {}) {
  return {
    observed_at: 1000,
    usb_c: {
      supply_protocol: "pd",
      is_direct_charger: false,
      is_reverse_power: false,
      displays: [],
      dock: null,
      peripherals: [],
      ...(overrides.usb_c ?? {}),
    },
    internal: {
      board: { model: "Galileo", apu: "AMD Custom APU", ram_gb: 16, ram_type: "LPDDR5" },
      nvme: {
        model: "WD SN740",
        capacity_bytes: 1000 * 1073741824,
        used_bytes: 500 * 1073741824,
        home_used_bytes: 400 * 1073741824,
        temp_composite_c: 39,
        temp_ctrl_c: 41,
        temp_nand_c: 36,
        pcie_gen: 3,
        pcie_lanes: 4,
      },
      tf_card: null,
      wifi: {
        iface: "wlan0",
        ssid: "Home5G",
        band_ghz: 5,
        link_mbps: 866,
        signal_dbm: -48,
        ipv4: "192.168.1.20/24",
        is_default_route: true,
      },
      ...(overrides.internal ?? {}),
    },
    bluetooth: {
      powered: true,
      adapter_version: "5.3",
      devices: [],
      ...(overrides.bluetooth ?? {}),
    },
    errors: {},
  };
}

test("helper formatters and visual scales stay bounded and clean", () => {
  assert.equal(fmtTemp(null, "C"), "—");
  assert.equal(fmtTemp(50, "C"), "50°C");
  assert.equal(fmtTemp(50, "F"), "122°F");
  assert.equal(tempCloudPalette(null, "cpu").op, 0);
  assert.equal(tempCloudPalette(86, "cpu").core, "#ff6b3b");
  assert.equal(tempCloudPalette(78, "cpu").core, "#f7a552");
  assert.equal(tempCloudPalette(65, "cpu").core, "#ffcf63");
  assert.equal(tempCloudPalette(55, "cpu").core, "#7bdcc5");
  assert.equal(tempCloudPalette(44, "bat").core, "#f7aa57");
  assert.equal(tempCloudPalette(40, "bat").core, "#ebd67e");
  assert.equal(tempCloudPalette(35, "bat").core, "#7bdcc5");
  assert.equal(tempCloudPalette(72, "ssd").core, "#f7a552");
  assert.equal(tempCloudPalette(60, "ssd").core, "#edd47a");
  assert.equal(tempCloudPalette(45, "ssd").core, "#7de0c8");
  assert.equal(tempCloudPalette(80, "wifi").core, "#f7aa57");
  assert.equal(tempCloudPalette(70, "wifi").core, "#f2cf72");
  assert.equal(tempCloudPalette(60, "wifi").core, "#7bdcc5");
  assert.equal(rssiToBars(null), 0);
  assert.equal(rssiToBars(-42), 4);
  assert.equal(rssiToBars(-60), 3);
  assert.equal(rssiToBars(-72), 2);
  assert.equal(rssiToBars(-90), 1);
  assert.equal(btLevelSegments("full"), 4);
  assert.equal(btLevelSegments("high"), 3);
  assert.equal(btLevelSegments("normal"), 2);
  assert.equal(btLevelSegments("low"), 1);
  assert.equal(btLevelSegments(null), 0);
  assert.equal(formatBytes(null), "—");
  assert.equal(formatBytes(5 * 1073741824), "5.0 GB");
  assert.equal(formatBytes(512 * 1073741824), "512 GB");
  assert.equal(formatBytes(2048 * 1073741824), "2.00 TB");
  assert.equal(fanSpinDuration(0), null);
  assert.equal(fanSpinDuration(5200), "0.45s");
  assert.equal(fanSpinDuration(3600), "0.9s");
  assert.equal(fanSpinDuration(2000), "1.5s");
  assert.equal(fanSpinDuration(1200), "2.2s");
});

test("deriveStageModel covers all 7 topology layouts and 45-degree cone navigation", () => {
  const info = basePowerInfo();

  // 1. Dual Dock + Display + TF + BT
  const dual = deriveStageModel(
    baseSnapshot("external"),
    info,
    makeTopology({
      usb_c: {
        displays: [{ connector: "DP-1", name: null, width: 1920, height: 1080, refresh_hz: 60, is_mst: false, dp_lanes: 4, audio_active: true }],
        dock: { present: true, name: "Hub", speed_mbps: 10000, self_powered: true, physical_ports: 4, occupied_ports: 2, has_ethernet: true, has_display_pass: true },
      },
      internal: { tf_card: { name: "SN512", capacity_bytes: 512 * 1073741824, used_bytes: 256 * 1073741824, fs: "ext4", speed_class: "C10·U3·V30·A2", mounted: true } },
      bluetooth: { devices: [{ address: "AA:BB", name: "Xbox", category: "controller", rssi_dbm: -40, battery_kind: "percent", battery_percent: 57, battery_level: null, audio: null }] },
    }),
  );
  assert.equal(dual.layoutKind, "dual_dock");
  assert.equal(dual.stageHeight, 226);
  assert.ok(dual.activeNodes.includes("tf") && dual.activeNodes.includes("bt"));
  // Verified v9 symmetric navigation: dock <- display AND display -> dock AND battery ^ display
  assert.equal(moveStageFocus("display", "right", dual.activeNodes, dual.bounds), "dock");
  assert.equal(moveStageFocus("dock", "left", dual.activeNodes, dual.bounds), "display");
  assert.equal(moveStageFocus("battery", "up", dual.activeNodes, dual.bounds), "display");
  assert.equal(moveStageFocus("battery", "right", dual.activeNodes, dual.bounds), "fan");
  assert.equal(moveStageFocus("battery", "down", dual.activeNodes, dual.bounds), "bt");

  // 2. Single Charger (direct charger, TF absent -> hidden)
  const charger = deriveStageModel(baseSnapshot("external"), info, makeTopology({ usb_c: { is_direct_charger: true } }));
  assert.equal(charger.layoutKind, "single_charger");
  assert.equal(charger.hasTf, false);
  assert.equal(reconcileFocus("tf", charger.activeNodes), "battery");

  // 3. Single Dock / Display / Storage / Handheld BT / Handheld
  assert.equal(
    deriveStageModel(baseSnapshot("external"), info, makeTopology({ usb_c: { dock: { present: true, name: null, speed_mbps: 10000, self_powered: true, physical_ports: 4, occupied_ports: 1, has_ethernet: false, has_display_pass: false } } })).layoutKind,
    "single_dock",
  );
  assert.equal(
    deriveStageModel(baseSnapshot("external"), info, makeTopology({ usb_c: { displays: [{ connector: "DP-1", name: "4K", width: 3840, height: 2160, refresh_hz: 60, is_mst: false, dp_lanes: 4, audio_active: true }] } })).layoutKind,
    "single_display",
  );
  assert.equal(
    deriveStageModel(baseSnapshot("battery"), info, makeTopology({ usb_c: { is_reverse_power: true, peripherals: [{ usb_path: "2-1", category: "storage", name: "NVMe", speed_mbps: 10000, storage: { capacity_bytes: 500 * 1073741824, used_bytes: null, mounted: false, protocol: "uas", partitions: [] }, network: null, battery: null }] } })).layoutKind,
    "single_storage",
  );
  const usbPad = deriveStageModel(
    baseSnapshot("battery"),
    info,
    makeTopology({
      usb_c: {
        is_reverse_power: true,
        peripherals: [
          {
            usb_path: "1-1",
            category: "controller",
            name: "Microsoft Controller",
            vid: "045e",
            pid: "0b12",
            controller_kind: "xbox",
            speed_mbps: 12,
            storage: null,
            network: null,
            battery: null,
          },
        ],
      },
    }),
  );
  assert.equal(usbPad.layoutKind, "single_controller");
  assert.equal(usbPad.stageMode, "plugged");
  assert.equal(usbPad.stageHeight, 226);
  assert.equal(usbPad.usbControllerCount, 1);
  assert.ok(usbPad.activeNodes.includes("ext_pad") && usbPad.activeNodes.includes("cable"));
  assert.equal(moveStageFocus("battery", "up", usbPad.activeNodes, usbPad.bounds), "ext_pad");
  assert.equal(moveStageFocus("ext_pad", "right", usbPad.activeNodes, usbPad.bounds), "cable");
  const hhBt = deriveStageModel(
    baseSnapshot("battery"),
    info,
    makeTopology({ bluetooth: { devices: [{ address: "AA", name: "Pad", category: "controller", rssi_dbm: -45, battery_kind: "none", battery_percent: null, battery_level: null, audio: null }] } }),
  );
  assert.equal(hhBt.layoutKind, "handheld_bt");
  assert.equal(hhBt.stageHeight, 226);

  const hh = deriveStageModel(baseSnapshot("battery"), info, makeTopology());
  assert.equal(hh.layoutKind, "handheld");
  assert.equal(hh.stageHeight, 154);
});

test("Effect PowerApp manages visibility-scoped HID watch, epoch guards, and dirty-only HID updates", async () => {
  const hidCalls = [];
  let topoCalls = 0;
  const TestRpcLayer = Layer.succeed(PowerRpc, {
    getSnapshot: () => Effect.succeed(baseSnapshot("external")),
    getPowerInfo: () => Effect.succeed(basePowerInfo()),
    getHardwareTopology: () =>
      Effect.sync(() => {
        topoCalls += 1;
        return makeTopology({ usb_c: { is_direct_charger: true } });
      }),
    setHidWatch: (enabled) =>
      Effect.sync(() => {
        hidCalls.push(enabled);
        return { enabled, available: true };
      }),
  });

  const app = createPowerApp(TestRpcLayer, { snapshotMs: 60000, powerInfoMs: 60000, topologyMs: 60000 });
  const hidObserved = [];
  const unsubHid = app.subscribeHid((h) => hidObserved.push(h));

  try {
    app.setQamActive(true);
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(hidCalls, [true]);
    assert.equal(topoCalls, 1);
    assert.equal(app.getTelemetry().snapshot?.epoch, "ep-1");

    // Epoch/revision guard ignores older revision
    app.receiveSnapshot({ ...baseSnapshot("external"), revision: 5 });
    app.receiveSnapshot({ ...baseSnapshot("external"), revision: 2 });
    assert.equal(app.getTelemetry().snapshot?.revision, 5);

    // Dirty-only HID delivery ignores duplicate frames
    const activeHid = { ...INITIAL_HID_STATE, buttons: HID_BTN.A | HID_BTN.LS_CAP };
    app.receiveHid(activeHid);
    app.receiveHid({ ...activeHid });
    assert.equal(hidObserved.length, 1);

    // UI focus & unit transitions
    app.selectPart("charger");
    app.enterDetail();
    assert.equal(app.getUi().focus, "charger");
    assert.equal(app.getUi().focusLayer, "DETAIL_FOCUS");
    app.exitDetail();
    app.toggleUnit();
    assert.equal(app.getUi().unit, "F");

    // Trackpad haptics toggle syncs live when QAM is active
    assert.equal(app.getUi().padHaptics, true);
    app.togglePadHaptics();
    assert.equal(app.getUi().padHaptics, false);
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(hidCalls, [true, true]);
    app.setPadHaptics(true);
    assert.equal(app.getUi().padHaptics, true);
    assert.equal(app.getUi().rightStickScroll, true);
    app.toggleRightStickScroll();
    assert.equal(app.getUi().rightStickScroll, false);
    app.setRightStickScroll(true);
    assert.equal(app.getUi().rightStickScroll, true);
    await new Promise((r) => setTimeout(r, 40));

    // Concurrent full-page (e.g. Settings) mounting with active=false and unmounting must NOT kill QAM's live HID session
    const pageOwner = Symbol("settings-page");
    app.setSessionActive(pageOwner, false);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(hidCalls, [true, true, true]);
    app.setSessionActive(pageOwner, false);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(hidCalls, [true, true, true]);

    // Closing QAM mathematically runs acquireRelease finalizer -> setHidWatch(false) + neutral HID reset
    app.setQamActive(false);
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(hidCalls, [true, true, true, false]);
    assert.equal(app.getHid().buttons, 0);
  } finally {
    unsubHid();
    await app.dispose();
  }
});

test("buildPowerSplitLayout handles unplugged 2-branch, charging 3-branch, assist 3-branch, and null flow", () => {
  const unplugged = buildPowerSplitLayout(
    { timestamp: 1, mode: "battery", input_w: 7.5, apu_w: 3.2, peripheral_w: 4.3, battery_net_w: -7.5, input_v: null, input_a: null, pd_voltage_v: null, pd_current_a: null, difference_w: null, rails: { cpu: null, gpu: null, soc: null } },
    false,
  );
  assert.equal(unplugged.hasThird, false);
  assert.equal(unplugged.trunkWText, "7.5 W");
  assert.equal(unplugged.trunkSubKind, "battery");
  assert.equal(unplugged.ribbons.length, 2);

  const charging = buildPowerSplitLayout(
    { timestamp: 1, mode: "external", input_w: 38.0, apu_w: 6.0, peripheral_w: 4.0, battery_net_w: 28.0, input_v: 15, input_a: 2.5, pd_voltage_v: 15, pd_current_a: 3, difference_w: null, rails: { cpu: null, gpu: null, soc: null } },
    false,
  );
  assert.equal(charging.hasThird, true);
  assert.equal(charging.batAssist, false);
  assert.equal(charging.trunkSubKind, "external");
  assert.equal(charging.ribbons.length, 3);
  assert.equal(charging.ribbons[2].valText, "+28.0W");

  const assist = buildPowerSplitLayout(
    { timestamp: 1, mode: "external", input_w: 15.0, apu_w: 14.0, peripheral_w: 6.0, battery_net_w: -5.0, input_v: 5, input_a: 3, pd_voltage_v: 5, pd_current_a: 3, difference_w: null, rails: { cpu: null, gpu: null, soc: null } },
    true,
  );
  assert.equal(assist.hasThird, true);
  assert.equal(assist.batAssist, true);
  assert.equal(assist.trunkWText, "20.0 W");
  assert.equal(assist.trunkSubKind, "assist");
  assert.equal(assist.trunkSubText, "15W + 5W");
  assert.equal(assist.ribbons[2].gradKey, "assist");

  const missing = buildPowerSplitLayout(null, false);
  assert.equal(missing.trunkWText, "— W");
  assert.equal(missing.ribbons.length, 2);
});

test("setHidWatch RPCs are strictly serialized so rapid haptics toggles and close never reorder (P1/P2)", async () => {
  const calls = [];
  const gates = [];
  let inFlight = 0;
  let maxConcurrent = 0;

  const SlowRpcLayer = Layer.succeed(PowerRpc, {
    getSnapshot: () => Effect.succeed({ epoch: "e1", revision: 1, sample: null }),
    getPowerInfo: () => Effect.succeed({}),
    getHardwareTopology: () => Effect.succeed({}),
    setHidWatch: (enabled, haptics) =>
      Effect.promise(() => {
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        calls.push({ enabled, haptics });
        return new Promise((resolve) => {
          gates.push(() => {
            inFlight -= 1;
            resolve({ enabled, available: enabled, haptics: Boolean(haptics) });
          });
        });
      }),
  });

  const app = createPowerApp(SlowRpcLayer, { snapshotMs: 60000, powerInfoMs: 60000, topologyMs: 60000 });
  const o1 = Symbol("o1");

  // P1: open QAM (first setHidWatch(true, true) stalls), toggle haptics off while in-flight
  app.setSessionActive(o1, true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { enabled: true, haptics: true });

  app.setPadHaptics(false);
  await new Promise((r) => setTimeout(r, 10));
  // Must NOT launch a concurrent second RPC while first is still in flight
  assert.equal(calls.length, 1);
  assert.equal(maxConcurrent, 1);

  // Release first RPC -> reconciler must immediately follow up with setHidWatch(true, false)
  gates.shift()();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], { enabled: true, haptics: false });
  assert.equal(maxConcurrent, 1);

  // P2: close QAM while setHidWatch(true, false) is still in flight
  app.setSessionActive(o1, false);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.length, 2);

  // Release second RPC -> reconciler must follow up with setHidWatch(false) so no HID thread leaks
  gates.shift()();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls.length, 3);
  assert.equal(calls[2].enabled, false);
  assert.equal(maxConcurrent, 1);

  gates.shift()();
  await app.dispose();
});

test("unavailable or rejected setHidWatch is never cached as acknowledged, and dispose is terminal", async () => {
  let attempt = 0;
  const calls = [];
  const FlakyRpcLayer = Layer.succeed(PowerRpc, {
    getSnapshot: () => Effect.succeed({ epoch: "e1", revision: 1, sample: null }),
    getPowerInfo: () => Effect.succeed({}),
    getHardwareTopology: () => Effect.succeed({}),
    setHidWatch: (enabled, haptics) => {
      attempt += 1;
      calls.push({ enabled, haptics, attempt });
      if (attempt === 1) {
        return Effect.succeed({ enabled: false, available: false });
      }
      if (attempt === 2) {
        return Effect.fail(new Error("transient rpc failure"));
      }
      return Effect.succeed({ enabled, available: true, haptics: Boolean(haptics) });
    },
  });

  const app = createPowerApp(FlakyRpcLayer, { snapshotMs: 60000, powerInfoMs: 60000, topologyMs: 60000 });
  const o1 = Symbol("o1");
  const o2 = Symbol("o2");

  app.setSessionActive(o1, true);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls.length, 1);

  app.setPadHaptics(false);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls.length, 2);

  app.setPadHaptics(true);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls.length, 3);

  app.setSessionActive(o2, true);
  app.closeAllSessions();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls[calls.length - 1].enabled, false);

  app.receiveHid({ ...app.getHid(), buttons: 1 });
  assert.equal(app.getHid().buttons, 0, "late HID frame while closed must be ignored");

  const beforeDispose = calls.length;
  await app.dispose();
  app.setSessionActive(o1, true);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls.length, beforeDispose);
});

test("in-flight setHidWatch(false) from full-page unmount never wipes live HID state after QAM reopens", async () => {
  const calls = [];
  const gates = [];
  const SlowRpcLayer = Layer.succeed(PowerRpc, {
    getSnapshot: () => Effect.succeed({ epoch: "e1", revision: 1, sample: null }),
    getPowerInfo: () => Effect.succeed({}),
    getHardwareTopology: () => Effect.succeed({}),
    setHidWatch: (enabled, haptics) =>
      Effect.promise(() => {
        calls.push({ enabled, haptics });
        return new Promise((resolve) => {
          gates.push(() => resolve({ enabled, available: enabled, haptics: Boolean(haptics) }));
        });
      }),
  });

  const app = createPowerApp(SlowRpcLayer, { snapshotMs: 60000, powerInfoMs: 60000, topologyMs: 60000 });
  const fullpageOwner = Symbol("fullpage");
  const qamOwner = Symbol("qam");

  app.setSessionActive(fullpageOwner, true);
  await new Promise((r) => setTimeout(r, 10));
  gates.shift()();
  await new Promise((r) => setTimeout(r, 10));

  // Unmount full-page route -> starts in-flight setHidWatch(false), then QAM mounts immediately
  app.setSessionActive(fullpageOwner, false);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.length, 2);
  assert.equal(calls[1].enabled, false);

  app.setSessionActive(qamOwner, true);
  app.receiveHid({ ...app.getHid(), ls_x: 0.85, ls_y: -0.25, buttons: 0x3ffff });
  assert.equal(app.getHid().ls_x, 0.85);

  // Late completion of setHidWatch(false) must NOT clear the active QAM HID state, and must re-enable watch
  gates.shift()();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(app.getHid().ls_x, 0.85);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].enabled, true);

  gates.shift()();
  await new Promise((r) => setTimeout(r, 10));
  app.setSessionActive(qamOwner, false);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(app.getHid().ls_x, 0, "closing QAM resets HID state immediately");
  gates.shift()();
  await app.dispose();
});

test("deriveKpiRail falls back cleanly on Steam Deck LCD plugged-in and battery states without EC live input", () => {
  // 1. Galileo OLED with live EC VBUS/IBUS
  const oled = deriveKpiRail(
    true,
    45,
    { system_w: null, apu_w: 11.4 },
    { input_w: 24.6, input_v: 15.1 },
    { adapter: { voltage_v: 15.0, current_a: 3.0, limit_w: 45 } },
  );
  assert.deepEqual(oled, { watts: 24.6, signedPrefix: "", labelKey: "qam.liveInput", subVoltageV: 15.1 });

  // 2. Jupiter LCD plugged in: no EC input_w, falls back to live APU chipPower + PD contract voltage
  const lcdPlugged = deriveKpiRail(
    true,
    45,
    { system_w: null, apu_w: 13.8 },
    { input_w: null, input_v: null },
    { adapter: { voltage_v: 15.0, current_a: 3.0, limit_w: 45 } },
  );
  assert.deepEqual(lcdPlugged, { watts: 13.8, signedPrefix: "", labelKey: "qam.chipPower", subVoltageV: 15.0 });

  // 3. Jupiter LCD plugged in before first gpu_metrics read: falls back to negotiated PD limit
  const lcdPdOnly = deriveKpiRail(
    true,
    45,
    { system_w: null, apu_w: null },
    { input_w: null, input_v: null },
    { adapter: { voltage_v: 15.0, current_a: 3.0, limit_w: 45 } },
  );
  assert.deepEqual(lcdPdOnly, { watts: 45, signedPrefix: "", labelKey: "qam.pdLimit", subVoltageV: 15.0 });

  // 4. Plugged in with nothing available yet
  const emptyPlugged = deriveKpiRail(true, null, null, null, null);
  assert.deepEqual(emptyPlugged, { watts: null, signedPrefix: "", labelKey: "qam.liveInput", subVoltageV: null });

  // 5. On battery: normal system_w vs fallback apu_w vs empty
  assert.deepEqual(
    deriveKpiRail(false, null, { system_w: 16.2, apu_w: 9.5 }, null, null),
    { watts: 16.2, signedPrefix: "-", labelKey: "qam.systemDraw", subVoltageV: null },
  );
  assert.deepEqual(
    deriveKpiRail(false, null, { system_w: null, apu_w: 9.5 }, null, null),
    { watts: 9.5, signedPrefix: "-", labelKey: "qam.chipPower", subVoltageV: null },
  );
  assert.deepEqual(
    deriveKpiRail(false, null, null, null, null),
    { watts: null, signedPrefix: "-", labelKey: "qam.systemDraw", subVoltageV: null },
  );
});

test("Steam Deck LCD (Jupiter) vs OLED (Galileo) hardware base asset and official Valve fan curves", () => {
  assert.equal(isJupiterBoard("Jupiter"), true);
  assert.equal(isJupiterBoard(" jupiter "), true);
  assert.equal(isJupiterBoard("F7A"), true);
  assert.equal(isJupiterBoard(" f7a "), true);
  assert.equal(isJupiterBoard("F7G"), false);
  assert.equal(deckHardwareBaseAsset("F7A"), "front-hardware-lcd.webp");
  assert.equal(deckFanHasPowerFeedForward("F7A"), false);
  assert.equal(isJupiterBoard("Galileo"), false);
  assert.equal(isJupiterBoard(null), false);

  assert.equal(deckHardwareBaseAsset("Jupiter"), "front-hardware-lcd.webp");
  assert.equal(deckHardwareBaseAsset("Galileo"), "front-hardware.webp");
  assert.equal(deckHardwareBaseAsset(null), "front-hardware.webp");

  assert.equal(deckFanHasPowerFeedForward("Jupiter"), false);
  assert.equal(deckFanHasPowerFeedForward("Galileo"), true);
  assert.equal(deckFanHasPowerFeedForward(null), true);

  // Galileo ffquad: quad(70)=3121, ff(15)=1800 -> 4921 RPM; >90C clamps to 7300
  assert.equal(deckPowerFeedForwardRpm(7, "Galileo"), 0);
  assert.equal(deckPowerFeedForwardRpm(15, "Galileo"), 1800);
  assert.equal(deckPowerFeedForwardRpm(15, "Jupiter"), 0);
  assert.equal(deckChipTargetRpm(70, 15, "Galileo"), 4921);
  assert.equal(deckChipTargetRpm(91, 7, "Galileo"), 7300);

  // Jupiter pure quadratic fit {{55, 2000}, {80, 5000}, {90, 7000}} with T_threshold=55 and zero power bonus
  assert.equal(deckChipTargetRpm(54, 15, "Jupiter"), 0);
  assert.equal(deckChipTargetRpm(55, 15, "Jupiter"), 1999);
  assert.equal(deckChipTargetRpm(80, 4, "Jupiter"), 4999);
  assert.equal(deckChipTargetRpm(90, 20, "Jupiter"), 6999);
  assert.equal(deckChipTargetRpm(91, 4, "Jupiter"), 7300);

  // Shared NVMe quadratic curve (T_threshold=55)
  assert.equal(deckSsdTargetRpm(54), 0);
  assert.equal(deckSsdTargetRpm(55), 2013);
  assert.equal(deckSsdTargetRpm(91), 7300);

  // Curve cycling skips APU power feed-forward view on Jupiter
  assert.equal(nextDeckFanCurveView("chip", "Galileo"), "ssd");
  assert.equal(nextDeckFanCurveView("ssd", "Galileo"), "power");
  assert.equal(nextDeckFanCurveView("power", "Galileo"), "chip");
  assert.equal(nextDeckFanCurveView("chip", "Jupiter"), "ssd");
  assert.equal(nextDeckFanCurveView("ssd", "Jupiter"), "chip");
  assert.equal(nextDeckFanCurveView("power", "Jupiter"), "chip");
});

test("formatRailMiniWatts handles signed battery net, LCD discharge fallback, and plugged-in bypass", () => {
  assert.equal(formatRailMiniWatts({ battery_state: "Discharging", battery_w: 16.8, system_w: null, apu_w: 12.4 }, { battery_net_w: -16.8 }), "-16.8W");
  assert.equal(formatRailMiniWatts({ battery_state: "Charging", battery_w: 18.4, system_w: null, apu_w: 8.0 }, { battery_net_w: 18.4 }), "+18.4W");
  assert.equal(formatRailMiniWatts({ battery_state: "Full", battery_w: 0, system_w: null, apu_w: 4.2 }, { battery_net_w: 0 }), "0.0W");
  assert.equal(formatRailMiniWatts({ battery_state: "Discharging", battery_w: 16.8, system_w: null, apu_w: 12.4 }, null), "-16.8W");
  assert.equal(formatRailMiniWatts({ battery_state: "Not charging", battery_w: 0.6, system_w: null, apu_w: 11.2 }, { battery_net_w: null, input_w: 15.4 }), "15.4W");
  assert.equal(formatRailMiniWatts({ battery_state: "Not charging", battery_w: null, system_w: null, apu_w: 12.4 }, { battery_net_w: null, input_w: null }), "12.4W");
  assert.equal(formatRailMiniWatts(null, null), "—");
});


test("deriveUsbCableView covers OLED live VBUS/IBUS, LCD PD + chip power fallback, OTG 5V, and unplugged states", () => {
  const oled = deriveUsbCableView(
    { plugged: true, reversePower: false, slowCharge: false, liveInputW: 28.4, pdLimitW: 45 },
    { apu_w: 14.2 },
    { input_v: 15.02, input_a: 1.89 },
    { adapter: { voltage_v: 15, current_a: 3 } },
  );
  assert.equal(oled.pillText, "⚡ 28.4W");
  assert.equal(oled.heroLabelKey, "qam.liveInput");
  assert.equal(oled.heroValueText, "28.4");
  assert.equal(oled.heroHasUnit, true);
  assert.equal(oled.vbusLabelKey, null);
  assert.equal(oled.vbusValueText, "15.02 V");
  assert.equal(oled.ibusLabelKey, null);
  assert.equal(oled.ibusValueText, "1.89 A");

  const lcdSlow = deriveUsbCableView(
    { plugged: true, reversePower: false, slowCharge: true, liveInputW: null, pdLimitW: 15 },
    { apu_w: 11.6 },
    { input_v: null, input_a: null },
    { adapter: { voltage_v: 5, current_a: 3 } },
  );
  assert.equal(lcdSlow.pillText, "⚠ PD 15W");
  assert.equal(lcdSlow.heroLabelKey, "qam.pdLimit");
  assert.equal(lcdSlow.heroValueText, "15");
  assert.equal(lcdSlow.heroHasUnit, true);
  assert.equal(lcdSlow.vbusLabelKey, "qam.pd");
  assert.equal(lcdSlow.vbusValueText, "5.0V · 3.0A");
  assert.equal(lcdSlow.ibusLabelKey, "qam.chipPower");
  assert.equal(lcdSlow.ibusValueText, "11.6 W");

  const otg = deriveUsbCableView(
    { plugged: false, reversePower: true, slowCharge: false, liveInputW: null, pdLimitW: null },
    null,
    null,
    null,
  );
  assert.equal(otg.pillText, "← 5V");
  assert.equal(otg.heroValueText, "—");
  assert.equal(otg.heroHasUnit, false);
  assert.equal(otg.vbusValueText, "—");
  assert.equal(otg.ibusValueText, "—");
});
