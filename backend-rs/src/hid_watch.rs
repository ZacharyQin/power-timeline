use crate::util;
use serde_json::{Value, json};
use std::{
    fs::{self, OpenOptions},
    io::Read,
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    path::{Path, PathBuf},
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

pub const BTN_A: u32 = 1 << 0;
pub const BTN_B: u32 = 1 << 1;
pub const BTN_X: u32 = 1 << 2;
pub const BTN_Y: u32 = 1 << 3;
pub const BTN_DU: u32 = 1 << 4;
pub const BTN_DD: u32 = 1 << 5;
pub const BTN_DL: u32 = 1 << 6;
pub const BTN_DR: u32 = 1 << 7;
pub const BTN_L1: u32 = 1 << 8;
pub const BTN_R1: u32 = 1 << 9;
pub const BTN_L3: u32 = 1 << 10;
pub const BTN_R3: u32 = 1 << 11;
pub const BTN_L4: u32 = 1 << 12;
pub const BTN_L5: u32 = 1 << 13;
pub const BTN_R4: u32 = 1 << 14;
pub const BTN_R5: u32 = 1 << 15;
pub const BTN_LS_CAP: u32 = 1 << 16;
pub const BTN_RS_CAP: u32 = 1 << 17;
pub const BTN_VIEW: u32 = 1 << 18;
pub const BTN_MENU: u32 = 1 << 19;
pub const BTN_STEAM: u32 = 1 << 20;
pub const BTN_QAM: u32 = 1 << 21;

const POLL_MS: i32 = 100;
const ACTIVE_PACE: Duration = Duration::from_millis(16);
const IDLE_PACE: Duration = Duration::from_millis(100);
const IDLE_BACKOFF_AFTER: Duration = Duration::from_millis(1500);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct HidLiveState {
    pub ls_x_step: i8, // -3..=3 -> /3.0
    pub ls_y_step: i8,
    pub rs_x_step: i8,
    pub rs_y_step: i8,
    pub l2_pct: u8, // 0..=100 step 5
    pub r2_pct: u8,
    pub lp_touched: bool,
    pub lp_pressed: bool,
    pub lp_x_cell: u8, // 0..=11
    pub lp_y_cell: u8,
    pub rp_touched: bool,
    pub rp_pressed: bool,
    pub rp_x_cell: u8,
    pub rp_y_cell: u8,
    pub buttons: u32,
}

impl HidLiveState {
    pub fn to_json(&self) -> Value {
        let stick = |step: i8| ((step as f64 / 12.0) * 1000.0).round() / 1000.0;
        let pad = |cell: u8| {
            let norm = (cell.min(11) as f64) / 11.0;
            let clamped = norm.clamp(0.08, 0.92);
            (clamped * 1000.0).round() / 1000.0
        };
        json!({
            "ls_x": stick(self.ls_x_step),
            "ls_y": stick(self.ls_y_step),
            "rs_x": stick(self.rs_x_step),
            "rs_y": stick(self.rs_y_step),
            "l2": self.l2_pct,
            "r2": self.r2_pct,
            "lp_touched": self.lp_touched,
            "lp_pressed": self.lp_pressed,
            "lp_x": pad(self.lp_x_cell),
            "lp_y": pad(self.lp_y_cell),
            "rp_touched": self.rp_touched,
            "rp_pressed": self.rp_pressed,
            "rp_x": pad(self.rp_x_cell),
            "rp_y": pad(self.rp_y_cell),
            "buttons": self.buttons
        })
    }
}

fn le_i16(data: &[u8], offset: usize) -> i16 {
    i16::from_le_bytes([data[offset], data[offset + 1]])
}

fn le_u16(data: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes([data[offset], data[offset + 1]])
}

fn le_u32(data: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes([
        data[offset],
        data[offset + 1],
        data[offset + 2],
        data[offset + 3],
    ])
}

pub fn quantize_stick(raw: i16, invert: bool) -> i8 {
    let mut norm = (raw as f64 / 32767.0).clamp(-1.0, 1.0);
    if invert {
        norm = -norm;
    }
    if norm.abs() < 0.12 {
        return 0;
    }
    (norm * 12.0).round().clamp(-12.0, 12.0) as i8
}

pub fn quantize_pad(raw: i16, invert: bool) -> u8 {
    let mut norm = ((raw as f64 + 32768.0) / 65535.0).clamp(0.0, 1.0);
    if invert {
        norm = 1.0 - norm;
    }
    (norm * 11.0).round().clamp(0.0, 11.0) as u8
}

pub fn quantize_trigger(raw: u16) -> u8 {
    let pct = (raw as f64 / 32767.0 * 100.0).clamp(0.0, 100.0);
    if pct < 3.0 {
        return 0;
    }
    (((pct / 5.0).round() as u8) * 5).min(100)
}

/// Parse official Valve Steam Deck 64-byte HID input report (ID_DECK_INPUT_DATA = 0x09).
/// Bit offsets verified against Linux kernel drivers/hid/hid-steam.c and SDL_hidapi_steamdeck.c.
pub fn parse_deck_report(data: &[u8]) -> Option<HidLiveState> {
    if data.len() < 56 || data[0] != 0x01 || data[1] != 0x00 || data[2] != 0x09 {
        return None;
    }
    let lo = le_u32(data, 8);
    let hi = le_u32(data, 12);

    let mut buttons: u32 = 0;
    if (lo & 0x0000_0004) != 0 { buttons |= BTN_R1; }
    if (lo & 0x0000_0008) != 0 { buttons |= BTN_L1; }
    if (lo & 0x0000_0010) != 0 { buttons |= BTN_Y; }
    if (lo & 0x0000_0020) != 0 { buttons |= BTN_B; }
    if (lo & 0x0000_0040) != 0 { buttons |= BTN_X; }
    if (lo & 0x0000_0080) != 0 { buttons |= BTN_A; }
    if (lo & 0x0000_0100) != 0 { buttons |= BTN_DU; }
    if (lo & 0x0000_0200) != 0 { buttons |= BTN_DR; }
    if (lo & 0x0000_0400) != 0 { buttons |= BTN_DL; }
    if (lo & 0x0000_0800) != 0 { buttons |= BTN_DD; }
    if (lo & 0x0000_1000) != 0 { buttons |= BTN_VIEW; }
    if (lo & 0x0000_2000) != 0 { buttons |= BTN_STEAM; }
    if (lo & 0x0000_4000) != 0 { buttons |= BTN_MENU; }
    if (lo & 0x0000_8000) != 0 { buttons |= BTN_L5; }
    if (lo & 0x0001_0000) != 0 { buttons |= BTN_R5; }
    if (lo & 0x0040_0000) != 0 { buttons |= BTN_L3; }
    if (lo & 0x0400_0000) != 0 { buttons |= BTN_R3; }

    if (hi & 0x0000_0200) != 0 { buttons |= BTN_L4; }
    if (hi & 0x0000_0400) != 0 { buttons |= BTN_R4; }
    if (hi & 0x0000_4000) != 0 { buttons |= BTN_LS_CAP; }
    if (hi & 0x0000_8000) != 0 { buttons |= BTN_RS_CAP; }
    if (hi & 0x0004_0000) != 0 { buttons |= BTN_QAM; }

    let lp_pressed = (lo & 0x0002_0000) != 0;
    let rp_pressed = (lo & 0x0004_0000) != 0;
    let lp_touched = lp_pressed || (lo & 0x0008_0000) != 0;
    let rp_touched = rp_pressed || (lo & 0x0010_0000) != 0;

    let (lp_x_cell, lp_y_cell) = if lp_touched {
        (quantize_pad(le_i16(data, 16), false), quantize_pad(le_i16(data, 18), true))
    } else {
        (5, 5)
    };
    let (rp_x_cell, rp_y_cell) = if rp_touched {
        (quantize_pad(le_i16(data, 20), false), quantize_pad(le_i16(data, 22), true))
    } else {
        (5, 5)
    };

    Some(HidLiveState {
        ls_x_step: quantize_stick(le_i16(data, 48), false),
        ls_y_step: quantize_stick(le_i16(data, 50), true),
        rs_x_step: quantize_stick(le_i16(data, 52), false),
        rs_y_step: quantize_stick(le_i16(data, 54), true),
        l2_pct: quantize_trigger(le_u16(data, 44)),
        r2_pct: quantize_trigger(le_u16(data, 46)),
        lp_touched,
        lp_pressed,
        lp_x_cell,
        lp_y_cell,
        rp_touched,
        rp_pressed,
        rp_x_cell,
        rp_y_cell,
        buttons,
    })
}

pub fn is_deck_hid_uevent(uevent: &str) -> bool {
    for line in uevent.lines() {
        if let Some(id) = line.strip_prefix("HID_ID=") {
            let parts: Vec<&str> = id.trim().split(':').collect();
            if parts.len() == 3 {
                let vid = parts[1].trim_start_matches('0');
                let pid = parts[2].trim_start_matches('0');
                if vid.eq_ignore_ascii_case("28de") && pid.eq_ignore_ascii_case("1205") {
                    return true;
                }
            }
        }
    }
    false
}

pub fn find_deck_hidraw(sys_root: &Path, dev_root: &Path) -> Option<PathBuf> {
    let mut fallback: Option<PathBuf> = None;
    for entry in util::children(sys_root.join("class/hidraw")) {
        let name = entry.file_name()?.to_string_lossy().to_string();
        if !name.starts_with("hidraw") {
            continue;
        }
        let Ok(uevent) = fs::read_to_string(entry.join("device/uevent")) else {
            continue;
        };
        if !is_deck_hid_uevent(&uevent) {
            continue;
        }
        let dev_path = dev_root.join(&name);
        if !dev_path.exists() {
            continue;
        }
        // Prefer interface 02 (Valve Steam Deck raw gamepad HID report endpoint).
        let if_num = fs::read_to_string(entry.join("device/bInterfaceNumber"))
            .or_else(|_| fs::read_to_string(entry.join("device/../bInterfaceNumber")))
            .or_else(|_| fs::read_to_string(entry.join("device/../../bInterfaceNumber")))
            .ok();
        if if_num.as_deref().map(str::trim) == Some("02") {
            return Some(dev_path);
        }
        if fallback.is_none() {
            fallback = Some(dev_path);
        }
    }
    fallback
}

/// Run a non-blocking read-only poll loop on an opened hidraw/FIFO path until `stop` becomes true.
pub fn run_watch_loop(
    device_path: &Path,
    stop: &AtomicBool,
    emit: &(dyn Fn(Value) + Send + Sync),
) {
    let Ok(mut file) = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK | libc::O_CLOEXEC)
        .open(device_path)
    else {
        return;
    };
    let fd = file.as_raw_fd();
    let mut last_state = HidLiveState::default();
    let mut last_activity = Instant::now();
    let mut buf = [0u8; 64];

    while !stop.load(Ordering::Acquire) {
        let mut pfd = libc::pollfd {
            fd,
            events: libc::POLLIN,
            revents: 0,
        };
        // SAFETY: pfd points to one valid pollfd struct for this synchronous syscall.
        let rc = unsafe { libc::poll(&mut pfd, 1, POLL_MS) };
        if rc < 0 {
            let err = std::io::Error::last_os_error();
            if err.kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            break;
        }
        if rc > 0 && (pfd.revents & (libc::POLLERR | libc::POLLNVAL)) != 0 {
            break;
        }
        let mut latest: Option<HidLiveState> = None;
        if rc > 0 && (pfd.revents & libc::POLLIN) != 0 {
            loop {
                match file.read(&mut buf) {
                    Ok(0) => {
                        if let Some(st) = latest
                            && st != last_state
                        {
                            emit(st.to_json());
                            last_state = st;
                        }
                        if last_state != HidLiveState::default() {
                            emit(HidLiveState::default().to_json());
                        }
                        return;
                    }
                    Ok(n) => {
                        if let Some(state) = parse_deck_report(&buf[..n]) {
                            latest = Some(state);
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                    Err(_) => return,
                }
            }
        }
        if let Some(st) = latest
            && st != last_state
        {
            emit(st.to_json());
            last_state = st;
            last_activity = Instant::now();
        }
        // Adaptive sleep pacing: avoid 250Hz CPU wakeup storm from Steam Deck firmware stream!
        // Held/active input -> ~60Hz (16ms) for smooth analog scrolling; idle > 1.5s -> 10Hz (100ms).
        if !stop.load(Ordering::Acquire) {
            let engaged = last_state != HidLiveState::default();
            let pace = if engaged || last_activity.elapsed() < IDLE_BACKOFF_AFTER {
                ACTIVE_PACE
            } else {
                IDLE_PACE
            };
            thread::sleep(pace);
        }
    }
    if last_state != HidLiveState::default() {
        emit(HidLiveState::default().to_json());
    }
}

pub struct HidWatchService {
    sys_root: PathBuf,
    dev_root: PathBuf,
    stop: Arc<AtomicBool>,
    gate: Arc<(Mutex<()>, Condvar)>,
    worker: Mutex<Option<(bool, JoinHandle<()>)>>,
}

impl HidWatchService {
    pub fn new(sys_root: PathBuf, dev_root: PathBuf) -> Self {
        Self {
            sys_root,
            dev_root,
            stop: Arc::new(AtomicBool::new(true)),
            gate: Arc::new((Mutex::new(()), Condvar::new())),
            worker: Mutex::new(None),
        }
    }

    pub fn set_enabled(
        &self,
        enabled: bool,
        emit: Arc<dyn Fn(Value) + Send + Sync>,
    ) -> Value {
        let mut slot = match self.worker.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if !enabled {
            self.stop.store(true, Ordering::Release);
            self.gate.1.notify_all();
            if let Some((_, handle)) = slot.take() {
                let _ = handle.join();
            }
            return json!({ "enabled": false, "available": find_deck_hidraw(&self.sys_root, &self.dev_root).is_some() });
        }
        if let Some((true, ref handle)) = *slot {
            if !handle.is_finished() {
                return json!({ "enabled": true, "available": true });
            }
            if let Some((_, old)) = slot.take() {
                let _ = old.join();
            }
        }
        let Some(dev_path) = find_deck_hidraw(&self.sys_root, &self.dev_root) else {
            return json!({ "enabled": false, "available": false });
        };
        self.stop.store(false, Ordering::Release);
        let stop = self.stop.clone();
        let handle = thread::spawn(move || {
            run_watch_loop(&dev_path, &stop, &*emit);
        });
        *slot = Some((true, handle));
        json!({ "enabled": true, "available": true })
    }

    pub fn close(&self) {
        self.stop.store(true, Ordering::Release);
        self.gate.1.notify_all();
        let mut slot = match self.worker.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        if let Some((_, handle)) = slot.take() {
            let _ = handle.join();
        }
    }
}
