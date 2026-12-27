import assert from "node:assert/strict";
import test from "node:test";
import {
  canMergeWithNextPt,
  computePresetPreviewLayout,
  findAtomOrderBadge,
  hasSessionRestartParamDiff,
  isPresetLevelCustomized,
  isStudioConfigDirty,
  mergeOrReorderPresetField,
  mergePresetFieldWithNextPt,
  movePresetField,
  removePresetFieldToken,
  reorderPresetFieldToTarget,
  resetPresetLevelToStock,
  splitPresetFieldGroup,
  togglePresetField,
  updatePresetParam,
} from "../src/hudStudioState.ts";

const CATALOG = [
  { id: "fps", group: "native", short_tag: "FPS", refresh_ms: 500, width_px: 72, sample_preview: "60" },
  { id: "frametime", group: "native", short_tag: "FT", refresh_ms: 500, width_px: 68, sample_preview: "16.7ms" },
  { id: "frame_timing", group: "native", short_tag: "GRAPH", refresh_ms: 0, width_px: 128, sample_preview: "▁▂▃" },
  { id: "gpu_stats", group: "native", short_tag: "GPU", refresh_ms: 500, width_px: 74, sample_preview: "76%" },
  { id: "gpu_power", group: "native", short_tag: "GPUW", refresh_ms: 500, width_px: 62, sample_preview: "8.4W" },
  { id: "graph_gpu_temp", group: "native", short_tag: "GTMP~", refresh_ms: 500, width_px: 148, sample_preview: "▂▃▄" },
  { id: "cpu_stats", group: "native", short_tag: "CPU", refresh_ms: 500, width_px: 74, sample_preview: "34%" },
  { id: "cpu_power", group: "native", short_tag: "CPUW", refresh_ms: 500, width_px: 62, sample_preview: "4.2W" },
  { id: "graph_cpu_temp", group: "native", short_tag: "CTMP~", refresh_ms: 500, width_px: 148, sample_preview: "▁▂▃" },
  { id: "pt_chip_temp", group: "pt", short_tag: "APU", refresh_ms: 2000, width_px: 72, sample_preview: "58°C" },
  { id: "pt_bat_temp", group: "pt", short_tag: "BTMP", refresh_ms: 2000, width_px: 74, sample_preview: "31°C" },
  { id: "pt_nvme_temp", group: "pt", short_tag: "NVME", refresh_ms: 15000, width_px: 76, sample_preview: "39°C" },
  { id: "pt_sys_power", group: "pt", short_tag: "SYS", refresh_ms: 1000, width_px: 80, sample_preview: "14.2W" },
  { id: "pt_rest_power", group: "pt", short_tag: "REST", refresh_ms: 1000, width_px: 80, sample_preview: "3.4W" },
  { id: "pt_fan_rpm", group: "pt", short_tag: "FAN", refresh_ms: 2000, width_px: 92, sample_preview: "2600rpm" },
  { id: "pt_ssd_health", group: "pt", short_tag: "SSD", refresh_ms: 60000, width_px: 104, sample_preview: "98% 10.1T" },
];

function makeBase() {
  const mk = (fields, orientation = "horizontal") => ({
    mode: "stock",
    orientation,
    position: "top-left",
    compact: true,
    histogram: false,
    sampling_ms: 500,
    label_style: "short_tag",
    background_alpha: 0.5,
    font_scale: 1.0,
    fields,
  });
  return {
    enabled: false,
    presets: {
      "1": mk(["fps"]),
      "2": mk(["fps", "frame_timing", "cpu_stats", "cpu_power", "gpu_stats", "gpu_power"]),
      "3": mk(["gpu_stats", "gpu_power", "cpu_stats", "fps", "frametime"], "vertical"),
      "4": mk(["gpu_stats", "cpu_stats", "fps"], "vertical"),
    },
  };
}

