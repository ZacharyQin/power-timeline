use crate::{
    hid_watch::{
        BTN_A, BTN_B, BTN_DD, BTN_DL, BTN_DR, BTN_DU, BTN_L1, BTN_L3, BTN_L4, BTN_L5, BTN_LS_CAP,
        BTN_MENU, BTN_QAM, BTN_R1, BTN_R3, BTN_R4, BTN_R5, BTN_RS_CAP, BTN_STEAM, BTN_VIEW, BTN_X,
        BTN_Y, HapticKind, HapticSide, HidLiveState, HidWatchService, PadFilter,
        build_haptic_feature_report, detect_pad_haptics, find_deck_hidraw, find_evdev_gamepad, is_deck_hid_uevent,
        parse_deck_report, quantize_pad, quantize_stick, quantize_trigger,
    },
    util,
};
use serde_json::Value;
use std::{
    ffi::CString,
    fs::{self, OpenOptions},
    io::Write,
    os::unix::ffi::OsStrExt,
    path::PathBuf,
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};

struct TempHid(PathBuf);
impl TempHid {
    fn new(tag: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "pt-hid-{tag}-{}",
            util::uuid().unwrap_or_else(|_| "test".into())
        ));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
    fn write(&self, rel: &str, data: impl AsRef<[u8]>) -> PathBuf {
        let p = self.0.join(rel);
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(&p, data).unwrap();
        p
    }
}
impl Drop for TempHid {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn make_report(
    lo: u32,
    hi: u32,
    lp: (i16, i16),
    rp: (i16, i16),
    l2: u16,
    r2: u16,
    ls: (i16, i16),
    rs: (i16, i16),
) -> [u8; 64] {
    let mut pkt = [0u8; 64];
    pkt[0] = 0x01;
    pkt[1] = 0x00;
    pkt[2] = 0x09;
    pkt[3] = 0x38;
    pkt[8..12].copy_from_slice(&lo.to_le_bytes());
    pkt[12..16].copy_from_slice(&hi.to_le_bytes());
    pkt[16..18].copy_from_slice(&lp.0.to_le_bytes());
    pkt[18..20].copy_from_slice(&lp.1.to_le_bytes());
    pkt[20..22].copy_from_slice(&rp.0.to_le_bytes());
    pkt[22..24].copy_from_slice(&rp.1.to_le_bytes());
    pkt[44..46].copy_from_slice(&l2.to_le_bytes());
    pkt[46..48].copy_from_slice(&r2.to_le_bytes());
    pkt[48..50].copy_from_slice(&ls.0.to_le_bytes());
    pkt[50..52].copy_from_slice(&ls.1.to_le_bytes());
    pkt[52..54].copy_from_slice(&rs.0.to_le_bytes());
    pkt[54..56].copy_from_slice(&rs.1.to_le_bytes());
    pkt
}

#[test]
fn report_parser_maps_all_buttons_sticks_pads_and_triggers() {
    assert_eq!(parse_deck_report(&[0u8; 10]), None);
    assert_eq!(parse_deck_report(&[0u8; 64]), None);

    // Deadzones & quantization
    assert_eq!(quantize_stick(1000, false), 0);
    assert_eq!(quantize_stick(32767, false), 12);
    assert_eq!(quantize_stick(32767, true), -12);
    assert_eq!(quantize_pad(-32768, false), 0);
    assert_eq!(quantize_pad(32767, false), 11);
    assert_eq!(quantize_pad(32767, true), 0);
    assert_eq!(quantize_trigger(500), 0);
    assert_eq!(quantize_trigger(16384), 50);
    assert_eq!(quantize_trigger(32767), 100);

    // All buttons pressed simultaneously + stick & pad active
    let all_lo: u32 = 0x0000_0004
        | 0x0000_0008
        | 0x0000_0010
        | 0x0000_0020
        | 0x0000_0040
        | 0x0000_0080
        | 0x0000_0100
        | 0x0000_0200
        | 0x0000_0400
        | 0x0000_0800
        | 0x0000_1000
        | 0x0000_2000
        | 0x0000_4000
        | 0x0000_8000
        | 0x0001_0000
        | 0x0002_0000
        | 0x0004_0000
        | 0x0008_0000
        | 0x0010_0000
        | 0x0040_0000
        | 0x0400_0000;
    let all_hi: u32 = 0x0000_0200 | 0x0000_0400 | 0x0000_4000 | 0x0000_8000 | 0x0004_0000;
    let pkt = make_report(
        all_lo,
        all_hi,
        (-32768, 32767),
        (32767, -32768),
        24575,
        16384,
        (32767, 32767),
        (-32768, -32768),
    );
    let st = parse_deck_report(&pkt).unwrap();
    let expected_mask = BTN_A
        | BTN_B
        | BTN_X
        | BTN_Y
        | BTN_DU
        | BTN_DD
        | BTN_DL
        | BTN_DR
        | BTN_L1
        | BTN_R1
        | BTN_L3
        | BTN_R3
        | BTN_L4
        | BTN_L5
        | BTN_R4
        | BTN_R5
        | BTN_LS_CAP
        | BTN_RS_CAP
        | BTN_VIEW
        | BTN_MENU
        | BTN_STEAM
        | BTN_QAM;
    assert_eq!(st.buttons, expected_mask);
    assert!(st.lp_touched && st.lp_pressed);
    assert!(st.rp_touched && st.rp_pressed);
    assert_eq!((st.lp_x_cell, st.lp_y_cell), (0, 0));
    assert_eq!((st.rp_x_cell, st.rp_y_cell), (11, 11));
    assert_eq!((st.ls_x_step, st.ls_y_step), (12, -12));
    assert_eq!((st.rs_x_step, st.rs_y_step), (-12, 12));
    assert_eq!((st.l2_pct, st.r2_pct), (75, 50));

    let j = st.to_json();
    assert_eq!(j["ls_x"], 1.0);
    assert_eq!(j["ls_y"], -1.0);
    assert_eq!(j["l2"], 75);
    assert_eq!(j["r2"], 50);
    assert_eq!(j["lp_x"], 0.08);
    assert_eq!(j["rp_x"], 0.92);

    // Idle report produces zeroed neutral state
    let idle = parse_deck_report(&make_report(0, 0, (0, 0), (0, 0), 0, 0, (0, 0), (0, 0))).unwrap();
    assert_eq!(idle.buttons, 0);
    assert!(!idle.lp_touched && !idle.rp_touched);
    assert_eq!(idle.ls_x_step, 0);
    assert_eq!(idle.l2_pct, 0);
}

#[test]
fn device_discovery_prefers_interface_02_and_rejects_other_hid() {
    assert!(is_deck_hid_uevent("DRIVER=hid-steam\nHID_ID=0003:000028DE:00001205\n"));
    assert!(!is_deck_hid_uevent("HID_ID=0003:0000054C:00000CE6\n"));

    let tree = TempHid::new("disc");
    let sys = tree.0.join("sys");
    let dev = tree.0.join("dev");
    fs::create_dir_all(&dev).unwrap();

    // Unrelated mouse on hidraw0
    tree.write("sys/class/hidraw/hidraw0/device/uevent", "HID_ID=0003:00001532:000000C1\n");
    tree.write("dev/hidraw0", "");

    // Deck interface 01 on hidraw1 (fallback)
    tree.write("sys/class/hidraw/hidraw1/device/uevent", "HID_ID=0003:000028DE:00001205\n");
    tree.write("sys/class/hidraw/hidraw1/device/bInterfaceNumber", "01\n");
    tree.write("dev/hidraw1", "");
    assert_eq!(find_deck_hidraw(&sys, &dev), Some(dev.join("hidraw1")));

    // Deck interface 02 on hidraw2 (preferred!)
    tree.write("sys/class/hidraw/hidraw2/device/uevent", "HID_ID=0003:000028DE:00001205\n");
    tree.write("sys/class/hidraw/hidraw2/device/bInterfaceNumber", "02\n");
    tree.write("dev/hidraw2", "");
    assert_eq!(find_deck_hidraw(&sys, &dev), Some(dev.join("hidraw2")));
}

#[test]
fn hid_watch_service_streams_dirty_reports_and_stops_cleanly() {
    let tree = TempHid::new("fifo");
    let sys = tree.0.join("sys");
    let dev = tree.0.join("dev");
    fs::create_dir_all(&dev).unwrap();

    // Missing device -> graceful available=false
    let svc = HidWatchService::new(sys.clone(), dev.clone());
    let events: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let emit_ref = events.clone();
    let emit: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(move |v| {
        emit_ref.lock().unwrap().push(v);
    });
    let res = svc.set_enabled(true, None, emit.clone());
    assert_eq!(res["enabled"], false);
    assert_eq!(res["available"], false);

    // Create a POSIX FIFO as synthetic /dev/hidraw2
    let fifo = dev.join("hidraw2");
    let c_fifo = CString::new(fifo.as_os_str().as_bytes()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(c_fifo.as_ptr(), 0o600) }, 0);
    tree.write("sys/class/hidraw/hidraw2/device/uevent", "HID_ID=0003:000028DE:00001205\n");
    tree.write("sys/class/hidraw/hidraw2/device/bInterfaceNumber", "02\n");

