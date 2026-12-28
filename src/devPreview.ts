import { useSyncExternalStore } from "react";
import { isSlotlessHandheldModel } from "./deviceVisualProfile.ts";
import type { BatteryHealthHistory, GamepadDeviceInfo, HardwareTopology, PowerInfo, Snapshot, Timeline } from "./types";

const BUILD_DEV_PREVIEW: boolean | null = null;

export const DEV_PREVIEW_SENTINEL = "PT_DEV_PREVIEW_ENABLED_BUILD";

export type DevDevicePresetId =
  | "auto"
  | "msi_claw_a1m"
  | "msi_claw_8"
  | "rog_ally"
  | "rog_ally_x"
  | "rog_xbox_ally_x"
  | "rog_xbox_ally"
  | "legion_go"
  | "legion_go_s"
  | "zotac_zone"
  | "ayaneo_next"
  | "steam_deck_oled";

export interface DevDevicePresetSpec {
  id: DevDevicePresetId;
  shortLabel: string;
  board: {
    model: string;
    apu: string;
    ram_gb: number;
    ram_type: string;
  } | null;
  physicalCores: number | null;
  batteryWh: number | null;
  chargeDesignMah?: number | null;
  packLayout: "deck_l_2s1p" | "rect_pack";
  seriesCells: number | null;
  nominalVoltageV: number | null;
  chargeLimitSupported: boolean;
  sailingSupported: boolean;
  batteryMaker?: string;
  batteryModel?: string;
  nullBatteryTemp: boolean;
  nonDeckFan: boolean;
  fallbackFanRpm: number;
}

