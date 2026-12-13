use crate::util::{self, Result};
use serde_json::{Map, Value, json};
use std::{collections::BTreeMap, fs, path::Path};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BtAudioInfo {
    pub codec: Option<String>,
    pub profile: Option<String>,
    pub volume_percent: Option<u8>,
    pub is_default_sink: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BluezDevice {
    pub address: String,
    pub name: String,
    pub icon: Option<String>,
    pub class_code: Option<u32>,
    pub rssi_dbm: Option<i32>,
    pub battery_percent: Option<u8>,
    pub vid: Option<String>,
    pub pid: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BluezSnapshot {
    pub powered: bool,
    pub devices: Vec<BluezDevice>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PowerSupplyBattery {
    Percent(u8),
    Level(String),
}

pub fn parse_hci_version(raw: &str) -> Option<&'static str> {
    let trimmed = raw.trim();
    let code = if let Some(hex) = trimmed.strip_prefix("0x").or_else(|| trimmed.strip_prefix("0X")) {
        u8::from_str_radix(hex, 16).ok()?
    } else {
        trimmed.parse::<u8>().ok()?
    };
    Some(match code {
        0x06 => "4.0",
        0x07 => "4.1",
        0x08 => "4.2",
        0x09 => "5.0",
        0x0a => "5.1",
        0x0b => "5.2",
        0x0c => "5.3",
        0x0d => "5.4",
        0x0e => "6.0",
        _ => return None,
    })
}

pub fn normalize_mac(raw: &str) -> Option<String> {
    let hex: String = raw
        .chars()
        .filter(|c| c.is_ascii_hexdigit())
        .map(|c| c.to_ascii_uppercase())
        .collect();
    if hex.len() != 12 {
        return None;
    }
    Some(format!(
        "{}:{}:{}:{}:{}:{}",
        &hex[0..2],
        &hex[2..4],
        &hex[4..6],
        &hex[6..8],
        &hex[8..10],
        &hex[10..12]
    ))
}

fn dbus_variant<'a>(props: &'a Map<String, Value>, key: &str) -> Option<&'a Value> {
    let entry = props.get(key)?;
    entry.get("data").or(Some(entry))
}

pub fn parse_modalias_vid_pid(raw: &str) -> Option<(String, String)> {
    let s = raw.trim();
    let bytes = s.as_bytes();
    for i in 0..bytes.len() {
        if bytes[i] == b'v' && i + 10 <= bytes.len() && bytes[i + 5] == b'p' {
            let v = &s[i + 1..i + 5];
            let p = &s[i + 6..i + 10];
            if v.chars().all(|c| c.is_ascii_hexdigit()) && p.chars().all(|c| c.is_ascii_hexdigit()) {
                return Some((v.to_ascii_lowercase(), p.to_ascii_lowercase()));
            }
        }
    }
    None
}

