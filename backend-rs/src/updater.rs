//! Signed multi-source updater with domestic CDN fallback, strict SemVer anti-rollback,
//! Ed25519 + SHA-256 verification, operation mutex, bounded RPC budget, and atomic rollback.
use crate::{
    ed25519, system,
    util::{self, Error, Result, error},
};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    cmp::Ordering as CmpOrdering,
    fs,
    io::{Read, Write},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

pub const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const CHECK_INTERVAL_SECONDS: f64 = 86_400.0;
const MANIFEST_PER_SOURCE_SECS: u64 = 4;
const ASSET_PER_SOURCE_SECS: u64 = 12;
const CHECK_TOTAL_BUDGET_SECS: u64 = 18;
const INSTALL_TOTAL_BUDGET_SECS: u64 = 28;
const MAX_MANIFEST_BYTES: usize = 256 * 1024;
const MAX_SIG_BYTES: usize = 512;
const MAX_ARCHIVE_BYTES: usize = 32 * 1024 * 1024;
const NATIVE_HANDOFF_TTL_SECS: u64 = 180;
const NATIVE_HANDOFF_MAX_SERVES: usize = 4;

/// Production Ed25519 public key (32 bytes, hex: 7d52eb274e6b47cea709114441fec334af38947d6ab35eea0f4f91e02842fd8d).
pub const RELEASE_PUBLIC_KEY: [u8; 32] = [
    0x7d, 0x52, 0xeb, 0x27, 0x4e, 0x6b, 0x47, 0xce, 0xa7, 0x09, 0x11, 0x44, 0x41, 0xfe, 0xc3,
    0x34, 0xaf, 0x38, 0x94, 0x7d, 0x6a, 0xb3, 0x5e, 0xea, 0x0f, 0x4f, 0x91, 0xe0, 0x28, 0x42,
    0xfd, 0x8d,
];

pub const DEFAULT_SOURCES: [(&str, &str); 6] = [
    (
        "jsdelivr-fastly",
        "https://fastly.jsdelivr.net/gh/ZacharyQin/power-timeline@dist",
    ),
    (
        "jsdelivr-gcore",
        "https://gcore.jsdelivr.net/gh/ZacharyQin/power-timeline@dist",
    ),
    (
        "github-pages",
        "https://zacharyqin.github.io/power-timeline",
    ),
    (
        "jsdelivr-cdn",
        "https://cdn.jsdelivr.net/gh/ZacharyQin/power-timeline@dist",
    ),
    (
        "cloudflare-r2",
        "https://update.192168233.xyz/power-timeline",
    ),
    (
        "github-raw",
        "https://raw.githubusercontent.com/ZacharyQin/power-timeline/dist",
    ),
];

const ALLOWED_MANIFEST_HOSTS: [&str; 8] = [
    "update.192168233.xyz",
    "fastly.jsdelivr.net",
    "gcore.jsdelivr.net",
    "cdn.jsdelivr.net",
    "zacharyqin.github.io",
    "github.com",
    "raw.githubusercontent.com",
    "objects.githubusercontent.com",
];

const GITHUB_RELEASE_BASE: &str =
    "https://github.com/ZacharyQin/power-timeline/releases/download";

pub trait HttpFetcher: Send + Sync {
    fn get(&self, url: &str, timeout: Duration, max_bytes: usize) -> Result<Vec<u8>>;
}

pub struct CurlFetcher;

impl HttpFetcher for CurlFetcher {
    fn get(&self, url: &str, timeout: Duration, max_bytes: usize) -> Result<Vec<u8>> {
        let normalized = normalize_https_url(url)?;
        let secs = timeout.as_secs().max(1).to_string();
        let connect_secs = timeout.as_secs().clamp(1, 4).to_string();
        let args = vec![
            "curl".to_string(),
            "--fail".to_string(),
            "--silent".to_string(),
            "--show-error".to_string(),
            "--location".to_string(),
            "--max-redirs".to_string(),
            "4".to_string(),
            "--proto".to_string(),
            "=https".to_string(),
            "--proto-redir".to_string(),
            "=https".to_string(),
            "--header".to_string(),
            "Cache-Control: no-cache".to_string(),
            "--connect-timeout".to_string(),
            connect_secs,
            "--max-time".to_string(),
            secs,
            "--max-filesize".to_string(),
            max_bytes.to_string(),
            "--user-agent".to_string(),
            format!("power-timeline/{CURRENT_VERSION}"),
            normalized,
        ];
        system::command_bytes(&args, timeout + Duration::from_secs(1), true, max_bytes)
    }
}

fn is_private_or_local_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, _, _] = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || (a == 100 && (64..=127).contains(&b))
                || (a == 192 && b == 0)
        }
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
                || v6.to_ipv4_mapped().is_some_and(|v4| is_private_or_local_ip(IpAddr::V4(v4)))
        }
    }
}

fn extract_https_host(normalized: &str) -> Result<String> {
    let rest = normalized
        .strip_prefix("https://")
        .ok_or_else(|| Error("URL must start with https://".into()))?;
    if rest.is_empty() || rest.contains('#') {
        return error("URL must not be empty or contain fragments");
    }
    let authority = rest.split(['/', '?']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return error("URL authority is invalid or contains userinfo");
    }
    // Reject non-default ports and IPv6 literals targeting private/loopback ranges
    if authority.starts_with('[') {
        let Some(end) = authority.find(']') else {
            return error("Malformed IPv6 host");
        };
        if end + 1 != authority.len() {
            return error("Non-default ports are not permitted in update URLs");
        }
        let inner = &authority[1..end];
        let ip = inner
            .parse::<Ipv6Addr>()
            .map_err(|_| Error("Invalid IPv6 host".into()))?;
        if is_private_or_local_ip(IpAddr::V6(ip)) {
            return error("Private or loopback hosts are not allowed");
        }
        return Ok(authority.to_ascii_lowercase());
    }
    if authority.contains(':') {
        return error("Non-default ports are not permitted in update URLs");
    }
    let host = authority.to_ascii_lowercase();
    if host.is_empty()
        || host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || !host.contains('.')
        || !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.'))
    {
        return error("Disallowed or malformed host");
    }
    if let Ok(ip) = host.parse::<Ipv4Addr>() {
        if is_private_or_local_ip(IpAddr::V4(ip)) {
            return error("Private or loopback IP hosts are not allowed");
        }
    }
    Ok(host)
}

pub fn normalize_https_url(url: &str) -> Result<String> {
    let trimmed = url.trim();
    if trimmed.is_empty()
        || trimmed.len() > 512
        || trimmed.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return error("Invalid update URL");
    }
    let _ = extract_https_host(trimmed)?;
    Ok(trimmed.to_string())
}

pub fn is_allowed_manifest_mirror(url: &str) -> Option<String> {
    let normalized = normalize_https_url(url).ok()?;
    let host = extract_https_host(&normalized).ok()?;
    ALLOWED_MANIFEST_HOSTS
        .contains(&host.as_str())
        .then_some(normalized)
}

