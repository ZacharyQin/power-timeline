//! Sensor, estimate, icon and attribution inputs from the legacy suite.
use crate::{
    attribution,
    icons::GameIcons,
    model::ClockReading,
    parity_tests::*,
    power_info::{PowerInfo, ThermalSensors, charge_estimate},
    telemetry::Telemetry,
    util,
};
use serde_json::{Value, json};
use std::{cell::RefCell, fs};
thread_local! {static DOWNLOAD:RefCell<Option<(Vec<Vec<String>>,crate::util::Result<Vec<u8>>)>>=const{RefCell::new(None)};}
pub(crate) fn download_probe(args: &[String]) -> Option<crate::util::Result<Vec<u8>>> {
    DOWNLOAD.with(|p| {
        let mut p = p.borrow_mut();
        p.as_mut().map(|(seen, response)| {
            seen.push(args.to_vec());
            match response {
                Ok(v) => Ok(v.clone()),
                Err(e) => util::error(e.0.clone()),
            }
        })
    })
}
struct Download;
impl Drop for Download {
    fn drop(&mut self) {
        DOWNLOAD.with(|p| *p.borrow_mut() = None);
    }
}
fn download(bytes: crate::util::Result<Vec<u8>>) -> Download {
    DOWNLOAD.with(|p| {
        assert!(p.borrow().is_none());
        *p.borrow_mut() = Some((vec![], bytes));
    });
    Download
}
#[test]
fn charge_estimate_checks_every_state_freshness_boundary_and_positive_duration() {
    let current = json!({"supply":"external","battery_state":"Charging"});
    let source = json!({"UpdateTime":100,"State":1,"TimeToFull":2108});
    for now in [120.0, 190.0] {
        assert_eq!(
            charge_estimate(&current, &source, now, None)["seconds"],
            2108
        );
    }
    for (changes, now, status) in [
        (json!({"TimeToFull":0}), 120.0, "unknown"),
        (json!({"TimeToFull":-1}), 120.0, "unknown"),
        (json!({"State":2}), 120.0, "unknown"),
        (json!({}), 191.0, "stale"),
        (json!({}), 99.0, "stale"),
    ] {
        let mut s = source.clone();
        s.as_object_mut()
            .unwrap()
            .extend(changes.as_object().unwrap().clone());
        let result = charge_estimate(&current, &s, now, None);
        assert_eq!(result["status"], status);
        assert!(result["seconds"].is_null());
    }
    assert!(
        charge_estimate(&current, &source, 120.0, Some("UPower unavailable"))["seconds"].is_null()
    );
    for (supply, state, status) in [
        ("battery", "Discharging", "discharging"),
        ("external", "Full", "full"),
        ("external", "Not charging", "not_charging"),
        ("external", "Discharging", "unknown"),
        ("unknown", "Charging", "unknown"),
    ] {
        let result = charge_estimate(
            &json!({"supply":supply,"battery_state":state}),
            &source,
            120.0,
            None,
        );
        assert_eq!(result["status"], status);
        assert!(result["seconds"].is_null());
    }
    let result = charge_estimate(
        &current,
        &json!({"UpdateTime":0,"State":1,"TimeToFull":120}),
        100.0,
        None,
    );
    assert!(result["seconds"].is_null());
    assert!(result["updated_at"].is_null());
}
fn battery(root: &Root) {
    for (name, v) in [
        ("BAT4/type", "Battery"),
        ("BAT4/status", "Charging"),
        ("BAT4/capacity", "60"),
        ("BAT4/voltage_now", "8400000"),
        ("BAT4/current_now", "-3000000"),
        ("BAT4/voltage_min_design", "7760000"),
        ("BAT4/charge_now", "3900000"),
        ("BAT4/charge_full", "6632000"),
        ("BAT4/charge_full_design", "6470000"),
        ("BAT4/cycle_count", "0"),
        ("BAT4/model_name", "Battery fixture"),
        ("AC0/type", "Mains"),
        ("AC0/online", "1"),
    ] {
        root.put(&format!("sys/class/power_supply/{name}"), v);
    }
    for (name, v) in [
        ("in2_label", "PD Contract Voltage"),
        ("in2_input", "15000"),
        ("curr3_label", "PD Contract Current"),
        ("curr3_input", "3000"),
    ] {
        root.put(&format!("sys/class/hwmon/hwmon8/{name}"), v);
    }
}
fn clock(n: f64) -> ClockReading {
    ClockReading {
        timestamp: 1000.0 + n,
        monotonic: 100.0 + n,
        boottime: 100.0 + n,
    }
}
#[test]
fn battery_units_pd_capacity_and_zero_energy_match_live_reference() {
    let root = Root::new();
    battery(&root);
    let mut t = Telemetry::new(&root.0.join("sys"));
    let mut p = PowerInfo::default();
    let mut query = |_: &[String]| util::error("UPower unavailable");
    let v = p.read(&mut t, clock(0.0), true, &mut query).unwrap();
    for (key, n) in [
        ("voltage_v", 8.4),
        ("current_a", 3.0),
        ("net_w", 25.2),
        ("charge_full_mah", 6632.0),
        ("charge_design_mah", 6470.0),
        ("energy_design_wh", 50.2072),
    ] {
        near(&v["battery"][key], n);
    }
    assert!(v["battery"]["system_w"].is_null());
    assert_eq!(
        v["adapter"],
        json!({"voltage_v":15.0,"current_a":3.0,"limit_w":45.0})
    );
    assert!(v["battery"]["capacity_ratio_percent"].as_f64().unwrap() > 100.0);
    assert_eq!(v["battery"]["energy_basis"], "design_voltage");
    assert!(v["battery"]["cycle_count"].is_null());
    assert!(v["estimate"]["seconds"].is_null());
    assert!(v["errors"].get("system_w").is_none());
    for n in ["charge_now", "charge_full", "charge_full_design"] {
        fs::remove_file(root.0.join(format!("sys/class/power_supply/BAT4/{n}"))).unwrap();
    }
    for (n, v) in [
        ("status", "Discharging"),
        ("energy_now", "0"),
        ("energy_full", "48000000"),
        ("energy_full_design", "50000000"),
        ("cycle_count", "14"),
    ] {
        root.put(&format!("sys/class/power_supply/BAT4/{n}"), v);
    }
    root.put("sys/class/power_supply/AC0/online", b"0");
    let v = p.read(&mut t, clock(1.0), true, &mut query).unwrap();
    near(&v["battery"]["energy_now_wh"], 0.0);
    near(&v["battery"]["capacity_ratio_percent"], 96.0);
    assert_eq!(v["battery"]["cycle_count"], 14);
    assert!(v["battery"]["charge_now_mah"].is_null());
    near(&v["battery"]["system_w"], 25.2);
    assert_eq!(
        v["adapter"],
        json!({"voltage_v":null,"current_a":null,"limit_w":null})
    );
    assert_eq!(v["estimate"]["status"], "discharging");
}
#[test]
fn thermals_use_labeled_hwmon_and_ignore_unlabeled_noise() {
    let root = Root::new();
    for (name, v) in [
        ("hwmon1/name", "steamdeck_hwmon"),
        ("hwmon1/temp2_label", "Battery Temp"),
        ("hwmon1/temp2_input", "29000"),
        ("hwmon1/fan1_input", "2083"),
        ("hwmon2/name", "acpitz"),
        ("hwmon2/temp1_input", "54000"),
        ("hwmon3/name", "ath11k_hwmon"),
        ("hwmon3/temp1_input", "51000"),
        ("hwmon4/name", "nvme"),
        ("hwmon4/temp1_label", "Composite"),
        ("hwmon4/temp1_input", "39900"),
        ("hwmon4/temp2_input", "999000"),
    ] {
        root.put(&format!("sys/class/hwmon/{name}"), v);
    }
    let sensors = ThermalSensors::discover(&root.0.join("sys"));
    assert_eq!(
        sensors.snapshot(),
        json!({"chip_c":54.0,"battery_c":29.0,"wireless_c":51.0,"ssd_c":39.9,"fan_rpm":2083})
    );
    root.put("sys/class/hwmon/hwmon3/temp1_input", "invalid");
    root.put("sys/class/hwmon/hwmon4/temp1_input", "0");
    assert_eq!(
        sensors.temperatures(),
        [Some(54_000), Some(29_000), None, None]
    );
}
#[test]
fn asus_fans_report_the_faster_of_cpu_and_gpu() {
    let root = Root::new();
    for (name, v) in [
        ("hwmon7/name", "asus"),
        ("hwmon7/fan1_label", "cpu_fan"),
        ("hwmon7/fan1_input", "3100"),
        ("hwmon7/fan2_label", "gpu_fan"),
        ("hwmon7/fan2_input", "3400"),
    ] {
        root.put(&format!("sys/class/hwmon/{name}"), v);
    }
    let sensors = ThermalSensors::discover(&root.0.join("sys"));
    assert_eq!(sensors.snapshot()["fan_rpm"], 3400);
    let selected = sensors.selected_sources();
    assert_eq!(selected["fans"].as_array().unwrap().len(), 2);
    root.put("sys/class/hwmon/hwmon7/fan2_input", "invalid");
    assert_eq!(sensors.snapshot()["fan_rpm"], 3100);
    root.put("sys/class/hwmon/hwmon7/fan2_label", "other");
    root.put("sys/class/hwmon/hwmon8/name", "asus");
    root.put("sys/class/hwmon/hwmon8/fan1_label", "gpu_fan");
    root.put("sys/class/hwmon/hwmon8/fan1_input", "3600");
    let sensors = ThermalSensors::discover(&root.0.join("sys"));
    assert_eq!(sensors.snapshot()["fan_rpm"], 3600);
    root.put("sys/class/hwmon/hwmon1/name", "steamdeck_hwmon");
    root.put("sys/class/hwmon/hwmon1/fan1_input", "2083");
    let sensors = ThermalSensors::discover(&root.0.join("sys"));
    assert_eq!(sensors.snapshot()["fan_rpm"], 2083);
}
#[test]
fn other_hardware_is_unsupported_but_a_deck_read_failure_stays_a_fault() {
    let root = Root::new();
    root.put("sys/class/hwmon/hwmon7/name", "asus");
    let sys = root.0.join("sys");
    let reason = |sys: &std::path::Path| crate::fan::FanHardware::new(sys).err().unwrap().reason;
    assert_eq!(reason(&sys), "unsupported_hardware");
    root.put("sys/class/hwmon/hwmon1/name", "steamdeck_hwmon");
    assert_eq!(reason(&sys), "hardware_missing");
}
#[test]
fn closed_power_info_cannot_spawn_any_bus_query() {
    let root = Root::new();
    battery(&root);
    let mut p = PowerInfo::default();
    p.closed = true;
    let mut calls = 0;
    let mut q = |_: &[String]| {
        calls += 1;
        Ok(String::new())
    };
    assert!(
        p.read(
            &mut Telemetry::new(&root.0.join("sys")),
            clock(0.0),
            true,
            &mut q
        )
        .unwrap_err()
        .0
        .contains("stopping")
    );
    assert_eq!(calls, 0);
}
#[test]
fn attribution_missing_host_counter_and_unknown_gpu_preserve_independent_domains() {
    let a = json!({"monotonic":1,"cpu_w":8,"gpu_w":10});
    let b = json!({"monotonic":2,"cpu_w":8,"gpu_w":10});
    let make = |total: Value, ticks, start, complete| json!({"game_id":"1","processes":[{"pid":1,"start_ticks":start,"cpu_ticks":ticks}],"cpu_total_ticks":total,"gpu_complete":complete,"gpu_clients":{"card/client":{"gfx":1000000000,"compute":500000000}}});
    for (x, y) in [(Value::Null, json!(1800)), (json!(1000), Value::Null)] {
        let result =
            attribution::between(&a, &b, &[make(x, 100, 10, true)], &[make(y, 200, 10, true)]);
        assert!(result["1"]["cpu_wh"].is_null());
        assert!(
            result["1"]["reasons"]
                .as_array()
                .unwrap()
                .contains(&json!("cpu_interval_incomplete"))
        );
    }
    let before = make(json!(1000), 100, 10, true);
    let after = make(json!(1800), 200, 10, false);
    let result = attribution::between(&a, &b, &[before.clone()], &[after.clone()]);
    assert!(result["1"]["cpu_wh"].as_f64().unwrap() > 0.0);
    assert!(result["1"]["gpu_wh"].is_null());
    let mut reused = after;
    reused["processes"][0]["start_ticks"] = json!(20);
    assert!(attribution::between(&a, &b, &[before], &[reused])["1"]["cpu_wh"].is_null());
}
#[test]
fn archived_native_icon_uses_pinned_command_and_does_not_redownload() {
    let root = Root::new();
    let bytes = b"\xff\xd8\xffnative fixture";
    let _probe = download(Ok(bytes.to_vec()));
    let mut icons = GameIcons::new(&root.0.join("steam"), Some(&root.0.join("data")));
    for prefix in [
        "/steamcommunity/public/images/apps",
        "/community_assets/images/apps",
    ] {
        let source = format!(
            "https://shared.fastly.steamstatic.com{prefix}/220/{}.jpg",
            "B".repeat(40)
        );
        let saved = icons.remember("220", "7", &source).unwrap();
        assert_eq!(icons.remember("220", "7", &source).unwrap(), saved);
        let restored = GameIcons::new(&root.0.join("steam"), Some(&root.0.join("data")))
            .read("220", "7", None, true)
            .unwrap();
        assert_eq!(restored["revision"], saved["revision"]);
        assert!(
            restored["source"]
                .as_str()
                .unwrap()
                .starts_with("data:image/jpeg;base64,")
        );
    }
    DOWNLOAD.with(|p| {
        let p = p.borrow();
        let seen = &p.as_ref().unwrap().0;
        assert_eq!(seen.len(), 2);
        for (a, prefix) in seen
            .iter()
            .zip(["steamcommunity/public", "community_assets"])
        {
            assert_eq!(a[0], "/usr/bin/curl");
            assert_eq!(
                a.last().unwrap(),
                &format!(
                    "https://cdn.akamai.steamstatic.com/{prefix}/images/apps/220/{}.jpg",
                    "b".repeat(40)
                )
            );
            for pair in [
                ["--max-redirs", "0"],
                ["--proto", "=https"],
                ["--proto-redir", "=https"],
                ["--max-time", "5"],
            ] {
                assert!(a.windows(2).any(|w| w[0] == pair[0] && w[1] == pair[1]));
            }
        }
    });
}
#[test]
fn failed_download_preserves_good_archive_and_never_accepts_nonimage() {
    let root = Root::new();
    let mut icons = GameIcons::new(&root.0.join("steam"), Some(&root.0.join("data")));
    icons
        .remember("220", "7", "data:image/png;base64,iVBORw0KGgoK")
        .unwrap();
    let before = icons.read("220", "7", None, true).unwrap();
    let source = format!(
        "https://cdn.akamai.steamstatic.com/steamcommunity/public/images/apps/220/{}.jpg",
        "a".repeat(40)
    );
    for result in [util::error("offline"), Ok(b"not image".to_vec())] {
        let _probe = download(result);
        assert!(icons.remember("220", "7", &source).is_err());
        assert_eq!(icons.read("220", "7", None, true).unwrap(), before);
    }
}
#[test]
fn custom_artwork_priority_partial_catalog_and_archive_survive_source_loss() {
    let root = Root::new();
    let grid = "steam/userdata/7/config/grid";
    let old = root.put(&format!("{grid}/220_icon.ico"), b"\0\0\x01\0old fixture");
    let png = root.put(
        &format!("{grid}/220_icon.png"),
        b"\x89PNG\r\n\x1a\nnew fixture",
    );
    for (path, ns) in [(&old, 1000), (&png, 2000)] {
        fs::File::open(path)
            .unwrap()
            .set_times(
                fs::FileTimes::new()
                    .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_nanos(ns)),
            )
            .unwrap();
    }
    let mut icons = GameIcons::new(&root.0.join("steam"), Some(&root.0.join("data")));
    assert_eq!(
        icons.read("220", "7", None, false).unwrap()["source"],
        "/customimages/220_icon.png?v=2000"
    );
    fs::write(&png, b"incomplete rewrite").unwrap();
    assert!(
        icons.read("220", "7", None, false).unwrap()["source"]
            .as_str()
            .unwrap()
            .starts_with("data:image/x-icon;base64,")
    );
    let chosen = root.put("chosen.ico", b"\0\0\x01\0chosen");
    let mut v = b"\0shortcuts\0\x000\0\x02appid\0".to_vec();
    v.extend(220u32.to_le_bytes());
    v.extend(b"\x01icon\0\"");
    v.extend(chosen.to_str().unwrap().as_bytes());
    v.extend(b"\"\0\x08\x08\x08");
    let catalog = root.put("steam/userdata/7/config/shortcuts.vdf", &v);
    let first = icons.read("220", "7", None, false).unwrap();
    fs::write(&catalog, &v[..v.len() - 4]).unwrap();
    assert_eq!(
        icons
            .read("220", "7", first["revision"].as_str(), false)
            .unwrap(),
        json!({"revision":first["revision"]})
    );
    fs::remove_file(chosen).unwrap();
    let fallback = icons.read("220", "7", None, false).unwrap();
    icons
        .remember("220", "7", fallback["source"].as_str().unwrap())
        .unwrap();
    fs::remove_file(old).unwrap();
    fs::remove_file(png).unwrap();
    let mut restored = GameIcons::new(&root.0.join("steam"), Some(&root.0.join("data")));
    let cached = restored.read("220", "7", None, false).unwrap();
    assert_eq!(cached["cached"], true);
    assert_eq!(
        restored
            .read("220", "7", cached["revision"].as_str(), false)
            .unwrap(),
        json!({"revision":cached["revision"],"cached":true})
    );
    assert!(restored.read("220", "8", None, false).unwrap()["source"].is_null());
    assert!(restored.read("221", "7", None, false).unwrap()["source"].is_null());
}
#[test]
fn fifo_oversize_and_untrusted_icons_cannot_be_read() {
    use std::os::unix::ffi::OsStrExt;
    let root = Root::new();
    let path = root.put("steam/userdata/7/config/grid/220_icon.ico", b"private text");
    let fifo = path.with_extension("png");
    let name = std::ffi::CString::new(fifo.as_os_str().as_bytes()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
    let large = path.with_extension("webp");
    fs::File::create(large)
        .unwrap()
        .set_len(8 * 1024 * 1024 + 1)
        .unwrap();
    let mut icons = GameIcons::new(&root.0.join("steam"), None);
    assert!(icons.read("220", "7", None, false).unwrap()["source"].is_null());
    for id in ["../7", "-1", "0", "4294967296", "7/../../", "７"] {
        assert!(icons.read(id, "7", None, false).is_err());
        assert!(icons.read("220", id, None, false).is_err());
    }
}

#[test]
fn chip_temp_priority_prefers_amdgpu_k10temp_coretemp_over_acpitz() {
    let root = Root::new();
    for (name, v) in [
        ("hwmon0/name", "acpitz"),
        ("hwmon0/temp1_input", "40000"),
        ("hwmon1/name", "coretemp"),
        ("hwmon1/temp1_label", "Package id 0"),
        ("hwmon1/temp1_input", "50000"),
        ("hwmon1/temp2_input", "51000"),
        ("hwmon2/name", "k10temp"),
        ("hwmon2/temp1_label", "Tctl"),
        ("hwmon2/temp1_input", "60000"),
        ("hwmon2/temp2_label", "Tdie"),
        ("hwmon2/temp2_input", "59000"),
        ("hwmon3/name", "amdgpu"),
        ("hwmon3/temp1_label", "edge"),
        ("hwmon3/temp1_input", "70000"),
    ] {
        root.put(&format!("sys/class/hwmon/{name}"), v);
    }
    let sys = root.0.join("sys");
    // 1. amdgpu edge wins over all others
    let sensors = ThermalSensors::discover(&sys);
    assert_eq!(sensors.temperatures()[0], Some(70_000));
    assert_eq!(sensors.selected_sources()["temperatures"]["chip_c"]["chip"], "amdgpu");

    // amdgpu without edge label falls back to its own temp1_input
    fs::remove_file(sys.join("class/hwmon/hwmon3/temp1_label")).unwrap();
    let sensors = ThermalSensors::discover(&sys);
    assert_eq!(sensors.temperatures()[0], Some(70_000));

    // 2. Without amdgpu, k10temp Tctl wins
    fs::remove_dir_all(sys.join("class/hwmon/hwmon3")).unwrap();
    let sensors = ThermalSensors::discover(&sys);
    assert_eq!(sensors.temperatures()[0], Some(60_000));
    assert_eq!(sensors.selected_sources()["temperatures"]["chip_c"]["chip"], "k10temp");

    // k10temp without Tctl falls back to Tdie
    fs::remove_file(sys.join("class/hwmon/hwmon2/temp1_label")).unwrap();
    let sensors = ThermalSensors::discover(&sys);
    assert_eq!(sensors.temperatures()[0], Some(59_000));

    // k10temp without labels falls back to temp1_input
    fs::remove_file(sys.join("class/hwmon/hwmon2/temp2_label")).unwrap();
    let sensors = ThermalSensors::discover(&sys);
    assert_eq!(sensors.temperatures()[0], Some(60_000));

    // 3. Without k10temp, coretemp Package id 0 wins
    fs::remove_dir_all(sys.join("class/hwmon/hwmon2")).unwrap();
    let sensors = ThermalSensors::discover(&sys);
    assert_eq!(sensors.temperatures()[0], Some(50_000));
    assert_eq!(sensors.selected_sources()["temperatures"]["chip_c"]["chip"], "coretemp");

    // coretemp without Package id 0 label falls back to temp1_input
    fs::remove_file(sys.join("class/hwmon/hwmon1/temp1_label")).unwrap();
    let sensors = ThermalSensors::discover(&sys);
    assert_eq!(sensors.temperatures()[0], Some(50_000));

    // 4. Without coretemp, acpitz is the lowest fallback
    fs::remove_dir_all(sys.join("class/hwmon/hwmon1")).unwrap();
    let sensors = ThermalSensors::discover(&sys);
    assert_eq!(sensors.temperatures()[0], Some(40_000));
    assert_eq!(sensors.selected_sources()["temperatures"]["chip_c"]["chip"], "acpitz");
}

#[test]
fn wireless_and_fan_fallbacks_support_intel_wifi_msi_ec_and_generic_fans() {
    let root = Root::new();
    for (name, v) in [
        ("hwmon1/name", "iwlwifi_1"),
        ("hwmon1/temp1_input", "44000"),
        ("hwmon2/name", "msi-ec"),
        ("hwmon2/fan1_input", "2900"),
        ("hwmon2/fan2_input", "3500"),
        ("hwmon3/name", "other_ec"),
        ("hwmon3/fan1_input", "4100"),
    ] {
        root.put(&format!("sys/class/hwmon/{name}"), v);
    }
    let sys = root.0.join("sys");
    let sensors = ThermalSensors::discover(&sys);
    assert_eq!(sensors.snapshot()["wireless_c"], 44.0);
    // msi-ec takes priority over generic other_ec and reports the faster fan
    assert_eq!(sensors.snapshot()["fan_rpm"], 3500);

    // msi_wmi_platform (MSI Claw A1M mainline Linux WMI driver) also takes msi_fans priority over generic other_ec
    root.put("sys/class/hwmon/hwmon2/name", "msi_wmi_platform");
    root.put("sys/class/hwmon/hwmon2/fan1_input", "2474");
    root.put("sys/class/hwmon/hwmon2/fan2_input", "2436");
    let wmi_sensors = ThermalSensors::discover(&sys);
    assert_eq!(wmi_sensors.snapshot()["fan_rpm"], 2474);
    assert_eq!(wmi_sensors.selected_sources()["fans"][0]["chip"], "msi_wmi_platform");

    // Without msi-ec, generic hwmon fan1_input is picked up
    fs::remove_dir_all(sys.join("class/hwmon/hwmon2")).unwrap();
    let sensors = ThermalSensors::discover(&sys);
    assert_eq!(sensors.snapshot()["fan_rpm"], 4100);

    // ath11k_hwmon takes priority over iwlwifi_1 when both exist
    root.put("sys/class/hwmon/hwmon0/name", "ath11k_hwmon");
    root.put("sys/class/hwmon/hwmon0/temp1_input", "49000");
    let sensors = ThermalSensors::discover(&sys);
    assert_eq!(sensors.snapshot()["wireless_c"], 49.0);
}

#[test]
fn sample_temperatures_applies_tiered_intervals_90s_ttl_and_monotonic_reset() {
    let root = Root::new();
    for (name, v) in [
        ("hwmon1/name", "amdgpu"),
        ("hwmon1/temp1_label", "edge"),
        ("hwmon1/temp1_input", "60000"),
        ("hwmon2/name", "steamdeck_hwmon"),
        ("hwmon2/temp2_label", "Battery Temp"),
        ("hwmon2/temp2_input", "30000"),
        ("hwmon3/name", "ath11k_hwmon"),
        ("hwmon3/temp1_input", "50000"),
        ("hwmon4/name", "nvme"),
        ("hwmon4/temp1_label", "Composite"),
        ("hwmon4/temp1_input", "40000"),
    ] {
        root.put(&format!("sys/class/hwmon/{name}"), v);
    }
    let mut sensors = ThermalSensors::discover(&root.0.join("sys"));

    // Initial read at t=100.0 (low-freq 60s)
    assert_eq!(
        sensors.sample_temperatures(100.0, false),
        [Some(60_000), Some(30_000), Some(50_000), Some(40_000)]
    );

    // Mutate all 4 sensors; at t=130.0 (30s < 60s), chip & battery update immediately while Wi-Fi & NVMe hit cache
    root.put("sys/class/hwmon/hwmon1/temp1_input", "65000");
    root.put("sys/class/hwmon/hwmon2/temp2_input", "31000");
    root.put("sys/class/hwmon/hwmon3/temp1_input", "55000");
    root.put("sys/class/hwmon/hwmon4/temp1_input", "45000");
    assert_eq!(
        sensors.sample_temperatures(130.0, false),
        [Some(65_000), Some(31_000), Some(50_000), Some(40_000)]
    );

    // Direct temperatures() always performs immediate read without touching cache
    assert_eq!(
        sensors.temperatures(),
        [Some(65_000), Some(31_000), Some(55_000), Some(45_000)]
    );

    // At t=160.0 (60s elapsed), low-freq refreshes Wi-Fi & NVMe
    assert_eq!(
        sensors.sample_temperatures(160.0, false),
        [Some(65_000), Some(31_000), Some(55_000), Some(45_000)]
    );

    // High-freq (10s): mutate again; t=165.0 hits cache, t=170.0 refreshes
    root.put("sys/class/hwmon/hwmon3/temp1_input", "56000");
    root.put("sys/class/hwmon/hwmon4/temp1_input", "46000");
    assert_eq!(
        sensors.sample_temperatures(165.0, true),
        [Some(65_000), Some(31_000), Some(55_000), Some(45_000)]
    );
    assert_eq!(
        sensors.sample_temperatures(170.0, true),
        [Some(65_000), Some(31_000), Some(56_000), Some(46_000)]
    );

    // Transient read failures keep cached value within 90s TTL (last success at t=170.0)
    root.put("sys/class/hwmon/hwmon3/temp1_input", "invalid");
    root.put("sys/class/hwmon/hwmon4/temp1_input", "0");
    assert_eq!(
        sensors.sample_temperatures(230.0, false),
        [Some(65_000), Some(31_000), Some(56_000), Some(46_000)]
    );
    assert_eq!(
        sensors.sample_temperatures(260.0, false),
        [Some(65_000), Some(31_000), Some(56_000), Some(46_000)]
    );
    // Past 90s TTL (260.1 - 170.0 = 90.1 > 90.0), cleanly expires to None
    assert_eq!(
        sensors.sample_temperatures(260.1, false),
        [Some(65_000), Some(31_000), None, None]
    );

    // Monotonic rollback clears cache and reads fresh immediately
    root.put("sys/class/hwmon/hwmon3/temp1_input", "52000");
    root.put("sys/class/hwmon/hwmon4/temp1_input", "42000");
    assert_eq!(
        sensors.sample_temperatures(300.0, false),
        [Some(65_000), Some(31_000), Some(52_000), Some(42_000)]
    );
    root.put("sys/class/hwmon/hwmon3/temp1_input", "58000");
    root.put("sys/class/hwmon/hwmon4/temp1_input", "48000");
    assert_eq!(
        sensors.sample_temperatures(250.0, false),
        [Some(65_000), Some(31_000), Some(58_000), Some(48_000)]
    );

    // reset_cache() forces immediate re-read
    root.put("sys/class/hwmon/hwmon3/temp1_input", "53000");
    root.put("sys/class/hwmon/hwmon4/temp1_input", "43000");
    sensors.reset_cache();
    assert_eq!(
        sensors.sample_temperatures(250.0, false),
        [Some(65_000), Some(31_000), Some(53_000), Some(43_000)]
    );
}
