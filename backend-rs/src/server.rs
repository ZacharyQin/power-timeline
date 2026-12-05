use crate::{
    engine::{Engine, Event, boolean_default},
    hid_watch::HidWatchService,
    history::{History, range, validate_points},
    topology::TopologyService,
    util::{Error, Result, error},
};
use rusqlite::{
    Connection, OpenFlags,
    backup::{Backup, StepResult},
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    io::{self, BufRead, Read, Write},
    path::PathBuf,
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

pub const MAX_FRAME: usize = 32 * 1024 * 1024;
const MAX_WORKERS: usize = 8;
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
fn history_call(
    engine: &Mutex<Engine>,
    gate: &Mutex<()>,
    interrupts: Interrupts,
    stopped: &AtomicBool,
    id: u64,
    method: &str,
    args: &Value,
) -> Result<Value> {
    let _gate = lock(gate)?;
    if stopped.load(Ordering::Acquire) {
        return error("Power Timeline is stopping");
    }
    let (path, status, interval) = {
        let engine = lock(engine)?;
        engine.recorder.storage.connection()?;
        (
            engine.recorder.storage.path.clone(),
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
    let source = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    source.busy_timeout(Duration::from_secs(5))?;
    let mut target = Connection::open_in_memory()?;
    {
        let backup = Backup::new(&source, &mut target)?;
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            if Instant::now() >= deadline {
                return error("History snapshot timed out");
            }
            match backup.step(256)? {
                StepResult::Done => break,
                StepResult::More => (),
                StepResult::Busy | StepResult::Locked => thread::sleep(Duration::from_millis(1)),
                _ => return error("Unexpected history snapshot state"),
            }
        }
    }
    drop(source);
    target.execute_batch("PRAGMA query_only=ON;")?;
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
    match method {
        "get_timeline" => {
            let with_temperatures = boolean_default(args, "include_temperatures", false)?;
            let max = default("max_points", json!(600));
            let start = &args["start"];
            let end = &args["end"];
            let mut timeline = history.timeline(start, end, &max, &args["bucket_seconds"])?;
            if with_temperatures {
                let (start, end) = range(start, end)?;
                timeline["temperatures"] =
                    history.temperatures(start.unwrap(), end.unwrap(), validate_points(&max)?)?;
            }
            Ok(timeline)
        }
        "get_game_history" => history.game_history(
            &args["game_id"],
            &args["start"],
            &args["end"],
            &default("metric", json!("system")),
            &default("sort", json!("recent")),
            &default("offset", json!(0)),
            &default("limit", json!(50)),
        ),
        "get_session_detail" => {
            history.session_detail(&args["session_id"], &default("max_points", json!(600)))
        }
        _ => error("Unknown history method"),
    }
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
pub fn serve(engine: Engine) -> Result<()> {
    let manual = engine.config.manual;
    let topology = Arc::new(TopologyService::new(
        engine.config.sys_root.clone(),
        engine.config.proc_root.clone(),
    ));
    let hid_watch = Arc::new(HidWatchService::new(
        engine.config.sys_root.clone(),
        PathBuf::from("/dev"),
    ));
    let engine = Arc::new(Mutex::new(engine));
    let output = Arc::new(Output(Mutex::new(io::stdout())));
    let stopped = Arc::new(AtomicBool::new(false));
    let changed = Arc::new((Mutex::new(()), Condvar::new()));
    let gate = Arc::new(Mutex::new(()));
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
                let events = match engine.lock() {
                    Ok(mut engine) => {
                        if let Err(e) = engine.tick() {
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
            let permit = acquire(&pool)?;
            let (engine, topology, hid_watch, output, gate, interrupts, stopped) = (
                engine.clone(),
                topology.clone(),
                hid_watch.clone(),
                output.clone(),
                gate.clone(),
                interrupts.clone(),
                stopped.clone(),
            );
            let query_id = ids.fetch_add(1, Ordering::Relaxed);
            workers.push(thread::spawn(move || {
                let _permit = permit;
                let result = if method == "get_hardware_topology" {
                    boolean_default(&args, "refresh", false)
                        .map(|refresh| topology.snapshot(refresh))
                } else if method == "set_hid_watch" {
                    let emit_out = output.clone();
                    let emit_stop = stopped.clone();
                    boolean_default(&args, "enabled", false).map(|enabled| {
                        let emit: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(move |state| {
                            if !emit_stop.load(Ordering::Acquire) {
                                let _ = emit_out.events(vec![("hid_state".into(), state)]);
                            }
                        });
                        hid_watch.set_enabled(enabled, emit)
                    })
                } else if ["get_timeline", "get_game_history", "get_session_detail"]
                    .contains(&method.as_str())
                {
                    history_call(
                        &engine, &gate, interrupts, &stopped, query_id, &method, &args,
                    )
                } else {
                    (|| {
                        let _clear = if method == "clear_storage" {
                            Some(lock(&gate)?)
                        } else {
                            None
                        };
                        let mut engine = lock(&engine)?;
                        #[cfg(feature = "fixture")]
                        if method == "remember_game_icon" {
                            let hold = engine.config.runtime.join(".fixture-icon-hold");
                            if hold.exists() {
                                std::fs::write(
                                    engine.config.runtime.join(".fixture-icon-started"),
                                    b"started",
                                )?;
                                let deadline = Instant::now() + Duration::from_secs(3);
                                while hold.exists() {
                                    if Instant::now() >= deadline {
                                        return error("fixture icon gate not released");
                                    }
                                    thread::sleep(Duration::from_millis(10));
                                }
                            }
                        }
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
    hid_watch.close();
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
    for worker in workers {
        if worker.join().is_err() {
            cleanup_error = Some(Error("Backend worker panicked".into()));
        }
    }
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
