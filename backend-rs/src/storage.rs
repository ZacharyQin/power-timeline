use crate::model::{ClockReading, Sample, Supply, TEMPERATURE_FIELDS};
use crate::util::{self, Error, Result, error, num, query, text};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params, types::Value as Sql};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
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

const APP_ID_TAG_MASK: i32 = 0x6000_0000;
const APP_ID_TAG_INIT: i32 = 0x2000_0000;
const APP_ID_TAG_CUTOVER: i32 = 0x4000_0000;
const SQLITE_JOURNAL_MAGIC: [u8; 8] = [0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7];
const REQUIRED_V2_TABLES: [&str; 9] = [
    "strings",
    "error_sets",
    "error_set_entries",
    "samples",
    "games",
    "sessions",
    "session_reasons",
    "intervals",
    "session_intervals",
];

fn generate_lineage_app_id(tag: i32, avoid: i32) -> Result<i32> {
    let u = util::uuid()?;
    let raw = u32::from_str_radix(&u[0..8], 16).unwrap_or(1);
    let low = ((raw as i32) & 0x1FFF_FFFF).max(1);
    let candidate = tag | low;
    Ok(if candidate == avoid {
        tag | (((low ^ 0x1555_5555) & 0x1FFF_FFFF).max(1))
    } else {
        candidate
    })
}

fn sha256_file_from(path: &Path, offset: u64) -> Result<String> {
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)?;
    if offset > 0 {
        file.seek(SeekFrom::Start(offset))?;
    }
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65_536];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

fn sha256_file(path: &Path) -> Result<String> {
    sha256_file_from(path, 0)
}

fn read_wal_salts(wal_path: &Path) -> Option<[u32; 2]> {
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(wal_path)
        .ok()?;
    let mut hdr = [0u8; 32];
    file.read_exact(&mut hdr).ok()?;
    let magic = u32::from_be_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]);
    if !matches!(magic, 0x377f_0682 | 0x377f_0683) {
        return None;
    }
    Some([
        u32::from_be_bytes([hdr[16], hdr[17], hdr[18], hdr[19]]),
        u32::from_be_bytes([hdr[20], hdr[21], hdr[22], hdr[23]]),
    ])
}

