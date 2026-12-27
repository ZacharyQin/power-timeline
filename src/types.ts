export interface FanStatus {
  available: boolean;
  mode: "automatic" | "maximum" | null;
  phase: "automatic" | "starting" | "maximum" | "restoring" | "conflict" | "error" | "unavailable";
  target_rpm: number | null;
  actual_rpm: number | null;
  fault: boolean | null;
  original_mode: "os" | "ec" | null;
  reason: string | null;
  owner_hint?: "fantastic" | "fancontrol" | null;
  error: string | null;
  updated_at: number;
}

export interface SailingStatus {
  enabled: boolean;
  phase: "disabled" | "waiting" | "charging" | "paused" | "error";
  delta_percent: number;
  lower_percent: number | null;
  upper_percent: number | null;
  battery_percent: number | null;
  supply: "external" | "battery" | "unknown";
  battery_state: string;
  hardware_limit_percent: number | null;
  native_enabled: boolean | null;
  native_limit_percent: number | null;
  error: string | null;
  updated_at: number;
}

export interface RailReading { w: number | null; voltage_v: number | null; current_a: number | null }
export interface PowerFlowReading {
  timestamp: number;
  mode: "battery" | "external" | "unknown";
  battery_state: string;
  input_w: number | null;
  input_v: number | null;
  input_a: number | null;
  battery_net_w: number | null;
  battery_v: number | null;
  battery_a: number | null;
  apu_w: number | null;
  apu_source: "gpu_metrics" | "hwmon" | null;
  peripheral_w: number | null;
  difference_w: number | null;
  pd_voltage_v: number | null;
  pd_current_a: number | null;
  rails: Record<"cpu" | "soc" | "gpu", RailReading>;
  cores_w: (number | null)[];
  read_span_ms: number;
  errors: Record<string, string>;
}

export interface Sample {
  timestamp: number;
  battery_percent: number | null;
  supply: string;
  battery_state: string;
  battery_w: number | null;
  system_w: number | null;
  apu_w: number | null;
  cpu_w: number | null;
  soc_w: number | null;
  gpu_w: number | null;
  errors: Record<string, string>;
  segment: number;
  break_reason: string | null;
}

export interface Session {
  session_id: string;
  game_id: string;
  name: string;
  started_at: number;
  last_seen: number;
  ended_at: number | null;
  status: "active" | "ended" | "interrupted";
  partial_start: boolean;
  system_wh: number | null;
  system_seconds: number;
  cpu_wh: number | null;
  cpu_seconds: number;
  gpu_wh: number | null;
  gpu_seconds: number;
  process_wh: number | null;
  battery_start: number | null;
  battery_end: number | null;
  model: string;
  reasons: string[];
}

export interface HistorySession extends Session {
  average_w: number | null;
}

export type StorageCategory = "history" | "health" | "icons" | "backups" | "settings";
export interface StorageUsage {
  total_bytes: number;
  categories: { id: StorageCategory; bytes: number; files: number; percent: number }[];
  observed_at: number;
}
export interface StorageClearResult {
  operation_id: string;
  category: StorageCategory | "all";
  state: "pending" | "completed" | "partial" | "failed" | "interrupted";
  categories: StorageCategory[];
  completed_categories: StorageCategory[];
  error: string | null;
  report_error?: string | null;
  usage: StorageUsage | null;
  snapshot: Snapshot | null;
}

export interface Snapshot {
  epoch: string;
  revision: number;
  status: "recording" | "error" | "stopped";
  error: string | null;
  sample: Sample | null;
  power_flow: PowerFlowReading | null;
  sessions: Session[];
  model: string;
  storage_bytes: number;
  storage_limit_bytes: number;
}

export interface TimelineEvent {
  kind: "game" | "supply" | "gap";
  timestamp: number;
  end: number | null;
  label: string;
  session_id?: string;
  before?: Sample;
  after?: Sample;
}

export interface GameTimelineEvent extends TimelineEvent {
  kind: "game";
  game_id: string;
  last_seen: number;
}

export type TemperatureSensor = "chip_c" | "battery_c" | "wireless_c" | "ssd_c";
export interface TemperaturePoint { timestamp: number; celsius: number; segment: number }

