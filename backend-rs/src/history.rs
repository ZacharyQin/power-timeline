use crate::{
    attribution::MODEL,
    model::{TEMPERATURE_FIELDS, discontinuity},
    storage::{NUMERIC, SampleReader, sample_clock},
    util::{Error, Result, error, num, query, text, visit_rows},
};
use rusqlite::{Connection, types::Value as Sql};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

pub fn validate_points(value: &Value) -> Result<usize> {
    match value.as_u64() {
        Some(n) if (2..=10000).contains(&n) => Ok(n as usize),
        _ => error("max_points must be an integer between 2 and 10000"),
    }
}
pub fn range(start: &Value, end: &Value) -> Result<(Option<f64>, Option<f64>)> {
    if (!start.is_null() && num(start).is_none()) || (!end.is_null() && num(end).is_none()) {
        return error("time bounds must be finite numbers");
    }
    let (a, b) = (num(start), num(end));
    if a.zip(b).is_some_and(|(a, b)| a > b) {
        return error("start must not exceed end");
    }
    Ok((a, b))
}
pub fn clip(row: &Value, start: Option<f64>, end: Option<f64>) -> Option<(f64, f64, Option<f64>)> {
    let (left, right) = (num(&row["start"])?, num(&row["end"])?);
    let (a, b) = (
        start.unwrap_or(left).max(left),
        end.unwrap_or(right).min(right),
    );
    if b <= a || right <= left {
        return None;
    }
    let (a, b) = ((a - left) / (right - left), (b - left) / (right - left));
    let seconds = num(&row["seconds"])? * (b - a);
    let energy = num(&row["system_start_w"])
        .zip(num(&row["system_end_w"]))
        .map(|(p, q)| ((p + (q - p) * a) + (p + (q - p) * b)) * 0.5 * seconds / 3600.0);
    Some((b - a, seconds, energy))
}
struct PlotRow {
    id: i64,
    timestamp: f64,
    segment: i64,
    values: [Option<f64>; 7],
    reason: Option<i64>,
}
impl PlotRow {
    fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            timestamp: row.get(1)?,
            segment: row.get(2)?,
            values: [
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
                row.get(6)?,
                row.get(7)?,
                row.get(8)?,
                row.get(9)?,
            ],
            reason: row.get(10)?,
        })
    }
}
struct BucketRows<'a, I> {
    rows: I,
    strings: &'a BTreeMap<i64, String>,
    start: f64,
    seconds: i64,
    segment: i64,
    last_bucket: Option<i64>,
    last_source: Option<i64>,
    held: Option<PlotRow>,
}
impl<'a, I: Iterator<Item = Result<PlotRow>>> BucketRows<'a, I> {
    fn new(rows: I, strings: &'a BTreeMap<i64, String>, start: f64, seconds: i64) -> Self {
        Self {
            rows,
            strings,
            start,
            seconds,
            segment: 0,
            last_bucket: None,
            last_source: None,
            held: None,
        }
    }
}
impl<I: Iterator<Item = Result<PlotRow>>> Iterator for BucketRows<'_, I> {
    type Item = Result<(PlotRow, i64)>;
    fn next(&mut self) -> Option<Self::Item> {
        loop {
            let row = match self.rows.next() {
                Some(Ok(row)) => row,
                Some(Err(e)) => return Some(Err(e)),
                None => return self.held.take().map(|row| Ok((row, self.segment))),
            };
            let bucket = ((row.timestamp - self.start) / self.seconds as f64).floor() as i64;
            let gap = self.last_bucket.is_some_and(|b| bucket > b + 1);
            let reason = match row.reason {
                Some(id) => match self.strings.get(&id) {
                    Some(value) => !value.is_empty(),
                    None => return Some(error("invalid sample string reference")),
                },
                None => false,
            };
            let broken = reason
                || row.values[0].is_none()
                || self.last_source.is_some_and(|s| s != row.segment);
            let flushed =
                if self.held.is_some() && (Some(bucket) != self.last_bucket || gap || broken) {
                    let held = self.held.take().map(|row| Ok((row, self.segment)));
                    if gap || broken {
                        self.segment += 1;
                    }
                    held
                } else {
                    None
                };
            self.last_source = Some(row.segment);
            self.last_bucket = Some(bucket);
            if row.values[0].is_some() && !reason {
                self.held = Some(row);
            }
            if flushed.is_some() {
                return flushed;
            }
        }
    }
}
fn require(
    required: &mut BTreeSet<usize>,
    overflow: &mut bool,
    indices: impl IntoIterator<Item = usize>,
    max: usize,
) {
    if !*overflow {
        required.extend(indices);
        if required.len() > max {
            required.clear();
            *overflow = true;
        }
    }
}
fn extrema(
    map: &mut BTreeMap<&'static str, [(f64, usize); 2]>,
    field: &'static str,
    value: f64,
    index: usize,
) {
    let limits = map.entry(field).or_insert([(value, index); 2]);
    if value < limits[0].0 {
        limits[0] = (value, index);
    }
    if value > limits[1].0 {
        limits[1] = (value, index);
    }
}
fn limited_points(
    db: &Connection,
    reader: &SampleReader,
    rows: impl Iterator<Item = Result<(PlotRow, i64)>>,
    max: usize,
) -> Result<Vec<Value>> {
    let mut ids = Vec::new();
    let mut segments = Vec::new();
    let mut guards = Vec::new();
    let mut required = BTreeSet::from([0]);
    let mut local: BTreeMap<&'static str, [(f64, usize); 2]> = BTreeMap::new();
    let mut global = BTreeMap::new();
    let mut overflow = false;
    let mut previous_segment = None;
    let mut previous_mask = None;
    let mut guard = 0i64;
    for (index, result) in rows.enumerate() {
        let (row, segment) = result?;
        let changed = index > 0 && previous_segment != Some(segment);
        if changed {
            for limits in local.values() {
                require(
                    &mut required,
                    &mut overflow,
                    limits.iter().map(|(_, i)| *i),
                    max,
                );
            }
            local.clear();
        }
        let mut mask = 0u8;
        for (bit, field) in NUMERIC.into_iter().enumerate() {
            let Some(value) = row.values[bit] else {
                mask |= 1 << bit;
                continue;
            };
            extrema(&mut global, field, value, index);
            if !overflow {
                extrema(&mut local, field, value, index);
            }
        }
        let boundary =
            index > 0 && (changed || previous_mask != Some(mask) || row.reason.is_some());
        if boundary {
            guard += 1;
            require(&mut required, &mut overflow, [index - 1, index], max);
        }
        ids.push(row.id);
        segments.push(segment);
        guards.push(guard);
        previous_segment = Some(segment);
        previous_mask = Some(mask);
    }
    let count = ids.len();
    if count == 0 {
        return Ok(Vec::new());
    }
    for limits in local.values() {
        require(
            &mut required,
            &mut overflow,
            limits.iter().map(|(_, i)| *i),
            max,
        );
    }
    require(&mut required, &mut overflow, [count - 1], max);
    if overflow {
        required = BTreeSet::from([0, count - 1]);
        for key in NUMERIC {
            if let Some(limits) = global.get(key) {
                for (_, index) in limits {
                    if required.len() < max {
                        required.insert(*index);
                    }
                }
            }
        }
    }
    let remaining = max.min(count) - required.len();
    let candidates = count - required.len();
    let excluded: Vec<_> = required.iter().copied().collect();
    let mut chosen = required;
    let mut offset = 0;
    for slot in 0..remaining {
        let rank = ((slot as f64 + 0.5) * candidates as f64 / remaining as f64) as usize;
        let mut index = rank + offset;
        while offset < excluded.len() && excluded[offset] <= index {
            offset += 1;
            index = rank + offset;
        }
        chosen.insert(index);
    }
    let mut result = Vec::with_capacity(chosen.len());
    for index in chosen {
        let row = db.query_row(
            "SELECT * FROM samples WHERE id=?",
            [ids[index]],
            crate::util::row_json,
        )?;
        let mut point = reader.decode(&row)?;
        point["segment"] = json!(if overflow {
            guards[index]
        } else {
            segments[index]
        });
        result.push(point);
    }
    Ok(result)
}

