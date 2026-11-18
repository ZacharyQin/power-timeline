use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
pub struct ClockReading {
    pub timestamp: f64,
    pub monotonic: f64,
    pub boottime: f64,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Supply {
    Battery,
    External,
    #[default]
    Unknown,
}

pub const TEMPERATURE_FIELDS: [(&str, &str); 4] = [
    ("chip_c", "chip_mc"),
    ("battery_c", "battery_mc"),
    ("wireless_c", "wireless_mc"),
    ("ssd_c", "ssd_mc"),
];
pub type Temperatures = [Option<i64>; TEMPERATURE_FIELDS.len()];

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Sample {
    #[serde(flatten)]
    pub clock: ClockReading,
    #[serde(default)]
    pub segment: i64,
    pub battery_percent: Option<f64>,
    pub battery_w: Option<f64>,
    pub system_w: Option<f64>,
    pub apu_w: Option<f64>,
    pub cpu_w: Option<f64>,
    pub soc_w: Option<f64>,
    pub gpu_w: Option<f64>,
    #[serde(skip)]
    pub temperatures: Temperatures,
    pub supply: Supply,
    pub battery_state: String,
    #[serde(default)]
    pub errors: BTreeMap<String, String>,
    #[serde(default)]
    pub break_reason: Option<String>,
    #[serde(flatten)]
    pub details: BTreeMap<String, Value>,
}

pub fn discontinuity(
    previous: ClockReading,
    current: ClockReading,
    interval: f64,
) -> Option<&'static str> {
    let dt = current.monotonic - previous.monotonic;
    let wall = current.timestamp - previous.timestamp;
    let boot = current.boottime - previous.boottime;
    if dt <= 0.0 || wall <= 0.0 || boot <= 0.0 {
        Some("clock_discontinuity")
    } else if boot - dt > 0.5 {
        Some("suspend")
    } else if (wall - dt).abs() > 2.0 || dt - boot > 0.5 {
        Some("clock_discontinuity")
    } else if dt > 3.0 * interval {
        Some("sampling_gap")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn clock(wall: f64, mono: f64, boot: f64) -> ClockReading {
        ClockReading {
            timestamp: wall,
            monotonic: mono,
            boottime: boot,
        }
    }

    #[test]
    fn continuity_keeps_real_boundaries() {
        let previous = clock(100.0, 10.0, 10.0);
        assert_eq!(discontinuity(previous, clock(101.0, 11.0, 11.0), 1.0), None);
        assert_eq!(discontinuity(previous, clock(103.0, 13.0, 13.0), 1.0), None);
        assert_eq!(
            discontinuity(previous, clock(104.0, 14.0, 14.0), 1.0),
            Some("sampling_gap")
        );
        assert_eq!(
            discontinuity(previous, clock(101.0, 11.0, 12.0), 1.0),
            Some("suspend")
        );
        assert_eq!(
            discontinuity(previous, clock(110.0, 11.0, 11.0), 1.0),
            Some("clock_discontinuity")
        );
        assert_eq!(
            discontinuity(previous, clock(101.0, 10.0, 11.0), 1.0),
            Some("clock_discontinuity")
        );
    }

    #[test]
    fn sample_wire_format_keeps_nulls_and_sensor_details() {
        let value = serde_json::json!({"timestamp":100.0,"monotonic":10.0,"boottime":10.0,
            "battery_percent":75.0,"battery_w":8.0,"system_w":8.0,"apu_w":5.0,
            "cpu_w":null,"soc_w":1.0,"gpu_w":2.0,"supply":"battery",
            "battery_state":"Discharging","errors":{"cpu_w":"firmware_invalid_value"},"voltage_v":8.0});
        let sample: Sample = serde_json::from_value(value).unwrap();
        assert_eq!(sample.supply, Supply::Battery);
        assert_eq!(sample.cpu_w, None);
        let wire = serde_json::to_value(sample).unwrap();
        assert_eq!(wire["voltage_v"], 8.0);
        assert_eq!(wire["cpu_w"], Value::Null);
        assert_eq!(wire["errors"]["cpu_w"], "firmware_invalid_value");
        assert!(wire.get("clock").is_none());
    }
}
