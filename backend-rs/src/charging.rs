use crate::model::{ClockReading, discontinuity};
use crate::storage::sample_clock;
use crate::util::Result;
#[cfg(test)]
use crate::util::num;
use serde_json::{Value, json};

#[derive(Clone)]
pub struct ChargeHistory {
    interval: f64,
    previous: Option<(ClockReading, String)>,
    ended: Option<(f64, f64, f64)>,
    reason: Option<String>,
}
impl ChargeHistory {
    pub fn new(interval: f64) -> Self {
        Self {
            interval,
            previous: None,
            ended: None,
            reason: Some("charge_end_unobserved".into()),
        }
    }
    pub fn observe(&mut self, sample: &Value) -> Result<()> {
        let current = sample_clock(sample)?;
        let state = sample["battery_state"]
            .as_str()
            .unwrap_or("unknown")
            .to_lowercase();
        let gap = self
            .previous
            .as_ref()
            .and_then(|(clock, _)| discontinuity(*clock, current, self.interval));
        if state == "charging" {
            self.ended = None;
            self.reason = Some("charging".into());
        } else if let Some((previous, old)) = &self.previous {
            if old == "charging" {
                if gap.is_none()
                    && ["full", "not charging", "discharging"].contains(&state.as_str())
                {
                    self.ended = Some((
                        current.timestamp,
                        current.boottime,
                        current.timestamp - previous.timestamp,
                    ));
                    self.reason = None;
                } else {
                    self.reason = Some(gap.unwrap_or("charge_end_unobserved").into());
                }
            } else if self.ended.is_some() {
                if gap.is_some() && gap != Some("sampling_gap") {
                    self.reason = gap.map(str::to_string);
                } else if !["full", "not charging", "discharging"].contains(&state.as_str()) {
                    self.reason = Some("battery_state_unknown".into());
                }
            }
        }
        self.previous = Some((current, state));
        Ok(())
    }
    pub fn status(&self, now: f64, state: &str, recording: bool) -> Value {
        let state = state.to_lowercase();
        let charging = state == "charging";
        let ended = if charging { None } else { self.ended };
        let mut reason = self.reason.clone();
        let mut elapsed = None;
        if charging {
            reason = Some("charging".into());
        } else if !["full", "not charging", "discharging"].contains(&state.as_str()) {
            reason = Some("battery_state_unknown".into());
        } else if reason.as_deref() == Some("charging") {
            reason = Some("charge_end_unobserved".into());
        }
        if let (Some((_, end_boot, _)), None, Some((previous, _))) =
            (ended, &reason, &self.previous)
        {
            let age = now - previous.timestamp;
            if !recording || age > 10.0 {
                reason = Some("sampling_stale".into());
            } else if age < 0.0 {
                reason = Some("clock_discontinuity".into());
            } else {
                elapsed = Some(previous.boottime - end_boot + age);
            }
        }
        if reason.is_none() && ended.is_none() {
            reason = Some("charge_end_unobserved".into());
        }
        json!({"ended_at":ended.map(|e|e.0),"elapsed_seconds":elapsed,"uncertainty_seconds":ended.map(|e|e.2),"reason":reason})
    }
    pub fn restore(&mut self, db: &rusqlite::Connection) -> Result<()> {
        *self = Self::new(self.interval);
        let id:Option<i64>=db.query_row("SELECT MAX(s.id) FROM samples s JOIN strings d ON d.id=s.battery_state_id WHERE lower(d.value)='charging'",[],|r|r.get(0))?;
        let query = "SELECT s.timestamp,s.monotonic,s.boottime,d.value AS battery_state FROM samples s JOIN strings d ON d.id=s.battery_state_id ";
        let (sql, args) = match id {
            Some(id) => (
                format!("{query} WHERE s.id>=? ORDER BY s.id"),
                vec![rusqlite::types::Value::Integer(id)],
            ),
            None => (format!("{query} ORDER BY s.id DESC LIMIT 1"), vec![]),
        };
        for row in crate::util::query(db, &sql, &args)? {
            self.observe(&row)?;
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn sample(wall: f64, mono: f64, boot: f64, state: &str) -> Value {
        json!({"timestamp":wall,"monotonic":mono,"boottime":boot,"battery_state":state})
    }
    #[test]
    fn charge_end_survives_late_observation_but_rejects_sleep_and_stale_time() {
        let mut charge = ChargeHistory::new(1.0);
        charge
            .observe(&sample(100.0, 10.0, 10.0, "Charging"))
            .unwrap();
        charge.observe(&sample(101.0, 11.0, 11.0, "Full")).unwrap();
        assert_eq!(
            num(&charge.status(102.0, "Full", true)["elapsed_seconds"]),
            Some(1.0)
        );
        charge.observe(&sample(111.0, 21.0, 21.0, "Full")).unwrap();
        assert_eq!(
            num(&charge.status(112.0, "Full", true)["elapsed_seconds"]),
            Some(11.0)
        );
        assert_eq!(
            charge.status(122.0, "Full", true)["reason"],
            "sampling_stale"
        );
        charge.observe(&sample(130.0, 22.0, 40.0, "Full")).unwrap();
        assert_eq!(charge.status(130.0, "Full", true)["reason"], "suspend");
        assert!(charge.status(130.0, "Full", true)["elapsed_seconds"].is_null());
    }
    #[test]
    fn unobserved_or_broken_charge_end_never_creates_elapsed_time() {
        let mut charge = ChargeHistory::new(1.0);
        charge
            .observe(&sample(100.0, 10.0, 10.0, "Charging"))
            .unwrap();
        charge
            .observe(&sample(110.0, 20.0, 20.0, "Discharging"))
            .unwrap();
        assert_eq!(
            charge.status(110.0, "Discharging", true)["reason"],
            "sampling_gap"
        );
        assert!(charge.status(110.0, "Discharging", true)["ended_at"].is_null());
    }
}
