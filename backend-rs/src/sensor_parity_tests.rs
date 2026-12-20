//! Remaining per-input sensor, health and metadata parity contracts.
use crate::{
    games::GameTracker,
    health::{BatteryHealth, read_capacity},
    model::ClockReading,
    parity_tests::*,
    power_flow,
    telemetry::Telemetry,
};
use serde_json::{Value, json};
use std::fs;
fn battery(root: &Root) {
    for (n, v) in [
        ("BAT1/type", "Battery"),
        ("BAT1/status", "Discharging"),
        ("BAT1/capacity", "75"),
        ("BAT1/voltage_now", "8000000"),
        ("BAT1/current_now", "1000000"),
        ("AC/type", "Mains"),
        ("AC/online", "0"),
    ] {
        root.put(&format!("sys/class/power_supply/{n}"), v);
    }
}
fn clock() -> ClockReading {
    ClockReading {
        timestamp: 1000.0,
        monotonic: 100.0,
        boottime: 100.0,
    }
}
fn metrics() -> Vec<u8> {
    let mut v = vec![0; 168];
    v[..2].copy_from_slice(&168u16.to_le_bytes());
    v[2] = 2;
    v[3] = 4;
    for (offset, n) in [
        (40, 5000u16),
        (42, 2000),
        (44, 1000),
        (46, 2000),
        (48, 500),
        (50, 500),
        (52, 500),
        (54, 500),
        (152, 1000),
        (154, 1000),
        (156, 1000),
        (158, 2000),
        (160, 1000),
        (162, 2000),
    ] {
        v[offset..offset + 2].copy_from_slice(&n.to_le_bytes());
    }
    v
}
#[test]
fn telemetry_micro_milli_units_rails_and_signed_external_current_are_distinct() {
    let root = Root::new();
    battery(&root);
    root.put("sys/class/drm/card0/device/vendor", b"0x1002");
    root.put("sys/class/drm/card0/device/gpu_metrics", metrics());
    let mut t = Telemetry::new(&root.0.join("sys"));
    let s = t.read(clock());
    for (k, n) in [
        ("battery_w", 8.0),
        ("system_w", 8.0),
        ("voltage_v", 8.0),
        ("current_a", 1.0),
        ("apu_w", 5.0),
        ("cpu_w", 2.0),
        ("soc_w", 1.0),
        ("gpu_w", 2.0),
    ] {
        near(&s[k], n);
    }
    assert_eq!(s["cores_w"], json!([0.5, 0.5, 0.5, 0.5]));
    near(&s["rails"]["cpu"]["voltage_v"], 1.0);
    assert_eq!(s["apu_source"], "gpu_metrics");
    root.put("sys/class/power_supply/BAT1/current_now", b"-1000000");
    root.put("sys/class/power_supply/BAT1/status", b"Charging");
    root.put("sys/class/power_supply/AC/online", b"1");
    let s = t.read(clock());
    near(&s["battery_w"], 8.0);
    assert!(s["system_w"].is_null());
    assert_eq!(s["errors"]["system_w"], "not_confirmed_battery_discharge");
}
#[test]
fn every_invalid_voltage_and_absent_current_remains_unknown() {
    let root = Root::new();
    battery(&root);
    let mut t = Telemetry::new(&root.0.join("sys"));
    for v in ["0", "-1", "broken"] {
        root.put("sys/class/power_supply/BAT1/voltage_now", v);
        let s = t.read(clock());
        assert!(s["system_w"].is_null());
        assert!(s["errors"]["battery_w"].is_string());
    }
    root.put("sys/class/power_supply/BAT1/voltage_now", b"8000000");
    fs::remove_file(root.0.join("sys/class/power_supply/BAT1/current_now")).unwrap();
    assert!(t.read(clock())["system_w"].is_null());
}
#[test]
fn missing_ambiguous_battery_and_online_flags_report_exact_missing_reason() {
    let root = Root::new();
    battery(&root);
    let mut t = Telemetry::new(&root.0.join("sys"));
    fs::remove_file(root.0.join("sys/class/power_supply/AC/online")).unwrap();
    let s = t.read(clock());
    assert_eq!(s["supply"], "unknown");
    assert!(s["system_w"].is_null());
    assert_eq!(s["errors"]["supply"], "external_supply_unavailable");
    // Device-scoped peripheral battery (e.g. Bluetooth Joy-Con / DualSense) must NOT poison system battery!
    root.put("sys/class/power_supply/nintendo_switch_controller_battery_0005:057E:2007.0012/type", b"Battery");
    root.put("sys/class/power_supply/nintendo_switch_controller_battery_0005:057E:2007.0012/scope", b"Device");
    t.discover(50.0);
    let with_joycon = t.read(clock());
    assert_eq!(with_joycon["battery_percent"], 75.0);
    root.put("sys/class/power_supply/BAT2/type", b"Battery");
    t.discover(100.0);
    let s = t.read(clock());
    assert!(s["battery_percent"].is_null());
    assert!(s["voltage_v"].is_null());
    assert_eq!(s["errors"]["system_w"], "battery_missing_or_ambiguous");
    fs::remove_file(root.0.join("sys/class/power_supply/BAT2/type")).unwrap();
    fs::remove_file(root.0.join("sys/class/power_supply/BAT1/type")).unwrap();
    t.discover(0.0);
    assert!(t.read(clock())["battery_percent"].is_null());
}
#[test]
fn firmware_zero_and_sentinel_slots_and_hwmon_fallback_have_exact_sources() {
    let root = Root::new();
    battery(&root);
    root.put("sys/class/drm/card0/device/vendor", b"0x1002");
    let mut m = metrics();
    for (offset, n) in [(40, 65535u16), (42, 0), (44, 65535), (152, 65535)] {
        m[offset..offset + 2].copy_from_slice(&n.to_le_bytes());
    }
    root.put("sys/class/drm/card0/device/gpu_metrics", m);
    let mut t = Telemetry::new(&root.0.join("sys"));
    let s = t.read(clock());
    near(&s["cpu_w"], 0.0);
    assert!(s["soc_w"].is_null());
    assert!(s["rails"]["cpu"]["voltage_v"].is_null());
    assert_eq!(s["errors"]["soc_w"], "firmware_invalid_value");
    fs::remove_file(root.0.join("sys/class/drm/card0/device/gpu_metrics")).unwrap();
    root.put(
        "sys/class/drm/card0/device/hwmon/hwmon9/power1_label",
        b"slowPPT",
    );
    root.put(
        "sys/class/drm/card0/device/hwmon/hwmon9/power1_average",
        b"6500000",
    );
    t.discover(100.0);
    let s = t.read(clock());
    near(&s["apu_w"], 6.5);
    assert_eq!(s["apu_source"], "hwmon");
    assert!(s["errors"].get("apu_w").is_none());
    assert_eq!(s["errors"]["cpu_w"], "amdgpu_metrics_unavailable");
    root.put(
        "sys/class/drm/card0/device/hwmon/hwmon9/power1_average",
        b"-1",
    );
    assert!(
        t.read(clock())["errors"]["apu_w"]
            .as_str()
            .unwrap()
            .contains("invalid APU power")
    );
}
#[test]
fn native_power_flow_matches_every_legacy_direction_zero_and_signed_residual() {
    let sample = |state: &str, supply: &str, battery: f64, apu: f64| json!({"timestamp":100,"supply":supply,"battery_state":state,"battery_w":battery,"system_w":if supply == "battery" && state == "Discharging" {Some(battery)} else {None},"apu_w":apu,"errors":{}});
    let ec = |v, i| json!({"vbus_mv":v,"ibus_ma":i,"pd_voltage":300,"pd_current":300});
    let s = sample("Charging", "external", 8.862129, 4.986);
    let v = power_flow::power_flow(&s, Some(&ec(15125, 1325)), None);
    near(&v["input_w"], 20.040625);
    near(&v["peripheral_w"], 6.192496);
    near(&v["battery_net_w"], 8.862129);
    near(&v["pd_voltage_v"], 15.0);
    near(&v["pd_current_a"], 3.0);
    let v = power_flow::power_flow(
        &sample("Discharging", "battery", 6.0, 3.0),
        None,
        Some("ec_unsupported_device"),
    );
    for (k, n) in [
        ("input_w", 6.0),
        ("battery_net_w", -6.0),
        ("peripheral_w", 3.0),
    ] {
        near(&v[k], n);
    }
    assert!(v["errors"].get("input_w").is_none());
    let v = power_flow::power_flow(
        &sample("Full", "external", 0.0, 0.0),
        Some(&ec(15000, 0)),
        None,
    );
    for k in ["input_w", "battery_net_w", "peripheral_w"] {
        near(&v[k], 0.0);
    }
    let v = power_flow::power_flow(
        &sample("Not charging", "external", 1.0, 4.986),
        Some(&ec(15125, 1325)),
        None,
    );
    assert!(v["battery_net_w"].is_null());
    near(&v["peripheral_w"], 20.040625 - 4.986);
    let v = power_flow::power_flow(
        &sample("Discharging", "external", 6.0, 8.0),
        Some(&ec(10000, 500)),
        None,
    );
    near(&v["battery_net_w"], -6.0);
    near(&v["peripheral_w"], 3.0);
    let v = power_flow::power_flow(
        &sample("Charging", "external", 2.0, 3.0),
        Some(&ec(10000, 400)),
        None,
    );
    near(&v["difference_w"], -1.0);
    near(&v["peripheral_w"], -1.0);
    assert!(v["errors"].get("peripheral_w").is_none());
    let v = power_flow::power_flow(&s, None, Some("ec_permission_required"));
    assert!(v["input_w"].is_null());
    assert!(v["peripheral_w"].is_null());
    near(&v["apu_w"], 4.986);
    assert_eq!(v["errors"]["input_w"], "ec_permission_required");
    assert!(power_flow::power_flow(&s, Some(&ec(0, 1000)), None)["input_w"].is_null());
}
#[test]
fn health_preserves_valid_days_latest_values_gaps_restart_and_fallbacks() {
    let root = Root::new();
    let battery = root.0.join("BAT1");
    root.put("BAT1/charge_full", b"4800000");
    root.put("BAT1/charge_full_design", b"5000000");
    let h = BatteryHealth::new(&root.0.join("history"));
    h.record(Some(&battery), 1793088000.0).unwrap();
    root.put("BAT1/charge_full", b"4750000");
    h.record(Some(&battery), 1793131200.0).unwrap();
    h.record(Some(&battery), 1793174400.0).unwrap();
    let before = BatteryHealth::new(&root.0.join("history"))
        .history()
        .unwrap();
    assert_eq!(before.len(), 2);
    near(&before[0]["health_percent"], 95.0);
    near(&before[0]["observed_at"], 1793131200.0);
    near(&before[0]["full_capacity"], 4750.0);
    near(&before[0]["design_capacity"], 5000.0);
    assert_eq!(before[0]["capacity_unit"], "mAh");
    assert!(!root.0.join("history/timeline.sqlite3").exists());
    for bad in ["invalid", "0", "-1", "NaN", "inf"] {
        root.put("BAT1/charge_full", bad);
        for timestamp in [1793134800.0, 1793260800.0] {
            assert!(!h.record(Some(&battery), timestamp).unwrap());
        }
    }
    assert!(!h.record(None, 1793260800.0).unwrap());
    assert_eq!(h.history().unwrap(), before);
    root.put("BAT1/charge_full", b"4700000");
    h.record(Some(&battery), 1793347200.0).unwrap();
    assert_eq!(h.history().unwrap().len(), 3);
    assert_eq!(h.history().unwrap()[2]["day"], "2026-10-30");
    root.put("BAT1/charge_full", b"5100000");
    root.put("BAT1/energy_full", b"48000000");
    root.put("BAT1/energy_full_design", b"50000000");
    near(&json!(read_capacity(Some(&battery)).unwrap().0), 102.0);
    fs::remove_file(battery.join("charge_full_design")).unwrap();
    let (ratio, full, design, unit) = read_capacity(Some(&battery)).unwrap();
    assert_eq!((ratio, full, design, unit), (96.0, 48.0, 50.0, "Wh"));
    fs::remove_file(battery.join("energy_full_design")).unwrap();
    assert!(read_capacity(Some(&battery)).is_none());
    fs::remove_file(battery.join("energy_full")).unwrap();
    root.put("BAT1/charge_full", b"4800000");
    root.put("BAT1/voltage_min_design", b"7500000");
    root.put("BAT1/energy_full_design", b"40000000");
    let (ratio, full, design, unit) = read_capacity(Some(&battery)).unwrap();
    assert_eq!((ratio, full, design, unit), (90.0, 36.0, 40.0, "Wh"));
}
fn process(root: &Root, pid: i64, appid: u64, gameid: u64) {
    let mut fields = vec!["0"; 22];
    fields[0] = "S";
    fields[11] = "50";
    fields[12] = "20";
    fields[19] = "12345";
    root.put(
        &format!("proc/{pid}/stat"),
        format!("{pid} (custom game) {}", fields.join(" ")),
    );
    root.put(
        &format!("proc/{pid}/environ"),
        format!("SteamAppId={appid}\0SteamGameId={gameid}\0"),
    );
    fs::create_dir_all(root.0.join(format!("proc/{pid}/fd"))).unwrap();
}
fn shortcut(root: &Root, title: &str) -> std::path::PathBuf {
    let mut b = b"\0shortcuts\0\x000\0\x02appid\0".to_vec();
    b.extend(3307364148u32.to_le_bytes());
    b.extend(b"\x01AppName\0");
    b.extend(title.as_bytes());
    b.extend([0, 8, 8, 8]);
    root.put("steam/userdata/1/config/shortcuts.vdf", b)
}
#[test]
fn long_and_short_shortcut_ids_share_names_but_not_process_identity() {
    let root = Root::new();
    root.put("proc/stat", b"cpu 100 0 0 0 0 0 0 0\n");
    let id = 3307364148u64;
    let long = (id << 32) | 0x02000000;
    let title = "自定义游戏 \"特别版\" \\ 中文";
    shortcut(&root, title);
    process(&root, 10, id, long);
    process(&root, 11, 0, long);
    let mut tracker = GameTracker::new(&root.0.join("proc"), &root.0.join("steam"));
    let rows = tracker.scan();
    assert_eq!(rows.len(), 2);
    for (id, pid) in [(id, 10), (long, 11)] {
        let row = rows
            .iter()
            .find(|r| r["game_id"] == id.to_string())
            .unwrap();
        assert_eq!(row["name"], title);
        assert_eq!(row["processes"][0]["pid"], pid);
        assert_eq!(row["processes"].as_array().unwrap().len(), 1);
    }
}
#[test]
fn late_names_and_renames_backfill_without_changing_session_statistics() {
    let root = Root::new();
    root.put("proc/stat", b"cpu 100 0 0 0 0 0 0 0\n");
    let id = 3307364148u64;
    process(&root, 10, id, (id << 32) | 0x02000000);
    let mut tracker = GameTracker::new(&root.0.join("proc"), &root.0.join("steam"));
    let mut r = crate::recorder::Recorder::new(&root.0.join("history"), 1.0, MAX).unwrap();
    r.start().unwrap();
    for t in [0.0, 1.0] {
        r.ingest(&sample(t), &tracker.scan(), &json!({})).unwrap();
    }
    let row = sessions(&r).remove(0);
    let before = history(&r)
        .session_detail(&row["session_id"], &json!(600))
        .unwrap();
    let mut path = None;
    for title in ["用户自己添加的游戏", "重命名后的自定义游戏"] {
        path = Some(shortcut(&root, title));
        for _ in 0..5 {
            tracker.scan();
        }
        r.observe_games(&json!(tracker.resolve_names(vec![id.to_string()])))
            .unwrap();
        let mut expected = before.clone();
        expected["session"]["name"] = json!(title);
        for event in expected["timeline"]["events"].as_array_mut().unwrap() {
            if event["kind"] == "game" {
                event["label"] = json!(title);
            }
        }
        assert_eq!(
            history(&r)
                .session_detail(&row["session_id"], &json!(600))
                .unwrap(),
            expected
        );
        assert_eq!(r.snapshot().unwrap()["sessions"][0]["name"], title);
    }
    let path = path.unwrap();
    fs::write(&path, b"\0shortcuts\0").unwrap();
    for _ in 0..5 {
        tracker.scan();
    }
    r.observe_games(&json!(tracker.resolve_names(vec![id.to_string()])))
        .unwrap();
    fs::remove_file(path).unwrap();
    for _ in 0..5 {
        tracker.scan();
    }
    r.observe_games(&json!(tracker.resolve_names(vec![id.to_string()])))
        .unwrap();
    r.close().unwrap();
    r.start().unwrap();
    let restored = sessions(&r).remove(0);
    assert_eq!(restored["name"], "重命名后的自定义游戏");
    assert_eq!(restored["system_wh"], before["session"]["system_wh"]);
    r.close().unwrap();
}

