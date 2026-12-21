import { invalidateQueries, receiveSnapshot } from "./data";
import { clearLocaleOverride } from "./i18n";
import { clearPadHapticsOverride, clearRightStickScrollOverride, clearSteamDeckStyleOverride } from "./qamHardwareState";
import { resetRememberedIcons } from "./iconCache";
import { clearHistoryView } from "./viewState";
import type { StorageClearResult } from "./types";

const applied = new Map<string, string | null>();

export function receiveStorageChange(result: StorageClearResult): string | null {
  if (result.state === "pending") return null;
  if (applied.has(result.operation_id)) return applied.get(result.operation_id)!;
  let preferenceError: string | null = null;
  if (result.categories.includes("icons")) resetRememberedIcons();
  if (result.categories.includes("settings")) {
    for (const reset of [() => clearLocaleOverride(true), () => clearPadHapticsOverride(true), () => clearRightStickScrollOverride(true), () => clearSteamDeckStyleOverride(true)]) {
      try { reset(); } catch (error) { preferenceError = String(error); }
    }
  }
  if (result.categories.includes("history")) clearHistoryView();
  if (result.snapshot) receiveSnapshot(result.snapshot);
  invalidateQueries();
  if (preferenceError === null) applied.set(result.operation_id, null);
  while (applied.size > 64) applied.delete(applied.keys().next().value!);
  return preferenceError;
}
