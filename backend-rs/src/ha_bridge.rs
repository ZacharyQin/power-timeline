use crate::{
    mqtt::{self, ConnectParams, MqttClient, WillMessage},
    util::{self, Error, Result, error},
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

pub const SETTINGS_FILENAME: &str = "ha_mqtt.json";
const DEFAULT_PORT: u16 = 1883;
const DEFAULT_INTERVAL: u32 = 30;
const MIN_INTERVAL: u32 = 5;
const MAX_INTERVAL: u32 = 3600;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
const IO_TIMEOUT: Duration = Duration::from_secs(3);
const SHUTDOWN_IO_TIMEOUT: Duration = Duration::from_millis(450);

const GAME_ENTITY_DEFS: [(&str, &str); 6] = [
    ("binary_sensor", "in_game"),
    ("sensor", "current_game"),
    ("sensor", "current_game_duration_min"),
    ("sensor", "last_game"),
    ("sensor", "last_game_duration_min"),
    ("sensor", "today_game_duration_min"),
];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HaMqttConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub host: String,
    #[serde(default = "default_port")]
    pub port: u16,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default = "default_interval")]
    pub interval_seconds: u32,
    #[serde(default = "default_discovery_prefix")]
    pub discovery_prefix: String,
    #[serde(default = "default_base_topic")]
    pub base_topic: String,
    #[serde(default = "default_device_name")]
    pub device_name: String,
    #[serde(default)]
    pub share_game_activity: bool,
    #[serde(default = "default_device_id")]
    pub device_id: String,
}

fn default_port() -> u16 {
    DEFAULT_PORT
}
fn default_interval() -> u32 {
    DEFAULT_INTERVAL
}
fn default_discovery_prefix() -> String {
    "homeassistant".into()
}
fn default_base_topic() -> String {
    "power_timeline".into()
}
fn default_device_name() -> String {
    "Steam Deck".into()
}
fn default_device_id() -> String {
    let suffix = util::uuid()
        .map(|u| u.chars().filter(|c| *c != '-').take(8).collect::<String>())
        .unwrap_or_else(|_| "00000000".into());
    format!("steamdeck_{suffix}")
}

impl Default for HaMqttConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            host: String::new(),
            port: DEFAULT_PORT,
            username: String::new(),
            password: String::new(),
            interval_seconds: DEFAULT_INTERVAL,
            discovery_prefix: default_discovery_prefix(),
            base_topic: default_base_topic(),
            device_name: default_device_name(),
            share_game_activity: false,
            device_id: default_device_id(),
        }
    }
}

impl HaMqttConfig {
    pub fn node_id(&self) -> String {
        sanitize_node_id(&self.device_id)
    }

    pub fn effective_base_topic(&self) -> String {
        format!("{}/{}", self.base_topic.trim_matches('/'), self.node_id())
    }

    pub fn status_topic(&self) -> String {
        format!("{}/status", self.effective_base_topic())
    }

    pub fn state_topic(&self) -> String {
        format!("{}/state", self.effective_base_topic())
    }

    pub fn expire_after(&self) -> u32 {
        (self.interval_seconds.saturating_mul(3)).max(90)
    }

    pub fn keep_alive(&self) -> u16 {
        (self.interval_seconds.saturating_mul(2)).clamp(30, 120) as u16
    }

    pub fn entity_count(&self) -> usize {
        if self.share_game_activity { 20 } else { 14 }
    }

    pub fn public_json(&self) -> Value {
        json!({
            "enabled": self.enabled,
            "host": self.host,
            "port": self.port,
            "username": self.username,
            "has_password": !self.password.is_empty(),
            "interval_seconds": self.interval_seconds,
            "discovery_prefix": self.discovery_prefix,
            "base_topic": self.base_topic,
            "device_name": self.device_name,
            "share_game_activity": self.share_game_activity,
            "device_id": self.node_id(),
        })
    }

    fn connection_key(&self) -> (String, u16, String, String, String, String) {
        (
            self.host.clone(),
            self.port,
            self.username.clone(),
            self.password.clone(),
            self.base_topic.clone(),
            self.node_id(),
        )
    }

    pub fn connect_params(&self, with_will: bool) -> ConnectParams {
        let client_id = if with_will {
            format!("pt_{}", self.node_id())
        } else {
            let nonce = util::uuid()
                .map(|u| u.chars().filter(|c| *c != '-').take(6).collect::<String>())
                .unwrap_or_else(|_| "probe".into());
            format!("pt_test_{nonce}")
        };
        ConnectParams {
            host: self.host.clone(),
            port: self.port,
            client_id,
            username: (!self.username.is_empty()).then(|| self.username.clone()),
            password: (!self.password.is_empty()).then(|| self.password.clone()),
            keep_alive: self.keep_alive(),
            will: with_will.then(|| WillMessage {
                topic: self.status_topic(),
                payload: b"offline".to_vec(),
                qos1: true,
                retain: true,
            }),
        }
    }
}

pub fn sanitize_node_id(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .to_ascii_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .take(40)
        .collect();
    let trimmed = cleaned.trim_matches('_');
    if trimmed.is_empty() {
        "steamdeck".into()
    } else {
        trimmed.into()
    }
}

fn validate_topic_segment(value: &str, label: &str) -> Result<String> {
    let trimmed = value.trim().trim_matches('/');
    if trimmed.is_empty() || trimmed.len() > 64 {
        return error(format!("{label} must be 1 to 64 characters"));
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '#' | '+'))
    {
        return error(format!("{label} contains invalid MQTT topic characters"));
    }
    Ok(trimmed.into())
}

fn validate_host(host: &str, required: bool) -> Result<String> {
    let trimmed = host.trim();
    if trimmed.is_empty() {
        if required {
            return error("MQTT broker host is required");
        }
        return Ok(String::new());
    }
    if trimmed.len() > 255
        || trimmed
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '/' | '@' | '?' | '#'))
    {
        return error("Invalid MQTT broker host");
    }
    Ok(trimmed.into())
}

