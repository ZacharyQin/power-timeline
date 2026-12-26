import { durationText } from "./components";
import { t } from "./i18n";
import type { MessageKey } from "./locales/en";
import type { PowerInfo } from "./types";

const chargeReasons: Record<string, MessageKey> = {
  charge_end_unobserved: "charge.unobserved",
  sampling_gap: "charge.samplingGap",
  suspend: "charge.suspend",
  clock_discontinuity: "charge.clock",
  battery_state_unknown: "charge.unknownState",
  sampling_stale: "charge.stale",
};

export function lastChargeText(info: PowerInfo, now = Date.now() / 1000): string {
  if (now < info.timestamp || now - info.timestamp > 10) return t("charge.unknown");
  if (info.battery.state.toLowerCase() === "charging") return t("charge.charging");
  return info.last_charge.elapsed_seconds === null ? t("charge.unknown") : durationText(info.last_charge.elapsed_seconds);
}

export function lastChargeReason(info: PowerInfo): string | undefined {
  if (info.last_charge.reason === "charging") return t("charge.still");
  if (!info.last_charge.reason) return undefined;
  const key = chargeReasons[info.last_charge.reason];
  return key ? t(key) : t("charge.unconfirmed");
}

export function chargeEstimateText(info: PowerInfo | null, state: string, supply: string, sampleAt: number | null, now = Date.now() / 1000): string {
  if (sampleAt === null || now < sampleAt || now - sampleAt > 10) return t("charge.expired");
  const normalized = state.toLowerCase();
  if (normalized === "full") return t("charge.full");
  if (normalized === "not charging" || normalized === "discharging") return t("charge.notCharging");
  if (normalized !== "charging" || supply !== "external") return t("charge.noEstimate");
  if (!info || info.battery.state.toLowerCase() !== "charging") return t("charge.noEstimate");
  const estimate = info.estimate;
  if (now < info.timestamp || now - info.timestamp > 30 || estimate.updated_at === null || now < estimate.updated_at || now - estimate.updated_at > 90 || estimate.status === "stale") return t("charge.estimateStale");
  if (estimate.status !== "available" || estimate.seconds === null || estimate.seconds <= 0) return t("charge.noEstimate");
  const minutes = Math.ceil(estimate.seconds / 60);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours > 0 && rest > 0) return t("common.aboutHoursMinutes", { hours, minutes: rest });
  if (hours > 0) return t("common.aboutHours", { hours });
  return t("common.aboutMinutes", { minutes });
}

export interface BatteryPackCellRect {
  readonly x: number;
  readonly width: number;
}

export interface BatteryPackView {
  readonly isDeckLPack: boolean;
  readonly title: string;
  readonly cells: readonly BatteryPackCellRect[];
  readonly sailingSupported: boolean;
}

export function deriveAdapterDisplayText(
  supply: string | null | undefined,
  adapter: PowerInfo["adapter"] | null | undefined,
  tr: (key: MessageKey, params?: Record<string, string | number>) => string = t,
): string {
  if (adapter?.limit_w != null && Number.isFinite(adapter.limit_w) && adapter.limit_w > 0) {
    return `${Math.round(adapter.limit_w)}W`;
  }
  if (supply === "external") {
    const proto = adapter?.protocol?.trim() || null;
    const cur = adapter?.current_a != null && Number.isFinite(adapter.current_a) && adapter.current_a > 0
      ? `${adapter.current_a.toFixed(1)}A`
      : null;
    if (proto && cur) return `${proto} · ${cur}`;
    if (proto) return proto;
    if (cur) return cur;
    return tr("supply.external");
  }
  return tr("power.unplugged");
}

export function deriveBatteryPackView(
  battery: PowerInfo["battery"] | null | undefined,
  tr: (key: MessageKey, params?: Record<string, string | number>) => string = t,
): BatteryPackView {
  const isDeckLPack = (battery?.pack_layout ?? "deck_l_2s1p") === "deck_l_2s1p";
  const sailingSupported = battery?.sailing_supported !== false;
  if (isDeckLPack) {
    return {
      isDeckLPack: true,
      title: tr("power.dualCell"),
      cells: [],
      sailingSupported,
    };
  }
  const rawSeries = battery?.series_cells ?? (
    battery?.voltage_v != null
      ? (battery.voltage_v >= 13.6 ? 4 : battery.voltage_v >= 9.8 ? 3 : battery.voltage_v >= 6.0 ? 2 : null)
      : null
  );
  const count = rawSeries && rawSeries >= 2 && rawSeries <= 6 ? rawSeries : 4;
  const title = rawSeries ? tr("power.seriesPack", { cells: rawSeries }) : tr("power.rectPack");
  const innerX = 22;
  const innerW = 344;
  const gap = 8;
  const cellW = Number(((innerW - gap * (count - 1)) / count).toFixed(1));
  const cells: BatteryPackCellRect[] = Array.from({ length: count }, (_, idx) => ({
    x: Number((innerX + idx * (cellW + gap)).toFixed(1)),
    width: cellW,
  }));
  return {
    isDeckLPack: false,
    title,
    cells,
    sailingSupported,
  };
}
