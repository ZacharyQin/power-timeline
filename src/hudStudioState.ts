import type {
  HudCatalogField,
  HudPresetLevel,
  HudPresetSpec,
  MangoHudStudioConfig,
} from "./types";

export const HUD_PRESET_LEVELS: readonly HudPresetLevel[] = ["1", "2", "3", "4"];
export const HANDHELD_VIEWPORT_WIDTH_PX = 1280;
export const HORIZONTAL_SAFE_BUDGET_PX = 1236;
export const MAX_ATOMS_PER_GROUP = 4;

const TEMP_ATOM_IDS = new Set([
  "pt_chip_temp",
  "pt_bat_temp",
  "pt_nvme_temp",
  "pt_wifi_temp",
]);
const WATT_ATOM_IDS = new Set(["pt_sys_power", "pt_rest_power"]);

export function expandLegacyFieldToken(token: string): string {
  if (token === "pt_chip_bat_temp") return "pt_chip_temp+pt_bat_temp";
  if (token === "pt_nvme_wifi_temp") return "pt_nvme_temp+pt_wifi_temp";
  return token;
}

export function splitFieldAtoms(token: string): string[] {
  return expandLegacyFieldToken(token)
    .split("+")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function isPtGroupToken(
  token: string,
  catalog: readonly HudCatalogField[],
): boolean {
  const atoms = splitFieldAtoms(token);
  if (atoms.length === 0) return false;
  const byId = new Map(catalog.map((c) => [c.id, c]));
  return atoms.every((id) => byId.get(id)?.group === "pt");
}

export function derivePtGroupTag(
  atoms: readonly string[],
  byId: ReadonlyMap<string, HudCatalogField>,
): string {
  if (atoms.length === 0) return "PT";
  if (atoms.length === 1) return byId.get(atoms[0])?.short_tag ?? "PT";
  if (atoms.every((id) => TEMP_ATOM_IDS.has(id))) return "TEMP";
  if (atoms.every((id) => WATT_ATOM_IDS.has(id))) return "PWR";
  const t0 = byId.get(atoms[0])?.short_tag ?? "PT";
  if (atoms.length === 2) {
    const t1 = byId.get(atoms[1])?.short_tag ?? "PT";
    return `${t0}/${t1}`;
  }
  return `${t0}+`;
}

function isNumericMeasurePrefix(prefix: string): boolean {
  return prefix.length > 0 && /^[0-9.+\-/]+$/.test(prefix);
}

export function formatPtSlashGroup(
  atoms: readonly string[],
  byId: ReadonlyMap<string, HudCatalogField>,
  liveValues: Readonly<Record<string, string>>,
): { tag: string; value: string; refreshMs: number; widthPx: number } {
  const tag = derivePtGroupTag(atoms, byId);
  const rawVals = atoms.map((id) => {
    const live = liveValues[id];
    if (live && live.length > 0) return live;
    return byId.get(id)?.sample_preview ?? "--";
  });

  let refreshMs = 60000;
  for (const id of atoms) {
    const r = byId.get(id)?.refresh_ms ?? 2000;
    if (r < refreshMs) refreshMs = r;
  }
  const baseWidth = byId.get(atoms[0])?.width_px ?? 78;
  const widthPx = baseWidth + Math.max(0, atoms.length - 1) * 34;

  if (rawVals.length <= 1) {
    return { tag, value: rawVals[0] ?? "--", refreshMs, widthPx };
  }

  for (const suffix of ["°C", "rpm", "W", "%"] as const) {
    let anyReal = false;
    let allMatch = true;
    for (const v of rawVals) {
      if (v === "--") continue;
      if (v.endsWith(suffix)) {
        const pref = v.slice(0, -suffix.length);
        if (isNumericMeasurePrefix(pref)) {
          anyReal = true;
          continue;
        }
      }
      allMatch = false;
      break;
    }
    if (anyReal && allMatch) {
      const stripped = rawVals.map((v) =>
        v.endsWith(suffix) ? v.slice(0, -suffix.length) : v,
      );
      return { tag, value: `${stripped.join("/")}${suffix}`, refreshMs, widthPx };
    }
  }

  return { tag, value: rawVals.join("/"), refreshMs, widthPx };
}

export function findAtomOrderBadge(
  fields: readonly string[],
  atomId: string,
): string | null {
  for (let i = 0; i < fields.length; i += 1) {
    const atoms = splitFieldAtoms(fields[i]);
    const subIdx = atoms.indexOf(atomId);
    if (subIdx >= 0) {
      return atoms.length === 1 ? `#${i + 1}` : `#${i + 1}·${subIdx + 1}`;
    }
  }
  return null;
}

export function clonePresetSpec(spec: HudPresetSpec): HudPresetSpec {
  return {
    ...spec,
    histogram: Boolean(spec.histogram),
    fields: spec.fields.map(expandLegacyFieldToken),
  };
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
    Boolean(a.histogram) !== Boolean(b.histogram) ||
    a.sampling_ms !== b.sampling_ms ||
    a.label_style !== b.label_style ||
    Math.abs(a.background_alpha - b.background_alpha) > 0.005 ||
    Math.abs(a.font_scale - b.font_scale) > 0.005 ||
    a.fields.length !== b.fields.length
  ) {
    return false;
  }
  return a.fields.every((f, idx) => expandLegacyFieldToken(f) === expandLegacyFieldToken(b.fields[idx]));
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
  atomId: string,
): MangoHudStudioConfig {
  const next = cloneStudioConfig(cfg);
  const spec = next.presets[level];
  let removed = false;
  for (let i = 0; i < spec.fields.length; i += 1) {
    const atoms = splitFieldAtoms(spec.fields[i]);
    const sub = atoms.indexOf(atomId);
    if (sub >= 0) {
      if (atoms.length === 1) {
        spec.fields.splice(i, 1);
      } else {
        atoms.splice(sub, 1);
        spec.fields[i] = atoms.join("+");
      }
      removed = true;
      break;
    }
  }
  if (!removed) {
    spec.fields.push(atomId);
  }
  spec.mode = "custom";
  return next;
}

