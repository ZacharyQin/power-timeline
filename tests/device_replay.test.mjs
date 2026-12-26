import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveDeviceVisualProfile, isSlotlessHandheldModel } from "../src/deviceVisualProfile.ts";
import { deriveStageModel, deriveKpiRail, deriveUsbCableView } from "../src/qamHardwareState.ts";
import { en } from "../src/locales/en.ts";

const FIX_DIR = resolve(import.meta.dirname, "fixtures/devices");
const tr = (key, params) => {
  let out = en[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v));
  }
  return out;
};

function loadDeviceFixture(file) {
  return JSON.parse(readFileSync(join(FIX_DIR, file), "utf8"));
}

test("multi-device fixture corpus locks visual profiles, stage geometry, and slotless rules without cross-device bleed", () => {
  const files = readdirSync(FIX_DIR).filter((f) => f.endsWith(".json")).sort();
  assert.ok(files.length >= 9, "expected >= 9 device fixtures");

  const expectedVariants = {
    "steam_deck_galileo.json": "steam_deck",
    "steam_deck_jupiter.json": "steam_deck",
    "msi_claw_a1m.json": "msi_claw_a1m",
    "rog_xbox_ally_x_plugged.json": "rog_xbox_ally_x",
    "rog_xbox_ally_x_unplugged.json": "rog_xbox_ally_x",
    "legion_go_83e1.json": "legion_go",
    "legion_go_s_83n6.json": "legion_go_s",
    "zotac_zone_g1a1w.json": "zotac_zone",
    "ayaneo_next.json": "ayaneo_next",
  };

  for (const file of files) {
    const fx = loadDeviceFixture(file);
    const dmi = fx.platform?.dmi ?? {};
    const rawModel = (dmi.product_name || dmi.board_name || "").trim();
    const model = /^f7a$/i.test(rawModel) ? "Jupiter" : /^f7g$/i.test(rawModel) ? "Galileo" : rawModel;
    const slotless = isSlotlessHandheldModel(model);
    const topo = {
      observed_at: 1000,
      usb_c: {
        supply_protocol: fx.expected_supply === "external" ? "pd" : null,
        is_direct_charger: fx.expected_supply === "external",
        is_reverse_power: false,
        displays: [],
        dock: null,
        peripherals: [],
      },
      internal: {
        board: { model, apu: fx.platform?.cpu_model ?? null, ram_gb: 16, ram_type: "LPDDR5" },
        nvme: { model: "SSD", capacity_bytes: 512e9, used_bytes: 200e9 },
        tf_card: slotless ? null : { name: "TF", capacity_bytes: 256e9, used_bytes: 64e9, mounted: true },
        wifi: { iface: "wlan0", ssid: "Net" },
      },
      bluetooth: { powered: true, devices: [] },
      errors: {},
    };

    const profile = resolveDeviceVisualProfile(topo, "classic");
    assert.equal(profile.variant, expectedVariants[file], `variant mismatch on ${file}`);
    assert.equal(slotless, file === "ayaneo_next.json", `slotless mismatch on ${file}`);

    const sample = {
      supply: fx.expected_supply,
      battery_percent: 75,
      battery_state: fx.expected_supply === "external" ? "Charging" : "Discharging",
      system_w: fx.expected_supply === "battery" ? 12.4 : null,
      apu_w: 6.8,
      power_flow: { battery_net_w: fx.expected_supply === "external" ? 30.5 : -12.4, apu_w: 6.8 },
    };
    const stage = deriveStageModel(sample, null, topo);
    if (slotless) {
      assert.equal(stage.hasTf, false, "slotless handheld must not expose TF node");
    }

    const kpi = deriveKpiRail(sample, null, tr);
    assert.notEqual(kpi.mainWatts, "—", `KPI mainWatts must not be blank on ${file}`);
    if (fx.expected_supply === "external") {
      const cable = deriveUsbCableView(stage, sample, null);
      assert.ok(cable.pillText.length > 0, `USB cable pill must render when plugged in on ${file}`);
    }
  }
});
