//! Recovery refusal, persisted settings validation and real production-CLI failures.
use crate::{
    fan::FanController,
    sailing::{Sailing, restore_owned},
    util,
};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};
struct Root(PathBuf);
impl Root {
    fn new() -> Self {
        assert_eq!(std::env::current_dir().unwrap(), Path::new("/fixture"));
        let p = Path::new("/fixture").join(format!("failure-{}", util::uuid().unwrap()));
        let hw = p.join("sys/class/hwmon/hwmon1");
        fs::create_dir_all(&hw).unwrap();
        for (n, v) in [
            ("name", "steamdeck_hwmon"),
            ("max_battery_charge_level", "80"),
            ("fan1_target", "0"),
            ("fan1_input", "3400"),
            ("fan1_fault", "0"),
        ] {
            fs::write(hw.join(n), v).unwrap();
        }
        fs::create_dir(p.join("state")).unwrap();
        Self(p)
    }
    fn sys(&self) -> PathBuf {
        self.0.join("sys")
    }
    fn state(&self) -> PathBuf {
        self.0.join("state")
    }
    fn hardware(&self) -> PathBuf {
        self.sys()
            .join("class/hwmon/hwmon1/max_battery_charge_level")
    }
    fn new_sailing(&self) -> crate::util::Result<Sailing> {
        Sailing::new(
            &self.state(),
            &self.sys(),
            Path::new("/proc"),
            Path::new("/native/fixture-core"),
        )
    }
}
impl Drop for Root {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
#[test]
fn persisted_sailing_settings_reject_every_invalid_interval_before_hardware_access() {
    for saved in [
        json!({"enabled":1,"delta":10,"upper":80,"phase":"waiting"}),
        json!({"enabled":false,"delta":10,"upper":80,"phase":"bad"}),
        json!({"enabled":false,"delta":10,"upper":true,"phase":"waiting"}),
        json!({"enabled":false,"delta":10,"upper":101,"phase":"waiting"}),
        json!({"enabled":false,"delta":0,"upper":80,"phase":"waiting"}),
        json!({"enabled":false,"delta":81,"upper":80,"phase":"waiting"}),
        json!({"enabled":false,"lower":0,"upper":80,"phase":"waiting"}),
        json!({"enabled":true,"delta":61,"upper":80,"phase":"waiting"}),
        json!({"enabled":true,"delta":10,"upper":null,"phase":"waiting"}),
    ] {
        let root = Root::new();
        util::atomic_json(&root.state().join("settings.json"), &saved).unwrap();
        assert!(root.new_sailing().is_err(), "{saved}");
        assert_eq!(util::read_int(root.hardware()).unwrap(), 80);
    }
}
fn record(root: &Root) -> Value {
    json!({"session":"owner","active":true,"hardware":root.hardware(),"original":80,"owned":70,"pending":null,"native_changed":false})
}
#[test]
fn charge_recovery_handles_pending_and_native_external_or_original_owners() {
    let root = Root::new();
    for (actual, changes, reason, expected) in [
        (80, json!({}), "already_restored", 80),
        (70, json!({"owned":80,"pending":70}), "restored", 80),
        (90, json!({}), "hardware_changed", 90),
        (70, json!({"native_changed":true}), "native_changed", 70),
    ] {
        let mut r = record(&root);
        r.as_object_mut()
            .unwrap()
            .extend(changes.as_object().unwrap().clone());
        fs::write(root.hardware(), actual.to_string()).unwrap();
        util::atomic_json(&root.state().join("recovery.json"), &r).unwrap();
        assert_eq!(
            restore_owned(&root.state(), "owner", &root.sys()).unwrap(),
            reason
        );
        assert_eq!(util::read_int(root.hardware()).unwrap(), expected);
        assert_eq!(
            util::bounded_json(&root.state().join("recovery.json"), 65536).unwrap()["active"],
            false
        );
    }
}
#[test]
fn charge_recovery_refuses_wrong_hardware_and_invalid_original_without_side_effects() {
    let root = Root::new();
    let foreign = root.0.join("foreign-limit");
    fs::write(&foreign, b"42").unwrap();
    for changes in [
        json!({"hardware":foreign}),
        json!({"hardware":null}),
        json!({"original":0}),
        json!({"original":true}),
    ] {
        let mut r = record(&root);
        r.as_object_mut()
            .unwrap()
            .extend(changes.as_object().unwrap().clone());
        util::atomic_json(&root.state().join("recovery.json"), &r).unwrap();
        assert!(restore_owned(&root.state(), "owner", &root.sys()).is_err());
        assert_eq!(fs::read(&foreign).unwrap(), b"42");
        assert_eq!(util::read_int(root.hardware()).unwrap(), 80);
    }
}
#[test]
fn unavailable_battery_native_and_guard_state_never_take_over() {
    let root = Root::new();
    let mut s = root.new_sailing().unwrap();
    for limit in [0, 101] {
        assert!(s.update_native(true, limit).is_err());
    }
    s.now = 100.0;
    s.update_native(true, 80).unwrap();
    for changes in [json!({"battery_percent":null}), json!({"supply":"unknown"})] {
        let mut sample = json!({"timestamp":1000,"monotonic":100,"boottime":100,"battery_percent":75,"battery_state":"Not charging","supply":"external","current_a":0});
        sample
            .as_object_mut()
            .unwrap()
            .extend(changes.as_object().unwrap().clone());
        assert!(s.set_mode(true, 10, &sample).is_err());
        assert_eq!(s.snapshot()["enabled"], false);
        assert_eq!(util::read_int(root.hardware()).unwrap(), 80);
    }
    s.close().unwrap();
}
#[test]
fn fan_controller_rejects_invalid_previous_session_and_closed_changes() {
    let root = Root::new();
    util::atomic_json(
        &root.state().join("state.json"),
        &json!({"session":"../../unowned","active":true}),
    )
    .unwrap();
    assert!(
        FanController::new(
            &root.state(),
            &root.sys(),
            Path::new("/proc"),
            Path::new("/native/fixture-core")
        )
        .is_err()
    );
    fs::remove_file(root.state().join("state.json")).unwrap();
    let mut fan = FanController::new(
        &root.state(),
        &root.sys(),
        Path::new("/proc"),
        Path::new("/native/fixture-core"),
    )
    .unwrap();
    assert!(fan.set_mode("bad-mode").is_err());
    fan.close().unwrap();
    assert!(fan.set_mode("maximum").is_err());
}
#[test]
fn persisted_receipts_reject_bad_schema_and_keep_latest_duplicate_without_repeating_work() {
    use crate::storage_operations::StorageOperations;
    let root = Root::new();
    let id = util::uuid().unwrap();
    let valid = json!({"operation_id":id,"category":"history","state":"completed","categories":["history"],"completed_categories":["history"]});
    for body in [
        json!({"version":2,"operations":[]}),
        json!({"version":1,"operations":{}}),
        json!({"version":1,"operations":vec![valid.clone();65]}),
    ] {
        util::atomic_json(&root.state().join(".storage-operations.json"), &body).unwrap();
        assert!(StorageOperations::new(&root.state(), 100.0).is_err());
    }
    for changes in [
        json!({"operation_id":null}),
        json!({"category":"foreign"}),
        json!({"state":"invalid"}),
        json!({"categories":null}),
        json!({"completed_categories":null}),
        json!({"completed_categories":["foreign"]}),
    ] {
        let mut bad = valid.clone();
        bad.as_object_mut()
            .unwrap()
            .extend(changes.as_object().unwrap().clone());
        util::atomic_json(
            &root.state().join(".storage-operations.json"),
            &json!({"version":1,"operations":[bad]}),
        )
        .unwrap();
        assert!(StorageOperations::new(&root.state(), 100.0).is_err());
    }
    let mut latest = valid.clone();
    latest["state"] = json!("failed");
    util::atomic_json(
        &root.state().join(".storage-operations.json"),
        &json!({"version":1,"operations":[valid,latest.clone()]}),
    )
    .unwrap();
    let mut ops = StorageOperations::new(&root.state(), 100.0).unwrap();
    assert_eq!(ops.get(&id).unwrap(), latest);
    assert!(ops.finish("missing", None, 101.0).is_err());
    assert!(
        ops.affect("missing", &std::collections::BTreeSet::from(["history"]))
            .is_err()
    );
    let next = util::uuid().unwrap();
    ops.begin(&next, "health", 102.0).unwrap();
    ops.affect(&next, &std::collections::BTreeSet::from(["health"]))
        .unwrap();
    assert_eq!(
        ops.finish(&next, Some("injected partial failure"), 103.0)
            .unwrap()["state"],
        "partial"
    );
}
#[test]
fn health_capacity_fallbacks_overflow_calendar_and_future_schema_are_checked() {
    use crate::health::{BatteryHealth, capacity_ratio, read_capacity};
    let root = Root::new();
    let battery = root.0.join("battery");
    fs::create_dir(&battery).unwrap();
    for (name, value) in [
        ("charge_full", "5100000"),
        ("energy_full_design", "50000000"),
        ("voltage_min_design", "8000000"),
    ] {
        fs::write(battery.join(name), value).unwrap();
    }
    let (ratio, full, design, unit) = read_capacity(Some(&battery)).unwrap();
    assert_eq!(unit, "Wh");
    assert!((ratio - 81.6).abs() < 1e-10);
    assert!((full - 40.8).abs() < 1e-10);
    assert_eq!(design, 50.0);
    assert_eq!(
        capacity_ratio(Some(1e308), Some(1e-308), Some(48.0), Some(50.0)),
        Some(96.0)
    );
    assert_eq!(capacity_ratio(Some(5e-324), Some(1e308), None, None), None);
    for design in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        assert_eq!(capacity_ratio(Some(1.0), Some(design), None, None), None);
    }
    let health = BatteryHealth::new(&root.state());
    assert!(health.history().unwrap().is_empty());
    assert!(!health.record(None, 1000.0).unwrap());
    for timestamp in [0.0, -1.0, f64::NAN, f64::INFINITY, i64::MAX as f64] {
        assert!(health.record(Some(&battery), timestamp).is_err());
    }
    let db = rusqlite::Connection::open(&health.path).unwrap();
    db.execute_batch("PRAGMA user_version=999").unwrap();
    assert!(health.history().is_err());
    assert!(health.record(Some(&battery), 1000.0).is_err());
}
#[test]
fn charge_history_live_state_and_recording_age_never_create_unobserved_duration() {
    use crate::charging::ChargeHistory;
    let sample = |t: f64, state: &str| json!({"timestamp":1000.0+t,"monotonic":100.0+t,"boottime":100.0+t,"battery_state":state});
    let mut charge = ChargeHistory::new(1.0);
    assert_eq!(
        charge.status(1000.0, "Full", true)["reason"],
        "charge_end_unobserved"
    );
    assert_eq!(
        charge.status(1000.0, "Unknown", true)["reason"],
        "battery_state_unknown"
    );
    charge.observe(&sample(0.0, "Charging")).unwrap();
    assert_eq!(
        charge.status(1000.0, "Full", true)["reason"],
        "charge_end_unobserved"
    );
    assert_eq!(
        charge.status(1000.0, "Charging", true)["reason"],
        "charging"
    );
    charge.observe(&sample(1.0, "Full")).unwrap();
    assert_eq!(
        charge.status(1000.0, "Full", true)["reason"],
        "clock_discontinuity"
    );
    assert_eq!(
        charge.status(1001.0, "Full", false)["reason"],
        "sampling_stale"
    );
    assert!(charge.status(1001.0, "Charging", true)["ended_at"].is_null());
    charge.observe(&sample(2.0, "Unknown")).unwrap();
    assert_eq!(
        charge.status(1002.0, "Full", true)["reason"],
        "battery_state_unknown"
    );
    let mut fresh = ChargeHistory::new(1.0);
    fresh.observe(&sample(0.0, "Charging")).unwrap();
    fresh.observe(&sample(1.0, "Unknown")).unwrap();
    assert_eq!(
        fresh.status(1001.0, "Full", true)["reason"],
        "charge_end_unobserved"
    );
}
#[test]
fn independent_guard_start_failure_leaves_hardware_original_and_releases_owner_lock() {
    let root = Root::new();
    let mut s = Sailing::new(
        &root.state(),
        &root.sys(),
        Path::new("/proc"),
        Path::new("/usr/bin/false"),
    )
    .unwrap();
    s.now = 100.0;
    s.update_native(true, 80).unwrap();
    assert!(root.new_sailing().is_err());
    let sample = json!({"timestamp":1000,"monotonic":100,"boottime":100,"battery_percent":75,"battery_state":"Not charging","supply":"external","current_a":0});
    assert!(
        s.set_mode(true, 10, &sample)
            .unwrap_err()
            .0
            .contains("guard did not start")
    );
    assert_eq!(s.snapshot()["enabled"], false);
    assert_eq!(util::read_int(root.hardware()).unwrap(), 80);
    s.close().unwrap();
    assert!(root.new_sailing().is_ok());
    for limit in [0, 101] {
        assert!(crate::sailing::write_limit(&root.hardware(), limit).is_err());
        assert_eq!(util::read_int(root.hardware()).unwrap(), 80);
    }
}
#[test]
fn fan_facade_observes_external_target_and_never_undoes_new_owner() {
    let root = Root::new();
    util::atomic_json(
        &root.state().join("system.json"),
        &json!({"active":true,"invocation":"original","job":0,"downloads":false,"sleeping":false}),
    )
    .unwrap();
    let mut fan = FanController::new(
        &root.state(),
        &root.sys(),
        Path::new("/proc"),
        Path::new("/native/fixture-core"),
    )
    .unwrap();
    assert_eq!(fan.set_mode("maximum").unwrap()["mode"], "maximum");
    assert_eq!(fan.set_mode("maximum").unwrap()["mode"], "maximum");
    fs::write(root.sys().join("class/hwmon/hwmon1/fan1_target"), b"2000").unwrap();
    let status = fan.status().unwrap();
    assert!(status["mode"].is_null());
    assert!(["restoring", "conflict"].contains(&status["phase"].as_str().unwrap()));
    assert_eq!(fan.set_mode("automatic").unwrap()["phase"], "conflict");
    assert_eq!(
        util::read_int(root.sys().join("class/hwmon/hwmon1/fan1_target")).unwrap(),
        2000
    );
    fan.close().unwrap();
}
fn cli(arguments: &[&str], input: &[u8]) -> std::process::Output {
    let mut command = Command::new("/native/production-core");
    command
        .args(arguments)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command.spawn().unwrap();
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(input);
    }
    child.wait_with_output().unwrap()
}
#[test]
fn default_build_rejects_fixture_flags_missing_values_and_unavailable_environment() {
    for args in [
        vec![],
        vec!["--runtime-dir"],
        vec!["--manual"],
        vec!["--sys-root", "/fixture"],
        vec!["--fixture-root", "/fixture"],
        vec!["--unknown", "x"],
        vec!["--sailing-guard"],
        vec!["--fan-worker"],
        vec!["--runtime-dir", "/fixture/never-created", "--manual"],
    ] {
        let output = cli(&args, b"");
        assert!(!output.status.success(), "{args:?}");
        assert!(output.stderr.starts_with(b"Power Timeline Rust backend:"));
    }
    let version = cli(&["--version"], b"");
    assert!(version.status.success());
    assert!(version.stdout.starts_with(b"power-timeline-core 0.7.0-rc.1"));
}
#[test]
fn production_rpc_protocol_rejects_malformed_frames_and_unload_after_eof_is_clean() {
    let root = Root::new();
    let runtime = root.0.join("data");
    let args = [
        "--runtime-dir",
        runtime.to_str().unwrap(),
        "--steam-root",
        "/fixture/missing-steam",
        "--plugin-root",
        "/app",
    ];
    for input in [
        b"not-json\n".as_slice(),
        b"{\"id\":true,\"method\":\"get_snapshot\"}\n",
        b"{\"id\":1,\"method\":\"\"}\n",
        b"{\"id\":1,\"method\":\"get_snapshot\",\"params\":[]}\n",
        b"{\"id\":1,\"method\":\"get_snapshot\"}",
    ] {
        assert!(!cli(&args, input).status.success());
    }
    let output = cli(
        &args,
        b"{\"id\":1,\"method\":\"unknown_method\"}\n{\"id\":2,\"method\":\"shutdown\"}\n",
    );
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let replies: Vec<Value> = String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .map(|s| serde_json::from_str(s).unwrap())
        .collect();
    assert!(
        replies
            .iter()
            .any(|r| r["id"] == 1 && r["error"].is_object())
    );
    assert!(
        replies
            .iter()
            .any(|r| r["id"] == 2 && r["result"]["stopped"] == true)
    );
    assert!(cli(&args, b"").status.success());
}