pub fn parse_bluez_objects(raw_json: &str) -> Result<BluezSnapshot> {
    let root: Value = serde_json::from_str(raw_json)?;
    let objects = root
        .get("data")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(Value::as_object)
        .or_else(|| root.as_object())
        .ok_or_else(|| util::Error("Invalid BlueZ managed objects payload".into()))?;

    let mut powered = false;
    let mut devices = Vec::new();
    for ifaces in objects.values().filter_map(Value::as_object) {
        if let Some(adapter) = ifaces.get("org.bluez.Adapter1").and_then(Value::as_object)
            && dbus_variant(adapter, "Powered").and_then(Value::as_bool) == Some(true)
        {
            powered = true;
        }
        let Some(dev) = ifaces.get("org.bluez.Device1").and_then(Value::as_object) else {
            continue;
        };
        if dbus_variant(dev, "Connected").and_then(Value::as_bool) != Some(true) {
            continue;
        }
        let Some(address) = dbus_variant(dev, "Address")
            .and_then(Value::as_str)
            .and_then(normalize_mac)
        else {
            continue;
        };
        let name = dbus_variant(dev, "Alias")
            .or_else(|| dbus_variant(dev, "Name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&address)
            .to_string();
        let icon = dbus_variant(dev, "Icon")
            .and_then(Value::as_str)
            .map(|s| s.to_ascii_lowercase());
        let class_code = dbus_variant(dev, "Class")
            .and_then(Value::as_u64)
            .and_then(|v| u32::try_from(v).ok());
        let rssi_dbm = dbus_variant(dev, "RSSI")
            .and_then(Value::as_i64)
            .and_then(|v| i32::try_from(v).ok());
        let battery_percent = ifaces
            .get("org.bluez.Battery1")
            .and_then(Value::as_object)
            .and_then(|b| dbus_variant(b, "Percentage"))
            .and_then(Value::as_u64)
            .map(|v| v.min(100) as u8);
        let (vid, pid) = dbus_variant(dev, "Modalias")
            .and_then(Value::as_str)
            .and_then(parse_modalias_vid_pid)
            .map_or((None, None), |(v, p)| (Some(v), Some(p)));
        devices.push(BluezDevice {
            address,
            name,
            icon,
            class_code,
            rssi_dbm,
            battery_percent,
            vid,
            pid,
        });
    }
    devices.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.address.cmp(&b.address)));
    Ok(BluezSnapshot { powered, devices })
}

pub fn classify_bt_device(name: &str, icon: Option<&str>, class_code: Option<u32>, has_audio: bool) -> &'static str {
    let icon = icon.unwrap_or("");
    let lower = name.to_ascii_lowercase();
    if icon.contains("gaming")
        || lower.contains("controller")
        || lower.contains("gamepad")
        || lower.contains("joy-con")
        || lower.contains("joycon")
        || lower.contains("dualsense")
        || lower.contains("dualshock")
        || lower.contains("xbox")
        || lower.contains("steam controller")
        || lower.contains("pro controller")
        || lower.contains("8bitdo")
    {
        return "controller";
    }
    if icon.contains("keyboard") || lower.contains("keyboard") || lower.contains("k380") {
        return "keyboard";
    }
    if icon.contains("mouse") || lower.contains("mouse") {
        return "mouse";
    }
    if has_audio
        || icon.contains("audio")
        || icon.contains("headset")
        || icon.contains("headphone")
        || lower.contains("airpods")
        || lower.contains("buds")
    {
        return "audio";
    }
    if let Some(code) = class_code {
        let major = (code >> 8) & 0x1f;
        let minor = (code >> 2) & 0x3f;
        if major == 4 {
            return "audio";
        }
        if major == 5 {
            if (minor & 0x0f) == 1 || (minor & 0x0f) == 2 {
                return "controller";
            }
            if (minor & 0x10) != 0 {
                return "keyboard";
            }
            if (minor & 0x20) != 0 {
                return "mouse";
            }
        }
    }
    "other"
}