    // Open write side in O_RDWR so reader doesn't immediately see EOF before we write
    let mut writer = OpenOptions::new().read(true).write(true).open(&fifo).unwrap();
    let started = svc.set_enabled(true, None, emit.clone());
    assert_eq!(started["enabled"], true);
    assert_eq!(started["available"], true);
    // Idempotent second enable
    assert_eq!(svc.set_enabled(true, None, emit.clone())["enabled"], true);

    // Live toggle haptics on running watcher without restart
    assert_eq!(svc.set_enabled(true, Some(false), emit.clone())["haptics"], false);
    assert_eq!(svc.set_enabled(true, Some(true), emit.clone())["haptics"], true);

    // Write duplicate report (A + LS_CAP) -> Dirty-Only should emit once!
    let pkt_a = make_report(0x0000_0080, 0x0000_4000, (0, 0), (0, 0), 0, 0, (0, 0), (0, 0));
    writer.write_all(&pkt_a).unwrap();
    writer.write_all(&pkt_a).unwrap();
    writer.flush().unwrap();
    thread::sleep(Duration::from_millis(80));

    // Touch left & right pads, then step right -> exercises PadFilter & haptic dispatch path
    let pkt_touch = make_report(0x0008_0000 | 0x0010_0000, 0, (0, 0), (0, 0), 0, 0, (0, 0), (0, 0));
    writer.write_all(&pkt_touch).unwrap();
    writer.flush().unwrap();
    thread::sleep(Duration::from_millis(40));
    let pkt_step = make_report(0x0008_0000 | 0x0010_0000, 0, (16000, 0), (-16000, 0), 0, 0, (0, 0), (0, 0));
    writer.write_all(&pkt_step).unwrap();
    writer.flush().unwrap();
    thread::sleep(Duration::from_millis(50));

