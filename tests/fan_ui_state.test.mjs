import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
  deriveFanUiModel,
  evaluateFanToastDecision,
  fanToneCssVar,
  fanUnsupported,
  resolveFanNotice,
} from "../src/fanUiState.ts";
import { en } from "../src/locales/en.ts";
import { es } from "../src/locales/es.ts";
import { ja } from "../src/locales/ja.ts";
import { ko } from "../src/locales/ko.ts";
import { pt } from "../src/locales/pt.ts";
import { zhCn } from "../src/locales/zh-cn.ts";
import { zhTw } from "../src/locales/zh-tw.ts";

const root = resolve(import.meta.dirname, "..");

function makeStatus(overrides = {}) {
  return {
    available: true,
    mode: "automatic",
    phase: "automatic",
    target_rpm: 0,
    actual_rpm: 3100,
    fault: false,
    original_mode: "os",
    reason: null,
    owner_hint: null,
    error: null,
    updated_at: 1793318400,
    ...overrides,
  };
}

test("accurate attribution maps download_mode, service_transition, fantastic, fancontrol, and generic external targets to distinct notices and badges", () => {
  const dl = deriveFanUiModel({
    status: makeStatus({ mode: null, phase: "conflict", reason: "download_mode", target_rpm: 2000 }),
  });
  assert.equal(dl.tabsDisabled, true);
  assert.equal(dl.selectedTab, null);
  assert.equal(dl.modeLabelKey, "fan.modeDownload");
  assert.equal(dl.stateLabelKey, "fan.stateSystemOwned");
  assert.equal(dl.stateTone, "blue");
  assert.deepEqual(dl.inlineNotice, { tone: "info", key: "fan.downloadModeRpm", params: { rpm: 2000 } });

  const dlNoRpm = resolveFanNotice(
    makeStatus({ mode: null, phase: "conflict", reason: "download_mode", target_rpm: 0 }),
  );
  assert.deepEqual(dlNoRpm, { tone: "info", key: "fan.downloadMode" });

  const tr = deriveFanUiModel({
    status: makeStatus({ mode: null, phase: "conflict", reason: "service_transition", target_rpm: 3500 }),
  });
  assert.equal(tr.tabsDisabled, true);
  assert.equal(tr.modeLabelKey, "fan.modeTransition");
  assert.equal(tr.stateLabelKey, "fan.stateSwitching");
  assert.deepEqual(tr.inlineNotice, { tone: "info", key: "fan.serviceTransition" });

  const fantastic = deriveFanUiModel({
    status: makeStatus({
      mode: null,
      phase: "conflict",
      reason: "external_control",
      owner_hint: "fantastic",
      target_rpm: 4200,
    }),
  });
  assert.equal(fantastic.tabsDisabled, true);
  assert.equal(fantastic.modeLabelKey, "fan.modeExternal");
  assert.equal(fantastic.stateLabelKey, "fan.stateYielded");
  assert.equal(fantastic.stateTone, "warn");
  assert.deepEqual(fantastic.inlineNotice, {
    tone: "info",
    key: "fan.externalFantasticRpm",
    params: { rpm: 4200 },
  });
  assert.deepEqual(
    resolveFanNotice(
      makeStatus({ mode: null, phase: "conflict", reason: "external_control", owner_hint: "fantastic", target_rpm: 0 }),
    ),
    { tone: "info", key: "fan.externalFantastic" },
  );

  const daemon = deriveFanUiModel({
    status: makeStatus({
      mode: null,
      phase: "conflict",
      reason: "external_control",
      owner_hint: "fancontrol",
      target_rpm: 3800,
    }),
  });
  assert.deepEqual(daemon.inlineNotice, {
    tone: "info",
    key: "fan.externalDaemonRpm",
    params: { rpm: 3800 },
  });
  assert.deepEqual(
    resolveFanNotice(
      makeStatus({ mode: null, phase: "conflict", reason: "external_control", owner_hint: "fancontrol", target_rpm: 0 }),
    ),
    { tone: "info", key: "fan.externalDaemon" },
  );

  const genericExt = deriveFanUiModel({
    status: makeStatus({
      mode: null,
      phase: "conflict",
      reason: "external_control",
      owner_hint: null,
      target_rpm: 5000,
    }),
  });
  assert.deepEqual(genericExt.inlineNotice, {
    tone: "info",
    key: "fan.externalControlRpm",
    params: { rpm: 5000 },
  });
  assert.deepEqual(
    resolveFanNotice(
      makeStatus({ mode: null, phase: "conflict", reason: "external_control", owner_hint: null, target_rpm: 0 }),
    ),
    { tone: "info", key: "fan.externalControl" },
  );
});

