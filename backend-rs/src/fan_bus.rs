//! Narrow systemd/login1/SteamOS peers; the fan ownership machine lives in fan.rs.
use crate::{
    fan::{FanError, FanResult, FanSystem, Service},
    system, util,
};
use dbus::{
    arg::{OwnedFd, RefArg},
    blocking::{BlockingSender, SyncConnection, stdintf::org_freedesktop_dbus::Properties},
    message::MatchRule,
};
use std::{
    fs,
    os::unix::fs::{FileTypeExt, MetadataExt},
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
const MANAGER: &str = "com.steampowered.SteamOSManager1";
const MANAGER_PATH: &str = "/com/steampowered/SteamOSManager1";
const SYSTEMD: &str = "org.freedesktop.systemd1";
const LOGIN: &str = "org.freedesktop.login1";
const LOGIN_PATH: &str = "/org/freedesktop/login1";
const LIMIT: Duration = Duration::from_secs(2);
fn failure(e: impl std::fmt::Display) -> FanError {
    FanError::new("monitor_failed", e.to_string())
}
fn is_unsupported_download_mode_error(name: Option<&str>) -> bool {
    matches!(
        name,
        Some(
            "org.freedesktop.DBus.Error.ServiceUnknown"
                | "org.freedesktop.DBus.Error.UnknownObject"
                | "org.freedesktop.DBus.Error.UnknownInterface"
                | "org.freedesktop.DBus.Error.UnknownMethod"
        )
    )
}
struct Identity(libc::uid_t, libc::uid_t, libc::uid_t);
impl Identity {
    fn capture() -> FanResult<Self> {
        let (mut r, mut e, mut s) = (0, 0, 0);
        if unsafe { libc::getresuid(&mut r, &mut e, &mut s) } != 0 {
            return Err(failure(std::io::Error::last_os_error()));
        }
        Ok(Self(r, e, s))
    }
    fn restore(&self) -> FanResult<()> {
        if unsafe { libc::setresuid(self.0, self.1, self.2) } != 0 {
            return Err(failure(std::io::Error::last_os_error()));
        }
        Ok(())
    }
}
impl Drop for Identity {
    fn drop(&mut self) {
        let _ = self.restore();
    }
}
pub struct BusSystem {
    bus: SyncConnection,
    user: Option<SyncConnection>,
    unit: dbus::Path<'static>,
    sleeping: Arc<AtomicBool>,
    _inhibitor: Option<OwnedFd>,
}
impl BusSystem {
    pub fn connect(monitor: bool) -> FanResult<Self> {
        Self::with_bus(
            SyncConnection::new_system().map_err(failure)?,
            Path::new("/run/user"),
            monitor,
        )
    }
    pub(crate) fn with_bus(
        bus: SyncConnection,
        user_root: &Path,
        monitor: bool,
    ) -> FanResult<Self> {
        let mut user = None;
        let mut saw_user_bus = false;
        for socket in util::children(user_root).into_iter().map(|p| p.join("bus")) {
            let Ok(metadata) = fs::metadata(&socket) else {
                continue;
            };
            if !metadata.file_type().is_socket() {
                continue;
            }
            // Only the single-threaded independent worker changes its own uid.
            let identity = Identity::capture()?;
            if identity.0 != metadata.uid()
                && unsafe { libc::setresuid(metadata.uid(), metadata.uid(), identity.2) } != 0
            {
                return Err(failure(std::io::Error::last_os_error()));
            }
            let candidate = SyncConnection::new_address(&format!("unix:path={}", socket.display()));
            identity.restore()?;
            let candidate = candidate.map_err(failure)?;
            let (owner,): (bool,) = candidate
                .with_proxy("org.freedesktop.DBus", "/org/freedesktop/DBus", LIMIT)
                .method_call("org.freedesktop.DBus", "NameHasOwner", (MANAGER,))
                .map_err(failure)?;
            saw_user_bus = true;
            if owner {
                if user.is_some() {
                    return Err(FanError::new(
                        "monitor_failed",
                        "Multiple SteamOS user buses are active",
                    ));
                }
                user = Some(candidate);
            }
        }
        if user.is_none() && !saw_user_bus {
            return Err(FanError::new(
                "monitor_failed",
                "SteamOS download-mode monitor is unavailable",
            ));
        }
        let (unit,): (dbus::Path<'static>,) = bus
            .with_proxy(SYSTEMD, "/org/freedesktop/systemd1", LIMIT)
            .method_call(
                "org.freedesktop.systemd1.Manager",
                "GetUnit",
                (crate::fan::FAN_SERVICE,),
            )
            .map_err(failure)?;
        let sleeping = Arc::new(AtomicBool::new(false));
        let mut inhibitor = None;
        if monitor {
            let flag = sleeping.clone();
            let mut rule =
                MatchRule::new_signal("org.freedesktop.login1.Manager", "PrepareForSleep");
            rule.sender = Some(LOGIN.into());
            rule.path = Some(LOGIN_PATH.into());
            bus.add_match(rule, move |(preparing,): (bool,), _, _| {
                if preparing {
                    flag.store(true, Ordering::Release);
                }
                true
            })
            .map_err(failure)?;
            let (fd,): (OwnedFd,) = bus
                .with_proxy(LOGIN, LOGIN_PATH, LIMIT)
                .method_call(
                    "org.freedesktop.login1.Manager",
                    "Inhibit",
                    (
                        "sleep",
                        "Power Timeline fan control",
                        "Restore automatic fan control before sleep",
                        "delay",
                    ),
                )
                .map_err(failure)?;
            inhibitor = Some(fd);
        }
        let preparing: bool = bus
            .with_proxy(LOGIN, LOGIN_PATH, LIMIT)
            .get("org.freedesktop.login1.Manager", "PreparingForSleep")
            .map_err(failure)?;
        if preparing {
            sleeping.store(true, Ordering::Release);
        }
        Ok(Self {
            bus,
            user,
            unit,
            sleeping,
            _inhibitor: inhibitor,
        })
    }
}
impl FanSystem for BusSystem {
    fn service(&mut self) -> FanResult<Service> {
        let values = self
            .bus
            .with_proxy(SYSTEMD, &self.unit, LIMIT)
            .get_all("org.freedesktop.systemd1.Unit")
            .map_err(failure)?;
        let string = |key: &str| {
            values
                .get(key)
                .and_then(|v| v.0.as_str())
                .map(String::from)
                .ok_or_else(|| failure(format!("Missing fan service {key}")))
        };
        let job = values
            .get("Job")
            .and_then(|v| v.0.as_iter())
            .and_then(|mut i| i.next())
            .and_then(RefArg::as_u64)
            .ok_or_else(|| failure("Missing fan service Job"))?;
        let invocation = values
            .get("InvocationID")
            .and_then(|v| v.0.as_iter())
            .ok_or_else(|| failure("Missing fan service InvocationID"))?
            .map(|v| {
                v.as_u64()
                    .map(|v| format!("{v:02x}"))
                    .ok_or_else(|| failure("Invalid invocation ID"))
            })
            .collect::<FanResult<String>>()?;
        Ok(Service {
            active: string("ActiveState")?,
            sub: string("SubState")?,
            job,
            invocation,
        })
    }
    fn downloads(&mut self) -> FanResult<bool> {
        let Some(user) = self.user.as_ref() else {
            return Ok(false);
        };
        let call = dbus::Message::new_method_call(
            MANAGER,
            MANAGER_PATH,
            format!("{MANAGER}.LowPowerMode1"),
            "ListDownloadModeHandles",
        )
        .map_err(failure)?;
        let reply = match user.send_with_reply_and_block(call, LIMIT) {
            Ok(reply) => reply,
            Err(err) if is_unsupported_download_mode_error(err.name()) => return Ok(false),
            Err(err) => return Err(failure(err)),
        };
        let value = reply
            .iter_init()
            .get_refarg()
            .ok_or_else(|| failure("Missing download-mode response"))?;
        let mut items = value
            .as_iter()
            .ok_or_else(|| failure("Invalid download-mode response"))?;
        Ok(items.next().is_some())
    }
    fn sleeping(&mut self) -> FanResult<bool> {
        self.bus.process(Duration::ZERO).map_err(failure)?;
        Ok(self.sleeping.load(Ordering::Acquire))
    }
    fn set_service(&mut self, active: bool) -> FanResult<()> {
        let args = vec![
            "/usr/bin/systemctl".into(),
            if active {
                "start".into()
            } else {
                "stop".into()
            },
            crate::fan::FAN_SERVICE.into(),
        ];
        run_service_command(&args)?;
        let current = self.service()?;
        let expected = if active {
            ("active", "running")
        } else {
            ("inactive", "dead")
        };
        if current.job != 0 || (current.active.as_str(), current.sub.as_str()) != expected {
            return Err(FanError::new(
                "service_failed",
                "Official fan service did not reach the requested state",
            ));
        }
        Ok(())
    }
}
fn run_service_command(args: &[String]) -> FanResult<()> {
    #[cfg(all(test, feature = "fixture"))]
    if let Some(result) = crate::dbus_native_tests::service_command_probe(args) {
        return result
            .map(|_| ())
            .map_err(|e| FanError::new("service_failed", e.0));
    }
    system::command(args, Duration::from_secs(12), true, 65536)
        .map(|_| ())
        .map_err(|e| FanError::new("service_failed", e.0))
}
#[cfg(feature = "fixture")]
pub struct FixtureSystem {
    pub path: std::path::PathBuf,
    pub hardware: crate::fan::FanHardware,
}
#[cfg(feature = "fixture")]
impl FixtureSystem {
    fn state(&self) -> FanResult<serde_json::Value> {
        util::bounded_json(&self.path, 65536).map_err(failure)
    }
}
#[cfg(feature = "fixture")]
impl FanSystem for FixtureSystem {
    fn service(&mut self) -> FanResult<Service> {
        let s = self.state()?;
        Ok(Service {
            active: if let Some(state) = s["active_state"].as_str() {
                state.into()
            } else if s["active"] == true {
                "active".into()
            } else {
                "inactive".into()
            },
            sub: if let Some(sub) = s["sub_state"].as_str() {
                sub.into()
            } else if s["active"] == true {
                "running".into()
            } else {
                "dead".into()
            },
            job: s["job"].as_u64().unwrap_or(0),
            invocation: s["invocation"].as_str().unwrap_or("").into(),
        })
    }
    fn downloads(&mut self) -> FanResult<bool> {
        Ok(self.state()?["downloads"] == true)
    }
    fn sleeping(&mut self) -> FanResult<bool> {
        Ok(self.state()?["sleeping"] == true)
    }
    fn set_service(&mut self, active: bool) -> FanResult<()> {
        let mut s = self.state()?;
        if s[if active {
            "start_failure"
        } else {
            "stop_failure"
        }] == true
        {
            return Err(FanError::new("service_failed", "Official service failed"));
        }
        s["active"] = serde_json::json!(active);
        s["invocation"] = serde_json::json!(if active { "fixture-restored" } else { "" });
        util::atomic_json(&self.path, &s).map_err(failure)?;
        if s["partial_stop"] != true {
            self.hardware.write(0)?;
        }
        Ok(())
    }
}
pub fn connect(sys: &Path, directory: &Path, monitor: bool) -> FanResult<Box<dyn FanSystem>> {
    #[cfg(feature = "fixture")]
    if sys.starts_with("/fixture") {
        return Ok(Box::new(FixtureSystem {
            path: directory.join("system.json"),
            hardware: crate::fan::FanHardware::new(sys)?,
        }));
    }
    let _ = (sys, directory);
    Ok(Box::new(BusSystem::connect(monitor)?))
}
#[cfg(test)]
mod tests {
    use super::is_unsupported_download_mode_error;

    #[test]
    fn unsupported_download_mode_errors_match_only_missing_steamos_manager_interfaces() {
        for name in [
            "org.freedesktop.DBus.Error.ServiceUnknown",
            "org.freedesktop.DBus.Error.UnknownObject",
            "org.freedesktop.DBus.Error.UnknownInterface",
            "org.freedesktop.DBus.Error.UnknownMethod",
        ] {
            assert!(is_unsupported_download_mode_error(Some(name)));
        }
        assert!(!is_unsupported_download_mode_error(Some(
            "org.freedesktop.DBus.Error.NoReply"
        )));
        assert!(!is_unsupported_download_mode_error(None));
    }
}
