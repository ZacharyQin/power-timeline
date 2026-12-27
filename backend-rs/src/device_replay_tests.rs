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
    buf[124..128].copy_from_slice(&to_mw_u32("cpu_w").to_le_bytes());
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
    buf[132..136].copy_from_slice(&to_mw_u32("gpu_w").to_le_bytes());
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

    // 3. sysfs_tree + lossless gpu_metrics.raw_b64 decoding
    if let Some(tree) = fixture["sysfs_tree"].as_object() {
        for (rel, val) in tree {
            let Some(s) = val.as_str() else { continue };
            if let Some(bin_rel) = rel.strip_suffix(".raw_b64") {
                if let Ok(bytes) = STANDARD.decode(s.trim()) {
                    let target = sys.join(bin_rel);
                    if let Some(p) = target.parent() {
                        fs::create_dir_all(p).unwrap();
                    }
                    fs::write(&target, bytes).unwrap();
                }
                continue;
            }
            let target = sys.join(rel);
            if let Some(p) = target.parent() {
                fs::create_dir_all(p).unwrap();
            }
            fs::write(&target, format!("{s}\n")).unwrap();
        }
        for (rel, val) in tree {
            if let Some(card_prefix) = rel.strip_suffix("/gpu_metrics.decoded")
                && let Some(s) = val.as_str()
            {
                let bin_target = sys.join(format!("{card_prefix}/gpu_metrics"));
                if !bin_target.exists()
                    && let Some(synth) = synthesize_v3_metrics_from_decoded(s)
                {
                    if let Some(p) = bin_target.parent() {
                        fs::create_dir_all(p).unwrap();
                    }
                    fs::write(&bin_target, synth).unwrap();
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

fn fixture_command_runner<'a>(fixture: &'a Value) -> impl FnMut(&[String]) -> Result<String> + 'a {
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
            let paths: Vec<String> = devs
                .iter()
                .filter_map(|d| d.as_str())
                .map(|d| format!("\"/org/freedesktop/UPower/devices/{d}\""))
                .collect();
            return Ok(format!("ao {} {}\n", paths.len(), paths.join(" ")));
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

        let mut cmd = fixture_command_runner(&dev.fixture);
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

        let mut cmd = fixture_command_runner(&dev.fixture);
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

        let mut cmd = fixture_command_runner(&dev.fixture);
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
        let mut cmd = fixture_command_runner(&dev.fixture);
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

        let mut telem = Telemetry::new(&dev.sys);
        let sample = telem.read(clock);
        assert_eq!(sample["supply"], "external");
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
    }

    // 2. Real ROG Xbox Ally X (unplugged: offline USBC000:001 retains stale 3A + [PD], must NOT leak!)
    {
        let dev = materialize_device_fixture("rog_xbox_ally_x_unplugged.json");
        assert!(crate::hid_watch::find_deck_hidraw(&dev.sys, &dev.dev).is_some());

        let mut cmd = fixture_command_runner(&dev.fixture);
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
        let mut cmd = fixture_command_runner(&dev.fixture);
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

#[test]
fn same_instance_hot_plug_unplug_transition_leaves_zero_stale_state() {
    let plugged_raw = embedded_device_fixture("rog_xbox_ally_x_plugged.json");
    let unplugged_raw = embedded_device_fixture("rog_xbox_ally_x_unplugged.json");
    let unplugged_val: Value = serde_json::from_str(unplugged_raw).unwrap();
    let plugged_val: Value = serde_json::from_str(plugged_raw).unwrap();

    let dev = materialize_device_fixture_from_json("rog_xbox_ally_x_transition", plugged_raw);
    let mut telem = Telemetry::new(&dev.sys);
    let mut pinfo = PowerInfo::default();

    // Phase 1: 3 consecutive plugged ticks on the SAME Telemetry + PowerInfo instance
    for step in 0..3u32 {
        let t = 1_798_220_000.0 + f64::from(step);
        let clk = ClockReading {
            timestamp: t,
            monotonic: 100.0 + f64::from(step),
            boottime: 100.0 + f64::from(step),
        };
        let sample = telem.read(clk);
        assert_eq!(sample["supply"], "external");
        assert_eq!(sample["cores_w"].as_array().unwrap().len(), 8);
        let mut cmd = fixture_command_runner(&plugged_val);
        let info = pinfo.read(&mut telem, clk, true, &mut cmd).unwrap();
        assert_eq!(info["adapter"]["protocol"], "PD");
        assert_eq!(info["adapter"]["current_a"], 3.0);
        let topo = topology::collect_with(&dev.sys, &dev.proc, t, &mut cmd);
        assert_eq!(topo["usb_c"]["is_direct_charger"], true);
        assert_eq!(topo["usb_c"]["is_reverse_power"], false);
    }

    // Phase 2: Hot-swap virtual /sys + /dev in-place to unplugged AND simulate hidraw7 -> hidraw19 re-enumeration after sleep/resume!
    populate_virtual_roots(&dev.sys, &dev.proc, &dev.dev, &unplugged_val);
    if dev.dev.join("hidraw7").exists() {
        fs::remove_file(dev.dev.join("hidraw7")).unwrap();
    }
    if dev.sys.join("class/hidraw/hidraw7").exists() {
        fs::rename(
            dev.sys.join("class/hidraw/hidraw7"),
            dev.sys.join("class/hidraw/hidraw19"),
        )
        .unwrap();
        fs::write(dev.dev.join("hidraw19"), b"").unwrap();
    }

    for step in 0..3u32 {
        let t = 1_798_220_010.0 + f64::from(step);
        let clk = ClockReading {
            timestamp: t,
            monotonic: 150.0 + f64::from(step),
            boottime: 150.0 + f64::from(step),
        };
        let sample = telem.read(clk);
        assert_eq!(sample["supply"], "battery");
        assert_eq!(sample["cores_w"].as_array().unwrap().len(), 8);
        let mut cmd = fixture_command_runner(&unplugged_val);
        let info = pinfo.read(&mut telem, clk, true, &mut cmd).unwrap();
        assert!(
            info["adapter"]["protocol"].is_null(),
            "stale PD protocol leaked across plugged -> unplugged transition"
        );
        assert!(
            info["adapter"]["current_a"].is_null(),
            "stale PD current leaked across plugged -> unplugged transition"
        );
        let topo = topology::collect_with(&dev.sys, &dev.proc, t, &mut cmd);
        assert_eq!(topo["usb_c"]["peripherals"], serde_json::json!([]));
        assert_eq!(topo["usb_c"]["is_reverse_power"], false);
        assert_eq!(topo["usb_c"]["is_direct_charger"], false);

        let pads = gamepad_tester::discover_gamepads(&dev.sys, &dev.dev);
        assert_eq!(pads.len(), 1);
        assert_eq!(pads[0].id, "deck:hidraw19");
    }

    // Phase 3: Hot-swap back to plugged on the SAME instances -> PD contract & direct charger recover cleanly
    populate_virtual_roots(&dev.sys, &dev.proc, &dev.dev, &plugged_val);
    for step in 0..2u32 {
        let t = 1_798_220_020.0 + f64::from(step);
        let clk = ClockReading {
            timestamp: t,
            monotonic: 200.0 + f64::from(step),
            boottime: 200.0 + f64::from(step),
        };
        let sample = telem.read(clk);
        assert_eq!(sample["supply"], "external");
        let mut cmd = fixture_command_runner(&plugged_val);
        let info = pinfo.read(&mut telem, clk, true, &mut cmd).unwrap();
        assert_eq!(info["adapter"]["protocol"], "PD");
        assert_eq!(info["adapter"]["current_a"], 3.0);
        let topo = topology::collect_with(&dev.sys, &dev.proc, t, &mut cmd);
        assert_eq!(topo["usb_c"]["is_direct_charger"], true);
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
        let mut cmd = fixture_command_runner(&dev.fixture);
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
