//! Independent fan ownership and idempotent recovery, retained outside the package.
use crate::{
    fan_bus,
    sailing::{self, FileLock},
    system,
    util::{self, Error, Result, error, text},
};
use serde_json::{Value, json};
use std::{
    fs,
    os::unix::{fs::PermissionsExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};
pub const MAX_RPM: i64 = 7300;
pub const LEASE_SECONDS: f64 = 10.0;
pub const FAN_START_SECONDS: f64 = 15.0;
pub const FAN_SERVICE: &str = "jupiter-fan-control.service";
#[derive(Debug)]
pub struct FanError {
    pub reason: String,
    pub message: String,
}
impl FanError {
    pub fn new(reason: &str, message: impl Into<String>) -> Self {
        Self {
            reason: reason.into(),
            message: message.into(),
        }
    }
}
impl std::fmt::Display for FanError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for FanError {}
impl From<Error> for FanError {
    fn from(e: Error) -> Self {
        Self::new("monitor_failed", e.0)
    }
}
impl From<std::io::Error> for FanError {
    fn from(e: std::io::Error) -> Self {
        Self::new("monitor_failed", e.to_string())
    }
}
impl From<FanError> for Error {
    fn from(e: FanError) -> Self {
        Self(e.message)
    }
}
pub type FanResult<T> = std::result::Result<T, FanError>;
#[derive(Clone)]
pub struct FanHardware {
    pub path: PathBuf,
}
impl FanHardware {
    pub fn new(sys: &Path) -> FanResult<Self> {
        let path = sailing::hwmon(sys).map_err(|e| {
            // No Steam Deck interface at all is other hardware, not a fault.
            let deck = util::children(sys.join("class/hwmon")).iter().any(|p| {
                fs::read_to_string(p.join("name")).is_ok_and(|s| s.trim() == "steamdeck_hwmon")
            });
            FanError::new(if deck { "hardware_missing" } else { "unsupported_hardware" }, e.0)
        })?;
        let hardware = Self { path };
        hardware.read()?;
        Ok(hardware)
    }
    pub fn read(&self) -> FanResult<Value> {
        let read = || -> Result<Value> {
            let target = util::read_int(self.path.join("fan1_target"))?;
            let actual = util::read_int(self.path.join("fan1_input"))?;
            let fault = util::read_int(self.path.join("fan1_fault"))?;
            if !(0..=MAX_RPM).contains(&target) || actual < 0 || !(0..=1).contains(&fault) {
                return error("Invalid fan readings");
            }
            Ok(json!({"target_rpm":target,"actual_rpm":actual,"fault":fault==1}))
        };
        read().map_err(|e| {
            FanError::new("hardware_missing", format!("Fan readings unavailable: {e}"))
        })
    }
    pub fn write(&self, target: i64) -> FanResult<()> {
        if ![0, MAX_RPM].contains(&target) {
            return Err(FanError::new(
                "hardware_failed",
                "Only automatic and maximum fan targets are supported",
            ));
        }
        fs::write(self.path.join("fan1_target"), format!("{target}\n"))?;
        if self.read()?["target_rpm"] != target {
            return Err(FanError::new(
                "hardware_failed",
                "Fan target did not read back",
            ));
        }
        Ok(())
    }
}
#[derive(Clone, Debug)]
pub struct Service {
    pub active: String,
    pub sub: String,
    pub job: u64,
    pub invocation: String,
}
pub trait FanSystem: Send {
    fn service(&mut self) -> FanResult<Service>;
    fn downloads(&mut self) -> FanResult<bool>;
    fn sleeping(&mut self) -> FanResult<bool>;
    fn set_service(&mut self, active: bool) -> FanResult<()>;
}
pub struct FanSession {
    pub directory: PathBuf,
    pub hardware: FanHardware,
    pub system: Box<dyn FanSystem>,
    pub record: Value,
    pub running_since: Option<f64>,
}
impl FanSession {
    pub fn save(&mut self, changes: Value) -> FanResult<()> {
        self.record
            .as_object_mut()
            .ok_or_else(|| FanError::new("recovery_failed", "Invalid fan recovery record"))?
            .extend(changes.as_object().unwrap().clone());
        self.record
            .as_object_mut()
            .unwrap()
            .extend(self.hardware.read()?.as_object().unwrap().clone());
        self.record["updated_at"] = json!(util::now());
        util::atomic_json(&self.directory.join("state.json"), &self.record)?;
        Ok(())
    }
    pub fn activate(&mut self) -> FanResult<()> {
        let reading = self.hardware.read()?;
        let service = self.system.service()?;
        if self.system.sleeping()? {
            return Err(FanError::new(
                "sleeping",
                "Sleep is being prepared; maximum fan control was not started",
            ));
        }
        if self.system.downloads()? {
            return Err(FanError::new(
                "download_mode",
                "Low-power download mode owns fan control",
            ));
        }
        if reading["fault"] == true {
            return Err(FanError::new(
                "fan_fault",
                "The fan reports a hardware fault",
            ));
        }
        if service.job != 0
            || ![("active", "running"), ("inactive", "dead")]
                .contains(&(service.active.as_str(), service.sub.as_str()))
        {
            return Err(FanError::new(
                "external_control",
                "The official fan service is changing state",
            ));
        }
        let original = if service.active == "active" {
            "os"
        } else {
            "ec"
        };
        if original == "ec" && reading["target_rpm"] != 0 {
            return Err(FanError::new(
                "external_control",
                "A manual fan target already exists",
            ));
        }
        self.save(json!({"active":true,"original_mode":original,"original_invocation":service.invocation,"initial_target":reading["target_rpm"],"stage":"stopping","phase":"starting","mode":null}))?;
        if original == "os" {
            self.system.set_service(false)?;
        }
        let service = self.system.service()?;
        if (service.active.as_str(), service.sub.as_str()) != ("inactive", "dead")
            || service.job != 0
            || self.system.downloads()?
        {
            return Err(FanError::new(
                "external_control",
                "Fan ownership changed while stopping the official service",
            ));
        }
        if self.hardware.read()?["target_rpm"] != 0 {
            return Err(FanError::new(
                "external_control",
                "The official service did not return fan control to the EC",
            ));
        }
        if self.system.sleeping()? {
            return Err(FanError::new("sleeping", "Sleep began before fan takeover"));
        }
        self.save(json!({"stage":"writing"}))?;
        // A manual owner can arrive while checking sleep or persisting the journal.
        if util::read_int(self.hardware.path.join("fan1_target"))? != 0 {
            let conflict = FanError::new(
                "external_control",
                "A manual fan target appeared before maximum fan control was started",
            );
            // We never wrote the target. Recovery must leave it alone even when it equals MAX_RPM.
            self.save(json!({"active":false,"stage":"released","phase":"conflict","reason":conflict.reason,"error":conflict.message}))?;
            return Err(conflict);
        }
        self.hardware.write(MAX_RPM)?;
        self.running_since = Some(util::clock(libc::CLOCK_MONOTONIC));
        self.save(json!({"stage":"maximum","phase":"maximum","mode":"maximum","reason":null,"error":null,"ready":true}))
    }
    pub fn check(&mut self) -> FanResult<bool> {
        let service = self.system.service()?;
        let downloads = self.system.downloads()?;
        let reading = self.hardware.read()?;
        if downloads
            || service.active != "inactive"
            || service.job != 0
            || reading["target_rpm"] != MAX_RPM
        {
            self.save(json!({"active":false,"mode":null,"phase":"conflict","stage":"released","reason":if downloads{"download_mode"}else{"external_control"},"error":"Fan ownership changed outside Power Timeline"}))?;
            return Ok(false);
        }
        if reading["fault"] == true {
            return Err(FanError::new(
                "fan_fault",
                "The fan reports a hardware fault",
            ));
        }
        if reading["actual_rpm"] == 0
            && self
                .running_since
                .is_some_and(|s| util::clock(libc::CLOCK_MONOTONIC) - s >= FAN_START_SECONDS)
        {
            return Err(FanError::new(
                "fan_stalled",
                "Fan speed is still zero after requesting maximum for 15 seconds",
            ));
        }
        self.save(json!({}))?;
        Ok(true)
    }
    pub fn restore(&mut self, reason: Option<&str>, error: Option<&str>) -> FanResult<()> {
        if self.record["active"] != true {
            return Ok(());
        }
        let service = self.system.service()?;
        let downloads = self.system.downloads()?;
        let target = self.hardware.read()?["target_rpm"].as_i64().unwrap();
        let stage = text(&self.record["stage"]);
        if stage == "stopping"
            && service.active == "active"
            && self.record["original_invocation"] == service.invocation
        {
            return self.save(json!({"active":false,"mode":"automatic","phase":if error.is_some(){"error"}else{"automatic"},"stage":"released","reason":reason,"error":error}));
        }
        let allowed = match stage {
            "stopping" => vec![
                0,
                MAX_RPM,
                self.record["initial_target"].as_i64().ok_or_else(|| {
                    FanError::new("recovery_failed", "Invalid initial fan target")
                })?,
            ],
            "writing" | "restoring" => vec![0, MAX_RPM],
            "maximum" => vec![MAX_RPM],
            _ => {
                return Err(FanError::new(
                    "recovery_failed",
                    "Invalid fan recovery stage",
                ));
            }
        };
        if downloads
            || service.active != "inactive"
            || service.job != 0
            || !allowed.contains(&target)
        {
            return self.save(json!({"active":false,"mode":null,"phase":"conflict","stage":"released","reason":if downloads{"download_mode"}else{"external_control"},"error":"External fan control was left unchanged"}));
        }
        self.save(json!({"stage":"restoring","phase":"restoring","mode":null}))?;
        self.hardware.write(0)?;
        if self.record["original_mode"] == "os" {
            if let Err(e) = self.system.set_service(true) {
                return self.save(json!({"active":false,"stage":"released","mode":"automatic","phase":"error","reason":"restore_degraded","error":format!("EC automatic control restored; OS service restoration failed: {e}")}));
            }
        }
        self.save(json!({"active":false,"stage":"released","mode":"automatic","phase":if error.is_some(){"error"}else{"automatic"},"reason":reason,"error":error}))
    }
}
static STOP: AtomicBool = AtomicBool::new(false);
extern "C" fn stop(_: libc::c_int) {
    STOP.store(true, Ordering::Release);
}
pub fn run_worker(
    directory: &Path,
    session: &str,
    sys: &Path,
    proc: &Path,
    cleanup: bool,
) -> Result<()> {
    let _lock = FileLock::take(&directory.join("worker.lock"), false)?;
    let record = util::bounded_json(&directory.join("state.json"), 65536)?;
    if record["session"] != session || (cleanup && record["active"] != true) {
        return Ok(());
    }
    let (mut record, mut core) = (record, None);
    let work = (|| -> FanResult<()> {
        let hardware = FanHardware::new(sys)?;
        let system = fan_bus::connect(sys, directory, !cleanup)?;
        core = Some(FanSession {
            directory: directory.into(),
            hardware,
            system,
            record: record.clone(),
            running_since: None,
        });
        let core = core.as_mut().unwrap();
        if cleanup {
            return core.restore(Some("owner_lost"), None);
        }
        STOP.store(false, Ordering::Release);
        unsafe {
            libc::signal(libc::SIGTERM, stop as *const () as libc::sighandler_t);
            libc::signal(libc::SIGINT, stop as *const () as libc::sighandler_t);
        }
        core.activate()?;
        let mut sleeping = false;
        while !STOP.load(Ordering::Acquire) && !directory.join(format!("stop-{session}")).exists() {
            if core.system.sleeping()? {
                sleeping = true;
                break;
            }
            let heartbeat = util::bounded_json(&directory.join("heartbeat.json"), 65536).ok();
            let fresh = heartbeat.is_some_and(|h| {
                h["session"] == session
                    && h["deadline"]
                        .as_f64()
                        .is_some_and(|d| util::clock(libc::CLOCK_MONOTONIC) < d)
            });
            let owner = core.record["owner_pid"]
                .as_u64()
                .and_then(|n| u32::try_from(n).ok());
            let alive = owner
                .and_then(|pid| sailing::owner_start(proc, pid).ok())
                .is_some_and(|start| core.record["owner_start"] == start);
            if !fresh || !alive {
                core.restore(Some("owner_lost"), None)?;
                break;
            }
            if !core.check()? {
                break;
            }
            thread::sleep(Duration::from_millis(100));
        }
        core.restore(if sleeping { Some("sleeping") } else { None }, None)
    })();
    if let Err(e) = work {
        if let Some(core) = &mut core {
            if core.record["active"] == true {
                if let Err(recovery) = core.restore(Some(&e.reason), Some(&e.message)) {
                    core.record["phase"] = json!("error");
                    core.record["mode"] = Value::Null;
                    core.record["reason"] = json!("recovery_failed");
                    core.record["error"] = json!(format!("{e}; recovery failed: {recovery}"));
                    util::atomic_json(&directory.join("state.json"), &core.record)?;
                    return Err(recovery.into());
                }
                return Ok(());
            }
            record = core.record.clone();
        }
        record["active"] = json!(false);
        record["mode"] = Value::Null;
        record["phase"] = json!(if ["external_control", "download_mode"]
            .contains(&e.reason.as_str())
        {
            "conflict"
        } else {
            "error"
        });
        record["reason"] = json!(e.reason);
        record["error"] = json!(e.message);
        record["updated_at"] = json!(util::now());
        util::atomic_json(&directory.join("state.json"), &record)?;
    }
    Ok(())
}
pub fn systemd_argument(value: &str) -> String {
    format!(
        "\"{}\"",
        value
            .replace('%', "%%")
            .replace('\\', "\\\\")
            .replace('"', "\\\"")
    )
}
fn command(args: Vec<String>, check: bool) -> Result<String> {
    system::command(&args, Duration::from_secs(12), check, 1024 * 1024)
}
pub struct FanController {
    pub directory: PathBuf,
    pub sys: PathBuf,
    pub proc: PathBuf,
    pub session: Option<String>,
    pub record: Value,
    executable: PathBuf,
    owner_lock: Option<FileLock>,
    worker: Option<Child>,
    closed: bool,
    last_probe: Instant,
}
impl FanController {
    pub fn new(directory: &Path, sys: &Path, proc: &Path, executable: &Path) -> Result<Self> {
        fs::create_dir_all(directory)?;
        let owner_lock = Some(FileLock::take(&directory.join("owner.lock"), true)?);
        let mut result = Self {
            directory: directory.into(),
            sys: sys.into(),
            proc: proc.into(),
            session: None,
            record: json!({"active":false,"available":false,"phase":"unavailable"}),
            executable: executable.into(),
            owner_lock,
            worker: None,
            closed: false,
            last_probe: Instant::now(),
        };
        let path = directory.join("state.json");
        if path.exists() {
            let previous = util::bounded_json(&path, 65536)?;
            let session = text(&previous["session"]);
            if session.len() != 32 || !session.bytes().all(|b| b.is_ascii_hexdigit()) {
                return error("Invalid fan recovery session");
            }
            result.session = Some(session.into());
            result.record = previous;
            result.stop_owned()?;
            result.session = None;
        }
        result.probe();
        Ok(result)
    }
    fn load(&mut self) -> Result<()> {
        let path = self.directory.join("state.json");
        if let Some(session) = &self.session {
            if path.exists() {
                let value = util::bounded_json(&path, 65536)?;
                if value["session"] == *session {
                    self.record = value;
                }
            }
        }
        Ok(())
    }
    pub fn heartbeat(&mut self) -> Result<()> {
        self.load()?;
        if self.record["active"] == true {
            if let Some(session) = &self.session {
                util::atomic_json(
                    &self.directory.join("heartbeat.json"),
                    &json!({"session":session,"deadline":util::clock(libc::CLOCK_MONOTONIC)+LEASE_SECONDS}),
                )?;
            }
        }
        Ok(())
    }
    pub fn snapshot(&mut self) -> Result<Value> {
        self.load()?;
        let mut value = self.record.clone();
        match FanHardware::new(&self.sys).and_then(|h| h.read()) {
            Ok(reading) => {
                value
                    .as_object_mut()
                    .unwrap()
                    .extend(reading.as_object().unwrap().clone());
                if value["active"] == true
                    && value["mode"] == "maximum"
                    && value["target_rpm"] != MAX_RPM
                {
                    value["mode"] = Value::Null;
                    value["phase"] = json!("restoring");
                }
            }
            Err(e) => {
                value = json!({"available":false,"mode":null,"phase":"unavailable","target_rpm":null,"actual_rpm":null,"fault":null,"reason":e.reason,"error":e.message});
            }
        }
        value["updated_at"] = json!(util::now());
        let mut out = json!({});
        for key in [
            "available",
            "mode",
            "phase",
            "target_rpm",
            "actual_rpm",
            "fault",
            "original_mode",
            "reason",
            "error",
            "updated_at",
        ] {
            out[key] = value[key].clone();
        }
        Ok(out)
    }
    fn probe(&mut self) {
        let result = (|| -> FanResult<Value> {
            let reading = FanHardware::new(&self.sys)?.read()?;
            let service = {
                #[cfg(feature = "fixture")]
                if self.sys.starts_with("/fixture") {
                    fan_bus::connect(&self.sys, &self.directory, false)?.service()?
                } else {
                    self.probe_service()?
                }
                #[cfg(not(feature = "fixture"))]
                self.probe_service()?
            };
            let automatic = service.job == 0
                && ((service.active == "active" && service.sub == "running")
                    || (service.active == "inactive"
                        && service.sub == "dead"
                        && reading["target_rpm"] == 0));
            let fault = reading["fault"] == true;
            let mut value = json!({"active":false,"available":true,"mode":if automatic{json!("automatic")}else{Value::Null},"phase":if fault{"error"}else if automatic{"automatic"}else{"conflict"},"original_mode":null,"reason":if fault{json!("fan_fault")}else if automatic{Value::Null}else{json!("external_control")},"error":if fault{json!("Fan hardware fault")}else if automatic{Value::Null}else{json!("Fan control is owned elsewhere")},"updated_at":util::now()});
            value
                .as_object_mut()
                .unwrap()
                .extend(reading.as_object().unwrap().clone());
            Ok(value)
        })();
        self.record=result.unwrap_or_else(|e|json!({"active":false,"available":false,"mode":null,"phase":"unavailable","target_rpm":null,"actual_rpm":null,"fault":null,"reason":e.reason,"error":e.message,"updated_at":util::now()}));
        self.last_probe = Instant::now();
    }
    fn probe_service(&self) -> FanResult<Service> {
        let output = command(
            vec![
                "/usr/bin/systemctl".into(),
                "show".into(),
                FAN_SERVICE.into(),
                "-p".into(),
                "ActiveState".into(),
                "-p".into(),
                "SubState".into(),
                "-p".into(),
                "Job".into(),
            ],
            true,
        )?;
        let fields: std::collections::BTreeMap<_, _> =
            output.lines().filter_map(|s| s.split_once('=')).collect();
        Ok(Service {
            active: fields
                .get("ActiveState")
                .ok_or_else(|| FanError::new("monitor_failed", "Missing fan service state"))?
                .to_string(),
            sub: fields
                .get("SubState")
                .ok_or_else(|| FanError::new("monitor_failed", "Missing fan service substate"))?
                .to_string(),
            job: if fields.get("Job") == Some(&"") { 0 } else { 1 },
            invocation: String::new(),
        })
    }
    pub fn status(&mut self) -> Result<Value> {
        self.load()?;
        if self.record["active"] != true
            && self.session.is_none()
            && self.last_probe.elapsed() >= Duration::from_secs(2)
        {
            self.probe();
        }
        self.snapshot()
    }
    fn unit_state(&self, unit: &str) -> Result<std::collections::BTreeMap<String, String>> {
        let output = command(
            vec![
                "/usr/bin/systemctl".into(),
                "show".into(),
                unit.into(),
                "-p".into(),
                "LoadState".into(),
                "-p".into(),
                "ActiveState".into(),
                "-p".into(),
                "SubState".into(),
                "-p".into(),
                "Job".into(),
            ],
            false,
        )?;
        let fields: std::collections::BTreeMap<_, _> = output
            .lines()
            .filter_map(|s| s.split_once('='))
            .map(|(k, v)| (k.into(), v.into()))
            .collect();
        if !fields.contains_key("ActiveState") || !fields.contains_key("LoadState") {
            return error("Cannot confirm the previous fan worker has stopped");
        }
        Ok(fields)
    }
    fn stop_owned(&mut self) -> Result<()> {
        let Some(session) = self.session.clone() else {
            return Ok(());
        };
        #[cfg(feature = "fixture")]
        if self.sys.starts_with("/fixture") {
            fs::write(self.directory.join(format!("stop-{session}")), b"stop")?;
            if let Some(mut worker) = self.worker.take() {
                let until = Instant::now() + Duration::from_secs(5);
                loop {
                    if let Some(status) = worker.try_wait()? {
                        if !status.success() {
                            return error("Fan worker exited unsuccessfully");
                        }
                        break;
                    }
                    if Instant::now() >= until {
                        worker.kill()?;
                        worker.wait()?;
                        return error("Fan worker did not exit normally");
                    }
                    thread::sleep(Duration::from_millis(20));
                }
            }
            self.load()?;
            if self.record["active"] == true {
                run_worker(
                    &self.directory,
                    &session,
                    &self.sys,
                    Path::new("/proc"),
                    true,
                )?;
                self.load()?;
            }
            return if self.record["active"] == true {
                error("Fan restoration remains incomplete")
            } else {
                Ok(())
            };
        }
        let unit = format!("power-timeline-fan-{session}.service");
        let before = self.unit_state(&unit)?;
        if before["LoadState"] != "not-found"
            && !["inactive", "failed"].contains(&before["ActiveState"].as_str())
        {
            command(
                vec!["/usr/bin/systemctl".into(), "stop".into(), unit.clone()],
                true,
            )?;
        }
        let after = self.unit_state(&unit)?;
        if !["inactive", "failed"].contains(&after["ActiveState"].as_str())
            || after.get("Job").is_none_or(|v| !v.is_empty())
        {
            return error("The old fan worker is still running");
        }
        self.load()?;
        if self.record["active"] == true {
            let worker = self.directory.join("worker");
            if !worker.is_file() {
                return error("Independent fan recovery program is missing");
            }
            command(
                vec![
                    worker.to_string_lossy().into(),
                    "--fan-cleanup".into(),
                    self.directory.to_string_lossy().into(),
                    session,
                ],
                true,
            )?;
            self.load()?;
            if self.record["active"] == true {
                return error("Fan restoration remains incomplete");
            }
        }
        Ok(())
    }
    pub fn set_mode(&mut self, mode: &str) -> Result<Value> {
        if !["automatic", "maximum"].contains(&mode) {
            return error("Unknown fan mode");
        }
        if self.closed {
            return error("Fan control is stopping");
        }
        self.load()?;
        if mode == "automatic" {
            self.stop_owned()?;
            if self.record["reason"] != "restore_degraded" {
                self.session = None;
                self.probe();
            }
            return self.snapshot();
        }
        FanHardware::new(&self.sys)?;
        if self.record["active"] == true && self.record["mode"] == "maximum" {
            return self.snapshot();
        }
        self.stop_owned()?;
        let worker = self.directory.join("worker");
        let temporary = self.directory.join("worker.new");
        fs::copy(&self.executable, &temporary)?;
        fs::set_permissions(&temporary, fs::Permissions::from_mode(0o700))?;
        fs::rename(temporary, &worker)?;
        let session = util::uuid()?.replace('-', "");
        self.session = Some(session.clone());
        let pid = std::process::id();
        let start = sailing::owner_start(Path::new("/proc"), pid)?;
        self.record = json!({"session":session,"owner_pid":pid,"owner_start":start,"active":false,"available":true,"mode":null,"phase":"starting","stage":"prepared","target_rpm":null,"actual_rpm":null,"fault":null,"original_mode":null,"reason":null,"error":null,"ready":false,"updated_at":util::now()});
        util::atomic_json(&self.directory.join("state.json"), &self.record)?;
        util::atomic_json(
            &self.directory.join("heartbeat.json"),
            &json!({"session":session,"deadline":util::clock(libc::CLOCK_MONOTONIC)+LEASE_SECONDS}),
        )?;
        let result = (|| {
            #[cfg(feature = "fixture")]
            if self.sys.starts_with("/fixture") {
                let mut command = Command::new(&worker);
                command
                    .args([
                        "--fan-worker",
                        self.directory.to_str().unwrap(),
                        &session,
                        "--sys-root",
                        self.sys.to_str().unwrap(),
                        "--proc-root",
                        "/proc",
                    ])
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
                self.worker = Some(command.spawn()?);
            } else {
                self.launch_systemd(&worker, &session)?;
            }
            #[cfg(not(feature = "fixture"))]
            self.launch_systemd(&worker, &session)?;
            let deadline = Instant::now() + Duration::from_secs(20);
            while Instant::now() < deadline {
                self.load()?;
                self.heartbeat()?;
                if self.record["ready"] == true || self.record["error"].is_string() {
                    return self.snapshot();
                }
                if let Some(worker) = &mut self.worker {
                    if worker.try_wait()?.is_some() {
                        return error("Fan owner exited before becoming ready");
                    }
                }
                thread::sleep(Duration::from_millis(25));
            }
            error("Fan owner did not become ready")
        })();
        if result.is_err() {
            self.stop_owned()?;
        }
        result
    }
    fn launch_systemd(&self, worker: &Path, session: &str) -> Result<()> {
        let cleanup = [
            worker.to_string_lossy().to_string(),
            "--fan-cleanup".into(),
            self.directory.to_string_lossy().into(),
            session.into(),
        ]
        .iter()
        .map(|v| systemd_argument(v))
        .collect::<Vec<_>>()
        .join(" ");
        command(
            vec![
                "/usr/bin/systemd-run".into(),
                "--quiet".into(),
                "--collect".into(),
                format!("--unit=power-timeline-fan-{session}.service"),
                "--property=Type=exec".into(),
                "--property=KillMode=control-group".into(),
                "--property=TimeoutStopSec=15".into(),
                "--property=Restart=no".into(),
                "--property=Description=Power Timeline temporary maximum fan control".into(),
                format!("--property=ExecStopPost={cleanup}"),
                worker.to_string_lossy().into(),
                "--fan-worker".into(),
                self.directory.to_string_lossy().into(),
                session.into(),
            ],
            true,
        )?;
        Ok(())
    }
    pub fn close(&mut self) -> Result<()> {
        self.closed = true;
        let result = self.stop_owned();
        self.owner_lock = None;
        result
    }
}
