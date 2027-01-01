//! Privacy-first version/hardware telemetry heartbeat (Opt-Out with instant ID wipe)
//! and one-click sanitized diagnostics package upload to private Cloudflare R2.
use crate::{
    diagnostics::MinimalHardwareProfile,
    system,
    updater::CURRENT_VERSION,
    util::{self, Error, Result, error, text},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

const GATEWAY_BASE_URL: &str = "https://diag.192168233.xyz";
const TELEMETRY_STATE_FILE: &str = "usage-telemetry.json";
pub const HEARTBEAT_INTERVAL_SECONDS: f64 = 86_400.0;
const HEARTBEAT_TIMEOUT_SECS: u64 = 6;
const DIAG_UPLOAD_TIMEOUT_SECS: u64 = 14;
const MAX_GATEWAY_RESP_BYTES: usize = 4096;
#[cfg(any(test, feature = "fixture"))]
const CODE_ALPHABET: &[u8] = b"23456789ABCDEFGHJKMNPQRSTUVWXYZ";

pub const VALID_DIAG_CATEGORIES: [&str; 6] = [
    "general",
    "power",
    "thermal",
    "hardware",
    "gamepad",
    "storage",
];

pub fn normalize_diag_category(raw: &str) -> &'static str {
    let cleaned = raw.trim().to_ascii_lowercase();
    for candidate in VALID_DIAG_CATEGORIES {
        if cleaned == candidate {
            return candidate;
        }
    }
    "general"
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// Solves a lightweight 12-bit SHA-256 prefix puzzle (`000` hex = ~4096 hashes, < 1 ms).
pub fn solve_pow_12bit(prefix: &str) -> String {
    let mut counter: u64 = 0;
    loop {
        let nonce = format!("{counter:x}");
        let mut hasher = Sha256::new();
        hasher.update(prefix.as_bytes());
        hasher.update(nonce.as_bytes());
        let digest = hasher.finalize();
        if digest[0] == 0 && (digest[1] & 0xf0) == 0 {
            return nonce;
        }
        counter = counter.wrapping_add(1);
    }
}

pub fn generate_random_uuid_v4() -> String {
    let mut bytes = [0u8; 16];
    let mut filled = false;
    if let Ok(mut file) = fs::File::open("/dev/urandom") {
        if file.read_exact(&mut bytes).is_ok() {
            filled = true;
        }
    }
    if !filled {
        let seed = format!("{}:{}", util::now().to_bits(), std::process::id());
        let digest = Sha256::digest(seed.as_bytes());
        bytes.copy_from_slice(&digest[..16]);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0], bytes[1], bytes[2], bytes[3],
        bytes[4], bytes[5],
        bytes[6], bytes[7],
        bytes[8], bytes[9],
        bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
    )
}

pub fn is_valid_uuid_v4(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (idx, &b) in bytes.iter().enumerate() {
        match idx {
            8 | 13 | 18 | 23 => {
                if b != b'-' {
                    return false;
                }
            }
            14 => {
                if b != b'4' {
                    return false;
                }
            }
            19 => {
                if !matches!(b, b'8' | b'9' | b'a' | b'b' | b'A' | b'B') {
                    return false;
                }
            }
            _ => {
                if !b.is_ascii_hexdigit() {
                    return false;
                }
            }
        }
    }
    true
}

fn sanitize_gateway_error(raw: &str) -> String {
    let mut cleaned = raw
        .replace(GATEWAY_BASE_URL, "cloud-gateway")
        .replace("diag.192168233.xyz", "cloud-gateway")
        .replace("192168233.xyz", "cloud-gateway");
    if cleaned.len() > 180 {
        cleaned.truncate(180);
    }
    cleaned.trim().to_string()
}

pub fn classify_updater_error(err: Option<&str>) -> &'static str {
    let Some(raw) = err else {
        return "none";
    };
    let s = raw.trim();
    if s.is_empty() {
        return "none";
    }
    let lower = s.to_ascii_lowercase();
    if lower.contains("ed25519") || lower.contains("signature") || lower.contains("sha256") {
        "signature"
    } else if lower.contains("timed out") || lower.contains("timeout") || lower.contains("budget") {
        "timeout"
    } else if lower.contains("ssl") || lower.contains("tls") || lower.contains("certificate") {
        "tls"
    } else if lower.contains("curl") || lower.contains("resolve") || lower.contains("connect") {
        "network"
    } else {
        "other"
    }
}

pub trait CloudTransport: Send + Sync {
    fn post_json(
        &self,
        path: &str,
        body: &[u8],
        headers: &[(&str, &str)],
        timeout: Duration,
    ) -> Result<Vec<u8>>;
}

pub struct CurlCloudTransport {
    #[allow(dead_code)]
    runtime_dir: PathBuf,
    command_bin: String,
}

