import { Focusable, GamepadButton } from "@decky/ui";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { t } from "./i18n";

const MIN = 20;
const MAX = 100;

type ClientSettingWriter = (value: boolean | number) => void;
type Pending<T> = { value: T; until: number };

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
  const root = globalThis as { webpackChunksteamui?: unknown[]; SteamUIStore?: { m_GamepadUIAudioStore?: { PlayNavSound?: (id: number) => void } } };
  const chunk = root.webpackChunksteamui;
  const player = root.SteamUIStore?.m_GamepadUIAudioStore;
  if (!chunk || !player?.PlayNavSound) return;
  chunk.push([["pt-nav-audio"], {}, (require: { m: Record<string, unknown> }) => {
    for (const factory of Object.values(require.m)) {
      const source = Function.prototype.toString.call(factory);
      if (!source.includes("SliderUp=") || !source.includes("ChangeTabs=") || !source.includes("DefaultOk=")) continue;
      const read = (name: string) => {
        const match = source.match(new RegExp(`${name}=(\\d+)`));
        return match ? Number(match[1]) : null;
      };
      const up = read("SliderUp");
      const down = read("SliderDown");
      const decade = read("ChangeTabs");
      const confirm = read("DefaultOk");
      if (up == null || down == null || decade == null || confirm == null || !player.PlayNavSound) continue;
      const play = player.PlayNavSound.bind(player);
      navAudio.player = { PlayNavSound: play };
      navAudio.ids = { up, down, decade, confirm };
      return;
    }
  }]);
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

export function ChargeLimit({ active, percent, sailingLower = null, showTicks = false }: { active: boolean; percent: number | null; charging?: boolean; sailingLower?: number | null; showTicks?: boolean }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [limit, setLimit] = useState<number | null>(null);
  const writeEnabled = useRef<ClientSettingWriter | null>(null);
  const writeLimit = useRef<ClientSettingWriter | null>(null);
  const pendingEnabled = useRef<Pending<boolean> | null>(null);
  const pendingLimit = useRef<Pending<number> | null>(null);
  const gesture = useRef<{ id: number; x: number; y: number; dragging: boolean } | null>(null);
  const shownLimit = useRef(limit);
  const baseline = useRef<number | null>(null);
  const editingRef = useRef(false);
  const aLatch = useRef(false);
  const [editing, setEditing] = useState(false);
  shownLimit.current = gesture.current?.dragging || editingRef.current ? shownLimit.current : limit;
  editingRef.current = editing;
  const barRef = useRef<HTMLDivElement>(null);
  const level = percent == null ? null : Math.min(100, Math.max(0, percent));
  const fillTone = !on ? "off" : level != null && level < 20 ? "low" : "charge";

  useEffect(() => {
    if (!active) return;
    const read = () => {
      const [enabled, setEnabled] = readClientSetting("steamos_charge_limit_enabled");
      const [value, setValue] = readClientSetting("steamos_charge_limit");
      if (setEnabled) writeEnabled.current = setEnabled;
      if (setValue) writeLimit.current = setValue;
      const enabledPending = pendingEnabled.current;
      if (!(enabledPending && Date.now() < enabledPending.until && enabled !== enabledPending.value)) {
        pendingEnabled.current = null;
        setOn(typeof enabled === "boolean" ? enabled : null);
      }
      const limitPending = pendingLimit.current;
      if (!(limitPending && Date.now() < limitPending.until && value !== limitPending.value)) {
        pendingLimit.current = null;
        setLimit(typeof value === "number" ? value : null);
      }
    };
    read();
    const timer = window.setInterval(read, 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  function preview(next: number) {
    const value = clampLimit(next);
    pendingLimit.current = { value, until: Date.now() + 3000 };
    shownLimit.current = value;
    setLimit(value);
  }
  function commit(next: number) {
    const value = clampLimit(next);
    pendingLimit.current = { value, until: Date.now() + 3000 };
    shownLimit.current = value;
    setLimit(value);
    writeLimit.current?.(value);
  }
  function toggleEnabled(next: boolean) {
    pendingEnabled.current = { value: next, until: Date.now() + 3000 };
    setOn(next);
    if (!next && editingRef.current) {
      editingRef.current = false;
      setEditing(false);
    }
    writeEnabled.current?.(next);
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
      toggleEnabled(true);
      playLimitConfirm();
      return;
    }
    if (shownLimit.current == null) return;
    if (!editingRef.current) {
      baseline.current = shownLimit.current;
      editingRef.current = true;
      setEditing(true);
      return;
    }
    commit(shownLimit.current);
    playLimitConfirm();
    baseline.current = shownLimit.current;
    editingRef.current = false;
    setEditing(false);
  }
  function revertEditing() {
    const back = baseline.current;
    editingRef.current = false;
    setEditing(false);
    if (back != null) preview(back);
  }

  if (on === null || !writeEnabled.current) return null;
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
        if (editingRef.current) {
          event?.stopPropagation?.();
          event?.preventDefault?.();
          revertEditing();
        }
      }}
      onOptionsButton={() => {
        if (!on) return;
        if (editingRef.current) {
          revertEditing();
          return;
        }
        baseline.current = 80;
        commit(80);
        playLimitConfirm();
      }}
      onGamepadFocus={(event) => {
        (event.currentTarget as HTMLElement | null)?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
      }}
      onGamepadBlur={() => {
        if (editingRef.current) revertEditing();
      }}
      onGamepadDirection={(event) => {
        const button = event.detail.button;
        if (!on || !editingRef.current || shownLimit.current == null || (button !== GamepadButton.DIR_LEFT && button !== GamepadButton.DIR_RIGHT)) return false;
        const previous = shownLimit.current;
        preview(shownLimit.current + (button === GamepadButton.DIR_RIGHT ? 1 : -1));
        playLimitStep(previous, shownLimit.current);
        return true;
      }}
      onKeyDown={(event) => {
        if (!on || !editingRef.current || shownLimit.current == null || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
        event.preventDefault();
        const previous = shownLimit.current;
        preview(shownLimit.current + (event.key === "ArrowRight" ? 1 : -1));
        playLimitStep(previous, shownLimit.current);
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
              const dragging = event.pointerType !== "touch";
              gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dragging };
              if (!dragging) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              const next = point(event);
              if (next != null && shownLimit.current != null) { const previous = shownLimit.current; preview(next); playLimitStep(previous, shownLimit.current); }
            }}
            onPointerMove={(event) => {
              const current = gesture.current;
              if (!on || !current || current.id !== event.pointerId) return;
              if (!current.dragging) {
                const dx = Math.abs(event.clientX - current.x);
                const dy = Math.abs(event.clientY - current.y);
                if (dy > 6 && dy >= dx) { gesture.current = null; return; }
                if (dx <= 6 || dx <= dy) return;
                current.dragging = true;
                event.currentTarget.setPointerCapture(event.pointerId);
              }
              const next = point(event);
              if (next != null && shownLimit.current != null) { const previous = shownLimit.current; preview(next); playLimitStep(previous, shownLimit.current); }
            }}
            onPointerUp={() => {
              if (gesture.current?.dragging && shownLimit.current != null) {
                commit(shownLimit.current);
                playLimitConfirm();
                baseline.current = shownLimit.current;
                editingRef.current = false;
                setEditing(false);
              }
              gesture.current = null;
            }}
            onPointerCancel={() => { gesture.current = null; }}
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
