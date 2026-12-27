use crate::{
    health::capacity_ratio,
    model::{ClockReading, TEMPERATURE_FIELDS, Temperatures},
    system,
    telemetry::Telemetry,
    util::{self, Error, Result, error, num, text},
};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};

const PROPERTIES: [(&str, &str); 6] = [
    ("NativePath", "s"),
    ("UpdateTime", "t"),
    ("State", "u"),
    ("TimeToFull", "x"),
    ("Capacity", "d"),
    ("ChargeCycles", "i"),
];
pub fn charge_estimate(current: &Value, upower: &Value, now: f64, error: Option<&str>) -> Value {
    let state = text(&current["battery_state"]).to_lowercase();
    let supply = text(&current["supply"]);
    let updated = num(&upower["UpdateTime"]).filter(|v| *v != 0.0);
    let mut result = json!({"status":"unknown","seconds":null,"updated_at":updated,"source":"upower","error":error});
    if state == "full" {
        result["status"] = json!("full");
    } else if supply == "battery" && state == "discharging" {
        result["status"] = json!("discharging");
    } else if supply == "external" && state == "not charging" {
        result["status"] = json!("not_charging");
    } else if supply == "external" && state == "charging" && error.is_none() {
        if updated.is_none_or(|v| v > now || now - v > 90.0) {
            result["status"] = json!("stale");
        } else if num(&upower["State"]) == Some(1.0)
            && num(&upower["TimeToFull"]).is_some_and(|v| v > 0.0)
        {
            result["status"] = json!("available");
            result["seconds"] = upower["TimeToFull"].clone();
        }
    }
    result
}
fn temperature_input(hwmon: &Path, label: &str) -> Option<PathBuf> {
    util::children(hwmon).into_iter().find_map(|path| {
        let name = path.file_name()?.to_str()?;
        let input = name.strip_suffix("_label")?.strip_prefix("temp")?;
        fs::read_to_string(&path)
            .is_ok_and(|s| s.trim() == label)
            .then(|| path.with_file_name(format!("temp{input}_input")))
            .filter(|p| p.is_file())
    })
}

const SLOW_POLL_HIGH_FREQ_S: f64 = 10.0;
const SLOW_POLL_LOW_FREQ_S: f64 = 60.0;
const SLOW_POLL_TTL_S: f64 = 90.0;

#[derive(Default, Clone, Debug)]
struct SlowThermalCache {
    value: Option<i64>,
    last_success_monotonic: Option<f64>,
    last_attempt_monotonic: Option<f64>,
}

