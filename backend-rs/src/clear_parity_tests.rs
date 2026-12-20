//! Clearing failure/receipt contracts exercised against the Rust engine itself.
use crate::{
    data_storage::DataStorage,
    engine::{Config, Engine},
    parity_tests::*,
    storage_operations::StorageOperations,
    util,
};
use serde_json::{Value, json};
use std::{collections::BTreeSet, fs, path::PathBuf};
pub(super) fn engine(root: &Root) -> Engine {
    for (name, v) in [
        ("BAT1/type", "Battery"),
        ("BAT1/status", "Discharging"),
        ("BAT1/capacity", "75"),
        ("BAT1/voltage_now", "8000000"),
        ("BAT1/current_now", "1000000"),
        ("BAT1/charge_full", "5100000"),
        ("BAT1/charge_full_design", "5000000"),
        ("AC/type", "Mains"),
        ("AC/online", "0"),
    ] {
        root.put(&format!("sys/class/power_supply/{name}"), v);
    }
    root.put(
        "clock.json",
        json!({"timestamp":1000,"monotonic":100,"boottime":100}).to_string(),
    );
    root.put("settings/preferences.json", b"{\"custom\":true}");
    for n in ["proc", "steam"] {
        fs::create_dir(root.0.join(n)).unwrap();
    }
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
        max_bytes: MAX,
    })
    .unwrap()
}
fn seeded(root: &Root) -> Engine {
    let mut e = engine(root);
    e.tick().unwrap();
    for t in [1.0, 2.0] {
        e.recorder
            .ingest(&sample(t), &[game("10")], &estimates())
            .unwrap();
    }
    root.put("data/timeline.pre-typed-123.sqlite3", b"preserve backup");
    e.icons
        .remember("10", "1", "data:image/png;base64,iVBORw0KGgoK")
        .unwrap();
    e.take_events();
    e
}
fn clear(e: &mut Engine, category: &str) -> Value {
    e.clear_storage(
        &json!(category),
        &json!(true),
        &json!(util::uuid().unwrap()),
    )
    .unwrap()
}
#[test]
fn empty_inventory_has_five_zero_percentages() {
    let root = Root::new();
    let m = DataStorage::new(&root.0.join("data"), Some(&root.0.join("settings"))).unwrap();
    let usage = m.usage(100.0).unwrap();
    assert_eq!(usage["total_bytes"], 0);
    assert_eq!(usage["categories"].as_array().unwrap().len(), 5);
    assert!(
        usage["categories"]
            .as_array()
            .unwrap()
            .iter()
            .all(|c| c["bytes"] == 0 && c["percent"] == 0.0)
    );
}
#[test]
fn mount_preflight_rejects_changed_identity_before_any_deletion() {
    let root = Root::new();
    root.put("data/timeline.sqlite3", b"history");
    root.put("data/mounted/foreign.sqlite3", b"foreign");
    let m = DataStorage::new(&root.0.join("data"), None).unwrap();
    let _fault = fault("mount_changed");
    assert!(
        m.clear(&BTreeSet::from(["history", "settings"]))
            .unwrap_err()
            .0
            .contains("Mounted")
    );
    assert_eq!(
        fs::read(root.0.join("data/timeline.sqlite3")).unwrap(),
        b"history"
    );
    assert_eq!(
        fs::read(root.0.join("data/mounted/foreign.sqlite3")).unwrap(),
        b"foreign"
    );
}
#[test]
fn unverifiable_mount_identity_does_not_leak_directory_descriptors() {
    let root = Root::new();
    root.put("data/entry", b"owned");
    let m = DataStorage::new(&root.0.join("data"), None).unwrap();
    let before = fs::read_dir("/proc/self/fd").unwrap().count();
    {
        let _fault = fault("mount_identity");
        assert!(m.usage(100.0).is_err());
    }
    assert_eq!(fs::read_dir("/proc/self/fd").unwrap().count(), before);
}
#[test]
fn isolated_category_clears_preserve_history_and_allow_icon_recreation() {
    let root = Root::new();
    let mut e = seeded(&root);
    let before = fs::read(&e.recorder.storage.path).unwrap();
    for c in ["health", "icons", "backups", "settings"] {
        let result = clear(&mut e, c);
        assert_eq!(result["state"], "completed");
        assert_eq!(fs::read(&e.recorder.storage.path).unwrap(), before);
    }
    assert!(e.health.history().unwrap().is_empty());
    assert!(e.icons.read("10", "1", None, true).unwrap()["source"].is_null());
    e.icons
        .remember("10", "1", "data:image/png;base64,iVBORw0KGgoK")
        .unwrap();
    assert_eq!(e.icons.read("10", "1", None, true).unwrap()["cached"], true);
    e.close().unwrap();
}
#[test]
fn history_clear_preserves_other_categories_and_starts_new_epoch_and_session() {
    let root = Root::new();
    let mut e = seeded(&root);
    let original = e.snapshot().unwrap();
    let data = &e.config.runtime;
    let paths = [
        data.join("battery-health.sqlite3"),
        data.join("game-icons.sqlite3"),
        data.join("timeline.pre-typed-123.sqlite3"),
    ];
    let before: Vec<_> = paths.iter().map(|p| fs::read(p).unwrap()).collect();
    let result = clear(&mut e, "history");
    assert_eq!(result["state"], "completed");
    assert_ne!(result["snapshot"]["epoch"], original["epoch"]);
    assert_eq!(
        paths
            .iter()
            .map(|p| fs::read(p).unwrap())
            .collect::<Vec<_>>(),
        before
    );
    e.recorder
        .ingest(&sample(500.0), &[game("10")], &json!({}))
        .unwrap();
    assert_ne!(
        e.snapshot().unwrap()["sessions"][0]["session_id"],
        original["sessions"][0]["session_id"]
    );
    assert_eq!(e.recorder.status, "recording");
    e.close().unwrap();
}
#[test]
fn pending_recovery_aborts_all_clear_and_preserves_every_category() {
    let root = Root::new();
    let mut e = seeded(&root);
    root.put("data/sailing/recovery.json", b"{\"active\":true}");
    let before = fs::read(&e.recorder.storage.path).unwrap();
    let result = clear(&mut e, "all");
    assert_eq!(result["state"], "failed");
    assert!(result["error"].as_str().unwrap().contains("pending"));
    assert_eq!(fs::read(&e.recorder.storage.path).unwrap(), before);
    assert!(root.0.join("data/timeline.pre-typed-123.sqlite3").exists());
    assert_eq!(e.health.history().unwrap().len(), 1);
    e.close().unwrap();
}
fn prepared_failure(point: &'static str) {
    let root = Root::new();
    let mut e = seeded(&root);
    let before = fs::read(&e.recorder.storage.path).unwrap();
    let result = {
        let _fault = fault(point);
        clear(&mut e, "history")
    };
    assert_eq!(result["state"], "partial");
    assert!(result["error"].as_str().unwrap().contains(point));
    assert_eq!(e.recorder.status, "recording");
    assert_eq!(fs::read(&e.recorder.storage.path).unwrap(), before);
    assert_eq!(
        timeline(&e.recorder, 1000.0, 1002.0)["points"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert!(result["report_error"].is_null());
    assert_eq!(clear(&mut e, "history")["state"], "completed");
    e.close().unwrap();
}
#[test]
fn permission_preparation_failure_keeps_old_history_open() {
    prepared_failure("permissions");
}
#[test]
fn ownership_preparation_failure_keeps_old_history_open() {
    prepared_failure("ownership");
}
fn cutover_failure(point: &'static str, preserves: bool) {
    let root = Root::new();
    let mut e = seeded(&root);
    let before = fs::read(&e.recorder.storage.path).unwrap();
    let result = {
        let _fault = fault(point);
        clear(&mut e, "history")
    };
    assert_eq!(result["state"], "partial");
    assert_eq!(e.snapshot().unwrap()["status"], "error");
    assert!(e.recorder.storage.db.is_none());
    assert!(result["report_error"].is_null());
    if preserves {
        assert_eq!(fs::read(&e.recorder.storage.path).unwrap(), before);
    }
    let revision = e.recorder.revision;
    e.tick().unwrap();
    assert_eq!(e.recorder.revision, revision);
    assert!(
        e.take_events()
            .iter()
            .any(|(n, r)| n == "storage_changed" && r["state"] == "partial")
    );
    assert_eq!(clear(&mut e, "history")["state"], "completed");
    assert_eq!(e.recorder.status, "recording");
    e.close().unwrap();
}
#[test]
fn failed_replace_keeps_samples_not_yet_folded_from_the_wal() {
    let root = Root::new();
    let mut e = seeded(&root);
    let path = e.recorder.storage.path.clone();
    let count = || {
        rusqlite::Connection::open(&path)
            .unwrap()
            .query_row("SELECT COUNT(*) FROM samples", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    let before = count();
    assert!(before >= 2);
    let result = {
        let _fault = fault("reset_replace");
        clear(&mut e, "history")
    };
    assert_eq!(result["state"], "partial");
    assert!(e.recorder.storage.db.is_none());
    assert_eq!(count(), before);
}
#[test]
fn failed_replace_preserves_old_file_and_marks_recorder_failed() {
    cutover_failure("reset_replace", true);
}
#[test]
fn failed_directory_sync_leaves_safe_error_and_can_recover() {
    cutover_failure("reset_directory_sync", false);
}
#[test]
fn failed_reopen_leaves_safe_error_and_can_recover() {
    cutover_failure("reset_open", false);
}
#[test]
fn failed_recorder_start_after_reopen_never_reschedules_old_recorder() {
    cutover_failure("recorder_start", false);
}
#[test]
fn partial_removal_persists_receipt_and_notifies_frontend() {
    let root = Root::new();
    let mut e = seeded(&root);
    let result = {
        let _fault = fault("clear_after_health");
        clear(&mut e, "all")
    };
    assert_eq!(result["state"], "partial");
    assert_eq!(result["completed_categories"], json!(["history"]));
    assert!(e.health.history().unwrap().is_empty());
    assert!(root.0.join("data/game-icons.sqlite3").exists());
    assert!(root.0.join("data/timeline.pre-typed-123.sqlite3").exists());
    assert_eq!(
        StorageOperations::new(&e.config.runtime, 2000.0)
            .unwrap()
            .get(result["operation_id"].as_str().unwrap())
            .unwrap()["state"],
        "partial"
    );
    assert!(
        e.take_events()
            .iter()
            .any(|(n, r)| n == "storage_changed" && r["state"] == "partial")
    );
    e.close().unwrap();
}
#[test]
fn receipt_save_failure_prevents_all_deletion() {
    let root = Root::new();
    let mut e = seeded(&root);
    let before = fs::read(&e.recorder.storage.path).unwrap();
    let result = {
        let _fault = fault("receipt_save");
        clear(&mut e, "all")
    };
    assert_eq!(result["state"], "failed");
    assert_eq!(result["categories"], json!([]));
    assert_eq!(fs::read(&e.recorder.storage.path).unwrap(), before);
    assert!(root.0.join("data/timeline.pre-typed-123.sqlite3").exists());
    e.close().unwrap();
}
#[test]
fn interrupted_operation_is_returned_without_reexecuting_deletion() {
    let root = Root::new();
    let mut e = seeded(&root);
    let id = util::uuid().unwrap();
    e.operations.begin(&id, "all", 1000.0).unwrap();
    e.operations
        .affect(&id, &BTreeSet::from(["settings"]))
        .unwrap();
    e.operations = StorageOperations::new(&e.config.runtime, 1001.0).unwrap();
    let before = fs::read(&e.recorder.storage.path).unwrap();
    let result = e
        .clear_storage(&json!("all"), &json!(true), &json!(id))
        .unwrap();
    assert_eq!(result["state"], "interrupted");
    assert_eq!(result["categories"], json!(["settings"]));
    assert_eq!(fs::read(&e.recorder.storage.path).unwrap(), before);
    assert!(root.0.join("data/timeline.pre-typed-123.sqlite3").exists());
    e.close().unwrap();
}
#[test]
fn canonical_parent_alias_keeps_inventory_and_recorder_on_one_root() {
    use std::os::unix::fs::symlink;
    let root = Root::new();
    let mut first = seeded(&root);
    symlink(&root.0, root.0.join("alias")).unwrap();
    let mut config = first.config.clone();
    config.runtime = root.0.join("alias/data");
    config.settings = Some(root.0.join("alias/settings"));
    let mut other = Engine::new(config).unwrap();
    assert_eq!(other.data.runtime, first.data.runtime);
    assert_eq!(other.recorder.storage.directory, first.data.runtime);
    assert_eq!(other.recorder.status, "error");
    assert!(
        other.call("get_storage_usage", &json!({})).unwrap()["total_bytes"]
            .as_u64()
            .unwrap()
            > 0
    );
    other.close().unwrap();
    first.close().unwrap();
}
#[test]
fn health_write_failure_is_reported_and_does_not_stop_native_sampling() {
    let root = Root::new();
    let mut e = engine(&root);
    fs::create_dir(e.health.path.clone()).unwrap();
    e.tick().unwrap();
    assert!(e.call("get_battery_health", &json!({})).is_err());
    assert!(e.health_error.is_some());
    assert_eq!(e.recorder.status, "recording");
    assert!(e.snapshot().unwrap()["sample"].is_object());
    fs::remove_dir(&e.health.path).unwrap();
    root.put(
        "clock.json",
        json!({"timestamp":1061,"monotonic":161,"boottime":161}).to_string(),
    );
    e.tick().unwrap();
    assert!(e.health_error.is_none());
    assert_eq!(e.health.history().unwrap().len(), 1);
    e.close().unwrap();
}