pub fn merge_config(current: &HaMqttConfig, input: &Value, require_host: bool) -> Result<HaMqttConfig> {
    let obj = input
        .as_object()
        .ok_or_else(|| Error("Home Assistant MQTT config must be an object".into()))?;
    let mut next = current.clone();
    if let Some(v) = obj.get("enabled") {
        next.enabled = v
            .as_bool()
            .ok_or_else(|| Error("enabled must be a boolean".into()))?;
    }
    if let Some(v) = obj.get("host") {
        let host = v
            .as_str()
            .ok_or_else(|| Error("host must be a string".into()))?;
        next.host = host.trim().into();
    }
    if let Some(v) = obj.get("port") {
        let port = v
            .as_u64()
            .filter(|p| (1..=65535).contains(p))
            .ok_or_else(|| Error("port must be between 1 and 65535".into()))?;
        next.port = port as u16;
    }
    if let Some(v) = obj.get("username") {
        let user = v
            .as_str()
            .ok_or_else(|| Error("username must be a string".into()))?;
        if user.len() > 128 || user.chars().any(|c| c.is_control()) {
            return error("Invalid MQTT username");
        }
        next.username = user.trim().into();
    }
    let clear_password = obj
        .get("clear_password")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if clear_password {
        next.password.clear();
    } else if let Some(v) = obj.get("password") {
        if !v.is_null() {
            let pass = v
                .as_str()
                .ok_or_else(|| Error("password must be a string".into()))?;
            if pass.len() > 256 || pass.chars().any(|c| c == '\0') {
                return error("Invalid MQTT password");
            }
            if !pass.is_empty() {
                next.password = pass.into();
            }
        }
    }
    if let Some(v) = obj.get("interval_seconds") {
        let interval = v
            .as_u64()
            .filter(|i| (MIN_INTERVAL as u64..=MAX_INTERVAL as u64).contains(i))
            .ok_or_else(|| {
                Error(format!(
                    "interval_seconds must be between {MIN_INTERVAL} and {MAX_INTERVAL}"
                ))
            })?;
        next.interval_seconds = interval as u32;
    }
    if let Some(v) = obj.get("discovery_prefix") {
        let prefix = v
            .as_str()
            .ok_or_else(|| Error("discovery_prefix must be a string".into()))?;
        next.discovery_prefix = validate_topic_segment(prefix, "discovery_prefix")?;
    }
    if let Some(v) = obj.get("base_topic") {
        let base = v
            .as_str()
            .ok_or_else(|| Error("base_topic must be a string".into()))?;
        next.base_topic = validate_topic_segment(base, "base_topic")?;
    }
    if let Some(v) = obj.get("device_name") {
        let name = v
            .as_str()
            .ok_or_else(|| Error("device_name must be a string".into()))?
            .trim();
        if name.is_empty() || name.chars().count() > 64 || name.chars().any(|c| c.is_control()) {
            return error("device_name must be 1 to 64 printable characters");
        }
        next.device_name = name.into();
    }
    if let Some(v) = obj.get("share_game_activity") {
        next.share_game_activity = v
            .as_bool()
            .ok_or_else(|| Error("share_game_activity must be a boolean".into()))?;
    }
    if let Some(v) = obj.get("device_id") {
        if let Some(s) = v.as_str() {
            if !s.trim().is_empty() {
                next.device_id = sanitize_node_id(s);
            }
        }
    }
    if next.device_id.trim().is_empty() {
        next.device_id = default_device_id();
    }
    next.host = validate_host(&next.host, require_host || next.enabled)?;
    Ok(next)
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct HaGameActivity {
    pub in_game: bool,
    pub current_game: Option<String>,
    pub current_game_duration_min: f64,
    pub last_game: Option<String>,
    pub last_game_duration_min: Option<f64>,
    pub today_game_duration_min: f64,
}

#[derive(Clone, Debug)]
pub struct HaTelemetryFrame {
    pub timestamp: f64,
    pub battery_percent: Option<f64>,
    pub charging: bool,
    pub external_power: bool,
    pub battery_state: String,
    pub battery_w: Option<f64>,
    pub system_w: Option<f64>,
    pub apu_w: Option<f64>,
    pub chip_c: Option<f64>,
    pub battery_c: Option<f64>,
    pub wireless_c: Option<f64>,
    pub ssd_c: Option<f64>,
    pub battery_health_percent: Option<f64>,
    pub game_activity: Option<HaGameActivity>,
}

fn round_dp(v: Option<f64>, scale: f64) -> Option<f64> {
    v.filter(|x| x.is_finite()).map(|x| (x * scale).round() / scale)
}

fn round_val(v: f64, scale: f64) -> f64 {
    if v.is_finite() {
        (v * scale).round() / scale
    } else {
        0.0
    }
}

pub fn format_iso8601_utc(timestamp: f64) -> String {
    let secs = if timestamp.is_finite() && timestamp >= 0.0 {
        timestamp.floor() as i64
    } else {
        0
    };
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let hour = rem / 3_600;
    let minute = (rem % 3_600) / 60;
    let second = rem % 60;
    // Howard Hinnant's civil_from_days algorithm (exact proleptic Gregorian calendar).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let mut y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    if m <= 2 {
        y += 1;
    }
    format!("{y:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}Z")
}

