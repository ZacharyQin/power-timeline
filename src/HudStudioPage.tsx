import { DialogButton, Focusable, NavEntryPositionPreferences } from "@decky/ui";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FaChevronRight, FaSlidersH } from "react-icons/fa";
import { getMangoHudStudio, resetMangoHudStudio, setMangoHudStudio } from "./backend";
import { PageQueryStatus } from "./FullPage";
import { useTelemetry } from "./effectRuntime";
import {
  applyPresetTemplate,
  cloneStudioConfig,
  computePresetPreviewLayout,
  hasSessionRestartParamDiff,
  HUD_PRESET_LEVELS,
  isStudioConfigDirty,
  movePresetField,
  reorderPresetFieldToTarget,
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
  MangoHudStudioConfig,
  MangoHudStudioStatus,
} from "./types";
import { updateView, useView } from "./viewState";

const POSITIONS: readonly HudPosition[] = [
  "top-left",
  "top-center",
  "top-right",
  "bottom-left",
  "bottom-right",
];

const SAMPLING_OPTIONS: readonly HudSamplingMs[] = [250, 500, 1000, 2000];
const ALPHA_STEPS: readonly number[] = [0.0, 0.25, 0.45, 0.65, 0.85];
const SCALE_STEPS: readonly number[] = [0.85, 0.95, 1.0, 1.08, 1.15];

function fieldNameKey(id: string): MessageKey {
  return `hud.field.${id}.name` as MessageKey;
}

function fieldHintKey(id: string): MessageKey {
  return `hud.field.${id}.hint` as MessageKey;
}

function templateNameKey(id: string): MessageKey {
  return `hud.tpl.${id}` as MessageKey;
}

function positionLabelKey(pos: HudPosition): MessageKey {
  return `hud.pos.${pos}` as MessageKey;
}

function formatRefreshLabel(ms: number): string {
  if (ms <= 0) return t("hud.refreshFrame");
  if (ms < 1000) return t("hud.refreshMs", { ms });
  return t("hud.refreshSec", { sec: Math.round(ms / 1000) });
}

function ChunkedTwoColGrid({ items }: { items: ReactNode[] }) {
  const rows = Array.from({ length: Math.ceil(items.length / 2) }, (_, r) =>
    items.slice(r * 2, r * 2 + 2),
  );
  return (
    <Focusable
      className="pt-hud-field-grid"
      flow-children="column"
      navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
    >
      {rows.map((row, idx) => (
        <Focusable
          key={idx}
          className="pt-hud-field-row"
          flow-children="row"
          navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
        >
          {row}
        </Focusable>
      ))}
    </Focusable>
  );
}

