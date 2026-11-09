//! Durable charge-end state, with the same recorder/restart inputs as the old tests.
use crate::parity_tests::*;
use serde_json::{Value, json};
fn observe(r: &mut crate::recorder::Recorder, t: f64, state: &str, supply: &str, changes: Value) {
    let mut s = sample(t);
    s["battery_state"] = json!(state);
    s["supply"] = json!(supply);
    s.as_object_mut()
        .unwrap()
        .extend(changes.as_object().unwrap().clone());
    r.ingest(&s, &[], &json!({})).unwrap();
}
#[test]
fn confirmed_charge_end_is_not_unplug_and_survives_recorder_restart() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    for (t, state, supply) in [
        (0.0, "Charging", "external"),
        (1.0, "Full", "external"),
        (2.0, "Full", "battery"),
        (3.0, "Discharging", "battery"),
    ] {
        observe(&mut r, t, state, supply, json!({}));
    }
    let result = r.charging.status(1004.0, "Discharging", true);
    near(&result["ended_at"], 1001.0);
    near(&result["elapsed_seconds"], 3.0);
    r.close().unwrap();
    r.start().unwrap();
    observe(&mut r, 4.0, "Discharging", "battery", json!({}));
    let result = r.charging.status(1005.0, "Discharging", true);
    near(&result["ended_at"], 1001.0);
    near(&result["elapsed_seconds"], 4.0);
    r.close().unwrap();
}
#[test]
fn missing_charge_unknown_transition_and_gap_cannot_invent_end() {
    for gap in [false, true] {
        let root = Root::new();
        let mut r = root.recorder(MAX);
        observe(&mut r, 0.0, "Full", "external", json!({}));
        assert!(r.charging.status(1001.0, "Full", true)["ended_at"].is_null());
        observe(&mut r, 1.0, "Charging", "external", json!({}));
        if gap {
            observe(&mut r, 11.0, "Full", "external", json!({}));
            assert!(r.charging.status(1012.0, "Full", true)["ended_at"].is_null());
        } else {
            observe(&mut r, 2.0, "Unknown", "external", json!({}));
            observe(&mut r, 3.0, "Discharging", "battery", json!({}));
            let result = r.charging.status(1004.0, "Discharging", true);
            assert!(result["elapsed_seconds"].is_null());
            assert!(result["ended_at"].is_null());
        }
        r.close().unwrap();
    }
}
#[test]
fn sampling_gap_after_confirmed_end_keeps_elapsed_but_sleep_does_not() {
    for sleep in [false, true] {
        let root = Root::new();
        let mut r = root.recorder(MAX);
        observe(&mut r, 0.0, "Charging", "external", json!({}));
        observe(&mut r, 1.0, "Full", "external", json!({}));
        if sleep {
            observe(
                &mut r,
                2.0,
                "Discharging",
                "battery",
                json!({"boottime":132}),
            );
            let result = r.charging.status(1003.0, "Discharging", true);
            near(&result["ended_at"], 1001.0);
            assert!(result["elapsed_seconds"].is_null());
            assert_eq!(result["reason"], "suspend");
        } else {
            observe(&mut r, 10.0, "Discharging", "battery", json!({}));
            let result = r.charging.status(1011.0, "Discharging", true);
            near(&result["ended_at"], 1001.0);
            near(&result["elapsed_seconds"], 10.0);
            assert!(result["reason"].is_null());
            observe(&mut r, 11.0, "Charging", "external", json!({}));
            observe(&mut r, 12.0, "Not charging", "external", json!({}));
            near(
                &r.charging.status(1013.0, "Not charging", true)["elapsed_seconds"],
                1.0,
            );
        }
        r.close().unwrap();
    }
}
#[test]
fn stale_clock_and_ahead_live_state_hide_unreliable_duration() {
    let root = Root::new();
    let mut r = root.recorder(MAX);
    observe(&mut r, 0.0, "Charging", "external", json!({}));
    let live = r.charging.status(1001.0, "Full", true);
    assert!(live["elapsed_seconds"].is_null());
    assert_eq!(live["reason"], "charge_end_unobserved");
    observe(&mut r, 1.0, "Full", "external", json!({}));
    let live = r.charging.status(1002.0, "Unknown", true);
    near(&live["ended_at"], 1001.0);
    assert!(live["elapsed_seconds"].is_null());
    assert_eq!(live["reason"], "battery_state_unknown");
    assert!(r.charging.status(1012.0, "Full", true)["elapsed_seconds"].is_null());
    observe(
        &mut r,
        2.0,
        "Discharging",
        "battery",
        json!({"timestamp":1010}),
    );
    let result = r.charging.status(1011.0, "Discharging", true);
    assert!(result["elapsed_seconds"].is_null());
    assert_eq!(result["reason"], "clock_discontinuity");
    r.close().unwrap();
}
