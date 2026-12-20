//! Real SQLite quota, migrations and error rollback, matching the legacy cases.
use crate::{
    parity_tests::*,
    recorder::Recorder,
    storage::{SampleReader, Storage},
    util,
};
use serde_json::{Value, json};
use std::{collections::BTreeSet, fs};
fn integrity(r: &Recorder) {
    let db = r.storage.connection().unwrap();
    assert_eq!(
        db.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
    assert!(
        !db.prepare("PRAGMA foreign_key_check")
            .unwrap()
            .exists([])
            .unwrap()
    );
    assert_eq!(
        db.query_row("PRAGMA foreign_keys", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert!(r.storage.size() <= 128 * 1024);
}
#[test]
fn repeated_rolls_preserve_live_session_and_exact_retained_energy() {
    let root = Root::new();
    let mut r = root.recorder(128 * 1024);
    let mut first = BTreeSet::new();
    for t in 0..1600 {
        let mut s = sample(t as f64);
        s["battery_percent"] = json!(80.0 - t as f64 / 100.0);
        r.ingest(&s, &[game("10")], &estimates()).unwrap();
        if t % 100 == 0 {
            first.insert(
                r.storage
                    .connection()
                    .unwrap()
                    .query_row("SELECT MIN(id) FROM samples", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
            );
            integrity(&r);
        }
    }
    assert!(first.len() > 3);
    let db = r.storage.connection().unwrap();
    let first = util::query(db, "SELECT * FROM samples ORDER BY id LIMIT 1", &[])
        .unwrap()
        .remove(0);
    assert!(first["id"].as_i64().unwrap() > 1);
    let seconds = 2599.0 - first["timestamp"].as_f64().unwrap();
    let row = &sessions(&r)[0];
    assert_eq!(row["status"], "active");
    assert_eq!(row["started_at"], first["timestamp"]);
    assert_eq!(row["battery_start"], first["battery_percent"]);
    assert_eq!(row["partial_start"], true);
    near(&row["system_seconds"], seconds);
    near(&row["system_wh"], seconds * 12.0 / 3600.0);
    near(&row["cpu_wh"], seconds * 0.001);
    near(&row["gpu_wh"], seconds * 0.002);
    let detail = history(&r)
        .session_detail(&row["session_id"], &json!(600))
        .unwrap();
    near(
        &detail["timeline"]["system_wh"],
        row["system_wh"].as_f64().unwrap(),
    );
    r.close().unwrap();
    r.start().unwrap();
    ingest(&mut r, 1600.0);
    ingest(&mut r, 1601.0);
    near(&r.snapshot().unwrap()["sessions"][0]["system_seconds"], 1.0);
    integrity(&r);
    r.close().unwrap();
}
#[test]
fn retention_evicts_by_sample_order_across_repeated_wall_clock_resets() {
    let root = Root::new();
    let mut r = root.recorder(128 * 1024);
    let mut initial = Value::Null;
    for t in 0..1200 {
        let mut s = sample(t as f64);
        s["timestamp"] = json!(1000 + (t % 4));
        r.ingest(&s, &[game("10")], &estimates()).unwrap();
        if t == 0 {
            initial = r.snapshot().unwrap()["sessions"][0]["session_id"].clone();
        }
    }
    let db = r.storage.connection().unwrap();
    let min = db
        .query_row("SELECT MIN(id) FROM samples", [], |r| r.get::<_, i64>(0))
        .unwrap();
    assert!(min > 1);
    assert_eq!(
        db.query_row(
            "SELECT COUNT(*) FROM sessions WHERE last_sample_id<?",
            [min],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert!(history(&r).session_detail(&initial, &json!(600)).is_err());
    near(&r.latest.as_ref().unwrap()["timestamp"], 1003.0);
    integrity(&r);
    r.close().unwrap();
}
#[test]
fn retention_removes_unused_error_sets_and_strings() {
    let root = Root::new();
    let mut r = root.recorder(128 * 1024);
    for t in 0..600 {
        let mut s = sample(t as f64);
        s["cpu_w"] = Value::Null;
        s["errors"] = json!({"cpu_w":format!("sensor-{t}-{}","x".repeat(400))});
        r.ingest(&s, &[], &json!({})).unwrap();
    }
    let db = r.storage.connection().unwrap();
    assert!(
        !db.prepare("SELECT 1 FROM strings WHERE value=?")
            .unwrap()
            .exists([format!("sensor-0-{}", "x".repeat(400))])
            .unwrap()
    );
    let count = |table: &str| {
        db.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
    };
    assert_eq!(count("samples"), count("error_sets"));
    let latest = timeline(&r, 1599.0, 1599.0);
    assert!(latest["points"][0]["cpu_w"].is_null());
    assert_eq!(
        latest["points"][0]["errors"],
        json!({"cpu_w":format!("sensor-599-{}","x".repeat(400))})
    );
    integrity(&r);
    r.close().unwrap();
}
#[test]
fn unfittable_write_rolls_back_every_attempted_eviction_and_entire_sample() {
    let root = Root::new();
    let mut r = root.recorder(128 * 1024);
    for t in 0..100 {
        ingest(&mut r, t as f64);
    }
    let tables = [
        "samples",
        "intervals",
        "session_intervals",
        "strings",
        "error_sets",
        "error_set_entries",
        "session_reasons",
    ];
    let before: Vec<_> = tables
        .iter()
        .map(|t| {
            util::query(
                r.storage.connection().unwrap(),
                &format!("SELECT * FROM {t}"),
                &[],
            )
            .unwrap()
        })
        .collect();
    let mut s = sample(100.0);
    s["errors"] = json!({"sensor":"x".repeat(200000)});
    assert!(
        r.ingest(&s, &[game("10")], &estimates())
            .unwrap_err()
            .0
            .starts_with("storage-full:")
    );
    let after: Vec<_> = tables
        .iter()
        .map(|t| {
            util::query(
                r.storage.connection().unwrap(),
                &format!("SELECT * FROM {t}"),
                &[],
            )
            .unwrap()
        })
        .collect();
    assert_eq!(before, after);
    near(&r.latest.as_ref().unwrap()["timestamp"], 1099.0);
    assert_eq!(r.status, "error");
    assert!(r.error.as_ref().unwrap().starts_with("storage-full"));
    assert!(r.ingest(&sample(101.0), &[], &json!({})).is_err());
    integrity(&r);
    r.close().unwrap();
}
#[test]
fn name_observations_reclaim_space_without_poisoning_next_sample() {
    let root = Root::new();
    let mut r = root.recorder(128 * 1024);
    for t in 0..600 {
        r.ingest(&sample(t as f64), &[], &json!({})).unwrap();
        r.observe_games(
            &json!([{"game_id":t.to_string(),"name":format!("name-{}","x".repeat(400))}]),
        )
        .unwrap();
    }
    for t in [600, 601] {
        r.ingest(
            &sample(t as f64),
            &[game("599")],
            &estimate("599", json!(0.001), json!(0.002)),
        )
        .unwrap();
    }
    let row = &r.snapshot().unwrap()["sessions"][0];
    assert_eq!(row["name"], format!("name-{}", "x".repeat(400)));
    near(&row["system_seconds"], 1.0);
    assert!(
        r.storage
            .connection()
            .unwrap()
            .query_row("SELECT MIN(id) FROM samples", [], |r| r.get::<_, i64>(0))
            .unwrap()
            > 1
    );
    integrity(&r);
    r.close().unwrap();
}
#[test]
fn evicted_charge_boundary_is_removed_from_memory_and_restart() {
    let root = Root::new();
    let mut r = root.recorder(128 * 1024);
    let mut charging = sample(0.0);
    charging["battery_state"] = json!("Charging");
    charging["supply"] = json!("external");
    r.ingest(&charging, &[], &json!({})).unwrap();
    r.ingest(&sample(1.0), &[], &json!({})).unwrap();
    near(
        &r.charging.status(1001.0, "Discharging", true)["ended_at"],
        1001.0,
    );
    for t in 2..600 {
        r.ingest(&sample(t as f64), &[], &json!({})).unwrap();
    }
    assert!(r.charging.status(1599.0, "Discharging", true)["ended_at"].is_null());
    r.close().unwrap();
    r.start().unwrap();
    assert!(r.charging.status(1599.0, "Discharging", true)["ended_at"].is_null());
    integrity(&r);
    r.close().unwrap();
}
#[test]
fn full_typed_v1_upgrade_preserves_points_and_resumes_with_valid_bounds() {
    let root = Root::new();
    let mut r = root.recorder(128 * 1024);
    for t in 0..600 {
        let mut g = game("10");
        g["processes"][0]["start_ticks"] = json!(t / 20 + 1);
        r.ingest(&sample(t as f64), &[g], &estimates()).unwrap();
    }
    let before = timeline(&r, 1000.0, 1599.0)["points"].clone();
    r.close().unwrap();
    {
        let db = rusqlite::Connection::open(&r.storage.path).unwrap();
        db.execute_batch("ALTER TABLE sessions DROP COLUMN first_sample_id;ALTER TABLE sessions DROP COLUMN last_sample_id;PRAGMA user_version=1;").unwrap();
    }
    r.start().unwrap();
    assert_eq!(timeline(&r, 1000.0, 1599.0)["points"], before);
    ingest(&mut r, 600.0);
    ingest(&mut r, 601.0);
    near(&r.snapshot().unwrap()["sessions"][0]["system_seconds"], 1.0);
    integrity(&r);
    r.close().unwrap();
}

const LEGACY: &str = r#"
CREATE TABLE samples(id INTEGER PRIMARY KEY,timestamp REAL NOT NULL,monotonic REAL NOT NULL,boottime REAL NOT NULL,segment INTEGER NOT NULL,payload TEXT NOT NULL);
CREATE TABLE games(game_id TEXT PRIMARY KEY,name TEXT NOT NULL);
CREATE TABLE sessions(session_id TEXT PRIMARY KEY,game_id TEXT NOT NULL REFERENCES games(game_id),started_at REAL NOT NULL,last_seen REAL NOT NULL,ended_at REAL,status TEXT NOT NULL,partial_start INTEGER NOT NULL,battery_start REAL,battery_end REAL,reasons TEXT NOT NULL);
CREATE TABLE intervals(id INTEGER PRIMARY KEY,previous_id INTEGER NOT NULL REFERENCES samples(id),sample_id INTEGER NOT NULL REFERENCES samples(id),start REAL NOT NULL,end REAL NOT NULL,seconds REAL NOT NULL,system_start_w REAL,system_end_w REAL);
CREATE TABLE session_intervals(interval_id INTEGER NOT NULL REFERENCES intervals(id),session_id TEXT NOT NULL REFERENCES sessions(session_id),system_wh REAL,cpu_wh REAL,gpu_wh REAL,PRIMARY KEY(interval_id,session_id));
"#;
fn legacy(root: &Root) -> Vec<Value> {
    let db = rusqlite::Connection::open(root.0.join("timeline.sqlite3")).unwrap();
    db.execute_batch(LEGACY).unwrap();
    let mut points = Vec::new();
    for (i, (timestamp, mono, boot, supply, state, power, segment, reason)) in [
        (
            1000,
            100,
            100,
            "external",
            "Charging",
            Value::Null,
            1,
            json!("recording_start"),
        ),
        (
            1001,
            101,
            101,
            "external",
            "Not charging",
            Value::Null,
            1,
            Value::Null,
        ),
        (
            1002,
            102,
            102,
            "battery",
            "Discharging",
            json!(0.0),
            1,
            Value::Null,
        ),
        (
            1003,
            103,
            103,
            "battery",
            "Discharging",
            json!(12.123456789012345),
            1,
            Value::Null,
        ),
        (
            2000,
            104,
            1100,
            "battery",
            "Discharging",
            json!(20.0),
            2,
            json!("clock_discontinuity"),
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let mut s = sample(0.0);
        let map = s.as_object_mut().unwrap();
        map.remove("monotonic");
        map.remove("boottime");
        s["timestamp"] = json!(timestamp as f64);
        s["supply"] = json!(supply);
        s["battery_state"] = json!(state);
        s["battery_w"] = power.clone();
        s["system_w"] = power;
        s["segment"] = json!(segment);
        s["break_reason"] = reason;
        s["cpu_w"] = if i == 2 { Value::Null } else { json!(0.0) };
        s["errors"] = if i == 2 || i == 3 {
            json!({"cpu_w":"未知 µW \"quoted\"\nline"})
        } else {
            json!({})
        };
        db.execute(
            "INSERT INTO samples VALUES(?,?,?,?,?,?)",
            rusqlite::params![i as i64 + 1, timestamp, mono, boot, segment, s.to_string()],
        )
        .unwrap();
        points.push(s);
    }
    db.execute_batch("INSERT INTO games VALUES('10','游戏名');INSERT INTO sessions VALUES('session','10',1002,1003,1003,'ended',0,80,80,'[\"z-reason\",\"observed_mid_run\",\"a-reason\"]');INSERT INTO intervals VALUES(1,1,2,1000,1001,1,NULL,NULL),(2,2,3,1001,1002,1,NULL,NULL),(3,3,4,1002,1003,1,0,12.123456789012345);").unwrap();
    db.execute(
        "INSERT INTO session_intervals VALUES(3,'session',?,0.001,0.002)",
        [12.123456789012345 * 0.5 / 3600.0],
    )
    .unwrap();
    points
}
#[test]
fn json_legacy_upgrade_is_lossless_and_backup_restart_keep_original_semantics() {
    let root = Root::new();
    let points = legacy(&root);
    let mut r = root.recorder(MAX);
    let view = timeline(&r, 1000.0, 2000.0);
    assert_eq!(view["points"], json!(points));
    near(&view["coverage_seconds"], 1.0);
    near(&view["system_wh"], 12.123456789012345 * 0.5 / 3600.0);
    let sleep = view["events"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["label"] == "suspend")
        .unwrap();
    assert_eq!(sleep["before"], points[3]);
    assert_eq!(sleep["after"], points[4]);
    let session = history(&r)
        .session_detail(&json!("session"), &json!(600))
        .unwrap()["session"]
        .clone();
    assert_eq!(session["name"], "游戏名");
    assert_eq!(
        session["reasons"],
        json!(["z-reason", "observed_mid_run", "a-reason"])
    );
    near(&session["cpu_wh"], 0.001);
    near(&session["gpu_wh"], 0.002);
    let clipped = history(&r)
        .game_history(
            &json!("10"),
            &json!(1002.25),
            &json!(1002.75),
            &json!("system"),
            &json!("recent"),
            &json!(0),
            &json!(50),
        )
        .unwrap();
    near(&clipped["sessions"][0]["system_seconds"], 0.5);
    near(&clipped["sessions"][0]["cpu_wh"], 0.0005);
    near(
        &r.charging.status(2000.0, "Discharging", true)["ended_at"],
        1001.0,
    );
    let backups: Vec<_> = fs::read_dir(&root.0)
        .unwrap()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("timeline.pre-typed-")
        })
        .collect();
    assert_eq!(backups.len(), 1);
    let backup = rusqlite::Connection::open(&backups[0]).unwrap();
    let payloads: Vec<Value> = backup
        .prepare("SELECT payload FROM samples ORDER BY id")
        .unwrap()
        .query_map([], |r| r.get::<_, String>(0))
        .unwrap()
        .map(|p| serde_json::from_str(&p.unwrap()).unwrap())
        .collect();
    assert_eq!(payloads, points);
    let historical = timeline(&r, 1000.0, 1999.0);
    for (wall, mono, boot) in [(2001, 105, 1101), (2002, 106, 1102)] {
        let mut s = sample(0.0);
        s["timestamp"] = json!(wall);
        s["monotonic"] = json!(mono);
        s["boottime"] = json!(boot);
        r.ingest(&s, &[], &json!({})).unwrap();
    }
    near(&timeline(&r, 2000.0, 2002.0)["coverage_seconds"], 1.0);
    r.close().unwrap();
    r.start().unwrap();
    near(&r.latest.as_ref().unwrap()["timestamp"], 2002.0);
    assert_eq!(timeline(&r, 1000.0, 1999.0), historical);
    r.close().unwrap();
}
#[test]
fn failed_migration_cutover_retains_original_bytes_and_is_retryable() {
    let root = Root::new();
    let points = legacy(&root);
    let original = fs::read(root.0.join("timeline.sqlite3")).unwrap();
    let mut r = Recorder::new(&root.0, 1.0, MAX).unwrap();
    {
        let _failure = fault("migration_replace");
        assert!(r.start().unwrap_err().0.contains("migration_replace"));
    }
    assert_eq!(fs::read(&r.storage.path).unwrap(), original);
    r.start().unwrap();
    assert_eq!(timeline(&r, 1000.0, 2000.0)["points"], json!(points));
    r.close().unwrap();
}
#[test]
fn migration_too_large_and_future_schema_never_damage_original() {
    for future in [false, true] {
        let root = Root::new();
        let points = legacy(&root);
        if future {
            rusqlite::Connection::open(root.0.join("timeline.sqlite3"))
                .unwrap()
                .execute_batch("PRAGMA user_version=99")
                .unwrap();
        }
        let original = fs::read(root.0.join("timeline.sqlite3")).unwrap();
        let mut storage = Storage::new(&root.0, if future { MAX } else { 4096 }).unwrap();
        assert!(storage.open().is_err());
        assert_eq!(fs::read(&storage.path).unwrap(), original);
        if !future {
            let mut r = root.recorder(MAX);
            assert_eq!(timeline(&r, 1000.0, 2000.0)["points"], json!(points));
            r.close().unwrap();
        }
    }
}
#[test]
fn readonly_history_error_releases_snapshot_and_writer_remains_usable() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    ingest(&mut r, 0.0);
    {
        let snapshot = r.storage.snapshot().unwrap();
        let view = crate::history::History {
            db: &snapshot,
            status: "recording",
            interval: 1.0,
        };
        assert!(
            view.timeline(&json!(1002), &json!(1000), &json!(600), &Value::Null)
                .is_err()
        );
        assert!(snapshot.execute("DELETE FROM samples", []).is_err());
    }
    ingest(&mut r, 1.0);
    near(&timeline(&r, 1000.0, 1001.0)["coverage_seconds"], 1.0);
    r.close().unwrap();
}
#[test]
fn reset_reclaims_capacity_and_retains_original_owner_inode() {
    use std::os::unix::fs::MetadataExt;
    let root = Root::new();
    let mut r = root.recorder(MAX);
    for t in 0..200 {
        ingest(&mut r, t as f64);
    }
    let size = r.storage.size();
    let inode = fs::metadata(root.0.join("timeline.lock")).unwrap().ino();
    r.reset().unwrap();
    assert!(r.storage.size() < size);
    assert_eq!(
        fs::metadata(root.0.join("timeline.lock")).unwrap().ino(),
        inode
    );
    assert!(Storage::new(&root.0, MAX).unwrap().open().is_err());
    assert_eq!(
        r.storage
            .connection()
            .unwrap()
            .query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
    assert!(SampleReader::new(r.storage.connection().unwrap()).is_ok());
    r.close().unwrap();
}

#[test]
fn json_legacy_upgrade_roundtrips_fractional_unix_timestamps_bit_exact() {
    let root = Root::new();
    let db = rusqlite::Connection::open(root.0.join("timeline.sqlite3")).unwrap();
    db.execute_batch(LEGACY).unwrap();
    let base = 1760800000.0_f64;
    let mut expected = Vec::new();
    for i in 1..=64_i64 {
        let ts = base + (i as f64) * 1.0001234567 + ((i % 13) as f64) * 0.00000031;
        let bw = 10.123456789 + ((i % 17) as f64) * 0.013579;
        let mut s = sample(0.0);
        let map = s.as_object_mut().unwrap();
        map.remove("monotonic");
        map.remove("boottime");
        s["timestamp"] = json!(ts);
        s["supply"] = json!("battery");
        s["battery_state"] = json!("Discharging");
        s["battery_w"] = json!(bw);
        s["system_w"] = json!(bw);
        s["segment"] = json!(1);
        s["break_reason"] = if i == 1 { json!("recording_start") } else { Value::Null };
        s["errors"] = if i % 5 == 0 {
            json!({"cpu_w": "unavailable"})
        } else {
            json!({})
        };
        db.execute(
            "INSERT INTO samples VALUES(?,?,?,?,?,?)",
            rusqlite::params![i, ts, i as f64, i as f64, 1_i64, s.to_string()],
        )
        .unwrap();
        expected.push((i, ts, bw));
    }
    drop(db);

    let mut r = root.recorder(MAX);
    let conn = r.storage.connection().unwrap();
    assert_eq!(
        conn.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0)).unwrap(),
        2
    );
    for (id, exp_ts, exp_bw) in expected {
        let (got_ts, got_bw): (f64, f64) = conn
            .query_row(
                "SELECT timestamp, battery_w FROM samples WHERE id=?",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(got_ts.to_bits(), exp_ts.to_bits(), "sample {id} timestamp bits");
        assert_eq!(got_bw.to_bits(), exp_bw.to_bits(), "sample {id} battery_w bits");
    }
    integrity(&r);
    r.close().unwrap();
}

#[test]
fn json_legacy_upgrade_rejects_genuine_mismatch_without_modifying_source() {
    let root = Root::new();
    let db_path = root.0.join("timeline.sqlite3");
    let db = rusqlite::Connection::open(&db_path).unwrap();
    db.execute_batch(LEGACY).unwrap();
    let mut s = sample(0.0);
    let map = s.as_object_mut().unwrap();
    map.remove("monotonic");
    map.remove("boottime");
    s["timestamp"] = json!(1760800001.5);
    s["segment"] = json!(1);
    s["break_reason"] = json!("recording_start");
    db.execute(
        "INSERT INTO samples VALUES(?,?,?,?,?,?)",
        rusqlite::params![1_i64, 1760800001.5_f64, 1.0_f64, 1.0_f64, 1_i64, s.to_string()],
    )
    .unwrap();
    // Genuine mismatch: column timestamp differs by 1 second from JSON payload timestamp.
    s["timestamp"] = json!(1760800002.5);
    s["break_reason"] = Value::Null;
    db.execute(
        "INSERT INTO samples VALUES(?,?,?,?,?,?)",
        rusqlite::params![2_i64, 1760800003.5_f64, 2.0_f64, 2.0_f64, 1_i64, s.to_string()],
    )
    .unwrap();
    drop(db);
    let original = fs::read(&db_path).unwrap();

    let err = Storage::new(&root.0, MAX).unwrap().open().unwrap_err();
    assert!(
        err.to_string().contains("inconsistent legacy sample 2"),
        "unexpected error: {err}"
    );
    assert_eq!(fs::read(&db_path).unwrap(), original);
}
#[test]
fn reader_holding_the_wal_pauses_writes_instead_of_growing_it() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    r.ingest(&sample(0.0), &[game("10")], &estimates()).unwrap();
    let wal_path = format!("{}-wal", r.storage.path.display());
    let wal = || fs::metadata(&wal_path).map_or(0, |m| m.len());
    let reader = rusqlite::Connection::open(&r.storage.path).unwrap();
    reader
        .execute_batch("BEGIN; SELECT COUNT(*) FROM samples;")
        .unwrap();
    let mut busy = false;
    for t in 1..5000 {
        if let Err(e) = r.ingest(&sample(t as f64), &[game("10")], &estimates()) {
            assert!(e.0.contains("busy"), "{}", e.0);
            busy = true;
            break;
        }
        assert!(wal() <= 4 * 1024 * 1024);
    }
    assert!(busy);
    assert_eq!(r.status, "recording");
    assert!(wal() <= 4 * 1024 * 1024);
    reader.execute_batch("ROLLBACK").unwrap();
    r.ingest(&sample(6000.0), &[game("10")], &estimates())
        .unwrap();
    assert!(wal() <= 2 * 1024 * 1024);
}
#[test]
fn failed_migration_cutover_preserves_legacy_wal_sidecar() {
    let root = Root::new();
    let points = legacy(&root);
    let db_path = root.0.join("timeline.sqlite3");
    {
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;")
            .unwrap();
        conn.set_db_config(
            rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE,
            true,
        )
        .unwrap();
        // Force a real unfolded WAL frame on the legacy database.
        conn.execute("UPDATE samples SET timestamp = timestamp + 1.0", [])
            .unwrap();
        conn.execute("UPDATE samples SET timestamp = timestamp - 1.0", [])
            .unwrap();
    }
    let wal_path = root.0.join("timeline.sqlite3-wal");
    assert!(fs::metadata(&wal_path).map_or(0, |m| m.len()) > 0);
    // Hold a reader so closing the migration source cannot auto-checkpoint the legacy WAL.
    let reader = rusqlite::Connection::open(&db_path).unwrap();
    reader
        .execute_batch("BEGIN; SELECT COUNT(*) FROM samples;")
        .unwrap();
    let mut r = Recorder::new(&root.0, 1.0, MAX).unwrap();
    {
        let _failure = fault("migration_replace");
        assert!(r.start().unwrap_err().0.contains("migration_replace"));
    }
    // Failed migration cutover restored the parked WAL sidecar and kept all legacy samples intact.
    assert!(wal_path.exists());
    drop(reader);
    let count: i64 = rusqlite::Connection::open(&db_path)
        .unwrap()
        .query_row("SELECT COUNT(*) FROM samples", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count as usize, points.len());
    r.start().unwrap();
    assert_eq!(timeline(&r, 1000.0, 2000.0)["points"], json!(points));
    r.close().unwrap();
}
#[test]
fn near_quota_database_with_existing_wal_falls_back_to_delete_mode() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    for t in 0..8 {
        r.ingest(&sample(t as f64), &[game("10")], &estimates()).unwrap();
    }
    let db_bytes = fs::metadata(&r.storage.path).unwrap().len();
    let wal_bytes = fs::metadata(format!("{}-wal", r.storage.path.display()))
        .map_or(0, |m| m.len());
    assert!(wal_bytes > 0);
    r.close().unwrap();
    // Quota fits db + existing WAL + modest room, but not db + existing WAL + SHM + wal_limit.
    let tight = db_bytes + wal_bytes + 4096;
    let mut r2 = Recorder::new(&root.0, 1.0, tight).unwrap();
    r2.start().unwrap();
    let mode: String = r2
        .storage
        .connection()
        .unwrap()
        .query_row("PRAGMA journal_mode", [], |row| row.get(0))
        .unwrap();
    assert_eq!(mode.to_lowercase(), "delete");
    r2.close().unwrap();
}
#[test]
fn full_quota_delete_mode_database_continues_writing_and_evicting_normally() {
    let root = Root::new();
    let cap = 256 * 1024u64;
    let mut r = root.recorder(cap);
    // Fill a legacy DELETE-mode database right up to its exact quota ceiling.
    {
        let db = r.storage.connection().unwrap();
        db.execute_batch("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;")
            .unwrap();
        db.execute_batch(&format!("PRAGMA max_page_count={};", cap / 4096))
            .unwrap();
    }
    r.close().unwrap();
    // Reopen and fill until timeline.sqlite3 reaches exact cap (DELETE fallback).
    let mut r2 = Recorder::new(&root.0, 1.0, cap).unwrap();
    r2.start().unwrap();
    let mut t = 0.0;
    while fs::metadata(&r2.storage.path).unwrap().len() < cap && t < 5000.0 {
        r2.ingest(&sample(t), &[game("10")], &estimates()).unwrap();
        t += 1.0;
    }
    r2.close().unwrap();
    // Now reopen at exact current DB size as quota: configure() MUST stay in DELETE mode,
    // and every subsequent write (including rolling evictions with active -journal) MUST succeed.
    let exact_cap = fs::metadata(root.0.join("timeline.sqlite3")).unwrap().len();
    let mut r3 = Recorder::new(&root.0, 1.0, exact_cap).unwrap();
    r3.start().unwrap();
    let mode: String = r3
        .storage
        .connection()
        .unwrap()
        .query_row("PRAGMA journal_mode", [], |row| row.get(0))
        .unwrap();
    assert_eq!(mode.to_lowercase(), "delete");
    for _ in 0..40 {
        r3.ingest(&sample(t), &[game("10")], &estimates()).unwrap();
        assert_eq!(r3.status, "recording");
        assert!(r3.storage.size() <= exact_cap);
        t += 1.0;
    }
    r3.close().unwrap();
}
