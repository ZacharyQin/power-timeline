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

    // 5. HIDraw & IIO IMU nodes from device_capabilities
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
