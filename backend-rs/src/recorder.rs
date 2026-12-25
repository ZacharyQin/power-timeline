use crate::{
    attribution::MODEL,
    charging::ChargeHistory,
    history::History,
    model::{Sample, Supply, discontinuity},
    storage::{self, InternCache, SampleReader, Storage},
    util::{self, Error, Result, array, error, num, python_string, query, text},
};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

const MAX_PENDING_FRAMES: usize = 60;

#[derive(Clone)]
struct Game {
    name: String,
    identities: BTreeSet<(i64, i64)>,
}

#[derive(Clone)]
struct Active {
    created_seq: u64,
    session: String,
    game_id: String,
    identities: BTreeSet<(i64, i64)>,
    started_at: f64,
    last_seen: f64,
    partial_start: bool,
    battery_start: Option<f64>,
    battery_end: Option<f64>,
    reasons: Vec<String>,
    system_wh: Option<f64>,
    system_seconds: f64,
    cpu_wh: Option<f64>,
    cpu_seconds: f64,
    gpu_wh: Option<f64>,
    gpu_seconds: f64,
}

#[derive(Clone)]
enum SessionOp {
    Create {
        session_id: String,
        game_id: String,
        name: String,
        timestamp: f64,
        partial_start: bool,
        battery_percent: Option<f64>,
    },
    Update {
        session_id: String,
        game_id: String,
        timestamp: f64,
        battery_percent: Option<f64>,
    },
}

#[derive(Clone)]
struct PendingSessionInterval {
    session_id: String,
    system_wh: Option<f64>,
    cpu_wh: Option<f64>,
    gpu_wh: Option<f64>,
    reasons: Vec<String>,
}

#[derive(Clone)]
struct PendingInterval {
    start: f64,
    end: f64,
    seconds: f64,
    system_start_w: Option<f64>,
    system_end_w: Option<f64>,
    sessions: Vec<PendingSessionInterval>,
}

#[derive(Clone)]
struct PendingFrame {
    sample: Sample,
    closed_sessions: Vec<(String, &'static str)>,
    session_ops: Vec<SessionOp>,
    interval: Option<PendingInterval>,
}

pub struct Recorder {
    pub storage: Storage,
    pub interval: f64,
    pub epoch: String,
    pub revision: u64,
    pub prune_revision: u64,
    pub status: String,
    pub error: Option<String>,
    segment: i64,
    previous: Option<Sample>,
    previous_id: Option<i64>,
    active: BTreeMap<String, Active>,
    next_seq: u64,
    names: BTreeMap<String, String>,
    batch_window: f64,
    pending: Vec<PendingFrame>,
    last_compact_ts: Option<f64>,
    pub latest: Option<Value>,
    pub charging: ChargeHistory,
}

fn is_transient_lock(e: &Error) -> bool {
    let lower = e.0.to_lowercase();
    lower.contains("locked") || lower.contains("busy")
}

fn merge_active_reasons(existing: &mut Vec<String>, added: &BTreeSet<String>) {
    if added.is_empty() {
        return;
    }
    let merged: Vec<String> = existing
        .iter()
        .chain(added.iter())
        .cloned()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    *existing = merged;
}

fn build_frame(
    sample: &Sample,
    games: &BTreeMap<String, Game>,
    estimates: &Value,
    previous: Option<&Sample>,
    old_active: &BTreeMap<String, Active>,
    reason: Option<&str>,
    next_seq: &mut u64,
) -> Result<(PendingFrame, BTreeMap<String, Active>, bool)> {
    let mut closed_sessions = Vec::new();
    for (id, old) in old_active {
        let surviving = games
            .get(id)
            .is_some_and(|g| !old.identities.is_disjoint(&g.identities));
        if reason.is_some() || !surviving {
            closed_sessions.push((
                old.session.clone(),
                if reason.is_some() {
                    "interrupted"
                } else {
                    "ended"
                },
            ));
        }
    }

    let mut active = BTreeMap::new();
    let mut session_ops = Vec::with_capacity(games.len());
    let mut created_any = false;
    for (id, game) in games {
        let old = old_active.get(id);
        let surviving =
            old.is_some_and(|a| reason.is_none() && !a.identities.is_disjoint(&game.identities));
        let entry = if surviving {
            let mut updated = old.unwrap().clone();
            updated.identities = game.identities.clone();
            updated.last_seen = sample.clock.timestamp;
            updated.battery_start = updated.battery_start.or(sample.battery_percent);
            updated.battery_end = sample.battery_percent.or(updated.battery_end);
            session_ops.push(SessionOp::Update {
                session_id: updated.session.clone(),
                game_id: id.clone(),
                timestamp: sample.clock.timestamp,
                battery_percent: sample.battery_percent,
            });
            updated
        } else {
            created_any = true;
            let session = util::uuid()?;
            let created_seq = *next_seq;
            *next_seq += 1;
            let partial_start = reason.is_some();
            session_ops.push(SessionOp::Create {
                session_id: session.clone(),
                game_id: id.clone(),
                name: game.name.clone(),
                timestamp: sample.clock.timestamp,
                partial_start,
                battery_percent: sample.battery_percent,
            });
            Active {
                created_seq,
                session,
                game_id: id.clone(),
                identities: game.identities.clone(),
                started_at: sample.clock.timestamp,
                last_seen: sample.clock.timestamp,
                partial_start,
                battery_start: sample.battery_percent,
                battery_end: sample.battery_percent,
                reasons: if partial_start {
                    vec!["observed_mid_run".into()]
                } else {
                    Vec::new()
                },
                system_wh: None,
                system_seconds: 0.0,
                cpu_wh: None,
                cpu_seconds: 0.0,
                gpu_wh: None,
                gpu_seconds: 0.0,
            }
        };
        active.insert(id.clone(), entry);
    }

    let interval = if let Some(previous) = previous {
        if reason.is_none() {
            let seconds = sample.clock.monotonic - previous.clock.monotonic;
            let system = previous.system_w.zip(sample.system_w);
            let sole = old_active.len() == 1 && active.len() == 1;
            let mut session_intervals = Vec::new();
            for (id, game) in &mut active {
                if !old_active.get(id).is_some_and(|a| a.session == game.session) {
                    continue;
                }
                let estimate = &estimates[id];
                let mut reasons: BTreeSet<String> = array(&estimate["reasons"])
                    .iter()
                    .map(python_string)
                    .collect();
                let mut values = Vec::with_capacity(2);
                for domain in ["cpu", "gpu"] {
                    let value = num(&estimate[format!("{domain}_wh")]).filter(|e| *e >= 0.0);
                    if value.is_none() {
                        reasons.insert(format!("{domain}_estimate_unavailable"));
                    }
                    values.push(value);
                }
                if !sole {
                    reasons.insert("shared_system_unallocated".into());
                }
                if system.is_none() {
                    reasons.insert("system_measurement_unavailable".into());
                }
                let system_wh = system.filter(|_| sole).map(|(a, b)| (a + b) * 0.5 * seconds / 3600.0);
                let cpu_wh = values[0];
                let gpu_wh = values[1];
                if let Some(wh) = system_wh {
                    game.system_wh = Some(game.system_wh.unwrap_or(0.0) + wh);
                    game.system_seconds += seconds;
                }
                if let Some(wh) = cpu_wh {
                    game.cpu_wh = Some(game.cpu_wh.unwrap_or(0.0) + wh);
                    game.cpu_seconds += seconds;
                }
                if let Some(wh) = gpu_wh {
                    game.gpu_wh = Some(game.gpu_wh.unwrap_or(0.0) + wh);
                    game.gpu_seconds += seconds;
                }
                merge_active_reasons(&mut game.reasons, &reasons);
                session_intervals.push(PendingSessionInterval {
                    session_id: game.session.clone(),
                    system_wh,
                    cpu_wh,
                    gpu_wh,
                    reasons: reasons.into_iter().collect(),
                });
            }
            Some(PendingInterval {
                start: previous.clock.timestamp,
                end: sample.clock.timestamp,
                seconds,
                system_start_w: system.map(|s| s.0),
                system_end_w: system.map(|s| s.1),
                sessions: session_intervals,
            })
        } else {
            None
        }
    } else {
        None
    };

    let sessions_changed = !closed_sessions.is_empty() || created_any;
    Ok((
        PendingFrame {
            sample: sample.clone(),
            closed_sessions,
            session_ops,
            interval,
        },
        active,
        sessions_changed,
    ))
}

fn write_frames(
    db: &Connection,
    frames: &[PendingFrame],
    mut prev_id: Option<i64>,
) -> Result<Option<i64>> {
    let mut cache = InternCache::default();
    let mut insert_sample = db.prepare(storage::INSERT)?;
    let mut close_session = db.prepare(
        "UPDATE sessions SET status=?,ended_at=last_seen WHERE session_id=?",
    )?;
    let mut insert_game = db.prepare(
        "INSERT INTO games VALUES(?,?) ON CONFLICT(game_id) DO NOTHING",
    )?;
    let mut insert_session = db.prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?,?,?)")?;
    let mut update_session = db.prepare(
        "UPDATE sessions SET last_seen=?,battery_start=COALESCE(battery_start,?),battery_end=COALESCE(?,battery_end),last_sample_id=? WHERE session_id=?",
    )?;
    let mut insert_interval = db.prepare(
        "INSERT INTO intervals(previous_id,sample_id,start,end,seconds,system_start_w,system_end_w) VALUES(?,?,?,?,?,?,?)",
    )?;
    let mut insert_session_interval =
        db.prepare("INSERT INTO session_intervals VALUES(?,?,?,?,?)")?;

