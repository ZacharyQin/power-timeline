use crate::{
    engine::{Config, Controls, Event},
    fan::FanController,
    sailing::Sailing,
    util::{self, Error, Result},
};
use serde_json::{Value, json};
pub struct Controllers {
    config: Config,
    sailing: Option<Sailing>,
    fan: Option<FanController>,
    sailing_error: Option<String>,
    fan_error: Option<String>,
    events: Vec<Event>,
    published: Value,
}
impl Controllers {
    pub fn new(config: &Config) -> Self {
        let executable = std::env::current_exe().unwrap_or_default();
        let sailing = Sailing::with_lease_dir(
            &config.runtime.join("sailing"),
            &config.sailing_directory(),
            &config.sys_root,
            &config.proc_root,
            &executable,
        );
        let fan = FanController::new(
            &config.fan_directory,
            &config.sys_root,
            &config.proc_root,
            &executable,
        );
        let (sailing, sailing_error) = match sailing {
            Ok(s) => (Some(s), None),
            Err(e) => (None, Some(e.0)),
        };
        let (fan, fan_error) = match fan {
            Ok(f) => (Some(f), None),
            Err(e) => (None, Some(e.0)),
        };
        let mut result = Self {
            config: config.clone(),
            sailing,
            fan,
            sailing_error,
            fan_error,
            events: Vec::new(),
            published: Value::Null,
        };
        let _ = result.refresh();
        result
    }
    fn refresh(&mut self) -> Result<()> {
        let clock = self.config.clock()?;
        if let Some(s) = &mut self.sailing {
            s.now = clock.monotonic;
            s.timestamp = clock.timestamp;
        }
        Ok(())
    }
    fn publish(&mut self) {
        if let Some(s) = &self.sailing {
            let mut state = s.snapshot();
            state.as_object_mut().unwrap().remove("updated_at");
            if state != self.published {
                self.published = state;
                self.events.push(("sailing_changed".into(), s.snapshot()));
            }
        }
    }
    fn sailing(&mut self) -> Result<&mut Sailing> {
        self.sailing.as_mut().ok_or_else(|| {
            Error(
                self.sailing_error
                    .clone()
                    .unwrap_or_else(|| "Sailing Mode is unavailable".into()),
            )
        })
    }
}
impl Controls for Controllers {
    fn tick(&mut self, sample: &Value) -> Result<()> {
        if let Some(s) = &mut self.sailing {
            s.tick(sample)?;
        }
        if let Some(f) = &mut self.fan {
            f.heartbeat()?;
        }
        self.publish();
        Ok(())
    }
    fn fan_status(&mut self) -> Result<Value> {
        match &mut self.fan {
            Some(f) => f.status(),
            None => Ok(
                json!({"available":false,"mode":null,"phase":"unavailable","target_rpm":null,"actual_rpm":null,"fault":null,"original_mode":null,"reason":"monitor_failed","owner_hint":null,"error":self.fan_error,"updated_at":util::now()}),
            ),
        }
    }
    fn fan_mode(&mut self, mode: &str) -> Result<Value> {
        self.fan
            .as_mut()
            .ok_or_else(|| {
                Error(
                    self.fan_error
                        .clone()
                        .unwrap_or_else(|| "Fan control is unavailable".into()),
                )
            })?
            .set_mode(mode)
    }
    fn sailing_status(&self) -> Value {
        self.sailing.as_ref().map(Sailing::snapshot).unwrap_or_else(||json!({"enabled":false,"phase":"error","error":self.sailing_error,"updated_at":util::now()}))
    }
    fn sailing_native(&mut self, enabled: bool, limit: i64) -> Result<Value> {
        self.refresh()?;
        let result = self.sailing()?.update_native(enabled, limit);
        self.publish();
        result
    }
    fn sailing_mode(&mut self, enabled: bool, delta: i64, sample: &Value) -> Result<Value> {
        self.refresh()?;
        let result = self.sailing()?.set_mode(enabled, delta, sample);
        self.publish();
        result
    }
    fn settings_orphaned(&self) -> bool {
        self.sailing.as_ref().is_some_and(|s| s.orphan.is_some())
    }
    fn owns_settings(&self) -> bool {
        self.sailing.is_some()
    }
    fn release_settings(&mut self) -> Result<()> {
        #[cfg(all(test, feature = "fixture"))]
        crate::parity_tests::checkpoint("charge_release")?;
        if let Some(s) = &mut self.sailing {
            if s.config["enabled"] == true {
                s.set_mode(false, 10, &s.sample.clone())?;
            } else {
                s.release(false)?;
            }
        }
        self.publish();
        Ok(())
    }
    fn settings_cleared(&mut self) {
        if let Some(s) = &mut self.sailing {
            s.settings_cleared();
        }
        self.publish();
    }
    fn take_events(&mut self) -> Vec<Event> {
        std::mem::take(&mut self.events)
    }
    fn close(&mut self) -> Result<()> {
        let sailing = self.sailing.as_mut().map(Sailing::close).transpose();
        let fan = self.fan.as_mut().map(FanController::close).transpose();
        sailing?;
        fan?;
        Ok(())
    }
}
