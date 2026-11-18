//! Tests that intentionally touch native I/O run only in the fixture build and OS sandbox.
use crate::{
    history::History,
    recorder::Recorder,
    storage::SampleReader,
    util::{self, num},
};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

struct Root(PathBuf);
impl Root {
    fn new() -> Self {
        assert_eq!(
            std::env::current_dir().unwrap(),
            Path::new("/fixture"),
            "native I/O tests require the OS-isolated fixture launcher"
        );
        assert_eq!(
            fs::read_to_string("/fixture/.power-timeline-fixture").unwrap(),
            "power-timeline-fixture-v1\n"
        );
        let path = Path::new("/fixture").join(format!("rust-{}", util::uuid().unwrap()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
    fn recorder(&self, interval: f64, max: u64) -> Recorder {
        let mut r = Recorder::new(&self.0, interval, max).unwrap();
        r.start().unwrap();
        r
    }
}
impl Drop for Root {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
fn sample(t: f64, power: Option<f64>) -> Value {
    json!({"timestamp":1000.0+t,"monotonic":100.0+t,"boottime":100.0+t,"battery_percent":80.0,"supply":"battery","battery_state":"Discharging","battery_w":power,"system_w":power,"apu_w":5.0,"cpu_w":2.0,"soc_w":1.0,"gpu_w":2.0,"errors":{}})
}
fn game(pid: i64, start: i64) -> Value {
    json!({"game_id":"10","name":"Game 10","processes":[{"pid":pid,"start_ticks":start,"cpu_ticks":1,"gpu_ns":1}],"cpu_total_ticks":100,"gpu_complete":true})
}
fn estimate() -> Value {
    json!({"10":{"cpu_wh":0.001,"gpu_wh":0.002,"model":"activity-weighted-v1","reasons":[]}})
}
fn history(r: &Recorder) -> History<'_> {
    History {
        db: r.storage.connection().unwrap(),
        status: &r.status,
        interval: r.interval,
    }
}
fn near(value: &Value, expected: f64) {
    assert!(
        (num(value).unwrap() - expected).abs() < 1e-10,
        "{value} != {expected}"
    );
}
#[test]
fn temperature_history_reopens_older_v2_and_keeps_independent_gaps() {
    let root = Root::new();
    let mut recorder = root.recorder(1.0, 1024 * 1024);
    recorder
        .ingest(&sample(0.0, Some(10.0)), &[], &json!({}))
        .unwrap();
    recorder.close().unwrap();
    let old = rusqlite::Connection::open(&recorder.storage.path).unwrap();
    for (_, column) in crate::model::TEMPERATURE_FIELDS {
        old.execute_batch(&format!("ALTER TABLE samples DROP COLUMN {column};"))
            .unwrap();
    }
    drop(old);
    recorder.start().unwrap();
    assert_eq!(
        history(&recorder).temperatures(1000.0, 1000.0, 30).unwrap()["chip_c"],
        json!([])
    );
    for (time, chip, battery) in [
        (1, Some(60_125), 30_000),
        (2, Some(61_000), 31_000),
        (3, None, 32_000),
        (4, Some(63_125), 33_000),
        (5, Some(64_000), 34_000),
        (10, Some(65_000), 35_000),
    ] {
        let mut reading = sample(time as f64, Some(10.0));
        reading["temperatures_mc"] = json!([chip, battery, null, null]);
        recorder.ingest(&reading, &[], &json!({})).unwrap();
    }
    recorder.close().unwrap();
    recorder.start().unwrap();
    let snapshot = recorder.storage.snapshot().unwrap();
    let query = History {
        db: &snapshot,
        status: &recorder.status,
        interval: 1.0,
    };
    let series = query.temperatures(1000.0, 1010.0, 30).unwrap();
    let chip = series["chip_c"].as_array().unwrap();
    assert_eq!(
        chip.iter()
            .map(|p| p["celsius"].as_f64().unwrap())
            .collect::<Vec<_>>(),
        vec![60.125, 61.0, 63.125, 64.0, 65.0]
    );
    assert_eq!(chip[0]["segment"], chip[1]["segment"]);
    assert_ne!(chip[1]["segment"], chip[2]["segment"]);
    assert_ne!(chip[3]["segment"], chip[4]["segment"]);
    let battery = series["battery_c"].as_array().unwrap();
    assert_eq!(battery[1]["segment"], battery[3]["segment"]);
    assert_eq!(series["wireless_c"], json!([]));
    let capped = query.temperatures(1000.0, 1010.0, 2).unwrap();
    assert_eq!(capped["chip_c"].as_array().unwrap().len(), 2);
    assert_ne!(
        capped["chip_c"][0]["segment"],
        capped["chip_c"][1]["segment"]
    );
    assert_eq!(
        query
            .timeline(&json!(1000), &json!(1010), &json!(30), &Value::Null)
            .unwrap()["points"][0]["system_w"],
        10.0
    );
}

fn boundary_probe() {
    assert_eq!(std::env::current_dir().unwrap(), Path::new("/fixture"));
    let proof: Value =
        serde_json::from_slice(&fs::read("/fixture/native-probe.json").unwrap()).unwrap();
    assert!(fs::read(proof["outside_file"].as_str().unwrap()).is_err());
    assert!(!Path::new("/sys/class/power_supply").exists());
    assert!(!Path::new("/dev/mem").exists());
    assert!(!Path::new("/run").exists());
    assert!(!Path::new(&format!("/proc/{}/stat", proof["host_pid"])).exists());
    assert_ne!(
        fs::read_link("/proc/self/ns/net")
            .unwrap()
            .to_string_lossy(),
        proof["host_network"].as_str().unwrap()
    );
    assert_ne!(
        fs::read_link("/proc/self/ns/pid")
            .unwrap()
            .to_string_lossy(),
        proof["host_pid_namespace"].as_str().unwrap()
    );
    let forbidden = Path::new("/app").join(format!(".native-boundary-{}", util::uuid().unwrap()));
    assert!(fs::write(forbidden, b"sandbox probe").is_err());
    let address = "1.1.1.1:443".parse().unwrap();
    assert!(
        std::net::TcpStream::connect_timeout(&address, std::time::Duration::from_millis(300))
            .is_err()
    );
    let allowed = Path::new("/fixture").join(format!("native-write-{}", util::uuid().unwrap()));
    fs::write(&allowed, b"owned").unwrap();
    assert_eq!(fs::read(&allowed).unwrap(), b"owned");
    fs::remove_file(allowed).unwrap();
}
#[test]
fn native_boundary_and_descendants_cannot_reach_host() {
    boundary_probe();
    let status = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "native_tests::native_child_boundary_probe",
            "--nocapture",
        ])
        .status()
        .unwrap();
    assert!(status.success());
}
#[test]
fn native_child_boundary_probe() {
    boundary_probe();
}
#[test]
fn trapezoid_and_clipped_sessions_do_not_depend_on_plot_budget() {
    let root = Root::new();
    let mut r = root.recorder(1.0, 256 * 1024 * 1024);
    r.ingest(&sample(0.0, Some(0.0)), &[game(100, 1)], &json!({}))
        .unwrap();
    r.ingest(&sample(1.0, Some(12.0)), &[game(100, 1)], &estimate())
        .unwrap();
    r.ingest(&sample(2.0, Some(24.0)), &[game(100, 1)], &estimate())
        .unwrap();
    let view = history(&r);
    let timeline = view
        .timeline(&json!(1000), &json!(1002), &json!(2), &Value::Null)
        .unwrap();
    assert_eq!(timeline["points"].as_array().unwrap().len(), 2);
    near(&timeline["system_wh"], 24.0 / 3600.0);
    near(&timeline["coverage_seconds"], 2.0);
    let clipped = view
        .timeline(&json!(1000.5), &json!(1001.5), &json!(600), &Value::Null)
        .unwrap();
    near(&clipped["system_wh"], 12.0 / 3600.0);
    near(&clipped["coverage_seconds"], 1.0);
    let sessions = view
        .game_history(
            &json!("10"),
            &json!(1000.5),
            &json!(1001.5),
            &json!("system"),
            &json!("recent"),
            &json!(0),
            &json!(50),
        )
        .unwrap();
    let session = &sessions["sessions"][0];
    near(&session["system_wh"], 12.0 / 3600.0);
    near(&session["cpu_wh"], 0.001);
    near(&session["process_wh"], 0.003);
    near(&session["system_seconds"], 1.0);
    r.close().unwrap();
}
#[test]
fn every_discontinuity_breaks_measured_and_estimated_sessions() {
    let cases = [
        (json!({"monotonic":99}), "clock_discontinuity"),
        (
            json!({"timestamp":999,"boottime":102}),
            "clock_discontinuity",
        ),
        (json!({"boottime":100}), "clock_discontinuity"),
        (json!({"timestamp":1010}), "clock_discontinuity"),
        (
            json!({"timestamp":1010,"monotonic":110,"boottime":101}),
            "clock_discontinuity",
        ),
        (json!({"boottime":102}), "suspend"),
        (
            json!({"timestamp":1004,"monotonic":104,"boottime":104}),
            "sampling_gap",
        ),
    ];
    for (changes, reason) in cases {
        let root = Root::new();
        let mut r = root.recorder(1.0, 256 * 1024 * 1024);
        r.ingest(&sample(0.0, Some(12.0)), &[game(100, 1)], &json!({}))
            .unwrap();
        let mut next = sample(1.0, Some(12.0));
        next.as_object_mut()
            .unwrap()
            .extend(changes.as_object().unwrap().clone());
        r.ingest(&next, &[game(100, 1)], &estimate()).unwrap();
        assert_eq!(r.snapshot().unwrap()["sample"]["break_reason"], reason);
        let sessions = history(&r)
            .sessions(Some("10"), None, None, None, false)
            .unwrap();
        assert_eq!(sessions.len(), 2);
        assert!(sessions.iter().all(|s| s["system_wh"].is_null()));
        let timeline = history(&r)
            .timeline(&json!(990), &json!(1020), &json!(600), &Value::Null)
            .unwrap();
        assert!(timeline["system_wh"].is_null());
        near(&timeline["coverage_seconds"], 0.0);
        assert!(
            timeline["events"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["kind"] == "gap" && e["label"] == reason)
        );
        r.close().unwrap();
    }
}
#[test]
fn long_suspend_and_legacy_labels_preserve_original_boundaries() {
    let root = Root::new();
    let mut r = root.recorder(1.0, 256 * 1024 * 1024);
    r.ingest(&sample(0.0, Some(12.0)), &[game(100, 1)], &json!({}))
        .unwrap();
    r.ingest(&sample(1.0, Some(0.0)), &[game(100, 1)], &estimate())
        .unwrap();
    let mut after = sample(18985.366, None);
    after["monotonic"] = json!(104.434);
    r.ingest(&after, &[game(100, 1)], &estimate()).unwrap();
    let db = r.storage.connection().unwrap();
    let id = crate::storage::intern(db, Some("clock_discontinuity")).unwrap();
    db.execute(
        "UPDATE samples SET break_reason_id=? WHERE id=(SELECT MAX(id) FROM samples)",
        [id],
    )
    .unwrap();
    let mut next = sample(18986.366, Some(12.0));
    next["monotonic"] = json!(105.434);
    r.ingest(&next, &[game(100, 1)], &estimate()).unwrap();
    let timeline = history(&r)
        .timeline(&json!(1002), &json!(19980), &json!(600), &Value::Null)
        .unwrap();
    assert!(timeline["points"].as_array().unwrap().is_empty());
    let sleep = timeline["events"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["label"] == "suspend")
        .unwrap();
    assert_eq!(sleep["timestamp"], json!(1001.0));
    assert_eq!(sleep["after"]["break_reason"], "clock_discontinuity");
    near(&sleep["before"]["system_w"], 0.0);
    assert!(sleep["after"]["system_w"].is_null());
    r.close().unwrap();
}
#[test]
fn pid_reuse_ends_session_but_surviving_process_keeps_it() {
    let root = Root::new();
    let mut r = root.recorder(1.0, 256 * 1024 * 1024);
    let first = game(100, 1);
    let second = game(101, 2);
    r.ingest(&sample(0.0, Some(12.0)), &[first.clone()], &json!({}))
        .unwrap();
    let original = r.snapshot().unwrap()["sessions"][0]["session_id"].clone();
    let mut combined = first;
    combined["processes"]
        .as_array_mut()
        .unwrap()
        .push(second["processes"][0].clone());
    r.ingest(&sample(1.0, Some(12.0)), &[combined], &estimate())
        .unwrap();
    r.ingest(&sample(2.0, Some(12.0)), &[second], &estimate())
        .unwrap();
    assert_eq!(r.snapshot().unwrap()["sessions"][0]["session_id"], original);
    r.ingest(&sample(3.0, Some(12.0)), &[game(101, 9)], &estimate())
        .unwrap();
    assert_ne!(r.snapshot().unwrap()["sessions"][0]["session_id"], original);
    assert_eq!(
        history(&r)
            .sessions(Some("10"), None, None, None, false)
            .unwrap()
            .len(),
        2
    );
    r.close().unwrap();
}
#[test]
fn readonly_history_copy_is_independent_of_later_writes() {
    let root = Root::new();
    let mut r = root.recorder(1.0, 256 * 1024 * 1024);
    r.ingest(&sample(0.0, Some(12.0)), &[], &json!({})).unwrap();
    let snapshot = r.storage.snapshot().unwrap();
    r.ingest(&sample(1.0, Some(12.0)), &[], &json!({})).unwrap();
    assert_eq!(
        snapshot
            .query_row("SELECT COUNT(*) FROM samples", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert!(snapshot.execute("DELETE FROM samples", []).is_err());
    r.close().unwrap();
}
#[test]
fn ownership_lock_and_restart_recover_active_sessions() {
    let root = Root::new();
    let mut r = root.recorder(1.0, 256 * 1024 * 1024);
    r.ingest(&sample(0.0, Some(12.0)), &[game(100, 1)], &json!({}))
        .unwrap();
    let mut contender = Recorder::new(&root.0, 1.0, 256 * 1024 * 1024).unwrap();
    assert!(contender.start().is_err());
    r.close().unwrap();
    contender.start().unwrap();
    let sessions = history(&contender)
        .sessions(None, None, None, None, false)
        .unwrap();
    assert_eq!(sessions[0]["status"], "interrupted");
    assert!(
        contender.snapshot().unwrap()["sessions"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    contender.close().unwrap();
}
#[test]
fn reset_replaces_only_history_and_preserves_health_and_backup() {
    let root = Root::new();
    fs::write(root.0.join("battery-health.sqlite3"), b"health-owned").unwrap();
    fs::write(root.0.join("timeline.pre-typed-1.sqlite3"), b"backup-owned").unwrap();
    let mut r = root.recorder(1.0, 256 * 1024 * 1024);
    r.ingest(&sample(0.0, Some(12.0)), &[game(100, 1)], &json!({}))
        .unwrap();
    let epoch = r.epoch.clone();
    r.reset().unwrap();
    assert_ne!(epoch, r.epoch);
    assert!(r.latest.is_none());
    assert_eq!(
        r.storage
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM samples", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        fs::read(root.0.join("battery-health.sqlite3")).unwrap(),
        b"health-owned"
    );
    assert_eq!(
        fs::read(root.0.join("timeline.pre-typed-1.sqlite3")).unwrap(),
        b"backup-owned"
    );
    r.close().unwrap();
}
#[test]
fn rolling_quota_prunes_transactionally_and_keeps_dictionary_integrity() {
    let root = Root::new();
    let mut r = root.recorder(1.0, 192 * 1024);
    for i in 0..1500 {
        let mut s = sample(i as f64, Some(12.0));
        s["errors"] = json!({"fixture":format!("unique-{i}-{}","x".repeat(200))});
        r.ingest(&s, &[game(100, 1)], &estimate()).unwrap();
    }
    let db = r.storage.connection().unwrap();
    assert!(
        db.query_row("SELECT COUNT(*) FROM samples", [], |row| row
            .get::<_, i64>(0))
            .unwrap()
            < 1500
    );
    assert!(
        !db.prepare("PRAGMA foreign_key_check")
            .unwrap()
            .exists([])
            .unwrap()
    );
    assert_eq!(r.status, "recording");
    assert!(r.storage.size() <= 192 * 1024);
    let rows = crate::util::query(db, "SELECT * FROM samples ORDER BY id", &[]).unwrap();
    let reader = SampleReader::new(db).unwrap();
    assert!(rows.iter().all(|row| reader.decode(row).is_ok()));
    assert!(
        history(&r).sessions(None, None, None, None, false).unwrap()[0]["reasons"]
            .as_array()
            .unwrap()
            .contains(&json!("history_trimmed"))
    );
    r.close().unwrap();
}

#[test]
fn bucket_caps_keep_extrema_events_and_measured_accounting() {
    let root = Root::new();
    let mut r = root.recorder(60.0, 256 * 1024 * 1024);
    for minute in 0..41 {
        let mut value = sample((minute * 60) as f64, Some(12.0));
        value["system_w"] = json!(if minute == 17 { 40.0 } else { 12.0 });
        value["cpu_w"] = json!(if minute == 29 { 7.0 } else { 2.0 });
        r.ingest(&value, &[], &json!({})).unwrap();
    }
    let full = history(&r)
        .timeline(&json!(1000), &json!(3400), &json!(600), &json!(60))
        .unwrap();
    for cap in [2, 8] {
        let reduced = history(&r)
            .timeline(&json!(1000), &json!(3400), &json!(cap), &json!(60))
            .unwrap();
        let points = reduced["points"].as_array().unwrap();
        let original = full["points"].as_array().unwrap();
        assert_eq!(points.len(), cap);
        assert_eq!(points.first(), original.first());
        assert_eq!(points.last(), original.last());
        assert_eq!(reduced["events"], full["events"]);
        assert_eq!(reduced["system_wh"], full["system_wh"]);
        assert_eq!(reduced["coverage_seconds"], full["coverage_seconds"]);
        if cap == 8 {
            assert_eq!(
                points
                    .iter()
                    .filter_map(|p| num(&p["system_w"]))
                    .fold(0.0, f64::max),
                40.0
            );
            assert_eq!(
                points
                    .iter()
                    .filter_map(|p| num(&p["cpu_w"]))
                    .fold(0.0, f64::max),
                7.0
            );
        }
    }
    r.close().unwrap();
}
#[test]
fn small_bucket_budget_does_not_reconnect_hidden_nulls_or_gaps() {
    let root = Root::new();
    let mut r = root.recorder(60.0, 256 * 1024 * 1024);
    for minute in [0, 1, 2, 3, 4, 10, 11, 12] {
        let mut value = sample((minute * 60) as f64, Some(12.0));
        if minute == 3 {
            value["cpu_w"] = Value::Null;
        }
        r.ingest(&value, &[], &json!({})).unwrap();
    }
    let full = history(&r)
        .timeline(&json!(1000), &json!(1720), &json!(600), &json!(60))
        .unwrap();
    let reduced = history(&r)
        .timeline(&json!(1000), &json!(1720), &json!(2), &json!(60))
        .unwrap();
    assert_eq!(
        reduced["points"][0]["timestamp"],
        full["points"][0]["timestamp"]
    );
    assert_eq!(reduced["points"][1]["timestamp"], 1720.0);
    assert_ne!(
        reduced["points"][0]["segment"],
        reduced["points"][1]["segment"]
    );
    r.close().unwrap();
}
#[test]
fn bucket_tails_break_across_unavailable_battery_readings() {
    let root = Root::new();
    let mut r = root.recorder(300.0, 256 * 1024 * 1024);
    for (time, battery) in [
        (0, Some(90)),
        (60, Some(89)),
        (120, Some(88)),
        (300, Some(80)),
        (360, Some(79)),
        (600, None),
        (900, Some(70)),
    ] {
        let mut value = sample(time as f64, Some(12.0));
        value["battery_percent"] = json!(battery);
        r.ingest(&value, &[], &json!({})).unwrap();
    }
    let timeline = history(&r)
        .timeline(&json!(1000), &json!(1900), &json!(600), &json!(300))
        .unwrap();
    let points = timeline["points"].as_array().unwrap();
    assert_eq!(
        points
            .iter()
            .map(|p| num(&p["timestamp"]).unwrap())
            .collect::<Vec<_>>(),
        vec![1120.0, 1360.0, 1900.0]
    );
    assert_eq!(
        points
            .iter()
            .map(|p| num(&p["battery_percent"]).unwrap())
            .collect::<Vec<_>>(),
        vec![88.0, 79.0, 70.0]
    );
    assert_eq!(points[0]["segment"], points[1]["segment"]);
    assert_ne!(points[1]["segment"], points[2]["segment"]);
    r.close().unwrap();
}
