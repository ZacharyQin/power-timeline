import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { importSource } from "./helpers/import_source.mjs";
const { resolveDeviceVisualProfile, isSlotlessHandheldModel } = await importSource("deviceVisualProfile.ts");
const { deriveStageModel, deriveKpiRail, deriveUsbCableView, deriveCoreBarsLayout } = await importSource("qamHardwareState.ts");
const { computeBlueprintCellFill, deriveAdapterDisplayText, deriveBatteryPackView } = await importSource("powerStatus.ts");
const { rememberDisplayedIcon, resetRememberedIcons } = await importSource("iconCache.ts");
import { zhCn } from "../src/locales/zh-cn.ts";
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

const trZh = (key, params) => {
  let out = zhCn[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v));
  }
  return out;
};

test("cross-device invariants: external PD never says Unplugged, multi-series battery packs adapt, and 4..16 core bars never overflow 330px SVG", async () => {
  // 1. Plugged-in ROG Xbox Ally X with UCSI PD + 3.0A (voltage_now = 0 -> limit_w = null)
  assert.equal(
    deriveAdapterDisplayText("external", { protocol: "PD", voltage_v: null, current_a: 3.0, limit_w: null }, trZh),
    "PD · 3.0A",
  );
  assert.equal(
    deriveAdapterDisplayText("external", { protocol: null, voltage_v: null, current_a: null, limit_w: null }, trZh),
    "外接供电",
  );
  // Steam Deck OLED with 45W PD limit
  assert.equal(
    deriveAdapterDisplayText("external", { protocol: "PD", voltage_v: 15, current_a: 3, limit_w: 45 }, tr),
    "45W",
  );
  // Unplugged battery mode -> "未接" / "Unplugged"
  assert.equal(
    deriveAdapterDisplayText("battery", { protocol: null, voltage_v: null, current_a: null, limit_w: null }, trZh),
    "未接",
  );

  // 2. Battery pack view-model isolation: Steam Deck stays 2S1P L-pack + sailingSupported, ROG Xbox Ally X becomes 4S rectangular pack without Deck Sailing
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

  // 3. Multi-core SVG bar layout invariant across 4 (Steam Deck), 8 (Ryzen AI Z2 Extreme), 12 (HX 370), and 16 cores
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

  // 4. Structured remember_game_icon skip (no Python exception into Decky Loader) suppresses repeat 404 RPCs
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
    { model: "Claw A1M", layout: "rect_pack", series: 3, cl: true, sail: false, orient: "horizontal", boxes: 3 },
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
  const claw = deriveBatteryPackView({ board_model: "Claw A1M", pack_layout: "rect_pack", series_cells: 3, voltage_v: 11.61 }, tr);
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
