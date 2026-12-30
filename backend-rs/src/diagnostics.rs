//! Whitelisted, privacy-sanitized hardware & bug-troubleshooting diagnostics export
//! and 6-locale LAN QR micro-page server.
use crate::{
    engine::Config,
    metrics::supported_gpu_metrics,
    system,
    util::{self, Error, Result, num, text},
};
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Write},
    net::{IpAddr, Ipv4Addr, TcpListener, TcpStream, UdpSocket},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

pub const FEEDBACK_EMAIL: &str = "eliasjohnston2732@gmail.com";
pub const FEEDBACK_ISSUE_URL: &str = "https://github.com/ZacharyQin/power-timeline/issues/new";
pub const SHARE_TTL_SECONDS: u64 = 600;
const MAX_VALUE_BYTES: usize = 512;
const MAX_CATEGORY_ENTRIES: usize = 120;
const MAX_HTTP_REQUEST_BYTES: usize = 4096;
const MAX_CONCURRENT_SHARE_CONNS: usize = 4;
const MAX_MAILTO_BODY_CHARS: usize = 700;
const MAX_REPORT_BYTES: usize = 40 * 1024;
const MAX_GPU_METRICS_RAW_BYTES: usize = 4096;
const MAX_FALLBACK_DIAG_FILES: usize = 10;
const MAX_PHYSICAL_CORE_ITEMS: usize = 512;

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

const EXTRA_DENIED_KEYS: [&str; 7] = [
    "machine_id",
    "product_serial",
    "hid_uniq",
    "hid_phys",
    "cmdline",
    "environ",
    "steam_app_id",
];

