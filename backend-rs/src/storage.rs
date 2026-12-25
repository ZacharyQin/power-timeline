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
struct InternCache {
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
fn values_with(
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
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub struct Storage {
    pub directory: PathBuf,
    pub path: PathBuf,
    pub max_bytes: u64,
    pub db: Option<Connection>,
    wal_mode: bool,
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
            lock: None,
        })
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
        fs::create_dir_all(&self.directory)?;
        if self.lock.is_none() {
            self.lock = Some(OwnedLock::acquire(&self.directory.join("timeline.lock"))?);
        }
        let result = (|| {
            if fs::symlink_metadata(&self.path).is_ok_and(|m| m.file_type().is_symlink()) {
                return error("Refusing linked history database");
            }
            self.db = Some(Connection::open(&self.path)?);
            let db = self.connection()?;
            let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
            let columns = query(db, "PRAGMA table_info(samples)", &[])?;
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
    fn commit<T>(
        &mut self,
        mut operation: impl FnMut(&Connection) -> Result<T>,
    ) -> Result<(T, bool)> {
        let db = self.connection()?;
        let mut remove = 0i64;
        let mut count = None;
        loop {
            if remove > 0 {
                if !self.settle_wal_to(0) {
                    return error("database is busy: a reader is holding the WAL");
                }
                db.execute_batch("PRAGMA foreign_keys=OFF;")?;
            }
            let attempt = (|| {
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
            if attempt.is_err() && !db.is_autocommit() {
                let _ = db.execute_batch("ROLLBACK;");
            }
            if remove > 0 {
                db.execute_batch("PRAGMA foreign_keys=ON;")?;
            }
            match attempt {
                Ok(value) => return Ok((value, remove > 0)),
                Err(e) if e.0.starts_with("storage-full:") => {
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
