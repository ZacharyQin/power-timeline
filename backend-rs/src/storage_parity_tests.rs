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
    assert!(r.storage.size() <= r.storage.max_bytes);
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
        s["break_reason"] = if i == 1 {
            json!("recording_start")
        } else {
            Value::Null
        };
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
        conn.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))
            .unwrap(),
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
        assert_eq!(
            got_ts.to_bits(),
            exp_ts.to_bits(),
            "sample {id} timestamp bits"
        );
        assert_eq!(
            got_bw.to_bits(),
            exp_bw.to_bits(),
            "sample {id} battery_w bits"
        );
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
        rusqlite::params![
            1_i64,
            1760800001.5_f64,
            1.0_f64,
            1.0_f64,
            1_i64,
            s.to_string()
        ],
    )
    .unwrap();
    // Genuine mismatch: column timestamp differs by 1 second from JSON payload timestamp.
    s["timestamp"] = json!(1760800002.5);
    s["break_reason"] = Value::Null;
    db.execute(
        "INSERT INTO samples VALUES(?,?,?,?,?,?)",
        rusqlite::params![
            2_i64,
            1760800003.5_f64,
            2.0_f64,
            2.0_f64,
            1_i64,
            s.to_string()
        ],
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
        r.ingest(&sample(t as f64), &[game("10")], &estimates())
            .unwrap();
    }
    let db_bytes = fs::metadata(&r.storage.path).unwrap().len();
    let wal_bytes =
        fs::metadata(format!("{}-wal", r.storage.path.display())).map_or(0, |m| m.len());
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

fn sample_at(wall_ts: f64, mono: f64, boot: f64, power_w: f64, supply: &str, state: &str) -> Value {
    let sys_w = if supply == "battery" && state == "Discharging" {
        json!(power_w)
    } else {
        Value::Null
    };
    json!({
        "timestamp": wall_ts,
        "monotonic": mono,
        "boottime": boot,
        "battery_percent": 80.0,
        "supply": supply,
        "battery_state": state,
        "battery_w": power_w,
        "system_w": sys_w,
        "apu_w": 5.0,
        "cpu_w": 2.0,
        "soc_w": 1.0,
        "gpu_w": 2.0,
        "errors": {}
    })
}

#[test]
fn tiered_compaction_preserves_7d_1s_detail_exact_session_energy_and_events() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    let base_wall = 1_760_000_000.0_f64;
    let mut mono = 100.0_f64;
    let mut boot = 100.0_f64;

    // 1. Archive tier (>30d ago: day 0): 610 seconds of 1s gaming with a 25.5W spike at +137s
    let archive_start = base_wall;
    let mut archive_prev_w = 0.0_f64;
    let mut expected_archive_wh = 0.0_f64;
    for k in 0..610 {
        let w = if k == 137 {
            25.5
        } else {
            12.0 + ((k % 3) as f64) * 0.05
        };
        if k > 0 {
            expected_archive_wh += (archive_prev_w + w) * 0.5 / 3600.0;
        }
        archive_prev_w = w;
        r.ingest(
            &sample_at(
                archive_start + k as f64,
                mono,
                boot,
                w,
                "battery",
                "Discharging",
            ),
            &[game("10")],
            &estimates(),
        )
        .unwrap();
        mono += 1.0;
        boot += 1.0;
    }

    // Long suspend jump into Warm tier (15d ago: day 30 of 45)
    let warm_start = base_wall + 30.0 * 86400.0;
    boot += warm_start - (archive_start + 609.0);
    mono += 2.0; // monotonic paused during suspend while boottime advanced
    let mut warm_prev_w = 0.0_f64;
    let mut expected_warm_wh = 0.0_f64;
    for k in 0..310 {
        let w = if k == 88 { 22.0 } else { 11.0 };
        if k > 0 {
            expected_warm_wh += (warm_prev_w + w) * 0.5 / 3600.0;
        }
        warm_prev_w = w;
        r.ingest(
            &sample_at(
                warm_start + k as f64,
                mono,
                boot,
                w,
                "battery",
                "Discharging",
            ),
            &[game("20")],
            &estimate("20", json!(0.001), json!(0.002)),
        )
        .unwrap();
        mono += 1.0;
        boot += 1.0;
    }
    // Supply & charge transition inside Warm tier (Charging -> Full)
    for k in 310..380 {
        let state = if k < 375 { "Charging" } else { "Full" };
        r.ingest(
            &sample_at(warm_start + k as f64, mono, boot, 20.0, "external", state),
            &[],
            &json!({}),
        )
        .unwrap();
        mono += 1.0;
        boot += 1.0;
    }

    // Sync TimelineIndex mid-stream before jumping into Hot tier so interior compaction rebuild is exercised!
    let mut idx = crate::history::TimelineIndex::default();
    idx.sync(r.storage.connection().unwrap(), &r.storage.path, &r.epoch)
        .unwrap();

    // Jump into Hot tier (within trailing 7d: day 45) — triggers automatic hourly tiered compaction!
    let hot_start = base_wall + 45.0 * 86400.0;
    boot += hot_start - (warm_start + 379.0);
    mono += 2.0;
    let expected_hot_wh = 179.0 * 14.0 / 3600.0;
    for k in 0..180 {
        r.ingest(
            &sample_at(
                hot_start + k as f64,
                mono,
                boot,
                14.0,
                "battery",
                "Discharging",
            ),
            &[game("30")],
            &estimate("30", json!(0.001), json!(0.002)),
        )
        .unwrap();
        mono += 1.0;
        boot += 1.0;
    }

    // Explicit second run must be strictly idempotent (0 further rows removed)
    assert_eq!(r.storage.compact_online().unwrap(), 0);
    integrity(&r);

    let db = r.storage.connection().unwrap();
    let hot_count_after: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM samples WHERE timestamp >= ?1",
            [hot_start],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        hot_count_after, 180,
        "trailing 7-day 1s hot tier must stay 100% untouched"
    );

    let archive_count_after: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM samples WHERE timestamp < ?1",
            [archive_start + 700.0],
            |row| row.get(0),
        )
        .unwrap();
    assert!(
        archive_count_after <= 12,
        "610 archive rows should collapse to <=12 rows, got {archive_count_after}"
    );
    let warm_count_after: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM samples WHERE timestamp >= ?1 AND timestamp < ?2",
            rusqlite::params![warm_start, warm_start + 500.0],
            |row| row.get(0),
        )
        .unwrap();
    assert!(
        warm_count_after <= 25,
        "380 warm rows should collapse to <=25 rows, got {warm_count_after}"
    );

    // Peak 25.5W spike in archive tier and 22.0W spike in warm tier must still be pinned
    let max_archive_w: f64 = db
        .query_row(
            "SELECT MAX(system_w) FROM samples WHERE timestamp < ?1",
            [archive_start + 700.0],
            |row| row.get(0),
        )
        .unwrap();
    assert!((max_archive_w - 25.5).abs() < 1e-9);
    let max_warm_w: f64 = db
        .query_row(
            "SELECT MAX(system_w) FROM samples WHERE timestamp >= ?1 AND timestamp < ?2",
            rusqlite::params![warm_start, warm_start + 500.0],
            |row| row.get(0),
        )
        .unwrap();
    assert!((max_warm_w - 22.0).abs() < 1e-9);

    // Session energies & durations must match exact analytical integrals
    let sessions_after = crate::history::History {
        db,
        status: "recording",
        interval: 1.0,
    }
    .sessions(None, None, None, None, false)
    .unwrap();
    assert_eq!(sessions_after.len(), 3);
    let by_game: std::collections::BTreeMap<String, &Value> = sessions_after
        .iter()
        .map(|s| (s["game_id"].as_str().unwrap().to_string(), s))
        .collect();
    assert!((by_game["10"]["system_seconds"].as_f64().unwrap() - 609.0).abs() < 1e-9);
    assert!((by_game["10"]["system_wh"].as_f64().unwrap() - expected_archive_wh).abs() < 1e-9);
    assert!((by_game["10"]["cpu_wh"].as_f64().unwrap() - 609.0 * 0.001).abs() < 1e-9);
    assert!((by_game["10"]["gpu_wh"].as_f64().unwrap() - 609.0 * 0.002).abs() < 1e-9);
    assert!((by_game["20"]["system_seconds"].as_f64().unwrap() - 309.0).abs() < 1e-9);
    assert!((by_game["20"]["system_wh"].as_f64().unwrap() - expected_warm_wh).abs() < 1e-9);
    assert!((by_game["30"]["system_seconds"].as_f64().unwrap() - 179.0).abs() < 1e-9);
    assert!((by_game["30"]["system_wh"].as_f64().unwrap() - expected_hot_wh).abs() < 1e-9);

    // TimelineIndex sync must detect interior compaction and match unindexed timeline 1:1
    idx.sync(db, &r.storage.path, &r.epoch).unwrap();
    let h = crate::history::History {
        db,
        status: "recording",
        interval: 1.0,
    };
    let tl_unindexed = h
        .timeline(
            &json!(archive_start - 10.0),
            &json!(hot_start + 200.0),
            &json!(600),
            &json!(300),
        )
        .unwrap();
    let tl_indexed = h
        .timeline_with_index(
            &json!(archive_start - 10.0),
            &json!(hot_start + 200.0),
            &json!(600),
            &json!(300),
            Some(&idx),
        )
        .unwrap();
    assert_eq!(tl_unindexed["events"], tl_indexed["events"]);
    let events = tl_indexed["events"].as_array().unwrap();
    assert!(
        events
            .iter()
            .any(|e| e["label"] == "suspend" && e["before"].is_object() && e["after"].is_object()),
        "suspend events with exact before/after snapshots must survive compaction"
    );
    let total_expected_wh = expected_archive_wh + expected_warm_wh + expected_hot_wh;
    assert!((tl_unindexed["system_wh"].as_f64().unwrap() - total_expected_wh).abs() < 1e-9);
    assert!((tl_indexed["system_wh"].as_f64().unwrap() - total_expected_wh).abs() < 1e-9);
    r.close().unwrap();
}

#[test]
fn full_quota_legacy_delete_db_with_aged_history_compacts_shrinks_and_promotes_to_wal() {
    let root = Root::new();
    let cap = 320 * 1024u64;
    let db_path = root.0.join("timeline.sqlite3");

    // Seed a legacy auto_vacuum=NONE, journal_mode=DELETE v2 database directly up to cap
    // with >7d aged 1-second samples followed by recent hot samples.
    {
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "PRAGMA auto_vacuum=NONE; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;",
        )
        .unwrap();
        conn.execute_batch(&format!(
            "{} PRAGMA user_version=2; PRAGMA max_page_count={};",
            crate::storage::SCHEMA,
            cap / 4096
        ))
        .unwrap();
        conn.execute(
            "INSERT INTO strings(id,value) VALUES (1,?1),(2,?2),(3,?3)",
            rusqlite::params!["battery", "Discharging", "recording_start"],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO games(game_id,name) VALUES (?1,?2)",
            rusqlite::params!["10", "Aged Game"],
        )
        .unwrap();
        // Seed 800 aged (>7d) 1-second rows + 15 recent hot rows, then clamp cap to exact resulting DELETE-mode file size!
        let aged_base = 1_760_000_000.0_f64;
        conn.execute_batch("PRAGMA max_page_count=10000; BEGIN IMMEDIATE;")
            .unwrap();
        for id in 1..=800_i64 {
            let ts = aged_base + (id - 1) as f64;
            let brk: Option<i64> = if id == 1 { Some(3) } else { None };
            conn.execute(
                "INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id,break_reason_id)
                 VALUES (?1,?2,?3,?3,1,80.0,12.0,12.0,5.0,2.0,1.0,2.0,1,2,?4)",
                rusqlite::params![id, ts, id as f64, brk],
            )
            .unwrap();
            if id == 1 {
                conn.execute(
                    "INSERT INTO sessions VALUES(?1,?2,?3,?4,?4,?5,0,80.0,70.0,1,1)",
                    rusqlite::params!["s1", "10", aged_base, aged_base + 799.0, "ended"],
                )
                .unwrap();
            } else {
                conn.execute(
                    "INSERT INTO intervals(previous_id,sample_id,start,end,seconds,system_start_w,system_end_w)
                     VALUES (?1,?2,?3,?4,1.0,12.0,12.0)",
                    rusqlite::params![id - 1, id, ts - 1.0, ts],
                )
                .unwrap();
                let iv_id = conn.last_insert_rowid();
                conn.execute(
                    "INSERT INTO session_intervals VALUES(?1,?2,?3,0.001,0.002)",
                    rusqlite::params![iv_id, "s1", 12.0 / 3600.0],
                )
                .unwrap();
            }
        }
        conn.execute(
            "UPDATE sessions SET last_sample_id=800 WHERE session_id='s1'",
            [],
        )
        .unwrap();
        let hot_anchor = aged_base + 15.0 * 86400.0;
        for k in 0..15_i64 {
            let id = 801 + k;
            let hts = hot_anchor + k as f64;
            let brk: Option<i64> = if k == 0 { Some(3) } else { None };
            conn.execute(
                "INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id,break_reason_id)
                 VALUES (?1,?2,?3,?3,2,80.0,12.0,12.0,5.0,2.0,1.0,2.0,1,2,?4)",
                rusqlite::params![id, hts, 1000.0 + k as f64, brk],
            )
            .unwrap();
            if k > 0 {
                conn.execute(
                    "INSERT INTO intervals(previous_id,sample_id,start,end,seconds,system_start_w,system_end_w)
                     VALUES (?1,?2,?3,?4,1.0,12.0,12.0)",
                    rusqlite::params![id - 1, id, hts - 1.0, hts],
                )
                .unwrap();
            }
        }
        conn.execute_batch("COMMIT;").unwrap();
    }

    let exact_legacy_len = fs::metadata(&db_path).unwrap().len();
    assert!(exact_legacy_len >= 120 * 1024);

    // Open with exact_legacy_len as max_bytes (previously stuck forever in DELETE mode!).
    let mut r = Recorder::new(&root.0, 1.0, exact_legacy_len).unwrap();
    r.start().unwrap();
    let shrunk_len = fs::metadata(&db_path).unwrap().len();
    assert!(
        shrunk_len < exact_legacy_len / 2,
        "expected legacy DB to shrink below 50% ({exact_legacy_len} -> {shrunk_len})"
    );
    let (mode, av): (String, i64) = r
        .storage
        .connection()
        .unwrap()
        .query_row(
            "SELECT (SELECT journal_mode FROM pragma_journal_mode()), (SELECT auto_vacuum FROM pragma_auto_vacuum())",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        mode.to_lowercase(),
        "wal",
        "legacy full DB must auto-promote to WAL"
    );
    assert_eq!(av, 2, "compacted DB must enable auto_vacuum=INCREMENTAL");

    // Continue recording new hot samples under exact_legacy_len in WAL mode
    let hot_next = 1_760_000_000.0 + 15.0 * 86400.0 + 20.0;
    for k in 0..25 {
        r.ingest(
            &sample_at(
                hot_next + k as f64,
                5000.0 + k as f64,
                5000.0 + k as f64,
                13.0,
                "battery",
                "Discharging",
            ),
            &[game("10")],
            &estimates(),
        )
        .unwrap();
        assert!(r.storage.size() <= exact_legacy_len);
    }
    integrity(&r);
    r.close().unwrap();
}

#[test]
fn online_compaction_shields_oldest_sessions_before_rolling_prune() {
    let root = Root::new();
    let cap = 256 * 1024u64;
    let mut r = Recorder::new(&root.0, 1.0, cap).unwrap();
    r.set_batch_window(180.0);
    r.start().unwrap();
    let base = 1_760_000_000.0_f64;
    let mut mono = 10.0_f64;

    // Sample 0 is idle (recording_start), then record a clean 240-second session 10 days ago (< 216 KiB WAL budget)
    r.ingest(
        &sample_at(
            base - 1.0,
            mono - 1.0,
            mono - 1.0,
            8.0,
            "battery",
            "Discharging",
        ),
        &[],
        &json!({}),
    )
    .unwrap();
    for k in 0..240 {
        r.ingest(
            &sample_at(base + k as f64, mono, mono, 12.0, "battery", "Discharging"),
            &[game("10")],
            &estimates(),
        )
        .unwrap();
        mono += 1.0;
    }
    r.flush().unwrap();
    let oldest_sid = r.snapshot().unwrap()["sessions"][0]["session_id"]
        .as_str()
        .unwrap()
        .to_string();

    // Jump forward +10 days into hot window and ingest 360 hot samples across two 180s batches
    // (240 + 180 = 420 rows > 216 KiB WAL budget, forcing Storage::commit pre-prune compaction shield!)
    let hot_base = base + 10.0 * 86400.0;
    mono += 10.0;
    for k in 0..360 {
        r.ingest(
            &sample_at(
                hot_base + k as f64,
                mono,
                mono + 10.0 * 86400.0,
                14.0,
                "battery",
                "Discharging",
            ),
            &[game("20")],
            &estimate("20", json!(0.001), json!(0.002)),
        )
        .unwrap();
        mono += 1.0;
        assert!(r.storage.size() <= cap);
    }
    r.flush().unwrap();
    assert!(r.storage.size() <= cap);

    // Oldest session from 10 days ago must STILL exist untrimmed (partial_start == false, exact energy)!
    let detail = crate::history::History {
        db: r.storage.connection().unwrap(),
        status: "recording",
        interval: 1.0,
    }
    .session_detail(&json!(oldest_sid), &json!(600))
    .unwrap();
    assert_eq!(detail["session"]["partial_start"], false);
    assert_eq!(detail["session"]["started_at"], base);
    assert!((detail["session"]["system_seconds"].as_f64().unwrap() - 239.0).abs() < 1e-9);
    assert!(
        (detail["session"]["system_wh"].as_f64().unwrap() - 239.0 * 12.0 / 3600.0).abs() < 1e-9
    );
    integrity(&r);
    r.close().unwrap();
}

#[test]
fn multi_chunk_compaction_finishes_all_buckets_and_is_projection_idempotent() {
    let root = Root::new();
    let cap = 16 * 1024 * 1024u64;
    let mut r = Recorder::new(&root.0, 1.0, cap).unwrap();
    r.set_batch_window(3600.0);
    r.start().unwrap();
    let base = 1_760_000_000.0_f64;
    let mut mono = 10.0_f64;

    // Ingest 10,800 samples (3 hours at 1s = 180 warm 60s buckets, > 2x COMPACT_BATCH_LIMIT=4096) 12 days ago
    for k in 0..10_800 {
        let w = 10.0 + ((k % 17) as f64) * 0.25;
        r.ingest(
            &sample_at(base + k as f64, mono, mono, w, "battery", "Discharging"),
            &[game("10")],
            &estimates(),
        )
        .unwrap();
        mono += 1.0;
    }
    r.flush().unwrap();
    let sid = r.snapshot().unwrap()["sessions"][0]["session_id"]
        .as_str()
        .unwrap()
        .to_string();
    let pre_wh = crate::history::History {
        db: r.storage.connection().unwrap(),
        status: "recording",
        interval: 1.0,
    }
    .session_detail(&json!(sid), &json!(600))
    .unwrap()["session"]["system_wh"]
        .as_f64()
        .unwrap();

    // Advance +12 days into hot window so all 10,800 rows are >7d old across multiple 4096-row WAL chunks
    let hot_ts = base + 12.0 * 86400.0;
    r.ingest(
        &sample_at(
            hot_ts,
            mono + 10.0,
            mono + 12.0 * 86400.0,
            11.0,
            "battery",
            "Discharging",
        ),
        &[],
        &json!({}),
    )
    .unwrap();
    r.flush().unwrap();

    let count_after: i64 = r
        .storage
        .connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM samples", [], |row| row.get(0))
        .unwrap();
    // 180 warm buckets * <= 3 pins/bucket + boundaries < 600 rows (down from 10,801!)
    assert!(
        count_after < 600,
        "expected full multi-chunk compaction below 600 rows, got {count_after}"
    );
    // Second pass must remove 0 rows (strict projection idempotence)
    assert_eq!(r.storage.compact_online().unwrap(), 0);

    let post_wh = crate::history::History {
        db: r.storage.connection().unwrap(),
        status: "recording",
        interval: 1.0,
    }
    .session_detail(&json!(sid), &json!(600))
    .unwrap()["session"]["system_wh"]
        .as_f64()
        .unwrap();
    assert!((post_wh - pre_wh).abs() < 1e-9);
    integrity(&r);
    r.close().unwrap();
}

