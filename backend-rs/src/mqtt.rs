use crate::util::{Error, Result, error};
use std::{
    io::{Read, Write},
    net::{TcpStream, ToSocketAddrs},
    time::{Duration, Instant},
};

const PKT_CONNECT: u8 = 0x10;
const PKT_CONNACK: u8 = 0x20;
const PKT_PUBLISH: u8 = 0x30;
const PKT_PUBACK: u8 = 0x40;
const PKT_PINGREQ: u8 = 0xC0;
const PKT_PINGRESP: u8 = 0xD0;
const PKT_DISCONNECT: u8 = 0xE0;

#[derive(Clone, Debug)]
pub struct WillMessage {
    pub topic: String,
    pub payload: Vec<u8>,
    pub qos1: bool,
    pub retain: bool,
}

#[derive(Clone, Debug)]
pub struct ConnectParams {
    pub host: String,
    pub port: u16,
    pub client_id: String,
    pub username: Option<String>,
    pub password: Option<String>,
    pub keep_alive: u16,
    pub will: Option<WillMessage>,
}

pub struct MqttClient {
    stream: TcpStream,
    next_packet_id: u16,
}

pub fn encode_remaining_length(mut len: usize, out: &mut Vec<u8>) -> Result<()> {
    if len > 268_435_455 {
        return error("MQTT packet exceeds protocol length limit");
    }
    loop {
        let mut byte = (len % 128) as u8;
        len /= 128;
        if len > 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if len == 0 {
            break;
        }
    }
    Ok(())
}

pub fn decode_remaining_length(reader: &mut impl Read) -> Result<usize> {
    let mut multiplier: usize = 1;
    let mut value: usize = 0;
    for _ in 0..4 {
        let mut buf = [0u8; 1];
        reader.read_exact(&mut buf)?;
        let encoded = buf[0];
        value += ((encoded & 0x7F) as usize) * multiplier;
        if (encoded & 0x80) == 0 {
            return Ok(value);
        }
        multiplier *= 128;
    }
    error("Malformed MQTT remaining length")
}

fn push_mqtt_str(out: &mut Vec<u8>, s: &str) -> Result<()> {
    push_mqtt_bytes(out, s.as_bytes())
}

fn push_mqtt_bytes(out: &mut Vec<u8>, bytes: &[u8]) -> Result<()> {
    if bytes.len() > u16::MAX as usize {
        return error("MQTT string or payload field exceeds 65535 bytes");
    }
    out.extend_from_slice(&(bytes.len() as u16).to_be_bytes());
    out.extend_from_slice(bytes);
    Ok(())
}

pub fn build_connect_packet(params: &ConnectParams) -> Result<Vec<u8>> {
    let mut body = Vec::with_capacity(128);
    // Protocol Name "MQTT" + Level 4 (MQTT 3.1.1)
    push_mqtt_str(&mut body, "MQTT")?;
    body.push(4);

    let mut flags: u8 = 0x02; // Clean Session
    if let Some(will) = &params.will {
        flags |= 0x04;
        if will.qos1 {
            flags |= 0x08;
        }
        if will.retain {
            flags |= 0x20;
        }
    }
    let has_user = params.username.as_deref().is_some_and(|u| !u.is_empty());
    let has_pass = has_user && params.password.as_deref().is_some_and(|p| !p.is_empty());
    if has_user {
        flags |= 0x80;
    }
    if has_pass {
        flags |= 0x40;
    }
    body.push(flags);
    body.extend_from_slice(&params.keep_alive.to_be_bytes());

    push_mqtt_str(&mut body, &params.client_id)?;
    if let Some(will) = &params.will {
        push_mqtt_str(&mut body, &will.topic)?;
        push_mqtt_bytes(&mut body, &will.payload)?;
    }
    if has_user {
        push_mqtt_str(&mut body, params.username.as_deref().unwrap_or(""))?;
    }
    if has_pass {
        push_mqtt_str(&mut body, params.password.as_deref().unwrap_or(""))?;
    }

    let mut packet = Vec::with_capacity(body.len() + 5);
    packet.push(PKT_CONNECT);
    encode_remaining_length(body.len(), &mut packet)?;
    packet.extend_from_slice(&body);
    Ok(packet)
}

