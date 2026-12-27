import { durationText } from "./components";
import { resolveDeviceVisualProfile, resolveDeviceVisualVariant, type DeviceVisualVariant } from "./deviceVisualProfile";
import { t } from "./i18n";
import type { MessageKey } from "./locales/en";
import type { HardwareTopology, PowerInfo } from "./types";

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
  if ((info.battery?.state ?? "").toLowerCase() === "charging") return t("charge.charging");
  const elapsed = info.last_charge?.elapsed_seconds ?? null;
  return elapsed === null ? t("charge.unknown") : durationText(elapsed);
}

export function lastChargeReason(info: PowerInfo): string | undefined {
  const reason = info.last_charge?.reason;
  if (reason === "charging") return t("charge.still");
  if (!reason) return undefined;
  const key = chargeReasons[reason];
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

export interface BatteryPackBlueprintCell {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rx: number;
  readonly label: string;
}

export interface BlueprintCellFillGeometry {
  readonly fillY: number;
  readonly fillHeight: number;
  readonly limitY: number | null;
}

export function computeBlueprintCellFill(
  cell: Pick<BatteryPackBlueprintCell, "y" | "height">,
  fillPct: number,
  limitPct: number | null = null,
): BlueprintCellFillGeometry {
  const clampedFill = Number.isFinite(fillPct) ? Math.max(0, Math.min(100, fillPct)) : 0;
  const fillHeight = Number(((cell.height * clampedFill) / 100).toFixed(1));
  const fillY = Number((cell.y + cell.height - fillHeight).toFixed(1));
  const hasLimit =
    limitPct !== null && Number.isFinite(limitPct) && limitPct >= 20 && limitPct <= 100;
  const limitY = hasLimit
    ? Number((cell.y + cell.height - (cell.height * limitPct) / 100).toFixed(1))
    : null;
  return { fillY, fillHeight, limitY };
}

export interface BatteryPackView {
  readonly isDeckLPack: boolean;
  readonly variant: DeviceVisualVariant;
  readonly orientation: "deck_l" | "horizontal" | "vertical";
  readonly title: string;
  readonly seriesCount: number;
  readonly cells: readonly BatteryPackCellRect[];
  readonly casingPath: string;
  readonly cellBoxes: readonly BatteryPackBlueprintCell[];
  readonly packBounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly chargeLimitSupported: boolean;
  readonly sailingSupported: boolean;
}

function transformXyPath(path: string, sx: number, sy: number, tx: number, ty: number): string {
  let idx = 0;
  return path.replace(/[-+]?\d*\.?\d+/g, (tok) => {
    const val = Number(tok);
    const out = idx % 2 === 0 ? tx + val * sx : ty + val * sy;
    idx += 1;
    return out.toFixed(1);
  });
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

function makeSyntheticTopology(model: string): HardwareTopology {
  return {
    observed_at: 0,
    usb_c: {
      supply_protocol: "unknown",
      is_direct_charger: false,
      is_reverse_power: false,
      displays: [],
      dock: null,
      peripherals: [],
    },
    internal: {
      board: { model, apu: null, ram_gb: null, ram_type: null },
      nvme: {
        model: null,
        capacity_bytes: null,
        used_bytes: null,
        home_used_bytes: null,
        temp_composite_c: null,
        temp_ctrl_c: null,
        temp_nand_c: null,
        pcie_gen: null,
        pcie_lanes: null,
      },
      tf_card: null,
      wifi: {
        iface: null,
        ssid: null,
        band_ghz: null,
        link_mbps: null,
        signal_dbm: null,
        ipv4: null,
        is_default_route: false,
      },
    },
    bluetooth: { powered: false, adapter_version: null, devices: [] },
    errors: {},
  };
}

export function deriveBatteryPackView(
  battery: PowerInfo["battery"] | null | undefined,
  tr: (key: MessageKey, params?: Record<string, string | number>) => string = t,
  topology?: HardwareTopology | null,
): BatteryPackView {
  const modelHint = battery?.board_model || topology?.internal?.board?.model || null;
  const hintedVariant = modelHint ? resolveDeviceVisualVariant(modelHint) : null;
  const hasExplicitNonDeckHint =
    hintedVariant !== null && hintedVariant !== "steam_deck" && hintedVariant !== "steam_deck_dark";
  const isDeckLPack = !hasExplicitNonDeckHint && (battery?.pack_layout ?? "deck_l_2s1p") === "deck_l_2s1p";
  const sailingSupported = battery?.sailing_supported !== false && !hasExplicitNonDeckHint;
  const chargeLimitSupported = battery?.charge_limit_supported !== false;

  if (isDeckLPack) {
    return {
      isDeckLPack: true,
      variant: "steam_deck",
      orientation: "deck_l",
      title: tr("power.dualCell"),
      seriesCount: 2,
      cells: [],
      casingPath: "",
      cellBoxes: [],
      packBounds: { x: 22, y: 18, width: 342, height: 126 },
      chargeLimitSupported,
      sailingSupported,
    };
  }

  const rawSeries = battery?.series_cells ?? (
    battery?.voltage_v != null
      ? (battery.voltage_v >= 13.6 ? 4 : battery.voltage_v >= 9.8 ? 3 : battery.voltage_v >= 6.0 ? 2 : null)
      : null
  );
  const count = rawSeries && rawSeries >= 2 && rawSeries <= 6 ? rawSeries : 4;
  const innerX = 22;
  const innerW = 344;
  const gap = 8;
  const cellW = Number(((innerW - gap * (count - 1)) / count).toFixed(1));
  const cells: BatteryPackCellRect[] = Array.from({ length: count }, (_, idx) => ({
    x: Number((innerX + idx * (cellW + gap)).toFixed(1)),
    width: cellW,
  }));

  const profile = resolveDeviceVisualProfile(
    makeSyntheticTopology(hasExplicitNonDeckHint && modelHint ? modelHint : "Generic Handheld"),
    "dark_xray",
  );
  const variant = profile.variant;
  const isVertical = variant === "legion_go_s" || variant === "zotac_zone" || variant === "ayaneo_next";

  let title: string;
  if (variant === "msi_claw_a1m" || variant === "msi_claw_8") {
    title = tr("power.packWinged", { cells: count });
  } else if (variant === "rog_ally") {
    title = tr("power.packUNotch", { cells: count });
  } else if (variant === "legion_go") {
    title = tr("power.packDualPouch", { cells: count });
  } else if (variant === "legion_go_s" || variant === "ayaneo_next") {
    title = tr("power.packVerticalBay", { cells: count });
  } else if (variant === "zotac_zone") {
    title = tr("power.packVerticalStack", { cells: count });
  } else {
    title = rawSeries ? tr("power.seriesPack", { cells: rawSeries }) : tr("power.rectPack");
  }

  const srcX = profile.battery.fillX;
  const srcW = Math.max(1, profile.battery.fillW);
  const srcY = profile.battery.y1;
  const srcH = Math.max(1, profile.battery.y2 - profile.battery.y1);

  const availX = isVertical ? 18 : 18;
  const availY = isVertical ? 12 : 54;
  const availW = isVertical ? 152 : 352;
  const availH = isVertical ? 140 : 94;

  let sx: number;
  let sy: number;
  if (isVertical) {
    const s = Math.min(availW / srcW, availH / srcH);
    sx = s;
    sy = s;
  } else {
    const isFlatBrick =
      variant === "rog_ally_x" ||
      variant === "rog_xbox_ally_x" ||
      variant === "rog_xbox_ally" ||
      variant === "generic_handheld";
    sx = Math.min(availW / srcW, (availH / srcH) * (isFlatBrick ? 1.45 : 1.15));
    sy = Math.min(availH / srcH, sx * (isFlatBrick ? 1.35 : 1.14));
  }

  const tx = availX + (availW - srcW * sx) / 2 - srcX * sx;
  const ty = availY + (availH - srcH * sy) / 2 - srcY * sy;
  const casingPath = transformXyPath(profile.battery.path, sx, sy, tx, ty);

  const rawCells = profile.vectorChassis?.batteryCells ?? [];
  let cellBoxes: BatteryPackBlueprintCell[];
  if (rawCells.length <= 1 || variant === "generic_handheld") {
    const base = rawCells[0] ?? { x: srcX + 2.2, y: srcY + 2.0, w: srcW - 4.4, h: srcH - 4.0 };
    const bx = tx + base.x * sx;
    const by = ty + base.y * sy;
    const bw = base.w * sx;
    const bh = base.h * sy;
    const seamGap = 5.5;
    const subW = (bw - seamGap * (count - 1)) / count;
    cellBoxes = Array.from({ length: count }, (_, idx) => ({
      x: Number((bx + idx * (subW + seamGap)).toFixed(1)),
      y: Number(by.toFixed(1)),
      width: Number(subW.toFixed(1)),
      height: Number(bh.toFixed(1)),
      rx: 6,
      label: `S${idx + 1}`,
    }));
  } else {
    cellBoxes = rawCells.map((c, idx) => ({
      x: Number((tx + c.x * sx).toFixed(1)),
      y: Number((ty + c.y * sy).toFixed(1)),
      width: Number((c.w * sx).toFixed(1)),
      height: Number((c.h * sy).toFixed(1)),
      rx: 6,
      label: rawCells.length === count ? `S${idx + 1}` : `P${idx + 1}`,
    }));
  }

  const minX = Math.min(...cellBoxes.map((c) => c.x));
  const minY = Math.min(...cellBoxes.map((c) => c.y));
  const maxX = Math.max(...cellBoxes.map((c) => c.x + c.width));
  const maxY = Math.max(...cellBoxes.map((c) => c.y + c.height));

  return {
    isDeckLPack: false,
    variant,
    orientation: isVertical ? "vertical" : "horizontal",
    title,
    seriesCount: count,
    cells,
    casingPath,
    cellBoxes,
    packBounds: {
      x: Number(minX.toFixed(1)),
      y: Number(minY.toFixed(1)),
      width: Number(Math.max(1, maxX - minX).toFixed(1)),
      height: Number(Math.max(1, maxY - minY).toFixed(1)),
    },
    chargeLimitSupported,
    sailingSupported,
  };
}