pub fn build_state_payload(frame: &HaTelemetryFrame, share_game_activity: bool) -> Value {
    let mut map = Map::new();
    map.insert("battery_percent".into(), json!(round_dp(frame.battery_percent, 10.0)));
    map.insert("charging".into(), json!(frame.charging));
    map.insert("external_power".into(), json!(frame.external_power));
    map.insert("battery_state".into(), json!(frame.battery_state));
    map.insert("battery_w".into(), json!(round_dp(frame.battery_w, 100.0)));
    map.insert("system_w".into(), json!(round_dp(frame.system_w, 100.0)));
    map.insert("apu_w".into(), json!(round_dp(frame.apu_w, 100.0)));
    map.insert("chip_c".into(), json!(round_dp(frame.chip_c, 10.0)));
    map.insert("battery_c".into(), json!(round_dp(frame.battery_c, 10.0)));
    map.insert("wireless_c".into(), json!(round_dp(frame.wireless_c, 10.0)));
    map.insert("ssd_c".into(), json!(round_dp(frame.ssd_c, 10.0)));
    map.insert(
        "battery_health_percent".into(),
        json!(round_dp(frame.battery_health_percent, 10.0)),
    );
    map.insert("last_sample_at".into(), json!(format_iso8601_utc(frame.timestamp)));

    if share_game_activity {
        let activity = frame.game_activity.clone().unwrap_or_default();
        map.insert("in_game".into(), json!(activity.in_game));
        map.insert("current_game".into(), json!(activity.current_game));
        map.insert(
            "current_game_duration_min".into(),
            json!(round_val(activity.current_game_duration_min, 10.0)),
        );
        map.insert("last_game".into(), json!(activity.last_game));
        map.insert(
            "last_game_duration_min".into(),
            json!(round_dp(activity.last_game_duration_min, 10.0)),
        );
        map.insert(
            "today_game_duration_min".into(),
            json!(round_val(activity.today_game_duration_min, 10.0)),
        );
    }
    Value::Object(map)
}

pub fn build_discovery_messages(config: &HaMqttConfig) -> Vec<(String, Value)> {
    let node = config.node_id();
    let prefix = config.discovery_prefix.trim_matches('/');
    let status_topic = config.status_topic();
    let state_topic = config.state_topic();
    let expire = config.expire_after();
    let device = json!({
        "identifiers": [format!("power_timeline_{node}")],
        "name": config.device_name,
        "manufacturer": "Valve",
        "model": "Steam Deck",
        "sw_version": format!("Power Timeline {}", env!("CARGO_PKG_VERSION")),
    });

    let mut messages = Vec::with_capacity(config.entity_count());

    // 1. Power / Online state: reads retained status topic directly (NO availability_topic, NO expire_after)
    // so shutdown/sleep cleanly reports OFF instead of unavailable.
    messages.push((
        format!("{prefix}/binary_sensor/{node}/power_state/config"),
        json!({
            "name": "Power State",
            "unique_id": format!("power_timeline_{node}_power_state"),
            "default_entity_id": format!("binary_sensor.{node}_power_state"),
            "device_class": "running",
            "icon": "mdi:steam",
            "state_topic": status_topic,
            "payload_on": "online",
            "payload_off": "offline",
            "device": device,
        }),
    ));

    let telemetry_sensor = |object_id: &str,
                            name: &str,
                            field: &str,
                            unit: Option<&str>,
                            device_class: Option<&str>,
                            state_class: Option<&str>,
                            entity_category: Option<&str>,
                            icon: Option<&str>,
                            precision: Option<u8>|
     -> (String, Value) {
        let mut obj = Map::new();
        obj.insert("name".into(), json!(name));
        obj.insert(
            "unique_id".into(),
            json!(format!("power_timeline_{node}_{object_id}")),
        );
        obj.insert(
            "default_entity_id".into(),
            json!(format!("sensor.{node}_{object_id}")),
        );
        obj.insert("state_topic".into(), json!(state_topic));
        obj.insert(
            "value_template".into(),
            json!(format!("{{{{ value_json.get('{field}') }}}}")),
        );
        obj.insert("availability_topic".into(), json!(status_topic));
        obj.insert("payload_available".into(), json!("online"));
        obj.insert("payload_not_available".into(), json!("offline"));
        obj.insert("expire_after".into(), json!(expire));
        if let Some(u) = unit {
            obj.insert("unit_of_measurement".into(), json!(u));
        }
        if let Some(dc) = device_class {
            obj.insert("device_class".into(), json!(dc));
        }
        if let Some(sc) = state_class {
            obj.insert("state_class".into(), json!(sc));
        }
        if let Some(ec) = entity_category {
            obj.insert("entity_category".into(), json!(ec));
        }
        if let Some(ic) = icon {
            obj.insert("icon".into(), json!(ic));
        }
        if let Some(p) = precision {
            obj.insert("suggested_display_precision".into(), json!(p));
        }
        obj.insert("device".into(), device.clone());
        (
            format!("{prefix}/sensor/{node}/{object_id}/config"),
            Value::Object(obj),
        )
    };

    let telemetry_binary = |object_id: &str,
                            name: &str,
                            field: &str,
                            device_class: Option<&str>,
                            icon: Option<&str>|
     -> (String, Value) {
        let mut obj = Map::new();
        obj.insert("name".into(), json!(name));
        obj.insert(
            "unique_id".into(),
            json!(format!("power_timeline_{node}_{object_id}")),
        );
        obj.insert(
            "default_entity_id".into(),
            json!(format!("binary_sensor.{node}_{object_id}")),
        );
        obj.insert("state_topic".into(), json!(state_topic));
        obj.insert(
            "value_template".into(),
            json!(format!(
                "{{{{ 'ON' if value_json.get('{field}') else 'OFF' }}}}"
            )),
        );
        obj.insert("payload_on".into(), json!("ON"));
        obj.insert("payload_off".into(), json!("OFF"));
        obj.insert("availability_topic".into(), json!(status_topic));
        obj.insert("payload_available".into(), json!("online"));
        obj.insert("payload_not_available".into(), json!("offline"));
        obj.insert("expire_after".into(), json!(expire));
        if let Some(dc) = device_class {
            obj.insert("device_class".into(), json!(dc));
        }
        if let Some(ic) = icon {
            obj.insert("icon".into(), json!(ic));
        }
        obj.insert("device".into(), device.clone());
        (
            format!("{prefix}/binary_sensor/{node}/{object_id}/config"),
            Value::Object(obj),
        )
    };

    // Base telemetry entities (2..=14)
    messages.push(telemetry_sensor(
        "battery_percent",
        "Battery",
        "battery_percent",
        Some("%"),
        Some("battery"),
        Some("measurement"),
        None,
        None,
        Some(1),
    ));
    messages.push(telemetry_binary(
        "charging",
        "Charging",
        "charging",
        Some("battery_charging"),
        None,
    ));
    messages.push(telemetry_binary(
        "external_power",
        "External Power",
        "external_power",
        Some("plug"),
        None,
    ));
    messages.push(telemetry_sensor(
        "battery_state",
        "Battery State",
        "battery_state",
        None,
        None,
        None,
        None,
        Some("mdi:battery-sync"),
        None,
    ));
    messages.push(telemetry_sensor(
        "battery_w",
        "Battery Power",
        "battery_w",
        Some("W"),
        Some("power"),
        Some("measurement"),
        None,
        None,
        Some(1),
    ));
    messages.push(telemetry_sensor(
        "system_w",
        "System Power",
        "system_w",
        Some("W"),
        Some("power"),
        Some("measurement"),
        None,
        None,
        Some(1),
    ));
    messages.push(telemetry_sensor(
        "apu_w",
        "APU Power",
        "apu_w",
        Some("W"),
        Some("power"),
        Some("measurement"),
        None,
        None,
        Some(1),
    ));
    messages.push(telemetry_sensor(
        "chip_c",
        "APU Temperature",
        "chip_c",
        Some("°C"),
        Some("temperature"),
        Some("measurement"),
        None,
        None,
        Some(1),
    ));
    messages.push(telemetry_sensor(
        "battery_c",
        "Battery Temperature",
        "battery_c",
        Some("°C"),
        Some("temperature"),
        Some("measurement"),
        None,
        None,
        Some(1),
    ));
    messages.push(telemetry_sensor(
        "wireless_c",
        "Wi-Fi Temperature",
        "wireless_c",
        Some("°C"),
        Some("temperature"),
        Some("measurement"),
        None,
        None,
        Some(1),
    ));
    messages.push(telemetry_sensor(
        "ssd_c",
        "SSD Temperature",
        "ssd_c",
        Some("°C"),
        Some("temperature"),
        Some("measurement"),
        None,
        None,
        Some(1),
    ));
    messages.push(telemetry_sensor(
        "battery_health_percent",
        "Battery Health",
        "battery_health_percent",
        Some("%"),
        None,
        Some("measurement"),
        Some("diagnostic"),
        Some("mdi:battery-heart-variant"),
        Some(1),
    ));
    messages.push(telemetry_sensor(
        "last_sample_at",
        "Last Sample",
        "last_sample_at",
        None,
        Some("timestamp"),
        None,
        Some("diagnostic"),
        None,
        None,
    ));

    // Optional privacy-gated game activity entities (15..=20)
    if config.share_game_activity {
        messages.push(telemetry_binary(
            "in_game",
            "In Game",
            "in_game",
            Some("running"),
            Some("mdi:gamepad-variant"),
        ));
        messages.push(telemetry_sensor(
            "current_game",
            "Current Game",
            "current_game",
            None,
            None,
            None,
            None,
            Some("mdi:gamepad-variant-outline"),
            None,
        ));
        messages.push(telemetry_sensor(
            "current_game_duration_min",
            "Current Game Duration",
            "current_game_duration_min",
            Some("min"),
            Some("duration"),
            Some("measurement"),
            None,
            Some("mdi:timer-outline"),
            Some(1),
        ));
        messages.push(telemetry_sensor(
            "last_game",
            "Last Game",
            "last_game",
            None,
            None,
            None,
            None,
            Some("mdi:history"),
            None,
        ));
        messages.push(telemetry_sensor(
            "last_game_duration_min",
            "Last Game Duration",
            "last_game_duration_min",
            Some("min"),
            Some("duration"),
            Some("measurement"),
            None,
            Some("mdi:timer-sand-complete"),
            Some(1),
        ));
        messages.push(telemetry_sensor(
            "today_game_duration_min",
            "Today Game Duration",
            "today_game_duration_min",
            Some("min"),
            Some("duration"),
            Some("total_increasing"),
            None,
            Some("mdi:clock-outline"),
            Some(1),
        ));
    }

    messages
}