export const DEV_DEVICE_PRESETS: readonly DevDevicePresetSpec[] = [
  {
    id: "auto",
    shortLabel: "Auto",
    board: null,
    physicalCores: null,
    batteryWh: null,
    packLayout: "deck_l_2s1p",
    seriesCells: null,
    nominalVoltageV: null,
    chargeLimitSupported: true,
    sailingSupported: true,
    nullBatteryTemp: false,
    nonDeckFan: false,
    fallbackFanRpm: 0,
  },
  {
    id: "msi_claw_a1m",
    shortLabel: "MSI Claw A1M",
    board: {
      model: "Claw A1M",
      apu: "Intel Core Ultra 7 155H",
      ram_gb: 16,
      ram_type: "LPDDR5",
    },
    physicalCores: 16,
    batteryWh: 53.0,
    packLayout: "rect_pack",
    seriesCells: 4,
    nominalVoltageV: 15.40,
    chargeLimitSupported: true,
    sailingSupported: false,
    batteryMaker: "MSI",
    batteryModel: "BTY-M4A",
    nullBatteryTemp: true,
    nonDeckFan: true,
    fallbackFanRpm: 3600,
  },
  {
    id: "msi_claw_8",
    shortLabel: "MSI Claw 8 AI+",
    board: {
      model: "Claw 8 AI+ A2VM",
      apu: "Intel Core Ultra 7 258V",
      ram_gb: 32,
      ram_type: "LPDDR5X",
    },
    physicalCores: 8,
    batteryWh: 80.0,
    packLayout: "rect_pack",
    seriesCells: 4,
    nominalVoltageV: 15.44,
    chargeLimitSupported: true,
    sailingSupported: false,
    batteryMaker: "MSI",
    batteryModel: "BTY-M56",
    nullBatteryTemp: false,
    nonDeckFan: true,
    fallbackFanRpm: 3400,
  },
  {
    id: "rog_ally",
    shortLabel: "ROG Ally",
    board: {
      model: "ROG Ally RC71L",
      apu: "AMD Ryzen Z1 Extreme",
      ram_gb: 16,
      ram_type: "LPDDR5",
    },
    physicalCores: 8,
    batteryWh: 40.0,
    packLayout: "rect_pack",
    seriesCells: 4,
    nominalVoltageV: 15.48,
    chargeLimitSupported: true,
    sailingSupported: false,
    batteryMaker: "ASUS",
    batteryModel: "C41N2208",
    nullBatteryTemp: false,
    nonDeckFan: true,
    fallbackFanRpm: 3400,
  },
  {
    id: "rog_ally_x",
    shortLabel: "ROG Ally X",
    board: {
      model: "ROG Ally X RC72LA",
      apu: "AMD Ryzen Z1 Extreme",
      ram_gb: 24,
      ram_type: "LPDDR5X",
    },
    physicalCores: 8,
    batteryWh: 80.0,
    packLayout: "rect_pack",
    seriesCells: 4,
    nominalVoltageV: 15.48,
    chargeLimitSupported: true,
    sailingSupported: false,
    batteryMaker: "ASUS",
    batteryModel: "C41N2311",
    nullBatteryTemp: false,
    nonDeckFan: true,
    fallbackFanRpm: 3500,
  },
  {
    id: "rog_xbox_ally_x",
    shortLabel: "ROG Xbox Ally X",
    board: {
      model: "ROG Xbox Ally X RC73XA",
      apu: "AMD Ryzen AI Z2 Extreme",
      ram_gb: 24,
      ram_type: "LPDDR5X",
    },
    physicalCores: 8,
    batteryWh: 80.0,
    packLayout: "rect_pack",
    seriesCells: 4,
    nominalVoltageV: 16.06,
    chargeLimitSupported: true,
    sailingSupported: false,
    batteryMaker: "ASUS",
    batteryModel: "C41N2402",
    nullBatteryTemp: true,
    nonDeckFan: true,
    fallbackFanRpm: 3600,
  },
  {
    id: "rog_xbox_ally",
    shortLabel: "ROG Xbox Ally",
    board: {
      model: "ROG Xbox Ally RC73YA",
      apu: "AMD Ryzen Z2 A",
      ram_gb: 16,
      ram_type: "LPDDR5X",
    },
    physicalCores: 4,
    batteryWh: 60.0,
    packLayout: "rect_pack",
    seriesCells: 3,
    nominalVoltageV: 11.55,
    chargeLimitSupported: true,
    sailingSupported: false,
    batteryMaker: "ASUS",
    batteryModel: "C31N2402",
    nullBatteryTemp: false,
    nonDeckFan: true,
    fallbackFanRpm: 3300,
  },
  {
    id: "legion_go",
    shortLabel: "Legion Go",
    board: {
      model: "83E1",
      apu: "AMD Ryzen Z1 Extreme",
      ram_gb: 16,
      ram_type: "LPDDR5X",
    },
    physicalCores: 8,
    batteryWh: 49.2,
    packLayout: "rect_pack",
    seriesCells: 2,
    nominalVoltageV: 7.76,
    chargeLimitSupported: false,
    sailingSupported: false,
    batteryMaker: "Lenovo",
    batteryModel: "L23M2PK0",
    nullBatteryTemp: false,
    nonDeckFan: true,
    fallbackFanRpm: 3500,
  },
  {
    id: "legion_go_s",
    shortLabel: "Legion Go S",
    board: {
      model: "83N6",
      apu: "AMD Ryzen Z2 Go",
      ram_gb: 16,
      ram_type: "LPDDR5X",
    },
    physicalCores: 4,
    batteryWh: 55.5,
    packLayout: "rect_pack",
    seriesCells: 3,
    nominalVoltageV: 11.58,
    chargeLimitSupported: true,
    sailingSupported: false,
    batteryMaker: "Lenovo",
    batteryModel: "L24M3PK0",
    nullBatteryTemp: false,
    nonDeckFan: true,
    fallbackFanRpm: 3400,
  },
  {
    id: "zotac_zone",
    shortLabel: "ZOTAC ZONE",
    board: {
      model: "ZOTAC GAMING ZONE",
      apu: "AMD Ryzen 7 8840U",
      ram_gb: 16,
      ram_type: "LPDDR5X",
    },
    physicalCores: 8,
    batteryWh: 48.5,
    packLayout: "rect_pack",
    seriesCells: 3,
    nominalVoltageV: 11.55,
    chargeLimitSupported: false,
    sailingSupported: false,
    batteryMaker: "ZOTAC",
    batteryModel: "ZT-48Wh",
    nullBatteryTemp: false,
    nonDeckFan: true,
    fallbackFanRpm: 3300,
  },
  {
    id: "ayaneo_next",
    shortLabel: "AYANEO Next",
    board: {
      model: "AYANEO NEXT",
      apu: "AMD Ryzen 7 5800U",
      ram_gb: 16,
      ram_type: "LPDDR4X",
    },
    physicalCores: 8,
    batteryWh: 47.0,
    packLayout: "rect_pack",
    seriesCells: 3,
    nominalVoltageV: 11.55,
    chargeLimitSupported: false,
    sailingSupported: false,
    batteryMaker: "AYANEO",
    batteryModel: "AYA-47Wh",
    nullBatteryTemp: false,
    nonDeckFan: true,
    fallbackFanRpm: 3100,
  },
  {
    id: "steam_deck_oled",
    shortLabel: "Steam Deck OLED",
    board: {
      model: "Galileo",
      apu: "AMD Custom APU 0932",
      ram_gb: 16,
      ram_type: "LPDDR5",
    },
    physicalCores: 4,
    batteryWh: 50.0,
    chargeDesignMah: 6470,
    packLayout: "deck_l_2s1p",
    seriesCells: 2,
    nominalVoltageV: 8.12,
    chargeLimitSupported: true,
    sailingSupported: true,
    batteryMaker: "Valve",
    batteryModel: "Galileo 50Wh",
    nullBatteryTemp: false,
    nonDeckFan: false,
    fallbackFanRpm: 2400,
  },
] as const;

