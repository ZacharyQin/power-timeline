import { DialogButton, findModuleExport, Focusable, NavEntryPositionPreferences, Router, TextField } from "@decky/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { FaBug, FaChevronDown, FaChevronUp, FaCloudDownloadAlt, FaCloudUploadAlt, FaFolderOpen, FaQrcode, FaRedo, FaShieldAlt, FaSyncAlt } from "react-icons/fa";
import {
  checkForUpdates,
  generateDiagnosticReport,
  getDiagnosticShareStatus,
  getUpdateStatus,
  installUpdate,
  listGamepads,
  prepareNativeInstall,
  getUsageTelemetryStatus,
  restartPluginLoader,
  setUpdateMirror,
  setUsageTelemetryEnabled,
  startDiagnosticShare,
  stopDiagnosticShare,
  uploadDiagnosticReport,
} from "./backend";
import { primeQuery, readQueryCache, useQuery } from "./data";
import { useQamUi } from "./effectRuntime";
import { t, useLocale } from "./i18n";
import { resolveDeviceVisualProfile, type SteamDeckVisualStyle } from "./deviceVisualProfile";
import { powerApp } from "./liveRuntime";
import { probeNativeCompat, type RouterWindowStoreHost } from "./nativeCompat";
import { deriveStageModel, deriveUsbCableView } from "./qamHardwareState";
import { encodeQrMatrix, qrToSvgPath } from "./qrCode";
import { getView } from "./viewState";
import type { DiagnosticCategory, DiagnosticReportResult, DiagnosticUploadResult, GamepadListResult } from "./types";

const FEEDBACK_EMAIL = "eliasjohnston2732@gmail.com";
const MIRROR_PREVIEW_TARGET = "https://raw.githubusercontent.com/ZacharyQin/power-timeline/dist/latest.json";
const MIRROR_EXAMPLE_PREFIX = "https://gh-proxy.com";
const MAX_FE_ERRORS = 25;

interface FrontendErrorEntry {
  at: number;
  source: string;
  message: string;
  stack?: string;
}

const recentFrontendErrors: FrontendErrorEntry[] = [];
let globalListenersAttached = false;

export function recordFrontendError(source: string, err: unknown) {
  const message = err instanceof Error ? err.message || err.name : String(err || "Unknown error");
  const stack = err instanceof Error && err.stack ? err.stack.slice(0, 400) : undefined;
  recentFrontendErrors.push({
    at: Date.now() / 1000,
    source: source.slice(0, 48),
    message: message.slice(0, 280),
    ...(stack ? { stack } : {}),
  });
  if (recentFrontendErrors.length > MAX_FE_ERRORS) {
    recentFrontendErrors.splice(0, recentFrontendErrors.length - MAX_FE_ERRORS);
  }
}

export function attachGlobalErrorCollectors() {
  if (globalListenersAttached || typeof window === "undefined") return;
  globalListenersAttached = true;
  window.addEventListener("error", (ev: ErrorEvent) => {
    recordFrontendError("window.error", ev.error || ev.message || "Script error");
  });
  window.addEventListener("unhandledrejection", (ev: PromiseRejectionEvent) => {
    recordFrontendError("unhandledrejection", ev.reason);
  });
}

