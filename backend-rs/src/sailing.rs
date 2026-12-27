//! Charge hysteresis and the independently surviving restoration process.
use crate::util::{self, Error, Result, error, num, text};
use serde_json::{Value, json};
use std::{
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    os::{
        fd::AsRawFd,
        unix::{fs::OpenOptionsExt, process::CommandExt},
    },
    path::{Component, Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

pub const NATIVE_LEASE: f64 = 15.0;
pub const GUARD_LEASE: f64 = 10.0;
pub const RESPONSE_SECONDS: f64 = 60.0;
pub const DEFAULT_LEASE_DIRECTORY: &str = "/run/power-timeline/sailing";

pub fn resolve_effective_path(path: &Path) -> Result<PathBuf> {
    if path.as_os_str().is_empty() {
        return error("Sailing directory path cannot be empty");
    }
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()?.join(path)
    };
    fn resolve_inner(p: &Path, depth: usize) -> Result<PathBuf> {
        if depth > 32 {
            return error("Too many symbolic link levels in sailing directory");
        }
        if let Ok(canon) = fs::canonicalize(p) {
            return Ok(canon);
        }
        let mut current = PathBuf::new();
        let mut comps = p.components();
        while let Some(comp) = comps.next() {
            match comp {
                Component::Prefix(prefix) => current.push(prefix.as_os_str()),
                Component::RootDir => current.push(comp.as_os_str()),
                Component::CurDir => {}
                Component::ParentDir => {
                    current.pop();
                }
                Component::Normal(name) => {
                    let next = current.join(name);
                    if let Ok(meta) = fs::symlink_metadata(&next) {
                        if meta.file_type().is_symlink() {
                            let target = fs::read_link(&next)?;
                            let mut rebuilt = if target.is_absolute() {
                                target
                            } else {
                                current.join(target)
                            };
                            for rest in comps {
                                rebuilt.push(rest.as_os_str());
                            }
                            return resolve_inner(&rebuilt, depth + 1);
                        } else if let Ok(canon) = fs::canonicalize(&next) {
                            current = canon;
                        } else {
                            current = next;
                        }
                    } else {
                        current = next;
                    }
                }
            }
        }
        Ok(current)
    }
    resolve_inner(&abs, 0)
}

fn paths_overlap(a: &Path, b: &Path) -> bool {
    a == b || a.starts_with(b) || b.starts_with(a)
}

pub fn validate_sailing_directories(directory: &Path, lease_directory: &Path) -> Result<()> {
    let persistent = resolve_effective_path(directory)?;
    let lease = resolve_effective_path(lease_directory)?;
    if paths_overlap(&persistent, &lease) {
        return error(
            "Sailing lease directory must be isolated from persistent sailing directory",
        );
    }
    Ok(())
}

pub fn validate_runtime_sailing_directories(
    runtime: &Path,
    fan_directory: &Path,
    lease_directory: &Path,
) -> Result<()> {
    validate_sailing_directories(&runtime.join("sailing"), lease_directory)?;
    let fan = resolve_effective_path(fan_directory)?;
    let lease = resolve_effective_path(lease_directory)?;
    if paths_overlap(&fan, &lease) {
        return error("Sailing lease directory must be isolated from fan directory");
    }
    Ok(())
}

pub fn derive_lease_dir_for_runtime(runtime: &Path, fan_directory: &Path) -> PathBuf {
    if fan_directory == Path::new("/run/power-timeline/fan") {
        let default_path = PathBuf::from(DEFAULT_LEASE_DIRECTORY);
        if validate_runtime_sailing_directories(runtime, fan_directory, &default_path).is_ok() {
            return default_path;
        }
    }
    let candidate = fan_directory
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(|p| p.join("sailing"))
        .unwrap_or_else(|| PathBuf::from(DEFAULT_LEASE_DIRECTORY));
    if validate_runtime_sailing_directories(runtime, fan_directory, &candidate).is_ok() {
        candidate
    } else {
        fan_directory.with_file_name("sailing-lease")
    }
}
pub struct FileLock(File);
impl FileLock {
    pub fn take(path: &Path, nonblocking: bool) -> Result<Self> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .custom_flags(libc::O_CLOEXEC | libc::O_NOFOLLOW)
            .open(path)?;
        if unsafe {
            libc::flock(
                file.as_raw_fd(),
                libc::LOCK_EX | if nonblocking { libc::LOCK_NB } else { 0 },
            )
        } != 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(Self(file))
    }
}
impl Drop for FileLock {
    fn drop(&mut self) {
        unsafe {
            libc::flock(self.0.as_raw_fd(), libc::LOCK_UN);
        }
    }
}

pub fn write_limit(path: &Path, value: i64) -> Result<()> {
    if !(1..=100).contains(&value) {
        return error("Invalid hardware charge limit");
    }
    fs::write(path, format!("{value}\n"))?;
    let until = Instant::now() + Duration::from_secs(3);
    loop {
        if util::read_int(path)? == value {
            return Ok(());
        }
        if Instant::now() >= until {
            return error("Charge limit did not read back");
        }
        thread::sleep(Duration::from_millis(100));
    }
}

fn resolve_recovery_hardware(recorded_str: &str, sys: &Path) -> Result<PathBuf> {
    let hardware = util::deck_hwmon(sys)?.join("max_battery_charge_level");
    let recorded = Path::new(recorded_str);
    if fs::canonicalize(recorded).is_ok_and(|canon| canon == hardware) {
        return Ok(hardware);
    }
    let sys_canon = fs::canonicalize(sys).unwrap_or_else(|_| sys.to_path_buf());
    let clean_components = !recorded
        .components()
        .any(|c| matches!(c, Component::ParentDir));
    let under_sys = recorded.is_absolute()
        && clean_components
        && (recorded.starts_with(sys) || recorded.starts_with(&sys_canon));
    let valid_leaf = recorded.file_name() == Some(OsStr::new("max_battery_charge_level"));
    let valid_hwmon_parent = recorded
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .and_then(|n| n.strip_prefix("hwmon"))
        .is_some_and(|digits| !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()));
    let old_still_deck = recorded.exists()
        && recorded
            .parent()
            .and_then(|p| fs::read_to_string(p.join("name")).ok())
            .is_some_and(|s| util::is_deck_hwmon_name(&s));
    if under_sys && valid_leaf && valid_hwmon_parent && !old_still_deck && hardware.is_file() {
        return Ok(hardware);
    }
    error("Charge recovery hardware does not match the Steam Deck interface")
}