fn clock_at(n: f64) -> ClockReading {
    ClockReading {
        timestamp: 1000.0 + n,
        monotonic: 100.0 + n,
        boottime: 100.0 + n,
    }
}

#[test]
fn intel_rapl_computes_non_overlapping_deltas_and_residual_soc() {
    let root = Root::new();
    battery(&root);
    // Standard intel-rapl:* tree alongside intel-rapl-mmio:* duplicate (must prefer intel-rapl:*)
    for (name, v) in [
        ("intel-rapl:0/name", "package-0"),
        ("intel-rapl:0/energy_uj", "10000000"),
        ("intel-rapl:0/max_energy_range_uj", "262143328850"),
        ("intel-rapl:0:0/name", "core"),
        ("intel-rapl:0:0/energy_uj", "5000000"),
        ("intel-rapl:0:1/name", "uncore"),
        ("intel-rapl:0:1/energy_uj", "2000000"),
        ("intel-rapl:0:2/name", "dram"),
        ("intel-rapl:0:2/energy_uj", "1000000"),
        ("intel-rapl-mmio:0/name", "package-0"),
        ("intel-rapl-mmio:0/energy_uj", "999999999"),
    ] {
        root.put(&format!("sys/class/powercap/{name}"), v);
    }

    let mut t = Telemetry::new(&root.0.join("sys"));
    // First sample establishes baseline only (no fabricated spike)
    let first = t.read(clock_at(0.0));
    assert!(first["apu_w"].is_null());
    assert!(first["cpu_w"].is_null());
    assert!(first["gpu_w"].is_null());
    assert!(first["soc_w"].is_null());

    // Advance 1.0s: package=+15W, core=+8W, uncore=+4W, dram=+2W; mmio jumps wildly (must be ignored)
    root.put("sys/class/powercap/intel-rapl:0/energy_uj", "25000000");
    root.put("sys/class/powercap/intel-rapl:0:0/energy_uj", "13000000");
    root.put("sys/class/powercap/intel-rapl:0:1/energy_uj", "6000000");
    root.put("sys/class/powercap/intel-rapl:0:2/energy_uj", "3000000");
    root.put("sys/class/powercap/intel-rapl-mmio:0/energy_uj", "1099999999");
    let second = t.read(clock_at(1.0));
    near(&second["apu_w"], 15.0);
    assert_eq!(second["apu_source"], "rapl");
    near(&second["cpu_w"], 8.0);
    near(&second["rails"]["cpu"]["w"], 8.0);
    near(&second["gpu_w"], 4.0);
    near(&second["rails"]["gpu"]["w"], 4.0);
    near(&second["soc_w"], 2.0);
    near(&second["rails"]["soc"]["w"], 2.0);
    for key in ["apu_w", "cpu_w", "soc_w", "gpu_w"] {
        assert!(second["errors"].get(key).is_none());
    }

    // Without dram domain, soc_w falls back to residual (package - core - uncore)
    fs::remove_dir_all(root.0.join("sys/class/powercap/intel-rapl:0:2")).unwrap();
    t.discover(102.0);
    root.put("sys/class/powercap/intel-rapl:0/energy_uj", "40000000");
    root.put("sys/class/powercap/intel-rapl:0:0/energy_uj", "21000000");
    root.put("sys/class/powercap/intel-rapl:0:1/energy_uj", "10000000");
    let residual = t.read(clock_at(2.0));
    near(&residual["apu_w"], 15.0);
    near(&residual["cpu_w"], 8.0);
    near(&residual["gpu_w"], 4.0);
    near(&residual["soc_w"], 3.0);
    near(&residual["rails"]["soc"]["w"], 3.0);

    // reset_state() clears baselines so next sample does not emit a delta
    t.reset_state();
    root.put("sys/class/powercap/intel-rapl:0/energy_uj", "55000000");
    let after_reset = t.read(clock_at(3.0));
    assert!(after_reset["apu_w"].is_null());
}