pub fn parse_pactl_sinks(output: &str, default_sink: Option<&str>) -> BTreeMap<String, BtAudioInfo> {
    let mut sinks = BTreeMap::new();
    let mut current_name: Option<String> = None;
    let mut current_mac: Option<String> = None;
    let mut codec: Option<String> = None;
    let mut profile: Option<String> = None;
    let mut volume_percent: Option<u8> = None;

    let flush = |sinks: &mut BTreeMap<String, BtAudioInfo>,
                 name: &mut Option<String>,
                 mac: &mut Option<String>,
                 codec: &mut Option<String>,
                 profile: &mut Option<String>,
                 vol: &mut Option<u8>| {
        let sink_name = name.take();
        let mac_addr = mac.take().or_else(|| {
            sink_name
                .as_deref()
                .and_then(|s| s.strip_prefix("bluez_output."))
                .and_then(|rest| rest.split('.').next())
                .and_then(normalize_mac)
        });
        let c = codec.take();
        let p = profile.take();
        let v = vol.take();
        if let Some(addr) = mac_addr {
            let is_default_sink = sink_name.as_deref().is_some()
                && default_sink.is_some()
                && sink_name.as_deref() == default_sink;
            sinks.insert(
                addr,
                BtAudioInfo {
                    codec: c,
                    profile: p,
                    volume_percent: v,
                    is_default_sink,
                },
            );
        }
    };

    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("Sink #") {
            flush(
                &mut sinks,
                &mut current_name,
                &mut current_mac,
                &mut codec,
                &mut profile,
                &mut volume_percent,
            );
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("Name:") {
            current_name = Some(rest.trim().to_string());
        } else if trimmed.starts_with("Volume:") && volume_percent.is_none() {
            for token in trimmed.split_whitespace() {
                if let Some(pct_str) = token.strip_suffix('%')
                    && let Ok(pct) = pct_str.parse::<u16>()
                {
                    volume_percent = Some(pct.min(100) as u8);
                    break;
                }
            }
        } else if let Some(val) = trimmed.strip_prefix("api.bluez5.codec =") {
            codec = Some(val.trim().trim_matches('"').to_ascii_lowercase());
        } else if let Some(val) = trimmed.strip_prefix("api.bluez5.profile =") {
            profile = Some(val.trim().trim_matches('"').to_ascii_lowercase());
        } else if let Some(val) = trimmed.strip_prefix("api.bluez5.address =") {
            current_mac = normalize_mac(val.trim().trim_matches('"'));
        }
    }
    flush(
        &mut sinks,
        &mut current_name,
        &mut current_mac,
        &mut codec,
        &mut profile,
        &mut volume_percent,
    );
    sinks
}

pub fn scan_bt_power_supplies(sys_root: &Path) -> BTreeMap<String, PowerSupplyBattery> {
    let mut map = BTreeMap::new();
    for entry in util::children(sys_root.join("class/power_supply")) {
        let name = entry.file_name().unwrap_or_default().to_string_lossy();
        let lower = name.to_ascii_lowercase();
        let is_bt_like = lower.starts_with("hid-") || lower.starts_with("nintendo_switch_controller_");
        if !is_bt_like {
            continue;
        }
        let mac = name
            .split('-')
            .find_map(normalize_mac)
            .or_else(|| {
                fs::read_to_string(entry.join("device/uniq"))
                    .ok()
                    .and_then(|s| normalize_mac(&s))
            })
            .or_else(|| {
                fs::read_to_string(entry.join("device/uevent"))
                    .ok()
                    .and_then(|raw| {
                        raw.lines()
                            .find_map(|l| l.strip_prefix("HID_UNIQ="))
                            .and_then(normalize_mac)
                    })
            })
            .or_else(|| {
                fs::read_to_string(entry.join("serial_number"))
                    .ok()
                    .and_then(|s| normalize_mac(&s))
            });
        let Some(addr) = mac else { continue };

        // Joy-Con / Nintendo controllers report coarse capacity_level (Normal/High/Low/Full/Critical);
        // prefer exact capacity when present AND not flagged as coarse-only Nintendo driver.
        let capacity = fs::read_to_string(entry.join("capacity"))
            .ok()
            .and_then(|s| s.trim().parse::<u8>().ok())
            .filter(|&v| v <= 100);
        let level = fs::read_to_string(entry.join("capacity_level"))
            .ok()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| matches!(s.as_str(), "full" | "high" | "normal" | "low" | "critical"));

        if let Some(pct) = capacity {
            map.insert(addr, PowerSupplyBattery::Percent(pct));
        } else if let Some(lvl) = level {
            map.insert(addr, PowerSupplyBattery::Level(lvl));
        }
    }
    map
}

