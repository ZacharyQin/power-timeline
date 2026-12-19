//! Whitelisted, privacy-safe hardware & troubleshooting diagnostics export and LAN QR micro-page.
use crate::{
    engine::Config,
    system,
    util::{self, Error, Result, num, text},
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Write},
    net::{IpAddr, Ipv4Addr, TcpListener, TcpStream, UdpSocket},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

pub const FEEDBACK_EMAIL: &str = "eliasjohnston2732@gmail.com";
pub const FEEDBACK_ISSUE_URL: &str = "https://github.com/ZacharyQin/power-timeline/issues/new";
pub const SHARE_TTL_SECONDS: u64 = 600;
const MAX_VALUE_BYTES: usize = 512;
const MAX_SYSFS_ENTRIES: usize = 400;
const MAX_HTTP_REQUEST_BYTES: usize = 4096;

const PRIVACY_EXCLUDED: [&str; 10] = [
    "serial_number",
    "board_serial",
    "product_uuid",
    "ip_address",
    "mac_address",
    "wifi_ssid",
    "steam_id",
    "game_history",
    "raw_samples",
    "credentials",
];

const DMI_FIELDS: [&str; 8] = [
    "sys_vendor",
    "product_name",
    "product_version",
    "board_vendor",
    "board_name",
    "bios_vendor",
    "bios_version",
    "bios_date",
];

const OS_RELEASE_FIELDS: [&str; 7] = [
    "NAME",
    "PRETTY_NAME",
    "ID",
    "ID_LIKE",
    "VERSION_ID",
    "BUILD_ID",
    "VARIANT_ID",
];

const POWER_SUPPLY_FIELDS: [&str; 24] = [
    "type",
    "scope",
    "status",
    "online",
    "present",
    "capacity",
    "capacity_level",
    "voltage_now",
    "voltage_min_design",
    "voltage_max_design",
    "current_now",
    "power_now",
    "charge_now",
    "charge_full",
    "charge_full_design",
    "energy_now",
    "energy_full",
    "energy_full_design",
    "cycle_count",
    "charge_control_end_threshold",
    "technology",
    "manufacturer",
    "model_name",
    "usb_type",
];

const DRM_FIELDS: [&str; 5] = [
    "vendor",
    "device",
    "subsystem_vendor",
    "subsystem_device",
    "gpu_busy_percent",
];

const TYPEC_FIELDS: [&str; 5] = [
    "power_role",
    "data_role",
    "usb_power_delivery_revision",
    "preferred_role",
    "power_operation_mode",
];

const POWERCAP_FIELDS: [&str; 6] = [
    "name",
    "energy_uj",
    "max_energy_range_uj",
    "enabled",
    "constraint_0_power_limit_uw",
    "constraint_1_power_limit_uw",
];

const SERVICES_TO_PROBE: [&str; 3] = [
    "jupiter-fan-control.service",
    "hhd.service",
    "power-profiles-daemon.service",
];

fn read_small_text(path: &Path) -> Option<String> {
    let bytes = fs::read(path).ok()?;
    let slice = &bytes[..bytes.len().min(MAX_VALUE_BYTES)];
    let text = String::from_utf8_lossy(slice).trim().to_string();
    (!text.is_empty()).then_some(text)
}

fn is_hwmon_attr(name: &str) -> bool {
    name == "name"
        || name == "max_battery_charge_level"
        || name.starts_with("fan")
        || name.starts_with("pwm")
        || ((name.starts_with("temp")
            || name.starts_with("power")
            || name.starts_with("in")
            || name.starts_with("curr"))
            && (name.ends_with("_label")
                || name.ends_with("_input")
                || name.ends_with("_average")
                || name.ends_with("_max")
                || name.ends_with("_crit")
                || name.ends_with("_min")))
}

fn insert_tree(tree: &mut BTreeMap<String, String>, key: String, value: Option<String>) {
    if tree.len() < MAX_SYSFS_ENTRIES {
        if let Some(value) = value {
            tree.insert(key, value);
        }
    }
}

fn parse_os_release(path: &Path) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let Ok(raw) = fs::read_to_string(path) else {
        return out;
    };
    for line in raw.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some((key, value)) = line.split_once('=') {
            if OS_RELEASE_FIELDS.contains(&key) {
                let cleaned = value.trim().trim_matches('"').trim_matches('\'').to_string();
                if !cleaned.is_empty() {
                    out.insert(key.to_string(), cleaned);
                }
            }
        }
    }
    out
}

fn parse_cpu_summary(proc_root: &Path) -> (Option<String>, usize) {
    let Ok(raw) = fs::read_to_string(proc_root.join("cpuinfo")) else {
        return (None, 0);
    };
    let mut model = None;
    let mut count = 0usize;
    for line in raw.lines() {
        if let Some((key, value)) = line.split_once(':') {
            let key = key.trim();
            if key == "processor" {
                count += 1;
            } else if model.is_none() && (key == "model name" || key == "Hardware") {
                let v = value.trim();
                if !v.is_empty() {
                    model = Some(v.to_string());
                }
            }
        }
    }
    (model, count)
}

fn gpu_metrics_header(path: &Path) -> Option<String> {
    let bytes = fs::read(path).ok()?;
    if bytes.len() < 4 {
        return Some(format!("len={}", bytes.len()));
    }
    let size = u16::from_le_bytes([bytes[0], bytes[1]]);
    let format_rev = bytes[2];
    let content_rev = bytes[3];
    Some(format!(
        "len={} size={} format_rev={} content_rev={}",
        bytes.len(),
        size,
        format_rev,
        content_rev
    ))
}

