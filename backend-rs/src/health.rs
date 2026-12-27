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
#[derive(Clone, Debug)]
struct CachedDailyHealth {
    day: String,
    full: f64,
    design: f64,
    unit: &'static str,
    file_len: u64,
}

impl CachedDailyHealth {
    fn matches(&self, day: &str, full: f64, design: f64, unit: &str, file_len: u64) -> bool {
        self.file_len == file_len
            && self.day == day
            && self.unit == unit
            && (self.full - full).abs() <= 1e-9
            && (self.design - design).abs() <= 1e-9
    }
}

pub struct BatteryHealth {
    pub path: PathBuf,
    last_cached: std::sync::Mutex<Option<CachedDailyHealth>>,
    writes_count: std::sync::atomic::AtomicU64,
}
impl BatteryHealth {
    pub fn new(directory: &Path) -> Self {
        Self {
            path: directory.join("battery-health.sqlite3"),
            last_cached: std::sync::Mutex::new(None),
            writes_count: std::sync::atomic::AtomicU64::new(0),
        }
    }
    pub fn writes_count(&self) -> u64 {
        self.writes_count.load(std::sync::atomic::Ordering::Acquire)
    }
    fn check(db: &Connection) -> Result<i64> {
        let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if ![0, 1].contains(&version) {
            return error(format!(
                "unsupported battery health schema version: {version}"
            ));
        }
        Ok(version)
    }
    pub fn record(&self, battery: Option<&Path>, timestamp: f64) -> Result<bool> {
        if !timestamp.is_finite() || timestamp <= 0.0 {
            return error("battery health timestamp must be positive and finite");
        }
        let Some((ratio, full, design, unit)) = read_capacity(battery) else {
            return Ok(false);
        };
        let day = local_day(timestamp)?;
        if let Ok(meta) = fs::metadata(&self.path)
            && meta.is_file()
            && meta.len() > 0
        {
            let file_len = meta.len();
            if let Ok(guard) = self.last_cached.lock()
                && guard
                    .as_ref()
                    .is_some_and(|c| c.matches(&day, full, design, unit, file_len))
            {
                return Ok(true);
            }
            let ro = Connection::open_with_flags(
                &self.path,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )?;
            util::set_busy_timeout(&ro, Duration::from_millis(100))?;
            let ver = Self::check(&ro)?;
            if ver == 1
                && let Ok(mut stmt) = ro.prepare(
                    "SELECT full_capacity, design_capacity, capacity_unit FROM daily_health WHERE day=?",
                )
                && let Ok((prev_full, prev_design, prev_unit)) = stmt.query_row([&day], |r| {
                    Ok((
                        r.get::<_, f64>(0)?,
                        r.get::<_, f64>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                })
                && prev_unit == unit
                && (prev_full - full).abs() <= 1e-9
                && (prev_design - design).abs() <= 1e-9
            {
                if let Ok(mut guard) = self.last_cached.lock() {
                    *guard = Some(CachedDailyHealth {
                        day,
                        full,
                        design,
                        unit,
                        file_len,
                    });
                }
                return Ok(true);
            }
        }
        fs::create_dir_all(
            self.path
                .parent()
                .ok_or_else(|| Error("missing health directory".into()))?,
        )?;
        let mut db = Connection::open(&self.path)?;
        util::set_busy_timeout(&db, Duration::from_millis(100))?;
        let ver = Self::check(&db)?;
        db.execute_batch("PRAGMA synchronous=FULL;")?;
        let tx = db.transaction()?;
        if ver == 0 {
            tx.execute_batch(SCHEMA)?;
            tx.execute_batch("PRAGMA user_version=1;")?;
        } else {
            let has_table: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='daily_health')",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(false);
            if !has_table {
                tx.execute_batch(SCHEMA)?;
            }
        }
        let changed = tx.execute("INSERT INTO daily_health VALUES(?,?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET observed_at=excluded.observed_at,health_percent=excluded.health_percent,full_capacity=excluded.full_capacity,design_capacity=excluded.design_capacity,capacity_unit=excluded.capacity_unit WHERE excluded.observed_at>=daily_health.observed_at",params![day,timestamp,ratio,full,design,unit])?;
        tx.commit()?;
        self.writes_count
            .fetch_add(1, std::sync::atomic::Ordering::Release);
        if changed > 0
            && let Ok(meta) = fs::metadata(&self.path)
            && let Ok(mut guard) = self.last_cached.lock()
        {
            *guard = Some(CachedDailyHealth {
                day,
                full,
                design,
                unit,
                file_len: meta.len(),
            });
        }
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
        let _ = Self::check(&db)?;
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
    fn local_anchor_time(hour: i32, min: i32, sec: i32) -> f64 {
        let anchor: libc::time_t = 1_798_113_600;
        let mut tm = std::mem::MaybeUninit::<libc::tm>::uninit();
        assert!(!unsafe { libc::localtime_r(&anchor, tm.as_mut_ptr()) }.is_null());
        let mut tm = unsafe { tm.assume_init() };
        tm.tm_hour = hour;
        tm.tm_min = min;
        tm.tm_sec = sec;
        tm.tm_isdst = -1;
        let aligned = unsafe { libc::mktime(&mut tm) };
        assert!(aligned > 0);
        aligned as f64
    }

    #[test]
    fn unchanged_same_day_health_skips_redundant_sqlite_writes() {
        let dir =
            std::env::temp_dir().join(format!("pt-health-dedup-{}", crate::util::uuid().unwrap()));
        let bat = dir.join("BAT0");
        let runtime = dir.join("runtime");
        std::fs::create_dir_all(&bat).unwrap();
        std::fs::write(bat.join("energy_full"), "76630000\n").unwrap();
        std::fs::write(bat.join("energy_full_design"), "80003000\n").unwrap();

        // Align to local 12:00:00 via localtime_r so 240 consecutive minutes (12:00..16:00 local)
        // stay within the exact same local calendar day under every timezone (UTC, UTC+8, UTC-5, etc.).
        let base_ts = local_anchor_time(12, 0, 0);
        assert_eq!(
            local_day(base_ts).unwrap(),
            local_day(base_ts + 240.0 * 60.0).unwrap()
        );

        let h1 = BatteryHealth::new(&runtime);
        assert!(h1.record(Some(&bat), base_ts).unwrap());
        assert_eq!(h1.writes_count(), 1);
        for cycle in 1..=120 {
            assert!(
                h1.record(Some(&bat), base_ts + (cycle as f64) * 60.0)
                    .unwrap()
            );
        }
        assert_eq!(h1.writes_count(), 1);

        let h2 = BatteryHealth::new(&runtime);
        for cycle in 121..=240 {
            assert!(
                h2.record(Some(&bat), base_ts + (cycle as f64) * 60.0)
                    .unwrap()
            );
        }
        assert_eq!(h2.writes_count(), 0);
        assert_eq!(h2.history().unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn local_midnight_rollover_and_same_day_capacity_change_write_exact_deltas() {
        let dir = std::env::temp_dir().join(format!(
            "pt-health-rollover-{}",
            crate::util::uuid().unwrap()
        ));
        let bat = dir.join("BAT0");
        let runtime = dir.join("runtime");
        std::fs::create_dir_all(&bat).unwrap();
        std::fs::write(bat.join("energy_full"), "76630000\n").unwrap();
        std::fs::write(bat.join("energy_full_design"), "80003000\n").unwrap();

        let noon_ts = local_anchor_time(12, 0, 0);
        let pre_midnight_ts = local_anchor_time(23, 59, 30);
        let post_midnight_ts = pre_midnight_ts + 35.0; // 00:00:05 next local day
        let day1 = local_day(noon_ts).unwrap();
        let day2 = local_day(post_midnight_ts).unwrap();
        assert_eq!(day1, local_day(pre_midnight_ts).unwrap());
        assert_ne!(day1, day2);

        let h = BatteryHealth::new(&runtime);
        assert!(h.record(Some(&bat), noon_ts).unwrap());
        assert_eq!(h.writes_count(), 1);
        assert!(h.record(Some(&bat), pre_midnight_ts).unwrap());
        assert_eq!(h.writes_count(), 1, "23:59:30 same local day must add 0 writes");

        // Crossing local 00:00:00 increments writes_count by exact +1 and creates day 2 row.
        assert!(h.record(Some(&bat), post_midnight_ts).unwrap());
        assert_eq!(h.writes_count(), 2, "crossing local midnight must write exact +1");
        assert!(h.record(Some(&bat), post_midnight_ts + 60.0).unwrap());
        assert_eq!(h.writes_count(), 2);
        assert_eq!(h.history().unwrap().len(), 2);

        // Genuine same-day capacity change updates the existing day 2 row (+1 write, row count unchanged)
        // and updates cache so subsequent unchanged readings skip writes even across restart.
        std::fs::write(bat.join("energy_full"), "75800000\n").unwrap();
        assert!(h.record(Some(&bat), post_midnight_ts + 300.0).unwrap());
        assert_eq!(h.writes_count(), 3, "same-day capacity change must write exact +1");
        assert!(h.record(Some(&bat), post_midnight_ts + 360.0).unwrap());
        assert_eq!(h.writes_count(), 3);

        let reopened = BatteryHealth::new(&runtime);
        assert!(reopened.record(Some(&bat), post_midnight_ts + 420.0).unwrap());
        assert_eq!(reopened.writes_count(), 0);
        let rows = reopened.history().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1]["day"], serde_json::json!(day2));
        assert!((rows[1]["full_capacity"].as_f64().unwrap() - 75.8).abs() < 1e-9);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn multi_timezone_sandbox_sweep_preserves_same_day_zero_writes_and_midnight_rollover() {
        unsafe extern "C" {
            fn tzset();
        }
        struct TzGuard(Option<std::ffi::OsString>);
        impl Drop for TzGuard {
            fn drop(&mut self) {
                unsafe {
                    match &self.0 {
                        Some(prev) => std::env::set_var("TZ", prev),
                        None => std::env::remove_var("TZ"),
                    }
                    tzset();
                }
            }
        }
        let _guard = TzGuard(std::env::var_os("TZ"));
        for tz in ["UTC", "CST-8", "EST5", "UTC-14"] {
            unsafe {
                std::env::set_var("TZ", tz);
                tzset();
            }
            unchanged_same_day_health_skips_redundant_sqlite_writes();
            local_midnight_rollover_and_same_day_capacity_change_write_exact_deltas();
        }
    }
}
