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
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
struct Peer {
    root: PathBuf,
    daemon: Child,
    stop: Arc<AtomicBool>,
    sleep: Arc<AtomicBool>,
    downloads: Arc<AtomicBool>,
    invalid: Arc<AtomicBool>,
    thread: Option<thread::JoinHandle<()>>,
    address: String,
}
impl Peer {
    fn start() -> Self {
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
        for name in [
            "org.freedesktop.systemd1",
            "org.freedesktop.login1",
            "com.steampowered.SteamOSManager1",
        ] {
            connection.request_name(name, false, true, false).unwrap();
        }
        let stop = Arc::new(AtomicBool::new(false));
        let sleep = Arc::new(AtomicBool::new(false));
        let downloads = Arc::new(AtomicBool::new(false));
        let invalid = Arc::new(AtomicBool::new(false));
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
                                Variant(Box::new("active".to_string())),
                            );
                            values.insert(
                                "SubState".into(),
                                Variant(Box::new("running".to_string())),
                            );
                            values.insert(
                                "Job".into(),
                                Variant(Box::new((0u32, dbus::Path::from("/")))),
                            );
                            values.insert("InvocationID".into(), Variant(Box::new(vec![1u8, 2u8])));
                        }
                        m.method_return().append1(values)
                    }
                    "Inhibit" => {
                        let fd = unsafe {
                            OwnedFd::new(fs::File::open("/dev/null").unwrap().into_raw_fd())
                        };
                        m.method_return().append1(fd)
                    }
                    "Get" => m
                        .method_return()
                        .append1(Variant(sleeping.load(Ordering::Acquire))),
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
