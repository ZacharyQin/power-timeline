import { DialogButton, Focusable, NavEntryPositionPreferences, Navigation } from "@decky/ui";
import { useMemo, type ReactNode } from "react";
import { FaChevronRight, FaExternalLinkAlt, FaFileAlt } from "react-icons/fa";
import { getOpenSourceNotices } from "./backend";
import { PageQueryStatus } from "./FullPage";
import { useQuery } from "./data";
import { applyDevDevicePreview, DEV_DEVICE_PRESETS, setDevDevicePreview, useDevDevicePreview, type DevDevicePresetId } from "./devPreview";
import { resolveDeviceVisualKind } from "./deviceVisualProfile";
import type { MessageKey } from "./locales/en";
import { useQamUi, useTelemetry } from "./effectRuntime";
import { t, useLocale } from "./i18n";
import { powerApp } from "./liveRuntime";
import { getLocaleLabel, LanguageTranslateIcon, LocaleFlags } from "./LocaleFlags";
import { HaMqttSettingsPanel } from "./HaMqttSettings";
import { StorageUsagePanel } from "./StorageUsage";
import { DiagnosticsPanel, TelemetryPanel, UpdatePanel } from "./UpdateDiagnostics";
import { openHelp, updateView, useView } from "./viewState";
import type { LicenseEntry, SourceArchive } from "./types";

const groups = ["project", "bundled", "icons", "host", "artwork"] as const;

function LicenseGrid({ items }: { items: ReactNode[] }) {
  const rows = Array.from({ length: Math.ceil(items.length / 2) }, (_, row) => items.slice(row * 2, row * 2 + 2));
  return <Focusable className="pt-lic-grid" flow-children="column" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}>
    {rows.map((row, rowIndex) => (
      <Focusable key={rowIndex} className="pt-lic-grid-row" flow-children="row" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}>
        {row}
      </Focusable>
    ))}
  </Focusable>;
}
const noteKeys = { rebuild: "licenses.rebuildNote", "font-awesome": "licenses.fontAwesomeNote", artwork: "licenses.artworkNote" } as const;

function LicenseRow({
  id,
  title,
  description,
  badge,
  external = false,
  onClick,
}: {
  id: string;
  title: string;
  description?: string;
  badge?: string;
  external?: boolean;
  onClick: () => void;
}) {
  const view = useView();
  return <Focusable preferredFocus={view.focus === id}>
    <DialogButton
      className="pt-license-row pt-v3-lic-row"
      aria-label={title}
      onGamepadFocus={() => { if (view.focus !== id) updateView({ focus: id }); }}
      onClick={onClick}
    >
      <div className="pt-lic-row-left">
        {external
          ? <FaExternalLinkAlt className="pt-lic-row-icon" size={10} aria-hidden="true" />
          : <FaFileAlt className="pt-lic-row-icon" size={11} aria-hidden="true" />}
        <div className="pt-lic-row-text">
          <div className="pt-lic-row-title">{title}</div>
          {description && <div className="pt-lic-row-desc">{description}</div>}
        </div>
      </div>
      <div className="pt-lic-row-right">
        {badge && <span className="pt-v3-tag">{badge}</span>}
        <FaChevronRight className="pt-license-chevron" size={10} aria-hidden="true" />
      </div>
    </DialogButton>
  </Focusable>;
}

const DEV_PRESET_LABELS: Record<DevDevicePresetId, MessageKey> = {
  auto: "dev.presetAuto",
  msi_claw_a1m: "dev.presetClawA1m",
  msi_claw_8: "dev.presetClaw8",
  rog_ally: "dev.presetRogAlly",
  rog_ally_x: "dev.presetRogAllyX",
  rog_xbox_ally_x: "dev.presetRogXboxAllyX",
  rog_xbox_ally: "dev.presetRogXboxAlly",
  legion_go: "dev.presetLegionGo",
  legion_go_s: "dev.presetLegionGoS",
  zotac_zone: "dev.presetZotacZone",
  ayaneo_next: "dev.presetAyaneoNext",
  steam_deck_oled: "dev.presetDeckOled",
};

const DEV_PRESET_TRAITS: Record<DevDevicePresetId, MessageKey> = {
  auto: "dev.traitAuto",
  msi_claw_a1m: "dev.traitClawA1m",
  msi_claw_8: "dev.traitClaw8",
  rog_ally: "dev.traitRogAlly",
  rog_ally_x: "dev.traitRogAllyX",
  rog_xbox_ally_x: "dev.traitRogXboxAllyX",
  rog_xbox_ally: "dev.traitRogXboxAlly",
  legion_go: "dev.traitLegionGo",
  legion_go_s: "dev.traitLegionGoS",
  zotac_zone: "dev.traitZotacZone",
  ayaneo_next: "dev.traitAyaneoNext",
  steam_deck_oled: "dev.traitDeckOled",
};