#[test]
fn staged_compaction_failure_preserves_original_db_bytes_and_keeps_recording() {
    let root = Root::new();
    let seed_cap = 512 * 1024u64;
    let db_path = root.0.join("timeline.sqlite3");
    let base = 1_760_000_000.0_f64;
    let mut mono = 10.0_f64;

    // Seed a full-quota legacy DELETE-mode database with 20-day-old samples + 1 hot sample
    {
        let mut seed = Recorder::new(&root.0, 1.0, seed_cap).unwrap();
        seed.start().unwrap();
        for k in 0..650 {
            seed.ingest(
                &sample_at(base + k as f64, mono, mono, 12.0, "battery", "Discharging"),
                &[game("10")],
                &estimates(),
            )
            .unwrap();
            mono += 1.0;
        }
        seed.close().unwrap();
        let db = rusqlite::Connection::open(&db_path).unwrap();
        db.execute_batch("PRAGMA journal_mode=DELETE;").unwrap();
        db.execute(
            "INSERT INTO samples(timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id,break_reason_id)
             VALUES (?1,?2,?3,2,80.0,12.0,12.0,5.0,2.0,1.0,2.0,
                     (SELECT id FROM strings WHERE value='battery'),
                     (SELECT id FROM strings WHERE value='Discharging'),
                     (SELECT id FROM strings WHERE value='recording_start'))",
            rusqlite::params![base + 20.0 * 86400.0, mono + 10.0, mono + 20.0 * 86400.0],
        )
        .unwrap();
    }

    let original_bytes = fs::read(&db_path).unwrap();
    let cap = original_bytes.len() as u64;
    assert!(cap >= 120 * 1024);
    let pre_samples: i64 = rusqlite::Connection::open(&db_path)
        .unwrap()
        .query_row("SELECT COUNT(*) FROM samples", [], |r| r.get(0))
        .unwrap();
    assert!(pre_samples > 600);

    // Inject a staged compaction verification failure right before atomic swap:
    // 1) Recorder::start() MUST NOT fail (graceful fallback!),
    // 2) Original timeline.sqlite3 bytes MUST be 100% untouched right after start(),
    // 3) No .history-compact-* temp directory may leak,
    // 4) Live recording continues normally!
    crate::storage::inject_staged_compact_failure_once();
    let mut r = Recorder::new(&root.0, 1.0, cap).unwrap();
    r.start().unwrap();
    assert_eq!(r.status, "recording");
    assert_eq!(fs::read(&db_path).unwrap(), original_bytes);
    let leaked_stages = fs::read_dir(&root.0)
        .unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| {
            e.file_name()
                .to_string_lossy()
                .starts_with(".history-compact-")
        })
        .count();
    assert_eq!(leaked_stages, 0);

    // Subsequent live write still records cleanly without halting
    let next_ts = base + 20.0 * 86400.0 + 1.0;
    r.ingest(
        &sample_at(
            next_ts,
            mono + 11.0,
            mono + 20.0 * 86400.0 + 1.0,
            11.5,
            "battery",
            "Discharging",
        ),
        &[],
        &json!({}),
    )
    .unwrap();
    assert_eq!(r.status, "recording");
    r.close().unwrap();

    // Next normal restart (without injected failure) completes zero-touch staged cutover to WAL!
    let mut r2 = Recorder::new(&root.0, 1.0, cap).unwrap();
    r2.start().unwrap();
    assert_eq!(r2.status, "recording");
    let jm: String = r2
        .storage
        .connection()
        .unwrap()
        .query_row("PRAGMA journal_mode", [], |row| row.get(0))
        .unwrap();
    assert_eq!(jm.to_ascii_lowercase(), "wal");
    crate::storage::assert_ledger_reconciliation_guards(r2.storage.connection().unwrap());
    integrity(&r2);
    r2.close().unwrap();
}

#[test]
fn reopening_already_compacted_wal_db_skips_staged_file_copy() {
    use std::time::Instant;
    const MIN_DB_BYTES: u64 = 34 * 1024 * 1024; // 35,651,584 bytes
    const MIN_ROWS: i64 = 25_000;
    const OPEN_BUDGET_MS: u128 = 80;

    // Seed an authentic >=34 MiB SQLite database with >=25,000 samples and high-density (15s)
    // aged history (eligible_aged >= 16,384) plus trailing-7d hot gameplay telemetry via C SQLite CTEs.
    fn seed_34mib_high_density_db(db_path: &std::path::Path, wal_incremental: bool) {
        let db = rusqlite::Connection::open(db_path).unwrap();
        if wal_incremental {
            db.execute_batch(
                "PRAGMA auto_vacuum=INCREMENTAL; PRAGMA journal_mode=WAL; PRAGMA synchronous=OFF;",
            )
            .unwrap();
        } else {
            db.execute_batch(
                "PRAGMA auto_vacuum=NONE; PRAGMA journal_mode=DELETE; PRAGMA synchronous=OFF;",
            )
            .unwrap();
        }
        db.execute_batch(include_str!("schema.sql")).unwrap();
        db.execute_batch(
            "PRAGMA user_version=2;
             INSERT INTO strings(id,value) VALUES (1,'battery'),(2,'Discharging'),(3,'recording_start');
             INSERT INTO games(game_id,name) VALUES ('730','Counter-Strike 2');",
        )
        .unwrap();

        let base = 1_760_000_000.0_f64;
        let aged_count = 24_000_i64; // 24,000 aged samples @ 15s (1,200 archive buckets * 17 removable = ~20,400 eligible_aged >= 16,384)
        let hot_count = 115_000_i64; // 115,000 hot samples @ 2s inside trailing 7d -> total 139,000 samples, >42 MiB on disk
        let hot_base = base + 45.0 * 86_400.0;
        let hot_end = hot_base + ((hot_count - 1) as f64) * 2.0;
        let session_id = "550e8400-e29b-41d4-a716-446655440000";

        db.execute_batch("BEGIN;").unwrap();
        // 1) 24,000 high-density 15s aged samples + linked intervals
        db.execute(
            "WITH RECURSIVE seq(k) AS (
                 SELECT 0 UNION ALL SELECT k + 1 FROM seq WHERE k + 1 < ?1
             )
             INSERT INTO samples(
                 id, timestamp, monotonic, boottime, segment,
                 battery_percent, battery_w, system_w, apu_w, cpu_w, soc_w, gpu_w,
                 supply_id, battery_state_id, break_reason_id,
                 chip_mc, battery_mc, wireless_mc, ssd_mc
             )
             SELECT
                 k + 1,
                 ?2 + k * 15.0,
                 10.0 + k * 15.0,
                 10.0 + k * 15.0,
                 1,
                 75.0 - (k % 20) * 0.1,
                 12.0 + (k % 7) * 0.4,
                 12.0 + (k % 7) * 0.4,
                 6.0, 2.5, 1.0, 2.5,
                 1, 2,
                 CASE WHEN k = 0 THEN 3 ELSE NULL END,
                 54000, 33000, 41000, 46000
             FROM seq",
            rusqlite::params![aged_count, base],
        )
        .unwrap();
        db.execute(
            "INSERT INTO intervals(previous_id, sample_id, start, end, seconds, system_start_w, system_end_w)
             SELECT s.id - 1, s.id, s.timestamp - 15.0, s.timestamp, 15.0, p.system_w, s.system_w
             FROM samples s JOIN samples p ON p.id = s.id - 1
             WHERE s.id BETWEEN 2 AND ?1",
            [aged_count],
        )
        .unwrap();

        // 2) 115,000 hot trailing-7d gameplay samples + intervals + session_intervals (pushes real SQLite file >= 34 MiB)
        let first_hot_id = aged_count + 1;
        let last_hot_id = aged_count + hot_count;
        db.execute(
            "WITH RECURSIVE seq(k) AS (
                 SELECT 0 UNION ALL SELECT k + 1 FROM seq WHERE k + 1 < ?1
             )
             INSERT INTO samples(
                 id, timestamp, monotonic, boottime, segment,
                 battery_percent, battery_w, system_w, apu_w, cpu_w, soc_w, gpu_w,
                 supply_id, battery_state_id, break_reason_id,
                 chip_mc, battery_mc, wireless_mc, ssd_mc
             )
             SELECT
                 ?2 + k,
                 ?3 + k * 2.0,
                 500000.0 + k * 2.0,
                 500000.0 + k * 2.0,
                 2,
                 85.0 - (k % 40) * 0.1,
                 16.5 + (k % 5) * 0.3,
                 16.5 + (k % 5) * 0.3,
                 8.0, 3.2, 1.3, 3.5,
                 1, 2,
                 CASE WHEN k = 0 THEN 3 ELSE NULL END,
                 62000, 36000, 44000, 49000
             FROM seq",
            rusqlite::params![hot_count, first_hot_id, hot_base],
        )
        .unwrap();
        db.execute(
            "INSERT INTO sessions(
                 session_id, game_id, started_at, last_seen, ended_at, status,
                 partial_start, battery_start, battery_end, first_sample_id, last_sample_id
             ) VALUES (?1, '730', ?2, ?3, ?3, 'ended', 0, 85.0, 81.1, ?4, ?5)",
            rusqlite::params![session_id, hot_base, hot_end, first_hot_id, last_hot_id],
        )
        .unwrap();
        db.execute(
            "INSERT INTO intervals(previous_id, sample_id, start, end, seconds, system_start_w, system_end_w)
             SELECT s.id - 1, s.id, s.timestamp - 2.0, s.timestamp, 2.0, p.system_w, s.system_w
             FROM samples s JOIN samples p ON p.id = s.id - 1
             WHERE s.id BETWEEN ?1 AND ?2",
            rusqlite::params![first_hot_id + 1, last_hot_id],
        )
        .unwrap();
        db.execute(
            "INSERT INTO session_intervals(interval_id, session_id, system_wh, cpu_wh, gpu_wh)
             SELECT id, ?1, (system_start_w + system_end_w) * 0.5 * seconds / 3600.0, 0.0018, 0.0020
             FROM intervals
             WHERE sample_id BETWEEN ?2 AND ?3",
            rusqlite::params![session_id, first_hot_id + 1, last_hot_id],
        )
        .unwrap();
        db.execute_batch("COMMIT;").unwrap();
        if wal_incremental {
            let _ = db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
        }
        db.execute_batch("PRAGMA synchronous=NORMAL;").unwrap();
    }

    // Path 1: Legacy v0.6.7 DELETE + auto_vacuum=NONE (>=34 MiB, >=25,000 rows, high eligible_aged >= 16,384).
    // First open performs controlled staged migration; second cold reopen must do 0 staged copy bytes and <80ms!
    let legacy_root = Root::new();
    let legacy_db_path = legacy_root.0.join("timeline.sqlite3");
    seed_34mib_high_density_db(&legacy_db_path, false);
    let legacy_disk_bytes = fs::metadata(&legacy_db_path).unwrap().len();
    assert!(
        legacy_disk_bytes >= MIN_DB_BYTES,
        "legacy v0.6.7 fixture must be >= 34 MiB on disk, got {legacy_disk_bytes} bytes"
    );
    {
        let check_db = rusqlite::Connection::open(&legacy_db_path).unwrap();
        let av: i64 = check_db
            .query_row("PRAGMA auto_vacuum", [], |r| r.get(0))
            .unwrap();
        let rows: i64 = check_db
            .query_row("SELECT COUNT(*) FROM samples", [], |r| r.get(0))
            .unwrap();
        assert_eq!(av, 0);
        assert!(rows >= MIN_ROWS);
    }

    let quota = 256 * 1024 * 1024_u64;
    let mut s_mig = crate::storage::Storage::new(&legacy_root.0, quota).unwrap();
    s_mig.open().unwrap();
    assert!(
        s_mig.last_open_staged_copy_bytes >= MIN_DB_BYTES,
        "initial v0.6.7 -> v0.7.0 migration must stage-upgrade >=34 MiB auto_vacuum=0 DB"
    );
    {
        let db = s_mig.connection().unwrap();
        let jm: String = db
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .unwrap();
        let av: i64 = db
            .query_row("PRAGMA auto_vacuum", [], |r| r.get(0))
            .unwrap();
        let rows_after: i64 = db
            .query_row("SELECT COUNT(*) FROM samples", [], |r| r.get(0))
            .unwrap();
        assert_eq!(jm.to_ascii_lowercase(), "wal");
        assert_eq!(av, 2);
        // 24,000 aged rows compacted down by >16,384 removals while preserving >=115,000 rows (>=34 MiB)!
        assert!(
            139_000 - rows_after >= 16_384,
            "expected >=16,384 eligible_aged removals during migration, removed {}",
            139_000 - rows_after
        );
        assert!(rows_after >= MIN_ROWS);
    }
    s_mig.close();
    let migrated_disk_bytes = fs::metadata(&legacy_db_path).unwrap().len();
    assert!(
        migrated_disk_bytes >= MIN_DB_BYTES,
        "migrated v0.7.0 DB must still be >= 34 MiB on disk for cold reopen budget test, got {migrated_disk_bytes}"
    );

    let mut s_reopen = crate::storage::Storage::new(&legacy_root.0, quota).unwrap();
    let t0 = Instant::now();
    s_reopen.open().unwrap();
    let legacy_second_open_us = t0.elapsed().as_micros();
    let legacy_second_open_ms = t0.elapsed().as_millis();
    assert_eq!(
        s_reopen.last_open_staged_copy_bytes, 0,
        "second cold reopen of migrated >=34 MiB DB must write 0 staged copy bytes"
    );
    assert!(
        legacy_second_open_ms < OPEN_BUDGET_MS,
        "second cold Storage::open exceeded 80ms budget: {legacy_second_open_ms}ms"
    );
    s_reopen.close();

    let mut r_reopen = Recorder::new(&legacy_root.0, 1.0, quota).unwrap();
    let tr0 = Instant::now();
    r_reopen.start().unwrap();
    let legacy_rec_start_us = tr0.elapsed().as_micros();
    let legacy_rec_start_ms = tr0.elapsed().as_millis();
    eprintln!(
        "[subagent-b-bench] legacy_v067_bytes={legacy_disk_bytes} migrated_bytes={migrated_disk_bytes} storage_open_us={legacy_second_open_us} recorder_start_us={legacy_rec_start_us} ({legacy_rec_start_ms}ms)"
    );
    assert_eq!(r_reopen.storage.last_open_staged_copy_bytes, 0);
    assert!(
        legacy_rec_start_ms < OPEN_BUDGET_MS,
        "second cold Recorder::start exceeded 80ms budget: {legacy_rec_start_ms}ms"
    );
    r_reopen.close().unwrap();

    // Path 2: Mature v0.7.0 WAL + auto_vacuum=INCREMENTAL large DB (>=34 MiB, >=25,000 rows, AND >=16,384 high-density aged samples).
    // Cold reopen must perform 0 staged copy bytes and complete in <80ms!
    let mature_root = Root::new();
    let mature_db_path = mature_root.0.join("timeline.sqlite3");
    seed_34mib_high_density_db(&mature_db_path, true);
    let mature_disk_bytes = fs::metadata(&mature_db_path).unwrap().len();
    assert!(
        mature_disk_bytes >= MIN_DB_BYTES,
        "mature v0.7.0 WAL fixture must be >= 34 MiB on disk, got {mature_disk_bytes}"
    );

    let mut s_mature = crate::storage::Storage::new(&mature_root.0, quota).unwrap();
    let t1 = Instant::now();
    s_mature.open().unwrap();
    let mature_open_us = t1.elapsed().as_micros();
    let mature_open_ms = t1.elapsed().as_millis();
    assert_eq!(
        s_mature.last_open_staged_copy_bytes, 0,
        "mature >=34 MiB WAL+INCREMENTAL cold Storage::open must perform 0 staged copy bytes"
    );
    assert!(
        mature_open_ms < OPEN_BUDGET_MS,
        "mature >=34 MiB WAL+INCREMENTAL cold Storage::open exceeded 80ms budget: {mature_open_ms}ms"
    );
    s_mature.close();

    let mut r_mature = Recorder::new(&mature_root.0, 1.0, quota).unwrap();
    let tr1 = Instant::now();
    r_mature.start().unwrap();
    let mature_rec_us = tr1.elapsed().as_micros();
    let mature_rec_ms = tr1.elapsed().as_millis();
    eprintln!(
        "[subagent-b-bench] mature_v070_wal_bytes={mature_disk_bytes} storage_open_us={mature_open_us} recorder_start_us={mature_rec_us} ({mature_rec_ms}ms)"
    );
    assert_eq!(r_mature.storage.last_open_staged_copy_bytes, 0);
    assert!(
        mature_rec_ms < OPEN_BUDGET_MS,
        "mature >=34 MiB WAL+INCREMENTAL cold Recorder::start exceeded 80ms budget: {mature_rec_ms}ms"
    );
    r_mature.close().unwrap();

    // Path 3: Near-quota DELETE-mode database across 3 consecutive cold reopens!
    // Subcase 3a: Unpromotable near-quota DELETE DB (auto_vacuum=NONE, aged samples present, but live bytes stay > wal_budget).
    let nq_root = Root::new();
    let nq_db_path = nq_root.0.join("timeline.sqlite3");
    {
        let db = rusqlite::Connection::open(&nq_db_path).unwrap();
        db.execute_batch("PRAGMA auto_vacuum=NONE; PRAGMA journal_mode=DELETE;")
            .unwrap();
        db.execute_batch(include_str!("schema.sql")).unwrap();
        db.execute_batch(
            "PRAGMA user_version=2;
             INSERT INTO strings(id,value) VALUES (1,'battery'),(2,'Discharging'),(3,'recording_start');",
        )
        .unwrap();
        let base = 1_760_000_000.0_f64;
        db.execute_batch("BEGIN;").unwrap();
        // 60 aged 15s samples (modest eligible_aged ~50) + 2,500 hot samples filling quota
        db.execute(
            "WITH RECURSIVE seq(k) AS (SELECT 0 UNION ALL SELECT k + 1 FROM seq WHERE k + 1 < 60)
             INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id)
             SELECT k + 1, ?1 + k * 15.0, 10.0 + k * 15.0, 10.0 + k * 15.0, 1, 80.0, 12.0 + (k % 4), 12.0 + (k % 4), 5.0, 2.0, 1.0, 2.0, 1, 2 FROM seq",
            [base],
        )
        .unwrap();
        db.execute(
            "INSERT INTO intervals(previous_id,sample_id,start,end,seconds,system_start_w,system_end_w)
             SELECT id - 1, id, timestamp - 15.0, timestamp, 15.0, 12.0, 12.0 FROM samples WHERE id BETWEEN 2 AND 60",
            [],
        )
        .unwrap();
        let hot_base = base + 20.0 * 86_400.0;
        db.execute(
            "WITH RECURSIVE seq(k) AS (SELECT 0 UNION ALL SELECT k + 1 FROM seq WHERE k + 1 < 2500)
             INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id)
             SELECT 61 + k, ?1 + k * 1.0, 50000.0 + k * 1.0, 50000.0 + k * 1.0, 2, 78.0, 14.0, 14.0, 6.0, 2.0, 1.0, 2.0, 1, 2 FROM seq",
            [hot_base],
        )
        .unwrap();
        db.execute(
            "INSERT INTO intervals(previous_id,sample_id,start,end,seconds,system_start_w,system_end_w)
             SELECT id - 1, id, timestamp - 1.0, timestamp, 1.0, 14.0, 14.0 FROM samples WHERE id BETWEEN 62 AND 2560",
            [],
        )
        .unwrap();
        db.execute_batch("COMMIT;").unwrap();
    }
    let nq_exact_cap = fs::metadata(&nq_db_path).unwrap().len() + 8 * 1024; // Fits DELETE, cannot fit SHM_RESERVE + wal_limit
    for attempt in 1..=3 {
        let mut s_nq = crate::storage::Storage::new(&nq_root.0, nq_exact_cap).unwrap();
        s_nq.open().unwrap();
        let jm: String = s_nq
            .connection()
            .unwrap()
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .unwrap();
        assert_eq!(jm.to_ascii_lowercase(), "delete");
        assert_eq!(
            s_nq.last_open_staged_copy_bytes, 0,
            "near-quota unpromotable DELETE reopen #{attempt} must perform 0 staged copy bytes"
        );
        s_nq.close();
    }

    // Subcase 3b: Borderline near-quota DELETE DB where pre-compaction heuristic optimistically tries
    // once on reopen #1 (hot rows carry session_intervals while aged rows are lightweight idle rows),
    // falls back to in-place compaction when live pages still exceed wal_budget,
    // and performs strictly 0 staged copy bytes on reopen #2 and reopen #3!
    let border_root = Root::new();
    let border_db_path = border_root.0.join("timeline.sqlite3");
    {
        let db = rusqlite::Connection::open(&border_db_path).unwrap();
        db.execute_batch("PRAGMA auto_vacuum=NONE; PRAGMA journal_mode=DELETE;")
            .unwrap();
        db.execute_batch(include_str!("schema.sql")).unwrap();
        db.execute_batch(
            "PRAGMA user_version=2;
             INSERT INTO strings(id,value) VALUES (1,'battery'),(2,'Discharging');
             INSERT INTO games(game_id,name) VALUES ('10','Heavy Hot Session');",
        )
        .unwrap();
        let base = 1_760_000_000.0_f64;
        db.execute_batch("BEGIN;").unwrap();
        db.execute(
            "WITH RECURSIVE seq(k) AS (SELECT 0 UNION ALL SELECT k + 1 FROM seq WHERE k + 1 < 500)
             INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,supply_id,battery_state_id)
             SELECT k + 1, ?1 + k * 10.0, 10.0 + k * 10.0, 10.0 + k * 10.0, 1, 80.0, 1, 2 FROM seq",
            [base],
        )
        .unwrap();
        db.execute(
            "INSERT INTO intervals(previous_id,sample_id,start,end,seconds)
             SELECT id - 1, id, timestamp - 10.0, timestamp, 10.0 FROM samples WHERE id BETWEEN 2 AND 500",
            [],
        )
        .unwrap();
        let hot_base = base + 20.0 * 86_400.0;
        db.execute(
            "WITH RECURSIVE seq(k) AS (SELECT 0 UNION ALL SELECT k + 1 FROM seq WHERE k + 1 < 1500)
             INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,system_w,supply_id,battery_state_id)
             SELECT 501 + k, ?1 + k * 1.0, 90000.0 + k * 1.0, 90000.0 + k * 1.0, 2, 79.0, 15.0, 1, 2 FROM seq",
            [hot_base],
        )
        .unwrap();
        db.execute(
            "INSERT INTO sessions VALUES('550e8400-e29b-41d4-a716-446655440099','10',?1,?2,?2,'ended',0,79.0,75.0,501,2000)",
            rusqlite::params![hot_base, hot_base + 1499.0],
        )
        .unwrap();
        db.execute(
            "INSERT INTO intervals(previous_id,sample_id,start,end,seconds,system_start_w,system_end_w)
             SELECT id - 1, id, timestamp - 1.0, timestamp, 1.0, 15.0, 15.0 FROM samples WHERE id BETWEEN 502 AND 2000",
            [],
        )
        .unwrap();
        db.execute(
            "INSERT INTO session_intervals VALUES(1,'550e8400-e29b-41d4-a716-446655440099',0.004,0.001,0.002)",
            [],
        )
        .unwrap();
        db.execute(
            "INSERT INTO session_intervals(interval_id,session_id,system_wh,cpu_wh,gpu_wh)
             SELECT id,'550e8400-e29b-41d4-a716-446655440099',0.004,0.001,0.002 FROM intervals WHERE sample_id BETWEEN 502 AND 2000",
            [],
        )
        .unwrap();
        db.execute("DELETE FROM session_intervals WHERE interval_id=1", [])
            .unwrap();
        db.execute_batch("COMMIT;").unwrap();
    }
    let border_len = fs::metadata(&border_db_path).unwrap().len();
    let border_cap = border_len + 16 * 1024;
    for attempt in 1..=3 {
        let mut s_b = crate::storage::Storage::new(&border_root.0, border_cap).unwrap();
        s_b.open().unwrap();
        let jm: String = s_b
            .connection()
            .unwrap()
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .unwrap();
        assert_eq!(jm.to_ascii_lowercase(), "delete");
        if attempt >= 2 {
            assert_eq!(
                s_b.last_open_staged_copy_bytes, 0,
                "borderline near-quota DELETE reopen #{attempt} must perform strictly 0 staged copy bytes"
            );
        }
        s_b.close();
    }
}

