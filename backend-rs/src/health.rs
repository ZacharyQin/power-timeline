use crate::util::{self, Error, Result, error, query};
use rusqlite::{Connection, OpenFlags, params};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS daily_health(day TEXT PRIMARY KEY,observed_at REAL NOT NULL,health_percent REAL NOT NULL,full_capacity REAL NOT NULL,design_capacity REAL NOT NULL,capacity_unit TEXT NOT NULL CHECK(capacity_unit IN ('mAh','Wh')))";
pub fn capacity_ratio(
    charge_full: Option<f64>,
    charge_design: Option<f64>,
    energy_full: Option<f64>,
    energy_design: Option<f64>,
) -> Option<f64> {
    for (full, design) in [(charge_full, charge_design), (energy_full, energy_design)] {
        if let Some((full, design)) = full.zip(design) {
            if full.is_finite() && design.is_finite() && full > 0.0 && design > 0.0 {
                let ratio = full / design * 100.0;
                if ratio.is_finite() && ratio > 0.0 {
                    return Some(ratio);
                }
            }
        }
    }
    None
}
pub fn positive(battery: &Path, name: &str, scale: f64) -> Option<f64> {
    util::read_int(battery.join(name))
        .ok()
        .map(|v| v as f64 / scale)
        .filter(|v| v.is_finite() && *v > 0.0)
}
pub fn read_capacity(battery: Option<&Path>) -> Option<(f64, f64, f64, &'static str)> {
    let battery = battery?;
    let (cf, cd) = (
        positive(battery, "charge_full", 1000.0),
        positive(battery, "charge_full_design", 1000.0),
    );
    let (mut ef, mut ed) = (
        positive(battery, "energy_full", 1e6),
        positive(battery, "energy_full_design", 1e6),
    );
    if let Some(voltage) = positive(battery, "voltage_min_design", 1e6) {
        if ef.is_none() {
            ef = cf.map(|c| c * voltage / 1000.0);
        }
        if ed.is_none() {
            ed = cd.map(|c| c * voltage / 1000.0);
        }
    }
    let ratio = capacity_ratio(cf, cd, ef, ed)?;
    if let Some((full, design)) = cf.zip(cd) {
        Some((ratio, full, design, "mAh"))
    } else {
        Some((ratio, ef?, ed?, "Wh"))
    }
}
fn local_day(timestamp: f64) -> Result<String> {
    if timestamp >= i64::MAX as f64 {
        return error("battery health timestamp outside calendar range");
    }
    let seconds = timestamp.floor() as libc::time_t;
    let mut date = std::mem::MaybeUninit::<libc::tm>::uninit();
    // SAFETY: date is writable; the returned pointer is checked before initialization.
    if unsafe { libc::localtime_r(&seconds, date.as_mut_ptr()) }.is_null() {
        return error("battery health timestamp outside calendar range");
    }
    let date = unsafe { date.assume_init() };
    Ok(format!(
        "{:04}-{:02}-{:02}",
        date.tm_year + 1900,
        date.tm_mon + 1,
        date.tm_mday
    ))
}
pub struct BatteryHealth {
    pub path: PathBuf,
}
impl BatteryHealth {
    pub fn new(directory: &Path) -> Self {
        Self {
            path: directory.join("battery-health.sqlite3"),
        }
    }
    fn check(db: &Connection) -> Result<()> {
        let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if ![0, 1].contains(&version) {
            return error(format!(
                "unsupported battery health schema version: {version}"
            ));
        }
        Ok(())
    }
    pub fn record(&self, battery: Option<&Path>, timestamp: f64) -> Result<bool> {
        if !timestamp.is_finite() || timestamp <= 0.0 {
            return error("battery health timestamp must be positive and finite");
        }
        let Some((ratio, full, design, unit)) = read_capacity(battery) else {
            return Ok(false);
        };
        let day = local_day(timestamp)?;
        fs::create_dir_all(
            self.path
                .parent()
                .ok_or_else(|| Error("missing health directory".into()))?,
        )?;
        let mut db = Connection::open(&self.path)?;
        util::set_busy_timeout(&db, Duration::from_millis(100))?;
        Self::check(&db)?;
        db.execute_batch("PRAGMA synchronous=FULL;")?;
        let tx = db.transaction()?;
        tx.execute_batch(SCHEMA)?;
        tx.execute_batch("PRAGMA user_version=1;")?;
        tx.execute("INSERT INTO daily_health VALUES(?,?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET observed_at=excluded.observed_at,health_percent=excluded.health_percent,full_capacity=excluded.full_capacity,design_capacity=excluded.design_capacity,capacity_unit=excluded.capacity_unit WHERE excluded.observed_at>=daily_health.observed_at",params![day,timestamp,ratio,full,design,unit])?;
        tx.commit()?;
        Ok(true)
    }
    pub fn history(&self) -> Result<Vec<Value>> {
        if !self.path.exists() {
            return Ok(Vec::new());
        }
        let db = Connection::open_with_flags(
            &self.path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        util::set_busy_timeout(&db, Duration::from_millis(100))?;
        Self::check(&db)?;
        query(&db, "SELECT * FROM daily_health ORDER BY day", &[])
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn complete_charge_pair_has_priority_and_health_can_exceed_100() {
        assert_eq!(
            capacity_ratio(Some(5100.0), Some(5000.0), Some(48.0), Some(50.0)),
            Some(102.0)
        );
        assert_eq!(
            capacity_ratio(None, Some(5000.0), Some(48.0), Some(50.0)),
            Some(96.0)
        );
        for value in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            assert_eq!(
                capacity_ratio(Some(value), Some(5000.0), None, Some(50.0)),
                None
            );
        }
    }
}
