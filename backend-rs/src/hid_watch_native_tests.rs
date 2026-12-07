use crate::{
    hid_watch::{
        BTN_A, BTN_B, BTN_DD, BTN_DL, BTN_DR, BTN_DU, BTN_L1, BTN_L3, BTN_L4, BTN_L5, BTN_LS_CAP,
        BTN_MENU, BTN_QAM, BTN_R1, BTN_R3, BTN_R4, BTN_R5, BTN_RS_CAP, BTN_STEAM, BTN_VIEW, BTN_X,
        BTN_Y, HidLiveState, HidWatchService, find_deck_hidraw, is_deck_hid_uevent,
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
    let res = svc.set_enabled(true, emit.clone());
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
    let started = svc.set_enabled(true, emit.clone());
    assert_eq!(started["enabled"], true);
    assert_eq!(started["available"], true);
    // Idempotent second enable
    assert_eq!(svc.set_enabled(true, emit.clone())["enabled"], true);

    // Write duplicate report (A + LS_CAP) -> Dirty-Only should emit once!
    let pkt_a = make_report(0x0000_0080, 0x0000_4000, (0, 0), (0, 0), 0, 0, (0, 0), (0, 0));
    writer.write_all(&pkt_a).unwrap();
    writer.write_all(&pkt_a).unwrap();
    writer.flush().unwrap();
    thread::sleep(Duration::from_millis(80));

    // Disable -> should stop watcher cleanly and emit neutral idle reset!
    let stopped = svc.set_enabled(false, emit);
    assert_eq!(stopped["enabled"], false);
    svc.close();
    drop(writer);

    let captured = events.lock().unwrap();
    assert!(captured.len() >= 2, "expected active + idle reset, got {:?}", *captured);
    assert_eq!(captured[0]["buttons"], (BTN_A | BTN_LS_CAP) as u64);
    assert_eq!(captured.last().unwrap(), &HidLiveState::default().to_json());
}
