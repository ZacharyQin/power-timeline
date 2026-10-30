//! Native filesystem regressions. These refuse to run outside the owned OS fixture.
use crate::{
    data_storage::{CATEGORIES, DataStorage},
    engine::{Config, Engine},
    health::BatteryHealth,
    icons::GameIcons,
    storage_operations::StorageOperations,
    util::{self, num},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    fs,
    os::unix::fs::{MetadataExt, PermissionsExt, symlink},
    path::{Path, PathBuf},
    process::Command,
};
struct Root(PathBuf);
impl Root {
    fn new() -> Self {
        assert_eq!(std::env::current_dir().unwrap(), Path::new("/fixture"));
        assert_eq!(
            fs::read_to_string("/fixture/.power-timeline-fixture").unwrap(),
            "power-timeline-fixture-v1\n"
        );
        let path = Path::new("/fixture").join(format!("data-{}", util::uuid().unwrap()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
    fn put(&self, name: &str, body: impl AsRef<[u8]>) -> PathBuf {
        let path = self.0.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, body).unwrap();
        path
    }
}
impl Drop for Root {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
#[test]
fn categorized_sizes_include_sidecars_and_receipts_without_touching_foreign_files() {
    let root = Root::new();
    for (name, count) in [
        ("data/timeline.sqlite3", 100),
        ("data/timeline.sqlite3-wal", 20),
        ("data/timeline.sqlite3-shm", 10),
        ("data/battery-health.sqlite3", 30),
        ("data/battery-health.sqlite3-journal", 3),
        ("data/game-icons.sqlite3", 40),
        ("data/timeline.pre-typed-123.sqlite3", 50),
        ("data/.typed-migration-old/legacy.sqlite3", 5),
        ("data/sailing/settings.json", 6),
        ("data/other.log", 7),
        ("data/timeline.lock", 0),
        ("settings/preferences.json", 9),
    ] {
        root.put(name, vec![b'x'; count]);
    }
    root.put("steam/original.png", b"protected");
    let manager = DataStorage::new(&root.0.join("data"), Some(&root.0.join("settings"))).unwrap();
    let usage = manager.usage(100.0).unwrap();
    assert_eq!(usage["total_bytes"], 280);
    assert_eq!(
        usage["categories"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["bytes"].as_u64().unwrap())
            .collect::<Vec<_>>(),
        vec![130, 33, 40, 55, 22]
    );
    assert_eq!(manager.clear(&BTreeSet::from(["backups"])).unwrap(), 55);
    assert_eq!(
        fs::read(root.0.join("steam/original.png")).unwrap(),
        b"protected"
    );
    assert!(root.0.join("data/timeline.sqlite3").exists());
}
#[test]
fn symlinked_data_and_parent_aliases_never_expand_clear_scope() {
    let root = Root::new();
    let foreign = root.put("foreign/saved.json", b"protected");
    fs::create_dir(root.0.join("data")).unwrap();
    symlink(root.0.join("foreign"), root.0.join("data/linked")).unwrap();
    let manager = DataStorage::new(&root.0.join("data"), None).unwrap();
    assert!(manager.clear(&BTreeSet::from(["settings"])).is_err());
    assert_eq!(fs::read(&foreign).unwrap(), b"protected");
    fs::remove_file(root.0.join("data/linked")).unwrap();
    symlink(&foreign, root.0.join("data/battery-health.sqlite3")).unwrap();
    assert!(manager.clear(&BTreeSet::from(["health"])).is_err());
    assert_eq!(fs::read(&foreign).unwrap(), b"protected");
    symlink(&root.0, root.0.join("alias")).unwrap();
    assert!(
        DataStorage::new(
            &root.0.join("data"),
            Some(&root.0.join("alias/data/nested"))
        )
        .is_err()
    );
}
#[test]
fn all_clear_retains_lock_inodes_and_durable_operation_identity() {
    let root = Root::new();
    for name in [
        "timeline.lock",
        "sailing/owner.lock",
        "sailing/hardware.lock",
    ] {
        root.put(&format!("data/{name}"), b"");
    }
    root.put("data/sailing/settings.json", b"settings");
    let data = root.0.join("data");
    let before: Vec<_> = [
        "timeline.lock",
        "sailing/owner.lock",
        "sailing/hardware.lock",
    ]
    .iter()
    .map(|n| fs::metadata(data.join(n)).unwrap().ino())
    .collect();
    let id = util::uuid().unwrap();
    let mut operations = StorageOperations::new(&data, 100.0).unwrap();
    operations.begin(&id, "all", 100.0).unwrap();
    operations
        .affect(&id, &CATEGORIES.into_iter().collect())
        .unwrap();
    let manager = DataStorage::new(&data, None).unwrap();
    manager.clear(&CATEGORIES.into_iter().collect()).unwrap();
    assert_eq!(
        fs::metadata(data.join("timeline.lock")).unwrap().ino(),
        before[0]
    );
    assert_eq!(
        fs::metadata(data.join("sailing/owner.lock")).unwrap().ino(),
        before[1]
    );
    assert_eq!(
        fs::metadata(data.join("sailing/hardware.lock"))
            .unwrap()
            .ino(),
        before[2]
    );
    let restored = StorageOperations::new(&data, 200.0)
        .unwrap()
        .get(&id)
        .unwrap();
    assert_eq!(restored["state"], "interrupted");
    assert_eq!(restored["categories"].as_array().unwrap().len(), 5);
    assert!(
        manager.usage(200.0).unwrap()["total_bytes"]
            .as_u64()
            .unwrap()
            > 0
    );
}
#[test]
fn incomplete_recovery_and_live_owner_fence_settings_clear() {
    let root = Root::new();
    root.put("data/sailing/recovery.json", b"{\"active\":true}");
    let data = root.0.join("data");
    let manager = DataStorage::new(&data, None).unwrap();
    assert!(manager.ensure_charge_inactive().is_err());
    root.put("data/sailing/recovery.json", b"{\"active\":false}");
    manager.ensure_charge_inactive().unwrap();
    let owner = crate::storage::OwnedLock::acquire(&data.join("sailing/owner.lock")).unwrap();
    assert!(manager.settings_guard().is_err());
    drop(owner);
    assert!(manager.settings_guard().unwrap().is_some());
}
#[test]
fn receipts_survive_restart_validate_bounds_and_evict_only_finished_records() {
    let root = Root::new();
    let mut operations = StorageOperations::new(&root.0, 100.0).unwrap();
    let id = util::uuid().unwrap();
    operations.begin(&id, "history", 100.0).unwrap();
    operations
        .affect(&id, &BTreeSet::from(["history"]))
        .unwrap();
    operations
        .completed(&id, &BTreeSet::from(["history"]))
        .unwrap();
    operations.finish(&id, None, 101.0).unwrap();
    let mut restored = StorageOperations::new(&root.0, 102.0).unwrap();
    assert_eq!(restored.get(&id).unwrap()["state"], "completed");
    assert!(restored.begin(&id, "icons", 103.0).is_err());
    for _ in 0..63 {
        restored
            .begin(&util::uuid().unwrap(), "icons", 103.0)
            .unwrap();
    }
    restored
        .begin(&util::uuid().unwrap(), "health", 104.0)
        .unwrap();
    assert!(restored.get(&id).is_none());
    assert!(
        restored
            .begin(&util::uuid().unwrap(), "health", 105.0)
            .is_err()
    );
    let path = root.0.join(".storage-operations.json");
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    fs::write(&path, vec![b'x'; 262145]).unwrap();
    assert!(StorageOperations::new(&root.0, 200.0).is_err());
}
#[test]
fn icon_cache_preserves_original_and_checks_archived_bytes() {
    let root = Root::new();
    let png = b"\x89PNG\r\n\x1a\nfixture-icon";
    let path = root.put("steam/userdata/1/config/grid/10_icon.png", png);
    let data = root.0.join("data");
    let mut icons = GameIcons::new(&root.0.join("steam"), Some(&data));
    let first = icons.read("10", "1", None, false).unwrap();
    assert!(
        first["source"]
            .as_str()
            .unwrap()
            .starts_with("/customimages/10_icon.png?v=")
    );
    assert_eq!(
        icons
            .read("10", "1", first["revision"].as_str(), false)
            .unwrap(),
        json!({"revision":first["revision"]})
    );
    let stored = icons
        .remember("10", "1", first["source"].as_str().unwrap())
        .unwrap();
    assert_eq!(fs::read(&path).unwrap(), png);
    fs::remove_file(path).unwrap();
    let cached = icons.read("10", "1", None, false).unwrap();
    assert_eq!(cached["revision"], stored["revision"]);
    assert_eq!(
        cached["source"],
        format!("data:image/png;base64,{}", STANDARD.encode(png))
    );
    assert_eq!(cached["cached"], true);
    let db = rusqlite::Connection::open(data.join("game-icons.sqlite3")).unwrap();
    db.execute("UPDATE icons SET data=?", [b"corrupt".as_slice()])
        .unwrap();
    assert!(icons.read("10", "1", None, true).is_err());
}
#[test]
fn invalid_image_sources_cannot_replace_last_successful_archive() {
    let root = Root::new();
    let mut icons = GameIcons::new(&root.0.join("steam"), Some(&root.0.join("data")));
    let source = format!(
        "data:image/png;base64,{}",
        STANDARD.encode(b"\x89PNG\r\n\x1a\nvalid")
    );
    let stored = icons.remember("10", "1", &source).unwrap();
    for source in [
        "data:image/jpeg;base64,iVBORw0KGgo=",
        "file:///etc/passwd",
        "http://127.0.0.1/icon.png",
        "https://evil.example/steamcommunity/public/images/apps/10/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png",
    ] {
        assert!(icons.remember("10", "1", source).is_err());
        assert_eq!(
            icons.read("10", "1", None, true).unwrap()["revision"],
            stored["revision"]
        );
    }
}
#[test]
fn health_keeps_daily_latest_valid_capacity_and_ignores_clock_rollback() {
    let root = Root::new();
    root.put("BAT1/charge_full", b"5100000");
    root.put("BAT1/charge_full_design", b"5000000");
    let health = BatteryHealth::new(&root.0.join("history"));
    health.record(Some(&root.0.join("BAT1")), 43200.0).unwrap();
    assert_eq!(health.history().unwrap()[0]["health_percent"], 102.0);
    root.put("BAT1/charge_full", b"4750000");
    health.record(Some(&root.0.join("BAT1")), 72000.0).unwrap();
    root.put("BAT1/charge_full", b"4000000");
    health.record(Some(&root.0.join("BAT1")), 43200.0).unwrap();
    let rows = health.history().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["health_percent"], 95.0);
    root.put("BAT1/charge_full", b"invalid");
    assert!(!health.record(Some(&root.0.join("BAT1")), 129600.0).unwrap());
    assert_eq!(health.history().unwrap(), rows);
}
#[test]
fn health_calendar_uses_device_timezone_in_native_child() {
    let status = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "data_native_tests::health_timezone_child",
            "--nocapture",
        ])
        .env("TZ", "UTC-8")
        .status()
        .unwrap();
    assert!(status.success());
}
#[test]
fn health_timezone_child() {
    let expected = if std::env::var("TZ").as_deref() == Ok("UTC-8") {
        "1970-01-02"
    } else {
        "1970-01-01"
    };
    let root = Root::new();
    root.put("BAT1/energy_full", b"48000000");
    root.put("BAT1/energy_full_design", b"50000000");
    let health = BatteryHealth::new(&root.0);
    health.record(Some(&root.0.join("BAT1")), 61200.0).unwrap();
    assert_eq!(health.history().unwrap()[0]["day"], expected);
}
fn engine(root: &Root) -> Engine {
    root.put("sys/class/power_supply/BAT1/type", b"Battery");
    root.put("sys/class/power_supply/BAT1/status", b"Discharging");
    root.put("sys/class/power_supply/BAT1/capacity", b"75");
    root.put("sys/class/power_supply/BAT1/voltage_now", b"8000000");
    root.put("sys/class/power_supply/BAT1/current_now", b"1000000");
    root.put("sys/class/power_supply/BAT1/charge_full", b"5100000");
    root.put("sys/class/power_supply/BAT1/charge_full_design", b"5000000");
    root.put("sys/class/power_supply/AC/type", b"Mains");
    root.put("sys/class/power_supply/AC/online", b"0");
    root.put(
        "clock.json",
        serde_json::to_vec(&json!({"timestamp":1000,"monotonic":100,"boottime":100})).unwrap(),
    );
    fs::create_dir(root.0.join("settings")).unwrap();
    fs::create_dir(root.0.join("proc")).unwrap();
    fs::create_dir(root.0.join("steam")).unwrap();
    Engine::new(Config {
        runtime: root.0.join("data"),
        settings: Some(root.0.join("settings")),
        sys_root: root.0.join("sys"),
        proc_root: root.0.join("proc"),
        steam_root: root.0.join("steam"),
        plugin_root: PathBuf::from("/app"),
        fan_directory: root.0.join("run/fan"),
        clock_file: Some(root.0.join("clock.json")),
        manual: true,
        max_bytes: 256 * 1024 * 1024,
    })
    .unwrap()
}
#[test]
fn invalid_rpc_parameters_fail_before_mutating_any_recorded_state() {
    let root = Root::new();
    let mut backend = engine(&root);
    backend.tick().unwrap();
    let original = backend.snapshot().unwrap();
    for (method, args) in [
        ("get_power_info", json!({"refresh_contract":1})),
        ("get_game_icon", json!({"app_id":10,"account_id":"1"})),
        (
            "get_game_icon",
            json!({"app_id":"10","account_id":"1","cache_only":1}),
        ),
        (
            "remember_game_icon",
            json!({"app_id":"10","account_id":"1","source":3}),
        ),
        ("observe_games", json!({"games":{}})),
        ("observe_games", json!({"games":vec![json!({});129]})),
        (
            "update_native_charge_settings",
            json!({"enabled":1,"limit":80}),
        ),
        (
            "update_native_charge_settings",
            json!({"enabled":true,"limit":true}),
        ),
        ("set_sailing_mode", json!({"enabled":1})),
        (
            "set_sailing_mode",
            json!({"enabled":true,"delta_percent":true}),
        ),
        ("get_storage_operation", json!({"operation_id":null})),
        ("get_storage_operation", json!({"operation_id":"not-uuid"})),
        ("no-such-method", json!({})),
    ] {
        assert!(backend.call(method, &args).is_err(), "{method}: {args}");
        assert_eq!(backend.snapshot().unwrap()["epoch"], original["epoch"]);
    }
    for (category, confirmed, id) in [
        (json!("unknown"), json!(true), json!(util::uuid().unwrap())),
        (json!("all"), json!(1), json!(util::uuid().unwrap())),
        (json!("all"), json!(true), json!(123)),
    ] {
        assert!(backend.clear_storage(&category, &confirmed, &id).is_err());
    }
    let id = util::uuid().unwrap();
    backend
        .clear_storage(&json!("icons"), &json!(true), &json!(id))
        .unwrap();
    assert!(
        backend
            .clear_storage(&json!("health"), &json!(true), &json!(id))
            .is_err()
    );
    assert_eq!(
        backend
            .call(
                "observe_games",
                &json!({"games":[{"game_id":"10","name":"Observed Fixture"}]})
            )
            .unwrap()["accepted"],
        true
    );
    backend.stopping = true;
    assert!(backend.call("get_snapshot", &json!({})).is_err());
    assert!(
        backend
            .clear_storage(
                &json!("history"),
                &json!(true),
                &json!(util::uuid().unwrap())
            )
            .is_err()
    );
    backend.close().unwrap();
}
#[test]
fn history_query_validation_preserves_database_and_rejects_invalid_pages_ranges_and_modes() {
    let root = Root::new();
    let mut backend = engine(&root);
    backend.tick().unwrap();
    let db = backend.recorder.storage.connection().unwrap();
    let view = crate::history::History {
        db,
        status: "recording",
        interval: 1.0,
    };
    for (start, end, points, bucket) in [
        (json!(true), json!(2000), json!(10), Value::Null),
        (json!(1000), json!(false), json!(10), Value::Null),
        (json!(2000), json!(1000), json!(10), Value::Null),
        (json!(1000), json!(2000), json!(true), Value::Null),
        (json!(1000), json!(2000), json!(1), Value::Null),
        (json!(1000), json!(2000), json!(10001), Value::Null),
        (json!(1000), json!(2000), json!(10), json!(0)),
        (json!(1000), json!(2000), json!(10), json!(true)),
    ] {
        assert!(
            view.timeline(&start, &end, &points, &bucket).is_err(),
            "{start} {end} {points} {bucket}"
        );
    }
    for (game, start, end, metric, sort, offset, limit) in [
        (
            json!(false),
            Value::Null,
            Value::Null,
            json!("system"),
            json!("recent"),
            json!(0),
            json!(50),
        ),
        (
            Value::Null,
            Value::Null,
            Value::Null,
            json!("invalid"),
            json!("recent"),
            json!(0),
            json!(50),
        ),
        (
            Value::Null,
            Value::Null,
            Value::Null,
            json!("system"),
            json!("bad"),
            json!(0),
            json!(50),
        ),
        (
            Value::Null,
            Value::Null,
            Value::Null,
            json!("system"),
            json!("recent"),
            json!(-1),
            json!(50),
        ),
        (
            Value::Null,
            Value::Null,
            Value::Null,
            json!("system"),
            json!("recent"),
            json!(0),
            json!(0),
        ),
        (
            Value::Null,
            json!(2000),
            json!(1000),
            json!("system"),
            json!("recent"),
            json!(0),
            json!(50),
        ),
        (
            Value::Null,
            Value::Null,
            Value::Null,
            json!("system"),
            json!("recent"),
            json!(true),
            json!(50),
        ),
    ] {
        assert!(
            view.game_history(&game, &start, &end, &metric, &sort, &offset, &limit)
                .is_err()
        );
    }
    assert!(
        view.session_detail(&json!("missing-session"), &json!(600))
            .is_err()
    );
    assert!(view.session_detail(&json!(true), &json!(600)).is_err());
    backend.close().unwrap();
}
#[test]
fn clearing_settings_discards_pending_legacy_lower_before_next_native_observation() {
    let root = Root::new();
    let mut backend = engine(&root);
    root.put(
        "data/sailing/settings.json",
        serde_json::to_vec(&json!({"enabled":false,"lower":73,"upper":null,"phase":"waiting"}))
            .unwrap(),
    );
    let controls = crate::controllers::Controllers::new(&backend.config);
    backend.controls = Some(Box::new(controls));
    let result = backend
        .clear_storage(
            &json!("settings"),
            &json!(true),
            &json!(util::uuid().unwrap()),
        )
        .unwrap();
    assert_eq!(result["state"], "completed");
    let state = backend
        .call(
            "update_native_charge_settings",
            &json!({"enabled":true,"limit":80}),
        )
        .unwrap();
    assert_eq!(state["delta_percent"], 10);
    assert_eq!(state["lower_percent"], 70);
    assert!(!root.0.join("data/sailing/settings.json").exists());
    backend.close().unwrap();
}
#[test]
fn absent_sailing_controller_still_refuses_settings_clear_owned_by_another_process() {
    let root = Root::new();
    let mut backend = engine(&root);
    root.put("settings/preferences.json", b"protected preferences");
    std::fs::create_dir_all(root.0.join("data/sailing")).unwrap();
    let owner =
        crate::sailing::FileLock::take(&root.0.join("data/sailing/owner.lock"), true).unwrap();
    let controls = crate::controllers::Controllers::new(&backend.config);
    backend.controls = Some(Box::new(controls));
    let result = backend
        .clear_storage(
            &json!("settings"),
            &json!(true),
            &json!(util::uuid().unwrap()),
        )
        .unwrap();
    assert_eq!(result["state"], "failed");
    assert!(result["error"].as_str().unwrap().contains("in use"));
    assert_eq!(
        std::fs::read(root.0.join("settings/preferences.json")).unwrap(),
        b"protected preferences"
    );
    drop(owner);
    let result = backend
        .clear_storage(
            &json!("settings"),
            &json!(true),
            &json!(util::uuid().unwrap()),
        )
        .unwrap();
    assert_eq!(result["state"], "completed");
    assert!(!root.0.join("settings/preferences.json").exists());
    backend.close().unwrap();
}
#[test]
fn actual_engine_records_without_ui_and_idempotent_clear_does_not_delete_new_rows() {
    let root = Root::new();
    let mut engine = engine(&root);
    engine.tick().unwrap();
    let snapshot = engine.snapshot().unwrap();
    assert_eq!(snapshot["status"], "recording");
    assert_eq!(snapshot["sample"]["system_w"], 8.0);
    assert_eq!(
        engine.call("get_battery_health", &json!({})).unwrap()["points"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let id = util::uuid().unwrap();
    let cleared = engine
        .clear_storage(&json!("history"), &json!(true), &json!(id))
        .unwrap();
    assert_eq!(cleared["state"], "completed");
    assert_ne!(cleared["snapshot"]["epoch"], snapshot["epoch"]);
    assert!(cleared["snapshot"]["sample"].is_null());
    engine.tick().unwrap();
    let after = engine.snapshot().unwrap();
    assert_eq!(after["sample"]["system_w"], 8.0);
    let repeated = engine
        .clear_storage(&json!("history"), &json!(true), &json!(id))
        .unwrap();
    assert_eq!(repeated["snapshot"]["epoch"], after["epoch"]);
    assert_eq!(
        engine
            .recorder
            .storage
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM samples", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
    engine.close().unwrap();
    let mut restarted = Engine::new(engine.config.clone()).unwrap();
    let epoch = restarted.snapshot().unwrap()["epoch"].clone();
    let repeated = restarted
        .clear_storage(&json!("history"), &json!(true), &json!(id))
        .unwrap();
    assert_eq!(repeated["state"], "completed");
    assert_eq!(repeated["snapshot"]["epoch"], epoch);
    assert!(repeated["snapshot"]["sample"].is_object());
    restarted.close().unwrap();
}
#[test]
fn preflight_failure_retains_history_and_health_and_persists_failed_receipt() {
    let root = Root::new();
    let mut engine = engine(&root);
    engine.tick().unwrap();
    let original = engine.snapshot().unwrap();
    root.put("foreign/saved.json", b"protected");
    symlink(root.0.join("foreign"), root.0.join("data/linked")).unwrap();
    let result = engine
        .clear_storage(&json!("all"), &json!(true), &json!(util::uuid().unwrap()))
        .unwrap();
    assert_eq!(result["state"], "failed");
    assert_eq!(result["snapshot"]["epoch"], original["epoch"]);
    assert_eq!(
        fs::read(root.0.join("foreign/saved.json")).unwrap(),
        b"protected"
    );
    assert_eq!(engine.health.history().unwrap().len(), 1);
    engine.close().unwrap();
}
