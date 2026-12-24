import type { MessageKey } from "./locales/en";
import type { FanStatus } from "./types";

export type FanTone = "mint" | "blue" | "warn" | "muted";

export interface FanNoticeDescriptor {
  tone: "info" | "warn";
  key: MessageKey;
  params?: Record<string, string | number>;
  fallbackText?: string;
}

export interface FanUiInput {
  status: FanStatus | null;
  busy?: boolean;
  queryLoading?: boolean;
  queryError?: string | null;
  actionError?: string | null;
}

export interface FanUiModel {
  unsupported: boolean;
  controlsVisible: boolean;
  tabsDisabled: boolean;
  tabsBusy: boolean;
  selectedTab: "automatic" | "maximum" | null;
  showCurve: boolean;
  showMaxPill: boolean;
  inlineNotice: FanNoticeDescriptor | null;
  modeLabelKey: MessageKey | null;
  modeTone: FanTone;
  stateLabelKey: MessageKey | null;
  stateTone: FanTone;
  hardwareStatusKey: MessageKey | null;
  hardwareStatusTone: FanTone;
}

export interface FanToastPrevState {
  phase: FanStatus["phase"] | null;
  reason: string | null;
}

export interface FanToastPayload {
  kind: "notice" | "error";
  titleKey: "fan.noticeTitle" | "fan.error";
  notice: FanNoticeDescriptor;
}

export interface FanToastDecision {
  toast: FanToastPayload | null;
  nextPrev: FanToastPrevState;
  nextDedupeKey: string | null;
}

const faultReasonKeys: Record<string, MessageKey> = {
  fan_fault: "fan.fault",
  fan_stalled: "fan.stalled",
  hardware_missing: "fan.hardwareMissing",
  hardware_failed: "fan.hardwareFailed",
  recovery_failed: "fan.recoveryFailed",
  restore_degraded: "fan.restoreDegraded",
  monitor_failed: "fan.monitorFailed",
  service_failed: "fan.serviceFailed",
  sleeping: "fan.sleeping",
  owner_lost: "fan.ownerLost",
};

// Not a Steam Deck: there is no controllable Deck fan interface, only passive RPM readings.
export const fanUnsupported = (status: FanStatus | null | undefined): boolean =>
  status?.reason === "unsupported_hardware";

export function fanToneCssVar(tone: FanTone): string {
  if (tone === "mint") return "var(--pt-mint)";
  if (tone === "blue") return "var(--pt-cyan)";
  if (tone === "warn") return "var(--pt-amber)";
  return "var(--pt-muted)";
}

export function resolveFanNotice(
  status: FanStatus | null,
  queryError?: string | null,
  actionError?: string | null,
): FanNoticeDescriptor | null {
  if (actionError) {
    return { tone: "warn", key: "fan.error", fallbackText: actionError };
  }
  if (queryError) {
    return { tone: "warn", key: "fan.unavailable", fallbackText: queryError };
  }
  if (!status) return null;
  if (status.phase === "starting") {
    return { tone: "info", key: "fan.startingNotice" };
  }
  if (status.phase === "restoring") {
    return { tone: "info", key: "fan.restoringNotice" };
  }
  if (status.phase === "conflict") {
    const rpm =
      status.target_rpm != null && Number.isFinite(status.target_rpm) && status.target_rpm > 0
        ? Math.round(status.target_rpm)
        : null;
    if (status.reason === "download_mode") {
      return rpm != null
        ? { tone: "info", key: "fan.downloadModeRpm", params: { rpm } }
        : { tone: "info", key: "fan.downloadMode" };
    }
    if (status.reason === "service_transition") {
      return { tone: "info", key: "fan.serviceTransition" };
    }
    if (status.owner_hint === "fantastic") {
      return rpm != null
        ? { tone: "info", key: "fan.externalFantasticRpm", params: { rpm } }
        : { tone: "info", key: "fan.externalFantastic" };
    }
    if (status.owner_hint === "fancontrol") {
      return rpm != null
        ? { tone: "info", key: "fan.externalDaemonRpm", params: { rpm } }
        : { tone: "info", key: "fan.externalDaemon" };
    }
    return rpm != null
      ? { tone: "info", key: "fan.externalControlRpm", params: { rpm } }
      : { tone: "info", key: "fan.externalControl" };
  }
  if (status.phase === "error" || !status.available || status.phase === "unavailable") {
    const mapped = (status.reason && faultReasonKeys[status.reason]) || "fan.unavailable";
    return { tone: "warn", key: mapped };
  }
  return null;
}