fn probe_services() -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    if cfg!(feature = "fixture") {
        return out;
    }
    for service in SERVICES_TO_PROBE {
        let args = vec![
            "systemctl".to_string(),
            "is-active".to_string(),
            service.to_string(),
        ];
        let state = match system::command(&args, Duration::from_secs(2), false, 256) {
            Ok(s) => {
                let trimmed = s.trim();
                if trimmed.is_empty() {
                    "unknown".to_string()
                } else {
                    trimmed.to_string()
                }
            }
            Err(_) => "unavailable".to_string(),
        };
        out.insert(service.to_string(), state);
    }
    out
}

fn sanitize_slug(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
        if out.len() >= 28 {
            break;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "device".to_string()
    } else {
        trimmed
    }
}

fn format_utc_stamp(unix_seconds: f64) -> (String, String) {
    let secs = unix_seconds.max(0.0).floor() as libc::time_t;
    let mut tm = std::mem::MaybeUninit::<libc::tm>::zeroed();
    // SAFETY: gmtime_r writes into our valid stack buffer.
    let ptr = unsafe { libc::gmtime_r(&secs, tm.as_mut_ptr()) };
    if ptr.is_null() {
        return ("1970-01-01T00:00:00Z".into(), "19700101-000000".into());
    }
    let tm = unsafe { tm.assume_init() };
    let iso = format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        tm.tm_year + 1900,
        tm.tm_mon + 1,
        tm.tm_mday,
        tm.tm_hour,
        tm.tm_min,
        tm.tm_sec
    );
    let compact = format!(
        "{:04}{:02}{:02}-{:02}{:02}{:02}",
        tm.tm_year + 1900,
        tm.tm_mon + 1,
        tm.tm_mday,
        tm.tm_hour,
        tm.tm_min,
        tm.tm_sec
    );
    (iso, compact)
}

pub fn url_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

fn html_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn build_mailto(subject: &str, body: &str) -> String {
    format!(
        "mailto:{FEEDBACK_EMAIL}?subject={}&body={}",
        url_encode(subject),
        url_encode(body)
    )
}

#[derive(Clone, Debug)]
pub struct DiagnosticReport {
    pub report_id: String,
    pub filename: String,
    pub saved_path: PathBuf,
    pub json_bytes: Vec<u8>,
    pub generated_at: f64,
    pub summary: Value,
    pub mailto_url: String,
    pub text_summary: String,
}

impl DiagnosticReport {
    pub fn to_api_value(&self) -> Value {
        json!({
            "report_id": self.report_id,
            "filename": self.filename,
            "saved_path": self.saved_path.display().to_string(),
            "size_bytes": self.json_bytes.len(),
            "generated_at": self.generated_at,
            "feedback_email": FEEDBACK_EMAIL,
            "issue_url": FEEDBACK_ISSUE_URL,
            "mailto_url": self.mailto_url,
            "text_summary": self.text_summary,
            "privacy_excluded": PRIVACY_EXCLUDED,
            "summary": self.summary,
        })
    }
}

