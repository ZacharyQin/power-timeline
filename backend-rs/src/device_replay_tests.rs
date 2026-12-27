use crate::{
    device_registry::{self, BatteryPackLayout, ChargeLimitStrategy, DeviceId, FanControlStrategy},
    gamepad_tester,
    model::ClockReading,
    power_info::PowerInfo,
    telemetry::Telemetry,
    topology,
    util::{self, Error},
};
use serde_json::Value;
use std::{
    fs,
    path::PathBuf,
};

pub struct ReplayedDevice {
    pub _root: PathBuf,
    pub sys: PathBuf,
    pub proc: PathBuf,
    pub dev: PathBuf,
    pub _fixture: Value,
}

impl Drop for ReplayedDevice {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self._root);
    }
}

fn embedded_device_fixture(name: &str) -> &'static str {
    match name {
        "steam_deck_galileo.json" => include_str!("../../tests/fixtures/devices/steam_deck_galileo.json"),
        "steam_deck_jupiter.json" => include_str!("../../tests/fixtures/devices/steam_deck_jupiter.json"),
        "msi_claw_a1m.json" => include_str!("../../tests/fixtures/devices/msi_claw_a1m.json"),
        "rog_xbox_ally_x_plugged.json" => include_str!("../../tests/fixtures/devices/rog_xbox_ally_x_plugged.json"),
        "rog_xbox_ally_x_unplugged.json" => include_str!("../../tests/fixtures/devices/rog_xbox_ally_x_unplugged.json"),
        "legion_go_83e1.json" => include_str!("../../tests/fixtures/devices/legion_go_83e1.json"),
        "legion_go_s_83n6.json" => include_str!("../../tests/fixtures/devices/legion_go_s_83n6.json"),
        "zotac_zone_g1a1w.json" => include_str!("../../tests/fixtures/devices/zotac_zone_g1a1w.json"),
        "ayaneo_next.json" => include_str!("../../tests/fixtures/devices/ayaneo_next.json"),
        other => panic!("unknown embedded device fixture: {other}"),
    }
}