export function removePresetFieldToken(
  cfg: MangoHudStudioConfig,
  level: HudPresetLevel,
  token: string,
): MangoHudStudioConfig {
  const next = cloneStudioConfig(cfg);
  const spec = next.presets[level];
  const idx = spec.fields.indexOf(token);
  if (idx < 0) return cfg;
  spec.fields.splice(idx, 1);
  spec.mode = "custom";
  return next;
}

export function canMergeWithNextPt(
  fields: readonly string[],
  token: string,
  catalog: readonly HudCatalogField[],
): boolean {
  const idx = fields.indexOf(token);
  if (idx < 0 || !isPtGroupToken(token, catalog)) return false;
  const atoms = splitFieldAtoms(token);
  if (atoms.length >= MAX_ATOMS_PER_GROUP) return false;
  for (let j = idx + 1; j < fields.length; j += 1) {
    if (isPtGroupToken(fields[j], catalog)) {
      return atoms.length + splitFieldAtoms(fields[j]).length <= MAX_ATOMS_PER_GROUP;
    }
  }
  return false;
}

export function mergePresetFieldWithNextPt(
  cfg: MangoHudStudioConfig,
  level: HudPresetLevel,
  token: string,
  catalog: readonly HudCatalogField[],
): { config: MangoHudStudioConfig; mergedToken: string } {
  const fields = cfg.presets[level].fields;
  const idx = fields.indexOf(token);
  if (idx < 0 || !isPtGroupToken(token, catalog)) {
    return { config: cfg, mergedToken: token };
  }
  const atomsA = splitFieldAtoms(token);
  for (let j = idx + 1; j < fields.length; j += 1) {
    if (!isPtGroupToken(fields[j], catalog)) continue;
    const atomsB = splitFieldAtoms(fields[j]);
    if (atomsA.length + atomsB.length > MAX_ATOMS_PER_GROUP) {
      return { config: cfg, mergedToken: token };
    }
    const merged = [...atomsA];
    for (const a of atomsB) {
      if (!merged.includes(a)) merged.push(a);
    }
    const mergedToken = merged.join("+");
    const next = cloneStudioConfig(cfg);
    const spec = next.presets[level];
    spec.fields[idx] = mergedToken;
    spec.fields.splice(j, 1);
    spec.mode = "custom";
    return { config: next, mergedToken };
  }
  return { config: cfg, mergedToken: token };
}