pub fn validate_mirror_prefix(prefix: &str) -> Result<String> {
    let trimmed = prefix.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let normalized = normalize_https_url(trimmed)?;
    Ok(normalized.trim_end_matches('/').to_string())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PreId {
    Num(u64),
    Alpha(String),
}

impl Ord for PreId {
    fn cmp(&self, other: &Self) -> CmpOrdering {
        match (self, other) {
            (PreId::Num(a), PreId::Num(b)) => a.cmp(b),
            (PreId::Num(_), PreId::Alpha(_)) => CmpOrdering::Less,
            (PreId::Alpha(_), PreId::Num(_)) => CmpOrdering::Greater,
            (PreId::Alpha(a), PreId::Alpha(b)) => a.cmp(b),
        }
    }
}

impl PartialOrd for PreId {
    fn partial_cmp(&self, other: &Self) -> Option<CmpOrdering> {
        Some(self.cmp(other))
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SemVer {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub pre: Vec<PreId>,
}

impl Ord for SemVer {
    fn cmp(&self, other: &Self) -> CmpOrdering {
        (self.major, self.minor, self.patch)
            .cmp(&(other.major, other.minor, other.patch))
            .then_with(|| match (self.pre.is_empty(), other.pre.is_empty()) {
                (true, true) => CmpOrdering::Equal,
                (true, false) => CmpOrdering::Greater,
                (false, true) => CmpOrdering::Less,
                (false, false) => self.pre.cmp(&other.pre),
            })
    }
}

impl PartialOrd for SemVer {
    fn partial_cmp(&self, other: &Self) -> Option<CmpOrdering> {
        Some(self.cmp(other))
    }
}

impl SemVer {
    pub fn parse(raw: &str) -> Result<Self> {
        let s = raw.trim().strip_prefix('v').unwrap_or(raw.trim());
        if s.is_empty() || s.len() > 64 {
            return error(format!("Invalid SemVer: {raw}"));
        }
        // Strip optional +build metadata after validating its character set
        let without_build = match s.split_once('+') {
            Some((left, build)) => {
                if build.is_empty()
                    || build.split('.').any(|seg| {
                        seg.is_empty()
                            || !seg
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    })
                {
                    return error(format!("Invalid SemVer build metadata: {raw}"));
                }
                left
            }
            None => s,
        };
        let (core, pre_str) = match without_build.split_once('-') {
            Some((c, p)) => (c, Some(p)),
            None => (without_build, None),
        };
        let parts: Vec<_> = core.split('.').collect();
        if parts.len() != 3 {
            return error(format!("Invalid SemVer: {raw}"));
        }
        let parse_num = |seg: &str| -> Result<u64> {
            if seg.is_empty()
                || (seg.len() > 1 && seg.starts_with('0'))
                || !seg.bytes().all(|b| b.is_ascii_digit())
            {
                return error(format!("Invalid SemVer numeric core: {raw}"));
            }
            seg.parse::<u64>()
                .map_err(|_| Error(format!("Invalid SemVer number: {raw}")))
        };
        let major = parse_num(parts[0])?;
        let minor = parse_num(parts[1])?;
        let patch = parse_num(parts[2])?;

        let mut pre = Vec::new();
        if let Some(p) = pre_str {
            if p.is_empty() {
                return error(format!("Empty SemVer prerelease: {raw}"));
            }
            for seg in p.split('.') {
                if seg.is_empty()
                    || !seg
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                {
                    return error(format!("Invalid SemVer prerelease identifier: {raw}"));
                }
                if seg.bytes().all(|b| b.is_ascii_digit()) {
                    if seg.len() > 1 && seg.starts_with('0') {
                        return error(format!("Leading zero in numeric prerelease: {raw}"));
                    }
                    let n = seg
                        .parse::<u64>()
                        .map_err(|_| Error(format!("Prerelease number overflow: {raw}")))?;
                    pre.push(PreId::Num(n));
                } else {
                    pre.push(PreId::Alpha(seg.to_string()));
                }
            }
        }
        Ok(Self {
            major,
            minor,
            patch,
            pre,
        })
    }
}

pub fn is_newer_version(current: &str, candidate: &str) -> Result<bool> {
    Ok(SemVer::parse(candidate)? > SemVer::parse(current)?)
}

fn decode_signature(bytes: &[u8]) -> Result<[u8; 64]> {
    if bytes.len() == 64 {
        let mut sig = [0u8; 64];
        sig.copy_from_slice(bytes);
        return Ok(sig);
    }
    let text = String::from_utf8(bytes.to_vec())
        .map_err(|_| Error("Invalid update signature encoding".into()))?;
    let trimmed = text.trim();
    if trimmed.len() == 128 && trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        let mut sig = [0u8; 64];
        for i in 0..64 {
            sig[i] = u8::from_str_radix(&trimmed[i * 2..i * 2 + 2], 16)
                .map_err(|_| Error("Invalid hex update signature".into()))?;
        }
        return Ok(sig);
    }
    let decoded = BASE64
        .decode(trimmed)
        .map_err(|_| Error("Invalid base64 update signature".into()))?;
    decoded
        .try_into()
        .map_err(|_| Error("Update signature must be 64 bytes".into()))
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn random_op_id() -> String {
    let mut bytes = [0u8; 8];
    if let Ok(mut f) = fs::File::open("/dev/urandom") {
        let _ = f.read_exact(&mut bytes);
    } else {
        bytes = util::now().to_bits().to_le_bytes();
    }
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[derive(Clone, Debug)]
pub struct ReleaseManifest {
    pub version: String,
    pub semver: SemVer,
    pub published_at: String,
    pub asset_name: String,
    pub sha256: String,
    pub size: u64,
    pub notes_en: String,
    pub notes_zh: String,
    pub mirrors: Vec<String>,
    pub source_name: String,
}

impl ReleaseManifest {
    pub fn parse_verified(
        raw_manifest: &[u8],
        raw_sig: &[u8],
        public_key: &[u8; 32],
        source_name: &str,
    ) -> Result<Self> {
        let sig = decode_signature(raw_sig)?;
        if !ed25519::verify(public_key, raw_manifest, &sig) {
            return error("Update manifest Ed25519 signature verification failed");
        }
        let doc: Value = serde_json::from_slice(raw_manifest)?;
        let version = doc["version"]
            .as_str()
            .ok_or_else(|| Error("Manifest missing version".into()))?
            .trim()
            .to_string();
        let semver = SemVer::parse(&version)?;
        if !semver.pre.is_empty() {
            return error("Pre-release update manifests are not eligible on the stable update channel");
        }
        let asset_name = doc["asset_name"]
            .as_str()
            .ok_or_else(|| Error("Manifest missing asset_name".into()))?
            .trim()
            .to_string();
        let expected_asset = format!("power-timeline-{version}.zip");
        if asset_name != expected_asset {
            return error("Manifest asset_name does not match version");
        }
        let sha256 = doc["sha256"]
            .as_str()
            .ok_or_else(|| Error("Manifest missing sha256".into()))?
            .trim()
            .to_ascii_lowercase();
        if sha256.len() != 64 || !sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
            return error("Manifest sha256 is invalid");
        }
        let size = doc["size"]
            .as_u64()
            .filter(|v| *v > 0 && *v <= MAX_ARCHIVE_BYTES as u64)
            .ok_or_else(|| Error("Manifest size is invalid".into()))?;
        let published_at = doc["published_at"].as_str().unwrap_or("").trim().to_string();
        let notes_en = doc["notes"]["en"]
            .as_str()
            .or_else(|| doc["notes_en"].as_str())
            .unwrap_or("")
            .to_string();
        let notes_zh = doc["notes"]["zh-cn"]
            .as_str()
            .or_else(|| doc["notes_zh"].as_str())
            .unwrap_or(&notes_en)
            .to_string();
        let mut mirrors = Vec::new();
        if let Some(list) = doc["mirrors"].as_array() {
            for item in list {
                if let Some(raw_url) = item.as_str() {
                    if let Some(clean) = is_allowed_manifest_mirror(raw_url) {
                        mirrors.push(clean);
                    }
                }
            }
        }
        Ok(Self {
            version,
            semver,
            published_at,
            asset_name,
            sha256,
            size,
            notes_en,
            notes_zh,
            mirrors,
            source_name: source_name.to_string(),
        })
    }

    pub fn to_json(&self) -> Value {
        json!({
            "version": self.version,
            "published_at": self.published_at,
            "asset_name": self.asset_name,
            "sha256": self.sha256,
            "size": self.size,
            "notes": {
                "en": self.notes_en,
                "zh-cn": self.notes_zh,
            },
            "mirrors": self.mirrors,
            "source": self.source_name,
        })
    }
}

fn manifest_candidates(mirror_prefix: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    if !mirror_prefix.is_empty() {
        out.push((
            "custom-mirror".to_string(),
            format!(
                "{mirror_prefix}/https://raw.githubusercontent.com/ZacharyQin/power-timeline/dist/latest.json"
            ),
        ));
    }
    for (name, base) in DEFAULT_SOURCES {
        out.push((name.to_string(), format!("{base}/latest.json")));
    }
    out
}

fn asset_candidates(manifest: &ReleaseManifest, mirror_prefix: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let tag_url = format!(
        "{GITHUB_RELEASE_BASE}/v{}/{}",
        manifest.version, manifest.asset_name
    );
    if !mirror_prefix.is_empty() {
        out.push(("custom-mirror".to_string(), format!("{mirror_prefix}/{tag_url}")));
    }
    let mut seen = std::collections::BTreeSet::new();
    for (idx, url) in manifest.mirrors.iter().enumerate() {
        if seen.insert(url.clone()) {
            out.push((format!("manifest-mirror-{}", idx + 1), url.clone()));
        }
    }
    for (name, base) in DEFAULT_SOURCES {
        let url = if name == "github-raw" {
            tag_url.clone()
        } else {
            format!("{base}/{}", manifest.asset_name)
        };
        if seen.insert(url.clone()) {
            out.push((name.to_string(), url));
        }
    }
    out
}

fn extract_zip_safely(zip_path: &Path, stage_dir: &Path) -> Result<()> {
    let script = r#"
import os, pathlib, sys, zipfile
zip_path = pathlib.Path(sys.argv[1])
stage_dir = pathlib.Path(sys.argv[2]).resolve()
MAX_FILES = 2000
MAX_BYTES = 64 * 1024 * 1024
REQUIRED = ("plugin.json", "main.py", "dist/index.js", "bin/power-timeline-core")

with zipfile.ZipFile(zip_path, "r") as zf:
    if zf.testzip() is not None:
        raise SystemExit("Archive CRC verification failed")
    infos = zf.infolist()
    if len(infos) > MAX_FILES:
        raise SystemExit("Archive contains too many entries")
    total = 0
    names = []
    for info in infos:
        raw = info.filename
        if "\\" in raw or raw.startswith("/") or raw.startswith("~"):
            raise SystemExit(f"Unsafe archive path: {raw}")
        parts = pathlib.PurePosixPath(raw).parts
        if ".." in parts:
            raise SystemExit(f"Path traversal in archive: {raw}")
        mode = (info.external_attr >> 16) & 0o170000
        if mode == 0o120000:
            raise SystemExit(f"Symlink not allowed in archive: {raw}")
        total += info.file_size
        if total > MAX_BYTES:
            raise SystemExit("Archive uncompressed size exceeds 64 MiB limit")
        if not info.is_dir():
            names.append((info, parts))

    top_dirs = {parts[0] for _, parts in names if len(parts) > 1}
    strip_top = len(top_dirs) == 1 and all(len(parts) > 1 for _, parts in names)
    stage_dir.mkdir(parents=True, exist_ok=True)
    for info, parts in names:
        rel_parts = parts[1:] if strip_top else parts
        target = (stage_dir.joinpath(*rel_parts)).resolve()
        if not target.is_relative_to(stage_dir):
            raise SystemExit(f"Escaped extraction path: {info.filename}")
        target.parent.mkdir(parents=True, exist_ok=True)
        with zf.open(info, "r") as src, open(target, "wb") as dst:
            dst.write(src.read())
        unix_mode = (info.external_attr >> 16) & 0o777
        if unix_mode:
            os.chmod(target, unix_mode)

for req in REQUIRED:
    if not (stage_dir / req).is_file():
        raise SystemExit(f"Archive missing required file: {req}")
os.chmod(stage_dir / "bin/power-timeline-core", 0o755)
"#;
    let python = std::env::var("POWER_PYTHON").unwrap_or_else(|_| "python3".to_string());
    let args = vec![
        python,
        "-c".to_string(),
        script.to_string(),
        zip_path.display().to_string(),
        stage_dir.display().to_string(),
    ];
    let _ = system::command(&args, Duration::from_secs(15), true, 4096)?;
    Ok(())
}

fn smoke_test_binary(stage_dir: &Path, expected_version: &str) -> Result<()> {
    let bin = stage_dir.join("bin/power-timeline-core");
    let args = vec![bin.display().to_string(), "--version".to_string()];
    let out = system::command(&args, Duration::from_secs(4), true, 1024)?;
    if !out.contains(expected_version) {
        return error(format!(
            "Updated backend binary version check failed: got '{}', expected '{expected_version}'",
            out.trim()
        ));
    }
    Ok(())
}

pub fn cleanup_stale_plugin_siblings(plugin_root: &Path) {
    let Some(parent) = plugin_root.parent() else {
        return;
    };
    let Some(name) = plugin_root.file_name().and_then(|n| n.to_str()) else {
        return;
    };
    if name.is_empty() || name.starts_with('.') {
        return;
    }
    let prev_prefix = format!(".{name}.prev");
    let stage_prefix = format!(".{name}.staging");
    let Ok(entries) = fs::read_dir(parent) else {
        return;
    };
    for entry in entries.flatten() {
        let fname = entry.file_name();
        let Some(s) = fname.to_str() else {
            continue;
        };
        if s.starts_with(&prev_prefix) || s.starts_with(&stage_prefix) {
            let path = entry.path();
            let _ = fs::remove_file(path.join("plugin.json"));
            let _ = fs::remove_dir_all(&path);
        }
    }
}

fn is_updater_runtime_orphan_name(name: &str) -> bool {
    (name.starts_with(".update-") && name.ends_with(".zip"))
        || name.starts_with(".updater-staging-")
        || name.starts_with(".updater-prev-")
}

pub const UPDATER_INSTALL_LOCK_FILE: &str = ".updater-install.lock";

pub struct StableUpdaterLock(fs::File);

impl Drop for StableUpdaterLock {
    fn drop(&mut self) {
        use std::os::fd::AsRawFd;
        // SAFETY: unlocks our owned descriptor WITHOUT ever unlinking the stable lock inode!
        unsafe {
            libc::flock(self.0.as_raw_fd(), libc::LOCK_UN);
        }
    }
}

/// Acquires an exclusive non-blocking `flock` on the stable `runtime_dir/.updater-install.lock`
/// inode, verifying `fstat(fd) == lstat(path)` after locking so concurrent processes always
/// contend on the exact same live inode. Callers MUST NEVER unlink `.updater-install.lock`.
pub fn acquire_updater_runtime_lock(runtime_dir: &Path) -> Result<StableUpdaterLock> {
    use std::os::fd::AsRawFd;
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};

    let lock_path = runtime_dir.join(UPDATER_INSTALL_LOCK_FILE);
    for _ in 0..4 {
        let file = fs::OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(&lock_path)?;
        // SAFETY: file is an open descriptor owned by this scope.
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        let fd_meta = file.metadata()?;
        if let Ok(path_meta) = fs::symlink_metadata(&lock_path)
            && fd_meta.dev() == path_meta.dev()
            && fd_meta.ino() == path_meta.ino()
        {
            return Ok(StableUpdaterLock(file));
        }
        // Lock path was replaced externally before flock completed; unlock and retry on live inode.
        unsafe {
            libc::flock(file.as_raw_fd(), libc::LOCK_UN);
        }
    }
    error("Failed to bind stable updater runtime lock inode")
}

/// Removes crash-leftover `.update-*.zip`, `.updater-staging-*`, and `.updater-prev-*` entries
/// inside `runtime_dir` when no active updater operation lock (`.updater-install.lock` or in-process
/// `busy` guard) is held. Never unlinks `.updater-install.lock` and never follows symlinks.
pub fn cleanup_stale_runtime_orphans(runtime_dir: &Path, active_busy: bool) {
    if active_busy || !runtime_dir.is_dir() {
        return;
    }
    let Ok(_lock_guard) = acquire_updater_runtime_lock(runtime_dir) else {
        return;
    };
    let Ok(entries) = fs::read_dir(runtime_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let fname = entry.file_name();
        let Some(name) = fname.to_str() else {
            continue;
        };
        if !is_updater_runtime_orphan_name(name) {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || meta.file_type().is_file() {
            let _ = fs::remove_file(&path);
        } else if meta.file_type().is_dir() {
            let _ = fs::remove_file(path.join("plugin.json"));
            let _ = fs::remove_dir_all(&path);
        }
    }
}

fn disarm_and_remove_backup(backup: &Path) {
    // Decky Loader scans all subdirectories of homebrew/plugins including dot-prefixed folders.
    // Remove plugin.json first as defense-in-depth, then delete the backup directory completely.
    let _ = fs::remove_file(backup.join("plugin.json"));
    let _ = fs::remove_dir_all(backup);
}

fn atomic_replace_directory_in(
    plugin_root: &Path,
    stage_dir: &Path,
    backup_root: &Path,
) -> Result<()> {
    let parent = plugin_root
        .parent()
        .ok_or_else(|| Error("Invalid plugin root directory".into()))?;
    let name = plugin_root
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| Error("Invalid plugin root name".into()))?;
    let op_id = random_op_id();
    let preferred_backup = backup_root.join(format!(".updater-prev-{op_id}"));
    let mut backup = preferred_backup;
    if backup.exists() {
        disarm_and_remove_backup(&backup);
    }
    if let Err(first_err) = fs::rename(plugin_root, &backup) {
        if first_err.raw_os_error() == Some(libc::EXDEV) {
            backup = parent.join(format!(".{name}.prev-{op_id}"));
            if backup.exists() {
                disarm_and_remove_backup(&backup);
            }
            fs::rename(plugin_root, &backup)?;
        } else {
            return Err(first_err.into());
        }
    }
    if let Err(err) = fs::rename(stage_dir, plugin_root) {
        let _ = fs::rename(&backup, plugin_root);
        return Err(Error(format!(
            "Atomic plugin swap failed (rolled back cleanly): {err}"
        )));
    }
    disarm_and_remove_backup(&backup);
    cleanup_stale_plugin_siblings(plugin_root);
    Ok(())
}

pub fn atomic_replace_directory(plugin_root: &Path, stage_dir: &Path) -> Result<()> {
    let parent = plugin_root
        .parent()
        .ok_or_else(|| Error("Invalid plugin root directory".into()))?;
    atomic_replace_directory_in(plugin_root, stage_dir, parent)
}

struct OpGuard<'a> {
    busy: &'a AtomicBool,
    state: &'a Mutex<UpdaterState>,
}
impl Drop for OpGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut st) = self.state.lock() {
            st.busy_op = None;
        }
        self.busy.store(false, Ordering::Release);
    }
}