#[test]
fn orphan_stage_directories_are_swept_while_plain_files_and_symlinks_are_protected() {
    use std::os::unix::fs::symlink;
    let root = Root::new();
    let cap = 8 * 1024 * 1024_u64;

    // 1) Seed a WAL database with 10 committed rows sitting exclusively in timeline.sqlite3-wal
    {
        let mut r = Recorder::new(&root.0, 1.0, cap).unwrap();
        r.start().unwrap();
        for k in 0..10 {
            r.ingest(
                &sample_at(
                    1_760_000_000.0 + k as f64,
                    10.0 + k as f64,
                    10.0 + k as f64,
                    12.5,
                    "battery",
                    "Discharging",
                ),
                &[],
                &json!({}),
            )
            .unwrap();
        }
        r.close().unwrap();
    }
    let wal_path = root.0.join("timeline.sqlite3-wal");
    let shm_path = root.0.join("timeline.sqlite3-shm");
    assert!(fs::metadata(&wal_path).map_or(0, |m| m.len()) > 0);

    // 2) Create authentic UUID stage directories for all 3 prefixes
    let crashed_compact = root
        .0
        .join(".history-compact-11111111-1111-4111-8111-111111111111");
    let stale_reset = root
        .0
        .join(".history-reset-22222222-2222-4222-8222-222222222222");
    let stale_mig = root
        .0
        .join(".typed-migration-33333333-3333-4333-8333-333333333333");
    for d in [&crashed_compact, &stale_reset, &stale_mig] {
        fs::create_dir_all(d).unwrap();
    }
    fs::write(
        crashed_compact.join("timeline.sqlite3"),
        b"unswapped-staged-candidate",
    )
    .unwrap();
    fs::rename(&wal_path, crashed_compact.join("old-wal")).unwrap();
    if shm_path.exists() {
        fs::rename(&shm_path, crashed_compact.join("old-shm")).unwrap();
    }
    fs::write(stale_reset.join("work.sqlite3"), b"abandoned-reset").unwrap();
    fs::write(stale_mig.join("legacy.sqlite3"), b"abandoned-migration").unwrap();

    // 3) B-R1-05: Create same-prefix plain files (both user-named and UUID-named) AND symlinks
    //    for ALL THREE prefixes pointing to protected targets — none of these may be deleted or followed!
    let protected_dir = root.0.join("protected-target-dir");
    fs::create_dir_all(&protected_dir).unwrap();
    let protected_marker = protected_dir.join("keep.txt");
    fs::write(&protected_marker, b"must-never-be-deleted").unwrap();

    let mut protected_entries = Vec::new();
    for (idx, prefix) in [".history-compact-", ".history-reset-", ".typed-migration-"]
        .into_iter()
        .enumerate()
    {
        let note_file = root.0.join(format!("{prefix}user-note"));
        let uuid_file = root
            .0
            .join(format!("{prefix}aaaaaaa{idx}-aaaa-4aaa-8aaa-aaaaaaaaaaaa"));
        let link_non_uuid = root.0.join(format!("{prefix}link-note"));
        let link_uuid = root
            .0
            .join(format!("{prefix}bbbbbbb{idx}-bbbb-4bbb-8bbb-bbbbbbbbbbbb"));
        fs::write(&note_file, b"plain-note").unwrap();
        fs::write(&uuid_file, b"plain-uuid-file").unwrap();
        symlink(&protected_dir, &link_non_uuid).unwrap();
        symlink(&protected_dir, &link_uuid).unwrap();
        protected_entries.extend([note_file, uuid_file, link_non_uuid, link_uuid]);
    }

    // 4) Reopen Recorder: recovers 10 samples, sweeps the 3 genuine UUID stage dirs, and preserves all plain files & symlinks!
    let mut r2 = Recorder::new(&root.0, 1.0, cap).unwrap();
    r2.start().unwrap();
    let recovered_samples: i64 = r2
        .storage
        .connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM samples", [], |r| r.get(0))
        .unwrap();
    assert_eq!(recovered_samples, 10);
    for d in [&crashed_compact, &stale_reset, &stale_mig] {
        assert!(
            !d.exists(),
            "confirmed UUID stage directory must be swept: {}",
            d.display()
        );
    }
    for p in &protected_entries {
        assert!(
            fs::symlink_metadata(p).is_ok(),
            "same-prefix plain file or symlink must never be deleted: {}",
            p.display()
        );
    }
    assert_eq!(
        fs::read(&protected_marker).unwrap(),
        b"must-never-be-deleted"
    );
    integrity(&r2);
    r2.close().unwrap();
}