pub fn collect_report(
    config: &Config,
    os_release_path: &Path,
    downloads_dir: &Path,
    snapshot: &Value,
    thermal_snapshot: &Value,
    storage_usage: &Value,
    recorder_status: &str,
    failure: Option<&str>,
    timestamp: f64,
) -> Result<DiagnosticReport> {
    let sys = &config.sys_root;
    let proc = &config.proc_root;
    let (iso_time, compact_time) = format_utc_stamp(timestamp);

    let mut dmi = BTreeMap::new();
    let dmi_dir = sys.join("class/dmi/id");
    for field in DMI_FIELDS {
        if let Some(val) = read_small_text(&dmi_dir.join(field)) {
            dmi.insert(field.to_string(), val);
        }
    }
    let os_release = parse_os_release(os_release_path);
    let kernel =
        read_small_text(&proc.join("sys/kernel/osrelease")).unwrap_or_else(|| "unknown".into());
    let (cpu_model, cpu_cores) = parse_cpu_summary(proc);

    let mut sysfs_tree = BTreeMap::new();
    let mut power_supply_count = 0usize;
    let mut has_power_now = false;
    let mut has_current_now = false;
    for dev in util::children(sys.join("class/power_supply")) {
        let Some(dev_name) = dev.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        power_supply_count += 1;
        for field in POWER_SUPPLY_FIELDS {
            if let Some(val) = read_small_text(&dev.join(field)) {
                if field == "power_now" {
                    has_power_now = true;
                }
                if field == "current_now" {
                    has_current_now = true;
                }
                insert_tree(
                    &mut sysfs_tree,
                    format!("class/power_supply/{dev_name}/{field}"),
                    Some(val),
                );
            }
        }
    }

    let mut hwmon_names = Vec::new();
    for hwmon in util::children(sys.join("class/hwmon")) {
        let Some(hw_name) = hwmon.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if let Some(chip) = read_small_text(&hwmon.join("name")) {
            hwmon_names.push(chip.clone());
            insert_tree(
                &mut sysfs_tree,
                format!("class/hwmon/{hw_name}/name"),
                Some(chip),
            );
        }
        for attr in util::children(&hwmon) {
            let Some(attr_name) = attr.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if attr_name != "name" && is_hwmon_attr(attr_name) {
                insert_tree(
                    &mut sysfs_tree,
                    format!("class/hwmon/{hw_name}/{attr_name}"),
                    read_small_text(&attr),
                );
            }
        }
    }

    for zone in util::children(sys.join("class/thermal")) {
        let Some(zname) = zone.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !zname.starts_with("thermal_zone") {
            continue;
        }
        for field in ["type", "temp"] {
            insert_tree(
                &mut sysfs_tree,
                format!("class/thermal/{zname}/{field}"),
                read_small_text(&zone.join(field)),
            );
        }
    }

    let mut powercap_count = 0usize;
    for domain in util::children(sys.join("class/powercap")) {
        let Some(dname) = domain.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !domain.is_dir() {
            continue;
        }
        powercap_count += 1;
        for field in POWERCAP_FIELDS {
            insert_tree(
                &mut sysfs_tree,
                format!("class/powercap/{dname}/{field}"),
                read_small_text(&domain.join(field)),
            );
        }
    }

    let mut drm_vendors = Vec::new();
    for card in util::children(sys.join("class/drm")) {
        let Some(cname) = card.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !cname.starts_with("card") || cname.contains('-') {
            continue;
        }
        let dev = card.join("device");
        if let Some(vendor) = read_small_text(&dev.join("vendor")) {
            drm_vendors.push(vendor.clone());
            insert_tree(
                &mut sysfs_tree,
                format!("class/drm/{cname}/device/vendor"),
                Some(vendor),
            );
        }
        for field in &DRM_FIELDS[1..] {
            insert_tree(
                &mut sysfs_tree,
                format!("class/drm/{cname}/device/{field}"),
                read_small_text(&dev.join(field)),
            );
        }
        let metrics_path = dev.join("gpu_metrics");
        if metrics_path.exists() {
            insert_tree(
                &mut sysfs_tree,
                format!("class/drm/{cname}/device/gpu_metrics.header"),
                gpu_metrics_header(&metrics_path),
            );
        }
    }

    for port in util::children(sys.join("class/typec")) {
        let Some(pname) = port.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        for field in TYPEC_FIELDS {
            insert_tree(
                &mut sysfs_tree,
                format!("class/typec/{pname}/{field}"),
                read_small_text(&port.join(field)),
            );
        }
    }

    let device_name = dmi
        .get("product_name")
        .or_else(|| dmi.get("board_name"))
        .cloned()
        .unwrap_or_else(|| "Unknown Linux Device".into());
    let os_name = os_release
        .get("PRETTY_NAME")
        .or_else(|| os_release.get("NAME"))
        .cloned()
        .unwrap_or_else(|| "Unknown OS".into());

    let has_battery = num(&snapshot["battery_percent"]).is_some();
    let has_battery_w = num(&snapshot["battery_w"]).is_some();
    let has_apu_w = num(&snapshot["apu_w"]).is_some();
    let has_fan_rpm = num(&thermal_snapshot["fan_rpm"]).is_some();
    let mut missing_sensors = Vec::new();
    if !has_battery {
        missing_sensors.push("battery_percent");
    }
    if !has_battery_w {
        missing_sensors.push("battery_w");
    }
    if !has_apu_w {
        missing_sensors.push("apu_w");
    }
    if !has_fan_rpm {
        missing_sensors.push("fan_rpm");
    }

    let snapshot_errors = snapshot.get("errors").cloned().unwrap_or_else(|| json!({}));
    let storage_summary = json!({
        "total_bytes": storage_usage.get("total_bytes").cloned().unwrap_or(Value::Null),
        "limit_bytes": storage_usage.get("limit_bytes").cloned().unwrap_or(Value::Null),
        "backup_count": storage_usage["categories"]["backups"]["file_count"].clone(),
    });

    let payload = json!({
        "schema_version": 1,
        "generated_at": timestamp,
        "generated_at_utc": iso_time,
        "plugin_version": env!("CARGO_PKG_VERSION"),
        "feedback_email": FEEDBACK_EMAIL,
        "privacy_excluded": PRIVACY_EXCLUDED,
        "platform": {
            "arch": std::env::consts::ARCH,
            "kernel": kernel,
            "os_release": os_release,
            "dmi": dmi,
            "cpu_model": cpu_model,
            "cpu_cores": cpu_cores,
        },
        "sysfs_tree": sysfs_tree,
        "services": probe_services(),
        "plugin_state": {
            "recorder_status": recorder_status,
            "failure": failure,
            "supply": snapshot["supply"].clone(),
            "battery_state": snapshot["battery_state"].clone(),
            "apu_source": snapshot["apu_source"].clone(),
            "has_battery": has_battery,
            "has_battery_w": has_battery_w,
            "has_apu_w": has_apu_w,
            "has_fan_rpm": has_fan_rpm,
            "has_power_now": has_power_now,
            "has_current_now": has_current_now,
            "missing_sensors": missing_sensors,
            "errors": snapshot_errors,
            "storage": storage_summary,
        }
    });

    let json_bytes = serde_json::to_vec_pretty(&payload)?;
    let slug = sanitize_slug(&device_name);
    let filename = format!("power-timeline-diag-{slug}-{compact_time}.json");
    let saved_path = save_report_file(downloads_dir, &config.runtime, &filename, &json_bytes)?;

    let missing_label = if missing_sensors.is_empty() {
        "none".to_string()
    } else {
        missing_sensors.join(", ")
    };
    let text_summary = format!(
        "Power Timeline v{} Diagnostic Summary\nDevice: {}\nOS: {}\nKernel: {}\nCPU: {}\nDRM Vendors: {}\nHwmon Chips: {}\nPower Supplies: {} | Powercap Domains: {}\nMissing Sensors: {}\nRecorder: {}\nFailure: {}",
        env!("CARGO_PKG_VERSION"),
        device_name,
        os_name,
        kernel,
        cpu_model.as_deref().unwrap_or("unknown"),
        if drm_vendors.is_empty() {
            "none".into()
        } else {
            drm_vendors.join(", ")
        },
        if hwmon_names.is_empty() {
            "none".into()
        } else {
            hwmon_names.join(", ")
        },
        power_supply_count,
        powercap_count,
        missing_label,
        recorder_status,
        failure.unwrap_or("none")
    );

    let subject = format!(
        "[PowerTimeline] {} (v{}) Hardware/Issue Feedback",
        device_name,
        env!("CARGO_PKG_VERSION")
    );
    let body = format!(
        "Please describe the issue or device behavior here:\n\n---\n(Please attach the downloaded file: {filename})\n\n{text_summary}\n"
    );
    let mailto_url = build_mailto(&subject, &body);

    let summary = json!({
        "device_name": device_name,
        "os_name": os_name,
        "kernel": kernel,
        "cpu_model": cpu_model,
        "drm_vendors": drm_vendors,
        "hwmon_names": hwmon_names,
        "hwmon_count": hwmon_names.len(),
        "power_supply_count": power_supply_count,
        "powercap_count": powercap_count,
        "sysfs_entry_count": sysfs_tree.len(),
        "missing_sensors": missing_sensors,
        "errors": snapshot_errors,
    });

    Ok(DiagnosticReport {
        report_id: format!("diag-{compact_time}"),
        filename,
        saved_path,
        json_bytes,
        generated_at: timestamp,
        summary,
        mailto_url,
        text_summary,
    })
}

