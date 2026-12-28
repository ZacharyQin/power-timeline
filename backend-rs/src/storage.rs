use crate::model::{ClockReading, Sample, Supply, TEMPERATURE_FIELDS};
use crate::util::{self, Error, Result, error, num, query, text};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params, types::Value as Sql};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs::{self, File, OpenOptions},
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    },
    path::{Path, PathBuf},
    time::Duration,
};

pub const SCHEMA: &str = include_str!("schema.sql");
pub const NUMERIC: [&str; 7] = [
    "battery_percent",
    "battery_w",
    "system_w",
    "apu_w",
    "cpu_w",
    "soc_w",
    "gpu_w",
];
const SHM_RESERVE: u64 = 32 * 1024;
pub const TIER_WARM_AGE_SECS: f64 = 7.0 * 86400.0;
pub const TIER_ARCHIVE_AGE_SECS: f64 = 30.0 * 86400.0;
pub const TIER_WARM_BUCKET_SECS: i64 = 60;
pub const TIER_ARCHIVE_BUCKET_SECS: i64 = 300;
const COMPACT_BATCH_LIMIT: usize = 4096;
fn wal_limit(max: u64) -> u64 {
    (max / 32).min(4 * 1024 * 1024)
}
const COLUMNS: &str = "timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id,errors_id,break_reason_id,chip_mc,battery_mc,wireless_mc,ssd_mc";
pub const INSERT: &str = "INSERT INTO samples(timestamp,monotonic,boottime,segment,battery_percent,battery_w,system_w,apu_w,cpu_w,soc_w,gpu_w,supply_id,battery_state_id,errors_id,break_reason_id,chip_mc,battery_mc,wireless_mc,ssd_mc) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)";

pub fn intern(db: &Connection, value: Option<&str>) -> Result<Option<i64>> {
    let Some(value) = value else {
        return Ok(None);
    };
    if let Some(id) = db
        .query_row("SELECT id FROM strings WHERE value=?", [value], |r| {
            r.get(0)
        })
        .optional()?
    {
        return Ok(Some(id));
    }
    db.execute("INSERT INTO strings(value) VALUES(?)", [value])?;
    Ok(Some(db.last_insert_rowid()))
}
#[derive(Default)]
pub(crate) struct InternCache {
    strings: HashMap<String, i64>,
    error_sets: HashMap<Vec<(i64, i64)>, i64>,
}
impl InternCache {
    fn intern(&mut self, db: &Connection, value: Option<&str>) -> Result<Option<i64>> {
        let Some(value) = value else {
            return Ok(None);
        };
        if let Some(&id) = self.strings.get(value) {
            return Ok(Some(id));
        }
        let id = intern(db, Some(value))?.unwrap();
        self.strings.insert(value.into(), id);
        Ok(Some(id))
    }
    fn error_set(
        &mut self,
        db: &Connection,
        errors: &BTreeMap<String, String>,
    ) -> Result<Option<i64>> {
        if errors.is_empty() {
            return Ok(None);
        }
        let mut entries = Vec::with_capacity(errors.len());
        for (field, message) in errors {
            entries.push((
                self.intern(db, Some(field))?.unwrap(),
                self.intern(db, Some(message))?.unwrap(),
            ));
        }
        entries.sort_unstable();
        if let Some(&id) = self.error_sets.get(&entries) {
            return Ok(Some(id));
        }
        let id = lookup_or_create_error_set(db, &entries)?;
        self.error_sets.insert(entries, id);
        Ok(Some(id))
    }
}
fn lookup_or_create_error_set(db: &Connection, entries: &[(i64, i64)]) -> Result<i64> {
    let sql = format!(
        "SELECT error_set_id FROM error_set_entries GROUP BY error_set_id HAVING COUNT(*)=? AND SUM({})=? LIMIT 1",
        vec!["(field_id=? AND message_id=?)"; entries.len()].join(" OR ")
    );
    let mut args = vec![entries.len() as i64];
    for (f, m) in entries {
        args.extend([*f, *m]);
    }
    args.push(entries.len() as i64);
    if let Some(id) = db
        .query_row(&sql, rusqlite::params_from_iter(args), |r| r.get(0))
        .optional()?
    {
        return Ok(id);
    }
    db.execute("INSERT INTO error_sets DEFAULT VALUES", [])?;
    let id = db.last_insert_rowid();
    for &(f, m) in entries {
        db.execute("INSERT INTO error_set_entries VALUES(?,?,?)", params![id, f, m])?;
    }
    Ok(id)
}
pub(crate) fn values_with(
    db: &Connection,
    sample: &Sample,
    mut cache: Option<&mut InternCache>,
) -> Result<Vec<Sql>> {
    let errors = if sample.errors.is_empty() {
        None
    } else if let Some(cache) = cache.as_deref_mut() {
        cache.error_set(db, &sample.errors)?
    } else {
        let mut entries = Vec::with_capacity(sample.errors.len());
        for (field, message) in &sample.errors {
            entries.push((
                intern(db, Some(field))?.unwrap(),
                intern(db, Some(message))?.unwrap(),
            ));
        }
        entries.sort_unstable();
        Some(lookup_or_create_error_set(db, &entries)?)
    };
    let mut result: Vec<Sql> = [
        sample.clock.timestamp,
        sample.clock.monotonic,
        sample.clock.boottime,
    ]
    .map(Sql::Real)
    .into();
    result.push(Sql::Integer(sample.segment));
    for value in [
        sample.battery_percent,
        sample.battery_w,
        sample.system_w,
        sample.apu_w,
        sample.cpu_w,
        sample.soc_w,
        sample.gpu_w,
    ] {
        result.push(value.map(Sql::Real).unwrap_or(Sql::Null));
    }
    let supply = match sample.supply {
        Supply::Battery => "battery",
        Supply::External => "external",
        Supply::Unknown => "unknown",
    };
    let intern_str = |cache: &mut Option<&mut InternCache>, val: Option<&str>| -> Result<Option<i64>> {
        match cache.as_deref_mut() {
            Some(c) => c.intern(db, val),
            None => intern(db, val),
        }
    };
    for value in [
        intern_str(&mut cache, Some(supply))?,
        intern_str(&mut cache, Some(&sample.battery_state))?,
        errors,
        intern_str(&mut cache, sample.break_reason.as_deref())?,
    ] {
        result.push(value.map(Sql::Integer).unwrap_or(Sql::Null));
    }
    result.extend(
        sample
            .temperatures
            .into_iter()
            .map(|value| value.map_or(Sql::Null, Sql::Integer)),
    );
    Ok(result)
}
pub fn values(db: &Connection, sample: &Sample) -> Result<Vec<Sql>> {
    values_with(db, sample, None)
}
pub fn session_reasons(db: &Connection, id: &str) -> Result<Vec<String>> {
    Ok(db.prepare("SELECT d.value FROM session_reasons r JOIN strings d ON d.id=r.reason_id WHERE r.session_id=? ORDER BY r.position")?.query_map([id],|r|r.get(0))?.collect::<rusqlite::Result<_>>()?)
}
pub fn set_reasons(db: &Connection, id: &str, reasons: &[String]) -> Result<()> {
    db.execute("DELETE FROM session_reasons WHERE session_id=?", [id])?;
    for (position, reason) in reasons.iter().enumerate() {
        db.execute(
            "INSERT INTO session_reasons VALUES(?,?,?)",
            params![id, position as i64, intern(db, Some(reason))?],
        )?;
    }
    Ok(())
}
pub fn merge_reasons(db: &Connection, id: &str, reasons: &[String]) -> Result<()> {
    let previous = session_reasons(db, id)?;
    let merged: Vec<_> = previous
        .iter()
        .chain(reasons.iter())
        .cloned()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    if merged != previous {
        set_reasons(db, id, &merged)?;
    }
    Ok(())
}
pub struct SampleReader {
    pub strings: BTreeMap<i64, String>,
    errors: BTreeMap<i64, BTreeMap<String, String>>,
}
impl SampleReader {
    pub fn new(db: &Connection) -> Result<Self> {
        let strings: BTreeMap<i64, String> = db
            .prepare("SELECT id,value FROM strings")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut errors: BTreeMap<i64, BTreeMap<String, String>> = BTreeMap::new();
        for row in db
            .prepare("SELECT error_set_id,field_id,message_id FROM error_set_entries")?
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            })?
        {
            let (id, f, m) = row?;
            errors.entry(id).or_default().insert(
                strings
                    .get(&f)
                    .ok_or_else(|| Error("invalid error field reference".into()))?
                    .clone(),
                strings
                    .get(&m)
                    .ok_or_else(|| Error("invalid error message reference".into()))?
                    .clone(),
            );
        }
        Ok(Self { strings, errors })
    }
    pub fn decode(&self, row: &Value) -> Result<Value> {
        let mut value = json!({"timestamp":row["timestamp"],"segment":row["segment"],"break_reason":null,"errors":{}});
        for field in NUMERIC {
            value[field] = row[field].clone();
        }
        for (key, column) in [
            ("supply", "supply_id"),
            ("battery_state", "battery_state_id"),
            ("break_reason", "break_reason_id"),
        ] {
            if let Some(id) = row[column].as_i64() {
                value[key] = json!(
                    self.strings
                        .get(&id)
                        .ok_or_else(|| Error("invalid sample string reference".into()))?
                );
            }
        }
        if let Some(id) = row["errors_id"].as_i64() {
            value["errors"] = json!(
                self.errors
                    .get(&id)
                    .ok_or_else(|| Error("invalid sample error reference".into()))?
            );
        }
        Ok(value)
    }
}