#[test]
fn intel_rapl_handles_wraparound_suspend_outliers_mmio_fallback_and_eacces() {
    let root = Root::new();
    battery(&root);
    root.put("sys/class/powercap/intel-rapl:0/name", "package-0");
    root.put("sys/class/powercap/intel-rapl:0/energy_uj", "95000000");
    root.put("sys/class/powercap/intel-rapl:0/max_energy_range_uj", "100000000");

    let mut t = Telemetry::new(&root.0.join("sys"));
    assert!(t.read(clock_at(0.0))["apu_w"].is_null());

    // 1. Wrap-around with max_energy_range_uj: (100M - 95M) + 5M = 10M uJ / 1s = 10.0 W
    root.put("sys/class/powercap/intel-rapl:0/energy_uj", "5000000");
    let wrapped = t.read(clock_at(1.0));
    near(&wrapped["apu_w"], 10.0);

    // 2. Suspend/resume gap dt = 20.0s > 15.0s: discarded and baseline reset
    root.put("sys/class/powercap/intel-rapl:0/energy_uj", "25000000");
    assert!(t.read(clock_at(21.0))["apu_w"].is_null());
    root.put("sys/class/powercap/intel-rapl:0/energy_uj", "35000000");
    near(&t.read(clock_at(22.0))["apu_w"], 10.0);

    // 3. Outlier > 250W (300M uJ in 1s = 300W) is discarded
    root.put("sys/class/powercap/intel-rapl:0/energy_uj", "335000000");
    assert!(t.read(clock_at(23.0))["apu_w"].is_null());

    // 4. Wrap-around without max_energy_range_uj is safely discarded and re-baselined
    fs::remove_file(root.0.join("sys/class/powercap/intel-rapl:0/max_energy_range_uj")).unwrap();
    t.discover(124.0);
    root.put("sys/class/powercap/intel-rapl:0/energy_uj", "50000000");
    assert!(t.read(clock_at(24.0))["apu_w"].is_null());
    root.put("sys/class/powercap/intel-rapl:0/energy_uj", "62000000");
    near(&t.read(clock_at(25.0))["apu_w"], 12.0);

    // 5. Unreadable energy_uj (EACCES when non-root) degrades gracefully without panic
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let epath = root.0.join("sys/class/powercap/intel-rapl:0/energy_uj");
        if unsafe { libc::geteuid() } != 0 {
            fs::set_permissions(&epath, fs::Permissions::from_mode(0o000)).unwrap();
            let denied = t.read(clock_at(26.0));
            assert!(denied["apu_w"].is_null());
            assert_eq!(denied["errors"]["apu_w"], "rapl_permission_denied");
            fs::set_permissions(&epath, fs::Permissions::from_mode(0o644)).unwrap();
        }
    }

    // 6. When only intel-rapl-mmio:* exists, it is selected as fallback
    fs::remove_dir_all(root.0.join("sys/class/powercap/intel-rapl:0")).unwrap();
    root.put("sys/class/powercap/intel-rapl-mmio:0/name", "package-0");
    root.put("sys/class/powercap/intel-rapl-mmio:0/energy_uj", "1000000");
    t.discover(130.0);
    assert!(t.read(clock_at(30.0))["apu_w"].is_null());
    root.put("sys/class/powercap/intel-rapl-mmio:0/energy_uj", "9000000");
    let mmio = t.read(clock_at(31.0));
    near(&mmio["apu_w"], 8.0);
    assert_eq!(mmio["apu_source"], "rapl");
}