function DevDevicePreviewPanel() {
  const dev = useDevDevicePreview();
  if (!dev.enabled) return null;
  return (
    <section
      className="pt-v3-card"
      data-dev-preview-card="1"
      aria-label={t("dev.previewTitle")}
      style={{ borderColor: "rgba(242, 177, 121, 0.44)", background: "linear-gradient(180deg, rgba(242, 177, 121, 0.08), rgba(255, 255, 255, 0.025))" }}
    >
      <div className="pt-v3-head">
        <span className="pt-v3-title">{t("dev.previewTitle")}</span>
        <span className="pt-v3-tag amber">{t("dev.previewTag")}</span>
      </div>
      <div style={{ fontSize: 8.6, color: "var(--pt-muted)", marginBottom: 6, lineHeight: 1.35 }}>
        {t("dev.previewDesc")}
      </div>
      <Focusable style={{ display: "flex", flexWrap: "wrap", gap: 5 }} flow-children="row">
        {DEV_DEVICE_PRESETS.map((item) => {
          const active = dev.preset === item.id;
          return (
            <Focusable key={item.id}>
              <DialogButton
                className={`pt-compact-button${active ? " on" : ""}`}
                data-dev-preset={item.id}
                aria-pressed={active}
                onClick={() => setDevDevicePreview(item.id)}
              >
                {t(DEV_PRESET_LABELS[item.id])}
              </DialogButton>
            </Focusable>
          );
        })}
      </Focusable>
      <div
        data-dev-preview-trait={dev.preset}
        style={{
          marginTop: 7,
          padding: "5px 8px",
          borderRadius: 7,
          background: "rgba(7, 12, 18, 0.55)",
          border: "1px solid rgba(255, 255, 255, 0.08)",
          fontSize: 8.4,
          color: "#d8e6f3",
          lineHeight: 1.38,
        }}
      >
        {t(DEV_PRESET_TRAITS[dev.preset])}
      </div>
    </section>
  );
}

function TempCelsiusSvg() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true" data-pref-icon="temp-c">
      <path d="M7.5 4.6a2.1 2.1 0 0 1 4.2 0v8.1a3.7 3.7 0 1 1-4.2 0V4.6Z" stroke="#7bdcc5" strokeWidth="1.65" strokeLinejoin="round" />
      <circle cx="9.6" cy="15.8" r="1.75" fill="#7bdcc5" />
      <path d="M9.6 10.4v4.2" stroke="#7bdcc5" strokeWidth="1.75" strokeLinecap="round" />
      <path d="M4.2 7.2h1.5M4.2 10.2h1.5" stroke="#7bdcc5" strokeWidth="1.4" strokeLinecap="round" opacity="0.72" />
      <circle cx="15.3" cy="7.2" r="1.15" stroke="#bdf5e6" strokeWidth="1.4" />
      <path d="M21.2 9.3a2.7 2.7 0 0 0-4.1.6v2.7a2.7 2.7 0 0 0 4.1.6" stroke="#bdf5e6" strokeWidth="1.65" strokeLinecap="round" />
    </svg>
  );
}

function TempFahrenheitSvg() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true" data-pref-icon="temp-f">
      <path d="M7.5 4.6a2.1 2.1 0 0 1 4.2 0v8.1a3.7 3.7 0 1 1-4.2 0V4.6Z" stroke="#f5c26b" strokeWidth="1.65" strokeLinejoin="round" />
      <circle cx="9.6" cy="15.8" r="1.85" fill="#f5c26b" />
      <path d="M9.6 6.8v7.8" stroke="#f5c26b" strokeWidth="1.85" strokeLinecap="round" />
      <path d="M4.2 6.4h1.5M4.2 9.2h1.5M4.2 12h1.5" stroke="#f5c26b" strokeWidth="1.4" strokeLinecap="round" opacity="0.8" />
      <circle cx="15.3" cy="7.2" r="1.15" stroke="#fde2ad" strokeWidth="1.4" />
      <path d="M17.6 14.3V8.4h3.7M17.6 11.3h2.7" stroke="#fde2ad" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function HapticsOnSvg() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true" data-pref-icon="haptics-on">
      <rect x="6.6" y="5.6" width="10.8" height="12.8" rx="2.8" stroke="#7bdcc5" strokeWidth="1.65" fill="rgba(123, 220, 197, 0.1)" />
      <circle cx="12" cy="12" r="1.6" fill="#7bdcc5" />
      <circle cx="12" cy="12" r="3.4" stroke="#7bdcc5" strokeWidth="1.2" strokeDasharray="1.8 1.8" opacity="0.85" />
      <path d="M3.7 8.4a6.5 6.5 0 0 0 0 7.2M20.3 8.4a6.5 6.5 0 0 1 0 7.2" stroke="#9df0dc" strokeWidth="1.65" strokeLinecap="round" />
    </svg>
  );
}

function HapticsOffSvg() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true" data-pref-icon="haptics-off">
      <rect x="6.6" y="5.6" width="10.8" height="12.8" rx="2.8" stroke="#7d90a5" strokeWidth="1.55" opacity="0.72" />
      <circle cx="12" cy="12" r="1.4" stroke="#7d90a5" strokeWidth="1.35" opacity="0.6" />
      <path d="M4.3 4.3L19.7 19.7" stroke="#9fb1c4" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

function StickScrollOnSvg() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true" data-pref-icon="scroll-on">
      <path d="M9.4 5.1L12 2.5l2.6 2.6M9.4 18.9L12 21.5l2.6-2.6" stroke="#9df0dc" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      <ellipse cx="12" cy="11.2" rx="5.1" ry="2.6" fill="rgba(123, 220, 197, 0.14)" stroke="#7bdcc5" strokeWidth="1.65" />
      <ellipse cx="12" cy="10.9" rx="2.3" ry="1" stroke="#bdf5e6" strokeWidth="1.2" opacity="0.85" />
      <path d="M10.4 13.7l-.6 2.2h4.4l-.6-2.2" stroke="#7bdcc5" strokeWidth="1.55" strokeLinejoin="round" />
    </svg>
  );
}

function StickScrollOffSvg() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true" data-pref-icon="scroll-off">
      <ellipse cx="12" cy="11.6" rx="5.1" ry="2.6" stroke="#7d90a5" strokeWidth="1.55" opacity="0.72" />
      <path d="M10.4 14.1l-.6 2.3h4.4l-.6-2.3M8 16.6h8" stroke="#7d90a5" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" opacity="0.72" />
      <path d="M4.3 4.3L19.7 19.7" stroke="#9fb1c4" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

