//! Actual native OS boundaries and invalid-input contracts in the fixture namespace.
use crate::{
    games::{self, GameTracker},
    icons::{self, GameIcons},
    model::ClockReading,
    power_flow::{self, ECInput},
    system,
    telemetry::Telemetry,
    util,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
struct Root(PathBuf);
impl Root {
    fn new() -> Self {
        assert_eq!(std::env::current_dir().unwrap(), Path::new("/fixture"));
        let p = Path::new("/fixture").join(format!("boundaries-{}", util::uuid().unwrap()));
        fs::create_dir(&p).unwrap();
        Self(p)
    }
    fn put(&self, name: &str, bytes: impl AsRef<[u8]>) {
        let p = self.0.join(name);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, bytes).unwrap();
    }
}
impl Drop for Root {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
fn args(values: &[&str]) -> Vec<String> {
    values.iter().map(|s| s.to_string()).collect()
}
#[test]
fn system_command_reads_stdout_stderr_exit_and_binary_bytes() {
    assert_eq!(
        system::command(
            &args(&["/usr/bin/printf", "hello %s", "world"]),
            Duration::from_secs(2),
            true,
            100
        )
        .unwrap(),
        "hello world"
    );
    assert_eq!(
        system::command_bytes(
            &args(&["/usr/bin/printf", "\\377"]),
            Duration::from_secs(2),
            true,
            100
        )
        .unwrap(),
        vec![255]
    );
    assert!(
        system::command(
            &args(&["/usr/bin/printf", "\\377"]),
            Duration::from_secs(2),
            true,
            100
        )
        .is_err()
    );
    let command = args(&[
        "/usr/bin/sh",
        "-c",
        "printf 'diagnostic failure' >&2; exit 7",
    ]);
    assert!(
        system::command(&command, Duration::from_secs(2), true, 100)
            .unwrap_err()
            .0
            .contains("diagnostic failure")
    );
    assert_eq!(
        system::command(&command, Duration::from_secs(2), false, 100).unwrap(),
        ""
    );
    assert!(
        system::command(
            &args(&["/usr/bin/sh", "-c", "exit 3"]),
            Duration::from_secs(2),
            true,
            100
        )
        .unwrap_err()
        .0
        .contains("failed")
    );
    assert!(system::command(&[], Duration::from_secs(1), true, 100).is_err());
    assert!(system::command_bytes(&[], Duration::from_secs(1), true, 100).is_err());
    assert!(
        system::command(
            &args(&["/fixture/does-not-exist"]),
            Duration::from_secs(1),
            true,
            100
        )
        .is_err()
    );
}
#[test]
fn system_command_output_limits_and_timeout_reap_owned_processes() {
    assert!(
        system::command(
            &args(&["/usr/bin/printf", "output-over-limit"]),
            Duration::from_secs(1),
            true,
            3
        )
        .unwrap_err()
        .0
        .contains("output exceeds")
    );
    assert!(
        system::command(
            &args(&["/usr/bin/sh", "-c", "head -c 70000 /dev/zero >&2"]),
            Duration::from_secs(2),
            true,
            100
        )
        .unwrap_err()
        .0
        .contains("output exceeds")
    );
    assert!(
        system::command(
            &args(&["/usr/bin/sleep", "3"]),
            Duration::from_millis(20),
            true,
            100
        )
        .unwrap_err()
        .0
        .contains("timed out")
    );
    let root = Root::new();
    let pidfile = root.0.join("owned-descendant.pid");
    let command = vec![
        "/usr/bin/sh".to_string(),
        "-c".into(),
        "sleep 3 & printf '%s' \"$!\" > \"$1\"; exit 0".into(),
        "fixture".into(),
        pidfile.to_string_lossy().into_owned(),
    ];
    assert!(
        system::command(&command, Duration::from_millis(500), true, 100)
            .unwrap_err()
            .0
            .contains("timed out")
    );
    let pid = fs::read_to_string(pidfile).unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(1);
    loop {
        let status = fs::read_to_string(format!("/proc/{pid}/stat"))
            .ok()
            .and_then(|s| {
                s.rsplit_once(") ")
                    .map(|(_, s)| s.split_whitespace().next().unwrap_or("").to_string())
            });
        if status.is_none() || status.as_deref() == Some("Z") {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "owned descendant remained alive after command timeout"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}
#[test]
fn system_words_handle_quotes_empty_strings_escapes_and_reject_truncation() {
    for (input, expected) in [
        (" \t\n", vec![]),
        (
            "a 'two words' \"three words\"",
            vec!["a", "two words", "three words"],
        ),
        ("'' \"\" tail", vec!["", "", "tail"]),
        (r#"a\ b "c\"d" 'e\f'"#, vec!["a b", "c\"d", r"e\f"]),
        ("語 x", vec!["語", "x"]),
    ] {
        assert_eq!(system::words(input).unwrap(), expected);
    }
    for value in ["'unfinished", "\"unfinished", "tail\\", "\"tail\\"] {
        assert!(system::words(value).is_err(), "{value}");
    }
}
fn battery(root: &Root) {
    for (name, value) in [
        ("BAT1/type", "Battery"),
        ("BAT1/status", "Discharging"),
        ("BAT1/capacity", "75"),
        ("BAT1/voltage_now", "8000000"),
        ("BAT1/current_now", "1000000"),
        ("AC/type", "Mains"),
        ("AC/online", "0"),
    ] {
        root.put(&format!("sys/class/power_supply/{name}"), value);
    }
}
fn clock(n: f64) -> ClockReading {
    ClockReading {
        timestamp: 1000.0 + n,
        monotonic: n,
        boottime: n,
    }
}
#[test]
fn telemetry_invalid_capacity_voltage_and_online_never_fabricate_system_power() {
    let r = Root::new();
    battery(&r);
    let mut t = Telemetry::new(&r.0.join("sys"));
    assert_eq!(t.read_battery(clock(100.0), true)["system_w"], 8.0);
    for cap in ["-1", "101", "bad"] {
        r.put("sys/class/power_supply/BAT1/capacity", cap);
        assert!(t.read_battery(clock(101.0), true)["battery_percent"].is_null());
    }
    r.put("sys/class/power_supply/BAT1/capacity", "75");
    r.put("sys/class/power_supply/BAT1/voltage_now", "0");
    let s = t.read_battery(clock(102.0), true);
    assert!(s["system_w"].is_null());
    assert!(s["voltage_v"].is_null());
    r.put("sys/class/power_supply/BAT1/voltage_now", "8000000");
    r.put("sys/class/power_supply/AC/online", "bad");
    assert_eq!(t.read_battery(clock(103.0), false)["supply"], "unknown");
    fs::remove_file(r.0.join("sys/class/power_supply/AC/online")).unwrap();
    t.discover(140.0);
    assert!(t.read_battery(clock(141.0), false)["errors"]["supply"].is_string());
}
#[test]
fn telemetry_discovery_ignores_other_gpus_and_uses_only_valid_fallback() {
    let r = Root::new();
    battery(&r);
    r.put("sys/class/drm/renderD128/device/vendor", "0x1002");
    r.put("sys/class/drm/card1/device/vendor", "0x1234");
    r.put("sys/class/drm/card0/device/vendor", "0x1002");
    r.put("sys/class/drm/card0/device/gpu_metrics", [0; 8]);
    r.put(
        "sys/class/drm/card0/device/hwmon/hwmon1/power1_label",
        "slowPPT",
    );
    r.put(
        "sys/class/drm/card0/device/hwmon/hwmon1/power1_input",
        "9000000",
    );
    let mut t = Telemetry::new(&r.0.join("sys"));
    let s = t.read(clock(100.0));
    assert_eq!(s["apu_w"], 9.0);
    assert_eq!(s["apu_source"], "hwmon");
    assert!(s["cpu_w"].is_null());
    r.put("sys/class/drm/card0/device/hwmon/hwmon1/power1_input", "-1");
    let s = t.read(clock(101.0));
    assert!(s["apu_w"].is_null());
    assert!(
        s["errors"]["apu_w"]
            .as_str()
            .unwrap()
            .contains("invalid APU")
    );
    fs::remove_file(r.0.join("sys/class/drm/card0/device/gpu_metrics")).unwrap();
    assert!(t.read(clock(102.0))["errors"]["cpu_w"].is_string());
}
#[test]
fn telemetry_valid_abi_with_sentinels_falls_back_without_inventing_domains() {
    let r = Root::new();
    battery(&r);
    r.put("sys/class/drm/card0/device/vendor", "0x1002");
    r.put("sys/class/drm/card0/device/hwmon/h/power1_label", "slowppt");
    r.put(
        "sys/class/drm/card0/device/hwmon/h/power1_average",
        "5000000",
    );
    let mut bytes = vec![255; 168];
    bytes[..2].copy_from_slice(&168u16.to_le_bytes());
    bytes[2] = 2;
    bytes[3] = 4;
    r.put("sys/class/drm/card0/device/gpu_metrics", &bytes);
    let mut t = Telemetry::new(&r.0.join("sys"));
    let s = t.read(clock(100.0));
    assert_eq!(s["apu_w"], 5.0);
    for key in ["cpu_w", "soc_w", "gpu_w"] {
        assert!(s[key].is_null());
        assert_eq!(s["errors"][key], "firmware_invalid_value");
    }
    bytes[40..42].copy_from_slice(&7000u16.to_le_bytes());
    r.put("sys/class/drm/card0/device/gpu_metrics", bytes);
    assert_eq!(t.read(clock(101.0))["apu_source"], "gpu_metrics");
}
#[test]
fn ec_device_gates_and_missing_mapping_fail_inside_os_boundary() {
    let r = Root::new();
    let mut ec = ECInput::new(&r.0);
    assert!(ec.read().is_err());
    ec.close();
    for (name, value) in [
        ("class/dmi/id/board_name", "Wrong"),
        ("class/dmi/id/bios_version", "F7G0114"),
        (
            "devices/pci0000:00/0000:00:14.3/PNP0C09:00/VLV0100:00/board_id",
            "5",
        ),
        (
            "devices/pci0000:00/0000:00:14.3/PNP0C09:00/VLV0100:00/firmware_version",
            "4352",
        ),
    ] {
        r.put(name, value);
    }
    assert_eq!(
        ECInput::new(&r.0).error.as_deref(),
        Some("ec_unsupported_device")
    );
    r.put("class/dmi/id/board_name", "Galileo");
    assert!(ECInput::new(&r.0).error.is_some());
    let mut t = Telemetry::new(&r.0);
    let (_, flow) = power_flow::read_flow(&mut t, &ec, clock(100.0));
    assert!(flow["read_span_ms"].as_f64().unwrap() >= 0.0);
}
#[test]
fn power_flow_preserves_unknowns_and_invalid_ec_components() {
    let base = json!({"timestamp":1,"supply":"external","battery_state":"Unknown","battery_w":null,"apu_w":null,"errors":{}});
    let unknown = power_flow::power_flow(&base, None, None);
    assert!(unknown["battery_net_w"].is_null());
    assert_eq!(unknown["errors"]["input_w"], "ec_unavailable");
    for state in ["Full", "Not charging"] {
        let mut s = base.clone();
        s["battery_state"] = json!(state);
        s["battery_w"] = json!(0);
        assert_eq!(
            power_flow::power_flow(&s, None, Some("no EC"))["battery_net_w"],
            0.0
        );
        s["battery_w"] = json!(1);
        assert!(power_flow::power_flow(&s, None, None)["battery_net_w"].is_null());
    }
    for ec in [
        json!({}),
        json!({"vbus_mv":0,"ibus_ma":20}),
        json!({"vbus_mv":65535,"ibus_ma":0}),
        json!({"vbus_mv":15000,"ibus_ma":65535}),
        json!({"vbus_mv":15000,"ibus_ma":0,"pd_voltage":0,"pd_current":65535}),
    ] {
        let out = power_flow::power_flow(&base, Some(&ec), None);
        assert!(out["pd_voltage_v"].is_null());
    }
    let mut s = base;
    s["supply"] = json!("unknown");
    assert_eq!(
        power_flow::power_flow(&s, None, None)["errors"]["input_w"],
        "external_supply_unavailable"
    );
}
#[test]
fn fdinfo_and_stat_reject_bad_units_ids_overflows_and_incomplete_rows() {
    for value in [
        "",
        "no parentheses",
        "1 (x) S",
        &format!("1 (x) S {}", ["0"; 10].join(" ")),
    ] {
        assert!(games::parse_stat(value).is_err());
    }
    let prefix = "drm-client-id: 2\ndrm-pdev: 0000:04:00.0\ndrm-driver: amdgpu\n";
    for tail in [
        "drm-engine-gfx: -1 ns",
        "drm-engine-gfx: 5 ms",
        "drm-engine-compute: 1 ns extra",
        "drm-engine-gfx: bad ns",
    ] {
        let parsed = games::parse_fdinfo(&format!("{prefix}{tail}"));
        assert!(parsed.is_err() || parsed.unwrap().is_none());
    }
    assert!(
        games::parse_fdinfo("drm-client-id:\ndrm-pdev:x\ndrm-driver: amdgpu")
            .unwrap()
            .is_none()
    );
    assert!(
        games::parse_fdinfo(&prefix.replace("amdgpu", "i915"))
            .unwrap()
            .is_none()
    );
    let value = games::parse_fdinfo(&format!(
        "{prefix}drm-engine-gfx: 42 ns\ndrm-engine-compute: 17 ns"
    ))
    .unwrap()
    .unwrap();
    assert_eq!(value.1["gfx"], 42);
    assert_eq!(value.1["compute"], 17);
}
fn shortcut(kind: u8, payload: &[u8]) -> Vec<u8> {
    let mut value = b"\0shortcuts\0\x000\0\x02appid\0".to_vec();
    value.extend(0x80000001u32.to_le_bytes());
    value.push(kind);
    value.extend(b"appname\0");
    value.extend(payload);
    value.extend([8, 8, 8]);
    value
}
#[test]
fn shortcuts_binary_types_utf16_and_truncation_match_reference() {
    let wide: Vec<u8> = "\u{feff} Wide Game \0"
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    let names = games::shortcut_strings(&shortcut(5, &wide), b"appname").unwrap();
    assert_eq!(names["2147483649"], "Wide Game");
    let ascii = shortcut(1, b" Game \0");
    assert_eq!(
        games::shortcut_strings(&ascii, b"appname").unwrap()["2147483649"],
        "Game"
    );
    for kind in [2, 3, 4, 6, 7, 10] {
        let payload = if [7, 10].contains(&kind) {
            vec![0; 8]
        } else {
            vec![0; 4]
        };
        assert!(
            games::shortcut_strings(&shortcut(kind, &payload), b"appname")
                .unwrap()
                .is_empty()
        );
    }
    for data in [
        vec![],
        vec![1],
        vec![8, 8],
        shortcut(42, b""),
        shortcut(1, &[255, 0]),
        shortcut(5, &[0x00, 0xD8, 0, 0]),
    ] {
        assert!(games::shortcut_strings(&data, b"appname").is_err());
    }
    for n in [1, 7, 16, 26, 31] {
        assert!(games::shortcut_strings(&ascii[..n.min(ascii.len() - 4)], b"appname").is_err());
    }
}
#[test]
fn icon_formats_and_invalid_data_sources_do_not_replace_cache() {
    let r = Root::new();
    r.put(
        "steam/userdata/1/config/grid/10_icon.png",
        b"\x89PNG\r\n\x1a\nfixture",
    );
    let mut icons = GameIcons::new(&r.0.join("steam"), Some(&r.0.join("data")));
    let source = format!(
        "data:image/png;base64,{}",
        STANDARD.encode(b"\x89PNG\r\n\x1a\nfixture")
    );
    let previous = icons.remember("10", "1", &source).unwrap();
    for source in [
        "data:image/png,not-base64",
        "data:application/json;base64,e30=",
        "data:image/png;base64,",
        "data:image/png;base64,??",
        "data:image/png;base64,aGVsbG8=",
        "https://evil.example/icon.png",
        "/customimages/20_icon.png",
    ] {
        assert!(icons.remember("10", "1", source).is_err());
        assert_eq!(
            icons.read("10", "1", None, true).unwrap()["revision"],
            previous["revision"]
        );
    }
    for (data, kind) in [
        (b"\xff\xd8\xff".as_slice(), "image/jpeg"),
        (b"\0\0\x01\0", "image/x-icon"),
        (b"GIF87a", "image/gif"),
        (b"GIF89a", "image/gif"),
        (b"RIFF1234WEBP", "image/webp"),
    ] {
        assert_eq!(icons::mime(data), Some(kind));
    }
    assert!(
        GameIcons::new(&r.0, None)
            .remember("10", "1", &source)
            .is_err()
    );
}
#[test]
fn icon_account_scope_empty_corrupt_and_future_schema_are_visible() {
    let r = Root::new();
    let grid = "steam/userdata/1/config/grid/10_icon.png";
    r.put(grid, b"");
    let mut icons = GameIcons::new(&r.0.join("steam"), Some(&r.0.join("data")));
    assert_eq!(
        icons.read("10", "1", None, false).unwrap()["revision"],
        "missing"
    );
    r.put(grid, b"not-an-image");
    assert_eq!(
        icons.read("10", "1", Some("missing"), false).unwrap(),
        json!({"revision":"missing"})
    );
    r.put(grid, b"\x89PNG\r\n\x1a\nfirst");
    let live = icons.read("10", "1", None, false).unwrap();
    assert!(
        icons
            .read("10", "1", Some(live["revision"].as_str().unwrap()), false)
            .unwrap()
            .get("source")
            .is_none()
    );
    assert!(icons.read("10", "2", None, false).unwrap()["source"].is_null());
    let url = live["source"].as_str().unwrap().to_string();
    icons.remember("10", "1", &url).unwrap();
    let path = icons.cache_path.clone().unwrap();
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch("PRAGMA user_version=999").unwrap();
    assert!(
        icons
            .remember("11", "1", &url)
            .unwrap_err()
            .0
            .contains("schema")
    );
    db.execute_batch("PRAGMA user_version=1;UPDATE icons SET mime='image/jpeg'")
        .unwrap();
    assert!(icons.read("10", "1", None, true).is_err());
}
#[test]
fn game_name_sources_include_external_fixture_libraries_and_shortcuts() {
    let r = Root::new();
    let extra = r.0.join("external-library");
    r.put(
        "steam/steamapps/libraryfolders.vdf",
        format!(
            "\"libraryfolders\"{{\"0\"{{\"path\" \"{}\"}}}}",
            extra.display()
        ),
    );
    r.put(
        "external-library/steamapps/appmanifest_42.acf",
        b"\"AppState\"{\"appid\" \"42\" \"name\" \"Fixture External\"}",
    );
    r.put(
        "steam/userdata/1/config/shortcuts.vdf",
        shortcut(1, b"Shortcut Fixture\0"),
    );
    let mut tracker = GameTracker::new(&r.0.join("proc"), &r.0.join("steam"));
    let names = tracker.resolve_names(vec!["42".into(), "2147483649".into(), "999".into()]);
    assert!(
        names
            .iter()
            .any(|v| v["game_id"] == "42" && v["name"] == "Fixture External")
    );
    assert!(
        names
            .iter()
            .any(|v| v["game_id"] == "2147483649" && v["name"] == "Shortcut Fixture")
    );
    tracker.observe_names(&[
        json!({"game_id":"bad","name":""}),
        json!({"game_id":"999","name":"Observed"}),
    ]);
    let names = tracker.resolve_names(vec!["999".into()]);
    assert_eq!(names[0]["name"], "Observed");
    assert!(tracker.scan().is_empty());
}
