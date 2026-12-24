//! Native counterparts of the Python fan and sailing behavior contracts.
use crate::{
    fan::{self, FanHardware, FanSession, FanSystem, MAX_RPM},
    fan_bus::FixtureSystem,
    sailing::{self, Sailing},
    util,
};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
struct Root(PathBuf);
impl Root {
    fn new() -> Self {
        assert_eq!(std::env::current_dir().unwrap(), Path::new("/fixture"));
        let path = Path::new("/fixture").join(format!("controllers-{}", util::uuid().unwrap()));
        let hardware = path.join("sys/class/hwmon/hwmon7");
        fs::create_dir_all(&hardware).unwrap();
        for (name, value) in [
            ("name", "steamdeck_hwmon"),
            ("fan1_target", "3500"),
            ("fan1_input", "3400"),
            ("fan1_fault", "0"),
            ("max_battery_charge_level", "80"),
        ] {
            fs::write(hardware.join(name), value).unwrap();
        }
        fs::create_dir(path.join("state")).unwrap();
        let root = Self(path);
        root.system(json!({"active":true,"invocation":"original-os-owner","job":0,"downloads":false,"sleeping":false}));
        root
    }
    fn sys(&self) -> PathBuf {
        self.0.join("sys")
    }
    fn hardware(&self) -> FanHardware {
        FanHardware::new(&self.sys()).unwrap()
    }
    fn state(&self) -> PathBuf {
        self.0.join("state")
    }
    fn system(&self, value: Value) {
        util::atomic_json(&self.state().join("system.json"), &value).unwrap();
    }
    fn system_change(&self, changes: Value) {
        let mut s = util::bounded_json(&self.state().join("system.json"), 65536).unwrap();
        s.as_object_mut()
            .unwrap()
            .extend(changes.as_object().unwrap().clone());
        self.system(s);
    }
    fn peer(&self) -> Box<dyn FanSystem> {
        Box::new(FixtureSystem {
            path: self.state().join("system.json"),
            hardware: self.hardware(),
        })
    }
    fn core(&self) -> FanSession {
        FanSession {
            directory: self.state(),
            hardware: self.hardware(),
            system: self.peer(),
            record: json!({"session":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","active":false,"available":true,"stage":"prepared","mode":null,"phase":"starting"}),
            running_since: None,
        }
    }
    fn charge(&self) -> i64 {
        util::read_int(self.hardware().path.join("max_battery_charge_level")).unwrap()
    }
    fn charge_write(&self, n: i64) {
        fs::write(
            self.hardware().path.join("max_battery_charge_level"),
            n.to_string(),
        )
        .unwrap();
    }
    fn sailing(&self) -> Sailing {
        let mut s = Sailing::new(
            &self.0.join("sailing"),
            &self.sys(),
            Path::new("/proc"),
            Path::new("/native/fixture-core"),
        )
        .unwrap();
        s.now = 100.0;
        s.update_native(true, 80).unwrap();
        s
    }
}
impl Drop for Root {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
fn sample(now: f64, percent: f64, state: &str, supply: &str) -> Value {
    json!({"timestamp":1000.0+now,"monotonic":now,"boottime":now,"battery_percent":percent,"battery_state":state,"supply":supply,"current_a":if state=="Charging"{2.0}else{0.0}})
}
fn tick(s: &mut Sailing, t: f64, p: f64, state: &str, supply: &str) {
    s.now = t;
    s.update_native(true, 80).unwrap();
    s.tick_inner(&sample(t, p, state, supply), false).unwrap();
}
#[test]
fn fan_os_maximum_restores_original_automatic_and_cleanup_is_idempotent() {
    let r = Root::new();
    let mut c = r.core();
    c.activate().unwrap();
    assert_eq!(c.hardware.read().unwrap()["target_rpm"], MAX_RPM);
    assert_eq!(c.record["mode"], "maximum");
    assert_eq!(c.system.service().unwrap().active, "inactive");
    c.restore(None, None).unwrap();
    assert_eq!(c.hardware.read().unwrap()["target_rpm"], 0);
    assert_eq!(c.system.service().unwrap().active, "active");
    assert_eq!(c.record["active"], false);
    c.hardware.write(MAX_RPM).unwrap();
    c.restore(None, None).unwrap();
    assert_eq!(c.hardware.read().unwrap()["target_rpm"], MAX_RPM);
}
#[test]
fn fan_ec_automatic_does_not_start_os() {
    let r = Root::new();
    r.system_change(json!({"active":false,"invocation":""}));
    r.hardware().write(0).unwrap();
    let mut c = r.core();
    c.activate().unwrap();
    assert_eq!(c.record["original_mode"], "ec");
    c.restore(None, None).unwrap();
    assert_eq!(c.hardware.read().unwrap()["target_rpm"], 0);
    assert_eq!(c.system.service().unwrap().active, "inactive");
}
#[test]
fn fan_download_mode_refuses_without_side_effects() {
    let r = Root::new();
    r.system_change(json!({"downloads":true}));
    let mut c = r.core();
    assert_eq!(c.activate().unwrap_err().reason, "download_mode");
    assert_eq!(c.hardware.read().unwrap()["target_rpm"], 3500);
    assert_eq!(c.record["active"], false);
}
#[test]
fn fan_existing_manual_target_wins() {
    let r = Root::new();
    r.system_change(json!({"active":false}));
    fs::write(r.hardware().path.join("fan1_target"), "2000").unwrap();
    let mut c = r.core();
    assert_eq!(c.activate().unwrap_err().reason, "external_control");
    assert_eq!(c.hardware.read().unwrap()["target_rpm"], 2000);
}
#[test]
fn fan_late_manual_target_wins_even_if_it_equals_maximum() {
    struct CompetingController {
        peer: Box<dyn FanSystem>,
        target: PathBuf,
        rpm: i64,
        sleep_checks: u8,
    }
    impl FanSystem for CompetingController {
        fn service(&mut self) -> fan::FanResult<fan::Service> {
            self.peer.service()
        }
        fn downloads(&mut self) -> fan::FanResult<bool> {
            self.peer.downloads()
        }
        fn set_service(&mut self, active: bool) -> fan::FanResult<()> {
            self.peer.set_service(active)
        }
        fn sleeping(&mut self) -> fan::FanResult<bool> {
            self.sleep_checks += 1;
            if self.sleep_checks == 2 {
                assert_eq!(util::read_int(&self.target).unwrap(), 0);
                fs::write(&self.target, self.rpm.to_string()).unwrap();
                fs::write(self.target.with_file_name("external-write-ran"), "yes").unwrap();
            }
            self.peer.sleeping()
        }
    }
    for rpm in [3500, MAX_RPM] {
        let r = Root::new();
        let mut c = r.core();
        let target = c.hardware.path.join("fan1_target");
        c.system = Box::new(CompetingController {
            peer: r.peer(),
            target: target.clone(),
            rpm,
            sleep_checks: 0,
        });
        let result = c.activate();
        assert!(target.with_file_name("external-write-ran").is_file(), "competing write not injected");
        assert_eq!(util::read_int(&target).unwrap(), rpm, "takeover overwrote the competing writer");
        assert_eq!(result.unwrap_err().reason, "external_control");
        let mut recovered = r.core();
        recovered.record = util::bounded_json(&r.state().join("state.json"), 65_536).unwrap();
        assert_eq!(recovered.record["phase"], "conflict");
        assert_eq!(recovered.record["active"], false);
        recovered.restore(Some("owner_lost"), None).unwrap();
        assert_eq!(util::read_int(&target).unwrap(), rpm, "recovery overwrote the competing writer");
        assert_eq!(recovered.system.service().unwrap().active, "inactive");
    }
}
#[test]
fn fan_pending_job_is_not_completed_stop() {
    let r = Root::new();
    r.system_change(json!({"job":42}));
    let mut c = r.core();
    assert!(c.activate().is_err());
    assert_eq!(c.hardware.read().unwrap()["target_rpm"], 3500);
    assert_eq!(c.system.service().unwrap().active, "active");
}
#[test]
fn fan_failed_stop_keeps_original_os_owner() {
    let r = Root::new();
    r.system_change(json!({"stop_failure":true}));
    let mut c = r.core();
    assert!(c.activate().is_err());
    c.restore(Some("service_failed"), Some("stop failed"))
        .unwrap();
    assert_eq!(c.hardware.read().unwrap()["target_rpm"], 3500);
    assert_eq!(c.system.service().unwrap().active, "active");
    assert_eq!(c.record["phase"], "error");
}
#[test]
fn fan_partial_stop_recovers_before_target_cleared() {
    let r = Root::new();
    r.system_change(json!({"partial_stop":true}));
    let mut c = r.core();
    assert!(c.activate().is_err());
    assert_eq!(c.system.service().unwrap().active, "inactive");
    c.restore(Some("service_failed"), Some("partial stop"))
        .unwrap();
    assert_eq!(c.hardware.read().unwrap()["target_rpm"], 0);
    assert_eq!(c.system.service().unwrap().active, "active");
}
#[test]
fn fan_external_target_change_wins_over_cleanup() {
    let r = Root::new();
    let mut c = r.core();
    c.activate().unwrap();
    fs::write(c.hardware.path.join("fan1_target"), "2000").unwrap();
    assert!(!c.check().unwrap());
    c.restore(None, None).unwrap();
    assert_eq!(c.hardware.read().unwrap()["target_rpm"], 2000);
    assert_eq!(c.system.service().unwrap().active, "inactive");
    assert_eq!(c.record["phase"], "conflict");
}
#[test]
fn fan_external_os_restart_wins_even_same_target() {
    let r = Root::new();
    let mut c = r.core();
    c.activate().unwrap();
    r.system_change(json!({"active":true,"invocation":"external-owner"}));
    assert!(!c.check().unwrap());
    c.restore(None, None).unwrap();
    assert_eq!(c.hardware.read().unwrap()["target_rpm"], MAX_RPM);
    assert_eq!(c.system.service().unwrap().invocation, "external-owner");
    assert!(c.record["mode"].is_null());
}
#[test]
fn fan_new_download_owner_is_not_reset() {
    let r = Root::new();
    let mut c = r.core();
    c.activate().unwrap();
    r.system_change(json!({"downloads":true}));
    assert!(!c.check().unwrap());
    c.restore(None, None).unwrap();
    assert_eq!(c.hardware.read().unwrap()["target_rpm"], MAX_RPM);
    assert_eq!(c.record["reason"], "download_mode");
}
#[test]
fn fan_crash_after_write_before_journal_recovers() {
    let r = Root::new();
    let mut c = r.core();
    c.activate().unwrap();
    c.record["stage"] = json!("writing");
    c.record["mode"] = Value::Null;
    let mut recovered = r.core();
    recovered.record = c.record.clone();
    recovered.restore(Some("owner_lost"), None).unwrap();
    assert_eq!(recovered.hardware.read().unwrap()["target_rpm"], 0);
    assert_eq!(recovered.system.service().unwrap().active, "active");
}
#[test]
fn fan_os_restore_failure_falls_back_to_ec_and_reports_degraded() {
    let r = Root::new();
    let mut c = r.core();
    c.activate().unwrap();
    r.system_change(json!({"start_failure":true}));
    c.restore(None, None).unwrap();
    assert_eq!(c.hardware.read().unwrap()["target_rpm"], 0);
    assert_eq!(c.system.service().unwrap().active, "inactive");
    assert_eq!(c.record["reason"], "restore_degraded");
    assert!(
        c.record["error"]
            .as_str()
            .unwrap()
            .contains("EC automatic control restored")
    );
}
#[test]
fn fan_fault_blocks_and_zero_rpm_stall_restores() {
    let r = Root::new();
    let mut c = r.core();
    fs::write(c.hardware.path.join("fan1_fault"), "1").unwrap();
    assert_eq!(c.activate().unwrap_err().reason, "fan_fault");
    assert_eq!(c.hardware.read().unwrap()["target_rpm"], 3500);
    fs::write(c.hardware.path.join("fan1_fault"), "0").unwrap();
    c.activate().unwrap();
    fs::write(c.hardware.path.join("fan1_input"), "0").unwrap();
    c.running_since = Some(util::clock(libc::CLOCK_MONOTONIC) - 16.0);
    let e = c.check().unwrap_err();
    assert_eq!(e.reason, "fan_stalled");
    c.restore(Some(&e.reason), Some(&e.message)).unwrap();
    assert_eq!(c.hardware.read().unwrap()["target_rpm"], 0);
    assert_eq!(c.record["phase"], "error");
}
#[test]
fn fan_sleep_blocks_takeover_and_restores_maximum() {
    let r = Root::new();
    let mut c = r.core();
    r.system_change(json!({"sleeping":true}));
    assert_eq!(c.activate().unwrap_err().reason, "sleeping");
    assert_eq!(c.hardware.read().unwrap()["target_rpm"], 3500);
    r.system_change(json!({"sleeping":false}));
    c.activate().unwrap();
    r.system_change(json!({"sleeping":true}));
    c.restore(Some("sleeping"), None).unwrap();
    assert_eq!(c.hardware.read().unwrap()["target_rpm"], 0);
    assert_eq!(c.record["mode"], "automatic");
}
#[test]
fn fan_stale_cleanup_cannot_release_new_owner() {
    let r = Root::new();
    let mut c = r.core();
    c.activate().unwrap();
    fan::run_worker(
        &r.state(),
        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        &r.sys(),
        Path::new("/proc"),
        true,
    )
    .unwrap();
    assert_eq!(c.hardware.read().unwrap()["target_rpm"], MAX_RPM);
    c.restore(None, None).unwrap();
}
#[test]
fn fan_missing_ambiguous_and_invalid_readings_are_errors() {
    let r = Root::new();
    fs::create_dir(r.sys().join("class/hwmon/hwmon8")).unwrap();
    fs::write(r.sys().join("class/hwmon/hwmon8/name"), "steamdeck_hwmon").unwrap();
    assert!(FanHardware::new(&r.sys()).is_err());
    fs::remove_file(r.sys().join("class/hwmon/hwmon8/name")).unwrap();
    fs::write(r.hardware().path.join("fan1_input"), "unknown").unwrap();
    assert!(FanHardware::new(&r.sys()).is_err());
}
#[test]
fn sailing_complete_hysteresis_preserves_interval_direction() {
    let r = Root::new();
    let mut s = r.sailing();
    s.set_mode(true, 10, &sample(100.0, 75.0, "Not charging", "external"))
        .unwrap();
    assert_eq!(
        (s.snapshot()["phase"].clone(), r.charge()),
        (json!("waiting"), 70)
    );
    tick(&mut s, 101.0, 71.0, "Not charging", "external");
    assert_eq!(r.charge(), 70);
    tick(&mut s, 102.0, 70.0, "Charging", "external");
    for (t, p) in [(103.0, 71.0), (104.0, 75.0), (105.0, 79.0)] {
        tick(&mut s, t, p, "Charging", "external");
        assert_eq!(r.charge(), 80);
        assert_eq!(s.snapshot()["phase"], "charging");
    }
    tick(&mut s, 106.0, 80.0, "Not charging", "external");
    assert_eq!(r.charge(), 70);
    tick(&mut s, 107.0, 75.0, "Not charging", "external");
    assert_eq!(r.charge(), 70);
    s.close().unwrap();
}
#[test]
fn sailing_enabling_below_lower_charges_inside_waits() {
    for (p, phase, target) in [
        (69.0, "charging", 80),
        (70.0, "charging", 80),
        (71.0, "waiting", 70),
        (80.0, "waiting", 70),
    ] {
        let r = Root::new();
        let mut s = r.sailing();
        let view = s
            .set_mode(true, 10, &sample(100.0, p, "Not charging", "external"))
            .unwrap();
        assert_eq!(view["phase"], phase);
        assert_eq!(r.charge(), target);
        s.close().unwrap();
    }
}
#[test]
fn sailing_reconnect_inside_does_not_resume_interrupted_charge() {
    let r = Root::new();
    let mut s = r.sailing();
    s.set_mode(true, 10, &sample(100.0, 70.0, "Charging", "external"))
        .unwrap();
    tick(&mut s, 101.0, 75.0, "Charging", "external");
    tick(&mut s, 102.0, 75.0, "Discharging", "battery");
    tick(&mut s, 103.0, 75.0, "Not charging", "external");
    assert_eq!(s.snapshot()["phase"], "waiting");
    assert_eq!(r.charge(), 70);
    s.close().unwrap();
}
#[test]
fn sailing_disable_restores_and_guard_exits() {
    let r = Root::new();
    let mut s = r.sailing();
    s.set_mode(true, 10, &sample(100.0, 75.0, "Not charging", "external"))
        .unwrap();
    s.set_mode(false, 10, &sample(101.0, 75.0, "Not charging", "external"))
        .unwrap();
    assert_eq!(r.charge(), 80);
    assert_eq!(s.snapshot()["phase"], "disabled");
    assert_eq!(
        util::bounded_json(&s.directory.join("recovery.json"), 65536).unwrap()["active"],
        false
    );
    s.close().unwrap();
}
#[test]
fn sailing_native_change_wins_even_equal_to_owned_limit() {
    let r = Root::new();
    let mut s = r.sailing();
    s.set_mode(true, 10, &sample(100.0, 75.0, "Not charging", "external"))
        .unwrap();
    s.update_native(true, 70).unwrap();
    assert_eq!(r.charge(), 70);
    assert_eq!(s.snapshot()["enabled"], false);
    assert!(
        s.snapshot()["error"]
            .as_str()
            .unwrap()
            .contains("Steam charge settings changed")
    );
    s.close().unwrap();
}
#[test]
fn sailing_external_writer_wins_over_failure() {
    let r = Root::new();
    let mut s = r.sailing();
    s.set_mode(true, 10, &sample(100.0, 75.0, "Not charging", "external"))
        .unwrap();
    r.charge_write(85);
    let e = s
        .tick_inner(&sample(101.0, 75.0, "Not charging", "external"), false)
        .unwrap_err();
    assert!(e.0.contains("outside Sailing Mode"));
    s.fail(&e.0).unwrap();
    assert_eq!(r.charge(), 85);
    assert_eq!(s.snapshot()["enabled"], false);
    s.close().unwrap();
}
#[test]
fn sailing_lease_loss_pauses_and_fresh_report_resumes() {
    let r = Root::new();
    let mut s = r.sailing();
    s.set_mode(true, 10, &sample(100.0, 75.0, "Not charging", "external"))
        .unwrap();
    s.tick_inner(&sample(115.0, 75.0, "Not charging", "external"), false)
        .unwrap();
    assert_eq!(r.charge(), 80);
    assert_eq!(s.snapshot()["phase"], "paused");
    s.update_native(true, 80).unwrap();
    s.tick_inner(&sample(116.0, 75.0, "Not charging", "external"), false)
        .unwrap();
    assert_eq!(r.charge(), 70);
    s.close().unwrap();
}
#[test]
fn sailing_wake_requires_new_native_observation() {
    let r = Root::new();
    let mut s = r.sailing();
    s.set_mode(true, 10, &sample(100.0, 75.0, "Not charging", "external"))
        .unwrap();
    let mut after = sample(101.0, 75.0, "Not charging", "external");
    after["boottime"] = json!(401.0);
    s.tick_inner(&after, false).unwrap();
    assert_eq!(r.charge(), 80);
    assert_eq!(s.snapshot()["phase"], "paused");
    s.update_native(true, 80).unwrap();
    s.tick_inner(&after, false).unwrap();
    assert_eq!(r.charge(), 70);
    s.close().unwrap();
}
#[test]
fn sailing_charging_intent_survives_reload() {
    let r = Root::new();
    let mut s = r.sailing();
    s.set_mode(true, 10, &sample(100.0, 70.0, "Charging", "external"))
        .unwrap();
    tick(&mut s, 101.0, 75.0, "Charging", "external");
    s.close().unwrap();
    let mut s = r.sailing();
    s.tick_inner(&sample(101.0, 75.0, "Charging", "external"), false)
        .unwrap();
    assert_eq!(r.charge(), 80);
    assert_eq!(s.snapshot()["phase"], "charging");
    s.close().unwrap();
}
#[test]
fn sailing_hardware_response_timeout_is_failure() {
    let r = Root::new();
    let mut s = r.sailing();
    s.set_mode(true, 10, &sample(100.0, 70.0, "Not charging", "external"))
        .unwrap();
    s.now = 161.0;
    s.update_native(true, 80).unwrap();
    let e = s
        .tick_inner(&sample(161.0, 70.0, "Not charging", "external"), false)
        .unwrap_err();
    assert!(e.0.contains("within 60 seconds"));
    s.fail(&e.0).unwrap();
    assert_eq!(s.snapshot()["enabled"], false);
    assert_eq!(r.charge(), 80);
    s.close().unwrap();
}
#[test]
fn sailing_disabled_stale_and_invalid_ranges_keep_ownership() {
    let r = Root::new();
    let mut s = r.sailing();
    s.update_native(false, 80).unwrap();
    assert!(
        s.set_mode(true, 10, &sample(100.0, 75.0, "Not charging", "external"))
            .unwrap_err()
            .0
            .contains("Steam charge limiting")
    );
    s.update_native(true, 80).unwrap();
    s.now = 115.0;
    assert!(
        s.set_mode(true, 10, &sample(115.0, 75.0, "Not charging", "external"))
            .is_err()
    );
    assert_eq!(r.charge(), 80);
    s.update_native(true, 80).unwrap();
    s.set_mode(true, 10, &sample(115.0, 75.0, "Not charging", "external"))
        .unwrap();
    for delta in [0, 81, 61] {
        assert!(
            s.set_mode(
                true,
                delta,
                &sample(115.0, 75.0, "Not charging", "external")
            )
            .is_err()
        );
        assert_eq!(r.charge(), 70);
    }
    s.close().unwrap();
}
#[test]
fn sailing_delta_tracks_native_upper_and_persists() {
    let r = Root::new();
    let mut s = r.sailing();
    s.set_mode(false, 5, &sample(100.0, 80.0, "Charging", "external"))
        .unwrap();
    r.charge_write(90);
    s.update_native(true, 90).unwrap();
    s.set_mode(true, 5, &sample(100.0, 80.0, "Charging", "external"))
        .unwrap();
    assert_eq!(r.charge(), 90);
    s.tick_inner(&sample(101.0, 90.0, "Not charging", "external"), false)
        .unwrap();
    assert_eq!(r.charge(), 85);
    s.close().unwrap();
    let mut s = r.sailing();
    s.update_native(true, 90).unwrap();
    s.set_mode(true, 5, &sample(100.0, 90.0, "Not charging", "external"))
        .unwrap();
    assert_eq!(r.charge(), 85);
    assert_eq!(s.snapshot()["delta_percent"], 5);
    s.close().unwrap();
}
#[test]
fn sailing_legacy_lower_migrates_without_changing_interval() {
    for upper in [json!(80), Value::Null] {
        let r = Root::new();
        fs::create_dir(r.0.join("sailing")).unwrap();
        util::atomic_json(
            &r.0.join("sailing/settings.json"),
            &json!({"enabled":!upper.is_null(),"lower":73,"upper":upper,"phase":"waiting"}),
        )
        .unwrap();
        let mut s = r.sailing();
        assert_eq!(s.snapshot()["delta_percent"], 7);
        assert_eq!(s.snapshot()["lower_percent"], 73);
        s.set_mode(true, 7, &sample(100.0, 75.0, "Not charging", "external"))
            .unwrap();
        assert_eq!(r.charge(), 73);
        let saved = util::bounded_json(&s.directory.join("settings.json"), 65536).unwrap();
        assert!(saved.get("lower").is_none());
        assert_eq!(saved["delta"], 7);
        s.close().unwrap();
    }
}
#[test]
fn sailing_restart_waits_for_native_before_orphan_restore() {
    let r = Root::new();
    fs::create_dir(r.0.join("sailing")).unwrap();
    r.charge_write(70);
    util::atomic_json(
        &r.0.join("sailing/settings.json"),
        &json!({"enabled":true,"delta":10,"upper":80,"phase":"waiting"}),
    )
    .unwrap();
    util::atomic_json(&r.0.join("sailing/recovery.json"),&json!({"session":"previous-owner","active":true,"hardware":r.hardware().path.join("max_battery_charge_level"),"original":80,"owned":70,"pending":null,"native_changed":false})).unwrap();
    let mut s = Sailing::new(
        &r.0.join("sailing"),
        &r.sys(),
        Path::new("/proc"),
        Path::new("/native/fixture-core"),
    )
    .unwrap();
    assert_eq!(r.charge(), 70);
    assert!(s.orphan.is_some());
    s.update_native(true, 70).unwrap();
    assert_eq!(r.charge(), 70);
    assert_eq!(s.snapshot()["enabled"], false);
    let recovery = util::bounded_json(&s.directory.join("recovery.json"), 65536).unwrap();
    assert_eq!(recovery["native_changed"], true);
    assert_eq!(recovery["active"], false);
    s.close().unwrap();
}
#[test]
fn independent_sailing_guard_restores_dead_owner_and_stale_guard_cannot_write() {
    let r = Root::new();
    let d = r.state();
    r.charge_write(70);
    let session = "dddddddddddddddddddddddddddddddd";
    let record = json!({"session":session,"active":true,"hardware":r.hardware().path.join("max_battery_charge_level"),"original":80,"owned":70,"pending":null,"native_changed":false});
    util::atomic_json(&d.join("recovery.json"), &record).unwrap();
    let status = Command::new("/native/fixture-core")
        .args([
            "--sailing-guard",
            d.to_str().unwrap(),
            session,
            "2147483647",
            "dead-owner",
            "--sys-root",
            r.sys().to_str().unwrap(),
            "--proc-root",
            "/proc",
        ])
        .status()
        .unwrap();
    assert!(status.success());
    assert_eq!(r.charge(), 80);
    util::atomic_json(&d.join("recovery.json"), &record).unwrap();
    assert_eq!(
        sailing::restore_owned(&d, "stale-owner", &r.sys()).unwrap(),
        "released"
    );
    assert_eq!(r.charge(), 80);
    assert_eq!(
        util::bounded_json(&d.join("recovery.json"), 65536).unwrap(),
        record
    );
}
#[test]
fn independent_fan_worker_restores_after_owner_death_without_namespace_exit() {
    let r = Root::new();
    let mut owner = Command::new("/usr/bin/sleep")
        .arg("30")
        .stdin(Stdio::null())
        .spawn()
        .unwrap();
    let session = "cccccccccccccccccccccccccccccccc";
    let pid = owner.id();
    let start = sailing::owner_start(Path::new("/proc"), pid).unwrap();
    let record = json!({"session":session,"owner_pid":pid,"owner_start":start,"active":false,"available":true,"stage":"prepared","mode":null,"phase":"starting"});
    util::atomic_json(&r.state().join("state.json"), &record).unwrap();
    util::atomic_json(
        &r.state().join("heartbeat.json"),
        &json!({"session":session,"deadline":util::clock(libc::CLOCK_MONOTONIC)+10.0}),
    )
    .unwrap();
    let mut worker = Command::new("/native/fixture-core")
        .args([
            "--fan-worker",
            r.state().to_str().unwrap(),
            session,
            "--sys-root",
            r.sys().to_str().unwrap(),
            "--proc-root",
            "/proc",
        ])
        .stdin(Stdio::null())
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while util::bounded_json(&r.state().join("state.json"), 65536).unwrap()["ready"] != true {
        assert!(Instant::now() < deadline);
        assert!(worker.try_wait().unwrap().is_none());
        thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(r.hardware().read().unwrap()["target_rpm"], MAX_RPM);
    owner.kill().unwrap();
    owner.wait().unwrap();
    while worker.try_wait().unwrap().is_none() {
        if Instant::now() > deadline {
            worker.kill().unwrap();
            worker.wait().unwrap();
            panic!("worker failed to restore after owner death");
        }
        thread::sleep(Duration::from_millis(20));
    }
    assert!(worker.wait().unwrap().success());
    assert_eq!(r.hardware().read().unwrap()["target_rpm"], 0);
    let record = util::bounded_json(&r.state().join("state.json"), 65536).unwrap();
    assert_eq!(record["active"], false);
    assert_eq!(record["reason"], "owner_lost");
    assert_eq!(r.peer().service().unwrap().active, "active");
}

#[test]
fn fan_attribution_distinguishes_download_transition_failed_and_conservative_owner_hints() {
    let r = Root::new();
    let proc_dir = r.0.join("proc");
    fs::create_dir_all(&proc_dir).unwrap();
    for (dir, cmdline) in [
        ("not-a-pid", b"ignored ".as_slice()),
        ("101", b"".as_slice()),
        ("102", b"/usr/bin/python /usr/share/jupiter-fan-control/fancontrol.py --run ".as_slice()),
        ("103", b"/home/deck/homebrew/plugins/PowerTools/bin/powertools ".as_slice()),
        ("104", b"/home/deck/homebrew/plugins/SimpleDeckyTDP/main.py ".as_slice()),
    ] {
        fs::create_dir_all(proc_dir.join(dir)).unwrap();
        fs::write(proc_dir.join(dir).join("cmdline"), cmdline).unwrap();
    }
    assert_eq!(fan::detect_external_fan_owner(&proc_dir), None);
    fs::create_dir_all(proc_dir.join("201")).unwrap();
    fs::write(proc_dir.join("201/cmdline"), b"/usr/sbin/fancontrol ").unwrap();
    assert_eq!(fan::detect_external_fan_owner(&proc_dir), Some("fancontrol"));
    fs::create_dir_all(proc_dir.join("202")).unwrap();
    fs::write(
        proc_dir.join("202/cmdline"),
        b"/usr/bin/python3 /home/deck/homebrew/plugins/Fantastic/main.py ",
    )
    .unwrap();
    assert_eq!(fan::detect_external_fan_owner(&proc_dir), Some("fantastic"));

    assert!(!fan::parse_busctl_download_handles(""));
    assert!(!fan::parse_busctl_download_handles("a{su} 0\n"));
    assert!(fan::parse_busctl_download_handles("a{su} 1 \"steam\" 42\n"));

    let reading_manual = json!({"target_rpm": 2000, "actual_rpm": 1980, "fault": false});
    let reading_idle = json!({"target_rpm": 0, "actual_rpm": 1800, "fault": false});
    let reading_fault = json!({"target_rpm": 2000, "actual_rpm": 0, "fault": true});
    let svc = |active: &str, sub: &str, job: u64| fan::Service {
        active: active.into(),
        sub: sub.into(),
        job,
        invocation: String::new(),
    };

    let fault_view = fan::classify_fan_probe(&reading_fault, &svc("active", "running", 0), true, &proc_dir);
    assert_eq!((fault_view["phase"].as_str(), fault_view["reason"].as_str()), (Some("error"), Some("fan_fault")));

    let dl_view = fan::classify_fan_probe(&reading_manual, &svc("inactive", "dead", 0), true, &proc_dir);
    assert_eq!((dl_view["phase"].as_str(), dl_view["reason"].as_str()), (Some("conflict"), Some("download_mode")));
    assert!(dl_view["owner_hint"].is_null());

    let failed_view = fan::classify_fan_probe(&reading_manual, &svc("failed", "failed", 0), false, &proc_dir);
    assert_eq!((failed_view["phase"].as_str(), failed_view["reason"].as_str()), (Some("error"), Some("service_failed")));

    let trans_job = fan::classify_fan_probe(&reading_manual, &svc("active", "running", 7), false, &proc_dir);
    assert_eq!((trans_job["phase"].as_str(), trans_job["reason"].as_str()), (Some("conflict"), Some("service_transition")));

    let trans_deact = fan::classify_fan_probe(&reading_manual, &svc("deactivating", "stop-post", 0), false, &proc_dir);
    assert_eq!((trans_deact["phase"].as_str(), trans_deact["reason"].as_str()), (Some("conflict"), Some("service_transition")));

    let auto_os = fan::classify_fan_probe(&reading_manual, &svc("active", "running", 0), false, &proc_dir);
    assert_eq!((auto_os["phase"].as_str(), auto_os["mode"].as_str()), (Some("automatic"), Some("automatic")));

    let auto_ec = fan::classify_fan_probe(&reading_idle, &svc("inactive", "dead", 0), false, &proc_dir);
    assert_eq!((auto_ec["phase"].as_str(), auto_ec["mode"].as_str()), (Some("automatic"), Some("automatic")));

    let ext_view = fan::classify_fan_probe(&reading_manual, &svc("inactive", "dead", 0), false, &proc_dir);
    assert_eq!(
        (ext_view["phase"].as_str(), ext_view["reason"].as_str(), ext_view["owner_hint"].as_str()),
        (Some("conflict"), Some("external_control"), Some("fantastic"))
    );
}

#[test]
fn fan_controller_conflict_releases_session_and_recovers_automatically_on_probe() {
    let r = Root::new();
    let proc_dir = r.0.join("proc");
    fs::create_dir_all(proc_dir.join("301")).unwrap();
    fs::write(
        proc_dir.join("301/cmdline"),
        b"python3 /home/deck/homebrew/plugins/Fantastic/main.py ",
    )
    .unwrap();

    // Start in download mode: probe and failed set_mode("maximum") must both report download_mode
    // and clear self.session so subsequent status() auto-recovers once download_mode ends.
    r.system_change(json!({"active": false, "downloads": true}));
    fs::write(r.hardware().path.join("fan1_target"), "2000").unwrap();
    let mut ctl = fan::FanController::new(
        &r.state(),
        &r.sys(),
        &proc_dir,
        Path::new("/native/fixture-core"),
    )
    .unwrap();
    let initial = ctl.status().unwrap();
    assert_eq!((initial["phase"].as_str(), initial["reason"].as_str()), (Some("conflict"), Some("download_mode")));

    let refused = ctl.set_mode("maximum").unwrap();
    assert_eq!((refused["phase"].as_str(), refused["reason"].as_str()), (Some("conflict"), Some("download_mode")));
    assert!(ctl.session.is_none());

    // Switch to external manual control (Fantastic running, downloads ended) and advance >2s
    r.system_change(json!({"active": false, "downloads": false}));
    fs::write(r.hardware().path.join("fan1_target"), "4200").unwrap();
    thread::sleep(Duration::from_millis(2050));
    let ext = ctl.status().unwrap();
    assert_eq!(
        (ext["phase"].as_str(), ext["reason"].as_str(), ext["owner_hint"].as_str()),
        (Some("conflict"), Some("external_control"), Some("fantastic"))
    );

    // External owner releases fan back to OS automatic -> next >2s status() auto-recovers!
    r.system_change(json!({"active": true, "downloads": false}));
    fs::write(r.hardware().path.join("fan1_target"), "0").unwrap();
    thread::sleep(Duration::from_millis(2050));
    let recovered = ctl.status().unwrap();
    assert_eq!((recovered["phase"].as_str(), recovered["mode"].as_str()), (Some("automatic"), Some("automatic")));
    ctl.close().unwrap();
}