pub struct OwnedLock(File);
impl OwnedLock {
    pub fn acquire(path: &Path) -> Result<Self> {
        let file = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(path)?;
        // SAFETY: the descriptor remains owned by file; flock does not take ownership.
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(Self(file))
    }
}
impl Drop for OwnedLock {
    fn drop(&mut self) {
        unsafe {
            libc::flock(self.0.as_raw_fd(), libc::LOCK_UN);
        }
    }
}
pub struct Staged(PathBuf);
impl Staged {
    pub fn new(parent: &Path, prefix: &str) -> Result<Self> {
        let path = parent.join(format!("{prefix}{}", util::uuid()?));
        fs::create_dir(&path)?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700))?;
        Ok(Self(path))
    }
    pub fn path(&self) -> &Path {
        &self.0
    }
}
impl Drop for Staged {
    fn drop(&mut self) {
        if fs::symlink_metadata(self.0.join("timeline.sqlite3")).is_ok()
            && ["-journal", "-wal", "-shm"]
                .iter()
                .any(|s| fs::symlink_metadata(self.0.join(format!("old{s}"))).is_ok())
        {
            return;
        }
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub struct Storage {
    pub directory: PathBuf,
    pub path: PathBuf,
    pub max_bytes: u64,
    pub db: Option<Connection>,
    wal_mode: bool,
    time_hint: Option<f64>,
    pub last_open_staged_copy_bytes: u64,
    lock: Option<OwnedLock>,
}
impl Storage {
    pub fn new(directory: &Path, max_bytes: u64) -> Result<Self> {
        if max_bytes == 0 {
            return error("max_bytes must be a positive integer");
        }
        Ok(Self {
            directory: directory.into(),
            path: directory.join("timeline.sqlite3"),
            max_bytes,
            db: None,
            wal_mode: false,
            time_hint: None,
            last_open_staged_copy_bytes: 0,
            lock: None,
        })
    }
    pub fn set_time_hint(&mut self, ts: f64) {
        if ts.is_finite() {
            self.time_hint = Some(self.time_hint.map_or(ts, |prev| prev.max(ts)));
        }
    }
    pub fn connection(&self) -> Result<&Connection> {
        self.db
            .as_ref()
            .ok_or_else(|| Error("recorder is not started".into()))
    }
    // Staged files stay DELETE: a -wal sidecar would not follow the rename into place.
    fn configure(db: &Connection, path: &Path, max: u64, live: bool) -> Result<bool> {
        util::set_busy_timeout(db, Duration::from_secs(5))?;
        let page = db.query_row("PRAGMA page_size", [], |r| r.get::<_, u32>(0))? as u64;
        let pages = db.query_row("PRAGMA page_count", [], |r| r.get::<_, u32>(0))? as u64;
        if pages == 0 && max >= 2 * 1024 * 1024 {
            db.execute_batch("PRAGMA auto_vacuum=INCREMENTAL;")?;
        }
        let existing_wal = if live {
            fs::metadata(format!("{}-wal", path.display())).map_or(0, |m| m.len())
        } else {
            0
        };
        // History that already fills the quota (including any unfolded WAL) keeps DELETE.
        let live = live
            && pages
                .saturating_mul(page)
                .saturating_add(existing_wal)
                .saturating_add(SHM_RESERVE)
                .saturating_add(wal_limit(max))
                <= max;
        db.execute_batch(if live {
            "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;"
        } else {
            "PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;"
        })?;
        let budget = if live {
            max.saturating_sub(SHM_RESERVE + wal_limit(max))
        } else {
            max
        };
        if budget / page < 1 {
            return error("storage-full: limit is smaller than one database page");
        }
        db.execute_batch(&format!("PRAGMA max_page_count={};", budget / page))?;
        if live {
            // Closing must not rewrite the database; reopening replays the WAL instead.
            db.set_db_config(
                rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE,
                true,
            )?;
            let wal = wal_limit(max);
            db.execute_batch(&format!(
                "PRAGMA journal_size_limit={wal}; PRAGMA wal_autocheckpoint={};",
                (wal / 2 / page).max(1)
            ))?;
        }
        Ok(live)
    }
    pub fn open(&mut self) -> Result<()> {
        if self.db.is_some() {
            return Ok(());
        }
        self.last_open_staged_copy_bytes = 0;
        fs::create_dir_all(&self.directory)?;
        if self.lock.is_none() {
            self.lock = Some(OwnedLock::acquire(&self.directory.join("timeline.lock"))?);
        }
        let result = (|| {
            if fs::symlink_metadata(&self.path).is_ok_and(|m| m.file_type().is_symlink()) {
                return error("Refusing linked history database");
            }
            let restored_nonempty_wal = self.recover_parked_sidecars_from_stage_dirs()?;
            self.db = Some(Connection::open(&self.path)?);
            let db = self.connection()?;
            let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
            let columns = query(db, "PRAGMA table_info(samples)", &[])?;
            if columns.is_empty() && restored_nonempty_wal {
                return error(
                    "Recovered history WAL did not replay onto live database; refusing blank schema initialization",
                );
            }
            let payload = columns.iter().any(|r| r["name"] == "payload");
            if version == 0 && payload {
                self.migrate()?;
            } else if ![0, 1, 2].contains(&version)
                || (!columns.is_empty() && ![1, 2].contains(&version))
            {
                return error(format!("unsupported history schema version: {version}"));
            }
            self.wal_mode = Self::configure(self.connection()?, &self.path, self.max_bytes, true)?;
            if columns.is_empty() {
                self.connection()?
                    .execute_batch(&format!("{SCHEMA} PRAGMA user_version=2;"))?;
            } else if version == 1
                || (version == 2
                    && TEMPERATURE_FIELDS
                        .iter()
                        .any(|(_, field)| !columns.iter().any(|row| row["name"] == *field)))
            {
                self.write(|db| {
                    if version == 1 {
                        db.execute_batch("ALTER TABLE sessions ADD COLUMN first_sample_id INTEGER REFERENCES samples(id); ALTER TABLE sessions ADD COLUMN last_sample_id INTEGER REFERENCES samples(id);")?;
                        upgrade_bounds(db)?;
                        db.execute_batch("PRAGMA user_version=2;")?;
                    }
                    // Nullable columns keep history readable and writable by older v2 builds.
                    for (_, field) in TEMPERATURE_FIELDS {
                        if !columns.iter().any(|row| row["name"] == field) {
                            db.execute_batch(&format!("ALTER TABLE samples ADD COLUMN {field} INTEGER;"))?;
                        }
                    }
                    Ok(())
                })?;
            }
            self.cleanup_orphan_stage_dirs();
            self.try_compact_and_reclaim_on_open();
            Ok(())
        })();
        if result.is_err() {
            self.close();
        } else {
            self.settle_wal();
        }
        result
    }
    // Folds the WAL back once it passes its threshold, so the next write still fits the quota.
    fn settle_wal_to(&self, limit: u64) -> bool {
        let Some(db) = &self.db else {
            return true;
        };
        let wal = || fs::metadata(format!("{}-wal", self.path.display())).map_or(0, |m| m.len());
        if wal() <= limit {
            return true;
        }
        let timeout = db
            .query_row("PRAGMA busy_timeout", [], |r| r.get::<_, i64>(0))
            .unwrap_or(5000);
        let _ = util::set_busy_timeout(db, Duration::ZERO);
        let _ = db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
        let _ = util::set_busy_timeout(db, Duration::from_millis(timeout.max(0) as u64));
        wal() <= limit
    }
    fn settle_wal(&self) -> bool {
        self.settle_wal_to(wal_limit(self.max_bytes) / 2)
    }
    // Park old sidecars inside the stage directory before swapping: a failed cutover puts any
    // unfolded WAL back, and a stale WAL never sits beside the replacement database.
    fn swap_with_sidecars(
        &self,
        staged_db: &Path,
        stage_dir: &Path,
        #[cfg_attr(not(all(test, feature = "fixture")), allow(unused_variables))]
        checkpoint_name: &str,
    ) -> Result<()> {
        let parked: Vec<_> = ["-journal", "-wal", "-shm"]
            .iter()
            .map(|suffix| {
                (
                    PathBuf::from(format!("{}{suffix}", self.path.display())),
                    stage_dir.join(format!("old{suffix}")),
                )
            })
            .collect();
        let unpark = || {
            for (live, park) in &parked {
                if park.exists() {
                    let _ = fs::rename(park, live);
                }
            }
        };
        let swapped = (|| -> Result<()> {
            for (live, park) in &parked {
                match fs::rename(live, park) {
                    Ok(()) => (),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                    Err(e) => return Err(e.into()),
                }
            }
            #[cfg(all(test, feature = "fixture"))]
            crate::parity_tests::checkpoint(checkpoint_name)?;
            fs::rename(staged_db, &self.path)?;
            Ok(())
        })();
        if let Err(e) = swapped {
            unpark();
            return Err(e);
        }
        Ok(())
    }
    pub fn size(&self) -> u64 {
        ["", "-journal", "-wal", "-shm"]
            .iter()
            .filter_map(|suffix| fs::metadata(format!("{}{suffix}", self.path.display())).ok())
            .map(|m| m.len())
            .sum()
    }
    fn wal_footprint(&self) -> u64 {
        ["", "-wal", "-shm"]
            .iter()
            .filter_map(|suffix| fs::metadata(format!("{}{suffix}", self.path.display())).ok())
            .map(|m| m.len())
            .sum()
    }
    pub fn close(&mut self) {
        self.db.take();
        self.wal_mode = false;
        self.lock.take();
    }
    pub fn snapshot(&self) -> Result<Connection> {
        let source = Connection::open_with_flags(
            &self.path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        util::set_busy_timeout(&source, Duration::from_secs(5))?;
        let mut target = Connection::open_in_memory()?;
        rusqlite::backup::Backup::new(&source, &mut target)?.run_to_completion(
            256,
            Duration::from_millis(1),
            None,
        )?;
        target.execute_batch("PRAGMA query_only=ON;")?;
        Ok(target)
    }
    pub fn write<T>(
        &mut self,
        operation: impl FnMut(&Connection) -> Result<T>,
    ) -> Result<(T, bool)> {
        // A reader that keeps the WAL from folding back pauses writes instead of growing it.
        if !self.settle_wal() {
            return error("database is busy: a reader is holding the WAL");
        }
        let result = self.commit(operation);
        self.settle_wal();
        result
    }
    pub fn compact_online(&mut self) -> Result<usize> {
        if self.wal_mode && !self.settle_wal_to(0) {
            return error("database is busy: a reader is holding the WAL");
        }
        let (window_rows, batch_limit) = if self.wal_mode {
            let limit = (wal_limit(self.max_bytes) / 1024).clamp(64, COMPACT_BATCH_LIMIT as u64) as usize;
            ((limit * 4).max(1024), limit)
        } else {
            (usize::MAX, usize::MAX)
        };
        let hint = self.time_hint;
        let mut min_id = 0_i64;
        let mut total_removed = 0usize;
        loop {
            let (removed, next_min) = {
                let db = self.connection()?;
                compact_tiered_chunk(db, min_id, window_rows, batch_limit, hint)?
            };
            if removed > 0 && self.wal_mode {
                let _ = self.settle_wal_to(0);
            }
            total_removed += removed;
            match next_min {
                Some(next_id) if next_id > min_id => min_id = next_id,
                _ => break,
            }
        }
        if total_removed > 0 {
            {
                let db = self.connection()?;
                cleanup_compacted_dictionaries(db)?;
            }
            if self.wal_mode {
                let _ = self.settle_wal_to(0);
            }
        }
        Ok(total_removed)
    }
    pub fn compact_periodic(&mut self) -> Result<usize> {
        if self.wal_mode && !self.settle_wal_to(0) {
            return Ok(0);
        }
        let removed = self.compact_online()?;
        if removed > 0 {
            let av: i64 = self
                .connection()?
                .query_row("PRAGMA auto_vacuum", [], |r| r.get(0))
                .unwrap_or(0);
            if av == 2 {
                let _ = self
                    .connection()?
                    .execute_batch("PRAGMA incremental_vacuum(256);");
                if self.wal_mode {
                    let _ = self.settle_wal_to(0);
                }
            }
        }
        Ok(removed)
    }
    fn try_compact_and_reclaim_on_open(&mut self) {
        if self.compact_and_reclaim_on_open().is_err() && self.db.is_none() {
            if let Ok(conn) = Connection::open(&self.path) {
                if let Ok(wal) = Self::configure(&conn, &self.path, self.max_bytes, true) {
                    self.wal_mode = wal;
                    self.db = Some(conn);
                }
            }
        }
    }
    fn is_uuid_36(value: &str) -> bool {
        value.len() == 36
            && value.bytes().enumerate().all(|(idx, b)| match idx {
                8 | 13 | 18 | 23 => b == b'-',
                _ => b.is_ascii_hexdigit(),
            })
    }
    pub fn is_stage_dir_name(name: &str) -> bool {
        [".history-compact-", ".history-reset-", ".typed-migration-"]
            .iter()
            .any(|prefix| name.strip_prefix(prefix).is_some_and(Self::is_uuid_36))
    }
    fn is_sweepable_stage_scratch_file(name: &str) -> bool {
        // Note: parked recovery sidecars (old-journal, old-wal, old-shm) are intentionally EXCLUDED
        // from automatic orphan directory sweeping so cleanup_orphan_stage_dirs() can never destroy them.
        matches!(
            name,
            "work.sqlite3"
                | "work.sqlite3-journal"
                | "work.sqlite3-wal"
                | "work.sqlite3-shm"
                | "timeline.sqlite3"
                | "timeline.sqlite3-journal"
                | "timeline.sqlite3-wal"
                | "timeline.sqlite3-shm"
                | "legacy.sqlite3"
                | "legacy.sqlite3-journal"
                | "legacy.sqlite3-wal"
                | "legacy.sqlite3-shm"
        )
    }
    fn inspect_live_db_header(path: &Path) -> Result<(u8, u8)> {
        use std::io::Read;
        let meta = fs::symlink_metadata(path).map_err(|_| {
            Error("Missing live history database required to validate parked sidecars".into())
        })?;
        if !meta.file_type().is_file() {
            return error("Live history database is not a regular file");
        }
        let file_len = meta.len();
        if file_len < 512 {
            return error(
                "Uninitialized or zero-byte live history database; preserving parked recovery sidecars",
            );
        }
        let mut file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(path)?;
        let mut hdr = [0u8; 100];
        file.read_exact(&mut hdr).map_err(|_| {
            Error("Truncated SQLite header in live history database; preserving recovery data".into())
        })?;
        if &hdr[0..16] != b"SQLite format 3\0" {
            return error("Invalid SQLite magic in live history database; preserving recovery data");
        }
        let raw_ps = u16::from_be_bytes([hdr[16], hdr[17]]);
        let page_size = if raw_ps == 1 {
            65_536_u64
        } else {
            u64::from(raw_ps)
        };
        if !(512..=65_536).contains(&page_size) || !page_size.is_power_of_two() {
            return error(
                "Invalid SQLite page size in live history database; preserving recovery data",
            );
        }
        let (write_ver, read_ver) = (hdr[18], hdr[19]);
        if !matches!((write_ver, read_ver), (1, 1) | (2, 2))
            || hdr[21] != 64
            || hdr[22] != 32
            || hdr[23] != 32
        {
            return error(
                "Corrupt SQLite format header in live history database; preserving recovery data",
            );
        }
        if file_len < page_size || file_len % page_size != 0 {
            return error("Truncated live history database pages; preserving recovery data");
        }
        let header_pages = u64::from(u32::from_be_bytes([hdr[28], hdr[29], hdr[30], hdr[31]]));
        if header_pages > 0 && header_pages.saturating_mul(page_size) != file_len {
            return error(
                "Mismatched SQLite page count in live history database; preserving recovery data",
            );
        }
        let user_version = i32::from_be_bytes([hdr[60], hdr[61], hdr[62], hdr[63]]);
        if !(0..=2).contains(&user_version) {
            return error(format!("unsupported history schema version: {user_version}"));
        }
        Ok((write_ver, read_ver))
    }
    fn verify_delete_mode_db_has_samples_table(path: &Path) -> Result<()> {
        let ro = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        let has_samples: Option<i64> = ro
            .query_row(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='samples' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if has_samples.is_none() {
            return error(
                "Live DELETE-mode history database lacks samples table; preserving parked recovery sidecars",
            );
        }
        Ok(())
    }
    fn fits_wal_promotion(live_bytes: u64, page_size: u64, wal_budget: u64) -> bool {
        if page_size == 0 || wal_budget < page_size {
            return false;
        }
        let live_pages = live_bytes / page_size;
        let overhead_pages = (live_pages / (page_size / 5).max(1)).saturating_add(8);
        live_bytes.saturating_add(overhead_pages.saturating_mul(page_size)) <= wal_budget
    }
    fn recover_parked_sidecars_from_stage_dirs(&self) -> Result<bool> {
        let mut stage_dirs = Vec::new();
        for entry in fs::read_dir(&self.directory)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(name_str) = name.to_str() else {
                continue;
            };
            if !Self::is_stage_dir_name(name_str) {
                continue;
            }
            let stage_path = entry.path();
            let meta = fs::symlink_metadata(&stage_path)?;
            if meta.file_type().is_dir() {
                stage_dirs.push(stage_path);
            }
        }
        stage_dirs.sort();

        let mut pending_unpark_dirs = Vec::new();
        let mut retired_stage_dirs = Vec::new();
        for stage_path in &stage_dirs {
            let mut has_any_parked = false;
            let mut parked_journal_len = 0_u64;
            for suffix in ["-journal", "-wal", "-shm"] {
                let parked = stage_path.join(format!("old{suffix}"));
                match fs::symlink_metadata(&parked) {
                    Ok(m) => {
                        if !m.file_type().is_file() {
                            return error(
                                "Invalid non-file parked sidecar in history stage directory",
                            );
                        }
                        has_any_parked = true;
                        if suffix == "-journal" {
                            parked_journal_len = m.len();
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(e.into()),
                }
            }
            if !has_any_parked {
                continue;
            }

            // Fail closed BEFORE any destructive move, schema creation, or stage sweep if live DB is missing,
            // 0-byte, corrupt, truncated, or an uninitialized DELETE-mode database lacking samples.
            let (write_ver, read_ver) = Self::inspect_live_db_header(&self.path)?;
            if (write_ver, read_ver) == (1, 1) && parked_journal_len == 0 {
                Self::verify_delete_mode_db_has_samples_table(&self.path)?;
            }

            let staged_db = stage_path.join("timeline.sqlite3");
            match fs::symlink_metadata(&staged_db) {
                Ok(m) => {
                    if !m.file_type().is_file() {
                        return error("Invalid non-file staged history database entry");
                    }
                    pending_unpark_dirs.push(stage_path.clone());
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    // All staged cutovers (reset, compact, migrate) write a DELETE-mode (1, 1) replacement DB
                    // containing the samples schema. If self.path is (1, 1) with samples and no hot journal,
                    // cutover genuinely completed and old-* are retired. If self.path is WAL-mode (2, 2),
                    // self.path is a WAL base database that still requires its parked old-wal recovery!
                    if (write_ver, read_ver) == (1, 1) && parked_journal_len == 0 {
                        retired_stage_dirs.push(stage_path.clone());
                    } else if (write_ver, read_ver) == (2, 2) && parked_journal_len == 0 {
                        pending_unpark_dirs.push(stage_path.clone());
                    } else {
                        return error(
                            "Ambiguous parked rollback journal without staged database; preserving recovery data",
                        );
                    }
                }
                Err(e) => return Err(e.into()),
            }
        }

        if pending_unpark_dirs.len() > 1 {
            return error(
                "Multiple interrupted history stage directories hold parked sidecars; refusing unsafe recovery",
            );
        }
        if !pending_unpark_dirs.is_empty() && !retired_stage_dirs.is_empty() {
            return error(
                "Conflicting active and retired history stage directories hold parked sidecars; preserving recovery data",
            );
        }

        if pending_unpark_dirs.is_empty() {
            let mut retired_removed = false;
            for stage_path in &retired_stage_dirs {
                for suffix in ["-journal", "-wal", "-shm"] {
                    let parked = stage_path.join(format!("old{suffix}"));
                    match fs::remove_file(&parked) {
                        Ok(()) => retired_removed = true,
                        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                        Err(e) => return Err(e.into()),
                    }
                }
            }
            if retired_removed {
                sync(&self.directory)?;
            }
            return Ok(false);
        }

        let stage_path = &pending_unpark_dirs[0];
        for suffix in ["-journal", "-wal"] {
            let parked = stage_path.join(format!("old{suffix}"));
            let Ok(pmeta) = fs::symlink_metadata(&parked) else {
                continue;
            };
            let live = PathBuf::from(format!("{}{suffix}", self.path.display()));
            match fs::symlink_metadata(&live) {
                Ok(lmeta) => {
                    if !lmeta.file_type().is_file() {
                        return error("Live history sidecar is not a regular file");
                    }
                    if lmeta.len() > 0 && pmeta.len() > 0 {
                        return error(
                            "Conflicting non-empty live and parked history sidecars; preserving recovery data",
                        );
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e.into()),
            }
        }
        let parked_shm = stage_path.join("old-shm");
        let live_shm = PathBuf::from(format!("{}-shm", self.path.display()));
        if fs::symlink_metadata(&parked_shm).is_ok() {
            match fs::symlink_metadata(&live_shm) {
                Ok(lmeta) if !lmeta.file_type().is_file() => {
                    return error("Live history shm sidecar is not a regular file");
                }
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
                _ => {}
            }
        }

        let mut wal_restored_nonempty = false;
        let mut wal_restored_any = false;
        let mut mutated = false;
        for suffix in ["-journal", "-wal"] {
            let parked = stage_path.join(format!("old{suffix}"));
            let Ok(pmeta) = fs::symlink_metadata(&parked) else {
                continue;
            };
            let live = PathBuf::from(format!("{}{suffix}", self.path.display()));
            match fs::symlink_metadata(&live) {
                Ok(lmeta) => {
                    if pmeta.len() > 0 || lmeta.len() == 0 {
                        fs::rename(&parked, &live)?;
                        mutated = true;
                        if suffix == "-wal" {
                            wal_restored_any = true;
                            if pmeta.len() > 0 {
                                wal_restored_nonempty = true;
                            }
                        }
                    } else {
                        fs::remove_file(&parked)?;
                        mutated = true;
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    fs::rename(&parked, &live)?;
                    mutated = true;
                    if suffix == "-wal" {
                        wal_restored_any = true;
                        if pmeta.len() > 0 {
                            wal_restored_nonempty = true;
                        }
                    }
                }
                Err(e) => return Err(e.into()),
            }
        }

        if fs::symlink_metadata(&parked_shm).is_ok() {
            let live_wal = PathBuf::from(format!("{}-wal", self.path.display()));
            let live_wal_nonempty = fs::metadata(&live_wal).is_ok_and(|m| m.len() > 0);
            if wal_restored_any || !live_shm.exists() || !live_wal_nonempty {
                fs::rename(&parked_shm, &live_shm)?;
            } else {
                fs::remove_file(&parked_shm)?;
            }
            mutated = true;
        } else if wal_restored_any && live_shm.exists() {
            fs::remove_file(&live_shm)?;
            mutated = true;
        }

        if mutated {
            sync(&self.directory)?;
        }
        Ok(wal_restored_nonempty)
    }
    fn cleanup_orphan_stage_dirs(&self) {
        let Ok(entries) = fs::read_dir(&self.directory) else {
            return;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name_str) = name.to_str() else {
                continue;
            };
            if !Self::is_stage_dir_name(name_str) {
                continue;
            }
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            // Strictly clean confirmed Storage UUID stage directories only; never touch regular files or symlinks,
            // and NEVER unlink any stage directory that still holds any old-journal / old-wal / old-shm sidecar.
            if !meta.file_type().is_dir() {
                continue;
            }
            if ["-journal", "-wal", "-shm"]
                .iter()
                .any(|s| fs::symlink_metadata(path.join(format!("old{s}"))).is_ok())
            {
                continue;
            }
            let Ok(children) = fs::read_dir(&path) else {
                continue;
            };
            let mut files_to_unlink = Vec::new();
            let mut safe_to_clean = true;
            for child in children {
                let Ok(child) = child else {
                    safe_to_clean = false;
                    break;
                };
                let cname = child.file_name();
                let cpath = child.path();
                let Ok(cmeta) = fs::symlink_metadata(&cpath) else {
                    safe_to_clean = false;
                    break;
                };
                if !cmeta.file_type().is_file()
                    || !cname
                        .to_str()
                        .is_some_and(Self::is_sweepable_stage_scratch_file)
                {
                    safe_to_clean = false;
                    break;
                }
                files_to_unlink.push(cpath);
            }
            if safe_to_clean {
                let mut all_unlinked = true;
                for file in files_to_unlink {
                    if fs::remove_file(&file).is_err() {
                        all_unlinked = false;
                        break;
                    }
                }
                if all_unlinked {
                    let _ = fs::remove_dir(&path);
                }
            }
        }
    }
    fn compact_and_reclaim_on_open(&mut self) -> Result<()> {
        if self.wal_mode && !self.settle_wal_to(0) {
            return Ok(());
        }
        let (page_size, page_count, freelist_count, auto_vacuum) = {
            let db = self.connection()?;
            let ps = db.query_row("PRAGMA page_size", [], |r| r.get::<_, u32>(0))? as u64;
            let pc = db.query_row("PRAGMA page_count", [], |r| r.get::<_, u32>(0))? as u64;
            let fc = db.query_row("PRAGMA freelist_count", [], |r| r.get::<_, u32>(0))? as u64;
            let av = db.query_row("PRAGMA auto_vacuum", [], |r| r.get::<_, i64>(0))?;
            (ps, pc, fc, av)
        };

        // Fast steady-state cold-open path for mature v0.7.0 WAL + auto_vacuum=INCREMENTAL databases:
        // zero dry-run table scan and zero staged copy on startup (<80ms budget even >=34 MiB);
        // runtime periodic compaction and quota-pressure compaction maintain tiering incrementally.
        if self.wal_mode && auto_vacuum == 2 {
            if freelist_count > 0 {
                let _ = self
                    .connection()?
                    .execute_batch("PRAGMA incremental_vacuum(64);");
                let _ = self.settle_wal_to(0);
            }
            return Ok(());
        }

        let (eligible_aged, total_samples) = {
            let db = self.connection()?;
            let elig = count_eligible_aged_samples(db, self.time_hint)?;
            let total: i64 = db
                .query_row("SELECT COUNT(*) FROM samples", [], |r| r.get(0))
                .unwrap_or(0);
            (elig, total)
        };
        let wal_budget = self
            .max_bytes
            .saturating_sub(SHM_RESERVE + wal_limit(self.max_bytes));
        let live_bytes = page_count
            .saturating_sub(freelist_count)
            .saturating_mul(page_size);
        let can_promote_without_compact = !self.wal_mode
            && freelist_count > 0
            && Self::fits_wal_promotion(live_bytes, page_size, wal_budget);

        let shrink_threshold = (self.max_bytes / 8).max(2 * 1024 * 1024);
        let avg_row_bytes = (live_bytes / (total_samples.max(1) as u64)).clamp(112, 512);
        let est_removed_bytes = (eligible_aged.max(0) as u64).saturating_mul(avg_row_bytes);
        let est_removed_pages = est_removed_bytes / page_size.max(1);
        let est_reclaimed_live_bytes = est_removed_pages.saturating_mul(page_size);
        let est_free_after = freelist_count
            .saturating_mul(page_size)
            .saturating_add(est_reclaimed_live_bytes);
        let est_live_after = live_bytes.saturating_sub(est_reclaimed_live_bytes);
        let fits_wal_after = Self::fits_wal_promotion(est_live_after, page_size, wal_budget);
        let can_promote_to_wal =
            !self.wal_mode && eligible_aged > 0 && est_removed_pages > 0 && fits_wal_after;
        let can_upgrade_wal_auto_vacuum =
            self.wal_mode && auto_vacuum != 2 && eligible_aged >= 4 && fits_wal_after;
        let staged_catchup_worthwhile = eligible_aged > 16_384
            && est_free_after >= shrink_threshold
            && (self.wal_mode || can_promote_to_wal);

        if can_upgrade_wal_auto_vacuum
            || can_promote_to_wal
            || can_promote_without_compact
            || staged_catchup_worthwhile
        {
            let swapped = self.compact_and_reclaim_staged(auto_vacuum)?;
            if !swapped && !self.wal_mode {
                if eligible_aged > 0 {
                    // Near-quota DELETE DB whose actual post-compaction live pages still exceed wal_budget:
                    // compact ALL eligible aged rows in-place once so subsequent restarts perform 0 staged copy bytes.
                    let _ = self.compact_online();
                }
                let (ps, pc, fc) = {
                    let db = self.connection()?;
                    let ps = db.query_row("PRAGMA page_size", [], |r| r.get::<_, u32>(0))? as u64;
                    let pc = db.query_row("PRAGMA page_count", [], |r| r.get::<_, u32>(0))? as u64;
                    let fc =
                        db.query_row("PRAGMA freelist_count", [], |r| r.get::<_, u32>(0))? as u64;
                    (ps, pc, fc)
                };
                if fc > 0
                    && Self::fits_wal_promotion(
                        pc.saturating_sub(fc).saturating_mul(ps),
                        ps,
                        wal_budget,
                    )
                {
                    let _ = self.connection()?.execute_batch("VACUUM;");
                }
            }
        }
        Ok(())
    }
    fn compact_and_reclaim_staged(&mut self, source_auto_vacuum: i64) -> Result<bool> {
        if self.wal_mode && !self.settle_wal_to(0) {
            return Ok(false);
        }
        let info = fs::symlink_metadata(&self.path)?;
        let pre_ledger = capture_session_ledger(self.connection()?)?;
        let stage = Staged::new(&self.directory, ".history-compact-")?;
        let work_path = stage.path().join("work.sqlite3");
        let staged_path = stage.path().join("timeline.sqlite3");
        let Some(staged_str) = staged_path.to_str() else {
            return Ok(false);
        };

        let removed = {
            let mut work_db = Connection::open(&work_path)?;
            rusqlite::backup::Backup::new(self.connection()?, &mut work_db)?.run_to_completion(
                4096,
                Duration::ZERO,
                None,
            )?;
            self.last_open_staged_copy_bytes = self
                .last_open_staged_copy_bytes
                .saturating_add(fs::metadata(&work_path).map_or(0, |m| m.len()));
            work_db.execute_batch(
                "PRAGMA synchronous=OFF; PRAGMA journal_mode=MEMORY; PRAGMA temp_store=MEMORY;",
            )?;
            let hint = self.time_hint;
            let (rem, _) = compact_tiered_chunk(&work_db, 0, usize::MAX, usize::MAX, hint)?;
            if rem > 0 {
                cleanup_compacted_dictionaries(&work_db)?;
            }
            let ps = work_db.query_row("PRAGMA page_size", [], |r| r.get::<_, u32>(0))? as u64;
            let pc = work_db.query_row("PRAGMA page_count", [], |r| r.get::<_, u32>(0))? as u64;
            let fc =
                work_db.query_row("PRAGMA freelist_count", [], |r| r.get::<_, u32>(0))? as u64;
            let wal_budget = self
                .max_bytes
                .saturating_sub(SHM_RESERVE + wal_limit(self.max_bytes));
            let live_bytes = pc.saturating_sub(fc).saturating_mul(ps);
            let free_bytes = fc.saturating_mul(ps);
            let promote_to_wal =
                !self.wal_mode && Self::fits_wal_promotion(live_bytes, ps, wal_budget);
            let shrink_worthwhile = rem > 0
                && ((self.wal_mode && source_auto_vacuum != 2)
                    || promote_to_wal
                    || (self.wal_mode && free_bytes >= (self.max_bytes / 8).max(2 * 1024 * 1024)));
            if !promote_to_wal && !shrink_worthwhile {
                return Ok(false);
            }
            work_db.execute_batch("PRAGMA auto_vacuum=INCREMENTAL;")?;
            work_db.execute("VACUUM INTO ?1", [staged_str])?;
            rem
        };
        let _ = removed;
        let _ = fs::remove_file(&work_path);

        #[cfg(test)]
        if take_fail_staged_compact_hook() {
            return error("injected staged compaction verification failure");
        }

        {
            let staged = Connection::open(&staged_path)?;
            if staged.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))? != "ok"
                || staged.prepare("PRAGMA foreign_key_check")?.exists([])?
            {
                return error("compacted history database failed integrity check");
            }
            let post_ledger = capture_session_ledger(&staged)?;
            verify_session_ledger(&pre_ledger, &post_ledger)?;
        }
        let new_len = fs::metadata(&staged_path)?.len();
        let wal_budget = self
            .max_bytes
            .saturating_sub(SHM_RESERVE + wal_limit(self.max_bytes));
        if new_len > self.max_bytes || (!self.wal_mode && new_len > wal_budget) {
            return Ok(false);
        }
        copy_permissions(&staged_path, &info)?;
        sync(&staged_path)?;

        self.db.take();
        let swap_res = self.swap_with_sidecars(&staged_path, stage.path(), "compact_replace");
        if swap_res.is_ok() {
            let _ = sync(&self.directory);
            drop(stage);
        }
        let reopened = Connection::open(&self.path)?;
        let wal = Self::configure(&reopened, &self.path, self.max_bytes, true)?;
        self.wal_mode = wal;
        self.db = Some(reopened);
        swap_res?;
        Ok(true)
    }
    fn commit<T>(
        &mut self,
        mut operation: impl FnMut(&Connection) -> Result<T>,
    ) -> Result<(T, bool)> {
        let mut remove = 0i64;
        let mut count = None;
        let mut tried_compact = false;
        let mut compacted = false;
        loop {
            let attempt = {
                let db = self.connection()?;
                if remove > 0 {
                    if !self.settle_wal_to(0) {
                        return error("database is busy: a reader is holding the WAL");
                    }
                    db.execute_batch("PRAGMA foreign_keys=OFF;")?;
                }
                let res = (|| {
                    db.execute_batch("BEGIN IMMEDIATE;")?;
                    if remove > 0 {
                        prune(db, remove)?;
                    }
                    let result = operation(db)?;
                    if remove > 0 && db.prepare("PRAGMA foreign_key_check")?.exists([])? {
                        return error("rolling history would leave invalid references");
                    }
                    // Only enforce in-transaction WAL footprint in WAL mode; in DELETE mode
                    // the rollback -journal is transient and deleted atomically on COMMIT.
                    if self.wal_mode && self.wal_footprint() > self.max_bytes {
                        return error("storage-full: write would exceed configured storage limit");
                    }
                    db.execute_batch("COMMIT;")?;
                    Ok(result)
                })();
                if res.is_err() && !db.is_autocommit() {
                    let _ = db.execute_batch("ROLLBACK;");
                }
                if remove > 0 {
                    db.execute_batch("PRAGMA foreign_keys=ON;")?;
                }
                res
            };
            match attempt {
                Ok(value) => return Ok((value, remove > 0 || compacted)),
                Err(e) if e.0.starts_with("storage-full:") => {
                    if !tried_compact {
                        tried_compact = true;
                        if self.compact_online()? > 0 {
                            compacted = true;
                            count = None;
                            continue;
                        }
                    }
                    let db = self.connection()?;
                    let count = *count.get_or_insert(db.query_row(
                        "SELECT COUNT(*) FROM samples",
                        [],
                        |r| r.get::<_, i64>(0),
                    )?);
                    if remove >= count - 1 {
                        return error(
                            "storage-full: one write cannot fit while retaining the latest sample",
                        );
                    }
                    remove = (count - 1).min((remove * 2).max((count + 99) / 100));
                }
                Err(e) => return Err(e),
            }
        }
    }
    pub fn reset(&mut self) -> Result<()> {
        self.time_hint = None;
        let stage = Staged::new(&self.directory, ".history-reset-")?;
        let path = stage.path().join("timeline.sqlite3");
        let db = Connection::open(&path)?;
        Self::configure(&db, &path, self.max_bytes, false)?;
        db.execute_batch(&format!("{SCHEMA} PRAGMA user_version=2;"))?;
        if db.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))? != "ok" {
            return error("Empty history database failed integrity check");
        }
        drop(db);
        if let Ok(info) = fs::symlink_metadata(&self.path) {
            copy_permissions(&path, &info)?;
        }
        sync(&path)?;
        self.db.take();
        self.swap_with_sidecars(&path, stage.path(), "reset_replace")?;
        #[cfg(all(test, feature = "fixture"))]
        crate::parity_tests::checkpoint("reset_directory_sync")?;
        sync(&self.directory)?;
        #[cfg(all(test, feature = "fixture"))]
        crate::parity_tests::checkpoint("reset_open")?;
        self.open()
    }
    fn migrate(&mut self) -> Result<()> {
        let source = self.connection()?;
        let info = fs::metadata(&self.path)?;
        let stage = Staged::new(&self.directory, ".typed-migration-")?;
        let path = stage.path().join("timeline.sqlite3");
        let target = Connection::open(&path)?;
        Self::configure(&target, &path, self.max_bytes, false)?;
        target.execute_batch(SCHEMA)?;
        target.execute(
            "ATTACH DATABASE ? AS legacy",
            [self
                .path
                .to_str()
                .ok_or_else(|| Error("invalid history path".into()))?],
        )?;
        target.execute_batch("BEGIN IMMEDIATE; INSERT INTO games SELECT * FROM legacy.games; INSERT INTO sessions(session_id,game_id,started_at,last_seen,ended_at,status,partial_start,battery_start,battery_end) SELECT session_id,game_id,started_at,last_seen,ended_at,status,partial_start,battery_start,battery_end FROM legacy.sessions;")?;
        for row in query(source, "SELECT session_id,reasons FROM sessions", &[])? {
            let reasons: Vec<String> = serde_json::from_str(text(&row["reasons"]))?;
            set_reasons(&target, text(&row["session_id"]), &reasons)?;
        }
        let expected: BTreeSet<_> = [
            "timestamp",
            "segment",
            "supply",
            "battery_state",
            "errors",
            "break_reason",
        ]
        .into_iter()
        .chain(NUMERIC)
        .collect();
        let mut cache = InternCache::default();
        let mut select = source.prepare(
            "SELECT id,timestamp,monotonic,boottime,segment,payload FROM samples ORDER BY id",
        )?;
        let mut insert = target.prepare(&format!(
            "INSERT INTO samples(id,{COLUMNS}) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
        ))?;
        let mut rows = select.query([])?;
        while let Some(row) = rows.next()? {
            let id: i64 = row.get(0)?;
            let timestamp: f64 = row.get(1)?;
            let monotonic: f64 = row.get(2)?;
            let boottime: f64 = row.get(3)?;
            let segment: i64 = row.get(4)?;
            let payload: String = row.get(5)?;
            let mut wire: Value = serde_json::from_str(&payload)?;
            let keys: BTreeSet<_> = wire
                .as_object()
                .ok_or_else(|| Error("invalid legacy sample payload".into()))?
                .keys()
                .map(String::as_str)
                .collect();
            if keys != expected
                || num(&wire["timestamp"]) != Some(timestamp)
                || wire["segment"].as_i64() != Some(segment)
            {
                return error(format!("inconsistent legacy sample {id}"));
            }
            wire["monotonic"] = json!(monotonic);
            wire["boottime"] = json!(boottime);
            let sample: Sample = serde_json::from_value(wire)?;
            let mut args = Vec::with_capacity(20);
            args.push(Sql::Integer(id));
            args.extend(values_with(&target, &sample, Some(&mut cache))?);
            insert.execute(rusqlite::params_from_iter(args))?;
        }
        drop(rows);
        drop(select);
        drop(insert);
        target.execute_batch("INSERT INTO intervals SELECT * FROM legacy.intervals; INSERT INTO session_intervals SELECT * FROM legacy.session_intervals;")?;
        upgrade_bounds(&target)?;
        target.execute_batch("PRAGMA user_version=2; COMMIT;")?;
        for table in [
            "samples",
            "games",
            "sessions",
            "intervals",
            "session_intervals",
        ] {
            let sql = format!("SELECT COUNT(*) FROM {table}");
            if target.query_row(&sql, [], |r| r.get::<_, i64>(0))?
                != source.query_row(&sql, [], |r| r.get::<_, i64>(0))?
            {
                return error(format!("history migration count mismatch: {table}"));
            }
        }
        if target.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))? != "ok"
            || target.prepare("PRAGMA foreign_key_check")?.exists([])?
        {
            return error("history migration integrity check failed");
        }
        drop(target);
        if fs::metadata(&path)?.len() > self.max_bytes {
            return error("storage-full: migrated history exceeds the storage limit");
        }
        let backup = stage.path().join("legacy.sqlite3");
        source.backup(rusqlite::MAIN_DB, &backup, rusqlite::backup::NO_PROGRESS)?;
        for file in [&backup, &path] {
            copy_permissions(file, &info)?;
            sync(file)?;
        }
        fs::rename(
            backup,
            self.directory.join(format!(
                "timeline.pre-typed-{}.sqlite3",
                (util::now() * 1e9) as u128
            )),
        )?;
        sync(&self.directory)?;
        self.db.take();
        self.swap_with_sidecars(&path, stage.path(), "migration_replace")?;
        sync(&self.directory)?;
        drop(stage);
        self.db = Some(Connection::open(&self.path)?);
        Ok(())
    }
}
fn sync(path: &Path) -> Result<()> {
    File::open(path)?.sync_all()?;
    Ok(())
}
fn copy_permissions(path: &Path, info: &fs::Metadata) -> Result<()> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)?;
    #[cfg(all(test, feature = "fixture"))]
    crate::parity_tests::checkpoint("permissions")?;
    file.set_permissions(fs::Permissions::from_mode(info.mode() & 0o777))?;
    #[cfg(all(test, feature = "fixture"))]
    crate::parity_tests::checkpoint("ownership")?;
    // SAFETY: libc calls operate only on the validated, owned staged file descriptor.
    if unsafe { libc::geteuid() } == 0
        && unsafe { libc::fchown(file.as_raw_fd(), info.uid(), info.gid()) } != 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}