#[test]
fn parked_wal_recovery_handles_empty_live_wal_readonly_failure_conflicts_and_multi_stage() {
    use std::os::unix::fs::PermissionsExt;
    let cap = 8 * 1024 * 1024_u64;

    let seed_10_wal_only_samples = |dir: &std::path::Path| {
        let mut r = Recorder::new(dir, 1.0, cap).unwrap();
        r.start().unwrap();
        for k in 0..10 {
            r.ingest(
                &sample_at(
                    1_760_000_000.0 + k as f64,
                    10.0 + k as f64,
                    10.0 + k as f64,
                    13.0,
                    "battery",
                    "Discharging",
                ),
                &[],
                &json!({}),
            )
            .unwrap();
        }
        r.close().unwrap();
        let wal = dir.join("timeline.sqlite3-wal");
        assert!(fs::metadata(&wal).unwrap().len() > 0);
    };

    // Scenario 1 (B-R1-01 P0): Live timeline.sqlite3-wal exists and is 0 bytes while 10 committed samples sit in parked old-wal!
    {
        let root = Root::new();
        seed_10_wal_only_samples(&root.0);
        let stage = root
            .0
            .join(".history-reset-44444444-4444-4444-8444-444444444444");
        fs::create_dir_all(&stage).unwrap();
        fs::write(stage.join("timeline.sqlite3"), b"unswapped-reset-db").unwrap();
        fs::rename(root.0.join("timeline.sqlite3-wal"), stage.join("old-wal")).unwrap();
        if root.0.join("timeline.sqlite3-shm").exists() {
            fs::rename(root.0.join("timeline.sqlite3-shm"), stage.join("old-shm")).unwrap();
        }
        // Pre-create a 0-byte online WAL (and stale shm) before reopen!
        fs::write(root.0.join("timeline.sqlite3-wal"), b"").unwrap();
        fs::write(root.0.join("timeline.sqlite3-shm"), vec![0u8; 32768]).unwrap();

        let mut r = Recorder::new(&root.0, 1.0, cap).unwrap();
        r.start().unwrap();
        let count: i64 = r
            .storage
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM samples", [], |row| row.get(0))
            .unwrap();
        assert_eq!(
            count, 10,
            "0-byte online WAL must be replaced by parked committed old-wal"
        );
        assert!(!stage.exists());
        integrity(&r);
        r.close().unwrap();
    }

    // Scenario 2 (B-R1-01 P0): Stage dir is read-only (0o500), so rename fails -> open MUST fail closed,
    // preserve stage/old-wal untouched, and recover all 10 samples once permissions are restored!
    {
        let root = Root::new();
        seed_10_wal_only_samples(&root.0);
        let stage = root
            .0
            .join(".history-reset-55555555-5555-4555-8555-555555555555");
        fs::create_dir_all(&stage).unwrap();
        fs::write(stage.join("timeline.sqlite3"), b"unswapped-reset-db").unwrap();
        fs::rename(root.0.join("timeline.sqlite3-wal"), stage.join("old-wal")).unwrap();
        if root.0.join("timeline.sqlite3-shm").exists() {
            fs::rename(root.0.join("timeline.sqlite3-shm"), stage.join("old-shm")).unwrap();
        }
        let parked_wal_len = fs::metadata(stage.join("old-wal")).unwrap().len();
        fs::set_permissions(&stage, fs::Permissions::from_mode(0o500)).unwrap();

        let mut r_fail = Recorder::new(&root.0, 1.0, cap).unwrap();
        assert!(
            r_fail.start().is_err(),
            "failed sidecar rename must abort open instead of recording empty history"
        );
        fs::set_permissions(&stage, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(
            fs::metadata(stage.join("old-wal")).unwrap().len(),
            parked_wal_len,
            "parked old-wal must remain intact after failed recovery attempt"
        );

        let mut r_retry = Recorder::new(&root.0, 1.0, cap).unwrap();
        r_retry.start().unwrap();
        let count: i64 = r_retry
            .storage
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM samples", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 10, "all 10 committed samples must recover on retry");
        assert!(!stage.exists());
        integrity(&r_retry);
        r_retry.close().unwrap();
    }

    // Scenario 3 (B-R1-01): Conflicting non-empty live WAL and non-empty parked old-wal -> fail closed and keep both!
    {
        let root = Root::new();
        seed_10_wal_only_samples(&root.0);
        let stage = root
            .0
            .join(".history-reset-66666666-6666-4666-8666-666666666666");
        fs::create_dir_all(&stage).unwrap();
        fs::write(stage.join("timeline.sqlite3"), b"unswapped-reset-db").unwrap();
        let wal_bytes = fs::read(root.0.join("timeline.sqlite3-wal")).unwrap();
        fs::write(stage.join("old-wal"), &wal_bytes).unwrap();
        fs::write(
            root.0.join("timeline.sqlite3-wal"),
            b"non-empty-conflicting-live-wal",
        )
        .unwrap();

        let mut r_conflict = Recorder::new(&root.0, 1.0, cap).unwrap();
        assert!(r_conflict.start().is_err());
        assert_eq!(fs::read(stage.join("old-wal")).unwrap(), wal_bytes);
        assert_eq!(
            fs::read(root.0.join("timeline.sqlite3-wal")).unwrap(),
            b"non-empty-conflicting-live-wal"
        );
    }

    // Scenario 4 (B-R1-01): Multiple stage directories holding unswapped timeline.sqlite3 + parked old-wal -> fail closed!
    {
        let root = Root::new();
        seed_10_wal_only_samples(&root.0);
        let stage_a = root
            .0
            .join(".history-reset-77777777-7777-4777-8777-777777777777");
        let stage_b = root
            .0
            .join(".history-compact-88888888-8888-4888-8888-888888888888");
        fs::create_dir_all(&stage_a).unwrap();
        fs::create_dir_all(&stage_b).unwrap();
        fs::write(stage_a.join("timeline.sqlite3"), b"staged-a").unwrap();
        fs::write(stage_b.join("timeline.sqlite3"), b"staged-b").unwrap();
        fs::rename(root.0.join("timeline.sqlite3-wal"), stage_a.join("old-wal")).unwrap();
        fs::copy(stage_a.join("old-wal"), stage_b.join("old-wal")).unwrap();

        let mut r_multi = Recorder::new(&root.0, 1.0, cap).unwrap();
        assert!(r_multi.start().is_err());
        assert!(stage_a.join("old-wal").exists());
        assert!(stage_b.join("old-wal").exists());
    }
}

#[test]
fn zero_byte_and_invalid_live_db_preserve_parked_wal_across_all_stage_layouts_and_recover_on_restore()
 {
    let cap = 8 * 1024 * 1024_u64;

    // Build an authentic checkpointed WAL-mode base timeline.sqlite3 (0 rows in base DB file alone)
    // plus a real committed timeline.sqlite3-wal holding 10 committed samples.
    let build_checkpointed_base_and_wal = |dir: &std::path::Path| -> (Vec<u8>, Vec<u8>, Vec<u8>) {
        {
            let mut r = Recorder::new(dir, 1.0, cap).unwrap();
            r.start().unwrap();
            r.close().unwrap();
        }
        {
            let db = rusqlite::Connection::open(dir.join("timeline.sqlite3")).unwrap();
            db.execute_batch(
                "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=0;",
            )
            .unwrap();
            db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
                .unwrap();
            db.set_db_config(
                rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE,
                true,
            )
            .unwrap();
            db.execute_batch(
                "BEGIN IMMEDIATE;
                 INSERT OR IGNORE INTO strings(id,value) VALUES (1,'battery'),(2,'Discharging');",
            )
            .unwrap();
            for k in 0..10_i64 {
                let ts = 1_760_000_000.0 + (k as f64);
                db.execute(
                    "INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id)
                     VALUES(?1,?2,?3,?3,1,80.0,14.0,14.0,6.0,2.0,1.0,2.0,1,2)",
                    rusqlite::params![k + 1, ts, 10.0 + (k as f64)],
                )
                .unwrap();
            }
            db.execute_batch("COMMIT;").unwrap();
        }
        let base_bytes = fs::read(dir.join("timeline.sqlite3")).unwrap();
        let wal_bytes = fs::read(dir.join("timeline.sqlite3-wal")).unwrap();
        let shm_bytes =
            fs::read(dir.join("timeline.sqlite3-shm")).unwrap_or_else(|_| vec![0u8; 32768]);
        assert!(base_bytes.len() >= 4096);
        assert_eq!(
            (base_bytes[18], base_bytes[19]),
            (2, 2),
            "base DB must be WAL-marked (2, 2)"
        );
        assert!(wal_bytes.len() > 0);

        // Confirm detached base DB alone has 0 samples while base + WAL has 10 samples.
        let probe_root = Root::new();
        let probe_db = probe_root.0.join("base_only.sqlite3");
        fs::write(&probe_db, &base_bytes).unwrap();
        let base_only_count: i64 = rusqlite::Connection::open(&probe_db)
            .unwrap()
            .query_row("SELECT COUNT(*) FROM samples", [], |row| row.get(0))
            .unwrap();
        assert_eq!(
            base_only_count, 0,
            "detached base DB must hold 0 committed rows"
        );
        (base_bytes, wal_bytes, shm_bytes)
    };

    // Scenarios 1, 2, 3 (B-R2-01 P0):
    //   0: staged DB still present + old-wal + old-shm, live DB = 0 bytes
    //   1: staged DB already absent + old-wal + old-shm, live DB = 0 bytes
    //   2: ONLY old-wal in stage dir (no staged DB, no old-shm), live DB = 0 bytes
    for mode in 0..3 {
        let root = Root::new();
        let (base_bytes, wal_bytes, shm_bytes) = build_checkpointed_base_and_wal(&root.0);
        let stage = root.0.join(format!(
            ".history-reset-9999999{mode}-9999-4999-8999-999999999999"
        ));
        fs::create_dir_all(&stage).unwrap();
        if mode == 0 {
            fs::write(stage.join("timeline.sqlite3"), b"unswapped-staged-db").unwrap();
        }
        fs::rename(root.0.join("timeline.sqlite3-wal"), stage.join("old-wal")).unwrap();
        if mode != 2 {
            if root.0.join("timeline.sqlite3-shm").exists() {
                fs::rename(root.0.join("timeline.sqlite3-shm"), stage.join("old-shm")).unwrap();
            } else {
                fs::write(stage.join("old-shm"), &shm_bytes).unwrap();
            }
        } else {
            let _ = fs::remove_file(root.0.join("timeline.sqlite3-shm"));
        }

        // Truncate online timeline.sqlite3 to 0 bytes!
        fs::write(root.0.join("timeline.sqlite3"), b"").unwrap();
        assert_eq!(
            fs::metadata(root.0.join("timeline.sqlite3")).unwrap().len(),
            0
        );

        let mut r_fail = Recorder::new(&root.0, 1.0, cap).unwrap();
        assert!(
            r_fail.start().is_err(),
            "mode {mode}: 0-byte live timeline.sqlite3 must fail closed before touching parked WAL"
        );
        assert!(stage.exists(), "mode {mode}: stage dir must be preserved");
        assert_eq!(
            fs::read(stage.join("old-wal")).unwrap(),
            wal_bytes,
            "mode {mode}: parked old-wal bytes must remain 100% intact"
        );
        if mode == 0 {
            assert_eq!(
                fs::read(stage.join("timeline.sqlite3")).unwrap(),
                b"unswapped-staged-db",
                "mode 0: staged timeline.sqlite3 must remain intact"
            );
        }
        if mode != 2 {
            assert_eq!(
                fs::read(stage.join("old-shm")).unwrap(),
                shm_bytes,
                "mode {mode}: parked old-shm must remain intact"
            );
        }
        assert!(
            !root.0.join("timeline.sqlite3-wal").exists(),
            "mode {mode}: parked old-wal must not be destructively moved onto 0-byte live DB"
        );

        // Restore authentic checkpointed base timeline.sqlite3 and verify retry recovers all 10 samples!
        fs::write(root.0.join("timeline.sqlite3"), &base_bytes).unwrap();
        let mut r_ok = Recorder::new(&root.0, 1.0, cap).unwrap();
        r_ok.start().unwrap();
        let recovered: i64 = r_ok
            .storage
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM samples", [], |row| row.get(0))
            .unwrap();
        assert_eq!(
            recovered, 10,
            "mode {mode}: restoring valid base DB must recover all 10 committed WAL samples"
        );
        assert!(
            !stage.exists(),
            "mode {mode}: stage dir must be swept after clean recovery"
        );
        integrity(&r_ok);
        r_ok.close().unwrap();
    }

    // Scenario 4: Corrupt/truncated live DB and blank tableless DELETE-mode (1, 1) SQLite live DB
    // also fail closed without destroying old-wal, then recover all 10 rows when base DB is restored!
    {
        let root = Root::new();
        let (base_bytes, wal_bytes, _) = build_checkpointed_base_and_wal(&root.0);
        let stage = root
            .0
            .join(".history-compact-aaaaaaaa-1111-4111-8111-222222222222");
        fs::create_dir_all(&stage).unwrap();
        fs::rename(root.0.join("timeline.sqlite3-wal"), stage.join("old-wal")).unwrap();
        let _ = fs::remove_file(root.0.join("timeline.sqlite3-shm"));

        // 4a) Truncated / garbage bytes
        fs::write(root.0.join("timeline.sqlite3"), &base_bytes[..128]).unwrap();
        assert!(Recorder::new(&root.0, 1.0, cap).unwrap().start().is_err());
        assert_eq!(fs::read(stage.join("old-wal")).unwrap(), wal_bytes);

        // 4b) Valid 1-page DELETE-mode (1, 1) SQLite file that has NO samples table!
        let _ = fs::remove_file(root.0.join("timeline.sqlite3"));
        {
            let blank = rusqlite::Connection::open(root.0.join("timeline.sqlite3")).unwrap();
            blank
                .execute_batch("PRAGMA journal_mode=DELETE; VACUUM;")
                .unwrap();
        }
        assert!(Recorder::new(&root.0, 1.0, cap).unwrap().start().is_err());
        assert_eq!(fs::read(stage.join("old-wal")).unwrap(), wal_bytes);

        // Restore real base DB -> recovers all 10 samples!
        fs::write(root.0.join("timeline.sqlite3"), &base_bytes).unwrap();
        let mut r_ok = Recorder::new(&root.0, 1.0, cap).unwrap();
        r_ok.start().unwrap();
        let recovered: i64 = r_ok
            .storage
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM samples", [], |row| row.get(0))
            .unwrap();
        assert_eq!(recovered, 10);
        assert!(!stage.exists());
        integrity(&r_ok);
        r_ok.close().unwrap();
    }

    // Scenario 5 (Criterion 6): Genuine completed reset cutover where stage/timeline.sqlite3 was already
    // renamed onto live timeline.sqlite3 (DELETE-mode (1, 1) with empty samples schema), leaving retired
    // old-wal behind in .history-reset-<uuid> before stage cleanup: MUST NOT replay retired old-wal!
    {
        let root = Root::new();
        let (_, wal_bytes, shm_bytes) = build_checkpointed_base_and_wal(&root.0);
        let _ = fs::remove_file(root.0.join("timeline.sqlite3-wal"));
        let _ = fs::remove_file(root.0.join("timeline.sqlite3-shm"));
        let _ = fs::remove_file(root.0.join("timeline.sqlite3"));

        // Build an authentic post-reset DELETE-mode (1, 1) v2 database at timeline.sqlite3 (0 samples)
        {
            let reset_db = rusqlite::Connection::open(root.0.join("timeline.sqlite3")).unwrap();
            reset_db
                .execute_batch("PRAGMA page_size=4096; PRAGMA journal_mode=DELETE;")
                .unwrap();
            reset_db.execute_batch(include_str!("schema.sql")).unwrap();
            reset_db.execute_batch("PRAGMA user_version=2;").unwrap();
        }
        let stage = root
            .0
            .join(".history-reset-cccccccc-1111-4111-8111-333333333333");
        fs::create_dir_all(&stage).unwrap();
        fs::write(stage.join("old-wal"), &wal_bytes).unwrap();
        fs::write(stage.join("old-shm"), &shm_bytes).unwrap();

        let mut r_reset = Recorder::new(&root.0, 1.0, cap).unwrap();
        r_reset.start().unwrap();
        let post_reset_count: i64 = r_reset
            .storage
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM samples", [], |row| row.get(0))
            .unwrap();
        assert_eq!(
            post_reset_count, 0,
            "completed reset must retire old-wal instead of replaying pre-reset samples"
        );
        assert!(
            !stage.exists(),
            "completed reset stage directory must be swept"
        );
        integrity(&r_reset);
        r_reset.close().unwrap();
    }
}

#[test]
fn near_quota_delete_db_with_freelist_and_1_to_3_aged_rows_never_repeats_work_copy() {
    use std::ffi::CString;

    #[repr(C, align(8))]
    struct AlignedInotifyBuf([u8; 4096]);

    fn drain_compact_events(inotify_fd: libc::c_int) -> usize {
        let mut buf = AlignedInotifyBuf([0u8; 4096]);
        let mut stage_creations = 0usize;
        let hdr_size = std::mem::size_of::<libc::inotify_event>();
        loop {
            let n = unsafe { libc::read(inotify_fd, buf.0.as_mut_ptr().cast(), buf.0.len()) };
            if n == 0 {
                break;
            }
            if n < 0 {
                let err = std::io::Error::last_os_error();
                if err.kind() == std::io::ErrorKind::Interrupted {
                    continue;
                }
                if err.kind() == std::io::ErrorKind::WouldBlock {
                    break;
                }
                panic!("unexpected inotify read failure: {err}");
            }
            let n = n as usize;
            let mut offset = 0usize;
            while offset + hdr_size <= n {
                let ev = unsafe {
                    std::ptr::read_unaligned(
                        buf.0.as_ptr().add(offset) as *const libc::inotify_event
                    )
                };
                let name_len = ev.len as usize;
                let name_start = offset + hdr_size;
                if name_len > 0 && name_start + name_len <= n {
                    let raw = &buf.0[name_start..name_start + name_len];
                    let end = raw.iter().position(|&b| b == 0).unwrap_or(raw.len());
                    let name = String::from_utf8_lossy(&raw[..end]);
                    if name.starts_with(".history-compact-") {
                        stage_creations += 1;
                    }
                }
                offset = name_start + name_len;
            }
        }
        stage_creations
    }

    // Exercise ALL THREE genuine reclaimable-row datasets (1, 2, and 3 actually reclaimable aged rows)
    // under exact B-R1-02 parameters:
    //   DELETE + auto_vacuum=NONE, page_size=4096, 265 total pages (1,085,440 bytes), 13 freelist pages
    //   (252 live pages = 1,032,192 bytes), 4,144 total samples, max_bytes = 1,133,072
    //   (wal_budget = 1,064,896, 64 bytes below the 1,064,960 WAL promotion threshold).
    for expected_reclaimable in [1_usize, 2, 3] {
        let aged_rows = (expected_reclaimable + 2) as i64; // 3, 4, 5 rows in one 60s bucket -> 1, 2, 3 reclaimable
        let hot_rows = 4144_i64 - aged_rows;

        let root = Root::new();
        let db_path = root.0.join("timeline.sqlite3");
        {
            let db = rusqlite::Connection::open(&db_path).unwrap();
            db.execute_batch(
                "PRAGMA page_size=4096; PRAGMA auto_vacuum=NONE; PRAGMA journal_mode=DELETE;",
            )
            .unwrap();
            db.execute_batch(include_str!("schema.sql")).unwrap();
            db.execute_batch(
                "PRAGMA user_version=2;
                 INSERT INTO strings(id,value) VALUES (1,'battery'),(2,'Discharging');
                 CREATE TABLE _pad_shape(id INTEGER PRIMARY KEY, blob BLOB);",
            )
            .unwrap();

            // 1,760,000,100 % 60 == 0: offsets +0s..+40s all lie strictly inside bucket 29,333,335!
            let base = 1_760_000_100.0_f64;
            assert_eq!((base as i64) % 60, 0);
            db.execute_batch("BEGIN;").unwrap();
            for k in 0..aged_rows {
                let ts = base + (k as f64) * 10.0;
                db.execute(
                    "INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id)
                     VALUES(?1,?2,?3,?3,1,80.0,12.0,12.0,5.0,2.0,1.0,2.0,1,2)",
                    rusqlite::params![k + 1, ts, 10.0 + (k as f64) * 10.0],
                )
                .unwrap();
            }
            // Complete, valid 10-second intervals connecting every adjacent aged sample pair (1->2..->aged_rows)!
            db.execute(
                "INSERT INTO intervals(previous_id,sample_id,start,end,seconds,system_start_w,system_end_w)
                 SELECT id - 1, id, timestamp - 10.0, timestamp, 10.0, 12.0, 12.0
                 FROM samples WHERE id BETWEEN 2 AND ?1",
                [aged_rows],
            )
            .unwrap();

            let hot_base = base + 20.0 * 86_400.0;
            db.execute(
                "WITH RECURSIVE seq(k) AS (SELECT 0 UNION ALL SELECT k + 1 FROM seq WHERE k + 1 < ?1)
                 INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id)
                 SELECT ?2 + 1 + k, ?3 + k * 1.0, 50000.0 + k * 1.0, 50000.0 + k * 1.0, 2, 78.0, 14.0, 14.0, 6.0, 2.0, 1.0, 2.0, 1, 2 FROM seq",
                rusqlite::params![hot_rows, aged_rows, hot_base],
            )
            .unwrap();
            db.execute(
                "INSERT INTO intervals(previous_id,sample_id,start,end,seconds,system_start_w,system_end_w)
                 SELECT id - 1, id, timestamp - 1.0, timestamp, 1.0, 14.0, 14.0
                 FROM samples WHERE id BETWEEN ?1 AND 4144",
                [aged_rows + 2],
            )
            .unwrap();
            db.execute_batch("COMMIT; VACUUM;").unwrap();

            // Explicitly query and assert aged bucket count == 1 and aged interval links == aged_rows - 1!
            let aged_buckets: i64 = db
                .query_row(
                    "SELECT COUNT(DISTINCT CAST(timestamp / 60.0 AS INTEGER)) FROM samples WHERE id <= ?1",
                    [aged_rows],
                    |r| r.get(0),
                )
                .unwrap();
            let aged_links: i64 = db
                .query_row(
                    "SELECT COUNT(*) FROM intervals WHERE sample_id <= ?1",
                    [aged_rows],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(
                aged_buckets, 1,
                "all aged samples must reside in one 60-second bucket"
            );
            assert_eq!(
                aged_links,
                aged_rows - 1,
                "all adjacent aged samples must have valid intervals"
            );

            // Shape live pages to exact 252 pages, then grow to 265 pages and drop helper table to leave exact 13 freelist pages!
            loop {
                let pc: u32 = db.query_row("PRAGMA page_count", [], |r| r.get(0)).unwrap();
                let fc: u32 = db
                    .query_row("PRAGMA freelist_count", [], |r| r.get(0))
                    .unwrap();
                let live = pc - fc;
                assert!(live <= 252, "initial live pages {live} exceeded 252 target");
                if live == 252 {
                    break;
                }
                db.execute("INSERT INTO _pad_shape(blob) VALUES (zeroblob(3500))", [])
                    .unwrap();
            }
            db.execute_batch("CREATE TABLE _freelist_seed(blob BLOB);")
                .unwrap();
            loop {
                let pc: u32 = db.query_row("PRAGMA page_count", [], |r| r.get(0)).unwrap();
                if pc >= 265 {
                    break;
                }
                db.execute(
                    "INSERT INTO _freelist_seed(blob) VALUES (zeroblob(3500))",
                    [],
                )
                .unwrap();
            }
            db.execute_batch("DROP TABLE _freelist_seed;").unwrap();

            let pc: u64 = db
                .query_row("PRAGMA page_count", [], |r| r.get::<_, u32>(0))
                .unwrap() as u64;
            let fc: u64 = db
                .query_row("PRAGMA freelist_count", [], |r| r.get::<_, u32>(0))
                .unwrap() as u64;
            let total: i64 = db
                .query_row("SELECT COUNT(*) FROM samples", [], |r| r.get(0))
                .unwrap();
            assert_eq!(pc, 265);
            assert_eq!(fc, 13);
            assert_eq!(total, 4144);

            // Prove actual reclaimable row count BEFORE reopen by running production compact_tiered_history on an independent backup!
            let mut mem_copy = rusqlite::Connection::open_in_memory().unwrap();
            rusqlite::backup::Backup::new(&db, &mut mem_copy)
                .unwrap()
                .run_to_completion(1024, std::time::Duration::ZERO, None)
                .unwrap();
            let actual_removed = crate::storage::compact_tiered_history(&mem_copy).unwrap();
            assert_eq!(
                actual_removed, expected_reclaimable,
                "dataset must actually reclaim {expected_reclaimable} row(s) under production compaction"
            );
        }
        assert_eq!(fs::metadata(&db_path).unwrap().len(), 1_085_440);

        let inotify_fd = unsafe { libc::inotify_init1(libc::IN_NONBLOCK | libc::IN_CLOEXEC) };
        assert!(inotify_fd >= 0);
        let c_dir = CString::new(root.0.to_str().unwrap()).unwrap();
        let wd = unsafe {
            libc::inotify_add_watch(
                inotify_fd,
                c_dir.as_ptr(),
                libc::IN_CREATE | libc::IN_MOVED_TO,
            )
        };
        assert!(wd >= 0);
        let _ = drain_compact_events(inotify_fd);

        // 1) Near-quota DELETE (max_bytes = 1,133,072, 64 bytes below WAL promotion threshold):
        //    must stay DELETE mode and perform strictly 0 staged copy bytes and 0 stage dir creations across 3 opens!
        for attempt in 1..=3 {
            let mut s = crate::storage::Storage::new(&root.0, 1_133_072).unwrap();
            s.open().unwrap();
            let jm: String = s
                .connection()
                .unwrap()
                .query_row("PRAGMA journal_mode", [], |r| r.get(0))
                .unwrap();
            assert_eq!(jm.to_ascii_lowercase(), "delete");
            let stage_events = drain_compact_events(inotify_fd);
            assert_eq!(
                s.last_open_staged_copy_bytes, 0,
                "reclaimable={expected_reclaimable} near-quota DELETE reopen #{attempt} must perform 0 staged copy bytes"
            );
            assert_eq!(
                stage_events, 0,
                "reclaimable={expected_reclaimable} near-quota DELETE reopen #{attempt} must create 0 .history-compact-* dirs"
            );
            s.close();
        }

        // 2) Positive control (+4096 -> max_bytes = 1,137,168):
        //    open #1 MUST perform real staged copy (1,085,440 bytes), create 1 .history-compact-* dir detected by inotify,
        //    and promote to WAL; opens #2 and #3 MUST perform 0 staged copy bytes and 0 stage dir creations!
        for attempt in 1..=3 {
            let mut s = crate::storage::Storage::new(&root.0, 1_133_072 + 4096).unwrap();
            s.open().unwrap();
            let jm: String = s
                .connection()
                .unwrap()
                .query_row("PRAGMA journal_mode", [], |r| r.get(0))
                .unwrap();
            assert_eq!(jm.to_ascii_lowercase(), "wal");
            let stage_events = drain_compact_events(inotify_fd);
            if attempt == 1 {
                assert_eq!(
                    s.last_open_staged_copy_bytes, 1_085_440,
                    "reclaimable={expected_reclaimable} positive control open #1 must record full staged copy bytes"
                );
                assert_eq!(
                    stage_events, 1,
                    "reclaimable={expected_reclaimable} positive control open #1 must emit 1 inotify .history-compact-* creation"
                );
            } else {
                assert_eq!(
                    s.last_open_staged_copy_bytes, 0,
                    "reclaimable={expected_reclaimable} promoted WAL reopen #{attempt} must perform 0 staged copy bytes"
                );
                assert_eq!(
                    stage_events, 0,
                    "reclaimable={expected_reclaimable} promoted WAL reopen #{attempt} must create 0 .history-compact-* dirs"
                );
            }
            s.close();
        }

        unsafe {
            libc::close(inotify_fd);
        }
    }
}

#[test]
fn btree_corrupt_and_tableless_wal_live_db_preserve_parked_sidecars_across_repeated_restarts_and_recover_exact_samples()
 {
    let cap = 8 * 1024 * 1024_u64;

    let expected_row = |k: usize| -> (i64, f64, f64, f64, f64, f64) {
        let id = (k + 1) as i64;
        let ts = 1_760_000_000.0 + (k as f64) * 3.5;
        let pct = 90.0 - (k as f64) * 1.25;
        let bw = 11.0 + (k as f64) * 0.5;
        let sw = 14.5 + (k as f64) * 0.75;
        let aw = 7.25 + (k as f64) * 0.25;
        (id, ts, pct, bw, sw, aw)
    };

    let build_base_and_wal = |dir: &std::path::Path| -> (Vec<u8>, Vec<u8>, Vec<u8>) {
        {
            let mut r = Recorder::new(dir, 1.0, cap).unwrap();
            r.start().unwrap();
            r.close().unwrap();
        }
        {
            let db = rusqlite::Connection::open(dir.join("timeline.sqlite3")).unwrap();
            db.execute_batch(
                "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=0;",
            )
            .unwrap();
            db.execute_batch(
                "BEGIN IMMEDIATE;
                 INSERT OR IGNORE INTO strings(id,value) VALUES (1,'battery'),(2,'Discharging');
                 COMMIT;",
            )
            .unwrap();
            db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
                .unwrap();
            db.set_db_config(
                rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE,
                true,
            )
            .unwrap();
            db.execute_batch("BEGIN IMMEDIATE;").unwrap();
            for k in 0..10 {
                let (id, ts, pct, bw, sw, aw) = expected_row(k);
                db.execute(
                    "INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id)
                     VALUES(?1,?2,?3,?3,1,?4,?5,?6,?7,2.0,1.0,2.0,1,2)",
                    rusqlite::params![id, ts, 10.0 + (k as f64) * 3.5, pct, bw, sw, aw],
                )
                .unwrap();
            }
            db.execute_batch("COMMIT;").unwrap();
        }
        let base_bytes = fs::read(dir.join("timeline.sqlite3")).unwrap();
        let wal_bytes = fs::read(dir.join("timeline.sqlite3-wal")).unwrap();
        let shm_bytes =
            fs::read(dir.join("timeline.sqlite3-shm")).unwrap_or_else(|_| vec![0u8; 32768]);
        assert_eq!((base_bytes[18], base_bytes[19]), (2, 2));
        assert_eq!(
            base_bytes[100], 0x0d,
            "page 1 root B-tree must start as 0x0d leaf table"
        );
        assert!(wal_bytes.len() >= 8_000);
        (base_bytes, wal_bytes, shm_bytes)
    };

    let assert_all_10_recovered = |r: &Recorder| {
        let db = r.storage.connection().unwrap();
        let rows: Vec<(i64, f64, f64, f64, f64, f64)> = db
            .prepare(
                "SELECT id,timestamp,battery_percent,battery_w,system_w,apu_w FROM samples ORDER BY id",
            )
            .unwrap()
            .query_map([], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            })
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(rows.len(), 10);
        for (k, actual) in rows.iter().enumerate() {
            assert_eq!(
                *actual,
                expected_row(k),
                "sample #{k} field mismatch after WAL recovery"
            );
        }
        let reader = crate::storage::SampleReader::new(db).unwrap();
        let raw_rows = crate::util::query(db, "SELECT * FROM samples ORDER BY id", &[]).unwrap();
        assert_eq!(raw_rows.len(), 10);
        for (k, raw) in raw_rows.iter().enumerate() {
            let decoded = reader.decode(raw).unwrap();
            let (_, ts, pct, bw, sw, aw) = expected_row(k);
            assert_eq!(decoded["timestamp"].as_f64(), Some(ts));
            assert_eq!(decoded["battery_percent"].as_f64(), Some(pct));
            assert_eq!(decoded["battery_w"].as_f64(), Some(bw));
            assert_eq!(decoded["system_w"].as_f64(), Some(sw));
            assert_eq!(decoded["apu_w"].as_f64(), Some(aw));
            assert_eq!(decoded["supply"].as_str(), Some("battery"));
            assert_eq!(decoded["battery_state"].as_str(), Some("Discharging"));
        }
    };

    // Part A (B-R3-01 Counterexample A): Valid 100-byte SQLite header, offset 100 B-tree byte 0x0d -> 0x00
    // (plus secondary page 2 B-tree byte corruption!) across all 3 stage layouts and 3 consecutive restarts.
    for mode in 0..3 {
        let root = Root::new();
        let (base_bytes, wal_bytes, shm_bytes) = build_base_and_wal(&root.0);
        let stage = root.0.join(format!(
            ".history-reset-d100000{mode}-1111-4111-8111-111111111111"
        ));
        fs::create_dir_all(&stage).unwrap();
        if mode == 0 {
            fs::write(stage.join("timeline.sqlite3"), b"unswapped-staged-db").unwrap();
        }
        fs::rename(root.0.join("timeline.sqlite3-wal"), stage.join("old-wal")).unwrap();
        if mode != 2 {
            if root.0.join("timeline.sqlite3-shm").exists() {
                fs::rename(root.0.join("timeline.sqlite3-shm"), stage.join("old-shm")).unwrap();
            } else {
                fs::write(stage.join("old-shm"), &shm_bytes).unwrap();
            }
        } else {
            let _ = fs::remove_file(root.0.join("timeline.sqlite3-shm"));
        }

        let mut corrupt_page1 = base_bytes.clone();
        corrupt_page1[100] = 0x00;
        fs::write(root.0.join("timeline.sqlite3"), &corrupt_page1).unwrap();

        for restart in 1..=3 {
            let mut r_fail = Recorder::new(&root.0, 1.0, cap).unwrap();
            assert!(
                r_fail.start().is_err(),
                "mode {mode} restart #{restart}: offset-100 corrupt B-tree must fail closed"
            );
            assert_eq!(r_fail.status, "error");
            assert!(stage.exists());
            assert_eq!(fs::read(stage.join("old-wal")).unwrap(), wal_bytes);
            if mode == 0 {
                assert_eq!(
                    fs::read(stage.join("timeline.sqlite3")).unwrap(),
                    b"unswapped-staged-db"
                );
            }
            if mode != 2 {
                assert_eq!(fs::read(stage.join("old-shm")).unwrap(), shm_bytes);
            }
            assert!(!root.0.join("timeline.sqlite3-wal").exists());
        }

        // Also corrupt page 2 (offset 4096) while keeping page 1 (0..4096) 100% valid -> full integrity_check in sandbox must block!
        let mut corrupt_page2 = base_bytes.clone();
        corrupt_page2[4096] = 0xff;
        fs::write(root.0.join("timeline.sqlite3"), &corrupt_page2).unwrap();
        for restart in 1..=2 {
            let mut r_fail = Recorder::new(&root.0, 1.0, cap).unwrap();
            assert!(
                r_fail.start().is_err(),
                "mode {mode} page-2 corrupt restart #{restart}: sandbox integrity_check must fail closed"
            );
            assert_eq!(fs::read(stage.join("old-wal")).unwrap(), wal_bytes);
            assert!(!root.0.join("timeline.sqlite3-wal").exists());
        }

        // Restore valid base DB -> recovers all 10 committed samples with exact timestamps and fields!
        fs::write(root.0.join("timeline.sqlite3"), &base_bytes).unwrap();
        let mut r_ok = Recorder::new(&root.0, 1.0, cap).unwrap();
        r_ok.start().unwrap();
        assert_all_10_recovered(&r_ok);
        assert!(!stage.exists());
        integrity(&r_ok);
        r_ok.close().unwrap();
    }

    // Part B (B-R3-01 Counterexample B): Valid 4,096-byte tableless (2, 2) WAL-mode SQLite live DB
    // (both user_version=2 and user_version=0) across all 3 stage layouts and 3 consecutive restarts!
    for user_ver in [2_i32, 0_i32] {
        for mode in 0..3 {
            let root = Root::new();
            let (base_bytes, wal_bytes, shm_bytes) = build_base_and_wal(&root.0);
            let stage = root.0.join(format!(
                ".history-compact-d2{user_ver}0000{mode}-2222-4222-8222-222222222222"
            ));
            fs::create_dir_all(&stage).unwrap();
            if mode == 0 {
                fs::write(stage.join("timeline.sqlite3"), b"unswapped-staged-db").unwrap();
            }
            fs::rename(root.0.join("timeline.sqlite3-wal"), stage.join("old-wal")).unwrap();
            if mode != 2 {
                if root.0.join("timeline.sqlite3-shm").exists() {
                    fs::rename(root.0.join("timeline.sqlite3-shm"), stage.join("old-shm")).unwrap();
                } else {
                    fs::write(stage.join("old-shm"), &shm_bytes).unwrap();
                }
            } else {
                let _ = fs::remove_file(root.0.join("timeline.sqlite3-shm"));
            }

            // Replace timeline.sqlite3 with a genuine 4,096-byte blank WAL-mode (2, 2) SQLite database lacking samples!
            let _ = fs::remove_file(root.0.join("timeline.sqlite3"));
            {
                let blank = rusqlite::Connection::open(root.0.join("timeline.sqlite3")).unwrap();
                blank
                    .execute_batch(&format!(
                        "PRAGMA page_size=4096; PRAGMA journal_mode=WAL; PRAGMA user_version={user_ver};"
                    ))
                    .unwrap();
                blank
                    .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
                    .unwrap();
            }
            let _ = fs::remove_file(root.0.join("timeline.sqlite3-wal"));
            let _ = fs::remove_file(root.0.join("timeline.sqlite3-shm"));
            let blank_hdr = fs::read(root.0.join("timeline.sqlite3")).unwrap();
            assert_eq!(blank_hdr.len(), 4096);
            assert_eq!((blank_hdr[18], blank_hdr[19]), (2, 2));

            for restart in 1..=3 {
                let mut r_fail = Recorder::new(&root.0, 1.0, cap).unwrap();
                assert!(
                    r_fail.start().is_err(),
                    "uv={user_ver} mode={mode} restart #{restart}: tableless (2,2) live DB must never initialize blank schema"
                );
                assert_eq!(r_fail.status, "error");
                assert_eq!(fs::read(stage.join("old-wal")).unwrap(), wal_bytes);
                if mode == 0 {
                    assert_eq!(
                        fs::read(stage.join("timeline.sqlite3")).unwrap(),
                        b"unswapped-staged-db"
                    );
                }
                if mode != 2 {
                    assert_eq!(fs::read(stage.join("old-shm")).unwrap(), shm_bytes);
                }
                assert!(!root.0.join("timeline.sqlite3-wal").exists());
            }

            // Restore real base DB and confirm all 10 samples recover cleanly!
            fs::write(root.0.join("timeline.sqlite3"), &base_bytes).unwrap();
            let mut r_ok = Recorder::new(&root.0, 1.0, cap).unwrap();
            r_ok.start().unwrap();
            assert_all_10_recovered(&r_ok);
            assert!(!stage.exists());
            integrity(&r_ok);
            r_ok.close().unwrap();
        }
    }
}

