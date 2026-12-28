use crate::{
    cloud_gateway::{self, CloudGatewayService},
    diagnostics::{self, DiagnosticRuntimeContext, DiagnosticsService, MinimalHardwareProfile, SHARE_TTL_SECONDS},
    engine::{Engine, Event, boolean_default, collect_sampled_tick, icon_args},
    gamepad_tester::GamepadTesterService,
    hid_watch::HidWatchService,
    history::{History, TimelineIndex, format_game_history, parse_game_history_args, range, validate_points},
    icons::GameIcons,
    topology::TopologyService,
    updater::UpdaterService,
    util::{Error, Result, error},
};
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    io::{self, BufRead, Read, Write},
    path::PathBuf,
    sync::{
        Arc, Condvar, Mutex, RwLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

fn collect_live_diagnostic_report(
    engine: &Mutex<Engine>,
    topology: &TopologyService,
    gamepad_tester: &GamepadTesterService,
    updater: &UpdaterService,
    args: &Value,
    save_to_disk: bool,
    upload_category: Option<&str>,
) -> Result<diagnostics::DiagnosticReport> {
    let locale = args
        .get("locale")
        .and_then(|v| v.as_str())
        .unwrap_or("en")
        .to_string();
    let frontend_context = args
        .get("frontend_context")
        .filter(|v| !v.is_null())
        .cloned();
    let host_diagnostics = args
        .get("host_diagnostics")
        .filter(|v| !v.is_null())
        .cloned();
    let (cfg, snap, thermal, storage, rec_status, failure, ts, dsnap) = {
        let mut eng = lock(engine)?;
        eng.flush_recorder();
        let clock = eng.config.clock()?;
        let (snap, thermal) = {
            let mut sampler = eng.lock_sampler()?;
            (
                sampler.telemetry.read(clock),
                sampler.telemetry.thermal.snapshot(),
            )
        };
        let storage = eng.data.usage(clock.timestamp)?;
        let dsnap = eng.diagnostic_snapshot()?;
        (
            eng.config.clone(),
            snap,
            thermal,
            storage,
            eng.recorder.status.clone(),
            eng.failure.clone(),
            clock.timestamp,
            dsnap,
        )
    };
    let ctx = DiagnosticRuntimeContext {
        locale,
        fan_status: dsnap["fan_status"].clone(),
        sailing_status: dsnap["sailing_status"].clone(),
        gamepads: gamepad_tester.list_devices(),
        updater_status: updater.status().unwrap_or_else(|_| json!({})),
        power_info: dsnap["power_info"].clone(),
        power_flow: dsnap["power_flow"].clone(),
        ec_error: dsnap["ec_error"].as_str().map(str::to_string),
        sensor_selection: dsnap["sensor_selection"].clone(),
        hardware_topology: topology.snapshot(false),
        db_io_stats: dsnap["db_io_stats"].clone(),
        engine_errors: dsnap["engine_errors"].clone(),
        frontend_context,
        host_diagnostics,
    };
    let downloads = cfg
        .steam_root
        .parent()
        .and_then(|p| p.parent())
        .map(|home| home.join("Downloads"))
        .unwrap_or_else(|| cfg.runtime.join("diagnostics"));
    diagnostics::collect_report_with_options(
        &cfg,
        std::path::Path::new("/etc/os-release"),
        &downloads,
        &snap,
        &thermal,
        &storage,
        &rec_status,
        failure.as_deref(),
        ts,
        &ctx,
        save_to_disk,
        upload_category,
    )
}

fn sample_minimal_hardware(engine: &Mutex<Engine>) -> Result<(f64, MinimalHardwareProfile)> {
    let eng = lock(engine)?;
    let clock = eng.config.clock()?;
    let sys_root = eng.config.sys_root.clone();
    let (snap, thermal) = {
        let mut sampler = eng.lock_sampler()?;
        (
            sampler.telemetry.read(clock),
            sampler.telemetry.thermal.snapshot(),
        )
    };
    drop(eng);
    let hw = diagnostics::collect_minimal_hardware_profile(
        &sys_root,
        std::path::Path::new("/etc/os-release"),
        &snap,
        &thermal,
    );
    Ok((clock.timestamp, hw))
}

pub const MAX_FRAME: usize = 32 * 1024 * 1024;
const MAX_WORKERS: usize = 8;
const ICON_WORKERS: usize = 2;
const ICON_QUEUE_LIMIT: usize = 64;
type Interrupts = Arc<Mutex<BTreeMap<u64, Arc<rusqlite::InterruptHandle>>>>;
fn lock<T>(mutex: &Mutex<T>) -> Result<std::sync::MutexGuard<'_, T>> {
    mutex
        .lock()
        .map_err(|_| Error("Backend state lock was poisoned".into()))
}
struct Output(Mutex<io::Stdout>);
impl Output {
    fn send(&self, value: &Value) -> Result<()> {
        let mut body = serde_json::to_vec(value)?;
        if body.len() > MAX_FRAME {
            return error("Backend response exceeds frame limit");
        }
        body.push(b'\n');
        let mut stdout = lock(&self.0)?;
        stdout.write_all(&body)?;
        stdout.flush()?;
        Ok(())
    }
    fn events(&self, events: Vec<Event>) -> Result<()> {
        for (name, value) in events {
            self.send(&json!({"event":name,"args":[value]}))?;
        }
        Ok(())
    }
}
struct InterruptRegistration {
    registry: Interrupts,
    id: u64,
}
impl Drop for InterruptRegistration {
    fn drop(&mut self) {
        if let Ok(mut registry) = self.registry.lock() {
            registry.remove(&self.id);
        }
    }
}
#[derive(Clone, PartialEq)]
struct SessionCacheKey {
    path: PathBuf,
    epoch: String,
    status: String,
    min_interval_id: i64,
    max_interval_id: i64,
    session_count: i64,
    active_count: i64,
    max_last_seen_bits: u64,
    reason_count: i64,
    game_name_bytes: i64,
}
#[derive(Default)]
struct HistoryCache {
    generation: u64,
    key: Option<SessionCacheKey>,
    sessions: Vec<Value>,
    timeline: TimelineIndex,
}
impl HistoryCache {
    fn clear(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        self.key = None;
        self.sessions.clear();
        self.timeline = TimelineIndex::default();
    }
}