#[derive(Clone, Copy, PartialEq, serde::Serialize)]
struct TemperaturePoint {
    timestamp: f64,
    celsius: f64,
    segment: usize,
}

pub struct History<'a> {
    pub db: &'a Connection,
    pub status: &'a str,
    pub interval: f64,
}
impl History<'_> {
    pub fn temperatures(&self, start: f64, end: f64, max: usize) -> Result<Value> {
        let count = max / 2;
        let mut extrema: [_; TEMPERATURE_FIELDS.len()] = std::array::from_fn(|_| vec![None; count]);
        let mut complete: [_; TEMPERATURE_FIELDS.len()] = std::array::from_fn(|_| Some(Vec::new()));
        let mut segments = [0; TEMPERATURE_FIELDS.len()];
        let mut previous_source = None;
        let columns = TEMPERATURE_FIELDS.map(|(_, column)| column).join(",");
        let mut statement = self.db.prepare(&format!(
            "SELECT timestamp,segment,break_reason_id,{columns} FROM samples WHERE timestamp>=? AND timestamp<=? ORDER BY timestamp,id"
        ))?;
        let mut rows = statement.query([start, end])?;
        while let Some(row) = rows.next()? {
            let timestamp: f64 = row.get(0)?;
            let source: i64 = row.get(1)?;
            let broken = previous_source != Some(source) || row.get::<_, Option<i64>>(2)?.is_some();
            previous_source = Some(source);
            let slot =
                (((timestamp - start) / (end - start) * count as f64) as usize).min(count - 1);
            for (index, slots) in extrema.iter_mut().enumerate() {
                let value: Option<i64> = row.get(index + 3)?;
                if broken || value.is_none() {
                    segments[index] += 1;
                }
                if let Some(value) = value {
                    let point = TemperaturePoint {
                        timestamp,
                        celsius: value as f64 / 1000.0,
                        segment: segments[index],
                    };
                    if let Some(points) = &mut complete[index] {
                        if points.len() < max {
                            points.push(point);
                        } else {
                            complete[index] = None;
                        }
                    }
                    let (low, high) = slots[slot].get_or_insert((point, point));
                    if point.celsius < low.celsius {
                        *low = point;
                    }
                    if point.celsius >= high.celsius {
                        *high = point;
                    }
                }
            }
        }
        let mut result = serde_json::Map::new();
        for (((key, _), slots), complete) in
            TEMPERATURE_FIELDS.into_iter().zip(extrema).zip(complete)
        {
            let points = complete.unwrap_or_else(|| {
                let mut points = Vec::new();
                for (low, high) in slots.into_iter().flatten() {
                    if (low.timestamp, low.segment) <= (high.timestamp, high.segment) {
                        points.push(low);
                        if low != high {
                            points.push(high);
                        }
                    } else {
                        points.extend([high, low]);
                    }
                }
                points
            });
            result.insert(key.into(), json!(points));
        }
        Ok(Value::Object(result))
    }

    pub fn timeline(
        &self,
        start: &Value,
        end: &Value,
        max_points: &Value,
        bucket: &Value,
    ) -> Result<Value> {
        let (start, end) = range(start, end)?;
        let (Some(start), Some(end)) = (start, end) else {
            return error("timeline requires start and end");
        };
        let max = validate_points(max_points)?;
        let bucket = if bucket.is_null() {
            None
        } else {
            match bucket.as_i64() {
                Some(b) if b >= 60 => Some(b),
                _ => return error("bucket_seconds must be an integer of at least 60"),
            }
        };
        let reader = SampleReader::new(self.db)?;
        let mut statement = self.db.prepare(&format!(
            "SELECT id,timestamp,segment,{},break_reason_id FROM samples WHERE timestamp>=? AND timestamp<=? ORDER BY timestamp,id", NUMERIC.join(",")
        ))?;
        let rows = statement
            .query_map([start, end], PlotRow::read)?
            .map(|row| row.map_err(Error::from));
        let points = match bucket {
            Some(seconds) => limited_points(
                self.db,
                &reader,
                BucketRows::new(rows, &reader.strings, start, seconds),
                max,
            )?,
            None => limited_points(
                self.db,
                &reader,
                rows.map(|row| {
                    row.map(|row| {
                        let segment = row.segment;
                        (row, segment)
                    })
                }),
                max,
            )?,
        };
        let mut events = Vec::new();
        for row in query(
            self.db,
            "SELECT c.*,p.id AS previous_id,p.timestamp AS previous_timestamp,p.monotonic AS previous_monotonic,p.boottime AS previous_boottime FROM samples c LEFT JOIN samples p ON p.id=(SELECT MAX(id) FROM samples WHERE id<c.id) WHERE ((c.timestamp>=? AND c.timestamp<=?) OR c.id=(SELECT id FROM samples WHERE timestamp>? ORDER BY timestamp,id LIMIT 1)) AND (c.break_reason_id IS NOT NULL OR c.supply_id IS NOT p.supply_id) ORDER BY c.id",
            &[Sql::Real(start), Sql::Real(end), Sql::Real(end)],
        )? {
            let point = reader.decode(&row)?;
            let previous = match row["previous_id"].as_i64() {
                Some(id) => Some(reader.decode(&self.db.query_row(
                    "SELECT * FROM samples WHERE id=?",
                    [id],
                    crate::util::row_json,
                )?)?),
                None => None,
            };
            let timestamp = num(&point["timestamp"]).unwrap();
            if let Some(mut label) = point["break_reason"].as_str() {
                let before = previous
                    .as_ref()
                    .and_then(|p| num(&p["timestamp"]))
                    .unwrap_or(timestamp);
                let (left, right) = (before.min(timestamp), before.max(timestamp));
                if left <= end && right >= start {
                    if previous.is_some() && ["clock_discontinuity", "suspend"].contains(&label) {
                        let old = json!({"timestamp":row["previous_timestamp"],"monotonic":row["previous_monotonic"],"boottime":row["previous_boottime"]});
                        label = if discontinuity(
                            sample_clock(&old)?,
                            sample_clock(&row)?,
                            self.interval,
                        ) == Some("suspend")
                        {
                            "suspend"
                        } else {
                            "clock_discontinuity"
                        };
                    }
                    let mut event =
                        json!({"kind":"gap","timestamp":left,"end":right,"label":label});
                    if label == "suspend" {
                        if let Some(previous) = &previous {
                            event["before"] = previous.clone();
                            event["after"] = point.clone();
                        }
                    }
                    events.push(event);
                }
            }
            if start <= timestamp
                && timestamp <= end
                && previous
                    .as_ref()
                    .is_some_and(|p| p["supply"] != point["supply"])
            {
                events.push(json!({"kind":"supply","timestamp":timestamp,"end":null,"label":point["supply"]}));
            }
        }
        for row in query(
            self.db,
            "SELECT s.*,g.name FROM sessions s JOIN games g USING(game_id) WHERE s.last_seen>=? AND s.started_at<=?",
            &[Sql::Real(start), Sql::Real(end)],
        )? {
            let ended = if self.status == "error" && row["status"] == "active" {
                &row["last_seen"]
            } else {
                &row["ended_at"]
            };
            events.push(json!({"kind":"game","timestamp":row["started_at"],"end":ended,"label":row["name"],"session_id":row["session_id"],"game_id":row["game_id"],"last_seen":row["last_seen"]}));
        }
        let mut energy = None;
        let mut seconds = 0.0;
        let lower: f64 = self
            .db
            .query_row(
                "SELECT MAX(start) FROM intervals WHERE start<=?",
                [start],
                |r| r.get::<_, Option<f64>>(0),
            )?
            .unwrap_or(start);
        visit_rows(
            self.db,
            "SELECT start,end,seconds,system_start_w,system_end_w FROM intervals WHERE start>=? AND start<? AND end>? AND system_start_w IS NOT NULL",
            &[Sql::Real(lower), Sql::Real(end), Sql::Real(start)],
            |row| {
                if let Some((_, s, Some(e))) = clip(&row, Some(start), Some(end)) {
                    energy = Some(energy.unwrap_or(0.0) + e);
                    seconds += s;
                }
                Ok(())
            },
        )?;
        events.sort_by(|a, b| {
            num(&a["timestamp"])
                .unwrap()
                .total_cmp(&num(&b["timestamp"]).unwrap())
        });
        Ok(
            json!({"start":start,"end":end,"points":points,"events":events,"coverage_seconds":seconds,"system_wh":energy}),
        )
    }
    pub fn sessions(
        &self,
        game_id: Option<&str>,
        start: Option<f64>,
        end: Option<f64>,
        session_id: Option<&str>,
        active: bool,
    ) -> Result<Vec<Value>> {
        let mut predicates = Vec::new();
        let mut args = Vec::new();
        for (predicate, value) in [
            ("s.game_id=?", game_id.map(|s| Sql::Text(s.into()))),
            ("s.session_id=?", session_id.map(|s| Sql::Text(s.into()))),
            ("s.last_seen>=?", start.map(Sql::Real)),
            ("s.started_at<=?", end.map(Sql::Real)),
        ] {
            if let Some(value) = value {
                predicates.push(predicate);
                args.push(value);
            }
        }
        if active {
            predicates.push("s.status='active'");
        }
        let where_clause = if predicates.is_empty() {
            String::new()
        } else {
            format!(" WHERE {}", predicates.join(" AND "))
        };
        let rows = query(
            self.db,
            &format!("SELECT s.*,g.name FROM sessions s JOIN games g USING(game_id){where_clause}"),
            &args,
        )?;
        let mut results = BTreeMap::new();
        let mut order = Vec::new();
        for mut row in rows {
            let id = text(&row["session_id"]).to_string();
            if self.status == "error" && row["status"] == "active" {
                row["status"] = json!("interrupted");
                row["ended_at"] = row["last_seen"].clone();
            }
            row["partial_start"] = json!(row["partial_start"].as_i64().unwrap_or(0) != 0);
            row["reasons"] = json!(crate::storage::session_reasons(self.db, &id)?);
            row["model"] = json!(MODEL);
            for domain in ["system", "cpu", "gpu"] {
                row[format!("{domain}_wh")] = Value::Null;
                row[format!("{domain}_seconds")] = json!(0.0);
            }
            row["process_wh"] = Value::Null;
            row["_joint_seconds"] = json!(0.0);
            order.push(id.clone());
            results.insert(id, row);
        }
        if results.is_empty() {
            return Ok(Vec::new());
        }
        if start.is_none() && end.is_none() {
            let mut columns = Vec::new();
            for domain in ["system", "cpu", "gpu"] {
                columns.push(format!("SUM(si.{domain}_wh) AS {domain}_wh"));
                columns.push(format!("SUM(CASE WHEN si.{domain}_wh IS NOT NULL THEN i.seconds ELSE 0 END) AS {domain}_seconds"));
            }
            columns.push("SUM(CASE WHEN si.cpu_wh IS NOT NULL AND si.gpu_wh IS NOT NULL THEN i.seconds ELSE 0 END) AS joint_seconds".into());
            let join_sessions = if where_clause.is_empty() {
                ""
            } else {
                " JOIN sessions s ON s.session_id=si.session_id"
            };
            for row in query(
                self.db,
                &format!(
                    "SELECT si.session_id,{} FROM session_intervals si JOIN intervals i ON i.id=si.interval_id{join_sessions}{where_clause} GROUP BY si.session_id",
                    columns.join(",")
                ),
                &args,
            )? {
                let result = results.get_mut(text(&row["session_id"])).unwrap();
                for domain in ["system", "cpu", "gpu"] {
                    for suffix in ["wh", "seconds"] {
                        let key = format!("{domain}_{suffix}");
                        result[&key] = row[&key].clone();
                    }
                }
                result["_joint_seconds"] = row["joint_seconds"].clone();
            }
        } else {
            if let Some(start) = start {
                predicates.push("i.end>?");
                args.push(Sql::Real(start));
            }
            if let Some(end) = end {
                predicates.push("i.start<?");
                args.push(Sql::Real(end));
            }
            let predicates = if predicates.is_empty() {
                String::new()
            } else {
                format!(" WHERE {}", predicates.join(" AND "))
            };
            visit_rows(
                self.db,
                &format!(
                    "SELECT i.*,si.session_id,si.system_wh AS allocated_system_wh,si.cpu_wh,si.gpu_wh FROM session_intervals si JOIN intervals i ON i.id=si.interval_id JOIN sessions s ON s.session_id=si.session_id{predicates}"
                ),
                &args,
                |row| {
                    let Some((fraction, seconds, system)) = clip(&row, start, end) else {
                        return Ok(());
                    };
                    let result = results.get_mut(text(&row["session_id"])).unwrap();
                    let values = [
                        (
                            "system",
                            if row["allocated_system_wh"].is_null() {
                                None
                            } else {
                                system
                            },
                        ),
                        ("cpu", num(&row["cpu_wh"]).map(|e| e * fraction)),
                        ("gpu", num(&row["gpu_wh"]).map(|e| e * fraction)),
                    ];
                    for (domain, value) in values {
                        if let Some(value) = value {
                            let energy = format!("{domain}_wh");
                            let time = format!("{domain}_seconds");
                            result[&energy] = json!(num(&result[&energy]).unwrap_or(0.0) + value);
                            result[&time] = json!(num(&result[&time]).unwrap_or(0.0) + seconds);
                        }
                    }
                    if values[1].1.is_some() && values[2].1.is_some() {
                        result["_joint_seconds"] =
                            json!(num(&result["_joint_seconds"]).unwrap_or(0.0) + seconds);
                    }
                    Ok(())
                },
            )?;
        }
        for result in results.values_mut() {
            if let Some((cpu, gpu)) = num(&result["cpu_wh"]).zip(num(&result["gpu_wh"])) {
                result["process_wh"] = json!(cpu + gpu);
            }
        }
        Ok(order
            .into_iter()
            .map(|id| results.remove(&id).unwrap())
            .collect())
    }
    pub fn game_history(
        &self,
        game_id: &Value,
        start: &Value,
        end: &Value,
        metric: &Value,
        sort: &Value,
        offset: &Value,
        limit: &Value,
    ) -> Result<Value> {
        let (start, end) = range(start, end)?;
        let (gid, metric, sort, offset, limit) =
            parse_game_history_args(game_id, metric, sort, offset, limit)?;
        let sessions = self.sessions(gid, start, end, None, false)?;
        Ok(format_game_history(sessions, gid, metric, sort, offset, limit))
    }
    pub fn session_detail(&self, id: &Value, max: &Value) -> Result<Value> {
        validate_points(max)?;
        let id = match id.as_str() {
            Some(id) if !id.is_empty() => id,
            _ => return error("invalid session_id"),
        };
        let mut rows = self.sessions(None, None, None, Some(id), false)?;
        if rows.is_empty() {
            return error("session not found");
        }
        let session = rows.remove(0);
        let timeline = self.timeline(
            &session["started_at"],
            &session["last_seen"],
            max,
            &Value::Null,
        )?;
        Ok(json!({"session":public_session(session),"timeline":timeline}))
    }
}
pub fn parse_game_history_args<'a>(
    game_id: &'a Value,
    metric: &'a Value,
    sort: &'a Value,
    offset: &Value,
    limit: &Value,
) -> Result<(Option<&'a str>, &'a str, &'a str, usize, usize)> {
    let game_id = if game_id.is_null() {
        None
    } else {
        match game_id.as_str() {
            Some(id) if !id.is_empty() && id.chars().count() <= 128 => Some(id),
            _ => return error("invalid game_id"),
        }
    };
    let (metric, sort) = (text(metric), text(sort));
    if !["system", "process", "cpu", "gpu"].contains(&metric)
        || !["recent", "energy", "power"].contains(&sort)
    {
        return error("invalid metric or sort");
    }
    let offset = offset
        .as_u64()
        .ok_or_else(|| Error("offset must be a nonnegative integer".into()))? as usize;
    let limit = match limit.as_u64() {
        Some(n) if (1..=200).contains(&n) => n as usize,
        _ => return error("limit must be between 1 and 200"),
    };
    Ok((game_id, metric, sort, offset, limit))
}

