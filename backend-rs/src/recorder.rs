use crate::{
    attribution::MODEL,
    charging::ChargeHistory,
    history::{History, public_session},
    model::{Sample, Supply, discontinuity},
    storage::{self, SampleReader, Storage},
    util::{self, Error, Result, array, error, num, python_string, query, text},
};
use rusqlite::params;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

#[derive(Clone)]
struct Game {
    name: String,
    identities: BTreeSet<(i64, i64)>,
}
#[derive(Clone)]
struct Active {
    session: String,
    identities: BTreeSet<(i64, i64)>,
}
pub struct Recorder {
    pub storage: Storage,
    pub interval: f64,
    pub epoch: String,
    pub revision: u64,
    pub status: String,
    pub error: Option<String>,
    segment: i64,
    previous: Option<Sample>,
    previous_id: Option<i64>,
    active: BTreeMap<String, Active>,
    names: BTreeMap<String, String>,
    pub latest: Option<Value>,
    pub charging: ChargeHistory,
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
            status: "stopped".into(),
            error: None,
            segment: 0,
            previous: None,
            previous_id: None,
            active: BTreeMap::new(),
            names: BTreeMap::new(),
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
            self.storage.write(|db|{db.execute("UPDATE sessions SET status='interrupted',ended_at=last_seen WHERE status='active'",[])?;Ok(())})?;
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
            self.previous = None;
            self.previous_id = None;
            self.active.clear();
            self.status = "recording".into();
            self.error = None;
            self.epoch = util::uuid()?;
            self.revision = 0;
            Ok(())
        })();
        if let Err(e) = &result {
            self.storage.close();
            self.status = "error".into();
            self.error = Some(e.to_string());
        }
        result
    }
    fn retention_changed(&mut self) -> Result<()> {
        let db = self.storage.connection()?;
        self.names = db
            .prepare("SELECT game_id,name FROM games")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        self.charging.restore(db)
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
        let result=self.storage.write(|db|{ for (id,name) in &names { db.execute("INSERT INTO games VALUES(?,?) ON CONFLICT(game_id) DO UPDATE SET name=excluded.name",params![id,name])?; } Ok(()) });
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
                if !e.0.to_lowercase().contains("locked") && !e.0.to_lowercase().contains("busy") {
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
        let old_active = &self.active;
        let previous = &self.previous;
        let previous_id = self.previous_id;
        let result=self.storage.write(|db| {
            let sample_values=storage::values(db,&sample)?;
            db.execute(storage::INSERT,rusqlite::params_from_iter(sample_values))?; let sample_id=db.last_insert_rowid();
            let mut active=BTreeMap::new();
            for (id,old) in old_active {
                let surviving=games.get(id).is_some_and(|g|!old.identities.is_disjoint(&g.identities));
                if reason.is_some() || !surviving { db.execute("UPDATE sessions SET status=?,ended_at=last_seen WHERE session_id=?",params![if reason.is_some(){"interrupted"}else{"ended"},old.session])?; }
            }
            for (id,game) in &games {
                let old=old_active.get(id); let surviving=old.is_some_and(|a|reason.is_none() && !a.identities.is_disjoint(&game.identities));
                let session=if surviving {
                    let session=old.unwrap().session.clone();
                    db.execute("UPDATE sessions SET last_seen=?,battery_start=COALESCE(battery_start,?),battery_end=COALESCE(?,battery_end),last_sample_id=? WHERE session_id=?",params![sample.clock.timestamp,sample.battery_percent,sample.battery_percent,sample_id,session])?; session
                } else {
                    let session=util::uuid()?;
                    db.execute("INSERT INTO games VALUES(?,?) ON CONFLICT(game_id) DO NOTHING",params![id,game.name])?;
                    db.execute("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?,?,?)",params![session,id,sample.clock.timestamp,sample.clock.timestamp,Option::<f64>::None,"active",reason.is_some(),sample.battery_percent,sample.battery_percent,sample_id,sample_id])?;
                    if reason.is_some() { storage::set_reasons(db,&session,&["observed_mid_run".into()])?; } session
                };
                active.insert(id.clone(),Active { session,identities:game.identities.clone() });
            }
            if let Some(previous)=previous { if reason.is_none() {
                let seconds=sample.clock.monotonic-previous.clock.monotonic;
                let system=previous.system_w.zip(sample.system_w);
                db.execute("INSERT INTO intervals(previous_id,sample_id,start,end,seconds,system_start_w,system_end_w) VALUES(?,?,?,?,?,?,?)",params![previous_id,sample_id,previous.clock.timestamp,sample.clock.timestamp,seconds,system.map(|s|s.0),system.map(|s|s.1)])?;
                let interval_id=db.last_insert_rowid(); let sole=old_active.len()==1 && active.len()==1;
                for (id,game) in &active {
                    if !old_active.get(id).is_some_and(|a|a.session==game.session) { continue; }
                    let estimate=&estimates[id]; let mut reasons:BTreeSet<String>=array(&estimate["reasons"]).iter().map(python_string).collect();
                    let mut values=Vec::new();
                    for domain in ["cpu","gpu"] { let value=num(&estimate[format!("{domain}_wh")]).filter(|e|*e>=0.0); if value.is_none() { reasons.insert(format!("{domain}_estimate_unavailable")); } values.push(value); }
                    if !sole { reasons.insert("shared_system_unallocated".into()); }
                    if system.is_none() { reasons.insert("system_measurement_unavailable".into()); }
                    let system_wh=system.filter(|_|sole).map(|(a,b)|(a+b)*0.5*seconds/3600.0);
                    db.execute("INSERT INTO session_intervals VALUES(?,?,?,?,?)",params![interval_id,game.session,system_wh,values[0],values[1]])?;
                    if !reasons.is_empty() { storage::merge_reasons(db,&game.session,&reasons.into_iter().collect::<Vec<_>>())?; }
                }
            } }
            Ok((sample_id,active))
        });
        match result {
            Ok(((sample_id, active), trimmed)) => {
                self.previous = Some(sample.clone());
                self.previous_id = Some(sample_id);
                self.active = active;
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
                Ok(())
            }
            Err(e) => {
                if !e.0.to_lowercase().contains("locked") && !e.0.to_lowercase().contains("busy") {
                    self.storage_error(&e);
                }
                Err(e)
            }
        }
    }
    pub fn snapshot(&self) -> Result<Value> {
        let sessions = if self.storage.db.is_some() && self.status == "recording" {
            History {
                db: self.storage.connection()?,
                status: &self.status,
                interval: self.interval,
            }
            .sessions(None, None, None, None, true)?
            .into_iter()
            .map(public_session)
            .collect::<Vec<_>>()
        } else {
            Vec::new()
        };
        Ok(
            json!({"epoch":self.epoch,"revision":self.revision,"status":self.status,"error":self.error,"sample":self.latest,"sessions":sessions,"model":MODEL,"storage_bytes":self.storage.size(),"storage_limit_bytes":self.storage.max_bytes}),
        )
    }
    pub fn close(&mut self) -> Result<()> {
        let result = if self.storage.db.is_some() {
            self.storage.write(|db|{db.execute("UPDATE sessions SET status='interrupted',ended_at=last_seen WHERE status='active'",[])?;Ok(())}).map(|_|())
        } else {
            Ok(())
        };
        if let Err(e) = &result {
            self.storage_error(e);
        }
        self.storage.close();
        self.active.clear();
        self.previous = None;
        if self.status != "error" {
            self.status = "stopped".into();
        }
        self.revision += 1;
        result
    }
    pub fn set_batch_window(&mut self, _seconds: f64) {}
    pub fn has_pending(&self) -> bool {
        false
    }
    pub fn flush(&mut self) -> Result<()> {
        Ok(())
    }
    pub fn known_game_ids(&self) -> Vec<String> {
        let mut ids: BTreeSet<String> = self.names.keys().cloned().collect();
        ids.extend(self.active.keys().cloned());
        ids.into_iter().collect()
    }
    pub fn active_game_summary(&self, now: f64) -> Option<(String, f64, f64)> {
        let _ = now;
        None
    }
    pub fn reset(&mut self) -> Result<()> {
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
    #[test]
    fn normalization_rejects_boolean_and_keeps_null_measurements() {
        let sample=normalize_sample(&json!({"timestamp":100,"monotonic":10,"boottime":10,"battery_percent":101,"battery_w":-2,"cpu_w":true,"system_w":12,"supply":"external","battery_state":"Discharging","errors":{"sensor":false}})).unwrap();
        assert!(sample.battery_percent.is_none());
        assert!(sample.battery_w.is_none());
        assert!(sample.cpu_w.is_none());
        assert!(sample.system_w.is_none());
        assert_eq!(sample.errors["sensor"], "False");
        assert!(normalize_sample(&json!({"timestamp":true,"monotonic":10,"boottime":10})).is_err());
    }
}