fn session_cache_key(
    db: &Connection,
    path: &PathBuf,
    epoch: &str,
    status: &str,
) -> Result<SessionCacheKey> {
    let (min_id, max_id, s_cnt, a_cnt, max_ls, r_cnt, g_bytes): (
        i64,
        i64,
        i64,
        i64,
        f64,
        i64,
        i64,
    ) = db.query_row(
        "SELECT          (SELECT COALESCE(MIN(interval_id),0) FROM session_intervals),          (SELECT COALESCE(MAX(interval_id),0) FROM session_intervals),          (SELECT COUNT(*) FROM sessions),          (SELECT COALESCE(SUM(CASE WHEN status='active' THEN 1 ELSE 0 END),0) FROM sessions),          (SELECT COALESCE(MAX(last_seen),0.0) FROM sessions),          (SELECT COUNT(*) FROM session_reasons),          (SELECT COALESCE(SUM(LENGTH(name)),0) FROM games)",
        [],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
    )?;
    Ok(SessionCacheKey {
        path: path.clone(),
        epoch: epoch.to_string(),
        status: status.to_string(),
        min_interval_id: min_id,
        max_interval_id: max_id,
        session_count: s_cnt,
        active_count: a_cnt,
        max_last_seen_bits: max_ls.to_bits(),
        reason_count: r_cnt,
        game_name_bytes: g_bytes,
    })
}

