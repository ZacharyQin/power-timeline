import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyDevBatteryHealthPreview,
  applyDevDevicePreview,
  applyDevTimelinePreview,
  cycleDevDevicePreview,
  DEV_DEVICE_PRESETS,
  DEV_PREVIEW_SENTINEL,
  getDevDevicePresetSpec,
  getDevDevicePreview,
  isDevPreviewEnabled,
  notifyDevPreviewEnvironmentChanged,
  setDevDevicePreview,
} from "../src/devPreview.ts";
import { resolveDeviceVisualProfile } from "../src/deviceVisualProfile.ts";

function samplePowerInfo() {
  return {
    timestamp: 1000,
    battery: {
      model: "DeckBat",
      manufacturer: "Valve",
      technology: "Li-Ion",
      supply: "battery",
      state: "Discharging",
      percent: 76,
      voltage_v: 7.7,
      current_a: 1.5,
      net_w: -11.5,
      system_w: 11.5,
      charge_now_mah: 3800,
      charge_full_mah: 5000,
      charge_design_mah: 5200,
      energy_now_wh: 30.0,
      energy_full_wh: 39.2,
      energy_design_wh: 40.0,
      energy_basis: "reported",
      capacity_ratio_percent: 98.0,
      system_capacity_percent: 98.0,
      cycle_count: 25,
    },
    adapter: { voltage_v: null, current_a: null, limit_w: null },
    last_charge: { ended_at: null, elapsed_seconds: null, uncertainty_seconds: null, reason: null },
    thermals: { chip_c: 62.5, battery_c: 35.2, wireless_c: 44.0, ssd_c: 47.0, fan_rpm: 0 },
    estimate: { status: "discharging", seconds: null, updated_at: 1000, source: "upower", error: null },
    errors: {},
  };
}

test("devPreview stays strictly inert when __PT_DEV_PREVIEW__ is unset or false", () => {
  delete globalThis.__PT_DEV_PREVIEW__;
  setDevDevicePreview("msi_claw_a1m");
  assert.equal(isDevPreviewEnabled(), false);
  assert.equal(getDevDevicePreview(), "auto");

  const snap = { epoch: "e1", revision: 1, status: "recording", error: null, sample: null, power_flow: null, sessions: [], model: "Deck", storage_bytes: 0, storage_limit_bytes: 1 };
  const pwr = samplePowerInfo();
  const out = applyDevDevicePreview("msi_claw_a1m", snap, pwr, null);
  assert.equal(out.snapshot, snap);
  assert.equal(out.powerInfo, pwr);
  assert.equal(out.topology, null);

  const tl = {
    start: 100,
    end: 200,
    points: [],
    temperatures: {
      chip_c: [{ timestamp: 150, celsius: 60, segment: 0 }],
      battery_c: [{ timestamp: 150, celsius: 35, segment: 0 }],
      wireless_c: [],
      ssd_c: [],
    },
    events: [],
    coverage_seconds: 100,
    system_wh: 1.2,
  };
  assert.equal(applyDevTimelinePreview("msi_claw_a1m", tl), tl);
  const hh = { points: [{ day: "2026-12-26", observed_at: 1, health_percent: 101.1, full_capacity: 6544, design_capacity: 6470, capacity_unit: "mAh" }], error: null };
  assert.equal(applyDevBatteryHealthPreview("msi_claw_a1m", hh), hh);
  setDevDevicePreview("auto");
});

