use crate::{
    metrics::decode_gpu_metrics,
    model::ClockReading,
    power_info::ThermalSensors,
    util::{self, Result, error, num},
};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};

const PERIPHERAL_PSY_PREFIXES: [&str; 15] = [
    "hid-",
    "hidpp_battery",
    "ucsi-source-psy",
    "tcpm-source-psy",
    "ucsi-",
    "tcpm-",
    "sony_controller_battery",
    "ps-controller-battery",
    "nintendo_switch_controller_battery",
    "xbox_controller_battery",
    "xpad",
    "gip",
    "wacom_battery",
    "apple_mfi_fastcharge",
    "uniwill-",
];

fn has_peripheral_bus_segment(rel_or_target: &Path) -> bool {
    rel_or_target.components().any(|comp| {
        let seg = comp.as_os_str().to_string_lossy().to_ascii_lowercase();
        matches!(seg.as_str(), "bluetooth" | "uhid" | "typec")
            || seg.contains("ucsi")
            || seg.starts_with("0003:")
            || seg.starts_with("0005:")
            || seg
                .strip_prefix("usb")
                .is_some_and(|r| !r.is_empty() && r.chars().all(|c| c.is_ascii_digit()))
    })
}

pub fn is_peripheral_power_supply(sys_root: &Path, path: &Path) -> bool {
    if fs::read_to_string(path.join("scope"))
        .is_ok_and(|scope| scope.trim().eq_ignore_ascii_case("device"))
    {
        return true;
    }
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if PERIPHERAL_PSY_PREFIXES.iter().any(|p| name.starts_with(p)) {
        return true;
    }
    let canon_sys = fs::canonicalize(sys_root).ok();
    for probe in [path.to_path_buf(), path.join("device")] {
        if let Ok(link) = fs::read_link(&probe)
            && has_peripheral_bus_segment(&link)
        {
            return true;
        }
        if let Ok(canon) = fs::canonicalize(&probe) {
            let scoped = canon_sys
                .as_deref()
                .and_then(|base| canon.strip_prefix(base).ok())
                .unwrap_or(canon.as_path());
            if has_peripheral_bus_segment(scoped) {
                return true;
            }
        }
    }
    false
}

fn is_primary_host_battery(path: &Path) -> bool {
    if fs::read_to_string(path.join("scope"))
        .is_ok_and(|scope| scope.trim().eq_ignore_ascii_case("system"))
    {
        return true;
    }
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    name.starts_with("bat") || name.starts_with("cmb")
}