test("exhaustive state-space invariants: tab lock coherence, zero blank body, and cross-surface status alignment", () => {
  const phases = ["automatic", "starting", "maximum", "restoring", "conflict", "error", "unavailable"];
  const reasons = [
    null,
    "download_mode",
    "service_transition",
    "external_control",
    "fan_fault",
    "fan_stalled",
    "service_failed",
    "restore_degraded",
    "hardware_missing",
    "monitor_failed",
    "sleeping",
    "owner_lost",
    "unsupported_hardware",
  ];
  const hints = [null, "fantastic", "fancontrol"];

  const loadingUi = deriveFanUiModel({ status: null, queryLoading: true });
  assert.equal(loadingUi.tabsDisabled, true);
  assert.equal(loadingUi.tabsBusy, true);
  assert.equal(loadingUi.inlineNotice, null);
  assert.equal(fanToneCssVar(loadingUi.stateTone), "var(--pt-muted)");

  for (const phase of phases) {
    for (const reason of reasons) {
      for (const owner_hint of hints) {
        for (const busy of [false, true]) {
          for (const queryError of [null, "timeout"]) {
            for (const actionError of [null, "rejected"]) {
              const available = phase !== "unavailable" && reason !== "unsupported_hardware";
              const mode =
                phase === "automatic"
                  ? "automatic"
                  : phase === "maximum"
                    ? "maximum"
                    : phase === "error" && reason === "restore_degraded"
                      ? "automatic"
                      : null;
              const status = makeStatus({ available, mode, phase, reason, owner_hint, target_rpm: 2000 });
              const ui = deriveFanUiModel({ status, busy, queryLoading: false, queryError, actionError });

              if (fanUnsupported(status)) {
                assert.equal(ui.controlsVisible, false);
                continue;
              }
              assert.equal(ui.controlsVisible, true);
              if (ui.selectedTab === null) {
                assert.equal(ui.tabsDisabled, true);
                assert.notEqual(ui.inlineNotice, null);
              }
              const cleanActive = !queryError && !actionError && available && (phase === "automatic" || phase === "maximum");
              assert.equal(ui.stateLabelKey === "qam.fanOk", cleanActive);
              if (!cleanActive) {
                assert.notEqual(ui.stateTone, "mint");
              }
            }
          }
        }
      }
    }
  }
});

test("toast granularity suppresses passive conflict spam while preserving preemption, recovery, fault, and explicit user-action feedback", () => {
  const conflictDl = makeStatus({ mode: null, phase: "conflict", reason: "download_mode", target_rpm: 2000 });
  const conflictExt = makeStatus({ mode: null, phase: "conflict", reason: "external_control", target_rpm: 4200 });
  const faultStatus = makeStatus({ mode: null, phase: "error", reason: "fan_fault", fault: true });
  const sleepRestored = makeStatus({ mode: "automatic", phase: "automatic", reason: "sleeping" });
  const autoClean = makeStatus({ mode: "automatic", phase: "automatic", reason: null });
  const maxActive = makeStatus({ mode: "maximum", phase: "maximum", target_rpm: 7300 });
  const unsupported = makeStatus({ available: false, mode: null, phase: "unavailable", reason: "unsupported_hardware" });

  // 1. Initial passive open during download_mode or external_control -> ZERO toast
  let prev = { phase: null, reason: null };
  let dedupe = null;
  const openDl = evaluateFanToastDecision(prev, { status: conflictDl }, "passive", 0, dedupe);
  assert.equal(openDl.toast, null);
  prev = openDl.nextPrev;
  dedupe = openDl.nextDedupeKey;

  const pollExt = evaluateFanToastDecision(prev, { status: conflictExt }, "passive", 0, dedupe);
  assert.equal(pollExt.toast, null);

  // 2. Busy / initial loading / unsupported -> ZERO toast
  assert.equal(
    evaluateFanToastDecision({ phase: null, reason: null }, { status: null, queryLoading: true }, "passive", 0, null).toast,
    null,
  );
  assert.equal(
    evaluateFanToastDecision({ phase: "maximum", reason: null }, { status: conflictDl, busy: true }, "passive", 0, null).toast,
    null,
  );
  assert.equal(
    evaluateFanToastDecision({ phase: null, reason: null }, { status: unsupported }, "passive", 0, null).toast,
    null,
  );

  // 3. Active maximum session preempted by download_mode -> ONE calm notice toast
  const enterMax = evaluateFanToastDecision({ phase: "automatic", reason: null }, { status: maxActive }, "user_action", 1, null);
  assert.equal(enterMax.toast, null);
  const preempted = evaluateFanToastDecision(enterMax.nextPrev, { status: conflictDl }, "passive", 0, enterMax.nextDedupeKey);
  assert.equal(preempted.toast?.kind, "notice");
  assert.equal(preempted.toast?.titleKey, "fan.noticeTitle");
  assert.equal(preempted.toast?.notice.key, "fan.downloadModeRpm");
  const repeatPoll = evaluateFanToastDecision(preempted.nextPrev, { status: conflictDl }, "passive", 0, preempted.nextDedupeKey);
  assert.equal(repeatPoll.toast, null);

  // 4. Active maximum ended for sleep -> ONE calm notice toast; passive initial open after old sleep -> silent
  const sleepToast = evaluateFanToastDecision({ phase: "maximum", reason: null }, { status: sleepRestored }, "passive", 0, null);
  assert.equal(sleepToast.toast?.titleKey, "fan.noticeTitle");
  assert.equal(sleepToast.toast?.notice.key, "fan.sleeping");
  assert.equal(
    evaluateFanToastDecision({ phase: null, reason: null }, { status: sleepRestored }, "passive", 0, null).toast,
    null,
  );

  // 5. Genuine hardware fault -> error toast once, resets when clean automatic returns
  const err1 = evaluateFanToastDecision({ phase: "automatic", reason: null }, { status: faultStatus }, "passive", 0, null);
  assert.equal(err1.toast?.kind, "error");
  assert.equal(err1.toast?.titleKey, "fan.error");
  const errDup = evaluateFanToastDecision(err1.nextPrev, { status: faultStatus }, "passive", 0, err1.nextDedupeKey);
  assert.equal(errDup.toast, null);
  const cleared = evaluateFanToastDecision(errDup.nextPrev, { status: autoClean }, "passive", 0, errDup.nextDedupeKey);
  assert.equal(cleared.nextDedupeKey, null);

  // 6. Explicit user actions always surface feedback even on repeat actionSeq
  const actErr1 = evaluateFanToastDecision({ phase: "automatic", reason: null }, { status: autoClean, actionError: "denied" }, "user_action", 1, null);
  assert.equal(actErr1.toast?.titleKey, "fan.error");
  const actErr2 = evaluateFanToastDecision(actErr1.nextPrev, { status: autoClean, actionError: "denied" }, "user_action", 2, actErr1.nextDedupeKey);
  assert.equal(actErr2.toast?.titleKey, "fan.error");

  // 7. Unavailable loss from owned session vs passive unavailable
  const unavail = makeStatus({ available: false, mode: null, phase: "unavailable", reason: "hardware_missing" });
  assert.equal(
    evaluateFanToastDecision({ phase: null, reason: null }, { status: unavail }, "passive", 0, null).toast,
    null,
  );
  assert.equal(
    evaluateFanToastDecision({ phase: "maximum", reason: null }, { status: unavail }, "passive", 0, null).toast?.titleKey,
    "fan.error",
  );
});

