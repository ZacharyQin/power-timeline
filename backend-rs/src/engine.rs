use crate::{
    attribution,
    data_storage::{CATEGORIES, DataStorage},
    games::GameTracker,
    ha_bridge::{self, HaBridgeService, HaTelemetryFrame},
    health::BatteryHealth,
    icons::GameIcons,
    mango_hud::MangoHudService,
    model::{ClockReading, discontinuity},
    power_flow::{self, ECInput},
    power_info::PowerInfo,
    recorder::Recorder,
    storage_operations::StorageOperations,
    system,
    telemetry::Telemetry,
    util::{self, Error, Result, error, num, text},
};
use serde_json::{Value, json};
#[cfg(any(test, feature = "fixture"))]
use std::fs;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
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
pub struct HardwareSampler {
    pub telemetry: Telemetry,
    pub tracker: GameTracker,
    pub ec: ECInput,
}

impl HardwareSampler {
    fn read_flow(&mut self, config: &Config, clock: ClockReading) -> (Value, Value) {
        #[cfg(feature = "fixture")]
        if config.clock_file.is_some() {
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
        #[cfg(not(feature = "fixture"))]
        let _ = config;
        power_flow::read_flow(&mut self.telemetry, &self.ec, clock)
    }
}

pub struct TickPlan {
    pub sampler: Arc<Mutex<HardwareSampler>>,
    pub mango_hud: Arc<MangoHudService>,
    pub config: Config,
    pub prepared: bool,
    pub is_recording: bool,
    pub expected_epoch: String,
    pub ui_active: bool,
    pub ui_lease_gated: bool,
}

pub enum SampledPayload {
    Recording {
        sample: Value,
        flow: Value,
        games: Vec<Value>,
        name_revision: u64,
    },
    Idle {
        sample: Value,
    },
    NotPrepared,
    #[cfg(feature = "fixture")]
    FixtureSensorFailure,
}

pub struct SampledTick {
    pub clock: ClockReading,
    pub expected_epoch: String,
    pub payload: SampledPayload,
    pub single_battery: Option<PathBuf>,
}

pub fn collect_sampled_tick(plan: &TickPlan) -> Result<SampledTick> {
    let clock = plan.config.clock()?;
    #[cfg(feature = "fixture")]
    if plan.config.runtime.join(".fixture-sensor-failure").exists() {
        fs::remove_file(plan.config.runtime.join(".fixture-sensor-failure"))?;
        return Ok(SampledTick {
            clock,
            expected_epoch: plan.expected_epoch.clone(),
            payload: SampledPayload::FixtureSensorFailure,
            single_battery: None,
        });
    }
    if !plan.prepared {
        return Ok(SampledTick {
            clock,
            expected_epoch: plan.expected_epoch.clone(),
            payload: SampledPayload::NotPrepared,
            single_battery: None,
        });
    }
    let mut sampler = plan
        .sampler
        .lock()
        .map_err(|_| Error("Hardware sampler lock was poisoned".into()))?;
    let payload = if plan.is_recording {
        let (mut sample, flow) = sampler.read_flow(&plan.config, clock);
        let temps = if plan.ui_lease_gated {
            sampler
                .telemetry
                .thermal
                .sample_temperatures(clock.monotonic, plan.ui_active)
        } else {
            sampler.telemetry.thermal.temperatures()
        };
        sample["temperatures_mc"] = json!(temps);
        let games = sampler.tracker.scan();
        let name_revision = sampler.tracker.name_revision;
        SampledPayload::Recording {
            sample,
            flow,
            games,
            name_revision,
        }
    } else {
        let sample = sampler.telemetry.read_battery(clock, true);
        SampledPayload::Idle { sample }
    };
    if plan.mango_hud.needs_live_feed() {
        match &payload {
            SampledPayload::Recording { sample, flow, .. } => {
                plan.mango_hud.refresh_live_feed(
                    clock,
                    sample,
                    flow,
                    &mut sampler.telemetry,
                    &plan.config,
                    false,
                );
            }
            SampledPayload::Idle { sample } => {
                plan.mango_hud.refresh_live_feed(
                    clock,
                    sample,
                    &Value::Null,
                    &mut sampler.telemetry,
                    &plan.config,
                    false,
                );
            }
            _ => {}
        }
    }
    let single_battery = (sampler.telemetry.batteries.len() == 1)
        .then(|| sampler.telemetry.batteries[0].clone());
    Ok(SampledTick {
        clock,
        expected_epoch: plan.expected_epoch.clone(),
        payload,
        single_battery,
    })
}

pub struct Engine {
    pub config: Config,
    pub recorder: Recorder,
    pub data: DataStorage,
    pub operations: StorageOperations,
    pub sampler: Arc<Mutex<HardwareSampler>>,
    pub icons: GameIcons,
    pub health: BatteryHealth,
    pub ha_bridge: Arc<HaBridgeService>,
    pub mango_hud: Arc<MangoHudService>,
    power_info: PowerInfo,
    pub controls: Option<Box<dyn Controls>>,
    pub failure: Option<String>,
    pub health_error: Option<String>,
    pub fan_error: Option<String>,
    pub sailing_error: Option<String>,
    pub stopping: bool,
    ui_lease_gated: bool,
    ui_leases: BTreeMap<String, Instant>,
    flow: Value,
    previous: Option<Value>,
    previous_games: Vec<Value>,
    name_revision: Option<u64>,
    next_health: f64,
    latest_health_percent: Option<f64>,
    ha_last_supply: Option<String>,
    ha_last_battery_state: Option<String>,
    ha_last_game_name: Option<String>,
    ha_last_active_sessions: BTreeSet<String>,
    ha_ended_baseline: Option<(String, u64, ha_bridge::HaEndedGameBaseline)>,
    events: Vec<Event>,
    prepared: bool,
    startup_lock_retries: u8,
}
fn is_transient_startup_lock(msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    lower.contains("os error 11")
        || lower.contains("temporarily unavailable")
        || lower.contains("would block")
        || lower.contains("database is locked")
        || lower.contains("database is busy")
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
        let startup_lock_retries = match &failure {
            Some(msg) if is_transient_startup_lock(msg) => 30,
            _ => 0,
        };
        let telemetry = Telemetry::new(&config.sys_root);
        let tracker = GameTracker::new(&config.proc_root, &config.steam_root);
        let icons = GameIcons::new(&config.steam_root, Some(&data.runtime));
        let health = BatteryHealth::new(&data.runtime);
        let latest_health_percent = health
            .history()
            .ok()
            .and_then(|rows| rows.last().and_then(|r| num(&r["health_percent"])));
        let ha_bridge = Arc::new(HaBridgeService::new(&data.runtime, data.settings.as_deref()));
        let mango_hud = Arc::new(MangoHudService::new(&data.runtime, data.settings.as_deref(), &config.steam_root));
        let ec = ECInput::new(&config.sys_root);
        let sampler = Arc::new(Mutex::new(HardwareSampler {
            telemetry,
            tracker,
            ec,
        }));
        Ok(Self {
            config,
            recorder,
            data,
            operations,
            sampler,
            icons,
            health,
            ha_bridge,
            mango_hud,
            power_info: PowerInfo::default(),
            controls: None,
            failure,
            health_error: None,
            fan_error: None,
            sailing_error: None,
            stopping: false,
            ui_lease_gated: false,
            ui_leases: BTreeMap::new(),
            flow: Value::Null,
            previous: None,
            previous_games: Vec::new(),
            name_revision: None,
            next_health: 0.0,
            latest_health_percent,
            ha_last_supply: None,
            ha_last_battery_state: None,
            ha_last_game_name: None,
            ha_last_active_sessions: BTreeSet::new(),
            ha_ended_baseline: None,
            events: Vec::new(),
            prepared,
            startup_lock_retries,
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
    pub const UI_LEASE_TTL: Duration = Duration::from_secs(15);

    pub fn lock_sampler(&self) -> Result<MutexGuard<'_, HardwareSampler>> {
        self.sampler
            .lock()
            .map_err(|_| Error("Hardware sampler lock was poisoned".into()))
    }
    pub fn set_background_mode(&mut self, enabled: bool) {
        self.ui_lease_gated = enabled;
        self.recorder
            .set_batch_window(if enabled { 30.0 } else { 0.0 });
        if let Ok(mut sampler) = self.sampler.lock() {
            sampler.tracker.dual_speed_proc = enabled;
        }
    }
    pub fn flush_recorder(&mut self) {
        if let Err(e) = self.recorder.flush() {
            if self.recorder.status == "error" && self.failure.is_none() {
                self.failure = self.recorder.error.clone().or(Some(e.0));
            }
        }
    }
    pub fn is_ui_active(&self) -> bool {
        if !self.ui_lease_gated {
            return true;
        }
        let now = Instant::now();
        self.ui_leases.values().any(|&exp| exp > now)
    }
    fn renew_ui_lease(&mut self, owner: String) {
        let now = Instant::now();
        self.ui_leases.retain(|_, &mut exp| exp > now);
        self.ui_leases.insert(owner, now + Self::UI_LEASE_TTL);
    }
    pub fn prepare_tick(&self) -> Option<TickPlan> {
        if self.stopping {
            return None;
        }
        Some(TickPlan {
            sampler: self.sampler.clone(),
            mango_hud: self.mango_hud.clone(),
            config: self.config.clone(),
            prepared: self.prepared,
            is_recording: self.recorder.status == "recording",
            expected_epoch: self.recorder.epoch.clone(),
            ui_active: self.is_ui_active(),
            ui_lease_gated: self.ui_lease_gated,
        })
    }
    pub fn commit_sampled_tick(&mut self, sampled: SampledTick) -> Result<()> {
        if self.stopping {
            return Ok(());
        }
        if self.recorder.epoch != sampled.expected_epoch {
            return Ok(());
        }
        if matches!(
            sampled.payload,
            SampledPayload::Recording { .. } | SampledPayload::Idle { .. }
        ) && self.prepared
            && sampled.clock.monotonic >= self.next_health
        {
            self.next_health = sampled.clock.monotonic + 60.0;
            let battery = sampled.single_battery.as_deref();
            match self.health.record(battery, sampled.clock.timestamp) {
                Ok(recorded) => {
                    self.health_error = None;
                    if recorded {
                        if let Some((ratio, _, _, _)) = crate::health::read_capacity(battery) {
                            self.latest_health_percent = Some(ratio);
                        }
                    }
                }
                Err(e) => {
                    self.health_error = Some(e.0);
                }
            }
        }
        match sampled.payload {
            #[cfg(feature = "fixture")]
            SampledPayload::FixtureSensorFailure => {
                self.recorder.fail("fixture sensor I/O failure");
                self.failure = self.recorder.error.clone();
                self.events
                    .push(("snapshot_changed".into(), self.snapshot()?));
                return Ok(());
            }
            SampledPayload::Recording {
                sample,
                flow,
                games,
                name_revision,
            } => {
                if !(self.prepared && self.recorder.status == "recording") {
                    return Ok(());
                }
                let disc = match &self.previous {
                    Some(previous) => discontinuity(
                        crate::storage::sample_clock(previous)?,
                        crate::storage::sample_clock(&sample)?,
                        1.0,
                    ),
                    None => None,
                };
                let estimates = match (&self.previous, disc) {
                    (Some(previous), None) => {
                        attribution::between(previous, &sample, &self.previous_games, &games)
                    }
                    _ => json!({}),
                };
                let record = (|| {
                    if self.name_revision != Some(name_revision) {
                        let ids = self.recorder.known_game_ids();
                        let resolved = {
                            let sampler = self.lock_sampler()?;
                            sampler.tracker.resolve_names(ids)
                        };
                        self.recorder.observe_games(&json!(resolved))?;
                        self.name_revision = Some(name_revision);
                    }
                    self.recorder.ingest(&sample, &games, &estimates)
                })();
                match record {
                    Ok(()) => {
                        self.flow = flow;
                        self.previous = Some(sample.clone());
                        self.previous_games = games;
                        if self.is_ui_active() {
                            self.events
                                .push(("snapshot_changed".into(), self.snapshot()?));
                        }
                        self.publish_ha_frame(&sample, sampled.clock, disc.is_some());
                    }
                    Err(e)
                        if e.0.to_ascii_lowercase().contains("locked")
                            || e.0.to_ascii_lowercase().contains("busy") =>
                    {
                        self.publish_ha_frame(&sample, sampled.clock, disc.is_some());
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
            }
            SampledPayload::Idle { sample } => {
                if self.prepared {
                    if let Some(controls) = &mut self.controls {
                        let _ = controls.tick(&sample);
                    }
                }
            }
            SampledPayload::NotPrepared => {
                if self.startup_lock_retries > 0 {
                    self.startup_lock_retries -= 1;
                    match self.recorder.start() {
                        Ok(()) => {
                            self.prepared = true;
                            self.failure = None;
                            self.startup_lock_retries = 0;
                            if self.is_ui_active() {
                                self.events
                                    .push(("snapshot_changed".into(), self.snapshot()?));
                            }
                        }
                        Err(e) => {
                            let msg = e.to_string();
                            if !is_transient_startup_lock(&msg) {
                                self.startup_lock_retries = 0;
                            }
                            self.failure = Some(msg);
                        }
                    }
                }
            }
        }
        Ok(())
    }
    pub fn tick(&mut self) -> Result<()> {
        let Some(plan) = self.prepare_tick() else {
            return Ok(());
        };
        let sampled = collect_sampled_tick(&plan)?;
        self.commit_sampled_tick(sampled)
    }
    fn publish_ha_frame(
        &mut self,
        sample: &Value,
        clock: ClockReading,
        had_discontinuity: bool,
    ) {
        if !self.ha_bridge.is_enabled() {
            return;
        }
        let supply = text(&sample["supply"]).to_string();
        let battery_state = text(&sample["battery_state"]).to_string();
        let mut urgent = had_discontinuity
            || self.ha_last_supply.as_deref() != Some(supply.as_str())
            || self.ha_last_battery_state.as_deref() != Some(battery_state.as_str());
        self.ha_last_supply = Some(supply.clone());
        self.ha_last_battery_state = Some(battery_state.clone());

        let game_activity = if self.ha_bridge.is_game_activity_enabled() {
            let day_start = ha_bridge::local_day_start(clock.timestamp);
            let current_active_ids = self.recorder.active_session_ids();
            let session_ended = self
                .ha_last_active_sessions
                .iter()
                .any(|id| !current_active_ids.contains(id))
                || self.recorder.has_pending_closed_sessions();
            self.ha_last_active_sessions = current_active_ids;

            let need_baseline_refresh = session_ended
                || self.ha_ended_baseline.as_ref().is_none_or(|(ep, pr, b)| {
                    ep != &self.recorder.epoch
                        || *pr != self.recorder.prune_revision
                        || (b.day_start - day_start).abs() >= 1.0
                        || clock.timestamp < b.queried_at
                });

            if need_baseline_refresh {
                if self.recorder.has_pending_closed_sessions() {
                    self.flush_recorder();
                }
                if let Ok(db) = self.recorder.storage.connection() {
                    if let Ok(baseline) = ha_bridge::query_ended_game_baseline(db, clock.timestamp)
                    {
                        self.ha_ended_baseline = Some((
                            self.recorder.epoch.clone(),
                            self.recorder.prune_revision,
                            baseline,
                        ));
                    }
                }
            }

            let fallback = ha_bridge::HaEndedGameBaseline {
                day_start,
                queried_at: clock.timestamp,
                ..Default::default()
            };
            let baseline = self
                .ha_ended_baseline
                .as_ref()
                .map(|(_, _, b)| b)
                .unwrap_or(&fallback);
            let active_detail = self.recorder.active_game_detail(clock.timestamp);
            let active_today_secs = self.recorder.active_today_seconds(day_start, clock.timestamp);
            let activity = ha_bridge::compose_game_activity(
                baseline,
                active_detail,
                active_today_secs,
                |gid| self.recorder.game_name(gid),
            );
            if activity.current_game != self.ha_last_game_name {
                urgent = true;
                self.ha_last_game_name = activity.current_game.clone();
            }
            Some(activity)
        } else {
            self.ha_last_game_name = None;
            self.ha_last_active_sessions.clear();
            self.ha_ended_baseline = None;
            None
        };

        let temp_c = |idx: usize| -> Option<f64> {
            sample["temperatures_mc"][idx]
                .as_i64()
                .filter(|v| (-1000..=150000).contains(v))
                .map(|mc| mc as f64 / 1000.0)
        };
        let charging = battery_state.eq_ignore_ascii_case("charging");
        let external_power = supply.eq_ignore_ascii_case("external");
        let system_w = if supply.eq_ignore_ascii_case("battery")
            && battery_state.eq_ignore_ascii_case("discharging")
        {
            num(&sample["system_w"]).filter(|v| *v >= 0.0)
        } else {
            None
        };
        let frame = HaTelemetryFrame {
            timestamp: clock.timestamp,
            battery_percent: num(&sample["battery_percent"]).filter(|v| (0.0..=100.0).contains(v)),
            charging,
            external_power,
            battery_state,
            battery_w: num(&sample["battery_w"]).filter(|v| *v >= 0.0),
            system_w,
            apu_w: num(&sample["apu_w"]).filter(|v| *v >= 0.0),
            chip_c: temp_c(0),
            battery_c: temp_c(1),
            wireless_c: temp_c(2),
            ssd_c: temp_c(3),
            battery_health_percent: self.latest_health_percent,
            game_activity,
        };
        self.ha_bridge.observe(frame, urgent);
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
        #[cfg(feature = "fixture")]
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
        let mut result = {
            let mut sampler = self
                .sampler
                .lock()
                .map_err(|_| Error("Hardware sampler lock was poisoned".into()))?;
            self.power_info
                .read(&mut sampler.telemetry, clock, refresh, &mut query)?
        };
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
                self.ha_last_supply = None;
                self.ha_last_game_name = None;
                self.ha_last_active_sessions.clear();
                self.ha_ended_baseline = None;
                if let Ok(mut sampler) = self.sampler.lock() {
                    sampler.telemetry.reset_state();
                    sampler.tracker.reset_cache();
                }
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
            if settings {
                self.ha_bridge.reset_after_settings_clear();
                self.mango_hud.reset_after_settings_clear();
                self.ha_last_supply = None;
                self.ha_last_battery_state = None;
                self.ha_last_game_name = None;
                self.ha_last_active_sessions.clear();
                self.ha_ended_baseline = None;
            }
            if categories.contains("health") {
                self.health_error = None;
                self.latest_health_percent = None;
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
            "set_ui_active" => {
                let active = args["active"]
                    .as_bool()
                    .ok_or_else(|| Error("active must be boolean".into()))?;
                let owner = match args.get("owner") {
                    None | Some(Value::Null) => "default",
                    Some(v) => v
                        .as_str()
                        .filter(|s| !s.is_empty() && s.len() <= 32)
                        .ok_or_else(|| {
                            Error("owner must be a non-empty string up to 32 bytes".into())
                        })?,
                };
                if active {
                    self.flush_recorder();
                    self.renew_ui_lease(owner.to_string());
                    Ok(json!({"active": true}))
                } else {
                    let now = Instant::now();
                    self.ui_leases.retain(|_, &mut exp| exp > now);
                    if owner == "all" {
                        self.ui_leases.clear();
                    } else {
                        self.ui_leases.remove(owner);
                    }
                    Ok(json!({"active": self.is_ui_active()}))
                }
            }
            "get_snapshot" => {
                self.renew_ui_lease("pull".into());
                self.snapshot()
            }
            "get_power_info" => {
                self.renew_ui_lease("pull".into());
                self.power_info(boolean_default(args, "refresh_contract", true)?)
            }
            "get_battery_health" => {
                if self.prepared {
                    Ok(json!({"points":self.health.history()?,"error":self.health_error}))
                } else {
                    error("Battery health history is unavailable")
                }
            }
            "get_storage_usage" => {
                self.flush_recorder();
                self.data.usage(self.config.clock()?.timestamp)
            }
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
                self.lock_sampler()?.tracker.observe_names(games);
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
                let sample = {
                    let clock = self.config.clock()?;
                    self.lock_sampler()?.telemetry.read_battery(clock, true)
                };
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
            "get_ha_mqtt_status" => Ok(self.ha_bridge.status()),
            "set_ha_mqtt_config" => self.ha_bridge.update_config(args),
            "test_ha_mqtt_connection" => self.ha_bridge.test_connection_config(args),
            "get_mango_hud_studio" => {
                self.refresh_mango_hud_preview();
                self.mango_hud.studio_status()
            }
            "set_mango_hud_studio" => {
                let payload = args.get("config").unwrap_or(args);
                let res = self.mango_hud.apply_config(payload)?;
                self.refresh_mango_hud_preview();
                let mut updated = self.mango_hud.studio_status()?;
                updated["meta"]["reload_signaled"] = res["meta"]["reload_signaled"].clone();
                Ok(updated)
            }
            "reset_mango_hud_studio" => {
                let res = self.mango_hud.reset_to_stock()?;
                self.refresh_mango_hud_preview();
                let mut updated = self.mango_hud.studio_status()?;
                updated["meta"]["reload_signaled"] = res["meta"]["reload_signaled"].clone();
                Ok(updated)
            }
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
                    .ingest(&args["sample"], util::array(&args["games"]), &args["estimates"])?;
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
        let (sensor_selection, ec_error) = {
            let sampler = self.lock_sampler()?;
            (
                json!({
                    "battery_count": sampler.telemetry.batteries.len(),
                    "batteries": sampler.telemetry.batteries.iter().map(|p| basename(p)).collect::<Vec<_>>(),
                    "supplies": sampler.telemetry.supplies.iter().map(|p| basename(p)).collect::<Vec<_>>(),
                    "has_gpu_metrics": sampler.telemetry.gpu_metrics.is_some(),
                    "apu_power_attr": sampler.telemetry.apu_power.as_ref().map(|p| basename(p)),
                    "thermal": sampler.telemetry.thermal.selected_sources(),
                }),
                sampler.ec.error.clone(),
            )
        };
        Ok(json!({
            "power_info": power_info,
            "power_flow": self.flow,
            "ec_error": ec_error,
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
    pub fn refresh_mango_hud_preview(&self) {
        let Ok(clock) = self.config.clock() else {
            return;
        };
        let sample = self.previous.clone().unwrap_or(Value::Null);
        let flow = self.flow.clone();
        if let Ok(mut sampler) = self.sampler.lock() {
            let live_sample = if sample.is_null() {
                sampler.telemetry.read_battery(clock, true)
            } else {
                sample
            };
            self.mango_hud.refresh_live_feed(
                clock,
                &live_sample,
                &flow,
                &mut sampler.telemetry,
                &self.config,
                true,
            );
        }
    }
    pub fn close(&mut self) -> Result<()> {
        self.stopping = true;
        self.ha_bridge.close();
        let controls = self.controls.as_mut().map(|c| c.close()).transpose();
        self.power_info.closed = true;
        if let Ok(mut sampler) = self.sampler.lock() {
            sampler.ec.close();
        }
        self.flush_recorder();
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempEnv {
        root: PathBuf,
    }

    impl TempEnv {
        fn new(label: &str) -> Self {
            let id = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let root = std::env::temp_dir().join(format!(
                "pt_engine_w2_{label}_{}_{}",
                std::process::id(),
                id
            ));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(root.join("runtime")).unwrap();
            fs::create_dir_all(root.join("sys/class/power_supply/BAT1")).unwrap();
            fs::create_dir_all(root.join("proc")).unwrap();
            fs::create_dir_all(root.join("steam")).unwrap();
            fs::create_dir_all(root.join("plugin")).unwrap();
            fs::create_dir_all(root.join("fan")).unwrap();

            let bat = root.join("sys/class/power_supply/BAT1");
            fs::write(bat.join("type"), "Battery\n").unwrap();
            fs::write(bat.join("status"), "Discharging\n").unwrap();
            fs::write(bat.join("capacity"), "75\n").unwrap();
            fs::write(bat.join("voltage_now"), "8000000\n").unwrap();
            fs::write(bat.join("current_now"), "1500000\n").unwrap();
            fs::write(bat.join("energy_now"), "30000000\n").unwrap();
            fs::write(bat.join("energy_full"), "40000000\n").unwrap();
            fs::write(bat.join("energy_full_design"), "40000000\n").unwrap();
            Self { root }
        }

        fn config(&self) -> Config {
            Config {
                runtime: self.root.join("runtime"),
                settings: None,
                sys_root: self.root.join("sys"),
                proc_root: self.root.join("proc"),
                steam_root: self.root.join("steam"),
                plugin_root: self.root.join("plugin"),
                fan_directory: self.root.join("fan"),
                clock_file: None,
                manual: true,
                max_bytes: 50 * 1024 * 1024,
            }
        }
    }

    impl Drop for TempEnv {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn sample_count(engine: &Engine) -> i64 {
        engine
            .recorder
            .storage
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM samples", [], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn ui_lease_multi_owner_gates_snapshot_events_without_stopping_recording() {
        let env = TempEnv::new("lease");
        let mut engine = Engine::new(env.config()).unwrap();
        engine.set_background_mode(true);
        assert!(!engine.is_ui_active());

        // Hidden state: tick records to DB but emits 0 snapshot_changed events.
        engine.tick().unwrap();
        let events = engine.take_events();
        assert_eq!(
            events.iter().filter(|(k, _)| k == "snapshot_changed").count(),
            0
        );
        assert_eq!(sample_count(&engine), 1);

        // Activate both "qam" and "fullpage" owners.
        assert_eq!(
            engine
                .call("set_ui_active", &json!({"owner": "qam", "active": true}))
                .unwrap(),
            json!({"active": true})
        );
        assert_eq!(
            engine
                .call(
                    "set_ui_active",
                    &json!({"owner": "fullpage", "active": true})
                )
                .unwrap(),
            json!({"active": true})
        );
        assert!(engine.is_ui_active());

        engine.tick().unwrap();
        let events = engine.take_events();
        assert_eq!(
            events.iter().filter(|(k, _)| k == "snapshot_changed").count(),
            1
        );
        assert_eq!(sample_count(&engine), 1);
        assert!(engine.recorder.has_pending());

        // Release "fullpage" while "qam" remains active -> still active & pushing.
        assert_eq!(
            engine
                .call(
                    "set_ui_active",
                    &json!({"owner": "fullpage", "active": false})
                )
                .unwrap(),
            json!({"active": true})
        );
        assert!(engine.is_ui_active());
        engine.tick().unwrap();
        let events = engine.take_events();
        assert_eq!(
            events.iter().filter(|(k, _)| k == "snapshot_changed").count(),
            1
        );

        // Release "qam" -> no active owners left -> 0 snapshot_changed pushes.
        assert_eq!(
            engine
                .call("set_ui_active", &json!({"owner": "qam", "active": false}))
                .unwrap(),
            json!({"active": false})
        );
        assert!(!engine.is_ui_active());
        engine.tick().unwrap();
        let events = engine.take_events();
        assert_eq!(
            events.iter().filter(|(k, _)| k == "snapshot_changed").count(),
            0
        );
        assert_eq!(sample_count(&engine), 1);
        engine.flush_recorder();
        assert_eq!(sample_count(&engine), 4);

        // get_snapshot auto-renews "pull" lease.
        let _ = engine.call("get_snapshot", &json!({})).unwrap();
        assert!(engine.is_ui_active());

        // Expire "pull" lease -> returns to gated 0 pushes.
        engine
            .ui_leases
            .insert("pull".into(), Instant::now() - Duration::from_secs(1));
        assert!(!engine.is_ui_active());
        engine.tick().unwrap();
        assert_eq!(
            engine
                .take_events()
                .iter()
                .filter(|(k, _)| k == "snapshot_changed")
                .count(),
            0
        );

        // owner="all" clears every active owner.
        engine
            .call("set_ui_active", &json!({"owner": "qam", "active": true}))
            .unwrap();
        engine
            .call(
                "set_ui_active",
                &json!({"owner": "fullpage", "active": true}),
            )
            .unwrap();
        assert_eq!(
            engine
                .call("set_ui_active", &json!({"owner": "all", "active": false}))
                .unwrap(),
            json!({"active": false})
        );
        assert!(!engine.is_ui_active());

        // Invalid args rejected.
        assert!(engine.call("set_ui_active", &json!({"owner": "qam"})).is_err());
        assert!(
            engine
                .call(
                    "set_ui_active",
                    &json!({"owner": "a".repeat(33), "active": true})
                )
                .is_err()
        );
    }

    #[test]
    fn unlocked_sampling_discards_stale_epoch_after_clear_storage_and_resets_rapl() {
        let env = TempEnv::new("epoch_race");
        let rapl = env.root.join("sys/class/powercap/intel-rapl:0");
        fs::create_dir_all(&rapl).unwrap();
        fs::write(rapl.join("name"), "package-0\n").unwrap();
        fs::write(rapl.join("energy_uj"), "5000000\n").unwrap();
        fs::write(rapl.join("max_energy_range_uj"), "1000000000\n").unwrap();

        let mut engine = Engine::new(env.config()).unwrap();

        // First tick establishes previous frame & RAPL baseline.
        engine.tick().unwrap();
        assert_eq!(sample_count(&engine), 1);
        assert!(engine.previous.is_some());
        let _ = engine.take_events();

        // Simulate unlocked background sampling starting BEFORE clear_storage("history").
        let plan = engine.prepare_tick().unwrap();
        fs::write(rapl.join("energy_uj"), "17000000\n").unwrap();
        let stale_sampled = collect_sampled_tick(&plan).unwrap();

        // Concurrently clear history while sampler was off-lock.
        let op_id = "11111111-2222-3333-4444-555555555555";
        let cleared = engine
            .clear_storage(&json!("history"), &json!(true), &json!(op_id))
            .unwrap();
        assert_eq!(cleared["state"], "completed");
        assert_ne!(engine.recorder.epoch, stale_sampled.expected_epoch);
        assert!(engine.previous.is_none());
        let _ = engine.take_events();

        // Committing the stale sample from the old epoch must be completely discarded.
        engine.commit_sampled_tick(stale_sampled).unwrap();
        assert_eq!(sample_count(&engine), 0);
        assert!(engine.previous.is_none());
        assert_eq!(
            engine
                .take_events()
                .iter()
                .filter(|(k, _)| k == "snapshot_changed")
                .count(),
            0
        );

        // Verify RAPL baseline was reset during clear_storage("history"):
        // next telemetry read must produce null apu_w instead of a delta against old energy_uj.
        fs::write(rapl.join("energy_uj"), "29000000\n").unwrap();
        let next_read = {
            let mut sampler = engine.lock_sampler().unwrap();
            sampler.telemetry.read(ClockReading {
                timestamp: 2000.0,
                monotonic: 200.0,
                boottime: 200.0,
            })
        };
        assert!(next_read["apu_w"].is_null());
    }

    #[test]
    fn batched_flush_busy_lock_keeps_engine_attribution_predecessor_in_lockstep() {
        let env = TempEnv::new("batch-busy-lockstep");
        let mut engine = Engine::new(env.config()).unwrap();
        engine.set_background_mode(true);
        let mk_tick = |t: f64, epoch: &str, cpu_ticks: i64| SampledTick {
            clock: ClockReading {
                timestamp: 1000.0 + t,
                monotonic: 10.0 + t,
                boottime: 10.0 + t,
            },
            expected_epoch: epoch.to_string(),
            single_battery: None,
            payload: SampledPayload::Recording {
                sample: json!({
                    "timestamp": 1000.0 + t,
                    "monotonic": 10.0 + t,
                    "boottime": 10.0 + t,
                    "supply": "battery",
                    "battery_state": "Discharging",
                    "battery_percent": 75.0,
                    "battery_w": 12.0,
                    "system_w": 12.0,
                    "apu_w": 8.0,
                    "cpu_w": 3.6,
                    "soc_w": 1.0,
                    "gpu_w": 3.4,
                    "temperatures_mc": [50000, 30000, 40000, 35000],
                    "errors": {}
                }),
                flow: json!({}),
                games: vec![json!({
                    "game_id": "730",
                    "name": "CS2",
                    "processes": [{"pid": 700, "start_ticks": 55, "cpu_ticks": cpu_ticks}],
                    "cpu_total_ticks": cpu_ticks * 2,
                    "gpu_complete": true,
                    "gpu_clients": {}
                })],
                name_revision: 0,
            },
        };

        let ep = engine.recorder.epoch.clone();
        engine.commit_sampled_tick(mk_tick(0.0, &ep, 100)).unwrap(); // t=0: recording_start + session create -> immediate flush
        engine.commit_sampled_tick(mk_tick(1.0, &ep, 200)).unwrap(); // t=1: buffered in pending (1.8W * 1s = 0.0005 Wh CPU)
        assert!(engine.recorder.has_pending());

        // Hold an exclusive lock on SQLite when batch window expires at t=2s!
        let lock_conn = rusqlite::Connection::open(&engine.recorder.storage.path).unwrap();
        crate::util::set_busy_timeout(&lock_conn, Duration::ZERO).unwrap();
        lock_conn.execute_batch("BEGIN EXCLUSIVE;").unwrap();
        let _ = crate::util::set_busy_timeout(
            &engine.recorder.storage.connection().unwrap(),
            Duration::from_millis(5),
        );

        engine.recorder.set_batch_window(1.0);
        // Must return Ok(()) despite transient lock and advance engine.previous to t=2.0!
        engine.commit_sampled_tick(mk_tick(2.0, &ep, 300)).unwrap();
        assert!(engine.recorder.has_pending());

        drop(lock_conn);

        // Next 1s tick (t=3.0): must only attribute [2..3] (total 3 intervals * 0.0005 Wh = 0.0015 Wh), NOT double-count [1..2]!
        engine.commit_sampled_tick(mk_tick(3.0, &ep, 400)).unwrap();
        assert!(!engine.recorder.has_pending());

        let snap = engine.snapshot().unwrap();
        let sess = &snap["sessions"][0];
        assert!((sess["system_seconds"].as_f64().unwrap() - 3.0).abs() < 1e-6);
        assert!((sess["cpu_wh"].as_f64().unwrap() - 0.0015).abs() < 1e-7);
    }

    #[test]
    fn transient_startup_lock_contention_recovers_automatically_when_predecessor_exits() {
        let env = TempEnv::new("lock_handoff");
        let mut engine1 = Engine::new(env.config()).unwrap();
        engine1.tick().unwrap();
        assert_eq!(sample_count(&engine1), 1);

        // Simulate Decky v4 hot-reload spawning instance #2 while instance #1 still holds timeline.lock
        let mut engine2 = Engine::new(env.config()).unwrap();
        assert!(!engine2.prepared);
        assert_eq!(engine2.startup_lock_retries, 30);
        assert_eq!(engine2.snapshot().unwrap()["status"], "error");

        // While instance #1 still holds lock, tick decrements retry budget without blocking
        engine2.tick().unwrap();
        assert!(!engine2.prepared);
        assert_eq!(engine2.startup_lock_retries, 29);

        // Instance #1 finishes background maintenance / unload and releases timeline.lock
        engine1.close().unwrap();

        // Next tick acquires timeline.lock and transitions to recording; subsequent tick ingests live sample
        engine2.tick().unwrap();
        assert!(engine2.prepared);
        assert!(engine2.failure.is_none());
        assert_eq!(engine2.snapshot().unwrap()["status"], "recording");

        engine2.tick().unwrap();
        assert_eq!(sample_count(&engine2), 2);
        engine2.close().unwrap();
    }
}