test("stock-first editing promotes level to custom, groups MangoApp domains, and resets single level cleanly", () => {
  const stock = makeBase().presets;
  const base = makeBase();
  assert.equal(isStudioConfigDirty(base, base), false);
  assert.equal(isPresetLevelCustomized(base.presets["2"], stock["2"]), false);

  // Level 1 fpsOnly preview
  const p1 = computePresetPreviewLayout(base.presets["1"], CATALOG, { fps: "90" });
  assert.equal(p1.fpsOnly, true);
  assert.equal(p1.blocks[0].values[0], "90");

  // Level 2 merges consecutive cpu_* and gpu_* blocks like real MangoApp
  const p2Stock = computePresetPreviewLayout(base.presets["2"], CATALOG, {});
  assert.deepEqual(
    p2Stock.blocks.map((b) => [b.tag, b.values.length]),
    [["FPS", 1], ["", 1], ["CPU", 2], ["GPU", 2]],
  );

  // Adding atomic Power Timeline fields onto stock Level 2 promotes mode to custom
  let edited = togglePresetField(base, "2", "pt_chip_temp");
  edited = togglePresetField(edited, "2", "pt_bat_temp");
  edited = togglePresetField(edited, "2", "pt_nvme_temp");
  assert.equal(edited.presets["2"].mode, "custom");
  assert.equal(isPresetLevelCustomized(edited.presets["2"], stock["2"]), true);
  assert.equal(isStudioConfigDirty(edited, base), true);

  // Merge chip + bat temp with `/` and verify badge & preview output
  assert.equal(canMergeWithNextPt(edited.presets["2"].fields, "pt_chip_temp", CATALOG), true);
  const m1 = mergePresetFieldWithNextPt(edited, "2", "pt_chip_temp", CATALOG);
  edited = m1.config;
  assert.equal(m1.mergedToken, "pt_chip_temp+pt_bat_temp");
  assert.equal(findAtomOrderBadge(edited.presets["2"].fields, "pt_chip_temp"), "#7·1");
  assert.equal(findAtomOrderBadge(edited.presets["2"].fields, "pt_bat_temp"), "#7·2");

  // Dragging 3rd temp onto merged combo produces 3-way `TEMP 48/23/39°C`
  const m2 = mergeOrReorderPresetField(
    edited,
    "2",
    "pt_nvme_temp",
    "pt_chip_temp+pt_bat_temp",
    CATALOG,
  );
  edited = m2.config;
  assert.equal(m2.selectedToken, "pt_chip_temp+pt_bat_temp+pt_nvme_temp");

  const p2Merged = computePresetPreviewLayout(edited.presets["2"], CATALOG, {
    pt_chip_temp: "48°C",
    pt_bat_temp: "23°C",
    pt_nvme_temp: "39°C",
  });
  const tempBlk = p2Merged.blocks.at(-1);
  assert.equal(tempBlk.tag, "TEMP");
  assert.deepEqual(tempBlk.values, ["48/23/39°C"]);

  // Unchecking one atomic temp inside a 3-way combo leaves the other two merged
  edited = togglePresetField(edited, "2", "pt_bat_temp");
  assert.equal(edited.presets["2"].fields.at(-1), "pt_chip_temp+pt_nvme_temp");

  // Splitting group restores standalone atomic capsules; removing capsule deletes token
  const sp = splitPresetFieldGroup(edited, "2", "pt_chip_temp+pt_nvme_temp");
  edited = sp.config;
  assert.equal(sp.firstAtom, "pt_chip_temp");
  assert.equal(edited.presets["2"].fields.at(-2), "pt_chip_temp");
  assert.equal(edited.presets["2"].fields.at(-1), "pt_nvme_temp");
  edited = removePresetFieldToken(edited, "2", "pt_nvme_temp");
  assert.equal(findAtomOrderBadge(edited.presets["2"].fields, "pt_nvme_temp"), null);

  // Mixed-unit merge & watt merge + native temperature graphs + histogram flag
  edited = togglePresetField(edited, "3", "pt_sys_power");
  edited = togglePresetField(edited, "3", "pt_rest_power");
  edited = mergePresetFieldWithNextPt(edited, "3", "pt_sys_power", CATALOG).config;
  edited = togglePresetField(edited, "3", "graph_cpu_temp");
  edited = updatePresetParam(edited, "3", "histogram", true);
  const p3 = computePresetPreviewLayout(edited.presets["3"], CATALOG, {});
  assert.equal(p3.histogram, true);
  assert.equal(p3.blocks.find((b) => b.key === "pt_sys_power+pt_rest_power")?.values[0], "14.2/3.4W");
  assert.equal(p3.blocks.find((b) => b.key === "graph_cpu_temp")?.graphTitle, "CPU Temp");

  // Reorder & drag-onto-native reorder
  edited = movePresetField(edited, "2", "pt_chip_temp", -1);
  edited = reorderPresetFieldToTarget(edited, "2", "pt_chip_temp", "fps");
  assert.equal(edited.presets["2"].fields[0], "pt_chip_temp");
  const nativeDrop = mergeOrReorderPresetField(edited, "2", "pt_chip_temp", "cpu_stats", CATALOG);
  assert.equal(nativeDrop.selectedToken, "pt_chip_temp");

  // Session restart diff only triggers on background_alpha or font_scale
  const hotOnly = updatePresetParam(edited, "2", "position", "top-right");
  assert.equal(hasSessionRestartParamDiff(hotOnly, base), false);
  const restartChanged = updatePresetParam(hotOnly, "2", "font_scale", 1.08);
  assert.equal(hasSessionRestartParamDiff(restartChanged, base), true);

  // Resetting Level 2 restores exact Valve stock baseline
  const restored = resetPresetLevelToStock(restartChanged, "2", stock);
  assert.equal(restored.presets["2"].mode, "stock");
  assert.equal(isPresetLevelCustomized(restored.presets["2"], stock["2"]), false);
});