export interface Timeline {
  start: number;
  end: number;
  points: Sample[];
  temperatures?: Record<TemperatureSensor, TemperaturePoint[]>;
  events: TimelineEvent[];
  coverage_seconds: number;
  system_wh: number | null;
}

export interface GameSummary {
  game_id: string;
  name: string;
  session_count: number;
  last_seen: number;
  system_wh: number | null;
  system_seconds: number;
  cpu_wh: number | null;
  gpu_wh: number | null;
  process_wh: number | null;
  model: string;
  average_w: number | null;
}

export interface History {
  games: GameSummary[];
  sessions: HistorySession[];
  total: number;
}

export interface Detail {
  session: Session;
  timeline: Timeline;
}

export type Metric = "system" | "process" | "cpu" | "gpu";
export type Sort = "recent" | "energy" | "power";
export type Range = "1d" | "3d" | "7d";

export interface ChargeEstimate {
  status: "available" | "unknown" | "full" | "not_charging" | "discharging" | "stale";
  seconds: number | null;
  updated_at: number | null;
  source: "upower";
  error: string | null;
}

export interface BatteryHealthPoint {
  day: string;
  observed_at: number;
  health_percent: number;
  full_capacity: number;
  design_capacity: number;
  capacity_unit: "mAh" | "Wh";
}

export interface BatteryHealthHistory {
  points: BatteryHealthPoint[];
  error: string | null;
}

export interface PowerInfo {
  timestamp: number;
  battery: {
    model: string | null;
    manufacturer: string | null;
    technology: string | null;
    supply: string;
    state: string;
    percent: number | null;
    voltage_v: number | null;
    current_a: number | null;
    net_w: number | null;
    system_w: number | null;
    charge_now_mah: number | null;
    charge_full_mah: number | null;
    charge_design_mah: number | null;
    energy_now_wh: number | null;
    energy_full_wh: number | null;
    energy_design_wh: number | null;
    energy_basis: "reported" | "design_voltage" | "mixed" | null;
    capacity_ratio_percent: number | null;
    system_capacity_percent: number | null;
    cycle_count: number | null;
    board_model?: string | null;
    pack_layout?: "deck_l_2s1p" | "rect_pack";
    series_cells?: number | null;
    charge_limit_supported?: boolean;
    sailing_supported?: boolean;
  };
  adapter: { protocol?: string | null; voltage_v: number | null; current_a: number | null; limit_w: number | null };
  last_charge: { ended_at: number | null; elapsed_seconds: number | null; uncertainty_seconds: number | null; reason: string | null };
  thermals: Record<TemperatureSensor, number | null> & { fan_rpm: number | null; fan_rpms?: number[] };
  estimate: ChargeEstimate;
  errors: Record<string, string>;
}

export type SupplyProtocol = "pd" | "dcp" | "cdp" | "sdp" | "unknown";
export type UsbDeviceCategory = "storage" | "network" | "controller" | "mouse" | "keyboard" | "audio" | "camera" | "other";
export type BtDeviceCategory = "controller" | "keyboard" | "mouse" | "audio" | "other";
export type BtBatteryKind = "percent" | "level" | "none";
export type BtBatteryLevel = "full" | "high" | "normal" | "low" | "critical";

