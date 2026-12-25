//! Charge hysteresis and the independently surviving restoration process.
use crate::util::{self, Error, Result, error, num, text};
use serde_json::{Value, json};
use std::{
    fs::{self, File, OpenOptions},
    os::{
        fd::AsRawFd,
        unix::{fs::OpenOptionsExt, process::CommandExt},
    },
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

pub const NATIVE_LEASE: f64 = 15.0;
pub const GUARD_LEASE: f64 = 10.0;
pub const RESPONSE_SECONDS: f64 = 60.0;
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
pub fn is_deck_hwmon_name(name: &str) -> bool {
    matches!(name.trim(), "steamdeck_hwmon" | "jupiter")
}
pub fn hwmon(sys: &Path) -> Result<PathBuf> {
    let matches: Vec<_> = util::children(sys.join("class/hwmon"))
        .into_iter()
        .filter(|p| fs::read_to_string(p.join("name")).is_ok_and(|s| is_deck_hwmon_name(&s)))
        .collect();
    if matches.len() != 1 {
        return error("Steam Deck interface is missing or ambiguous");
    }
    Ok(fs::canonicalize(&matches[0])?)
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
pub fn restore_owned(directory: &Path, session: &str, sys: &Path) -> Result<String> {
    let _lock = FileLock::take(&directory.join("hardware.lock"), false)?;
    let path = directory.join("recovery.json");
    let mut record = util::bounded_json(&path, 65536)?;
    if record["session"] != session || record["active"] != true {
        return Ok("released".into());
    }
    let hardware = hwmon(sys)?.join("max_battery_charge_level");
    if fs::canonicalize(
        record["hardware"]
            .as_str()
            .ok_or_else(|| Error("Invalid recovery hardware".into()))?,
    )? != hardware
    {
        return error("Charge recovery hardware does not match the Steam Deck interface");
    }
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
    util::atomic_json(
        &directory.join(format!("guard-{session}.ready")),
        &json!({"session":session,"pid":std::process::id()}),
    )?;
    loop {
        let record = util::bounded_json(&directory.join("recovery.json"), 65536)?;
        if record["session"] != session || record["active"] != true {
            return Ok(());
        }
        let heartbeat = util::bounded_json(&directory.join("heartbeat.json"), 65536).ok();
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
    util::atomic_json(
        &directory.join("guard-result.json"),
        &match &result {
            Ok(reason) => json!({"session":session,"result":reason}),
            Err(e) => json!({"session":session,"error":e.to_string()}),
        },
    )?;
    result.map(|_| ())
}
pub struct Sailing {
    pub directory: PathBuf,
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
    pub fn new(directory: &Path, sys: &Path, proc: &Path, executable: &Path) -> Result<Self> {
        fs::create_dir_all(directory)?;
        let owner_lock = Some(FileLock::take(&directory.join("owner.lock"), true)?);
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
                &self.directory.join("heartbeat.json"),
                &json!({"session":record["session"],"deadline":util::clock(libc::CLOCK_MONOTONIC)+GUARD_LEASE}),
            )?;
        }
        Ok(())
    }
    fn start_guard(&mut self) -> Result<()> {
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
        let ready = self.directory.join(format!("guard-{session}.ready"));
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
            let _ = fs::remove_file(self.directory.join(format!("guard-{session}.ready")));
            self.recovery = None;
        }
        if let Some(mut guard) = self.guard.take() {
            let deadline = Instant::now() + Duration::from_secs(3);
            loop {
                if let Some(status) = guard.try_wait()? {
                    if !status.success() {
                        return error("Charge restoration guard exited unsuccessfully");
                    }
                    break;
                }
                if Instant::now() >= deadline {
                    guard.kill()?;
                    guard.wait()?;
                    return error("Charge restoration guard did not exit normally");
                }
                thread::sleep(Duration::from_millis(20));
            }
        }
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
            let hardware = hwmon(&self.sys)?.join("max_battery_charge_level");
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
        if self.hardware_value != Some(target)
            || changed
            || initial
            || newly_owned
            || self.last_supply.as_deref() == Some("battery")
        {
            self.apply(target)?;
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
