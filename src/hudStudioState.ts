import type {
  HudCatalogField,
  HudPresetLevel,
  HudPresetSpec,
  MangoHudStudioConfig,
} from "./types";

export const HUD_PRESET_LEVELS: readonly HudPresetLevel[] = ["1", "2", "3", "4"];
export const HANDHELD_VIEWPORT_WIDTH_PX = 1280;
export const HORIZONTAL_SAFE_BUDGET_PX = 1236;

export function clonePresetSpec(spec: HudPresetSpec): HudPresetSpec {
  return { ...spec, fields: [...spec.fields] };
}

export function cloneStudioConfig(cfg: MangoHudStudioConfig): MangoHudStudioConfig {
  return {
    enabled: cfg.enabled,
    presets: {
      "1": clonePresetSpec(cfg.presets["1"]),
      "2": clonePresetSpec(cfg.presets["2"]),
      "3": clonePresetSpec(cfg.presets["3"]),
      "4": clonePresetSpec(cfg.presets["4"]),
    },
  };
}

export function presetEquals(a: HudPresetSpec, b: HudPresetSpec): boolean {
  if (
    a.mode !== b.mode ||
    a.orientation !== b.orientation ||
    a.position !== b.position ||
    a.compact !== b.compact ||
    a.sampling_ms !== b.sampling_ms ||
    a.label_style !== b.label_style ||
    Math.abs(a.background_alpha - b.background_alpha) > 0.005 ||
    Math.abs(a.font_scale - b.font_scale) > 0.005 ||
    a.fields.length !== b.fields.length
  ) {
    return false;
  }
  return a.fields.every((f, idx) => f === b.fields[idx]);
}

export function isPresetLevelCustomized(
  spec: HudPresetSpec | null,
  stockSpec: HudPresetSpec | null,
): boolean {
  if (!spec) return false;
  if (spec.mode === "custom") return true;
  if (!stockSpec) return false;
  return !presetEquals(spec, stockSpec);
}

export function isStudioConfigDirty(
  draft: MangoHudStudioConfig | null,
  saved: MangoHudStudioConfig | null,
): boolean {
  if (!draft || !saved) return false;
  if (draft.enabled !== saved.enabled) return true;
  return HUD_PRESET_LEVELS.some((lvl) => !presetEquals(draft.presets[lvl], saved.presets[lvl]));
}

export function hasSessionRestartParamDiff(
  draft: MangoHudStudioConfig | null,
  saved: MangoHudStudioConfig | null,
): boolean {
  if (!draft || !saved) return false;
  return HUD_PRESET_LEVELS.some((lvl) => {
    const a = draft.presets[lvl];
    const b = saved.presets[lvl];
    return (
      Math.abs(a.background_alpha - b.background_alpha) > 0.005 ||
      Math.abs(a.font_scale - b.font_scale) > 0.005
    );
  });
}

export function togglePresetField(
  cfg: MangoHudStudioConfig,
  level: HudPresetLevel,
  fieldId: string,
): MangoHudStudioConfig {
  const next = cloneStudioConfig(cfg);
  const spec = next.presets[level];
  const idx = spec.fields.indexOf(fieldId);
  if (idx >= 0) {
    spec.fields.splice(idx, 1);
  } else {
    spec.fields.push(fieldId);
  }
  spec.mode = "custom";
  return next;
}

export function movePresetField(
  cfg: MangoHudStudioConfig,
  level: HudPresetLevel,
  fieldId: string,
  delta: -1 | 1,
): MangoHudStudioConfig {
  const next = cloneStudioConfig(cfg);
  const spec = next.presets[level];
  const fields = spec.fields;
  const idx = fields.indexOf(fieldId);
  if (idx < 0) return cfg;
  const target = idx + delta;
  if (target < 0 || target >= fields.length) return cfg;
  const [item] = fields.splice(idx, 1);
  fields.splice(target, 0, item);
  spec.mode = "custom";
  return next;
}

export function reorderPresetFieldToTarget(
  cfg: MangoHudStudioConfig,
  level: HudPresetLevel,
  sourceId: string,
  targetId: string,
): MangoHudStudioConfig {
  if (sourceId === targetId) return cfg;
  const next = cloneStudioConfig(cfg);
  const spec = next.presets[level];
  const fields = spec.fields;
  const fromIdx = fields.indexOf(sourceId);
  const toIdx = fields.indexOf(targetId);
  if (fromIdx < 0 || toIdx < 0) return cfg;
  const [item] = fields.splice(fromIdx, 1);
  fields.splice(toIdx, 0, item);
  spec.mode = "custom";
  return next;
}

export function updatePresetParam<K extends keyof HudPresetSpec>(
  cfg: MangoHudStudioConfig,
  level: HudPresetLevel,
  key: K,
  value: HudPresetSpec[K],
): MangoHudStudioConfig {
  const next = cloneStudioConfig(cfg);
  const prevSpec = next.presets[level];
  next.presets[level] = {
    ...prevSpec,
    mode: key === "mode" ? (value as HudPresetSpec["mode"]) : "custom",
    [key]: value,
  };
  return next;
}

