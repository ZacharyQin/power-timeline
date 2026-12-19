//! Signed multi-source updater with domestic CDN fallback, Ed25519 + SHA-256 verification, and atomic rollback.
use crate::{
    ed25519, system,
    util::{self, Error, Result, error},
};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

pub const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const CHECK_INTERVAL_SECONDS: f64 = 86_400.0;
const MANIFEST_TIMEOUT_SECS: u64 = 4;
const ASSET_TIMEOUT_SECS: u64 = 25;
const MAX_MANIFEST_BYTES: usize = 256 * 1024;
const MAX_SIG_BYTES: usize = 512;
const MAX_ARCHIVE_BYTES: usize = 32 * 1024 * 1024;

/// Production Ed25519 public key (32 bytes, hex: 7d52eb274e6b47cea709114441fec334af38947d6ab35eea0f4f91e02842fd8d).
pub const RELEASE_PUBLIC_KEY: [u8; 32] = [
    0x7d, 0x52, 0xeb, 0x27, 0x4e, 0x6b, 0x47, 0xce, 0xa7, 0x09, 0x11, 0x44, 0x41, 0xfe, 0xc3,
    0x34, 0xaf, 0x38, 0x94, 0x7d, 0x6a, 0xb3, 0x5e, 0xea, 0x0f, 0x4f, 0x91, 0xe0, 0x28, 0x42,
    0xfd, 0x8d,
];

pub const DEFAULT_SOURCES: [(&str, &str); 5] = [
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
        "github-releases",
        "https://github.com/ZacharyQin/power-timeline/releases/latest/download",
    ),
];

const GITHUB_RELEASE_BASE: &str =
    "https://github.com/ZacharyQin/power-timeline/releases/download";

pub trait HttpFetcher: Send + Sync {
    fn get(&self, url: &str, timeout: Duration, max_bytes: usize) -> Result<Vec<u8>>;
}

pub struct CurlFetcher;

impl HttpFetcher for CurlFetcher {
    fn get(&self, url: &str, timeout: Duration, max_bytes: usize) -> Result<Vec<u8>> {
        if !is_allowed_url(url) {
            return error("Refusing disallowed update URL");
        }
        let secs = timeout.as_secs().max(1).to_string();
        let args = vec![
            "curl".to_string(),
            "--fail".to_string(),
            "--silent".to_string(),
            "--show-error".to_string(),
            "--location".to_string(),
            "--proto".to_string(),
            "=https".to_string(),
            "--connect-timeout".to_string(),
            secs.clone(),
            "--max-time".to_string(),
            secs,
            "--max-filesize".to_string(),
            max_bytes.to_string(),
            "--user-agent".to_string(),
            format!("power-timeline/{CURRENT_VERSION}"),
            url.to_string(),
        ];
        system::command_bytes(&args, timeout + Duration::from_secs(2), true, max_bytes)
    }
}

pub fn is_allowed_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty()
        || trimmed.len() > 512
        || trimmed.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return false;
    }
    trimmed.starts_with("https://")
}