#[test]
fn hot_rollback_journal_from_spilled_uncommitted_tx_is_protected_against_corrupt_or_tableless_db_and_rolls_back_all_500_rows()
 {
    let cap = 8 * 1024 * 1024_u64;
    let seed_root = Root::new();
    let seed_db_path = seed_root.0.join("timeline.sqlite3");

    let committed_row = |k: usize| -> (i64, f64, f64, f64, f64, f64) {
        let id = (k + 1) as i64;
        let ts = 1_755_000_000.0 + (k as f64);
        let pct = 20.0 + ((k % 75) as f64);
        let bw = 9.5 + ((k % 17) as f64) * 0.5;
        let sw = 12.25 + ((k % 23) as f64) * 0.5;
        let aw = 5.5 + ((k % 11) as f64) * 0.25;
        (id, ts, pct, bw, sw, aw)
    };

    // 1) Create a 500-row DELETE-mode (1, 1) history database with committed values.
    {
        let db = rusqlite::Connection::open(&seed_db_path).unwrap();
        db.execute_batch(
            "PRAGMA page_size=4096; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;",
        )
        .unwrap();
        db.execute_batch(include_str!("schema.sql")).unwrap();
        db.execute_batch(
            "PRAGMA user_version=2;
             BEGIN IMMEDIATE;
             INSERT INTO strings(id,value) VALUES (1,'battery'),(2,'Discharging');",
        )
        .unwrap();
        for k in 0..500 {
            let (id, ts, pct, bw, sw, aw) = committed_row(k);
            db.execute(
                "INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id)
                 VALUES(?1,?2,?3,?3,1,?4,?5,?6,?7,2.0,1.0,2.0,1,2)",
                rusqlite::params![id, ts, 100.0 + (k as f64), pct, bw, sw, aw],
            )
            .unwrap();
        }
        db.execute_batch("COMMIT;").unwrap();
    }

    // 2) Fork a child process that opens an uncommitted transaction with small page cache + cache_spill=ON,
    //    mutates all 500 rows to bogus uncommitted values (pct=1.0, bw=99.75, sw=88.25, aw=77.5),
    //    and exits abnormally via _exit(0) without committing!
    let pid = unsafe { libc::fork() };
    assert!(pid >= 0, "fork failed");
    if pid == 0 {
        let db = rusqlite::Connection::open(&seed_db_path).unwrap();
        db.execute_batch(
            "PRAGMA cache_size=2;
             PRAGMA cache_spill=ON;
             PRAGMA synchronous=FULL;
             BEGIN IMMEDIATE;
             UPDATE samples SET battery_percent=1.0, battery_w=99.75, system_w=88.25, apu_w=77.5;",
        )
        .unwrap();
        unsafe {
            libc::_exit(0);
        }
    }
    let mut status: i32 = 0;
    assert_eq!(unsafe { libc::waitpid(pid, &mut status, 0) }, pid);
    assert!(libc::WIFEXITED(status) && libc::WEXITSTATUS(status) == 0);

    let dirty_db_bytes = fs::read(&seed_db_path).unwrap();
    let hot_journal_bytes = fs::read(seed_root.0.join("timeline.sqlite3-journal")).unwrap();
    assert!(hot_journal_bytes.len() >= 4096);
    assert_eq!(
        &hot_journal_bytes[0..8],
        &[0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7],
        "must produce authentic SQLite hot rollback journal magic"
    );

    // 3) Prove that uncommitted modifications genuinely spilled onto timeline.sqlite3 on disk!
    {
        let inspect_root = Root::new();
        let raw_dirty_only = inspect_root.0.join("dirty_without_journal.sqlite3");
        fs::write(&raw_dirty_only, &dirty_db_bytes).unwrap();
        let ro = rusqlite::Connection::open(&raw_dirty_only).unwrap();
        let dirty_on_disk: i64 = ro
            .query_row(
                "SELECT COUNT(*) FROM samples WHERE battery_percent=1.0 AND battery_w=99.75 AND system_w=88.25",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(
            dirty_on_disk >= 200,
            "expected >=200 uncommitted rows spilled to main DB file on disk, got {dirty_on_disk}"
        );
    }

    let assert_all_500_rolled_back = |r: &Recorder| {
        let db = r.storage.connection().unwrap();
        let uncommitted_left: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM samples WHERE battery_percent=1.0 OR battery_w=99.75 OR system_w=88.25 OR apu_w=77.5",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            uncommitted_left, 0,
            "zero uncommitted rows may survive hot rollback journal recovery"
        );

        let rows: Vec<(i64, f64, f64, f64, f64, f64)> = db
            .prepare(
                "SELECT id,timestamp,battery_percent,battery_w,system_w,apu_w FROM samples ORDER BY id",
            )
            .unwrap()
            .query_map([], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            })
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(rows.len(), 500);
        for (k, actual) in rows.iter().enumerate() {
            assert_eq!(
                *actual,
                committed_row(k),
                "sample #{k} field value was not restored to exact committed state"
            );
        }
    };

    // 4) Normal recovery: dirty base DB + stage/timeline.sqlite3 + stage/old-journal -> rolls back all 500 rows!
    {
        let root = Root::new();
        fs::write(root.0.join("timeline.sqlite3"), &dirty_db_bytes).unwrap();
        let stage = root
            .0
            .join(".history-compact-e1000000-1111-4111-8111-111111111111");
        fs::create_dir_all(&stage).unwrap();
        fs::write(stage.join("timeline.sqlite3"), b"unswapped-staged-db").unwrap();
        fs::write(stage.join("old-journal"), &hot_journal_bytes).unwrap();

        let mut r = Recorder::new(&root.0, 1.0, cap).unwrap();
        r.start().unwrap();
        assert_all_500_rolled_back(&r);
        assert!(!stage.exists());
        integrity(&r);
        r.close().unwrap();
    }

    // 5) B-R3-02 Counterexample 1: Tableless DELETE-mode live DB (BOTH 1-page AND same-byte-length multi-page
    //    tableless DELETE DB!) + stage/timeline.sqlite3 + stage/old-journal across 3 consecutive restarts!
    for same_size_tableless in [false, true] {
        let root = Root::new();
        let stage = root.0.join(format!(
            ".history-reset-e200000{}-2222-4222-8222-222222222222",
            usize::from(same_size_tableless)
        ));
        fs::create_dir_all(&stage).unwrap();
        fs::write(stage.join("timeline.sqlite3"), b"unswapped-staged-db").unwrap();
        fs::write(stage.join("old-journal"), &hot_journal_bytes).unwrap();

        {
            let blank = rusqlite::Connection::open(root.0.join("timeline.sqlite3")).unwrap();
            blank
                .execute_batch("PRAGMA page_size=4096; PRAGMA journal_mode=DELETE;")
                .unwrap();
            if same_size_tableless {
                blank
                    .execute_batch(
                        "CREATE TABLE unrelated_filler(id INTEGER PRIMARY KEY, blob BLOB);",
                    )
                    .unwrap();
                while fs::metadata(root.0.join("timeline.sqlite3")).unwrap().len()
                    < dirty_db_bytes.len() as u64
                {
                    blank
                        .execute(
                            "INSERT INTO unrelated_filler(blob) VALUES(?1)",
                            [vec![0x5a_u8; 3000]],
                        )
                        .unwrap();
                }
            } else {
                blank.execute_batch("VACUUM;").unwrap();
            }
        }

        for restart in 1..=3 {
            let mut r_fail = Recorder::new(&root.0, 1.0, cap).unwrap();
            assert!(
                r_fail.start().is_err(),
                "same_size={same_size_tableless} restart #{restart}: tableless DELETE DB must never consume old-journal"
            );
            assert_eq!(r_fail.status, "error");
            assert_eq!(
                fs::read(stage.join("old-journal")).unwrap(),
                hot_journal_bytes
            );
            assert_eq!(
                fs::read(stage.join("timeline.sqlite3")).unwrap(),
                b"unswapped-staged-db"
            );
            assert!(!root.0.join("timeline.sqlite3-journal").exists());
        }

        // Restore real dirty base DB -> retry rolls back all spilled modifications so 0 uncommitted rows remain!
        fs::write(root.0.join("timeline.sqlite3"), &dirty_db_bytes).unwrap();
        let mut r_ok = Recorder::new(&root.0, 1.0, cap).unwrap();
        r_ok.start().unwrap();
        assert_all_500_rolled_back(&r_ok);
        assert!(!stage.exists());
        integrity(&r_ok);
        r_ok.close().unwrap();
    }

    // 6) B-R3-02 Counterexample 2: Valid 100-byte header with offset-100 B-tree byte corrupted (0x0d -> 0x00)
    //    AND 0-byte live DB across 3 consecutive restarts, followed by restoring dirty_db_bytes!
    for kind in ["offset100_corrupt", "zero_byte"] {
        let root = Root::new();
        let stage = root.0.join(format!(
            ".history-compact-e300000{}-3333-4333-8333-333333333333",
            usize::from(kind == "zero_byte")
        ));
        fs::create_dir_all(&stage).unwrap();
        fs::write(stage.join("timeline.sqlite3"), b"unswapped-staged-db").unwrap();
        fs::write(stage.join("old-journal"), &hot_journal_bytes).unwrap();

        if kind == "offset100_corrupt" {
            let mut corrupt = dirty_db_bytes.clone();
            corrupt[100] = 0x00;
            fs::write(root.0.join("timeline.sqlite3"), &corrupt).unwrap();
        } else {
            fs::write(root.0.join("timeline.sqlite3"), b"").unwrap();
        }

        for restart in 1..=3 {
            let mut r_fail = Recorder::new(&root.0, 1.0, cap).unwrap();
            assert!(
                r_fail.start().is_err(),
                "{kind} restart #{restart}: must fail closed without consuming old-journal"
            );
            assert_eq!(
                fs::read(stage.join("old-journal")).unwrap(),
                hot_journal_bytes
            );
            assert_eq!(
                fs::read(stage.join("timeline.sqlite3")).unwrap(),
                b"unswapped-staged-db"
            );
            assert!(!root.0.join("timeline.sqlite3-journal").exists());
        }

        fs::write(root.0.join("timeline.sqlite3"), &dirty_db_bytes).unwrap();
        let mut r_ok = Recorder::new(&root.0, 1.0, cap).unwrap();
        r_ok.start().unwrap();
        assert_all_500_rolled_back(&r_ok);
        assert!(!stage.exists());
        integrity(&r_ok);
        r_ok.close().unwrap();
    }

    // 7) Ambiguous hot journal without staged DB (both normal dirty DB and 0-byte DB) -> fails closed and preserves old-journal!
    for zero_live in [false, true] {
        let root = Root::new();
        if zero_live {
            fs::write(root.0.join("timeline.sqlite3"), b"").unwrap();
        } else {
            fs::write(root.0.join("timeline.sqlite3"), &dirty_db_bytes).unwrap();
        }
        let stage = root
            .0
            .join(".history-reset-e4000000-4444-4444-8444-444444444444");
        fs::create_dir_all(&stage).unwrap();
        fs::write(stage.join("old-journal"), &hot_journal_bytes).unwrap();

        for _ in 0..2 {
            let mut r_fail = Recorder::new(&root.0, 1.0, cap).unwrap();
            assert!(r_fail.start().is_err());
            assert_eq!(
                fs::read(stage.join("old-journal")).unwrap(),
                hot_journal_bytes
            );
        }
    }
}

