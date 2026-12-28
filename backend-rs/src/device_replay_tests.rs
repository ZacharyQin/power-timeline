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
    for seg in rel.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(format!("Traversal or empty path segment rejected: {rel:?}"));
        }
        if !seg.chars().all(|c| {
            c.is_ascii_alphanumeric()
                || matches!(c, '_' | '-' | '.' | ':' | '@' | '<' | '>' | '(' | ')')
        }) {
            return Err(format!("Unsafe character in fixture path segment {seg:?} ({rel:?})"));
        }
    }
    if !allowed_prefixes.is_empty() && !allowed_prefixes.iter().any(|p| rel.starts_with(p)) {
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

fn safe_join_under<'a>(root: &Path, rel: &'a str, allowed_prefixes: &[&str]) -> PathBuf {
    validate_relative_fixture_path(rel, allowed_prefixes)
        .unwrap_or_else(|e| panic!("{e}"));
    let target = root.join(rel);
    assert_no_symlink_ancestors(root, &target);
    target
}

pub fn populate_virtual_roots(sys: &Path, proc: &Path, dev: &Path, fixture: &Value) {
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

    // 2. Multi-core /proc/cpuinfo & /proc/meminfo + cpu_core_ids topology
    let cpu_model = fixture["platform"]["cpu_model"]
        .as_str()
        .unwrap_or("Unknown CPU");
    let logical_cores = fixture["platform"]["cpu_cores"]
        .as_u64()
        .unwrap_or(1)
        .clamp(1, 64) as usize;
    let phys_cores_opt = fixture["platform"]["physical_cores"]
        .as_u64()
        .map(|n| n.clamp(1, 64) as usize);
    let mut cpuinfo = String::new();
    for idx in 0..logical_cores {
        let core_id = phys_cores_opt.map(|p| idx % p).unwrap_or(idx);
        cpuinfo.push_str(&format!(
            "processor\t: {idx}\nmodel name\t: {cpu_model}\nphysical id\t: 0\ncore id\t\t: {core_id}\n\n"
        ));
    }
    fs::write(proc.join("cpuinfo"), cpuinfo).unwrap();

    if let Some(core_pairs) = fixture["platform"]["cpu_core_ids"].as_array() {
        for pair in core_pairs {
            if let Some(arr) = pair.as_array()
                && arr.len() == 2
                && let (Some(logical), Some(core_id)) = (arr[0].as_u64(), arr[1].as_u64())
            {
                let topo_dir = sys.join(format!("devices/system/cpu/cpu{logical}/topology"));
                fs::create_dir_all(&topo_dir).unwrap();
                fs::write(topo_dir.join("core_id"), format!("{core_id}\n")).unwrap();
                fs::write(topo_dir.join("physical_package_id"), "0\n").unwrap();
            }
        }
    } else if let Some(phys) = phys_cores_opt {
        for idx in 0..logical_cores {
            let topo_dir = sys.join(format!("devices/system/cpu/cpu{idx}/topology"));
            fs::create_dir_all(&topo_dir).unwrap();
            fs::write(topo_dir.join("core_id"), format!("{}\n", idx % phys)).unwrap();
            fs::write(topo_dir.join("physical_package_id"), "0\n").unwrap();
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
    // so lossy `.decoded` synthesis NEVER overwrites real or fixture-supplied raw bytes!
    if let Some(raw_b64) = fixture["gpu_metrics"]["raw_b64"].as_str()
        && let Ok(bytes) = STANDARD.decode(raw_b64.trim())
        && !bytes.is_empty()
    {
        let bin_target =
            safe_join_under(sys, "class/drm/card0/device/gpu_metrics", &ALLOWED_SYSFS_PREFIXES);
        if let Some(p) = bin_target.parent() {
            fs::create_dir_all(p).unwrap();
        }
        fs::write(&bin_target, bytes).unwrap();
        if let Some(src) = fixture["gpu_metrics"]["raw_source"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let src_target = safe_join_under(
                sys,
                "class/drm/card0/device/gpu_metrics.raw_source",
                &ALLOWED_SYSFS_PREFIXES,
            );
            fs::write(src_target, format!("{src}\n")).unwrap();
        }
    }
    if let Some(tree) = fixture["sysfs_tree"].as_object() {
        for (rel, val) in tree {
            validate_relative_fixture_path(rel, &ALLOWED_SYSFS_PREFIXES)
                .unwrap_or_else(|e| panic!("{e}"));
            let Some(s) = val.as_str() else { continue };
            if let Some(bin_rel) = rel.strip_suffix(".raw_b64") {
                let target = safe_join_under(sys, bin_rel, &ALLOWED_SYSFS_PREFIXES);
                if !target.exists()
                    && let Ok(bytes) = STANDARD.decode(s.trim())
                    && !bytes.is_empty()
                {
                    if let Some(p) = target.parent() {
                        fs::create_dir_all(p).unwrap();
                    }
                    fs::write(&target, bytes).unwrap();
                }
                continue;
            }
            if rel.ends_with("/gpu_metrics.raw_source") {
                let trimmed = s.trim();
                if !trimmed.is_empty() {
                    let target = safe_join_under(sys, rel, &ALLOWED_SYSFS_PREFIXES);
                    if !target.exists() {
                        if let Some(p) = target.parent() {
                            fs::create_dir_all(p).unwrap();
                        }
                        fs::write(&target, format!("{trimmed}\n")).unwrap();
                    }
                }
                continue;
            }
            let target = safe_join_under(sys, rel, &ALLOWED_SYSFS_PREFIXES);
            if let Some(p) = target.parent() {
                fs::create_dir_all(p).unwrap();
            }
            fs::write(&target, format!("{s}\n")).unwrap();
        }
        // Pass 2: Fallback synthesis from `.decoded` ONLY when no valid `raw_b64` existed anywhere
        for (rel, val) in tree {
            if let Some(card_prefix) = rel.strip_suffix("/gpu_metrics.decoded")
                && let Some(s) = val.as_str()
            {
                let bin_rel = format!("{card_prefix}/gpu_metrics");
                let bin_target = safe_join_under(sys, &bin_rel, &ALLOWED_SYSFS_PREFIXES);
                if !bin_target.exists()
                    && let Some(synth) = synthesize_v3_metrics_from_decoded(s)
                {
                    if let Some(p) = bin_target.parent() {
                        fs::create_dir_all(p).unwrap();
                    }
                    fs::write(&bin_target, synth).unwrap();
                    let src_rel = format!("{card_prefix}/gpu_metrics.raw_source");
                    let src_target = safe_join_under(sys, &src_rel, &ALLOWED_SYSFS_PREFIXES);
                    if !src_target.exists() {
                        fs::write(&src_target, "synthetic_v3\n").unwrap();
                    }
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
            let Some(node) = u["node"].as_str() else { continue };
            assert_safe_node_name(node, "usb_node");
            let busnum = u["busnum"]
                .as_u64()
                .or_else(|| node.split_once('-').and_then(|(b, _)| b.parse::<u64>().ok()));
            if let (Some(pci), Some(bus)) = (u["pci_controller"].as_str(), busnum) {
                assert_safe_node_name(pci, "pci_controller");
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
    if let Some(bat_paths) = fixture["device_capabilities"]["battery_paths"].as_object() {
        for (bat_name, info) in bat_paths {
            assert_safe_node_name(bat_name, "battery_paths_key");
            if let Some(dp) = info["device_path"].as_str() {
                validate_relative_fixture_path(dp, &ALLOWED_BATTERY_DEVICE_PREFIXES)
                    .unwrap_or_else(|e| panic!("{e}"));
            }
            if let Some(acpi) = info["acpi_node"].as_str() {
                assert_safe_node_name(acpi, "battery_acpi_node");
            }
        }
    }
    if let Some(up_devs) = fixture["dbus_probes"]["upower"]["devices"].as_array() {
        for item in up_devs {
            if let Some(tok) = item.as_str() {
                validate_upower_device_token(tok)
                    .unwrap_or_else(|e| panic!("Unsafe UPower device token in fixture: {e}"));
            }
        }
    }
    if let Some(up_props) = fixture["dbus_probes"]["upower"]["properties"].as_object() {
        for (tok, props) in up_props {
            validate_upower_device_token(tok)
                .unwrap_or_else(|e| panic!("Unsafe UPower property key in fixture: {e}"));
            if let Some(np) = props["NativePath"].as_str() {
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
            let (upower_type, native_name) =
                validate_upower_device_token(dev_token).map_err(Error)?;
            let known_devs = fixture["dbus_probes"]["upower"]["devices"]
                .as_array()
                .map(|arr| arr.iter().any(|d| d.as_str() == Some(dev_token)))
                .unwrap_or(false);
            if !known_devs {
                return Err(Error("unknown_upower_object".into()));
            }
            let override_props = &fixture["dbus_probes"]["upower"]["properties"][dev_token];
            let psy_rel = format!("class/power_supply/{native_name}");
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
                    "NativePath" => {
                        let np = if let Some(ov) = override_props["NativePath"].as_str() {
                            validate_single_node_identifier(ov).map_err(Error)?
                        } else {
                            native_name.as_str()
                        };
                        format!("s \"{np}\"")
                    }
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
        assert!(fallback_pads[0].capabilities.qam_button);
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
            |sys_dir: &Path, fx: &Value, clk: ClockReading, live_tel: &Telemetry, live_info: &Value, phase: &str| {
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
            let info = pinfo.read(&mut telem, clk, true, &mut cmd).unwrap();
            assert_eq!(info["adapter"]["protocol"], "PD");
            if prefix == "rog_xbox_ally_x" {
                assert_eq!(info["adapter"]["current_a"], 3.0);
                assert_eq!(info["thermals"]["fan_rpm"], 3800);
                assert_eq!(info["thermals"]["chip_c"], 43.0);
                assert_eq!(info["thermals"]["wireless_c"], 48.0);
                assert_eq!(info["thermals"]["ssd_c"], 41.85);
            }
            assert_matches_fresh_hardware(&dev.sys, &plugged_val, clk, &telem, &info, "Phase 1 plugged");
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
            let info = pinfo.read(&mut telem, clk, true, &mut cmd).unwrap();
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
            assert_matches_fresh_hardware(&dev.sys, &unplugged_val, clk, &telem, &info, "Phase 2 <30s unplug");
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
            let info = pinfo.read(&mut telem, clk, true, &mut cmd).unwrap();
            if prefix == "rog_xbox_ally_x" {
                assert_eq!(info["thermals"]["fan_rpm"], 3800, "110s first resume frame fan_rpm must match shifted hwmon8");
                assert_eq!(info["thermals"]["chip_c"], 42.0, "110s first resume frame chip_c must match shifted hwmon11");
                assert_eq!(info["thermals"]["wireless_c"], 48.0, "110s first resume frame wireless_c must match shifted hwmon12");
                assert_eq!(info["thermals"]["ssd_c"], 42.85, "110s first resume frame ssd_c must match shifted hwmon5");
            }
            assert_matches_fresh_hardware(&dev.sys, &unplugged_val, clk, &telem, &info, "Phase 3 first resume frame (110s)");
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
            let info = pinfo.read(&mut telem, clk, true, &mut cmd).unwrap();
            assert_eq!(info["adapter"]["protocol"], "PD");
            if prefix == "rog_xbox_ally_x" {
                assert_eq!(info["adapter"]["current_a"], 3.0);
                assert_eq!(info["thermals"]["fan_rpm"], 3800);
                assert_eq!(info["thermals"]["chip_c"], 43.0);
                assert_eq!(info["thermals"]["wireless_c"], 48.0);
                assert_eq!(info["thermals"]["ssd_c"], 41.85, "115s re-plug ssd_c must be 41.85C nvme, never 46.875C k10temp");
            }
            assert_matches_fresh_hardware(&dev.sys, &plugged_val, clk, &telem, &info, "Phase 4 <30s re-plug");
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
