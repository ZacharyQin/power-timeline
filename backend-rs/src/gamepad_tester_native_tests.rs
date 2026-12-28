use crate::{
    gamepad_tester::{
        AxisRange, BTN_MUTE, BTN_SHARE, DualSenseOutputOpts, EvdevAxisCalibration, EvdevImuCalibration,
        GamepadFrame, GamepadTesterService, PollingTracker, apply_evdev_imu_event,
        apply_evdev_imu_event_calibrated, apply_evdev_main_event, apply_evdev_main_event_for_kind,
        apply_evdev_touchpad_event, build_deck_rumble_report, build_dualsense_output_report,
        build_dualsense_output_report_with_seq, classify_controller_kind,
        classify_transport, crc32_dualsense_bt, detect_handheld_host_profile, discover_gamepads,
        encode_dualsense_trigger_effect, read_iio_imu_sample,
        evdev_button_bit, parse_cap_bit, parse_deck_raw_report, parse_dualsense_hid_extras,
        parse_dualsense_mute_button,
    },
    hid_watch::{
        BTN_A, BTN_B, BTN_DD, BTN_DL, BTN_DR, BTN_DU, BTN_L1, BTN_L3, BTN_L4, BTN_L5, BTN_LS_CAP,
        BTN_MENU, BTN_QAM, BTN_R1, BTN_R3, BTN_R4, BTN_R5, BTN_RS_CAP, BTN_STEAM, BTN_VIEW, BTN_X,
        BTN_Y,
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

struct TempTree(PathBuf);
impl TempTree {
    fn new(tag: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "pt-gt-{tag}-{}",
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
    fn mkfifo(&self, rel: &str) -> PathBuf {
        let p = self.0.join(rel);
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let cpath = CString::new(p.as_os_str().as_bytes()).unwrap();
        let rc = unsafe { libc::mkfifo(cpath.as_ptr(), 0o666) };
        assert_eq!(rc, 0);
        p
    }
}
impl Drop for TempTree {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn cap_mask_for_bits(bits: &[usize]) -> String {
    let max_bit = bits.iter().copied().max().unwrap_or(0);
    let word_bits = usize::BITS as usize;
    let word_count = max_bit / word_bits + 1;
    let mut words = vec![0u64; word_count];
    for &b in bits {
        words[b / word_bits] |= 1u64 << (b % word_bits);
    }
    words
        .into_iter()
        .rev()
        .map(|w| format!("{w:x}"))
        .collect::<Vec<_>>()
        .join(" ")
}

fn make_deck_pkt(
    lo: u32,
    hi: u32,
    lp: (i16, i16),
    rp: (i16, i16),
    accel: (i16, i16, i16),
    gyro: (i16, i16, i16),
    l2: u16,
    r2: u16,
    ls: (i16, i16),
    rs: (i16, i16),
    lp_pressure: u16,
    rp_pressure: u16,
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
    pkt[24..26].copy_from_slice(&accel.0.to_le_bytes());
    pkt[26..28].copy_from_slice(&accel.2.to_le_bytes());
    pkt[28..30].copy_from_slice(&accel.1.to_le_bytes());
    pkt[30..32].copy_from_slice(&gyro.0.to_le_bytes());
    pkt[32..34].copy_from_slice(&gyro.2.to_le_bytes());
    pkt[34..36].copy_from_slice(&gyro.1.to_le_bytes());
    pkt[44..46].copy_from_slice(&l2.to_le_bytes());
    pkt[46..48].copy_from_slice(&r2.to_le_bytes());
    pkt[48..50].copy_from_slice(&ls.0.to_le_bytes());
    pkt[50..52].copy_from_slice(&ls.1.to_le_bytes());
    pkt[52..54].copy_from_slice(&rs.0.to_le_bytes());
    pkt[54..56].copy_from_slice(&rs.1.to_le_bytes());
    pkt[56..58].copy_from_slice(&lp_pressure.to_le_bytes());
    pkt[58..60].copy_from_slice(&rp_pressure.to_le_bytes());
    pkt
}

fn encode_evdev_event(sec: i64, usec: i64, kind: u16, code: u16, value: i32) -> [u8; 24] {
    let mut b = [0u8; 24];
    b[0..8].copy_from_slice(&sec.to_le_bytes());
    b[8..16].copy_from_slice(&usec.to_le_bytes());
    b[16..18].copy_from_slice(&kind.to_le_bytes());
    b[18..20].copy_from_slice(&code.to_le_bytes());
    b[20..24].copy_from_slice(&value.to_le_bytes());
    b
}

#[test]
fn deck_raw_report_preserves_micro_drift_pressure_buttons_and_imu() {
    assert!(parse_deck_raw_report(&[0u8; 20], "deck:hidraw2").is_none());
    assert!(parse_deck_raw_report(&[0u8; 64], "deck:hidraw2").is_none());

    let lo = 0x0000_0004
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
        | 0x0040_0000
        | 0x0400_0000;
    let hi = 0x0000_0200 | 0x0000_0400 | 0x0000_4000 | 0x0000_8000 | 0x0004_0000;

    // Small raw stick value 655 (~2% drift) MUST NOT be clipped to 0!
    let pkt = make_deck_pkt(
        lo,
        hi,
        (0, 32767),
        (32767, -32768),
        (16384, -8192, 16384),
        (16384, 0, -16384),
        16384,
        32767,
        (655, -655),
        (-32768, 32767),
        16384,
        32767,
    );

    let frame = parse_deck_raw_report(&pkt, "deck:hidraw2").expect("valid deck report");
    let expected_all = BTN_A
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
    assert_eq!(frame.buttons, expected_all);
    assert!((frame.ls_x - 655.0 / 32767.0).abs() < 1e-4);
    assert!((frame.ls_y - 655.0 / 32768.0).abs() < 1e-4);
    assert!((frame.rs_x + 1.0).abs() < 1e-4);
    assert!((frame.rs_y + 1.0).abs() < 1e-4);
    assert!((frame.l2 - 0.5).abs() < 1e-3);
    assert!((frame.r2 - 1.0).abs() < 1e-3);
    assert!(frame.left_pad.touched && frame.left_pad.pressed);
    assert!(frame.right_pad.touched && frame.right_pad.pressed);
    assert!((frame.left_pad.pressure - 0.5).abs() < 1e-3);
    assert!((frame.right_pad.pressure - 1.0).abs() < 1e-3);
    assert!(frame.imu_available);
    assert!((frame.accel.x - 1.0).abs() < 1e-3);
    assert!((frame.gyro.x - 1000.0).abs() < 1e-1);

    let json = frame.to_json();
    assert_eq!(json["device_id"], "deck:hidraw2");
    assert_eq!(json["imu"]["available"], true);
}

#[test]
fn rumble_report_polling_tracker_and_classifiers_work() {
    let r = build_deck_rumble_report(0.5, 1.0);
    assert_eq!(r[1], 0xEB);
    assert_eq!(u16::from_le_bytes([r[4], r[5]]), 0);
    assert_eq!(u16::from_le_bytes([r[6], r[7]]), 32768);
    assert_eq!(u16::from_le_bytes([r[8], r[9]]), 65535);

    let mut tracker = PollingTracker::default();
    assert_eq!(tracker.stats(), (0.0, 0.0, 0.0));
    for i in 0..110u64 {
        tracker.record(i * 4_000);
    }
    let (hz, interval_ms, jitter_ms) = tracker.stats();
    assert!((hz - 250.0).abs() < 0.5);
    assert!((interval_ms - 4.0).abs() < 0.05);
    assert!(jitter_ms < 0.05);
    // Idle gap > 250ms ignored
    tracker.record(10_000_000);
    let (hz2, _, _) = tracker.stats();
    assert!((hz2 - 250.0).abs() < 0.5);

    assert_eq!(classify_controller_kind("28de", "1205", "Valve"), "steam_deck");
    assert_eq!(classify_controller_kind("054c", "0ce6", "Sony"), "dualsense");
    assert_eq!(classify_controller_kind("054c", "09cc", "Wireless Controller"), "dualshock");
    assert_eq!(classify_controller_kind("057e", "2009", "Pro Controller"), "switch");
    assert_eq!(classify_controller_kind("045e", "0b12", "Xbox Wireless"), "xbox");
    assert_eq!(classify_controller_kind("1234", "5678", "8BitDo"), "generic");
    assert_eq!(classify_transport("0005"), "bluetooth");
    assert_eq!(classify_transport("0003"), "usb");
    assert_eq!(classify_transport("9999"), "usb");

    assert!(!parse_cap_bit("", 0));
    assert!(!parse_cap_bit("1", 999));
    let mask = cap_mask_for_bits(&[0x130, 0x220]);
    assert!(parse_cap_bit(&mask, 0x130));
    assert!(parse_cap_bit(&mask, 0x220));
    assert!(!parse_cap_bit(&mask, 0x131));
}

#[test]
fn evdev_discovery_groups_multinode_controllers_and_filters_virtual_devices() {
    let tree = TempTree::new("discover");

    // 1. Steam Deck built-in HID interface 02
    tree.write("sys/class/hidraw/hidraw2/device/uevent", "HID_ID=0003:000028DE:00001205\n");
    tree.write("sys/class/hidraw/hidraw2/device/bInterfaceNumber", "02\n");
    tree.write("dev/hidraw2", "");

    // 2. Steam Deck duplicate evdev node (MUST be filtered out)
    tree.write("sys/class/input/event0/device/name", "Valve Software Steam Deck Controller\n");
    tree.write("sys/class/input/event0/device/id/vendor", "28de\n");
    tree.write("sys/class/input/event0/device/id/product", "1205\n");
    tree.write("sys/class/input/event0/device/id/bustype", "0003\n");
    tree.write("sys/class/input/event0/device/capabilities/ev", &cap_mask_for_bits(&[0x01, 0x03]));
    tree.write("sys/class/input/event0/device/capabilities/key", &cap_mask_for_bits(&[0x130]));
    tree.write("sys/class/input/event0/device/capabilities/abs", &cap_mask_for_bits(&[0x00, 0x01]));
    tree.write("dev/input/event0", "");

    // 2b. SteamOS uinput virtual Xbox 360 pad (VID 28de PID 11ff, MUST be filtered out)
    tree.write("sys/class/input/event10/device/name", "Microsoft X-Box 360 pad 0\n");
    tree.write("sys/class/input/event10/device/id/vendor", "28de\n");
    tree.write("sys/class/input/event10/device/id/product", "11ff\n");
    tree.write("sys/class/input/event10/device/id/bustype", "0003\n");
    tree.write("sys/class/input/event10/device/capabilities/ev", &cap_mask_for_bits(&[0x01, 0x03]));
    tree.write("sys/class/input/event10/device/capabilities/key", &cap_mask_for_bits(&[0x130, 0x131]));
    tree.write("sys/class/input/event10/device/capabilities/abs", &cap_mask_for_bits(&[0x00, 0x01]));
    tree.write("dev/input/event10", "");

    // 2c. Virtual HID Keyboard with stray BTN_SOUTH/BTN_TRIGGER_HAPPY bits (MUST be filtered out)
    tree.write("sys/class/input/event18/device/name", "libvirtualhid Keyboard\n");
    tree.write("sys/class/input/event18/device/id/vendor", "1209\n");
    tree.write("sys/class/input/event18/device/id/product", "0002\n");
    tree.write("sys/class/input/event18/device/id/bustype", "0003\n");
    tree.write("sys/class/input/event18/device/capabilities/ev", &cap_mask_for_bits(&[0x01]));
    tree.write("sys/class/input/event18/device/capabilities/key", &cap_mask_for_bits(&[0x130, 0x2c0]));
    tree.write("dev/input/event18", "");

    // 3. Steam Virtual Gamepad (MUST be filtered out)
    tree.write("sys/class/input/event1/device/name", "Steam Virtual Gamepad\n");
    tree.write("sys/class/input/event1/device/id/vendor", "045e\n");
    tree.write("sys/class/input/event1/device/id/product", "028e\n");
    tree.write("sys/class/input/event1/device/id/bustype", "0006\n");
    tree.write("sys/class/input/event1/device/capabilities/ev", &cap_mask_for_bits(&[0x01, 0x03]));
    tree.write("sys/class/input/event1/device/capabilities/key", &cap_mask_for_bits(&[0x130]));
    tree.write("sys/class/input/event1/device/capabilities/abs", &cap_mask_for_bits(&[0x00, 0x01]));
    tree.write("dev/input/event1", "");

    // 4. External DualSense with 3 nodes sharing BT uniq MAC: Main + Touchpad + Motion Sensors
    for (ev, name, ev_bits, key_bits, abs_bits, ff_bits) in [
        (
            "event2",
            "DualSense Wireless Controller",
            vec![0x01, 0x03, 0x15],
            vec![0x130, 0x131, 0x133, 0x134, 0x2c0],
            vec![0x00, 0x01, 0x02, 0x03, 0x04, 0x05],
            vec![0x50],
        ),
        (
            "event3",
            "DualSense Wireless Controller Touchpad",
            vec![0x01, 0x03],
            vec![0x110, 0x14a],
            vec![0x35, 0x36],
            vec![],
        ),
        (
            "event4",
            "DualSense Wireless Controller Motion Sensors",
            vec![0x03],
            vec![],
            vec![0x00, 0x01, 0x02, 0x03, 0x04, 0x05],
            vec![],
        ),
    ] {
        tree.write(&format!("sys/class/input/{ev}/device/name"), format!("{name}\n"));
        tree.write(&format!("sys/class/input/{ev}/device/id/vendor"), "054c\n");
        tree.write(&format!("sys/class/input/{ev}/device/id/product"), "0ce6\n");
        tree.write(&format!("sys/class/input/{ev}/device/id/bustype"), "0005\n");
        tree.write(&format!("sys/class/input/{ev}/device/uniq"), "aa:bb:cc:dd:ee:ff\n");
        tree.write(&format!("sys/class/input/{ev}/device/capabilities/ev"), cap_mask_for_bits(&ev_bits));
        tree.write(&format!("sys/class/input/{ev}/device/capabilities/key"), cap_mask_for_bits(&key_bits));
        tree.write(&format!("sys/class/input/{ev}/device/capabilities/abs"), cap_mask_for_bits(&abs_bits));
        tree.write(&format!("sys/class/input/{ev}/device/capabilities/ff"), cap_mask_for_bits(&ff_bits));
        tree.write(&format!("dev/input/{ev}"), "");
    }

    // 5. External USB Xbox controller grouped by phys
    tree.write("sys/class/input/event5/device/name", "Xbox Wireless Controller\n");
    tree.write("sys/class/input/event5/device/id/vendor", "045e\n");
    tree.write("sys/class/input/event5/device/id/product", "0b12\n");
    tree.write("sys/class/input/event5/device/id/bustype", "0003\n");
    tree.write("sys/class/input/event5/device/phys", "usb-0000:04:00.3-1/input0\n");
    tree.write("sys/class/input/event5/device/capabilities/ev", cap_mask_for_bits(&[0x01, 0x03]));
    tree.write("sys/class/input/event5/device/capabilities/key", cap_mask_for_bits(&[0x130, 0x131]));
    tree.write("sys/class/input/event5/device/capabilities/abs", cap_mask_for_bits(&[0x00, 0x01, 0x02, 0x05]));
    tree.write("dev/input/event5", "");

    let devices = discover_gamepads(&tree.0.join("sys"), &tree.0.join("dev"));
    assert_eq!(devices.len(), 3);
    assert_eq!(devices[0].id, "deck:hidraw2");
    assert_eq!(devices[0].kind, "steam_deck");
    assert!(devices[0].capabilities.dual_trackpads);
    assert!(devices[0].capabilities.touchpad_pressure);

    let ds = devices.iter().find(|d| d.kind == "dualsense").expect("dualsense");
    assert_eq!(ds.transport, "bluetooth");
    assert!(ds.capabilities.touchpad);
    assert!(ds.capabilities.gyro);
    assert!(ds.capabilities.rumble);
    assert!(ds.capabilities.back_buttons);
    assert!(ds.evdev_touchpad.is_some());
    assert!(ds.evdev_imu.is_some());

    let xbox = devices.iter().find(|d| d.kind == "xbox").expect("xbox");
    assert_eq!(xbox.transport, "usb");
    assert!(!xbox.capabilities.touchpad);
    assert!(!xbox.capabilities.gyro);
}

#[test]
fn evdev_event_appliers_cover_buttons_axes_touchpad_and_imu() {
    let cal = EvdevAxisCalibration::default();
    let mut frame = GamepadFrame::default();

    for (code, expected) in [
        (0x130, BTN_A),
        (0x131, BTN_B),
        (0x133, BTN_X),
        (0x134, BTN_Y),
        (0x136, BTN_L1),
        (0x137, BTN_R1),
        (0x13d, BTN_L3),
        (0x13e, BTN_R3),
        (0x13a, BTN_VIEW),
        (0x13b, BTN_MENU),
        (0x13c, BTN_STEAM),
        (0x220, BTN_DU),
        (0x221, BTN_DD),
        (0x222, BTN_DL),
        (0x223, BTN_DR),
        (0x2c0, BTN_L4),
        (0x2c1, BTN_R4),
        (0x2c2, BTN_L5),
        (0x2c3, BTN_R5),
    ] {
        assert_eq!(evdev_button_bit(code), Some(expected));
        apply_evdev_main_event(&mut frame, &cal, 0x01, code, 1);
        assert_ne!(frame.buttons & expected, 0);
        apply_evdev_main_event(&mut frame, &cal, 0x01, code, 0);
        assert_eq!(frame.buttons & expected, 0);
    }
    assert_eq!(evdev_button_bit(0x999), None);

    // Digital fallback triggers + analog override
    apply_evdev_main_event(&mut frame, &cal, 0x01, 0x138, 1);
    apply_evdev_main_event(&mut frame, &cal, 0x01, 0x139, 1);
    assert_eq!(frame.l2, 1.0);
    assert_eq!(frame.r2, 1.0);
    apply_evdev_main_event(&mut frame, &cal, 0x03, 0x00, 32767);
    apply_evdev_main_event(&mut frame, &cal, 0x03, 0x01, -32768);
    apply_evdev_main_event(&mut frame, &cal, 0x03, 0x03, 0);
    apply_evdev_main_event(&mut frame, &cal, 0x03, 0x04, 16384);
    apply_evdev_main_event(&mut frame, &cal, 0x03, 0x02, 128);
    apply_evdev_main_event(&mut frame, &cal, 0x03, 0x05, 255);
    apply_evdev_main_event(&mut frame, &cal, 0x03, 0x10, -1);
    assert_ne!(frame.buttons & BTN_DL, 0);
    apply_evdev_main_event(&mut frame, &cal, 0x03, 0x10, 1);
    assert_ne!(frame.buttons & BTN_DR, 0);
    apply_evdev_main_event(&mut frame, &cal, 0x03, 0x11, -1);
    assert_ne!(frame.buttons & BTN_DU, 0);
    apply_evdev_main_event(&mut frame, &cal, 0x03, 0x11, 1);
    assert_ne!(frame.buttons & BTN_DD, 0);
    assert!((frame.ls_x - 1.0).abs() < 1e-3);
    assert!((frame.ls_y + 1.0).abs() < 1e-3);
    assert!((frame.l2 - 128.0 / 255.0).abs() < 1e-2);
    assert!((frame.r2 - 1.0).abs() < 1e-3);

    // Touchpad events
    apply_evdev_touchpad_event(&mut frame, &cal, 0x01, 0x14a, 1);
    apply_evdev_touchpad_event(&mut frame, &cal, 0x03, 0x35, 960);
    apply_evdev_touchpad_event(&mut frame, &cal, 0x03, 0x36, 540);
    apply_evdev_touchpad_event(&mut frame, &cal, 0x01, 0x110, 1);
    assert!(frame.left_pad.touched && frame.left_pad.pressed);
    assert!((frame.left_pad.x - 0.5).abs() < 1e-2);
    assert!((frame.left_pad.y - 0.5).abs() < 1e-2);
    apply_evdev_touchpad_event(&mut frame, &cal, 0x01, 0x110, 0);
    apply_evdev_touchpad_event(&mut frame, &cal, 0x01, 0x14a, 0);
    assert!(!frame.left_pad.touched && !frame.left_pad.pressed);

    // IMU events
    apply_evdev_imu_event(&mut frame, 0x03, 0x00, 8192);
    apply_evdev_imu_event(&mut frame, 0x03, 0x01, -4096);
    apply_evdev_imu_event(&mut frame, 0x03, 0x02, 8192);
    apply_evdev_imu_event(&mut frame, 0x03, 0x03, 160);
    apply_evdev_imu_event(&mut frame, 0x03, 0x04, -320);
    apply_evdev_imu_event(&mut frame, 0x03, 0x05, 480);
    assert!(frame.imu_available);
    assert!((frame.accel.x - 1.0).abs() < 1e-4);
    assert!((frame.gyro.z - 30.0).abs() < 1e-4);

    // DualSense y-up IMU calibration (hid-playstation: res=8192 accel, 1024 gyro, Y is +1g flat)
    let ps_cal = EvdevImuCalibration {
        accel_res_x: 8192.0,
        accel_res_y: 8192.0,
        accel_res_z: 8192.0,
        gyro_res_x: 1024.0,
        gyro_res_y: 1024.0,
        gyro_res_z: 1024.0,
        y_up: true,
    };
    let mut ds_frame = GamepadFrame::default();
    apply_evdev_imu_event_calibrated(&mut ds_frame, &ps_cal, 0x03, 0x00, 0);
    apply_evdev_imu_event_calibrated(&mut ds_frame, &ps_cal, 0x03, 0x01, 8192); // +1g up -> accel.z
    apply_evdev_imu_event_calibrated(&mut ds_frame, &ps_cal, 0x03, 0x02, 512);  // pitch -> accel.y
    apply_evdev_imu_event_calibrated(&mut ds_frame, &ps_cal, 0x03, 0x03, 2048); // pitch -> gyro.x = 2 deg/s
    apply_evdev_imu_event_calibrated(&mut ds_frame, &ps_cal, 0x03, 0x04, -3072); // yaw -> gyro.z = -3 deg/s
    apply_evdev_imu_event_calibrated(&mut ds_frame, &ps_cal, 0x03, 0x05, 1024); // roll -> gyro.y = 1 deg/s
    assert!((ds_frame.accel.z - 1.0).abs() < 1e-4);
    assert!((ds_frame.accel.y - 512.0 / 8192.0).abs() < 1e-4);
    assert!((ds_frame.gyro.x - 2.0).abs() < 1e-4);
    assert!((ds_frame.gyro.y - 1.0).abs() < 1e-4);
    assert!((ds_frame.gyro.z + 3.0).abs() < 1e-4);

    // Zero-span axis safety
    let flat = AxisRange { min: 5, max: 5 };
    assert_eq!(flat.normalize_signed(5), 0.0);
    assert_eq!(flat.normalize_unit(5), 0.0);
}

#[test]
fn service_streams_deck_and_evdev_fifos_and_handles_rumble_errors() {
    let tree = TempTree::new("stream");

    // Deck FIFO
    tree.write("sys/class/hidraw/hidraw2/device/uevent", "HID_ID=0003:000028DE:00001205\n");
    tree.write("sys/class/hidraw/hidraw2/device/bInterfaceNumber", "02\n");
    let deck_fifo = tree.mkfifo("dev/hidraw2");

    // External evdev FIFO (main + touchpad + imu)
    for (ev, name, ev_bits, key_bits, abs_bits) in [
        ("event6", "DualSense Wireless Controller", vec![0x01, 0x03], vec![0x130, 0x131], vec![0x00, 0x01, 0x02, 0x05]),
        ("event7", "DualSense Wireless Controller Touchpad", vec![0x01, 0x03], vec![0x14a], vec![0x35, 0x36]),
        ("event8", "DualSense Wireless Controller Motion Sensors", vec![0x03], vec![], vec![0x00, 0x01, 0x02, 0x03, 0x04, 0x05]),
    ] {
        tree.write(&format!("sys/class/input/{ev}/device/name"), format!("{name}\n"));
        tree.write(&format!("sys/class/input/{ev}/device/id/vendor"), "054c\n");
        tree.write(&format!("sys/class/input/{ev}/device/id/product"), "0ce6\n");
        tree.write(&format!("sys/class/input/{ev}/device/id/bustype"), "0003\n");
        tree.write(&format!("sys/class/input/{ev}/device/phys"), "usb-0001/input0\n");
        tree.write(&format!("sys/class/input/{ev}/device/capabilities/ev"), cap_mask_for_bits(&ev_bits));
        tree.write(&format!("sys/class/input/{ev}/device/capabilities/key"), cap_mask_for_bits(&key_bits));
        tree.write(&format!("sys/class/input/{ev}/device/capabilities/abs"), cap_mask_for_bits(&abs_bits));
        tree.mkfifo(&format!("dev/input/{ev}"));
    }

    let svc = GamepadTesterService::new(tree.0.join("sys"), tree.0.join("dev"));
    let list = svc.list_devices();
    assert_eq!(list["devices"].as_array().unwrap().len(), 2);

    let frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let f_ref = frames.clone();
    let emit: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(move |v| {
        f_ref.lock().unwrap().push(v);
    });

    // Missing device error path
    let missing = svc.set_active(true, Some("evdev:missing"), emit.clone());
    assert_eq!(missing["active"], false);

    // Start Deck stream
    let deck_writer = thread::spawn(move || {
        let mut w = OpenOptions::new().write(true).open(&deck_fifo).unwrap();
        let pkt = make_deck_pkt(0x0000_0080, 0, (0, 0), (0, 0), (0, 0, 16384), (160, 0, 0), 32767, 0, (10000, 0), (0, 0), 0, 0);
        w.write_all(&pkt).unwrap();
        thread::sleep(Duration::from_millis(60));
        w.write_all(&pkt).unwrap();
        thread::sleep(Duration::from_millis(80));
    });
    let st = svc.set_active(true, Some("deck:hidraw2"), emit.clone());
    assert_eq!(st["active"], true);
    // Idempotent second call
    let st2 = svc.set_active(true, Some("deck:hidraw2"), emit.clone());
    assert_eq!(st2["active"], true);
    deck_writer.join().unwrap();
    assert!(frames.lock().unwrap().iter().any(|f| f["device_id"] == "deck:hidraw2" && f["buttons"] == BTN_A));

    // Switch to evdev stream
    let ev_main = tree.0.join("dev/input/event6");
    let ev_tp = tree.0.join("dev/input/event7");
    let ev_imu = tree.0.join("dev/input/event8");
    let ev_writer = thread::spawn(move || {
        let mut w1 = OpenOptions::new().write(true).open(&ev_main).unwrap();
        let mut w2 = OpenOptions::new().write(true).open(&ev_tp).unwrap();
        let mut w3 = OpenOptions::new().write(true).open(&ev_imu).unwrap();
        w1.write_all(&encode_evdev_event(1, 0, 0x01, 0x130, 1)).unwrap();
        w1.write_all(&encode_evdev_event(1, 4_000, 0x00, 0x00, 0)).unwrap();
        w2.write_all(&encode_evdev_event(1, 4_000, 0x01, 0x14a, 1)).unwrap();
        w3.write_all(&encode_evdev_event(1, 4_000, 0x03, 0x03, 320)).unwrap();
        thread::sleep(Duration::from_millis(60));
        w1.write_all(&encode_evdev_event(1, 8_000, 0x00, 0x00, 0)).unwrap();
        thread::sleep(Duration::from_millis(80));
    });
    let st3 = svc.set_active(true, Some("evdev:event6"), emit.clone());
    assert_eq!(st3["active"], true);
    ev_writer.join().unwrap();
    assert!(frames.lock().unwrap().iter().any(|f| f["device_id"] == "evdev:event6" && f["buttons"] == BTN_A));

    // Rumble paths on non-ioctl FIFO gracefully report error / unknown device
    let r_miss = svc.trigger_rumble("unknown", 0.5, 0.5, 200);
    assert_eq!(r_miss["ok"], false);
    let r_pulse = svc.trigger_rumble("deck:hidraw2", 0.5, 0.5, 60);
    assert_eq!(r_pulse["ok"], false);
    let r_left = svc.trigger_rumble("deck:hidraw2", 0.75, 0.0, 120);
    assert_eq!(r_left["ok"], false);
    let r_right = svc.trigger_rumble("deck:hidraw2", 0.0, 0.75, 120);
    assert_eq!(r_right["ok"], false);
    let r_ev = svc.trigger_rumble("evdev:event6", 0.5, 0.5, 200);
    assert_eq!(r_ev["ok"], false);

    let off = svc.set_active(false, None, emit);
    assert_eq!(off["active"], false);
    svc.close();
}


#[test]
fn dualsense_hid_reports_multitouch_mute_leds_battery_and_restore() {
    // 1. Official Sony 0x2x adaptive trigger encodings & USB/Bluetooth output reports + CRC32
    let off = encode_dualsense_trigger_effect("off", 0.0);
    assert_eq!(off[0], 0x05);
    let cont = encode_dualsense_trigger_effect("continuous", 0.85);
    assert_eq!(cont[0], 0x21);
    assert_eq!(u16::from_le_bytes([cont[1], cont[2]]), 0x03fe); // zones 1..=9 active
    let slope = encode_dualsense_trigger_effect("slope", 0.9);
    assert_eq!(slope[0], 0x21);
    assert_eq!(u16::from_le_bytes([slope[1], slope[2]]), 0x03fe);
    let rigid = encode_dualsense_trigger_effect("rigid", 1.0);
    assert_eq!(rigid[0], 0x21);
    assert_eq!(u16::from_le_bytes([rigid[1], rigid[2]]), 0x03ff); // all 10 zones locked
    let bow = encode_dualsense_trigger_effect("bow", 0.88);
    assert_eq!(bow[0], 0x22);
    assert_eq!(u16::from_le_bytes([bow[1], bow[2]]), (1 << 1) | (1 << 7));
    let weap = encode_dualsense_trigger_effect("weapon", 0.9);
    assert_eq!(weap[0], 0x25);
    assert_eq!(u16::from_le_bytes([weap[1], weap[2]]), (1 << 2) | (1 << 6));
    let vib = encode_dualsense_trigger_effect("vibration", 1.0);
    assert_eq!(vib[0], 0x26);
    assert_eq!(vib[9], 35); // 35 Hz vibration
    let mach = encode_dualsense_trigger_effect("machine", 0.9);
    assert_eq!(mach[0], 0x27);
    assert_eq!(mach[4], 14); // 14 Hz machine gun
    let gal = encode_dualsense_trigger_effect("galloping", 0.9);
    assert_eq!(gal[0], 0x23);
    assert_eq!(gal[4], 6); // 6 Hz galloping

    let opts = DualSenseOutputOpts {
        left_trigger: Some(cont),
        right_trigger: Some(weap),
        mute_led: Some(2),
        lightbar: Some((56, 189, 248)),
        player_leds: Some(0x15),
    };
    let usb = build_dualsense_output_report("usb", &opts);
    assert_eq!(usb.len(), 48);
    assert_eq!(usb[0], 0x02);
    assert_eq!(usb[1], 0x0c); // left + right trigger flags
    assert_eq!(usb[2], 0x15); // mute + lightbar + player flags
    assert_eq!(usb[9], 2);
    assert_eq!(usb[44], 0x15);
    assert_eq!(&usb[45..48], &[56, 189, 248]);

    // Independent IEEE 802.3 CRC-32 reference seeded with BT output header 0xA2 (never self-proving)
    fn ref_crc32_bt(bytes: &[u8]) -> u32 {
        let mut c = 0xffff_ffffu32;
        for &b in std::iter::once(&0xa2u8).chain(bytes.iter()) {
            c ^= b as u32;
            for _ in 0..8 {
                c = if (c & 1) != 0 { (c >> 1) ^ 0xedb8_8320 } else { c >> 1 };
            }
        }
        !c
    }
    let bt = build_dualsense_output_report("bluetooth", &opts);
    assert_eq!(bt.len(), 78);
    assert_eq!(bt[0], 0x31);
    assert_eq!(bt[1], 0x00); // seq 0 << 4
    assert_eq!(bt[2], 0x10); // DS_OUTPUT_TAG
    assert_eq!(&bt[3..50], &usb[1..48]); // exact 47B common payload at offset 3
    assert_eq!(bt[3], 0x0c); // left + right trigger flags
    assert_eq!(bt[4], 0x15); // mute + lightbar + player flags
    assert_eq!(bt[11], 2);   // mute LED pulse
    assert_eq!(bt[46], 0x15); // player LEDs
    assert_eq!(&bt[47..50], &[56, 189, 248]); // lightbar RGB
    let expected_crc = ref_crc32_bt(&bt[..74]);
    assert_eq!(&bt[74..78], &expected_crc.to_le_bytes());
    assert_eq!(crc32_dualsense_bt(&bt[..74]), expected_crc);

    let bt_seq5 = build_dualsense_output_report_with_seq("bluetooth", &opts, 5);
    assert_eq!(bt_seq5[1], 0x50);
    assert_eq!(bt_seq5[2], 0x10);
    assert_eq!(&bt_seq5[74..78], &ref_crc32_bt(&bt_seq5[..74]).to_le_bytes());

    // 2. Mute button parsing on USB (0x01) and BT (0x31)
    let mut usb_in = [0u8; 64];
    usb_in[0] = 0x01;
    assert_eq!(parse_dualsense_mute_button(&usb_in), Some(false));
    usb_in[10] = 0x04;
    assert_eq!(parse_dualsense_mute_button(&usb_in), Some(true));
    let mut bt_in = [0u8; 78];
    bt_in[0] = 0x31;
    bt_in[11] = 0x04 | 0x02; // Mute + Touchpad click
    // Finger 0 active at x=960 (0x3c0), y=540 (0x21c): b1=0xc0, b2=(0x0c<<4)|0x03=0xc3, b3=0x21
    bt_in[34] = 0x05; // active (bit7=0)
    bt_in[35] = 0xc0;
    bt_in[36] = 0xc3;
    bt_in[37] = 0x21;
    // Finger 1 active at x=1919 (0x77f), y=1079 (0x437): b1=0x7f, b2=(0x07<<4)|0x07=0x77, b3=0x43
    bt_in[38] = 0x06; // active (bit7=0)
    bt_in[39] = 0x7f;
    bt_in[40] = 0x77;
    bt_in[41] = 0x43;
    assert_eq!(parse_dualsense_mute_button(&bt_in), Some(true));
    let ex = parse_dualsense_hid_extras(&bt_in).expect("bt extras");
    assert!(ex.mute && ex.pad_pressed);
    let (t0, x0, y0) = ex.finger0.expect("f0");
    let (t1, x1, y1) = ex.finger1.expect("f1");
    assert!(t0 && t1);
    assert!((x0 - 960.0 / 1919.0).abs() < 1e-3);
    assert!((y0 - 540.0 / 1079.0).abs() < 1e-3);
    assert!((x1 - 1.0).abs() < 1e-3);
    assert!((y1 - 1.0).abs() < 1e-3);
    // Finger 1 lifted (bit7=1)
    bt_in[38] = 0x86;
    let ex2 = parse_dualsense_hid_extras(&bt_in).expect("bt extras lifted");
    assert_eq!(ex2.finger1, Some((false, 0.5, 0.5)));
    assert_eq!(parse_dualsense_mute_button(&[0x99; 4]), None);
    assert_eq!(BTN_MUTE, 1 << 22);

    // 3. 2-Finger multi-touch slot 0 + slot 1
    let cal = EvdevAxisCalibration::default();
    let mut frame = GamepadFrame::default();
    apply_evdev_touchpad_event(&mut frame, &cal, 0x03, 0x2f, 0);
    apply_evdev_touchpad_event(&mut frame, &cal, 0x03, 0x39, 10);
    apply_evdev_touchpad_event(&mut frame, &cal, 0x03, 0x35, 480);
    apply_evdev_touchpad_event(&mut frame, &cal, 0x03, 0x36, 270);
    apply_evdev_touchpad_event(&mut frame, &cal, 0x03, 0x2f, 1);
    apply_evdev_touchpad_event(&mut frame, &cal, 0x03, 0x39, 11);
    apply_evdev_touchpad_event(&mut frame, &cal, 0x03, 0x35, 1440);
    apply_evdev_touchpad_event(&mut frame, &cal, 0x03, 0x36, 810);
    assert!(frame.left_pad.touched && frame.second_finger.touched);
    assert!((frame.left_pad.x - 0.25).abs() < 1e-2);
    assert!((frame.second_finger.x - 0.75).abs() < 1e-2);
    // Lift finger 2
    apply_evdev_touchpad_event(&mut frame, &cal, 0x03, 0x39, -1);
    assert!(!frame.second_finger.touched);
    assert!(frame.left_pad.touched);

    // 4. Full sysfs discovery (battery, FW, LEDs, hidraw) + set_feature + restore
    let tree = TempTree::new("ds_features");
    tree.write("sys/class/hidraw/hidraw5/device/uevent", "HID_ID=0003:0000054C:00000CE6\nHID_UNIQ=34:6f:3f:e2:b6:e3\n");
    tree.write("dev/hidraw5", "");
    tree.write("sys/class/input/event23/device/name", "Sony Interactive Entertainment DualSense Wireless Controller\n");
    tree.write("sys/class/input/event23/device/id/vendor", "054c\n");
    tree.write("sys/class/input/event23/device/id/product", "0ce6\n");
    tree.write("sys/class/input/event23/device/id/bustype", "0003\n");
    tree.write("sys/class/input/event23/device/uniq", "34:6f:3f:e2:b6:e3\n");
    tree.write("sys/class/input/event23/device/capabilities/ev", "20000b\n");
    tree.write("sys/class/input/event23/device/capabilities/key", "7fdb000000000000 0 0 0 0\n");
    tree.write("sys/class/input/event23/device/capabilities/abs", "3003f\n");
    tree.write("sys/class/input/event23/device/capabilities/ff", "107030000 0\n");
    tree.write("sys/class/input/event23/device/firmware_version", "0x010d000a\n");
    tree.write("sys/class/input/event23/device/hardware_version", "0x00000916\n");
    tree.write("sys/class/input/event23/device/leds/input127:rgb:indicator/brightness", "255\n");
    tree.write("sys/class/input/event23/device/leds/input127:rgb:indicator/multi_intensity", "0 0 128\n");
    for pi in 1..=5 {
        tree.write(
            &format!("sys/class/input/event23/device/leds/input127:white:player-{pi}/brightness"),
            if pi == 3 { "1\n" } else { "0\n" },
        );
    }
    tree.write("sys/class/power_supply/ps-controller-battery-34:6f:3f:e2:b6:e3/capacity", "100\n");
    tree.write("sys/class/power_supply/ps-controller-battery-34:6f:3f:e2:b6:e3/status", "Full\n");
    tree.write("dev/input/event23", "");

    tree.write("sys/class/input/event25/device/name", "DualSense Wireless Controller Touchpad\n");
    tree.write("sys/class/input/event25/device/id/vendor", "054c\n");
    tree.write("sys/class/input/event25/device/id/product", "0ce6\n");
    tree.write("sys/class/input/event25/device/id/bustype", "0003\n");
    tree.write("sys/class/input/event25/device/uniq", "34:6f:3f:e2:b6:e3\n");
    tree.write("sys/class/input/event25/device/capabilities/ev", "b\n");
    tree.write("sys/class/input/event25/device/capabilities/key", "2420 10000 0 0 0 0\n");
    tree.write("sys/class/input/event25/device/capabilities/abs", "260800000000003\n");
    tree.write("dev/input/event25", "");

    let devs = discover_gamepads(&tree.0.join("sys"), &tree.0.join("dev"));
    assert_eq!(devs.len(), 1);
    let ds = &devs[0];
    assert_eq!(ds.battery_pct, Some(100));
    assert_eq!(ds.battery_status.as_deref(), Some("Full"));
    assert_eq!(ds.firmware_version.as_deref(), Some("0x010d000a"));
    assert!(ds.capabilities.multi_touch);
    assert!(ds.capabilities.adaptive_triggers);
    assert!(ds.capabilities.lightbar);
    assert!(ds.capabilities.player_leds);
    assert!(ds.capabilities.mute_button);
    assert!(ds.capabilities.mute_led);

    let svc = GamepadTesterService::new(tree.0.join("sys"), tree.0.join("dev"));
    assert_eq!(
        svc.set_feature("evdev:event23", "lightbar", &serde_json::json!({"r": 255, "g": 64, "b": 32}))["ok"],
        true
    );
    assert_eq!(
        fs::read_to_string(tree.0.join("sys/class/input/event23/device/leds/input127:rgb:indicator/multi_intensity")).unwrap().trim(),
        "255 64 32"
    );
    assert_eq!(
        svc.set_feature("evdev:event23", "player_leds", &serde_json::json!({"mask": 0x15}))["ok"],
        true
    );
    assert_eq!(
        fs::read_to_string(tree.0.join("sys/class/input/event23/device/leds/input127:white:player-1/brightness")).unwrap().trim(),
        "1"
    );
    assert_eq!(
        svc.set_feature("evdev:event23", "adaptive_trigger", &serde_json::json!({"side": "both", "mode": "weapon", "strength": 0.9}))["ok"],
        true
    );
    assert_eq!(
        svc.set_feature("evdev:event23", "mute_led", &serde_json::json!({"mode": "pulse"}))["ok"],
        true
    );
    assert_eq!(
        svc.set_feature("evdev:event23", "unknown_feat", &serde_json::json!({}))["ok"],
        false
    );
    // Restore original sysfs LED state
    assert_eq!(svc.set_feature("evdev:event23", "restore", &serde_json::json!({}))["ok"], true);
    assert_eq!(
        fs::read_to_string(tree.0.join("sys/class/input/event23/device/leds/input127:rgb:indicator/multi_intensity")).unwrap().trim(),
        "0 0 128"
    );
    assert_eq!(
        fs::read_to_string(tree.0.join("sys/class/input/event23/device/leds/input127:white:player-1/brightness")).unwrap().trim(),
        "0"
    );
    svc.close();
}


#[test]
fn xbox_gip_discovers_share_button_guide_led_and_battery_rules() {
    let tree = TempTree::new("xbox_gip");
    tree.write("sys/class/input/event24/device/name", "Xbox Wireless Controller\n");
    tree.write("sys/class/input/event24/device/id/vendor", "045e\n");
    tree.write("sys/class/input/event24/device/id/product", "0b12\n");
    tree.write("sys/class/input/event24/device/id/bustype", "0003\n");
    tree.write("sys/class/input/event24/device/phys", "usb-0000:04:00.3-1/input0\n");
    tree.write("sys/class/input/event24/device/uniq", "a9055386ed7e\n");
    tree.write("sys/class/input/event24/device/capabilities/ev", "20000b\n");
    tree.write("sys/class/input/event24/device/capabilities/key", "7cdb000000000000 0 8000000000 0 0\n");
    tree.write("sys/class/input/event24/device/capabilities/abs", "3003f\n");
    tree.write("sys/class/input/event24/device/capabilities/ff", "107030000 0\n");
    tree.write("sys/class/input/event24/device/input144:white:power/brightness", "20\n");
    tree.write("sys/class/input/event24/device/input144:white:power/max_brightness", "100\n");
    tree.write("sys/class/input/event24/device/gip-battery-input144/present", "0\n");
    tree.write("sys/class/input/event24/device/gip-battery-input144/capacity_level", "Full\n");
    tree.write("sys/class/input/event24/device/gip-battery-input144/status", "Not charging\n");
    tree.write("dev/input/event24", "");

    assert_eq!(evdev_button_bit(0xa7), Some(BTN_SHARE));

    let devs = discover_gamepads(&tree.0.join("sys"), &tree.0.join("dev"));
    assert_eq!(devs.len(), 1);
    let xb = &devs[0];
    assert_eq!(xb.kind, "xbox");
    assert_eq!(xb.transport, "usb");
    assert!(xb.capabilities.share_button);
    assert!(xb.capabilities.guide_led);
    assert_eq!(xb.guide_led_pct, Some(20));
    assert_eq!(xb.battery_pct, None);

    tree.write("sys/class/input/event24/device/gip-battery-input144/present", "1\n");
    tree.write("sys/class/input/event24/device/gip-battery-input144/capacity_level", "Normal\n");
    tree.write("sys/class/input/event24/device/gip-battery-input144/status", "Discharging\n");
    let devs2 = discover_gamepads(&tree.0.join("sys"), &tree.0.join("dev"));
    assert_eq!(devs2[0].battery_pct, Some(65));
    assert_eq!(devs2[0].battery_status.as_deref(), Some("Discharging"));

    let svc = GamepadTesterService::new(tree.0.join("sys"), tree.0.join("dev"));
    assert_eq!(
        svc.set_feature("evdev:event24", "guide_led", &serde_json::json!({"brightness": 80}))["ok"],
        true
    );
    assert_eq!(
        fs::read_to_string(tree.0.join("sys/class/input/event24/device/input144:white:power/brightness")).unwrap().trim(),
        "80"
    );
    assert_eq!(svc.set_feature("evdev:event24", "restore", &serde_json::json!({}))["ok"], true);
    assert_eq!(
        fs::read_to_string(tree.0.join("sys/class/input/event24/device/input144:white:power/brightness")).unwrap().trim(),
        "20"
    );
    svc.close();
}


#[test]
fn xbox_bluetooth_maps_z_rz_to_right_stick_and_brake_gas_to_triggers() {
    let cal = EvdevAxisCalibration {
        abs_x: AxisRange { min: 0, max: 65535 },
        abs_y: AxisRange { min: 0, max: 65535 },
        abs_rx: AxisRange { min: 0, max: 65535 },
        abs_ry: AxisRange { min: 0, max: 65535 },
        abs_z: AxisRange { min: 0, max: 1023 },
        abs_rz: AxisRange { min: 0, max: 1023 },
        pad_x: AxisRange::pad_default(),
        pad_y: AxisRange { min: 0, max: 1080 },
        triggers_on_gas_brake: true,
    };
    let mut frame = GamepadFrame::default();
    // ABS_Z (2) and ABS_RZ (5) drive right stick on Xbox BLE 045e:0b13
    apply_evdev_main_event(&mut frame, &cal, 0x03, 0x02, 65535);
    apply_evdev_main_event(&mut frame, &cal, 0x03, 0x05, 0);
    // ABS_BRAKE (10) = LT, ABS_GAS (9) = RT
    apply_evdev_main_event(&mut frame, &cal, 0x03, 0x0a, 512);
    apply_evdev_main_event(&mut frame, &cal, 0x03, 0x09, 1023);
    assert!((frame.rs_x - 1.0).abs() < 1e-3);
    assert!((frame.rs_y + 1.0).abs() < 1e-3);
    assert!((frame.l2 - 0.5).abs() < 0.01);
    assert!((frame.r2 - 1.0).abs() < 1e-3);
}


#[test]
fn switch_pro_discovers_capture_home_led_player_leds_digital_triggers_and_battery() {
    let tree = TempTree::new("switch_pro");
    tree.write("sys/class/input/event30/device/name", "Nintendo Switch Pro Controller\n");
    tree.write("sys/class/input/event30/device/id/vendor", "057e\n");
    tree.write("sys/class/input/event30/device/id/product", "2009\n");
    tree.write("sys/class/input/event30/device/id/bustype", "0005\n");
    tree.write("sys/class/input/event30/device/uniq", "98:b6:e9:11:22:33\n");
    tree.write("sys/class/input/event30/device/capabilities/ev", "20000b\n");
    // BTN_SOUTH..BTN_THUMBR including BTN_Z (0x135) and BTN_TL2/TR2 (0x138/0x139)
    tree.write("sys/class/input/event30/device/capabilities/key", "7ffb000000000000 0 0 0 0\n");
    // Sticks + D-pad hat only (digital ZL/ZR triggers, no analog Z/RZ)
    tree.write("sys/class/input/event30/device/capabilities/abs", "3001b\n");
    tree.write("sys/class/input/event30/device/capabilities/ff", "10000 0\n");
    tree.write("sys/class/input/event30/device/leds/input30:blue:home/brightness", "15\n");
    tree.write("sys/class/input/event30/device/leds/input30:blue:home/max_brightness", "15\n");
    for pi in 1..=4 {
        tree.write(
            &format!("sys/class/input/event30/device/leds/input30:green:player-{pi}/brightness"),
            if pi == 1 { "1\n" } else { "0\n" },
        );
    }
    tree.write("sys/class/power_supply/nintendo_switch_controller_battery_98:b6:e9:11:22:33/capacity_level", "Full\n");
    tree.write("sys/class/power_supply/nintendo_switch_controller_battery_98:b6:e9:11:22:33/status", "Discharging\n");
    tree.write("dev/input/event30", "");

    tree.write("sys/class/input/event31/device/name", "Nintendo Switch Pro Controller IMU\n");
    tree.write("sys/class/input/event31/device/id/vendor", "057e\n");
    tree.write("sys/class/input/event31/device/id/product", "2009\n");
    tree.write("sys/class/input/event31/device/id/bustype", "0005\n");
    tree.write("sys/class/input/event31/device/uniq", "98:b6:e9:11:22:33\n");
    tree.write("sys/class/input/event31/device/capabilities/ev", "9\n");
    tree.write("sys/class/input/event31/device/capabilities/abs", "3f\n");
    tree.write("dev/input/event31", "");

    assert_eq!(evdev_button_bit(0x135), Some(BTN_SHARE));

    let devs = discover_gamepads(&tree.0.join("sys"), &tree.0.join("dev"));
    assert_eq!(devs.len(), 1);
    let sw = &devs[0];
    assert_eq!(sw.kind, "switch");
    assert_eq!(sw.transport, "bluetooth");
    assert!(sw.capabilities.triggers);
    assert!(!sw.capabilities.analog_triggers);
    assert_eq!(sw.capabilities.player_led_count, 4);
    assert!(sw.capabilities.gyro);
    assert!(sw.capabilities.share_button);
    assert!(sw.capabilities.guide_led);
    assert!(sw.capabilities.player_leds);
    assert_eq!(sw.guide_led_pct, Some(100));
    assert_eq!(sw.battery_pct, Some(100));
    assert_eq!(sw.led_player_paths.len(), 4);

    let svc = GamepadTesterService::new(tree.0.join("sys"), tree.0.join("dev"));
    assert_eq!(
        svc.set_feature("evdev:event30", "guide_led", &serde_json::json!({"brightness": 50}))["ok"],
        true
    );
    assert_eq!(
        fs::read_to_string(tree.0.join("sys/class/input/event30/device/leds/input30:blue:home/brightness")).unwrap().trim(),
        "8"
    );
    assert_eq!(svc.set_feature("evdev:event30", "restore", &serde_json::json!({}))["ok"], true);
    assert_eq!(
        fs::read_to_string(tree.0.join("sys/class/input/event30/device/leds/input30:blue:home/brightness")).unwrap().trim(),
        "15"
    );
    svc.close();
}


#[test]
fn third_party_generic_controllers_probe_arbitrary_capability_combinations() {
    let tree = TempTree::new("third_party_combos");

    // 1. Feature-rich generic third-party Pro controller (IMU + Trackpad + RGB + 3 player LEDs + Guide LED + Back Paddles + Capture + Analog Triggers + Rumble)
    tree.write("sys/class/input/event40/device/name", "Custom Pro Controller
");
    tree.write("sys/class/input/event40/device/id/vendor", "2dc8
");
    tree.write("sys/class/input/event40/device/id/product", "9999
");
    tree.write("sys/class/input/event40/device/id/bustype", "0003
");
    tree.write("sys/class/input/event40/device/uniq", "aa:bb:cc:dd:ee:01
");
    tree.write("sys/class/input/event40/device/capabilities/ev", "20000b
");
    // BTN_TRIGGER_HAPPY1..4 (0x2c0..0x2c3 -> word 11 bits 0..3 = f), BTN_SOUTH..BTN_THUMBR + BTN_Z (0x135, no BTN_C 0x132)
    // word 4 (bits 256..319): BTN_SOUTH=304 (bit48), BTN_EAST=305(49), BTN_NORTH=307(51), BTN_WEST=308(52), BTN_Z=309(53), TL=310(54), TR=311(55)
    // Mask: 0x00fd_0000_0000_0000 -> wait: bit48=1<<48, bit49=1<<49, bit51=1<<51, bit52=1<<52, bit53=1<<53 => 0x003b_0000_0000_0000
    tree.write("sys/class/input/event40/device/capabilities/key", "f 0 0 0 0 0 0 3b000000000000 0 0 0 0
");
    // ABS_X,Y,Z,RX,RY,RZ + HAT0X,Y => 0x3003f
    tree.write("sys/class/input/event40/device/capabilities/abs", "3003f
");
    tree.write("sys/class/input/event40/device/capabilities/ff", "10000 0
");
    tree.write("sys/class/input/event40/device/leds/input40:rgb:lightbar/multi_intensity", "0 128 255
");
    tree.write("sys/class/input/event40/device/leds/input40:white:guide/brightness", "60
");
    tree.write("sys/class/input/event40/device/leds/input40:white:guide/max_brightness", "100
");
    for pi in 1..=3 {
        tree.write(
            &format!("sys/class/input/event40/device/leds/input40:green:player{pi}/brightness"),
            "0
",
        );
    }
    tree.write("dev/input/event40", "");

    // Companion IMU node named "Accel"
    tree.write("sys/class/input/event41/device/name", "Custom Pro Controller Accel
");
    tree.write("sys/class/input/event41/device/id/vendor", "2dc8
");
    tree.write("sys/class/input/event41/device/id/product", "9999
");
    tree.write("sys/class/input/event41/device/id/bustype", "0003
");
    tree.write("sys/class/input/event41/device/uniq", "aa:bb:cc:dd:ee:01
");
    tree.write("sys/class/input/event41/device/capabilities/ev", "9
");
    tree.write("sys/class/input/event41/device/capabilities/abs", "3f
");
    tree.write("dev/input/event41", "");

    // Companion Trackpad node
    tree.write("sys/class/input/event42/device/name", "Custom Pro Controller Trackpad
");
    tree.write("sys/class/input/event42/device/id/vendor", "2dc8
");
    tree.write("sys/class/input/event42/device/id/product", "9999
");
    tree.write("sys/class/input/event42/device/id/bustype", "0003
");
    tree.write("sys/class/input/event42/device/uniq", "aa:bb:cc:dd:ee:01
");
    tree.write("sys/class/input/event42/device/capabilities/ev", "b
");
    tree.write("sys/class/input/event42/device/capabilities/abs", "260800000000003
");
    tree.write("dev/input/event42", "");

    // 2. Minimal retro D-pad fightpad (face buttons + D-pad ONLY: no sticks, no triggers, no rumble, no IMU, no LEDs)
    tree.write("sys/class/input/event45/device/name", "Retro Arcade Fightpad
");
    tree.write("sys/class/input/event45/device/id/vendor", "1234
");
    tree.write("sys/class/input/event45/device/id/product", "5678
");
    tree.write("sys/class/input/event45/device/id/bustype", "0003
");
    tree.write("sys/class/input/event45/device/uniq", "aa:bb:cc:dd:ee:02
");
    tree.write("sys/class/input/event45/device/capabilities/ev", "b
");
    // Face buttons including BTN_C (0x132) + BTN_Z (0x135) -> 6-button fightpad, NOT a capture share button!
    tree.write("sys/class/input/event45/device/capabilities/key", "3f000000000000 0 0 0 0
");
    // D-pad HAT0X/HAT0Y only (0x30000) -> no sticks, no triggers
    tree.write("sys/class/input/event45/device/capabilities/abs", "30000
");
    tree.write("sys/class/input/event45/device/capabilities/ff", "0
");
    tree.write("dev/input/event45", "");

    let devs = discover_gamepads(&tree.0.join("sys"), &tree.0.join("dev"));
    assert_eq!(devs.len(), 2);

    let pro = devs.iter().find(|d| d.id == "evdev:event40").expect("custom pro");
    assert_eq!(pro.kind, "generic");
    assert!(pro.capabilities.sticks);
    assert!(pro.capabilities.triggers);
    assert!(pro.capabilities.analog_triggers);
    assert!(pro.capabilities.rumble);
    assert!(pro.capabilities.gyro);
    assert!(pro.capabilities.touchpad);
    assert!(pro.capabilities.multi_touch);
    assert!(pro.capabilities.back_buttons);
    assert!(pro.capabilities.share_button);
    assert!(pro.capabilities.lightbar);
    assert!(pro.capabilities.guide_led);
    assert!(pro.capabilities.player_leds);
    assert_eq!(pro.capabilities.player_led_count, 3);
    assert_eq!(pro.guide_led_pct, Some(60));

    let retro = devs.iter().find(|d| d.id == "evdev:event45").expect("retro fightpad");
    assert_eq!(retro.kind, "generic");
    assert!(!retro.capabilities.sticks);
    assert!(!retro.capabilities.triggers);
    assert!(!retro.capabilities.analog_triggers);
    assert!(!retro.capabilities.rumble);
    assert!(!retro.capabilities.gyro);
    assert!(!retro.capabilities.touchpad);
    assert!(!retro.capabilities.back_buttons);
    assert!(!retro.capabilities.share_button);
    assert!(!retro.capabilities.lightbar);
    assert!(!retro.capabilities.guide_led);
    assert!(!retro.capabilities.player_leds);
    assert_eq!(retro.capabilities.player_led_count, 0);
}

#[test]
fn joycon_left_right_and_auto_paired_discovery_and_rail_buttons() {
    use serde_json::json;
    use crate::gamepad_tester::{BTN_SL_L, BTN_SL_R, BTN_SR_L, BTN_SR_R, apply_evdev_main_event_for_kind};
    let tree = TempTree::new("joycon");
    // Real SteamOS hid-nintendo Joy-Con (L) 057e:2006 (no face buttons, only D-pad + L/ZL/SL/SR/-/CAP/LS)
    tree.write("sys/class/input/event50/device/name", "Joy-Con (L)\n");
    tree.write("sys/class/input/event50/device/id/vendor", "057e\n");
    tree.write("sys/class/input/event50/device/id/product", "2006\n");
    tree.write("sys/class/input/event50/device/id/bustype", "0005\n");
    tree.write("sys/class/input/event50/device/phys", "14:80:cc:94:0b:7b\n");
    tree.write("sys/class/input/event50/device/uniq", "98:B6:E9:01:64:BD\n");
    tree.write("sys/class/input/event50/device/capabilities/ev", "20000b\n");
    tree.write("sys/class/input/event50/device/capabilities/key", "f00000000 0 0 0 27e0000000000000 0 0 0 0\n");
    tree.write("sys/class/input/event50/device/capabilities/abs", "3\n");
    tree.write("sys/class/input/event50/device/capabilities/ff", "107030000 0\n");
    tree.write("sys/class/input/event50/device/device/power_supply/nintendo_switch_controller_battery_l/capacity_level", "Normal\n");
    tree.write("sys/class/input/event50/device/device/power_supply/nintendo_switch_controller_battery_l/status", "Discharging\n");
    for i in 1..=4 {
        tree.write(
            &format!("sys/class/input/event50/device/device/leds/0005:057E:2006.0001:green:player-{i}/brightness"),
            if i == 1 { "1\n" } else { "0\n" },
        );
    }
    tree.write("dev/input/event50", "");

    // Joy-Con (L) IMU
    tree.write("sys/class/input/event51/device/name", "Joy-Con (L) (IMU)\n");
    tree.write("sys/class/input/event51/device/id/vendor", "057e\n");
    tree.write("sys/class/input/event51/device/id/product", "2006\n");
    tree.write("sys/class/input/event51/device/id/bustype", "0005\n");
    tree.write("sys/class/input/event51/device/phys", "14:80:cc:94:0b:7b\n");
    tree.write("sys/class/input/event51/device/uniq", "98:B6:E9:01:64:BD\n");
    tree.write("sys/class/input/event51/device/capabilities/ev", "19\n");
    tree.write("sys/class/input/event51/device/capabilities/abs", "3f\n");
    tree.write("dev/input/event51", "");

    // Real SteamOS hid-nintendo Joy-Con (R) 057e:2007 (only ABS_RX/RY right stick)
    tree.write("sys/class/input/event52/device/name", "Joy-Con (R)\n");
    tree.write("sys/class/input/event52/device/id/vendor", "057e\n");
    tree.write("sys/class/input/event52/device/id/product", "2007\n");
    tree.write("sys/class/input/event52/device/id/bustype", "0005\n");
    tree.write("sys/class/input/event52/device/phys", "14:80:cc:94:0b:7b\n");
    tree.write("sys/class/input/event52/device/uniq", "98:B6:E9:01:66:D9\n");
    tree.write("sys/class/input/event52/device/capabilities/ev", "20000b\n");
    tree.write("sys/class/input/event52/device/capabilities/key", "5bdb000000000000 0 0 0 0\n");
    tree.write("sys/class/input/event52/device/capabilities/abs", "18\n");
    tree.write("sys/class/input/event52/device/capabilities/ff", "107030000 0\n");
    tree.write("sys/class/input/event52/device/device/power_supply/nintendo_switch_controller_battery_r/capacity_level", "Full\n");
    tree.write("sys/class/input/event52/device/device/power_supply/nintendo_switch_controller_battery_r/status", "Charging\n");
    for i in 1..=4 {
        tree.write(
            &format!("sys/class/input/event52/device/device/leds/0005:057E:2007.0002:green:player-{i}/brightness"),
            if i <= 2 { "1\n" } else { "0\n" },
        );
    }
    tree.write("dev/input/event52", "");

    // Joy-Con (R) IMU
    tree.write("sys/class/input/event53/device/name", "Joy-Con (R) (IMU)\n");
    tree.write("sys/class/input/event53/device/id/vendor", "057e\n");
    tree.write("sys/class/input/event53/device/id/product", "2007\n");
    tree.write("sys/class/input/event53/device/id/bustype", "0005\n");
    tree.write("sys/class/input/event53/device/phys", "14:80:cc:94:0b:7b\n");
    tree.write("sys/class/input/event53/device/uniq", "98:B6:E9:01:66:D9\n");
    tree.write("sys/class/input/event53/device/capabilities/ev", "19\n");
    tree.write("sys/class/input/event53/device/capabilities/abs", "3f\n");
    tree.write("dev/input/event53", "");

    let devs = discover_gamepads(&tree.0.join("sys"), &tree.0.join("dev"));
    assert_eq!(devs.len(), 3, "expected paired + L + R");
    assert_eq!(devs[0].kind, "joycon_pair");
    assert_eq!(devs[0].id, "joycon_pair:event50+event52");
    assert_eq!(devs[0].battery_pct, Some(65));
    assert_eq!(devs[0].battery_status.as_deref(), Some("Charging"));
    assert!(devs[0].capabilities.left_stick && devs[0].capabilities.right_stick);
    assert!(devs[0].capabilities.left_trigger && devs[0].capabilities.right_trigger);
    assert!(!devs[0].capabilities.analog_triggers);
    assert!(!devs[0].capabilities.single_motor);
    assert!(devs[0].capabilities.gyro && devs[0].capabilities.rumble);
    assert_eq!(devs[0].capabilities.player_led_count, 4);
    assert!(devs[0].evdev_main.is_some() && devs[0].evdev_secondary_main.is_some());
    assert!(devs[0].evdev_imu.is_some() && devs[0].evdev_secondary_imu.is_some());

    let jc_l = devs.iter().find(|d| d.kind == "joycon_l").expect("joycon_l");
    assert!(jc_l.capabilities.sticks && jc_l.capabilities.left_stick && !jc_l.capabilities.right_stick);
    assert!(jc_l.capabilities.triggers && jc_l.capabilities.left_trigger && !jc_l.capabilities.right_trigger);
    assert!(jc_l.capabilities.single_motor && jc_l.capabilities.share_button && jc_l.capabilities.gyro);
    assert_eq!(jc_l.battery_pct, Some(65));

    let jc_r = devs.iter().find(|d| d.kind == "joycon_r").expect("joycon_r");
    assert!(jc_r.capabilities.sticks && !jc_r.capabilities.left_stick && jc_r.capabilities.right_stick);
    assert!(jc_r.capabilities.triggers && !jc_r.capabilities.left_trigger && jc_r.capabilities.right_trigger);
    assert!(jc_r.capabilities.single_motor && !jc_r.capabilities.share_button && jc_r.capabilities.gyro);
    assert_eq!(jc_r.battery_pct, Some(100));

    // Side-rail SL/SR mapping must never leak into opposite shoulder/trigger
    let cal = EvdevAxisCalibration::default();
    let mut fl = GamepadFrame::default();
    apply_evdev_main_event_for_kind(&mut fl, &cal, "joycon_l", 0x01, 0x137, 1); // BTN_TR -> SL_L
    apply_evdev_main_event_for_kind(&mut fl, &cal, "joycon_l", 0x01, 0x139, 1); // BTN_TR2 -> SR_L
    apply_evdev_main_event_for_kind(&mut fl, &cal, "joycon_l", 0x01, 0x138, 1); // BTN_TL2 -> ZL
    assert_ne!(fl.buttons & BTN_SL_L, 0);
    assert_ne!(fl.buttons & BTN_SR_L, 0);
    assert_eq!(fl.buttons & (1 << 9), 0, "must not set R1 on joycon_l");
    assert_eq!(fl.l2, 1.0);
    assert_eq!(fl.r2, 0.0);

    let mut fr = GamepadFrame::default();
    apply_evdev_main_event_for_kind(&mut fr, &cal, "joycon_r", 0x01, 0x136, 1); // BTN_TL -> SL_R
    apply_evdev_main_event_for_kind(&mut fr, &cal, "joycon_r", 0x01, 0x138, 1); // BTN_TL2 -> SR_R
    apply_evdev_main_event_for_kind(&mut fr, &cal, "joycon_r", 0x01, 0x139, 1); // BTN_TR2 -> ZR
    assert_ne!(fr.buttons & BTN_SL_R, 0);
    assert_ne!(fr.buttons & BTN_SR_R, 0);
    assert_eq!(fr.buttons & (1 << 8), 0, "must not set L1 on joycon_r");
    assert_eq!(fr.r2, 1.0);
    assert_eq!(fr.l2, 0.0);

    // Paired player_leds write + restore covers both left and right Joy-Cons
    let svc = GamepadTesterService::new(tree.0.join("sys"), tree.0.join("dev"));
    let res = svc.set_feature("joycon_pair:event50+event52", "player_leds", &json!({ "mask": 0b1010 }));
    assert_eq!(res["ok"], true);
    assert_eq!(fs::read_to_string(tree.0.join("sys/class/input/event50/device/device/leds/0005:057E:2006.0001:green:player-2/brightness")).unwrap().trim(), "1");
    assert_eq!(fs::read_to_string(tree.0.join("sys/class/input/event52/device/device/leds/0005:057E:2007.0002:green:player-4/brightness")).unwrap().trim(), "1");
    svc.set_feature("joycon_pair:event50+event52", "restore", &json!({}));
    assert_eq!(fs::read_to_string(tree.0.join("sys/class/input/event50/device/device/leds/0005:057E:2006.0001:green:player-2/brightness")).unwrap().trim(), "0");
    assert_eq!(fs::read_to_string(tree.0.join("sys/class/input/event52/device/device/leds/0005:057E:2007.0002:green:player-2/brightness")).unwrap().trim(), "1");
    assert_eq!(fs::read_to_string(tree.0.join("sys/class/input/event52/device/device/leds/0005:057E:2007.0002:green:player-4/brightness")).unwrap().trim(), "0");
}

#[test]
fn joycon_hid_0x30_parser_decodes_real_sticks_buttons_and_mirrored_imu() {
    use crate::gamepad_tester::{BTN_SHARE, BTN_SL_L, BTN_SR_R, parse_joycon_hid_report};
    use crate::hid_watch::{BTN_A, BTN_B, BTN_DU, BTN_L1, BTN_R1, BTN_STEAM};

    // Exact 49-byte 0x30 packets captured from real Joy-Con (L) and Joy-Con (R) on Steam Deck
    let mut pkt_l: [u8; 49] = [
        0x30, 0xf6, 0x8e, 0x00, 0x00, 0x00, 0x00, 0xf8, 0x7f, 0xff, 0x07, 0x80, 0x09,
        0xea, 0xf6, 0xb7, 0x0c, 0x3f, 0x03, 0x02, 0x00, 0x00, 0x00, 0x42, 0x00,
        0xf3, 0xf6, 0xbf, 0x0c, 0x46, 0x03, 0x00, 0x00, 0x00, 0x00, 0x3f, 0x00,
        0xf4, 0xf6, 0xc3, 0x0c, 0x48, 0x03, 0x00, 0x00, 0x00, 0x00, 0x40, 0x00,
    ];
    let mut pkt_r: [u8; 49] = [
        0x30, 0x65, 0x8e, 0x00, 0x00, 0x00, 0x00, 0xf8, 0x7f, 0xff, 0x07, 0x80, 0x09,
        0x8c, 0xfb, 0xf4, 0xf0, 0xc1, 0xfc, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x94, 0xfb, 0xe9, 0xf0, 0xc3, 0xfc, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x8c, 0xfb, 0xf0, 0xf0, 0xc6, 0xfc, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ];

    // Idle centered sticks & 1.00g gravity magnitude
    let sl = parse_joycon_hid_report(&pkt_l, true).expect("parse L");
    assert_eq!(sl.stick_raw_x, 2048);
    assert_eq!(sl.stick_raw_y, 2047);
    assert_eq!(sl.buttons, 0);
    assert_eq!(sl.trigger, 0.0);
    let g_l = (sl.accel.x.powi(2) + sl.accel.y.powi(2) + sl.accel.z.powi(2)).sqrt();
    assert!((g_l - 1.0).abs() < 0.05, "expected ~1g on Joy-Con L, got {g_l}");
    assert!(sl.gyro.z > 3.0 && sl.gyro.z < 5.0);

    let sr = parse_joycon_hid_report(&pkt_r, false).expect("parse R");
    assert_eq!(sr.stick_raw_x, 2047);
    assert_eq!(sr.stick_raw_y, 2048);
    let g_r = (sr.accel.x.powi(2) + sr.accel.y.powi(2) + sr.accel.z.powi(2)).sqrt();
    assert!((g_r - 1.0).abs() < 0.05, "expected ~1g on Joy-Con R, got {g_r}");
    // Right Joy-Con mirrored Y & Z signs match Left Joy-Con viewer orientation
    assert!(sl.accel.x > 0.5 && sr.accel.x > 0.5);
    assert!(sl.accel.z > 0.1 && sr.accel.z > 0.1);

    // Button bit decoding including SL/SR, ZL/ZR, CAP, HOME, Nintendo A/B
    pkt_l[4] = 0x20; // CAP
    pkt_l[5] = 0x02 | 0x20 | 0x40 | 0x80; // UP | SL_L | L | ZL
    let sl2 = parse_joycon_hid_report(&pkt_l, true).unwrap();
    assert_eq!(sl2.buttons, BTN_DU | BTN_SL_L | BTN_L1 | BTN_SHARE);
    assert_eq!(sl2.trigger, 1.0);

    pkt_r[3] = 0x04 | 0x08 | 0x10 | 0x40 | 0x80; // B(BTN_A) | A(BTN_B) | SR_R | R | ZR
    pkt_r[4] = 0x10; // HOME
    let sr2 = parse_joycon_hid_report(&pkt_r, false).unwrap();
    assert_eq!(sr2.buttons, BTN_A | BTN_B | BTN_SR_R | BTN_R1 | BTN_STEAM);
    assert_eq!(sr2.trigger, 1.0);

    // Non-0x30 or short packets are ignored cleanly
    assert!(parse_joycon_hid_report(&[0x3f; 49], true).is_none());
    assert!(parse_joycon_hid_report(&[0x30; 20], true).is_none());
}

#[test]
fn joycon_evdev_stick_corrupt_preserves_official_sticks_and_catches_broken_spi() {
    use crate::gamepad_tester::joycon_evdev_stick_corrupt;

    // Official Joy-Con with intact SPI calibration at rest (even with 15% real drift) stays on evdev
    assert!(!joycon_evdev_stick_corrupt(0.0, 0.0, 1940, 2140));
    assert!(!joycon_evdev_stick_corrupt(0.15, -0.12, 2050, 2040));
    // Official Joy-Con held deflected while opening page stays on evdev
    assert!(!joycon_evdev_stick_corrupt(0.95, 0.0, 3450, 2048));
    assert!(!joycon_evdev_stick_corrupt(-0.85, 0.70, 720, 980));

    // Corrupted SPI calibration: raw 0x30 reports centered (~2048) while evdev pins far off-center
    assert!(joycon_evdev_stick_corrupt(-1.0, -1.0, 2048, 2047));
    assert!(joycon_evdev_stick_corrupt(-0.5, 0.5, 2047, 2048));
}

#[test]
fn joycon_pair_and_dualsense_hid_fifos_stream_and_rumble() {
    use crate::gamepad_tester::{BTN_SL_L, BTN_SR_R};
    use crate::hid_watch::{BTN_A, BTN_DU};
    use serde_json::json;

    // 1. Paired Joy-Con with evdev main (L+R) and passive 0x30 hidraw (L+R), no evdev IMU -> hidraw IMU fallback + dual-IMU switch
    let tree = TempTree::new("jcstream");
    for (ev, name, pid, uniq, key_mask, abs_mask, hid_idx) in [
        ("event60", "Joy-Con (L)", "2006", "98:b6:e9:01:64:bd", "f00000000 0 0 0 27e0000000000000 0 0 0 0", "3", "4"),
        ("event62", "Joy-Con (R)", "2007", "98:b6:e9:01:66:d9", "5bdb000000000000 0 0 0 0", "18", "5"),
    ] {
        tree.write(&format!("sys/class/input/{ev}/device/name"), format!("{name}\n"));
        tree.write(&format!("sys/class/input/{ev}/device/id/vendor"), "057e\n");
        tree.write(&format!("sys/class/input/{ev}/device/id/product"), format!("{pid}\n"));
        tree.write(&format!("sys/class/input/{ev}/device/id/bustype"), "0005\n");
        tree.write(&format!("sys/class/input/{ev}/device/phys"), "14:80:cc:94:0b:7b\n");
        tree.write(&format!("sys/class/input/{ev}/device/uniq"), format!("{uniq}\n"));
        tree.write(&format!("sys/class/input/{ev}/device/capabilities/ev"), "20000b\n");
        tree.write(&format!("sys/class/input/{ev}/device/capabilities/key"), format!("{key_mask}\n"));
        tree.write(&format!("sys/class/input/{ev}/device/capabilities/abs"), format!("{abs_mask}\n"));
        tree.write(&format!("sys/class/input/{ev}/device/capabilities/ff"), "107030000 0\n");
        tree.mkfifo(&format!("dev/input/{ev}"));
        tree.write(
            &format!("sys/class/hidraw/hidraw{hid_idx}/device/uevent"),
            format!("HID_ID=0005:0000057E:0000{pid}\nHID_UNIQ={uniq}\nHID_PHYS=14:80:cc:94:0b:7b\n"),
        );
        tree.mkfifo(&format!("dev/hidraw{hid_idx}"));
    }

    let svc = GamepadTesterService::new(tree.0.join("sys"), tree.0.join("dev"));
    let frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let f_ref = frames.clone();
    let emit: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(move |v| {
        f_ref.lock().unwrap().push(v);
    });

    let ev_l = tree.0.join("dev/input/event60");
    let ev_r = tree.0.join("dev/input/event62");
    let hid_l = tree.0.join("dev/hidraw4");
    let hid_r = tree.0.join("dev/hidraw5");

    let writer = thread::spawn(move || {
        let mut wl = OpenOptions::new().write(true).open(&ev_l).unwrap();
        let mut wr = OpenOptions::new().write(true).open(&ev_r).unwrap();
        let mut hl = OpenOptions::new().write(true).open(&hid_l).unwrap();
        let mut hr = OpenOptions::new().write(true).open(&hid_r).unwrap();

        let mut pkt_l = [0u8; 49];
        pkt_l[0] = 0x30;
        pkt_l[6] = 0x00; pkt_l[7] = 0xf8; pkt_l[8] = 0x7f;
        for s in 0..3 {
            let b = 13 + s * 12;
            pkt_l[b + 4..b + 6].copy_from_slice(&4096i16.to_le_bytes()); // +1g Z
            pkt_l[b + 6..b + 8].copy_from_slice(&100i16.to_le_bytes());
        }
        let mut pkt_r = [0u8; 49];
        pkt_r[0] = 0x30;
        pkt_r[9] = 0xff; pkt_r[10] = 0x07; pkt_r[11] = 0x80;
        for s in 0..3 {
            let b = 13 + s * 12;
            pkt_r[b + 4..b + 6].copy_from_slice(&(-4096i16).to_le_bytes()); // +1g Z mirrored
            pkt_r[b + 6..b + 8].copy_from_slice(&1500i16.to_le_bytes()); // strong R gyro spike
        }

        wl.write_all(&encode_evdev_event(1, 0, 0x01, 0x220, 1)).unwrap(); // BTN_DPAD_UP
        wl.write_all(&encode_evdev_event(1, 1000, 0x01, 0x137, 1)).unwrap(); // SL_L
        wl.write_all(&encode_evdev_event(1, 2000, 0x00, 0x00, 0)).unwrap();
        wr.write_all(&encode_evdev_event(1, 2000, 0x01, 0x130, 1)).unwrap(); // BTN_SOUTH
        wr.write_all(&encode_evdev_event(1, 3000, 0x01, 0x138, 1)).unwrap(); // SR_R
        wr.write_all(&encode_evdev_event(1, 4000, 0x00, 0x00, 0)).unwrap();

        hl.write_all(&pkt_l).unwrap();
        hr.write_all(&pkt_r).unwrap();
        thread::sleep(Duration::from_millis(250));
        // Now spike L gyro higher than R gyro to exercise switching back to primary IMU
        for s in 0..3 {
            let b = 13 + s * 12;
            pkt_l[b + 6..b + 8].copy_from_slice(&3000i16.to_le_bytes());
            pkt_r[b + 6..b + 8].copy_from_slice(&0i16.to_le_bytes());
        }
        hl.write_all(&pkt_l).unwrap();
        hr.write_all(&pkt_r).unwrap();
        thread::sleep(Duration::from_millis(60));
    });

    let st = svc.set_active(true, Some("joycon_pair:event60+event62"), emit.clone());
    assert_eq!(st["active"], true);
    writer.join().unwrap();
    svc.set_active(false, None, emit.clone());

    let seen = frames.lock().unwrap();
    assert!(seen.iter().any(|f| {
        let b = f["buttons"].as_u64().unwrap_or(0) as u32;
        (b & BTN_DU) != 0 && (b & BTN_SL_L) != 0 && (b & BTN_A) != 0 && (b & BTN_SR_R) != 0
    }), "paired Joy-Con should merge L & R evdev buttons including SL_L and SR_R");
    assert!(seen.iter().any(|f| f["imu"]["available"] == true && f["imu"]["accel"]["z"].as_f64().unwrap_or(0.0) > 0.5));
    drop(seen);

    // Trigger rumble branches on paired Joy-Con (both, left-only, right-only, zero) & single_motor
    let r_zero = svc.trigger_rumble("joycon_pair:event60+event62", 0.0, 0.0, 50);
    assert_eq!(r_zero["ok"], true);
    let _ = svc.trigger_rumble("joycon_pair:event60+event62", 0.6, 0.0, 50);
    let _ = svc.trigger_rumble("joycon_pair:event60+event62", 0.0, 0.6, 50);
    let _ = svc.trigger_rumble("joycon_pair:event60+event62", 0.6, 0.6, 50);
    let _ = svc.trigger_rumble("evdev:event60", 0.5, 0.0, 50);

    // 2. Paired Joy-Con with dual evdev IMU FIFOs (healthy official Joy-Con path)
    let tree2 = TempTree::new("jcimu");
    for (ev, imu_ev, name, pid, uniq, key_mask, abs_mask) in [
        ("event70", "event71", "Joy-Con (L)", "2006", "aa:00:00:00:00:01", "f00000000 0 0 0 27e0000000000000 0 0 0 0", "3"),
        ("event72", "event73", "Joy-Con (R)", "2007", "aa:00:00:00:00:02", "5bdb000000000000 0 0 0 0", "18"),
    ] {
        tree2.write(&format!("sys/class/input/{ev}/device/name"), format!("{name}\n"));
        tree2.write(&format!("sys/class/input/{ev}/device/id/vendor"), "057e\n");
        tree2.write(&format!("sys/class/input/{ev}/device/id/product"), format!("{pid}\n"));
        tree2.write(&format!("sys/class/input/{ev}/device/id/bustype"), "0005\n");
        tree2.write(&format!("sys/class/input/{ev}/device/uniq"), format!("{uniq}\n"));
        tree2.write(&format!("sys/class/input/{ev}/device/capabilities/ev"), "20000b\n");
        tree2.write(&format!("sys/class/input/{ev}/device/capabilities/key"), format!("{key_mask}\n"));
        tree2.write(&format!("sys/class/input/{ev}/device/capabilities/abs"), format!("{abs_mask}\n"));
        tree2.mkfifo(&format!("dev/input/{ev}"));

        tree2.write(&format!("sys/class/input/{imu_ev}/device/name"), format!("{name} (IMU)\n"));
        tree2.write(&format!("sys/class/input/{imu_ev}/device/id/vendor"), "057e\n");
        tree2.write(&format!("sys/class/input/{imu_ev}/device/id/product"), format!("{pid}\n"));
        tree2.write(&format!("sys/class/input/{imu_ev}/device/id/bustype"), "0005\n");
        tree2.write(&format!("sys/class/input/{imu_ev}/device/uniq"), format!("{uniq}\n"));
        tree2.write(&format!("sys/class/input/{imu_ev}/device/capabilities/ev"), "19\n");
        tree2.write(&format!("sys/class/input/{imu_ev}/device/capabilities/abs"), "3f\n");
        tree2.mkfifo(&format!("dev/input/{imu_ev}"));
    }

    let svc2 = GamepadTesterService::new(tree2.0.join("sys"), tree2.0.join("dev"));
    let frames2: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let f2_ref = frames2.clone();
    let emit2: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(move |v| {
        f2_ref.lock().unwrap().push(v);
    });
    let e70 = tree2.0.join("dev/input/event70");
    let e71 = tree2.0.join("dev/input/event71");
    let e72 = tree2.0.join("dev/input/event72");
    let e73 = tree2.0.join("dev/input/event73");
    let w2 = thread::spawn(move || {
        let _w0 = OpenOptions::new().write(true).open(&e70).unwrap();
        let mut w1 = OpenOptions::new().write(true).open(&e71).unwrap();
        let _w2f = OpenOptions::new().write(true).open(&e72).unwrap();
        let mut w3 = OpenOptions::new().write(true).open(&e73).unwrap();
        w1.write_all(&encode_evdev_event(1, 0, 0x03, 0x02, 8192)).unwrap(); // L accel Z = 1g
        w1.write_all(&encode_evdev_event(1, 1000, 0x00, 0x00, 0)).unwrap();
        w3.write_all(&encode_evdev_event(1, 2000, 0x03, 0x02, 8192)).unwrap(); // R accel Z = 1g
        w3.write_all(&encode_evdev_event(1, 2000, 0x03, 0x03, 1600)).unwrap(); // R gyro spike -> switch to R
        w3.write_all(&encode_evdev_event(1, 3000, 0x00, 0x00, 0)).unwrap();
        thread::sleep(Duration::from_millis(270));
        w1.write_all(&encode_evdev_event(1, 280000, 0x03, 0x03, 3200)).unwrap(); // L gyro spike -> switch back to L
        w1.write_all(&encode_evdev_event(1, 281000, 0x00, 0x00, 0)).unwrap();
        thread::sleep(Duration::from_millis(60));
    });
    assert_eq!(svc2.set_active(true, Some("joycon_pair:event70+event72"), emit2.clone())["active"], true);
    w2.join().unwrap();
    svc2.set_active(false, None, emit2.clone());
    assert!(frames2.lock().unwrap().iter().any(|f| f["imu"]["available"] == true && f["imu"]["accel"]["z"].as_f64().unwrap_or(0.0) > 0.5));

    // 3. DualSense Bluetooth hidraw FIFO (0x31 report: mute + 2-finger multitouch + release)
    let tree3 = TempTree::new("dshid");
    tree3.write("sys/class/input/event80/device/name", "DualSense Wireless Controller\n");
    tree3.write("sys/class/input/event80/device/id/vendor", "054c\n");
    tree3.write("sys/class/input/event80/device/id/product", "0ce6\n");
    tree3.write("sys/class/input/event80/device/id/bustype", "0005\n");
    tree3.write("sys/class/input/event80/device/uniq", "11:22:33:44:55:66\n");
    tree3.write("sys/class/input/event80/device/capabilities/ev", "b\n");
    tree3.write("sys/class/input/event80/device/capabilities/key", cap_mask_for_bits(&[0x130, 0x131]));
    tree3.write("sys/class/input/event80/device/capabilities/abs", cap_mask_for_bits(&[0x00, 0x01, 0x02, 0x03, 0x04, 0x05]));
    tree3.mkfifo("dev/input/event80");
    tree3.write(
        "sys/class/hidraw/hidraw8/device/uevent",
        "HID_ID=0005:0000054C:00000CE6\nHID_UNIQ=11:22:33:44:55:66\n",
    );
    tree3.mkfifo("dev/hidraw8");

    let svc3 = GamepadTesterService::new(tree3.0.join("sys"), tree3.0.join("dev"));
    let frames3: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let f3_ref = frames3.clone();
    let emit3: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(move |v| {
        f3_ref.lock().unwrap().push(v);
    });
    let e80 = tree3.0.join("dev/input/event80");
    let h8 = tree3.0.join("dev/hidraw8");
    let w3 = thread::spawn(move || {
        let _we = OpenOptions::new().write(true).open(&e80).unwrap();
        let mut wh = OpenOptions::new().write(true).open(&h8).unwrap();
        let mut rep = [0u8; 78];
        rep[0] = 0x31;
        rep[1] = 0x02;
        rep[11] = 0x06; // mute + pad click
        // Finger 0 active at (960, 540), Finger 1 active at (1200, 400)
        rep[34] = 0x01;
        rep[35] = (960 & 0xff) as u8;
        rep[36] = (((960 >> 8) & 0x0f) | ((540 & 0x0f) << 4)) as u8;
        rep[37] = (540 >> 4) as u8;
        rep[38] = 0x02;
        rep[39] = (1200 & 0xff) as u8;
        rep[40] = (((1200 >> 8) & 0x0f) | ((400 & 0x0f) << 4)) as u8;
        rep[41] = (400 >> 4) as u8;
        wh.write_all(&rep).unwrap();
        thread::sleep(Duration::from_millis(50));
        // Release both fingers + mute off + pad click off
        rep[11] = 0x00;
        rep[34] = 0x81;
        rep[38] = 0x82;
        wh.write_all(&rep).unwrap();
        thread::sleep(Duration::from_millis(50));
    });
    assert_eq!(svc3.set_active(true, Some("evdev:event80"), emit3.clone())["active"], true);
    w3.join().unwrap();
    svc3.set_active(false, None, emit3.clone());
    assert!(frames3.lock().unwrap().iter().any(|f| f["pads"]["left"]["touched"] == true && f["pads"]["second"]["touched"] == true));
    let _ = svc3.set_feature("evdev:event80", "mute_led", &json!({"mode": "pulse"}));
    let _ = svc3.set_feature("evdev:event80", "mute_led", &json!({"mode": "on"}));
    let _ = svc3.set_feature("evdev:event80", "mute_led", &json!({"mode": "off"}));
    let _ = svc3.set_feature("evdev:event80", "unknown_feature", &json!({}));
}

#[test]
fn gamepad_tester_classifiers_joycon_bits_and_feature_edges() {
    use crate::gamepad_tester::{
        BTN_SHARE, BTN_SL_L, BTN_SL_R, BTN_SR_L, BTN_SR_R, EvdevAxisCalibration, GamepadFrame,
        apply_evdev_main_event_for_kind, classify_controller_kind, classify_transport,
        evdev_button_bit, parse_joycon_hid_report,
    };
    use crate::hid_watch::{
        BTN_A, BTN_B, BTN_DD, BTN_DL, BTN_DR, BTN_DU, BTN_L1, BTN_L3, BTN_MENU, BTN_R1, BTN_R3,
        BTN_STEAM, BTN_VIEW, BTN_X, BTN_Y,
    };
    use serde_json::json;

    // Classifiers & transport edge cases
    assert_eq!(classify_controller_kind("28de", "1205", "Steam Deck"), "steam_deck");
    assert_eq!(classify_controller_kind("054c", "0ce6", "DualSense"), "dualsense");
    assert_eq!(classify_controller_kind("054c", "0df2", "DualSense Edge"), "dualsense");
    assert_eq!(classify_controller_kind("054c", "09cc", "DualShock 4"), "dualshock");
    assert_eq!(classify_controller_kind("057e", "2006", "Joy-Con (L)"), "joycon_l");
    assert_eq!(classify_controller_kind("057e", "2007", "Joy-Con (R)"), "joycon_r");
    assert_eq!(classify_controller_kind("057e", "2008", "Nintendo Switch Combined Joy-Cons"), "joycon_pair");
    assert_eq!(classify_controller_kind("057e", "2009", "Pro Controller"), "switch");
    assert_eq!(classify_controller_kind("045e", "0b13", "Xbox Wireless Controller"), "xbox");
    assert_eq!(classify_controller_kind("2dc8", "310a", "8BitDo Pro Controller"), "generic");
    assert_eq!(classify_transport("0005"), "bluetooth");
    assert_eq!(classify_transport("5"), "bluetooth");
    assert_eq!(classify_transport("0003"), "usb");
    assert_eq!(classify_transport("0006"), "usb");

    // Exhaustive Joy-Con 0x30 left & right button bits + stick normalization
    let mut pkt_l = [0u8; 49];
    pkt_l[0] = 0x30;
    pkt_l[4] = 0x01 | 0x08 | 0x20; // VIEW | L3 | SHARE
    pkt_l[5] = 0xff; // DD|DU|DR|DL|SR_L|SL_L|L1|ZL
    let sl = parse_joycon_hid_report(&pkt_l, true).unwrap();
    assert_eq!(
        sl.buttons,
        BTN_DD | BTN_DU | BTN_DR | BTN_DL | BTN_SR_L | BTN_SL_L | BTN_L1 | BTN_VIEW | BTN_L3 | BTN_SHARE
    );
    assert_eq!(sl.trigger, 1.0);

    let mut pkt_r = [0u8; 49];
    pkt_r[0] = 0x30;
    pkt_r[3] = 0xff; // Y|X|B(A)|A(B)|SR_R|SL_R|R1|ZR
    pkt_r[4] = 0x02 | 0x04 | 0x10; // MENU | R3 | STEAM
    let sr = parse_joycon_hid_report(&pkt_r, false).unwrap();
    assert_eq!(
        sr.buttons,
        BTN_Y | BTN_X | BTN_A | BTN_B | BTN_SR_R | BTN_SL_R | BTN_R1 | BTN_MENU | BTN_R3 | BTN_STEAM
    );
    assert_eq!(sr.trigger, 1.0);

    // Key release branches for joycon_l & joycon_r rail buttons and triggers
    let cal = EvdevAxisCalibration::default();
    let mut f = GamepadFrame::default();
    for (kind, code) in [
        ("joycon_l", 0x137u16), ("joycon_l", 0x139), ("joycon_l", 0x138),
        ("joycon_r", 0x136), ("joycon_r", 0x138), ("joycon_r", 0x139),
        ("generic", 0x130), ("generic", 0x138), ("generic", 0x139),
    ] {
        apply_evdev_main_event_for_kind(&mut f, &cal, kind, 0x01, code, 1);
        apply_evdev_main_event_for_kind(&mut f, &cal, kind, 0x01, code, 0);
    }
    assert_eq!(f.buttons, 0);
    assert_eq!(f.l2, 0.0);
    assert_eq!(f.r2, 0.0);

    // HAT0X / HAT0Y positive, negative, and center branches
    for (code, val) in [(0x10u16, -1), (0x10, 1), (0x10, 0), (0x11, -1), (0x11, 1), (0x11, 0)] {
        apply_evdev_main_event_for_kind(&mut f, &cal, "generic", 0x03, code, val);
    }
    assert_eq!(f.buttons, 0);
    assert!(evdev_button_bit(0x2c0).is_some());
    assert!(evdev_button_bit(0x2c1).is_some());
    assert!(evdev_button_bit(0x2c2).is_some());
    assert!(evdev_button_bit(0x2c3).is_some());
    assert!(evdev_button_bit(0x0063).is_some()); // KEY_SYSRQ
    assert!(evdev_button_bit(0x00a7).is_some()); // KEY_RECORD
    assert!(evdev_button_bit(0xffff).is_none());

    // Discovery filters: virtual keyboard/mouse/steam virtual gamepad skipped, joycond combined allowed, capacity_level variants
    let tree = TempTree::new("edges");
    // Should be filtered out
    for (ev, name, bus, phys) in [
        ("event1", "Steam Virtual Gamepad", "0003", "usb-1"),
        ("event2", "USB Gaming Keyboard", "0003", "usb-2"),
        ("event3", "Virtual Mouse", "0006", ""),
        ("event4", "Generic Virtual Pad", "0006", ""),
    ] {
        tree.write(&format!("sys/class/input/{ev}/device/name"), format!("{name}\n"));
        tree.write(&format!("sys/class/input/{ev}/device/id/vendor"), "1234\n");
        tree.write(&format!("sys/class/input/{ev}/device/id/product"), "5678\n");
        tree.write(&format!("sys/class/input/{ev}/device/id/bustype"), format!("{bus}\n"));
        tree.write(&format!("sys/class/input/{ev}/device/phys"), format!("{phys}\n"));
        tree.write(&format!("sys/class/input/{ev}/device/capabilities/ev"), "b\n");
        tree.write(&format!("sys/class/input/{ev}/device/capabilities/key"), cap_mask_for_bits(&[0x130]));
        tree.write(&format!("sys/class/input/{ev}/device/capabilities/abs"), cap_mask_for_bits(&[0x00, 0x01]));
        tree.write(&format!("dev/input/{ev}"), "");
    }
    // joycond Combined Joy-Cons (BUS_VIRTUAL, empty phys) MUST pass filter
    tree.write("sys/class/input/event9/device/name", "Nintendo Switch Combined Joy-Cons\n");
    tree.write("sys/class/input/event9/device/id/vendor", "057e\n");
    tree.write("sys/class/input/event9/device/id/product", "2008\n");
    tree.write("sys/class/input/event9/device/id/bustype", "0006\n");
    tree.write("sys/class/input/event9/device/phys", "\n");
    tree.write("sys/class/input/event9/device/capabilities/ev", "b\n");
    tree.write("sys/class/input/event9/device/capabilities/key", cap_mask_for_bits(&[0x130, 0x138, 0x139]));
    tree.write("sys/class/input/event9/device/capabilities/abs", cap_mask_for_bits(&[0x00, 0x01, 0x03, 0x04]));
    tree.write("sys/class/input/event9/device/device/power_supply/nintendo_bat/capacity_level", "Low\n");
    tree.write("sys/class/input/event9/device/device/power_supply/nintendo_bat/status", "Discharging\n");
    tree.write("dev/input/event9", "");

    let svc = GamepadTesterService::new(tree.0.join("sys"), tree.0.join("dev"));
    let devs = svc.list_devices()["devices"].as_array().unwrap().clone();
    assert_eq!(devs.len(), 1);
    assert_eq!(devs[0]["kind"], "joycon_pair");
    assert_eq!(devs[0]["battery_pct"], 25);

    // Feature error paths on device without LEDs/triggers
    assert_eq!(svc.set_feature("evdev:missing", "lightbar", &json!({}) )["ok"], false);
    assert_eq!(svc.set_feature("evdev:event9", "lightbar", &json!({"r": 255, "g": 0, "b": 0}))["ok"], false);
    assert_eq!(svc.set_feature("evdev:event9", "player_leds", &json!({"mask": 1}))["ok"], false);
    assert_eq!(svc.set_feature("evdev:event9", "guide_led", &json!({"brightness": 50}))["ok"], false);
    assert_eq!(svc.set_feature("evdev:event9", "mute_led", &json!({"mode": "on"}))["ok"], false);
    assert_eq!(svc.set_feature("evdev:event9", "adaptive_trigger", &json!({"mode": "bow"}))["ok"], false);
    assert_eq!(svc.trigger_rumble("evdev:missing", 0.5, 0.5, 50)["ok"], false);
}

#[test]
fn audit_regression_protocol_identity_recovery_and_closed_guard() {
    use serde_json::json;
    use std::os::unix::fs::PermissionsExt;

    // 1. P1-10: PlayStation positional BTN_NORTH (0x133 = Triangle -> BTN_Y) & BTN_WEST (0x134 = Square -> BTN_X)
    let cal = EvdevAxisCalibration::default();
    let mut ps_frame = GamepadFrame::default();
    apply_evdev_main_event_for_kind(&mut ps_frame, &cal, "dualsense", 0x01, 0x133, 1);
    assert_eq!(ps_frame.buttons, BTN_Y, "DualSense BTN_NORTH must map to Triangle (BTN_Y)");
    apply_evdev_main_event_for_kind(&mut ps_frame, &cal, "dualsense", 0x01, 0x133, 0);
    apply_evdev_main_event_for_kind(&mut ps_frame, &cal, "dualsense", 0x01, 0x134, 1);
    assert_eq!(ps_frame.buttons, BTN_X, "DualSense BTN_WEST must map to Square (BTN_X)");

    let mut ds4_frame = GamepadFrame::default();
    apply_evdev_main_event_for_kind(&mut ds4_frame, &cal, "dualshock", 0x01, 0x133, 1);
    assert_eq!(ds4_frame.buttons, BTN_Y);
    apply_evdev_main_event_for_kind(&mut ds4_frame, &cal, "dualshock", 0x01, 0x134, 1);
    assert_eq!(ds4_frame.buttons, BTN_Y | BTN_X);

    // Non-PlayStation controllers keep legacy BTN_NORTH -> BTN_X / BTN_WEST -> BTN_Y mapping
    let mut xb_frame = GamepadFrame::default();
    apply_evdev_main_event_for_kind(&mut xb_frame, &cal, "xbox", 0x01, 0x133, 1);
    assert_eq!(xb_frame.buttons, BTN_X);
    apply_evdev_main_event_for_kind(&mut xb_frame, &cal, "xbox", 0x01, 0x134, 1);
    assert_eq!(xb_frame.buttons, BTN_X | BTN_Y);

    // 2. P1-11: Linux hid-nintendo HOME LED named :blue:player-5 must classify as guide_led, not 5th player LED
    let tree_nin = TempTree::new("ninhom");
    tree_nin.write("sys/class/input/event10/device/name", "Nintendo Switch Pro Controller\n");
    tree_nin.write("sys/class/input/event10/device/id/vendor", "057e\n");
    tree_nin.write("sys/class/input/event10/device/id/product", "2009\n");
    tree_nin.write("sys/class/input/event10/device/id/bustype", "0005\n");
    tree_nin.write("sys/class/input/event10/device/uniq", "98:b6:e9:11:22:33\n");
    tree_nin.write("sys/class/input/event10/device/capabilities/ev", "20000b\n");
    tree_nin.write("sys/class/input/event10/device/capabilities/key", "7cdb000000000000 0 0 0 0\n");
    tree_nin.write("sys/class/input/event10/device/capabilities/abs", "3003f\n");
    for i in 1..=4 {
        tree_nin.write(&format!("sys/class/input/event10/device/leds/input10:green:player-{i}/brightness"), "1\n");
    }
    tree_nin.write("sys/class/input/event10/device/leds/input10:blue:player-5/brightness", "15\n");
    tree_nin.write("sys/class/input/event10/device/leds/input10:blue:player-5/max_brightness", "15\n");
    tree_nin.write("dev/input/event10", "");

    let devs_nin = discover_gamepads(&tree_nin.0.join("sys"), &tree_nin.0.join("dev"));
    assert_eq!(devs_nin.len(), 1);
    assert_eq!(devs_nin[0].led_player_paths.len(), 4, "player-1..4 only");
    assert!(devs_nin[0].led_guide_path.is_some(), ":blue:player-5 must map to guide_led");
    assert_eq!(devs_nin[0].guide_led_pct, Some(100));

    // 3. P0-02: Two DualSense controllers; A missing hidraw must NEVER cross-match B's hidraw with different uniq
    let tree_ds = TempTree::new("dsuniq");
    for (ev, uniq, phys) in [
        ("event20", "aa:bb:cc:dd:ee:01", "usb-0000:04:00.3-1/input0"),
        ("event21", "aa:bb:cc:dd:ee:02", "usb-0000:04:00.3-2/input0"),
    ] {
        tree_ds.write(&format!("sys/class/input/{ev}/device/name"), "DualSense Wireless Controller\n");
        tree_ds.write(&format!("sys/class/input/{ev}/device/id/vendor"), "054c\n");
        tree_ds.write(&format!("sys/class/input/{ev}/device/id/product"), "0ce6\n");
        tree_ds.write(&format!("sys/class/input/{ev}/device/id/bustype"), "0003\n");
        tree_ds.write(&format!("sys/class/input/{ev}/device/uniq"), format!("{uniq}\n"));
        tree_ds.write(&format!("sys/class/input/{ev}/device/phys"), format!("{phys}\n"));
        tree_ds.write(&format!("sys/class/input/{ev}/device/capabilities/ev"), "20000b\n");
        tree_ds.write(&format!("sys/class/input/{ev}/device/capabilities/key"), "7cdb000000000000 0 0 0 0\n");
        tree_ds.write(&format!("sys/class/input/{ev}/device/capabilities/abs"), "3003f\n");
        tree_ds.write(&format!("dev/input/{ev}"), "");
    }
    tree_ds.write(
        "sys/class/hidraw/hidraw7/device/uevent",
        "HID_ID=0003:0000054C:00000CE6\nHID_UNIQ=aa:bb:cc:dd:ee:02\nHID_PHYS=usb-0000:04:00.3-2/input0\n",
    );
    tree_ds.write("dev/hidraw7", "");

    let devs_ds = discover_gamepads(&tree_ds.0.join("sys"), &tree_ds.0.join("dev"));
    let dev_a = devs_ds.iter().find(|d| d.id == "evdev:event20").unwrap();
    let dev_b = devs_ds.iter().find(|d| d.id == "evdev:event21").unwrap();
    assert!(dev_a.dualsense_hidraw.is_none(), "A must NOT fall back to B hidraw");
    assert_eq!(dev_a.to_json()["capabilities"]["adaptive_triggers"], false);
    assert!(dev_b.dualsense_hidraw.is_some(), "B matches its own hidraw");
    assert_eq!(dev_b.to_json()["capabilities"]["adaptive_triggers"], true);

    // 4. P1-02 + P0-01: Per-side trigger dirty tracking, invalid params rejection, RGB rollback on partial fail, and closed guard
    let tree_rec = TempTree::new("dsrec");
    tree_rec.write("sys/class/input/event30/device/name", "DualSense Wireless Controller\n");
    tree_rec.write("sys/class/input/event30/device/id/vendor", "054c\n");
    tree_rec.write("sys/class/input/event30/device/id/product", "0ce6\n");
    tree_rec.write("sys/class/input/event30/device/id/bustype", "0003\n");
    tree_rec.write("sys/class/input/event30/device/uniq", "11:22:33:44:55:66\n");
    tree_rec.write("sys/class/input/event30/device/capabilities/ev", "20000b\n");
    tree_rec.write("sys/class/input/event30/device/capabilities/key", "7cdb000000000000 0 0 0 0\n");
    tree_rec.write("sys/class/input/event30/device/capabilities/abs", "3003f\n");
    tree_rec.write("sys/class/input/event30/device/leds/ps:rgb:indicator/multi_intensity", "10 20 30\n");
    tree_rec.write("sys/class/input/event30/device/leds/ps:rgb:indicator/brightness", "128\n");
    tree_rec.write("sys/class/hidraw/hidraw8/device/uevent", "HID_ID=0003:0000054C:00000CE6\nHID_UNIQ=11:22:33:44:55:66\n");
    tree_rec.write("dev/input/event30", "");
    tree_rec.write("dev/hidraw8", "");

    let svc = GamepadTesterService::new(tree_rec.0.join("sys"), tree_rec.0.join("dev"));
    assert_eq!(svc.set_feature("evdev:event30", "adaptive_trigger", &json!({"side": "middle", "mode": "bow"}))["ok"], false);
    assert_eq!(svc.set_feature("evdev:event30", "adaptive_trigger", &json!({"side": "both", "mode": "bogus"}))["ok"], false);
    assert_eq!(svc.set_feature("evdev:event30", "mute_led", &json!({"mode": "blink"}))["ok"], false);

    assert_eq!(svc.set_feature("evdev:event30", "adaptive_trigger", &json!({"side": "left", "mode": "bow"}))["ok"], true);
    assert_eq!(svc.set_feature("evdev:event30", "adaptive_trigger", &json!({"side": "right", "mode": "off"}))["ok"], true);
    std::fs::write(tree_rec.0.join("dev/hidraw8"), b"").unwrap();
    assert_eq!(svc.set_feature("evdev:event30", "restore", &json!({}))["ok"], true);
    let restored_pkt = std::fs::read(tree_rec.0.join("dev/hidraw8")).unwrap();
    assert_eq!(restored_pkt.len(), 48);
    assert_eq!(restored_pkt[1] & 0x08, 0x08, "left trigger must be restored even after right was turned off");
    assert_eq!(restored_pkt[1] & 0x04, 0x00, "right trigger was already off");

    let br_path = tree_rec.0.join("sys/class/input/event30/device/leds/ps:rgb:indicator/brightness");
    std::fs::set_permissions(&br_path, std::fs::Permissions::from_mode(0o444)).unwrap();
    let rgb_fail = svc.set_feature("evdev:event30", "lightbar", &json!({"r": 255, "g": 0, "b": 0}));
    assert_eq!(rgb_fail["ok"], false);
    let mi_after = std::fs::read_to_string(tree_rec.0.join("sys/class/input/event30/device/leds/ps:rgb:indicator/multi_intensity")).unwrap();
    assert_eq!(mi_after.trim(), "10 20 30", "multi_intensity must roll back when brightness write fails");
    std::fs::set_permissions(&br_path, std::fs::Permissions::from_mode(0o644)).unwrap();

    svc.close();
    let emit_noop: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(|_| {});
    assert_eq!(svc.set_active(true, Some("evdev:event30"), emit_noop)["active"], false);
    assert_eq!(svc.set_feature("evdev:event30", "lightbar", &json!({"r": 1, "g": 2, "b": 3}))["ok"], false);
    assert_eq!(svc.trigger_rumble("evdev:event30", 0.5, 0.5, 50)["ok"], false);

    // 5. P2-02 + P1-03 + P1-09: Short tap (<16ms) latched in buttons_latch, SYN_DROPPED ignores stale delta, finished stream restarts
    let tree_ev = TempTree::new("evlatch");
    tree_ev.write("sys/class/input/event40/device/name", "Xbox Wireless Controller\n");
    tree_ev.write("sys/class/input/event40/device/id/vendor", "045e\n");
    tree_ev.write("sys/class/input/event40/device/id/product", "0b12\n");
    tree_ev.write("sys/class/input/event40/device/id/bustype", "0003\n");
    tree_ev.write("sys/class/input/event40/device/capabilities/ev", "b\n");
    tree_ev.write("sys/class/input/event40/device/capabilities/key", "7cdb000000000000 0 0 0 0\n");
    tree_ev.write("sys/class/input/event40/device/capabilities/abs", "3003f\n");
    tree_ev.mkfifo("dev/input/event40");

    let svc_ev = GamepadTesterService::new(tree_ev.0.join("sys"), tree_ev.0.join("dev"));
    let seen_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let sf_clone = seen_frames.clone();
    let emit_ev: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(move |v| {
        sf_clone.lock().unwrap().push(v);
    });
    let fifo_path = tree_ev.0.join("dev/input/event40");
    let writer = thread::spawn(move || {
        let mut w = OpenOptions::new().write(true).open(&fifo_path).unwrap();
        w.write_all(&encode_evdev_event(1, 0, 0x01, 0x130, 1)).unwrap();
        w.write_all(&encode_evdev_event(1, 500, 0x01, 0x130, 0)).unwrap();
        w.write_all(&encode_evdev_event(1, 1000, 0x00, 0x00, 0)).unwrap();
        w.write_all(&encode_evdev_event(1, 2000, 0x00, 0x03, 0)).unwrap();
        w.write_all(&encode_evdev_event(1, 2500, 0x01, 0x131, 1)).unwrap();
        w.write_all(&encode_evdev_event(1, 3000, 0x00, 0x00, 0)).unwrap();
        thread::sleep(Duration::from_millis(60));
    });
    assert_eq!(svc_ev.set_active(true, Some("evdev:event40"), emit_ev.clone())["active"], true);
    writer.join().unwrap();
    thread::sleep(Duration::from_millis(60));
    {
        let frames = seen_frames.lock().unwrap();
        assert!(
            frames.iter().any(|f| {
                let latched = f["buttons_latch"].as_u64().unwrap_or(0) as u32;
                (latched & BTN_A) != 0
            }),
            "short <16ms tap must be preserved in buttons_latch"
        );
        assert!(
            frames.iter().all(|f| {
                let b = f["buttons"].as_u64().unwrap_or(0) as u32;
                (b & BTN_B) == 0
            }),
            "events between SYN_DROPPED and SYN_REPORT must be dropped"
        );
    }
    let fifo_path2 = tree_ev.0.join("dev/input/event40");
    let writer2 = thread::spawn(move || {
        let mut w = OpenOptions::new().write(true).open(&fifo_path2).unwrap();
        w.write_all(&encode_evdev_event(2, 0, 0x01, 0x131, 1)).unwrap();
        w.write_all(&encode_evdev_event(2, 1000, 0x00, 0x00, 0)).unwrap();
        thread::sleep(Duration::from_millis(60));
    });
    assert_eq!(svc_ev.set_active(true, Some("evdev:event40"), emit_ev.clone())["active"], true);
    writer2.join().unwrap();
    thread::sleep(Duration::from_millis(40));
    assert!(
        seen_frames.lock().unwrap().iter().any(|f| (f["buttons"].as_u64().unwrap_or(0) as u32 & BTN_B) != 0),
        "same device_id must restart stream after previous reader thread exited"
    );
    svc_ev.close();
}

#[test]
fn audit_branch_coverage_activity_hidraw_rollback_and_aux_hup() {
    use crate::gamepad_tester::deck_frame_has_activity;
    use serde_json::json;
    use std::os::unix::fs::PermissionsExt;

    let base = GamepadFrame::default();
    assert_eq!(deck_frame_has_activity(&base, &base), false);
    for mutate in [
        (|f: &mut GamepadFrame| f.buttons = BTN_A) as fn(&mut GamepadFrame),
        |f| f.ls_x = 0.05,
        |f| f.ls_y = 0.05,
        |f| f.rs_x = 0.05,
        |f| f.rs_y = 0.05,
        |f| f.l2 = 0.05,
        |f| f.r2 = 0.05,
        |f| f.left_pad.touched = true,
        |f| f.left_pad.pressed = true,
        |f| f.right_pad.touched = true,
        |f| f.right_pad.pressed = true,
        |f| f.left_pad.x = 0.5,
        |f| f.left_pad.y = 0.5,
        |f| f.right_pad.x = 0.5,
        |f| f.right_pad.y = 0.5,
        |f| f.gyro.x = 5.0,
        |f| f.gyro.y = 5.0,
        |f| f.gyro.z = 5.0,
        |f| f.accel.x = 0.1,
        |f| f.accel.y = 0.1,
        |f| f.accel.z = 0.1,
    ] {
        let mut next = base.clone();
        mutate(&mut next);
        assert_eq!(deck_frame_has_activity(&base, &next), true);
    }

    let tree_amb = TempTree::new("dsamb");
    tree_amb.write("sys/class/input/event50/device/name", "DualSense Wireless Controller\n");
    tree_amb.write("sys/class/input/event50/device/id/vendor", "054c\n");
    tree_amb.write("sys/class/input/event50/device/id/product", "0ce6\n");
    tree_amb.write("sys/class/input/event50/device/id/bustype", "0003\n");
    tree_amb.write("sys/class/input/event50/device/phys", "usb-0000:04:00.3-1/input0\n");
    tree_amb.write("sys/class/input/event50/device/capabilities/ev", "20000b\n");
    tree_amb.write("sys/class/input/event50/device/capabilities/key", "7cdb000000000000 0 0 0 0\n");
    tree_amb.write("sys/class/input/event50/device/capabilities/abs", "3003f\n");
    tree_amb.write("dev/input/event50", "");
    tree_amb.write("sys/class/hidraw/hidraw1/device/uevent", "HID_ID=0003:0000054C:00000CE6\nHID_PHYS=usb-0000:04:00.3-9/input0\n");
    tree_amb.write("dev/hidraw1", "");
    let d_conflict = discover_gamepads(&tree_amb.0.join("sys"), &tree_amb.0.join("dev"));
    assert!(d_conflict[0].dualsense_hidraw.is_none());

    let tree_amb2 = TempTree::new("dsamb2");
    tree_amb2.write("sys/class/input/event51/device/name", "DualSense Wireless Controller\n");
    tree_amb2.write("sys/class/input/event51/device/id/vendor", "054c\n");
    tree_amb2.write("sys/class/input/event51/device/id/product", "0ce6\n");
    tree_amb2.write("sys/class/input/event51/device/id/bustype", "0003\n");
    tree_amb2.write("sys/class/input/event51/device/capabilities/ev", "20000b\n");
    tree_amb2.write("sys/class/input/event51/device/capabilities/key", "7cdb000000000000 0 0 0 0\n");
    tree_amb2.write("sys/class/input/event51/device/capabilities/abs", "3003f\n");
    tree_amb2.write("dev/input/event51", "");
    for h in ["hidraw2", "hidraw3"] {
        tree_amb2.write(&format!("sys/class/hidraw/{h}/device/uevent"), "HID_ID=0003:0000054C:00000CE6\n");
        tree_amb2.write(&format!("dev/{h}"), "");
    }
    let d_amb = discover_gamepads(&tree_amb2.0.join("sys"), &tree_amb2.0.join("dev"));
    assert!(d_amb[0].dualsense_hidraw.is_none(), "ambiguous VID/PID-only candidates must fail closed");

    let tree_led = TempTree::new("ledrb");
    tree_led.write("sys/class/input/event52/device/name", "Nintendo Switch Pro Controller\n");
    tree_led.write("sys/class/input/event52/device/id/vendor", "057e\n");
    tree_led.write("sys/class/input/event52/device/id/product", "2009\n");
    tree_led.write("sys/class/input/event52/device/id/bustype", "0005\n");
    tree_led.write("sys/class/input/event52/device/capabilities/ev", "20000b\n");
    tree_led.write("sys/class/input/event52/device/capabilities/key", "7cdb000000000000 0 0 0 0\n");
    tree_led.write("sys/class/input/event52/device/capabilities/abs", "3003f\n");
    tree_led.write("sys/class/input/event52/device/leds/input52:green:player-1/brightness", "1\n");
    tree_led.write("sys/class/input/event52/device/leds/input52:green:player-2/brightness", "0\n");
    tree_led.write("sys/class/input/event52/device/leds/input52:blue:player-5/brightness", "5\n");
    tree_led.write("sys/class/input/event52/device/leds/input52:blue:player-5/max_brightness", "15\n");
    tree_led.write("dev/input/event52", "");

    let svc = GamepadTesterService::new(tree_led.0.join("sys"), tree_led.0.join("dev"));
    let p2 = tree_led.0.join("sys/class/input/event52/device/leds/input52:green:player-2/brightness");
    std::fs::set_permissions(&p2, std::fs::Permissions::from_mode(0o444)).unwrap();
    let pl_fail = svc.set_feature("evdev:event52", "player_leds", &json!({"mask": 0x02}));
    assert_eq!(pl_fail["ok"], false);
    let p1_val = std::fs::read_to_string(tree_led.0.join("sys/class/input/event52/device/leds/input52:green:player-1/brightness")).unwrap();
    assert_eq!(p1_val.trim(), "1");
    std::fs::set_permissions(&p2, std::fs::Permissions::from_mode(0o644)).unwrap();

    assert_eq!(svc.set_feature("evdev:event52", "guide_led", &json!({"brightness": 80}))["ok"], true);
    let gpath = tree_led.0.join("sys/class/input/event52/device/leds/input52:blue:player-5/brightness");
    std::fs::set_permissions(&gpath, std::fs::Permissions::from_mode(0o444)).unwrap();
    assert_eq!(svc.set_feature("evdev:event52", "guide_led", &json!({"brightness": 40}))["ok"], false);
    let rest_err = svc.set_feature("evdev:event52", "restore", &json!({}));
    assert_eq!(rest_err["ok"], false, "restore must surface sysfs write error instead of swallowing it");
    std::fs::set_permissions(&gpath, std::fs::Permissions::from_mode(0o644)).unwrap();
    svc.close();

    let tree_aux = TempTree::new("auxhup");
    for (ev, name, ev_mask, key_mask, abs_mask) in [
        ("event55", "DualSense Wireless Controller", "20000b", "7cdb000000000000 0 0 0 0", "3003f"),
        ("event56", "DualSense Wireless Controller Touchpad", "b", "0 0 0 0 10000000000000000 0 0 0 0", "260800000000003"),
        ("event57", "DualSense Wireless Controller Motion Sensors", "19", "0", "3f"),
    ] {
        tree_aux.write(&format!("sys/class/input/{ev}/device/name"), format!("{name}\n"));
        tree_aux.write(&format!("sys/class/input/{ev}/device/id/vendor"), "054c\n");
        tree_aux.write(&format!("sys/class/input/{ev}/device/id/product"), "0ce6\n");
        tree_aux.write(&format!("sys/class/input/{ev}/device/id/bustype"), "0005\n");
        tree_aux.write(&format!("sys/class/input/{ev}/device/uniq"), "cc:dd:ee:ff:00:11\n");
        tree_aux.write(&format!("sys/class/input/{ev}/device/capabilities/ev"), format!("{ev_mask}\n"));
        tree_aux.write(&format!("sys/class/input/{ev}/device/capabilities/key"), format!("{key_mask}\n"));
        tree_aux.write(&format!("sys/class/input/{ev}/device/capabilities/abs"), format!("{abs_mask}\n"));
        tree_aux.mkfifo(&format!("dev/input/{ev}"));
    }
    tree_aux.write("sys/class/hidraw/hidraw5/device/uevent", "HID_ID=0005:0000054C:00000CE6\nHID_UNIQ=cc:dd:ee:ff:00:11\n");
    tree_aux.mkfifo("dev/hidraw5");

    let svc_aux = GamepadTesterService::new(tree_aux.0.join("sys"), tree_aux.0.join("dev"));
    let frames_aux: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let fa_ref = frames_aux.clone();
    let emit_aux: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(move |v| {
        fa_ref.lock().unwrap().push(v);
    });
    let p_main = tree_aux.0.join("dev/input/event55");
    let p_touch = tree_aux.0.join("dev/input/event56");
    let p_imu = tree_aux.0.join("dev/input/event57");
    let p_hid = tree_aux.0.join("dev/hidraw5");
    let w_aux = thread::spawn(move || {
        let mut wm = OpenOptions::new().write(true).open(&p_main).unwrap();
        {
            let _wt = OpenOptions::new().write(true).open(&p_touch).unwrap();
            let _wi = OpenOptions::new().write(true).open(&p_imu).unwrap();
            let _wh = OpenOptions::new().write(true).open(&p_hid).unwrap();
        }
        thread::sleep(Duration::from_millis(40));
        wm.write_all(&encode_evdev_event(1, 0, 0x01, 0x133, 1)).unwrap();
        wm.write_all(&encode_evdev_event(1, 1000, 0x00, 0x00, 0)).unwrap();
        thread::sleep(Duration::from_millis(60));
    });
    assert_eq!(svc_aux.set_active(true, Some("evdev:event55"), emit_aux.clone())["active"], true);
    w_aux.join().unwrap();
    svc_aux.set_active(false, None, emit_aux);
    assert!(
        frames_aux.lock().unwrap().iter().any(|f| (f["buttons"].as_u64().unwrap_or(0) as u32 & BTN_Y) != 0),
        "main evdev stream must stay alive after aux FDs HUP and map DualSense BTN_NORTH -> BTN_Y"
    );
    svc_aux.close();
}

#[test]
fn audit_rumble_generation_and_joycon_multiframe_fallback() {
    use crate::gamepad_tester::sleep_interruptible;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

    // 1. P1-05: sleep_interruptible normal completion, cancel abort, and generation supersede abort
    let cancel = AtomicBool::new(false);
    let gen_num = AtomicU64::new(1);
    assert_eq!(sleep_interruptible(Duration::from_millis(5), &cancel, &gen_num, 1), true);
    cancel.store(true, Ordering::Release);
    assert_eq!(sleep_interruptible(Duration::from_millis(50), &cancel, &gen_num, 1), false);
    cancel.store(false, Ordering::Release);
    gen_num.store(2, Ordering::Release);
    assert_eq!(sleep_interruptible(Duration::from_millis(50), &cancel, &gen_num, 1), false);

    // 2. P1-08: Joy-Con pair multi-frame corrupt stick fallback, sec SYN_DROPPED, and sec HID HUP
    let tree = TempTree::new("jcmf");
    for (ev, hid, name, pid, uniq, key_mask, abs_mask) in [
        ("event90", "hidraw90", "Joy-Con (L)", "2006", "dd:00:00:00:00:01", "f00000000 0 0 0 27e0000000000000 0 0 0 0", "3"),
        ("event91", "hidraw91", "Joy-Con (R)", "2007", "dd:00:00:00:00:02", "5bdb000000000000 0 0 0 0", "18"),
    ] {
        tree.write(&format!("sys/class/input/{ev}/device/name"), format!("{name}\n"));
        tree.write(&format!("sys/class/input/{ev}/device/id/vendor"), "057e\n");
        tree.write(&format!("sys/class/input/{ev}/device/id/product"), format!("{pid}\n"));
        tree.write(&format!("sys/class/input/{ev}/device/id/bustype"), "0005\n");
        tree.write(&format!("sys/class/input/{ev}/device/uniq"), format!("{uniq}\n"));
        tree.write(&format!("sys/class/input/{ev}/device/capabilities/ev"), "20000b\n");
        tree.write(&format!("sys/class/input/{ev}/device/capabilities/key"), format!("{key_mask}\n"));
        tree.write(&format!("sys/class/input/{ev}/device/capabilities/abs"), format!("{abs_mask}\n"));
        tree.mkfifo(&format!("dev/input/{ev}"));
        tree.write(
            &format!("sys/class/hidraw/{hid}/device/uevent"),
            format!("HID_ID=0005:0000057E:0000{pid}\nHID_UNIQ={uniq}\n"),
        );
        tree.mkfifo(&format!("dev/{hid}"));
    }

    let svc = GamepadTesterService::new(tree.0.join("sys"), tree.0.join("dev"));
    let frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let f_ref = frames.clone();
    let emit: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(move |v| {
        f_ref.lock().unwrap().push(v);
    });
    let e90 = tree.0.join("dev/input/event90");
    let e91 = tree.0.join("dev/input/event91");
    let h90 = tree.0.join("dev/hidraw90");
    let h91 = tree.0.join("dev/hidraw91");
    let writer = thread::spawn(move || {
        let mut wl = OpenOptions::new().write(true).open(&e90).unwrap();
        let mut wr = OpenOptions::new().write(true).open(&e91).unwrap();
        let mut hl = OpenOptions::new().write(true).open(&h90).unwrap();
        let mut hr = OpenOptions::new().write(true).open(&h91).unwrap();

        // Evdev reports severe constant skew (>0.35) on both sticks while raw 0x30 sits centered (~2048)
        wl.write_all(&encode_evdev_event(1, 0, 0x03, 0x00, 28000)).unwrap(); // ABS_X ~ +0.85
        wl.write_all(&encode_evdev_event(1, 500, 0x03, 0x01, 28000)).unwrap(); // ABS_Y ~ +0.85
        wl.write_all(&encode_evdev_event(1, 1000, 0x00, 0x00, 0)).unwrap();
        wr.write_all(&encode_evdev_event(1, 1000, 0x03, 0x03, -28000)).unwrap(); // ABS_RX ~ -0.85
        wr.write_all(&encode_evdev_event(1, 1500, 0x03, 0x04, -28000)).unwrap(); // ABS_RY ~ -0.85
        wr.write_all(&encode_evdev_event(1, 2000, 0x00, 0x00, 0)).unwrap();
        // Exercise secondary SYN_DROPPED -> bogus event -> SYN_REPORT
        wr.write_all(&encode_evdev_event(1, 2500, 0x00, 0x03, 0)).unwrap();
        wr.write_all(&encode_evdev_event(1, 2600, 0x01, 0x130, 1)).unwrap();
        wr.write_all(&encode_evdev_event(1, 3000, 0x00, 0x00, 0)).unwrap();
        thread::sleep(Duration::from_millis(25));

        let mut pkt_l = [0u8; 49];
        pkt_l[0] = 0x30;
        pkt_l[6] = 0x00; pkt_l[7] = 0x08; pkt_l[8] = 0x80; // raw (2048, 2048) centered
        let mut pkt_r = [0u8; 49];
        pkt_r[0] = 0x30;
        pkt_r[9] = 0x00; pkt_r[10] = 0x08; pkt_r[11] = 0x80; // raw (2048, 2048) centered
        for s in 0..3 {
            let b = 13 + s * 12;
            pkt_l[b + 4..b + 6].copy_from_slice(&4096i16.to_le_bytes());
            pkt_r[b + 4..b + 6].copy_from_slice(&(-4096i16).to_le_bytes());
        }
        // Send 6 centered 0x30 packets so streak >= 5 engages stick fallback on both L and R
        for _ in 0..6 {
            hl.write_all(&pkt_l).unwrap();
            hr.write_all(&pkt_r).unwrap();
            thread::sleep(Duration::from_millis(8));
        }
        // Close HID writers to exercise POLLHUP/EOF removal on both Joy-Con HID FDs
        drop(hl);
        drop(hr);
        thread::sleep(Duration::from_millis(40));
    });
    assert_eq!(svc.set_active(true, Some("joycon_pair:event90+event91"), emit.clone())["active"], true);
    writer.join().unwrap();
    svc.set_active(false, None, emit);
    let seen = frames.lock().unwrap();
    assert!(
        seen.iter().any(|f| f["ls"]["raw_x"] == 2048 && f["rs"]["raw_x"] == 2048),
        "5 consecutive centered 0x30 packets against skewed evdev must engage stick fallback on both Joy-Cons"
    );
    svc.close();

    // 3. find_external_hidraw phys match & unique VID/PID fallback
    let tree_ph = TempTree::new("dsphys");
    tree_ph.write("sys/class/input/event95/device/name", "DualSense Wireless Controller\n");
    tree_ph.write("sys/class/input/event95/device/id/vendor", "054c\n");
    tree_ph.write("sys/class/input/event95/device/id/product", "0ce6\n");
    tree_ph.write("sys/class/input/event95/device/id/bustype", "0003\n");
    tree_ph.write("sys/class/input/event95/device/phys", "usb-0000:04:00.3-3/input0\n");
    tree_ph.write("sys/class/input/event95/device/capabilities/ev", "20000b\n");
    tree_ph.write("sys/class/input/event95/device/capabilities/key", "7cdb000000000000 0 0 0 0\n");
    tree_ph.write("sys/class/input/event95/device/capabilities/abs", "3003f\n");
    tree_ph.write("dev/input/event95", "");
    tree_ph.write("sys/class/hidraw/hidraw95/device/uevent", "HID_ID=0003:0000054C:00000CE6\nHID_PHYS=usb-0000:04:00.3-3/input0\n");
    tree_ph.write("dev/hidraw95", "");
    let devs_ph = discover_gamepads(&tree_ph.0.join("sys"), &tree_ph.0.join("dev"));
    assert!(devs_ph[0].dualsense_hidraw.is_some());
}

#[test]
fn steam_controller_modern_and_classic_discovery_and_input_mapping() {
    assert_eq!(classify_controller_kind("28de", "1302", "Steam Controller"), "steam_controller");
    assert_eq!(classify_controller_kind("28de", "1304", "Steam Controller Puck"), "steam_controller");
    assert_eq!(classify_controller_kind("28de", "1102", "Valve Software Steam Controller"), "steam_controller");
    assert_eq!(classify_controller_kind("28de", "1142", "Valve Software Wireless Steam Controller"), "steam_controller");
    assert_eq!(classify_controller_kind("0000", "0000", "Steam Controller"), "steam_controller");

    let tree = TempTree::new("steamctrl");
    // Modern 2026 Steam Controller (28de:1302): dual TMR sticks, dual pressure trackpads, 4 paddles, IMU
    tree.write("sys/class/input/event17/device/name", "Steam Controller\n");
    tree.write("sys/class/input/event17/device/id/vendor", "28de\n");
    tree.write("sys/class/input/event17/device/id/product", "1302\n");
    tree.write("sys/class/input/event17/device/id/bustype", "0003\n");
    tree.write("sys/class/input/event17/device/phys", "usb-0000:04:00.3-4/input0\n");
    tree.write("sys/class/input/event17/device/capabilities/ev", "20000b\n");
    tree.write("sys/class/input/event17/device/capabilities/key", "f 0 0 f00000000 0 0 0 7cdb000000000000 0 0 0 0\n");
    tree.write("sys/class/input/event17/device/capabilities/abs", "3003f\n");
    tree.write("sys/class/input/event17/device/capabilities/ff", "100000000000000000000\n");
    tree.write("dev/input/event17", "");

    // Classic 2015 Steam Controller (28de:1102): single left stick, ABS_HAT2X/Y triggers, BTN_GEAR_DOWN/UP paddles
    tree.write("sys/class/input/event18/device/name", "Valve Software Steam Controller\n");
    tree.write("sys/class/input/event18/device/id/vendor", "28de\n");
    tree.write("sys/class/input/event18/device/id/product", "1102\n");
    tree.write("sys/class/input/event18/device/id/bustype", "0003\n");
    tree.write("sys/class/input/event18/device/phys", "usb-0000:04:00.3-5/input0\n");
    tree.write("sys/class/input/event18/device/capabilities/ev", "b\n");
    tree.write("sys/class/input/event18/device/capabilities/key", "30000 7cdb000000000000 0 0 0 0\n");
    tree.write("sys/class/input/event18/device/capabilities/abs", "33001b\n");
    tree.write("dev/input/event18", "");

    let devs = discover_gamepads(&tree.0.join("sys"), &tree.0.join("dev"));
    let sc_modern = devs.iter().find(|d| d.id == "evdev:event17").expect("modern Steam Controller discovered");
    assert_eq!(sc_modern.kind, "steam_controller");
    assert_eq!(sc_modern.capabilities.left_stick, true);
    assert_eq!(sc_modern.capabilities.right_stick, true);
    assert_eq!(sc_modern.capabilities.dual_trackpads, true);
    assert_eq!(sc_modern.capabilities.touchpad_pressure, true);
    assert_eq!(sc_modern.capabilities.stick_touch, true);
    assert_eq!(sc_modern.capabilities.back_buttons, true);
    assert_eq!(sc_modern.capabilities.gyro, true);

    let sc_classic = devs.iter().find(|d| d.id == "evdev:event18").expect("classic Steam Controller discovered");
    assert_eq!(sc_classic.kind, "steam_controller");
    assert_eq!(sc_classic.capabilities.left_stick, true);
    assert_eq!(sc_classic.capabilities.right_stick, false);
    assert_eq!(sc_classic.capabilities.dual_trackpads, true);
    assert_eq!(sc_classic.capabilities.touchpad_pressure, false);
    assert_eq!(sc_classic.capabilities.back_buttons, true);

    // hid-steam classic input events: BTN_GEAR_DOWN/UP -> L4/R4, ABS_HAT2Y/X -> L2/R2, ABS_RX/RY -> right trackpad
    let cal = EvdevAxisCalibration::default();
    let mut f = GamepadFrame::default();
    apply_evdev_main_event_for_kind(&mut f, &cal, "steam_controller_classic", 0x01, 0x150, 1);
    apply_evdev_main_event_for_kind(&mut f, &cal, "steam_controller_classic", 0x01, 0x151, 1);
    assert_eq!(f.buttons & (BTN_L4 | BTN_R4), BTN_L4 | BTN_R4);
    apply_evdev_main_event_for_kind(&mut f, &cal, "steam_controller_classic", 0x03, 0x15, 255);
    apply_evdev_main_event_for_kind(&mut f, &cal, "steam_controller_classic", 0x03, 0x14, 128);
    assert!(f.l2 > 0.95);
    assert!(f.r2 > 0.45 && f.r2 < 0.55);
    apply_evdev_main_event_for_kind(&mut f, &cal, "steam_controller_classic", 0x03, 0x03, 16384);
    apply_evdev_main_event_for_kind(&mut f, &cal, "steam_controller_classic", 0x03, 0x04, -16384);
    assert_eq!(f.right_pad.touched, true);
    assert!(f.right_pad.x > 0.7 && f.right_pad.y < 0.3);
}

#[test]
fn non_deck_handheld_builtin_controllers_and_iio_imu_auto_compose() {
    // 1. MSI Claw A1M with internal USB XInput MCU + sysfs IIO 6-axis IMU + external BT DualSense
    let tree_claw = TempTree::new("handheld_claw_a1m");
    tree_claw.write("sys/class/dmi/id/sys_vendor", "Micro-Star International Co., Ltd.
");
    tree_claw.write("sys/class/dmi/id/product_name", "Claw A1M
");
    tree_claw.write("sys/class/dmi/id/board_name", "MS-1T41
");

    // Platform IIO 6-axis IMU (1g flat on Z = 9.80665 m/s^2, +10 deg/s yaw on Z)
    tree_claw.write("sys/bus/iio/devices/iio:device0/in_accel_scale", "0.0011971
");
    tree_claw.write("sys/bus/iio/devices/iio:device0/in_accel_x_raw", "0
");
    tree_claw.write("sys/bus/iio/devices/iio:device0/in_accel_y_raw", "0
");
    tree_claw.write("sys/bus/iio/devices/iio:device0/in_accel_z_raw", "8192
");
    tree_claw.write("sys/bus/iio/devices/iio:device0/in_anglvel_scale", "0.001065264
");
    tree_claw.write("sys/bus/iio/devices/iio:device0/in_anglvel_x_raw", "0
");
    tree_claw.write("sys/bus/iio/devices/iio:device0/in_anglvel_y_raw", "0
");
    tree_claw.write("sys/bus/iio/devices/iio:device0/in_anglvel_z_raw", "164
");

    // External Bluetooth DualSense (event2) + Built-in Claw XInput MCU (event5)
    tree_claw.write("sys/class/input/event2/device/name", "DualSense Wireless Controller
");
    tree_claw.write("sys/class/input/event2/device/id/vendor", "054c
");
    tree_claw.write("sys/class/input/event2/device/id/product", "0ce6
");
    tree_claw.write("sys/class/input/event2/device/id/bustype", "0005
");
    tree_claw.write("sys/class/input/event2/device/capabilities/ev", cap_mask_for_bits(&[0x01, 0x03]));
    tree_claw.write("sys/class/input/event2/device/capabilities/key", cap_mask_for_bits(&[0x130, 0x131]));
    tree_claw.write("sys/class/input/event2/device/capabilities/abs", cap_mask_for_bits(&[0x00, 0x01, 0x03, 0x04]));
    tree_claw.write("dev/input/event2", "");

    tree_claw.write("sys/class/input/event5/device/removable", "fixed
");
    tree_claw.write("sys/class/input/event5/device/name", "Microsoft X-Box 360 pad
");
    tree_claw.write("sys/class/input/event5/device/id/vendor", "045e
");
    tree_claw.write("sys/class/input/event5/device/id/product", "028e
");
    tree_claw.write("sys/class/input/event5/device/id/bustype", "0003
");
    tree_claw.write("sys/class/input/event5/device/capabilities/ev", cap_mask_for_bits(&[0x01, 0x03, 0x15]));
    tree_claw.write("sys/class/input/event5/device/capabilities/key", cap_mask_for_bits(&[0x130, 0x131, 0x133, 0x134, 0x2c0, 0x2c1]));
    tree_claw.write("sys/class/input/event5/device/capabilities/abs", cap_mask_for_bits(&[0x00, 0x01, 0x02, 0x03, 0x04, 0x05]));
    tree_claw.write("sys/class/input/event5/device/capabilities/ff", cap_mask_for_bits(&[0x50]));
    tree_claw.write("dev/input/event5", "");

    let host = detect_handheld_host_profile(&tree_claw.0.join("sys")).expect("Claw A1M host profile");
    assert_eq!(host.model, "msi_claw_a1m");
    let (acc, gyr) = read_iio_imu_sample(&tree_claw.0.join("sys/bus/iio/devices/iio:device0")).expect("IIO sample");
    assert!((acc.z - 1.0).abs() < 0.02);
    assert!((gyr.z - 10.0).abs() < 0.5);

    let devs_claw = discover_gamepads(&tree_claw.0.join("sys"), &tree_claw.0.join("dev"));
    assert_eq!(devs_claw.len(), 2);
    assert_eq!(devs_claw[0].kind, "handheld_pc");
    assert_eq!(devs_claw[0].handheld_model.as_deref(), Some("msi_claw_a1m"));
    assert_eq!(devs_claw[0].transport, "internal");
    assert_eq!(devs_claw[0].name, "MSI Claw A1M Controller");
    assert!(devs_claw[0].capabilities.sticks);
    assert!(devs_claw[0].capabilities.analog_triggers);
    assert!(!devs_claw[0].capabilities.touchpad);
    assert!(!devs_claw[0].capabilities.dual_trackpads);
    assert!(!devs_claw[0].capabilities.stick_touch);
    assert!(devs_claw[0].capabilities.back_buttons);
    assert_eq!(devs_claw[0].capabilities.rear_button_count, 2);
    assert!(devs_claw[0].capabilities.gyro);
    assert!(devs_claw[0].capabilities.rumble);
    assert_eq!(devs_claw[1].kind, "dualsense");
    assert_eq!(devs_claw[1].transport, "bluetooth");

    // 2. MSI Claw 8 AI+ running HHD / InputPlumber UHID 28de:1205 emulation -> masks phantom Deck trackpads & stick touch
    let tree_c8 = TempTree::new("handheld_claw_8_uhid");
    tree_c8.write("sys/class/dmi/id/product_name", "Claw 8 AI+ A2VM
");
    tree_c8.write(
        "sys/class/hidraw/hidraw3/device/uevent",
        "DRIVER=hid-steam
HID_ID=0003:000028DE:00001205
HID_NAME=Valve Software Steam Deck Controller
",
    );
    tree_c8.write("sys/class/hidraw/hidraw3/device/input/input9/name", "Steam Deck
");
    tree_c8.write("dev/hidraw3", "");

    let devs_c8 = discover_gamepads(&tree_c8.0.join("sys"), &tree_c8.0.join("dev"));
    assert_eq!(devs_c8.len(), 1);
    assert_eq!(devs_c8[0].kind, "handheld_pc");
    assert_eq!(devs_c8[0].handheld_model.as_deref(), Some("msi_claw_8"));
    assert_eq!(devs_c8[0].name, "MSI Claw 8 AI+ Controller");
    assert!(!devs_c8[0].capabilities.touchpad);
    assert!(!devs_c8[0].capabilities.dual_trackpads);
    assert!(!devs_c8[0].capabilities.stick_touch);
    assert_eq!(devs_c8[0].capabilities.rear_button_count, 2);
    assert!(devs_c8[0].capabilities.qam_button);

    // 3. ASUS ROG Ally RC71L native evdev controller with 2 rear macro paddles
    let tree_ally = TempTree::new("handheld_rog_ally");
    tree_ally.write("sys/class/dmi/id/product_name", "ROG Ally RC71L_RC71L
");
    tree_ally.write("sys/class/input/event1/device/name", "ASUS ROG Ally Config
");
    tree_ally.write("sys/class/input/event1/device/id/vendor", "0b05
");
    tree_ally.write("sys/class/input/event1/device/id/product", "1abe
");
    tree_ally.write("sys/class/input/event1/device/id/bustype", "0003
");
    tree_ally.write("sys/class/input/event1/device/capabilities/ev", cap_mask_for_bits(&[0x01, 0x03, 0x15]));
    tree_ally.write("sys/class/input/event1/device/capabilities/key", cap_mask_for_bits(&[0x130, 0x131, 0x133, 0x134, 0x2c0, 0x2c1]));
    tree_ally.write("sys/class/input/event1/device/capabilities/abs", cap_mask_for_bits(&[0x00, 0x01, 0x02, 0x03, 0x04, 0x05]));
    tree_ally.write("sys/class/input/event1/device/capabilities/ff", cap_mask_for_bits(&[0x50]));
    tree_ally.write("dev/input/event1", "");

    let devs_ally = discover_gamepads(&tree_ally.0.join("sys"), &tree_ally.0.join("dev"));
    assert_eq!(devs_ally.len(), 1);
    assert_eq!(devs_ally[0].kind, "handheld_pc");
    assert_eq!(devs_ally[0].handheld_model.as_deref(), Some("rog_ally"));
    assert_eq!(devs_ally[0].transport, "internal");
    assert_eq!(devs_ally[0].capabilities.rear_button_count, 2);
    assert_eq!(devs_ally[0].capabilities.motor_arch.as_deref(), Some("hd_lra"));
    assert!(!devs_ally[0].capabilities.touchpad);
    assert!(!devs_ally[0].capabilities.gyro);
    assert_eq!(devs_claw[0].capabilities.motor_arch.as_deref(), Some("hd_lra"));
    assert_eq!(devs_claw[1].capabilities.motor_arch, None);
    assert_eq!(devs_c8[0].capabilities.motor_arch.as_deref(), Some("hd_lra"));

    // 3b. ROG Xbox Ally X (RC73XA) 0b05:1b4c USB evdev + bmi323-imu IIO gyro + Steam virtual pad filtering
    let tree_rc73 = TempTree::new("handheld_rog_xbox_ally_x");
    tree_rc73.write("sys/class/dmi/id/product_name", "ROG Xbox Ally X RC73XA_RC73XA\n");
    tree_rc73.write("sys/devices/virtual/dmi/id/board_name", "RC73XA\n");
    tree_rc73.write("sys/bus/iio/devices/iio:device0/name", "bmi323-imu\n");
    tree_rc73.write("sys/bus/iio/devices/iio:device0/in_accel_x_raw", "12\n");
    tree_rc73.write("sys/bus/iio/devices/iio:device0/in_anglvel_x_raw", "-4\n");
    tree_rc73.write("sys/class/input/event13/device/name", "ASUS ROG Ally X Gamepad\n");
    tree_rc73.write("sys/class/input/event13/device/id/vendor", "0b05\n");
    tree_rc73.write("sys/class/input/event13/device/id/product", "1b4c\n");
    tree_rc73.write("sys/class/input/event13/device/id/bustype", "0003\n");
    tree_rc73.write("sys/class/input/event13/device/capabilities/ev", cap_mask_for_bits(&[0x01, 0x03, 0x15]));
    tree_rc73.write("sys/class/input/event13/device/capabilities/key", cap_mask_for_bits(&[0x130, 0x131, 0x133, 0x134, 0x13a, 0x13b, 0x13c]));
    tree_rc73.write("sys/class/input/event13/device/capabilities/abs", cap_mask_for_bits(&[0x00, 0x01, 0x02, 0x03, 0x04, 0x05]));
    tree_rc73.write("sys/class/input/event13/device/capabilities/ff", cap_mask_for_bits(&[0x50]));
    tree_rc73.write("dev/input/event13", "");
    tree_rc73.write("sys/class/input/event20/device/name", "Microsoft X-Box 360 pad 0\n");
    tree_rc73.write("sys/class/input/event20/device/id/vendor", "28de\n");
    tree_rc73.write("sys/class/input/event20/device/id/product", "11ff\n");
    tree_rc73.write("sys/class/input/event20/device/id/bustype", "0006\n");
    tree_rc73.write("sys/class/input/event20/device/capabilities/ev", cap_mask_for_bits(&[0x01, 0x03]));
    tree_rc73.write("sys/class/input/event20/device/capabilities/key", cap_mask_for_bits(&[0x130, 0x131]));
    tree_rc73.write("sys/class/input/event20/device/capabilities/abs", cap_mask_for_bits(&[0x00, 0x01]));
    tree_rc73.write("dev/input/event20", "");

    let devs_rc73 = discover_gamepads(&tree_rc73.0.join("sys"), &tree_rc73.0.join("dev"));
    assert_eq!(devs_rc73.len(), 1);
    assert_eq!(devs_rc73[0].kind, "handheld_pc");
    assert_eq!(devs_rc73[0].handheld_model.as_deref(), Some("rog_xbox_ally_x"));
    assert_eq!(devs_rc73[0].transport, "internal");
    assert_eq!(devs_rc73[0].name, "ASUS ROG Ally X Gamepad");
    assert!(devs_rc73[0].capabilities.gyro);
    assert_eq!(devs_rc73[0].capabilities.motor_arch.as_deref(), Some("hd_lra"));
    assert!(!devs_rc73[0].capabilities.touchpad);
    assert!(!devs_rc73[0].capabilities.back_buttons);
    assert_eq!(devs_rc73[0].capabilities.rear_button_count, 0);

    // 4. Actuator architecture auto-detection across LRA (trackpad & HD grip), VCM (voice-coil), ERM (rotor), sysfs I2C LRA IC, and unknown
    let tree_ic = TempTree::new("sysfs_aw86223_lra_ic");
    tree_ic.write("sys/bus/i2c/devices/3-0058/name", "aw86223_haptic
");
    assert!(crate::gamepad_tester::has_sysfs_lra_driver(&tree_ic.0.join("sys")));

    let tree_drv = TempTree::new("sysfs_drv2605_driver");
    tree_drv.write("sys/bus/i2c/drivers/drv2605/bind", "");
    assert!(crate::gamepad_tester::has_sysfs_lra_driver(&tree_drv.0.join("sys")));

    let tree_in_ic = TempTree::new("sysfs_input_cs40l26");
    tree_in_ic.write("sys/class/input/event0/device/name", "cs40l26_input\n");
    assert!(crate::gamepad_tester::has_sysfs_lra_driver(&tree_in_ic.0.join("sys")));

    let tree_empty = TempTree::new("sysfs_no_lra_ic");
    tree_empty.write("sys/bus/i2c/devices/1-0040/name", "ina3221\n");
    tree_empty.write("sys/class/input/event0/device/name", "Power Button\n");
    assert!(!crate::gamepad_tester::has_sysfs_lra_driver(&tree_empty.0.join("sys")));

    use crate::gamepad_tester::detect_motor_arch;
    assert_eq!(detect_motor_arch("generic", "054c", "0df2", "Wireless Controller", true, false, false).as_deref(), Some("vcm"));
    assert_eq!(detect_motor_arch("generic", "1209", "0001", "Pro Voice Coil Pad", true, false, false).as_deref(), Some("vcm"));
    assert_eq!(detect_motor_arch("generic", "057e", "2009", "Controller", true, false, false).as_deref(), Some("hd_lra"));
    assert_eq!(detect_motor_arch("generic", "dead", "beef", "External USB Pad On LRA Host", true, true, false).as_deref(), Some("unknown"));
    assert_eq!(detect_motor_arch("steam_deck", "28de", "1205", "Steam Deck", true, false, true).as_deref(), Some("trackpad_lra"));
    assert_eq!(detect_motor_arch("steam_controller", "28de", "1102", "Steam Controller", true, false, false).as_deref(), Some("trackpad_lra"));
    assert_eq!(detect_motor_arch("dualsense", "054c", "0ce6", "DualSense Wireless Controller", true, false, false).as_deref(), Some("vcm"));
    assert_eq!(detect_motor_arch("handheld_pc", "0db0", "1901", "MSI Claw A1M Controller", true, false, true).as_deref(), Some("hd_lra"));
    assert_eq!(detect_motor_arch("switch", "057e", "2009", "Pro Controller", true, false, false).as_deref(), Some("hd_lra"));
    assert_eq!(detect_motor_arch("xbox", "045e", "028e", "GuliKit KK3 Max Controller", true, false, false).as_deref(), Some("hd_lra"));
    assert_eq!(detect_motor_arch("generic", "1234", "9999", "Custom Board Pad", true, true, true).as_deref(), Some("hd_lra"));
    assert_eq!(detect_motor_arch("xbox", "045e", "0b13", "Xbox Wireless Controller", true, false, false).as_deref(), Some("erm"));
    assert_eq!(detect_motor_arch("dualshock", "054c", "09cc", "Wireless Controller", true, false, false).as_deref(), Some("erm"));
    assert_eq!(detect_motor_arch("generic", "2dc8", "3106", "8BitDo Ultimate Wireless", true, false, false).as_deref(), Some("erm"));
    assert_eq!(detect_motor_arch("generic", "dead", "beef", "Mystery USB Rumble Pad", true, false, false).as_deref(), Some("unknown"));
    assert_eq!(detect_motor_arch("xbox", "045e", "0b13", "No Rumble Pad", false, false, false), None);

    for (prod, board, expected_model, expected_name, exp_paddles, exp_tp, exp_dual) in [
        ("Jupiter", "Valve", None, "", 0, false, false),
        ("Claw 7 AI+ A2VM", "MS-1T42", Some("msi_claw_a1m"), "MSI Claw 7 AI+ Controller", 2, false, false),
        ("Claw A8 BZ2EM", "MS-1T8K", Some("msi_claw_a1m"), "MSI Claw A8 Controller", 2, false, false),
        ("ROG Ally X RC72LA", "RC72LA", Some("rog_ally_x"), "ROG Ally X Controller", 2, false, false),
        ("ROG Xbox Ally X RC73XA_RC73XA", "RC73XA", Some("rog_xbox_ally_x"), "ROG Xbox Ally X Controller", 2, false, false),
        ("ROG Xbox Ally RC73YA_RC73YA", "RC73YA", Some("rog_xbox_ally"), "ROG Xbox Ally Controller", 2, false, false),
        ("83E1", "Legion Go 8APU1", Some("legion_go"), "Legion Go Controller", 4, true, false),
        ("83L3", "Legion Go S 8ARP1", Some("legion_go_s"), "Legion Go S Controller", 2, true, false),
        ("83N6", "LNVNB161216", Some("legion_go_s"), "Legion Go S Controller", 2, true, false),
        ("AYANEO NEXT 2", "NEXT 2", Some("generic_handheld"), "AYANEO NEXT 2 Controller", 4, true, true),
        ("AYANEO 3", "AYANEO 3", Some("generic_handheld"), "AYANEO 3 Controller", 2, false, false),
        ("83N0", "Legion Go 8ASP2", Some("legion_go"), "Legion Go 2 Controller", 4, true, false),
        ("ZOTAC ZONE", "G1A1W", Some("zotac_zone"), "ZOTAC ZONE Controller", 2, true, true),
        ("", "AYANEO KUN", Some("generic_handheld"), "AYANEO KUN Controller", 4, true, true),
        ("AYANEO NEXT", "NEXT", Some("ayaneo_next"), "AYANEO NEXT Controller", 0, false, false),
        ("G1617-01", "GPD Win Mini", Some("generic_handheld"), "G1617-01 Controller", 2, true, false),
        ("Desktop Z790", "MS-7D89", None, "", 0, false, false),
    ] {
        let t_dmi = TempTree::new("dmi_matrix");
        if !prod.is_empty() {
            t_dmi.write("sys/class/dmi/id/product_name", &format!("{prod}\n"));
        }
        if !board.is_empty() {
            t_dmi.write("sys/devices/virtual/dmi/id/board_name", &format!("{board}\n"));
        }
        let prof = crate::gamepad_tester::detect_handheld_host_profile(&t_dmi.0.join("sys"));
        assert_eq!(prof.as_ref().map(|p| p.model.as_str()), expected_model);
        if !expected_name.is_empty() {
            let p = prof.unwrap();
            assert_eq!(p.display_name, expected_name);
            assert_eq!(p.default_rear_paddles, exp_paddles);
            assert_eq!(p.has_native_touchpad, exp_tp);
            assert_eq!(p.has_dual_trackpads, exp_dual);
        }
    }
}