fn save_report_file(
    downloads_dir: &Path,
    runtime_dir: &Path,
    filename: &str,
    bytes: &[u8],
) -> Result<PathBuf> {
    let try_write = |dir: &Path| -> Result<PathBuf> {
        fs::create_dir_all(dir)?;
        let target = dir.join(filename);
        let temp = dir.join(format!(".{filename}.tmp"));
        fs::write(&temp, bytes)?;
        fs::rename(&temp, &target)?;
        Ok(target)
    };
    try_write(downloads_dir).or_else(|_| try_write(&runtime_dir.join("diagnostics")))
}

fn random_token() -> String {
    let mut bytes = [0u8; 16];
    if let Ok(mut file) = fs::File::open("/dev/urandom") {
        let _ = file.read_exact(&mut bytes);
    } else {
        let nanos = util::now().to_bits().to_le_bytes();
        bytes[..8].copy_from_slice(&nanos);
        bytes[8..].copy_from_slice(&nanos);
    }
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn detect_lan_ipv4() -> Ipv4Addr {
    if let Ok(socket) = UdpSocket::bind("0.0.0.0:0") {
        if socket.connect("192.0.2.1:80").is_ok() {
            if let Ok(local) = socket.local_addr() {
                if let IpAddr::V4(ip) = local.ip() {
                    if !ip.is_loopback() && !ip.is_unspecified() {
                        return ip;
                    }
                }
            }
        }
    }
    Ipv4Addr::LOCALHOST
}

fn render_share_page(report: &DiagnosticReport, token: &str) -> String {
    let device = html_escape(text(&report.summary["device_name"]));
    let os_name = html_escape(text(&report.summary["os_name"]));
    let kernel = html_escape(text(&report.summary["kernel"]));
    let filename = html_escape(&report.filename);
    let email = html_escape(FEEDBACK_EMAIL);
    let mailto = html_escape(&report.mailto_url);
    let issue_url = html_escape(FEEDBACK_ISSUE_URL);
    let summary_text = html_escape(&report.text_summary);
    let download_href = format!("/d/{token}/report.json");
    let size_kb = format!("{:.1} KiB", report.json_bytes.len() as f64 / 1024.0);
    format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Power Timeline · Diagnostics</title>
<style>
:root {{ color-scheme: dark; }}
* {{ box-sizing: border-box; }}
body {{ margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0d131a; color: #e8f0f7; padding: 18px 14px 36px; }}
.wrap {{ max-width: 560px; margin: 0 auto; display: flex; flex-direction: column; gap: 12px; }}
.card {{ background: #151e29; border: 1px solid rgba(255,255,255,0.1); border-radius: 14px; padding: 14px; }}
h1 {{ margin: 0 0 6px; font-size: 18px; color: #7bdcc5; }}
.meta {{ font-size: 13px; color: #9fb2c4; line-height: 1.5; }}
.badge {{ display: inline-block; font-size: 11px; padding: 2px 8px; border-radius: 99px; background: rgba(123,220,197,0.15); color: #7bdcc5; margin-bottom: 8px; }}
.actions {{ display: flex; flex-direction: column; gap: 10px; }}
a.btn, button.btn {{ display: block; width: 100%; text-align: center; text-decoration: none; border: none; cursor: pointer; font-size: 15px; font-weight: 600; padding: 12px 14px; border-radius: 10px; }}
.primary {{ background: #2aa78c; color: #061411; }}
.secondary {{ background: #263649; color: #eef5fc; border: 1px solid rgba(255,255,255,0.14); }}
.ghost {{ background: transparent; color: #9fb2c4; border: 1px solid rgba(255,255,255,0.14); font-size: 13px; padding: 10px; }}
pre {{ margin: 0; white-space: pre-wrap; word-break: break-word; font-size: 12px; line-height: 1.45; color: #c7d6e5; background: #0b1016; padding: 10px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.06); }}
.hint {{ font-size: 12px; color: #8ea1b3; line-height: 1.5; }}
#copied {{ display: none; color: #7bdcc5; font-size: 12px; text-align: center; }}
</style>
</head>
<body>
<div class="wrap">
  <div class="card">
    <span class="badge">Power Timeline v{ver} · LAN Read-Only</span>
    <h1>Hardware &amp; Issue Diagnostic Report</h1>
    <div class="meta">
      <div><strong>Device:</strong> {device}</div>
      <div><strong>OS:</strong> {os_name}</div>
      <div><strong>Kernel:</strong> {kernel}</div>
      <div><strong>File:</strong> {filename} ({size_kb})</div>
    </div>
  </div>
  <div class="card actions">
    <a class="btn primary" href="{download_href}" download="{filename}">1. Download Diagnostic JSON ({size_kb})</a>
    <a class="btn secondary" href="{mailto}">2. Email Feedback ({email})</a>
    <button class="btn secondary" type="button" onclick="copySummary()">3. Copy Summary Text</button>
    <div id="copied">Copied to clipboard!</div>
    <a class="btn ghost" href="{issue_url}" target="_blank" rel="noopener">Open GitHub Issue</a>
    <div class="hint">Tip: Download the JSON file first, then attach it to your email or GitHub Issue. No serial numbers, UUIDs, Steam IDs, Wi-Fi passwords, or raw usage history are included.</div>
  </div>
  <div class="card">
    <pre id="summary">{summary_text}</pre>
  </div>
</div>
<script>
function copySummary() {{
  var text = document.getElementById('summary').textContent;
  var ok = function() {{
    var el = document.getElementById('copied');
    el.style.display = 'block';
    setTimeout(function() {{ el.style.display = 'none'; }}, 2400);
  }};
  var ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  try {{ document.execCommand('copy'); ok(); }} catch (e) {{
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(ok);
  }}
  document.body.removeChild(ta);
}}
</script>
</body>
</html>"#,
        ver = env!("CARGO_PKG_VERSION")
    )
}

fn write_http_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    extra_headers: &str,
    body: &[u8],
) {
    let header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n{extra_headers}\r\n",
        body.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

fn handle_share_client(
    mut stream: TcpStream,
    token: &str,
    html: &[u8],
    json_bytes: &[u8],
    filename: &str,
) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let mut buf = [0u8; MAX_HTTP_REQUEST_BYTES];
    let Ok(n) = stream.read(&mut buf) else {
        return;
    };
    if n == 0 {
        return;
    }
    let req = String::from_utf8_lossy(&buf[..n]);
    let Some(first_line) = req.lines().next() else {
        return;
    };
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("").split('?').next().unwrap_or("");
    if method != "GET" {
        write_http_response(
            &mut stream,
            "405 Method Not Allowed",
            "text/plain; charset=utf-8",
            "",
            b"Method Not Allowed",
        );
        return;
    }
    let page_path = format!("/d/{token}");
    let json_path = format!("/d/{token}/report.json");
    if path == page_path || path == format!("{page_path}/") {
        write_http_response(&mut stream, "200 OK", "text/html; charset=utf-8", "", html);
    } else if path == json_path {
        let disposition = format!("Content-Disposition: attachment; filename=\"{filename}\"\r\n");
        write_http_response(
            &mut stream,
            "200 OK",
            "application/json; charset=utf-8",
            &disposition,
            json_bytes,
        );
    } else {
        write_http_response(
            &mut stream,
            "404 Not Found",
            "text/plain; charset=utf-8",
            "",
            b"Not Found",
        );
    }
}

struct ActiveShare {
    url: String,
    download_url: String,
    lan_ip: String,
    port: u16,
    filename: String,
    mailto_url: String,
    expires_at: f64,
    deadline: Instant,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl ActiveShare {
    fn is_live(&self) -> bool {
        !self.stop.load(Ordering::Acquire) && Instant::now() < self.deadline
    }

    fn shutdown(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for ActiveShare {
    fn drop(&mut self) {
        self.shutdown();
    }
}

pub struct DiagnosticsService {
    last_report: Mutex<Option<DiagnosticReport>>,
    share: Mutex<Option<ActiveShare>>,
}

impl Default for DiagnosticsService {
    fn default() -> Self {
        Self::new()
    }
}

impl DiagnosticsService {
    pub fn new() -> Self {
        Self {
            last_report: Mutex::new(None),
            share: Mutex::new(None),
        }
    }

    pub fn store_report(&self, report: DiagnosticReport) -> Result<Value> {
        let api = report.to_api_value();
        *self
            .last_report
            .lock()
            .map_err(|_| Error("Diagnostics lock poisoned".into()))? = Some(report);
        Ok(api)
    }

    pub fn latest_report(&self) -> Result<Option<DiagnosticReport>> {
        Ok(self
            .last_report
            .lock()
            .map_err(|_| Error("Diagnostics lock poisoned".into()))?
            .clone())
    }

    pub fn start_share(&self, bind_addr: &str, ttl_seconds: u64, now_unix: f64) -> Result<Value> {
        let report = self
            .latest_report()?
            .ok_or_else(|| Error("Generate a diagnostic report before starting LAN share".into()))?;
        self.stop_share()?;

        let listener = TcpListener::bind(bind_addr)?;
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        let lan_ip = if bind_addr.starts_with("127.0.0.1") {
            Ipv4Addr::LOCALHOST
        } else {
            detect_lan_ipv4()
        };
        let token = random_token();
        let url = format!("http://{lan_ip}:{port}/d/{token}");
        let download_url = format!("{url}/report.json");
        let html = render_share_page(&report, &token).into_bytes();
        let json_bytes = report.json_bytes.clone();
        let filename = report.filename.clone();
        let mailto_url = report.mailto_url.clone();

        let ttl = ttl_seconds.clamp(10, 1800);
        let deadline = Instant::now() + Duration::from_secs(ttl);
        let expires_at = now_unix + ttl as f64;
        let stop = Arc::new(AtomicBool::new(false));
        let stop_thread = stop.clone();
        let token_thread = token.clone();
        let filename_thread = filename.clone();

        let handle = thread::spawn(move || {
            while !stop_thread.load(Ordering::Acquire) && Instant::now() < deadline {
                match listener.accept() {
                    Ok((stream, _)) => {
                        handle_share_client(
                            stream,
                            &token_thread,
                            &html,
                            &json_bytes,
                            &filename_thread,
                        );
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(40));
                    }
                    Err(_) => break,
                }
            }
            stop_thread.store(true, Ordering::Release);
        });

        let active = ActiveShare {
            url: url.clone(),
            download_url: download_url.clone(),
            lan_ip: lan_ip.to_string(),
            port,
            filename: filename.clone(),
            mailto_url: mailto_url.clone(),
            expires_at,
            deadline,
            stop,
            handle: Some(handle),
        };
        *self
            .share
            .lock()
            .map_err(|_| Error("Diagnostics share lock poisoned".into()))? = Some(active);

        Ok(json!({
            "active": true,
            "url": url,
            "download_url": download_url,
            "lan_ip": lan_ip.to_string(),
            "port": port,
            "filename": filename,
            "expires_at": expires_at,
            "ttl_seconds": ttl,
            "remaining_seconds": ttl,
            "feedback_email": FEEDBACK_EMAIL,
            "issue_url": FEEDBACK_ISSUE_URL,
            "mailto_url": mailto_url,
        }))
    }

    pub fn status(&self) -> Result<Value> {
        let mut guard = self
            .share
            .lock()
            .map_err(|_| Error("Diagnostics share lock poisoned".into()))?;
        if let Some(active) = guard.as_ref() {
            if active.is_live() {
                let remaining = active
                    .deadline
                    .saturating_duration_since(Instant::now())
                    .as_secs();
                return Ok(json!({
                    "active": true,
                    "url": active.url,
                    "download_url": active.download_url,
                    "lan_ip": active.lan_ip,
                    "port": active.port,
                    "filename": active.filename,
                    "expires_at": active.expires_at,
                    "remaining_seconds": remaining,
                    "feedback_email": FEEDBACK_EMAIL,
                    "issue_url": FEEDBACK_ISSUE_URL,
                    "mailto_url": active.mailto_url,
                }));
            }
        }
        *guard = None;
        Ok(json!({
            "active": false,
            "url": null,
            "download_url": null,
            "lan_ip": null,
            "port": null,
            "filename": null,
            "expires_at": null,
            "remaining_seconds": 0,
            "feedback_email": FEEDBACK_EMAIL,
            "issue_url": FEEDBACK_ISSUE_URL,
            "mailto_url": build_mailto(
                &format!("[PowerTimeline] Feedback (v{})", env!("CARGO_PKG_VERSION")),
                "Please describe your device model and issue:\n"
            ),
        }))
    }

    pub fn stop_share(&self) -> Result<Value> {
        let mut guard = self
            .share
            .lock()
            .map_err(|_| Error("Diagnostics share lock poisoned".into()))?;
        if let Some(mut active) = guard.take() {
            active.shutdown();
        }
        drop(guard);
        self.status()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "pt-diag-test-{name}-{}-{}",
            std::process::id(),
            util::now().to_bits()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn http_get(port: u16, method: &str, path: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let req = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
        stream.write_all(req.as_bytes()).unwrap();
        let mut resp = String::new();
        stream.read_to_string(&mut resp).unwrap();
        resp
    }

    #[test]
    fn collects_whitelisted_report_excludes_secrets_and_serves_lan_micro_page() {
        let root = temp_dir("msi-claw");
        let sys = root.join("sys");
        let proc = root.join("proc");
        let downloads = root.join("Downloads");
        let runtime = root.join("runtime");
        fs::create_dir_all(sys.join("class/dmi/id")).unwrap();
        fs::create_dir_all(sys.join("class/power_supply/BAT1")).unwrap();
        fs::create_dir_all(sys.join("class/hwmon/hwmon0")).unwrap();
        fs::create_dir_all(sys.join("class/thermal/thermal_zone0")).unwrap();
        fs::create_dir_all(sys.join("class/powercap/intel-rapl:0")).unwrap();
        fs::create_dir_all(sys.join("class/drm/card0/device")).unwrap();
        fs::create_dir_all(sys.join("class/typec/port0")).unwrap();
        fs::create_dir_all(proc.join("sys/kernel")).unwrap();
        fs::create_dir_all(&runtime).unwrap();

        fs::write(
            sys.join("class/dmi/id/sys_vendor"),
            "Micro-Star International Co., Ltd.\n",
        )
        .unwrap();
        fs::write(sys.join("class/dmi/id/product_name"), "Claw A1M\n").unwrap();
        fs::write(sys.join("class/dmi/id/board_serial"), "SECRET-SERIAL-999\n").unwrap();
        fs::write(sys.join("class/dmi/id/product_uuid"), "SECRET-UUID-888\n").unwrap();

        fs::write(sys.join("class/power_supply/BAT1/type"), "Battery\n").unwrap();
        fs::write(sys.join("class/power_supply/BAT1/status"), "Discharging\n").unwrap();
        fs::write(sys.join("class/power_supply/BAT1/capacity"), "72\n").unwrap();
        fs::write(sys.join("class/power_supply/BAT1/power_now"), "14500000\n").unwrap();
        fs::write(
            sys.join("class/power_supply/BAT1/serial_number"),
            "SECRET-BAT-777\n",
        )
        .unwrap();

        fs::write(sys.join("class/hwmon/hwmon0/name"), "msi_ec\n").unwrap();
        fs::write(sys.join("class/hwmon/hwmon0/fan1_input"), "3200\n").unwrap();
        fs::write(sys.join("class/thermal/thermal_zone0/type"), "x86_pkg_temp\n").unwrap();
        fs::write(sys.join("class/thermal/thermal_zone0/temp"), "54000\n").unwrap();
        fs::write(sys.join("class/powercap/intel-rapl:0/name"), "package-0\n").unwrap();
        fs::write(
            sys.join("class/powercap/intel-rapl:0/energy_uj"),
            "987654321\n",
        )
        .unwrap();
        fs::write(sys.join("class/drm/card0/device/vendor"), "0x8086\n").unwrap();
        fs::write(sys.join("class/drm/card0/device/device"), "0x7d55\n").unwrap();
        fs::write(sys.join("class/drm/card0/device/gpu_metrics"), [80, 0, 1, 3, 0, 0]).unwrap();
        fs::write(sys.join("class/typec/port0/power_role"), "sink\n").unwrap();
        fs::write(proc.join("sys/kernel/osrelease"), "6.12.10-bazzite\n").unwrap();
        fs::write(
            proc.join("cpuinfo"),
            "processor\t: 0\nmodel name\t: Intel(R) Core(TM) Ultra 7 155H\nprocessor\t: 1\n",
        )
        .unwrap();
        let os_rel = root.join("os-release");
        fs::write(
            &os_rel,
            "# comment\nNAME=\"Bazzite\"\nPRETTY_NAME=\"Bazzite 41\"\nID=bazzite\n",
        )
        .unwrap();

        let cfg = Config {
            runtime: runtime.clone(),
            settings: None,
            sys_root: sys.clone(),
            proc_root: proc.clone(),
            steam_root: root.join(".steam/steam"),
            plugin_root: root.clone(),
            fan_directory: root.join("fan"),
            clock_file: None,
            manual: true,
            max_bytes: 1024 * 1024,
        };
        let snapshot = json!({
            "battery_percent": 72,
            "battery_w": 14.5,
            "apu_w": null,
            "apu_source": null,
            "supply": "battery",
            "battery_state": "Discharging",
            "errors": {"apu_w": "amdgpu_metrics_unavailable"}
        });
        let thermal = json!({"fan_rpm": null});
        let storage = json!({"total_bytes": 4096, "limit_bytes": 268435456, "categories": {"backups": {"file_count": 0}}});

        let report = collect_report(
            &cfg,
            &os_rel,
            &downloads,
            &snapshot,
            &thermal,
            &storage,
            "running",
            None,
            1_760_000_000.0,
        )
        .unwrap();

        assert!(report.saved_path.exists());
        let raw_text = String::from_utf8(report.json_bytes.clone()).unwrap();
        assert!(!raw_text.contains("SECRET-SERIAL-999"));
        assert!(!raw_text.contains("SECRET-UUID-888"));
        assert!(!raw_text.contains("SECRET-BAT-777"));
        assert!(raw_text.contains("Claw A1M"));
        assert!(raw_text.contains("0x8086"));
        assert!(raw_text.contains("msi_ec"));
        assert!(raw_text.contains("format_rev=1 content_rev=3"));
        assert!(raw_text.contains(FEEDBACK_EMAIL));
        assert!(
            report
                .mailto_url
                .starts_with(&format!("mailto:{FEEDBACK_EMAIL}?subject=%5BPowerTimeline%5D"))
        );

        let svc = DiagnosticsService::new();
        assert_eq!(svc.status().unwrap()["active"], false);
        assert!(svc.start_share("127.0.0.1:0", 60, 1_760_000_000.0).is_err());
        svc.store_report(report.clone()).unwrap();
        let started = svc
            .start_share("127.0.0.1:0", 60, 1_760_000_000.0)
            .unwrap();
        assert_eq!(started["active"], true);
        let status_live = svc.status().unwrap();
        assert_eq!(status_live["active"], true);
        let port = started["port"].as_u64().unwrap() as u16;
        let url = started["url"].as_str().unwrap();
        let path = url.split(&format!(":{port}")).nth(1).unwrap();

        let page_resp = http_get(port, "GET", path);
        assert!(page_resp.starts_with("HTTP/1.1 200 OK"));
        assert!(page_resp.contains("Claw A1M"));
        assert!(page_resp.contains(FEEDBACK_EMAIL));
        assert!(page_resp.contains("copySummary()"));

        let json_resp = http_get(port, "GET", &format!("{path}/report.json"));
        assert!(json_resp.starts_with("HTTP/1.1 200 OK"));
        assert!(json_resp.contains("Content-Disposition: attachment;"));
        assert!(json_resp.contains("intel-rapl:0"));

        let bad_path = http_get(port, "GET", "/d/wrong-token");
        assert!(bad_path.starts_with("HTTP/1.1 404 Not Found"));
        let bad_method = http_get(port, "POST", path);
        assert!(bad_method.starts_with("HTTP/1.1 405 Method Not Allowed"));

        let stopped = svc.stop_share().unwrap();
        assert_eq!(stopped["active"], false);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn helpers_escape_html_and_sanitize_slugs() {
        assert_eq!(html_escape("<a&\"'>"), "&lt;a&amp;&quot;&#39;&gt;");
        assert_eq!(sanitize_slug("MSI Claw A1M!!"), "msi-claw-a1m");
        assert_eq!(sanitize_slug("!!!"), "device");
        assert_eq!(url_encode("a b+c"), "a%20b%2Bc");
    }

    #[test]
    fn covers_empty_platform_all_present_sensors_hwmon_attrs_and_fallback_save() {
        let root = temp_dir("edges");
        let sys = root.join("sys");
        let proc = root.join("proc");
        let runtime = root.join("runtime");
        fs::create_dir_all(sys.join("class/hwmon/hwmon0")).unwrap();
        fs::create_dir_all(sys.join("class/thermal/other")).unwrap();
        fs::create_dir_all(sys.join("class/drm/card0-DP-1")).unwrap();
        fs::create_dir_all(sys.join("class/drm/card0/device")).unwrap();
        fs::create_dir_all(sys.join("class/powercap/not_a_dir")).unwrap();
        fs::remove_dir(sys.join("class/powercap/not_a_dir")).unwrap();
        fs::write(sys.join("class/powercap/not_a_dir"), "x").unwrap();
        fs::write(sys.join("class/hwmon/hwmon0/name"), "steamdeck_hwmon
").unwrap();
        fs::write(sys.join("class/hwmon/hwmon0/temp1_input"), "42000
").unwrap();
        fs::write(sys.join("class/hwmon/hwmon0/temp1_label"), "Battery Temp
").unwrap();
        fs::write(sys.join("class/hwmon/hwmon0/power1_average"), "9000000
").unwrap();
        fs::write(sys.join("class/hwmon/hwmon0/in0_max"), "15000
").unwrap();
        fs::write(sys.join("class/hwmon/hwmon0/curr1_min"), "100
").unwrap();
        fs::write(sys.join("class/hwmon/hwmon0/temp2_crit"), "95000
").unwrap();
        fs::write(sys.join("class/hwmon/hwmon0/pwm1"), "128
").unwrap();
        fs::write(sys.join("class/hwmon/hwmon0/max_battery_charge_level"), "80
").unwrap();
        fs::write(sys.join("class/hwmon/hwmon0/ignored_attr"), "nope
").unwrap();
        fs::write(sys.join("class/drm/card0/device/gpu_metrics"), [1u8, 2]).unwrap();
        // Make downloads path a regular file so save_report_file falls back to runtime/diagnostics
        let bad_downloads = root.join("downloads_file");
        fs::write(&bad_downloads, "not a dir").unwrap();

        let cfg = Config {
            runtime: runtime.clone(),
            settings: None,
            sys_root: sys.clone(),
            proc_root: proc.clone(),
            steam_root: root.join(".steam/steam"),
            plugin_root: root.clone(),
            fan_directory: root.join("fan"),
            clock_file: None,
            manual: true,
            max_bytes: 1024 * 1024,
        };
        let snapshot = json!({
            "battery_percent": 90,
            "battery_w": 8.0,
            "apu_w": 5.0,
            "apu_source": "gpu_metrics",
            "supply": "battery",
            "battery_state": "Discharging",
            "errors": {}
        });
        let thermal = json!({"fan_rpm": 2500});
        let storage = json!({"total_bytes": 100, "limit_bytes": 200, "categories": {"backups": {"file_count": 0}}});

        let report = collect_report(
            &cfg,
            &root.join("missing-os-release"),
            &bad_downloads,
            &snapshot,
            &thermal,
            &storage,
            "running",
            Some("warn"),
            1_760_000_123.0,
        )
        .unwrap();
        assert!(report.saved_path.starts_with(runtime.join("diagnostics")));
        assert_eq!(report.summary["missing_sensors"], json!([]));
        assert!(report.text_summary.contains("Missing Sensors: none"));

        // Trailing slash on LAN share page works too
        let svc = DiagnosticsService::new();
        svc.store_report(report).unwrap();
        let started = svc.start_share("127.0.0.1:0", 60, 1_760_000_123.0).unwrap();
        let port = started["port"].as_u64().unwrap() as u16;
        let url = started["url"].as_str().unwrap();
        let path = url.split(&format!(":{port}")).nth(1).unwrap();
        let resp = http_get(port, "GET", &format!("{path}/"));
        assert!(resp.starts_with("HTTP/1.1 200 OK"));
        assert!(detect_lan_ipv4().octets()[0] != 0 || detect_lan_ipv4() == Ipv4Addr::LOCALHOST);
        let _ = svc.stop_share();
        let _ = fs::remove_dir_all(&root);
    }
}
