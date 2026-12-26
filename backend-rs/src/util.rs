use serde_json::{Value, json};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

pub type Result<T> = std::result::Result<T, Error>;
#[derive(Debug)]
pub struct Error(pub String);
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for Error {}
impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Self(e.to_string())
    }
}
impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        if matches!(&e, rusqlite::Error::SqliteFailure(code, _) if code.code == rusqlite::ErrorCode::DiskFull)
        {
            Self(format!("storage-full: {e}"))
        } else {
            Self(e.to_string())
        }
    }
}
impl From<serde_json::Error> for Error {
    fn from(e: serde_json::Error) -> Self {
        Self(e.to_string())
    }
}
pub fn error<T>(message: impl Into<String>) -> Result<T> {
    Err(Error(message.into()))
}
pub fn num(v: &Value) -> Option<f64> {
    v.as_f64().filter(|x| x.is_finite())
}
pub fn text(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}
pub fn array(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or(&[])
}
pub fn python_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "None".into(),
        Value::Bool(true) => "True".into(),
        Value::Bool(false) => "False".into(),
        _ => v.to_string(),
    }
}
pub fn now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
}
pub fn clock(id: libc::clockid_t) -> f64 {
    let mut t = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    // SAFETY: t is a writable timespec for the duration of this synchronous call.
    if unsafe { libc::clock_gettime(id, &mut t) } != 0 {
        return 0.0;
    }
    t.tv_sec as f64 + t.tv_nsec as f64 / 1e9
}
pub fn uuid() -> Result<String> {
    let mut bytes = [0u8; 16];
    File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    ))
}
pub fn canonical_uuid(s: &str) -> Result<String> {
    let s = s
        .strip_prefix("urn:uuid:")
        .unwrap_or(s)
        .trim_matches(['{', '}']);
    let hex = s.replace('-', "").to_ascii_lowercase();
    if hex.len() != 32 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return error("Invalid storage operation ID");
    }
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    ))
}
pub fn read_int(path: impl AsRef<Path>) -> Result<i64> {
    fs::read_to_string(path)?
        .trim()
        .parse()
        .map_err(|e: std::num::ParseIntError| Error(e.to_string()))
}
pub fn children(path: impl AsRef<Path>) -> Vec<std::path::PathBuf> {
    let mut paths: Vec<_> = fs::read_dir(path)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .collect();
    paths.sort();
    paths
}
pub fn atomic_json(path: &Path, value: &Value) -> Result<()> {
    let directory = path
        .parent()
        .ok_or_else(|| Error("missing parent directory".into()))?;
    fs::create_dir_all(directory)?;
    let temporary = directory.join(format!(
        "{}.{}.tmp",
        path.file_name().unwrap().to_string_lossy(),
        uuid()?
    ));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(&temporary)?;
        file.write_all(&serde_json::to_vec(value)?)?;
        file.sync_all()?;
        fs::rename(&temporary, path)?;
        File::open(directory)?.sync_all()?;
        Ok(())
    })();
    let _ = fs::remove_file(temporary);
    result
}
pub fn bounded_json(path: &Path, limit: u64) -> Result<Value> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC)
        .open(path)?;
    if !file.metadata()?.is_file() {
        return error("Expected a regular JSON file");
    }
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return error("JSON document exceeds its limit");
    }
    Ok(serde_json::from_slice(&bytes)?)
}
pub fn row_json(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let mut result = serde_json::Map::new();
    for (i, name) in row.as_ref().column_names().enumerate() {
        use rusqlite::types::ValueRef;
        let value = match row.get_ref(i)? {
            ValueRef::Null => Value::Null,
            ValueRef::Integer(v) => json!(v),
            ValueRef::Real(v) => json!(v),
            ValueRef::Text(v) => json!(String::from_utf8_lossy(v)),
            ValueRef::Blob(_) => {
                return Err(rusqlite::Error::InvalidColumnType(
                    i,
                    name.to_string(),
                    rusqlite::types::Type::Blob,
                ));
            }
        };
        result.insert(name.into(), value);
    }
    Ok(Value::Object(result))
}
pub fn query(
    db: &rusqlite::Connection,
    sql: &str,
    args: &[rusqlite::types::Value],
) -> Result<Vec<Value>> {
    Ok(db
        .prepare(sql)?
        .query_map(rusqlite::params_from_iter(args), row_json)?
        .collect::<rusqlite::Result<Vec<_>>>()?)
}
pub fn visit_rows(
    db: &rusqlite::Connection,
    sql: &str,
    args: &[rusqlite::types::Value],
    mut visit: impl FnMut(Value) -> Result<()>,
) -> Result<()> {
    let mut statement = db.prepare(sql)?;
    let mut rows = statement.query(rusqlite::params_from_iter(args))?;
    while let Some(row) = rows.next()? {
        visit(row_json(row)?)?;
    }
    Ok(())
}
pub fn is_deck_hwmon_name(name: &str) -> bool {
    matches!(name.trim(), "steamdeck_hwmon" | "jupiter")
}
pub fn deck_hwmon(sys: &Path) -> Result<std::path::PathBuf> {
    let matches: Vec<_> = children(sys.join("class/hwmon"))
        .into_iter()
        .filter(|p| fs::read_to_string(p.join("name")).is_ok_and(|s| is_deck_hwmon_name(&s)))
        .collect();
    if matches.len() != 1 {
        return error("Steam Deck interface is missing or ambiguous");
    }
    Ok(fs::canonicalize(&matches[0])?)
}
pub fn set_busy_timeout(db: &rusqlite::Connection, timeout: std::time::Duration) -> Result<()> {
    let ms = timeout
        .as_millis()
        .min(libc::c_int::MAX as u128) as libc::c_int;
    // SAFETY: db.handle() is a valid open sqlite3* for the duration of this synchronous call.
    // Calling sqlite3_busy_timeout directly avoids pulling in sqlite3_set_clientdata (SQLite 3.44+)
    // so the binary runs on SteamOS 3.5+ (SQLite 3.42.0).
    let rc = unsafe { rusqlite::ffi::sqlite3_busy_timeout(db.handle(), ms) };
    if rc != rusqlite::ffi::SQLITE_OK {
        return error(format!("sqlite3_busy_timeout failed with code {rc}"));
    }
    Ok(())
}
pub fn sql_value(v: &Value) -> rusqlite::types::Value {
    use rusqlite::types::Value as S;
    match v {
        Value::Null => S::Null,
        Value::String(s) => S::Text(s.clone()),
        Value::Bool(b) => S::Integer(i64::from(*b)),
        _ => v
            .as_i64()
            .map(S::Integer)
            .unwrap_or_else(|| num(v).map(S::Real).unwrap_or(S::Null)),
    }
}
