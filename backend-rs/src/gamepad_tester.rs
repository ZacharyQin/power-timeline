use crate::{
    hid_watch::{
        BTN_A, BTN_B, BTN_DD, BTN_DL, BTN_DR, BTN_DU, BTN_L1, BTN_L3, BTN_L4, BTN_L5, BTN_LS_CAP,
        BTN_MENU, BTN_QAM, BTN_R1, BTN_R3, BTN_R4, BTN_R5, BTN_RS_CAP, BTN_STEAM, BTN_VIEW, BTN_X,
        BTN_Y, HapticKind, HapticSide, build_haptic_feature_report, find_deck_hidraw,
    },
    util,
};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, VecDeque},
    fs::{self, OpenOptions},
    io::{Read, Write},
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const POLL_TIMEOUT_MS: i32 = 50;
const EMIT_PACE: Duration = Duration::from_millis(16);
const IDLE_PACE: Duration = Duration::from_millis(120);
const IDLE_AFTER: Duration = Duration::from_millis(1500);
const POLL_WINDOW_CAP: usize = 96;
const MAX_GAP_US: u64 = 250_000;

const HID_CMD_TRIGGER_RUMBLE: u8 = 0xEB;
const HIDIOCSFEATURE_65: libc::Ioctl =
    ((3u32 << 30) | (65u32 << 16) | ((b'H' as u32) << 8) | 0x06) as libc::Ioctl;

// Linux evdev ABI constants (x86_64)
const EV_SYN: u16 = 0x00;
const EV_KEY: u16 = 0x01;
const EV_ABS: u16 = 0x03;
const EV_FF: u16 = 0x15;

const BTN_LEFT: u16 = 0x110;
const BTN_SOUTH: u16 = 0x130;
const BTN_EAST: u16 = 0x131;
const BTN_NORTH: u16 = 0x133;
const BTN_WEST: u16 = 0x134;
const BTN_TL: u16 = 0x136;
const BTN_TR: u16 = 0x137;
const BTN_TL2: u16 = 0x138;
const BTN_TR2: u16 = 0x139;
const BTN_SELECT: u16 = 0x13a;
const BTN_START: u16 = 0x13b;
const BTN_MODE: u16 = 0x13c;
const BTN_THUMBL: u16 = 0x13d;
const BTN_THUMBR: u16 = 0x13e;
const BTN_TOUCH: u16 = 0x14a;
const BTN_DPAD_UP: u16 = 0x220;
const BTN_DPAD_DOWN: u16 = 0x221;
const BTN_DPAD_LEFT: u16 = 0x222;
const BTN_DPAD_RIGHT: u16 = 0x223;
const BTN_TRIGGER_HAPPY1: u16 = 0x2c0;
const BTN_TRIGGER_HAPPY2: u16 = 0x2c1;
const BTN_TRIGGER_HAPPY3: u16 = 0x2c2;
const BTN_TRIGGER_HAPPY4: u16 = 0x2c3;

const ABS_X: u16 = 0x00;
const ABS_Y: u16 = 0x01;
const ABS_Z: u16 = 0x02;
const ABS_RX: u16 = 0x03;
const ABS_RY: u16 = 0x04;
const ABS_RZ: u16 = 0x05;
const ABS_HAT0X: u16 = 0x10;
const ABS_HAT0Y: u16 = 0x11;
const ABS_MT_POSITION_X: u16 = 0x35;
const ABS_MT_POSITION_Y: u16 = 0x36;
const FF_RUMBLE: u16 = 0x50;

const EVIOCGABS_BASE: libc::Ioctl = 0x8018_4540u32 as libc::Ioctl;
const EVIOCSFF: libc::Ioctl = 0x4030_4580u32 as libc::Ioctl;
const EVIOCRMFF: libc::Ioctl = 0x4004_4581u32 as libc::Ioctl;

