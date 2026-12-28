import { Focusable, GamepadButton, Router } from "@decky/ui";
import { resolveNavAudioFromHost, type RouterWindowStoreHost } from "./nativeCompat";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { t } from "./i18n";
import { registerBackendPollFlush, useEditHoldSync } from "./useEditHoldSync";

const MIN = 20;
const MAX = 100;

type ClientSettingWriter = (value: boolean | number) => unknown;
type Pending<T> = { value: T; until: number };

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function readClientSetting(key: string): [unknown, ClientSettingWriter | null] {
  const host: object = globalThis;
  if (!("settingsStore" in host)) return [undefined, null];
  const store = host.settingsStore;
  if (!store || typeof store !== "object" || !("GetClientSetting" in store) || typeof store.GetClientSetting !== "function") return [undefined, null];
  try {
    const result = store.GetClientSetting(key);
    if (!Array.isArray(result)) return [undefined, null];
    const [value, write] = result;
    const writeSetting: ClientSettingWriter | null = typeof write === "function" ? write : null;
    return [value, writeSetting];
  } catch {
    return [undefined, null];
  }
}

function clampLimit(value: number) {
  return Math.round(Math.min(MAX, Math.max(MIN, value)));
}

const navAudio: { player: { PlayNavSound: (id: number) => void } | null; ids: { up: number; down: number; decade: number; confirm: number } | null } = { player: null, ids: null };

function loadNavAudio() {
  if (navAudio.ids) return;
  const found = resolveNavAudioFromHost(Router as unknown as RouterWindowStoreHost);
  if (!found) return;
  navAudio.player = found.player;
  navAudio.ids = found.ids;
}

function playNav(id: number | null | undefined) {
  if (id == null || !navAudio.player) return;
  try { navAudio.player.PlayNavSound(id); } catch { /* a missing UI sound should not block the limit */ }
}

function playLimitStep(previous: number, next: number) {
  if (previous === next) return;
  loadNavAudio();
  const right = next > previous;
  const decade = Math.floor(previous / 10) !== Math.floor(next / 10);
  if (decade) playNav(navAudio.ids?.decade);
  else playNav(right ? navAudio.ids?.up : navAudio.ids?.down);
  pulseDeck(right ? 1 : 0, decade ? 2 : 1, decade ? 3 : 2, decade ? -3 : -2);
}

function playLimitConfirm() {
  loadNavAudio();
  playNav(navAudio.ids?.confirm);
  pulseDeck(2, 2, 4, -5);
}

const NEPTUNE = 4;
let deckIndex: number | null = null;
let sawControllers = false;
let controllerWatch: { unregister: () => void } | null = null;

function deckController(): number | null {
  const input = (globalThis as { SteamClient?: { Input?: { TriggerSimpleHapticEvent?: (index: number, location: number, hapticType: number, intensity: number, gainDb: number) => void; RegisterForControllerListChanges?: (callback: (list: { nControllerIndex: number; eControllerType: number }[]) => void) => { unregister: () => void } } } }).SteamClient?.Input;
  if (!input?.TriggerSimpleHapticEvent) return null;
  if (!controllerWatch && input.RegisterForControllerListChanges) {
    controllerWatch = input.RegisterForControllerListChanges((list) => {
      sawControllers = true;
      deckIndex = list.find((item) => item.eControllerType === NEPTUNE)?.nControllerIndex ?? null;
    });
  }
  if (deckIndex != null) return deckIndex;
  return sawControllers ? null : 0;
}

function pulseDeck(location: number, hapticType: number, intensity: number, gainDb: number) {
  const input = (globalThis as { SteamClient?: { Input?: { TriggerSimpleHapticEvent?: (index: number, location: number, hapticType: number, intensity: number, gainDb: number) => void } } }).SteamClient?.Input;
  const index = deckController();
  if (!input?.TriggerSimpleHapticEvent || index == null) return;
  try { input.TriggerSimpleHapticEvent(index, location, hapticType, intensity, gainDb); } catch { /* haptic must not block the limit */ }
}

