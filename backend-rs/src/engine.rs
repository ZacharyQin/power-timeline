use crate::{
    attribution,
    data_storage::{CATEGORIES, DataStorage},
    games::GameTracker,
    health::BatteryHealth,
    icons::GameIcons,
    model::{ClockReading, discontinuity},
    power_flow::{self, ECInput},
    power_info::PowerInfo,
    recorder::Recorder,
    storage_operations::StorageOperations,
    system,
    telemetry::Telemetry,
    util::{self, Error, Result, array, error, num, text},
};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

pub type Event = (String, Value);
pub trait Controls: Send {
    fn tick(&mut self, sample: &Value) -> Result<()>;
    fn fan_status(&mut self) -> Result<Value>;
    fn fan_mode(&mut self, mode: &str) -> Result<Value>;
    fn sailing_status(&self) -> Value;
    fn sailing_native(&mut self, enabled: bool, limit: i64) -> Result<Value>;
    fn sailing_mode(&mut self, enabled: bool, delta: i64, sample: &Value) -> Result<Value>;
    fn settings_orphaned(&self) -> bool;
    fn owns_settings(&self) -> bool;
    fn release_settings(&mut self) -> Result<()>;
    fn settings_cleared(&mut self);
    fn take_events(&mut self) -> Vec<Event>;
    fn close(&mut self) -> Result<()>;
}
#[derive(Clone)]
pub struct Config {
    pub runtime: PathBuf,
    pub settings: Option<PathBuf>,
    pub sys_root: PathBuf,
    pub proc_root: PathBuf,
    pub steam_root: PathBuf,
    pub plugin_root: PathBuf,
    pub fan_directory: PathBuf,
    pub clock_file: Option<PathBuf>,
    pub manual: bool,
    pub max_bytes: u64,
}
impl Config {
    pub fn clock(&self) -> Result<ClockReading> {
        #[cfg(feature = "fixture")]
        if let Some(path) = &self.clock_file {
            return crate::storage::sample_clock(&util::bounded_json(path, 65536)?);
        }
        Ok(ClockReading {
            timestamp: util::now(),
            monotonic: util::clock(libc::CLOCK_MONOTONIC),
            boottime: util::clock(libc::CLOCK_BOOTTIME),
        })
    }
}
pub struct Engine {
    pub config: Config,
    pub recorder: Recorder,
    pub data: DataStorage,
    pub operations: StorageOperations,
    pub telemetry: Telemetry,
    pub tracker: GameTracker,
    pub icons: GameIcons,
    pub health: BatteryHealth,
    power_info: PowerInfo,
    ec: ECInput,
    pub controls: Option<Box<dyn Controls>>,
    pub failure: Option<String>,
    pub health_error: Option<String>,
    pub fan_error: Option<String>,
    pub sailing_error: Option<String>,
    pub stopping: bool,
    flow: Value,
    previous: Option<Value>,
    previous_games: Vec<Value>,
    name_revision: Option<u64>,
    next_health: f64,
    events: Vec<Event>,
    prepared: bool,
}
impl Engine {
    pub fn new(config: Config) -> Result<Self> {
        let clock = config.clock()?;
        let data = DataStorage::new(&config.runtime, config.settings.as_deref())?;
        let operations = StorageOperations::new(&data.runtime, clock.timestamp)?;
        let mut recorder = Recorder::new(&data.runtime, 1.0, config.max_bytes)?;
        let startup = recorder.start();
        let prepared = startup.is_ok();
        let failure = startup.err().map(|e| e.to_string());
        let telemetry = Telemetry::new(&config.sys_root);
        let tracker = GameTracker::new(&config.proc_root, &config.steam_root);
        let icons = GameIcons::new(&config.steam_root, Some(&data.runtime));
        let health = BatteryHealth::new(&data.runtime);
        let ec = ECInput::new(&config.sys_root);
        Ok(Self {
            config,
            recorder,
            data,
            operations,
            telemetry,
            tracker,
            icons,
            health,
            power_info: PowerInfo::default(),
            ec,
            controls: None,
            failure,
            health_error: None,
            fan_error: None,
            sailing_error: None,
            stopping: false,
            flow: Value::Null,
            previous: None,
            previous_games: Vec::new(),
            name_revision: None,
            next_health: 0.0,
            events: Vec::new(),
            prepared,
        })
    }
    pub fn take_events(&mut self) -> Vec<Event> {
        if let Some(controls) = &mut self.controls {
            self.events.extend(controls.take_events());
        }
        std::mem::take(&mut self.events)
    }
    pub fn snapshot(&self) -> Result<Value> {
        let mut result = self.recorder.snapshot()?;
        result["power_flow"] = self.flow.clone();
        if let Some(failure) = &self.failure {
            result["status"] = json!("error");
            result["error"] = json!(failure);
        }
        Ok(result)
    }
    pub fn tick(&mut self) -> Result<()> {
        if self.stopping {
            return Ok(());
        }
        let clock = self.config.clock()?;
        #[cfg(feature = "fixture")]
        if self.config.runtime.join(".fixture-sensor-failure").exists() {
            fs::remove_file(self.config.runtime.join(".fixture-sensor-failure"))?;
            self.recorder.fail("fixture sensor I/O failure");
            self.failure = self.recorder.error.clone();
            self.events
                .push(("snapshot_changed".into(), self.snapshot()?));
            return Ok(());
        }
        if self.prepared && self.recorder.status == "recording" {
            let (mut sample, flow) = self.read_flow(clock);
            sample["temperatures_mc"] = json!(self.telemetry.thermal.temperatures());
            let games = self.tracker.scan();
            let estimates = match &self.previous {
                Some(previous)
                    if discontinuity(
                        crate::storage::sample_clock(previous)?,
                        crate::storage::sample_clock(&sample)?,
                        1.0,
                    )
                    .is_none() =>
                {
                    attribution::between(previous, &sample, &self.previous_games, &games)
                }
                _ => json!({}),
            };
            let record = (|| {
                if self.name_revision != Some(self.tracker.name_revision) {
                    let ids = self
                        .recorder
                        .storage
                        .connection()?
                        .prepare("SELECT game_id FROM games")?
                        .query_map([], |r| r.get::<_, String>(0))?
                        .collect::<rusqlite::Result<Vec<_>>>()?;
                    self.recorder
                        .observe_games(&json!(self.tracker.resolve_names(ids)))?;
                    self.name_revision = Some(self.tracker.name_revision);
                }
                self.recorder.ingest(&sample, &games, &estimates)
            })();
            match record {
                Ok(()) => {
                    self.flow = flow;
                    self.previous = Some(sample.clone());
                    self.previous_games = games;
                    self.events
                        .push(("snapshot_changed".into(), self.snapshot()?));
                }
                Err(e)
                    if e.0.to_ascii_lowercase().contains("locked")
                        || e.0.to_ascii_lowercase().contains("busy") =>
                {
                    ()
                }
                Err(e) => {
                    self.recorder.fail(&e.0);
                    self.failure = self.recorder.error.clone().or(Some(e.0));
                    self.events
                        .push(("snapshot_changed".into(), self.snapshot()?));
                }
            }
            if let Some(controls) = &mut self.controls {
                let _ = controls.tick(&sample);
            }
        } else if self.prepared {
            let sample = self.telemetry.read_battery(clock, true);
            if let Some(controls) = &mut self.controls {
                let _ = controls.tick(&sample);
            }
        }
        if self.prepared && clock.monotonic >= self.next_health {
            self.next_health = clock.monotonic + 60.0;
            let battery = if self.telemetry.batteries.len() == 1 {
                Some(self.telemetry.batteries[0].as_path())
            } else {
                None
            };
            self.health_error = self
                .health
                .record(battery, clock.timestamp)
                .err()
                .map(|e| e.0);
        }
        Ok(())
    }
    fn read_flow(&mut self, clock: ClockReading) -> (Value, Value) {
        #[cfg(feature = "fixture")]
        if self.config.clock_file.is_some() {
            let sample = self.telemetry.read(clock);
            let mut ec = json!({"firmware":4352,"vbus_mv":15000,"ibus_ma":2000,"battery_mv":8000,"battery_ma":1000,"pd_voltage":300,"pd_current":300});
            if self.telemetry.batteries.len() == 1 {
                let battery = &self.telemetry.batteries[0];
                ec["battery_mv"] =
                    json!(util::read_int(battery.join("voltage_now")).unwrap_or(8_000_000) / 1000);
                ec["battery_ma"] =
                    json!(util::read_int(battery.join("current_now")).unwrap_or(1_000_000) / 1000);
            }
            let mut flow = power_flow::power_flow(&sample, Some(&ec), None);
            flow["read_span_ms"] = json!(0.0);
            return (sample, flow);
        }
        power_flow::read_flow(&mut self.telemetry, &self.ec, clock)
    }
    fn power_info(&mut self, refresh: bool) -> Result<Value> {
        if !self.prepared {
            return error(
                self.failure
                    .clone()
                    .unwrap_or_else(|| "Power information is unavailable".into()),
            );
        }
        let clock = self.config.clock()?;
        #[cfg(feature = "fixture")]
        let fixture = self.config.clock_file.is_some();
        #[cfg(not(feature = "fixture"))]
        let fixture = false;
        let sys = self.config.sys_root.clone();
        let mut query = |arguments: &[String]| -> Result<String> {
            if fixture {
                #[cfg(feature = "fixture")]
                {
                    if arguments.first().map(String::as_str) == Some("call") {
                        return Ok("ao 1 \"/fixture/BAT1\"".into());
                    }
                    if arguments.first().map(String::as_str) != Some("get-property") {
                        return error("unexpected fixture bus request");
                    }
                    let battery = sys.join("class/power_supply/BAT1");
                    let charging = fs::read_to_string(battery.join("status"))
                        .is_ok_and(|s| s.trim() == "Charging");
                    let mut values = Vec::new();
                    for name in arguments.iter().skip(4) {
                        values.push(match name.as_str() {
                            "NativePath" => "s \"BAT1\"".into(),
                            "Type" => "u 2".into(),
                            "UpdateTime" => format!("t {}", clock.timestamp as i64),
                            "State" => format!("u {}", if charging { 1 } else { 2 }),
                            "TimeToFull" => "x 1800".into(),
                            "Capacity" => "d 99".into(),
                            "ChargeCycles" => "i 45".into(),
                            _ => return error("unexpected fixture UPower property"),
                        });
                    }
                    return Ok(values.join("\n"));
                }
            }
            let mut args = vec!["/usr/bin/busctl".into(), "--system".into()];
            args.extend_from_slice(arguments);
            system::command(&args, Duration::from_secs(3), true, 1024 * 1024)
        };
        let mut result = self
            .power_info
            .read(&mut self.telemetry, clock, refresh, &mut query)?;
        result["last_charge"] = self.recorder.charging.status(
            clock.timestamp,
            text(&result["battery"]["state"]),
            self.recorder.status == "recording",
        );
        Ok(result)
    }
    fn operation_result(&self, mut record: Value) -> Value {
        record["usage"] = Value::Null;
        record["snapshot"] = Value::Null;
        record["report_error"] = Value::Null;
        let result = (|| {
            record["usage"] = self.data.usage(self.config.clock()?.timestamp)?;
            record["snapshot"] = self.snapshot()?;
            Ok(())
        })();
        let result: Result<()> = result;
        if let Err(e) = result {
            record["report_error"] = json!(e.to_string());
        }
        record
    }
    pub fn clear_storage(
        &mut self,
        category: &Value,
        confirmed: &Value,
        id: &Value,
    ) -> Result<Value> {
        let category = category
            .as_str()
            .filter(|c| CATEGORIES.contains(c) || *c == "all")
            .ok_or_else(|| Error("Unknown storage category".into()))?;
        if confirmed != true {
            return error("Storage removal requires confirmation");
        }
        let id = id
            .as_str()
            .ok_or_else(|| Error("Storage removal requires an operation ID".into()))?;
        let id = util::canonical_uuid(id)?;
        if self.stopping {
            return error("Power Timeline is stopping");
        }
        if let Some(previous) = self.operations.get(&id) {
            if previous["category"] != category {
                return error("Storage operation ID already belongs to another category");
            }
            return Ok(self.operation_result(previous));
        }
        let categories: BTreeSet<&str> = if category == "all" {
            CATEGORIES.into_iter().collect()
        } else {
            BTreeSet::from([category])
        };
        let settings = categories.contains("settings");
        let result = (|| {
            self.operations
                .begin(&id, category, self.config.clock()?.timestamp)?;
            if settings
                && self
                    .controls
                    .as_ref()
                    .is_some_and(|c| c.settings_orphaned())
            {
                return error(
                    "Charge restoration is pending; retain settings until restoration completes",
                );
            }
            let _settings_guard =
                if settings && self.controls.as_ref().is_none_or(|c| !c.owns_settings()) {
                    self.data.settings_guard()?
                } else {
                    None
                };
            self.data.preflight(&categories)?;
            if settings {
                if let Some(controls) = &mut self.controls {
                    controls.release_settings()?;
                    self.operations.affect(&id, &BTreeSet::from(["settings"]))?;
                    controls.settings_cleared();
                }
                self.data.ensure_charge_inactive()?;
            }
            if categories.contains("history") {
                self.operations.affect(&id, &BTreeSet::from(["history"]))?;
                if let Err(e) = self.recorder.reset() {
                    if self.recorder.storage.db.is_none() {
                        self.recorder.fail(&e.0);
                        self.failure = Some(e.0.clone());
                    }
                    return Err(e);
                }
                self.failure = None;
                self.prepared = true;
                self.previous = None;
                self.previous_games.clear();
                self.name_revision = None;
                self.operations
                    .completed(&id, &BTreeSet::from(["history"]))?;
            }
            let remaining = categories
                .iter()
                .copied()
                .filter(|c| *c != "history")
                .collect();
            if !BTreeSet::is_empty(&remaining) {
                self.operations.affect(&id, &remaining)?;
                self.data.clear(&remaining)?;
                self.operations.completed(&id, &remaining)?;
            }
            if categories.contains("health") {
                self.health_error = None;
                self.next_health = 0.0;
            }
            Ok(())
        })();
        let result: Result<()> = result;
        let failure = result.err().map(|e| e.0);
        let finished =
            self.operations
                .finish(&id, failure.as_deref(), self.config.clock()?.timestamp);
        let record = finished.or_else(|e| self.operations.get(&id).ok_or(e))?;
        let result = self.operation_result(record);
        self.events.push(("storage_changed".into(), result.clone()));
        Ok(result)
    }
    pub fn call(&mut self, method: &str, args: &Value) -> Result<Value> {
        if self.stopping {
            return error("Power Timeline is stopping");
        }
        match method {
            "get_backend_info" => Ok(
                json!({"protocol":1,"backend":"rust","version":env!("CARGO_PKG_VERSION"),"fixture":cfg!(feature="fixture")}),
            ),
            "get_snapshot" => self.snapshot(),
            "get_power_info" => self.power_info(boolean_default(args, "refresh_contract", true)?),
            "get_battery_health" => {
                if self.prepared {
                    Ok(json!({"points":self.health.history()?,"error":self.health_error}))
                } else {
                    error("Battery health history is unavailable")
                }
            }
            "get_storage_usage" => self.data.usage(self.config.clock()?.timestamp),
            "get_storage_operation" => {
                let id = util::canonical_uuid(
                    args["operation_id"]
                        .as_str()
                        .ok_or_else(|| Error("Invalid storage operation ID".into()))?,
                )?;
                Ok(self
                    .operations
                    .get(&id)
                    .map(|r| self.operation_result(r))
                    .unwrap_or(Value::Null))
            }
            "clear_storage" => {
                self.clear_storage(&args["category"], &args["confirmed"], &args["operation_id"])
            }
            "get_game_icon" => {
                let (app, account) = icon_args(args)?;
                let cache = boolean_default(args, "cache_only", false)?;
                let revision = if args["revision"].is_null() {
                    None
                } else {
                    args["revision"].as_str()
                };
                self.icons.read(app, account, revision, cache)
            }
            "remember_game_icon" => {
                let (app, account) = icon_args(args)?;
                self.icons.remember(
                    app,
                    account,
                    args["source"]
                        .as_str()
                        .ok_or_else(|| Error("icon source exceeds the size limit".into()))?,
                )
            }
            "observe_games" => {
                let games = args["games"]
                    .as_array()
                    .filter(|g| g.len() <= 128)
                    .ok_or_else(|| Error("games must be a bounded list".into()))?;
                self.tracker.observe_names(games);
                self.recorder.observe_games(&args["games"])?;
                Ok(json!({"accepted":true}))
            }
            "get_sailing_status" => self
                .controls
                .as_ref()
                .map(|c| c.sailing_status())
                .ok_or_else(|| {
                    Error(
                        self.sailing_error
                            .clone()
                            .unwrap_or_else(|| "Sailing Mode is unavailable".into()),
                    )
                }),
            "update_native_charge_settings" => {
                let enabled = args["enabled"]
                    .as_bool()
                    .ok_or_else(|| Error("Invalid native charge setting".into()))?;
                let limit = args["limit"]
                    .as_i64()
                    .ok_or_else(|| Error("Invalid native charge setting".into()))?;
                self.controls
                    .as_mut()
                    .ok_or_else(|| {
                        Error(
                            self.sailing_error
                                .clone()
                                .unwrap_or_else(|| "Sailing Mode is unavailable".into()),
                        )
                    })?
                    .sailing_native(enabled, limit)
            }
            "set_sailing_mode" => {
                let enabled = args["enabled"].as_bool().ok_or_else(|| {
                    Error("Sailing Delta must be an integer from 1 to 80 percentage points".into())
                })?;
                let delta = integer_default(args, "delta_percent", 10)?;
                let sample = self.telemetry.read_battery(self.config.clock()?, true);
                self.controls
                    .as_mut()
                    .ok_or_else(|| {
                        Error(
                            self.sailing_error
                                .clone()
                                .unwrap_or_else(|| "Sailing Mode is unavailable".into()),
                        )
                    })?
                    .sailing_mode(enabled, delta, &sample)
            }
            "get_fan_status" => match &mut self.controls {
                Some(c) => c.fan_status(),
                None => Ok(
                    json!({"available":false,"mode":null,"phase":"unavailable","target_rpm":null,"actual_rpm":null,"fault":null,"original_mode":null,"reason":"monitor_failed","error":self.fan_error.clone().unwrap_or_else(||"Fan control is unavailable".into()),"updated_at":self.config.clock()?.timestamp}),
                ),
            },
            "set_fan_mode" => self
                .controls
                .as_mut()
                .ok_or_else(|| {
                    Error(
                        self.fan_error
                            .clone()
                            .unwrap_or_else(|| "Fan control is unavailable".into()),
                    )
                })?
                .fan_mode(text(&args["mode"])),
            "get_open_source_notices" => util::bounded_json(
                &self.config.plugin_root.join("dist/notices.json"),
                16 * 1024 * 1024,
            ),
            #[cfg(feature = "fixture")]
            "fixture_sensor_failure" => {
                fs::write(self.config.runtime.join(".fixture-sensor-failure"), b"once")?;
                Ok(json!({"configured":true}))
            }
            #[cfg(feature = "fixture")]
            "fixture_tick" => {
                self.tick()?;
                self.snapshot()
            }
            #[cfg(feature = "fixture")]
            "fixture_ingest" => {
                self.recorder
                    .ingest(&args["sample"], array(&args["games"]), &args["estimates"])?;
                self.snapshot()
            }
            #[cfg(feature = "fixture")]
            "fixture_fail" => {
                self.recorder
                    .fail(args["error"].as_str().unwrap_or("fixture recorder failure"));
                self.failure = self.recorder.error.clone();
                self.snapshot()
            }
            _ => error(format!("Unknown backend method: {method}")),
        }
    }
    pub fn diagnostic_snapshot(&mut self) -> Result<Value> {
        let power_info = self.power_info(false).unwrap_or_else(|e| json!({"error": e.to_string()}));
        let fan_status = self
            .controls
            .as_mut()
            .and_then(|c| c.fan_status().ok())
            .unwrap_or_else(|| json!({"available": false}));
        let sailing_status = self
            .controls
            .as_ref()
            .map(|c| c.sailing_status())
            .unwrap_or_else(|| json!({"enabled": false}));
        let basename = |p: &Path| {
            p.file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_string()
        };
        let sensor_selection = json!({
            "battery_count": self.telemetry.batteries.len(),
            "batteries": self.telemetry.batteries.iter().map(|p| basename(p)).collect::<Vec<_>>(),
            "supplies": self.telemetry.supplies.iter().map(|p| basename(p)).collect::<Vec<_>>(),
            "has_gpu_metrics": self.telemetry.gpu_metrics.is_some(),
            "apu_power_attr": self.telemetry.apu_power.as_ref().map(|p| basename(p)),
            "thermal": self.telemetry.thermal.selected_sources(),
        });
        Ok(json!({
            "power_info": power_info,
            "power_flow": self.flow,
            "ec_error": self.ec.error,
            "fan_status": fan_status,
            "sailing_status": sailing_status,
            "sensor_selection": sensor_selection,
            "engine_errors": {
                "engine": self.failure,
                "recorder": self.recorder.error,
                "health": self.health_error,
                "fan": self.fan_error,
                "sailing": self.sailing_error,
            },
        }))
    }
    pub fn close(&mut self) -> Result<()> {
        self.stopping = true;
        let controls = self.controls.as_mut().map(|c| c.close()).transpose();
        self.power_info.closed = true;
        self.ec.close();
        let recorder = self.recorder.close();
        controls?;
        recorder
    }
}
pub(crate) fn icon_args(args: &Value) -> Result<(&str, &str)> {
    Ok((
        args["app_id"]
            .as_str()
            .ok_or_else(|| Error("game and account must be unsigned AppIDs".into()))?,
        args["account_id"]
            .as_str()
            .ok_or_else(|| Error("game and account must be unsigned AppIDs".into()))?,
    ))
}
pub fn boolean_default(args: &Value, key: &str, default: bool) -> Result<bool> {
    match args.get(key) {
        None => Ok(default),
        Some(value) => value
            .as_bool()
            .ok_or_else(|| Error(format!("{key} must be boolean"))),
    }
}
pub fn integer_default(args: &Value, key: &str, default: i64) -> Result<i64> {
    match args.get(key) {
        None => Ok(default),
        Some(value) => value
            .as_i64()
            .ok_or_else(|| Error(format!("{key} must be an integer"))),
    }
}