const PRESET_MAP = new Map<DevDevicePresetId, DevDevicePresetSpec>(
  DEV_DEVICE_PRESETS.map((p) => [p.id, p]),
);

export function isDevPreviewEnabled(): boolean {
  if (BUILD_DEV_PREVIEW !== null) {
    if (BUILD_DEV_PREVIEW) {
      (globalThis as { __ptDevBuildTag?: string }).__ptDevBuildTag = DEV_PREVIEW_SENTINEL;
      return true;
    }
    return false;
  }
  const g = globalThis as { __PT_DEV_PREVIEW__?: boolean };
  return g.__PT_DEV_PREVIEW__ === true;
}

let currentPreset: DevDevicePresetId = "auto";
const listeners = new Set<() => void>();

function emitChange() {
  listeners.forEach((fn) => fn());
}

export function getDevDevicePreview(): DevDevicePresetId {
  return isDevPreviewEnabled() ? currentPreset : "auto";
}

export function getDevDevicePresetSpec(id: DevDevicePresetId): DevDevicePresetSpec {
  return PRESET_MAP.get(id) ?? DEV_DEVICE_PRESETS[0];
}

export function setDevDevicePreview(next: DevDevicePresetId): void {
  if (!PRESET_MAP.has(next)) return;
  if (currentPreset === next) return;
  currentPreset = next;
  emitChange();
}

export function cycleDevDevicePreview(): DevDevicePresetId {
  const idx = DEV_DEVICE_PRESETS.findIndex((p) => p.id === currentPreset);
  const next = DEV_DEVICE_PRESETS[(idx + 1) % DEV_DEVICE_PRESETS.length].id;
  setDevDevicePreview(next);
  return next;
}

