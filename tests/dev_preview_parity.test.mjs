import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
  applyDevDevicePreview,
  DEV_DEVICE_PRESETS,
  notifyDevPreviewEnvironmentChanged,
  setDevDevicePreview,
} from "../src/devPreview.ts";
import { isSlotlessHandheldModel, resolveDeviceVisualProfile } from "../src/deviceVisualProfile.ts";
import { loadReplayedDevices } from "./helpers/replayed_devices.mjs";

const GROUND_TRUTH = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "fixtures/hardware_ground_truth.json"), "utf8"),
);

function baseDeckHostSnapshot(supply = "battery") {
  return {
    epoch: "e1",
    revision: 1,
    status: "recording",
    error: null,
    model: "Galileo",
    storage_bytes: 1024,
    storage_limit_bytes: 67108864,
    sessions: [],
    sample: {
      timestamp: 1000,
      battery_percent: 78,
      supply,
      battery_state: supply === "external" ? "Charging" : "Discharging",
      battery_w: 14.2,
      system_w: supply === "battery" ? 14.2 : null,
      apu_w: 8.6,
      cpu_w: 4.2,
      soc_w: 1.1,
      gpu_w: 3.3,
      errors: {},
    },
    power_flow: {
      timestamp: 1000,
      mode: supply,
      battery_state: supply === "external" ? "Charging" : "Discharging",
      input_w: 14.2,
      input_v: 15.0,
      input_a: 0.95,
      battery_net_w: supply === "external" ? 8.0 : -14.2,
      battery_v: 8.1,
      battery_a: 1.75,
      apu_w: 8.6,
      apu_source: "gpu_metrics",
      peripheral_w: 5.6,
      difference_w: 5.6,
      pd_voltage_v: supply === "external" ? 15.0 : null,
      pd_current_a: supply === "external" ? 3.0 : null,
      rails: {
        cpu: { w: 4.2, voltage_v: null, current_a: null },
        soc: { w: 1.1, voltage_v: null, current_a: null },
        gpu: { w: 3.3, voltage_v: null, current_a: null },
      },
      cores_w: [1.0, 1.1, 1.0, 1.1],
      read_span_ms: 1.2,
      errors: {},
    },
  };
}

function baseDeckPowerInfo(supply = "battery") {
  return {
    timestamp: 1000,
    battery: {
      model: "Galileo",
      manufacturer: "Valve",
      technology: "Li-Ion",
      board_model: "Galileo",
      supply,
      state: supply === "external" ? "Charging" : "Discharging",
      percent: 78,
      voltage_v: 8.1,
      current_a: 1.75,
      net_w: -14.2,
      system_w: 14.2,
      charge_now_mah: 5000,
      charge_full_mah: 6400,
      charge_design_mah: 6470,
      energy_now_wh: 39.0,
      energy_full_wh: 50.0,
      energy_design_wh: 50.0,
      energy_basis: "reported",
      capacity_ratio_percent: 100,
      system_capacity_percent: 100,
      cycle_count: 12,
      pack_layout: "deck_l_2s1p",
      series_cells: 2,
      charge_limit_supported: true,
      sailing_supported: true,
    },
    adapter: { voltage_v: null, current_a: null, limit_w: null },
    thermals: { chip_c: 58, battery_c: 33, wireless_c: 41, ssd_c: 44, fan_rpm: 2400 },
    estimate: { status: "discharging", seconds: 7200, updated_at: 1000, source: "upower", error: null },
    errors: {},
  };
}

test("devPreview presets align 1:1 with hardware_ground_truth.json and real Rust replayed snapshots", () => {
  const replayed = loadReplayedDevices();
  const replayedBySpec = new Map();
  for (const r of replayed) {
    if (!replayedBySpec.has(r.spec_id)) replayedBySpec.set(r.spec_id, r);
  }
  const truthByModel = new Map(GROUND_TRUTH.devices.map((d) => [d.canonical_model, d]));

  globalThis.__PT_DEV_PREVIEW__ = true;
  notifyDevPreviewEnvironmentChanged();
  try {
    for (const preset of DEV_DEVICE_PRESETS) {
      if (preset.id === "auto") continue;
      assert.ok(preset.board, `${preset.id} missing board`);
      const truth = truthByModel.get(preset.board.model);
      assert.ok(truth, `DEV_DEVICE_PRESETS[${preset.id}] model ${preset.board.model} missing from hardware_ground_truth.json`);

      assert.equal(preset.physicalCores, truth.physical_cores, `physicalCores mismatch on ${preset.id}`);
      assert.equal(preset.seriesCells, truth.series_cells, `seriesCells mismatch on ${preset.id}`);
      assert.equal(preset.sailingSupported, truth.is_steam_deck, `sailingSupported mismatch on ${preset.id}`);

      // Verify applyDevDevicePreview overrides 4-core Deck host cores_w & USB-C topology cleanly in both unplugged & plugged states
      for (const supply of ["battery", "external"]) {
        const out = applyDevDevicePreview(
          preset.id,
          baseDeckHostSnapshot(supply),
          baseDeckPowerInfo(supply),
          null,
        );
        assert.equal(
          out.snapshot?.power_flow?.cores_w.length,
          truth.physical_cores,
          `${preset.id} (${supply}) devPreview must override 4-core host cores_w to ${truth.physical_cores} physical cores`,
        );
        assert.equal(out.topology?.usb_c.is_reverse_power, false);
        assert.equal(out.topology?.usb_c.is_direct_charger, supply === "external");
        assert.equal(isSlotlessHandheldModel(out.topology?.internal.board.model), truth.is_slotless);
        const prof = resolveDeviceVisualProfile(out.topology, "classic");
        assert.equal(prof.variant, truth.variant);
      }

      const rustSnap = replayedBySpec.get(truth.rust_device_id);
      if (rustSnap) {
        assert.equal(
          preset.board.ram_gb,
          rustSnap.topology.internal.board.ram_gb,
          `RAM GB mismatch between devPreview and Rust fixture on ${preset.id}`,
        );
        assert.equal(
          preset.seriesCells,
          rustSnap.power_info.battery.series_cells,
          `series_cells mismatch between devPreview and Rust fixture on ${preset.id}`,
        );
      }
    }
  } finally {
    setDevDevicePreview("auto");
    delete globalThis.__PT_DEV_PREVIEW__;
    notifyDevPreviewEnvironmentChanged();
  }
});