fn history_call(
    engine: &Mutex<Engine>,
    gate: &Mutex<HistoryCache>,
    interrupts: Interrupts,
    stopped: &AtomicBool,
    id: u64,
    method: &str,
    args: &Value,
) -> Result<Value> {
    let mut cache = lock(gate)?;
    if stopped.load(Ordering::Acquire) {
        return error("Power Timeline is stopping");
    }
    let (path, epoch, status, interval) = {
        let mut engine = lock(engine)?;
        engine.flush_recorder();
        engine.recorder.storage.connection()?;
        (
            engine.recorder.storage.path.clone(),
            engine.recorder.epoch.clone(),
            engine.recorder.status.clone(),
            engine.recorder.interval,
        )
    };
    #[cfg(feature = "fixture")]
    {
        let directory = path.parent().unwrap();
        let hold = directory.join(".fixture-history-hold");
        if hold.exists() {
            std::fs::write(directory.join(".fixture-history-started"), b"started")?;
            let deadline = Instant::now() + Duration::from_secs(3);
            while hold.exists() {
                if Instant::now() >= deadline {
                    return error("fixture history gate not released");
                }
                thread::sleep(Duration::from_millis(10));
            }
        }
    }
    let target = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    crate::util::set_busy_timeout(&target, Duration::from_secs(5))?;
    target.execute_batch("PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; BEGIN DEFERRED;")?;
    lock(&interrupts)?.insert(id, Arc::new(target.get_interrupt_handle()));
    let _registration = InterruptRegistration {
        registry: interrupts,
        id,
    };
    let history = History {
        db: &target,
        status: &status,
        interval,
    };
    let default = |key: &str, value: Value| args.get(key).cloned().unwrap_or(value);
    let result = match method {
        "get_timeline" => {
            let with_temperatures = boolean_default(args, "include_temperatures", false)?;
            let max = default("max_points", json!(600));
            let start = &args["start"];
            let end = &args["end"];
            cache.timeline.sync(&target, &path, &epoch)?;
            let mut timeline = history.timeline_with_index(
                start,
                end,
                &max,
                &args["bucket_seconds"],
                Some(&cache.timeline),
            )?;
            if with_temperatures {
                let (start, end) = range(start, end)?;
                timeline["temperatures"] =
                    history.temperatures(start.unwrap(), end.unwrap(), validate_points(&max)?)?;
            }
            Ok(timeline)
        }
        "get_game_history" => {
            let start = &args["start"];
            let end = &args["end"];
            let metric = default("metric", json!("system"));
            let sort = default("sort", json!("recent"));
            let offset = default("offset", json!(0));
            let limit = default("limit", json!(50));
            if start.is_null() && end.is_null() {
                let (gid, metric, sort, offset, limit) =
                    parse_game_history_args(&args["game_id"], &metric, &sort, &offset, &limit)?;
                let key = session_cache_key(&target, &path, &epoch, &status)?;
                if cache.key.as_ref() != Some(&key) {
                    cache.sessions = history.sessions(None, None, None, None, false)?;
                    cache.key = Some(key);
                }
                Ok(format_game_history(
                    cache.sessions.clone(),
                    gid,
                    metric,
                    sort,
                    offset,
                    limit,
                ))
            } else {
                history.game_history(&args["game_id"], start, end, &metric, &sort, &offset, &limit)
            }
        }
        "get_session_detail" => {
            history.session_detail(&args["session_id"], &default("max_points", json!(600)))
        }
        _ => error("Unknown history method"),
    };
    let _ = target.execute_batch("COMMIT;");
    result
}
struct Permit(Arc<(Mutex<usize>, Condvar)>);
impl Drop for Permit {
    fn drop(&mut self) {
        let (count, changed) = &*self.0;
        if let Ok(mut count) = count.lock() {
            *count -= 1;
            changed.notify_one();
        }
    }
}
fn acquire(pool: &Arc<(Mutex<usize>, Condvar)>) -> Result<Permit> {
    let (count, changed) = &**pool;
    let mut count = lock(count)?;
    while *count >= MAX_WORKERS {
        count = changed
            .wait(count)
            .map_err(|_| Error("Worker pool lock was poisoned".into()))?;
    }
    *count += 1;
    Ok(Permit(pool.clone()))
}
fn reap(workers: &mut Vec<JoinHandle<()>>) -> Result<()> {
    let mut active = Vec::new();
    let mut failed = false;
    for worker in workers.drain(..) {
        if worker.is_finished() {
            if worker.join().is_err() {
                failed = true;
            }
        } else {
            active.push(worker);
        }
    }
    *workers = active;
    if failed {
        error("Backend worker panicked")
    } else {
        Ok(())
    }
}
fn handle_remember_icon(
    icon_rw: &RwLock<()>,
    icon_db: &Mutex<GameIcons>,
    icon_fetcher: &GameIcons,
    #[cfg(feature = "fixture")] fixture_runtime: &PathBuf,
    stopped: &AtomicBool,
    args: &Value,
) -> Result<Value> {
    if stopped.load(Ordering::Acquire) {
        return error("Power Timeline is stopping");
    }
    let _op = icon_rw
        .read()
        .map_err(|_| Error("Icon gate lock was poisoned".into()))?;
    if stopped.load(Ordering::Acquire) {
        return error("Power Timeline is stopping");
    }
    #[cfg(feature = "fixture")]
    {
        let hold = fixture_runtime.join(".fixture-icon-hold");
        if hold.exists() {
            std::fs::write(fixture_runtime.join(".fixture-icon-started"), b"started")?;
            let deadline = Instant::now() + Duration::from_secs(3);
            while hold.exists() {
                if Instant::now() >= deadline {
                    return error("fixture icon gate not released");
                }
                thread::sleep(Duration::from_millis(10));
            }
        }
    }
    let (app, account) = icon_args(args)?;
    let source = args["source"]
        .as_str()
        .ok_or_else(|| Error("icon source exceeds the size limit".into()))?;
    let (app, account, key) = {
        let icons = lock(icon_db)?;
        match icons.prepare_remember(app, account, source)? {
            Ok(hit) => return Ok(hit),
            Err(pending) => pending,
        }
    };
    // Network/file fetch runs without holding Mutex<Engine> or icon_db lock.
    let (data, kind) = icon_fetcher.fetch_source(source, &app, &account)?;
    let icons = lock(icon_db)?;
    icons.store_remembered(&app, &account, &key, &data, &kind)
}