pub fn probe_hci_version(sys_root: &Path) -> Option<String> {
    let hci0 = sys_root.join("class/bluetooth/hci0");
    if let Ok(raw) = fs::read_to_string(hci0.join("lmp_version"))
        && let Some(ver) = parse_hci_version(&raw)
    {
        return Some(ver.to_string());
    }
    if let Ok(raw) = fs::read_to_string(hci0.join("hci_version"))
        && let Some(ver) = parse_hci_version(&raw)
    {
        return Some(ver.to_string());
    }
    None
}

pub fn probe_bluetooth(
    sys_root: &Path,
    runner: &mut dyn FnMut(&[String]) -> Result<String>,
    errors: &mut Map<String, Value>,
) -> Value {
    let adapter_version = probe_hci_version(sys_root);
    let busctl_args = vec![
        "busctl".into(),
        "--json=short".into(),
        "call".into(),
        "org.bluez".into(),
        "/".into(),
        "org.freedesktop.DBus.ObjectManager".into(),
        "GetManagedObjects".into(),
    ];
    let bluez = match runner(&busctl_args).and_then(|out| parse_bluez_objects(&out)) {
        Ok(snap) => snap,
        Err(e) => {
            errors.insert("bluetooth".into(), Value::String(e.0));
            return json!({
                "powered": false,
                "adapter_version": adapter_version,
                "devices": []
            });
        }
    };

    let ps_batteries = scan_bt_power_supplies(sys_root);
    let needs_audio_probe = bluez.devices.iter().any(|dev| {
        let cat = classify_bt_device(&dev.name, dev.icon.as_deref(), dev.class_code, false);
        cat == "audio" || cat == "other"
    });
    let audio_map = if needs_audio_probe {
        let default_sink = runner(&["pactl".into(), "get-default-sink".into()])
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        runner(&["pactl".into(), "list".into(), "sinks".into()])
            .ok()
            .map(|out| parse_pactl_sinks(&out, default_sink.as_deref()))
            .unwrap_or_default()
    } else {
        BTreeMap::new()
    };

    let devices: Vec<Value> = bluez
        .devices
        .into_iter()
        .map(|dev| {
            let audio = audio_map.get(&dev.address);
            let mut category = classify_bt_device(
                &dev.name,
                dev.icon.as_deref(),
                dev.class_code,
                audio.is_some(),
            );
            if category == "other"
                && matches!(dev.vid.as_deref(), Some("057e" | "2dc8" | "28de"))
            {
                category = "controller";
            }
            // Unified 4-tier battery chain:
            // 1. BlueZ Battery1 (BLE) -> 2. power_supply.capacity -> 3. power_supply.capacity_level -> 4. none
            let (battery_kind, battery_percent, battery_level) =
                if let Some(pct) = dev.battery_percent {
                    ("percent", Some(pct), None)
                } else {
                    match ps_batteries.get(&dev.address) {
                        Some(PowerSupplyBattery::Percent(pct)) => ("percent", Some(*pct), None),
                        Some(PowerSupplyBattery::Level(lvl)) => ("level", None, Some(lvl.as_str())),
                        None => ("none", None, None),
                    }
                };
            let controller_kind = if category == "controller" {
                Some(crate::gamepad_tester::classify_controller_kind(
                    dev.vid.as_deref().unwrap_or(""),
                    dev.pid.as_deref().unwrap_or(""),
                    &dev.name,
                ))
            } else {
                None
            };
            json!({
                "address": dev.address,
                "name": dev.name,
                "category": category,
                "vid": dev.vid,
                "pid": dev.pid,
                "controller_kind": controller_kind,
                "rssi_dbm": dev.rssi_dbm,
                "battery_kind": battery_kind,
                "battery_percent": battery_percent,
                "battery_level": battery_level,
                "audio": audio.map(|a| json!({
                    "codec": a.codec,
                    "profile": a.profile,
                    "volume_percent": a.volume_percent,
                    "is_default_sink": a.is_default_sink
                }))
            })
        })
        .collect();

    json!({
        "powered": bluez.powered,
        "adapter_version": adapter_version,
        "devices": devices
    })
}