export interface HardwareTopology {
  observed_at: number;
  usb_c: {
    supply_protocol: SupplyProtocol;
    is_direct_charger: boolean;
    is_reverse_power: boolean;
    displays: {
      connector: string;
      name: string | null;
      width: number | null;
      height: number | null;
      refresh_hz: number | null;
      is_mst: boolean;
      dp_lanes: number | null;
      audio_active: boolean;
    }[];
    dock: {
      present: boolean;
      name: string | null;
      speed_mbps: number | null;
      self_powered: boolean | null;
      physical_ports: number | null;
      occupied_ports: number;
      has_ethernet: boolean;
      has_display_pass: boolean;
    } | null;
    peripherals: {
      usb_path: string;
      category: UsbDeviceCategory;
      name: string;
      vid?: string | null;
      pid?: string | null;
      controller_kind?: string | null;
      speed_mbps: number | null;
      storage: {
        capacity_bytes: number;
        used_bytes: number | null;
        mounted: boolean;
        protocol: "uas" | "usb-storage" | "other";
        partitions: {
          label: string | null;
          fs: string | null;
          size_bytes: number;
          used_bytes: number | null;
          mounted: boolean;
        }[];
      } | null;
      network: {
        iface: string;
        carrier: boolean;
        link_mbps: number | null;
        ipv4: string | null;
        is_default_route: boolean;
      } | null;
      battery: {
        percent: number | null;
        state: string | null;
      } | null;
    }[];
  };
  internal: {
    board: { model: string | null; apu: string | null; ram_gb: number | null; ram_type: string | null };
    charge_limit_pct?: number | null;
    memory?: {
      total_bytes: number | null;
      available_bytes: number | null;
      cached_bytes: number | null;
      zram_orig_bytes: number | null;
      zram_compr_bytes: number | null;
      zram_mem_bytes: number | null;
      disk_swap_total_bytes: number | null;
      disk_swap_used_bytes: number | null;
      vram_total_bytes: number | null;
      vram_used_bytes: number | null;
      gtt_total_bytes: number | null;
      gtt_used_bytes: number | null;
    };
    nvme: {
      model: string | null;
      capacity_bytes: number | null;
      used_bytes: number | null;
      home_used_bytes: number | null;
      temp_composite_c: number | null;
      temp_ctrl_c: number | null;
      temp_nand_c: number | null;
      pcie_gen: number | null;
      pcie_lanes: number | null;
    };
    tf_card: {
      name: string | null;
      capacity_bytes: number;
      used_bytes: number | null;
      fs: string | null;
      speed_class: string | null;
      mounted: boolean;
    } | null;
    wifi: {
      iface: string | null;
      ssid: string | null;
      band_ghz: number | null;
      link_mbps: number | null;
      signal_dbm: number | null;
      ipv4: string | null;
      is_default_route: boolean;
    };
  };
  bluetooth: {
    powered: boolean;
    adapter_version: string | null;
    devices: {
      address: string;
      name: string;
      category: BtDeviceCategory;
      vid?: string | null;
      pid?: string | null;
      controller_kind?: string | null;
      rssi_dbm: number | null;
      battery_kind: BtBatteryKind;
      battery_percent: number | null;
      battery_level: BtBatteryLevel | null;
      audio: {
        codec: string | null;
        profile: string | null;
        volume_percent: number | null;
        is_default_sink: boolean;
      } | null;
    }[];
  };
  errors: Record<string, string>;
}

export interface HidLiveState {
  ls_x: number;
  ls_y: number;
  rs_x: number;
  rs_y: number;
  l2: number;
  r2: number;
  lp_touched: boolean;
  lp_pressed: boolean;
  lp_x: number;
  lp_y: number;
  rp_touched: boolean;
  rp_pressed: boolean;
  rp_x: number;
  rp_y: number;
  buttons: number;
}

export interface HidWatchStatus {
  enabled: boolean;
  available: boolean;
  haptics?: boolean;
}

export interface SourceArchive {
  name: string;
  url: string;
}

export interface LicenseEntry {
  id: string;
  name: string;
  version: string | null;
  group: "project" | "bundled" | "icons" | "host" | "artwork";
  host: boolean;
  license: string;
  source: string;
  attribution: string;
  note?: "rebuild" | "font-awesome" | "artwork";
  documents: { title: string; text: string }[];
}

export type GamepadKind =
  | "steam_deck"
  | "handheld_pc"
  | "steam_controller"
  | "dualsense"
  | "dualshock"
  | "xbox"
  | "switch"
  | "joycon_l"
  | "joycon_r"
  | "joycon_pair"
  | "generic";
export type HandheldGamepadModel =
  | "steam_deck"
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
  | "generic_handheld";
export type GamepadTransport = "internal" | "usb" | "bluetooth";
export type GamepadMotorArch = "trackpad_lra" | "hd_lra" | "vcm" | "erm" | "unknown";