pub fn game_discovery_topics(config: &HaMqttConfig) -> Vec<String> {
    let node = config.node_id();
    let prefix = config.discovery_prefix.trim_matches('/');
    GAME_ENTITY_DEFS
        .iter()
        .map(|(component, object_id)| format!("{prefix}/{component}/{node}/{object_id}/config"))
        .collect()
}

pub fn local_day_start(timestamp: f64) -> f64 {
    if !timestamp.is_finite() || timestamp <= 0.0 || timestamp >= i64::MAX as f64 {
        return 0.0;
    }
    let secs = timestamp.floor() as libc::time_t;
    let mut tm = std::mem::MaybeUninit::<libc::tm>::uninit();
    // SAFETY: tm is writable; return pointer is checked before assuming init.
    if unsafe { libc::localtime_r(&secs, tm.as_mut_ptr()) }.is_null() {
        return 0.0;
    }
    let mut local = unsafe { tm.assume_init() };
    local.tm_hour = 0;
    local.tm_min = 0;
    local.tm_sec = 0;
    local.tm_isdst = -1;
    // SAFETY: local is initialized and writable.
    let midnight = unsafe { libc::mktime(&mut local) };
    if midnight < 0 { 0.0 } else { midnight as f64 }
}

#[derive(Clone, Debug, Default)]
pub struct HaEndedGameBaseline {
    pub day_start: f64,
    pub queried_at: f64,
    pub last_ended: Option<(String, String, f64, f64, f64)>,
    pub ended_today_secs: f64,
}

