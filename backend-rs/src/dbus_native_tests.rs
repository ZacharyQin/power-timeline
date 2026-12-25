//! Real isolated D-Bus daemon and protocol peers; never the host buses.
use crate::{fan::FanSystem, fan_bus::BusSystem, util};
use dbus::{
    arg::{OwnedFd, PropMap, Variant},
    blocking::SyncConnection,
    channel::{MatchingReceiver, Sender},
    message::MatchRule,
};
use std::{
    fs,
    io::{BufRead, BufReader},
    os::fd::IntoRawFd,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
type CommandHook = Box<dyn FnMut(&[String]) -> util::Result<String>>;
thread_local! {static SERVICE_COMMAND: std::cell::RefCell<Option<CommandHook>> = const {std::cell::RefCell::new(None)};}
pub(crate) fn service_command_probe(args: &[String]) -> Option<util::Result<String>> {
    SERVICE_COMMAND.with(|slot| slot.borrow_mut().as_mut().map(|f| f(args)))
}
struct CommandGuard;
impl Drop for CommandGuard {
    fn drop(&mut self) {
        SERVICE_COMMAND.with(|slot| *slot.borrow_mut() = None);
    }
}
#[test]
fn real_dbus_service_change_requires_completed_requested_state_after_successful_command() {
    let peer = Peer::start();
    let mut system = peer.connect(false);
    let active = peer.active.clone();
    let _guard = CommandGuard;
    SERVICE_COMMAND.with(|slot| {
        *slot.borrow_mut() = Some(Box::new(move |args| {
            assert_eq!(args.len(), 3);
            assert_eq!(args[0], "/usr/bin/systemctl");
            assert_eq!(args[2], crate::fan::FAN_SERVICE);
            active.store(args[1] == "start", Ordering::Release);
            Ok(String::new())
        }))
    });
    system.set_service(false).unwrap();
    assert_eq!(system.service().unwrap().active, "inactive");
    system.set_service(true).unwrap();
    peer.job.store(1, Ordering::Release);
    assert_eq!(
        system.set_service(true).unwrap_err().reason,
        "service_failed"
    );
    peer.job.store(0, Ordering::Release);
    SERVICE_COMMAND.with(|slot| *slot.borrow_mut() = Some(Box::new(|_| Ok(String::new()))));
    assert_eq!(
        system.set_service(false).unwrap_err().reason,
        "service_failed"
    );
    SERVICE_COMMAND
        .with(|slot| *slot.borrow_mut() = Some(Box::new(|_| util::error("command failure"))));
    assert_eq!(
        system.set_service(true).unwrap_err().reason,
        "service_failed"
    );
}
struct Peer {
    root: PathBuf,
    daemon: Child,
    stop: Arc<AtomicBool>,
    sleep: Arc<AtomicBool>,
    downloads: Arc<AtomicBool>,
    invalid: Arc<AtomicBool>,
    invalid_inhibitor: Arc<AtomicBool>,
    no_reply: Arc<AtomicBool>,
    unknown_download_iface: Arc<AtomicBool>,
    active: Arc<AtomicBool>,
    job: Arc<AtomicU32>,
    thread: Option<thread::JoinHandle<()>>,
    address: String,
}
impl Peer {
    fn start() -> Self {
        Self::start_with_manager(true)
    }
    fn start_with_manager(register_manager: bool) -> Self {
        assert_eq!(std::env::current_dir().unwrap(), Path::new("/fixture"));
        let root = Path::new("/fixture").join(format!("bus-{}", util::uuid().unwrap()));
        let user = root.join("user/1000");
        fs::create_dir_all(&user).unwrap();
        let socket = user.join("bus");
        let config = root.join("bus.conf");
        fs::write(&config,format!("<busconfig><type>session</type><listen>unix:path={}</listen><auth>EXTERNAL</auth><policy context=\"default\"><allow own=\"*\"/><allow send_destination=\"*\"/><allow receive_sender=\"*\"/></policy></busconfig>",socket.display())).unwrap();
        let mut daemon = Command::new("/usr/bin/dbus-daemon")
            .args([
                "--nofork",
                "--nopidfile",
                "--print-address=1",
                "--config-file",
                config.to_str().unwrap(),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let mut address = String::new();
        BufReader::new(daemon.stdout.take().unwrap())
            .read_line(&mut address)
            .unwrap();
        assert!(address.starts_with("unix:path=/fixture/"));
        let address = address.trim().to_string();
        let connection = SyncConnection::new_address(&address).unwrap();
        for name in ["org.freedesktop.systemd1", "org.freedesktop.login1"] {
            connection.request_name(name, false, true, false).unwrap();
        }
        if register_manager {
            connection
                .request_name("com.steampowered.SteamOSManager1", false, true, false)
                .unwrap();
        }
        let stop = Arc::new(AtomicBool::new(false));
        let sleep = Arc::new(AtomicBool::new(false));
        let downloads = Arc::new(AtomicBool::new(false));
        let invalid = Arc::new(AtomicBool::new(false));
        let invalid_inhibitor = Arc::new(AtomicBool::new(false));
        let no_reply = Arc::new(AtomicBool::new(false));
        let unknown_download_iface = Arc::new(AtomicBool::new(false));
        let active = Arc::new(AtomicBool::new(true));
        let job = Arc::new(AtomicU32::new(0));
        let (service_active, service_job) = (active.clone(), job.clone());
        let (bad_fd, silent, no_iface) = (
            invalid_inhibitor.clone(),
            no_reply.clone(),
            unknown_download_iface.clone(),
        );
        let (sleeping, handles, bad) = (sleep.clone(), downloads.clone(), invalid.clone());
        connection.start_receive(
            MatchRule::new_method_call(),
            Box::new(move |m, c| {
                let member = m.member().map(|s| s.to_string()).unwrap_or_default();
                let reply = match member.as_str() {
                    "GetUnit" => m.method_return().append1(dbus::Path::from(
                        "/org/freedesktop/systemd1/unit/jupiter_2dfan_2dcontrol_2eservice",
                    )),
                    "GetAll" => {
                        let mut values = PropMap::new();
                        if !bad.load(Ordering::Acquire) {
                            values.insert(
                                "ActiveState".into(),
                                Variant(Box::new(if service_active.load(Ordering::Acquire) {
                                    "active".to_string()
                                } else {
                                    "inactive".to_string()
                                })),
                            );
                            values.insert(
                                "SubState".into(),
                                Variant(Box::new(if service_active.load(Ordering::Acquire) {
                                    "running".to_string()
                                } else {
                                    "dead".to_string()
                                })),
                            );
                            values.insert(
                                "Job".into(),
                                Variant(Box::new((
                                    service_job.load(Ordering::Acquire),
                                    dbus::Path::from("/"),
                                ))),
                            );
                            values.insert("InvocationID".into(), Variant(Box::new(vec![1u8, 2u8])));
                        }
                        m.method_return().append1(values)
                    }
                    "Inhibit" if bad_fd.load(Ordering::Acquire) => m.method_return().append1(42u32),
                    "Inhibit" => {
                        let fd = unsafe {
                            OwnedFd::new(fs::File::open("/dev/null").unwrap().into_raw_fd())
                        };
                        m.method_return().append1(fd)
                    }
                    "Get" => m
                        .method_return()
                        .append1(Variant(sleeping.load(Ordering::Acquire))),
                    "ListDownloadModeHandles" if silent.load(Ordering::Acquire) => return true,
                    "ListDownloadModeHandles" if no_iface.load(Ordering::Acquire) => {
                        dbus::Message::error(
                            &m,
                            &"org.freedesktop.DBus.Error.UnknownInterface".into(),
                            c"LowPowerMode1 unavailable",
                        )
                    }
                    "ListDownloadModeHandles" => {
                        if bad.load(Ordering::Acquire) {
                            m.method_return().append1(7u32)
                        } else {
                            m.method_return()
                                .append1(if handles.load(Ordering::Acquire) {
                                    vec!["fixture-download".to_string()]
                                } else {
                                    vec![]
                                })
                        }
                    }
                    _ => m.method_return(),
                };
                c.send(reply).unwrap();
                true
            }),
        );
        let done = stop.clone();
        let sleeping = sleep.clone();
        let thread = thread::spawn(move || {
            let mut sent = false;
            while !done.load(Ordering::Acquire) {
                connection.process(Duration::from_millis(10)).unwrap();
                if sleeping.load(Ordering::Acquire) && !sent {
                    connection
                        .send(
                            dbus::Message::new_signal(
                                "/org/freedesktop/login1",
                                "org.freedesktop.login1.Manager",
                                "PrepareForSleep",
                            )
                            .unwrap()
                            .append1(true),
                        )
                        .unwrap();
                    connection.channel().flush();
                    sent = true;
                }
            }
        });
        Self {
            root,
            daemon,
            stop,
            sleep,
            downloads,
            invalid,
            invalid_inhibitor,
            no_reply,
            unknown_download_iface,
            active,
            job,
            thread: Some(thread),
            address,
        }
    }
    fn connect(&self, monitor: bool) -> BusSystem {
        BusSystem::with_bus(
            SyncConnection::new_address(&self.address).unwrap(),
            &self.root.join("user"),
            monitor,
        )
        .unwrap()
    }
}
impl Drop for Peer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(t) = self.thread.take() {
            t.join().unwrap();
        }
        let _ = self.daemon.kill();
        self.daemon.wait().unwrap();
        fs::remove_dir_all(&self.root).unwrap();
    }
}
#[test]
fn real_dbus_service_downloads_fd_inhibitor_and_sleep_signal() {
    let peer = Peer::start();
    let mut system = peer.connect(true);
    let state = system.service().unwrap();
    assert_eq!(
        (
            state.active.as_str(),
            state.sub.as_str(),
            state.job,
            state.invocation.as_str()
        ),
        ("active", "running", 0, "0102")
    );
    assert!(!system.downloads().unwrap());
    assert!(!system.sleeping().unwrap());
    peer.downloads.store(true, Ordering::Release);
    assert!(system.downloads().unwrap());
    peer.sleep.store(true, Ordering::Release);
    let until = Instant::now() + Duration::from_secs(2);
    while !system.sleeping().unwrap() {
        assert!(Instant::now() < until);
        thread::sleep(Duration::from_millis(10));
    }
    assert!(system.set_service(true).is_err());
}
#[test]
fn real_dbus_missing_properties_bad_download_reply_and_no_user_bus_fail_closed() {
    let peer = Peer::start();
    let mut system = peer.connect(false);
    peer.invalid.store(true, Ordering::Release);
    assert!(system.service().is_err());
    assert!(system.downloads().is_err());
    let bus = SyncConnection::new_address(&peer.address).unwrap();
    assert!(BusSystem::with_bus(bus, &peer.root.join("missing-users"), false).is_err());
}
#[test]
fn real_dbus_initial_preparing_for_sleep_is_observed_without_signal_monitor() {
    let peer = Peer::start();
    peer.sleep.store(true, Ordering::Release);
    let mut system = peer.connect(false);
    assert!(system.sleeping().unwrap());
}
#[test]
fn real_dbus_multiple_steam_owners_and_invalid_inhibitor_fail_closed() {
    let first = Peer::start();
    let second = Peer::start();
    std::os::unix::fs::symlink(second.root.join("user/1000"), first.root.join("user/1001"))
        .unwrap();
    let bus = SyncConnection::new_address(&first.address).unwrap();
    assert!(
        BusSystem::with_bus(bus, &first.root.join("user"), false)
            .err()
            .unwrap()
            .message
            .contains("Multiple")
    );
    fs::remove_file(first.root.join("user/1001")).unwrap();
    first.invalid_inhibitor.store(true, Ordering::Release);
    let bus = SyncConnection::new_address(&first.address).unwrap();
    assert!(BusSystem::with_bus(bus, &first.root.join("user"), true).is_err());
}
#[test]
fn real_dbus_no_reply_is_bounded_and_identity_and_inhibitor_are_released() {
    fn identity() -> (u32, u32, u32) {
        let (mut r, mut e, mut s) = (0, 0, 0);
        assert_eq!(unsafe { libc::getresuid(&mut r, &mut e, &mut s) }, 0);
        (r, e, s)
    }
    let peer = Peer::start();
    let before = identity();
    let fd_count = fs::read_dir("/proc/self/fd").unwrap().count();
    let mut system = peer.connect(true);
    assert_eq!(identity(), before);
    peer.no_reply.store(true, Ordering::Release);
    let began = Instant::now();
    assert!(system.downloads().is_err());
    assert!(began.elapsed() < Duration::from_secs(4));
    drop(system);
    assert_eq!(identity(), before);
    assert_eq!(fs::read_dir("/proc/self/fd").unwrap().count(), fd_count);
}
#[test]
fn real_dbus_legacy_steamos_without_manager_or_low_power_interface_defaults_downloads_false() {
    let legacy = Peer::start_with_manager(false);
    let mut legacy_system = legacy.connect(false);
    assert_eq!(legacy_system.service().unwrap().active, "active");
    assert!(!legacy_system.downloads().unwrap());

    let older_manager = Peer::start();
    older_manager
        .unknown_download_iface
        .store(true, Ordering::Release);
    let mut older_system = older_manager.connect(false);
    assert!(!older_system.downloads().unwrap());
}