export function hasSteamChargeLimitSetting(): boolean {
  const [enabled, write] = readClientSetting("steamos_charge_limit_enabled");
  return typeof enabled === "boolean" && write !== null;
}

export function ChargeLimit({ active, supported = true, percent, sailingLower = null, showTicks = false }: { active: boolean; supported?: boolean; percent: number | null; charging?: boolean; sailingLower?: number | null; showTicks?: boolean }) {
  const [on, setOn] = useState<boolean | null>(null);
  const onRef = useRef<boolean | null>(null);
  const limitHold = useEditHoldSync<number>(null);
  const writeEnabled = useRef<ClientSettingWriter | null>(null);
  const writeLimit = useRef<ClientSettingWriter | null>(null);
  const pendingEnabled = useRef<Pending<boolean> | null>(null);
  const gesture = useRef<{ id: number; x: number; y: number; dragging: boolean } | null>(null);
  const aLatch = useRef(false);
  const mountedRef = useRef(true);
  const commitSeqRef = useRef(0);
  const toggleSeqRef = useRef(0);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const limit = limitHold.state.shown;
  const editing = limitHold.state.phase === "editing";
  const currentShown = () => limitHold.stateRef.current.shown;
  const isEditingNow = () => limitHold.stateRef.current.phase === "editing";
  const level = percent == null ? null : Math.min(100, Math.max(0, percent));
  const fillTone = !on ? "off" : level != null && level < 20 ? "low" : "charge";

  const { dispatch } = limitHold;

  function abortDisabledCommit(now = Date.now()): void {
    if (gesture.current) {
      gesture.current.dragging = false;
      gesture.current = null;
    }
    pendingEnabled.current = null;
    onRef.current = false;
    setOn(false);
    const [liveValue] = readClientSetting("steamos_charge_limit");
    dispatch({ type: "external_disable" });
    if (typeof liveValue === "number") {
      dispatch({
        type: "poll_tick",
        value: liveValue,
        now,
        dragging: false,
        externalEnabled: false,
      });
    }
  }

  function observeHostConfirmation(now = Date.now()): boolean | null {
    const [liveEnabled] = readClientSetting("steamos_charge_limit_enabled");
    const pending = pendingEnabled.current;
    if (pending && (liveEnabled === pending.value || now >= pending.until)) {
      pendingEnabled.current = null;
    }
    if (liveEnabled === false && pendingEnabled.current?.value !== true) {
      if (onRef.current !== false || gesture.current !== null || isEditingNow() || limitHold.stateRef.current.pendingValue !== null) {
        abortDisabledCommit(now);
      }
      return false;
    }
    return typeof liveEnabled === "boolean" ? liveEnabled : null;
  }

  function hasLiveWritePermission(): boolean {
    const liveEnabled = observeHostConfirmation();
    if (pendingEnabled.current?.value === false) {
      return false;
    }
    return liveEnabled === true && onRef.current === true;
  }

  useEffect(() => {
    if (!active || !supported) return;
    const read = () => {
      const [enabled, setEnabled] = readClientSetting("steamos_charge_limit_enabled");
      const [value, setValue] = readClientSetting("steamos_charge_limit");
      writeEnabled.current = setEnabled;
      writeLimit.current = setValue;
      const now = Date.now();
      const enabledPending = pendingEnabled.current;
      let displayOn: boolean | null;
      if (
        enabledPending &&
        now < enabledPending.until &&
        enabled !== enabledPending.value
      ) {
        // Optimistic switch display ONLY while awaiting initial host acknowledgement; never grants write permission.
        displayOn = enabledPending.value;
      } else {
        pendingEnabled.current = null;
        displayOn = typeof enabled === "boolean" ? enabled : null;
        setOn(displayOn);
      }
      onRef.current = displayOn;
      if (displayOn === false && gesture.current) {
        gesture.current.dragging = false;
        gesture.current = null;
      }
      dispatch({
        type: "poll_tick",
        value: typeof value === "number" ? value : null,
        now,
        dragging: Boolean(gesture.current?.dragging),
        externalEnabled: displayOn,
      });
    };
    read();
    const timer = window.setInterval(read, 1000);
    const unregisterFlush = registerBackendPollFlush(read, "qam-charge-limit");
    return () => {
      window.clearInterval(timer);
      unregisterFlush();
    };
  }, [active, supported, dispatch]);

  function preview(next: number): number | null {
    if (observeHostConfirmation() === false && pendingEnabled.current?.value !== true) {
      return null;
    }
    const value = clampLimit(next);
    dispatch({ type: "step_draft", value, holdMs: 3000, now: Date.now() });
    return value;
  }
  function commit(next: number, confirmOnSuccess = false): void {
    if (!hasLiveWritePermission()) {
      abortDisabledCommit();
      return;
    }
    const [liveValue, liveWriter] = readClientSetting("steamos_charge_limit");
    writeLimit.current = liveWriter;
    const writer = liveWriter;
    const confirmedFallback =
      typeof liveValue === "number"
        ? liveValue
        : (limitHold.stateRef.current.baseline ?? undefined);
    if (typeof writer !== "function") {
      dispatch({ type: "commit_failed", confirmedValue: confirmedFallback });
      return;
    }
    const seq = ++commitSeqRef.current;
    const rollbackCommit = () => {
      if (commitSeqRef.current !== seq) return;
      if (isEditingNow() || gesture.current?.dragging) return;
      const [afterErrValue] = readClientSetting("steamos_charge_limit");
      const rollbackVal =
        typeof afterErrValue === "number" ? afterErrValue : confirmedFallback;
      dispatch({ type: "commit_failed", confirmedValue: rollbackVal });
    };
    const value = clampLimit(next);
    dispatch({ type: "commit", value, holdMs: 3000, now: Date.now() });
    try {
      const maybePromise: unknown = writer(value);
      if (isPromiseLike(maybePromise)) {
        maybePromise.then(
          (resolved) => {
            if (resolved === false) {
              rollbackCommit();
              return;
            }
            if (mountedRef.current && commitSeqRef.current === seq && confirmOnSuccess) {
              playLimitConfirm();
            }
          },
          () => {
            rollbackCommit();
          },
        );
        return;
      }
      if (maybePromise === false) {
        rollbackCommit();
        return;
      }
      if (confirmOnSuccess) {
        playLimitConfirm();
      }
    } catch {
      rollbackCommit();
    }
  }
  function toggleEnabled(next: boolean, confirmOnSuccess = false): void {
    const seq = ++toggleSeqRef.current;
    const [liveBefore, liveWriter] = readClientSetting("steamos_charge_limit_enabled");
    const confirmedBefore: boolean | null =
      typeof liveBefore === "boolean"
        ? liveBefore
        : typeof onRef.current === "boolean"
          ? onRef.current
          : null;
    const rollbackToggle = () => {
      if (toggleSeqRef.current !== seq) return;
      pendingEnabled.current = null;
      const [liveAfterErr] = readClientSetting("steamos_charge_limit_enabled");
      const rollbackOn =
        typeof liveAfterErr === "boolean" ? liveAfterErr : confirmedBefore;
      onRef.current = rollbackOn;
      if (mountedRef.current) {
        setOn(rollbackOn);
      }
      if (rollbackOn === false) {
        if (gesture.current) {
          gesture.current.dragging = false;
          gesture.current = null;
        }
        dispatch({ type: "external_disable" });
      }
    };
    if (typeof liveWriter !== "function") {
      rollbackToggle();
      return;
    }
    writeEnabled.current = liveWriter;
    const now = Date.now();
    pendingEnabled.current = { value: next, until: now + 3000 };
    onRef.current = next;
    setOn(next);
    if (!next) {
      if (gesture.current) {
        gesture.current.dragging = false;
        gesture.current = null;
      }
      dispatch({ type: "external_disable" });
    }
    try {
      const maybePromise: unknown = liveWriter(next);
      if (isPromiseLike(maybePromise)) {
        maybePromise.then(
          (resolved) => {
            if (resolved === false) {
              rollbackToggle();
              return;
            }
            if (toggleSeqRef.current === seq) {
              const [liveAfterAsync] = readClientSetting("steamos_charge_limit_enabled");
              if (liveAfterAsync === next) {
                pendingEnabled.current = null;
              }
              if (mountedRef.current && confirmOnSuccess) {
                playLimitConfirm();
              }
            }
          },
          () => {
            rollbackToggle();
          },
        );
        return;
      }
      if (maybePromise === false) {
        rollbackToggle();
        return;
      }
    } catch {
      rollbackToggle();
      return;
    }
    const [liveAfterWrite] = readClientSetting("steamos_charge_limit_enabled");
    if (liveAfterWrite === next) {
      pendingEnabled.current = null;
    }
    if (confirmOnSuccess) {
      playLimitConfirm();
    }
  }
  function point(event: ReactPointerEvent<HTMLDivElement>) {
    const rect = barRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return null;
    return ((event.clientX - rect.left) / rect.width) * 100;
  }
  function handleActivate() {
    if (aLatch.current) return;
    aLatch.current = true;
    queueMicrotask(() => { aLatch.current = false; });
    if (!on) {
      toggleEnabled(true, true);
      return;
    }
    observeHostConfirmation();
    const cur = currentShown();
    if (cur == null) return;
    if (!isEditingNow()) {
      if (!hasLiveWritePermission()) {
        abortDisabledCommit();
        return;
      }
      dispatch({ type: "start_edit" });
      return;
    }
    commit(cur, true);
  }
  function revertEditing() {
    dispatch({ type: "cancel", holdMs: 3000, now: Date.now() });
  }

  if (!supported || on === null || !writeEnabled.current) return null;
  return (
    <Focusable
      {...({ focusable: true } as Record<string, unknown>)}
      noFocusRing
      tabIndex={0}
      data-slot="limit_slider"
      className={`pt-d-focus-item pt-qam-charge-bar${on ? "" : " pt-qam-charge-bar-off"}${editing ? " is-editing" : ""}`}
      onOKActionDescription={on ? (editing ? t("qam.chargeConfirm") : t("qam.chargeEnter")) : t("qam.chargeLimit")}
      onSecondaryActionDescription={t("qam.chargeLimit")}
      onOptionsActionDescription={on ? (editing ? t("qam.chargeRevert") : t("qam.chargeReset")) : undefined}
      onOKButton={handleActivate}
      onActivate={handleActivate}
      onSecondaryButton={() => toggleEnabled(!on)}
      onCancel={(event) => {
        if (isEditingNow()) {
          event?.stopPropagation?.();
          event?.preventDefault?.();
          revertEditing();
        }
      }}
      onOptionsButton={() => {
        if (!on) return;
        if (isEditingNow()) {
          revertEditing();
          return;
        }
        commit(80, true);
      }}
      onGamepadFocus={(event) => {
        (event.currentTarget as HTMLElement | null)?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
      }}
      onGamepadBlur={() => {
        if (isEditingNow()) revertEditing();
      }}
      onGamepadDirection={(event) => {
        const button = event.detail.button;
        const previous = currentShown();
        if (!on || !isEditingNow() || previous == null || (button !== GamepadButton.DIR_LEFT && button !== GamepadButton.DIR_RIGHT)) return false;
        const updated = preview(previous + (button === GamepadButton.DIR_RIGHT ? 1 : -1));
        if (updated === null) return false;
        playLimitStep(previous, updated);
        return true;
      }}
      onKeyDown={(event) => {
        const previous = currentShown();
        if (!on || !isEditingNow() || previous == null || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
        event.preventDefault();
        const updated = preview(previous + (event.key === "ArrowRight" ? 1 : -1));
        if (updated !== null) playLimitStep(previous, updated);
      }}
    >
      <div className="pt-viz-block">
        <div className="pt-viz-hdr pt-qam-limit">
          <span>{t("qam.chargeLimit")}</span>
          <span className="pt-qam-limit-right">
            <b className={editing ? "mint" : on ? "" : "muted"}>
              {on
                ? editing && limit != null
                  ? `◀ ${limit}% ▶`
                  : t("qam.chargeStop", { limit: limit ?? "—" })
                : t("qam.chargeUnlimited")}
            </b>
            <label className={`pt-mini-toggle${on ? " on" : ""}`} onClick={(e) => e.stopPropagation()}>
              <input
                type="checkbox"
                aria-label={t("qam.chargeLimit")}
                checked={on}
                onChange={(e) => toggleEnabled(e.target.checked)}
              />
              <i aria-hidden="true" />
            </label>
          </span>
        </div>
        {level != null && (
          <div
            className="pt-native-rail"
            ref={barRef}
            role="slider"
            aria-label={t("qam.chargeLimit")}
            aria-valuemin={MIN}
            aria-valuemax={MAX}
            aria-valuenow={on && limit != null ? limit : Math.round(level)}
            aria-disabled={!on}
            onPointerDown={(event) => {
              if (!on || !event.isPrimary || event.button !== 0) return;
              if (observeHostConfirmation() === false && pendingEnabled.current?.value !== true) {
                return;
              }
              const dragging = event.pointerType !== "touch";
              gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dragging };
              if (!dragging) return;
              try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* rapid-release or synthetic pointer */ }
              const next = point(event);
              const previous = currentShown();
              if (next != null && previous != null) {
                const updated = preview(next);
                if (updated !== null) playLimitStep(previous, updated);
              }
            }}
            onPointerMove={(event) => {
              const current = gesture.current;
              if (!on || !current || current.id !== event.pointerId) return;
              if (observeHostConfirmation() === false && pendingEnabled.current?.value !== true) {
                return;
              }
              if (!gesture.current || gesture.current !== current) return;
              if (!current.dragging) {
                const dx = Math.abs(event.clientX - current.x);
                const dy = Math.abs(event.clientY - current.y);
                if (dy > 6 && dy >= dx) { gesture.current = null; return; }
                if (dx <= 6 || dx <= dy) return;
                current.dragging = true;
                try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* rapid-release or synthetic pointer */ }
              }
              const next = point(event);
              const previous = currentShown();
              if (next != null && previous != null) {
                const updated = preview(next);
                if (updated !== null) playLimitStep(previous, updated);
              }
            }}
            onPointerUp={() => {
              const wasDragging = Boolean(gesture.current?.dragging);
              if (gesture.current) {
                gesture.current.dragging = false;
                gesture.current = null;
              }
              if (!wasDragging) return;
              if (!hasLiveWritePermission()) {
                abortDisabledCommit();
                return;
              }
              const cur = currentShown();
              if (cur != null) {
                commit(cur, true);
              }
            }}
            onPointerCancel={() => {
              if (gesture.current) {
                gesture.current.dragging = false;
                gesture.current = null;
              }
            }}
          >
            <div className={`pt-native-fill${fillTone === "low" ? " low" : fillTone === "off" ? " off" : ""}`} style={{ width: `${level}%` }} />
            {on && limit != null && sailingLower != null && sailingLower >= MIN && sailingLower < limit && <>
              <div className="pt-native-corridor" style={{ left: `${sailingLower}%`, width: `${limit - sailingLower}%` }} />
              <i className="pt-native-thumb lower" style={{ left: `${sailingLower}%` }} />
            </>}
            {on && limit != null && <i className={`pt-native-thumb${editing ? " editing" : ""}`} style={{ left: `${limit}%` }} />}
          </div>
        )}
        {showTicks && level != null && (
          <div className="pt-rail-ticks" aria-hidden="true">
            <span style={{ left: "0%" }}>0%</span>
            <span style={{ left: "50%", transform: "translateX(-50%)" }}>50%</span>
            <span style={{ left: "80%", transform: "translateX(-50%)", color: "#b8c7d8" }}>80%</span>
            <span style={{ right: "0%" }}>100%</span>
          </div>
        )}
      </div>
    </Focusable>
  );
}