    // Disable -> should stop watcher cleanly and emit neutral idle reset!
    let stopped = svc.set_enabled(false, None, emit);
    assert_eq!(stopped["enabled"], false);
    svc.close();
    drop(writer);

    let captured = events.lock().unwrap();
    assert!(captured.len() >= 2, "expected active + idle reset, got {:?}", *captured);
    assert_eq!(captured[0]["buttons"], (BTN_A | BTN_LS_CAP) as u64);
    assert_eq!(captured.last().unwrap(), &HidLiveState::default().to_json());
}

#[test]
fn pad_filter_eliminates_resting_boundary_jitter_and_steps_cleanly() {
    let to_raw = |cell: f64| -> i16 {
        ((cell / 11.0) * 65535.0 - 32768.0).round().clamp(-32768.0, 32767.0) as i16
    };
    let mut f = PadFilter::default();

    // Initial touch near the 5/6 boundary (5.49) snaps to cell 5
    assert_eq!(f.update(true, to_raw(5.49), to_raw(5.50)), (5, 6));

    // Involuntary finger tremor oscillating across old boundary 5.35..5.65 must NOT bounce
    for pos in [5.62, 5.41, 5.66, 5.38, 5.60, 5.45, 5.68, 5.48] {
        let (cx, _) = f.update(true, to_raw(pos), to_raw(5.50));
        assert_eq!(cx, 5, "resting tremor at {pos} should stay locked on cell 5");
    }

    // Deliberate movement past 5.78 steps cleanly to cell 6
    let mut cx = 5;
    for _ in 0..6 {
        cx = f.update(true, to_raw(5.90), to_raw(5.50)).0;
    }
    assert_eq!(cx, 6);

    // Tremor around the new boundary (5.45..5.95) must stay locked on cell 6 (no bounce back to 5)
    for pos in [5.55, 5.85, 5.45, 5.70, 5.50] {
        let (c, _) = f.update(true, to_raw(pos), to_raw(5.50));
        assert_eq!(c, 6, "post-step tremor at {pos} should stay locked on cell 6");
    }

    // Deliberate reverse past 5.22 steps cleanly back to cell 5
    for _ in 0..6 {
        cx = f.update(true, to_raw(5.05), to_raw(5.50)).0;
    }
    assert_eq!(cx, 5);

    // Fast flick (> 1.6 cells) jumps cleanly in one frame
    assert_eq!(f.update(true, to_raw(9.9), to_raw(1.0)), (10, 10));

    // Lift resets to center and next touch snaps immediately to new coordinate
    assert_eq!(f.update(false, 0, 0), (5, 5));
    assert_eq!(f.update(true, to_raw(1.0), to_raw(10.0)), (1, 1));
}