test("static cross-surface UI gate: QamDetailSheet, TemperaturePage, FanControl, CSS disabled styling, and 6 locales stay aligned", () => {
  const fanControlSrc = readFileSync(resolve(root, "src/FanControl.tsx"), "utf8");
  const qamSheetSrc = readFileSync(resolve(root, "src/QamDetailSheet.tsx"), "utf8");
  const tempPageSrc = readFileSync(resolve(root, "src/TemperaturePage.tsx"), "utf8");
  const qamSummarySrc = readFileSync(resolve(root, "src/QamSummary.tsx"), "utf8");

  for (const [name, src] of [
    ["FanControl.tsx", fanControlSrc],
    ["QamDetailSheet.tsx", qamSheetSrc],
    ["TemperaturePage.tsx", tempPageSrc],
  ]) {
    assert.ok(src.includes("deriveFanUiModel"), `${name} must use single-source deriveFanUiModel`);
  }
  assert.ok(fanControlSrc.includes("evaluateFanToastDecision"), "FanControl.tsx must gate toasts via evaluateFanToastDecision");
  assert.ok(fanControlSrc.includes("disabled={ui.tabsDisabled}"), "FanControl.tsx must bind disabled={ui.tabsDisabled}");
  assert.ok(fanControlSrc.includes("pt-fan-notice"), "FanControl.tsx must render inline .pt-fan-notice banner");
  assert.ok(!qamSheetSrc.includes('fanStatus.available ? t("qam.fanOk")'), "QamDetailSheet.tsx must not show qam.fanOk unconditionally when available");
  assert.ok(qamSummarySrc.includes(".pt-seg:disabled"), "QamSummary.tsx must style .pt-seg:disabled");
  assert.ok(tempPageSrc.includes("button.pt-seg.DialogButton:disabled"), "TemperaturePage.tsx must style button.pt-seg.DialogButton:disabled");

  for (const [loc, catalog] of Object.entries({ en, "zh-cn": zhCn, "zh-tw": zhTw, pt, es, ja, ko })) {
    assert.ok(!catalog["fan.externalControl"].includes("外部控制器"), `${loc} fan.externalControl must avoid gamepad-ambiguous 外部控制器`);
  }
});
