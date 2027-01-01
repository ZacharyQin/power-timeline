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

const RAPL_MIN_DT_S: f64 = 0.05;
const RAPL_MAX_DT_S: f64 = 15.0;
const RAPL_MAX_WATTS: f64 = 250.0;

#[derive(Clone, Debug)]
struct RaplDomain {
    energy_path: PathBuf,
    max_range_uj: Option<u64>,
    prev_energy_uj: Option<u64>,
    prev_monotonic: Option<f64>,
}

impl RaplDomain {
    fn new(dir: &Path) -> Option<Self> {
        let energy_path = dir.join("energy_uj");
        if !energy_path.exists() {
            return None;
        }
        let max_range_uj = fs::read_to_string(dir.join("max_energy_range_uj"))
            .ok()
            .and_then(|s| s.trim().parse::<u64>().ok());
        Some(Self {
            energy_path,
            max_range_uj,
            prev_energy_uj: None,
            prev_monotonic: None,
        })
    }

    fn preserve_from(&mut self, previous: Option<&Self>) {
        if let Some(prev) = previous.filter(|p| p.energy_path == self.energy_path) {
            self.prev_energy_uj = prev.prev_energy_uj;
            self.prev_monotonic = prev.prev_monotonic;
        }
    }

    fn reset(&mut self) {
        self.prev_energy_uj = None;
        self.prev_monotonic = None;
    }

    fn sample(&mut self, monotonic: f64, permission_denied: &mut bool) -> Option<f64> {
        let raw = match fs::read_to_string(&self.energy_path) {
            Ok(s) => s,
            Err(e) => {
                if e.kind() == std::io::ErrorKind::PermissionDenied {
                    *permission_denied = true;
                }
                return None;
            }
        };
        let Ok(curr) = raw.trim().parse::<u64>() else {
            return None;
        };
        let prev = self.prev_energy_uj.zip(self.prev_monotonic);
        self.prev_energy_uj = Some(curr);
        self.prev_monotonic = Some(monotonic);
        let (prev_energy, prev_t) = prev?;
        let dt = monotonic - prev_t;
        if !dt.is_finite() || dt <= RAPL_MIN_DT_S || dt > RAPL_MAX_DT_S {
            return None;
        }
        let delta_uj = if curr >= prev_energy {
            curr - prev_energy
        } else if let Some(max_range) = self.max_range_uj.filter(|&m| m > prev_energy) {
            (max_range - prev_energy).checked_add(curr)?
        } else {
            return None;
        };
        let watts = (delta_uj as f64 / 1_000_000.0) / dt;
        (watts.is_finite() && (0.0..=RAPL_MAX_WATTS).contains(&watts)).then_some(watts)
    }
}

#[derive(Default, Clone, Debug)]
struct RaplSample {
    package_w: Option<f64>,
    core_w: Option<f64>,
    uncore_w: Option<f64>,
    dram_w: Option<f64>,
    permission_denied: bool,
}

#[derive(Default, Clone, Debug)]
struct RaplReader {
    package: Option<RaplDomain>,
    core: Option<RaplDomain>,
    uncore: Option<RaplDomain>,
    dram: Option<RaplDomain>,
}

impl RaplReader {
    fn collect_family(powercap: &Path, controller: &str) -> Vec<(String, PathBuf)> {
        let prefix = format!("{controller}:");
        let mut entries: Vec<(String, PathBuf)> = Vec::new();
        for entry in util::children(powercap) {
            if !entry.is_dir() {
                continue;
            }
            let Some(name) = entry.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if name.starts_with(&prefix) {
                entries.push((name.to_string(), entry));
            } else if name == controller {
                for child in util::children(&entry) {
                    if !child.is_dir() {
                        continue;
                    }
                    if let Some(cname) = child.file_name().and_then(|n| n.to_str()) {
                        if cname.starts_with(&prefix) {
                            entries.push((cname.to_string(), child));
                        }
                    }
                }
            }
        }
        entries.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        entries.dedup_by(|a, b| a.0 == b.0);
        entries
    }