export function buildFrontendContext(
  locale: string,
  ui: { unit: string; padHaptics: boolean; rightStickScroll: boolean; steamDeckStyle?: SteamDeckVisualStyle },
) {
  const view = getView();
  const compat = probeNativeCompat(findModuleExport, Router as unknown as RouterWindowStoreHost);
  const telem = powerApp.getTelemetry();
  const profile = resolveDeviceVisualProfile(telem.topology, ui.steamDeckStyle);
  const stage = deriveStageModel(telem.snapshot, telem.powerInfo, telem.topology);
  const cable = deriveUsbCableView(
    stage,
    telem.snapshot?.sample ?? null,
    telem.snapshot?.power_flow ?? null,
    telem.powerInfo,
  );
  return {
    locale,
    route: view.page,
    ui_prefs: {
      temp_unit: ui.unit,
      pad_haptics: ui.padHaptics,
      right_stick_scroll: ui.rightStickScroll,
    },
    frontend_probe: {
      collector_installed: globalListenersAttached,
      ...compat,
      rendered_state: (() => {
        const rawCores = telem.snapshot?.power_flow?.cores_w;
        const domCoreBarsCount = rawCores && rawCores.length > 0 ? rawCores.length : 4;
        const cachedPads = readQueryCache<GamepadListResult>("gamepad:devices")?.devices ?? [];
        const gamepadIdsAndModels = cachedPads.slice(0, 12).map((d) => ({
          id: d.id,
          kind: d.kind,
          handheld_model: d.handheld_model ?? null,
          transport: d.transport,
        }));
        return {
          has_telemetry: telem.snapshot !== null || telem.topology !== null || telem.powerInfo !== null,
          device_variant: profile.variant,
          stage_active_nodes: stage.activeNodes,
          plugged: stage.plugged,
          reverse_power: stage.reversePower,
          usb_pill_text: cable.pillText,
          core_bars_count: domCoreBarsCount,
          raw_cores_w_count: rawCores?.length ?? 0,
          gamepad_ids_and_models: gamepadIdsAndModels,
          charge_limit_supported: telem.powerInfo?.battery?.charge_limit_supported ?? null,
          sailing_supported: telem.powerInfo?.battery?.sailing_supported ?? null,
        };
      })(),
    },
    user_agent: typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 180) : "",
    recent_errors: recentFrontendErrors.slice(-MAX_FE_ERRORS),
  };
}

