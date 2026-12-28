import { Focusable, GamepadButton } from "@decky/ui";
import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { SemanticText } from "./components";
import { t, useLocale } from "./i18n";
import { changeSailing, useSailing } from "./sailing";
import { useEditHoldSync, type EditHoldAction, type EditHoldState } from "./useEditHoldSync";

const MIN_DELTA = 1;
const MAX_DELTA = 40;

export async function applySailingDeltaWithRollback(
  nextDelta: number,
  getConfirmedServerDelta: () => number | null,
  dispatch: (action: EditHoldAction<number>) => EditHoldState<number>,
  applySailing: (enabled: boolean, delta: number) => Promise<boolean | void>,
  now = Date.now(),
): Promise<boolean> {
  const confirmed = getConfirmedServerDelta();
  dispatch({ type: "commit", value: nextDelta, holdMs: 3000, now });
  if (confirmed !== null && nextDelta === confirmed) {
    return true;
  }
  try {
    const result = await applySailing(false, nextDelta);
    if (result === false) {
      dispatch({ type: "commit_failed", confirmedValue: getConfirmedServerDelta() });
      return false;
    }
    return true;
  } catch {
    dispatch({ type: "commit_failed", confirmedValue: getConfirmedServerDelta() });
    return false;
  }
}

export function SailingControl() {
  useLocale();
  const { status, error, busy } = useSailing();
  const railRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const deltaHold = useEditHoldSync<number>(status?.delta_percent ?? null);
  const { dispatch } = deltaHold;

  const serverDelta = status?.delta_percent ?? null;
  const serverEnabled = status?.enabled ?? null;
  const serverDeltaRef = useRef<number | null>(serverDelta);
  serverDeltaRef.current = serverDelta;
  const sliderDisabledNow = Boolean(busy || serverEnabled);
  const sliderDisabledRef = useRef<boolean>(sliderDisabledNow);
  sliderDisabledRef.current = sliderDisabledNow;

  useEffect(() => {
    if (serverDelta === null) return;
    const externalEditable = serverEnabled === null ? null : !serverEnabled;
    if (externalEditable === false) {
      dragging.current = false;
    }
    dispatch({
      type: "poll_tick",
      value: serverDelta,
      now: Date.now(),
      dragging: dragging.current,
      externalEnabled: externalEditable,
    });
  }, [dispatch, status, serverDelta, serverEnabled]);

  if (!status) return <p className="pt-muted" role="status">{error || t("sailing.loading")}</p>;

  const editing = deltaHold.state.phase === "editing";
  const isEditingNow = () => deltaHold.stateRef.current.phase === "editing";
  const upper = status.enabled ? status.upper_percent : status.native_limit_percent;
  const shownDelta = deltaHold.state.shown ?? status.delta_percent;
  const lower = upper !== null ? upper - shownDelta : status.lower_percent;
  const range = upper === null || lower === null ? t("sailing.rangeUnknown") : t("sailing.range", { lower, upper });
  const validRange = upper !== null && lower !== null && lower >= 20 && lower < upper;
  const canEnable = status.native_enabled === true && validRange && !error;
  const sliderDisabled = busy || status.enabled;
  const visualMax = Math.max(MAX_DELTA, shownDelta);
  const fillPct = Math.max(2, Math.min(100, (shownDelta / visualMax) * 100));

  const clampDelta = (v: number) => Math.max(MIN_DELTA, Math.min(visualMax, Math.round(v)));

  const toggleEnabled = (nextOn: boolean) => {
    if (busy) return;
    if (nextOn && !canEnable) return;
    dragging.current = false;
    dispatch({ type: "external_disable" });
    void changeSailing(nextOn, status.delta_percent);
  };

  const commitDraft = (nextDelta: number) => {
    const clamped = clampDelta(nextDelta);
    void applySailingDeltaWithRollback(
      clamped,
      () => serverDeltaRef.current ?? status.delta_percent,
      dispatch,
      changeSailing,
      Date.now(),
    );
  };

  const cancelDraft = () => {
    dispatch({ type: "cancel" });
  };

  const handleActivate = () => {
    if (busy) return;
    if (status.enabled) {
      toggleEnabled(false);
      return;
    }
    if (!isEditingNow()) {
      dispatch({ type: "start_edit", current: status.delta_percent });
      return;
    }
    commitDraft(deltaHold.stateRef.current.shown ?? status.delta_percent);
  };

  const previewFromPointer = (ev: ReactPointerEvent<HTMLDivElement>) => {
    const el = railRef.current;
    if (!el || sliderDisabledRef.current) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
    const next = clampDelta(ratio * visualMax);
    dispatch({ type: "step_draft", value: next, holdMs: 3000, now: Date.now() });
    return next;
  };

  const stepDraft = (dir: -1 | 1) => {
    if (sliderDisabled || !isEditingNow()) return false;
    const current = deltaHold.stateRef.current.shown ?? status.delta_percent;
    dispatch({ type: "step_draft", value: clampDelta(current + dir) });
    return true;
  };

  const showDeltaTick = fillPct > 12 && fillPct < 88 && Math.abs(fillPct - 50) > 10;

  return <div className="pt-sailing-v3">
    <style>{`
      .pt-fullpage .pt-sailing-v3 { display: flex; flex-direction: column; gap: 4px; width: 100%; }
      .pt-fullpage .pt-sailing-v3 .pt-sailing-note { margin: 2px 0 0; font-size: 8.8px; color: var(--pt-muted); }
      @container pt-page (min-width: 1040px) {
        .pt-fullpage .pt-sailing-v3 .pt-sailing-note { font-size: 10.5px; margin-top: 6px; }
      }
    `}</style>

    <Focusable
      {...({ focusable: true } as Record<string, unknown>)}
      noFocusRing
      tabIndex={0}
      className={`pt-d-focus-item pt-qam-charge-bar${status.enabled ? "" : " pt-qam-charge-bar-off"}${editing ? " is-editing" : ""}`}
      onOKButton={handleActivate}
      onActivate={handleActivate}
      onSecondaryButton={() => toggleEnabled(!status.enabled)}
      onCancel={(event) => {
        if (isEditingNow()) {
          event?.stopPropagation?.();
          event?.preventDefault?.();
          cancelDraft();
        }
      }}
      onGamepadFocus={(event) => {
        (event.currentTarget as HTMLElement | null)?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
      }}
      onGamepadBlur={() => {
        if (isEditingNow()) cancelDraft();
      }}
      onGamepadDirection={(event) => {
        const b = event.detail.button;
        if (b !== GamepadButton.DIR_LEFT && b !== GamepadButton.DIR_RIGHT) return false;
        if (!stepDraft(b === GamepadButton.DIR_RIGHT ? 1 : -1)) return false;
        event.preventDefault?.();
        return true;
      }}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        if (!stepDraft(event.key === "ArrowRight" ? 1 : -1)) return;
        event.preventDefault();
      }}
    >
      <div className="pt-viz-block">
        <div className="pt-viz-hdr pt-qam-limit">
          <span>{t("sailing.title")}</span>
          <span className="pt-qam-limit-right">
            <b className={editing ? "mint" : status.enabled ? "" : "muted"}>
              {editing
                ? `◀ Δ${shownDelta}% ▶`
                : status.enabled
                  ? `${range} · Δ${shownDelta}%`
                  : `${range} · Δ${shownDelta}%`}
            </b>
            <label className={`pt-mini-toggle${status.enabled ? " on" : ""}`} onClick={(e) => e.stopPropagation()}>
              <input
                type="checkbox"
                aria-label={t("sailing.title")}
                checked={status.enabled}
                disabled={busy || (!status.enabled && !canEnable)}
                onChange={(e) => toggleEnabled(e.target.checked)}
              />
              <i aria-hidden="true" />
            </label>
          </span>
        </div>

        <div
          ref={railRef}
          className="pt-native-rail"
          role="slider"
          aria-label={t("power.sailingDelta")}
          aria-valuemin={MIN_DELTA}
          aria-valuemax={visualMax}
          aria-valuenow={shownDelta}
          aria-disabled={sliderDisabled}
          onPointerDown={(ev) => {
            if (sliderDisabledRef.current) return;
            dragging.current = true;
            try { ev.currentTarget.setPointerCapture(ev.pointerId); } catch { /* rapid-release or synthetic pointer */ }
            previewFromPointer(ev);
          }}
          onPointerMove={(ev) => {
            if (!dragging.current) return;
            if (sliderDisabledRef.current) {
              dragging.current = false;
              return;
            }
            previewFromPointer(ev);
          }}
          onPointerUp={() => {
            const wasDragging = dragging.current;
            dragging.current = false;
            if (!wasDragging) return;
            if (sliderDisabledRef.current) {
              dispatch({ type: "external_disable" });
              return;
            }
            commitDraft(deltaHold.stateRef.current.shown ?? status.delta_percent);
          }}
          onPointerCancel={() => {
            dragging.current = false;
          }}
        >
          <div
            className={`pt-native-fill${!status.enabled && !editing ? " off" : ""}`}
            style={{ width: `${fillPct}%` }}
          />
          <div
            className={`pt-native-thumb${editing ? " editing" : ""}`}
            style={{ left: `${fillPct}%` }}
          />
        </div>

        <div className="pt-rail-ticks" aria-hidden="true">
          <span style={{ left: "0%" }}>1%</span>
          <span style={{ left: "50%", transform: "translateX(-50%)" }}>{Math.round(visualMax / 2)}%</span>
          {showDeltaTick && (
            <span style={{ left: `${fillPct}%`, transform: "translateX(-50%)", color: editing || status.enabled ? "#7bdcc5" : "#eef4fa", fontWeight: 700 }}>
              {shownDelta}%
            </span>
          )}
          <span style={{ right: "0%" }}>{visualMax}%</span>
        </div>
      </div>
    </Focusable>

    {!status.native_enabled && <p className="pt-sailing-note">{t("sailing.needNative")}</p>}
    {upper !== null && !validRange && <p className="pt-sailing-note"><SemanticText role="warning">{t("sailing.invalidRange")}</SemanticText></p>}
    {(error || status.error) && <p className="pt-sailing-note" role="alert"><SemanticText role="error">{error || status.error}</SemanticText></p>}
  </div>;
}
