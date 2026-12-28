use crate::{
    device_registry::{self, BatteryPackLayout, ChargeLimitStrategy, DeviceId, FanControlStrategy},
    gamepad_tester,
    model::ClockReading,
    power_flow::{self, ECInput},
    power_info::PowerInfo,
    telemetry::Telemetry,
    topology,
    util::{self, Error, Result},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};

include!(concat!(env!("OUT_DIR"), "/embedded_device_fixtures.rs"));

pub struct ReplayedDevice {
    pub _root: PathBuf,
    pub sys: PathBuf,
    pub proc: PathBuf,
    pub dev: PathBuf,
    pub fixture: Value,
}

impl Drop for ReplayedDevice {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self._root);
    }
}

fn embedded_device_fixture(name: &str) -> &'static str {
    EMBEDDED_DEVICE_FIXTURES
        .iter()
        .find_map(|(fname, raw)| (*fname == name).then_some(*raw))
        .unwrap_or_else(|| panic!("unknown embedded device fixture: {name}"))
}

fn synthesize_v3_metrics_from_decoded(decoded: &str) -> Option<Vec<u8>> {
    let mut kv = std::collections::BTreeMap::new();
    for part in decoded.split_whitespace() {
        if let Some((k, v)) = part.split_once('=') {
            kv.insert(k, v);
        }
    }
    let mask_hex = kv.get("v3_nonzero_mask")?.strip_prefix("0x")?;
    let mask = u16::from_str_radix(mask_hex, 16).ok()?;
    let cores: Vec<f64> = kv
        .get("cores_w")
        .map(|s| {
            s.trim_matches(['[', ']'])
                .split(',')
                .filter_map(|x| x.parse::<f64>().ok())
                .collect()
        })
        .unwrap_or_default();
    let mut buf = vec![0u8; 264];
    buf[0..2].copy_from_slice(&(264u16).to_le_bytes());
    buf[2] = 3;
    buf[3] = 0;
    let to_mw_u32 = |k: &str| -> u32 {
        kv.get(k)
            .and_then(|v| v.parse::<f64>().ok())
            .map(|w| (w * 1000.0).round() as u32)
            .unwrap_or(0)
    };
    buf[120..124].copy_from_slice(&to_mw_u32("apu_w").to_le_bytes());
    buf[124..128].copy_from_slice(&to_mw_u32("gpu_w").to_le_bytes());
    buf[128..132].copy_from_slice(
        &kv.get("soc_w")
            .and_then(|v| {
                if *v == "null" {
                    Some(u32::MAX)
                } else {
                    v.parse::<f64>().ok().map(|w| (w * 1000.0).round() as u32)
                }
            })
            .unwrap_or(u32::MAX)
            .to_le_bytes(),
    );
    buf[132..136].copy_from_slice(&to_mw_u32("cpu_w").to_le_bytes());
    let mut c_idx = 0usize;
    for slot in 0..16usize {
        if (mask & (1u16 << slot)) != 0 {
            let mw = cores
                .get(c_idx)
                .map(|w| (w * 1000.0).round() as u16)
                .unwrap_or(800);
            c_idx += 1;
            let off = 136 + slot * 2;
            buf[off..off + 2].copy_from_slice(&mw.to_le_bytes());
        }
    }
    Some(buf)
}

const ALLOWED_SYSFS_PREFIXES: [&str; 6] = [
    "class/",
    "bus/",
    "devices/",
    "firmware/",
    "module/",
    "block/",
];

const ALLOWED_BATTERY_DEVICE_PREFIXES: [&str; 7] = [
    "devices/",
    "class/power_supply/",
    "LNXSYSTM:",
    "platform/",
    "pci",
    "ACPI",
    "PNP0C0A:",
];

const MAX_FS_SEGMENT_BYTES: usize = 255;
const MAX_FS_REL_PATH_BYTES: usize = 1024;

pub fn validate_single_node_identifier(node: &str) -> std::result::Result<&str, String> {
    if node.is_empty()
        || node == "."
        || node == ".."
        || node.contains("..")
        || node.contains('/')
        || node.contains('\\')
        || node.contains('\0')
        || !node.chars().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | ':')
        })
    {
        return Err(format!("Unsafe single-node identifier rejected: {node:?}"));
    }
    if node.len() > MAX_FS_SEGMENT_BYTES {
        return Err(format!(
            "Single-node identifier byte length ({}) exceeds {MAX_FS_SEGMENT_BYTES}: {node:?}",
            node.len()
        ));
    }
    Ok(node)
}

pub fn validate_upower_device_token(dev_token: &str) -> std::result::Result<(u32, String), String> {
    validate_single_node_identifier(dev_token)?;
    let (upower_type, native_name) = if let Some(rest) = dev_token.strip_prefix("battery_") {
        (2u32, rest.to_string())
    } else if let Some(rest) = dev_token.strip_prefix("line_power_") {
        (1u32, rest.replace('o', ":"))
    } else {
        (0u32, dev_token.to_string())
    };
    validate_single_node_identifier(&native_name)?;
    Ok((upower_type, native_name))
}

fn is_hex_str_min(s: &str, min_len: usize) -> bool {
    s.len() >= min_len && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn matches_allowed_fixture_prefix(rel: &str, first_seg: &str, seg_count: usize, pfx: &str) -> bool {
    match pfx {
        "pci" => {
            seg_count >= 2
                && first_seg.len() == 10
                && first_seg.starts_with("pci")
                && first_seg.as_bytes()[7] == b':'
                && first_seg[3..7].bytes().all(|b| b.is_ascii_hexdigit())
                && first_seg[8..10].bytes().all(|b| b.is_ascii_hexdigit())
        }
        "ACPI" => {
            first_seg.strip_prefix("ACPI").is_some_and(|rest| {
                rest.split_once(':').is_some_and(|(hid_num, inst)| {
                    hid_num.len() == 4
                        && hid_num.bytes().all(|b| b.is_ascii_hexdigit())
                        && is_hex_str_min(inst, 2)
                })
            })
        }
        "LNXSYSTM:" | "PNP0C0A:" => first_seg
            .strip_prefix(pfx)
            .is_some_and(|inst| is_hex_str_min(inst, 2)),
        _ => rel.starts_with(pfx),
    }
}

pub fn validate_relative_fixture_path<'a>(
    rel: &'a str,
    allowed_prefixes: &[&str],
) -> std::result::Result<&'a str, String> {
    if rel.is_empty()
        || rel.starts_with('/')
        || rel.starts_with('~')
        || rel.contains('\\')
        || rel.contains('\0')
    {
        return Err(format!("Absolute or malformed fixture path rejected: {rel:?}"));
    }
    if rel.len() > MAX_FS_REL_PATH_BYTES {
        return Err(format!(
            "Fixture relative path byte length ({}) exceeds {MAX_FS_REL_PATH_BYTES}: {rel:?}",
            rel.len()
        ));
    }
    let segments: Vec<&str> = rel.split('/').collect();
    for &seg in &segments {
        if seg.is_empty() || seg == "." || seg == ".." || seg.starts_with('.') {
            return Err(format!("Traversal or empty/dot-leading path segment rejected: {rel:?}"));
        }
        if seg.len() > MAX_FS_SEGMENT_BYTES {
            return Err(format!(
                "Fixture path segment byte length ({}) exceeds {MAX_FS_SEGMENT_BYTES}: {seg:?}",
                seg.len()
            ));
        }
        if !seg.chars().all(|c| {
            c.is_ascii_alphanumeric()
                || matches!(c, '_' | '-' | '.' | ':' | '@' | '<' | '>' | '(' | ')')
        }) {
            return Err(format!("Unsafe character in fixture path segment {seg:?} ({rel:?})"));
        }
    }
    let first_seg = segments[0];
    if !allowed_prefixes.is_empty()
        && !allowed_prefixes
            .iter()
            .any(|p| matches_allowed_fixture_prefix(rel, first_seg, segments.len(), p))
    {
        return Err(format!(
            "Fixture path {rel:?} is outside whitelisted prefixes {allowed_prefixes:?}"
        ));
    }
    Ok(rel)
}

fn assert_safe_node_name(node: &str, label: &str) {
    validate_single_node_identifier(node)
        .unwrap_or_else(|e| panic!("Unsafe fixture {label}: {e}"));
}

fn assert_no_symlink_ancestors(root: &Path, target: &Path) {
    let mut cur = root.to_path_buf();
    if let Ok(rel) = target.strip_prefix(root) {
        for comp in rel.components() {
            cur.push(comp.as_os_str());
            if let Ok(meta) = fs::symlink_metadata(&cur)
                && meta.file_type().is_symlink()
            {
                panic!("Symlink escape rejected during fixture materialization: {}", cur.display());
            }
        }
    }
}

const SYSFS_DERIVED_SUFFIXES: [&str; 4] = [".raw_b64", ".raw_source", ".decoded", ".header"];

pub fn validate_sysfs_key_and_derived_target<'a>(rel: &'a str) -> std::result::Result<&'a str, String> {
    validate_relative_fixture_path(rel, &ALLOWED_SYSFS_PREFIXES)?;
    for sfx in SYSFS_DERIVED_SUFFIXES {
        if let Some(derived) = rel.strip_suffix(sfx) {
            validate_relative_fixture_path(derived, &ALLOWED_SYSFS_PREFIXES)?;
            if sfx == ".raw_b64" {
                let src_sibling = format!("{derived}.raw_source");
                validate_relative_fixture_path(&src_sibling, &ALLOWED_SYSFS_PREFIXES)?;
            }
        }
    }
    Ok(rel)
}

#[derive(Default)]
struct VirtualFsRegistry {
    root_name: &'static str,
    dirs: BTreeMap<String, String>,
    files: BTreeMap<String, String>,
}

impl VirtualFsRegistry {
    fn new(root_name: &'static str) -> Self {
        Self {
            root_name,
            dirs: BTreeMap::new(),
            files: BTreeMap::new(),
        }
    }

    fn validate_segments<'a>(&self, rel: &'a str, loc: &str) -> std::result::Result<Vec<&'a str>, String> {
        if rel.is_empty() || rel.len() > MAX_FS_REL_PATH_BYTES {
            return Err(format!("Materialized path length ({}) invalid at {loc}: {rel:?}", rel.len()));
        }
        let segs: Vec<&str> = rel.split('/').collect();
        for &seg in &segs {
            if seg.is_empty() || seg.len() > MAX_FS_SEGMENT_BYTES {
                return Err(format!(
                    "Materialized path segment byte length ({}) exceeds {MAX_FS_SEGMENT_BYTES} at {loc}: {rel:?}",
                    seg.len()
                ));
            }
        }
        Ok(segs)
    }

    fn register_dir(&mut self, rel_dir: &str, loc: &str) -> std::result::Result<(), String> {
        let segs = self.validate_segments(rel_dir, loc)?;
        let mut cur = String::new();
        for seg in segs {
            if !cur.is_empty() {
                cur.push('/');
            }
            cur.push_str(seg);
            if let Some(file_owner) = self.files.get(&cur) {
                return Err(format!(
                    "File/directory path collision under /{} at {cur:?}: already file ({file_owner}), needed as directory ({loc})",
                    self.root_name
                ));
            }
            self.dirs.entry(cur.clone()).or_insert_with(|| loc.to_string());
        }
        Ok(())
    }

    fn register_file(&mut self, rel_file: &str, loc: &str) -> std::result::Result<(), String> {
        let segs = self.validate_segments(rel_file, loc)?;
        let mut cur = String::new();
        for seg in &segs[..segs.len().saturating_sub(1)] {
            if !cur.is_empty() {
                cur.push('/');
            }
            cur.push_str(seg);
            if let Some(file_owner) = self.files.get(&cur) {
                return Err(format!(
                    "File/directory path collision under /{} at {cur:?}: already file ({file_owner}), needed as ancestor directory of {rel_file:?} ({loc})",
                    self.root_name
                ));
            }
            self.dirs.entry(cur.clone()).or_insert_with(|| loc.to_string());
        }
        if let Some(dir_owner) = self.dirs.get(rel_file) {
            return Err(format!(
                "File/directory path collision under /{} at {rel_file:?}: already directory ({dir_owner}), needed as file ({loc})",
                self.root_name
            ));
        }
        self.files
            .entry(rel_file.to_string())
            .or_insert_with(|| loc.to_string());
        Ok(())
    }
}

fn validate_cpu_id_tuples(
    val: &Value,
    field_name: &str,
    allow_triple: bool,
) -> std::result::Result<Vec<(u64, u64, Option<u64>)>, String> {
    if val.is_null() {
        return Ok(Vec::new());
    }
    let Some(arr) = val.as_array() else {
        return Err(format!("Non-array $.platform.{field_name} rejected"));
    };
    let mut out = Vec::with_capacity(arr.len());
    for (idx, entry) in arr.iter().enumerate() {
        let Some(t) = entry.as_array() else {
            return Err(format!("Non-array CPU ID tuple at $.platform.{field_name}[{idx}]"));
        };
        if !(t.len() == 2 || (allow_triple && t.len() == 3)) {
            return Err(format!("Malformed CPU ID tuple length at $.platform.{field_name}[{idx}]"));
        }
        let Some(logical) = t[0].as_u64() else {
            return Err(format!("Non-u64 logical CPU ID at $.platform.{field_name}[{idx}]"));
        };
        let Some(second) = t[1].as_u64() else {
            return Err(format!("Non-u64 CPU topology ID at $.platform.{field_name}[{idx}]"));
        };
        let third = if t.len() == 3 {
            let Some(v) = t[2].as_u64() else {
                return Err(format!("Non-u64 CPU package ID at $.platform.{field_name}[{idx}]"));
            };
            Some(v)
        } else {
            None
        };
        if logical > 4096 || second > 65535 || third.is_some_and(|p| p > 65535) {
            return Err(format!("Out-of-range CPU topology ID at $.platform.{field_name}[{idx}]"));
        }
        out.push((logical, second, third));
    }
    Ok(out)
}

pub fn validate_usb_port_node_identifier(node: &str) -> std::result::Result<&str, String> {
    validate_single_node_identifier(node)?;
    let (base, iface_opt) = match node.split_once(':') {
        Some((b, iface)) => (b, Some(iface)),
        None => (node, None),
    };
    if let Some(iface) = iface_opt {
        let Some((cfg, alt)) = iface.split_once('.') else {
            return Err(format!("Invalid USB interface suffix in {node:?}"));
        };
        if cfg.is_empty()
            || alt.is_empty()
            || !cfg.bytes().all(|b| b.is_ascii_digit())
            || !alt.bytes().all(|b| b.is_ascii_digit())
        {
            return Err(format!("Invalid USB interface numbers in {node:?}"));
        }
    }
    let Some((bus, rest)) = base.split_once('-') else {
        return Err(format!("Invalid USB port topology identifier rejected: {node:?}"));
    };
    if bus.is_empty()
        || bus.len() > 2
        || bus.starts_with('0')
        || !bus.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(format!("Invalid USB bus number in {node:?}"));
    }
    if rest.is_empty() {
        return Err(format!("Missing USB port chain in {node:?}"));
    }
    for seg in rest.split('.') {
        if seg.is_empty() || seg.starts_with('0') || !seg.bytes().all(|b| b.is_ascii_digit()) {
            return Err(format!("Invalid USB port segment {seg:?} in {node:?}"));
        }
        let Ok(port_num) = seg.parse::<u16>() else {
            return Err(format!("Invalid USB port integer {seg:?} in {node:?}"));
        };
        if !(1..=31).contains(&port_num) {
            return Err(format!("Out-of-range USB port {port_num} in {node:?}"));
        }
    }
    Ok(node)
}

pub fn validate_inputplumber_map_filename(fname: &str) -> std::result::Result<&str, String> {
    validate_single_node_identifier(fname)?;
    if fname.starts_with('.') {
        return Err(format!("Dot-leading InputPlumber map filename rejected: {fname:?}"));
    }
    let stem = fname
        .strip_suffix(".yaml")
        .or_else(|| fname.strip_suffix(".yml"))
        .ok_or_else(|| format!("InputPlumber map filename must end with .yaml or .yml: {fname:?}"))?;
    if stem.is_empty() {
        return Err(format!("Empty InputPlumber map filename stem rejected: {fname:?}"));
    }
    Ok(fname)
}

fn validate_usbc_topology_paths(usb_c: &Value, loc_prefix: &str) -> std::result::Result<(), String> {
    if usb_c.is_null() {
        return Ok(());
    }
    let Some(obj) = usb_c.as_object() else {
        return Ok(());
    };
    if let Some(peripherals) = obj.get("peripherals").and_then(Value::as_array) {
        for (idx, p) in peripherals.iter().enumerate() {
            let Some(pobj) = p.as_object() else {
                return Err(format!("Non-object {loc_prefix}.peripherals[{idx}] rejected"));
            };
            if let Some(up) = pobj.get("usb_path")
                && !up.is_null()
            {
                let s = up
                    .as_str()
                    .ok_or_else(|| format!("Non-string {loc_prefix}.peripherals[{idx}].usb_path rejected"))?;
                validate_usb_port_node_identifier(s)?;
            }
        }
    }
    if let Some(displays) = obj.get("displays").and_then(Value::as_array) {
        for (idx, d) in displays.iter().enumerate() {
            let Some(dobj) = d.as_object() else {
                return Err(format!("Non-object {loc_prefix}.displays[{idx}] rejected"));
            };
            if let Some(up) = dobj.get("usb_path")
                && !up.is_null()
            {
                let s = up
                    .as_str()
                    .ok_or_else(|| format!("Non-string {loc_prefix}.displays[{idx}].usb_path rejected"))?;
                validate_usb_port_node_identifier(s)?;
            }
            if let Some(conn) = dobj.get("connector")
                && !conn.is_null()
            {
                let s = conn
                    .as_str()
                    .ok_or_else(|| format!("Non-string {loc_prefix}.displays[{idx}].connector rejected"))?;
                validate_single_node_identifier(s)?;
            }
        }
    }
    Ok(())
}

