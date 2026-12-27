import { DialogButton, Focusable, GamepadButton, NavEntryPositionPreferences } from "@decky/ui";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getMangoHudStudio, resetMangoHudStudio, setMangoHudStudio } from "./backend";
import { PageQueryStatus } from "./FullPage";
import { useTelemetry } from "./effectRuntime";
import {
  canMergeWithNextPt,
  cloneStudioConfig,
  computePresetPreviewLayout,
  findAtomOrderBadge,
  hasSessionRestartParamDiff,
  HUD_PRESET_LEVELS,
  MAX_ATOMS_PER_GROUP,
  isPresetLevelCustomized,
  isStudioConfigDirty,
  mergeOrReorderPresetField,
  mergePresetFieldWithNextPt,
  movePresetField,
  removePresetFieldToken,
  resetPresetLevelToStock,
  splitFieldAtoms,
  splitPresetFieldGroup,
  togglePresetField,
  updatePresetParam,
} from "./hudStudioState";
import { t, useLocale } from "./i18n";
import { powerApp } from "./liveRuntime";
import type { MessageKey } from "./locales/en";
import type {
  HudCatalogField,
  HudLabelStyle,
  HudOrientation,
  HudPosition,
  HudPresetLevel,
  HudSamplingMs,
  HudStudioZone,
  MangoHudStudioConfig,
  MangoHudStudioStatus,
} from "./types";

const POSITIONS: readonly HudPosition[] = [
  "top-left",
  "top-center",
  "top-right",
  "bottom-left",
  "bottom-right",
];

const SAMPLING_OPTIONS: readonly HudSamplingMs[] = [250, 500, 1000, 2000];
const ALPHA_STEPS: readonly number[] = [0.0, 0.25, 0.5, 0.7, 0.85];
const SCALE_STEPS: readonly number[] = [0.85, 0.95, 1.0, 1.08, 1.15];

function fieldNameKey(id: string): MessageKey {
  return `hud.field.${id}.name` as MessageKey;
}

function formatTokenLabel(token: string): string {
  return splitFieldAtoms(token)
    .map((id) => t(fieldNameKey(id)))
    .join(" / ");
}

function positionLabelKey(pos: HudPosition): MessageKey {
  return `hud.pos.${pos}` as MessageKey;
}

function formatRefreshLabel(ms: number): string {
  if (ms <= 0) return t("hud.refreshFrame");
  if (ms < 1000) return t("hud.refreshMs", { ms });
  return t("hud.refreshSec", { sec: Math.round(ms / 1000) });
}

function ChunkedGrid({ items, cols }: { items: ReactNode[]; cols: 2 | 3 }) {
  const rows = Array.from({ length: Math.ceil(items.length / cols) }, (_, r) =>
    items.slice(r * cols, r * cols + cols),
  );
  return (
    <Focusable
      className="pt-hud-grid"
      flow-children="column"
      navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
    >
      {rows.map((row, idx) => (
        <Focusable
          key={idx}
          className={`pt-hud-grid-row cols-${cols}`}
          flow-children="row"
          navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
        >
          {row}
        </Focusable>
      ))}
    </Focusable>
  );
}

function MiniPlotSvg({
  wide = false,
  histogram = false,
  tall = false,
}: {
  wide?: boolean;
  histogram?: boolean;
  tall?: boolean;
}) {
  const w = wide ? 132 : 54;
  const h = tall ? 20 : 12;
  const samples = wide
    ? [0.42, 0.52, 0.36, 0.68, 0.48, 0.58, 0.74, 0.45, 0.56, 0.44, 0.64, 0.52, 0.5]
    : [0.42, 0.55, 0.35, 0.72, 0.46, 0.58, 0.5];

  if (histogram) {
    const gap = 1.4;
    const barW = Math.max(2, (w - gap * (samples.length - 1)) / samples.length);
    return (
      <svg
        width={w}
        height={h}
        viewBox={`0 0 ${w} ${h}`}
        aria-hidden="true"
        data-hud-plot="histogram"
        style={{ display: "block", flexShrink: 0 }}
      >
        {samples.map((v, i) => {
          const bh = Math.max(2, Math.round(v * (h - 2)));
          return (
            <rect
              key={i}
              x={(i * (barW + gap)).toFixed(1)}
              y={h - bh}
              width={barW.toFixed(1)}
              height={bh}
              rx="0.6"
              fill="#39f900"
            />
          );
        })}
      </svg>
    );
  }

  const step = w / Math.max(1, samples.length - 1);
  const pts = samples
    .map((v, i) => `${(i * step).toFixed(1)},${(h - 1.5 - v * (h - 3)).toFixed(1)}`)
    .join(" ");

  return (
    <svg
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      aria-hidden="true"
      data-hud-plot="line"
      style={{ display: "block", flexShrink: 0 }}
    >
      <polyline
        fill="none"
        stroke="#39f900"
        strokeWidth="1.4"
        strokeLinejoin="round"
        strokeLinecap="round"
        points={pts}
      />
    </svg>
  );
}