#[test]
fn pad_haptics_reports_and_transitions_match_deck_protocol() {
    let light_l = build_haptic_feature_report(HapticSide::Left, HapticKind::TouchLight);
    assert_eq!(light_l[0], 0x00);
    assert_eq!(light_l[1], 0xEA);
    assert_eq!(light_l[2], 19);
    assert_eq!(light_l[3], 0); // Left
    assert_eq!(light_l[4], 1); // TICK
    assert_eq!(light_l[5], 1); // SHORT
    assert_eq!(light_l[6] as i8, -12);

    let step_r = build_haptic_feature_report(HapticSide::Right, HapticKind::StepClick);
    assert_eq!(step_r[1], 0xEA);
    assert_eq!(step_r[3], 1); // Right
    assert_eq!(step_r[4], 1); // TICK (low intensity)
    assert_eq!(step_r[5], 1); // SHORT
    assert_eq!(step_r[6] as i8, -4);

    let idle = HidLiveState::default();
    let touch_l = HidLiveState { lp_touched: true, lp_x_cell: 5, lp_y_cell: 5, ..idle };
    let hold_l = touch_l;
    let step_l = HidLiveState { lp_x_cell: 6, ..touch_l };
    let both_touch_r = HidLiveState { rp_touched: true, rp_x_cell: 3, rp_y_cell: 4, ..step_l };
    let step_r_state = HidLiveState { rp_y_cell: 5, ..both_touch_r };

    assert_eq!(detect_pad_haptics(&idle, &touch_l), (Some(HapticKind::TouchLight), None));
    assert_eq!(detect_pad_haptics(&touch_l, &hold_l), (None, None));
    assert_eq!(detect_pad_haptics(&hold_l, &step_l), (Some(HapticKind::StepClick), None));
    assert_eq!(detect_pad_haptics(&step_l, &both_touch_r), (None, Some(HapticKind::TouchLight)));
    assert_eq!(detect_pad_haptics(&both_touch_r, &step_r_state), (None, Some(HapticKind::StepClick)));
    assert_eq!(detect_pad_haptics(&step_r_state, &idle), (None, None));
}

