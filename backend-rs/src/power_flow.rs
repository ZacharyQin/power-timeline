use crate::{
    model::ClockReading,
    telemetry::Telemetry,
    util::{self, Error, Result, error, num, text},
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    path::Path,
    ptr::NonNull,
};

pub const EC_FIELDS: [(&str, usize); 7] = [
    ("firmware", 0xC4C),
    ("vbus_mv", 0x1E8),
    ("ibus_ma", 0x1EA),
    ("battery_mv", 0x387),
    ("battery_ma", 0x383),
    ("pd_voltage", 0xC56),
    ("pd_current", 0xC58),
];
pub fn read_ec_window(window: &[u8]) -> Result<Value> {
    let mut values = BTreeMap::new();
    for (field, offset) in EC_FIELDS {
        let data = window
            .get(offset..offset + 2)
            .ok_or_else(|| Error("ec_window_truncated".into()))?;
        values.insert(field, u16::from_le_bytes([data[0], data[1]]));
    }
    if values["firmware"] != 4352 {
        return error("ec_firmware_mismatch");
    }
    Ok(json!(values))
}
pub struct ECInput {
    window: Option<NonNull<libc::c_void>>,
    pub error: Option<String>,
}
// SAFETY: the read-only mapping is owned by ECInput and all access is through the engine's mutex.
unsafe impl Send for ECInput {}
impl ECInput {
    pub fn new(sys_root: &Path) -> Self {
        let mut value = Self {
            window: None,
            error: None,
        };
        let result = (|| {
            let ec = sys_root.join("devices/pci0000:00/0000:00:14.3/PNP0C09:00/VLV0100:00");
            if fs::read_to_string(sys_root.join("class/dmi/id/board_name"))?.trim() != "Galileo"
                || fs::read_to_string(sys_root.join("class/dmi/id/bios_version"))?.trim()
                    != "F7G0114"
                || util::read_int(ec.join("board_id"))? != 5
                || util::read_int(ec.join("firmware_version"))? != 4352
            {
                value.error = Some("ec_unsupported_device".into());
                return Ok(());
            }
            if unsafe { libc::geteuid() } != 0 {
                value.error = Some("ec_permission_required".into());
                return Ok(());
            }
            let file = OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_CLOEXEC)
                .open("/dev/mem")?;
            // SAFETY: read-only mapping of the exact version-gated EC window; descriptor is owned.
            let pointer = unsafe {
                libc::mmap(
                    std::ptr::null_mut(),
                    0x1000,
                    libc::PROT_READ,
                    libc::MAP_SHARED,
                    file.as_raw_fd(),
                    0xFE700000,
                )
            };
            if pointer == libc::MAP_FAILED {
                return Err(std::io::Error::last_os_error().into());
            }
            value.window = NonNull::new(pointer);
            value.read()?;
            Ok(())
        })();
        let result: Result<()> = result;
        if let Err(e) = result {
            value.error = Some(format!("ec_unavailable: {e}"));
            value.close();
        }
        value
    }
    pub fn read(&self) -> Result<Value> {
        let Some(window) = self.window else {
            return error(
                self.error
                    .clone()
                    .unwrap_or_else(|| "ec_unavailable".into()),
            );
        };
        let base = window.as_ptr().cast::<u8>();
        let mut result = serde_json::Map::new();
        for (field, offset) in EC_FIELDS {
            let word = || {
                // SAFETY: each offset is within the 4096-byte live, read-only mapping. Byte reads allow unaligned EC fields.
                unsafe {
                    u16::from_le_bytes([
                        base.add(offset).read_volatile(),
                        base.add(offset + 1).read_volatile(),
                    ])
                }
            };
            let first = word();
            if first != word() {
                return error("ec_torn_read");
            }
            result.insert(field.into(), json!(first));
        }
        if result["firmware"] != 4352 {
            return error("ec_firmware_mismatch");
        }
        Ok(Value::Object(result))
    }
    pub fn close(&mut self) {
        if let Some(window) = self.window.take() {
            unsafe {
                libc::munmap(window.as_ptr(), 0x1000);
            }
        }
    }
}
impl Drop for ECInput {
    fn drop(&mut self) {
        self.close();
    }
}
pub fn power_flow(sample: &Value, ec: Option<&Value>, ec_error: Option<&str>) -> Value {
    let (supply, state) = (text(&sample["supply"]), text(&sample["battery_state"]));
    let mode = if supply == "external" {
        "external"
    } else if supply == "battery" && state == "Discharging" {
        "battery"
    } else {
        "unknown"
    };
    let watts = num(&sample["battery_w"]);
    let net = match state {
        "Charging" => watts,
        "Discharging" => watts.map(|w| -w),
        "Full" | "Not charging" if watts == Some(0.0) => Some(0.0),
        _ => None,
    };
    let mut errors = serde_json::Map::new();
    if net.is_none() {
        errors.insert(
            "battery_net_w".into(),
            sample["errors"]
                .get("battery_w")
                .cloned()
                .unwrap_or(json!("battery_direction_unknown")),
        );
    }
    let apu = num(&sample["apu_w"]);
    if apu.is_none() {
        errors.insert(
            "apu_w".into(),
            sample["errors"]
                .get("apu_w")
                .cloned()
                .unwrap_or(json!("firmware_invalid_value")),
        );
    }
    let (mut pin, mut vin, mut iin, mut pdv, mut pdi) = (None, None, None, None, None);
    match mode {
        "battery" => pin = num(&sample["system_w"]),
        "external" => match ec {
            None => {
                errors.insert(
                    "input_w".into(),
                    json!(ec_error.unwrap_or("ec_unavailable")),
                );
            }
            Some(ec) => {
                let (v, i) = (num(&ec["vbus_mv"]), num(&ec["ibus_ma"]));
                if v.is_none()
                    || v == Some(0.0)
                    || v == Some(65535.0)
                    || i.is_none()
                    || i == Some(65535.0)
                {
                    errors.insert("input_w".into(), json!("ec_input_invalid"));
                } else {
                    vin = v.map(|v| v / 1000.0);
                    iin = i.map(|i| i / 1000.0);
                    pin = v.zip(i).map(|(v, i)| v * i / 1e6);
                }
                if let Some((v, i)) = num(&ec["pd_voltage"]).zip(num(&ec["pd_current"])) {
                    if v > 0.0 && v < 65535.0 && i > 0.0 && i < 65535.0 {
                        pdv = Some(v * 0.05);
                        pdi = Some(i * 0.01);
                    }
                }
            }
        },
        _ => {
            errors.insert("input_w".into(), json!("external_supply_unavailable"));
        }
    }
    let battery_term = if mode == "external" {
        net.unwrap_or(0.0)
    } else {
        0.0
    };
    let difference = pin.zip(apu).map(|(p, a)| p - a - battery_term);
    if difference.is_none() {
        errors.insert("peripheral_w".into(), json!("flow_components_unavailable"));
    }
    json!({"timestamp":sample["timestamp"],"mode":mode,"battery_state":state,"input_w":pin,"input_v":vin,"input_a":iin,"battery_net_w":net,"battery_v":sample["voltage_v"],"battery_a":sample["current_a"],"apu_w":apu,"apu_source":sample["apu_source"],"peripheral_w":difference,"difference_w":difference,"pd_voltage_v":pdv,"pd_current_a":pdi,"rails":sample.get("rails").cloned().unwrap_or(json!({})),"cores_w":sample.get("cores_w").cloned().unwrap_or(json!([null,null,null,null])),"errors":errors})
}
pub fn read_flow(telemetry: &mut Telemetry, ec: &ECInput, clock: ClockReading) -> (Value, Value) {
    let began = util::clock(libc::CLOCK_MONOTONIC);
    let before = ec.read();
    let sample = telemetry.read(clock);
    let after = ec.read();
    let same = match (&before, &after) {
        (Ok(a), Ok(b)) if a == b => Some(b),
        _ => None,
    };
    let reason = after
        .as_ref()
        .err()
        .or_else(|| before.as_ref().err())
        .map(|e| e.0.as_str())
        .unwrap_or("ec_changed_during_sample");
    let mut flow = power_flow(&sample, same, Some(reason));
    flow["read_span_ms"] = json!((util::clock(libc::CLOCK_MONOTONIC) - began) * 1000.0);
    (sample, flow)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(feature = "fixture")]
    #[test]
    fn native_owned_mapping_reads_words_validates_firmware_and_releases_once() {
        assert_eq!(std::env::current_dir().unwrap(), Path::new("/fixture"));
        let pointer = unsafe {
            libc::mmap(
                std::ptr::null_mut(),
                4096,
                libc::PROT_READ | libc::PROT_WRITE,
                libc::MAP_PRIVATE | libc::MAP_ANONYMOUS,
                -1,
                0,
            )
        };
        assert_ne!(pointer, libc::MAP_FAILED);
        let mut bytes = [0u8; 4096];
        for (field, offset) in EC_FIELDS {
            let value = match field {
                "firmware" => 4352,
                "vbus_mv" => 15000,
                "ibus_ma" => 2000,
                _ => 1000,
            };
            bytes[offset..offset + 2].copy_from_slice(&(value as u16).to_le_bytes());
        }
        unsafe {
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), pointer.cast::<u8>(), 4096);
        }
        let mut input = ECInput {
            window: NonNull::new(pointer),
            error: None,
        };
        assert_eq!(input.read().unwrap()["vbus_mv"], 15000);
        assert_eq!(read_ec_window(&bytes).unwrap()["firmware"], 4352);
        let mut telemetry = Telemetry::new(Path::new("/fixture/no-sensors"));
        let (_, flow) = read_flow(
            &mut telemetry,
            &input,
            ClockReading {
                timestamp: 1.0,
                monotonic: 1.0,
                boottime: 1.0,
            },
        );
        assert!(flow["read_span_ms"].as_f64().unwrap() >= 0.0);
        unsafe {
            pointer.cast::<u8>().add(0xC4C).write_volatile(0);
            pointer.cast::<u8>().add(0xC4D).write_volatile(0);
        }
        assert_eq!(input.read().unwrap_err().0, "ec_firmware_mismatch");
        input.close();
        input.close();
        assert!(input.read().is_err());
    }
    #[test]
    fn external_net_charge_and_signed_residual_are_not_ledger_power() {
        let sample = json!({"timestamp":1,"supply":"external","battery_state":"Charging","battery_w":8,"apu_w":5,"system_w":null,"errors":{}});
        let ec = json!({"vbus_mv":15000,"ibus_ma":2000,"pd_voltage":300,"pd_current":300});
        let flow = power_flow(&sample, Some(&ec), None);
        assert_eq!(flow["input_w"], 30.0);
        assert_eq!(flow["battery_net_w"], 8.0);
        assert_eq!(flow["peripheral_w"], 17.0);
    }
    #[test]
    fn malformed_or_wrong_firmware_ec_is_rejected() {
        assert!(read_ec_window(&[0; 100]).is_err());
        assert_eq!(
            read_ec_window(&[0; 4096]).unwrap_err().0,
            "ec_firmware_mismatch"
        );
    }
}