#[test]
fn cutover_manifest_and_wal_ownership_prevent_cross_db_overwrite_and_post_clear_resurrection() {
    let cap = 8 * 1024 * 1024_u64;

    // Helper building an independent raw-SQLite 81,920-byte (2, 2) WAL database (application_id = 0).
    let build_raw_wal_db = |dir: &std::path::Path,
                            count: usize,
                            start_ts: f64,
                            sys_w: f64,
                            checkpoint_rows: bool| {
        let db_path = dir.join("timeline.sqlite3");
        let db = rusqlite::Connection::open(&db_path).unwrap();
        db.execute_batch(
                "PRAGMA page_size=4096; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=0;",
            )
            .unwrap();
        db.execute_batch(include_str!("schema.sql")).unwrap();
        db.execute_batch(
            "PRAGMA user_version=2;
                 BEGIN IMMEDIATE;
                 INSERT INTO strings(id,value) VALUES (1,'battery'),(2,'Discharging');
                 COMMIT;",
        )
        .unwrap();
        db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
            .unwrap();
        db.set_db_config(
            rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE,
            true,
        )
        .unwrap();
        db.execute_batch("BEGIN IMMEDIATE;").unwrap();
        for k in 0..count {
            let ts = start_ts + (k as f64);
            db.execute(
                    "INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id)
                     VALUES(?1,?2,?3,?3,1,75.0,?4,?4,5.0,2.0,1.0,2.0,1,2)",
                    rusqlite::params![(k + 1) as i64, ts, 10.0 + (k as f64), sys_w],
                )
                .unwrap();
        }
        db.execute_batch("COMMIT;").unwrap();
        if checkpoint_rows {
            db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
                .unwrap();
        }
    };

    // Part A (B-R3-03 Counterexample A): Same schema, same page size (4096), same file length (81,920 B),
    // both (2, 2) WAL mode, DIFFERENT committed sample datasets (4 rows @ 1711000000..03 vs 10 WAL rows @ 1760000000..09).
    let src_b = Root::new();
    build_raw_wal_db(&src_b.0, 10, 1_760_000_000.0, 21.5, false);
    let b_base_len = fs::metadata(src_b.0.join("timeline.sqlite3"))
        .unwrap()
        .len();
    let b_wal_bytes = fs::read(src_b.0.join("timeline.sqlite3-wal")).unwrap();
    let b_shm_bytes =
        fs::read(src_b.0.join("timeline.sqlite3-shm")).unwrap_or_else(|_| vec![0u8; 32768]);
    assert!(b_wal_bytes.len() > 0);

    for with_staged_and_shm in [true, false] {
        let root_a = Root::new();
        build_raw_wal_db(&root_a.0, 4, 1_711_000_000.0, 9.25, true);
        let _ = fs::remove_file(root_a.0.join("timeline.sqlite3-wal"));
        let _ = fs::remove_file(root_a.0.join("timeline.sqlite3-shm"));
        let a_base_bytes = fs::read(root_a.0.join("timeline.sqlite3")).unwrap();
        assert_eq!(
            a_base_bytes.len() as u64,
            b_base_len,
            "both DBs must have identical byte size"
        );
        assert_eq!((a_base_bytes[18], a_base_bytes[19]), (2, 2));

        let stage = root_a.0.join(format!(
            ".history-compact-f100000{}-1111-4111-8111-111111111111",
            usize::from(with_staged_and_shm)
        ));
        fs::create_dir_all(&stage).unwrap();
        if with_staged_and_shm {
            fs::write(stage.join("timeline.sqlite3"), b"unswapped-staged-db").unwrap();
            fs::write(stage.join("old-shm"), &b_shm_bytes).unwrap();
        }
        fs::write(stage.join("old-wal"), &b_wal_bytes).unwrap();

        for restart in 1..=2 {
            let mut r_fail = Recorder::new(&root_a.0, 1.0, cap).unwrap();
            assert!(
                r_fail.start().is_err(),
                "with_staged={with_staged_and_shm} restart #{restart}: foreign WAL must be rejected"
            );
            assert_eq!(r_fail.status, "error");
            assert_eq!(fs::read(stage.join("old-wal")).unwrap(), b_wal_bytes);
            assert_eq!(
                fs::read(root_a.0.join("timeline.sqlite3")).unwrap(),
                a_base_bytes,
                "live database bytes must remain 100% untouched"
            );
            assert!(!root_a.0.join("timeline.sqlite3-wal").exists());
        }

        // Verify directly via SQLite that live DB A still holds its exact 4 original samples!
        let ro = rusqlite::Connection::open(root_a.0.join("timeline.sqlite3")).unwrap();
        let (cnt, min_ts, max_ts): (i64, f64, f64) = ro
            .query_row(
                "SELECT COUNT(*), MIN(timestamp), MAX(timestamp) FROM samples",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(cnt, 4);
        assert_eq!(min_ts, 1_711_000_000.0);
        assert_eq!(max_ts, 1_711_000_003.0);
    }

    // Also test two Recorder-created WAL-only databases (0 base rows on disk, uncheckpointed WALs):
    // placing Recorder B's WAL into Recorder A's stage directory must fail closed!
    {
        let dir_a = Root::new();
        let mut ra = Recorder::new(&dir_a.0, 1.0, cap).unwrap();
        ra.start().unwrap();
        for k in 0..4 {
            ra.ingest(
                &sample_at(
                    1_711_000_000.0 + k as f64,
                    10.0 + k as f64,
                    10.0 + k as f64,
                    9.25,
                    "battery",
                    "Discharging",
                ),
                &[],
                &json!({}),
            )
            .unwrap();
        }
        ra.close().unwrap();

        let dir_b = Root::new();
        let mut rb = Recorder::new(&dir_b.0, 1.0, cap).unwrap();
        rb.start().unwrap();
        for k in 0..10 {
            rb.ingest(
                &sample_at(
                    1_760_000_000.0 + k as f64,
                    10.0 + k as f64,
                    10.0 + k as f64,
                    21.5,
                    "battery",
                    "Discharging",
                ),
                &[],
                &json!({}),
            )
            .unwrap();
        }
        rb.close().unwrap();
        let foreign_wal = fs::read(dir_b.0.join("timeline.sqlite3-wal")).unwrap();

        // Remove Dir A's live WAL and try substituting Dir B's WAL in a stage directory: must fail closed!
        let _ = fs::remove_file(dir_a.0.join("timeline.sqlite3-wal"));
        let _ = fs::remove_file(dir_a.0.join("timeline.sqlite3-shm"));
        let stage = dir_a
            .0
            .join(".history-reset-f1999999-1111-4111-8111-111111111111");
        fs::create_dir_all(&stage).unwrap();
        fs::write(stage.join("old-wal"), &foreign_wal).unwrap();

        let mut ra_reopen = Recorder::new(&dir_a.0, 1.0, cap).unwrap();
        assert!(ra_reopen.start().is_err());
        assert_eq!(fs::read(stage.join("old-wal")).unwrap(), foreign_wal);
    }

    // Part B (B-R3-03 Counterexample B): Real Engine::clear_storage(category="history", confirmed=true)
    // leaves post-reset DB in (2, 2) WAL mode; leftover pre-clear old-wal + old-shm MUST NEVER resurrect cleared rows!
    {
        let root = Root::new();
        let mut eng = crate::clear_parity_tests::engine(&root);
        for k in 0..10 {
            let snap = eng
                .call(
                    "fixture_ingest",
                    &json!({
                        "sample": sample_at(
                            1_760_000_000.0 + k as f64,
                            20.0 + k as f64,
                            20.0 + k as f64,
                            15.5,
                            "battery",
                            "Discharging"
                        ),
                        "games": [],
                        "estimates": {}
                    }),
                )
                .unwrap();
            assert_eq!(snap["status"], "recording");
        }
        let data_dir = root.0.join("data");
        let pre_clear_wal = fs::read(data_dir.join("timeline.sqlite3-wal")).unwrap();
        let pre_clear_shm =
            fs::read(data_dir.join("timeline.sqlite3-shm")).unwrap_or_else(|_| vec![0u8; 32768]);
        assert!(pre_clear_wal.len() > 0);

        eng.close().unwrap();
        // Reopen a fresh Engine instance before clear_storage (so startup WAL folding also runs before clear_storage!)
        let mut eng = crate::engine::Engine::new(crate::engine::Config {
            runtime: root.0.join("data"),
            settings: Some(root.0.join("settings")),
            sys_root: root.0.join("sys"),
            proc_root: root.0.join("proc"),
            steam_root: root.0.join("steam"),
            plugin_root: std::path::PathBuf::from("/app"),
            fan_directory: root.0.join("run/fan"),
            clock_file: Some(root.0.join("clock.json")),
            manual: true,
            max_bytes: MAX,
        })
        .unwrap();
        let clear_res = eng
            .clear_storage(
                &json!("history"),
                &json!(true),
                &json!(crate::util::uuid().unwrap()),
            )
            .unwrap();
        assert_eq!(clear_res["state"], "completed");
        eng.close().unwrap();

        // Confirm post-clear database on disk is (2, 2) WAL mode with 0 samples and 0-byte online WAL.
        let post_clear_hdr = fs::read(data_dir.join("timeline.sqlite3")).unwrap();
        assert_eq!((post_clear_hdr[18], post_clear_hdr[19]), (2, 2));
        assert_eq!(
            fs::metadata(data_dir.join("timeline.sqlite3-wal")).map_or(0, |m| m.len()),
            0
        );

        // B1) Simulate pre-clear old-wal and old-shm left behind in .history-reset-<uuid>:
        //     LockLedger proves old-wal was retired by the completed reset -> retires cleanly, 0 samples!
        let leftover_stage = data_dir.join(".history-reset-f2000000-2222-4222-8222-222222222222");
        fs::create_dir_all(&leftover_stage).unwrap();
        fs::write(leftover_stage.join("old-wal"), &pre_clear_wal).unwrap();
        fs::write(leftover_stage.join("old-shm"), &pre_clear_shm).unwrap();

        let mut eng2 = crate::engine::Engine::new(crate::engine::Config {
            runtime: root.0.join("data"),
            settings: Some(root.0.join("settings")),
            sys_root: root.0.join("sys"),
            proc_root: root.0.join("proc"),
            steam_root: root.0.join("steam"),
            plugin_root: std::path::PathBuf::from("/app"),
            fan_directory: root.0.join("run/fan"),
            clock_file: Some(root.0.join("clock.json")),
            manual: true,
            max_bytes: MAX,
        })
        .unwrap();
        let snap2 = eng2.call("get_snapshot", &json!({})).unwrap();
        assert_eq!(snap2["status"], "recording");
        assert!(snap2["error"].is_null());
        let count_after: i64 = eng2
            .recorder
            .storage
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM samples", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            count_after, 0,
            "completed clear_storage must NEVER resurrect cleared samples from leftover old-wal"
        );
        assert!(
            !leftover_stage.exists(),
            "retired reset stage must be swept"
        );
        eng2.close().unwrap();

        // B2) Even if timeline.lock is deleted AND an unmanifested stage dir holds pre_clear_wal (or foreign b_wal_bytes),
        //     post-reset APP_ID_TAG_CUTOVER database refuses unverified WAL replay and keeps 0 samples!
        let _ = fs::remove_file(data_dir.join("timeline.lock"));
        for (idx, candidate_wal) in [&pre_clear_wal, &b_wal_bytes].into_iter().enumerate() {
            let unverified_stage = data_dir.join(format!(
                ".history-reset-f300000{idx}-3333-4333-8333-333333333333"
            ));
            fs::create_dir_all(&unverified_stage).unwrap();
            fs::write(unverified_stage.join("old-wal"), candidate_wal).unwrap();
            fs::write(unverified_stage.join("old-shm"), &pre_clear_shm).unwrap();

            let mut r_guard = Recorder::new(&data_dir, 1.0, MAX).unwrap();
            assert!(
                r_guard.start().is_err(),
                "unmanifested WAL #{idx} without retirement receipt must fail closed on post-reset DB"
            );
            assert_eq!(
                fs::read(unverified_stage.join("old-wal")).unwrap(),
                *candidate_wal
            );
            let _ = fs::remove_dir_all(&unverified_stage);

            // Confirm post-clear DB STILL has 0 samples!
            let ro = rusqlite::Connection::open(data_dir.join("timeline.sqlite3")).unwrap();
            let remaining: i64 = ro
                .query_row("SELECT COUNT(*) FROM samples", [], |r| r.get(0))
                .unwrap();
            assert_eq!(remaining, 0);
        }
    }

    // Part C: Verify genuine CutoverManifest (cutover.json) recovery for both pre-swap crash
    // (including 0-byte/corrupt retry!) and post-swap crash (after live DB entered (2, 2) WAL mode)!
    {
        let root = Root::new();
        let mut s = Storage::new(&root.0, cap).unwrap();
        s.open().unwrap();
        {
            let db = s.connection().unwrap();
            db.execute_batch(
                "BEGIN IMMEDIATE;
                 INSERT OR IGNORE INTO strings(id,value) VALUES (1,'battery'),(2,'Discharging');",
            )
            .unwrap();
            for k in 0..10_i64 {
                db.execute(
                    "INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id)
                     VALUES(?1,?2,?3,?3,1,88.0,11.5,14.0,6.0,2.0,1.0,2.0,1,2)",
                    rusqlite::params![k + 1, 1_765_000_000.0 + (k as f64), 10.0 + (k as f64)],
                )
                .unwrap();
            }
            db.execute_batch("COMMIT;").unwrap();
        }
        s.close();

        let pre_db_bytes = fs::read(root.0.join("timeline.sqlite3")).unwrap();
        let pre_wal_bytes = fs::read(root.0.join("timeline.sqlite3-wal")).unwrap();
        let pre_shm_bytes =
            fs::read(root.0.join("timeline.sqlite3-shm")).unwrap_or_else(|_| vec![0u8; 32768]);

        // Perform a real reset faulted at reset_directory_sync (immediately after swap_with_sidecars succeeded),
        // capturing the post-reset database and reconstructing the authentic cutover.json stage state!
        let mut s_reset = Storage::new(&root.0, cap).unwrap();
        {
            let _f = fault("reset_directory_sync");
            assert!(s_reset.reset().is_err());
        }
        s_reset.close();
        // Now reopen once so the post-reset DB transitions to (2, 2) WAL mode, then test post-swap cutover.json retirement!
        {
            let mut s_wal = Storage::new(&root.0, cap).unwrap();
            s_wal.open().unwrap();
            s_wal.close();
        }
        let post_wal_db_bytes = fs::read(root.0.join("timeline.sqlite3")).unwrap();
        assert_eq!((post_wal_db_bytes[18], post_wal_db_bytes[19]), (2, 2));
        let post_meta = fs::symlink_metadata(root.0.join("timeline.sqlite3")).unwrap();
        let post_app_id = i32::from_be_bytes([
            post_wal_db_bytes[68],
            post_wal_db_bytes[69],
            post_wal_db_bytes[70],
            post_wal_db_bytes[71],
        ]);
        let pre_app_id = i32::from_be_bytes([
            pre_db_bytes[68],
            pre_db_bytes[69],
            pre_db_bytes[70],
            pre_db_bytes[71],
        ]);
        let sha_hex = |data: &[u8]| -> String {
            use sha2::{Digest, Sha256};
            Sha256::digest(data)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect()
        };

        let stage_name = ".history-reset-f4000000-4444-4444-8444-444444444444";
        let stage = root.0.join(stage_name);
        fs::create_dir_all(&stage).unwrap();
        let manifest_json = json!({
            "stage_name": stage_name,
            "pre_exists": true,
            "pre_ino": 1_u64,
            "pre_len": pre_db_bytes.len() as u64,
            "pre_app_id": pre_app_id,
            "pre_sha256": sha_hex(&pre_db_bytes),
            "post_ino": std::os::unix::fs::MetadataExt::ino(&post_meta),
            "post_len": post_wal_db_bytes.len() as u64,
            "post_app_id": post_app_id,
            "post_body_sha256": sha_hex(&post_wal_db_bytes[100..]),
            "old_wal_sha256": sha_hex(&pre_wal_bytes),
            "old_journal_sha256": null
        });
        fs::write(
            stage.join("cutover.json"),
            serde_json::to_vec(&manifest_json).unwrap(),
        )
        .unwrap();
        fs::write(stage.join("old-wal"), &pre_wal_bytes).unwrap();
        fs::write(stage.join("old-shm"), &pre_shm_bytes).unwrap();

        // C1) Post-swap live DB (already in (2, 2) WAL mode!) matches manifest.post_* -> retires old-wal, 0 samples!
        {
            let mut r_post = Recorder::new(&root.0, 1.0, cap).unwrap();
            r_post.start().unwrap();
            let cnt: i64 = r_post
                .storage
                .connection()
                .unwrap()
                .query_row("SELECT COUNT(*) FROM samples", [], |r| r.get(0))
                .unwrap();
            assert_eq!(cnt, 0);
            assert!(!stage.exists());
            r_post.close().unwrap();
        }

        // C2) Pre-swap crash state: restore pre_db_bytes after first testing corrupt pre_db rejection -> recovers all 10 samples!
        fs::create_dir_all(&stage).unwrap();
        fs::write(
            stage.join("cutover.json"),
            serde_json::to_vec(&manifest_json).unwrap(),
        )
        .unwrap();
        fs::write(stage.join("timeline.sqlite3"), &post_wal_db_bytes).unwrap();
        fs::write(stage.join("old-wal"), &pre_wal_bytes).unwrap();
        fs::write(stage.join("old-shm"), &pre_shm_bytes).unwrap();

        let mut corrupt_pre = pre_db_bytes.clone();
        corrupt_pre[100] = 0x00;
        fs::write(root.0.join("timeline.sqlite3"), &corrupt_pre).unwrap();
        let _ = fs::remove_file(root.0.join("timeline.sqlite3-wal"));
        let _ = fs::remove_file(root.0.join("timeline.sqlite3-shm"));

        assert!(Recorder::new(&root.0, 1.0, cap).unwrap().start().is_err());
        assert_eq!(fs::read(stage.join("old-wal")).unwrap(), pre_wal_bytes);

        fs::write(root.0.join("timeline.sqlite3"), &pre_db_bytes).unwrap();
        let mut r_pre = Recorder::new(&root.0, 1.0, cap).unwrap();
        r_pre.start().unwrap();
        let cnt_pre: i64 = r_pre
            .storage
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM samples", [], |r| r.get(0))
            .unwrap();
        assert_eq!(cnt_pre, 10);
        assert!(!stage.exists());
        integrity(&r_pre);
        r_pre.close().unwrap();
    }

    // Part D: Malformed cutover manifests, malformed parked WALs, and malformed parked rollback journals
    // all fail closed without touching live DB or consuming parked files.
    {
        let root = Root::new();
        build_raw_wal_db(&root.0, 2, 1_770_000_000.0, 10.0, true);
        let valid_wal = fs::read(src_b.0.join("timeline.sqlite3-wal")).unwrap();
        let _ = fs::remove_file(root.0.join("timeline.sqlite3-wal"));
        let _ = fs::remove_file(root.0.join("timeline.sqlite3-shm"));

        let stage = root
            .0
            .join(".history-compact-f5000000-5555-4555-8555-555555555555");
        fs::create_dir_all(&stage).unwrap();

        // D1) Corrupt cutover.json
        fs::write(stage.join("cutover.json"), b"{invalid-json").unwrap();
        fs::write(stage.join("old-wal"), &valid_wal).unwrap();
        assert!(Recorder::new(&root.0, 1.0, cap).unwrap().start().is_err());

        // D2) Valid JSON cutover.json with wrong stage_name, wrong wal sha, and unmatched DB identity
        for bad_manifest in [
            json!({
                "stage_name": ".history-compact-00000000-0000-4000-8000-000000000000",
                "pre_exists": true, "pre_ino": 999, "pre_len": 81920, "pre_app_id": 123,
                "pre_sha256": "a".repeat(64), "post_ino": 888, "post_len": 81920,
                "post_app_id": 456, "post_body_sha256": "b".repeat(64),
                "old_wal_sha256": "c".repeat(64), "old_journal_sha256": null
            }),
            json!({
                "stage_name": ".history-compact-f5000000-5555-4555-8555-555555555555",
                "pre_exists": true, "pre_ino": 999, "pre_len": 81920, "pre_app_id": 123,
                "pre_sha256": "a".repeat(64), "post_ino": 888, "post_len": 81920,
                "post_app_id": 456, "post_body_sha256": "b".repeat(64),
                "old_wal_sha256": "c".repeat(64), "old_journal_sha256": null
            }),
        ] {
            fs::write(
                stage.join("cutover.json"),
                serde_json::to_vec(&bad_manifest).unwrap(),
            )
            .unwrap();
            assert!(Recorder::new(&root.0, 1.0, cap).unwrap().start().is_err());
        }
        let _ = fs::remove_file(stage.join("cutover.json"));

        // D3) Truncated WAL, bad-magic WAL, bad-header-checksum WAL, and 0-commit-frame WAL
        let mut bad_magic_wal = valid_wal.clone();
        bad_magic_wal[0] = 0x00;
        let mut bad_hdr_ck_wal = valid_wal.clone();
        bad_hdr_ck_wal[24] ^= 0xff;
        let mut zero_commit_wal = valid_wal.clone();
        // Zero out db_size (bytes 4..8 of every 4120-byte frame) and keep valid header -> 0 committed frames!
        let mut off = 32;
        while off + 24 + 4096 <= zero_commit_wal.len() {
            zero_commit_wal[off + 4..off + 8].copy_from_slice(&0u32.to_be_bytes());
            off += 4120;
        }
        for malformed_wal in [
            vec![0u8; 64],
            bad_magic_wal,
            bad_hdr_ck_wal,
            zero_commit_wal,
        ] {
            fs::write(stage.join("old-wal"), &malformed_wal).unwrap();
            assert!(Recorder::new(&root.0, 1.0, cap).unwrap().start().is_err());
            assert_eq!(fs::read(stage.join("old-wal")).unwrap(), malformed_wal);
        }

        // D4) Parked non-empty old-journal next to WAL-mode live DB -> rejected!
        let _ = fs::remove_file(stage.join("old-wal"));
        fs::write(stage.join("timeline.sqlite3"), b"staged").unwrap();
        fs::write(stage.join("old-journal"), vec![0xd9; 1024]).unwrap();
        assert!(Recorder::new(&root.0, 1.0, cap).unwrap().start().is_err());

        // D5) Malformed parked old-journal next to DELETE-mode live DB (truncated, bad magic, bad geometry, bad checksum)
        let _ = fs::remove_file(root.0.join("timeline.sqlite3"));
        {
            let del_db = rusqlite::Connection::open(root.0.join("timeline.sqlite3")).unwrap();
            del_db
                .execute_batch("PRAGMA page_size=4096; PRAGMA journal_mode=DELETE;")
                .unwrap();
            del_db.execute_batch(include_str!("schema.sql")).unwrap();
            del_db.execute_batch("PRAGMA user_version=2;").unwrap();
        }
        let mut bad_ck_journal = vec![0u8; 512 + 4 + 4096 + 4];
        bad_ck_journal[0..8].copy_from_slice(&[0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7]);
        bad_ck_journal[8..12].copy_from_slice(&1_i32.to_be_bytes());
        bad_ck_journal[12..16].copy_from_slice(&0x1234_5678_u32.to_be_bytes());
        bad_ck_journal[16..20].copy_from_slice(&20_u32.to_be_bytes());
        bad_ck_journal[20..24].copy_from_slice(&512_u32.to_be_bytes());
        bad_ck_journal[24..28].copy_from_slice(&4096_u32.to_be_bytes());
        bad_ck_journal[512..516].copy_from_slice(&1_u32.to_be_bytes());
        bad_ck_journal[512 + 4 + 4096..512 + 4 + 4096 + 4]
            .copy_from_slice(&0xdead_beef_u32.to_be_bytes());

        for malformed_journal in [vec![0xd9; 128], vec![0x00; 1024], bad_ck_journal] {
            fs::write(stage.join("old-journal"), &malformed_journal).unwrap();
            assert!(Recorder::new(&root.0, 1.0, cap).unwrap().start().is_err());
            assert_eq!(
                fs::read(stage.join("old-journal")).unwrap(),
                malformed_journal
            );
        }
    }
}

#[test]
fn r5_wal_with_full_schema_is_rejected_on_tableless_or_unrelated_db_and_overlapping_id_deletion_wal_is_blocked()
 {
    let cap = 8 * 1024 * 1024_u64;

    let expected_row = |k: usize| -> (i64, f64, f64, f64, f64, f64) {
        let id = (k + 1) as i64;
        let ts = 1_760_000_001.0 + (k as f64);
        let pct = 88.5 - (k as f64) * 1.25;
        let bw = 11.25 + (k as f64) * 0.5;
        let sw = 15.0 + (k as f64) * 0.5;
        let aw = 6.5 + (k as f64) * 0.25;
        (id, ts, pct, bw, sw, aw)
    };

    // Build an authentic base DB + full-schema WAL (NO checkpoint before writing schema & 10 rows!)
    // so old-wal itself carries the complete CREATE TABLE DDL pages + 10 committed sample rows.
    let src_root = Root::new();
    {
        let db = rusqlite::Connection::open(src_root.0.join("timeline.sqlite3")).unwrap();
        db.set_db_config(
            rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE,
            true,
        )
        .unwrap();
        db.execute_batch(
            "PRAGMA page_size=4096; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=0;",
        )
        .unwrap();
        //Checkpoint empty WAL-enabled 1-page header once so base DB is (2,2) 4096B, OR also build initialized checkpointed base + schema-carrying WAL!
        db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
            .unwrap();
        db.execute_batch(include_str!("schema.sql")).unwrap();
        db.execute_batch(
            "PRAGMA user_version=2;
             BEGIN IMMEDIATE;
             INSERT INTO strings(id,value) VALUES (1,'battery'),(2,'Discharging');",
        )
        .unwrap();
        for k in 0..10 {
            let (id, ts, pct, bw, sw, aw) = expected_row(k);
            db.execute(
                "INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id)
                 VALUES(?1,?2,?3,?3,1,?4,?5,?6,?7,2.0,1.0,2.0,1,2)",
                rusqlite::params![id, ts, 20.0 + (k as f64), pct, bw, sw, aw],
            )
            .unwrap();
        }
        db.execute_batch("COMMIT;").unwrap();
    }
    let full_schema_wal_bytes = fs::read(src_root.0.join("timeline.sqlite3-wal")).unwrap();
    let full_schema_shm_bytes =
        fs::read(src_root.0.join("timeline.sqlite3-shm")).unwrap_or_else(|_| vec![0u8; 32768]);
    assert!(
        full_schema_wal_bytes.len() >= 80_000,
        "full-schema WAL must carry all DDL + sample pages, got {}",
        full_schema_wal_bytes.len()
    );

    // Also build a matching checkpointed empty-samples v2 base DB that replays cleanly with a matching 10-row WAL
    // AND build a matching checkpointed empty-samples v2 base DB from src_root after checkpointing schema!
    let matching_root = Root::new();
    let (matching_base_bytes, matching_wal_bytes, matching_shm_bytes) = {
        {
            let db = rusqlite::Connection::open(matching_root.0.join("timeline.sqlite3")).unwrap();
            db.set_db_config(
                rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE,
                true,
            )
            .unwrap();
            db.execute_batch(
                "PRAGMA page_size=4096; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=0;",
            )
            .unwrap();
            db.execute_batch(include_str!("schema.sql")).unwrap();
            db.execute_batch(
                "PRAGMA user_version=2;
                 INSERT INTO strings(id,value) VALUES (1,'battery'),(2,'Discharging');",
            )
            .unwrap();
            db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
                .unwrap();
            db.execute_batch("BEGIN IMMEDIATE;").unwrap();
            for k in 0..10 {
                let (id, ts, pct, bw, sw, aw) = expected_row(k);
                db.execute(
                    "INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id)
                     VALUES(?1,?2,?3,?3,1,?4,?5,?6,?7,2.0,1.0,2.0,1,2)",
                    rusqlite::params![id, ts, 20.0 + (k as f64), pct, bw, sw, aw],
                )
                .unwrap();
            }
            db.execute_batch("COMMIT;").unwrap();
        }
        (
            fs::read(matching_root.0.join("timeline.sqlite3")).unwrap(),
            fs::read(matching_root.0.join("timeline.sqlite3-wal")).unwrap(),
            fs::read(matching_root.0.join("timeline.sqlite3-shm"))
                .unwrap_or_else(|_| vec![0u8; 32768]),
        )
    };

    // 1) B-R4-01: Test BOTH tableless (user_version=0) AND unrelated-table-only (user_version=2 and user_version=0)
    //    WAL-mode live DBs against the full-schema WAL across 3 consecutive restarts!
    for variant in ["tableless_uv0", "unrelated_uv2", "unrelated_uv0"] {
        let root = Root::new();
        {
            let db = rusqlite::Connection::open(root.0.join("timeline.sqlite3")).unwrap();
            match variant {
                "tableless_uv0" => {
                    db.execute_batch(
                        "PRAGMA page_size=4096; PRAGMA journal_mode=WAL; PRAGMA user_version=0;",
                    )
                    .unwrap();
                }
                "unrelated_uv2" => {
                    db.execute_batch(
                        "PRAGMA page_size=4096; PRAGMA journal_mode=WAL; PRAGMA user_version=2;
                         CREATE TABLE unrelated_meta(id INTEGER PRIMARY KEY, note TEXT);
                         INSERT INTO unrelated_meta(note) VALUES ('not-power-timeline');",
                    )
                    .unwrap();
                }
                "unrelated_uv0" => {
                    db.execute_batch(
                        "PRAGMA page_size=4096; PRAGMA journal_mode=WAL; PRAGMA user_version=0;
                         CREATE TABLE other_app(k TEXT PRIMARY KEY, v BLOB);
                         INSERT INTO other_app VALUES ('k1', zeroblob(512));",
                    )
                    .unwrap();
                }
                _ => unreachable!(),
            }
            db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
                .unwrap();
        }
        let _ = fs::remove_file(root.0.join("timeline.sqlite3-wal"));
        let _ = fs::remove_file(root.0.join("timeline.sqlite3-shm"));
        let pre_live_bytes = fs::read(root.0.join("timeline.sqlite3")).unwrap();

        let stage = root
            .0
            .join(".history-compact-a5010000-1111-4111-8111-111111111111");
        fs::create_dir_all(&stage).unwrap();
        fs::write(stage.join("old-wal"), &full_schema_wal_bytes).unwrap();
        fs::write(stage.join("old-shm"), &full_schema_shm_bytes).unwrap();

        for restart in 1..=3 {
            let mut r_fail = Recorder::new(&root.0, 1.0, cap).unwrap();
            assert!(
                r_fail.start().is_err(),
                "{variant} restart #{restart}: full-schema WAL must be rejected when base DB lacks samples schema"
            );
            assert_eq!(r_fail.status, "error");
            assert!(stage.exists());
            assert_eq!(
                fs::read(stage.join("old-wal")).unwrap(),
                full_schema_wal_bytes
            );
            assert_eq!(
                fs::read(stage.join("old-shm")).unwrap(),
                full_schema_shm_bytes
            );
            assert_eq!(
                fs::read(root.0.join("timeline.sqlite3")).unwrap(),
                pre_live_bytes
            );
            assert!(!root.0.join("timeline.sqlite3-wal").exists());
        }

        // Restore valid matching base DB + matching WAL -> recovers all 10 samples field-for-field!
        fs::write(root.0.join("timeline.sqlite3"), &matching_base_bytes).unwrap();
        fs::write(stage.join("old-wal"), &matching_wal_bytes).unwrap();
        fs::write(stage.join("old-shm"), &matching_shm_bytes).unwrap();
        let mut r_ok = Recorder::new(&root.0, 1.0, cap).unwrap();
        r_ok.start().unwrap();
        let rows: Vec<(i64, f64, f64, f64, f64, f64)> = r_ok
            .storage
            .connection()
            .unwrap()
            .prepare(
                "SELECT id,timestamp,battery_percent,battery_w,system_w,apu_w FROM samples ORDER BY id",
            )
            .unwrap()
            .query_map([], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            })
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(rows.len(), 10);
        for (k, actual) in rows.iter().enumerate() {
            assert_eq!(*actual, expected_row(k));
        }
        assert!(!stage.exists());
        integrity(&r_ok);
        r_ok.close().unwrap();
    }

    // 2) B-R4-03: Live DB A has committed IDs 1..=4 (@ 1711000001..=1711000004).
    //    Foreign DB B starts with identical IDs 1..=4 checkpointed, then in WAL deletes IDs 1..=3,
    //    retains identical ID 4, and inserts IDs 5..=10 (@ 1760000005..=1760000010)!
    //    Placing B's WAL into A's unmanifested stage dir MUST fail closed across 3 restarts and keep A's IDs 1..=4 intact!
    let seed_four_rows = |db_path: &std::path::Path| {
        let db = rusqlite::Connection::open(db_path).unwrap();
        db.set_db_config(
            rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE,
            true,
        )
        .unwrap();
        db.execute_batch(
            "PRAGMA page_size=4096; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=0;",
        )
        .unwrap();
        db.execute_batch(include_str!("schema.sql")).unwrap();
        db.execute_batch(
            "PRAGMA user_version=2;
             BEGIN IMMEDIATE;
             INSERT INTO strings(id,value) VALUES (1,'battery'),(2,'Discharging');",
        )
        .unwrap();
        for id in 1..=4_i64 {
            db.execute(
                "INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id)
                 VALUES(?1,?2,?3,?3,1,64.0,10.5,12.0,5.0,2.0,1.0,2.0,1,2)",
                rusqlite::params![id, 1_711_000_000.0 + (id as f64), 10.0 + (id as f64)],
            )
            .unwrap();
        }
        db.execute_batch("COMMIT;").unwrap();
        db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
            .unwrap();
    };

    let root_b = Root::new();
    seed_four_rows(&root_b.0.join("timeline.sqlite3"));
    {
        let db_b = rusqlite::Connection::open(root_b.0.join("timeline.sqlite3")).unwrap();
        db_b.set_db_config(
            rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE,
            true,
        )
        .unwrap();
        db_b.execute_batch("PRAGMA wal_autocheckpoint=0; BEGIN IMMEDIATE; DELETE FROM samples WHERE id IN (1, 2, 3);")
            .unwrap();
        for id in 5..=10_i64 {
            db_b.execute(
                "INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id)
                 VALUES(?1,?2,?3,?3,1,79.0,18.0,20.0,8.0,3.0,1.0,3.0,1,2)",
                rusqlite::params![id, 1_760_000_000.0 + (id as f64), 500.0 + (id as f64)],
            )
            .unwrap();
        }
        db_b.execute_batch("COMMIT;").unwrap();
    }
    let b_deleting_wal = fs::read(root_b.0.join("timeline.sqlite3-wal")).unwrap();
    let b_deleting_shm =
        fs::read(root_b.0.join("timeline.sqlite3-shm")).unwrap_or_else(|_| vec![0u8; 32768]);
    assert!(!b_deleting_wal.is_empty());

    let root_a = Root::new();
    seed_four_rows(&root_a.0.join("timeline.sqlite3"));
    let _ = fs::remove_file(root_a.0.join("timeline.sqlite3-wal"));
    let _ = fs::remove_file(root_a.0.join("timeline.sqlite3-shm"));
    let a_original_bytes = fs::read(root_a.0.join("timeline.sqlite3")).unwrap();

    let stage_a = root_a
        .0
        .join(".history-compact-a5030000-3333-4333-8333-333333333333");
    fs::create_dir_all(&stage_a).unwrap();
    fs::write(stage_a.join("old-wal"), &b_deleting_wal).unwrap();
    fs::write(stage_a.join("old-shm"), &b_deleting_shm).unwrap();

    for restart in 1..=3 {
        let mut r_fail = Recorder::new(&root_a.0, 1.0, cap).unwrap();
        assert!(
            r_fail.start().is_err(),
            "restart #{restart}: WAL deleting committed IDs 1..=3 must be rejected"
        );
        assert_eq!(r_fail.status, "error");
        assert_eq!(fs::read(stage_a.join("old-wal")).unwrap(), b_deleting_wal);
        assert_eq!(
            fs::read(root_a.0.join("timeline.sqlite3")).unwrap(),
            a_original_bytes
        );
        assert!(!root_a.0.join("timeline.sqlite3-wal").exists());
    }

    let check_a = rusqlite::Connection::open(root_a.0.join("timeline.sqlite3")).unwrap();
    let retained_ids: Vec<(i64, f64, f64)> = check_a
        .prepare("SELECT id, timestamp, battery_percent FROM samples ORDER BY id")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(
        retained_ids,
        vec![
            (1, 1_711_000_001.0, 64.0),
            (2, 1_711_000_002.0, 64.0),
            (3, 1_711_000_003.0, 64.0),
            (4, 1_711_000_004.0, 64.0),
        ]
    );
}