impl CurlCloudTransport {
    pub fn new(runtime_dir: PathBuf) -> Self {
        Self {
            runtime_dir,
            command_bin: "curl".to_string(),
        }
    }

    #[cfg(test)]
    fn with_command_bin(runtime_dir: PathBuf, command_bin: String) -> Self {
        Self {
            runtime_dir,
            command_bin,
        }
    }

    fn build_curl_args(&self, path: &str, headers: &[(&str, &str)], timeout: Duration) -> Vec<String> {
        let secs = timeout.as_secs().max(2).to_string();
        let connect_secs = timeout.as_secs().clamp(2, 4).to_string();
        let url = format!("{GATEWAY_BASE_URL}{path}");
        let mut args = vec![
            self.command_bin.clone(),
            "--fail".to_string(),
            "--silent".to_string(),
            "--show-error".to_string(),
            "--proto".to_string(),
            "=https".to_string(),
            "--proto-redir".to_string(),
            "=https".to_string(),
            "--connect-timeout".to_string(),
            connect_secs,
            "--max-time".to_string(),
            secs,
            "--max-filesize".to_string(),
            MAX_GATEWAY_RESP_BYTES.to_string(),
            "--user-agent".to_string(),
            format!("power-timeline/{CURRENT_VERSION}"),
            "--header".to_string(),
            "Content-Type: application/json; charset=utf-8".to_string(),
        ];
        for (k, v) in headers {
            args.push("--header".to_string());
            args.push(format!("{k}: {v}"));
        }
        args.push("--data-binary".to_string());
        args.push("@-".to_string());
        args.push(url);
        args
    }
}

impl CloudTransport for CurlCloudTransport {
    fn post_json(
        &self,
        path: &str,
        body: &[u8],
        headers: &[(&str, &str)],
        timeout: Duration,
    ) -> Result<Vec<u8>> {
        let args = self.build_curl_args(path, headers, timeout);
        system::command_bytes_with_stdin(
            &args,
            Some(body),
            timeout + Duration::from_secs(2),
            true,
            MAX_GATEWAY_RESP_BYTES,
        )
        .map_err(|e| Error(sanitize_gateway_error(&e.0)))
    }
}

/// Deterministic offline transport used exclusively in `fixture` test builds so unit and E2E
/// suites never depend on external network reachability or pollute production telemetry tables.
#[cfg(any(test, feature = "fixture"))]
pub struct FixtureCloudTransport;

#[cfg(any(test, feature = "fixture"))]
impl CloudTransport for FixtureCloudTransport {
    fn post_json(
        &self,
        path: &str,
        body: &[u8],
        headers: &[(&str, &str)],
        _timeout: Duration,
    ) -> Result<Vec<u8>> {
        if path == "/v1/heartbeat" {
            let doc: Value = serde_json::from_slice(body)?;
            let id = text(&doc["install_id"]);
            let ver = text(&doc["version"]);
            let nonce = text(&doc["nonce"]);
            if !is_valid_uuid_v4(id) || ver.is_empty() {
                return error("Invalid heartbeat payload in fixture transport");
            }
            let pow = sha256_hex(format!("pt-hb-v1:{id}:{ver}:{nonce}").as_bytes());
            if !pow.starts_with("000") {
                return error("Invalid heartbeat PoW in fixture transport");
            }
            return Ok(serde_json::to_vec(&json!({
                "ok": true,
                "day": "2026-12-24",
            }))?);
        }
        if path == "/v1/diagnostics" {
            let doc: Value = serde_json::from_slice(body)?;
            if !doc["summary"].is_object() {
                return error("Invalid diagnostics schema in fixture transport");
            }
            let body_sha = sha256_hex(body);
            let nonce = headers
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("X-PT-Nonce"))
                .map(|(_, v)| *v)
                .unwrap_or("");
            let pow = sha256_hex(format!("pt-diag-v1:{body_sha}:{nonce}").as_bytes());
            if !pow.starts_with("000") {
                return error("Invalid diagnostics PoW in fixture transport");
            }
            let digest = Sha256::digest(body);
            let mut chars = String::with_capacity(8);
            for i in 0..8 {
                let idx = (digest[i] as usize) % CODE_ALPHABET.len();
                chars.push(CODE_ALPHABET[idx] as char);
            }
            let code = format!("PT-{}-{}", &chars[..4], &chars[4..8]);
            return Ok(serde_json::to_vec(&json!({
                "ok": true,
                "code": code,
                "expires_at": 1_800_000_000i64,
                "retention_days": 90,
                "deduped": false,
            }))?);
        }
        error("Unknown cloud gateway route")
    }
}

struct TelemetryState {
    enabled: bool,
    install_id: String,
    last_sent_at: Option<f64>,
    last_reported_version: String,
    persisted_on_disk: bool,
}

