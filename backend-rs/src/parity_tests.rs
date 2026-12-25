//! Legacy behavior parity. Native I/O is permitted only in the marked OS fixture.
use crate::{
    history::History,
    recorder::Recorder,
    util::{self, num},
};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    fs,
    path::{Path, PathBuf},
};

pub(super) struct Root(pub PathBuf);
impl Root {
    pub fn new() -> Self {
        assert_eq!(std::env::current_dir().unwrap(), Path::new("/fixture"));
        assert_eq!(
            fs::read_to_string("/fixture/.power-timeline-fixture").unwrap(),
            "power-timeline-fixture-v1\n"
        );
        let path = Path::new("/fixture").join(format!("parity-{}", util::uuid().unwrap()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
    pub fn put(&self, name: &str, data: impl AsRef<[u8]>) -> PathBuf {
        let path = self.0.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, data).unwrap();
        path
    }
    pub fn recorder(&self, max: u64) -> Recorder {
        let mut r = Recorder::new(&self.0, 1.0, max).unwrap();
        r.start().unwrap();
        r
    }
}
impl Drop for Root {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
pub(super) const MAX: u64 = 256 * 1024 * 1024;
pub(super) fn sample(t: f64) -> Value {
    json!({"timestamp":1000.0+t,"monotonic":100.0+t,"boottime":100.0+t,"battery_percent":80.0,"supply":"battery","battery_state":"Discharging","battery_w":12.0,"system_w":12.0,"apu_w":5.0,"cpu_w":2.0,"soc_w":1.0,"gpu_w":2.0,"errors":{}})
}
pub(super) fn game(id: &str) -> Value {
    json!({"game_id":id,"name":format!("Game {id}"),"processes":[{"pid":id.parse::<i64>().unwrap()*10,"start_ticks":1,"cpu_ticks":1}],"cpu_total_ticks":100,"gpu_complete":true})
}
pub(super) fn estimate(id: &str, cpu: Value, gpu: Value) -> Value {
    json!({id:{"cpu_wh":cpu,"gpu_wh":gpu,"model":"activity-weighted-v1","reasons":[]}})
}
pub(super) fn estimates() -> Value {
    estimate("10", json!(0.001), json!(0.002))
}
pub(super) fn history(r: &Recorder) -> History<'_> {
    History {
        db: r.storage.connection().unwrap(),
        status: &r.status,
        interval: r.interval,
    }
}
pub(super) fn timeline(r: &Recorder, start: f64, end: f64) -> Value {
    history(r)
        .timeline(&json!(start), &json!(end), &json!(600), &Value::Null)
        .unwrap()
}
pub(super) fn sessions(r: &Recorder) -> Vec<Value> {
    history(r).sessions(None, None, None, None, false).unwrap()
}
pub(super) fn near(value: &Value, expected: f64) {
    assert!(
        (num(value).unwrap() - expected).abs() < 1e-9,
        "{value} != {expected}"
    );
}
pub(super) fn ingest(r: &mut Recorder, t: f64) {
    r.ingest(&sample(t), &[game("10")], &estimates()).unwrap();
}

// Test-only, one-thread failure points. These calls and this state do not exist in
// either production or fixture executables; no environment flag can enable them.
thread_local! { static FAULT: RefCell<Option<&'static str>> = const { RefCell::new(None) }; }
pub(super) struct Fault;
pub(super) fn fault(name: &'static str) -> Fault {
    FAULT.with(|f| {
        assert!(f.borrow().is_none());
        *f.borrow_mut() = Some(name);
    });
    Fault
}
impl Drop for Fault {
    fn drop(&mut self) {
        FAULT.with(|f| *f.borrow_mut() = None);
    }
}
pub(crate) fn checkpoint(name: &str) -> util::Result<()> {
    FAULT.with(|f| {
        if *f.borrow() == Some(name) {
            util::error(format!("injected native {name} failure"))
        } else {
            Ok(())
        }
    })
}

#[test]
fn session_retains_first_and_last_valid_battery_readings() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    for (t, battery) in [(0, Value::Null), (1, json!(79)), (2, Value::Null)] {
        let mut s = sample(t as f64);
        s["battery_percent"] = battery;
        r.ingest(&s, &[game("10")], &estimates()).unwrap();
    }
    r.ingest(&sample(3.0), &[], &json!({})).unwrap();
    let row = &sessions(&r)[0];
    near(&row["battery_start"], 79.0);
    near(&row["battery_end"], 79.0);
    near(&row["last_seen"], 1002.0);
    r.close().unwrap();
}
#[test]
fn independent_null_and_zero_domains_keep_their_own_coverage() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    ingest(&mut r, 0.0);
    r.ingest(
        &sample(1.0),
        &[game("10")],
        &estimate("10", json!(0), Value::Null),
    )
    .unwrap();
    let row = &sessions(&r)[0];
    near(&row["cpu_wh"], 0.0);
    near(&row["cpu_seconds"], 1.0);
    assert!(row["gpu_wh"].is_null());
    near(&row["gpu_seconds"], 0.0);
    assert!(row["process_wh"].is_null());
    r.ingest(
        &sample(2.0),
        &[game("10")],
        &estimate("10", Value::Null, json!(0.002)),
    )
    .unwrap();
    let row = &sessions(&r)[0];
    near(&row["cpu_seconds"], 1.0);
    near(&row["gpu_seconds"], 1.0);
    near(&row["process_wh"], 0.002);
    r.close().unwrap();
}
#[test]
fn duplicate_names_games_and_samples_cannot_duplicate_energy() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    r.observe_games(&json!([{"game_id":"10","name":"Named"},{"game_id":"10","name":"Named"}]))
        .unwrap();
    assert!(
        r.snapshot().unwrap()["sessions"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(sessions(&r).is_empty());
    let games = [game("10"), game("10")];
    r.ingest(&sample(0.0), &games, &json!({})).unwrap();
    r.ingest(&sample(1.0), &games, &estimates()).unwrap();
    let before = r.snapshot().unwrap();
    r.ingest(&sample(1.0), &games, &estimates()).unwrap();
    assert_eq!(r.snapshot().unwrap(), before);
    let rows = sessions(&r);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["name"], "Named");
    near(&rows[0]["system_wh"], 12.0 / 3600.0);
    near(&rows[0]["cpu_wh"], 0.001);
    r.close().unwrap();
}
#[test]
fn concurrent_games_leave_measured_system_energy_unallocated() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    let games = [game("10"), game("20")];
    let mut e = estimates();
    e["20"] = e["10"].clone();
    r.ingest(&sample(0.0), &games, &json!({})).unwrap();
    r.ingest(&sample(1.0), &games, &e).unwrap();
    near(&timeline(&r, 1000.0, 1001.0)["system_wh"], 12.0 / 3600.0);
    for row in sessions(&r) {
        assert!(row["system_wh"].is_null());
        near(&row["system_seconds"], 0.0);
        near(&row["process_wh"], 0.003);
        assert!(
            row["reasons"]
                .as_array()
                .unwrap()
                .contains(&json!("shared_system_unallocated"))
        );
    }
    r.close().unwrap();
}
#[test]
fn supply_and_state_exclude_system_energy_without_erasing_domain_estimates() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    ingest(&mut r, 0.0);
    for (t, changes) in [
        (1, json!({"supply":"external"})),
        (2, json!({"battery_state":"Charging"})),
        (3, json!({"supply":"unknown"})),
        (4, json!({})),
        (5, json!({})),
    ] {
        let mut s = sample(t as f64);
        s.as_object_mut()
            .unwrap()
            .extend(changes.as_object().unwrap().clone());
        r.ingest(&s, &[game("10")], &estimates()).unwrap();
        if t <= 3 {
            assert!(r.snapshot().unwrap()["sample"]["system_w"].is_null());
            near(&r.snapshot().unwrap()["sample"]["battery_w"], 12.0);
        }
    }
    let view = timeline(&r, 1000.0, 1005.0);
    near(&view["coverage_seconds"], 1.0);
    near(&view["system_wh"], 12.0 / 3600.0);
    near(&sessions(&r)[0]["cpu_seconds"], 5.0);
    near(&sessions(&r)[0]["system_seconds"], 1.0);
    r.close().unwrap();
}
#[test]
fn legacy_negative_boot_minus_monotonic_is_not_sleep() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    r.ingest(&sample(0.0), &[], &json!({})).unwrap();
    let mut s = sample(10.0);
    s["boottime"] = json!(101);
    r.ingest(&s, &[], &json!({})).unwrap();
    let db = r.storage.connection().unwrap();
    let id = crate::storage::intern(db, Some("suspend")).unwrap();
    db.execute(
        "UPDATE samples SET break_reason_id=? WHERE id=(SELECT MAX(id) FROM samples)",
        [id],
    )
    .unwrap();
    let changes = db.total_changes();
    let view = timeline(&r, 1000.0, 1010.0);
    assert_eq!(
        view["events"].as_array().unwrap().last().unwrap(),
        &json!({"kind":"gap","timestamp":1000.0,"end":1010.0,"label":"clock_discontinuity"})
    );
    assert_eq!(view["points"][1]["break_reason"], "suspend");
    near(&view["coverage_seconds"], 0.0);
    assert!(view["system_wh"].is_null());
    assert_eq!(db.total_changes(), changes);
    r.close().unwrap();
}
#[test]
fn sleep_boundary_uses_ingestion_order_after_wall_clock_resets() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    r.ingest(&sample(0.0), &[], &json!({})).unwrap();
    for (wall, mono, boot) in [(10, 101, 101), (1, 102, 102), (21, 103, 122)] {
        let mut s = sample(wall as f64);
        s["monotonic"] = json!(mono);
        s["boottime"] = json!(boot);
        r.ingest(&s, &[], &json!({})).unwrap();
    }
    let view = timeline(&r, 1000.0, 1021.0);
    let events = view["events"].as_array().unwrap();
    let sleep = events.iter().find(|e| e["label"] == "suspend").unwrap();
    near(&sleep["timestamp"], 1001.0);
    near(&sleep["end"], 1021.0);
    near(&sleep["before"]["timestamp"], 1001.0);
    near(&sleep["after"]["timestamp"], 1021.0);
    assert_eq!(
        events
            .iter()
            .filter(|e| e["label"] == "clock_discontinuity")
            .count(),
        2
    );
    near(&view["coverage_seconds"], 0.0);
    assert!(view["system_wh"].is_null());
    r.close().unwrap();
}
#[test]
fn gap_only_query_keeps_event_and_never_invents_energy() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    r.ingest(&sample(0.0), &[], &json!({})).unwrap();
    r.ingest(&sample(10.0), &[], &json!({})).unwrap();
    let view = timeline(&r, 1003.0, 1007.0);
    assert_eq!(view["points"], json!([]));
    assert!(view["system_wh"].is_null());
    near(&view["coverage_seconds"], 0.0);
    assert_eq!(
        view["events"],
        json!([{"kind":"gap","timestamp":1000.0,"end":1010.0,"label":"sampling_gap"}])
    );
    r.close().unwrap();
}
#[test]
fn supply_events_are_clipped_even_without_segment_breaks() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    r.ingest(&sample(0.0), &[], &json!({})).unwrap();
    let mut s = sample(1.0);
    s["supply"] = json!("external");
    r.ingest(&s, &[], &json!({})).unwrap();
    r.ingest(&sample(2.0), &[], &json!({})).unwrap();
    assert_eq!(
        timeline(&r, 1000.5, 1001.5)["events"],
        json!([{"kind":"supply","timestamp":1001.0,"end":null,"label":"external"}])
    );
    assert_eq!(
        timeline(&r, 1001.5, 1002.0)["events"],
        json!([{"kind":"supply","timestamp":1002.0,"end":null,"label":"battery"}])
    );
    r.close().unwrap();
}
#[test]
fn failing_recorder_retains_readable_history_and_exclusive_lock() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    ingest(&mut r, 0.0);
    ingest(&mut r, 1.0);
    let id = r.snapshot().unwrap()["sessions"][0]["session_id"].clone();
    r.fail("telemetry stopped");
    let snap = r.snapshot().unwrap();
    assert_eq!(snap["status"], "error");
    assert_eq!(snap["error"], "telemetry stopped");
    assert_eq!(snap["sessions"], json!([]));
    let detail = history(&r).session_detail(&id, &json!(600)).unwrap();
    assert_eq!(detail["session"]["status"], "interrupted");
    near(&detail["session"]["ended_at"], 1001.0);
    near(&detail["timeline"]["coverage_seconds"], 1.0);
    assert!(Recorder::new(&root.0, 1.0, MAX).unwrap().start().is_err());
    assert!(r.ingest(&sample(2.0), &[], &json!({})).is_err());
    r.close().unwrap();
}
#[test]
fn busy_name_observation_keeps_recording() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    r.ingest(&sample(0.0), &[game("10")], &estimates()).unwrap();
    crate::util::set_busy_timeout(
        r.storage.connection().unwrap(),
        std::time::Duration::ZERO,
    )
    .unwrap();
    let blocker = rusqlite::Connection::open(&r.storage.path).unwrap();
    blocker.execute_batch("BEGIN IMMEDIATE;").unwrap();
    assert!(r
        .observe_games(&json!([{"game_id":"10","name":"Renamed"}]))
        .is_err());
    assert_eq!(r.status, "recording");
    blocker.execute_batch("ROLLBACK").unwrap();
    let name = |r: &crate::recorder::Recorder| {
        r.storage
            .connection()
            .unwrap()
            .query_row("SELECT name FROM games WHERE game_id='10'", [], |row| {
                row.get::<_, String>(0)
            })
            .unwrap()
    };
    assert_ne!(name(&r), "Renamed");
    r.observe_games(&json!([{"game_id":"10","name":"Renamed"}]))
        .unwrap();
    assert_eq!(name(&r), "Renamed");
    r.ingest(&sample(1.0), &[game("10")], &estimates()).unwrap();
}
#[test]
fn busy_commit_rolls_back_new_dictionary_entries_before_retry() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    r.ingest(&sample(0.0), &[], &json!({})).unwrap();
    crate::util::set_busy_timeout(
        r.storage.connection().unwrap(),
        std::time::Duration::ZERO,
    )
    .unwrap();
    let blocker = rusqlite::Connection::open(&r.storage.path).unwrap();
    blocker
        // WAL readers never block the writer; a competing writer still does.
        .execute_batch("BEGIN IMMEDIATE;")
        .unwrap();
    let mut next = sample(1.0);
    next["battery_state"] = json!("Reporting");
    next["errors"] = json!({"new sensor":"未就绪"});
    let e = r.ingest(&next, &[], &json!({})).unwrap_err();
    assert!(e.0.contains("locked") || e.0.contains("busy"));
    assert_eq!(r.status, "recording");
    near(&r.latest.as_ref().unwrap()["timestamp"], 1000.0);
    assert!(
        !r.storage
            .connection()
            .unwrap()
            .prepare("SELECT 1 FROM strings WHERE value='Reporting'")
            .unwrap()
            .exists([])
            .unwrap()
    );
    blocker.execute_batch("ROLLBACK").unwrap();
    r.ingest(&next, &[], &json!({})).unwrap();
    let view = timeline(&r, 1000.0, 1001.0);
    assert_eq!(view["points"][1]["errors"], json!({"new sensor":"未就绪"}));
    assert_eq!(view["points"][1]["battery_state"], "Reporting");
    r.close().unwrap();
}
#[test]
fn history_power_sort_preserves_partial_unknown_and_zero_domains() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    for (id, start, cpus, gpus) in [
        (
            "10",
            0,
            vec![json!(0.001), json!(0.001)],
            vec![json!(0.002), Value::Null],
        ),
        ("20", 3, vec![json!(0.004)], vec![json!(0.002)]),
        ("30", 5, vec![json!(0)], vec![Value::Null]),
        ("40", 7, vec![Value::Null], vec![Value::Null]),
    ] {
        r.ingest(&sample(start as f64), &[game(id)], &json!({}))
            .unwrap();
        for (i, (cpu, gpu)) in cpus.into_iter().zip(gpus).enumerate() {
            r.ingest(
                &sample((start + i + 1) as f64),
                &[game(id)],
                &estimate(id, cpu, gpu),
            )
            .unwrap();
        }
    }
    let view = history(&r);
    let grouped = view
        .game_history(
            &Value::Null,
            &Value::Null,
            &Value::Null,
            &json!("cpu"),
            &json!("power"),
            &json!(0),
            &json!(50),
        )
        .unwrap();
    assert_eq!(
        grouped["games"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["game_id"].as_str().unwrap())
            .collect::<Vec<_>>(),
        vec!["20", "10", "30", "40"]
    );
    for (i, w) in [(0, 14.4), (1, 3.6), (2, 0.0)] {
        near(&grouped["games"][i]["average_w"], w);
    }
    assert!(grouped["games"][3]["average_w"].is_null());
    let gpu = view
        .game_history(
            &json!("10"),
            &Value::Null,
            &Value::Null,
            &json!("gpu"),
            &json!("power"),
            &json!(0),
            &json!(50),
        )
        .unwrap();
    near(&gpu["sessions"][0]["average_w"], 7.2);
    let process = view
        .game_history(
            &Value::Null,
            &Value::Null,
            &Value::Null,
            &json!("process"),
            &json!("power"),
            &json!(0),
            &json!(50),
        )
        .unwrap();
    assert_eq!(process["games"][0]["game_id"], "20");
    near(&process["games"][0]["average_w"], 21.6);
    assert!(
        process["games"].as_array().unwrap()[1..]
            .iter()
            .all(|r| r["average_w"].is_null())
    );
    r.close().unwrap();
}
#[test]
fn history_pagination_energy_order_and_detail_agree() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    ingest(&mut r, 0.0);
    ingest(&mut r, 1.0);
    r.ingest(&sample(2.0), &[game("20")], &json!({})).unwrap();
    let mut s = sample(3.0);
    s["system_w"] = json!(24);
    r.ingest(
        &s,
        &[game("20")],
        &estimate("20", json!(0.002), json!(0.002)),
    )
    .unwrap();
    let view = history(&r);
    let first = view
        .game_history(
            &Value::Null,
            &Value::Null,
            &Value::Null,
            &json!("system"),
            &json!("energy"),
            &json!(0),
            &json!(1),
        )
        .unwrap();
    assert_eq!(first["total"], 2);
    assert_eq!(first["games"][0]["game_id"], "20");
    let next = view
        .game_history(
            &Value::Null,
            &Value::Null,
            &Value::Null,
            &json!("system"),
            &json!("recent"),
            &json!(1),
            &json!(1),
        )
        .unwrap();
    assert_eq!(next["games"][0]["game_id"], "10");
    let row = sessions(&r)
        .into_iter()
        .find(|s| s["game_id"] == "10")
        .unwrap();
    let detail = view
        .session_detail(&row["session_id"], &json!(600))
        .unwrap();
    assert_eq!(detail["timeline"]["system_wh"], row["system_wh"]);
    r.close().unwrap();
}
#[test]
fn nonbucket_downsampling_keeps_extrema_and_accounting() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    for t in 0..40 {
        let mut s = sample(t as f64);
        s["system_w"] = json!(if t == 17 { 40 } else { 12 });
        s["cpu_w"] = json!(if t == 29 { 7 } else { 2 });
        r.ingest(&s, &[], &json!({})).unwrap();
    }
    let full = timeline(&r, 1000.0, 1039.0);
    let reduced = history(&r)
        .timeline(&json!(1000), &json!(1039), &json!(8), &Value::Null)
        .unwrap();
    let points = reduced["points"].as_array().unwrap();
    for (key, peak) in [("system_w", 40.0), ("cpu_w", 7.0)] {
        assert_eq!(
            points
                .iter()
                .filter_map(|p| num(&p[key]))
                .fold(0.0, f64::max),
            peak
        );
    }
    assert_eq!(reduced["system_wh"], full["system_wh"]);
    assert_eq!(reduced["coverage_seconds"], full["coverage_seconds"]);
    r.close().unwrap();
}
#[test]
fn small_caps_never_bridge_omitted_nulls_or_real_sample_gaps() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    for t in [0, 1, 2, 3, 4, 10, 11] {
        let mut s = sample(t as f64);
        if t == 2 {
            s["cpu_w"] = Value::Null;
        }
        r.ingest(&s, &[], &json!({})).unwrap();
    }
    let full = timeline(&r, 1000.0, 1011.0);
    for cap in [2, 3, 4, 7] {
        let reduced = history(&r)
            .timeline(&json!(1000), &json!(1011), &json!(cap), &Value::Null)
            .unwrap();
        let points = reduced["points"].as_array().unwrap();
        assert_eq!(points.len(), cap);
        near(&points[0]["timestamp"], 1000.0);
        near(&points.last().unwrap()["timestamp"], 1011.0);
        assert_eq!(reduced["events"], full["events"]);
        assert_eq!(reduced["system_wh"], full["system_wh"]);
        near(&reduced["coverage_seconds"], 5.0);
        for pair in points.windows(2) {
            if pair[0]["segment"] == pair[1]["segment"] {
                let between: Vec<_> = full["points"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|p| {
                        num(&p["timestamp"]) >= num(&pair[0]["timestamp"])
                            && num(&p["timestamp"]) <= num(&pair[1]["timestamp"])
                    })
                    .collect();
                assert!(
                    between
                        .iter()
                        .all(|p| p["segment"] == between[0]["segment"])
                );
                if !pair[0]["cpu_w"].is_null() && !pair[1]["cpu_w"].is_null() {
                    assert!(between.iter().all(|p| !p["cpu_w"].is_null()));
                }
            }
        }
    }
    r.close().unwrap();
}
#[test]
fn restart_recovers_crash_left_session_without_connecting_history() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    ingest(&mut r, 0.0);
    ingest(&mut r, 1.0);
    let id = r.snapshot().unwrap()["sessions"][0]["session_id"].clone();
    r.close().unwrap();
    {
        let db = rusqlite::Connection::open(&r.storage.path).unwrap();
        db.execute("UPDATE sessions SET status='active',ended_at=NULL", [])
            .unwrap();
    }
    r.start().unwrap();
    ingest(&mut r, 2.0);
    let rows = sessions(&r);
    let old = rows.iter().find(|s| s["session_id"] == id).unwrap();
    assert_eq!(old["status"], "interrupted");
    near(&old["ended_at"], 1001.0);
    near(&old["system_seconds"], 1.0);
    assert_eq!(r.snapshot().unwrap()["sessions"][0]["partial_start"], true);
    near(&timeline(&r, 1000.0, 1002.0)["coverage_seconds"], 1.0);
    r.close().unwrap();
}
