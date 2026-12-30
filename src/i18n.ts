import { useSyncExternalStore } from "react";
import { gameOverview } from "./gamePresentation";
import { en, type MessageKey } from "./locales/en";
import { es } from "./locales/es";
import { ja } from "./locales/ja";
import { ko } from "./locales/ko";
import { pt } from "./locales/pt";
import { zhCn } from "./locales/zh-cn";
import { zhTw } from "./locales/zh-tw";

export type Locale = "en" | "zh-cn" | "zh-tw" | "pt" | "es" | "ja" | "ko";
export const locales = ["zh-cn", "zh-tw", "en", "pt", "es", "ja", "ko"] as const satisfies readonly Locale[];

const catalogs: Record<Locale, Record<MessageKey, string>> = { en, "zh-cn": zhCn, "zh-tw": zhTw, pt, es, ja, ko };
const storageKey = "power-timeline.locale";
const listeners = new Set<() => void>();

function languageHints(): string[] {
  const hints: string[] = [];
  if (typeof window !== "undefined") {
    const fromQuery = new URLSearchParams(window.location.search).get("LANGUAGE");
    if (fromQuery) hints.push(fromQuery);
    const manager = (window as { LocalizationManager?: { m_strLocale?: string; m_code?: string } }).LocalizationManager;
    if (manager?.m_strLocale) hints.push(manager.m_strLocale);
    if (manager?.m_code) hints.push(manager.m_code);
    if (document.documentElement.lang) hints.push(document.documentElement.lang);
  }
  if (typeof navigator !== "undefined") {
    hints.push(navigator.language);
    hints.push(...navigator.languages);
  }
  return hints;
}

function matchSingleHint(raw: string): Locale | null {
  const h = raw.trim().toLowerCase();
  if (!h) return null;
  if (/(?:^|[^a-z])(?:tchinese|zh[-_](?:hant|tw|hk|mo))(?:$|[^a-z])/.test(h)) return "zh-tw";
  if (/(?:^|[^a-z])(?:schinese|zh(?:[-_](?:hans|cn|sg|my))?)(?:$|[^a-z])/.test(h)) return "zh-cn";
  if (/(?:^|[^a-z])(?:japanese|ja)(?:$|[^a-z])/.test(h)) return "ja";
  if (/(?:^|[^a-z])(?:koreana|korean|ko)(?:$|[^a-z])/.test(h)) return "ko";
  if (/(?:^|[^a-z])(?:portuguese|brazilian|pt)(?:$|[^a-z])/.test(h)) return "pt";
  if (/(?:^|[^a-z])(?:spanish|latam|es)(?:$|[^a-z])/.test(h)) return "es";
  if (/(?:^|[^a-z])(?:english|en)(?:$|[^a-z])/.test(h)) return "en";
  return null;
}

export function detectLocale(): Locale {
  for (const hint of languageHints()) {
    const matched = matchSingleHint(hint);
    if (matched) return matched;
  }
  return "en";
}

function storedLocale(): Locale | null {
  try {
    const saved = localStorage.getItem(storageKey);
    return saved !== null && (locales as readonly string[]).includes(saved) ? saved as Locale : null;
  } catch {
    return null;
  }
}

let current = storedLocale() ?? detectLocale();

function emit() {
  for (const listener of listeners) listener();
}

export function getLocale(): Locale {
  return current;
}

export function localeOverride(): Locale | null {
  return storedLocale();
}

export function setLocale(next: Locale) {
  try { localStorage.setItem(storageKey, next); } catch { /* private mode still switches for this session */ }
  if (next === current) return;
  current = next;
  emit();
}

export function clearLocaleOverride(strict = false) {
  try { localStorage.removeItem(storageKey); } catch (error) { if (strict) throw error; }
  const detected = detectLocale();
  if (detected === current) return;
  current = detected;
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale, getLocale);
}

export function numberLocale(): string {
  const tags: Record<Locale, string> = { "zh-cn": "zh-CN", "zh-tw": "zh-TW", en: "en", pt: "pt-PT", es: "es-ES", ja: "ja", ko: "ko" };
  return tags[getLocale()];
}

export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  let text = catalogs[getLocale()][key] ?? catalogs.en[key];
  if (!vars) return text;
  for (const [name, value] of Object.entries(vars)) text = text.replace(new RegExp(`\\{${name}\\}`, "g"), String(value));
  return text;
}

const unnamedGame = /^(?:游戏|遊戲) (\d+)$/;

export function displayGameName(name: string, id?: string): string {
  const currentName = gameOverview(id)?.display_name;
  if (currentName?.trim()) return currentName;
  const match = unnamedGame.exec(name);
  if (match && (id === undefined || match[1] === id)) return t("game.unnamed", { id: match[1] });
  return name;
}