// Steam Deck IMU raw scale factors (BMI260: ±2000 deg/s gyro, ±2g accel)
const DECK_GYRO_DPS_PER_LSB: f64 = 2000.0 / 32768.0;
const DECK_ACCEL_G_PER_LSB: f64 = 2.0 / 32768.0;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct RawInputEvent {
    tv_sec: i64,
    tv_usec: i64,
    kind: u16,
    code: u16,
    value: i32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct InputAbsInfo {
    value: i32,
    minimum: i32,
    maximum: i32,
    fuzz: i32,
    flat: i32,
    resolution: i32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct FfRumbleEffect {
    kind: u16,
    id: i16,
    direction: u16,
    trigger_button: u16,
    trigger_interval: u16,
    replay_length: u16,
    replay_delay: u16,
    _pad: u16,
    strong_magnitude: u16,
    weak_magnitude: u16,
    _rest: [u8; 28],
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GamepadCapabilities {
    pub sticks: bool,
    pub triggers: bool,
    pub touchpad: bool,
    pub dual_trackpads: bool,
    pub touchpad_pressure: bool,
    pub back_buttons: bool,
    pub stick_touch: bool,
    pub gyro: bool,
    pub rumble: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GamepadDevice {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub transport: String,
    pub vid: String,
    pub pid: String,
    pub capabilities: GamepadCapabilities,
    pub hidraw_path: Option<PathBuf>,
    pub evdev_main: Option<PathBuf>,
    pub evdev_touchpad: Option<PathBuf>,
    pub evdev_imu: Option<PathBuf>,
}

impl GamepadDevice {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "kind": self.kind,
            "transport": self.transport,
            "vid": self.vid,
            "pid": self.pid,
            "capabilities": {
                "sticks": self.capabilities.sticks,
                "triggers": self.capabilities.triggers,
                "touchpad": self.capabilities.touchpad,
                "dual_trackpads": self.capabilities.dual_trackpads,
                "touchpad_pressure": self.capabilities.touchpad_pressure,
                "back_buttons": self.capabilities.back_buttons,
                "stick_touch": self.capabilities.stick_touch,
                "gyro": self.capabilities.gyro,
                "rumble": self.capabilities.rumble,
            }
        })
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct PadSample {
    pub touched: bool,
    pub pressed: bool,
    pub x: f64,
    pub y: f64,
    pub pressure: f64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Vec3 {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct GamepadFrame {
    pub device_id: String,
    pub timestamp_ms: u64,
    pub buttons: u32,
    pub ls_x: f64,
    pub ls_y: f64,
    pub ls_raw_x: i32,
    pub ls_raw_y: i32,
    pub rs_x: f64,
    pub rs_y: f64,
    pub rs_raw_x: i32,
    pub rs_raw_y: i32,
    pub l2: f64,
    pub r2: f64,
    pub l2_raw: i32,
    pub r2_raw: i32,
    pub left_pad: PadSample,
    pub right_pad: PadSample,
    pub imu_available: bool,
    pub gyro: Vec3,
    pub accel: Vec3,
    pub polling_hz: f64,
    pub interval_ms: f64,
    pub jitter_ms: f64,
    pub packets: u64,
}

fn round4(v: f64) -> f64 {
    (v * 10000.0).round() / 10000.0
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

impl GamepadFrame {
    pub fn to_json(&self) -> Value {
        json!({
            "device_id": self.device_id,
            "timestamp_ms": self.timestamp_ms,
            "buttons": self.buttons,
            "ls": {
                "x": round4(self.ls_x),
                "y": round4(self.ls_y),
                "raw_x": self.ls_raw_x,
                "raw_y": self.ls_raw_y,
            },
            "rs": {
                "x": round4(self.rs_x),
                "y": round4(self.rs_y),
                "raw_x": self.rs_raw_x,
                "raw_y": self.rs_raw_y,
            },
            "triggers": {
                "l2": round4(self.l2),
                "r2": round4(self.r2),
                "l2_raw": self.l2_raw,
                "r2_raw": self.r2_raw,
            },
            "pads": {
                "left": {
                    "touched": self.left_pad.touched,
                    "pressed": self.left_pad.pressed,
                    "x": round4(self.left_pad.x),
                    "y": round4(self.left_pad.y),
                    "pressure": round4(self.left_pad.pressure),
                },
                "right": {
                    "touched": self.right_pad.touched,
                    "pressed": self.right_pad.pressed,
                    "x": round4(self.right_pad.x),
                    "y": round4(self.right_pad.y),
                    "pressure": round4(self.right_pad.pressure),
                },
            },
            "imu": {
                "available": self.imu_available,
                "gyro": { "x": round2(self.gyro.x), "y": round2(self.gyro.y), "z": round2(self.gyro.z) },
                "accel": { "x": round4(self.accel.x), "y": round4(self.accel.y), "z": round4(self.accel.z) },
            },
            "polling": {
                "hz": round2(self.polling_hz),
                "interval_ms": round2(self.interval_ms),
                "jitter_ms": round2(self.jitter_ms),
                "packets": self.packets,
            }
        })
    }
}

#[derive(Clone, Debug, Default)]
pub struct PollingTracker {
    last_us: Option<u64>,
    deltas_us: VecDeque<u64>,
    pub packets: u64,
}

impl PollingTracker {
    pub fn record(&mut self, ts_us: u64) {
        self.packets = self.packets.saturating_add(1);
        if let Some(prev) = self.last_us {
            if ts_us > prev {
                let dt = ts_us - prev;
                if dt > 0 && dt <= MAX_GAP_US {
                    if self.deltas_us.len() >= POLL_WINDOW_CAP {
                        self.deltas_us.pop_front();
                    }
                    self.deltas_us.push_back(dt);
                }
            }
        }
        self.last_us = Some(ts_us);
    }

    pub fn stats(&self) -> (f64, f64, f64) {
        if self.deltas_us.is_empty() {
            return (0.0, 0.0, 0.0);
        }
        let n = self.deltas_us.len() as f64;
        let mean_us = self.deltas_us.iter().map(|&v| v as f64).sum::<f64>() / n;
        if mean_us <= 0.0 {
            return (0.0, 0.0, 0.0);
        }
        let var = self
            .deltas_us
            .iter()
            .map(|&v| {
                let d = v as f64 - mean_us;
                d * d
            })
            .sum::<f64>()
            / n;
        let hz = (1_000_000.0 / mean_us).clamp(0.0, 8000.0);
        let interval_ms = mean_us / 1000.0;
        let jitter_ms = var.sqrt() / 1000.0;
        (hz, interval_ms, jitter_ms)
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

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn normalize_signed_i16(raw: i16, invert: bool) -> f64 {
    let mut norm = if raw < 0 {
        raw as f64 / 32768.0
    } else {
        raw as f64 / 32767.0
    };
    if invert {
        norm = -norm;
    }
    norm.clamp(-1.0, 1.0)
}

fn normalize_pad_i16(raw: i16, invert: bool) -> f64 {
    let mut norm = ((raw as f64 + 32768.0) / 65535.0).clamp(0.0, 1.0);
    if invert {
        norm = 1.0 - norm;
    }
    norm
}

/// Parse Valve Steam Deck 64-byte raw HID report with full unquantized precision (no deadzone clipping).
pub fn parse_deck_raw_report(data: &[u8], device_id: &str) -> Option<GamepadFrame> {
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

    let lp_x = if lp_touched { normalize_pad_i16(le_i16(data, 16), false) } else { 0.5 };
    let lp_y = if lp_touched { normalize_pad_i16(le_i16(data, 18), true) } else { 0.5 };
    let rp_x = if rp_touched { normalize_pad_i16(le_i16(data, 20), false) } else { 0.5 };
    let rp_y = if rp_touched { normalize_pad_i16(le_i16(data, 22), true) } else { 0.5 };
    let lp_pressure = if data.len() >= 58 && lp_touched {
        (le_u16(data, 56) as f64 / 32767.0).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let rp_pressure = if data.len() >= 60 && rp_touched {
        (le_u16(data, 58) as f64 / 32767.0).clamp(0.0, 1.0)
    } else {
        0.0
    };

    let accel = Vec3 {
        x: le_i16(data, 24) as f64 * DECK_ACCEL_G_PER_LSB,
        z: le_i16(data, 26) as f64 * DECK_ACCEL_G_PER_LSB,
        y: le_i16(data, 28) as f64 * DECK_ACCEL_G_PER_LSB,
    };
    let gyro = Vec3 {
        x: le_i16(data, 30) as f64 * DECK_GYRO_DPS_PER_LSB,
        z: le_i16(data, 32) as f64 * DECK_GYRO_DPS_PER_LSB,
        y: le_i16(data, 34) as f64 * DECK_GYRO_DPS_PER_LSB,
    };

    let l2_raw = le_u16(data, 44);
    let r2_raw = le_u16(data, 46);
    let ls_raw_x = le_i16(data, 48);
    let ls_raw_y = le_i16(data, 50);
    let rs_raw_x = le_i16(data, 52);
    let rs_raw_y = le_i16(data, 54);

    Some(GamepadFrame {
        device_id: device_id.to_string(),
        timestamp_ms: now_ms(),
        buttons,
        ls_x: normalize_signed_i16(ls_raw_x, false),
        ls_y: normalize_signed_i16(ls_raw_y, true),
        ls_raw_x: ls_raw_x as i32,
        ls_raw_y: ls_raw_y as i32,
        rs_x: normalize_signed_i16(rs_raw_x, false),
        rs_y: normalize_signed_i16(rs_raw_y, true),
        rs_raw_x: rs_raw_x as i32,
        rs_raw_y: rs_raw_y as i32,
        l2: (l2_raw as f64 / 32767.0).clamp(0.0, 1.0),
        r2: (r2_raw as f64 / 32767.0).clamp(0.0, 1.0),
        l2_raw: l2_raw as i32,
        r2_raw: r2_raw as i32,
        left_pad: PadSample {
            touched: lp_touched,
            pressed: lp_pressed,
            x: lp_x,
            y: lp_y,
            pressure: lp_pressure,
        },
        right_pad: PadSample {
            touched: rp_touched,
            pressed: rp_pressed,
            x: rp_x,
            y: rp_y,
            pressure: rp_pressure,
        },
        imu_available: true,
        gyro,
        accel,
        polling_hz: 0.0,
        interval_ms: 0.0,
        jitter_ms: 0.0,
        packets: 0,
    })
}

/// Build Valve Steam Deck HID rumble feature report (ID_TRIGGER_RUMBLE_CMD = 0xEB).
/// Layout verified against SDL_hidapi_steamdeck.c MsgSimpleRumbleCmd:
/// [3]=unRumbleType(u8), [4..5]=unIntensity(u16), [6..7]=unLeftMotorSpeed(u16),
/// [8..9]=unRightMotorSpeed(u16), [10]=nLeftGain(i8), [11]=nRightGain(i8).
pub fn build_deck_rumble_report(left: f64, right: f64) -> [u8; 65] {
    let mut buf = [0u8; 65];
    let l_speed = (left.clamp(0.0, 1.0) * 65535.0).round() as u16;
    let r_speed = (right.clamp(0.0, 1.0) * 65535.0).round() as u16;
    buf[0] = 0x00;
    buf[1] = HID_CMD_TRIGGER_RUMBLE;
    buf[2] = 9; // payload length (1 + 2 + 2 + 2 + 1 + 1)
    buf[3] = 0; // unRumbleType = 0
    buf[4] = 0; // unIntensity lo (0 = system default)
    buf[5] = 0; // unIntensity hi
    let lb = l_speed.to_le_bytes();
    let rb = r_speed.to_le_bytes();
    buf[6] = lb[0];
    buf[7] = lb[1];
    buf[8] = rb[0];
    buf[9] = rb[1];
    buf[10] = 2u8; // nLeftGain
    buf[11] = 2u8; // nRightGain
    buf
}

/// Parse Linux sysfs hex capability bitmask string (words separated by spaces, MSB word first).
pub fn parse_cap_bit(mask: &str, bit: usize) -> bool {
    let words: Vec<u64> = mask
        .split_whitespace()
        .filter_map(|w| u64::from_str_radix(w, 16).ok())
        .collect();
    if words.is_empty() {
        return false;
    }
    let word_bits = usize::BITS as usize;
    let word_idx = bit / word_bits;
    let bit_in_word = bit % word_bits;
    if word_idx >= words.len() {
        return false;
    }
    let rev_idx = words.len() - 1 - word_idx;
    (words[rev_idx] & (1u64 << bit_in_word)) != 0
}

pub fn classify_controller_kind(vid: &str, pid: &str, name: &str) -> String {
    let v = vid.to_ascii_lowercase();
    let p = pid.to_ascii_lowercase();
    let n = name.to_ascii_lowercase();
    if v == "28de" && p == "1205" {
        return "steam_deck".into();
    }
    if v == "054c" && (p == "0ce6" || p == "0df2" || n.contains("dualsense")) {
        return "dualsense".into();
    }
    if v == "054c" || n.contains("dualshock") || n.contains("playstation") {
        return "dualshock".into();
    }
    if v == "057e" || n.contains("nintendo") || n.contains("switch") || n.contains("pro controller") {
        return "switch".into();
    }
    if v == "045e" || n.contains("xbox") || n.contains("x-box") {
        return "xbox".into();
    }
    "generic".into()
}

pub fn classify_transport(bustype: &str) -> String {
    match bustype.trim().to_ascii_lowercase().as_str() {
        "0005" | "5" => "bluetooth".into(),
        "0003" | "3" => "usb".into(),
        _ => "usb".into(),
    }
}

fn is_virtual_or_deck_evdev(vid: &str, pid: &str, bustype: &str, name: &str, phys: &str) -> bool {
    let v = vid.to_ascii_lowercase();
    let p = pid.to_ascii_lowercase();
    let n = name.to_ascii_lowercase();
    if v == "28de" && (p == "1205" || p == "11ff") {
        return true;
    }
    if n.contains("steam virtual gamepad")
        || n.contains("steam deck")
        || n.contains("virtualhid")
        || n.contains("keyboard")
        || n.contains("mouse")
    {
        return true;
    }
    let bt = bustype.trim().to_ascii_lowercase();
    if (bt == "0006" || bt == "6") && phys.trim().is_empty() {
        return true;
    }
    false
}

fn strip_input_suffix(phys: &str) -> String {
    let trimmed = phys.trim();
    if let Some(idx) = trimmed.rfind("/input") {
        trimmed[..idx].to_string()
    } else {
        trimmed.to_string()
    }
}

fn read_trimmed(path: PathBuf) -> String {
    fs::read_to_string(path)
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

#[derive(Clone, Debug)]
struct EvdevNode {
    event_name: String,
    dev_path: PathBuf,
    name: String,
    vid: String,
    pid: String,
    bustype: String,
    phys: String,
    uniq: String,
    role: NodeRole,
    has_sticks: bool,
    has_triggers: bool,
    has_back_buttons: bool,
    has_rumble: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum NodeRole {
    Main,
    Touchpad,
    Imu,
}

fn classify_evdev_node(
    name: &str,
    ev_mask: &str,
    key_mask: &str,
    abs_mask: &str,
    ff_mask: &str,
) -> Option<(NodeRole, bool, bool, bool, bool)> {
    let lower = name.to_ascii_lowercase();
    let has_abs = parse_cap_bit(ev_mask, EV_ABS as usize);
    let has_key = parse_cap_bit(ev_mask, EV_KEY as usize);
    let has_ff = parse_cap_bit(ev_mask, EV_FF as usize)
        && parse_cap_bit(ff_mask, FF_RUMBLE as usize);

    if lower.contains("motion sensor") || lower.contains("imu") || lower.contains("gyro") {
        if has_abs
            && parse_cap_bit(abs_mask, ABS_RX as usize)
            && parse_cap_bit(abs_mask, ABS_RY as usize)
            && parse_cap_bit(abs_mask, ABS_RZ as usize)
        {
            return Some((NodeRole::Imu, false, false, false, false));
        }
    }

    if lower.contains("touchpad") {
        if has_abs
            && (parse_cap_bit(abs_mask, ABS_MT_POSITION_X as usize)
                || parse_cap_bit(abs_mask, ABS_X as usize))
        {
            return Some((NodeRole::Touchpad, false, false, false, false));
        }
    }

    let is_gamepad = has_key
        && (parse_cap_bit(key_mask, BTN_SOUTH as usize)
            || parse_cap_bit(key_mask, BTN_EAST as usize)
            || parse_cap_bit(key_mask, BTN_NORTH as usize)
            || parse_cap_bit(key_mask, BTN_WEST as usize));
    if !is_gamepad {
        return None;
    }

    let has_sticks = has_abs
        && parse_cap_bit(abs_mask, ABS_X as usize)
        && parse_cap_bit(abs_mask, ABS_Y as usize);
    let has_triggers = has_abs
        && (parse_cap_bit(abs_mask, ABS_Z as usize)
            || parse_cap_bit(abs_mask, ABS_RZ as usize));
    let has_dpad = (has_abs
        && (parse_cap_bit(abs_mask, ABS_HAT0X as usize)
            || parse_cap_bit(abs_mask, ABS_HAT0Y as usize)))
        || parse_cap_bit(key_mask, BTN_DPAD_UP as usize)
        || parse_cap_bit(key_mask, BTN_DPAD_DOWN as usize);
    if !has_sticks && !has_triggers && !has_dpad {
        return None;
    }
    let has_back = parse_cap_bit(key_mask, BTN_TRIGGER_HAPPY1 as usize)
        || parse_cap_bit(key_mask, BTN_TRIGGER_HAPPY2 as usize);

    Some((NodeRole::Main, has_sticks, has_triggers, has_back, has_ff))
}

/// Discover Steam Deck built-in HID controller and all connected external evdev gamepads.
pub fn discover_gamepads(sys_root: &Path, dev_root: &Path) -> Vec<GamepadDevice> {
    let mut devices = Vec::new();

    if let Some(deck_hid) = find_deck_hidraw(sys_root, dev_root) {
        let node = deck_hid
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "hidraw".into());
        devices.push(GamepadDevice {
            id: format!("deck:{node}"),
            name: "Steam Deck Controller".into(),
            kind: "steam_deck".into(),
            transport: "internal".into(),
            vid: "28de".into(),
            pid: "1205".into(),
            capabilities: GamepadCapabilities {
                sticks: true,
                triggers: true,
                touchpad: true,
                dual_trackpads: true,
                touchpad_pressure: true,
                back_buttons: true,
                stick_touch: true,
                gyro: true,
                rumble: true,
            },
            hidraw_path: Some(deck_hid),
            evdev_main: None,
            evdev_touchpad: None,
            evdev_imu: None,
        });
    }

    let mut nodes = Vec::new();
    for entry in util::children(sys_root.join("class/input")) {
        let Some(event_name) = entry.file_name().map(|n| n.to_string_lossy().to_string()) else {
            continue;
        };
        if !event_name.starts_with("event") {
            continue;
        }
        let dev_path = dev_root.join("input").join(&event_name);
        if !dev_path.exists() {
            continue;
        }
        let dev_dir = entry.join("device");
        let name = read_trimmed(dev_dir.join("name"));
        if name.is_empty() {
            continue;
        }
        let vid = read_trimmed(dev_dir.join("id/vendor")).to_ascii_lowercase();
        let pid = read_trimmed(dev_dir.join("id/product")).to_ascii_lowercase();
        let bustype = read_trimmed(dev_dir.join("id/bustype")).to_ascii_lowercase();
        let phys = read_trimmed(dev_dir.join("phys"));
        let uniq = read_trimmed(dev_dir.join("uniq"));

        if is_virtual_or_deck_evdev(&vid, &pid, &bustype, &name, &phys) {
            continue;
        }

        let ev_mask = read_trimmed(dev_dir.join("capabilities/ev"));
        let key_mask = read_trimmed(dev_dir.join("capabilities/key"));
        let abs_mask = read_trimmed(dev_dir.join("capabilities/abs"));
        let ff_mask = read_trimmed(dev_dir.join("capabilities/ff"));

        let Some((role, has_sticks, has_triggers, has_back_buttons, has_rumble)) =
            classify_evdev_node(&name, &ev_mask, &key_mask, &abs_mask, &ff_mask)
        else {
            continue;
        };

        nodes.push(EvdevNode {
            event_name,
            dev_path,
            name,
            vid,
            pid,
            bustype,
            phys,
            uniq,
            role,
            has_sticks,
            has_triggers,
            has_back_buttons,
            has_rumble,
        });
    }

    // Group related nodes (Main + Touchpad + IMU) belonging to the same physical external controller.
    let mut groups: BTreeMap<String, Vec<EvdevNode>> = BTreeMap::new();
    for node in nodes {
        let key = if !node.uniq.is_empty() {
            format!("uniq:{}:{}:{}", node.vid, node.pid, node.uniq.to_ascii_lowercase())
        } else if !node.phys.is_empty() {
            format!("phys:{}:{}:{}", node.vid, node.pid, strip_input_suffix(&node.phys))
        } else {
            format!("ev:{}", node.event_name)
        };
        groups.entry(key).or_default().push(node);
    }

    for (_group_key, group_nodes) in groups {
        let Some(main_node) = group_nodes.iter().find(|n| n.role == NodeRole::Main) else {
            continue;
        };
        let touch_node = group_nodes.iter().find(|n| n.role == NodeRole::Touchpad);
        let imu_node = group_nodes.iter().find(|n| n.role == NodeRole::Imu);

        devices.push(GamepadDevice {
            id: format!("evdev:{}", main_node.event_name),
            name: main_node.name.clone(),
            kind: classify_controller_kind(&main_node.vid, &main_node.pid, &main_node.name),
            transport: classify_transport(&main_node.bustype),
            vid: main_node.vid.clone(),
            pid: main_node.pid.clone(),
            capabilities: GamepadCapabilities {
                sticks: main_node.has_sticks,
                triggers: main_node.has_triggers,
                touchpad: touch_node.is_some(),
                dual_trackpads: false,
                touchpad_pressure: false,
                back_buttons: main_node.has_back_buttons,
                stick_touch: false,
                gyro: imu_node.is_some(),
                rumble: main_node.has_rumble,
            },
            hidraw_path: None,
            evdev_main: Some(main_node.dev_path.clone()),
            evdev_touchpad: touch_node.map(|n| n.dev_path.clone()),
            evdev_imu: imu_node.map(|n| n.dev_path.clone()),
        });
    }

    devices
}

#[derive(Clone, Copy, Debug)]
pub struct AxisRange {
    pub min: i32,
    pub max: i32,
}

impl AxisRange {
    pub fn signed_default() -> Self {
        Self { min: -32768, max: 32767 }
    }

    pub fn trigger_default() -> Self {
        Self { min: 0, max: 255 }
    }

    pub fn pad_default() -> Self {
        Self { min: 0, max: 1920 }
    }

    pub fn normalize_signed(self, value: i32) -> f64 {
        let span = (self.max - self.min) as f64;
        if span <= 0.0 {
            return 0.0;
        }
        let center = (self.min as f64 + self.max as f64) * 0.5;
        ((value as f64 - center) / (span * 0.5)).clamp(-1.0, 1.0)
    }

    pub fn normalize_unit(self, value: i32) -> f64 {
        let span = (self.max - self.min) as f64;
        if span <= 0.0 {
            return 0.0;
        }
        ((value - self.min) as f64 / span).clamp(0.0, 1.0)
    }
}

#[derive(Clone, Debug)]
pub struct EvdevAxisCalibration {
    pub abs_x: AxisRange,
    pub abs_y: AxisRange,
    pub abs_rx: AxisRange,
    pub abs_ry: AxisRange,
    pub abs_z: AxisRange,
    pub abs_rz: AxisRange,
    pub pad_x: AxisRange,
    pub pad_y: AxisRange,
}

impl Default for EvdevAxisCalibration {
    fn default() -> Self {
        Self {
            abs_x: AxisRange::signed_default(),
            abs_y: AxisRange::signed_default(),
            abs_rx: AxisRange::signed_default(),
            abs_ry: AxisRange::signed_default(),
            abs_z: AxisRange::trigger_default(),
            abs_rz: AxisRange::trigger_default(),
            pad_x: AxisRange::pad_default(),
            pad_y: AxisRange { min: 0, max: 1080 },
        }
    }
}

fn read_abs_info(fd: libc::c_int, code: u16) -> Option<InputAbsInfo> {
    let mut info = InputAbsInfo::default();
    let req = EVIOCGABS_BASE + (code as libc::Ioctl);
    // SAFETY: fd is an open evdev file descriptor and info is a valid InputAbsInfo struct.
    let rc = unsafe { libc::ioctl(fd, req, &mut info as *mut InputAbsInfo) };
    if rc == 0 {
        Some(info)
    } else {
        None
    }
}

fn read_abs_range(fd: libc::c_int, code: u16, fallback: AxisRange) -> AxisRange {
    match read_abs_info(fd, code) {
        Some(info) if info.maximum > info.minimum => AxisRange {
            min: info.minimum,
            max: info.maximum,
        },
        _ => fallback,
    }
}

fn read_abs_resolution(fd: libc::c_int, code: u16, fallback: f64) -> f64 {
    match read_abs_info(fd, code) {
        Some(info) if info.resolution > 0 => info.resolution as f64,
        _ => fallback,
    }
}

#[derive(Clone, Copy, Debug)]
pub struct EvdevImuCalibration {
    pub accel_res_x: f64,
    pub accel_res_y: f64,
    pub accel_res_z: f64,
    pub gyro_res_x: f64,
    pub gyro_res_y: f64,
    pub gyro_res_z: f64,
    pub y_up: bool,
}

impl Default for EvdevImuCalibration {
    fn default() -> Self {
        Self {
            accel_res_x: 8192.0,
            accel_res_y: 8192.0,
            accel_res_z: 8192.0,
            gyro_res_x: 16.0,
            gyro_res_y: 16.0,
            gyro_res_z: 16.0,
            y_up: false,
        }
    }
}

pub fn evdev_button_bit(code: u16) -> Option<u32> {
    match code {
        BTN_SOUTH => Some(BTN_A),
        BTN_EAST => Some(BTN_B),
        BTN_NORTH => Some(BTN_X),
        BTN_WEST => Some(BTN_Y),
        BTN_TL => Some(BTN_L1),
        BTN_TR => Some(BTN_R1),
        BTN_THUMBL => Some(BTN_L3),
        BTN_THUMBR => Some(BTN_R3),
        BTN_SELECT => Some(BTN_VIEW),
        BTN_START => Some(BTN_MENU),
        BTN_MODE => Some(BTN_STEAM),
        BTN_DPAD_UP => Some(BTN_DU),
        BTN_DPAD_DOWN => Some(BTN_DD),
        BTN_DPAD_LEFT => Some(BTN_DL),
        BTN_DPAD_RIGHT => Some(BTN_DR),
        BTN_TRIGGER_HAPPY1 => Some(BTN_L4),
        BTN_TRIGGER_HAPPY2 => Some(BTN_R4),
        BTN_TRIGGER_HAPPY3 => Some(BTN_L5),
        BTN_TRIGGER_HAPPY4 => Some(BTN_R5),
        _ => None,
    }
}

pub fn apply_evdev_main_event(
    frame: &mut GamepadFrame,
    cal: &EvdevAxisCalibration,
    kind: u16,
    code: u16,
    value: i32,
) {
    match kind {
        EV_KEY => {
            if let Some(bit) = evdev_button_bit(code) {
                if value != 0 {
                    frame.buttons |= bit;
                } else {
                    frame.buttons &= !bit;
                }
            } else if code == BTN_TL2 && frame.l2_raw == 0 {
                frame.l2 = if value != 0 { 1.0 } else { 0.0 };
            } else if code == BTN_TR2 && frame.r2_raw == 0 {
                frame.r2 = if value != 0 { 1.0 } else { 0.0 };
            }
        }
        EV_ABS => match code {
            ABS_X => {
                frame.ls_raw_x = value;
                frame.ls_x = cal.abs_x.normalize_signed(value);
            }
            ABS_Y => {
                frame.ls_raw_y = value;
                frame.ls_y = cal.abs_y.normalize_signed(value);
            }
            ABS_RX => {
                frame.rs_raw_x = value;
                frame.rs_x = cal.abs_rx.normalize_signed(value);
            }
            ABS_RY => {
                frame.rs_raw_y = value;
                frame.rs_y = cal.abs_ry.normalize_signed(value);
            }
            ABS_Z => {
                frame.l2_raw = value;
                frame.l2 = cal.abs_z.normalize_unit(value);
            }
            ABS_RZ => {
                frame.r2_raw = value;
                frame.r2 = cal.abs_rz.normalize_unit(value);
            }
            ABS_HAT0X => {
                frame.buttons &= !(BTN_DL | BTN_DR);
                if value < 0 {
                    frame.buttons |= BTN_DL;
                } else if value > 0 {
                    frame.buttons |= BTN_DR;
                }
            }
            ABS_HAT0Y => {
                frame.buttons &= !(BTN_DU | BTN_DD);
                if value < 0 {
                    frame.buttons |= BTN_DU;
                } else if value > 0 {
                    frame.buttons |= BTN_DD;
                }
            }
            _ => {}
        },
        _ => {}
    }
}

pub fn apply_evdev_touchpad_event(
    frame: &mut GamepadFrame,
    cal: &EvdevAxisCalibration,
    kind: u16,
    code: u16,
    value: i32,
) {
    match kind {
        EV_KEY => match code {
            BTN_TOUCH => {
                frame.left_pad.touched = value != 0;
                if value == 0 && !frame.left_pad.pressed {
                    frame.left_pad.x = 0.5;
                    frame.left_pad.y = 0.5;
                }
            }
            BTN_LEFT => {
                frame.left_pad.pressed = value != 0;
                if value != 0 {
                    frame.left_pad.touched = true;
                }
            }
            _ => {}
        },
        EV_ABS => match code {
            ABS_X | ABS_MT_POSITION_X => {
                frame.left_pad.x = cal.pad_x.normalize_unit(value);
            }
            ABS_Y | ABS_MT_POSITION_Y => {
                frame.left_pad.y = cal.pad_y.normalize_unit(value);
            }
            _ => {}
        },
        _ => {}
    }
}

pub fn apply_evdev_imu_event_calibrated(
    frame: &mut GamepadFrame,
    cal: &EvdevImuCalibration,
    kind: u16,
    code: u16,
    value: i32,
) {
    if kind != EV_ABS {
        return;
    }
    frame.imu_available = true;
    if cal.y_up {
        // Linux hid-playstation / hid-sony standard IMU frame:
        // +X right, +Y up (+1g flat on table), +Z toward user; RX pitch, RY yaw, RZ roll.
        match code {
            ABS_X => frame.accel.x = value as f64 / cal.accel_res_x,
            ABS_Y => frame.accel.z = value as f64 / cal.accel_res_y,
            ABS_Z => frame.accel.y = value as f64 / cal.accel_res_z,
            ABS_RX => frame.gyro.x = value as f64 / cal.gyro_res_x,
            ABS_RY => frame.gyro.z = value as f64 / cal.gyro_res_y,
            ABS_RZ => frame.gyro.y = value as f64 / cal.gyro_res_z,
            _ => {}
        }
    } else {
        match code {
            ABS_X => frame.accel.x = value as f64 / cal.accel_res_x,
            ABS_Y => frame.accel.y = value as f64 / cal.accel_res_y,
            ABS_Z => frame.accel.z = value as f64 / cal.accel_res_z,
            ABS_RX => frame.gyro.x = value as f64 / cal.gyro_res_x,
            ABS_RY => frame.gyro.y = value as f64 / cal.gyro_res_y,
            ABS_RZ => frame.gyro.z = value as f64 / cal.gyro_res_z,
            _ => {}
        }
    }
}

pub fn apply_evdev_imu_event(frame: &mut GamepadFrame, kind: u16, code: u16, value: i32) {
    apply_evdev_imu_event_calibrated(frame, &EvdevImuCalibration::default(), kind, code, value);
}

fn open_nonblocking(path: &Path, writable: bool) -> Option<(fs::File, bool)> {
    if writable {
        if let Ok(f) = OpenOptions::new()
            .read(true)
            .write(true)
            .custom_flags(libc::O_NONBLOCK | libc::O_CLOEXEC)
            .open(path)
        {
            return Some((f, true));
        }
    }
    OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK | libc::O_CLOEXEC)
        .open(path)
        .ok()
        .map(|f| (f, false))
}

fn run_deck_stream(
    device_id: &str,
    path: &Path,
    stop: &AtomicBool,
    emit: &(dyn Fn(Value) + Send + Sync),
) {
    let Some((mut file, _)) = open_nonblocking(path, false) else {
        return;
    };
    let fd = file.as_raw_fd();
    let mut tracker = PollingTracker::default();
    let mut latest = GamepadFrame {
        device_id: device_id.to_string(),
        imu_available: true,
        left_pad: PadSample { x: 0.5, y: 0.5, ..PadSample::default() },
        right_pad: PadSample { x: 0.5, y: 0.5, ..PadSample::default() },
        ..GamepadFrame::default()
    };
    let start = Instant::now();
    let mut last_emit = Instant::now() - EMIT_PACE;
    let mut last_activity = Instant::now();
    let mut dirty = true;
    let mut buf = [0u8; 64];

    while !stop.load(Ordering::Acquire) {
        let mut pfd = libc::pollfd {
            fd,
            events: libc::POLLIN,
            revents: 0,
        };
        let ready = unsafe { libc::poll(&mut pfd, 1, POLL_TIMEOUT_MS) };
        if ready > 0 && (pfd.revents & (libc::POLLERR | libc::POLLHUP | libc::POLLNVAL)) != 0 {
            break;
        }
        if ready > 0 && (pfd.revents & libc::POLLIN) != 0 {
            for _ in 0..128 {
                match file.read(&mut buf) {
                    Ok(n) if n >= 56 => {
                        if let Some(frame) = parse_deck_raw_report(&buf[..n], device_id) {
                            tracker.record(start.elapsed().as_micros() as u64);
                            latest = frame;
                            dirty = true;
                            last_activity = Instant::now();
                        }
                    }
                    Ok(_) => break,
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                    Err(_) => return,
                }
            }
        }
        let now = Instant::now();
        let pace = if now.duration_since(last_activity) > IDLE_AFTER {
            IDLE_PACE
        } else {
            EMIT_PACE
        };
        if dirty && now.duration_since(last_emit) >= pace {
            let (hz, interval_ms, jitter_ms) = tracker.stats();
            latest.timestamp_ms = now_ms();
            latest.polling_hz = hz;
            latest.interval_ms = interval_ms;
            latest.jitter_ms = jitter_ms;
            latest.packets = tracker.packets;
            emit(latest.to_json());
            last_emit = now;
            dirty = false;
        }
    }
}

fn read_evdev_events(file: &mut fs::File, out: &mut Vec<RawInputEvent>) -> bool {
    let mut buf = [0u8; 24 * 64];
    loop {
        match file.read(&mut buf) {
            Ok(0) => return false,
            Ok(n) => {
                let count = n / 24;
                for i in 0..count {
                    let slice = &buf[i * 24..(i + 1) * 24];
                    let ev = RawInputEvent {
                        tv_sec: i64::from_le_bytes(slice[0..8].try_into().unwrap()),
                        tv_usec: i64::from_le_bytes(slice[8..16].try_into().unwrap()),
                        kind: u16::from_le_bytes([slice[16], slice[17]]),
                        code: u16::from_le_bytes([slice[18], slice[19]]),
                        value: i32::from_le_bytes(slice[20..24].try_into().unwrap()),
                    };
                    out.push(ev);
                }
                if n < buf.len() {
                    return true;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => return true,
            Err(_) => return false,
        }
    }
}

fn run_evdev_stream(
    dev: &GamepadDevice,
    stop: &AtomicBool,
    emit: &(dyn Fn(Value) + Send + Sync),
) {
    let Some(main_path) = dev.evdev_main.as_ref() else {
        return;
    };
    let Some((mut main_file, _)) = open_nonblocking(main_path, false) else {
        return;
    };
    let mut touch_file = dev
        .evdev_touchpad
        .as_ref()
        .and_then(|p| open_nonblocking(p, false))
        .map(|(f, _)| f);
    let mut imu_file = dev
        .evdev_imu
        .as_ref()
        .and_then(|p| open_nonblocking(p, false))
        .map(|(f, _)| f);

    let main_fd = main_file.as_raw_fd();
    let mut cal = EvdevAxisCalibration {
        abs_x: read_abs_range(main_fd, ABS_X, AxisRange::signed_default()),
        abs_y: read_abs_range(main_fd, ABS_Y, AxisRange::signed_default()),
        abs_rx: read_abs_range(main_fd, ABS_RX, AxisRange::signed_default()),
        abs_ry: read_abs_range(main_fd, ABS_RY, AxisRange::signed_default()),
        abs_z: read_abs_range(main_fd, ABS_Z, AxisRange::trigger_default()),
        abs_rz: read_abs_range(main_fd, ABS_RZ, AxisRange::trigger_default()),
        pad_x: AxisRange::pad_default(),
        pad_y: AxisRange { min: 0, max: 1080 },
    };
    if let Some(tf) = touch_file.as_ref() {
        let tfd = tf.as_raw_fd();
        cal.pad_x = read_abs_range(
            tfd,
            ABS_MT_POSITION_X,
            read_abs_range(tfd, ABS_X, AxisRange::pad_default()),
        );
        cal.pad_y = read_abs_range(
            tfd,
            ABS_MT_POSITION_Y,
            read_abs_range(tfd, ABS_Y, AxisRange { min: 0, max: 1080 }),
        );
    }

    let is_ps_imu = matches!(dev.kind.as_str(), "dualsense" | "dualshock");
    let default_gyro_res = if is_ps_imu { 1024.0 } else { 16.0 };
    let imu_cal = if let Some(imf) = imu_file.as_ref() {
        let ifd = imf.as_raw_fd();
        EvdevImuCalibration {
            accel_res_x: read_abs_resolution(ifd, ABS_X, 8192.0),
            accel_res_y: read_abs_resolution(ifd, ABS_Y, 8192.0),
            accel_res_z: read_abs_resolution(ifd, ABS_Z, 8192.0),
            gyro_res_x: read_abs_resolution(ifd, ABS_RX, default_gyro_res),
            gyro_res_y: read_abs_resolution(ifd, ABS_RY, default_gyro_res),
            gyro_res_z: read_abs_resolution(ifd, ABS_RZ, default_gyro_res),
            y_up: is_ps_imu,
        }
    } else {
        EvdevImuCalibration::default()
    };

    let mut frame = GamepadFrame {
        device_id: dev.id.clone(),
        imu_available: imu_file.is_some(),
        left_pad: PadSample { x: 0.5, y: 0.5, ..PadSample::default() },
        right_pad: PadSample { x: 0.5, y: 0.5, ..PadSample::default() },
        ..GamepadFrame::default()
    };
    let mut tracker = PollingTracker::default();
    let mut imu_tracker = PollingTracker::default();
    let mut last_main_syn: Option<Instant> = None;
    let mut last_emit = Instant::now() - EMIT_PACE;
    let mut dirty = true;
    let mut events = Vec::with_capacity(64);

    while !stop.load(Ordering::Acquire) {
        let mut pfds = Vec::with_capacity(3);
        pfds.push(libc::pollfd { fd: main_fd, events: libc::POLLIN, revents: 0 });
        let touch_idx = touch_file.as_ref().map(|f| {
            let idx = pfds.len();
            pfds.push(libc::pollfd { fd: f.as_raw_fd(), events: libc::POLLIN, revents: 0 });
            idx
        });
        let imu_idx = imu_file.as_ref().map(|f| {
            let idx = pfds.len();
            pfds.push(libc::pollfd { fd: f.as_raw_fd(), events: libc::POLLIN, revents: 0 });
            idx
        });

        let ready = unsafe { libc::poll(pfds.as_mut_ptr(), pfds.len() as libc::nfds_t, POLL_TIMEOUT_MS) };
        if ready > 0 {
            if (pfds[0].revents & (libc::POLLERR | libc::POLLHUP | libc::POLLNVAL)) != 0 {
                break;
            }
            if (pfds[0].revents & libc::POLLIN) != 0 {
                events.clear();
                if !read_evdev_events(&mut main_file, &mut events) {
                    break;
                }
                for ev in &events {
                    if ev.kind == EV_SYN && ev.code == 0 {
                        let ts_us = (ev.tv_sec.max(0) as u64)
                            .saturating_mul(1_000_000)
                            .saturating_add(ev.tv_usec.max(0) as u64);
                        tracker.record(ts_us);
                        last_main_syn = Some(Instant::now());
                        dirty = true;
                    } else {
                        apply_evdev_main_event(&mut frame, &cal, ev.kind, ev.code, ev.value);
                        dirty = true;
                    }
                }
            }
            if let (Some(idx), Some(tf)) = (touch_idx, touch_file.as_mut()) {
                if (pfds[idx].revents & libc::POLLIN) != 0 {
                    events.clear();
                    if read_evdev_events(tf, &mut events) {
                        for ev in &events {
                            apply_evdev_touchpad_event(&mut frame, &cal, ev.kind, ev.code, ev.value);
                        }
                        dirty = true;
                    }
                }
            }
            if let (Some(idx), Some(imf)) = (imu_idx, imu_file.as_mut()) {
                if (pfds[idx].revents & libc::POLLIN) != 0 {
                    events.clear();
                    if read_evdev_events(imf, &mut events) {
                        for ev in &events {
                            if ev.kind == EV_SYN && ev.code == 0 {
                                let ts_us = (ev.tv_sec.max(0) as u64)
                                    .saturating_mul(1_000_000)
                                    .saturating_add(ev.tv_usec.max(0) as u64);
                                imu_tracker.record(ts_us);
                            } else {
                                apply_evdev_imu_event_calibrated(&mut frame, &imu_cal, ev.kind, ev.code, ev.value);
                            }
                        }
                        dirty = true;
                    }
                }
            }
        }

        let now = Instant::now();
        if dirty && now.duration_since(last_emit) >= EMIT_PACE {
            let main_fresh = last_main_syn
                .map(|t| now.duration_since(t) <= Duration::from_millis(1200))
                .unwrap_or(false);
            let main_hz = if main_fresh && tracker.packets >= 2 { tracker.stats().0 } else { 0.0 };
            let imu_hz = if imu_tracker.packets >= 2 { imu_tracker.stats().0 } else { 0.0 };
            let active_tracker = if imu_hz > main_hz {
                &imu_tracker
            } else {
                &tracker
            };
            let (hz, interval_ms, jitter_ms) = active_tracker.stats();
            frame.timestamp_ms = now_ms();
            frame.polling_hz = hz;
            frame.interval_ms = interval_ms;
            frame.jitter_ms = jitter_ms;
            frame.packets = active_tracker.packets;
            emit(frame.to_json());
            last_emit = now;
            dirty = false;
        }
    }
}

fn build_deck_lra_burst(side: HapticSide, strong: bool) -> [u8; 65] {
    let mut buf = build_haptic_feature_report(side, HapticKind::StepClick);
    if strong {
        // Strong tactile buzz on the exact addressed LRA (0 = left trackpad, 1 = right trackpad).
        buf[5] = 2; // intensity: medium-strong pulse
        buf[6] = 4i8 as u8; // +4 dB gain
    }
    buf
}

fn trigger_deck_rumble(path: &Path, left: f64, right: f64, duration_ms: u64) -> Result<(), String> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NONBLOCK | libc::O_CLOEXEC)
        .open(path)
        .map_err(|e| format!("Failed to open Steam Deck HID device for rumble: {e}"))?;
    let fd = file.as_raw_fd();
    let want_left = left > 0.01;
    let want_right = right > 0.01;

    if duration_ms <= 80 {
        // Short crisp tactile pulse via hardware-addressed 0xEA LRA haptic command.
        if want_left {
            let mut buf = build_deck_lra_burst(HapticSide::Left, false);
            unsafe { libc::ioctl(fd, HIDIOCSFEATURE_65, buf.as_mut_ptr()) };
        }
        if want_right {
            let mut buf = build_deck_lra_burst(HapticSide::Right, false);
            unsafe { libc::ioctl(fd, HIDIOCSFEATURE_65, buf.as_mut_ptr()) };
        }
        return Ok(());
    }

    // For strictly single-sided LRA tests, drive the exact hardware side via 0xEA bursts so
    // firmware low/high-frequency rumble mixing never bleeds into the opposite trackpad LRA.
    if want_left ^ want_right {
        let side = if want_left { HapticSide::Left } else { HapticSide::Right };
        let steps = (duration_ms.clamp(80, 1200) / 32).max(2);
        let mut first = build_deck_lra_burst(side, true);
        unsafe { libc::ioctl(fd, HIDIOCSFEATURE_65, first.as_mut_ptr()) };
        thread::spawn(move || {
            let step_fd = file.as_raw_fd();
            for _ in 1..steps {
                thread::sleep(Duration::from_millis(32));
                let mut pulse = build_deck_lra_burst(side, true);
                unsafe { libc::ioctl(step_fd, HIDIOCSFEATURE_65, pulse.as_mut_ptr()) };
            }
        });
        return Ok(());
    }

    let mut start_buf = build_deck_rumble_report(left, right);
    let rc = unsafe { libc::ioctl(fd, HIDIOCSFEATURE_65, start_buf.as_mut_ptr()) };
    if rc < 0 {
        return Err("Steam Deck rumble ioctl rejected".into());
    }
    let dur = Duration::from_millis(duration_ms.clamp(80, 1500));
    thread::spawn(move || {
        thread::sleep(dur);
        let mut stop_buf = build_deck_rumble_report(0.0, 0.0);
        let stop_fd = file.as_raw_fd();
        unsafe { libc::ioctl(stop_fd, HIDIOCSFEATURE_65, stop_buf.as_mut_ptr()) };
    });
    Ok(())
}

fn trigger_evdev_rumble(path: &Path, left: f64, right: f64, duration_ms: u64) -> Result<(), String> {
    let mut file = OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NONBLOCK | libc::O_CLOEXEC)
        .open(path)
        .map_err(|e| format!("Failed to open evdev device for rumble: {e}"))?;
    let fd = file.as_raw_fd();
    let dur_ms = duration_ms.clamp(50, 1500) as u16;
    let mut effect = FfRumbleEffect {
        kind: FF_RUMBLE,
        id: -1,
        direction: 0,
        trigger_button: 0,
        trigger_interval: 0,
        replay_length: dur_ms,
        replay_delay: 0,
        _pad: 0,
        strong_magnitude: (left.clamp(0.0, 1.0) * 65535.0).round() as u16,
        weak_magnitude: (right.clamp(0.0, 1.0) * 65535.0).round() as u16,
        _rest: [0u8; 28],
    };
    let rc = unsafe { libc::ioctl(fd, EVIOCSFF, &mut effect as *mut FfRumbleEffect) };
    if rc < 0 {
        return Err("Controller does not support FF_RUMBLE force feedback".into());
    }
    let play = RawInputEvent {
        tv_sec: 0,
        tv_usec: 0,
        kind: EV_FF,
        code: effect.id as u16,
        value: 1,
    };
    let bytes: [u8; 24] = unsafe { std::mem::transmute(play) };
    file.write_all(&bytes)
        .map_err(|e| format!("Failed to play rumble effect: {e}"))?;
    let effect_id = effect.id as libc::c_int;
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(dur_ms as u64 + 80));
        unsafe { libc::ioctl(file.as_raw_fd(), EVIOCRMFF, effect_id) };
    });
    Ok(())
}

struct ActiveStream {
    device_id: String,
    stop: Arc<AtomicBool>,
    handle: JoinHandle<()>,
}

pub struct GamepadTesterService {
    sys_root: PathBuf,
    dev_root: PathBuf,
    active: Mutex<Option<ActiveStream>>,
}

impl GamepadTesterService {
    pub fn new(sys_root: PathBuf, dev_root: PathBuf) -> Self {
        Self {
            sys_root,
            dev_root,
            active: Mutex::new(None),
        }
    }

    pub fn list_devices(&self) -> Value {
        let devices = discover_gamepads(&self.sys_root, &self.dev_root);
        json!({
            "devices": devices.iter().map(GamepadDevice::to_json).collect::<Vec<_>>()
        })
    }

    pub fn set_active(
        &self,
        enabled: bool,
        device_id: Option<&str>,
        emit: Arc<dyn Fn(Value) + Send + Sync>,
    ) -> Value {
        let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
        if !enabled {
            if let Some(prev) = guard.take() {
                prev.stop.store(true, Ordering::Release);
                let _ = prev.handle.join();
            }
            return json!({ "enabled": false, "device_id": Value::Null, "active": false });
        }

        let devices = discover_gamepads(&self.sys_root, &self.dev_root);
        let chosen = match device_id {
            Some(id) if !id.is_empty() => devices.into_iter().find(|d| d.id == id),
            _ => devices.into_iter().next(),
        };

        let Some(dev) = chosen else {
            if let Some(prev) = guard.take() {
                prev.stop.store(true, Ordering::Release);
                let _ = prev.handle.join();
            }
            return json!({
                "enabled": false,
                "device_id": device_id,
                "active": false,
                "error": "No matching gamepad device found"
            });
        };

        if let Some(prev) = guard.as_ref() {
            if prev.device_id == dev.id && !prev.stop.load(Ordering::Acquire) {
                return json!({ "enabled": true, "device_id": dev.id, "active": true });
            }
        }
        if let Some(prev) = guard.take() {
            prev.stop.store(true, Ordering::Release);
            let _ = prev.handle.join();
        }

        let stop = Arc::new(AtomicBool::new(false));
        let stop_clone = stop.clone();
        let dev_clone = dev.clone();
        let handle = thread::spawn(move || {
            if let Some(hid_path) = dev_clone.hidraw_path.as_ref() {
                run_deck_stream(&dev_clone.id, hid_path, &stop_clone, &*emit);
            } else {
                run_evdev_stream(&dev_clone, &stop_clone, &*emit);
            }
        });
        let chosen_id = dev.id.clone();
        *guard = Some(ActiveStream {
            device_id: chosen_id.clone(),
            stop,
            handle,
        });
        json!({ "enabled": true, "device_id": chosen_id, "active": true })
    }

    pub fn trigger_rumble(
        &self,
        device_id: &str,
        left: f64,
        right: f64,
        duration_ms: u64,
    ) -> Value {
        let devices = discover_gamepads(&self.sys_root, &self.dev_root);
        let Some(dev) = devices.into_iter().find(|d| d.id == device_id) else {
            return json!({ "ok": false, "error": "Gamepad device not found" });
        };
        let res = if let Some(hid_path) = dev.hidraw_path.as_ref() {
            trigger_deck_rumble(hid_path, left, right, duration_ms)
        } else if let Some(ev_path) = dev.evdev_main.as_ref() {
            trigger_evdev_rumble(ev_path, left, right, duration_ms)
        } else {
            Err("Device does not expose a rumble endpoint".into())
        };
        match res {
            Ok(()) => json!({ "ok": true }),
            Err(err) => json!({ "ok": false, "error": err }),
        }
    }

    pub fn close(&self) {
        let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(prev) = guard.take() {
            prev.stop.store(true, Ordering::Release);
            let _ = prev.handle.join();
        }
    }
}