pub fn format_game_history(
    sessions: Vec<Value>,
    game_id: Option<&str>,
    metric: &str,
    sort: &str,
    offset: usize,
    limit: usize,
) -> Value {
    if let Some(target) = game_id {
        let filtered: Vec<Value> = sessions
            .into_iter()
            .filter(|s| text(&s["game_id"]) == target)
            .collect();
        let total = filtered.len();
        let sessions = sort_rows(filtered, metric, sort)
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(public_session)
            .collect::<Vec<_>>();
        return json!({"games":[],"sessions":sessions,"total":total});
    }
    let mut grouped = BTreeMap::new();
    for session in sessions {
        let id = text(&session["game_id"]).to_string();
        let result = grouped.entry(id.clone()).or_insert_with(|| {
            json!({"game_id":id,"name":session["name"],"session_count":0,"last_seen":session["last_seen"],"system_wh":null,"system_seconds":0.0,"cpu_wh":null,"cpu_seconds":0.0,"gpu_wh":null,"gpu_seconds":0.0,"process_wh":null,"_joint_seconds":0.0,"model":MODEL})
        });
        result["session_count"] = json!(result["session_count"].as_u64().unwrap() + 1);
        result["last_seen"] = json!(
            num(&result["last_seen"])
                .unwrap()
                .max(num(&session["last_seen"]).unwrap())
        );
        for domain in ["system", "cpu", "gpu"] {
            let energy = format!("{domain}_wh");
            let seconds = format!("{domain}_seconds");
            if let Some(value) = num(&session[&energy]) {
                result[&energy] = json!(num(&result[&energy]).unwrap_or(0.0) + value);
            }
            result[&seconds] =
                json!(num(&result[&seconds]).unwrap() + num(&session[&seconds]).unwrap());
        }
        result["_joint_seconds"] = json!(
            num(&result["_joint_seconds"]).unwrap() + num(&session["_joint_seconds"]).unwrap()
        );
    }
    for result in grouped.values_mut() {
        if let Some((cpu, gpu)) = num(&result["cpu_wh"]).zip(num(&result["gpu_wh"])) {
            result["process_wh"] = json!(cpu + gpu);
        }
    }
    let total = grouped.len();
    let games = sort_rows(grouped.into_values().collect(), metric, sort)
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|mut row| {
            for key in ["cpu_seconds", "gpu_seconds", "_joint_seconds"] {
                row.as_object_mut().unwrap().remove(key);
            }
            row
        })
        .collect::<Vec<_>>();
    json!({"games":games,"sessions":[],"total":total})
}

