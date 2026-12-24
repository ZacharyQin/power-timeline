import assert from "node:assert/strict";
import {
  deriveFanUiModel,
  evaluateFanToastDecision,
  fanToneCssVar,
} from "../../../src/fanUiState.ts";

const PHASES = ["automatic", "starting", "maximum", "restoring", "conflict", "error", "unavailable"];
const REASONS = [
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
const HINTS = [null, "fantastic", "fancontrol"];
const RPMS = [null, 0, 2000, 4200, 7300];

function makeStatus(phase, reason, owner_hint = null, target_rpm = 2000) {
  const available = phase !== "unavailable" && reason !== "unsupported_hardware";
  const mode =
    phase === "automatic"
      ? "automatic"
      : phase === "maximum"
        ? "maximum"
        : phase === "error" && reason === "restore_degraded"
          ? "automatic"
          : null;
  return {
    available,
    mode,
    phase,
    target_rpm,
    actual_rpm: target_rpm ?? 0,
    fault: reason === "fan_fault",
    original_mode: "os",
    reason,
    owner_hint,
    error: phase === "conflict" || phase === "error" || !available ? "non-empty" : null,
    updated_at: 1793318400,
  };
}

let statesChecked = 0;
for (const phase of PHASES) {
  for (const reason of REASONS) {
    for (const hint of HINTS) {
      for (const rpm of RPMS) {
        for (const busy of [false, true]) {
          for (const queryError of [null, "rpc transport lost"]) {
            for (const actionError of [null, "write rejected"]) {
              const status = makeStatus(phase, reason, hint, rpm);
              const ui = deriveFanUiModel({
                status,
                busy,
                queryLoading: false,
                queryError,
                actionError,
              });
              statesChecked += 1;

              if (reason === "unsupported_hardware") {
                assert.equal(ui.controlsVisible, false, "UnsupportedHardwareHidden");
                continue;
              }

              // TabLockAndBannerCoherence: unselected tabs must ALWAYS be disabled and show inline banner
              if (ui.selectedTab === null) {
                assert.equal(ui.tabsDisabled, true, "TabLockAndBannerCoherence: unselected tabs left enabled");
                assert.notEqual(ui.inlineNotice, null, "TabLockAndBannerCoherence: missing inline banner");
              }
              if (!ui.tabsDisabled) {
                assert.ok(
                  ui.selectedTab === "automatic" || ui.selectedTab === "maximum",
                  "Enabled tabs must have an active mode",
                );
                assert.notEqual(ui.showCurve, ui.showMaxPill, "Exactly one of curve or max pill visible");
              }

              // CrossSurfaceStatusAlignment: green qam.fanOk ONLY in clean automatic/maximum
              const isCleanActive =
                !queryError &&
                !actionError &&
                status.available &&
                (phase === "automatic" || phase === "maximum");
              assert.equal(
                ui.stateLabelKey === "qam.fanOk",
                isCleanActive,
                "CrossSurfaceStatusAlignment: qam.fanOk shown outside clean active state",
              );
              if (phase === "conflict" || phase === "error" || !status.available || queryError) {
                assert.notEqual(ui.stateTone, "mint", "CrossSurfaceStatusAlignment: mint tone on conflict/fault");
                assert.notEqual(ui.hardwareStatusTone, "mint", "CrossSurfaceStatusAlignment: hardware mint tone on conflict/fault");
              }
              assert.ok(fanToneCssVar(ui.stateTone).startsWith("var(--pt-"));
            }
          }
        }
      }
    }
  }
}

let transitionsChecked = 0;
const PREV_STATES = [
  { phase: null, reason: null },
  { phase: "automatic", reason: null },
  { phase: "starting", reason: null },
  { phase: "maximum", reason: null },
  { phase: "conflict", reason: "download_mode" },
  { phase: "conflict", reason: "external_control" },
];

for (const prev of PREV_STATES) {
  const prevOwned = prev.phase === "starting" || prev.phase === "maximum";
  for (const conflictReason of ["download_mode", "service_transition", "external_control"]) {
    const conflictStatus = makeStatus("conflict", conflictReason, conflictReason === "external_control" ? "fantastic" : null, 2000);

    // PassiveConflictSilence vs ActivePreemptionNotified
    const passive = evaluateFanToastDecision(prev, { status: conflictStatus }, "passive", 0, null);
    transitionsChecked += 1;
    if (!prevOwned) {
      assert.equal(
        passive.toast,
        null,
        `PassiveConflictSilence violated for prev=${prev.phase} -> conflict(${conflictReason})`,
      );
    } else {
      assert.notEqual(passive.toast, null, "ActivePreemptionNotified: missing preemption toast");
      assert.equal(passive.toast.titleKey, "fan.noticeTitle", "Conflict preemption must use calm notice title");
      const repeatedPoll = evaluateFanToastDecision(
        passive.nextPrev,
        { status: conflictStatus },
        "passive",
        0,
        passive.nextDedupeKey,
      );
      assert.equal(repeatedPoll.toast, null, "Repeated passive poll during same conflict must not spam");
    }

    // Explicit user actions always emit feedback even on repeat actionSeq
    const act1 = evaluateFanToastDecision(prev, { status: conflictStatus }, "user_action", 1, null);
    const act2 = evaluateFanToastDecision(
      act1.nextPrev,
      { status: conflictStatus },
      "user_action",
      2,
      act1.nextDedupeKey,
    );
    transitionsChecked += 2;
    assert.equal(act1.toast?.titleKey, "fan.noticeTitle");
    assert.equal(act2.toast?.titleKey, "fan.noticeTitle");
  }
}

console.log(`FanUi replay: PASS (${statesChecked} states, ${transitionsChecked} transitions)`);