function QrSvg({ value, label, size = 128 }: { value: string; label: string; size?: number }) {
  const svg = useMemo(() => {
    try {
      const matrix = encodeQrMatrix(value);
      return qrToSvgPath(matrix, 4);
    } catch {
      return null;
    }
  }, [value]);
  if (!svg) return null;
  return (
    <div className="pt-qr-frame" role="img" aria-label={label}>
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${svg.viewBoxSize} ${svg.viewBoxSize}`}
        shapeRendering="crispEdges"
      >
        <rect width={svg.viewBoxSize} height={svg.viewBoxSize} fill="#ffffff" />
        <path d={svg.d} fill="#0b1016" />
      </svg>
    </div>
  );
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error || "Unknown error");
}

type DeckyInstallCaller = (
  route: string,
  url: string,
  name: string,
  version: string,
  hash: string,
  installType: number,
) => Promise<unknown>;

function getDeckyBackendInstaller(): DeckyInstallCaller | null {
  const backend = (globalThis as { DeckyBackend?: { call?: DeckyInstallCaller } }).DeckyBackend;
  return typeof backend?.call === "function" ? backend.call.bind(backend) : null;
}

function TelemetryOnSvg() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true" data-telemetry-icon="on">
      <path d="M12 2.8L4.6 5.9v5.4c0 5.1 3.2 9.4 7.4 10.9 4.2-1.5 7.4-5.8 7.4-10.9V5.9L12 2.8z" fill="rgba(123, 220, 197, 0.16)" stroke="#7bdcc5" strokeWidth="1.65" strokeLinejoin="round" />
      <path d="M7.2 12.1h2.1l1.3-2.9 2.1 5.4 1.4-2.5h2.7" stroke="#8ff2db" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function TelemetryOffSvg() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true" data-telemetry-icon="off">
      <path d="M12 2.8L4.6 5.9v5.4c0 5.1 3.2 9.4 7.4 10.9 4.2-1.5 7.4-5.8 7.4-10.9V5.9L12 2.8z" stroke="#7d90a5" strokeWidth="1.55" strokeLinejoin="round" opacity="0.72" />
      <path d="M8.2 12.1h7.6" stroke="#7d90a5" strokeWidth="1.45" strokeLinecap="round" opacity="0.55" />
      <path d="M4.3 4.3L19.7 19.7" stroke="#9fb1c4" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

export function UpdatePanel({ visible }: { visible: boolean }) {
  const locale = useLocale();
  const statusQuery = useQuery("updater:status", async () => {
    try {
      return await getUpdateStatus();
    } catch (err) {
      recordFrontendError("updater.status", err);
      throw err;
    }
  }, visible, 0, true);
  const status = statusQuery.data;
  const setStatus = statusQuery.mutate;
  const [busy, setBusy] = useState<"check" | "install" | "mirror" | "restart" | null>(null);
  const [actionError, setError] = useState<string | null>(null);
  const error = actionError ?? statusQuery.error;
  const [showMirror, setShowMirror] = useState(false);
  const [mirrorDraft, setMirrorDraft] = useState<string | null>(null);
  const mirrorInput = mirrorDraft ?? (status?.mirror_prefix || "");
  const mirrorBoxRef = useRef<HTMLDivElement | null>(null);
  const mirrorWrapRef = useRef<HTMLDivElement | null>(null);
  const liftTimersRef = useRef<number[]>([]);
  const inFlightRef = useRef(false);
  const [restarting, setRestarting] = useState(false);
  const [nativePromptVersion, setNativePromptVersion] = useState<string | null>(null);

  useEffect(() => {
    attachGlobalErrorCollectors();
  }, []);

  const clearLiftTimers = () => {
    for (const id of liftTimersRef.current) window.clearTimeout(id);
    liftTimersRef.current = [];
  };

  const liftMirrorAboveKeyboard = (behavior: ScrollBehavior = "smooth") => {
    const box = mirrorBoxRef.current;
    const scroller = box?.closest(".pt-page-scroll") as HTMLElement | null;
    if (!box || !scroller) return;
    const boxRect = box.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    const targetTop = scroller.scrollTop + (boxRect.top - scrollerRect.top) - 20;
    if (typeof scroller.scrollTo === "function") {
      scroller.scrollTo({ top: Math.max(0, targetTop), behavior });
    } else {
      scroller.scrollTop = Math.max(0, targetTop);
    }
  };

  const scheduleMirrorLift = () => {
    clearLiftTimers();
    liftMirrorAboveKeyboard("smooth");
    liftTimersRef.current = [
      window.setTimeout(() => liftMirrorAboveKeyboard("smooth"), 120),
      window.setTimeout(() => liftMirrorAboveKeyboard("smooth"), 360),
    ];
  };

  const mirrorPlaceholder = t("updater.mirrorPlaceholder");

  useEffect(() => {
    const box = mirrorBoxRef.current;
    const settingsRoot = box?.closest(".pt-settings-v3") as HTMLElement | null;
    if (!showMirror) {
      clearLiftTimers();
      return;
    }
    settingsRoot?.classList.add("pt-kb-lift");
    const input = mirrorWrapRef.current?.querySelector("input");
    if (input) {
      input.placeholder = mirrorPlaceholder;
      input.setAttribute("aria-label", t("updater.mirrorLabel"));
    }
    scheduleMirrorLift();
    const onViewportResize = () => liftMirrorAboveKeyboard("auto");
    window.addEventListener("resize", onViewportResize);
    window.visualViewport?.addEventListener("resize", onViewportResize);
    return () => {
      clearLiftTimers();
      window.removeEventListener("resize", onViewportResize);
      window.visualViewport?.removeEventListener("resize", onViewportResize);
      settingsRoot?.classList.remove("pt-kb-lift");
    };
  }, [showMirror, mirrorPlaceholder, locale]);

  const syncAfterError = async (source: string, err: unknown) => {
    recordFrontendError(source, err);
    setError(errorMessage(err));
    try {
      const latest = await getUpdateStatus();
      setStatus(latest);
    } catch {
      // Ignore secondary refresh error
    }
  };

  const backendBusy = Boolean(status?.busy);
  const controlsDisabled = busy !== null || backendBusy;

  useEffect(() => {
    if (!visible || !backendBusy) return;
    let alive = true;
    const id = window.setInterval(() => {
      void getUpdateStatus()
        .then((res) => {
          if (!alive) return;
          setStatus(res);
          if (!res.busy) setError(res.last_error || null);
        })
        .catch(() => undefined);
    }, 1500);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [visible, backendBusy]);

  const handleCheck = async () => {
    if (controlsDisabled || inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy("check");
    setError(null);
    try {
      const res = await checkForUpdates(true);
      setStatus(res);
      if (res.last_error) setError(res.last_error);
    } catch (err) {
      await syncAfterError("updater.check", err);
    } finally {
      inFlightRef.current = false;
      setBusy(null);
    }
  };

  const handleInstall = async () => {
    if (controlsDisabled || inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy("install");
    setError(null);
    setNativePromptVersion(null);
    try {
      const deckyInstall = getDeckyBackendInstaller();
      if (deckyInstall) {
        const handoff = await prepareNativeInstall();
        try {
          await deckyInstall(
            "utilities/install_plugin",
            handoff.url,
            handoff.name,
            handoff.version,
            handoff.sha256,
            4,
          );
          setNativePromptVersion(handoff.version);
          try {
            const latest = await getUpdateStatus();
            setStatus(latest);
          } catch {
            // Ignore secondary refresh error
          }
          return;
        } catch (deckyErr) {
          recordFrontendError("updater.deckyInstallFallback", deckyErr);
        }
      }
      const res = await installUpdate();
      setStatus(res);
      if (res.last_error) setError(res.last_error);
    } catch (err) {
      await syncAfterError("updater.install", err);
    } finally {
      inFlightRef.current = false;
      setBusy(null);
    }
  };

  const handleSaveMirror = async (value: string) => {
    if (controlsDisabled || inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy("mirror");
    setError(null);
    try {
      const res = await setUpdateMirror(value);
      setStatus(res);
      setMirrorDraft(null);
    } catch (err) {
      await syncAfterError("updater.mirror", err);
    } finally {
      inFlightRef.current = false;
      setBusy(null);
    }
  };

  const handleRestart = async () => {
    if (controlsDisabled || inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy("restart");
    setError(null);
    try {
      await restartPluginLoader();
      setRestarting(true);
    } catch (err) {
      await syncAfterError("updater.restart", err);
    } finally {
      inFlightRef.current = false;
      setBusy(null);
    }
  };

  const releaseNotes = status?.latest
    ? (locale === "zh-cn" ? status.latest.notes["zh-cn"] || status.latest.notes.en : status.latest.notes.en || status.latest.notes["zh-cn"])
    : "";

  const versionTag = status?.current_version ? `v${status.current_version}` : "—";

  return (
    <section className="pt-v3-card pt-upd-card" aria-label={t("updater.title")} data-settings-updater="1">
      <div className="pt-v3-head">
        <div className="pt-upd-head-left">
          <FaCloudDownloadAlt size={11} style={{ color: "var(--pt-cyan)", flexShrink: 0 }} aria-hidden="true" />
          <div className="pt-v3-title">{t("updater.title")}</div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
          {status?.update_available && status.latest && (
            <span className="pt-v3-tag gold" data-updater-badge="available">v{status.latest.version}</span>
          )}
          {status?.restart_required && (
            <span className="pt-v3-tag mint" data-updater-badge="installed">{t("updater.installedTag")}</span>
          )}
          <span className="pt-v3-tag">{versionTag}</span>
        </div>
      </div>

      <div className="pt-upd-desc">{t("updater.desc")}</div>

      {backendBusy && (
        <div className="pt-upd-status-line" data-updater-state="busy">
          {status?.busy_op === "install"
            ? t("updater.installing")
            : status?.busy_op === "check"
              ? t("updater.checking")
              : t("updater.busy")}
        </div>
      )}

      {nativePromptVersion && !status?.restart_required && (
        <div className="pt-upd-banner mint" data-updater-state="native-prompt">
          <div className="pt-upd-banner-title">
            {t("updater.nativePrompt", { version: nativePromptVersion })}
          </div>
          <div className="pt-upd-banner-sub">{t("updater.dataPreserved")}</div>
        </div>
      )}

      {status?.restart_required ? (
        <div className="pt-upd-banner mint" data-updater-state="restart">
          <div className="pt-upd-banner-title">
            {restarting
              ? t("updater.restarting")
              : t("updater.installedReady", { version: status.installed_version || "" })}
          </div>
          <div className="pt-upd-banner-sub">{t("updater.dataPreserved")}</div>
        </div>
      ) : status?.update_available && status.latest ? (
        <div className="pt-upd-banner gold" data-updater-state="available">
          <div className="pt-upd-banner-title">
            {t("updater.available", { version: status.latest.version })}
          </div>
          {status.last_source && (
            <div className="pt-upd-banner-sub">{t("updater.source", { source: status.last_source })}</div>
          )}
          {releaseNotes && <div className="pt-upd-notes">{releaseNotes}</div>}
        </div>
      ) : status?.last_checked_at && !error ? (
        <div className="pt-upd-status-line" data-updater-state="up-to-date">
          <span>{t("updater.upToDate")}</span>
          {status.last_source && <span className="pt-v3-tag">{status.last_source}</span>}
        </div>
      ) : null}

      {error && (
        <div className="pt-upd-error" role="alert" data-updater-error="1">{error}</div>
      )}

      <Focusable className="pt-upd-actions" flow-children="row" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_Y}>
        <DialogButton
          className="pt-compact-button"
          disabled={controlsDisabled}
          data-updater-check="1"
          onClick={() => void handleCheck()}
        >
          <FaSyncAlt size={9} style={{ marginRight: 5 }} aria-hidden="true" />
          {busy === "check" ? t("updater.checking") : t("updater.check")}
        </DialogButton>

        {status?.update_available && !status.restart_required && (
          <DialogButton
            className="pt-compact-button pt-upd-primary"
            disabled={controlsDisabled}
            data-updater-install="1"
            onClick={() => void handleInstall()}
          >
            {busy === "install" ? t("updater.installing") : t("updater.install")}
          </DialogButton>
        )}

        {status?.restart_required && !restarting && (
          <DialogButton
            className="pt-compact-button pt-upd-primary"
            disabled={controlsDisabled}
            data-updater-restart="1"
            onClick={() => void handleRestart()}
          >
            <FaRedo size={9} style={{ marginRight: 5 }} aria-hidden="true" />
            {t("updater.restartNow")}
          </DialogButton>
        )}

        <DialogButton
          className="pt-compact-button"
          data-updater-mirror-toggle="1"
          onClick={() => setShowMirror((prev) => !prev)}
        >
          {t("updater.mirrorConfig")}
        </DialogButton>
      </Focusable>

      {showMirror && (
        <div ref={mirrorBoxRef} className="pt-upd-mirror-box" data-updater-mirror-box="1">
          <div className="pt-upd-input-label">{t("updater.mirrorLabel")}</div>
          <div className="pt-upd-desc">{t("updater.mirrorHint")}</div>
          <div className="pt-upd-mirror-status">
            {status?.mirror_prefix
              ? t("updater.mirrorSaved", { url: status.mirror_prefix })
              : t("updater.mirrorDefaultActive")}
          </div>
          <Focusable
            className="pt-upd-input-row"
            flow-children="row"
            navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_Y}
          >
            <div
              ref={mirrorWrapRef}
              className="pt-upd-tf-wrap"
              onFocusCapture={scheduleMirrorLift}
              onClick={scheduleMirrorLift}
              onPointerDown={scheduleMirrorLift}
            >
              <TextField
                value={mirrorInput}
                disabled={controlsDisabled}
                bIsPassword={false}
                onChange={(e) => {
                  setMirrorDraft(e.target.value);
                  liftMirrorAboveKeyboard("auto");
                }}
                {...({ placeholder: mirrorPlaceholder } as Record<string, unknown>)}
              />
            </div>
            <DialogButton
              className="pt-compact-button pt-upd-primary"
              disabled={controlsDisabled}
              data-updater-mirror-save="1"
              onClick={() => void handleSaveMirror(mirrorInput)}
            >
              {t("updater.mirrorSave")}
            </DialogButton>
            {Boolean(mirrorInput || status?.mirror_prefix) && (
              <DialogButton
                className="pt-compact-button"
                disabled={controlsDisabled}
                data-updater-mirror-clear="1"
                onClick={() => void handleSaveMirror("")}
              >
                {t("updater.mirrorClear")}
              </DialogButton>
            )}
          </Focusable>
          <div className="pt-upd-mirror-preview" data-updater-mirror-preview="1">
            {mirrorInput.trim()
              ? t("updater.mirrorPreview", {
                  url: `${mirrorInput.trim().replace(/\/+$/, "")}/${MIRROR_PREVIEW_TARGET}`,
                })
              : t("updater.mirrorExample", {
                  url: `${MIRROR_EXAMPLE_PREFIX}/${MIRROR_PREVIEW_TARGET}`,
                })}
          </div>
        </div>
      )}

    </section>
  );
}

export function TelemetryPanel({ visible }: { visible: boolean }) {
  useLocale();
  const telemetryQuery = useQuery("updater:telemetry-status", async () => {
    try {
      return await getUsageTelemetryStatus();
    } catch (err) {
      recordFrontendError("updater.telemetryStatus", err);
      throw err;
    }
  }, visible, 0, true);
  const telemetryStatus = telemetryQuery.data;
  const setTelemetryStatus = telemetryQuery.mutate;
  const [telemetryBusy, setTelemetryBusy] = useState(false);
  const [showTelemetryDetails, setShowTelemetryDetails] = useState(false);
  const [actionError, setError] = useState<string | null>(null);
  const error = actionError ?? telemetryQuery.error;

  useEffect(() => {
    attachGlobalErrorCollectors();
  }, []);

  const enabled = telemetryStatus?.enabled ?? true;

  const handleToggleTelemetry = async () => {
    if (telemetryBusy) return;
    setTelemetryBusy(true);
    setError(null);
    try {
      const updated = await setUsageTelemetryEnabled(!enabled);
      setTelemetryStatus(updated);
    } catch (err) {
      recordFrontendError("updater.telemetryToggle", err);
      setError(errorMessage(err));
    } finally {
      setTelemetryBusy(false);
    }
  };

  return (
    <section
      className="pt-v3-card pt-telemetry-card"
      aria-label={t("updater.telemetryTitle")}
      data-settings-telemetry="1"
      data-updater-telemetry="1"
    >
      <div className="pt-v3-head">
        <div className="pt-upd-head-left">
          <span className={`pt-telemetry-icon-well${enabled ? " on" : ""}`}>
            {enabled ? <TelemetryOnSvg /> : <TelemetryOffSvg />}
          </span>
          <div className="pt-v3-title">{t("updater.telemetryTitle")}</div>
        </div>
        <Focusable>
          <DialogButton
            className="pt-v3-switch-btn"
            disabled={telemetryBusy}
            aria-pressed={enabled}
            aria-label={t("updater.telemetryTitle")}
            data-updater-telemetry-toggle="1"
            onClick={() => void handleToggleTelemetry()}
          >
            <span
              className={`pt-mini-toggle${enabled ? " on" : ""}`}
              role="switch"
              aria-checked={enabled}
              aria-hidden="true"
            >
              <i />
            </span>
          </DialogButton>
        </Focusable>
      </div>

      <div className="pt-upd-desc">{t("updater.telemetryDesc")}</div>

      {error && (
        <div className="pt-upd-error" role="alert" data-telemetry-error="1">{error}</div>
      )}

      <Focusable>
        <DialogButton
          className="pt-compact-button"
          data-updater-telemetry-disclosure="1"
          aria-expanded={showTelemetryDetails}
          onClick={() => setShowTelemetryDetails((prev) => !prev)}
          style={{ alignSelf: "flex-start" }}
        >
          {showTelemetryDetails ? (
            <FaChevronUp size={8} style={{ marginRight: 5 }} aria-hidden="true" />
          ) : (
            <FaChevronDown size={8} style={{ marginRight: 5 }} aria-hidden="true" />
          )}
          {showTelemetryDetails ? t("updater.telemetryDisclosureHide") : t("updater.telemetryDisclosureShow")}
        </DialogButton>
      </Focusable>

      {showTelemetryDetails && (
        <div className="pt-telemetry-details" data-updater-telemetry-details="1">
          <ul className="pt-telemetry-list">
            <li>{t("updater.telemetryItem1")}</li>
            <li>{t("updater.telemetryItem2")}</li>
            <li>{t("updater.telemetryItem3")}</li>
          </ul>
          {telemetryStatus?.sample_payload && (
            <pre className="pt-telemetry-json" data-updater-telemetry-json="1">
              {JSON.stringify(telemetryStatus.sample_payload, null, 2)}
            </pre>
          )}
        </div>
      )}
    </section>
  );
}

export function DiagnosticsPanel({ visible, isSteamDeck = true }: { visible: boolean; isSteamDeck?: boolean }) {
  const locale = useLocale();
  const ui = useQamUi(powerApp);
  const [report, setReport] = useState<DiagnosticReportResult | null>(null);
  const [uploadResult, setUploadResult] = useState<DiagnosticUploadResult | null>(null);
  const shareQuery = useQuery("diag:share-status", getDiagnosticShareStatus, visible, 0, true);
  const share = shareQuery.data;
  const setShare = shareQuery.mutate;
  const [showLanQr, setShowLanQr] = useState(false);
  const [busy, setBusy] = useState<"upload" | "share" | "export" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const prevLocaleRef = useRef(locale);

  useEffect(() => {
    attachGlobalErrorCollectors();
    if (!visible) {
      void stopDiagnosticShare().catch(() => undefined);
      if (share?.active) setShare({ ...share, active: false, url: null });
      setShowLanQr(false);
      return;
    }
    return () => {
      void stopDiagnosticShare().catch(() => undefined);
    };
  }, [visible]);

  // If the user switches language while LAN QR micro-page is open, refresh it in the new language.
  useEffect(() => {
    const localeChanged = prevLocaleRef.current !== locale;
    prevLocaleRef.current = locale;
    if (!localeChanged || !visible || !showLanQr || !share?.active) return;
    let alive = true;
    const feCtx = { ...buildFrontendContext(locale, ui), reuse_report: true };
    void startDiagnosticShare(600, locale, feCtx)
      .then((res) => { if (alive) setShare(res); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [locale]);

  const handleUpload = async () => {
    setBusy("upload");
    setError(null);
    try {
      if (!readQueryCache<GamepadListResult>("gamepad:devices")) {
        await primeQuery("gamepad:devices", listGamepads).catch(() => undefined);
      }
      const feCtx = buildFrontendContext(locale, ui);
      const autoCategory: DiagnosticCategory = isSteamDeck ? "general" : "hardware";
      const res = await uploadDiagnosticReport(autoCategory, locale, feCtx);
      setUploadResult(res);
      setReport(res.report);
    } catch (err) {
      recordFrontendError("diagnostics.upload", err);
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handleExportLocal = async () => {
    setBusy("export");
    setError(null);
    try {
      if (!readQueryCache<GamepadListResult>("gamepad:devices")) {
        await primeQuery("gamepad:devices", listGamepads).catch(() => undefined);
      }
      const feCtx = buildFrontendContext(locale, ui);
      const generated = await generateDiagnosticReport(locale, feCtx);
      setReport(generated);
    } catch (err) {
      recordFrontendError("diagnostics.export", err);
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handleToggleLanShare = async () => {
    setBusy("share");
    setError(null);
    try {
      if (share?.active && showLanQr) {
        const stopped = await stopDiagnosticShare();
        setShare(stopped);
        setShowLanQr(false);
      } else {
        if (!readQueryCache<GamepadListResult>("gamepad:devices")) {
          await primeQuery("gamepad:devices", listGamepads).catch(() => undefined);
        }
        const feCtx = buildFrontendContext(locale, ui);
        const started = await startDiagnosticShare(600, locale, feCtx);
        setShare(started);
        setShowLanQr(true);
      }
    } catch (err) {
      recordFrontendError("diagnostics.share", err);
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const email = report?.feedback_email || share?.feedback_email || FEEDBACK_EMAIL;
  const activeQrUrl = showLanQr ? (share?.url || null) : null;

  return (
    <section className="pt-v3-card pt-diag-card" aria-label={t("diag.title")} data-settings-diagnostics="1">
      <div className="pt-v3-head">
        <div className="pt-upd-head-left">
          <FaBug size={11} style={{ color: "var(--pt-cyan)", flexShrink: 0 }} aria-hidden="true" />
          <div className="pt-v3-title">{t("diag.title")}</div>
        </div>
        <span className="pt-v3-tag mint">
          <FaShieldAlt size={8} style={{ marginRight: 4 }} aria-hidden="true" />
          {t("diag.sanitized")}
        </span>
      </div>

      <div className="pt-upd-desc">{t("diag.desc")}</div>

      <Focusable className="pt-upd-actions" flow-children="row" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_Y}>
        <DialogButton
          className="pt-compact-button pt-upd-primary"
          disabled={busy !== null}
          data-diag-upload="1"
          onClick={() => void handleUpload()}
        >
          <FaCloudUploadAlt size={10} style={{ marginRight: 5 }} aria-hidden="true" />
          {busy === "upload" ? t("diag.uploading") : t("diag.upload")}
        </DialogButton>

        <DialogButton
          className="pt-compact-button"
          disabled={busy !== null}
          data-diag-share="1"
          onClick={() => void handleToggleLanShare()}
        >
          <FaQrcode size={10} style={{ marginRight: 5 }} aria-hidden="true" />
          {share?.active && showLanQr ? t("diag.stopShare") : t("diag.qrShare")}
        </DialogButton>

        <DialogButton
          className="pt-compact-button"
          disabled={busy !== null}
          data-diag-export-local="1"
          aria-label="~/Downloads/"
          onClick={() => void handleExportLocal()}
        >
          <FaFolderOpen size={10} style={{ marginRight: 5 }} aria-hidden="true" />
          ~/Downloads/
        </DialogButton>
      </Focusable>

      {error && (
        <div className="pt-upd-error" role="alert" data-diag-error="1">{error}</div>
      )}

      {uploadResult && (
        <div className="pt-diag-code-box" data-diag-upload-result="1">
          <div className="pt-diag-code-row">
            <span className="pt-diag-code-label">{t("diag.uploadCodeLabel")}</span>
            <span className="pt-diag-code-val" data-diag-upload-code="1">{uploadResult.code}</span>
          </div>
          <div className="pt-diag-code-hint">
            {t("diag.uploadSuccessHint", { days: uploadResult.retention_days || 90 })}
          </div>
        </div>
      )}

      {report && (
        <div className="pt-diag-summary" data-diag-report="1">
          <div className="pt-diag-row">
            <span className="pt-diag-k">{t("diag.device")}</span>
            <span className="pt-diag-v">{report.summary.device_name} · {report.summary.os_name}</span>
          </div>
          <div className="pt-diag-row">
            <span className="pt-diag-k">{t("diag.sensors")}</span>
            <span className="pt-diag-v">
              {t("diag.sensorCounts", {
                hwmon: report.summary.hwmon_count,
                supply: report.summary.power_supply_count,
                entries: report.summary.sysfs_entry_count,
              })}
            </span>
          </div>
          <div className="pt-diag-row">
            <span className="pt-diag-k">{t("diag.runtime")}</span>
            <span className="pt-diag-v">
              {t("diag.runtimeStats", {
                db: report.summary.db_user_version != null ? `v${report.summary.db_user_version}` : "—",
                errors: report.summary.frontend_error_count ?? 0,
                logs: report.summary.backend_log_count ?? 0,
              })}
            </span>
          </div>
          {report.summary.missing_sensors.length > 0 && (
            <div className="pt-diag-row">
              <span className="pt-diag-k">{t("diag.missing")}</span>
              <span className="pt-diag-v warn">{report.summary.missing_sensors.join(", ")}</span>
            </div>
          )}
          {report.saved_path && (
            <div className="pt-diag-row" data-diag-saved-path="1">
              <span className="pt-diag-k">~/Downloads/</span>
              <span className="pt-diag-v">{report.saved_path}</span>
            </div>
          )}
        </div>
      )}

      {activeQrUrl && (
        <div className="pt-diag-qr-panel" data-diag-qr-panel="lan">
          <QrSvg
            value={activeQrUrl}
            label={t("diag.qrShare")}
            size={122}
          />
          <div className="pt-diag-qr-meta">
            <div className="pt-diag-qr-title">{t("diag.lanQrTitle")}</div>
            <div className="pt-diag-qr-hint">{t("diag.lanQrHint")}</div>
            <div className="pt-diag-qr-url">{share?.url}</div>
          </div>
        </div>
      )}

      {!isSteamDeck && (
        <div className="pt-diag-nondeck-box" data-diag-non-deck-note="1">
          <svg className="pt-diag-nondeck-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2.5" y="6.5" width="19" height="11" rx="3.5" stroke="currentColor" strokeWidth="1.55" />
            <rect x="7.4" y="9" width="9.2" height="6" rx="1" stroke="currentColor" strokeWidth="1.35" />
            <circle cx="5" cy="11" r="0.9" fill="currentColor" />
            <circle cx="19" cy="11" r="0.9" fill="currentColor" />
          </svg>
          <div className="pt-diag-nondeck-text">{t("diag.nonDeckNote")}</div>
        </div>
      )}

      <div className="pt-diag-feedback-bar">
        <div className="pt-diag-email-block">
          <span className="pt-diag-email-label">{t("diag.feedbackEmail")}</span>
          <span className="pt-diag-email-addr" data-diag-email="1">{email}</span>
        </div>
      </div>
    </section>
  );
}
