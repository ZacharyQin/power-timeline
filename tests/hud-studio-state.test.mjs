import assert from "node:assert/strict";
import test from "node:test";
import {
  computePresetPreviewLayout,
  hasSessionRestartParamDiff,
  isPresetLevelCustomized,
  isStudioConfigDirty,
  movePresetField,
  reorderPresetFieldToTarget,
  resetPresetLevelToStock,
  togglePresetField,
  updatePresetParam,
} from "../src/hudStudioState.ts";

const CATALOG = [
  { id: "fps", group: "native", short_tag: "FPS", refresh_ms: 500, width_px: 72, sample_preview: "60" },
  { id: "frametime", group: "native", short_tag: "FT", refresh_ms: 500, width_px: 68, sample_preview: "16.7ms" },
  { id: "frame_timing", group: "native", short_tag: "GRAPH", refresh_ms: 0, width_px: 128, sample_preview: "▁▂▃" },
  { id: "gpu_stats", group: "native", short_tag: "GPU", refresh_ms: 500, width_px: 74, sample_preview: "76%" },
  { id: "gpu_power", group: "native", short_tag: "GPUW", refresh_ms: 500, width_px: 62, sample_preview: "8.4W" },
  { id: "cpu_stats", group: "native", short_tag: "CPU", refresh_ms: 500, width_px: 74, sample_preview: "34%" },
  { id: "cpu_power", group: "native", short_tag: "CPUW", refresh_ms: 500, width_px: 62, sample_preview: "4.2W" },
  { id: "pt_sys_power", group: "pt", short_tag: "SYS", refresh_ms: 1000, width_px: 82, sample_preview: "14.2W" },
  { id: "pt_fan_rpm", group: "pt", short_tag: "FAN", refresh_ms: 2000, width_px: 94, sample_preview: "2600rpm" },
  { id: "pt_ssd_health", group: "pt", short_tag: "SSD", refresh_ms: 60000, width_px: 106, sample_preview: "98% 10.1T" },
];

function makeBase() {
  const mk = (fields, orientation = "horizontal") => ({
    mode: "stock",
    orientation,
    position: "top-left",
    compact: true,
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

  // Adding Power Timeline fields onto stock Level 2 promotes mode to custom
  let edited = togglePresetField(base, "2", "pt_sys_power");
  edited = togglePresetField(edited, "2", "pt_ssd_health");
  assert.equal(edited.presets["2"].mode, "custom");
  assert.equal(isPresetLevelCustomized(edited.presets["2"], stock["2"]), true);
  assert.equal(isStudioConfigDirty(edited, base), true);

  // Reorder & drag-target reorder
  edited = movePresetField(edited, "2", "pt_ssd_health", -1);
  assert.equal(edited.presets["2"].fields.at(-2), "pt_ssd_health");
  edited = reorderPresetFieldToTarget(edited, "2", "pt_ssd_health", "fps");
  assert.equal(edited.presets["2"].fields[0], "pt_ssd_health");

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
