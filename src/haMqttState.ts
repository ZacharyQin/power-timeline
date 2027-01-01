import type { HaMqttConfigUpdate, HaMqttPublicConfig, HaMqttStatus } from "./types";

export interface HaMqttDraft {
  enabled: boolean;
  host: string;
  port: string;
  username: string;
  password: string;
  clearPassword: boolean;
  intervalSeconds: number;
  discoveryPrefix: string;
  baseTopic: string;
  deviceName: string;
  shareGameActivity: boolean;
}

export type HaMqttValidationError =
  | "ha.errHostRequired"
  | "ha.errHostInvalid"
  | "ha.errPortInvalid"
  | "ha.errTopicInvalid"
  | "ha.errDeviceNameInvalid";

export function draftFromConfig(config: HaMqttPublicConfig): HaMqttDraft {
  return {
    enabled: config.enabled,
    host: config.host,
    port: String(config.port || 1883),
    username: config.username,
    password: "",
    clearPassword: false,
    intervalSeconds: config.interval_seconds || 30,
    discoveryPrefix: config.discovery_prefix || "homeassistant",
    baseTopic: config.base_topic || "power_timeline",
    deviceName: config.device_name || "Steam Deck",
    shareGameActivity: config.share_game_activity,
  };
}

function isValidTopicSegment(value: string): boolean {
  const trimmed = value.trim().replace(/^\/+|\/+$/g, "");
  if (!trimmed || trimmed.length > 64) return false;
  return !/[\s#+]/.test(trimmed);
}

export function parsePort(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 1 || num > 65535) return null;
  return num;
}

export function validateHaMqttDraft(
  draft: HaMqttDraft,
  requireHost: boolean,
): HaMqttValidationError | null {
  const host = draft.host.trim();
  if (!host) {
    if (requireHost || draft.enabled) return "ha.errHostRequired";
  } else if (host.length > 255 || /[\s/@?#]/.test(host)) {
    return "ha.errHostInvalid";
  }
  if (parsePort(draft.port) === null) return "ha.errPortInvalid";
  if (!isValidTopicSegment(draft.discoveryPrefix) || !isValidTopicSegment(draft.baseTopic)) {
    return "ha.errTopicInvalid";
  }
  const name = draft.deviceName.trim();
  if (!name || name.length > 64) return "ha.errDeviceNameInvalid";
  return null;
}

export function buildHaMqttUpdatePayload(draft: HaMqttDraft): HaMqttConfigUpdate {
  const port = parsePort(draft.port) ?? 1883;
  const payload: HaMqttConfigUpdate = {
    enabled: draft.enabled,
    host: draft.host.trim(),
    port,
    username: draft.username.trim(),
    interval_seconds: draft.intervalSeconds,
    discovery_prefix: draft.discoveryPrefix.trim().replace(/^\/+|\/+$/g, ""),
    base_topic: draft.baseTopic.trim().replace(/^\/+|\/+$/g, ""),
    device_name: draft.deviceName.trim(),
    share_game_activity: draft.shareGameActivity,
  };
  if (draft.clearPassword) {
    payload.clear_password = true;
  } else if (draft.password.length > 0) {
    payload.password = draft.password;
  }
  return payload;
}

export function isHaMqttDraftDirty(draft: HaMqttDraft, saved: HaMqttPublicConfig): boolean {
  return (
    draft.enabled !== saved.enabled ||
    draft.host.trim() !== saved.host ||
    (parsePort(draft.port) ?? -1) !== saved.port ||
    draft.username.trim() !== saved.username ||
    draft.password.length > 0 ||
    (draft.clearPassword && saved.has_password) ||
    draft.intervalSeconds !== saved.interval_seconds ||
    draft.discoveryPrefix.trim() !== saved.discovery_prefix ||
    draft.baseTopic.trim() !== saved.base_topic ||
    draft.deviceName.trim() !== saved.device_name ||
    draft.shareGameActivity !== saved.share_game_activity
  );
}

export function haStateTone(state: HaMqttStatus["state"]): "mint" | "cyan" | "amber" | "muted" {
  switch (state) {
    case "connected":
      return "mint";
    case "connecting":
      return "cyan";
    case "error":
      return "amber";
    default:
      return "muted";
  }
}