#[test]
fn r5_hot_rollback_journal_with_page1_and_same_geometry_cross_db_is_rejected_and_production_cutover_manifest_recovers()
 {
    let cap = 8 * 1024 * 1024_u64;

    let seed_delete_500 = |db_path: &std::path::Path, pct: f64| {
        let db = rusqlite::Connection::open(db_path).unwrap();
        db.execute_batch(
            "PRAGMA page_size=4096; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;",
        )
        .unwrap();
        db.execute_batch(include_str!("schema.sql")).unwrap();
        db.execute_batch(
            "PRAGMA user_version=2;
             BEGIN IMMEDIATE;
             INSERT INTO strings(id,value) VALUES (1,'battery'),(2,'Discharging');",
        )
        .unwrap();
        for k in 0..500_i64 {
            db.execute(
                "INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id)
                 VALUES(?1,?2,?3,?3,1,?4,12.0,12.0,5.0,2.0,1.0,2.0,1,2)",
                rusqlite::params![k + 1, 1_755_000_000.0 + (k as f64), 100.0 + (k as f64), pct],
            )
            .unwrap();
        }
        db.execute_batch("COMMIT;").unwrap();
    };

    // 1) B-R4-02 Counterexample A: Generate a real hot rollback journal carrying Page 1 pre-image + all 27 pages
    //    from a 500-row (pct=75.0) database via uncommitted transaction + cache_spill + _exit(0),
    //    and verify a 27-page clean tableless / unrelated-table DELETE live DB rejects it across 3 restarts!
    let p1_src_root = Root::new();
    let p1_src_db = p1_src_root.0.join("timeline.sqlite3");
    seed_delete_500(&p1_src_db, 75.0);
    let pid_p1 = unsafe { libc::fork() };
    assert!(pid_p1 >= 0);
    if pid_p1 == 0 {
        let db = rusqlite::Connection::open(&p1_src_db).unwrap();
        db.execute_batch(
            "PRAGMA cache_size=1;
             PRAGMA cache_spill=ON;
             PRAGMA synchronous=FULL;
             BEGIN IMMEDIATE;
             DELETE FROM strings;
             DROP TABLE session_intervals;
             DROP TABLE intervals;
             DROP TABLE session_reasons;
             DROP TABLE sessions;
             DROP TABLE games;
             DROP TABLE samples;
             DROP TABLE error_set_entries;
             DROP TABLE error_sets;
             DROP TABLE strings;
             CREATE TABLE fill(b BLOB);",
        )
        .unwrap();
        for _ in 0..25 {
            db.execute("INSERT INTO fill VALUES (zeroblob(3500))", [])
                .unwrap();
        }
        unsafe {
            libc::_exit(0);
        }
    }
    let mut st_p1: i32 = 0;
    assert_eq!(unsafe { libc::waitpid(pid_p1, &mut st_p1, 0) }, pid_p1);
    assert!(libc::WIFEXITED(st_p1) && libc::WEXITSTATUS(st_p1) == 0);
    let dirty_p1_db_bytes = fs::read(&p1_src_db).unwrap();
    let hot_p1_journal_bytes = fs::read(p1_src_root.0.join("timeline.sqlite3-journal")).unwrap();
    assert!(hot_p1_journal_bytes.len() >= 25_000);

    // Build an exact same-page-count (27 pages) clean DELETE database that has NO samples table!
    let tableless_27_root = Root::new();
    {
        let db = rusqlite::Connection::open(tableless_27_root.0.join("timeline.sqlite3")).unwrap();
        db.execute_batch(
            "PRAGMA page_size=4096; PRAGMA journal_mode=DELETE;
             CREATE TABLE unrelated(id INTEGER PRIMARY KEY, b BLOB);",
        )
        .unwrap();
        for _ in 0..25 {
            db.execute("INSERT INTO unrelated(b) VALUES (zeroblob(3500))", [])
                .unwrap();
        }
    }
    let tableless_27_bytes = fs::read(tableless_27_root.0.join("timeline.sqlite3")).unwrap();
    assert_eq!(tableless_27_bytes.len(), dirty_p1_db_bytes.len());
    let stage_p1 = tableless_27_root
        .0
        .join(".history-compact-b5020001-1111-4111-8111-111111111111");
    fs::create_dir_all(&stage_p1).unwrap();
    fs::write(stage_p1.join("timeline.sqlite3"), b"unswapped-staged-db").unwrap();
    fs::write(stage_p1.join("old-journal"), &hot_p1_journal_bytes).unwrap();

    for restart in 1..=3 {
        let mut r_fail = Recorder::new(&tableless_27_root.0, 1.0, cap).unwrap();
        assert!(
            r_fail.start().is_err(),
            "restart #{restart}: tableless 27-page DELETE DB must reject page-1-carrying hot journal"
        );
        assert_eq!(
            fs::read(stage_p1.join("old-journal")).unwrap(),
            hot_p1_journal_bytes
        );
        assert_eq!(
            fs::read(tableless_27_root.0.join("timeline.sqlite3")).unwrap(),
            tableless_27_bytes
        );
    }

    // Put back the genuine dirty_p1_db_bytes -> rolls back all 500 rows @ 75.0!
    fs::write(
        tableless_27_root.0.join("timeline.sqlite3"),
        &dirty_p1_db_bytes,
    )
    .unwrap();
    let mut r_p1_ok = Recorder::new(&tableless_27_root.0, 1.0, cap).unwrap();
    r_p1_ok.start().unwrap();
    let (cnt_p1, min_p1, max_p1): (i64, f64, f64) = r_p1_ok
        .storage
        .connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*), MIN(battery_percent), MAX(battery_percent) FROM samples",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!((cnt_p1, min_p1, max_p1), (500, 75.0, 75.0));
    assert!(!stage_p1.exists());
    r_p1_ok.close().unwrap();

    // 2) B-R4-02 Cross-DB rejection & authenticated Power Timeline lineage rollback:
    //    Source DB B carries Storage-stamped non-zero application_id (DELETE mode) with 500 committed rows @ 75.0,
    //    and spills an uncommitted UPDATE (both 1-col and 4-col variants, including Page 1 pre-image!).
    //    Across 3 consecutive restarts on Live DB A (500 rows @ 46.0), A MUST reject B's journal, preserve all
    //    500 rows @ 46.0, and preserve old-journal untouched; restoring dirty B then rolls back all 500 rows @ 75.0!
    for update_sql in [
        "PRAGMA user_version=2; UPDATE samples SET battery_percent=1.0;",
        "PRAGMA user_version=2; UPDATE samples SET battery_percent=1.0, battery_w=99.75, system_w=88.25, apu_w=77.5;",
    ] {
        let src_b_root = Root::new();
        let src_b_db = src_b_root.0.join("timeline.sqlite3");
        seed_delete_500(&src_b_db, 75.0);
        {
            // Stamp real Power Timeline non-zero application_id via Storage::write under near-quota DELETE mode
            let mut sb = Storage::new(&src_b_root.0, 140 * 1024).unwrap();
            sb.open().unwrap();
            sb.write(|_| Ok(())).unwrap();
            sb.close();
        }
        let pid = unsafe { libc::fork() };
        assert!(pid >= 0);
        if pid == 0 {
            let db = rusqlite::Connection::open(&src_b_db).unwrap();
            db.execute_batch(&format!(
                "PRAGMA cache_size=2;
                 PRAGMA cache_spill=ON;
                 PRAGMA synchronous=FULL;
                 BEGIN IMMEDIATE;
                 {update_sql}"
            ))
            .unwrap();
            unsafe {
                libc::_exit(0);
            }
        }
        let mut st: i32 = 0;
        assert_eq!(unsafe { libc::waitpid(pid, &mut st, 0) }, pid);
        assert!(libc::WIFEXITED(st) && libc::WEXITSTATUS(st) == 0);

        let dirty_b_bytes = fs::read(&src_b_db).unwrap();
        let b_hot_journal = fs::read(src_b_root.0.join("timeline.sqlite3-journal")).unwrap();
        assert!(b_hot_journal.len() >= 16_000);

        let live_a_root = Root::new();
        let live_a_db = live_a_root.0.join("timeline.sqlite3");
        seed_delete_500(&live_a_db, 46.0);
        let a_clean_bytes = fs::read(&live_a_db).unwrap();

        let stage_ab = live_a_root
            .0
            .join(".history-compact-b5020002-2222-4222-8222-222222222222");
        fs::create_dir_all(&stage_ab).unwrap();
        fs::write(stage_ab.join("timeline.sqlite3"), b"unswapped-staged-db").unwrap();
        fs::write(stage_ab.join("old-journal"), &b_hot_journal).unwrap();

        for restart in 1..=3 {
            let mut r_fail = Recorder::new(&live_a_root.0, 1.0, cap).unwrap();
            assert!(
                r_fail.start().is_err(),
                "sql={update_sql} restart #{restart}: foreign 75.0 hot journal must be rejected on 46.0 live DB"
            );
            assert_eq!(
                fs::read(stage_ab.join("old-journal")).unwrap(),
                b_hot_journal
            );
            assert_eq!(fs::read(&live_a_db).unwrap(), a_clean_bytes);
        }
        let ro_a = rusqlite::Connection::open(&live_a_db).unwrap();
        let (cnt_a, min_a, max_a): (i64, f64, f64) = ro_a
            .query_row(
                "SELECT COUNT(*), MIN(battery_percent), MAX(battery_percent) FROM samples",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!((cnt_a, min_a, max_a), (500, 46.0, 46.0));
        drop(ro_a);

        // Now restore the genuine matching dirty_b_bytes -> recovers all 500 rows @ 75.0 with 0 uncommitted rows!
        fs::write(&live_a_db, &dirty_b_bytes).unwrap();
        let mut r_b_ok = Recorder::new(&live_a_root.0, 1.0, cap).unwrap();
        r_b_ok.start().unwrap();
        let db_b_ok = r_b_ok.storage.connection().unwrap();
        let (cnt_b, min_b, max_b, uncommitted_b): (i64, f64, f64, i64) = db_b_ok
            .query_row(
                "SELECT COUNT(*), MIN(battery_percent), MAX(battery_percent),
                        SUM(CASE WHEN battery_percent=1.0 OR battery_w=99.75 THEN 1 ELSE 0 END)
                 FROM samples",
                [],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get::<_, Option<i64>>(3)?.unwrap_or(0),
                    ))
                },
            )
            .unwrap();
        assert_eq!((cnt_b, min_b, max_b, uncommitted_b), (500, 75.0, 75.0, 0));
        assert!(!stage_ab.exists());
        integrity(&r_b_ok);
        r_b_ok.close().unwrap();
    }

    // 3) B-R4-04: Production-generated CutoverManifest (cutover.json) captured at real swap_with_sidecars
    //    fault checkpoints (reset_replace_after_park BEFORE staged DB rename, and reset_replace_post_swap AFTER
    //    staged DB rename) — zero hand-crafted JSON!
    {
        // 3a) Pre-cutover crash right after swap_with_sidecars wrote production cutover.json and parked old-wal/old-shm!
        let root_pre = Root::new();
        let mut r = Recorder::new(&root_pre.0, 1.0, cap).unwrap();
        r.start().unwrap();
        for k in 0..10 {
            r.ingest(
                &sample_at(
                    1_768_000_000.0 + k as f64,
                    10.0 + k as f64,
                    10.0 + k as f64,
                    13.5,
                    "battery",
                    "Discharging",
                ),
                &[],
                &json!({}),
            )
            .unwrap();
        }
        r.close().unwrap();
        let authentic_pre_db = fs::read(root_pre.0.join("timeline.sqlite3")).unwrap();

        let mut s_pre = Storage::new(&root_pre.0, cap).unwrap();
        {
            let _f = fault("reset_replace_after_park");
            assert!(s_pre.reset().is_err());
        }
        s_pre.close();

        // Find the authentic production-created .history-reset-<uuid> stage directory and inspect cutover.json!
        let pre_stages: Vec<_> = fs::read_dir(&root_pre.0)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with(".history-reset-"))
            })
            .collect();
        assert_eq!(
            pre_stages.len(),
            1,
            "production reset_replace_after_park must leave 1 stage dir"
        );
        let prod_pre_stage = &pre_stages[0];
        let prod_pre_manifest: Value =
            serde_json::from_slice(&fs::read(prod_pre_stage.join("cutover.json")).unwrap())
                .unwrap();
        assert_eq!(prod_pre_manifest["pre_exists"], json!(true));
        assert!(prod_pre_manifest["pre_ino"].as_u64().unwrap() > 1);
        assert!(prod_pre_stage.join("old-wal").exists());
        assert!(prod_pre_stage.join("timeline.sqlite3").exists());

        // Corrupt live DB first to verify retry protection under production cutover.json, then restore authentic_pre_db!
        fs::write(root_pre.0.join("timeline.sqlite3"), b"").unwrap();
        assert!(
            Recorder::new(&root_pre.0, 1.0, cap)
                .unwrap()
                .start()
                .is_err()
        );
        assert!(prod_pre_stage.join("old-wal").exists());
        assert!(prod_pre_stage.join("cutover.json").exists());

        fs::write(root_pre.0.join("timeline.sqlite3"), &authentic_pre_db).unwrap();
        let mut r_pre_recover = Recorder::new(&root_pre.0, 1.0, cap).unwrap();
        r_pre_recover.start().unwrap();
        let recovered_pre: i64 = r_pre_recover
            .storage
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM samples", [], |row| row.get(0))
            .unwrap();
        assert_eq!(
            recovered_pre, 10,
            "pre-cutover production cutover.json must recover all 10 rows"
        );
        assert!(!prod_pre_stage.exists());
        integrity(&r_pre_recover);
        r_pre_recover.close().unwrap();

        // 3b) Post-cutover crash right after staged DB was swapped into place (reset_replace_post_swap),
        //     leaving authentic production cutover.json + parked old-wal/old-shm beside the new post-reset DB!
        let root_post = Root::new();
        let mut r2 = Recorder::new(&root_post.0, 1.0, cap).unwrap();
        r2.start().unwrap();
        for k in 0..10 {
            r2.ingest(
                &sample_at(
                    1_769_000_000.0 + k as f64,
                    10.0 + k as f64,
                    10.0 + k as f64,
                    14.0,
                    "battery",
                    "Discharging",
                ),
                &[],
                &json!({}),
            )
            .unwrap();
        }
        r2.close().unwrap();

        let mut s_post = Storage::new(&root_post.0, cap).unwrap();
        {
            let _f = fault("reset_replace_post_swap");
            assert!(s_post.reset().is_err());
        }
        s_post.close();

        let post_stages: Vec<_> = fs::read_dir(&root_post.0)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with(".history-reset-"))
            })
            .collect();
        assert_eq!(
            post_stages.len(),
            1,
            "production reset_replace_post_swap must leave 1 stage dir"
        );
        let prod_post_stage = &post_stages[0];
        assert!(prod_post_stage.join("cutover.json").exists());
        assert!(prod_post_stage.join("old-wal").exists());
        assert!(!prod_post_stage.join("timeline.sqlite3").exists());

        let mut r_post_recover = Recorder::new(&root_post.0, 1.0, cap).unwrap();
        r_post_recover.start().unwrap();
        let post_count: i64 = r_post_recover
            .storage
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM samples", [], |row| row.get(0))
            .unwrap();
        assert_eq!(
            post_count, 0,
            "post-cutover production cutover.json must retire old-wal and keep 0 rows"
        );
        assert!(!prod_post_stage.exists());
        integrity(&r_post_recover);
        r_post_recover.close().unwrap();
    }
}