export function HudStudioPage({ visible }: { visible: boolean }) {
  useLocale();
  const telemetry = useTelemetry(powerApp, visible);
  const [status, setStatus] = useState<MangoHudStudioStatus | null>(null);
  const [draft, setDraft] = useState<MangoHudStudioConfig | null>(null);
  const [level, setLevel] = useState<HudPresetLevel>("2");
  const [zone, setZone] = useState<HudStudioZone>("pt");
  const [selectedField, setSelectedField] = useState<string>("");
  const [markedField, setMarkedField] = useState<string | null>(null);
  const dragSourceRef = useRef<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string>("");
  const [showRawConf, setShowRawConf] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getMangoHudStudio();
      setStatus(res);
      const cloned = cloneStudioConfig(res.config);
      setDraft(cloned);
      const initialFields = cloned.presets["2"]?.fields ?? [];
      if (initialFields.length > 0) setSelectedField(initialFields[0]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (visible) void load();
  }, [visible, load]);

  const liveValues = useMemo(() => {
    const merged: Record<string, string> = { ...(status?.live_values ?? {}) };
    const sample = telemetry.snapshot?.sample;
    if (sample) {
      if (typeof sample.system_w === "number") {
        merged.pt_sys_power = `${sample.system_w.toFixed(1)}W`;
        if (typeof sample.apu_w === "number") {
          merged.pt_rest_power = `${Math.max(0, sample.system_w - sample.apu_w).toFixed(1)}W`;
        }
      }
      if (typeof sample.battery_percent === "number") {
        const pct = Math.round(sample.battery_percent);
        merged.battery_native = `${pct}%`;
        const bw = typeof sample.battery_w === "number" ? sample.battery_w : null;
        if (sample.battery_state === "Charging" && bw != null && bw > 0.05) {
          merged.pt_bat_net = `${pct}% +${bw.toFixed(1)}W`;
        } else if (sample.battery_state === "Discharging" && bw != null && bw > 0.05) {
          merged.pt_bat_net = `${pct}% -${bw.toFixed(1)}W`;
        } else {
          merged.pt_bat_net = `${pct}%`;
        }
      }
    }
    const therm = telemetry.powerInfo?.thermals;
    if (therm) {
      if (typeof therm.chip_c === "number") {
        const c = `${Math.round(therm.chip_c)}°C`;
        merged.pt_chip_temp = c;
        merged.cpu_temp = c;
        merged.gpu_temp = c;
      }
      if (typeof therm.battery_c === "number") {
        merged.pt_bat_temp = `${Math.round(therm.battery_c)}°C`;
      }
      if (typeof therm.ssd_c === "number") {
        merged.pt_nvme_temp = `${Math.round(therm.ssd_c)}°C`;
      }
      if (typeof therm.wireless_c === "number") {
        merged.pt_wifi_temp = `${Math.round(therm.wireless_c)}°C`;
      }
    }
    const now = new Date();
    merged.time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    return merged;
  }, [status?.live_values, telemetry.snapshot?.sample, telemetry.powerInfo?.thermals]);

  const spec = draft?.presets[level] ?? null;
  const catalog = status?.catalog ?? [];
  const stockPresets = status?.stock_presets ?? null;

  const preview = useMemo(() => {
    if (!spec) return null;
    return computePresetPreviewLayout(spec, catalog, liveValues);
  }, [spec, catalog, liveValues]);

  const dirty = useMemo(
    () => isStudioConfigDirty(draft, status?.config ?? null),
    [draft, status?.config],
  );

  const levelCustomized = useMemo(
    () => isPresetLevelCustomized(spec, stockPresets ? stockPresets[level] : null),
    [spec, stockPresets, level],
  );

  const focusTrackChip = useCallback((token: string) => {
    window.requestAnimationFrame(() => {
      const nodes = rootRef.current?.querySelectorAll<HTMLElement>("button[data-hud-track-chip]");
      if (!nodes) return;
      for (const btn of nodes) {
        if (btn.dataset.hudTrackChip === token) {
          try {
            btn.focus({ preventScroll: true });
          } catch {
            btn.focus();
          }
          break;
        }
      }
    });
  }, []);

  const shiftField = useCallback(
    (token: string, delta: -1 | 1) => {
      setDraft((prev) => (prev ? movePresetField(prev, level, token, delta) : prev));
      setSelectedField(token);
      focusTrackChip(token);
    },
    [level, focusTrackChip],
  );

  const removeActiveField = useCallback(
    (token: string) => {
      setMarkedField((g) => (g === token ? null : g));
      setDraft((prev) => {
        if (!prev) return prev;
        const next = removePresetFieldToken(prev, level, token);
        const rem = next.presets[level].fields;
        setSelectedField(rem[0] ?? "");
        return next;
      });
    },
    [level],
  );

  const handleMergeSelectedWithNext = useCallback(
    (token: string) => {
      setMarkedField(null);
      setDraft((prev) => {
        if (!prev) return prev;
        const { config: next, mergedToken } = mergePresetFieldWithNextPt(
          prev,
          level,
          token,
          catalog,
        );
        setSelectedField(mergedToken);
        focusTrackChip(mergedToken);
        return next;
      });
    },
    [level, catalog, focusTrackChip],
  );

  const handleSplitSelectedGroup = useCallback(
    (token: string) => {
      setMarkedField(null);
      setDraft((prev) => {
        if (!prev) return prev;
        const { config: next, firstAtom } = splitPresetFieldGroup(prev, level, token);
        setSelectedField(firstAtom);
        focusTrackChip(firstAtom);
        return next;
      });
    },
    [level, focusTrackChip],
  );

  const handleResetCurrentLevel = () => {
    if (!stockPresets) return;
    setMarkedField(null);
    setDraft((prev) => {
      if (!prev) return prev;
      const next = resetPresetLevelToStock(prev, level, stockPresets);
      setSelectedField(next.presets[level].fields[0] ?? "");
      return next;
    });
  };

  const handleToggleMaster = async () => {
    if (!draft || saving) return;
    setSaving(true);
    setError(null);
    try {
      const toApply = cloneStudioConfig(draft);
      toApply.enabled = !toApply.enabled;
      const res = await setMangoHudStudio(toApply);
      setStatus(res);
      setDraft(cloneStudioConfig(res.config));
      setToast(res.config.enabled ? t("hud.appliedToast") : t("hud.resetToast"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleApply = async () => {
    if (!draft || saving) return;
    setSaving(true);
    setError(null);
    const restartChanged = hasSessionRestartParamDiff(draft, status?.config ?? null);
    try {
      const toApply = cloneStudioConfig(draft);
      const anyCustom = HUD_PRESET_LEVELS.some((lvl) => toApply.presets[lvl].mode === "custom");
      toApply.enabled = anyCustom;
      const res = await setMangoHudStudio(toApply);
      setStatus(res);
      setDraft(cloneStudioConfig(res.config));
      setToast(restartChanged ? t("hud.appliedRestartToast") : t("hud.appliedToast"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleResetAll = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    setMarkedField(null);
    try {
      const res = await resetMangoHudStudio();
      setStatus(res);
      setDraft(cloneStudioConfig(res.config));
      setSelectedField(res.config.presets[level]?.fields[0] ?? "");
      setToast(t("hud.resetToast"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  if (loading && !draft) {
    return <PageQueryStatus loading={true} error={null} retry={() => void load()} />;
  }
  if (!draft || !spec || !preview) {
    return <PageQueryStatus loading={false} error={error ?? "Unavailable"} retry={() => void load()} />;
  }

  const nativeCatalog = catalog.filter((c) => c.group === "native");
  const ptCatalog = catalog.filter((c) => c.group === "pt");
  const activeSelected = spec.fields.includes(selectedField) ? selectedField : (spec.fields[0] ?? "");
  const selectedAtoms = activeSelected ? splitFieldAtoms(activeSelected) : [];
  const canMergeSelected = activeSelected
    ? canMergeWithNextPt(spec.fields, activeSelected, catalog)
    : false;
  const activePtCount = ptCatalog.filter(
    (c) => findAtomOrderBadge(spec.fields, c.id) !== null,
  ).length;
  const activeNativeCount = nativeCatalog.filter(
    (c) => findAtomOrderBadge(spec.fields, c.id) !== null,
  ).length;

  const renderFieldTile = (item: HudCatalogField, showRate: boolean) => {
    const orderBadge = findAtomOrderBadge(spec.fields, item.id);
    const checked = orderBadge !== null;
    const isPt = item.group === "pt";
    const effectiveRefresh = item.refresh_ms === 500 ? spec.sampling_ms : item.refresh_ms;
    return (
      <Focusable key={item.id} style={{ flex: "1 1 0", minWidth: 0 }}>
        <DialogButton
          className={`pt-hud-tile-btn${checked ? " on" : ""}${isPt ? " pt-accent" : ""}`}
          data-hud-field={item.id}
          aria-pressed={checked}
          onClick={() => {
            setDraft((prev) => {
              if (!prev) return prev;
              const next = togglePresetField(prev, level, item.id);
              const nextFields = next.presets[level].fields;
              const hostToken = nextFields.find((tk) => splitFieldAtoms(tk).includes(item.id));
              setSelectedField(hostToken ?? nextFields[0] ?? "");
              return next;
            });
          }}
        >
          <span className="pt-hud-tile-left">
            <span className={`pt-hud-order-badge${checked ? " on" : ""}`}>
              {orderBadge ?? "+"}
            </span>
            <span className="pt-hud-tile-name">{t(fieldNameKey(item.id))}</span>
          </span>
          <span className="pt-hud-tile-right">
            <span className="pt-hud-live-val">{liveValues[item.id] ?? item.sample_preview}</span>
            {showRate && (
              <span className="pt-hud-rate-pill">{formatRefreshLabel(effectiveRefresh)}</span>
            )}
          </span>
        </DialogButton>
      </Focusable>
    );
  };

  const anchorStyle: Record<HudPosition, Record<string, string | number>> = {
    "top-left": { top: spec.compact ? 0 : 8, left: spec.compact ? 0 : 10 },
    "top-center": { top: spec.compact ? 0 : 8, left: "50%", transform: "translateX(-50%)" },
    "top-right": { top: spec.compact ? 0 : 8, right: spec.compact ? 0 : 10 },
    "bottom-left": { bottom: spec.compact ? 0 : 8, left: spec.compact ? 0 : 10 },
    "bottom-right": { bottom: spec.compact ? 0 : 8, right: spec.compact ? 0 : 10 },
  };

  const paramTiles: ReactNode[] = [
    /* 1. Orientation */
    <div key="orientation" className="pt-hud-param-tile">
      <div className="pt-hud-param-top">
        <span className="pt-hud-param-label">{t("hud.paramOrientation")}</span>
        <span className="pt-v3-tag mint">{t("hud.badgeHot")}</span>
      </div>
      <Focusable className="pt-v3-seg" flow-children="row">
        {(["horizontal", "vertical"] as readonly HudOrientation[]).map((ori) => (
          <Focusable key={ori}>
            <DialogButton
              className={`pt-compact-button${spec.orientation === ori ? " on" : ""}`}
              aria-pressed={spec.orientation === ori}
              onClick={() =>
                setDraft((prev) => (prev ? updatePresetParam(prev, level, "orientation", ori) : prev))
              }
            >
              {ori === "horizontal" ? t("hud.orientHorizontal") : t("hud.orientVertical")}
            </DialogButton>
          </Focusable>
        ))}
      </Focusable>
    </div>,

    /* 2. Screen Position */
    <div key="position" className="pt-hud-param-tile">
      <div className="pt-hud-param-top">
        <span className="pt-hud-param-label">{t("hud.paramPosition")}</span>
        <span className="pt-v3-tag mint">{t("hud.badgeHot")}</span>
      </div>
      <Focusable className="pt-v3-seg" flow-children="row">
        {POSITIONS.map((pos) => (
          <Focusable key={pos}>
            <DialogButton
              className={`pt-compact-button${spec.position === pos ? " on" : ""}`}
              aria-pressed={spec.position === pos}
              onClick={() =>
                setDraft((prev) => (prev ? updatePresetParam(prev, level, "position", pos) : prev))
              }
            >
              {t(positionLabelKey(pos))}
            </DialogButton>
          </Focusable>
        ))}
      </Focusable>
    </div>,

    /* 3. Native Sampling Period */
    <div key="sampling" className="pt-hud-param-tile">
      <div className="pt-hud-param-top">
        <span className="pt-hud-param-label">{t("hud.paramSampling")}</span>
        <span className="pt-v3-tag mint">{t("hud.badgeHot")}</span>
      </div>
      <Focusable className="pt-v3-seg" flow-children="row">
        {SAMPLING_OPTIONS.map((ms) => (
          <Focusable key={ms}>
            <DialogButton
              className={`pt-compact-button${spec.sampling_ms === ms ? " on" : ""}`}
              aria-pressed={spec.sampling_ms === ms}
              onClick={() =>
                setDraft((prev) => (prev ? updatePresetParam(prev, level, "sampling_ms", ms) : prev))
              }
            >
              {formatRefreshLabel(ms)}
            </DialogButton>
          </Focusable>
        ))}
      </Focusable>
    </div>,

    /* 4. Edge-Flush Margin */
    <div key="compact" className="pt-hud-param-tile">
      <div className="pt-hud-param-top">
        <span className="pt-hud-param-label">{t("hud.paramCompact")}</span>
        <span className="pt-v3-tag mint">{t("hud.badgeHot")}</span>
      </div>
      <Focusable className="pt-v3-seg" flow-children="row">
        {[true, false].map((val) => (
          <Focusable key={String(val)}>
            <DialogButton
              className={`pt-compact-button${spec.compact === val ? " on" : ""}`}
              aria-pressed={spec.compact === val}
              onClick={() =>
                setDraft((prev) => (prev ? updatePresetParam(prev, level, "compact", val) : prev))
              }
            >
              {val ? t("hud.compactOn") : t("hud.compactOff")}
            </DialogButton>
          </Focusable>
        ))}
      </Focusable>
    </div>,

    /* 5. Extended Field Label Style */
    <div key="label_style" className="pt-hud-param-tile">
      <div className="pt-hud-param-top">
        <span className="pt-hud-param-label">{t("hud.paramLabelStyle")}</span>
        <span className="pt-v3-tag mint">{t("hud.badgeHot")}</span>
      </div>
      <Focusable className="pt-v3-seg" flow-children="row">
        {(["short_tag", "value_only"] as readonly HudLabelStyle[]).map((ls) => (
          <Focusable key={ls}>
            <DialogButton
              className={`pt-compact-button${spec.label_style === ls ? " on" : ""}`}
              aria-pressed={spec.label_style === ls}
              onClick={() =>
                setDraft((prev) => (prev ? updatePresetParam(prev, level, "label_style", ls) : prev))
              }
            >
              {ls === "short_tag" ? t("hud.labelShort") : t("hud.labelValueOnly")}
            </DialogButton>
          </Focusable>
        ))}
      </Focusable>
    </div>,

    /* 6. Graph Waveform vs Histogram Style */
    <div key="histogram" className="pt-hud-param-tile" data-hud-param="histogram">
      <div className="pt-hud-param-top">
        <span className="pt-hud-param-label">{t("hud.paramGraphStyle")}</span>
        <span className="pt-v3-tag mint">{t("hud.badgeHot")}</span>
      </div>
      <Focusable className="pt-v3-seg" flow-children="row">
        {[false, true].map((hist) => (
          <Focusable key={String(hist)}>
            <DialogButton
              className={`pt-compact-button${Boolean(spec.histogram) === hist ? " on" : ""}`}
              data-hud-histogram={hist ? "1" : "0"}
              aria-pressed={Boolean(spec.histogram) === hist}
              onClick={() =>
                setDraft((prev) => (prev ? updatePresetParam(prev, level, "histogram", hist) : prev))
              }
            >
              {hist ? t("hud.graphHistogram") : t("hud.graphLine")}
            </DialogButton>
          </Focusable>
        ))}
      </Focusable>
    </div>,

    /* 7. Background Opacity */
    <div key="opacity" className="pt-hud-param-tile">
      <div className="pt-hud-param-top">
        <span className="pt-hud-param-label">{t("hud.paramOpacity")}</span>
        <span className="pt-v3-tag gold">{t("hud.badgeRestart")}</span>
      </div>
      <Focusable className="pt-v3-seg" flow-children="row">
        {ALPHA_STEPS.map((alpha) => {
          const active = Math.abs(spec.background_alpha - alpha) < 0.02;
          return (
            <Focusable key={alpha}>
              <DialogButton
                className={`pt-compact-button${active ? " on" : ""}`}
                aria-pressed={active}
                onClick={() =>
                  setDraft((prev) =>
                    prev ? updatePresetParam(prev, level, "background_alpha", alpha) : prev,
                  )
                }
              >
                {t("hud.alphaLabel", { pct: Math.round(alpha * 100) })}
              </DialogButton>
            </Focusable>
          );
        })}
      </Focusable>
    </div>,

    /* 8. Font Scale */
    <div key="scale" className="pt-hud-param-tile">
      <div className="pt-hud-param-top">
        <span className="pt-hud-param-label">{t("hud.paramScale")}</span>
        <span className="pt-v3-tag gold">{t("hud.badgeRestart")}</span>
      </div>
      <Focusable className="pt-v3-seg" flow-children="row">
        {SCALE_STEPS.map((sc) => {
          const active = Math.abs(spec.font_scale - sc) < 0.02;
          return (
            <Focusable key={sc}>
              <DialogButton
                className={`pt-compact-button${active ? " on" : ""}`}
                aria-pressed={active}
                onClick={() =>
                  setDraft((prev) => (prev ? updatePresetParam(prev, level, "font_scale", sc) : prev))
                }
              >
                {t("hud.scaleLabel", { scale: sc.toFixed(2) })}
              </DialogButton>
            </Focusable>
          );
        })}
      </Focusable>
    </div>,
  ];

  return (
    <div ref={rootRef} className="pt-hud-studio" data-hud-studio-page="1">
      <style>{`
        .pt-fullpage .pt-hud-studio { display: flex; flex-direction: column; gap: 7px; width: 100%; max-width: 1260px; margin-inline: auto; min-width: 0; padding-bottom: 10px; }
        .pt-fullpage .pt-hud-studio .pt-upd-error { font-size: 8.8px; color: #ff9a9a; background: rgba(255, 100, 100, 0.1); border: 1px solid rgba(255, 120, 120, 0.3); border-radius: 7px; padding: 5px 8px; word-break: break-word; }
        .pt-fullpage .pt-hud-studio button.pt-upd-primary.DialogButton { background: rgba(42, 167, 140, 0.22) !important; border-color: rgba(123, 220, 197, 0.45) !important; color: #dffaf2 !important; }
        .pt-fullpage .pt-hud-studio button.pt-upd-primary.DialogButton:is(:hover, .gpfocus, :focus-visible) { background: rgba(42, 167, 140, 0.36) !important; border-color: rgba(123, 220, 197, 0.9) !important; }
        .pt-fullpage .pt-hud-studio button.pt-v3-switch-btn.DialogButton { width: auto !important; min-width: 0 !important; min-height: 0 !important; padding: 3px !important; border-radius: 99px !important; background: transparent !important; border: 1px solid transparent !important; display: inline-flex !important; align-items: center !important; justify-content: center !important; flex-shrink: 0; }
        .pt-fullpage .pt-hud-studio button.pt-v3-switch-btn.DialogButton:is(:hover, .gpfocus, :focus-visible) { background: rgba(255, 255, 255, 0.06) !important; border-color: rgba(123, 220, 197, 0.85) !important; box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45) !important; }
        .pt-fullpage .pt-hud-toast { padding: 5px 9px; border-radius: 8px; background: rgba(42, 167, 140, 0.14); border: 1px solid rgba(123, 220, 197, 0.36); font-size: 8.8px; color: #dffaf2; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .pt-fullpage .pt-hud-stage-card { padding: 8px 10px; border-radius: 11px; background: rgba(7, 11, 16, 0.74); border: 1px solid rgba(255, 255, 255, 0.09); display: flex; flex-direction: column; gap: 7px; }
        .pt-fullpage .pt-hud-stage-bar { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
        .pt-fullpage .pt-hud-bar-group { display: inline-flex; align-items: center; gap: 5px; flex-wrap: wrap; }
        .pt-fullpage .pt-hud-viewport { position: relative; width: 100%; height: 132px; border-radius: 8px; overflow: hidden; background: radial-gradient(circle at 72% 34%, rgba(56, 189, 248, 0.11), transparent 55%), radial-gradient(circle at 22% 76%, rgba(123, 220, 197, 0.08), transparent 52%), linear-gradient(180deg, #090e15 0%, #101823 64%, #0b1119 100%); border: 1px solid rgba(255, 255, 255, 0.1); box-sizing: border-box; }
        .pt-fullpage .pt-hud-viewport::before { content: ""; position: absolute; inset: 0; background-image: linear-gradient(rgba(255, 255, 255, 0.022) 1px, transparent 1px), linear-gradient(90deg, rgba(255, 255, 255, 0.022) 1px, transparent 1px); background-size: 26px 26px; pointer-events: none; }
        .pt-fullpage .pt-hud-sim-overlay { position: absolute; max-width: calc(100% - 6px); max-height: calc(100% - 6px); border: 1px solid rgba(255, 255, 255, 0.11); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; box-sizing: border-box; z-index: 2; text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85); }
        .pt-fullpage .pt-hud-sim-overlay.horizontal { display: inline-flex; align-items: center; flex-wrap: nowrap; gap: 6px; overflow-x: auto; white-space: nowrap; }
        .pt-fullpage .pt-hud-sim-sep { width: 1.5px; height: 11px; margin-right: 2px; background: #ad64c1; box-shadow: 0 0 0 0.6px rgba(0, 0, 0, 0.9); flex-shrink: 0; }
        .pt-fullpage .pt-hud-sim-overlay.vertical { display: grid; grid-template-columns: auto auto; column-gap: 11px; row-gap: 2.5px; align-items: center; overflow-y: auto; }
        .pt-fullpage .pt-hud-sim-item { display: inline-flex; align-items: center; gap: 4px; }
        .pt-fullpage .pt-hud-sim-tag { font-weight: 800; letter-spacing: 0.02em; }
        .pt-fullpage .pt-hud-sim-val { font-weight: 700; color: #f5f9fc; display: inline-flex; align-items: center; gap: 5px; }
        .pt-fullpage .pt-hud-stage-empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; padding: 12px; text-align: center; font-size: 9px; color: #92a8be; z-index: 2; }
        .pt-fullpage .pt-hud-warn { position: absolute; right: 7px; bottom: 6px; padding: 2.5px 7px; border-radius: 6px; background: rgba(24, 17, 9, 0.88); border: 1px solid rgba(245, 194, 107, 0.45); color: #fbd997; font-size: 8px; line-height: 1.3; z-index: 3; }
        .pt-fullpage .pt-hud-track-panel { display: flex; flex-direction: column; gap: 5px; padding-top: 5px; border-top: 1px solid rgba(255, 255, 255, 0.065); }
        .pt-fullpage .pt-hud-track-list { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; width: 100%; min-width: 0; }
        .pt-fullpage .pt-hud-track-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; min-height: 24px; }
        .pt-fullpage .pt-hud-track-hint { font-size: 8.2px; color: #93a9bf; line-height: 1.3; min-width: 0; flex: 1 1 180px; }
        .pt-fullpage .pt-hud-track-hint.marked { color: #fbd997; font-weight: 700; }
        .pt-fullpage button.pt-hud-capsule.DialogButton,
        .pt-fullpage button.pt-hud-capsule.DialogButton:enabled:active:hover { width: auto !important; min-width: 0 !important; min-height: 0 !important; height: 22px !important; padding: 0 7px !important; border-radius: 6px !important; background: rgba(15, 23, 33, 0.88) !important; border: 1px solid rgba(255, 255, 255, 0.11) !important; color: #dde8f3 !important; display: inline-flex !important; align-items: center !important; gap: 4px !important; font-size: 8.4px !important; line-height: 1 !important; }
        .pt-fullpage button.pt-hud-capsule.pt-src.DialogButton { border-color: rgba(123, 220, 197, 0.36) !important; background: rgba(18, 41, 42, 0.72) !important; }
        .pt-fullpage button.pt-hud-capsule.pt-merged.DialogButton { border-color: rgba(98, 217, 245, 0.52) !important; background: linear-gradient(90deg, rgba(18, 45, 48, 0.84), rgba(19, 36, 54, 0.84)) !important; }
        .pt-fullpage button.pt-hud-capsule.selected.DialogButton { border-color: rgba(123, 220, 197, 0.78) !important; color: #f4fffc !important; }
        .pt-fullpage button.pt-hud-capsule.merge-target.DialogButton { border-style: dashed !important; border-color: rgba(98, 217, 245, 0.78) !important; }
        .pt-fullpage button.pt-hud-capsule.marked.DialogButton,
        .pt-fullpage button.pt-hud-capsule.marked.DialogButton:is(:hover, .gpfocus, :focus-visible) { background: rgba(245, 194, 107, 0.24) !important; border-color: #f5c26b !important; color: #fff6e5 !important; box-shadow: 0 0 0 1.5px rgba(245, 194, 107, 0.65) !important; }
        .pt-fullpage .pt-hud-merge-cue { font-size: 7.4px; font-weight: 800; color: #62d9f5; font-family: ui-monospace, SFMono-Regular, monospace; }
        .pt-fullpage button.pt-hud-capsule.DialogButton:is(:hover, .gpfocus, :focus-visible) { background: rgba(26, 42, 58, 0.96) !important; border-color: rgba(123, 220, 197, 0.92) !important; box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.52) !important; }
        .pt-fullpage .pt-hud-dockbar { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
        .pt-fullpage .pt-hud-zone-count { display: inline-flex; align-items: center; justify-content: center; min-width: 15px; height: 14px; padding: 0 4px; margin-left: 4px; border-radius: 99px; background: rgba(123, 220, 197, 0.16); color: #9df0dc; font-size: 7.6px; font-weight: 800; font-family: ui-monospace, SFMono-Regular, monospace; }
        .pt-fullpage .pt-hud-grid { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
        .pt-fullpage .pt-hud-grid-row { display: grid; gap: 5px; min-width: 0; }
        .pt-fullpage .pt-hud-grid-row.cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .pt-fullpage .pt-hud-grid-row.cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
        .pt-fullpage button.pt-hud-tile-btn.DialogButton,
        .pt-fullpage button.pt-hud-tile-btn.DialogButton:enabled:active:hover { width: 100% !important; min-height: 32px !important; height: 32px !important; box-sizing: border-box !important; padding: 0 9px !important; border-radius: 8px !important; background: rgba(7, 12, 18, 0.6) !important; border: 1px solid rgba(255, 255, 255, 0.08) !important; display: flex !important; flex-direction: row !important; align-items: center !important; justify-content: space-between !important; gap: 6px !important; color: #c4d3e2 !important; }
        .pt-fullpage button.pt-hud-tile-btn.on.DialogButton,
        .pt-fullpage button.pt-hud-tile-btn.on.DialogButton:enabled:active:hover { background: linear-gradient(180deg, rgba(42, 167, 140, 0.17), rgba(12, 34, 34, 0.36)) !important; border-color: rgba(123, 220, 197, 0.4) !important; color: #eff9f6 !important; }
        .pt-fullpage button.pt-hud-tile-btn.DialogButton:is(:hover, .gpfocus, :focus-visible) { background: rgba(20, 33, 46, 0.95) !important; border-color: rgba(123, 220, 197, 0.92) !important; box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.52) !important; }
        .pt-fullpage button.pt-hud-tile-btn.on.DialogButton:is(:hover, .gpfocus, :focus-visible) { background: linear-gradient(180deg, rgba(42, 167, 140, 0.28), rgba(16, 46, 44, 0.52)) !important; border-color: rgba(123, 220, 197, 0.96) !important; box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.55) !important; }
        .pt-fullpage .pt-hud-tile-left { display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; }
        .pt-fullpage .pt-hud-tile-name { font-size: 9.2px; font-weight: 700; color: inherit; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .pt-fullpage .pt-hud-tile-right { display: inline-flex; align-items: center; gap: 5px; flex-shrink: 0; }
        .pt-fullpage .pt-hud-order-badge { min-width: 19px; height: 16px; padding: 0 4px; border-radius: 4.5px; background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(255, 255, 255, 0.1); font-size: 7.8px; font-weight: 800; color: #8da2b7; display: inline-flex; align-items: center; justify-content: center; font-family: ui-monospace, SFMono-Regular, monospace; flex-shrink: 0; }
        .pt-fullpage .pt-hud-order-badge.on { background: rgba(123, 220, 197, 0.2); border-color: rgba(123, 220, 197, 0.5); color: #9df0dc; }
        .pt-fullpage .pt-hud-live-val { font-size: 8.2px; font-weight: 700; color: #d6e4f2; font-family: ui-monospace, SFMono-Regular, monospace; }
        .pt-fullpage .pt-hud-rate-pill { font-size: 7.4px; font-weight: 700; padding: 1px 4.5px; border-radius: 99px; background: rgba(123, 220, 197, 0.13); border: 1px solid rgba(123, 220, 197, 0.28); color: #9df0dc; font-family: ui-monospace, SFMono-Regular, monospace; }
        .pt-fullpage .pt-hud-param-tile { padding: 7px 9px; border-radius: 9px; background: rgba(7, 12, 18, 0.6); border: 1px solid rgba(255, 255, 255, 0.08); display: flex; flex-direction: column; justify-content: space-between; gap: 5px; min-width: 0; box-sizing: border-box; }
        .pt-fullpage .pt-hud-param-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
        .pt-fullpage .pt-hud-param-label { font-size: 9.2px; font-weight: 700; color: #e4eef7; }
        .pt-fullpage .pt-hud-conf-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 9px; border-radius: 9px; background: rgba(7, 12, 18, 0.6); border: 1px solid rgba(255, 255, 255, 0.08); }
        .pt-fullpage .pt-hud-conf-pre { margin: 4px 0 0; padding: 7px 9px; border-radius: 8px; background: rgba(4, 7, 11, 0.84); border: 1px solid rgba(255, 255, 255, 0.08); color: #a9decb; font-size: 8px; line-height: 1.4; font-family: ui-monospace, SFMono-Regular, monospace; max-height: 150px; overflow: auto; white-space: pre-wrap; word-break: break-all; }
        @media (max-width: 720px) {
          .pt-fullpage .pt-hud-grid-row.cols-3 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .pt-fullpage .pt-hud-grid-row.cols-2 { grid-template-columns: minmax(0, 1fr); }
        }
      `}</style>

      {error && <div className="pt-upd-error" role="alert">{error}</div>}
      {toast && !error && (
        <div className="pt-hud-toast" role="status">
          <span>{toast}</span>
          <span className={`pt-v3-tag${draft.enabled ? " mint" : ""}`}>
            {draft.enabled ? t("hud.stateActive") : t("hud.stateStock")}
          </span>
        </div>
      )}

      {/* Unified Pinned Stage Card: Level Tabs + Actions + Authentic MangoApp Preview + Active Order Strip */}
      <section className="pt-hud-stage-card" aria-label={t("hud.entryTitle")}>
        <Focusable className="pt-hud-stage-bar" flow-children="row">
          <div className="pt-hud-bar-group">
            <Focusable className="pt-v3-seg" flow-children="row">
              {HUD_PRESET_LEVELS.map((lvl) => {
                const active = level === lvl;
                const edited = isPresetLevelCustomized(
                  draft.presets[lvl],
                  stockPresets ? stockPresets[lvl] : null,
                );
                return (
                  <Focusable key={lvl}>
                    <DialogButton
                      className={`pt-compact-button${active ? " on" : ""}`}
                      data-hud-level={lvl}
                      aria-pressed={active}
                      onClick={() => {
                        setMarkedField(null);
                        setLevel(lvl);
                        setSelectedField(draft.presets[lvl].fields[0] ?? "");
                      }}
                    >
                      {t("hud.levelTab", { level: lvl })}
                      {edited ? " ·" : ""}
                    </DialogButton>
                  </Focusable>
                );
              })}
            </Focusable>
            <span className={`pt-v3-tag${levelCustomized ? " mint" : ""}`}>
              {levelCustomized ? t("hud.tagCustom") : t("hud.tagStock")}
            </span>
          </div>

          <Focusable className="pt-hud-bar-group" flow-children="row">
            <span className={`pt-v3-tag${draft.enabled ? " mint" : ""}`}>
              {draft.enabled ? t("hud.stateActive") : t("hud.stateStock")}
            </span>
            <Focusable>
              <DialogButton
                className="pt-v3-switch-btn"
                data-hud-master-toggle="1"
                aria-label={t("hud.entryTitle")}
                aria-pressed={draft.enabled}
                disabled={saving}
                onClick={() => void handleToggleMaster()}
              >
                <span className={`pt-mini-toggle${draft.enabled ? " on" : ""}`}>
                  <i />
                </span>
              </DialogButton>
            </Focusable>
            {levelCustomized && stockPresets && (
              <Focusable>
                <DialogButton
                  className="pt-compact-button"
                  data-hud-reset-level="1"
                  disabled={saving}
                  onClick={handleResetCurrentLevel}
                >
                  {t("hud.resetLevelBtn")}
                </DialogButton>
              </Focusable>
            )}
            <Focusable>
              <DialogButton
                className="pt-compact-button"
                data-hud-reset="1"
                disabled={saving}
                onClick={() => void handleResetAll()}
              >
                {t("hud.resetAllBtn")}
              </DialogButton>
            </Focusable>
            <Focusable>
              <DialogButton
                className={`pt-compact-button${dirty ? " pt-upd-primary" : ""}`}
                data-hud-apply="1"
                disabled={saving}
                onClick={() => void handleApply()}
              >
                {saving ? t("hud.applyingBtn") : t("hud.applyBtn")}
              </DialogButton>
            </Focusable>
          </Focusable>
        </Focusable>

        <div className="pt-hud-viewport" data-hud-viewport="1">
          {preview.blocks.length === 0 ? (
            <div className="pt-hud-stage-empty">
              {t("hud.stageEmptyHint", { level })}
            </div>
          ) : preview.fpsOnly ? (
            <div
              className="pt-hud-sim-overlay horizontal"
              style={{
                ...anchorStyle[spec.position],
                background: `rgba(2, 2, 2, ${spec.background_alpha})`,
                padding: "3px 8px",
                borderRadius: spec.compact ? 3 : 6,
                fontSize: `${(11.2 * spec.font_scale).toFixed(1)}px`,
              }}
            >
              <span style={{ fontWeight: 800, color: "#39f900" }}>
                {preview.blocks[0].values[0]}
              </span>
            </div>
          ) : (
            <div
              className={`pt-hud-sim-overlay ${spec.orientation}`}
              style={{
                ...anchorStyle[spec.position],
                background: `rgba(2, 2, 2, ${spec.background_alpha})`,
                padding: spec.compact ? "3px 8px" : "6px 11px",
                borderRadius: spec.compact ? 3 : 7,
                fontSize: `${(9.6 * spec.font_scale).toFixed(1)}px`,
              }}
            >
              {spec.orientation === "horizontal"
                ? preview.blocks.map((blk, bIdx) => (
                    <span key={blk.key} className="pt-hud-sim-item">
                      {bIdx > 0 && <span className="pt-hud-sim-sep" aria-hidden="true" />}
                      {blk.tag && (
                        <span
                          className="pt-hud-sim-tag"
                          style={{ color: blk.isPt ? "#f5f9fc" : blk.color }}
                        >
                          {blk.tag}
                        </span>
                      )}
                      {blk.isGraph ? (
                        <MiniPlotSvg histogram={preview.histogram} tall={Boolean(blk.graphTitle)} />
                      ) : (
                        <span className="pt-hud-sim-val">{blk.values.join(" ")}</span>
                      )}
                    </span>
                  ))
                : preview.blocks.map((blk) =>
                    blk.isGraph ? (
                      <div
                        key={blk.key}
                        style={{
                          gridColumn: "1 / -1",
                          paddingTop: 2,
                          display: "flex",
                          flexDirection: "column",
                          gap: 2,
                        }}
                      >
                        {blk.graphTitle && (
                          <span
                            style={{
                              fontSize: "0.78em",
                              fontWeight: 800,
                              color: blk.color,
                            }}
                          >
                            {blk.graphTitle}
                          </span>
                        )}
                        <MiniPlotSvg
                          wide
                          histogram={preview.histogram}
                          tall={Boolean(blk.graphTitle)}
                        />
                      </div>
                    ) : (
                      <div key={blk.key} style={{ display: "contents" }}>
                        <span className="pt-hud-sim-tag" style={{ color: blk.color }}>
                          {blk.tag}
                        </span>
                        <span className="pt-hud-sim-val">{blk.values.join("  ")}</span>
                      </div>
                    ),
                  )}
            </div>
          )}

          {preview.overflowHorizontal && (
            <div className="pt-hud-warn" role="alert">
              {t("hud.overflowWarn")}
            </div>
          )}
        </div>

        {/* Active Order Capsule Strip: Row 1 pure capsules (zero D-pad hijacking) + Row 2 contextual toolbar */}
        {preview.segments.length > 0 && (() => {
          const activeMarked = markedField && spec.fields.includes(markedField) ? markedField : null;
          const markedAtoms = activeMarked ? splitFieldAtoms(activeMarked) : [];
          return (
            <Focusable
              className="pt-hud-track-panel"
              flow-children="column"
              onCancel={
                activeMarked
                  ? (ev: { preventDefault: () => void; stopPropagation: () => void }) => {
                      ev.preventDefault();
                      ev.stopPropagation();
                      setMarkedField(null);
                    }
                  : undefined
              }
            >
              <Focusable className="pt-hud-track-list" flow-children="row">
                {preview.segments.map((seg, idx) => {
                  const isMarked = activeMarked === seg.id;
                  const isSelected = activeSelected === seg.id;
                  const isMerged = seg.atoms.length >= 2;
                  const isMergeTarget =
                    Boolean(activeMarked) &&
                    !isMarked &&
                    seg.group === "pt" &&
                    markedAtoms.length + seg.atoms.length <= MAX_ATOMS_PER_GROUP;
                  const segCanMergeRight = canMergeWithNextPt(spec.fields, seg.id, catalog);

                  return (
                    <div
                      key={seg.id}
                      style={{ display: "inline-flex" }}
                      draggable={true}
                      onDragStart={() => {
                        dragSourceRef.current = seg.id;
                      }}
                      onDragOver={(ev) => ev.preventDefault()}
                      onDrop={() => {
                        const srcId = dragSourceRef.current;
                        dragSourceRef.current = null;
                        if (srcId && srcId !== seg.id) {
                          setMarkedField(null);
                          setDraft((prev) => {
                            if (!prev) return prev;
                            const { config: next, selectedToken } = mergeOrReorderPresetField(
                              prev,
                              level,
                              srcId,
                              seg.id,
                              catalog,
                            );
                            setSelectedField(selectedToken);
                            return next;
                          });
                        }
                      }}
                    >
                      <Focusable
                        onSecondaryButton={() => removeActiveField(seg.id)}
                        onSecondaryActionDescription={t("hud.removeField")}
                        onOptionsButton={
                          seg.group === "pt"
                            ? () => {
                                if (segCanMergeRight) handleMergeSelectedWithNext(seg.id);
                                else if (isMerged) handleSplitSelectedGroup(seg.id);
                              }
                            : undefined
                        }
                        onOptionsActionDescription={
                          seg.group === "pt"
                            ? segCanMergeRight
                              ? t("hud.mergeRight")
                              : isMerged
                                ? t("hud.splitGroup")
                                : undefined
                            : undefined
                        }
                        onButtonDown={(ev: { detail?: { button?: number }; preventDefault?: () => void; stopPropagation?: () => void }) => {
                          const btn = ev?.detail?.button;
                          const l1 = GamepadButton.BUMPER_LEFT ?? 5;
                          const r1 = GamepadButton.BUMPER_RIGHT ?? 6;
                          if (btn === l1) {
                            ev.preventDefault?.();
                            ev.stopPropagation?.();
                            shiftField(seg.id, -1);
                          } else if (btn === r1) {
                            ev.preventDefault?.();
                            ev.stopPropagation?.();
                            shiftField(seg.id, 1);
                          }
                        }}
                      >
                        <DialogButton
                          className={`pt-hud-capsule${seg.group === "pt" ? " pt-src" : ""}${isMerged ? " pt-merged" : ""}${isSelected ? " selected" : ""}${isMarked ? " marked" : ""}${isMergeTarget ? " merge-target" : ""}`}
                          data-hud-track-chip={seg.id}
                          onGamepadFocus={() => setSelectedField(seg.id)}
                          onClick={() => {
                            setSelectedField(seg.id);
                            if (activeMarked) {
                              if (activeMarked === seg.id) {
                                setMarkedField(null);
                                return;
                              }
                              if (isMergeTarget) {
                                setMarkedField(null);
                                setDraft((prev) => {
                                  if (!prev) return prev;
                                  const { config: next, selectedToken } = mergeOrReorderPresetField(
                                    prev,
                                    level,
                                    seg.id,
                                    activeMarked,
                                    catalog,
                                  );
                                  setSelectedField(selectedToken);
                                  focusTrackChip(selectedToken);
                                  return next;
                                });
                                return;
                              }
                              setMarkedField(
                                seg.group === "pt" && seg.atoms.length < MAX_ATOMS_PER_GROUP
                                  ? seg.id
                                  : null,
                              );
                              return;
                            }
                            if (seg.group === "pt" && seg.atoms.length < MAX_ATOMS_PER_GROUP) {
                              setMarkedField(seg.id);
                            } else {
                              const moveBtn = rootRef.current?.querySelector<HTMLElement>(
                                'button[data-hud-move="left"]:not([disabled]), button[data-hud-move="right"]:not([disabled]), button[data-hud-remove="1"]',
                              );
                              if (moveBtn) {
                                try {
                                  moveBtn.focus({ preventScroll: true });
                                } catch {
                                  moveBtn.focus();
                                }
                              }
                            }
                          }}
                        >
                          <span style={{ opacity: 0.62, fontFamily: "ui-monospace, monospace" }}>
                            {isMarked ? "●" : `#${idx + 1}`}
                          </span>
                          <span style={{ fontWeight: 700 }}>{formatTokenLabel(seg.id)}</span>
                          {isMergeTarget && <span className="pt-hud-merge-cue">{"/+"}</span>}
                        </DialogButton>
                      </Focusable>
                    </div>
                  );
                })}
              </Focusable>

              <div className="pt-hud-track-toolbar">
                <div className={`pt-hud-track-hint${activeMarked ? " marked" : ""}`}>
                  {activeMarked
                    ? t("hud.grabbedHint", { name: formatTokenLabel(activeMarked) })
                    : activeSelected
                      ? t("hud.trackHint", { name: formatTokenLabel(activeSelected) })
                      : ""}
                </div>

                {activeSelected && (
                  <Focusable className="pt-hud-bar-group" flow-children="row" style={{ flexShrink: 0 }}>
                    {canMergeSelected && (
                      <Focusable>
                        <DialogButton
                          className="pt-compact-button"
                          data-hud-merge="1"
                          onClick={() => handleMergeSelectedWithNext(activeSelected)}
                        >
                          {t("hud.mergeRight")}
                        </DialogButton>
                      </Focusable>
                    )}
                    {selectedAtoms.length >= 2 && (
                      <Focusable>
                        <DialogButton
                          className="pt-compact-button"
                          data-hud-split="1"
                          onClick={() => handleSplitSelectedGroup(activeSelected)}
                        >
                          {t("hud.splitGroup")}
                        </DialogButton>
                      </Focusable>
                    )}
                    <Focusable>
                      <DialogButton
                        className="pt-compact-button"
                        data-hud-move="left"
                        aria-label={t("hud.moveLeft")}
                        disabled={spec.fields.indexOf(activeSelected) <= 0}
                        onClick={() => shiftField(activeSelected, -1)}
                      >
                        {"L1 ◀"}
                      </DialogButton>
                    </Focusable>
                    <Focusable>
                      <DialogButton
                        className="pt-compact-button"
                        data-hud-move="right"
                        aria-label={t("hud.moveRight")}
                        disabled={spec.fields.indexOf(activeSelected) >= spec.fields.length - 1}
                        onClick={() => shiftField(activeSelected, 1)}
                      >
                        {"▶ R1"}
                      </DialogButton>
                    </Focusable>
                    <Focusable>
                      <DialogButton
                        className="pt-compact-button"
                        data-hud-remove="1"
                        aria-label={t("hud.removeField")}
                        onClick={() => removeActiveField(activeSelected)}
                      >
                        {"✕"}
                      </DialogButton>
                    </Focusable>
                  </Focusable>
                )}
              </div>
            </Focusable>
          );
        })()}
      </section>

      {/* Keyboard-Buddy-Style Zone Dock Switcher */}
      <div className="pt-hud-dockbar">
        <Focusable className="pt-v3-seg" flow-children="row">
          {(
            [
              { id: "pt", label: t("hud.zonePt"), count: activePtCount },
              { id: "native", label: t("hud.zoneNative"), count: activeNativeCount },
              { id: "params", label: t("hud.zoneParams"), count: null },
            ] as const
          ).map((z) => {
            const active = zone === z.id;
            return (
              <Focusable key={z.id}>
                <DialogButton
                  className={`pt-compact-button${active ? " on" : ""}`}
                  data-hud-zone={z.id}
                  aria-pressed={active}
                  onClick={() => setZone(z.id)}
                >
                  <span>{z.label}</span>
                  {z.count !== null && <span className="pt-hud-zone-count">{z.count}</span>}
                </DialogButton>
              </Focusable>
            );
          })}
        </Focusable>
      </div>

      {/* Sub-Zone Pane: Zero off-screen scrolling */}
      {zone === "pt" && (
        <ChunkedGrid cols={3} items={ptCatalog.map((item) => renderFieldTile(item, true))} />
      )}

      {zone === "native" && (
        <ChunkedGrid cols={3} items={nativeCatalog.map((item) => renderFieldTile(item, false))} />
      )}

      {zone === "params" && (
        <>
          <ChunkedGrid cols={2} items={paramTiles} />
          <div className="pt-hud-conf-bar">
            <div style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
              <span className="pt-hud-param-label">{t("hud.paramConfFile")}</span>
              <span className="pt-v3-tag">
                {status?.meta.managed_on_disk ? t("hud.stateActive") : t("hud.stateStock")}
              </span>
            </div>
            <Focusable>
              <DialogButton
                className="pt-compact-button"
                data-hud-toggle-conf="1"
                onClick={() => setShowRawConf((v) => !v)}
              >
                {showRawConf ? t("hud.confPreviewHide") : t("hud.confPreviewToggle")}
              </DialogButton>
            </Focusable>
          </div>
          {showRawConf && status?.compiled_conf && (
            <pre className="pt-hud-conf-pre">{status.compiled_conf}</pre>
          )}
        </>
      )}
    </div>
  );
}
