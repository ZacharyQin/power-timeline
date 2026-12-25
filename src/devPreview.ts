import { useSyncExternalStore } from "react";
import { isSlotlessHandheldModel } from "./deviceVisualProfile.ts";
import type { GamepadDeviceInfo, HardwareTopology, PowerInfo, Snapshot, Timeline } from "./types";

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
  batteryWh: number | null;
  nullBatteryTemp: boolean;
  nonDeckFan: boolean;
  fallbackFanRpm: number;
}

export const DEV_DEVICE_PRESETS: readonly DevDevicePresetSpec[] = [
  {
    id: "auto",
    shortLabel: "Auto",
    board: null,
    batteryWh: null,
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
    batteryWh: 53.0,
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
    batteryWh: 80.0,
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
    batteryWh: 40.0,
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
    batteryWh: 80.0,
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
    batteryWh: 80.0,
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
    batteryWh: 60.0,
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
    batteryWh: 49.2,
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
    batteryWh: 55.5,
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
    batteryWh: 48.5,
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
    batteryWh: 47.0,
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
    batteryWh: 50.0,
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
  const raw = useSyncExternalStore(
    subscribe,
    () => `${isDevPreviewEnabled() ? "1" : "0"}:${currentPreset}`,
    () => "0:auto",
  );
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
  const nextTopology: HardwareTopology = topology
    ? {
        ...topology,
        internal: {
          ...topology.internal,
          board: { ...spec.board },
          ...(slotless ? { tf_card: null } : {}),
        },
      }
    : fallbackTopologyWithBoard(spec.board);

  let nextPowerInfo = powerInfo;
  if (powerInfo) {
    const rawRpm = powerInfo.thermals?.fan_rpm;
    const fanRpm = rawRpm != null && rawRpm > 0 ? rawRpm : spec.fallbackFanRpm;
    const batTemp = spec.nullBatteryTemp
      ? null
      : (powerInfo.thermals?.battery_c ?? 34.5);
    const designWh = spec.batteryWh ?? powerInfo.battery.energy_design_wh;
    const ratio = powerInfo.battery.capacity_ratio_percent ?? 98.5;
    const fullWh =
      designWh != null
        ? Number(((designWh * Math.min(105, Math.max(50, ratio))) / 100).toFixed(2))
        : powerInfo.battery.energy_full_wh;
    nextPowerInfo = {
      ...powerInfo,
      battery: {
        ...powerInfo.battery,
        energy_design_wh: designWh,
        energy_full_wh: fullWh,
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
  if (snapshot && preset === "rog_xbox_ally_x") {
    nextSnapshot = {
      ...snapshot,
      sample: snapshot.sample ? { ...snapshot.sample, soc_w: null } : null,
      power_flow: snapshot.power_flow
        ? {
            ...snapshot.power_flow,
            rails: {
              ...snapshot.power_flow.rails,
              soc: { ...snapshot.power_flow.rails.soc, w: null },
            },
          }
        : null,
    };
  }

  return {
    snapshot: nextSnapshot,
    powerInfo: nextPowerInfo,
    topology: nextTopology,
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
