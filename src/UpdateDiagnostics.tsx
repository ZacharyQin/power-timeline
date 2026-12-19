import { DialogButton, Focusable, NavEntryPositionPreferences, Navigation, TextField } from "@decky/ui";
import { useEffect, useMemo, useState } from "react";
import { FaBug, FaCloudDownloadAlt, FaEnvelope, FaExternalLinkAlt, FaQrcode, FaRedo, FaShieldAlt, FaSyncAlt } from "react-icons/fa";
import {
  checkForUpdates,
  generateDiagnosticReport,
  getDiagnosticShareStatus,
  getUpdateStatus,
  installUpdate,
  restartPluginLoader,
  setUpdateMirror,
  startDiagnosticShare,
  stopDiagnosticShare,
} from "./backend";
import { t, useLocale } from "./i18n";
import { encodeQrMatrix, qrToSvgPath } from "./qrCode";
import type { DiagnosticReportResult, DiagnosticShareStatus, UpdateStatus } from "./types";

const FEEDBACK_EMAIL = "eliasjohnston2732@gmail.com";
const FEEDBACK_ISSUE_URL = "https://github.com/ZacharyQin/power-timeline/issues/new";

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

function formatSizeKiB(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

export function UpdatePanel({ visible }: { visible: boolean }) {
  const locale = useLocale();
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [busy, setBusy] = useState<"check" | "install" | "mirror" | "restart" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showMirror, setShowMirror] = useState(false);
  const [mirrorInput, setMirrorInput] = useState("");
  const [restarting, setRestarting] = useState(false);

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    void getUpdateStatus()
      .then((res) => {
        if (!alive) return;
        setStatus(res);
        setMirrorInput(res.mirror_prefix || "");
      })
      .catch((err) => {
        if (alive) setError(errorMessage(err));
      });
    return () => { alive = false; };
  }, [visible]);

  const handleCheck = async () => {
    setBusy("check");
    setError(null);
    try {
      const res = await checkForUpdates(true);
      setStatus(res);
      if (res.last_error) setError(res.last_error);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handleInstall = async () => {
    setBusy("install");
    setError(null);
    try {
      const res = await installUpdate();
      setStatus(res);
      if (res.last_error) setError(res.last_error);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handleSaveMirror = async (value: string) => {
    setBusy("mirror");
    setError(null);
    try {
      const res = await setUpdateMirror(value);
      setStatus(res);
      setMirrorInput(res.mirror_prefix || "");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handleRestart = async () => {
    setBusy("restart");
    setError(null);
    try {
      await restartPluginLoader();
      setRestarting(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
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
          disabled={busy !== null}
          data-updater-check="1"
          onClick={() => void handleCheck()}
        >
          <FaSyncAlt size={9} style={{ marginRight: 5 }} aria-hidden="true" />
          {busy === "check" ? t("updater.checking") : t("updater.check")}
        </DialogButton>

        {status?.update_available && !status.restart_required && (
          <DialogButton
            className="pt-compact-button pt-upd-primary"
            disabled={busy !== null}
            data-updater-install="1"
            onClick={() => void handleInstall()}
          >
            {busy === "install" ? t("updater.installing") : t("updater.install")}
          </DialogButton>
        )}

        {status?.restart_required && !restarting && (
          <DialogButton
            className="pt-compact-button pt-upd-primary"
            disabled={busy !== null}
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
        <div className="pt-upd-mirror-box" data-updater-mirror-box="1">
          <div className="pt-upd-desc">{t("updater.mirrorHint")}</div>
          <TextField
            label={t("updater.mirrorLabel")}
            value={mirrorInput}
            onChange={(e) => setMirrorInput(e.target.value)}
          />
          <Focusable className="pt-upd-actions" flow-children="row" navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_Y}>
            <DialogButton
              className="pt-compact-button"
              disabled={busy !== null}
              data-updater-mirror-save="1"
              onClick={() => void handleSaveMirror(mirrorInput)}
            >
              {t("updater.mirrorSave")}
            </DialogButton>
            {Boolean(mirrorInput || status?.mirror_prefix) && (
              <DialogButton
                className="pt-compact-button"
                disabled={busy !== null}
                data-updater-mirror-clear="1"
                onClick={() => void handleSaveMirror("")}
              >
                {t("updater.mirrorClear")}
              </DialogButton>
            )}
          </Focusable>
        </div>
      )}
    </section>
  );
}

export function DiagnosticsPanel({ visible }: { visible: boolean }) {
  const [report, setReport] = useState<DiagnosticReportResult | null>(null);
  const [share, setShare] = useState<DiagnosticShareStatus | null>(null);
  const [qrMode, setQrMode] = useState<"none" | "lan" | "email">("none");
  const [busy, setBusy] = useState<"generate" | "share" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) {
      void stopDiagnosticShare().catch(() => undefined);
      setShare((prev) => (prev ? { ...prev, active: false, url: null } : prev));
      setQrMode((prev) => (prev === "lan" ? "none" : prev));
      return;
    }
    let alive = true;
    void getDiagnosticShareStatus()
      .then((res) => { if (alive) setShare(res); })
      .catch(() => undefined);
    return () => {
      alive = false;
      void stopDiagnosticShare().catch(() => undefined);
    };
  }, [visible]);

  const handleGenerate = async () => {
    setBusy("generate");
    setError(null);
    try {
      const res = await generateDiagnosticReport();
      setReport(res);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handleToggleLanShare = async () => {
    setBusy("share");
    setError(null);
    try {
      if (share?.active && qrMode === "lan") {
        const stopped = await stopDiagnosticShare();
        setShare(stopped);
        setQrMode("none");
      } else {
        if (!report) {
          const generated = await generateDiagnosticReport();
          setReport(generated);
        }
        const started = await startDiagnosticShare(600);
        setShare(started);
        setQrMode("lan");
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handleToggleEmailQr = () => {
    setQrMode((prev) => (prev === "email" ? "none" : "email"));
  };

  const email = report?.feedback_email || share?.feedback_email || FEEDBACK_EMAIL;
  const issueUrl = report?.issue_url || share?.issue_url || FEEDBACK_ISSUE_URL;
  const emailQrPayload = `mailto:${email}?subject=${encodeURIComponent("[PowerTimeline] Feedback")}`;
  const activeQrUrl = qrMode === "lan" ? (share?.url || null) : qrMode === "email" ? emailQrPayload : null;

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
          className="pt-compact-button"
          disabled={busy !== null}
          data-diag-generate="1"
          onClick={() => void handleGenerate()}
        >
          {busy === "generate" ? t("diag.generating") : t("diag.generate")}
        </DialogButton>

        <DialogButton
          className="pt-compact-button pt-upd-primary"
          disabled={busy !== null}
          data-diag-share="1"
          onClick={() => void handleToggleLanShare()}
        >
          <FaQrcode size={10} style={{ marginRight: 5 }} aria-hidden="true" />
          {share?.active && qrMode === "lan" ? t("diag.stopShare") : t("diag.qrShare")}
        </DialogButton>

        <DialogButton
          className="pt-compact-button"
          data-diag-email-qr="1"
          onClick={handleToggleEmailQr}
        >
          <FaEnvelope size={9} style={{ marginRight: 5 }} aria-hidden="true" />
          {qrMode === "email" ? t("diag.hideEmailQr") : t("diag.emailQr")}
        </DialogButton>
      </Focusable>

      {error && (
        <div className="pt-upd-error" role="alert" data-diag-error="1">{error}</div>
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
          {report.summary.missing_sensors.length > 0 && (
            <div className="pt-diag-row">
              <span className="pt-diag-k">{t("diag.missing")}</span>
              <span className="pt-diag-v warn">{report.summary.missing_sensors.join(", ")}</span>
            </div>
          )}
          <div className="pt-diag-path" data-diag-saved-path="1">
            {t("diag.savedTo", { path: report.saved_path, size: formatSizeKiB(report.size_bytes) })}
          </div>
        </div>
      )}

      {activeQrUrl && (
        <div className="pt-diag-qr-panel" data-diag-qr-panel={qrMode}>
          <QrSvg
            value={activeQrUrl}
            label={qrMode === "lan" ? t("diag.qrShare") : t("diag.emailQr")}
            size={122}
          />
          <div className="pt-diag-qr-meta">
            <div className="pt-diag-qr-title">
              {qrMode === "lan" ? t("diag.lanQrTitle") : t("diag.emailQrTitle")}
            </div>
            <div className="pt-diag-qr-hint">
              {qrMode === "lan" ? t("diag.lanQrHint") : t("diag.emailQrHint")}
            </div>
            <div className="pt-diag-qr-url">{qrMode === "lan" ? share?.url : email}</div>
          </div>
        </div>
      )}

      <div className="pt-diag-feedback-bar">
        <div className="pt-diag-email-block">
          <span className="pt-diag-email-label">{t("diag.feedbackEmail")}</span>
          <span className="pt-diag-email-addr" data-diag-email="1">{email}</span>
        </div>
        <Focusable>
          <DialogButton
            className="pt-compact-button"
            data-diag-issue="1"
            onClick={() => Navigation.NavigateToExternalWeb?.(issueUrl)}
          >
            <FaExternalLinkAlt size={8} style={{ marginRight: 4 }} aria-hidden="true" />
            {t("diag.githubIssue")}
          </DialogButton>
        </Focusable>
      </div>
    </section>
  );
}