export function resetPresetLevelToStock(
  cfg: MangoHudStudioConfig,
  level: HudPresetLevel,
  stockPresets: Readonly<Record<HudPresetLevel, HudPresetSpec>>,
): MangoHudStudioConfig {
  const stock = stockPresets[level];
  if (!stock) return cfg;
  const next = cloneStudioConfig(cfg);
  next.presets[level] = clonePresetSpec(stock);
  return next;
}

export interface HudPreviewSegment {
  id: string;
  group: "native" | "pt";
  tag: string;
  value: string;
  showTag: boolean;
  refreshMs: number;
}

export interface HudPreviewBlock {
  key: string;
  tag: string;
  color: string;
  values: string[];
  isGraph?: boolean;
  isPt?: boolean;
}

export interface HudPresetPreviewModel {
  fpsOnly: boolean;
  segments: HudPreviewSegment[];
  blocks: HudPreviewBlock[];
  estimatedWidthPx: number;
  overflowHorizontal: boolean;
  ptSlotCount: number;
}

function domainBucket(fieldId: string): "gpu" | "cpu" | "fps" | null {
  if (fieldId === "gpu_stats" || fieldId === "gpu_power" || fieldId === "gpu_temp" || fieldId === "gpu_core_clock") {
    return "gpu";
  }
  if (fieldId === "cpu_stats" || fieldId === "cpu_power" || fieldId === "cpu_temp" || fieldId === "cpu_mhz") {
    return "cpu";
  }
  if (fieldId === "fps" || fieldId === "frametime") {
    return "fps";
  }
  return null;
}

function fieldColor(fieldId: string, group: "native" | "pt", vertical: boolean): string {
  if (group === "pt") return "#7bdcc5";
  switch (fieldId) {
    case "gpu_stats":
    case "gpu_power":
    case "gpu_temp":
    case "gpu_core_clock":
      return "#2e9762";
    case "cpu_stats":
    case "cpu_power":
    case "cpu_temp":
    case "cpu_mhz":
    case "core_load":
      return "#2e97cb";
    case "vram":
      return "#ad64c1";
    case "ram":
      return "#c26693";
    case "battery_native":
    case "fan_native":
      return "#ff9078";
    case "hdr_fsr_vrr":
    case "gamescope_debug":
    case "refresh_rate":
      return "#eb5b5b";
    case "fps":
    case "frametime":
      return vertical ? "#eb5b5b" : "#39f900";
    case "frame_timing":
      return "#39f900";
    default:
      return "#dce7f2";
  }
}

export function computePresetPreviewLayout(
  spec: HudPresetSpec,
  catalog: readonly HudCatalogField[],
  liveValues: Readonly<Record<string, string>>,
): HudPresetPreviewModel {
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const segments: HudPreviewSegment[] = [];
  const blocks: HudPreviewBlock[] = [];
  const vertical = spec.orientation === "vertical";
  let rawWidth = spec.compact ? 18 : 34;
  let ptRuns = 0;
  let prevWasPt = false;
  let lastBucket: "gpu" | "cpu" | "fps" | null = null;

  for (const fid of spec.fields) {
    const meta = byId.get(fid);
    if (!meta) continue;
    const isPt = meta.group === "pt";
    if (isPt && !prevWasPt) {
      ptRuns += 1;
    }
    prevWasPt = isPt;

    const showTag = !isPt || spec.label_style === "short_tag";
    const value = liveValues[fid] || meta.sample_preview;
    segments.push({
      id: fid,
      group: meta.group,
      tag: meta.short_tag,
      value,
      showTag,
      refreshMs: meta.refresh_ms === 500 ? spec.sampling_ms : meta.refresh_ms,
    });

    const bucket = isPt ? null : domainBucket(fid);
    if (fid === "frame_timing") {
      blocks.push({
        key: fid,
        tag: "",
        color: "#39f900",
        values: [liveValues.frametime || "16.7ms"],
        isGraph: true,
      });
      lastBucket = null;
      rawWidth += 108;
      continue;
    }

    if (bucket && bucket === lastBucket && blocks.length > 0) {
      blocks[blocks.length - 1].values.push(value);
      rawWidth += 48;
      continue;
    }

    lastBucket = bucket;
    const tag =
      bucket === "gpu"
        ? "GPU"
        : bucket === "cpu"
          ? "CPU"
          : bucket === "fps"
            ? (vertical ? "GAMESCOPE" : "FPS")
            : fid === "time" || !showTag
              ? ""
              : meta.short_tag;
    blocks.push({
      key: fid,
      tag,
      color: fieldColor(fid, meta.group, vertical),
      values: [value],
      isPt,
    });

    const tagReduction = showTag ? 0 : 22;
    const compactReduction = spec.compact ? 8 : 0;
    rawWidth += Math.max(42, meta.width_px - tagReduction - compactReduction);
  }

  const fpsOnly = segments.length === 1 && segments[0].id === "fps" && !vertical;
  const estimatedWidthPx = fpsOnly ? 44 : Math.round(rawWidth * spec.font_scale);
  const overflowHorizontal =
    spec.orientation === "horizontal" && estimatedWidthPx > HORIZONTAL_SAFE_BUDGET_PX;

  return {
    fpsOnly,
    segments,
    blocks,
    estimatedWidthPx,
    overflowHorizontal,
    ptSlotCount: Math.min(2, ptRuns),
  };
}