pub fn clean_stale_lease_files(lease_directory: &Path, keep_session: Option<&str>) {
    let Ok(entries) = fs::read_dir(lease_directory) else {
        return;
    };
    let keep_ready = keep_session.map(|s| format!("guard-{s}.ready"));
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        let is_stale_ready = name_str.starts_with("guard-")
            && name_str.ends_with(".ready")
            && keep_ready.as_deref() != Some(name_str);
        let is_stale_tmp = name_str.ends_with(".tmp");
        if (is_stale_ready || is_stale_tmp)
            && entry
                .file_type()
                .is_ok_and(|ft| ft.is_file() || ft.is_symlink())
        {
            let _ = fs::remove_file(entry.path());
        }
    }
}

pub fn restore_owned(directory: &Path, session: &str, sys: &Path) -> Result<String> {
    let _lock = FileLock::take(&directory.join("hardware.lock"), false)?;
    let path = directory.join("recovery.json");
    let mut record = util::bounded_json(&path, 65536)?;
    if record["session"] != session || record["active"] != true {
        return Ok("released".into());
    }
    let recorded_hw = record["hardware"]
        .as_str()
        .ok_or_else(|| Error("Invalid recovery hardware".into()))?;
    let hardware = resolve_recovery_hardware(recorded_hw, sys)?;
    let original = record["original"]
        .as_i64()
        .filter(|v| (1..=100).contains(v))
        .ok_or_else(|| Error("Invalid recovery original limit".into()))?;
    let actual = util::read_int(&hardware)?;
    let reason = if record["native_changed"] == true {
        "native_changed"
    } else if actual == original {
        "already_restored"
    } else if record["owned"] == actual || record["pending"] == actual {
        write_limit(&hardware, original)?;
        "restored"
    } else {
        "hardware_changed"
    };
    record["active"] = json!(false);
    record["result"] = json!(reason);
    util::atomic_json(&path, &record)?;
    Ok(reason.into())
}
pub fn owner_start(proc: &Path, pid: u32) -> Result<String> {
    let value = fs::read_to_string(proc.join(pid.to_string()).join("stat"))?;
    value
        .rsplit_once(") ")
        .and_then(|(_, s)| s.split_whitespace().nth(19))
        .map(String::from)
        .ok_or_else(|| Error("Invalid owner identity".into()))
}
pub fn run_guard(
    directory: &Path,
    session: &str,
    owner: u32,
    start: &str,
    sys: &Path,
    proc: &Path,
) -> Result<()> {
    let lease_directory = Sailing::derive_lease_dir(directory);
    run_guard_with_lease(directory, &lease_directory, session, owner, start, sys, proc)
}
pub fn run_guard_with_lease(
    directory: &Path,
    lease_directory: &Path,
    session: &str,
    owner: u32,
    start: &str,
    sys: &Path,
    proc: &Path,
) -> Result<()> {
    validate_sailing_directories(directory, lease_directory)?;
    fs::create_dir_all(lease_directory)?;
    let ready_path = lease_directory.join(format!("guard-{session}.ready"));
    util::atomic_json(
        &ready_path,
        &json!({"session":session,"pid":std::process::id()}),
    )?;
    loop {
        let record = util::bounded_json(&directory.join("recovery.json"), 65536)?;
        if record["session"] != session || record["active"] != true {
            let _ = fs::remove_file(&ready_path);
            return Ok(());
        }
        let heartbeat = util::bounded_json(&lease_directory.join("heartbeat.json"), 65536).ok();
        let fresh = heartbeat.as_ref().is_some_and(|h| {
            h["session"] == session
                && num(&h["deadline"]).is_some_and(|d| util::clock(libc::CLOCK_MONOTONIC) < d)
        });
        if !fresh || owner_start(proc, owner).ok().as_deref() != Some(start) {
            break;
        }
        thread::sleep(Duration::from_millis(250));
    }
    let result = restore_owned(directory, session, sys);
    let _ = fs::remove_file(&ready_path);
    util::atomic_json(
        &lease_directory.join("guard-result.json"),
        &match &result {
            Ok(reason) => json!({"session":session,"result":reason}),
            Err(e) => json!({"session":session,"error":e.to_string()}),
        },
    )?;
    result.map(|_| ())
}
pub struct Sailing {
    pub directory: PathBuf,
    pub lease_directory: PathBuf,
    pub sys: PathBuf,
    pub proc: PathBuf,
    pub config: Value,
    pub native: Option<(bool, i64)>,
    pub native_seen: Option<f64>,
    pub hardware: Option<PathBuf>,
    pub recovery: Option<Value>,
    pub orphan: Option<Value>,
    pub error: Option<String>,
    pub paused: bool,
    pub sample: Value,
    pub hardware_value: Option<i64>,
    pub now: f64,
    pub timestamp: f64,
    legacy_lower: Option<i64>,
    guard: Option<Child>,
    response: Option<f64>,
    sleep_delta: Option<f64>,
    last_supply: Option<String>,
    owner_lock: Option<FileLock>,
    executable: PathBuf,
}
impl Sailing {
    pub fn derive_lease_dir(directory: &Path) -> PathBuf {
        let name = directory
            .file_name()
            .map(|n| format!("{}-lease", n.to_string_lossy()))
            .unwrap_or_else(|| "sailing-lease".into());
        directory.with_file_name(name)
    }
    pub fn new(directory: &Path, sys: &Path, proc: &Path, executable: &Path) -> Result<Self> {
        Self::with_lease_dir(
            directory,
            &Self::derive_lease_dir(directory),
            sys,
            proc,
            executable,
        )
    }
    pub fn with_lease_dir(
        directory: &Path,
        lease_directory: &Path,
        sys: &Path,
        proc: &Path,
        executable: &Path,
    ) -> Result<Self> {
        validate_sailing_directories(directory, lease_directory)?;
        fs::create_dir_all(directory)?;
        let owner_lock = Some(FileLock::take(&directory.join("owner.lock"), true)?);
        let _ = fs::create_dir_all(lease_directory);
        clean_stale_lease_files(lease_directory, None);
        let path = directory.join("settings.json");
        let mut config = json!({"enabled":false,"delta":10,"upper":null,"phase":"waiting"});
        let mut legacy_lower = None;
        if path.exists() {
            let mut saved = util::bounded_json(&path, 65536)?;
            if saved["enabled"].as_bool().is_none()
                || !["waiting", "charging"].contains(&text(&saved["phase"]))
                || (!saved["upper"].is_null()
                    && !saved["upper"]
                        .as_i64()
                        .is_some_and(|v| (1..=100).contains(&v)))
            {
                return error("Invalid saved sailing settings");
            }
            if saved.get("delta").is_none() {
                let lower = saved["lower"]
                    .as_i64()
                    .filter(|v| (20..100).contains(v))
                    .ok_or_else(|| Error("Invalid saved sailing lower limit".into()))?;
                saved["delta"] = if let Some(upper) = saved["upper"].as_i64().filter(|u| *u > lower)
                {
                    json!(upper - lower)
                } else {
                    legacy_lower = Some(lower);
                    json!(10)
                };
            }
            let delta = saved["delta"]
                .as_i64()
                .filter(|v| (1..=80).contains(v))
                .ok_or_else(|| Error("Invalid saved sailing Delta".into()))?;
            if saved["enabled"] == true && !saved["upper"].as_i64().is_some_and(|u| u - delta >= 20)
            {
                return error("Invalid saved sailing interval");
            }
            for key in ["enabled", "delta", "upper", "phase"] {
                config[key] = saved[key].clone();
            }
        }
        let recovery = directory.join("recovery.json");
        let orphan = if recovery.exists() {
            Some(util::bounded_json(&recovery, 65536)?).filter(|r| r["active"] == true)
        } else {
            None
        };
        let error = orphan
            .as_ref()
            .map(|_| "Recovery pending; waiting for current Steam charge settings".into());
        let paused = config["enabled"] == true;
        Ok(Self {
            directory: directory.into(),
            lease_directory: lease_directory.into(),
            sys: sys.into(),
            proc: proc.into(),
            config,
            native: None,
            native_seen: None,
            hardware: None,
            recovery: None,
            orphan,
            error,
            paused,
            sample: Value::Null,
            hardware_value: None,
            now: 0.0,
            timestamp: util::now(),
            legacy_lower,
            guard: None,
            response: None,
            sleep_delta: None,
            last_supply: None,
            owner_lock,
            executable: executable.into(),
        })
    }
    fn save(&self) -> Result<()> {
        util::atomic_json(&self.directory.join("settings.json"), &self.config)
    }
    fn fresh(&self) -> bool {
        self.native_seen
            .is_some_and(|seen| self.now - seen < NATIVE_LEASE)
    }
    fn lower(&self) -> Option<i64> {
        let upper = if self.config["enabled"] == true {
            self.config["upper"].as_i64()
        } else {
            self.native.map(|n| n.1)
        };
        upper.map(|u| u - self.config["delta"].as_i64().unwrap())
    }
    pub fn snapshot(&self) -> Value {
        json!({"enabled":self.config["enabled"],"phase":if self.error.is_some(){"error"}else if self.config["enabled"]!=true{"disabled"}else if self.paused{"paused"}else{text(&self.config["phase"])},"delta_percent":self.config["delta"],"lower_percent":self.lower(),"upper_percent":self.config["upper"],"battery_percent":self.sample["battery_percent"],"supply":self.sample.get("supply").cloned().unwrap_or(json!("unknown")),"battery_state":self.sample.get("battery_state").cloned().unwrap_or(json!("Unknown")),"hardware_limit_percent":self.hardware_value,"native_enabled":self.native.map(|n|n.0),"native_limit_percent":self.native.map(|n|n.1),"error":self.error,"updated_at":self.timestamp})
    }
    fn heartbeat(&self) -> Result<()> {
        if let Some(record) = &self.recovery {
            util::atomic_json(
                &self.lease_directory.join("heartbeat.json"),
                &json!({"session":record["session"],"deadline":util::clock(libc::CLOCK_MONOTONIC)+GUARD_LEASE}),
            )?;
        }
        Ok(())
    }
    fn start_guard(&mut self) -> Result<()> {
        fs::create_dir_all(&self.lease_directory)?;
        clean_stale_lease_files(&self.lease_directory, None);
        let record = json!({"session":util::uuid()?.replace('-',""),"active":true,"hardware":self.hardware,"original":self.hardware_value,"owned":self.hardware_value,"pending":null,"native_changed":false});
        {
            let _lock = FileLock::take(&self.directory.join("hardware.lock"), false)?;
            util::atomic_json(&self.directory.join("recovery.json"), &record)?;
        }
        self.recovery = Some(record.clone());
        self.heartbeat()?;
        let session = text(&record["session"]);
        let owner = std::process::id();
        let start =
            owner_start(&self.proc, owner).or_else(|_| owner_start(Path::new("/proc"), owner))?;
        let mut command = Command::new(&self.executable);
        command.args([
            "--sailing-guard",
            self.directory
                .to_str()
                .ok_or_else(|| Error("Invalid guard directory".into()))?,
            session,
            &owner.to_string(),
            &start,
            "--lease-dir",
            self.lease_directory
                .to_str()
                .ok_or_else(|| Error("Invalid guard lease directory".into()))?,
        ]);
        #[cfg(feature = "fixture")]
        command.args([
            "--sys-root",
            self.sys.to_str().unwrap(),
            "--proc-root",
            "/proc",
        ]);
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit());
        unsafe {
            command.pre_exec(|| {
                if libc::setsid() < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        self.guard = Some(command.spawn()?);
        let deadline = Instant::now() + Duration::from_secs(5);
        let ready = self.lease_directory.join(format!("guard-{session}.ready"));
        while Instant::now() < deadline {
            if ready.exists() && util::bounded_json(&ready, 65536)?["session"] == session {
                return Ok(());
            }
            if self.guard.as_mut().unwrap().try_wait()?.is_some() {
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        error("Independent charge-limit restoration guard did not start")
    }
    pub fn release(&mut self, native_changed: bool) -> Result<()> {
        if let Some(record) = &self.recovery {
            let session = text(&record["session"]);
            if native_changed {
                let _lock = FileLock::take(&self.directory.join("hardware.lock"), false)?;
                let path = self.directory.join("recovery.json");
                let mut current = util::bounded_json(&path, 65536)?;
                if current["session"] == session {
                    current["native_changed"] = json!(true);
                    util::atomic_json(&path, &current)?;
                }
            }
            restore_owned(&self.directory, session, &self.sys)?;
            self.hardware_value = self.hardware.as_ref().map(util::read_int).transpose()?;
            let _ = fs::remove_file(self.lease_directory.join(format!("guard-{session}.ready")));
            self.recovery = None;
        }
        if let Some(mut guard) = self.guard.take() {
            let deadline = Instant::now() + Duration::from_secs(3);
            loop {
                if let Some(status) = guard.try_wait()? {
                    if !status.success() {
                        clean_stale_lease_files(&self.lease_directory, None);
                        return error("Charge restoration guard exited unsuccessfully");
                    }
                    break;
                }
                if Instant::now() >= deadline {
                    guard.kill()?;
                    guard.wait()?;
                    clean_stale_lease_files(&self.lease_directory, None);
                    return error("Charge restoration guard did not exit normally");
                }
                thread::sleep(Duration::from_millis(20));
            }
        }
        clean_stale_lease_files(&self.lease_directory, None);
        self.response = None;
        Ok(())
    }
    fn apply(&mut self, target: i64) -> Result<()> {
        let _lock = FileLock::take(&self.directory.join("hardware.lock"), false)?;
        let path = self.directory.join("recovery.json");
        let mut record = util::bounded_json(&path, 65536)?;
        if self.recovery.as_ref().map(|r| &r["session"]) != Some(&record["session"])
            || record["active"] != true
        {
            return error("Charge-limit ownership was released");
        }
        let hardware = self
            .hardware
            .as_ref()
            .ok_or_else(|| Error("Charge hardware unavailable".into()))?;
        let actual = util::read_int(hardware)?;
        if record["owned"] != actual {
            return error("Charge limit changed outside Sailing Mode");
        }
        if actual != target {
            record["pending"] = json!(target);
            util::atomic_json(&path, &record)?;
            write_limit(hardware, target)?;
            record["owned"] = json!(target);
            record["pending"] = Value::Null;
            util::atomic_json(&path, &record)?;
            self.recovery = Some(record);
        }
        self.hardware_value = Some(util::read_int(hardware)?);
        Ok(())
    }
    pub fn update_native(&mut self, enabled: bool, limit: i64) -> Result<Value> {
        if !(1..=100).contains(&limit) {
            return error("Invalid native charge setting");
        }
        let changed = self.config["enabled"] == true
            && !self.config["upper"].is_null()
            && (!enabled || self.config["upper"] != limit);
        self.native = Some((enabled, limit));
        self.native_seen = Some(self.now);
        if let Some(lower) = self.legacy_lower.take() {
            let delta = limit - lower;
            self.config["delta"] = json!(if (1..=80).contains(&delta) { delta } else { 10 });
            self.save()?;
        }
        if let Some(orphan) = &self.orphan {
            let session = text(&orphan["session"]).to_string();
            {
                let _lock = FileLock::take(&self.directory.join("hardware.lock"), false)?;
                let path = self.directory.join("recovery.json");
                let mut record = util::bounded_json(&path, 65536)?;
                if record["session"] == session && record["active"] == true {
                    record["native_changed"] = json!(
                        record["native_changed"] == true || !enabled || record["original"] != limit
                    );
                    util::atomic_json(&path, &record)?;
                }
            }
            restore_owned(&self.directory, &session, &self.sys)?;
            self.orphan = None;
            self.error = None;
        }
        if changed {
            self.release(true)?;
            self.config["enabled"] = json!(false);
            self.error = Some(
                "Steam charge settings changed; Sailing Mode stopped without overriding them"
                    .into(),
            );
            self.save()?;
        }
        Ok(self.snapshot())
    }
    pub fn set_mode(&mut self, enabled: bool, delta: i64, sample: &Value) -> Result<Value> {
        if !(1..=80).contains(&delta) {
            return error("Sailing Delta must be an integer from 1 to 80 percentage points");
        }
        if enabled {
            if !self.fresh() || !self.native.is_some_and(|n| n.0) {
                return error("Enable Steam charge limiting and wait for current native settings");
            }
            if self.native.unwrap().1 - delta < 20 {
                return error("Sailing Delta must leave a lower limit of at least 20 percent");
            }
        }
        self.release(false)?;
        self.error = None;
        self.config["enabled"] = json!(enabled);
        self.config["delta"] = json!(delta);
        if enabled {
            self.config["upper"] = json!(self.native.unwrap().1);
        }
        self.config["phase"] = json!("waiting");
        self.paused = enabled;
        self.last_supply = None;
        self.save()?;
        if enabled {
            if let Err(e) = self.tick_inner(sample, true) {
                self.fail(&e.0)?;
                return Err(e);
            }
        }
        Ok(self.snapshot())
    }
    pub fn fail(&mut self, message: &str) -> Result<()> {
        self.error = Some(message.into());
        self.config["enabled"] = json!(false);
        self.save()?;
        if let Err(e) = self.release(false) {
            self.error = Some(format!("{message}; restoration failed: {e}"));
        }
        Ok(())
    }
    pub fn tick(&mut self, sample: &Value) -> Result<()> {
        if let Err(e) = self.tick_inner(sample, false) {
            self.fail(&e.0)?;
        }
        Ok(())
    }
    pub fn tick_inner(&mut self, sample: &Value, initial: bool) -> Result<()> {
        self.sample = sample.clone();
        self.now = num(&sample["monotonic"]).unwrap_or(self.now);
        self.timestamp = num(&sample["timestamp"]).unwrap_or_else(util::now);
        let delta = num(&sample["boottime"]).unwrap_or(self.now) - self.now;
        if self.sleep_delta.is_some_and(|old| delta - old > 2.0) {
            self.native_seen = None;
        }
        self.sleep_delta = Some(delta);
        if self.error.is_some() && self.config["enabled"] != true {
            return Ok(());
        }
        if let Some(hardware) = &self.hardware {
            self.hardware_value = Some(util::read_int(hardware)?);
        }
        if self.config["enabled"] != true {
            return Ok(());
        }
        if !self.fresh() {
            self.release(false)?;
            self.paused = true;
            return Ok(());
        }
        let percent = num(&sample["battery_percent"]).ok_or_else(|| {
            Error("Current battery state is unavailable; charge control stopped".into())
        })?;
        let supply = text(&sample["supply"]);
        if !["battery", "external"].contains(&supply) {
            return error("Current battery state is unavailable; charge control stopped");
        }
        let newly_owned = self.recovery.is_none();
        if newly_owned {
            let hardware = util::deck_hwmon(&self.sys)?.join("max_battery_charge_level");
            self.hardware_value = Some(util::read_int(&hardware)?);
            self.hardware = Some(hardware);
            if self.config["upper"].as_i64() != self.hardware_value {
                return error("Hardware charge limit differs from Steam; refusing to take over");
            }
            self.start_guard()?;
            self.paused = false;
        } else {
            let recovery = util::bounded_json(&self.directory.join("recovery.json"), 65536)?;
            if recovery["active"] != true
                || self.recovery.as_ref().map(|r| &r["session"]) != Some(&recovery["session"])
            {
                return error("Independent guard released charge control");
            }
            if recovery["owned"].as_i64() != self.hardware_value {
                return error("Charge limit changed outside Sailing Mode");
            }
            if self
                .guard
                .as_mut()
                .ok_or_else(|| Error("Missing charge guard".into()))?
                .try_wait()?
                .is_some()
            {
                return error("Independent charge-limit restoration guard exited");
            }
        }
        self.heartbeat()?;
        let lower = self.lower().unwrap();
        let old = text(&self.config["phase"]);
        let phase = if supply != "external" {
            "waiting"
        } else if initial || self.last_supply.as_deref() == Some("battery") {
            if percent <= lower as f64 {
                "charging"
            } else {
                "waiting"
            }
        } else if old == "waiting" && percent <= lower as f64 {
            "charging"
        } else if old == "charging" && percent >= num(&self.config["upper"]).unwrap() {
            "waiting"
        } else {
            old
        };
        let changed = phase != old;
        let phase = phase.to_string();
        self.config["phase"] = json!(phase);
        if changed {
            self.save()?;
        }
        let target = if phase == "waiting" {
            lower
        } else {
            self.config["upper"].as_i64().unwrap()
        };
        let target_changed = self.hardware_value != Some(target);
        if target_changed {
            self.apply(target)?;
        }
        if target_changed
            || changed
            || initial
            || newly_owned
            || self.last_supply.as_deref() == Some("battery")
        {
            self.response = if supply == "external" {
                Some(self.now + RESPONSE_SECONDS)
            } else {
                None
            };
        }
        self.last_supply = Some(supply.into());
        if supply == "external" && sample["battery_state"] == "Discharging" {
            return error("Battery is discharging with external power; charge control stopped");
        }
        if let Some(deadline) = self.response {
            let actual = if phase == "charging" {
                sample["battery_state"] == "Charging"
                    && num(&sample["current_a"]).unwrap_or(0.0) > 0.0
            } else {
                ["Not charging", "Full"].contains(&text(&sample["battery_state"]))
            };
            if actual {
                self.response = None;
            } else if self.now >= deadline {
                return error(
                    "Hardware did not reach the requested charging state within 60 seconds",
                );
            }
        }
        Ok(())
    }
    pub fn settings_cleared(&mut self) {
        self.config = json!({"enabled":false,"delta":10,"upper":null,"phase":"waiting"});
        self.legacy_lower = None;
        self.paused = false;
        self.error = None;
        self.last_supply = None;
        self.response = None;
    }
    pub fn close(&mut self) -> Result<()> {
        let result = self.release(false);
        self.owner_lock = None;
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    fn guard_executable() -> PathBuf {
        let sealed = Path::new("/native/fixture-core");
        if sealed.exists() {
            return sealed.to_path_buf();
        }
        let exe = std::env::current_exe().unwrap();
        let candidate = exe
            .parent()
            .and_then(Path::parent)
            .map(|d| d.join("power-timeline-core"));
        candidate
            .filter(|p| p.exists())
            .unwrap_or(exe)
    }

    fn snapshot_dir_state(dir: &Path) -> BTreeMap<String, (u64, i64, i64, i64, i64, Vec<u8>)> {
        let mut out = BTreeMap::new();
        for entry in fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            let name = entry.file_name().to_string_lossy().into_owned();
            let meta = entry.metadata().unwrap();
            let bytes = fs::read(entry.path()).unwrap_or_default();
            out.insert(
                name,
                (
                    meta.ino(),
                    meta.mtime(),
                    meta.mtime_nsec(),
                    meta.ctime(),
                    meta.ctime_nsec(),
                    bytes,
                ),
            );
        }
        out
    }

    fn steady_sample(mono: f64, percent: f64, state: &str, supply: &str) -> Value {
        json!({
            "timestamp": 1_760_000_000.0 + mono,
            "monotonic": mono,
            "boottime": mono,
            "battery_percent": percent,
            "battery_state": state,
            "supply": supply,
            "current_a": if state == "Charging" { 2.0 } else { 0.0 }
        })
    }

    #[test]
    fn steady_state_120_ticks_perform_zero_persistent_directory_writes() {
        let root = std::env::temp_dir().join(format!("sailing-zero-ssd-{}", util::uuid().unwrap()));
        let hw = root.join("sys/class/hwmon/hwmon3");
        let persist_dir = root.join("runtime/sailing");
        let lease_dir = root.join("run/sailing");
        fs::create_dir_all(&hw).unwrap();
        fs::write(hw.join("name"), "steamdeck_hwmon
").unwrap();
        fs::write(hw.join("max_battery_charge_level"), "80
").unwrap();

        let mut s = Sailing::with_lease_dir(
            &persist_dir,
            &lease_dir,
            &root.join("sys"),
            Path::new("/proc"),
            &guard_executable(),
        )
        .unwrap();
        s.now = 100.0;
        s.update_native(true, 80).unwrap();
        let initial = steady_sample(100.0, 75.0, "Not charging", "external");
        s.set_mode(true, 10, &initial).unwrap();
        assert_eq!(util::read_int(hw.join("max_battery_charge_level")).unwrap(), 70);
        assert!(!persist_dir.join("heartbeat.json").exists());
        assert!(lease_dir.join("heartbeat.json").exists());

        // Capture exact persistent directory state and enforce read-only kernel permissions (0o500 / 0o400)
        // so any persistent write or temp-file creation during the 120 steady-state ticks fails immediately.
        for name in ["settings.json", "recovery.json"] {
            fs::set_permissions(persist_dir.join(name), fs::Permissions::from_mode(0o400)).unwrap();
        }
        fs::set_permissions(&persist_dir, fs::Permissions::from_mode(0o500)).unwrap();
        let before_files = snapshot_dir_state(&persist_dir);
        let before_dir_meta = fs::metadata(&persist_dir).unwrap();
        let before_dir_stamp = (
            before_dir_meta.ino(),
            before_dir_meta.mtime(),
            before_dir_meta.mtime_nsec(),
        );

        let mut persistent_writes = 0usize;
        for step in 1..=120_u32 {
            let t = 100.0 + f64::from(step);
            s.now = t;
            if step % 8 == 0 {
                s.update_native(true, 80).unwrap();
            }
            let supply = if step <= 90 { "external" } else { "battery" };
            let bat_state = if step <= 90 { "Not charging" } else { "Discharging" };
            s.tick(&steady_sample(t, 75.0, bat_state, supply)).unwrap();
            assert!(s.error.is_none(), "unexpected sailing error at tick {step}: {:?}", s.error);
            assert_eq!(s.snapshot()["enabled"], true);
            assert_eq!(s.snapshot()["phase"], "waiting");
            if snapshot_dir_state(&persist_dir) != before_files {
                persistent_writes += 1;
            }
        }
        let after_dir_meta = fs::metadata(&persist_dir).unwrap();
        let after_dir_stamp = (
            after_dir_meta.ino(),
            after_dir_meta.mtime(),
            after_dir_meta.mtime_nsec(),
        );
        assert_eq!(persistent_writes, 0, "steady-state ticks must perform strictly 0 persistent writes");
        assert_eq!(before_dir_stamp, after_dir_stamp, "persistent directory mtime/inode must not change");
        assert!(!persist_dir.join("heartbeat.json").exists());
        assert!(lease_dir.join("heartbeat.json").exists());

        // Restore write permissions so close() can cleanly release hardware and mark recovery inactive.
        fs::set_permissions(&persist_dir, fs::Permissions::from_mode(0o700)).unwrap();
        for name in ["settings.json", "recovery.json"] {
            fs::set_permissions(persist_dir.join(name), fs::Permissions::from_mode(0o600)).unwrap();
        }
        s.close().unwrap();
        assert_eq!(util::read_int(hw.join("max_battery_charge_level")).unwrap(), 80);
        let leftover_ready_or_tmp = fs::read_dir(&lease_dir)
            .unwrap()
            .flatten()
            .filter(|e| {
                let n = e.file_name().to_string_lossy().into_owned();
                (n.starts_with("guard-") && n.ends_with(".ready")) || n.ends_with(".tmp")
            })
            .count();
        assert_eq!(leftover_ready_or_tmp, 0);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn guard_timeout_and_hwmon_drift_across_reboot_restore_original_charge_limit() {
        let root = std::env::temp_dir().join(format!("sailing-drift-{}", util::uuid().unwrap()));
        let sys = root.join("sys");
        let hw3 = sys.join("class/hwmon/hwmon3");
        let persist_dir = root.join("runtime/sailing");
        let lease_dir = root.join("run/sailing");
        fs::create_dir_all(&hw3).unwrap();
        fs::write(hw3.join("name"), "steamdeck_hwmon
").unwrap();
        fs::write(hw3.join("max_battery_charge_level"), "80
").unwrap();

        // 1) Independent guard heartbeat timeout restores charge limit from 70 -> 80 via split lease_dir.
        {
            let mut s = Sailing::with_lease_dir(
                &persist_dir,
                &lease_dir,
                &sys,
                Path::new("/proc"),
                &guard_executable(),
            )
            .unwrap();
            s.now = 50.0;
            s.update_native(true, 80).unwrap();
            s.set_mode(true, 10, &steady_sample(50.0, 76.0, "Not charging", "external"))
                .unwrap();
            assert_eq!(util::read_int(hw3.join("max_battery_charge_level")).unwrap(), 70);
            let session = text(&s.recovery.as_ref().unwrap()["session"]).to_string();
            assert!(lease_dir.join(format!("guard-{session}.ready")).exists());
            assert!(!persist_dir.join(format!("guard-{session}.ready")).exists());

            // Expire lease heartbeat in lease_dir so independent guard triggers restoration.
            util::atomic_json(
                &lease_dir.join("heartbeat.json"),
                &json!({"session": session, "deadline": 0.0}),
            )
            .unwrap();
            let mut child = s.guard.take().unwrap();
            let deadline = Instant::now() + Duration::from_secs(4);
            let status = loop {
                if let Some(st) = child.try_wait().unwrap() {
                    break st;
                }
                assert!(Instant::now() < deadline, "guard did not exit after heartbeat timeout");
                thread::sleep(Duration::from_millis(25));
            };
            assert!(status.success());
            assert_eq!(util::read_int(hw3.join("max_battery_charge_level")).unwrap(), 80);
            let rec = util::bounded_json(&persist_dir.join("recovery.json"), 65536).unwrap();
            assert_eq!(rec["active"], false);
            assert_eq!(rec["result"], "restored");
            let guard_res = util::bounded_json(&lease_dir.join("guard-result.json"), 65536).unwrap();
            assert_eq!(guard_res["result"], "restored");
            s.recovery = None;
            s.close().unwrap();
        }

        // 2) Power-loss reboot: /run lease_dir wiped (plus stale .ready/.tmp left), and hwmon3 -> hwmon4 drift!
        {
            let mut s = Sailing::with_lease_dir(
                &persist_dir,
                &lease_dir,
                &sys,
                Path::new("/proc"),
                &guard_executable(),
            )
            .unwrap();
            s.now = 200.0;
            s.update_native(true, 80).unwrap();
            s.set_mode(true, 10, &steady_sample(200.0, 76.0, "Not charging", "external"))
                .unwrap();
            assert_eq!(util::read_int(hw3.join("max_battery_charge_level")).unwrap(), 70);

            // Simulate abrupt power loss: kill guard without running release(), wipe /run lease_dir,
            // reassign hwmon3 to nvme and move steamdeck_hwmon (still holding owned limit 70!) to hwmon4.
            if let Some(mut child) = s.guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            s.recovery = None;
            s.owner_lock = None;
            drop(s);

            fs::remove_dir_all(&lease_dir).unwrap();
            fs::create_dir_all(&lease_dir).unwrap();
            fs::write(lease_dir.join("guard-deadbeef.ready"), b"{}").unwrap();
            fs::write(lease_dir.join("heartbeat.json.stale.tmp"), b"{}").unwrap();

            let hw4 = sys.join("class/hwmon/hwmon4");
            fs::rename(&hw3, &hw4).unwrap();
            fs::create_dir_all(&hw3).unwrap();
            fs::write(hw3.join("name"), "nvme
").unwrap();
            assert_eq!(util::read_int(hw4.join("max_battery_charge_level")).unwrap(), 70);

            let mut rebooted = Sailing::with_lease_dir(
                &persist_dir,
                &lease_dir,
                &sys,
                Path::new("/proc"),
                &guard_executable(),
            )
            .unwrap();
            assert!(!lease_dir.join("guard-deadbeef.ready").exists());
            assert!(!lease_dir.join("heartbeat.json.stale.tmp").exists());
            assert!(rebooted.orphan.is_some());

            rebooted.now = 10.0;
            rebooted.update_native(true, 80).unwrap();
            assert_eq!(
                util::read_int(hw4.join("max_battery_charge_level")).unwrap(),
                80,
                "reboot recovery must locate drifted hwmon4 via deck_hwmon and restore limit 80"
            );
            let rec = util::bounded_json(&persist_dir.join("recovery.json"), 65536).unwrap();
            assert_eq!(rec["active"], false);
            assert_eq!(rec["result"], "restored");
            rebooted.close().unwrap();
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn lease_directory_isolation_rejects_same_nested_and_aliased_paths_before_tmp_sweep() {
        use std::io::Write;
        use std::os::unix::fs::symlink;

        // 1) Stateless deterministic path derivation checks
        assert_eq!(
            derive_lease_dir_for_runtime(
                Path::new("/home/deck/homebrew/data/power-timeline"),
                Path::new("/run/power-timeline/fan")
            ),
            PathBuf::from("/run/power-timeline/sailing")
        );
        assert_eq!(
            derive_lease_dir_for_runtime(
                Path::new("/fixture/case/data"),
                Path::new("/fixture/case/run/fan")
            ),
            PathBuf::from("/fixture/case/run/sailing")
        );
        assert_eq!(
            derive_lease_dir_for_runtime(
                Path::new("/fixture/case"),
                Path::new("/fixture/case/fan")
            ),
            PathBuf::from("/fixture/case/sailing-lease")
        );

        let base_parent = if Path::new("/fixture/.power-timeline-fixture").exists() {
            PathBuf::from("/fixture")
        } else {
            std::env::temp_dir()
        };
        let root = base_parent.join(format!("sailing-iso-{}", util::uuid().unwrap()));
        let runtime = root.join("other");
        let persist_dir = runtime.join("sailing");
        let sys = root.join("sys");
        let proc_dir = root.join("proc");
        let hw = sys.join("class/hwmon/hwmon0");
        let steam = root.join("steam");
        let fan = root.join("run/fan");
        let clock = root.join("clock.json");
        fs::create_dir_all(&persist_dir).unwrap();
        fs::create_dir_all(&proc_dir).unwrap();
        fs::create_dir_all(&hw).unwrap();
        fs::create_dir_all(&steam).unwrap();
        fs::create_dir_all(&fan).unwrap();
        fs::write(hw.join("name"), "steamdeck_hwmon\n").unwrap();
        fs::write(hw.join("max_battery_charge_level"), "80\n").unwrap();
        fs::write(hw.join("fan1_input"), "3200\n").unwrap();
        fs::write(hw.join("fan1_target"), "0\n").unwrap();
        fs::write(hw.join("fan1_fault"), "0\n").unwrap();
        fs::write(
            &clock,
            r#"{"timestamp":1760000000.0,"monotonic":10.0,"boottime":10.0}"#,
        )
        .unwrap();

        let sentinel_tmp = persist_dir.join("untouched.tmp");
        fs::write(&sentinel_tmp, b"keep-persistent-tmp").unwrap();

        let alias_runtime = root.join("alias-other");
        symlink(&runtime, &alias_runtime).unwrap();
        let dangling_parent = root.join("uncreated/sailing");
        let dangling_link = root.join("dangling-sailing-link");
        symlink(&persist_dir, &dangling_link).unwrap();
        let _ = dangling_parent;

        // 2) Direct Rust Sailing::with_lease_dir & run_guard_with_lease reject identical, parent, child, and symlinked paths BEFORE cleaning .tmp!
        for bad_lease in [
            persist_dir.clone(),
            runtime.clone(),
            persist_dir.join("nested-lease"),
            alias_runtime.join("sailing"),
            dangling_link.clone(),
        ] {
            assert!(
                Sailing::with_lease_dir(
                    &persist_dir,
                    &bad_lease,
                    &sys,
                    Path::new("/proc"),
                    &guard_executable(),
                )
                .is_err(),
                "must reject unsafe lease_dir: {}",
                bad_lease.display()
            );
            assert_eq!(
                fs::read(&sentinel_tmp).unwrap(),
                b"keep-persistent-tmp",
                "persistent untouched.tmp must survive rejected lease_dir {}",
                bad_lease.display()
            );
            assert!(
                run_guard_with_lease(
                    &persist_dir,
                    &bad_lease,
                    "11111111111111111111111111111111",
                    2147483647,
                    "dead",
                    &sys,
                    Path::new("/proc"),
                )
                .is_err()
            );
        }

        // 3) Real CLI entrypoints (/native/fixture-core & /native/production-core inside bwrap)
        if Path::new("/native/fixture-core").exists()
            && Path::new("/fixture/.power-timeline-fixture").exists()
        {
            for bad_cli_lease in [
                persist_dir.clone(),
                runtime.clone(),
                persist_dir.join("sub"),
                alias_runtime.join("sailing"),
                fan.clone(),
            ] {
                let mut child = Command::new("/native/fixture-core")
                    .args([
                        "--fixture-root",
                        "/fixture",
                        "--runtime-dir",
                        runtime.to_str().unwrap(),
                        "--sys-root",
                        sys.to_str().unwrap(),
                        "--proc-root",
                        proc_dir.to_str().unwrap(),
                        "--steam-root",
                        steam.to_str().unwrap(),
                        "--fan-dir",
                        fan.to_str().unwrap(),
                        "--sailing-dir",
                        bad_cli_lease.to_str().unwrap(),
                        "--clock-file",
                        clock.to_str().unwrap(),
                        "--plugin-root",
                        "/app",
                        "--manual",
                    ])
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .spawn()
                    .unwrap();
                child
                    .stdin
                    .as_mut()
                    .unwrap()
                    .write_all(b"{\"id\":1,\"method\":\"shutdown\"}\n")
                    .ok();
                let out = child.wait_with_output().unwrap();
                assert!(
                    !out.status.success(),
                    "CLI must reject conflicting --sailing-dir {}",
                    bad_cli_lease.display()
                );
                let err_msg = String::from_utf8_lossy(&out.stderr);
                assert!(
                    err_msg.contains("Sailing lease directory must be isolated"),
                    "unexpected CLI rejection stderr for {}: {err_msg}",
                    bad_cli_lease.display()
                );
                assert_eq!(
                    fs::read(&sentinel_tmp).unwrap(),
                    b"keep-persistent-tmp",
                    "CLI must fail before cleaning untouched.tmp in persistent dir"
                );
            }

            // Also verify --sailing-guard CLI rejects --lease-dir == persistent_dir
            let guard_conflict = Command::new("/native/fixture-core")
                .args([
                    "--sailing-guard",
                    persist_dir.to_str().unwrap(),
                    "22222222222222222222222222222222",
                    "2147483647",
                    "dead",
                    "--lease-dir",
                    persist_dir.to_str().unwrap(),
                    "--sys-root",
                    sys.to_str().unwrap(),
                    "--proc-root",
                    "/proc",
                ])
                .output()
                .unwrap();
            assert!(!guard_conflict.status.success());
            assert!(
                String::from_utf8_lossy(&guard_conflict.stderr)
                    .contains("Sailing lease directory must be isolated")
            );
            assert_eq!(fs::read(&sentinel_tmp).unwrap(), b"keep-persistent-tmp");

            // Valid separate --sailing-dir starts, cleans ONLY lease_dir .tmp, and leaves persistent untouched.tmp intact!
            let valid_lease = root.join("run/custom-sailing");
            fs::create_dir_all(&valid_lease).unwrap();
            fs::write(valid_lease.join("stale.tmp"), b"remove-me").unwrap();
            let mut valid_child = Command::new("/native/fixture-core")
                .args([
                    "--fixture-root",
                    "/fixture",
                    "--runtime-dir",
                    runtime.to_str().unwrap(),
                    "--sys-root",
                    sys.to_str().unwrap(),
                    "--proc-root",
                    proc_dir.to_str().unwrap(),
                    "--steam-root",
                    steam.to_str().unwrap(),
                    "--fan-dir",
                    fan.to_str().unwrap(),
                    "--sailing-dir",
                    valid_lease.to_str().unwrap(),
                    "--clock-file",
                    clock.to_str().unwrap(),
                    "--plugin-root",
                    "/app",
                    "--manual",
                ])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap();
            valid_child
                .stdin
                .as_mut()
                .unwrap()
                .write_all(b"{\"id\":1,\"method\":\"shutdown\"}\n")
                .unwrap();
            let valid_out = valid_child.wait_with_output().unwrap();
            assert!(
                valid_out.status.success(),
                "valid separate --sailing-dir failed: {}",
                String::from_utf8_lossy(&valid_out.stderr)
            );
            assert!(!valid_lease.join("stale.tmp").exists());
            assert_eq!(fs::read(&sentinel_tmp).unwrap(), b"keep-persistent-tmp");
        }

        if Path::new("/native/production-core").exists() {
            let prod_out = Command::new("/native/production-core")
                .args([
                    "--runtime-dir",
                    runtime.to_str().unwrap(),
                    "--sailing-dir",
                    root.join("run/sailing").to_str().unwrap(),
                ])
                .output()
                .unwrap();
            assert!(!prod_out.status.success());
            assert!(
                String::from_utf8_lossy(&prod_out.stderr)
                    .contains("Fixture flags are unavailable in production builds")
            );
        }

        let _ = fs::remove_dir_all(&root);
    }
}