export function deriveFanUiModel(input: FanUiInput): FanUiModel {
  const { status, busy = false, queryLoading = false, queryError = null, actionError = null } = input;
  if (fanUnsupported(status)) {
    return {
      unsupported: true,
      controlsVisible: false,
      tabsDisabled: true,
      tabsBusy: false,
      selectedTab: null,
      showCurve: false,
      showMaxPill: false,
      inlineNotice: null,
      modeLabelKey: null,
      modeTone: "muted",
      stateLabelKey: null,
      stateTone: "muted",
      hardwareStatusKey: null,
      hardwareStatusTone: "muted",
    };
  }
  if (!queryError && !actionError && !status && queryLoading) {
    return {
      unsupported: false,
      controlsVisible: true,
      tabsDisabled: true,
      tabsBusy: true,
      selectedTab: null,
      showCurve: false,
      showMaxPill: false,
      inlineNotice: null,
      modeLabelKey: null,
      modeTone: "muted",
      stateLabelKey: null,
      stateTone: "muted",
      hardwareStatusKey: null,
      hardwareStatusTone: "muted",
    };
  }
  if (queryError || !status || !status.available || status.phase === "unavailable") {
    return {
      unsupported: false,
      controlsVisible: true,
      tabsDisabled: true,
      tabsBusy: busy,
      selectedTab: null,
      showCurve: false,
      showMaxPill: false,
      inlineNotice: resolveFanNotice(status, queryError, actionError) ?? { tone: "warn", key: "fan.unavailable" },
      modeLabelKey: null,
      modeTone: "muted",
      stateLabelKey: "fan.unavailable",
      stateTone: "warn",
      hardwareStatusKey: "fan.unavailable",
      hardwareStatusTone: "warn",
    };
  }
  if (status.phase === "starting" || status.phase === "restoring") {
    const modeKey: MessageKey = status.phase === "starting" ? "fan.modeStarting" : "fan.modeRestoring";
    return {
      unsupported: false,
      controlsVisible: true,
      tabsDisabled: true,
      tabsBusy: true,
      selectedTab: null,
      showCurve: false,
      showMaxPill: false,
      inlineNotice: resolveFanNotice(status, null, actionError),
      modeLabelKey: modeKey,
      modeTone: "blue",
      stateLabelKey: "fan.stateSwitching",
      stateTone: "blue",
      hardwareStatusKey: modeKey,
      hardwareStatusTone: "blue",
    };
  }
  if (status.phase === "conflict") {
    const isDownload = status.reason === "download_mode";
    const isTransition = status.reason === "service_transition";
    const modeKey: MessageKey = isDownload
      ? "fan.modeDownload"
      : isTransition
        ? "fan.modeTransition"
        : "fan.modeExternal";
    const stateKey: MessageKey = isDownload
      ? "fan.stateSystemOwned"
      : isTransition
        ? "fan.stateSwitching"
        : "fan.stateYielded";
    const tone: FanTone = isDownload || isTransition ? "blue" : "warn";
    return {
      unsupported: false,
      controlsVisible: true,
      tabsDisabled: true,
      tabsBusy: busy,
      selectedTab: null,
      showCurve: false,
      showMaxPill: false,
      inlineNotice: resolveFanNotice(status, null, actionError),
      modeLabelKey: modeKey,
      modeTone: tone,
      stateLabelKey: stateKey,
      stateTone: tone,
      hardwareStatusKey: isDownload || isTransition ? modeKey : stateKey,
      hardwareStatusTone: tone,
    };
  }
  if (status.phase === "error") {
    return {
      unsupported: false,
      controlsVisible: true,
      tabsDisabled: true,
      tabsBusy: busy,
      selectedTab: null,
      showCurve: false,
      showMaxPill: false,
      inlineNotice: resolveFanNotice(status, null, actionError),
      modeLabelKey: status.mode === "automatic" ? "fan.automatic" : null,
      modeTone: "warn",
      stateLabelKey: "fan.stateFault",
      stateTone: "warn",
      hardwareStatusKey: "fan.stateFault",
      hardwareStatusTone: "warn",
    };
  }
  const isMax = status.phase === "maximum";
  const modeKey: MessageKey = isMax ? "fan.maximum" : "fan.automatic";
  const modeTone: FanTone = isMax ? "blue" : "mint";
  const hasActionErr = Boolean(actionError);
  return {
    unsupported: false,
    controlsVisible: true,
    tabsDisabled: busy,
    tabsBusy: busy,
    selectedTab: isMax ? "maximum" : "automatic",
    showCurve: !isMax,
    showMaxPill: isMax,
    inlineNotice: actionError ? { tone: "warn", key: "fan.error", fallbackText: actionError } : null,
    modeLabelKey: modeKey,
    modeTone,
    stateLabelKey: hasActionErr ? "fan.stateFault" : "qam.fanOk",
    stateTone: hasActionErr ? "warn" : "mint",
    hardwareStatusKey: hasActionErr ? "fan.stateFault" : modeKey,
    hardwareStatusTone: hasActionErr ? "warn" : modeTone,
  };
}