export function SettingsPage({ visible }: { visible: boolean }) {
  const locale = useLocale();
  const view = useView();
  const ui = useQamUi(powerApp);
  const telemetry = useTelemetry(powerApp, visible);
  const dev = useDevDevicePreview();
  const preview = useMemo(
    () => applyDevDevicePreview(dev.preset, telemetry.snapshot, telemetry.powerInfo, telemetry.topology),
    [dev.enabled, dev.preset, telemetry.snapshot, telemetry.powerInfo, telemetry.topology],
  );
  const isSteamDeck = resolveDeviceVisualKind(preview.topology?.internal?.board?.model) === "steam_deck";
  return <Focusable className="pt-settings pt-settings-v3" flow-children="row" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_Y}>
    <style>{`
      .pt-fullpage .pt-settings-v3 { container: pt-set / inline-size; display: grid; grid-template-columns: 1.06fr 1fr; gap: 10px; align-items: start; min-width: 0; width: 100%; max-width: 1260px; margin-inline: auto; }
      .pt-fullpage .pt-settings-storage-col { display: flex; flex-direction: column; gap: 9px; min-width: 0; }
      .pt-fullpage .pt-upd-card, .pt-fullpage .pt-diag-card, .pt-fullpage .pt-telemetry-card { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
      .pt-fullpage .pt-upd-head-left { display: flex; align-items: center; gap: 6px; min-width: 0; }
      .pt-fullpage .pt-upd-desc { font-size: 8.8px; color: var(--pt-muted); line-height: 1.4; }
      .pt-fullpage .pt-upd-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
      .pt-fullpage button.pt-upd-primary.DialogButton { background: rgba(42, 167, 140, 0.22) !important; border-color: rgba(123, 220, 197, 0.45) !important; color: #dffaf2 !important; }
      .pt-fullpage button.pt-upd-primary.DialogButton:is(:hover, .gpfocus, :focus-visible) { background: rgba(42, 167, 140, 0.36) !important; border-color: rgba(123, 220, 197, 0.9) !important; }
      .pt-fullpage .pt-upd-banner { padding: 7px 9px; border-radius: 8px; border: 1px solid var(--pt-border); background: rgba(255, 255, 255, 0.03); display: flex; flex-direction: column; gap: 3px; }
      .pt-fullpage .pt-upd-banner.gold { border-color: rgba(235, 190, 90, 0.42); background: rgba(235, 190, 90, 0.08); }
      .pt-fullpage .pt-upd-banner.mint { border-color: rgba(123, 220, 197, 0.42); background: rgba(123, 220, 197, 0.08); }
      .pt-fullpage .pt-upd-banner-title { font-size: 10px; font-weight: 700; color: #eef4fa; }
      .pt-fullpage .pt-upd-banner-sub { font-size: 8.5px; color: var(--pt-muted); }
      .pt-fullpage .pt-upd-notes { font-size: 8.8px; color: #d3e0ec; line-height: 1.4; white-space: pre-wrap; max-height: 80px; overflow-y: auto; margin-top: 2px; }
      .pt-fullpage .pt-upd-status-line { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 9.2px; color: #cbe6df; }
      .pt-fullpage .pt-upd-error { font-size: 8.8px; color: #ff9a9a; background: rgba(255, 100, 100, 0.1); border: 1px solid rgba(255, 120, 120, 0.3); border-radius: 7px; padding: 5px 8px; word-break: break-word; }
      .pt-fullpage .pt-upd-mirror-box { display: flex; flex-direction: column; gap: 6px; padding-top: 6px; border-top: 1px solid var(--pt-border); }
      .pt-fullpage .pt-upd-input-label { font-size: 8.6px; font-weight: 650; color: #c7d6e5; letter-spacing: 0.02em; }
      .pt-fullpage .pt-upd-input-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
      .pt-fullpage .pt-upd-tf-wrap { flex: 1 1 180px; min-width: 0; }
      .pt-fullpage .pt-upd-tf-wrap > div,
      .pt-fullpage .pt-upd-tf-wrap .DialogInput_Wrapper { margin: 0 !important; padding: 0 !important; background: transparent !important; border: none !important; box-shadow: none !important; min-height: 0 !important; width: 100% !important; }
      .pt-fullpage .pt-upd-tf-wrap .DialogInputLabelGroup { margin: 0 !important; padding: 0 !important; gap: 0 !important; }
      .pt-fullpage .pt-upd-tf-wrap label { margin: 0 !important; padding: 0 !important; display: block !important; width: 100% !important; }
      .pt-fullpage .pt-upd-tf-wrap input,
      .pt-fullpage .pt-upd-tf-wrap .DialogInput { width: 100% !important; box-sizing: border-box !important; height: 28px !important; min-height: 28px !important; padding: 0 9px !important; margin: 0 !important; border-radius: 7px !important; border: 1px solid rgba(255, 255, 255, 0.14) !important; background: rgba(7, 12, 18, 0.68) !important; color: #eef5fc !important; font-size: 9.6px !important; line-height: 26px !important; font-family: ui-monospace, SFMono-Regular, monospace !important; box-shadow: none !important; outline: none !important; }
      .pt-fullpage .pt-settings-v3.pt-kb-lift,
      .pt-fullpage .pt-settings-v3:has([data-updater-mirror-box="1"]) { padding-bottom: 62vh; }
      .pt-fullpage .pt-upd-mirror-status { font-size: 8.3px; color: #8fdcc9; line-height: 1.35; word-break: break-all; }
      .pt-fullpage .pt-upd-mirror-preview { font-size: 8px; color: #95abc0; background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(255, 255, 255, 0.07); border-radius: 6px; padding: 4px 7px; font-family: ui-monospace, SFMono-Regular, monospace; word-break: break-all; line-height: 1.35; }
      .pt-fullpage .pt-upd-tf-wrap input::placeholder,
      .pt-fullpage .pt-upd-tf-wrap .DialogInput::placeholder { color: rgba(173, 194, 214, 0.56) !important; opacity: 1 !important; }
      .pt-fullpage .pt-upd-tf-wrap input:is(:focus, .gpfocus),
      .pt-fullpage .pt-upd-tf-wrap .DialogInput:is(:focus, .gpfocus),
      .pt-fullpage .pt-upd-tf-wrap .gpfocus input { border-color: rgba(123, 220, 197, 0.85) !important; background: rgba(7, 12, 18, 0.9) !important; box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.38) !important; }
      .pt-fullpage .pt-diag-summary { display: flex; flex-direction: column; gap: 4px; padding: 7px 9px; border-radius: 8px; background: rgba(255, 255, 255, 0.03); border: 1px solid var(--pt-border); }
      .pt-fullpage .pt-diag-row { display: flex; justify-content: space-between; gap: 8px; font-size: 8.8px; line-height: 1.35; }
      .pt-fullpage .pt-diag-k { color: var(--pt-muted); flex-shrink: 0; }
      .pt-fullpage .pt-diag-v { color: #e2ecf6; text-align: right; word-break: break-word; }
      .pt-fullpage .pt-diag-v.warn { color: #f7c76b; }
      .pt-fullpage .pt-diag-qr-panel { display: flex; align-items: center; gap: 10px; padding: 8px; border-radius: 9px; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(123, 220, 197, 0.3); }
      .pt-fullpage .pt-qr-frame { background: #ffffff; padding: 5px; border-radius: 7px; flex-shrink: 0; line-height: 0; }
      .pt-fullpage .pt-diag-qr-meta { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
      .pt-fullpage .pt-diag-qr-title { font-size: 10px; font-weight: 700; color: #eef5fc; }
      .pt-fullpage .pt-diag-qr-hint { font-size: 8.5px; color: var(--pt-muted); line-height: 1.4; }
      .pt-fullpage .pt-diag-qr-url { font-size: 8.2px; color: #7bdcc5; word-break: break-all; font-family: ui-monospace, SFMono-Regular, monospace; }
      .pt-fullpage .pt-telemetry-icon-well { width: 23px; height: 23px; border-radius: 7px; display: inline-flex; align-items: center; justify-content: center; background: rgba(255, 255, 255, 0.045); border: 1px solid rgba(255, 255, 255, 0.08); flex-shrink: 0; }
      .pt-fullpage .pt-telemetry-icon-well.on { background: rgba(123, 220, 197, 0.12); border-color: rgba(123, 220, 197, 0.28); }
      .pt-fullpage .pt-telemetry-details { display: flex; flex-direction: column; gap: 5px; padding: 7px 8px; border-radius: 8px; background: rgba(6, 9, 14, 0.56); border: 1px solid rgba(255, 255, 255, 0.07); }
      .pt-fullpage .pt-telemetry-list { margin: 0; padding-left: 13px; display: flex; flex-direction: column; gap: 3px; font-size: 8.3px; color: #b7c8d9; line-height: 1.38; }
      .pt-fullpage .pt-telemetry-json { margin: 0; padding: 6px 7px; border-radius: 6px; background: rgba(3, 6, 10, 0.72); border: 1px solid rgba(255, 255, 255, 0.06); color: #9fd8c8; font-size: 7.8px; line-height: 1.35; font-family: ui-monospace, SFMono-Regular, monospace; white-space: pre-wrap; word-break: break-all; max-height: 132px; overflow-y: auto; }
      .pt-fullpage .pt-diag-nondeck-box { display: flex; align-items: flex-start; gap: 7px; padding: 6.5px 8.5px; border-radius: 8px; background: rgba(7, 12, 18, 0.44); border: 1px solid rgba(164, 188, 212, 0.085); }
      .pt-fullpage .pt-diag-nondeck-icon { color: rgba(143, 166, 188, 0.6); flex-shrink: 0; margin-top: 1.5px; }
      .pt-fullpage .pt-diag-nondeck-text { font-size: 8.2px; line-height: 1.44; color: rgba(152, 171, 191, 0.76); min-width: 0; }
      .pt-fullpage .pt-diag-code-box { display: flex; flex-direction: column; gap: 4px; padding: 7px 9px; border-radius: 8px; background: rgba(42, 167, 140, 0.1); border: 1px solid rgba(123, 220, 197, 0.36); }
      .pt-fullpage .pt-diag-code-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
      .pt-fullpage .pt-diag-code-label { font-size: 8.6px; font-weight: 650; color: #b8d8cf; }
      .pt-fullpage .pt-diag-code-val { font-size: 11.5px; font-weight: 800; letter-spacing: 0.06em; color: #dffaf2; font-family: ui-monospace, SFMono-Regular, monospace; padding: 2px 7px; border-radius: 5px; background: rgba(6, 12, 16, 0.65); border: 1px solid rgba(123, 220, 197, 0.38); }
      .pt-fullpage .pt-diag-code-hint { font-size: 8.2px; color: var(--pt-muted); line-height: 1.38; }
      .pt-fullpage .pt-diag-feedback-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-top: 6px; border-top: 1px solid var(--pt-border); flex-wrap: wrap; }
      .pt-fullpage .pt-diag-email-block { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
      .pt-fullpage .pt-diag-email-label { font-size: 8.2px; color: var(--pt-muted); }
      .pt-fullpage .pt-diag-email-addr { font-size: 9.2px; font-weight: 650; color: #d8e9f8; word-break: break-all; }
      .pt-fullpage .pt-settings-col { display: flex; flex-direction: column; gap: 9px; min-width: 0; }
      .pt-fullpage .pt-settings-about { min-width: 0; display: flex; flex-direction: column; gap: 6px; }
      .pt-fullpage .pt-pref-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 7px; min-width: 0; }
      .pt-fullpage button.pt-pref-tile.DialogButton,
      .pt-fullpage button.pt-pref-tile.DialogButton:enabled:active:hover { width: 100% !important; min-width: 0 !important; min-height: 0 !important; height: 100% !important; box-sizing: border-box !important; margin: 0 !important; padding: 8px 9px !important; border-radius: 9px !important; background: rgba(7, 12, 18, 0.54) !important; border: 1px solid rgba(255, 255, 255, 0.085) !important; display: flex !important; flex-direction: column !important; align-items: stretch !important; justify-content: space-between !important; gap: 7px !important; text-align: left !important; color: #9db0c4 !important; }
      .pt-fullpage button.pt-pref-tile.on.DialogButton,
      .pt-fullpage button.pt-pref-tile.on.DialogButton:enabled:active:hover { background: linear-gradient(180deg, rgba(42, 167, 140, 0.16), rgba(14, 42, 39, 0.28)) !important; border-color: rgba(123, 220, 197, 0.34) !important; color: #eaf6f2 !important; }
      .pt-fullpage button.pt-pref-tile.amber.DialogButton,
      .pt-fullpage button.pt-pref-tile.amber.DialogButton:enabled:active:hover { background: linear-gradient(180deg, rgba(245, 194, 107, 0.16), rgba(58, 42, 16, 0.28)) !important; border-color: rgba(245, 194, 107, 0.36) !important; color: #fcf3e3 !important; }
      .pt-fullpage button.pt-pref-tile.DialogButton:is(:hover, .gpfocus, :focus-visible) { background: rgba(22, 35, 48, 0.9) !important; border-color: rgba(123, 220, 197, 0.9) !important; box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.48) !important; }
      .pt-fullpage button.pt-pref-tile.on.DialogButton:is(:hover, .gpfocus, :focus-visible) { background: linear-gradient(180deg, rgba(42, 167, 140, 0.28), rgba(18, 52, 47, 0.44)) !important; border-color: rgba(123, 220, 197, 0.95) !important; box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.52) !important; }
      .pt-fullpage button.pt-pref-tile.amber.DialogButton:is(:hover, .gpfocus, :focus-visible) { background: linear-gradient(180deg, rgba(245, 194, 107, 0.26), rgba(68, 49, 18, 0.44)) !important; border-color: rgba(123, 220, 197, 0.95) !important; box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.52) !important; }
      .pt-fullpage .pt-pref-tile-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; width: 100%; }
      .pt-fullpage .pt-pref-icon-well { width: 30px; height: 30px; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center; background: rgba(255, 255, 255, 0.045); border: 1px solid rgba(255, 255, 255, 0.07); flex-shrink: 0; }
      .pt-fullpage .pt-pref-tile.on .pt-pref-icon-well { background: rgba(123, 220, 197, 0.12); border-color: rgba(123, 220, 197, 0.28); }
      .pt-fullpage .pt-pref-tile.amber .pt-pref-icon-well { background: rgba(245, 194, 107, 0.13); border-color: rgba(245, 194, 107, 0.32); }
      .pt-fullpage .pt-pref-badge { font-size: 8.2px; font-weight: 750; line-height: 1.2; padding: 2px 6px; border-radius: 99px; background: rgba(255, 255, 255, 0.06); color: #8fa3b8; border: 1px solid rgba(255, 255, 255, 0.08); white-space: nowrap; }
      .pt-fullpage .pt-pref-tile.on .pt-pref-badge { background: rgba(123, 220, 197, 0.16); color: #9df0dc; border-color: rgba(123, 220, 197, 0.34); }
      .pt-fullpage .pt-pref-tile.amber .pt-pref-badge { background: rgba(245, 194, 107, 0.16); color: #f8d48d; border-color: rgba(245, 194, 107, 0.36); }
      .pt-fullpage .pt-pref-label { font-size: 9.2px; font-weight: 700; line-height: 1.28; color: inherit; word-break: break-word; }
      .pt-fullpage button.pt-v3-lic-btn.DialogButton { width: 100% !important; min-height: 0 !important; padding: 6px 8px !important; border-radius: 8px !important; background: rgba(255, 255, 255, 0.036); border: 1px solid rgba(255, 255, 255, 0.085); display: flex !important; align-items: center !important; justify-content: space-between !important; gap: 8px; }
      .pt-fullpage button.pt-v3-lic-btn.DialogButton:is(:hover, .gpfocus, :focus-visible) { background: rgba(255, 255, 255, 0.09) !important; border-color: rgba(255, 255, 255, 0.36) !important; }
      .pt-fullpage button.pt-v3-switch-btn.DialogButton { width: auto !important; min-width: 0 !important; min-height: 0 !important; padding: 3px !important; border-radius: 99px !important; background: transparent !important; border: 1px solid transparent !important; display: inline-flex !important; align-items: center !important; justify-content: center !important; flex-shrink: 0; }
      .pt-fullpage button.pt-v3-switch-btn.DialogButton:is(:hover, .gpfocus, :focus-visible) { background: rgba(255, 255, 255, 0.06) !important; border-color: rgba(123, 220, 197, 0.85) !important; box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45) !important; }
      .pt-fullpage .pt-v3-switch-btn .pt-mini-toggle { width: 32px; height: 18px; }
      .pt-fullpage .pt-v3-switch-btn .pt-mini-toggle i { width: 13px; height: 13px; margin-left: 2px; }
      .pt-fullpage .pt-v3-switch-btn .pt-mini-toggle.on i { transform: translateX(13px); }
      @container pt-set (min-width: 880px) {
        .pt-fullpage .pt-settings-v3 { gap: 15px; }
        .pt-fullpage .pt-settings-col, .pt-fullpage .pt-settings-storage-col { gap: 12px; }
        .pt-fullpage button.pt-v3-lic-btn.DialogButton { padding: 10px 12px !important; border-radius: 10px !important; }
        .pt-fullpage .pt-v3-switch-btn .pt-mini-toggle { width: 38px; height: 22px; }
        .pt-fullpage .pt-v3-switch-btn .pt-mini-toggle i { width: 16px; height: 16px; margin-left: 2.5px; }
        .pt-fullpage .pt-v3-switch-btn .pt-mini-toggle.on i { transform: translateX(15px); }
      }
      @container pt-set (max-width: 580px) {
        .pt-fullpage .pt-settings-v3 { grid-template-columns: minmax(0, 1fr); }
      }
    `}</style>

    <Focusable className="pt-settings-col" flow-children="column">
      <DevDevicePreviewPanel />

      <section className="pt-v3-card" data-settings-quick-prefs="1" aria-label={t("settings.tempUnit")}>
        <Focusable
          className="pt-pref-grid"
          flow-children="row"
          navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_Y}
        >
          <Focusable>
            <DialogButton
              className={`pt-pref-tile ${ui.unit === "C" ? "on" : "amber"}`}
              aria-label={`${t("settings.tempUnit")}: °${ui.unit}`}
              data-settings-temp="1"
              data-temp-unit={ui.unit}
              onClick={() => powerApp.toggleUnit()}
            >
              <div className="pt-pref-tile-top">
                <span className="pt-pref-icon-well">
                  {ui.unit === "C" ? <TempCelsiusSvg /> : <TempFahrenheitSvg />}
                </span>
                <span className="pt-pref-badge">°{ui.unit}</span>
              </div>
              <span className="pt-pref-label">{t("settings.tempUnit")}</span>
            </DialogButton>
          </Focusable>

          <Focusable>
            <DialogButton
              className={`pt-pref-tile${ui.padHaptics ? " on" : ""}`}
              aria-pressed={ui.padHaptics}
              aria-label={t("settings.padHaptics")}
              data-settings-haptics="1"
              onClick={() => powerApp.togglePadHaptics()}
            >
              <div className="pt-pref-tile-top">
                <span className="pt-pref-icon-well">
                  {ui.padHaptics ? <HapticsOnSvg /> : <HapticsOffSvg />}
                </span>
                <span className="pt-pref-badge">{ui.padHaptics ? t("settings.stateOn") : t("settings.stateOff")}</span>
              </div>
              <span className="pt-pref-label">{t("settings.padHaptics")}</span>
            </DialogButton>
          </Focusable>

          <Focusable>
            <DialogButton
              className={`pt-pref-tile${ui.rightStickScroll ? " on" : ""}`}
              aria-pressed={ui.rightStickScroll}
              aria-label={t("settings.rightStickScroll")}
              data-settings-rs-scroll="1"
              onClick={() => powerApp.toggleRightStickScroll()}
            >
              <div className="pt-pref-tile-top">
                <span className="pt-pref-icon-well">
                  {ui.rightStickScroll ? <StickScrollOnSvg /> : <StickScrollOffSvg />}
                </span>
                <span className="pt-pref-badge">{ui.rightStickScroll ? t("settings.stateOn") : t("settings.stateOff")}</span>
              </div>
              <span className="pt-pref-label">{t("settings.rightStickScroll")}</span>
            </DialogButton>
          </Focusable>
        </Focusable>
      </section>

      {isSteamDeck && (
        <section className="pt-v3-card" data-settings-deck-style="1" aria-label={t("settings.deckModelTitle")}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <div style={{ minWidth: 0, flex: "1 1 140px" }}>
              <div className="pt-v3-title">{t("settings.deckModelTitle")}</div>
              <div style={{ fontSize: 8.8, color: "var(--pt-muted)", marginTop: 2, lineHeight: 1.35 }}>
                {t("settings.deckModelDesc")}
              </div>
            </div>
            <Focusable className="pt-v3-seg" flow-children="row">
              <Focusable>
                <DialogButton
                  className={`pt-compact-button${ui.steamDeckStyle === "classic" ? " on" : ""}`}
                  data-deck-style="classic"
                  aria-pressed={ui.steamDeckStyle === "classic"}
                  onClick={() => powerApp.setSteamDeckStyle("classic")}
                >
                  {t("settings.deckModelClassic")}
                </DialogButton>
              </Focusable>
              <Focusable>
                <DialogButton
                  className={`pt-compact-button${ui.steamDeckStyle === "dark_xray" ? " on" : ""}`}
                  data-deck-style="dark_xray"
                  aria-pressed={ui.steamDeckStyle === "dark_xray"}
                  onClick={() => powerApp.setSteamDeckStyle("dark_xray")}
                >
                  {t("settings.deckModelDark")}
                </DialogButton>
              </Focusable>
            </Focusable>
          </div>
        </section>
      )}

      <section className="pt-v3-card" aria-label={t("lang.row")}>
        <div className="pt-v3-head">
          <div className="pt-upd-head-left">
            <span className="pt-telemetry-icon-well on" style={{ color: "#7bdcc5" }}>
              <LanguageTranslateIcon size={14} />
            </span>
            <span className="pt-v3-title">{t("lang.row")}</span>
          </div>
          <span className="pt-v3-tag mint">{getLocaleLabel(locale)}</span>
        </div>
        <LocaleFlags />
      </section>

      <HaMqttSettingsPanel visible={visible} />
      <StorageUsagePanel visible={visible} />
    </Focusable>

    <Focusable className="pt-settings-storage-col" flow-children="column">
      <UpdatePanel visible={visible} />
      <DiagnosticsPanel visible={visible} isSteamDeck={isSteamDeck} />
      <TelemetryPanel visible={visible} />

      <section className="pt-v3-card pt-settings-about" aria-label={t("page.licenses")}>
        <Focusable preferredFocus={view.focus === "licenses"}>
          <DialogButton
            className="pt-license-row pt-v3-lic-btn"
            onClick={() => updateView({ page: "licenses", focus: view.focusByPage.licenses })}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
              <FaFileAlt style={{ color: "var(--pt-cyan)", flexShrink: 0 }} size={12} aria-hidden="true" />
              <div style={{ minWidth: 0, textAlign: "left" }}>
                <div style={{ fontSize: 11, fontWeight: 750, color: "#eef4fa", lineHeight: 1.2 }}>{t("page.licenses")}</div>
                <div style={{ fontSize: 8.8, color: "var(--pt-muted)", marginTop: 1 }}>{t("licenses.offline")}</div>
              </div>
            </div>
            <FaChevronRight className="pt-license-chevron" size={10} style={{ color: "var(--pt-muted)", flexShrink: 0 }} aria-hidden="true" />
          </DialogButton>
        </Focusable>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingTop: 6, borderTop: "1px solid var(--pt-border)" }}>
          <div>
            <div style={{ fontSize: 10.5, fontWeight: 750, color: "#dbe5f0" }}>{t("common.product")}</div>
            <div style={{ fontSize: 8.5, color: "var(--pt-muted)" }}>Rust Core · SQLite</div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <Focusable preferredFocus={view.focus === "help"}><DialogButton className="pt-compact-button" style={{ minHeight: 24, padding: "2px 8px", fontSize: 9.5 }} onClick={openHelp}>{t("common.helpLink")}</DialogButton></Focusable>
            <span className="pt-v3-tag mint">{t("settings.running")}</span>
          </div>
        </div>
      </section>
    </Focusable>
  </Focusable>;
}