pub fn build_publish_packet(
    topic: &str,
    payload: &[u8],
    qos1: bool,
    retain: bool,
    packet_id: u16,
) -> Result<Vec<u8>> {
    let mut body = Vec::with_capacity(topic.len() + payload.len() + 6);
    push_mqtt_str(&mut body, topic)?;
    if qos1 {
        body.extend_from_slice(&packet_id.to_be_bytes());
    }
    body.extend_from_slice(payload);

    let mut header = PKT_PUBLISH;
    if qos1 {
        header |= 0x02;
    }
    if retain {
        header |= 0x01;
    }
    let mut packet = Vec::with_capacity(body.len() + 5);
    packet.push(header);
    encode_remaining_length(body.len(), &mut packet)?;
    packet.extend_from_slice(&body);
    Ok(packet)
}

pub fn connack_error_message(code: u8) -> &'static str {
    match code {
        1 => "Broker rejected MQTT 3.1.1 protocol version",
        2 => "Broker rejected client identifier",
        3 => "MQTT broker service unavailable",
        4 => "Invalid MQTT username or password",
        5 => "MQTT client not authorized by broker",
        _ => "MQTT broker rejected connection",
    }
}

fn read_packet(stream: &mut TcpStream) -> Result<(u8, Vec<u8>)> {
    let mut first = [0u8; 1];
    stream.read_exact(&mut first)?;
    let len = decode_remaining_length(stream)?;
    if len > 1024 * 1024 {
        return error("Incoming MQTT packet exceeds safety bound");
    }
    let mut payload = vec![0u8; len];
    if len > 0 {
        stream.read_exact(&mut payload)?;
    }
    Ok((first[0], payload))
}

fn connect_tcp(host: &str, port: u16, timeout: Duration) -> Result<TcpStream> {
    let addrs: Vec<_> = (host, port)
        .to_socket_addrs()
        .map_err(|e| Error(format!("Failed to resolve broker address: {e}")))?
        .collect();
    if addrs.is_empty() {
        return error("Broker address resolved to no endpoints");
    }
    let mut last_err = None;
    for addr in addrs {
        match TcpStream::connect_timeout(&addr, timeout) {
            Ok(stream) => {
                let _ = stream.set_nodelay(true);
                return Ok(stream);
            }
            Err(e) => last_err = Some(e),
        }
    }
    Err(Error(format!(
        "Unable to connect to MQTT broker: {}",
        last_err
            .map(|e| e.to_string())
            .unwrap_or_else(|| "connection failed".into())
    )))
}

impl MqttClient {
    pub fn connect(
        params: &ConnectParams,
        connect_timeout: Duration,
        io_timeout: Duration,
    ) -> Result<Self> {
        let mut stream = connect_tcp(&params.host, params.port, connect_timeout)?;
        stream.set_read_timeout(Some(io_timeout))?;
        stream.set_write_timeout(Some(io_timeout))?;

        let packet = build_connect_packet(params)?;
        stream.write_all(&packet)?;
        stream.flush()?;

        let (header, body) = read_packet(&mut stream)?;
        if (header & 0xF0) != PKT_CONNACK || body.len() != 2 {
            return error("Unexpected MQTT handshake response from broker");
        }
        if body[1] != 0 {
            return error(connack_error_message(body[1]));
        }
        Ok(Self {
            stream,
            next_packet_id: 1,
        })
    }

    pub fn set_io_timeout(&self, timeout: Duration) -> Result<()> {
        self.stream.set_read_timeout(Some(timeout))?;
        self.stream.set_write_timeout(Some(timeout))?;
        Ok(())
    }

