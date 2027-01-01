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
import { importSource } from "./helpers/import_source.mjs";
import { loadReplayedDevices } from "./helpers/replayed_devices.mjs";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { language: "en-US", languages: ["en-US"] },
});

const tpBundle = await importSource("TemperaturePage.tsx");
const { selectTemperaturePageTelemetry } = tpBundle;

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

test("TemperaturePage selector prioritizes active rog_xbox_ally_x 8-core preview & isolated usb_c over non-empty 4-core host liveSnap", () => {
  const hostLiveSnap = baseDeckHostSnapshot("battery");
  const hostTelemetrySnap = baseDeckHostSnapshot("battery");
  const hostPowerInfo = baseDeckPowerInfo("battery");
  const hostDockedTopology = {
    observed_at: 1000,
    usb_c: {
      supply_protocol: "pd",
      is_direct_charger: false,
      is_reverse_power: true,
      displays: [{ connector: "DP-1", resolution: "3840x2160", refresh_hz: 60 }],
      dock: { present: true, model: "Valve Steam Deck Dock", firmware: "0.13.15.121", pd_contract_w: 45 },
      peripherals: [
        { category: "controller", name: "Xbox Wireless Controller", vid: "045e", pid: "0b12", speed_mbps: 12 },
        { category: "storage", name: "Samsung PSSD T7", vid: "04e8", pid: "61f5", speed_mbps: 10000 },
      ],
    },
    internal: {
      board: { model: "Galileo", apu: "AMD Custom APU 0932", ram_gb: 16, ram_type: "LPDDR5" },
      nvme: {
        model: "Western Digital SN740",
        capacity_bytes: 1_000_000_000_000,
        used_bytes: 500_000_000_000,
        home_used_bytes: 400_000_000_000,
        temp_composite_c: 42,
        temp_ctrl_c: 44,
        temp_nand_c: 41,
        pcie_gen: 3,
        pcie_lanes: 4,
      },
      tf_card: { name: "SN512", capacity_bytes: 512e9, used_bytes: 120e9, fs: "ext4", speed_class: "A2", mounted: true },
      wifi: { iface: "wlan0", ssid: "DeckLAN", band_ghz: 5, link_mbps: 866, signal_dbm: -48, ipv4: "192.168.1.20", is_default_route: true },
    },
    bluetooth: { powered: true, adapter_version: "5.3", devices: [] },
    errors: {},
  };

  globalThis.__PT_DEV_PREVIEW__ = true;
  setDevDevicePreview("rog_xbox_ally_x");
  notifyDevPreviewEnvironmentChanged();
  try {
    // Unplugged 4-core Deck host with non-empty liveSnap + stale host dock/peripherals/reverse-power
    const selected = selectTemperaturePageTelemetry(
      "rog_xbox_ally_x",
      hostTelemetrySnap,
      hostLiveSnap,
      hostPowerInfo,
      hostDockedTopology,
    );
    assert.equal(selected.flow?.cores_w.length, 8, "rog_xbox_ally_x preview must expose 8 physical cores instead of 4-core host liveSnap");
    assert.equal(selected.flow?.rails.soc.w, null, "rog_xbox_ally_x preview must suppress host SoC rail in flow");
    assert.equal(selected.sample?.soc_w, null, "rog_xbox_ally_x preview must suppress host SoC rail in sample");
    assert.equal(selected.preview.topology?.internal.board.model, "ROG Xbox Ally X RC73XA");
    assert.deepEqual(selected.usbC, {
      supply_protocol: "unknown",
      is_direct_charger: false,
      is_reverse_power: false,
      displays: [],
      dock: null,
      peripherals: [],
    });

    // Even when telemetry.snapshot is null and only 4-core hostLiveSnap is populated, preview still synthesizes 8 cores
    const liveOnlySelected = selectTemperaturePageTelemetry(
      "rog_xbox_ally_x",
      null,
      hostLiveSnap,
      hostPowerInfo,
      hostDockedTopology,
    );
    assert.equal(liveOnlySelected.flow?.cores_w.length, 8);
    assert.equal(liveOnlySelected.usbC?.dock, null);
    assert.equal(liveOnlySelected.usbC?.peripherals.length, 0);
    assert.equal(liveOnlySelected.usbC?.is_reverse_power, false);

    // Plugged-in host with dock/peripherals still isolates preview usb_c to direct PD charger with zero host peripherals/dock
    const pluggedSelected = selectTemperaturePageTelemetry(
      "rog_xbox_ally_x",
      baseDeckHostSnapshot("external"),
      baseDeckHostSnapshot("external"),
      baseDeckPowerInfo("external"),
      hostDockedTopology,
    );
    assert.equal(pluggedSelected.flow?.cores_w.length, 8);
    assert.deepEqual(pluggedSelected.usbC, {
      supply_protocol: "pd",
      is_direct_charger: true,
      is_reverse_power: false,
      displays: [],
      dock: null,
      peripherals: [],
    });

    // Auto mode restores raw 4-core host liveSnap and host usb_c topology untouched
    const autoSelected = selectTemperaturePageTelemetry(
      "auto",
      hostTelemetrySnap,
      hostLiveSnap,
      hostPowerInfo,
      hostDockedTopology,
    );
    assert.equal(autoSelected.flow?.cores_w.length, 4);
    assert.equal(autoSelected.usbC?.dock?.present, true);
    assert.equal(autoSelected.usbC?.is_reverse_power, true);
    assert.equal(autoSelected.usbC?.peripherals.length, 2);
  } finally {
    setDevDevicePreview("auto");
    delete globalThis.__PT_DEV_PREVIEW__;
    notifyDevPreviewEnvironmentChanged();
  }
});