    fn discover(sys_root: &Path) -> Self {
        let powercap = sys_root.join("class/powercap");
        let entries = {
            let msr = Self::collect_family(&powercap, "intel-rapl");
            if !msr.is_empty() {
                msr
            } else {
                Self::collect_family(&powercap, "intel-rapl-mmio")
            }
        };
        if entries.is_empty() {
            return Self::default();
        }
        let mut pkg_exact = None;
        let mut pkg_prefix = None;
        let mut pkg_psys = None;
        for (dname, dir) in &entries {
            if dname.matches(":").count() != 1 {
                continue;
            }
            let Ok(label) = fs::read_to_string(dir.join("name")) else {
                continue;
            };
            let label = label.trim().to_ascii_lowercase();
            if label == "package-0" {
                pkg_exact.get_or_insert_with(|| (dname.clone(), dir.clone()));
            } else if label.starts_with("package") {
                pkg_prefix.get_or_insert_with(|| (dname.clone(), dir.clone()));
            } else if label == "psys" {
                pkg_psys.get_or_insert_with(|| (dname.clone(), dir.clone()));
            }
        }
        let Some((pkg_dname, pkg_dir)) = pkg_exact.or(pkg_prefix).or(pkg_psys) else {
            return Self::default();
        };
        let mut reader = Self {
            package: RaplDomain::new(&pkg_dir),
            core: None,
            uncore: None,
            dram: None,
        };
        let sub_prefix = format!("{pkg_dname}:");
        let mut subdirs: Vec<(String, PathBuf)> = Vec::new();
        for child in util::children(&pkg_dir) {
            if !child.is_dir() {
                continue;
            }
            if let Some(cname) = child.file_name().and_then(|n| n.to_str()) {
                if cname.starts_with(&sub_prefix) {
                    subdirs.push((cname.to_string(), child));
                }
            }
        }
        for (dname, dir) in &entries {
            if dname.starts_with(&sub_prefix) {
                subdirs.push((dname.clone(), dir.clone()));
            }
        }
        subdirs.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        subdirs.dedup_by(|a, b| a.0 == b.0);
        for (_, dir) in subdirs {
            let Ok(label) = fs::read_to_string(dir.join("name")) else {
                continue;
            };
            match label.trim().to_ascii_lowercase().as_str() {
                "core" | "pp0" => {
                    reader.core = reader.core.or_else(|| RaplDomain::new(&dir));
                }
                "uncore" | "pp1" => {
                    reader.uncore = reader.uncore.or_else(|| RaplDomain::new(&dir));
                }
                "dram" => {
                    reader.dram = reader.dram.or_else(|| RaplDomain::new(&dir));
                }
                _ => (),
            }
        }
        reader
    }

    fn refresh_from(&mut self, sys_root: &Path) {
        let mut discovered = Self::discover(sys_root);
        if let Some(d) = discovered.package.as_mut() {
            d.preserve_from(self.package.as_ref());
        }
        if let Some(d) = discovered.core.as_mut() {
            d.preserve_from(self.core.as_ref());
        }
        if let Some(d) = discovered.uncore.as_mut() {
            d.preserve_from(self.uncore.as_ref());
        }
        if let Some(d) = discovered.dram.as_mut() {
            d.preserve_from(self.dram.as_ref());
        }
        *self = discovered;
    }

    fn has_domains(&self) -> bool {
        self.package.is_some()
            || self.core.is_some()
            || self.uncore.is_some()
            || self.dram.is_some()
    }

    fn has_package(&self) -> bool {
        self.package.is_some()
    }

    fn has_core(&self) -> bool {
        self.core.is_some()
    }

    fn has_uncore(&self) -> bool {
        self.uncore.is_some()
    }

    fn has_dram(&self) -> bool {
        self.dram.is_some()
    }

    fn reset(&mut self) {
        for domain in [
            self.package.as_mut(),
            self.core.as_mut(),
            self.uncore.as_mut(),
            self.dram.as_mut(),
        ]
        .into_iter()
        .flatten()
        {
            domain.reset();
        }
    }

    fn sample(&mut self, monotonic: f64) -> RaplSample {
        let mut permission_denied = false;
        let package_w = self
            .package
            .as_mut()
            .and_then(|d| d.sample(monotonic, &mut permission_denied));
        let core_w = self
            .core
            .as_mut()
            .and_then(|d| d.sample(monotonic, &mut permission_denied));
        let uncore_w = self
            .uncore
            .as_mut()
            .and_then(|d| d.sample(monotonic, &mut permission_denied));
        let dram_w = self
            .dram
            .as_mut()
            .and_then(|d| d.sample(monotonic, &mut permission_denied));
        RaplSample {
            package_w,
            core_w,
            uncore_w,
            dram_w,
            permission_denied,
        }
    }
}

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