pub struct Telemetry {
    pub sys_root: PathBuf,
    pub batteries: Vec<PathBuf>,
    pub supplies: Vec<PathBuf>,
    pub gpu_metrics: Option<PathBuf>,
    pub apu_power: Option<PathBuf>,
    pub thermal: ThermalSensors,
    next_discovery: f64,
}
impl Telemetry {
    pub fn new(root: &Path) -> Self {
        Self {
            sys_root: root.into(),
            batteries: Vec::new(),
            supplies: Vec::new(),
            gpu_metrics: None,
            apu_power: None,
            thermal: ThermalSensors::default(),
            next_discovery: f64::NEG_INFINITY,
        }
    }
    pub fn discover(&mut self, monotonic: f64) {
        self.batteries.clear();
        self.supplies.clear();
        for path in util::children(self.sys_root.join("class/power_supply")) {
            if is_peripheral_power_supply(&self.sys_root, &path) {
                continue;
            }
            if let Ok(kind) = fs::read_to_string(path.join("type")) {
                if kind.trim() == "Battery" {
                    self.batteries.push(path);
                } else if path.join("online").exists() {
                    self.supplies.push(path);
                }
            }
        }
        if self.batteries.len() > 1 {
            let primary: Vec<PathBuf> = self
                .batteries
                .iter()
                .filter(|p| is_primary_host_battery(p))
                .cloned()
                .collect();
            if primary.len() == 1 {
                self.batteries = primary;
            }
        }
        self.gpu_metrics = None;
        self.apu_power = None;
        for card in util::children(self.sys_root.join("class/drm")) {
            if !card
                .file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with("card"))
            {
                continue;
            }
            let path = card.join("device");
            if fs::read_to_string(path.join("vendor")).is_ok_and(|s| s.trim() == "0x1002") {
                if path.join("gpu_metrics").exists() {
                    self.gpu_metrics = Some(path.join("gpu_metrics"));
                }
                for hwmon in util::children(path.join("hwmon")) {
                    for label in util::children(&hwmon) {
                        let name = label.file_name().unwrap_or_default().to_string_lossy();
                        if name.starts_with("power")
                            && name.ends_with("_label")
                            && fs::read_to_string(&label)
                                .is_ok_and(|s| s.trim().eq_ignore_ascii_case("slowppt"))
                        {
                            for suffix in ["average", "input"] {
                                let candidate = hwmon
                                    .join(format!("{}_{suffix}", name.trim_end_matches("_label")));
                                if candidate.exists() {
                                    self.apu_power = Some(candidate);
                                    break;
                                }
                            }
                        }
                    }
                }
            }
        }
        self.thermal = ThermalSensors::discover(&self.sys_root);
        self.next_discovery = monotonic + 30.0;
    }
    pub fn read_battery(&mut self, clock: ClockReading, details: bool) -> Value {
        if clock.monotonic >= self.next_discovery {
            self.discover(clock.monotonic);
        }
        let mut result = json!({"timestamp":clock.timestamp,"monotonic":clock.monotonic,"boottime":clock.boottime,"battery_percent":null,"supply":"unknown","battery_state":"Unknown","battery_w":null,"system_w":null,"apu_w":null,"cpu_w":null,"soc_w":null,"gpu_w":null,"errors":{}});
        if self.supplies.is_empty() {
            result["errors"]["supply"] = json!("external_supply_unavailable");
        } else {
            let mut valid = Vec::with_capacity(self.supplies.len());
            let mut first_err = None;
            for p in &self.supplies {
                match util::read_int(p.join("online")) {
                    Ok(v) => valid.push(v),
                    Err(e) if first_err.is_none() => first_err = Some(e),
                    Err(_) => (),
                }
            }
            if !valid.is_empty() {
                result["supply"] = json!(if valid.iter().any(|v| *v != 0) {
                    "external"
                } else {
                    "battery"
                });
            } else if let Some(e) = first_err {
                result["errors"]["supply"] = json!(e.to_string());
            }
        }
        let (mut voltage, mut current) = (None, None);
        if self.batteries.len() == 1 {
            let battery = &self.batteries[0];
            let percent = (|| {
                result["battery_state"] = json!(fs::read_to_string(battery.join("status"))?.trim());
                let percent = util::read_int(battery.join("capacity"))?;
                if !(0..=100).contains(&percent) {
                    return error("battery capacity outside 0..100");
                }
                Ok(percent)
            })();
            match percent {
                Ok(p) => result["battery_percent"] = json!(p),
                Err(e) => result["errors"]["battery_percent"] = json!(e.to_string()),
            }
            let power = (|| {
                let vc = (|| -> Result<f64> {
                    let v = util::read_int(battery.join("voltage_now"))?;
                    voltage = Some(v);
                    if v <= 0 {
                        return error("battery voltage must be positive");
                    }
                    let c = util::read_int(battery.join("current_now"))?;
                    current = Some(c);
                    Ok((v as f64 * c as f64).abs() / 1e12)
                })();
                match vc {
                    Ok(watts) => Ok(watts),
                    Err(first_err) => match util::read_int(battery.join("power_now")) {
                        Ok(p) if p >= 0 => {
                            let watts = p as f64 / 1e6;
                            if let Some(v) = voltage.filter(|v| *v > 0) {
                                current = Some(((p as f64) * 1e6 / (v as f64)).round() as i64);
                            }
                            Ok(watts)
                        }
                        Ok(_) => error("battery power must be non-negative"),
                        Err(_) => Err(first_err),
                    },
                }
            })();
            match power {
                Ok(watts) => {
                    result["battery_w"] = json!(watts);
                    if result["supply"] == "battery" && result["battery_state"] == "Discharging" {
                        result["system_w"] = json!(watts);
                    } else {
                        result["errors"]["system_w"] = json!("not_confirmed_battery_discharge");
                    }
                }
                Err(e) => {
                    result["errors"]["battery_w"] = json!(e.to_string());
                    result["errors"]["system_w"] = json!(e.to_string());
                }
            }
        } else {
            for key in ["battery_percent", "system_w"] {
                result["errors"][key] = json!("battery_missing_or_ambiguous");
            }
        }
        if details {
            result["voltage_v"] = json!(voltage.filter(|v| *v > 0).map(|v| v as f64 / 1e6));
            result["current_a"] = json!(current.map(|v| (v as f64).abs() / 1e6));
        }
        result
    }
    pub fn read(&mut self, clock: ClockReading) -> Value {
        let mut result = self.read_battery(clock, true);
        result["apu_source"] = Value::Null;
        result["cores_w"] = json!([null, null, null, null]);
        result["rails"] = json!({"cpu":{"w":null,"voltage_v":null,"current_a":null},"soc":{"w":null,"voltage_v":null,"current_a":null},"gpu":{"w":null,"voltage_v":null,"current_a":null}});
        if let Some(path) = &self.gpu_metrics {
            let metrics = fs::read(path)
                .map_err(crate::util::Error::from)
                .and_then(|bytes| {
                    decode_gpu_metrics(&bytes).map_err(|e| crate::util::Error(e.to_string()))
                });
            match metrics {
                Ok(metrics) => {
                    result["apu_w"] = json!(metrics.apu_w);
                    result["cpu_w"] = json!(metrics.cpu_w);
                    result["soc_w"] = json!(metrics.soc_w);
                    result["gpu_w"] = json!(metrics.gpu_w);
                    result["rails"] = json!(metrics.rails);
                    result["cores_w"] = json!(metrics.cores_w);
                    if metrics.apu_w.is_some() {
                        result["apu_source"] = json!("gpu_metrics");
                    }
                }
                Err(e) => {
                    for key in ["apu_w", "cpu_w", "soc_w", "gpu_w"] {
                        result["errors"][key] = json!(e.to_string());
                    }
                }
            }
        } else {
            for key in ["apu_w", "cpu_w", "soc_w", "gpu_w"] {
                result["errors"][key] = json!("amdgpu_metrics_unavailable");
            }
        }
        if num(&result["apu_w"]).is_none() {
            if let Some(path) = &self.apu_power {
                match util::read_int(path).and_then(|p| {
                    if p < 0 {
                        error("invalid APU power")
                    } else {
                        Ok(p)
                    }
                }) {
                    Ok(power) => {
                        result["apu_w"] = json!(power as f64 / 1e6);
                        result["apu_source"] = json!("hwmon");
                        result["errors"].as_object_mut().unwrap().remove("apu_w");
                    }
                    Err(e) => result["errors"]["apu_w"] = json!(e.to_string()),
                }
            }
        }
        for key in ["cpu_w", "soc_w", "gpu_w"] {
            if result[key].is_null() && result["errors"].get(key).is_none() {
                result["errors"][key] = json!("firmware_invalid_value");
            }
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn power_now_fallback_computes_battery_and_system_watts() {
        let dir = std::env::temp_dir().join(format!(
            "pt-tel-power-now-{}-{}",
            std::process::id(),
            util::now().to_bits()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("class/power_supply/BAT0")).unwrap();
        fs::create_dir_all(dir.join("class/power_supply/AC")).unwrap();
        fs::write(dir.join("class/power_supply/AC/type"), "Mains
").unwrap();
        fs::write(dir.join("class/power_supply/AC/online"), "0
").unwrap();
        fs::write(dir.join("class/power_supply/BAT0/type"), "Battery
").unwrap();
        fs::write(dir.join("class/power_supply/BAT0/status"), "Discharging
").unwrap();
        fs::write(dir.join("class/power_supply/BAT0/capacity"), "68
").unwrap();
        fs::write(dir.join("class/power_supply/BAT0/voltage_now"), "11500000
").unwrap();
        fs::write(dir.join("class/power_supply/BAT0/power_now"), "15250000
").unwrap();

        let mut tel = Telemetry::new(&dir);
        let reading = tel.read_battery(
            ClockReading {
                timestamp: 100.0,
                monotonic: 10.0,
                boottime: 10.0,
            },
            true,
        );
        assert_eq!(reading["battery_percent"], 68);
        assert!((reading["battery_w"].as_f64().unwrap() - 15.25).abs() < 1e-6);
        assert!((reading["system_w"].as_f64().unwrap() - 15.25).abs() < 1e-6);
        assert!((reading["voltage_v"].as_f64().unwrap() - 11.5).abs() < 1e-6);
        assert!(reading["current_a"].as_f64().unwrap() > 1.3);

        // Negative power_now is rejected cleanly
        fs::write(dir.join("class/power_supply/BAT0/power_now"), "-500
").unwrap();
        let bad = tel.read_battery(
            ClockReading {
                timestamp: 101.0,
                monotonic: 11.0,
                boottime: 11.0,
            },
            true,
        );
        assert!(bad["battery_w"].is_null());
        assert_eq!(bad["errors"]["battery_w"], "battery power must be non-negative");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn unscoped_peripheral_and_dock_nodes_never_shadow_primary_bat1() {
        use std::os::unix::fs::symlink;
        let dir = std::env::temp_dir().join(format!(
            "pt-tel-lcd-psy-{}-{}",
            std::process::id(),
            util::now().to_bits()
        ));
        let _ = fs::remove_dir_all(&dir);
        for (rel, val) in [
            ("class/power_supply/ACAD/type", "Mains"),
            ("class/power_supply/ACAD/online", "0"),
            ("class/power_supply/aux_broken/type", "USB"),
            ("class/power_supply/aux_broken/online", "not_an_int"),
            ("class/power_supply/BAT1/type", "Battery"),
            ("class/power_supply/BAT1/status", "Discharging"),
            ("class/power_supply/BAT1/capacity", "82"),
            ("class/power_supply/BAT1/voltage_now", "8000000"),
            ("class/power_supply/BAT1/current_now", "1500000"),
            // Unscoped HID Bluetooth gamepad battery & UCSI dock source node
            ("class/power_supply/hid-dc:2c:26:11:22:33-battery/type", "Battery"),
            ("class/power_supply/hid-dc:2c:26:11:22:33-battery/capacity", "100"),
            ("class/power_supply/ucsi-source-psy-USBC000:001/type", "Battery"),
            ("class/power_supply/sony_controller_battery_00:11:22/type", "Battery"),
            ("class/power_supply/sony_controller_battery_00:11:22/scope", "Unknown"),
            // Unknown non-BAT accessory battery (tie-broken in favor of single BAT1)
            ("class/power_supply/dock_backup_cell/type", "Battery"),
            // USB-bus-backed battery symlink without scope
            ("devices/pci0000:00/0000:00:08.1/0000:04:00.3/usb1/1-1/0003:045E:0B12.0001/power_supply/pad_cell/type", "Battery"),
        ] {
            let p = dir.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, format!("{val}\n")).unwrap();
        }
        symlink(
            dir.join("devices/pci0000:00/0000:00:08.1/0000:04:00.3/usb1/1-1/0003:045E:0B12.0001/power_supply/pad_cell"),
            dir.join("class/power_supply/pad_cell"),
        )
        .unwrap();

        let mut tel = Telemetry::new(&dir);
        let reading = tel.read_battery(
            ClockReading {
                timestamp: 200.0,
                monotonic: 20.0,
                boottime: 20.0,
            },
            true,
        );
        assert_eq!(tel.batteries.len(), 1);
        assert_eq!(reading["supply"], "battery");
        assert_eq!(reading["battery_percent"], 82);
        assert!((reading["battery_w"].as_f64().unwrap() - 12.0).abs() < 1e-6);
        assert!((reading["system_w"].as_f64().unwrap() - 12.0).abs() < 1e-6);

        // Cover remaining peripheral bus segments, scope=System, CMB*, and multi-broken supplies
        for p in [
            "devices/virtual/bluetooth/hci0/0005:054C:0CE6.0002/bat",
            "devices/virtual/uhid/dev0",
            "devices/platform/USBC000/typec/port0",
            "devices/platform/ucsi_acpi/psy",
        ] {
            assert!(has_peripheral_bus_segment(Path::new(p)));
        }
        let sys_bat = dir.join("class/power_supply/custom_host");
        fs::create_dir_all(&sys_bat).unwrap();
        fs::write(sys_bat.join("scope"), "System\n").unwrap();
        assert!(is_primary_host_battery(&sys_bat));
        let cmb = dir.join("class/power_supply/CMB0");
        fs::create_dir_all(&cmb).unwrap();
        assert!(is_primary_host_battery(&cmb));
        fs::write(dir.join("class/power_supply/ACAD/online"), "bad2\n").unwrap();
        let broken = tel.read_battery(
            ClockReading { timestamp: 201.0, monotonic: 21.0, boottime: 21.0 },
            false,
        );
        assert_eq!(broken["supply"], "unknown");
        let _ = fs::remove_dir_all(&dir);
    }
}