fn upgrade_bounds(db: &Connection) -> Result<()> {
    for row in query(
        db,
        "SELECT s.session_id,s.last_seen,MIN(i.previous_id) AS first,MAX(i.sample_id) AS last FROM sessions s LEFT JOIN session_intervals si USING(session_id) LEFT JOIN intervals i ON i.id=si.interval_id GROUP BY s.session_id",
        &[],
    )? {
        let (first, last) = if row["last"].is_null() {
            let id: Option<i64> = db.query_row(
                "SELECT MAX(id) FROM samples WHERE timestamp=?",
                [num(&row["last_seen"])],
                |r| r.get(0),
            )?;
            let id = id.ok_or_else(|| Error("history session has no retained sample".into()))?;
            (id, id)
        } else {
            (
                row["first"].as_i64().unwrap(),
                row["last"].as_i64().unwrap(),
            )
        };
        db.execute(
            "UPDATE sessions SET first_sample_id=?,last_sample_id=? WHERE session_id=?",
            params![first, last, text(&row["session_id"])],
        )?;
    }
    Ok(())
}
fn prune(db: &Connection, count: i64) -> Result<()> {
    let (id, timestamp, battery): (i64, f64, Option<f64>) = db.query_row(
        "SELECT id,timestamp,battery_percent FROM samples ORDER BY id LIMIT 1 OFFSET ?",
        [count],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let bounds = query(
        db,
        "SELECT first_sample_id,last_sample_id,session_id FROM sessions WHERE first_sample_id<?",
        &[Sql::Integer(id)],
    )?;
    db.execute("DELETE FROM session_intervals WHERE interval_id IN (SELECT id FROM intervals WHERE sample_id<=?)",[id])?;
    db.execute("DELETE FROM intervals WHERE sample_id<=?", [id])?;
    for row in bounds {
        let sid = text(&row["session_id"]);
        if row["last_sample_id"].as_i64().unwrap() < id {
            db.execute("DELETE FROM session_reasons WHERE session_id=?", [sid])?;
            db.execute("DELETE FROM sessions WHERE session_id=?", [sid])?;
        } else {
            db.execute("UPDATE sessions SET started_at=?,battery_start=?,partial_start=1,first_sample_id=? WHERE session_id=?",params![timestamp,battery,id,sid])?;
            merge_reasons(db, sid, &["history_trimmed".into()])?;
        }
    }
    db.execute("DELETE FROM samples WHERE id<?", [id])?;
    db.execute_batch("DELETE FROM games WHERE game_id NOT IN (SELECT game_id FROM sessions); DELETE FROM error_set_entries WHERE error_set_id NOT IN (SELECT errors_id FROM samples WHERE errors_id IS NOT NULL); DELETE FROM error_sets WHERE id NOT IN (SELECT errors_id FROM samples WHERE errors_id IS NOT NULL); DELETE FROM strings WHERE id NOT IN (SELECT supply_id FROM samples UNION SELECT battery_state_id FROM samples UNION SELECT break_reason_id FROM samples WHERE break_reason_id IS NOT NULL UNION SELECT field_id FROM error_set_entries UNION SELECT message_id FROM error_set_entries UNION SELECT reason_id FROM session_reasons);")?;
    Ok(())
}

pub fn sample_clock(row: &Value) -> Result<ClockReading> {
    Ok(ClockReading {
        timestamp: num(&row["timestamp"])
            .ok_or_else(|| Error("sample timestamp must be finite".into()))?,
        monotonic: num(&row["monotonic"])
            .ok_or_else(|| Error("sample monotonic must be finite".into()))?,
        boottime: num(&row["boottime"])
            .ok_or_else(|| Error("sample boottime must be finite".into()))?,
    })
}

#[derive(Clone)]
struct CompactSampleRow {
    id: i64,
    timestamp: f64,
    segment: i64,
    supply_id: i64,
    battery_state_id: i64,
    errors_id: Option<i64>,
    break_reason_id: Option<i64>,
    system_w: Option<f64>,
    numeric_mask: u8,
    temp_mask: u8,
}

#[derive(Clone)]
struct CompactSessionAlloc {
    session_id: String,
    system_wh: Option<f64>,
    cpu_wh: Option<f64>,
    gpu_wh: Option<f64>,
}

#[derive(Clone)]
struct CompactIntervalRow {
    id: i64,
    previous_id: i64,
    start: f64,
    end: f64,
    seconds: f64,
    system_start_w: Option<f64>,
    system_end_w: Option<f64>,
    sessions: Vec<CompactSessionAlloc>,
}

impl CompactIntervalRow {
    fn signature(&self) -> (bool, bool, Vec<(&str, bool, bool, bool)>) {
        (
            self.system_start_w.is_some(),
            self.system_end_w.is_some(),
            self.sessions
                .iter()
                .map(|s| {
                    (
                        s.session_id.as_str(),
                        s.system_wh.is_some(),
                        s.cpu_wh.is_some(),
                        s.gpu_wh.is_some(),
                    )
                })
                .collect(),
        )
    }
}

fn tier_bucket_key(ts: f64, warm_cutoff: f64, archive_cutoff: f64) -> (i64, i64) {
    let width = if ts <= archive_cutoff {
        TIER_ARCHIVE_BUCKET_SECS
    } else if ts <= warm_cutoff {
        TIER_WARM_BUCKET_SECS
    } else {
        0
    };
    if width == 0 {
        (0, 0)
    } else {
        (width, (ts / (width as f64)).floor() as i64)
    }
}

pub fn compact_tiered_history(db: &Connection) -> Result<usize> {
    let mut min_id = 0_i64;
    let mut total = 0usize;
    loop {
        let (removed, next_min) = compact_tiered_chunk(
            db,
            min_id,
            COMPACT_BATCH_LIMIT * 4,
            COMPACT_BATCH_LIMIT,
            None,
        )?;
        total += removed;
        match next_min {
            Some(next_id) if next_id > min_id => min_id = next_id,
            _ => break,
        }
    }
    if total > 0 {
        cleanup_compacted_dictionaries(db)?;
    }
    Ok(total)
}

fn cleanup_compacted_dictionaries(db: &Connection) -> Result<()> {
    db.execute_batch("PRAGMA foreign_keys=OFF;")?;
    let res: Result<()> = (|| {
        db.execute_batch(
            "BEGIN IMMEDIATE;
             DELETE FROM error_set_entries WHERE error_set_id NOT IN (SELECT errors_id FROM samples WHERE errors_id IS NOT NULL);
             DELETE FROM error_sets WHERE id NOT IN (SELECT errors_id FROM samples WHERE errors_id IS NOT NULL);
             DELETE FROM strings WHERE id NOT IN (SELECT supply_id FROM samples UNION SELECT battery_state_id FROM samples UNION SELECT break_reason_id FROM samples WHERE break_reason_id IS NOT NULL UNION SELECT field_id FROM error_set_entries UNION SELECT message_id FROM error_set_entries UNION SELECT reason_id FROM session_reasons);",
        )?;
        if db.prepare("PRAGMA foreign_key_check")?.exists([])? {
            return error("tiered history compaction left invalid foreign key references");
        }
        db.execute_batch("COMMIT;")?;
        Ok(())
    })();
    if res.is_err() && !db.is_autocommit() {
        let _ = db.execute_batch("ROLLBACK;");
    }
    db.execute_batch("PRAGMA foreign_keys=ON;")?;
    res
}

fn compact_tiered_chunk(
    db: &Connection,
    min_id: i64,
    window_rows: usize,
    max_remove: usize,
    anchor_hint: Option<f64>,
) -> Result<(usize, Option<i64>)> {
    compact_tiered_chunk_inner(db, min_id, window_rows, max_remove, anchor_hint, false)
}

fn compact_tiered_chunk_inner(
    db: &Connection,
    min_id: i64,
    window_rows: usize,
    max_remove: usize,
    anchor_hint: Option<f64>,
    dry_run: bool,
) -> Result<(usize, Option<i64>)> {
    let Some((anchor_id, db_anchor_ts)): Option<(i64, f64)> = db
        .query_row(
            "SELECT id, timestamp FROM samples ORDER BY id DESC LIMIT 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
    else {
        return Ok((0, None));
    };
    if !db_anchor_ts.is_finite() {
        return Ok((0, None));
    }
    let anchor_ts = anchor_hint
        .filter(|h| h.is_finite())
        .map_or(db_anchor_ts, |h| db_anchor_ts.max(h));
    let warm_cutoff = anchor_ts - TIER_WARM_AGE_SECS;
    let archive_cutoff = anchor_ts - TIER_ARCHIVE_AGE_SECS;
    let hot_start_id: Option<i64> = db.query_row(
        "SELECT MIN(id) FROM samples WHERE timestamp>?1 AND timestamp<=?2",
        params![warm_cutoff, anchor_ts + 3600.0],
        |r| r.get(0),
    )?;
    let upper_id = hot_start_id.unwrap_or(anchor_id);
    if min_id >= upper_id {
        return Ok((0, None));
    }

    let limit_i64 = if window_rows >= i64::MAX as usize {
        i64::MAX
    } else {
        (window_rows as i64).max(8)
    };

    let mut samples = Vec::new();
    {
        let mut stmt = db.prepare(
            "SELECT id,timestamp,segment,supply_id,battery_state_id,errors_id,break_reason_id,system_w,
             (CASE WHEN battery_percent IS NULL THEN 1 ELSE 0 END)
             |(CASE WHEN battery_w IS NULL THEN 2 ELSE 0 END)
             |(CASE WHEN system_w IS NULL THEN 4 ELSE 0 END)
             |(CASE WHEN apu_w IS NULL THEN 8 ELSE 0 END)
             |(CASE WHEN cpu_w IS NULL THEN 16 ELSE 0 END)
             |(CASE WHEN soc_w IS NULL THEN 32 ELSE 0 END)
             |(CASE WHEN gpu_w IS NULL THEN 64 ELSE 0 END),
             (CASE WHEN chip_mc IS NULL THEN 1 ELSE 0 END)
             |(CASE WHEN battery_mc IS NULL THEN 2 ELSE 0 END)
             |(CASE WHEN wireless_mc IS NULL THEN 4 ELSE 0 END)
             |(CASE WHEN ssd_mc IS NULL THEN 8 ELSE 0 END)
             FROM samples WHERE id>=?1 AND id<=?2 ORDER BY id LIMIT ?3",
        )?;
        let mut rows = stmt.query(params![min_id, upper_id, limit_i64])?;
        while let Some(row) = rows.next()? {
            samples.push(CompactSampleRow {
                id: row.get(0)?,
                timestamp: row.get(1)?,
                segment: row.get(2)?,
                supply_id: row.get(3)?,
                battery_state_id: row.get(4)?,
                errors_id: row.get(5)?,
                break_reason_id: row.get(6)?,
                system_w: row.get(7)?,
                numeric_mask: row.get::<_, i64>(8)? as u8,
                temp_mask: row.get::<_, i64>(9)? as u8,
            });
        }
    }
    if samples.len() < 3 {
        return Ok((0, None));
    }

    // Align intermediate window end to an exact bucket boundary (keeping the last sample of the
    // preceding bucket) so chunked WAL compaction is 100% projection-identical to full-table compaction.
    let reached_upper = samples.last().unwrap().id >= upper_id || (samples.len() as i64) < limit_i64;
    if !reached_upper {
        let mut cut_len = None;
        for idx in (2..(samples.len() - 1)).rev() {
            let b_prev = tier_bucket_key(samples[idx].timestamp, warm_cutoff, archive_cutoff);
            let b_next = tier_bucket_key(samples[idx + 1].timestamp, warm_cutoff, archive_cutoff);
            if b_prev != b_next {
                cut_len = Some(idx + 1);
                break;
            }
        }
        if let Some(len) = cut_len {
            samples.truncate(len);
        }
    }

    let n = samples.len();
    let win_first_id = samples[0].id;
    let win_last_id = samples[n - 1].id;
    let default_next = if win_last_id < upper_id && !reached_upper {
        Some(win_last_id)
    } else {
        None
    };

    let mut session_bounds = BTreeSet::new();
    {
        let mut stmt =
            db.prepare("SELECT first_sample_id, last_sample_id FROM sessions")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            if let Some(id) = row.get::<_, Option<i64>>(0)? {
                if id >= win_first_id && id <= win_last_id {
                    session_bounds.insert(id);
                }
            }
            if let Some(id) = row.get::<_, Option<i64>>(1)? {
                if id >= win_first_id && id <= win_last_id {
                    session_bounds.insert(id);
                }
            }
        }
    }

    let mut intervals_by_sample: HashMap<i64, CompactIntervalRow> = HashMap::with_capacity(n);
    let mut sample_by_interval: HashMap<i64, i64> = HashMap::with_capacity(n);
    {
        let mut stmt = db.prepare(
            "SELECT id,previous_id,sample_id,start,end,seconds,system_start_w,system_end_w
             FROM intervals WHERE sample_id>=?1 AND sample_id<=?2 ORDER BY sample_id",
        )?;
        let mut rows = stmt.query(params![win_first_id, win_last_id])?;
        while let Some(row) = rows.next()? {
            let id: i64 = row.get(0)?;
            let sample_id: i64 = row.get(2)?;
            sample_by_interval.insert(id, sample_id);
            intervals_by_sample.insert(
                sample_id,
                CompactIntervalRow {
                    id,
                    previous_id: row.get(1)?,
                    start: row.get(3)?,
                    end: row.get(4)?,
                    seconds: row.get(5)?,
                    system_start_w: row.get(6)?,
                    system_end_w: row.get(7)?,
                    sessions: Vec::new(),
                },
            );
        }
    }
    {
        let mut stmt = db.prepare(
            "SELECT si.interval_id,si.session_id,si.system_wh,si.cpu_wh,si.gpu_wh
             FROM session_intervals si JOIN intervals i ON i.id=si.interval_id
             WHERE i.sample_id>=?1 AND i.sample_id<=?2 ORDER BY si.interval_id,si.session_id",
        )?;
        let mut rows = stmt.query(params![win_first_id, win_last_id])?;
        while let Some(row) = rows.next()? {
            let iv_id: i64 = row.get(0)?;
            if let Some(&sample_id) = sample_by_interval.get(&iv_id) {
                if let Some(iv) = intervals_by_sample.get_mut(&sample_id) {
                    iv.sessions.push(CompactSessionAlloc {
                        session_id: row.get(1)?,
                        system_wh: row.get(2)?,
                        cpu_wh: row.get(3)?,
                        gpu_wh: row.get(4)?,
                    });
                }
            }
        }
    }

    let state_tuple = |s: &CompactSampleRow| {
        (
            s.segment,
            s.supply_id,
            s.battery_state_id,
            s.errors_id,
            s.numeric_mask,
            s.temp_mask,
        )
    };
    let valid_link = |idx: usize| -> bool {
        if idx == 0 {
            return false;
        }
        intervals_by_sample.get(&samples[idx].id).is_some_and(|iv| {
            iv.previous_id == samples[idx - 1].id
                && iv.seconds >= 0.0
                && iv.end >= iv.start
                && (iv.start - samples[idx - 1].timestamp).abs() <= 1e-6
                && (iv.end - samples[idx].timestamp).abs() <= 1e-6
                && iv.system_start_w.is_some() == iv.system_end_w.is_some()
        })
    };

    let mut pinned = vec![false; n];
    pinned[0] = true;
    pinned[n - 1] = true;
    for i in 1..(n - 1) {
        let s = &samples[i];
        let bkt = tier_bucket_key(s.timestamp, warm_cutoff, archive_cutoff);
        let next_bkt = tier_bucket_key(samples[i + 1].timestamp, warm_cutoff, archive_cutoff);
        if s.id >= upper_id
            || bkt.0 == 0
            || (anchor_ts >= 946_684_800.0 && s.timestamp < 946_684_800.0)
            || session_bounds.contains(&s.id)
            || s.break_reason_id.is_some()
            || samples[i + 1].break_reason_id.is_some()
            || !valid_link(i)
            || !valid_link(i + 1)
            || state_tuple(s) != state_tuple(&samples[i - 1])
            || state_tuple(s) != state_tuple(&samples[i + 1])
            || bkt != next_bkt
        {
            pinned[i] = true;
            continue;
        }
        let iv_curr = &intervals_by_sample[&s.id];
        let iv_next = &intervals_by_sample[&samples[i + 1].id];
        if iv_curr.signature() != iv_next.signature() {
            pinned[i] = true;
        }
    }

    let mut base_pins: Vec<usize> = (0..n).filter(|&i| pinned[i]).collect();
    for pair in base_pins.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        if b - a <= 1 {
            continue;
        }
        if samples[a].system_w.is_some() {
            let mut min_w = f64::INFINITY;
            let mut max_w = f64::NEG_INFINITY;
            for &idx in &[a, b] {
                if let Some(w) = samples[idx].system_w {
                    min_w = min_w.min(w);
                    max_w = max_w.max(w);
                }
            }
            let mut min_idx = a;
            let mut max_idx = a;
            for idx in (a + 1)..b {
                if let Some(w) = samples[idx].system_w {
                    if w < min_w {
                        min_w = w;
                        min_idx = idx;
                    }
                    if w > max_w {
                        max_w = w;
                        max_idx = idx;
                    }
                }
            }
            if max_w - min_w >= 0.5 {
                if min_idx > a && min_idx < b {
                    pinned[min_idx] = true;
                }
                if max_idx > a && max_idx < b {
                    pinned[max_idx] = true;
                }
            }
        }
    }

    base_pins = (0..n).filter(|&i| pinned[i]).collect();
    let mut spans = Vec::new();
    let mut planned_removals = 0usize;
    let mut truncated_at_b: Option<usize> = None;
    for pair in base_pins.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        if b > a + 1 {
            let count = b - a - 1;
            if planned_removals > 0 && planned_removals + count > max_remove {
                truncated_at_b = spans.last().map(|&(_, prev_b)| prev_b);
                break;
            }
            spans.push((a, b));
            planned_removals += count;
            if planned_removals >= max_remove {
                truncated_at_b = Some(b);
                break;
            }
        }
    }
    let next_min = match truncated_at_b {
        Some(b_idx) if samples[b_idx].id < upper_id => Some(samples[b_idx].id),
        _ => default_next,
    };
    if spans.is_empty() || dry_run {
        return Ok((planned_removals, next_min));
    }

    db.execute_batch("PRAGMA foreign_keys=OFF;")?;
    let tx_res: Result<()> = (|| {
        db.execute_batch("BEGIN IMMEDIATE;")?;
        {
            let mut update_iv = db.prepare(
                "UPDATE intervals SET previous_id=?1,start=?2,end=?3,seconds=?4,system_start_w=?5,system_end_w=?6 WHERE id=?7",
            )?;
            let mut update_si = db.prepare(
                "UPDATE session_intervals SET system_wh=?1,cpu_wh=?2,gpu_wh=?3 WHERE interval_id=?4 AND session_id=?5",
            )?;
            let mut delete_si =
                db.prepare("DELETE FROM session_intervals WHERE interval_id=?1")?;
            let mut delete_iv = db.prepare("DELETE FROM intervals WHERE id=?1")?;
            let mut delete_s = db.prepare("DELETE FROM samples WHERE id=?1")?;

            for &(a, b) in &spans {
                let iv_b = &intervals_by_sample[&samples[b].id];
                let mut total_seconds = 0.0_f64;
                let mut total_energy_wh = 0.0_f64;
                let has_sys = iv_b.system_start_w.is_some() && iv_b.system_end_w.is_some();
                let mut sess_sums: Vec<(String, Option<f64>, Option<f64>, Option<f64>)> = iv_b
                    .sessions
                    .iter()
                    .map(|s| {
                        (
                            s.session_id.clone(),
                            s.system_wh.map(|_| 0.0),
                            s.cpu_wh.map(|_| 0.0),
                            s.gpu_wh.map(|_| 0.0),
                        )
                    })
                    .collect();

                for j in (a + 1)..=b {
                    let iv_j = &intervals_by_sample[&samples[j].id];
                    total_seconds += iv_j.seconds;
                    if has_sys {
                        let p = iv_j.system_start_w.unwrap_or(0.0);
                        let q = iv_j.system_end_w.unwrap_or(0.0);
                        total_energy_wh += (p + q) * 0.5 * iv_j.seconds / 3600.0;
                    }
                    for (slot, src) in sess_sums.iter_mut().zip(iv_j.sessions.iter()) {
                        if let (Some(acc), Some(v)) = (&mut slot.1, src.system_wh) {
                            *acc += v;
                        }
                        if let (Some(acc), Some(v)) = (&mut slot.2, src.cpu_wh) {
                            *acc += v;
                        }
                        if let (Some(acc), Some(v)) = (&mut slot.3, src.gpu_wh) {
                            *acc += v;
                        }
                    }
                }

                let (new_start_w, new_end_w) = if has_sys {
                    let avg_w = if total_seconds > 0.0 {
                        total_energy_wh * 3600.0 / total_seconds
                    } else {
                        0.0
                    };
                    (Some(avg_w), Some(avg_w))
                } else {
                    (None, None)
                };

                update_iv.execute(params![
                    samples[a].id,
                    samples[a].timestamp,
                    samples[b].timestamp,
                    total_seconds,
                    new_start_w,
                    new_end_w,
                    iv_b.id
                ])?;
                for (sid, sys_wh, cpu_wh, gpu_wh) in &sess_sums {
                    update_si.execute(params![sys_wh, cpu_wh, gpu_wh, iv_b.id, sid])?;
                }
                for j in (a + 1)..b {
                    let iv_j = &intervals_by_sample[&samples[j].id];
                    if !iv_j.sessions.is_empty() {
                        delete_si.execute([iv_j.id])?;
                    }
                    delete_iv.execute([iv_j.id])?;
                    delete_s.execute([samples[j].id])?;
                }
            }
        }
        db.execute_batch("COMMIT;")?;
        Ok(())
    })();
    if tx_res.is_err() && !db.is_autocommit() {
        let _ = db.execute_batch("ROLLBACK;");
    }
    db.execute_batch("PRAGMA foreign_keys=ON;")?;
    tx_res?;
    Ok((planned_removals, next_min))
}