export function evaluateFanToastDecision(
  prev: FanToastPrevState,
  current: FanUiInput,
  trigger: "passive" | "user_action",
  actionSeq = 0,
  lastDedupeKey: string | null = null,
): FanToastDecision {
  const { status, busy = false, queryLoading = false, queryError = null, actionError = null } = current;
  if (busy || (!status && queryLoading && !queryError && !actionError)) {
    return { toast: null, nextPrev: prev, nextDedupeKey: lastDedupeKey };
  }
  if (fanUnsupported(status)) {
    return {
      toast: null,
      nextPrev: { phase: status?.phase ?? null, reason: status?.reason ?? null },
      nextDedupeKey: null,
    };
  }
  const nextPrev: FanToastPrevState = {
    phase: status?.phase ?? null,
    reason: status?.reason ?? null,
  };
  const prevOwned = prev.phase === "starting" || prev.phase === "maximum";

  if (actionError) {
    const key =
      trigger === "user_action"
        ? `action:${actionSeq}:rpc_err:${actionError}`
        : `rpc_err:${actionError}`;
    if (key !== lastDedupeKey) {
      return {
        toast: {
          kind: "error",
          titleKey: "fan.error",
          notice: { tone: "warn", key: "fan.error", fallbackText: actionError },
        },
        nextPrev,
        nextDedupeKey: key,
      };
    }
    return { toast: null, nextPrev, nextDedupeKey: lastDedupeKey };
  }

  if (status?.phase === "error") {
    const notice = resolveFanNotice(status, null, null) ?? { tone: "warn", key: "fan.unavailable" };
    const reasonTag = status.reason ?? "unknown";
    const key =
      trigger === "user_action" ? `action:${actionSeq}:error:${reasonTag}` : `error:${reasonTag}`;
    if (key !== lastDedupeKey) {
      return {
        toast: { kind: "error", titleKey: "fan.error", notice },
        nextPrev,
        nextDedupeKey: key,
      };
    }
    return { toast: null, nextPrev, nextDedupeKey: lastDedupeKey };
  }

  if (status?.phase === "conflict") {
    // Passive browse / initial open when Power Timeline did NOT own an active maximum session must stay quiet.
    if (trigger === "passive" && !prevOwned) {
      return { toast: null, nextPrev, nextDedupeKey: lastDedupeKey };
    }
    const notice = resolveFanNotice(status, null, null) ?? { tone: "info", key: "fan.externalControl" };
    const reasonTag = status.reason ?? "external_control";
    const key =
      trigger === "user_action"
        ? `action:${actionSeq}:conflict:${reasonTag}`
        : `preempt:${reasonTag}`;
    if (key !== lastDedupeKey) {
      return {
        toast: { kind: "notice", titleKey: "fan.noticeTitle", notice },
        nextPrev,
        nextDedupeKey: key,
      };
    }
    return { toast: null, nextPrev, nextDedupeKey: lastDedupeKey };
  }

  if (
    status?.phase === "automatic" &&
    (status.reason === "sleeping" || status.reason === "owner_lost")
  ) {
    if (prevOwned || trigger === "user_action") {
      const notice: FanNoticeDescriptor = {
        tone: "info",
        key: status.reason === "sleeping" ? "fan.sleeping" : "fan.ownerLost",
      };
      const key =
        trigger === "user_action"
          ? `action:${actionSeq}:recovery:${status.reason}`
          : `recovery:${status.reason}`;
      if (key !== lastDedupeKey) {
        return {
          toast: { kind: "notice", titleKey: "fan.noticeTitle", notice },
          nextPrev,
          nextDedupeKey: key,
        };
      }
      return { toast: null, nextPrev, nextDedupeKey: lastDedupeKey };
    }
    return { toast: null, nextPrev, nextDedupeKey: null };
  }

  if (queryError || !status || !status.available || status.phase === "unavailable") {
    if (trigger === "user_action" || prevOwned) {
      const notice =
        resolveFanNotice(status, queryError, null) ?? { tone: "warn", key: "fan.unavailable" };
      const key =
        trigger === "user_action" ? `action:${actionSeq}:unavailable` : "preempt:unavailable";
      if (key !== lastDedupeKey) {
        return {
          toast: { kind: "error", titleKey: "fan.error", notice },
          nextPrev,
          nextDedupeKey: key,
        };
      }
    }
    return { toast: null, nextPrev, nextDedupeKey: lastDedupeKey };
  }

  return { toast: null, nextPrev, nextDedupeKey: null };
}
