use crate::{
    attribution::MODEL,
    model::{TEMPERATURE_FIELDS, discontinuity},
    storage::{NUMERIC, SampleReader, sample_clock},
    util::{Error, Result, error, num, query, text, visit_rows},
};
use rusqlite::{Connection, OptionalExtension, types::Value as Sql};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};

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
fn clip_raw(
    left: f64,
    right: f64,
    raw_seconds: f64,
    p: Option<f64>,
    q: Option<f64>,
    start: Option<f64>,
    end: Option<f64>,
) -> Option<(f64, f64, Option<f64>)> {
    let (a, b) = (
        start.unwrap_or(left).max(left),
        end.unwrap_or(right).min(right),
    );
    if b <= a || right <= left {
        return None;
    }
    let (a, b) = ((a - left) / (right - left), (b - left) / (right - left));
    let seconds = raw_seconds * (b - a);
    let energy = p
        .zip(q)
        .map(|(p, q)| ((p + (q - p) * a) + (p + (q - p) * b)) * 0.5 * seconds / 3600.0);
    Some((b - a, seconds, energy))
}
pub fn clip(row: &Value, start: Option<f64>, end: Option<f64>) -> Option<(f64, f64, Option<f64>)> {
    clip_raw(
        num(&row["start"])?,
        num(&row["end"])?,
        num(&row["seconds"])?,
        num(&row["system_start_w"]),
        num(&row["system_end_w"]),
        start,
        end,
    )
}
#[derive(Clone, Debug)]
pub struct EventEntry {
    pub id: i64,
    pub timestamp: f64,
    pub prev_id: Option<i64>,
}
#[derive(Clone, Debug)]
pub struct HourlyInterval {
    pub min_start: f64,
    pub max_end: f64,
    pub seconds: f64,
    pub energy: f64,
}
#[derive(Clone, Default, Debug)]
pub struct TimelineIndex {
    pub path: PathBuf,
    pub epoch: String,
    pub min_sample_id: i64,
    pub max_sample_id: i64,
    pub sample_count: i64,
    last_sample_id: Option<i64>,
    last_timestamp: Option<f64>,
    last_segment: Option<i64>,
    last_supply_id: Option<i64>,
    pub events: Vec<EventEntry>,
    pub dirty_spans: Vec<(f64, f64)>,
    pub min_interval_id: i64,
    pub max_interval_id: i64,
    pub interval_count: i64,
    pub hourly_intervals: BTreeMap<i64, HourlyInterval>,
    fast_bucket_hits: std::sync::Arc<std::sync::atomic::AtomicU64>,
}
impl TimelineIndex {
    pub fn fast_bucket_hits(&self) -> u64 {
        self.fast_bucket_hits
            .load(std::sync::atomic::Ordering::Relaxed)
    }
    fn push_dirty(&mut self, lo: f64, hi: f64) {
        if let Some(last) = self.dirty_spans.last_mut() {
            if lo >= last.0 && lo <= last.1 + 5.0 {
                last.1 = last.1.max(hi);
                return;
            }
        }
        self.dirty_spans.push((lo, hi));
    }
    pub fn sync(&mut self, db: &Connection, path: &Path, epoch: &str) -> Result<()> {
        let (min_s, max_s, count_s, min_i, max_i, count_i): (i64, i64, i64, i64, i64, i64) = db.query_row(
            "SELECT (SELECT COALESCE(MIN(id),0) FROM samples), (SELECT COALESCE(MAX(id),0) FROM samples), (SELECT COUNT(*) FROM samples), (SELECT COALESCE(MIN(id),0) FROM intervals), (SELECT COALESCE(MAX(id),0) FROM intervals), (SELECT COUNT(*) FROM intervals)",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )?;
        let identity_changed = self.path != path || self.epoch != epoch;
        let mut reset_samples = identity_changed
            || min_s != self.min_sample_id
            || max_s < self.max_sample_id
            || count_s < self.sample_count
            || (max_s == self.max_sample_id && count_s != self.sample_count);
        if !reset_samples && max_s > self.max_sample_id && self.max_sample_id > 0 {
            let added_s: i64 = db.query_row(
                "SELECT COUNT(*) FROM samples WHERE id>?",
                [self.max_sample_id],
                |r| r.get(0),
            )?;
            if self.sample_count + added_s != count_s {
                reset_samples = true;
            }
        }
        if reset_samples {
            self.events.clear();
            self.dirty_spans.clear();
            self.last_sample_id = None;
            self.last_timestamp = None;
            self.last_segment = None;
            self.last_supply_id = None;
            self.min_sample_id = min_s;
            self.max_sample_id = 0;
            self.sample_count = 0;
        }
        if max_s > self.max_sample_id {
            let mut stmt = db.prepare(
                "SELECT id,timestamp,segment,supply_id,break_reason_id,battery_percent IS NULL FROM samples WHERE id>? ORDER BY id",
            )?;
            let mut rows = stmt.query([self.max_sample_id])?;
            while let Some(row) = rows.next()? {
                let id: i64 = row.get(0)?;
                let ts: f64 = row.get(1)?;
                let seg: i64 = row.get(2)?;
                let sup: i64 = row.get(3)?;
                let brk: Option<i64> = row.get(4)?;
                let bat_null: bool = row.get(5)?;
                if brk.is_some() || self.last_supply_id.is_none_or(|prev| prev != sup) {
                    self.events.push(EventEntry {
                        id,
                        timestamp: ts,
                        prev_id: self.last_sample_id,
                    });
                }
                if let Some(prev_ts) = self.last_timestamp.filter(|prev| ts < *prev) {
                    self.dirty_spans.push((ts, prev_ts));
                } else if brk.is_some()
                    || bat_null
                    || self.last_segment.is_some_and(|prev| prev != seg)
                {
                    self.push_dirty(ts, ts);
                }
                self.last_sample_id = Some(id);
                self.last_timestamp = Some(ts);
                self.last_segment = Some(seg);
                self.last_supply_id = Some(sup);
            }
            self.max_sample_id = max_s;
        }
        self.sample_count = count_s;

        let mut reset_intervals = identity_changed
            || min_i != self.min_interval_id
            || max_i < self.max_interval_id
            || count_i < self.interval_count
            || (max_i == self.max_interval_id && count_i != self.interval_count);
        if !reset_intervals && max_i > self.max_interval_id && self.max_interval_id > 0 {
            let added_i: i64 = db.query_row(
                "SELECT COUNT(*) FROM intervals WHERE id>?",
                [self.max_interval_id],
                |r| r.get(0),
            )?;
            if self.interval_count + added_i != count_i {
                reset_intervals = true;
            }
        }
        if reset_intervals {
            self.hourly_intervals.clear();
            self.min_interval_id = min_i;
            self.max_interval_id = 0;
            self.interval_count = 0;
            if max_i > 0 {
                let mut stmt = db.prepare(
                    "SELECT CASE WHEN start>=0 THEN CAST(start/3600.0 AS INTEGER) WHEN start=CAST(start/3600.0 AS INTEGER)*3600.0 THEN CAST(start/3600.0 AS INTEGER) ELSE CAST(start/3600.0 AS INTEGER)-1 END AS hr, MIN(start), MAX(end), SUM(seconds), SUM((system_start_w+system_end_w)*0.5*seconds/3600.0) FROM intervals WHERE end>start AND system_start_w IS NOT NULL AND system_end_w IS NOT NULL GROUP BY hr",
                )?;
                let mut rows = stmt.query([])?;
                while let Some(row) = rows.next()? {
                    let hr: i64 = row.get(0)?;
                    self.hourly_intervals.insert(
                        hr,
                        HourlyInterval {
                            min_start: row.get(1)?,
                            max_end: row.get(2)?,
                            seconds: row.get(3)?,
                            energy: row.get(4)?,
                        },
                    );
                }
                self.max_interval_id = max_i;
            }
        } else if max_i > self.max_interval_id {
            let mut stmt = db.prepare(
                "SELECT start,end,seconds,system_start_w,system_end_w FROM intervals WHERE id>? AND end>start AND system_start_w IS NOT NULL AND system_end_w IS NOT NULL",
            )?;
            let mut rows = stmt.query([self.max_interval_id])?;
            while let Some(row) = rows.next()? {
                let s: f64 = row.get(0)?;
                let e: f64 = row.get(1)?;
                let secs: f64 = row.get(2)?;
                let p: f64 = row.get(3)?;
                let q: f64 = row.get(4)?;
                let hr = (s / 3600.0).floor() as i64;
                let en = (p + q) * 0.5 * secs / 3600.0;
                self.hourly_intervals
                    .entry(hr)
                    .and_modify(|b| {
                        b.min_start = b.min_start.min(s);
                        b.max_end = b.max_end.max(e);
                        b.seconds += secs;
                        b.energy += en;
                    })
                    .or_insert(HourlyInterval {
                        min_start: s,
                        max_end: e,
                        seconds: secs,
                        energy: en,
                    });
            }
            self.max_interval_id = max_i;
        }
        self.interval_count = count_i;
        self.path = path.to_path_buf();
        self.epoch = epoch.to_string();
        Ok(())
    }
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
fn plot_row_prefer_candidate(prev: &PlotRow, next: &PlotRow) -> bool {
    let key = |r: &PlotRow| {
        (
            r.values[2].is_some(),
            r.values[2].unwrap_or(f64::NEG_INFINITY),
            r.values[3].is_some(),
            r.values[3].unwrap_or(f64::NEG_INFINITY),
        )
    };
    let (p_has_sys, p_sys, p_has_apu, p_apu) = key(prev);
    let (n_has_sys, n_sys, n_has_apu, n_apu) = key(next);
    (
        n_has_sys,
        n_sys.total_cmp(&p_sys),
        n_has_apu,
        n_apu.total_cmp(&p_apu),
    ) >= (
        p_has_sys,
        std::cmp::Ordering::Equal,
        p_has_apu,
        std::cmp::Ordering::Equal,
    )
}

struct BucketRows<'a, I> {
    rows: I,
    strings: &'a BTreeMap<i64, String>,
    seconds: i64,
    segment: i64,
    last_bucket: Option<i64>,
    last_source: Option<i64>,
    held: Option<PlotRow>,
}
impl<'a, I: Iterator<Item = Result<PlotRow>>> BucketRows<'a, I> {
    fn new(rows: I, strings: &'a BTreeMap<i64, String>, _start: f64, seconds: i64) -> Self {
        Self {
            rows,
            strings,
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
            let bucket = (row.timestamp / self.seconds as f64).floor() as i64;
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
                let replace = self
                    .held
                    .as_ref()
                    .is_none_or(|prev| plot_row_prefer_candidate(prev, &row));
                if replace {
                    self.held = Some(row);
                }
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

    fn emit_timeline_event(
        &self,
        reader: &SampleReader,
        row: &Value,
        previous_row: Option<&Value>,
        start: f64,
        end: f64,
        events: &mut Vec<Value>,
    ) -> Result<()> {
        let point = reader.decode(row)?;
        let previous = match previous_row {
            Some(prev) => Some(reader.decode(prev)?),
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
                if let Some(prev_raw) = previous_row {
                    if ["clock_discontinuity", "suspend"].contains(&label) {
                        label = if discontinuity(
                            sample_clock(prev_raw)?,
                            sample_clock(row)?,
                            self.interval,
                        ) == Some("suspend")
                        {
                            "suspend"
                        } else {
                            "clock_discontinuity"
                        };
                    }
                }
                let mut event = json!({"kind":"gap","timestamp":left,"end":right,"label":label});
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
            events.push(
                json!({"kind":"supply","timestamp":timestamp,"end":null,"label":point["supply"]}),
            );
        }
        Ok(())
    }

    fn bucketed_rows_indexed(
        &self,
        start: f64,
        end: f64,
        seconds: i64,
        index: &TimelineIndex,
    ) -> Result<Option<Vec<PlotRow>>> {
        let step = seconds as f64;
        let first_bucket = (start / step).floor() as i64;
        let last_bucket = (end / step).floor() as i64;
        let num_buckets = last_bucket - first_bucket + 1;
        if !(1..=2000).contains(&num_buckets) {
            return Ok(None);
        }
        let mut dirty = BTreeSet::new();
        for &(s0, s1) in &index.dirty_spans {
            if s1 >= start - 1e-6 && s0 <= end + 1e-6 {
                let b0 = (((s0.max(start) / step).floor() as i64) - first_bucket)
                    .clamp(0, num_buckets - 1);
                let b1 = (((s1.min(end) / step).floor() as i64) - first_bucket)
                    .clamp(0, num_buckets - 1);
                for b in b0.saturating_sub(1)..=(b1 + 1).min(num_buckets - 1) {
                    dirty.insert(b);
                }
            }
        }
        let cols = NUMERIC.join(",");
        let order_peak = "ORDER BY (system_w IS NOT NULL) DESC, system_w DESC, (apu_w IS NOT NULL) DESC, apu_w DESC, timestamp DESC, id DESC LIMIT 1";
        let mut clean_lt = self.db.prepare(&format!(
            "SELECT id,timestamp,segment,{cols},break_reason_id FROM samples WHERE timestamp>=? AND timestamp<? {order_peak}"
        ))?;
        let mut clean_le = self.db.prepare(&format!(
            "SELECT id,timestamp,segment,{cols},break_reason_id FROM samples WHERE timestamp>=? AND timestamp<=? {order_peak}"
        ))?;
        let mut dirty_lt = self.db.prepare(&format!(
            "SELECT id,timestamp,segment,{cols},break_reason_id FROM samples WHERE timestamp>=? AND timestamp<? ORDER BY timestamp,id"
        ))?;
        let mut dirty_le = self.db.prepare(&format!(
            "SELECT id,timestamp,segment,{cols},break_reason_id FROM samples WHERE timestamp>=? AND timestamp<=? ORDER BY timestamp,id"
        ))?;
        let mut out = Vec::with_capacity(num_buckets as usize);
        let mut b = 0i64;
        while b < num_buckets {
            if dirty.contains(&b) {
                let b_lo = b;
                while b + 1 < num_buckets && dirty.contains(&(b + 1)) {
                    b += 1;
                }
                let r_start = (((first_bucket + b_lo) as f64) * step).max(start);
                let is_last = b == num_buckets - 1;
                let r_end = if is_last {
                    end
                } else {
                    (((first_bucket + b + 1) as f64) * step).min(end)
                };
                let stmt = if is_last { &mut dirty_le } else { &mut dirty_lt };
                for row in stmt.query_map([r_start, r_end], PlotRow::read)? {
                    out.push(row?);
                }
            } else {
                let b_start = (((first_bucket + b) as f64) * step).max(start);
                let is_last = b == num_buckets - 1;
                let b_end = if is_last {
                    end
                } else {
                    (((first_bucket + b + 1) as f64) * step).min(end)
                };
                let stmt = if is_last { &mut clean_le } else { &mut clean_lt };
                if let Some(row) = stmt.query_row([b_start, b_end], PlotRow::read).optional()? {
                    out.push(row);
                }
            }
            b += 1;
        }
        Ok(Some(out))
    }

    pub fn timeline(
        &self,
        start: &Value,
        end: &Value,
        max_points: &Value,
        bucket: &Value,
    ) -> Result<Value> {
        self.timeline_with_index(start, end, max_points, bucket, None)
    }

    pub fn timeline_with_index(
        &self,
        start: &Value,
        end: &Value,
        max_points: &Value,
        bucket: &Value,
        index: Option<&TimelineIndex>,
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
        let points = match (bucket, index) {
            (Some(seconds), Some(idx)) => {
                if let Some(fast_rows) = self.bucketed_rows_indexed(start, end, seconds, idx)? {
                    idx.fast_bucket_hits
                        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    limited_points(
                        self.db,
                        &reader,
                        BucketRows::new(
                            fast_rows.into_iter().map(Ok),
                            &reader.strings,
                            start,
                            seconds,
                        ),
                        max,
                    )?
                } else {
                    let mut statement = self.db.prepare(&format!(
                        "SELECT id,timestamp,segment,{},break_reason_id FROM samples WHERE timestamp>=? AND timestamp<=? ORDER BY timestamp,id",
                        NUMERIC.join(",")
                    ))?;
                    let rows = statement
                        .query_map([start, end], PlotRow::read)?
                        .map(|row| row.map_err(Error::from));
                    limited_points(
                        self.db,
                        &reader,
                        BucketRows::new(rows, &reader.strings, start, seconds),
                        max,
                    )?
                }
            }
            (Some(seconds), None) => {
                let mut statement = self.db.prepare(&format!(
                    "SELECT id,timestamp,segment,{},break_reason_id FROM samples WHERE timestamp>=? AND timestamp<=? ORDER BY timestamp,id",
                    NUMERIC.join(",")
                ))?;
                let rows = statement
                    .query_map([start, end], PlotRow::read)?
                    .map(|row| row.map_err(Error::from));
                limited_points(
                    self.db,
                    &reader,
                    BucketRows::new(rows, &reader.strings, start, seconds),
                    max,
                )?
            }
            (None, _) => {
                let mut statement = self.db.prepare(&format!(
                    "SELECT id,timestamp,segment,{},break_reason_id FROM samples WHERE timestamp>=? AND timestamp<=? ORDER BY timestamp,id",
                    NUMERIC.join(",")
                ))?;
                let rows = statement
                    .query_map([start, end], PlotRow::read)?
                    .map(|row| row.map_err(Error::from));
                limited_points(
                    self.db,
                    &reader,
                    rows.map(|row| {
                        row.map(|row| {
                            let segment = row.segment;
                            (row, segment)
                        })
                    }),
                    max,
                )?
            }
        };
        let mut events = Vec::new();
        if let Some(idx) = index {
            let after_end_id: Option<i64> = self
                .db
                .query_row(
                    "SELECT id FROM samples WHERE timestamp>? ORDER BY timestamp,id LIMIT 1",
                    [end],
                    |r| r.get(0),
                )
                .optional()?;
            let mut by_id = self.db.prepare("SELECT * FROM samples WHERE id=?")?;
            for entry in &idx.events {
                if (entry.timestamp >= start && entry.timestamp <= end)
                    || after_end_id == Some(entry.id)
                {
                    let row = by_id.query_row([entry.id], crate::util::row_json)?;
                    let prev_row = match entry.prev_id {
                        Some(pid) => Some(by_id.query_row([pid], crate::util::row_json)?),
                        None => None,
                    };
                    self.emit_timeline_event(
                        &reader,
                        &row,
                        prev_row.as_ref(),
                        start,
                        end,
                        &mut events,
                    )?;
                }
            }
        } else {
            let mut by_id = self.db.prepare("SELECT * FROM samples WHERE id=?")?;
            for row in query(
                self.db,
                "SELECT c.*,p.id AS previous_id FROM samples c LEFT JOIN samples p ON p.id=(SELECT MAX(id) FROM samples WHERE id<c.id) WHERE ((c.timestamp>=? AND c.timestamp<=?) OR c.id=(SELECT id FROM samples WHERE timestamp>? ORDER BY timestamp,id LIMIT 1)) AND (c.break_reason_id IS NOT NULL OR c.supply_id IS NOT p.supply_id) ORDER BY c.id",
                &[Sql::Real(start), Sql::Real(end), Sql::Real(end)],
            )? {
                let prev_row = match row["previous_id"].as_i64() {
                    Some(pid) => Some(by_id.query_row([pid], crate::util::row_json)?),
                    None => None,
                };
                self.emit_timeline_event(&reader, &row, prev_row.as_ref(), start, end, &mut events)?;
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
        if let Some(idx) = index {
            let mut edge_stmt = self.db.prepare(
                "SELECT start,end,seconds,system_start_w,system_end_w FROM intervals WHERE start>=? AND start<? AND end>? AND start<? AND system_start_w IS NOT NULL AND system_end_w IS NOT NULL",
            )?;
            for (&hr, hr_bucket) in &idx.hourly_intervals {
                if hr_bucket.max_end <= start || hr_bucket.min_start >= end {
                    continue;
                }
                if hr_bucket.min_start >= start && hr_bucket.max_end <= end {
                    energy = Some(energy.unwrap_or(0.0) + hr_bucket.energy);
                    seconds += hr_bucket.seconds;
                } else {
                    let h_start = (hr as f64) * 3600.0;
                    let h_end = ((hr + 1) as f64) * 3600.0;
                    let mut rows = edge_stmt.query([h_start, h_end, start, end])?;
                    while let Some(row) = rows.next()? {
                        if let Some((_, s, Some(e))) = clip_raw(
                            row.get(0)?,
                            row.get(1)?,
                            row.get(2)?,
                            row.get(3)?,
                            row.get(4)?,
                            Some(start),
                            Some(end),
                        ) {
                            energy = Some(energy.unwrap_or(0.0) + e);
                            seconds += s;
                        }
                    }
                }
            }
        } else {
            let lower: f64 = self
                .db
                .query_row(
                    "SELECT MAX(start) FROM intervals WHERE start<=?",
                    [start],
                    |r| r.get::<_, Option<f64>>(0),
                )?
                .unwrap_or(start);
            let mut stmt = self.db.prepare(
                "SELECT start,end,seconds,system_start_w,system_end_w FROM intervals WHERE start>=? AND start<? AND end>? AND system_start_w IS NOT NULL AND system_end_w IS NOT NULL",
            )?;
            let mut rows = stmt.query([lower, end, start])?;
            while let Some(row) = rows.next()? {
                if let Some((_, s, Some(e))) = clip_raw(
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    Some(start),
                    Some(end),
                ) {
                    energy = Some(energy.unwrap_or(0.0) + e);
                    seconds += s;
                }
            }
        }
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
    fn seven_day_prime_stride_sliding_window_preserves_narrow_spike_with_zero_drift() {
        let short_strides = [3.0, 5.0, 11.0, 17.0, 23.0, 31.0];
        let long_strides = [7.0, 13.0, 29.0, 53.0, 97.0, 181.0];
        let tiers: [(&str, f64, i64, f64, &[f64; 6]); 4] = [
            ("1h", 3_600.0, 60, 15.0, &short_strides),
            ("24h", 86_400.0, 300, 60.0, &long_strides),
            ("3d", 3.0 * 86_400.0, 900, 180.0, &long_strides),
            ("7d", 7.0 * 86_400.0, 2100, 300.0, &long_strides),
        ];

        for (label, window_secs, bucket_secs, bg_step, strides) in tiers {
            let db = Connection::open_in_memory().unwrap();
            db.execute_batch(include_str!("schema.sql")).unwrap();
            db.execute_batch("INSERT INTO strings(id,value) VALUES (1,'battery'),(3,'Discharging');")
                .unwrap();
            db.execute_batch("BEGIN;").unwrap();
            {
                let mut stmt = db
                    .prepare(
                        "INSERT INTO samples(timestamp,monotonic,boottime,segment,battery_percent,system_w,apu_w,supply_id,battery_state_id)
                         VALUES (?1,?1,?1,1,72.0,?2,14.0,1,3)",
                    )
                    .unwrap();
                let base = 1_760_000_000.0;
                let span = window_secs + 6.0 * 3_600.0;
                let bg_count = (span / bg_step).ceil() as i64;
                let mut stream = Vec::with_capacity((bg_count as usize) + 8);
                for step in 0..=bg_count {
                    stream.push((base + (step as f64) * bg_step, 14.2));
                }
                let burst_base = base + window_secs * 0.5 + 17.0;
                for (k, w) in [(0, 31.5), (1, 42.1), (2, 48.8), (3, 44.0), (4, 29.3)] {
                    stream.push((burst_base + (k as f64), w));
                }
                stream.sort_by(|a, b| a.0.total_cmp(&b.0));
                for (ts, w) in stream {
                    stmt.execute(rusqlite::params![ts, w]).unwrap();
                }
            }
            db.execute_batch("COMMIT;").unwrap();

            let mut idx = TimelineIndex::default();
            let mem_tag = format!("/mem/prime-{label}");
            let ep_tag = format!("ep-prime-{label}");
            idx.sync(&db, Path::new(&mem_tag), &ep_tag).unwrap();
            assert!(
                idx.dirty_spans.is_empty(),
                "{label} fixture must have zero dirty spans so clean bucket index fast path executes"
            );
            let h = History {
                db: &db,
                status: "recording",
                interval: 1.0,
            };

            let mut offset = 0.0_f64;
            let mut prev_peak: Option<f64> = None;
            for step in 0..60_usize {
                offset += strides[step % strides.len()];
                let st_f = 1_760_000_000.0 + offset;
                let en_f = st_f + window_secs;
                let st = json!(st_f);
                let en = json!(en_f);

                let indexed_rows = h
                    .bucketed_rows_indexed(st_f, en_f, bucket_secs, &idx)
                    .unwrap();
                assert!(
                    indexed_rows.is_some(),
                    "{label} step {step} failed to qualify for bucketed_rows_indexed fast path"
                );

                let hits_before = idx.fast_bucket_hits();
                let full = h
                    .timeline(&st, &en, &json!(600), &json!(bucket_secs))
                    .unwrap();
                let fast = h
                    .timeline_with_index(&st, &en, &json!(600), &json!(bucket_secs), Some(&idx))
                    .unwrap();
                assert_eq!(
                    idx.fast_bucket_hits(),
                    hits_before + 1,
                    "{label} step {step} did not hit TimelineIndex bucket fast path"
                );
                assert_eq!(
                    full["points"], fast["points"],
                    "{label} TimelineIndex drifted from SQLite scan at prime step {step} (offset={offset})"
                );
                let max_w = fast["points"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(|pt| pt["system_w"].as_f64())
                    .fold(0.0_f64, f64::max);
                let peak_delta = (max_w - prev_peak.unwrap_or(48.8)).abs();
                assert!(
                    peak_delta == 0.0 && (max_w - 48.8).abs() == 0.0,
                    "{label} sliding-window peak wobbled at prime step {step} (offset={offset}): expected 48.8W (0.0W delta), got {max_w}W (delta={peak_delta}W)"
                );
                prev_peak = Some(max_w);
            }
            assert_eq!(idx.fast_bucket_hits(), 60);

            if label == "7d" {
                // Verify >2000-bucket query cleanly exercises the non-indexed fallback without incrementing fast_bucket_hits.
                let st = json!(1_760_000_000.0);
                let en = json!(1_760_000_000.0 + window_secs);
                let full = h.timeline(&st, &en, &json!(600), &json!(60)).unwrap();
                let fast = h
                    .timeline_with_index(&st, &en, &json!(600), &json!(60), Some(&idx))
                    .unwrap();
                assert_eq!(idx.fast_bucket_hits(), 60);
                assert_eq!(full["points"], fast["points"]);
            }
        }
    }
    #[test]
    fn epoch_aligned_buckets_preserve_peak_across_floating_window_shifts() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!("schema.sql")).unwrap();
        db.execute_batch("INSERT INTO strings(id,value) VALUES (1,'battery'),(3,'Discharging');").unwrap();
        for i in 0..60 {
            let ts = 900.0 + (i as f64) * 15.0;
            let w = if ts == 1350.0 { 48.6 } else { 30.2 };
            db.execute(
                "INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,system_w,apu_w,supply_id,battery_state_id) VALUES (?1,?2,?2,?2,1,75.0,?3,15.0,1,3)",
                rusqlite::params![i + 1, ts, w],
            ).unwrap();
        }
        let mut idx = TimelineIndex::default();
        idx.sync(&db, Path::new("/mem/peak"), "ep-peak").unwrap();
        let h = History { db: &db, status: "recording", interval: 1.0 };
        for offset in [0.0, 17.0, 143.0, 511.0, 889.0] {
            let st = json!(0.0 + offset);
            let en = json!(3600.0 + offset);
            let full = h.timeline(&st, &en, &json!(4), &json!(900)).unwrap();
            let fast = h.timeline_with_index(&st, &en, &json!(4), &json!(900), Some(&idx)).unwrap();
            assert_eq!(full["points"], fast["points"]);
            let pts = full["points"].as_array().unwrap();
            assert_eq!(pts.len(), 1);
            assert_eq!(pts[0]["system_w"], json!(48.6));
        }
    }
    #[test]
    fn validation_does_not_treat_boolean_as_integer() {
        for value in [json!(true), json!(1), json!(10001), json!(2.0), Value::Null] {
            assert!(validate_points(&value).is_err());
        }
        assert_eq!(validate_points(&json!(2)).unwrap(), 2);
        assert!(range(&json!(2), &json!(1)).is_err());
    }
    #[test]
    fn indexed_timeline_matches_full_scan_with_breaks_nulls_clock_jumps_and_boundary_intervals() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!("schema.sql")).unwrap();
        db.execute_batch(
            "INSERT INTO strings(id,value) VALUES (1,'battery'),(2,'external'),(3,'Discharging'),(4,'Charging'),(5,'suspend'),(6,'clock_discontinuity');",
        )
        .unwrap();
        // Clean run, null battery run, supply transition, suspend break, clock inversion, and post-end break.
        let samples = [
            (1, -100.0, 10.0, 10.0, 1, Some(95.0), Some(10.0), 1, 3, None),
            (2, 0.0, 110.0, 110.0, 1, Some(94.0), Some(12.0), 1, 3, None),
            (3, 60.0, 170.0, 170.0, 1, Some(93.0), Some(12.0), 1, 3, None),
            (4, 120.0, 230.0, 230.0, 1, Some(92.0), Some(12.0), 1, 3, None),
            (5, 180.0, 290.0, 290.0, 1, None, None, 1, 3, None),
            (6, 182.0, 292.0, 292.0, 1, None, None, 1, 3, None),
            (7, 240.0, 350.0, 350.0, 1, Some(91.0), Some(14.0), 2, 4, None),
            (8, 500.0, 360.0, 610.0, 2, Some(90.0), Some(15.0), 1, 3, Some(5)),
            (9, 490.0, 370.0, 620.0, 3, Some(89.0), Some(16.0), 1, 3, Some(6)),
            (10, 7200.0, 7080.0, 7330.0, 3, Some(80.0), Some(18.0), 1, 3, None),
            (11, 7500.0, 7380.0, 7630.0, 3, Some(78.0), Some(18.0), 1, 3, None),
            (12, 8000.0, 7390.0, 8130.0, 4, Some(77.0), Some(10.0), 1, 3, Some(5)),
        ];
        for (id, ts, mono, boot, seg, bat, sys_w, sup, st, brk) in samples {
            db.execute(
                "INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,system_w,supply_id,battery_state_id,break_reason_id) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
                rusqlite::params![id, ts, mono, boot, seg, bat, sys_w, sup, st, brk],
            )
            .unwrap();
        }
        let ivs = [
            (1, 1, 2, -100.0, 0.0, 100.0, 10.0, 12.0),
            (2, 2, 3, 0.0, 60.0, 60.0, 12.0, 12.0),
            (3, 3, 4, 60.0, 120.0, 60.0, 12.0, 12.0),
            (4, 10, 11, 7200.0, 7500.0, 300.0, 18.0, 18.0),
        ];
        for (id, p, s, st, en, secs, pw, qw) in ivs {
            db.execute(
                "INSERT INTO intervals(id,previous_id,sample_id,start,end,seconds,system_start_w,system_end_w) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
                rusqlite::params![id, p, s, st, en, secs, pw, qw],
            )
            .unwrap();
        }
        let mut idx = TimelineIndex::default();
        idx.sync(&db, Path::new("/mem/a"), "ep1").unwrap();
        // Also exercise incremental append on samples + intervals!
        db.execute(
            "INSERT INTO samples(id,timestamp,monotonic,boottime,segment,battery_percent,system_w,supply_id,battery_state_id,break_reason_id) VALUES (13,8100.0,7490.0,8230.0,4,76.0,10.0,1,3,NULL)",
            [],
        )
        .unwrap();
        db.execute(
            "INSERT INTO intervals(id,previous_id,sample_id,start,end,seconds,system_start_w,system_end_w) VALUES (5,12,13,8000.0,8100.0,100.0,10.0,10.0)",
            [],
        )
        .unwrap();
        idx.sync(&db, Path::new("/mem/a"), "ep1").unwrap();

        let h = History { db: &db, status: "recording", interval: 1.0 };
        for (st, en, bkt) in [
            (json!(-50.0), json!(7400.0), json!(60)),
            (json!(0.0), json!(8200.0), json!(120)),
            (json!(0.0), json!(8200.0), Value::Null),
        ] {
            let full = h.timeline(&st, &en, &json!(600), &bkt).unwrap();
            let fast = h.timeline_with_index(&st, &en, &json!(600), &bkt, Some(&idx)).unwrap();
            assert_eq!(full["points"], fast["points"], "points mismatch for {st}..{en} bkt={bkt}");
            assert_eq!(full["events"], fast["events"], "events mismatch for {st}..{en} bkt={bkt}");
            assert!((num(&full["coverage_seconds"]).unwrap() - num(&fast["coverage_seconds"]).unwrap()).abs() < 1e-9);
            assert!((num(&full["system_wh"]).unwrap() - num(&fast["system_wh"]).unwrap()).abs() < 1e-12);
        }
    }
}
