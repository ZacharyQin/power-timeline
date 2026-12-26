import test from "node:test";
import assert from "node:assert/strict";
import {
  cloneStudioConfig,
  computePresetPreviewLayout,
  hasSessionRestartParamDiff,
  isStudioConfigDirty,
  movePresetField,
  reorderPresetFieldToTarget,
  togglePresetField,
  updatePresetParam,
} from "../src/hudStudioState.ts";

const CATALOG = [
  { id: "fps", group: "native", short_tag: "FPS", refresh_ms: 500, width_px: 80, sample_preview: "60" },
  { id: "cpu_stats", group: "native", short_tag: "CPU", refresh_ms: 500, width_px: 80, sample_preview: "35%" },
  { id: "gpu_stats", group: "native", short_tag: "GPU", refresh_ms: 500, width_px: 80, sample_preview: "75%" },
  { id: "pt_sys_power", group: "pt", short_tag: "SYS", refresh_ms: 1000, width_px: 90, sample_preview: "14.2W" },
  { id: "pt_usb_pd", group: "pt", short_tag: "PD", refresh_ms: 10000, width_px: 110, sample_preview: "20V·3.0A" },
  { id: "pt_ssd_health", group: "pt", short_tag: "SSD", refresh_ms: 60000, width_px: 110, sample_preview: "98% 10.1T" },
];

const BASE_SPEC = {
  mode: "custom",
  orientation: "horizontal",
  position: "top-left",
  compact: true,
  sampling_ms: 1000,
  label_style: "short_tag",
  background_alpha: 0.45,
  font_scale: 1.0,
  fields: ["fps", "pt_sys_power", "cpu_stats"],
};

const BASE_CFG = {
  enabled: false,
  presets: {
    "1": { ...BASE_SPEC, fields: [...BASE_SPEC.fields] },
    "2": { ...BASE_SPEC, fields: ["fps"] },
    "3": { ...BASE_SPEC, fields: ["fps"] },
    "4": { ...BASE_SPEC, fields: ["fps"] },
  },
};

test("hudStudioState pure reducers reorder, toggle, detect dirty & restart diffs, and cap PT slots", () => {
  const saved = cloneStudioConfig(BASE_CFG);
  let draft = cloneStudioConfig(BASE_CFG);
  assert.equal(isStudioConfigDirty(draft, saved), false);

  draft = movePresetField(draft, "1", "pt_sys_power", -1);
  assert.deepEqual(draft.presets["1"].fields, ["pt_sys_power", "fps", "cpu_stats"]);
  assert.equal(isStudioConfigDirty(draft, saved), true);

  draft = reorderPresetFieldToTarget(draft, "1", "cpu_stats", "pt_sys_power");
  assert.deepEqual(draft.presets["1"].fields, ["cpu_stats", "pt_sys_power", "fps"]);

  draft = togglePresetField(draft, "1", "pt_usb_pd");
  draft = togglePresetField(draft, "1", "gpu_stats");
  draft = togglePresetField(draft, "1", "pt_ssd_health");
  // Two separated PT runs ([pt_sys_power], [pt_usb_pd], [pt_ssd_health] -> 2 runs due to gpu_stats in middle)
  const preview = computePresetPreviewLayout(draft.presets["1"], CATALOG, { pt_sys_power: "12.8W" });
  assert.equal(preview.ptSlotCount, 2);
  assert.equal(preview.segments.find((s) => s.id === "pt_sys_power")?.value, "12.8W");
  assert.equal(preview.segments.find((s) => s.id === "fps")?.refreshMs, 1000);

  assert.equal(hasSessionRestartParamDiff(draft, saved), false);
  draft = updatePresetParam(draft, "1", "font_scale", 1.1);
  assert.equal(hasSessionRestartParamDiff(draft, saved), true);
});