// Bound focus nodes without changing or translating the original document text.
function textChunks(text: string) {
  const parts: string[] = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + 600, text.length);
    if (end < text.length) {
      const space = Math.max(text.lastIndexOf(" ", end), text.lastIndexOf("\n", end));
      if (space > start) end = space + 1;
    }
    parts.push(text.slice(start, end));
    start = end;
  }
  return parts;
}

function LicenseDocument({ title, text, component }: { title: string; text: string; component: string }) {
  const view = useView();
  const chunks = useMemo(() => textChunks(text), [text]);
  return <section className="pt-license-reader pt-v3-card">
    <div className="pt-v3-head" style={{ marginBottom: 4 }}>
      <h2 className="pt-v3-title">{component} · {title}</h2>
      <span className="pt-v3-tag cyan">{t("licenses.fullText")}</span>
    </div>
    <div className="pt-license-text" aria-label={t("licenses.fullText")}>
      {chunks.map((chunk, index) => (
        <Focusable
          key={index}
          noFocusRing
          className="pt-license-paragraph"
          tabIndex={0}
          preferredFocus={view.focus === `license-paragraph-${index}`}
          onGamepadFocus={() => { const focus = `license-paragraph-${index}`; if (view.focus !== focus) updateView({ focus }); }}
        >
          <span className="pt-license-paragraph-text">{chunk}</span>
        </Focusable>
      ))}
    </div>
  </section>;
}