struct NativeHandoffServer {
    stop: Arc<AtomicBool>,
}

impl Drop for NativeHandoffServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}

fn serve_loopback_zip_client(mut stream: TcpStream, expected_path: &str, bytes: &[u8]) -> bool {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1200)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
    let mut buf = [0u8; 2048];
    let Ok(n) = stream.read(&mut buf) else {
        return false;
    };
    let req = String::from_utf8_lossy(&buf[..n]);
    let mut parts = req.lines().next().unwrap_or("").split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_path = parts.next().unwrap_or("");
    let path = raw_path.split('?').next().unwrap_or(raw_path);
    if method != "GET" && method != "HEAD" {
        let resp = "HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        let _ = stream.write_all(resp.as_bytes());
        return false;
    }
    if path != expected_path {
        let resp = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        let _ = stream.write_all(resp.as_bytes());
        return false;
    }
    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/zip\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        bytes.len()
    );
    let _ = stream.write_all(header.as_bytes());
    if method == "GET" {
        let _ = stream.write_all(bytes);
    }
    let _ = stream.flush();
    method == "GET"
}

fn start_loopback_zip_server(
    filename: &str,
    zip_bytes: Vec<u8>,
    ttl_secs: u64,
) -> Result<(String, NativeHandoffServer)> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    listener.set_nonblocking(true)?;
    let port = listener.local_addr()?.port();
    let token = random_op_id();
    let expected_path = format!("/{token}/{filename}");
    let url = format!("http://127.0.0.1:{port}{expected_path}");
    let stop = Arc::new(AtomicBool::new(false));
    let stop_bg = Arc::clone(&stop);
    let payload = Arc::new(zip_bytes);
    let path_bg = expected_path;
    let deadline = Instant::now() + Duration::from_secs(ttl_secs);
    let served = Arc::new(AtomicUsize::new(0));
    std::thread::spawn(move || {
        while !stop_bg.load(Ordering::Acquire)
            && Instant::now() < deadline
            && served.load(Ordering::Acquire) < NATIVE_HANDOFF_MAX_SERVES
        {
            match listener.accept() {
                Ok((stream, _)) => {
                    let payload_c = Arc::clone(&payload);
                    let path_c = path_bg.clone();
                    let served_c = Arc::clone(&served);
                    std::thread::spawn(move || {
                        if serve_loopback_zip_client(stream, &path_c, &payload_c) {
                            served_c.fetch_add(1, Ordering::AcqRel);
                        }
                    });
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(_) => break,
            }
        }
    });
    Ok((url, NativeHandoffServer { stop }))
}

struct UpdaterState {
    mirror_prefix: String,
    highest_seen_version: String,
    busy_op: Option<&'static str>,
    last_checked_at: Option<f64>,
    latest: Option<ReleaseManifest>,
    update_available: bool,
    last_error: Option<String>,
    installed_version: Option<String>,
    restart_required: bool,
    last_source: Option<String>,
    attempts: Vec<Value>,
}

pub struct UpdaterService {
    runtime_dir: PathBuf,
    plugin_root: PathBuf,
    current_version: String,
    public_key: [u8; 32],
    fetcher: Box<dyn HttpFetcher>,
    busy: AtomicBool,
    state: Mutex<UpdaterState>,
    handoff_server: Mutex<Option<NativeHandoffServer>>,
}

impl UpdaterService {
    pub fn new(runtime_dir: PathBuf, plugin_root: PathBuf) -> Self {
        Self::with_dependencies(
            runtime_dir,
            plugin_root,
            CURRENT_VERSION.to_string(),
            RELEASE_PUBLIC_KEY,
            Box::new(CurlFetcher),
        )
    }

