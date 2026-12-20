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