function LicenseContent({ entries, sourceArchive }: { entries: LicenseEntry[]; sourceArchive?: SourceArchive }) {
  const view = useView();
  const entry = entries.find(item => item.id === view.licenses.entry);
  if (view.licenses.entry && !entry) return <p role="alert">{t("licenses.missing")}</p>;
  if (entry) {
    const selected = view.licenses.document;
    const document = selected === null ? null : entry.documents[selected];
    if (selected !== null && !document) return <p role="alert">{t("licenses.missing")}</p>;
    if (document) return <LicenseDocument title={document.title} text={document.text} component={entry.name} />;
    return <section className="pt-license-details">
      <div className="pt-v3-card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div className="pt-v3-head" style={{ marginBottom: 0 }}>
          <h2 className="pt-v3-title" style={{ fontSize: 12.5 }}>{entry.name}</h2>
          <span className="pt-v3-tag mint">{entry.license}</span>
        </div>
        <div className="pt-v3-kv-grid">
          <div className="pt-v3-kv">
            <span className="k">{t("licenses.license")}</span>
            <span className="v">{entry.license}</span>
          </div>
          <div className="pt-v3-kv">
            <span className="k">{t(entry.host && entry.version ? "licenses.apiVersion" : "licenses.version")}</span>
            <span className="v">{entry.version ?? t("licenses.hostVersion")}</span>
          </div>
        </div>
        {entry.host && entry.version && <p className="pt-muted" style={{ margin: 0, fontSize: 9.5 }}>{t("licenses.hostVersion")}</p>}
        <div className="pt-v3-dark" style={{ display: "flex", flexDirection: "column", gap: 3 }}>
          <span style={{ fontSize: 8.5, color: "var(--pt-muted)", fontWeight: 650 }}>{t("licenses.attribution")}</span>
          <span style={{ fontSize: 10.5, color: "#dbe5f0", whiteSpace: "pre-wrap", overflowWrap: "anywhere", lineHeight: 1.4 }}>{entry.attribution}</span>
        </div>
        {entry.note && <p className="pt-muted" style={{ margin: 0, fontSize: 9.5 }}>{t(noteKeys[entry.note])}</p>}
        <LicenseGrid items={[
          <LicenseRow
            key="source"
            id="license-source"
            title={t("licenses.source")}
            description={entry.source}
            external
            onClick={() => Navigation.NavigateToExternalWeb(entry.source)}
          />,
          ...(sourceArchive && (entry.id === "project" || entry.note === "rebuild") ? [
            <LicenseRow
              key="matching-source"
              id="license-matching-source"
              title={t("licenses.matchingSource")}
              description={sourceArchive.name}
              external
              onClick={() => Navigation.NavigateToExternalWeb(sourceArchive.url)}
            />,
          ] : []),
        ]} />
      </div>

      <div className="pt-v3-card" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div className="pt-v3-head" style={{ marginBottom: 0 }}>
          <h2 className="pt-v3-title">{t("licenses.documents")}</h2>
          <span className="pt-v3-tag">{entry.documents.length}</span>
        </div>
        <LicenseGrid items={entry.documents.map((doc, index) => (
          <LicenseRow
            key={index}
            id={`license-document-${index}`}
            title={doc.title}
            description={t("licenses.read")}
            onClick={() => updateView({ licenses: { ...view.licenses, document: index }, focus: "license-paragraph-0" })}
          />
        ))} />
      </div>
    </section>;
  }

  return <div className="pt-license-list">{groups.map(group => {
    const items = entries.filter(item => item.group === group);
    if (!items.length) return null;
    return <section key={group} className="pt-v3-card" aria-label={t(`licenses.${group}`)}>
      <div className="pt-v3-head" style={{ marginBottom: 6 }}>
        <h2 className="pt-v3-title">{t(`licenses.${group}`)}</h2>
        <span className="pt-v3-tag">{items.length}</span>
      </div>
      <LicenseGrid items={items.map(item => (
        <LicenseRow
          key={item.id}
          id={`license-entry-${item.id}`}
          title={item.name}
          description={item.host ? t("licenses.hostVersion") : (item.version ?? "")}
          badge={item.license}
          onClick={() => updateView({ licenses: { entry: item.id, document: null }, focus: "license-document-0" })}
        />
      ))} />
    </section>;
  })}</div>;
}

