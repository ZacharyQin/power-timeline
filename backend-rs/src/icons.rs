use crate::{
    games::shortcut_strings,
    system,
    util::{self, Error, Result, error},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    io::Read,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    time::Duration,
};

pub const MAX_ICON_BYTES: usize = 8 * 1024 * 1024;
fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
pub fn identity(app: &str, account: &str) -> Result<(String, String)> {
    let mut result = Vec::new();
    for value in [app, account] {
        if value.is_empty() || value.len() > 10 || !value.bytes().all(|b| b.is_ascii_digit()) {
            return error("game and account must be unsigned AppIDs");
        }
        let value = value
            .parse::<u32>()
            .map_err(|_| Error("game or account is out of range".into()))?;
        if value == 0 {
            return error("game or account is out of range");
        }
        result.push(value.to_string());
    }
    Ok((result.remove(0), result.remove(0)))
}
pub fn mime(data: &[u8]) -> Option<&'static str> {
    if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if data.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if data.starts_with(b"\0\0\x01\0") {
        Some("image/x-icon")
    } else if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if data
        .windows(5)
        .any(|p| &p[..4] == b"<svg" && (p[4] == b'>' || p[4].is_ascii_whitespace()))
    {
        Some("image/svg+xml")
    } else if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else {
        None
    }
}
fn data_source(data: &[u8], mime: &str) -> String {
    format!("data:{mime};base64,{}", STANDARD.encode(data))
}
fn mtime(info: &fs::Metadata) -> i128 {
    info.mtime() as i128 * 1_000_000_000 + info.mtime_nsec() as i128
}
fn ctime(info: &fs::Metadata) -> i128 {
    info.ctime() as i128 * 1_000_000_000 + info.ctime_nsec() as i128
}
struct IconFile {
    version: String,
    data: Option<Vec<u8>>,
    mime: Option<&'static str>,
    modified: i128,
}
struct Source<'a> {
    scheme: &'a str,
    authority: &'a str,
    host: String,
    path: &'a str,
    query: &'a str,
    fragment: &'a str,
    credentials: bool,
    port: bool,
}
fn source_parts(source: &str) -> Source<'_> {
    let (without_fragment, fragment) = source.split_once('#').unwrap_or((source, ""));
    let (base, query) = without_fragment
        .split_once('?')
        .unwrap_or((without_fragment, ""));
    let (scheme, tail) = if let Some((scheme, tail)) = base.split_once("://") {
        (scheme, Some(tail))
    } else if let Some(tail) = base.strip_prefix("//") {
        ("", Some(tail))
    } else {
        ("", None)
    };
    let (authority, path) = match tail {
        Some(tail) => tail
            .find('/')
            .map(|i| (&tail[..i], &tail[i..]))
            .unwrap_or((tail, "")),
        None => ("", base),
    };
    let hostpart = authority.rsplit('@').next().unwrap_or("");
    let host = hostpart
        .split(':')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    Source {
        scheme,
        authority,
        host,
        path,
        query,
        fragment,
        credentials: authority.contains('@'),
        port: hostpart.contains(':'),
    }
}
fn native_url(source: &Source<'_>, app: &str) -> Result<String> {
    let path = source.path;
    let tail = path
        .strip_prefix("/steamcommunity/public/images/apps/")
        .map(|p| ("steamcommunity/public", p))
        .or_else(|| {
            path.strip_prefix("/community_assets/images/apps/")
                .map(|p| ("community_assets", p))
        });
    let Some((prefix, tail)) = tail else {
        return error("unsupported game icon source");
    };
    let (id, file) = tail
        .split_once('/')
        .ok_or_else(|| Error("unsupported game icon source".into()))?;
    let (hash, extension) = file
        .split_once('.')
        .ok_or_else(|| Error("unsupported game icon source".into()))?;
    if id != app
        || hash.len() != 40
        || !hash.bytes().all(|b| b.is_ascii_hexdigit())
        || !["jpg", "png"].contains(&extension)
        || !["http", "https"]
            .iter()
            .any(|s| source.scheme.eq_ignore_ascii_case(s))
        || source.credentials
        || source.port
        || !source.query.is_empty()
        || !source.fragment.is_empty()
        || !(source.host.ends_with(".steamstatic.com")
            || ["media.steampowered.com", "steamcdn-a.akamaihd.net"]
                .contains(&source.host.as_str()))
    {
        return error("unsupported game icon source");
    }
    Ok(format!(
        "https://cdn.akamai.steamstatic.com/{prefix}/images/apps/{app}/{}.{extension}",
        hash.to_ascii_lowercase()
    ))
}
#[derive(Clone)]
pub struct GameIcons {
    root: PathBuf,
    player_uid: Option<u32>,
    pub cache_path: Option<PathBuf>,
    shortcuts: BTreeMap<String, ((i64, i64, u64), BTreeMap<String, String>)>,
}
impl GameIcons {
    pub fn new(steam: &Path, cache: Option<&Path>) -> Self {
        Self {
            root: steam.into(),
            player_uid: fs::metadata(steam).ok().map(|m| m.uid()),
            cache_path: cache.map(|d| d.join("game-icons.sqlite3")),
            shortcuts: BTreeMap::new(),
        }
    }
    fn shortcut_icon(&mut self, account: &str, app: &str) -> Option<String> {
        let path = self
            .root
            .join("userdata")
            .join(account)
            .join("config/shortcuts.vdf");
        let result: Result<()> = (|| {
            let info = fs::metadata(&path)?;
            let signature = (info.mtime(), info.mtime_nsec(), info.len());
            if self
                .shortcuts
                .get(account)
                .is_none_or(|(s, _)| *s != signature)
            {
                let names = shortcut_strings(&fs::read(path)?, b"icon")?;
                self.shortcuts.insert(account.into(), (signature, names));
            }
            Ok(())
        })();
        let _ = result;
        self.shortcuts
            .get(account)
            .and_then(|(_, names)| names.get(app))
            .cloned()
    }
    fn file(&self, path: &Path, revision: Option<&str>) -> Result<Option<IconFile>> {
        if !fs::metadata(path)?.is_file() {
            return Ok(None);
        }
        let mut file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NONBLOCK | libc::O_CLOEXEC)
            .open(path)?;
        let info = file.metadata()?;
        if !info.is_file()
            || info.len() == 0
            || info.len() > MAX_ICON_BYTES as u64
            || (Some(info.uid()) != self.player_uid && info.mode() & 4 == 0)
        {
            return Ok(None);
        }
        let version = digest(
            format!(
                "{}:{}:{}:{}:{}",
                path.display(),
                info.ino(),
                mtime(&info),
                ctime(&info),
                info.len()
            )
            .as_bytes(),
        );
        if Some(version.as_str()) == revision {
            return Ok(Some(IconFile {
                version,
                data: None,
                mime: None,
                modified: mtime(&info),
            }));
        }
        let mut data = Vec::new();
        Read::by_ref(&mut file)
            .take(MAX_ICON_BYTES as u64 + 1)
            .read_to_end(&mut data)?;
        let after = file.metadata()?;
        if data.len() as u64 != info.len()
            || (mtime(&after), ctime(&after), after.len())
                != (mtime(&info), ctime(&info), info.len())
        {
            return Ok(None);
        }
        let kind = mime(&data[..data.len().min(1024)]);
        Ok(kind.map(|mime| IconFile {
            version,
            data: Some(data),
            mime: Some(mime),
            modified: mtime(&info),
        }))
    }
    fn cached(&self, app: &str, account: &str, revision: Option<&str>) -> Result<Option<Value>> {
        let Some(path) = self.cache_path.as_ref().filter(|p| p.exists()) else {
            return Ok(None);
        };
        let db = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        util::set_busy_timeout(&db, Duration::from_millis(100))?;
        let hash:Option<String>=db.query_row("SELECT digest FROM icons WHERE account_id=? AND app_id=? AND length(data) BETWEEN 1 AND ?",params![account,app,MAX_ICON_BYTES as i64],|r|r.get(0)).optional()?;
        let Some(hash) = hash else {
            return Ok(None);
        };
        let version = format!("cache:{hash}");
        if revision == Some(&version) {
            return Ok(Some(json!({"revision":version,"cached":true})));
        }
        let (data, kind): (Vec<u8>, String) = db.query_row(
            "SELECT data,mime FROM icons WHERE account_id=? AND app_id=?",
            params![account, app],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if digest(&data) != hash || mime(&data[..data.len().min(1024)]) != Some(kind.as_str()) {
            return error("stored game icon failed integrity verification");
        }
        Ok(Some(
            json!({"revision":version,"source":data_source(&data,&kind),"cached":true}),
        ))
    }
    pub fn read(
        &mut self,
        app: &str,
        account: &str,
        revision: Option<&str>,
        cache_only: bool,
    ) -> Result<Value> {
        let (app, account) = identity(app, account)?;
        if !cache_only {
            let grid = self
                .root
                .join("userdata")
                .join(&account)
                .join("config/grid");
            let mut candidates = Vec::new();
            for extension in ["jpg", "png", "ico", "jpeg", "webp", "gif"] {
                let path = grid.join(format!("{app}_icon.{extension}"));
                if let Ok(info) = fs::metadata(&path) {
                    candidates.push((mtime(&info), path, true));
                }
            }
            candidates.sort_by(|a, b| b.0.cmp(&a.0));
            if let Some(icon) = self.shortcut_icon(&account, &app) {
                let path = PathBuf::from(icon.trim_matches('"'));
                if path.is_absolute() {
                    candidates.insert(0, (0, path, false));
                }
            }
            for (_, path, custom) in candidates {
                if let Ok(Some(file)) = self.file(&path, revision) {
                    let Some(data) = file.data else {
                        return Ok(json!({"revision":file.version}));
                    };
                    let extension = path.extension().and_then(|e| e.to_str()).unwrap_or("");
                    let source = if custom && ["png", "jpg"].contains(&extension) {
                        format!("/customimages/{app}_icon.{extension}?v={}", file.modified)
                    } else {
                        data_source(&data, file.mime.unwrap())
                    };
                    return Ok(json!({"revision":file.version,"source":source}));
                }
            }
        }
        if let Some(cached) = self.cached(&app, &account, revision)? {
            return Ok(cached);
        }
        Ok(if revision == Some("missing") {
            json!({"revision":"missing"})
        } else {
            json!({"revision":"missing","source":null})
        })
    }
    fn source_bytes(&self, source: &str, app: &str, account: &str) -> Result<(Vec<u8>, String)> {
        if let Some(data) = source.strip_prefix("data:") {
            let (kind, encoded) = data
                .split_once(";base64,")
                .ok_or_else(|| Error("icon must be a base64 image".into()))?;
            if !kind.starts_with("image/")
                || kind.len() <= 6
                || !kind[6..]
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".+-".contains(&b))
                || encoded.is_empty()
                || !encoded
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "+/=".contains(c) || c.is_whitespace())
            {
                return error("icon must be a base64 image");
            }
            let encoded: String = encoded.chars().filter(|c| !c.is_whitespace()).collect();
            let data = STANDARD.decode(encoded).map_err(|e| Error(e.to_string()))?;
            let actual = mime(&data[..data.len().min(1024)]);
            let kind = match kind {
                "image/vnd.microsoft.icon" => "image/x-icon",
                "image/jpg" => "image/jpeg",
                kind => kind,
            };
            if actual != Some(kind) {
                return error("icon content does not match its image type");
            }
            return Ok((data, kind.into()));
        }
        let parsed = source_parts(source);
        if let Some(extension) = parsed
            .path
            .strip_prefix(&format!("/customimages/{app}_icon."))
        {
            if ["png", "jpg", "jpeg", "ico", "webp", "gif"].contains(&extension)
                && (parsed.authority.is_empty()
                    || ["steamloopback.host", "localhost", "127.0.0.1"]
                        .contains(&parsed.host.as_str()))
            {
                let path = self
                    .root
                    .join("userdata")
                    .join(account)
                    .join("config/grid")
                    .join(format!("{app}_icon.{extension}"));
                let file = self
                    .file(&path, None)?
                    .ok_or_else(|| Error("selected custom image is unavailable".into()))?;
                return Ok((file.data.unwrap(), file.mime.unwrap().into()));
            }
        }
        let url = native_url(&parsed, app)?;
        let arguments = vec![
            "/usr/bin/curl".into(),
            "--silent".into(),
            "--show-error".into(),
            "--fail".into(),
            "--location".into(),
            "--max-redirs".into(),
            "0".into(),
            "--proto".into(),
            "=https".into(),
            "--proto-redir".into(),
            "=https".into(),
            "--max-time".into(),
            "5".into(),
            "--max-filesize".into(),
            MAX_ICON_BYTES.to_string(),
            "--user-agent".into(),
            "PowerTimeline-IconCache".into(),
            url,
        ];
        let data = download(&arguments)?;
        let kind = mime(&data[..data.len().min(1024)]);
        if !matches!(kind, Some("image/jpeg" | "image/png")) {
            return error("Steam icon response is not an image");
        }
        Ok((data, kind.unwrap().into()))
    }
    pub fn prepare_remember(
        &self,
        app: &str,
        account: &str,
        source: &str,
    ) -> Result<std::result::Result<Value, (String, String, String)>> {
        let (app, account) = identity(app, account)?;
        let path = self
            .cache_path
            .as_ref()
            .ok_or_else(|| Error("persistent game icon cache is unavailable".into()))?;
        if source.is_empty() || source.chars().count() > MAX_ICON_BYTES * 4 / 3 + 2048 {
            return error("icon source exceeds the size limit");
        }
        let key = digest(source.as_bytes());
        fs::create_dir_all(path.parent().unwrap())?;
        let db = Connection::open(path)?;
        util::set_busy_timeout(&db, Duration::from_millis(2000))?;
        let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if ![0, 1].contains(&version) {
            return error("unsupported game icon cache schema version");
        }
        db.execute_batch("PRAGMA synchronous=FULL;CREATE TABLE IF NOT EXISTS icons(account_id TEXT NOT NULL,app_id TEXT NOT NULL,source_key TEXT NOT NULL,digest TEXT NOT NULL,mime TEXT NOT NULL,data BLOB NOT NULL,PRIMARY KEY(account_id,app_id));")?;
        if let Some(previous) = db
            .query_row(
                "SELECT digest FROM icons WHERE account_id=? AND app_id=? AND source_key=?",
                params![account, app, key],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            return Ok(Ok(
                json!({"stored":true,"revision":format!("cache:{previous}")}),
            ));
        }
        Ok(Err((app, account, key)))
    }
    pub fn fetch_source(
        &self,
        source: &str,
        app: &str,
        account: &str,
    ) -> Result<(Vec<u8>, String)> {
        let (data, kind) = self.source_bytes(source, app, account)?;
        if data.is_empty() || data.len() > MAX_ICON_BYTES {
            return error("icon content exceeds the size limit");
        }
        Ok((data, kind))
    }
    pub fn store_remembered(
        &self,
        app: &str,
        account: &str,
        key: &str,
        data: &[u8],
        kind: &str,
    ) -> Result<Value> {
        let path = self
            .cache_path
            .as_ref()
            .ok_or_else(|| Error("persistent game icon cache is unavailable".into()))?;
        fs::create_dir_all(path.parent().unwrap())?;
        let mut db = Connection::open(path)?;
        util::set_busy_timeout(&db, Duration::from_millis(2000))?;
        let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if ![0, 1].contains(&version) {
            return error("unsupported game icon cache schema version");
        }
        db.execute_batch("PRAGMA synchronous=FULL;CREATE TABLE IF NOT EXISTS icons(account_id TEXT NOT NULL,app_id TEXT NOT NULL,source_key TEXT NOT NULL,digest TEXT NOT NULL,mime TEXT NOT NULL,data BLOB NOT NULL,PRIMARY KEY(account_id,app_id));")?;
        let hash = digest(data);
        let tx = db.transaction()?;
        tx.execute("INSERT INTO icons VALUES(?,?,?,?,?,?) ON CONFLICT(account_id,app_id) DO UPDATE SET source_key=excluded.source_key,digest=excluded.digest,mime=excluded.mime,data=excluded.data",params![account,app,key,hash,kind,data])?;
        tx.execute_batch("PRAGMA user_version=1;")?;
        tx.commit()?;
        Ok(json!({"stored":true,"revision":format!("cache:{hash}")}))
    }
    pub fn remember(&mut self, app: &str, account: &str, source: &str) -> Result<Value> {
        let (app, account, key) = match self.prepare_remember(app, account, source)? {
            Ok(hit) => return Ok(hit),
            Err(pending) => pending,
        };
        let (data, kind) = self.fetch_source(source, &app, &account)?;
        self.store_remembered(&app, &account, &key, &data, &kind)
    }
}
fn download(arguments: &[String]) -> Result<Vec<u8>> {
    #[cfg(all(test, feature = "fixture"))]
    if let Some(result) = crate::metadata_parity_tests::download_probe(arguments) {
        return result;
    }
    system::command_bytes(arguments, Duration::from_secs(6), true, MAX_ICON_BYTES + 1)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_source_pins_host_and_identity_without_redirect_capability() {
        let source = "https://media.steampowered.com/steamcommunity/public/images/apps/10/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.jpg";
        assert_eq!(
            native_url(&source_parts(source), "10").unwrap(),
            "https://cdn.akamai.steamstatic.com/steamcommunity/public/images/apps/10/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg"
        );
        for source in [
            source.replace("/10/", "/20/"),
            format!("{source}?query=1"),
            source.replace("media.steampowered.com", "user@media.steampowered.com"),
            source.replace("media.steampowered.com", "evil.example"),
            source.replace("https:", "file:"),
        ] {
            assert!(native_url(&source_parts(&source), "10").is_err());
        }
    }
    #[test]
    fn native_url_rejects_every_identity_authority_and_path_boundary() {
        let hash = "a".repeat(40);
        let good = format!(
            "https://cdn.akamai.steamstatic.com/community_assets/images/apps/10/{hash}.png"
        );
        assert!(native_url(&source_parts(&good), "10").is_ok());
        for bad in [
            good.replace(".png", ".gif"),
            good.replace(&hash, "short"),
            good.replace("/10/", "/11/"),
            format!("{good}#fragment"),
            format!("{good}?query"),
            good.replace("steamstatic.com", "steamstatic.com:443"),
            good.replace("https:", "ftp:"),
            good.replace("/apps/10/", "/apps/10"),
            good.replace("community_assets/images/apps", "other"),
            good.replace(".png", "png"),
            good.replace("https://", "//"),
            good.replace(
                "cdn.akamai.steamstatic.com",
                "evil@cdn.akamai.steamstatic.com",
            ),
        ] {
            assert!(native_url(&source_parts(&bad), "10").is_err(), "{bad}");
        }
        for id in ["4294967296", "10000000000", "0", "", "+1"] {
            assert!(identity("10", id).is_err());
        }
        for data in [b"".as_slice(), b"RIFF", b"<svgx>"] {
            assert_eq!(mime(data), None);
        }
    }
    #[test]
    fn icon_identity_and_magic_are_independent_of_extension() {
        assert_eq!(
            identity("00010", "00001").unwrap(),
            ("10".into(), "1".into())
        );
        for id in ["0", "4294967296", "１２", "-1", ""] {
            assert!(identity(id, "1").is_err());
        }
        assert_eq!(mime(b"<svg xmlns='x'>"), Some("image/svg+xml"));
        assert_eq!(mime(b"<svgscript>"), None);
        assert_eq!(mime(b"\x89PNG\r\n\x1a\n"), Some("image/png"));
    }
}
