import { toaster } from "@decky/api";
import { DialogButton, Focusable } from "@decky/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getFanStatus, setFanMode } from "./backend";
import { useQuery } from "./data";
import { useDevDevicePreview } from "./devPreview";
import { t, useLocale } from "./i18n";
import type { MessageKey } from "./locales/en";
import type { FanStatus } from "./types";

const reasonKeys: Record<string, MessageKey> = {
  download_mode: "fan.downloadMode", external_control: "fan.externalControl",
  fan_fault: "fan.fault", fan_stalled: "fan.stalled", hardware_missing: "fan.hardwareMissing",
  hardware_failed: "fan.hardwareFailed", recovery_failed: "fan.recoveryFailed",
  restore_degraded: "fan.restoreDegraded", monitor_failed: "fan.monitorFailed",
  service_failed: "fan.serviceFailed", sleeping: "fan.sleeping", owner_lost: "fan.ownerLost",
};

// Not a Steam Deck: there is no fan to control, only an RPM reading elsewhere.
export const fanUnsupported = (status: FanStatus | null | undefined) => status?.reason === "unsupported_hardware";

function useMemoSafeFanStatus(
  overrideNonDeck: boolean,
  fallbackRpm: number,
  raw: FanStatus | null | undefined,
): FanStatus | null | undefined {
  return useMemo(() => {
    if (!overrideNonDeck) return raw;
    return {
      available: false,
      mode: null,
      phase: "unavailable",
      target_rpm: null,
      actual_rpm: raw?.actual_rpm != null && raw.actual_rpm > 0 ? raw.actual_rpm : fallbackRpm,
      fault: null,
      original_mode: null,
      reason: "unsupported_hardware",
      error: null,
      updated_at: raw?.updated_at ?? Math.floor(Date.now() / 1000),
    };
  }, [overrideNonDeck, fallbackRpm, raw]);
}

function validate(status: FanStatus): FanStatus {
  if (!status || ![null, "automatic", "maximum"].includes(status.mode)
      || !["automatic", "starting", "maximum", "restoring", "conflict", "error", "unavailable"].includes(status.phase)
      || typeof status.available !== "boolean" || !Number.isFinite(status.updated_at)
      || ![null, true, false].includes(status.fault)
      || [status.target_rpm, status.actual_rpm].some(value => value !== null && (!Number.isFinite(value) || value < 0))) {
    throw new Error("Invalid fan control status");
  }
  return status;
}

export function FanControl({
  active,
  onStatus,
  children,
}: {
  active: boolean;
  onStatus?: (status: FanStatus | null) => void;
  children: ReactNode;
}) {
  const locale = useLocale();
  const root = useRef<HTMLDivElement>(null);
  const query = useQuery("fan-control", async () => validate(await getFanStatus()), active, 2000);
  const [response, setResponse] = useState<FanStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const lastNotice = useRef<string | null>(null);
  const dev = useDevDevicePreview();
  const rawStatus = response && (!query.data || response.updated_at >= query.data.updated_at) ? response : query.data;
  const status: FanStatus | null | undefined = useMemoSafeFanStatus(dev.enabled && dev.spec.nonDeckFan, dev.spec.fallbackFanRpm, rawStatus);
  const failure = error || query.error || status?.error;
  const recovery = status?.reason === "owner_lost" || status?.reason === "sleeping";
  const unsupported = fanUnsupported(status);

  useEffect(() => {
    onStatus?.(query.error ? null : status ?? null);
  }, [status, query.error, onStatus]);

  useEffect(() => {
    if (!active || unsupported) return;
    const key = failure || (recovery ? status?.reason : null);
    if (!key) { lastNotice.current = null; return; }
    if (key === lastNotice.current) return;
    lastNotice.current = key;
    const reason = status?.reason && reasonKeys[status.reason];
    toaster.toast({ title: t(failure ? "fan.error" : "fan.title"), body: reason ? t(reason) : failure || t("fan.unavailable") });
  }, [active, failure, recovery, unsupported, status?.reason, locale]);

  const change = async (mode: "automatic" | "maximum") => {
    if (!active || inFlight.current || !status?.available || query.error || root.current?.closest("[inert]")) return;
    if (mode === status.mode && !status.error) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      setResponse(validate(await setFanMode(mode)));
    } catch (failure) {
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
  if (unsupported) return null;
  const blocked = busy || !status?.available || !!query.error;
  const activeMode = !query.error && status?.available ? status.mode : null;

  return (
    <div ref={root} className="pt-fan-control">
      <div aria-disabled={blocked} aria-busy={busy || (!status && query.loading)}>
        <Focusable className="pt-fan-mode-tabs pt-seg-btns" flow-children="row" role="tablist">
          {tabs.map((tab) => {
            const selected = activeMode === tab.id;
            return (
              <DialogButton
                key={tab.id}
                {...({ role: "tab", "aria-selected": selected } as Record<string, unknown>)}
                className={`pt-seg${selected ? " on" : ""}`}
                disabled={blocked}
                onClick={() => void change(tab.id)}
                onOKButton={() => void change(tab.id)}
              >
                {tab.title}
              </DialogButton>
            );
          })}
        </Focusable>
      </div>
      {!query.error && status?.mode === "automatic" && children}
      {!query.error && status?.mode === "maximum" && (
        <div className="pt-g-pills">
          <span className="pt-g-pill blue">{t("fan.maximum")} · {t("qam.maxRpm")}</span>
        </div>
      )}
    </div>
  );
}
