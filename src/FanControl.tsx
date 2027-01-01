import { toaster } from "@decky/api";
import { DialogButton, Focusable } from "@decky/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getFanStatus, setFanMode } from "./backend";
import { useQuery } from "./data";
import { useDevDevicePreview } from "./devPreview";
import {
  deriveFanUiModel,
  evaluateFanToastDecision,
  fanUnsupported,
  type FanNoticeDescriptor,
  type FanToastPrevState,
  type FanUiInput,
} from "./fanUiState";
import { t, useLocale } from "./i18n";
import type { FanStatus } from "./types";

export { fanUnsupported };

function useMemoSafeFanStatus(
  overrideNonDeck: boolean,
  fallbackRpm: number,
  raw: FanStatus | null | undefined,
): FanStatus | null {
  return useMemo(() => {
    if (!overrideNonDeck) return raw ?? null;
    return {
      available: false,
      mode: null,
      phase: "unavailable",
      target_rpm: null,
      actual_rpm: raw?.actual_rpm != null && raw.actual_rpm > 0 ? raw.actual_rpm : fallbackRpm,
      fault: null,
      original_mode: null,
      reason: "unsupported_hardware",
      owner_hint: null,
      error: null,
      updated_at: raw?.updated_at ?? Math.floor(Date.now() / 1000),
    };
  }, [overrideNonDeck, fallbackRpm, raw]);
}

function validate(status: FanStatus): FanStatus {
  if (
    !status ||
    ![null, "automatic", "maximum"].includes(status.mode) ||
    !["automatic", "starting", "maximum", "restoring", "conflict", "error", "unavailable"].includes(status.phase) ||
    typeof status.available !== "boolean" ||
    !Number.isFinite(status.updated_at) ||
    ![null, true, false].includes(status.fault) ||
    (status.owner_hint !== undefined && ![null, "fantastic", "fancontrol"].includes(status.owner_hint)) ||
    [status.target_rpm, status.actual_rpm].some(
      (value) => value !== null && (!Number.isFinite(value) || value < 0),
    )
  ) {
    throw new Error("Invalid fan control status");
  }
  return status;
}

function renderNoticeText(notice: FanNoticeDescriptor): string {
  if (notice.fallbackText) return notice.fallbackText;
  return t(notice.key, notice.params);
}

export function FanControl({
  active,
  onStatus,
  onUiInput,
  children,
}: {
  active: boolean;
  onStatus?: (status: FanStatus | null) => void;
  onUiInput?: (input: FanUiInput) => void;
  children: ReactNode;
}) {
  const locale = useLocale();
  const root = useRef<HTMLDivElement>(null);
  const query = useQuery("fan-control", async () => validate(await getFanStatus()), active, 2000);
  const [response, setResponse] = useState<FanStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const actionSeq = useRef(0);
  const pendingActionSeq = useRef<number | null>(null);
  const prevToastState = useRef<FanToastPrevState>({ phase: null, reason: null });
  const lastDedupeKey = useRef<string | null>(null);

  const dev = useDevDevicePreview();
  const rawStatus =
    response && (!query.data || response.updated_at >= query.data.updated_at)
      ? response
      : (query.data ?? null);
  const status = useMemoSafeFanStatus(
    dev.enabled && dev.spec.nonDeckFan,
    dev.spec.fallbackFanRpm,
    rawStatus,
  );
  const uiInput: FanUiInput = {
    status: query.error ? null : status,
    busy,
    queryLoading: query.loading,
    queryError: query.error,
    actionError: error,
  };
  const ui = deriveFanUiModel(uiInput);

  useEffect(() => {
    onStatus?.(query.error ? null : status);
    onUiInput?.(uiInput);
  }, [status, busy, query.loading, query.error, error, onStatus, onUiInput]);

  useEffect(() => {
    if (!active) return;
    const isUserAction = !busy && pendingActionSeq.current !== null;
    const seq = isUserAction ? (pendingActionSeq.current ?? 0) : 0;
    if (isUserAction) pendingActionSeq.current = null;
    const decision = evaluateFanToastDecision(
      prevToastState.current,
      uiInput,
      isUserAction ? "user_action" : "passive",
      seq,
      lastDedupeKey.current,
    );
    prevToastState.current = decision.nextPrev;
    lastDedupeKey.current = decision.nextDedupeKey;
    if (decision.toast) {
      toaster.toast({
        title: t(decision.toast.titleKey),
        body: renderNoticeText(decision.toast.notice),
      });
    }
  }, [active, status, busy, query.loading, query.error, error, locale]);

  const change = async (mode: "automatic" | "maximum") => {
    if (!active || inFlight.current || ui.tabsDisabled || root.current?.closest("[inert]")) return;
    if (mode === ui.selectedTab && !status?.error) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const next = validate(await setFanMode(mode));
      actionSeq.current += 1;
      pendingActionSeq.current = actionSeq.current;
      setResponse(next);
    } catch (failure) {
      actionSeq.current += 1;
      pendingActionSeq.current = actionSeq.current;
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      inFlight.current = false;
      setBusy(false);
      query.refresh();
    }
  };

  const tabs: { id: "automatic" | "maximum"; title: string }[] = [
    { id: "automatic", title: t("fan.automatic") },
    { id: "maximum", title: t("fan.maximum") },
  ];
  if (!ui.controlsVisible) return null;

  return (
    <div
      ref={root}
      className={`pt-fan-control${ui.tabsDisabled ? " is-disabled" : ""}`}
      data-fan-phase={status?.phase ?? "loading"}
      data-fan-reason={status?.reason ?? ""}
    >
      <div aria-disabled={ui.tabsDisabled} aria-busy={ui.tabsBusy}>
        <Focusable className="pt-fan-mode-tabs pt-seg-btns" flow-children="row" role="tablist">
          {tabs.map((tab) => {
            const selected = ui.selectedTab === tab.id;
            return (
              <DialogButton
                key={tab.id}
                {...({
                  role: "tab",
                  "aria-selected": selected,
                  "aria-disabled": ui.tabsDisabled,
                } as Record<string, unknown>)}
                className={`pt-seg${selected ? " on" : ""}`}
                disabled={ui.tabsDisabled}
                onClick={() => void change(tab.id)}
                onOKButton={() => void change(tab.id)}
              >
                {tab.title}
              </DialogButton>
            );
          })}
        </Focusable>
      </div>
      {ui.showCurve && children}
      {ui.showMaxPill && (
        <div className="pt-g-pills">
          <span className="pt-g-pill blue">
            {t("fan.maximum")} · {t("qam.maxRpm")}
          </span>
        </div>
      )}
      {ui.inlineNotice && (
        <div className={`pt-fan-notice ${ui.inlineNotice.tone}`} role="status">
          {renderNoticeText(ui.inlineNotice)}
        </div>
      )}
    </div>
  );
}