pub fn validate_fixture_paths(fixture: &Value) -> std::result::Result<(), String> {
    let mut sys_fs = VirtualFsRegistry::new("sys");
    let mut proc_fs = VirtualFsRegistry::new("proc");
    let mut dev_fs = VirtualFsRegistry::new("dev");

    proc_fs.register_file("cpuinfo", "$.platform.cpu_cores")?;
    if fixture["proc_meminfo_kb"].is_object() {
        proc_fs.register_file("meminfo", "$.proc_meminfo_kb")?;
    }

    if let Some(dmi) = fixture["platform"]["dmi"].as_object() {
        if !dmi.is_empty() {
            sys_fs.register_dir("class/dmi/id", "$.platform.dmi")?;
        }
        for (k, v) in dmi {
            validate_single_node_identifier(k)?;
            if v.as_str().is_some_and(|s| !s.is_empty()) {
                sys_fs.register_file(&format!("class/dmi/id/{k}"), &format!("$.platform.dmi.{k}"))?;
            }
        }
    }

    let core_tuples = validate_cpu_id_tuples(&fixture["platform"]["cpu_core_ids"], "cpu_core_ids", true)?;
    let _ = validate_cpu_id_tuples(&fixture["platform"]["cpu_package_ids"], "cpu_package_ids", false)?;
    if !core_tuples.is_empty() {
        for (logical, _, _) in &core_tuples {
            sys_fs.register_file(
                &format!("devices/system/cpu/cpu{logical}/topology/core_id"),
                "$.platform.cpu_core_ids",
            )?;
            sys_fs.register_file(
                &format!("devices/system/cpu/cpu{logical}/topology/physical_package_id"),
                "$.platform.cpu_core_ids",
            )?;
        }
    } else if fixture["platform"]["physical_cores"].as_u64().is_some_and(|p| p > 0) {
        let lc = fixture["platform"]["cpu_cores"].as_u64().unwrap_or(1).clamp(1, 512);
        for idx in 0..lc {
            sys_fs.register_file(
                &format!("devices/system/cpu/cpu{idx}/topology/core_id"),
                "$.platform.physical_cores",
            )?;
            sys_fs.register_file(
                &format!("devices/system/cpu/cpu{idx}/topology/physical_package_id"),
                "$.platform.physical_cores",
            )?;
        }
    }

    if fixture["gpu_metrics"]["raw_b64"]
        .as_str()
        .is_some_and(|s| !s.trim().is_empty())
    {
        sys_fs.register_file("class/drm/card0/device/gpu_metrics", "$.gpu_metrics.raw_b64")?;
        sys_fs.register_file(
            "class/drm/card0/device/gpu_metrics.raw_source",
            "$.gpu_metrics.raw_b64",
        )?;
    }

    if let Some(tree) = fixture["sysfs_tree"].as_object() {
        for (rel, val) in tree {
            validate_sysfs_key_and_derived_target(rel)?;
            if !val.is_string() {
                continue;
            }
            let loc = format!("$.sysfs_tree[{rel:?}]");
            if let Some(bin_rel) = rel.strip_suffix(".raw_b64") {
                sys_fs.register_file(bin_rel, &loc)?;
                sys_fs.register_file(&format!("{bin_rel}.raw_source"), &loc)?;
            } else if let Some(card_prefix) = rel.strip_suffix("/gpu_metrics.decoded") {
                sys_fs.register_file(rel, &loc)?;
                sys_fs.register_file(&format!("{card_prefix}/gpu_metrics"), &loc)?;
                sys_fs.register_file(&format!("{card_prefix}/gpu_metrics.raw_source"), &loc)?;
            } else {
                sys_fs.register_file(rel, &loc)?;
            }
        }
    }

    if fixture["drm_vram_total_bytes"].as_u64().is_some_and(|v| v > 0) {
        sys_fs.register_file(
            "class/drm/card0/device/mem_info_vram_total",
            "$.drm_vram_total_bytes",
        )?;
        sys_fs.register_file(
            "class/drm/card0/device/mem_info_vram_used",
            "$.drm_vram_total_bytes",
        )?;
    }

    if let Some(writable) = fixture["device_capabilities"]["writable_nodes"].as_object() {
        for rel in writable.keys() {
            validate_sysfs_key_and_derived_target(rel)?;
        }
    }
    if let Some(usb_devs) = fixture["device_capabilities"]["usb_devices"].as_array() {
        for (idx, u) in usb_devs.iter().enumerate() {
            let loc_u = format!("$.device_capabilities.usb_devices[{idx}]");
            if let Some(pci_val) = u.get("pci_controller")
                && !pci_val.is_null()
            {
                let pci = pci_val
                    .as_str()
                    .ok_or_else(|| format!("Non-string usb_devices[{idx}].pci_controller rejected"))?;
                validate_single_node_identifier(pci)?;
            }
            if let Some(node_val) = u.get("node")
                && !node_val.is_null()
            {
                let node = node_val
                    .as_str()
                    .ok_or_else(|| format!("Non-string usb_devices[{idx}].node rejected"))?;
                validate_usb_port_node_identifier(node)?;
                let busnum = u["busnum"]
                    .as_u64()
                    .or_else(|| node.split_once('-').and_then(|(b, _)| b.parse::<u64>().ok()));
                if let (Some(pci), Some(bus)) = (u["pci_controller"].as_str(), busnum) {
                    sys_fs.register_dir(&format!("bus/pci/devices/{pci}/usb{bus}"), &loc_u)?;
                }
                sys_fs.register_dir(&format!("bus/usb/devices/{node}"), &loc_u)?;
                for (json_key, sys_file) in [
                    ("vid", "idVendor"),
                    ("pid", "idProduct"),
                    ("device_class", "bDeviceClass"),
                    ("removable", "removable"),
                    ("product", "product"),
                ] {
                    if u[json_key].is_string() {
                        sys_fs.register_file(
                            &format!("bus/usb/devices/{node}/{sys_file}"),
                            &loc_u,
                        )?;
                    }
                }
            }
        }
    }
    if fixture["device_capabilities"]["input_and_imu"]["evdev"].is_array() {
        dev_fs.register_dir("input", "$.device_capabilities.input_and_imu.evdev")?;
    }
    for group in ["evdev", "hidraw", "iio"] {
        if let Some(items) = fixture["device_capabilities"]["input_and_imu"][group].as_array() {
            for (idx, item) in items.iter().enumerate() {
                if let Some(nv) = item.get("node")
                    && !nv.is_null()
                {
                    let n = nv
                        .as_str()
                        .ok_or_else(|| format!("Non-string {group}[{idx}].node rejected"))?;
                    validate_single_node_identifier(n)?;
                    let loc_g = format!("$.device_capabilities.input_and_imu.{group}[{idx}]");
                    match group {
                        "evdev" => {
                            for subf in [
                                "name",
                                "id/vendor",
                                "id/product",
                                "id/bustype",
                                "capabilities/ev",
                                "capabilities/key",
                                "capabilities/abs",
                                "capabilities/ff",
                            ] {
                                sys_fs.register_file(
                                    &format!("class/input/{n}/device/{subf}"),
                                    &loc_g,
                                )?;
                            }
                            dev_fs.register_file(&format!("input/{n}"), &loc_g)?;
                        }
                        "hidraw" if item["hid_id"].is_string() => {
                            sys_fs.register_file(&format!("class/hidraw/{n}/device/uevent"), &loc_g)?;
                            if item["interface"].is_string() {
                                sys_fs.register_file(
                                    &format!("class/hidraw/{n}/device/bInterfaceNumber"),
                                    &loc_g,
                                )?;
                            }
                            dev_fs.register_file(n, &loc_g)?;
                        }
                        "iio" => {
                            sys_fs.register_dir(&format!("bus/iio/devices/{n}"), &loc_g)?;
                            if item["name"].is_string() {
                                sys_fs.register_file(&format!("bus/iio/devices/{n}/name"), &loc_g)?;
                            }
                            if item["has_accel"] == true {
                                sys_fs.register_file(
                                    &format!("bus/iio/devices/{n}/in_accel_x_raw"),
                                    &loc_g,
                                )?;
                            }
                            if item["has_gyro"] == true {
                                sys_fs.register_file(
                                    &format!("bus/iio/devices/{n}/in_anglvel_x_raw"),
                                    &loc_g,
                                )?;
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    }
    if let Some(maps) = fixture["device_capabilities"]["input_and_imu"]["inputplumber_maps"].as_array() {
        for (idx, m) in maps.iter().enumerate() {
            let mobj = m
                .as_object()
                .ok_or_else(|| format!("Non-object inputplumber_maps[{idx}] rejected"))?;
            if let Some(fv) = mobj.get("file")
                && !fv.is_null()
            {
                let f = fv
                    .as_str()
                    .ok_or_else(|| format!("Non-string inputplumber_maps[{idx}].file rejected"))?;
                validate_inputplumber_map_filename(f)?;
            }
        }
    }
    if let Some(bat_paths) = fixture["device_capabilities"]["battery_paths"].as_object() {
        for (bat_name, info) in bat_paths {
            validate_single_node_identifier(bat_name)?;
            let info_obj = info
                .as_object()
                .ok_or_else(|| format!("Non-object battery_paths entry rejected: {bat_name}"))?;
            if let Some(dp_val) = info_obj.get("device_path")
                && !dp_val.is_null()
            {
                let dp = dp_val
                    .as_str()
                    .ok_or_else(|| format!("Non-string battery device_path rejected: {dp_val}"))?;
                validate_relative_fixture_path(dp, &ALLOWED_BATTERY_DEVICE_PREFIXES)?;
            }
            if let Some(acpi_val) = info_obj.get("acpi_node")
                && !acpi_val.is_null()
            {
                let acpi = acpi_val
                    .as_str()
                    .ok_or_else(|| format!("Non-string battery acpi_node rejected: {acpi_val}"))?;
                validate_single_node_identifier(acpi)?;
            }
        }
    }
    if let Some(up_devs) = fixture["dbus_probes"]["upower"]["devices"].as_array() {
        for item in up_devs {
            let tok = item
                .as_str()
                .ok_or_else(|| format!("Non-string UPower device token rejected: {item}"))?;
            validate_upower_device_token(tok)?;
        }
    }
    if let Some(up_props) = fixture["dbus_probes"]["upower"]["properties"].as_object() {
        for (tok, props) in up_props {
            validate_upower_device_token(tok)?;
            if let Some(np_val) = props.get("NativePath")
                && !np_val.is_null()
            {
                let np = np_val
                    .as_str()
                    .ok_or_else(|| format!("Non-string UPower NativePath rejected: {np_val}"))?;
                validate_single_node_identifier(np)?;
            }
        }
    }
    validate_usbc_topology_paths(&fixture["captured_plugin_state"]["usb_c"], "$.captured_plugin_state.usb_c")?;
    validate_usbc_topology_paths(&fixture["plugin_state"]["hardware_topology"]["usb_c"], "$.plugin_state.hardware_topology.usb_c")?;
    Ok(())
}

fn safe_join_under<'a>(root: &Path, rel: &'a str, allowed_prefixes: &[&str]) -> PathBuf {
    validate_relative_fixture_path(rel, allowed_prefixes)
        .unwrap_or_else(|e| panic!("{e}"));
    let target = root.join(rel);
    assert_no_symlink_ancestors(root, &target);
    target
}

fn clean_gpu_source_tag(v: Option<&str>) -> Option<&str> {
    v.map(str::trim).filter(|s| !s.is_empty() && *s != "unknown")
}

fn reconcile_identical_frame_source(top_src: Option<&str>, sys_src: Option<&str>) -> String {
    let clean = clean_gpu_source_tag;
    match (clean(top_src), clean(sys_src)) {
        (None, None) => "unknown".to_string(),
        (None, Some(s)) => s.to_string(),
        (Some(t), None) => t.to_string(),
        (Some(t), Some(s)) if t == s => t.to_string(),
        (Some(t), Some(s)) if t == "synthetic_v3" || s == "synthetic_v3" => {
            "synthetic_v3".to_string()
        }
        (Some(t), Some(_)) => t.to_string(),
    }
}

pub fn populate_virtual_roots(sys: &Path, proc: &Path, dev: &Path, fixture: &Value) {
    validate_fixture_paths(fixture)
        .unwrap_or_else(|e| panic!("Unsafe fixture path rejected during materialization: {e}"));
    let _ = fs::remove_dir_all(sys);
    let _ = fs::remove_dir_all(proc);
    let _ = fs::remove_dir_all(dev);
    fs::create_dir_all(sys).unwrap();
    fs::create_dir_all(proc).unwrap();
    fs::create_dir_all(dev).unwrap();

    // 1. DMI fields
    if let Some(dmi) = fixture["platform"]["dmi"].as_object() {
        let dmi_dir = sys.join("class/dmi/id");
        fs::create_dir_all(&dmi_dir).unwrap();
        for (k, v) in dmi {
            assert_safe_node_name(k, "dmi_key");
            if let Some(s) = v.as_str()
                && !s.is_empty()
            {
                fs::write(dmi_dir.join(k), format!("{s}\n")).unwrap();
            }
        }
    }

    // 2. Multi-core /proc/cpuinfo & /proc/meminfo + cpu_core_ids / cpu_package_ids topology
    let mut protected_sysfs_targets: BTreeSet<String> = BTreeSet::new();
    let mut pkg_by_logical: BTreeMap<u64, u64> = BTreeMap::new();
    if let Some(pkg_pairs) = fixture["platform"]["cpu_package_ids"].as_array() {
        for pair in pkg_pairs {
            if let Some(arr) = pair.as_array()
                && arr.len() == 2
                && let (Some(logical), Some(pkg_id)) = (arr[0].as_u64(), arr[1].as_u64())
            {
                pkg_by_logical.insert(logical, pkg_id);
            }
        }
    }
    let mut core_by_logical: BTreeMap<u64, u64> = BTreeMap::new();
    if let Some(core_pairs) = fixture["platform"]["cpu_core_ids"].as_array() {
        for pair in core_pairs {
            if let Some(arr) = pair.as_array()
                && matches!(arr.len(), 2 | 3)
                && let (Some(logical), Some(core_id)) = (arr[0].as_u64(), arr[1].as_u64())
            {
                core_by_logical.insert(logical, core_id);
                if arr.len() == 3
                    && let Some(pkg_id) = arr[2].as_u64()
                {
                    pkg_by_logical.entry(logical).or_insert(pkg_id);
                }
            }
        }
    }

    let cpu_model = fixture["platform"]["cpu_model"]
        .as_str()
        .unwrap_or("Unknown CPU");
    let logical_cores = fixture["platform"]["cpu_cores"]
        .as_u64()
        .unwrap_or(1)
        .clamp(1, 512) as usize;
    let phys_cores_opt = fixture["platform"]["physical_cores"]
        .as_u64()
        .map(|n| n.clamp(1, 512) as usize);
    let mut cpuinfo = String::new();
    if !core_by_logical.is_empty() {
        for (&logical, &core_id) in &core_by_logical {
            let pkg_id = pkg_by_logical.get(&logical).copied().unwrap_or(0);
            cpuinfo.push_str(&format!(
                "processor\t: {logical}\nmodel name\t: {cpu_model}\nphysical id\t: {pkg_id}\ncore id\t\t: {core_id}\n\n"
            ));
        }
    } else {
        for idx in 0..logical_cores {
            let core_id = phys_cores_opt.map(|p| idx % p).unwrap_or(idx);
            let pkg_id = pkg_by_logical.get(&(idx as u64)).copied().unwrap_or(0);
            cpuinfo.push_str(&format!(
                "processor\t: {idx}\nmodel name\t: {cpu_model}\nphysical id\t: {pkg_id}\ncore id\t\t: {core_id}\n\n"
            ));
        }
    }
    fs::write(proc.join("cpuinfo"), cpuinfo).unwrap();

    if !core_by_logical.is_empty() {
        for (&logical, &core_id) in &core_by_logical {
            let pkg_id = pkg_by_logical.get(&logical).copied().unwrap_or(0);
            let core_rel = format!("devices/system/cpu/cpu{logical}/topology/core_id");
            let pkg_rel = format!("devices/system/cpu/cpu{logical}/topology/physical_package_id");
            let topo_dir = sys.join(format!("devices/system/cpu/cpu{logical}/topology"));
            fs::create_dir_all(&topo_dir).unwrap();
            fs::write(topo_dir.join("core_id"), format!("{core_id}\n")).unwrap();
            fs::write(topo_dir.join("physical_package_id"), format!("{pkg_id}\n")).unwrap();
            protected_sysfs_targets.insert(core_rel);
            protected_sysfs_targets.insert(pkg_rel);
        }
    } else if let Some(phys) = phys_cores_opt {
        for idx in 0..logical_cores {
            let pkg_id = pkg_by_logical.get(&(idx as u64)).copied().unwrap_or(0);
            let core_rel = format!("devices/system/cpu/cpu{idx}/topology/core_id");
            let pkg_rel = format!("devices/system/cpu/cpu{idx}/topology/physical_package_id");
            let topo_dir = sys.join(format!("devices/system/cpu/cpu{idx}/topology"));
            fs::create_dir_all(&topo_dir).unwrap();
            fs::write(topo_dir.join("core_id"), format!("{}\n", idx % phys)).unwrap();
            fs::write(topo_dir.join("physical_package_id"), format!("{pkg_id}\n")).unwrap();
            protected_sysfs_targets.insert(core_rel);
            protected_sysfs_targets.insert(pkg_rel);
        }
    }

    if let Some(mem) = fixture["proc_meminfo_kb"].as_object() {
        let mut lines = String::new();
        for (k, v) in mem {
            if let Some(kb) = v.as_u64() {
                lines.push_str(&format!("{k}:       {kb} kB\n"));
            }
        }
        fs::write(proc.join("meminfo"), lines).unwrap();
    }

    // 3. sysfs_tree + lossless gpu_metrics.raw_b64 decoding (with strict relative path whitelist)
    // Pass 1: Materialize authoritative raw_b64 first (top-level gpu_metrics.raw_b64 & sysfs *.raw_b64)
    // and lock their derived binary & `.raw_source` paths into `protected_sysfs_targets` so neither
    // plain sysfs_tree keys nor lossy `.decoded` synthesis can EVER overwrite authoritative raw bytes!
    if let Some(raw_b64) = fixture["gpu_metrics"]["raw_b64"].as_str()
        && let Ok(bytes) = STANDARD.decode(raw_b64.trim())
        && !bytes.is_empty()
    {
        let bin_rel = "class/drm/card0/device/gpu_metrics";
        let src_rel = "class/drm/card0/device/gpu_metrics.raw_source";
        let bin_target = safe_join_under(sys, bin_rel, &ALLOWED_SYSFS_PREFIXES);
        if let Some(p) = bin_target.parent() {
            fs::create_dir_all(p).unwrap();
        }
        let sysfs_same_bytes = fixture["sysfs_tree"]["class/drm/card0/device/gpu_metrics.raw_b64"]
            .as_str()
            .and_then(|sb64| STANDARD.decode(sb64.trim()).ok())
            .is_some_and(|sbytes| sbytes == bytes);
        let top_src_opt = fixture["gpu_metrics"]["raw_source"].as_str();
        let explicit_src = if sysfs_same_bytes {
            reconcile_identical_frame_source(
                top_src_opt,
                fixture["sysfs_tree"][src_rel].as_str(),
            )
        } else {
            top_src_opt
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("unknown")
                .to_string()
        };
        fs::write(&bin_target, bytes).unwrap();
        let src_target = safe_join_under(sys, src_rel, &ALLOWED_SYSFS_PREFIXES);
        fs::write(src_target, format!("{explicit_src}\n")).unwrap();
        protected_sysfs_targets.insert(bin_rel.to_string());
        protected_sysfs_targets.insert(src_rel.to_string());
    }
    if let Some(tree) = fixture["sysfs_tree"].as_object() {
        for (rel, val) in tree {
            validate_sysfs_key_and_derived_target(rel)
                .unwrap_or_else(|e| panic!("{e}"));
            let Some(s) = val.as_str() else { continue };
            if let Some(bin_rel) = rel.strip_suffix(".raw_b64") {
                let target = safe_join_under(sys, bin_rel, &ALLOWED_SYSFS_PREFIXES);
                if !protected_sysfs_targets.contains(bin_rel)
                    && !target.exists()
                    && let Ok(bytes) = STANDARD.decode(s.trim())
                    && !bytes.is_empty()
                {
                    if let Some(p) = target.parent() {
                        fs::create_dir_all(p).unwrap();
                    }
                    fs::write(&target, bytes).unwrap();
                    let paired_src_key = format!("{bin_rel}.raw_source");
                    let paired_src = tree
                        .get(&paired_src_key)
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("unknown");
                    let src_target =
                        safe_join_under(sys, &paired_src_key, &ALLOWED_SYSFS_PREFIXES);
                    fs::write(src_target, format!("{paired_src}\n")).unwrap();
                    protected_sysfs_targets.insert(bin_rel.to_string());
                    protected_sysfs_targets.insert(paired_src_key);
                }
                continue;
            }
        }
        for (rel, val) in tree {
            let Some(s) = val.as_str() else { continue };
            if rel.ends_with(".raw_b64")
                || rel.ends_with(".raw_source")
                || protected_sysfs_targets.contains(rel)
            {
                // Never materialize raw_b64/raw_source directly or overwrite protected authoritative targets!
                continue;
            }
            let target = safe_join_under(sys, rel, &ALLOWED_SYSFS_PREFIXES);
            if let Some(p) = target.parent() {
                fs::create_dir_all(p).unwrap();
            }
            fs::write(&target, format!("{s}\n")).unwrap();
        }
        // Pass 2: Fallback synthesis from `.decoded` ONLY when no valid `raw_b64` or plain binary existed;
        // ANY frame synthesized from `.decoded` is UNCONDITIONALLY tagged `synthetic_v3`!
        for (rel, val) in tree {
            if let Some(card_prefix) = rel.strip_suffix("/gpu_metrics.decoded")
                && let Some(s) = val.as_str()
            {
                let bin_rel = format!("{card_prefix}/gpu_metrics");
                let bin_target = safe_join_under(sys, &bin_rel, &ALLOWED_SYSFS_PREFIXES);
                if !protected_sysfs_targets.contains(&bin_rel)
                    && !bin_target.exists()
                    && let Some(synth) = synthesize_v3_metrics_from_decoded(s)
                {
                    if let Some(p) = bin_target.parent() {
                        fs::create_dir_all(p).unwrap();
                    }
                    fs::write(&bin_target, synth).unwrap();
                    let src_rel = format!("{card_prefix}/gpu_metrics.raw_source");
                    let src_target = safe_join_under(sys, &src_rel, &ALLOWED_SYSFS_PREFIXES);
                    fs::write(&src_target, "synthetic_v3\n").unwrap();
                    protected_sysfs_targets.insert(bin_rel);
                    protected_sysfs_targets.insert(src_rel);
                }
            }
        }
    }

    // 4. Optional DRM VRAM total bytes
    if let Some(vram) = fixture["drm_vram_total_bytes"].as_u64()
        && vram > 0
    {
        let card_dev = sys.join("class/drm/card0/device");
        fs::create_dir_all(&card_dev).unwrap();
        fs::write(card_dev.join("mem_info_vram_total"), format!("{vram}\n")).unwrap();
        fs::write(card_dev.join("mem_info_vram_used"), format!("{}\n", vram / 4)).unwrap();
    }

    // 5. Fallback USB bus topology reconstruction when sysfs_tree was truncated by MAX_CATEGORY_ENTRIES
    if let Some(usb_devs) = fixture["device_capabilities"]["usb_devices"].as_array() {
        for u in usb_devs {
            if let Some(pci_val) = u.get("pci_controller")
                && !pci_val.is_null()
            {
                let pci = pci_val
                    .as_str()
                    .unwrap_or_else(|| panic!("Non-string usb_devices.pci_controller rejected: {pci_val}"));
                assert_safe_node_name(pci, "pci_controller");
            }
            if let Some(node_val) = u.get("node")
                && !node_val.is_null()
            {
                let node = node_val
                    .as_str()
                    .unwrap_or_else(|| panic!("Non-string usb_devices.node rejected: {node_val}"));
                assert_safe_node_name(node, "usb_node");
            }
            let Some(node) = u["node"].as_str() else { continue };
            let busnum = u["busnum"]
                .as_u64()
                .or_else(|| node.split_once('-').and_then(|(b, _)| b.parse::<u64>().ok()));
            if let (Some(pci), Some(bus)) = (u["pci_controller"].as_str(), busnum) {
                let pci_usb = sys.join("bus/pci/devices").join(pci).join(format!("usb{bus}"));
                fs::create_dir_all(&pci_usb).unwrap();
            }
            let udir = sys.join("bus/usb/devices").join(node);
            fs::create_dir_all(&udir).unwrap();
            for (json_key, sys_file) in [
                ("vid", "idVendor"),
                ("pid", "idProduct"),
                ("device_class", "bDeviceClass"),
                ("removable", "removable"),
                ("product", "product"),
            ] {
                if let Some(val) = u[json_key].as_str() {
                    let fpath = udir.join(sys_file);
                    if !fpath.exists() {
                        fs::write(fpath, format!("{val}\n")).unwrap();
                    }
                }
            }
        }
    }

    // 6. Evdev, HIDraw & IIO IMU nodes from device_capabilities (preserving raw hex capabilities when captured)
    if let Some(evdevs) = fixture["device_capabilities"]["input_and_imu"]["evdev"].as_array() {
        fs::create_dir_all(dev.join("input")).unwrap();
        for ev in evdevs {
            let Some(node) = ev["node"].as_str() else { continue };
            assert_safe_node_name(node, "evdev_node");
            let vid = ev["vid"].as_str().unwrap_or("0000");
            let pid = ev["pid"].as_str().unwrap_or("0000");
            let bus = ev["bustype"].as_str().unwrap_or("0003");
            let ev_dir = sys.join("class/input").join(node).join("device");
            fs::create_dir_all(ev_dir.join("id")).unwrap();
            fs::create_dir_all(ev_dir.join("capabilities")).unwrap();
            let dev_name = ev["name"]
                .as_str()
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("Device {vid}:{pid}"));
            fs::write(ev_dir.join("name"), format!("{dev_name}\n")).unwrap();
            fs::write(ev_dir.join("id/vendor"), format!("{vid}\n")).unwrap();
            fs::write(ev_dir.join("id/product"), format!("{pid}\n")).unwrap();
            fs::write(ev_dir.join("id/bustype"), format!("{bus}\n")).unwrap();

            if let Some(caps) = ev["capabilities"].as_object() {
                for key in ["ev", "key", "abs", "ff"] {
                    if let Some(hex_str) = caps.get(key).and_then(|v| v.as_str())
                        && !hex_str.is_empty()
                    {
                        fs::write(ev_dir.join("capabilities").join(key), format!("{hex_str}\n"))
                            .unwrap();
                    }
                }
            } else {
                let is_i2c_touchscreen = bus == "0018"
                    && ev["has_ff"] != true
                    && matches!(vid, "0603" | "04f3" | "27c6" | "1fd2" | "222a");
                let ev_bits = if ev["has_ff"] == true && ev["has_abs"] == true {
                    "20000b\n"
                } else if ev["has_abs"] == true {
                    "b\n"
                } else {
                    "3\n"
                };
                fs::write(ev_dir.join("capabilities/ev"), ev_bits).unwrap();
                if is_i2c_touchscreen {
                    fs::write(ev_dir.join("name"), format!("Touchscreen {vid}:{pid}\n")).unwrap();
                    fs::write(ev_dir.join("capabilities/abs"), "60000000000003\n").unwrap();
                    fs::write(ev_dir.join("capabilities/key"), "400 0 0 0 0 0\n").unwrap();
                } else if ev["has_abs"] == true {
                    fs::write(ev_dir.join("capabilities/abs"), "3003f\n").unwrap();
                    fs::write(ev_dir.join("capabilities/key"), "7fdb000000000000 0 0 0 0\n")
                        .unwrap();
                }
                if ev["has_ff"] == true {
                    fs::write(ev_dir.join("capabilities/ff"), "10000 0\n").unwrap();
                }
            }
            fs::write(dev.join("input").join(node), b"").unwrap();
        }
    }
    if let Some(hidraws) = fixture["device_capabilities"]["input_and_imu"]["hidraw"].as_array() {
        for h in hidraws {
            let Some(node) = h["node"].as_str() else { continue };
            assert_safe_node_name(node, "hidraw_node");
            let Some(hid_id) = h["hid_id"].as_str() else { continue };
            let hdir = sys.join("class/hidraw").join(node).join("device");
            fs::create_dir_all(&hdir).unwrap();
            fs::write(hdir.join("uevent"), format!("HID_ID={hid_id}\n")).unwrap();
            if let Some(iface) = h["interface"].as_str() {
                fs::write(hdir.join("bInterfaceNumber"), format!("{iface}\n")).unwrap();
            }
            fs::write(dev.join(node), b"").unwrap();
        }
    }
    if let Some(iios) = fixture["device_capabilities"]["input_and_imu"]["iio"].as_array() {
        for iio in iios {
            let Some(node) = iio["node"].as_str() else { continue };
            assert_safe_node_name(node, "iio_node");
            let idir = sys.join("bus/iio/devices").join(node);
            fs::create_dir_all(&idir).unwrap();
            if let Some(name) = iio["name"].as_str() {
                fs::write(idir.join("name"), format!("{name}\n")).unwrap();
            }
            if iio["has_accel"] == true {
                fs::write(idir.join("in_accel_x_raw"), "0\n").unwrap();
            }
            if iio["has_gyro"] == true {
                fs::write(idir.join("in_anglvel_x_raw"), "0\n").unwrap();
            }
        }
    }
    if let Some(writable) = fixture["device_capabilities"]["writable_nodes"].as_object() {
        for rel in writable.keys() {
            validate_relative_fixture_path(rel, &ALLOWED_SYSFS_PREFIXES)
                .unwrap_or_else(|e| panic!("{e}"));
        }
    }
    for group in ["evdev", "hidraw", "iio"] {
        if let Some(items) = fixture["device_capabilities"]["input_and_imu"][group].as_array() {
            for item in items {
                if let Some(nv) = item.get("node")
                    && !nv.is_null()
                {
                    let n = nv
                        .as_str()
                        .unwrap_or_else(|| panic!("Non-string {group}.node rejected: {nv}"));
                    assert_safe_node_name(n, "input_or_iio_node");
                }
            }
        }
    }
    if let Some(bat_paths) = fixture["device_capabilities"]["battery_paths"].as_object() {
        for (bat_name, info) in bat_paths {
            assert_safe_node_name(bat_name, "battery_paths_key");
            let info_obj = info
                .as_object()
                .unwrap_or_else(|| panic!("Non-object battery_paths entry rejected: {bat_name}"));
            if let Some(dp_val) = info_obj.get("device_path")
                && !dp_val.is_null()
            {
                let dp = dp_val
                    .as_str()
                    .unwrap_or_else(|| panic!("Non-string battery device_path rejected: {dp_val}"));
                validate_relative_fixture_path(dp, &ALLOWED_BATTERY_DEVICE_PREFIXES)
                    .unwrap_or_else(|e| panic!("{e}"));
            }
            if let Some(acpi_val) = info_obj.get("acpi_node")
                && !acpi_val.is_null()
            {
                let acpi = acpi_val
                    .as_str()
                    .unwrap_or_else(|| panic!("Non-string battery acpi_node rejected: {acpi_val}"));
                assert_safe_node_name(acpi, "battery_acpi_node");
            }
        }
    }
    if let Some(up_devs) = fixture["dbus_probes"]["upower"]["devices"].as_array() {
        for item in up_devs {
            let tok = item
                .as_str()
                .unwrap_or_else(|| panic!("Non-string UPower device token rejected: {item}"));
            validate_upower_device_token(tok)
                .unwrap_or_else(|e| panic!("Unsafe UPower device token in fixture: {e}"));
        }
    }
    if let Some(up_props) = fixture["dbus_probes"]["upower"]["properties"].as_object() {
        for (tok, props) in up_props {
            validate_upower_device_token(tok)
                .unwrap_or_else(|e| panic!("Unsafe UPower property key in fixture: {e}"));
            if let Some(np_val) = props.get("NativePath")
                && !np_val.is_null()
            {
                let np = np_val
                    .as_str()
                    .unwrap_or_else(|| panic!("Non-string UPower NativePath rejected: {np_val}"));
                assert_safe_node_name(np, "upower_native_path");
            }
        }
    }
}

pub fn materialize_device_fixture_from_json(name: &str, raw: &str) -> ReplayedDevice {
    let fixture: Value = serde_json::from_str(raw).unwrap();
    let root = std::env::temp_dir().join(format!(
        "pt-dev-replay-{}-{}",
        name.trim_end_matches(".json"),
        util::uuid().unwrap_or_else(|_| "test".into())
    ));
    let sys = root.join("sys");
    let proc = root.join("proc");
    let dev = root.join("dev");
    populate_virtual_roots(&sys, &proc, &dev, &fixture);
    ReplayedDevice {
        _root: root,
        sys,
        proc,
        dev,
        fixture,
    }
}

pub fn materialize_device_fixture(name: &str) -> ReplayedDevice {
    materialize_device_fixture_from_json(name, embedded_device_fixture(name))
}

fn fixture_command_runner_at<'a>(
    fixture: &'a Value,
    sys: &'a Path,
    now_ts: f64,
) -> impl FnMut(&[String]) -> Result<String> + 'a {
    move |args: &[String]| -> Result<String> {
        if args.first().map(|s| s.as_str()) == Some("systemctl") {
            if let Some(unit) = args.last()
                && let Some(state) = fixture["services"][unit.as_str()].as_str()
            {
                return Ok(format!("{state}\n"));
            }
            return Err(Error("unit_unknown".into()));
        }
        if args.first().map(|s| s.as_str()) == Some("call")
            && args.get(1).map(|s| s.as_str()) == Some("org.freedesktop.UPower")
            && args.get(4).map(|s| s.as_str()) == Some("EnumerateDevices")
            && fixture["dbus_probes"]["upower"]["available"] == true
            && let Some(devs) = fixture["dbus_probes"]["upower"]["devices"].as_array()
        {
            let mut paths: Vec<String> = Vec::with_capacity(devs.len());
            for d in devs.iter().filter_map(|v| v.as_str()) {
                validate_upower_device_token(d).map_err(Error)?;
                paths.push(format!("\"/org/freedesktop/UPower/devices/{d}\""));
            }
            return Ok(format!("ao {} {}\n", paths.len(), paths.join(" ")));
        }
        if args.first().map(|s| s.as_str()) == Some("get-property")
            && args.get(1).map(|s| s.as_str()) == Some("org.freedesktop.UPower")
            && args.get(3).map(|s| s.as_str()) == Some("org.freedesktop.UPower.Device")
            && fixture["dbus_probes"]["upower"]["available"] == true
            && let Some(obj_path) = args.get(2).map(|s| s.as_str())
        {
            let Some(dev_token) = obj_path.strip_prefix("/org/freedesktop/UPower/devices/") else {
                return Err(Error("invalid_upower_object_prefix".into()));
            };
            let (upower_type, token_native_name) =
                validate_upower_device_token(dev_token).map_err(Error)?;
            let known_devs = fixture["dbus_probes"]["upower"]["devices"]
                .as_array()
                .map(|arr| arr.iter().any(|d| d.as_str() == Some(dev_token)))
                .unwrap_or(false);
            if !known_devs {
                return Err(Error("unknown_upower_object".into()));
            }
            let override_props = &fixture["dbus_probes"]["upower"]["properties"][dev_token];
            let effective_native_name: &str =
                if let Some(ov_val) = override_props.get("NativePath").filter(|v| !v.is_null()) {
                    let ov = ov_val
                        .as_str()
                        .ok_or_else(|| Error("invalid_upower_native_path_type".into()))?;
                    validate_single_node_identifier(ov).map_err(Error)?
                } else {
                    token_native_name.as_str()
                };
            let psy_rel = format!("class/power_supply/{effective_native_name}");
            validate_relative_fixture_path(&psy_rel, &["class/power_supply/"])
                .map_err(Error)?;
            let psy_dir = sys.join(&psy_rel);
            assert_no_symlink_ancestors(sys, &psy_dir);
            let read_i64 = |attr: &str| -> Option<i64> {
                fs::read_to_string(psy_dir.join(attr))
                    .ok()
                    .and_then(|s| s.trim().parse::<i64>().ok())
            };
            let status_txt = fs::read_to_string(psy_dir.join("status"))
                .unwrap_or_default()
                .trim()
                .to_ascii_lowercase();
            let upower_state: u32 = match status_txt.as_str() {
                "charging" => 1,
                "discharging" => 2,
                "empty" => 3,
                "full" => 4,
                "not charging" => 5,
                _ => 0,
            };
            // P1-10: Never fabricate 1800s, 100%, or 0 cycles when real attributes & formulas lack evidence!
            // Real UPower D-Bus sentinels for unknown/unsupported metrics: TimeToFull=0, Capacity=0.0, ChargeCycles=-1.
            let time_to_full: i64 = override_props["TimeToFull"].as_i64().unwrap_or_else(|| {
                if upower_state != 1 {
                    return 0;
                }
                if let (Some(en_now), Some(en_full), Some(p_now)) = (
                    read_i64("energy_now").filter(|&v| v >= 0),
                    read_i64("energy_full").filter(|&v| v > 0),
                    read_i64("power_now").filter(|&p| p > 0),
                ) && en_full > en_now
                {
                    (((en_full - en_now) as f64 / p_now as f64) * 3600.0).round() as i64
                } else if let (Some(ch_now), Some(ch_full), Some(c_now)) = (
                    read_i64("charge_now").filter(|&v| v >= 0),
                    read_i64("charge_full").filter(|&v| v > 0),
                    read_i64("current_now").map(i64::abs).filter(|&c| c > 0),
                ) && ch_full > ch_now
                {
                    (((ch_full - ch_now) as f64 / c_now as f64) * 3600.0).round() as i64
                } else {
                    0
                }
            });
            let capacity_pct: f64 = override_props["Capacity"].as_f64().unwrap_or_else(|| {
                if let (Some(ef), Some(ed)) = (
                    read_i64("energy_full").filter(|&v| v > 0),
                    read_i64("energy_full_design").filter(|&v| v > 0),
                ) {
                    ((ef as f64 / ed as f64) * 100.0).clamp(1.0, 100.0)
                } else if let (Some(cf), Some(cd)) = (
                    read_i64("charge_full").filter(|&v| v > 0),
                    read_i64("charge_full_design").filter(|&v| v > 0),
                ) {
                    ((cf as f64 / cd as f64) * 100.0).clamp(1.0, 100.0)
                } else {
                    0.0
                }
            });
            let cycles: i64 = override_props["ChargeCycles"]
                .as_i64()
                .or_else(|| read_i64("cycle_count").filter(|&c| c >= 0))
                .unwrap_or(-1);
            let update_time: i64 = override_props["UpdateTime"]
                .as_i64()
                .unwrap_or_else(|| {
                    if psy_dir.is_dir() {
                        now_ts.floor() as i64
                    } else {
                        0
                    }
                });

            let mut lines = Vec::with_capacity(args.len().saturating_sub(4));
            for prop in args.iter().skip(4) {
                let line = match prop.as_str() {
                    "NativePath" => format!("s \"{effective_native_name}\""),
                    "Type" => {
                        let ty = override_props["Type"].as_u64().unwrap_or(u64::from(upower_type));
                        format!("u {ty}")
                    }
                    "UpdateTime" => format!("t {update_time}"),
                    "State" => {
                        let st = override_props["State"].as_u64().unwrap_or(u64::from(upower_state));
                        format!("u {st}")
                    }
                    "TimeToFull" => format!("x {time_to_full}"),
                    "Capacity" => format!("d {capacity_pct:.4}"),
                    "ChargeCycles" => format!("i {cycles}"),
                    other => return Err(Error(format!("unsupported_upower_prop:{other}"))),
                };
                lines.push(line);
            }
            return Ok(lines.join("\n"));
        }
        Err(Error("offline".into()))
    }
}

#[test]
fn existing_devices_stay_locked_under_centralized_device_registry() {
    let clock = ClockReading {
        timestamp: 1_798_200_000.0,
        monotonic: 100.0,
        boottime: 100.0,
    };

    // 1. Steam Deck OLED (Galileo) golden lock
    {
        let dev = materialize_device_fixture("steam_deck_galileo.json");
        let spec = device_registry::resolve_device_spec(&dev.sys);
        assert_eq!(spec.id, DeviceId::SteamDeckGalileo);
        assert_eq!(spec.charge_limit, ChargeLimitStrategy::DeckHwmonMaxLevel);
        assert_eq!(spec.fan_control, FanControlStrategy::DeckControllableSingle);
        assert_eq!(spec.battery_pack, BatteryPackLayout::DeckLShaped2S1P);

        let mut cmd = fixture_command_runner_at(&dev.fixture, &dev.sys, clock.timestamp);
        let topo = topology::collect_with(&dev.sys, &dev.proc, clock.timestamp, &mut cmd);
        assert_eq!(topo["internal"]["board"]["model"], "Galileo");
        assert_eq!(topo["internal"]["board"]["ram_gb"], 16);
        assert_eq!(topo["internal"]["board"]["ram_type"], "LPDDR5");
        assert_eq!(topo["internal"]["charge_limit_pct"], 80);
        assert!(topo["internal"]["tf_card"].is_object());

        let mut telem = Telemetry::new(&dev.sys);
        let sample = telem.read(clock);
        assert_eq!(sample["supply"], "external");
        assert_eq!(sample["battery_percent"], 80.0);

        let mut pinfo = PowerInfo::default();
        let info = pinfo.read(&mut telem, clock, true, &mut cmd).unwrap();
        assert_eq!(info["adapter"]["limit_w"], 45.0);
        assert_eq!(info["thermals"]["battery_c"], 31.2);
        assert_eq!(info["battery"]["charge_limit_supported"], true);
        assert_eq!(info["battery"]["sailing_supported"], true);
        assert_eq!(info["battery"]["board_model"], "Galileo");

        let gamepads = gamepad_tester::discover_gamepads(&dev.sys, &dev.dev);
        assert_eq!(gamepads.len(), 1);
        assert_eq!(gamepads[0].kind, "steam_deck");
        assert_eq!(gamepads[0].capabilities.rear_button_count, 4);
        assert!(gamepads[0].capabilities.dual_trackpads);
    }

    // 2. Steam Deck LCD (F7A -> Jupiter) golden lock
    {
        let dev = materialize_device_fixture("steam_deck_jupiter.json");
        let spec = device_registry::resolve_device_spec(&dev.sys);
        assert_eq!(spec.id, DeviceId::SteamDeckJupiter);
        assert!(spec.supports_deck_sailing());

        let mut cmd = fixture_command_runner_at(&dev.fixture, &dev.sys, clock.timestamp);
        let topo = topology::collect_with(&dev.sys, &dev.proc, clock.timestamp, &mut cmd);
        assert_eq!(topo["internal"]["board"]["model"], "Jupiter");
        assert_eq!(topo["internal"]["board"]["ram_gb"], 16);
        assert_eq!(topo["internal"]["charge_limit_pct"], 90);
        assert_eq!(topo["internal"]["nvme"]["model"], "eMMC64");
        assert_eq!(topo["internal"]["tf_card"]["name"], "SD256");

        let mut telem = Telemetry::new(&dev.sys);
        let sample = telem.read(clock);
        assert_eq!(sample["supply"], "battery");
        assert_eq!(sample["battery_percent"], 65.0);
    }

    // 3. MSI Claw A1M golden lock
    {
        let dev = materialize_device_fixture("msi_claw_a1m.json");
        let spec = device_registry::resolve_device_spec(&dev.sys);
        assert_eq!(spec.id, DeviceId::MsiClawA1m);
        assert!(!spec.supports_deck_sailing());
        assert!(!spec.supports_deck_fan_control());
        let mut telem = Telemetry::new(&dev.sys);
        let sample = telem.read(clock);
        assert_eq!(sample["supply"], "battery");
        assert_eq!(sample["battery_percent"], 72.0);
    }

    // 4. Slotless AYANEO NEXT suppresses phantom TF reader & paddles
    {
        let dev = materialize_device_fixture("ayaneo_next.json");
        let spec = device_registry::resolve_device_spec(&dev.sys);
        assert_eq!(spec.id, DeviceId::AyaneoNext);
        assert!(spec.is_slotless);
        assert_eq!(spec.handheld_gamepad.unwrap().default_rear_paddles, 0);

        let mut cmd = fixture_command_runner_at(&dev.fixture, &dev.sys, clock.timestamp);
        let topo = topology::collect_with(&dev.sys, &dev.proc, clock.timestamp, &mut cmd);
        assert!(topo["internal"]["tf_card"].is_null());
    }
}

fn write_z2_extreme_v3_metrics(sys: &std::path::Path, core_mw: &[(usize, u16)]) {
    let mut buf = vec![0u8; 264];
    buf[0..2].copy_from_slice(&(264u16).to_le_bytes());
    buf[2] = 3;
    buf[3] = 0;
    buf[120..124].copy_from_slice(&(18_500u32).to_le_bytes());
    buf[124..128].copy_from_slice(&(9_200u32).to_le_bytes());
    buf[132..136].copy_from_slice(&(7_400u32).to_le_bytes());
    for &(slot, mw) in core_mw {
        let off = 136 + slot * 2;
        buf[off..off + 2].copy_from_slice(&mw.to_le_bytes());
    }
    let card_dev = sys.join("class/drm/card0/device");
    fs::create_dir_all(&card_dev).unwrap();
    fs::write(card_dev.join("gpu_metrics"), buf).unwrap();
}

#[test]
fn rog_xbox_ally_x_and_multi_handheld_fixtures_satisfy_cross_device_invariants() {
    let clock = ClockReading {
        timestamp: 1_798_218_034.0,
        monotonic: 200.0,
        boottime: 200.0,
    };

    // 1. Real ROG Xbox Ally X (plugged-in PD charging via ucsi-source-psy-USBC000:002)
    // Materializes 8-core Z2 Extreme gpu_metrics directly from embedded gpu_metrics.raw_b64!
    {
        let dev = materialize_device_fixture("rog_xbox_ally_x_plugged.json");
        let mut cmd = fixture_command_runner_at(&dev.fixture, &dev.sys, clock.timestamp);
        let topo = topology::collect_with(&dev.sys, &dev.proc, clock.timestamp, &mut cmd);
        assert_eq!(topo["internal"]["board"]["model"], "ROG Xbox Ally X RC73XA_RC73XA");
        assert_eq!(topo["internal"]["board"]["ram_gb"], 24);
        assert_eq!(topo["internal"]["board"]["ram_type"], "LPDDR5X");
        assert_eq!(topo["usb_c"]["supply_protocol"], "pd");
        assert_eq!(topo["usb_c"]["peripherals"], serde_json::json!([]));
        assert_eq!(topo["usb_c"]["is_direct_charger"], true);
        assert_eq!(topo["usb_c"]["is_reverse_power"], false);
        assert!(topo["internal"]["charge_limit_pct"].is_null());
        assert_eq!(
            crate::telemetry::count_physical_cpu_cores(&dev.sys, Some(&dev.proc)),
            Some(8)
        );

        assert_eq!(dev.fixture["gpu_metrics"]["raw_source"], "synthetic_v3");
        let mut telem = Telemetry::new(&dev.sys);
        let sample = telem.read(clock);
        assert_eq!(sample["supply"], "external");
        assert_eq!(sample["apu_w"], 18.5);
        assert_eq!(sample["gpu_w"], 9.2, "gpu_w at offset 124 must be 9.2W, never swapped with cpu_w");
        assert_eq!(sample["cpu_w"], 7.4, "cpu_w at offset 132 must be 7.4W, never swapped with gpu_w");
        assert_eq!(sample["cores_w"].as_array().unwrap().len(), 8);

        // C6 core-parking dip on slot 10 keeps all 8 physical core bars intact without re-shrinking
        let dipped_slots = [
            (2, 900),
            (4, 850),
            (6, 870),
            (10, 0),
            (11, 760),
            (12, 800),
            (14, 1020),
            (15, 1050),
        ];
        write_z2_extreme_v3_metrics(&dev.sys, &dipped_slots);
        let sample2 = telem.read(ClockReading {
            timestamp: clock.timestamp + 1.0,
            monotonic: clock.monotonic + 1.0,
            boottime: clock.boottime + 1.0,
        });
        assert_eq!(sample2["cores_w"].as_array().unwrap().len(), 8);
        assert_eq!(sample2["cores_w"][3], 0.0);

        let mut pinfo = PowerInfo::default();
        let info = pinfo.read(&mut telem, clock, true, &mut cmd).unwrap();
        assert_eq!(info["adapter"]["protocol"], "PD");
        assert_eq!(info["adapter"]["current_a"], 3.0);
        assert_eq!(info["battery"]["pack_layout"], "rect_pack");
        assert_eq!(info["battery"]["series_cells"], 4);
        assert_eq!(info["battery"]["charge_limit_supported"], true);
        assert_eq!(info["battery"]["sailing_supported"], false);
        // S1-6 + P1-10: UPower get-property computes exact formula metrics from real sysfs evidence
        // ((76630000 - 30555000) / 30684000 * 3600 = 5405.75 -> 5406s; 76630000 / 80003000 * 100 = 95.7839%)
        assert!(info["estimate"]["error"].is_null(), "UPower discovery failed: {}", info["estimate"]);
        assert_eq!(info["estimate"]["status"], "available");
        assert_eq!(info["estimate"]["seconds"], 5406);
        let sys_cap = info["battery"]["system_capacity_percent"].as_f64().expect("formula capacity");
        assert!((sys_cap - 95.7839).abs() < 0.01, "unexpected capacity {sys_cap}");
        assert_eq!(info["battery"]["cycle_count"], 0);
    }

    // 2. Real ROG Xbox Ally X (unplugged: offline USBC000:001 retains stale 3A + [PD], must NOT leak!)
    {
        let dev = materialize_device_fixture("rog_xbox_ally_x_unplugged.json");
        assert!(crate::hid_watch::find_deck_hidraw(&dev.sys, &dev.dev).is_some());

        let mut cmd = fixture_command_runner_at(&dev.fixture, &dev.sys, clock.timestamp);
        let topo = topology::collect_with(&dev.sys, &dev.proc, clock.timestamp, &mut cmd);
        assert_eq!(topo["internal"]["board"]["ram_gb"], 24);
        assert_eq!(topo["usb_c"]["supply_protocol"], "unknown");
        assert_eq!(topo["usb_c"]["peripherals"], serde_json::json!([]));
        assert_eq!(topo["usb_c"]["is_reverse_power"], false);
        assert_eq!(topo["usb_c"]["is_direct_charger"], false);

        let mut telem = Telemetry::new(&dev.sys);
        let sample = telem.read(clock);
        assert_eq!(sample["supply"], "battery");
        assert_eq!(sample["cores_w"].as_array().unwrap().len(), 8);

        let mut pinfo = PowerInfo::default();
        let info = pinfo.read(&mut telem, clock, true, &mut cmd).unwrap();
        assert!(info["adapter"]["protocol"].is_null());
        assert!(info["adapter"]["current_a"].is_null());
        assert_eq!(info["battery"]["series_cells"], 4);

        let gamepads = gamepad_tester::discover_gamepads(&dev.sys, &dev.dev);
        assert_eq!(gamepads.len(), 1);
        assert_eq!(gamepads[0].id, "deck:hidraw7");
        assert_eq!(gamepads[0].pid, "12fd");
        assert_eq!(gamepads[0].handheld_model.as_deref(), Some("rog_xbox_ally_x"));
        assert_eq!(gamepads[0].capabilities.rear_button_count, 2);
        assert!(gamepads[0].capabilities.back_buttons);
        assert!(gamepads[0].capabilities.qam_button);
        assert!(gamepads[0].capabilities.gyro);

        fs::remove_file(dev.dev.join("hidraw7")).unwrap();
        let fallback_pads = gamepad_tester::discover_gamepads(&dev.sys, &dev.dev);
        assert_eq!(fallback_pads.len(), 1);
        assert_eq!(fallback_pads[0].id, "evdev:event13");
        assert_eq!(
            fallback_pads[0].handheld_model.as_deref(),
            Some("rog_xbox_ally_x")
        );
        assert_eq!(fallback_pads[0].capabilities.rear_button_count, 0);
        assert!(!fallback_pads[0].capabilities.back_buttons);
        assert!(!fallback_pads[0].capabilities.qam_button);
        assert!(fallback_pads[0].capabilities.gyro);
    }

    // 3. Cross-device InputPlumber PIDs & standard sysfs charge_control_end_threshold across MSI, Lenovo, ZOTAC
    for (fixture_file, expected_pid, expected_paddles, expected_dual_tp, expected_series, expected_limit) in [
        ("msi_claw_a1m.json", "12fa", 2u8, false, 4u8, Some(80u64)),
        ("legion_go_83e1.json", "12fe", 4, false, 2, None),
        ("legion_go_s_83n6.json", "12ff", 2, false, 3, None),
        ("zotac_zone_g1a1w.json", "12fc", 2, true, 3, None),
    ] {
        let dev = materialize_device_fixture(fixture_file);
        let mut cmd = fixture_command_runner_at(&dev.fixture, &dev.sys, clock.timestamp);
        let topo = topology::collect_with(&dev.sys, &dev.proc, clock.timestamp, &mut cmd);
        assert_eq!(
            topo["internal"]["charge_limit_pct"].as_u64(),
            expected_limit,
            "charge_limit_pct mismatch on {fixture_file}"
        );
        let pads = gamepad_tester::discover_gamepads(&dev.sys, &dev.dev);
        assert_eq!(pads.len(), 1, "expected 1 internal pad on {fixture_file}");
        assert_eq!(pads[0].pid, expected_pid, "PID mismatch on {fixture_file}");
        assert_eq!(pads[0].capabilities.rear_button_count, expected_paddles);
        assert_eq!(pads[0].capabilities.dual_trackpads, expected_dual_tp);

        let mut telem = Telemetry::new(&dev.sys);
        let mut pinfo = PowerInfo::default();
        let info = pinfo.read(&mut telem, clock, true, &mut cmd).unwrap();
        assert_eq!(
            info["battery"]["series_cells"], expected_series,
            "series_cells on {fixture_file}"
        );
        assert_eq!(
            info["battery"]["charge_limit_supported"],
            expected_limit.is_some(),
            "charge_limit_supported on {fixture_file}"
        );
        assert_eq!(info["battery"]["sailing_supported"], false);
    }
}

fn shift_all_hwmon_indices(sys: &Path, offset: usize) {
    let hwmon_root = sys.join("class/hwmon");
    let mut pairs: Vec<(usize, PathBuf)> = util::children(&hwmon_root)
        .into_iter()
        .filter_map(|p| {
            let idx = p
                .file_name()?
                .to_str()?
                .strip_prefix("hwmon")?
                .parse::<usize>()
                .ok()?;
            Some((idx, p))
        })
        .collect();
    // Rename highest index first so hwmon3 -> hwmon4 never collides with an existing hwmon4
    pairs.sort_by(|a, b| b.0.cmp(&a.0));
    for (idx, old_path) in pairs {
        let new_path = hwmon_root.join(format!("hwmon{}", idx + offset));
        fs::rename(old_path, new_path).unwrap();
    }
}

fn make_evdev_key_syn_frames(code: u16, value: i32) -> [u8; 48] {
    let mut out = [0u8; 48];
    // Event 0: EV_KEY (0x01)
    out[16..18].copy_from_slice(&1u16.to_le_bytes());
    out[18..20].copy_from_slice(&code.to_le_bytes());
    out[20..24].copy_from_slice(&value.to_le_bytes());
    // Event 1: EV_SYN (0x00), SYN_REPORT (0x00), 0
    out
}

fn make_deck_hid_input_frame(buttons_lo: u32) -> [u8; 64] {
    let mut frame = [0u8; 64];
    frame[0] = 0x01;
    frame[1] = 0x00;
    frame[2] = 0x09;
    frame[8..12].copy_from_slice(&buttons_lo.to_le_bytes());
    frame
}

#[test]
fn same_instance_hot_plug_unplug_transition_leaves_zero_stale_state() {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    // Auto-discover ALL paired *_plugged.json and *_unplugged.json fixtures
    let mut pairs: Vec<(&str, &str, &str, &str)> = Vec::new();
    for &(plugged_name, plugged_raw) in EMBEDDED_DEVICE_FIXTURES {
        if let Some(prefix) = plugged_name.strip_suffix("_plugged.json") {
            let unplugged_target = format!("{prefix}_unplugged.json");
            if let Some(&(unplugged_name, unplugged_raw)) = EMBEDDED_DEVICE_FIXTURES
                .iter()
                .find(|&&(n, _)| n == unplugged_target)
            {
                pairs.push((prefix, plugged_name, plugged_raw, unplugged_raw));
                let _ = unplugged_name;
            }
        }
    }
    assert!(
        !pairs.is_empty(),
        "Expected at least 1 paired *_plugged.json / *_unplugged.json device fixture"
    );

    let mkfifo_at = |path: &Path| {
        if path.exists() {
            let _ = fs::remove_file(path);
        }
        let c_path = CString::new(path.as_os_str().as_bytes()).unwrap();
        let rc = unsafe { libc::mkfifo(c_path.as_ptr(), 0o600) };
        assert_eq!(rc, 0, "mkfifo failed for {}", path.display());
    };

    for (prefix, _plugged_name, plugged_raw, unplugged_raw) in pairs {
        let unplugged_val: Value = serde_json::from_str(unplugged_raw).unwrap();
        let plugged_val: Value = serde_json::from_str(plugged_raw).unwrap();

        let dev = materialize_device_fixture_from_json(&format!("{prefix}_transition"), plugged_raw);
        let mut telem = Telemetry::new(&dev.sys);
        let mut pinfo = PowerInfo::default();
        let hid_watch = crate::hid_watch::HidWatchService::new(dev.sys.clone(), dev.dev.clone());
        let hid_events: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let emit_cb = {
            let sink = hid_events.clone();
            Arc::new(move |ev: Value| {
                sink.lock().unwrap().push(ev);
            })
        };

        // Replace initial gamepad node (Deck hidraw OR evdev eventN) with a real POSIX FIFO so HidWatchService polls live frames
        let initial_hid = crate::hid_watch::find_deck_hidraw(&dev.sys, &dev.dev);
        let initial_evdev = if initial_hid.is_none() {
            crate::hid_watch::find_evdev_gamepad(&dev.sys, &dev.dev)
        } else {
            None
        };
        let mut fifo_writer_1 = None;
        if let Some(ref hid_path) = initial_hid {
            mkfifo_at(hid_path);
            let holder = fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(hid_path)
                .unwrap();
            fifo_writer_1 = Some(holder);
        } else if let Some(ref ev_path) = initial_evdev {
            mkfifo_at(ev_path);
            let holder = fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(ev_path)
                .unwrap();
            fifo_writer_1 = Some(holder);
        }
        let watch_st1 = hid_watch.set_enabled(true, Some(false), emit_cb.clone());
        if initial_hid.is_some() {
            assert_eq!(watch_st1["enabled"], true);
            if let Some(ref mut w) = fifo_writer_1 {
                use std::io::Write;
                w.write_all(&make_deck_hid_input_frame(0x0000_0080)).unwrap();
                std::thread::sleep(Duration::from_millis(45));
                w.write_all(&make_deck_hid_input_frame(0)).unwrap();
                std::thread::sleep(Duration::from_millis(45));
            }
            assert!(
                !hid_events.lock().unwrap().is_empty(),
                "HidWatchService must emit live report on initial hidraw node for {prefix}"
            );
        } else if initial_evdev.is_some() {
            assert_eq!(watch_st1["enabled"], true);
            if let Some(ref mut w) = fifo_writer_1 {
                use std::io::Write;
                w.write_all(&make_evdev_key_syn_frames(0x130, 1)).unwrap(); // BTN_SOUTH
                std::thread::sleep(Duration::from_millis(45));
            }
            assert!(
                !hid_events.lock().unwrap().is_empty(),
                "HidWatchService must emit live report on initial evdev node for {prefix}"
            );
        }

        let expected_phys_cores = plugged_val["platform"]["physical_cores"]
            .as_u64()
            .unwrap_or(8) as usize;
        let assert_matches_fresh_hardware =
            |sys_dir: &Path, fx: &Value, clk: ClockReading, live_tel: &mut Telemetry, live_info: &Value, phase: &str| {
                let mut ref_tel = Telemetry::new(sys_dir);
                let _ = ref_tel.read(clk);
                let mut ref_pinfo = PowerInfo::default();
                let mut ref_cmd = fixture_command_runner_at(fx, sys_dir, clk.timestamp);
                let ref_info = ref_pinfo.read(&mut ref_tel, clk, true, &mut ref_cmd).unwrap();
                assert_eq!(
                    live_tel.thermal.selected_sources(),
                    ref_tel.thermal.selected_sources(),
                    "{phase} ({prefix}): thermal sensor chip/attr sources drifted from fresh discovery"
                );
                assert_eq!(
                    live_info["thermals"], ref_info["thermals"],
                    "{phase} ({prefix}): thermal readings (fan_rpm, chip_c, wireless_c, ssd_c) drifted from fresh discovery"
                );
                assert_eq!(
                    live_tel.thermal.temperatures(),
                    ref_tel.thermal.temperatures(),
                    "{phase} ({prefix}): raw millidegree slots drifted from fresh discovery"
                );
                let sampled_mc = live_tel.thermal.sample_temperatures(clk.monotonic, true);
                assert_eq!(
                    sampled_mc,
                    ref_tel.thermal.temperatures(),
                    "{phase} ({prefix}): recorder sample_temperatures(high_freq=true) drifted from fresh hardware after transition"
                );
            };

        // Phase 1: 3 consecutive plugged ticks (monotonic 100..102s) on the SAME Telemetry + PowerInfo + HidWatchService
        for step in 0..3u32 {
            let t = 1_798_220_000.0 + f64::from(step);
            let clk = ClockReading {
                timestamp: t,
                monotonic: 100.0 + f64::from(step),
                boottime: 100.0 + f64::from(step),
            };
            let sample = telem.read(clk);
            assert_eq!(sample["supply"], "external", "Phase 1 supply on {prefix}");
            assert_eq!(sample["cores_w"].as_array().unwrap().len(), expected_phys_cores);
            let mut cmd = fixture_command_runner_at(&plugged_val, &dev.sys, t);
            let info = pinfo.read(&mut telem, clk, step > 0, &mut cmd).unwrap();
            assert_eq!(info["adapter"]["protocol"], "PD");
            if prefix == "rog_xbox_ally_x" {
                assert_eq!(info["adapter"]["current_a"], 3.0);
                assert_eq!(info["thermals"]["fan_rpm"], 3800);
                assert_eq!(info["thermals"]["chip_c"], 43.0);
                assert_eq!(info["thermals"]["wireless_c"], 48.0);
                assert_eq!(info["thermals"]["ssd_c"], 41.85);
            }
            assert_matches_fresh_hardware(&dev.sys, &plugged_val, clk, &mut telem, &info, "Phase 1 plugged");
            assert_eq!(info["estimate"]["status"], "available");
            let topo = topology::collect_with(&dev.sys, &dev.proc, t, &mut cmd);
            assert_eq!(topo["usb_c"]["is_direct_charger"], true);
            assert_eq!(topo["usb_c"]["is_reverse_power"], false);
        }

        // Phase 2: Short-interval (<30s cache window: +5s monotonic = 107..108s, while next_discovery = 130s!) unplug!
        // ZERO manual telem.reset_state() or telem.discover() calls!
        if initial_hid.is_some() {
            let stopped = hid_watch.set_enabled(false, None, emit_cb.clone());
            assert_eq!(stopped["enabled"], false);
        }
        drop(fifo_writer_1);
        std::thread::sleep(Duration::from_millis(60));
        populate_virtual_roots(&dev.sys, &dev.proc, &dev.dev, &unplugged_val);

        for step in 0..2u32 {
            let t = 1_798_220_007.0 + f64::from(step);
            let clk = ClockReading {
                timestamp: t,
                monotonic: 107.0 + f64::from(step), // +5s inside 30s Telemetry discovery cache!
                boottime: 107.0 + f64::from(step),
            };
            let sample = telem.read(clk);
            assert_eq!(
                sample["supply"], "battery",
                "Short-interval (<30s cache window) unplug failed to switch supply to battery on {prefix}"
            );
            assert_eq!(sample["cores_w"].as_array().unwrap().len(), expected_phys_cores);
            let mut cmd = fixture_command_runner_at(&unplugged_val, &dev.sys, t);
            let info = pinfo.read(&mut telem, clk, step > 0, &mut cmd).unwrap();
            assert!(
                info["adapter"]["protocol"].is_null(),
                "stale PD protocol leaked inside <30s cache window on {prefix}"
            );
            assert!(
                info["adapter"]["current_a"].is_null(),
                "stale PD current leaked inside <30s cache window on {prefix}"
            );
            if prefix == "rog_xbox_ally_x" {
                assert_eq!(info["thermals"]["fan_rpm"], 3800, "108s unplug fan_rpm must not drop to null");
                assert_eq!(info["thermals"]["chip_c"], 42.0, "108s unplug chip_c must not swap with wireless");
                assert_eq!(info["thermals"]["wireless_c"], 48.0, "108s unplug wireless_c must not swap with chip");
                assert_eq!(info["thermals"]["ssd_c"], 42.85);
            }
            assert_matches_fresh_hardware(&dev.sys, &unplugged_val, clk, &mut telem, &info, "Phase 2 <30s unplug");
            assert_eq!(info["estimate"]["status"], "discharging");
            let topo = topology::collect_with(&dev.sys, &dev.proc, t, &mut cmd);
            assert_eq!(topo["usb_c"]["is_direct_charger"], false);
            assert_eq!(topo["usb_c"]["is_reverse_power"], false);
        }

        // Phase 3: Genuine S3/S0ix suspend/resume (wallclock & boottime jump +3602s while monotonic advances only +2s: 108 -> 110s!),
        // PLUS kernel hwmon index drift (e.g. hwmon3 -> hwmon4) AND hidraw7 -> hidraw19 re-enumeration on the SAME HidWatchService!
        // ZERO manual telem.reset_state() or telem.discover() calls — verified directly on the FIRST resume frame at 110s!
        let had_hwmon3 = dev.sys.join("class/hwmon/hwmon3").exists();
        shift_all_hwmon_indices(&dev.sys, 1);
        if had_hwmon3 {
            assert!(
                dev.sys.join("class/hwmon/hwmon4").exists() && !dev.sys.join("class/hwmon/hwmon0").exists(),
                "hwmon3 must concretely drift to hwmon4 on {prefix}"
            );
        }
        let pre_suspend_clk = ClockReading {
            timestamp: 1_798_220_008.0,
            monotonic: 108.0,
            boottime: 108.0,
        };
        let mut fifo_writer_2 = None;
        let mut reenumerated_hidraw19 = false;
        let mut reenumerated_event19 = false;
        if dev.sys.join("class/hidraw/hidraw7").exists() {
            let _ = fs::remove_file(dev.dev.join("hidraw7"));
            fs::rename(
                dev.sys.join("class/hidraw/hidraw7"),
                dev.sys.join("class/hidraw/hidraw19"),
            )
            .unwrap();
            let new_hid = dev.dev.join("hidraw19");
            mkfifo_at(&new_hid);
            let holder = fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(&new_hid)
                .unwrap();
            fifo_writer_2 = Some(holder);
            reenumerated_hidraw19 = true;
        } else if let Some(old_ev_path) = crate::hid_watch::find_evdev_gamepad(&dev.sys, &dev.dev) {
            let old_name = old_ev_path.file_name().unwrap().to_string_lossy().to_string();
            let _ = fs::remove_file(&old_ev_path);
            fs::rename(
                dev.sys.join("class/input").join(&old_name),
                dev.sys.join("class/input/event19"),
            )
            .unwrap();
            let new_ev = dev.dev.join("input/event19");
            mkfifo_at(&new_ev);
            let holder = fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(&new_ev)
                .unwrap();
            fifo_writer_2 = Some(holder);
            reenumerated_event19 = true;
        }

        hid_events.lock().unwrap().clear();
        let watch_st2 = hid_watch.set_enabled(true, Some(false), emit_cb.clone());
        if reenumerated_hidraw19 {
            assert_eq!(watch_st2["enabled"], true);
            if let Some(ref mut w) = fifo_writer_2 {
                use std::io::Write;
                w.write_all(&make_deck_hid_input_frame(0x0000_0020)).unwrap();
                std::thread::sleep(Duration::from_millis(50));
            }
            assert!(
                !hid_events.lock().unwrap().is_empty(),
                "Same HidWatchService instance must rebind to re-enumerated hidraw19 after suspend/resume"
            );
        } else if reenumerated_event19 {
            assert_eq!(watch_st2["enabled"], true);
            if let Some(ref mut w) = fifo_writer_2 {
                use std::io::Write;
                w.write_all(&make_evdev_key_syn_frames(0x131, 1)).unwrap();
                std::thread::sleep(Duration::from_millis(50));
            }
            assert!(
                !hid_events.lock().unwrap().is_empty(),
                "Same HidWatchService instance must automatically reap EOF evdev worker and rebind to event19"
            );
        }

        for step in 0..2u32 {
            let t = 1_798_223_610.0 + f64::from(step);
            let clk = ClockReading {
                timestamp: t,
                monotonic: 110.0 + f64::from(step),  // monotonic +2s while CPU was suspended (< 130s cache window!)
                boottime: 3_710.0 + f64::from(step), // boottime +3602s across S3/S0ix suspend!
            };
            if step == 0 {
                assert_eq!(
                    crate::model::discontinuity(pre_suspend_clk, clk, 1.0),
                    Some("suspend"),
                    "boottime delta >> monotonic delta must classify as suspend discontinuity"
                );
            }
            let sample = telem.read(clk);
            assert_eq!(sample["supply"], "battery");
            assert_eq!(sample["cores_w"].as_array().unwrap().len(), expected_phys_cores);
            let mut cmd = fixture_command_runner_at(&unplugged_val, &dev.sys, t);
            let info = pinfo.read(&mut telem, clk, step > 0, &mut cmd).unwrap();
            if prefix == "rog_xbox_ally_x" {
                assert_eq!(info["thermals"]["fan_rpm"], 3800, "110s first resume frame fan_rpm must match shifted hwmon8");
                assert_eq!(info["thermals"]["chip_c"], 42.0, "110s first resume frame chip_c must match shifted hwmon11");
                assert_eq!(info["thermals"]["wireless_c"], 48.0, "110s first resume frame wireless_c must match shifted hwmon12");
                assert_eq!(info["thermals"]["ssd_c"], 42.85, "110s first resume frame ssd_c must match shifted hwmon5");
            }
            assert_matches_fresh_hardware(&dev.sys, &unplugged_val, clk, &mut telem, &info, "Phase 3 first resume frame (110s)");
            let pads = gamepad_tester::discover_gamepads(&dev.sys, &dev.dev);
            assert_eq!(pads.len(), 1);
            if reenumerated_hidraw19 {
                assert_eq!(pads[0].id, "deck:hidraw19");
            } else if reenumerated_event19 {
                assert_eq!(pads[0].id, "evdev:event19");
            }
        }

        // Phase 4: Short-interval (<30s cache window: +4s monotonic = 115s < 140s, ZERO manual telem.discover!)
        // hot-plug back to external power on the SAME Telemetry + PowerInfo instances!
        drop(fifo_writer_2);
        hid_watch.close();
        populate_virtual_roots(&dev.sys, &dev.proc, &dev.dev, &plugged_val);
        for step in 0..2u32 {
            let t = 1_798_223_615.0 + f64::from(step);
            let clk = ClockReading {
                timestamp: t,
                monotonic: 115.0 + f64::from(step),
                boottime: 3_715.0 + f64::from(step),
            };
            let sample = telem.read(clk);
            assert_eq!(sample["supply"], "external", "Short-interval (<30s) hot-plug failed on {prefix}");
            assert_eq!(sample["cores_w"].as_array().unwrap().len(), expected_phys_cores);
            let mut cmd = fixture_command_runner_at(&plugged_val, &dev.sys, t);
            let info = pinfo.read(&mut telem, clk, step > 0, &mut cmd).unwrap();
            assert_eq!(info["adapter"]["protocol"], "PD");
            if prefix == "rog_xbox_ally_x" {
                assert_eq!(info["adapter"]["current_a"], 3.0);
                assert_eq!(info["thermals"]["fan_rpm"], 3800);
                assert_eq!(info["thermals"]["chip_c"], 43.0);
                assert_eq!(info["thermals"]["wireless_c"], 48.0);
                assert_eq!(info["thermals"]["ssd_c"], 41.85, "115s re-plug ssd_c must be 41.85C nvme, never 46.875C k10temp");
            }
            assert_matches_fresh_hardware(&dev.sys, &plugged_val, clk, &mut telem, &info, "Phase 4 <30s re-plug");
            assert_eq!(info["estimate"]["status"], "available");
            let topo = topology::collect_with(&dev.sys, &dev.proc, t, &mut cmd);
            assert_eq!(topo["usb_c"]["is_direct_charger"], true);
        }
    }
}

#[test]
fn exports_all_replayed_device_snapshots_for_cross_stack_verification() {
    assert!(
        EMBEDDED_DEVICE_FIXTURES.len() >= 9,
        "build.rs must embed all tests/fixtures/devices/*.json fixtures"
    );
    let clock = ClockReading {
        timestamp: 1_798_225_000.0,
        monotonic: 300.0,
        boottime: 300.0,
    };

    let mut export_dirs: Vec<PathBuf> = Vec::new();
    let bwrap_artifacts = PathBuf::from("/artifacts");
    if bwrap_artifacts.is_dir() {
        let dir = bwrap_artifacts.join("replayed-devices");
        if fs::create_dir_all(&dir).is_ok() {
            export_dirs.push(dir);
        }
    }
    if let Ok(custom_dir) = std::env::var("PT_REPLAY_EXPORT_DIR")
        && !custom_dir.trim().is_empty()
    {
        let dir = PathBuf::from(custom_dir);
        fs::create_dir_all(&dir).unwrap();
        export_dirs.push(dir);
    }

    for &(file_name, raw_json) in EMBEDDED_DEVICE_FIXTURES {
        let dev = materialize_device_fixture_from_json(file_name, raw_json);
        let spec = device_registry::resolve_device_spec(&dev.sys);
        let mut cmd = fixture_command_runner_at(&dev.fixture, &dev.sys, clock.timestamp);
        let topo = topology::collect_with(&dev.sys, &dev.proc, clock.timestamp, &mut cmd);

        let ec = ECInput::new(&dev.sys);
        let mut telem = Telemetry::new(&dev.sys);
        let (sample, flow) = power_flow::read_flow(&mut telem, &ec, clock);
        let mut pinfo = PowerInfo::default();
        let mut power_info = pinfo.read(&mut telem, clock, true, &mut cmd).unwrap();
        let mut chg = crate::charging::ChargeHistory::new(1.0);
        let _ = chg.observe(&sample);
        power_info["last_charge"] = chg.status(clock.timestamp, util::text(&power_info["battery"]["state"]), true);
        let gamepads = gamepad_tester::discover_gamepads(&dev.sys, &dev.dev);

        // Universal cross-device invariant audit across EVERY embedded fixture
        if let Some(expected_supply) = dev.fixture["expected_supply"].as_str() {
            assert_eq!(
                sample["supply"].as_str(),
                Some(expected_supply),
                "supply mismatch on {file_name}"
            );
            if expected_supply == "battery" {
                assert_eq!(
                    topo["usb_c"]["is_direct_charger"], false,
                    "battery fixture {file_name} cannot claim direct charger"
                );
                assert!(
                    power_info["adapter"]["protocol"].is_null(),
                    "battery fixture {file_name} leaked stale adapter protocol"
                );
            }
        }
        if let Some(phys_cores) = dev.fixture["platform"]["physical_cores"].as_u64()
            && let Some(cores_arr) = sample["cores_w"].as_array()
            && !cores_arr.is_empty()
        {
            assert_eq!(
                cores_arr.len(),
                phys_cores as usize,
                "cores_w length must match physical_cores on {file_name}"
            );
        }

        let slug = file_name.trim_end_matches(".json");
        let bundle = json!({
            "fixture_file": file_name,
            "slug": slug,
            "expected_supply": dev.fixture["expected_supply"],
            "platform": dev.fixture["platform"],
            "spec_id": format!("{:?}", spec.id),
            "canonical_board_model": spec.canonical_board_model,
            "is_slotless": spec.is_slotless,
            "supports_sailing": spec.supports_deck_sailing(),
            "supports_deck_fan": spec.supports_deck_fan_control(),
            "snapshot": {
                "timestamp": clock.timestamp,
                "sample": sample,
                "power_flow": flow,
            },
            "power_info": power_info,
            "topology": topo,
            "gamepads": gamepads.iter().map(gamepad_tester::GamepadDevice::to_json).collect::<Vec<_>>(),
        });
        let serialized = serde_json::to_string_pretty(&bundle).unwrap() + "\n";
        for dir in &export_dirs {
            fs::write(dir.join(format!("{slug}.replayed.json")), &serialized).unwrap();
        }
    }
}


#[test]
fn synthesize_v3_offsets_lossless_evdev_cpu_topology_usb_fallback_and_path_whitelist() {
    // 1. S1-1: Hard-assert synthesize_v3_metrics_from_decoded writes 120=APU, 124=GPU, 132=CPU (never swapped!)
    let summary = "apu_w=21.350 cpu_w=6.420 gpu_w=11.875 soc_w=null active_cores=6 v3_nonzero_mask=0x9c44 v3_observed_nonzero_mask=0xdc54 cores_w=[0.810,0.750,0.790,0.920,0.950,0.880]";
    let raw_bytes = synthesize_v3_metrics_from_decoded(summary).expect("synthesize v3 bytes");
    let decoded = crate::metrics::decode_gpu_metrics(&raw_bytes).expect("decode synthesized v3");
    assert_eq!(decoded.apu_w, Some(21.350));
    assert_eq!(decoded.gpu_w, Some(11.875), "offset 124 must decode as gpu_w");
    assert_eq!(decoded.cpu_w, Some(6.420), "offset 132 must decode as cpu_w");
    assert_eq!(decoded.soc_w, None);
    assert_eq!(decoded.cores_w.len(), 6);
    assert_eq!(decoded.cores_w[0], Some(0.810));
    assert_eq!(decoded.cores_w[5], Some(0.880));

    // 2. S1-2: Lossless materialization of non-contiguous cpu_core_ids, raw hex evdev capabilities,
    // AND USB topology + `removable` reconstruction when `sysfs_tree` is truncated and lacks `bus/usb/devices/*`!
    let custom_fixture = json!({
        "expected_supply": "battery",
        "platform": {
            "arch": "x86_64",
            "dmi": {
                "sys_vendor": "ASUSTeK COMPUTER INC.",
                "board_name": "RC73XA",
                "product_name": "ROG Xbox Ally X RC73XA"
            },
            "cpu_model": "AMD Ryzen AI Z2 Extreme",
            "cpu_cores": 4,
            "physical_cores": 2,
            "cpu_core_ids": [[0, 0], [1, 4], [2, 0], [3, 4]]
        },
        "device_capabilities": {
            "usb_devices": [
                {
                    "node": "1-3",
                    "busnum": 1,
                    "pci_controller": "0000:c4:00.3",
                    "vid": "0b05",
                    "pid": "1b4c",
                    "device_class": "00",
                    "removable": "fixed",
                    "is_internal_fixed": true,
                    "product": "ASUS Embedded Controller"
                },
                {
                    "node": "1-2",
                    "busnum": 1,
                    "pci_controller": "0000:c4:00.3",
                    "vid": "0bda",
                    "pid": "8153",
                    "device_class": "00",
                    "removable": "removable",
                    "is_internal_fixed": false,
                    "product": "USB Gigabit LAN"
                }
            ],
            "input_and_imu": {
                "evdev": [
                    {
                        "node": "event13",
                        "name": "ASUS ROG Xbox Ally Controller",
                        "bustype": "0003",
                        "vid": "0b05",
                        "pid": "1b4c",
                        "has_abs": true,
                        "has_ff": true,
                        "capabilities": {
                            "ev": "20001b",
                            "key": "7fdb000000000000 0 0 0 0",
                            "abs": "3003f",
                            "ff": "107030000 0"
                        }
                    }
                ]
            }
        },
        "sysfs_tree": {
            "class/power_supply/BAT0/type": "Battery",
            "class/power_supply/BAT0/status": "Discharging",
            "class/power_supply/BAT0/capacity": "78",
            "class/power_supply/BAT0/voltage_now": "15600000",
            "class/power_supply/BAT0/power_now": "12400000",
            "class/power_supply/AC0/type": "Mains",
            "class/power_supply/AC0/online": "0",
            "class/drm/card0/device/vendor": "0x1002",
            "class/drm/card0/device/gpu_metrics.decoded": summary
        }
    });
    let dev = materialize_device_fixture_from_json("lossless_caps_and_usb_fallback", &custom_fixture.to_string());

    // Verify exact cpu_core_ids materialization (core_id 0 and 4 -> 2 distinct physical cores)
    assert_eq!(
        fs::read_to_string(dev.sys.join("devices/system/cpu/cpu1/topology/core_id")).unwrap().trim(),
        "4"
    );
    assert_eq!(
        crate::telemetry::count_physical_cpu_cores(&dev.sys, Some(&dev.proc)),
        Some(2)
    );

    // Verify exact raw hex evdev capabilities materialization
    let cap_dir = dev.sys.join("class/input/event13/device/capabilities");
    assert_eq!(fs::read_to_string(cap_dir.join("ev")).unwrap().trim(), "20001b");
    assert_eq!(fs::read_to_string(cap_dir.join("key")).unwrap().trim(), "7fdb000000000000 0 0 0 0");
    assert_eq!(fs::read_to_string(cap_dir.join("abs")).unwrap().trim(), "3003f");
    assert_eq!(fs::read_to_string(cap_dir.join("ff")).unwrap().trim(), "107030000 0");

    // Verify fallback USB reconstruction when sysfs_tree lacked bus/usb/devices/*
    let usb_bus = dev.sys.join("bus/usb/devices");
    assert!(dev.sys.join("bus/pci/devices/0000:c4:00.3/usb1").is_dir());
    assert_eq!(fs::read_to_string(usb_bus.join("1-3/removable")).unwrap().trim(), "fixed");
    assert_eq!(fs::read_to_string(usb_bus.join("1-2/removable")).unwrap().trim(), "removable");
    assert!(crate::topology::is_internal_fixed_usb_node(&usb_bus, "1-3"));
    assert!(!crate::topology::is_internal_fixed_usb_node(&usb_bus, "1-2"));

    // Verify synthesized gpu_metrics from .decoded preserves exact gpu_w & cpu_w through live Telemetry
    let mut telem = Telemetry::new(&dev.sys);
    let sample = telem.read(ClockReading { timestamp: 1000.0, monotonic: 10.0, boottime: 10.0 });
    assert_eq!(sample["apu_w"], 21.35);
    assert_eq!(sample["gpu_w"], 11.875);
    assert_eq!(sample["cpu_w"], 6.42);

    // 3. P1-5: Top-level `gpu_metrics.raw_b64` MUST take byte-for-byte precedence over `.decoded` synthesis
    // (preserving bytes 128..132 verbatim instead of overwriting with synthesized 0xFFFF_FFFF)!
    let mut authoritative_raw = synthesize_v3_metrics_from_decoded(summary).unwrap();
    authoritative_raw[128..132].copy_from_slice(&[0x11, 0x22, 0x33, 0x44]);
    let auth_b64 = STANDARD.encode(&authoritative_raw);
    let prio_fixture = json!({
        "expected_supply": "battery",
        "gpu_metrics": {
            "raw_b64": auth_b64,
            "raw_source": "captured_sysfs"
        },
        "platform": { "arch": "x86_64", "dmi": { "board_name": "RC73XA" } },
        "sysfs_tree": {
            "class/drm/card0/device/vendor": "0x1002",
            "class/drm/card0/device/gpu_metrics.decoded": summary
        }
    });
    let prio_dev = materialize_device_fixture_from_json("raw_b64_precedence", &prio_fixture.to_string());
    let materialized_raw = fs::read(prio_dev.sys.join("class/drm/card0/device/gpu_metrics")).unwrap();
    assert_eq!(
        materialized_raw, authoritative_raw,
        "Top-level gpu_metrics.raw_b64 must materialize byte-for-byte identically without lossy synthesis overwrite"
    );

    // 4. P1-10: UPower without energy/charge/power/cycle attributes MUST NOT fabricate 1800s, 100%, or 0 cycles!
    let sparse_upower_fx = json!({
        "expected_supply": "external",
        "platform": { "arch": "x86_64", "dmi": { "board_name": "RC73XA" } },
        "dbus_probes": {
            "upower": {
                "available": true,
                "devices": ["battery_BAT0", "line_power_AC0"]
            }
        },
        "sysfs_tree": {
            "class/power_supply/AC0/type": "Mains",
            "class/power_supply/AC0/online": "1",
            "class/power_supply/BAT0/type": "Battery",
            "class/power_supply/BAT0/status": "Charging",
            "class/power_supply/BAT0/capacity": "50"
        }
    });
    let sparse_dev = materialize_device_fixture_from_json("sparse_upower_no_fake", &sparse_upower_fx.to_string());
    let sparse_clk = ClockReading { timestamp: 2000.0, monotonic: 20.0, boottime: 20.0 };
    let mut sparse_tel = Telemetry::new(&sparse_dev.sys);
    let mut sparse_pinfo = PowerInfo::default();
    let mut sparse_cmd = fixture_command_runner_at(&sparse_dev.fixture, &sparse_dev.sys, sparse_clk.timestamp);
    let raw_props = sparse_cmd(&[
        "get-property".into(),
        "org.freedesktop.UPower".into(),
        "/org/freedesktop/UPower/devices/battery_BAT0".into(),
        "org.freedesktop.UPower.Device".into(),
        "TimeToFull".into(),
        "Capacity".into(),
        "ChargeCycles".into(),
    ])
    .unwrap();
    assert_eq!(raw_props, "x 0\nd 0.0000\ni -1");
    let sparse_info = sparse_pinfo.read(&mut sparse_tel, sparse_clk, true, &mut sparse_cmd).unwrap();
    assert_eq!(sparse_info["estimate"]["status"], "unknown", "missing charge metrics must not fabricate available estimate");
    assert!(sparse_info["estimate"]["seconds"].is_null());
    assert!(sparse_info["battery"]["system_capacity_percent"].is_null(), "missing energy_full/design must not fabricate 100% capacity");
    assert!(sparse_info["battery"]["cycle_count"].is_null(), "missing cycle_count must not fabricate 0 cycles");

    // 5. S2-4 + P0-2: Path & UPower token whitelist rejects traversal (including battery_../BAT0 and battery_..),
    // absolute paths, and non-whitelisted battery_paths roots before touching filesystem!
    assert!(validate_relative_fixture_path("../etc/passwd", &ALLOWED_SYSFS_PREFIXES).is_err());
    assert!(validate_relative_fixture_path("class/hwmon/../../escape", &ALLOWED_SYSFS_PREFIXES).is_err());
    assert!(validate_relative_fixture_path("/sys/class/hwmon/hwmon0/name", &ALLOWED_SYSFS_PREFIXES).is_err());
    assert!(validate_relative_fixture_path("etc/shadow", &ALLOWED_SYSFS_PREFIXES).is_err());
    assert!(validate_relative_fixture_path("etc/example", &ALLOWED_BATTERY_DEVICE_PREFIXES).is_err());
    assert!(validate_relative_fixture_path("LNXSYSTM:00/LNXSYBUS:00/PNP0C0A:00", &ALLOWED_BATTERY_DEVICE_PREFIXES).is_ok());
    assert!(validate_relative_fixture_path("class/hwmon/hwmon0/name", &ALLOWED_SYSFS_PREFIXES).is_ok());
    assert!(validate_upower_device_token("battery_../BAT0").is_err());
    assert!(validate_upower_device_token("battery_..").is_err());
    assert!(validate_upower_device_token("line_power_../AC0").is_err());
    assert!(validate_upower_device_token("battery_BAT0").is_ok());
    assert!(validate_upower_device_token("line_power_ucsi_source_psy_USBC000o001").is_ok());

    // Verify fixture_command_runner_at blocks `battery_../BAT0` even if `sys/class/BAT0` is planted!
    fs::create_dir_all(sparse_dev.sys.join("class/BAT0")).unwrap();
    fs::write(sparse_dev.sys.join("class/BAT0/cycle_count"), "9321\n").unwrap();
    let malicious_upower_fx = json!({
        "dbus_probes": {
            "upower": {
                "available": true,
                "devices": ["battery_../BAT0"]
            }
        }
    });
    let mut mal_cmd = fixture_command_runner_at(&malicious_upower_fx, &sparse_dev.sys, 2000.0);
    assert!(
        mal_cmd(&[
            "get-property".into(),
            "org.freedesktop.UPower".into(),
            "/org/freedesktop/UPower/devices/battery_../BAT0".into(),
            "org.freedesktop.UPower.Device".into(),
            "ChargeCycles".into(),
        ])
        .is_err(),
        "battery_../BAT0 traversal must be rejected before reading sys/class/BAT0"
    );
}

#[test]
fn real_rust_diagnostics_collector_bundle_passes_python_triage_end_to_end() {
    let clock = ClockReading {
        timestamp: 1_798_230_000.0,
        monotonic: 400.0,
        boottime: 400.0,
    };
    let dev = materialize_device_fixture("rog_xbox_ally_x_plugged.json");
    let os_rel = dev._root.join("os-release");
    fs::write(
        &os_rel,
        r#"NAME="SteamOS"
PRETTY_NAME="SteamOS 3.9"
ID=steamos
VERSION_ID=3.9"#,
    )
    .unwrap();
    let runtime = dev._root.join("runtime");
    let downloads = dev._root.join("Downloads");
    fs::create_dir_all(&runtime).unwrap();

    let mut cmd = fixture_command_runner_at(&dev.fixture, &dev.sys, clock.timestamp);
    let topo = topology::collect_with(&dev.sys, &dev.proc, clock.timestamp, &mut cmd);
    let ec = ECInput::new(&dev.sys);
    let mut telem = Telemetry::new(&dev.sys);
    let (sample, flow) = power_flow::read_flow(&mut telem, &ec, clock);
    let thermal = telem.thermal.snapshot();
    let mut pinfo = PowerInfo::default();
    let power_info = pinfo.read(&mut telem, clock, true, &mut cmd).unwrap();
    let pads = gamepad_tester::discover_gamepads(&dev.sys, &dev.dev);
    let gamepads_json = json!({
        "devices": pads.iter().map(gamepad_tester::GamepadDevice::to_json).collect::<Vec<_>>()
    });

    let cfg = crate::engine::Config {
        runtime: runtime.clone(),
        settings: None,
        sys_root: dev.sys.clone(),
        proc_root: dev.proc.clone(),
        steam_root: dev._root.join(".steam/steam"),
        plugin_root: dev._root.clone(),
        fan_directory: dev._root.join("fan"),
        clock_file: None,
        manual: true,
        max_bytes: 256 * 1024 * 1024,
    };
    let ctx = crate::diagnostics::DiagnosticRuntimeContext {
        locale: "en".into(),
        gamepads: gamepads_json,
        power_info,
        power_flow: flow,
        hardware_topology: topo,
        db_io_stats: json!({
            "last_open_staged_copy_bytes": 0,
            "health_writes_count": 1,
        }),
        engine_errors: json!({}),
        frontend_context: Some(json!({
            "locale": "en",
            "route": "settings",
            "frontend_probe": {
                "rendered_state": {
                    "has_telemetry": true,
                    "device_variant": "rog_xbox_ally_x",
                    "core_bars_count": 8,
                    "charge_limit_supported": true,
                    "sailing_supported": false,
                    "gamepad_ids_and_models": [
                        { "id": "deck:hidraw7", "kind": "handheld_pc", "handheld_model": "rog_xbox_ally_x", "transport": "internal" }
                    ]
                }
            },
            "recent_errors": []
        })),
        ..Default::default()
    };

    // save_to_disk = false (simulating zero-disk LAN QR / cloud upload path)
    let report = crate::diagnostics::collect_report_with_options(
        &cfg,
        &os_rel,
        &downloads,
        &sample,
        &thermal,
        &json!({"total_bytes": 4096, "categories": []}),
        "recording",
        None,
        clock.timestamp,
        &ctx,
        false,
        Some("hardware"),
    )
    .expect("collect real Rust diagnostic report");
    assert!(report.saved_path.as_os_str().is_empty());
    assert!(!downloads.exists(), "save_to_disk=false must not write to ~/Downloads/");
    assert!(!runtime.join("diagnostics").exists(), "save_to_disk=false must not write to fallback runtime/diagnostics");
    assert!(report.json_bytes.len() <= 40 * 1024);

    // Export real Rust-generated diagnostic JSON if PT_DIAG_EXPORT_PATH is set (for Node/Python integration tests)
    if let Ok(export_file) = std::env::var("PT_REAL_RUST_DIAG_OUT")
        && !export_file.trim().is_empty()
    {
        if let Some(parent) = Path::new(&export_file).parent() {
            let _ = fs::create_dir_all(parent);
        }
        fs::write(&export_file, &report.json_bytes).unwrap();
    }

    // Also run scripts/triage-diag.py directly against the real Rust collector output when visible in repo!
    let triage_script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/triage-diag.py");
    if triage_script.is_file() {
        let bundle_path = dev._root.join("real-rust-diag.json");
        fs::write(&bundle_path, &report.json_bytes).unwrap();
        let out = crate::system::command(
            &[
                "python3".into(),
                triage_script.display().to_string(),
                bundle_path.display().to_string(),
                "--json".into(),
            ],
            std::time::Duration::from_secs(10),
            true,
            65536,
        )
        .expect("triage-diag.py must exit 0 on clean real Rust diagnostic report");
        let audit: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(audit["clean"], true, "triage findings: {}", audit["findings"]);
        assert_eq!(audit["errors_count"], 0);
    }
}


#[test]
fn galileo_refresh_false_pd_drift_upower_native_path_and_gpu_raw_source_budget_roundtrip() {
    use std::time::Duration;
    // 1. P1-1 exact reproduction: Steam Deck Galileo (15.0 V * 3.0 A = 45.0 W) -> move steamdeck_hwmon hwmon0 -> hwmon4,
    // occupy hwmon0 with imposter chip (0.9 V * 1.2 A = 1.08 W), suspend/resume -> first frame with refresh=false!
    let gal = materialize_device_fixture("steam_deck_galileo.json");
    let mut gal_tel = Telemetry::new(&gal.sys);
    let mut gal_pinfo = PowerInfo::default();
    let clk_init = ClockReading {
        timestamp: 1_798_240_000.0,
        monotonic: 100.0,
        boottime: 100.0,
    };
    let mut gal_cmd0 = fixture_command_runner_at(&gal.fixture, &gal.sys, clk_init.timestamp);
    let init_info = gal_pinfo.read(&mut gal_tel, clk_init, true, &mut gal_cmd0).unwrap();
    assert_eq!(init_info["adapter"]["voltage_v"], 15.0);
    assert_eq!(init_info["adapter"]["current_a"], 3.0);
    assert_eq!(init_info["adapter"]["limit_w"], 45.0);

    fs::rename(
        gal.sys.join("class/hwmon/hwmon0"),
        gal.sys.join("class/hwmon/hwmon4"),
    )
    .unwrap();
    let imposter = gal.sys.join("class/hwmon/hwmon0");
    fs::create_dir_all(&imposter).unwrap();
    fs::write(imposter.join("name"), "imposter_vr\n").unwrap();
    fs::write(imposter.join("in0_input"), "900\n").unwrap();
    fs::write(imposter.join("curr1_input"), "1200\n").unwrap();

    let clk_resume = ClockReading {
        timestamp: 1_798_243_602.0,
        monotonic: 102.0,
        boottime: 3_702.0,
    };
    let mut gal_cmd1 = fixture_command_runner_at(&gal.fixture, &gal.sys, clk_resume.timestamp);
    let resume_false = gal_pinfo
        .read(&mut gal_tel, clk_resume, false, &mut gal_cmd1)
        .unwrap();
    assert_eq!(resume_false["adapter"]["voltage_v"], 15.0);
    assert_eq!(resume_false["adapter"]["current_a"], 3.0);
    assert_eq!(resume_false["adapter"]["limit_w"], 45.0);

    // 2. P1-7 exact reproduction: UPower object `battery_BAT0` explicitly overrides `NativePath = "BAT1"`
    // while `BAT0` sysfs has decoy 720s / 91 cycles and `BAT1` is the true battery with 7200s / 46 cycles!
    let np_fixture = json!({
        "expected_supply": "external",
        "platform": { "arch": "x86_64", "dmi": { "board_name": "RC73XA" } },
        "dbus_probes": {
            "upower": {
                "available": true,
                "devices": ["battery_BAT0"],
                "properties": {
                    "battery_BAT0": {
                        "NativePath": "BAT1"
                    }
                }
            }
        },
        "sysfs_tree": {
            "class/power_supply/AC0/type": "Mains",
            "class/power_supply/AC0/online": "1",
            "class/power_supply/BAT0/type": "Battery",
            "class/power_supply/BAT0/scope": "Device",
            "class/power_supply/BAT0/status": "Charging",
            "class/power_supply/BAT0/capacity": "80",
            "class/power_supply/BAT0/energy_now": "40000000",
            "class/power_supply/BAT0/energy_full": "44000000",
            "class/power_supply/BAT0/energy_full_design": "50000000",
            "class/power_supply/BAT0/power_now": "20000000",
            "class/power_supply/BAT0/cycle_count": "91",
            "class/power_supply/BAT1/type": "Battery",
            "class/power_supply/BAT1/scope": "System",
            "class/power_supply/BAT1/status": "Charging",
            "class/power_supply/BAT1/capacity": "50",
            "class/power_supply/BAT1/voltage_now": "16000000",
            "class/power_supply/BAT1/power_now": "20000000",
            "class/power_supply/BAT1/energy_now": "40000000",
            "class/power_supply/BAT1/energy_full": "80000000",
            "class/power_supply/BAT1/energy_full_design": "80000000",
            "class/power_supply/BAT1/cycle_count": "46"
        }
    });
    let np_dev = materialize_device_fixture_from_json("upower_native_path_bat1", &np_fixture.to_string());
    let np_clk = ClockReading {
        timestamp: 1_798_250_000.0,
        monotonic: 50.0,
        boottime: 50.0,
    };
    let mut np_tel = Telemetry::new(&np_dev.sys);
    let mut np_pinfo = PowerInfo::default();
    let mut np_cmd = fixture_command_runner_at(&np_dev.fixture, &np_dev.sys, np_clk.timestamp);
    let np_info = np_pinfo.read(&mut np_tel, np_clk, true, &mut np_cmd).unwrap();
    assert_eq!(
        np_info["estimate"]["seconds"], 7200,
        "UPower TimeToFull must read BAT1 (7200s), never decoy BAT0 (720s)"
    );
    assert_eq!(
        np_info["battery"]["cycle_count"], 46,
        "UPower ChargeCycles must read BAT1 (46), never decoy BAT0 (91)"
    );

    // 3. P1-3.A: Raw fixture with valid top-level `raw_b64` and NO `raw_source` MUST collect as `"unknown"` (never `"captured_sysfs"`)!
    let summary = "apu_w=18.500 cpu_w=7.400 gpu_w=9.200 soc_w=null active_cores=6 v3_nonzero_mask=0x9c44 v3_observed_nonzero_mask=0xdc54 cores_w=[0.810,0.750,0.790,0.920,0.950,0.880]";
    let raw_frame = synthesize_v3_metrics_from_decoded(summary).unwrap();
    let no_origin_fx = json!({
        "expected_supply": "battery",
        "gpu_metrics": {
            "raw_b64": STANDARD.encode(&raw_frame)
        },
        "platform": { "arch": "x86_64", "dmi": { "board_name": "RC73XA" } },
        "sysfs_tree": {
            "class/drm/card0/device/vendor": "0x1002"
        }
    });
    let no_origin_dev = materialize_device_fixture_from_json("raw_without_origin", &no_origin_fx.to_string());
    let os_rel = no_origin_dev._root.join("os-release");
    fs::write(&os_rel, "NAME=SteamOS\n").unwrap();
    let cfg_no = crate::engine::Config {
        runtime: no_origin_dev._root.join("rt"),
        settings: None,
        sys_root: no_origin_dev.sys.clone(),
        proc_root: no_origin_dev.proc.clone(),
        steam_root: no_origin_dev._root.join("steam"),
        plugin_root: no_origin_dev._root.clone(),
        fan_directory: no_origin_dev._root.join("fan"),
        clock_file: None,
        manual: true,
        max_bytes: 64 * 1024 * 1024,
    };
    let rep_no = crate::diagnostics::collect_report_with_options(
        &cfg_no,
        &os_rel,
        &no_origin_dev._root.join("dl"),
        &json!({"supply": "battery", "battery_state": "Discharging"}),
        &json!({}),
        &json!({}),
        "recording",
        None,
        1_798_250_010.0,
        &crate::diagnostics::DiagnosticRuntimeContext::default(),
        false,
        None,
    )
    .unwrap();
    let doc_no: Value = serde_json::from_slice(&rep_no.json_bytes).unwrap();
    assert_eq!(
        doc_no["sysfs_tree"]["class/drm/card0/device/gpu_metrics.raw_source"],
        "unknown",
        "Raw fixture without raw_source must remain 'unknown', never upgraded to 'captured_sysfs'"
    );

    // 4. P1-3.B: Budget truncation (>40 KiB) evicts `.raw_b64` AND `.raw_source` together as a pair,
    // and re-ingesting (--allow-known-anomalies) -> re-materializing -> re-collecting marks synthesized bytes `"synthetic_v3"`!
    let budget_dir = std::env::temp_dir().join(format!(
        "pt-p13-budget-roundtrip-{}",
        util::uuid().unwrap_or_else(|_| "test".into())
    ));
    let b_sys = budget_dir.join("sys");
    let b_proc = budget_dir.join("proc");
    let b_os = budget_dir.join("os-release");
    fs::create_dir_all(b_sys.join("class/dmi/id")).unwrap();
    fs::create_dir_all(&b_proc).unwrap();
    fs::write(&b_os, "NAME=SteamOS\n").unwrap();
    fs::write(b_sys.join("class/dmi/id/board_name"), "RC73XA\n").unwrap();
    fs::write(b_sys.join("class/dmi/id/product_name"), "ROG Xbox Ally X\n").unwrap();
    fs::create_dir_all(b_sys.join("class/power_supply/BAT0")).unwrap();
    fs::write(b_sys.join("class/power_supply/BAT0/type"), "Battery\n").unwrap();
    fs::write(b_sys.join("class/power_supply/BAT0/status"), "Discharging\n").unwrap();
    fs::write(b_sys.join("class/power_supply/BAT0/capacity"), "75\n").unwrap();
    fs::write(b_sys.join("class/power_supply/BAT0/power_now"), "12000000\n").unwrap();
    // Real captured_sysfs frame with distinct non-synthesized bytes at 128..132
    let mut real_captured_bytes = raw_frame.clone();
    real_captured_bytes[128..132].copy_from_slice(&[0xAA, 0xBB, 0xCC, 0xDD]);
    fs::create_dir_all(b_sys.join("class/drm/card0/device")).unwrap();
    fs::write(b_sys.join("class/drm/card0/device/vendor"), "0x1002\n").unwrap();
    fs::write(b_sys.join("class/drm/card0/device/gpu_metrics"), &real_captured_bytes).unwrap();
    // Add 76 priority hwmon `/name` entries (~38 KiB) + non-priority `.raw_b64` so budget shrink at target_cap=80
    // evicts non-priority `.raw_b64` and `.raw_source` together while preserving priority `.decoded`!
    for idx in 0..76usize {
        let hw_dir = b_sys.join(format!("class/hwmon/hwmon{idx}"));
        fs::create_dir_all(&hw_dir).unwrap();
        fs::write(
            hw_dir.join("name"),
            format!("chip_{idx:03}_{}\n", "X".repeat(440)),
        )
        .unwrap();
    }
    let cfg_b = crate::engine::Config {
        runtime: budget_dir.join("rt"),
        settings: None,
        sys_root: b_sys.clone(),
        proc_root: b_proc.clone(),
        steam_root: budget_dir.join("steam"),
        plugin_root: budget_dir.clone(),
        fan_directory: budget_dir.join("fan"),
        clock_file: None,
        manual: true,
        max_bytes: 64 * 1024 * 1024,
    };
    let rep_b = crate::diagnostics::collect_report_with_options(
        &cfg_b,
        &b_os,
        &budget_dir.join("dl"),
        &json!({"supply": "battery", "battery_state": "Discharging", "apu_w": 18.5, "battery_percent": 75, "battery_w": 12.0}),
        &json!({"fan_rpm": 3200}),
        &json!({}),
        "recording",
        None,
        1_798_250_020.0,
        &crate::diagnostics::DiagnosticRuntimeContext::default(),
        false,
        None,
    )
    .unwrap();
    assert!(rep_b.json_bytes.len() <= 40 * 1024);
    let doc_b: Value = serde_json::from_slice(&rep_b.json_bytes).unwrap();
    assert!(
        doc_b["sysfs_tree"].get("class/drm/card0/device/gpu_metrics.raw_b64").is_none(),
        "Budget shrink must evict large .raw_b64"
    );
    assert!(
        doc_b["sysfs_tree"].get("class/drm/card0/device/gpu_metrics.raw_source").is_none(),
        "Budget shrink must evict .raw_source atomically alongside .raw_b64"
    );
    assert!(
        doc_b["sysfs_tree"].get("class/drm/card0/device/gpu_metrics.decoded").is_some(),
        "Priority .decoded summary must survive budget shrink"
    );

    let ingest_script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/ingest-diag-fixture.py");
    if ingest_script.is_file() {
        let truncated_bundle = budget_dir.join("truncated_bundle.json");
        let ingested_out = budget_dir.join("ingested_truncated.json");
        fs::write(&truncated_bundle, &rep_b.json_bytes).unwrap();
        crate::system::command(
            &[
                "python3".into(),
                ingest_script.display().to_string(),
                truncated_bundle.display().to_string(),
                "--out".into(),
                ingested_out.display().to_string(),
                "--allow-known-anomalies".into(),
            ],
            Duration::from_secs(10),
            true,
            65536,
        )
        .expect("ingest-diag-fixture.py --allow-known-anomalies must accept truncated report");
        let ingested_raw = fs::read_to_string(&ingested_out).unwrap();
        let replay_dev = materialize_device_fixture_from_json("budget_trunc_replay", &ingested_raw);
        let replay_bytes = fs::read(replay_dev.sys.join("class/drm/card0/device/gpu_metrics")).unwrap();
        assert_ne!(replay_bytes, real_captured_bytes, "Synthesized frame differs at 128..132 from dropped raw capture");
        let cfg_r = crate::engine::Config {
            runtime: replay_dev._root.join("rt"),
            settings: None,
            sys_root: replay_dev.sys.clone(),
            proc_root: replay_dev.proc.clone(),
            steam_root: replay_dev._root.join("steam"),
            plugin_root: replay_dev._root.clone(),
            fan_directory: replay_dev._root.join("fan"),
            clock_file: None,
            manual: true,
            max_bytes: 64 * 1024 * 1024,
        };
        let r_os = replay_dev._root.join("os-release");
        fs::write(&r_os, "NAME=SteamOS\n").unwrap();
        let rep_r = crate::diagnostics::collect_report_with_options(
            &cfg_r,
            &r_os,
            &replay_dev._root.join("dl"),
            &json!({"supply": "battery", "battery_state": "Discharging"}),
            &json!({}),
            &json!({}),
            "recording",
            None,
            1_798_250_030.0,
            &crate::diagnostics::DiagnosticRuntimeContext::default(),
            false,
            None,
        )
        .unwrap();
        let doc_r: Value = serde_json::from_slice(&rep_r.json_bytes).unwrap();
        assert_eq!(
            doc_r["sysfs_tree"]["class/drm/card0/device/gpu_metrics.raw_source"],
            "synthetic_v3",
            "Replaying budget-truncated report synthesized from .decoded MUST report synthetic_v3, never captured_sysfs!"
        );
    }
    let _ = fs::remove_dir_all(&budget_dir);

    // 5. P1-9: Strict battery_paths root format & empty-string parity
    assert!(validate_relative_fixture_path("", &ALLOWED_BATTERY_DEVICE_PREFIXES).is_err());
    assert!(validate_relative_fixture_path("pci-not-a-bus/example", &ALLOWED_BATTERY_DEVICE_PREFIXES).is_err());
    assert!(validate_relative_fixture_path("ACPI-not-hid/example", &ALLOWED_BATTERY_DEVICE_PREFIXES).is_err());
    assert!(validate_relative_fixture_path("pci0000:00", &ALLOWED_BATTERY_DEVICE_PREFIXES).is_err());
    assert!(validate_relative_fixture_path("pci0000:00/0000:00:14.3/PNP0C0A:00", &ALLOWED_BATTERY_DEVICE_PREFIXES).is_ok());
    assert!(validate_relative_fixture_path("ACPI0003:00/power_supply/AC0", &ALLOWED_BATTERY_DEVICE_PREFIXES).is_ok());
    assert!(validate_relative_fixture_path("PNP0C0A:01/power_supply/BAT1", &ALLOWED_BATTERY_DEVICE_PREFIXES).is_ok());

    // 6. P1-5.A: Real 20-core device (physical_cores = 20 > 16, no v3 gpu_metrics) through Telemetry -> power_flow::read_flow
    // -> collect_report_with_options -> scripts/triage-diag.py positive verification (16-slot mismatch negative covered in diag_triage_pipeline.test.mjs)
    let fx_20c = json!({
        "expected_supply": "battery",
        "platform": {
            "arch": "x86_64",
            "dmi": {
                "sys_vendor": "CustomDesktop",
                "board_name": "Z790_HX20",
                "product_name": "Workstation 20C"
            },
            "cpu_model": "Intel Core i7-14700K",
            "cpu_cores": 28,
            "physical_cores": 20
        },
        "device_capabilities": {
            "usb_devices": [
                {
                    "node": "1-1.2.3.4",
                    "busnum": 1,
                    "pci_controller": "0000:00:14.0",
                    "vid": "0bda",
                    "pid": "5411",
                    "device_class": "09",
                    "removable": "removable",
                    "is_internal_fixed": false,
                    "product": "4-Tier USB3 Hub"
                }
            ]
        },
        "sysfs_tree": {
            "class/power_supply/AC0/type": "Mains",
            "class/power_supply/AC0/online": "0",
            "class/power_supply/BAT0/type": "Battery",
            "class/power_supply/BAT0/status": "Discharging",
            "class/power_supply/BAT0/capacity": "82",
            "class/power_supply/BAT0/voltage_now": "15400000",
            "class/power_supply/BAT0/power_now": "18500000",
            "class/hwmon/hwmon0/name": "coretemp",
            "class/hwmon/hwmon0/temp1_label": "Package id 0",
            "class/hwmon/hwmon0/temp1_input": "51000",
            "class/hwmon/hwmon0/fan1_input": "1450"
        }
    });
    let dev_20c = materialize_device_fixture_from_json("twenty_core_intel", &fx_20c.to_string());
    let clk_20c = ClockReading {
        timestamp: 1_798_260_000.0,
        monotonic: 80.0,
        boottime: 80.0,
    };
    let mut tel_20c = Telemetry::new(&dev_20c.sys);
    let ec_20c = ECInput::new(&dev_20c.sys);
    let (sample_20c, flow_20c) = power_flow::read_flow(&mut tel_20c, &ec_20c, clk_20c);
    assert_eq!(
        flow_20c["cores_w"].as_array().unwrap().len(),
        20,
        "20-core device fallback cores_w must preserve all 20 physical core slots without 16-core truncation"
    );
    let os_20c = dev_20c._root.join("os-release");
    fs::write(&os_20c, "NAME=SteamOS\n").unwrap();
    let cfg_20c = crate::engine::Config {
        runtime: dev_20c._root.join("rt"),
        settings: None,
        sys_root: dev_20c.sys.clone(),
        proc_root: dev_20c.proc.clone(),
        steam_root: dev_20c._root.join("steam"),
        plugin_root: dev_20c._root.clone(),
        fan_directory: dev_20c._root.join("fan"),
        clock_file: None,
        manual: true,
        max_bytes: 64 * 1024 * 1024,
    };
    let mut pinfo_20c = PowerInfo::default();
    let mut cmd_20c = fixture_command_runner_at(&dev_20c.fixture, &dev_20c.sys, clk_20c.timestamp);
    let pi_20c = pinfo_20c.read(&mut tel_20c, clk_20c, false, &mut cmd_20c).unwrap();
    let ctx_20c = crate::diagnostics::DiagnosticRuntimeContext {
        locale: "en".into(),
        power_info: pi_20c,
        power_flow: flow_20c,
        hardware_topology: topology::collect_with(&dev_20c.sys, &dev_20c.proc, clk_20c.timestamp, &mut cmd_20c),
        ..Default::default()
    };
    let mut sample_20c_with_apu = sample_20c.clone();
    sample_20c_with_apu["apu_w"] = json!(15.0);
    let rep_20c = crate::diagnostics::collect_report_with_options(
        &cfg_20c,
        &os_20c,
        &dev_20c._root.join("dl"),
        &sample_20c_with_apu,
        &tel_20c.thermal.snapshot(),
        &json!({}),
        "recording",
        None,
        clk_20c.timestamp,
        &ctx_20c,
        false,
        None,
    )
    .unwrap();
    let triage_script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/triage-diag.py");
    let ingest_script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/ingest-diag-fixture.py");
    if triage_script.is_file() && ingest_script.is_file() {
        let p_20 = dev_20c._root.join("report_20c.json");
        fs::write(&p_20, &rep_20c.json_bytes).unwrap();
        let triage_out = crate::system::command(
            &[
                "python3".into(),
                triage_script.display().to_string(),
                p_20.display().to_string(),
                "--json".into(),
            ],
            Duration::from_secs(10),
            true,
            65536,
        )
        .expect("20-core report with 20 cores_w slots must not trigger ANOM-APU-03 ERROR");
        let t_json: Value = serde_json::from_str(&triage_out).unwrap();
        assert!(
            !t_json["findings"].as_array().unwrap().iter().any(|f| f["rule_id"] == "ANOM-APU-03"),
            "20-core report with 20 slots must have zero ANOM-APU-03 findings: {}",
            t_json["findings"]
        );
        // Also verify real Rust collector bundle with `bus/usb/devices/1-1.2.3.4` passes ingest-diag-fixture.py!
        let ing_20 = dev_20c._root.join("ingested_20c.json");
        crate::system::command(
            &[
                "python3".into(),
                ingest_script.display().to_string(),
                p_20.display().to_string(),
                "--out".into(),
                ing_20.display().to_string(),
                "--skip-audit".into(),
            ],
            Duration::from_secs(10),
            true,
            65536,
        )
        .expect("ingest-diag-fixture.py must accept legitimate multi-tier USB node 1-1.2.3.4 from real Rust collector");
        let ing_doc: Value = serde_json::from_str(&fs::read_to_string(&ing_20).unwrap()).unwrap();
        assert_eq!(ing_doc["device_capabilities"]["usb_devices"][0]["node"], "1-1.2.3.4");
    }
}


#[test]
fn r4_audit_closures_qr_reshare_72_core_all_zero_v3_evdev_cap_provenance_and_paths() {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpStream;
    use std::os::fd::FromRawFd;
    use std::time::Duration;

    // --- 1. P1-8: Rust dual-end fixture path validation rejects all 3 Astra counterexamples & derived dot/empty segments ---
    let base_ally: Value = serde_json::from_str(embedded_device_fixture("rog_xbox_ally_x_plugged.json")).unwrap();
    assert!(validate_fixture_paths(&base_ally).is_ok());

    let mut bad_usbc = base_ally.clone();
    bad_usbc["captured_plugin_state"]["usb_c"]["peripherals"] = json!([{"usb_path": "../../not-a-node"}]);
    assert!(
        validate_fixture_paths(&bad_usbc).is_err(),
        "Rust materializer must reject traversal usb_path `../../not-a-node`"
    );

    let mut bad_ip_map = base_ally.clone();
    bad_ip_map["device_capabilities"]["input_and_imu"]["inputplumber_maps"] =
        json!([{"file": "/var/log/unknown.yaml", "has_guide_x_chord": false, "active_chords": []}]);
    assert!(
        validate_fixture_paths(&bad_ip_map).is_err(),
        "Rust materializer must reject absolute inputplumber_maps[].file `/var/log/unknown.yaml`"
    );

    for bad_raw_key in [
        "class/drm/card0/device/.raw_b64",
        "class/drm/card0/device/..raw_b64",
        "class/drm/card0/device/...raw_b64",
    ] {
        let mut bad_sysfs = base_ally.clone();
        bad_sysfs["sysfs_tree"][bad_raw_key] = json!("YQ==");
        assert!(
            validate_fixture_paths(&bad_sysfs).is_err(),
            "Rust materializer must reject derived raw_b64 path {bad_raw_key}"
        );
    }

    // --- 2. P1-4A: Byte-bound GPU provenance (no cross-frame raw_source inheritance; unlabelled Ally synthetic bytes stay `unknown`) ---
    let ally_synth_b64 = base_ally["gpu_metrics"]["raw_b64"].as_str().unwrap().to_string();
    let ally_synth_bytes = STANDARD.decode(ally_synth_b64.trim()).unwrap();
    let mut other_v3_bytes = ally_synth_bytes.clone();
    other_v3_bytes[120..124].copy_from_slice(&(29_500u32).to_le_bytes()); // distinct raw bytes!
    assert_ne!(ally_synth_bytes, other_v3_bytes);
    let other_v3_b64 = STANDARD.encode(&other_v3_bytes);

    let mut cross_frame_fx = base_ally.clone();
    cross_frame_fx["gpu_metrics"] = json!({ "raw_b64": ally_synth_b64 }); // NO raw_source on top-level!
    cross_frame_fx["sysfs_tree"]["class/drm/card0/device/gpu_metrics.raw_b64"] = json!(other_v3_b64);
    cross_frame_fx["sysfs_tree"]["class/drm/card0/device/gpu_metrics.raw_source"] = json!("captured_sysfs");

    let dev_cross = materialize_device_fixture_from_json("cross_frame_ally", &cross_frame_fx.to_string());
    let os_cross = dev_cross._root.join("os-release");
    fs::write(&os_cross, "NAME=SteamOS\n").unwrap();
    let cfg_cross = crate::engine::Config {
        runtime: dev_cross._root.join("rt"),
        settings: None,
        sys_root: dev_cross.sys.clone(),
        proc_root: dev_cross.proc.clone(),
        steam_root: dev_cross._root.join("home/.steam/steam"),
        plugin_root: dev_cross._root.clone(),
        fan_directory: dev_cross._root.join("fan"),
        clock_file: None,
        manual: true,
        max_bytes: 64 * 1024 * 1024,
    };
    let rep_cross = crate::diagnostics::collect_report_with_options(
        &cfg_cross,
        &os_cross,
        &dev_cross._root.join("dl"),
        &json!({"supply": "external", "battery_state": "Charging", "apu_w": 18.5}),
        &json!({}),
        &json!({}),
        "recording",
        None,
        1_798_500_000.0,
        &crate::diagnostics::DiagnosticRuntimeContext::default(),
        false,
        None,
    )
    .unwrap();
    let doc_cross: Value = serde_json::from_slice(&rep_cross.json_bytes).unwrap();
    assert_eq!(
        doc_cross["sysfs_tree"]["class/drm/card0/device/gpu_metrics.raw_b64"].as_str(),
        Some(ally_synth_b64.as_str()),
        "Authoritative top-level raw_b64 bytes must be preserved"
    );
    assert_eq!(
        doc_cross["sysfs_tree"]["class/drm/card0/device/gpu_metrics.raw_source"],
        "unknown",
        "Unlabelled top-level raw_b64 MUST NEVER inherit `captured_sysfs` from a different sysfs raw_b64 frame!"
    );

    // Same-byte conflict (`synthetic_v3` vs `captured_sysfs`) must conservatively retain `synthetic_v3`
    let mut same_byte_conflict = base_ally.clone();
    same_byte_conflict["gpu_metrics"] = json!({
        "raw_b64": ally_synth_b64,
        "raw_source": "captured_sysfs"
    });
    same_byte_conflict["sysfs_tree"]["class/drm/card0/device/gpu_metrics.raw_b64"] = json!(ally_synth_b64);
    same_byte_conflict["sysfs_tree"]["class/drm/card0/device/gpu_metrics.raw_source"] = json!("synthetic_v3");
    let dev_conf = materialize_device_fixture_from_json("same_byte_conflict", &same_byte_conflict.to_string());
    assert_eq!(
        fs::read_to_string(dev_conf.sys.join("class/drm/card0/device/gpu_metrics.raw_source")).unwrap().trim(),
        "synthetic_v3"
    );

    let triage_script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/triage-diag.py");

    // --- 3. P1-5B: 17 eligible evdev nodes on Ally X -> captures 16, records `evdev_hidraw` in `truncated_sections`, and triage fails ANOM-TRUNC-00 ---
    let mut fx_17ev = base_ally.clone();
    let mut ev_list = Vec::new();
    for idx in 0..17u32 {
        ev_list.push(json!({
            "node": format!("event{idx}"),
            "name": format!("Gamepad ABS Node {idx}"),
            "bustype": "0003",
            "vid": "0b05",
            "pid": "1b4c",
            "has_ff": false,
            "has_abs": true,
            "capabilities": {
                "ev": "b",
                "key": "7fdb000000000000 0 0 0 0",
                "abs": "3003f"
            }
        }));
    }
    fx_17ev["device_capabilities"]["input_and_imu"]["evdev"] = Value::Array(ev_list);
    let dev_17ev = materialize_device_fixture_from_json("ally_17_evdev", &fx_17ev.to_string());
    let clk_ev = ClockReading { timestamp: 1_798_510_000.0, monotonic: 50.0, boottime: 50.0 };
    let mut tel_ev = Telemetry::new(&dev_17ev.sys);
    let ec_ev = ECInput::new(&dev_17ev.sys);
    let (sample_ev, flow_ev) = power_flow::read_flow(&mut tel_ev, &ec_ev, clk_ev);
    let mut pinfo_ev = PowerInfo::default();
    let mut cmd_ev = fixture_command_runner_at(&dev_17ev.fixture, &dev_17ev.sys, clk_ev.timestamp);
    let pi_ev = pinfo_ev.read(&mut tel_ev, clk_ev, false, &mut cmd_ev).unwrap();
    let pads_ev = gamepad_tester::GamepadTesterService::new(dev_17ev.sys.clone(), dev_17ev.dev.clone()).list_devices();
    let os_ev = dev_17ev._root.join("os-release");
    fs::write(&os_ev, "NAME=SteamOS\n").unwrap();
    let cfg_ev = crate::engine::Config {
        runtime: dev_17ev._root.join("rt"),
        settings: None,
        sys_root: dev_17ev.sys.clone(),
        proc_root: dev_17ev.proc.clone(),
        steam_root: dev_17ev._root.join("steam"),
        plugin_root: dev_17ev._root.clone(),
        fan_directory: dev_17ev._root.join("fan"),
        clock_file: None,
        manual: true,
        max_bytes: 64 * 1024 * 1024,
    };
    let ctx_ev = crate::diagnostics::DiagnosticRuntimeContext {
        locale: "en".into(),
        power_info: pi_ev,
        power_flow: flow_ev,
        gamepads: pads_ev,
        hardware_topology: topology::collect_with(&dev_17ev.sys, &dev_17ev.proc, clk_ev.timestamp, &mut cmd_ev),
        ..Default::default()
    };
    let rep_ev = crate::diagnostics::collect_report_with_options(
        &cfg_ev,
        &os_ev,
        &dev_17ev._root.join("dl"),
        &sample_ev,
        &tel_ev.thermal.snapshot(),
        &json!({}),
        "recording",
        None,
        clk_ev.timestamp,
        &ctx_ev,
        false,
        None,
    )
    .unwrap();
    let doc_ev: Value = serde_json::from_slice(&rep_ev.json_bytes).unwrap();
    assert_eq!(doc_ev["device_capabilities"]["input_and_imu"]["evdev"].as_array().unwrap().len(), 16);
    assert!(
        doc_ev["truncated_sections"].as_array().unwrap().iter().any(|s| s == "evdev_hidraw"),
        "Dropping 17th eligible evdev node MUST mark `evdev_hidraw` in truncated_sections: {}",
        doc_ev["truncated_sections"]
    );
    if triage_script.is_file() {
        let ev_path = dev_17ev._root.join("rep_17ev.json");
        fs::write(&ev_path, &rep_ev.json_bytes).unwrap();
        let out = std::process::Command::new("python3")
            .arg(&triage_script)
            .arg(&ev_path)
            .arg("--json")
            .output()
            .unwrap();
        assert!(!out.status.success(), "Truncated evdev report MUST fail triage with non-zero exit code");
        let tj: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(tj["status"], "INSUFFICIENT_EVIDENCE");
        assert!(tj["findings"].as_array().unwrap().iter().any(|f| f["rule_id"] == "ANOM-TRUNC-00"));
    }

    // --- 4. P1-6A: 72-core physical CPU through Telemetry -> power_flow -> Diagnostics -> triage-diag.py CLEAN ---
    let fx_72c = json!({
        "expected_supply": "battery",
        "platform": {
            "arch": "x86_64",
            "dmi": {
                "sys_vendor": "WorkstationVendor",
                "board_name": "WX72_BOARD",
                "product_name": "Workstation 72C"
            },
            "cpu_model": "72-Core Workstation Processor",
            "cpu_cores": 72,
            "physical_cores": 72
        },
        "sysfs_tree": {
            "class/power_supply/AC0/type": "Mains",
            "class/power_supply/AC0/online": "0",
            "class/power_supply/BAT0/type": "Battery",
            "class/power_supply/BAT0/status": "Discharging",
            "class/power_supply/BAT0/capacity": "88",
            "class/power_supply/BAT0/voltage_now": "15400000",
            "class/power_supply/BAT0/power_now": "22000000",
            "class/hwmon/hwmon0/name": "coretemp",
            "class/hwmon/hwmon0/temp1_label": "Package id 0",
            "class/hwmon/hwmon0/temp1_input": "49000",
            "class/hwmon/hwmon0/fan1_input": "1600"
        }
    });
    let dev_72c = materialize_device_fixture_from_json("seventy_two_core", &fx_72c.to_string());
    let clk_72c = ClockReading { timestamp: 1_798_520_000.0, monotonic: 90.0, boottime: 90.0 };
    let mut tel_72c = Telemetry::new(&dev_72c.sys);
    let ec_72c = ECInput::new(&dev_72c.sys);
    let (mut sample_72c, flow_72c) = power_flow::read_flow(&mut tel_72c, &ec_72c, clk_72c);
    sample_72c["apu_w"] = json!(22.0);
    assert_eq!(flow_72c["cores_w"].as_array().unwrap().len(), 72);
    let os_72c = dev_72c._root.join("os-release");
    fs::write(&os_72c, "NAME=SteamOS\n").unwrap();
    let cfg_72c = crate::engine::Config {
        runtime: dev_72c._root.join("rt"),
        settings: None,
        sys_root: dev_72c.sys.clone(),
        proc_root: dev_72c.proc.clone(),
        steam_root: dev_72c._root.join("steam"),
        plugin_root: dev_72c._root.clone(),
        fan_directory: dev_72c._root.join("fan"),
        clock_file: None,
        manual: true,
        max_bytes: 64 * 1024 * 1024,
    };
    let mut pinfo_72c = PowerInfo::default();
    let mut cmd_72c = fixture_command_runner_at(&dev_72c.fixture, &dev_72c.sys, clk_72c.timestamp);
    let pi_72c = pinfo_72c.read(&mut tel_72c, clk_72c, false, &mut cmd_72c).unwrap();
    let ctx_72c = crate::diagnostics::DiagnosticRuntimeContext {
        locale: "en".into(),
        power_info: pi_72c,
        power_flow: flow_72c,
        hardware_topology: topology::collect_with(&dev_72c.sys, &dev_72c.proc, clk_72c.timestamp, &mut cmd_72c),
        ..Default::default()
    };
    let rep_72c = crate::diagnostics::collect_report_with_options(
        &cfg_72c,
        &os_72c,
        &dev_72c._root.join("dl"),
        &sample_72c,
        &tel_72c.thermal.snapshot(),
        &json!({}),
        "recording",
        None,
        clk_72c.timestamp,
        &ctx_72c,
        false,
        None,
    )
    .unwrap();
    let doc_72c: Value = serde_json::from_slice(&rep_72c.json_bytes).unwrap();
    assert_eq!(doc_72c["platform"]["physical_cores"], 72);
    assert_eq!(doc_72c["platform"]["cpu_core_ids"].as_array().unwrap().len(), 72);
    assert_eq!(
        doc_72c["plugin_state"]["power_summary"]["power_flow"]["cores_w"]
            .as_array()
            .unwrap()
            .len(),
        72,
        "Diagnostics serialization MUST NOT silently truncate 72 physical cores to 64"
    );
    assert_eq!(doc_72c["truncated_sections"], json!([]));
    if triage_script.is_file() {
        let p_72 = dev_72c._root.join("rep_72c.json");
        fs::write(&p_72, &rep_72c.json_bytes).unwrap();
        let out = std::process::Command::new("python3")
            .arg(&triage_script)
            .arg(&p_72)
            .arg("--json")
            .output()
            .unwrap();
        assert!(out.status.success(), "72-core report must exit 0 in triage: {}", String::from_utf8_lossy(&out.stdout));
        let tj: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(tj["errors_count"], 0, "72-core report must have 0 triage errors: {}", tj["findings"]);
        assert!(
            !tj["findings"].as_array().unwrap().iter().any(|f| f["rule_id"] == "ANOM-APU-03"),
            "72-core report must never trigger ANOM-APU-03: {}",
            tj["findings"]
        );
    }

    // --- 5. P1-6B: 8-core device continuous v3 frames (0xdc54 -> 0x9c44 -> 0x0000) & cold-boot 0x0000 all pass CLEAN ---
    let dev_v3seq = materialize_device_fixture("rog_xbox_ally_x_unplugged.json");
    let make_v3_frame_for_mask = |mask: u16| -> Vec<u8> {
        let mut buf = vec![0u8; 264];
        buf[0..2].copy_from_slice(&(264u16).to_le_bytes());
        buf[2] = 3;
        buf[3] = 0;
        buf[120..124].copy_from_slice(&(11_000u32).to_le_bytes());
        buf[124..128].copy_from_slice(&(4_500u32).to_le_bytes());
        buf[128..132].copy_from_slice(&u32::MAX.to_le_bytes());
        buf[132..136].copy_from_slice(&(3_200u32).to_le_bytes());
        for slot in 0..16usize {
            if (mask & (1u16 << slot)) != 0 {
                let off = 136 + slot * 2;
                buf[off..off + 2].copy_from_slice(&(850u16).to_le_bytes());
            }
        }
        buf
    };
    let gm_file = dev_v3seq.sys.join("class/drm/card0/device/gpu_metrics");

    // Cold-boot all-zero v3 frame on fresh 8-core Telemetry instance -> must still emit 8 core slots!
    fs::write(&gm_file, make_v3_frame_for_mask(0x0000)).unwrap();
    let mut cold_tel = Telemetry::new(&dev_v3seq.sys);
    let cold_ec = ECInput::new(&dev_v3seq.sys);
    let (_, cold_flow) = power_flow::read_flow(
        &mut cold_tel,
        &cold_ec,
        ClockReading { timestamp: 1_798_530_000.0, monotonic: 10.0, boottime: 10.0 },
    );
    assert_eq!(cold_flow["cores_w"].as_array().unwrap().len(), 8);

    // Continuous sequence on single Telemetry instance: 0xdc54 (8) -> 0x9c44 (6) -> 0x0000 (0)
    let mut seq_tel = Telemetry::new(&dev_v3seq.sys);
    let seq_ec = ECInput::new(&dev_v3seq.sys);
    let mut seq_pinfo = PowerInfo::default();
    let pads_seq = gamepad_tester::GamepadTesterService::new(dev_v3seq.sys.clone(), dev_v3seq.dev.clone()).list_devices();
    let os_seq = dev_v3seq._root.join("os-release");
    fs::write(&os_seq, "NAME=SteamOS\n").unwrap();
    let cfg_seq = crate::engine::Config {
        runtime: dev_v3seq._root.join("rt"),
        settings: None,
        sys_root: dev_v3seq.sys.clone(),
        proc_root: dev_v3seq.proc.clone(),
        steam_root: dev_v3seq._root.join("steam"),
        plugin_root: dev_v3seq._root.clone(),
        fan_directory: dev_v3seq._root.join("fan"),
        clock_file: None,
        manual: true,
        max_bytes: 64 * 1024 * 1024,
    };
    for (step_idx, (mask, expected_active)) in [(0xdc54u16, 8usize), (0x9c44, 6), (0x0000, 0)].into_iter().enumerate() {
        fs::write(&gm_file, make_v3_frame_for_mask(mask)).unwrap();
        let clk = ClockReading {
            timestamp: 1_798_530_100.0 + (step_idx as f64) * 2.0,
            monotonic: 20.0 + (step_idx as f64) * 2.0,
            boottime: 20.0 + (step_idx as f64) * 2.0,
        };
        let (samp, flow) = power_flow::read_flow(&mut seq_tel, &seq_ec, clk);
        assert_eq!(flow["cores_w"].as_array().unwrap().len(), 8);
        let mut cmd_s = fixture_command_runner_at(&dev_v3seq.fixture, &dev_v3seq.sys, clk.timestamp);
        let pi_s = seq_pinfo.read(&mut seq_tel, clk, false, &mut cmd_s).unwrap();
        let ctx_s = crate::diagnostics::DiagnosticRuntimeContext {
            locale: "en".into(),
            power_info: pi_s,
            power_flow: flow,
            gamepads: pads_seq.clone(),
            hardware_topology: topology::collect_with(&dev_v3seq.sys, &dev_v3seq.proc, clk.timestamp, &mut cmd_s),
            ..Default::default()
        };
        let rep_s = crate::diagnostics::collect_report_with_options(
            &cfg_seq,
            &os_seq,
            &dev_v3seq._root.join("dl"),
            &samp,
            &seq_tel.thermal.snapshot(),
            &json!({}),
            "recording",
            None,
            clk.timestamp,
            &ctx_s,
            false,
            None,
        )
        .unwrap();
        let doc_s: Value = serde_json::from_slice(&rep_s.json_bytes).unwrap();
        let dec_s = doc_s["sysfs_tree"]["class/drm/card0/device/gpu_metrics.decoded"].as_str().unwrap();
        assert!(
            dec_s.contains(&format!("active_cores={expected_active} ")),
            "Mask 0x{mask:04x} expected active_cores={expected_active}, got: {dec_s}"
        );
        if triage_script.is_file() {
            let p_s = dev_v3seq._root.join(format!("rep_v3_step_{step_idx}.json"));
            fs::write(&p_s, &rep_s.json_bytes).unwrap();
            let out = std::process::Command::new("python3")
                .arg(&triage_script)
                .arg(&p_s)
                .arg("--json")
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "Mask 0x{mask:04x} must pass triage CLEAN, got: {}",
                String::from_utf8_lossy(&out.stdout)
            );
        }
    }

    // --- 6. P1-1: Two consecutive LAN QR shares in the SAME real `server::serve` backend process over real HTTP ---
    let dev_qr = materialize_device_fixture("rog_xbox_ally_x_plugged.json");
    let qr_home = dev_qr._root.join("user_home");
    let qr_downloads = qr_home.join("Downloads");
    let qr_steam = qr_home.join(".steam/steam");
    let qr_runtime = dev_qr._root.join("runtime_srv");
    let qr_clock = dev_qr._root.join("clock.json");
    fs::create_dir_all(&qr_downloads).unwrap();
    fs::create_dir_all(&qr_steam).unwrap();
    fs::create_dir_all(&qr_runtime).unwrap();
    fs::write(
        &qr_clock,
        r#"{"timestamp":1798550000.0,"monotonic":100.0,"boottime":100.0}"#,
    )
    .unwrap();

    let cfg_qr = crate::engine::Config {
        runtime: qr_runtime.clone(),
        settings: None,
        sys_root: dev_qr.sys.clone(),
        proc_root: dev_qr.proc.clone(),
        steam_root: qr_steam,
        plugin_root: dev_qr._root.clone(),
        fan_directory: dev_qr._root.join("fan_srv"),
        clock_file: Some(qr_clock.clone()),
        manual: true,
        max_bytes: 64 * 1024 * 1024,
    };

    let mut to_child = [0i32; 2];
    let mut from_child = [0i32; 2];
    assert_eq!(unsafe { libc::pipe(to_child.as_mut_ptr()) }, 0);
    assert_eq!(unsafe { libc::pipe(from_child.as_mut_ptr()) }, 0);
    let pid = unsafe { libc::fork() };
    assert!(pid >= 0, "fork failed");
    if pid == 0 {
        unsafe {
            libc::close(to_child[1]);
            libc::close(from_child[0]);
            libc::dup2(to_child[0], libc::STDIN_FILENO);
            libc::dup2(from_child[1], libc::STDOUT_FILENO);
            libc::close(to_child[0]);
            libc::close(from_child[1]);
        }
        let code = match crate::engine::Engine::new(cfg_qr).and_then(crate::server::serve) {
            Ok(()) => 0,
            Err(_) => 1,
        };
        unsafe { libc::_exit(code) };
    }
    unsafe {
        libc::close(to_child[0]);
        libc::close(from_child[1]);
    }
    let mut rpc_in = unsafe { fs::File::from_raw_fd(to_child[1]) };
    let mut rpc_out = BufReader::new(unsafe { fs::File::from_raw_fd(from_child[0]) });
    let mut next_id = 1u64;
    let mut call_rpc = |method: &str, params: Value| -> Value {
        let id = next_id;
        next_id += 1;
        let req = json!({ "id": id, "method": method, "params": params });
        writeln!(rpc_in, "{req}").unwrap();
        rpc_in.flush().unwrap();
        let mut line = String::new();
        loop {
            line.clear();
            let n = rpc_out.read_line(&mut line).unwrap();
            assert!(n > 0, "Backend server EOF while awaiting {method}");
            let msg: Value = serde_json::from_str(line.trim()).unwrap();
            if msg.get("id").and_then(Value::as_u64) == Some(id) {
                assert!(msg.get("error").is_none_or(Value::is_null), "RPC {method} failed: {msg}");
                return msg["result"].clone();
            }
        }
    };
    let http_download_raw = |download_url: &str| -> Vec<u8> {
        let stripped = download_url.strip_prefix("http://127.0.0.1:").unwrap();
        let (port_str, path_rest) = stripped.split_once('/').unwrap();
        let port: u16 = port_str.parse().unwrap();
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        write!(
            stream,
            "GET /{path_rest} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
        )
        .unwrap();
        let mut resp = Vec::new();
        stream.read_to_end(&mut resp).unwrap();
        let split_pos = resp
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .expect("HTTP response missing header separator");
        let hdr = String::from_utf8_lossy(&resp[..split_pos]);
        assert!(hdr.starts_with("HTTP/1.1 200 OK"), "Unexpected HTTP header: {hdr}");
        resp[split_pos + 4..].to_vec()
    };

    // Share 1: Plugged in (`external`), cold 4/0 frontend context + unredacted IPv6 & BlueZ/dotted MAC error message (P0-1)
    let fe_cold = json!({
        "locale": "en",
        "route": "qam",
        "recent_errors": [
            {
                "at": 1_798_550_000.0,
                "source": "net.probe",
                "message": "IPv6 connect [2001:db8::42]:443 failed from fe80::1%wlan0 via /org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF mqtt.aabb.ccdd.eeff.service"
            }
        ],
        "frontend_probe": {
            "rendered_state": {
                "has_telemetry": false,
                "core_bars_count": 4,
                "raw_cores_w_count": 0,
                "gamepad_ids_and_models": []
            }
        }
    });
    let s1 = call_rpc(
        "start_diagnostic_share",
        json!({ "ttl_seconds": 120, "locale": "en", "frontend_context": fe_cold }),
    );
    assert_eq!(s1["active"], true);
    let dl1_bytes = http_download_raw(s1["download_url"].as_str().unwrap());
    let dl1_text = String::from_utf8(dl1_bytes.clone()).unwrap();
    for forbidden in ["2001:db8", "fe80::1", "AA_BB_CC_DD_EE_FF", "aabb.ccdd.eeff"] {
        assert!(
            !dl1_text.contains(forbidden),
            "P0-1 violation: real HTTP QR report leaked sensitive plaintext {forbidden:?}: {dl1_text}"
        );
    }
    let dl1: Value = serde_json::from_slice(&dl1_bytes).unwrap();
    assert_eq!(dl1["plugin_state"]["supply"], "external");
    assert_eq!(
        dl1["bug_troubleshooting"]["frontend"]["recent_errors"][0]["message"],
        "IPv6 connect [<ip>]:443 failed from <ip> via /org/bluez/hci0/dev_<mac> mqtt.<mac>.service"
    );
    assert_eq!(
        dl1["bug_troubleshooting"]["frontend"]["frontend_probe"]["rendered_state"]["core_bars_count"],
        4
    );
    assert_eq!(
        dl1["bug_troubleshooting"]["frontend"]["frontend_probe"]["rendered_state"]["raw_cores_w_count"],
        0
    );

    // Language switch while QR share 1 is open (`reuse_report: true`, `locale: "zh-cn"`):
    // MUST serve the EXACT same report JSON bytes (not merely the same second-resolution filename!)
    let s1_zh = call_rpc(
        "start_diagnostic_share",
        json!({
            "ttl_seconds": 120,
            "locale": "zh-cn",
            "frontend_context": { "locale": "zh-cn", "route": "different_route_must_be_ignored", "reuse_report": true }
        }),
    );
    assert_eq!(s1_zh["active"], true);
    assert_eq!(s1_zh["locale"], "zh-cn");
    let dl1_zh_bytes = http_download_raw(s1_zh["download_url"].as_str().unwrap());
    assert_eq!(
        dl1_zh_bytes, dl1_bytes,
        "Language switch must serve the exact byte-for-byte bound report snapshot"
    );

    // Stop Share 1, unplug external power -> battery, advance clock +5s
    let stopped = call_rpc("stop_diagnostic_share", json!({}));
    assert_eq!(stopped["active"], false);
    for entry in util::children(dev_qr.sys.join("class/power_supply")) {
        if entry.join("online").exists() {
            fs::write(entry.join("online"), "0\n").unwrap();
        }
        if fs::read_to_string(entry.join("type")).is_ok_and(|t| t.trim() == "Battery") {
            fs::write(entry.join("status"), "Discharging\n").unwrap();
        }
    }
    fs::write(
        &qr_clock,
        r#"{"timestamp":1798550005.0,"monotonic":105.0,"boottime":105.0}"#,
    )
    .unwrap();

    // Share 2: Live 8/8 core bars + 2 gamepads on battery!
    let fe_live = json!({
        "locale": "en",
        "route": "qam",
        "frontend_probe": {
            "rendered_state": {
                "has_telemetry": true,
                "core_bars_count": 8,
                "raw_cores_w_count": 8,
                "gamepad_ids_and_models": [
                    {
                        "id": "deck:hidraw7",
                        "kind": "handheld_pc",
                        "handheld_model": "rog_xbox_ally_x",
                        "transport": "internal"
                    },
                    {
                        "id": "bt:<mac>",
                        "kind": "dualsense",
                        "handheld_model": null,
                        "transport": "bluetooth"
                    }
                ]
            }
        }
    });
    let s2 = call_rpc(
        "start_diagnostic_share",
        json!({ "ttl_seconds": 120, "locale": "en", "frontend_context": fe_live }),
    );
    assert_eq!(s2["active"], true);
    let dl2_bytes = http_download_raw(s2["download_url"].as_str().unwrap());
    let dl2: Value = serde_json::from_slice(&dl2_bytes).unwrap();
    assert_eq!(
        dl2["plugin_state"]["supply"], "battery",
        "Second QR share MUST reflect live unplugged battery state rather than stale external report"
    );
    let rs2 = &dl2["bug_troubleshooting"]["frontend"]["frontend_probe"]["rendered_state"];
    assert_eq!(rs2["has_telemetry"], true);
    assert_eq!(rs2["core_bars_count"], 8);
    assert_eq!(rs2["raw_cores_w_count"], 8);
    assert_eq!(rs2["gamepad_ids_and_models"].as_array().unwrap().len(), 2);
    assert_eq!(rs2["gamepad_ids_and_models"][0]["handheld_model"], "rog_xbox_ally_x");

    // Both QR shares MUST write ZERO diagnostic files to ~/Downloads or runtime/diagnostics!
    assert_eq!(fs::read_dir(&qr_downloads).unwrap().count(), 0, "QR share must never write to ~/Downloads");
    let qr_fb_dir = qr_runtime.join("diagnostics");
    assert!(
        !qr_fb_dir.exists() || fs::read_dir(&qr_fb_dir).unwrap().count() == 0,
        "QR share must never write to fallback runtime/diagnostics"
    );

    // P1-1: While Share 2 is STILL ACTIVE, perform an interleaved Local Export with a DIFFERENT frontend context (4/0, 0 pads),
    // then switch Share 2's language (`reuse_report: true`, `locale: "zh-cn"`).
    // Downloading Share 2 again MUST return the EXACT `dl2_bytes` of Share 2 (8/8, 2 pads), NEVER the local export!
    let fe_interleaved_export = json!({
        "locale": "en",
        "route": "local-export",
        "frontend_probe": {
            "rendered_state": {
                "has_telemetry": false,
                "core_bars_count": 4,
                "raw_cores_w_count": 0,
                "gamepad_ids_and_models": []
            }
        }
    });
    let exported = call_rpc(
        "generate_diagnostic_report",
        json!({ "locale": "en", "frontend_context": fe_interleaved_export }),
    );
    assert!(Path::new(exported["saved_path"].as_str().unwrap()).is_file());
    assert_eq!(fs::read_dir(&qr_downloads).unwrap().count(), 1);

    let s2_zh = call_rpc(
        "start_diagnostic_share",
        json!({
            "ttl_seconds": 120,
            "locale": "zh-cn",
            "frontend_context": { "locale": "zh-cn", "route": "lang-switch-after-export", "reuse_report": true }
        }),
    );
    assert_eq!(s2_zh["active"], true);
    assert_eq!(s2_zh["locale"], "zh-cn");
    let dl2_zh_bytes = http_download_raw(s2_zh["download_url"].as_str().unwrap());
    assert_eq!(
        dl2_zh_bytes, dl2_bytes,
        "P1-1: Interleaved local export MUST NOT overwrite active QR share report served after language switch"
    );

    let _ = call_rpc("stop_diagnostic_share", json!({}));
    drop(rpc_in);
    drop(rpc_out);
    let mut wait_status = 0i32;
    unsafe { libc::waitpid(pid, &mut wait_status, 0) };
}

#[test]
fn r5_closures_first_c6_server_tick_multipackage_cpu_gpu_clobber_guard_path_collisions_and_sensor_recovery() {
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpStream,
        os::fd::FromRawFd,
    };

    let triage_script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/triage-diag.py");
    let ingest_script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/ingest-diag-fixture.py");

    let make_v3_frame = |apu_mw: u32, gpu_mw: u32, cpu_mw: u32, mask: u16, core_mw: u16| -> Vec<u8> {
        let mut buf = vec![0u8; 264];
        buf[0..2].copy_from_slice(&(264u16).to_le_bytes());
        buf[2] = 3;
        buf[3] = 0;
        buf[120..124].copy_from_slice(&apu_mw.to_le_bytes());
        buf[124..128].copy_from_slice(&gpu_mw.to_le_bytes());
        buf[128..132].copy_from_slice(&u32::MAX.to_le_bytes());
        buf[132..136].copy_from_slice(&cpu_mw.to_le_bytes());
        for slot in 0..16usize {
            if (mask & (1u16 << slot)) != 0 {
                let off = 136 + slot * 2;
                buf[off..off + 2].copy_from_slice(&core_mw.to_le_bytes());
            }
        }
        buf
    };

    // --- 1. P1-6: Fresh real `server::serve` on 8-core Ally X with 6-active-core C6 mask `0x9c44` on VERY FIRST `fixture_tick` ---
    {
        let mut fx_c6: Value =
            serde_json::from_str(embedded_device_fixture("rog_xbox_ally_x_unplugged.json")).unwrap();
        let b64_9c44 = STANDARD.encode(make_v3_frame(11_500, 4_800, 4_800, 0x9c44, 800));
        fx_c6["gpu_metrics"]["raw_b64"] = json!(b64_9c44);
        fx_c6["sysfs_tree"]["class/drm/card0/device/gpu_metrics.raw_b64"] = json!(b64_9c44);
        let dev_c6 = materialize_device_fixture_from_json("ally_first_c6_9c44", &fx_c6.to_string());

        let home_c6 = dev_c6._root.join("home_c6");
        let dl_c6 = home_c6.join("Downloads");
        let steam_c6 = home_c6.join(".steam/steam");
        let rt_c6 = dev_c6._root.join("rt_c6");
        let clk_c6 = dev_c6._root.join("clock_c6.json");
        fs::create_dir_all(&dl_c6).unwrap();
        fs::create_dir_all(&steam_c6).unwrap();
        fs::create_dir_all(&rt_c6).unwrap();
        fs::write(&dev_c6._root.join("os-release"), "NAME=SteamOS\n").unwrap();
        fs::write(
            &clk_c6,
            r#"{"timestamp":1798600000.0,"monotonic":50.0,"boottime":50.0}"#,
        )
        .unwrap();

        let cfg_c6 = crate::engine::Config {
            runtime: rt_c6,
            settings: None,
            sys_root: dev_c6.sys.clone(),
            proc_root: dev_c6.proc.clone(),
            steam_root: steam_c6,
            plugin_root: dev_c6._root.clone(),
            fan_directory: dev_c6._root.join("fan_c6"),
            clock_file: Some(clk_c6),
            manual: true,
            max_bytes: 64 * 1024 * 1024,
        };

        let mut to_child = [0i32; 2];
        let mut from_child = [0i32; 2];
        assert_eq!(unsafe { libc::pipe(to_child.as_mut_ptr()) }, 0);
        assert_eq!(unsafe { libc::pipe(from_child.as_mut_ptr()) }, 0);
        let pid = unsafe { libc::fork() };
        assert!(pid >= 0);
        if pid == 0 {
            unsafe {
                libc::close(to_child[1]);
                libc::close(from_child[0]);
                libc::dup2(to_child[0], libc::STDIN_FILENO);
                libc::dup2(from_child[1], libc::STDOUT_FILENO);
                libc::close(to_child[0]);
                libc::close(from_child[1]);
            }
            let code = match crate::engine::Engine::new(cfg_c6).and_then(crate::server::serve) {
                Ok(()) => 0,
                Err(_) => 1,
            };
            unsafe { libc::_exit(code) };
        }
        unsafe {
            libc::close(to_child[0]);
            libc::close(from_child[1]);
        }
        let mut rpc_in = unsafe { fs::File::from_raw_fd(to_child[1]) };
        let mut rpc_out = BufReader::new(unsafe { fs::File::from_raw_fd(from_child[0]) });
        let mut next_id = 1u64;
        let mut call_rpc = |method: &str, params: Value| -> Value {
            let id = next_id;
            next_id += 1;
            let req = json!({ "id": id, "method": method, "params": params });
            writeln!(rpc_in, "{req}").unwrap();
            rpc_in.flush().unwrap();
            let mut line = String::new();
            loop {
                line.clear();
                let n = rpc_out.read_line(&mut line).unwrap();
                assert!(n > 0, "EOF awaiting {method}");
                let msg: Value = serde_json::from_str(line.trim()).unwrap();
                if msg.get("id").and_then(Value::as_u64) == Some(id) {
                    assert!(msg.get("error").is_none_or(Value::is_null), "RPC {method} failed: {msg}");
                    return msg["result"].clone();
                }
            }
        };

        // First `fixture_tick` on cold-started backend with 0x9c44 (6 active cores on 8-core CPU)
        let snap1 = call_rpc("fixture_tick", json!({}));
        let cores1 = snap1["power_flow"]["cores_w"].as_array().unwrap();
        assert_eq!(
            cores1.len(),
            8,
            "P1-6: First v3 frame with 6 active cores (0x9c44) on 8-core CPU MUST emit 8 core slots: {cores1:?}"
        );
        assert_eq!(
            cores1.iter().filter(|v| v.as_f64() == Some(0.8)).count(),
            6,
            "6 observed active cores must report 0.8W"
        );
        assert_eq!(
            cores1.iter().filter(|v| v.as_f64() == Some(0.0)).count(),
            2,
            "2 sleeping C6 cores must report 0.0W without fabricating non-zero power"
        );

        let pads_list = call_rpc("list_gamepads", json!({}));
        assert!(!pads_list["devices"].as_array().unwrap().is_empty());
        let fe_c6 = json!({
            "locale": "en",
            "route": "temperature",
            "frontend_probe": {
                "rendered_state": {
                    "has_telemetry": true,
                    "device_variant": "rog_xbox_ally_x",
                    "core_bars_count": 8,
                    "raw_cores_w_count": 8,
                    "gamepad_ids_and_models": [
                        {
                            "id": pads_list["devices"][0]["id"],
                            "kind": pads_list["devices"][0]["kind"],
                            "handheld_model": pads_list["devices"][0]["handheld_model"],
                            "transport": pads_list["devices"][0]["transport"]
                        }
                    ]
                }
            }
        });
        let share = call_rpc(
            "start_diagnostic_share",
            json!({ "ttl_seconds": 120, "locale": "en", "frontend_context": fe_c6 }),
        );
        let dl_url = share["download_url"].as_str().unwrap();
        let stripped = dl_url.strip_prefix("http://127.0.0.1:").unwrap();
        let (port_str, path_rest) = stripped.split_once('/').unwrap();
        let port: u16 = port_str.parse().unwrap();
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(
            stream,
            "GET /{path_rest} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
        )
        .unwrap();
        let mut resp = Vec::new();
        stream.read_to_end(&mut resp).unwrap();
        let split_pos = resp.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        let body = &resp[split_pos + 4..];
        let rep_doc: Value = serde_json::from_slice(body).unwrap();
        assert_eq!(rep_doc["platform"]["physical_cores"], 8);
        assert_eq!(
            rep_doc["plugin_state"]["power_summary"]["power_flow"]["cores_w"]
                .as_array()
                .unwrap()
                .len(),
            8
        );
        let dec = rep_doc["sysfs_tree"]["class/drm/card0/device/gpu_metrics.decoded"]
            .as_str()
            .unwrap();
        assert!(dec.contains("active_cores=6 "), "Expected active_cores=6 in {dec}");
        assert!(dec.contains("v3_observed_nonzero_mask=0x9c44"), "Expected 0x9c44 in {dec}");

        if triage_script.is_file() {
            let rep_path = dev_c6._root.join("first_c6_9c44_report.json");
            fs::write(&rep_path, body).unwrap();
            let tri_out = std::process::Command::new("python3")
                .arg(&triage_script)
                .arg(&rep_path)
                .arg("--json")
                .output()
                .unwrap();
            assert!(
                tri_out.status.success(),
                "P1-6 first-sample 6-active C6 report must pass triage CLEAN (exit 0): {}",
                String::from_utf8_lossy(&tri_out.stdout)
            );
        }

        let _ = call_rpc("stop_diagnostic_share", json!({}));
        drop(rpc_in);
        drop(rpc_out);
        let mut st = 0i32;
        unsafe { libc::waitpid(pid, &mut st, 0) };
    }

    // --- 2. P1-7: Dual-package CPU (2 packages x 4 cores, core_id 0..3 in both packages => 8 physical cores)
    // collect -> triage CLEAN -> ingest -> materialize -> recapture -> physical_cores == 8 & triage CLEAN ---
    {
        let fx_2pkg = json!({
            "expected_supply": "battery",
            "platform": {
                "arch": "x86_64",
                "dmi": {
                    "sys_vendor": "DualSocketVendor",
                    "board_name": "DS8_BOARD",
                    "product_name": "Dual Package 8C"
                },
                "cpu_model": "Dual-Package 8-Core Processor",
                "cpu_cores": 8,
                "physical_cores": 8,
                "cpu_core_ids": [[0,0],[1,1],[2,2],[3,3],[4,0],[5,1],[6,2],[7,3]],
                "cpu_package_ids": [[0,0],[1,0],[2,0],[3,0],[4,1],[5,1],[6,1],[7,1]]
            },
            "sysfs_tree": {
                "class/power_supply/AC0/type": "Mains",
                "class/power_supply/AC0/online": "0",
                "class/power_supply/BAT0/type": "Battery",
                "class/power_supply/BAT0/status": "Discharging",
                "class/power_supply/BAT0/capacity": "85",
                "class/power_supply/BAT0/voltage_now": "15400000",
                "class/power_supply/BAT0/power_now": "16000000",
                "class/hwmon/hwmon0/name": "coretemp",
                "class/hwmon/hwmon0/temp1_label": "Package id 0",
                "class/hwmon/hwmon0/temp1_input": "47000",
                "class/hwmon/hwmon0/fan1_input": "1500"
            }
        });
        let dev1 = materialize_device_fixture_from_json("dual_pkg_initial", &fx_2pkg.to_string());
        let clk = ClockReading { timestamp: 1_798_610_000.0, monotonic: 40.0, boottime: 40.0 };
        let mut tel1 = Telemetry::new(&dev1.sys);
        let ec1 = ECInput::new(&dev1.sys);
        let (mut samp1, flow1) = power_flow::read_flow(&mut tel1, &ec1, clk);
        samp1["apu_w"] = json!(16.0);
        assert_eq!(flow1["cores_w"].as_array().unwrap().len(), 8);

        let os1 = dev1._root.join("os-release");
        fs::write(&os1, "NAME=SteamOS\n").unwrap();
        let cfg1 = crate::engine::Config {
            runtime: dev1._root.join("rt1"),
            settings: None,
            sys_root: dev1.sys.clone(),
            proc_root: dev1.proc.clone(),
            steam_root: dev1._root.join("steam1"),
            plugin_root: dev1._root.clone(),
            fan_directory: dev1._root.join("fan1"),
            clock_file: None,
            manual: true,
            max_bytes: 64 * 1024 * 1024,
        };
        let mut pi1 = PowerInfo::default();
        let mut cmd1 = fixture_command_runner_at(&dev1.fixture, &dev1.sys, clk.timestamp);
        let pinfo_v1 = pi1.read(&mut tel1, clk, false, &mut cmd1).unwrap();
        let ctx1 = crate::diagnostics::DiagnosticRuntimeContext {
            locale: "en".into(),
            power_info: pinfo_v1,
            power_flow: flow1,
            hardware_topology: topology::collect_with(&dev1.sys, &dev1.proc, clk.timestamp, &mut cmd1),
            ..Default::default()
        };
        let rep1 = crate::diagnostics::collect_report_with_options(
            &cfg1,
            &os1,
            &dev1._root.join("dl1"),
            &samp1,
            &tel1.thermal.snapshot(),
            &json!({}),
            "recording",
            None,
            clk.timestamp,
            &ctx1,
            false,
            None,
        )
        .unwrap();
        let doc1: Value = serde_json::from_slice(&rep1.json_bytes).unwrap();
        assert_eq!(doc1["platform"]["physical_cores"], 8);
        assert_eq!(
            doc1["platform"]["cpu_package_ids"],
            json!([[0,0],[1,0],[2,0],[3,0],[4,1],[5,1],[6,1],[7,1]])
        );

        let replayed_json = if ingest_script.is_file() {
            let rep1_file = dev1._root.join("dual_pkg_rep1.json");
            let ing_file = dev1._root.join("dual_pkg_ingested.json");
            fs::write(&rep1_file, &rep1.json_bytes).unwrap();
            let ing_out = std::process::Command::new("python3")
                .arg(&ingest_script)
                .arg(&rep1_file)
                .arg("--out")
                .arg(&ing_file)
                .output()
                .unwrap();
            assert!(
                ing_out.status.success(),
                "Dual-package report must pass triage + ingest cleanly: {}{}",
                String::from_utf8_lossy(&ing_out.stdout),
                String::from_utf8_lossy(&ing_out.stderr)
            );
            fs::read_to_string(&ing_file).unwrap()
        } else {
            json!({
                "expected_supply": "battery",
                "platform": doc1["platform"].clone(),
                "device_capabilities": doc1["device_capabilities"].clone(),
                "sysfs_tree": doc1["sysfs_tree"].clone(),
            })
            .to_string()
        };

        let dev2 = materialize_device_fixture_from_json("dual_pkg_replayed", &replayed_json);
        assert_eq!(
            crate::telemetry::count_physical_cpu_cores(&dev2.sys, Some(&dev2.proc)),
            Some(8),
            "P1-7: Re-materialized dual-package fixture MUST preserve all 8 physical cores"
        );
        let mut tel2 = Telemetry::new(&dev2.sys);
        let ec2 = ECInput::new(&dev2.sys);
        let (mut samp2, flow2) = power_flow::read_flow(&mut tel2, &ec2, clk);
        samp2["apu_w"] = json!(16.0);
        assert_eq!(flow2["cores_w"].as_array().unwrap().len(), 8);
        let os2 = dev2._root.join("os-release");
        fs::write(&os2, "NAME=SteamOS\n").unwrap();
        let cfg2 = crate::engine::Config {
            runtime: dev2._root.join("rt2"),
            settings: None,
            sys_root: dev2.sys.clone(),
            proc_root: dev2.proc.clone(),
            steam_root: dev2._root.join("steam2"),
            plugin_root: dev2._root.clone(),
            fan_directory: dev2._root.join("fan2"),
            clock_file: None,
            manual: true,
            max_bytes: 64 * 1024 * 1024,
        };
        let mut pi2 = PowerInfo::default();
        let mut cmd2 = fixture_command_runner_at(&dev2.fixture, &dev2.sys, clk.timestamp);
        let pinfo_v2 = pi2.read(&mut tel2, clk, false, &mut cmd2).unwrap();
        let ctx2 = crate::diagnostics::DiagnosticRuntimeContext {
            locale: "en".into(),
            power_info: pinfo_v2,
            power_flow: flow2,
            hardware_topology: topology::collect_with(&dev2.sys, &dev2.proc, clk.timestamp, &mut cmd2),
            ..Default::default()
        };
        let rep2 = crate::diagnostics::collect_report_with_options(
            &cfg2,
            &os2,
            &dev2._root.join("dl2"),
            &samp2,
            &tel2.thermal.snapshot(),
            &json!({}),
            "recording",
            None,
            clk.timestamp,
            &ctx2,
            false,
            None,
        )
        .unwrap();
        if triage_script.is_file() {
            let rep2_file = dev2._root.join("dual_pkg_rep2.json");
            fs::write(&rep2_file, &rep2.json_bytes).unwrap();
            let tri2 = std::process::Command::new("python3")
                .arg(&triage_script)
                .arg(&rep2_file)
                .arg("--json")
                .output()
                .unwrap();
            assert!(
                tri2.status.success(),
                "P1-7 recaptured dual-package report must pass triage CLEAN (exit 0): {}",
                String::from_utf8_lossy(&tri2.stdout)
            );
        }
    }

    // --- 3. P1-5 & P1-9: Authoritative 18.5W raw_b64 vs decodable 12.304W plain sysfs gpu_metrics string + CPU core_id clobber guard ---
    {
        let auth_18w = make_v3_frame(18_500, 9_200, 7_400, 0xdc54, 925);
        // Build a 263-byte ASCII string whose `format!("{s}\n")` would form a valid 264-byte v3.0 frame with APU = 12,304 mW (0x3010 = "\x100\x00\x00" -> use printable ASCII 0x30303030 = 808464432 or craft valid ASCII bytes: 264 = 0x0108, non-UTF8 isn't needed if ASCII printable; e.g. size=264 -> bytes [0x08, 0x01, 0x03, 0x00] are valid UTF-8 ASCII control chars, and 12_304 = 0x00003010 -> [0x10, 0x30, 0x00, 0x00], ALL valid UTF-8!)
        let mut mutrogue_vec = make_v3_frame(12_304, 5_136, 4_112, 0xdc54, 513);
        mutrogue_vec[128..132].fill(0);
        let rogue_263_str = String::from_utf8(mutrogue_vec[..263].to_vec())
            .expect("263-byte rogue v3 frame must be valid UTF-8");
        let rogue_with_nl = format!("{rogue_263_str}\n");
        assert_eq!(rogue_with_nl.len(), 264);
        let rogue_decoded = crate::metrics::decode_gpu_metrics(rogue_with_nl.as_bytes())
            .expect("Rogue 264B string+newline must genuinely decode as v3.0 gpu_metrics");
        assert_eq!(rogue_decoded.apu_w, Some(12.304));

        let mut fx_conflict: Value =
            serde_json::from_str(embedded_device_fixture("rog_xbox_ally_x_plugged.json")).unwrap();
        let auth_b64 = STANDARD.encode(&auth_18w);
        fx_conflict["gpu_metrics"] = json!({
            "raw_source": "captured_sysfs",
            "raw_b64": auth_b64,
        });
        fx_conflict["sysfs_tree"]["class/drm/card0/device/gpu_metrics.raw_b64"] = json!(auth_b64);
        fx_conflict["sysfs_tree"]["class/drm/card0/device/gpu_metrics.raw_source"] =
            json!("captured_sysfs");
        // Inject conflicting plain sysfs keys targeting authoritative gpu_metrics binary AND CPU core_id!
        fx_conflict["sysfs_tree"]["class/drm/card0/device/gpu_metrics"] = json!(rogue_263_str);
        fx_conflict["platform"]["cpu_core_ids"] =
            json!([[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8]]);
        fx_conflict["sysfs_tree"]["devices/system/cpu/cpu0/topology/core_id"] = json!("77");

        // (a) Direct Rust materialization MUST protect both authoritative 18.5W gpu_metrics AND core_id=1!
        let dev_direct =
            materialize_device_fixture_from_json("p1_5_direct_guard", &fx_conflict.to_string());
        assert_eq!(
            fs::read(dev_direct.sys.join("class/drm/card0/device/gpu_metrics")).unwrap(),
            auth_18w,
            "P1-5: Plain sysfs_tree gpu_metrics key must NEVER overwrite authoritative raw_b64 frame"
        );
        assert_eq!(
            crate::metrics::decode_gpu_metrics(
                &fs::read(dev_direct.sys.join("class/drm/card0/device/gpu_metrics")).unwrap()
            )
            .unwrap()
            .apu_w,
            Some(18.5)
        );
        assert_eq!(
            fs::read_to_string(
                dev_direct
                    .sys
                    .join("class/drm/card0/device/gpu_metrics.raw_source")
            )
            .unwrap()
            .trim(),
            "captured_sysfs"
        );
        assert_eq!(
            fs::read_to_string(
                dev_direct
                    .sys
                    .join("devices/system/cpu/cpu0/topology/core_id")
            )
            .unwrap()
            .trim(),
            "1",
            "P1-9: Plain sysfs_tree topology key must NEVER overwrite cpu_core_ids core_id=1 with 77"
        );

        // (b) Through official Python `ingest-diag-fixture.py` -> Rust materialization -> real recapture!
        if ingest_script.is_file() {
        let in_conflict = dev_direct._root.join("conflict_in.json");
        let out_conflict = dev_direct._root.join("conflict_ingested.json");
        fs::write(&in_conflict, fx_conflict.to_string()).unwrap();
        let ing_res = std::process::Command::new("python3")
            .arg(&ingest_script)
            .arg(&in_conflict)
            .arg("--out")
            .arg(&out_conflict)
            .arg("--skip-audit")
            .output()
            .unwrap();
        assert!(
            ing_res.status.success(),
            "Ingest of conflict bundle failed: {}",
            String::from_utf8_lossy(&ing_res.stderr)
        );
        let dev_after_ing = materialize_device_fixture_from_json(
            "p1_5_after_ingest",
            &fs::read_to_string(&out_conflict).unwrap(),
        );
        let clk_c = ClockReading { timestamp: 1_798_620_000.0, monotonic: 60.0, boottime: 60.0 };
        let mut tel_c = Telemetry::new(&dev_after_ing.sys);
        let ec_c = ECInput::new(&dev_after_ing.sys);
        let (samp_c, flow_c) = power_flow::read_flow(&mut tel_c, &ec_c, clk_c);
        assert_eq!(samp_c["apu_w"], 18.5);
        let os_c = dev_after_ing._root.join("os-release");
        fs::write(&os_c, "NAME=SteamOS\n").unwrap();
        let cfg_c = crate::engine::Config {
            runtime: dev_after_ing._root.join("rt_c"),
            settings: None,
            sys_root: dev_after_ing.sys.clone(),
            proc_root: dev_after_ing.proc.clone(),
            steam_root: dev_after_ing._root.join("steam_c"),
            plugin_root: dev_after_ing._root.clone(),
            fan_directory: dev_after_ing._root.join("fan_c"),
            clock_file: None,
            manual: true,
            max_bytes: 64 * 1024 * 1024,
        };
        let mut pi_c = PowerInfo::default();
        let mut cmd_c = fixture_command_runner_at(&dev_after_ing.fixture, &dev_after_ing.sys, clk_c.timestamp);
        let pinfo_c = pi_c.read(&mut tel_c, clk_c, false, &mut cmd_c).unwrap();
        let pads_c = gamepad_tester::GamepadTesterService::new(
            dev_after_ing.sys.clone(),
            dev_after_ing.dev.clone(),
        )
        .list_devices();
        let ctx_c = crate::diagnostics::DiagnosticRuntimeContext {
            locale: "en".into(),
            power_info: pinfo_c,
            power_flow: flow_c,
            gamepads: pads_c,
            hardware_topology: topology::collect_with(
                &dev_after_ing.sys,
                &dev_after_ing.proc,
                clk_c.timestamp,
                &mut cmd_c,
            ),
            ..Default::default()
        };
        let recap = crate::diagnostics::collect_report_with_options(
            &cfg_c,
            &os_c,
            &dev_after_ing._root.join("dl_c"),
            &samp_c,
            &tel_c.thermal.snapshot(),
            &json!({}),
            "recording",
            None,
            clk_c.timestamp,
            &ctx_c,
            false,
            None,
        )
        .unwrap();
        let recap_doc: Value = serde_json::from_slice(&recap.json_bytes).unwrap();
        assert_eq!(
            recap_doc["sysfs_tree"]["class/drm/card0/device/gpu_metrics.raw_b64"].as_str(),
            Some(auth_b64.as_str())
        );
        assert_eq!(
            recap_doc["sysfs_tree"]["class/drm/card0/device/gpu_metrics.raw_source"],
            "captured_sysfs"
        );
        assert!(
            recap_doc["sysfs_tree"]["class/drm/card0/device/gpu_metrics.decoded"]
                .as_str()
                .unwrap()
                .contains("apu_w=18.500")
        );
        assert_eq!(recap_doc["platform"]["cpu_core_ids"][0], json!([0, 1]));
        }
    }

    // --- 4. P1-9: File/directory target collisions & >255-byte segments rejected cleanly by `validate_fixture_paths` ---
    {
        let base_fx: Value =
            serde_json::from_str(embedded_device_fixture("rog_xbox_ally_x_plugged.json")).unwrap();

        let mut fx_col1 = base_fx.clone();
        fx_col1["sysfs_tree"]["class/drm/card0/device/vendor"] = json!("0x1002");
        fx_col1["sysfs_tree"]["class/drm/card0/device/vendor/value"] = json!("1");
        assert!(validate_fixture_paths(&fx_col1).is_err());

        let mut fx_col2 = base_fx.clone();
        fx_col2["sysfs_tree"]["class/drm/card0/device/vendor"] = json!("0x1002");
        fx_col2["sysfs_tree"]["class/drm/card0/device/vendor/value.raw_b64"] = json!("YQ==");
        assert!(validate_fixture_paths(&fx_col2).is_err());

        let mut fx_long_seg = base_fx.clone();
        let seg256 = "a".repeat(256);
        fx_long_seg["sysfs_tree"][format!("class/drm/card0/device/{seg256}")] = json!("1");
        assert!(validate_fixture_paths(&fx_long_seg).is_err());

        let mut fx_long_derived_src = base_fx.clone();
        // 246 + ".raw_b64" = 254 <= 255, but derived `.raw_source` is 246 + 11 = 257 > 255!
        let seg246 = "b".repeat(246);
        fx_long_derived_src["sysfs_tree"][format!("class/drm/card0/device/{seg246}.raw_b64")] =
            json!("YQ==");
        assert!(validate_fixture_paths(&fx_long_derived_src).is_err());

        let mut fx_dev_col = base_fx.clone();
        fx_dev_col["device_capabilities"]["input_and_imu"]["hidraw"] =
            json!([{"node": "input", "hid_id": "0003:00000B05:00001B4C"}]);
        assert!(validate_fixture_paths(&fx_dev_col).is_err());
    }
}