    for frame in frames {
        let sample_values = storage::values_with(db, &frame.sample, Some(&mut cache))?;
        insert_sample.execute(rusqlite::params_from_iter(sample_values))?;
        let sample_id = db.last_insert_rowid();

        for (sid, status) in &frame.closed_sessions {
            close_session.execute(params![status, sid])?;
        }

        for op in &frame.session_ops {
            match op {
                SessionOp::Create {
                    session_id,
                    game_id,
                    name,
                    timestamp,
                    partial_start,
                    battery_percent,
                } => {
                    insert_game.execute(params![game_id, name])?;
                    insert_session.execute(params![
                        session_id,
                        game_id,
                        timestamp,
                        timestamp,
                        Option::<f64>::None,
                        "active",
                        partial_start,
                        battery_percent,
                        battery_percent,
                        sample_id,
                        sample_id
                    ])?;
                    if *partial_start {
                        storage::set_reasons(db, session_id, &["observed_mid_run".into()])?;
                    }
                }
                SessionOp::Update {
                    session_id,
                    timestamp,
                    battery_percent,
                    ..
                } => {
                    update_session.execute(params![
                        timestamp,
                        battery_percent,
                        battery_percent,
                        sample_id,
                        session_id
                    ])?;
                }
            }
        }

        if let Some(interval) = &frame.interval {
            insert_interval.execute(params![
                prev_id,
                sample_id,
                interval.start,
                interval.end,
                interval.seconds,
                interval.system_start_w,
                interval.system_end_w
            ])?;
            let interval_id = db.last_insert_rowid();
            for si in &interval.sessions {
                insert_session_interval.execute(params![
                    interval_id,
                    si.session_id,
                    si.system_wh,
                    si.cpu_wh,
                    si.gpu_wh
                ])?;
                if !si.reasons.is_empty() {
                    storage::merge_reasons(db, &si.session_id, &si.reasons)?;
                }
            }
        }

        prev_id = Some(sample_id);
    }
    Ok(prev_id)
}