#[cfg(test)]
static FAIL_NEXT_STAGED_COMPACT: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[cfg(test)]
pub fn inject_staged_compact_failure_once() {
    FAIL_NEXT_STAGED_COMPACT.store(true, std::sync::atomic::Ordering::SeqCst);
}

#[cfg(test)]
fn take_fail_staged_compact_hook() -> bool {
    FAIL_NEXT_STAGED_COMPACT.swap(false, std::sync::atomic::Ordering::SeqCst)
}

#[derive(Clone, Debug)]
struct SessionLedgerRow {
    session_id: String,
    meta: (String, String, i64, bool, bool, bool),
    started_at: f64,
    last_seen: f64,
    ended_at: Option<f64>,
    battery_start: Option<f64>,
    battery_end: Option<f64>,
    sum_seconds: f64,
    sum_sys_wh: f64,
    sum_cpu_wh: f64,
    sum_gpu_wh: f64,
}

fn opt_close(a: Option<f64>, b: Option<f64>, tol: f64) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => (x - y).abs() <= tol,
        _ => false,
    }
}

fn capture_session_ledger(db: &Connection) -> Result<Vec<SessionLedgerRow>> {
    let mut stmt = db.prepare(
        "SELECT s.session_id, s.game_id, s.started_at, s.last_seen, s.ended_at, s.status,
                s.partial_start, s.battery_start, s.battery_end,
                COALESCE(SUM(i.seconds), 0.0),
                COUNT(si.system_wh), COALESCE(SUM(si.system_wh), 0.0),
                COUNT(si.cpu_wh), COALESCE(SUM(si.cpu_wh), 0.0),
                COUNT(si.gpu_wh), COALESCE(SUM(si.gpu_wh), 0.0)
         FROM sessions s
         LEFT JOIN session_intervals si USING(session_id)
         LEFT JOIN intervals i ON i.id = si.interval_id
         GROUP BY s.session_id
         ORDER BY s.session_id",
    )?;
    let rows = stmt
        .query_map([], |r| {
            let session_id: String = r.get(0)?;
            let meta = (
                r.get::<_, String>(1)?,
                r.get::<_, String>(5)?,
                r.get::<_, i64>(6)?,
                r.get::<_, i64>(10)? > 0,
                r.get::<_, i64>(12)? > 0,
                r.get::<_, i64>(14)? > 0,
            );
            Ok(SessionLedgerRow {
                session_id,
                meta,
                started_at: r.get(2)?,
                last_seen: r.get(3)?,
                ended_at: r.get(4)?,
                battery_start: r.get(7)?,
                battery_end: r.get(8)?,
                sum_seconds: r.get(9)?,
                sum_sys_wh: r.get(11)?,
                sum_cpu_wh: r.get(13)?,
                sum_gpu_wh: r.get(15)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn verify_session_ledger(before: &[SessionLedgerRow], after: &[SessionLedgerRow]) -> Result<()> {
    if before.len() != after.len() {
        return error("staged compaction changed session count");
    }
    for (b, a) in before.iter().zip(after.iter()) {
        let same = (b.session_id == a.session_id)
            & (b.meta == a.meta)
            & ((b.started_at - a.started_at).abs() <= 1e-9)
            & ((b.last_seen - a.last_seen).abs() <= 1e-9)
            & opt_close(b.ended_at, a.ended_at, 1e-9)
            & opt_close(b.battery_start, a.battery_start, 1e-9)
            & opt_close(b.battery_end, a.battery_end, 1e-9)
            & ((b.sum_seconds - a.sum_seconds).abs() <= 1e-5 * b.sum_seconds.abs().max(1.0))
            & ((b.sum_sys_wh - a.sum_sys_wh).abs() <= 1e-6 * b.sum_sys_wh.abs().max(1.0))
            & ((b.sum_cpu_wh - a.sum_cpu_wh).abs() <= 1e-6 * b.sum_cpu_wh.abs().max(1.0))
            & ((b.sum_gpu_wh - a.sum_gpu_wh).abs() <= 1e-6 * b.sum_gpu_wh.abs().max(1.0));
        if !same {
            return error(format!(
                "staged compaction session ledger mismatch on {}",
                b.session_id
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
pub fn assert_ledger_reconciliation_guards(db: &Connection) {
    let base = capture_session_ledger(db).unwrap();
    assert!(!base.is_empty());
    verify_session_ledger(&base, &base).unwrap();
    assert!(verify_session_ledger(&base, &[]).is_err());
    let mut energy_drift = base.clone();
    energy_drift[0].sum_sys_wh += 0.25;
    assert!(verify_session_ledger(&base, &energy_drift).is_err());
    let mut opt_drift = base.clone();
    opt_drift[0].ended_at = if opt_drift[0].ended_at.is_some() {
        None
    } else {
        Some(1.0)
    };
    assert!(verify_session_ledger(&base, &opt_drift).is_err());
    let mut both_none = base.clone();
    both_none[0].ended_at = None;
    let both_none_copy = both_none.clone();
    verify_session_ledger(&both_none, &both_none_copy).unwrap();
}

fn count_eligible_aged_samples(db: &Connection, anchor_hint: Option<f64>) -> Result<i64> {
    let Some((anchor_id, db_anchor_ts)): Option<(i64, f64)> = db
        .query_row(
            "SELECT id, timestamp FROM samples ORDER BY id DESC LIMIT 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
    else {
        return Ok(0);
    };
    if !db_anchor_ts.is_finite() {
        return Ok(0);
    }
    let anchor_ts = anchor_hint
        .filter(|h| h.is_finite())
        .map_or(db_anchor_ts, |h| db_anchor_ts.max(h));
    let warm_cutoff = anchor_ts - TIER_WARM_AGE_SECS;
    let hot_start_id: Option<i64> = db.query_row(
        "SELECT MIN(id) FROM samples WHERE timestamp>?1 AND timestamp<=?2",
        params![warm_cutoff, anchor_ts + 3600.0],
        |r| r.get(0),
    )?;
    let upper_id = hot_start_id.unwrap_or(anchor_id);
    let raw_aged: i64 = db.query_row(
        "SELECT COUNT(*) FROM samples WHERE id<?1 AND timestamp<=?2",
        params![upper_id, warm_cutoff],
        |r| r.get(0),
    )?;
    if raw_aged < 4 {
        return Ok(0);
    }
    let mut min_id = 0_i64;
    let mut removable = 0usize;
    loop {
        let (planned, next_min) = compact_tiered_chunk_inner(
            db,
            min_id,
            COMPACT_BATCH_LIMIT * 4,
            usize::MAX,
            anchor_hint,
            true,
        )?;
        removable = removable.saturating_add(planned);
        match next_min {
            Some(next_id) if next_id > min_id => min_id = next_id,
            _ => break,
        }
    }
    Ok(removable as i64)
}