test("devPreview cycles all 5 presets and synthesizes MSI Claw A1M, Claw 8, ROG Ally and OLED profiles when enabled", () => {
  globalThis.__PT_DEV_PREVIEW__ = true;
  notifyDevPreviewEnvironmentChanged();
  try {
    setDevDevicePreview("auto");
    assert.equal(isDevPreviewEnabled(), true);
    assert.equal(DEV_PREVIEW_SENTINEL, "PT_DEV_PREVIEW_ENABLED_BUILD");
    assert.equal(DEV_DEVICE_PRESETS.length, 12);

    const seen = [];
    for (let i = 0; i < DEV_DEVICE_PRESETS.length; i += 1) {
      seen.push(cycleDevDevicePreview());
    }
    assert.deepEqual(seen, ["msi_claw_a1m", "msi_claw_8", "rog_ally", "rog_ally_x", "rog_xbox_ally_x", "rog_xbox_ally", "legion_go", "legion_go_s", "zotac_zone", "ayaneo_next", "steam_deck_oled", "auto"]);

    // MSI Claw A1M: fallback topology when null, 53Wh, null battery_c, fallback 3600 RPM, empty timeline battery_c
    setDevDevicePreview("msi_claw_a1m");
    assert.equal(getDevDevicePreview(), "msi_claw_a1m");
    const clawOut = applyDevDevicePreview("msi_claw_a1m", null, samplePowerInfo(), null);
    assert.equal(clawOut.topology?.internal.board.model, "Claw A1M");
    assert.equal(clawOut.powerInfo?.thermals.battery_c, null);
    assert.equal(clawOut.powerInfo?.thermals.fan_rpm, 3600);
    assert.equal(clawOut.powerInfo?.battery.energy_design_wh, 53.0);
    assert.equal(clawOut.powerInfo?.battery.energy_full_wh, 51.94);
    assert.equal(clawOut.powerInfo?.battery.charge_design_mah, null);
    assert.equal(clawOut.powerInfo?.battery.energy_basis, "reported");
    const sampleHealth = { points: [{ day: "2026-12-26", observed_at: 1, health_percent: 98.0, full_capacity: 6340, design_capacity: 6470, capacity_unit: "mAh" }], error: null };
    const clawHealth = applyDevBatteryHealthPreview("msi_claw_a1m", sampleHealth);
    assert.equal(clawHealth?.points[0].capacity_unit, "Wh");
    assert.equal(clawHealth?.points[0].design_capacity, 53.0);
    assert.equal(clawHealth?.points[0].full_capacity, 51.94);
    const oledHealth = applyDevBatteryHealthPreview("steam_deck_oled", sampleHealth);
    assert.equal(oledHealth?.points[0].capacity_unit, "mAh");
    assert.equal(oledHealth?.points[0].design_capacity, 6470);
    assert.equal(oledHealth?.points[0].full_capacity, 6341);

    const clawProfile = resolveDeviceVisualProfile(clawOut.topology);
    assert.equal(clawProfile.kind, "msi_claw_a1m");
    assert.equal(clawProfile.fans.length, 2);
    assert.equal(clawProfile.variant, "msi_claw_a1m");
    assert.equal(clawProfile.supportsHidOverlay, true);
    assert.equal(clawProfile.vectorChassis?.pcbTag, "MS-1T41 · HYPERFLOW · 53Wh");

    const tl = {
      start: 100,
      end: 200,
      points: [],
      temperatures: {
        chip_c: [{ timestamp: 150, celsius: 61, segment: 0 }],
        battery_c: [{ timestamp: 150, celsius: 34, segment: 0 }],
        wireless_c: [],
        ssd_c: [],
      },
      events: [],
      coverage_seconds: 100,
      system_wh: 1.0,
    };
    const clawTl = applyDevTimelinePreview("msi_claw_a1m", tl);
    assert.equal(clawTl?.temperatures?.battery_c.length, 0);
    assert.equal(clawTl?.temperatures?.chip_c.length, 1);

    // MSI Claw 8 AI+: 80Wh PCB tag & preserved battery_c
    const claw8Out = applyDevDevicePreview("msi_claw_8", null, samplePowerInfo(), clawOut.topology);
    const claw8Profile = resolveDeviceVisualProfile(claw8Out.topology);
    assert.equal(claw8Profile.kind, "msi_claw_a1m");
    assert.equal(claw8Profile.displayName, "Claw 8 AI+ A2VM");
    assert.equal(claw8Profile.variant, "msi_claw_8");
    assert.equal(claw8Profile.supportsHidOverlay, true);
    assert.equal(claw8Profile.vectorChassis?.pcbTag, "MS-1T52 · HYPERFLOW · 80Wh");
    assert.equal(claw8Out.powerInfo?.thermals.battery_c, 35.2);
    assert.equal(applyDevTimelinePreview("msi_claw_8", tl), tl);

    // ROG Ally: generic_handheld fallback
    const allyOut = applyDevDevicePreview("rog_ally", null, samplePowerInfo(), clawOut.topology);
    const allyProfile = resolveDeviceVisualProfile(allyOut.topology);
    assert.equal(allyProfile.kind, "generic_handheld");
    assert.equal(allyProfile.variant, "rog_ally");
    assert.equal(allyProfile.fans.length, 2);
    assert.equal(allyProfile.supportsHidOverlay, true);
    assert.equal(allyProfile.vectorChassis?.pcbTag, "RC71L · ZERO GRAVITY · 40Wh");
    assert.equal(allyProfile.displayName, "ROG Ally RC71L");
    assert.equal(getDevDevicePresetSpec("rog_ally").nonDeckFan, true);

    // ROG Xbox Ally X (RC73XA): carbon sculpted-grip 80Wh X-Ray, null battery_c, dual Zero Gravity fans
    const xboxAllyOut = applyDevDevicePreview("rog_xbox_ally_x", null, samplePowerInfo(), clawOut.topology);
    const xboxAllyProfile = resolveDeviceVisualProfile(xboxAllyOut.topology);
    assert.equal(xboxAllyProfile.variant, "rog_xbox_ally_x");
    assert.equal(xboxAllyProfile.vectorChassis?.theme, "obsidian_rog_xbox");
    assert.equal(xboxAllyProfile.vectorChassis?.pcbTag, "RC73XA · ZERO GRAVITY · 80Wh");
    assert.equal(xboxAllyOut.powerInfo?.thermals.battery_c, null);
    assert.equal(xboxAllyOut.powerInfo?.battery.energy_design_wh, 80.0);

    // AYANEO Next: slotless handheld strips host tf_card to null
    const hostWithTf = {
      ...clawOut.topology,
      internal: {
        ...clawOut.topology.internal,
        tf_card: { name: "SN512", capacity_bytes: 512e9, used_bytes: 120e9, fs: "ext4", speed_class: "A2", mounted: true },
      },
    };
    const ayaOut = applyDevDevicePreview("ayaneo_next", null, samplePowerInfo(), hostWithTf);
    assert.equal(ayaOut.topology?.internal.tf_card, null);
    const ayaProfile = resolveDeviceVisualProfile(ayaOut.topology);
    assert.equal(ayaProfile.supportsTfSlot, false);
    assert.equal(ayaProfile.variant, "ayaneo_next");

    // All 11 non-auto presets resolve to 11 distinct bespoke QAM interactive variants (zero generic_handheld fallback!)
    const nonAutoPresets = DEV_DEVICE_PRESETS.filter((p) => p.id !== "auto");
    const resolvedVariants = new Set();
    for (const p of nonAutoPresets) {
      const out = applyDevDevicePreview(p.id, null, samplePowerInfo(), hostWithTf);
      const prof = resolveDeviceVisualProfile(out.topology);
      assert.notEqual(prof.variant, "generic_handheld", `${p.id} must have a bespoke QAM interactive model`);
      resolvedVariants.add(prof.variant);
    }
    assert.equal(resolvedVariants.size, 11);

    // Steam Deck OLED: Galileo layered WebP + Deck fan control kept
    const oledOut = applyDevDevicePreview("steam_deck_oled", null, samplePowerInfo(), clawOut.topology);
    const oledProfile = resolveDeviceVisualProfile(oledOut.topology);
    assert.equal(oledProfile.kind, "steam_deck");
    assert.equal(getDevDevicePresetSpec("steam_deck_oled").nonDeckFan, false);
  } finally {
    setDevDevicePreview("auto");
    delete globalThis.__PT_DEV_PREVIEW__;
    notifyDevPreviewEnvironmentChanged();
  }
});