export function notifyDevPreviewEnvironmentChanged(): void {
  emitChange();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDevDevicePreview(): {
  enabled: boolean;
  preset: DevDevicePresetId;
  spec: DevDevicePresetSpec;
} {
  const readRaw = () => `${isDevPreviewEnabled() ? "1" : "0"}:${currentPreset}`;
  const raw = useSyncExternalStore(subscribe, readRaw, readRaw);
  const enabled = raw.startsWith("1:");
  const preset = (enabled ? raw.slice(2) : "auto") as DevDevicePresetId;
  return {
    enabled,
    preset,
    spec: getDevDevicePresetSpec(preset),
  };
}

function fallbackTopologyWithBoard(board: NonNullable<DevDevicePresetSpec["board"]>): HardwareTopology {
  return {
    observed_at: Math.floor(Date.now() / 1000),
    usb_c: {
      supply_protocol: "unknown",
      is_direct_charger: false,
      is_reverse_power: false,
      displays: [],
      dock: null,
      peripherals: [],
    },
    internal: {
      board: { ...board },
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
    bluetooth: {
      powered: false,
      adapter_version: null,
      devices: [],
    },
    errors: {},
  };
}

export function applyDevDevicePreview(
  preset: DevDevicePresetId,
  snapshot: Snapshot | null,
  powerInfo: PowerInfo | null,
  topology: HardwareTopology | null,
): {
  snapshot: Snapshot | null;
  powerInfo: PowerInfo | null;
  topology: HardwareTopology | null;
} {
  if (!isDevPreviewEnabled() || preset === "auto") {
    return { snapshot, powerInfo, topology };
  }
  const spec = getDevDevicePresetSpec(preset);
  if (!spec.board) {
    return { snapshot, powerInfo, topology };
  }

  const slotless = isSlotlessHandheldModel(spec.board.model);
  const isPlugged =
    snapshot?.sample?.supply === "external" ||
    snapshot?.power_flow?.mode === "external" ||
    powerInfo?.battery?.supply === "external";
  const baseTopo = topology ?? fallbackTopologyWithBoard(spec.board);
  const nextSupplyProtocol = isPlugged
    ? (baseTopo.usb_c?.supply_protocol && baseTopo.usb_c.supply_protocol !== "unknown"
        ? baseTopo.usb_c.supply_protocol
        : "pd")
    : "unknown";
  const nextTopology: HardwareTopology = {
    ...baseTopo,
    usb_c: {
      supply_protocol: nextSupplyProtocol,
      is_direct_charger: Boolean(isPlugged),
      is_reverse_power: false,
      displays: [],
      dock: null,
      peripherals: [],
    },
    internal: {
      ...baseTopo.internal,
      board: { ...spec.board },
      ...(slotless ? { tf_card: null } : {}),
    },
  };

  let nextPowerInfo = powerInfo;
  if (powerInfo) {
    const rawRpm = powerInfo.thermals?.fan_rpm;
    const fanRpm = rawRpm != null && rawRpm > 0 ? rawRpm : spec.fallbackFanRpm;
    const batTemp = spec.nullBatteryTemp
      ? null
      : (powerInfo.thermals?.battery_c ?? 34.5);
    const designWh = spec.batteryWh ?? powerInfo.battery.energy_design_wh;
    const ratio = powerInfo.battery.capacity_ratio_percent ?? 98.5;
    const clampedRatio = Math.min(105, Math.max(50, ratio));
    const fullWh =
      designWh != null
        ? Number(((designWh * clampedRatio) / 100).toFixed(2))
        : powerInfo.battery.energy_full_wh;
    const pctRatio =
      powerInfo.battery.percent != null && Number.isFinite(powerInfo.battery.percent)
        ? Math.max(0, Math.min(100, powerInfo.battery.percent)) / 100
        : null;
    const nowWh =
      fullWh != null && pctRatio != null
        ? Number((fullWh * pctRatio).toFixed(2))
        : powerInfo.battery.energy_now_wh;
    const designMah = spec.chargeDesignMah ?? null;
    const fullMah = designMah !== null ? Math.round((designMah * clampedRatio) / 100) : null;
    const nowMah = fullMah !== null && pctRatio !== null ? Math.round(fullMah * pctRatio) : null;
    nextPowerInfo = {
      ...powerInfo,
      battery: {
        ...powerInfo.battery,
        board_model: spec.board.model,
        manufacturer: spec.batteryMaker ?? powerInfo.battery.manufacturer,
        model: spec.batteryModel ?? powerInfo.battery.model,
        voltage_v: spec.nominalVoltageV ?? powerInfo.battery.voltage_v,
        charge_now_mah: nowMah,
        charge_full_mah: fullMah,
        charge_design_mah: designMah,
        energy_now_wh: nowWh,
        energy_design_wh: designWh,
        energy_full_wh: fullWh,
        energy_basis: designMah !== null ? "design_voltage" : "reported",
        pack_layout: spec.packLayout,
        series_cells: spec.seriesCells ?? powerInfo.battery.series_cells,
        charge_limit_supported: spec.chargeLimitSupported,
        sailing_supported: spec.sailingSupported,
      },
      thermals: {
        ...powerInfo.thermals,
        battery_c: batTemp,
        fan_rpm: fanRpm,
        fan_rpms: ["msi_claw_a1m", "msi_claw_8", "rog_ally", "rog_ally_x", "rog_xbox_ally_x", "rog_xbox_ally"].includes(preset)
          ? (powerInfo.thermals?.fan_rpms && powerInfo.thermals.fan_rpms.length >= 2
              ? powerInfo.thermals.fan_rpms
              : [Math.max(0, Math.round(fanRpm - 140)), Math.round(fanRpm)])
          : undefined,
      },
    };
  }

  let nextSnapshot = snapshot;
  if (snapshot) {
    const omitSoc = preset === "rog_xbox_ally_x";
    const targetCores = spec.physicalCores ?? snapshot.power_flow?.cores_w?.length ?? 4;
    const existingCores = snapshot.power_flow?.cores_w;
    const measuredCoreSum =
      existingCores && existingCores.some((v) => v != null && Number.isFinite(v))
        ? existingCores.reduce<number>((acc, v) => acc + (v != null && Number.isFinite(v) ? v : 0), 0)
        : null;
    const totalCpuW =
      snapshot.sample?.cpu_w ??
      snapshot.power_flow?.rails?.cpu?.w ??
      (snapshot.sample?.apu_w != null ? snapshot.sample.apu_w * 0.52 : measuredCoreSum);
    const synthCores: (number | null)[] =
      totalCpuW != null && Number.isFinite(totalCpuW)
        ? Array.from({ length: targetCores }, (_, idx) => {
            const perCoreBase = Math.max(0.25, totalCpuW / Math.max(1, targetCores));
            return Number((perCoreBase * (0.86 + ((idx * 3) % 5) * 0.07)).toFixed(2));
          })
        : Array.from({ length: targetCores }, () => null);
    nextSnapshot = {
      ...snapshot,
      model: spec.board.model,
      sample: snapshot.sample
        ? {
            ...snapshot.sample,
            ...(omitSoc ? { soc_w: null } : {}),
          }
        : null,
      power_flow: snapshot.power_flow
        ? {
            ...snapshot.power_flow,
            cores_w: synthCores,
            ...(omitSoc
              ? {
                  rails: {
                    ...snapshot.power_flow.rails,
                    soc: { ...snapshot.power_flow.rails.soc, w: null },
                  },
                }
              : {}),
          }
        : {
            timestamp: snapshot.sample?.timestamp ?? Math.floor(Date.now() / 1000),
            mode: isPlugged ? "external" : "battery",
            battery_state: snapshot.sample?.battery_state ?? (isPlugged ? "Charging" : "Discharging"),
            input_w: snapshot.sample?.system_w ?? null,
            input_v: null,
            input_a: null,
            battery_net_w:
              snapshot.sample?.system_w != null
                ? (isPlugged ? 0 : -snapshot.sample.system_w)
                : null,
            battery_v: null,
            battery_a: null,
            apu_w: snapshot.sample?.apu_w ?? null,
            apu_source: null,
            peripheral_w: null,
            difference_w: null,
            pd_voltage_v: null,
            pd_current_a: null,
            rails: {
              cpu: { w: snapshot.sample?.cpu_w ?? totalCpuW, voltage_v: null, current_a: null },
              soc: { w: omitSoc ? null : (snapshot.sample?.soc_w ?? null), voltage_v: null, current_a: null },
              gpu: { w: snapshot.sample?.gpu_w ?? null, voltage_v: null, current_a: null },
            },
            cores_w: synthCores,
            read_span_ms: 0,
            errors: {},
          },
    };
  }

  return {
    snapshot: nextSnapshot,
    powerInfo: nextPowerInfo,
    topology: nextTopology,
  };
}


export function applyDevBatteryHealthPreview(
  preset: DevDevicePresetId,
  history: BatteryHealthHistory | null | undefined,
): BatteryHealthHistory | null | undefined {
  if (!history || !isDevPreviewEnabled() || preset === "auto") {
    return history;
  }
  const spec = getDevDevicePresetSpec(preset);
  if (!spec.board || spec.batteryWh === null) {
    return history;
  }
  const designMah = spec.chargeDesignMah ?? null;
  const designWh = spec.batteryWh;
  return {
    ...history,
    points: history.points.map((point) => {
      const clampedHealth = Math.min(105, Math.max(50, point.health_percent));
      if (designMah !== null) {
        return {
          ...point,
          health_percent: clampedHealth,
          design_capacity: designMah,
          full_capacity: Math.round((designMah * clampedHealth) / 100),
          capacity_unit: "mAh" as const,
        };
      }
      return {
        ...point,
        health_percent: clampedHealth,
        design_capacity: designWh,
        full_capacity: Number(((designWh * clampedHealth) / 100).toFixed(2)),
        capacity_unit: "Wh" as const,
      };
    }),
  };
}

export function applyDevTimelinePreview(
  preset: DevDevicePresetId,
  timeline: Timeline | null | undefined,
): Timeline | null | undefined {
  if (!timeline || !isDevPreviewEnabled() || preset === "auto") {
    return timeline;
  }
  const spec = getDevDevicePresetSpec(preset);
  if (!spec.nullBatteryTemp || !timeline.temperatures) {
    return timeline;
  }
  return {
    ...timeline,
    temperatures: {
      ...timeline.temperatures,
      battery_c: [],
    },
  };
}

export function applyDevGamepadListPreview(
  preset: DevDevicePresetId,
  devices: readonly GamepadDeviceInfo[],
): GamepadDeviceInfo[] {
  if (!isDevPreviewEnabled() || preset === "auto") {
    return [...devices];
  }

  const buildBuiltinOverride = (baseId: string): GamepadDeviceInfo => {
    if (preset === "steam_deck_oled") {
      return {
        id: baseId,
        name: "Steam Deck OLED Controller",
        kind: "steam_deck",
        handheld_model: "steam_deck",
        transport: "internal",
        vid: "28de",
        pid: "1205",
        capabilities: {
          sticks: true,
          left_stick: true,
          right_stick: true,
          triggers: true,
          left_trigger: true,
          right_trigger: true,
          analog_triggers: true,
          touchpad: true,
          dual_trackpads: true,
          touchpad_pressure: true,
          multi_touch: false,
          back_buttons: true,
          rear_button_count: 4,
          stick_touch: true,
          qam_button: true,
          gyro: true,
          rumble: true,
          motor_arch: "trackpad_lra",
        },
      };
    }
    if (preset === "msi_claw_a1m" || preset === "msi_claw_8") {
      const isClaw8 = preset === "msi_claw_8";
      return {
        id: baseId,
        name: isClaw8 ? "MSI Claw 8 AI+ Controller" : "MSI Claw A1M Controller",
        kind: "handheld_pc",
        handheld_model: isClaw8 ? "msi_claw_8" : "msi_claw_a1m",
        transport: "internal",
        vid: "0db0",
        pid: isClaw8 ? "1902" : "1901",
        capabilities: {
          sticks: true,
          left_stick: true,
          right_stick: true,
          triggers: true,
          left_trigger: true,
          right_trigger: true,
          analog_triggers: true,
          touchpad: false,
          dual_trackpads: false,
          touchpad_pressure: false,
          multi_touch: false,
          back_buttons: true,
          rear_button_count: 2,
          stick_touch: false,
          qam_button: true,
          gyro: true,
          rumble: true,
          motor_arch: "hd_lra",
        },
      };
    }
    if (preset === "rog_xbox_ally_x") {
      return {
        id: baseId,
        name: "ROG Xbox Ally X Controller",
        kind: "handheld_pc",
        handheld_model: "rog_xbox_ally_x",
        transport: "internal",
        vid: "0b05",
        pid: "1b4c",
        capabilities: {
          sticks: true,
          left_stick: true,
          right_stick: true,
          triggers: true,
          left_trigger: true,
          right_trigger: true,
          analog_triggers: true,
          touchpad: false,
          dual_trackpads: false,
          touchpad_pressure: false,
          multi_touch: false,
          back_buttons: true,
          rear_button_count: 2,
          stick_touch: false,
          qam_button: true,
          gyro: true,
          rumble: true,
          motor_arch: "hd_lra",
        },
      };
    }
    if (preset === "rog_ally") {
      return {
        id: baseId,
        name: "ROG Ally RC71L Controller",
        kind: "handheld_pc",
        handheld_model: "rog_ally",
        transport: "internal",
        vid: "0b05",
        pid: "1abe",
        capabilities: {
          sticks: true,
          left_stick: true,
          right_stick: true,
          triggers: true,
          left_trigger: true,
          right_trigger: true,
          analog_triggers: true,
          touchpad: false,
          dual_trackpads: false,
          touchpad_pressure: false,
          multi_touch: false,
          back_buttons: true,
          rear_button_count: 2,
          stick_touch: false,
          qam_button: true,
          gyro: true,
          rumble: true,
          motor_arch: "hd_lra",
        },
      };
    }
    if (preset === "rog_ally_x") {
      return {
        id: baseId,
        name: "ROG Ally X RC72LA Controller",
        kind: "handheld_pc",
        handheld_model: "rog_ally_x",
        transport: "internal",
        vid: "0b05",
        pid: "1b4c",
        capabilities: {
          sticks: true,
          left_stick: true,
          right_stick: true,
          triggers: true,
          left_trigger: true,
          right_trigger: true,
          analog_triggers: true,
          touchpad: false,
          dual_trackpads: false,
          touchpad_pressure: false,
          multi_touch: false,
          back_buttons: true,
          rear_button_count: 2,
          stick_touch: false,
          qam_button: true,
          gyro: true,
          rumble: true,
          motor_arch: "hd_lra",
        },
      };
    }
    if (preset === "rog_xbox_ally") {
      return {
        id: baseId,
        name: "ROG Xbox Ally Controller",
        kind: "handheld_pc",
        handheld_model: "rog_xbox_ally",
        transport: "internal",
        vid: "0b05",
        pid: "1b4d",
        capabilities: {
          sticks: true,
          left_stick: true,
          right_stick: true,
          triggers: true,
          left_trigger: true,
          right_trigger: true,
          analog_triggers: true,
          touchpad: false,
          dual_trackpads: false,
          touchpad_pressure: false,
          multi_touch: false,
          back_buttons: true,
          rear_button_count: 2,
          stick_touch: false,
          qam_button: true,
          gyro: true,
          rumble: true,
          motor_arch: "hd_lra",
        },
      };
    }
    if (preset === "legion_go" || preset === "legion_go_s") {
      const isGoS = preset === "legion_go_s";
      return {
        id: baseId,
        name: isGoS ? "Lenovo Legion Go S Controller" : "Lenovo Legion Go Controller",
        kind: "handheld_pc",
        handheld_model: isGoS ? "legion_go_s" : "legion_go",
        transport: "internal",
        vid: "17ef",
        pid: isGoS ? "61eb" : "6182",
        capabilities: {
          sticks: true,
          left_stick: true,
          right_stick: true,
          triggers: true,
          left_trigger: true,
          right_trigger: true,
          analog_triggers: true,
          touchpad: true,
          dual_trackpads: false,
          touchpad_pressure: false,
          multi_touch: false,
          back_buttons: true,
          rear_button_count: isGoS ? 2 : 4,
          stick_touch: false,
          qam_button: true,
          gyro: true,
          rumble: true,
          motor_arch: "hd_lra",
        },
      };
    }
    if (preset === "zotac_zone") {
      return {
        id: baseId,
        name: "ZOTAC GAMING ZONE Controller",
        kind: "handheld_pc",
        handheld_model: "zotac_zone",
        transport: "internal",
        vid: "1ee9",
        pid: "1590",
        capabilities: {
          sticks: true,
          left_stick: true,
          right_stick: true,
          triggers: true,
          left_trigger: true,
          right_trigger: true,
          analog_triggers: true,
          touchpad: true,
          dual_trackpads: true,
          touchpad_pressure: false,
          multi_touch: false,
          back_buttons: true,
          rear_button_count: 2,
          stick_touch: false,
          qam_button: true,
          gyro: true,
          rumble: true,
          motor_arch: "hd_lra",
        },
      };
    }
    return {
      id: baseId,
      name: "AYANEO NEXT Controller",
      kind: "handheld_pc",
      handheld_model: "ayaneo_next",
      transport: "internal",
      vid: "045e",
      pid: "028e",
      capabilities: {
        sticks: true,
        left_stick: true,
        right_stick: true,
        triggers: true,
        left_trigger: true,
        right_trigger: true,
        analog_triggers: true,
        touchpad: false,
        dual_trackpads: false,
        touchpad_pressure: false,
        multi_touch: false,
        back_buttons: false,
        rear_button_count: 0,
        stick_touch: false,
        qam_button: false,
        gyro: true,
        rumble: true,
      },
    };
  };

  const builtinIdx = devices.findIndex((d) => d.transport === "internal" || d.id.startsWith("deck:"));
  if (builtinIdx >= 0) {
    const next = [...devices];
    next[builtinIdx] = buildBuiltinOverride(devices[builtinIdx].id);
    return next;
  }
  return [buildBuiltinOverride("preview:handheld"), ...devices];
}