    pub fn with_dependencies(
        runtime_dir: PathBuf,
        plugin_root: PathBuf,
        current_version: String,
        public_key: [u8; 32],
        fetcher: Box<dyn HttpFetcher>,
    ) -> Self {
        cleanup_stale_plugin_siblings(&plugin_root);
        cleanup_stale_runtime_orphans(&runtime_dir, false);
        let config_path = runtime_dir.join("updater-config.json");
        let saved = util::bounded_json(&config_path, 4096).ok();
        let mirror_prefix = saved
            .as_ref()
            .and_then(|v| v["mirror_prefix"].as_str())
            .and_then(|s| validate_mirror_prefix(s).ok())
            .unwrap_or_default();
        let persisted_high = saved
            .as_ref()
            .and_then(|v| v["highest_seen_version"].as_str())
            .filter(|s| SemVer::parse(s).is_ok_and(|sv| sv.pre.is_empty()))
            .map(str::to_string);
        let current_is_stable = SemVer::parse(&current_version)
            .map(|sv| sv.pre.is_empty())
            .unwrap_or(false);
        let highest_seen_version = match persisted_high {
            Some(ref h)
                if !current_is_stable
                    || is_newer_version(&current_version, h).unwrap_or(false) =>
            {
                h.clone()
            }
            _ if current_is_stable => current_version.clone(),
            _ => "0.0.0".to_string(),
        };

        Self {
            runtime_dir,
            plugin_root,
            current_version,
            public_key,
            fetcher,
            busy: AtomicBool::new(false),
            state: Mutex::new(UpdaterState {
                mirror_prefix,
                highest_seen_version,
                busy_op: None,
                last_checked_at: None,
                latest: None,
                update_available: false,
                last_error: None,
                installed_version: None,
                restart_required: false,
                last_source: None,
                attempts: Vec::new(),
            }),
            handoff_server: Mutex::new(None),
        }
    }

    fn acquire_op(&self, op: &'static str) -> Result<OpGuard<'_>> {
        if self
            .busy
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return error("Another update check or installation is already in progress");
        }
        if let Ok(mut st) = self.state.lock() {
            st.busy_op = Some(op);
        }
        Ok(OpGuard {
            busy: &self.busy,
            state: &self.state,
        })
    }

    fn persist_config(&self, mirror_prefix: &str, highest_seen_version: &str) -> Result<()> {
        fs::create_dir_all(&self.runtime_dir)?;
        util::atomic_json(
            &self.runtime_dir.join("updater-config.json"),
            &json!({
                "mirror_prefix": mirror_prefix,
                "highest_seen_version": highest_seen_version,
            }),
        )
    }

    fn snapshot_locked(&self, st: &UpdaterState) -> Value {
        json!({
            "current_version": self.current_version,
            "mirror_prefix": st.mirror_prefix,
            "highest_seen_version": st.highest_seen_version,
            "busy": self.busy.load(Ordering::Acquire),
            "busy_op": st.busy_op,
            "last_checked_at": st.last_checked_at,
            "update_available": st.update_available,
            "latest": st.latest.as_ref().map(ReleaseManifest::to_json),
            "last_error": st.last_error,
            "installed_version": st.installed_version,
            "restart_required": st.restart_required,
            "last_source": st.last_source,
            "attempts": st.attempts,
        })
    }

    pub fn status(&self) -> Result<Value> {
        let st = self
            .state
            .lock()
            .map_err(|_| Error("Updater lock poisoned".into()))?;
        Ok(self.snapshot_locked(&st))
    }

    pub fn set_mirror_prefix(&self, prefix: &str) -> Result<Value> {
        let cleaned = validate_mirror_prefix(prefix)?;
        let highest = {
            let st = self
                .state
                .lock()
                .map_err(|_| Error("Updater lock poisoned".into()))?;
            st.highest_seen_version.clone()
        };
        self.persist_config(&cleaned, &highest)?;
        let mut st = self
            .state
            .lock()
            .map_err(|_| Error("Updater lock poisoned".into()))?;
        st.mirror_prefix = cleaned;
        Ok(self.snapshot_locked(&st))
    }

    pub fn check(&self, force: bool, now: f64) -> Result<Value> {
        let guard = self.acquire_op("check")?;
        let _ = self.check_inner(force, now)?;
        drop(guard);
        self.status()
    }

    fn check_inner(&self, force: bool, now: f64) -> Result<Value> {
        let (mirror_prefix, floor_version) = {
            let st = self
                .state
                .lock()
                .map_err(|_| Error("Updater lock poisoned".into()))?;
            if !force
                && st
                    .last_checked_at
                    .is_some_and(|ts| (now - ts).abs() < CHECK_INTERVAL_SECONDS)
                && st.last_error.is_none()
            {
                return Ok(self.snapshot_locked(&st));
            }
            (st.mirror_prefix.clone(), st.highest_seen_version.clone())
        };

        let floor_semver = SemVer::parse(&floor_version)?;
        let deadline = Instant::now() + Duration::from_secs(CHECK_TOTAL_BUDGET_SECS);
        let candidates = manifest_candidates(&mirror_prefix);
        let mut attempts = Vec::new();
        let mut best: Option<ReleaseManifest> = None;

        // Query all reachable sources concurrently within the shared budget and pick the highest
        // verified SemVer so a stale CDN cache cannot mask a newer release while keeping check
        // latency bounded to the slowest single source (~1-4s) instead of sequential sum.
        let results: Vec<(String, Result<ReleaseManifest>)> = std::thread::scope(|scope| {
            let handles: Vec<_> = candidates
                .into_iter()
                .map(|(source_name, url)| {
                    let fetcher = self.fetcher.as_ref();
                    let pubkey = self.public_key;
                    scope.spawn(move || {
                        let remaining = deadline.saturating_duration_since(Instant::now());
                        if remaining < Duration::from_secs(1) {
                            return (source_name, error("budget_exceeded"));
                        }
                        let per_req = remaining.min(Duration::from_secs(MANIFEST_PER_SOURCE_SECS));
                        let sig_url = format!("{url}.sig");
                        let res = (|| -> Result<ReleaseManifest> {
                            let raw_manifest = fetcher.get(&url, per_req, MAX_MANIFEST_BYTES)?;
                            let remaining_sig = deadline.saturating_duration_since(Instant::now());
                            if remaining_sig < Duration::from_millis(500) {
                                return error("budget_exceeded");
                            }
                            let raw_sig = fetcher.get(
                                &sig_url,
                                remaining_sig.min(Duration::from_secs(MANIFEST_PER_SOURCE_SECS)),
                                MAX_SIG_BYTES,
                            )?;
                            ReleaseManifest::parse_verified(
                                &raw_manifest,
                                &raw_sig,
                                &pubkey,
                                &source_name,
                            )
                        })();
                        (source_name, res)
                    })
                })
                .collect();
            handles
                .into_iter()
                .map(|h| {
                    h.join()
                        .unwrap_or_else(|_| ("worker".to_string(), error("check worker panicked")))
                })
                .collect()
        });

        for (source_name, attempt) in results {
            match attempt {
                Ok(manifest) => {
                    let stale = manifest.semver < floor_semver;
                    attempts.push(json!({
                        "source": source_name,
                        "ok": true,
                        "version": manifest.version,
                        "stale": stale,
                    }));
                    if !stale {
                        let replace = match &best {
                            None => true,
                            Some(prev) => manifest.semver > prev.semver,
                        };
                        if replace {
                            best = Some(manifest);
                        }
                    }
                }
                Err(e) => {
                    attempts.push(json!({
                        "source": source_name,
                        "ok": false,
                        "error": e.to_string(),
                    }));
                }
            }
        }

        let mut st = self
            .state
            .lock()
            .map_err(|_| Error("Updater lock poisoned".into()))?;
        st.last_checked_at = Some(now);
        st.attempts = attempts;
        match best {
            Some(manifest) => {
                if manifest.semver > floor_semver {
                    st.highest_seen_version = manifest.version.clone();
                    let _ = self.persist_config(&st.mirror_prefix, &st.highest_seen_version);
                }
                let newer = is_newer_version(&self.current_version, &manifest.version)?;
                st.last_source = Some(manifest.source_name.clone());
                st.update_available = newer;
                st.latest = Some(manifest);
                st.last_error = None;
            }
            None => {
                st.last_error = Some(
                    "All update sources failed, timed out, or returned stale/invalid manifests"
                        .into(),
                );
            }
        }
        Ok(self.snapshot_locked(&st))
    }

    fn download_verified_package(
        &self,
        now: f64,
    ) -> Result<(ReleaseManifest, String, Vec<u8>, Vec<Value>)> {
        let deadline = Instant::now() + Duration::from_secs(INSTALL_TOTAL_BUDGET_SECS);
        let (manifest, mirror_prefix, floor_version) = {
            let st = self
                .state
                .lock()
                .map_err(|_| Error("Updater lock poisoned".into()))?;
            (
                st.latest.clone(),
                st.mirror_prefix.clone(),
                st.highest_seen_version.clone(),
            )
        };
        let manifest = match manifest {
            Some(m) => m,
            None => {
                let _ = self.check_inner(true, now)?;
                let st = self
                    .state
                    .lock()
                    .map_err(|_| Error("Updater lock poisoned".into()))?;
                st.latest
                    .clone()
                    .ok_or_else(|| Error("No verified update manifest available".into()))?
            }
        };
        let floor_semver = SemVer::parse(&floor_version)?;
        if manifest.semver < floor_semver {
            return error("Refusing rollback below highest seen release version");
        }
        if !is_newer_version(&self.current_version, &manifest.version)? {
            return error("Already running the latest version");
        }

        let mut download_attempts = Vec::new();
        let mut verified_zip: Option<(String, Vec<u8>)> = None;
        for (source_name, url) in asset_candidates(&manifest, &mirror_prefix) {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining < Duration::from_secs(2) {
                download_attempts
                    .push(json!({"source": source_name, "ok": false, "error": "budget_exceeded"}));
                break;
            }
            let per_req = remaining.min(Duration::from_secs(ASSET_PER_SOURCE_SECS));
            match self.fetcher.get(&url, per_req, MAX_ARCHIVE_BYTES) {
                Ok(bytes) => {
                    if bytes.len() as u64 != manifest.size {
                        download_attempts.push(json!({
                            "source": source_name,
                            "ok": false,
                            "error": format!("Size mismatch: got {}, expected {}", bytes.len(), manifest.size)
                        }));
                        continue;
                    }
                    let actual_hash = sha256_hex(&bytes);
                    if actual_hash != manifest.sha256 {
                        download_attempts.push(json!({
                            "source": source_name,
                            "ok": false,
                            "error": "SHA-256 verification failed"
                        }));
                        continue;
                    }
                    download_attempts.push(json!({"source": source_name, "ok": true}));
                    verified_zip = Some((source_name, bytes));
                    break;
                }
                Err(e) => {
                    download_attempts.push(json!({
                        "source": source_name,
                        "ok": false,
                        "error": e.to_string()
                    }));
                }
            }
        }

        let Some((matched_source, zip_bytes)) = verified_zip else {
            let mut st = self
                .state
                .lock()
                .map_err(|_| Error("Updater lock poisoned".into()))?;
            st.attempts = download_attempts;
            st.last_error = Some("Failed to download a SHA-256 verified update package".into());
            return error("Failed to download a SHA-256 verified update package");
        };
        Ok((manifest, matched_source, zip_bytes, download_attempts))
    }