pub fn count_physical_cpu_cores(sys_root: &Path, proc_root: Option<&Path>) -> Option<usize> {
    let mut pairs = std::collections::BTreeSet::new();
    for entry in util::children(sys_root.join("devices/system/cpu")) {
        let Some(name) = entry.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let Some(num) = name.strip_prefix("cpu") else {
            continue;
        };
        if num.is_empty() || !num.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        if fs::read_to_string(entry.join("online")).is_ok_and(|s| s.trim() == "0") {
            continue;
        }
        let Ok(core_raw) = fs::read_to_string(entry.join("topology/core_id")) else {
            continue;
        };
        let Ok(core_id) = core_raw.trim().parse::<i32>() else {
            continue;
        };
        let pkg_id = fs::read_to_string(entry.join("topology/physical_package_id"))
            .ok()
            .and_then(|s| s.trim().parse::<i32>().ok())
            .unwrap_or(0);
        pairs.insert((pkg_id, core_id));
    }
    if !pairs.is_empty() {
        return Some(pairs.len());
    }
    if let Some(proc) = proc_root
        && let Ok(cpuinfo) = fs::read_to_string(proc.join("cpuinfo"))
    {
        let mut cur_pkg = 0i32;
        for line in cpuinfo.lines() {
            if let Some((k, v)) = line.split_once(':') {
                let key = k.trim();
                if key == "physical id" {
                    cur_pkg = v.trim().parse::<i32>().unwrap_or(0);
                } else if key == "core id"
                    && let Ok(cid) = v.trim().parse::<i32>()
                {
                    pairs.insert((cur_pkg, cid));
                }
            }
        }
        if !pairs.is_empty() {
            return Some(pairs.len());
        }
        for line in cpuinfo.lines() {
            if let Some((k, v)) = line.split_once(':')
                && k.trim() == "cpu cores"
                && let Ok(n) = v.trim().parse::<usize>()
                && n > 0
            {
                return Some(n);
            }
        }
    }
    None
}