fn read_hwmon_chip_identity(sensor_path: &Path) -> Option<String> {
    sensor_path
        .parent()
        .and_then(|dir| fs::read_to_string(dir.join("name")).ok())
        .map(|s| s.trim().to_string())
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ThermalHwmonNodeSig {
    path: PathBuf,
    chip_name: Option<String>,
    attrs: Vec<(String, Option<String>)>,
}

fn snapshot_thermal_hwmon_signature(sys: &Path) -> Vec<ThermalHwmonNodeSig> {
    util::children(sys.join("class/hwmon"))
        .into_iter()
        .map(|hwmon| {
            let chip_name = fs::read_to_string(hwmon.join("name"))
                .ok()
                .map(|s| s.trim().to_string());
            let mut attrs = Vec::new();
            for attr in util::children(&hwmon) {
                let Some(fname) = attr.file_name().and_then(|n| n.to_str()) else {
                    continue;
                };
                if !(fname.starts_with("temp") || fname.starts_with("fan")) {
                    continue;
                }
                if fname.ends_with("_label") {
                    let lbl = fs::read_to_string(&attr)
                        .ok()
                        .map(|s| s.trim().to_string());
                    attrs.push((fname.to_string(), lbl));
                } else if fname.ends_with("_input") && attr.is_file() {
                    attrs.push((fname.to_string(), None));
                }
            }
            ThermalHwmonNodeSig {
                path: hwmon,
                chip_name,
                attrs,
            }
        })
        .collect()
}

#[derive(Default)]
pub struct ThermalSensors {
    sys_root: Option<PathBuf>,
    hwmon_signature: Vec<ThermalHwmonNodeSig>,
    inputs: [Option<PathBuf>; TEMPERATURE_FIELDS.len()],
    input_chips: [Option<String>; TEMPERATURE_FIELDS.len()],
    fans: Vec<PathBuf>,
    fan_chips: Vec<String>,
    slow_cache: [SlowThermalCache; 2],
}
impl ThermalSensors {
    pub fn discover(sys: &Path) -> Self {
        let mut sensors = Self {
            sys_root: Some(sys.to_path_buf()),
            hwmon_signature: snapshot_thermal_hwmon_signature(sys),
            ..Self::default()
        };
        let mut chip_amdgpu = None;
        let mut chip_k10temp = None;
        let mut chip_coretemp = None;
        let mut chip_acpitz = None;
        let mut wireless_fallback = None;
        let mut asus_fans = Vec::new();
        let mut msi_fans = Vec::new();
        let mut generic_fans = Vec::new();
        for hwmon in util::children(sys.join("class/hwmon")) {
            let Ok(name) = fs::read_to_string(hwmon.join("name")) else {
                continue;
            };
            let trimmed = name.trim();
            match trimmed {
                name if util::is_deck_hwmon_name(name) => {
                    sensors.inputs[1] = sensors.inputs[1]
                        .take()
                        .or_else(|| temperature_input(&hwmon, "Battery Temp"));
                    let fan_path = hwmon.join("fan1_input");
                    if sensors.fans.is_empty() && fan_path.is_file() {
                        sensors.fans.push(fan_path);
                    }
                }
                // ROG Ally / Ally X / Xbox Ally X: CPU (left) and GPU (right) dual fans.
                "asus" | "asus-nb-wmi" | "asus_custom_fan_curve" => {
                    let mut found_labeled = false;
                    for fan in ["cpu_fan", "gpu_fan"] {
                        if asus_fans.iter().any(|(label, _)| *label == fan) {
                            found_labeled = true;
                            continue;
                        }
                        let input = util::children(&hwmon).into_iter().find_map(|path| {
                            let name = path.file_name()?.to_str()?;
                            let input = name.strip_suffix("_label")?.strip_prefix("fan")?;
                            fs::read_to_string(&path)
                                .is_ok_and(|s| s.trim() == fan)
                                .then(|| path.with_file_name(format!("fan{input}_input")))
                                .filter(|p| p.is_file())
                        });
                        if let Some(p) = input {
                            found_labeled = true;
                            asus_fans.push((fan, p));
                        }
                    }
                    if !found_labeled && asus_fans.is_empty() {
                        for (label, attr) in [("cpu_fan", "fan1_input"), ("gpu_fan", "fan2_input")] {
                            let path = hwmon.join(attr);
                            if path.exists() {
                                asus_fans.push((label, path));
                            }
                        }
                    }
                }
                "msi_ec" | "msi-ec" | "msi_wmi_platform" => {
                    for attr in ["fan1_input", "fan2_input"] {
                        let path = hwmon.join(attr);
                        if path.exists() {
                            msi_fans.push(path);
                        }
                    }
                }
                "amdgpu" => {
                    chip_amdgpu = chip_amdgpu.or_else(|| {
                        temperature_input(&hwmon, "edge")
                            .or_else(|| Some(hwmon.join("temp1_input")).filter(|p| p.exists()))
                    });
                }
                "k10temp" => {
                    chip_k10temp = chip_k10temp.or_else(|| {
                        temperature_input(&hwmon, "Tctl")
                            .or_else(|| temperature_input(&hwmon, "Tdie"))
                            .or_else(|| Some(hwmon.join("temp1_input")).filter(|p| p.exists()))
                    });
                }
                "coretemp" => {
                    chip_coretemp = chip_coretemp.or_else(|| {
                        temperature_input(&hwmon, "Package id 0")
                            .or_else(|| Some(hwmon.join("temp1_input")).filter(|p| p.exists()))
                    });
                }
                "acpitz" => {
                    let p = hwmon.join("temp1_input");
                    if p.is_file() {
                        chip_acpitz.get_or_insert(p);
                    }
                }
                "ath11k_hwmon" => {
                    let p = hwmon.join("temp1_input");
                    if p.is_file() {
                        sensors.inputs[2].get_or_insert(p);
                    }
                }
                _ if ["iwlwifi", "mt79", "rtw88", "rtw89"].iter().any(|p| trimmed.starts_with(p)) => {
                    wireless_fallback = wireless_fallback
                        .or_else(|| Some(hwmon.join("temp1_input")).filter(|p| p.is_file()));
                }
                "nvme" => {
                    if let Some(p) = temperature_input(&hwmon, "Composite")
                        .or_else(|| Some(hwmon.join("temp1_input")).filter(|p| p.is_file()))
                    {
                        sensors.inputs[3].get_or_insert(p);
                    }
                }
                _ => (),
            }
            if !matches!(
                trimmed,
                "steamdeck_hwmon" | "jupiter" | "asus" | "asus-nb-wmi" | "asus_custom_fan_curve" | "msi_ec" | "msi-ec" | "msi_wmi_platform"
            ) {
                for attr in ["fan1_input", "fan2_input"] {
                    let path = hwmon.join(attr);
                    if path.exists() {
                        generic_fans.push(path);
                    }
                }
            }
        }
        sensors.inputs[0] = sensors.inputs[0].take().or(chip_amdgpu)
            .or(chip_k10temp)
            .or(chip_coretemp)
            .or(chip_acpitz);
        sensors.inputs[2] = sensors.inputs[2].take().or(wireless_fallback);
        if sensors.fans.is_empty() {
            if !asus_fans.is_empty() {
                sensors.fans = asus_fans.into_iter().map(|(_, path)| path).collect();
            } else if !msi_fans.is_empty() {
                sensors.fans = msi_fans;
            } else {
                sensors.fans = generic_fans;
            }
        }
        sensors.input_chips = std::array::from_fn(|idx| {
            sensors.inputs[idx]
                .as_deref()
                .and_then(read_hwmon_chip_identity)
        });
        sensors.fan_chips = sensors
            .fans
            .iter()
            .map(|p| read_hwmon_chip_identity(p).unwrap_or_default())
            .collect();
        sensors
    }

    pub fn has_drifted(&self) -> bool {
        if let Some(sys) = &self.sys_root
            && snapshot_thermal_hwmon_signature(sys) != self.hwmon_signature
        {
            return true;
        }
        for (slot, expected_chip) in self.inputs.iter().zip(self.input_chips.iter()) {
            if let Some(path) = slot {
                if !path.exists()
                    || read_hwmon_chip_identity(path).as_deref() != expected_chip.as_deref()
                {
                    return true;
                }
            }
        }
        for (path, expected_chip) in self.fans.iter().zip(self.fan_chips.iter()) {
            if !path.exists()
                || read_hwmon_chip_identity(path).as_deref() != Some(expected_chip.as_str())
            {
                return true;
            }
        }
        false
    }

    fn read_slot(&self, index: usize) -> Option<i64> {
        let value = util::read_int(self.inputs[index].as_ref()?).ok()?;
        // NVMe uses zero for an unavailable temperature sensor.
        ((-1000..=150000).contains(&value) && (index != 3 || value != 0)).then_some(value)
    }

    pub fn temperatures(&self) -> Temperatures {
        std::array::from_fn(|index| self.read_slot(index))
    }

    pub fn reset_cache(&mut self) {
        self.slow_cache = Default::default();
    }

    pub fn refresh_from(&mut self, sys: &Path) {
        let mut discovered = Self::discover(sys);
        for (cache_idx, slot_idx) in [(0, 2), (1, 3)] {
            if self.inputs[slot_idx] == discovered.inputs[slot_idx]
                && self.input_chips[slot_idx] == discovered.input_chips[slot_idx]
            {
                discovered.slow_cache[cache_idx] = self.slow_cache[cache_idx].clone();
            }
        }
        *self = discovered;
    }

    fn sample_slow_slot(
        &mut self,
        slot_index: usize,
        cache_index: usize,
        monotonic: f64,
        high_freq: bool,
    ) -> Option<i64> {
        if !monotonic.is_finite() {
            return self.read_slot(slot_index);
        }
        let interval = if high_freq {
            SLOW_POLL_HIGH_FREQ_S
        } else {
            SLOW_POLL_LOW_FREQ_S
        };
        if self.slow_cache[cache_index]
            .last_attempt_monotonic
            .is_some_and(|last| monotonic < last)
            || self.slow_cache[cache_index]
                .last_success_monotonic
                .is_some_and(|last| monotonic < last)
        {
            self.slow_cache[cache_index] = SlowThermalCache::default();
        }
        let should_attempt = self.slow_cache[cache_index]
            .last_attempt_monotonic
            .is_none_or(|last| monotonic - last >= interval);
        if should_attempt {
            self.slow_cache[cache_index].last_attempt_monotonic = Some(monotonic);
            if let Some(value) = self.read_slot(slot_index) {
                self.slow_cache[cache_index].value = Some(value);
                self.slow_cache[cache_index].last_success_monotonic = Some(monotonic);
                return Some(value);
            }
        }
        let fresh = self.slow_cache[cache_index]
            .last_success_monotonic
            .is_some_and(|last| monotonic - last <= SLOW_POLL_TTL_S);
        if fresh {
            self.slow_cache[cache_index].value
        } else {
            self.slow_cache[cache_index].value = None;
            self.slow_cache[cache_index].last_success_monotonic = None;
            None
        }
    }

    pub fn sample_temperatures(&mut self, monotonic: f64, high_freq: bool) -> Temperatures {
        if self.has_drifted()
            && let Some(sys) = self.sys_root.clone()
        {
            self.refresh_from(&sys);
        }
        [
            self.read_slot(0),
            self.read_slot(1),
            self.sample_slow_slot(2, 0, monotonic, high_freq),
            self.sample_slow_slot(3, 1, monotonic, high_freq),
        ]
    }

    pub fn selected_sources(&self) -> Value {
        let describe = |path: &Option<PathBuf>| -> Value {
            let Some(p) = path else { return Value::Null; };
            let attr = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
            let chip = p
                .parent()
                .and_then(|dir| fs::read_to_string(dir.join("name")).ok())
                .map(|s| s.trim().to_string());
            json!({"chip": chip, "attr": attr})
        };
        let mut temps = serde_json::Map::new();
        for ((key, _), slot) in TEMPERATURE_FIELDS.into_iter().zip(self.inputs.iter()) {
            temps.insert(key.to_string(), describe(slot));
        }
        let fans: Vec<Value> = self.fans.iter().map(|p| describe(&Some(p.clone()))).collect();
        json!({
            "fan": describe(&self.fans.first().cloned()),
            "fans": fans,
            "temperatures": temps,
        })
    }

    pub fn snapshot(&self) -> Value {
        let fan_rpms: Vec<i64> = self
            .fans
            .iter()
            .filter_map(|path| util::read_int(path).ok())
            .filter(|v| (0..=20000).contains(v))
            .collect();
        let rpm = fan_rpms.iter().copied().max();
        let mut result = json!({ "fan_rpm": rpm });
        if fan_rpms.len() >= 2 {
            result["fan_rpms"] = json!(fan_rpms);
        }
        for ((key, _), value) in TEMPERATURE_FIELDS.into_iter().zip(self.temperatures()) {
            result[key] = json!(value.map(|v| v as f64 / 1000.0));
        }
        result
    }
}
pub type BusQuery<'a> = dyn FnMut(&[String]) -> Result<String> + 'a;
fn properties(query: &mut BusQuery<'_>, path: &str, properties: &[(&str, &str)]) -> Result<Value> {
    let mut args = vec![
        "get-property".into(),
        "org.freedesktop.UPower".into(),
        path.into(),
        "org.freedesktop.UPower.Device".into(),
    ];
    args.extend(properties.iter().map(|(name, _)| name.to_string()));
    let output = query(&args)?;
    let lines: Vec<_> = output.lines().collect();
    if lines.len() != properties.len() {
        return error("UPower property response is incomplete");
    }
    let mut result = serde_json::Map::new();
    for ((name, signature), line) in properties.iter().zip(lines) {
        let fields = system::words(line)?;
        if fields.len() != 2 || fields[0] != *signature {
            return error(format!("Invalid UPower property: {name}"));
        }
        let value = match *signature {
            "s" => json!(fields[1]),
            "d" => {
                let value = fields[1].parse::<f64>().map_err(|e| Error(e.to_string()))?;
                if !value.is_finite() {
                    return error(format!("Non-finite UPower property: {name}"));
                }
                json!(value)
            }
            _ => json!(fields[1].parse::<i64>().map_err(|e| Error(e.to_string()))?),
        };
        result.insert((*name).into(), value);
    }
    Ok(Value::Object(result))
}
fn attribute_text(path: Option<&Path>, field: &str, errors: &mut Value) -> Option<String> {
    match path.map(fs::read_to_string)? {
        Ok(s) => {
            let s = s.trim();
            (!s.is_empty()).then(|| s.into())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => {
            errors[field] = json!(e.to_string());
            None
        }
    }
}
fn numeric(
    path: Option<&Path>,
    field: &str,
    positive: bool,
    scale: f64,
    errors: &mut Value,
) -> Option<f64> {
    let value = attribute_text(path, field, errors)?;
    match value.parse::<i64>() {
        Ok(n) if n >= 0 && (!positive || n != 0) => Some(n as f64 / scale),
        Ok(_) => None,
        Err(_) => {
            errors[field] = json!("Invalid numeric battery value");
            None
        }
    }
}
fn probe_online_usb_supply_pd(sys_root: &Path) -> (Option<&'static str>, Option<f64>, Option<f64>) {
    for psy in util::children(sys_root.join("class/power_supply")) {
        let online = fs::read_to_string(psy.join("online"))
            .ok()
            .is_some_and(|s| s.trim() == "1");
        if !online {
            continue;
        }
        let psy_type = fs::read_to_string(psy.join("type")).unwrap_or_default();
        if !psy_type.trim().to_ascii_uppercase().starts_with("USB") {
            continue;
        }
        let proto = fs::read_to_string(psy.join("usb_type"))
            .ok()
            .and_then(|s| crate::device_registry::parse_active_usb_type_protocol(&s))
            .map(|p| match p {
                "pd_pps" => "PD PPS",
                "pd" => "PD",
                "dcp" => "DCP",
                "cdp" => "CDP",
                "sdp" => "SDP",
                _ => "USB-C",
            });
        let read_pos_uv_ua = |attr: &str| -> Option<f64> {
            fs::read_to_string(psy.join(attr))
                .ok()
                .and_then(|s| s.trim().parse::<i64>().ok())
                .filter(|&n| n > 0)
                .map(|n| n as f64 / 1_000_000.0)
        };
        let v = read_pos_uv_ua("voltage_now");
        let a = read_pos_uv_ua("current_now");
        if proto.is_some() || v.is_some() || a.is_some() {
            return (proto, v, a);
        }
    }
    (None, None, None)
}

pub struct PowerInfo {
    device: Option<String>,
    upower: Value,
    upower_error: Option<String>,
    next_upower: f64,
    state: Option<(Option<String>, String, String)>,
    pd_voltage: Option<PathBuf>,
    pd_current: Option<PathBuf>,
    pd_chip: Option<String>,
    pd_hwmon_signature: Vec<PdHwmonNodeSig>,
    next_pd: f64,
    prev_clock: Option<ClockReading>,
    pub closed: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct PdHwmonNodeSig {
    path: PathBuf,
    chip_identity: Option<String>,
    channels: Vec<(String, String, bool)>,
}

fn pd_input_is_usable(path: &Path) -> bool {
    path.is_file()
        && fs::read_to_string(path)
            .ok()
            .is_some_and(|s| s.trim().parse::<i64>().is_ok())
}

fn snapshot_pd_hwmon_signature(sys: &Path) -> Vec<PdHwmonNodeSig> {
    util::children(sys.join("class/hwmon"))
        .into_iter()
        .map(|hwmon| {
            let chip_identity = read_hwmon_chip_identity(&hwmon.join("name"))
                .or_else(|| fs::read_to_string(hwmon.join("name")).ok().map(|s| s.trim().to_string()));
            let mut channels = Vec::new();
            for label in util::children(&hwmon) {
                let Some(fname) = label.file_name().and_then(|n| n.to_str()) else {
                    continue;
                };
                if !fname.ends_with("_label")
                    || !(fname.starts_with("in") || fname.starts_with("curr"))
                {
                    continue;
                }
                let text = fs::read_to_string(&label)
                    .ok()
                    .map(|s| s.trim().to_string())
                    .unwrap_or_default();
                let stem = fname.trim_end_matches("_label");
                let has_input = pd_input_is_usable(&hwmon.join(format!("{stem}_input")));
                channels.push((fname.to_string(), text, has_input));
            }
            PdHwmonNodeSig {
                path: hwmon,
                chip_identity,
                channels,
            }
        })
        .collect()
}

impl Default for PowerInfo {
    fn default() -> Self {
        Self {
            device: None,
            upower: json!({}),
            upower_error: None,
            next_upower: 0.0,
            state: None,
            pd_voltage: None,
            pd_current: None,
            pd_chip: None,
            pd_hwmon_signature: Vec::new(),
            next_pd: f64::NEG_INFINITY,
            prev_clock: None,
            closed: false,
        }
    }
}
impl PowerInfo {
    fn refresh_upower(&mut self, battery_name: &str, query: &mut BusQuery<'_>) -> Result<()> {
        if self.device.is_none() {
            let output = query(&[
                "call".into(),
                "org.freedesktop.UPower".into(),
                "/org/freedesktop/UPower".into(),
                "org.freedesktop.UPower".into(),
                "EnumerateDevices".into(),
            ])?;
            let fields = system::words(&output)?;
            if fields.len() < 2
                || fields[0] != "ao"
                || fields[1].parse::<usize>().ok() != Some(fields.len() - 2)
                || fields.len() > 66
            {
                return error("Invalid UPower device list");
            }
            for path in &fields[2..] {
                let identity = properties(query, path, &[("NativePath", "s"), ("Type", "u")])?;
                if num(&identity["Type"]) == Some(2.0)
                    && Path::new(text(&identity["NativePath"]))
                        .file_name()
                        .is_some_and(|n| n == battery_name)
                {
                    self.device = Some(path.clone());
                    break;
                }
            }
            if self.device.is_none() {
                return error("UPower did not expose the current battery");
            }
        }
        let values = properties(query, self.device.as_deref().unwrap(), &PROPERTIES)?;
        if !Path::new(text(&values["NativePath"]))
            .file_name()
            .is_some_and(|n| n == battery_name)
        {
            return error("UPower battery identity changed");
        }
        self.upower = values;
        self.upower_error = None;
        Ok(())
    }
    fn pd_channel_label_matches(input_path: &Path, expected: &str) -> bool {
        let Some(fname) = input_path.file_name().and_then(|n| n.to_str()) else {
            return false;
        };
        let Some(stem) = fname.strip_suffix("_input") else {
            return false;
        };
        let label_path = input_path.with_file_name(format!("{stem}_label"));
        fs::read_to_string(label_path)
            .ok()
            .is_some_and(|s| s.trim() == expected)
    }
    fn pd_has_drifted(&self, sys: &Path) -> bool {
        if snapshot_pd_hwmon_signature(sys) != self.pd_hwmon_signature {
            return true;
        }
        match (&self.pd_voltage, &self.pd_current) {
            (Some(v), Some(c)) => {
                !pd_input_is_usable(v)
                    || !pd_input_is_usable(c)
                    || read_hwmon_chip_identity(v).as_deref() != self.pd_chip.as_deref()
                    || read_hwmon_chip_identity(c).as_deref() != self.pd_chip.as_deref()
                    || !Self::pd_channel_label_matches(v, "PD Contract Voltage")
                    || !Self::pd_channel_label_matches(c, "PD Contract Current")
            }
            (None, None) => false,
            _ => true,
        }
    }
    fn discover_pd(&mut self, sys: &Path, monotonic: f64) {
        self.pd_voltage = None;
        self.pd_current = None;
        self.pd_chip = None;
        self.pd_hwmon_signature = snapshot_pd_hwmon_signature(sys);
        let hwmons = util::children(sys.join("class/hwmon"));
        for hwmon in hwmons {
            let (mut voltage, mut current) = (None, None);
            for label in util::children(&hwmon) {
                let name = label.file_name().unwrap_or_default().to_string_lossy();
                if !name.ends_with("_label")
                    || !(name.starts_with("in") || name.starts_with("curr"))
                {
                    continue;
                }
                if let Ok(value) = fs::read_to_string(&label) {
                    let source =
                        label.with_file_name(format!("{}_input", name.trim_end_matches("_label")));
                    match value.trim() {
                        "PD Contract Voltage" if voltage.is_none() && pd_input_is_usable(&source) => {
                            voltage = Some(source);
                        }
                        "PD Contract Current" if current.is_none() && pd_input_is_usable(&source) => {
                            current = Some(source);
                        }
                        _ => (),
                    }
                }
            }
            if voltage.is_some() && current.is_some() {
                self.pd_chip = voltage.as_deref().and_then(read_hwmon_chip_identity);
                self.pd_voltage = voltage;
                self.pd_current = current;
                break;
            }
        }
        self.next_pd = monotonic + 30.0;
    }
    pub fn read(
        &mut self,
        telemetry: &mut Telemetry,
        clock: ClockReading,
        refresh: bool,
        query: &mut BusQuery<'_>,
    ) -> Result<Value> {
        if self.closed {
            return error("Power information is stopping");
        }
        let current = telemetry.read_battery(clock, true);
        let mut errors = current["errors"].clone();
        if errors["system_w"] == "not_confirmed_battery_discharge" {
            errors.as_object_mut().unwrap().remove("system_w");
        }
        let battery = if telemetry.batteries.len() == 1 {
            Some(telemetry.batteries[0].clone())
        } else {
            None
        };
        let signature = (
            battery
                .as_ref()
                .and_then(|b| b.file_name())
                .map(|n| n.to_string_lossy().into_owned()),
            text(&current["supply"]).to_string(),
            text(&current["battery_state"]).to_string(),
        );
        let clock_jumped = self.prev_clock.is_some_and(|prev| {
            clock.monotonic < prev.monotonic
                || clock.boottime < prev.boottime
                || (clock.boottime - prev.boottime) - (clock.monotonic - prev.monotonic) > 0.5
        });
        self.prev_clock = Some(clock);
        if self.state.as_ref() != Some(&signature) || clock_jumped {
            if self.state.as_ref().is_some_and(|s| s.0 != signature.0) || clock_jumped {
                self.device = None;
            }
            self.state = Some(signature.clone());
            self.next_upower = f64::NEG_INFINITY;
            self.next_pd = f64::NEG_INFINITY;
        }
        if clock.monotonic >= self.next_upower {
            self.next_upower = clock.monotonic + 30.0;
            let result = match &signature.0 {
                Some(name) => self.refresh_upower(name, query),
                None => error("Battery is missing or ambiguous"),
            };
            if let Err(e) = result {
                self.upower = json!({});
                self.device = None;
                self.upower_error = Some(e.to_string());
            }
        }
        let attribute = |name: &str| battery.as_ref().map(|b| b.join(name));
        let charge_now = numeric(
            attribute("charge_now").as_deref(),
            "charge_now_mah",
            false,
            1000.0,
            &mut errors,
        );
        let charge_full = numeric(
            attribute("charge_full").as_deref(),
            "charge_full_mah",
            true,
            1000.0,
            &mut errors,
        );
        let charge_design = numeric(
            attribute("charge_full_design").as_deref(),
            "charge_design_mah",
            true,
            1000.0,
            &mut errors,
        );
        let design_voltage = numeric(
            attribute("voltage_min_design").as_deref(),
            "design_voltage_v",
            true,
            1e6,
            &mut errors,
        );
        let mut energy_sources = Vec::new();
        let mut energy = |name: &str, charge: Option<f64>| {
            let reported = numeric(
                attribute(name).as_deref(),
                name,
                name != "energy_now",
                1e6,
                &mut errors,
            );
            if let Some(value) = reported {
                energy_sources.push("reported");
                Some(value)
            } else if let Some((charge, voltage)) = charge.zip(design_voltage) {
                energy_sources.push("design_voltage");
                Some(charge * voltage / 1000.0)
            } else {
                None
            }
        };
        let energy_now = energy("energy_now", charge_now);
        let energy_full = energy("energy_full", charge_full);
        let energy_design = energy("energy_full_design", charge_design);
        let pd_missing = self.pd_voltage.is_none() || self.pd_current.is_none();
        let must_rediscover_pd = self.next_pd == f64::NEG_INFINITY
            || self.pd_has_drifted(&telemetry.sys_root)
            || ((refresh || pd_missing) && clock.monotonic >= self.next_pd);
        if must_rediscover_pd {
            self.discover_pd(&telemetry.sys_root, clock.monotonic);
        }
        let external = current["supply"] == "external";
        let (ucsi_proto, ucsi_v, ucsi_a) = if external {
            probe_online_usb_supply_pd(&telemetry.sys_root)
        } else {
            (None, None, None)
        };
        let pd_voltage = if external {
            numeric(
                self.pd_voltage.as_deref(),
                "pd_voltage_v",
                true,
                1000.0,
                &mut errors,
            )
            .or(ucsi_v)
        } else {
            None
        };
        let pd_current = if external {
            numeric(
                self.pd_current.as_deref(),
                "pd_current_a",
                true,
                1000.0,
                &mut errors,
            )
            .or(ucsi_a)
        } else {
            None
        };
        let pd_protocol = if external { ucsi_proto } else { None };
        let fresh = num(&self.upower["UpdateTime"])
            .is_some_and(|t| (0.0..=90.0).contains(&(clock.timestamp - t)));
        let cycles = if fresh {
            num(&self.upower["ChargeCycles"])
                .filter(|c| *c >= 0.0)
                .map(|c| c as i64)
        } else {
            None
        };
        let raw_cycles = numeric(
            attribute("cycle_count").as_deref(),
            "cycle_count",
            true,
            1.0,
            &mut errors,
        )
        .map(|c| c as i64);
        let capacity = if fresh {
            num(&self.upower["Capacity"]).filter(|v| *v > 0.0 && *v <= 100.0)
        } else {
            None
        };
        let ratio = capacity_ratio(charge_full, charge_design, energy_full, energy_design);
        let basis =
            if energy_sources.contains(&"reported") && energy_sources.contains(&"design_voltage") {
                Some("mixed")
            } else {
                energy_sources.first().copied()
            };
        let model = attribute_text(attribute("model_name").as_deref(), "model", &mut errors);
        let manufacturer = attribute_text(
            attribute("manufacturer").as_deref(),
            "manufacturer",
            &mut errors,
        );
        let technology = attribute_text(
            attribute("technology").as_deref(),
            "technology",
            &mut errors,
        );
        let dev_spec = crate::device_registry::resolve_device_spec(&telemetry.sys_root);
        let pack_layout = match dev_spec.battery_pack {
            crate::device_registry::BatteryPackLayout::DeckLShaped2S1P => "deck_l_2s1p",
            crate::device_registry::BatteryPackLayout::RectangularAutoSeries => "rect_pack",
        };
        let series_cells = crate::device_registry::infer_battery_series_cells(
            dev_spec.battery_pack,
            design_voltage,
            current["voltage_v"].as_f64(),
        );
        let charge_limit_supported = crate::device_registry::has_hardware_charge_limit_node(
            &telemetry.sys_root,
            dev_spec.charge_limit,
        );
        Ok(
            json!({"timestamp":current["timestamp"],"battery":{"model":model,"manufacturer":manufacturer,"technology":technology,"board_model":dev_spec.canonical_board_model,"supply":current["supply"],"state":current["battery_state"],"percent":current["battery_percent"],"voltage_v":current["voltage_v"],"current_a":current["current_a"],"net_w":current["battery_w"],"system_w":current["system_w"],"charge_now_mah":charge_now,"charge_full_mah":charge_full,"charge_design_mah":charge_design,"energy_now_wh":energy_now,"energy_full_wh":energy_full,"energy_design_wh":energy_design,"energy_basis":basis,"capacity_ratio_percent":ratio,"system_capacity_percent":capacity,"cycle_count":cycles.or(raw_cycles),"pack_layout":pack_layout,"series_cells":series_cells,"charge_limit_supported":charge_limit_supported,"sailing_supported":dev_spec.supports_deck_sailing()},"adapter":if let Some(proto) = pd_protocol { json!({"protocol":proto,"voltage_v":pd_voltage,"current_a":pd_current,"limit_w":pd_voltage.zip(pd_current).map(|(v,i)|v*i)}) } else { json!({"voltage_v":pd_voltage,"current_a":pd_current,"limit_w":pd_voltage.zip(pd_current).map(|(v,i)|v*i)}) },"estimate":charge_estimate(&current,&self.upower,clock.timestamp,self.upower_error.as_deref()),"thermals":telemetry.thermal.snapshot(),"errors":errors}),
        )
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn estimate_requires_recent_matching_charge_state() {
        let current = json!({"supply":"external","battery_state":"Charging"});
        let upower = json!({"UpdateTime":100,"State":1,"TimeToFull":1800});
        assert_eq!(
            charge_estimate(&current, &upower, 110.0, None)["seconds"],
            1800
        );
        assert_eq!(
            charge_estimate(&current, &upower, 191.0, None)["status"],
            "stale"
        );
        assert_eq!(
            charge_estimate(&current, &upower, 99.0, None)["status"],
            "stale"
        );
        assert_eq!(
            charge_estimate(&current, &upower, 110.0, Some("offline"))["status"],
            "unknown"
        );
    }

    fn temp_sys(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "pt-pi-{tag}-{}-{}",
            std::process::id(),
            util::now().to_bits()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_rel(base: &Path, rel: &str, content: &str) {
        let p = base.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, content).unwrap();
    }

    #[test]
    fn chip_temp_priority_and_wireless_fan_fallbacks() {
        let sys = temp_sys("prio");
        for (rel, v) in [
            ("class/hwmon/hwmon0/name", "acpitz"),
            ("class/hwmon/hwmon0/temp1_input", "40000"),
            ("class/hwmon/hwmon1/name", "coretemp"),
            ("class/hwmon/hwmon1/temp1_label", "Package id 0"),
            ("class/hwmon/hwmon1/temp1_input", "50000"),
            ("class/hwmon/hwmon2/name", "k10temp"),
            ("class/hwmon/hwmon2/temp1_label", "Tctl"),
            ("class/hwmon/hwmon2/temp1_input", "60000"),
            ("class/hwmon/hwmon2/temp2_label", "Tdie"),
            ("class/hwmon/hwmon2/temp2_input", "59000"),
            ("class/hwmon/hwmon3/name", "amdgpu"),
            ("class/hwmon/hwmon3/temp1_label", "edge"),
            ("class/hwmon/hwmon3/temp1_input", "70000"),
            ("class/hwmon/hwmon4/name", "iwlwifi_1"),
            ("class/hwmon/hwmon4/temp1_input", "44000"),
            ("class/hwmon/hwmon5/name", "msi_ec"),
            ("class/hwmon/hwmon5/fan1_input", "2900"),
            ("class/hwmon/hwmon5/fan2_input", "3500"),
        ] {
            write_rel(&sys, rel, v);
        }
        let s = ThermalSensors::discover(&sys);
        assert_eq!(s.temperatures()[0], Some(70_000));
        assert_eq!(s.temperatures()[2], Some(44_000));
        assert_eq!(s.snapshot()["fan_rpm"], 3500);
        assert_eq!(s.snapshot()["fan_rpms"], json!([2900, 3500]));

        fs::remove_dir_all(sys.join("class/hwmon/hwmon3")).unwrap();
        assert_eq!(ThermalSensors::discover(&sys).temperatures()[0], Some(60_000));

        fs::remove_file(sys.join("class/hwmon/hwmon2/temp1_label")).unwrap();
        assert_eq!(ThermalSensors::discover(&sys).temperatures()[0], Some(59_000));

        fs::remove_dir_all(sys.join("class/hwmon/hwmon2")).unwrap();
        assert_eq!(ThermalSensors::discover(&sys).temperatures()[0], Some(50_000));

        fs::remove_dir_all(sys.join("class/hwmon/hwmon1")).unwrap();
        assert_eq!(ThermalSensors::discover(&sys).temperatures()[0], Some(40_000));

        let _ = fs::remove_dir_all(&sys);
    }

    #[test]
    fn sample_temperatures_caches_slow_sensors_with_ttl_and_rollback() {
        let sys = temp_sys("cache");
        for (rel, v) in [
            ("class/hwmon/hwmon1/name", "amdgpu"),
            ("class/hwmon/hwmon1/temp1_label", "edge"),
            ("class/hwmon/hwmon1/temp1_input", "60000"),
            ("class/hwmon/hwmon2/name", "steamdeck_hwmon"),
            ("class/hwmon/hwmon2/temp2_label", "Battery Temp"),
            ("class/hwmon/hwmon2/temp2_input", "30000"),
            ("class/hwmon/hwmon3/name", "ath11k_hwmon"),
            ("class/hwmon/hwmon3/temp1_input", "50000"),
            ("class/hwmon/hwmon4/name", "nvme"),
            ("class/hwmon/hwmon4/temp1_label", "Composite"),
            ("class/hwmon/hwmon4/temp1_input", "40000"),
        ] {
            write_rel(&sys, rel, v);
        }
        let mut s = ThermalSensors::discover(&sys);
        assert_eq!(
            s.sample_temperatures(100.0, false),
            [Some(60_000), Some(30_000), Some(50_000), Some(40_000)]
        );
        write_rel(&sys, "class/hwmon/hwmon1/temp1_input", "65000");
        write_rel(&sys, "class/hwmon/hwmon2/temp2_input", "31000");
        write_rel(&sys, "class/hwmon/hwmon3/temp1_input", "55000");
        write_rel(&sys, "class/hwmon/hwmon4/temp1_input", "45000");
        // Low-freq (60s): 30s elapsed -> chip/battery live, Wi-Fi/NVMe cached
        assert_eq!(
            s.sample_temperatures(130.0, false),
            [Some(65_000), Some(31_000), Some(50_000), Some(40_000)]
        );
        // Low-freq (60s): 60s elapsed -> refreshes
        assert_eq!(
            s.sample_temperatures(160.0, false),
            [Some(65_000), Some(31_000), Some(55_000), Some(45_000)]
        );
        // High-freq (10s): 5s cached, 10s refreshes
        write_rel(&sys, "class/hwmon/hwmon3/temp1_input", "56000");
        write_rel(&sys, "class/hwmon/hwmon4/temp1_input", "46000");
        assert_eq!(
            s.sample_temperatures(165.0, true),
            [Some(65_000), Some(31_000), Some(55_000), Some(45_000)]
        );
        assert_eq!(
            s.sample_temperatures(170.0, true),
            [Some(65_000), Some(31_000), Some(56_000), Some(46_000)]
        );
        // Failure within 90s TTL preserves cached value, past 90s TTL returns None
        write_rel(&sys, "class/hwmon/hwmon3/temp1_input", "invalid");
        write_rel(&sys, "class/hwmon/hwmon4/temp1_input", "0");
        assert_eq!(
            s.sample_temperatures(230.0, false),
            [Some(65_000), Some(31_000), Some(56_000), Some(46_000)]
        );
        assert_eq!(
            s.sample_temperatures(260.1, false),
            [Some(65_000), Some(31_000), None, None]
        );
        // Monotonic rollback resets cache and reads immediately
        write_rel(&sys, "class/hwmon/hwmon3/temp1_input", "52000");
        write_rel(&sys, "class/hwmon/hwmon4/temp1_input", "42000");
        assert_eq!(
            s.sample_temperatures(300.0, false),
            [Some(65_000), Some(31_000), Some(52_000), Some(42_000)]
        );
        write_rel(&sys, "class/hwmon/hwmon3/temp1_input", "58000");
        write_rel(&sys, "class/hwmon/hwmon4/temp1_input", "48000");
        assert_eq!(
            s.sample_temperatures(250.0, false),
            [Some(65_000), Some(31_000), Some(58_000), Some(48_000)]
        );
        let _ = fs::remove_dir_all(&sys);
    }

    #[test]
    fn discovers_legacy_jupiter_hwmon_and_k10temp_wireless_fallbacks() {
        let dir = std::env::temp_dir().join(format!(
            "pt-pi-jupiter-{}-{}",
            std::process::id(),
            util::now().to_bits()
        ));
        let _ = fs::remove_dir_all(&dir);
        for (rel, val) in [
            ("class/hwmon/hwmon0/name", "jupiter"),
            ("class/hwmon/hwmon0/temp1_label", "Battery Temp"),
            ("class/hwmon/hwmon0/temp1_input", "31000"),
            ("class/hwmon/hwmon0/fan1_input", "2650"),
            ("class/hwmon/hwmon0/fan1_target", "0"),
            ("class/hwmon/hwmon0/fan1_fault", "0"),
            ("class/hwmon/hwmon0/max_battery_charge_level", "80"),
            ("class/hwmon/hwmon1/name", "k10temp"),
            ("class/hwmon/hwmon1/temp1_label", "Tctl"),
            ("class/hwmon/hwmon1/temp1_input", "58500"),
            ("class/hwmon/hwmon2/name", "rtw88_8822ce"),
            ("class/hwmon/hwmon2/temp1_input", "46000"),
        ] {
            let p = dir.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, format!("{val}\n")).unwrap();
        }
        let sensors = ThermalSensors::discover(&dir);
        let snap = sensors.snapshot();
        assert_eq!(snap["chip_c"], 58.5);
        assert_eq!(snap["battery_c"], 31.0);
        assert_eq!(snap["wireless_c"], 46.0);
        assert_eq!(snap["fan_rpm"], 2650);
        assert!(crate::util::deck_hwmon(&dir).is_ok());
        assert!(crate::fan::FanHardware::new(&dir).is_ok());
        // Cover Tdie & unlabeled temp1_input fallbacks on k10temp and amdgpu
        fs::write(dir.join("class/hwmon/hwmon1/temp1_label"), "Tdie\n").unwrap();
        assert_eq!(ThermalSensors::discover(&dir).snapshot()["chip_c"], 58.5);
        fs::remove_file(dir.join("class/hwmon/hwmon1/temp1_label")).unwrap();
        assert_eq!(ThermalSensors::discover(&dir).snapshot()["chip_c"], 58.5);
        fs::write(dir.join("class/hwmon/hwmon1/name"), "amdgpu\n").unwrap();
        assert_eq!(ThermalSensors::discover(&dir).snapshot()["chip_c"], 58.5);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn refresh_false_rediscovers_drifted_pd_sensor_and_telemetry_detects_added_removed_replaced_supplies() {
        let sys = temp_sys("pd-drift-and-supplies");
        // Initial Steam Deck Galileo setup: steamdeck_hwmon at hwmon0 (15.0 V * 3.0 A = 45.0 W)
        for (rel, val) in [
            ("class/dmi/id/board_name", "Galileo"),
            ("class/power_supply/BAT1/type", "Battery"),
            ("class/power_supply/BAT1/status", "Charging"),
            ("class/power_supply/BAT1/capacity", "80"),
            ("class/power_supply/BAT1/voltage_now", "8400000"),
            ("class/power_supply/BAT1/current_now", "2000000"),
            ("class/power_supply/ACAD/type", "Mains"),
            ("class/power_supply/ACAD/online", "1"),
            ("class/hwmon/hwmon0/name", "steamdeck_hwmon"),
            ("class/hwmon/hwmon0/in0_label", "PD Contract Voltage"),
            ("class/hwmon/hwmon0/in0_input", "15000"),
            ("class/hwmon/hwmon0/curr1_label", "PD Contract Current"),
            ("class/hwmon/hwmon0/curr1_input", "3000"),
        ] {
            write_rel(&sys, rel, val);
        }

        let mut telem = Telemetry::new(&sys);
        let mut pinfo = PowerInfo::default();
        let mut no_upower = |_: &[String]| error("UPower unavailable");
        let clk0 = ClockReading {
            timestamp: 1_798_200_000.0,
            monotonic: 100.0,
            boottime: 100.0,
        };
        // Even initial call with refresh=false must discover valid PD 15.0V / 3.0A / 45.0W
        let info0 = pinfo.read(&mut telem, clk0, false, &mut no_upower).unwrap();
        assert_eq!(info0["adapter"]["voltage_v"], 15.0);
        assert_eq!(info0["adapter"]["current_a"], 3.0);
        assert_eq!(info0["adapter"]["limit_w"], 45.0);

        // Move steamdeck_hwmon from hwmon0 -> hwmon4 AND occupy hwmon0 with another chip
        // exposing same-named attributes (0.9 V * 1.2 A = 1.08 W), then test runtime drift (no suspend!) with refresh=false!
        fs::rename(sys.join("class/hwmon/hwmon0"), sys.join("class/hwmon/hwmon4")).unwrap();
        for (rel, val) in [
            ("class/hwmon/hwmon0/name", "soc_vr_telemetry"),
            ("class/hwmon/hwmon0/in0_label", "VDDCR_SOC"),
            ("class/hwmon/hwmon0/in0_input", "900"),
            ("class/hwmon/hwmon0/curr1_label", "IDDCR_SOC"),
            ("class/hwmon/hwmon0/curr1_input", "1200"),
        ] {
            write_rel(&sys, rel, val);
        }
        let clk_drift = ClockReading {
            timestamp: 1_798_200_003.0,
            monotonic: 103.0, // inside 30s window, no suspend jump
            boottime: 103.0,
        };
        let info_drift = pinfo.read(&mut telem, clk_drift, false, &mut no_upower).unwrap();
        assert_eq!(info_drift["adapter"]["voltage_v"], 15.0, "refresh=false must not read imposter 0.9V");
        assert_eq!(info_drift["adapter"]["current_a"], 3.0, "refresh=false must not read imposter 1.2A");
        assert_eq!(info_drift["adapter"]["limit_w"], 45.0, "refresh=false must not read imposter 1.08W");

        // Now move steamdeck_hwmon again hwmon4 -> hwmon6, occupy hwmon4 with another imposter chip,
        // AND simulate S3 suspend/resume (boottime +1800s vs monotonic +2s) -> first resume frame with refresh=false!
        fs::rename(sys.join("class/hwmon/hwmon4"), sys.join("class/hwmon/hwmon6")).unwrap();
        for (rel, val) in [
            ("class/hwmon/hwmon4/name", "k10temp"),
            ("class/hwmon/hwmon4/in0_input", "900"),
            ("class/hwmon/hwmon4/curr1_input", "1200"),
        ] {
            write_rel(&sys, rel, val);
        }
        let clk_resume = ClockReading {
            timestamp: 1_798_201_805.0,
            monotonic: 105.0,
            boottime: 1_905.0,
        };
        let info_resume = pinfo.read(&mut telem, clk_resume, false, &mut no_upower).unwrap();
        assert_eq!(info_resume["adapter"]["voltage_v"], 15.0);
        assert_eq!(info_resume["adapter"]["current_a"], 3.0);
        assert_eq!(info_resume["adapter"]["limit_w"], 45.0);

        // P1-2: Supply node addition, replacement, and deletion inside the <30s discovery cache window!
        // Start offline on ACAD=0 (battery) at 106s
        write_rel(&sys, "class/power_supply/ACAD/online", "0");
        write_rel(&sys, "class/power_supply/BAT1/status", "Discharging");
        let s_bat = telem.read(ClockReading { timestamp: 1_798_201_806.0, monotonic: 106.0, boottime: 1_906.0 });
        assert_eq!(s_bat["supply"], "battery");

        // 1) Addition: old offline ACAD=0 stays intact, NEW online AC_DOCK=1 node is added at 109s (<30s window!)
        write_rel(&sys, "class/power_supply/AC_DOCK/type", "Mains");
        write_rel(&sys, "class/power_supply/AC_DOCK/online", "1");
        write_rel(&sys, "class/power_supply/BAT1/status", "Charging");
        let s_added = telem.read(ClockReading { timestamp: 1_798_201_809.0, monotonic: 109.0, boottime: 1_909.0 });
        assert_eq!(
            s_added["supply"], "external",
            "Newly added online supply node must be discovered on the very first sample even when old offline nodes remain"
        );

        // 2) Replacement: remove AC_DOCK and replace with ADP_USB=1 at 111s (<30s window!)
        fs::remove_dir_all(sys.join("class/power_supply/AC_DOCK")).unwrap();
        write_rel(&sys, "class/power_supply/ADP_USB/type", "USB");
        write_rel(&sys, "class/power_supply/ADP_USB/online", "1");
        let s_replaced = telem.read(ClockReading { timestamp: 1_798_201_811.0, monotonic: 111.0, boottime: 1_911.0 });
        assert_eq!(s_replaced["supply"], "external");

        // 3) Deletion: remove ADP_USB while ACAD remains offline=0 at 113s (<30s window!) -> immediately switches to battery
        fs::remove_dir_all(sys.join("class/power_supply/ADP_USB")).unwrap();
        write_rel(&sys, "class/power_supply/BAT1/status", "Discharging");
        let s_deleted = telem.read(ClockReading { timestamp: 1_798_201_813.0, monotonic: 113.0, boottime: 1_913.0 });
        assert_eq!(s_deleted["supply"], "battery");

        let _ = fs::remove_dir_all(&sys);
    }

    #[test]
    fn pd_rediscovers_same_hwmon_index_after_transient_absence_under_refresh_false() {
        let sys = std::env::temp_dir().join(format!(
            "pt-pd-same-idx-recovery-{}-{}",
            std::process::id(),
            util::now().to_bits()
        ));
        let _ = fs::remove_dir_all(&sys);
        let write_rel = |base: &Path, rel: &str, val: &str| {
            let p = base.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, format!("{val}\n")).unwrap();
        };
        for (rel, val) in [
            ("class/power_supply/ACAD/type", "Mains"),
            ("class/power_supply/ACAD/online", "1"),
            ("class/power_supply/BAT1/type", "Battery"),
            ("class/power_supply/BAT1/status", "Charging"),
            ("class/power_supply/BAT1/capacity", "80"),
            ("class/power_supply/BAT1/voltage_now", "15400000"),
            ("class/power_supply/BAT1/current_now", "1500000"),
            ("class/hwmon/hwmon0/name", "steamdeck_hwmon"),
            ("class/hwmon/hwmon0/in0_label", "PD Contract Voltage"),
            ("class/hwmon/hwmon0/in0_input", "15000"),
            ("class/hwmon/hwmon0/curr1_label", "PD Contract Current"),
            ("class/hwmon/hwmon0/curr1_input", "3000"),
        ] {
            write_rel(&sys, rel, val);
        }
        let mut telem = Telemetry::new(&sys);
        let mut pinfo = PowerInfo::default();
        let mut no_upower = |_args: &[String]| -> Result<String> { error("no upower") };

        // 1. Initial valid PD reading on hwmon0: 15V, 3A, 45W
        let i0 = pinfo
            .read(
                &mut telem,
                ClockReading { timestamp: 1_798_300_000.0, monotonic: 100.0, boottime: 100.0 },
                false,
                &mut no_upower,
            )
            .unwrap();
        assert_eq!(i0["adapter"]["voltage_v"], 15.0);
        assert_eq!(i0["adapter"]["current_a"], 3.0);
        assert_eq!(i0["adapter"]["limit_w"], 45.0);

        // 2. Resume first frame at 102s: hwmon0 is transiently occupied by k10temp without PD channels
        fs::remove_dir_all(sys.join("class/hwmon/hwmon0")).unwrap();
        for (rel, val) in [
            ("class/hwmon/hwmon0/name", "k10temp"),
            ("class/hwmon/hwmon0/temp1_input", "44000"),
        ] {
            write_rel(&sys, rel, val);
        }
        let i_missing = pinfo
            .read(
                &mut telem,
                ClockReading { timestamp: 1_798_301_802.0, monotonic: 102.0, boottime: 1_902.0 },
                false,
                &mut no_upower,
            )
            .unwrap();
        assert!(i_missing["adapter"]["voltage_v"].is_null());
        assert!(i_missing["adapter"]["current_a"].is_null());
        assert!(i_missing["adapter"]["limit_w"].is_null());

        // 3. At 103s (+1s, refresh=false), original PD chip recovers on the SAME hwmon0 directory
        fs::remove_dir_all(sys.join("class/hwmon/hwmon0")).unwrap();
        for (rel, val) in [
            ("class/hwmon/hwmon0/name", "steamdeck_hwmon"),
            ("class/hwmon/hwmon0/in0_label", "PD Contract Voltage"),
            ("class/hwmon/hwmon0/in0_input", "15000"),
            ("class/hwmon/hwmon0/curr1_label", "PD Contract Current"),
            ("class/hwmon/hwmon0/curr1_input", "3000"),
        ] {
            write_rel(&sys, rel, val);
        }
        let i_recovered_103 = pinfo
            .read(
                &mut telem,
                ClockReading { timestamp: 1_798_301_803.0, monotonic: 103.0, boottime: 1_903.0 },
                false,
                &mut no_upower,
            )
            .unwrap();
        assert_eq!(i_recovered_103["adapter"]["voltage_v"], 15.0);
        assert_eq!(i_recovered_103["adapter"]["current_a"], 3.0);
        assert_eq!(i_recovered_103["adapter"]["limit_w"], 45.0);

        // 4. At 140s (>30s discovery window, refresh=false), PD reading remains 15V, 3A, 45W
        let i_recovered_140 = pinfo
            .read(
                &mut telem,
                ClockReading { timestamp: 1_798_301_840.0, monotonic: 140.0, boottime: 1_940.0 },
                false,
                &mut no_upower,
            )
            .unwrap();
        assert_eq!(i_recovered_140["adapter"]["voltage_v"], 15.0);
        assert_eq!(i_recovered_140["adapter"]["current_a"], 3.0);
        assert_eq!(i_recovered_140["adapter"]["limit_w"], 45.0);

        // 5. Cold boot with hwmon0 initially lacking PD channels, then PD channels appear on same hwmon0
        fs::remove_dir_all(sys.join("class/hwmon/hwmon0")).unwrap();
        write_rel(&sys, "class/hwmon/hwmon0/name", "ucsi_source_psy");
        let mut pinfo_cold = PowerInfo::default();
        let i_cold0 = pinfo_cold
            .read(
                &mut telem,
                ClockReading { timestamp: 1_798_301_900.0, monotonic: 200.0, boottime: 2_000.0 },
                false,
                &mut no_upower,
            )
            .unwrap();
        assert!(i_cold0["adapter"]["limit_w"].is_null());

        for (rel, val) in [
            ("class/hwmon/hwmon0/in0_label", "PD Contract Voltage"),
            ("class/hwmon/hwmon0/in0_input", "15000"),
            ("class/hwmon/hwmon0/curr1_label", "PD Contract Current"),
            ("class/hwmon/hwmon0/curr1_input", "3000"),
        ] {
            write_rel(&sys, rel, val);
        }
        let clk_cold1 = ClockReading { timestamp: 1_798_301_965.0, monotonic: 265.0, boottime: 2_065.0 };
        let i_cold1 = pinfo_cold.read(&mut telem, clk_cold1, false, &mut no_upower).unwrap();
        let i_fresh = PowerInfo::default().read(&mut Telemetry::new(&sys), clk_cold1, false, &mut no_upower).unwrap();
        assert_eq!(i_cold1["adapter"]["voltage_v"], 15.0);
        assert_eq!(i_cold1["adapter"]["current_a"], 3.0);
        assert_eq!(i_cold1["adapter"]["limit_w"], 45.0);
        assert_eq!(i_cold1["adapter"], i_fresh["adapter"]);

        let _ = fs::remove_dir_all(&sys);
    }

    #[test]
    fn pd_orphan_labels_on_old_hwmon_never_shadow_valid_new_hwmon_and_delayed_amdgpu_recovers() {
        let sys = std::env::temp_dir().join(format!(
            "pt-pd-orphan-and-thermal-recovery-{}-{}",
            std::process::id(),
            util::now().to_bits()
        ));
        let _ = fs::remove_dir_all(&sys);
        let write_rel = |base: &Path, rel: &str, val: &str| {
            let p = base.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, format!("{val}\n")).unwrap();
        };
        for (rel, val) in [
            ("class/power_supply/ACAD/type", "Mains"),
            ("class/power_supply/ACAD/online", "1"),
            ("class/power_supply/BAT1/type", "Battery"),
            ("class/power_supply/BAT1/status", "Charging"),
            ("class/power_supply/BAT1/capacity", "80"),
            ("class/power_supply/BAT1/voltage_now", "15400000"),
            ("class/power_supply/BAT1/current_now", "1500000"),
            ("class/hwmon/hwmon0/name", "ucsi_source_psy"),
            ("class/hwmon/hwmon0/in0_label", "PD Contract Voltage"),
            ("class/hwmon/hwmon0/in0_input", "15000"),
            ("class/hwmon/hwmon0/curr1_label", "PD Contract Current"),
            ("class/hwmon/hwmon0/curr1_input", "3000"),
            ("class/hwmon/hwmon2/name", "k10temp"),
            ("class/hwmon/hwmon2/temp1_label", "Tctl"),
            ("class/hwmon/hwmon2/temp1_input", "46875"),
            ("class/hwmon/hwmon3/name", "amdgpu"),
            ("class/hwmon/hwmon3/temp1_label", "edge"),
            ("class/hwmon/hwmon3/temp1_input", "43000"),
        ] {
            write_rel(&sys, rel, val);
        }
        let mut telem = Telemetry::new(&sys);
        let mut pinfo = PowerInfo::default();
        let mut no_upower = |_args: &[String]| -> Result<String> { error("no upower") };

        // t=100: hwmon0 valid PD (15V, 3A, 45W), amdgpu valid (43.0C)
        let clk100 = ClockReading { timestamp: 1_798_400_100.0, monotonic: 100.0, boottime: 100.0 };
        let r100 = pinfo.read(&mut telem, clk100, false, &mut no_upower).unwrap();
        assert_eq!(r100["adapter"]["voltage_v"], 15.0);
        assert_eq!(r100["adapter"]["current_a"], 3.0);
        assert_eq!(r100["adapter"]["limit_w"], 45.0);
        assert_eq!(r100["thermals"]["chip_c"], 43.0);
        assert_eq!(telem.thermal.sample_temperatures(100.0, true)[0], Some(43_000));

        // t=102: Suspend/resume frame 1 -> PD absent, amdgpu transiently absent -> falls back to k10temp (46.875C)
        fs::remove_dir_all(sys.join("class/hwmon/hwmon0")).unwrap();
        fs::remove_dir_all(sys.join("class/hwmon/hwmon3")).unwrap();
        let clk102 = ClockReading { timestamp: 1_798_401_902.0, monotonic: 102.0, boottime: 1_902.0 };
        let r102 = pinfo.read(&mut telem, clk102, false, &mut no_upower).unwrap();
        assert!(r102["adapter"]["limit_w"].is_null());
        assert_eq!(r102["thermals"]["chip_c"], 46.875);
        assert_eq!(telem.thermal.sample_temperatures(102.0, true)[0], Some(46_875));

        // t=103: hwmon0 recovers PD AND amdgpu re-registers as hwmon21 at 71.0C (staged: first without input, then with input)
        for (rel, val) in [
            ("class/hwmon/hwmon0/name", "ucsi_source_psy"),
            ("class/hwmon/hwmon0/in0_label", "PD Contract Voltage"),
            ("class/hwmon/hwmon0/in0_input", "15000"),
            ("class/hwmon/hwmon0/curr1_label", "PD Contract Current"),
            ("class/hwmon/hwmon0/curr1_input", "3000"),
            ("class/hwmon/hwmon21/name", "amdgpu"),
            ("class/hwmon/hwmon21/temp1_label", "edge"),
            ("class/hwmon/hwmon21/temp1_input", "71000"),
        ] {
            write_rel(&sys, rel, val);
        }
        let clk103 = ClockReading { timestamp: 1_798_401_903.0, monotonic: 103.0, boottime: 1_903.0 };
        let r103 = pinfo.read(&mut telem, clk103, false, &mut no_upower).unwrap();
        let fresh103 = ThermalSensors::discover(&sys);
        assert_eq!(r103["adapter"]["limit_w"], 45.0);
        assert_eq!(r103["thermals"]["chip_c"], 71.0);
        assert_eq!(telem.thermal.sample_temperatures(103.0, true), fresh103.temperatures());

        // t=104: hwmon0 partially unregisters (retains labels, deletes _input files) while hwmon1 registers full PD!
        fs::remove_file(sys.join("class/hwmon/hwmon0/in0_input")).unwrap();
        fs::remove_file(sys.join("class/hwmon/hwmon0/curr1_input")).unwrap();
        for (rel, val) in [
            ("class/hwmon/hwmon1/name", "ucsi_source_psy"),
            ("class/hwmon/hwmon1/in0_label", "PD Contract Voltage"),
            ("class/hwmon/hwmon1/in0_input", "15000"),
            ("class/hwmon/hwmon1/curr1_label", "PD Contract Current"),
            ("class/hwmon/hwmon1/curr1_input", "3000"),
        ] {
            write_rel(&sys, rel, val);
        }
        let clk104 = ClockReading { timestamp: 1_798_401_904.0, monotonic: 104.0, boottime: 1_904.0 };
        let r104 = pinfo.read(&mut telem, clk104, false, &mut no_upower).unwrap();
        assert_eq!(r104["adapter"]["voltage_v"], 15.0);
        assert_eq!(r104["adapter"]["current_a"], 3.0);
        assert_eq!(r104["adapter"]["limit_w"], 45.0);
        assert_eq!(r104["thermals"]["chip_c"], 71.0);

        // t=141 (>30s window, refresh=false): remains 15V, 3A, 45W and 71.0C
        let clk141 = ClockReading { timestamp: 1_798_401_941.0, monotonic: 141.0, boottime: 1_941.0 };
        let r141 = pinfo.read(&mut telem, clk141, false, &mut no_upower).unwrap();
        assert_eq!(r141["adapter"]["voltage_v"], 15.0);
        assert_eq!(r141["adapter"]["current_a"], 3.0);
        assert_eq!(r141["adapter"]["limit_w"], 45.0);
        assert_eq!(r141["thermals"]["chip_c"], 71.0);

        let _ = fs::remove_dir_all(&sys);
    }
}