    fn alloc_packet_id(&mut self) -> u16 {
        let id = self.next_packet_id;
        self.next_packet_id = self.next_packet_id.wrapping_add(1);
        if self.next_packet_id == 0 {
            self.next_packet_id = 1;
        }
        id
    }

    pub fn publish(&mut self, topic: &str, payload: &[u8], qos1: bool, retain: bool) -> Result<()> {
        let pid = if qos1 { self.alloc_packet_id() } else { 0 };
        let packet = build_publish_packet(topic, payload, qos1, retain, pid)?;
        self.stream.write_all(&packet)?;
        self.stream.flush()?;
        if qos1 {
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                let (header, body) = read_packet(&mut self.stream)?;
                let pkt_type = header & 0xF0;
                if pkt_type == PKT_PUBACK && body.len() == 2 {
                    let ack_id = u16::from_be_bytes([body[0], body[1]]);
                    if ack_id == pid {
                        break;
                    }
                } else if pkt_type == PKT_DISCONNECT {
                    return error("MQTT broker sent DISCONNECT while awaiting PUBACK");
                } else if pkt_type != PKT_PINGRESP {
                    return error("Unexpected MQTT control packet while awaiting PUBACK");
                }
                if Instant::now() >= deadline {
                    return error("Timed out waiting for MQTT PUBACK");
                }
            }
        }
        Ok(())
    }

    pub fn ping(&mut self) -> Result<()> {
        self.stream.write_all(&[PKT_PINGREQ, 0x00])?;
        self.stream.flush()?;
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let (header, _) = read_packet(&mut self.stream)?;
            let pkt_type = header & 0xF0;
            if pkt_type == PKT_PINGRESP {
                return Ok(());
            } else if pkt_type == PKT_DISCONNECT {
                return error("MQTT broker sent DISCONNECT while awaiting PINGRESP");
            }
            if Instant::now() >= deadline {
                return error("Timed out waiting for MQTT PINGRESP");
            }
        }
    }

    pub fn disconnect(mut self) {
        let _ = self.stream.write_all(&[PKT_DISCONNECT, 0x00]);
        let _ = self.stream.flush();
        let _ = self.stream.shutdown(std::net::Shutdown::Both);
    }
}