pub fn query_ended_game_baseline(db: &Connection, now: f64) -> Result<HaEndedGameBaseline> {
    let day_start = local_day_start(now);
    let mut last_ended = None;
    if let Ok(mut stmt) = db.prepare(
        "SELECT s.game_id, g.name, s.started_at, COALESCE(s.ended_at, s.last_seen), s.last_seen FROM sessions s JOIN games g USING(game_id) WHERE s.status != 'active' ORDER BY s.last_seen DESC LIMIT 1",
    ) {
        if let Ok(row) = stmt.query_row([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, f64>(2)?,
                r.get::<_, f64>(3)?,
                r.get::<_, f64>(4)?,
            ))
        }) {
            last_ended = Some(row);
        }
    }

    let mut ended_today_secs = 0.0f64;
    if let Ok(mut stmt) = db.prepare(
        "SELECT started_at, COALESCE(ended_at, last_seen) FROM sessions WHERE status != 'active' AND COALESCE(ended_at, last_seen) >= ?",
    ) {
        if let Ok(rows) = stmt.query_map([day_start], |r| {
            Ok((r.get::<_, f64>(0)?, r.get::<_, f64>(1)?))
        }) {
            for row in rows.flatten() {
                let (started_at, end_at) = row;
                let clamped_start = started_at.max(day_start);
                let clamped_end = end_at.min(now);
                if clamped_end > clamped_start {
                    ended_today_secs += clamped_end - clamped_start;
                }
            }
        }
    }

    Ok(HaEndedGameBaseline {
        day_start,
        queried_at: now,
        last_ended,
        ended_today_secs,
    })
}

pub fn compose_game_activity<'a>(
    baseline: &HaEndedGameBaseline,
    active_detail: Option<(String, f64, f64, f64)>,
    active_today_secs: f64,
    resolve_name: impl Fn(&str) -> Option<&'a str>,
) -> HaGameActivity {
    let mut activity = HaGameActivity::default();
    if let Some((ref name, started_at, effective_end, active_last_seen)) = active_detail {
        activity.in_game = true;
        activity.current_game = Some(name.clone());
        activity.current_game_duration_min =
            round_val(((effective_end - started_at).max(0.0)) / 60.0, 10.0);

        let use_ended = baseline
            .last_ended
            .as_ref()
            .is_some_and(|(_, _, _, _, ended_last_seen)| *ended_last_seen > active_last_seen);
        if use_ended {
            if let Some((ref gid, ref fallback_name, e_start, e_end, _)) = baseline.last_ended {
                let resolved = resolve_name(gid).unwrap_or(fallback_name.as_str());
                activity.last_game = Some(resolved.to_string());
                activity.last_game_duration_min =
                    Some(round_val(((e_end - e_start).max(0.0)) / 60.0, 10.0));
            }
        } else {
            activity.last_game = Some(name.clone());
            activity.last_game_duration_min = Some(activity.current_game_duration_min);
        }
    } else if let Some((ref gid, ref fallback_name, e_start, e_end, _)) = baseline.last_ended {
        let resolved = resolve_name(gid).unwrap_or(fallback_name.as_str());
        activity.last_game = Some(resolved.to_string());
        activity.last_game_duration_min =
            Some(round_val(((e_end - e_start).max(0.0)) / 60.0, 10.0));
    }

    let total_secs = (baseline.ended_today_secs + active_today_secs).max(0.0);
    activity.today_game_duration_min = round_val(total_secs / 60.0, 10.0);
    activity
}

pub fn query_game_activity(db: &Connection, now: f64) -> Result<HaGameActivity> {
    let mut activity = HaGameActivity::default();

    // Active game session (most recently seen active session)
    if let Ok(mut stmt) = db.prepare(
        "SELECT g.name, s.started_at, s.last_seen FROM sessions s JOIN games g USING(game_id) WHERE s.status='active' ORDER BY s.last_seen DESC LIMIT 1",
    ) {
        if let Ok((name, started_at, last_seen)) = stmt.query_row([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, f64>(1)?,
                r.get::<_, f64>(2)?,
            ))
        }) {
            activity.in_game = true;
            activity.current_game = Some(name);
            let end = now.max(last_seen);
            activity.current_game_duration_min = round_val(((end - started_at).max(0.0)) / 60.0, 10.0);
        }
    }

    // Most recent game session (active or ended)
    if let Ok(mut stmt) = db.prepare(
        "SELECT g.name, s.started_at, COALESCE(s.ended_at, s.last_seen) FROM sessions s JOIN games g USING(game_id) ORDER BY s.last_seen DESC LIMIT 1",
    ) {
        if let Ok((name, started_at, end_at)) = stmt.query_row([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, f64>(1)?,
                r.get::<_, f64>(2)?,
            ))
        }) {
            let effective_end = if activity.in_game {
                now.max(end_at)
            } else {
                end_at
            };
            activity.last_game = Some(name);
            activity.last_game_duration_min = Some(round_val(
                ((effective_end - started_at).max(0.0)) / 60.0,
                10.0,
            ));
        }
    }

    // Today's total game duration (local calendar day)
    let day_start = local_day_start(now);
    if let Ok(mut stmt) = db.prepare(
        "SELECT started_at, COALESCE(ended_at, last_seen), status FROM sessions WHERE COALESCE(ended_at, last_seen) >= ?",
    ) {
        let mut total_secs = 0.0f64;
        if let Ok(rows) = stmt.query_map([day_start], |r| {
            Ok((
                r.get::<_, f64>(0)?,
                r.get::<_, f64>(1)?,
                r.get::<_, String>(2)?,
            ))
        }) {
            for row in rows.flatten() {
                let (started_at, end_at, status) = row;
                let clamped_start = started_at.max(day_start);
                let clamped_end = if status == "active" {
                    now.max(end_at)
                } else {
                    end_at.min(now)
                };
                if clamped_end > clamped_start {
                    total_secs += clamped_end - clamped_start;
                }
            }
        }
        activity.today_game_duration_min = round_val(total_secs / 60.0, 10.0);
    }

    Ok(activity)
}