export function splitPresetFieldGroup(
  cfg: MangoHudStudioConfig,
  level: HudPresetLevel,
  token: string,
): { config: MangoHudStudioConfig; firstAtom: string } {
  const atoms = splitFieldAtoms(token);
  if (atoms.length < 2) {
    return { config: cfg, firstAtom: atoms[0] ?? token };
  }
  const next = cloneStudioConfig(cfg);
  const spec = next.presets[level];
  const idx = spec.fields.indexOf(token);
  if (idx < 0) return { config: cfg, firstAtom: atoms[0] };
  spec.fields.splice(idx, 1, ...atoms);
  spec.mode = "custom";
  return { config: next, firstAtom: atoms[0] };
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

export function mergeOrReorderPresetField(
  cfg: MangoHudStudioConfig,
  level: HudPresetLevel,
  sourceId: string,
  targetId: string,
  catalog: readonly HudCatalogField[],
): { config: MangoHudStudioConfig; selectedToken: string } {
  if (sourceId === targetId) return { config: cfg, selectedToken: sourceId };
  if (isPtGroupToken(sourceId, catalog) && isPtGroupToken(targetId, catalog)) {
    const targetAtoms = splitFieldAtoms(targetId);
    const sourceAtoms = splitFieldAtoms(sourceId);
    if (targetAtoms.length + sourceAtoms.length <= MAX_ATOMS_PER_GROUP) {
      const next = cloneStudioConfig(cfg);
      const spec = next.presets[level];
      const fromIdx = spec.fields.indexOf(sourceId);
      const toIdx = spec.fields.indexOf(targetId);
      if (fromIdx >= 0 && toIdx >= 0) {
        const merged = [...targetAtoms];
        for (const a of sourceAtoms) {
          if (!merged.includes(a)) merged.push(a);
        }
        const mergedToken = merged.join("+");
        spec.fields[toIdx] = mergedToken;
        spec.fields.splice(fromIdx, 1);
        spec.mode = "custom";
        return { config: next, selectedToken: mergedToken };
      }
    }
  }
  return {
    config: reorderPresetFieldToTarget(cfg, level, sourceId, targetId),
    selectedToken: sourceId,
  };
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
  atoms: string[];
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
  graphTitle?: string;
  isPt?: boolean;
}

export interface HudPresetPreviewModel {
  fpsOnly: boolean;
  histogram: boolean;
  segments: HudPreviewSegment[];
  blocks: HudPreviewBlock[];
  estimatedWidthPx: number;
  overflowHorizontal: boolean;
  ptSlotCount: number;
}

function domainBucket(fieldId: string): "gpu" | "cpu" | "fps" | null {
  if (
    fieldId === "gpu_stats" ||
    fieldId === "gpu_power" ||
    fieldId === "gpu_temp" ||
    fieldId === "gpu_core_clock"
  ) {
    return "gpu";
  }
  if (
    fieldId === "cpu_stats" ||
    fieldId === "cpu_power" ||
    fieldId === "cpu_temp" ||
    fieldId === "cpu_mhz"
  ) {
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
    case "graph_cpu_temp":
    case "graph_gpu_temp":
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
  const histogram = Boolean(spec.histogram);
  let rawWidth = spec.compact ? 18 : 34;
  let ptCapsules = 0;
  let lastBucket: "gpu" | "cpu" | "fps" | null = null;

  for (const rawToken of spec.fields) {
    const token = expandLegacyFieldToken(rawToken);
    const atoms = splitFieldAtoms(token);
    if (atoms.length > 0 && atoms.every((id) => byId.get(id)?.group === "pt")) {
      ptCapsules += 1;
      const showTag = spec.label_style === "short_tag";
      const grp = formatPtSlashGroup(atoms, byId, liveValues);
      segments.push({
        id: token,
        atoms,
        group: "pt",
        tag: grp.tag,
        value: grp.value,
        showTag,
        refreshMs: grp.refreshMs === 500 ? spec.sampling_ms : grp.refreshMs,
      });
      lastBucket = null;
      blocks.push({
        key: token,
        tag: showTag ? grp.tag : "",
        color: "#7bdcc5",
        values: [grp.value],
        isPt: true,
      });
      const tagReduction = showTag ? 0 : 22;
      const compactReduction = spec.compact ? 8 : 0;
      rawWidth += Math.max(42, grp.widthPx - tagReduction - compactReduction);
      continue;
    }

    const meta = byId.get(token);
    if (!meta) continue;
    const value = liveValues[token] || meta.sample_preview;
    segments.push({
      id: token,
      atoms: [token],
      group: "native",
      tag: meta.short_tag,
      value,
      showTag: true,
      refreshMs: meta.refresh_ms === 500 ? spec.sampling_ms : meta.refresh_ms,
    });

    if (token === "frame_timing") {
      blocks.push({
        key: token,
        tag: "",
        color: "#39f900",
        values: [liveValues.frametime || "16.7ms"],
        isGraph: true,
      });
      lastBucket = null;
      rawWidth += 108;
      continue;
    }

    if (token === "graph_cpu_temp" || token === "graph_gpu_temp") {
      blocks.push({
        key: token,
        tag: token === "graph_cpu_temp" ? "CPU Temp" : "GPU Temp",
        color: "#eb5b5b",
        values: [],
        isGraph: true,
        graphTitle: token === "graph_cpu_temp" ? "CPU Temp" : "GPU Temp",
      });
      lastBucket = null;
      // In horizontal mode, MangoApp graphs= spans full content region width, causing bar bloat
      rawWidth += vertical ? 148 : 460;
      continue;
    }

    const bucket = domainBucket(token);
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
            ? vertical
              ? "GAMESCOPE"
              : "FPS"
            : token === "time"
              ? ""
              : meta.short_tag;
    blocks.push({
      key: token,
      tag,
      color: fieldColor(token, meta.group, vertical),
      values: [value],
    });

    const compactReduction = spec.compact ? 8 : 0;
    rawWidth += Math.max(42, meta.width_px - compactReduction);
  }

  const fpsOnly = segments.length === 1 && segments[0].id === "fps" && !vertical;
  const estimatedWidthPx = fpsOnly ? 44 : Math.round(rawWidth * spec.font_scale);
  const overflowHorizontal =
    spec.orientation === "horizontal" && estimatedWidthPx > HORIZONTAL_SAFE_BUDGET_PX;

  return {
    fpsOnly,
    histogram,
    segments,
    blocks,
    estimatedWidthPx,
    overflowHorizontal,
    ptSlotCount: Math.min(3, ptCapsules),
  };
}