impl Recorder {
    pub fn new(directory: &Path, interval: f64, max_bytes: u64) -> Result<Self> {
        if !interval.is_finite() || interval <= 0.0 {
            return error("sample_interval must be positive");
        }
        Ok(Self {
            storage: Storage::new(directory, max_bytes)?,
            interval,
            epoch: util::uuid()?,
            revision: 0,
            prune_revision: 0,
            status: "stopped".into(),
            error: None,
            segment: 0,
            previous: None,
            previous_id: None,
            active: BTreeMap::new(),
            next_seq: 0,
            names: BTreeMap::new(),
            batch_window: 0.0,
            pending: Vec::new(),
            last_compact_ts: None,
            latest: None,
            charging: ChargeHistory::new(interval),
        })
    }
    pub fn start(&mut self) -> Result<()> {
        if self.storage.db.is_some() {
            return error("recorder already started");
        }
        let result: Result<()> = (|| {
            self.storage.open()?;
            #[cfg(all(test, feature = "fixture"))]
            crate::parity_tests::checkpoint("recorder_start")?;
            self.storage.write(|db| {
                db.execute(
                    "UPDATE sessions SET status='interrupted',ended_at=last_seen WHERE status='active'",
                    [],
                )?;
                Ok(())
            })?;
            let db = self.storage.connection()?;
            self.segment =
                db.query_row("SELECT COALESCE(MAX(segment),0)+1 FROM samples", [], |r| {
                    r.get(0)
                })?;
            self.names = db
                .prepare("SELECT game_id,name FROM games")?
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?;
            self.latest = query(db, "SELECT * FROM samples ORDER BY id DESC LIMIT 1", &[])?
                .first()
                .map(|row| SampleReader::new(db)?.decode(row))
                .transpose()?;
            self.charging.restore(db)?;
            self.last_compact_ts = self
                .latest
                .as_ref()
                .and_then(|v| num(&v["timestamp"]));
            self.previous = None;
            self.previous_id = None;
            self.active.clear();
            self.next_seq = 0;
            self.pending.clear();
            self.status = "recording".into();
            self.error = None;
            self.epoch = util::uuid()?;
            self.revision = 0;
            self.prune_revision = 0;
            Ok(())
        })();
        if let Err(e) = &result {
            self.storage.close();
            self.pending.clear();
            self.status = "error".into();
            self.error = Some(e.to_string());
        }
        result
    }
    fn retention_changed(&mut self) -> Result<()> {
        self.prune_revision = self.prune_revision.wrapping_add(1);
        let db = self.storage.connection()?;
        self.names = db
            .prepare("SELECT game_id,name FROM games")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        self.charging.restore(db)?;
        if !self.active.is_empty() {
            let rows = History {
                db,
                status: &self.status,
                interval: self.interval,
            }
            .sessions(None, None, None, None, true)?;
            let by_session: BTreeMap<String, Value> = rows
                .into_iter()
                .map(|row| (text(&row["session_id"]).to_string(), row))
                .collect();
            self.active.retain(|_, a| by_session.contains_key(&a.session));
            for a in self.active.values_mut() {
                if let Some(row) = by_session.get(&a.session) {
                    a.started_at = num(&row["started_at"]).unwrap_or(a.started_at);
                    a.last_seen = num(&row["last_seen"]).unwrap_or(a.last_seen);
                    a.partial_start = row["partial_start"].as_bool().unwrap_or(a.partial_start);
                    a.battery_start = num(&row["battery_start"]);
                    a.battery_end = num(&row["battery_end"]);
                    a.reasons = array(&row["reasons"])
                        .iter()
                        .filter_map(|v| v.as_str().map(String::from))
                        .collect();
                    a.system_wh = num(&row["system_wh"]);
                    a.system_seconds = num(&row["system_seconds"]).unwrap_or(0.0);
                    a.cpu_wh = num(&row["cpu_wh"]);
                    a.cpu_seconds = num(&row["cpu_seconds"]).unwrap_or(0.0);
                    a.gpu_wh = num(&row["gpu_wh"]);
                    a.gpu_seconds = num(&row["gpu_seconds"]).unwrap_or(0.0);
                }
            }
        }
        Ok(())
    }
    pub fn fail(&mut self, message: &str) {
        if !self
            .error
            .as_ref()
            .is_some_and(|e| e.starts_with("storage-full"))
        {
            self.error = Some(message.into());
        }
        self.status = "error".into();
        if let Some(db) = &self.storage.db {
            if let Err(e) = db.execute(
                "UPDATE sessions SET status='interrupted',ended_at=last_seen WHERE status='active'",
                [],
            ) {
                self.error = Some(format!(
                    "{}; interruption will be persisted on restart: {e}",
                    self.error.as_deref().unwrap_or(message)
                ));
            }
        }
        self.active.clear();
        self.pending.clear();
        self.revision += 1;
    }
    fn storage_error(&mut self, e: &Error) {
        self.fail(if e.0.starts_with("storage-full:") {
            "storage-full: write cannot fit within the storage limit"
        } else {
            &e.0
        });
    }
    pub fn observe_games(&mut self, games: &Value) -> Result<()> {
        self.storage.connection()?;
        let games = games
            .as_array()
            .ok_or_else(|| Error("games must be a bounded list".into()))?;
        let mut names = BTreeMap::new();
        for game in games {
            if !game.is_object() {
                return error("game observations must be objects");
            }
            let id = match game["game_id"].as_str() {
                Some(id) if !id.is_empty() && id.chars().count() <= 128 => id,
                _ => return error("invalid game_id"),
            };
            let name = match game["name"].as_str() {
                Some(name) if !name.is_empty() && name.chars().count() <= 512 => name,
                _ => return error("invalid game name"),
            };
            if self.names.get(id).map(String::as_str) != Some(name) {
                names.insert(id.to_string(), name.to_string());
            }
        }
        if names.is_empty() {
            return Ok(());
        }
        if self.status != "recording" {
            return error(
                self.error
                    .clone()
                    .unwrap_or_else(|| "recording stopped".into()),
            );
        }
        if !self.pending.is_empty() {
            self.flush()?;
        }
        let result = self.storage.write(|db| {
            for (id, name) in &names {
                db.execute(
                    "INSERT INTO games VALUES(?,?) ON CONFLICT(game_id) DO UPDATE SET name=excluded.name",
                    params![id, name],
                )?;
            }
            Ok(())
        });
        match result {
            Ok((_, trimmed)) => {
                if trimmed {
                    self.retention_changed()?;
                }
                self.names.extend(names);
                self.revision += 1;
                Ok(())
            }
            Err(e) => {
                if !is_transient_lock(&e) {
                    self.storage_error(&e);
                }
                Err(e)
            }
        }
    }
    fn normalize_games(&self, games: &[Value]) -> Result<BTreeMap<String, Game>> {
        let mut result: BTreeMap<String, Game> = BTreeMap::new();
        for game in games {
            let id = match game["game_id"].as_str() {
                Some(id) if !id.is_empty() && id.chars().count() <= 128 => id,
                _ => return error("invalid tracked game_id"),
            };
            let identities = array(&game["processes"])
                .iter()
                .map(|p| {
                    Ok((
                        p["pid"]
                            .as_i64()
                            .ok_or_else(|| Error("invalid process PID".into()))?,
                        p["start_ticks"]
                            .as_i64()
                            .ok_or_else(|| Error("invalid process identity".into()))?,
                    ))
                })
                .collect::<Result<BTreeSet<_>>>()?;
            if identities.is_empty() {
                continue;
            }
            let fallback = game["name"]
                .as_str()
                .filter(|n| !n.is_empty())
                .unwrap_or(id);
            let name = self
                .names
                .get(id)
                .map(String::as_str)
                .unwrap_or(fallback)
                .chars()
                .take(512)
                .collect();
            result
                .entry(id.into())
                .and_modify(|g| g.identities.extend(identities.iter()))
                .or_insert(Game { name, identities });
        }
        Ok(result)
    }
    pub fn ingest(&mut self, wire: &Value, games: &[Value], estimates: &Value) -> Result<()> {
        self.storage.connection()?;
        if self.status != "recording" {
            return error(
                self.error
                    .clone()
                    .unwrap_or_else(|| "recording stopped".into()),
            );
        }
        let mut sample = normalize_sample(wire)?;
        let games = self.normalize_games(games)?;
        if self.previous.as_ref().is_some_and(|p| {
            p.clock.timestamp == sample.clock.timestamp
                && p.clock.monotonic == sample.clock.monotonic
                && p.clock.boottime == sample.clock.boottime
        }) {
            return Ok(());
        }
        let reason = match &self.previous {
            Some(previous) => discontinuity(previous.clock, sample.clock, self.interval),
            None => Some("recording_start"),
        };
        let segment = self.segment + i64::from(reason.is_some() && self.previous.is_some());
        sample.segment = segment;
        sample.break_reason = reason.map(str::to_string);
        let power_state_changed = self.previous.as_ref().is_some_and(|p| {
            p.supply != sample.supply || p.battery_state != sample.battery_state
        });
        let mut next_seq = self.next_seq;
        let (frame, new_active, sessions_changed) = build_frame(
            &sample,
            &games,
            estimates,
            self.previous.as_ref(),
            &self.active,
            reason,
            &mut next_seq,
        )?;

        if self.batch_window <= 0.0 {
            if !self.pending.is_empty() {
                self.flush()?;
            }
            self.storage.set_time_hint(sample.clock.timestamp);
            let prev_id = self.previous_id;
            let frames = [frame];
            let result = self.storage.write(|db| write_frames(db, &frames, prev_id));
            return match result {
                Ok((new_prev_id, trimmed)) => {
                    self.previous = Some(sample.clone());
                    self.previous_id = new_prev_id;
                    self.active = new_active;
                    self.next_seq = next_seq;
                    self.segment = segment;
                    self.latest = Some(sample_wire(&sample)?);
                    self.revision += 1;
                    if trimmed {
                        self.retention_changed()?;
                    } else {
                        self.charging.observe(&serde_json::to_value(sample)?)?;
                        self.names
                            .extend(games.into_iter().map(|(id, g)| (id, g.name)));
                    }
                    self.maybe_periodic_compact();
                    Ok(())
                }
                Err(e) => {
                    if !is_transient_lock(&e) {
                        self.storage_error(&e);
                    }
                    Err(e)
                }
            };
        }

        let sample_value = serde_json::to_value(&sample)?;
        let latest_wire = sample_wire(&sample)?;
        self.charging.observe(&sample_value)?;
        self.previous = Some(sample);
        self.active = new_active;
        self.next_seq = next_seq;
        self.segment = segment;
        self.latest = Some(latest_wire);
        self.names
            .extend(games.into_iter().map(|(id, g)| (id, g.name)));
        self.revision += 1;
        self.pending.push(frame);

        let span = self.pending.last().unwrap().sample.clock.monotonic
            - self.pending[0].sample.clock.monotonic;
        let should_flush = span >= self.batch_window
            || self.pending.len() >= MAX_PENDING_FRAMES
            || reason.is_some()
            || power_state_changed
            || sessions_changed;
        if should_flush {
            if let Err(e) = self.flush() {
                // In batched mode the frame is already queued in self.pending and reflected in
                // self.previous/self.active; deferring flush on a transient WAL reader lock must
                // return Ok(()) so Engine advances its attribution predecessor in lockstep.
                if !is_transient_lock(&e) {
                    return Err(e);
                }
            }
        }
        Ok(())
    }
    pub fn snapshot(&self) -> Result<Value> {
        let sessions = if self.storage.db.is_some() && self.status == "recording" {
            let mut items: Vec<&Active> = self.active.values().collect();
            items.sort_by_key(|a| a.created_seq);
            items
                .into_iter()
                .map(|a| {
                    let name = self
                        .names
                        .get(&a.game_id)
                        .map(String::as_str)
                        .unwrap_or(&a.game_id);
                    let process_wh = a.cpu_wh.zip(a.gpu_wh).map(|(c, g)| c + g);
                    json!({
                        "session_id": a.session,
                        "game_id": a.game_id,
                        "name": name,
                        "started_at": a.started_at,
                        "last_seen": a.last_seen,
                        "ended_at": Value::Null,
                        "status": "active",
                        "partial_start": a.partial_start,
                        "battery_start": a.battery_start,
                        "battery_end": a.battery_end,
                        "reasons": a.reasons,
                        "model": MODEL,
                        "system_wh": a.system_wh,
                        "system_seconds": a.system_seconds,
                        "cpu_wh": a.cpu_wh,
                        "cpu_seconds": a.cpu_seconds,
                        "gpu_wh": a.gpu_wh,
                        "gpu_seconds": a.gpu_seconds,
                        "process_wh": process_wh,
                    })
                })
                .collect::<Vec<_>>()
        } else {
            Vec::new()
        };
        Ok(
            json!({"epoch":self.epoch,"revision":self.revision,"status":self.status,"error":self.error,"sample":self.latest,"sessions":sessions,"model":MODEL,"storage_bytes":self.storage.size(),"storage_limit_bytes":self.storage.max_bytes}),
        )
    }
    pub fn close(&mut self) -> Result<()> {
        if self.storage.db.is_some() {
            let _ = self.flush();
        }
        let result = if self.storage.db.is_some() {
            self.storage
                .write(|db| {
                    db.execute(
                        "UPDATE sessions SET status='interrupted',ended_at=last_seen WHERE status='active'",
                        [],
                    )?;
                    Ok(())
                })
                .map(|_| ())
        } else {
            Ok(())
        };
        if let Err(e) = &result {
            self.storage_error(e);
        }
        self.storage.close();
        self.active.clear();
        self.pending.clear();
        self.previous = None;
        self.previous_id = None;
        if self.status != "error" {
            self.status = "stopped".into();
        }
        self.revision += 1;
        result
    }
    pub fn set_batch_window(&mut self, seconds: f64) {
        self.batch_window = if seconds.is_finite() && seconds > 0.0 {
            seconds
        } else {
            0.0
        };
    }
    pub fn has_pending(&self) -> bool {
        !self.pending.is_empty()
    }
    pub fn flush(&mut self) -> Result<()> {
        if self.pending.is_empty() {
            return Ok(());
        }
        self.storage.connection()?;
        if let Some(last) = self.pending.last() {
            self.storage.set_time_hint(last.sample.clock.timestamp);
        }
        let prev_id = self.previous_id;
        let frames = &self.pending;
        let result = self.storage.write(|db| write_frames(db, frames, prev_id));
        match result {
            Ok((new_prev_id, trimmed)) => {
                self.previous_id = new_prev_id;
                self.pending.clear();
                if trimmed {
                    self.retention_changed()?;
                }
                self.maybe_periodic_compact();
                Ok(())
            }
            Err(e) => {
                if !is_transient_lock(&e) {
                    self.storage_error(&e);
                }
                Err(e)
            }
        }
    }
    pub fn known_game_ids(&self) -> Vec<String> {
        let mut ids: BTreeSet<String> = self.names.keys().cloned().collect();
        ids.extend(self.active.keys().cloned());
        for frame in &self.pending {
            for op in &frame.session_ops {
                match op {
                    SessionOp::Create { game_id, .. } | SessionOp::Update { game_id, .. } => {
                        ids.insert(game_id.clone());
                    }
                }
            }
        }
        ids.into_iter().collect()
    }
    pub fn active_game_detail(&self, now: f64) -> Option<(String, f64, f64, f64)> {
        let best = self.active.values().max_by(|a, b| {
            a.last_seen
                .total_cmp(&b.last_seen)
                .then_with(|| a.created_seq.cmp(&b.created_seq))
        })?;
        let name = self
            .names
            .get(&best.game_id)
            .cloned()
            .unwrap_or_else(|| best.game_id.clone());
        Some((name, best.started_at, now.max(best.last_seen), best.last_seen))
    }
    pub fn active_game_summary(&self, now: f64) -> Option<(String, f64, f64)> {
        self.active_game_detail(now)
            .map(|(name, started_at, effective_end, _)| (name, started_at, effective_end))
    }
    pub fn active_session_ids(&self) -> BTreeSet<String> {
        self.active.values().map(|a| a.session.clone()).collect()
    }
    pub fn has_pending_closed_sessions(&self) -> bool {
        self.pending.iter().any(|f| !f.closed_sessions.is_empty())
    }
    pub fn game_name(&self, game_id: &str) -> Option<&str> {
        self.names.get(game_id).map(String::as_str)
    }
    pub fn active_today_seconds(&self, day_start: f64, now: f64) -> f64 {
        let mut total_secs = 0.0f64;
        for a in self.active.values() {
            let clamped_start = a.started_at.max(day_start);
            let clamped_end = now.max(a.last_seen);
            if clamped_end > clamped_start {
                total_secs += clamped_end - clamped_start;
            }
        }
        total_secs
    }
    fn maybe_periodic_compact(&mut self) {
        let Some(now_ts) = self.previous.as_ref().map(|s| s.clock.timestamp) else {
            return;
        };
        if self
            .last_compact_ts
            .is_some_and(|last| now_ts - last < 3600.0)
        {
            return;
        }
        self.last_compact_ts = Some(now_ts);
        if self.storage.compact_periodic().unwrap_or(0) > 0 {
            let _ = self.retention_changed();
        }
    }
    pub fn reset(&mut self) -> Result<()> {
        self.pending.clear();
        self.storage.reset()?;
        self.storage.db.take();
        self.start()
    }
}
pub fn normalize_sample(wire: &Value) -> Result<Sample> {
    let clock = storage::sample_clock(wire)?;
    let valid = |name: &str| num(&wire[name]).filter(|v| *v >= 0.0);
    let supply = match text(&wire["supply"]) {
        "battery" => Supply::Battery,
        "external" => Supply::External,
        _ => Supply::Unknown,
    };
    let state = wire
        .get("battery_state")
        .map(python_string)
        .unwrap_or_else(|| "unknown".into());
    let errors = match wire.get("errors") {
        None => BTreeMap::new(),
        Some(Value::Object(errors)) => errors
            .iter()
            .map(|(k, v)| (k.clone(), python_string(v)))
            .collect(),
        _ => return error("sample errors must be an object"),
    };
    let system = if supply == Supply::Battery && state.to_lowercase() == "discharging" {
        valid("system_w")
    } else {
        None
    };
    Ok(Sample {
        clock,
        segment: 0,
        battery_percent: valid("battery_percent").filter(|v| *v <= 100.0),
        battery_w: valid("battery_w"),
        system_w: system,
        apu_w: valid("apu_w"),
        cpu_w: valid("cpu_w"),
        soc_w: valid("soc_w"),
        gpu_w: valid("gpu_w"),
        temperatures: std::array::from_fn(|index| {
            wire["temperatures_mc"][index]
                .as_i64()
                .filter(|v| (-1000..=150000).contains(v))
        }),
        supply,
        battery_state: state,
        errors,
        break_reason: None,
        details: BTreeMap::new(),
    })
}
fn sample_wire(sample: &Sample) -> Result<Value> {
    let mut value = serde_json::to_value(sample)?;
    for key in ["monotonic", "boottime"] {
        value.as_object_mut().unwrap().remove(key);
    }
    Ok(value)
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::history::public_session;
    use std::fs;
    use std::path::PathBuf;

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir().join(format!("pt-rec-{tag}-{}", util::uuid().unwrap()));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn mk_sample(offset: f64) -> Value {
        json!({
            "timestamp": 1000.0 + offset,
            "monotonic": 10.0 + offset,
            "boottime": 10.0 + offset,
            "battery_percent": 80.0 - offset * 0.05,
            "battery_w": 12.0,
            "system_w": 12.0,
            "apu_w": 8.0,
            "cpu_w": 4.0,
            "soc_w": 1.0,
            "gpu_w": 3.0,
            "supply": "battery",
            "battery_state": "Discharging",
            "errors": {}
        })
    }

    fn mk_game(id: &str, name: &str, pid: i64) -> Value {
        json!({
            "game_id": id,
            "name": name,
            "processes": [{"pid": pid, "start_ticks": 100}]
        })
    }

    fn db_active_sessions(r: &Recorder) -> Vec<Value> {
        History {
            db: r.storage.connection().unwrap(),
            status: &r.status,
            interval: r.interval,
        }
        .sessions(None, None, None, None, true)
        .unwrap()
        .into_iter()
        .map(public_session)
        .collect()
    }

    fn assert_sessions_match(mem: &[Value], db: &[Value]) {
        assert_eq!(mem.len(), db.len(), "session count mismatch");
        for (m, d) in mem.iter().zip(db.iter()) {
            let mo = m.as_object().unwrap();
            let do_ = d.as_object().unwrap();
            let mkeys: BTreeSet<_> = mo.keys().collect();
            let dkeys: BTreeSet<_> = do_.keys().collect();
            assert_eq!(mkeys, dkeys, "session key set mismatch");
            for key in mkeys {
                let mv = &mo[key];
                let dv = &do_[key];
                if let (Some(mf), Some(df)) = (num(mv), num(dv)) {
                    assert!(
                        (mf - df).abs() < 1e-9,
                        "field {key} mismatch: mem={mf}, db={df}"
                    );
                } else {
                    assert_eq!(mv, dv, "field {key} mismatch: mem={mv}, db={dv}");
                }
            }
        }
    }

    #[test]
    fn normalization_rejects_boolean_and_keeps_null_measurements() {
        let sample = normalize_sample(&json!({"timestamp":100,"monotonic":10,"boottime":10,"battery_percent":101,"battery_w":-2,"cpu_w":true,"system_w":12,"supply":"external","battery_state":"Discharging","errors":{"sensor":false}})).unwrap();
        assert!(sample.battery_percent.is_none());
        assert!(sample.battery_w.is_none());
        assert!(sample.cpu_w.is_none());
        assert!(sample.system_w.is_none());
        assert_eq!(sample.errors["sensor"], "False");
        assert!(normalize_sample(&json!({"timestamp":true,"monotonic":10,"boottime":10})).is_err());
    }

    #[test]
    fn b6_snapshot_matches_history_sessions_multi_game_and_missing_domains() {
        let dir = TempDir::new("b6-multi");
        let mut r = Recorder::new(&dir.0, 1.0, 2 * 1024 * 1024).unwrap();
        r.start().unwrap();

        assert!(r.active_game_summary(1000.0).is_none());

        // Start game "z-game" first on recording_start (observed_mid_run, missing battery_percent)
        let mut s0 = mk_sample(0.0);
        s0["battery_percent"] = Value::Null;
        r.ingest(&s0, &[mk_game("z-game", "Zelda", 101)], &json!({}))
            .unwrap();
        assert_sessions_match(
            r.snapshot().unwrap()["sessions"].as_array().unwrap(),
            &db_active_sessions(&r),
        );

        // Next tick: only CPU available for z-game, GPU missing -> process_wh stays null
        let e1 = json!({"z-game": {"cpu_wh": 0.002, "gpu_wh": null, "reasons": ["custom_r"]}});
        r.ingest(&mk_sample(1.0), &[mk_game("z-game", "Zelda", 101)], &e1)
            .unwrap();
        let snap1 = r.snapshot().unwrap();
        let sess1 = snap1["sessions"].as_array().unwrap();
        assert_eq!(sess1.len(), 1);
        assert!(sess1[0]["process_wh"].is_null());
        assert!((num(&sess1[0]["cpu_wh"]).unwrap() - 0.002).abs() < 1e-9);
        assert!(sess1[0]["gpu_wh"].is_null());
        assert_eq!(num(&sess1[0]["gpu_seconds"]).unwrap(), 0.0);
        assert_sessions_match(sess1, &db_active_sessions(&r));

        // Second game "a-game" starts (alphabetically before "z-game" but created_seq is higher)
        let e2 = json!({"z-game": {"cpu_wh": 0.001, "gpu_wh": 0.003, "reasons": []}});
        let both = [mk_game("a-game", "Alpha", 202), mk_game("z-game", "Zelda", 101)];
        r.ingest(&mk_sample(2.0), &both, &e2).unwrap();

        // Tick 3: both running -> shared_system_unallocated, a-game has missing cpu & gpu
        let e3 = json!({
            "z-game": {"cpu_wh": 0.001, "gpu_wh": 0.002, "reasons": []},
            "a-game": {"cpu_wh": null, "gpu_wh": null, "reasons": []}
        });
        r.ingest(&mk_sample(3.0), &both, &e3).unwrap();

        // Rename active game via observe_games
        r.observe_games(&json!([{"game_id": "a-game", "name": "Alpha Deluxe"}]))
            .unwrap();

        let snap3 = r.snapshot().unwrap();
        let sess3 = snap3["sessions"].as_array().unwrap();
        assert_eq!(sess3.len(), 2);
        // Must preserve creation order: z-game first, then a-game
        assert_eq!(sess3[0]["game_id"], "z-game");
        assert_eq!(sess3[1]["game_id"], "a-game");
        assert_eq!(sess3[1]["name"], "Alpha Deluxe");
        assert!((num(&sess3[0]["process_wh"]).unwrap() - 0.009).abs() < 1e-9);
        assert_sessions_match(sess3, &db_active_sessions(&r));

        // active_game_summary picks max last_seen (tied -> higher created_seq, i.e., a-game)
        let (name, started_at, end) = r.active_game_summary(1010.0).unwrap();
        assert_eq!(name, "Alpha Deluxe");
        assert!((started_at - 1002.0).abs() < 1e-9);
        assert!((end - 1010.0).abs() < 1e-9);

        r.close().unwrap();
    }

    #[test]
    fn b6_retention_recalibrates_active_accumulator_after_prune() {
        let dir = TempDir::new("b6-prune");
        // Small quota so prune() triggers while a game session is active
        let mut r = Recorder::new(&dir.0, 1.0, 192 * 1024).unwrap();
        r.start().unwrap();

        let g = [mk_game("10", "TrimGame", 303)];
        let est = json!({"10": {"cpu_wh": 0.001, "gpu_wh": 0.002, "reasons": []}});
        let mut trimmed_seen = false;
        for i in 0..800 {
            let mut s = mk_sample(i as f64);
            // Add varying error strings to grow DB until prune triggers
            s["errors"] = json!({"note": format!("entry-{i:04}-padding-to-grow-db-faster")});
            r.ingest(&s, &g, &est).unwrap();
            let sess = r.snapshot().unwrap()["sessions"].as_array().unwrap().clone();
            if sess[0]["reasons"]
                .as_array()
                .unwrap()
                .contains(&json!("history_trimmed"))
            {
                trimmed_seen = true;
                assert_sessions_match(&sess, &db_active_sessions(&r));
                break;
            }
        }
        assert!(trimmed_seen, "expected retention prune to trigger within 800 samples");
        r.close().unwrap();
    }

    #[test]
    fn b1_batching_buffers_15_frames_updates_live_snapshot_and_flushes_on_window_or_60_frames() {
        let dir = TempDir::new("b1-window");
        let mut r = Recorder::new(&dir.0, 1.0, 4 * 1024 * 1024).unwrap();
        r.start().unwrap();
        r.set_batch_window(30.0);

        let g = [mk_game("10", "Hades", 404)];
        let est = json!({"10": {"cpu_wh": 0.001, "gpu_wh": 0.002, "reasons": []}});

        // Frame 0: recording_start + game start -> immediate flush
        r.ingest(&mk_sample(0.0), &g, &json!({})).unwrap();
        assert!(!r.has_pending());
        let db_count = |r: &Recorder| -> i64 {
            r.storage
                .connection()
                .unwrap()
                .query_row("SELECT COUNT(*) FROM samples", [], |row| row.get(0))
                .unwrap()
        };
        assert_eq!(db_count(&r), 1);

        // Frames 1..=15: buffered in memory, snapshot stays live, DB unchanged
        for i in 1..=15 {
            r.ingest(&mk_sample(i as f64), &g, &est).unwrap();
        }
        assert!(r.has_pending());
        assert_eq!(db_count(&r), 1);
        let snap15 = r.snapshot().unwrap();
        assert!((num(&snap15["sample"]["timestamp"]).unwrap() - 1015.0).abs() < 1e-9);
        let s15 = &snap15["sessions"][0];
        assert!((num(&s15["cpu_wh"]).unwrap() - 0.015).abs() < 1e-9);
        assert!((num(&s15["gpu_wh"]).unwrap() - 0.030).abs() < 1e-9);
        assert!((num(&s15["process_wh"]).unwrap() - 0.045).abs() < 1e-9);
        assert!((num(&s15["system_seconds"]).unwrap() - 15.0).abs() < 1e-9);

        // Continue until t=31 (oldest pending is t=1, span = 30.0 >= 30.0) -> auto-flush
        for i in 16..=30 {
            r.ingest(&mk_sample(i as f64), &g, &est).unwrap();
            assert!(r.has_pending());
        }
        r.ingest(&mk_sample(31.0), &g, &est).unwrap();
        assert!(!r.has_pending());
        assert_eq!(db_count(&r), 32);
        assert_sessions_match(
            r.snapshot().unwrap()["sessions"].as_array().unwrap(),
            &db_active_sessions(&r),
        );

        // Verify 60-frame cap flushes even when monotonic span < 30s
        for k in 1..=59 {
            let t = 31.0 + (k as f64) * 0.25;
            r.ingest(&mk_sample(t), &g, &est).unwrap();
            assert!(r.has_pending());
        }
        r.ingest(&mk_sample(31.0 + 60.0 * 0.25), &g, &est).unwrap();
        assert!(!r.has_pending());
        assert_eq!(db_count(&r), 92);
        assert_sessions_match(
            r.snapshot().unwrap()["sessions"].as_array().unwrap(),
            &db_active_sessions(&r),
        );

        r.close().unwrap();
    }

    #[test]
    fn b1_batching_flushes_on_power_state_discontinuity_and_session_boundaries() {
        let dir = TempDir::new("b1-boundaries");
        let mut r = Recorder::new(&dir.0, 1.0, 4 * 1024 * 1024).unwrap();
        r.start().unwrap();
        r.set_batch_window(30.0);

        let g = [mk_game("10", "Celeste", 505)];
        let est = json!({"10": {"cpu_wh": 0.001, "gpu_wh": 0.001, "reasons": []}});

        // Frame 0 flushes on recording_start
        r.ingest(&mk_sample(0.0), &[], &json!({})).unwrap();
        assert!(!r.has_pending());

        // Frame 1 buffered
        r.ingest(&mk_sample(1.0), &[], &json!({})).unwrap();
        assert!(r.has_pending());

        // Frame 2: power supply changes to external -> flushes immediately
        let mut s2 = mk_sample(2.0);
        s2["supply"] = json!("external");
        s2["battery_state"] = json!("Charging");
        r.ingest(&s2, &[], &json!({})).unwrap();
        assert!(!r.has_pending());

        // Frame 3 buffered
        let mut s3 = mk_sample(3.0);
        s3["supply"] = json!("external");
        s3["battery_state"] = json!("Charging");
        r.ingest(&s3, &[], &json!({})).unwrap();
        assert!(r.has_pending());

        // Frame 4: game starts -> flushes immediately
        let mut s4 = mk_sample(4.0);
        s4["supply"] = json!("external");
        s4["battery_state"] = json!("Charging");
        r.ingest(&s4, &g, &json!({})).unwrap();
        assert!(!r.has_pending());

        // Frame 5 buffered while game continues
        let mut s5 = mk_sample(5.0);
        s5["supply"] = json!("external");
        s5["battery_state"] = json!("Charging");
        r.ingest(&s5, &g, &est).unwrap();
        assert!(r.has_pending());
        assert!(r.known_game_ids().contains(&"10".to_string()));

        // Frame 6: game stops -> flushes immediately
        let mut s6 = mk_sample(6.0);
        s6["supply"] = json!("external");
        s6["battery_state"] = json!("Charging");
        r.ingest(&s6, &[], &json!({})).unwrap();
        assert!(!r.has_pending());

        // Frame 7 buffered, then Frame 20 (gap > 5s discontinuity) -> flushes immediately
        let mut s7 = mk_sample(7.0);
        s7["supply"] = json!("external");
        s7["battery_state"] = json!("Charging");
        r.ingest(&s7, &[], &json!({})).unwrap();
        assert!(r.has_pending());

        let mut s20 = mk_sample(20.0);
        s20["supply"] = json!("external");
        s20["battery_state"] = json!("Charging");
        r.ingest(&s20, &[], &json!({})).unwrap();
        assert!(!r.has_pending());

        r.close().unwrap();
    }

    #[test]
    fn b1_wal_busy_lock_preserves_pending_and_retries_cleanly() {
        let dir = TempDir::new("b1-busy");
        let mut r = Recorder::new(&dir.0, 1.0, 4 * 1024 * 1024).unwrap();
        r.start().unwrap();
        r.set_batch_window(30.0);

        let g = [mk_game("10", "Hollow", 606)];
        let est = json!({"10": {"cpu_wh": 0.001, "gpu_wh": 0.002, "reasons": []}});

        r.ingest(&mk_sample(0.0), &g, &json!({})).unwrap();
        assert!(!r.has_pending());

        // Buffer 3 frames
        for i in 1..=3 {
            r.ingest(&mk_sample(i as f64), &g, &est).unwrap();
        }
        assert!(r.has_pending());

        // Hold competing write lock with zero busy_timeout
        crate::util::set_busy_timeout(
            &r.storage.connection().unwrap(),
            std::time::Duration::ZERO,
        )
        .unwrap();
        let blocker = Connection::open(&r.storage.path).unwrap();
        blocker.execute_batch("BEGIN IMMEDIATE;").unwrap();

        // Explicit flush fails with busy/locked, preserves pending and recording status
        let err = r.flush().unwrap_err();
        assert!(is_transient_lock(&err));
        assert_eq!(r.status, "recording");
        assert!(r.has_pending());

        // observe_games also preserves pending & recording status under busy lock
        let err2 = r
            .observe_games(&json!([{"game_id": "10", "name": "Hollow Knight"}]))
            .unwrap_err();
        assert!(is_transient_lock(&err2));
        assert_eq!(r.status, "recording");
        assert!(r.has_pending());

        // Release lock and retry
        blocker.execute_batch("ROLLBACK;").unwrap();
        r.observe_games(&json!([{"game_id": "10", "name": "Hollow Knight"}]))
            .unwrap();
        assert!(!r.has_pending());
        assert_eq!(r.status, "recording");

        let count: i64 = r
            .storage
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM samples", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 4);
        assert_sessions_match(
            r.snapshot().unwrap()["sessions"].as_array().unwrap(),
            &db_active_sessions(&r),
        );
        assert_eq!(r.snapshot().unwrap()["sessions"][0]["name"], "Hollow Knight");

        r.close().unwrap();
    }

    #[test]
    fn b1_close_flushes_pending_before_marking_interrupted() {
        let dir = TempDir::new("b1-close");
        let mut r = Recorder::new(&dir.0, 1.0, 4 * 1024 * 1024).unwrap();
        r.start().unwrap();
        r.set_batch_window(30.0);

        let g = [mk_game("10", "Balatro", 707)];
        let est = json!({"10": {"cpu_wh": 0.001, "gpu_wh": 0.002, "reasons": []}});

        r.ingest(&mk_sample(0.0), &g, &json!({})).unwrap();
        for i in 1..=5 {
            r.ingest(&mk_sample(i as f64), &g, &est).unwrap();
        }
        assert!(r.has_pending());
        r.close().unwrap();
        assert!(!r.has_pending());

        // Reopen and verify all 6 samples and interrupted session persisted
        let db = Connection::open(&r.storage.path).unwrap();
        let count: i64 = db
            .query_row("SELECT COUNT(*) FROM samples", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 6);
        let (status, last_seen, ended_at): (String, f64, f64) = db
            .query_row(
                "SELECT status, last_seen, ended_at FROM sessions LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(status, "interrupted");
        assert!((last_seen - 1005.0).abs() < 1e-9);
        assert!((ended_at - 1005.0).abs() < 1e-9);
    }
}
