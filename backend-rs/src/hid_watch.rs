use crate::util;
use serde_json::{Value, json};
use std::{
    fs::{self, OpenOptions},
    io::Read,
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    path::{Path, PathBuf},
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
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
pub const BTN_SHARE: u32 = 1 << 23;
pub const BTN_CC: u32 = 1 << 28;

pub fn fold_xbox_ally_cc_chord(buttons: u32, is_xbox_ally: bool) -> u32 {
    if is_xbox_ally && (buttons & (BTN_STEAM | BTN_X)) == (BTN_STEAM | BTN_X) {
        (buttons & !(BTN_STEAM | BTN_X)) | BTN_CC
    } else {
        buttons
    }
}

const POLL_MS: i32 = 100;
const ACTIVE_PACE: Duration = Duration::from_millis(16);
const IDLE_PACE: Duration = Duration::from_millis(100);
const IDLE_BACKOFF_AFTER: Duration = Duration::from_millis(1500);
const PAD_EMA_ALPHA: f64 = 0.45;
const PAD_HYSTERESIS_STEP: f64 = 0.78;
const PAD_FAST_JUMP: f64 = 1.6;
const MIN_STEP_HAPTIC_GAP: Duration = Duration::from_millis(28);
const HID_CMD_TRIGGER_HAPTIC: u8 = 0xEA;
const HID_HAPTIC_PAYLOAD_LEN: u8 = 19;
const HID_HAPTIC_TICK: u8 = 1;
const HID_INTENSITY_SHORT: u8 = 1;
const HIDIOCSFEATURE_65: libc::Ioctl =
    ((3u32 << 30) | (65u32 << 16) | ((b'H' as u32) << 8) | 0x06) as libc::Ioctl;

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

fn pad_pos(raw: i16, invert: bool) -> f64 {
    let mut norm = ((raw as f64 + 32768.0) / 65535.0).clamp(0.0, 1.0);
    if invert {
        norm = 1.0 - norm;
    }
    norm * 11.0
}

pub fn quantize_pad(raw: i16, invert: bool) -> u8 {
    pad_pos(raw, invert).round().clamp(0.0, 11.0) as u8
}

#[derive(Clone, Copy, Debug, Default)]
pub struct PadFilter {
    active: bool,
    ema_x: f64,
    ema_y: f64,
    x_cell: u8,
    y_cell: u8,
}

impl PadFilter {
    fn step_axis(ema: &mut f64, cell: &mut u8, pos: f64) {
        if (pos - *ema).abs() >= PAD_FAST_JUMP {
            *ema = pos;
        } else {
            *ema += PAD_EMA_ALPHA * (pos - *ema);
        }
        while *ema - (*cell as f64) >= PAD_HYSTERESIS_STEP && *cell < 11 {
            *cell += 1;
        }
        while (*cell as f64) - *ema >= PAD_HYSTERESIS_STEP && *cell > 0 {
            *cell -= 1;
        }
    }

    pub fn update(&mut self, touched: bool, raw_x: i16, raw_y: i16) -> (u8, u8) {
        if !touched {
            self.active = false;
            return (5, 5);
        }
        let px = pad_pos(raw_x, false);
        let py = pad_pos(raw_y, true);
        if !self.active {
            self.active = true;
            self.ema_x = px;
            self.ema_y = py;
            self.x_cell = px.round().clamp(0.0, 11.0) as u8;
            self.y_cell = py.round().clamp(0.0, 11.0) as u8;
        } else {
            Self::step_axis(&mut self.ema_x, &mut self.x_cell, px);
            Self::step_axis(&mut self.ema_y, &mut self.y_cell, py);
        }
        (self.x_cell, self.y_cell)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HapticSide {
    Left = 0,
    Right = 1,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HapticKind {
    TouchLight,
    StepClick,
}

pub fn build_haptic_feature_report(side: HapticSide, kind: HapticKind) -> [u8; 65] {
    let mut buf = [0u8; 65];
    buf[0] = 0x00;
    buf[1] = HID_CMD_TRIGGER_HAPTIC;
    buf[2] = HID_HAPTIC_PAYLOAD_LEN;
    buf[3] = side as u8;
    let (cmd, intensity, gain_db): (u8, u8, i8) = match kind {
        HapticKind::TouchLight => (HID_HAPTIC_TICK, HID_INTENSITY_SHORT, -12),
        HapticKind::StepClick => (HID_HAPTIC_TICK, HID_INTENSITY_SHORT, -4),
    };
    buf[4] = cmd;
    buf[5] = intensity;
    buf[6] = gain_db as u8;
    buf
}

fn pad_haptic_event(
    prev_touched: bool,
    prev_x: u8,
    prev_y: u8,
    next_touched: bool,
    next_x: u8,
    next_y: u8,
) -> Option<HapticKind> {
    if !next_touched {
        return None;
    }
    if !prev_touched {
        return Some(HapticKind::TouchLight);
    }
    if prev_x != next_x || prev_y != next_y {
        return Some(HapticKind::StepClick);
    }
    None
}

pub fn detect_pad_haptics(
    prev: &HidLiveState,
    next: &HidLiveState,
) -> (Option<HapticKind>, Option<HapticKind>) {
    (
        pad_haptic_event(
            prev.lp_touched,
            prev.lp_x_cell,
            prev.lp_y_cell,
            next.lp_touched,
            next.lp_x_cell,
            next.lp_y_cell,
        ),
        pad_haptic_event(
            prev.rp_touched,
            prev.rp_x_cell,
            prev.rp_y_cell,
            next.rp_touched,
            next.rp_x_cell,
            next.rp_y_cell,
        ),
    )
}

fn fire_pad_haptic(
    fd: libc::c_int,
    writable: bool,
    side: HapticSide,
    kind: HapticKind,
    last_fired: &mut Option<Instant>,
) {
    if !writable {
        return;
    }
    let now = Instant::now();
    if matches!(kind, HapticKind::StepClick)
        && last_fired.is_some_and(|t| now.duration_since(t) < MIN_STEP_HAPTIC_GAP)
    {
        return;
    }
    let mut buf = build_haptic_feature_report(side, kind);
    // SAFETY: fd is an open device descriptor and buf is a valid 65-byte HID feature report buffer.
    let _ = unsafe { libc::ioctl(fd, HIDIOCSFEATURE_65, buf.as_mut_ptr()) };
    *last_fired = Some(now);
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
    parse_deck_report_filtered(data, &mut PadFilter::default(), &mut PadFilter::default())
}

pub fn parse_deck_report_filtered(
    data: &[u8],
    lp_filter: &mut PadFilter,
    rp_filter: &mut PadFilter,
) -> Option<HidLiveState> {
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

    let (lp_x_cell, lp_y_cell) = lp_filter.update(lp_touched, le_i16(data, 16), le_i16(data, 18));
    let (rp_x_cell, rp_y_cell) = rp_filter.update(rp_touched, le_i16(data, 20), le_i16(data, 22));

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

pub fn parse_deck_hid_uevent_pid(uevent: &str) -> Option<String> {
    for line in uevent.lines() {
        if let Some(id) = line.strip_prefix("HID_ID=") {
            let parts: Vec<&str> = id.trim().split(':').collect();
            if parts.len() == 3
                && let Some(pid) =
                    crate::device_registry::parse_deck_compatible_hid_pid(parts[1], parts[2])
            {
                return Some(pid);
            }
        }
    }
    None
}

pub fn is_deck_hid_uevent(uevent: &str) -> bool {
    parse_deck_hid_uevent_pid(uevent).is_some()
}

pub fn find_deck_hidraw_with_pid(sys_root: &Path, dev_root: &Path) -> Option<(PathBuf, String)> {
    let mut fallback: Option<(PathBuf, String)> = None;
    for entry in util::children(sys_root.join("class/hidraw")) {
        let name = entry.file_name()?.to_string_lossy().to_string();
        if !name.starts_with("hidraw") {
            continue;
        }
        let Ok(uevent) = fs::read_to_string(entry.join("device/uevent")) else {
            continue;
        };
        let Some(pid) = parse_deck_hid_uevent_pid(&uevent) else {
            continue;
        };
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
            return Some((dev_path, pid));
        }
        if fallback.is_none() {
            fallback = Some((dev_path, pid));
        }
    }
    fallback
}

pub fn find_deck_hidraw(sys_root: &Path, dev_root: &Path) -> Option<PathBuf> {
    find_deck_hidraw_with_pid(sys_root, dev_root).map(|(p, _)| p)
}

/// Run a non-blocking poll loop on an opened hidraw/FIFO path until `stop` becomes true.
/// Opens read-write when permitted so optional trackpad LRA haptics can be fired on touch/step.
pub fn run_watch_loop(
    device_path: &Path,
    stop: &AtomicBool,
    haptics: &AtomicBool,
    emit: &(dyn Fn(Value) + Send + Sync),
) {
    run_watch_loop_guarded(device_path, stop, false, &|| haptics.load(Ordering::Acquire), emit);
}

fn run_watch_loop_guarded(
    device_path: &Path,
    stop: &AtomicBool,
    is_xbox_ally: bool,
    haptics_active: &(dyn Fn() -> bool + Send + Sync),
    emit: &(dyn Fn(Value) + Send + Sync),
) {
    let (mut file, writable) = match OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NONBLOCK | libc::O_CLOEXEC)
        .open(device_path)
    {
        Ok(f) => (f, true),
        Err(_) => match OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NONBLOCK | libc::O_CLOEXEC)
            .open(device_path)
        {
            Ok(f) => (f, false),
            Err(_) => return,
        },
    };
    let fd = file.as_raw_fd();
    let mut last_state = HidLiveState::default();
    let mut lp_filter = PadFilter::default();
    let mut rp_filter = PadFilter::default();
    let mut last_lp_haptic: Option<Instant> = None;
    let mut last_rp_haptic: Option<Instant> = None;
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
        let mut latest_raw: Option<([u8; 64], usize)> = None;
        let mut eof = false;
        if rc > 0 && (pfd.revents & libc::POLLIN) != 0 {
            loop {
                match file.read(&mut buf) {
                    Ok(0) => {
                        eof = true;
                        break;
                    }
                    Ok(n) => {
                        if n >= 56 && buf[0] == 0x01 && buf[1] == 0x00 && buf[2] == 0x09 {
                            latest_raw = Some((buf, n));
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => return,
                }
            }
        }
        if let Some((raw, n)) = latest_raw
            && let Some(mut st) = parse_deck_report_filtered(&raw[..n], &mut lp_filter, &mut rp_filter)
        {
            st.buttons = fold_xbox_ally_cc_chord(st.buttons, is_xbox_ally);
            if st != last_state {
            emit(st.to_json());
            if haptics_active() {
                let (lp_h, rp_h) = detect_pad_haptics(&last_state, &st);
                if let Some(kind) = lp_h {
                    fire_pad_haptic(fd, writable, HapticSide::Left, kind, &mut last_lp_haptic);
                }
                if let Some(kind) = rp_h {
                    fire_pad_haptic(fd, writable, HapticSide::Right, kind, &mut last_rp_haptic);
                }
            }
                last_state = st;
                last_activity = Instant::now();
            }
        }
        if eof {
            if last_state != HidLiveState::default() {
                emit(HidLiveState::default().to_json());
            }
            return;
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


// Non-Deck Linux evdev gamepad fallback (MSI Claw, ROG Ally, Legion Go, etc.)
const EV_SYN_U16: u16 = 0x00;
const EV_KEY_U16: u16 = 0x01;
const EV_ABS_U16: u16 = 0x03;
const SYN_REPORT_U16: u16 = 0x00;

const ABS_X_U16: u16 = 0x00;
const ABS_Y_U16: u16 = 0x01;
const ABS_Z_U16: u16 = 0x02;
const ABS_RX_U16: u16 = 0x03;
const ABS_RY_U16: u16 = 0x04;
const ABS_RZ_U16: u16 = 0x05;
const ABS_GAS_U16: u16 = 0x09;
const ABS_BRAKE_U16: u16 = 0x0a;
const ABS_HAT0X_U16: u16 = 0x10;
const ABS_HAT0Y_U16: u16 = 0x11;

const KEY_SYSRQ_U16: u16 = 0x63;
const KEY_RECORD_U16: u16 = 0xa7;
const BTN_SOUTH_U16: u16 = 0x130;
const BTN_EAST_U16: u16 = 0x131;
const BTN_C_U16: u16 = 0x132;
const BTN_NORTH_U16: u16 = 0x133;
const BTN_WEST_U16: u16 = 0x134;
const BTN_Z_U16: u16 = 0x135;
const BTN_TL_U16: u16 = 0x136;
const BTN_TR_U16: u16 = 0x137;
const BTN_TL2_U16: u16 = 0x138;
const BTN_TR2_U16: u16 = 0x139;
const BTN_SELECT_U16: u16 = 0x13a;
const BTN_START_U16: u16 = 0x13b;
const BTN_MODE_U16: u16 = 0x13c;
const BTN_THUMBL_U16: u16 = 0x13d;
const BTN_THUMBR_U16: u16 = 0x13e;
const BTN_GEAR_DOWN_U16: u16 = 0x150;
const BTN_GEAR_UP_U16: u16 = 0x151;
const BTN_DPAD_UP_U16: u16 = 0x220;
const BTN_DPAD_DOWN_U16: u16 = 0x221;
const BTN_DPAD_LEFT_U16: u16 = 0x222;
const BTN_DPAD_RIGHT_U16: u16 = 0x223;
const BTN_TRIGGER_HAPPY1_U16: u16 = 0x2c0;
const BTN_TRIGGER_HAPPY2_U16: u16 = 0x2c1;
const BTN_TRIGGER_HAPPY3_U16: u16 = 0x2c2;
const BTN_TRIGGER_HAPPY4_U16: u16 = 0x2c3;
const BTN_TRIGGER_HAPPY5_U16: u16 = 0x2c4;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct RawInputAbsInfo {
    value: i32,
    minimum: i32,
    maximum: i32,
    fuzz: i32,
    flat: i32,
    resolution: i32,
}

const fn eviocgabs(axis: u16) -> libc::Ioctl {
    ((2u32 << 30)
        | ((std::mem::size_of::<RawInputAbsInfo>() as u32) << 16)
        | ((b'E' as u32) << 8)
        | (0x40 + axis as u32)) as libc::Ioctl
}

fn has_cap_bit(mask_str: &str, bit: u16) -> bool {
    let words: Vec<u64> = mask_str
        .split_whitespace()
        .filter_map(|w| u64::from_str_radix(w.trim(), 16).ok())
        .collect();
    if words.is_empty() {
        return false;
    }
    let word_idx_from_right = (bit as usize) / 64;
    let bit_in_word = (bit as usize) % 64;
    if word_idx_from_right >= words.len() {
        return false;
    }
    let word = words[words.len() - 1 - word_idx_from_right];
    ((word >> bit_in_word) & 1) != 0
}

const EVDEV_SKIP_TOKENS: &[&str] = &[
    "virtual",
    "motion sensor",
    "imu",
    "gyro",
    "touchpad",
    "trackpad",
];

const EVDEV_HANDHELD_TOKENS: &[&str] = &[
    "claw",
    "msi",
    "asus",
    "rog",
    "ally",
    "legion",
    "xbox",
    "x-box",
    "gamepad",
    "controller",
];

fn read_evdev_node_identity(dev_dir: &Path) -> (String, String, String, String, String) {
    let name = fs::read_to_string(dev_dir.join("name"))
        .unwrap_or_default()
        .trim()
        .to_string();
    let vid = fs::read_to_string(dev_dir.join("id/vendor"))
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let pid = fs::read_to_string(dev_dir.join("id/product"))
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let bustype = fs::read_to_string(dev_dir.join("id/bustype"))
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let phys = fs::read_to_string(dev_dir.join("phys"))
        .unwrap_or_default()
        .trim()
        .to_string();
    (name, vid, pid, bustype, phys)
}

fn is_button_only_evdev_fallback(dev_dir: &Path) -> bool {
    let (name, vid, pid, bustype, phys) = read_evdev_node_identity(dev_dir);
    let lower = name.to_ascii_lowercase();
    if lower.is_empty()
        || lower == "microsoft x-box 360 pad 0"
        || EVDEV_SKIP_TOKENS.iter().any(|tok| lower.contains(tok))
        || crate::gamepad_tester::is_virtual_or_deck_evdev(&vid, &pid, &bustype, &name, &phys)
    {
        return false;
    }
    let ev_mask = fs::read_to_string(dev_dir.join("capabilities/ev")).unwrap_or_default();
    let key_mask = fs::read_to_string(dev_dir.join("capabilities/key")).unwrap_or_default();
    let has_face_btn = has_cap_bit(&key_mask, BTN_SOUTH_U16)
        || has_cap_bit(&key_mask, BTN_EAST_U16)
        || has_cap_bit(&key_mask, BTN_NORTH_U16)
        || has_cap_bit(&key_mask, BTN_WEST_U16);
    has_cap_bit(&ev_mask, EV_KEY_U16) && has_face_btn
}

fn infer_dev_root_from_event_path(device_path: &Path) -> Option<PathBuf> {
    let parent = device_path.parent()?;
    let candidate = if parent.file_name().and_then(|n| n.to_str()) == Some("input") {
        parent.parent().map(|p| p.to_path_buf())?
    } else {
        parent.to_path_buf()
    };
    if candidate.exists() {
        Some(candidate)
    } else {
        None
    }
}

pub fn detect_evdev_controller_kind(sys_root: &Path, device_path: &Path) -> String {
    let event_name = device_path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    if event_name.starts_with("event") {
        let dev_dir = sys_root.join("class/input").join(&event_name).join("device");
        let (name, vid, pid, _bustype, _phys) = read_evdev_node_identity(&dev_dir);
        if !name.is_empty() || !vid.is_empty() {
            let mut kind = crate::gamepad_tester::classify_controller_kind(&vid, &pid, &name);
            if kind == "generic"
                && crate::gamepad_tester::is_stickless_six_btn_fightpad_dir(&dev_dir)
            {
                kind = "generic_no_share".into();
            }
            let inferred_dev_root = infer_dev_root_from_event_path(device_path);
            let dev_present = inferred_dev_root.as_deref().is_none_or(|droot| {
                crate::gamepad_tester::resolve_evdev_dev_path(droot, &event_name).is_some()
            });
            if dev_present
                && let Some((winner_name, _)) =
                    crate::gamepad_tester::select_builtin_handheld_evdev_winner(
                        sys_root,
                        inferred_dev_root.as_deref(),
                    )
                && winner_name == event_name
            {
                return "handheld_pc".into();
            }
            return kind;
        }
    }
    "generic".into()
}

pub fn find_evdev_gamepad(sys_root: &Path, dev_root: &Path) -> Option<PathBuf> {
    let has_handheld_host = crate::device_registry::detect_handheld_host_profile(sys_root).is_some();
    type FindKey = (
        Option<crate::gamepad_tester::BuiltinEvdevRankKey>,
        bool,
        crate::gamepad_tester::EvdevMainCapRankKey,
        i32,
        std::cmp::Reverse<u32>,
        std::cmp::Reverse<String>,
    );
    let mut best: Option<(FindKey, PathBuf)> = None;
    for entry in util::children(sys_root.join("class/input")) {
        let fname = entry
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        if !fname.starts_with("event") {
            continue;
        }
        let Some(dev_path) = crate::gamepad_tester::resolve_evdev_dev_path(dev_root, &fname) else {
            continue;
        };
        let dev_dir = entry.join("device");
        let main_caps = crate::gamepad_tester::classify_evdev_main_dir(&dev_dir);
        let is_main = main_caps.is_some();
        if !is_main && !is_button_only_evdev_fallback(&dev_dir) {
            continue;
        }
        // Only apply legacy button-only heuristic score among non-Main fallback nodes;
        // Main nodes must rank with the exact same tuple as GamepadTester group Main selection.
        let fallback_score = if is_main {
            0
        } else {
            let (name, _vid, _pid, _bustype, _phys) = read_evdev_node_identity(&dev_dir);
            let lower = name.to_ascii_lowercase();
            let ev_mask = fs::read_to_string(dev_dir.join("capabilities/ev")).unwrap_or_default();
            let abs_mask = fs::read_to_string(dev_dir.join("capabilities/abs")).unwrap_or_default();
            let mut score = 10;
            if has_cap_bit(&ev_mask, EV_ABS_U16) && has_cap_bit(&abs_mask, ABS_X_U16) {
                score += 20;
            }
            if EVDEV_HANDHELD_TOKENS.iter().any(|tok| lower.contains(tok)) {
                score += 15;
            }
            score
        };
        let cap_rank = main_caps
            .as_ref()
            .map(|(c, _)| crate::gamepad_tester::evdev_main_cap_rank_key(c))
            .unwrap_or((false, false, false, false, false));
        let builtin_rank = if has_handheld_host && is_main {
            crate::gamepad_tester::builtin_evdev_rank_key(&dev_dir, &fname)
        } else {
            None
        };
        let key: FindKey = (
            builtin_rank,
            is_main,
            cap_rank,
            fallback_score,
            std::cmp::Reverse(crate::gamepad_tester::parse_evdev_index(&fname)),
            std::cmp::Reverse(fname),
        );
        if best.as_ref().is_none_or(|(best_key, _)| key > *best_key) {
            best = Some((key, dev_path));
        }
    }
    best.map(|(_, p)| p)
}

#[derive(Clone, Copy)]
pub struct AxisScale {
    pub min: i32,
    pub max: i32,
}

impl AxisScale {
    fn stick_step(self, val: i32) -> i8 {
        let span = (self.max - self.min) as f64;
        let norm = (((val - self.min) as f64 / span) * 2.0 - 1.0).clamp(-1.0, 1.0);
        if norm.abs() < 0.12 {
            return 0;
        }
        (norm * 12.0).round().clamp(-12.0, 12.0) as i8
    }

    fn trigger_pct(self, val: i32) -> u8 {
        let span = (self.max - self.min) as f64;
        let pct = (((val - self.min) as f64 / span) * 100.0).clamp(0.0, 100.0);
        if pct < 3.0 {
            return 0;
        }
        (((pct / 5.0).round() as u8) * 5).min(100)
    }
}

fn read_abs_info_hw(fd: libc::c_int, axis: u16) -> Option<RawInputAbsInfo> {
    let mut info = RawInputAbsInfo::default();
    // SAFETY: fd is a valid open descriptor and info is a stack-allocated RawInputAbsInfo matching EVIOCGABS.
    let rc = unsafe { libc::ioctl(fd, eviocgabs(axis), &mut info as *mut RawInputAbsInfo) };
    if rc >= 0 && info.maximum > info.minimum {
        Some(info)
    } else {
        None
    }
}

fn query_axis_scale(fd: libc::c_int, axis: u16, default_min: i32, default_max: i32) -> AxisScale {
    if let Some(info) = read_abs_info_hw(fd, axis) {
        AxisScale {
            min: info.minimum,
            max: info.maximum,
        }
    } else {
        AxisScale {
            min: default_min,
            max: default_max,
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) struct EvdevWatchCalibration {
    pub(crate) ls_x: AxisScale,
    pub(crate) ls_y: AxisScale,
    pub(crate) rs_x: AxisScale,
    pub(crate) rs_y: AxisScale,
    pub(crate) abs_z: AxisScale,
    pub(crate) abs_rz: AxisScale,
    pub(crate) abs_brake: AxisScale,
    pub(crate) abs_gas: AxisScale,
    pub(crate) triggers_on_gas_brake: bool,
}

impl EvdevWatchCalibration {
    pub(crate) fn from_scales(
        stick_scale: AxisScale,
        trig_scale: AxisScale,
        triggers_on_gas_brake: bool,
    ) -> Self {
        Self {
            ls_x: stick_scale,
            ls_y: stick_scale,
            rs_x: stick_scale,
            rs_y: stick_scale,
            abs_z: trig_scale,
            abs_rz: trig_scale,
            abs_brake: trig_scale,
            abs_gas: trig_scale,
            triggers_on_gas_brake,
        }
    }
}

fn sysfs_indicates_triggers_on_gas_brake(sys_root: Option<&Path>, device_path: &Path) -> Option<bool> {
    let sroot = sys_root?;
    let event_name = device_path.file_name()?.to_str()?;
    if !event_name.starts_with("event") {
        return None;
    }
    let abs_path = sroot
        .join("class/input")
        .join(event_name)
        .join("device/capabilities/abs");
    let abs_mask = fs::read_to_string(abs_path).ok()?;
    if abs_mask.trim().is_empty() {
        return None;
    }
    let has_rx = has_cap_bit(&abs_mask, ABS_RX_U16);
    let has_gas_brake =
        has_cap_bit(&abs_mask, ABS_BRAKE_U16) || has_cap_bit(&abs_mask, ABS_GAS_U16);
    Some(!has_rx && has_gas_brake)
}

fn probe_evdev_watch_calibration(
    fd: libc::c_int,
    sys_root: Option<&Path>,
    device_path: &Path,
) -> EvdevWatchCalibration {
    let abs_rx_hw = read_abs_info_hw(fd, ABS_RX_U16);
    let abs_ry_hw = read_abs_info_hw(fd, ABS_RY_U16);
    let abs_z_hw = read_abs_info_hw(fd, ABS_Z_U16);
    let abs_rz_hw = read_abs_info_hw(fd, ABS_RZ_U16);
    let abs_brake_hw = read_abs_info_hw(fd, ABS_BRAKE_U16);
    let abs_gas_hw = read_abs_info_hw(fd, ABS_GAS_U16);

    let any_ioctl_abs = abs_rx_hw.is_some()
        || abs_ry_hw.is_some()
        || abs_z_hw.is_some()
        || abs_rz_hw.is_some()
        || abs_brake_hw.is_some()
        || abs_gas_hw.is_some()
        || read_abs_info_hw(fd, ABS_X_U16).is_some()
        || read_abs_info_hw(fd, ABS_Y_U16).is_some();

    // Match GamepadTester (`!has_rx && has_gas_brake`): on Xbox BLE (`045e:0b13`), ABS_Z/ABS_RZ
    // carry right-stick X/Y (0..65535, center 32768) while ABS_BRAKE/ABS_GAS carry L2/R2 (0..1023).
    // When fd is a synthetic test FIFO without EVIOCGABS, fall back to sysfs capabilities/abs.
    let triggers_on_gas_brake = if any_ioctl_abs {
        let has_rx = abs_rx_hw.is_some();
        let has_gas_brake = abs_brake_hw.is_some() || abs_gas_hw.is_some();
        !has_rx && has_gas_brake
    } else {
        sysfs_indicates_triggers_on_gas_brake(sys_root, device_path).unwrap_or(false)
    };

    let ls_x = query_axis_scale(fd, ABS_X_U16, -32768, 32767);
    let ls_y = query_axis_scale(fd, ABS_Y_U16, ls_x.min, ls_x.max);
    if triggers_on_gas_brake {
        let rs_default_min = if any_ioctl_abs { ls_x.min } else { 0 };
        let rs_default_max = if any_ioctl_abs { ls_x.max } else { 65535 };
        let rs_x = abs_z_hw
            .map(|i| AxisScale {
                min: i.minimum,
                max: i.maximum,
            })
            .unwrap_or(AxisScale {
                min: rs_default_min,
                max: rs_default_max,
            });
        let rs_y = abs_rz_hw
            .map(|i| AxisScale {
                min: i.minimum,
                max: i.maximum,
            })
            .unwrap_or(rs_x);
        let trig_default = AxisScale { min: 0, max: 1023 };
        let brake_sc = abs_brake_hw
            .map(|i| AxisScale {
                min: i.minimum,
                max: i.maximum,
            })
            .or_else(|| {
                abs_gas_hw.map(|i| AxisScale {
                    min: i.minimum,
                    max: i.maximum,
                })
            })
            .unwrap_or(trig_default);
        let gas_sc = abs_gas_hw
            .map(|i| AxisScale {
                min: i.minimum,
                max: i.maximum,
            })
            .unwrap_or(brake_sc);
        EvdevWatchCalibration {
            ls_x,
            ls_y,
            rs_x,
            rs_y,
            abs_z: brake_sc,
            abs_rz: gas_sc,
            abs_brake: brake_sc,
            abs_gas: gas_sc,
            triggers_on_gas_brake: true,
        }
    } else {
        let rs_x = abs_rx_hw
            .map(|i| AxisScale {
                min: i.minimum,
                max: i.maximum,
            })
            .unwrap_or(ls_x);
        let rs_y = abs_ry_hw
            .map(|i| AxisScale {
                min: i.minimum,
                max: i.maximum,
            })
            .unwrap_or(rs_x);
        let fallback_trig = abs_z_hw
            .or(abs_brake_hw)
            .or(abs_rz_hw)
            .or(abs_gas_hw)
            .map(|i| AxisScale {
                min: i.minimum,
                max: i.maximum,
            })
            .unwrap_or(AxisScale { min: 0, max: 255 });
        let z_sc = abs_z_hw
            .map(|i| AxisScale {
                min: i.minimum,
                max: i.maximum,
            })
            .unwrap_or(fallback_trig);
        let rz_sc = abs_rz_hw
            .map(|i| AxisScale {
                min: i.minimum,
                max: i.maximum,
            })
            .unwrap_or(z_sc);
        let brake_sc = abs_brake_hw
            .map(|i| AxisScale {
                min: i.minimum,
                max: i.maximum,
            })
            .unwrap_or(fallback_trig);
        let gas_sc = abs_gas_hw
            .map(|i| AxisScale {
                min: i.minimum,
                max: i.maximum,
            })
            .unwrap_or(brake_sc);
        EvdevWatchCalibration {
            ls_x,
            ls_y,
            rs_x,
            rs_y,
            abs_z: z_sc,
            abs_rz: rz_sc,
            abs_brake: brake_sc,
            abs_gas: gas_sc,
            triggers_on_gas_brake: false,
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn resync_evdev_state_after_drop<FAbs>(
    working: &mut HidLiveState,
    hat_mask: &mut u32,
    key_buttons: &mut u32,
    l2_analog_active: &mut bool,
    r2_analog_active: &mut bool,
    controller_kind: &str,
    cal: &EvdevWatchCalibration,
    mut query_abs: FAbs,
    key_bitmap: Option<&[u8; 96]>,
) where
    FAbs: FnMut(u16) -> Option<(i32, i32, i32)>,
{
    let rx_info = query_abs(ABS_RX_U16);
    let ry_info = query_abs(ABS_RY_U16);
    let z_info = query_abs(ABS_Z_U16);
    let rz_info = query_abs(ABS_RZ_U16);
    let brake_info = query_abs(ABS_BRAKE_U16);
    let gas_info = query_abs(ABS_GAS_U16);

    let effective_triggers_on_gas_brake = if rx_info.is_some()
        || ry_info.is_some()
        || z_info.is_some()
        || rz_info.is_some()
        || brake_info.is_some()
        || gas_info.is_some()
    {
        let has_rx = rx_info.is_some();
        let has_gas_brake = brake_info.is_some() || gas_info.is_some();
        cal.triggers_on_gas_brake || (!has_rx && has_gas_brake)
    } else {
        cal.triggers_on_gas_brake
    };

    if let Some((val, min, max)) = query_abs(ABS_X_U16) {
        working.ls_x_step = AxisScale { min, max }.stick_step(val);
    }
    if let Some((val, min, max)) = query_abs(ABS_Y_U16) {
        working.ls_y_step = AxisScale { min, max }.stick_step(val);
    }
    if effective_triggers_on_gas_brake {
        if let Some((val, min, max)) = z_info {
            working.rs_x_step = AxisScale { min, max }.stick_step(val);
        }
        if let Some((val, min, max)) = rz_info {
            working.rs_y_step = AxisScale { min, max }.stick_step(val);
        }
    } else {
        if let Some((val, min, max)) = rx_info {
            working.rs_x_step = AxisScale { min, max }.stick_step(val);
        }
        if let Some((val, min, max)) = ry_info {
            working.rs_y_step = AxisScale { min, max }.stick_step(val);
        }
    }

    if let Some((val, _min, _max)) = query_abs(ABS_HAT0X_U16) {
        *hat_mask &= !(BTN_DL | BTN_DR);
        if val < 0 {
            *hat_mask |= BTN_DL;
        } else if val > 0 {
            *hat_mask |= BTN_DR;
        }
    }
    if let Some((val, _min, _max)) = query_abs(ABS_HAT0Y_U16) {
        *hat_mask &= !(BTN_DU | BTN_DD);
        if val < 0 {
            *hat_mask |= BTN_DU;
        } else if val > 0 {
            *hat_mask |= BTN_DD;
        }
    }

    let mut analog_l2: Option<u8> = None;
    let mut analog_r2: Option<u8> = None;
    if effective_triggers_on_gas_brake {
        if let Some((val, min, max)) = brake_info {
            analog_l2 = Some(AxisScale { min, max }.trigger_pct(val));
        }
        if let Some((val, min, max)) = gas_info {
            analog_r2 = Some(AxisScale { min, max }.trigger_pct(val));
        }
    } else {
        for info in [z_info, brake_info].into_iter().flatten() {
            let (val, min, max) = info;
            let pct = AxisScale { min, max }.trigger_pct(val);
            analog_l2 = Some(analog_l2.map_or(pct, |prev| prev.max(pct)));
        }
        for info in [rz_info, gas_info].into_iter().flatten() {
            let (val, min, max) = info;
            let pct = AxisScale { min, max }.trigger_pct(val);
            analog_r2 = Some(analog_r2.map_or(pct, |prev| prev.max(pct)));
        }
    }

    if let Some(kbits) = key_bitmap {
        let mut agg_kb: u32 = 0;
        let mut tl2_on = false;
        let mut tr2_on = false;
        for kcode in 0u16..=0x2ffu16 {
            let idx = (kcode as usize) / 8;
            let bit = (kcode as usize) % 8;
            if ((kbits[idx] >> bit) & 1) != 0 {
                let mut probe_st = HidLiveState::default();
                let (mut ph, mut pk) = (0u32, 0u32);
                apply_evdev_event_with_cal(
                    &mut probe_st,
                    &mut ph,
                    &mut pk,
                    controller_kind,
                    EV_KEY_U16,
                    kcode,
                    1,
                    cal,
                );
                agg_kb |= pk;
                if probe_st.l2_pct > 0 {
                    tl2_on = true;
                }
                if probe_st.r2_pct > 0 {
                    tr2_on = true;
                }
            }
        }
        *key_buttons = agg_kb;
        match analog_l2 {
            Some(pct) => {
                *l2_analog_active = pct > 0;
                working.l2_pct = if pct > 0 {
                    pct
                } else if tl2_on {
                    100
                } else {
                    0
                };
            }
            None => {
                if tl2_on {
                    *l2_analog_active = false;
                    working.l2_pct = 100;
                } else if !*l2_analog_active {
                    working.l2_pct = 0;
                }
            }
        }
        match analog_r2 {
            Some(pct) => {
                *r2_analog_active = pct > 0;
                working.r2_pct = if pct > 0 {
                    pct
                } else if tr2_on {
                    100
                } else {
                    0
                };
            }
            None => {
                if tr2_on {
                    *r2_analog_active = false;
                    working.r2_pct = 100;
                } else if !*r2_analog_active {
                    working.r2_pct = 0;
                }
            }
        }
    } else {
        if let Some(pct) = analog_l2 {
            *l2_analog_active = pct > 0;
            working.l2_pct = pct;
        }
        if let Some(pct) = analog_r2 {
            *r2_analog_active = pct > 0;
            working.r2_pct = pct;
        }
    }
    working.buttons = *key_buttons | *hat_mask;
}

pub fn apply_evdev_event_for_kind(
    state: &mut HidLiveState,
    hat_mask: &mut u32,
    key_buttons: &mut u32,
    controller_kind: &str,
    ev_type: u16,
    code: u16,
    value: i32,
    stick_scale: AxisScale,
    trig_scale: AxisScale,
) -> bool {
    let cal = EvdevWatchCalibration::from_scales(stick_scale, trig_scale, false);
    apply_evdev_event_with_cal(
        state,
        hat_mask,
        key_buttons,
        controller_kind,
        ev_type,
        code,
        value,
        &cal,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn apply_evdev_event_with_cal(
    state: &mut HidLiveState,
    hat_mask: &mut u32,
    key_buttons: &mut u32,
    controller_kind: &str,
    ev_type: u16,
    code: u16,
    value: i32,
    cal: &EvdevWatchCalibration,
) -> bool {
    if ev_type == EV_KEY_U16 {
        let pressed = value != 0;
        let is_ps = matches!(controller_kind, "dualsense" | "dualshock");
        let is_handheld = controller_kind == "handheld_pc";
        let bit = match code {
            BTN_SOUTH_U16 => BTN_A,
            BTN_EAST_U16 => BTN_B,
            // Linux hid-playstation reports positional codes (BTN_NORTH=Triangle->BTN_Y, BTN_WEST=Square->BTN_X);
            // standard Linux input-event-codes.h defines BTN_X = BTN_NORTH (0x133) and BTN_Y = BTN_WEST (0x134).
            BTN_NORTH_U16 => if is_ps { BTN_Y } else { BTN_X },
            BTN_WEST_U16 => if is_ps { BTN_X } else { BTN_Y },
            BTN_TL_U16 => BTN_L1,
            BTN_TR_U16 => BTN_R1,
            BTN_SELECT_U16 => BTN_VIEW,
            BTN_START_U16 => BTN_MENU,
            BTN_MODE_U16 => BTN_STEAM,
            BTN_THUMBL_U16 => BTN_L3,
            BTN_THUMBR_U16 => BTN_R3,
            BTN_DPAD_UP_U16 => BTN_DU,
            BTN_DPAD_DOWN_U16 => BTN_DD,
            BTN_DPAD_LEFT_U16 => BTN_DL,
            BTN_DPAD_RIGHT_U16 => BTN_DR,
            BTN_TRIGGER_HAPPY1_U16 | BTN_GEAR_DOWN_U16 => BTN_L4,
            BTN_C_U16 if is_handheld => BTN_L4,
            BTN_TRIGGER_HAPPY2_U16 | BTN_GEAR_UP_U16 => BTN_R4,
            BTN_Z_U16 if is_handheld => BTN_R4,
            BTN_Z_U16 if controller_kind == "generic_no_share" => 0,
            BTN_Z_U16 => BTN_SHARE,
            KEY_RECORD_U16 | KEY_SYSRQ_U16 => BTN_SHARE,
            BTN_TRIGGER_HAPPY3_U16 => BTN_L5,
            BTN_TRIGGER_HAPPY4_U16 => BTN_R5,
            BTN_TRIGGER_HAPPY5_U16 => BTN_QAM,
            BTN_TL2_U16 => {
                state.l2_pct = if pressed { 100 } else { 0 };
                0
            }
            BTN_TR2_U16 => {
                state.r2_pct = if pressed { 100 } else { 0 };
                0
            }
            _ => 0,
        };
        if bit != 0 {
            if pressed {
                *key_buttons |= bit;
            } else {
                *key_buttons &= !bit;
            }
            state.buttons = *key_buttons | *hat_mask;
        }
        return false;
    }
    if ev_type == EV_ABS_U16 {
        match code {
            ABS_X_U16 => state.ls_x_step = cal.ls_x.stick_step(value),
            ABS_Y_U16 => state.ls_y_step = cal.ls_y.stick_step(value),
            ABS_RX_U16 => state.rs_x_step = cal.rs_x.stick_step(value),
            ABS_RY_U16 => state.rs_y_step = cal.rs_y.stick_step(value),
            ABS_Z_U16 => {
                if cal.triggers_on_gas_brake {
                    state.rs_x_step = cal.rs_x.stick_step(value);
                } else {
                    state.l2_pct = cal.abs_z.trigger_pct(value);
                }
            }
            ABS_RZ_U16 => {
                if cal.triggers_on_gas_brake {
                    state.rs_y_step = cal.rs_y.stick_step(value);
                } else {
                    state.r2_pct = cal.abs_rz.trigger_pct(value);
                }
            }
            ABS_BRAKE_U16 => state.l2_pct = cal.abs_brake.trigger_pct(value),
            ABS_GAS_U16 => state.r2_pct = cal.abs_gas.trigger_pct(value),
            ABS_HAT0X_U16 => {
                *hat_mask &= !(BTN_DL | BTN_DR);
                if value < 0 {
                    *hat_mask |= BTN_DL;
                } else if value > 0 {
                    *hat_mask |= BTN_DR;
                }
                state.buttons = *key_buttons | *hat_mask;
            }
            ABS_HAT0Y_U16 => {
                *hat_mask &= !(BTN_DU | BTN_DD);
                if value < 0 {
                    *hat_mask |= BTN_DU;
                } else if value > 0 {
                    *hat_mask |= BTN_DD;
                }
                state.buttons = *key_buttons | *hat_mask;
            }
            _ => {}
        }
        return false;
    }
    ev_type == EV_SYN_U16 && code == SYN_REPORT_U16
}

pub fn run_evdev_watch_loop(
    device_path: &Path,
    stop: &AtomicBool,
    emit: &(dyn Fn(Value) + Send + Sync),
) {
    run_evdev_watch_loop_for_device(device_path, None, "generic", stop, false, emit);
}

fn run_evdev_watch_loop_for_device(
    device_path: &Path,
    sys_root: Option<&Path>,
    controller_kind: &str,
    stop: &AtomicBool,
    is_xbox_ally: bool,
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
    let cal = probe_evdev_watch_calibration(fd, sys_root, device_path);
    let mut working = HidLiveState::default();
    let mut committed = HidLiveState::default();
    let mut last_emitted = HidLiveState::default();
    let mut hat_mask: u32 = 0;
    let mut key_buttons: u32 = 0;
    let mut committed_hat: u32 = 0;
    let mut committed_keys: u32 = 0;
    let mut working_l2_analog = false;
    let mut working_r2_analog = false;
    let mut committed_l2_analog = false;
    let mut committed_r2_analog = false;
    let mut dropped = false;
    let mut last_activity = Instant::now();
    // x86_64 Linux input_event is 24 bytes: tv_sec(8) + tv_usec(8) + type(2) + code(2) + value(4)
    let mut buf = [0u8; 24 * 32];
    let mut carry = 0usize;

    while !stop.load(Ordering::Acquire) {
        let mut pfd = libc::pollfd {
            fd,
            events: libc::POLLIN,
            revents: 0,
        };
        // SAFETY: pfd points to a valid pollfd on stack.
        let rc = unsafe { libc::poll(&mut pfd, 1, POLL_MS) };
        if rc < 0 {
            if std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            break;
        }
        if rc > 0 && (pfd.revents & (libc::POLLERR | libc::POLLNVAL)) != 0 {
            break;
        }
        let mut eof = false;
        let mut saw_syn = false;
        if rc > 0 && (pfd.revents & libc::POLLIN) != 0 {
            loop {
                match file.read(&mut buf[carry..]) {
                    Ok(0) => {
                        eof = true;
                        break;
                    }
                    Ok(n) => {
                        let total = carry + n;
                        let full = (total / 24) * 24;
                        for chunk in buf[..full].chunks_exact(24) {
                            let ev_type = u16::from_le_bytes([chunk[16], chunk[17]]);
                            let code = u16::from_le_bytes([chunk[18], chunk[19]]);
                            let value = i32::from_le_bytes([chunk[20], chunk[21], chunk[22], chunk[23]]);
                            if ev_type == EV_SYN_U16 && code == 0x03 {
                                dropped = true;
                                working = committed;
                                hat_mask = committed_hat;
                                key_buttons = committed_keys;
                                working_l2_analog = committed_l2_analog;
                                working_r2_analog = committed_r2_analog;
                                continue;
                            }
                            if dropped {
                                if ev_type == EV_SYN_U16 && code == SYN_REPORT_U16 {
                                    const EVIOCGKEY_96_HW: libc::Ioctl =
                                        ((2u32 << 30) | (96u32 << 16) | (0x45u32 << 8) | 0x18)
                                            as libc::Ioctl;
                                    let mut kbits = [0u8; 96];
                                    // SAFETY: fd is a valid open descriptor and kbits is a 96-byte stack buffer matching EVIOCGKEY(96).
                                    let krc = unsafe { libc::ioctl(fd, EVIOCGKEY_96_HW, kbits.as_mut_ptr()) };
                                    resync_evdev_state_after_drop(
                                        &mut working,
                                        &mut hat_mask,
                                        &mut key_buttons,
                                        &mut working_l2_analog,
                                        &mut working_r2_analog,
                                        controller_kind,
                                        &cal,
                                        |axis| {
                                            read_abs_info_hw(fd, axis)
                                                .map(|i| (i.value, i.minimum, i.maximum))
                                        },
                                        if krc >= 0 { Some(&kbits) } else { None },
                                    );
                                    committed = working;
                                    committed_hat = hat_mask;
                                    committed_keys = key_buttons;
                                    committed_l2_analog = working_l2_analog;
                                    committed_r2_analog = working_r2_analog;
                                    dropped = false;
                                    saw_syn = true;
                                }
                                continue;
                            }
                            if ev_type == EV_ABS_U16 {
                                match code {
                                    ABS_Z_U16 if !cal.triggers_on_gas_brake => {
                                        working_l2_analog = cal.abs_z.trigger_pct(value) > 0;
                                    }
                                    ABS_BRAKE_U16 => {
                                        working_l2_analog = cal.abs_brake.trigger_pct(value) > 0;
                                    }
                                    ABS_RZ_U16 if !cal.triggers_on_gas_brake => {
                                        working_r2_analog = cal.abs_rz.trigger_pct(value) > 0;
                                    }
                                    ABS_GAS_U16 => {
                                        working_r2_analog = cal.abs_gas.trigger_pct(value) > 0;
                                    }
                                    _ => {}
                                }
                            } else if ev_type == EV_KEY_U16 {
                                match code {
                                    BTN_TL2_U16 => working_l2_analog = false,
                                    BTN_TR2_U16 => working_r2_analog = false,
                                    _ => {}
                                }
                            }
                            if apply_evdev_event_with_cal(
                                &mut working,
                                &mut hat_mask,
                                &mut key_buttons,
                                controller_kind,
                                ev_type,
                                code,
                                value,
                                &cal,
                            ) {
                                committed = working;
                                committed_hat = hat_mask;
                                committed_keys = key_buttons;
                                committed_l2_analog = working_l2_analog;
                                committed_r2_analog = working_r2_analog;
                                saw_syn = true;
                            }
                        }
                        carry = total - full;
                        if carry > 0 {
                            buf.copy_within(full..total, 0);
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => return,
                }
            }
        }
        if rc > 0 && (pfd.revents & libc::POLLHUP) != 0 {
            eof = true;
        }
        if saw_syn {
            let mut folded = committed;
            folded.buttons = fold_xbox_ally_cc_chord(committed.buttons, is_xbox_ally);
            if folded != last_emitted {
                emit(folded.to_json());
                last_emitted = folded;
                last_activity = Instant::now();
            }
        }
        if eof {
            if last_emitted != HidLiveState::default() {
                emit(HidLiveState::default().to_json());
            }
            return;
        }
        if !stop.load(Ordering::Acquire) {
            let engaged = last_emitted != HidLiveState::default();
            let pace = if engaged || last_activity.elapsed() < IDLE_BACKOFF_AFTER {
                ACTIVE_PACE
            } else {
                IDLE_PACE
            };
            thread::sleep(pace);
        }
    }
    if last_emitted != HidLiveState::default() {
        emit(HidLiveState::default().to_json());
    }
}

pub struct HidWatchService {
    sys_root: PathBuf,
    dev_root: PathBuf,
    epoch: Instant,
    stop: Arc<AtomicBool>,
    haptics: Arc<AtomicBool>,
    suppress_until_ms: Arc<AtomicU64>,
    gate: Arc<(Mutex<()>, Condvar)>,
    worker: Mutex<Option<(bool, JoinHandle<()>)>>,
}

impl HidWatchService {
    pub fn new(sys_root: PathBuf, dev_root: PathBuf) -> Self {
        Self {
            sys_root,
            dev_root,
            epoch: Instant::now(),
            stop: Arc::new(AtomicBool::new(true)),
            haptics: Arc::new(AtomicBool::new(true)),
            suppress_until_ms: Arc::new(AtomicU64::new(0)),
            gate: Arc::new((Mutex::new(()), Condvar::new())),
            worker: Mutex::new(None),
        }
    }

    pub fn suppress_haptics_for(&self, duration: Duration) {
        let now_ms = self.epoch.elapsed().as_millis() as u64;
        let until_ms = now_ms.saturating_add(duration.as_millis() as u64);
        self.suppress_until_ms.fetch_max(until_ms, Ordering::AcqRel);
    }

    pub fn is_haptics_suppressed(&self) -> bool {
        (self.epoch.elapsed().as_millis() as u64) < self.suppress_until_ms.load(Ordering::Acquire)
    }

    pub fn set_enabled(
        &self,
        enabled: bool,
        haptics: Option<bool>,
        emit: Arc<dyn Fn(Value) + Send + Sync>,
    ) -> Value {
        if let Some(h) = haptics {
            self.haptics.store(h, Ordering::Release);
        }
        let haptics_on = self.haptics.load(Ordering::Acquire);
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
            return json!({
                "enabled": false,
                "available": find_deck_hidraw(&self.sys_root, &self.dev_root).is_some() || find_evdev_gamepad(&self.sys_root, &self.dev_root).is_some(),
                "haptics": haptics_on,
            });
        }
        if let Some((true, ref handle)) = *slot {
            if !handle.is_finished() {
                return json!({ "enabled": true, "available": true, "haptics": haptics_on });
            }
            if let Some((_, old)) = slot.take() {
                let _ = old.join();
            }
        }
        let target = if let Some(p) = find_deck_hidraw(&self.sys_root, &self.dev_root) {
            Some((true, p))
        } else {
            find_evdev_gamepad(&self.sys_root, &self.dev_root).map(|p| (false, p))
        };
        let Some((is_deck_raw, dev_path)) = target else {
            return json!({ "enabled": false, "available": false, "haptics": haptics_on });
        };
        self.stop.store(false, Ordering::Release);
        let stop = self.stop.clone();
        let haptics_flag = self.haptics.clone();
        let is_xbox_ally = matches!(
            crate::device_registry::resolve_device_spec(&self.sys_root).id,
            crate::device_registry::DeviceId::RogXboxAllyX
                | crate::device_registry::DeviceId::RogXboxAlly
        );
        let evdev_kind = if is_deck_raw {
            String::new()
        } else {
            detect_evdev_controller_kind(&self.sys_root, &dev_path)
        };
        let is_xbox_ally_evdev = is_xbox_ally && evdev_kind == "handheld_pc";
        let sys_root_cl = self.sys_root.clone();
        let epoch = self.epoch;
        let suppress_until = self.suppress_until_ms.clone();
        let handle = thread::spawn(move || {
            if is_deck_raw {
                run_watch_loop_guarded(
                    &dev_path,
                    &stop,
                    is_xbox_ally,
                    &|| {
                        haptics_flag.load(Ordering::Acquire)
                            && (epoch.elapsed().as_millis() as u64) >= suppress_until.load(Ordering::Acquire)
                    },
                    &*emit,
                );
            } else {
                run_evdev_watch_loop_for_device(
                    &dev_path,
                    Some(&sys_root_cl),
                    &evdev_kind,
                    &stop,
                    is_xbox_ally_evdev,
                    &*emit,
                );
            }
        });
        *slot = Some((true, handle));
        json!({ "enabled": true, "available": true, "haptics": haptics_on })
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evdev_kind_and_key_parity_preserve_playstation_and_handheld_extensions() {
        let stick = AxisScale { min: -32768, max: 32767 };
        let trig = AxisScale { min: 0, max: 255 };
        for ps_kind in ["dualsense", "dualshock"] {
            let mut st_n = HidLiveState::default();
            let (mut hat, mut kb) = (0u32, 0u32);
            apply_evdev_event_for_kind(&mut st_n, &mut hat, &mut kb, ps_kind, EV_KEY_U16, BTN_NORTH_U16, 1, stick, trig);
            assert_eq!(st_n.buttons, BTN_Y);

            let mut st_w = HidLiveState::default();
            let (mut hat2, mut kb2) = (0u32, 0u32);
            apply_evdev_event_for_kind(&mut st_w, &mut hat2, &mut kb2, ps_kind, EV_KEY_U16, BTN_WEST_U16, 1, stick, trig);
            assert_eq!(st_w.buttons, BTN_X);
        }

        for (code, exp) in [
            (BTN_NORTH_U16, BTN_X),
            (BTN_WEST_U16, BTN_Y),
            (BTN_C_U16, BTN_L4),
            (BTN_Z_U16, BTN_R4),
            (BTN_GEAR_DOWN_U16, BTN_L4),
            (BTN_GEAR_UP_U16, BTN_R4),
            (BTN_TRIGGER_HAPPY3_U16, BTN_L5),
            (BTN_TRIGGER_HAPPY4_U16, BTN_R5),
            (BTN_TRIGGER_HAPPY5_U16, BTN_QAM),
            (KEY_RECORD_U16, BTN_SHARE),
            (KEY_SYSRQ_U16, BTN_SHARE),
        ] {
            let mut st = HidLiveState::default();
            let (mut hat, mut kb) = (0u32, 0u32);
            apply_evdev_event_for_kind(&mut st, &mut hat, &mut kb, "handheld_pc", EV_KEY_U16, code, 1, stick, trig);
            assert_eq!(st.buttons, exp, "handheld_pc code {code:#x}");
        }
    }

    #[test]
    fn c5_03_syn_dropped_preserves_and_resyncs_analog_triggers_sticks_hats_and_key_aliases() {
        use std::ffi::CString;
        use std::io::Write;
        use std::os::unix::ffi::OsStrExt;

        let stick = AxisScale { min: -32768, max: 32767 };
        let trig = AxisScale { min: 0, max: 255 };
        let std_cal = EvdevWatchCalibration::from_scales(stick, trig, false);

        // 1. Exact Astra C5-03 counterexample with controlled EVIOCGABS + EVIOCGKEY:
        //    Held L2=128/255 (50%), R2=64/255 (25%), KEY_RECORD down (0x800000), zero digital TL2/TR2 bits in EVIOCGKEY.
        let mut working = HidLiveState {
            buttons: BTN_SHARE,
            l2_pct: 50,
            r2_pct: 25,
            ..HidLiveState::default()
        };
        let mut hat_mask = 0u32;
        let mut key_buttons = BTN_SHARE;
        let mut l2_analog = true;
        let mut r2_analog = true;
        let mut kbits = [0u8; 96];
        kbits[(KEY_RECORD_U16 as usize) / 8] |= 1u8 << ((KEY_RECORD_U16 as usize) % 8);

        resync_evdev_state_after_drop(
            &mut working,
            &mut hat_mask,
            &mut key_buttons,
            &mut l2_analog,
            &mut r2_analog,
            "generic",
            &std_cal,
            |axis| match axis {
                ABS_Z_U16 => Some((128, 0, 255)),
                ABS_RZ_U16 => Some((64, 0, 255)),
                _ => None,
            },
            Some(&kbits),
        );
        assert_eq!(working.l2_pct, 50, "L2 128/255 must stay 50% after SYN_DROPPED recovery");
        assert_eq!(working.r2_pct, 25, "R2 64/255 must stay 25% after SYN_DROPPED recovery");
        assert_eq!(working.buttons, BTN_SHARE, "KEY_RECORD alias must recover BTN_SHARE");

        // Subsequent independent BTN_SOUTH press -> SYN_REPORT must retain L2=50%, R2=25%, buttons=0x800001
        apply_evdev_event_for_kind(
            &mut working,
            &mut hat_mask,
            &mut key_buttons,
            "generic",
            EV_KEY_U16,
            BTN_SOUTH_U16,
            1,
            stick,
            trig,
        );
        assert_eq!(working.l2_pct, 50);
        assert_eq!(working.r2_pct, 25);
        assert_eq!(working.buttons, BTN_SHARE | BTN_A);

        // 2. When physical analog triggers are released during SYN_DROPPED (EVIOCGABS -> 0/255), recovery clears them to 0%
        resync_evdev_state_after_drop(
            &mut working,
            &mut hat_mask,
            &mut key_buttons,
            &mut l2_analog,
            &mut r2_analog,
            "generic",
            &std_cal,
            |axis| match axis {
                ABS_Z_U16 => Some((0, 0, 255)),
                ABS_RZ_U16 => Some((0, 0, 255)),
                _ => None,
            },
            Some(&[0u8; 96]),
        );
        assert_eq!(working.l2_pct, 0);
        assert_eq!(working.r2_pct, 0);
        assert_eq!(working.buttons, 0);
        assert!(!l2_analog && !r2_analog);

        // 3. ABS_BRAKE / ABS_GAS (0..1023) + hat + stick resync AND FIFO fallback when EVIOCGABS is unavailable (ENOTTY -> None)
        resync_evdev_state_after_drop(
            &mut working,
            &mut hat_mask,
            &mut key_buttons,
            &mut l2_analog,
            &mut r2_analog,
            "generic",
            &std_cal,
            |axis| match axis {
                ABS_X_U16 => Some((32767, -32768, 32767)),
                ABS_BRAKE_U16 => Some((512, 0, 1023)),
                ABS_GAS_U16 => Some((256, 0, 1023)),
                ABS_HAT0Y_U16 => Some((-1, -1, 1)),
                _ => None,
            },
            Some(&kbits),
        );
        assert_eq!(working.ls_x_step, 12);
        assert_eq!(working.l2_pct, 50);
        assert_eq!(working.r2_pct, 25);
        assert_eq!(working.buttons, BTN_SHARE | BTN_DU);

        // When EVIOCGABS returns None (e.g. FIFO fd with only EVIOCGKEY), active analog trigger must NOT be zeroed by digital bitmap
        resync_evdev_state_after_drop(
            &mut working,
            &mut hat_mask,
            &mut key_buttons,
            &mut l2_analog,
            &mut r2_analog,
            "generic",
            &std_cal,
            |_| None,
            Some(&kbits),
        );
        assert_eq!(working.l2_pct, 50);
        assert_eq!(working.r2_pct, 25);

        // Pure digital BTN_TL2/BTN_TR2 device (l2_analog=false): digital bitmap cleanly sets 100% and clears to 0%
        let mut dig_st = HidLiveState { l2_pct: 100, ..HidLiveState::default() };
        let (mut dh, mut dk, mut dla, mut dra) = (0u32, 0u32, false, false);
        resync_evdev_state_after_drop(&mut dig_st, &mut dh, &mut dk, &mut dla, &mut dra, "generic", &std_cal, |_| None, Some(&[0u8; 96]));
        assert_eq!(dig_st.l2_pct, 0);

        // 4. Live HidWatchService FIFO stream: committed L2=50%, R2=25%, KEY_RECORD -> SYN_DROPPED -> uncommitted noise -> SYN_REPORT -> BTN_SOUTH
        let root = std::env::temp_dir().join(format!("pt_c5_03_live_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let sys = root.join("sys");
        let dev = root.join("dev");
        let d = sys.join("class/input/event11/device");
        fs::create_dir_all(d.join("id")).unwrap();
        fs::create_dir_all(d.join("capabilities")).unwrap();
        fs::create_dir_all(dev.join("input")).unwrap();
        fs::write(d.join("name"), "8BitDo Pro 2\n").unwrap();
        fs::write(d.join("id/vendor"), "2dc8\n").unwrap();
        fs::write(d.join("id/product"), "6003\n").unwrap();
        fs::write(d.join("id/bustype"), "0003\n").unwrap();
        fs::write(d.join("capabilities/ev"), "b\n").unwrap();
        fs::write(d.join("capabilities/abs"), "3003f\n").unwrap();
        fs::write(d.join("capabilities/key"), "7fdb000000000000 0 8000000000 0 0\n").unwrap();
        let fifo = dev.join("input/event11");
        let c_fifo = CString::new(fifo.as_os_str().as_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(c_fifo.as_ptr(), 0o600) }, 0);
        let mut rw = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&fifo).unwrap();

        let mk_ev = |et: u16, cd: u16, vl: i32| -> [u8; 24] {
            let mut p = [0u8; 24];
            p[16..18].copy_from_slice(&et.to_le_bytes());
            p[18..20].copy_from_slice(&cd.to_le_bytes());
            p[20..24].copy_from_slice(&vl.to_le_bytes());
            p
        };

        let svc = HidWatchService::new(sys, dev);
        let frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let f_cl = frames.clone();
        svc.set_enabled(true, Some(false), Arc::new(move |v| f_cl.lock().unwrap().push(v)));

        let mut p1 = Vec::new();
        p1.extend_from_slice(&mk_ev(EV_ABS_U16, ABS_Z_U16, 128));
        p1.extend_from_slice(&mk_ev(EV_ABS_U16, ABS_RZ_U16, 64));
        p1.extend_from_slice(&mk_ev(EV_KEY_U16, KEY_RECORD_U16, 1));
        p1.extend_from_slice(&mk_ev(EV_SYN_U16, SYN_REPORT_U16, 0));
        rw.write_all(&p1).unwrap();

        let deadline = Instant::now() + Duration::from_millis(300);
        let mut got1 = None;
        while Instant::now() < deadline {
            if let Some(v) = frames.lock().unwrap().iter().find(|v| v["buttons"].as_u64() == Some(BTN_SHARE as u64)).cloned() {
                got1 = Some(v);
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        let f1 = got1.expect("live frame 1");
        assert_eq!(f1["l2"].as_u64(), Some(50));
        assert_eq!(f1["r2"].as_u64(), Some(25));

        frames.lock().unwrap().clear();
        let mut p2 = Vec::new();
        // Uncommitted half-frame then SYN_DROPPED -> discarded -> SYN_REPORT -> independent BTN_SOUTH press -> SYN_REPORT
        p2.extend_from_slice(&mk_ev(EV_ABS_U16, ABS_Z_U16, 0));
        p2.extend_from_slice(&mk_ev(EV_SYN_U16, 0x03, 0));
        p2.extend_from_slice(&mk_ev(EV_KEY_U16, BTN_EAST_U16, 1));
        p2.extend_from_slice(&mk_ev(EV_SYN_U16, SYN_REPORT_U16, 0));
        p2.extend_from_slice(&mk_ev(EV_KEY_U16, BTN_SOUTH_U16, 1));
        p2.extend_from_slice(&mk_ev(EV_SYN_U16, SYN_REPORT_U16, 0));
        rw.write_all(&p2).unwrap();

        let deadline2 = Instant::now() + Duration::from_millis(300);
        let mut got2 = None;
        while Instant::now() < deadline2 {
            if let Some(v) = frames.lock().unwrap().iter().find(|v| v["buttons"].as_u64() == Some((BTN_SHARE | BTN_A) as u64)).cloned() {
                got2 = Some(v);
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        let f2 = got2.expect("live frame 2 after SYN_DROPPED + A");
        svc.close();
        assert_eq!(f2["l2"].as_u64(), Some(50), "live SYN_DROPPED must preserve held L2=50%");
        assert_eq!(f2["r2"].as_u64(), Some(25), "live SYN_DROPPED must preserve held R2=25%");
        let _ = fs::remove_dir_all(&root);

        // 5. Xbox BLE (045e:0b13, !has_rx && has_gas_brake):
        //    ABS_Z (0..65535) & ABS_RZ (0..65535) = right stick (centered at 32768),
        //    ABS_BRAKE (0..1023) & ABS_GAS (0..1023) = L2 / R2 analog triggers.
        let xbox_ble_cal = EvdevWatchCalibration {
            ls_x: AxisScale { min: 0, max: 65535 },
            ls_y: AxisScale { min: 0, max: 65535 },
            rs_x: AxisScale { min: 0, max: 65535 },
            rs_y: AxisScale { min: 0, max: 65535 },
            abs_z: AxisScale { min: 0, max: 1023 },
            abs_rz: AxisScale { min: 0, max: 1023 },
            abs_brake: AxisScale { min: 0, max: 1023 },
            abs_gas: AxisScale { min: 0, max: 1023 },
            triggers_on_gas_brake: true,
        };
        let mut xst = HidLiveState::default();
        let (mut xhat, mut xkb, mut xl2a, mut xr2a) = (0u32, 0u32, false, false);
        // Live reports: centered right stick (32768/65535) must NOT produce trigger pressure,
        // while ABS_BRAKE=512/1023 -> 50% and ABS_GAS=256/1023 -> 25% must NOT be crushed by 65535 span.
        apply_evdev_event_with_cal(&mut xst, &mut xhat, &mut xkb, "xbox", EV_ABS_U16, ABS_Z_U16, 32768, &xbox_ble_cal);
        apply_evdev_event_with_cal(&mut xst, &mut xhat, &mut xkb, "xbox", EV_ABS_U16, ABS_RZ_U16, 32768, &xbox_ble_cal);
        assert_eq!((xst.l2_pct, xst.r2_pct, xst.rs_x_step, xst.rs_y_step), (0, 0, 0, 0));
        apply_evdev_event_with_cal(&mut xst, &mut xhat, &mut xkb, "xbox", EV_ABS_U16, ABS_Z_U16, 65535, &xbox_ble_cal);
        apply_evdev_event_with_cal(&mut xst, &mut xhat, &mut xkb, "xbox", EV_ABS_U16, ABS_RZ_U16, 0, &xbox_ble_cal);
        apply_evdev_event_with_cal(&mut xst, &mut xhat, &mut xkb, "xbox", EV_ABS_U16, ABS_BRAKE_U16, 512, &xbox_ble_cal);
        apply_evdev_event_with_cal(&mut xst, &mut xhat, &mut xkb, "xbox", EV_ABS_U16, ABS_GAS_U16, 256, &xbox_ble_cal);
        assert_eq!((xst.rs_x_step, xst.rs_y_step, xst.l2_pct, xst.r2_pct), (12, -12, 50, 25));

        // SYN_DROPPED Case A: triggers held 512/1023 (50%) & 256/1023 (25%), right stick centered 32768/65535
        resync_evdev_state_after_drop(
            &mut xst,
            &mut xhat,
            &mut xkb,
            &mut xl2a,
            &mut xr2a,
            "xbox",
            &xbox_ble_cal,
            |axis| match axis {
                ABS_X_U16 => Some((32768, 0, 65535)),
                ABS_Y_U16 => Some((32768, 0, 65535)),
                ABS_Z_U16 => Some((32768, 0, 65535)),
                ABS_RZ_U16 => Some((32768, 0, 65535)),
                ABS_BRAKE_U16 => Some((512, 0, 1023)),
                ABS_GAS_U16 => Some((256, 0, 1023)),
                _ => None,
            },
            Some(&[0u8; 96]),
        );
        assert_eq!((xst.l2_pct, xst.r2_pct, xst.rs_x_step, xst.rs_y_step), (50, 25, 0, 0));

        // SYN_DROPPED Case B (Astra R6 exact counterexample): both triggers completely released (0/1023)
        // while right stick rests at center (32768/65535) -> L2/R2 must recover as 0%/0% (NEVER 50%/50%)
        // and stay 0%/0% on subsequent independent B press!
        resync_evdev_state_after_drop(
            &mut xst,
            &mut xhat,
            &mut xkb,
            &mut xl2a,
            &mut xr2a,
            "xbox",
            &xbox_ble_cal,
            |axis| match axis {
                ABS_X_U16 => Some((32768, 0, 65535)),
                ABS_Y_U16 => Some((32768, 0, 65535)),
                ABS_Z_U16 => Some((32768, 0, 65535)),
                ABS_RZ_U16 => Some((32768, 0, 65535)),
                ABS_BRAKE_U16 => Some((0, 0, 1023)),
                ABS_GAS_U16 => Some((0, 0, 1023)),
                _ => None,
            },
            Some(&[0u8; 96]),
        );
        assert_eq!((xst.l2_pct, xst.r2_pct, xst.buttons), (0, 0, 0), "released Xbox BLE triggers must stay 0%/0% after SYN_DROPPED");
        apply_evdev_event_with_cal(&mut xst, &mut xhat, &mut xkb, "xbox", EV_KEY_U16, BTN_EAST_U16, 1, &xbox_ble_cal);
        assert_eq!((xst.l2_pct, xst.r2_pct, xst.buttons), (0, 0, BTN_B));

        // Live HidWatchService FIFO stream on Xbox BLE sysfs layout (`capabilities/abs` = 30627: X,Y,Z,RZ,GAS,BRAKE,HAT0X,HAT0Y, NO RX/RY)
        let xroot = std::env::temp_dir().join(format!("pt_c5_03_xbox_ble_{}", std::process::id()));
        let _ = fs::remove_dir_all(&xroot);
        let xsys = xroot.join("sys");
        let xdev = xroot.join("dev");
        let xd = xsys.join("class/input/event12/device");
        fs::create_dir_all(xd.join("id")).unwrap();
        fs::create_dir_all(xd.join("capabilities")).unwrap();
        fs::create_dir_all(xdev.join("input")).unwrap();
        fs::write(xd.join("name"), "Xbox Wireless Controller
").unwrap();
        fs::write(xd.join("id/vendor"), "045e
").unwrap();
        fs::write(xd.join("id/product"), "0b13
").unwrap();
        fs::write(xd.join("id/bustype"), "0005
").unwrap();
        fs::write(xd.join("capabilities/ev"), "b
").unwrap();
        fs::write(xd.join("capabilities/abs"), "30627
").unwrap();
        fs::write(xd.join("capabilities/key"), "7fdb000000000000 0 0 0 0
").unwrap();
        let xfifo = xdev.join("input/event12");
        let cx_fifo = CString::new(xfifo.as_os_str().as_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(cx_fifo.as_ptr(), 0o600) }, 0);
        let mut xrw = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&xfifo).unwrap();

        let xsvc = HidWatchService::new(xsys, xdev);
        let xframes: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let xf_cl = xframes.clone();
        xsvc.set_enabled(true, Some(false), Arc::new(move |v| xf_cl.lock().unwrap().push(v)));

        // Centered right stick Z=32768, RZ=32768 + held BRAKE=512 (50%), GAS=256 (25%) + BTN_A
        let mut xp1 = Vec::new();
        xp1.extend_from_slice(&mk_ev(EV_ABS_U16, ABS_Z_U16, 32768));
        xp1.extend_from_slice(&mk_ev(EV_ABS_U16, ABS_RZ_U16, 32768));
        xp1.extend_from_slice(&mk_ev(EV_ABS_U16, ABS_BRAKE_U16, 512));
        xp1.extend_from_slice(&mk_ev(EV_ABS_U16, ABS_GAS_U16, 256));
        xp1.extend_from_slice(&mk_ev(EV_KEY_U16, BTN_SOUTH_U16, 1));
        xp1.extend_from_slice(&mk_ev(EV_SYN_U16, SYN_REPORT_U16, 0));
        xrw.write_all(&xp1).unwrap();

        let xdl1 = Instant::now() + Duration::from_millis(300);
        let mut xgot1 = None;
        while Instant::now() < xdl1 {
            if let Some(v) = xframes.lock().unwrap().iter().find(|v| v["buttons"].as_u64() == Some(BTN_A as u64)).cloned() {
                xgot1 = Some(v);
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        let xf1 = xgot1.expect("xbox ble live frame 1");
        assert_eq!((xf1["l2"].as_u64(), xf1["r2"].as_u64(), xf1["rs_x"].as_f64(), xf1["rs_y"].as_f64()), (Some(50), Some(25), Some(0.0), Some(0.0)));

        // Release triggers (BRAKE=0, GAS=0) & A=0 while right stick stays centered 32768 -> SYN_REPORT -> SYN_DROPPED -> SYN_REPORT -> press B -> SYN_REPORT
        xframes.lock().unwrap().clear();
        let mut xp2 = Vec::new();
        xp2.extend_from_slice(&mk_ev(EV_ABS_U16, ABS_BRAKE_U16, 0));
        xp2.extend_from_slice(&mk_ev(EV_ABS_U16, ABS_GAS_U16, 0));
        xp2.extend_from_slice(&mk_ev(EV_KEY_U16, BTN_SOUTH_U16, 0));
        xp2.extend_from_slice(&mk_ev(EV_SYN_U16, SYN_REPORT_U16, 0));
        xp2.extend_from_slice(&mk_ev(EV_SYN_U16, 0x03, 0));
        xp2.extend_from_slice(&mk_ev(EV_SYN_U16, SYN_REPORT_U16, 0));
        xp2.extend_from_slice(&mk_ev(EV_KEY_U16, BTN_EAST_U16, 1));
        xp2.extend_from_slice(&mk_ev(EV_SYN_U16, SYN_REPORT_U16, 0));
        xrw.write_all(&xp2).unwrap();

        let xdl2 = Instant::now() + Duration::from_millis(300);
        let mut xgot2 = None;
        while Instant::now() < xdl2 {
            if let Some(v) = xframes.lock().unwrap().iter().find(|v| v["buttons"].as_u64() == Some(BTN_B as u64)).cloned() {
                xgot2 = Some(v);
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        let xf2 = xgot2.expect("xbox ble live frame 2 after SYN_DROPPED + B");
        xsvc.close();
        assert_eq!((xf2["l2"].as_u64(), xf2["r2"].as_u64()), (Some(0), Some(0)), "Xbox BLE released triggers must stay 0%/0% after SYN_DROPPED + B");
        let _ = fs::remove_dir_all(&xroot);
    }
}