fn make_evdev_pkt(ev_type: u16, code: u16, value: i32) -> [u8; 24] {
    let mut pkt = [0u8; 24];
    pkt[16..18].copy_from_slice(&ev_type.to_le_bytes());
    pkt[18..20].copy_from_slice(&code.to_le_bytes());
    pkt[20..24].copy_from_slice(&value.to_le_bytes());
    pkt
}

#[test]
fn evdev_gamepad_fallback_discovers_and_streams_buttons_sticks_and_triggers() {
    let tree = TempHid::new("evdev");
    let sys = tree.0.join("sys");
    let dev = tree.0.join("dev");
    fs::create_dir_all(dev.join("input")).unwrap();

    // Virtual Steam pad on event0 must be ignored
    tree.write("sys/class/input/event0/device/name", "Microsoft X-Box 360 pad 0\n");
    tree.write("sys/class/input/event0/device/capabilities/ev", "b\n");
    tree.write("sys/class/input/event0/device/capabilities/key", "7fdb000000000000 0 0 0 0\n");
    tree.write("dev/input/event0", "");
    assert_eq!(find_evdev_gamepad(&sys, &dev), None);

    // Real handheld XInput evdev pad (MSI Claw / ROG Ally style) on event3
    let fifo = dev.join("input/event3");
    let c_fifo = CString::new(fifo.as_os_str().as_bytes()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(c_fifo.as_ptr(), 0o600) }, 0);
    tree.write("sys/class/input/event3/device/name", "MSI Claw A1M Controller\n");
    tree.write("sys/class/input/event3/device/capabilities/ev", "b\n");
    tree.write("sys/class/input/event3/device/capabilities/key", "7fdb000000000000 0 0 0 0\n");
    tree.write("sys/class/input/event3/device/capabilities/abs", "3003f\n");
    assert_eq!(find_evdev_gamepad(&sys, &dev), Some(fifo.clone()));

    let mut writer = OpenOptions::new().read(true).write(true).open(&fifo).unwrap();
    let svc = HidWatchService::new(sys, dev);
    let events: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let emit_ref = events.clone();
    let emit: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(move |v| {
        emit_ref.lock().unwrap().push(v);
    });

    let started = svc.set_enabled(true, None, emit.clone());
    assert_eq!(started["enabled"], true);
    assert_eq!(started["available"], true);

    // Press A (0x130), L1 (0x136), M1 (0x2c0), hat left (-1), LS_X=+32767, L2=255 + SYN_REPORT
    let mut batch = Vec::new();
    batch.extend_from_slice(&make_evdev_pkt(0x01, 0x130, 1));
    batch.extend_from_slice(&make_evdev_pkt(0x01, 0x136, 1));
    batch.extend_from_slice(&make_evdev_pkt(0x01, 0x2c0, 1));
    batch.extend_from_slice(&make_evdev_pkt(0x03, 0x10, -1));
    batch.extend_from_slice(&make_evdev_pkt(0x03, 0x00, 32767));
    batch.extend_from_slice(&make_evdev_pkt(0x03, 0x02, 255));
    batch.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
    writer.write_all(&batch).unwrap();
    writer.flush().unwrap();
    thread::sleep(Duration::from_millis(80));

    let stopped = svc.set_enabled(false, None, emit);
    assert_eq!(stopped["enabled"], false);
    assert_eq!(stopped["available"], true);
    svc.close();
    drop(writer);

    let captured = events.lock().unwrap();
    assert!(captured.len() >= 2, "expected active evdev frame + idle reset, got {:?}", *captured);
    assert_eq!(captured[0]["buttons"], (BTN_A | BTN_L1 | BTN_L4 | BTN_DL) as u64);
    assert_eq!(captured[0]["ls_x"], 1.0);
    assert_eq!(captured[0]["l2"], 100);
    assert_eq!(captured.last().unwrap(), &HidLiveState::default().to_json());
}