pub fn serve(mut engine: Engine) -> Result<()> {
    let manual = engine.config.manual;
    if !manual {
        engine.set_background_mode(true);
    }
    let topology = Arc::new(TopologyService::new(
        engine.config.sys_root.clone(),
        engine.config.proc_root.clone(),
    ));
    let hid_watch = Arc::new(HidWatchService::new(
        engine.config.sys_root.clone(),
        PathBuf::from("/dev"),
    ));
    let gamepad_dev_root = engine
        .config
        .sys_root
        .parent()
        .map(|p| p.join("dev"))
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| PathBuf::from("/dev"));
    let gamepad_tester = Arc::new(GamepadTesterService::new(
        engine.config.sys_root.clone(),
        gamepad_dev_root,
    ));
    let diagnostics = Arc::new(DiagnosticsService::new());
    let updater = Arc::new(UpdaterService::new(
        engine.config.runtime.clone(),
        engine.config.plugin_root.clone(),
    ));
    let cloud_gateway = Arc::new(CloudGatewayService::new(engine.config.runtime.clone()));
    let ha_bridge = engine.ha_bridge.clone();
    let icon_fetcher = Arc::new(engine.icons.clone());
    let icon_db = Arc::new(Mutex::new(engine.icons.clone()));
    let icon_rw = Arc::new(RwLock::new(()));
    #[cfg(feature = "fixture")]
    let fixture_runtime = Arc::new(engine.config.runtime.clone());
    let engine = Arc::new(Mutex::new(engine));
    let output = Arc::new(Output(Mutex::new(io::stdout())));
    let stopped = Arc::new(AtomicBool::new(false));
    let changed = Arc::new((Mutex::new(()), Condvar::new()));
    let gate = Arc::new(Mutex::new(HistoryCache::default()));
    let interrupts: Interrupts = Arc::new(Mutex::new(BTreeMap::new()));
    let ids = AtomicU64::new(1);
    let sampler = if manual {
        None
    } else {
        let (engine, output, stopped, changed) = (
            engine.clone(),
            output.clone(),
            stopped.clone(),
            changed.clone(),
        );
        Some(thread::spawn(move || {
            while !stopped.load(Ordering::Acquire) {
                let began = Instant::now();
                let plan = match engine.lock() {
                    Ok(engine) => engine.prepare_tick(),
                    Err(_) => {
                        stopped.store(true, Ordering::Release);
                        break;
                    }
                };
                let Some(plan) = plan else {
                    break;
                };
                // Collect hardware /proc and sysfs telemetry without holding Mutex<Engine>.
                let sampled = collect_sampled_tick(&plan);
                let events = match engine.lock() {
                    Ok(mut engine) => {
                        let commit = sampled.and_then(|s| engine.commit_sampled_tick(s));
                        if let Err(e) = commit {
                            engine.recorder.fail(&e.0);
                            engine.failure = Some(e.0);
                        }
                        engine.take_events()
                    }
                    Err(_) => {
                        stopped.store(true, Ordering::Release);
                        break;
                    }
                };
                if output.events(events).is_err() {
                    stopped.store(true, Ordering::Release);
                    break;
                }
                let duration = Duration::from_secs(1)
                    .saturating_sub(began.elapsed())
                    .max(Duration::from_millis(50));
                let (mutex, notification) = &*changed;
                if let Ok(guard) = mutex.lock() {
                    let _ = notification
                        .wait_timeout_while(guard, duration, |_| !stopped.load(Ordering::Acquire));
                }
            }
        }))
    };
    let heartbeat_bg = if manual || cfg!(feature = "fixture") {
        None
    } else {
        let (engine, updater, cloud_gateway, stopped, changed) = (
            engine.clone(),
            updater.clone(),
            cloud_gateway.clone(),
            stopped.clone(),
            changed.clone(),
        );
        Some(thread::spawn(move || {
            let (mutex, notification) = &*changed;
            if let Ok(guard) = mutex.lock() {
                let _ = notification.wait_timeout_while(
                    guard,
                    Duration::from_secs(60),
                    |_| !stopped.load(Ordering::Acquire),
                );
            }
            if stopped.load(Ordering::Acquire) {
                return;
            }
            if let Ok((now, hw)) = sample_minimal_hardware(&engine) {
                let upd = updater.status().unwrap_or_else(|_| json!({}));
                let _ = cloud_gateway.maybe_send_heartbeat(now, false, &hw, &upd);
            }
        }))
    };
    let warmup = if manual {
        None
    } else {
        let (engine, gate, interrupts, stopped) = (
            engine.clone(),
            gate.clone(),
            interrupts.clone(),
            stopped.clone(),
        );
        let wid = ids.fetch_add(1, Ordering::Relaxed);
        Some(thread::spawn(move || {
            let Ok(meta) = (|| -> Result<_> {
                let generation_id = lock(&gate)?.generation;
                let mut engine = lock(&engine)?;
                engine.flush_recorder();
                engine.recorder.storage.connection()?;
                Ok((
                    generation_id,
                    engine.recorder.storage.path.clone(),
                    engine.recorder.epoch.clone(),
                    engine.recorder.status.clone(),
                    engine.recorder.interval,
                ))
            })() else {
                return;
            };
            if stopped.load(Ordering::Acquire) {
                return;
            }
            let (generation_id, path, epoch, status, interval) = meta;
            let Ok(target) = Connection::open_with_flags(
                &path,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            ) else {
                return;
            };
            let _ = crate::util::set_busy_timeout(&target, Duration::from_secs(2));
            if target
                .execute_batch("PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; BEGIN DEFERRED;")
                .is_err()
            {
                return;
            }
            if let Ok(mut reg) = interrupts.lock() {
                reg.insert(wid, Arc::new(target.get_interrupt_handle()));
            }
            let _reg = InterruptRegistration {
                registry: interrupts,
                id: wid,
            };
            let mut timeline = TimelineIndex::default();
            let tl_ok = timeline.sync(&target, &path, &epoch).is_ok();
            let history = History {
                db: &target,
                status: &status,
                interval,
            };
            let sess = session_cache_key(&target, &path, &epoch, &status)
                .ok()
                .and_then(|key| history.sessions(None, None, None, None, false).ok().map(|rows| (key, rows)));
            let _ = target.execute_batch("COMMIT;");
            if !stopped.load(Ordering::Acquire) {
                if let Ok(mut cache) = gate.lock() {
                    if cache.generation == generation_id {
                        if tl_ok && cache.timeline.max_sample_id == 0 {
                            cache.timeline = timeline;
                        }
                        if let Some((key, rows)) = sess {
                            if cache.key.is_none() {
                                cache.key = Some(key);
                                cache.sessions = rows;
                            }
                        }
                    }
                }
            }
        }))
    };
    let (icon_tx, icon_rx) = mpsc::sync_channel::<(u64, Value)>(ICON_QUEUE_LIMIT);
    let icon_rx = Arc::new(Mutex::new(icon_rx));
    let mut icon_workers = Vec::with_capacity(ICON_WORKERS);
    for _ in 0..ICON_WORKERS {
        let (icon_rx, icon_rw, icon_db, icon_fetcher, output, stopped) = (
            icon_rx.clone(),
            icon_rw.clone(),
            icon_db.clone(),
            icon_fetcher.clone(),
            output.clone(),
            stopped.clone(),
        );
        #[cfg(feature = "fixture")]
        let fixture_runtime = fixture_runtime.clone();
        icon_workers.push(thread::spawn(move || {
            loop {
                let job = match icon_rx.lock() {
                    Ok(rx) => rx.recv(),
                    Err(_) => break,
                };
                let Ok((id, args)) = job else { break };
                let result = handle_remember_icon(
                    &icon_rw,
                    &icon_db,
                    &icon_fetcher,
                    #[cfg(feature = "fixture")]
                    &fixture_runtime,
                    &stopped,
                    &args,
                );
                let response = match result {
                    Ok(value) => json!({"id":id,"result":value}),
                    Err(e) => json!({"id":id,"error":{"message":e.to_string()}}),
                };
                if output.send(&response).is_err() {
                    stopped.store(true, Ordering::Release);
                    break;
                }
            }
        }));
    }
    let mut icon_tx = Some(icon_tx);
    let pool = Arc::new((Mutex::new(0usize), Condvar::new()));
    let mut workers = Vec::new();
    let mut shutdown_id = None;
    let read_result = (|| {
        let stdin = io::stdin();
        let mut reader = stdin.lock();
        loop {
            reap(&mut workers)?;
            let mut body = Vec::new();
            let n = Read::by_ref(&mut reader)
                .take(MAX_FRAME as u64 + 1)
                .read_until(b'\n', &mut body)?;
            if n == 0 {
                break;
            }
            if n > MAX_FRAME || body.last() != Some(&b'\n') {
                return error("Invalid or oversized backend request frame");
            }
            let request: Value = serde_json::from_slice(&body)?;
            let id = request["id"]
                .as_u64()
                .ok_or_else(|| Error("Invalid backend request ID".into()))?;
            let method = request["method"]
                .as_str()
                .filter(|s| !s.is_empty() && s.len() <= 128)
                .ok_or_else(|| Error("Invalid backend request method".into()))?
                .to_string();
            let args = request.get("params").cloned().unwrap_or(json!({}));
            if !args.is_object() {
                return error("Backend request parameters must be an object");
            }
            if method == "shutdown" {
                shutdown_id = Some(id);
                break;
            }
            if stopped.load(Ordering::Acquire) {
                output.send(&json!({"id":id,"error":{"message":"Power Timeline is stopping"}}))?;
                continue;
            }
            if method == "remember_game_icon" {
                if let Some(tx) = icon_tx.as_ref() {
                    if let Err(err) = tx.try_send((id, args)) {
                        let msg = match err {
                            mpsc::TrySendError::Full(_) => "Icon archive queue is full",
                            mpsc::TrySendError::Disconnected(_) => "Power Timeline is stopping",
                        };
                        output.send(&json!({"id":id,"error":{"message":msg}}))?;
                    }
                } else {
                    output.send(&json!({"id":id,"error":{"message":"Power Timeline is stopping"}}))?;
                }
                continue;
            }
            let permit = acquire(&pool)?;
            let (engine, topology, hid_watch, gamepad_tester, diagnostics, updater, cloud_gateway, ha_bridge, icon_rw, icon_db, output, gate, interrupts, stopped) = (
                engine.clone(),
                topology.clone(),
                hid_watch.clone(),
                gamepad_tester.clone(),
                diagnostics.clone(),
                updater.clone(),
                cloud_gateway.clone(),
                ha_bridge.clone(),
                icon_rw.clone(),
                icon_db.clone(),
                output.clone(),
                gate.clone(),
                interrupts.clone(),
                stopped.clone(),
            );
            let query_id = ids.fetch_add(1, Ordering::Relaxed);
            workers.push(thread::spawn(move || {
                let _permit = permit;
                let result = if method == "get_ha_mqtt_status" {
                    Ok(ha_bridge.status())
                } else if method == "set_ha_mqtt_config" {
                    ha_bridge.update_config(&args)
                } else if method == "test_ha_mqtt_connection" {
                    ha_bridge.test_connection_config(&args)
                } else if method == "get_hardware_topology" {
                    boolean_default(&args, "refresh", false)
                        .map(|refresh| topology.snapshot(refresh))
                } else if method == "set_hid_watch" {
                    let emit_out = output.clone();
                    let emit_stop = stopped.clone();
                    boolean_default(&args, "enabled", false).and_then(|enabled| {
                        let haptics = match args.get("haptics") {
                            None | Some(Value::Null) => Ok(None),
                            Some(Value::Bool(v)) => Ok(Some(*v)),
                            Some(_) => Err(crate::util::Error("haptics must be a boolean".into())),
                        };
                        haptics.map(|h| {
                            let emit: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(move |state| {
                                if !emit_stop.load(Ordering::Acquire) {
                                    let _ = emit_out.events(vec![("hid_state".into(), state)]);
                                }
                            });
                            hid_watch.set_enabled(enabled, h, emit)
                        })
                    })
                } else if method == "list_gamepads" {
                    Ok(gamepad_tester.list_devices())
                } else if method == "set_gamepad_test" {
                    let emit_out = output.clone();
                    let emit_stop = stopped.clone();
                    boolean_default(&args, "enabled", false).map(|enabled| {
                        let device_id = args.get("device_id").and_then(|v| v.as_str());
                        let emit: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(move |frame| {
                            if !emit_stop.load(Ordering::Acquire) {
                                let _ = emit_out.events(vec![("gamepad_state".into(), frame)]);
                            }
                        });
                        gamepad_tester.set_active(enabled, device_id, emit)
                    })
                } else if method == "trigger_gamepad_rumble" {
                    let device_id = args
                        .get("device_id")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let left = args.get("left").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    let right = args.get("right").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    let duration_ms = args
                        .get("duration_ms")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(280);
                    if left > 0.01 || right > 0.01 {
                        hid_watch.suppress_haptics_for(Duration::from_millis(duration_ms.clamp(80, 1500) + 60));
                    }
                    Ok(gamepad_tester.trigger_rumble(device_id, left, right, duration_ms))
                } else if method == "set_gamepad_feature" {
                    let device_id = args
                        .get("device_id")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let feature = args
                        .get("feature")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let params = args.get("params").cloned().unwrap_or_else(|| json!({}));
                    Ok(gamepad_tester.set_feature(device_id, feature, &params))
                } else if method == "generate_diagnostic_report" {
                    collect_live_diagnostic_report(&engine, &topology, &gamepad_tester, &updater, &args, true, None)
                        .and_then(|r| diagnostics.store_report(r))
                } else if method == "start_diagnostic_share" {
                    (|| {
                        let ttl = args
                            .get("ttl_seconds")
                            .and_then(|v| v.as_u64())
                            .unwrap_or(SHARE_TTL_SECONDS);
                        let locale = args
                            .get("locale")
                            .and_then(|v| v.as_str())
                            .unwrap_or("en")
                            .to_string();
                        let reuse_existing = args
                            .get("reuse_report")
                            .and_then(|v| v.as_bool())
                            .or_else(|| {
                                args.get("frontend_context")
                                    .and_then(|fc| fc.get("reuse_report"))
                                    .and_then(|v| v.as_bool())
                            })
                            .unwrap_or(false);
                        let share_report = match reuse_existing
                            .then(|| diagnostics.active_share_report())
                            .transpose()?
                            .flatten()
                        {
                            Some(bound) => bound,
                            None => {
                                let report = collect_live_diagnostic_report(
                                    &engine,
                                    &topology,
                                    &gamepad_tester,
                                    &updater,
                                    &args,
                                    false,
                                    None,
                                )?;
                                let _ = diagnostics.store_report(report.clone())?;
                                report
                            }
                        };
                        let now = lock(&engine)?.config.clock()?.timestamp;
                        let bind = if cfg!(feature = "fixture") {
                            "127.0.0.1:0"
                        } else {
                            "0.0.0.0:0"
                        };
                        diagnostics.start_share_with_report(share_report, bind, ttl, &locale, now)
                    })()
                } else if method == "stop_diagnostic_share" {
                    diagnostics.stop_share()
                } else if method == "get_diagnostic_share_status" {
                    diagnostics.status()
                } else if method == "upload_diagnostic_report" {
                    (|| {
                        let category = args
                            .get("category")
                            .and_then(|v| v.as_str())
                            .map(cloud_gateway::normalize_diag_category)
                            .unwrap_or("general");
                        let report = collect_live_diagnostic_report(
                            &engine,
                            &topology,
                            &gamepad_tester,
                            &updater,
                            &args,
                            false,
                            Some(category),
                        )?;
                        let upload_res = cloud_gateway.upload_diagnostic_bytes(&report.json_bytes, category)?;
                        let code = upload_res["code"].as_str().unwrap_or("");
                        let stored_api = diagnostics.store_uploaded_report(report, code, category)?;
                        Ok(json!({
                            "code": code,
                            "category": category,
                            "expires_at": upload_res["expires_at"],
                            "retention_days": upload_res["retention_days"],
                            "deduped": upload_res["deduped"],
                            "report": stored_api,
                        }))
                    })()
                } else if method == "get_usage_telemetry_status" {
                    (|| {
                        let (_, hw) = sample_minimal_hardware(&engine)?;
                        let upd = updater.status().unwrap_or_else(|_| json!({}));
                        cloud_gateway.telemetry_status(&hw, &upd)
                    })()
                } else if method == "set_usage_telemetry_enabled" {
                    (|| {
                        let enabled = boolean_default(&args, "enabled", true)?;
                        let (_, hw) = sample_minimal_hardware(&engine)?;
                        let upd = updater.status().unwrap_or_else(|_| json!({}));
                        cloud_gateway.set_telemetry_enabled(enabled, &hw, &upd)
                    })()
                } else if method == "get_update_status" {
                    updater.status()
                } else if method == "check_for_updates" {
                    (|| {
                        let force = boolean_default(&args, "force", false)?;
                        let now = lock(&engine)?.config.clock()?.timestamp;
                        let res = updater.check(force, now)?;
                        if !cfg!(feature = "fixture") {
                            let (eng_bg, cg_bg, res_bg) = (engine.clone(), cloud_gateway.clone(), res.clone());
                            thread::spawn(move || {
                                if let Ok((ts, hw)) = sample_minimal_hardware(&eng_bg) {
                                    let _ = cg_bg.maybe_send_heartbeat(ts, false, &hw, &res_bg);
                                }
                            });
                        }
                        Ok(res)
                    })()
                } else if method == "set_update_mirror" {
                    let prefix = args
                        .get("mirror_prefix")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    updater.set_mirror_prefix(prefix)
                } else if method == "prepare_native_install" {
                    (|| {
                        let now = lock(&engine)?.config.clock()?.timestamp;
                        updater.prepare_native_install(now)
                    })()
                } else if method == "install_update" {
                    (|| {
                        let now = lock(&engine)?.config.clock()?.timestamp;
                        updater.install(now)
                    })()
                } else if method == "restart_plugin_loader" {
                    (|| {
                        let res = updater.request_restart()?;
                        let _ = diagnostics.stop_share();
                        if !cfg!(feature = "fixture") {
                            ha_bridge.close();
                            if let Ok(mut eng) = lock(&engine) {
                                eng.flush_recorder();
                                if let Some(ctrl) = eng.controls.as_mut() {
                                    let _ = ctrl.close();
                                }
                            }
                        }
                        Ok(res)
                    })()
                } else if method == "get_game_icon" {
                    (|| {
                        let _op = icon_rw
                            .read()
                            .map_err(|_| Error("Icon gate lock was poisoned".into()))?;
                        let (app, account) = icon_args(&args)?;
                        let cache = boolean_default(&args, "cache_only", false)?;
                        let revision = if args["revision"].is_null() {
                            None
                        } else {
                            args["revision"].as_str()
                        };
                        let mut icons = lock(&icon_db)?;
                        icons.read(app, account, revision, cache)
                    })()
                } else if ["get_timeline", "get_game_history", "get_session_detail"]
                    .contains(&method.as_str())
                {
                    history_call(
                        &engine, &gate, interrupts, &stopped, query_id, &method, &args,
                    )
                } else {
                    (|| {
                        let _clear = if method == "clear_storage" {
                            let mut cache = lock(&gate)?;
                            cache.clear();
                            Some(cache)
                        } else {
                            None
                        };
                        let _icon_clear = if method == "clear_storage"
                            && matches!(args["category"].as_str(), Some("icons" | "all"))
                        {
                            Some(
                                icon_rw
                                    .write()
                                    .map_err(|_| Error("Icon gate lock was poisoned".into()))?,
                            )
                        } else {
                            None
                        };
                        let mut engine = lock(&engine)?;
                        let result = engine.call(&method, &args);
                        output.events(engine.take_events())?;
                        result
                    })()
                };
                let response = match result {
                    Ok(value) => json!({"id":id,"result":value}),
                    Err(e) => json!({"id":id,"error":{"message":e.to_string()}}),
                };
                if output.send(&response).is_err() {
                    stopped.store(true, Ordering::Release);
                }
            }));
        }
        Ok(())
    })();
    stopped.store(true, Ordering::Release);
    ha_bridge.close();
    hid_watch.close();
    gamepad_tester.close();
    let _ = diagnostics.stop_share();
    changed.1.notify_all();
    if read_result.is_err() {
        if let Ok(registry) = interrupts.lock() {
            for handle in registry.values() {
                handle.interrupt();
            }
        }
    }
    let mut cleanup_error = None;
    if let Some(sampler) = sampler {
        if sampler.join().is_err() {
            cleanup_error = Some(Error("Sampler thread panicked".into()));
        }
    }
    if let Some(warmup) = warmup {
        let _ = warmup.join();
    }
    if let Some(hb) = heartbeat_bg {
        let _ = hb.join();
    }
    drop(icon_tx.take());
    for worker in icon_workers {
        if worker.join().is_err() {
            cleanup_error = Some(Error("Icon worker panicked".into()));
        }
    }
    for worker in workers {
        if worker.join().is_err() {
            cleanup_error = Some(Error("Backend worker panicked".into()));
        }
    }
    // Idempotent final sweep after all RPC workers have exited so no late
    // hardware feature write or late HA config update can outlive shutdown restore.
    ha_bridge.close();
    gamepad_tester.close();
    let closed = lock(&engine)?.close();
    if let Some(id) = shutdown_id {
        let response = match &closed {
            Ok(()) => json!({"id":id,"result":{"stopped":true}}),
            Err(e) => json!({"id":id,"error":{"message":e.to_string()}}),
        };
        output.send(&response)?;
    }
    read_result?;
    if let Some(error) = cleanup_error {
        return Err(error);
    }
    closed
}