pub struct CloudGatewayService {
    runtime_dir: PathBuf,
    current_version: String,
    transport: Box<dyn CloudTransport>,
    sending_heartbeat: AtomicBool,
    state: Mutex<TelemetryState>,
}

impl CloudGatewayService {
    pub fn new(runtime_dir: PathBuf) -> Self {
        #[cfg(feature = "fixture")]
        let transport: Box<dyn CloudTransport> = Box::new(FixtureCloudTransport);
        #[cfg(not(feature = "fixture"))]
        let transport: Box<dyn CloudTransport> = Box::new(CurlCloudTransport::new(runtime_dir.clone()));
        Self::with_dependencies(runtime_dir, CURRENT_VERSION.to_string(), transport)
    }

    pub fn with_dependencies(
        runtime_dir: PathBuf,
        current_version: String,
        transport: Box<dyn CloudTransport>,
    ) -> Self {
        let st = Self::load_initial_state(&runtime_dir);
        Self {
            runtime_dir,
            current_version,
            transport,
            sending_heartbeat: AtomicBool::new(false),
            state: Mutex::new(st),
        }
    }

    fn state_file_path(&self) -> PathBuf {
        self.runtime_dir.join(TELEMETRY_STATE_FILE)
    }

    fn load_initial_state(runtime_dir: &Path) -> TelemetryState {
        let path = runtime_dir.join(TELEMETRY_STATE_FILE);
        if let Ok(saved) = util::bounded_json(&path, 4096) {
            let enabled = saved["enabled"].as_bool().unwrap_or(true);
            let install_id = if enabled {
                saved["install_id"]
                    .as_str()
                    .filter(|s| is_valid_uuid_v4(s))
                    .map(str::to_ascii_lowercase)
                    .unwrap_or_else(generate_random_uuid_v4)
            } else {
                String::new()
            };
            let last_sent_at = saved["last_sent_at"].as_f64().filter(|v| v.is_finite() && *v > 0.0);
            let last_reported_version = saved["last_reported_version"]
                .as_str()
                .unwrap_or("")
                .trim()
                .to_string();
            TelemetryState {
                enabled,
                install_id,
                last_sent_at,
                last_reported_version,
                persisted_on_disk: true,
            }
        } else {
            // Lazy default (Opt-Out = enabled by default, zero disk write at boot).
            TelemetryState {
                enabled: true,
                install_id: generate_random_uuid_v4(),
                last_sent_at: None,
                last_reported_version: String::new(),
                persisted_on_disk: false,
            }
        }
    }

    fn sync_if_cleared_locked(&self, st: &mut TelemetryState) {
        if st.persisted_on_disk && !self.state_file_path().exists() {
            st.enabled = true;
            st.install_id = generate_random_uuid_v4();
            st.last_sent_at = None;
            st.last_reported_version.clear();
            st.persisted_on_disk = false;
        }
    }

    fn persist_locked(&self, st: &mut TelemetryState) -> Result<()> {
        fs::create_dir_all(&self.runtime_dir)?;
        let doc = if st.enabled {
            json!({
                "enabled": true,
                "install_id": st.install_id,
                "last_sent_at": st.last_sent_at,
                "last_reported_version": st.last_reported_version,
            })
        } else {
            // When opted out, immediately destroy install_id and history on disk.
            json!({
                "enabled": false,
            })
        };
        util::atomic_json(&self.state_file_path(), &doc)?;
        st.persisted_on_disk = true;
        Ok(())
    }

    fn build_sample_payload(
        &self,
        st: &TelemetryState,
        hw: &MinimalHardwareProfile,
        updater_status: &Value,
    ) -> Value {
        let highest_seen = text(&updater_status["highest_seen_version"]);
        let prev_version = if !st.last_reported_version.is_empty()
            && st.last_reported_version != self.current_version
        {
            st.last_reported_version.clone()
        } else if !highest_seen.is_empty() && highest_seen != self.current_version {
            highest_seen.to_string()
        } else {
            String::new()
        };

        let pending_version = if updater_status["update_available"].as_bool() == Some(true) {
            text(&updater_status["latest"]["version"]).to_string()
        } else {
            String::new()
        };

        let raw_source = text(&updater_status["last_source"]);
        let update_source = if raw_source.is_empty() {
            "none".to_string()
        } else if raw_source.starts_with("custom") {
            "custom".to_string()
        } else {
            raw_source.to_string()
        };
        let update_err = classify_updater_error(updater_status["last_error"].as_str());

        json!({
            "schema_ver": 1,
            "install_id": if st.enabled { Value::String(st.install_id.clone()) } else { Value::Null },
            "version": self.current_version,
            "prev_version": prev_version,
            "pending_version": pending_version,
            "update_source": update_source,
            "update_err": update_err,
            "board_vendor": hw.board_vendor,
            "board_name": hw.board_name,
            "product_name": hw.product_name,
            "os_id": hw.os_id,
            "os_ver": hw.os_ver,
            "power_path": hw.power_path,
            "gpu_metrics_kind": hw.gpu_metrics_kind,
            "missing_mask": hw.missing_mask,
        })
    }