pub struct Telemetry {
    pub sys_root: PathBuf,
    pub batteries: Vec<PathBuf>,
    pub supplies: Vec<PathBuf>,
    pub gpu_metrics: Option<PathBuf>,
    pub apu_power: Option<PathBuf>,
    pub thermal: ThermalSensors,
    rapl: RaplReader,
    physical_cores: Option<usize>,
    v3_active_core_mask: u16,
    psy_signature: Vec<PowerSupplyNodeSig>,
    drm_signature: Vec<DrmNodeSig>,
    next_discovery: f64,
    prev_clock: Option<ClockReading>,
    prev_supply: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct DrmNodeSig {
    card: PathBuf,
    vendor: Option<String>,
    has_gpu_metrics: bool,
    hwmon_power_inputs: Vec<PathBuf>,
}

fn snapshot_drm_dir(sys_root: &Path) -> Vec<DrmNodeSig> {
    util::children(sys_root.join("class/drm"))
        .into_iter()
        .filter(|card| {
            card.file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with("card"))
        })
        .map(|card| {
            let dev = card.join("device");
            let vendor = fs::read_to_string(dev.join("vendor"))
                .ok()
                .map(|s| s.trim().to_string());
            let has_gpu_metrics = dev.join("gpu_metrics").is_file();
            let mut hwmon_power_inputs = Vec::new();
            for hwmon in util::children(dev.join("hwmon")) {
                for attr in util::children(&hwmon) {
                    let name = attr.file_name().unwrap_or_default().to_string_lossy();
                    if name.starts_with("power")
                        && (name.ends_with("_average") || name.ends_with("_input") || name.ends_with("_label"))
                        && attr.is_file()
                    {
                        hwmon_power_inputs.push(attr);
                    }
                }
            }
            DrmNodeSig {
                card,
                vendor,
                has_gpu_metrics,
                hwmon_power_inputs,
            }
        })
        .collect()
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct PowerSupplyNodeSig {
    path: PathBuf,
    psy_type: Option<String>,
    scope: Option<String>,
    has_online: bool,
    present: Option<String>,
    node_link: Option<PathBuf>,
    device_link: Option<PathBuf>,
}

fn snapshot_power_supply_dir(sys_root: &Path) -> Vec<PowerSupplyNodeSig> {
    let read_trimmed = |p: PathBuf| -> Option<String> {
        fs::read_to_string(p).ok().map(|s| s.trim().to_string())
    };
    util::children(sys_root.join("class/power_supply"))
        .into_iter()
        .map(|p| PowerSupplyNodeSig {
            psy_type: read_trimmed(p.join("type")),
            scope: read_trimmed(p.join("scope")),
            has_online: p.join("online").exists(),
            present: read_trimmed(p.join("present")),
            node_link: fs::read_link(&p).ok(),
            device_link: fs::read_link(p.join("device")).ok(),
            path: p,
        })
        .collect()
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
            rapl: RaplReader::default(),
            physical_cores: None,
            v3_active_core_mask: 0,
            psy_signature: Vec::new(),
            drm_signature: Vec::new(),
            next_discovery: f64::NEG_INFINITY,
            prev_clock: None,
            prev_supply: None,
        }
    }
    pub fn reset_state(&mut self) {
        self.rapl.reset();
        self.thermal.reset_cache();
        self.v3_active_core_mask = 0;
        self.psy_signature.clear();
        self.drm_signature.clear();
        self.prev_clock = None;
        self.prev_supply = None;
        self.next_discovery = f64::NEG_INFINITY;
    }
    fn has_hardware_drift(&self) -> bool {
        self.batteries.iter().any(|p| !p.exists())
            || self.supplies.iter().any(|p| !p.exists())
            || snapshot_power_supply_dir(&self.sys_root) != self.psy_signature
            || snapshot_drm_dir(&self.sys_root) != self.drm_signature
            || self.gpu_metrics.as_ref().is_some_and(|p| !p.exists())
            || self.apu_power.as_ref().is_some_and(|p| !p.exists())
            || self.thermal.has_drifted()
    }
    pub fn discover(&mut self, monotonic: f64) {
        self.batteries.clear();
        self.supplies.clear();
        self.psy_signature = snapshot_power_supply_dir(&self.sys_root);
        self.drm_signature = snapshot_drm_dir(&self.sys_root);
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
        self.physical_cores = count_physical_cpu_cores(&self.sys_root, None);
        self.thermal.refresh_from(&self.sys_root);
        self.rapl.refresh_from(&self.sys_root);
        self.next_discovery = monotonic + 30.0;
    }
    fn evaluate_supplies(&self, result: &mut Value) {
        if let Some(errs) = result["errors"].as_object_mut() {
            errs.remove("supply");
        }
        result["supply"] = json!("unknown");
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
    }
    pub fn read_battery(&mut self, clock: ClockReading, details: bool) -> Value {
        let clock_jumped = self.prev_clock.is_some_and(|prev| {
            clock.monotonic < prev.monotonic
                || clock.boottime < prev.boottime
                || (clock.boottime - prev.boottime) - (clock.monotonic - prev.monotonic) > 0.5
        });
        if clock_jumped {
            self.rapl.reset();
            self.thermal.reset_cache();
        }
        let mut discovered_now = false;
        if clock.monotonic >= self.next_discovery || clock_jumped || self.has_hardware_drift() {
            self.discover(clock.monotonic);
            discovered_now = true;
        }
        self.prev_clock = Some(clock);
        let mut result = json!({"timestamp":clock.timestamp,"monotonic":clock.monotonic,"boottime":clock.boottime,"battery_percent":null,"supply":"unknown","battery_state":"Unknown","battery_w":null,"system_w":null,"apu_w":null,"cpu_w":null,"soc_w":null,"gpu_w":null,"errors":{}});
        self.evaluate_supplies(&mut result);
        let current_supply = result["supply"].as_str().unwrap_or("unknown").to_string();
        if self
            .prev_supply
            .as_deref()
            .is_some_and(|prev| prev != current_supply)
        {
            self.thermal.reset_cache();
            if !discovered_now {
                self.discover(clock.monotonic);
                self.evaluate_supplies(&mut result);
            }
        }
        self.prev_supply = result["supply"].as_str().map(str::to_string);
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
        let fallback_core_slots = self.physical_cores.unwrap_or(4).max(1);
        result["cores_w"] = json!(vec![Value::Null; fallback_core_slots]);
        result["rails"] = json!({"cpu":{"w":null,"voltage_v":null,"current_a":null},"soc":{"w":null,"voltage_v":null,"current_a":null},"gpu":{"w":null,"voltage_v":null,"current_a":null}});
        let mut soc_rail_supported = true;
        if let Some(path) = &self.gpu_metrics {
            let metrics = fs::read(path)
                .map_err(crate::util::Error::from)
                .and_then(|bytes| {
                    decode_gpu_metrics(&bytes).map_err(|e| crate::util::Error(e.to_string()))
                });
            match metrics {
                Ok(metrics) => {
                    soc_rail_supported = metrics.has_soc_rail;
                    result["apu_w"] = json!(metrics.apu_w);
                    result["cpu_w"] = json!(metrics.cpu_w);
                    result["soc_w"] = json!(metrics.soc_w);
                    result["gpu_w"] = json!(metrics.gpu_w);
                    result["rails"] = json!(metrics.rails);
                    let cores_w = if let Some(raw) = metrics.raw_v3_core_slots_w {
                        for (idx, val) in raw.iter().enumerate() {
                            if val.is_some_and(|w| w > 0.0) {
                                self.v3_active_core_mask |= 1u16 << idx;
                            }
                        }
                        if self.v3_active_core_mask != 0 {
                            let mut observed: Vec<Option<f64>> = (0..16)
                                .filter(|&idx| (self.v3_active_core_mask & (1u16 << idx)) != 0)
                                .map(|idx| raw[idx])
                                .collect();
                            if let Some(phys) = self.physical_cores
                                && observed.len() < phys
                            {
                                let fill = if raw.iter().any(|v| v.is_some()) {
                                    Some(0.0)
                                } else {
                                    None
                                };
                                observed.resize(phys, fill);
                            }
                            observed
                        } else if raw.iter().any(|v| v.is_some()) {
                            vec![Some(0.0); fallback_core_slots]
                        } else {
                            vec![None; fallback_core_slots]
                        }
                    } else {
                        metrics.cores_w
                    };
                    result["cores_w"] = json!(cores_w);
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
        } else if self.rapl.has_domains() {
            let rapl = self.rapl.sample(clock.monotonic);
            if rapl.permission_denied
                && rapl.package_w.is_none()
                && rapl.core_w.is_none()
                && rapl.uncore_w.is_none()
                && rapl.dram_w.is_none()
            {
                for key in ["apu_w", "cpu_w", "soc_w", "gpu_w"] {
                    result["errors"][key] = json!("rapl_permission_denied");
                }
            } else {
                let reason = |present: bool| {
                    if present {
                        json!("rapl_baseline_pending")
                    } else {
                        json!("rapl_domain_unavailable")
                    }
                };
                if let Some(pkg_w) = rapl.package_w {
                    result["apu_w"] = json!(pkg_w);
                    result["apu_source"] = json!("rapl");
                } else if !self.rapl.has_package() && self.apu_power.is_none() {
                    let parts: Vec<f64> = [rapl.core_w, rapl.uncore_w, rapl.dram_w]
                        .into_iter()
                        .flatten()
                        .collect();
                    if !parts.is_empty() {
                        result["apu_w"] = json!(parts.into_iter().sum::<f64>());
                        result["apu_source"] = json!("rapl");
                    } else {
                        result["errors"]["apu_w"] = reason(true);
                    }
                } else {
                    result["errors"]["apu_w"] = reason(self.rapl.has_package());
                }
                if let Some(cpu_w) = rapl.core_w {
                    result["cpu_w"] = json!(cpu_w);
                    result["rails"]["cpu"]["w"] = json!(cpu_w);
                } else {
                    result["errors"]["cpu_w"] = reason(self.rapl.has_core());
                }
                if let Some(gpu_w) = rapl.uncore_w {
                    result["gpu_w"] = json!(gpu_w);
                    result["rails"]["gpu"]["w"] = json!(gpu_w);
                } else {
                    result["errors"]["gpu_w"] = reason(self.rapl.has_uncore());
                }
                let soc_w = if self.rapl.has_dram() {
                    rapl.dram_w
                } else if let (Some(pkg), Some(cpu), Some(gpu)) =
                    (rapl.package_w, rapl.core_w, rapl.uncore_w)
                {
                    (pkg >= cpu + gpu).then(|| (pkg - cpu - gpu).max(0.0))
                } else {
                    None
                };
                if let Some(soc_w) = soc_w {
                    result["soc_w"] = json!(soc_w);
                    result["rails"]["soc"]["w"] = json!(soc_w);
                } else {
                    let can_derive_soc = self.rapl.has_dram()
                        || (self.rapl.has_package()
                            && self.rapl.has_core()
                            && self.rapl.has_uncore());
                    result["errors"]["soc_w"] = reason(can_derive_soc);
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
            if key == "soc_w" && !soc_rail_supported {
                continue;
            }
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
    fn gpu_metrics_v3_0_omits_soc_w_without_false_firmware_invalid_error() {
        let dir = std::env::temp_dir().join(format!(
            "pt-tel-v30-{}-{}",
            std::process::id(),
            util::now().to_bits()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("class/power_supply/BAT0")).unwrap();
        fs::create_dir_all(dir.join("class/drm/card0/device")).unwrap();
        fs::write(dir.join("class/drm/card0/device/vendor"), "0x1002\n").unwrap();
        fs::write(dir.join("class/power_supply/BAT0/type"), "Battery\n").unwrap();
        fs::write(dir.join("class/power_supply/BAT0/status"), "Discharging\n").unwrap();
        fs::write(dir.join("class/power_supply/BAT0/capacity"), "74\n").unwrap();
        fs::write(dir.join("class/power_supply/BAT0/voltage_now"), "15400000\n").unwrap();
        fs::write(dir.join("class/power_supply/BAT0/power_now"), "18500000\n").unwrap();
        let mut metrics = vec![0u8; 264];
        metrics[0..2].copy_from_slice(&264u16.to_le_bytes());
        metrics[2] = 3;
        metrics[3] = 0;
        metrics[120..124].copy_from_slice(&14200u32.to_le_bytes());
        metrics[124..128].copy_from_slice(&6100u32.to_le_bytes());
        metrics[132..136].copy_from_slice(&5400u32.to_le_bytes());
        fs::write(dir.join("class/drm/card0/device/gpu_metrics"), &metrics).unwrap();

        let mut tel = Telemetry::new(&dir);
        let sample = tel.read(ClockReading { timestamp: 1000.0, monotonic: 100.0, boottime: 100.0 });
        assert_eq!(sample["apu_source"], json!("gpu_metrics"));
        assert_eq!(sample["apu_w"], json!(14.2));
        assert_eq!(sample["gpu_w"], json!(6.1));
        assert_eq!(sample["cpu_w"], json!(5.4));
        assert!(sample["soc_w"].is_null());
        assert!(sample["errors"].get("soc_w").is_none());
        let _ = fs::remove_dir_all(&dir);
    }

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
    fn intel_rapl_deltas_wraparound_suspend_dedup_and_eacces() {
        let dir = std::env::temp_dir().join(format!(
            "pt-tel-rapl-{}-{}",
            std::process::id(),
            util::now().to_bits()
        ));
        let _ = fs::remove_dir_all(&dir);
        let put = |rel: &str, v: &str| {
            let p = dir.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, v).unwrap();
        };
        put("class/power_supply/AC/type", "Mains
");
        put("class/power_supply/AC/online", "0
");
        put("class/power_supply/BAT0/type", "Battery
");
        put("class/power_supply/BAT0/status", "Discharging
");
        put("class/power_supply/BAT0/capacity", "80
");
        put("class/power_supply/BAT0/voltage_now", "11500000
");
        put("class/power_supply/BAT0/current_now", "1000000
");

        // Both intel-rapl:* and intel-rapl-mmio:* present -> intel-rapl:* must win
        put("class/powercap/intel-rapl:0/name", "package-0
");
        put("class/powercap/intel-rapl:0/energy_uj", "95000000
");
        put("class/powercap/intel-rapl:0/max_energy_range_uj", "100000000
");
        put("class/powercap/intel-rapl:0:0/name", "core
");
        put("class/powercap/intel-rapl:0:0/energy_uj", "10000000
");
        put("class/powercap/intel-rapl:0:1/name", "uncore
");
        put("class/powercap/intel-rapl:0:1/energy_uj", "5000000
");
        put("class/powercap/intel-rapl:0:2/name", "dram
");
        put("class/powercap/intel-rapl:0:2/energy_uj", "2000000
");
        put("class/powercap/intel-rapl-mmio:0/name", "package-0
");
        put("class/powercap/intel-rapl-mmio:0/energy_uj", "100
");

        let clk = |t: f64| ClockReading {
            timestamp: 1000.0 + t,
            monotonic: 100.0 + t,
            boottime: 100.0 + t,
        };
        let mut tel = Telemetry::new(&dir);
        // Baseline frame
        let r0 = tel.read(clk(0.0));
        assert!(r0["apu_w"].is_null());
        assert_eq!(r0["errors"]["apu_w"], "rapl_baseline_pending");

        // Normal 1s delta + package wrap-around: (100M - 95M) + 10M = 15M uJ -> 15.0W
        put("class/powercap/intel-rapl:0/energy_uj", "10000000
");
        put("class/powercap/intel-rapl:0:0/energy_uj", "18000000
");
        put("class/powercap/intel-rapl:0:1/energy_uj", "9000000
");
        put("class/powercap/intel-rapl:0:2/energy_uj", "4000000
");
        put("class/powercap/intel-rapl-mmio:0/energy_uj", "999999999
");
        let r1 = tel.read(clk(1.0));
        assert!((r1["apu_w"].as_f64().unwrap() - 15.0).abs() < 1e-6);
        assert_eq!(r1["apu_source"], "rapl");
        assert!((r1["cpu_w"].as_f64().unwrap() - 8.0).abs() < 1e-6);
        assert!((r1["gpu_w"].as_f64().unwrap() - 4.0).abs() < 1e-6);
        assert!((r1["soc_w"].as_f64().unwrap() - 2.0).abs() < 1e-6);
        assert!((r1["rails"]["cpu"]["w"].as_f64().unwrap() - 8.0).abs() < 1e-6);
        assert!((r1["rails"]["gpu"]["w"].as_f64().unwrap() - 4.0).abs() < 1e-6);
        assert!((r1["rails"]["soc"]["w"].as_f64().unwrap() - 2.0).abs() < 1e-6);

        // Residual soc_w when dram domain is absent: 15 - 8 - 4 = 3W
        fs::remove_dir_all(dir.join("class/powercap/intel-rapl:0:2")).unwrap();
        tel.discover(102.0);
        put("class/powercap/intel-rapl:0/energy_uj", "25000000
");
        put("class/powercap/intel-rapl:0:0/energy_uj", "26000000
");
        put("class/powercap/intel-rapl:0:1/energy_uj", "13000000
");
        let r2 = tel.read(clk(2.0));
        assert!((r2["soc_w"].as_f64().unwrap() - 3.0).abs() < 1e-6);

        // dt > 15s (suspend wake) discarded
        put("class/powercap/intel-rapl:0/energy_uj", "45000000
");
        assert!(tel.read(clk(22.0))["apu_w"].is_null());
        put("class/powercap/intel-rapl:0/energy_uj", "55000000
");
        assert!((tel.read(clk(23.0))["apu_w"].as_f64().unwrap() - 10.0).abs() < 1e-6);

        // Wrap without max_energy_range_uj discarded safely
        fs::remove_file(dir.join("class/powercap/intel-rapl:0/max_energy_range_uj")).unwrap();
        tel.discover(124.0);
        put("class/powercap/intel-rapl:0/energy_uj", "5000000
");
        assert!(tel.read(clk(24.0))["apu_w"].is_null());
        put("class/powercap/intel-rapl:0/energy_uj", "17000000
");
        assert!((tel.read(clk(25.0))["apu_w"].as_f64().unwrap() - 12.0).abs() < 1e-6);

        // reset_state clears baseline
        tel.reset_state();
        put("class/powercap/intel-rapl:0/energy_uj", "27000000
");
        assert!(tel.read(clk(26.0))["apu_w"].is_null());

        // EACCES graceful fallback
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if unsafe { libc::geteuid() } != 0 {
                let ep = dir.join("class/powercap/intel-rapl:0/energy_uj");
                let cp = dir.join("class/powercap/intel-rapl:0:0/energy_uj");
                let gp = dir.join("class/powercap/intel-rapl:0:1/energy_uj");
                for p in [&ep, &cp, &gp] {
                    fs::set_permissions(p, fs::Permissions::from_mode(0o000)).unwrap();
                }
                let denied = tel.read(clk(27.0));
                assert!(denied["apu_w"].is_null());
                assert_eq!(denied["errors"]["apu_w"], "rapl_permission_denied");
                for p in [&ep, &cp, &gp] {
                    fs::set_permissions(p, fs::Permissions::from_mode(0o644)).unwrap();
                }
            }
        }

        // mmio fallback when intel-rapl:* is absent
        fs::remove_dir_all(dir.join("class/powercap/intel-rapl:0")).unwrap();
        fs::remove_dir_all(dir.join("class/powercap/intel-rapl:0:0")).unwrap();
        fs::remove_dir_all(dir.join("class/powercap/intel-rapl:0:1")).unwrap();
        put("class/powercap/intel-rapl-mmio:0/energy_uj", "1000000
");
        tel.discover(130.0);
        assert!(tel.read(clk(30.0))["apu_w"].is_null());
        put("class/powercap/intel-rapl-mmio:0/energy_uj", "9000000
");
        let mmio = tel.read(clk(31.0));
        assert!((mmio["apu_w"].as_f64().unwrap() - 8.0).abs() < 1e-6);
        assert_eq!(mmio["apu_source"], "rapl");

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

    #[test]
    fn power_supply_signature_detects_same_name_replacement_and_staged_type_readiness() {
        let dir = std::env::temp_dir().join(format!(
            "pt-psy-sig-test-{}-{}",
            std::process::id(),
            util::now().to_bits()
        ));
        let _ = fs::remove_dir_all(&dir);
        for (rel, val) in [
            ("class/power_supply/ACAD/type", "Mains"),
            ("class/power_supply/ACAD/online", "0"),
            ("class/power_supply/BAT0/type", "Battery"),
            ("class/power_supply/BAT0/status", "Discharging"),
            ("class/power_supply/BAT0/capacity", "75"),
            ("class/power_supply/BAT0/voltage_now", "15000000"),
            ("class/power_supply/BAT0/power_now", "12000000"),
            ("class/power_supply/DOCK/type", "Mains"),
            ("class/power_supply/DOCK/scope", "Device"),
            ("class/power_supply/DOCK/online", "1"),
        ] {
            let p = dir.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, format!("{val}\n")).unwrap();
        }
        let mut live = Telemetry::new(&dir);
        let r0 = live.read_battery(ClockReading { timestamp: 100.0, monotonic: 10.0, boottime: 10.0 }, true);
        assert_eq!(r0["supply"], "battery");

        // A. Same-name replacement: DOCK re-enumerates in-place with scope=System and online=1 inside 30s window
        fs::write(dir.join("class/power_supply/DOCK/scope"), "System\n").unwrap();
        let clk1 = ClockReading { timestamp: 102.0, monotonic: 12.0, boottime: 12.0 };
        let r_same_name = live.read_battery(clk1, true);
        let r_fresh1 = Telemetry::new(&dir).read_battery(clk1, true);
        assert_eq!(r_same_name["supply"], "external");
        assert_eq!(r_same_name["supply"], r_fresh1["supply"]);

        // Reset DOCK back to peripheral Device so we return to battery before testing staged node creation
        fs::write(dir.join("class/power_supply/DOCK/scope"), "Device\n").unwrap();
        let clk2 = ClockReading { timestamp: 104.0, monotonic: 14.0, boottime: 14.0 };
        assert_eq!(live.read_battery(clk2, true)["supply"], "battery");

        // B. Staged attribute readiness: create online AC_NEW before its `type` attribute exists, sample once, then add `type=Mains`
        fs::create_dir_all(dir.join("class/power_supply/AC_NEW")).unwrap();
        fs::write(dir.join("class/power_supply/AC_NEW/online"), "1\n").unwrap();
        let clk3 = ClockReading { timestamp: 105.0, monotonic: 15.0, boottime: 15.0 };
        assert_eq!(live.read_battery(clk3, true)["supply"], "battery");

        fs::write(dir.join("class/power_supply/AC_NEW/type"), "Mains\n").unwrap();
        let clk4 = ClockReading { timestamp: 106.0, monotonic: 16.0, boottime: 16.0 };
        let r_staged = live.read_battery(clk4, true);
        let r_fresh2 = Telemetry::new(&dir).read_battery(clk4, true);
        assert_eq!(r_staged["supply"], "external");
        assert_eq!(r_staged["supply"], r_fresh2["supply"]);
        let _ = fs::remove_dir_all(&dir);
    }
}
