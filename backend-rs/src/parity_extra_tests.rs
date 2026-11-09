//! Full legacy boundary assertions and independent worker exit cases.
use crate::{clear_parity_tests::engine, parity_tests::*, system, util};
use serde_json::{Value, json};
use std::{fs, path::Path, process::Command, time::Duration};
#[test]
fn charge_restoration_failure_aborts_before_removing_any_other_data() {
    let root = Root::new();
    let mut e = engine(&root);
    e.tick().unwrap();
    root.put("data/timeline.pre-typed-1.sqlite3", b"backup");
    e.controls = Some(Box::new(crate::controllers::Controllers::new(&e.config)));
    let before = fs::read(&e.recorder.storage.path).unwrap();
    let result = {
        let _f = fault("charge_release");
        e.clear_storage(&json!("all"), &json!(true), &json!(util::uuid().unwrap()))
            .unwrap()
    };
    assert_eq!(result["state"], "failed");
    assert!(result["error"].as_str().unwrap().contains("charge_release"));
    assert_eq!(fs::read(&e.recorder.storage.path).unwrap(), before);
    assert_eq!(
        fs::read(root.0.join("data/timeline.pre-typed-1.sqlite3")).unwrap(),
        b"backup"
    );
    assert_eq!(e.health.history().unwrap().len(), 1);
    e.close().unwrap();
}
#[test]
fn all_clear_removes_every_category_and_replay_cannot_delete_new_samples() {
    let root = Root::new();
    let mut e = engine(&root);
    e.tick().unwrap();
    root.put("data/timeline.pre-typed-1.sqlite3", b"backup");
    e.icons
        .remember("10", "1", "data:image/png;base64,iVBORw0KGgoK")
        .unwrap();
    let id = util::uuid().unwrap();
    let result = e
        .clear_storage(&json!("all"), &json!(true), &json!(id))
        .unwrap();
    assert_eq!(result["state"], "completed");
    assert_eq!(result["categories"].as_array().unwrap().len(), 5);
    for n in [
        "battery-health.sqlite3",
        "game-icons.sqlite3",
        "timeline.pre-typed-1.sqlite3",
    ] {
        assert!(!e.config.runtime.join(n).exists());
    }
    assert!(!root.0.join("settings/preferences.json").exists());
    assert!(e.config.runtime.join(".storage-operations.json").exists());
    e.recorder
        .ingest(&sample(800.0), &[game("10")], &json!({}))
        .unwrap();
    e.operations =
        crate::storage_operations::StorageOperations::new(&e.config.runtime, 1800.0).unwrap();
    let epoch = e.recorder.epoch.clone();
    let replay = e
        .clear_storage(&json!("all"), &json!(true), &json!(id))
        .unwrap();
    assert_eq!(replay["state"], "completed");
    assert_eq!(e.recorder.epoch, epoch);
    assert_eq!(
        timeline(&e.recorder, 1800.0, 1800.0)["points"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(
        e.clear_storage(&json!("history"), &json!(true), &json!(id))
            .is_err()
    );
    e.close().unwrap();
}
#[test]
fn legacy_suspend_windows_preserve_original_points_accounting_and_database() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    ingest(&mut r, 0.0);
    let mut before = sample(1.0);
    before["system_w"] = json!(0);
    before["battery_w"] = json!(0);
    before["cpu_w"] = Value::Null;
    before["errors"] = json!({"cpu":"unavailable"});
    r.ingest(&before, &[game("10")], &estimates()).unwrap();
    let mut after = sample(18985.366);
    after["monotonic"] = json!(104.434);
    after["system_w"] = Value::Null;
    after["battery_w"] = Value::Null;
    after["cpu_w"] = json!(0);
    r.ingest(&after, &[game("10")], &estimates()).unwrap();
    let db = r.storage.connection().unwrap();
    let id = crate::storage::intern(db, Some("clock_discontinuity")).unwrap();
    db.execute(
        "UPDATE samples SET break_reason_id=? WHERE id=(SELECT MAX(id) FROM samples)",
        [id],
    )
    .unwrap();
    let mut last = sample(18986.366);
    last["monotonic"] = json!(105.434);
    r.ingest(&last, &[game("10")], &estimates()).unwrap();
    let db = r.storage.connection().unwrap();
    let rows = util::query(db, "SELECT * FROM samples ORDER BY id", &[]).unwrap();
    let reader = crate::storage::SampleReader::new(db).unwrap();
    let stored: Vec<_> = rows.iter().map(|r| reader.decode(r).unwrap()).collect();
    let changes = db.total_changes();
    let bytes = fs::read(&r.storage.path).unwrap();
    let old_sessions = sessions(&r);
    let full = timeline(&r, 1000.0, 19986.366);
    assert_eq!(full["points"], json!(stored));
    near(&full["coverage_seconds"], 1.0);
    near(&full["system_wh"], 6.0 / 3600.0);
    let expected = json!({"kind":"gap","timestamp":1001.0,"end":19985.366,"label":"suspend","before":stored[1],"after":stored[2]});
    for (start, end, points) in [
        (
            1001.0,
            19985.366,
            vec![stored[1].clone(), stored[2].clone()],
        ),
        (1000.5, 1021.0, vec![stored[1].clone()]),
        (19965.366, 19985.866, vec![stored[2].clone()]),
        (1021.0, 19965.366, vec![]),
    ] {
        let view = timeline(&r, start, end);
        assert_eq!(view["points"], json!(points));
        assert!(view["events"].as_array().unwrap().contains(&expected));
        if start < 1001.0 {
            near(&view["coverage_seconds"], 0.5);
            near(&view["system_wh"], 1.5 / 3600.0);
        } else {
            near(&view["coverage_seconds"], 0.0);
            assert!(view["system_wh"].is_null());
        }
    }
    assert_eq!(db.total_changes(), changes);
    assert_eq!(fs::read(&r.storage.path).unwrap(), bytes);
    assert_eq!(sessions(&r), old_sessions);
    r.close().unwrap();
}
#[test]
fn long_suspend_preserves_both_session_ledgers_at_observed_boundaries() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    ingest(&mut r, 0.0);
    ingest(&mut r, 1.0);
    let old = r.snapshot().unwrap()["sessions"][0]["session_id"].clone();
    for (t, mono) in [(18985.366, 104.434), (18986.366, 105.434)] {
        let mut s = sample(t);
        s["monotonic"] = json!(mono);
        r.ingest(&s, &[game("10")], &estimates()).unwrap();
    }
    assert_eq!(r.latest.as_ref().unwrap()["break_reason"], Value::Null);
    let view = timeline(&r, 1000.0, 19986.366);
    near(&view["coverage_seconds"], 2.0);
    near(&view["system_wh"], 24.0 / 3600.0);
    let rows = sessions(&r);
    assert_eq!(rows.len(), 2);
    let previous = rows.iter().find(|s| s["session_id"] == old).unwrap();
    assert_eq!(previous["status"], "interrupted");
    near(&previous["ended_at"], 1001.0);
    near(&previous["last_seen"], 1001.0);
    for s in rows {
        near(&s["system_seconds"], 1.0);
        near(&s["system_wh"], 12.0 / 3600.0);
        near(&s["cpu_wh"], 0.001);
    }
    r.close().unwrap();
}
#[test]
fn process_environment_removes_loader_overrides_in_actual_native_command() {
    let output = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "parity_extra_tests::environment_child",
            "--nocapture",
        ])
        .env("PT_PARITY_ENV", "1")
        .env("PYTHONHOME", "/fixture/not-python")
        .env("PYTHONPATH", "/fixture/not-python")
        .env("LD_LIBRARY_PATH_ORIG", "/usr/lib")
        .env("LD_LIBRARY_PATH", "/fixture/not-libraries")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stdout)
    );
}
#[test]
fn environment_child() {
    let output = system::command(
        &["/usr/bin/env".into()],
        Duration::from_secs(2),
        true,
        65536,
    )
    .unwrap();
    assert!(!output.lines().any(|l| l.starts_with("PYTHONHOME=")
        || l.starts_with("PYTHONPATH=")
        || l.starts_with("LD_LIBRARY_PATH_ORIG=")));
    if std::env::var_os("PT_PARITY_ENV").is_some() {
        assert!(output.lines().any(|l| l == "LD_LIBRARY_PATH=/usr/lib"));
    }
}
fn fan_root(root: &Root) -> (std::path::PathBuf, std::path::PathBuf, String) {
    let sys = root.0.join("sys");
    for (n, v) in [
        ("name", "steamdeck_hwmon"),
        ("fan1_target", "0"),
        ("fan1_input", "3400"),
        ("fan1_fault", "0"),
    ] {
        root.put(&format!("sys/class/hwmon/hwmon1/{n}"), v);
    }
    let session = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee".to_string();
    root.put(
        "fan/system.json",
        json!({"active":true,"invocation":"original","job":0,"downloads":false,"sleeping":false})
            .to_string(),
    );
    root.put("fan/state.json",json!({"session":session,"owner_pid":999999,"owner_start":"dead","active":false,"available":true,"stage":"prepared","mode":null,"phase":"starting"}).to_string());
    (sys, root.0.join("fan"), session)
}
fn worker(sys: &Path, state: &Path, session: &str, cleanup: bool) {
    let args = vec![
        "/native/fixture-core".into(),
        if cleanup {
            "--fan-cleanup".into()
        } else {
            "--fan-worker".into()
        },
        state.to_str().unwrap().into(),
        session.into(),
        "--sys-root".into(),
        sys.to_str().unwrap().into(),
        "--proc-root".into(),
        "/proc".into(),
    ];
    system::command(&args, Duration::from_secs(3), true, 65536).unwrap();
}
#[test]
fn dead_fan_owner_and_bad_heartbeat_restore_before_zero_exit() {
    for heartbeat in [None,Some("broken".to_string()),Some(json!({"session":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","deadline":util::clock(libc::CLOCK_MONOTONIC)+60.0}).to_string())]{let root=Root::new();let(sys,state,id)=fan_root(&root);if let Some(body)=heartbeat{root.put("fan/heartbeat.json",body);}worker(&sys,&state,&id,false);let result=util::bounded_json(&state.join("state.json"),65536).unwrap();assert_eq!(result["active"],false);assert_eq!(result["reason"],"owner_lost");assert_eq!(util::read_int(sys.join("class/hwmon/hwmon1/fan1_target")).unwrap(),0);assert_eq!(util::bounded_json(&state.join("system.json"),65536).unwrap()["active"],true);}
}
#[test]
fn requested_fan_stop_and_cleanup_restore_original_service() {
    for cleanup in [false, true] {
        let root = Root::new();
        let (sys, state, id) = fan_root(&root);
        if cleanup {
            let hardware = crate::fan::FanHardware::new(&sys).unwrap();
            let record = util::bounded_json(&state.join("state.json"), 65536).unwrap();
            let mut core = crate::fan::FanSession {
                directory: state.clone(),
                hardware,
                system: Box::new(crate::fan_bus::FixtureSystem {
                    path: state.join("system.json"),
                    hardware: crate::fan::FanHardware::new(&sys).unwrap(),
                }),
                record,
                running_since: None,
            };
            core.activate().unwrap();
            assert_eq!(
                util::read_int(sys.join("class/hwmon/hwmon1/fan1_target")).unwrap(),
                7300
            );
        } else {
            root.put(&format!("fan/stop-{id}"), b"requested");
        }
        worker(&sys, &state, &id, cleanup);
        let result = util::bounded_json(&state.join("state.json"), 65536).unwrap();
        assert_eq!(result["active"], false);
        assert_eq!(result["mode"], "automatic");
        assert_eq!(
            util::bounded_json(&state.join("system.json"), 65536).unwrap()["active"],
            true
        );
        assert_eq!(
            util::read_int(sys.join("class/hwmon/hwmon1/fan1_target")).unwrap(),
            0
        );
    }
}
#[test]
fn worker_monitor_failure_and_mismatched_session_never_claim_hardware() {
    let root = Root::new();
    let (sys, state, id) = fan_root(&root);
    let before = fs::read(state.join("state.json")).unwrap();
    worker(&sys, &state, "ffffffffffffffffffffffffffffffff", false);
    assert_eq!(fs::read(state.join("state.json")).unwrap(), before);
    root.put("fan/system.json", b"invalid JSON");
    worker(&sys, &state, &id, false);
    let result = util::bounded_json(&state.join("state.json"), 65536).unwrap();
    assert_eq!(result["reason"], "monitor_failed");
    assert_eq!(
        util::read_int(sys.join("class/hwmon/hwmon1/fan1_target")).unwrap(),
        0
    );
}