pub fn materialize_device_fixture(name: &str) -> ReplayedDevice {
    let raw = embedded_device_fixture(name);
    let fixture: Value = serde_json::from_str(&raw).unwrap();

    let root = std::env::temp_dir().join(format!(
        "pt-dev-replay-{}-{}",
        name.trim_end_matches(".json"),
        util::uuid().unwrap_or_else(|_| "test".into())
    ));
    let sys = root.join("sys");
    let proc = root.join("proc");
    let dev = root.join("dev");
    fs::create_dir_all(&sys).unwrap();
    fs::create_dir_all(&proc).unwrap();
    fs::create_dir_all(&dev).unwrap();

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

    // 2. /proc/cpuinfo & /proc/meminfo
    if let Some(cpu) = fixture["platform"]["cpu_model"].as_str() {
        fs::write(proc.join("cpuinfo"), format!("model name\t: {cpu}\n")).unwrap();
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

    // 3. sysfs_tree
    if let Some(tree) = fixture["sysfs_tree"].as_object() {
        for (rel, val) in tree {
            if let Some(s) = val.as_str() {
                let target = sys.join(rel);
                if let Some(p) = target.parent() {
                    fs::create_dir_all(p).unwrap();
                }
                fs::write(&target, format!("{s}\n")).unwrap();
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

    // 5. Evdev, HIDraw & IIO IMU nodes from device_capabilities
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
            fs::write(ev_dir.join("name"), format!("Device {vid}:{pid}\n")).unwrap();
            fs::write(ev_dir.join("id/vendor"), format!("{vid}\n")).unwrap();
            fs::write(ev_dir.join("id/product"), format!("{pid}\n")).unwrap();
            fs::write(ev_dir.join("id/bustype"), format!("{bus}\n")).unwrap();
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
                // Touchscreen: ABS_X/Y + ABS_MT_POSITION_X/Y (53, 54), BTN_TOUCH (0x14a) without gamepad buttons
                fs::write(ev_dir.join("name"), format!("Touchscreen {vid}:{pid}\n")).unwrap();
                fs::write(ev_dir.join("capabilities/abs"), "60000000000003\n").unwrap();
                fs::write(ev_dir.join("capabilities/key"), "400 0 0 0 0 0\n").unwrap();
            } else if ev["has_abs"] == true {
                // ABS_X (0), ABS_Y (1), ABS_Z (2), ABS_RX (3), ABS_RY (4), ABS_RZ (5), ABS_HAT0X (16), ABS_HAT0Y (17)
                fs::write(ev_dir.join("capabilities/abs"), "3003f\n").unwrap();
                // BTN_SOUTH..BTN_THUMBR without BTN_TRIGGER_HAPPY
                fs::write(ev_dir.join("capabilities/key"), "7fdb000000000000 0 0 0 0\n").unwrap();
            }
            if ev["has_ff"] == true {
                fs::write(ev_dir.join("capabilities/ff"), "10000 0\n").unwrap();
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

    ReplayedDevice {
        _root: root,
        sys,
        proc,
        dev,
        _fixture: fixture,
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

        let topo = topology::collect_with(&dev.sys, &dev.proc, clock.timestamp, &mut |_| {
            Err(Error("offline".into()))
        });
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
        let info = pinfo
            .read(&mut telem, clock, true, &mut |_| Err(Error("offline".into())))
            .unwrap();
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

        let topo = topology::collect_with(&dev.sys, &dev.proc, clock.timestamp, &mut |_| {
            Err(Error("offline".into()))
        });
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

        let topo = topology::collect_with(&dev.sys, &dev.proc, clock.timestamp, &mut |_| {
            Err(Error("offline".into()))
        });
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
    {
        let dev = materialize_device_fixture("rog_xbox_ally_x_plugged.json");
        let topo = topology::collect_with(&dev.sys, &dev.proc, clock.timestamp, &mut |_| {
            Err(Error("offline".into()))
        });
        assert_eq!(topo["internal"]["board"]["model"], "ROG Xbox Ally X RC73XA_RC73XA");
        assert_eq!(topo["internal"]["board"]["ram_gb"], 24);
        assert_eq!(topo["internal"]["board"]["ram_type"], "LPDDR5X");
        assert_eq!(topo["usb_c"]["supply_protocol"], "pd");
        assert_eq!(topo["usb_c"]["peripherals"], serde_json::json!([]));
        assert_eq!(topo["usb_c"]["is_direct_charger"], true);
        assert_eq!(topo["usb_c"]["is_reverse_power"], false);
        // charge_control_end_threshold = 0 means disabled -> None
        assert!(topo["internal"]["charge_limit_pct"].is_null());
        assert_eq!(crate::telemetry::count_physical_cpu_cores(&dev.sys, Some(&dev.proc)), Some(8));
        let active_slots = [(2, 950), (4, 880), (6, 910), (10, 820), (11, 790), (12, 840), (14, 1100), (15, 1110)];
        write_z2_extreme_v3_metrics(&dev.sys, &active_slots);

        let mut telem = Telemetry::new(&dev.sys);
        let sample = telem.read(clock);
        assert_eq!(sample["supply"], "external");
        assert_eq!(sample["cores_w"].as_array().unwrap().len(), 8);
        let dipped_slots = [(2, 900), (4, 850), (6, 870), (10, 0), (11, 760), (12, 800), (14, 1020), (15, 1050)];
        write_z2_extreme_v3_metrics(&dev.sys, &dipped_slots);
        let sample2 = telem.read(ClockReading { timestamp: clock.timestamp + 1.0, monotonic: clock.monotonic + 1.0, boottime: clock.boottime + 1.0 });
        assert_eq!(sample2["cores_w"].as_array().unwrap().len(), 8);
        assert_eq!(sample2["cores_w"][3], 0.0);

        let mut pinfo = PowerInfo::default();
        let info = pinfo
            .read(&mut telem, clock, true, &mut |_| Err(Error("offline".into())))
            .unwrap();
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

        let topo = topology::collect_with(&dev.sys, &dev.proc, clock.timestamp, &mut |_| {
            Err(Error("offline".into()))
        });
        assert_eq!(topo["internal"]["board"]["ram_gb"], 24);
        assert_eq!(topo["usb_c"]["supply_protocol"], "unknown");
        assert_eq!(topo["usb_c"]["peripherals"], serde_json::json!([]));
        assert_eq!(topo["usb_c"]["is_reverse_power"], false);
        assert_eq!(topo["usb_c"]["is_direct_charger"], false);

        let mut telem = Telemetry::new(&dev.sys);
        let sample = telem.read(clock);
        assert_eq!(sample["supply"], "battery");

        let mut pinfo = PowerInfo::default();
        let info = pinfo
            .read(&mut telem, clock, true, &mut |_| Err(Error("offline".into())))
            .unwrap();
        assert!(info["adapter"]["protocol"].is_null());
        assert!(info["adapter"]["current_a"].is_null());
        assert_eq!(info["battery"]["series_cells"], 4);

        // InputPlumber 28de:12fd active -> single clean internal controller with 2 rear paddles,
        // grabbed physical 0b05:1b4c evdev shadow suppressed!
        let gamepads = gamepad_tester::discover_gamepads(&dev.sys, &dev.dev);
        assert_eq!(gamepads.len(), 1);
        assert_eq!(gamepads[0].id, "deck:hidraw7");
        assert_eq!(gamepads[0].pid, "12fd");
        assert_eq!(gamepads[0].handheld_model.as_deref(), Some("rog_xbox_ally_x"));
        assert_eq!(gamepads[0].capabilities.rear_button_count, 2);
        assert!(gamepads[0].capabilities.back_buttons);
        assert!(gamepads[0].capabilities.qam_button);
        assert!(gamepads[0].capabilities.gyro);

        // Fallback without InputPlumber (hidraw7 removed): physical evdev:event13 promotes cleanly
        // without claiming untestable paddles when raw evdev lacks BTN_TRIGGER_HAPPY!
        fs::remove_file(dev.dev.join("hidraw7")).unwrap();
        let fallback_pads = gamepad_tester::discover_gamepads(&dev.sys, &dev.dev);
        assert_eq!(fallback_pads.len(), 1);
        assert_eq!(fallback_pads[0].id, "evdev:event13");
        assert_eq!(fallback_pads[0].handheld_model.as_deref(), Some("rog_xbox_ally_x"));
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
        let topo = topology::collect_with(&dev.sys, &dev.proc, clock.timestamp, &mut |_| {
            Err(Error("offline".into()))
        });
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
        let info = pinfo
            .read(&mut telem, clock, true, &mut |_| Err(Error("offline".into())))
            .unwrap();
        assert_eq!(info["battery"]["series_cells"], expected_series, "series_cells on {fixture_file}");
        assert_eq!(info["battery"]["charge_limit_supported"], expected_limit.is_some(), "charge_limit_supported on {fixture_file}");
        assert_eq!(info["battery"]["sailing_supported"], false);
    }
}