test("TemperaturePage & selector synthesize preset physicalCores without fabricated watts when both snapshots or power_flow are null, across live-only, telemetry-only, and auto restore", async () => {
  const { build } = await import("esbuild");
  const { mkdir } = await import("node:fs/promises");
  const { resolve } = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const root = resolve(import.meta.dirname, "..");
  const out = resolve(root, "test-results/unit-build/TemperaturePage_devPreview_r7.mjs");
  await mkdir(resolve(root, "test-results/unit-build"), { recursive: true });

  await build({
    stdin: {
      contents: `
        export { TemperaturePage, selectTemperaturePageTelemetry } from "./src/TemperaturePage.tsx";
        export { setDevDevicePreview, notifyDevPreviewEnvironmentChanged } from "./src/devPreview.ts";
      `,
      resolveDir: root,
      loader: "ts",
    },
    outfile: out,
    bundle: true,
    platform: "node",
    format: "esm",
    jsx: "automatic",
    external: ["react", "react-dom/client", "react-dom/server", "react-icons/fa", "effect"],
    alias: {
      "@decky/api": resolve(root, "tests/browser/decky-api.ts"),
      "@decky/ui": resolve(root, "tests/browser/decky-ui.tsx"),
    },
    plugins: [
      {
        name: "react-ssr-sync-store-fallback",
        setup(b) {
          b.onResolve({ filter: /^react$/ }, (args) => {
            if (args.pluginData?.realReact) return null;
            return { path: "react-ssr-shim", namespace: "react-ssr-shim" };
          });
          b.onLoad({ filter: /.*/, namespace: "react-ssr-shim" }, () => ({
            contents: `
              import * as R from "react";
              export * from "react";
              export default R.default;
              export function useSyncExternalStore(sub, get, getSrv) {
                return R.useSyncExternalStore(sub, get, getSrv ?? get);
              }
            `,
            loader: "js",
            resolveDir: root,
            pluginData: { realReact: true },
          }));
        },
      },
    ],
  });
  const mod = await import(pathToFileURL(out).href);

  const countRenderedCoreSlots = () => {
    const html = renderToStaticMarkup(createElement(mod.TemperaturePage, { visible: false, initialProbe: "apu" }));
    const labels = [...html.matchAll(/>C(\d+)</g)].map((m) => Number(m[1]));
    return { html, labels };
  };

  globalThis.__PT_DEV_PREVIEW__ = true;
  mod.notifyDevPreviewEnvironmentChanged();
  try {
    // 1) Both snapshots null: active preview establishes exact physicalCores slots with null values (zero fabricated watts!)
    mod.setDevDevicePreview("rog_xbox_ally_x");
    const bothNullXbox = mod.selectTemperaturePageTelemetry("rog_xbox_ally_x", null, null, null, null);
    assert.equal(bothNullXbox.cores.length, 8);
    assert.ok(bothNullXbox.cores.every((v) => v === null), "dual-null snapshot must keep core readings null instead of fabricating watts");
    const ssrXbox = countRenderedCoreSlots();
    assert.deepEqual(ssrXbox.labels, [0, 1, 2, 3, 4, 5, 6, 7], "SSR TemperaturePage with dual-null snapshots must render 8 core slots C0..C7 for rog_xbox_ally_x");

    mod.setDevDevicePreview("msi_claw_a1m");
    const bothNullClaw = mod.selectTemperaturePageTelemetry("msi_claw_a1m", null, null, null, null);
    assert.equal(bothNullClaw.cores.length, 16);
    assert.ok(bothNullClaw.cores.every((v) => v === null));
    const ssrClaw = countRenderedCoreSlots();
    assert.equal(ssrClaw.labels.length, 16, "SSR TemperaturePage with dual-null snapshots must render 16 core slots C0..C15 for msi_claw_a1m");

    // 2) Only liveSnapshot populated (telemetrySnapshot === null)
    const host4 = baseDeckHostSnapshot("battery");
    const onlyLive = mod.selectTemperaturePageTelemetry("rog_xbox_ally_x", null, host4, null, null);
    assert.equal(onlyLive.cores.length, 8);
    assert.ok(onlyLive.cores.every((v) => typeof v === "number" && v > 0));

    // 3) Only telemetrySnapshot populated (liveSnapshot === null)
    const onlyTelemetry = mod.selectTemperaturePageTelemetry("msi_claw_a1m", host4, null, null, null);
    assert.equal(onlyTelemetry.cores.length, 16);
    assert.ok(onlyTelemetry.cores.every((v) => typeof v === "number" && v > 0));

    // 4) Snapshot present but missing power_flow:
    //    4a) With sample CPU power reading -> synthesizes 8 core values from sample
    const snapNoFlowWithSample = { ...host4, power_flow: null };
    const noFlowWithSample = mod.selectTemperaturePageTelemetry("rog_xbox_ally_x", snapNoFlowWithSample, null, null, null);
    assert.equal(noFlowWithSample.cores.length, 8);
    assert.ok(noFlowWithSample.cores.every((v) => typeof v === "number" && v > 0));

    //    4b) With sample: null & power_flow: null (zero power readings) -> 8 null core slots, zero fabricated measurements
    const snapEmptyReadings = { ...host4, sample: null, power_flow: null };
    const noFlowNoSample = mod.selectTemperaturePageTelemetry("rog_xbox_ally_x", snapEmptyReadings, null, null, null);
    assert.equal(noFlowNoSample.cores.length, 8);
    assert.ok(noFlowNoSample.cores.every((v) => v === null), "snapshot without sample/power_flow readings must not fabricate 6.4W");
    assert.equal(noFlowNoSample.flow?.rails.cpu.w, null);

    // 5) Restoring auto returns 4 host cores (or 4 null slots when both snapshots are null)
    mod.setDevDevicePreview("auto");
    const autoBothNull = mod.selectTemperaturePageTelemetry("auto", null, null, null, null);
    assert.deepEqual(autoBothNull.cores, [null, null, null, null]);
    const ssrAuto = countRenderedCoreSlots();
    assert.deepEqual(ssrAuto.labels, [0, 1, 2, 3]);

    const autoWithHost = mod.selectTemperaturePageTelemetry("auto", host4, host4, null, null);
    assert.deepEqual(autoWithHost.cores, [1.0, 1.1, 1.0, 1.1]);
  } finally {
    mod.setDevDevicePreview("auto");
    setDevDevicePreview("auto");
    delete globalThis.__PT_DEV_PREVIEW__;
    mod.notifyDevPreviewEnvironmentChanged();
    notifyDevPreviewEnvironmentChanged();
  }
});
