pub use crate::hid_watch::{
    BTN_A, BTN_B, BTN_CC, BTN_DD, BTN_DL, BTN_DR, BTN_DU, BTN_L1, BTN_L3, BTN_L4, BTN_L5,
    BTN_LS_CAP, BTN_MENU, BTN_QAM, BTN_R1, BTN_R3, BTN_R4, BTN_R5, BTN_RS_CAP, BTN_SHARE,
    BTN_STEAM, BTN_VIEW, BTN_X, BTN_Y,
};
use crate::{
    hid_watch::{
        HapticKind, HapticSide, build_haptic_feature_report, find_deck_hidraw_with_pid,
        fold_xbox_ally_cc_chord,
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
        atomic::{AtomicBool, AtomicU8, AtomicU64, Ordering},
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

const KEY_SYSRQ: u16 = 0x63;
const KEY_RECORD: u16 = 0xa7;
const BTN_LEFT: u16 = 0x110;
const BTN_SOUTH: u16 = 0x130;
const BTN_EAST: u16 = 0x131;
const BTN_C: u16 = 0x132;
const BTN_NORTH: u16 = 0x133;
const BTN_WEST: u16 = 0x134;
const BTN_Z: u16 = 0x135;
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
const BTN_GEAR_DOWN: u16 = 0x150;
const BTN_GEAR_UP: u16 = 0x151;
const BTN_DPAD_UP: u16 = 0x220;
const BTN_DPAD_DOWN: u16 = 0x221;
const BTN_DPAD_LEFT: u16 = 0x222;
const BTN_DPAD_RIGHT: u16 = 0x223;
const BTN_TRIGGER_HAPPY1: u16 = 0x2c0;
const BTN_TRIGGER_HAPPY2: u16 = 0x2c1;
const BTN_TRIGGER_HAPPY3: u16 = 0x2c2;
const BTN_TRIGGER_HAPPY4: u16 = 0x2c3;
const BTN_TRIGGER_HAPPY5: u16 = 0x2c4;

const ABS_X: u16 = 0x00;
const ABS_Y: u16 = 0x01;
const ABS_Z: u16 = 0x02;
const ABS_RX: u16 = 0x03;
const ABS_RY: u16 = 0x04;
const ABS_RZ: u16 = 0x05;
const ABS_GAS: u16 = 0x09;
const ABS_BRAKE: u16 = 0x0a;
const ABS_HAT0X: u16 = 0x10;
const ABS_HAT0Y: u16 = 0x11;
const ABS_HAT2X: u16 = 0x14;
const ABS_HAT2Y: u16 = 0x15;
const ABS_MT_SLOT: u16 = 0x2f;
const ABS_MT_POSITION_X: u16 = 0x35;
const ABS_MT_POSITION_Y: u16 = 0x36;
const ABS_MT_TRACKING_ID: u16 = 0x39;
const FF_RUMBLE: u16 = 0x50;

pub const BTN_MUTE: u32 = 1 << 22;
pub const BTN_SL_L: u32 = 1 << 24;
pub const BTN_SR_L: u32 = 1 << 25;
pub const BTN_SL_R: u32 = 1 << 26;
pub const BTN_SR_R: u32 = 1 << 27;

const SYN_REPORT: u16 = 0x00;
const SYN_DROPPED: u16 = 0x03;

const KEY_BITMAP_LEN: usize = 96; // covers keycodes 0..767 (through BTN_TRIGGER_HAPPY4 = 0x2c3)
const EVIOCGKEY_96: libc::Ioctl =
    ((2u32 << 30) | ((KEY_BITMAP_LEN as u32) << 16) | ((b'E' as u32) << 8) | 0x18) as libc::Ioctl;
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
    pub left_stick: bool,
    pub right_stick: bool,
    pub triggers: bool,
    pub left_trigger: bool,
    pub right_trigger: bool,
    pub analog_triggers: bool,
    pub touchpad: bool,
    pub dual_trackpads: bool,
    pub touchpad_pressure: bool,
    pub multi_touch: bool,
    pub back_buttons: bool,
    pub stick_touch: bool,
    pub gyro: bool,
    pub rumble: bool,
    pub single_motor: bool,
    pub adaptive_triggers: bool,
    pub lightbar: bool,
    pub player_leds: bool,
    pub player_led_count: u8,
    pub mute_button: bool,
    pub mute_led: bool,
    pub share_button: bool,
    pub guide_led: bool,
    pub rear_button_count: u8,
    pub qam_button: bool,
    pub guide_button: bool,
    pub cc_button: bool,
    pub motor_arch: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GamepadDevice {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub handheld_model: Option<String>,
    pub transport: String,
    pub vid: String,
    pub pid: String,
    pub battery_pct: Option<u8>,
    pub battery_status: Option<String>,
    pub firmware_version: Option<String>,
    pub hardware_version: Option<String>,
    pub guide_led_pct: Option<u8>,
    pub capabilities: GamepadCapabilities,
    pub hidraw_path: Option<PathBuf>,
    pub dualsense_hidraw: Option<PathBuf>,
    pub joycon_hidraw: Option<PathBuf>,
    pub joycon_secondary_hidraw: Option<PathBuf>,
    pub led_rgb_path: Option<PathBuf>,
    pub led_player_paths: Vec<PathBuf>,
    pub led_secondary_player_paths: Vec<PathBuf>,
    pub led_guide_path: Option<PathBuf>,
    pub evdev_main: Option<PathBuf>,
    pub evdev_touchpad: Option<PathBuf>,
    pub evdev_imu: Option<PathBuf>,
    pub evdev_secondary_main: Option<PathBuf>,
    pub evdev_secondary_imu: Option<PathBuf>,
    pub iio_imu_dir: Option<PathBuf>,
    pub(crate) stickless_six_btn_fightpad: bool,
}

impl GamepadDevice {
    pub fn to_json(&self) -> Value {
        let caps = json!({
            "sticks": self.capabilities.sticks,
                "left_stick": self.capabilities.left_stick,
                "right_stick": self.capabilities.right_stick,
                "triggers": self.capabilities.triggers,
                "left_trigger": self.capabilities.left_trigger,
                "right_trigger": self.capabilities.right_trigger,
                "analog_triggers": self.capabilities.analog_triggers,
                "touchpad": self.capabilities.touchpad,
                "dual_trackpads": self.capabilities.dual_trackpads,
                "touchpad_pressure": self.capabilities.touchpad_pressure,
                "multi_touch": self.capabilities.multi_touch,
                "back_buttons": self.capabilities.back_buttons,
                "stick_touch": self.capabilities.stick_touch,
                "gyro": self.capabilities.gyro,
                "rumble": self.capabilities.rumble,
                "single_motor": self.capabilities.single_motor,
                "adaptive_triggers": self.capabilities.adaptive_triggers,
                "lightbar": self.capabilities.lightbar,
                "player_leds": self.capabilities.player_leds,
                "player_led_count": self.capabilities.player_led_count,
                "mute_button": self.capabilities.mute_button,
                "mute_led": self.capabilities.mute_led,
                "share_button": self.capabilities.share_button,
                "guide_led": self.capabilities.guide_led,
                "rear_button_count": self.capabilities.rear_button_count,
                "qam_button": self.capabilities.qam_button,
            "guide_button": self.capabilities.guide_button,
            "cc_button": self.capabilities.cc_button,
            "motor_arch": self.capabilities.motor_arch,
        });
        json!({
            "id": self.id,
            "name": self.name,
            "kind": self.kind,
            "handheld_model": self.handheld_model,
            "transport": self.transport,
            "vid": self.vid,
            "pid": self.pid,
            "battery_pct": self.battery_pct,
            "battery_status": self.battery_status,
            "firmware_version": self.firmware_version,
            "hardware_version": self.hardware_version,
            "guide_led_pct": self.guide_led_pct,
            "capabilities": caps,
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
    pub buttons_latch: u32,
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
    pub second_finger: PadSample,
    pub mt_slot: i32,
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
            "buttons_latch": self.buttons_latch | self.buttons,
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
                "second": {
                    "touched": self.second_finger.touched,
                    "pressed": self.second_finger.pressed,
                    "x": round4(self.second_finger.x),
                    "y": round4(self.second_finger.y),
                    "pressure": round4(self.second_finger.pressure),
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
        buttons_latch: buttons,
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
        second_finger: PadSample { x: 0.5, y: 0.5, ..PadSample::default() },
        mt_slot: 0,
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
    if crate::device_registry::is_deck_compatible_hid(&v, &p) {
        return "steam_deck".into();
    }
    if (v == "28de"
        && matches!(
            p.as_str(),
            "1102" | "1142" | "1106" | "1104" | "1302" | "1304" | "1305" | "1306"
        ))
        || n.contains("steam controller")
    {
        return "steam_controller".into();
    }
    if v == "054c" && (p == "0ce6" || p == "0df2" || n.contains("dualsense")) {
        return "dualsense".into();
    }
    if v == "054c" || n.contains("dualshock") || n.contains("playstation") {
        return "dualshock".into();
    }
    if n.contains("combined joy-con") || n.contains("joy-con (l/r)") || n.contains("joy-con (l+r)") {
        return "joycon_pair".into();
    }
    if (v == "057e" && p == "2006") || n.contains("joy-con (l)") || n.contains("joycon (l)") {
        return "joycon_l".into();
    }
    if (v == "057e" && p == "2007") || n.contains("joy-con (r)") || n.contains("joycon (r)") {
        return "joycon_r".into();
    }
    if v == "057e" || n.contains("nintendo") || n.contains("switch") || n == "pro controller" {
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

const LRA_DRIVER_TOKENS: &[&str] = &[
    "aw8622", "aw8624", "aw869", "drv260", "drv262", "drv266", "cs40l2", "da7280",
];

const HD_LRA_NAME_TOKENS: &[&str] = &[
    "inputplumber",
    "handheld daemon",
    "hhd",
    "gulikit",
    "kingkong",
    "kk3",
    "flydigi apex",
    "mobapad",
    "hd linear",
    "linear motor",
];

const ERM_VENDOR_IDS: &[&str] = &[
    "045e", "054c", "2dc8", "046d", "20d6", "24c6", "0e6f", "0f0d", "1532", "3537", "0079", "2563",
];

fn matches_lra_driver_token(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    !lower.is_empty() && LRA_DRIVER_TOKENS.iter().any(|tok| lower.contains(tok))
}

/// Probe Linux sysfs I2C / platform / input nodes for dedicated LRA haptic driver ICs
/// (such as Awinic AW86223/AW86224/AW869xx on ROG Ally, TI DRV2605/2624, Cirrus CS40L2x, Dialog DA7280).
pub fn has_sysfs_lra_driver(sys_root: &Path) -> bool {
    for rel in ["bus/i2c/drivers", "bus/platform/drivers", "bus/i2c/devices", "bus/platform/devices"] {
        for entry in util::children(sys_root.join(rel)) {
            let dir_name = entry
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            if matches_lra_driver_token(&dir_name) || matches_lra_driver_token(&read_trimmed(entry.join("name"))) {
                return true;
            }
        }
    }
    util::children(sys_root.join("class/input"))
        .into_iter()
        .any(|entry| matches_lra_driver_token(&read_trimmed(entry.join("device/name"))))
}

/// Automatically classify physical haptic / rumble actuator architecture:
/// - `trackpad_lra`: Valve planar trackpad LRA (Steam Deck / Steam Controller)
/// - `vcm`: Voice-coil actuator (Sony DualSense / DualSense Edge & VCM controllers)
/// - `hd_lra`: Enclosed HD Linear Resonant Actuator (handheld PCs, Switch HD Rumble, Maglev/HD linear pads, or sysfs LRA driver IC)
/// - `erm`: Asymmetric eccentric rotating mass rotor motor (Xbox, DualShock, 8BitDo, Logitech, PowerA, Hori, etc.)
/// - `unknown`: Unidentified generic rumble unit when hardware type cannot be determined reliably
pub fn detect_motor_arch(
    kind: &str,
    vid: &str,
    pid: &str,
    name: &str,
    has_rumble: bool,
    host_has_lra_ic: bool,
    is_internal: bool,
) -> Option<String> {
    if !has_rumble {
        return None;
    }
    let v = vid.trim().to_ascii_lowercase();
    let p = pid.trim().to_ascii_lowercase();
    let n = name.trim().to_ascii_lowercase();

    if matches!(kind, "steam_deck" | "steam_controller") {
        return Some("trackpad_lra".into());
    }
    let is_sony_vcm_pid = v == "054c" && matches!(p.as_str(), "0ce6" | "0df2" | "0e5f");
    if kind == "dualsense" || is_sony_vcm_pid || n.contains("dualsense") || n.contains("voice coil") {
        return Some("vcm".into());
    }
    let is_internal_lra = is_internal && host_has_lra_ic;
    let is_hd_lra_kind = matches!(kind, "handheld_pc" | "switch" | "joycon_l" | "joycon_r" | "joycon_pair");
    if is_hd_lra_kind || is_internal_lra || v == "057e" || HD_LRA_NAME_TOKENS.iter().any(|tok| n.contains(tok)) {
        return Some("hd_lra".into());
    }
    if matches!(kind, "xbox" | "dualshock") || ERM_VENDOR_IDS.contains(&v.as_str()) {
        return Some("erm".into());
    }
    Some("unknown".into())
}

fn contains_any(haystack: &str, tokens: &[&str]) -> bool {
    tokens.iter().any(|tok| haystack.contains(tok))
}

const HANDHELD_DAEMON_TOKENS: &[&str] = &[
    "inputplumber",
    "handheld daemon",
    "hhd",
    "msi claw",
    "rog ally",
    "asus rog",
    "legion go",
    "ayaneo",
    "onexplayer",
    "gpd win",
];

fn is_handheld_daemon_controller_name(lower_name: &str) -> bool {
    contains_any(lower_name, HANDHELD_DAEMON_TOKENS)
}

const VIRTUAL_OR_DECK_NAME_TOKENS: &[&str] = &[
    "steam virtual gamepad",
    "steam deck",
    "virtualhid",
    "keyboard",
    "mouse",
];

pub(crate) fn resolve_evdev_dev_path(dev_root: &Path, event_name: &str) -> Option<PathBuf> {
    let input_candidate = dev_root.join("input").join(event_name);
    if input_candidate.exists() {
        return Some(input_candidate);
    }
    let flat_candidate = dev_root.join(event_name);
    if flat_candidate.exists() {
        return Some(flat_candidate);
    }
    None
}

pub(crate) fn is_virtual_or_deck_evdev(vid: &str, pid: &str, bustype: &str, name: &str, phys: &str) -> bool {
    let v = vid.to_ascii_lowercase();
    let p = pid.to_ascii_lowercase();
    let n = name.to_ascii_lowercase();
    if (v == "28de" && p == "11ff")
        || n.trim() == "microsoft x-box 360 pad 0"
        || crate::device_registry::is_deck_compatible_hid(&v, &p)
    {
        return true;
    }
    if contains_any(&n, VIRTUAL_OR_DECK_NAME_TOKENS) {
        return true;
    }
    if n.contains("combined joy-con") || is_handheld_daemon_controller_name(&n) {
        return false;
    }
    matches!(bustype.trim(), "0006" | "6") && phys.trim().is_empty()
}

pub use crate::device_registry::{detect_handheld_host_profile, HandheldHostProfile};

pub fn find_iio_imu_device(sys_root: &Path) -> Option<PathBuf> {
    for rel in ["bus/iio/devices", "class/iio"] {
        for entry in util::children(sys_root.join(rel)) {
            let Some(name) = entry.file_name().map(|n| n.to_string_lossy().to_string()) else {
                continue;
            };
            if !name.starts_with("iio:device") {
                continue;
            }
            let has_accel = entry.join("in_accel_x_raw").exists() || entry.join("in_accel_x_input").exists();
            let has_gyro = entry.join("in_anglvel_x_raw").exists() || entry.join("in_anglvel_x_input").exists();
            if has_accel && has_gyro {
                return Some(entry);
            }
        }
    }
    None
}

fn read_iio_channel(dir: &Path, prefix: &str, axis: &str, default_scale: f64) -> Option<f64> {
    let input_val = read_trimmed(dir.join(format!("{prefix}_{axis}_input")));
    if !input_val.is_empty() {
        if let Ok(v) = input_val.parse::<f64>() {
            return Some(v);
        }
    }
    let raw_str = read_trimmed(dir.join(format!("{prefix}_{axis}_raw")));
    let raw = raw_str.parse::<f64>().ok()?;
    let offset = read_trimmed(dir.join(format!("{prefix}_{axis}_offset")))
        .parse::<f64>()
        .ok()
        .or_else(|| read_trimmed(dir.join(format!("{prefix}_offset"))).parse::<f64>().ok())
        .unwrap_or(0.0);
    let scale = read_trimmed(dir.join(format!("{prefix}_{axis}_scale")))
        .parse::<f64>()
        .ok()
        .or_else(|| read_trimmed(dir.join(format!("{prefix}_scale"))).parse::<f64>().ok())
        .filter(|&sc| sc.is_finite() && sc > 0.0)
        .unwrap_or(default_scale);
    Some((raw + offset) * scale)
}

pub fn read_iio_imu_sample(dir: &Path) -> Option<(Vec3, Vec3)> {
    // Linux IIO standard units: in_accel -> m/s^2 (divide by 9.80665 for g),
    // in_anglvel -> rad/s (multiply by 180 / PI for deg/s).
    const G_MPS2: f64 = 9.80665;
    const RAD_TO_DEG: f64 = 180.0 / std::f64::consts::PI;
    let ax = read_iio_channel(dir, "in_accel", "x", G_MPS2 / 8192.0)? / G_MPS2;
    let ay = read_iio_channel(dir, "in_accel", "y", G_MPS2 / 8192.0)? / G_MPS2;
    let az = read_iio_channel(dir, "in_accel", "z", G_MPS2 / 8192.0)? / G_MPS2;
    let gx = read_iio_channel(dir, "in_anglvel", "x", 0.001065264)? * RAD_TO_DEG;
    let gy = read_iio_channel(dir, "in_anglvel", "y", 0.001065264)? * RAD_TO_DEG;
    let gz = read_iio_channel(dir, "in_anglvel", "z", 0.001065264)? * RAD_TO_DEG;
    Some((
        Vec3 { x: ax, y: ay, z: az },
        Vec3 { x: gx, y: gy, z: gz },
    ))
}

fn is_usb_device_fixed(sys_dev_dir: &Path) -> Option<bool> {
    let nested_rem = read_trimmed(sys_dev_dir.join("device/removable")).to_ascii_lowercase();
    if nested_rem == "fixed" || nested_rem == "non-removable" {
        return Some(true);
    }
    if nested_rem == "removable" {
        return Some(false);
    }
    let mut cur = fs::canonicalize(sys_dev_dir).unwrap_or_else(|_| sys_dev_dir.to_path_buf());
    for _ in 0..8 {
        let rem = read_trimmed(cur.join("removable")).to_ascii_lowercase();
        if rem == "fixed" || rem == "non-removable" {
            return Some(true);
        }
        if rem == "removable" {
            return Some(false);
        }
        if matches!(
            cur.file_name().and_then(|n| n.to_str()),
            Some("sys" | "class" | "devices")
        ) {
            break;
        }
        if !cur.pop() {
            break;
        }
    }
    None
}

fn is_generic_xinput_name(name: &str) -> bool {
    let n = name.trim().to_ascii_lowercase();
    n == "microsoft x-box 360 pad"
        || n == "generic x-box pad"
        || n == "xbox 360 controller"
        || n.starts_with("x-box 360")
}

pub(crate) fn parse_evdev_index(event_name: &str) -> u32 {
    event_name
        .strip_prefix("event")
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(u32::MAX)
}

pub(crate) type BuiltinEvdevRankKey = (
    u8,
    bool,
    bool,
    bool,
    bool,
    std::cmp::Reverse<u32>,
    std::cmp::Reverse<String>,
);

pub(crate) fn builtin_handheld_evdev_score(
    sys_dev_dir: Option<&Path>,
    vid: &str,
    pid: &str,
    bustype: &str,
    name: &str,
    kind: &str,
) -> u8 {
    let bus = bustype.trim().to_ascii_lowercase();
    if matches!(bus.as_str(), "0005" | "5") {
        return 0;
    }
    if matches!(
        kind,
        "dualsense" | "dualshock" | "switch" | "joycon_l" | "joycon_r" | "joycon_pair" | "steam_controller"
    ) {
        return 0;
    }
    let usb_fixed = sys_dev_dir.and_then(is_usb_device_fixed);
    if usb_fixed == Some(false) {
        return 0;
    }
    let v = vid.trim().to_ascii_lowercase();
    let p = pid.trim().to_ascii_lowercase();
    let lower_name = name.trim().to_ascii_lowercase();
    let base: u8 = if matches!(v.as_str(), "0db0" | "0b05" | "17ef")
        || is_handheld_daemon_controller_name(&lower_name)
    {
        100
    } else if matches!(bus.as_str(), "0018" | "18" | "0019" | "19" | "0006" | "6") {
        90
    } else if usb_fixed == Some(true) {
        85
    } else if is_generic_xinput_name(name) || (v == "045e" && p == "028e") {
        70
    } else {
        0
    };
    if base == 0 {
        0
    } else if usb_fixed == Some(true) {
        base.saturating_add(5)
    } else {
        base
    }
}

pub(crate) fn builtin_evdev_rank_key(
    sys_dev_dir: &Path,
    event_name: &str,
) -> Option<BuiltinEvdevRankKey> {
    let name = read_trimmed(sys_dev_dir.join("name"));
    let lower = name.to_ascii_lowercase();
    if lower.is_empty() || lower == "microsoft x-box 360 pad 0" {
        return None;
    }
    let vid = read_trimmed(sys_dev_dir.join("id/vendor")).to_ascii_lowercase();
    let pid = read_trimmed(sys_dev_dir.join("id/product")).to_ascii_lowercase();
    let bustype = read_trimmed(sys_dev_dir.join("id/bustype")).to_ascii_lowercase();
    let phys = read_trimmed(sys_dev_dir.join("phys"));
    if is_virtual_or_deck_evdev(&vid, &pid, &bustype, &name, &phys) {
        return None;
    }
    if classify_transport(&bustype) == "bluetooth" {
        return None;
    }
    let ev_mask = read_trimmed(sys_dev_dir.join("capabilities/ev"));
    let key_mask = read_trimmed(sys_dev_dir.join("capabilities/key"));
    let abs_mask = read_trimmed(sys_dev_dir.join("capabilities/abs"));
    let ff_mask = read_trimmed(sys_dev_dir.join("capabilities/ff"));
    let node_caps = classify_evdev_node(&name, &ev_mask, &key_mask, &abs_mask, &ff_mask)?;
    if node_caps.role != NodeRole::Main {
        return None;
    }
    let kind = classify_controller_kind(&vid, &pid, &name);
    let score = builtin_handheld_evdev_score(Some(sys_dev_dir), &vid, &pid, &bustype, &name, &kind);
    if score == 0 {
        return None;
    }
    let has_abs_x = parse_cap_bit(&ev_mask, EV_ABS as usize) && parse_cap_bit(&abs_mask, ABS_X as usize);
    let has_dual_sticks = node_caps.has_left_stick && node_caps.has_right_stick;
    let has_any_stick = node_caps.has_sticks || has_abs_x;
    let has_hh_tok = is_handheld_daemon_controller_name(&lower) || is_generic_xinput_name(&name);
    Some((
        score,
        has_dual_sticks,
        has_any_stick,
        node_caps.has_triggers,
        has_hh_tok,
        std::cmp::Reverse(parse_evdev_index(event_name)),
        std::cmp::Reverse(event_name.to_string()),
    ))
}

pub(crate) type EvdevMainCapRankKey = (bool, bool, bool, bool, bool);

pub(crate) fn evdev_main_cap_rank_key(caps: &EvdevNodeCaps) -> EvdevMainCapRankKey {
    (
        caps.has_left_stick && caps.has_right_stick,
        caps.has_sticks,
        caps.has_left_stick,
        caps.has_triggers,
        caps.has_rumble,
    )
}

pub(crate) fn classify_evdev_main_dir(sys_dev_dir: &Path) -> Option<(EvdevNodeCaps, String)> {
    let name = read_trimmed(sys_dev_dir.join("name"));
    if name.is_empty() {
        return None;
    }
    let vid = read_trimmed(sys_dev_dir.join("id/vendor")).to_ascii_lowercase();
    let pid = read_trimmed(sys_dev_dir.join("id/product")).to_ascii_lowercase();
    let bustype = read_trimmed(sys_dev_dir.join("id/bustype")).to_ascii_lowercase();
    let phys = read_trimmed(sys_dev_dir.join("phys"));
    if is_virtual_or_deck_evdev(&vid, &pid, &bustype, &name, &phys) {
        return None;
    }
    let ev_mask = read_trimmed(sys_dev_dir.join("capabilities/ev"));
    let key_mask = read_trimmed(sys_dev_dir.join("capabilities/key"));
    let abs_mask = read_trimmed(sys_dev_dir.join("capabilities/abs"));
    let ff_mask = read_trimmed(sys_dev_dir.join("capabilities/ff"));
    let caps = classify_evdev_node(&name, &ev_mask, &key_mask, &abs_mask, &ff_mask)?;
    if caps.role == NodeRole::Main {
        Some((caps, key_mask))
    } else {
        None
    }
}

pub(crate) fn is_stickless_six_btn_fightpad_caps(
    node_caps: &EvdevNodeCaps,
    key_mask: &str,
) -> bool {
    node_caps.role == NodeRole::Main
        && !node_caps.has_sticks
        && !node_caps.has_triggers
        && parse_cap_bit(key_mask, BTN_C as usize)
        && parse_cap_bit(key_mask, BTN_Z as usize)
}

pub(crate) fn is_stickless_six_btn_fightpad_dir(sys_dev_dir: &Path) -> bool {
    classify_evdev_main_dir(sys_dev_dir)
        .is_some_and(|(caps, key_mask)| is_stickless_six_btn_fightpad_caps(&caps, &key_mask))
}

pub(crate) fn select_builtin_handheld_evdev_winner(
    sys_root: &Path,
    dev_root: Option<&Path>,
) -> Option<(String, BuiltinEvdevRankKey)> {
    detect_handheld_host_profile(sys_root)?;
    let mut best: Option<(BuiltinEvdevRankKey, String)> = None;
    for entry in util::children(sys_root.join("class/input")) {
        let Some(fname) = entry.file_name().map(|n| n.to_string_lossy().to_string()) else {
            continue;
        };
        if !fname.starts_with("event") {
            continue;
        }
        if let Some(droot) = dev_root
            && resolve_evdev_dev_path(droot, &fname).is_none()
        {
            continue;
        }
        let dev_dir = entry.join("device");
        let Some(rank) = builtin_evdev_rank_key(&dev_dir, &fname) else {
            continue;
        };
        if best.as_ref().is_none_or(|(br, _)| rank > *br) {
            best = Some((rank, fname));
        }
    }
    best.map(|(r, name)| (name, r))
}

fn handheld_evdev_rear_count(key_mask: &str) -> u8 {
    let has_l4 = parse_cap_bit(key_mask, BTN_TRIGGER_HAPPY1 as usize)
        || parse_cap_bit(key_mask, BTN_GEAR_DOWN as usize)
        || parse_cap_bit(key_mask, BTN_C as usize);
    let has_r4 = parse_cap_bit(key_mask, BTN_TRIGGER_HAPPY2 as usize)
        || parse_cap_bit(key_mask, BTN_GEAR_UP as usize)
        || parse_cap_bit(key_mask, BTN_Z as usize);
    let has_l5 = parse_cap_bit(key_mask, BTN_TRIGGER_HAPPY3 as usize);
    let has_r5 = parse_cap_bit(key_mask, BTN_TRIGGER_HAPPY4 as usize);
    if has_l4 && has_r4 && has_l5 && has_r5 {
        4
    } else if has_l4 && has_r4 {
        2
    } else {
        0
    }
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
    sys_dev_dir: PathBuf,
    dev_path: PathBuf,
    name: String,
    vid: String,
    pid: String,
    bustype: String,
    phys: String,
    uniq: String,
    role: NodeRole,
    has_sticks: bool,
    has_left_stick: bool,
    has_right_stick: bool,
    has_triggers: bool,
    has_analog_triggers: bool,
    has_back_buttons: bool,
    rear_button_count: u8,
    has_rumble: bool,
    has_multi_touch: bool,
    has_share_button: bool,
    has_qam_button: bool,
    has_guide_button: bool,
    is_stickless_six_btn_fightpad: bool,
}

fn find_external_hidraw(
    sys_root: &Path,
    dev_root: &Path,
    vid: &str,
    pid: &str,
    uniq: &str,
    phys: &str,
) -> Option<PathBuf> {
    let want_vid = vid.to_ascii_lowercase();
    let want_pid = pid.to_ascii_lowercase();
    let want_uniq = uniq.to_ascii_lowercase();
    let want_phys = strip_input_suffix(phys);
    let mut fallback_candidates: Vec<PathBuf> = Vec::new();

    for entry in util::children(sys_root.join("class/hidraw")) {
        let Some(name) = entry.file_name().map(|n| n.to_string_lossy().to_string()) else {
            continue;
        };
        if !name.starts_with("hidraw") {
            continue;
        }
        let dev_path = dev_root.join(&name);
        if !dev_path.exists() {
            continue;
        }
        let uevent = read_trimmed(entry.join("device/uevent"));
        if uevent.is_empty() {
            continue;
        }
        let mut h_vid = String::new();
        let mut h_pid = String::new();
        let mut h_uniq = String::new();
        let mut h_phys = String::new();
        for line in uevent.lines() {
            if let Some(rest) = line.strip_prefix("HID_ID=") {
                let parts: Vec<&str> = rest.split(':').collect();
                if parts.len() == 3 {
                    h_vid = parts[1].trim_start_matches('0').to_ascii_lowercase();
                    h_pid = parts[2].trim_start_matches('0').to_ascii_lowercase();
                }
            } else if let Some(rest) = line.strip_prefix("HID_UNIQ=") {
                h_uniq = rest.trim().to_ascii_lowercase();
            } else if let Some(rest) = line.strip_prefix("HID_PHYS=") {
                h_phys = strip_input_suffix(rest.trim());
            }
        }
        let vid_norm = want_vid.trim_start_matches('0');
        let pid_norm = want_pid.trim_start_matches('0');
        if h_vid != vid_norm || h_pid != pid_norm {
            continue;
        }
        if !want_uniq.is_empty() && !h_uniq.is_empty() {
            if h_uniq == want_uniq {
                return Some(dev_path);
            }
            // Known distinct hardware identity: never fall back across controllers.
            continue;
        }
        if !want_phys.is_empty() && !h_phys.is_empty() {
            if h_phys == want_phys {
                return Some(dev_path);
            }
            continue;
        }
        fallback_candidates.push(dev_path);
    }
    if fallback_candidates.len() == 1 {
        fallback_candidates.into_iter().next()
    } else {
        None
    }
}

fn read_guide_led_pct(dir: &Path) -> Option<u8> {
    let cur = read_trimmed(dir.join("brightness")).parse::<u64>().ok()?;
    let max = read_trimmed(dir.join("max_brightness"))
        .parse::<u64>()
        .ok()
        .filter(|&v| v > 0)
        .unwrap_or(100);
    Some(((cur * 100 + max / 2) / max).min(100) as u8)
}

fn parse_player_led_index(lower_name: &str) -> Option<u8> {
    if let Some(rest) = lower_name.rsplit("player-").next() {
        if lower_name.contains("player-") {
            if let Ok(idx) = rest.parse::<u8>() {
                return Some(idx);
            }
        }
    }
    if let Some(rest) = lower_name.rsplit(":player").next() {
        if lower_name.contains(":player") {
            if let Ok(idx) = rest.parse::<u8>() {
                return Some(idx);
            }
        }
    }
    if let Some(rest) = lower_name.rsplit(":led").next() {
        if lower_name.contains(":led") {
            if let Ok(idx) = rest.parse::<u8>() {
                return Some(idx);
            }
        }
    }
    None
}

fn find_controller_leds(
    sys_root: &Path,
    dev_dir: &Path,
) -> (Option<PathBuf>, Vec<PathBuf>, Option<PathBuf>) {
    let mut rgb: Option<PathBuf> = None;
    let mut players: Vec<(u8, PathBuf)> = Vec::new();
    let mut guide: Option<PathBuf> = None;
    let input_prefix = fs::canonicalize(dev_dir)
        .ok()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_string()))
        .or_else(|| dev_dir.file_name().map(|n| n.to_string_lossy().to_string()))
        .unwrap_or_default();

    let mut candidate_dirs: Vec<PathBuf> = Vec::new();
    for leds_root in [dev_dir.join("device/leds"), dev_dir.join("leds")] {
        if leds_root.is_dir() {
            candidate_dirs.extend(util::children(leds_root));
        }
    }
    for child in util::children(dev_dir) {
        if let Some(name) = child.file_name().map(|n| n.to_string_lossy().to_string()) {
            if name.contains(":white:power")
                || name.contains(":rgb:power")
                || name.contains(":rgb:")
                || name.contains(":home")
                || name.contains(":guide")
                || name.contains(":blue:player-5")
                || name.contains(":blue:player5")
                || name.contains(":lightbar")
            {
                candidate_dirs.push(child);
            }
        }
    }
    if candidate_dirs.is_empty() && !input_prefix.is_empty() {
        let prefix = format!("{input_prefix}:");
        for entry in util::children(sys_root.join("class/leds")) {
            if let Some(name) = entry.file_name().map(|n| n.to_string_lossy().to_string()) {
                if name.starts_with(&prefix) {
                    candidate_dirs.push(entry);
                }
            }
        }
    }

    for dir in candidate_dirs {
        let Some(name) = dir.file_name().map(|n| n.to_string_lossy().to_string()) else {
            continue;
        };
        let lower_name = name.to_ascii_lowercase();
        if lower_name.contains(":rgb:indicator")
            || lower_name.contains(":rgb:lightbar")
            || lower_name.ends_with(":lightbar")
            || lower_name.ends_with(":rgb")
            || lower_name.contains(":rgb:power")
            || lower_name.contains(":rgb:")
        {
            rgb = Some(dir);
        } else if lower_name.contains(":white:power")
            || lower_name.ends_with(":power")
            || lower_name.contains(":blue:home")
            || lower_name.contains(":blue:player-5")
            || lower_name.ends_with(":blue:player5")
            || lower_name.ends_with(":home")
            || lower_name.ends_with(":guide")
            || lower_name.contains(":guide")
        {
            if guide.is_none() {
                guide = Some(dir);
            }
        } else if let Some(idx) = parse_player_led_index(&lower_name) {
            players.push((idx, dir));
        }
    }
    players.sort_by_key(|(idx, _)| *idx);
    (rgb, players.into_iter().map(|(_, p)| p).collect(), guide)
}

fn capacity_level_to_pct(level: &str) -> Option<u8> {
    match level.trim().to_ascii_lowercase().as_str() {
        "full" => Some(100),
        "high" => Some(85),
        "normal" => Some(65),
        "low" => Some(25),
        "critical" => Some(10),
        _ => None,
    }
}

fn find_controller_battery(
    sys_root: &Path,
    dev_dir: &Path,
    uniq: &str,
) -> (Option<u8>, Option<String>) {
    let mut candidates: Vec<PathBuf> = Vec::new();
    for ps_root in [dev_dir.join("device/power_supply"), dev_dir.join("power_supply")] {
        if ps_root.is_dir() {
            candidates.extend(util::children(ps_root));
        }
    }
    for child in util::children(dev_dir) {
        if let Some(name) = child.file_name().map(|n| n.to_string_lossy().to_string()) {
            if name.starts_with("gip-battery-") || name.contains("battery") {
                candidates.push(child);
            }
        }
    }
    let input_prefix = fs::canonicalize(dev_dir)
        .ok()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_string()))
        .or_else(|| dev_dir.file_name().map(|n| n.to_string_lossy().to_string()))
        .unwrap_or_default()
        .to_ascii_lowercase();
    let uniq_lower = uniq.to_ascii_lowercase();
    if candidates.is_empty() && (!uniq_lower.is_empty() || !input_prefix.is_empty()) {
        for entry in util::children(sys_root.join("class/power_supply")) {
            if let Some(name) = entry.file_name().map(|n| n.to_string_lossy().to_string()) {
                let lower = name.to_ascii_lowercase();
                if (!uniq_lower.is_empty() && lower.ends_with(&uniq_lower))
                    || (!input_prefix.is_empty() && lower.ends_with(&format!("-{input_prefix}")))
                {
                    candidates.push(entry);
                }
            }
        }
    }
    for dir in candidates {
        if read_trimmed(dir.join("present")) == "0" {
            continue;
        }
        let status = read_trimmed(dir.join("status"));
        let status_opt = if status.is_empty() { None } else { Some(status) };
        let cap_str = read_trimmed(dir.join("capacity"));
        if let Ok(cap) = cap_str.parse::<u8>() {
            return (Some(cap.min(100)), status_opt);
        }
        let level_str = read_trimmed(dir.join("capacity_level"));
        if let Some(cap) = capacity_level_to_pct(&level_str) {
            return (Some(cap), status_opt);
        }
    }
    (None, None)
}

fn read_controller_versions(dev_dir: &Path) -> (Option<String>, Option<String>) {
    let read_first = |file: &str| -> Option<String> {
        for candidate in [dev_dir.join("device").join(file), dev_dir.join(file)] {
            let val = read_trimmed(candidate);
            if !val.is_empty() {
                return Some(val);
            }
        }
        None
    };
    (read_first("firmware_version"), read_first("hardware_version"))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum NodeRole {
    Main,
    Touchpad,
    Imu,
}

pub(crate) struct EvdevNodeCaps {
    pub(crate) role: NodeRole,
    pub(crate) has_sticks: bool,
    pub(crate) has_left_stick: bool,
    pub(crate) has_right_stick: bool,
    pub(crate) has_triggers: bool,
    pub(crate) has_analog_triggers: bool,
    pub(crate) has_back_buttons: bool,
    pub(crate) rear_button_count: u8,
    pub(crate) has_rumble: bool,
}

fn classify_evdev_node(
    name: &str,
    ev_mask: &str,
    key_mask: &str,
    abs_mask: &str,
    ff_mask: &str,
) -> Option<EvdevNodeCaps> {
    let lower = name.to_ascii_lowercase();
    let has_abs = parse_cap_bit(ev_mask, EV_ABS as usize);
    let has_key = parse_cap_bit(ev_mask, EV_KEY as usize);
    let has_ff = parse_cap_bit(ev_mask, EV_FF as usize)
        && parse_cap_bit(ff_mask, FF_RUMBLE as usize);

    let has_face_buttons = has_key
        && (parse_cap_bit(key_mask, BTN_SOUTH as usize)
            || parse_cap_bit(key_mask, BTN_EAST as usize)
            || parse_cap_bit(key_mask, BTN_NORTH as usize)
            || parse_cap_bit(key_mask, BTN_WEST as usize));
    let has_dpad_buttons = has_key
        && (parse_cap_bit(key_mask, BTN_DPAD_UP as usize)
            || parse_cap_bit(key_mask, BTN_DPAD_DOWN as usize)
            || parse_cap_bit(key_mask, BTN_DPAD_LEFT as usize)
            || parse_cap_bit(key_mask, BTN_DPAD_RIGHT as usize));
    let has_left_pad_controls = has_dpad_buttons
        && (parse_cap_bit(key_mask, BTN_TL as usize)
            || parse_cap_bit(key_mask, BTN_SELECT as usize)
            || parse_cap_bit(key_mask, BTN_THUMBL as usize));
    let is_gamepad = has_face_buttons || has_left_pad_controls;

    if lower.contains("motion sensor")
        || lower.contains("imu")
        || lower.contains("gyro")
        || lower.contains("accel")
        || lower.contains("sixaxis")
    {
        let has_rot = parse_cap_bit(abs_mask, ABS_RX as usize)
            && parse_cap_bit(abs_mask, ABS_RY as usize)
            && parse_cap_bit(abs_mask, ABS_RZ as usize);
        let has_xyz = parse_cap_bit(abs_mask, ABS_X as usize)
            && parse_cap_bit(abs_mask, ABS_Y as usize)
            && parse_cap_bit(abs_mask, ABS_Z as usize);
        if has_abs && (has_rot || (!is_gamepad && has_xyz)) {
            return Some(EvdevNodeCaps {
                role: NodeRole::Imu,
                has_sticks: false,
                has_left_stick: false,
                has_right_stick: false,
                has_triggers: false,
                has_analog_triggers: false,
                has_back_buttons: false,
                rear_button_count: 0,
                has_rumble: false,
            });
        }
    }

    let looks_touchpad = lower.contains("touchpad")
        || lower.contains("trackpad")
        || (!is_gamepad
            && has_key
            && parse_cap_bit(key_mask, BTN_TOUCH as usize)
            && has_abs
            && parse_cap_bit(abs_mask, ABS_MT_POSITION_X as usize));
    if looks_touchpad {
        if has_abs
            && (parse_cap_bit(abs_mask, ABS_MT_POSITION_X as usize)
                || parse_cap_bit(abs_mask, ABS_X as usize))
        {
            return Some(EvdevNodeCaps {
                role: NodeRole::Touchpad,
                has_sticks: false,
                has_left_stick: false,
                has_right_stick: false,
                has_triggers: false,
                has_analog_triggers: false,
                has_back_buttons: false,
                rear_button_count: 0,
                has_rumble: false,
            });
        }
    }

    if !is_gamepad {
        return None;
    }

    let has_left_stick = has_abs
        && parse_cap_bit(abs_mask, ABS_X as usize)
        && parse_cap_bit(abs_mask, ABS_Y as usize);
    let has_rx = has_abs && parse_cap_bit(abs_mask, ABS_RX as usize);
    let has_ry = has_abs && parse_cap_bit(abs_mask, ABS_RY as usize);
    let has_z_rz = has_abs
        && (parse_cap_bit(abs_mask, ABS_Z as usize) || parse_cap_bit(abs_mask, ABS_RZ as usize));
    let has_gas_brake = has_abs
        && (parse_cap_bit(abs_mask, ABS_BRAKE as usize)
            || parse_cap_bit(abs_mask, ABS_GAS as usize));
    let has_right_stick = (has_rx && has_ry)
        || (has_gas_brake
            && has_abs
            && parse_cap_bit(abs_mask, ABS_Z as usize)
            && parse_cap_bit(abs_mask, ABS_RZ as usize));
    let has_sticks = has_left_stick || has_right_stick;
    let has_hat2_triggers = has_abs
        && (parse_cap_bit(abs_mask, ABS_HAT2X as usize)
            || parse_cap_bit(abs_mask, ABS_HAT2Y as usize));
    let has_analog_triggers = has_gas_brake || has_hat2_triggers || (has_rx && has_z_rz);
    let has_digital_triggers = parse_cap_bit(key_mask, BTN_TL2 as usize)
        || parse_cap_bit(key_mask, BTN_TR2 as usize);
    let has_triggers = has_analog_triggers || has_z_rz || has_digital_triggers;
    let has_dpad = (has_abs
        && (parse_cap_bit(abs_mask, ABS_HAT0X as usize)
            || parse_cap_bit(abs_mask, ABS_HAT0Y as usize)))
        || has_dpad_buttons;
    if !has_sticks && !has_triggers && !has_dpad {
        return None;
    }
    let has_l4 = parse_cap_bit(key_mask, BTN_TRIGGER_HAPPY1 as usize)
        || parse_cap_bit(key_mask, BTN_GEAR_DOWN as usize);
    let has_r4 = parse_cap_bit(key_mask, BTN_TRIGGER_HAPPY2 as usize)
        || parse_cap_bit(key_mask, BTN_GEAR_UP as usize);
    let has_l5 = parse_cap_bit(key_mask, BTN_TRIGGER_HAPPY3 as usize);
    let has_r5 = parse_cap_bit(key_mask, BTN_TRIGGER_HAPPY4 as usize);
    let has_back = has_l4 || has_r4 || has_l5 || has_r5;
    let paired_rear_count = if has_l4 && has_r4 && has_l5 && has_r5 {
        4
    } else if has_l4 && has_r4 {
        2
    } else {
        0
    };

    Some(EvdevNodeCaps {
        role: NodeRole::Main,
        has_sticks,
        has_left_stick,
        has_right_stick,
        has_triggers,
        has_analog_triggers,
        has_back_buttons: has_back,
        rear_button_count: paired_rear_count,
        has_rumble: has_ff,
    })
}

/// Discover Steam Deck built-in HID controller and all connected external evdev gamepads.
pub fn discover_gamepads(sys_root: &Path, dev_root: &Path) -> Vec<GamepadDevice> {
    let mut devices = Vec::new();

    let host_handheld = detect_handheld_host_profile(sys_root);
    let host_has_lra_ic = has_sysfs_lra_driver(sys_root);
    let host_iio_imu = if host_handheld.is_some() {
        find_iio_imu_device(sys_root)
    } else {
        None
    };

    if let Some((deck_hid, deck_pid)) = find_deck_hidraw_with_pid(sys_root, dev_root) {
        let node = deck_hid
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "hidraw".into());
        if let Some(host) = host_handheld.as_ref() {
            // HHD / InputPlumber UHID Steam Deck target running on a non-Deck handheld PC:
            // preserve the high-precision hidraw stream while exposing the physical handheld's true capabilities.
            devices.push(GamepadDevice {
                id: format!("deck:{node}"),
                name: host.display_name.clone(),
                kind: "handheld_pc".into(),
                handheld_model: Some(host.model.clone()),
                transport: "internal".into(),
                vid: "28de".into(),
                pid: deck_pid,
                battery_pct: None,
                battery_status: None,
                firmware_version: None,
                hardware_version: None,
                guide_led_pct: None,
                capabilities: GamepadCapabilities {
                    sticks: true,
                    left_stick: true,
                    right_stick: true,
                    triggers: true,
                    left_trigger: true,
                    right_trigger: true,
                    analog_triggers: true,
                    touchpad: host.has_native_touchpad || host.has_dual_trackpads,
                    dual_trackpads: host.has_dual_trackpads,
                    touchpad_pressure: false,
                    multi_touch: false,
                    back_buttons: host.default_rear_paddles > 0,
                    stick_touch: false,
                    gyro: true,
                    rumble: true,
                    single_motor: false,
                    adaptive_triggers: false,
                    lightbar: false,
                    player_leds: false,
                    player_led_count: 0,
                    mute_button: false,
                    mute_led: false,
                    share_button: false,
                    guide_led: false,
                    rear_button_count: host.default_rear_paddles,
                    qam_button: true,
                    guide_button: true,
                    cc_button: matches!(host.model.as_str(), "rog_xbox_ally_x" | "rog_xbox_ally"),
                    motor_arch: Some("hd_lra".into()),
                },
                hidraw_path: Some(deck_hid),
                dualsense_hidraw: None,
                joycon_hidraw: None,
                joycon_secondary_hidraw: None,
                led_rgb_path: None,
                led_player_paths: Vec::new(),
                led_secondary_player_paths: Vec::new(),
                led_guide_path: None,
                evdev_main: None,
                evdev_touchpad: None,
                evdev_imu: None,
                evdev_secondary_main: None,
                evdev_secondary_imu: None,
                iio_imu_dir: host_iio_imu.clone(),
                stickless_six_btn_fightpad: false,
            });
        } else {
            devices.push(GamepadDevice {
                id: format!("deck:{node}"),
                name: "Steam Deck Controller".into(),
                kind: "steam_deck".into(),
                handheld_model: Some("steam_deck".into()),
                transport: "internal".into(),
                vid: "28de".into(),
                pid: deck_pid,
                battery_pct: None,
                battery_status: None,
                firmware_version: None,
                hardware_version: None,
                guide_led_pct: None,
                capabilities: GamepadCapabilities {
                    sticks: true,
                    left_stick: true,
                    right_stick: true,
                    triggers: true,
                    left_trigger: true,
                    right_trigger: true,
                    analog_triggers: true,
                    touchpad: true,
                    dual_trackpads: true,
                    touchpad_pressure: true,
                    multi_touch: false,
                    back_buttons: true,
                    stick_touch: true,
                    gyro: true,
                    rumble: true,
                    single_motor: false,
                    adaptive_triggers: false,
                    lightbar: false,
                    player_leds: false,
                    player_led_count: 0,
                    mute_button: false,
                    mute_led: false,
                    share_button: false,
                    guide_led: false,
                    rear_button_count: 4,
                    qam_button: true,
                    guide_button: true,
                    cc_button: false,
                    motor_arch: Some("trackpad_lra".into()),
                },
                hidraw_path: Some(deck_hid),
                dualsense_hidraw: None,
                joycon_hidraw: None,
                joycon_secondary_hidraw: None,
                led_rgb_path: None,
                led_player_paths: Vec::new(),
                led_secondary_player_paths: Vec::new(),
                led_guide_path: None,
                evdev_main: None,
                evdev_touchpad: None,
                evdev_imu: None,
                evdev_secondary_main: None,
                evdev_secondary_imu: None,
                iio_imu_dir: None,
                stickless_six_btn_fightpad: false,
            });
        }
    }

    let mut nodes = Vec::new();
    for entry in util::children(sys_root.join("class/input")) {
        let Some(event_name) = entry.file_name().map(|n| n.to_string_lossy().to_string()) else {
            continue;
        };
        if !event_name.starts_with("event") {
            continue;
        }
        let Some(dev_path) = resolve_evdev_dev_path(dev_root, &event_name) else {
            continue;
        };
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

        let Some(node_caps) =
            classify_evdev_node(&name, &ev_mask, &key_mask, &abs_mask, &ff_mask)
        else {
            continue;
        };

        let has_multi_touch = node_caps.role == NodeRole::Touchpad
            && parse_cap_bit(&abs_mask, ABS_MT_SLOT as usize)
            && parse_cap_bit(&abs_mask, ABS_MT_TRACKING_ID as usize);
        let is_stickless_six_btn_fightpad =
            is_stickless_six_btn_fightpad_caps(&node_caps, &key_mask);
        let has_share_button = node_caps.role == NodeRole::Main
            && (parse_cap_bit(&key_mask, KEY_RECORD as usize)
                || parse_cap_bit(&key_mask, KEY_SYSRQ as usize)
                || (parse_cap_bit(&key_mask, BTN_Z as usize) && !is_stickless_six_btn_fightpad));
        let has_qam_button = node_caps.role == NodeRole::Main
            && parse_cap_bit(&key_mask, BTN_TRIGGER_HAPPY5 as usize);
        let has_guide_button = node_caps.role == NodeRole::Main
            && parse_cap_bit(&key_mask, BTN_MODE as usize);
        nodes.push(EvdevNode {
            event_name,
            sys_dev_dir: dev_dir,
            dev_path,
            name,
            vid,
            pid,
            bustype,
            phys,
            uniq,
            role: node_caps.role,
            has_sticks: node_caps.has_sticks,
            has_left_stick: node_caps.has_left_stick,
            has_right_stick: node_caps.has_right_stick,
            has_triggers: node_caps.has_triggers,
            has_analog_triggers: node_caps.has_analog_triggers,
            has_back_buttons: node_caps.has_back_buttons,
            rear_button_count: node_caps.rear_button_count,
            has_rumble: node_caps.has_rumble,
            has_multi_touch,
            has_share_button,
            has_qam_button,
            has_guide_button,
            is_stickless_six_btn_fightpad,
        });
    }

    nodes.sort_by(|a, b| {
        (parse_evdev_index(&a.event_name), &a.event_name)
            .cmp(&(parse_evdev_index(&b.event_name), &b.event_name))
    });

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

    let has_handheld_host = host_handheld.is_some();
    for (_group_key, group_nodes) in groups {
        let Some(main_node) = group_nodes
            .iter()
            .filter(|n| n.role == NodeRole::Main)
            .max_by_key(|n| {
                let builtin_rank = if has_handheld_host {
                    builtin_evdev_rank_key(&n.sys_dev_dir, &n.event_name)
                } else {
                    None
                };
                (
                    builtin_rank,
                    (
                        n.has_left_stick && n.has_right_stick,
                        n.has_sticks,
                        n.has_left_stick,
                        n.has_triggers,
                        n.has_rumble,
                    ),
                    std::cmp::Reverse(parse_evdev_index(&n.event_name)),
                    std::cmp::Reverse(n.event_name.clone()),
                )
            })
        else {
            continue;
        };
        let touch_node = group_nodes.iter().find(|n| n.role == NodeRole::Touchpad);
        let imu_node = group_nodes.iter().find(|n| n.role == NodeRole::Imu);

        let kind = classify_controller_kind(&main_node.vid, &main_node.pid, &main_node.name);
        let is_dualsense = kind == "dualsense";
        let is_joycon_single = kind == "joycon_l" || kind == "joycon_r";
        let dualsense_hidraw = if is_dualsense {
            find_external_hidraw(
                sys_root,
                dev_root,
                &main_node.vid,
                &main_node.pid,
                &main_node.uniq,
                &main_node.phys,
            )
        } else {
            None
        };
        let joycon_hidraw = if is_joycon_single {
            find_external_hidraw(
                sys_root,
                dev_root,
                &main_node.vid,
                &main_node.pid,
                &main_node.uniq,
                &main_node.phys,
            )
        } else {
            None
        };
        let (led_rgb_path, led_player_paths, led_guide_path) =
            find_controller_leds(sys_root, &main_node.sys_dev_dir);
        let guide_led_pct = led_guide_path.as_deref().and_then(read_guide_led_pct);
        let (battery_pct, battery_status) =
            find_controller_battery(sys_root, &main_node.sys_dev_dir, &main_node.uniq);
        let (firmware_version, hardware_version) =
            read_controller_versions(&main_node.sys_dev_dir);

        let has_ds_hid = is_dualsense && dualsense_hidraw.is_some();
        let player_led_count = if !led_player_paths.is_empty() {
            led_player_paths.len().min(8) as u8
        } else if has_ds_hid {
            5
        } else {
            0
        };
        let is_joycon_l = kind == "joycon_l";
        let is_joycon_r = kind == "joycon_r";
        let is_steam_controller = kind == "steam_controller";
        let is_sc_classic = is_steam_controller
            && matches!(main_node.pid.to_ascii_lowercase().as_str(), "1102" | "1142" | "1106" | "1104");
        let is_sc_modern = is_steam_controller && !is_sc_classic;
        let left_stick = if is_joycon_r {
            false
        } else if is_joycon_l {
            main_node.has_left_stick
        } else {
            main_node.has_left_stick || (main_node.has_sticks && !main_node.has_right_stick)
        };
        let right_stick = if is_joycon_l || is_sc_classic {
            false
        } else if is_joycon_r {
            main_node.has_right_stick
        } else {
            main_node.has_right_stick || (main_node.has_sticks && !main_node.has_left_stick)
        };
        let left_trigger = if is_joycon_r { false } else { main_node.has_triggers };
        let right_trigger = if is_joycon_l { false } else { main_node.has_triggers };
        let single_motor = is_joycon_l || is_joycon_r;
        let rear_button_count = main_node.rear_button_count;
        let transport = classify_transport(&main_node.bustype);
        let motor_arch = detect_motor_arch(
            &kind,
            &main_node.vid,
            &main_node.pid,
            &main_node.name,
            main_node.has_rumble || is_steam_controller,
            host_has_lra_ic,
            transport == "internal",
        );
        devices.push(GamepadDevice {
            id: format!("evdev:{}", main_node.event_name),
            name: main_node.name.clone(),
            kind,
            handheld_model: None,
            transport,
            vid: main_node.vid.clone(),
            pid: main_node.pid.clone(),
            battery_pct,
            battery_status,
            firmware_version,
            hardware_version,
            guide_led_pct,
            capabilities: GamepadCapabilities {
                sticks: main_node.has_sticks || is_steam_controller,
                left_stick: left_stick || is_steam_controller,
                right_stick,
                triggers: main_node.has_triggers || is_steam_controller,
                left_trigger: left_trigger || is_steam_controller,
                right_trigger: right_trigger || is_steam_controller,
                analog_triggers: if is_joycon_l || is_joycon_r {
                    false
                } else {
                    main_node.has_analog_triggers || is_steam_controller
                },
                touchpad: touch_node.is_some() || is_steam_controller,
                dual_trackpads: is_steam_controller,
                touchpad_pressure: is_sc_modern,
                multi_touch: touch_node.map(|n| n.has_multi_touch).unwrap_or(false),
                back_buttons: if is_steam_controller {
                    rear_button_count > 0
                } else {
                    main_node.has_back_buttons
                },
                stick_touch: is_sc_modern,
                gyro: imu_node.is_some() || joycon_hidraw.is_some() || is_steam_controller,
                rumble: main_node.has_rumble || is_steam_controller,
                single_motor,
                adaptive_triggers: has_ds_hid,
                lightbar: led_rgb_path.is_some() || has_ds_hid,
                player_leds: player_led_count > 0,
                player_led_count,
                mute_button: has_ds_hid,
                mute_led: has_ds_hid,
                share_button: main_node.has_share_button,
                guide_led: led_guide_path.is_some(),
                rear_button_count,
                qam_button: is_sc_modern || main_node.has_qam_button,
                guide_button: is_steam_controller || main_node.has_guide_button || led_guide_path.is_some(),
                cc_button: false,
                motor_arch,
            },
            hidraw_path: None,
            dualsense_hidraw,
            joycon_hidraw,
            joycon_secondary_hidraw: None,
            led_rgb_path,
            led_player_paths,
            led_secondary_player_paths: Vec::new(),
            led_guide_path,
            evdev_main: Some(main_node.dev_path.clone()),
            evdev_touchpad: touch_node.map(|n| n.dev_path.clone()),
            evdev_imu: imu_node.map(|n| n.dev_path.clone()),
            evdev_secondary_main: None,
            evdev_secondary_imu: None,
            iio_imu_dir: None,
            stickless_six_btn_fightpad: main_node.is_stickless_six_btn_fightpad,
        });
    }

    // Synthesize a paired Joy-Con (L+R) virtual tester target when both individual Joy-Cons are
    // connected directly via hid-nintendo (without joycond already providing a Combined device).
    let has_native_pair = devices.iter().any(|d| d.kind == "joycon_pair");
    if !has_native_pair {
        let left_idx = devices.iter().position(|d| d.kind == "joycon_l");
        let right_idx = devices.iter().position(|d| d.kind == "joycon_r");
        if let (Some(li), Some(ri)) = (left_idx, right_idx) {
            let left = devices[li].clone();
            let right = devices[ri].clone();
            let left_ev = left.id.strip_prefix("evdev:").unwrap_or(&left.id);
            let right_ev = right.id.strip_prefix("evdev:").unwrap_or(&right.id);
            let battery_pct = match (left.battery_pct, right.battery_pct) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (a, b) => a.or(b),
            };
            let battery_status = match (&left.battery_status, &right.battery_status) {
                (Some(s), _) if s.eq_ignore_ascii_case("Charging") => Some(s.clone()),
                (_, Some(s)) if s.eq_ignore_ascii_case("Charging") => Some(s.clone()),
                (a, b) => a.clone().or_else(|| b.clone()),
            };
            let player_led_count = left
                .capabilities
                .player_led_count
                .max(right.capabilities.player_led_count);
            let paired = GamepadDevice {
                id: format!("joycon_pair:{left_ev}+{right_ev}"),
                name: "Joy-Con (L+R)".into(),
                kind: "joycon_pair".into(),
                handheld_model: None,
                transport: left.transport.clone(),
                vid: "057e".into(),
                pid: "2006/2007".into(),
                battery_pct,
                battery_status,
                firmware_version: left.firmware_version.or(right.firmware_version),
                hardware_version: left.hardware_version.or(right.hardware_version),
                guide_led_pct: right.guide_led_pct.or(left.guide_led_pct),
                capabilities: GamepadCapabilities {
                    sticks: left.capabilities.sticks || right.capabilities.sticks,
                    left_stick: left.capabilities.left_stick,
                    right_stick: right.capabilities.right_stick,
                    triggers: left.capabilities.triggers || right.capabilities.triggers,
                    left_trigger: left.capabilities.left_trigger,
                    right_trigger: right.capabilities.right_trigger,
                    analog_triggers: false,
                    touchpad: false,
                    dual_trackpads: false,
                    touchpad_pressure: false,
                    multi_touch: false,
                    back_buttons: false,
                    stick_touch: false,
                    gyro: left.capabilities.gyro || right.capabilities.gyro,
                    rumble: left.capabilities.rumble || right.capabilities.rumble,
                    single_motor: false,
                    adaptive_triggers: false,
                    lightbar: false,
                    player_leds: player_led_count > 0,
                    player_led_count,
                    mute_button: false,
                    mute_led: false,
                    share_button: left.capabilities.share_button,
                    guide_led: right.capabilities.guide_led || left.capabilities.guide_led,
                    rear_button_count: 0,
                    qam_button: false,
                    guide_button: right.capabilities.guide_button || left.capabilities.guide_button,
                    cc_button: false,
                    motor_arch: if left.capabilities.rumble || right.capabilities.rumble {
                        Some("hd_lra".into())
                    } else {
                        None
                    },
                },
                hidraw_path: None,
                dualsense_hidraw: None,
                joycon_hidraw: left.joycon_hidraw,
                joycon_secondary_hidraw: right.joycon_hidraw,
                led_rgb_path: None,
                led_player_paths: left.led_player_paths,
                led_secondary_player_paths: right.led_player_paths,
                led_guide_path: right.led_guide_path.or(left.led_guide_path),
                evdev_main: left.evdev_main,
                evdev_touchpad: None,
                evdev_imu: left.evdev_imu,
                evdev_secondary_main: right.evdev_main,
                evdev_secondary_imu: right.evdev_imu,
                iio_imu_dir: None,
                stickless_six_btn_fightpad: false,
            };
            let insert_at = li.min(ri);
            devices.insert(insert_at, paired);
        }
    }

    // On non-Deck handheld PCs without UHID Deck emulation, promote the built-in evdev MCU
    // controller to slot 0 with `transport: "internal"`, `kind: "handheld_pc"`, DMI model hint,
    // and platform IIO 6-axis IMU linkage when present.
    if let Some(host) = host_handheld.as_ref() {
        let already_has_internal = devices.iter().any(|d| d.transport == "internal");
        let mut best_idx: Option<(usize, BuiltinEvdevRankKey)> = None;
        for (idx, dev) in devices.iter().enumerate() {
            if dev.transport == "bluetooth" || dev.transport == "internal" {
                continue;
            }
            let Some(ev_name) = dev.id.strip_prefix("evdev:") else {
                continue;
            };
            let ev_sys_dir = sys_root.join("class/input").join(ev_name).join("device");
            let Some(rank) = builtin_evdev_rank_key(&ev_sys_dir, ev_name) else {
                continue;
            };
            if best_idx.as_ref().is_none_or(|(_, best_rank)| rank > *best_rank) {
                best_idx = Some((idx, rank));
            }
        }

        if already_has_internal {
            // InputPlumber / HHD virtual Deck hidraw is active and exclusively grabs the physical
            // onboard MCU evdev node (score >= 85): suppress that dead shadow evdev entry while
            // preserving any genuine external USB/Bluetooth controllers.
            if let Some((idx, rank)) = best_idx
                && rank.0 >= 85
            {
                devices.remove(idx);
            }
        } else if let Some((idx, _)) = best_idx {
            let mut builtin = devices.remove(idx);
            let builtin_key_mask = builtin
                .id
                .strip_prefix("evdev:")
                .map(|ev| read_trimmed(sys_root.join("class/input").join(ev).join("device/capabilities/key")))
                .unwrap_or_default();
            let hh_rear = handheld_evdev_rear_count(&builtin_key_mask);
            let has_guide = parse_cap_bit(&builtin_key_mask, BTN_MODE as usize);
            let has_north = parse_cap_bit(&builtin_key_mask, BTN_NORTH as usize);
            builtin.kind = "handheld_pc".into();
            builtin.stickless_six_btn_fightpad = false;
            builtin.handheld_model = Some(host.model.clone());
            builtin.transport = "internal".into();
            if is_generic_xinput_name(&builtin.name)
                || builtin.name.to_ascii_lowercase().contains("inputplumber")
                || builtin.name.to_ascii_lowercase().contains("handheld daemon")
            {
                builtin.name = host.display_name.clone();
            }
            builtin.battery_pct = None;
            builtin.battery_status = None;
            builtin.capabilities.stick_touch = false;
            if host.has_dual_trackpads && builtin.capabilities.touchpad {
                builtin.capabilities.dual_trackpads = true;
            } else {
                builtin.capabilities.dual_trackpads = false;
            }
            builtin.capabilities.rear_button_count = hh_rear;
            builtin.capabilities.back_buttons = hh_rear > 0;
            builtin.capabilities.share_button =
                parse_cap_bit(&builtin_key_mask, KEY_RECORD as usize)
                || parse_cap_bit(&builtin_key_mask, KEY_SYSRQ as usize);
            builtin.capabilities.qam_button =
                parse_cap_bit(&builtin_key_mask, BTN_TRIGGER_HAPPY5 as usize);
            builtin.capabilities.guide_button = has_guide;
            builtin.capabilities.cc_button = matches!(
                host.model.as_str(),
                "rog_xbox_ally_x" | "rog_xbox_ally"
            ) && has_guide
                && has_north;
            if builtin.capabilities.rumble {
                builtin.capabilities.motor_arch = Some("hd_lra".into());
            }
            if builtin.evdev_imu.is_none() && host_iio_imu.is_some() {
                builtin.iio_imu_dir = host_iio_imu.clone();
                builtin.capabilities.gyro = true;
            }
            devices.insert(0, builtin);
        }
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
    pub triggers_on_gas_brake: bool,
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
            triggers_on_gas_brake: false,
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
        BTN_TRIGGER_HAPPY1 | BTN_GEAR_DOWN => Some(BTN_L4),
        BTN_TRIGGER_HAPPY2 | BTN_GEAR_UP => Some(BTN_R4),
        BTN_TRIGGER_HAPPY3 => Some(BTN_L5),
        BTN_TRIGGER_HAPPY4 => Some(BTN_R5),
        c if c == BTN_TRIGGER_HAPPY5 => Some(BTN_QAM),
        KEY_RECORD | KEY_SYSRQ | BTN_Z => Some(BTN_SHARE),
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
    apply_evdev_main_event_for_kind(frame, cal, "generic", kind, code, value);
}

pub fn apply_evdev_main_event_for_kind(
    frame: &mut GamepadFrame,
    cal: &EvdevAxisCalibration,
    controller_kind: &str,
    kind: u16,
    code: u16,
    value: i32,
) {
    match kind {
        EV_KEY => {
            // hid-nintendo maps Joy-Con side rail SL/SR onto the opposite side's unused shoulder/trigger codes.
            if controller_kind == "joycon_l" {
                let rail_bit = match code {
                    BTN_TR => Some(BTN_SL_L),
                    BTN_TR2 => Some(BTN_SR_L),
                    _ => None,
                };
                if let Some(bit) = rail_bit {
                    if value != 0 {
                        frame.buttons |= bit;
                    } else {
                        frame.buttons &= !bit;
                    }
                    return;
                }
            } else if controller_kind == "joycon_r" {
                let rail_bit = match code {
                    BTN_TL => Some(BTN_SL_R),
                    BTN_TL2 => Some(BTN_SR_R),
                    _ => None,
                };
                if let Some(bit) = rail_bit {
                    if value != 0 {
                        frame.buttons |= bit;
                    } else {
                        frame.buttons &= !bit;
                    }
                    return;
                }
            }
            let mapped_bit = if matches!(controller_kind, "dualsense" | "dualshock") {
                match code {
                    // Linux hid-playstation reports positional codes:
                    // BTN_NORTH (0x133) = Triangle (top -> BTN_Y), BTN_WEST (0x134) = Square (left -> BTN_X).
                    BTN_NORTH => Some(BTN_Y),
                    BTN_WEST => Some(BTN_X),
                    _ => evdev_button_bit(code),
                }
            } else if controller_kind == "handheld_pc" {
                match code {
                    BTN_C => Some(BTN_L4),
                    BTN_Z => Some(BTN_R4),
                    BTN_TRIGGER_HAPPY5 => Some(BTN_QAM),
                    _ => evdev_button_bit(code),
                }
            } else if controller_kind == "steam_controller" {
                match code {
                    BTN_TRIGGER_HAPPY5 => Some(BTN_QAM),
                    _ => evdev_button_bit(code),
                }
            } else if controller_kind == "generic_no_share" {
                match code {
                    BTN_Z => None,
                    _ => evdev_button_bit(code),
                }
            } else {
                evdev_button_bit(code)
            };
            if let Some(bit) = mapped_bit {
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
                if controller_kind == "steam_controller_classic" {
                    let nx = (cal.abs_rx.normalize_signed(value) * 0.5 + 0.5).clamp(0.0, 1.0);
                    frame.right_pad.x = nx;
                    frame.right_pad.touched = (nx - 0.5).abs() > 0.02 || (frame.right_pad.y - 0.5).abs() > 0.02;
                } else {
                    frame.rs_raw_x = value;
                    frame.rs_x = cal.abs_rx.normalize_signed(value);
                }
            }
            ABS_RY => {
                if controller_kind == "steam_controller_classic" {
                    let ny = (cal.abs_ry.normalize_signed(value) * 0.5 + 0.5).clamp(0.0, 1.0);
                    frame.right_pad.y = ny;
                    frame.right_pad.touched = (frame.right_pad.x - 0.5).abs() > 0.02 || (ny - 0.5).abs() > 0.02;
                } else {
                    frame.rs_raw_y = value;
                    frame.rs_y = cal.abs_ry.normalize_signed(value);
                }
            }
            ABS_Z => {
                if cal.triggers_on_gas_brake {
                    frame.rs_raw_x = value;
                    frame.rs_x = cal.abs_rx.normalize_signed(value);
                } else {
                    frame.l2_raw = value;
                    frame.l2 = cal.abs_z.normalize_unit(value);
                }
            }
            ABS_RZ => {
                if cal.triggers_on_gas_brake {
                    frame.rs_raw_y = value;
                    frame.rs_y = cal.abs_ry.normalize_signed(value);
                } else {
                    frame.r2_raw = value;
                    frame.r2 = cal.abs_rz.normalize_unit(value);
                }
            }
            ABS_BRAKE => {
                frame.l2_raw = value;
                frame.l2 = cal.abs_z.normalize_unit(value);
            }
            ABS_GAS => {
                frame.r2_raw = value;
                frame.r2 = cal.abs_rz.normalize_unit(value);
            }
            ABS_HAT2Y => {
                frame.l2_raw = value;
                frame.l2 = cal.abs_z.normalize_unit(value);
            }
            ABS_HAT2X => {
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
                if value == 0 {
                    frame.left_pad.touched = frame.left_pad.pressed;
                    frame.second_finger.touched = false;
                    if !frame.left_pad.pressed {
                        frame.left_pad.x = 0.5;
                        frame.left_pad.y = 0.5;
                    }
                    frame.second_finger.x = 0.5;
                    frame.second_finger.y = 0.5;
                } else {
                    frame.left_pad.touched = true;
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
            ABS_MT_SLOT => {
                frame.mt_slot = value.clamp(0, 1);
            }
            ABS_MT_TRACKING_ID => {
                let down = value >= 0;
                if frame.mt_slot == 1 {
                    frame.second_finger.touched = down;
                    if !down {
                        frame.second_finger.x = 0.5;
                        frame.second_finger.y = 0.5;
                    }
                } else {
                    frame.left_pad.touched = down || frame.left_pad.pressed;
                    if !down && !frame.left_pad.pressed {
                        frame.left_pad.x = 0.5;
                        frame.left_pad.y = 0.5;
                    }
                }
            }
            ABS_X => {
                frame.left_pad.x = cal.pad_x.normalize_unit(value);
            }
            ABS_Y => {
                frame.left_pad.y = cal.pad_y.normalize_unit(value);
            }
            ABS_MT_POSITION_X => {
                let nx = cal.pad_x.normalize_unit(value);
                if frame.mt_slot == 1 {
                    frame.second_finger.x = nx;
                    frame.second_finger.touched = true;
                } else {
                    frame.left_pad.x = nx;
                }
            }
            ABS_MT_POSITION_Y => {
                let ny = cal.pad_y.normalize_unit(value);
                if frame.mt_slot == 1 {
                    frame.second_finger.y = ny;
                    frame.second_finger.touched = true;
                } else {
                    frame.left_pad.y = ny;
                }
            }
            _ => {}
        },
        _ => {}
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DualSenseHidExtras {
    pub mute: bool,
    pub pad_pressed: bool,
    pub finger0: Option<(bool, f64, f64)>,
    pub finger1: Option<(bool, f64, f64)>,
}

fn decode_dualsense_touch_point(slice: &[u8]) -> (bool, f64, f64) {
    let active = (slice[0] & 0x80) == 0;
    if !active {
        return (false, 0.5, 0.5);
    }
    let raw_x = (slice[1] as u16) | (((slice[2] & 0x0f) as u16) << 8);
    let raw_y = ((slice[2] >> 4) as u16) | ((slice[3] as u16) << 4);
    let x = (raw_x as f64 / 1919.0).clamp(0.0, 1.0);
    let y = (raw_y as f64 / 1079.0).clamp(0.0, 1.0);
    (true, x, y)
}

/// Extract DualSense Mute button, Touchpad click, and 2-finger Touchpad coordinates
/// directly from raw hidraw input reports (USB 0x01 and Bluetooth 0x31), bypassing
/// evdev EVIOCGRAB by Steam Input / gamescope.
pub fn parse_dualsense_hid_extras(data: &[u8]) -> Option<DualSenseHidExtras> {
    let (btn2_idx, tp_idx) = if data.len() >= 11 && data[0] == 0x01 {
        (10usize, 33usize)
    } else if data.len() >= 12 && data[0] == 0x31 {
        (11usize, 34usize)
    } else {
        return None;
    };
    let btn2 = data[btn2_idx];
    let mute = (btn2 & 0x04) != 0;
    let pad_pressed = (btn2 & 0x02) != 0;
    let (finger0, finger1) = if data.len() >= tp_idx + 8 {
        (
            Some(decode_dualsense_touch_point(&data[tp_idx..tp_idx + 4])),
            Some(decode_dualsense_touch_point(&data[tp_idx + 4..tp_idx + 8])),
        )
    } else {
        (None, None)
    };
    Some(DualSenseHidExtras {
        mute,
        pad_pressed,
        finger0,
        finger1,
    })
}

/// Extract DualSense microphone Mute button state from raw hidraw input report.
/// USB Report 0x01: byte 10 bit 0x04; Bluetooth Report 0x31: byte 11 bit 0x04.
pub fn parse_dualsense_mute_button(data: &[u8]) -> Option<bool> {
    parse_dualsense_hid_extras(data).map(|e| e.mute)
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct JoyConHidSample {
    pub is_left: bool,
    pub buttons: u32,
    pub stick_raw_x: i32,
    pub stick_raw_y: i32,
    pub trigger: f64,
    pub accel: Vec3,
    pub gyro: Vec3,
}

/// Passive read-only parser for Nintendo Switch Joy-Con Standard Full Input Report (0x30, 49 bytes).
/// Reads factory-centered 12-bit stick coordinates, all buttons including SL/SR side rail keys,
/// and 3-sample averaged 6-axis LSM6DS3H IMU readings without writing any HID commands.
pub fn parse_joycon_hid_report(data: &[u8], is_left: bool) -> Option<JoyConHidSample> {
    if data.len() < 49 || data[0] != 0x30 {
        return None;
    }
    let b3 = data[3];
    let b4 = data[4];
    let b5 = data[5];

    let mut buttons: u32 = 0;
    let trigger: f64;
    let (stick_raw_x, stick_raw_y) = if is_left {
        if (b5 & 0x01) != 0 { buttons |= BTN_DD; }
        if (b5 & 0x02) != 0 { buttons |= BTN_DU; }
        if (b5 & 0x04) != 0 { buttons |= BTN_DR; }
        if (b5 & 0x08) != 0 { buttons |= BTN_DL; }
        if (b5 & 0x10) != 0 { buttons |= BTN_SR_L; }
        if (b5 & 0x20) != 0 { buttons |= BTN_SL_L; }
        if (b5 & 0x40) != 0 { buttons |= BTN_L1; }
        trigger = if (b5 & 0x80) != 0 { 1.0 } else { 0.0 };
        if (b4 & 0x01) != 0 { buttons |= BTN_VIEW; }
        if (b4 & 0x08) != 0 { buttons |= BTN_L3; }
        if (b4 & 0x20) != 0 { buttons |= BTN_SHARE; }
        let lx = (data[6] as i32) | (((data[7] & 0x0f) as i32) << 8);
        let ly = ((data[7] >> 4) as i32) | ((data[8] as i32) << 4);
        (lx, ly)
    } else {
        if (b3 & 0x01) != 0 { buttons |= BTN_Y; }
        if (b3 & 0x02) != 0 { buttons |= BTN_X; }
        if (b3 & 0x04) != 0 { buttons |= BTN_A; } // Nintendo B -> BTN_SOUTH slot
        if (b3 & 0x08) != 0 { buttons |= BTN_B; } // Nintendo A -> BTN_EAST slot
        if (b3 & 0x10) != 0 { buttons |= BTN_SR_R; }
        if (b3 & 0x20) != 0 { buttons |= BTN_SL_R; }
        if (b3 & 0x40) != 0 { buttons |= BTN_R1; }
        trigger = if (b3 & 0x80) != 0 { 1.0 } else { 0.0 };
        if (b4 & 0x02) != 0 { buttons |= BTN_MENU; }
        if (b4 & 0x04) != 0 { buttons |= BTN_R3; }
        if (b4 & 0x10) != 0 { buttons |= BTN_STEAM; }
        let rx = (data[9] as i32) | (((data[10] & 0x0f) as i32) << 8);
        let ry = ((data[10] >> 4) as i32) | ((data[11] as i32) << 4);
        (rx, ry)
    };

    // Average the 3 6-axis IMU frames inside the 49-byte 0x30 packet (LSM6DS3H: 4096 LSB/g, 16.384 LSB/dps).
    let (mut ax_sum, mut ay_sum, mut az_sum) = (0.0f64, 0.0f64, 0.0f64);
    let (mut gx_sum, mut gy_sum, mut gz_sum) = (0.0f64, 0.0f64, 0.0f64);
    for s in 0..3 {
        let base = 13 + s * 12;
        ax_sum += le_i16(data, base) as f64;
        ay_sum += le_i16(data, base + 2) as f64;
        az_sum += le_i16(data, base + 4) as f64;
        gx_sum += le_i16(data, base + 6) as f64;
        gy_sum += le_i16(data, base + 8) as f64;
        gz_sum += le_i16(data, base + 10) as f64;
    }
    let ax = (ax_sum / 3.0) / 4096.0;
    let ay = (ay_sum / 3.0) / 4096.0;
    let az = (az_sum / 3.0) / 4096.0;
    let gx = (gx_sum / 3.0) / 16.384;
    let gy = (gy_sum / 3.0) / 16.384;
    let gz = (gz_sum / 3.0) / 16.384;

    // Align vertical Joy-Con L & mirrored Joy-Con R PCB axes to consistent viewer coordinates:
    // screen +X right, +Y forward/up, +Z out of controller face (+1g flat face-up).
    let (accel, gyro) = if is_left {
        (Vec3 { x: ay, y: ax, z: az }, Vec3 { x: gy, y: gx, z: gz })
    } else {
        (Vec3 { x: -ay, y: ax, z: -az }, Vec3 { x: -gy, y: gx, z: -gz })
    };

    Some(JoyConHidSample {
        is_left,
        buttons,
        stick_raw_x,
        stick_raw_y,
        trigger,
        accel,
        gyro,
    })
}

fn normalize_joycon_stick(raw: i32, invert: bool, span: &mut f64) -> f64 {
    let mut delta = (raw as f64) - 2048.0;
    if invert {
        delta = -delta;
    }
    let abs_d = delta.abs();
    if abs_d > *span && abs_d <= 2048.0 {
        *span = abs_d;
    }
    (delta / *span).clamp(-1.0, 1.0)
}

/// Detect whether hid-nintendo's evdev stick calibration is broken/mismatched relative to the
/// controller's raw 12-bit 0x30 report. Official Joy-Cons with intact SPI calibration never sit
/// at raw ~2048 while evdev reports >35% deflection, so official Joy-Cons stay untouched on evdev.
pub fn joycon_evdev_stick_corrupt(
    evdev_norm_x: f64,
    evdev_norm_y: f64,
    hid_raw_x: i32,
    hid_raw_y: i32,
) -> bool {
    let hid_near_center = (hid_raw_x - 2048).abs() <= 180 && (hid_raw_y - 2048).abs() <= 180;
    let evdev_severely_skewed = evdev_norm_x.abs() > 0.35 || evdev_norm_y.abs() > 0.35;
    hid_near_center && evdev_severely_skewed
}

pub fn vec3_norm(v: Vec3) -> f64 {
    (v.x * v.x + v.y * v.y + v.z * v.z).sqrt()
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

fn query_eviocgkey(fd: libc::c_int, key_bits: &mut [u8; KEY_BITMAP_LEN]) -> libc::c_int {
    unsafe { libc::ioctl(fd, EVIOCGKEY_96, key_bits.as_mut_ptr()) }
}

pub(crate) fn sync_evdev_key_bitmap(
    key_bits: &[u8; KEY_BITMAP_LEN],
    frame: &mut GamepadFrame,
    cal: &EvdevAxisCalibration,
    controller_kind: &str,
    hat_dpad_bits: u32,
) {
    const WATCHED_KEYS: &[u16] = &[
        BTN_SOUTH,
        BTN_EAST,
        BTN_NORTH,
        BTN_WEST,
        BTN_TL,
        BTN_TR,
        BTN_TL2,
        BTN_TR2,
        BTN_SELECT,
        BTN_START,
        BTN_MODE,
        BTN_THUMBL,
        BTN_THUMBR,
        BTN_DPAD_UP,
        BTN_DPAD_DOWN,
        BTN_DPAD_LEFT,
        BTN_DPAD_RIGHT,
        BTN_TRIGGER_HAPPY1,
        BTN_TRIGGER_HAPPY2,
        BTN_TRIGGER_HAPPY3,
        BTN_TRIGGER_HAPPY4,
        BTN_TRIGGER_HAPPY5,
        BTN_GEAR_DOWN,
        BTN_GEAR_UP,
        KEY_RECORD,
        KEY_SYSRQ,
        BTN_C,
        BTN_Z,
    ];
    let mut clearable_buttons: u32 = 0;
    let mut agg_buttons: u32 = 0;
    let mut tl2_pressed = false;
    let mut tr2_pressed = false;
    for &code in WATCHED_KEYS {
        let mut probe = GamepadFrame::default();
        apply_evdev_main_event_for_kind(&mut probe, cal, controller_kind, EV_KEY, code, 1);
        clearable_buttons |= probe.buttons;
        let idx = (code as usize) / 8;
        let bit = (code as usize) % 8;
        let pressed = idx < key_bits.len() && ((key_bits[idx] >> bit) & 1) != 0;
        if pressed {
            agg_buttons |= probe.buttons;
            if probe.l2 > 0.0 {
                tl2_pressed = true;
            }
            if probe.r2 > 0.0 {
                tr2_pressed = true;
            }
        }
    }
    frame.buttons = (frame.buttons & !clearable_buttons) | agg_buttons | hat_dpad_bits;
    if frame.l2_raw == 0 && controller_kind != "joycon_r" {
        frame.l2 = if tl2_pressed { 1.0 } else { 0.0 };
    }
    if frame.r2_raw == 0 && controller_kind != "joycon_l" {
        frame.r2 = if tr2_pressed { 1.0 } else { 0.0 };
    }
}

fn sync_evdev_initial_state(
    fd: libc::c_int,
    frame: &mut GamepadFrame,
    cal: &EvdevAxisCalibration,
    controller_kind: &str,
) {
    const WATCHED_AXES: &[u16] = &[
        ABS_X, ABS_Y, ABS_Z, ABS_RX, ABS_RY, ABS_RZ, ABS_BRAKE, ABS_GAS, ABS_HAT0X, ABS_HAT0Y,
        ABS_HAT2X, ABS_HAT2Y,
    ];
    let mut hat_dpad_bits: u32 = 0;
    for &axis in WATCHED_AXES {
        if let Some(info) = read_abs_info(fd, axis) {
            if info.maximum > info.minimum {
                apply_evdev_main_event_for_kind(frame, cal, controller_kind, EV_ABS, axis, info.value);
                if matches!(axis, ABS_HAT0X | ABS_HAT0Y) {
                    hat_dpad_bits = frame.buttons & (BTN_DU | BTN_DD | BTN_DL | BTN_DR);
                }
            }
        }
    }
    let mut key_bits = [0u8; KEY_BITMAP_LEN];
    let rc = query_eviocgkey(fd, &mut key_bits);
    if rc >= 0 {
        sync_evdev_key_bitmap(&key_bits, frame, cal, controller_kind, hat_dpad_bits);
    }
}

pub(crate) fn deck_frame_has_activity(prev: &GamepadFrame, next: &GamepadFrame) -> bool {
    prev.buttons != next.buttons
        || (prev.ls_x - next.ls_x).abs() > 0.004
        || (prev.ls_y - next.ls_y).abs() > 0.004
        || (prev.rs_x - next.rs_x).abs() > 0.004
        || (prev.rs_y - next.rs_y).abs() > 0.004
        || (prev.l2 - next.l2).abs() > 0.004
        || (prev.r2 - next.r2).abs() > 0.004
        || prev.left_pad.touched != next.left_pad.touched
        || prev.left_pad.pressed != next.left_pad.pressed
        || prev.right_pad.touched != next.right_pad.touched
        || prev.right_pad.pressed != next.right_pad.pressed
        || (prev.left_pad.x - next.left_pad.x).abs() > 0.004
        || (prev.left_pad.y - next.left_pad.y).abs() > 0.004
        || (prev.right_pad.x - next.right_pad.x).abs() > 0.004
        || (prev.right_pad.y - next.right_pad.y).abs() > 0.004
        || (prev.gyro.x - next.gyro.x).abs() > 2.5
        || (prev.gyro.y - next.gyro.y).abs() > 2.5
        || (prev.gyro.z - next.gyro.z).abs() > 2.5
        || (prev.accel.x - next.accel.x).abs() > 0.03
        || (prev.accel.y - next.accel.y).abs() > 0.03
        || (prev.accel.z - next.accel.z).abs() > 0.03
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
    is_xbox_ally: bool,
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
        second_finger: PadSample { x: 0.5, y: 0.5, ..PadSample::default() },
        ..GamepadFrame::default()
    };
    let start = Instant::now();
    let mut last_emit = Instant::now() - EMIT_PACE;
    let mut last_activity = Instant::now();
    let mut dirty = true;
    let mut buttons_latch: u32 = 0;
    let mut has_prev_frame = false;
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
                    Ok(0) => return,
                    Ok(n) if n >= 56 => {
                        if let Some(mut frame) = parse_deck_raw_report(&buf[..n], device_id) {
                            frame.buttons = fold_xbox_ally_cc_chord(frame.buttons, is_xbox_ally);
                            frame.buttons_latch = frame.buttons;
                            tracker.record(start.elapsed().as_micros() as u64);
                            buttons_latch |= frame.buttons;
                            if !has_prev_frame || deck_frame_has_activity(&latest, &frame) {
                                last_activity = Instant::now();
                            }
                            latest = frame;
                            has_prev_frame = true;
                            dirty = true;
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
            latest.buttons_latch = buttons_latch | latest.buttons;
            latest.polling_hz = hz;
            latest.interval_ms = interval_ms;
            latest.jitter_ms = jitter_ms;
            latest.packets = tracker.packets;
            emit(latest.to_json());
            buttons_latch = latest.buttons;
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
    let mut sec_main_file = dev
        .evdev_secondary_main
        .as_ref()
        .and_then(|p| open_nonblocking(p, false))
        .map(|(f, _)| f);
    let mut sec_imu_file = dev
        .evdev_secondary_imu
        .as_ref()
        .and_then(|p| open_nonblocking(p, false))
        .map(|(f, _)| f);
    let mut ds_hid_file = dev
        .dualsense_hidraw
        .as_ref()
        .and_then(|p| open_nonblocking(p, false))
        .map(|(f, _)| f);
    let mut jc_pri_hid_file = dev
        .joycon_hidraw
        .as_ref()
        .and_then(|p| open_nonblocking(p, false))
        .map(|(f, _)| f);
    let mut jc_sec_hid_file = dev
        .joycon_secondary_hidraw
        .as_ref()
        .and_then(|p| open_nonblocking(p, false))
        .map(|(f, _)| f);

    let main_fd = main_file.as_raw_fd();
    let has_rx = read_abs_info(main_fd, ABS_RX)
        .map(|i| i.maximum > i.minimum)
        .unwrap_or(false);
    let has_gas_brake = read_abs_info(main_fd, ABS_BRAKE)
        .map(|i| i.maximum > i.minimum)
        .unwrap_or(false)
        || read_abs_info(main_fd, ABS_GAS)
            .map(|i| i.maximum > i.minimum)
            .unwrap_or(false);
    let triggers_on_gas_brake = !has_rx && has_gas_brake;
    let mut cal = if triggers_on_gas_brake {
        EvdevAxisCalibration {
            abs_x: read_abs_range(main_fd, ABS_X, AxisRange::signed_default()),
            abs_y: read_abs_range(main_fd, ABS_Y, AxisRange::signed_default()),
            abs_rx: read_abs_range(main_fd, ABS_Z, AxisRange::signed_default()),
            abs_ry: read_abs_range(main_fd, ABS_RZ, AxisRange::signed_default()),
            abs_z: read_abs_range(main_fd, ABS_BRAKE, AxisRange::trigger_default()),
            abs_rz: read_abs_range(main_fd, ABS_GAS, AxisRange::trigger_default()),
            pad_x: AxisRange::pad_default(),
            pad_y: AxisRange { min: 0, max: 1080 },
            triggers_on_gas_brake: true,
        }
    } else {
        EvdevAxisCalibration {
            abs_x: read_abs_range(main_fd, ABS_X, AxisRange::signed_default()),
            abs_y: read_abs_range(main_fd, ABS_Y, AxisRange::signed_default()),
            abs_rx: read_abs_range(main_fd, ABS_RX, AxisRange::signed_default()),
            abs_ry: read_abs_range(main_fd, ABS_RY, AxisRange::signed_default()),
            abs_z: read_abs_info(main_fd, ABS_Z)
                .filter(|i| i.maximum > i.minimum)
                .map(|i| AxisRange { min: i.minimum, max: i.maximum })
                .unwrap_or_else(|| read_abs_range(main_fd, ABS_HAT2Y, AxisRange::trigger_default())),
            abs_rz: read_abs_info(main_fd, ABS_RZ)
                .filter(|i| i.maximum > i.minimum)
                .map(|i| AxisRange { min: i.minimum, max: i.maximum })
                .unwrap_or_else(|| read_abs_range(main_fd, ABS_HAT2X, AxisRange::trigger_default())),
            pad_x: AxisRange::pad_default(),
            pad_y: AxisRange { min: 0, max: 1080 },
            triggers_on_gas_brake: false,
        }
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
    let sec_cal = if let Some(sf) = sec_main_file.as_ref() {
        let sfd = sf.as_raw_fd();
        EvdevAxisCalibration {
            abs_x: read_abs_range(sfd, ABS_X, AxisRange::signed_default()),
            abs_y: read_abs_range(sfd, ABS_Y, AxisRange::signed_default()),
            abs_rx: read_abs_range(sfd, ABS_RX, AxisRange::signed_default()),
            abs_ry: read_abs_range(sfd, ABS_RY, AxisRange::signed_default()),
            abs_z: read_abs_range(sfd, ABS_Z, AxisRange::trigger_default()),
            abs_rz: read_abs_range(sfd, ABS_RZ, AxisRange::trigger_default()),
            pad_x: AxisRange::pad_default(),
            pad_y: AxisRange { min: 0, max: 1080 },
            triggers_on_gas_brake: false,
        }
    } else {
        EvdevAxisCalibration::default()
    };

    let read_imu_cal = |f: &fs::File| {
        let ifd = f.as_raw_fd();
        EvdevImuCalibration {
            accel_res_x: read_abs_resolution(ifd, ABS_X, 8192.0),
            accel_res_y: read_abs_resolution(ifd, ABS_Y, 8192.0),
            accel_res_z: read_abs_resolution(ifd, ABS_Z, 8192.0),
            gyro_res_x: read_abs_resolution(ifd, ABS_RX, default_gyro_res),
            gyro_res_y: read_abs_resolution(ifd, ABS_RY, default_gyro_res),
            gyro_res_z: read_abs_resolution(ifd, ABS_RZ, default_gyro_res),
            y_up: is_ps_imu,
        }
    };
    let imu_cal = imu_file
        .as_ref()
        .map(read_imu_cal)
        .unwrap_or_else(EvdevImuCalibration::default);
    let sec_imu_cal = sec_imu_file
        .as_ref()
        .map(read_imu_cal)
        .unwrap_or_else(EvdevImuCalibration::default);
    let primary_event_kind: &str = if dev.kind == "joycon_pair" && sec_main_file.is_some() {
        "joycon_l"
    } else if dev.kind == "steam_controller" && !dev.capabilities.right_stick {
        "steam_controller_classic"
    } else if dev.kind == "generic"
        && (!dev.capabilities.share_button || dev.stickless_six_btn_fightpad)
    {
        "generic_no_share"
    } else {
        dev.kind.as_str()
    };
    let mut primary_imu_buf = GamepadFrame::default();
    let mut sec_imu_buf = GamepadFrame::default();
    let mut active_imu_is_sec = sec_imu_file.is_some() && imu_file.is_none();
    let mut last_imu_switch = Instant::now() - Duration::from_secs(1);

    // Per-channel evdev-first state for Joy-Cons: official Joy-Cons stay 100% on evdev
    // (preserving Nintendo factory/user SPI stick & IMU calibration). Passive hidraw 0x30
    // fallback activates ONLY on a channel whose evdev calibration is objectively corrupt/dead.
    let jc_pri_is_left = primary_event_kind == "joycon_l";
    let mut pri_ev_x = read_abs_info(main_fd, if jc_pri_is_left { ABS_X } else { ABS_RX })
        .map(|i| {
            if jc_pri_is_left {
                cal.abs_x.normalize_signed(i.value)
            } else {
                cal.abs_rx.normalize_signed(i.value)
            }
        })
        .unwrap_or(0.0);
    let mut pri_ev_y = read_abs_info(main_fd, if jc_pri_is_left { ABS_Y } else { ABS_RY })
        .map(|i| {
            if jc_pri_is_left {
                cal.abs_y.normalize_signed(i.value)
            } else {
                cal.abs_ry.normalize_signed(i.value)
            }
        })
        .unwrap_or(0.0);
    let (mut sec_ev_x, mut sec_ev_y) = if let Some(sf) = sec_main_file.as_ref() {
        let sfd = sf.as_raw_fd();
        let rx = read_abs_info(sfd, ABS_RX)
            .map(|i| sec_cal.abs_rx.normalize_signed(i.value))
            .unwrap_or(0.0);
        let ry = read_abs_info(sfd, ABS_RY)
            .map(|i| sec_cal.abs_ry.normalize_signed(i.value))
            .unwrap_or(0.0);
        (rx, ry)
    } else {
        (0.0, 0.0)
    };
    let mut jc_pri_stick_fallback = false;
    let mut jc_sec_stick_fallback = false;
    let mut jc_pri_corrupt_streak: u8 = 0;
    let mut jc_sec_corrupt_streak: u8 = 0;
    let mut jc_pri_healthy_streak: u8 = 0;
    let mut jc_sec_healthy_streak: u8 = 0;
    let mut pri_evdev_imu_healthy = false;
    let mut sec_evdev_imu_healthy = false;
    let mut jc_pri_imu_fallback = imu_file.is_none() && jc_pri_hid_file.is_some();
    let mut jc_sec_imu_fallback = sec_imu_file.is_none() && jc_sec_hid_file.is_some();
    let mut jc_left_span = 1800.0f64;
    let mut jc_right_span = 1800.0f64;

    let iio_imu_dir = if imu_file.is_none() && sec_imu_file.is_none() {
        dev.iio_imu_dir.clone()
    } else {
        None
    };
    let mut last_iio_poll = Instant::now() - Duration::from_millis(40);
    let mut frame = GamepadFrame {
        device_id: dev.id.clone(),
        imu_available: imu_file.is_some()
            || sec_imu_file.is_some()
            || jc_pri_hid_file.is_some()
            || jc_sec_hid_file.is_some()
            || iio_imu_dir.is_some(),
        left_pad: PadSample { x: 0.5, y: 0.5, ..PadSample::default() },
        right_pad: PadSample { x: 0.5, y: 0.5, ..PadSample::default() },
        ..GamepadFrame::default()
    };
    // Sync initial held buttons and resting axis positions from evdev ioctls.
    let is_xbox_ally = matches!(
        dev.handheld_model.as_deref(),
        Some("rog_xbox_ally_x" | "rog_xbox_ally")
    );
    let has_sec_main = sec_main_file.is_some();
    let mut main_working = frame.clone();
    let mut sec_working = GamepadFrame::default();
    let mut ds_mute_pressed = false;
    sync_evdev_initial_state(main_fd, &mut main_working, &cal, primary_event_kind);
    if let Some(sf) = sec_main_file.as_ref() {
        sync_evdev_initial_state(sf.as_raw_fd(), &mut sec_working, &sec_cal, "joycon_r");
    }
    let mut main_committed = main_working.clone();
    let mut sec_committed = sec_working.clone();
    let sync_committed_to_frame = |dst: &mut GamepadFrame,
                                   m_com: &GamepadFrame,
                                   s_com: &GamepadFrame,
                                   mute_on: bool,
                                   pri_fb: bool,
                                   sec_fb: bool| {
        dst.buttons = m_com.buttons
            | (if has_sec_main { s_com.buttons } else { 0 })
            | (if mute_on { BTN_MUTE } else { 0 });
        if !pri_fb {
            if jc_pri_is_left || has_sec_main {
                dst.ls_x = m_com.ls_x;
                dst.ls_y = m_com.ls_y;
                dst.ls_raw_x = m_com.ls_raw_x;
                dst.ls_raw_y = m_com.ls_raw_y;
            } else {
                dst.ls_x = m_com.ls_x;
                dst.ls_y = m_com.ls_y;
                dst.ls_raw_x = m_com.ls_raw_x;
                dst.ls_raw_y = m_com.ls_raw_y;
                dst.rs_x = m_com.rs_x;
                dst.rs_y = m_com.rs_y;
                dst.rs_raw_x = m_com.rs_raw_x;
                dst.rs_raw_y = m_com.rs_raw_y;
            }
        }
        dst.l2 = m_com.l2;
        dst.l2_raw = m_com.l2_raw;
        if has_sec_main {
            if !sec_fb {
                dst.rs_x = s_com.rs_x;
                dst.rs_y = s_com.rs_y;
                dst.rs_raw_x = s_com.rs_raw_x;
                dst.rs_raw_y = s_com.rs_raw_y;
            }
            dst.r2 = s_com.r2;
            dst.r2_raw = s_com.r2_raw;
        } else {
            dst.r2 = m_com.r2;
            dst.r2_raw = m_com.r2_raw;
        }
        if primary_event_kind == "steam_controller_classic" {
            dst.right_pad = m_com.right_pad;
        }
    };
    sync_committed_to_frame(
        &mut frame,
        &main_committed,
        &sec_committed,
        ds_mute_pressed,
        jc_pri_stick_fallback,
        jc_sec_stick_fallback,
    );
    let mut buttons_latch: u32 = fold_xbox_ally_cc_chord(frame.buttons, is_xbox_ally);
    let mut main_syn_latch: u32 = 0;
    let mut sec_syn_latch: u32 = 0;
    let mut main_dropped = false;
    let mut sec_dropped = false;

    let mut tracker = PollingTracker::default();
    let mut imu_tracker = PollingTracker::default();
    let stream_start = Instant::now();
    let mut last_main_syn: Option<Instant> = None;
    let mut last_emit = stream_start - EMIT_PACE;
    let mut dirty = true;
    let mut events = Vec::with_capacity(64);
    const POLL_FATAL: libc::c_short = libc::POLLERR | libc::POLLHUP | libc::POLLNVAL;

    while !stop.load(Ordering::Acquire) {
        let mut pfds = Vec::with_capacity(8);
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
        let sec_main_idx = sec_main_file.as_ref().map(|f| {
            let idx = pfds.len();
            pfds.push(libc::pollfd { fd: f.as_raw_fd(), events: libc::POLLIN, revents: 0 });
            idx
        });
        let sec_imu_idx = sec_imu_file.as_ref().map(|f| {
            let idx = pfds.len();
            pfds.push(libc::pollfd { fd: f.as_raw_fd(), events: libc::POLLIN, revents: 0 });
            idx
        });
        let ds_hid_idx = ds_hid_file.as_ref().map(|f| {
            let idx = pfds.len();
            pfds.push(libc::pollfd { fd: f.as_raw_fd(), events: libc::POLLIN, revents: 0 });
            idx
        });
        let jc_pri_hid_idx = jc_pri_hid_file.as_ref().map(|f| {
            let idx = pfds.len();
            pfds.push(libc::pollfd { fd: f.as_raw_fd(), events: libc::POLLIN, revents: 0 });
            idx
        });
        let jc_sec_hid_idx = jc_sec_hid_file.as_ref().map(|f| {
            let idx = pfds.len();
            pfds.push(libc::pollfd { fd: f.as_raw_fd(), events: libc::POLLIN, revents: 0 });
            idx
        });

        let ready = unsafe { libc::poll(pfds.as_mut_ptr(), pfds.len() as libc::nfds_t, POLL_TIMEOUT_MS) };
        if ready > 0 {
            if (pfds[0].revents & POLL_FATAL) != 0 {
                break;
            }
            if (pfds[0].revents & libc::POLLIN) != 0 {
                events.clear();
                if !read_evdev_events(&mut main_file, &mut events) {
                    break;
                }
                for ev in &events {
                    if ev.kind == EV_SYN && ev.code == SYN_DROPPED {
                        main_dropped = true;
                        main_working = main_committed.clone();
                        main_syn_latch = 0;
                        continue;
                    }
                    if ev.kind == EV_SYN && ev.code == SYN_REPORT {
                        if main_dropped {
                            sync_evdev_initial_state(main_fd, &mut main_working, &cal, primary_event_kind);
                            main_committed = main_working.clone();
                            sync_committed_to_frame(
                                &mut frame,
                                &main_committed,
                                &sec_committed,
                                ds_mute_pressed,
                                jc_pri_stick_fallback,
                                jc_sec_stick_fallback,
                            );
                            buttons_latch |= fold_xbox_ally_cc_chord(frame.buttons, is_xbox_ally);
                            main_dropped = false;
                        } else {
                            main_committed = main_working.clone();
                            sync_committed_to_frame(
                                &mut frame,
                                &main_committed,
                                &sec_committed,
                                ds_mute_pressed,
                                jc_pri_stick_fallback,
                                jc_sec_stick_fallback,
                            );
                            let syn_folded = fold_xbox_ally_cc_chord(frame.buttons, is_xbox_ally);
                            if (syn_folded & BTN_CC) != 0 {
                                buttons_latch |= (main_syn_latch & !(BTN_STEAM | BTN_X)) | syn_folded;
                            } else {
                                buttons_latch |= main_syn_latch | syn_folded;
                            }
                        }
                        main_syn_latch = 0;
                        let ts_us = (ev.tv_sec.max(0) as u64)
                            .saturating_mul(1_000_000)
                            .saturating_add(ev.tv_usec.max(0) as u64);
                        tracker.record(ts_us);
                        last_main_syn = Some(Instant::now());
                        dirty = true;
                    } else if !main_dropped {
                        if ev.kind == EV_ABS {
                            if jc_pri_is_left && ev.code == ABS_X {
                                pri_ev_x = cal.abs_x.normalize_signed(ev.value);
                            } else if jc_pri_is_left && ev.code == ABS_Y {
                                pri_ev_y = cal.abs_y.normalize_signed(ev.value);
                            } else if !jc_pri_is_left && ev.code == ABS_RX {
                                pri_ev_x = cal.abs_rx.normalize_signed(ev.value);
                            } else if !jc_pri_is_left && ev.code == ABS_RY {
                                pri_ev_y = cal.abs_ry.normalize_signed(ev.value);
                            }
                            if pri_ev_x.abs() < 0.22 && pri_ev_y.abs() < 0.22 {
                                jc_pri_healthy_streak = jc_pri_healthy_streak.saturating_add(1);
                                jc_pri_corrupt_streak = 0;
                            }
                        }
                        let skip_corrupt_stick = jc_pri_stick_fallback
                            && ev.kind == EV_ABS
                            && ((jc_pri_is_left && matches!(ev.code, ABS_X | ABS_Y))
                                || (!jc_pri_is_left && matches!(ev.code, ABS_RX | ABS_RY)));
                        if !skip_corrupt_stick {
                            let prev_buttons = main_working.buttons;
                            apply_evdev_main_event_for_kind(
                                &mut main_working,
                                &cal,
                                primary_event_kind,
                                ev.kind,
                                ev.code,
                                ev.value,
                            );
                            main_syn_latch |= main_working.buttons & !prev_buttons;
                        }
                    }
                }
            }
            if let (Some(idx), Some(sf)) = (sec_main_idx, sec_main_file.as_mut()) {
                if (pfds[idx].revents & POLL_FATAL) != 0 {
                    break;
                }
                if (pfds[idx].revents & libc::POLLIN) != 0 {
                    events.clear();
                    if !read_evdev_events(sf, &mut events) {
                        break;
                    }
                    let sfd = sf.as_raw_fd();
                    for ev in &events {
                        if ev.kind == EV_SYN && ev.code == SYN_DROPPED {
                            sec_dropped = true;
                            sec_working = sec_committed.clone();
                            sec_syn_latch = 0;
                            continue;
                        }
                        if ev.kind == EV_SYN && ev.code == SYN_REPORT {
                            if sec_dropped {
                                sync_evdev_initial_state(sfd, &mut sec_working, &sec_cal, "joycon_r");
                                sec_committed = sec_working.clone();
                                sync_committed_to_frame(
                                    &mut frame,
                                    &main_committed,
                                    &sec_committed,
                                    ds_mute_pressed,
                                    jc_pri_stick_fallback,
                                    jc_sec_stick_fallback,
                                );
                                buttons_latch |= fold_xbox_ally_cc_chord(frame.buttons, is_xbox_ally);
                                sec_dropped = false;
                            } else {
                                sec_committed = sec_working.clone();
                                sync_committed_to_frame(
                                    &mut frame,
                                    &main_committed,
                                    &sec_committed,
                                    ds_mute_pressed,
                                    jc_pri_stick_fallback,
                                    jc_sec_stick_fallback,
                                );
                                let syn_folded = fold_xbox_ally_cc_chord(frame.buttons, is_xbox_ally);
                                if (syn_folded & BTN_CC) != 0 {
                                    buttons_latch |= (sec_syn_latch & !(BTN_STEAM | BTN_X)) | syn_folded;
                                } else {
                                    buttons_latch |= sec_syn_latch | syn_folded;
                                }
                            }
                            sec_syn_latch = 0;
                            let ts_us = (ev.tv_sec.max(0) as u64)
                                .saturating_mul(1_000_000)
                                .saturating_add(ev.tv_usec.max(0) as u64);
                            tracker.record(ts_us);
                            last_main_syn = Some(Instant::now());
                            dirty = true;
                        } else if !sec_dropped {
                            if ev.kind == EV_ABS {
                                if ev.code == ABS_RX {
                                    sec_ev_x = sec_cal.abs_rx.normalize_signed(ev.value);
                                } else if ev.code == ABS_RY {
                                    sec_ev_y = sec_cal.abs_ry.normalize_signed(ev.value);
                                }
                                if sec_ev_x.abs() < 0.22 && sec_ev_y.abs() < 0.22 {
                                    jc_sec_healthy_streak = jc_sec_healthy_streak.saturating_add(1);
                                    jc_sec_corrupt_streak = 0;
                                }
                            }
                            let skip_corrupt_stick = jc_sec_stick_fallback
                                && ev.kind == EV_ABS
                                && matches!(ev.code, ABS_RX | ABS_RY);
                            if !skip_corrupt_stick {
                                let prev_buttons = sec_working.buttons;
                                apply_evdev_main_event_for_kind(
                                    &mut sec_working,
                                    &sec_cal,
                                    "joycon_r",
                                    ev.kind,
                                    ev.code,
                                    ev.value,
                                );
                                sec_syn_latch |= sec_working.buttons & !prev_buttons;
                            }
                        }
                    }
                }
            }
            if let Some(idx) = touch_idx {
                if (pfds[idx].revents & POLL_FATAL) != 0 {
                    touch_file = None;
                } else if (pfds[idx].revents & libc::POLLIN) != 0 {
                    let mut ok = true;
                    if let Some(tf) = touch_file.as_mut() {
                        events.clear();
                        ok = read_evdev_events(tf, &mut events);
                        if ok {
                            for ev in &events {
                                apply_evdev_touchpad_event(&mut frame, &cal, ev.kind, ev.code, ev.value);
                            }
                            dirty = true;
                        }
                    }
                    if !ok {
                        touch_file = None;
                    }
                }
            }
            let dual_imu = (imu_file.is_some() || jc_pri_hid_file.is_some())
                && (sec_imu_file.is_some() || jc_sec_hid_file.is_some());
            if let Some(idx) = imu_idx {
                if (pfds[idx].revents & POLL_FATAL) != 0 {
                    imu_file = None;
                } else if (pfds[idx].revents & libc::POLLIN) != 0 {
                    let mut ok = true;
                    if let Some(imf) = imu_file.as_mut() {
                        events.clear();
                        ok = read_evdev_events(imf, &mut events);
                        if ok && !jc_pri_imu_fallback {
                            for ev in &events {
                                if ev.kind == EV_SYN && ev.code == SYN_REPORT {
                                    let ts_us = (ev.tv_sec.max(0) as u64)
                                        .saturating_mul(1_000_000)
                                        .saturating_add(ev.tv_usec.max(0) as u64);
                                    imu_tracker.record(ts_us);
                                } else if dual_imu {
                                    apply_evdev_imu_event_calibrated(&mut primary_imu_buf, &imu_cal, ev.kind, ev.code, ev.value);
                                } else {
                                    apply_evdev_imu_event_calibrated(&mut frame, &imu_cal, ev.kind, ev.code, ev.value);
                                }
                            }
                            let p_acc = if dual_imu { primary_imu_buf.accel } else { frame.accel };
                            if vec3_norm(p_acc) > 0.15 {
                                pri_evdev_imu_healthy = true;
                            }
                            if dual_imu {
                                let p_mag = vec3_norm(primary_imu_buf.gyro);
                                let s_mag = vec3_norm(sec_imu_buf.gyro);
                                let p_valid = vec3_norm(primary_imu_buf.accel) > 0.15;
                                let s_valid = vec3_norm(sec_imu_buf.accel) > 0.15;
                                if active_imu_is_sec && p_valid && ((!s_valid) || (p_mag > s_mag + 22.0 && last_imu_switch.elapsed() >= Duration::from_millis(250))) {
                                    active_imu_is_sec = false;
                                    last_imu_switch = Instant::now();
                                }
                                if !active_imu_is_sec {
                                    frame.gyro = primary_imu_buf.gyro;
                                    frame.accel = primary_imu_buf.accel;
                                }
                            }
                            dirty = true;
                        }
                    }
                    if !ok {
                        imu_file = None;
                    }
                }
            }
            if let Some(idx) = sec_imu_idx {
                if (pfds[idx].revents & POLL_FATAL) != 0 {
                    sec_imu_file = None;
                } else if (pfds[idx].revents & libc::POLLIN) != 0 {
                    let mut ok = true;
                    if let Some(simf) = sec_imu_file.as_mut() {
                        events.clear();
                        ok = read_evdev_events(simf, &mut events);
                        if ok && !jc_sec_imu_fallback {
                            for ev in &events {
                                if ev.kind == EV_SYN && ev.code == SYN_REPORT {
                                    if !dual_imu {
                                        let ts_us = (ev.tv_sec.max(0) as u64)
                                            .saturating_mul(1_000_000)
                                            .saturating_add(ev.tv_usec.max(0) as u64);
                                        imu_tracker.record(ts_us);
                                    }
                                } else if dual_imu {
                                    apply_evdev_imu_event_calibrated(&mut sec_imu_buf, &sec_imu_cal, ev.kind, ev.code, ev.value);
                                } else {
                                    apply_evdev_imu_event_calibrated(&mut frame, &sec_imu_cal, ev.kind, ev.code, ev.value);
                                }
                            }
                            let s_acc = if dual_imu { sec_imu_buf.accel } else { frame.accel };
                            if vec3_norm(s_acc) > 0.15 {
                                sec_evdev_imu_healthy = true;
                            }
                            if dual_imu {
                                let p_mag = vec3_norm(primary_imu_buf.gyro);
                                let s_mag = vec3_norm(sec_imu_buf.gyro);
                                let p_valid = vec3_norm(primary_imu_buf.accel) > 0.15;
                                let s_valid = vec3_norm(sec_imu_buf.accel) > 0.15;
                                if !active_imu_is_sec && s_valid && ((!p_valid) || (s_mag > p_mag + 22.0 && last_imu_switch.elapsed() >= Duration::from_millis(250))) {
                                    active_imu_is_sec = true;
                                    last_imu_switch = Instant::now();
                                }
                                if active_imu_is_sec {
                                    frame.gyro = sec_imu_buf.gyro;
                                    frame.accel = sec_imu_buf.accel;
                                }
                            }
                            dirty = true;
                        }
                    }
                    if !ok {
                        sec_imu_file = None;
                    }
                }
            }
            if let Some(idx) = jc_pri_hid_idx {
                if (pfds[idx].revents & POLL_FATAL) != 0 {
                    jc_pri_hid_file = None;
                    jc_pri_stick_fallback = false;
                    jc_pri_imu_fallback = false;
                } else if (pfds[idx].revents & libc::POLLIN) != 0 {
                    let mut drop_fd = false;
                    if let Some(hf) = jc_pri_hid_file.as_mut() {
                        let mut hbuf = [0u8; 128];
                        for _ in 0..32 {
                            match hf.read(&mut hbuf) {
                                Ok(0) => {
                                    drop_fd = true;
                                    break;
                                }
                                Ok(n) if n >= 49 => {
                                    if let Some(s) = parse_joycon_hid_report(&hbuf[..n], jc_pri_is_left) {
                                        if !jc_pri_stick_fallback && jc_pri_healthy_streak < 2 {
                                            if joycon_evdev_stick_corrupt(
                                                pri_ev_x,
                                                pri_ev_y,
                                                s.stick_raw_x,
                                                s.stick_raw_y,
                                            ) {
                                                jc_pri_corrupt_streak = jc_pri_corrupt_streak.saturating_add(1);
                                                if jc_pri_corrupt_streak >= 5 {
                                                    jc_pri_stick_fallback = true;
                                                }
                                            } else {
                                                jc_pri_corrupt_streak = 0;
                                            }
                                        }
                                        if !pri_evdev_imu_healthy
                                            && !jc_pri_imu_fallback
                                            && stream_start.elapsed() >= Duration::from_millis(350)
                                            && vec3_norm(s.accel) > 0.4
                                        {
                                            jc_pri_imu_fallback = true;
                                        }
                                        if jc_pri_stick_fallback {
                                            if jc_pri_is_left {
                                                frame.ls_raw_x = s.stick_raw_x;
                                                frame.ls_raw_y = s.stick_raw_y;
                                                frame.ls_x = normalize_joycon_stick(s.stick_raw_x, false, &mut jc_left_span);
                                                frame.ls_y = normalize_joycon_stick(s.stick_raw_y, true, &mut jc_left_span);
                                            } else {
                                                frame.rs_raw_x = s.stick_raw_x;
                                                frame.rs_raw_y = s.stick_raw_y;
                                                frame.rs_x = normalize_joycon_stick(s.stick_raw_x, false, &mut jc_right_span);
                                                frame.rs_y = normalize_joycon_stick(s.stick_raw_y, true, &mut jc_right_span);
                                            }
                                            dirty = true;
                                        }
                                        if jc_pri_imu_fallback {
                                            let ts_us = stream_start.elapsed().as_micros() as u64;
                                            imu_tracker.record(ts_us);
                                            frame.imu_available = true;
                                            primary_imu_buf.accel = s.accel;
                                            primary_imu_buf.gyro = s.gyro;
                                            if dual_imu {
                                                let p_mag = vec3_norm(primary_imu_buf.gyro);
                                                let s_mag = vec3_norm(sec_imu_buf.gyro);
                                                let s_valid = vec3_norm(sec_imu_buf.accel) > 0.15;
                                                if active_imu_is_sec && ((!s_valid) || (p_mag > s_mag + 18.0 && last_imu_switch.elapsed() >= Duration::from_millis(220))) {
                                                    active_imu_is_sec = false;
                                                    last_imu_switch = Instant::now();
                                                }
                                                if !active_imu_is_sec {
                                                    frame.gyro = primary_imu_buf.gyro;
                                                    frame.accel = primary_imu_buf.accel;
                                                }
                                            } else {
                                                frame.gyro = s.gyro;
                                                frame.accel = s.accel;
                                            }
                                            dirty = true;
                                        }
                                    }
                                }
                                Ok(_) => break,
                                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                                Err(_) => {
                                    drop_fd = true;
                                    break;
                                }
                            }
                        }
                    }
                    if drop_fd {
                        jc_pri_hid_file = None;
                        jc_pri_stick_fallback = false;
                        jc_pri_imu_fallback = false;
                    }
                }
            }
            if let Some(idx) = jc_sec_hid_idx {
                if (pfds[idx].revents & POLL_FATAL) != 0 {
                    jc_sec_hid_file = None;
                    jc_sec_stick_fallback = false;
                    jc_sec_imu_fallback = false;
                } else if (pfds[idx].revents & libc::POLLIN) != 0 {
                    let mut drop_fd = false;
                    if let Some(hf) = jc_sec_hid_file.as_mut() {
                        let mut hbuf = [0u8; 128];
                        for _ in 0..32 {
                            match hf.read(&mut hbuf) {
                                Ok(0) => {
                                    drop_fd = true;
                                    break;
                                }
                                Ok(n) if n >= 49 => {
                                    if let Some(s) = parse_joycon_hid_report(&hbuf[..n], false) {
                                        if !jc_sec_stick_fallback && jc_sec_healthy_streak < 2 {
                                            if joycon_evdev_stick_corrupt(
                                                sec_ev_x,
                                                sec_ev_y,
                                                s.stick_raw_x,
                                                s.stick_raw_y,
                                            ) {
                                                jc_sec_corrupt_streak = jc_sec_corrupt_streak.saturating_add(1);
                                                if jc_sec_corrupt_streak >= 5 {
                                                    jc_sec_stick_fallback = true;
                                                }
                                            } else {
                                                jc_sec_corrupt_streak = 0;
                                            }
                                        }
                                        if !sec_evdev_imu_healthy
                                            && !jc_sec_imu_fallback
                                            && stream_start.elapsed() >= Duration::from_millis(350)
                                            && vec3_norm(s.accel) > 0.4
                                        {
                                            jc_sec_imu_fallback = true;
                                        }
                                        if jc_sec_stick_fallback {
                                            frame.rs_raw_x = s.stick_raw_x;
                                            frame.rs_raw_y = s.stick_raw_y;
                                            frame.rs_x = normalize_joycon_stick(s.stick_raw_x, false, &mut jc_right_span);
                                            frame.rs_y = normalize_joycon_stick(s.stick_raw_y, true, &mut jc_right_span);
                                            dirty = true;
                                        }
                                        if jc_sec_imu_fallback {
                                            let ts_us = stream_start.elapsed().as_micros() as u64;
                                            if !dual_imu {
                                                imu_tracker.record(ts_us);
                                            }
                                            frame.imu_available = true;
                                            sec_imu_buf.accel = s.accel;
                                            sec_imu_buf.gyro = s.gyro;
                                            if dual_imu {
                                                let p_mag = vec3_norm(primary_imu_buf.gyro);
                                                let s_mag = vec3_norm(sec_imu_buf.gyro);
                                                let p_valid = vec3_norm(primary_imu_buf.accel) > 0.15;
                                                if !active_imu_is_sec && ((!p_valid) || (s_mag > p_mag + 18.0 && last_imu_switch.elapsed() >= Duration::from_millis(220))) {
                                                    active_imu_is_sec = true;
                                                    last_imu_switch = Instant::now();
                                                }
                                                if active_imu_is_sec {
                                                    frame.gyro = sec_imu_buf.gyro;
                                                    frame.accel = sec_imu_buf.accel;
                                                }
                                            } else {
                                                frame.gyro = s.gyro;
                                                frame.accel = s.accel;
                                            }
                                            dirty = true;
                                        }
                                    }
                                }
                                Ok(_) => break,
                                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                                Err(_) => {
                                    drop_fd = true;
                                    break;
                                }
                            }
                        }
                    }
                    if drop_fd {
                        jc_sec_hid_file = None;
                        jc_sec_stick_fallback = false;
                        jc_sec_imu_fallback = false;
                    }
                }
            }
            if let Some(idx) = ds_hid_idx {
                if (pfds[idx].revents & POLL_FATAL) != 0 {
                    ds_hid_file = None;
                } else if (pfds[idx].revents & libc::POLLIN) != 0 {
                    let mut drop_fd = false;
                    if let Some(hf) = ds_hid_file.as_mut() {
                        let mut hbuf = [0u8; 128];
                        for _ in 0..32 {
                            match hf.read(&mut hbuf) {
                                Ok(0) => {
                                    drop_fd = true;
                                    break;
                                }
                                Ok(n) if n >= 45 => {
                                    if let Some(ex) = parse_dualsense_hid_extras(&hbuf[..n]) {
                                        if ex.mute != ds_mute_pressed {
                                            ds_mute_pressed = ex.mute;
                                            if ex.mute {
                                                frame.buttons |= BTN_MUTE;
                                                buttons_latch |= BTN_MUTE;
                                            } else {
                                                frame.buttons &= !BTN_MUTE;
                                            }
                                            dirty = true;
                                        }
                                        if frame.left_pad.pressed != ex.pad_pressed {
                                            frame.left_pad.pressed = ex.pad_pressed;
                                            dirty = true;
                                        }
                                        if let Some((t0, x0, y0)) = ex.finger0 {
                                            let next_t0 = t0 || ex.pad_pressed;
                                            if frame.left_pad.touched != next_t0
                                                || (next_t0
                                                    && ((frame.left_pad.x - x0).abs() > 1e-4
                                                        || (frame.left_pad.y - y0).abs() > 1e-4))
                                            {
                                                frame.left_pad.touched = next_t0;
                                                if t0 {
                                                    frame.left_pad.x = x0;
                                                    frame.left_pad.y = y0;
                                                } else if !ex.pad_pressed {
                                                    frame.left_pad.x = 0.5;
                                                    frame.left_pad.y = 0.5;
                                                }
                                                dirty = true;
                                            }
                                        }
                                        if let Some((t1, x1, y1)) = ex.finger1 {
                                            if frame.second_finger.touched != t1
                                                || (t1
                                                    && ((frame.second_finger.x - x1).abs() > 1e-4
                                                        || (frame.second_finger.y - y1).abs() > 1e-4))
                                            {
                                                frame.second_finger.touched = t1;
                                                frame.second_finger.x = x1;
                                                frame.second_finger.y = y1;
                                                dirty = true;
                                            }
                                        }
                                    }
                                }
                                Ok(_) => break,
                                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                                Err(_) => {
                                    drop_fd = true;
                                    break;
                                }
                            }
                        }
                    }
                    if drop_fd {
                        ds_hid_file = None;
                    }
                }
            }
        }

        if let Some(iio_dir) = iio_imu_dir.as_deref() {
            if last_iio_poll.elapsed() >= Duration::from_millis(20) {
                last_iio_poll = Instant::now();
                if let Some((acc, gyr)) = read_iio_imu_sample(iio_dir) {
                    frame.imu_available = true;
                    if (frame.accel.x - acc.x).abs() > 0.002
                        || (frame.accel.y - acc.y).abs() > 0.002
                        || (frame.accel.z - acc.z).abs() > 0.002
                        || (frame.gyro.x - gyr.x).abs() > 0.15
                        || (frame.gyro.y - gyr.y).abs() > 0.15
                        || (frame.gyro.z - gyr.z).abs() > 0.15
                    {
                        frame.accel = acc;
                        frame.gyro = gyr;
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
            let mut out_frame = frame.clone();
            let folded_now = fold_xbox_ally_cc_chord(frame.buttons, is_xbox_ally);
            out_frame.buttons = folded_now;
            out_frame.buttons_latch = buttons_latch | folded_now;
            out_frame.polling_hz = hz;
            out_frame.interval_ms = interval_ms;
            out_frame.jitter_ms = jitter_ms;
            out_frame.packets = active_tracker.packets;
            emit(out_frame.to_json());
            buttons_latch = folded_now;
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

pub(crate) fn sleep_interruptible(dur: Duration, cancel: &AtomicBool, generation: &AtomicU64, expected_gen: u64) -> bool {
    let deadline = Instant::now() + dur;
    while Instant::now() < deadline {
        if cancel.load(Ordering::Acquire) || generation.load(Ordering::Acquire) != expected_gen {
            return false;
        }
        let rem = deadline.saturating_duration_since(Instant::now());
        thread::sleep(rem.min(Duration::from_millis(12)));
    }
    !cancel.load(Ordering::Acquire) && generation.load(Ordering::Acquire) == expected_gen
}

fn trigger_deck_rumble(
    path: &Path,
    left: f64,
    right: f64,
    duration_ms: u64,
    generation: Arc<AtomicU64>,
    expected_gen: u64,
    cancel: Arc<AtomicBool>,
) -> Result<Option<JoinHandle<()>>, String> {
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
            let rc = unsafe { libc::ioctl(fd, HIDIOCSFEATURE_65, buf.as_mut_ptr()) };
            if rc < 0 {
                return Err("Steam Deck left LRA haptic ioctl rejected".into());
            }
        }
        if want_right {
            let mut buf = build_deck_lra_burst(HapticSide::Right, false);
            let rc = unsafe { libc::ioctl(fd, HIDIOCSFEATURE_65, buf.as_mut_ptr()) };
            if rc < 0 {
                return Err("Steam Deck right LRA haptic ioctl rejected".into());
            }
        }
        return Ok(None);
    }

    // For strictly single-sided LRA tests, drive the exact hardware side via 0xEA bursts so
    // firmware low/high-frequency rumble mixing never bleeds into the opposite trackpad LRA.
    if want_left ^ want_right {
        let side = if want_left { HapticSide::Left } else { HapticSide::Right };
        let steps = (duration_ms.clamp(80, 1200) / 32).max(2);
        let mut first = build_deck_lra_burst(side, true);
        let rc = unsafe { libc::ioctl(fd, HIDIOCSFEATURE_65, first.as_mut_ptr()) };
        if rc < 0 {
            return Err("Steam Deck LRA haptic ioctl rejected".into());
        }
        let handle = thread::spawn(move || {
            let step_fd = file.as_raw_fd();
            for _ in 1..steps {
                if !sleep_interruptible(Duration::from_millis(32), &cancel, &generation, expected_gen) {
                    break;
                }
                let mut pulse = build_deck_lra_burst(side, true);
                unsafe { libc::ioctl(step_fd, HIDIOCSFEATURE_65, pulse.as_mut_ptr()) };
            }
        });
        return Ok(Some(handle));
    }

    let mut start_buf = build_deck_rumble_report(left, right);
    let rc = unsafe { libc::ioctl(fd, HIDIOCSFEATURE_65, start_buf.as_mut_ptr()) };
    if rc < 0 {
        return Err("Steam Deck rumble ioctl rejected".into());
    }
    let dur = Duration::from_millis(duration_ms.clamp(80, 1500));
    let handle = thread::spawn(move || {
        let completed = sleep_interruptible(dur, &cancel, &generation, expected_gen);
        // Only stop motors if this rumble generation is still current OR explicitly cancelled on teardown.
        if completed || cancel.load(Ordering::Acquire) {
            let mut stop_buf = build_deck_rumble_report(0.0, 0.0);
            let stop_fd = file.as_raw_fd();
            unsafe { libc::ioctl(stop_fd, HIDIOCSFEATURE_65, stop_buf.as_mut_ptr()) };
        }
    });
    Ok(Some(handle))
}

fn trigger_evdev_rumble(
    path: &Path,
    left: f64,
    right: f64,
    duration_ms: u64,
    generation: Arc<AtomicU64>,
    expected_gen: u64,
    cancel: Arc<AtomicBool>,
) -> Result<Option<JoinHandle<()>>, String> {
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
    let handle = thread::spawn(move || {
        let _ = sleep_interruptible(Duration::from_millis(dur_ms as u64 + 80), &cancel, &generation, expected_gen);
        unsafe { libc::ioctl(file.as_raw_fd(), EVIOCRMFF, effect_id) };
    });
    Ok(Some(handle))
}

#[derive(Clone, Debug, Default)]
pub struct DualSenseOutputOpts {
    pub left_trigger: Option<[u8; 11]>,
    pub right_trigger: Option<[u8; 11]>,
    pub mute_led: Option<u8>,
    pub lightbar: Option<(u8, u8, u8)>,
    pub player_leds: Option<u8>,
}

fn pack_zones_10(opcode: u8, strengths: &[u8; 10], freq: u8) -> [u8; 11] {
    let mut active_zones: u16 = 0;
    let mut force_zones: u32 = 0;
    for (i, &s) in strengths.iter().enumerate() {
        let clamped = s.min(8);
        if clamped > 0 {
            let fv = (clamped - 1) & 0x07;
            active_zones |= 1u16 << i;
            force_zones |= (fv as u32) << (3 * i);
        }
    }
    if active_zones == 0 {
        return [0x05, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    }
    [
        opcode,
        (active_zones & 0xff) as u8,
        ((active_zones >> 8) & 0xff) as u8,
        (force_zones & 0xff) as u8,
        ((force_zones >> 8) & 0xff) as u8,
        ((force_zones >> 16) & 0xff) as u8,
        ((force_zones >> 24) & 0xff) as u8,
        0x00,
        0x00,
        freq,
        0x00,
    ]
}

fn encode_feedback_0x21(position: u8, strength: u8) -> [u8; 11] {
    let pos = position.min(9) as usize;
    let s = strength.min(8);
    let mut zones = [0u8; 10];
    for z in zones.iter_mut().skip(pos) {
        *z = s;
    }
    pack_zones_10(0x21, &zones, 0)
}

fn encode_slope_feedback_0x21(start_pos: u8, end_pos: u8, start_s: u8, end_s: u8) -> [u8; 11] {
    let sp = start_pos.min(8) as usize;
    let ep = end_pos.clamp((sp as u8) + 1, 9) as usize;
    let ss = start_s.clamp(1, 8) as f64;
    let es = end_s.clamp(1, 8) as f64;
    let slope = (es - ss) / (ep - sp) as f64;
    let mut zones = [0u8; 10];
    for (i, z) in zones.iter_mut().enumerate().skip(sp) {
        *z = if i <= ep {
            (ss + slope * (i - sp) as f64).round().clamp(1.0, 8.0) as u8
        } else {
            end_s.clamp(1, 8)
        };
    }
    pack_zones_10(0x21, &zones, 0)
}

fn encode_weapon_0x25(start_pos: u8, end_pos: u8, strength: u8) -> [u8; 11] {
    let sp = start_pos.clamp(2, 7);
    let ep = end_pos.clamp(sp + 1, 8);
    let s = strength.min(8);
    if s == 0 {
        return [0x05, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    }
    let zones: u16 = (1u16 << sp) | (1u16 << ep);
    [
        0x25,
        (zones & 0xff) as u8,
        ((zones >> 8) & 0xff) as u8,
        (s - 1) & 0x07,
        0, 0, 0, 0, 0, 0, 0,
    ]
}

fn encode_vibration_0x26(position: u8, amplitude: u8, frequency: u8) -> [u8; 11] {
    if amplitude == 0 || frequency == 0 {
        return [0x05, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    }
    let pos = position.min(9) as usize;
    let amp = amplitude.min(8);
    let mut zones = [0u8; 10];
    for z in zones.iter_mut().skip(pos) {
        *z = amp;
    }
    pack_zones_10(0x26, &zones, frequency)
}

fn encode_bow_0x22(start_pos: u8, end_pos: u8, strength: u8, snap_force: u8) -> [u8; 11] {
    let sp = start_pos.min(7);
    let ep = end_pos.clamp(sp + 1, 8);
    let s = strength.clamp(1, 8);
    let sf = snap_force.clamp(1, 8);
    let zones: u16 = (1u16 << sp) | (1u16 << ep);
    let force_pair: u8 = ((s - 1) & 0x07) | (((sf - 1) & 0x07) << 3);
    [
        0x22,
        (zones & 0xff) as u8,
        ((zones >> 8) & 0xff) as u8,
        force_pair,
        0, 0, 0, 0, 0, 0, 0,
    ]
}

fn encode_galloping_0x23(
    start_pos: u8,
    end_pos: u8,
    first_foot: u8,
    second_foot: u8,
    frequency: u8,
) -> [u8; 11] {
    let sp = start_pos.min(8);
    let ep = end_pos.clamp(sp + 1, 9);
    let ff = first_foot.min(6);
    let sf = second_foot.clamp(ff + 1, 7);
    let zones: u16 = (1u16 << sp) | (1u16 << ep);
    let ratio: u8 = (sf & 0x07) | ((ff & 0x07) << 3);
    [
        0x23,
        (zones & 0xff) as u8,
        ((zones >> 8) & 0xff) as u8,
        ratio,
        frequency.max(1),
        0, 0, 0, 0, 0, 0,
    ]
}

fn encode_machine_0x27(
    start_pos: u8,
    end_pos: u8,
    amp_a: u8,
    amp_b: u8,
    frequency: u8,
    period: u8,
) -> [u8; 11] {
    let sp = start_pos.min(8);
    let ep = end_pos.clamp(sp + 1, 9);
    let zones: u16 = (1u16 << sp) | (1u16 << ep);
    let pair: u8 = (amp_a.min(7) & 0x07) | ((amp_b.min(7) & 0x07) << 3);
    [
        0x27,
        (zones & 0xff) as u8,
        ((zones >> 8) & 0xff) as u8,
        pair,
        frequency.max(1),
        period.max(1),
        0, 0, 0, 0, 0,
    ]
}

/// Encode Sony DualSense official firmware-protected 0x2x adaptive trigger 11-byte payload.
pub fn encode_dualsense_trigger_effect(mode: &str, strength: f64) -> [u8; 11] {
    let level = (strength.clamp(0.15, 1.0) * 8.0).round().clamp(1.0, 8.0) as u8;
    match mode {
        "continuous" => encode_feedback_0x21(1, level.min(7).max(5)),
        "slope" => encode_slope_feedback_0x21(1, 8, 1, level),
        "rigid" => encode_feedback_0x21(0, 8),
        "bow" => encode_bow_0x22(1, 7, level.min(7).max(5), level),
        "weapon" => encode_weapon_0x25(2, 6, level),
        "vibration" => encode_vibration_0x26(2, level, 35),
        "machine" => encode_machine_0x27(1, 8, level.min(7), 2, 14, 2),
        "galloping" => encode_galloping_0x23(1, 8, 2, 5, 6),
        _ => [0x05, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    }
}

/// Standard IEEE 802.3 CRC-32 seeded with Bluetooth HID output prefix 0xA2.
pub fn crc32_dualsense_bt(payload: &[u8]) -> u32 {
    let mut crc: u32 = 0xffff_ffff;
    for &byte in std::iter::once(&0xa2u8).chain(payload.iter()) {
        crc ^= byte as u32;
        for _ in 0..8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xedb8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

static DS_BT_SEQ: AtomicU8 = AtomicU8::new(0);

/// Build Sony DualSense HID Output Report with explicit BT sequence number.
/// Matches Linux `hid-playstation.c` (`struct dualsense_output_report_bt`):
///   byte 0 = 0x31 (report_id), byte 1 = (seq << 4) (seq_tag), byte 2 = 0x10 (DS_OUTPUT_TAG),
///   bytes 3..50 = common (47B), bytes 74..78 = IEEE CRC32 seeded with 0xA2.
pub fn build_dualsense_output_report_with_seq(
    transport: &str,
    opts: &DualSenseOutputOpts,
    bt_seq: u8,
) -> Vec<u8> {
    let mut common = [0u8; 47];
    let mut flag0: u8 = 0;
    let mut flag1: u8 = 0;

    if let Some(rt) = opts.right_trigger {
        flag0 |= 0x04;
        common[10..21].copy_from_slice(&rt);
    }
    if let Some(lt) = opts.left_trigger {
        flag0 |= 0x08;
        common[21..32].copy_from_slice(&lt);
    }
    if let Some(mute) = opts.mute_led {
        flag1 |= 0x01;
        common[8] = mute.min(2);
    }
    if let Some(mask) = opts.player_leds {
        flag1 |= 0x10;
        common[43] = mask & 0x1f;
    }
    if let Some((r, g, b)) = opts.lightbar {
        flag1 |= 0x04;
        common[44] = r;
        common[45] = g;
        common[46] = b;
    }
    common[0] = flag0;
    common[1] = flag1;

    if transport == "bluetooth" {
        let mut out = vec![0u8; 78];
        out[0] = 0x31;
        out[1] = (bt_seq & 0x0f) << 4;
        out[2] = 0x10;
        out[3..50].copy_from_slice(&common);
        let crc = crc32_dualsense_bt(&out[..74]);
        out[74..78].copy_from_slice(&crc.to_le_bytes());
        out
    } else {
        let mut out = vec![0u8; 48];
        out[0] = 0x02;
        out[1..48].copy_from_slice(&common);
        out
    }
}

/// Build Sony DualSense HID Output Report (USB 48B 0x02 or Bluetooth 78B 0x31 + tag 0x10 + CRC32).
pub fn build_dualsense_output_report(transport: &str, opts: &DualSenseOutputOpts) -> Vec<u8> {
    build_dualsense_output_report_with_seq(transport, opts, 0)
}

fn write_dualsense_hid_report(
    hid_path: &Path,
    transport: &str,
    opts: &DualSenseOutputOpts,
) -> Result<(), String> {
    let mut file = OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NONBLOCK | libc::O_CLOEXEC)
        .open(hid_path)
        .map_err(|e| format!("Failed to open DualSense hidraw device: {e}"))?;
    let seq = DS_BT_SEQ.fetch_add(1, Ordering::Relaxed);
    let report = build_dualsense_output_report_with_seq(transport, opts, seq);
    file.write_all(&report)
        .map_err(|e| format!("Failed to write DualSense HID report: {e}"))
}

#[derive(Clone, Debug)]
struct SavedDeviceState {
    transport: String,
    dualsense_hidraw: Option<PathBuf>,
    led_rgb_path: Option<PathBuf>,
    rgb_brightness: Option<String>,
    rgb_multi_intensity: Option<String>,
    led_player_paths: Vec<PathBuf>,
    player_brightness: Vec<String>,
    led_secondary_player_paths: Vec<PathBuf>,
    secondary_player_brightness: Vec<String>,
    led_guide_path: Option<PathBuf>,
    guide_brightness: Option<String>,
    left_trigger_dirty: bool,
    right_trigger_dirty: bool,
    mute_led_dirty: bool,
    rgb_dirty: bool,
    player_leds_dirty: bool,
    guide_led_dirty: bool,
}

impl SavedDeviceState {
    fn capture(dev: &GamepadDevice) -> Self {
        let rgb_brightness = dev
            .led_rgb_path
            .as_ref()
            .map(|p| read_trimmed(p.join("brightness")))
            .filter(|s| !s.is_empty());
        let rgb_multi_intensity = dev
            .led_rgb_path
            .as_ref()
            .map(|p| read_trimmed(p.join("multi_intensity")))
            .filter(|s| !s.is_empty());
        let player_brightness = dev
            .led_player_paths
            .iter()
            .map(|p| read_trimmed(p.join("brightness")))
            .collect();
        let secondary_player_brightness = dev
            .led_secondary_player_paths
            .iter()
            .map(|p| read_trimmed(p.join("brightness")))
            .collect();
        let guide_brightness = dev
            .led_guide_path
            .as_ref()
            .map(|p| read_trimmed(p.join("brightness")))
            .filter(|s| !s.is_empty());
        Self {
            transport: dev.transport.clone(),
            dualsense_hidraw: dev.dualsense_hidraw.clone(),
            led_rgb_path: dev.led_rgb_path.clone(),
            rgb_brightness,
            rgb_multi_intensity,
            led_player_paths: dev.led_player_paths.clone(),
            player_brightness,
            led_secondary_player_paths: dev.led_secondary_player_paths.clone(),
            secondary_player_brightness,
            led_guide_path: dev.led_guide_path.clone(),
            guide_brightness,
            left_trigger_dirty: false,
            right_trigger_dirty: false,
            mute_led_dirty: false,
            rgb_dirty: false,
            player_leds_dirty: false,
            guide_led_dirty: false,
        }
    }

    fn restore_rgb(&self) -> Result<(), String> {
        let mut errs = Vec::new();
        if let Some(rgb_dir) = self.led_rgb_path.as_ref() {
            if let Some(mi) = self.rgb_multi_intensity.as_ref() {
                if let Err(e) = fs::write(rgb_dir.join("multi_intensity"), format!("{mi}\n")) {
                    errs.push(format!("rgb multi_intensity: {e}"));
                }
            }
            if let Some(br) = self.rgb_brightness.as_ref() {
                if let Err(e) = fs::write(rgb_dir.join("brightness"), format!("{br}\n")) {
                    errs.push(format!("rgb brightness: {e}"));
                }
            }
        }
        if errs.is_empty() { Ok(()) } else { Err(errs.join("; ")) }
    }

    fn restore_player_leds(&self) -> Result<(), String> {
        let mut errs = Vec::new();
        for (path, val) in self.led_player_paths.iter().zip(self.player_brightness.iter()) {
            if !val.is_empty() {
                if let Err(e) = fs::write(path.join("brightness"), format!("{val}\n")) {
                    errs.push(format!("player led {}: {e}", path.display()));
                }
            }
        }
        for (path, val) in self
            .led_secondary_player_paths
            .iter()
            .zip(self.secondary_player_brightness.iter())
        {
            if !val.is_empty() {
                if let Err(e) = fs::write(path.join("brightness"), format!("{val}\n")) {
                    errs.push(format!("secondary player led {}: {e}", path.display()));
                }
            }
        }
        if errs.is_empty() { Ok(()) } else { Err(errs.join("; ")) }
    }

    fn restore(&self) -> Result<(), String> {
        let mut errs = Vec::new();
        if self.left_trigger_dirty || self.right_trigger_dirty || self.mute_led_dirty {
            if let Some(hid) = self.dualsense_hidraw.as_ref() {
                let off = encode_dualsense_trigger_effect("off", 0.0);
                let opts = DualSenseOutputOpts {
                    left_trigger: if self.left_trigger_dirty { Some(off) } else { None },
                    right_trigger: if self.right_trigger_dirty { Some(off) } else { None },
                    mute_led: if self.mute_led_dirty { Some(0) } else { None },
                    lightbar: None,
                    player_leds: None,
                };
                if let Err(e) = write_dualsense_hid_report(hid, &self.transport, &opts) {
                    errs.push(e);
                }
            }
        }
        if self.rgb_dirty {
            if let Err(e) = self.restore_rgb() {
                errs.push(e);
            }
        }
        if self.player_leds_dirty {
            if let Err(e) = self.restore_player_leds() {
                errs.push(e);
            }
        }
        if self.guide_led_dirty {
            if let (Some(guide_dir), Some(br)) = (self.led_guide_path.as_ref(), self.guide_brightness.as_ref()) {
                if let Err(e) = fs::write(guide_dir.join("brightness"), format!("{br}\n")) {
                    errs.push(format!("guide led: {e}"));
                }
            }
        }
        if errs.is_empty() {
            Ok(())
        } else {
            Err(errs.join("; "))
        }
    }
}

struct ActiveStream {
    device_id: String,
    stop: Arc<AtomicBool>,
    handle: JoinHandle<()>,
}

struct RumbleTask {
    cancel: Arc<AtomicBool>,
    handle: JoinHandle<()>,
}

struct ServiceState {
    closed: bool,
    active: Option<ActiveStream>,
    saved_states: BTreeMap<String, SavedDeviceState>,
    rumble_gen: Arc<AtomicU64>,
    rumble_tasks: Vec<RumbleTask>,
}

impl ServiceState {
    fn stop_rumble(&mut self, cancel_active: bool) {
        self.rumble_gen.fetch_add(1, Ordering::AcqRel);
        for task in self.rumble_tasks.drain(..) {
            if cancel_active {
                task.cancel.store(true, Ordering::Release);
            }
            let _ = task.handle.join();
        }
    }

    fn reap_finished_rumbles(&mut self) {
        let mut remaining = Vec::new();
        for task in self.rumble_tasks.drain(..) {
            if task.handle.is_finished() {
                let _ = task.handle.join();
            } else {
                remaining.push(task);
            }
        }
        self.rumble_tasks = remaining;
    }

    fn restore_saved_device(&mut self, device_id: &str) -> Result<(), String> {
        if let Some(st) = self.saved_states.remove(device_id) {
            st.restore()
        } else {
            Ok(())
        }
    }
}

pub struct GamepadTesterService {
    sys_root: PathBuf,
    dev_root: PathBuf,
    state: Mutex<ServiceState>,
}

impl GamepadTesterService {
    pub fn new(sys_root: PathBuf, dev_root: PathBuf) -> Self {
        Self {
            sys_root,
            dev_root,
            state: Mutex::new(ServiceState {
                closed: false,
                active: None,
                saved_states: BTreeMap::new(),
                rumble_gen: Arc::new(AtomicU64::new(0)),
                rumble_tasks: Vec::new(),
            }),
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
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if st.closed {
            return json!({
                "enabled": false,
                "device_id": Value::Null,
                "active": false,
                "error": "Gamepad tester service is closed"
            });
        }
        if !enabled {
            st.stop_rumble(true);
            if let Some(prev) = st.active.take() {
                prev.stop.store(true, Ordering::Release);
                let _ = prev.handle.join();
                let _ = st.restore_saved_device(&prev.device_id);
            }
            return json!({ "enabled": false, "device_id": Value::Null, "active": false });
        }

        let devices = discover_gamepads(&self.sys_root, &self.dev_root);
        let chosen = match device_id {
            Some(id) if !id.is_empty() => devices.into_iter().find(|d| d.id == id),
            _ => devices.into_iter().next(),
        };

        let Some(dev) = chosen else {
            st.stop_rumble(true);
            if let Some(prev) = st.active.take() {
                prev.stop.store(true, Ordering::Release);
                let _ = prev.handle.join();
                let _ = st.restore_saved_device(&prev.device_id);
            }
            return json!({
                "enabled": false,
                "device_id": device_id,
                "active": false,
                "error": "No matching gamepad device found"
            });
        };

        if let Some(prev) = st.active.as_ref() {
            if prev.device_id == dev.id
                && !prev.stop.load(Ordering::Acquire)
                && !prev.handle.is_finished()
            {
                return json!({
                    "enabled": true,
                    "device_id": dev.id,
                    "active": true,
                });
            }
        }

        st.stop_rumble(true);
        if let Some(prev) = st.active.take() {
            prev.stop.store(true, Ordering::Release);
            let _ = prev.handle.join();
            let _ = st.restore_saved_device(&prev.device_id);
        }

        let chosen_id = dev.id.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_thread = stop.clone();
        let dev_thread = dev.clone();
        let handle = thread::spawn(move || {
            if dev_thread.evdev_main.is_none() && dev_thread.hidraw_path.is_some() {
                if let Some(path) = dev_thread.hidraw_path.as_ref() {
                    let is_xbox_ally = matches!(
                        dev_thread.handheld_model.as_deref(),
                        Some("rog_xbox_ally_x" | "rog_xbox_ally")
                    );
                    run_deck_stream(&dev_thread.id, path, is_xbox_ally, &stop_thread, &*emit);
                }
            } else {
                run_evdev_stream(&dev_thread, &stop_thread, &*emit);
            }
        });
        st.active = Some(ActiveStream {
            device_id: chosen_id.clone(),
            stop,
            handle,
        });
        json!({
            "enabled": true,
            "device_id": chosen_id,
            "active": true,
        })
    }

    pub fn trigger_rumble(&self, device_id: &str, left: f64, right: f64, duration_ms: u64) -> Value {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if st.closed {
            return json!({ "ok": false, "error": "Gamepad tester service is closed" });
        }
        st.reap_finished_rumbles();
        let devices = discover_gamepads(&self.sys_root, &self.dev_root);
        let Some(dev) = devices.into_iter().find(|d| d.id == device_id) else {
            return json!({ "ok": false, "error": "Gamepad device not found" });
        };

        // Invalidate any previous rumble generation so its stop timer cannot cut off this burst.
        let next_gen = st.rumble_gen.fetch_add(1, Ordering::AcqRel) + 1;
        let gen_arc = st.rumble_gen.clone();
        let cancel = Arc::new(AtomicBool::new(false));
        let mut spawned: Vec<JoinHandle<()>> = Vec::new();

        let res: Result<(), String> = if dev.evdev_main.is_none() && dev.hidraw_path.is_some() {
            match dev.hidraw_path.as_ref() {
                Some(path) => trigger_deck_rumble(path, left, right, duration_ms, gen_arc, next_gen, cancel.clone())
                    .map(|h| { if let Some(handle) = h { spawned.push(handle); } }),
                None => Err("Steam Deck HID device unavailable".into()),
            }
        } else if dev.kind == "joycon_pair" && dev.evdev_secondary_main.is_some() {
            let mut ok_any = false;
            let mut last_err = String::new();
            if left > 0.01 {
                if let Some(lp) = dev.evdev_main.as_ref() {
                    match trigger_evdev_rumble(lp, left, left, duration_ms, gen_arc.clone(), next_gen, cancel.clone()) {
                        Ok(h) => { ok_any = true; if let Some(handle) = h { spawned.push(handle); } }
                        Err(e) => last_err = e,
                    }
                }
            }
            if right > 0.01 {
                if let Some(rp) = dev.evdev_secondary_main.as_ref() {
                    match trigger_evdev_rumble(rp, right, right, duration_ms, gen_arc, next_gen, cancel.clone()) {
                        Ok(h) => { ok_any = true; if let Some(handle) = h { spawned.push(handle); } }
                        Err(e) => last_err = e,
                    }
                }
            }
            if ok_any || last_err.is_empty() {
                Ok(())
            } else {
                Err(last_err)
            }
        } else if let Some(ev_path) = dev.evdev_main.as_ref() {
            if dev.kind == "joycon_l" || dev.kind == "joycon_r" {
                let mag = left.max(right);
                trigger_evdev_rumble(ev_path, mag, mag, duration_ms, gen_arc, next_gen, cancel.clone())
                    .map(|h| { if let Some(handle) = h { spawned.push(handle); } })
            } else {
                trigger_evdev_rumble(ev_path, left, right, duration_ms, gen_arc, next_gen, cancel.clone())
                    .map(|h| { if let Some(handle) = h { spawned.push(handle); } })
            }
        } else {
            Err("Device does not expose a rumble endpoint".into())
        };

        for handle in spawned {
            st.rumble_tasks.push(RumbleTask { cancel: cancel.clone(), handle });
        }

        match res {
            Ok(()) => json!({ "ok": true }),
            Err(err) => json!({ "ok": false, "error": err }),
        }
    }

    pub fn set_feature(&self, device_id: &str, feature: &str, params: &Value) -> Value {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if st.closed {
            return json!({ "ok": false, "error": "Gamepad tester service is closed" });
        }
        if feature == "restore" {
            return match st.restore_saved_device(device_id) {
                Ok(()) => json!({ "ok": true }),
                Err(err) => json!({ "ok": false, "error": err }),
            };
        }

        let devices = discover_gamepads(&self.sys_root, &self.dev_root);
        let Some(dev) = devices.into_iter().find(|d| d.id == device_id) else {
            return json!({ "ok": false, "error": "Gamepad device not found" });
        };

        st.saved_states
            .entry(device_id.to_string())
            .or_insert_with(|| SavedDeviceState::capture(&dev));

        let res: Result<(), String> = match feature {
            "adaptive_trigger" => {
                let Some(hid) = dev.dualsense_hidraw.as_ref() else {
                    return json!({ "ok": false, "error": "Adaptive triggers require DualSense HID endpoint" });
                };
                let side = params.get("side").and_then(|v| v.as_str()).unwrap_or("both");
                if !matches!(side, "left" | "right" | "both") {
                    return json!({ "ok": false, "error": format!("Invalid trigger side: {side}") });
                }
                let mode = params.get("mode").and_then(|v| v.as_str()).unwrap_or("off");
                if !matches!(
                    mode,
                    "off"
                        | "continuous"
                        | "slope"
                        | "rigid"
                        | "bow"
                        | "weapon"
                        | "vibration"
                        | "machine"
                        | "galloping"
                        | "feedback"
                ) {
                    return json!({ "ok": false, "error": format!("Invalid adaptive trigger mode: {mode}") });
                }
                let strength = params.get("strength").and_then(|v| v.as_f64()).unwrap_or(0.85);
                let eff = encode_dualsense_trigger_effect(mode, strength);
                let affect_left = side == "left" || side == "both";
                let affect_right = side == "right" || side == "both";
                let opts = DualSenseOutputOpts {
                    left_trigger: if affect_left { Some(eff) } else { None },
                    right_trigger: if affect_right { Some(eff) } else { None },
                    mute_led: None,
                    lightbar: None,
                    player_leds: None,
                };
                // Register dirty state before writing so teardown always resets if the write partially lands.
                let prev_dirty = st
                    .saved_states
                    .get(device_id)
                    .map(|s| (s.left_trigger_dirty, s.right_trigger_dirty))
                    .unwrap_or((false, false));
                if let Some(saved) = st.saved_states.get_mut(device_id) {
                    if affect_left {
                        saved.left_trigger_dirty = true;
                    }
                    if affect_right {
                        saved.right_trigger_dirty = true;
                    }
                }
                let r = write_dualsense_hid_report(hid, &dev.transport, &opts);
                if let Some(saved) = st.saved_states.get_mut(device_id) {
                    if r.is_ok() {
                        if affect_left {
                            saved.left_trigger_dirty = mode != "off";
                        }
                        if affect_right {
                            saved.right_trigger_dirty = mode != "off";
                        }
                    } else {
                        saved.left_trigger_dirty = prev_dirty.0;
                        saved.right_trigger_dirty = prev_dirty.1;
                    }
                }
                r
            }
            "lightbar" => {
                let r = params.get("r").and_then(|v| v.as_u64()).unwrap_or(0).min(255) as u8;
                let g = params.get("g").and_then(|v| v.as_u64()).unwrap_or(0).min(255) as u8;
                let b = params.get("b").and_then(|v| v.as_u64()).unwrap_or(0).min(255) as u8;
                let prev_dirty = st.saved_states.get(device_id).map(|s| s.rgb_dirty).unwrap_or(false);
                if let Some(saved) = st.saved_states.get_mut(device_id) {
                    saved.rgb_dirty = true;
                }
                let res = if let Some(rgb_dir) = dev.led_rgb_path.as_ref() {
                    let br = if r == 0 && g == 0 && b == 0 { 0 } else { 255 };
                    match fs::write(rgb_dir.join("multi_intensity"), format!("{r} {g} {b}\n")) {
                        Ok(()) => match fs::write(rgb_dir.join("brightness"), format!("{br}\n")) {
                            Ok(()) => Ok(()),
                            Err(e) => {
                                // Roll back partial multi_intensity write immediately.
                                if let Some(saved) = st.saved_states.get(device_id) {
                                    let _ = saved.restore_rgb();
                                }
                                Err(format!("Failed to update RGB lightbar: {e}"))
                            }
                        },
                        Err(e) => Err(format!("Failed to update RGB lightbar: {e}")),
                    }
                } else if let Some(hid) = dev.dualsense_hidraw.as_ref() {
                    let opts = DualSenseOutputOpts {
                        lightbar: Some((r, g, b)),
                        ..DualSenseOutputOpts::default()
                    };
                    write_dualsense_hid_report(hid, &dev.transport, &opts)
                } else {
                    Err("Controller does not expose an RGB lightbar".into())
                };
                if res.is_err() {
                    if let Some(saved) = st.saved_states.get_mut(device_id) {
                        saved.rgb_dirty = prev_dirty;
                    }
                }
                res
            }
            "player_leds" => {
                let mask = (params.get("mask").and_then(|v| v.as_u64()).unwrap_or(0) & 0x1f) as u8;
                let prev_dirty = st
                    .saved_states
                    .get(device_id)
                    .map(|s| s.player_leds_dirty)
                    .unwrap_or(false);
                if let Some(saved) = st.saved_states.get_mut(device_id) {
                    saved.player_leds_dirty = true;
                }
                let res = if !dev.led_player_paths.is_empty() || !dev.led_secondary_player_paths.is_empty() {
                    let mut out = Ok(());
                    let mut wrote_any = false;
                    for group in [&dev.led_player_paths, &dev.led_secondary_player_paths] {
                        for (idx, path) in group.iter().enumerate() {
                            let bit = if idx < 8 && ((mask >> idx) & 1) != 0 { "1\n" } else { "0\n" };
                            if let Err(e) = fs::write(path.join("brightness"), bit) {
                                out = Err(format!("Failed to update player LED: {e}"));
                                break;
                            }
                            wrote_any = true;
                        }
                        if out.is_err() {
                            break;
                        }
                    }
                    if out.is_err() && wrote_any {
                        if let Some(saved) = st.saved_states.get(device_id) {
                            let _ = saved.restore_player_leds();
                        }
                    }
                    out
                } else if let Some(hid) = dev.dualsense_hidraw.as_ref() {
                    let opts = DualSenseOutputOpts {
                        player_leds: Some(mask),
                        ..DualSenseOutputOpts::default()
                    };
                    write_dualsense_hid_report(hid, &dev.transport, &opts)
                } else {
                    Err("Controller does not expose player LEDs".into())
                };
                if res.is_err() {
                    if let Some(saved) = st.saved_states.get_mut(device_id) {
                        saved.player_leds_dirty = prev_dirty;
                    }
                }
                res
            }
            "guide_led" => {
                let Some(guide_dir) = dev.led_guide_path.as_ref() else {
                    return json!({ "ok": false, "error": "Controller does not expose a Guide LED" });
                };
                let pct = params.get("brightness").and_then(|v| v.as_u64()).unwrap_or(20).min(100);
                let max_br = read_trimmed(guide_dir.join("max_brightness"))
                    .parse::<u64>()
                    .ok()
                    .filter(|&v| v > 0)
                    .unwrap_or(100);
                let raw = ((pct * max_br + 50) / 100).min(max_br);
                let prev_dirty = st
                    .saved_states
                    .get(device_id)
                    .map(|s| s.guide_led_dirty)
                    .unwrap_or(false);
                if let Some(saved) = st.saved_states.get_mut(device_id) {
                    saved.guide_led_dirty = true;
                }
                let r = fs::write(guide_dir.join("brightness"), format!("{raw}\n"))
                    .map_err(|e| format!("Failed to update Guide LED: {e}"));
                if r.is_err() {
                    if let Some(saved) = st.saved_states.get_mut(device_id) {
                        saved.guide_led_dirty = prev_dirty;
                    }
                }
                r
            }
            "mute_led" => {
                let Some(hid) = dev.dualsense_hidraw.as_ref() else {
                    return json!({ "ok": false, "error": "Mute LED requires DualSense HID endpoint" });
                };
                let mode_str = params.get("mode").and_then(|v| v.as_str()).unwrap_or("off");
                let mode: u8 = match mode_str {
                    "off" => 0,
                    "on" => 1,
                    "pulse" => 2,
                    _ => return json!({ "ok": false, "error": format!("Invalid mute LED mode: {mode_str}") }),
                };
                let opts = DualSenseOutputOpts {
                    mute_led: Some(mode),
                    ..DualSenseOutputOpts::default()
                };
                let prev_dirty = st
                    .saved_states
                    .get(device_id)
                    .map(|s| s.mute_led_dirty)
                    .unwrap_or(false);
                if let Some(saved) = st.saved_states.get_mut(device_id) {
                    saved.mute_led_dirty = true;
                }
                let r = write_dualsense_hid_report(hid, &dev.transport, &opts);
                if let Some(saved) = st.saved_states.get_mut(device_id) {
                    if r.is_ok() {
                        saved.mute_led_dirty = mode != 0;
                    } else {
                        saved.mute_led_dirty = prev_dirty;
                    }
                }
                r
            }
            _ => Err(format!("Unsupported gamepad feature: {feature}")),
        };

        match res {
            Ok(()) => json!({ "ok": true }),
            Err(err) => json!({ "ok": false, "error": err }),
        }
    }

    pub fn close(&self) {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        st.closed = true;
        st.stop_rumble(true);
        if let Some(prev) = st.active.take() {
            prev.stop.store(true, Ordering::Release);
            let _ = prev.handle.join();
        }
        let all: Vec<SavedDeviceState> = st.saved_states.values().cloned().collect();
        st.saved_states.clear();
        for saved in all {
            let _ = saved.restore();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    fn mkfifo_test(p: &Path) {
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let c = CString::new(p.as_os_str().as_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0);
    }

    fn cap_words_for_bits(bits: &[u16]) -> String {
        let max_word = bits.iter().map(|&b| (b as usize) / 64).max().unwrap_or(0).max(4);
        let mut words = vec![0u64; max_word + 1];
        for &b in bits {
            words[(b as usize) / 64] |= 1u64 << ((b as usize) % 64);
        }
        words.iter().rev().map(|w| format!("{w:x}")).collect::<Vec<_>>().join(" ")
    }

    fn ev_pkt(kind: u16, code: u16, value: i32) -> [u8; 24] {
        let mut b = [0u8; 24];
        b[16..18].copy_from_slice(&kind.to_le_bytes());
        b[18..20].copy_from_slice(&code.to_le_bytes());
        b[20..24].copy_from_slice(&value.to_le_bytes());
        b
    }

    fn wait_json_frame<F: Fn(&Value) -> bool>(frames: &Arc<Mutex<Vec<Value>>>, pred: F) -> Option<Value> {
        let start = Instant::now();
        while start.elapsed() < Duration::from_millis(240) {
            if let Some(found) = frames.lock().unwrap().iter().rev().find(|v| pred(v)).cloned() {
                return Some(found);
            }
            thread::sleep(Duration::from_millis(3));
        }
        None
    }

    #[test]
    fn handheld_pc_and_playstation_evdev_mappings_match_hid_watch_across_768_keycodes() {
        let cal = EvdevAxisCalibration::default();
        let stick = crate::hid_watch::AxisScale { min: -32768, max: 32767 };
        let trig = crate::hid_watch::AxisScale { min: 0, max: 255 };
        for kind in ["handheld_pc", "dualsense", "dualshock", "generic"] {
            for code in 0u16..=0x2ffu16 {
                let mut gp_f = GamepadFrame::default();
                apply_evdev_main_event_for_kind(&mut gp_f, &cal, kind, EV_KEY, code, 1);
                let mut hw_s = crate::hid_watch::HidLiveState::default();
                let (mut hat, mut kb) = (0u32, 0u32);
                crate::hid_watch::apply_evdev_event_for_kind(
                    &mut hw_s,
                    &mut hat,
                    &mut kb,
                    kind,
                    EV_KEY,
                    code,
                    1,
                    stick,
                    trig,
                );
                assert_eq!(
                    gp_f.buttons, hw_s.buttons,
                    "{kind} evdev divergence at keycode {code:#x}"
                );
            }
        }
    }

    #[test]
    fn c3_01_handheld_evdev_capabilities_match_advertised_qam_share_and_cz_rear_keys() {
        let base_keys = [0x130, 0x131, 0x133, 0x134, 0x136, 0x137, 0x138, 0x139, 0x13a, 0x13b, 0x13c, 0x13d, 0x13e];
        let cal = EvdevAxisCalibration::default();
        let cases: [(&str, &[u16], bool, bool, u8, u32); 4] = [
            ("plain_xinput", &[], false, false, 0, 0),
            ("with_qam_2c4", &[0x2c4], true, false, 0, BTN_QAM),
            ("with_record_a7", &[0xa7], false, true, 0, BTN_SHARE),
            ("with_cz_rear", &[0x132, 0x135], false, false, 2, BTN_L4 | BTN_R4),
        ];
        for (tag, extra, exp_qam, exp_share, exp_rear, exp_ext_bits) in cases {
            let root = std::env::temp_dir().join(format!("pt_c3_01_{tag}_{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            let sys = root.join("sys");
            let dev = root.join("dev");
            fs::create_dir_all(sys.join("class/dmi/id")).unwrap();
            fs::write(sys.join("class/dmi/id/product_name"), "ROG Xbox Ally X RC73XA_RC73XA
").unwrap();
            let ev_dir = sys.join("class/input/event13/device");
            fs::create_dir_all(ev_dir.join("id")).unwrap();
            fs::create_dir_all(ev_dir.join("capabilities")).unwrap();
            fs::create_dir_all(dev.join("input")).unwrap();
            fs::write(ev_dir.join("name"), "ASUS ROG Ally X Gamepad
").unwrap();
            fs::write(ev_dir.join("id/vendor"), "0b05
").unwrap();
            fs::write(ev_dir.join("id/product"), "1b4c
").unwrap();
            fs::write(ev_dir.join("id/bustype"), "0003
").unwrap();
            let mut all_keys = base_keys.to_vec();
            all_keys.extend_from_slice(extra);
            let key_mask = cap_words_for_bits(&all_keys);
            fs::write(ev_dir.join("capabilities/ev"), "20000b
").unwrap();
            fs::write(ev_dir.join("capabilities/abs"), "3003f
").unwrap();
            fs::write(ev_dir.join("capabilities/key"), format!("{key_mask}
")).unwrap();
            fs::write(ev_dir.join("capabilities/ff"), "10000 0
").unwrap();
            fs::write(dev.join("input/event13"), b"").unwrap();

            let pads = discover_gamepads(&sys, &dev);
            assert_eq!(pads.len(), 1, "{tag}");
            let pad = &pads[0];
            assert_eq!(pad.capabilities.qam_button, exp_qam, "{tag} qam_button");
            assert_eq!(pad.capabilities.share_button, exp_share, "{tag} share_button");
            assert_eq!(pad.capabilities.rear_button_count, exp_rear, "{tag} rear_button_count");
            assert_eq!(pad.capabilities.back_buttons, exp_rear > 0, "{tag} back_buttons");

            let mut reached: u32 = 0;
            for code in 0u16..=0x2ffu16 {
                if parse_cap_bit(&key_mask, code as usize) {
                    let mut f = GamepadFrame::default();
                    apply_evdev_main_event_for_kind(&mut f, &cal, &pad.kind, EV_KEY, code, 1);
                    reached |= f.buttons;
                }
            }
            let ext_mask = BTN_QAM | BTN_SHARE | BTN_L4 | BTN_R4 | BTN_L5 | BTN_R5;
            assert_eq!(reached & ext_mask, exp_ext_bits, "{tag} advertised-key reachability mismatch");
            let _ = fs::remove_dir_all(&root);
        }
    }

    #[test]
    fn c3_02_hat_dpad_fast_tap_latches_and_intra_syn_chord_order_never_false_latches_cc() {
        let root = std::env::temp_dir().join(format!("pt_c3_02_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let sys = root.join("sys");
        let dev = root.join("dev");
        fs::create_dir_all(sys.join("class/dmi/id")).unwrap();
        fs::write(sys.join("class/dmi/id/product_name"), "ROG Xbox Ally X RC73XA_RC73XA
").unwrap();
        let ev_dir = sys.join("class/input/event13/device");
        fs::create_dir_all(ev_dir.join("id")).unwrap();
        fs::create_dir_all(ev_dir.join("capabilities")).unwrap();
        fs::write(ev_dir.join("name"), "ASUS ROG Ally X Gamepad
").unwrap();
        fs::write(ev_dir.join("id/vendor"), "0b05
").unwrap();
        fs::write(ev_dir.join("id/product"), "1b4c
").unwrap();
        fs::write(ev_dir.join("id/bustype"), "0003
").unwrap();
        fs::write(ev_dir.join("capabilities/ev"), "20000b
").unwrap();
        fs::write(ev_dir.join("capabilities/abs"), "3003f
").unwrap();
        fs::write(ev_dir.join("capabilities/key"), "7fdb000000000000 0 0 0 0
").unwrap();
        fs::write(ev_dir.join("capabilities/ff"), "10000 0
").unwrap();
        let fifo = dev.join("input/event13");
        mkfifo_test(&fifo);
        let mut rw = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&fifo).unwrap();

        let svc = GamepadTesterService::new(sys, dev);
        let frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let f_cl = frames.clone();
        svc.set_active(true, Some("evdev:event13"), Arc::new(move |v| f_cl.lock().unwrap().push(v)));
        let _ = wait_json_frame(&frames, |_| true);

        // 1. All 4 EV_ABS hat directions fast press + release in same emit window
        for (axis, val, exp_bit) in [
            (ABS_HAT0Y, -1, BTN_DU),
            (ABS_HAT0Y, 1, BTN_DD),
            (ABS_HAT0X, -1, BTN_DL),
            (ABS_HAT0X, 1, BTN_DR),
        ] {
            frames.lock().unwrap().clear();
            let mut pkt = Vec::new();
            pkt.extend_from_slice(&ev_pkt(EV_ABS, axis, val));
            pkt.extend_from_slice(&ev_pkt(EV_SYN, SYN_REPORT, 0));
            pkt.extend_from_slice(&ev_pkt(EV_ABS, axis, 0));
            pkt.extend_from_slice(&ev_pkt(EV_SYN, SYN_REPORT, 0));
            rw.write_all(&pkt).unwrap();
            let got = wait_json_frame(&frames, |v| v["buttons_latch"].as_u64().unwrap_or(0) != 0)
                .expect("fast hat tap frame");
            assert_eq!(got["buttons"].as_u64(), Some(0));
            assert_eq!(got["buttons_latch"].as_u64(), Some(exp_bit as u64));
        }

        // 2. Intra-packet order invariance: Guide down -> SYN, then Arrangement A (X down -> Guide up -> SYN) vs Arrangement B (Guide up -> X down -> SYN)
        for arr_a in [true, false] {
            frames.lock().unwrap().clear();
            let mut p1 = Vec::new();
            p1.extend_from_slice(&ev_pkt(EV_KEY, BTN_MODE, 1));
            p1.extend_from_slice(&ev_pkt(EV_SYN, SYN_REPORT, 0));
            if arr_a {
                p1.extend_from_slice(&ev_pkt(EV_KEY, BTN_NORTH, 1));
                p1.extend_from_slice(&ev_pkt(EV_KEY, BTN_MODE, 0));
            } else {
                p1.extend_from_slice(&ev_pkt(EV_KEY, BTN_MODE, 0));
                p1.extend_from_slice(&ev_pkt(EV_KEY, BTN_NORTH, 1));
            }
            p1.extend_from_slice(&ev_pkt(EV_SYN, SYN_REPORT, 0));
            rw.write_all(&p1).unwrap();
            let got = wait_json_frame(&frames, |v| v["buttons"].as_u64() == Some(BTN_X as u64))
                .expect("order invariance frame");
            assert_eq!(got["buttons"].as_u64(), Some(BTN_X as u64));
            assert_eq!(got["buttons_latch"].as_u64(), Some((BTN_STEAM | BTN_X) as u64), "arr_a={arr_a}");

            frames.lock().unwrap().clear();
            let mut rel = Vec::new();
            rel.extend_from_slice(&ev_pkt(EV_KEY, BTN_NORTH, 0));
            rel.extend_from_slice(&ev_pkt(EV_SYN, SYN_REPORT, 0));
            rw.write_all(&rel).unwrap();
            let got_rel = wait_json_frame(&frames, |v| v["buttons"].as_u64() == Some(0)).expect("release frame");
            assert_eq!(got_rel["buttons"].as_u64(), Some(0));
        }

        svc.close();
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn c3_03_external_usb_8bitdo_never_folds_handheld_cc_across_both_services() {
        for (tag, name, vid, pid, bus, exp_kind, exp_gn) in [
            ("usb_8bitdo", "8BitDo Pro 2 Controller", "2dc8", "6003", "0003", "generic", BTN_STEAM | BTN_X),
            ("bt_8bitdo", "8BitDo Pro 2 Controller", "2dc8", "6003", "0005", "generic", BTN_STEAM | BTN_X),
            ("internal_asus", "ASUS ROG Ally X Gamepad", "0b05", "1b4c", "0003", "handheld_pc", BTN_CC),
        ] {
            let root = std::env::temp_dir().join(format!("pt_c3_03_{tag}_{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            let sys = root.join("sys");
            let dev = root.join("dev");
            fs::create_dir_all(sys.join("class/dmi/id")).unwrap();
            fs::write(sys.join("class/dmi/id/product_name"), "ROG Xbox Ally X RC73XA_RC73XA
").unwrap();
            let ev_dir = sys.join("class/input/event3/device");
            fs::create_dir_all(ev_dir.join("id")).unwrap();
            fs::create_dir_all(ev_dir.join("capabilities")).unwrap();
            fs::write(ev_dir.join("name"), format!("{name}
")).unwrap();
            fs::write(ev_dir.join("id/vendor"), format!("{vid}
")).unwrap();
            fs::write(ev_dir.join("id/product"), format!("{pid}
")).unwrap();
            fs::write(ev_dir.join("id/bustype"), format!("{bus}
")).unwrap();
            fs::write(ev_dir.join("capabilities/ev"), "20000b
").unwrap();
            fs::write(ev_dir.join("capabilities/abs"), "3003f
").unwrap();
            fs::write(ev_dir.join("capabilities/key"), "7fdb000000000000 0 0 0 0
").unwrap();
            fs::write(ev_dir.join("capabilities/ff"), "10000 0
").unwrap();
            let fifo = dev.join("input/event3");
            mkfifo_test(&fifo);
            let mut rw = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&fifo).unwrap();

            assert_eq!(crate::hid_watch::detect_evdev_controller_kind(&sys, &fifo), exp_kind, "{tag} hid_watch kind");
            let pads = discover_gamepads(&sys, &dev);
            assert_eq!(pads[0].kind, exp_kind, "{tag} gamepad_tester kind");

            // Drive live HidWatchService
            let hw_svc = crate::hid_watch::HidWatchService::new(sys.clone(), dev.clone());
            let hw_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
            let hw_cl = hw_frames.clone();
            hw_svc.set_enabled(true, Some(false), Arc::new(move |v| hw_cl.lock().unwrap().push(v)));
            let mut pkt = Vec::new();
            pkt.extend_from_slice(&ev_pkt(EV_KEY, BTN_MODE, 1));
            pkt.extend_from_slice(&ev_pkt(EV_KEY, BTN_NORTH, 1));
            pkt.extend_from_slice(&ev_pkt(EV_SYN, SYN_REPORT, 0));
            rw.write_all(&pkt).unwrap();
            let got_hw = wait_json_frame(&hw_frames, |v| v["buttons"].as_u64().unwrap_or(0) != 0).expect("hw frame");
            hw_svc.close();
            assert_eq!(got_hw["buttons"].as_u64(), Some(exp_gn as u64), "{tag} HidWatchService buttons");

            // Drive live GamepadTesterService
            let gp_svc = GamepadTesterService::new(sys, dev);
            let gp_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
            let gp_cl = gp_frames.clone();
            gp_svc.set_active(true, Some("evdev:event3"), Arc::new(move |v| gp_cl.lock().unwrap().push(v)));
            let _ = wait_json_frame(&gp_frames, |_| true);
            gp_frames.lock().unwrap().clear();
            rw.write_all(&pkt).unwrap();
            let got_gp = wait_json_frame(&gp_frames, |v| v["buttons"].as_u64().unwrap_or(0) != 0).expect("gp frame");
            gp_svc.close();
            assert_eq!(got_gp["buttons"].as_u64(), Some(exp_gn as u64), "{tag} GamepadTesterService buttons");

            let _ = fs::remove_dir_all(&root);
        }
    }

    #[test]
    fn c4_01_asymmetric_rear_external_qam_cz_share_and_no_guide_capabilities() {
        let base_keys = [0x130, 0x131, 0x133, 0x134, 0x136, 0x137, 0x138, 0x139, 0x13a, 0x13b, 0x13c, 0x13d, 0x13e];
        // 1. Handheld asymmetric rear keys never over-claim phantom pairs/quads
        for (tag, extra, exp_rear) in [
            ("c_only", &[0x132u16][..], 0u8),
            ("z_only", &[0x135u16][..], 0u8),
            ("th1_only", &[0x2c0u16][..], 0u8),
            ("th3_th4_only", &[0x2c2u16, 0x2c3][..], 0u8),
            ("th1_th2_th3", &[0x2c0u16, 0x2c1, 0x2c2][..], 2u8),
            ("cz_pair", &[0x132u16, 0x135][..], 2u8),
            ("th1_to_4", &[0x2c0u16, 0x2c1, 0x2c2, 0x2c3][..], 4u8),
        ] {
            let mut all = base_keys.to_vec();
            all.extend_from_slice(extra);
            let mask = cap_words_for_bits(&all);
            assert_eq!(handheld_evdev_rear_count(&mask), exp_rear, "handheld {tag}");
        }

        // 2. External generic controller with TH5 (0x2c4) + BTN_C + BTN_Z + sticks/triggers:
        //    qam_button=true, share_button=true, live 0x2c4 -> BTN_QAM, live 0x135 -> BTN_SHARE across BOTH services!
        let root = std::env::temp_dir().join(format!("pt_c4_01_ext_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let sys = root.join("sys");
        let dev = root.join("dev");
        fs::create_dir_all(sys.join("class/dmi/id")).unwrap();
        fs::write(sys.join("class/dmi/id/product_name"), "ROG Xbox Ally X RC73XA_RC73XA
").unwrap();
        let ev_dir = sys.join("class/input/event8/device");
        fs::create_dir_all(ev_dir.join("id")).unwrap();
        fs::create_dir_all(ev_dir.join("capabilities")).unwrap();
        fs::write(ev_dir.join("name"), "8BitDo Ultimate Custom Pad
").unwrap();
        fs::write(ev_dir.join("id/vendor"), "2dc8
").unwrap();
        fs::write(ev_dir.join("id/product"), "310a
").unwrap();
        fs::write(ev_dir.join("id/bustype"), "0003
").unwrap();
        let mut ext_keys = base_keys.to_vec();
        ext_keys.extend_from_slice(&[0x132, 0x135, 0x2c0, 0x2c4]); // single TH1 -> rear=0, C+Z -> share=true, TH5 -> qam=true
        let ext_mask = cap_words_for_bits(&ext_keys);
        fs::write(ev_dir.join("capabilities/ev"), "20000b
").unwrap();
        fs::write(ev_dir.join("capabilities/abs"), "3003f
").unwrap();
        fs::write(ev_dir.join("capabilities/key"), format!("{ext_mask}
")).unwrap();
        fs::write(ev_dir.join("capabilities/ff"), "10000 0
").unwrap();
        let fifo = dev.join("input/event8");
        mkfifo_test(&fifo);
        let mut rw = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&fifo).unwrap();

        let pads = discover_gamepads(&sys, &dev);
        assert_eq!(pads.len(), 1);
        assert_eq!(pads[0].kind, "generic");
        assert!(pads[0].capabilities.qam_button, "generic 0x2c4 qam_button");
        assert!(pads[0].capabilities.share_button, "generic sticks+triggers C+Z share_button");
        assert_eq!(pads[0].capabilities.rear_button_count, 0, "single TH1 must not claim 2 rear paddles");

        let hw_svc = crate::hid_watch::HidWatchService::new(sys.clone(), dev.clone());
        let hw_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let hw_cl = hw_frames.clone();
        hw_svc.set_enabled(true, Some(false), Arc::new(move |v| hw_cl.lock().unwrap().push(v)));
        let mut p_qam = Vec::new();
        p_qam.extend_from_slice(&ev_pkt(EV_KEY, BTN_TRIGGER_HAPPY5, 1));
        p_qam.extend_from_slice(&ev_pkt(EV_SYN, SYN_REPORT, 0));
        rw.write_all(&p_qam).unwrap();
        let got_hw_qam = wait_json_frame(&hw_frames, |v| v["buttons"].as_u64() == Some(BTN_QAM as u64)).expect("hw generic QAM");
        assert_eq!(got_hw_qam["buttons"].as_u64(), Some(BTN_QAM as u64));
        let mut r_qam = Vec::new();
        r_qam.extend_from_slice(&ev_pkt(EV_KEY, BTN_TRIGGER_HAPPY5, 0));
        r_qam.extend_from_slice(&ev_pkt(EV_SYN, SYN_REPORT, 0));
        rw.write_all(&r_qam).unwrap();
        let _ = wait_json_frame(&hw_frames, |v| v["buttons"].as_u64() == Some(0)).expect("hw generic QAM rel");
        hw_svc.close();

        let gp_svc = GamepadTesterService::new(sys, dev);
        let gp_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let gp_cl = gp_frames.clone();
        gp_svc.set_active(true, Some("evdev:event8"), Arc::new(move |v| gp_cl.lock().unwrap().push(v)));
        let _ = wait_json_frame(&gp_frames, |_| true);
        gp_frames.lock().unwrap().clear();
        rw.write_all(&p_qam).unwrap();
        let got_gp_qam = wait_json_frame(&gp_frames, |v| v["buttons"].as_u64() == Some(BTN_QAM as u64)).expect("gp generic QAM");
        assert_eq!(got_gp_qam["buttons"].as_u64(), Some(BTN_QAM as u64));
        rw.write_all(&r_qam).unwrap();
        let _ = wait_json_frame(&gp_frames, |v| v["buttons"].as_u64() == Some(0)).expect("gp generic QAM rel");
        gp_frames.lock().unwrap().clear();
        let mut p_z = Vec::new();
        p_z.extend_from_slice(&ev_pkt(EV_KEY, BTN_Z, 1));
        p_z.extend_from_slice(&ev_pkt(EV_SYN, SYN_REPORT, 0));
        rw.write_all(&p_z).unwrap();
        let got_gp_z = wait_json_frame(&gp_frames, |v| v["buttons"].as_u64() == Some(BTN_SHARE as u64)).expect("gp generic BTN_Z -> SHARE");
        assert_eq!(got_gp_z["buttons"].as_u64(), Some(BTN_SHARE as u64));
        gp_svc.close();
        let _ = fs::remove_dir_all(&root);

        // 3. Xbox Ally fallback without BTN_MODE (0x13c): guide_button=false, cc_button=false
        let root_ng = std::env::temp_dir().join(format!("pt_c4_01_noguide_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root_ng);
        let sys_ng = root_ng.join("sys");
        let dev_ng = root_ng.join("dev");
        fs::create_dir_all(sys_ng.join("class/dmi/id")).unwrap();
        fs::write(sys_ng.join("class/dmi/id/product_name"), "ROG Xbox Ally X RC73XA_RC73XA
").unwrap();
        let ng_dir = sys_ng.join("class/input/event22/device");
        fs::create_dir_all(ng_dir.join("id")).unwrap();
        fs::create_dir_all(ng_dir.join("capabilities")).unwrap();
        fs::create_dir_all(dev_ng.join("input")).unwrap();
        fs::write(ng_dir.join("name"), "ASUS ROG Ally X Gamepad
").unwrap();
        fs::write(ng_dir.join("id/vendor"), "0b05
").unwrap();
        fs::write(ng_dir.join("id/product"), "1b4c
").unwrap();
        fs::write(ng_dir.join("id/bustype"), "0003
").unwrap();
        let no_guide_keys: Vec<u16> = base_keys.iter().copied().filter(|&k| k != BTN_MODE).collect();
        fs::write(ng_dir.join("capabilities/ev"), "20000b
").unwrap();
        fs::write(ng_dir.join("capabilities/abs"), "3003f
").unwrap();
        fs::write(ng_dir.join("capabilities/key"), format!("{}
", cap_words_for_bits(&no_guide_keys))).unwrap();
        fs::write(ng_dir.join("capabilities/ff"), "10000 0
").unwrap();
        fs::write(dev_ng.join("input/event22"), b"").unwrap();
        let ng_pads = discover_gamepads(&sys_ng, &dev_ng);
        assert_eq!(ng_pads.len(), 1);
        assert_eq!(ng_pads[0].kind, "handheld_pc");
        assert!(!ng_pads[0].capabilities.guide_button, "missing 0x13c must set guide_button=false");
        assert!(!ng_pads[0].capabilities.cc_button, "missing 0x13c must set cc_button=false");
        let _ = fs::remove_dir_all(&root_ng);
    }

    #[test]
    fn c4_02_split_uncommitted_packet_never_emits_cc_and_syn_dropped_preserves_aliased_keys() {
        // 1. Split FIFO: Guide down -> SYN, then North down WITHOUT SYN across multiple emit cycles, then Guide up -> SYN
        let root = std::env::temp_dir().join(format!("pt_c4_02_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let sys = root.join("sys");
        let dev = root.join("dev");
        fs::create_dir_all(sys.join("class/dmi/id")).unwrap();
        fs::write(sys.join("class/dmi/id/product_name"), "ROG Xbox Ally X RC73XA_RC73XA
").unwrap();
        let ev_dir = sys.join("class/input/event13/device");
        fs::create_dir_all(ev_dir.join("id")).unwrap();
        fs::create_dir_all(ev_dir.join("capabilities")).unwrap();
        fs::write(ev_dir.join("name"), "ASUS ROG Ally X Gamepad
").unwrap();
        fs::write(ev_dir.join("id/vendor"), "0b05
").unwrap();
        fs::write(ev_dir.join("id/product"), "1b4c
").unwrap();
        fs::write(ev_dir.join("id/bustype"), "0003
").unwrap();
        fs::write(ev_dir.join("capabilities/ev"), "20000b
").unwrap();
        fs::write(ev_dir.join("capabilities/abs"), "3003f
").unwrap();
        fs::write(ev_dir.join("capabilities/key"), "7fdb000000000000 0 0 0 0
").unwrap();
        fs::write(ev_dir.join("capabilities/ff"), "10000 0
").unwrap();
        let fifo = dev.join("input/event13");
        mkfifo_test(&fifo);
        let mut rw = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&fifo).unwrap();

        let svc = GamepadTesterService::new(sys, dev);
        let frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let f_cl = frames.clone();
        svc.set_active(true, Some("evdev:event13"), Arc::new(move |v| f_cl.lock().unwrap().push(v)));
        let _ = wait_json_frame(&frames, |_| true);
        frames.lock().unwrap().clear();

        // Packet 1: Guide down -> SYN
        let mut p1 = Vec::new();
        p1.extend_from_slice(&ev_pkt(EV_KEY, BTN_MODE, 1));
        p1.extend_from_slice(&ev_pkt(EV_SYN, SYN_REPORT, 0));
        rw.write_all(&p1).unwrap();
        let f1 = wait_json_frame(&frames, |v| v["buttons"].as_u64() == Some(BTN_STEAM as u64)).expect("pkt 1 guide");
        assert_eq!(f1["polling"]["packets"].as_u64(), Some(1));
        frames.lock().unwrap().clear();

        // Uncommitted half-packet: North down WITHOUT SYN_REPORT! Wait 45ms (> 2x EMIT_PACE)
        rw.write_all(&ev_pkt(EV_KEY, BTN_NORTH, 1)).unwrap();
        thread::sleep(Duration::from_millis(45));
        {
            let mid = frames.lock().unwrap();
            assert!(
                mid.iter().all(|f| {
                    let b = f["buttons"].as_u64().unwrap_or(0) as u32;
                    let l = f["buttons_latch"].as_u64().unwrap_or(0) as u32;
                    (b & BTN_CC) == 0 && (l & BTN_CC) == 0
                }),
                "uncommitted pre-SYN_REPORT event must NEVER emit BTN_CC: {:?}",
                *mid
            );
            assert!(mid.is_empty(), "uncommitted pre-SYN_REPORT event must not emit dirty frame: {:?}", *mid);
        }

        // Complete Packet 2: Guide up -> SYN_REPORT -> buttons MUST be BTN_X (0x4), latch MUST NOT contain BTN_CC!
        let mut p2 = Vec::new();
        p2.extend_from_slice(&ev_pkt(EV_KEY, BTN_MODE, 0));
        p2.extend_from_slice(&ev_pkt(EV_SYN, SYN_REPORT, 0));
        rw.write_all(&p2).unwrap();
        let f2 = wait_json_frame(&frames, |v| v["buttons"].as_u64() == Some(BTN_X as u64)).expect("pkt 2 north only");
        assert_eq!(f2["polling"]["packets"].as_u64(), Some(2));
        assert_eq!(f2["buttons"].as_u64(), Some(BTN_X as u64));
        assert_eq!((f2["buttons_latch"].as_u64().unwrap_or(0) as u32) & BTN_CC, 0, "latch must never contain BTN_CC");

        // Packet 3: North up -> SYN_REPORT
        frames.lock().unwrap().clear();
        let mut p3 = Vec::new();
        p3.extend_from_slice(&ev_pkt(EV_KEY, BTN_NORTH, 0));
        p3.extend_from_slice(&ev_pkt(EV_SYN, SYN_REPORT, 0));
        rw.write_all(&p3).unwrap();
        let _ = wait_json_frame(&frames, |v| v["buttons"].as_u64() == Some(0)).expect("pkt 3 release");
        svc.close();
        let _ = fs::remove_dir_all(&root);

        // 2. EVIOCGKEY / SYN_DROPPED alias preservation across SHARE (KEY_RECORD/KEY_SYSRQ), L4 (TH1/GEAR_DOWN/BTN_C), R4 (TH2/GEAR_UP/BTN_Z), QAM (TH5)
        let cal = EvdevAxisCalibration::default();
        for (held_code, kind, exp_bit) in [
            (BTN_SOUTH, "handheld_pc", BTN_A),
            (KEY_RECORD, "handheld_pc", BTN_SHARE),
            (KEY_SYSRQ, "handheld_pc", BTN_SHARE),
            (BTN_TRIGGER_HAPPY1, "handheld_pc", BTN_L4),
            (BTN_GEAR_DOWN, "handheld_pc", BTN_L4),
            (BTN_C, "handheld_pc", BTN_L4),
            (BTN_TRIGGER_HAPPY2, "handheld_pc", BTN_R4),
            (BTN_GEAR_UP, "handheld_pc", BTN_R4),
            (BTN_Z, "handheld_pc", BTN_R4),
            (BTN_Z, "generic", BTN_SHARE),
            (BTN_TRIGGER_HAPPY5, "handheld_pc", BTN_QAM),
            (BTN_TRIGGER_HAPPY5, "generic", BTN_QAM),
        ] {
            let mut bitmap = [0u8; KEY_BITMAP_LEN];
            bitmap[(held_code as usize) / 8] |= 1u8 << ((held_code as usize) % 8);
            let mut f = GamepadFrame::default();
            f.buttons = BTN_B; // stale bit not in bitmap must be cleared
            sync_evdev_key_bitmap(&bitmap, &mut f, &cal, kind, 0);
            assert_eq!(f.buttons, exp_bit, "EVIOCGKEY recovery failed for code={held_code:#x} kind={kind}");
        }
    }

    #[test]
    fn c4_03_removable_usb_excluded_and_dual_service_builtin_tiebreak_matches_across_all_permutations() {
        // 1. Single external ASUS USB controller explicitly marked removable -> BOTH services keep generic (0x100004, NOT BTN_CC)
        {
            let root = std::env::temp_dir().join(format!("pt_c4_03_rem_{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            let sys = root.join("sys");
            let dev = root.join("dev");
            fs::create_dir_all(sys.join("class/dmi/id")).unwrap();
            fs::write(sys.join("class/dmi/id/product_name"), "ROG Xbox Ally X RC73XA_RC73XA
").unwrap();
            let ev_dir = sys.join("class/input/event6/device");
            fs::create_dir_all(ev_dir.join("id")).unwrap();
            fs::create_dir_all(ev_dir.join("capabilities")).unwrap();
            fs::write(ev_dir.join("name"), "ASUS ROG Raikiri Pro
").unwrap();
            fs::write(ev_dir.join("id/vendor"), "0b05
").unwrap();
            fs::write(ev_dir.join("id/product"), "1a96
").unwrap();
            fs::write(ev_dir.join("id/bustype"), "0003
").unwrap();
            fs::write(ev_dir.join("removable"), "removable
").unwrap();
            fs::write(ev_dir.join("capabilities/ev"), "20000b
").unwrap();
            fs::write(ev_dir.join("capabilities/abs"), "3003f
").unwrap();
            fs::write(ev_dir.join("capabilities/key"), "7fdb000000000000 0 0 0 0
").unwrap();
            fs::write(ev_dir.join("capabilities/ff"), "10000 0
").unwrap();
            let fifo = dev.join("input/event6");
            mkfifo_test(&fifo);
            let mut rw = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&fifo).unwrap();

            assert_eq!(crate::hid_watch::detect_evdev_controller_kind(&sys, &fifo), "generic");
            let pads = discover_gamepads(&sys, &dev);
            assert_eq!(pads.len(), 1);
            assert_eq!(pads[0].kind, "generic");
            assert_eq!(pads[0].transport, "usb");

            let mut pkt = Vec::new();
            pkt.extend_from_slice(&ev_pkt(EV_KEY, BTN_MODE, 1));
            pkt.extend_from_slice(&ev_pkt(EV_KEY, BTN_NORTH, 1));
            pkt.extend_from_slice(&ev_pkt(EV_SYN, SYN_REPORT, 0));

            let hw_svc = crate::hid_watch::HidWatchService::new(sys.clone(), dev.clone());
            let hw_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
            let hw_cl = hw_frames.clone();
            hw_svc.set_enabled(true, Some(false), Arc::new(move |v| hw_cl.lock().unwrap().push(v)));
            rw.write_all(&pkt).unwrap();
            let got_hw = wait_json_frame(&hw_frames, |v| v["buttons"].as_u64().unwrap_or(0) != 0).expect("hw rem");
            hw_svc.close();
            assert_eq!(got_hw["buttons"].as_u64(), Some((BTN_STEAM | BTN_X) as u64));

            let gp_svc = GamepadTesterService::new(sys, dev);
            let gp_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
            let gp_cl = gp_frames.clone();
            gp_svc.set_active(true, Some("evdev:event6"), Arc::new(move |v| gp_cl.lock().unwrap().push(v)));
            let _ = wait_json_frame(&gp_frames, |_| true);
            gp_frames.lock().unwrap().clear();
            rw.write_all(&pkt).unwrap();
            let got_gp = wait_json_frame(&gp_frames, |v| v["buttons"].as_u64().unwrap_or(0) != 0).expect("gp rem");
            gp_svc.close();
            assert_eq!(got_gp["buttons"].as_u64(), Some((BTN_STEAM | BTN_X) as u64));
            let _ = fs::remove_dir_all(&root);
        }

        // 2. Builtin fixed + external removable (and tiebreak) across all 4 permutations of (node order) x (phys order)
        for (idx, (builtin_node, ext_node, builtin_phys, ext_phys, both_fixed)) in [
            ("event3", "event6", "usb-0000:c4:00.3-9/input0", "usb-0000:c4:00.3-1/input0", false),
            ("event6", "event3", "usb-0000:c4:00.3-1/input0", "usb-0000:c4:00.3-9/input0", false),
            ("event6", "event3", "usb-0000:c4:00.3-9/input0", "usb-0000:c4:00.3-1/input0", false),
            ("event3", "event6", "usb-0000:c4:00.3-9/input0", "usb-0000:c4:00.3-1/input0", true),
        ].into_iter().enumerate() {
            let root = std::env::temp_dir().join(format!("pt_c4_03_perm_{idx}_{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            let sys = root.join("sys");
            let dev = root.join("dev");
            fs::create_dir_all(sys.join("class/dmi/id")).unwrap();
            fs::write(sys.join("class/dmi/id/product_name"), "ROG Xbox Ally X RC73XA_RC73XA
").unwrap();
            for (node, phys, rem) in [
                (builtin_node, builtin_phys, "fixed"),
                (ext_node, ext_phys, if both_fixed { "fixed" } else { "removable" }),
            ] {
                let d = sys.join("class/input").join(node).join("device");
                fs::create_dir_all(d.join("id")).unwrap();
                fs::create_dir_all(d.join("capabilities")).unwrap();
                fs::write(d.join("name"), "ASUS ROG Ally Gamepad
").unwrap();
                fs::write(d.join("id/vendor"), "0b05
").unwrap();
                fs::write(d.join("id/product"), "1b4c
").unwrap();
                fs::write(d.join("id/bustype"), "0003
").unwrap();
                fs::write(d.join("phys"), format!("{phys}
")).unwrap();
                fs::write(d.join("removable"), format!("{rem}
")).unwrap();
                fs::write(d.join("capabilities/ev"), "20000b
").unwrap();
                fs::write(d.join("capabilities/abs"), "3003f
").unwrap();
                fs::write(d.join("capabilities/key"), "7fdb000000000000 0 0 0 0
").unwrap();
                fs::write(d.join("capabilities/ff"), "10000 0
").unwrap();
                mkfifo_test(&dev.join("input").join(node));
            }
            let expected_winner = if both_fixed { "event3" } else { builtin_node };
            let expected_other = if expected_winner == builtin_node { ext_node } else { builtin_node };

            let found_hw = crate::hid_watch::find_evdev_gamepad(&sys, &dev).unwrap();
            assert_eq!(found_hw.file_name().unwrap().to_str(), Some(expected_winner), "perm {idx} find_evdev_gamepad");
            assert_eq!(
                crate::hid_watch::detect_evdev_controller_kind(&sys, &dev.join("input").join(expected_winner)),
                "handheld_pc",
                "perm {idx} winner kind"
            );
            assert_eq!(
                crate::hid_watch::detect_evdev_controller_kind(&sys, &dev.join("input").join(expected_other)),
                "generic",
                "perm {idx} non-winner kind"
            );
            let pads = discover_gamepads(&sys, &dev);
            assert_eq!(pads.len(), 2, "perm {idx}");
            assert_eq!(pads[0].id, format!("evdev:{expected_winner}"), "perm {idx} gp slot 0 id");
            assert_eq!(pads[0].kind, "handheld_pc", "perm {idx} gp slot 0 kind");
            assert_eq!(pads[1].id, format!("evdev:{expected_other}"), "perm {idx} gp slot 1 id");
            assert_eq!(pads[1].kind, "generic", "perm {idx} gp slot 1 kind");
            let _ = fs::remove_dir_all(&root);
        }
    }

    #[test]
    fn c5_01_steam_controller_evdev_paired_rear_capabilities_without_unreachable_paddles() {
        let base_keys: &[u16] = &[
            BTN_SOUTH, BTN_EAST, BTN_NORTH, BTN_WEST, BTN_TL, BTN_TR,
            BTN_SELECT, BTN_START, BTN_MODE, BTN_THUMBL, BTN_THUMBR,
        ];
        let cases: &[(&str, &str, &str, &str, &[u16], u8)] = &[
            ("sc_classic_none", "1102", "Valve Software Steam Controller", "33001b", &[], 0),
            ("sc_classic_th1_only", "1102", "Valve Software Steam Controller", "33001b", &[BTN_TRIGGER_HAPPY1], 0),
            ("sc_classic_gear_pair", "1102", "Valve Software Steam Controller", "33001b", &[BTN_GEAR_DOWN, BTN_GEAR_UP], 2),
            ("sc_modern_none", "1302", "Steam Controller", "3003f", &[], 0),
            ("sc_modern_th1_only", "1302", "Steam Controller", "3003f", &[BTN_TRIGGER_HAPPY1], 0),
            ("sc_modern_th34_only", "1302", "Steam Controller", "3003f", &[BTN_TRIGGER_HAPPY3, BTN_TRIGGER_HAPPY4], 0),
            ("sc_modern_th12_pair", "1302", "Steam Controller", "3003f", &[BTN_TRIGGER_HAPPY1, BTN_TRIGGER_HAPPY2], 2),
            ("sc_modern_th123_incomplete4", "1302", "Steam Controller", "3003f", &[BTN_TRIGGER_HAPPY1, BTN_TRIGGER_HAPPY2, BTN_TRIGGER_HAPPY3], 2),
            ("sc_modern_th1234_full", "1302", "Steam Controller", "3003f", &[BTN_TRIGGER_HAPPY1, BTN_TRIGGER_HAPPY2, BTN_TRIGGER_HAPPY3, BTN_TRIGGER_HAPPY4], 4),
        ];
        let cal = EvdevAxisCalibration::default();
        for (tag, pid, name, abs_mask, extra_keys, exp_rear) in cases {
            let root = std::env::temp_dir().join(format!("pt_c5_01_{tag}_{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            let sys = root.join("sys");
            let dev = root.join("dev");
            let d = sys.join("class/input/event17/device");
            fs::create_dir_all(d.join("id")).unwrap();
            fs::create_dir_all(d.join("capabilities")).unwrap();
            fs::create_dir_all(dev.join("input")).unwrap();
            fs::write(d.join("name"), format!("{name}\n")).unwrap();
            fs::write(d.join("id/vendor"), "28de\n").unwrap();
            fs::write(d.join("id/product"), format!("{pid}\n")).unwrap();
            fs::write(d.join("id/bustype"), "0003\n").unwrap();
            let mut keys = base_keys.to_vec();
            keys.extend_from_slice(extra_keys);
            let key_mask = cap_words_for_bits(&keys);
            fs::write(d.join("capabilities/ev"), "20000b\n").unwrap();
            fs::write(d.join("capabilities/abs"), format!("{abs_mask}\n")).unwrap();
            fs::write(d.join("capabilities/key"), format!("{key_mask}\n")).unwrap();
            fs::write(d.join("capabilities/ff"), "10000 0\n").unwrap();
            fs::write(dev.join("input/event17"), b"").unwrap();

            let pads = discover_gamepads(&sys, &dev);
            assert_eq!(pads.len(), 1, "{tag}");
            let pad = &pads[0];
            assert_eq!(pad.kind, "steam_controller", "{tag}");
            assert_eq!(pad.capabilities.rear_button_count, *exp_rear, "{tag} rear_button_count");
            assert_eq!(pad.capabilities.back_buttons, *exp_rear > 0, "{tag} back_buttons");

            let ev_kind = if !pad.capabilities.right_stick {
                "steam_controller_classic"
            } else {
                "steam_controller"
            };
            let mut reached_rear: u32 = 0;
            for &k in &keys {
                let mut f = GamepadFrame::default();
                apply_evdev_main_event_for_kind(&mut f, &cal, ev_kind, EV_KEY, k, 1);
                reached_rear |= f.buttons & (BTN_L4 | BTN_R4 | BTN_L5 | BTN_R5);
            }
            let declared_rear = match *exp_rear {
                4 => BTN_L4 | BTN_R4 | BTN_L5 | BTN_R5,
                2 => BTN_L4 | BTN_R4,
                _ => 0,
            };
            assert_eq!(declared_rear & !reached_rear, 0, "{tag} unreachable rear HUD targets: declared={declared_rear:#x} reached={reached_rear:#x}");
            let _ = fs::remove_dir_all(&root);
        }
    }

    #[test]
    fn c5_02_stickless_six_button_fightpad_suppresses_z_share_across_both_live_services() {
        // 1. Stickless, triggerless 6-button generic fightpad (BTN_C + BTN_Z, hat-only ABS 0x30000)
        {
            let root = std::env::temp_dir().join(format!("pt_c5_02_fp_{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            let sys = root.join("sys");
            let dev = root.join("dev");
            let d = sys.join("class/input/event9/device");
            fs::create_dir_all(d.join("id")).unwrap();
            fs::create_dir_all(d.join("capabilities")).unwrap();
            fs::write(d.join("name"), "Retro 6-Button Arcade Fightpad\n").unwrap();
            fs::write(d.join("id/vendor"), "0f0d\n").unwrap();
            fs::write(d.join("id/product"), "00c1\n").unwrap();
            fs::write(d.join("id/bustype"), "0003\n").unwrap();
            let fp_keys = [BTN_SOUTH, BTN_EAST, BTN_C, BTN_NORTH, BTN_WEST, BTN_Z, BTN_SELECT, BTN_START];
            fs::write(d.join("capabilities/ev"), "b\n").unwrap();
            fs::write(d.join("capabilities/abs"), "30000\n").unwrap();
            fs::write(d.join("capabilities/key"), format!("{}\n", cap_words_for_bits(&fp_keys))).unwrap();
            let fifo = dev.join("input/event9");
            mkfifo_test(&fifo);
            let mut rw = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&fifo).unwrap();

            assert_eq!(crate::hid_watch::detect_evdev_controller_kind(&sys, &fifo), "generic_no_share");
            let pads = discover_gamepads(&sys, &dev);
            assert_eq!(pads.len(), 1);
            assert_eq!(pads[0].kind, "generic");
            assert!(!pads[0].capabilities.share_button);

            // Press BTN_Z -> SYN_REPORT, then BTN_SOUTH -> SYN_REPORT (proving stream processed Z with 0x0 and emitted only BTN_A)
            let mut pkt = Vec::new();
            pkt.extend_from_slice(&ev_pkt(EV_KEY, BTN_Z, 1));
            pkt.extend_from_slice(&ev_pkt(EV_SYN, SYN_REPORT, 0));
            pkt.extend_from_slice(&ev_pkt(EV_KEY, BTN_SOUTH, 1));
            pkt.extend_from_slice(&ev_pkt(EV_SYN, SYN_REPORT, 0));

            let hw_svc = crate::hid_watch::HidWatchService::new(sys.clone(), dev.clone());
            let hw_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
            let hw_cl = hw_frames.clone();
            hw_svc.set_enabled(true, Some(false), Arc::new(move |v| hw_cl.lock().unwrap().push(v)));
            rw.write_all(&pkt).unwrap();
            let got_hw = wait_json_frame(&hw_frames, |v| v["buttons"].as_u64().unwrap_or(0) != 0).expect("hw fightpad A");
            hw_svc.close();
            assert_eq!(got_hw["buttons"].as_u64(), Some(BTN_A as u64), "HidWatch fightpad Z must NOT map to BTN_SHARE");
            assert!(
                hw_frames.lock().unwrap().iter().all(|v| (v["buttons"].as_u64().unwrap_or(0) as u32 & BTN_SHARE) == 0),
                "HidWatch emitted BTN_SHARE on fightpad Z"
            );

            let gp_svc = GamepadTesterService::new(sys, dev);
            let gp_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
            let gp_cl = gp_frames.clone();
            gp_svc.set_active(true, Some("evdev:event9"), Arc::new(move |v| gp_cl.lock().unwrap().push(v)));
            let _ = wait_json_frame(&gp_frames, |_| true);
            gp_frames.lock().unwrap().clear();
            rw.write_all(&pkt).unwrap();
            let got_gp = wait_json_frame(&gp_frames, |v| (v["buttons"].as_u64().unwrap_or(0) as u32 & BTN_A) != 0).expect("gp fightpad A");
            gp_svc.close();
            assert_eq!(got_gp["buttons"].as_u64(), Some(BTN_A as u64), "GamepadTester fightpad Z must NOT map to BTN_SHARE");
            assert_eq!((got_gp["buttons_latch"].as_u64().unwrap_or(0) as u32) & BTN_SHARE, 0);
            let _ = fs::remove_dir_all(&root);
        }

        // 2. Normal generic controller WITH sticks & triggers + C/Z -> BOTH services map BTN_Z -> BTN_SHARE (0x800000)
        {
            let root = std::env::temp_dir().join(format!("pt_c5_02_norm_{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            let sys = root.join("sys");
            let dev = root.join("dev");
            let d = sys.join("class/input/event10/device");
            fs::create_dir_all(d.join("id")).unwrap();
            fs::create_dir_all(d.join("capabilities")).unwrap();
            fs::write(d.join("name"), "8BitDo Ultimate 2C Wireless\n").unwrap();
            fs::write(d.join("id/vendor"), "2dc8\n").unwrap();
            fs::write(d.join("id/product"), "310a\n").unwrap();
            fs::write(d.join("id/bustype"), "0003\n").unwrap();
            let norm_keys = [BTN_SOUTH, BTN_EAST, BTN_C, BTN_NORTH, BTN_WEST, BTN_Z, BTN_TL, BTN_TR];
            fs::write(d.join("capabilities/ev"), "b\n").unwrap();
            fs::write(d.join("capabilities/abs"), "3003f\n").unwrap();
            fs::write(d.join("capabilities/key"), format!("{}\n", cap_words_for_bits(&norm_keys))).unwrap();
            let fifo = dev.join("input/event10");
            mkfifo_test(&fifo);
            let mut rw = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(&fifo).unwrap();

            assert_eq!(crate::hid_watch::detect_evdev_controller_kind(&sys, &fifo), "generic");
            let pads = discover_gamepads(&sys, &dev);
            assert_eq!(pads.len(), 1);
            assert!(pads[0].capabilities.share_button);

            let mut pkt_z = Vec::new();
            pkt_z.extend_from_slice(&ev_pkt(EV_KEY, BTN_Z, 1));
            pkt_z.extend_from_slice(&ev_pkt(EV_SYN, SYN_REPORT, 0));

            let hw_svc = crate::hid_watch::HidWatchService::new(sys.clone(), dev.clone());
            let hw_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
            let hw_cl = hw_frames.clone();
            hw_svc.set_enabled(true, Some(false), Arc::new(move |v| hw_cl.lock().unwrap().push(v)));
            rw.write_all(&pkt_z).unwrap();
            let got_hw = wait_json_frame(&hw_frames, |v| v["buttons"].as_u64() == Some(BTN_SHARE as u64)).expect("hw normal Z->SHARE");
            hw_svc.close();
            assert_eq!(got_hw["buttons"].as_u64(), Some(BTN_SHARE as u64));

            let gp_svc = GamepadTesterService::new(sys, dev);
            let gp_frames: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
            let gp_cl = gp_frames.clone();
            gp_svc.set_active(true, Some("evdev:event10"), Arc::new(move |v| gp_cl.lock().unwrap().push(v)));
            let _ = wait_json_frame(&gp_frames, |_| true);
            gp_frames.lock().unwrap().clear();
            rw.write_all(&pkt_z).unwrap();
            let got_gp = wait_json_frame(&gp_frames, |v| v["buttons"].as_u64() == Some(BTN_SHARE as u64)).expect("gp normal Z->SHARE");
            gp_svc.close();
            assert_eq!(got_gp["buttons"].as_u64(), Some(BTN_SHARE as u64));
            let _ = fs::remove_dir_all(&root);
        }
    }

    #[test]
    fn c5_04_composite_multi_main_and_face_button_filtering_match_across_both_services() {
        // Counterexample A: Composite physical controller (same phys prefix /input0 & /input1 vs separate phys), hat-only vs full-sticks Main nodes
        for (idx, (p3, p6, abs3, abs6, exp_win, exp_other, exp_pad_count)) in [
            ("usb-0000:c4:00.3-2/input0", "usb-0000:c4:00.3-2/input1", "30000", "3003f", "event6", "event3", 1usize),
            ("usb-0000:c4:00.3-2/input0", "usb-0000:c4:00.3-2/input1", "3003f", "30000", "event3", "event6", 1usize),
            ("usb-0000:c4:00.3-2/input0", "usb-0000:c4:00.3-5/input0", "30000", "3003f", "event6", "event3", 2usize),
        ].into_iter().enumerate() {
            let root = std::env::temp_dir().join(format!("pt_c5_04_comp_{idx}_{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            let sys = root.join("sys");
            let dev = root.join("dev");
            fs::create_dir_all(sys.join("class/dmi/id")).unwrap();
            fs::write(sys.join("class/dmi/id/product_name"), "ROG Xbox Ally X RC73XA_RC73XA\n").unwrap();
            for (node, phys, abs_m) in [("event3", p3, abs3), ("event6", p6, abs6)] {
                let d = sys.join("class/input").join(node).join("device");
                fs::create_dir_all(d.join("id")).unwrap();
                fs::create_dir_all(d.join("capabilities")).unwrap();
                fs::create_dir_all(dev.join("input")).unwrap();
                fs::write(d.join("name"), "ASUS ROG Ally X Gamepad\n").unwrap();
                fs::write(d.join("id/vendor"), "0b05\n").unwrap();
                fs::write(d.join("id/product"), "1b4c\n").unwrap();
                fs::write(d.join("id/bustype"), "0003\n").unwrap();
                fs::write(d.join("phys"), format!("{phys}\n")).unwrap();
                fs::write(d.join("removable"), "fixed\n").unwrap();
                fs::write(d.join("capabilities/ev"), "20000b\n").unwrap();
                fs::write(d.join("capabilities/abs"), format!("{abs_m}\n")).unwrap();
                fs::write(d.join("capabilities/key"), "7fdb000000000000 0 0 0 0\n").unwrap();
                fs::write(d.join("capabilities/ff"), "10000 0\n").unwrap();
                fs::write(dev.join("input").join(node), b"").unwrap();
            }
            let hw_found = crate::hid_watch::find_evdev_gamepad(&sys, &dev).unwrap();
            assert_eq!(hw_found.file_name().unwrap().to_str(), Some(exp_win), "comp {idx} hw winner");
            assert_eq!(
                crate::hid_watch::detect_evdev_controller_kind(&sys, &dev.join("input").join(exp_win)),
                "handheld_pc",
                "comp {idx} winner kind"
            );
            assert_eq!(
                crate::hid_watch::detect_evdev_controller_kind(&sys, &dev.join("input").join(exp_other)),
                "generic",
                "comp {idx} non-winner kind"
            );
            let pads = discover_gamepads(&sys, &dev);
            assert_eq!(pads.len(), exp_pad_count, "comp {idx} pad count");
            assert_eq!(pads[0].id, format!("evdev:{exp_win}"), "comp {idx} gp winner id");
            assert_eq!(pads[0].kind, "handheld_pc", "comp {idx} gp winner kind");
            assert!(pads[0].capabilities.sticks, "comp {idx} winner must retain sticks");
            let _ = fs::remove_dir_all(&root);
        }

        // Counterexample B: Separate fixed candidates where one only has BTN_NORTH+BTN_WEST (or left_pad_controls) and the other has full face buttons
        let nw_mask = cap_words_for_bits(&[BTN_NORTH, BTN_WEST, BTN_MODE]);
        let lpc_mask = cap_words_for_bits(&[BTN_DPAD_UP, BTN_DPAD_DOWN, BTN_DPAD_LEFT, BTN_DPAD_RIGHT, BTN_TL, BTN_MODE]);
        let full_mask = "7fdb000000000000 0 0 0 0".to_string();
        for (idx, (m3, m6)) in [
            (nw_mask.clone(), full_mask.clone()),
            (full_mask.clone(), nw_mask),
            (lpc_mask, full_mask),
        ].into_iter().enumerate() {
            let root = std::env::temp_dir().join(format!("pt_c5_04_face_{idx}_{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            let sys = root.join("sys");
            let dev = root.join("dev");
            fs::create_dir_all(sys.join("class/dmi/id")).unwrap();
            fs::write(sys.join("class/dmi/id/product_name"), "ROG Xbox Ally X RC73XA_RC73XA\n").unwrap();
            for (node, phys, km) in [
                ("event3", "usb-0000:c4:00.3-3/input0", m3),
                ("event6", "usb-0000:c4:00.3-4/input0", m6),
            ] {
                let d = sys.join("class/input").join(node).join("device");
                fs::create_dir_all(d.join("id")).unwrap();
                fs::create_dir_all(d.join("capabilities")).unwrap();
                fs::create_dir_all(dev.join("input")).unwrap();
                fs::write(d.join("name"), "ASUS ROG Ally X Gamepad\n").unwrap();
                fs::write(d.join("id/vendor"), "0b05\n").unwrap();
                fs::write(d.join("id/product"), "1b4c\n").unwrap();
                fs::write(d.join("id/bustype"), "0003\n").unwrap();
                fs::write(d.join("phys"), format!("{phys}\n")).unwrap();
                fs::write(d.join("removable"), "fixed\n").unwrap();
                fs::write(d.join("capabilities/ev"), "20000b\n").unwrap();
                fs::write(d.join("capabilities/abs"), "3003f\n").unwrap();
                fs::write(d.join("capabilities/key"), format!("{km}\n")).unwrap();
                fs::write(d.join("capabilities/ff"), "10000 0\n").unwrap();
                fs::write(dev.join("input").join(node), b"").unwrap();
            }
            let pads = discover_gamepads(&sys, &dev);
            assert_eq!(pads.len(), 2, "face {idx}");
            assert_eq!(pads[0].id, "evdev:event3", "face {idx} gp slot 0");
            assert_eq!(pads[0].kind, "handheld_pc");
            assert_eq!(pads[1].id, "evdev:event6", "face {idx} gp slot 1");
            assert_eq!(pads[1].kind, "generic");

            let hw_found = crate::hid_watch::find_evdev_gamepad(&sys, &dev).unwrap();
            assert_eq!(hw_found.file_name().unwrap().to_str(), Some("event3"), "face {idx} hw winner");
            assert_eq!(
                crate::hid_watch::detect_evdev_controller_kind(&sys, &dev.join("input/event3")),
                "handheld_pc",
                "face {idx} event3 must be unique handheld_pc"
            );
            assert_eq!(
                crate::hid_watch::detect_evdev_controller_kind(&sys, &dev.join("input/event6")),
                "generic",
                "face {idx} event6 must NOT also be handheld_pc"
            );
            let _ = fs::remove_dir_all(&root);
        }

        // Counterexample C (audit R6): Non-builtin composite controller with same VID/PID, same name,
        // same USB phys prefix (/input0 & /input1), where one Main node has only right stick (RX/RY, 0x30018)
        // and the other Main node has only left stick (X/Y, 0x30003). Both services must select the exact
        // same Main event node across both right-first and left-first permutations.
        for (label, abs3, abs6, exp_win, exp_has_left, exp_has_right) in [
            ("pair-right-first", "30018", "30003", "event6", true, false),
            ("pair-left-first", "30003", "30018", "event3", true, false),
            ("pair-both-right-only", "30018", "30018", "event3", false, true),
        ] {
            let root = std::env::temp_dir().join(format!("pt_c5_04_nonbuiltin_{label}_{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            let sys = root.join("sys");
            let dev = root.join("dev");
            for (node, phys, abs_m) in [
                ("event3", "usb-0000:00:14.0-2/input0", abs3),
                ("event6", "usb-0000:00:14.0-2/input1", abs6),
            ] {
                let d = sys.join("class/input").join(node).join("device");
                fs::create_dir_all(d.join("id")).unwrap();
                fs::create_dir_all(d.join("capabilities")).unwrap();
                fs::create_dir_all(dev.join("input")).unwrap();
                fs::write(d.join("name"), "Composite Dual-Half Pad
").unwrap();
                fs::write(d.join("id/vendor"), "2dc8
").unwrap();
                fs::write(d.join("id/product"), "6006
").unwrap();
                fs::write(d.join("id/bustype"), "0003
").unwrap();
                fs::write(d.join("phys"), format!("{phys}
")).unwrap();
                fs::write(d.join("capabilities/ev"), "b
").unwrap();
                fs::write(d.join("capabilities/abs"), format!("{abs_m}
")).unwrap();
                fs::write(d.join("capabilities/key"), "7fdb000000000000 0 0 0 0
").unwrap();
                fs::write(dev.join("input").join(node), b"").unwrap();
            }
            let pads = discover_gamepads(&sys, &dev);
            assert_eq!(pads.len(), 1, "{label} composite group must yield 1 pad");
            assert_eq!(pads[0].id, format!("evdev:{exp_win}"), "{label} GamepadTester winner");
            assert_eq!(pads[0].kind, "generic", "{label} GamepadTester kind");
            assert_eq!(pads[0].capabilities.sticks, exp_has_left || exp_has_right, "{label} sticks");
            assert_eq!(pads[0].capabilities.right_stick, exp_has_right, "{label} right_stick");

            let hw_found = crate::hid_watch::find_evdev_gamepad(&sys, &dev).unwrap();
            assert_eq!(hw_found.file_name().unwrap().to_str(), Some(exp_win), "{label} HidWatch winner must match GamepadTester");
            assert_eq!(
                crate::hid_watch::detect_evdev_controller_kind(&sys, &hw_found),
                "generic",
                "{label} HidWatch kind"
            );
            let _ = fs::remove_dir_all(&root);
        }
    }
}