const POWER_SUPPLY_FIELDS: [&str; 28] = [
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
    "charge_control_start_threshold",
    "charge_control_end_threshold",
    "charge_behaviour",
    "input_current_limit",
    "input_voltage_limit",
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

const TYPEC_FIELDS: [&str; 7] = [
    "port_type",
    "power_role",
    "data_role",
    "usb_power_delivery_revision",
    "preferred_role",
    "power_operation_mode",
    "supported_power_roles",
];

const POWERCAP_FIELDS: [&str; 6] = [
    "name",
    "energy_uj",
    "max_energy_range_uj",
    "enabled",
    "constraint_0_power_limit_uw",
    "constraint_1_power_limit_uw",
];

const SERVICES_TO_PROBE: [&str; 9] = [
    "jupiter-fan-control.service",
    "steamos-manager.service",
    "hhd.service",
    "inputplumber.service",
    "power-profiles-daemon.service",
    "asusd.service",
    "supergfxd.service",
    "legiond.service",
    "ryzenadj.service",
];

const PLATFORM_DRIVERS_TO_PROBE: [(&str, &str); 8] = [
    ("platform", "asus-nb-wmi"),
    ("platform", "msi_wmi_platform"),
    ("platform", "legion_laptop"),
    ("platform", "oxp-sensors"),
    ("platform", "ayaneo-ec"),
    ("platform", "steamdeck"),
    ("platform", "ucsi_acpi"),
    ("i2c", "ucsi_ccg"),
];

/// Strip MAC addresses, UUIDs, IPv6/IPv4 addresses, and /home/<user>/ paths from arbitrary strings.
pub fn sanitize_text(input: &str) -> String {
    let s = redact_home_paths(input);
    let s = redact_uuids(&s);
    let s = redact_ipv6s(&s);
    let s = redact_macs(&s);
    redact_ipv4s(&s)
}

fn redact_home_paths(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i..].starts_with(b"/home/") {
            out.push_str("/home/<user>");
            i += 6;
            while i < bytes.len() && bytes[i] != b'/' && !bytes[i].is_ascii_whitespace() {
                i += 1;
            }
        } else {
            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

fn is_hex(b: u8) -> bool {
    b.is_ascii_hexdigit()
}

fn redact_uuids(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < bytes.len() {
        if i + 36 <= bytes.len()
            && bytes[i + 8] == b'-'
            && bytes[i + 13] == b'-'
            && bytes[i + 18] == b'-'
            && bytes[i + 23] == b'-'
            && bytes[i..i + 36]
                .iter()
                .enumerate()
                .all(|(k, &b)| matches!(k, 8 | 13 | 18 | 23) || is_hex(b))
        {
            out.push_str("<uuid>");
            i += 36;
        } else {
            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

fn is_pci_bdf_literal(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 12
        && b[4] == b':'
        && b[7] == b':'
        && b[10] == b'.'
        && (b'0'..=b'7').contains(&b[11])
        && [0, 1, 2, 3, 5, 6, 8, 9].iter().all(|&idx| is_hex(b[idx]))
}

fn is_hid_id_literal(s: &str) -> bool {
    let mut it = s.split(':');
    let (Some(bus), Some(vid), Some(last), None) = (it.next(), it.next(), it.next(), it.next()) else {
        return false;
    };
    let Some((pid, inst)) = last.split_once('.') else {
        return false;
    };
    bus.len() == 4
        && matches!(vid.len(), 4 | 8)
        && matches!(pid.len(), 4 | 8)
        && inst.len() == 4
        && [bus, vid, pid, inst]
            .iter()
            .all(|part| part.bytes().all(is_hex))
}

fn is_valid_ipv6_zone_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-')
}

fn find_earliest_ipv6_in_run(
    core: &str,
    left_in_word: bool,
    right_after_core_in_word: bool,
    has_zone: bool,
    zone_total_len: usize,
) -> Option<(usize, usize)> {
    let mut seg_spans: Vec<(usize, usize)> = vec![(0, core.len())];
    let l_trim = core.len() - core.trim_start_matches('.').len();
    let r_trim = core.trim_end_matches('.').len();
    if l_trim < r_trim && (l_trim > 0 || r_trim < core.len()) {
        seg_spans.push((l_trim, r_trim));
    }
    let mut cur_s: Option<usize> = None;
    for (idx, b) in core.bytes().enumerate() {
        if b == b'.' {
            if let Some(s) = cur_s.take()
                && (s > 0 || idx < core.len())
            {
                seg_spans.push((s, idx));
            }
        } else if cur_s.is_none() {
            cur_s = Some(idx);
        }
    }
    if let Some(s) = cur_s
        && s > 0
    {
        seg_spans.push((s, core.len()));
    }

    let mut best: Option<(usize, usize)> = None;
    for (seg_s, seg_e) in seg_spans {
        let seg = &core[seg_s..seg_e];
        if seg.bytes().filter(|&b| b == b':').count() < 2 {
            continue;
        }
        if is_pci_bdf_literal(seg) || is_hid_id_literal(seg) {
            continue;
        }
        let seg_touches_left = seg_s == 0 && left_in_word;
        let seg_touches_right = seg_e == core.len() && !has_zone && right_after_core_in_word;

        let mut p_bounds: Vec<(usize, usize)> = Vec::new();
        let mut p_start = 0usize;
        for (idx, b) in seg.bytes().enumerate() {
            if b == b':' {
                p_bounds.push((p_start, idx));
                p_start = idx + 1;
            }
        }
        p_bounds.push((p_start, seg.len()));
        let n = p_bounds.len();
        if n < 3 {
            continue;
        }

        for p_i in 0..n {
            if p_i + 3 > n {
                break;
            }
            if p_i == 0 && seg_touches_left && p_bounds[0].0 < p_bounds[0].1 {
                continue;
            }
            for p_j in ((p_i + 3)..=n).rev() {
                if p_j == n && seg_touches_right && p_bounds[p_j - 1].0 < p_bounds[p_j - 1].1 {
                    continue;
                }
                let rel_s = p_bounds[p_i].0;
                let rel_e = p_bounds[p_j - 1].1;
                let cand = &seg[rel_s..rel_e];
                if cand == "::" && ((p_i == 0 && seg_touches_left) || (p_j == n && seg_touches_right)) {
                    continue;
                }
                if is_pci_bdf_literal(cand) || is_hid_id_literal(cand) {
                    continue;
                }
                if cand.parse::<std::net::Ipv6Addr>().is_ok() {
                    let abs_s = seg_s + rel_s;
                    let mut abs_e = seg_s + rel_e;
                    if abs_e == core.len() && has_zone {
                        abs_e = zone_total_len;
                    }
                    let replace = match best {
                        None => true,
                        Some((bs, be)) => abs_s < bs || (abs_s == bs && abs_e > be),
                    };
                    if replace {
                        best = Some((abs_s, abs_e));
                    }
                    break;
                }
            }
        }
    }
    best
}

fn redact_ipv6s(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'[' {
            let max_scan = (i + 96).min(bytes.len());
            let mut close_opt = None;
            for k in (i + 1)..max_scan {
                if bytes[k] == b']' {
                    close_opt = Some(k);
                    break;
                }
                if bytes[k] == b'[' || bytes[k].is_ascii_whitespace() {
                    break;
                }
            }
            if let Some(close) = close_opt {
                let inner = &input[i + 1..close];
                let (addr_part, zone_ok) = match inner.split_once('%') {
                    Some((a, z)) => (a, !z.is_empty() && z.bytes().all(is_valid_ipv6_zone_char)),
                    None => (inner, true),
                };
                if zone_ok
                    && addr_part.contains(':')
                    && !is_pci_bdf_literal(addr_part)
                    && !is_hid_id_literal(addr_part)
                    && addr_part.parse::<std::net::Ipv6Addr>().is_ok()
                {
                    out.push_str("[<ip>]");
                    i = close + 1;
                    continue;
                }
            }
        }

        if is_hex(bytes[i]) || bytes[i] == b':' || bytes[i] == b'.' {
            let mut core_end = i;
            while core_end < bytes.len()
                && (is_hex(bytes[core_end]) || bytes[core_end] == b':' || bytes[core_end] == b'.')
            {
                core_end += 1;
            }
            let core = &input[i..core_end];
            if core.bytes().filter(|&b| b == b':').count() < 2 {
                out.push_str(core);
                i = core_end;
                continue;
            }
            let mut zone_end = core_end;
            let mut has_zone = false;
            if core_end < bytes.len() && bytes[core_end] == b'%' {
                let mut z = core_end + 1;
                while z < bytes.len() && is_valid_ipv6_zone_char(bytes[z]) {
                    z += 1;
                }
                if z > core_end + 1 {
                    zone_end = z;
                    has_zone = true;
                }
            }
            let left_in_word = i > 0 && bytes[i - 1].is_ascii_alphanumeric();
            let right_after_core_in_word =
                core_end < bytes.len() && bytes[core_end].is_ascii_alphanumeric();

            if let Some((rel_s, rel_e)) = find_earliest_ipv6_in_run(
                core,
                left_in_word,
                right_after_core_in_word,
                has_zone,
                zone_end - i,
            ) {
                out.push_str(&input[i..i + rel_s]);
                out.push_str("<ip>");
                i += rel_e;
                continue;
            }
            out.push_str(core);
            i = core_end;
            continue;
        }

        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn redact_macs(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < bytes.len() {
        // Compact BlueZ `dev_AABBCCDDEEFF` (12 contiguous hex digits after `dev_`)
        if i + 16 <= bytes.len()
            && bytes[i..i + 4].eq_ignore_ascii_case(b"dev_")
            && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric())
            && bytes[i + 4..i + 16].iter().all(|&b| is_hex(b))
            && (i + 16 == bytes.len() || !bytes[i + 16].is_ascii_alphanumeric())
        {
            out.push_str(&input[i..i + 4]);
            out.push_str("<mac>");
            i += 16;
            continue;
        }
        // Standard 6-octet `AA:BB:CC:DD:EE:FF`, `AA-BB-CC-DD-EE-FF`, or BlueZ `AA_BB_CC_DD_EE_FF`
        if i + 17 <= bytes.len() {
            let sep = bytes[i + 2];
            let sep_ok = matches!(sep, b':' | b'-' | b'_');
            let mac_ok = sep_ok
                && [5, 8, 11, 14].iter().all(|&pos| bytes[i + pos] == sep)
                && [0, 1, 3, 4, 6, 7, 9, 10, 12, 13, 15, 16]
                    .iter()
                    .all(|&pos| is_hex(bytes[i + pos]))
                && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric())
                && (i + 17 == bytes.len() || !bytes[i + 17].is_ascii_alphanumeric());
            if mac_ok {
                out.push_str("<mac>");
                i += 17;
                continue;
            }
        }
        // Standard 3-group dotted `aabb.ccdd.eeff`
        if i + 14 <= bytes.len()
            && bytes[i + 4] == b'.'
            && bytes[i + 9] == b'.'
            && [0, 1, 2, 3, 5, 6, 7, 8, 10, 11, 12, 13]
                .iter()
                .all(|&pos| is_hex(bytes[i + pos]))
            && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric())
            && (i + 14 == bytes.len() || !bytes[i + 14].is_ascii_alphanumeric())
        {
            out.push_str("<mac>");
            i += 14;
            continue;
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn redact_ipv4s(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() && (i == 0 || (!bytes[i - 1].is_ascii_alphanumeric() && bytes[i - 1] != b'.')) {
            let mut j = i;
            let mut parts = 0usize;
            let mut valid = true;
            while parts < 4 {
                let start = j;
                while j < bytes.len() && bytes[j].is_ascii_digit() && j - start < 3 {
                    j += 1;
                }
                if j == start {
                    valid = false;
                    break;
                }
                let oct: u16 = input[start..j].parse().unwrap_or(999);
                if oct > 255 {
                    valid = false;
                    break;
                }
                parts += 1;
                if parts < 4 {
                    if j < bytes.len() && bytes[j] == b'.' {
                        j += 1;
                    } else {
                        valid = false;
                        break;
                    }
                }
            }
            if valid && parts == 4 && (j == bytes.len() || (!bytes[j].is_ascii_alphanumeric() && bytes[j] != b'.')) {
                out.push_str("<ip>");
                i = j;
                continue;
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn is_denied_privacy_key(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    PRIVACY_EXCLUDED.iter().any(|k| *k == lower)
        || EXTRA_DENIED_KEYS.iter().any(|k| *k == lower)
}

fn clamp_utf8_bytes(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

fn sanitize_bounded_text(s: &str, max_bytes: usize) -> String {
    let cleaned = sanitize_text(s);
    clamp_utf8_bytes(&cleaned, max_bytes).to_string()
}

pub fn sanitize_json_value(value: &Value) -> Value {
    sanitize_json_value_depth(value, 0)
}

fn sanitize_json_value_depth(value: &Value, depth: usize) -> Value {
    if depth > 12 {
        return Value::Null;
    }
    match value {
        Value::String(s) => Value::String(sanitize_bounded_text(s, MAX_VALUE_BYTES)),
        Value::Array(arr) => Value::Array(
            arr.iter()
                .take(64)
                .map(|v| sanitize_json_value_depth(v, depth + 1))
                .collect(),
        ),
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (k, v) in map.iter().take(128) {
                if is_denied_privacy_key(k) {
                    continue;
                }
                out.insert(
                    sanitize_bounded_text(k, 128),
                    sanitize_json_value_depth(v, depth + 1),
                );
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

fn read_small_text(path: &Path) -> Option<String> {
    let file = fs::File::open(path).ok()?;
    let mut buf = Vec::with_capacity(MAX_VALUE_BYTES);
    file.take(MAX_VALUE_BYTES as u64).read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf).trim().to_string();
    (!text.is_empty()).then(|| sanitize_text(&text))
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

struct CategoryCollector<'a> {
    tree: &'a mut BTreeMap<String, String>,
    truncated: &'a mut Vec<String>,
    category: &'static str,
    count: usize,
    marked: bool,
}

impl<'a> CategoryCollector<'a> {
    fn new(
        tree: &'a mut BTreeMap<String, String>,
        truncated: &'a mut Vec<String>,
        category: &'static str,
    ) -> Self {
        Self {
            tree,
            truncated,
            category,
            count: 0,
            marked: false,
        }
    }

    fn insert(&mut self, key: String, value: Option<String>) {
        let Some(value) = value else {
            return;
        };
        if self.count >= MAX_CATEGORY_ENTRIES {
            if !self.marked {
                self.marked = true;
                self.truncated.push(self.category.to_string());
            }
            return;
        }
        self.count += 1;
        self.tree.insert(sanitize_text(&key), value);
    }

    fn insert_pair(&mut self, key_a: String, val_a: String, key_b: String, val_b: String) {
        if self.count + 2 > MAX_CATEGORY_ENTRIES {
            if !self.marked {
                self.marked = true;
                self.truncated.push(self.category.to_string());
            }
            return;
        }
        self.count += 2;
        self.tree.insert(sanitize_text(&key_a), val_a);
        self.tree.insert(sanitize_text(&key_b), val_b);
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
                    out.insert(key.to_string(), sanitize_text(&cleaned));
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
                    model = Some(sanitize_text(v));
                }
            }
        }
    }
    (model, count)
}

fn gpu_metrics_header(path: &Path) -> Option<String> {
    let meta_len = fs::metadata(path).ok().map(|m| m.len()).unwrap_or(0);
    let file = fs::File::open(path).ok()?;
    let mut bytes = Vec::with_capacity(MAX_VALUE_BYTES);
    file.take((MAX_GPU_METRICS_RAW_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .ok()?;
    let total_len = meta_len.max(bytes.len() as u64);
    if bytes.len() < 4 {
        return Some(format!("len={total_len}"));
    }
    let size = u16::from_le_bytes([bytes[0], bytes[1]]);
    let format_rev = bytes[2];
    let content_rev = bytes[3];
    let supported_abi = supported_gpu_metrics(format_rev, content_rev, usize::from(size))
        && total_len >= u64::from(size);
    let over_cap = total_len > MAX_GPU_METRICS_RAW_BYTES as u64;
    if over_cap {
        Some(format!(
            "len={total_len} size={size} format_rev={format_rev} content_rev={content_rev} supported_abi={supported_abi} capture_truncated=true capture_cap={MAX_GPU_METRICS_RAW_BYTES}"
        ))
    } else {
        Some(format!(
            "len={total_len} size={size} format_rev={format_rev} content_rev={content_rev} supported_abi={supported_abi}"
        ))
    }
}

fn collect_cpu_core_ids(sys: &Path) -> (Vec<[u16; 2]>, bool) {
    let mut pairs = Vec::new();
    for entry in util::children(sys.join("devices/system/cpu")) {
        let Some(name) = entry.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let Some(rest) = name.strip_prefix("cpu") else {
            continue;
        };
        let Ok(logical) = rest.parse::<u16>() else {
            continue;
        };
        if fs::read_to_string(entry.join("online")).is_ok_and(|s| s.trim() == "0") {
            continue;
        }
        if let Some(core_txt) = read_small_text(&entry.join("topology/core_id"))
            && let Ok(core_id) = core_txt.parse::<u16>()
        {
            pairs.push([logical, core_id]);
        }
    }
    pairs.sort_unstable();
    let truncated = pairs.len() > MAX_PHYSICAL_CORE_ITEMS;
    if truncated {
        pairs.truncate(MAX_PHYSICAL_CORE_ITEMS);
    }
    (pairs, truncated)
}

fn collect_cpu_package_ids(sys: &Path) -> (Vec<[u16; 2]>, bool) {
    let mut pairs = Vec::new();
    for entry in util::children(sys.join("devices/system/cpu")) {
        let Some(name) = entry.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let Some(rest) = name.strip_prefix("cpu") else {
            continue;
        };
        let Ok(logical) = rest.parse::<u16>() else {
            continue;
        };
        if fs::read_to_string(entry.join("online")).is_ok_and(|s| s.trim() == "0") {
            continue;
        }
        if read_small_text(&entry.join("topology/core_id"))
            .and_then(|s| s.parse::<u16>().ok())
            .is_some()
        {
            let pkg_id = read_small_text(&entry.join("topology/physical_package_id"))
                .and_then(|s| s.parse::<u16>().ok())
                .unwrap_or(0);
            pairs.push([logical, pkg_id]);
        }
    }
    pairs.sort_unstable();
    let truncated = pairs.len() > MAX_PHYSICAL_CORE_ITEMS;
    if truncated {
        pairs.truncate(MAX_PHYSICAL_CORE_ITEMS);
    }
    (pairs, truncated)
}

fn v3_mask_from_metrics(m: &crate::metrics::GpuMetrics) -> u16 {
    m.raw_v3_core_slots_w
        .map(|raw| {
            raw.iter().enumerate().fold(0u16, |acc, (idx, val)| {
                if val.is_some_and(|w| w > 0.0) {
                    acc | (1u16 << idx)
                } else {
                    acc
                }
            })
        })
        .unwrap_or(0)
}

fn capture_gpu_metrics_bundle_checked(
    path: &Path,
    burst_delay: Duration,
) -> (Option<String>, Option<String>, bool) {
    capture_gpu_metrics_bundle_with_cap(burst_delay, || {
        let file = fs::File::open(path).ok()?;
        let mut bytes = Vec::new();
        std::io::Read::take(file, (MAX_GPU_METRICS_RAW_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .ok()?;
        (!bytes.is_empty()).then_some(bytes)
    })
}

#[cfg(test)]
fn capture_gpu_metrics_bundle(path: &Path, burst_delay: Duration) -> (Option<String>, Option<String>) {
    let (dec, raw, _) = capture_gpu_metrics_bundle_checked(path, burst_delay);
    (dec, raw)
}

#[cfg(test)]
fn capture_gpu_metrics_bundle_with<F>(
    burst_delay: Duration,
    read_frame: F,
) -> (Option<String>, Option<String>)
where
    F: FnMut() -> Option<Vec<u8>>,
{
    let (dec, raw, _) = capture_gpu_metrics_bundle_with_cap(burst_delay, read_frame);
    (dec, raw)
}

fn capture_gpu_metrics_bundle_with_cap<F>(
    burst_delay: Duration,
    mut read_frame: F,
) -> (Option<String>, Option<String>, bool)
where
    F: FnMut() -> Option<Vec<u8>>,
{
    use base64::Engine as _;
    let mut union_mask = 0u16;
    let mut fallback_raw_bytes: Option<Vec<u8>> = None;
    let mut last_valid_frame: Option<(crate::metrics::GpuMetrics, u16, Vec<u8>)> = None;
    let mut saw_over_cap = false;
    for sample_idx in 0..4 {
        if sample_idx > 0 && !burst_delay.is_zero() {
            std::thread::sleep(burst_delay);
        }
        let Some(bytes) = read_frame() else {
            continue;
        };
        if bytes.is_empty() {
            continue;
        }
        if bytes.len() > MAX_GPU_METRICS_RAW_BYTES {
            saw_over_cap = true;
            continue;
        }
        if let Ok(m) = crate::metrics::decode_gpu_metrics(&bytes) {
            let mask = v3_mask_from_metrics(&m);
            union_mask |= mask;
            last_valid_frame = Some((m, mask, bytes));
        } else {
            fallback_raw_bytes = Some(bytes);
        }
    }
    if let Some((m, last_mask, valid_bytes)) = last_valid_frame {
        let fmt_opt = |v: Option<f64>| {
            v.map(|w| format!("{w:.3}"))
                .unwrap_or_else(|| "null".to_string())
        };
        let (active_cores_cnt, reported_cores): (usize, Vec<Option<f64>>) =
            if let Some(raw_v3) = m.raw_v3_core_slots_w {
                let pos: Vec<Option<f64>> = raw_v3
                    .iter()
                    .copied()
                    .filter(|v| v.is_some_and(|w| w > 0.0))
                    .collect();
                (pos.len(), pos)
            } else {
                (m.cores_w.len(), m.cores_w.clone())
            };
        let cores_list = reported_cores
            .iter()
            .map(|c| fmt_opt(*c))
            .collect::<Vec<_>>()
            .join(",");
        let summary = format!(
            "apu_w={} cpu_w={} gpu_w={} soc_w={} active_cores={} v3_nonzero_mask=0x{last_mask:04x} v3_observed_nonzero_mask=0x{union_mask:04x} cores_w=[{cores_list}]",
            fmt_opt(m.apu_w),
            fmt_opt(m.cpu_w),
            fmt_opt(m.gpu_w),
            fmt_opt(m.soc_w),
            active_cores_cnt,
        );
        let raw_b64 = base64::engine::general_purpose::STANDARD.encode(&valid_bytes);
        (Some(summary), Some(raw_b64), saw_over_cap)
    } else if saw_over_cap {
        (None, None, true)
    } else {
        let raw_b64 = fallback_raw_bytes
            .as_ref()
            .map(|b| base64::engine::general_purpose::STANDARD.encode(b));
        (None, raw_b64, false)
    }
}

#[cfg(test)]
fn gpu_metrics_decoded_summary(path: &Path) -> Option<String> {
    capture_gpu_metrics_bundle(path, Duration::ZERO).0
}

fn strip_yaml_node_tag(raw: &str) -> std::result::Result<(Option<&'static str>, &str), String> {
    let s = raw.trim();
    if s.starts_with('&') || s.starts_with('*') {
        return Err(format!(
            "Unsupported YAML anchor/alias: {}",
            sanitize_bounded_text(s, 32)
        ));
    }
    if !s.starts_with('!') {
        return Ok((None, s));
    }
    let (tag, rest) = if s.starts_with("!<") {
        let Some(gt_idx) = s.find('>') else {
            return Err("Unclosed verbatim YAML tag".into());
        };
        (&s[..=gt_idx], s[gt_idx + 1..].trim_start())
    } else {
        let end = s
            .find(|c: char| c.is_whitespace())
            .unwrap_or(s.len());
        (&s[..end], s[end..].trim_start())
    };
    let kind = match tag {
        "!!str" | "!<tag:yaml.org,2002:str>" => "str",
        "!!map" | "!<tag:yaml.org,2002:map>" => "map",
        "!!seq" | "!<tag:yaml.org,2002:seq>" => "seq",
        "!!null" | "!<tag:yaml.org,2002:null>" => "null",
        "!!bool"
        | "!<tag:yaml.org,2002:bool>"
        | "!!int"
        | "!<tag:yaml.org,2002:int>"
        | "!!float"
        | "!<tag:yaml.org,2002:float>" => "scalar",
        _ => {
            return Err(format!(
                "Unsupported YAML tag: {}",
                sanitize_bounded_text(tag, 32)
            ));
        }
    };
    if rest.starts_with('&') || rest.starts_with('*') {
        return Err("Unsupported YAML anchor/alias after tag".into());
    }
    Ok((Some(kind), rest))
}

fn decode_yaml_hex_escape(
    chars: &mut std::str::Chars<'_>,
    digits: usize,
    label: &str,
) -> std::result::Result<char, String> {
    let mut hex = String::with_capacity(digits);
    for _ in 0..digits {
        let Some(ch) = chars.next() else {
            return Err(format!("Truncated {label} escape in double-quoted YAML scalar"));
        };
        if !ch.is_ascii_hexdigit() {
            return Err(format!("Invalid hex digit in {label} YAML escape"));
        }
        hex.push(ch);
    }
    let code = u32::from_str_radix(&hex, 16)
        .map_err(|_| format!("Invalid {label} codepoint in YAML scalar"))?;
    char::from_u32(code).ok_or_else(|| format!("Invalid Unicode scalar value in {label} YAML escape"))
}

fn unquote_yaml_scalar(raw: &str) -> std::result::Result<String, String> {
    let (tag, s) = strip_yaml_node_tag(raw)?;
    if matches!(tag, Some("map" | "seq")) {
        return Err("Collection YAML tag cannot decorate a scalar".into());
    }
    if s.is_empty() {
        return Ok(String::new());
    }
    if let Some(rest) = s.strip_prefix('"') {
        let Some(inner) = rest.strip_suffix('"') else {
            return Err("Unclosed double-quoted YAML scalar".into());
        };
        let mut out = String::with_capacity(inner.len());
        let mut chars = inner.chars();
        while let Some(c) = chars.next() {
            if c == '\\' {
                match chars.next() {
                    Some('0') => out.push('\0'),
                    Some('a') => out.push('\x07'),
                    Some('b') => out.push('\x08'),
                    Some('t' | '\t') => out.push('\t'),
                    Some('n') => out.push('\n'),
                    Some('v') => out.push('\x0B'),
                    Some('f') => out.push('\x0C'),
                    Some('r') => out.push('\r'),
                    Some('e') => out.push('\x1B'),
                    Some(' ') => out.push(' '),
                    Some('"') => out.push('"'),
                    Some('/') => out.push('/'),
                    Some('\\') => out.push('\\'),
                    Some('N') => out.push('\u{0085}'),
                    Some('_') => out.push('\u{00A0}'),
                    Some('L') => out.push('\u{2028}'),
                    Some('P') => out.push('\u{2029}'),
                    Some('x') => out.push(decode_yaml_hex_escape(&mut chars, 2, "\\x")?),
                    Some('u') => out.push(decode_yaml_hex_escape(&mut chars, 4, "\\u")?),
                    Some('U') => out.push(decode_yaml_hex_escape(&mut chars, 8, "\\U")?),
                    Some(other) => {
                        return Err(format!("Unsupported escape \\{other} in double-quoted YAML scalar"));
                    }
                    None => return Err("Trailing backslash in double-quoted YAML scalar".into()),
                }
            } else {
                out.push(c);
            }
        }
        return Ok(out);
    }
    if let Some(rest) = s.strip_prefix('\'') {
        let Some(inner) = rest.strip_suffix('\'') else {
            return Err("Unclosed single-quoted YAML scalar".into());
        };
        return Ok(inner.replace("''", "'"));
    }
    if s.starts_with('&') || s.starts_with('*') || s.starts_with('!') {
        return Err(format!(
            "Unsupported YAML modifier on scalar: {}",
            sanitize_bounded_text(s, 32)
        ));
    }
    Ok(s.to_string())
}

fn preprocess_yaml_logical_lines(yaml: &str) -> std::result::Result<Vec<(usize, String)>, String> {
    let stripped_bom = yaml.strip_prefix('\u{FEFF}').unwrap_or(yaml);
    let normalized = stripped_bom.replace("\r\n", "\n").replace('\r', "\n");
    let chars: Vec<char> = normalized.chars().collect();
    let mut lines: Vec<(usize, String)> = Vec::new();
    let mut cur = String::new();
    let mut cur_indent: Option<usize> = None;
    let mut col = 0usize;
    let mut in_single = false;
    let mut in_double = false;
    let mut brace_depth = 0i32;
    let mut bracket_depth = 0i32;
    let mut prev_ws = true;
    let mut saw_doc_content = false;
    let mut i = 0usize;

    let push_logical_line = |indent: usize,
                             raw_trimmed: &str,
                             out_lines: &mut Vec<(usize, String)>,
                             saw_content: &mut bool|
     -> std::result::Result<bool, String> {
        let trimmed = raw_trimmed.trim_start_matches('\u{FEFF}').trim();
        if trimmed.is_empty() {
            return Ok(false);
        }
        if trimmed == "---" || trimmed.starts_with("--- ") || trimmed.starts_with("---\t") {
            let after_marker = trimmed[3..].trim();
            *saw_content = true;
            if !after_marker.is_empty() {
                out_lines.push((indent, after_marker.to_string()));
            }
            return Ok(false);
        }
        if trimmed == "..." {
            return Ok(true);
        }
        if !*saw_content && indent == 0 && trimmed.starts_with('%') {
            if trimmed.starts_with("%YAML ")
                || trimmed.starts_with("%YAML\t")
                || trimmed.starts_with("%TAG ")
                || trimmed.starts_with("%TAG\t")
            {
                return Ok(false);
            }
            return Err(format!(
                "Unsupported YAML directive: {}",
                sanitize_bounded_text(trimmed, 32)
            ));
        }
        *saw_content = true;
        out_lines.push((indent, trimmed.to_string()));
        Ok(false)
    };

    while i < chars.len() {
        let c = chars[i];
        if in_double {
            if cur_indent.is_none() {
                cur_indent = Some(col);
            }
            if c == '\\' {
                if i + 1 < chars.len() && chars[i + 1] == '\n' {
                    // YAML 1.2 double-quoted escaped line continuation folds `\` + newline + leading spaces/tabs
                    i += 2;
                    while i < chars.len() && matches!(chars[i], ' ' | '\t') {
                        i += 1;
                    }
                    col = 0;
                    prev_ws = false;
                    continue;
                }
                cur.push(c);
                i += 1;
                if i < chars.len() {
                    cur.push(chars[i]);
                    i += 1;
                }
                prev_ws = false;
                continue;
            }
            if c == '"' {
                in_double = false;
            }
            if c == '\n' {
                cur.push(' ');
                col = 0;
            } else {
                cur.push(c);
                col += 1;
            }
            prev_ws = false;
            i += 1;
            continue;
        }
        if in_single {
            if cur_indent.is_none() {
                cur_indent = Some(col);
            }
            if c == '\'' {
                if i + 1 < chars.len() && chars[i + 1] == '\'' {
                    cur.push('\'');
                    cur.push('\'');
                    i += 2;
                    col += 2;
                    continue;
                }
                in_single = false;
            }
            if c == '\n' {
                cur.push(' ');
                col = 0;
            } else {
                cur.push(c);
                col += 1;
            }
            prev_ws = false;
            i += 1;
            continue;
        }

        // Outside quotes: strip `#` comments when preceded by whitespace or flow delimiters
        if c == '#' && (prev_ws || matches!(cur.chars().last(), Some(',' | '{' | '['))) {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }

        if c == '\n' {
            if brace_depth > 0 || bracket_depth > 0 {
                if !cur.ends_with(' ') {
                    cur.push(' ');
                }
                i += 1;
                while i < chars.len() && matches!(chars[i], ' ' | '\t') {
                    i += 1;
                }
                prev_ws = true;
                continue;
            }
            let stop_doc = push_logical_line(
                cur_indent.unwrap_or(0),
                cur.trim(),
                &mut lines,
                &mut saw_doc_content,
            )?;
            cur.clear();
            cur_indent = None;
            col = 0;
            prev_ws = true;
            i += 1;
            if stop_doc {
                break;
            }
            continue;
        }

        if cur_indent.is_none() {
            if c == ' ' {
                col += 1;
                prev_ws = true;
                i += 1;
                continue;
            } else if c == '\t' {
                return Err("Tab indentation rejected in YAML block structure".into());
            } else if c == '\u{FEFF}' {
                i += 1;
                continue;
            }
            cur_indent = Some(col);
        }

        match c {
            '"' => {
                in_double = true;
                prev_ws = false;
            }
            '\'' => {
                in_single = true;
                prev_ws = false;
            }
            '{' => {
                brace_depth += 1;
                prev_ws = true;
            }
            '}' => {
                brace_depth -= 1;
                if brace_depth < 0 {
                    return Err("Unmatched closing brace `}` in YAML".into());
                }
                prev_ws = false;
            }
            '[' => {
                bracket_depth += 1;
                prev_ws = true;
            }
            ']' => {
                bracket_depth -= 1;
                if bracket_depth < 0 {
                    return Err("Unmatched closing bracket `]` in YAML".into());
                }
                prev_ws = false;
            }
            ' ' | '\t' => {
                prev_ws = true;
            }
            _ => {
                prev_ws = false;
            }
        }
        cur.push(c);
        col += 1;
        i += 1;
    }

    if in_single || in_double || brace_depth != 0 || bracket_depth != 0 {
        return Err("Unclosed quote, brace, or bracket in YAML".into());
    }
    let _ = push_logical_line(
        cur_indent.unwrap_or(0),
        cur.trim(),
        &mut lines,
        &mut saw_doc_content,
    )?;
    Ok(lines)
}

fn split_top_level_comma(inner: &str) -> std::result::Result<Vec<&str>, String> {
    let bytes = inner.as_bytes();
    let mut items = Vec::new();
    let mut start = 0usize;
    let mut in_single = false;
    let mut in_double = false;
    let mut in_verbatim_tag = false;
    let mut escaped = false;
    let mut depth = 0i32;
    for (idx, ch) in inner.char_indices() {
        if in_double {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_double = false;
            }
            continue;
        }
        if in_single {
            if ch == '\'' {
                in_single = false;
            }
            continue;
        }
        if in_verbatim_tag {
            if ch == '>' {
                in_verbatim_tag = false;
            }
            continue;
        }
        match ch {
            '!' if idx + 1 < bytes.len() && bytes[idx + 1] == b'<' => in_verbatim_tag = true,
            '"' => in_double = true,
            '\'' => in_single = true,
            '{' | '[' => depth += 1,
            '}' | ']' => {
                depth -= 1;
                if depth < 0 {
                    return Err("Mismatched bracket inside YAML flow node".into());
                }
            }
            ',' if depth == 0 => {
                items.push(inner[start..idx].trim());
                start = idx + 1;
            }
            _ => {}
        }
    }
    let tail = inner[start..].trim();
    if !tail.is_empty() {
        items.push(tail);
    }
    Ok(items)
}

fn split_yaml_key_value(line: &str, flow_mode: bool) -> std::result::Result<Option<(String, &str)>, String> {
    let bytes = line.as_bytes();
    let mut in_single = false;
    let mut in_double = false;
    let mut in_verbatim_tag = false;
    let mut escaped = false;
    let mut depth = 0i32;
    let mut just_closed_quote = false;

    for (idx, ch) in line.char_indices() {
        if in_double {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_double = false;
                just_closed_quote = true;
                continue;
            }
            continue;
        }
        if in_single {
            if ch == '\'' {
                in_single = false;
                just_closed_quote = true;
                continue;
            }
            continue;
        }
        if in_verbatim_tag {
            if ch == '>' {
                in_verbatim_tag = false;
            }
            continue;
        }
        match ch {
            '!' if depth == 0 && idx + 1 < bytes.len() && bytes[idx + 1] == b'<' => {
                in_verbatim_tag = true;
                just_closed_quote = false;
            }
            '"' => {
                in_double = true;
                just_closed_quote = false;
            }
            '\'' => {
                in_single = true;
                just_closed_quote = false;
            }
            '{' | '[' => {
                depth += 1;
                just_closed_quote = false;
            }
            '}' | ']' => {
                depth -= 1;
                just_closed_quote = false;
            }
            ':' if depth == 0 => {
                let next_ok = idx + 1 == bytes.len()
                    || matches!(bytes[idx + 1], b' ' | b'\t')
                    || just_closed_quote
                    || (flow_mode && matches!(bytes[idx + 1], b'{' | b'[' | b'"' | b'\''));
                if next_ok {
                    let raw_k = line[..idx].trim();
                    if raw_k.is_empty() {
                        return Err("Empty mapping key in YAML".into());
                    }
                    let key = unquote_yaml_scalar(raw_k)?;
                    let val_rest = line[idx + 1..].trim();
                    return Ok(Some((key, val_rest)));
                }
            }
            ' ' | '\t' => {}
            _ => {
                just_closed_quote = false;
            }
        }
    }
    Ok(None)
}

fn parse_yaml_inline_value(raw: &str, depth: usize) -> std::result::Result<Value, String> {
    if depth > 24 {
        return Err("YAML nesting depth exceeded".into());
    }
    let (tag, s) = strip_yaml_node_tag(raw)?;
    if tag == Some("null") {
        if !s.is_empty() && s != "~" && !s.eq_ignore_ascii_case("null") {
            return Err("Non-null scalar decorated with !!null YAML tag".into());
        }
        return Ok(Value::Null);
    }
    if tag == Some("str") {
        if s.starts_with('{') || s.starts_with('[') {
            return Err("Flow collection decorated with !!str YAML tag".into());
        }
        return Ok(Value::String(unquote_yaml_scalar(s)?));
    }
    if s.is_empty() || s == "~" || s.eq_ignore_ascii_case("null") {
        return match tag {
            Some("map") => Ok(Value::Object(serde_json::Map::new())),
            Some("seq") => Ok(Value::Array(Vec::new())),
            _ => Ok(Value::Null),
        };
    }
    if s.starts_with('{') {
        if tag == Some("seq") {
            return Err("Flow mapping decorated with !!seq YAML tag".into());
        }
        let Some(inner) = s.strip_prefix('{').and_then(|r| r.strip_suffix('}')) else {
            return Err("Malformed YAML flow mapping".into());
        };
        let mut map = serde_json::Map::new();
        for entry in split_top_level_comma(inner)? {
            if entry.is_empty() {
                continue;
            }
            let Some((k, v_str)) = split_yaml_key_value(entry, true)? else {
                return Err(format!(
                    "Missing colon in YAML flow mapping entry: {}",
                    sanitize_bounded_text(entry, 40)
                ));
            };
            map.insert(k, parse_yaml_inline_value(v_str, depth + 1)?);
        }
        return Ok(Value::Object(map));
    }
    if s.starts_with('[') {
        if tag == Some("map") {
            return Err("Flow sequence decorated with !!map YAML tag".into());
        }
        let Some(inner) = s.strip_prefix('[').and_then(|r| r.strip_suffix(']')) else {
            return Err("Malformed YAML flow sequence".into());
        };
        let mut arr = Vec::new();
        for item in split_top_level_comma(inner)? {
            if item.is_empty() {
                continue;
            }
            arr.push(parse_yaml_inline_value(item, depth + 1)?);
        }
        return Ok(Value::Array(arr));
    }
    if matches!(tag, Some("map" | "seq")) {
        return Err("Collection YAML tag cannot decorate a scalar".into());
    }
    let unquoted = unquote_yaml_scalar(s)?;
    Ok(Value::String(unquoted))
}

fn split_yaml_list_dash_offset(line: &str) -> Option<(usize, &str)> {
    if line == "-" {
        Some((2, ""))
    } else if line.starts_with("- ") || line.starts_with("-\t") {
        let rest = line[1..].trim_start_matches([' ', '\t']);
        let offset = if rest.is_empty() { 2 } else { line.len() - rest.len() };
        Some((offset, rest))
    } else {
        None
    }
}

fn is_yaml_block_scalar_header(s: &str) -> Option<char> {
    let (_, rest) = strip_yaml_node_tag(s).ok()?;
    let mut chars = rest.chars();
    let style = chars.next()?;
    if !matches!(style, '|' | '>') {
        return None;
    }
    for ch in chars {
        if !matches!(ch, '-' | '+' | '1'..='9') {
            return None;
        }
    }
    Some(style)
}

fn consume_yaml_block_scalar(
    lines: &[(usize, String)],
    idx: &mut usize,
    parent_indent: usize,
    style: char,
) -> Value {
    let mut chunks = Vec::new();
    while *idx < lines.len() && lines[*idx].0 > parent_indent {
        chunks.push(lines[*idx].1.as_str());
        *idx += 1;
    }
    let sep = if style == '>' { " " } else { "\n" };
    Value::String(chunks.join(sep))
}

fn resolve_yaml_mapping_rhs(
    v_str: &str,
    key_indent: usize,
    lines: &[(usize, String)],
    idx: &mut usize,
    depth: usize,
) -> std::result::Result<Value, String> {
    if let Some(style) = is_yaml_block_scalar_header(v_str) {
        return Ok(consume_yaml_block_scalar(lines, idx, key_indent, style));
    }
    let (tag, after_tag) = strip_yaml_node_tag(v_str)?;
    if after_tag.is_empty() {
        if *idx < lines.len() {
            if lines[*idx].0 > key_indent {
                let child = parse_yaml_block(lines, idx, key_indent + 1, depth + 1)?;
                return match (tag, &child) {
                    (Some("map"), Value::Object(_)) | (None, _) => Ok(child),
                    (Some("seq"), Value::Array(_)) => Ok(child),
                    (Some("str" | "scalar"), Value::String(_)) => Ok(child),
                    (Some("null"), Value::Null) => Ok(Value::Null),
                    (Some(t), _) => Err(format!("YAML tag !!{t} mismatches nested block kind")),
                };
            }
            if lines[*idx].0 == key_indent && split_yaml_list_dash_offset(&lines[*idx].1).is_some() {
                if matches!(tag, Some("map" | "str" | "null" | "scalar")) {
                    return Err("Non-sequence YAML tag on indentless block sequence".into());
                }
                return parse_yaml_block(lines, idx, key_indent, depth + 1);
            }
        }
        return match tag {
            Some("str") => Ok(Value::String(String::new())),
            Some("map") => Ok(Value::Object(serde_json::Map::new())),
            Some("seq") => Ok(Value::Array(Vec::new())),
            _ => Ok(Value::Null),
        };
    }
    parse_yaml_inline_value(v_str, depth + 1)
}

fn parse_yaml_block(
    lines: &[(usize, String)],
    idx: &mut usize,
    min_indent: usize,
    depth: usize,
) -> std::result::Result<Value, String> {
    if depth > 24 {
        return Err("YAML block depth exceeded".into());
    }
    if *idx >= lines.len() || lines[*idx].0 < min_indent {
        return Ok(Value::Null);
    }
    let base_indent = lines[*idx].0;
    let first_text = lines[*idx].1.as_str();
    let (lead_tag, lead_rest) = strip_yaml_node_tag(first_text)?;
    if lead_tag.is_some() && lead_rest.is_empty() {
        *idx += 1;
        if *idx < lines.len() && lines[*idx].0 >= base_indent {
            return parse_yaml_block(lines, idx, base_indent, depth + 1);
        }
        return match lead_tag {
            Some("str") => Ok(Value::String(String::new())),
            Some("map") => Ok(Value::Object(serde_json::Map::new())),
            Some("seq") => Ok(Value::Array(Vec::new())),
            _ => Ok(Value::Null),
        };
    }

    if lead_rest.starts_with('{') || lead_rest.starts_with('[') {
        let v = parse_yaml_inline_value(first_text, depth + 1)?;
        *idx += 1;
        return Ok(v);
    }

    if split_yaml_list_dash_offset(first_text).is_some() {
        let mut arr = Vec::new();
        while *idx < lines.len() {
            let (line_ind, ref text) = lines[*idx];
            if line_ind < base_indent {
                break;
            }
            if line_ind > base_indent {
                return Err("Unexpected indentation inside YAML sequence".into());
            }
            let Some((dash_offset, rest)) = split_yaml_list_dash_offset(text) else {
                break;
            };
            *idx += 1;
            let item_map_indent = base_indent + dash_offset;
            let (item_tag, item_after_tag) = strip_yaml_node_tag(rest)?;
            if rest.is_empty() || (item_tag.is_some() && item_after_tag.is_empty()) {
                if *idx < lines.len() && lines[*idx].0 > base_indent {
                    arr.push(parse_yaml_block(lines, idx, base_indent + 1, depth + 1)?);
                } else {
                    arr.push(match item_tag {
                        Some("str") => Value::String(String::new()),
                        Some("map") => Value::Object(serde_json::Map::new()),
                        Some("seq") => Value::Array(Vec::new()),
                        _ => Value::Null,
                    });
                }
            } else if item_after_tag.starts_with('{') || item_after_tag.starts_with('[') {
                arr.push(parse_yaml_inline_value(rest, depth + 1)?);
            } else if let Some((first_k, first_v_str)) = split_yaml_key_value(item_after_tag, false)? {
                let mut item_map = serde_json::Map::new();
                let first_val =
                    resolve_yaml_mapping_rhs(first_v_str, item_map_indent, lines, idx, depth)?;
                item_map.insert(first_k, first_val);

                while *idx < lines.len() {
                    let (sib_ind, ref sib_text) = lines[*idx];
                    if sib_ind <= base_indent {
                        break;
                    }
                    if sib_ind != item_map_indent || split_yaml_list_dash_offset(sib_text).is_some() {
                        return Err("Inconsistent sibling key indentation in YAML sequence item".into());
                    }
                    let Some((sk, sv_str)) = split_yaml_key_value(sib_text, false)? else {
                        return Err("Invalid mapping entry inside YAML sequence item".into());
                    };
                    *idx += 1;
                    let sval = resolve_yaml_mapping_rhs(sv_str, sib_ind, lines, idx, depth)?;
                    item_map.insert(sk, sval);
                }
                arr.push(Value::Object(item_map));
            } else {
                arr.push(parse_yaml_inline_value(rest, depth + 1)?);
            }
        }
        return Ok(Value::Array(arr));
    }

    if split_yaml_key_value(first_text, false)?.is_some() {
        let mut map = serde_json::Map::new();
        while *idx < lines.len() {
            let (line_ind, ref text) = lines[*idx];
            if line_ind < base_indent {
                break;
            }
            if line_ind > base_indent {
                return Err("Unexpected indentation inside YAML mapping".into());
            }
            if split_yaml_list_dash_offset(text).is_some() {
                break;
            }
            let Some((k, v_str)) = split_yaml_key_value(text, false)? else {
                return Err(format!(
                    "Invalid YAML mapping line: {}",
                    sanitize_bounded_text(text, 40)
                ));
            };
            *idx += 1;
            let val = resolve_yaml_mapping_rhs(v_str, base_indent, lines, idx, depth)?;
            map.insert(k, val);
        }
        return Ok(Value::Object(map));
    }

    let v = parse_yaml_inline_value(first_text, depth + 1)?;
    *idx += 1;
    Ok(v)
}

fn collect_event_buttons_from_ast(node: &Value, known_buttons: &[&str], out: &mut Vec<String>) {
    let push_if_known = |raw: &str, dest: &mut Vec<String>| {
        let clean = sanitize_text(raw.trim().trim_matches('"').trim_matches('\''));
        if known_buttons.iter().any(|k| k.eq_ignore_ascii_case(&clean)) && !dest.contains(&clean) {
            dest.push(clean);
        }
    };
    let push_chord_tokens = |raw: &str, dest: &mut Vec<String>| {
        for tok in raw
            .trim()
            .trim_matches(['[', ']'])
            .split([',', '+'])
            .map(|s| s.trim().trim_matches('"').trim_matches('\''))
            .filter(|s| !s.is_empty())
        {
            let clean = sanitize_text(tok);
            if !dest.contains(&clean) {
                dest.push(clean);
            }
        }
    };

    match node {
        Value::Array(arr) => {
            for item in arr {
                collect_event_buttons_from_ast(item, known_buttons, out);
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                match k.as_str() {
                    "button" | "key" | "code" => {
                        if let Some(s) = v.as_str() {
                            push_if_known(s, out);
                        }
                    }
                    "chord" => match v {
                        Value::String(s) => push_chord_tokens(s, out),
                        Value::Array(arr) => {
                            for item in arr {
                                if let Some(s) = item.as_str() {
                                    push_chord_tokens(s, out);
                                }
                            }
                        }
                        _ => {}
                    },
                    _ => collect_event_buttons_from_ast(v, known_buttons, out),
                }
            }
        }
        _ => {}
    }
}

fn try_parse_inputplumber_chords(yaml: &str) -> std::result::Result<(bool, Vec<Value>), String> {
    let lines = preprocess_yaml_logical_lines(yaml)?;
    if lines.is_empty() {
        return Ok((false, Vec::new()));
    }
    let mut idx = 0usize;
    let doc = parse_yaml_block(&lines, &mut idx, 0, 0)?;
    if idx < lines.len() {
        return Err("Trailing unparsed YAML lines after root document".into());
    }

    let known_buttons = [
        "Guide", "North", "KeyX", "South", "East", "West",
        "QuickAccess", "Keyboard", "Select", "Start",
    ];
    let is_guide_x_combo = |btns: &[String]| -> bool {
        btns.len() >= 2
            && btns.iter().any(|t| t.eq_ignore_ascii_case("Guide"))
            && btns.iter().any(|t| {
                t.eq_ignore_ascii_case("North")
                    || t.eq_ignore_ascii_case("KeyX")
                    || t.eq_ignore_ascii_case("X")
            })
    };

    let single_root_item;
    let mapping_items: &[Value] = match &doc {
        Value::Object(root) => {
            if let Some(m) = root.get("mapping").or_else(|| root.get("mappings")) {
                m.as_array()
                    .ok_or_else(|| "InputPlumber `mapping` field is not a YAML sequence".to_string())?
                    .as_slice()
            } else if root.contains_key("chord")
                || root.contains_key("source_event")
                || root.contains_key("source_events")
                || root.contains_key("target_event")
                || root.contains_key("target_events")
            {
                single_root_item = [doc.clone()];
                &single_root_item
            } else {
                &[]
            }
        }
        Value::Array(arr) => arr.as_slice(),
        Value::Null => &[],
        _ => return Err("InputPlumber capability map root must be a YAML mapping or sequence".into()),
    };

    let mut chords = Vec::new();
    let mut has_guide_x = false;

    for item in mapping_items {
        let Some(obj) = item.as_object() else {
            return Err("InputPlumber mapping entry must be a YAML mapping object".into());
        };
        let source_name = obj
            .get("name")
            .and_then(Value::as_str)
            .map(|s| sanitize_text(s.trim()))
            .filter(|s| !s.is_empty());

        let mut source_buttons = Vec::new();
        for sk in ["source_event", "source_events"] {
            if let Some(sub) = obj.get(sk) {
                collect_event_buttons_from_ast(sub, &known_buttons, &mut source_buttons);
            }
        }

        let mut target_buttons = Vec::new();
        for tk in ["target_event", "target_events"] {
            if let Some(sub) = obj.get(tk) {
                collect_event_buttons_from_ast(sub, &known_buttons, &mut target_buttons);
            }
        }
        if let Some(top_chord) = obj.get("chord") {
            let fake = json!({"chord": top_chord});
            collect_event_buttons_from_ast(&fake, &known_buttons, &mut target_buttons);
        }
        // Note: any other unknown keys on `obj` (metadata, description, fallback_*, triggers, etc.)
        // are deliberately isolated and NEVER merged into `source_buttons` or `target_buttons`!

        if target_buttons.len() >= 2 {
            if is_guide_x_combo(&target_buttons) {
                has_guide_x = true;
            }
            let src_label = source_name
                .clone()
                .or_else(|| source_buttons.first().cloned())
                .unwrap_or_else(|| "mapping".to_string());
            if chords.len() < 8 {
                chords.push(json!({
                    "source": src_label,
                    "source_buttons": source_buttons,
                    "targets": target_buttons,
                }));
            }
        } else if source_buttons.len() >= 2 {
            if target_buttons.is_empty() && is_guide_x_combo(&source_buttons) {
                has_guide_x = true;
            }
            let src_label = source_name.unwrap_or_else(|| source_buttons.join("+"));
            if chords.len() < 8 {
                chords.push(json!({
                    "source": src_label,
                    "source_buttons": source_buttons,
                    "targets": target_buttons,
                }));
            }
        }
    }
    Ok((has_guide_x, chords))
}

#[cfg(test)]
fn parse_inputplumber_chords(yaml: &str) -> (bool, Vec<Value>) {
    try_parse_inputplumber_chords(yaml).unwrap_or((false, Vec::new()))
}

#[cfg(any(test, not(feature = "fixture")))]
fn parse_dbus_introspect_interfaces(xml: &str, prefix: &str) -> Vec<String> {
    let mut out = Vec::new();
    let needle = format!("interface name=\"{prefix}");
    let mut rest = xml;
    while let Some(idx) = rest.find(&needle) {
        let after = &rest[idx + needle.len()..];
        let Some(end) = after.find('"') else {
            break;
        };
        let short = &after[..end];
        if !short.is_empty() && !out.iter().any(|s| s == short) {
            out.push(short.to_string());
        }
        rest = &after[end + 1..];
    }
    out.sort();
    out
}

#[cfg(any(test, not(feature = "fixture")))]
fn parse_upower_device_names(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    let marker = "/org/freedesktop/UPower/devices/";
    let mut rest = raw;
    while let Some(idx) = rest.find(marker) {
        let after = &rest[idx + marker.len()..];
        let end = after
            .find(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-')
            .unwrap_or(after.len());
        let name = &after[..end];
        if (name.starts_with("battery_")
            || name.starts_with("line_power_")
            || name == "DisplayDevice")
            && !out.iter().any(|s| s == name)
        {
            out.push(name.to_string());
        }
        rest = &after[end..];
    }
    out.sort();
    out
}

#[cfg(not(feature = "fixture"))]
fn find_active_user_bus_uid() -> Option<String> {
    let mut uids: Vec<u32> = util::children(Path::new("/run/user"))
        .into_iter()
        .filter_map(|p| {
            let name = p.file_name()?.to_str()?;
            let uid = name.parse::<u32>().ok()?;
            p.join("bus").exists().then_some(uid)
        })
        .collect();
    uids.sort_unstable();
    uids.first().map(|u| u.to_string())
}

#[cfg(feature = "fixture")]
fn probe_dbus_interfaces() -> Value {
    json!({
        "steamos_manager": {
            "user_service": "unavailable",
            "system_interfaces": [],
            "user_interfaces": [],
            "battery_charge_limit1": false,
            "fan_control1": false,
            "tdp_limit1": false,
        },
        "upower": {
            "available": false,
            "devices": [],
        }
    })
}

#[cfg(not(feature = "fixture"))]
fn probe_dbus_interfaces() -> Value {
    let sys_xml = system::command(
        &[
            "busctl".into(),
            "--system".into(),
            "introspect".into(),
            "com.steampowered.SteamOSManager1".into(),
            "/com/steampowered/SteamOSManager1".into(),
            "--xml-interface".into(),
        ],
        Duration::from_secs(2),
        false,
        64 * 1024,
    )
    .unwrap_or_default();
    let system_interfaces =
        parse_dbus_introspect_interfaces(&sys_xml, "com.steampowered.SteamOSManager1.");

    let machine_arg = if unsafe { libc::geteuid() } == 0 {
        find_active_user_bus_uid().map(|uid| format!("--machine={uid}@.host"))
    } else {
        None
    };
    let mut user_svc_args = vec!["systemctl".into(), "--user".into()];
    if let Some(m) = &machine_arg {
        user_svc_args.push(m.clone());
    }
    user_svc_args.extend(["is-active".into(), "steamos-manager.service".into()]);
    let user_service = system::command(&user_svc_args, Duration::from_secs(2), false, 256)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "unavailable".into());

    let mut user_bus_args = vec!["busctl".into(), "--user".into()];
    if let Some(m) = &machine_arg {
        user_bus_args.push(m.clone());
    }
    user_bus_args.extend([
        "introspect".into(),
        "com.steampowered.SteamOSManager1".into(),
        "/com/steampowered/SteamOSManager1".into(),
        "--xml-interface".into(),
    ]);
    let user_xml =
        system::command(&user_bus_args, Duration::from_secs(2), false, 64 * 1024).unwrap_or_default();
    let user_interfaces =
        parse_dbus_introspect_interfaces(&user_xml, "com.steampowered.SteamOSManager1.");

    let upower_raw = system::command(
        &[
            "busctl".into(),
            "--system".into(),
            "call".into(),
            "org.freedesktop.UPower".into(),
            "/org/freedesktop/UPower".into(),
            "org.freedesktop.UPower".into(),
            "EnumerateDevices".into(),
        ],
        Duration::from_secs(2),
        false,
        16 * 1024,
    );
    let (upower_ok, upower_devices) = match upower_raw {
        Ok(raw) => (true, parse_upower_device_names(&raw)),
        Err(_) => (false, Vec::new()),
    };

    json!({
        "steamos_manager": {
            "user_service": user_service,
            "system_interfaces": system_interfaces,
            "user_interfaces": user_interfaces,
            "battery_charge_limit1": user_interfaces.iter().any(|i| i == "BatteryChargeLimit1"),
            "fan_control1": user_interfaces.iter().any(|i| i == "FanControl1"),
            "tdp_limit1": user_interfaces.iter().any(|i| i == "TdpLimit1"),
        },
        "upower": {
            "available": upower_ok,
            "devices": upower_devices,
        }
    })
}

fn sanitize_battery_device_path(real: &Path) -> (String, Option<String>) {
    let raw = real.to_string_lossy();
    let tail = raw
        .split_once("/devices/")
        .map(|(_, rest)| rest)
        .or_else(|| raw.split_once("devices/").map(|(_, rest)| rest))
        .unwrap_or(&raw);
    let mut kept = Vec::new();
    let mut acpi_node = None;
    for seg in tail.split('/').filter(|s| !s.is_empty()) {
        let safe = seg
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '.' | '_' | '-'));
        if !safe || seg.len() > 48 {
            kept.push("<redacted>".to_string());
            continue;
        }
        if seg.starts_with("PNP0C0A:") || seg.starts_with("ACPI0003:") {
            acpi_node = Some(seg.to_string());
        }
        kept.push(seg.to_string());
    }
    (kept.join("/"), acpi_node)
}

fn probe_rw_node(path: &Path) -> Value {
    let exists = path.exists();
    if !exists {
        return json!({"exists": false, "readable": false, "writable": false});
    }
    let readable = fs::File::open(path).is_ok();
    let writable = fs::OpenOptions::new().write(true).open(path).is_ok();
    json!({"exists": true, "readable": readable, "writable": writable})
}

#[cfg(test)]
fn collect_device_capabilities(sys: &Path, proc_root: &Path, rapl_delay: Duration) -> Value {
    let mut ignored = Vec::new();
    collect_device_capabilities_checked(sys, proc_root, rapl_delay, &mut ignored)
}

fn collect_device_capabilities_checked(
    sys: &Path,
    proc_root: &Path,
    rapl_delay: Duration,
    truncated_sections: &mut Vec<String>,
) -> Value {
    // 1. Battery canonical device paths (to verify PNP0C0A:00 vs PNP0C0A:01 for steamos-manager)
    let canonical_sys = fs::canonicalize(sys).ok();
    let mut battery_paths = serde_json::Map::new();
    let mut writable_nodes = serde_json::Map::new();
    for dev in util::children(sys.join("class/power_supply")) {
        let Some(name) = dev.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.starts_with("BAT") {
            continue;
        }
        let safe_name = sanitize_text(name);
        let target = if dev.join("device").exists() {
            dev.join("device")
        } else {
            dev.clone()
        };
        if let Ok(real) = fs::canonicalize(&target) {
            let scoped = canonical_sys
                .as_deref()
                .and_then(|root| real.strip_prefix(root).ok())
                .unwrap_or(real.as_path());
            let (rel, acpi_node) = sanitize_battery_device_path(scoped);
            battery_paths.insert(
                safe_name.clone(),
                json!({"device_path": rel, "acpi_node": acpi_node}),
            );
        }
        for attr in [
            "charge_control_end_threshold",
            "charge_control_start_threshold",
            "charge_behaviour",
        ] {
            let p = dev.join(attr);
            if p.exists() {
                writable_nodes.insert(
                    format!("class/power_supply/{safe_name}/{attr}"),
                    probe_rw_node(&p),
                );
            }
        }
    }

    // 2. Writable node probing on hwmon fan/pwm/charge-limit & acpi platform_profile (never writes)
    let mut hwmon_writable_count = 0usize;
    'hw_writable_loop: for hw in util::children(sys.join("class/hwmon")) {
        let Some(hw_name) = hw.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let safe_hw = sanitize_text(hw_name);
        let chip = read_small_text(&hw.join("name")).unwrap_or_else(|| safe_hw.clone());
        for attr in util::children(&hw) {
            let Some(aname) = attr.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let is_ctrl = aname == "max_battery_charge_level"
                || (aname.starts_with("fan") && aname.ends_with("_target"))
                || (aname.starts_with("pwm") && !aname.contains("_auto_point"));
            if is_ctrl {
                if hwmon_writable_count >= 24 {
                    mark_truncated_section(truncated_sections, "device_capabilities");
                    break 'hw_writable_loop;
                }
                writable_nodes.insert(
                    format!("class/hwmon/{safe_hw}({chip})/{aname}"),
                    probe_rw_node(&attr),
                );
                hwmon_writable_count += 1;
            }
        }
    }
    let profile_path = sys.join("firmware/acpi/platform_profile");
    if profile_path.exists() {
        writable_nodes.insert(
            "firmware/acpi/platform_profile".to_string(),
            probe_rw_node(&profile_path),
        );
    }

    // 3. Whitelisted platform/EC/UCSI drivers, ACPI profile, GPU kernel modules
    let mut platform_drivers = serde_json::Map::new();
    for (bus, drv) in PLATFORM_DRIVERS_TO_PROBE {
        let dir = sys.join("bus").join(bus).join("drivers").join(drv);
        if dir.is_dir() {
            let bound = util::children(&dir)
                .into_iter()
                .filter(|e| {
                    e.file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(|n| !matches!(n, "bind" | "unbind" | "uevent" | "module"))
                })
                .count();
            platform_drivers.insert(drv.to_string(), json!({"present": true, "bound": bound}));
        } else {
            platform_drivers.insert(drv.to_string(), json!({"present": false, "bound": 0}));
        }
    }
    let gpu_modules: Vec<String> = ["amdgpu", "i915", "xe"]
        .iter()
        .filter(|m| sys.join("module").join(m).is_dir())
        .map(|m| m.to_string())
        .collect();
    let platform_profile = json!({
        "current": read_small_text(&profile_path),
        "choices": read_small_text(&sys.join("firmware/acpi/platform_profile_choices")),
    });

    // 4. Intel RAPL delta_w probe (two reads separated by short interval)
    let mut rapl_entries: Vec<(String, PathBuf, Option<u64>, Option<u64>)> = Vec::new();
    for domain in util::children(sys.join("class/powercap")) {
        let Some(dname) = domain.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !dname.starts_with("intel-rapl") || !domain.is_dir() {
            continue;
        }
        let mut scan_dirs = vec![domain.clone()];
        for sub in util::children(&domain) {
            if sub.is_dir() && sub.file_name().and_then(|n| n.to_str()).is_some_and(|s| s.contains(':')) {
                scan_dirs.push(sub);
            }
        }
        for dir in scan_dirs {
            let e_path = dir.join("energy_uj");
            if !e_path.exists() {
                continue;
            }
            if rapl_entries.len() >= 12 {
                mark_truncated_section(truncated_sections, "device_capabilities");
                break;
            }
            let label = read_small_text(&dir.join("name")).unwrap_or_else(|| {
                dir.file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("unknown")
                    .to_string()
            });
            let first = read_small_text(&e_path).and_then(|s| s.parse::<u64>().ok());
            let max_range = read_small_text(&dir.join("max_energy_range_uj"))
                .and_then(|s| s.parse::<u64>().ok());
            rapl_entries.push((label, e_path, first, max_range));
        }
    }
    let mut rapl_probe = Vec::new();
    if !rapl_entries.is_empty() {
        let t0 = Instant::now();
        if !rapl_delay.is_zero() {
            thread::sleep(rapl_delay);
        }
        let dt_s = t0.elapsed().as_secs_f64();
        for (label, e_path, first, max_range) in rapl_entries {
            let second = read_small_text(&e_path).and_then(|s| s.parse::<u64>().ok());
            let (delta_w, wrapped) = match (first, second) {
                (Some(a), Some(b)) if dt_s > 0.0 => {
                    if b >= a {
                        (Some(((b - a) as f64 / 1_000_000.0) / dt_s), false)
                    } else if let Some(max) = max_range.filter(|&m| m > a) {
                        (Some((((max - a) + b) as f64 / 1_000_000.0) / dt_s), true)
                    } else {
                        (None, true)
                    }
                }
                _ => (None, false),
            };
            rapl_probe.push(json!({
                "name": label,
                "readable": first.is_some() && second.is_some(),
                "delta_w": delta_w.map(|w| (w * 100.0).round() / 100.0),
                "wrapped": wrapped,
            }));
        }
    }

    // 5. Privacy-safe IIO IMU, HIDraw ID/descriptor length, and evdev capability summaries
    let mut iio_sensors = Vec::new();
    for dev in util::children(sys.join("bus/iio/devices")) {
        let Some(node) = dev.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !node.starts_with("iio:device") {
            continue;
        }
        if iio_sensors.len() >= 8 {
            mark_truncated_section(truncated_sections, "iio_imu");
            mark_truncated_section(truncated_sections, "input_and_imu");
            break;
        }
        let children = util::children(&dev);
        let has_accel = children.iter().any(|c| {
            c.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|s| s.starts_with("in_accel_"))
        });
        let has_gyro = children.iter().any(|c| {
            c.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|s| s.starts_with("in_anglvel_"))
        });
        iio_sensors.push(json!({
            "node": node,
            "name": read_small_text(&dev.join("name")),
            "has_accel": has_accel,
            "has_gyro": has_gyro,
            "sampling_frequency": read_small_text(&dev.join("sampling_frequency")),
        }));
    }

    let mut hidraw_summary = Vec::new();
    for dev in util::children(sys.join("class/hidraw")) {
        let Some(node) = dev.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !node.starts_with("hidraw") {
            continue;
        }
        if hidraw_summary.len() >= 16 {
            mark_truncated_section(truncated_sections, "evdev_hidraw");
            mark_truncated_section(truncated_sections, "input_and_imu");
            break;
        }
        let uevent = read_small_text(&dev.join("device/uevent")).unwrap_or_default();
        let hid_id = uevent
            .lines()
            .find_map(|l| l.strip_prefix("HID_ID="))
            .map(|s| s.trim().to_string());
        let desc_len = fs::metadata(dev.join("device/report_descriptor"))
            .ok()
            .map(|m| m.len());
        hidraw_summary.push(json!({
            "node": node,
            "hid_id": hid_id,
            "report_descriptor_bytes": desc_len,
        }));
    }

    let mut evdev_summary = Vec::new();
    for ev in util::children(sys.join("class/input")) {
        let Some(node) = ev.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !node.starts_with("event") {
            continue;
        }
        let dev = ev.join("device");
        let vid = read_small_text(&dev.join("id/vendor"));
        let pid = read_small_text(&dev.join("id/product"));
        let bustype = read_small_text(&dev.join("id/bustype"));
        let name = read_small_text(&dev.join("name"));
        let ev_cap = read_small_text(&dev.join("capabilities/ev"));
        let key_cap = read_small_text(&dev.join("capabilities/key"));
        let ff_cap = read_small_text(&dev.join("capabilities/ff")).unwrap_or_default();
        let abs_cap = read_small_text(&dev.join("capabilities/abs")).unwrap_or_default();
        let has_ff = ff_cap.chars().any(|c| c != '0' && !c.is_whitespace());
        let has_abs = abs_cap.chars().any(|c| c != '0' && !c.is_whitespace());
        if !has_ff && !has_abs {
            continue;
        }
        if evdev_summary.len() >= 16 {
            mark_truncated_section(truncated_sections, "evdev_hidraw");
            mark_truncated_section(truncated_sections, "input_and_imu");
            break;
        }
        evdev_summary.push(json!({
            "node": node,
            "name": name,
            "bustype": bustype,
            "vid": vid,
            "pid": pid,
            "has_ff": has_ff,
            "has_abs": has_abs,
            "capabilities": {
                "ev": ev_cap,
                "key": key_cap,
                "abs": (!abs_cap.is_empty()).then_some(abs_cap),
                "ff": (!ff_cap.is_empty()).then_some(ff_cap),
            },
        }));
    }

    // 6. Privacy-safe GPU attribution fdinfo aggregate (never records PID, process name, or Steam ID)
    let mut drm_fd_readable = 0usize;
    let mut fdinfo_parseable = 0usize;
    let mut drivers_seen: Vec<String> = Vec::new();
    let mut engine_fields_seen: Vec<String> = Vec::new();
    let mut scanned_pids = 0usize;
    for entry in util::children(proc_root) {
        if scanned_pids >= 64 {
            break;
        }
        let Some(name) = entry.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        scanned_pids += 1;
        let fdinfo_dir = entry.join("fdinfo");
        for fd_file in util::children(&fdinfo_dir).into_iter().take(32) {
            let Ok(content) = fs::read_to_string(&fd_file) else {
                continue;
            };
            if !content.contains("drm-driver:") {
                continue;
            }
            drm_fd_readable += 1;
            let mut found_driver = false;
            for line in content.lines() {
                if let Some(drv) = line.strip_prefix("drm-driver:") {
                    let drv = drv.trim();
                    if !drv.is_empty() && drv.len() <= 32 {
                        found_driver = true;
                        if !drivers_seen.iter().any(|d| d == drv) {
                            drivers_seen.push(drv.to_string());
                        }
                    }
                } else if line.starts_with("drm-engine-") {
                    if let Some((key, _)) = line.split_once(':') {
                        let key = key.trim();
                        if !key.is_empty()
                            && key.len() <= 40
                            && !engine_fields_seen.iter().any(|e| e == key)
                        {
                            engine_fields_seen.push(key.to_string());
                        }
                    }
                }
            }
            if found_driver {
                fdinfo_parseable += 1;
            }
        }
    }
    drivers_seen.sort();
    engine_fields_seen.sort();

    // 7. Privacy-safe USB bus topology & `removable` classification (detects internal fixed USB devices on Type-C XHCI buses)
    let usb_dir = sys.join("bus/usb/devices");
    let mut usb_devices = Vec::new();
    for entry in util::children(&usb_dir) {
        let Some(node) = entry.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if node.contains(':') || node.starts_with("usb") {
            continue;
        }
        let Some((bus, rest)) = node.split_once('-') else {
            continue;
        };
        if !bus.bytes().all(|b| b.is_ascii_digit())
            || rest.is_empty()
            || !rest.bytes().all(|b| b.is_ascii_digit() || b == b'.')
        {
            continue;
        }
        if usb_devices.len() >= 24 {
            mark_truncated_section(truncated_sections, "usb_devices");
            break;
        }
        let canon = fs::canonicalize(&entry).unwrap_or_else(|_| entry.clone());
        let pci_controller = canon.components().rev().find_map(|comp| {
            let s = comp.as_os_str().to_str()?;
            (s.len() >= 7 && s.contains(':') && s.contains('.')).then(|| sanitize_text(s))
        });
        let vid = read_small_text(&entry.join("idVendor"));
        let pid = read_small_text(&entry.join("idProduct"));
        let dev_class = read_small_text(&entry.join("bDeviceClass"));
        let removable = read_small_text(&entry.join("removable"));
        let product = read_small_text(&entry.join("product"));
        let busnum = bus.parse::<u16>().ok();
        let is_fixed = crate::topology::is_internal_fixed_usb_node(&usb_dir, node);
        usb_devices.push(json!({
            "node": node,
            "busnum": busnum,
            "pci_controller": pci_controller,
            "vid": vid,
            "pid": pid,
            "device_class": dev_class,
            "removable": removable,
            "is_internal_fixed": is_fixed,
            "product": product,
        }));
    }

    // 8. InputPlumber capability-map chord summary (privacy-safe static config probe)
    let mut inputplumber_maps = Vec::new();
    let mut map_dirs = Vec::new();
    if let Some(host_root) = sys.parent() {
        let candidate = host_root.join("usr/share/inputplumber/capability_maps");
        if candidate.is_dir() {
            map_dirs.push(candidate);
        }
        let etc_cand = host_root.join("etc/inputplumber/capability_maps");
        if etc_cand.is_dir() {
            map_dirs.push(etc_cand);
        }
    }
    if !cfg!(feature = "fixture") && map_dirs.is_empty() {
        for raw_dir in [
            "/etc/inputplumber/capability_maps",
            "/usr/share/inputplumber/capability_maps",
        ] {
            let p = PathBuf::from(raw_dir);
            if p.is_dir() {
                map_dirs.push(p);
            }
        }
    }
    let dmi_hint = [
        crate::device_registry::read_dmi_field(sys, "product_name"),
        crate::device_registry::read_dmi_field(sys, "board_name"),
    ]
    .join(" ")
    .to_ascii_lowercase();
    let hint_tokens: Vec<&str> = ["ally", "claw", "legion", "zotac", "ayaneo", "deck"]
        .into_iter()
        .filter(|tok| dmi_hint.contains(tok))
        .collect();
    let mut ip_maps_capped = false;
    for dir in map_dirs {
        if ip_maps_capped {
            break;
        }
        for file in util::children(&dir) {
            let Some(fname) = file.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !(fname.ends_with(".yaml") || fname.ends_with(".yml")) {
                continue;
            }
            let lower_f = fname.to_ascii_lowercase();
            if !hint_tokens.is_empty() && !hint_tokens.iter().any(|tok| lower_f.contains(tok)) {
                continue;
            }
            if inputplumber_maps.len() >= 8 {
                mark_truncated_section(truncated_sections, "inputplumber_maps");
                mark_truncated_section(truncated_sections, "input_and_imu");
                ip_maps_capped = true;
                break;
            }
            let mut has_guide_x_val = Value::Null;
            let mut active_chords = Vec::new();
            let mut parse_error: Option<String> = None;
            match fs::File::open(&file) {
                Ok(f) => {
                    let cap_bytes = 16 * 1024usize;
                    let mut raw_bytes = Vec::new();
                    match std::io::Read::take(f, (cap_bytes + 1) as u64).read_to_end(&mut raw_bytes) {
                        Ok(_) if raw_bytes.len() > cap_bytes => {
                            mark_truncated_section(truncated_sections, "inputplumber_maps");
                            mark_truncated_section(truncated_sections, "input_and_imu");
                            parse_error = Some("capability map exceeds 16 KiB capture cap".into());
                        }
                        Ok(_) => match String::from_utf8(raw_bytes) {
                            Ok(buf) => match try_parse_inputplumber_chords(&buf) {
                                Ok((guide_x, chords)) => {
                                    has_guide_x_val = json!(guide_x);
                                    active_chords = chords;
                                }
                                Err(e) => {
                                    parse_error = Some(sanitize_bounded_text(&e, 128));
                                }
                            },
                            Err(_) => {
                                parse_error = Some("invalid UTF-8 in capability map".into());
                            }
                        },
                        Err(e) => {
                            parse_error = Some(sanitize_bounded_text(&e.to_string(), 128));
                        }
                    }
                }
                Err(e) => {
                    parse_error = Some(sanitize_bounded_text(&e.to_string(), 128));
                }
            }
            let mut entry = json!({
                "file": sanitize_text(fname),
                "has_guide_x_chord": has_guide_x_val,
                "active_chords": active_chords,
            });
            if let Some(err_msg) = parse_error
                && let Some(obj) = entry.as_object_mut()
            {
                obj.insert("parse_error".to_string(), json!(err_msg));
            }
            inputplumber_maps.push(entry);
        }
    }

    let ryzenadj_present = !cfg!(feature = "fixture")
        && (Path::new("/usr/bin/ryzenadj").is_file() || Path::new("/usr/local/bin/ryzenadj").is_file());

    json!({
        "battery_paths": battery_paths,
        "writable_nodes": writable_nodes,
        "platform_drivers": platform_drivers,
        "platform_profile": platform_profile,
        "gpu_modules": gpu_modules,
        "ryzenadj_present": ryzenadj_present,
        "rapl_probe": rapl_probe,
        "usb_devices": usb_devices,
        "input_and_imu": {
            "iio": iio_sensors,
            "hidraw": hidraw_summary,
            "evdev": evdev_summary,
            "inputplumber_maps": inputplumber_maps,
        },
        "gpu_attribution_probe": {
            "drm_fd_readable": drm_fd_readable,
            "fdinfo_parseable": fdinfo_parseable,
            "drivers_seen": drivers_seen,
            "engine_fields_seen": engine_fields_seen,
        }
    })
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

fn probe_backend_logs() -> Vec<String> {
    if cfg!(feature = "fixture") {
        return Vec::new();
    }
    let args = vec![
        "journalctl".to_string(),
        "-u".to_string(),
        "plugin_loader.service".to_string(),
        "-n".to_string(),
        "100".to_string(),
        "-o".to_string(),
        "cat".to_string(),
        "--no-pager".to_string(),
    ];
    let Ok(raw) = system::command(&args, Duration::from_secs(2), false, 24 * 1024) else {
        return Vec::new();
    };
    raw.lines()
        .filter(|line| {
            let lower = line.to_ascii_lowercase();
            lower.contains("power timeline")
                || lower.contains("power-timeline")
                || lower.contains("power_timeline")
        })
        .rev()
        .take(16)
        .map(|line| {
            let trimmed = line.chars().take(160).collect::<String>();
            sanitize_text(&trimmed)
        })
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect()
}

fn file_len(path: &Path) -> u64 {
    fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

fn table_columns(db: &Connection, table: &str) -> Vec<String> {
    let sql = format!("PRAGMA table_info({table})");
    let Ok(mut stmt) = db.prepare(&sql) else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(1)) else {
        return Vec::new();
    };
    let mut cols: Vec<String> = rows.filter_map(|r| r.ok()).collect();
    cols.sort();
    cols
}

fn inspect_storage_operations(runtime_dir: &Path) -> Vec<Value> {
    let path = runtime_dir.join(crate::data_storage::OPERATIONS_FILE);
    let Ok(doc) = util::bounded_json(&path, 262_144) else {
        return Vec::new();
    };
    let mut rows: Vec<&Value> = if let Some(arr) = doc["operations"].as_array() {
        arr.iter().collect()
    } else if let Some(map) = doc["operations"].as_object() {
        map.values().collect()
    } else {
        return Vec::new();
    };
    rows.sort_by(|a, b| {
        let ta = a["created_at"].as_f64().unwrap_or(0.0);
        let tb = b["created_at"].as_f64().unwrap_or(0.0);
        tb.total_cmp(&ta)
    });
    rows.into_iter()
        .take(8)
        .map(|op| {
            let id_short = op["operation_id"]
                .as_str()
                .map(|v| v.chars().take(8).collect::<String>());
            json!({
                "id_prefix": id_short,
                "category": op["category"].clone(),
                "state": op["state"].clone(),
                "categories": op["categories"].clone(),
                "completed_categories": op["completed_categories"].clone(),
                "error": op["error"].as_str().map(|e| sanitize_text(&e.chars().take(180).collect::<String>())),
                "created_at": op["created_at"].clone(),
                "finished_at": op["finished_at"].clone(),
            })
        })
        .collect()
}

fn inspect_access_and_guards(config: &Config) -> Value {
    let euid = unsafe { libc::geteuid() };
    let fan_dir = &config.fan_directory;
    let sail_dir = config.runtime.join("sailing");
    let check_rw = |p: &Path| {
        (
            fs::File::open(p).is_ok(),
            fs::OpenOptions::new().write(true).open(p).is_ok(),
        )
    };
    let steamdeck_hwmons: Vec<PathBuf> = util::children(config.sys_root.join("class/hwmon"))
        .into_iter()
        .filter(|hw| fs::read_to_string(hw.join("name")).is_ok_and(|n| util::is_deck_hwmon_name(&n)))
        .collect();
    let (fan_hwmon_readable, fan_hwmon_writable) = if steamdeck_hwmons.len() == 1 {
        check_rw(&steamdeck_hwmons[0].join("fan1_target"))
    } else {
        (false, false)
    };
    let dev_root = config
        .sys_root
        .parent()
        .map(|p| p.join("dev"))
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| PathBuf::from("/dev"));
    let count_dev = |dir: &Path, prefix: &str| -> (usize, usize) {
        let (mut total, mut readable) = (0usize, 0usize);
        for entry in util::children(dir) {
            if entry
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with(prefix))
            {
                total += 1;
                if fs::File::open(&entry).is_ok() {
                    readable += 1;
                }
            }
        }
        (total, readable)
    };
    let (hidraw_total, hidraw_readable) = count_dev(&dev_root, "hidraw");
    let (evdev_total, evdev_readable) = count_dev(&dev_root.join("input"), "event");
    json!({
        "euid": euid,
        "fan": {
            "state_json_exists": fan_dir.join("state.json").is_file(),
            "heartbeat_exists": fan_dir.join("heartbeat.json").is_file(),
            "owner_lock_exists": fan_dir.join("owner.lock").is_file(),
            "fan1_target_readable": fan_hwmon_readable,
            "fan1_target_writable": fan_hwmon_writable,
            "hwmon_matches": steamdeck_hwmons.len(),
            "hwmon_ambiguous": steamdeck_hwmons.len() > 1,
        },
        "sailing": {
            "recovery_json_exists": sail_dir.join("recovery.json").is_file(),
            "heartbeat_exists": sail_dir.join("heartbeat.json").is_file(),
            "hardware_lock_exists": sail_dir.join("hardware.lock").is_file(),
            "owner_lock_exists": sail_dir.join("owner.lock").is_file(),
        },
        "input_nodes": {
            "hidraw_total": hidraw_total,
            "hidraw_readable": hidraw_readable,
            "evdev_total": evdev_total,
            "evdev_readable": evdev_readable,
        }
    })
}

fn inspect_sqlite_diagnostics(runtime_dir: &Path, configured_max_bytes: u64) -> Value {
    let timeline_path = runtime_dir.join("timeline.sqlite3");
    let timeline_sidecars = json!({
        "journal_bytes": file_len(&runtime_dir.join("timeline.sqlite3-journal")),
        "wal_bytes": file_len(&runtime_dir.join("timeline.sqlite3-wal")),
        "shm_bytes": file_len(&runtime_dir.join("timeline.sqlite3-shm")),
        "lock_exists": runtime_dir.join("timeline.lock").exists(),
    });
    let timeline_info = if timeline_path.is_file() {
        let bytes = file_len(&timeline_path);
        match Connection::open_with_flags(
            &timeline_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        ) {
            Ok(db) => {
                let _ = util::set_busy_timeout(&db, Duration::from_millis(250));
                let user_version: Option<i64> =
                    db.query_row("PRAGMA user_version", [], |r| r.get(0)).ok();
                let journal_mode: Option<String> =
                    db.query_row("PRAGMA journal_mode", [], |r| r.get(0)).ok();
                let page_count: Option<i64> =
                    db.query_row("PRAGMA page_count", [], |r| r.get(0)).ok();
                let page_size: Option<i64> =
                    db.query_row("PRAGMA page_size", [], |r| r.get(0)).ok();
                let max_page_count: Option<i64> =
                    db.query_row("PRAGMA max_page_count", [], |r| r.get(0)).ok();
                let freelist_count: Option<i64> =
                    db.query_row("PRAGMA freelist_count", [], |r| r.get(0)).ok();
                let auto_vacuum: Option<i64> =
                    db.query_row("PRAGMA auto_vacuum", [], |r| r.get(0)).ok();
                let quick_check: Option<String> =
                    db.query_row("PRAGMA quick_check(1)", [], |r| r.get(0)).ok();
                let samples_count: Option<i64> =
                    db.query_row("SELECT COUNT(*) FROM samples", [], |r| r.get(0)).ok();
                let sessions_count: Option<i64> =
                    db.query_row("SELECT COUNT(*) FROM sessions", [], |r| r.get(0)).ok();
                let span: Option<(Option<f64>, Option<f64>)> = db
                    .query_row("SELECT MIN(timestamp), MAX(timestamp) FROM samples", [], |r| {
                        Ok((r.get(0)?, r.get(1)?))
                    })
                    .ok();
                json!({
                    "exists": true,
                    "bytes": bytes,
                    "configured_max_bytes": configured_max_bytes,
                    "sidecars": timeline_sidecars,
                    "user_version": user_version,
                    "journal_mode": journal_mode,
                    "page_count": page_count,
                    "page_size": page_size,
                    "max_page_count": max_page_count,
                    "freelist_count": freelist_count,
                    "auto_vacuum": auto_vacuum,
                    "quick_check": quick_check.map(|v| sanitize_text(&v)),
                    "samples_columns": table_columns(&db, "samples"),
                    "sessions_columns": table_columns(&db, "sessions"),
                    "samples_count": samples_count,
                    "sessions_count": sessions_count,
                    "min_timestamp": span.and_then(|s| s.0),
                    "max_timestamp": span.and_then(|s| s.1),
                    "open_error": null,
                })
            }
            Err(e) => json!({
                "exists": true,
                "bytes": bytes,
                "configured_max_bytes": configured_max_bytes,
                "sidecars": timeline_sidecars,
                "open_error": sanitize_text(&e.to_string()),
            }),
        }
    } else {
        json!({"exists": false, "configured_max_bytes": configured_max_bytes, "sidecars": timeline_sidecars})
    };

    let health_path = runtime_dir.join("battery-health.sqlite3");
    let health_sidecars = json!({
        "journal_bytes": file_len(&runtime_dir.join("battery-health.sqlite3-journal")),
        "wal_bytes": file_len(&runtime_dir.join("battery-health.sqlite3-wal")),
        "shm_bytes": file_len(&runtime_dir.join("battery-health.sqlite3-shm")),
    });
    let health_info = if health_path.is_file() {
        let bytes = file_len(&health_path);
        match Connection::open_with_flags(
            &health_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        ) {
            Ok(db) => {
                let user_version: Option<i64> =
                    db.query_row("PRAGMA user_version", [], |r| r.get(0)).ok();
                let rows: Option<i64> = db
                    .query_row("SELECT COUNT(*) FROM daily_health", [], |r| r.get(0))
                    .ok();
                let mut recent = Vec::new();
                if let Ok(mut stmt) = db.prepare(
                    "SELECT day, observed_at, health_percent, full_capacity, design_capacity, capacity_unit FROM daily_health ORDER BY day DESC LIMIT 7",
                ) {
                    if let Ok(iter) = stmt.query_map([], |r| {
                        Ok(json!({
                            "day": r.get::<_, String>(0)?,
                            "observed_at": r.get::<_, f64>(1)?,
                            "health_percent": r.get::<_, f64>(2)?,
                            "full_capacity": r.get::<_, f64>(3)?,
                            "design_capacity": r.get::<_, f64>(4)?,
                            "capacity_unit": r.get::<_, String>(5)?,
                        }))
                    }) {
                        for item in iter.flatten() {
                            recent.push(item);
                        }
                    }
                }
                json!({
                    "exists": true,
                    "bytes": bytes,
                    "sidecars": health_sidecars,
                    "user_version": user_version,
                    "daily_rows": rows,
                    "recent_daily": recent,
                })
            }
            Err(e) => json!({
                "exists": true,
                "bytes": bytes,
                "sidecars": health_sidecars,
                "open_error": sanitize_text(&e.to_string()),
            }),
        }
    } else {
        json!({"exists": false, "sidecars": health_sidecars})
    };

    let mut backups = Vec::new();
    for entry in util::children(runtime_dir) {
        let Some(name) = entry.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.starts_with("timeline.pre-typed-") && name.ends_with(".sqlite3") {
            let size = file_len(&entry);
            backups.push(json!({"name": sanitize_text(name), "bytes": size}));
        }
    }

    json!({
        "timeline": timeline_info,
        "battery_health": health_info,
        "migration_backups": backups,
        "storage_operations": inspect_storage_operations(runtime_dir),
    })
}

fn sanitize_frontend_context(raw: Option<&Value>) -> Value {
    let Some(obj) = raw.and_then(|v| v.as_object()) else {
        return json!({});
    };
    let locale = obj
        .get("locale")
        .and_then(|v| v.as_str())
        .map(normalize_locale)
        .unwrap_or("en");
    let route = obj
        .get("route")
        .and_then(|v| v.as_str())
        .map(|v| sanitize_bounded_text(clamp_utf8_bytes(v, 4096), 64));
    let ui_prefs = obj
        .get("ui_prefs")
        .map(sanitize_json_value)
        .unwrap_or_else(|| json!({}));
    let frontend_probe = obj
        .get("frontend_probe")
        .map(sanitize_json_value)
        .unwrap_or_else(|| json!({}));
    let user_agent = obj
        .get("user_agent")
        .and_then(|v| v.as_str())
        .map(|v| sanitize_bounded_text(clamp_utf8_bytes(v, 4096), 180));
    let mut recent_errors = Vec::new();
    if let Some(arr) = obj.get("recent_errors").and_then(|v| v.as_array()) {
        for item in arr.iter().rev().take(12).rev() {
            if let Some(m) = item.as_object() {
                let ts = m.get("at").and_then(|v| v.as_f64());
                let source = m
                    .get("source")
                    .and_then(|v| v.as_str())
                    .map(|v| sanitize_bounded_text(clamp_utf8_bytes(v, 4096), 48));
                let message = m
                    .get("message")
                    .and_then(|v| v.as_str())
                    .map(|v| sanitize_bounded_text(clamp_utf8_bytes(v, 4096), 192));
                let stack = m
                    .get("stack")
                    .and_then(|v| v.as_str())
                    .map(|v| sanitize_bounded_text(clamp_utf8_bytes(v, 4096), 256));
                recent_errors.push(json!({
                    "at": ts,
                    "source": source,
                    "message": message,
                    "stack": stack,
                }));
            }
        }
    }
    json!({
        "locale": locale,
        "route": route,
        "ui_prefs": ui_prefs,
        "frontend_probe": frontend_probe,
        "user_agent": user_agent,
        "recent_errors": recent_errors,
    })
}

fn sanitize_gamepads_summary(raw: &Value, truncated_sections: &mut Vec<String>) -> Vec<Value> {
    let Some(list) = raw["devices"].as_array() else {
        return Vec::new();
    };
    if list.len() > 12 {
        mark_truncated_section(truncated_sections, "gamepads");
        mark_truncated_section(truncated_sections, "bug_troubleshooting");
    }
    list.iter()
        .take(12)
        .map(|dev| {
            json!({
                "id": dev["id"].as_str().map(sanitize_text),
                "name": dev["name"].as_str().map(sanitize_text),
                "kind": dev["kind"].as_str().map(sanitize_text),
                "handheld_model": dev["handheld_model"].as_str().map(sanitize_text),
                "vid": dev["vid"].clone(),
                "pid": dev["pid"].clone(),
                "transport": dev["transport"].as_str().map(sanitize_text),
                "battery_pct": dev["battery_pct"].clone(),
                "battery_status": dev["battery_status"].as_str().map(sanitize_text),
                "firmware_version": dev["firmware_version"].as_str().map(sanitize_text),
                "hardware_version": dev["hardware_version"].as_str().map(sanitize_text),
                "capabilities": sanitize_json_value(&dev["capabilities"]),
            })
        })
        .collect()
}

fn is_valid_usb_port_node(node: &str) -> bool {
    let base = node.split_once(':').map(|(b, _)| b).unwrap_or(node);
    let Some((bus, rest)) = base.split_once('-') else {
        return false;
    };
    let Ok(bus_num) = bus.parse::<u16>() else {
        return false;
    };
    if !(1..=99).contains(&bus_num) || rest.is_empty() {
        return false;
    }
    rest.split('.').all(|seg| {
        seg.parse::<u16>()
            .ok()
            .is_some_and(|port| (1..=31).contains(&port))
    })
}

fn sanitize_usb_port_or_text(raw: &str) -> String {
    let trimmed = raw.trim();
    if is_valid_usb_port_node(trimmed) {
        trimmed.to_string()
    } else {
        sanitize_text(raw)
    }
}

fn sanitize_topology_summary(raw: &Value, truncated_sections: &mut Vec<String>) -> Value {
    if !raw.is_object() {
        return json!({});
    }
    let usb = &raw["usb_c"];
    if usb["peripherals"].as_array().is_some_and(|a| a.len() > 12)
        || usb["displays"].as_array().is_some_and(|a| a.len() > 4)
    {
        mark_truncated_section(truncated_sections, "plugin_state");
    }
    let peripherals = usb["peripherals"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .take(12)
                .map(|p| {
                    json!({
                        "usb_path": p["usb_path"].as_str().map(sanitize_usb_port_or_text),
                        "category": p["category"].as_str().map(sanitize_text),
                        "vid": p["vid"].as_str().map(sanitize_text),
                        "pid": p["pid"].as_str().map(sanitize_text),
                        "controller_kind": p["controller_kind"].as_str().map(sanitize_text),
                        "speed_mbps": p["speed_mbps"].clone(),
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let displays = usb["displays"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .take(4)
                .map(|d| {
                    json!({
                        "connector": d["connector"].as_str().map(sanitize_text),
                        "width": d["width"].clone(),
                        "height": d["height"].clone(),
                        "refresh_hz": d["refresh_hz"].clone(),
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    json!({
        "usb_c": {
            "supply_protocol": usb["supply_protocol"].as_str().map(sanitize_text),
            "is_direct_charger": usb["is_direct_charger"].clone(),
            "is_reverse_power": usb["is_reverse_power"].clone(),
            "dock_present": usb["dock"]["present"].as_bool().unwrap_or(!usb["dock"].is_null()),
            "displays": displays,
            "peripherals": peripherals,
        },
        "board": sanitize_json_value(&raw["internal"]["board"]),
        "tf_card_present": !raw["internal"]["tf_card"].is_null(),
        "charge_limit_pct": raw["internal"]["charge_limit_pct"].clone(),
        "bluetooth_devices_count": raw["bluetooth"]["devices"].as_array().map(|a| a.len()).unwrap_or(0),
    })
}

fn sanitize_power_flow_preserving_cores(
    power_flow: &Value,
    truncated_sections: &mut Vec<String>,
) -> Value {
    let mut cleaned = sanitize_json_value(power_flow);
    if let (Some(raw_cores), Some(obj)) = (
        power_flow.get("cores_w").and_then(Value::as_array),
        cleaned.as_object_mut(),
    ) {
        if raw_cores.len() > MAX_PHYSICAL_CORE_ITEMS {
            mark_truncated_section(truncated_sections, "cores_w");
            mark_truncated_section(truncated_sections, "plugin_state");
        }
        let preserved: Vec<Value> = raw_cores
            .iter()
            .take(MAX_PHYSICAL_CORE_ITEMS)
            .map(|v| sanitize_json_value_depth(v, 2))
            .collect();
        obj.insert("cores_w".to_string(), Value::Array(preserved));
    }
    cleaned
}

fn sanitize_power_summary(
    power_info: &Value,
    power_flow: &Value,
    ec_error: Option<&str>,
    snapshot: &Value,
    truncated_sections: &mut Vec<String>,
) -> Value {
    let adapter = if !power_info["adapter"].is_null() {
        sanitize_json_value(&power_info["adapter"])
    } else {
        sanitize_json_value(&power_info["pd"])
    };
    let estimate = if !power_info["estimate"].is_null() {
        sanitize_json_value(&power_info["estimate"])
    } else {
        sanitize_json_value(&power_info["charge_estimate"])
    };
    let battery = &power_info["battery"];
    let health_pct = if !battery["capacity_ratio_percent"].is_null() {
        sanitize_json_value(&battery["capacity_ratio_percent"])
    } else if !battery["system_capacity_percent"].is_null() {
        sanitize_json_value(&battery["system_capacity_percent"])
    } else {
        sanitize_json_value(&battery["health_percent"])
    };
    json!({
        "battery_percent": snapshot["battery_percent"].clone(),
        "battery_w": snapshot["battery_w"].clone(),
        "system_w": snapshot["system_w"].clone(),
        "apu_w": snapshot["apu_w"].clone(),
        "cpu_w": snapshot["cpu_w"].clone(),
        "soc_w": snapshot["soc_w"].clone(),
        "gpu_w": snapshot["gpu_w"].clone(),
        "voltage_v": snapshot["voltage_v"].clone(),
        "current_a": snapshot["current_a"].clone(),
        "apu_source": snapshot["apu_source"].clone(),
        "adapter": adapter.clone(),
        "pd_contract": adapter,
        "estimate": estimate.clone(),
        "charge_estimate": estimate,
        "last_charge": sanitize_json_value(&power_info["last_charge"]),
        "charge_limit_supported": battery["charge_limit_supported"].clone(),
        "sailing_supported": battery["sailing_supported"].clone(),
        "battery": {
            "board_model": battery["board_model"].as_str().map(sanitize_text),
            "pack_layout": battery["pack_layout"].as_str().map(sanitize_text),
            "series_cells": battery["series_cells"].clone(),
            "cycle_count": battery["cycle_count"].clone(),
            "capacity_ratio_percent": sanitize_json_value(&battery["capacity_ratio_percent"]),
            "system_capacity_percent": sanitize_json_value(&battery["system_capacity_percent"]),
            "charge_limit_supported": battery["charge_limit_supported"].clone(),
            "sailing_supported": battery["sailing_supported"].clone(),
        },
        "battery_health_current": health_pct,
        "power_flow": sanitize_power_flow_preserving_cores(power_flow, truncated_sections),
        "ec_error": ec_error.map(sanitize_text),
    })
}

fn mark_truncated_section(trimmed: &mut Vec<String>, section: &str) {
    if !trimmed.iter().any(|s| s == section) {
        trimmed.push(section.to_string());
    }
}

fn serialize_with_truncated(payload: &mut Value, trimmed: &[String]) -> Result<Vec<u8>> {
    payload["truncated_sections"] = json!(trimmed);
    Ok(serde_json::to_vec(payload)?)
}

fn enforce_report_budget(payload: &mut Value) -> Result<Vec<u8>> {
    let bytes = serde_json::to_vec(payload)?;
    if bytes.len() <= MAX_REPORT_BYTES {
        return Ok(bytes);
    }
    let mut trimmed: Vec<String> = payload["truncated_sections"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();

    // 1. Trim backend_logs first
    if let Some(arr) = payload["bug_troubleshooting"]["backend_logs"].as_array_mut()
        && !arr.is_empty()
    {
        arr.clear();
        mark_truncated_section(&mut trimmed, "backend_logs");
    }
    let bytes = serialize_with_truncated(payload, &trimmed)?;
    if bytes.len() <= MAX_REPORT_BYTES {
        return Ok(bytes);
    }

    // 2. Strip frontend error stacks
    if let Some(arr) = payload["bug_troubleshooting"]["frontend"]["recent_errors"].as_array_mut() {
        let mut removed_any = false;
        for item in arr.iter_mut() {
            if let Some(obj) = item.as_object_mut()
                && obj.remove("stack").is_some()
            {
                removed_any = true;
            }
        }
        if removed_any {
            mark_truncated_section(&mut trimmed, "frontend_error_stacks");
        }
    }
    let bytes = serialize_with_truncated(payload, &trimmed)?;
    if bytes.len() <= MAX_REPORT_BYTES {
        return Ok(bytes);
    }

    // 3. Trim verbose input/evdev lists before touching core sysfs entries
    if let Some(obj) = payload["device_capabilities"]["input_and_imu"].as_object_mut() {
        let had_items = obj
            .get("hidraw")
            .and_then(|v| v.as_array())
            .is_some_and(|a| !a.is_empty())
            || obj
                .get("evdev")
                .and_then(|v| v.as_array())
                .is_some_and(|a| !a.is_empty());
        if had_items {
            obj.insert("hidraw".into(), json!([]));
            obj.insert("evdev".into(), json!([]));
            mark_truncated_section(&mut trimmed, "evdev_hidraw");
            mark_truncated_section(&mut trimmed, "input_and_imu");
        }
    }
    let bytes = serialize_with_truncated(payload, &trimmed)?;
    if bytes.len() <= MAX_REPORT_BYTES {
        return Ok(bytes);
    }

    // 4. Progressively shrink sysfs_tree (preserving essential battery/drm/dmi headers longest;
    // gpu_metrics.raw_b64 and gpu_metrics.raw_source are ALWAYS evicted together as an atomic pair!)
    let is_priority_sysfs_key = |k: &str| -> bool {
        k.starts_with("class/power_supply/")
            || (k.starts_with("class/drm/")
                && !k.ends_with(".raw_b64")
                && !k.ends_with(".raw_source"))
            || k.ends_with("/name")
    };
    for target_cap in [80usize, 48, 24, 12, 4, 0] {
        let mut changed = false;
        if let Some(map) = payload["sysfs_tree"].as_object_mut()
            && map.len() > target_cap
        {
            let mut non_prio: Vec<String> = map
                .keys()
                .filter(|k| !is_priority_sysfs_key(k))
                .cloned()
                .collect();
            let mut prio: Vec<String> = map
                .keys()
                .filter(|k| is_priority_sysfs_key(k))
                .cloned()
                .collect();
            non_prio.reverse();
            prio.reverse();
            for k in non_prio.into_iter().chain(prio.into_iter()) {
                if map.len() <= target_cap {
                    break;
                }
                if map.remove(&k).is_some() {
                    changed = true;
                    if let Some(prefix) = k.strip_suffix("/gpu_metrics.raw_b64") {
                        map.remove(&format!("{prefix}/gpu_metrics.raw_source"));
                    } else if let Some(prefix) = k.strip_suffix("/gpu_metrics.raw_source") {
                        map.remove(&format!("{prefix}/gpu_metrics.raw_b64"));
                    }
                }
            }
        }
        if changed {
            mark_truncated_section(&mut trimmed, "sysfs_tree");
        }
        let bytes = serialize_with_truncated(payload, &trimmed)?;
        if bytes.len() <= MAX_REPORT_BYTES {
            return Ok(bytes);
        }
    }

    // 5. Trim dbus_probes if still over MAX_REPORT_BYTES
    if payload["dbus_probes"].is_object() && !payload["dbus_probes"].as_object().unwrap().is_empty() {
        payload["dbus_probes"] = json!({});
        mark_truncated_section(&mut trimmed, "dbus_probes");
    }
    let bytes = serialize_with_truncated(payload, &trimmed)?;
    if bytes.len() <= MAX_REPORT_BYTES {
        return Ok(bytes);
    }

    // 6. Trim usb_devices & remaining device_capabilities if still over MAX_REPORT_BYTES
    if let Some(arr) = payload["device_capabilities"]["usb_devices"].as_array_mut()
        && !arr.is_empty()
    {
        arr.clear();
        mark_truncated_section(&mut trimmed, "usb_devices");
    }
    let bytes = serialize_with_truncated(payload, &trimmed)?;
    if bytes.len() <= MAX_REPORT_BYTES {
        return Ok(bytes);
    }

    if payload["device_capabilities"].is_object() {
        payload["device_capabilities"] = json!({});
        mark_truncated_section(&mut trimmed, "device_capabilities");
    }
    let bytes = serialize_with_truncated(payload, &trimmed)?;
    if bytes.len() <= MAX_REPORT_BYTES {
        return Ok(bytes);
    }

    if payload["bug_troubleshooting"].is_object() {
        payload["bug_troubleshooting"] = json!({});
        mark_truncated_section(&mut trimmed, "bug_troubleshooting");
    }
    let bytes = serialize_with_truncated(payload, &trimmed)?;
    if bytes.len() <= MAX_REPORT_BYTES {
        return Ok(bytes);
    }

    if let Some(ps) = payload["plugin_state"].as_object_mut() {
        ps.remove("hardware_topology");
        ps.remove("power_summary");
        mark_truncated_section(&mut trimmed, "plugin_state");
    }
    let bytes = serialize_with_truncated(payload, &trimmed)?;
    if bytes.len() <= MAX_REPORT_BYTES {
        return Ok(bytes);
    }

    if payload["services"].is_object() {
        payload["services"] = json!({});
        mark_truncated_section(&mut trimmed, "services");
    }
    let bytes = serialize_with_truncated(payload, &trimmed)?;
    if bytes.len() <= MAX_REPORT_BYTES {
        return Ok(bytes);
    }

    if payload["plugin_state"].is_object() {
        payload["plugin_state"] = json!({});
        mark_truncated_section(&mut trimmed, "plugin_state");
    }
    if let Some(plat) = payload["platform"].as_object_mut() {
        plat.remove("cpu_core_ids");
        plat.remove("cpu_package_ids");
        plat.remove("os_release");
        mark_truncated_section(&mut trimmed, "cpu_core_ids");
        mark_truncated_section(&mut trimmed, "platform");
    }
    let bytes = serialize_with_truncated(payload, &trimmed)?;
    if bytes.len() <= MAX_REPORT_BYTES {
        return Ok(bytes);
    }

    // Clamp all remaining top-level & summary/platform string leaves to <= 128 bytes
    fn clamp_remaining_strings(val: &mut Value, cap: usize) {
        match val {
            Value::String(s) => {
                if s.len() > cap {
                    *s = clamp_utf8_bytes(s, cap).to_string();
                }
            }
            Value::Array(arr) => {
                arr.truncate(16);
                for item in arr.iter_mut() {
                    clamp_remaining_strings(item, cap);
                }
            }
            Value::Object(map) => {
                for (_, v) in map.iter_mut() {
                    clamp_remaining_strings(v, cap);
                }
            }
            _ => {}
        }
    }
    clamp_remaining_strings(payload, 128);
    mark_truncated_section(&mut trimmed, "header_fields");
    let bytes = serialize_with_truncated(payload, &trimmed)?;
    if bytes.len() > MAX_REPORT_BYTES {
        return util::error("Diagnostic report exceeds 40 KiB hard ceiling after full truncation");
    }
    Ok(bytes)
}

pub fn normalize_locale(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "zh-tw" | "zh_tw" | "zh-hant" | "zh-hk" | "zh-mo" => "zh-tw",
        "zh-cn" | "zh" | "zh_cn" | "zh-hans" | "zh-sg" | "zh-my" => "zh-cn",
        "pt" | "pt-br" | "pt-pt" => "pt",
        "es" | "es-es" | "es-419" => "es",
        "ja" | "ja-jp" => "ja",
        "ko" | "ko-kr" => "ko",
        _ => "en",
    }
}

struct PageCopy {
    lang: &'static str,
    badge: &'static str,
    title: &'static str,
    subtitle: &'static str,
    step1_title: &'static str,
    download_btn: &'static str,
    step2_title: &'static str,
    email_btn: &'static str,
    copy_email_btn: &'static str,
    issue_btn: &'static str,
    details_toggle: &'static str,
    copy_btn: &'static str,
    copied_msg: &'static str,
    privacy_promise: &'static str,
    email_prompt: &'static str,
    attach_hint: &'static str,
}

fn page_copy(locale: &str) -> PageCopy {
    match normalize_locale(locale) {
        "zh-tw" => PageCopy {
            lang: "zh-TW",
            badge: "Power Timeline v{ver}",
            title: "傳送意見與診斷資料",
            subtitle: "{device} · 此頁面僅暫時開放給同一區域網路內的裝置",
            step1_title: "第 1 步 · 下載診斷檔案",
            download_btn: "下載診斷檔案（{size}）",
            step2_title: "第 2 步 · 將檔案寄給開發者",
            email_btn: "開啟電子郵件應用程式傳送回報",
            copy_email_btn: "複製電子郵件地址",
            issue_btn: "前往 GitHub 提交 Issue",
            details_toggle: "檢視報告概要 / 複製文字（選填）",
            copy_btn: "複製文字摘要",
            copied_msg: "已複製到剪貼簿",
            privacy_promise: "資料已完成去識別化處理。我們不會蒐集 Steam 帳號、序號、UUID、MAC 位址、Wi-Fi 資訊、遊戲記錄或原始取樣明細。",
            email_prompt: "請在此描述您遇到的問題或新機型表現：",
            attach_hint: "（請在郵件中附上剛下載的診斷檔案：{file}）",
        },
        "zh-cn" => PageCopy {
            lang: "zh-CN",
            badge: "Power Timeline v{ver}",
            title: "问题与设备反馈",
            subtitle: "{device} · 仅当前局域网临时有效",
            step1_title: "第 1 步 · 下载诊断文件",
            download_btn: "下载诊断文件（{size}）",
            step2_title: "第 2 步 · 将文件发给开发者",
            email_btn: "打开邮件应用发送反馈",
            copy_email_btn: "复制邮箱",
            issue_btn: "前往 GitHub 提交 Issue",
            details_toggle: "查看报告概要 / 复制文字（可选）",
            copy_btn: "复制文字摘要",
            copied_msg: "已复制到剪贴板",
            privacy_promise: "数据已经过脱敏，我们不会采集 Steam 账号、序列号、UUID、MAC 地址、Wi-Fi 信息、游戏记录或原始采样明细。",
            email_prompt: "请在此描述您遇到的问题或新机型表现：",
            attach_hint: "（请在邮件中附上刚下载的诊断文件：{file}）",
        },
        "pt" => PageCopy {
            lang: "pt",
            badge: "Power Timeline v{ver}",
            title: "Enviar Feedback e Diagnóstico",
            subtitle: "{device} · Temporário na sua rede local",
            step1_title: "Passo 1 · Baixar o arquivo de diagnóstico",
            download_btn: "Baixar Arquivo ({size})",
            step2_title: "Passo 2 · Enviar ao desenvolvedor",
            email_btn: "Enviar Feedback por E-mail",
            copy_email_btn: "Copiar e-mail",
            issue_btn: "Abrir Issue no GitHub",
            details_toggle: "Ver resumo técnico / copiar texto (opcional)",
            copy_btn: "Copiar Resumo",
            copied_msg: "Copiado para a área de transferência",
            privacy_promise: "Os dados são anonimizados — não coletamos contas Steam, números de série, UUIDs, endereços MAC, Wi-Fi, histórico de jogos ou amostras brutas.",
            email_prompt: "Descreva aqui o problema ou comportamento do dispositivo:",
            attach_hint: "(Anexe o arquivo baixado: {file})",
        },
        "es" => PageCopy {
            lang: "es",
            badge: "Power Timeline v{ver}",
            title: "Enviar Comentarios y Diagnóstico",
            subtitle: "{device} · Acceso temporal en tu red local",
            step1_title: "Paso 1 · Descargar archivo de diagnóstico",
            download_btn: "Descargar Archivo ({size})",
            step2_title: "Paso 2 · Enviarlo al desarrollador",
            email_btn: "Enviar por Correo Electrónico",
            copy_email_btn: "Copiar correo",
            issue_btn: "Abrir Issue en GitHub",
            details_toggle: "Ver resumen técnico / copiar texto (opcional)",
            copy_btn: "Copiar Resumen",
            copied_msg: "Copiado al portapapeles",
            privacy_promise: "Los datos están anonimizados: no recopilamos cuentas Steam, números de serie, UUID, direcciones MAC, Wi-Fi, historial de juegos ni muestras sin procesar.",
            email_prompt: "Describe aquí el error o comportamiento del dispositivo:",
            attach_hint: "(Adjunta el archivo descargado: {file})",
        },
        "ja" => PageCopy {
            lang: "ja",
            badge: "Power Timeline v{ver}",
            title: "フィードバックと診断ファイル",
            subtitle: "{device} · 同一 LAN 内の一時ページ",
            step1_title: "ステップ 1 · 診断ファイルを保存",
            download_btn: "診断ファイルをダウンロード（{size}）",
            step2_title: "ステップ 2 · 開発者へ送信",
            email_btn: "メールアプリで送信",
            copy_email_btn: "アドレスをコピー",
            issue_btn: "GitHub Issue を開く",
            details_toggle: "技術概要を表示・コピー（任意）",
            copy_btn: "要約をコピー",
            copied_msg: "コピーしました",
            privacy_promise: "データは匿名化済みです。Steam アカウント、シリアル番号、UUID、MAC アドレス、Wi-Fi 情報、プレイ履歴、生サンプルは収集しません。",
            email_prompt: "発生した不具合や機器の状況をここにご記入ください：",
            attach_hint: "（保存した診断ファイルを添付してください: {file}）",
        },
        "ko" => PageCopy {
            lang: "ko",
            badge: "Power Timeline v{ver}",
            title: "피드백 및 진단 파일 전송",
            subtitle: "{device} · 같은 Wi-Fi 임시 페이지",
            step1_title: "1단계 · 진단 파일 다운로드",
            download_btn: "진단 파일 다운로드 ({size})",
            step2_title: "2단계 · 개발자에게 전송",
            email_btn: "이메일 앱으로 보내기",
            copy_email_btn: "이메일 복사",
            issue_btn: "GitHub 이슈 열기",
            details_toggle: "기술 요약 보기 / 텍스트 복사 (선택)",
            copy_btn: "요약 복사",
            copied_msg: "클립보드에 복사되었습니다",
            privacy_promise: "데이터는 비식별화되었으며 Steam 계정, 시리얼 번호, UUID, MAC 주소, Wi-Fi 정보, 게임 기록 및 원본 샘플은 수집하지 않습니다.",
            email_prompt: "발생한 문제나 기기 동작을 여기에 설명해 주세요:",
            attach_hint: "(다운로드한 진단 파일을 첨부해 주세요: {file})",
        },
        _ => PageCopy {
            lang: "en",
            badge: "Power Timeline v{ver}",
            title: "Send Feedback & Diagnostics",
            subtitle: "{device} · Temporary local network page",
            step1_title: "Step 1 · Download the diagnostic file",
            download_btn: "Download Diagnostic File ({size})",
            step2_title: "Step 2 · Send it to the developer",
            email_btn: "Open Mail App to Send Feedback",
            copy_email_btn: "Copy email",
            issue_btn: "Open GitHub Issue",
            details_toggle: "View technical summary / copy text (optional)",
            copy_btn: "Copy Summary Text",
            copied_msg: "Copied to clipboard",
            privacy_promise: "Data is sanitized — we do not collect Steam accounts, serial numbers, UUIDs, MAC addresses, Wi-Fi details, game history, or raw usage samples.",
            email_prompt: "Please describe the bug or device behavior here:",
            attach_hint: "(Please attach the downloaded file: {file})",
        },
    }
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
    let bounded_body: String = body.chars().take(MAX_MAILTO_BODY_CHARS).collect();
    format!(
        "mailto:{FEEDBACK_EMAIL}?subject={}&body={}",
        url_encode(subject),
        url_encode(&bounded_body)
    )
}

pub fn build_prefilled_issue_url(title: &str, body: &str) -> String {
    let bounded_body: String = body.chars().take(MAX_MAILTO_BODY_CHARS).collect();
    format!(
        "{FEEDBACK_ISSUE_URL}?title={}&body={}",
        url_encode(title),
        url_encode(&bounded_body)
    )
}

#[derive(Clone, Debug, Default)]
pub struct MinimalHardwareProfile {
    pub board_vendor: String,
    pub board_name: String,
    pub product_name: String,
    pub os_id: String,
    pub os_ver: String,
    pub power_path: String,
    pub gpu_metrics_kind: String,
    pub missing_mask: String,
}

pub fn collect_minimal_hardware_profile(
    sys_root: &Path,
    os_release_path: &Path,
    snapshot: &Value,
    thermal_snapshot: &Value,
) -> MinimalHardwareProfile {
    let dmi_dir = sys_root.join("class/dmi/id");
    let board_vendor = read_small_text(&dmi_dir.join("board_vendor"))
        .or_else(|| read_small_text(&dmi_dir.join("sys_vendor")))
        .unwrap_or_default();
    let board_name = read_small_text(&dmi_dir.join("board_name")).unwrap_or_default();
    let product_name = read_small_text(&dmi_dir.join("product_name")).unwrap_or_default();
    let os_rel = parse_os_release(os_release_path);
    let os_id = os_rel.get("ID").cloned().unwrap_or_default();
    let os_ver = os_rel
        .get("VERSION_ID")
        .or_else(|| os_rel.get("BUILD_ID"))
        .cloned()
        .unwrap_or_default();

    let has_battery = num(&snapshot["battery_percent"]).is_some();
    let has_battery_w = num(&snapshot["battery_w"]).is_some();
    let has_apu_w = num(&snapshot["apu_w"]).is_some();
    let has_fan_rpm = num(&thermal_snapshot["fan_rpm"]).is_some();

    let apu_src = text(&snapshot["apu_source"]);
    let power_path = if has_battery_w {
        "battery_sensor".to_string()
    } else if apu_src.contains("rapl") || sys_root.join("class/powercap/intel-rapl:0").exists() {
        "rapl".to_string()
    } else if has_apu_w {
        "apu_only".to_string()
    } else {
        "none".to_string()
    };

    let mut gpu_metrics_kind = "none".to_string();
    for card in util::children(sys_root.join("class/drm")) {
        let Some(cname) = card.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !cname.starts_with("card") || cname.contains('-') {
            continue;
        }
        let metrics_path = card.join("device/gpu_metrics");
        if metrics_path.exists() {
            if let Ok(mut f) = fs::File::open(&metrics_path) {
                let mut hdr = [0u8; 4];
                if f.read_exact(&mut hdr).is_ok() {
                    gpu_metrics_kind = format!("gpu_metrics_v{}.{}", hdr[2], hdr[3]);
                    break;
                }
            }
            gpu_metrics_kind = "gpu_metrics".to_string();
            break;
        }
        gpu_metrics_kind = "drm".to_string();
    }

    let mut missing = Vec::new();
    if !has_battery {
        missing.push("battery_percent");
    }
    if !has_battery_w {
        missing.push("battery_w");
    }
    if !has_apu_w {
        missing.push("apu_w");
    }
    if !has_fan_rpm {
        missing.push("fan_rpm");
    }
    let missing_mask = if missing.is_empty() {
        "none".to_string()
    } else {
        missing.join(",")
    };

    MinimalHardwareProfile {
        board_vendor,
        board_name,
        product_name,
        os_id,
        os_ver,
        power_path,
        gpu_metrics_kind,
        missing_mask,
    }
}

pub struct DiagnosticRuntimeContext {
    pub locale: String,
    pub fan_status: Value,
    pub sailing_status: Value,
    pub gamepads: Value,
    pub updater_status: Value,
    pub power_info: Value,
    pub power_flow: Value,
    pub ec_error: Option<String>,
    pub sensor_selection: Value,
    pub hardware_topology: Value,
    pub db_io_stats: Value,
    pub engine_errors: Value,
    pub frontend_context: Option<Value>,
    pub host_diagnostics: Option<Value>,
}

impl Default for DiagnosticRuntimeContext {
    fn default() -> Self {
        Self {
            locale: "en".into(),
            fan_status: json!({}),
            sailing_status: json!({}),
            gamepads: json!({}),
            updater_status: json!({}),
            power_info: json!({}),
            power_flow: json!({}),
            ec_error: None,
            sensor_selection: json!({}),
            hardware_topology: json!({}),
            db_io_stats: json!({}),
            engine_errors: json!({}),
            frontend_context: None,
            host_diagnostics: None,
        }
    }
}

#[derive(Clone, Debug)]
pub struct DiagnosticReport {
    pub report_id: String,
    pub filename: String,
    pub saved_path: PathBuf,
    pub json_bytes: Vec<u8>,
    pub generated_at: f64,
    pub locale: String,
    pub summary: Value,
    pub mailto_url: String,
    pub text_summary: String,
    pub cloud_code: Option<String>,
    pub cloud_category: Option<String>,
}

impl DiagnosticReport {
    pub fn to_api_value(&self) -> Value {
        json!({
            "report_id": self.report_id,
            "filename": self.filename,
            "saved_path": self.saved_path.display().to_string(),
            "size_bytes": self.json_bytes.len(),
            "generated_at": self.generated_at,
            "locale": self.locale,
            "feedback_email": FEEDBACK_EMAIL,
            "issue_url": FEEDBACK_ISSUE_URL,
            "mailto_url": self.mailto_url,
            "text_summary": self.text_summary,
            "privacy_excluded": PRIVACY_EXCLUDED,
            "cloud_code": self.cloud_code,
            "cloud_category": self.cloud_category,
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
    ctx: &DiagnosticRuntimeContext,
) -> Result<DiagnosticReport> {
    collect_report_with_options(
        config,
        os_release_path,
        downloads_dir,
        snapshot,
        thermal_snapshot,
        storage_usage,
        recorder_status,
        failure,
        timestamp,
        ctx,
        true,
        None,
    )
}

pub fn collect_report_with_options(
    config: &Config,
    os_release_path: &Path,
    downloads_dir: &Path,
    snapshot: &Value,
    thermal_snapshot: &Value,
    storage_usage: &Value,
    recorder_status: &str,
    failure: Option<&str>,
    timestamp: f64,
    ctx: &DiagnosticRuntimeContext,
    save_to_disk: bool,
    upload_category: Option<&str>,
) -> Result<DiagnosticReport> {
    let sys = &config.sys_root;
    let proc = &config.proc_root;
    let locale = normalize_locale(&ctx.locale).to_string();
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
    let mut truncated_categories = Vec::new();
    let mut initial_truncated_sections: Vec<String> = Vec::new();

    let mut power_supply_count = 0usize;
    let mut has_power_now = false;
    let mut has_current_now = false;
    {
        let mut col = CategoryCollector::new(&mut sysfs_tree, &mut truncated_categories, "power_supply");
        for dev in util::children(sys.join("class/power_supply")) {
            let Some(dev_name) = dev.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let safe_dev = sanitize_text(dev_name);
            power_supply_count += 1;
            for field in POWER_SUPPLY_FIELDS {
                if let Some(val) = read_small_text(&dev.join(field)) {
                    if field == "power_now" {
                        has_power_now = true;
                    }
                    if field == "current_now" {
                        has_current_now = true;
                    }
                    col.insert(format!("class/power_supply/{safe_dev}/{field}"), Some(val));
                }
            }
        }
    }

    let mut hwmon_names = Vec::new();
    {
        let mut col = CategoryCollector::new(&mut sysfs_tree, &mut truncated_categories, "hwmon");
        for hwmon in util::children(sys.join("class/hwmon")) {
            let Some(hw_name) = hwmon.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let safe_hw = sanitize_text(hw_name);
            if let Some(chip) = read_small_text(&hwmon.join("name")) {
                hwmon_names.push(chip.clone());
                col.insert(format!("class/hwmon/{safe_hw}/name"), Some(chip));
            }
            for attr in util::children(&hwmon) {
                let Some(attr_name) = attr.file_name().and_then(|n| n.to_str()) else {
                    continue;
                };
                if attr_name != "name" && is_hwmon_attr(attr_name) {
                    col.insert(
                        format!("class/hwmon/{safe_hw}/{attr_name}"),
                        read_small_text(&attr),
                    );
                }
            }
        }
    }

    {
        let mut col = CategoryCollector::new(&mut sysfs_tree, &mut truncated_categories, "thermal");
        for zone in util::children(sys.join("class/thermal")) {
            let Some(zname) = zone.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !zname.starts_with("thermal_zone") {
                continue;
            }
            for field in ["type", "temp"] {
                col.insert(
                    format!("class/thermal/{zname}/{field}"),
                    read_small_text(&zone.join(field)),
                );
            }
        }
    }

    let mut powercap_count = 0usize;
    {
        let mut col = CategoryCollector::new(&mut sysfs_tree, &mut truncated_categories, "powercap");
        for domain in util::children(sys.join("class/powercap")) {
            let Some(dname) = domain.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !domain.is_dir() {
                continue;
            }
            powercap_count += 1;
            let safe_d = sanitize_text(dname);
            for field in POWERCAP_FIELDS {
                col.insert(
                    format!("class/powercap/{safe_d}/{field}"),
                    read_small_text(&domain.join(field)),
                );
            }
            for sub in util::children(&domain) {
                if !sub.is_dir() {
                    continue;
                }
                let Some(sname) = sub.file_name().and_then(|n| n.to_str()) else {
                    continue;
                };
                if !sname.contains(':') {
                    continue;
                }
                let safe_s = sanitize_text(sname);
                for field in POWERCAP_FIELDS {
                    col.insert(
                        format!("class/powercap/{safe_d}/{safe_s}/{field}"),
                        read_small_text(&sub.join(field)),
                    );
                }
            }
        }
    }

    let mut drm_vendors = Vec::new();
    let mut saw_gpu_metrics_over_cap = false;
    {
        let mut col = CategoryCollector::new(&mut sysfs_tree, &mut truncated_categories, "drm");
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
                col.insert(format!("class/drm/{cname}/device/vendor"), Some(vendor));
            }
            for field in &DRM_FIELDS[1..] {
                col.insert(
                    format!("class/drm/{cname}/device/{field}"),
                    read_small_text(&dev.join(field)),
                );
            }
            if let Ok(drv_link) = fs::read_link(dev.join("driver")) {
                if let Some(drv_name) = drv_link.file_name().and_then(|n| n.to_str()) {
                    col.insert(
                        format!("class/drm/{cname}/device/driver"),
                        Some(sanitize_text(drv_name)),
                    );
                }
            }
            col.insert(
                format!("class/drm/{cname}/device/power/runtime_status"),
                read_small_text(&dev.join("power/runtime_status")),
            );
            let metrics_path = dev.join("gpu_metrics");
            if metrics_path.exists() {
                let burst_delay = if cfg!(test) || cfg!(feature = "fixture") {
                    Duration::ZERO
                } else {
                    Duration::from_millis(20)
                };
                let (decoded_summary, raw_b64, over_capture_cap) =
                    capture_gpu_metrics_bundle_checked(&metrics_path, burst_delay);
                let header_val = gpu_metrics_header(&metrics_path);
                let header_over_cap = header_val
                    .as_deref()
                    .is_some_and(|h| h.contains("capture_truncated=true"));
                if over_capture_cap || header_over_cap {
                    saw_gpu_metrics_over_cap = true;
                    mark_truncated_section(&mut initial_truncated_sections, "gpu_metrics_raw");
                }
                col.insert(
                    format!("class/drm/{cname}/device/gpu_metrics.header"),
                    header_val,
                );
                col.insert(
                    format!("class/drm/{cname}/device/gpu_metrics.decoded"),
                    decoded_summary,
                );
                if let Some(raw_b64_val) = raw_b64 {
                    let raw_source = {
                        #[cfg(any(test, feature = "fixture"))]
                        {
                            read_small_text(&dev.join("gpu_metrics.raw_source"))
                                .filter(|s| !s.is_empty())
                                .unwrap_or_else(|| "captured_sysfs".to_string())
                        }
                        #[cfg(not(any(test, feature = "fixture")))]
                        {
                            "captured_sysfs".to_string()
                        }
                    };
                    col.insert_pair(
                        format!("class/drm/{cname}/device/gpu_metrics.raw_b64"),
                        raw_b64_val,
                        format!("class/drm/{cname}/device/gpu_metrics.raw_source"),
                        raw_source,
                    );
                }
            }
        }
    }
    if saw_gpu_metrics_over_cap && !truncated_categories.iter().any(|c| c == "gpu_metrics_raw") {
        truncated_categories.push("gpu_metrics_raw".to_string());
    }

    {
        let mut col = CategoryCollector::new(&mut sysfs_tree, &mut truncated_categories, "typec");
        for port in util::children(sys.join("class/typec")) {
            let Some(pname) = port.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let safe_p = sanitize_text(pname);
            for field in TYPEC_FIELDS {
                col.insert(
                    format!("class/typec/{safe_p}/{field}"),
                    read_small_text(&port.join(field)),
                );
            }
        }
    }

    let device_name = dmi
        .get("product_name")
        .or_else(|| dmi.get("board_name"))
        .map(|s| sanitize_bounded_text(s, 160))
        .unwrap_or_else(|| "Unknown Linux Device".into());
    let os_name = os_release
        .get("PRETTY_NAME")
        .or_else(|| os_release.get("NAME"))
        .map(|s| sanitize_bounded_text(s, 160))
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

    let snapshot_errors = snapshot
        .get("errors")
        .map(sanitize_json_value)
        .unwrap_or_else(|| json!({}));
    let mut db_diagnostics = inspect_sqlite_diagnostics(&config.runtime, config.max_bytes);
    if let Some(obj) = db_diagnostics.as_object_mut() {
        obj.insert("io_stats".to_string(), sanitize_json_value(&ctx.db_io_stats));
    }
    let frontend_ctx = sanitize_frontend_context(ctx.frontend_context.as_ref());
    let frontend_error_count = frontend_ctx["recent_errors"]
        .as_array()
        .map(|a| a.len())
        .unwrap_or(0);
    let backend_logs = probe_backend_logs();
    let updater_diag = json!({
        "current_version": sanitize_json_value(&ctx.updater_status["current_version"]),
        "highest_seen_version": sanitize_json_value(&ctx.updater_status["highest_seen_version"]),
        "last_source": sanitize_json_value(&ctx.updater_status["last_source"]),
        "last_error": ctx.updater_status["last_error"].as_str().map(sanitize_text),
        "restart_required": ctx.updater_status["restart_required"].clone(),
        "has_custom_mirror": !text(&ctx.updater_status["mirror_prefix"]).is_empty(),
        "attempts": sanitize_json_value(&ctx.updater_status["attempts"]),
    });
    let storage_summary = json!({
        "total_bytes": storage_usage.get("total_bytes").cloned().unwrap_or(Value::Null),
        "limit_bytes": config.max_bytes,
        "categories": sanitize_json_value(storage_usage.get("categories").unwrap_or(&json!([]))),
    });
    let (cpu_core_ids, cpu_core_ids_truncated) = collect_cpu_core_ids(&sys);
    let (cpu_package_ids, cpu_pkg_ids_truncated) = collect_cpu_package_ids(&sys);
    if cpu_core_ids_truncated || cpu_pkg_ids_truncated {
        mark_truncated_section(&mut initial_truncated_sections, "cpu_core_ids");
        mark_truncated_section(&mut initial_truncated_sections, "platform");
    }
    let device_capabilities = collect_device_capabilities_checked(
        &sys,
        &config.proc_root,
        if cfg!(test) || cfg!(feature = "fixture") {
            Duration::ZERO
        } else {
            Duration::from_millis(80)
        },
        &mut initial_truncated_sections,
    );
    let hardware_topology =
        sanitize_topology_summary(&ctx.hardware_topology, &mut initial_truncated_sections);
    let gamepads_summary =
        sanitize_gamepads_summary(&ctx.gamepads, &mut initial_truncated_sections);
    let power_summary = sanitize_power_summary(
        &ctx.power_info,
        &ctx.power_flow,
        ctx.ec_error.as_deref(),
        snapshot,
        &mut initial_truncated_sections,
    );
    let host_diag = ctx
        .host_diagnostics
        .as_ref()
        .map(sanitize_json_value)
        .unwrap_or_else(|| json!({}));
    let decky_version = host_diag["decky_version"]
        .as_str()
        .map(|s| sanitize_bounded_text(s, 128))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "unknown".to_string());

    let sysfs_truncated = !truncated_categories.is_empty();
    let summary_embed = json!({
        "device_name": device_name,
        "os_name": os_name,
        "kernel": kernel,
        "cpu_model": cpu_model,
        "plugin_version": env!("CARGO_PKG_VERSION"),
        "hwmon_count": hwmon_names.len(),
        "power_supply_count": power_supply_count,
        "powercap_count": powercap_count,
        "missing_sensors": missing_sensors,
        "frontend_error_count": frontend_error_count,
        "backend_log_count": backend_logs.len(),
        "recorder_status": recorder_status,
    });
    let mut payload = json!({
        "schema_version": 2,
        "generated_at": timestamp,
        "summary": summary_embed,
        "generated_at_utc": iso_time,
        "plugin_version": env!("CARGO_PKG_VERSION"),
        "decky_version": decky_version,
        "locale": locale,
        "feedback_email": FEEDBACK_EMAIL,
        "privacy_excluded": PRIVACY_EXCLUDED,
        "truncated_sections": initial_truncated_sections,
        "platform": {
            "arch": std::env::consts::ARCH,
            "kernel": kernel,
            "os_release": os_release,
            "dmi": dmi,
            "cpu_model": cpu_model,
            "cpu_cores": cpu_cores,
            "physical_cores": crate::telemetry::count_physical_cpu_cores(&sys, Some(&config.proc_root)),
            "cpu_core_ids": cpu_core_ids,
            "cpu_package_ids": cpu_package_ids,
        },
        "sysfs_tree": sysfs_tree,
        "sysfs_truncated": sysfs_truncated,
        "truncated_categories": truncated_categories,
        "services": probe_services(),
        "dbus_probes": probe_dbus_interfaces(),
        "device_capabilities": device_capabilities,
        "plugin_state": {
            "recorder_status": recorder_status,
            "failure": failure.map(sanitize_text),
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
            "engine_errors": sanitize_json_value(&ctx.engine_errors),
            "sensor_selection": sanitize_json_value(&ctx.sensor_selection),
            "hardware_topology": hardware_topology,
            "power_summary": power_summary,
            "storage": storage_summary,
        },
        "bug_troubleshooting": {
            "database": db_diagnostics,
            "fan_status": sanitize_json_value(&ctx.fan_status),
            "sailing_status": sanitize_json_value(&ctx.sailing_status),
            "access_and_guards": inspect_access_and_guards(config),
            "gamepads": gamepads_summary,
            "updater": updater_diag,
            "host": host_diag,
            "frontend": frontend_ctx,
            "backend_logs": backend_logs,
        }
    });

    if let Some(cat) = upload_category {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert(
                "upload_context".to_string(),
                json!({
                    "category": cat,
                    "plugin_version": env!("CARGO_PKG_VERSION"),
                }),
            );
        }
    }
    let json_bytes = enforce_report_budget(&mut payload)?;
    let slug = sanitize_slug(&device_name);
    let base_filename = format!("power-timeline-diag-{slug}-{compact_time}.json");
    let (filename, saved_path) = if save_to_disk {
        let saved = save_report_file(downloads_dir, &config.runtime, &base_filename, &json_bytes)?;
        let actual_name = saved
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&base_filename)
            .to_string();
        (actual_name, saved)
    } else {
        (base_filename, PathBuf::new())
    };

    let missing_label = if missing_sensors.is_empty() {
        "none".to_string()
    } else {
        missing_sensors.join(", ")
    };
    let db_ver = db_diagnostics["timeline"]["user_version"]
        .as_i64()
        .map(|v| format!("v{v}"))
        .unwrap_or_else(|| "none".into());
    let backup_cnt = db_diagnostics["migration_backups"]
        .as_array()
        .map(|a| a.len())
        .unwrap_or(0);
    let text_summary = format!(
        "Power Timeline v{} Diagnostic Summary\nDevice: {} | OS: {}\nKernel: {}\nCPU: {}\nDRM: {} | Hwmon: {}\nPower Supplies: {} | Powercap: {}\nRecorder: {} | Failure: {}\nDB: {} (backups: {}) | Frontend Errors: {} | Backend Logs: {}\nMissing Sensors: {}",
        env!("CARGO_PKG_VERSION"),
        device_name,
        os_name,
        kernel,
        cpu_model.as_deref().unwrap_or("unknown"),
        if drm_vendors.is_empty() { "none".into() } else { drm_vendors.join(", ") },
        if hwmon_names.is_empty() { "none".into() } else { hwmon_names.join(", ") },
        power_supply_count,
        powercap_count,
        recorder_status,
        failure.map(sanitize_text).unwrap_or_else(|| "none".into()),
        db_ver,
        backup_cnt,
        frontend_error_count,
        backend_logs.len(),
        missing_label,
    );

    let copy = page_copy(&locale);
    let subject = format!(
        "[PowerTimeline] {} (v{}) Feedback",
        device_name,
        env!("CARGO_PKG_VERSION")
    );
    let short_body = format!(
        "{}\n\n---\n{}\nDevice: {} | OS: {} | Plugin: v{}\nRecorder: {} | Missing: {} | FE Errors: {}\n",
        copy.email_prompt,
        copy.attach_hint.replace("{file}", &filename),
        device_name,
        os_name,
        env!("CARGO_PKG_VERSION"),
        recorder_status,
        missing_label,
        frontend_error_count,
    );
    let mailto_url = build_mailto(&subject, &short_body);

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
        "sysfs_truncated": sysfs_truncated,
        "missing_sensors": missing_sensors,
        "frontend_error_count": frontend_error_count,
        "backend_log_count": backend_logs.len(),
        "db_user_version": db_diagnostics["timeline"]["user_version"].clone(),
        "plugin_version": env!("CARGO_PKG_VERSION"),
        "recorder_status": recorder_status,
        "failure": failure.map(sanitize_text),
        "errors": snapshot_errors,
    });

    Ok(DiagnosticReport {
        report_id: format!("diag-{compact_time}"),
        filename,
        saved_path,
        json_bytes,
        generated_at: timestamp,
        locale,
        summary,
        mailto_url,
        text_summary,
        cloud_code: None,
        cloud_category: upload_category.map(str::to_string),
    })
}

fn save_report_file(
    downloads_dir: &Path,
    runtime_dir: &Path,
    filename: &str,
    bytes: &[u8],
) -> Result<PathBuf> {
    use std::{
        ffi::CString,
        os::{
            fd::{AsRawFd, FromRawFd},
            unix::{ffi::OsStrExt, fs::MetadataExt},
        },
    };
    let c = |value: &[u8]| CString::new(value).map_err(|_| Error("NUL in report path".into()));
    let stem = filename.strip_suffix(".json").unwrap_or(filename);
    // Root writes into the user's folder: anchor every step to one directory handle that
    // never follows links, never overwrites existing files/symlinks, and never creates Downloads itself.
    let try_write = |dir: &Path| -> Result<PathBuf> {
        let path = c(dir.as_os_str().as_bytes())?;
        let flags = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
        // SAFETY: path is a valid C string; the descriptor is owned by `folder` below.
        let fd = unsafe { libc::open(path.as_ptr(), flags) };
        if fd < 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        // SAFETY: fd was just opened and has no other owner.
        let folder = unsafe { fs::File::from_raw_fd(fd) };
        let owner = folder.metadata()?;
        let temp = c(format!(".{filename}.{}.tmp", random_token()).as_bytes())?;
        let create_flags =
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC;
        // SAFETY: temp is a valid C string relative to the open directory handle.
        let fd = unsafe {
            libc::openat(
                folder.as_raw_fd(),
                temp.as_ptr(),
                create_flags,
                0o600 as libc::c_uint,
            )
        };
        if fd < 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        // SAFETY: fd was just created with O_EXCL and has no other owner.
        let mut file = unsafe { fs::File::from_raw_fd(fd) };
        let written: Result<String> = (|| -> Result<String> {
            file.write_all(bytes)?;
            // SAFETY: geteuid/getegid have no preconditions.
            let (uid, gid) = unsafe { (libc::geteuid(), libc::getegid()) };
            if uid == 0 && (owner.uid(), owner.gid()) != (uid, gid) {
                std::os::unix::fs::fchown(&file, Some(owner.uid()), Some(owner.gid()))?;
            }
            let prefix = format!("{stem}-");
            let mut max_seq = 0u64;
            for entry in fs::read_dir(dir)?.flatten() {
                let n = entry.file_name();
                let Some(ns) = n.to_str() else {
                    continue;
                };
                if ns == filename {
                    max_seq = max_seq.max(1);
                } else if let Some(mid) =
                    ns.strip_prefix(&prefix).and_then(|s| s.strip_suffix(".json"))
                    && !mid.is_empty()
                    && !mid.starts_with('0')
                    && mid.bytes().all(|b| b.is_ascii_digit())
                    && let Ok(parsed) = mid.parse::<u64>()
                    && parsed >= 2
                {
                    max_seq = max_seq.max(parsed);
                }
            }
            let Some(start_seq) = max_seq.checked_add(1) else {
                return Err(Error(
                    "Too many colliding diagnostic report filenames in target folder".into(),
                ));
            };
            for step in 0u64..10000 {
                let Some(seq) = start_seq.checked_add(step) else {
                    break;
                };
                let cand_name = if seq == 1 {
                    filename.to_string()
                } else {
                    format!("{stem}-{seq}.json")
                };
                let cand_c = c(cand_name.as_bytes())?;
                // SAFETY: both names are valid C strings relative to `folder`, and RENAME_NOREPLACE
                // atomically refuses to overwrite any existing file, symlink, or directory.
                let renamed = unsafe {
                    libc::renameat2(
                        folder.as_raw_fd(),
                        temp.as_ptr(),
                        folder.as_raw_fd(),
                        cand_c.as_ptr(),
                        libc::RENAME_NOREPLACE,
                    )
                };
                if renamed == 0 {
                    return Ok(cand_name);
                }
                let err = std::io::Error::last_os_error();
                if err.raw_os_error() == Some(libc::EEXIST) {
                    continue;
                }
                if matches!(err.raw_os_error(), Some(libc::ENOSYS | libc::EINVAL)) {
                    let linked = unsafe {
                        libc::linkat(
                            folder.as_raw_fd(),
                            temp.as_ptr(),
                            folder.as_raw_fd(),
                            cand_c.as_ptr(),
                            0,
                        )
                    };
                    if linked == 0 {
                        unsafe { libc::unlinkat(folder.as_raw_fd(), temp.as_ptr(), 0) };
                        return Ok(cand_name);
                    }
                    let lerr = std::io::Error::last_os_error();
                    if lerr.raw_os_error() == Some(libc::EEXIST) {
                        continue;
                    }
                    let mut st = unsafe { std::mem::zeroed::<libc::stat>() };
                    let exists = unsafe {
                        libc::fstatat(
                            folder.as_raw_fd(),
                            cand_c.as_ptr(),
                            &mut st,
                            libc::AT_SYMLINK_NOFOLLOW,
                        )
                    } == 0;
                    if exists {
                        continue;
                    }
                    let dfd = unsafe {
                        libc::openat(
                            folder.as_raw_fd(),
                            cand_c.as_ptr(),
                            create_flags,
                            0o600 as libc::c_uint,
                        )
                    };
                    if dfd >= 0 {
                        let mut dfile = unsafe { fs::File::from_raw_fd(dfd) };
                        if let Err(werr) = dfile.write_all(bytes).and_then(|()| {
                            if uid == 0 && (owner.uid(), owner.gid()) != (uid, gid) {
                                std::os::unix::fs::fchown(
                                    &dfile,
                                    Some(owner.uid()),
                                    Some(owner.gid()),
                                )?;
                            }
                            Ok(())
                        }) {
                            drop(dfile);
                            unsafe { libc::unlinkat(folder.as_raw_fd(), cand_c.as_ptr(), 0) };
                            return Err(werr.into());
                        }
                        drop(dfile);
                        unsafe { libc::unlinkat(folder.as_raw_fd(), temp.as_ptr(), 0) };
                        return Ok(cand_name);
                    }
                    let oerr = std::io::Error::last_os_error();
                    if matches!(oerr.raw_os_error(), Some(libc::EEXIST | libc::ELOOP)) {
                        continue;
                    }
                    return Err(oerr.into());
                }
                return Err(err.into());
            }
            Err(Error("Too many colliding diagnostic report filenames in target folder".into()))
        })();
        if written.is_err() {
            // SAFETY: removes only the temp name this call created in the same directory.
            unsafe { libc::unlinkat(folder.as_raw_fd(), temp.as_ptr(), 0) };
        }
        written.map(|actual_name| dir.join(actual_name))
    };
    let fallback_dir = runtime_dir.join("diagnostics");
    if downloads_dir == fallback_dir {
        fs::create_dir_all(&fallback_dir)?;
        let saved = try_write(&fallback_dir)?;
        rotate_fallback_diagnostics_dir(&fallback_dir, MAX_FALLBACK_DIAG_FILES, Some(&saved));
        return Ok(saved);
    }
    try_write(downloads_dir).or_else(|_| {
        fs::create_dir_all(&fallback_dir)?;
        let saved = try_write(&fallback_dir)?;
        rotate_fallback_diagnostics_dir(&fallback_dir, MAX_FALLBACK_DIAG_FILES, Some(&saved));
        Ok(saved)
    })
}

const REPORT_REQUIRED_TOP_KEYS: [&str; 19] = [
    "schema_version",
    "generated_at",
    "summary",
    "generated_at_utc",
    "plugin_version",
    "decky_version",
    "locale",
    "feedback_email",
    "privacy_excluded",
    "truncated_sections",
    "platform",
    "sysfs_tree",
    "sysfs_truncated",
    "truncated_categories",
    "services",
    "dbus_probes",
    "device_capabilities",
    "plugin_state",
    "bug_troubleshooting",
];

fn is_valid_calendar_utc(year: u32, month: u32, day: u32, hour: u32, minute: u32, second: u32) -> bool {
    if !(1970..=9999).contains(&year) || hour > 23 || minute > 59 || second > 60 {
        return false;
    }
    let is_leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap => 29,
        2 => 28,
        _ => return false,
    };
    (1..=max_day).contains(&day)
}

fn parse_iso_utc_to_compact(iso: &str) -> Option<String> {
    if !iso.is_ascii() || iso.len() != 20 {
        return None;
    }
    let b = iso.as_bytes();
    if b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' || b[16] != b':' || b[19] != b'Z' {
        return None;
    }
    let year: u32 = iso[0..4].parse().ok()?;
    let month: u32 = iso[5..7].parse().ok()?;
    let day: u32 = iso[8..10].parse().ok()?;
    let hour: u32 = iso[11..13].parse().ok()?;
    let minute: u32 = iso[14..16].parse().ok()?;
    let second: u32 = iso[17..19].parse().ok()?;
    if !is_valid_calendar_utc(year, month, day, hour, minute, second) {
        return None;
    }
    Some(format!(
        "{year:04}{month:02}{day:02}-{hour:02}{minute:02}{second:02}"
    ))
}

fn parse_slug_and_compact_ts(core: &str) -> Option<(&str, &str)> {
    // Slug produced by `sanitize_slug` is 1..=28 ASCII `[a-z0-9-]` bytes (no leading/trailing `-`, no `--`),
    // followed by `-{YYYYMMDD}-{HHMMSS}` (16 ASCII bytes) => core.len() in 17..=44.
    if !(17..=44).contains(&core.len()) {
        return None;
    }
    let (slug, ts_with_dash) = core.split_at(core.len() - 16);
    if slug.is_empty()
        || slug.len() > 28
        || slug.starts_with('-')
        || slug.ends_with('-')
        || slug.contains("--")
        || !slug
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return None;
    }
    let tb = ts_with_dash.as_bytes();
    if tb[0] != b'-'
        || tb[9] != b'-'
        || !tb[1..9].iter().all(u8::is_ascii_digit)
        || !tb[10..16].iter().all(u8::is_ascii_digit)
    {
        return None;
    }
    let year: u32 = ts_with_dash[1..5].parse().ok()?;
    let month: u32 = ts_with_dash[5..7].parse().ok()?;
    let day: u32 = ts_with_dash[7..9].parse().ok()?;
    let hour: u32 = ts_with_dash[10..12].parse().ok()?;
    let minute: u32 = ts_with_dash[12..14].parse().ok()?;
    let second: u32 = ts_with_dash[14..16].parse().ok()?;
    if !is_valid_calendar_utc(year, month, day, hour, minute, second) {
        return None;
    }
    Some((slug, &ts_with_dash[1..]))
}

fn parse_power_timeline_diagnostic_filename(name: &str) -> Option<(&str, &str, u64)> {
    if !name.is_ascii() {
        return None;
    }
    let rest = name
        .strip_prefix("power-timeline-diag-")
        .and_then(|s| s.strip_suffix(".json"))?;
    if let Some((slug, ts)) = parse_slug_and_compact_ts(rest) {
        return Some((slug, ts, 1));
    }
    let (before_seq, seq_str) = rest.rsplit_once('-')?;
    if seq_str.is_empty()
        || seq_str.starts_with('0')
        || !seq_str.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let seq: u64 = seq_str.parse().ok()?;
    if seq < 2 {
        return None;
    }
    let (slug, ts) = parse_slug_and_compact_ts(before_seq)?;
    Some((slug, ts, seq))
}

fn is_power_timeline_diagnostic_report_file(
    path: &Path,
    meta: &fs::Metadata,
    expected_slug: &str,
    expected_compact_ts: &str,
) -> bool {
    let max_len = (MAX_REPORT_BYTES * 2) as u64;
    if meta.file_type().is_symlink()
        || !meta.file_type().is_file()
        || meta.len() == 0
        || meta.len() > max_len
    {
        return false;
    }
    let Ok(file) = fs::File::open(path) else {
        return false;
    };
    let mut buf = Vec::with_capacity(meta.len().min(max_len) as usize);
    if file.take(max_len + 1).read_to_end(&mut buf).is_err() || buf.len() as u64 > max_len {
        return false;
    }
    let Ok(Value::Object(obj)) = serde_json::from_slice::<Value>(&buf) else {
        return false;
    };
    // 1. Strict product schema_version (only version 2 is emitted by Power Timeline) & exact top-level key set
    if obj.get("schema_version").and_then(Value::as_u64) != Some(2) {
        return false;
    }
    if !REPORT_REQUIRED_TOP_KEYS.iter().all(|k| obj.contains_key(*k)) {
        return false;
    }
    if !obj
        .keys()
        .all(|k| k == "upload_context" || REPORT_REQUIRED_TOP_KEYS.contains(&k.as_str()))
    {
        return false;
    }
    // 2. Valid UTC ISO-8601 timestamp matching BOTH numeric `generated_at` AND filename compact timestamp
    let Some(gen_at) = obj
        .get("generated_at")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite() && *v >= 0.0)
    else {
        return false;
    };
    let Some(iso_str) = obj.get("generated_at_utc").and_then(Value::as_str) else {
        return false;
    };
    if parse_iso_utc_to_compact(iso_str).as_deref() != Some(expected_compact_ts) {
        return false;
    }
    if format_utc_stamp(gen_at).1 != expected_compact_ts {
        return false;
    }
    // 3. Product identity fields & full PRIVACY_EXCLUDED manifest
    if obj.get("feedback_email").and_then(Value::as_str) != Some(FEEDBACK_EMAIL) {
        return false;
    }
    for str_key in ["plugin_version", "decky_version", "locale"] {
        if !obj
            .get(str_key)
            .and_then(Value::as_str)
            .is_some_and(|s| !s.is_empty())
        {
            return false;
        }
    }
    let Some(priv_arr) = obj.get("privacy_excluded").and_then(Value::as_array) else {
        return false;
    };
    if priv_arr.len() != PRIVACY_EXCLUDED.len()
        || !priv_arr
            .iter()
            .zip(PRIVACY_EXCLUDED.iter())
            .all(|(v, expected)| v.as_str() == Some(*expected))
    {
        return false;
    }
    // 4. Section types, platform/summary identity fields, and filename slug consistency
    let Some(summary) = obj.get("summary").and_then(Value::as_object) else {
        return false;
    };
    let Some(device_name) = summary.get("device_name").and_then(Value::as_str) else {
        return false;
    };
    if sanitize_slug(device_name) != expected_slug {
        return false;
    }
    for sum_str in ["os_name", "kernel", "plugin_version", "recorder_status"] {
        if summary.get(sum_str).and_then(Value::as_str).is_none() {
            return false;
        }
    }
    if summary.get("missing_sensors").and_then(Value::as_array).is_none() {
        return false;
    }
    let Some(platform) = obj.get("platform").and_then(Value::as_object) else {
        return false;
    };
    if platform.get("arch").and_then(Value::as_str).is_none()
        || platform.get("kernel").and_then(Value::as_str).is_none()
        || platform.get("dmi").and_then(Value::as_object).is_none()
    {
        return false;
    }
    for obj_sec in [
        "sysfs_tree",
        "services",
        "dbus_probes",
        "device_capabilities",
        "plugin_state",
        "bug_troubleshooting",
    ] {
        if obj.get(obj_sec).and_then(Value::as_object).is_none() {
            return false;
        }
    }
    if obj.get("truncated_sections").and_then(Value::as_array).is_none()
        || obj.get("truncated_categories").and_then(Value::as_array).is_none()
        || obj.get("sysfs_truncated").and_then(Value::as_bool).is_none()
    {
        return false;
    }
    if let Some(uc) = obj.get("upload_context")
        && uc.as_object().is_none()
    {
        return false;
    }
    true
}

fn rotate_fallback_diagnostics_dir(
    fallback_dir: &Path,
    keep: usize,
    protected: Option<&Path>,
) {
    let Ok(entries) = fs::read_dir(fallback_dir) else {
        return;
    };
    let mut files: Vec<(String, u64, std::time::SystemTime, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.file_type().is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let Some((slug, ts_slice, seq)) = parse_power_timeline_diagnostic_filename(name) else {
            continue;
        };
        if !is_power_timeline_diagnostic_report_file(&path, &meta, slug, ts_slice) {
            continue;
        }
        let mtime = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
        files.push((ts_slice.to_string(), seq, mtime, path));
    }
    if files.len() <= keep {
        return;
    }
    // Sort newest first by embedded UTC timestamp YYYYMMDD-HHMMSS, then collision sequence desc, then mtime desc
    files.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| b.2.cmp(&a.2))
    });
    if keep > 0
        && let Some(prot) = protected
        && let Some(pos) = files.iter().position(|(_, _, _, p)| p == prot)
        && pos >= keep
    {
        let saved_entry = files.remove(pos);
        files.insert(0, saved_entry);
    }
    for (_, _, _, old_path) in files.into_iter().skip(keep) {
        let _ = fs::remove_file(old_path);
    }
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

fn enumerate_lan_ipv4_via_ifaddrs() -> Option<Ipv4Addr> {
    let mut ifap: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: standard POSIX getifaddrs / freeifaddrs with null checks.
    if unsafe { libc::getifaddrs(&mut ifap) } != 0 || ifap.is_null() {
        return None;
    }
    let mut rfc1918: Option<Ipv4Addr> = None;
    let mut other: Option<Ipv4Addr> = None;
    let mut cur = ifap;
    while !cur.is_null() {
        let ifa = unsafe { &*cur };
        let up = (ifa.ifa_flags as i32 & libc::IFF_UP) != 0
            && (ifa.ifa_flags as i32 & libc::IFF_LOOPBACK) == 0;
        if up && !ifa.ifa_addr.is_null() && unsafe { (*ifa.ifa_addr).sa_family as i32 } == libc::AF_INET {
            let sin = unsafe { &*(ifa.ifa_addr as *const libc::sockaddr_in) };
            let ip = Ipv4Addr::from(u32::from_be(sin.sin_addr.s_addr));
            if !ip.is_loopback() && !ip.is_link_local() && !ip.is_unspecified() {
                if ip.is_private() && rfc1918.is_none() {
                    rfc1918 = Some(ip);
                } else if other.is_none() {
                    other = Some(ip);
                }
            }
        }
        cur = ifa.ifa_next;
    }
    unsafe { libc::freeifaddrs(ifap) };
    rfc1918.or(other)
}

pub fn detect_lan_ipv4() -> Ipv4Addr {
    if let Ok(socket) = UdpSocket::bind("0.0.0.0:0") {
        if socket.connect("192.0.2.1:80").is_ok() {
            if let Ok(local) = socket.local_addr() {
                if let IpAddr::V4(ip) = local.ip() {
                    if !ip.is_loopback() && !ip.is_unspecified() && !ip.is_link_local() {
                        return ip;
                    }
                }
            }
        }
    }
    enumerate_lan_ipv4_via_ifaddrs().unwrap_or(Ipv4Addr::LOCALHOST)
}

fn render_share_page(report: &DiagnosticReport, token: &str, locale: &str) -> String {
    let copy = page_copy(locale);
    let device_raw = text(&report.summary["device_name"]);
    let filename = html_escape(&report.filename);
    let feedback_email = html_escape(FEEDBACK_EMAIL);
    let summary_text = html_escape(&report.text_summary);
    let download_href = format!("/d/{token}/report.json");
    let size_kb = format!("{:.1} KiB", report.json_bytes.len() as f64 / 1024.0);

    let missing = report.summary["missing_sensors"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();

    let code_line = report
        .cloud_code
        .as_deref()
        .map(|c| format!("Diagnostic Code: {c}\n"))
        .unwrap_or_default();
    let subject = match report.cloud_code.as_deref() {
        Some(code) => format!(
            "[PowerTimeline {code}] {} (v{}) Feedback",
            device_raw,
            env!("CARGO_PKG_VERSION")
        ),
        None => format!(
            "[PowerTimeline] {} (v{}) Feedback",
            device_raw,
            env!("CARGO_PKG_VERSION")
        ),
    };
    let short_body = format!(
        "{}\n\n---\n{}{}\nDevice: {} | OS: {} | Plugin: v{}\nStatus: {}\n",
        copy.email_prompt,
        code_line,
        copy.attach_hint.replace("{file}", &report.filename),
        device_raw,
        text(&report.summary["os_name"]),
        env!("CARGO_PKG_VERSION"),
        if missing.is_empty() { "OK" } else { &missing }
    );
    let mailto = html_escape(&build_mailto(&subject, &short_body));
    let issue_url = html_escape(&build_prefilled_issue_url(&subject, &short_body));

    let badge = html_escape(&copy.badge.replace("{ver}", env!("CARGO_PKG_VERSION")));
    let title = html_escape(copy.title);
    let subtitle = html_escape(&copy.subtitle.replace("{device}", device_raw));
    let step1_title = html_escape(copy.step1_title);
    let download_btn = html_escape(&copy.download_btn.replace("{size}", &size_kb));
    let step2_title = html_escape(copy.step2_title);
    let email_btn = html_escape(copy.email_btn);
    let copy_email_btn = html_escape(copy.copy_email_btn);
    let issue_btn = html_escape(copy.issue_btn);
    let details_toggle = html_escape(copy.details_toggle);
    let copy_btn = html_escape(copy.copy_btn);
    let copied_msg = html_escape(copy.copied_msg);
    let privacy_promise = html_escape(copy.privacy_promise);

    format!(
        r#"<!doctype html>
<html lang="{lang}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Power Timeline · {title}</title>
<style>
:root {{ color-scheme: dark; }}
* {{ box-sizing: border-box; }}
body {{ margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0d131a; color: #e8f0f7; padding: 20px 14px 36px; }}
.wrap {{ max-width: 480px; margin: 0 auto; display: flex; flex-direction: column; gap: 12px; }}
.hero {{ padding: 4px 2px 2px; }}
.badge {{ display: inline-block; font-size: 11px; font-weight: 600; padding: 3px 9px; border-radius: 99px; background: rgba(123,220,197,0.14); color: #7bdcc5; margin-bottom: 8px; }}
h1 {{ margin: 0 0 4px; font-size: 21px; line-height: 1.25; color: #f2f7fc; }}
.sub {{ font-size: 13px; color: #8ea3b8; }}
.card {{ background: #151e29; border: 1px solid rgba(255,255,255,0.1); border-radius: 14px; padding: 14px; display: flex; flex-direction: column; gap: 10px; }}
.step {{ font-size: 12px; font-weight: 700; color: #9db4ca; letter-spacing: 0.02em; }}
a.btn, button.btn {{ display: block; width: 100%; text-align: center; text-decoration: none; border: none; cursor: pointer; font-size: 15px; font-weight: 650; padding: 13px 14px; border-radius: 10px; }}
.primary {{ background: #2aa78c; color: #051612; }}
.secondary {{ background: #243547; color: #eef5fc; border: 1px solid rgba(255,255,255,0.14); }}
.ghost {{ background: transparent; color: #a7bacd; border: 1px solid rgba(255,255,255,0.12); font-size: 13.5px; font-weight: 600; padding: 11px; }}
.email-row {{ display: flex; align-items: center; justify-content: space-between; gap: 8px; background: #0e151e; border: 1px solid rgba(255,255,255,0.08); border-radius: 9px; padding: 8px 10px; }}
.email-addr {{ font-size: 13px; color: #d6e4f2; font-family: ui-monospace, SFMono-Regular, monospace; word-break: break-all; }}
.mini-btn {{ flex-shrink: 0; background: rgba(123,220,197,0.14); color: #7bdcc5; border: 1px solid rgba(123,220,197,0.3); border-radius: 7px; padding: 6px 10px; font-size: 12px; font-weight: 650; cursor: pointer; }}
.privacy {{ font-size: 12.5px; color: #9bc7bc; background: rgba(42,167,140,0.08); border: 1px solid rgba(123,220,197,0.2); border-radius: 12px; padding: 11px 13px; line-height: 1.55; }}
.toast {{ display: none; color: #7bdcc5; font-size: 12px; text-align: center; }}
details.more {{ background: #121a24; border: 1px solid rgba(255,255,255,0.08); border-radius: 12px; padding: 10px 12px; }}
details.more summary {{ cursor: pointer; font-size: 12.5px; color: #8ea3b8; list-style: none; display: flex; align-items: center; justify-content: space-between; }}
details.more summary::-webkit-details-marker {{ display: none; }}
details.more summary::after {{ content: "▾"; font-size: 12px; opacity: 0.7; }}
details.more[open] summary::after {{ content: "▴"; }}
details.more .more-body {{ margin-top: 10px; display: flex; flex-direction: column; gap: 8px; }}
pre {{ margin: 0; white-space: pre-wrap; word-break: break-word; font-size: 11.5px; line-height: 1.45; color: #bfd0e0; background: #0a0f15; padding: 10px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.06); }}
</style>
</head>
<body>
<div class="wrap">
  <div class="hero">
    <span class="badge">{badge}</span>
    <h1>{title}</h1>
    <div class="sub">{subtitle}</div>
  </div>
  <div class="card">
    <div class="step">{step1_title}</div>
    <a class="btn primary" href="{download_href}" download="{filename}">{download_btn}</a>
  </div>
  <div class="card">
    <div class="step">{step2_title}</div>
    <a class="btn secondary" href="{mailto}">{email_btn}</a>
    <div class="email-row">
      <span class="email-addr" id="email-addr">{feedback_email}</span>
      <button class="mini-btn" type="button" onclick="copyById('email-addr','copied-email')">{copy_email_btn}</button>
    </div>
    <div id="copied-email" class="toast">{copied_msg}</div>
    <a class="btn ghost" href="{issue_url}" target="_blank" rel="noopener">{issue_btn}</a>
  </div>
  <div class="privacy">{privacy_promise}</div>
  <details class="more">
    <summary>{details_toggle}</summary>
    <div class="more-body">
      <pre id="summary">{summary_text}</pre>
      <button class="btn ghost" type="button" onclick="copyById('summary','copied-sum')">{copy_btn}</button>
      <div id="copied-sum" class="toast">{copied_msg}</div>
    </div>
  </details>
</div>
<script>
function copyById(srcId, toastId) {{
  var text = document.getElementById(srcId).textContent;
  var ok = function() {{
    var el = document.getElementById(toastId);
    el.style.display = 'block';
    setTimeout(function() {{ el.style.display = 'none'; }}, 2200);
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
        lang = copy.lang,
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
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1200)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(4)));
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
    report: DiagnosticReport,
    url: String,
    download_url: String,
    lan_ip: String,
    port: u16,
    filename: String,
    locale: String,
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

    pub fn store_uploaded_report(
        &self,
        mut report: DiagnosticReport,
        code: &str,
        category: &str,
    ) -> Result<Value> {
        report.cloud_code = Some(code.to_string());
        report.cloud_category = Some(category.to_string());
        self.store_report(report)
    }

    pub fn latest_report(&self) -> Result<Option<DiagnosticReport>> {
        Ok(self
            .last_report
            .lock()
            .map_err(|_| Error("Diagnostics lock poisoned".into()))?
            .clone())
    }

    pub fn active_share_report(&self) -> Result<Option<DiagnosticReport>> {
        let guard = self
            .share
            .lock()
            .map_err(|_| Error("Diagnostics share lock poisoned".into()))?;
        if let Some(active) = guard.as_ref()
            && active.is_live()
        {
            return Ok(Some(active.report.clone()));
        }
        Ok(None)
    }

    pub fn start_share(
        &self,
        bind_addr: &str,
        ttl_seconds: u64,
        locale: &str,
        now_unix: f64,
    ) -> Result<Value> {
        let report = self
            .latest_report()?
            .ok_or_else(|| Error("Generate a diagnostic report before starting LAN share".into()))?;
        self.start_share_with_report(report, bind_addr, ttl_seconds, locale, now_unix)
    }

    pub fn start_share_with_report(
        &self,
        report: DiagnosticReport,
        bind_addr: &str,
        ttl_seconds: u64,
        locale: &str,
        now_unix: f64,
    ) -> Result<Value> {
        self.stop_share()?;

        let norm_locale = normalize_locale(locale).to_string();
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
        let html = Arc::new(render_share_page(&report, &token, &norm_locale).into_bytes());
        let json_bytes = Arc::new(report.json_bytes.clone());
        let filename = Arc::new(report.filename.clone());
        let mailto_url = if norm_locale == report.locale {
            report.mailto_url.clone()
        } else {
            let copy = page_copy(&norm_locale);
            let dev_name = report.summary["device_name"]
                .as_str()
                .unwrap_or("Unknown Linux Device");
            let os_name = report.summary["os_name"].as_str().unwrap_or("Unknown OS");
            let rec_st = report.summary["recorder_status"].as_str().unwrap_or("unknown");
            let fe_errs = report.summary["frontend_error_count"].as_u64().unwrap_or(0);
            let miss = report.summary["missing_sensors"]
                .as_array()
                .map(|arr| {
                    let v: Vec<&str> = arr.iter().filter_map(Value::as_str).collect();
                    if v.is_empty() { "none".to_string() } else { v.join(", ") }
                })
                .unwrap_or_else(|| "none".to_string());
            let subj = format!(
                "[PowerTimeline] {} (v{}) Feedback",
                dev_name,
                env!("CARGO_PKG_VERSION")
            );
            let body = format!(
                "{}\n\n---\n{}\nDevice: {} | OS: {} | Plugin: v{}\nRecorder: {} | Missing: {} | FE Errors: {}\n",
                copy.email_prompt,
                copy.attach_hint.replace("{file}", &report.filename),
                dev_name,
                os_name,
                env!("CARGO_PKG_VERSION"),
                rec_st,
                miss,
                fe_errs,
            );
            build_mailto(&subj, &body)
        };

        let ttl = ttl_seconds.clamp(10, 1800);
        let deadline = Instant::now() + Duration::from_secs(ttl);
        let expires_at = now_unix + ttl as f64;
        let stop = Arc::new(AtomicBool::new(false));
        let stop_thread = stop.clone();
        let token_arc = Arc::new(token);
        let active_conns = Arc::new(AtomicUsize::new(0));

        let handle = thread::spawn(move || {
            let mut client_handles: Vec<JoinHandle<()>> = Vec::new();
            while !stop_thread.load(Ordering::Acquire) && Instant::now() < deadline {
                client_handles.retain(|h| !h.is_finished());
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let prev = active_conns.fetch_add(1, Ordering::AcqRel);
                        if prev >= MAX_CONCURRENT_SHARE_CONNS {
                            active_conns.fetch_sub(1, Ordering::AcqRel);
                            write_http_response(
                                &mut stream,
                                "503 Service Unavailable",
                                "text/plain; charset=utf-8",
                                "",
                                b"Busy",
                            );
                            continue;
                        }
                        let (tok, h, j, f, conns) = (
                            token_arc.clone(),
                            html.clone(),
                            json_bytes.clone(),
                            filename.clone(),
                            active_conns.clone(),
                        );
                        client_handles.push(thread::spawn(move || {
                            handle_share_client(stream, &tok, &h, &j, &f);
                            conns.fetch_sub(1, Ordering::AcqRel);
                        }));
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(40));
                    }
                    Err(_) => break,
                }
            }
            stop_thread.store(true, Ordering::Release);
            for ch in client_handles {
                let _ = ch.join();
            }
        });

        let active = ActiveShare {
            report: report.clone(),
            url: url.clone(),
            download_url: download_url.clone(),
            lan_ip: lan_ip.to_string(),
            port,
            filename: report.filename.clone(),
            locale: norm_locale.clone(),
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
            "filename": report.filename,
            "locale": norm_locale,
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
                    "locale": active.locale,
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
            "locale": null,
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

    #[test]
    fn report_file_never_follows_planted_links() {
        let root = temp_dir("report-links");
        let downloads = root.join("Downloads");
        let runtime = root.join("runtime");
        let victim = root.join("victim");
        fs::create_dir_all(&downloads).unwrap();
        fs::write(&victim, b"keep").unwrap();
        std::os::unix::fs::symlink(&victim, downloads.join("report.json")).unwrap();
        let saved = save_report_file(&downloads, &runtime, "report.json", b"{}").unwrap();
        assert_eq!(saved, downloads.join("report-2.json"));
        assert_eq!(fs::read(&victim).unwrap(), b"keep");
        assert!(fs::symlink_metadata(downloads.join("report.json")).unwrap().file_type().is_symlink());
        assert!(!fs::symlink_metadata(&saved).unwrap().file_type().is_symlink());
        let elsewhere = root.join("elsewhere");
        let linked = root.join("LinkedDownloads");
        fs::create_dir_all(&elsewhere).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &linked).unwrap();
        let saved_fb1 = save_report_file(&linked, &runtime, "report.json", b"{}").unwrap();
        assert_eq!(saved_fb1, runtime.join("diagnostics").join("report.json"));
        assert!(fs::read_dir(&elsewhere).unwrap().next().is_none());
        let missing = root.join("MissingDownloads");
        let saved_fb2 = save_report_file(&missing, &runtime, "report.json", b"{}").unwrap();
        assert_eq!(saved_fb2, runtime.join("diagnostics").join("report-2.json"));
        assert!(!missing.exists());
        let blocked = root.join("BlockedDownloads");
        fs::create_dir_all(blocked.join("report.json").join("keep")).unwrap();
        let saved_blocked = save_report_file(&blocked, &runtime, "report.json", b"{}").unwrap();
        assert_eq!(saved_blocked, blocked.join("report-2.json"));
        assert!(blocked.join("report.json").join("keep").is_dir());
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&saved).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let _ = fs::remove_dir_all(&root);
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
    fn collects_bug_and_hardware_report_redacts_macs_and_serves_localized_lan_page() {
        let root = temp_dir("msi-claw");
        let sys = root.join("sys");
        let proc = root.join("proc");
        let downloads = root.join("Downloads");
        let runtime = root.join("runtime");
        fs::create_dir_all(sys.join("class/dmi/id")).unwrap();
        fs::create_dir_all(sys.join("class/power_supply/BAT1")).unwrap();
        fs::create_dir_all(sys.join("class/power_supply/ps-controller-battery-34:6f:3f:e2:b6:e3")).unwrap();
        fs::create_dir_all(sys.join("class/hwmon/hwmon0")).unwrap();
        fs::create_dir_all(sys.join("class/thermal/thermal_zone0")).unwrap();
        fs::create_dir_all(sys.join("class/powercap/intel-rapl:0/intel-rapl:0:0")).unwrap();
        fs::create_dir_all(sys.join("class/drm/card0/device")).unwrap();
        fs::create_dir_all(sys.join("class/typec/port0")).unwrap();
        fs::create_dir_all(proc.join("sys/kernel")).unwrap();
        fs::create_dir_all(&runtime).unwrap();

        // Seed real SQLite timeline + health + backup for bug diagnostics verification
        let db = Connection::open(runtime.join("timeline.sqlite3")).unwrap();
        db.execute_batch("PRAGMA user_version=2; CREATE TABLE samples(id INTEGER PRIMARY KEY, timestamp REAL); CREATE TABLE sessions(id INTEGER PRIMARY KEY); INSERT INTO samples VALUES(1, 1760000000.0);").unwrap();
        drop(db);
        let hdb = Connection::open(runtime.join("battery-health.sqlite3")).unwrap();
        hdb.execute_batch("PRAGMA user_version=1; CREATE TABLE daily_health(day TEXT PRIMARY KEY, observed_at REAL, health_percent REAL, full_capacity REAL, design_capacity REAL, capacity_unit TEXT); INSERT INTO daily_health VALUES('2026-12-20', 1760000000.0, 98.5, 6400.0, 6470.0, 'mAh');").unwrap();
        drop(hdb);
        fs::write(runtime.join("timeline.pre-typed-1234.sqlite3"), "backup").unwrap();

        fs::write(sys.join("class/dmi/id/sys_vendor"), "Micro-Star International Co., Ltd.\n").unwrap();
        fs::write(sys.join("class/dmi/id/product_name"), "Claw A1M\n").unwrap();
        fs::write(sys.join("class/dmi/id/board_serial"), "SECRET-SERIAL-999\n").unwrap();
        fs::write(sys.join("class/dmi/id/product_uuid"), "SECRET-UUID-888\n").unwrap();

        fs::write(sys.join("class/power_supply/BAT1/type"), "Battery\n").unwrap();
        fs::write(sys.join("class/power_supply/BAT1/status"), "Discharging\n").unwrap();
        fs::write(sys.join("class/power_supply/BAT1/capacity"), "72\n").unwrap();
        fs::write(sys.join("class/power_supply/BAT1/power_now"), "14500000\n").unwrap();
        fs::write(sys.join("class/power_supply/BAT1/serial_number"), "SECRET-BAT-777\n").unwrap();
        fs::write(
            sys.join("class/power_supply/ps-controller-battery-34:6f:3f:e2:b6:e3/capacity"),
            "85\n",
        )
        .unwrap();

        fs::write(sys.join("class/hwmon/hwmon0/name"), "msi_ec\n").unwrap();
        fs::write(sys.join("class/hwmon/hwmon0/fan1_input"), "3200\n").unwrap();
        fs::write(sys.join("class/thermal/thermal_zone0/type"), "x86_pkg_temp\n").unwrap();
        fs::write(sys.join("class/thermal/thermal_zone0/temp"), "54000\n").unwrap();
        fs::write(sys.join("class/powercap/intel-rapl:0/name"), "package-0\n").unwrap();
        fs::write(sys.join("class/powercap/intel-rapl:0/intel-rapl:0:0/name"), "core\n").unwrap();
        fs::write(sys.join("class/powercap/intel-rapl:0/intel-rapl:0:0/energy_uj"), "123456\n").unwrap();
        {
            let mut real_ops = crate::storage_operations::StorageOperations::new(&runtime, 99.0).unwrap();
            let op_uuid = "01234567-89ab-4def-8123-456789abcdef";
            real_ops.begin(op_uuid, "history", 100.0).unwrap();
            real_ops.affect(op_uuid, &std::collections::BTreeSet::from(["history"])).unwrap();
            real_ops.completed(op_uuid, &std::collections::BTreeSet::from(["history"])).unwrap();
            real_ops.finish(op_uuid, None, 101.0).unwrap();
        }
        fs::write(sys.join("class/powercap/intel-rapl:0/energy_uj"), "987654321\n").unwrap();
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
        let storage = json!({"total_bytes": 4096, "limit_bytes": 268435456, "categories": []});
        let ctx = DiagnosticRuntimeContext {
            locale: "zh-cn".into(),
            host_diagnostics: Some(json!({"decky_version": "4.0.0", "stderr_tail": ["ok"]})),
            fan_status: json!({"available": false, "error": "missing"}),
            sailing_status: json!({"enabled": false}),
            gamepads: json!({"devices": [{"id": "bt:34:6f:3f:e2:b6:e3", "name": "DualSense", "kind": "dualsense", "vid": 1356, "pid": 3302, "transport": "bluetooth", "battery_pct": 85, "battery_status": "Discharging", "firmware_version": "0x0356", "capabilities": {}}]}),
            updater_status: json!({"current_version": "0.6.0", "mirror_prefix": "https://secret.example.com", "attempts": []}),
            ..DiagnosticRuntimeContext::default()
        };
        let mut ctx = ctx;
        ctx.frontend_context = Some(json!({
                "locale": "zh-cn",
                "route": "settings",
                "user_agent": "SteamOS /home/deck/plugin 192.168.1.99",
                "recent_errors": [{"at": 1760000000.0, "source": "rpc", "message": "failed at /home/alice/db 12345678-1234-1234-1234-123456789abc", "stack": "at fn"}]
            }));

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
            &ctx,
        )
        .unwrap();

        let raw_text = String::from_utf8(report.json_bytes.clone()).unwrap();
        assert!(!raw_text.contains("SECRET-SERIAL-999"));
        assert!(!raw_text.contains("SECRET-UUID-888"));
        assert!(!raw_text.contains("SECRET-BAT-777"));
        // P1-4 regression: bluetooth controller MAC must be redacted from sysfs key AND gamepad id
        assert!(!raw_text.contains("34:6f:3f:e2:b6:e3"));
        assert!(raw_text.contains("ps-controller-battery-<mac>/capacity"));
        // Redacts user path, IPv4, UUID, and hides custom mirror URL
        assert!(!raw_text.contains("/home/alice"));
        assert!(!raw_text.contains("192.168.1.99"));
        assert!(!raw_text.contains("12345678-1234-1234-1234-123456789abc"));
        assert!(!raw_text.contains("https://secret.example.com"));
        // Bug troubleshooting fields present
        assert!(raw_text.contains("\"user_version\":2"));
        let parsed_doc: Value = serde_json::from_slice(&report.json_bytes).unwrap();
        let captured_ops = parsed_doc["bug_troubleshooting"]["database"]["storage_operations"]
            .as_array()
            .unwrap();
        assert_eq!(captured_ops.len(), 1);
        assert_eq!(captured_ops[0]["id_prefix"], "01234567");
        assert_eq!(captured_ops[0]["category"], "history");
        assert_eq!(captured_ops[0]["state"], "completed");
        assert!(!report.json_bytes.contains(&b'\n'));
        assert!(raw_text.contains("timeline.pre-typed-1234.sqlite3"));
        assert!(raw_text.contains("\"has_custom_mirror\":true"));

        let svc = DiagnosticsService::new();
        svc.store_report(report.clone()).unwrap();
        let started = svc
            .start_share("127.0.0.1:0", 60, "zh-cn", 1_760_000_000.0)
            .unwrap();
        assert_eq!(started["locale"], "zh-cn");
        let port = started["port"].as_u64().unwrap() as u16;
        let url = started["url"].as_str().unwrap();
        let path = url.split(&format!(":{port}")).nth(1).unwrap();

        let page_resp = http_get(port, "GET", path);
        assert!(page_resp.starts_with("HTTP/1.1 200 OK"));
        assert!(page_resp.contains("lang=\"zh-CN\""));
        assert!(page_resp.contains("问题与设备反馈"));
        assert!(page_resp.contains("<details class=\"more\">"));
        assert!(page_resp.contains("复制邮箱"));
        assert!(page_resp.contains("数据已经过脱敏，我们不会采集"));

        let json_resp = http_get(port, "GET", &format!("{path}/report.json"));
        assert!(json_resp.starts_with("HTTP/1.1 200 OK"));
        assert!(!json_resp.contains("34:6f:3f:e2:b6:e3"));

        assert!(http_get(port, "GET", "/d/wrong").starts_with("HTTP/1.1 404 Not Found"));
        assert!(http_get(port, "POST", path).starts_with("HTTP/1.1 405 Method Not Allowed"));

        let _ = svc.stop_share();
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn covers_sanitization_all_locales_and_ifaddrs_detection() {
        assert_eq!(
            sanitize_text("mac aa:bb:cc:dd:ee:ff ip 10.0.0.5 uuid 01234567-89ab-cdef-0123-456789abcdef /home/deck/x"),
            "mac <mac> ip <ip> uuid <uuid> /home/<user>/x"
        );
        // Kernel version 6.12.10 must NOT be redacted as IPv4
        assert_eq!(sanitize_text("6.12.10-bazzite"), "6.12.10-bazzite");
        for loc in ["en", "zh-cn", "zh-tw", "pt", "es", "ja", "ko"] {
            assert!(!page_copy(loc).title.is_empty());
            assert!(!page_copy(loc).privacy_promise.is_empty());
        }
        assert_eq!(html_escape("<a&\"'>"), "&lt;a&amp;&quot;&#39;&gt;");
        assert_eq!(sanitize_slug("MSI Claw A1M!!"), "msi-claw-a1m");
        assert_eq!(sanitize_slug("!!!"), "device");
        assert_eq!(url_encode("a b+c"), "a%20b%2Bc");
        let _ = detect_lan_ipv4();
        let _ = enumerate_lan_ipv4_via_ifaddrs();
    }

    #[test]
    fn covers_category_truncation_corrupt_db_and_ip_redaction_edges() {
        assert_eq!(sanitize_text("999.1.1.1 and 1.2.3.4 and 1.2.3"), "999.1.1.1 and <ip> and 1.2.3");
        assert_eq!(sanitize_text("mac aa-bb-cc-dd-ee-ff"), "mac <mac>");
        let mut tree = BTreeMap::new();
        let mut trunc = Vec::new();
        {
            let mut col = CategoryCollector::new(&mut tree, &mut trunc, "hwmon");
            for i in 0..(MAX_CATEGORY_ENTRIES + 5) {
                col.insert(format!("class/hwmon/hwmon0/temp{i}_input"), Some("40000".into()));
            }
        }
        assert_eq!(tree.len(), MAX_CATEGORY_ENTRIES);
        assert_eq!(trunc, vec!["hwmon".to_string()]);

        // Corrupt SQLite files handled cleanly without panic
        let root = temp_dir("corrupt-db");
        fs::write(root.join("timeline.sqlite3"), "not-a-sqlite-file").unwrap();
        fs::write(root.join("battery-health.sqlite3"), "not-a-sqlite-file").unwrap();
        let diag_db = inspect_sqlite_diagnostics(&root, 268_435_456);
        assert_eq!(diag_db["timeline"]["exists"], true);
        assert_eq!(diag_db["battery_health"]["exists"], true);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn enforces_40kib_budget_even_on_120x512b_extreme_entries_and_rotates_only_fallback_dir() {
        // S1-3 extreme stress case: 120 entries x 512B (~65 KiB inside first 80 alone!) + huge dbus_probes & usb_devices
        let mut extreme = json!({
            "truncated_sections": [],
            "sysfs_tree": (0..120).map(|i| (
                format!("class/hwmon/hwmon0/temp{i:03}_input"),
                json!("V".repeat(MAX_VALUE_BYTES))
            )).collect::<serde_json::Map<String, Value>>(),
            "dbus_probes": {
                "upower": {
                    "available": true,
                    "devices": (0..80).map(|i| json!(format!("battery_BAT{i}_{}", "D".repeat(220)))).collect::<Vec<_>>()
                }
            },
            "device_capabilities": {
                "input_and_imu": {
                    "hidraw": (0..16).map(|i| json!({"node": format!("hidraw{i}"), "pad": "H".repeat(200)})).collect::<Vec<_>>(),
                    "evdev": (0..16).map(|i| json!({"node": format!("event{i}"), "pad": "E".repeat(200)})).collect::<Vec<_>>(),
                },
                "usb_devices": (0..24).map(|i| json!({"node": format!("1-{i}"), "product": "U".repeat(300)})).collect::<Vec<_>>(),
            },
            "bug_troubleshooting": {
                "backend_logs": (0..20).map(|i| json!(format!("log line {i} {}", "x".repeat(160)))).collect::<Vec<_>>(),
                "frontend": {
                    "recent_errors": (0..12).map(|i| json!({"message": format!("err {i}"), "stack": "s".repeat(256)})).collect::<Vec<_>>()
                }
            }
        });
        let bytes = enforce_report_budget(&mut extreme).unwrap();
        assert!(
            bytes.len() <= MAX_REPORT_BYTES,
            "Serialized report {} bytes exceeded MAX_REPORT_BYTES {}",
            bytes.len(),
            MAX_REPORT_BYTES
        );
        let trunc = extreme["truncated_sections"].as_array().unwrap();
        assert!(trunc.iter().any(|s| s == "sysfs_tree"));
        assert!(trunc.iter().any(|s| s == "evdev_hidraw"));

        // Even if dbus_probes + usb_devices alone exceed 40 KiB, closed-loop trimming brings output <= 40,960 B
        let mut huge_caps = json!({
            "truncated_sections": [],
            "sysfs_tree": {},
            "dbus_probes": {"blob": "B".repeat(28_000)},
            "device_capabilities": {
                "usb_devices": (0..24).map(|i| json!({"node": format!("1-{i}"), "product": "P".repeat(2000)})).collect::<Vec<_>>(),
            },
            "bug_troubleshooting": {}
        });
        let bytes2 = enforce_report_budget(&mut huge_caps).unwrap();
        assert!(bytes2.len() <= MAX_REPORT_BYTES);
        let trunc2 = huge_caps["truncated_sections"].as_array().unwrap();
        assert!(trunc2.iter().any(|s| s == "dbus_probes"));
        assert!(trunc2.iter().any(|s| s == "usb_devices"));

        // P0-1 regression: real collect_report_with_options with 41,000-byte decky_version + oversized host map
        // MUST stay strictly <= MAX_REPORT_BYTES (40,960 B)!
        let budget_root = temp_dir("diag-41kb-decky-ver");
        let budget_sys = budget_root.join("sys");
        let budget_proc = budget_root.join("proc");
        let budget_rt = budget_root.join("runtime");
        let budget_os = budget_root.join("os-release");
        fs::create_dir_all(budget_sys.join("class/dmi/id")).unwrap();
        fs::create_dir_all(&budget_proc).unwrap();
        fs::create_dir_all(&budget_rt).unwrap();
        fs::write(budget_sys.join("class/dmi/id/product_name"), "P".repeat(2000)).unwrap();
        fs::write(&budget_os, format!("PRETTY_NAME=\"{}\"\n", "O".repeat(2000))).unwrap();
        let budget_cfg = crate::engine::Config {
            runtime: budget_rt,
            settings: None,
            sys_root: budget_sys,
            proc_root: budget_proc,
            steam_root: budget_root.join("steam"),
            plugin_root: budget_root.clone(),
            fan_directory: budget_root.join("fan"),
            clock_file: None,
            manual: true,
            max_bytes: 64 * 1024 * 1024,
        };
        let mut huge_host = serde_json::Map::new();
        huge_host.insert("decky_version".into(), json!("D".repeat(41_000)));
        for i in 0..160 {
            huge_host.insert(format!("extra_{i}"), json!("H".repeat(1200)));
        }
        let budget_ctx = DiagnosticRuntimeContext {
            host_diagnostics: Some(Value::Object(huge_host)),
            ..Default::default()
        };
        let collected_41k = collect_report_with_options(
            &budget_cfg,
            &budget_os,
            &budget_root.join("dl"),
            &json!({"supply": "battery", "battery_state": "Discharging"}),
            &json!({}),
            &json!({}),
            "recording",
            Some(&"F".repeat(5000)),
            1_798_230_000.0,
            &budget_ctx,
            false,
            None,
        )
        .expect("collect_report_with_options with 41,000B decky_version must succeed within 40 KiB");
        assert!(
            collected_41k.json_bytes.len() <= MAX_REPORT_BYTES,
            "Real collector returned {} bytes > {}",
            collected_41k.json_bytes.len(),
            MAX_REPORT_BYTES
        );
        let _ = fs::remove_dir_all(&budget_root);

        // P0-4 regression: fallback runtime_dir/diagnostics/ rotates ONLY genuine power-timeline-diag-<slug>-<ts>.json
        // reports (keeping newest 10), preserving notes.json, lookalike non-timestamp json, non-json files, and symlinks,
        // while ~/Downloads/ is NEVER rotated!
        let root = temp_dir("diag-rotation");
        let missing_dl = root.join("NoSuchDownloads");
        let real_dl = root.join("UserDownloads");
        let runtime = root.join("runtime");
        let fallback_dir = runtime.join("diagnostics");
        fs::create_dir_all(&real_dl).unwrap();
        fs::create_dir_all(&fallback_dir).unwrap();
        fs::write(real_dl.join("my-personal-note.json"), b"keep-user-file").unwrap();
        fs::write(fallback_dir.join("notes.json"), b"keep-fallback-notes").unwrap();
        fs::write(fallback_dir.join("power-timeline-diag-custom.json"), b"keep-non-ts").unwrap();
        fs::write(
            fallback_dir.join("power-timeline-diag-测试-20261228-1234.json"),
            b"keep-utf8-multibyte",
        )
        .unwrap();
        fs::write(
            fallback_dir.join("power-timeline-diag-notes-00000000-000000.json"),
            b"keep-invalid-date",
        )
        .unwrap();
        fs::write(
            fallback_dir.join("power-timeline-diag-notes-20260229-120000.json"),
            b"keep-nonleap-feb29",
        )
        .unwrap();
        fs::write(
            fallback_dir.join("power-timeline-diag-slug-way-longer-than-twenty-eight-chars-20261228-000000.json"),
            b"keep-overlong-slug",
        )
        .unwrap();
        fs::write(
            fallback_dir.join("power-timeline-diag--double--dash-20261228-000000.json"),
            b"keep-invalid-slug",
        )
        .unwrap();
        fs::write(
            fallback_dir.join("power-timeline-diag-notes-20261228-000000.json"),
            br#"{"unrelated_user_json":true}"#,
        )
        .unwrap();
        fs::write(fallback_dir.join("readme.txt"), b"keep-txt").unwrap();
        // Audit R3 P0-1 exact counterexample: valid filename format + 4 generic JSON fields, NOT a Power Timeline report!
        let foreign_unrelated_notes = br#"{
  "schema_version": 99,
  "generated_at_utc": "not-a-date",
  "privacy_excluded": [],
  "platform": {},
  "personal_notes": "retain me"
}"#;
        fs::write(
            fallback_dir.join("power-timeline-diag-notes-20200101-120000.json"),
            foreign_unrelated_notes,
        )
        .unwrap();
        // Near-miss personal note with schema_version=2 and matching date, but extra `personal_notes` key & missing report sections
        let near_miss_notes = br#"{"schema_version":2,"generated_at_utc":"2020-01-01T12:00:01Z","privacy_excluded":[],"platform":{},"personal_notes":"also retain me"}"#;
        fs::write(
            fallback_dir.join("power-timeline-diag-notes-20200101-120001.json"),
            near_miss_notes,
        )
        .unwrap();
        let sym_target = root.join("outside-target.json");
        fs::write(&sym_target, b"keep-sym-target").unwrap();
        std::os::unix::fs::symlink(
            &sym_target,
            fallback_dir.join("power-timeline-diag-deck-20200101-000000.json"),
        )
        .unwrap();

        let sys_rot = root.join("sys_rot");
        let proc_rot = root.join("proc_rot");
        fs::create_dir_all(sys_rot.join("class/dmi/id")).unwrap();
        fs::create_dir_all(proc_rot.join("sys/kernel")).unwrap();
        fs::write(sys_rot.join("class/dmi/id/product_name"), "Deck\n").unwrap();
        fs::write(proc_rot.join("sys/kernel/osrelease"), "6.11.0-valve\n").unwrap();
        let os_rot = root.join("os-release-rot");
        fs::write(&os_rot, "NAME=SteamOS\n").unwrap();
        let cfg_rot = Config {
            runtime: runtime.clone(),
            settings: None,
            sys_root: sys_rot,
            proc_root: proc_rot,
            steam_root: root.join("steam_rot"),
            plugin_root: root.clone(),
            fan_directory: root.join("fan_rot"),
            clock_file: None,
            manual: true,
            max_bytes: 64 * 1024 * 1024,
        };
        let ctx_rot = DiagnosticRuntimeContext::default();
        // Base epoch 1_798_416_000.0 == 2026-12-28T00:00:00Z
        let mut generated_fnames = Vec::new();
        for idx in 0..14u32 {
            let ts = 1_798_416_000.0 + f64::from(idx);
            let rep_fb = collect_report_with_options(
                &cfg_rot,
                &os_rot,
                &missing_dl,
                &json!({"supply": "battery", "battery_state": "Discharging"}),
                &json!({}),
                &json!({"total_bytes": 0, "categories": []}),
                "recording",
                None,
                ts,
                &ctx_rot,
                true,
                None,
            )
            .unwrap();
            assert_eq!(rep_fb.saved_path.parent(), Some(fallback_dir.as_path()));
            let rep_dl = collect_report_with_options(
                &cfg_rot,
                &os_rot,
                &real_dl,
                &json!({"supply": "battery", "battery_state": "Discharging"}),
                &json!({}),
                &json!({"total_bytes": 0, "categories": []}),
                "recording",
                None,
                ts,
                &ctx_rot,
                true,
                None,
            )
            .unwrap();
            assert_eq!(rep_dl.saved_path.parent(), Some(real_dl.as_path()));
            generated_fnames.push(rep_fb.filename);
        }
        // Assert exact surviving genuine report names INDEPENDENTLY without calling production identity helpers!
        for old_fname in &generated_fnames[0..4] {
            assert!(
                !fallback_dir.join(old_fname).exists(),
                "Oldest genuine fallback report {old_fname} should have been rotated out"
            );
        }
        for kept_fname in &generated_fnames[4..14] {
            assert!(
                fallback_dir.join(kept_fname).is_file(),
                "Recent genuine fallback report {kept_fname} must remain in top 10"
            );
        }
        assert_eq!(
            fs::read(fallback_dir.join("power-timeline-diag-notes-20200101-120000.json")).unwrap(),
            foreign_unrelated_notes
        );
        assert_eq!(
            fs::read(fallback_dir.join("power-timeline-diag-notes-20200101-120001.json")).unwrap(),
            near_miss_notes
        );
        // All unrelated files + UTF-8 multibyte + invalid date + overlong slug + non-report JSON + symlink MUST survive untouched!
        assert_eq!(fs::read(fallback_dir.join("notes.json")).unwrap(), b"keep-fallback-notes");
        assert_eq!(fs::read(fallback_dir.join("power-timeline-diag-custom.json")).unwrap(), b"keep-non-ts");
        assert_eq!(
            fs::read(fallback_dir.join("power-timeline-diag-测试-20261228-1234.json")).unwrap(),
            b"keep-utf8-multibyte"
        );
        assert_eq!(
            fs::read(fallback_dir.join("power-timeline-diag-notes-00000000-000000.json")).unwrap(),
            b"keep-invalid-date"
        );
        assert_eq!(
            fs::read(fallback_dir.join("power-timeline-diag-notes-20260229-120000.json")).unwrap(),
            b"keep-nonleap-feb29"
        );
        assert_eq!(
            fs::read(fallback_dir.join("power-timeline-diag-slug-way-longer-than-twenty-eight-chars-20261228-000000.json")).unwrap(),
            b"keep-overlong-slug"
        );
        assert_eq!(
            fs::read(fallback_dir.join("power-timeline-diag--double--dash-20261228-000000.json")).unwrap(),
            b"keep-invalid-slug"
        );
        assert_eq!(
            fs::read(fallback_dir.join("power-timeline-diag-notes-20261228-000000.json")).unwrap(),
            br#"{"unrelated_user_json":true}"#
        );
        assert_eq!(fs::read(fallback_dir.join("readme.txt")).unwrap(), b"keep-txt");
        assert!(
            fs::symlink_metadata(fallback_dir.join("power-timeline-diag-deck-20200101-000000.json"))
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert_eq!(fs::read(&sym_target).unwrap(), b"keep-sym-target");

        // All 14 exported reports + user's personal file in ~/Downloads/ remain untouched (15 files)
        let dl_count = fs::read_dir(&real_dl).unwrap().count();
        assert_eq!(dl_count, 15);
        assert_eq!(fs::read(real_dl.join("my-personal-note.json")).unwrap(), b"keep-user-file");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn diagnostics_marks_ambiguous_steamdeck_hwmon_as_unreadable() {
        let root = temp_dir("ambiguous-hwmon");
        let sys = root.join("sys");
        for hw in ["hwmon0", "hwmon1"] {
            let dir = sys.join("class/hwmon").join(hw);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("name"), "steamdeck_hwmon
").unwrap();
            fs::write(dir.join("fan1_target"), "0
").unwrap();
        }
        let cfg = Config {
            runtime: root.join("runtime"),
            settings: None,
            sys_root: sys,
            proc_root: root.join("proc"),
            steam_root: root.join(".steam/steam"),
            plugin_root: root.clone(),
            fan_directory: root.join("fan"),
            clock_file: None,
            manual: true,
            max_bytes: 1024 * 1024,
        };
        let guards = inspect_access_and_guards(&cfg);
        assert_eq!(guards["fan"]["hwmon_matches"], 2);
        assert_eq!(guards["fan"]["hwmon_ambiguous"], true);
        assert_eq!(guards["fan"]["fan1_target_readable"], false);
        assert_eq!(guards["fan"]["fan1_target_writable"], false);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn parses_dbus_interfaces_upower_battery_paths_and_privacy_denylist() {
        let xml = r#"<node>
            <interface name="com.steampowered.SteamOSManager1.BatteryChargeLimit1"/>
            <interface name="com.steampowered.SteamOSManager1.FanControl1"/>
            <interface name="com.steampowered.SteamOSManager1.BatteryChargeLimit1"/>
            <interface name="org.freedesktop.DBus.Properties"/>
        </node>"#;
        assert_eq!(
            parse_dbus_introspect_interfaces(xml, "com.steampowered.SteamOSManager1."),
            vec!["BatteryChargeLimit1".to_string(), "FanControl1".to_string()]
        );

        let upower = r#"ao 3 "/org/freedesktop/UPower/devices/battery_BAT1" "/org/freedesktop/UPower/devices/line_power_ACAD" "/org/freedesktop/UPower/devices/mouse_secret_123""#;
        assert_eq!(
            parse_upower_device_names(upower),
            vec!["battery_BAT1".to_string(), "line_power_ACAD".to_string()]
        );

        let (p0, acpi0) = sanitize_battery_device_path(Path::new(
            "/sys/devices/LNXSYSTM:00/LNXSYBUS:00/PNP0C0A:01/power_supply/BAT1",
        ));
        assert_eq!(p0, "LNXSYSTM:00/LNXSYBUS:00/PNP0C0A:01/power_supply/BAT1");
        assert_eq!(acpi0.as_deref(), Some("PNP0C0A:01"));
        let (p1, _) = sanitize_battery_device_path(Path::new(
            "/sys/devices/weird space segment/ACPI0003:00",
        ));
        assert!(p1.contains("<redacted>"));

        let dirty = json!({
            "serial_number": "SN123",
            "steam_id": "76561198000000000",
            "cmdline": "/home/deck/game",
            "hid_uniq": "aa:bb:cc:dd:ee:ff",
            "safe": "ok"
        });
        let clean = sanitize_json_value(&dirty);
        assert!(clean.get("serial_number").is_none());
        assert!(clean.get("steam_id").is_none());
        assert!(clean.get("cmdline").is_none());
        assert!(clean.get("hid_uniq").is_none());
        assert_eq!(clean["safe"], "ok");

        // gpu_metrics supported_abi detection
        let root = temp_dir("gpu-metrics-abi");
        let ok_path = root.join("ok.bin");
        let bad_path = root.join("bad.bin");
        let mut v24 = vec![0u8; 168];
        v24[..4].copy_from_slice(&[168, 0, 2, 4]);
        fs::write(&ok_path, &v24).unwrap();
        fs::write(&bad_path, [80, 0, 1, 3, 0, 0]).unwrap();
        assert!(gpu_metrics_header(&ok_path).unwrap().contains("supported_abi=true"));
        assert!(gpu_metrics_header(&bad_path).unwrap().contains("supported_abi=false"));
        // Truncated 6-byte v3.0 header claiming size=264 must report supported_abi=false
        fs::write(&bad_path, [8, 1, 3, 0, 0, 0]).unwrap();
        assert!(gpu_metrics_header(&bad_path).unwrap().contains("supported_abi=false"));
        let mut v30 = vec![0u8; 264];
        v30[..4].copy_from_slice(&[8, 1, 3, 0]);
        fs::write(&ok_path, &v30).unwrap();
        assert!(gpu_metrics_header(&ok_path).unwrap().contains("supported_abi=true"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn collects_multi_device_capabilities_writable_nodes_rapl_imu_and_fdinfo() {
        use std::os::unix::fs::symlink;
        let root = temp_dir("multi-dev-caps");
        let sys = root.join("sys");
        let proc_root = root.join("proc");

        // Battery symlink resolving to PNP0C0A:01 + charge control attributes
        let real_bat = sys.join("devices/LNXSYSTM:00/LNXSYBUS:00/PNP0C0A:01");
        fs::create_dir_all(&real_bat).unwrap();
        let bat_dir = sys.join("class/power_supply/BAT1");
        fs::create_dir_all(&bat_dir).unwrap();
        symlink(&real_bat, bat_dir.join("device")).unwrap();
        fs::write(bat_dir.join("charge_control_end_threshold"), "80
").unwrap();
        fs::write(bat_dir.join("charge_control_start_threshold"), "70
").unwrap();
        fs::write(bat_dir.join("charge_behaviour"), "[auto] inhibit-charge
").unwrap();

        // Hwmon fan/pwm + auto_point exclusion
        let hw = sys.join("class/hwmon/hwmon4");
        fs::create_dir_all(&hw).unwrap();
        fs::write(hw.join("name"), "msi_wmi_platform
").unwrap();
        fs::write(hw.join("pwm1_enable"), "2
").unwrap();
        fs::write(hw.join("pwm1_auto_point1_pwm"), "0
").unwrap();

        // Platform profile + vendor drivers + GPU modules
        fs::create_dir_all(sys.join("firmware/acpi")).unwrap();
        fs::write(sys.join("firmware/acpi/platform_profile"), "balanced
").unwrap();
        fs::write(
            sys.join("firmware/acpi/platform_profile_choices"),
            "low-power balanced performance
",
        )
        .unwrap();
        let msi_drv = sys.join("bus/platform/drivers/msi_wmi_platform");
        fs::create_dir_all(msi_drv.join("msi-wmi")).unwrap();
        fs::write(msi_drv.join("bind"), "").unwrap();
        fs::create_dir_all(sys.join("module/xe")).unwrap();

        // Intel RAPL domains
        let rapl = sys.join("class/powercap/intel-rapl:0");
        fs::create_dir_all(rapl.join("intel-rapl:0:0")).unwrap();
        fs::write(rapl.join("name"), "package-0
").unwrap();
        fs::write(rapl.join("energy_uj"), "1000000
").unwrap();
        fs::write(rapl.join("max_energy_range_uj"), "262143328850
").unwrap();
        fs::write(rapl.join("intel-rapl:0:0/name"), "core
").unwrap();
        fs::write(rapl.join("intel-rapl:0:0/energy_uj"), "500000
").unwrap();

        // IIO IMU, hidraw (with secret HID_UNIQ that must not leak), evdev
        let iio = sys.join("bus/iio/devices/iio:device0");
        fs::create_dir_all(&iio).unwrap();
        fs::write(iio.join("name"), "bmi323-imu
").unwrap();
        fs::write(iio.join("in_accel_x_raw"), "0
").unwrap();
        fs::write(iio.join("in_anglvel_x_raw"), "0
").unwrap();
        fs::write(iio.join("sampling_frequency"), "400
").unwrap();

        let hid = sys.join("class/hidraw/hidraw0/device");
        fs::create_dir_all(&hid).unwrap();
        fs::write(
            hid.join("uevent"),
            "DRIVER=hid-generic
HID_ID=0003:00000DB0:00001901
HID_UNIQ=secret-serial-999
",
        )
        .unwrap();
        fs::write(hid.join("report_descriptor"), vec![0u8; 64]).unwrap();

        let ev = sys.join("class/input/event10/device");
        fs::create_dir_all(ev.join("id")).unwrap();
        fs::create_dir_all(ev.join("capabilities")).unwrap();
        fs::write(ev.join("id/vendor"), "0db0
").unwrap();
        fs::write(ev.join("id/product"), "1901
").unwrap();
        fs::write(ev.join("id/bustype"), "0003
").unwrap();
        fs::write(ev.join("capabilities/ff"), "1070000 0
").unwrap();
        fs::write(ev.join("capabilities/abs"), "3003f
").unwrap();

        // Proc fdinfo GPU attribution aggregate
        let fdinfo = proc_root.join("4242/fdinfo");
        fs::create_dir_all(&fdinfo).unwrap();
        fs::write(
            fdinfo.join("7"),
            "pos:	0
drm-driver:	xe
drm-engine-rcs:	1200 ns
",
        )
        .unwrap();

        let caps = collect_device_capabilities(&sys, &proc_root, Duration::from_millis(2));
        assert_eq!(caps["battery_paths"]["BAT1"]["acpi_node"], "PNP0C0A:01");
        assert_eq!(
            caps["writable_nodes"]["class/power_supply/BAT1/charge_control_end_threshold"]["writable"],
            true
        );
        assert_eq!(
            caps["writable_nodes"]["class/hwmon/hwmon4(msi_wmi_platform)/pwm1_enable"]["readable"],
            true
        );
        assert!(caps["writable_nodes"]
            .as_object()
            .unwrap()
            .keys()
            .all(|k| !k.contains("auto_point")));
        assert_eq!(caps["platform_drivers"]["msi_wmi_platform"]["present"], true);
        assert_eq!(caps["platform_drivers"]["msi_wmi_platform"]["bound"], 1);
        assert_eq!(caps["platform_profile"]["current"], "balanced");
        assert_eq!(caps["gpu_modules"], json!(["xe"]));
        assert_eq!(caps["rapl_probe"].as_array().unwrap().len(), 2);
        assert_eq!(caps["input_and_imu"]["iio"][0]["has_gyro"], true);
        assert_eq!(caps["input_and_imu"]["hidraw"][0]["hid_id"], "0003:00000DB0:00001901");
        assert_eq!(caps["input_and_imu"]["hidraw"][0]["report_descriptor_bytes"], 64);
        assert!(!caps.to_string().contains("secret-serial-999"));
        assert!(!caps.to_string().contains("4242"));
        assert_eq!(caps["input_and_imu"]["evdev"][0]["has_ff"], true);
        assert_eq!(caps["gpu_attribution_probe"]["drivers_seen"], json!(["xe"]));
        assert_eq!(
            caps["gpu_attribution_probe"]["engine_fields_seen"],
            json!(["drm-engine-rcs"])
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn minimal_hardware_profile_and_prefilled_share_issue_url() {
        let root = std::env::temp_dir().join(format!("pt-min-hw-{}", random_token()));
        let sys = root.join("sys");
        fs::create_dir_all(sys.join("class/dmi/id")).unwrap();
        fs::write(sys.join("class/dmi/id/board_vendor"), "ASUSTeK\n").unwrap();
        fs::write(sys.join("class/dmi/id/board_name"), "RC72LA\n").unwrap();
        fs::write(sys.join("class/dmi/id/product_name"), "ROG Ally X\n").unwrap();
        fs::create_dir_all(sys.join("class/drm/card0/device")).unwrap();
        fs::write(sys.join("class/drm/card0/device/gpu_metrics"), [0x60, 0x00, 0x01, 0x03]).unwrap();
        let os_rel = root.join("os-release");
        fs::write(&os_rel, "ID=bazzite\nVERSION_ID=\"41\"\n").unwrap();

        let p1 = collect_minimal_hardware_profile(
            &sys,
            &os_rel,
            &json!({"battery_percent": 80.0, "battery_w": 12.5, "apu_w": 9.0}),
            &json!({"fan_rpm": 2400.0}),
        );
        assert_eq!(p1.board_vendor, "ASUSTeK");
        assert_eq!(p1.board_name, "RC72LA");
        assert_eq!(p1.os_id, "bazzite");
        assert_eq!(p1.os_ver, "41");
        assert_eq!(p1.power_path, "battery_sensor");
        assert_eq!(p1.gpu_metrics_kind, "gpu_metrics_v1.3");
        assert_eq!(p1.missing_mask, "none");

        fs::create_dir_all(sys.join("class/powercap/intel-rapl:0")).unwrap();
        let p2 = collect_minimal_hardware_profile(&sys, &os_rel, &json!({}), &json!({}));
        assert_eq!(p2.power_path, "rapl");
        assert_eq!(p2.missing_mask, "battery_percent,battery_w,apu_w,fan_rpm");

        let url = build_prefilled_issue_url("[PowerTimeline PT-2345-6789] ROG Ally X", "Diagnostic Code: PT-2345-6789");
        assert!(url.starts_with(FEEDBACK_ISSUE_URL));
        assert!(url.contains("PT-2345-6789"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn covers_v3_metrics_usb_removable_inputplumber_and_topology_redaction() {
        let root = std::env::temp_dir().join(format!("pt-diag-v3-{}", random_token()));
        let sys = root.join("sys");
        let proc_root = root.join("proc");
        fs::create_dir_all(sys.join("class/dmi/id")).unwrap();
        fs::write(sys.join("class/dmi/id/product_name"), "ROG Xbox Ally X RC73XA\n").unwrap();
        fs::write(sys.join("class/dmi/id/board_name"), "RC73XA\n").unwrap();

        // USB bus entries: root hub usb1, interface 1-3:1.0, invalid 1-a, fixed 1-3, removable 1-1
        for (rel, val) in [
            ("bus/usb/devices/usb1/version", " 2.00\n"),
            ("bus/usb/devices/1-3:1.0/bInterfaceClass", "03\n"),
            ("bus/usb/devices/1-a/idVendor", "0000\n"),
            ("bus/usb/devices/1-3/idVendor", "0b05\n"),
            ("bus/usb/devices/1-3/idProduct", "1b4c\n"),
            ("bus/usb/devices/1-3/bDeviceClass", "00\n"),
            ("bus/usb/devices/1-3/removable", "fixed\n"),
            ("bus/usb/devices/1-3/product", "ASUS Controller\n"),
            ("bus/usb/devices/1-1/idVendor", "0bda\n"),
            ("bus/usb/devices/1-1/idProduct", "8153\n"),
            ("bus/usb/devices/1-1/bDeviceClass", "00\n"),
            ("bus/usb/devices/1-1/removable", "removable\n"),
            ("bus/usb/devices/1-1/product", "USB LAN\n"),
        ] {
            let target = sys.join(rel);
            fs::create_dir_all(target.parent().unwrap()).unwrap();
            fs::write(target, val).unwrap();
        }

        // InputPlumber capability maps under host_root/usr/share/inputplumber/capability_maps
        let map_dir = root.join("usr/share/inputplumber/capability_maps");
        fs::create_dir_all(&map_dir).unwrap();
        fs::write(map_dir.join("readme.txt"), "ignore\n").unwrap();
        fs::write(map_dir.join("claw_map.yaml"), "Guide + North\n").unwrap();
        fs::write(map_dir.join("ally_xbox.yaml"), "chord: [Guide, North]\n").unwrap();
        fs::write(map_dir.join("ally_plain.yml"), "buttons: [South]\n").unwrap();

        let caps = collect_device_capabilities(&sys, &proc_root, Duration::from_millis(2));
        let usb = caps["usb_devices"].as_array().unwrap();
        assert_eq!(usb.len(), 2);
        assert!(usb.iter().any(|u| u["node"] == "1-3" && u["is_internal_fixed"] == true));
        assert!(usb.iter().any(|u| u["node"] == "1-1" && u["is_internal_fixed"] == false));
        let maps = caps["input_and_imu"]["inputplumber_maps"].as_array().unwrap();
        assert_eq!(maps.len(), 2);
        assert!(maps.iter().any(|m| m["file"] == "ally_xbox.yaml" && m["has_guide_x_chord"] == true));
        assert!(maps.iter().any(|m| m["file"] == "ally_plain.yml" && m["has_guide_x_chord"] == false));

        // gpu_metrics v3.0 decoded summary
        let mut v3 = vec![0u8; 264];
        v3[0..2].copy_from_slice(&(264u16).to_le_bytes());
        v3[2] = 3;
        v3[3] = 0;
        v3[120..124].copy_from_slice(&(15_000u32).to_le_bytes());
        v3[124..128].copy_from_slice(&(8_000u32).to_le_bytes());
        v3[132..136].copy_from_slice(&(6_000u32).to_le_bytes());
        v3[136 + 4..136 + 6].copy_from_slice(&(1_250u16).to_le_bytes());
        let gm_path = root.join("gpu_metrics_v3");
        fs::write(&gm_path, &v3).unwrap();
        let (summary_opt, b64_opt) = capture_gpu_metrics_bundle(&gm_path, Duration::from_millis(1));
        let summary = summary_opt.unwrap();
        assert!(summary.contains("apu_w=15.000"));
        assert!(summary.contains("soc_w=null"));
        assert!(summary.contains("v3_nonzero_mask=0x0004"));
        assert!(summary.contains("v3_observed_nonzero_mask=0x0004"));
        assert!(b64_opt.unwrap().len() > 200);
        assert!(gpu_metrics_decoded_summary(&root.join("missing")).is_none());

        // Separate single-button blocks for Guide and North must NOT false-positive has_guide_x_chord
        let separate_yaml = "mapping:\n  - name: GuideBtn\n    target_events:\n      - gamepad:\n          button: Guide\n  - name: XBtn\n    target_events:\n      - gamepad:\n          button: North\n";
        let (sep_flag, sep_chords) = parse_inputplumber_chords(separate_yaml);
        assert!(!sep_flag);
        assert!(sep_chords.is_empty());

        // Single mapping block targeting Guide + North together MUST trigger has_guide_x_chord
        let combined_yaml = "mapping:\n  - name: CommandCenter\n    target_events:\n      - gamepad:\n          button: Guide\n      - gamepad:\n          button: North\n";
        let (comb_flag, comb_chords) = parse_inputplumber_chords(combined_yaml);
        assert!(comb_flag);
        assert_eq!(comb_chords.len(), 1);
        assert_eq!(comb_chords[0]["source"], "CommandCenter");

        // S1-5 regression: 1-to-1 single-button remap (source_event Guide -> target_events North) MUST NOT be misclassified as Guide+North chord!
        let remap_1to1_yaml = "mapping:\n  - name: SwapGuideToNorth\n    source_event:\n      gamepad:\n        button: Guide\n    target_events:\n      - gamepad:\n          button: North\n";
        let (remap_flag, remap_chords) = parse_inputplumber_chords(remap_1to1_yaml);
        assert!(!remap_flag, "1-to-1 Guide -> North remap must not trigger Guide+North chord");
        assert!(remap_chords.is_empty(), "1-to-1 remap must not produce multi-button chord entry");

        // P1-9 regression: 4-space (and 6-space) indented separate 1-to-1 mappings (South -> Guide, West -> North)
        // MUST NEVER be merged across mapping items into a fake Guide+North chord!
        let four_space_separate_yaml = "version: 1\nkind: DeviceProfile\nmapping:\n    - name: SouthToGuide\n      source_event:\n        gamepad:\n          button: South\n      target_events:\n        - gamepad:\n            button: Guide\n    - name: WestToNorth\n      source_event:\n        gamepad:\n          button: West\n      target_events:\n        - gamepad:\n            button: North\n";
        let (fs_flag, fs_chords) = parse_inputplumber_chords(four_space_separate_yaml);
        assert!(!fs_flag, "4-space indented separate 1:1 mappings must not merge into Guide+North chord");
        assert!(fs_chords.is_empty(), "4-space indented separate 1:1 mappings must emit 0 chords");

        let four_space_real_chord = "mapping:\n    - name: FourSpaceCC\n      source_event:\n        gamepad:\n          button: QuickAccess\n      target_events:\n        - gamepad:\n            button: Guide\n        - gamepad:\n            button: North\n";
        let (fsc_flag, fsc_chords) = parse_inputplumber_chords(four_space_real_chord);
        assert!(fsc_flag);
        assert_eq!(fsc_chords.len(), 1);

        // S1-5 extra: multi-source -> single-target chord is recorded in chords without false-positiving Guide+North emission
        let multi_src_yaml = "mapping:\n  - name: DualChordToQam\n    source_events:\n      - gamepad:\n          button: Guide\n      - gamepad:\n          button: South\n    target_events:\n      - gamepad:\n          button: QuickAccess\n";
        let (ms_flag, ms_chords) = parse_inputplumber_chords(multi_src_yaml);
        assert!(!ms_flag);
        assert_eq!(ms_chords.len(), 1);
        assert_eq!(ms_chords[0]["source_buttons"], json!(["Guide", "South"]));
        assert_eq!(ms_chords[0]["targets"], json!(["QuickAccess"]));

        // S1-4 + P1-6 deterministic regression:
        // Case A: Frame 0..1 expose 8 cores (mask 0xdc54),
        // Frame 2 has 2 cores enter C6 sleep (mask 0x9c44 -> active_cores=6, apu_w=12.500), and Frame 3
        // is corrupt/truncated -> raw_b64 and decoded MUST both pair from Frame 2 while union mask stays 0xdc54!
        let make_v3_frame = |apu_mw: u32, slot_mask: u16| -> Vec<u8> {
            let mut f = vec![0u8; 264];
            f[0..2].copy_from_slice(&(264u16).to_le_bytes());
            f[2] = 3;
            f[3] = 0;
            f[120..124].copy_from_slice(&apu_mw.to_le_bytes());
            f[124..128].copy_from_slice(&(6_000u32).to_le_bytes());
            f[132..136].copy_from_slice(&(5_000u32).to_le_bytes());
            for slot in 0..16usize {
                if (slot_mask & (1u16 << slot)) != 0 {
                    f[136 + slot * 2..138 + slot * 2].copy_from_slice(&(850u16).to_le_bytes());
                }
            }
            f
        };
        let mut burst_frames = std::collections::VecDeque::from(vec![
            Some(make_v3_frame(16_000, 0x4010)),
            Some(make_v3_frame(15_500, 0x9c44)),
            Some(make_v3_frame(12_500, 0x9c44)),
            Some(b"truncated_corrupt_tail".to_vec()),
        ]);
        let (paired_dec, paired_b64) =
            capture_gpu_metrics_bundle_with(Duration::ZERO, || burst_frames.pop_front().flatten());
        assert!(burst_frames.is_empty(), "all 4 burst samples must be polled");
        let paired_bytes = {
            use base64::Engine as _;
            base64::engine::general_purpose::STANDARD.decode(paired_b64.unwrap())
        }
        .unwrap();
        let redecoded = crate::metrics::decode_gpu_metrics(&paired_bytes)
            .expect("saved raw_b64 must decode cleanly to match decoded summary");
        assert_eq!(redecoded.apu_w, Some(12.5));
        assert_eq!(redecoded.cores_w.len(), 6);
        let paired_summary = paired_dec.unwrap();
        assert!(paired_summary.contains("apu_w=12.500"));
        assert!(paired_summary.contains("active_cores=6"));
        assert!(paired_summary.contains("v3_nonzero_mask=0x9c44"));
        assert!(paired_summary.contains("v3_observed_nonzero_mask=0xdc54"));

        // P1-6 Case B: Frame 0 = 18.5W (0x4010), Frame 1 = transient read failure (None),
        // Frame 2 = 12.5W (0x9c44), Frame 3 = 12.5W (0x9c44) -> ALL 4 reads attempted, recovers 12.500W + union 0xdc54!
        let mut transient_fail_frames = std::collections::VecDeque::from(vec![
            Some(make_v3_frame(18_500, 0x4010)),
            None,
            Some(make_v3_frame(12_500, 0x9c44)),
            Some(make_v3_frame(12_500, 0x9c44)),
        ]);
        let mut poll_calls = 0usize;
        let (rec_dec, rec_b64) = capture_gpu_metrics_bundle_with(Duration::ZERO, || {
            poll_calls += 1;
            transient_fail_frames.pop_front().flatten()
        });
        assert_eq!(poll_calls, 4, "must attempt all 4 sampling opportunities even after frame 2 fails");
        let rec_summary = rec_dec.unwrap();
        assert!(rec_summary.contains("apu_w=12.500"), "got {rec_summary}");
        assert!(rec_summary.contains("v3_observed_nonzero_mask=0xdc54"), "got {rec_summary}");
        let rec_raw = {
            use base64::Engine as _;
            base64::engine::general_purpose::STANDARD.decode(rec_b64.unwrap()).unwrap()
        };
        assert_eq!(crate::metrics::decode_gpu_metrics(&rec_raw).unwrap().apu_w, Some(12.5));

        // P1-6 Case C: All 4 frames fail (None, empty, corrupt, None) -> 4 reads attempted, decoded=None, fallback raw captured
        let mut all_bad = std::collections::VecDeque::from(vec![
            None,
            Some(Vec::new()),
            Some(b"bad_abi".to_vec()),
            None,
        ]);
        let mut bad_calls = 0usize;
        let (bad_dec, bad_b64) = capture_gpu_metrics_bundle_with(Duration::ZERO, || {
            bad_calls += 1;
            all_bad.pop_front().flatten()
        });
        assert_eq!(bad_calls, 4);
        assert!(bad_dec.is_none());
        assert!(bad_b64.is_some());

        // S2-1 regression: sanitize_power_summary preserves real power_info.adapter, estimate, charge_limit_supported & sailing_supported
        let real_pinfo = json!({
            "battery": {
                "board_model": "ROG Xbox Ally X RC73XA",
                "pack_layout": "rect_pack",
                "series_cells": 4,
                "cycle_count": 12,
                "capacity_ratio_percent": 99.2,
                "charge_limit_supported": true,
                "sailing_supported": false,
            },
            "adapter": { "protocol": "PD", "voltage_v": 20.0, "current_a": 3.25, "limit_w": 65.0 },
            "estimate": { "status": "available", "seconds": 1800, "source": "upower" },
            "last_charge": { "percent": 80.0 },
        });
        let mut test_trunc = Vec::new();
        let psum = sanitize_power_summary(
            &real_pinfo,
            &json!({"cores_w": [0.8, 0.9]}),
            None,
            &json!({"battery_percent": 75.0, "apu_w": 12.0, "apu_source": "gpu_metrics"}),
            &mut test_trunc,
        );
        assert_eq!(psum["adapter"]["protocol"], "PD");
        assert_eq!(psum["pd_contract"]["limit_w"], 65.0);
        assert_eq!(psum["estimate"]["seconds"], 1800);
        assert_eq!(psum["charge_limit_supported"], true);
        assert_eq!(psum["sailing_supported"], false);
        assert_eq!(psum["battery_health_current"], 99.2);

        // CPU topology core_ids probe
        fs::create_dir_all(sys.join("devices/system/cpu/cpu0/topology")).unwrap();
        fs::create_dir_all(sys.join("devices/system/cpu/cpu1/topology")).unwrap();
        fs::create_dir_all(sys.join("devices/system/cpu/cpufreq")).unwrap();
        fs::write(sys.join("devices/system/cpu/cpu0/topology/core_id"), "0\n").unwrap();
        fs::write(sys.join("devices/system/cpu/cpu1/topology/core_id"), "0\n").unwrap();
        assert_eq!(collect_cpu_core_ids(&sys), (vec![[0, 0], [1, 0]], false));

        // sanitize_topology_summary strips SSID / IPv4 / MAC while keeping USB-C & board summary
        assert_eq!(sanitize_topology_summary(&json!(null), &mut test_trunc), json!({}));
        let raw_topo = json!({
            "usb_c": {
                "supply_protocol": "pd",
                "is_direct_charger": false,
                "is_reverse_power": false,
                "dock": { "present": true },
                "displays": [{ "connector": "DP-1", "name": "SecretMonitor", "width": 3840, "height": 2160, "refresh_hz": 120 }],
                "peripherals": [{ "usb_path": "1-1.2", "category": "network", "vid": "0bda", "pid": "8153", "controller_kind": "other", "speed_mbps": 5000 }]
            },
            "internal": {
                "board": { "model": "RC73XA", "ram_gb": 24 },
                "tf_card": { "size_gb": 512 },
                "wifi": { "ssid": "MyHomeSecretWiFi", "ipv4": "192.168.50.99" },
                "charge_limit_pct": 80
            },
            "bluetooth": {
                "devices": [{ "mac": "AA:BB:CC:DD:EE:FF", "name": "MyHeadset" }]
            }
        });
        let safe_topo = sanitize_topology_summary(&raw_topo, &mut test_trunc);
        let dumped = safe_topo.to_string();
        assert!(!dumped.contains("MyHomeSecretWiFi"));
        assert!(!dumped.contains("192.168.50.99"));
        assert!(!dumped.contains("AA:BB:CC:DD:EE:FF"));
        assert_eq!(safe_topo["usb_c"]["dock_present"], true);
        assert_eq!(safe_topo["usb_c"]["peripherals"][0]["vid"], "0bda");
        assert_eq!(safe_topo["usb_c"]["displays"][0]["connector"], "DP-1");
        assert_eq!(safe_topo["bluetooth_devices_count"], 1);
        assert_eq!(safe_topo["tf_card_present"], true);

        // P1-8: Multi-tier USB port node (e.g. 1-1.2.3.4) in usb_path is preserved verbatim, while IPv4 is still redacted
        let multi_usb_topo = json!({
            "usb_c": {
                "peripherals": [
                    { "usb_path": "1-1.2.3.4", "category": "hub", "vid": "0bda", "pid": "5411" },
                    { "usb_path": "192.168.1.9", "category": "bad", "vid": "0000", "pid": "0000" }
                ]
            }
        });
        let safe_multi_usb = sanitize_topology_summary(&multi_usb_topo, &mut test_trunc);
        assert_eq!(safe_multi_usb["usb_c"]["peripherals"][0]["usb_path"], "1-1.2.3.4");
        assert_eq!(safe_multi_usb["usb_c"]["peripherals"][1]["usb_path"], "<ip>");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn real_collector_handles_utf8_fallback_rotation_328b_gpu_metrics_and_inputplumber_yaml_edge_cases() {
        use base64::Engine as _;
        let root = temp_dir("p01-p14-p16-real-collector");
        let sys = root.join("sys");
        let proc_root = root.join("proc");
        let runtime = root.join("runtime");
        let fallback_dir = runtime.join("diagnostics");
        let os_rel = root.join("os-release");
        // Force fallback to runtime/diagnostics by making downloads_dir a regular file!
        let blocked_downloads = root.join("blocked-downloads-file");
        fs::create_dir_all(&sys).unwrap();
        fs::create_dir_all(&proc_root).unwrap();
        fs::create_dir_all(&fallback_dir).unwrap();
        fs::write(&blocked_downloads, b"not-a-dir").unwrap();
        fs::write(&os_rel, "NAME=SteamOS\nPRETTY_NAME=\"SteamOS 3.9\"\n").unwrap();
        fs::create_dir_all(sys.join("class/dmi/id")).unwrap();
        fs::write(sys.join("class/dmi/id/product_name"), "ROG Xbox Ally X
").unwrap();
        fs::write(sys.join("class/dmi/id/board_name"), "RC73XA
").unwrap();

        // 1. P1-4: 328-byte valid gpu_metrics v3.0 frame (size=328, major=3, minor=0) read from real file!
        let drm_dev = sys.join("class/drm/card0/device");
        fs::create_dir_all(&drm_dev).unwrap();
        fs::write(drm_dev.join("vendor"), "0x1002
").unwrap();
        let mut frame_328 = vec![0u8; 328];
        frame_328[0..2].copy_from_slice(&(328u16).to_le_bytes());
        frame_328[2] = 3;
        frame_328[3] = 0;
        frame_328[120..124].copy_from_slice(&(19_250u32).to_le_bytes()); // apu_w = 19.250
        frame_328[124..128].copy_from_slice(&(10_500u32).to_le_bytes()); // gpu_w = 10.500
        frame_328[132..136].copy_from_slice(&(7_125u32).to_le_bytes());  // cpu_w = 7.125
        frame_328[136..138].copy_from_slice(&(910u16).to_le_bytes());
        frame_328[320..328].copy_from_slice(b"TAIL328!");
        assert!(crate::metrics::decode_gpu_metrics(&frame_328).is_ok());
        fs::write(drm_dev.join("gpu_metrics"), &frame_328).unwrap();

        // 2. P1-6: Write both InputPlumber YAML files into real host capability_maps directory read by collector!
        let cap_map_dir = root.join("usr/share/inputplumber/capability_maps");
        fs::create_dir_all(&cap_map_dir).unwrap();
        // Counterexample A: two spaces after `-` (`-  source_event:`) 1-to-1 remap Guide -> North (MUST NOT be chord!)
        fs::write(
            cap_map_dir.join("ally_1to1_two_spaces.yaml"),
            "mapping:\n    -  source_event:\n         gamepad:\n           button: Guide\n       target_events:\n         - gamepad:\n             button: North\n",
        )
        .unwrap();
        // Counterexample B: inline YAML comments (`button: Guide # Home`) on genuine dual-target chord (MUST detect chord!)
        fs::write(
            cap_map_dir.join("ally_cc_commented.yaml"),
            "mapping: # active profile\n  - name: XboxAllyCC # chord\n    source_event:\n      gamepad:\n        button: QuickAccess # CC\n    target_events:\n      - gamepad:\n          button: Guide # Home\n      - gamepad:\n          button: North # X\n",
        )
        .unwrap();

        // 3. P0-1: Pre-seed fallback_dir with exact panic UTF-8 filename & invalid 00000000 timestamp filename
        let unicode_unrelated = fallback_dir.join("power-timeline-diag-测试-20261228-1234.json");
        let zero_ts_unrelated = fallback_dir.join("power-timeline-diag-notes-00000000-000000.json");
        fs::write(&unicode_unrelated, b"keep-chinese-unrelated").unwrap();
        fs::write(&zero_ts_unrelated, b"keep-zero-date-unrelated").unwrap();

        let cfg = Config {
            runtime: runtime.clone(),
            settings: None,
            sys_root: sys.clone(),
            proc_root: proc_root.clone(),
            steam_root: root.join(".steam/steam"),
            plugin_root: root.clone(),
            fan_directory: root.join("fan"),
            clock_file: None,
            manual: true,
            max_bytes: 64 * 1024 * 1024,
        };
        let ctx = DiagnosticRuntimeContext::default();

        // Export 11 real fallback reports across timestamps 1_798_200_000..1_798_200_010
        let mut last_doc = Value::Null;
        for step in 0..11u32 {
            let rep = collect_report_with_options(
                &cfg,
                &os_rel,
                &blocked_downloads,
                &json!({"supply": "battery", "battery_state": "Discharging"}),
                &json!({}),
                &json!({"total_bytes": 0, "categories": []}),
                "recording",
                None,
                1_798_200_000.0 + f64::from(step),
                &ctx,
                true,
                None,
            )
            .expect("collect_report_with_options must never panic on UTF-8 files in fallback_dir");
            assert_eq!(rep.saved_path.parent(), Some(fallback_dir.as_path()));
            last_doc = serde_json::from_slice(&rep.json_bytes).unwrap();
        }

        // Verify P0-1: Both unrelated files survive untouched, and exactly 10 genuine reports remain!
        assert!(unicode_unrelated.is_file(), "UTF-8 unrelated file must survive");
        assert!(zero_ts_unrelated.is_file(), "00000000-000000 unrelated file must survive");
        let fallback_entries: Vec<String> = fs::read_dir(&fallback_dir)
            .unwrap()
            .flatten()
            .filter_map(|e| e.file_name().to_str().map(str::to_string))
            .collect();
        assert_eq!(
            fallback_entries.len(),
            MAX_FALLBACK_DIAG_FILES + 2,
            "Expected 10 rotated genuine reports + 2 preserved unrelated files, got {fallback_entries:?}"
        );

        // Verify P1-4: 328-byte v3.0 frame saved byte-for-byte with decoded summary and zero truncation!
        assert_eq!(
            last_doc["sysfs_tree"]["class/drm/card0/device/gpu_metrics.header"],
            "len=328 size=328 format_rev=3 content_rev=0 supported_abi=true"
        );
        let saved_dec = last_doc["sysfs_tree"]["class/drm/card0/device/gpu_metrics.decoded"]
            .as_str()
            .expect("328B valid v3.0 frame must preserve decoded summary");
        assert!(saved_dec.contains("apu_w=19.250"));
        assert!(saved_dec.contains("gpu_w=10.500"));
        assert!(saved_dec.contains("cpu_w=7.125"));
        let saved_raw_b64 = last_doc["sysfs_tree"]["class/drm/card0/device/gpu_metrics.raw_b64"]
            .as_str()
            .expect("328B valid v3.0 frame must preserve raw_b64");
        let saved_raw = base64::engine::general_purpose::STANDARD.decode(saved_raw_b64).unwrap();
        assert_eq!(saved_raw.len(), 328);
        assert_eq!(saved_raw, frame_328);
        assert!(crate::metrics::decode_gpu_metrics(&saved_raw).is_ok());
        assert_eq!(last_doc["truncated_sections"], json!([]));

        // Verify P1-6: Real collector capability_maps file reading separates `-  source_event` Guide->North
        // while detecting `# Home` commented Guide+North chord!
        let maps = last_doc["device_capabilities"]["input_and_imu"]["inputplumber_maps"]
            .as_array()
            .unwrap();
        let map_1to1 = maps.iter().find(|m| m["file"] == "ally_1to1_two_spaces.yaml").unwrap();
        assert_eq!(map_1to1["has_guide_x_chord"], false, "2-space `-  source_event:` 1:1 remap must not produce chord: {map_1to1}");
        assert_eq!(map_1to1["active_chords"], json!([]));
        let map_commented = maps.iter().find(|m| m["file"] == "ally_cc_commented.yaml").unwrap();
        assert_eq!(map_commented["has_guide_x_chord"], true, "inline `# Home` YAML comments must still detect Guide+North chord: {map_commented}");
        assert_eq!(map_commented["active_chords"].as_array().unwrap().len(), 1);

        // Verify P1-4 oversized (> MAX_GPU_METRICS_RAW_BYTES = 4096 B) frame explicitly records truncation without saving broken bytes!
        let mut frame_5000 = vec![0u8; 5000];
        frame_5000[0..2].copy_from_slice(&(5000u16).to_le_bytes());
        frame_5000[2] = 3;
        frame_5000[3] = 0;
        fs::write(drm_dev.join("gpu_metrics"), &frame_5000).unwrap();
        let over_rep = collect_report_with_options(
            &cfg,
            &os_rel,
            &blocked_downloads,
            &json!({"supply": "battery", "battery_state": "Discharging"}),
            &json!({}),
            &json!({"total_bytes": 0, "categories": []}),
            "recording",
            None,
            1_798_200_099.0,
            &ctx,
            false,
            None,
        )
        .unwrap();
        let over_doc: Value = serde_json::from_slice(&over_rep.json_bytes).unwrap();
        let over_hdr = over_doc["sysfs_tree"]["class/drm/card0/device/gpu_metrics.header"]
            .as_str()
            .unwrap();
        assert!(over_hdr.contains("capture_truncated=true"), "got {over_hdr}");
        assert!(over_doc["sysfs_tree"].get("class/drm/card0/device/gpu_metrics.raw_b64").is_none());
        assert_eq!(over_doc["sysfs_truncated"], true);
        assert!(over_doc["truncated_categories"].as_array().unwrap().iter().any(|c| c == "gpu_metrics_raw"));
        assert!(over_doc["truncated_sections"].as_array().unwrap().iter().any(|s| s == "gpu_metrics_raw"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn r4_drm_120_item_cap_pairs_raw_source_mixed_over_cap_flags_truncation_and_yaml_quoted_inline_chords() {
        use base64::Engine as _;
        let root = temp_dir("r4-drm-yaml-burst");
        let sys = root.join("sys");
        let proc_root = root.join("proc");
        let host_maps = root.join("usr/share/inputplumber/capability_maps");
        fs::create_dir_all(&host_maps).unwrap();
        fs::create_dir_all(sys.join("class/dmi/id")).unwrap();
        fs::create_dir_all(proc_root.join("sys/kernel")).unwrap();
        fs::write(sys.join("class/dmi/id/product_name"), "ROG Xbox Ally X RC73XA\n").unwrap();
        fs::write(sys.join("class/dmi/id/board_name"), "RC73XA\n").unwrap();
        fs::write(proc_root.join("sys/kernel/osrelease"), "6.12.0-steamos\n").unwrap();
        let os_rel = root.join("os-release");
        fs::write(&os_rel, "NAME=SteamOS\n").unwrap();

        // Build a valid 328-byte v3.0 frame with all-zero core slots (mask 0x0000 -> active_cores MUST be 0, NEVER 16!)
        let mut zero_v3 = vec![0u8; 328];
        zero_v3[0..2].copy_from_slice(&(328u16).to_le_bytes());
        zero_v3[2] = 3;
        zero_v3[3] = 0;
        zero_v3[120..124].copy_from_slice(&(8_500u32).to_le_bytes());
        zero_v3[124..128].copy_from_slice(&(3_200u32).to_le_bytes());
        zero_v3[132..136].copy_from_slice(&(2_100u32).to_le_bytes());

        // 1. P1-5A + P1-6B: Mixed burst where sample 1 is 4,097 B (over cap!) and samples 2..4 are valid 328 B all-zero v3 frames
        let mut burst_step = 0usize;
        let mut frame_4097 = vec![0u8; 4097];
        frame_4097[0..2].copy_from_slice(&(4097u16).to_le_bytes());
        frame_4097[2] = 3;
        let (mixed_dec, mixed_b64, mixed_over_cap) =
            capture_gpu_metrics_bundle_with_cap(Duration::ZERO, || {
                burst_step += 1;
                if burst_step == 1 {
                    Some(frame_4097.clone())
                } else {
                    Some(zero_v3.clone())
                }
            });
        assert!(mixed_over_cap, "Mixed burst containing a 4097B frame MUST preserve saw_over_cap=true");
        let mixed_dec_str = mixed_dec.expect("Valid 328B frames in burst must still produce decoded summary");
        assert!(
            mixed_dec_str.contains("active_cores=0 v3_nonzero_mask=0x0000 v3_observed_nonzero_mask=0x0000 cores_w=[]"),
            "All-zero v3 frame must report active_cores=0 rather than 16 zero slots, got: {mixed_dec_str}"
        );
        let decoded_bytes = base64::engine::general_purpose::STANDARD
            .decode(mixed_b64.expect("Valid 328B frame must be saved"))
            .unwrap();
        assert_eq!(decoded_bytes.len(), 328);

        // 2. P1-4B: Create 26 DRM cards with 5 entries each (vendor + header + decoded + raw_b64 + raw_source => hits 120-entry cap mid-card!)
        // Every `.raw_b64` in `sysfs_tree` MUST have its paired `.raw_source` (0 orphans!).
        for idx in 0..26u32 {
            let cdev = sys.join(format!("class/drm/card{idx:02}/device"));
            fs::create_dir_all(&cdev).unwrap();
            fs::write(cdev.join("vendor"), "0x1002\n").unwrap();
            if idx % 2 == 1 {
                fs::write(cdev.join("device"), "0x150e\n").unwrap();
            }
            fs::write(cdev.join("gpu_metrics"), &zero_v3).unwrap();
        }

        // 3. P1-7: Write 4 capability map files in real `usr/share/inputplumber/capability_maps/`:
        //    (a) Quoted `"source_event"` 1-to-1 Guide -> North remap => false, []
        //    (b) Inline flow `{gamepad: {button: QuickAccess}}` -> `[{gamepad: {button: Guide}}, {gamepad: {button: North}}]` => true
        //    (c) Unknown section `debug_fallback: {gamepad: {button: Guide}}` + single target North => false, []
        //    (d) Unparseable/anchor YAML => `has_guide_x_chord: null` + `parse_error`
        fs::write(
            host_maps.join("ally_quoted_1to1.yaml"),
            "mapping:\n  - \"source_event\":\n      gamepad:\n        button: Guide\n    target_events:\n      - gamepad:\n          button: North\n",
        )
        .unwrap();
        fs::write(
            host_maps.join("ally_inline_flow.yaml"),
            "mapping:\n  - source_event: {gamepad: {button: QuickAccess}}\n    target_events: [{gamepad: {button: Guide}}, {gamepad: {button: North}}]\n",
        )
        .unwrap();
        fs::write(
            host_maps.join("ally_unknown_section.yaml"),
            "mapping:\n  - source_event:\n      gamepad:\n        button: South\n    unknown_metadata:\n      gamepad:\n        button: Guide\n    target_events:\n      - gamepad:\n          button: North\n",
        )
        .unwrap();
        fs::write(
            host_maps.join("ally_broken_anchor.yaml"),
            "mapping:\n  - source_event: *missing_anchor\n    target_events: [{gamepad: {button: Guide}\n",
        )
        .unwrap();

        let cfg = Config {
            runtime: root.join("runtime"),
            settings: None,
            sys_root: sys.clone(),
            proc_root: proc_root.clone(),
            steam_root: root.join("steam"),
            plugin_root: root.clone(),
            fan_directory: root.join("fan"),
            clock_file: None,
            manual: true,
            max_bytes: 64 * 1024 * 1024,
        };
        let rep = collect_report_with_options(
            &cfg,
            &os_rel,
            &root.join("dl"),
            &json!({"supply": "battery", "battery_state": "Discharging"}),
            &json!({}),
            &json!({"total_bytes": 0, "categories": []}),
            "recording",
            None,
            1_798_420_000.0,
            &DiagnosticRuntimeContext::default(),
            false,
            None,
        )
        .unwrap();
        let doc: Value = serde_json::from_slice(&rep.json_bytes).unwrap();
        assert!(
            doc["truncated_categories"].as_array().unwrap().iter().any(|c| c == "drm"),
            "26 DRM cards must hit the 120-item DRM category ceiling"
        );
        let tree = doc["sysfs_tree"].as_object().unwrap();
        let raw_b64_keys: Vec<&String> = tree.keys().filter(|k| k.ends_with("/gpu_metrics.raw_b64")).collect();
        let raw_src_keys: Vec<&String> = tree.keys().filter(|k| k.ends_with("/gpu_metrics.raw_source")).collect();
        assert!(!raw_b64_keys.is_empty());
        assert_eq!(
            raw_b64_keys.len(),
            raw_src_keys.len(),
            "CategoryCollector 120-item cap must never split gpu_metrics.raw_b64 from gpu_metrics.raw_source"
        );
        for bk in &raw_b64_keys {
            let prefix = bk.strip_suffix("/gpu_metrics.raw_b64").unwrap();
            assert!(
                tree.contains_key(&format!("{prefix}/gpu_metrics.raw_source")),
                "Missing paired raw_source for {bk}"
            );
        }

        let maps = doc["device_capabilities"]["input_and_imu"]["inputplumber_maps"]
            .as_array()
            .unwrap();
        let m_quoted = maps.iter().find(|m| m["file"] == "ally_quoted_1to1.yaml").unwrap();
        assert_eq!(m_quoted["has_guide_x_chord"], false, "Quoted source_event 1:1 remap must not trigger chord: {m_quoted}");
        assert_eq!(m_quoted["active_chords"], json!([]));
        assert!(m_quoted.get("parse_error").is_none());

        let m_inline = maps.iter().find(|m| m["file"] == "ally_inline_flow.yaml").unwrap();
        assert_eq!(m_inline["has_guide_x_chord"], true, "Inline flow dual-target Guide+North must trigger chord: {m_inline}");
        assert_eq!(m_inline["active_chords"][0]["source"], "QuickAccess");
        assert_eq!(m_inline["active_chords"][0]["targets"], json!(["Guide", "North"]));

        let m_unknown = maps.iter().find(|m| m["file"] == "ally_unknown_section.yaml").unwrap();
        assert_eq!(m_unknown["has_guide_x_chord"], false, "Unknown section buttons must never merge into targets: {m_unknown}");
        assert_eq!(m_unknown["active_chords"], json!([]));

        let m_broken = maps.iter().find(|m| m["file"] == "ally_broken_anchor.yaml").unwrap();
        assert!(m_broken["has_guide_x_chord"].is_null(), "Unparseable YAML must report null rather than false: {m_broken}");
        assert!(m_broken["parse_error"].as_str().is_some_and(|s| !s.is_empty()));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn r5_ipv6_and_bluez_dotted_mac_redaction_preserves_pci_hid_usb_and_rust_paths() {
        assert_eq!(
            sanitize_text("IPv6 connect [2001:db8::42]:443 failed"),
            "IPv6 connect [<ip>]:443 failed"
        );
        assert_eq!(
            sanitize_text("full 2001:0db8:0000:0000:0000:0000:0000:0001 and zone fe80::1%wlan0 and [fe80::2%eth0]:8443"),
            "full <ip> and zone <ip> and [<ip>]:8443"
        );
        assert_eq!(
            sanitize_text("v4mapped ::ffff:192.0.2.128 loopback ::1 label err:2001:db8::1 code:2001:db8::2"),
            "v4mapped <ip> loopback <ip> label err:<ip> code:<ip>"
        );
        assert_eq!(
            sanitize_text("8group_2digit aa:bb:cc:dd:ee:ff:00:11 vs mac aa:bb:cc:dd:ee:ff"),
            "8group_2digit <ip> vs mac <mac>"
        );
        assert_eq!(
            sanitize_text("/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF and mqtt.aabb.ccdd.eeff.service and /org/bluez/hci0/dev_112233445566"),
            "/org/bluez/hci0/dev_<mac> and mqtt.<mac>.service and /org/bluez/hci0/dev_<mac>"
        );
        assert_eq!(
            sanitize_text("连接2001:0db8:0000:0000:0000:0000:0000:0042失败"),
            "连接<ip>失败"
        );
        assert_eq!(
            sanitize_text("连接2001:db8::42失败"),
            "连接<ip>失败"
        );
        assert_eq!(
            sanitize_text("连接[2001:db8::42]:443失败 与 连接fe80::1%wlan0失败 与 连接::1失败"),
            "连接[<ip>]:443失败 与 连接<ip>失败 与 连接<ip>失败"
        );
        // Legitimate PCI BDF, HID IDs, USB topology, ISO-8601 timestamps, and Rust namespace paths MUST remain intact
        let keep = "devices/pci0000:00/0000:00:08.1/0000:c4:00.0 hid 0003:00000B05:00001B4C.0007 hid4 0003:0B05:1B4C.0007 usb 1-4:1.0 ts 2026-12-28T05:22:26Z rust diagnostics::tests::foo crate::add add::crate";
        assert_eq!(sanitize_text(keep), keep);
    }

    #[test]
    fn r6_empty_fallback_dir_15_same_second_collect_reports_and_cjk_ipv6_qr_share_roundtrip() {
        let root = temp_dir("r6-cjk-ipv6-and-15-same-sec");
        let sys = root.join("sys");
        let proc_root = root.join("proc");
        let os_rel = root.join("os-release");
        let rt = root.join("runtime");
        let missing_dl = root.join("nonexistent_downloads");
        fs::create_dir_all(sys.join("class/dmi/id")).unwrap();
        fs::create_dir_all(&proc_root).unwrap();
        fs::write(sys.join("class/dmi/id/product_name"), "ROG Xbox Ally X\n").unwrap();
        fs::write(&os_rel, "NAME=SteamOS\n").unwrap();

        let cfg = Config {
            runtime: rt.clone(),
            settings: None,
            sys_root: sys,
            proc_root,
            steam_root: root.join("steam"),
            plugin_root: root.clone(),
            fan_directory: root.join("fan"),
            clock_file: None,
            manual: true,
            max_bytes: 64 * 1024 * 1024,
        };
        let base_ts = 1_798_500_000.0;
        let fallback_dir = rt.join("diagnostics");
        assert!(!fallback_dir.exists(), "Fallback directory must start completely absent/empty");

        let mut exported_paths = Vec::with_capacity(15);
        let mut stem_opt: Option<String> = None;
        for idx in 0..15u32 {
            let ts = base_ts + f64::from(idx) * 0.01;
            let ctx = DiagnosticRuntimeContext {
                locale: "zh".to_string(),
                frontend_context: Some(json!({
                    "locale": "zh",
                    "recent_errors": [
                        {"at": ts, "source": "ws", "message": "连接2001:0db8:0000:0000:0000:0000:0000:0042失败"},
                        {"at": ts, "source": "ws", "message": "连接2001:db8::42失败"},
                    ],
                })),
                ..DiagnosticRuntimeContext::default()
            };
            let rep = collect_report(
                &cfg,
                &os_rel,
                &missing_dl,
                &json!({"supply": "battery", "battery_state": "Discharging"}),
                &json!({}),
                &json!({}),
                "recording",
                None,
                ts,
                &ctx,
            )
            .unwrap();
            let seq = idx + 1;
            let stem = stem_opt
                .get_or_insert_with(|| rep.filename.strip_suffix(".json").unwrap().to_string())
                .clone();
            let expected_fname = if seq == 1 {
                format!("{stem}.json")
            } else {
                format!("{stem}-{seq}.json")
            };
            assert_eq!(rep.filename, expected_fname, "Unexpected filename on same-second export #{seq}");
            assert_eq!(rep.saved_path, fallback_dir.join(&expected_fname));
            assert!(
                rep.saved_path.is_file(),
                "Newly exported report #{seq} MUST exist immediately after rotation: {}",
                rep.saved_path.display()
            );
            let disk_bytes = fs::read(&rep.saved_path).unwrap();
            assert_eq!(
                disk_bytes, rep.json_bytes,
                "Disk bytes for export #{seq} must exactly match returned report bytes"
            );

            if idx == 14 {
                let svc = DiagnosticsService::new();
                let share = svc
                    .start_share_with_report(rep, "127.0.0.1:0", 60, "zh", ts)
                    .unwrap();
                let dl_url = share["download_url"].as_str().unwrap();
                let after_scheme = dl_url.strip_prefix("http://").unwrap();
                let (host_port, req_path) = after_scheme.split_once('/').unwrap();
                let mut stream = std::net::TcpStream::connect(host_port).unwrap();
                write!(
                    stream,
                    "GET /{req_path} HTTP/1.1\r\nHost: {host_port}\r\nConnection: close\r\n\r\n"
                )
                .unwrap();
                let mut raw_resp = Vec::new();
                stream.read_to_end(&mut raw_resp).unwrap();
                svc.stop_share().unwrap();
                let resp_str = String::from_utf8(raw_resp).unwrap();
                assert!(resp_str.starts_with("HTTP/1.1 200 OK\r\n"));
                let (_, body) = resp_str.split_once("\r\n\r\n").unwrap();
                assert!(!body.contains("2001:"), "QR HTTP report leaked IPv6: {body}");
                let downloaded: Value = serde_json::from_str(body).unwrap();
                let errs = downloaded["bug_troubleshooting"]["frontend"]["recent_errors"]
                    .as_array()
                    .unwrap();
                assert_eq!(errs[0]["message"], "连接<ip>失败");
                assert_eq!(errs[1]["message"], "连接<ip>失败");
            }
            exported_paths.push(fallback_dir.join(expected_fname));
        }

        for evicted in &exported_paths[..5] {
            assert!(
                !evicted.exists(),
                "Oldest same-second report should be rotated out: {}",
                evicted.display()
            );
        }
        for retained in &exported_paths[5..] {
            assert!(
                retained.is_file(),
                "Latest 10 same-second reports (-6..-15) must remain on disk: {}",
                retained.display()
            );
        }
        let count = fs::read_dir(&fallback_dir).unwrap().count();
        assert_eq!(count, MAX_FALLBACK_DIAG_FILES);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn r5_save_report_file_never_overwrites_foreign_json_or_symlinks_and_rotates_collision_sequences() {
        let root = temp_dir("r5-save-no-overwrite");
        let sys = root.join("sys");
        let proc_root = root.join("proc");
        let os_rel = root.join("os-release");
        let dl = root.join("Downloads");
        let rt = root.join("runtime");
        fs::create_dir_all(sys.join("class/dmi/id")).unwrap();
        fs::create_dir_all(&proc_root).unwrap();
        fs::create_dir_all(&dl).unwrap();
        fs::create_dir_all(rt.join("diagnostics")).unwrap();
        fs::write(sys.join("class/dmi/id/product_name"), "ROG Xbox Ally X\n").unwrap();
        fs::write(&os_rel, "NAME=SteamOS\n").unwrap();

        let cfg = Config {
            runtime: rt.clone(),
            settings: None,
            sys_root: sys,
            proc_root,
            steam_root: root.join("steam"),
            plugin_root: root.clone(),
            fan_directory: root.join("fan"),
            clock_file: None,
            manual: true,
            max_bytes: 64 * 1024 * 1024,
        };
        let ts = 1_798_500_000.0;
        let probe = collect_report_with_options(
            &cfg,
            &os_rel,
            &dl,
            &json!({"supply": "battery", "battery_state": "Discharging"}),
            &json!({}),
            &json!({}),
            "recording",
            None,
            ts,
            &DiagnosticRuntimeContext::default(),
            false,
            None,
        )
        .unwrap();
        let base_name = probe.filename.clone();
        let stem = base_name.strip_suffix(".json").unwrap();

        // Plant foreign unrelated JSON at exact target filename AND a symlink at `-2.json` in Downloads
        let foreign_dl = dl.join(&base_name);
        let foreign_bytes = b"{\"personal_notes\":\"retain me\"}";
        fs::write(&foreign_dl, foreign_bytes).unwrap();
        let victim = root.join("victim.json");
        fs::write(&victim, b"{\"victim\":true}").unwrap();
        let sym_dl = dl.join(format!("{stem}-2.json"));
        std::os::unix::fs::symlink(&victim, &sym_dl).unwrap();

        let saved_dl = collect_report_with_options(
            &cfg,
            &os_rel,
            &dl,
            &json!({"supply": "battery", "battery_state": "Discharging"}),
            &json!({}),
            &json!({}),
            "recording",
            None,
            ts,
            &DiagnosticRuntimeContext::default(),
            true,
            None,
        )
        .unwrap();
        assert_eq!(fs::read(&foreign_dl).unwrap(), foreign_bytes, "Foreign JSON in Downloads must NEVER be overwritten");
        assert!(fs::symlink_metadata(&sym_dl).unwrap().file_type().is_symlink(), "Symlink at -2.json must remain intact");
        assert_eq!(fs::read(&victim).unwrap(), b"{\"victim\":true}", "Symlink target must remain intact");
        assert_eq!(saved_dl.filename, format!("{stem}-3.json"));
        assert_eq!(saved_dl.saved_path, dl.join(format!("{stem}-3.json")));
        assert!(saved_dl.saved_path.is_file());

        // Also verify fallback_dir (`runtime/diagnostics`) preserves foreign same-name JSON & rotates genuine `-2..-13` reports
        let fb = rt.join("diagnostics");
        let foreign_fb = fb.join(&base_name);
        fs::write(&foreign_fb, foreign_bytes).unwrap();
        let missing_dl = root.join("missing_downloads_dir");
        let mut generated_fb_paths = Vec::new();
        for _ in 0..12 {
            let r = collect_report_with_options(
                &cfg,
                &os_rel,
                &missing_dl,
                &json!({"supply": "battery", "battery_state": "Discharging"}),
                &json!({}),
                &json!({}),
                "recording",
                None,
                ts,
                &DiagnosticRuntimeContext::default(),
                true,
                None,
            )
            .unwrap();
            generated_fb_paths.push(r.saved_path);
        }
        assert_eq!(fs::read(&foreign_fb).unwrap(), foreign_bytes, "Foreign JSON in fallback dir must NEVER be overwritten or rotated");
        assert!(!generated_fb_paths[0].exists());
        assert!(!generated_fb_paths[1].exists());
        for kept in &generated_fb_paths[2..] {
            assert!(kept.is_file(), "Expected recent sequence report to be retained: {}", kept.display());
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn r5_inputplumber_bom_unicode_escape_explicit_str_tag_indentless_seq_and_pwm_24_cap() {
        let root = temp_dir("r5-yaml-and-pwm");
        let sys = root.join("sys");
        let proc_root = root.join("proc");
        let os_rel = root.join("os-release");
        let maps_dir = root.join("usr/share/inputplumber/capability_maps");
        fs::create_dir_all(sys.join("class/dmi/id")).unwrap();
        fs::create_dir_all(&proc_root).unwrap();
        fs::create_dir_all(&maps_dir).unwrap();
        fs::write(sys.join("class/dmi/id/board_name"), "RC73XA\n").unwrap();
        fs::write(&os_rel, "NAME=SteamOS\n").unwrap();

        // 1. UTF-8 BOM
        fs::write(
            maps_dir.join("ally_bom.yaml"),
            "\u{FEFF}mapping:\n  - source_event: {gamepad: {button: QuickAccess}}\n    target_events: [{gamepad: {button: Guide}}, {gamepad: {button: North}}]\n",
        )
        .unwrap();
        // 2. Unicode escape `\u0047uide`
        fs::write(
            maps_dir.join("ally_unicode.yaml"),
            "mapping:\n  - source_event: {gamepad: {button: QuickAccess}}\n    target_events: [{gamepad: {button: \"\\u0047uide\"}}, {gamepad: {button: North}}]\n",
        )
        .unwrap();
        // 3. Explicit `!!str Guide` tag
        fs::write(
            maps_dir.join("ally_str_tag.yaml"),
            "mapping:\n  - source_event: {gamepad: {button: QuickAccess}}\n    target_events: [{gamepad: {button: !!str Guide}}, {gamepad: {button: !<tag:yaml.org,2002:str> North}}]\n",
        )
        .unwrap();
        // 4. Indentless YAML sequences + block scalar `|-`
        fs::write(
            maps_dir.join("ally_indentless.yaml"),
            "%YAML 1.2\n---\nmapping:\n- source_event:\n    gamepad:\n      button: QuickAccess\n  target_events:\n  - gamepad:\n      button: |-\n        Guide\n  - gamepad:\n      button: North\n",
        )
        .unwrap();
        // 5. Unsupported custom YAML tag -> must record parse_error & null has_guide_x_chord (never false!)
        fs::write(
            maps_dir.join("ally_custom_tag.yaml"),
            "mapping:\n  - source_event: {gamepad: {button: QuickAccess}}\n    target_events: [{gamepad: {button: !custom_btn Guide}}, {gamepad: {button: North}}]\n",
        )
        .unwrap();

        // Populate exactly 24 valid PWM control attributes across 5 hwmon nodes (plus non-control temp1_input attrs)
        for h in 0..5usize {
            let hd = sys.join(format!("class/hwmon/hwmon{h}"));
            fs::create_dir_all(&hd).unwrap();
            fs::write(hd.join("name"), format!("fan_ctrl_{h}\n")).unwrap();
            fs::write(hd.join("temp1_input"), "42000\n").unwrap();
            let count = if h < 4 { 5 } else { 4 };
            for p in 1..=count {
                fs::write(hd.join(format!("pwm{p}")), "128\n").unwrap();
            }
        }

        let cfg = Config {
            runtime: root.join("rt"),
            settings: None,
            sys_root: sys.clone(),
            proc_root,
            steam_root: root.join("steam"),
            plugin_root: root.clone(),
            fan_directory: root.join("fan"),
            clock_file: None,
            manual: true,
            max_bytes: 64 * 1024 * 1024,
        };
        let rep24 = collect_report_with_options(
            &cfg,
            &os_rel,
            &root.join("dl"),
            &json!({"supply": "battery", "battery_state": "Discharging"}),
            &json!({}),
            &json!({}),
            "recording",
            None,
            1_798_510_000.0,
            &DiagnosticRuntimeContext::default(),
            false,
            None,
        )
        .unwrap();
        let doc24: Value = serde_json::from_slice(&rep24.json_bytes).unwrap();
        assert_eq!(
            doc24["truncated_sections"],
            json!([]),
            "Exactly 24 PWM control attributes must NOT falsely trigger truncation"
        );
        let maps = doc24["device_capabilities"]["input_and_imu"]["inputplumber_maps"]
            .as_array()
            .unwrap();
        for fname in ["ally_bom.yaml", "ally_unicode.yaml", "ally_str_tag.yaml", "ally_indentless.yaml"] {
            let m = maps.iter().find(|m| m["file"] == fname).unwrap();
            assert_eq!(m["has_guide_x_chord"], true, "{fname} must parse Guide+North chord: {m}");
            assert!(m.get("parse_error").is_none(), "{fname} must have no parse_error: {m}");
        }
        let m_cust = maps.iter().find(|m| m["file"] == "ally_custom_tag.yaml").unwrap();
        assert!(m_cust["has_guide_x_chord"].is_null(), "Unsupported tag must be null, never false: {m_cust}");
        assert!(m_cust["parse_error"].as_str().is_some_and(|s| !s.is_empty()));

        // Add the 25th PWM control attribute -> MUST record `device_capabilities` in `truncated_sections`!
        fs::write(sys.join("class/hwmon/hwmon4/pwm5"), "128\n").unwrap();
        let rep25 = collect_report_with_options(
            &cfg,
            &os_rel,
            &root.join("dl"),
            &json!({"supply": "battery", "battery_state": "Discharging"}),
            &json!({}),
            &json!({}),
            "recording",
            None,
            1_798_510_005.0,
            &DiagnosticRuntimeContext::default(),
            false,
            None,
        )
        .unwrap();
        let doc25: Value = serde_json::from_slice(&rep25.json_bytes).unwrap();
        assert!(
            doc25["truncated_sections"]
                .as_array()
                .unwrap()
                .iter()
                .any(|s| s == "device_capabilities"),
            "25th PWM control attribute must mark device_capabilities truncated: {}",
            doc25["truncated_sections"]
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn r6_collect_report_monotonic_sequences_across_9000_and_9999_collisions_and_rotation() {
        let root = temp_dir("r6-monotonic-seq-9000-9999");
        let sys = root.join("sys");
        let proc_root = root.join("proc");
        let os_rel = root.join("os-release");
        let missing_dl = root.join("missing_downloads");
        let rt = root.join("runtime");
        let fb = rt.join("diagnostics");
        fs::create_dir_all(sys.join("class/dmi/id")).unwrap();
        fs::create_dir_all(&proc_root).unwrap();
        fs::create_dir_all(&fb).unwrap();
        fs::write(sys.join("class/dmi/id/product_name"), "ROG Xbox Ally X\n").unwrap();
        fs::write(&os_rel, "NAME=SteamOS\n").unwrap();

        let cfg = Config {
            runtime: rt.clone(),
            settings: None,
            sys_root: sys,
            proc_root,
            steam_root: root.join("steam"),
            plugin_root: root.clone(),
            fan_directory: root.join("fan"),
            clock_file: None,
            manual: true,
            max_bytes: 64 * 1024 * 1024,
        };
        let ts = 1_798_520_000.0;
        let snap = json!({"supply": "battery", "battery_state": "Discharging"});
        let empty = json!({});
        let ctx = DiagnosticRuntimeContext::default();

        // 1. First genuine unsuffixed report in fallback dir
        let first = collect_report(
            &cfg, &os_rel, &missing_dl, &snap, &empty, &empty, "recording", None, ts, &ctx,
        )
        .unwrap();
        let base_name = first.filename.clone();
        let stem = base_name.strip_suffix(".json").unwrap().to_string();
        assert_eq!(first.saved_path, fb.join(&base_name));
        assert_eq!(fs::read(&first.saved_path).unwrap(), first.json_bytes);

        // 2. Plant foreign unrelated `-8999.json` -> allocates `-9000.json`, then `-9000.json` -> MUST allocate `-9001.json` (never `-2.json`)
        let foreign_8999 = fb.join(format!("{stem}-8999.json"));
        let foreign_8999_bytes = b"{\"unrelated\":8999}";
        fs::write(&foreign_8999, foreign_8999_bytes).unwrap();

        let at_9000 = collect_report(
            &cfg, &os_rel, &missing_dl, &snap, &empty, &empty, "recording", None, ts, &ctx,
        )
        .unwrap();
        assert_eq!(at_9000.filename, format!("{stem}-9000.json"));
        assert_eq!(at_9000.saved_path, fb.join(format!("{stem}-9000.json")));
        assert_eq!(fs::read(&at_9000.saved_path).unwrap(), at_9000.json_bytes);

        // Replace `-9000.json` with a foreign unrelated JSON (matching exact audit R6 repro) and export again -> MUST be `-9001.json`
        let foreign_9000 = fb.join(format!("{stem}-9000.json"));
        let foreign_9000_bytes = b"{\"unrelated\":9000}";
        fs::write(&foreign_9000, foreign_9000_bytes).unwrap();

        let after_9000 = collect_report(
            &cfg, &os_rel, &missing_dl, &snap, &empty, &empty, "recording", None, ts, &ctx,
        )
        .unwrap();
        assert_eq!(after_9000.filename, format!("{stem}-9001.json"));
        assert_eq!(after_9000.saved_path, fb.join(format!("{stem}-9001.json")));
        assert_eq!(fs::read(&after_9000.saved_path).unwrap(), after_9000.json_bytes);
        assert_eq!(fs::read(&foreign_8999).unwrap(), foreign_8999_bytes);
        assert_eq!(fs::read(&foreign_9000).unwrap(), foreign_9000_bytes);
        assert_eq!(fs::read(&first.saved_path).unwrap(), first.json_bytes);

        // 3. Plant foreign unrelated `-9999.json` -> MUST cross 4-digit boundary cleanly (`-10000.json`..`-10010.json`)
        //    and rotate genuine reports accurately while preserving foreign `-8999.json`, `-9000.json`, and `-9999.json`.
        let foreign_9999 = fb.join(format!("{stem}-9999.json"));
        let foreign_9999_bytes = b"{\"unrelated\":9999}";
        fs::write(&foreign_9999, foreign_9999_bytes).unwrap();

        let mut high_seq_paths = Vec::new();
        for expected_seq in 10000u64..=10010u64 {
            let rep = collect_report(
                &cfg, &os_rel, &missing_dl, &snap, &empty, &empty, "recording", None, ts, &ctx,
            )
            .unwrap();
            assert_eq!(rep.filename, format!("{stem}-{expected_seq}.json"));
            assert_eq!(rep.saved_path, fb.join(format!("{stem}-{expected_seq}.json")));
            assert_eq!(fs::read(&rep.saved_path).unwrap(), rep.json_bytes);
            high_seq_paths.push(rep.saved_path);
        }

        // Foreign files must remain completely untouched
        assert_eq!(fs::read(&foreign_8999).unwrap(), foreign_8999_bytes);
        assert_eq!(fs::read(&foreign_9000).unwrap(), foreign_9000_bytes);
        assert_eq!(fs::read(&foreign_9999).unwrap(), foreign_9999_bytes);
        // Total active genuine reports emitted: first (seq=1), after_9000 (seq=9001), plus 11 reports (10000..=10010) = 13 total.
        // Rotation keeps newest 10 genuine reports (10001..=10010) and prunes oldest 3 genuine reports (1, 9001, 10000).
        assert!(!first.saved_path.exists());
        assert!(!after_9000.saved_path.exists());
        assert!(!high_seq_paths[0].exists());
        for kept in &high_seq_paths[1..] {
            assert!(kept.is_file(), "Expected newest high-seq report to be retained: {}", kept.display());
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn covers_report_validator_and_timestamp_rejection_branches() {
        // 1. Calendar & ISO-8601 UTC compact parser boundaries
        assert!(!is_valid_calendar_utc(1969, 1, 1, 0, 0, 0));
        assert!(!is_valid_calendar_utc(2026, 1, 1, 24, 0, 0));
        assert!(!is_valid_calendar_utc(2026, 1, 1, 0, 60, 0));
        assert!(!is_valid_calendar_utc(2026, 1, 1, 0, 0, 61));
        assert!(is_valid_calendar_utc(2024, 2, 29, 12, 30, 0));
        assert!(is_valid_calendar_utc(2000, 2, 29, 0, 0, 0));
        assert!(!is_valid_calendar_utc(1900, 2, 29, 0, 0, 0));
        assert!(!is_valid_calendar_utc(2026, 2, 29, 0, 0, 0));
        assert!(is_valid_calendar_utc(2026, 4, 30, 23, 59, 60));
        assert!(!is_valid_calendar_utc(2026, 4, 31, 0, 0, 0));
        assert!(!is_valid_calendar_utc(2026, 13, 1, 0, 0, 0));
        assert!(!is_valid_calendar_utc(2026, 1, 0, 0, 0, 0));

        assert_eq!(
            parse_iso_utc_to_compact("2024-02-29T12:34:56Z").as_deref(),
            Some("20240229-123456")
        );
        assert!(parse_iso_utc_to_compact("2024-02-29T12:34:56").is_none());
        assert!(parse_iso_utc_to_compact("2024-02-29T12:34:5µZ").is_none());
        for bad_iso in [
            "2024/02-29T12:34:56Z",
            "2024-02/29T12:34:56Z",
            "2024-02-29 12:34:56Z",
            "2024-02-29T12-34:56Z",
            "2024-02-29T12:34-56Z",
            "2024-02-29T12:34:56X",
            "2025-02-29T12:34:56Z",
        ] {
            assert!(parse_iso_utc_to_compact(bad_iso).is_none(), "expected None for {bad_iso}");
        }

        // 2. Slug + compact timestamp & diagnostic filename parser boundaries
        for bad_core in [
            "short",
            "a2345678901234567890123456789-20261228-120000",
            "-deck-20261228-120000",
            "deck--oled-20261228-120000",
            "Deck-20261228-120000",
            "deck_20261228-120000",
            "deck-20261228_120000",
            "deck-2026122x-120000",
            "deck-20261228-12000x",
            "deck-20260229-120000",
        ] {
            assert!(parse_slug_and_compact_ts(bad_core).is_none(), "expected None for {bad_core}");
        }
        for bad_name in [
            "power-timeline-diag-λ-20261228-120000.json",
            "other-prefix-deck-20261228-120000.json",
            "power-timeline-diag-deck-20261228-120000.txt",
            "power-timeline-diag-deck-20261228-120000-02.json",
            "power-timeline-diag-deck-20261228-120000-1.json",
            "power-timeline-diag-deck-20261228-120000-abc.json",
        ] {
            assert!(
                parse_power_timeline_diagnostic_filename(bad_name).is_none(),
                "expected None for {bad_name}"
            );
        }

        // 3. Genuine diagnostic report schema validator rejection branches
        let root = temp_dir("validator_branches");
        let sysfs = root.join("sys");
        let proc_root = root.join("proc");
        let rt = root.join("runtime");
        let fb = rt.join("diagnostics");
        fs::create_dir_all(sysfs.join("class/dmi/id")).unwrap();
        fs::create_dir_all(&proc_root).unwrap();
        fs::create_dir_all(&fb).unwrap();
        fs::write(sysfs.join("class/dmi/id/product_name"), "Jupiter\n").unwrap();
        let os_rel = root.join("os-release");
        fs::write(&os_rel, "NAME=SteamOS\n").unwrap();
        let cfg = Config {
            runtime: rt.clone(),
            settings: None,
            sys_root: sysfs,
            proc_root,
            steam_root: root.join("steam"),
            plugin_root: root.clone(),
            fan_directory: root.join("fan"),
            clock_file: None,
            manual: true,
            max_bytes: 64 * 1024 * 1024,
        };
        let snap = json!({"supply": "battery", "battery_state": "Discharging"});
        let empty = json!({});
        let base = collect_report(
            &cfg,
            &os_rel,
            &root.join("no_dl"),
            &snap,
            &empty,
            &empty,
            "recording",
            None,
            1_766_923_200.0,
            &DiagnosticRuntimeContext::default(),
        )
        .unwrap();
        let (slug, compact_ts, _) = parse_power_timeline_diagnostic_filename(&base.filename).unwrap();
        let valid_val: Value = serde_json::from_slice(&base.json_bytes).unwrap();

        let check_mut = |f: &dyn Fn(&mut Value)| -> bool {
            let mut v = valid_val.clone();
            f(&mut v);
            let p = root.join("probe.json");
            fs::write(&p, serde_json::to_vec(&v).unwrap()).unwrap();
            let meta = fs::symlink_metadata(&p).unwrap();
            is_power_timeline_diagnostic_report_file(&p, &meta, slug, compact_ts)
        };

        assert!(check_mut(&|v| {
            v["upload_context"] = json!({"source": "test"});
        }));
        assert!(!check_mut(&|v| {
            v["schema_version"] = json!(1);
        }));
        assert!(!check_mut(&|v| {
            v.as_object_mut().unwrap().remove("services");
        }));
        assert!(!check_mut(&|v| {
            v["unexpected_top_key"] = json!(true);
        }));
        assert!(!check_mut(&|v| {
            v["generated_at"] = json!(-1.0);
        }));
        assert!(!check_mut(&|v| {
            v["generated_at_utc"] = json!(123);
        }));
        assert!(!check_mut(&|v| {
            v["generated_at_utc"] = json!("2020-01-01T00:00:00Z");
        }));
        assert!(!check_mut(&|v| {
            v["generated_at"] = json!(1_700_000_000.0);
        }));
        assert!(!check_mut(&|v| {
            v["feedback_email"] = json!("wrong@example.com");
        }));
        assert!(!check_mut(&|v| {
            v["plugin_version"] = json!("");
        }));
        assert!(!check_mut(&|v| {
            v["privacy_excluded"] = json!("not_array");
        }));
        assert!(!check_mut(&|v| {
            v["privacy_excluded"] = json!(["short"]);
        }));
        assert!(!check_mut(&|v| {
            v["summary"] = json!("not_obj");
        }));
        assert!(!check_mut(&|v| {
            v["summary"]["device_name"] = json!(123);
        }));
        assert!(!check_mut(&|v| {
            v["summary"]["device_name"] = json!("Different Handheld");
        }));
        assert!(!check_mut(&|v| {
            v["summary"]["os_name"] = json!(null);
        }));
        assert!(!check_mut(&|v| {
            v["summary"]["missing_sensors"] = json!("not_arr");
        }));
        assert!(!check_mut(&|v| {
            v["platform"] = json!("not_obj");
        }));
        assert!(!check_mut(&|v| {
            v["platform"]["arch"] = json!(null);
        }));
        assert!(!check_mut(&|v| {
            v["platform"]["kernel"] = json!(null);
        }));
        assert!(!check_mut(&|v| {
            v["platform"]["dmi"] = json!("not_obj");
        }));
        assert!(!check_mut(&|v| {
            v["services"] = json!([]);
        }));
        assert!(!check_mut(&|v| {
            v["truncated_sections"] = json!({});
        }));
        assert!(!check_mut(&|v| {
            v["truncated_categories"] = json!({});
        }));
        assert!(!check_mut(&|v| {
            v["sysfs_truncated"] = json!("no");
        }));
        assert!(!check_mut(&|v| {
            v["upload_context"] = json!("bad_uc");
        }));

        let _ = fs::remove_dir_all(&root);
    }
}