    pub fn telemetry_status(
        &self,
        hw: &MinimalHardwareProfile,
        updater_status: &Value,
    ) -> Result<Value> {
        let mut st = self
            .state
            .lock()
            .map_err(|_| Error("Telemetry state lock poisoned".into()))?;
        self.sync_if_cleared_locked(&mut st);
        let sample = self.build_sample_payload(&st, hw, updater_status);
        Ok(json!({
            "enabled": st.enabled,
            "last_sent_at": st.last_sent_at,
            "sample_payload": sample,
        }))
    }

    pub fn set_telemetry_enabled(
        &self,
        enabled: bool,
        hw: &MinimalHardwareProfile,
        updater_status: &Value,
    ) -> Result<Value> {
        let mut st = self
            .state
            .lock()
            .map_err(|_| Error("Telemetry state lock poisoned".into()))?;
        self.sync_if_cleared_locked(&mut st);
        if enabled {
            if !st.enabled || !is_valid_uuid_v4(&st.install_id) {
                st.install_id = generate_random_uuid_v4();
            }
            st.enabled = true;
        } else {
            st.enabled = false;
            st.install_id.clear();
            st.last_sent_at = None;
            st.last_reported_version.clear();
        }
        self.persist_locked(&mut st)?;
        let sample = self.build_sample_payload(&st, hw, updater_status);
        Ok(json!({
            "enabled": st.enabled,
            "last_sent_at": st.last_sent_at,
            "sample_payload": sample,
        }))
    }