export function HudStudioSettingsCard({ visible }: { visible: boolean }) {
  useLocale();
  const view = useView();
  const [status, setStatus] = useState<MangoHudStudioStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    void getMangoHudStudio()
      .then((res) => {
        if (alive) setStatus(res);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [visible]);

  const enabled = Boolean(status?.config.enabled);
  const activeSlots = status?.meta.active_shm_slots ?? 0;

  const toggleMaster = async () => {
    if (!status || busy) return;
    setBusy(true);
    try {
      const next = cloneStudioConfig(status.config);
      next.enabled = !next.enabled;
      const updated = await setMangoHudStudio(next);
      setStatus(updated);
    } catch {
      // Keep previous status on transient RPC failure
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="pt-v3-card"
      data-settings-hud-studio="1"
      aria-label={t("hud.entryTitle")}
    >
      <div className="pt-v3-head">
        <span className="pt-v3-title" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <FaSlidersH size={11} style={{ color: "#7bdcc5" }} aria-hidden="true" />
          <span>{t("hud.entryTitle")}</span>
        </span>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <span className={`pt-v3-tag${enabled ? " mint" : ""}`}>
            {enabled ? t("hud.stateActive", { slots: activeSlots }) : t("hud.stateStock")}
          </span>
          {status && (
            <Focusable>
              <DialogButton
                className="pt-v3-switch-btn"
                aria-label={t("hud.entryTitle")}
                aria-pressed={enabled}
                disabled={busy}
                onClick={() => void toggleMaster()}
              >
                <span className={`pt-mini-toggle${enabled ? " on" : ""}`}>
                  <i />
                </span>
              </DialogButton>
            </Focusable>
          )}
        </div>
      </div>
      <div className="pt-upd-desc" style={{ marginBottom: 6 }}>
        {t("hud.entryDesc")}
      </div>
      <Focusable preferredFocus={view.focus === "hud-studio-open"}>
        <DialogButton
          className="pt-v3-lic-btn"
          data-open-hud-studio="1"
          onGamepadFocus={() => {
            if (view.focus !== "hud-studio-open") updateView({ focus: "hud-studio-open" });
          }}
          onClick={() => updateView({ page: "hud_studio", focus: "content" })}
        >
          <span style={{ fontSize: 9.5, fontWeight: 700, color: "#eaf6f2" }}>
            {t("hud.entryOpen")}
          </span>
          <FaChevronRight size={10} style={{ color: "#7bdcc5" }} aria-hidden="true" />
        </DialogButton>
      </Focusable>
    </section>
  );
}

export function HudStudioPage({ visible }: { visible: boolean }) {
  useLocale();
  const telemetry = useTelemetry(powerApp, visible);
  const [status, setStatus] = useState<MangoHudStudioStatus | null>(null);
  const [draft, setDraft] = useState<MangoHudStudioConfig | null>(null);
  const [level, setLevel] = useState<HudPresetLevel>("2");
  const [selectedField, setSelectedField] = useState<string>("");
  const [grabbedField, setGrabbedField] = useState<string | null>(null);
  const [dragSourceId, setDragSourceId] = useState<string | null>(null);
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
      setDraft(cloneStudioConfig(res.config));
      const initialFields = res.config.presets["2"]?.fields ?? [];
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

  // Overlay live 1s snapshot power/battery numbers onto backend preview values for real-time stage feedback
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
    const now = new Date();
    merged.time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    return merged;
  }, [status?.live_values, telemetry.snapshot?.sample]);

  const spec = draft?.presets[level] ?? null;
  const catalog = status?.catalog ?? [];
  const templates = status?.templates ?? [];

  const preview = useMemo(() => {
    if (!spec) return null;
    return computePresetPreviewLayout(spec, catalog, liveValues);
  }, [spec, catalog, liveValues]);

  const dirty = useMemo(
    () => isStudioConfigDirty(draft, status?.config ?? null),
    [draft, status?.config],
  );

  const focusTrackChip = useCallback((fieldId: string) => {
    window.requestAnimationFrame(() => {
      const btn = rootRef.current?.querySelector<HTMLElement>(
        `button[data-hud-track-chip="${fieldId}"]`,
      );
      if (btn) {
        try {
          btn.focus({ preventScroll: true });
        } catch {
          btn.focus();
        }
      }
    });
  }, []);

  const shiftField = useCallback(
    (fieldId: string, delta: -1 | 1) => {
      setDraft((prev) => (prev ? movePresetField(prev, level, fieldId, delta) : prev));
      setSelectedField(fieldId);
      focusTrackChip(fieldId);
    },
    [level, focusTrackChip],
  );

  const removeActiveField = useCallback(
    (fieldId: string) => {
      setGrabbedField((g) => (g === fieldId ? null : g));
      setDraft((prev) => {
        if (!prev) return prev;
        const next = togglePresetField(prev, level, fieldId);
        const rem = next.presets[level].fields;
        setSelectedField(rem[0] ?? "");
        return next;
      });
    },
    [level],
  );

  const handleApply = async () => {
    if (!draft || saving) return;
    setSaving(true);
    setError(null);
    const restartChanged = hasSessionRestartParamDiff(draft, status?.config ?? null);
    try {
      const toApply = cloneStudioConfig(draft);
      toApply.enabled = true;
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
    setGrabbedField(null);
    try {
      const res = await resetMangoHudStudio();
      setStatus(res);
      setDraft(cloneStudioConfig(res.config));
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
  const activeFieldIndex = new Map(spec.fields.map((id, idx) => [id, idx + 1]));
  const activeSelected = spec.fields.includes(selectedField) ? selectedField : (spec.fields[0] ?? "");

  const renderCatalogCard = (item: HudCatalogField) => {
    const orderNum = activeFieldIndex.get(item.id);
    const checked = orderNum !== undefined;
    const isPt = item.group === "pt";
    const effectiveRefresh = item.refresh_ms === 500 ? spec.sampling_ms : item.refresh_ms;
    return (
      <Focusable key={item.id} style={{ flex: "1 1 0", minWidth: 0 }}>
        <DialogButton
          className={`pt-hud-catalog-btn${checked ? " on" : ""}${isPt ? " pt-accent" : ""}`}
          data-hud-field={item.id}
          aria-pressed={checked}
          onClick={() => {
            setDraft((prev) => (prev ? togglePresetField(prev, level, item.id) : prev));
            setSelectedField(item.id);
          }}
        >
          <div className="pt-hud-cat-top">
            <div className="pt-hud-cat-title-wrap">
              <span className={`pt-hud-order-badge${checked ? " on" : ""}`}>
                {checked ? `#${orderNum}` : "+"}
              </span>
              <span className="pt-hud-cat-name">{t(fieldNameKey(item.id))}</span>
              <span className="pt-hud-short-tag">{item.short_tag}</span>
            </div>
            <div className="pt-hud-cat-badges">
              <span className="pt-hud-live-sample">{liveValues[item.id] ?? item.sample_preview}</span>
              <span className={`pt-hud-rate-pill${isPt ? " cyan" : ""}`}>
                {formatRefreshLabel(effectiveRefresh)}
              </span>
            </div>
          </div>
          <div className="pt-hud-cat-hint">{t(fieldHintKey(item.id))}</div>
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

  return (
    <div ref={rootRef} className="pt-hud-studio" data-hud-studio-page="1">
      <style>{`
        .pt-fullpage .pt-hud-studio { display: flex; flex-direction: column; gap: 10px; width: 100%; max-width: 1260px; margin-inline: auto; min-width: 0; padding-bottom: 18px; }
        .pt-fullpage .pt-hud-topbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; padding: 8px 10px; border-radius: 10px; background: rgba(7, 12, 18, 0.62); border: 1px solid rgba(255, 255, 255, 0.085); }
        .pt-fullpage .pt-hud-tabs, .pt-fullpage .pt-hud-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        .pt-fullpage .pt-hud-toast { padding: 6px 10px; border-radius: 8px; background: rgba(42, 167, 140, 0.14); border: 1px solid rgba(123, 220, 197, 0.38); font-size: 8.8px; color: #dffaf2; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .pt-fullpage .pt-hud-stage-card { padding: 10px 12px; border-radius: 11px; background: rgba(7, 11, 16, 0.72); border: 1px solid rgba(255, 255, 255, 0.09); display: flex; flex-direction: column; gap: 8px; }
        .pt-fullpage .pt-hud-stage-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
        .pt-fullpage .pt-hud-viewport { position: relative; width: 100%; min-height: 126px; border-radius: 9px; overflow: hidden; background: radial-gradient(circle at 68% 36%, rgba(56, 189, 248, 0.13), transparent 56%), radial-gradient(circle at 24% 78%, rgba(123, 220, 197, 0.09), transparent 52%), linear-gradient(180deg, #0b111a 0%, #121b27 62%, #0d141d 100%); border: 1px solid rgba(255, 255, 255, 0.11); box-sizing: border-box; }
        .pt-fullpage .pt-hud-viewport::before { content: ""; position: absolute; inset: 0; background-image: linear-gradient(rgba(255, 255, 255, 0.025) 1px, transparent 1px), linear-gradient(90deg, rgba(255, 255, 255, 0.025) 1px, transparent 1px); background-size: 28px 28px; pointer-events: none; }
        .pt-fullpage .pt-hud-sim-overlay { position: absolute; max-width: calc(100% - 8px); border: 1px solid rgba(255, 255, 255, 0.14); backdrop-filter: blur(3px); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; box-sizing: border-box; z-index: 2; }
        .pt-fullpage .pt-hud-sim-overlay.horizontal { display: inline-flex; align-items: center; flex-wrap: nowrap; gap: 9px; overflow-x: auto; white-space: nowrap; }
        .pt-fullpage .pt-hud-sim-overlay.vertical { display: grid; grid-template-columns: auto auto; column-gap: 12px; row-gap: 3px; align-items: center; }
        .pt-fullpage .pt-hud-sim-item { display: inline-flex; align-items: baseline; gap: 4px; }
        .pt-fullpage .pt-hud-sim-tag { font-weight: 800; color: #f2b179; letter-spacing: 0.02em; }
        .pt-fullpage .pt-hud-sim-tag.pt { color: #7bdcc5; }
        .pt-fullpage .pt-hud-sim-val { font-weight: 700; color: #f5f9fc; }
        .pt-fullpage .pt-hud-stage-empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; padding: 14px; text-align: center; font-size: 9.2px; color: #9ab0c5; z-index: 2; }
        .pt-fullpage .pt-hud-warn { padding: 5px 9px; border-radius: 7px; background: rgba(245, 194, 107, 0.12); border: 1px solid rgba(245, 194, 107, 0.38); color: #fbd997; font-size: 8.6px; line-height: 1.35; }
        .pt-fullpage .pt-hud-track-box { display: flex; flex-direction: column; gap: 7px; padding: 9px 11px; border-radius: 10px; background: rgba(7, 12, 18, 0.56); border: 1px solid rgba(255, 255, 255, 0.08); }
        .pt-fullpage .pt-hud-track-list { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
        .pt-fullpage button.pt-hud-capsule.DialogButton,
        .pt-fullpage button.pt-hud-capsule.DialogButton:enabled:active:hover { width: auto !important; min-width: 0 !important; min-height: 0 !important; padding: 5px 9px !important; border-radius: 8px !important; background: rgba(16, 25, 36, 0.88) !important; border: 1px solid rgba(255, 255, 255, 0.12) !important; color: #e6f0f8 !important; display: inline-flex !important; align-items: center !important; gap: 5px !important; font-size: 8.8px !important; line-height: 1.2 !important; }
        .pt-fullpage button.pt-hud-capsule.pt-src.DialogButton { border-color: rgba(123, 220, 197, 0.35) !important; background: rgba(19, 43, 44, 0.72) !important; }
        .pt-fullpage button.pt-hud-capsule.selected.DialogButton { border-color: rgba(123, 220, 197, 0.72) !important; }
        .pt-fullpage button.pt-hud-capsule.grabbed.DialogButton,
        .pt-fullpage button.pt-hud-capsule.grabbed.DialogButton:is(:hover, .gpfocus, :focus-visible) { background: rgba(245, 194, 107, 0.24) !important; border-color: #f5c26b !important; color: #fff6e5 !important; box-shadow: 0 0 0 1.5px rgba(245, 194, 107, 0.65) !important; }
        .pt-fullpage button.pt-hud-capsule.DialogButton:is(:hover, .gpfocus, :focus-visible) { background: rgba(28, 44, 60, 0.96) !important; border-color: rgba(123, 220, 197, 0.92) !important; box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.52) !important; }
        .pt-fullpage .pt-hud-field-grid { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
        .pt-fullpage .pt-hud-field-row { display: flex; gap: 7px; min-width: 0; }
        .pt-fullpage button.pt-hud-catalog-btn.DialogButton,
        .pt-fullpage button.pt-hud-catalog-btn.DialogButton:enabled:active:hover { width: 100% !important; height: 100% !important; min-height: 0 !important; box-sizing: border-box !important; padding: 8px 10px !important; border-radius: 9px !important; background: rgba(7, 12, 18, 0.55) !important; border: 1px solid rgba(255, 255, 255, 0.08) !important; display: flex !important; flex-direction: column !important; align-items: stretch !important; justify-content: space-between !important; gap: 5px !important; text-align: left !important; color: #c4d3e2 !important; }
        .pt-fullpage button.pt-hud-catalog-btn.on.DialogButton,
        .pt-fullpage button.pt-hud-catalog-btn.on.DialogButton:enabled:active:hover { background: linear-gradient(180deg, rgba(42, 167, 140, 0.16), rgba(12, 34, 34, 0.34)) !important; border-color: rgba(123, 220, 197, 0.38) !important; color: #eef8f5 !important; }
        .pt-fullpage button.pt-hud-catalog-btn.DialogButton:is(:hover, .gpfocus, :focus-visible) { background: rgba(20, 33, 46, 0.94) !important; border-color: rgba(123, 220, 197, 0.92) !important; box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.52) !important; }
        .pt-fullpage button.pt-hud-catalog-btn.on.DialogButton:is(:hover, .gpfocus, :focus-visible) { background: linear-gradient(180deg, rgba(42, 167, 140, 0.28), rgba(16, 46, 44, 0.52)) !important; border-color: rgba(123, 220, 197, 0.96) !important; box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.55) !important; }
        .pt-fullpage .pt-hud-cat-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
        .pt-fullpage .pt-hud-cat-title-wrap { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
        .pt-fullpage .pt-hud-order-badge { min-width: 20px; height: 18px; padding: 0 5px; border-radius: 5px; background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(255, 255, 255, 0.1); font-size: 8.2px; font-weight: 800; color: #8da2b7; display: inline-flex; align-items: center; justify-content: center; font-family: ui-monospace, SFMono-Regular, monospace; }
        .pt-fullpage .pt-hud-order-badge.on { background: rgba(123, 220, 197, 0.2); border-color: rgba(123, 220, 197, 0.5); color: #9df0dc; }
        .pt-fullpage .pt-hud-cat-name { font-size: 9.4px; font-weight: 700; color: inherit; }
        .pt-fullpage .pt-hud-short-tag { font-size: 7.8px; font-weight: 750; padding: 1px 5px; border-radius: 4px; background: rgba(255, 255, 255, 0.055); color: #95abc0; font-family: ui-monospace, SFMono-Regular, monospace; }
        .pt-fullpage .pt-hud-cat-badges { display: inline-flex; align-items: center; gap: 5px; }
        .pt-fullpage .pt-hud-live-sample { font-size: 8.2px; font-weight: 700; color: #dbe8f4; font-family: ui-monospace, SFMono-Regular, monospace; }
        .pt-fullpage .pt-hud-rate-pill { font-size: 7.6px; font-weight: 700; padding: 1px 5px; border-radius: 99px; background: rgba(242, 177, 121, 0.13); border: 1px solid rgba(242, 177, 121, 0.28); color: #f4c694; font-family: ui-monospace, SFMono-Regular, monospace; }
        .pt-fullpage .pt-hud-rate-pill.cyan { background: rgba(123, 220, 197, 0.13); border-color: rgba(123, 220, 197, 0.3); color: #9df0dc; }
        .pt-fullpage .pt-hud-cat-hint { font-size: 8.2px; line-height: 1.36; color: var(--pt-muted); }
        .pt-fullpage .pt-hud-param-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; padding: 7px 0; border-bottom: 1px solid rgba(255, 255, 255, 0.06); }
        .pt-fullpage .pt-hud-param-row:last-child { border-bottom: none; padding-bottom: 0; }
        .pt-fullpage .pt-hud-param-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        .pt-fullpage .pt-hud-param-label { font-size: 9.2px; font-weight: 700; color: #e5eff8; }
        .pt-fullpage .pt-hud-conf-pre { margin: 6px 0 0; padding: 8px 10px; border-radius: 8px; background: rgba(4, 7, 11, 0.82); border: 1px solid rgba(255, 255, 255, 0.08); color: #a9decb; font-size: 8.2px; line-height: 1.42; font-family: ui-monospace, SFMono-Regular, monospace; max-height: 210px; overflow: auto; white-space: pre-wrap; word-break: break-all; }
        @media (max-width: 680px) {
          .pt-fullpage .pt-hud-field-row { flex-direction: column; }
        }
      `}</style>

      {/* Top Level Bar & Apply / Reset Actions */}
      <Focusable className="pt-hud-topbar" flow-children="row">
        <Focusable className="pt-hud-tabs pt-v3-seg" flow-children="row">
          {HUD_PRESET_LEVELS.map((lvl) => {
            const active = level === lvl;
            const isCustom = draft.presets[lvl].mode === "custom";
            return (
              <Focusable key={lvl}>
                <DialogButton
                  className={`pt-compact-button${active ? " on" : ""}`}
                  data-hud-level={lvl}
                  aria-pressed={active}
                  onClick={() => {
                    setGrabbedField(null);
                    setLevel(lvl);
                    const nextFirst = draft.presets[lvl].fields[0] ?? "";
                    setSelectedField(nextFirst);
                  }}
                >
                  {t("hud.levelTab", { level: lvl })}
                  {isCustom ? " ●" : ""}
                </DialogButton>
              </Focusable>
            );
          })}
        </Focusable>

        <Focusable className="pt-hud-actions" flow-children="row">
          <Focusable className="pt-v3-seg" flow-children="row">
            <Focusable>
              <DialogButton
                className={`pt-compact-button${spec.mode === "custom" ? " on" : ""}`}
                data-hud-mode="custom"
                aria-pressed={spec.mode === "custom"}
                onClick={() => setDraft((prev) => (prev ? updatePresetParam(prev, level, "mode", "custom") : prev))}
              >
                {t("hud.modeCustom")}
              </DialogButton>
            </Focusable>
            <Focusable>
              <DialogButton
                className={`pt-compact-button${spec.mode === "stock" ? " on" : ""}`}
                data-hud-mode="stock"
                aria-pressed={spec.mode === "stock"}
                onClick={() => {
                  setGrabbedField(null);
                  setDraft((prev) => (prev ? updatePresetParam(prev, level, "mode", "stock") : prev));
                }}
              >
                {t("hud.modeStock")}
              </DialogButton>
            </Focusable>
          </Focusable>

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
              className={`pt-compact-button${dirty || !draft.enabled ? " pt-upd-primary" : ""}`}
              data-hud-apply="1"
              disabled={saving}
              onClick={() => void handleApply()}
            >
              {saving ? t("hud.applyingBtn") : t("hud.applyBtn")}
            </DialogButton>
          </Focusable>
        </Focusable>
      </Focusable>

      {error && <div className="pt-upd-error" role="alert">{error}</div>}
      {toast && !error && (
        <div className="pt-hud-toast" role="status">
          <span>{toast}</span>
          <span className="pt-v3-tag mint">
            {draft.enabled
              ? t("hud.stateActive", { slots: status?.meta.active_shm_slots ?? preview.ptSlotCount })
              : t("hud.stateStock")}
          </span>
        </div>
      )}

      {/* 16:10 Live Simulated Overlay Stage */}
      <section className="pt-hud-stage-card" aria-label={t("hud.stageTitle")}>
        <div className="pt-hud-stage-head">
          <span className="pt-v3-title">{t("hud.stageTitle")}</span>
          <span className={`pt-v3-tag${preview.overflowHorizontal ? " amber" : " mint"}`}>
            {t("hud.slotBudget", {
              width: preview.estimatedWidthPx,
              slots: preview.ptSlotCount,
            })}
          </span>
        </div>

        <div className="pt-hud-viewport" data-hud-viewport="1">
          {spec.mode === "stock" ? (
            <div className="pt-hud-stage-empty">
              {t("hud.stageStockHint", { level })}
            </div>
          ) : preview.segments.length === 0 ? (
            <div className="pt-hud-stage-empty">
              {t("hud.stageEmptyHint", { level })}
            </div>
          ) : (
            <div
              className={`pt-hud-sim-overlay ${spec.orientation}`}
              style={{
                ...anchorStyle[spec.position],
                background: `rgba(8, 11, 16, ${spec.background_alpha})`,
                padding: spec.compact ? "3px 7px" : "7px 12px",
                borderRadius: spec.compact ? 4 : 8,
                fontSize: `${(10.2 * spec.font_scale).toFixed(1)}px`,
              }}
            >
              {spec.orientation === "horizontal"
                ? preview.segments.map((seg) => (
                    <span key={seg.id} className="pt-hud-sim-item">
                      {seg.showTag && (
                        <span className={`pt-hud-sim-tag${seg.group === "pt" ? " pt" : ""}`}>
                          {seg.tag}
                        </span>
                      )}
                      <span className="pt-hud-sim-val">{seg.value}</span>
                    </span>
                  ))
                : preview.segments.map((seg) => (
                    <div key={seg.id} style={{ display: "contents" }}>
                      <span className={`pt-hud-sim-tag${seg.group === "pt" ? " pt" : ""}`}>
                        {seg.showTag ? seg.tag : ""}
                      </span>
                      <span className="pt-hud-sim-val">{seg.value}</span>
                    </div>
                  ))}
            </div>
          )}
        </div>

        {preview.overflowHorizontal && (
          <div className="pt-hud-warn" role="alert">
            {t("hud.overflowWarn", { width: preview.estimatedWidthPx })}
          </div>
        )}

        {/* Quick Templates Bar */}
        <Focusable className="pt-hud-actions" flow-children="row">
          <span style={{ fontSize: 8.6, fontWeight: 700, color: "var(--pt-muted)", marginRight: 4 }}>
            {t("hud.templatesLabel")}
          </span>
          {templates.map((tpl) => (
            <Focusable key={tpl.id}>
              <DialogButton
                className="pt-compact-button"
                data-hud-template={tpl.id}
                onClick={() => {
                  setGrabbedField(null);
                  setDraft((prev) => (prev ? applyPresetTemplate(prev, level, tpl.spec) : prev));
                  setSelectedField(tpl.spec.fields[0] ?? "");
                }}
              >
                {t(templateNameKey(tpl.id))}
              </DialogButton>
            </Focusable>
          ))}
        </Focusable>
      </section>

      {/* Active Fields Reorder Track */}
      {spec.mode === "custom" && preview.segments.length > 0 && (
        <section className="pt-hud-track-box" aria-label={t("hud.trackTitle")}>
          <div className="pt-hud-stage-head">
            <span className="pt-v3-title">{t("hud.trackTitle")}</span>
            {activeSelected && (
              <Focusable className="pt-hud-actions" flow-children="row">
                <Focusable>
                  <DialogButton
                    className="pt-compact-button"
                    data-hud-move="left"
                    disabled={spec.fields.indexOf(activeSelected) <= 0}
                    onClick={() => shiftField(activeSelected, -1)}
                  >
                    {`◀ ${t("hud.moveLeft")}`}
                  </DialogButton>
                </Focusable>
                <Focusable>
                  <DialogButton
                    className="pt-compact-button"
                    data-hud-move="right"
                    disabled={spec.fields.indexOf(activeSelected) >= spec.fields.length - 1}
                    onClick={() => shiftField(activeSelected, 1)}
                  >
                    {`${t("hud.moveRight")} ▶`}
                  </DialogButton>
                </Focusable>
                <Focusable>
                  <DialogButton
                    className="pt-compact-button"
                    data-hud-remove="1"
                    onClick={() => removeActiveField(activeSelected)}
                  >
                    {`✕ ${t("hud.removeField")}`}
                  </DialogButton>
                </Focusable>
              </Focusable>
            )}
          </div>

          <div style={{ fontSize: 8.3, color: grabbedField ? "#fbd997" : "var(--pt-muted)" }}>
            {grabbedField
              ? t("hud.grabbedHint", { name: t(fieldNameKey(grabbedField)) })
              : t("hud.trackHint")}
          </div>

          <Focusable className="pt-hud-track-list" flow-children="row">
            {preview.segments.map((seg, idx) => {
              const isGrabbed = grabbedField === seg.id;
              const isSelected = activeSelected === seg.id;
              return (
                <div
                  key={seg.id}
                  style={{ display: "inline-flex" }}
                  draggable={true}
                  onDragStart={() => setDragSourceId(seg.id)}
                  onDragOver={(ev) => ev.preventDefault()}
                  onDrop={() => {
                    if (dragSourceId && dragSourceId !== seg.id) {
                      setDraft((prev) =>
                        prev ? reorderPresetFieldToTarget(prev, level, dragSourceId, seg.id) : prev,
                      );
                      setSelectedField(dragSourceId);
                    }
                    setDragSourceId(null);
                  }}
                >
                  <Focusable
                    onSecondaryButton={() => removeActiveField(seg.id)}
                    onSecondaryActionDescription={t("hud.removeField")}
                    onCancel={
                      isGrabbed
                        ? (ev: { preventDefault: () => void; stopPropagation: () => void }) => {
                            ev.preventDefault();
                            ev.stopPropagation();
                            setGrabbedField(null);
                          }
                        : undefined
                    }
                    onGamepadDirection={
                      isGrabbed
                        ? (ev: { detail?: { button?: number } }) => {
                            const btn = ev?.detail?.button;
                            if (btn === 11) {
                              shiftField(seg.id, -1);
                              return true;
                            }
                            if (btn === 12) {
                              shiftField(seg.id, 1);
                              return true;
                            }
                            return false;
                          }
                        : undefined
                    }
                  >
                    <DialogButton
                      className={`pt-hud-capsule${seg.group === "pt" ? " pt-src" : ""}${isSelected ? " selected" : ""}${isGrabbed ? " grabbed" : ""}`}
                      data-hud-track-chip={seg.id}
                      onGamepadFocus={() => setSelectedField(seg.id)}
                      onClick={() => {
                        setSelectedField(seg.id);
                        setGrabbedField((cur) => (cur === seg.id ? null : seg.id));
                      }}
                    >
                      <span style={{ opacity: 0.65, fontFamily: "ui-monospace, monospace" }}>
                        {isGrabbed ? "⇄" : `#${idx + 1}`}
                      </span>
                      <span style={{ fontWeight: 700 }}>{t(fieldNameKey(seg.id))}</span>
                      <span className={`pt-hud-rate-pill${seg.group === "pt" ? " cyan" : ""}`}>
                        {formatRefreshLabel(seg.refreshMs)}
                      </span>
                    </DialogButton>
                  </Focusable>
                </div>
              );
            })}
          </Focusable>
        </section>
      )}

      {/* Power Timeline Deep Hardware Fields Catalog */}
      <section className="pt-v3-card" aria-label={t("hud.groupPtTitle")}>
        <div className="pt-v3-head">
          <span className="pt-v3-title">{t("hud.groupPtTitle")}</span>
          <span className="pt-v3-tag mint">/dev/shm</span>
        </div>
        <div className="pt-upd-desc" style={{ marginBottom: 7 }}>
          {t("hud.groupPtDesc")}
        </div>
        <ChunkedTwoColGrid items={ptCatalog.map(renderCatalogCard)} />
      </section>

      {/* MangoApp Native Fields Catalog */}
      <section className="pt-v3-card" aria-label={t("hud.groupNativeTitle")}>
        <div className="pt-v3-head">
          <span className="pt-v3-title">{t("hud.groupNativeTitle")}</span>
          <span className="pt-v3-tag">MangoApp</span>
        </div>
        <div className="pt-upd-desc" style={{ marginBottom: 7 }}>
          {t("hud.groupNativeDesc")}
        </div>
        <ChunkedTwoColGrid items={nativeCatalog.map(renderCatalogCard)} />
      </section>

      {/* Layout & Refresh Parameters */}
      <section className="pt-v3-card" aria-label={t("hud.paramsTitle")}>
        <div className="pt-v3-head">
          <span className="pt-v3-title">{t("hud.paramsTitle")}</span>
        </div>

        {/* 1. Orientation */}
        <div className="pt-hud-param-row">
          <div className="pt-hud-param-meta">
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
        </div>

        {/* 2. Screen Position */}
        <div className="pt-hud-param-row">
          <div className="pt-hud-param-meta">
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
        </div>

        {/* 3. Edge-Flush Compact Margin */}
        <div className="pt-hud-param-row">
          <div className="pt-hud-param-meta">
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
        </div>

        {/* 4. Native Refresh Sampling Period */}
        <div className="pt-hud-param-row">
          <div className="pt-hud-param-meta">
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
        </div>

        {/* 5. Plugin Custom Field Label Style */}
        <div className="pt-hud-param-row">
          <div className="pt-hud-param-meta">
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
        </div>

        {/* 6. Appearance (Session-restart isolated section) */}
        <div className="pt-hud-param-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}>
          <div className="pt-hud-param-meta">
            <span className="pt-hud-param-label">{t("hud.paramAppearance")}</span>
            <span className="pt-v3-tag amber">{t("hud.badgeRestart")}</span>
          </div>
          <div className="pt-upd-desc">{t("hud.paramAppearanceHint")}</div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <Focusable className="pt-v3-seg" flow-children="row">
              {ALPHA_STEPS.map((al) => {
                const active = Math.abs(spec.background_alpha - al) < 0.03;
                return (
                  <Focusable key={al}>
                    <DialogButton
                      className={`pt-compact-button${active ? " on" : ""}`}
                      aria-pressed={active}
                      onClick={() =>
                        setDraft((prev) =>
                          prev ? updatePresetParam(prev, level, "background_alpha", al) : prev,
                        )
                      }
                    >
                      {t("hud.alphaLabel", { pct: Math.round(al * 100) })}
                    </DialogButton>
                  </Focusable>
                );
              })}
            </Focusable>

            <Focusable className="pt-v3-seg" flow-children="row">
              {SCALE_STEPS.map((sc) => {
                const active = Math.abs(spec.font_scale - sc) < 0.02;
                return (
                  <Focusable key={sc}>
                    <DialogButton
                      className={`pt-compact-button${active ? " on" : ""}`}
                      aria-pressed={active}
                      onClick={() =>
                        setDraft((prev) =>
                          prev ? updatePresetParam(prev, level, "font_scale", sc) : prev,
                        )
                      }
                    >
                      {t("hud.scaleLabel", { scale: sc.toFixed(2) })}
                    </DialogButton>
                  </Focusable>
                );
              })}
            </Focusable>
          </div>
        </div>

        {/* Raw presets.conf inspector drawer */}
        <div style={{ paddingTop: 6 }}>
          <Focusable>
            <DialogButton
              className="pt-compact-button"
              data-hud-toggle-conf="1"
              onClick={() => setShowRawConf((v) => !v)}
            >
              {showRawConf ? t("hud.confPreviewHide") : t("hud.confPreviewToggle")}
            </DialogButton>
          </Focusable>
          {showRawConf && status?.compiled_conf && (
            <pre className="pt-hud-conf-pre">{status.compiled_conf}</pre>
          )}
        </div>
      </section>
    </div>
  );
}
