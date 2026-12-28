import { DialogButton, DialogButtonSecondary, Focusable, TextField } from "@decky/ui";
import { useEffect, useRef, useState } from "react";
import { FaChevronDown, FaChevronUp, FaHome, FaPlug, FaSave, FaShieldAlt } from "react-icons/fa";
import { getHaMqttStatus, setHaMqttConfig, testHaMqttConnection } from "./backend";
import { IconLabel } from "./components";
import { useQuery } from "./data";
import {
  buildHaMqttUpdatePayload,
  draftFromConfig,
  haStateTone,
  isHaMqttDraftDirty,
  validateHaMqttDraft,
  type HaMqttDraft,
} from "./haMqttState";
import { numberLocale, t } from "./i18n";
import type { HaMqttStatus, HaMqttTestResult } from "./types";
import { registerBackendPollFlush, useEditHoldSync } from "./useEditHoldSync";

const INTERVALS = [15, 30, 60] as const;
const HA_MQTT_DRAFT_KEYS: readonly (keyof HaMqttDraft)[] = [
  "enabled",
  "host",
  "port",
  "username",
  "password",
  "clearPassword",
  "intervalSeconds",
  "discoveryPrefix",
  "baseTopic",
  "deviceName",
  "shareGameActivity",
];

type HaMqttFieldSeqs = Record<keyof HaMqttDraft, number>;

function createZeroFieldSeqs(): HaMqttFieldSeqs {
  return {
    enabled: 0,
    host: 0,
    port: 0,
    username: 0,
    password: 0,
    clearPassword: 0,
    intervalSeconds: 0,
    discoveryPrefix: 0,
    baseTopic: 0,
    deviceName: 0,
    shareGameActivity: 0,
  };
}

function mergeDraftAfterSaveOutcome(
  newerDraft: HaMqttDraft,
  confirmed: HaMqttDraft,
  submitFieldSeqs: HaMqttFieldSeqs,
  currentFieldSeqs: HaMqttFieldSeqs,
): HaMqttDraft {
  return {
    enabled: currentFieldSeqs.enabled > submitFieldSeqs.enabled ? newerDraft.enabled : confirmed.enabled,
    host: currentFieldSeqs.host > submitFieldSeqs.host ? newerDraft.host : confirmed.host,
    port: currentFieldSeqs.port > submitFieldSeqs.port ? newerDraft.port : confirmed.port,
    username: currentFieldSeqs.username > submitFieldSeqs.username ? newerDraft.username : confirmed.username,
    password: currentFieldSeqs.password > submitFieldSeqs.password ? newerDraft.password : confirmed.password,
    clearPassword:
      currentFieldSeqs.clearPassword > submitFieldSeqs.clearPassword
        ? newerDraft.clearPassword
        : confirmed.clearPassword,
    intervalSeconds:
      currentFieldSeqs.intervalSeconds > submitFieldSeqs.intervalSeconds
        ? newerDraft.intervalSeconds
        : confirmed.intervalSeconds,
    discoveryPrefix:
      currentFieldSeqs.discoveryPrefix > submitFieldSeqs.discoveryPrefix
        ? newerDraft.discoveryPrefix
        : confirmed.discoveryPrefix,
    baseTopic: currentFieldSeqs.baseTopic > submitFieldSeqs.baseTopic ? newerDraft.baseTopic : confirmed.baseTopic,
    deviceName:
      currentFieldSeqs.deviceName > submitFieldSeqs.deviceName ? newerDraft.deviceName : confirmed.deviceName,
    shareGameActivity:
      currentFieldSeqs.shareGameActivity > submitFieldSeqs.shareGameActivity
        ? newerDraft.shareGameActivity
        : confirmed.shareGameActivity,
  };
}

export function sameHaMqttDraft(a: HaMqttDraft | null, b: HaMqttDraft | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.enabled === b.enabled &&
    a.host === b.host &&
    a.port === b.port &&
    a.username === b.username &&
    a.password === b.password &&
    a.clearPassword === b.clearPassword &&
    a.intervalSeconds === b.intervalSeconds &&
    a.discoveryPrefix === b.discoveryPrefix &&
    a.baseTopic === b.baseTopic &&
    a.deviceName === b.deviceName &&
    a.shareGameActivity === b.shareGameActivity
  );
}