fn sqlite_wal_checksum(bytes: &[u8], initial: (u32, u32), big_endian_words: bool) -> (u32, u32) {
    let decode: fn([u8; 4]) -> u32 = if big_endian_words {
        u32::from_be_bytes
    } else {
        u32::from_le_bytes
    };
    let (mut s1, mut s2) = initial;
    for chunk in bytes.chunks_exact(8) {
        let w1 = decode([chunk[0], chunk[1], chunk[2], chunk[3]]);
        let w2 = decode([chunk[4], chunk[5], chunk[6], chunk[7]]);
        s1 = s1.wrapping_add(w1).wrapping_add(s2);
        s2 = s2.wrapping_add(w2).wrapping_add(s1);
    }
    (s1, s2)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct CutoverManifest {
    stage_name: String,
    pre_exists: bool,
    pre_ino: u64,
    pre_len: u64,
    pre_app_id: i32,
    pre_sha256: Option<String>,
    post_ino: u64,
    post_len: u64,
    post_app_id: i32,
    post_body_sha256: String,
    old_wal_sha256: Option<String>,
    old_journal_sha256: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct LockLedger {
    active_ino: u64,
    active_app_id: i32,
    #[serde(default)]
    active_change_counter: u32,
    origin: String,
    active_wal_salts: Option<[u32; 2]>,
    #[serde(default)]
    observed_wal_sha256s: Vec<String>,
    #[serde(default)]
    retired_wal_sha256s: Vec<String>,
    #[serde(default)]
    retired_journal_sha256s: Vec<String>,
}

fn push_bounded_digest(list: &mut Vec<String>, sha: String) {
    if !list.contains(&sha) {
        list.push(sha);
        if list.len() > 8 {
            list.drain(0..list.len() - 8);
        }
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
    fn read_ledger(&mut self) -> Option<LockLedger> {
        self.0.seek(SeekFrom::Start(0)).ok()?;
        let mut buf = Vec::new();
        (&self.0).take(16_384).read_to_end(&mut buf).ok()?;
        if buf.iter().all(|b| b.is_ascii_whitespace()) {
            return None;
        }
        serde_json::from_slice(&buf).ok()
    }
    fn write_ledger(&mut self, ledger: &LockLedger, sync_disk: bool) -> Result<()> {
        let payload = serde_json::to_vec(ledger)?;
        self.0.set_len(0)?;
        self.0.seek(SeekFrom::Start(0))?;
        self.0.write_all(&payload)?;
        if sync_disk {
            self.0.sync_data()?;
        }
        Ok(())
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
        if ["-journal", "-wal", "-shm"]
            .iter()
            .any(|s| fs::symlink_metadata(self.0.join(format!("old{s}"))).is_ok())
            && (fs::symlink_metadata(self.0.join("timeline.sqlite3")).is_ok()
                || fs::symlink_metadata(self.0.join("cutover.json")).is_ok())
        {
            return;
        }
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct VerifyScratch(PathBuf);
impl VerifyScratch {
    fn new(parent: &Path) -> Result<Self> {
        let path = parent.join(format!(".history-compact-{}", util::uuid()?));
        fs::create_dir(&path)?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700))?;
        Ok(Self(path))
    }
}
impl Drop for VerifyScratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[derive(Clone, Copy, Debug)]
struct LiveDbHeaderInfo {
    ino: u64,
    file_len: u64,
    page_size: u64,
    write_ver: u8,
    read_ver: u8,
    change_counter: u32,
    header_pages: u32,
    version_valid_for: u32,
    app_id: i32,
}

#[derive(Clone, Copy, Debug)]
struct WalInspectInfo {
    salts: [u32; 2],
    committed_frames: usize,
    last_committed_page1_app_id: Option<i32>,
}

#[derive(Clone, Debug)]
struct JournalInspectInfo {
    init_pages: u32,
    first_pages: BTreeMap<u32, Vec<u8>>,
}

#[derive(Clone, Debug)]
enum BaseDbOwnershipState {
    EmptyInitialized {
        strings: BTreeMap<i64, String>,
        games: BTreeMap<String, String>,
        sessions: BTreeMap<String, String>,
    },
    Populated {
        samples: Vec<(i64, Vec<SqlCell>)>,
        strings: BTreeMap<i64, String>,
        games: BTreeMap<String, String>,
        sessions: BTreeMap<String, String>,
    },
}

#[derive(Clone, Debug)]
struct PendingStageRecovery {
    stage_path: PathBuf,
    authenticated_by_manifest: bool,
}

#[derive(Clone, Debug)]
enum UnmanifestedJournalPlan {
    AllowTornOrLineageRollback,
    RequireExactBaseState(BaseDbOwnershipState),
    RequirePartialLeafSpillCoherence {
        base_state: BaseDbOwnershipState,
        spilled_pages: Vec<u32>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum SqlCell {
    Null,
    Int(i64),
    RealBits(u64),
    Text(String),
    Blob(Vec<u8>),
}

impl SqlCell {
    fn from_value_ref(v: rusqlite::types::ValueRef<'_>) -> Self {
        match v {
            rusqlite::types::ValueRef::Null => Self::Null,
            rusqlite::types::ValueRef::Integer(i) => Self::Int(i),
            rusqlite::types::ValueRef::Real(f) => {
                let bits = if f == 0.0 {
                    0.0_f64.to_bits()
                } else {
                    f.to_bits()
                };
                Self::RealBits(bits)
            }
            rusqlite::types::ValueRef::Text(t) => {
                Self::Text(String::from_utf8_lossy(t).into_owned())
            }
            rusqlite::types::ValueRef::Blob(b) => Self::Blob(b.to_vec()),
        }
    }
}

type RawRecordCols = Vec<(u64, Vec<u8>)>;

fn read_sqlite_varint(buf: &[u8], start: usize) -> Option<(u64, usize)> {
    let mut val = 0_u64;
    for idx in 0..9 {
        let b = *buf.get(start + idx)?;
        if idx == 8 {
            val = (val << 8) | u64::from(b);
            return Some((val, start + 9));
        }
        val = (val << 7) | u64::from(b & 0x7f);
        if (b & 0x80) == 0 {
            return Some((val, start + idx + 1));
        }
    }
    None
}

fn sqlite_serial_type_len(st: u64) -> Option<usize> {
    match st {
        0 | 8 | 9 => Some(0),
        1 => Some(1),
        2 => Some(2),
        3 => Some(3),
        4 => Some(4),
        5 => Some(6),
        6 | 7 => Some(8),
        10 | 11 => None,
        n if n >= 12 && n % 2 == 0 => Some(((n - 12) / 2) as usize),
        n if n >= 13 => Some(((n - 13) / 2) as usize),
        _ => None,
    }
}

fn collect_inline_table_leaf_cells(
    page: &[u8],
    btree_off: usize,
    expected_col_count: usize,
    into: &mut BTreeMap<i64, RawRecordCols>,
) -> bool {
    let Some(&ptype) = page.get(btree_off) else {
        return false;
    };
    if ptype != 0x0d {
        return matches!(ptype, 0x05 | 0x0a | 0x02);
    }
    let (Some(&c0), Some(&c1)) = (page.get(btree_off + 3), page.get(btree_off + 4)) else {
        return false;
    };
    let cell_count = u16::from_be_bytes([c0, c1]) as usize;
    let Some(ptr_end) = btree_off
        .checked_add(8)
        .and_then(|v| v.checked_add(cell_count.checked_mul(2)?))
    else {
        return false;
    };
    if ptr_end > page.len() {
        return false;
    }
    let max_inline_payload = page.len().saturating_sub(35);
    for idx in 0..cell_count {
        let p = btree_off + 8 + idx * 2;
        let cell_off = u16::from_be_bytes([page[p], page[p + 1]]) as usize;
        let Some((payload_len_u64, after_len)) = read_sqlite_varint(page, cell_off) else {
            return false;
        };
        let Some((rowid_u64, rec_start)) = read_sqlite_varint(page, after_len) else {
            return false;
        };
        let Ok(payload_len) = usize::try_from(payload_len_u64) else {
            return false;
        };
        let Some(rec_end) = rec_start.checked_add(payload_len) else {
            return false;
        };
        if payload_len > max_inline_payload || rec_end > page.len() {
            continue;
        }
        let rec = &page[rec_start..rec_end];
        let Some((hdr_len_u64, mut hpos)) = read_sqlite_varint(rec, 0) else {
            return false;
        };
        let Ok(hdr_len) = usize::try_from(hdr_len_u64) else {
            return false;
        };
        if hdr_len > rec.len() || hpos > hdr_len {
            return false;
        }
        let mut serials = Vec::new();
        while hpos < hdr_len {
            let Some((st, next_h)) = read_sqlite_varint(rec, hpos) else {
                return false;
            };
            if next_h > hdr_len {
                return false;
            }
            serials.push(st);
            hpos = next_h;
        }
        let mut bpos = hdr_len;
        let mut cols = Vec::with_capacity(serials.len());
        for st in serials {
            let Some(clen) = sqlite_serial_type_len(st) else {
                return false;
            };
            let Some(next_b) = bpos.checked_add(clen) else {
                return false;
            };
            if next_b > rec.len() {
                return false;
            }
            cols.push((st, rec[bpos..next_b].to_vec()));
            bpos = next_b;
        }
        if bpos != rec.len() {
            return false;
        }
        let matches_samples_arity = if expected_col_count >= 16 {
            (16..=expected_col_count).contains(&cols.len())
        } else {
            cols.len() == expected_col_count
        };
        if matches_samples_arity {
            into.insert(rowid_u64 as i64, cols);
        }
    }
    true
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
    cached_wal_salts: Option<[u32; 2]>,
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
            cached_wal_salts: None,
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
    fn refresh_lock_ledger(
        &mut self,
        default_origin: &str,
        observed_wal_sha: Option<String>,
        sync_disk: bool,
    ) {
        let Ok(meta) = fs::symlink_metadata(&self.path) else {
            return;
        };
        let app_id = self
            .db
            .as_ref()
            .and_then(|db| db.query_row("PRAGMA application_id", [], |r| r.get::<_, i32>(0)).ok())
            .unwrap_or(0);
        let wal_path = PathBuf::from(format!("{}-wal", self.path.display()));
        let salts = read_wal_salts(&wal_path);
        self.cached_wal_salts = salts;
        let Some(lock) = self.lock.as_mut() else {
            return;
        };
        let prev = lock.read_ledger();
        let (origin, mut observed_wals, retired_wals, retired_journals) = match prev {
            Some(p) if p.active_ino == meta.ino() && p.active_app_id == app_id => (
                if p.origin.is_empty() {
                    default_origin.to_string()
                } else {
                    p.origin
                },
                p.observed_wal_sha256s,
                p.retired_wal_sha256s,
                p.retired_journal_sha256s,
            ),
            Some(p) => (
                default_origin.to_string(),
                Vec::new(),
                p.retired_wal_sha256s,
                p.retired_journal_sha256s,
            ),
            None => (default_origin.to_string(), Vec::new(), Vec::new(), Vec::new()),
        };
        if let Some(sha) = observed_wal_sha {
            push_bounded_digest(&mut observed_wals, sha);
        }
        let change_counter =
            Self::inspect_live_db_header(&self.path).map_or(0, |h| h.change_counter);
        let ledger = LockLedger {
            active_ino: meta.ino(),
            active_app_id: app_id,
            active_change_counter: change_counter,
            origin,
            active_wal_salts: salts,
            observed_wal_sha256s: observed_wals,
            retired_wal_sha256s: retired_wals,
            retired_journal_sha256s: retired_journals,
        };
        let _ = lock.write_ledger(&ledger, sync_disk);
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
        let mut created_fresh = false;
        let mut observed_pre_open_wal_sha: Option<String> = None;
        let result = (|| {
            if fs::symlink_metadata(&self.path).is_ok_and(|m| m.file_type().is_symlink()) {
                return error("Refusing linked history database");
            }
            let restored_nonempty_sidecar = self.recover_parked_sidecars_from_stage_dirs()?;
            let live_wal_file = PathBuf::from(format!("{}-wal", self.path.display()));
            let pre_open_live_wal_nonempty =
                fs::metadata(&live_wal_file).is_ok_and(|m| m.len() > 0);
            let pre_open_wal_sha = if pre_open_live_wal_nonempty {
                sha256_file(&live_wal_file).ok()
            } else {
                None
            };
            let pre_open_live_journal_nonempty =
                fs::metadata(format!("{}-journal", self.path.display())).is_ok_and(|m| m.len() > 0);
            let opened = Connection::open(&self.path)?;
            let _ = opened.set_db_config(
                rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE,
                true,
            );
            self.db = Some(opened);
            let db = self.connection()?;
            let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
            let columns = query(db, "PRAGMA table_info(samples)", &[])?;
            if columns.is_empty()
                && (restored_nonempty_sidecar
                    || pre_open_live_wal_nonempty
                    || pre_open_live_journal_nonempty)
            {
                return error(
                    "Recovered history sidecars did not replay onto live database; refusing blank schema initialization",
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
                let app_id = generate_lineage_app_id(APP_ID_TAG_INIT, 0)?;
                self.connection()?.execute_batch(&format!(
                    "{SCHEMA} PRAGMA application_id={app_id}; PRAGMA user_version=2;"
                ))?;
                created_fresh = true;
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
                    if db
                        .query_row("PRAGMA application_id", [], |r| r.get::<_, i32>(0))
                        .unwrap_or(0)
                        == 0
                    {
                        let app_id = generate_lineage_app_id(APP_ID_TAG_INIT, 0)?;
                        db.execute_batch(&format!("PRAGMA application_id={app_id};"))?;
                    }
                    Ok(())
                })?;
            }
            observed_pre_open_wal_sha = pre_open_wal_sha;
            self.cleanup_orphan_stage_dirs();
            self.try_compact_and_reclaim_on_open();
            Ok(())
        })();
        if result.is_err() {
            self.close();
        } else {
            self.settle_wal();
            self.refresh_lock_ledger(
                if created_fresh { "init" } else { "open" },
                observed_pre_open_wal_sha,
                created_fresh,
            );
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
        &mut self,
        staged_db: &Path,
        stage_dir: &Path,
        origin: &str,
        #[cfg_attr(not(all(test, feature = "fixture")), allow(unused_variables))]
        checkpoint_name: &str,
    ) -> Result<()> {
        let stage_name = stage_dir
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| Error("Invalid history stage directory name".into()))?
            .to_string();
        let post_hdr = Self::inspect_live_db_header(staged_db)?;
        let post_body_sha256 = sha256_file_from(staged_db, 100)?;
        let (pre_exists, pre_ino, pre_len, pre_app_id, pre_sha256) =
            if fs::symlink_metadata(&self.path).is_ok_and(|m| m.file_type().is_file()) {
                let hdr = Self::inspect_live_db_header(&self.path).ok();
                let meta = fs::symlink_metadata(&self.path)?;
                (
                    true,
                    meta.ino(),
                    meta.len(),
                    hdr.map_or(0, |h| h.app_id),
                    Some(sha256_file(&self.path)?),
                )
            } else {
                (false, 0, 0, 0, None)
            };
        let live_wal_path = PathBuf::from(format!("{}-wal", self.path.display()));
        let live_journal_path = PathBuf::from(format!("{}-journal", self.path.display()));
        let old_wal_sha256 = if fs::symlink_metadata(&live_wal_path).is_ok_and(|m| m.is_file()) {
            Some(sha256_file(&live_wal_path)?)
        } else {
            None
        };
        let old_wal_nonempty = fs::symlink_metadata(&live_wal_path).is_ok_and(|m| m.len() > 0);
        let old_journal_sha256 =
            if fs::symlink_metadata(&live_journal_path).is_ok_and(|m| m.is_file()) {
                Some(sha256_file(&live_journal_path)?)
            } else {
                None
            };
        let old_journal_nonempty =
            fs::symlink_metadata(&live_journal_path).is_ok_and(|m| m.len() > 0);

        let manifest = CutoverManifest {
            stage_name,
            pre_exists,
            pre_ino,
            pre_len,
            pre_app_id,
            pre_sha256,
            post_ino: post_hdr.ino,
            post_len: post_hdr.file_len,
            post_app_id: post_hdr.app_id,
            post_body_sha256,
            old_wal_sha256: old_wal_sha256.clone(),
            old_journal_sha256: old_journal_sha256.clone(),
        };
        let manifest_path = stage_dir.join("cutover.json");
        let manifest_tmp = stage_dir.join("cutover.json.tmp");
        {
            let mut mf = OpenOptions::new()
                .create(true)
                .truncate(true)
                .write(true)
                .mode(0o600)
                .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
                .open(&manifest_tmp)?;
            mf.write_all(&serde_json::to_vec(&manifest)?)?;
            mf.sync_all()?;
        }
        fs::rename(&manifest_tmp, &manifest_path)?;
        sync(stage_dir)?;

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
            let _ = fs::remove_file(&manifest_path);
            let _ = fs::remove_file(&manifest_tmp);
        };
        #[cfg_attr(not(all(test, feature = "fixture")), allow(unused_mut))]
        let mut unpark_on_err = true;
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
            #[cfg(all(test, feature = "fixture"))]
            if let Err(e) =
                crate::parity_tests::checkpoint(&format!("{checkpoint_name}_after_park"))
            {
                unpark_on_err = false;
                return Err(e);
            }
            fs::rename(staged_db, &self.path)?;
            Ok(())
        })();
        if let Err(e) = swapped {
            if unpark_on_err {
                unpark();
            }
            return Err(e);
        }
        if let Some(lock) = self.lock.as_mut() {
            let mut ledger = lock.read_ledger().unwrap_or_default();
            for prev_wal_sha in std::mem::take(&mut ledger.observed_wal_sha256s) {
                push_bounded_digest(&mut ledger.retired_wal_sha256s, prev_wal_sha);
            }
            ledger.active_ino = post_hdr.ino;
            ledger.active_app_id = post_hdr.app_id;
            ledger.active_change_counter = post_hdr.change_counter;
            ledger.origin = origin.to_string();
            ledger.active_wal_salts = None;
            if let Some(s) = old_wal_sha256.filter(|_| old_wal_nonempty) {
                push_bounded_digest(&mut ledger.retired_wal_sha256s, s);
            }
            if let Some(s) = old_journal_sha256.filter(|_| old_journal_nonempty) {
                push_bounded_digest(&mut ledger.retired_journal_sha256s, s);
            }
            let _ = lock.write_ledger(&ledger, true);
        }
        #[cfg(all(test, feature = "fixture"))]
        crate::parity_tests::checkpoint(&format!("{checkpoint_name}_post_swap"))?;
        for (_, park) in &parked {
            let _ = fs::remove_file(park);
        }
        let _ = fs::remove_file(&manifest_path);
        let _ = fs::remove_file(&manifest_tmp);
        self.cached_wal_salts = None;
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
        self.cached_wal_salts = None;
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
        if result.is_ok() && self.wal_mode {
            let wal_path = PathBuf::from(format!("{}-wal", self.path.display()));
            let salts = read_wal_salts(&wal_path);
            if salts != self.cached_wal_salts {
                self.refresh_lock_ledger("open", None, false);
            }
        }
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
            "cutover.json"
                | "cutover.json.tmp"
                | "work.sqlite3"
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
    fn inspect_live_db_header(path: &Path) -> Result<LiveDbHeaderInfo> {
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
        let mut hdr = [0u8; 108];
        file.read_exact(&mut hdr).map_err(|_| {
            Error("Truncated SQLite header in live history database; preserving recovery data".into())
        })?;
        if &hdr[0..16] != b"SQLite format 3\0" {
            return error("Invalid SQLite magic in live history database; preserving recovery data");
        }
        let raw_ps = u16::from_be_bytes([hdr[16], hdr[17]]);
        let page_size = if raw_ps == 1 { 65_536_u64 } else { u64::from(raw_ps) };
        let valid_ps = (512..=65_536).contains(&page_size) & page_size.is_power_of_two();
        let (write_ver, read_ver) = (hdr[18], hdr[19]);
        let valid_fmt = matches!((write_ver, read_ver), (1, 1) | (2, 2))
            & (&hdr[21..24] == &[64, 32, 32]);
        if !(valid_ps & valid_fmt) {
            return error(
                "Corrupt SQLite format header in live history database; preserving recovery data",
            );
        }
        let header_pages = u64::from(u32::from_be_bytes([hdr[28], hdr[29], hdr[30], hdr[31]]));
        if (file_len < page_size)
            | (file_len % page_size != 0)
            | (file_len < header_pages.saturating_mul(page_size))
        {
            return error("Truncated live history database pages; preserving recovery data");
        }
        let user_version = i32::from_be_bytes([hdr[60], hdr[61], hdr[62], hdr[63]]);
        if !(0..=2).contains(&user_version) {
            return error(format!("unsupported history schema version: {user_version}"));
        }
        let app_id = i32::from_be_bytes([hdr[68], hdr[69], hdr[70], hdr[71]]);
        let btree_type = hdr[100];
        if !matches!(btree_type, 0x0d | 0x05) {
            return error(
                "Corrupt first B-tree page in live history database; preserving recovery data",
            );
        }
        let cell_count = u16::from_be_bytes([hdr[103], hdr[104]]);
        if (btree_type == 0x0d) & (cell_count == 0) & matches!(user_version, 1 | 2) {
            return error(
                "Tableless live history database with initialized user_version; preserving recovery data",
            );
        }
        let change_counter = u32::from_be_bytes([hdr[24], hdr[25], hdr[26], hdr[27]]);
        let version_valid_for = u32::from_be_bytes([hdr[92], hdr[93], hdr[94], hdr[95]]);
        Ok(LiveDbHeaderInfo {
            ino: meta.ino(),
            file_len,
            page_size,
            write_ver,
            read_ver,
            change_counter,
            header_pages: header_pages as u32,
            version_valid_for,
            app_id,
        })
    }
    fn inspect_wal_file(wal_path: &Path, expected_page_size: u64) -> Result<WalInspectInfo> {
        let mut file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(wal_path)?;
        let len = file.metadata()?.len();
        if len < 32 + 24 + expected_page_size {
            return error("Truncated or header-only parked history WAL; preserving recovery data");
        }
        let mut whdr = [0u8; 32];
        file.read_exact(&mut whdr)?;
        let magic = u32::from_be_bytes([whdr[0], whdr[1], whdr[2], whdr[3]]);
        let big_endian = match magic {
            0x377f_0682 => false,
            0x377f_0683 => true,
            _ => return error("Invalid magic in parked history WAL; preserving recovery data"),
        };
        let format_ver = u32::from_be_bytes([whdr[4], whdr[5], whdr[6], whdr[7]]);
        let wal_ps = u64::from(u32::from_be_bytes([whdr[8], whdr[9], whdr[10], whdr[11]]));
        if format_ver != 3_007_000 || wal_ps != expected_page_size {
            return error(
                "Mismatched format or page size in parked history WAL; preserving recovery data",
            );
        }
        let salts = [
            u32::from_be_bytes([whdr[16], whdr[17], whdr[18], whdr[19]]),
            u32::from_be_bytes([whdr[20], whdr[21], whdr[22], whdr[23]]),
        ];
        let expected_hdr_ck = (
            u32::from_be_bytes([whdr[24], whdr[25], whdr[26], whdr[27]]),
            u32::from_be_bytes([whdr[28], whdr[29], whdr[30], whdr[31]]),
        );
        let mut ck = sqlite_wal_checksum(&whdr[0..24], (0, 0), big_endian);
        if ck != expected_hdr_ck {
            return error("Corrupt header checksum in parked history WAL; preserving recovery data");
        }
        let ps = expected_page_size as usize;
        let mut fhdr = [0u8; 24];
        let mut fdata = vec![0u8; ps];
        let mut committed_frames = 0usize;
        let mut total_valid_frames = 0usize;
        let mut pending_page1_app_id: Option<i32> = None;
        let mut last_committed_page1_app_id: Option<i32> = None;
        let mut offset = 32_u64;
        while offset + 24 + expected_page_size <= len {
            file.read_exact(&mut fhdr)?;
            file.read_exact(&mut fdata)?;
            let fs1 = u32::from_be_bytes([fhdr[8], fhdr[9], fhdr[10], fhdr[11]]);
            let fs2 = u32::from_be_bytes([fhdr[12], fhdr[13], fhdr[14], fhdr[15]]);
            if [fs1, fs2] != salts {
                break;
            }
            let next_ck = sqlite_wal_checksum(&fhdr[0..8], ck, big_endian);
            let next_ck = sqlite_wal_checksum(&fdata, next_ck, big_endian);
            let expected_fck = (
                u32::from_be_bytes([fhdr[16], fhdr[17], fhdr[18], fhdr[19]]),
                u32::from_be_bytes([fhdr[20], fhdr[21], fhdr[22], fhdr[23]]),
            );
            if next_ck != expected_fck {
                break;
            }
            ck = next_ck;
            let pgno = u32::from_be_bytes([fhdr[0], fhdr[1], fhdr[2], fhdr[3]]);
            if pgno == 0 {
                return error("Invalid zero page number in parked history WAL");
            }
            if pgno == 1 {
                if !matches!(fdata[100], 0x0d | 0x05) {
                    return error("Corrupt Page 1 B-tree header inside parked history WAL");
                }
                pending_page1_app_id = Some(i32::from_be_bytes([
                    fdata[68], fdata[69], fdata[70], fdata[71],
                ]));
            }
            total_valid_frames += 1;
            let db_size = u32::from_be_bytes([fhdr[4], fhdr[5], fhdr[6], fhdr[7]]);
            if db_size > 0 {
                committed_frames = total_valid_frames;
                last_committed_page1_app_id = pending_page1_app_id;
            }
            offset += 24 + expected_page_size;
        }
        if committed_frames == 0 {
            return error(
                "Parked history WAL contains zero valid committed frames; preserving recovery data",
            );
        }
        Ok(WalInspectInfo {
            salts,
            committed_frames,
            last_committed_page1_app_id,
        })
    }
    fn inspect_journal_file(
        journal_path: &Path,
        live_hdr: &LiveDbHeaderInfo,
    ) -> Result<JournalInspectInfo> {
        let mut file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(journal_path)?;
        let len = file.metadata()?.len();
        if len < 512 {
            return error(
                "Truncated parked rollback journal header; preserving recovery data",
            );
        }
        let mut jhdr = [0u8; 28];
        file.read_exact(&mut jhdr)?;
        if jhdr[0..8] != SQLITE_JOURNAL_MAGIC {
            return error(
                "Invalid magic in parked rollback journal; preserving recovery data",
            );
        }
        let first_rec_count = i32::from_be_bytes([jhdr[8], jhdr[9], jhdr[10], jhdr[11]]);
        let first_init_pages = u32::from_be_bytes([jhdr[16], jhdr[17], jhdr[18], jhdr[19]]);
        let raw_first_sec = u32::from_be_bytes([jhdr[20], jhdr[21], jhdr[22], jhdr[23]]);
        let first_sector_size = if raw_first_sec == 0 {
            512_u64
        } else {
            u64::from(raw_first_sec)
        };
        let j_ps = u64::from(u32::from_be_bytes([jhdr[24], jhdr[25], jhdr[26], jhdr[27]]));
        let live_pages = live_hdr.file_len / live_hdr.page_size;
        let valid_geom = (first_rec_count >= -1)
            & (first_init_pages > 0)
            & (live_pages >= u64::from(first_init_pages))
            & (live_hdr.header_pages == first_init_pages)
            & (512..=65_536).contains(&first_sector_size)
            & first_sector_size.is_power_of_two()
            & (len >= first_sector_size)
            & (j_ps == live_hdr.page_size);
        if !valid_geom {
            return error(
                "Parked rollback journal geometry does not match live history database; preserving recovery data",
            );
        }

        let rec_bytes = 4 + j_ps + 4;
        let mut first_pages: BTreeMap<u32, Vec<u8>> = BTreeMap::new();
        let mut checked_total = 0usize;
        let mut offset = 0_u64;

        while offset + first_sector_size <= len {
            file.seek(SeekFrom::Start(offset))?;
            file.read_exact(&mut jhdr)?;
            if jhdr[0..8] != SQLITE_JOURNAL_MAGIC {
                break;
            }
            let rec_count = i32::from_be_bytes([jhdr[8], jhdr[9], jhdr[10], jhdr[11]]);
            let nonce = u32::from_be_bytes([jhdr[12], jhdr[13], jhdr[14], jhdr[15]]);
            let init_pages = u32::from_be_bytes([jhdr[16], jhdr[17], jhdr[18], jhdr[19]]);
            let raw_sec = u32::from_be_bytes([jhdr[20], jhdr[21], jhdr[22], jhdr[23]]);
            let sector_size = if raw_sec == 0 { 512_u64 } else { u64::from(raw_sec) };
            let sec_ps = u64::from(u32::from_be_bytes([jhdr[24], jhdr[25], jhdr[26], jhdr[27]]));
            let valid_sec = (rec_count >= -1)
                & (init_pages == first_init_pages)
                & (sector_size == first_sector_size)
                & (sec_ps == j_ps);
            if !valid_sec || rec_count == 0 {
                break;
            }
            offset += sector_size;
            let max_section_records = if rec_count < 0 {
                ((len - offset) / rec_bytes) as usize
            } else {
                rec_count as usize
            };
            file.seek(SeekFrom::Start(offset))?;
            let mut pbuf = vec![0u8; j_ps as usize];
            let mut num_buf = [0u8; 4];
            let mut parsed_in_section = 0usize;
            for _ in 0..max_section_records {
                if offset + rec_bytes > len {
                    break;
                }
                file.read_exact(&mut num_buf)?;
                let pgno = u32::from_be_bytes(num_buf);
                if pgno == 0 || pgno > init_pages {
                    if rec_count < 0 && checked_total > 0 {
                        break;
                    }
                    return error(
                        "Out-of-range page number in parked rollback journal; preserving recovery data",
                    );
                }
                file.read_exact(&mut pbuf)?;
                file.read_exact(&mut num_buf)?;
                let expected_ck = u32::from_be_bytes(num_buf);
                let mut ck = nonce;
                let mut idx = (j_ps as usize).saturating_sub(200);
                while idx > 0 {
                    ck = ck.wrapping_add(u32::from(pbuf[idx]));
                    if idx < 200 {
                        break;
                    }
                    idx -= 200;
                }
                if ck != expected_ck {
                    if rec_count < 0 && checked_total > 0 {
                        break;
                    }
                    return error(
                        "Checksum mismatch in parked rollback journal; preserving recovery data",
                    );
                }
                if pgno == 1 {
                    let j_app_id =
                        i32::from_be_bytes([pbuf[68], pbuf[69], pbuf[70], pbuf[71]]);
                    let bad_p1 = !matches!(pbuf[100], 0x0d | 0x05)
                        | ((live_hdr.app_id != 0) & (j_app_id != live_hdr.app_id));
                    if bad_p1 {
                        return error(
                            "Parked rollback journal Page 1 conflicts with live history database; preserving recovery data",
                        );
                    }
                }
                first_pages.entry(pgno).or_insert_with(|| pbuf.clone());
                offset += rec_bytes;
                parsed_in_section += 1;
                checked_total += 1;
            }
            if rec_count > 0 && parsed_in_section < (rec_count as usize) {
                break;
            }
            if offset % sector_size != 0 {
                offset = ((offset / sector_size) + 1) * sector_size;
            }
        }
        if first_rec_count != 0 && checked_total == 0 {
            return error("Parked rollback journal contains zero valid records");
        }
        Ok(JournalInspectInfo {
            init_pages: first_init_pages,
            first_pages,
        })
    }
    fn has_all_tables(db: &Connection, tables: &[&str]) -> Result<bool> {
        for &tbl in tables {
            let found: Option<i64> = db
                .query_row(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1 LIMIT 1",
                    [tbl],
                    |r| r.get(0),
                )
                .optional()?;
            if found.is_none() {
                return Ok(false);
            }
        }
        Ok(true)
    }
    fn integrity_check_ok(db: &Connection) -> Result<bool> {
        let rows: Vec<String> = db
            .prepare("PRAGMA integrity_check")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(rows == ["ok"])
    }
    fn verify_clean_post_reset_db(&self, require_zero_samples: bool) -> Result<bool> {
        let scratch = VerifyScratch::new(&self.directory)?;
        let probe_path = scratch.0.join("work.sqlite3");
        fs::copy(&self.path, &probe_path)?;
        {
            let mut f = OpenOptions::new().read(true).write(true).open(&probe_path)?;
            f.seek(SeekFrom::Start(18))?;
            f.write_all(&[1u8, 1u8])?;
        }
        let ro = Connection::open_with_flags(
            &probe_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        let ver: i64 = ro.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if ver != 2 || !Self::integrity_check_ok(&ro)? || !Self::has_all_tables(&ro, &REQUIRED_V2_TABLES)? {
            return Ok(false);
        }
        if require_zero_samples {
            let cnt: i64 = ro.query_row("SELECT COUNT(*) FROM samples", [], |r| r.get(0))?;
            return Ok(cnt == 0);
        }
        Ok(true)
    }
    fn read_sample_rows_up_to(
        db: &Connection,
        max_id: Option<i64>,
    ) -> Result<Vec<(i64, Vec<SqlCell>)>> {
        let sql = if max_id.is_some() {
            "SELECT * FROM samples WHERE id <= ?1 ORDER BY id"
        } else {
            "SELECT * FROM samples ORDER BY id"
        };
        let mut stmt = db.prepare(sql)?;
        let col_count = stmt.column_count();
        let parse_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<(i64, Vec<SqlCell>)> {
            let id: i64 = row.get(0)?;
            let mut cells = Vec::with_capacity(col_count);
            for idx in 0..col_count {
                cells.push(SqlCell::from_value_ref(row.get_ref(idx)?));
            }
            Ok((id, cells))
        };
        let mapped = if let Some(limit_id) = max_id {
            stmt.query_map([limit_id], parse_row)?
                .collect::<rusqlite::Result<Vec<_>>>()?
        } else {
            stmt.query_map([], parse_row)?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        Ok(mapped)
    }
    fn read_kv_map_if_present(
        db: &Connection,
        table: &str,
        key_col: &str,
        val_col: &str,
    ) -> Result<BTreeMap<String, String>> {
        let sql = format!("SELECT {key_col}, {val_col} FROM {table}");
        let mut out = BTreeMap::new();
        if Self::has_all_tables(db, &[table])? {
            for row in query(db, &sql, &[])? {
                out.insert(
                    text(&row[key_col]).to_string(),
                    text(&row[val_col]).to_string(),
                );
            }
        }
        Ok(out)
    }
    fn read_valid_base_ownership_state(db: &Connection) -> Result<BaseDbOwnershipState> {
        let base_ver: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        let base_cols = query(db, "PRAGMA table_info(samples)", &[])?;
        if base_cols.is_empty() {
            return error(
                "Live history database is missing samples schema; refusing unverified sidecar recovery and preserving recovery data",
            );
        }
        let base_payload = base_cols.iter().any(|r| r["name"] == "payload");
        let schema_ok = if base_ver == 0 && base_payload {
            Self::has_all_tables(
                db,
                &["samples", "games", "sessions", "intervals", "session_intervals"],
            )?
        } else if matches!(base_ver, 1 | 2) {
            Self::has_all_tables(db, &REQUIRED_V2_TABLES)?
                && !db.prepare("PRAGMA foreign_key_check")?.exists([])?
        } else {
            false
        };
        if !schema_ok {
            return error(
                "Live history database failed schema or foreign_key_check before sidecar replay; preserving recovery data",
            );
        }
        let samples = Self::read_sample_rows_up_to(db, None)?;
        let mut strings = BTreeMap::new();
        if Self::has_all_tables(db, &["strings"])? {
            for row in query(db, "SELECT id, value FROM strings", &[])? {
                if let Some(id) = row["id"].as_i64() {
                    strings.insert(id, text(&row["value"]).to_string());
                }
            }
        }
        let games = Self::read_kv_map_if_present(db, "games", "game_id", "name")?;
        let sessions = Self::read_kv_map_if_present(db, "sessions", "session_id", "game_id")?;
        Ok(if samples.is_empty() {
            BaseDbOwnershipState::EmptyInitialized {
                strings,
                games,
                sessions,
            }
        } else {
            BaseDbOwnershipState::Populated {
                samples,
                strings,
                games,
                sessions,
            }
        })
    }
    fn inspect_detached_base_db_for_wal(&self, probe_db_path: &Path) -> Result<BaseDbOwnershipState> {
        fs::copy(&self.path, probe_db_path)?;
        let res = (|| -> Result<BaseDbOwnershipState> {
            {
                let mut f = OpenOptions::new().read(true).write(true).open(probe_db_path)?;
                f.seek(SeekFrom::Start(18))?;
                f.write_all(&[1u8, 1u8])?;
            }
            let base_ro = Connection::open_with_flags(
                probe_db_path,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )?;
            if !Self::integrity_check_ok(&base_ro)? {
                return error(
                    "Detached live history database failed SQLite integrity_check before WAL replay; preserving recovery data",
                );
            }
            Self::read_valid_base_ownership_state(&base_ro)
        })();
        let _ = fs::remove_file(probe_db_path);
        res
    }
    fn verify_unmanifested_journal_ownership(
        &self,
        probe_db_path: &Path,
        live_hdr: &LiveDbHeaderInfo,
        journal_info: &JournalInspectInfo,
    ) -> Result<UnmanifestedJournalPlan> {
        if let Some(p1) = journal_info.first_pages.get(&1) {
            let mut live_raw_hdr = [0u8; 100];
            OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
                .open(&self.path)?
                .read_exact(&mut live_raw_hdr)?;
            if p1[0..100] != live_raw_hdr[0..100] {
                return error(
                    "Parked rollback journal Page 1 header does not match live history database; preserving recovery data",
                );
            }
        }

        let has_verified_app_lineage = (live_hdr.app_id != 0)
            && journal_info.first_pages.get(&1).is_some_and(|p1| {
                i32::from_be_bytes([p1[68], p1[69], p1[70], p1[71]]) == live_hdr.app_id
            });

        let mut spilled_pages = Vec::new();
        let mut live_file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(&self.path)?;
        let ps = live_hdr.page_size as usize;
        let mut lbuf = vec![0u8; ps];
        for (&pgno, jpage) in &journal_info.first_pages {
            let off = u64::from(pgno - 1).saturating_mul(live_hdr.page_size);
            live_file.seek(SeekFrom::Start(off))?;
            live_file.read_exact(&mut lbuf)?;
            if lbuf.as_slice() != jpage.as_slice() {
                spilled_pages.push(pgno);
            }
        }

        let live_pages = live_hdr.file_len / live_hdr.page_size;
        let has_extra_spilled_tail = live_pages > u64::from(journal_info.init_pages);

        fs::copy(&self.path, probe_db_path)?;
        let detached = (|| -> Result<UnmanifestedJournalPlan> {
            let Ok(base_ro) = Connection::open_with_flags(
                probe_db_path,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            ) else {
                return if !spilled_pages.is_empty() || has_extra_spilled_tail {
                    Ok(UnmanifestedJournalPlan::AllowTornOrLineageRollback)
                } else {
                    error("Detached live history database could not be opened before rollback journal verification; preserving recovery data")
                };
            };
            if !Self::integrity_check_ok(&base_ro).unwrap_or(false) {
                return if !spilled_pages.is_empty() || has_extra_spilled_tail {
                    Ok(UnmanifestedJournalPlan::AllowTornOrLineageRollback)
                } else {
                    error("Detached live history database failed SQLite integrity_check without spilled journal pages; preserving recovery data")
                };
            }
            let state = Self::read_valid_base_ownership_state(&base_ro)?;
            if has_verified_app_lineage {
                Ok(UnmanifestedJournalPlan::AllowTornOrLineageRollback)
            } else if spilled_pages.is_empty() {
                Ok(UnmanifestedJournalPlan::RequireExactBaseState(state))
            } else {
                Ok(UnmanifestedJournalPlan::RequirePartialLeafSpillCoherence {
                    base_state: state,
                    spilled_pages,
                })
            }
        })();
        let _ = fs::remove_file(probe_db_path);
        detached
    }
    fn verify_partial_leaf_spill_coherence(
        &self,
        live_hdr: &LiveDbHeaderInfo,
        journal_info: &JournalInspectInfo,
        spilled_pages: &[u32],
        base_state: &BaseDbOwnershipState,
        probe_db: &Connection,
    ) -> Result<()> {
        if Self::verify_base_state_retained(probe_db, base_state, true).is_ok() {
            return Ok(());
        }
        let BaseDbOwnershipState::Populated {
            samples: base_samples,
            strings,
            games,
            sessions,
        } = base_state
        else {
            return error(
                "Parked rollback journal conflicts with clean empty live history database; preserving recovery data",
            );
        };
        Self::verify_metadata_monotonic(probe_db, strings, games, sessions)?;

        let replayed_samples = Self::read_sample_rows_up_to(probe_db, None)?;
        if base_samples.len() != replayed_samples.len() || base_samples.len() < 2 {
            return error(
                "Parked sidecar sample rows conflict with or delete committed live history database rows; preserving recovery data",
            );
        }

        let col_count = base_samples[0].1.len();
        if col_count < 6 {
            return error("Unexpected samples column count during rollback journal ownership check");
        }

        let ps = live_hdr.page_size as usize;
        let mut live_file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(&self.path)?;
        let mut lbuf = vec![0u8; ps];
        let mut live_samples_cells: BTreeMap<i64, RawRecordCols> = BTreeMap::new();
        let mut journal_samples_cells: BTreeMap<i64, RawRecordCols> = BTreeMap::new();
        for &pgno in spilled_pages {
            let Some(jpage) = journal_info.first_pages.get(&pgno) else {
                return error("Missing spilled page pre-image in parked rollback journal");
            };
            let off = u64::from(pgno - 1).saturating_mul(live_hdr.page_size);
            live_file.seek(SeekFrom::Start(off))?;
            live_file.read_exact(&mut lbuf)?;
            let btree_off = if pgno == 1 { 100usize } else { 0usize };
            if !collect_inline_table_leaf_cells(&lbuf, btree_off, col_count, &mut live_samples_cells)
                || !collect_inline_table_leaf_cells(
                    jpage,
                    btree_off,
                    col_count,
                    &mut journal_samples_cells,
                )
            {
                return error(
                    "Spilled B-tree page in live history database conflicts with rollback journal pre-image layout; preserving recovery data",
                );
            }
        }

        fn raw_col(cols: &RawRecordCols, idx: usize) -> (u64, &[u8]) {
            cols.get(idx)
                .map_or((0, &[][..]), |(st, bytes)| (*st, bytes.as_slice()))
        }

        let mut changed_rows = Vec::new();
        let mut unchanged_rows = Vec::new();
        for (idx, ((bid, bcols), (rid, rcols))) in
            base_samples.iter().zip(replayed_samples.iter()).enumerate()
        {
            if bid != rid
                || bcols.len() != col_count
                || rcols.len() != col_count
                || bcols[0..5] != rcols[0..5]
            {
                return error(
                    "Parked sidecar sample rows conflict with or delete committed live history database rows; preserving recovery data",
                );
            }
            if let (Some(l_raw), Some(j_raw)) =
                (live_samples_cells.get(bid), journal_samples_cells.get(bid))
            {
                for c in 0..col_count {
                    if bcols[c] == rcols[c] && raw_col(l_raw, c) != raw_col(j_raw, c) {
                        return error(
                            "Parked rollback journal B-tree cell encoding conflicts with live history database; preserving recovery data",
                        );
                    }
                }
            } else if bcols != rcols {
                return error(
                    "Parked rollback journal mutates sample rows without matching B-tree leaf pre-images; preserving recovery data",
                );
            }
            if bcols != rcols {
                changed_rows.push(idx);
            } else {
                unchanged_rows.push(idx);
            }
        }

        if changed_rows.is_empty() || unchanged_rows.is_empty() {
            return error(
                "Parked sidecar sample rows conflict with or delete committed live history database rows; preserving recovery data",
            );
        }

        let mutated_cols: Vec<usize> = (5..col_count)
            .filter(|&c| {
                changed_rows
                    .iter()
                    .any(|&i| base_samples[i].1[c] != replayed_samples[i].1[c])
            })
            .collect();
        if mutated_cols.is_empty() {
            return error(
                "Parked sidecar sample rows conflict with or delete committed live history database rows; preserving recovery data",
            );
        }

        for c in mutated_cols {
            let first_val = &base_samples[changed_rows[0]].1[c];
            let all_const = changed_rows
                .iter()
                .all(|&i| &base_samples[i].1[c] == first_val);
            let all_mutated = changed_rows
                .iter()
                .all(|&i| base_samples[i].1[c] != replayed_samples[i].1[c]);
            if !(all_const || all_mutated) {
                return error(
                    "Parked sidecar sample rows conflict with or delete committed live history database rows; preserving recovery data",
                );
            }

            let base_d: BTreeSet<&SqlCell> = changed_rows
                .iter()
                .map(|&i| &base_samples[i].1[c])
                .collect();
            let rep_d: BTreeSet<&SqlCell> = changed_rows
                .iter()
                .map(|&i| &replayed_samples[i].1[c])
                .collect();
            let u_set: BTreeSet<&SqlCell> = unchanged_rows
                .iter()
                .map(|&u| &base_samples[u].1[c])
                .collect();
            let u_match_rep = unchanged_rows
                .iter()
                .filter(|&&u| rep_d.contains(&base_samples[u].1[c]))
                .count();
            let u_match_base = unchanged_rows
                .iter()
                .filter(|&&u| base_d.contains(&base_samples[u].1[c]))
                .count();
            let cross_page_coherent = (u_match_base < unchanged_rows.len())
                && ((u_match_rep > u_match_base)
                    || (base_d.len() == 1
                        && rep_d.len() > 1
                        && u_set.len() > 1
                        && u_match_base == 0));
            if !cross_page_coherent {
                return error(
                    "Parked sidecar sample rows conflict with or delete committed live history database rows; preserving recovery data",
                );
            }
        }
        Ok(())
    }
    fn verify_metadata_monotonic(
        probe_db: &Connection,
        base_strings: &BTreeMap<i64, String>,
        base_games: &BTreeMap<String, String>,
        base_sessions: &BTreeMap<String, String>,
    ) -> Result<()> {
        let replayed_strings: BTreeMap<i64, String> = if Self::has_all_tables(probe_db, &["strings"])? {
            query(probe_db, "SELECT id, value FROM strings", &[])?
                .into_iter()
                .filter_map(|r| r["id"].as_i64().map(|id| (id, text(&r["value"]).to_string())))
                .collect()
        } else {
            BTreeMap::new()
        };
        let replayed_games = Self::read_kv_map_if_present(probe_db, "games", "game_id", "name")?;
        let replayed_sessions =
            Self::read_kv_map_if_present(probe_db, "sessions", "session_id", "game_id")?;
        let ok = base_strings
            .iter()
            .all(|(sid, bval)| replayed_strings.get(sid) == Some(bval))
            && base_games
                .iter()
                .all(|(gid, gname)| replayed_games.get(gid) == Some(gname))
            && base_sessions
                .iter()
                .all(|(sid, gid)| replayed_sessions.get(sid) == Some(gid));
        if !ok {
            return error(
                "Parked sidecar metadata conflicts with or drops committed live history metadata; preserving recovery data",
            );
        }
        Ok(())
    }
    fn verify_base_state_retained(
        probe_db: &Connection,
        state: &BaseDbOwnershipState,
        exact_all_rows: bool,
    ) -> Result<()> {
        match state {
            BaseDbOwnershipState::EmptyInitialized {
                strings,
                games,
                sessions,
            } => {
                if exact_all_rows && !Self::read_sample_rows_up_to(probe_db, None)?.is_empty() {
                    return error(
                        "Parked rollback journal conflicts with clean empty live history database; preserving recovery data",
                    );
                }
                Self::verify_metadata_monotonic(probe_db, strings, games, sessions)
            }
            BaseDbOwnershipState::Populated {
                samples,
                strings,
                games,
                sessions,
            } => {
                let bound = if exact_all_rows {
                    None
                } else {
                    Some(samples.last().unwrap().0)
                };
                if Self::read_sample_rows_up_to(probe_db, bound)? != *samples {
                    return error(
                        "Parked sidecar sample rows conflict with or delete committed live history database rows; preserving recovery data",
                    );
                }
                Self::verify_metadata_monotonic(probe_db, strings, games, sessions)
            }
        }
    }
    fn verify_stage_recovery_in_sandbox(
        &self,
        pending: &PendingStageRecovery,
        live_hdr: &LiveDbHeaderInfo,
        ledger: Option<&LockLedger>,
    ) -> Result<()> {
        let stage_path = &pending.stage_path;
        let parked_wal = stage_path.join("old-wal");
        let parked_journal = stage_path.join("old-journal");
        let parked_wal_len = fs::symlink_metadata(&parked_wal).ok().map(|m| m.len());
        let parked_journal_len = fs::symlink_metadata(&parked_journal).ok().map(|m| m.len());

        if let Some(wlen) = parked_wal_len.filter(|&l| l > 0) {
            let _ = wlen;
            let wal_info = Self::inspect_wal_file(&parked_wal, live_hdr.page_size)?;
            let _ = wal_info.committed_frames;
            if !pending.authenticated_by_manifest {
                if let Some(l) = ledger {
                    let wsha = sha256_file(&parked_wal)?;
                    if l.retired_wal_sha256s.contains(&wsha) {
                        return error(
                            "Refusing to replay already-retired history WAL; preserving recovery data",
                        );
                    }
                    let same_live = (l.active_ino == live_hdr.ino)
                        & (l.active_app_id == live_hdr.app_id)
                        & (l.active_change_counter == live_hdr.change_counter);
                    if same_live
                        && l.active_wal_salts
                            .is_some_and(|expected| expected != wal_info.salts)
                    {
                        return error(
                            "Parked WAL salt lineage does not match active live history database; preserving recovery data",
                        );
                    }
                }
                if live_hdr.app_id != 0
                    && wal_info
                        .last_committed_page1_app_id
                        .is_some_and(|wid| wid != live_hdr.app_id)
                {
                    return error(
                        "Parked WAL application lineage conflicts with live history database; preserving recovery data",
                    );
                }
                if (live_hdr.app_id & APP_ID_TAG_MASK) == APP_ID_TAG_CUTOVER {
                    let page1_matches =
                        wal_info.last_committed_page1_app_id == Some(live_hdr.app_id);
                    let ledger_salts_match = ledger.is_some_and(|l| {
                        (l.active_app_id == live_hdr.app_id)
                            & (l.active_ino == live_hdr.ino)
                            & (l.active_wal_salts == Some(wal_info.salts))
                    });
                    if !page1_matches && !ledger_salts_match {
                        return error(
                            "Refusing to replay unverified parked WAL onto replacement history database; preserving recovery data",
                        );
                    }
                }
            }
        }

        let mut journal_info_opt: Option<JournalInspectInfo> = None;
        if parked_journal_len.is_some_and(|l| l > 0) {
            let jinfo = Self::inspect_journal_file(&parked_journal, live_hdr)?;
            if !pending.authenticated_by_manifest {
                if let Some(l) = ledger {
                    let jsha = sha256_file(&parked_journal)?;
                    if l.retired_journal_sha256s.contains(&jsha) {
                        return error(
                            "Refusing to replay already-retired history rollback journal; preserving recovery data",
                        );
                    }
                }
            }
            journal_info_opt = Some(jinfo);
        }

        let scratch = VerifyScratch::new(&self.directory)?;
        let probe_db_path = scratch.0.join("work.sqlite3");

        let wal_base_state =
            if !pending.authenticated_by_manifest && parked_wal_len.is_some_and(|l| l > 0) {
                Some(self.inspect_detached_base_db_for_wal(&probe_db_path)?)
            } else {
                None
            };

        let journal_plan = if !pending.authenticated_by_manifest {
            if let Some(ref jinfo) = journal_info_opt {
                Some(self.verify_unmanifested_journal_ownership(&probe_db_path, live_hdr, jinfo)?)
            } else {
                None
            }
        } else {
            None
        };

        fs::copy(&self.path, &probe_db_path)?;
        if parked_wal_len.is_some() {
            fs::copy(&parked_wal, scratch.0.join("work.sqlite3-wal"))?;
        }
        if parked_journal_len.is_some() {
            fs::copy(&parked_journal, scratch.0.join("work.sqlite3-journal"))?;
        }

        let probe_db = Connection::open(&probe_db_path)?;
        probe_db.execute_batch("PRAGMA foreign_keys=ON;")?;
        let version: i64 = probe_db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if parked_wal_len.is_some_and(|l| l > 0) {
            probe_db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
        }
        if parked_journal_len.is_some_and(|l| l > 0)
            && scratch.0.join("work.sqlite3-journal").exists()
        {
            return error(
                "Parked rollback journal failed to play back cleanly in sandbox; preserving recovery data",
            );
        }
        if !Self::integrity_check_ok(&probe_db)? {
            return error(
                "Recovered history database failed full SQLite integrity_check; preserving recovery data",
            );
        }

        let columns = query(&probe_db, "PRAGMA table_info(samples)", &[])?;
        if columns.is_empty() {
            return error(
                "Recovered history sidecars did not produce samples schema on live database; preserving recovery data",
            );
        }
        let payload = columns.iter().any(|r| r["name"] == "payload");
        if version == 0 && payload {
            if !Self::has_all_tables(
                &probe_db,
                &["samples", "games", "sessions", "intervals", "session_intervals"],
            )? {
                return error("Recovered legacy history database missing required tables");
            }
        } else if matches!(version, 1 | 2) {
            if !Self::has_all_tables(&probe_db, &REQUIRED_V2_TABLES)?
                || probe_db.prepare("PRAGMA foreign_key_check")?.exists([])?
            {
                return error(
                    "Recovered history database failed schema or foreign_key_check; preserving recovery data",
                );
            }
            let reader = SampleReader::new(&probe_db)?;
            for boundary_row in query(
                &probe_db,
                "SELECT * FROM (SELECT * FROM samples ORDER BY id ASC LIMIT 32)
                 UNION ALL
                 SELECT * FROM (SELECT * FROM samples ORDER BY id DESC LIMIT 32)",
                &[],
            )? {
                reader.decode(&boundary_row)?;
            }
        } else {
            return error(format!("unsupported history schema version: {version}"));
        }

        if let Some(ref base_state) = wal_base_state {
            Self::verify_base_state_retained(&probe_db, base_state, false)?;
        }
        if let Some(plan) = journal_plan {
            match plan {
                UnmanifestedJournalPlan::AllowTornOrLineageRollback => {}
                UnmanifestedJournalPlan::RequireExactBaseState(ref clean_state) => {
                    Self::verify_base_state_retained(&probe_db, clean_state, true)?;
                }
                UnmanifestedJournalPlan::RequirePartialLeafSpillCoherence {
                    ref base_state,
                    ref spilled_pages,
                } => {
                    self.verify_partial_leaf_spill_coherence(
                        live_hdr,
                        journal_info_opt.as_ref().unwrap(),
                        spilled_pages,
                        base_state,
                        &probe_db,
                    )?;
                }
            }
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
    fn recover_parked_sidecars_from_stage_dirs(&mut self) -> Result<bool> {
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

        let ledger = self.lock.as_mut().and_then(OwnedLock::read_ledger);
        let mut live_hdr_cached: Option<LiveDbHeaderInfo> = None;
        let mut pending_unpark_dirs: Vec<PendingStageRecovery> = Vec::new();
        let mut retired_stage_dirs: Vec<PathBuf> = Vec::new();

        for stage_path in &stage_dirs {
            let mut has_any_parked = false;
            let mut parked_journal_exists = false;
            let mut parked_journal_len = 0_u64;
            let mut parked_wal_exists = false;
            let mut parked_wal_len = 0_u64;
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
                            parked_journal_exists = true;
                            parked_journal_len = m.len();
                        } else if suffix == "-wal" {
                            parked_wal_exists = true;
                            parked_wal_len = m.len();
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(e.into()),
                }
            }
            if !has_any_parked {
                continue;
            }

            let live_hdr = match live_hdr_cached {
                Some(h) => h,
                None => {
                    let h = Self::inspect_live_db_header(&self.path)?;
                    live_hdr_cached = Some(h);
                    h
                }
            };
            let stage_name = stage_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or_default();
            let staged_db = stage_path.join("timeline.sqlite3");
            let staged_db_exists = match fs::symlink_metadata(&staged_db) {
                Ok(m) => {
                    if !m.file_type().is_file() {
                        return error("Invalid non-file staged history database entry");
                    }
                    true
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
                Err(e) => return Err(e.into()),
            };

            let manifest_path = stage_path.join("cutover.json");
            if fs::symlink_metadata(&manifest_path).is_ok() {
                let mmeta = fs::symlink_metadata(&manifest_path)?;
                if !mmeta.file_type().is_file() {
                    return error("Invalid non-file cutover manifest in history stage directory");
                }
                let raw_manifest = fs::read(&manifest_path)?;
                let manifest: CutoverManifest = serde_json::from_slice(&raw_manifest).map_err(|_| {
                    Error("Corrupt cutover manifest in history stage directory; preserving recovery data".into())
                })?;
                if manifest.stage_name != stage_name {
                    return error(
                        "Mismatched stage directory name in cutover manifest; preserving recovery data",
                    );
                }
                if parked_wal_exists {
                    let actual_wal_sha = sha256_file(&stage_path.join("old-wal"))?;
                    if manifest.old_wal_sha256.as_deref() != Some(actual_wal_sha.as_str()) {
                        return error(
                            "Parked WAL digest does not match cutover manifest; preserving recovery data",
                        );
                    }
                }
                if parked_journal_exists {
                    let actual_j_sha = sha256_file(&stage_path.join("old-journal"))?;
                    if manifest.old_journal_sha256.as_deref() != Some(actual_j_sha.as_str()) {
                        return error(
                            "Parked rollback journal digest does not match cutover manifest; preserving recovery data",
                        );
                    }
                }
                let matches_post = !staged_db_exists
                    && live_hdr.app_id != 0
                    && live_hdr.app_id == manifest.post_app_id
                    && (live_hdr.ino == manifest.post_ino
                        || (live_hdr.file_len == manifest.post_len
                            && sha256_file_from(&self.path, 100)? == manifest.post_body_sha256));
                if matches_post {
                    if !self.verify_clean_post_reset_db(false)? {
                        return error(
                            "Post-cutover live history database failed integrity check; preserving recovery data",
                        );
                    }
                    retired_stage_dirs.push(stage_path.clone());
                    continue;
                }
                let matches_pre = manifest.pre_exists
                    && live_hdr.file_len == manifest.pre_len
                    && live_hdr.app_id == manifest.pre_app_id
                    && manifest.pre_sha256.as_deref()
                        == Some(sha256_file(&self.path)?.as_str());
                if matches_pre {
                    pending_unpark_dirs.push(PendingStageRecovery {
                        stage_path: stage_path.clone(),
                        authenticated_by_manifest: true,
                    });
                    continue;
                }
                return error(
                    "Live history database matches neither pre-cutover nor post-cutover manifest identity; preserving recovery data",
                );
            }

            // Unmanifested stage directory (legacy crash stage or external test stage):
            // 1) Check cryptographic LockLedger retirement receipt for completed reset cutover.
            if !staged_db_exists
                && parked_journal_len == 0
                && stage_name.starts_with(".history-reset-")
            {
                if live_hdr.app_id != 0 {
                    let wal_retired_match = if parked_wal_exists && parked_wal_len > 0 {
                        let wsha = sha256_file(&stage_path.join("old-wal"))?;
                        ledger.as_ref().is_some_and(|l| {
                            l.active_app_id == live_hdr.app_id
                                && l.active_ino == live_hdr.ino
                                && l.retired_wal_sha256s.contains(&wsha)
                        })
                    } else {
                        false
                    };
                    if wal_retired_match && self.verify_clean_post_reset_db(false)? {
                        retired_stage_dirs.push(stage_path.clone());
                        continue;
                    }
                }
                // 2) Unmanifested DELETE-mode (1, 1) empty v2 database after completed reset cutover.
                if (live_hdr.write_ver, live_hdr.read_ver) == (1, 1)
                    && self.verify_clean_post_reset_db(true)?
                {
                    retired_stage_dirs.push(stage_path.clone());
                    continue;
                }
            }

            // 3) Validate mode and layout compatibility before sandbox replay/rollback verification.
            if parked_journal_len > 0 {
                if (live_hdr.write_ver, live_hdr.read_ver) != (1, 1) {
                    return error(
                        "Cannot replay parked DELETE-mode rollback journal onto WAL-mode live database; preserving recovery data",
                    );
                }
                if !staged_db_exists {
                    return error(
                        "Ambiguous parked rollback journal without staged database; preserving recovery data",
                    );
                }
                if parked_wal_len > 0 {
                    return error(
                        "Conflicting non-empty parked rollback journal and WAL in stage directory; preserving recovery data",
                    );
                }
                pending_unpark_dirs.push(PendingStageRecovery {
                    stage_path: stage_path.clone(),
                    authenticated_by_manifest: false,
                });
            } else {
                if parked_wal_exists && (live_hdr.write_ver, live_hdr.read_ver) != (2, 2) {
                    return error(
                        "Live DELETE-mode history database cannot replay parked WAL; preserving recovery data",
                    );
                }
                pending_unpark_dirs.push(PendingStageRecovery {
                    stage_path: stage_path.clone(),
                    authenticated_by_manifest: false,
                });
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

        let pending = &pending_unpark_dirs[0];
        let stage_path = &pending.stage_path;
        let live_hdr = live_hdr_cached.unwrap();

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

        // Non-destructively verify full structure, schema, foreign keys, dictionary integrity, and
        // live-database ownership in an isolated scratch sandbox BEFORE moving or consuming any parked sidecar!
        self.verify_stage_recovery_in_sandbox(pending, &live_hdr, ledger.as_ref())?;

        let mut restored_nonempty = false;
        let mut wal_restored_any = false;
        let mut mutated = false;
        let mut moved_back_on_err: Vec<(PathBuf, PathBuf)> = Vec::new();

        let promote_res = (|| -> Result<()> {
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
                            moved_back_on_err.push((live.clone(), parked));
                            mutated = true;
                            if pmeta.len() > 0 {
                                restored_nonempty = true;
                            }
                            if suffix == "-wal" {
                                wal_restored_any = true;
                            }
                        } else {
                            fs::remove_file(&parked)?;
                            mutated = true;
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                        fs::rename(&parked, &live)?;
                        moved_back_on_err.push((live.clone(), parked));
                        mutated = true;
                        if pmeta.len() > 0 {
                            restored_nonempty = true;
                        }
                        if suffix == "-wal" {
                            wal_restored_any = true;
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
                    moved_back_on_err.push((live_shm.clone(), parked_shm.clone()));
                } else {
                    fs::remove_file(&parked_shm)?;
                }
                mutated = true;
            } else if wal_restored_any && live_shm.exists() {
                fs::remove_file(&live_shm)?;
                mutated = true;
            }
            Ok(())
        })();

        if let Err(e) = promote_res {
            for (live_dst, park_src) in moved_back_on_err.into_iter().rev() {
                let _ = fs::rename(&live_dst, &park_src);
            }
            return Err(e);
        }

        if mutated {
            sync(&self.directory)?;
        }
        Ok(restored_nonempty)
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
        let pre_app_id = self
            .connection()?
            .query_row("PRAGMA application_id", [], |r| r.get::<_, i32>(0))
            .unwrap_or(0);
        let post_app_id = generate_lineage_app_id(APP_ID_TAG_CUTOVER, pre_app_id)?;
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
            work_db.execute_batch(&format!(
                "PRAGMA auto_vacuum=INCREMENTAL; PRAGMA application_id={post_app_id};"
            ))?;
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
        let swap_res =
            self.swap_with_sidecars(&staged_path, stage.path(), "compact", "compact_replace");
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
        fs::create_dir_all(&self.directory)?;
        let pre_app_id = Self::inspect_live_db_header(&self.path).map_or(0, |h| h.app_id);
        let post_app_id = generate_lineage_app_id(APP_ID_TAG_CUTOVER, pre_app_id)?;
        let stage = Staged::new(&self.directory, ".history-reset-")?;
        let path = stage.path().join("timeline.sqlite3");
        let db = Connection::open(&path)?;
        Self::configure(&db, &path, self.max_bytes, false)?;
        db.execute_batch(&format!(
            "{SCHEMA} PRAGMA application_id={post_app_id}; PRAGMA user_version=2;"
        ))?;
        if db.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))? != "ok" {
            return error("Empty history database failed integrity check");
        }
        drop(db);
        if let Ok(info) = fs::symlink_metadata(&self.path) {
            copy_permissions(&path, &info)?;
        }
        sync(&path)?;
        if self.lock.is_none() {
            self.lock = Some(OwnedLock::acquire(&self.directory.join("timeline.lock"))?);
        }
        self.db.take();
        self.swap_with_sidecars(&path, stage.path(), "reset", "reset_replace")?;
        #[cfg(all(test, feature = "fixture"))]
        crate::parity_tests::checkpoint("reset_directory_sync")?;
        sync(&self.directory)?;
        #[cfg(all(test, feature = "fixture"))]
        crate::parity_tests::checkpoint("reset_open")?;
        self.open()
    }
    fn migrate(&mut self) -> Result<()> {
        let source = self.connection()?;
        let pre_app_id = source
            .query_row("PRAGMA application_id", [], |r| r.get::<_, i32>(0))
            .unwrap_or(0);
        let post_app_id = generate_lineage_app_id(APP_ID_TAG_CUTOVER, pre_app_id)?;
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
        target.execute_batch(&format!(
            "PRAGMA application_id={post_app_id}; PRAGMA user_version=2; COMMIT;"
        ))?;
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
        self.swap_with_sidecars(&path, stage.path(), "migrate", "migration_replace")?;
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