export interface GamepadCapabilities {
  sticks: boolean;
  left_stick?: boolean;
  right_stick?: boolean;
  triggers: boolean;
  left_trigger?: boolean;
  right_trigger?: boolean;
  analog_triggers?: boolean;
  touchpad: boolean;
  dual_trackpads: boolean;
  touchpad_pressure: boolean;
  multi_touch?: boolean;
  back_buttons: boolean;
  stick_touch: boolean;
  gyro: boolean;
  rumble: boolean;
  single_motor?: boolean;
  adaptive_triggers?: boolean;
  lightbar?: boolean;
  player_leds?: boolean;
  player_led_count?: number;
  mute_button?: boolean;
  mute_led?: boolean;
  share_button?: boolean;
  guide_led?: boolean;
  rear_button_count?: number;
  qam_button?: boolean;
  motor_arch?: GamepadMotorArch | null;
}

export interface GamepadDeviceInfo {
  id: string;
  name: string;
  kind: GamepadKind;
  handheld_model?: HandheldGamepadModel | null;
  transport: GamepadTransport;
  vid: string;
  pid: string;
  battery_pct?: number | null;
  battery_status?: string | null;
  firmware_version?: string | null;
  hardware_version?: string | null;
  guide_led_pct?: number | null;
  capabilities: GamepadCapabilities;
}

export interface GamepadListResult {
  devices: GamepadDeviceInfo[];
}

export interface GamepadTestStatus {
  enabled: boolean;
  device_id: string | null;
  active: boolean;
  error?: string | null;
}

export interface GamepadRumbleResult {
  ok: boolean;
  error?: string | null;
}

export type AdaptiveTriggerMode = "off" | "continuous" | "slope" | "rigid" | "bow" | "weapon" | "vibration" | "machine" | "galloping";
export type MuteLedMode = "off" | "on" | "pulse";

export interface GamepadStickReading {
  x: number;
  y: number;
  raw_x: number;
  raw_y: number;
}

export interface GamepadPadReading {
  touched: boolean;
  pressed: boolean;
  x: number;
  y: number;
  pressure: number;
}

export interface GamepadLiveFrame {
  device_id: string;
  timestamp_ms: number;
  buttons: number;
  buttons_latch?: number;
  ls: GamepadStickReading;
  rs: GamepadStickReading;
  triggers: { l2: number; r2: number; l2_raw: number; r2_raw: number };
  pads: { left: GamepadPadReading; right: GamepadPadReading; second?: GamepadPadReading };
  imu: {
    available: boolean;
    gyro: { x: number; y: number; z: number };
    accel: { x: number; y: number; z: number };
  };
  polling: {
    hz: number;
    interval_ms: number;
    jitter_ms: number;
    packets: number;
  };
}

export interface UpdateManifest {
  version: string;
  published_at: string;
  asset_name: string;
  sha256: string;
  size: number;
  notes: { en: string; "zh-cn": string };
  mirrors: string[];
  source: string;
}

export interface UpdateAttempt {
  source: string;
  ok: boolean;
  error?: string;
}

export interface NativeInstallHandoff {
  url: string;
  name: string;
  version: string;
  sha256: string;
  size: number;
  source: string;
  ttl_seconds: number;
}

export interface UpdateStatus {
  current_version: string;
  mirror_prefix: string;
  highest_seen_version?: string;
  busy?: boolean;
  busy_op?: "check" | "install" | null;
  last_checked_at: number | null;
  update_available: boolean;
  latest: UpdateManifest | null;
  last_error: string | null;
  installed_version: string | null;
  restart_required: boolean;
  last_source: string | null;
  attempts: UpdateAttempt[];
}

export interface DiagnosticSummary {
  device_name: string;
  os_name: string;
  kernel: string;
  cpu_model: string | null;
  drm_vendors: string[];
  hwmon_names: string[];
  hwmon_count: number;
  power_supply_count: number;
  powercap_count: number;
  sysfs_entry_count: number;
  missing_sensors: string[];
  frontend_error_count?: number;
  backend_log_count?: number;
  db_user_version?: number | null;
  recorder_status?: string;
  failure?: string | null;
  sysfs_truncated?: boolean;
  errors: Record<string, string>;
}

export type DiagnosticCategory = "general" | "power" | "hardware" | "gamepad";