    pub fn prepare_native_install(&self, now: f64) -> Result<Value> {
        let _guard = self.acquire_op("install")?;
        let (manifest, matched_source, zip_bytes, download_attempts) =
            self.download_verified_package(now)?;

        // Smoke-test the archive safely inside runtime_dir and delete staging before handing
        // the verified ZIP over loopback to Decky Loader's native single-plugin installer.
        let op_id = random_op_id();
        let stage_dir = self.runtime_dir.join(format!(".updater-staging-{op_id}"));
        let zip_file = self.runtime_dir.join(format!(".update-{op_id}.zip"));
        let _ = fs::remove_dir_all(&stage_dir);
        fs::create_dir_all(&self.runtime_dir)?;
        let disk_lock = acquire_updater_runtime_lock(&self.runtime_dir)
            .map_err(|_| Error("Another updater process holds the runtime staging lock".into()))?;
        fs::write(&zip_file, &zip_bytes)?;
        let verify_res = (|| -> Result<()> {
            extract_zip_safely(&zip_file, &stage_dir)?;
            smoke_test_binary(&stage_dir, &manifest.version)?;
            Ok(())
        })();
        let _ = fs::remove_file(&zip_file);
        let _ = fs::remove_dir_all(&stage_dir);
        drop(disk_lock);
        verify_res?;

        let (url, server) =
            start_loopback_zip_server(&manifest.asset_name, zip_bytes, NATIVE_HANDOFF_TTL_SECS)?;
        if let Ok(mut slot) = self.handoff_server.lock() {
            *slot = Some(server);
        }

        let mut st = self
            .state
            .lock()
            .map_err(|_| Error("Updater lock poisoned".into()))?;
        st.attempts = download_attempts;
        st.last_source = Some(matched_source.clone());
        st.highest_seen_version = manifest.version.clone();
        st.last_error = None;
        let _ = self.persist_config(&st.mirror_prefix, &st.highest_seen_version);
        Ok(json!({
            "url": url,
            "name": "Power Timeline",
            "version": manifest.version,
            "sha256": manifest.sha256,
            "size": manifest.size,
            "source": matched_source,
            "ttl_seconds": NATIVE_HANDOFF_TTL_SECS,
        }))
    }

    pub fn install(&self, now: f64) -> Result<Value> {
        let guard = self.acquire_op("install")?;
        let (manifest, matched_source, zip_bytes, download_attempts) =
            self.download_verified_package(now)?;

        // Keep staging and rollback backups inside runtime_dir (outside homebrew/plugins)
        // so Decky Loader can never scan dot-prefixed backup directories as duplicate plugins.
        let op_id = random_op_id();
        let stage_dir = self.runtime_dir.join(format!(".updater-staging-{op_id}"));
        let zip_file = self.runtime_dir.join(format!(".update-{op_id}.zip"));
        let _ = fs::remove_dir_all(&stage_dir);
        fs::create_dir_all(&self.runtime_dir)?;
        let disk_lock = acquire_updater_runtime_lock(&self.runtime_dir)
            .map_err(|_| Error("Another updater process holds the runtime staging lock".into()))?;
        fs::write(&zip_file, &zip_bytes)?;

        let install_res = (|| -> Result<()> {
            extract_zip_safely(&zip_file, &stage_dir)?;
            smoke_test_binary(&stage_dir, &manifest.version)?;
            atomic_replace_directory_in(&self.plugin_root, &stage_dir, &self.runtime_dir)?;
            Ok(())
        })();
        let _ = fs::remove_file(&zip_file);
        if install_res.is_err() {
            let _ = fs::remove_dir_all(&stage_dir);
            drop(disk_lock);
            return install_res.map(|_| Value::Null);
        }
        drop(disk_lock);

        let mut st = self
            .state
            .lock()
            .map_err(|_| Error("Updater lock poisoned".into()))?;
        st.attempts = download_attempts;
        st.last_source = Some(matched_source);
        st.installed_version = Some(manifest.version.clone());
        st.highest_seen_version = manifest.version.clone();
        st.restart_required = true;
        st.update_available = false;
        st.last_error = None;
        let _ = self.persist_config(&st.mirror_prefix, &st.highest_seen_version);
        drop(st);
        drop(guard);
        self.status()
    }