#[test]
fn evdev_mapping_covers_all_keys_axes_hats_filters_and_eof() {
    use crate::hid_watch::run_evdev_watch_loop;
    use std::sync::atomic::AtomicBool;
    let tree = TempHid::new("evdev-full");
    let sys = tree.0.join("sys");
    let dev = tree.0.join("dev");
    fs::create_dir_all(dev.join("input")).unwrap();

    // Non-event entry, virtual device, missing capabilities, and missing /dev node are skipped
    tree.write("sys/class/input/mice/device/name", "Mice
");
    tree.write("sys/class/input/event0/device/name", "Steam Virtual Gamepad
");
    tree.write("sys/class/input/event1/device/name", "Keyboard
");
    tree.write("sys/class/input/event1/device/capabilities/ev", "
");
    tree.write("sys/class/input/event1/device/capabilities/key", "0
");
    tree.write("sys/class/input/event2/device/name", "Ghost Button Pad
");
    tree.write("sys/class/input/event2/device/capabilities/ev", "2
");
    tree.write("sys/class/input/event2/device/capabilities/key", "2000000000000 0 0 0 0
");

    // Low-score button-only device on flat /dev/event4 vs higher-score ROG Ally pad on /dev/input/event5
    tree.write("sys/class/input/event4/device/name", "Plain Buttons
");
    tree.write("sys/class/input/event4/device/capabilities/ev", "2
");
    tree.write("sys/class/input/event4/device/capabilities/key", "2000000000000 0 0 0 0
");
    tree.write("dev/event4", "");
    assert_eq!(find_evdev_gamepad(&sys, &dev), Some(dev.join("event4")));

    let fifo = dev.join("input/event5");
    let c_fifo = CString::new(fifo.as_os_str().as_bytes()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(c_fifo.as_ptr(), 0o600) }, 0);
    tree.write("sys/class/input/event5/device/name", "ASUS ROG Ally Gamepad
");
    tree.write("sys/class/input/event5/device/capabilities/ev", "b
");
    tree.write("sys/class/input/event5/device/capabilities/key", "7fdb000000000000 0 0 0 0
");
    tree.write("sys/class/input/event5/device/capabilities/abs", "3003f
");

    // Another lower-score device event6 does not displace event5
    tree.write("sys/class/input/event6/device/name", "Plain Pad 2
");
    tree.write("sys/class/input/event6/device/capabilities/ev", "2
");
    tree.write("sys/class/input/event6/device/capabilities/key", "1000000000000 0 0 0 0
");
    tree.write("dev/event6", "");
    assert_eq!(find_evdev_gamepad(&sys, &dev), Some(fifo.clone()));

    let mut writer = OpenOptions::new().write(true).read(true).open(&fifo).unwrap();
    let stop = AtomicBool::new(false);
    let events: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let emit_ref = events.clone();
    let reader_fifo = fifo.clone();
    let handle = thread::spawn(move || {
        let emit = move |v: Value| {
            emit_ref.lock().unwrap().push(v);
        };
        run_evdev_watch_loop(&reader_fifo, &stop, &emit);
    });

    // Exercise every EV_KEY arm (press + release), EV_ABS arm (active + deadzone), hat +/-/0, and split packet carry
    let all_keys: &[u16] = &[
        0x130, 0x131, 0x132, 0x133, 0x134, 0x135, 0x136, 0x137, 0x138, 0x139,
        0x13a, 0x13b, 0x13c, 0x13d, 0x13e, 0x220, 0x221, 0x222, 0x223,
        0x2c0, 0x2c1, 0x2c2, 0x2c3, 0x199,
    ];
    let mut press_batch = Vec::new();
    for &k in all_keys {
        press_batch.extend_from_slice(&make_evdev_pkt(0x01, k, 1));
    }
    for &(axis, val) in &[
        (0x00u16, -32768), (0x01, 32767), (0x03, -24000), (0x04, 24000),
        (0x02, 200), (0x05, 180), (0x0a, 255), (0x09, 128),
        (0x10, 1), (0x11, -1), (0x11, 1), (0x28, 99),
    ] {
        press_batch.extend_from_slice(&make_evdev_pkt(0x03, axis, val));
    }
    press_batch.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));

    // Write with a partial 10-byte split to cover carry buffering
    writer.write_all(&press_batch[..10]).unwrap();
    writer.flush().unwrap();
    thread::sleep(Duration::from_millis(25));
    writer.write_all(&press_batch[10..]).unwrap();
    writer.flush().unwrap();
    thread::sleep(Duration::from_millis(45));

    // Release keys, return axes to deadzone/zero, leaving R1 pressed so EOF emits final idle reset
    let mut rel_batch = Vec::new();
    for &k in all_keys {
        if k != 0x137 {
            rel_batch.extend_from_slice(&make_evdev_pkt(0x01, k, 0));
        }
    }
    for &(axis, val) in &[
        (0x00u16, 0), (0x01, 100), (0x03, 0), (0x04, 0),
        (0x02, 2), (0x05, 0), (0x10, 0), (0x11, 0),
    ] {
        rel_batch.extend_from_slice(&make_evdev_pkt(0x03, axis, val));
    }
    rel_batch.extend_from_slice(&make_evdev_pkt(0x00, 0x00, 0));
    writer.write_all(&rel_batch).unwrap();
    writer.flush().unwrap();
    thread::sleep(Duration::from_millis(45));

    // Close writer (open only writer-side? No, writer opened read+write, so reopen non-exist test & stop via atomic or real pipe EOF)
    drop(writer);
    // Open & close a pure writer after dropping read+write so FIFO reaches real EOF!
    let _ = handle.join();

    // Non-existent path returns immediately
    let stop2 = AtomicBool::new(false);
    run_evdev_watch_loop(&dev.join("input/event999"), &stop2, &|_| {});

    let captured = events.lock().unwrap();
    assert!(captured.len() >= 3, "expected press, partial release, and EOF reset frames: {:?}", *captured);
    assert_eq!(captured.last().unwrap(), &HidLiveState::default().to_json());
}


#[test]
fn hid_watch_suppresses_passive_haptics_during_active_rumble_window() {
    let dir = std::env::temp_dir();
    let svc = HidWatchService::new(dir.join("pt-nonexist-sys"), dir.join("pt-nonexist-dev"));
    assert!(!svc.is_haptics_suppressed());
    svc.suppress_haptics_for(Duration::from_millis(35));
    assert!(svc.is_haptics_suppressed());
    thread::sleep(Duration::from_millis(45));
    assert!(!svc.is_haptics_suppressed());
}

#[test]
fn xbox_ally_cc_chord_folds_guide_plus_x_only_on_xbox_ally() {
    use crate::hid_watch::{BTN_CC, fold_xbox_ally_cc_chord};
    assert_eq!(fold_xbox_ally_cc_chord(BTN_STEAM | BTN_X, true), BTN_CC);
    assert_eq!(fold_xbox_ally_cc_chord(BTN_STEAM | BTN_X | BTN_A, true), BTN_CC | BTN_A);
    assert_eq!(fold_xbox_ally_cc_chord(BTN_STEAM, true), BTN_STEAM);
    assert_eq!(fold_xbox_ally_cc_chord(BTN_X, true), BTN_X);
    assert_eq!(fold_xbox_ally_cc_chord(BTN_STEAM | BTN_X, false), BTN_STEAM | BTN_X);
}