#[test]
fn r7_hot_rollback_journal_three_state_lineage_proof_counterexamples_abc_and_heterogeneous_tail() {
    use sha2::{Digest, Sha256};

    let cap = 8 * 1024 * 1024_u64;
    let delete_quota_cap = 140 * 1024_u64;

    let sha256_bytes = |bytes: &[u8]| -> String {
        let digest = Sha256::digest(bytes);
        digest.iter().map(|b| format!("{b:02x}")).collect()
    };

    let seed_custom_500 =
        |db_path: &std::path::Path, mut row_fn: Box<dyn FnMut(i64) -> (f64, f64)>| {
            let db = rusqlite::Connection::open(db_path).unwrap();
            db.execute_batch(
                "PRAGMA page_size=4096; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;",
            )
            .unwrap();
            db.execute_batch(include_str!("schema.sql")).unwrap();
            db.execute_batch(
                "PRAGMA user_version=2;
                 BEGIN IMMEDIATE;
                 INSERT INTO strings(id,value) VALUES (1,'battery'),(2,'Discharging');",
            )
            .unwrap();
            for k in 0..500_i64 {
                let (pct, bw) = row_fn(k + 1);
                db.execute(
                    "INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id)
                     VALUES(?1,?2,?3,?3,1,?4,?5,12.0,5.0,2.0,1.0,2.0,1,2)",
                    rusqlite::params![k + 1, 1_755_000_000.0 + (k as f64), 100.0 + (k as f64), pct, bw],
                )
                .unwrap();
            }
            db.execute_batch("COMMIT;").unwrap();
        };

    let spill_equal_width_to_46 = |db_path: &std::path::Path, with_page1: bool| {
        let pid = unsafe { libc::fork() };
        assert!(pid >= 0);
        if pid == 0 {
            let db = rusqlite::Connection::open(db_path).unwrap();
            let p1_sql = if with_page1 {
                "PRAGMA user_version=2;"
            } else {
                ""
            };
            db.execute_batch(&format!(
                "PRAGMA cache_size=2;
                 PRAGMA cache_spill=ON;
                 PRAGMA synchronous=FULL;
                 BEGIN IMMEDIATE;
                 {p1_sql}
                 UPDATE samples SET battery_percent=46.0;"
            ))
            .unwrap();
            unsafe {
                libc::_exit(0);
            }
        }
        let mut st: i32 = 0;
        assert_eq!(unsafe { libc::waitpid(pid, &mut st, 0) }, pid);
        assert!(libc::WIFEXITED(st) && libc::WEXITSTATUS(st) == 0);
    };

    // =========================================================================
    // Part 1: Storage::open keeps imported v2 (app_id == 0) DB byte-identical,
    //         while first Storage::write stamps persistent non-zero application_id!
    // =========================================================================
    {
        let import_root = Root::new();
        let import_db = import_root.0.join("timeline.sqlite3");
        seed_custom_500(&import_db, Box::new(|_| (75.0, 12.0)));
        let raw_before_open = fs::read(&import_db).unwrap();
        assert_eq!(
            i32::from_be_bytes(raw_before_open[68..72].try_into().unwrap()),
            0
        );

        let mut s = Storage::new(&import_root.0, delete_quota_cap).unwrap();
        s.open().unwrap();
        // Zero writes on clean DELETE-mode open when no compaction/promotion runs!
        assert_eq!(fs::read(&import_db).unwrap(), raw_before_open);
        // First real Storage::write stamps persistent non-zero application_id!
        s.write(|_| Ok(())).unwrap();
        let stamped_app_id: i32 = s
            .connection()
            .unwrap()
            .query_row("PRAGMA application_id", [], |r| r.get(0))
            .unwrap();
        assert_ne!(stamped_app_id, 0);
        assert_eq!(stamped_app_id & 0x6000_0000, 0x2000_0000);
        s.close();
        let raw_after_write = fs::read(&import_db).unwrap();
        assert_eq!(
            i32::from_be_bytes(raw_after_write[68..72].try_into().unwrap()),
            stamped_app_id
        );
    }

    // =========================================================================
    // Part 2: SQLite 3.42.0 110,592-byte Bit-for-Bit Identity Proof (app_id == 0)
    //         & Strict Unauthenticated Fail-Closed Protection (including R6 Counterexample C)!
    // =========================================================================
    {
        // A_committed (app_id == 0): IDs 1..=401 committed @ 46.0, IDs 402..=500 committed @ 74.0
        let a_comm_root = Root::new();
        let a_comm_db = a_comm_root.0.join("timeline.sqlite3");
        seed_custom_500(
            &a_comm_db,
            Box::new(|id| (if id <= 401 { 46.0 } else { 74.0 }, 12.0)),
        );
        let a_committed_bytes = fs::read(&a_comm_db).unwrap();

        // B_raw (app_id == 0): IDs 1..=401 committed @ 75.0, IDs 402..=500 committed @ 74.0,
        // then uncommitted transaction spills UPDATE battery_percent=46.0 onto pages {1, 21, 22, 23, 24}!
        let b_raw_root = Root::new();
        let b_raw_db = b_raw_root.0.join("timeline.sqlite3");
        seed_custom_500(
            &b_raw_db,
            Box::new(|id| (if id <= 401 { 75.0 } else { 74.0 }, 12.0)),
        );
        spill_equal_width_to_46(&b_raw_db, true);
        let b_dirty_raw_bytes = fs::read(&b_raw_db).unwrap();
        let b_raw_journal = fs::read(b_raw_root.0.join("timeline.sqlite3-journal")).unwrap();

        // Mathematical Theorem verification: all 110,592 bytes of A_committed and B_dirty_raw are 100% identical!
        assert_eq!(a_committed_bytes.len(), 110_592);
        assert_eq!(b_dirty_raw_bytes.len(), 110_592);
        assert_eq!(b_raw_journal.len(), 29_192);
        assert_eq!(
            a_committed_bytes, b_dirty_raw_bytes,
            "SQLite 3.42.0 committed A(401x46+99x74) and uncommitted-spilled B_dirty(401x(75->46)+99x74) are bit-for-bit identical"
        );
        assert_eq!(
            sha256_bytes(&a_committed_bytes),
            sha256_bytes(&b_dirty_raw_bytes)
        );

        // 2a) Without cutover.json and with app_id == 0, A_committed MUST fail closed across 3 restarts!
        let stage_ac = a_comm_root
            .0
            .join(".history-compact-b7020001-1111-4111-8111-111111111111");
        fs::create_dir_all(&stage_ac).unwrap();
        fs::write(stage_ac.join("timeline.sqlite3"), b"unswapped-staged-db").unwrap();
        fs::write(stage_ac.join("old-journal"), &b_raw_journal).unwrap();
        for restart in 1..=3 {
            let mut r_fail = Recorder::new(&a_comm_root.0, 1.0, cap).unwrap();
            assert!(
                r_fail.start().is_err(),
                "unauthenticated app_id==0 A_committed restart #{restart} must fail closed"
            );
            assert_eq!(r_fail.status, "error");
            assert_eq!(fs::read(&a_comm_db).unwrap(), a_committed_bytes);
            assert_eq!(
                fs::read(stage_ac.join("old-journal")).unwrap(),
                b_raw_journal
            );
        }

        // 2b) R6 Counterexample C (app_id == 0): A_c has 401x47.0 + 98x74.0 + 1x75.0 (id=500 @ 75.0),
        //     paired with 500x75.0->46.0 raw hot journal -> MUST fail closed across 3 restarts with 0 overwrites!
        let b500_raw_root = Root::new();
        let b500_raw_db = b500_raw_root.0.join("timeline.sqlite3");
        seed_custom_500(&b500_raw_db, Box::new(|_| (75.0, 12.0)));
        spill_equal_width_to_46(&b500_raw_db, true);
        let b500_raw_journal = fs::read(b500_raw_root.0.join("timeline.sqlite3-journal")).unwrap();
        assert_eq!(b500_raw_journal.len(), 29_192);

        let ac_root = Root::new();
        let ac_db = ac_root.0.join("timeline.sqlite3");
        seed_custom_500(
            &ac_db,
            Box::new(|id| {
                let pct = if id <= 401 {
                    47.0
                } else if id <= 499 {
                    74.0
                } else {
                    75.0
                };
                (pct, 12.0)
            }),
        );
        let ac_clean_bytes = fs::read(&ac_db).unwrap();
        let stage_c = ac_root
            .0
            .join(".history-compact-b7020002-2222-4222-8222-222222222222");
        fs::create_dir_all(&stage_c).unwrap();
        fs::write(stage_c.join("timeline.sqlite3"), b"unswapped-staged-db").unwrap();
        fs::write(stage_c.join("old-journal"), &b500_raw_journal).unwrap();
        for restart in 1..=3 {
            let mut r_fail = Recorder::new(&ac_root.0, 1.0, cap).unwrap();
            assert!(
                r_fail.start().is_err(),
                "R6 Counterexample C (app_id==0) restart #{restart} must fail closed without overwriting 401x47.0"
            );
            assert_eq!(r_fail.status, "error");
            assert_eq!(fs::read(&ac_db).unwrap(), ac_clean_bytes);
            assert_eq!(
                fs::read(stage_c.join("old-journal")).unwrap(),
                b500_raw_journal
            );
        }

        // 2c) Authenticated via cutover.json (the real production swap_with_sidecars path):
        //     Foreign A_c (401x47 + 98x74 + 1x75) fails pre_sha256 check, while genuine B_dirty_raw
        //     (401x(75->46) + 99x74) matches pre_sha256 + old_journal_sha256 and rolls back 100% to 401x75 + 99x74!
        let manifest_stage_name = ".history-compact-b7020003-3333-4333-8333-333333333333";
        let manifest_root = Root::new();
        let manifest_live = manifest_root.0.join("timeline.sqlite3");
        let manifest_stage = manifest_root.0.join(manifest_stage_name);
        fs::create_dir_all(&manifest_stage).unwrap();
        fs::write(&manifest_live, &ac_clean_bytes).unwrap();
        fs::write(
            manifest_stage.join("timeline.sqlite3"),
            b"unswapped-staged-db",
        )
        .unwrap();
        fs::write(manifest_stage.join("old-journal"), &b_raw_journal).unwrap();
        let manifest_json = json!({
            "stage_name": manifest_stage_name,
            "pre_exists": true,
            "pre_ino": 1_u64,
            "pre_len": b_dirty_raw_bytes.len() as u64,
            "pre_app_id": 0_i32,
            "pre_sha256": sha256_bytes(&b_dirty_raw_bytes),
            "post_ino": 2_u64,
            "post_len": 4096_u64,
            "post_app_id": 0x4000_0123_i32,
            "post_body_sha256": "f".repeat(64),
            "old_wal_sha256": Value::Null,
            "old_journal_sha256": sha256_bytes(&b_raw_journal),
        });
        fs::write(
            manifest_stage.join("cutover.json"),
            serde_json::to_vec(&manifest_json).unwrap(),
        )
        .unwrap();

        // Foreign DB fails pre_sha256 check!
        let mut r_m_fail = Recorder::new(&manifest_root.0, 1.0, cap).unwrap();
        assert!(r_m_fail.start().is_err());
        assert_eq!(fs::read(&manifest_live).unwrap(), ac_clean_bytes);
        assert_eq!(
            fs::read(manifest_stage.join("old-journal")).unwrap(),
            b_raw_journal
        );

        // Matching B_dirty_raw passes cutover.json authentication and rolls back to 401x75.0 + 99x74.0!
        fs::write(&manifest_live, &b_dirty_raw_bytes).unwrap();
        let mut r_m_ok = Recorder::new(&manifest_root.0, 1.0, cap).unwrap();
        r_m_ok.start().unwrap();
        let (cnt_75, cnt_74, cnt_46): (i64, i64, i64) = r_m_ok
            .storage
            .connection()
            .unwrap()
            .query_row(
                "SELECT SUM(CASE WHEN battery_percent=75.0 THEN 1 ELSE 0 END),
                        SUM(CASE WHEN battery_percent=74.0 THEN 1 ELSE 0 END),
                        SUM(CASE WHEN battery_percent=46.0 THEN 1 ELSE 0 END)
                 FROM samples",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!((cnt_75, cnt_74, cnt_46), (401, 99, 0));
        assert!(!manifest_stage.exists());
        integrity(&r_m_ok);
        r_m_ok.close().unwrap();
    }

    // =========================================================================
    // Part 3: Power Timeline Owned Lineage (app_id != 0, unmanifested) Full Matrix:
    //         Rejects Counterexample A (46.0/bw=1.0), A12 (46.0/bw=12.0), and R6 Counterexample C
    //         (401x47 + 98x74 + 1x75); Rolls back BOTH Counterexample B (500x75) AND R6 Section-3
    //         Heterogeneous-Tail B74 (401x(75->46) + 99x74 -> 401x75 + 99x74, 0 remaining 46.0)!
    // =========================================================================
    for (tail_pct, expected_75, expected_74) in [(75.0, 500_i64, 0_i64), (74.0, 401_i64, 99_i64)] {
        let owned_b_root = Root::new();
        let owned_b_db = owned_b_root.0.join("timeline.sqlite3");
        seed_custom_500(
            &owned_b_db,
            Box::new(move |id| (if id <= 401 { 75.0 } else { tail_pct }, 12.0)),
        );
        {
            let mut sb = Storage::new(&owned_b_root.0, delete_quota_cap).unwrap();
            sb.open().unwrap();
            sb.write(|_| Ok(())).unwrap();
            sb.close();
        }
        spill_equal_width_to_46(&owned_b_db, true);
        let owned_b_dirty = fs::read(&owned_b_db).unwrap();
        let owned_b_journal = fs::read(owned_b_root.0.join("timeline.sqlite3-journal")).unwrap();
        assert_eq!(owned_b_dirty.len(), 110_592);
        assert_eq!(owned_b_journal.len(), 29_192);

        // Build three distinct Storage-owned foreign databases:
        // - Foreign A (Counterexample A: 500 @ 46.0, row 1 bw = 1.0)
        // - Foreign A12 (500 @ 46.0, all bw = 12.0)
        // - Foreign C (R6 Counterexample C: 401 @ 47.0 + 98 @ 74.0 + 1 @ 75.0)
        for kind in ["counterexample_a", "equal_width_a12", "counterexample_c"] {
            let fa_root = Root::new();
            let fa_db = fa_root.0.join("timeline.sqlite3");
            match kind {
                "counterexample_a" => {
                    seed_custom_500(
                        &fa_db,
                        Box::new(|id| (46.0, if id == 1 { 1.0 } else { 12.0 })),
                    );
                }
                "equal_width_a12" => {
                    seed_custom_500(&fa_db, Box::new(|_| (46.0, 12.0)));
                }
                _ => {
                    seed_custom_500(
                        &fa_db,
                        Box::new(|id| {
                            let pct = if id <= 401 {
                                47.0
                            } else if id <= 499 {
                                74.0
                            } else {
                                75.0
                            };
                            (pct, 12.0)
                        }),
                    );
                }
            }
            {
                let mut sa = Storage::new(&fa_root.0, delete_quota_cap).unwrap();
                sa.open().unwrap();
                sa.write(|_| Ok(())).unwrap();
                sa.close();
            }
            let fa_clean = fs::read(&fa_db).unwrap();
            let stage_fa = fa_root
                .0
                .join(".history-compact-b7020004-4444-4444-8444-444444444444");
            fs::create_dir_all(&stage_fa).unwrap();
            fs::write(stage_fa.join("timeline.sqlite3"), b"unswapped-staged-db").unwrap();
            fs::write(stage_fa.join("old-journal"), &owned_b_journal).unwrap();

            for restart in 1..=3 {
                let mut r_fail = Recorder::new(&fa_root.0, 1.0, cap).unwrap();
                assert!(
                    r_fail.start().is_err(),
                    "tail={tail_pct} {kind} restart #{restart}: foreign journal must be rejected"
                );
                assert_eq!(fs::read(&fa_db).unwrap(), fa_clean);
                assert_eq!(
                    fs::read(stage_fa.join("old-journal")).unwrap(),
                    owned_b_journal
                );
            }
        }

        // Now place the genuine matching owned_b_dirty beside its preserved owned_b_journal ->
        // recovers 100% of committed rows (500x75.0 for Counterexample B, and 401x75.0 + 99x74.0
        // for R6 Section-3 heterogeneous tail) with 0 uncommitted 46.0 rows remaining!
        let recover_root = Root::new();
        let recover_db = recover_root.0.join("timeline.sqlite3");
        fs::write(&recover_db, &owned_b_dirty).unwrap();
        let stage_rec = recover_root
            .0
            .join(".history-compact-b7020005-5555-4555-8555-555555555555");
        fs::create_dir_all(&stage_rec).unwrap();
        fs::write(stage_rec.join("timeline.sqlite3"), b"unswapped-staged-db").unwrap();
        fs::write(stage_rec.join("old-journal"), &owned_b_journal).unwrap();

        let mut r_ok = Recorder::new(&recover_root.0, 1.0, cap).unwrap();
        r_ok.start().unwrap();
        assert_eq!(r_ok.status, "recording");
        let (cnt_75, cnt_74, cnt_46): (i64, i64, i64) = r_ok
            .storage
            .connection()
            .unwrap()
            .query_row(
                "SELECT SUM(CASE WHEN battery_percent=75.0 THEN 1 ELSE 0 END),
                        SUM(CASE WHEN battery_percent=74.0 THEN 1 ELSE 0 END),
                        SUM(CASE WHEN battery_percent=46.0 THEN 1 ELSE 0 END)
                 FROM samples",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            (cnt_75, cnt_74, cnt_46),
            (expected_75, expected_74, 0),
            "tail={tail_pct}: genuine owned dirty DB must roll back 100% of spilled 46.0 rows"
        );
        assert!(!stage_rec.exists());
        integrity(&r_ok);
        r_ok.close().unwrap();
    }
}

fn probe_posix_wal_shared_lock_from_child(db_path: &std::path::Path) -> bool {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let c_path = CString::new(db_path.as_os_str().as_bytes()).unwrap();
    unsafe {
        let pid = libc::fork();
        assert!(pid >= 0, "fork failed");
        if pid == 0 {
            let fd = libc::open(c_path.as_ptr(), libc::O_RDWR | libc::O_CLOEXEC);
            if fd < 0 {
                libc::_exit(2);
            }
            // SQLite PENDING_BYTE is 0x4000_0000; WAL connections hold SHARED_LOCK across
            // SHARED_FIRST (0x4000_0002) .. +510. Probing F_WRLCK across 0x4000_0000..+512
            // reports F_RDLCK when the parent process still holds its WAL SHARED_LOCK.
            let mut fl: libc::flock = std::mem::zeroed();
            fl.l_type = libc::F_WRLCK as _;
            fl.l_whence = libc::SEEK_SET as _;
            fl.l_start = 0x4000_0000;
            fl.l_len = 512;
            let rc = libc::fcntl(fd, libc::F_GETLK, &mut fl);
            let _ = libc::close(fd);
            if rc != 0 {
                libc::_exit(3);
            }
            let held = i32::from(fl.l_type) != libc::F_UNLCK;
            libc::_exit(if held { 0 } else { 1 });
        }
        let mut status: libc::c_int = 0;
        let waited = libc::waitpid(pid, &mut status, 0);
        assert_eq!(waited, pid);
        libc::WIFEXITED(status) && libc::WEXITSTATUS(status) == 0
    }
}

#[test]
fn live_wal_posix_shared_lock_and_change_counter_survive_ledger_refreshes_and_reset() {
    use rusqlite::{Connection, OpenFlags};

    // Seed a DELETE-mode v2 database with application_id == 0 (matching SeededFixture)
    // so first write exercises both stamped_app_id refresh_lock_ledger and periodic WAL truncate,
    // and subsequent writes exercise new-WAL-salt refresh_lock_ledger with live uncheckpointed WAL.
    let root = Root::new();
    let db_path = root.0.join("timeline.sqlite3");
    {
        let seed = Connection::open(&db_path).unwrap();
        seed.execute_batch(&format!(
            "PRAGMA journal_mode=DELETE; {} PRAGMA user_version=2; PRAGMA application_id=0;",
            crate::storage::SCHEMA
        ))
        .unwrap();
    }

    let mut r = Recorder::new(&root.0, 1.0, 16 * 1024 * 1024).unwrap();
    r.start().unwrap();
    assert!(
        probe_posix_wal_shared_lock_from_child(&db_path),
        "Storage::open refresh_lock_ledger must not drop SQLite WAL SHARED_LOCK"
    );

    let lock_json = || -> Value {
        serde_json::from_slice(&fs::read(root.0.join("timeline.lock")).unwrap()).unwrap()
    };
    let l0 = lock_json();
    assert!(
        l0["active_change_counter"].as_u64().unwrap_or(0) > 0,
        "read_open_db_change_counter must record non-zero on-disk change_counter: {l0}"
    );

    // Sample #1 stamps application_id != 0 -> refresh_lock_ledger + compact_periodic(TRUNCATE)
    ingest(&mut r, 1000.0);
    assert!(
        probe_posix_wal_shared_lock_from_child(&db_path),
        "First write (stamped_app_id + compact_periodic) must retain SQLite WAL SHARED_LOCK"
    );

    // Samples #2..#5 create a new WAL salt generation with non-empty -wal -> refresh_lock_ledger
    for ts in [1001.0, 1002.0, 1003.0, 1004.0] {
        ingest(&mut r, ts);
        assert!(
            probe_posix_wal_shared_lock_from_child(&db_path),
            "Write at ts={ts} (WAL salt refresh_lock_ledger) must retain SQLite WAL SHARED_LOCK"
        );
    }
    assert!(
        fs::metadata(root.0.join("timeline.sqlite3-wal"))
            .unwrap()
            .len()
            > 0,
        "Expected live uncheckpointed frames in timeline.sqlite3-wal"
    );

    // In-process SQLITE_OPEN_READ_ONLY reader (matching server::history_call) must read all 5 rows
    let ro = Connection::open_with_flags(
        &db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .unwrap();
    ro.execute_batch("PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; BEGIN DEFERRED;")
        .unwrap();
    let count: i64 = ro
        .query_row("SELECT COUNT(*) FROM samples", [], |row| row.get(0))
        .unwrap();
    let _ = ro.execute_batch("COMMIT;");
    drop(ro);
    assert_eq!(count, 5);
    assert!(
        probe_posix_wal_shared_lock_from_child(&db_path),
        "Closing in-process SQLITE_OPEN_READ_ONLY reader must retain writer WAL SHARED_LOCK"
    );

    // Reset must read pre_app_id via open connection and preserve WAL SHARED_LOCK after reopen
    let pre_app = lock_json()["active_app_id"].as_i64().unwrap();
    assert_ne!(pre_app, 0);
    r.reset().unwrap();
    let post_app = lock_json()["active_app_id"].as_i64().unwrap();
    assert_ne!(post_app, 0);
    assert_ne!(post_app, pre_app);
    assert!(
        probe_posix_wal_shared_lock_from_child(&db_path),
        "Recorder::reset must leave newly opened WAL database holding SHARED_LOCK"
    );
    r.close().unwrap();
}