pub fn public_session(mut row: Value) -> Value {
    row.as_object_mut()
        .unwrap()
        .retain(|k, _| !k.starts_with('_') && k != "first_sample_id" && k != "last_sample_id");
    row
}
fn sort_rows(mut rows: Vec<Value>, metric: &str, sort: &str) -> Vec<Value> {
    let key = format!("{metric}_wh");
    for row in &mut rows {
        let mut value = num(&row[&key]);
        let seconds = num(&row[if metric == "process" {
            "_joint_seconds".into()
        } else {
            format!("{metric}_seconds")
        }])
        .unwrap_or(0.0);
        if metric == "process"
            && (num(&row["cpu_seconds"]) != Some(seconds)
                || num(&row["gpu_seconds"]) != Some(seconds))
        {
            value = None;
        }
        row["average_w"] = json!(
            value
                .filter(|_| seconds != 0.0)
                .map(|e| e * 3600.0 / seconds)
        );
    }
    rows.sort_by(|a, b| {
        let recent = num(&b["last_seen"])
            .unwrap()
            .total_cmp(&num(&a["last_seen"]).unwrap());
        let id = |v: &Value| text(v.get("session_id").unwrap_or(&v["game_id"])).to_string();
        if sort == "recent" {
            return recent.then_with(|| id(a).cmp(&id(b)));
        }
        let field = if sort == "power" { "average_w" } else { &key };
        let (av, bv) = (num(&a[field]), num(&b[field]));
        av.is_none()
            .cmp(&bv.is_none())
            .then_with(|| bv.unwrap_or(0.0).total_cmp(&av.unwrap_or(0.0)))
            .then(recent)
            .then_with(|| id(a).cmp(&id(b)))
    });
    rows
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clipped_trapezoid_uses_boundary_powers() {
        let row = json!({"start":1000,"end":1002,"seconds":2,"system_start_w":0,"system_end_w":24});
        let (fraction, seconds, energy) = clip(&row, Some(1000.5), Some(1001.5)).unwrap();
        assert_eq!((fraction, seconds), (0.5, 1.0));
        assert!((energy.unwrap() - 12.0 / 3600.0).abs() < 1e-12);
        assert!(clip(&row, Some(1002.0), None).is_none());
    }
    #[test]
    fn validation_does_not_treat_boolean_as_integer() {
        for value in [json!(true), json!(1), json!(10001), json!(2.0), Value::Null] {
            assert!(validate_points(&value).is_err());
        }
        assert_eq!(validate_points(&json!(2)).unwrap(), 2);
        assert!(range(&json!(2), &json!(1)).is_err());
    }
}
