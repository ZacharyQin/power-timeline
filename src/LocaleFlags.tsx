import { Focusable, NavEntryPositionPreferences } from "@decky/ui";
import { useRef } from "react";
import { setLocale, t, useLocale, type Locale } from "./i18n";

export interface LocaleOption {
  locale: Locale;
  label: string;
  short: string;
  confirm: string;
}

export const LOCALE_FLAGS: LocaleOption[] = [
  { locale: "zh-cn", label: "简体中文", short: "简体中文", confirm: "使用简体中文" },
  { locale: "zh-tw", label: "繁體中文", short: "繁體中文", confirm: "使用繁體中文" },
  { locale: "en", label: "English", short: "English", confirm: "Use English" },
  { locale: "pt", label: "Português", short: "Português", confirm: "Usar português" },
  { locale: "es", label: "Español", short: "Español", confirm: "Usar español" },
  { locale: "ja", label: "日本語", short: "日本語", confirm: "日本語を使う" },
  { locale: "ko", label: "한국어", short: "한국어", confirm: "한국어 사용" },
];

export const LOCALE_ROWS: { items: LocaleOption[]; offset: number }[] = [
  { items: LOCALE_FLAGS.slice(0, 4), offset: 0 },
  { items: LOCALE_FLAGS.slice(4), offset: 4 },
];

export function getLocaleLabel(locale: Locale): string {
  return LOCALE_FLAGS.find((item) => item.locale === locale)?.label ?? locale;
}

export function LanguageTranslateIcon({ size = 15 }: { size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m10.5 21 5.25-11.25L21 21m-9-3h7.5M3 5.621a48.474 48.474 0 0 1 6-.371m0 0c1.12 0 2.233.038 3.334.114M9 5.25V3m3.334 2.364C11.176 10.658 7.69 15.08 3 17.502m9.334-12.138c.896.061 1.785.147 2.666.257m-4.589 8.495a18.023 18.023 0 0 1-3.827-5.802" />
    </svg>
  );
}

export function LocaleFlags() {
  const locale = useLocale();
  const nodes = useRef<(HTMLDivElement | null)[]>([]);
  const gesture = useRef({ x: 0, index: 0, moved: false });
  const focusFlag = (index: number) => nodes.current[Math.max(0, Math.min(LOCALE_FLAGS.length - 1, index))]?.focus();
  return (
    <div
      className="pt-locale-row"
      onPointerDown={(event) => {
        const hit = event.target instanceof Element ? event.target.closest("[data-index]") : null;
        gesture.current = { x: event.clientX, index: hit ? Number(hit.getAttribute("data-index")) : 0, moved: false };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const distance = event.clientX - gesture.current.x;
        if (Math.abs(distance) < 28) return;
        gesture.current.moved = true;
        gesture.current.x = event.clientX;
        gesture.current.index = Math.max(0, Math.min(LOCALE_FLAGS.length - 1, gesture.current.index + (distance < 0 ? 1 : -1)));
        focusFlag(gesture.current.index);
      }}
      onPointerUp={(event) => {
        if (gesture.current.moved) return;
        const hit = event.target instanceof Element ? event.target.closest("[data-index]") : null;
        const index = hit ? Number(hit.getAttribute("data-index")) : gesture.current.index;
        if (Number.isInteger(index) && LOCALE_FLAGS[index]) setLocale(LOCALE_FLAGS[index].locale);
      }}
    >
      <style>{`
        .pt-locale-row { display: block; max-width: 100%; touch-action: pan-y; }
        .pt-locale-flags { display: flex; flex-direction: column; gap: 6px; width: 100%; }
        .pt-locale-flags-row { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; width: 100%; }
        .pt-locale-flags-row[data-cols="3"] { grid-template-columns: repeat(3, minmax(0, 1fr)); }
        .pt-locale-flag {
          position: relative; display: flex; align-items: center; justify-content: center; gap: 5.5px;
          height: 31px; padding: 0 7px; border-radius: 8px; cursor: pointer; box-sizing: border-box;
          border: 1px solid rgba(255, 255, 255, 0.09); background: rgba(7, 12, 18, 0.48);
          color: #cdd8e4; font-size: 10px; font-weight: 700; white-space: nowrap; transition: all 0.14s ease;
        }
        .pt-locale-dot {
          width: 5px; height: 5px; border-radius: 50%; flex-shrink: 0;
          background: rgba(255, 255, 255, 0.18); transition: all 0.14s ease;
        }
        .pt-locale-flag-current {
          border-color: rgba(123, 220, 197, 0.55);
          background: linear-gradient(180deg, rgba(42, 167, 140, 0.18), rgba(14, 42, 39, 0.28));
          color: #9df0dc;
        }
        .pt-locale-flag-current .pt-locale-dot {
          background: #7bdcc5;
          box-shadow: 0 0 6px rgba(123, 220, 197, 0.72);
        }
        .pt-locale-flag:is(:hover, .gpfocus, .gpfocuswithin, :focus-visible) {
          border-color: rgba(123, 220, 197, 0.88);
          background: rgba(22, 35, 48, 0.9);
          box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45);
          color: #fff;
          outline: none;
        }
        .pt-locale-flag-current:is(:hover, .gpfocus, .gpfocuswithin, :focus-visible) {
          border-color: rgba(123, 220, 197, 0.95);
          background: linear-gradient(180deg, rgba(42, 167, 140, 0.3), rgba(18, 52, 47, 0.46));
          box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.55);
          color: #fff;
        }
      `}</style>
      <Focusable
        className="pt-locale-flags"
        flow-children="column"
        navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
        aria-label={t("lang.row")}
      >
        {LOCALE_ROWS.map((row, rowIndex) => (
          <Focusable
            key={rowIndex}
            className="pt-locale-flags-row"
            data-cols={row.items.length}
            flow-children="row"
            navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
          >
            {row.items.map((flag, colIndex) => {
              const index = row.offset + colIndex;
              const isCurrent = locale === flag.locale;
              return (
                <Focusable
                  key={flag.locale}
                  noFocusRing
                  className={`pt-locale-flag${isCurrent ? " pt-locale-flag-current" : ""}`}
                  data-index={index}
                  data-locale={flag.locale}
                  aria-selected={isCurrent}
                  ref={(node: HTMLDivElement | null) => { nodes.current[index] = node; }}
                  onOKButton={() => setLocale(flag.locale)}
                  onActivate={() => {
                    if (gesture.current.moved) {
                      gesture.current.moved = false;
                      return;
                    }
                    setLocale(flag.locale);
                  }}
                  onOKActionDescription={flag.confirm}
                >
                  <i className="pt-locale-dot" aria-hidden="true" />
                  <span>{flag.label}</span>
                </Focusable>
              );
            })}
          </Focusable>
        ))}
      </Focusable>
    </div>
  );
}