pub fn test_connection(params: &ConnectParams, timeout: Duration) -> Result<u64> {
    let start = Instant::now();
    let client = MqttClient::connect(params, timeout, timeout)?;
    let elapsed_ms = start.elapsed().as_millis() as u64;
    client.disconnect();
    Ok(elapsed_ms)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn remaining_length_roundtrips_across_multibyte_boundaries() {
        for value in [0usize, 1, 127, 128, 16_383, 16_384, 2_097_151, 2_097_152] {
            let mut buf = Vec::new();
            encode_remaining_length(value, &mut buf).unwrap();
            let mut cursor = Cursor::new(buf);
            assert_eq!(decode_remaining_length(&mut cursor).unwrap(), value);
        }
        assert!(encode_remaining_length(268_435_456, &mut Vec::new()).is_err());
        let mut bad = Cursor::new(vec![0x80, 0x80, 0x80, 0x80]);
        assert!(decode_remaining_length(&mut bad).is_err());
    }

    #[test]
    fn connect_packet_encodes_lwt_and_credentials() {
        let pkt = build_connect_packet(&ConnectParams {
            host: "127.0.0.1".into(),
            port: 1883,
            client_id: "pt-test".into(),
            username: Some("deck".into()),
            password: Some("secret".into()),
            keep_alive: 60,
            will: Some(WillMessage {
                topic: "power_timeline/sd/status".into(),
                payload: b"offline".to_vec(),
                qos1: true,
                retain: true,
            }),
        })
        .unwrap();
        assert_eq!(pkt[0], PKT_CONNECT);
        let mut cursor = Cursor::new(&pkt[1..]);
        let rem = decode_remaining_length(&mut cursor).unwrap();
        let pos = 1 + cursor.position() as usize;
        assert_eq!(rem, pkt.len() - pos);
        assert_eq!(&pkt[pos..pos + 7], b"\x00\x04MQTT\x04");
        assert_eq!(pkt[pos + 7], 0xEE);
    }

    #[test]
    fn connack_error_messages_cover_all_codes() {
        for code in 1..=6 {
            assert!(!connack_error_message(code).is_empty());
        }
    }

    #[test]
    fn publish_qos1_ignores_pingresp_and_fast_fails_on_disconnect_or_unexpected_packet() {
        use std::net::TcpListener;
        use std::thread;

        let run_case = |reply_bytes: Vec<u8>| -> Result<()> {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let server = thread::spawn(move || {
                let (mut sock, _) = listener.accept().unwrap();
                let _ = read_packet(&mut sock).unwrap(); // CONNECT
                sock.write_all(&[PKT_CONNACK, 0x02, 0x00, 0x00]).unwrap();
                sock.flush().unwrap();
                let _ = read_packet(&mut sock).unwrap(); // PUBLISH
                sock.write_all(&reply_bytes).unwrap();
                sock.flush().unwrap();
            });
            let mut client = MqttClient::connect(
                &ConnectParams {
                    host: "127.0.0.1".into(),
                    port,
                    client_id: "pt-puback-test".into(),
                    username: None,
                    password: None,
                    keep_alive: 30,
                    will: None,
                },
                Duration::from_secs(2),
                Duration::from_secs(2),
            )
            .unwrap();
            let res = client.publish("power_timeline/test/topic", b"hello", true, false);
            let _ = server.join();
            res
        };

        // Interleaved PINGRESP followed by matching PUBACK (pid=1) succeeds cleanly
        assert!(run_case(vec![PKT_PINGRESP, 0x00, PKT_PUBACK, 0x02, 0x00, 0x01]).is_ok());

        // Server DISCONNECT during PUBACK wait fails fast (<500ms instead of 5s timeout)
        let t0 = Instant::now();
        let err_disc = run_case(vec![PKT_DISCONNECT, 0x00]).unwrap_err();
        assert!(err_disc.0.contains("DISCONNECT"));
        assert!(t0.elapsed() < Duration::from_millis(500));

        // Unexpected control packet during PUBACK wait fails fast
        let t1 = Instant::now();
        let err_unexp = run_case(vec![PKT_CONNACK, 0x02, 0x00, 0x00]).unwrap_err();
        assert!(err_unexp.0.contains("Unexpected MQTT control packet"));
        assert!(t1.elapsed() < Duration::from_millis(500));
    }

    #[test]
    fn ping_disconnect_fast_fails_and_oversized_strings_are_rejected() {
        use std::net::TcpListener;
        use std::thread;

        let big = "x".repeat(70_000);
        assert!(build_publish_packet(&big, b"ok", false, false, 0).is_err());

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut sock, _) = listener.accept().unwrap();
            let _ = read_packet(&mut sock).unwrap(); // CONNECT
            sock.write_all(&[PKT_CONNACK, 0x02, 0x00, 0x00]).unwrap();
            sock.flush().unwrap();
            let _ = read_packet(&mut sock).unwrap(); // PINGREQ
            sock.write_all(&[PKT_DISCONNECT, 0x00]).unwrap();
            sock.flush().unwrap();
        });
        let mut client = MqttClient::connect(
            &ConnectParams {
                host: "127.0.0.1".into(),
                port,
                client_id: "pt-ping-disc".into(),
                username: None,
                password: None,
                keep_alive: 30,
                will: None,
            },
            Duration::from_secs(2),
            Duration::from_secs(2),
        )
        .unwrap();
        client.set_io_timeout(Duration::from_secs(2)).unwrap();
        client.next_packet_id = u16::MAX;
        assert_eq!(client.alloc_packet_id(), u16::MAX);
        assert_eq!(client.alloc_packet_id(), 1);
        let err = client.ping().unwrap_err();
        assert!(err.0.contains("DISCONNECT"));
        let _ = server.join();
    }
}
