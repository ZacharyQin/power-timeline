use crate::{
    engine::{Config, Engine},
    ha_bridge::{
        HaBridgeService, HaGameActivity, HaMqttConfig, HaTelemetryFrame, SETTINGS_FILENAME,
        build_discovery_messages, build_state_payload, format_iso8601_utc, game_discovery_topics,
        merge_config, query_game_activity, sanitize_node_id,
    },
    mqtt,
    storage::SCHEMA,
    util,
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{
    fs,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    os::unix::fs::PermissionsExt,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

struct TempDir(PathBuf);
impl TempDir {
    fn new(prefix: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("{prefix}-{}", util::uuid().unwrap()));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[derive(Clone, Debug)]
struct RecordedConnect {
    client_id: String,
    username: Option<String>,
    password: Option<String>,
    will_topic: Option<String>,
    will_payload: Option<String>,
    will_retain: bool,
}

#[derive(Clone, Debug)]
struct RecordedPublish {
    topic: String,
    payload: Vec<u8>,
    qos1: bool,
    retain: bool,
}

#[derive(Default)]
struct BrokerLog {
    connects: Vec<RecordedConnect>,
    publishes: Vec<RecordedPublish>,
    pings: usize,
    disconnects: usize,
}

struct MockBroker {
    port: u16,
    log: Arc<Mutex<BrokerLog>>,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl MockBroker {
    fn start(expected_user: Option<&str>, expected_pass: Option<&str>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let log = Arc::new(Mutex::new(BrokerLog::default()));
        let stop = Arc::new(AtomicBool::new(false));
        let exp_u = expected_user.map(String::from);
        let exp_p = expected_pass.map(String::from);
        let log_bg = log.clone();
        let stop_bg = stop.clone();

        let handle = thread::spawn(move || {
            let mut clients = Vec::new();
            while !stop_bg.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        let log_c = log_bg.clone();
                        let stop_c = stop_bg.clone();
                        let u = exp_u.clone();
                        let p = exp_p.clone();
                        clients.push(thread::spawn(move || {
                            handle_client(stream, log_c, stop_c, u.as_deref(), p.as_deref());
                        }));
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
            for c in clients {
                let _ = c.join();
            }
        });

        Self {
            port,
            log,
            stop,
            handle: Some(handle),
        }
    }

    fn wait_for(&self, timeout: Duration, predicate: impl Fn(&BrokerLog) -> bool) -> bool {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if let Ok(g) = self.log.lock() {
                if predicate(&g) {
                    return true;
                }
            }
            thread::sleep(Duration::from_millis(15));
        }
        false
    }
}

impl Drop for MockBroker {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

fn read_u16(buf: &[u8], pos: &mut usize) -> Option<u16> {
    if *pos + 2 > buf.len() {
        return None;
    }
    let v = u16::from_be_bytes([buf[*pos], buf[*pos + 1]]);
    *pos += 2;
    Some(v)
}

fn read_str(buf: &[u8], pos: &mut usize) -> Option<String> {
    let len = read_u16(buf, pos)? as usize;
    if *pos + len > buf.len() {
        return None;
    }
    let s = String::from_utf8_lossy(&buf[*pos..*pos + len]).to_string();
    *pos += len;
    Some(s)
}

fn handle_client(
    mut stream: TcpStream,
    log: Arc<Mutex<BrokerLog>>,
    stop: Arc<AtomicBool>,
    expected_user: Option<&str>,
    expected_pass: Option<&str>,
) {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_millis(200)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));

    while !stop.load(Ordering::Acquire) {
        let mut first = [0u8; 1];
        match stream.read_exact(&mut first) {
            Ok(()) => {}
            Err(e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                continue;
            }
            Err(_) => break,
        }
        let Ok(len) = mqtt::decode_remaining_length(&mut stream) else {
            break;
        };
        let mut body = vec![0u8; len];
        if len > 0 && stream.read_exact(&mut body).is_err() {
            break;
        }
        let pkt_type = first[0] & 0xF0;
        match pkt_type {
            0x10 => {
                // CONNECT
                let mut pos = 0;
                let _proto = read_str(&body, &mut pos);
                if pos + 4 > body.len() {
                    break;
                }
                let _level = body[pos];
                let flags = body[pos + 1];
                pos += 4; // level + flags + keepalive
                let client_id = read_str(&body, &mut pos).unwrap_or_default();
                let will_flag = (flags & 0x04) != 0;
                let will_retain = (flags & 0x20) != 0;
                let (will_topic, will_payload) = if will_flag {
                    (read_str(&body, &mut pos), read_str(&body, &mut pos))
                } else {
                    (None, None)
                };
                let username = if (flags & 0x80) != 0 {
                    read_str(&body, &mut pos)
                } else {
                    None
                };
                let password = if (flags & 0x40) != 0 {
                    read_str(&body, &mut pos)
                } else {
                    None
                };

                let auth_ok = expected_user.is_none_or(|eu| username.as_deref() == Some(eu))
                    && expected_pass.is_none_or(|ep| password.as_deref() == Some(ep));

                if let Ok(mut g) = log.lock() {
                    g.connects.push(RecordedConnect {
                        client_id,
                        username,
                        password,
                        will_topic,
                        will_payload,
                        will_retain,
                    });
                }

                let code = if auth_ok { 0x00 } else { 0x04 };
                if stream.write_all(&[0x20, 0x02, 0x00, code]).is_err() {
                    break;
                }
                let _ = stream.flush();
                if !auth_ok {
                    break;
                }
            }
            0x30 => {
                // PUBLISH
                let qos = (first[0] >> 1) & 0x03;
                let retain = (first[0] & 0x01) != 0;
                let mut pos = 0;
                let Some(topic) = read_str(&body, &mut pos) else {
                    break;
                };
                let pid = if qos > 0 {
                    let Some(id) = read_u16(&body, &mut pos) else {
                        break;
                    };
                    Some(id)
                } else {
                    None
                };
                let payload = body[pos..].to_vec();
                if let Ok(mut g) = log.lock() {
                    g.publishes.push(RecordedPublish {
                        topic,
                        payload,
                        qos1: qos == 1,
                        retain,
                    });
                }
                if let Some(id) = pid {
                    let bytes = id.to_be_bytes();
                    let _ = stream.write_all(&[0x40, 0x02, bytes[0], bytes[1]]);
                    let _ = stream.flush();
                }
            }
            0xC0 => {
                if let Ok(mut g) = log.lock() {
                    g.pings += 1;
                }
                let _ = stream.write_all(&[0xD0, 0x00]);
                let _ = stream.flush();
            }
            0xE0 => {
                if let Ok(mut g) = log.lock() {
                    g.disconnects += 1;
                }
                break;
            }
            _ => {}
        }
    }
}

fn sample_frame(ts: f64, bat: f64, charging: bool, game: Option<HaGameActivity>) -> HaTelemetryFrame {
    HaTelemetryFrame {
        timestamp: ts,
        battery_percent: Some(bat),
        charging,
        external_power: charging,
        battery_state: if charging {
            "Charging".into()
        } else {
            "Discharging".into()
        },
        battery_w: Some(if charging { 18.456 } else { 11.234 }),
        system_w: if charging { None } else { Some(11.234) },
        apu_w: Some(7.891),
        chip_c: Some(58.44),
        battery_c: Some(34.21),
        wireless_c: Some(41.67),
        ssd_c: Some(43.12),
        battery_health_percent: Some(98.45),
        game_activity: game,
    }
}

#[test]
fn iso8601_and_node_sanitization_are_exact() {
    assert_eq!(format_iso8601_utc(0.0), "1970-01-01T00:00:00Z");
    assert_eq!(format_iso8601_utc(1_734_096_000.9), "2024-12-13T13:20:00Z");
    assert_eq!(sanitize_node_id("Steam Deck #1!"), "steam_deck__1");
    assert_eq!(sanitize_node_id("   "), "steamdeck");
}

#[test]
fn config_validation_and_password_privacy_are_enforced() {
    let base = HaMqttConfig::default();
    assert!(!base.enabled);
    assert_eq!(base.entity_count(), 14);
    assert!(merge_config(&base, &json!({"enabled": true, "host": ""}), false).is_err());
    assert!(merge_config(&base, &json!({"host": "192.168.1.2/bad"}), false).is_err());
    assert!(merge_config(&base, &json!({"port": 0}), false).is_err());
    assert!(merge_config(&base, &json!({"interval_seconds": 2}), false).is_err());
    assert!(merge_config(&base, &json!({"discovery_prefix": "ha/#"}), false).is_err());
    assert!(merge_config(&base, &json!({"base_topic": "pt/+"}), false).is_err());
    assert!(merge_config(&base, &json!({"device_name": "   "}), false).is_err());

    let updated = merge_config(
        &base,
        &json!({
            "enabled": false,
            "host": "192.168.233.180",
            "port": 1883,
            "username": "deck",
            "password": "my-secret-password",
            "interval_seconds": 15,
            "device_name": "Deck OLED",
            "share_game_activity": true,
        }),
        false,
    )
    .unwrap();
    assert_eq!(updated.password, "my-secret-password");
    assert_eq!(updated.entity_count(), 20);
    let public = updated.public_json();
    assert!(public.get("password").is_none());
    assert_eq!(public["has_password"], true);

    // Empty password keeps existing password
    let kept = merge_config(&updated, &json!({"password": ""}), false).unwrap();
    assert_eq!(kept.password, "my-secret-password");

    // clear_password wipes it
    let cleared = merge_config(&updated, &json!({"clear_password": true}), false).unwrap();
    assert!(cleared.password.is_empty());
    assert_eq!(cleared.public_json()["has_password"], false);
}

#[test]
fn discovery_and_state_payloads_match_ha_contracts_and_privacy() {
    let mut cfg = HaMqttConfig {
        enabled: true,
        host: "192.168.233.180".into(),
        device_id: "deck_oled".into(),
        device_name: "Steam Deck OLED".into(),
        interval_seconds: 30,
        share_game_activity: false,
        ..HaMqttConfig::default()
    };

    let msgs = build_discovery_messages(&cfg);
    assert_eq!(msgs.len(), 14);
    let (power_topic, power_cfg) = &msgs[0];
    assert_eq!(power_topic, "homeassistant/binary_sensor/deck_oled/power_state/config");
    assert_eq!(power_cfg["device_class"], "running");
    assert_eq!(power_cfg["state_topic"], "power_timeline/deck_oled/status");
    assert_eq!(power_cfg["payload_on"], "online");
    assert_eq!(power_cfg["payload_off"], "offline");
    assert!(power_cfg.get("availability_topic").is_none());
    assert!(power_cfg.get("expire_after").is_none());

    // Telemetry entities have availability_topic and expire_after
    for (_, payload) in &msgs[1..] {
        assert_eq!(payload["availability_topic"], "power_timeline/deck_oled/status");
        assert_eq!(payload["expire_after"], 90);
        assert_eq!(payload["device"]["name"], "Steam Deck OLED");
    }

    // Privacy off strips game activity even if present on frame
    let frame = sample_frame(
        1_734_096_000.0,
        82.34,
        false,
        Some(HaGameActivity {
            in_game: true,
            current_game: Some("Hades II".into()),
            current_game_duration_min: 42.5,
            last_game: Some("Hades II".into()),
            last_game_duration_min: Some(42.5),
            today_game_duration_min: 95.2,
        }),
    );
    let state_private = build_state_payload(&frame, false);
    assert!(state_private.get("in_game").is_none());
    assert!(state_private.get("current_game").is_none());
    assert!(state_private.get("today_game_duration_min").is_none());
    assert_eq!(state_private["battery_percent"], 82.3);
    assert_eq!(state_private["system_w"], 11.23);

    // Privacy on exposes all 6 game entities and fields
    cfg.share_game_activity = true;
    assert_eq!(build_discovery_messages(&cfg).len(), 20);
    assert_eq!(game_discovery_topics(&cfg).len(), 6);
    let state_shared = build_state_payload(&frame, true);
    assert_eq!(state_shared["in_game"], true);
    assert_eq!(state_shared["current_game"], "Hades II");
    assert_eq!(state_shared["current_game_duration_min"], 42.5);
    assert_eq!(state_shared["last_game"], "Hades II");
    assert_eq!(state_shared["last_game_duration_min"], 42.5);
    assert_eq!(state_shared["today_game_duration_min"], 95.2);
}

#[test]
fn query_game_activity_computes_current_last_and_today_durations() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(SCHEMA).unwrap();
    let now = crate::ha_bridge::local_day_start(util::now()) + 43_200.0;
    db.execute("INSERT INTO games VALUES('steam:1', 'Hades II')", []).unwrap();
    db.execute("INSERT INTO games VALUES('steam:2', 'Balatro')", []).unwrap();
    // Ended session 2 hours ago (30 min duration)
    db.execute(
        "INSERT INTO sessions VALUES('s1','steam:2',?,?,?,'ended',0,90.0,80.0,NULL,NULL)",
        rusqlite::params![now - 3600.0, now - 1800.0, now - 1800.0],
    )
    .unwrap();
    // Active session started 15 min ago
    db.execute(
        "INSERT INTO sessions VALUES('s2','steam:1',?,?,NULL,'active',0,80.0,70.0,NULL,NULL)",
        rusqlite::params![now - 900.0, now - 5.0],
    )
    .unwrap();

    let act = query_game_activity(&db, now).unwrap();
    assert!(act.in_game);
    assert_eq!(act.current_game.as_deref(), Some("Hades II"));
    assert!((act.current_game_duration_min - 15.0).abs() <= 0.2);
    assert_eq!(act.last_game.as_deref(), Some("Hades II"));
    assert!(act.last_game_duration_min.unwrap() >= 14.8);
    // Today total should include at least the 15 min active session (and 45 min if not crossing midnight)
    assert!(act.today_game_duration_min >= 14.8);
}

#[test]
fn mock_broker_end_to_end_discovery_privacy_toggle_and_graceful_offline() {
    let dir = TempDir::new("pt-ha-e2e");
    let runtime = dir.0.join("data");
    let settings = dir.0.join("settings");
    fs::create_dir_all(&runtime).unwrap();
    fs::create_dir_all(&settings).unwrap();

    let broker = MockBroker::start(Some("deck"), Some("secret123"));
    let service = HaBridgeService::new(&runtime, Some(&settings));

    // Default disabled: zero connections
    assert!(!service.is_enabled());
    assert_eq!(service.status()["state"], "disabled");
    thread::sleep(Duration::from_millis(50));
    assert!(broker.log.lock().unwrap().connects.is_empty());

    // Test connection with bad password fails cleanly without publishing
    let bad = service
        .test_connection_config(&json!({
            "host": "127.0.0.1",
            "port": broker.port,
            "username": "deck",
            "password": "wrong",
        }))
        .unwrap();
    assert_eq!(bad["ok"], false);
    assert!(bad["error"].as_str().unwrap().contains("username or password"));
    assert!(broker.log.lock().unwrap().publishes.is_empty());

    // Test connection with valid credentials succeeds cleanly without publishing
    let ok = service
        .test_connection_config(&json!({
            "host": "127.0.0.1",
            "port": broker.port,
            "username": "deck",
            "password": "secret123",
        }))
        .unwrap();
    assert_eq!(ok["ok"], true);
    assert!(broker.log.lock().unwrap().publishes.is_empty());

    // Enable live bridge (privacy off)
    service
        .update_config(&json!({
            "enabled": true,
            "host": "127.0.0.1",
            "port": broker.port,
            "username": "deck",
            "password": "secret123",
            "device_id": "test_deck",
            "interval_seconds": 30,
            "share_game_activity": false,
        }))
        .unwrap();

    // Verify 0o600 permissions on ha_mqtt.json
    let mode = fs::metadata(settings.join(SETTINGS_FILENAME))
        .unwrap()
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(mode, 0o600);

    // Wait for 14 discovery + 1 online status
    assert!(broker.wait_for(Duration::from_secs(3), |l| {
        l.publishes
            .iter()
            .any(|p| p.topic == "power_timeline/test_deck/status" && p.payload == b"online" && p.retain)
    }));
    {
        let log = broker.log.lock().unwrap();
        let conn = log.connects.last().unwrap();
        assert_eq!(conn.client_id, "pt_test_deck");
        assert_eq!(conn.username.as_deref(), Some("deck"));
        assert_eq!(conn.password.as_deref(), Some("secret123"));
        assert_eq!(conn.will_topic.as_deref(), Some("power_timeline/test_deck/status"));
        assert_eq!(conn.will_payload.as_deref(), Some("offline"));
        assert!(conn.will_retain);
        let disc_count = log
            .publishes
            .iter()
            .filter(|p| p.topic.starts_with("homeassistant/") && p.retain && p.qos1 && !p.payload.is_empty())
            .count();
        assert_eq!(disc_count, 14);
    }

    // Observe sample -> state published (non-retained, no game fields)
    service.observe(sample_frame(1_734_096_000.0, 77.5, false, None), false);
    assert!(broker.wait_for(Duration::from_secs(2), |l| {
        l.publishes
            .iter()
            .any(|p| p.topic == "power_timeline/test_deck/state" && !p.retain)
    }));
    {
        let log = broker.log.lock().unwrap();
        let last_state = log
            .publishes
            .iter()
            .rev()
            .find(|p| p.topic == "power_timeline/test_deck/state")
            .unwrap();
        let body: Value = serde_json::from_slice(&last_state.payload).unwrap();
        assert_eq!(body["battery_percent"], 77.5);
        assert!(body.get("current_game").is_none());
    }

    // Enable share_game_activity in-place -> 6 game discovery messages + game payload
    service
        .update_config(&json!({"share_game_activity": true}))
        .unwrap();
    service.observe(
        sample_frame(
            1_734_096_005.0,
            77.0,
            false,
            Some(HaGameActivity {
                in_game: true,
                current_game: Some("Elden Ring".into()),
                current_game_duration_min: 12.0,
                last_game: Some("Elden Ring".into()),
                last_game_duration_min: Some(12.0),
                today_game_duration_min: 60.0,
            }),
        ),
        true,
    );
    assert!(broker.wait_for(Duration::from_secs(2), |l| {
        l.publishes
            .iter()
            .any(|p| p.topic == "homeassistant/sensor/test_deck/current_game/config" && !p.payload.is_empty())
            && l.publishes.iter().any(|p| {
                p.topic == "power_timeline/test_deck/state"
                    && serde_json::from_slice::<Value>(&p.payload)
                        .ok()
                        .is_some_and(|v| v["current_game"] == "Elden Ring")
            })
    }));

    // Disable share_game_activity -> clears 6 game discovery topics with empty retained payload!
    service
        .update_config(&json!({"share_game_activity": false}))
        .unwrap();
    assert!(broker.wait_for(Duration::from_secs(2), |l| {
        l.publishes.iter().any(|p| {
            p.topic == "homeassistant/sensor/test_deck/current_game/config"
                && p.retain
                && p.payload.is_empty()
        })
    }));

    // Close publishes retained "offline" and clean DISCONNECT
    service.close();
    assert!(broker.wait_for(Duration::from_secs(2), |l| {
        l.publishes
            .iter()
            .any(|p| p.topic == "power_timeline/test_deck/status" && p.payload == b"offline" && p.retain)
            && l.disconnects >= 1
    }));
}

#[test]
fn engine_tick_publishes_to_ha_and_clear_settings_resets_bridge() {
    let dir = TempDir::new("pt-ha-engine");
    let runtime = dir.0.join("data");
    let settings = dir.0.join("settings");
    let sys = dir.0.join("sys");
    let proc_root = dir.0.join("proc");
    let steam = dir.0.join("steam");
    let plugin = dir.0.join("plugin");
    for d in [&runtime, &settings, &sys, &proc_root, &steam, &plugin] {
        fs::create_dir_all(d).unwrap();
    }
    let ac = sys.join("class/power_supply/AC");
    fs::create_dir_all(&ac).unwrap();
    fs::write(ac.join("type"), "Mains\n").unwrap();
    fs::write(ac.join("online"), "0\n").unwrap();
    let bat = sys.join("class/power_supply/BAT1");
    fs::create_dir_all(&bat).unwrap();
    fs::write(bat.join("type"), "Battery\n").unwrap();
    fs::write(bat.join("capacity"), "85\n").unwrap();
    fs::write(bat.join("status"), "Discharging\n").unwrap();
    fs::write(bat.join("voltage_now"), "8000000\n").unwrap();
    fs::write(bat.join("current_now"), "1500000\n").unwrap();
    fs::write(bat.join("charge_full"), "5100000\n").unwrap();
    fs::write(bat.join("charge_full_design"), "5200000\n").unwrap();

    let broker = MockBroker::start(None, None);
    let mut engine = Engine::new(Config {
        runtime: runtime.clone(),
        settings: Some(settings.clone()),
        sys_root: sys,
        proc_root,
        steam_root: steam,
        plugin_root: plugin,
        fan_directory: dir.0.join("fan"),
        clock_file: None,
        manual: true,
        max_bytes: 16 * 1024 * 1024,
    })
    .unwrap();

    assert_eq!(engine.call("get_ha_mqtt_status", &json!({})).unwrap()["state"], "disabled");

    engine
        .call(
            "set_ha_mqtt_config",
            &json!({
                "enabled": true,
                "host": "127.0.0.1",
                "port": broker.port,
                "device_id": "eng_deck",
                "interval_seconds": 30,
                "share_game_activity": false,
            }),
        )
        .unwrap();

    engine.tick().unwrap();

    assert!(broker.wait_for(Duration::from_secs(3), |l| {
        l.publishes.iter().any(|p| {
            p.topic == "power_timeline/eng_deck/state"
                && serde_json::from_slice::<Value>(&p.payload)
                    .ok()
                    .is_some_and(|v| v["battery_percent"] == 85.0 && v["system_w"] == 12.0)
        })
    }));

    // Clearing "settings" removes ha_mqtt.json and resets HA bridge to disabled + offline
    let op_id = util::uuid().unwrap();
    let cleared = engine
        .call(
            "clear_storage",
            &json!({"category": "settings", "confirmed": true, "operation_id": op_id}),
        )
        .unwrap();
    assert_eq!(cleared["state"], "completed");
    assert!(!settings.join(SETTINGS_FILENAME).exists());
    assert_eq!(engine.call("get_ha_mqtt_status", &json!({})).unwrap()["state"], "disabled");
    assert!(broker.wait_for(Duration::from_secs(2), |l| {
        l.publishes
            .iter()
            .any(|p| p.topic == "power_timeline/eng_deck/status" && p.payload == b"offline" && p.retain)
    }));

    engine.close().unwrap();
}

#[test]
fn mqtt_ping_and_persisted_reload_and_symlink_rejection_work() {
    let dir = TempDir::new("pt-ha-extra");
    let runtime = dir.0.join("data");
    let settings = dir.0.join("settings");
    fs::create_dir_all(&runtime).unwrap();
    fs::create_dir_all(&settings).unwrap();

    let broker = MockBroker::start(None, None);

    // Direct ping roundtrip
    let mut client = mqtt::MqttClient::connect(
        &mqtt::ConnectParams {
            host: "127.0.0.1".into(),
            port: broker.port,
            client_id: "pt-ping".into(),
            username: None,
            password: None,
            keep_alive: 30,
            will: None,
        },
        Duration::from_secs(2),
        Duration::from_secs(2),
    )
    .unwrap();
    client.ping().unwrap();
    client.disconnect();
    assert!(broker.wait_for(Duration::from_secs(1), |l| l.pings >= 1 && l.disconnects >= 1));

    // Persist config and verify fresh service instance reloads and connects automatically
    let first = HaBridgeService::new(&runtime, Some(&settings));
    first
        .update_config(&json!({
            "enabled": true,
            "host": "127.0.0.1",
            "port": broker.port,
            "device_id": "reload_deck",
            "device_name": "Deck Reload",
            "interval_seconds": 15,
            "share_game_activity": true,
        }))
        .unwrap();
    first.close();

    let reloaded = HaBridgeService::new(&runtime, Some(&settings));
    assert!(reloaded.is_enabled());
    assert!(reloaded.is_game_activity_enabled());
    assert_eq!(reloaded.status()["config"]["device_name"], "Deck Reload");
    assert_eq!(reloaded.status()["entity_count"], 20);
    assert!(broker.wait_for(Duration::from_secs(2), |l| {
        l.publishes.iter().any(|p| {
            p.topic == "power_timeline/reload_deck/status" && p.payload == b"online" && p.retain
        })
    }));

    // Unreachable test_connection reports structured error without crashing
    let dead = reloaded
        .test_connection_config(&json!({"host": "127.0.0.1", "port": 1}))
        .unwrap();
    assert_eq!(dead["ok"], false);
    assert!(dead["error"].as_str().is_some_and(|s| !s.is_empty()));
    reloaded.close();

    // Symlinked ha_mqtt.json is rejected on update
    let sym_dir = TempDir::new("pt-ha-sym");
    let sym_settings = sym_dir.0.join("settings");
    fs::create_dir_all(&sym_settings).unwrap();
    let target = sym_dir.0.join("elsewhere.json");
    fs::write(&target, b"{}").unwrap();
    std::os::unix::fs::symlink(&target, sym_settings.join(SETTINGS_FILENAME)).unwrap();
    let sym_service = HaBridgeService::new(&sym_dir.0, Some(&sym_settings));
    assert!(sym_service.update_config(&json!({"enabled": false})).is_err());
}

#[test]
fn background_batched_mode_publishes_live_memory_game_activity_and_resets_on_history_clear() {
    let dir = TempDir::new("pt-ha-batched");
    let runtime = dir.0.join("data");
    let settings = dir.0.join("settings");
    let sys = dir.0.join("sys");
    let proc_root = dir.0.join("proc");
    let steam = dir.0.join("steam");
    let plugin = dir.0.join("plugin");
    let clock_file = dir.0.join("clock.json");
    for d in [&runtime, &settings, &sys, &proc_root, &steam, &plugin] {
        fs::create_dir_all(d).unwrap();
    }
    fs::write(proc_root.join("stat"), "cpu 100 0 0 0 0 0 0 0
").unwrap();
    let apps = steam.join("steamapps");
    fs::create_dir_all(&apps).unwrap();
    fs::write(
        apps.join("appmanifest_1145350.acf"),
        r#""AppState"
{
	"appid"	"1145350"
	"name"	"Hades II"
}
"#,
    )
    .unwrap();

    let ac = sys.join("class/power_supply/AC");
    fs::create_dir_all(&ac).unwrap();
    fs::write(ac.join("type"), "Mains
").unwrap();
    fs::write(ac.join("online"), "0
").unwrap();
    let bat = sys.join("class/power_supply/BAT1");
    fs::create_dir_all(&bat).unwrap();
    fs::write(bat.join("type"), "Battery
").unwrap();
    fs::write(bat.join("capacity"), "80
").unwrap();
    fs::write(bat.join("status"), "Discharging
").unwrap();
    fs::write(bat.join("voltage_now"), "8000000
").unwrap();
    fs::write(bat.join("current_now"), "1500000
").unwrap();
    fs::write(bat.join("charge_full"), "5000000
").unwrap();
    fs::write(bat.join("charge_full_design"), "5000000
").unwrap();

    let base_ts = 1_734_100_000.0;
    let set_clock = |offset: f64| {
        fs::write(
            &clock_file,
            serde_json::to_vec(&json!({
                "timestamp": base_ts + offset,
                "monotonic": 100.0 + offset,
                "boottime": 100.0 + offset,
            }))
            .unwrap(),
        )
        .unwrap();
    };
    set_clock(0.0);

    let broker = MockBroker::start(None, None);
    let mut engine = Engine::new(Config {
        runtime: runtime.clone(),
        settings: Some(settings.clone()),
        sys_root: sys,
        proc_root: proc_root.clone(),
        steam_root: steam,
        plugin_root: plugin,
        fan_directory: dir.0.join("fan"),
        clock_file: Some(clock_file.clone()),
        manual: true,
        max_bytes: 16 * 1024 * 1024,
    })
    .unwrap();
    // Enable background mode: 30s batching + UI inactive (0 UI leases!)
    engine.set_background_mode(true);
    assert!(!engine.is_ui_active());

    engine
        .call(
            "set_ha_mqtt_config",
            &json!({
                "enabled": true,
                "host": "127.0.0.1",
                "port": broker.port,
                "device_id": "batch_deck",
                "interval_seconds": 5,
                "share_game_activity": true,
            }),
        )
        .unwrap();

    // Wait for initial online status
    assert!(broker.wait_for(Duration::from_secs(3), |l| {
        l.publishes
            .iter()
            .any(|p| p.topic == "power_timeline/batch_deck/status" && p.payload == b"online")
    }));

    // Spawn Hades II process at t=1.0, then advance to t=61.0 (within 30s batch after start flush!)
    let pid_dir = proc_root.join("4242");
    fs::create_dir_all(pid_dir.join("fd")).unwrap();
    let mut fields = vec!["0"; 22];
    fields[0] = "S";
    fields[11] = "50";
    fields[12] = "20";
    fields[19] = "12345";
    fs::write(
        pid_dir.join("stat"),
        format!("4242 (hades2.exe) {}", fields.join(" ")),
    )
    .unwrap();
    fs::write(
        pid_dir.join("environ"),
        "SteamAppId=1145350 SteamGameId=1145350 ",
    )
    .unwrap();

    set_clock(1.0);
    engine.tick().unwrap();
    // UI is inactive, so snapshot_changed must NOT be emitted
    assert!(
        engine
            .take_events()
            .iter()
            .all(|(k, _)| k != "snapshot_changed")
    );

    // Step 1Hz for 18s (< 30s batch window, no sampling_gap discontinuity -> stays unflushed in RAM!)
    for sec in 2..=18 {
        set_clock(sec as f64);
        engine.tick().unwrap();
    }
    // Wait past the 5s HA report interval so the next non-urgent tick triggers state publish
    thread::sleep(Duration::from_millis(5200));
    set_clock(19.0);
    engine.tick().unwrap();
    assert!(engine.recorder.has_pending(), "frame must remain buffered in 30s batch");

    // Force urgent via supply state or check latest published game duration from live RAM
    assert!(broker.wait_for(Duration::from_secs(6), |l| {
        l.publishes.iter().any(|p| {
            p.topic == "power_timeline/batch_deck/state"
                && serde_json::from_slice::<Value>(&p.payload).ok().is_some_and(|v| {
                    v["in_game"] == true
                        && v["current_game"] == "Hades II"
                        && v["battery_health_percent"] == 100.0
                        && v["current_game_duration_min"].as_f64().unwrap_or(0.0) >= 0.3
                        && v["today_game_duration_min"].as_f64().unwrap_or(0.0) >= 0.3
                })
        })
    }));

    // Exit game -> immediately marks urgent, flushes ended baseline, publishes in_game=false & last_game="Hades II"
    fs::remove_dir_all(&pid_dir).unwrap();
    set_clock(20.0);
    engine.tick().unwrap();
    assert!(broker.wait_for(Duration::from_secs(3), |l| {
        l.publishes.iter().rev().any(|p| {
            p.topic == "power_timeline/batch_deck/state"
                && serde_json::from_slice::<Value>(&p.payload).ok().is_some_and(|v| {
                    v["in_game"] == false
                        && v["current_game"].is_null()
                        && v["last_game"] == "Hades II"
                        && v["today_game_duration_min"].as_f64().unwrap_or(0.0) >= 0.3
                })
        })
    }));

    // Clear history -> resets HA ended baseline so next tick publishes last_game=null & today=0.0
    let op_id = util::uuid().unwrap();
    engine
        .call(
            "clear_storage",
            &json!({"category": "history", "confirmed": true, "operation_id": op_id}),
        )
        .unwrap();
    set_clock(21.0);
    engine.tick().unwrap();
    assert!(broker.wait_for(Duration::from_secs(3), |l| {
        l.publishes.iter().rev().any(|p| {
            p.topic == "power_timeline/batch_deck/state"
                && serde_json::from_slice::<Value>(&p.payload).ok().is_some_and(|v| {
                    v["in_game"] == false
                        && v["last_game"].is_null()
                        && v["today_game_duration_min"] == 0.0
                })
        })
    }));

    engine.close().unwrap();
}

#[test]
fn offline_privacy_opt_out_clears_retained_game_discovery_on_reconnect() {
    let dir = TempDir::new("pt-ha-reconn-priv");
    let runtime = dir.0.join("data");
    let settings = dir.0.join("settings");
    fs::create_dir_all(&runtime).unwrap();
    fs::create_dir_all(&settings).unwrap();

    let broker1 = MockBroker::start(None, None);
    let service = HaBridgeService::new(&runtime, Some(&settings));
    service
        .update_config(&json!({
            "enabled": true,
            "host": "127.0.0.1",
            "port": broker1.port,
            "device_id": "priv_deck",
            "interval_seconds": 30,
            "share_game_activity": true,
        }))
        .unwrap();
    assert!(broker1.wait_for(Duration::from_secs(3), |l| {
        l.publishes.iter().any(|p| {
            p.topic == "homeassistant/sensor/priv_deck/current_game/config" && !p.payload.is_empty()
        })
    }));
    drop(broker1);

    // Toggle share_game_activity=false while switching to a fresh/restarted broker endpoint
    let broker2 = MockBroker::start(None, None);
    service
        .update_config(&json!({
            "port": broker2.port,
            "share_game_activity": false,
        }))
        .unwrap();

    // Fresh connection MUST clear all 6 retained game discovery topics before publishing 14 base entities
    assert!(broker2.wait_for(Duration::from_secs(3), |l| {
        let cleared = l
            .publishes
            .iter()
            .filter(|p| {
                p.topic.starts_with("homeassistant/")
                    && p.retain
                    && p.qos1
                    && p.payload.is_empty()
            })
            .count();
        let active_disc = l
            .publishes
            .iter()
            .filter(|p| {
                p.topic.starts_with("homeassistant/")
                    && p.retain
                    && p.qos1
                    && !p.payload.is_empty()
            })
            .count();
        cleared == 6 && active_disc == 14
    }));
    service.close();
}

#[test]
fn ha_validation_formatting_compose_and_shutdown_branches_are_strict() {
    use crate::ha_bridge::{
        HaEndedGameBaseline, compose_game_activity, local_day_start, query_ended_game_baseline,
    };

    let base = HaMqttConfig::default();
    for bad in [
        json!("not-an-object"),
        json!({"enabled": "yes"}),
        json!({"host": 123}),
        json!({"host": "a".repeat(256)}),
        json!({"host": "bad host"}),
        json!({"host": "user@host"}),
        json!({"host": "host?q=1"}),
        json!({"host": "host#frag"}),
        json!({"port": 70000}),
        json!({"port": "1883"}),
        json!({"username": 123}),
        json!({"username": "u".repeat(129)}),
        json!({"username": "bad\nuser"}),
        json!({"password": 123}),
        json!({"password": "p".repeat(257)}),
        json!({"password": "bad\0pass"}),
        json!({"interval_seconds": 3601}),
        json!({"interval_seconds": "10"}),
        json!({"discovery_prefix": 123}),
        json!({"discovery_prefix": "///"}),
        json!({"discovery_prefix": "p".repeat(65)}),
        json!({"discovery_prefix": "bad prefix"}),
        json!({"discovery_prefix": "bad+prefix"}),
        json!({"base_topic": 123}),
        json!({"base_topic": ""}),
        json!({"device_name": 123}),
        json!({"device_name": "n".repeat(65)}),
        json!({"device_name": "bad\nname"}),
        json!({"share_game_activity": "true"}),
    ] {
        assert!(merge_config(&base, &bad, false).is_err(), "expected err for {bad}");
    }

    // Valid edge cases: null password, empty device_id fallback, non-string device_id ignored
    let ok = merge_config(
        &base,
        &json!({
            "password": null,
            "device_id": "   ",
            "host": "",
            "enabled": false,
        }),
        false,
    )
    .unwrap();
    assert!(!ok.device_id.is_empty());
    let ok2 = merge_config(&ok, &json!({"device_id": 42}), false).unwrap();
    assert_eq!(ok2.device_id, ok.device_id);

    // Date/time edge cases
    assert_eq!(format_iso8601_utc(-10.0), "1970-01-01T00:00:00Z");
    assert_eq!(format_iso8601_utc(f64::NAN), "1970-01-01T00:00:00Z");
    assert_eq!(format_iso8601_utc(1_709_208_000.0), "2024-02-29T12:00:00Z");
    assert_eq!(local_day_start(0.0), 0.0);
    assert_eq!(local_day_start(-5.0), 0.0);
    assert_eq!(local_day_start(f64::NAN), 0.0);

    // build_state_payload with charging=true and None optional telemetry fields
    let sparse = HaTelemetryFrame {
        timestamp: 1_734_096_000.0,
        battery_percent: None,
        charging: true,
        external_power: true,
        battery_state: "Charging".into(),
        battery_w: None,
        system_w: None,
        apu_w: None,
        chip_c: None,
        battery_c: None,
        wireless_c: None,
        ssd_c: None,
        battery_health_percent: None,
        game_activity: Some(HaGameActivity::default()),
    };
    let payload = build_state_payload(&sparse, true);
    assert_eq!(payload["charging"], true);
    assert_eq!(payload["external_power"], true);
    assert_eq!(payload["in_game"], false);
    assert!(payload["battery_percent"].is_null());
    assert!(payload["chip_c"].is_null());

    // compose_game_activity when ended session has newer last_seen than active session (clock skew)
    let baseline = HaEndedGameBaseline {
        day_start: 1000.0,
        queried_at: 2000.0,
        last_ended: Some(("steam:9".into(), "Fallback".into(), 1500.0, 1800.0, 1800.0)),
        ended_today_secs: 300.0,
    };
    let composed_skew = compose_game_activity(
        &baseline,
        Some(("OlderActive".into(), 1100.0, 1400.0, 1200.0)),
        120.0,
        |gid| (gid == "steam:9").then_some("Resolved Nine"),
    );
    assert!(composed_skew.in_game);
    assert_eq!(composed_skew.current_game.as_deref(), Some("OlderActive"));
    assert_eq!(composed_skew.last_game.as_deref(), Some("Resolved Nine"));
    assert_eq!(composed_skew.last_game_duration_min, Some(5.0));
    assert_eq!(composed_skew.today_game_duration_min, 7.0);

    // query_ended_game_baseline when only ended sessions exist
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(SCHEMA).unwrap();
    let now = crate::ha_bridge::local_day_start(util::now()) + 43_200.0;
    db.execute("INSERT INTO games VALUES('steam:7', 'Celeste')", []).unwrap();
    db.execute(
        "INSERT INTO sessions VALUES('s7','steam:7',?,?,?,'ended',0,95.0,85.0,NULL,NULL)",
        rusqlite::params![now - 600.0, now - 60.0, now - 60.0],
    )
    .unwrap();
    let ended_base = query_ended_game_baseline(&db, now).unwrap();
    assert!(ended_base.last_ended.is_some());
    assert!(ended_base.ended_today_secs >= 530.0);
    let act_idle = query_game_activity(&db, now).unwrap();
    assert!(!act_idle.in_game);
    assert_eq!(act_idle.last_game.as_deref(), Some("Celeste"));

    // Service refuses update_config after close()
    let dir = TempDir::new("pt-ha-closed");
    let svc = HaBridgeService::new(&dir.0.join("rt"), Some(&dir.0.join("st")));
    svc.close();
    let after_close = svc.update_config(&json!({"enabled": false})).unwrap_err();
    assert!(after_close.0.contains("stopping"));
}