function formatPublishTime(ts: number | null): string {
  if (!ts || !Number.isFinite(ts)) return "";
  try {
    return new Date(ts * 1000).toLocaleTimeString(numberLocale(), {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "";
  }
}

export function HaMqttSettingsPanel({ visible }: { visible: boolean }) {
  const query = useQuery("ha-mqtt-status", getHaMqttStatus, visible, 5000);
  const draftHold = useEditHoldSync<HaMqttDraft>(null, sameHaMqttDraft);
  const { dispatch } = draftHold;
  const draft = draftHold.state.shown;
  const cardRef = useRef<HTMLElement | null>(null);
  const editSeqRef = useRef(0);
  const fieldSeqRef = useRef<HaMqttFieldSeqs>(createZeroFieldSeqs());
  const [expanded, setExpanded] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [testResult, setTestResult] = useState<HaMqttTestResult | null>(null);

  const status = query.data;
  const statusRef = useRef<HaMqttStatus | null>(status);
  statusRef.current = status;
  const mutateRef = useRef(query.mutate);
  mutateRef.current = query.mutate;

  useEffect(() => {
    if (!status) return;
    dispatch({
      type: "poll_tick",
      value: draftFromConfig(status.config),
      now: Date.now(),
    });
  }, [status, dispatch]);

  useEffect(() => {
    if (!visible) return;
    return registerBackendPollFlush(async () => {
      const latest = await getHaMqttStatus();
      mutateRef.current(latest);
      dispatch({
        type: "poll_tick",
        value: draftFromConfig(latest.config),
        now: Date.now(),
      });
    }, "ha-mqtt");
  }, [visible, dispatch]);

  function editDraft(nextDraft: HaMqttDraft) {
    editSeqRef.current += 1;
    const prevShown = draftHold.stateRef.current.shown;
    for (const k of HA_MQTT_DRAFT_KEYS) {
      if (!prevShown || !Object.is(prevShown[k], nextDraft[k])) {
        fieldSeqRef.current[k] = editSeqRef.current;
      }
    }
    if (draftHold.stateRef.current.phase !== "editing") {
      const baseline = statusRef.current
        ? draftFromConfig(statusRef.current.config)
        : (prevShown ?? nextDraft);
      dispatch({ type: "start_edit", current: baseline });
    }
    dispatch({ type: "step_draft", value: nextDraft });
  }

  const dirty = status && draft ? isHaMqttDraftDirty(draft, status.config) : false;

  async function saveDraft(submittedDraft: HaMqttDraft) {
    const validation = validateHaMqttDraft(submittedDraft, submittedDraft.enabled);
    if (validation) {
      setFormError(t(validation));
      return;
    }
    const submitSeq = editSeqRef.current;
    const submitFieldSeqs: HaMqttFieldSeqs = { ...fieldSeqRef.current };
    const priorConfirmed = statusRef.current
      ? draftFromConfig(statusRef.current.config)
      : undefined;
    if (priorConfirmed && draftHold.stateRef.current.baseline === null) {
      dispatch({ type: "start_edit", current: priorConfirmed });
    }
    dispatch({ type: "commit", value: submittedDraft, holdMs: 3000, now: Date.now() });
    setSaving(true);
    setFormError(null);
    setSavedNotice(false);
    try {
      const updated = await setHaMqttConfig(buildHaMqttUpdatePayload(submittedDraft));
      const confirmed = draftFromConfig(updated.config);
      statusRef.current = updated;
      mutateRef.current(updated);
      if (editSeqRef.current === submitSeq) {
        dispatch({ type: "commit", value: confirmed, holdMs: 3000, now: Date.now() });
        setSavedNotice(true);
      } else {
        // User continued editing while this save was in flight: advance baseline and reconcile per-field drafts.
        const newerDraft = draftHold.stateRef.current.shown;
        dispatch({ type: "poll_tick", value: confirmed, now: Date.now() });
        if (newerDraft) {
          const merged = mergeDraftAfterSaveOutcome(
            newerDraft,
            confirmed,
            submitFieldSeqs,
            fieldSeqRef.current,
          );
          if (!sameHaMqttDraft(merged, confirmed)) {
            dispatch({ type: "start_edit", current: confirmed });
            dispatch({ type: "step_draft", value: merged });
          } else {
            dispatch({ type: "commit", value: confirmed, holdMs: 3000, now: Date.now() });
          }
        }
      }
      query.refresh();
    } catch (e) {
      const confirmed = statusRef.current
        ? draftFromConfig(statusRef.current.config)
        : undefined;
      if (editSeqRef.current === submitSeq) {
        dispatch({ type: "commit_failed", confirmedValue: confirmed });
      } else if (confirmed) {
        const newerDraft = draftHold.stateRef.current.shown;
        if (newerDraft) {
          const merged = mergeDraftAfterSaveOutcome(
            newerDraft,
            confirmed,
            submitFieldSeqs,
            fieldSeqRef.current,
          );
          dispatch({ type: "commit_failed", confirmedValue: confirmed });
          if (!sameHaMqttDraft(merged, confirmed)) {
            dispatch({ type: "start_edit", current: confirmed });
            dispatch({ type: "step_draft", value: merged });
          }
        } else {
          dispatch({ type: "commit_failed", confirmedValue: confirmed });
        }
      }
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleEnabled() {
    if (!draft) return;
    const nextEnabled = !draft.enabled;
    const nextDraft = { ...draft, enabled: nextEnabled };
    setTestResult(null);
    setSavedNotice(false);
    if (nextEnabled && !draft.host.trim()) {
      editDraft(nextDraft);
      setExpanded(true);
      setFormError(t("ha.errHostRequired"));
      return;
    }
    if (nextEnabled) setExpanded(true);
    await saveDraft(nextDraft);
  }

  async function handleTest() {
    if (!draft) return;
    const validation = validateHaMqttDraft(draft, true);
    if (validation) {
      setFormError(t(validation));
      setTestResult(null);
      return;
    }
    setTesting(true);
    setFormError(null);
    setTestResult(null);
    try {
      const res = await testHaMqttConnection(buildHaMqttUpdatePayload(draft));
      setTestResult(res);
    } catch (e) {
      setTestResult({
        ok: false,
        latency_ms: null,
        error: e instanceof Error ? e.message : String(e),
        broker: `${draft.host.trim()}:${draft.port.trim() || "1883"}`,
      });
    } finally {
      setTesting(false);
    }
  }

  const stateKey =
    status?.state === "connected"
      ? "ha.stateConnected"
      : status?.state === "connecting"
        ? "ha.stateConnecting"
        : status?.state === "error"
          ? "ha.stateError"
          : "ha.stateDisabled";
  const tone = status ? haStateTone(status.state) : "muted";
  const lastPub = formatPublishTime(status?.last_publish_at ?? null);

  useEffect(() => {
    if (expanded) {
      requestAnimationFrame(() => cardRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
    }
  }, [expanded]);

  return (
    <section ref={cardRef} className="pt-v3-card pt-ha-card" aria-labelledby="pt-ha-title">
      <style>{`
        .pt-ha-card { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
        .pt-ha-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .pt-ha-head-left { display: flex; align-items: center; gap: 6px; min-width: 0; }
        .pt-ha-head-right { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
        .pt-ha-title { margin: 0; font-size: 10.5px; line-height: 1.25; font-weight: 800; color: #eef4fa; letter-spacing: 0.03em; }
        .pt-ha-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 5px 8px; font-size: 9px; color: var(--pt-muted); }
        .pt-ha-meta code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 8.5px; color: #b7c9dc; background: rgba(255,255,255,0.05); padding: 1px 5px; border-radius: 4px; }
        .pt-ha-form { display: flex; flex-direction: column; gap: 7px; padding-top: 7px; border-top: 1px solid rgba(255,255,255,0.07); }
        .pt-ha-grid { display: grid; grid-template-columns: 1.6fr 0.7fr; gap: 6px; }
        .pt-ha-grid-even { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
        .pt-ha-field { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
        .pt-ha-field label, .pt-ha-label { font-size: 8.5px; font-weight: 700; color: #9cb0c5; letter-spacing: 0.02em; }
        .pt-ha-field input { box-sizing: border-box; width: 100%; font-size: 10.5px; padding: 5px 7px; border-radius: 6px; background: rgba(6, 10, 16, 0.72); border: 1px solid rgba(255,255,255,0.12); color: #eef4fa; }
        .pt-ha-field input:focus { outline: none; border-color: rgba(123, 220, 197, 0.85); box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.35); }
        .pt-ha-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .pt-ha-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; padding-top: 6px; border-top: 1px solid rgba(255,255,255,0.06); }
        .pt-ha-actions-right { display: flex; align-items: center; gap: 6px; }
        .pt-ha-feedback { font-size: 9px; line-height: 1.35; padding: 5px 7px; border-radius: 6px; }
        .pt-ha-feedback.ok { background: rgba(74, 222, 128, 0.1); border: 1px solid rgba(74, 222, 128, 0.3); color: #86efac; }
        .pt-ha-feedback.err { background: rgba(248, 113, 113, 0.1); border: 1px solid rgba(248, 113, 113, 0.3); color: #fca5a5; }
        .pt-ha-pass-row { display: flex; align-items: center; justify-content: space-between; gap: 4px; min-height: 20px; }
        .pt-fullpage button.pt-ha-link-btn.DialogButton { min-height: 20px !important; padding: 2px 6px !important; font-size: 8.5px !important; border-radius: 6px !important; }
      `}</style>

      <header className="pt-ha-head">
        <div className="pt-ha-head-left">
          <h2 id="pt-ha-title" className="pt-ha-title">
            <IconLabel icon={FaHome}>{t("ha.title")}</IconLabel>
          </h2>
          <span className={`pt-v3-tag${tone === "mint" ? " mint" : tone === "cyan" ? " cyan" : tone === "amber" ? " amber" : ""}`} data-ha-state={status?.state ?? "loading"}>
            {t(stateKey)}
          </span>
        </div>
        <Focusable className="pt-ha-head-right" flow-children="row">
          <Focusable>
            <DialogButtonSecondary
              className="pt-compact-button pt-ha-link-btn"
              aria-expanded={expanded}
              aria-label={t("ha.configure")}
              data-ha-expand="1"
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? <FaChevronUp size={9} aria-hidden="true" /> : <FaChevronDown size={9} aria-hidden="true" />}
              <span style={{ marginLeft: 4 }}>{t("ha.configure")}</span>
            </DialogButtonSecondary>
          </Focusable>
          {draft && (
            <Focusable>
              <DialogButton
                className="pt-v3-switch-btn"
                aria-pressed={draft.enabled}
                aria-label={t("ha.enable")}
                data-ha-enable="1"
                disabled={saving}
                onClick={() => { void handleToggleEnabled(); }}
              >
                <span className={`pt-mini-toggle${draft.enabled ? " on" : ""}`} role="switch" aria-checked={draft.enabled} aria-hidden="true"><i /></span>
              </DialogButton>
            </Focusable>
          )}
        </Focusable>
      </header>

      <div className="pt-ha-meta">
        <span>{t("ha.lanOnly")}</span>
        {status && (
          <>
            <span>·</span>
            <span>{t("ha.entitiesCount", { count: status.entity_count })}</span>
            {status.config.enabled && (
              <>
                <span>·</span>
                <code>{status.base_topic_effective}</code>
              </>
            )}
            {lastPub && (
              <>
                <span>·</span>
                <span>{t("ha.lastSync", { time: lastPub })}</span>
              </>
            )}
          </>
        )}
      </div>

      {status?.last_error && (
        <div className="pt-ha-feedback err" role="alert" data-ha-runtime-error="1">
          {status.last_error}
        </div>
      )}

      {query.error && !status && (
        <div className="pt-ha-feedback err" role="alert">
          {query.error}
        </div>
      )}

      {expanded && draft && status && (
        <Focusable className="pt-ha-form" flow-children="column">
          <Focusable className="pt-ha-grid" flow-children="row">
            <div className="pt-ha-field">
              <span className="pt-ha-label">{t("ha.host")}</span>
              <TextField
                aria-label={t("ha.host")}
                value={draft.host}
                tooltip="192.168.1.100"
                onChange={(e) => {
                  editDraft({ ...draft, host: e.target.value });
                  setFormError(null);
                  setSavedNotice(false);
                }}
              />
            </div>
            <div className="pt-ha-field">
              <span className="pt-ha-label">{t("ha.port")}</span>
              <TextField
                aria-label={t("ha.port")}
                mustBeNumeric
                value={draft.port}
                tooltip="1883"
                onChange={(e) => {
                  editDraft({ ...draft, port: e.target.value });
                  setFormError(null);
                  setSavedNotice(false);
                }}
              />
            </div>
          </Focusable>

          <Focusable className="pt-ha-grid-even" flow-children="row">
            <div className="pt-ha-field">
              <div className="pt-ha-pass-row"><span className="pt-ha-label">{t("ha.username")}</span></div>
              <TextField
                aria-label={t("ha.username")}
                value={draft.username}
                tooltip={t("ha.optional")}
                onChange={(e) => {
                  editDraft({ ...draft, username: e.target.value });
                  setSavedNotice(false);
                }}
              />
            </div>
            <div className="pt-ha-field">
              <div className="pt-ha-pass-row">
                <span className="pt-ha-label">{t("ha.password")}{status.config.has_password && !draft.clearPassword ? ` · ${t("ha.passwordSaved")}` : ""}</span>
                {status.config.has_password && !draft.clearPassword && (
                  <Focusable>
                    <DialogButtonSecondary
                      className="pt-compact-button pt-ha-link-btn"
                      aria-label={t("ha.clearPassword")}
                      data-ha-clear-pass="1"
                      onClick={() => {
                        editDraft({ ...draft, password: "", clearPassword: true });
                        setSavedNotice(false);
                      }}
                    >
                      {t("ha.clearPassword")}
                    </DialogButtonSecondary>
                  </Focusable>
                )}
              </div>
              <TextField
                aria-label={t("ha.password")}
                bIsPassword
                value={draft.password}
                tooltip={
                  status.config.has_password && !draft.clearPassword
                    ? t("ha.passwordSaved")
                    : t("ha.optional")
                }
                onChange={(e) => {
                  editDraft({ ...draft, password: e.target.value, clearPassword: false });
                  setSavedNotice(false);
                }}
              />
            </div>
          </Focusable>

          <div className="pt-ha-row">
            <span className="pt-ha-label">{t("ha.interval")}</span>
            <Focusable className="pt-v3-seg" flow-children="row" role="group" aria-label={t("ha.interval")}>
              {INTERVALS.map((sec) => (
                <Focusable key={sec}>
                  <DialogButton
                    className={`pt-compact-button${draft.intervalSeconds === sec ? " on" : ""}`}
                    aria-pressed={draft.intervalSeconds === sec}
                    onClick={() => {
                      editDraft({ ...draft, intervalSeconds: sec });
                      setSavedNotice(false);
                    }}
                  >
                    {sec}s
                  </DialogButton>
                </Focusable>
              ))}
            </Focusable>
          </div>

          <div className="pt-ha-row">
            <div style={{ minWidth: 0 }}>
              <div className="pt-ha-label" style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <FaShieldAlt size={9} aria-hidden="true" style={{ color: "var(--pt-cyan)" }} />
                <span>{t("ha.shareGames")}</span>
              </div>
              <div style={{ fontSize: 8.5, color: "var(--pt-muted)", marginTop: 1 }}>
                {t("ha.shareGamesDesc")}
              </div>
            </div>
            <Focusable>
              <DialogButton
                className="pt-v3-switch-btn"
                aria-pressed={draft.shareGameActivity}
                aria-label={t("ha.shareGames")}
                data-ha-share-games="1"
                onClick={() => {
                  editDraft({ ...draft, shareGameActivity: !draft.shareGameActivity });
                  setSavedNotice(false);
                }}
              >
                <span className={`pt-mini-toggle${draft.shareGameActivity ? " on" : ""}`} role="switch" aria-checked={draft.shareGameActivity} aria-hidden="true"><i /></span>
              </DialogButton>
            </Focusable>
          </div>

          {showAdvanced && (
            <Focusable className="pt-ha-grid-even" flow-children="row">
              <div className="pt-ha-field">
                <span className="pt-ha-label">{t("ha.deviceName")}</span>
                <TextField
                  aria-label={t("ha.deviceName")}
                  value={draft.deviceName}
                  onChange={(e) => {
                    editDraft({ ...draft, deviceName: e.target.value });
                    setSavedNotice(false);
                  }}
                />
              </div>
              <div className="pt-ha-field">
                <span className="pt-ha-label">{t("ha.discoveryPrefix")}</span>
                <TextField
                  aria-label={t("ha.discoveryPrefix")}
                  value={draft.discoveryPrefix}
                  onChange={(e) => {
                    editDraft({ ...draft, discoveryPrefix: e.target.value });
                    setSavedNotice(false);
                  }}
                />
              </div>
              <div className="pt-ha-field" style={{ gridColumn: "1 / -1" }}>
                <span className="pt-ha-label">{t("ha.baseTopic")}</span>
                <TextField
                  aria-label={t("ha.baseTopic")}
                  value={draft.baseTopic}
                  onChange={(e) => {
                    editDraft({ ...draft, baseTopic: e.target.value });
                    setSavedNotice(false);
                  }}
                />
              </div>
            </Focusable>
          )}

          {formError && (
            <div className="pt-ha-feedback err" role="alert" data-ha-form-error="1">
              {formError}
            </div>
          )}

          {testResult && (
            <div
              className={`pt-ha-feedback ${testResult.ok ? "ok" : "err"}`}
              role={testResult.ok ? "status" : "alert"}
              data-ha-test-result={testResult.ok ? "ok" : "err"}
            >
              {testResult.ok
                ? t("ha.testOk", { broker: testResult.broker, ms: testResult.latency_ms ?? 0 })
                : t("ha.testFail", { error: testResult.error ?? "unknown error" })}
            </div>
          )}

          {savedNotice && !formError && (
            <div className="pt-ha-feedback ok" role="status" data-ha-saved="1">
              {t("ha.saved")}
            </div>
          )}

          <Focusable className="pt-ha-actions" flow-children="row">
            <Focusable>
              <DialogButtonSecondary
                className="pt-compact-button pt-ha-link-btn"
                aria-expanded={showAdvanced}
                onClick={() => setShowAdvanced((v) => !v)}
              >
                {t("ha.advanced")}
              </DialogButtonSecondary>
            </Focusable>
            <Focusable className="pt-ha-actions-right" flow-children="row">
              <Focusable>
                <DialogButtonSecondary
                  className="pt-compact-button"
                  disabled={testing || saving}
                  data-ha-test="1"
                  onClick={() => { void handleTest(); }}
                >
                  <IconLabel icon={FaPlug}>{testing ? t("ha.testing") : t("ha.test")}</IconLabel>
                </DialogButtonSecondary>
              </Focusable>
              <Focusable>
                <DialogButton
                  className={`pt-compact-button${dirty ? " on" : ""}`}
                  disabled={saving || testing}
                  data-ha-save="1"
                  onClick={() => { void saveDraft(draft); }}
                >
                  <IconLabel icon={FaSave}>{saving ? t("ha.saving") : t("ha.save")}</IconLabel>
                </DialogButton>
              </Focusable>
            </Focusable>
          </Focusable>
        </Focusable>
      )}
    </section>
  );
}