export interface UsageTelemetrySample {
  schema_ver: number;
  install_id: string | null;
  version: string;
  prev_version: string;
  pending_version: string;
  update_source: string;
  update_err: string;
  board_vendor: string;
  board_name: string;
  product_name: string;
  os_id: string;
  os_ver: string;
  power_path: string;
  gpu_metrics_kind: string;
  missing_mask: string;
}

export interface UsageTelemetryStatus {
  enabled: boolean;
  last_sent_at: number | null;
  sample_payload: UsageTelemetrySample;
}

export interface DiagnosticReportResult {
  report_id: string;
  filename: string;
  saved_path: string;
  size_bytes: number;
  generated_at: number;
  feedback_email: string;
  issue_url: string;
  mailto_url: string;
  text_summary: string;
  privacy_excluded: string[];
  cloud_code?: string | null;
  cloud_category?: string | null;
  summary: DiagnosticSummary;
}

export interface DiagnosticUploadResult {
  code: string;
  category: string;
  expires_at: number | null;
  retention_days: number;
  deduped: boolean;
  report: DiagnosticReportResult;
}

export interface DiagnosticShareStatus {
  active: boolean;
  url: string | null;
  download_url: string | null;
  lan_ip: string | null;
  port: number | null;
  filename: string | null;
  expires_at: number | null;
  ttl_seconds?: number;
  remaining_seconds: number;
  feedback_email: string;
  issue_url: string;
  mailto_url: string;
}

export interface HaMqttPublicConfig {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  has_password: boolean;
  interval_seconds: number;
  discovery_prefix: string;
  base_topic: string;
  device_name: string;
  share_game_activity: boolean;
  device_id: string;
}

export interface HaMqttConfigUpdate {
  enabled?: boolean;
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  clear_password?: boolean;
  interval_seconds?: number;
  discovery_prefix?: string;
  base_topic?: string;
  device_name?: string;
  share_game_activity?: boolean;
  device_id?: string;
}

export interface HaMqttStatus {
  config: HaMqttPublicConfig;
  state: "disabled" | "connecting" | "connected" | "error";
  connected: boolean;
  last_publish_at: number | null;
  last_error: string | null;
  publish_count: number;
  entity_count: number;
  base_topic_effective: string;
}

export interface HaMqttTestResult {
  ok: boolean;
  latency_ms: number | null;
  error: string | null;
  broker: string;
}

export type HudPresetLevel = "1" | "2" | "3" | "4";
export type HudFieldGroup = "native" | "pt";
export type HudPresetMode = "custom" | "stock";
export type HudOrientation = "horizontal" | "vertical";
export type HudPosition = "top-left" | "top-center" | "top-right" | "bottom-left" | "bottom-right";
export type HudSamplingMs = 250 | 500 | 1000 | 2000;
export type HudLabelStyle = "short_tag" | "value_only";
export type HudStudioZone = "pt" | "native" | "params";

export interface HudCatalogField {
  id: string;
  group: HudFieldGroup;
  short_tag: string;
  refresh_ms: number;
  width_px: number;
  sample_preview: string;
}

export interface HudPresetSpec {
  mode: HudPresetMode;
  orientation: HudOrientation;
  position: HudPosition;
  compact: boolean;
  histogram?: boolean;
  sampling_ms: HudSamplingMs;
  label_style: HudLabelStyle;
  background_alpha: number;
  font_scale: number;
  fields: string[];
}

export interface MangoHudStudioConfig {
  enabled: boolean;
  presets: Record<HudPresetLevel, HudPresetSpec>;
}

export interface MangoHudStudioMeta {
  presets_path: string;
  shm_dir: string;
  managed_on_disk: boolean;
  has_user_backup: boolean;
  active_shm_slots: number;
  planned_shm_slots: number;
  reload_signaled?: boolean;
}

export interface MangoHudStudioStatus {
  config: MangoHudStudioConfig;
  stock_presets: Record<HudPresetLevel, HudPresetSpec>;
  catalog: HudCatalogField[];
  compiled_conf: string;
  live_values: Record<string, string>;
  meta: MangoHudStudioMeta;
}
