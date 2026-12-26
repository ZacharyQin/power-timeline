import { callable } from "@decky/api";
import type { BatteryHealthHistory, Detail, DiagnosticCategory, DiagnosticReportResult, DiagnosticShareStatus, DiagnosticUploadResult, FanStatus, GamepadListResult, GamepadRumbleResult, GamepadTestStatus, HaMqttConfigUpdate, HaMqttStatus, HaMqttTestResult, MangoHudStudioConfig, MangoHudStudioStatus, HardwareTopology, HidWatchStatus, History, LicenseEntry, Metric, NativeInstallHandoff, PowerInfo, SailingStatus, Snapshot, Sort, SourceArchive, StorageCategory, StorageClearResult, StorageUsage, Timeline, UpdateStatus, UsageTelemetryStatus } from "./types";

export const getStorageUsage = callable<[], StorageUsage>("get_storage_usage");
export const getStorageOperation = callable<[operation_id: string], StorageClearResult | null>("get_storage_operation");
export const clearStorage = callable<[category: StorageCategory | "all", confirmed: boolean, operation_id: string], StorageClearResult>("clear_storage");

export const getMangoHudStudio = callable<[], MangoHudStudioStatus>("get_mango_hud_studio");
export const setMangoHudStudio = callable<[config: MangoHudStudioConfig], MangoHudStudioStatus>("set_mango_hud_studio");
export const resetMangoHudStudio = callable<[], MangoHudStudioStatus>("reset_mango_hud_studio");

export const getHaMqttStatus = callable<[], HaMqttStatus>("get_ha_mqtt_status");
export const setHaMqttConfig = callable<[config: HaMqttConfigUpdate], HaMqttStatus>("set_ha_mqtt_config");
export const testHaMqttConnection = callable<[config: HaMqttConfigUpdate], HaMqttTestResult>("test_ha_mqtt_connection");

export const getOpenSourceNotices = callable<[], { entries: LicenseEntry[]; sourceArchive?: SourceArchive }>("get_open_source_notices");
export const getGameIcon = callable<[app_id: string, account_id: string, revision?: string, cache_only?: boolean], { revision: string; source?: string | null; cached?: boolean }>("get_game_icon");
export const rememberGameIcon = callable<[app_id: string, account_id: string, source: string], { stored: boolean; revision: string }>("remember_game_icon");

export const getFanStatus = callable<[], FanStatus>("get_fan_status");
export const setFanMode = callable<[mode: "automatic" | "maximum"], FanStatus>("set_fan_mode");

export const getSailingStatus = callable<[], SailingStatus>("get_sailing_status");
export const updateNativeChargeSettings = callable<[enabled: boolean, limit: number], SailingStatus>("update_native_charge_settings");
export const setSailingMode = callable<[enabled: boolean, delta_percent: number], SailingStatus>("set_sailing_mode");

export const getSnapshot = callable<[], Snapshot>("get_snapshot");
export const setUiActive = callable<[owner?: string, active?: boolean], { active: boolean }>("set_ui_active");
export const getPowerInfo = callable<[refresh_contract?: boolean], PowerInfo>("get_power_info");
export const getHardwareTopology = callable<[refresh?: boolean], HardwareTopology>("get_hardware_topology");
export const setHidWatch = callable<[enabled: boolean, haptics?: boolean], HidWatchStatus>("set_hid_watch");
export const listGamepads = callable<[], GamepadListResult>("list_gamepads");
export const setGamepadTest = callable<[enabled: boolean, device_id?: string | null], GamepadTestStatus>("set_gamepad_test");
export const triggerGamepadRumble = callable<[device_id: string, left: number, right: number, duration_ms?: number], GamepadRumbleResult>("trigger_gamepad_rumble");
export const setGamepadFeature = callable<[device_id: string, feature: string, params?: Record<string, unknown>], GamepadRumbleResult>("set_gamepad_feature");
export const getBatteryHealth = callable<[], BatteryHealthHistory>("get_battery_health");
export const getTimeline = callable<[start: number, end: number, max_points?: number, bucket_seconds?: number, include_temperatures?: boolean], Timeline>("get_timeline");
export const getGameHistory = callable<[
  game_id?: string | null,
  start?: number | null,
  end?: number | null,
  metric?: Metric,
  sort?: Sort,
  offset?: number,
  limit?: number,
], History>("get_game_history");
export const getSessionDetail = callable<[session_id: string, max_points?: number], Detail>("get_session_detail");
export const observeGames = callable<[
  games: { game_id: string; name: string }[],
  source?: string,
  observed_at?: number,
], { accepted: boolean }>("observe_games");

export const generateDiagnosticReport = callable<[locale?: string, frontend_context?: Record<string, unknown> | null], DiagnosticReportResult>("generate_diagnostic_report");
export const startDiagnosticShare = callable<[ttl_seconds?: number, locale?: string, frontend_context?: Record<string, unknown> | null], DiagnosticShareStatus>("start_diagnostic_share");
export const stopDiagnosticShare = callable<[], DiagnosticShareStatus>("stop_diagnostic_share");
export const getDiagnosticShareStatus = callable<[], DiagnosticShareStatus>("get_diagnostic_share_status");
export const uploadDiagnosticReport = callable<[category?: DiagnosticCategory, locale?: string, frontend_context?: Record<string, unknown> | null], DiagnosticUploadResult>("upload_diagnostic_report");
export const getUsageTelemetryStatus = callable<[], UsageTelemetryStatus>("get_usage_telemetry_status");
export const setUsageTelemetryEnabled = callable<[enabled: boolean], UsageTelemetryStatus>("set_usage_telemetry_enabled");

export const getUpdateStatus = callable<[], UpdateStatus>("get_update_status");
export const checkForUpdates = callable<[force?: boolean], UpdateStatus>("check_for_updates");
export const setUpdateMirror = callable<[mirror_prefix: string], UpdateStatus>("set_update_mirror");
export const prepareNativeInstall = callable<[], NativeInstallHandoff>("prepare_native_install");
export const installUpdate = callable<[], UpdateStatus>("install_update");
export const restartPluginLoader = callable<[], { restarting: boolean }>("restart_plugin_loader");