export function LicensesPage() {
  const query = useQuery("open-source-notices", getOpenSourceNotices, true, 0);
  return <div className="pt-licenses">
    <style>{`
      .pt-fullpage .pt-licenses { container: pt-lic / inline-size; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
      .pt-fullpage .pt-license-list,
      .pt-fullpage .pt-license-details { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
      .pt-fullpage .pt-lic-grid { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
      .pt-fullpage .pt-lic-grid-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; min-width: 0; }
      .pt-fullpage .pt-lic-grid-row > div { min-width: 0; width: 100%; }
      .pt-fullpage button.pt-v3-lic-row.DialogButton {
        width: 100% !important; min-width: 0 !important; min-height: 36px !important;
        padding: 6px 9px !important; border-radius: 8px !important; box-sizing: border-box !important;
        background: rgba(6, 9, 14, 0.52) !important; border: 1px solid rgba(255, 255, 255, 0.08) !important;
        display: flex !important; align-items: center !important; justify-content: space-between !important; gap: 8px !important;
        text-align: left !important;
      }
      .pt-fullpage button.pt-v3-lic-row.DialogButton:is(:hover, .gpfocus, :focus-visible) {
        background: rgba(255, 255, 255, 0.1) !important; border-color: rgba(123, 220, 197, 0.55) !important;
      }
      .pt-fullpage .pt-lic-row-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 auto; }
      .pt-fullpage .pt-lic-row-icon { color: var(--pt-cyan); flex-shrink: 0; }
      .pt-fullpage .pt-lic-row-text { min-width: 0; flex: 1 1 auto; }
      .pt-fullpage .pt-lic-row-title { font-size: 10.5px; font-weight: 750; color: #eef4fa; line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pt-fullpage .pt-lic-row-desc { font-size: 8.8px; color: var(--pt-muted); line-height: 1.25; margin-top: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pt-fullpage .pt-lic-row-right { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; color: var(--pt-muted); }
      .pt-fullpage .pt-license-reader { display: flex; flex-direction: column; gap: 6px; }
      .pt-fullpage .pt-license-text {
        display: flex; flex-direction: column; gap: 4px; padding: 9px 11px;
        border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 8px; background: rgba(6, 9, 14, 0.65);
      }
      .pt-fullpage .pt-license-paragraph {
        padding: 3px 5px; border-radius: 5px; border: 1px solid transparent; outline: none;
      }
      .pt-fullpage .pt-license-paragraph:is(.gpfocus, :focus, :focus-visible) {
        background: rgba(255, 255, 255, 0.06); border-color: rgba(123, 220, 197, 0.72); box-shadow: 0 0 0 1px rgba(123, 220, 197, 0.35);
      }
      .pt-fullpage .pt-license-paragraph-text {
        display: block; white-space: pre-wrap; overflow-wrap: anywhere;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px; line-height: 15px; color: #cfdbe8; text-transform: none;
      }
      @container pt-lic (max-width: 580px) {
        .pt-fullpage .pt-lic-grid-row { grid-template-columns: minmax(0, 1fr); }
      }
    `}</style>
    <PageQueryStatus loading={query.loading && !query.data} error={query.error} retry={query.refresh} />
    {query.data && <LicenseContent entries={query.data.entries} sourceArchive={query.data.sourceArchive} />}
  </div>;
}