#[derive(Clone, Debug)]
struct RuntimeState {
    config: HaMqttConfig,
    generation: u64,
    shutdown: bool,
    latest: Option<HaTelemetryFrame>,
    urgent: bool,
    state: &'static str,
    connected: bool,
    last_publish_at: Option<f64>,
    last_error: Option<String>,
    publish_count: u64,
}

struct Shared {
    inner: Mutex<RuntimeState>,
    wakeup: Condvar,
}

pub struct HaBridgeService {
    settings_path: PathBuf,
    enabled_flag: AtomicBool,
    share_games_flag: AtomicBool,
    shared: Arc<Shared>,
    update_lock: Mutex<()>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl HaBridgeService {
    pub fn new(runtime: &Path, settings: Option<&Path>) -> Self {
        let settings_path = settings.unwrap_or(runtime).join(SETTINGS_FILENAME);
        let config = load_config(&settings_path);
        let enabled = config.enabled;
        let share_games = config.share_game_activity;
        let initial_state = if enabled { "connecting" } else { "disabled" };
        let shared = Arc::new(Shared {
            inner: Mutex::new(RuntimeState {
                config,
                generation: 1,
                shutdown: false,
                latest: None,
                urgent: false,
                state: initial_state,
                connected: false,
                last_publish_at: None,
                last_error: None,
                publish_count: 0,
            }),
            wakeup: Condvar::new(),
        });
        let service = Self {
            settings_path,
            enabled_flag: AtomicBool::new(enabled),
            share_games_flag: AtomicBool::new(share_games),
            shared,
            update_lock: Mutex::new(()),
            worker: Mutex::new(None),
        };
        if enabled {
            service.ensure_worker();
        }
        service
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled_flag.load(Ordering::Relaxed)
    }

    pub fn is_game_activity_enabled(&self) -> bool {
        self.enabled_flag.load(Ordering::Relaxed) && self.share_games_flag.load(Ordering::Relaxed)
    }

    fn ensure_worker(&self) {
        if self.shared.inner.lock().map(|g| g.shutdown).unwrap_or(true) {
            return;
        }
        let Ok(mut slot) = self.worker.lock() else {
            return;
        };
        if slot.as_ref().is_some_and(|h| !h.is_finished()) {
            return;
        }
        if let Some(old) = slot.take() {
            let _ = old.join();
        }
        let shared = self.shared.clone();
        if let Ok(handle) = thread::Builder::new()
            .name("pt-ha-mqtt".into())
            .spawn(move || worker_loop(shared))
        {
            *slot = Some(handle);
        }
    }

    pub fn status(&self) -> Value {
        let guard = match self.shared.inner.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        json!({
            "config": guard.config.public_json(),
            "state": guard.state,
            "connected": guard.connected,
            "last_publish_at": guard.last_publish_at,
            "last_error": guard.last_error,
            "publish_count": guard.publish_count,
            "entity_count": guard.config.entity_count(),
            "base_topic_effective": guard.config.effective_base_topic(),
        })
    }

    pub fn update_config(&self, input: &Value) -> Result<Value> {
        let _serialize = self
            .update_lock
            .lock()
            .map_err(|_| Error("HA MQTT update lock poisoned".into()))?;
        let next = {
            let guard = self
                .shared
                .inner
                .lock()
                .map_err(|_| Error("HA MQTT state lock poisoned".into()))?;
            if guard.shutdown {
                return error("Power Timeline is stopping");
            }
            merge_config(&guard.config, input, false)?
        };
        if fs::symlink_metadata(&self.settings_path)
            .is_ok_and(|m| m.file_type().is_symlink())
        {
            return error("Refusing linked Home Assistant MQTT settings file");
        }
        util::atomic_json(&self.settings_path, &serde_json::to_value(&next)?)?;

        let enabled = next.enabled;
        let share_games = next.share_game_activity;
        self.enabled_flag.store(enabled, Ordering::Relaxed);
        self.share_games_flag.store(share_games, Ordering::Relaxed);

        {
            let mut guard = self
                .shared
                .inner
                .lock()
                .map_err(|_| Error("HA MQTT state lock poisoned".into()))?;
            guard.config = next;
            guard.generation = guard.generation.wrapping_add(1);
            guard.urgent = true;
            if !enabled {
                guard.state = "disabled";
                guard.connected = false;
                guard.last_error = None;
            } else {
                guard.state = "connecting";
                guard.last_error = None;
            }
            self.shared.wakeup.notify_all();
        }

        if enabled {
            self.ensure_worker();
        }
        Ok(self.status())
    }

    pub fn test_connection_config(&self, input: &Value) -> Result<Value> {
        let draft = {
            let guard = self
                .shared
                .inner
                .lock()
                .map_err(|_| Error("HA MQTT state lock poisoned".into()))?;
            merge_config(&guard.config, input, true)?
        };
        let broker = format!("{}:{}", draft.host, draft.port);
        let params = draft.connect_params(false);
        match mqtt::test_connection(&params, CONNECT_TIMEOUT) {
            Ok(latency_ms) => Ok(json!({
                "ok": true,
                "latency_ms": latency_ms,
                "error": null,
                "broker": broker,
            })),
            Err(e) => Ok(json!({
                "ok": false,
                "latency_ms": null,
                "error": e.0,
                "broker": broker,
            })),
        }
    }

    pub fn observe(&self, frame: HaTelemetryFrame, urgent: bool) {
        if !self.enabled_flag.load(Ordering::Relaxed) {
            return;
        }
        let Ok(mut guard) = self.shared.inner.lock() else {
            return;
        };
        guard.latest = Some(frame);
        if urgent {
            guard.urgent = true;
        }
        self.shared.wakeup.notify_one();
    }

    pub fn reset_after_settings_clear(&self) {
        let _serialize = self.update_lock.lock().ok();
        self.enabled_flag.store(false, Ordering::Relaxed);
        self.share_games_flag.store(false, Ordering::Relaxed);
        if let Ok(mut guard) = self.shared.inner.lock() {
            guard.config = HaMqttConfig::default();
            guard.generation = guard.generation.wrapping_add(1);
            guard.state = "disabled";
            guard.connected = false;
            guard.last_error = None;
            guard.latest = None;
            self.shared.wakeup.notify_all();
        }
    }

    pub fn close(&self) {
        let _serialize = self.update_lock.lock().ok();
        self.enabled_flag.store(false, Ordering::Relaxed);
        self.share_games_flag.store(false, Ordering::Relaxed);
        if let Ok(mut guard) = self.shared.inner.lock() {
            guard.shutdown = true;
            guard.generation = guard.generation.wrapping_add(1);
            self.shared.wakeup.notify_all();
        }
        if let Ok(mut slot) = self.worker.lock() {
            if let Some(handle) = slot.take() {
                let _ = handle.join();
            }
        }
    }
}

impl Drop for HaBridgeService {
    fn drop(&mut self) {
        self.close();
    }
}

fn load_config(path: &Path) -> HaMqttConfig {
    let Ok(val) = util::bounded_json(path, 65_536) else {
        return HaMqttConfig::default();
    };
    let mut cfg: HaMqttConfig = serde_json::from_value(val).unwrap_or_default();
    cfg.port = if cfg.port == 0 { DEFAULT_PORT } else { cfg.port };
    cfg.interval_seconds = cfg.interval_seconds.clamp(MIN_INTERVAL, MAX_INTERVAL);
    if cfg.discovery_prefix.trim().is_empty() {
        cfg.discovery_prefix = default_discovery_prefix();
    }
    if cfg.base_topic.trim().is_empty() {
        cfg.base_topic = default_base_topic();
    }
    if cfg.device_name.trim().is_empty() {
        cfg.device_name = default_device_name();
    }
    if cfg.device_id.trim().is_empty() {
        cfg.device_id = default_device_id();
    } else {
        cfg.device_id = sanitize_node_id(&cfg.device_id);
    }
    if cfg.enabled && validate_host(&cfg.host, true).is_err() {
        cfg.enabled = false;
    }
    cfg
}

fn graceful_offline(client: Option<MqttClient>, status_topic: &str) {
    if let Some(mut c) = client {
        let _ = c.set_io_timeout(SHUTDOWN_IO_TIMEOUT);
        let _ = c.publish(status_topic, b"offline", true, true);
        c.disconnect();
    }
}

fn publish_discovery(client: &mut MqttClient, config: &HaMqttConfig) -> Result<()> {
    for (topic, payload) in build_discovery_messages(config) {
        let bytes = serde_json::to_vec(&payload)?;
        client.publish(&topic, &bytes, true, true)?;
    }
    Ok(())
}

fn clear_game_discovery(client: &mut MqttClient, config: &HaMqttConfig) -> Result<()> {
    for topic in game_discovery_topics(config) {
        client.publish(&topic, b"", true, true)?;
    }
    Ok(())
}

fn worker_loop(shared: Arc<Shared>) {
    let mut client: Option<MqttClient> = None;
    let mut active_config: Option<HaMqttConfig> = None;
    let mut active_generation: u64 = 0;
    let mut last_publish_instant: Option<Instant> = None;
    let mut last_ping_instant: Instant = Instant::now();
    let mut backoff_secs: u64 = 2;
    let mut next_reconnect: Option<Instant> = None;

    loop {
        let (cfg, generation, shutdown, frame, urgent) = {
            let mut guard = match shared.inner.lock() {
                Ok(g) => g,
                Err(e) => e.into_inner(),
            };
            if guard.shutdown {
                let old_topic = active_config.as_ref().map(HaMqttConfig::status_topic);
                drop(guard);
                if let Some(topic) = old_topic {
                    graceful_offline(client.take(), &topic);
                }
                return;
            }
            if !guard.config.enabled {
                let old_topic = active_config.as_ref().map(HaMqttConfig::status_topic);
                guard.state = "disabled";
                guard.connected = false;
                guard.last_error = None;
                drop(guard);
                if let Some(topic) = old_topic {
                    graceful_offline(client.take(), &topic);
                }
                // Exit cleanly when disabled; ensure_worker() respawns on re-enable.
                return;
            }

            let now_inst = Instant::now();
            let config_changed = guard.generation != active_generation;
            let interval = Duration::from_secs(guard.config.interval_seconds as u64);
            let publish_due = guard.latest.is_some()
                && (guard.urgent
                    || last_publish_instant.is_none()
                    || last_publish_instant.is_some_and(|t| now_inst.duration_since(t) >= interval));
            let reconnect_due = client.is_none()
                && next_reconnect.is_none_or(|deadline| now_inst >= deadline);
            let ping_interval = Duration::from_secs((guard.config.keep_alive() as u64 / 2).max(10));
            let ping_due = client.is_some() && now_inst.duration_since(last_ping_instant) >= ping_interval;

            if !config_changed && !publish_due && !reconnect_due && !ping_due {
                let wait_pub = last_publish_instant
                    .map(|t| interval.saturating_sub(now_inst.duration_since(t)))
                    .unwrap_or(Duration::from_secs(1));
                let wait_reconn = next_reconnect
                    .map(|d| d.saturating_duration_since(now_inst))
                    .unwrap_or(Duration::from_secs(1));
                let wait_ping = ping_interval.saturating_sub(now_inst.duration_since(last_ping_instant));
                let wait = if client.is_none() {
                    wait_reconn.min(Duration::from_secs(2))
                } else {
                    wait_pub.min(wait_ping).min(Duration::from_secs(2))
                };
                let _ = shared.wakeup.wait_timeout(guard, wait.max(Duration::from_millis(50)));
                continue;
            }

            let cfg = guard.config.clone();
            let generation_now = guard.generation;
            let urgent = guard.urgent;
            guard.urgent = false;
            let frame = guard.latest.clone();
            (cfg, generation_now, guard.shutdown, frame, urgent)
        };

        if shutdown {
            if let Some(prev) = &active_config {
                graceful_offline(client.take(), &prev.status_topic());
            }
            return;
        }

        // Handle config changes while connected
        if generation != active_generation {
            let need_reconnect = active_config
                .as_ref()
                .is_none_or(|prev| prev.connection_key() != cfg.connection_key());
            if need_reconnect {
                if let Some(prev) = &active_config {
                    graceful_offline(client.take(), &prev.status_topic());
                }
                client = None;
                last_publish_instant = None;
                next_reconnect = None;
                backoff_secs = 2;
            } else if let Some(c) = client.as_mut() {
                // Only discovery/privacy/interval changed — update in-place!
                let was_sharing = active_config
                    .as_ref()
                    .is_some_and(|prev| prev.share_game_activity);
                let update_res = (|| -> Result<()> {
                    if was_sharing && !cfg.share_game_activity {
                        clear_game_discovery(c, &cfg)?;
                    }
                    publish_discovery(c, &cfg)?;
                    Ok(())
                })();
                if let Err(e) = update_res {
                    client = None;
                    set_error(&shared, e.0);
                    next_reconnect = Some(Instant::now() + Duration::from_secs(backoff_secs));
                    backoff_secs = (backoff_secs * 2).min(30);
                } else {
                    last_publish_instant = None; // trigger immediate state publish
                }
            }
            active_config = Some(cfg.clone());
            active_generation = generation;
        }

        // Urgent wake-up resets backoff
        if urgent && client.is_none() {
            next_reconnect = None;
            backoff_secs = 2;
        }

        // Connect if disconnected
        if client.is_none() {
            set_state(&shared, "connecting", false);
            let params = cfg.connect_params(true);
            match MqttClient::connect(&params, CONNECT_TIMEOUT, IO_TIMEOUT) {
                Ok(mut c) => {
                    let init_res = (|| -> Result<()> {
                        if !cfg.share_game_activity {
                            clear_game_discovery(&mut c, &cfg)?;
                        }
                        publish_discovery(&mut c, &cfg)?;
                        c.publish(&cfg.status_topic(), b"online", true, true)?;
                        Ok(())
                    })();
                    if init_res.is_ok() {
                        if let Ok(guard) = shared.inner.lock() {
                            let _ = shared.wakeup.wait_timeout_while(
                                guard,
                                Duration::from_millis(300),
                                |g| !g.shutdown && g.generation == generation,
                            );
                        }
                    }
                    match init_res {
                        Ok(()) => {
                            client = Some(c);
                            active_config = Some(cfg.clone());
                            last_ping_instant = Instant::now();
                            last_publish_instant = None;
                            backoff_secs = 2;
                            next_reconnect = None;
                            set_connected(&shared);
                        }
                        Err(e) => {
                            c.disconnect();
                            set_error(&shared, e.0);
                            next_reconnect = Some(Instant::now() + Duration::from_secs(backoff_secs));
                            backoff_secs = (backoff_secs * 2).min(30);
                            continue;
                        }
                    }
                }
                Err(e) => {
                    set_error(&shared, e.0);
                    next_reconnect = Some(Instant::now() + Duration::from_secs(backoff_secs));
                    backoff_secs = (backoff_secs * 2).min(30);
                    continue;
                }
            }
        }

        // Publish telemetry state if due
        let interval = Duration::from_secs(cfg.interval_seconds as u64);
        let should_pub = frame.is_some()
            && (urgent
                || last_publish_instant.is_none()
                || last_publish_instant.is_some_and(|t| Instant::now().duration_since(t) >= interval));
        if should_pub {
            if let (Some(c), Some(f)) = (client.as_mut(), frame.as_ref()) {
                let payload = build_state_payload(f, cfg.share_game_activity);
                match serde_json::to_vec(&payload)
                    .map_err(Error::from)
                    .and_then(|bytes| c.publish(&cfg.state_topic(), &bytes, false, false))
                {
                    Ok(()) => {
                        let now_inst = Instant::now();
                        last_publish_instant = Some(now_inst);
                        last_ping_instant = now_inst;
                        record_publish(&shared, f.timestamp);
                    }
                    Err(e) => {
                        client = None;
                        set_error(&shared, e.0);
                        next_reconnect = Some(Instant::now() + Duration::from_secs(backoff_secs));
                        backoff_secs = (backoff_secs * 2).min(30);
                        continue;
                    }
                }
            }
        }

        // Keep-alive ping if idle
        let ping_interval = Duration::from_secs((cfg.keep_alive() as u64 / 2).max(10));
        if let Some(c) = client.as_mut() {
            if Instant::now().duration_since(last_ping_instant) >= ping_interval {
                match c.ping() {
                    Ok(()) => {
                        last_ping_instant = Instant::now();
                    }
                    Err(e) => {
                        client = None;
                        set_error(&shared, e.0);
                        next_reconnect = Some(Instant::now() + Duration::from_secs(backoff_secs));
                        backoff_secs = (backoff_secs * 2).min(30);
                    }
                }
            }
        }
    }
}

fn set_state(shared: &Shared, state: &'static str, connected: bool) {
    if let Ok(mut guard) = shared.inner.lock() {
        if guard.config.enabled {
            guard.state = state;
            guard.connected = connected;
        }
    }
}

fn set_connected(shared: &Shared) {
    if let Ok(mut guard) = shared.inner.lock() {
        if guard.config.enabled {
            guard.state = "connected";
            guard.connected = true;
            guard.last_error = None;
        }
    }
}

fn set_error(shared: &Shared, message: String) {
    if let Ok(mut guard) = shared.inner.lock() {
        if guard.config.enabled {
            guard.state = "error";
            guard.connected = false;
            guard.last_error = Some(message);
        }
    }
}

fn record_publish(shared: &Shared, sample_ts: f64) {
    if let Ok(mut guard) = shared.inner.lock() {
        guard.last_publish_at = Some(if sample_ts.is_finite() && sample_ts > 0.0 {
            sample_ts
        } else {
            util::now()
        });
        guard.publish_count = guard.publish_count.saturating_add(1);
    }
}
