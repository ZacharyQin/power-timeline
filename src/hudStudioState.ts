import type {
  HudCatalogField,
  HudPresetLevel,
  HudPresetSpec,
  MangoHudStudioConfig,
} from "./types";

export const HUD_PRESET_LEVELS: readonly HudPresetLevel[] = ["1", "2", "3", "4"];
export const HANDHELD_VIEWPORT_WIDTH_PX = 1280;
export const HORIZONTAL_SAFE_BUDGET_PX = 1236;

export function cloneStudioConfig(cfg: MangoHudStudioConfig): MangoHudStudioConfig {
  return {
    enabled: cfg.enabled,
    presets: {
      "1": { ...cfg.presets["1"], fields: [...cfg.presets["1"].fields] },
      "2": { ...cfg.presets["2"], fields: [...cfg.presets["2"].fields] },
      "3": { ...cfg.presets["3"], fields: [...cfg.presets["3"].fields] },
      "4": { ...cfg.presets["4"], fields: [...cfg.presets["4"].fields] },
    },
  };
}

function presetEquals(a: HudPresetSpec, b: HudPresetSpec): boolean {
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
    if (spec.mode === "stock") {
      spec.mode = "custom";
    }
  }
  return next;
}

export function movePresetField(
  cfg: MangoHudStudioConfig,
  level: HudPresetLevel,
  fieldId: string,
  delta: -1 | 1,
): MangoHudStudioConfig {
  const next = cloneStudioConfig(cfg);
  const fields = next.presets[level].fields;
  const idx = fields.indexOf(fieldId);
  if (idx < 0) return cfg;
  const target = idx + delta;
  if (target < 0 || target >= fields.length) return cfg;
  const [item] = fields.splice(idx, 1);
  fields.splice(target, 0, item);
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
  const fields = next.presets[level].fields;
  const fromIdx = fields.indexOf(sourceId);
  const toIdx = fields.indexOf(targetId);
  if (fromIdx < 0 || toIdx < 0) return cfg;
  const [item] = fields.splice(fromIdx, 1);
  fields.splice(toIdx, 0, item);
  return next;
}

export function updatePresetParam<K extends keyof HudPresetSpec>(
  cfg: MangoHudStudioConfig,
  level: HudPresetLevel,
  key: K,
  value: HudPresetSpec[K],
): MangoHudStudioConfig {
  const next = cloneStudioConfig(cfg);
  next.presets[level] = {
    ...next.presets[level],
    [key]: value,
  };
  return next;
}

export function applyPresetTemplate(
  cfg: MangoHudStudioConfig,
  level: HudPresetLevel,
  templateSpec: HudPresetSpec,
): MangoHudStudioConfig {
  const next = cloneStudioConfig(cfg);
  next.presets[level] = {
    ...templateSpec,
    fields: [...templateSpec.fields],
  };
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

export interface HudPresetPreviewModel {
  segments: HudPreviewSegment[];
  estimatedWidthPx: number;
  overflowHorizontal: boolean;
  ptSlotCount: number;
}

export function computePresetPreviewLayout(
  spec: HudPresetSpec,
  catalog: readonly HudCatalogField[],
  liveValues: Readonly<Record<string, string>>,
): HudPresetPreviewModel {
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const segments: HudPreviewSegment[] = [];
  let rawWidth = spec.compact ? 18 : 34;
  let ptRuns = 0;
  let prevWasPt = false;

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

    const tagReduction = showTag ? 0 : 22;
    const compactReduction = spec.compact ? 8 : 0;
    rawWidth += Math.max(42, meta.width_px - tagReduction - compactReduction);
  }

  const estimatedWidthPx = Math.round(rawWidth * spec.font_scale);
  const overflowHorizontal =
    spec.mode === "custom" &&
    spec.orientation === "horizontal" &&
    estimatedWidthPx > HORIZONTAL_SAFE_BUDGET_PX;

  return {
    segments,
    estimatedWidthPx,
    overflowHorizontal,
    ptSlotCount: spec.mode === "custom" ? Math.min(2, ptRuns) : 0,
  };
}