    /// Sends an anonymous 24h heartbeat if enabled and due. Silent no-op when disabled, not due,
    /// or already in-flight.
    pub fn maybe_send_heartbeat(
        &self,
        now_unix: f64,
        force: bool,
        hw: &MinimalHardwareProfile,
        updater_status: &Value,
    ) -> Result<bool> {
        if self
            .sending_heartbeat
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return Ok(false);
        }
        struct ResetFlag<'a>(&'a AtomicBool);
        impl Drop for ResetFlag<'_> {
            fn drop(&mut self) {
                self.0.store(false, Ordering::Release);
            }
        }
        let _reset = ResetFlag(&self.sending_heartbeat);

        let (mut payload, install_id) = {
            let mut st = self
                .state
                .lock()
                .map_err(|_| Error("Telemetry state lock poisoned".into()))?;
            self.sync_if_cleared_locked(&mut st);
            if !st.enabled {
                return Ok(false);
            }
            if !force
                && st
                    .last_sent_at
                    .is_some_and(|ts| (now_unix - ts).abs() < HEARTBEAT_INTERVAL_SECONDS)
            {
                return Ok(false);
            }
            if !is_valid_uuid_v4(&st.install_id) {
                st.install_id = generate_random_uuid_v4();
            }
            let sample = self.build_sample_payload(&st, hw, updater_status);
            (sample, st.install_id.clone())
        };

        let nonce = solve_pow_12bit(&format!(
            "pt-hb-v1:{}:{}:",
            install_id, self.current_version
        ));
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("nonce".to_string(), Value::String(nonce));
        }
        let body = serde_json::to_vec(&payload)?;
        let raw_resp = self.transport.post_json(
            "/v1/heartbeat",
            &body,
            &[],
            Duration::from_secs(HEARTBEAT_TIMEOUT_SECS),
        )?;
        let parsed: Value = serde_json::from_slice(&raw_resp)?;
        if parsed["ok"].as_bool() != Some(true) {
            return error("Cloud telemetry heartbeat rejected");
        }

        let mut st = self
            .state
            .lock()
            .map_err(|_| Error("Telemetry state lock poisoned".into()))?;
        if st.enabled && st.install_id == install_id {
            st.last_sent_at = Some(now_unix);
            st.last_reported_version = self.current_version.clone();
            let _ = self.persist_locked(&mut st);
        }
        Ok(true)
    }

    pub fn upload_diagnostic_bytes(
        &self,
        report_json_bytes: &[u8],
        category: &str,
    ) -> Result<Value> {
        let norm_cat = normalize_diag_category(category);
        let body_sha = sha256_hex(report_json_bytes);
        let nonce = solve_pow_12bit(&format!("pt-diag-v1:{body_sha}:"));
        let headers = [("X-PT-Nonce", nonce.as_str()), ("X-PT-Category", norm_cat)];
        let raw_resp = self.transport.post_json(
            "/v1/diagnostics",
            report_json_bytes,
            &headers,
            Duration::from_secs(DIAG_UPLOAD_TIMEOUT_SECS),
        )?;
        let parsed: Value = serde_json::from_slice(&raw_resp)
            .map_err(|_| Error("Invalid response from diagnostic upload service".into()))?;
        if parsed["ok"].as_bool() != Some(true) {
            let reason = parsed["error"].as_str().unwrap_or("upload_rejected");
            return error(format!("Diagnostic upload failed ({reason})"));
        }
        let code = parsed["code"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| Error("Diagnostic upload response missing code".into()))?;
        Ok(json!({
            "code": code,
            "category": norm_cat,
            "expires_at": parsed["expires_at"].as_i64(),
            "retention_days": parsed["retention_days"].as_i64().unwrap_or(90),
            "deduped": parsed["deduped"].as_bool().unwrap_or(false),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    struct MockTransport {
        calls: Arc<Mutex<Vec<(String, Vec<u8>)>>>,
    }

    impl CloudTransport for MockTransport {
        fn post_json(
            &self,
            path: &str,
            body: &[u8],
            headers: &[(&str, &str)],
            timeout: Duration,
        ) -> Result<Vec<u8>> {
            self.calls
                .lock()
                .unwrap()
                .push((path.to_string(), body.to_vec()));
            FixtureCloudTransport.post_json(path, body, headers, timeout)
        }
    }

    fn dummy_hw() -> MinimalHardwareProfile {
        MinimalHardwareProfile {
            board_vendor: "Valve".into(),
            board_name: "Galileo".into(),
            product_name: "Galileo".into(),
            os_id: "steamos".into(),
            os_ver: "3.9.8".into(),
            power_path: "battery_sensor".into(),
            gpu_metrics_kind: "gpu_metrics_v1.3".into(),
            missing_mask: "none".into(),
        }
    }

    #[test]
    fn opt_out_default_wipes_and_rotates_uuid_and_throttles_24h() {
        let dir = std::env::temp_dir().join(format!("pt-cg-test-{}", generate_random_uuid_v4()));
        let calls = Arc::new(Mutex::new(Vec::new()));
        let svc = CloudGatewayService::with_dependencies(
            dir.clone(),
            "0.7.0-rc.2".into(),
            Box::new(MockTransport {
                calls: calls.clone(),
            }),
        );
        let hw = dummy_hw();
        let upd = json!({
            "highest_seen_version": "0.6.6",
            "update_available": false,
            "last_source": "cloudflare-r2",
            "last_error": null,
        });

        // Lazy boot: no disk write before interaction or send
        assert!(!dir.join(TELEMETRY_STATE_FILE).exists());
        let st1 = svc.telemetry_status(&hw, &upd).unwrap();
        assert_eq!(st1["enabled"], true);
        let id1 = st1["sample_payload"]["install_id"].as_str().unwrap().to_string();
        assert!(is_valid_uuid_v4(&id1));
        assert_eq!(st1["sample_payload"]["prev_version"], "0.6.6");

        // First send succeeds; second send within 24h is throttled
        assert!(svc.maybe_send_heartbeat(1_700_000_000.0, false, &hw, &upd).unwrap());
        assert!(!svc.maybe_send_heartbeat(1_700_003_600.0, false, &hw, &upd).unwrap());
        assert_eq!(calls.lock().unwrap().len(), 1);
        assert!(dir.join(TELEMETRY_STATE_FILE).exists());

        // Opt-out wipes install_id on disk and in sample payload
        let off = svc.set_telemetry_enabled(false, &hw, &upd).unwrap();
        assert_eq!(off["enabled"], false);
        assert!(off["sample_payload"]["install_id"].is_null());
        let disk_raw = fs::read_to_string(dir.join(TELEMETRY_STATE_FILE)).unwrap();
        assert!(!disk_raw.contains(&id1));
        assert!(!svc.maybe_send_heartbeat(1_700_200_000.0, false, &hw, &upd).unwrap());

        // Re-enabling rotates to a brand-new UUIDv4
        let on = svc.set_telemetry_enabled(true, &hw, &upd).unwrap();
        let id2 = on["sample_payload"]["install_id"].as_str().unwrap().to_string();
        assert!(is_valid_uuid_v4(&id2));
        assert_ne!(id1, id2);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn diagnostic_upload_generates_valid_code_and_redacts_domain_errors() {
        let dir = std::env::temp_dir().join(format!("pt-cg-diag-{}", generate_random_uuid_v4()));
        let svc = CloudGatewayService::with_dependencies(
            dir.clone(),
            "0.7.0-rc.2".into(),
            Box::new(FixtureCloudTransport),
        );
        let report = serde_json::to_vec(&json!({
            "schema_version": 2,
            "plugin_version": "0.7.0-rc.2",
            "summary": {
                "device_name": "ROG Ally X",
                "os_name": "Bazzite 41",
                "missing_sensors": ["fan_rpm"]
            }
        }))
        .unwrap();
        let res = svc.upload_diagnostic_bytes(&report, "hardware").unwrap();
        let code = res["code"].as_str().unwrap();
        assert!(code.starts_with("PT-"));
        assert_eq!(code.len(), 12);
        assert_eq!(res["category"], "hardware");

        let redacted = sanitize_gateway_error("curl: (6) Could not resolve host: diag.192168233.xyz");
        assert!(!redacted.contains("192168233.xyz"));
        let _ = fs::remove_dir_all(&dir);
    }

    struct FailingTransport {
        body: Vec<u8>,
        fail: bool,
    }

    impl CloudTransport for FailingTransport {
        fn post_json(
            &self,
            _path: &str,
            _body: &[u8],
            _headers: &[(&str, &str)],
            _timeout: Duration,
        ) -> Result<Vec<u8>> {
            if self.fail {
                error("curl: (28) Operation timed out")
            } else {
                Ok(self.body.clone())
            }
        }
    }

    #[test]
    fn classifiers_reload_clear_sync_and_rejection_branches_are_covered() {
        assert_eq!(normalize_diag_category(" HARDWARE "), "hardware");
        assert_eq!(normalize_diag_category("power"), "power");
        assert_eq!(normalize_diag_category("thermal"), "thermal");
        assert_eq!(normalize_diag_category("gamepad"), "gamepad");
        assert_eq!(normalize_diag_category("storage"), "storage");
        assert_eq!(normalize_diag_category("unknown-cat"), "general");

        assert_eq!(classify_updater_error(None), "none");
        assert_eq!(classify_updater_error(Some("  ")), "none");
        assert_eq!(classify_updater_error(Some("Ed25519 signature mismatch")), "signature");
        assert_eq!(classify_updater_error(Some("request timed out")), "timeout");
        assert_eq!(classify_updater_error(Some("TLS certificate error")), "tls");
        assert_eq!(classify_updater_error(Some("curl resolve failed")), "network");
        assert_eq!(classify_updater_error(Some("manifest malformed")), "other");

        assert!(!is_valid_uuid_v4("short"));
        assert!(!is_valid_uuid_v4("00000000_0000-4000-8000-000000000000"));
        assert!(!is_valid_uuid_v4("00000000-0000-3000-8000-000000000000"));
        assert!(!is_valid_uuid_v4("00000000-0000-4000-0000-000000000000"));
        assert!(!is_valid_uuid_v4("00000000-0000-4000-8000-00000000000z"));

        let long_err = "x".repeat(220) + " diag.192168233.xyz";
        let clean = sanitize_gateway_error(&long_err);
        assert!(clean.len() <= 180);

        let dir = std::env::temp_dir().join(format!("pt-cg-reload-{}", generate_random_uuid_v4()));
        let hw = dummy_hw();
        let upd_avail = json!({
            "highest_seen_version": "0.7.0-rc.2",
            "update_available": true,
            "latest": { "version": "0.7.1" },
            "last_source": "custom-mirror",
            "last_error": "curl timeout",
        });

        let svc = CloudGatewayService::with_dependencies(
            dir.clone(),
            "0.7.0-rc.2".into(),
            Box::new(FixtureCloudTransport),
        );
        assert!(svc.maybe_send_heartbeat(1_700_000_000.0, false, &hw, &upd_avail).unwrap());

        // Reload from persisted enabled disk state
        let svc_reloaded = CloudGatewayService::with_dependencies(
            dir.clone(),
            "0.7.1".into(),
            Box::new(FixtureCloudTransport),
        );
        let st_rel = svc_reloaded.telemetry_status(&hw, &upd_avail).unwrap();
        assert_eq!(st_rel["enabled"], true);
        assert_eq!(st_rel["sample_payload"]["prev_version"], "0.7.0-rc.2");
        assert_eq!(st_rel["sample_payload"]["pending_version"], "0.7.1");
        assert_eq!(st_rel["sample_payload"]["update_source"], "custom");
        assert_eq!(st_rel["sample_payload"]["update_err"], "timeout");

        // Reload from persisted disabled disk state
        let _ = svc_reloaded.set_telemetry_enabled(false, &hw, &upd_avail).unwrap();
        let svc_disabled = CloudGatewayService::with_dependencies(
            dir.clone(),
            "0.7.1".into(),
            Box::new(FixtureCloudTransport),
        );
        assert_eq!(svc_disabled.telemetry_status(&hw, &upd_avail).unwrap()["enabled"], false);

        // Simulate clearing settings file while live: sync_if_cleared_locked restores default & rotates ID
        fs::remove_file(dir.join(TELEMETRY_STATE_FILE)).unwrap();
        let st_after_clear = svc_disabled.telemetry_status(&hw, &upd_avail).unwrap();
        assert_eq!(st_after_clear["enabled"], true);
        assert!(st_after_clear["sample_payload"]["install_id"].is_string());

        // Rejection responses
        let svc_reject = CloudGatewayService::with_dependencies(
            dir.clone(),
            "0.7.1".into(),
            Box::new(FailingTransport {
                body: br#"{"ok":false,"error":"rate_limited"}"#.to_vec(),
                fail: false,
            }),
        );
        assert!(svc_reject.maybe_send_heartbeat(1_700_900_000.0, true, &hw, &upd_avail).is_err());
        assert!(svc_reject.upload_diagnostic_bytes(br#"{"summary":{}}"#, "general").is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    struct RuntimeDirLifecycleWatcher {
        fd: i32,
        wd: i32,
        watch_dir: PathBuf,
    }

    impl RuntimeDirLifecycleWatcher {
        fn start(watch_dir: &Path) -> Self {
            use std::os::unix::ffi::OsStrExt;
            let fd = unsafe { libc::inotify_init1(libc::IN_NONBLOCK | libc::IN_CLOEXEC) };
            assert!(fd >= 0, "inotify_init1 failed");
            let c_dir = std::ffi::CString::new(watch_dir.as_os_str().as_bytes()).unwrap();
            let mask = libc::IN_CREATE
                | libc::IN_MOVED_TO
                | libc::IN_MODIFY
                | libc::IN_CLOSE_WRITE
                | libc::IN_DELETE;
            let wd = unsafe { libc::inotify_add_watch(fd, c_dir.as_ptr(), mask) };
            assert!(wd >= 0, "inotify_add_watch failed for {}", watch_dir.display());
            Self {
                fd,
                wd,
                watch_dir: watch_dir.to_path_buf(),
            }
        }

        fn drain_observed_files(&self) -> Vec<String> {
            let mut observed: Vec<String> = Vec::new();
            if let Ok(entries) = fs::read_dir(&self.watch_dir) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if !name.is_empty() && !observed.contains(&name) {
                        observed.push(name);
                    }
                }
            }
            let hdr_size = std::mem::size_of::<libc::inotify_event>();
            let mut buf = [0u8; 4096];
            loop {
                let n = unsafe { libc::read(self.fd, buf.as_mut_ptr().cast(), buf.len()) };
                if n <= 0 {
                    break;
                }
                let total = n as usize;
                let mut offset = 0usize;
                while offset + hdr_size <= total {
                    let mut ev = std::mem::MaybeUninit::<libc::inotify_event>::uninit();
                    unsafe {
                        std::ptr::copy_nonoverlapping(
                            buf.as_ptr().add(offset),
                            ev.as_mut_ptr().cast::<u8>(),
                            hdr_size,
                        );
                    }
                    let ev = unsafe { ev.assume_init() };
                    let name_len = ev.len as usize;
                    if name_len > 0 && offset + hdr_size + name_len <= total {
                        let raw_name = &buf[offset + hdr_size..offset + hdr_size + name_len];
                        let nul = raw_name
                            .iter()
                            .position(|&b| b == 0)
                            .unwrap_or(raw_name.len());
                        let name = String::from_utf8_lossy(&raw_name[..nul]).to_string();
                        if !name.is_empty() && !observed.contains(&name) {
                            observed.push(name);
                        }
                    }
                    offset += hdr_size + name_len;
                }
            }
            observed
        }
    }

    impl Drop for RuntimeDirLifecycleWatcher {
        fn drop(&mut self) {
            unsafe {
                let _ = libc::inotify_rm_watch(self.fd, self.wd);
                let _ = libc::close(self.fd);
            }
        }
    }

    #[test]
    fn curl_transport_pipes_stdin_in_memory_without_creating_runtime_temp_files() {
        use std::io::Write as _;
        use std::process::{Command, Stdio};

        let dir = std::env::temp_dir().join(format!("pt-cg-zero-disk-{}", generate_random_uuid_v4()));
        let runtime_dir = dir.join("runtime");
        fs::create_dir_all(&runtime_dir).unwrap();
        let fake_curl = dir.join("fake-curl.sh");
        // Live in-flight audit script + optional PT_READY_FILE handshake for transient mid-stdin test
        fs::write(
            &fake_curl,
            format!(
                r##"#!/bin/sh
WATCH_DIR="{watch}"
found_stdin=0
for arg in "$@"; do
  case "$arg" in
    "@-") found_stdin=1 ;;
    @*) echo "forbidden file-backed payload argument: $arg" >&2; exit 3 ;;
  esac
done
if [ "$found_stdin" != "1" ]; then
  echo "missing @- stdin argument" >&2
  exit 2
fi
in_flight_entries=$(ls -A "$WATCH_DIR" 2>/dev/null)
if [ -n "$in_flight_entries" ]; then
  echo "temporary file created inside runtime_dir during request: $in_flight_entries" >&2
  exit 4
fi
if [ -n "$PT_READY_FILE" ]; then
  printf 'ready
' > "$PT_READY_FILE"
fi
payload=$(cat)
post_entries=$(ls -A "$WATCH_DIR" 2>/dev/null)
if [ -n "$post_entries" ]; then
  echo "temporary file present inside runtime_dir at stdin EOF: $post_entries" >&2
  exit 5
fi
printf '{{"ok":true,"received":%d}}' "${{#payload}}"
"##,
                watch = runtime_dir.display()
            ),
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = fs::metadata(&fake_curl).unwrap().permissions();
            perms.set_mode(0o755);
            fs::set_permissions(&fake_curl, perms).unwrap();
        }

        // Negative Control 1: Pre-existing planted `.cloud-req-leak.tmp` fails both fake-curl and lifecycle watcher
        let planted_tmp = runtime_dir.join(".cloud-req-leak.tmp");
        fs::write(&planted_tmp, b"{}").unwrap();
        let detector_check = system::command_bytes_with_stdin(
            &[
                fake_curl.display().to_string(),
                "--data-binary".to_string(),
                "@-".to_string(),
            ],
            Some(b"{}"),
            Duration::from_secs(3),
            true,
            1024,
        );
        let _ = fs::remove_file(&planted_tmp);
        assert!(
            detector_check.is_err(),
            "In-flight temp-file detector must fail if any file exists in runtime_dir during curl execution"
        );

        // Negative Control 2 (P1-10 exact adversarial sequence):
        // 1. Start full-lifecycle kernel inotify watcher + fake-curl; wait until fake-curl finishes its initial ls -A and blocks on stdin.
        // 2. Keep stdin open, create `.cloud-req-during.tmp` inside runtime_dir, verify file exists while child is alive.
        // 3. Delete `.cloud-req-during.tmp` BEFORE closing stdin so end-of-request directory count is 0.
        // 4. Prove RuntimeDirLifecycleWatcher deterministically catches the transient `.cloud-req-during.tmp` write!
        let ready_file = dir.join("curl-stdin-ready.flag");
        let transient_watcher = RuntimeDirLifecycleWatcher::start(&runtime_dir);
        let mut child = Command::new(&fake_curl)
            .args(["--data-binary", "@-"])
            .env("PT_READY_FILE", &ready_file)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while !ready_file.exists() {
            assert!(
                std::time::Instant::now() < deadline,
                "timed out waiting for fake-curl to block on stdin"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
        let during_tmp = runtime_dir.join(".cloud-req-during.tmp");
        fs::write(&during_tmp, b"{}").unwrap();
        assert!(during_tmp.exists());
        assert!(
            child.try_wait().unwrap().is_none(),
            "fake-curl child must still be alive and blocked on stdin"
        );
        fs::remove_file(&during_tmp).unwrap();
        assert!(!during_tmp.exists());
        {
            let mut child_in = child.stdin.take().unwrap();
            child_in.write_all(b"{}").unwrap();
        }
        let out = child.wait_with_output().unwrap();
        assert!(out.status.success());
        assert_eq!(fs::read_dir(&runtime_dir).unwrap().count(), 0);
        let transient_detected = transient_watcher.drain_observed_files();
        assert!(
            transient_detected.iter().any(|n| n == ".cloud-req-during.tmp"),
            "Full-lifecycle inotify probe MUST catch transient create+unlink during open stdin, got {transient_detected:?}"
        );

        // Positive Production Verification: wrap the ENTIRE CurlCloudTransport::post_json call
        // in RuntimeDirLifecycleWatcher from before invocation until after return!
        let transport = CurlCloudTransport::with_command_bin(
            runtime_dir.clone(),
            fake_curl.display().to_string(),
        );
        assert_eq!(transport.runtime_dir, runtime_dir);
        let args = transport.build_curl_args("/v1/diagnostics", &[("X-PT-Nonce", "abc")], Duration::from_secs(8));
        assert!(args.windows(2).any(|w| w[0] == "--data-binary" && w[1] == "@-"));
        assert!(!args.iter().any(|a| a.contains(".cloud-req-")));

        let body = br#"{"schema_version":2,"summary":{"device_name":"Deck"}}"#;
        let live_watcher = RuntimeDirLifecycleWatcher::start(&runtime_dir);
        let resp = transport
            .post_json(
                "/v1/diagnostics",
                body,
                &[("X-PT-Nonce", "abc"), ("X-PT-Category", "hardware")],
                Duration::from_secs(5),
            )
            .unwrap();
        let live_events = live_watcher.drain_observed_files();
        assert!(
            live_events.is_empty(),
            "CurlCloudTransport::post_json created transient file(s) in runtime_dir during request lifecycle: {live_events:?}"
        );
        let parsed: Value = serde_json::from_slice(&resp).unwrap();
        assert_eq!(parsed["ok"], true);
        assert_eq!(parsed["received"].as_u64(), Some(body.len() as u64));
        assert_eq!(fs::read_dir(&runtime_dir).unwrap().count(), 0);
        let _ = fs::remove_dir_all(&dir);
    }
}