pub fn validate_mirror_prefix(prefix: &str) -> Result<String> {
    let trimmed = prefix.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if !is_allowed_url(trimmed) {
        return error("Custom mirror prefix must start with https:// and contain no whitespace");
    }
    Ok(trimmed.trim_end_matches('/').to_string())
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct SemVer {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub is_stable: bool,
    pub pre: String,
}

impl SemVer {
    pub fn parse(raw: &str) -> Result<Self> {
        let s = raw.trim().strip_prefix('v').unwrap_or(raw.trim());
        let (core, pre) = match s.split_once('-') {
            Some((c, p)) => (c, p.to_string()),
            None => (s, String::new()),
        };
        let parts: Vec<_> = core.split('.').collect();
        if parts.len() != 3 {
            return error(format!("Invalid SemVer: {raw}"));
        }
        let major = parts[0]
            .parse::<u64>()
            .map_err(|_| Error(format!("Invalid SemVer major: {raw}")))?;
        let minor = parts[1]
            .parse::<u64>()
            .map_err(|_| Error(format!("Invalid SemVer minor: {raw}")))?;
        let patch = parts[2]
            .parse::<u64>()
            .map_err(|_| Error(format!("Invalid SemVer patch: {raw}")))?;
        Ok(Self {
            major,
            minor,
            patch,
            is_stable: pre.is_empty(),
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

#[derive(Clone, Debug)]
pub struct ReleaseManifest {
    pub version: String,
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
        let _ = SemVer::parse(&version)?;
        let asset_name = doc["asset_name"]
            .as_str()
            .ok_or_else(|| Error("Manifest missing asset_name".into()))?
            .trim()
            .to_string();
        if asset_name.is_empty()
            || asset_name.contains('/')
            || asset_name.contains('\\')
            || asset_name.contains("..")
            || !asset_name.ends_with(".zip")
        {
            return error("Manifest asset_name is invalid");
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
        let published_at = doc["published_at"].as_str().unwrap_or("").to_string();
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
                if let Some(url) = item.as_str() {
                    if is_allowed_url(url) {
                        mirrors.push(url.to_string());
                    }
                }
            }
        }
        Ok(Self {
            version,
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
                "{mirror_prefix}/https://github.com/ZacharyQin/power-timeline/releases/latest/download/latest.json"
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
    let tag_url = format!("{GITHUB_RELEASE_BASE}/v{}/{}", manifest.version, manifest.asset_name);
    if !mirror_prefix.is_empty() {
        out.push((
            "custom-mirror".to_string(),
            format!("{mirror_prefix}/{tag_url}"),
        ));
    }
    for (idx, url) in manifest.mirrors.iter().enumerate() {
        out.push((format!("manifest-mirror-{}", idx + 1), url.clone()));
    }
    for (name, base) in DEFAULT_SOURCES {
        if name == "github-releases" {
            out.push((name.to_string(), tag_url.clone()));
        } else {
            out.push((name.to_string(), format!("{base}/{}", manifest.asset_name)));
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
    let _ = system::command(&args, Duration::from_secs(20), true, 4096)?;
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

pub fn atomic_replace_directory(plugin_root: &Path, stage_dir: &Path) -> Result<()> {
    let parent = plugin_root
        .parent()
        .ok_or_else(|| Error("Invalid plugin root directory".into()))?;
    let name = plugin_root
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| Error("Invalid plugin root name".into()))?;
    let backup = parent.join(format!(".{name}.prev"));
    if backup.exists() {
        fs::remove_dir_all(&backup)?;
    }
    fs::rename(plugin_root, &backup)?;
    if let Err(err) = fs::rename(stage_dir, plugin_root) {
        let _ = fs::rename(&backup, plugin_root);
        return Err(Error(format!(
            "Atomic plugin swap failed (rolled back cleanly): {err}"
        )));
    }
    Ok(())
}

struct UpdaterState {
    mirror_prefix: String,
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
    state: Mutex<UpdaterState>,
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
        let config_path = runtime_dir.join("updater-config.json");
        let mirror_prefix = util::bounded_json(&config_path, 4096)
            .ok()
            .and_then(|v| v["mirror_prefix"].as_str().map(str::to_string))
            .and_then(|s| validate_mirror_prefix(&s).ok())
            .unwrap_or_default();

        Self {
            runtime_dir,
            plugin_root,
            current_version,
            public_key,
            fetcher,
            state: Mutex::new(UpdaterState {
                mirror_prefix,
                last_checked_at: None,
                latest: None,
                update_available: false,
                last_error: None,
                installed_version: None,
                restart_required: false,
                last_source: None,
                attempts: Vec::new(),
            }),
        }
    }

    fn snapshot_locked(&self, st: &UpdaterState) -> Value {
        json!({
            "current_version": self.current_version,
            "mirror_prefix": st.mirror_prefix,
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
        fs::create_dir_all(&self.runtime_dir)?;
        util::atomic_json(
            &self.runtime_dir.join("updater-config.json"),
            &json!({"mirror_prefix": cleaned}),
        )?;
        let mut st = self
            .state
            .lock()
            .map_err(|_| Error("Updater lock poisoned".into()))?;
        st.mirror_prefix = cleaned;
        Ok(self.snapshot_locked(&st))
    }

    pub fn check(&self, force: bool, now: f64) -> Result<Value> {
        let mirror_prefix = {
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
            st.mirror_prefix.clone()
        };

        let candidates = manifest_candidates(&mirror_prefix);
        let mut attempts = Vec::new();
        let mut verified: Option<ReleaseManifest> = None;

        for (source_name, url) in candidates {
            let sig_url = format!("{url}.sig");
            let attempt = (|| -> Result<ReleaseManifest> {
                let raw_manifest = self.fetcher.get(
                    &url,
                    Duration::from_secs(MANIFEST_TIMEOUT_SECS),
                    MAX_MANIFEST_BYTES,
                )?;
                let raw_sig = self.fetcher.get(
                    &sig_url,
                    Duration::from_secs(MANIFEST_TIMEOUT_SECS),
                    MAX_SIG_BYTES,
                )?;
                ReleaseManifest::parse_verified(
                    &raw_manifest,
                    &raw_sig,
                    &self.public_key,
                    &source_name,
                )
            })();
            match attempt {
                Ok(manifest) => {
                    attempts.push(json!({"source": source_name, "ok": true}));
                    verified = Some(manifest);
                    break;
                }
                Err(e) => {
                    attempts.push(json!({"source": source_name, "ok": false, "error": e.to_string()}));
                }
            }
        }

        let mut st = self
            .state
            .lock()
            .map_err(|_| Error("Updater lock poisoned".into()))?;
        st.last_checked_at = Some(now);
        st.attempts = attempts;
        match verified {
            Some(manifest) => {
                let newer = is_newer_version(&self.current_version, &manifest.version)?;
                st.last_source = Some(manifest.source_name.clone());
                st.update_available = newer;
                st.latest = Some(manifest);
                st.last_error = None;
            }
            None => {
                st.last_error = Some("All update sources failed or failed signature verification".into());
            }
        }
        Ok(self.snapshot_locked(&st))
    }

    pub fn install(&self, now: f64) -> Result<Value> {
        let (manifest, mirror_prefix) = {
            let st = self
                .state
                .lock()
                .map_err(|_| Error("Updater lock poisoned".into()))?;
            (st.latest.clone(), st.mirror_prefix.clone())
        };
        let manifest = match manifest {
            Some(m) => m,
            None => {
                let _ = self.check(true, now)?;
                let st = self
                    .state
                    .lock()
                    .map_err(|_| Error("Updater lock poisoned".into()))?;
                st.latest
                    .clone()
                    .ok_or_else(|| Error("No verified update manifest available".into()))?
            }
        };
        if !is_newer_version(&self.current_version, &manifest.version)? {
            return error("Already running the latest version");
        }

        let mut download_attempts = Vec::new();
        let mut verified_zip: Option<(String, Vec<u8>)> = None;
        for (source_name, url) in asset_candidates(&manifest, &mirror_prefix) {
            let res = self.fetcher.get(
                &url,
                Duration::from_secs(ASSET_TIMEOUT_SECS),
                MAX_ARCHIVE_BYTES,
            );
            match res {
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

        let parent = self
            .plugin_root
            .parent()
            .ok_or_else(|| Error("Invalid plugin root parent".into()))?;
        let name = self
            .plugin_root
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| Error("Invalid plugin root name".into()))?;
        let stage_dir = parent.join(format!(".{name}.staging-{}", std::process::id()));
        let zip_file = self.runtime_dir.join(format!(".update-{}.zip", manifest.version));
        let _ = fs::remove_dir_all(&stage_dir);
        fs::create_dir_all(&self.runtime_dir)?;
        fs::write(&zip_file, &zip_bytes)?;

        let install_res = (|| -> Result<()> {
            extract_zip_safely(&zip_file, &stage_dir)?;
            smoke_test_binary(&stage_dir, &manifest.version)?;
            atomic_replace_directory(&self.plugin_root, &stage_dir)?;
            Ok(())
        })();
        let _ = fs::remove_file(&zip_file);
        if install_res.is_err() {
            let _ = fs::remove_dir_all(&stage_dir);
            return install_res.map(|_| Value::Null);
        }

        let mut st = self
            .state
            .lock()
            .map_err(|_| Error("Updater lock poisoned".into()))?;
        st.attempts = download_attempts;
        st.last_source = Some(matched_source);
        st.installed_version = Some(manifest.version.clone());
        st.restart_required = true;
        st.update_available = false;
        st.last_error = None;
        Ok(self.snapshot_locked(&st))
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
                std::thread::sleep(Duration::from_millis(450));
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
        let key_path = root.join("test-ed25519.pem");
        let msg_path = root.join("msg.bin");
        let sig_path = root.join("msg.sig");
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

    fn make_valid_plugin_zip(root: &Path, version: &str) -> Vec<u8> {
        let zip_path = root.join("pkg.zip");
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
    fn semver_and_mirror_validation_behave_strictly() {
        assert!(is_newer_version("0.5.2", "0.6.0").unwrap());
        assert!(is_newer_version("0.6.0-rc.1", "0.6.0").unwrap());
        assert!(!is_newer_version("0.6.0", "0.6.0").unwrap());
        assert!(!is_newer_version("0.6.1", "0.6.0").unwrap());
        assert!(SemVer::parse("bad").is_err());

        assert_eq!(validate_mirror_prefix("  ").unwrap(), "");
        assert_eq!(
            validate_mirror_prefix("https://mirror.example.com/").unwrap(),
            "https://mirror.example.com"
        );
        assert!(validate_mirror_prefix("http://insecure.example.com").is_err());
        assert!(validate_mirror_prefix("https://bad host/x").is_err());
    }

    #[test]
    fn signed_manifest_multi_source_fallback_and_atomic_install_succeed() {
        let root = temp_dir("install");
        let runtime = root.join("runtime");
        let plugin_root = root.join("plugins/power-timeline");
        fs::create_dir_all(&runtime).unwrap();
        fs::create_dir_all(&plugin_root).unwrap();
        fs::write(plugin_root.join("marker.old"), "old-version").unwrap();
        fs::write(runtime.join("timeline.sqlite3"), "user-data-untouched").unwrap();

        let zip_bytes = make_valid_plugin_zip(&root, "0.6.1");
        let hash = sha256_hex(&zip_bytes);
        let manifest_bytes = serde_json::to_vec(&json!({
            "version": "0.6.1",
            "published_at": "2026-12-20T00:00:00Z",
            "asset_name": "power-timeline-0.6.1.zip",
            "sha256": hash,
            "size": zip_bytes.len(),
            "notes": {"en": "Auto updater", "zh-cn": "新增自动更新"},
            "mirrors": ["https://mirror-a.example.com/power-timeline-0.6.1.zip"]
        }))
        .unwrap();
        let (pk, sig) = openssl_sign_ed25519(&root, &manifest_bytes);

        let mut responses: HashMap<String, Result<Vec<u8>>> = HashMap::new();
        // First source returns tampered signature -> must be rejected and fall back to second source!
        responses.insert(
            format!("{}/latest.json", DEFAULT_SOURCES[0].1),
            Ok(manifest_bytes.clone()),
        );
        let mut bad_sig = sig.clone();
        bad_sig[0] ^= 0xFF;
        responses.insert(format!("{}/latest.json.sig", DEFAULT_SOURCES[0].1), Ok(bad_sig));

        // Second source returns valid manifest + base64 signature
        responses.insert(
            format!("{}/latest.json", DEFAULT_SOURCES[1].1),
            Ok(manifest_bytes.clone()),
        );
        responses.insert(
            format!("{}/latest.json.sig", DEFAULT_SOURCES[1].1),
            Ok(BASE64.encode(&sig).into_bytes()),
        );

        // First asset mirror returns corrupted bytes -> must fail SHA-256 and fall back!
        let mut bad_zip = zip_bytes.clone();
        bad_zip[0] ^= 0xAA;
        responses.insert(
            "https://mirror-a.example.com/power-timeline-0.6.1.zip".into(),
            Ok(bad_zip),
        );
        responses.insert(
            format!("{}/power-timeline-0.6.1.zip", DEFAULT_SOURCES[0].1),
            Ok(zip_bytes),
        );

        let svc = UpdaterService::with_dependencies(
            runtime.clone(),
            plugin_root.clone(),
            "0.6.0".into(),
            pk,
            Box::new(MockFetcher { responses }),
        );

        let checked = svc.check(true, 1000.0).unwrap();
        assert_eq!(checked["update_available"], true);
        assert_eq!(checked["last_source"], "jsdelivr-gcore");
        assert_eq!(checked["latest"]["version"], "0.6.1");

        // Cached within 24h returns without error
        let cached = svc.check(false, 1100.0).unwrap();
        assert_eq!(cached["update_available"], true);

        // Set custom mirror prefix persists to disk
        let mirrored = svc
            .set_mirror_prefix("https://proxy.example.com/")
            .unwrap();
        assert_eq!(mirrored["mirror_prefix"], "https://proxy.example.com");

        // Install downloads verified ZIP, smoke-tests binary, swaps atomically, leaves runtime data intact
        let installed = svc.install(1200.0).unwrap();
        assert_eq!(installed["installed_version"], "0.6.1");
        assert_eq!(installed["restart_required"], true);
        assert!(plugin_root.join("plugin.json").exists());
        assert!(!plugin_root.join("marker.old").exists());
        assert!(root.join("plugins/.power-timeline.prev/marker.old").exists());
        assert_eq!(
            fs::read_to_string(runtime.join("timeline.sqlite3")).unwrap(),
            "user-data-untouched"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_zip_slip_archive_without_touching_existing_plugin() {
        let root = temp_dir("zipslip");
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
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn handles_all_sources_failed_signature_formats_bad_manifests_and_rollback() {
        let root = temp_dir("edges");
        let runtime = root.join("runtime");
        let plugin_root = root.join("plugins/power-timeline");
        fs::create_dir_all(&runtime).unwrap();
        fs::create_dir_all(&plugin_root).unwrap();
        fs::write(plugin_root.join("keep.txt"), "safe").unwrap();

        // CurlFetcher rejects disallowed URLs without spawning curl
        let curl = CurlFetcher;
        assert!(curl.get("http://insecure.invalid/x", Duration::from_secs(1), 1024).is_err());

        // All sources failing returns structured error
        let svc_empty = UpdaterService::with_dependencies(
            runtime.clone(),
            plugin_root.clone(),
            "0.6.0".into(),
            RELEASE_PUBLIC_KEY,
            Box::new(MockFetcher { responses: HashMap::new() }),
        );
        let res = svc_empty.check(true, 100.0).unwrap();
        assert!(res["last_error"].as_str().is_some());
        assert!(svc_empty.install(101.0).is_err());
        assert!(svc_empty.request_restart().is_err());

        // Hex signature + raw 64-byte signature + invalid signature encodings
        let manifest_ok = serde_json::to_vec(&json!({
            "version": "0.6.0",
            "asset_name": "power-timeline-0.6.0.zip",
            "sha256": "a".repeat(64),
            "size": 100,
            "notes_en": "Up to date"
        }))
        .unwrap();
        let (pk, sig) = openssl_sign_ed25519(&root, &manifest_ok);
        let hex_sig: String = sig.iter().map(|b| format!("{b:02x}")).collect();
        assert!(ReleaseManifest::parse_verified(&manifest_ok, hex_sig.as_bytes(), &pk, "hex").is_ok());
        assert!(ReleaseManifest::parse_verified(&manifest_ok, &sig, &pk, "raw").is_ok());
        assert!(ReleaseManifest::parse_verified(&manifest_ok, b"not-valid-b64!!!", &pk, "bad").is_err());

        // Rejects invalid manifest fields even with valid signature
        for bad_json in [
            json!({"version": "0.6.1", "asset_name": "../bad.zip", "sha256": "a".repeat(64), "size": 10}),
            json!({"version": "0.6.1", "asset_name": "ok.zip", "sha256": "short", "size": 10}),
            json!({"version": "0.6.1", "asset_name": "ok.zip", "sha256": "a".repeat(64), "size": 0}),
        ] {
            let bytes = serde_json::to_vec(&bad_json).unwrap();
            let (pk2, sig2) = openssl_sign_ed25519(&root, &bytes);
            assert!(ReleaseManifest::parse_verified(&bytes, &sig2, &pk2, "bad").is_err());
        }

        // Up-to-date manifest refuses install cleanly
        let mut responses = HashMap::new();
        responses.insert(format!("{}/latest.json", DEFAULT_SOURCES[0].1), Ok(manifest_ok));
        responses.insert(format!("{}/latest.json.sig", DEFAULT_SOURCES[0].1), Ok(sig));
        let svc_same = UpdaterService::with_dependencies(
            runtime.clone(),
            plugin_root.clone(),
            "0.6.0".into(),
            pk,
            Box::new(MockFetcher { responses }),
        );
        let checked = svc_same.check(true, 200.0).unwrap();
        assert_eq!(checked["update_available"], false);
        assert!(svc_same.install(201.0).is_err());

        // Atomic replace rolls back cleanly if stage directory is missing
        let missing_stage = root.join("plugins/does-not-exist");
        assert!(atomic_replace_directory(&plugin_root, &missing_stage).is_err());
        assert_eq!(fs::read_to_string(plugin_root.join("keep.txt")).unwrap(), "safe");

        // Smoke test fails on wrong version binary
        let bad_stage = root.join("bad-stage");
        fs::create_dir_all(bad_stage.join("bin")).unwrap();
        let fake_bin = bad_stage.join("bin/power-timeline-core");
        fs::write(&fake_bin, "#!/bin/sh
echo 'power-timeline-core 0.0.1'
").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&fake_bin, fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert!(smoke_test_binary(&bad_stage, "0.6.1").is_err());

        let _ = fs::remove_dir_all(&root);
    }
}