    pub fn request_restart(&self) -> Result<Value> {
        let st = self
            .state
            .lock()
            .map_err(|_| Error("Updater lock poisoned".into()))?;
        if !st.restart_required {
            return error("No pending installed update requires restart");
        }
        drop(st);
        if !cfg!(feature = "fixture") {
            std::thread::spawn(|| {
                std::thread::sleep(Duration::from_millis(350));
                let _ = system::command(
                    &[
                        "systemctl".into(),
                        "restart".into(),
                        "plugin_loader.service".into(),
                    ],
                    Duration::from_secs(10),
                    false,
                    512,
                );
            });
        }
        Ok(json!({"restarting": true}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Arc;

    struct MockFetcher {
        responses: HashMap<String, Result<Vec<u8>>>,
    }

    impl HttpFetcher for MockFetcher {
        fn get(&self, url: &str, _timeout: Duration, _max_bytes: usize) -> Result<Vec<u8>> {
            match self.responses.get(url) {
                Some(Ok(bytes)) => Ok(bytes.clone()),
                Some(Err(e)) => Err(Error(e.0.clone())),
                None => error(format!("404 mock: {url}")),
            }
        }
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "pt-updater-test-{name}-{}-{}",
            std::process::id(),
            util::now().to_bits()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn openssl_sign_ed25519(root: &Path, message: &[u8]) -> ([u8; 32], Vec<u8>) {
        let key_path = root.join(format!("test-ed25519-{}.pem", random_op_id()));
        let msg_path = root.join(format!("msg-{}.bin", random_op_id()));
        let sig_path = root.join(format!("msg-{}.sig", random_op_id()));
        fs::write(&msg_path, message).unwrap();
        let _ = system::command(
            &[
                "openssl".into(),
                "genpkey".into(),
                "-algorithm".into(),
                "ED25519".into(),
                "-out".into(),
                key_path.display().to_string(),
            ],
            Duration::from_secs(5),
            true,
            1024,
        )
        .unwrap();
        let der = system::command_bytes(
            &[
                "openssl".into(),
                "pkey".into(),
                "-in".into(),
                key_path.display().to_string(),
                "-pubout".into(),
                "-outform".into(),
                "DER".into(),
            ],
            Duration::from_secs(5),
            true,
            1024,
        )
        .unwrap();
        let pk: [u8; 32] = der[der.len() - 32..].try_into().unwrap();
        let _ = system::command(
            &[
                "openssl".into(),
                "pkeyutl".into(),
                "-sign".into(),
                "-inkey".into(),
                key_path.display().to_string(),
                "-rawin".into(),
                "-in".into(),
                msg_path.display().to_string(),
                "-out".into(),
                sig_path.display().to_string(),
            ],
            Duration::from_secs(5),
            true,
            1024,
        )
        .unwrap();
        let sig = fs::read(&sig_path).unwrap();
        (pk, sig)
    }

    fn openssl_sign_with_key(key_path: &Path, root: &Path, message: &[u8]) -> Vec<u8> {
        let msg_path = root.join(format!("m-{}.bin", random_op_id()));
        let sig_path = root.join(format!("m-{}.sig", random_op_id()));
        fs::write(&msg_path, message).unwrap();
        let _ = system::command(
            &[
                "openssl".into(),
                "pkeyutl".into(),
                "-sign".into(),
                "-inkey".into(),
                key_path.display().to_string(),
                "-rawin".into(),
                "-in".into(),
                msg_path.display().to_string(),
                "-out".into(),
                sig_path.display().to_string(),
            ],
            Duration::from_secs(5),
            true,
            1024,
        )
        .unwrap();
        fs::read(&sig_path).unwrap()
    }

    fn make_valid_plugin_zip(root: &Path, version: &str) -> Vec<u8> {
        let zip_path = root.join(format!("pkg-{}.zip", random_op_id()));
        let script = r##"
import sys, zipfile
out, ver = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    zf.writestr("power-timeline/plugin.json", '{"name":"Power Timeline"}')
    zf.writestr("power-timeline/main.py", "# main\n")
    zf.writestr("power-timeline/dist/index.js", "console.log('ok');\n")
    info = zipfile.ZipInfo("power-timeline/bin/power-timeline-core")
    info.external_attr = 0o100755 << 16
    zf.writestr(info, f"#!/bin/sh\necho 'power-timeline-core {ver} protocol=1 release'\n")
"##;
        let _ = system::command(
            &[
                "python3".into(),
                "-c".into(),
                script.into(),
                zip_path.display().to_string(),
                version.into(),
            ],
            Duration::from_secs(5),
            true,
            1024,
        )
        .unwrap();
        fs::read(&zip_path).unwrap()
    }

    #[test]
    fn semver_2_0_and_ssrf_url_validation_behave_strictly() {
        assert!(is_newer_version("0.5.2", "0.6.0").unwrap());
        assert!(is_newer_version("0.6.0-rc.2", "0.6.0-rc.10").unwrap());
        assert!(is_newer_version("0.6.0-rc.10", "0.6.0").unwrap());
        assert!(!is_newer_version("0.6.0+build.1", "0.6.0+build.2").unwrap());
        assert!(!is_newer_version("0.6.1", "0.6.0").unwrap());
        assert!(SemVer::parse("0.6.0-/../../evil").is_err());
        assert!(SemVer::parse("01.0.0").is_err());
        assert!(SemVer::parse("0.6.0-01").is_err());
        assert!(SemVer::parse("0.6.0+").is_err());
        assert!(SemVer::parse("bad").is_err());

        assert_eq!(validate_mirror_prefix("  ").unwrap(), "");
        assert_eq!(
            validate_mirror_prefix("  https://mirror.example.com/  ").unwrap(),
            "https://mirror.example.com"
        );
        assert!(validate_mirror_prefix("http://insecure.example.com").is_err());
        assert!(validate_mirror_prefix("https://127.0.0.1/x").is_err());
        assert!(validate_mirror_prefix("https://localhost/x").is_err());
        assert!(validate_mirror_prefix("https://192.168.1.10/x").is_err());
        assert!(validate_mirror_prefix("https://10.0.0.1/x").is_err());
        assert!(validate_mirror_prefix("https://[::1]/x").is_err());
        assert!(validate_mirror_prefix("https://user@mirror.example.com").is_err());
        assert!(validate_mirror_prefix("https://mirror.example.com:8443").is_err());
        assert!(validate_mirror_prefix("https://mirror.example.com#frag").is_err());
        assert!(is_allowed_manifest_mirror("https://evil.example.com/a.zip").is_none());
        assert!(is_allowed_manifest_mirror(" https://update.192168233.xyz/power-timeline/power-timeline-0.6.6.zip ").is_some());
        assert!(is_allowed_manifest_mirror(" https://fastly.jsdelivr.net/gh/x ").is_some());
        assert_eq!(DEFAULT_SOURCES[0].0, "jsdelivr-fastly");
        assert_eq!(DEFAULT_SOURCES[4].0, "cloudflare-r2");
        assert_eq!(DEFAULT_SOURCES[5].0, "github-raw");
        let order_manifest = ReleaseManifest {
            version: "0.6.6".to_string(),
            semver: SemVer::parse("0.6.6").unwrap(),
            published_at: String::new(),
            asset_name: "power-timeline-0.6.6.zip".to_string(),
            sha256: "a".repeat(64),
            size: 10,
            notes_en: String::new(),
            notes_zh: String::new(),
            mirrors: Vec::new(),
            source_name: "jsdelivr-fastly".to_string(),
        };
        let cand_urls: Vec<String> = asset_candidates(&order_manifest, "")
            .into_iter()
            .map(|(_, u)| u)
            .collect();
        assert_eq!(
            cand_urls,
            vec![
                "https://fastly.jsdelivr.net/gh/ZacharyQin/power-timeline@dist/power-timeline-0.6.6.zip",
                "https://gcore.jsdelivr.net/gh/ZacharyQin/power-timeline@dist/power-timeline-0.6.6.zip",
                "https://zacharyqin.github.io/power-timeline/power-timeline-0.6.6.zip",
                "https://cdn.jsdelivr.net/gh/ZacharyQin/power-timeline@dist/power-timeline-0.6.6.zip",
                "https://update.192168233.xyz/power-timeline/power-timeline-0.6.6.zip",
                "https://github.com/ZacharyQin/power-timeline/releases/download/v0.6.6/power-timeline-0.6.6.zip",
            ]
        );
    }

    #[test]
    fn picks_highest_verified_semver_across_sources_and_blocks_rollback_and_concurrency() {
        let root = temp_dir("highest");
        let runtime = root.join("runtime");
        let plugin_root = root.join("plugins/power-timeline");
        fs::create_dir_all(&runtime).unwrap();
        fs::create_dir_all(&plugin_root).unwrap();
        fs::write(plugin_root.join("marker.old"), "old-version").unwrap();
        fs::write(runtime.join("timeline.sqlite3"), "user-data-untouched").unwrap();

        // Generate one shared signing key
        let key_path = root.join("shared.pem");
        let _ = system::command(
            &[
                "openssl".into(),
                "genpkey".into(),
                "-algorithm".into(),
                "ED25519".into(),
                "-out".into(),
                key_path.display().to_string(),
            ],
            Duration::from_secs(5),
            true,
            1024,
        )
        .unwrap();
        let der = system::command_bytes(
            &[
                "openssl".into(),
                "pkey".into(),
                "-in".into(),
                key_path.display().to_string(),
                "-pubout".into(),
                "-outform".into(),
                "DER".into(),
            ],
            Duration::from_secs(5),
            true,
            1024,
        )
        .unwrap();
        let pk: [u8; 32] = der[der.len() - 32..].try_into().unwrap();

        let zip_062 = make_valid_plugin_zip(&root, "0.6.2");
        let hash_062 = sha256_hex(&zip_062);

        // Source 0 replays an older valid signed 0.6.1 manifest; Source 1 has newer valid 0.6.2
        let m_061 = serde_json::to_vec(&json!({
            "version": "0.6.1",
            "published_at": "2026-12-19T00:00:00Z",
            "asset_name": "power-timeline-0.6.1.zip",
            "sha256": "b".repeat(64),
            "size": 1234,
            "notes": {"en": "Old cached", "zh-cn": "旧缓存"}
        }))
        .unwrap();
        let sig_061 = openssl_sign_with_key(&key_path, &root, &m_061);

        let m_062 = serde_json::to_vec(&json!({
            "version": "0.6.2",
            "published_at": "2026-12-20T00:00:00Z",
            "asset_name": "power-timeline-0.6.2.zip",
            "sha256": hash_062,
            "size": zip_062.len(),
            "notes": {"en": "Latest 0.6.2", "zh-cn": "最新 0.6.2"},
            "mirrors": [
                "https://fastly.jsdelivr.net/gh/ZacharyQin/power-timeline@dist/power-timeline-0.6.2.zip"
            ]
        }))
        .unwrap();
        let sig_062 = openssl_sign_with_key(&key_path, &root, &m_062);

        let mut responses: HashMap<String, Result<Vec<u8>>> = HashMap::new();
        responses.insert(format!("{}/latest.json", DEFAULT_SOURCES[0].1), Ok(m_061.clone()));
        responses.insert(format!("{}/latest.json.sig", DEFAULT_SOURCES[0].1), Ok(sig_061.clone()));
        responses.insert(format!("{}/latest.json", DEFAULT_SOURCES[1].1), Ok(m_062));
        responses.insert(
            format!("{}/latest.json.sig", DEFAULT_SOURCES[1].1),
            Ok(BASE64.encode(&sig_062).into_bytes()),
        );
        // Corrupt first mirror, serve valid bytes on second mirror
        let mut bad_zip = zip_062.clone();
        bad_zip[0] ^= 0xAA;
        responses.insert(
            format!("{}/power-timeline-0.6.2.zip", DEFAULT_SOURCES[0].1),
            Ok(bad_zip),
        );
        responses.insert(
            format!("{}/power-timeline-0.6.2.zip", DEFAULT_SOURCES[1].1),
            Ok(zip_062.clone()),
        );

        let svc = Arc::new(UpdaterService::with_dependencies(
            runtime.clone(),
            plugin_root.clone(),
            "0.6.0".into(),
            pk,
            Box::new(MockFetcher { responses }),
        ));

        let checked = svc.check(true, 1000.0).unwrap();
        assert_eq!(checked["update_available"], true);
        assert_eq!(checked["busy"], false);
        assert_eq!(checked["busy_op"], Value::Null);
        assert_eq!(checked["latest"]["version"], "0.6.2");
        assert_eq!(checked["last_source"], DEFAULT_SOURCES[1].0);
        assert_eq!(checked["highest_seen_version"], "0.6.2");

        // Concurrency guard rejects overlapping operation while busy
        svc.busy.store(true, Ordering::Release);
        assert!(svc.check(true, 1001.0).is_err());
        assert!(svc.install(1001.0).is_err());
        svc.busy.store(false, Ordering::Release);

        // New instance loaded with persisted highest_seen_version=0.6.2 rejects stale 0.6.1 replay
        let mut stale_only = HashMap::new();
        stale_only.insert(format!("{}/latest.json", DEFAULT_SOURCES[0].1), Ok(m_061));
        stale_only.insert(format!("{}/latest.json.sig", DEFAULT_SOURCES[0].1), Ok(sig_061));
        let svc_anti_rollback = UpdaterService::with_dependencies(
            runtime.clone(),
            plugin_root.clone(),
            "0.6.0".into(),
            pk,
            Box::new(MockFetcher { responses: stale_only }),
        );
        let stale_res = svc_anti_rollback.check(true, 1100.0).unwrap();
        assert!(stale_res["last_error"].as_str().is_some());
        assert_eq!(stale_res["update_available"], false);

        // Native Decky handoff serves verified ZIP over loopback 127.0.0.1 and rejects bad path/method
        let handoff = svc.prepare_native_install(1150.0).unwrap();
        let h_url = handoff["url"].as_str().unwrap();
        assert!(h_url.starts_with("http://127.0.0.1:"));
        assert_eq!(handoff["name"], "Power Timeline");
        assert_eq!(handoff["version"], "0.6.2");
        assert_eq!(handoff["sha256"], sha256_hex(&zip_062));
        let rest = h_url.strip_prefix("http://127.0.0.1:").unwrap();
        let (port_s, path_s) = rest.split_once('/').unwrap();
        let port: u16 = port_s.parse().unwrap();
        let mut s_ok = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s_ok.write_all(format!("GET /{path_s} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").as_bytes()).unwrap();
        let mut raw_resp = Vec::new();
        s_ok.read_to_end(&mut raw_resp).unwrap();
        let split_idx = raw_resp.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        assert!(String::from_utf8_lossy(&raw_resp[..split_idx]).starts_with("HTTP/1.1 200 OK"));
        assert_eq!(&raw_resp[split_idx + 4..], zip_062.as_slice());

        let mut s_404 = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s_404.write_all(b"GET /wrong/path.zip HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").unwrap();
        let mut r_404 = String::new();
        s_404.read_to_string(&mut r_404).unwrap();
        assert!(r_404.starts_with("HTTP/1.1 404 Not Found"));

        let mut s_405 = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s_405.write_all(format!("POST /{path_s} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").as_bytes()).unwrap();
        let mut r_405 = String::new();
        s_405.read_to_string(&mut r_405).unwrap();
        assert!(r_405.starts_with("HTTP/1.1 405 Method Not Allowed"));

        // Install 0.6.2 succeeds cleanly and leaves runtime data untouched
        let installed = svc.install(1200.0).unwrap();
        assert_eq!(installed["installed_version"], "0.6.2");
        assert_eq!(installed["restart_required"], true);
        assert_eq!(installed["busy"], false);
        assert_eq!(installed["busy_op"], Value::Null);
        assert!(plugin_root.join("plugin.json").exists());
        assert!(!plugin_root.join("marker.old").exists());
        assert_eq!(
            fs::read_to_string(runtime.join("timeline.sqlite3")).unwrap(),
            "user-data-untouched"
        );
        // P0 regression: plugins parent must contain ONLY power-timeline (no .prev or .staging ghost plugins)
        let sibling_names: Vec<String> = fs::read_dir(plugin_root.parent().unwrap())
            .unwrap()
            .flatten()
            .filter_map(|e| e.file_name().to_str().map(str::to_string))
            .collect();
        assert_eq!(sibling_names, vec!["power-timeline".to_string()]);

        // Startup self-cleanup removes legacy .power-timeline.prev / .staging left by v0.6.0-v0.6.1
        let ghost_prev = plugin_root.parent().unwrap().join(".power-timeline.prev");
        let ghost_stage = plugin_root.parent().unwrap().join(".power-timeline.staging-old");
        let other_plugin = plugin_root.parent().unwrap().join("other-plugin");
        fs::create_dir_all(&ghost_prev).unwrap();
        fs::write(ghost_prev.join("plugin.json"), "{}").unwrap();
        fs::create_dir_all(&ghost_stage).unwrap();
        fs::create_dir_all(&other_plugin).unwrap();
        cleanup_stale_plugin_siblings(&plugin_root);
        assert!(!ghost_prev.exists());
        assert!(!ghost_stage.exists());
        assert!(other_plugin.exists());
        assert!(plugin_root.exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn handles_error_paths_zip_slip_and_atomic_rollback() {
        let root = temp_dir("edges");
        let runtime = root.join("runtime");
        let plugin_root = root.join("plugins/power-timeline");
        fs::create_dir_all(&runtime).unwrap();
        fs::create_dir_all(&plugin_root).unwrap();
        fs::write(plugin_root.join("keep.txt"), "safe").unwrap();

        let curl = CurlFetcher;
        assert!(curl.get("http://insecure.invalid/x", Duration::from_secs(1), 1024).is_err());

        let svc_empty = UpdaterService::with_dependencies(
            runtime.clone(),
            plugin_root.clone(),
            "0.6.0".into(),
            RELEASE_PUBLIC_KEY,
            Box::new(MockFetcher { responses: HashMap::new() }),
        );
        assert!(svc_empty.check(true, 100.0).unwrap()["last_error"].is_string());
        assert!(svc_empty.install(101.0).is_err());
        assert!(svc_empty.request_restart().is_err());

        let m_ok = serde_json::to_vec(&json!({
            "version": "0.6.0",
            "asset_name": "power-timeline-0.6.0.zip",
            "sha256": "a".repeat(64),
            "size": 100,
            "notes_en": "Up to date"
        }))
        .unwrap();
        let (pk, sig) = openssl_sign_ed25519(&root, &m_ok);
        let hex_sig: String = sig.iter().map(|b| format!("{b:02x}")).collect();
        assert!(ReleaseManifest::parse_verified(&m_ok, hex_sig.as_bytes(), &pk, "hex").is_ok());
        assert!(ReleaseManifest::parse_verified(&m_ok, &sig, &pk, "raw").is_ok());
        assert!(ReleaseManifest::parse_verified(&m_ok, b"bad!!!", &pk, "bad").is_err());

        // Zip slip rejected
        let zip_path = root.join("evil.zip");
        let stage = root.join("stage");
        let script = r#"
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as zf:
    zf.writestr("../escape.txt", "pwned")
"#;
        let _ = system::command(
            &[
                "python3".into(),
                "-c".into(),
                script.into(),
                zip_path.display().to_string(),
            ],
            Duration::from_secs(5),
            true,
            1024,
        )
        .unwrap();
        assert!(extract_zip_safely(&zip_path, &stage).is_err());

        // Atomic rollback preserves existing plugin
        assert!(atomic_replace_directory(&plugin_root, &root.join("missing")).is_err());
        assert_eq!(fs::read_to_string(plugin_root.join("keep.txt")).unwrap(), "safe");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn covers_ip_ranges_semver_ordering_and_manifest_rejections() {
        // Private/local/reserved IPv4 & IPv6 rejection + public acceptance
        for bad in [
            "https://100.64.0.1/x",
            "https://169.254.1.1/x",
            "https://172.16.0.1/x",
            "https://192.0.2.1/x",
            "https://0.0.0.0/x",
            "https://[fe80::1]/x",
            "https://[fc00::1]/x",
            "https://[::ffff:127.0.0.1]/x",
            "https://[::1]:443/x",
            "https://[not-ipv6]/x",
            "https://[unclosed",
            "https://singlelabel/x",
            "https://host.local/x",
            "https://sub.localhost/x",
            "https://bad_host.example.com/x",
            "",
        ] {
            assert!(normalize_https_url(bad).is_err(), "expected err for {bad}");
        }
        assert!(normalize_https_url("https://8.8.8.8/ok").is_ok());
        assert!(normalize_https_url("https://[2606:4700:4700::1111]/ok").is_ok());

        // SemVer 2.0 prerelease mixed numeric/alpha ordering
        assert!(is_newer_version("1.0.0-1", "1.0.0-alpha").unwrap());
        assert!(!is_newer_version("1.0.0-alpha", "1.0.0-1").unwrap());
        assert!(is_newer_version("1.0.0-alpha", "1.0.0-beta").unwrap());
        assert!(is_newer_version("1.0.0-alpha.1", "1.0.0-alpha.beta").unwrap());
        assert!(SemVer::parse("").is_err());
        assert!(SemVer::parse("1.2.3-").is_err());
        assert!(SemVer::parse("1.2.3-bad..id").is_err());
        assert!(SemVer::parse("1.2.3+bad..build").is_err());

        // Manifest invalid fields with valid signature
        let root = temp_dir("bad-manifest");
        for bad in [
            json!({"version": "0.7.0-rc.1", "asset_name": "power-timeline-0.7.0-rc.1.zip", "sha256": "a".repeat(64), "size": 10}),
            json!({"version": "0.7.0-beta.1", "asset_name": "power-timeline-0.7.0-beta.1.zip", "sha256": "a".repeat(64), "size": 10}),
            json!({"version": "0.6.1", "asset_name": "wrong.zip", "sha256": "a".repeat(64), "size": 10}),
            json!({"version": "0.6.1", "sha256": "a".repeat(64), "size": 10}),
            json!({"version": "0.6.1", "asset_name": "power-timeline-0.6.1.zip", "size": 10}),
            json!({"version": "0.6.1", "asset_name": "power-timeline-0.6.1.zip", "sha256": "z".repeat(64), "size": 10}),
            json!({"version": "0.6.1", "asset_name": "power-timeline-0.6.1.zip", "sha256": "short", "size": 10}),
            json!({"version": "0.6.1", "asset_name": "power-timeline-0.6.1.zip", "sha256": "a".repeat(64), "size": 0}),
            json!({"version": "0.6.1", "asset_name": "power-timeline-0.6.1.zip", "sha256": "a".repeat(64), "size": MAX_ARCHIVE_BYTES + 1}),
            json!({"version": "0.6.1", "asset_name": "power-timeline-0.6.1.zip", "sha256": "a".repeat(64)}),
            json!({"asset_name": "power-timeline-0.6.1.zip", "sha256": "a".repeat(64), "size": 10}),
        ] {
            let bytes = serde_json::to_vec(&bad).unwrap();
            let (pk, sig) = openssl_sign_ed25519(&root, &bytes);
            assert!(ReleaseManifest::parse_verified(&bytes, &sig, &pk, "t").is_err());
        }
        let ok_flat = serde_json::to_vec(&json!({
            "version": "0.6.1",
            "asset_name": "power-timeline-0.6.1.zip",
            "sha256": "a".repeat(64),
            "size": 10,
            "notes_en": "English note",
            "notes_zh": "中文说明",
            "mirrors": [123, "http://127.0.0.1/bad.zip", "https://fastly.jsdelivr.net/gh/ZacharyQin/power-timeline@dist/power-timeline-0.6.1.zip"],
        })).unwrap();
        let (pk_ok, sig_ok) = openssl_sign_ed25519(&root, &ok_flat);
        let parsed_ok = ReleaseManifest::parse_verified(&ok_flat, &sig_ok, &pk_ok, "t").unwrap();
        assert_eq!(parsed_ok.notes_en, "English note");
        assert_eq!(parsed_ok.notes_zh, "中文说明");
        assert_eq!(parsed_ok.mirrors.len(), 1);

        // RC tester (0.7.0-rc.1) checking stable 0.6.5 sees clean up-to-date status (no false stale error, no downgrade),
        // then upgrades seamlessly once formal 0.7.0 lands on the stable channel.
        let rc_runtime = root.join("rc-runtime");
        let rc_plugin = root.join("rc-plugin");
        fs::create_dir_all(&rc_runtime).unwrap();
        fs::create_dir_all(&rc_plugin).unwrap();
        let m_065 = serde_json::to_vec(&json!({
            "version": "0.6.5",
            "asset_name": "power-timeline-0.6.5.zip",
            "sha256": "a".repeat(64),
            "size": 10,
            "notes_en": "Stable 0.6.5"
        })).unwrap();
        let (pk_065, sig_065) = openssl_sign_ed25519(&root, &m_065);
        let mut rc_map_065 = HashMap::new();
        rc_map_065.insert(format!("{}/latest.json", DEFAULT_SOURCES[0].1), Ok(m_065));
        rc_map_065.insert(format!("{}/latest.json.sig", DEFAULT_SOURCES[0].1), Ok(sig_065));
        let svc_rc = UpdaterService::with_dependencies(
            rc_runtime.clone(),
            rc_plugin.clone(),
            "0.7.0-rc.1".into(),
            pk_065,
            Box::new(MockFetcher { responses: rc_map_065 }),
        );
        let rc_check = svc_rc.check(true, 2000.0).unwrap();
        assert_eq!(rc_check["update_available"], false);
        assert_eq!(rc_check["last_error"], Value::Null);
        assert_eq!(rc_check["highest_seen_version"], "0.6.5");
        assert!(svc_rc.install(2001.0).is_err());

        let m_070 = serde_json::to_vec(&json!({
            "version": "0.7.0",
            "asset_name": "power-timeline-0.7.0.zip",
            "sha256": "b".repeat(64),
            "size": 10,
            "notes_en": "Stable 0.7.0"
        })).unwrap();
        let (pk_070, sig_070) = openssl_sign_ed25519(&root, &m_070);
        let mut rc_map_070 = HashMap::new();
        rc_map_070.insert(format!("{}/latest.json", DEFAULT_SOURCES[0].1), Ok(m_070));
        rc_map_070.insert(format!("{}/latest.json.sig", DEFAULT_SOURCES[0].1), Ok(sig_070));
        let svc_rc_upgrade = UpdaterService::with_dependencies(
            rc_runtime,
            rc_plugin,
            "0.7.0-rc.1".into(),
            pk_070,
            Box::new(MockFetcher { responses: rc_map_070 }),
        );
        let rc_up_check = svc_rc_upgrade.check(true, 3000.0).unwrap();
        assert_eq!(rc_up_check["update_available"], true);
        assert_eq!(rc_up_check["last_error"], Value::Null);
        assert_eq!(rc_up_check["latest"]["version"], "0.7.0");
        assert_eq!(rc_up_check["highest_seen_version"], "0.7.0");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn startup_cleans_crashed_runtime_orphans_unless_active_update_lock_is_held() {
        let root = temp_dir("runtime-orphans");
        let runtime = root.join("runtime");
        let plugin_root = root.join("plugins/power-timeline");
        let outside = root.join("outside-victim");
        fs::create_dir_all(&runtime).unwrap();
        fs::create_dir_all(&plugin_root).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("keep.txt"), "protected").unwrap();

        let orphan_zip = runtime.join(".update-deadbeef.zip");
        let orphan_stage = runtime.join(".updater-staging-deadbeef");
        let orphan_prev = runtime.join(".updater-prev-deadbeef");
        let orphan_link = runtime.join(".updater-staging-symlink");
        let user_db = runtime.join("timeline.sqlite3");
        let user_cfg = runtime.join("updater-config.json");

        fs::write(&orphan_zip, b"stale-zip").unwrap();
        fs::create_dir_all(&orphan_stage).unwrap();
        fs::write(orphan_stage.join("plugin.json"), "{}").unwrap();
        fs::create_dir_all(&orphan_prev).unwrap();
        fs::write(orphan_prev.join("plugin.json"), "{}").unwrap();
        std::os::unix::fs::symlink(&outside, &orphan_link).unwrap();
        fs::write(&user_db, b"sqlite-data").unwrap();
        fs::write(&user_cfg, br#"{"mirror_prefix":"","highest_seen_version":"0.6.5"}"#).unwrap();

        // 1. While active update lock is held, cleanup must NOT delete in-flight staging files
        let held_lock = acquire_updater_runtime_lock(&runtime).unwrap();
        let _svc_locked = UpdaterService::with_dependencies(
            runtime.clone(),
            plugin_root.clone(),
            "0.6.5".into(),
            RELEASE_PUBLIC_KEY,
            Box::new(MockFetcher { responses: HashMap::new() }),
        );
        assert!(orphan_zip.exists());
        assert!(orphan_stage.exists());
        assert!(orphan_prev.exists());

        // Also busy=true skips cleanup
        cleanup_stale_runtime_orphans(&runtime, true);
        assert!(orphan_zip.exists());

        // 2. Once lock is released (simulating startup after crash), UpdaterService sweeps all 3 orphan kinds
        // while keeping the stable `.updater-install.lock` inode intact on disk (never unlinking it!)
        use std::os::unix::fs::MetadataExt;
        let lock_ino_before = fs::symlink_metadata(runtime.join(UPDATER_INSTALL_LOCK_FILE))
            .unwrap()
            .ino();
        drop(held_lock);
        let _svc_unlocked = UpdaterService::with_dependencies(
            runtime.clone(),
            plugin_root.clone(),
            "0.6.5".into(),
            RELEASE_PUBLIC_KEY,
            Box::new(MockFetcher { responses: HashMap::new() }),
        );
        assert!(!orphan_zip.exists());
        assert!(!orphan_stage.exists());
        assert!(!orphan_prev.exists());
        assert!(fs::symlink_metadata(&orphan_link).is_err());
        let lock_ino_after_clean = fs::symlink_metadata(runtime.join(UPDATER_INSTALL_LOCK_FILE))
            .expect("stable updater lock file must NEVER be unlinked after unlock")
            .ino();
        assert_eq!(lock_ino_before, lock_ino_after_clean, "cleaner must contend on and preserve the same lock inode");
        // Outside symlink target and legitimate runtime files remain 100% intact
        assert_eq!(fs::read_to_string(outside.join("keep.txt")).unwrap(), "protected");
        assert_eq!(fs::read(&user_db).unwrap(), b"sqlite-data");
        assert!(user_cfg.exists());

        // 3. P0-3 deterministic A -> B -> A -> cleanup interleaving across BOTH prepare_native_install AND install paths!
        let key_path = root.join("interleave.pem");
        let _ = system::command(
            &[
                "openssl".into(),
                "genpkey".into(),
                "-algorithm".into(),
                "ED25519".into(),
                "-out".into(),
                key_path.display().to_string(),
            ],
            Duration::from_secs(5),
            true,
            1024,
        )
        .unwrap();
        let der = system::command_bytes(
            &[
                "openssl".into(),
                "pkey".into(),
                "-in".into(),
                key_path.display().to_string(),
                "-pubout".into(),
                "-outform".into(),
                "DER".into(),
            ],
            Duration::from_secs(5),
            true,
            1024,
        )
        .unwrap();
        let pk: [u8; 32] = der[der.len() - 32..].try_into().unwrap();
        let zip_070 = make_valid_plugin_zip(&root, "0.7.0");
        let manifest_070 = serde_json::to_vec(&json!({
            "version": "0.7.0",
            "published_at": "2026-12-28T00:00:00Z",
            "asset_name": "power-timeline-0.7.0.zip",
            "sha256": sha256_hex(&zip_070),
            "size": zip_070.len(),
            "notes": {"en": "0.7.0"}
        }))
        .unwrap();
        let sig_070 = openssl_sign_with_key(&key_path, &root, &manifest_070);
        let make_responses = || {
            let mut m: HashMap<String, Result<Vec<u8>>> = HashMap::new();
            m.insert(format!("{}/latest.json", DEFAULT_SOURCES[0].1), Ok(manifest_070.clone()));
            m.insert(format!("{}/latest.json.sig", DEFAULT_SOURCES[0].1), Ok(sig_070.clone()));
            m.insert(format!("{}/power-timeline-0.7.0.zip", DEFAULT_SOURCES[0].1), Ok(zip_070.clone()));
            m
        };

        // Path A1: Process A completes prepare_native_install -> releases lock without unlinking inode;
        // Process B immediately acquires lock & writes in-flight ZIP -> startup cleaner MUST preserve B's ZIP!
        let svc_a1 = UpdaterService::with_dependencies(
            runtime.clone(),
            plugin_root.clone(),
            "0.6.5".into(),
            pk,
            Box::new(MockFetcher { responses: make_responses() }),
        );
        let _ = svc_a1.prepare_native_install(2000.0).unwrap();
        let lock_ino_after_prep = fs::symlink_metadata(runtime.join(UPDATER_INSTALL_LOCK_FILE))
            .expect("prepare_native_install must not unlink lock file")
            .ino();
        assert_eq!(lock_ino_before, lock_ino_after_prep);

        let lock_b1 = acquire_updater_runtime_lock(&runtime).unwrap();
        let b1_zip = runtime.join(".update-b1inflight.zip");
        fs::write(&b1_zip, b"b1-in-flight").unwrap();
        cleanup_stale_runtime_orphans(&runtime, false);
        assert!(b1_zip.exists(), "in-flight ZIP created by B after A's prepare_native_install must survive startup cleanup");
        // Another installer competing while B holds lock fails cleanly without touching B's in-flight ZIP
        let svc_compete = UpdaterService::with_dependencies(
            runtime.clone(),
            plugin_root.clone(),
            "0.6.5".into(),
            pk,
            Box::new(MockFetcher { responses: make_responses() }),
        );
        assert!(svc_compete.install(2005.0).is_err());
        assert!(b1_zip.exists());
        let _ = fs::remove_file(&b1_zip);
        drop(lock_b1);

        // Path A2: Process A completes full install() -> releases lock without unlinking inode;
        // Process B immediately acquires lock & writes in-flight ZIP -> startup cleaner MUST preserve B's ZIP!
        let svc_a2 = UpdaterService::with_dependencies(
            runtime.clone(),
            plugin_root.clone(),
            "0.6.5".into(),
            pk,
            Box::new(MockFetcher { responses: make_responses() }),
        );
        let _ = svc_a2.install(2010.0).unwrap();
        let lock_ino_after_inst = fs::symlink_metadata(runtime.join(UPDATER_INSTALL_LOCK_FILE))
            .expect("install() must not unlink lock file")
            .ino();
        assert_eq!(lock_ino_before, lock_ino_after_inst);

        let lock_b2 = acquire_updater_runtime_lock(&runtime).unwrap();
        let b2_zip = runtime.join(".update-b2inflight.zip");
        fs::write(&b2_zip, b"b2-in-flight").unwrap();
        cleanup_stale_runtime_orphans(&runtime, false);
        assert!(b2_zip.exists(), "in-flight ZIP created by B after A's install() must survive startup cleanup");
        drop(lock_b2);
        cleanup_stale_runtime_orphans(&runtime, false);
        assert!(!b2_zip.exists(), "once B releases lock, crash leftover is swept cleanly");

        let _ = fs::remove_dir_all(&root);
    }
}
