use crate::{
    bluetooth, system,
    util::{self, Result},
};
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    ffi::CString,
    fs,
    os::unix::ffi::OsStrExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Condvar, Mutex},
    time::{Duration, Instant},
};

const CACHE_TTL: Duration = Duration::from_millis(3000);
const CMD_TIMEOUT: Duration = Duration::from_millis(400);
const CMD_LIMIT: usize = 512 * 1024;

#[derive(Default)]
struct CacheState {
    cached: Option<(Instant, Value)>,
    in_flight: bool,
}

pub struct TopologyService {
    sys_root: PathBuf,
    proc_root: PathBuf,
    state: Mutex<CacheState>,
    ready: Condvar,
}

impl TopologyService {
    pub fn new(sys_root: PathBuf, proc_root: PathBuf) -> Self {
        Self {
            sys_root,
            proc_root,
            state: Mutex::new(CacheState::default()),
            ready: Condvar::new(),
        }
    }

    pub fn snapshot(&self, force_refresh: bool) -> Value {
        let mut guard = match self.state.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        loop {
            if !force_refresh
                && let Some((at, ref value)) = guard.cached
                && at.elapsed() < CACHE_TTL
            {
                return value.clone();
            }
            if !guard.in_flight {
                guard.in_flight = true;
                break;
            }
            guard = match self.ready.wait(guard) {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
        }
        drop(guard);

        let mut runner = |args: &[String]| run_live_command(args);
        let value = collect_with(&self.sys_root, &self.proc_root, util::now(), &mut runner);

        let mut guard = match self.state.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        guard.cached = Some((Instant::now(), value.clone()));
        guard.in_flight = false;
        self.ready.notify_all();
        value
    }
}

fn find_pulse_runtime() -> Option<(PathBuf, String)> {
    let preferred = PathBuf::from("/run/user/1000");
    if preferred.join("pulse/native").exists() {
        return Some((
            preferred.clone(),
            format!("unix:{}/pulse/native", preferred.display()),
        ));
    }
    for entry in util::children(Path::new("/run/user")) {
        if entry.join("pulse/native").exists() {
            let sock = format!("unix:{}/pulse/native", entry.display());
            return Some((entry, sock));
        }
    }
    None
}

fn run_live_command(args: &[String]) -> Result<String> {
    if args.first().map(String::as_str) == Some("pactl") {
        if let Some((xdg, pulse)) = find_pulse_runtime() {
            let mut cmd = Command::new(&args[0]);
            cmd.args(&args[1..])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .env("XDG_RUNTIME_DIR", xdg)
                .env("PULSE_SERVER", pulse);
            let output = cmd.output()?;
            if output.status.success() && output.stdout.len() <= CMD_LIMIT {
                return String::from_utf8(output.stdout).map_err(|e| util::Error(e.to_string()));
            }
            return util::error("pactl failed");
        }
    }
    system::command(args, CMD_TIMEOUT, true, CMD_LIMIT)
}

fn read_trim(path: impl AsRef<Path>) -> Option<String> {
    fs::read_to_string(path)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn read_u64(path: impl AsRef<Path>) -> Option<u64> {
    read_trim(path)?.parse::<u64>().ok()
}

pub fn clean_usb_name(manufacturer: Option<&str>, product: Option<&str>) -> String {
    let m = manufacturer.map(str::trim).filter(|s| !s.is_empty());
    let p = product.map(str::trim).filter(|s| !s.is_empty());
    let combined = match (m, p) {
        (Some(man), Some(prod)) => {
            if prod.to_ascii_lowercase().starts_with(&man.to_ascii_lowercase()) {
                prod.to_string()
            } else {
                format!("{man} {prod}")
            }
        }
        (Some(man), None) => man.to_string(),
        (None, Some(prod)) => prod.to_string(),
        (None, None) => "USB Device".to_string(),
    };
    let mut out: Vec<&str> = Vec::new();
    for word in combined.split_whitespace() {
        if out
            .last()
            .is_some_and(|prev| prev.eq_ignore_ascii_case(word))
        {
            continue;
        }
        out.push(word);
    }
    out.join(" ")
}

pub fn is_dirty_scsi_model(model: &str) -> bool {
    let trimmed = model.trim();
    trimmed.is_empty()
        || trimmed.len() <= 4
        || trimmed
            .chars()
            .all(|c| c.is_ascii_digit() || c == '.' || c == '-' || c == '_')
        || trimmed.eq_ignore_ascii_case("mass storage")
        || trimmed.eq_ignore_ascii_case("usb flash disk")
}

pub fn parse_edid_monitor_name(edid: &[u8]) -> Option<String> {
    if edid.len() < 128 || edid[0..8] != [0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00] {
        return None;
    }
    for offset in [54usize, 72, 90, 108] {
        let block = &edid[offset..offset + 18];
        if block[0] == 0 && block[1] == 0 && block[2] == 0 && block[3] == 0xfc {
            let text_bytes = &block[5..18];
            let end = text_bytes
                .iter()
                .position(|&b| b == 0x0a || b == 0x00)
                .unwrap_or(text_bytes.len());
            let name = String::from_utf8_lossy(&text_bytes[..end]).trim().to_string();
            if !name.is_empty() {
                return Some(name);
            }
        }
    }
    None
}

pub fn parse_mode_line(line: &str) -> (Option<u32>, Option<u32>, Option<u32>) {
    let token = line.split_whitespace().next().unwrap_or("");
    let (res_part, hz_part) = if let Some((r, h)) = token.split_once('@') {
        (r, Some(h))
    } else if let Some((r, h)) = token.split_once('p') {
        (r, Some(h))
    } else {
        (token, None)
    };
    let Some((w_s, h_s)) = res_part.split_once('x') else {
        return (None, None, None);
    };
    let w = w_s.parse::<u32>().ok();
    let h = h_s
        .trim_end_matches(|c: char| !c.is_ascii_digit())
        .parse::<u32>()
        .ok();
    let hz = hz_part.and_then(|s| {
        s.trim_end_matches(|c: char| !c.is_ascii_digit())
            .parse::<u32>()
            .ok()
    });
    (w, h, hz)
}

pub fn parse_sd_ssr_classes(ssr_hex: &str) -> Option<String> {
    let clean: String = ssr_hex
        .chars()
        .filter(|c| c.is_ascii_hexdigit())
        .collect();
    if clean.len() < 26 {
        return None;
    }
    let byte = |idx: usize| -> Option<u8> {
        let pos = idx * 2;
        u8::from_str_radix(clean.get(pos..pos + 2)?, 16).ok()
    };
    let mut tags = Vec::new();
    if let Some(speed_class) = byte(8) {
        match speed_class {
            0x01 => tags.push("C2"),
            0x02 => tags.push("C4"),
            0x03 => tags.push("C6"),
            0x04 => tags.push("C10"),
            _ => {}
        }
    }
    if let Some(uhs_byte) = byte(14) {
        match (uhs_byte >> 4) & 0x0f {
            1 => tags.push("U1"),
            3 => tags.push("U3"),
            _ => {}
        }
    }
    if let Some(vsc) = byte(15) {
        match vsc {
            6 => tags.push("V6"),
            10 => tags.push("V10"),
            30 => tags.push("V30"),
            60 => tags.push("V60"),
            90 => tags.push("V90"),
            _ => {}
        }
    }
    if let Some(app) = byte(17) {
        match app & 0x0f {
            1 => tags.push("A1"),
            2 => tags.push("A2"),
            _ => {}
        }
    }
    if tags.is_empty() {
        None
    } else {
        Some(tags.join("·"))
    }
}

pub fn parse_default_route_ifaces(route_table: &str) -> BTreeSet<String> {
    let mut defaults = BTreeSet::new();
    for line in route_table.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() >= 4 && cols[1] == "00000000" {
            defaults.insert(cols[0].to_string());
        }
    }
    defaults
}

pub fn parse_ipv4_from_ip_output(output: &str) -> Option<String> {
    for line in output.lines() {
        let mut parts = line.split_whitespace();
        while let Some(tok) = parts.next() {
            if tok == "inet" {
                return parts.next().map(|s| s.to_string());
            }
        }
    }
    None
}

/// Zero-fork IPv4 CIDR lookup via libc::getifaddrs (avoids spawning `ip` subprocesses on Steam Deck).
pub fn ipv4_via_getifaddrs(iface: &str) -> Option<String> {
    let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: getifaddrs allocates a linked list freed by freeifaddrs before returning.
    if unsafe { libc::getifaddrs(&mut head) } != 0 || head.is_null() {
        return None;
    }
    let mut result = None;
    let mut cur = head;
    while !cur.is_null() {
        // SAFETY: cur is a valid node in the linked list returned by getifaddrs.
        let entry = unsafe { &*cur };
        if !entry.ifa_name.is_null() && !entry.ifa_addr.is_null() {
            let name = unsafe { std::ffi::CStr::from_ptr(entry.ifa_name) }.to_string_lossy();
            let family = unsafe { (*entry.ifa_addr).sa_family } as i32;
            if name == iface && family == libc::AF_INET {
                let sin = unsafe { &*(entry.ifa_addr as *const libc::sockaddr_in) };
                let octets = sin.sin_addr.s_addr.to_ne_bytes();
                let prefix = if !entry.ifa_netmask.is_null() {
                    let mask = unsafe { &*(entry.ifa_netmask as *const libc::sockaddr_in) };
                    mask.sin_addr.s_addr.count_ones()
                } else {
                    24
                };
                result = Some(format!(
                    "{}.{}.{}.{}/{}",
                    octets[0], octets[1], octets[2], octets[3], prefix
                ));
                break;
            }
        }
        cur = entry.ifa_next;
    }
    // SAFETY: head was allocated by getifaddrs.
    unsafe { libc::freeifaddrs(head) };
    result
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MountEntry {
    pub device: String,
    pub mountpoint: String,
    pub fs: String,
}

pub fn parse_mounts(content: &str) -> Vec<MountEntry> {
    content
        .lines()
        .filter_map(|line| {
            let mut cols = line.split_whitespace();
            let device = cols.next()?.to_string();
            let mountpoint = cols.next()?.replace("\\040", " ");
            let fs = cols.next()?.to_string();
            Some(MountEntry {
                device,
                mountpoint,
                fs,
            })
        })
        .collect()
}

pub fn statvfs_usage(path: &Path) -> Option<(u64, u64)> {
    let c_path = CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: c_path is NUL-terminated and st is valid writable storage for statvfs.
    if unsafe { libc::statvfs(c_path.as_ptr(), &mut st) } != 0 {
        return None;
    }
    let frsize = if st.f_frsize > 0 {
        st.f_frsize as u64
    } else {
        st.f_bsize as u64
    };
    let total = (st.f_blocks as u64).saturating_mul(frsize);
    let free = (st.f_bfree as u64).saturating_mul(frsize);
    Some((total, total.saturating_sub(free)))
}

pub fn parse_iw_link(output: &str) -> (Option<String>, Option<f64>, Option<u32>, Option<i32>) {
    let (mut ssid, mut band, mut bitrate, mut signal) = (None, None, None, None);
    for line in output.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("SSID:") {
            let val = rest.trim();
            if !val.is_empty() {
                ssid = Some(val.to_string());
            }
        } else if let Some(rest) = trimmed.strip_prefix("freq:") {
            if let Ok(freq) = rest.trim().split('.').next().unwrap_or("").parse::<u32>() {
                band = Some(if freq >= 5900 {
                    6.0
                } else if freq >= 4900 {
                    5.0
                } else {
                    2.4
                });
            }
        } else if let Some(rest) = trimmed.strip_prefix("signal:") {
            signal = rest
                .trim()
                .split_whitespace()
                .next()
                .and_then(|s| s.parse::<i32>().ok());
        } else if let Some(rest) = trimmed.strip_prefix("tx bitrate:") {
            bitrate = rest
                .trim()
                .split_whitespace()
                .next()
                .and_then(|s| s.parse::<f64>().ok())
                .map(|v| v.round() as u32);
        }
    }
    (ssid, band, bitrate, signal)
}

fn is_ac_online(sys_root: &Path) -> bool {
    let acad = sys_root.join("class/power_supply/ACAD/online");
    if read_trim(&acad).as_deref() == Some("1") {
        return true;
    }
    for ps in util::children(sys_root.join("class/power_supply")) {
        if read_trim(ps.join("type")).as_deref() == Some("Mains")
            && read_trim(ps.join("online")).as_deref() == Some("1")
        {
            return true;
        }
    }
    false
}

pub fn probe_extcon_protocol(sys_root: &Path, ac_online: bool) -> &'static str {
    let extcons = util::children(sys_root.join("class/extcon"));
    for ext in &extcons {
        let Some(state) = fs::read_to_string(ext.join("state")).ok() else {
            continue;
        };
        let mut has_pd = false;
        let mut has_dcp = false;
        let mut has_cdp = false;
        let mut has_sdp = false;
        for line in state.lines() {
            let Some((k, v)) = line.trim().split_once('=') else {
                continue;
            };
            if v.trim() != "1" {
                continue;
            }
            let key = k.trim().to_ascii_uppercase();
            if key.contains("USB_PD") || key == "PD" || key == "FAST-CHARGER" {
                has_pd = true;
            } else if key.contains("DCP") {
                has_dcp = true;
            } else if key.contains("CDP") {
                has_cdp = true;
            } else if key.contains("SDP") {
                has_sdp = true;
            }
        }
        if has_pd {
            return "pd";
        }
        if has_dcp {
            return "dcp";
        }
        if has_cdp {
            return "cdp";
        }
        if has_sdp {
            return "sdp";
        }
    }
    if ac_online {
        for hwmon in util::children(sys_root.join("class/hwmon")) {
            for label in util::children(&hwmon) {
                let name = label.file_name().unwrap_or_default().to_string_lossy();
                if name.ends_with("_label")
                    && read_trim(&label).as_deref() == Some("PD Contract Voltage")
                {
                    let input =
                        label.with_file_name(format!("{}_input", name.trim_end_matches("_label")));
                    if read_u64(input).is_some_and(|mv| mv > 0) {
                        return "pd";
                    }
                }
            }
        }
        for psy in util::children(sys_root.join("class/power_supply")) {
            if read_trim(psy.join("online")).as_deref() != Some("1") {
                continue;
            }
            if let Some(usb_type) = read_trim(psy.join("usb_type"))
                && let Some(proto) = crate::device_registry::parse_active_usb_type_protocol(&usb_type)
            {
                return match proto {
                    "pd" | "pd_pps" => "pd",
                    "dcp" => "dcp",
                    "cdp" => "cdp",
                    "sdp" => "sdp",
                    _ => "unknown",
                };
            }
        }
    }
    "unknown"
}

fn probe_displays(sys_root: &Path) -> Vec<Value> {
    let mut displays = Vec::new();
    for entry in util::children(sys_root.join("class/drm")) {
        let raw_name = entry.file_name().unwrap_or_default().to_string_lossy();
        let Some((card, connector)) = raw_name.split_once('-') else {
            continue;
        };
        if !card.starts_with("card")
            || connector.starts_with("eDP")
            || connector.starts_with("Writeback")
        {
            continue;
        }
        if read_trim(entry.join("status")).as_deref() != Some("connected") {
            continue;
        }
        let edid_name = fs::read(entry.join("edid"))
            .ok()
            .and_then(|bytes| parse_edid_monitor_name(&bytes));
        let (width, height, refresh_hz) = fs::read_to_string(entry.join("modes"))
            .ok()
            .and_then(|s| s.lines().next().map(parse_mode_line))
            .unwrap_or((None, None, None));
        let is_mst = entry.join("mstpath").exists() || connector.contains("MST");
        let dp_lanes = read_u64(entry.join("dp_lanes")).and_then(|v| u32::try_from(v).ok());
        let audio_active = read_trim(entry.join("enabled")).as_deref() == Some("enabled");
        displays.push(json!({
            "connector": connector,
            "name": edid_name,
            "width": width,
            "height": height,
            "refresh_hz": refresh_hz,
            "is_mst": is_mst,
            "dp_lanes": dp_lanes,
            "audio_active": audio_active
        }));
    }
    displays
}

fn usb_node_id(name: &str) -> Option<&str> {
    if name.contains(':') || name.starts_with("usb") {
        return None;
    }
    let (bus, rest) = name.split_once('-')?;
    if !bus.chars().all(|c| c.is_ascii_digit()) || rest.is_empty() {
        return None;
    }
    if rest.chars().all(|c| c.is_ascii_digit() || c == '.') {
        Some(name)
    } else {
        None
    }
}

fn usb_parent_id(node: &str) -> Option<String> {
    let (bus, rest) = node.split_once('-')?;
    let (parent_rest, _) = rest.rsplit_once('.')?;
    Some(format!("{bus}-{parent_rest}"))
}

fn usb_root_port_key(node: &str) -> Option<String> {
    let (_, rest) = node.split_once('-')?;
    let mut segs = rest.split('.');
    let _hub = segs.next()?;
    let port = segs.next()?;
    Some(port.to_string())
}

pub(crate) fn is_internal_fixed_usb_node(usb_dir: &Path, node: &str) -> bool {
    let Some((bus, rest)) = node.split_once('-') else {
        return false;
    };
    let mut prefix = String::new();
    let mut saw_fixed = false;
    for (idx, part) in rest.split('.').enumerate() {
        if idx == 0 {
            prefix = format!("{bus}-{part}");
        } else {
            prefix.push('.');
            prefix.push_str(part);
        }
        let Some(rem) = read_trim(usb_dir.join(&prefix).join("removable")) else {
            continue;
        };
        let lower = rem.to_ascii_lowercase();
        if lower == "removable" {
            return false;
        }
        if lower == "fixed" || lower == "non-removable" {
            saw_fixed = true;
        }
    }
    saw_fixed
}

fn find_usb_c_buses(sys_root: &Path) -> Option<BTreeSet<String>> {
    let pci_dir = sys_root.join("bus/pci/devices");
    let mut buses = BTreeSet::new();
    for pci in util::children(&pci_dir) {
        let name = pci.file_name().unwrap_or_default().to_string_lossy();
        if !name.ends_with("04:00.3") {
            continue;
        }
        for child in util::children(&pci) {
            let cname = child.file_name().unwrap_or_default().to_string_lossy();
            if let Some(num) = cname.strip_prefix("usb")
                && num.chars().all(|c| c.is_ascii_digit())
            {
                buses.insert(num.to_string());
            }
        }
    }
    if buses.is_empty() { None } else { Some(buses) }
}

fn resolve_usb_node_from_path(path: &Path) -> Option<String> {
    let canon = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    for comp in canon.components().rev() {
        let s = comp.as_os_str().to_string_lossy();
        if let Some(id) = usb_node_id(&s) {
            return Some(id.to_string());
        }
    }
    None
}

fn classify_usb_interfaces(
    sys_root: &Path,
    node: &str,
    vendor_id: Option<&str>,
    product_name: &str,
    has_storage: bool,
    has_network: bool,
    has_controller_battery: bool,
    has_joystick: bool,
) -> &'static str {
    if has_storage {
        return "storage";
    }
    if has_network {
        return "network";
    }
    let vid = vendor_id.unwrap_or("").to_ascii_lowercase();
    let lower = product_name.to_ascii_lowercase();
    if has_controller_battery
        || has_joystick
        || matches!(vid.as_str(), "054c" | "045e" | "057e" | "2dc8" | "28de")
        || lower.contains("dualsense")
        || lower.contains("steam controller")
        || lower.contains("controller")
        || lower.contains("gamepad")
    {
        return "controller";
    }

    let usb_dir = sys_root.join("bus/usb/devices");
    let prefix = format!("{node}:");
    let mut has_mouse = false;
    let mut has_keyboard = false;
    let mut has_audio = false;
    let mut has_camera = false;
    let mut has_xinput = false;
    let mut if0_mouse = false;

    for entry in util::children(&usb_dir) {
        let ename = entry.file_name().unwrap_or_default().to_string_lossy();
        if !ename.starts_with(&prefix) {
            continue;
        }
        let class = read_trim(entry.join("bInterfaceClass")).unwrap_or_default();
        let subclass = read_trim(entry.join("bInterfaceSubClass")).unwrap_or_default();
        let proto = read_trim(entry.join("bInterfaceProtocol")).unwrap_or_default();
        let is_if0 = ename.ends_with(".0");
        match class.as_str() {
            "03" => {
                if proto == "02" {
                    has_mouse = true;
                    if is_if0 {
                        if0_mouse = true;
                    }
                } else if proto == "01" {
                    has_keyboard = true;
                }
            }
            "01" => has_audio = true,
            "0e" => has_camera = true,
            "ff" if matches!(subclass.as_str(), "5d" | "47") => has_xinput = true,
            _ => {}
        }
    }
    if has_xinput {
        return "controller";
    }
    if if0_mouse || (has_mouse && lower.contains("mouse")) || (has_mouse && lower.contains("viper"))
    {
        return "mouse";
    }
    if has_mouse {
        return "mouse";
    }
    if has_keyboard {
        return "keyboard";
    }
    if has_audio {
        return "audio";
    }
    if has_camera {
        return "camera";
    }
    "other"
}

fn probe_usb_tree(
    sys_root: &Path,
    proc_root: &Path,
    default_routes: &BTreeSet<String>,
    mounts: &[MountEntry],
    runner: &mut dyn FnMut(&[String]) -> Result<String>,
) -> (Option<Value>, Vec<Value>) {
    let allowed_buses = find_usb_c_buses(sys_root);
    let usb_dir = sys_root.join("bus/usb/devices");

    // Pre-index block devices, net interfaces, and controller batteries by physical USB node.
    let mut storage_by_node: BTreeMap<String, Vec<PathBuf>> = BTreeMap::new();
    for blk in util::children(sys_root.join("block")) {
        let bname = blk.file_name().unwrap_or_default().to_string_lossy();
        if !(bname.starts_with("sd") || bname.starts_with("sr")) {
            continue;
        }
        if let Some(node) = resolve_usb_node_from_path(&blk.join("device")) {
            storage_by_node.entry(node).or_default().push(blk);
        }
    }

    let mut net_by_node: BTreeMap<String, String> = BTreeMap::new();
    for net in util::children(sys_root.join("class/net")) {
        let iface = net.file_name().unwrap_or_default().to_string_lossy().to_string();
        if iface == "lo" || net.join("wireless").exists() {
            continue;
        }
        if let Some(node) = resolve_usb_node_from_path(&net.join("device")) {
            net_by_node.insert(node, iface);
        }
    }

    let mut bat_by_node: BTreeMap<String, (Option<u8>, Option<String>)> = BTreeMap::new();
    for ps in util::children(sys_root.join("class/power_supply")) {
        let pname = ps.file_name().unwrap_or_default().to_string_lossy();
        if !pname.starts_with("ps-controller-battery") && !pname.starts_with("sony_controller_") {
            continue;
        }
        if let Some(node) = resolve_usb_node_from_path(&ps.join("device")) {
            let pct = read_u64(ps.join("capacity")).map(|v| v.min(100) as u8);
            let st = read_trim(ps.join("status"));
            bat_by_node.insert(node, (pct, st));
        }
    }

    let mut js_nodes: BTreeSet<String> = BTreeSet::new();
    for inp in util::children(sys_root.join("class/input")) {
        let iname = inp.file_name().unwrap_or_default().to_string_lossy();
        if !iname.starts_with("js") {
            continue;
        }
        if let Some(node) = resolve_usb_node_from_path(&inp.join("device")) {
            js_nodes.insert(node);
        }
    }

    let mut dock_hubs: Vec<(String, PathBuf)> = Vec::new();
    let mut leaf_nodes: Vec<(String, PathBuf)> = Vec::new();
    let mut all_nodes: BTreeMap<String, PathBuf> = BTreeMap::new();

    for entry in util::children(&usb_dir) {
        let raw = entry.file_name().unwrap_or_default().to_string_lossy().to_string();
        let Some(node) = usb_node_id(&raw) else {
            continue;
        };
        let bus = node.split('-').next().unwrap_or("");
        if let Some(ref buses) = allowed_buses
            && !buses.contains(bus)
        {
            continue;
        }
        if is_internal_fixed_usb_node(&usb_dir, node) {
            continue;
        }
        all_nodes.insert(node.to_string(), entry);
    }

    for (node, path) in &all_nodes {
        let is_hub = read_trim(path.join("bDeviceClass")).as_deref() == Some("09");
        let is_depth1 = usb_parent_id(node).is_none();
        if is_hub {
            if is_depth1 {
                dock_hubs.push((node.clone(), path.clone()));
            }
            // Deeper bridge hubs are collapsed transparently.
            continue;
        }
        leaf_nodes.push((node.clone(), path.clone()));
    }

    let mut occupied_ports: BTreeSet<String> = BTreeSet::new();
    let mut has_ethernet = false;
    let mut peripherals: Vec<Value> = Vec::new();

    for (node, path) in leaf_nodes {
        if let Some(port) = usb_root_port_key(&node) {
            occupied_ports.insert(port);
        }
        let manufacturer = read_trim(path.join("manufacturer"));
        let product = read_trim(path.join("product"));
        let vendor_id = read_trim(path.join("idVendor")).map(|s| s.to_ascii_lowercase());
        let product_id = read_trim(path.join("idProduct")).map(|s| s.to_ascii_lowercase());
        let speed_mbps = read_u64(path.join("speed"));
        let mut display_name = clean_usb_name(manufacturer.as_deref(), product.as_deref());

        let blks = storage_by_node.remove(&node).unwrap_or_default();
        let net_iface = net_by_node.remove(&node);
        let bat = bat_by_node.remove(&node);

        let storage_val = if !blks.is_empty() {
            let mut total_bytes: u64 = 0;
            let mut used_total: u64 = 0;
            let mut any_mounted = false;
            let mut protocol = "usb-storage";
            let mut partitions: Vec<Value> = Vec::new();
            let mut best_model: Option<String> = None;

            for blk in &blks {
                let bname = blk.file_name().unwrap_or_default().to_string_lossy().to_string();
                let size_bytes = read_u64(blk.join("size")).unwrap_or(0).saturating_mul(512);
                total_bytes = total_bytes.saturating_add(size_bytes);
                if let Some(m) = read_trim(blk.join("device/model"))
                    && !is_dirty_scsi_model(&m)
                    && best_model.is_none()
                {
                    best_model = Some(m);
                }
                if fs::canonicalize(blk.join("device/driver"))
                    .ok()
                    .and_then(|p| p.file_name().map(|f| f.to_string_lossy().into_owned()))
                    .as_deref()
                    == Some("uas")
                {
                    protocol = "uas";
                }
                let mut part_dirs: Vec<PathBuf> = util::children(blk)
                    .into_iter()
                    .filter(|p| {
                        p.file_name()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .starts_with(&bname)
                            && p.join("size").exists()
                    })
                    .collect();
                if part_dirs.is_empty() {
                    part_dirs.push(blk.clone());
                }
                for part in part_dirs {
                    let pname = part.file_name().unwrap_or_default().to_string_lossy().to_string();
                    let psize = read_u64(part.join("size")).unwrap_or(0).saturating_mul(512);
                    let dev_path = format!("/dev/{pname}");
                    let mnt = mounts.iter().find(|m| m.device == dev_path);
                    let (mounted, fs_name, used) = if let Some(m) = mnt {
                        any_mounted = true;
                        let u = statvfs_usage(Path::new(&m.mountpoint)).map(|(_, u)| u);
                        if let Some(ub) = u {
                            used_total = used_total.saturating_add(ub);
                        }
                        (true, Some(m.fs.clone()), u)
                    } else {
                        (false, None, None)
                    };
                    let label = read_trim(part.join("uevent")).and_then(|u| {
                        u.lines()
                            .find_map(|l| l.strip_prefix("PARTNAME="))
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                    });
                    partitions.push(json!({
                        "label": label,
                        "fs": fs_name,
                        "size_bytes": psize,
                        "used_bytes": used,
                        "mounted": mounted
                    }));
                }
            }
            if let Some(m) = best_model {
                display_name = m;
            }
            Some(json!({
                "capacity_bytes": total_bytes,
                "used_bytes": if any_mounted { Some(used_total) } else { None },
                "mounted": any_mounted,
                "protocol": protocol,
                "partitions": partitions
            }))
        } else {
            None
        };

        let network_val = if let Some(ref iface) = net_iface {
            has_ethernet = true;
            let npath = sys_root.join("class/net").join(iface);
            let carrier = read_trim(npath.join("carrier")).as_deref() == Some("1");
            let link_mbps = read_u64(npath.join("speed")).filter(|&v| v > 0 && v < 1_000_000);
            let ipv4 = if sys_root == Path::new("/sys") {
                ipv4_via_getifaddrs(iface)
            } else {
                runner(&[
                    "ip".into(),
                    "-4".into(),
                    "-o".into(),
                    "addr".into(),
                    "show".into(),
                    "dev".into(),
                    iface.clone(),
                ])
                .ok()
                .and_then(|out| parse_ipv4_from_ip_output(&out))
            };
            Some(json!({
                "iface": iface,
                "carrier": carrier,
                "link_mbps": link_mbps,
                "ipv4": ipv4,
                "is_default_route": default_routes.contains(iface)
            }))
        } else {
            None
        };

        let battery_val = bat.map(|(pct, st)| {
            json!({
                "percent": pct,
                "state": st
            })
        });

        let has_joystick = js_nodes.contains(&node);
        let category = classify_usb_interfaces(
            sys_root,
            &node,
            vendor_id.as_deref(),
            &display_name,
            storage_val.is_some(),
            network_val.is_some(),
            battery_val.is_some(),
            has_joystick,
        );
        let controller_kind = if category == "controller" {
            Some(crate::gamepad_tester::classify_controller_kind(
                vendor_id.as_deref().unwrap_or(""),
                product_id.as_deref().unwrap_or(""),
                &display_name,
            ))
        } else {
            None
        };
        peripherals.push(json!({
            "usb_path": node,
            "category": category,
            "name": display_name,
            "vid": vendor_id,
            "pid": product_id,
            "controller_kind": controller_kind,
            "speed_mbps": speed_mbps,
            "storage": storage_val,
            "network": network_val,
            "battery": battery_val
        }));
    }

    let dock = if !dock_hubs.is_empty() {
        let mut max_speed: Option<u64> = None;
        let mut max_ports: Option<u64> = None;
        let mut self_powered: Option<bool> = None;
        let mut dock_name: Option<String> = None;
        for (_, hpath) in &dock_hubs {
            if let Some(spd) = read_u64(hpath.join("speed")) {
                max_speed = Some(max_speed.map_or(spd, |prev| prev.max(spd)));
            }
            if let Some(ports) = read_u64(hpath.join("maxchild")) {
                max_ports = Some(max_ports.map_or(ports, |prev| prev.max(ports)));
            }
            if let Some(attr) = read_trim(hpath.join("bmAttributes"))
                && let Ok(val) = u8::from_str_radix(&attr, 16)
            {
                let sp = (val & 0x40) != 0;
                self_powered = Some(self_powered.unwrap_or(false) || sp);
            }
            if dock_name.is_none() {
                let n = clean_usb_name(
                    read_trim(hpath.join("manufacturer")).as_deref(),
                    read_trim(hpath.join("product")).as_deref(),
                );
                if n != "USB Device" {
                    dock_name = Some(n);
                }
            }
        }
        Some(json!({
            "present": true,
            "name": dock_name,
            "speed_mbps": max_speed,
            "self_powered": self_powered,
            "physical_ports": max_ports,
            "occupied_ports": occupied_ports.len(),
            "has_ethernet": has_ethernet,
            "has_display_pass": false
        }))
    } else {
        None
    };

    let _ = proc_root;
    (dock, peripherals)
}

fn parse_meminfo_kb(content: &str, key: &str) -> Option<u64> {
    content.lines().find_map(|l| {
        l.strip_prefix(key)
            .and_then(|v| v.split_whitespace().next())
            .and_then(|n| n.parse::<u64>().ok())
    })
}

fn probe_memory(sys_root: &Path, proc_root: &Path, meminfo: Option<&str>) -> Value {
    let kb_to_b = |k: &str| meminfo.and_then(|s| parse_meminfo_kb(s, k)).map(|v| v.saturating_mul(1024));
    let total_bytes = kb_to_b("MemTotal:");
    let available_bytes = kb_to_b("MemAvailable:");
    let cached_bytes = match (kb_to_b("Buffers:"), kb_to_b("Cached:"), kb_to_b("SReclaimable:")) {
        (None, None, None) => None,
        (b, c, r) => Some(b.unwrap_or(0).saturating_add(c.unwrap_or(0)).saturating_add(r.unwrap_or(0))),
    };

    let (zram_orig, zram_compr, zram_mem) = fs::read_to_string(sys_root.join("block/zram0/mm_stat"))
        .ok()
        .map(|s| {
            let mut it = s.split_whitespace().filter_map(|t| t.parse::<u64>().ok());
            (it.next(), it.next(), it.next())
        })
        .unwrap_or((None, None, None));

    let mut disk_swap_total: Option<u64> = None;
    let mut disk_swap_used: Option<u64> = None;
    if let Ok(swaps) = fs::read_to_string(proc_root.join("swaps")) {
        let mut tot = 0u64;
        let mut used = 0u64;
        let mut found = false;
        for line in swaps.lines().skip(1) {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() < 4 || cols[0].contains("zram") {
                continue;
            }
            if let (Ok(sz), Ok(us)) = (cols[2].parse::<u64>(), cols[3].parse::<u64>()) {
                tot = tot.saturating_add(sz.saturating_mul(1024));
                used = used.saturating_add(us.saturating_mul(1024));
                found = true;
            }
        }
        if found {
            disk_swap_total = Some(tot);
            disk_swap_used = Some(used);
        }
    }

    let mut vram_total = None;
    let mut vram_used = None;
    let mut gtt_total = None;
    let mut gtt_used = None;
    if let Ok(entries) = fs::read_dir(sys_root.join("class/drm")) {
        let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        paths.sort();
        for card in paths {
            let dev = card.join("device");
            if let Some(vt) = read_u64(dev.join("mem_info_vram_total")) {
                vram_total = Some(vt);
                vram_used = read_u64(dev.join("mem_info_vram_used"));
                gtt_total = read_u64(dev.join("mem_info_gtt_total"));
                gtt_used = read_u64(dev.join("mem_info_gtt_used"));
                break;
            }
        }
    }

    json!({
        "total_bytes": total_bytes,
        "available_bytes": available_bytes,
        "cached_bytes": cached_bytes,
        "zram_orig_bytes": zram_orig,
        "zram_compr_bytes": zram_compr,
        "zram_mem_bytes": zram_mem,
        "disk_swap_total_bytes": disk_swap_total,
        "disk_swap_used_bytes": disk_swap_used,
        "vram_total_bytes": vram_total,
        "vram_used_bytes": vram_used,
        "gtt_total_bytes": gtt_total,
        "gtt_used_bytes": gtt_used
    })
}

fn probe_charge_limit(sys_root: &Path, strategy: crate::device_registry::ChargeLimitStrategy) -> Option<u32> {
    if let Ok(entries) = fs::read_dir(sys_root.join("class/hwmon")) {
        let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        paths.sort();
        for hw in paths {
            if let Some(val) = read_u64(hw.join("max_battery_charge_level")) {
                let pct = val as u32;
                if (1..=99).contains(&pct) {
                    return Some(pct);
                }
            }
        }
    }
    if strategy != crate::device_registry::ChargeLimitStrategy::Unsupported
        && let Ok(entries) = fs::read_dir(sys_root.join("class/power_supply"))
    {
        let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        paths.sort();
        for psy in paths {
            let is_bat = read_trim(psy.join("type"))
                .is_some_and(|t| t.eq_ignore_ascii_case("Battery"));
            if !is_bat {
                continue;
            }
            if let Some(val) = read_u64(psy.join("charge_control_end_threshold")) {
                let pct = val as u32;
                if (1..=99).contains(&pct) {
                    return Some(pct);
                }
            }
        }
    }
    None
}

fn probe_internal(
    sys_root: &Path,
    proc_root: &Path,
    default_routes: &BTreeSet<String>,
    mounts: &[MountEntry],
    runner: &mut dyn FnMut(&[String]) -> Result<String>,
) -> Value {
    let spec = crate::device_registry::resolve_device_spec(sys_root);
    let model = spec.canonical_board_model.clone();
    let apu = fs::read_to_string(proc_root.join("cpuinfo"))
        .ok()
        .and_then(|s| {
            s.lines()
                .find_map(|l| l.strip_prefix("model name"))
                .and_then(|rest| rest.split_once(':'))
                .map(|(_, v)| v.trim().to_string())
        });
    let meminfo_text = fs::read_to_string(proc_root.join("meminfo")).ok();
    let memory = probe_memory(sys_root, proc_root, meminfo_text.as_deref());
    let uma_vram_kb = if spec.include_uma_vram_in_ram_gb {
        memory["vram_total_bytes"]
            .as_u64()
            .filter(|&b| b > 0 && b <= 32 * 1024 * 1024 * 1024)
            .map(|b| b / 1024)
            .unwrap_or(0)
    } else {
        0
    };
    let ram_gb = meminfo_text
        .as_deref()
        .and_then(|s| parse_meminfo_kb(s, "MemTotal:"))
        .map(|kb| {
            let total_kb = kb.saturating_add(uma_vram_kb);
            let gib = total_kb as f64 / (1024.0 * 1024.0);
            if gib >= 4.0 {
                ((gib / 4.0).ceil() as u32).saturating_mul(4)
            } else {
                gib.round() as u32
            }
        });
    let charge_limit_pct = probe_charge_limit(sys_root, spec.charge_limit);
    let ram_type = spec.ram_type;

    // Classify whole-disk mmcblkN nodes (excluding mmcblk0boot0/rpmb) into internal eMMC vs removable SD/TF.
    let mmc_disks: Vec<(String, PathBuf, bool)> = util::children(sys_root.join("block"))
        .into_iter()
        .filter_map(|p| {
            let bname = p.file_name()?.to_string_lossy().into_owned();
            let rest = bname.strip_prefix("mmcblk")?;
            if rest.is_empty() || !rest.chars().all(|c| c.is_ascii_digit()) {
                return None;
            }
            let dev_prefix = format!("/dev/{bname}");
            let backs_os = mounts.iter().any(|m| {
                (m.mountpoint == "/" || m.mountpoint == "/home")
                    && (m.device == dev_prefix || m.device.starts_with(&format!("{dev_prefix}p")))
            });
            let has_boot0 = sys_root.join("block").join(format!("{bname}boot0")).exists();
            let is_mmc_type = read_trim(p.join("device/type"))
                .is_some_and(|t| t.eq_ignore_ascii_case("MMC"));
            Some((bname, p, is_mmc_type || has_boot0 || backs_os))
        })
        .collect();
    let internal_emmc = mmc_disks.iter().find(|(_, _, is_int)| *is_int);

    // NVMe (with fallback to internal eMMC when nvme0n1 is absent)
    let nvme_blk = sys_root.join("block/nvme0n1");
    let nvme_model = read_trim(nvme_blk.join("device/model")).or_else(|| {
        internal_emmc.and_then(|(_, blk, _)| {
            read_trim(blk.join("device/name")).or_else(|| read_trim(blk.join("device/model")))
        })
    });
    let nvme_cap = read_u64(nvme_blk.join("size"))
        .or_else(|| internal_emmc.and_then(|(_, blk, _)| read_u64(blk.join("size"))))
        .map(|s| s.saturating_mul(512));
    let root_mount = mounts.iter().find(|m| m.mountpoint == "/");
    let home_mount = mounts.iter().find(|m| m.mountpoint == "/home");
    let root_usage = root_mount.and_then(|m| statvfs_usage(Path::new(&m.mountpoint)));
    let home_usage = home_mount.and_then(|m| statvfs_usage(Path::new(&m.mountpoint)));
    let nvme_used = match (root_usage, home_usage) {
        (Some((_, ru)), Some((_, hu)))
            if root_mount.map(|m| m.device.as_str()) != home_mount.map(|m| m.device.as_str()) =>
        {
            Some(ru.saturating_add(hu))
        }
        (Some((_, ru)), _) => Some(ru),
        (None, Some((_, hu))) => Some(hu),
        (None, None) => None,
    };
    let pcie_lanes = read_u64(nvme_blk.join("device/device/current_link_width"))
        .or_else(|| read_u64(nvme_blk.join("device/current_link_width")));
    let pcie_gen = read_trim(nvme_blk.join("device/device/current_link_speed"))
        .or_else(|| read_trim(nvme_blk.join("device/current_link_speed")))
        .and_then(|s| {
            if s.contains("16.0") {
                Some(4u32)
            } else if s.contains("8.0") {
                Some(3)
            } else if s.contains("5.0") {
                Some(2)
            } else if s.contains("2.5") {
                Some(1)
            } else {
                None
            }
        });
    let (mut t_comp, mut t_ctrl, mut t_nand) = (None, None, None);
    for hw in util::children(sys_root.join("class/hwmon")) {
        if read_trim(hw.join("name")).as_deref() != Some("nvme") {
            continue;
        }
        let read_c = |file: &str| {
            read_trim(hw.join(file))
                .and_then(|v| v.parse::<f64>().ok())
                .map(|mc| (mc / 100.0).round() / 10.0)
        };
        t_comp = read_c("temp1_input");
        t_ctrl = read_c("temp2_input");
        t_nand = read_c("temp3_input");
        break;
    }

    // TF Card (strictly None when absent, soldered eMMC, or slotless handheld -> UI hides completely!)
    let slotless_board = crate::device_registry::is_slotless_board_model(model.as_deref().unwrap_or(""));
    let tf_card = if slotless_board {
        None
    } else if let Some((tf_name, tf_blk, _)) = mmc_disks.iter().find(|(_, _, is_int)| !*is_int) {
        let cap = read_u64(tf_blk.join("size"))
            .unwrap_or(0)
            .saturating_mul(512);
        let name = read_trim(tf_blk.join("device/name"));
        let speed_class = read_trim(tf_blk.join("device/ssr")).and_then(|s| parse_sd_ssr_classes(&s));
        let dev_prefix = format!("/dev/{tf_name}");
        let mnt = mounts
            .iter()
            .find(|m| m.device == dev_prefix || m.device.starts_with(&format!("{dev_prefix}p")));
        let (mounted, fs_name, used) = if let Some(m) = mnt {
            let u = statvfs_usage(Path::new(&m.mountpoint)).map(|(_, u)| u);
            (true, Some(m.fs.clone()), u)
        } else {
            (false, None, None)
        };
        Some(json!({
            "name": name,
            "capacity_bytes": cap,
            "used_bytes": used,
            "fs": fs_name,
            "speed_class": speed_class,
            "mounted": mounted
        }))
    } else {
        None
    };

    // Wi-Fi
    let wifi_iface = util::children(sys_root.join("class/net"))
        .into_iter()
        .find(|p| p.join("wireless").exists())
        .and_then(|p| p.file_name().map(|f| f.to_string_lossy().into_owned()));
    let wifi = if let Some(ref iface) = wifi_iface {
        let (ssid, band_ghz, link_mbps, signal_dbm) = runner(&[
            "iw".into(),
            "dev".into(),
            iface.clone(),
            "link".into(),
        ])
        .ok()
        .map(|out| parse_iw_link(&out))
        .unwrap_or((None, None, None, None));
        let ipv4 = if sys_root == Path::new("/sys") {
            ipv4_via_getifaddrs(iface)
        } else {
            runner(&[
                "ip".into(),
                "-4".into(),
                "-o".into(),
                "addr".into(),
                "show".into(),
                "dev".into(),
                iface.clone(),
            ])
            .ok()
            .and_then(|out| parse_ipv4_from_ip_output(&out))
        };
        json!({
            "iface": iface,
            "ssid": ssid,
            "band_ghz": band_ghz,
            "link_mbps": link_mbps,
            "signal_dbm": signal_dbm,
            "ipv4": ipv4,
            "is_default_route": default_routes.contains(iface)
        })
    } else {
        json!({
            "iface": null,
            "ssid": null,
            "band_ghz": null,
            "link_mbps": null,
            "signal_dbm": null,
            "ipv4": null,
            "is_default_route": false
        })
    };

    json!({
        "board": {
            "model": model,
            "apu": apu,
            "ram_gb": ram_gb,
            "ram_type": ram_type
        },
        "nvme": {
            "model": nvme_model,
            "capacity_bytes": nvme_cap.or_else(|| root_usage.map(|(t, _)| t)),
            "used_bytes": nvme_used,
            "home_used_bytes": home_usage.map(|(_, u)| u),
            "temp_composite_c": t_comp,
            "temp_ctrl_c": t_ctrl,
            "temp_nand_c": t_nand,
            "pcie_gen": pcie_gen,
            "pcie_lanes": pcie_lanes
        },
        "tf_card": tf_card,
        "wifi": wifi,
        "memory": memory,
        "charge_limit_pct": charge_limit_pct
    })
}

pub fn collect_with(
    sys_root: &Path,
    proc_root: &Path,
    now: f64,
    runner: &mut dyn FnMut(&[String]) -> Result<String>,
) -> Value {
    let mut errors = Map::new();
    let ac_online = is_ac_online(sys_root);
    let supply_protocol = probe_extcon_protocol(sys_root, ac_online);
    let displays = probe_displays(sys_root);
    let default_routes = fs::read_to_string(proc_root.join("net/route"))
        .map(|s| parse_default_route_ifaces(&s))
        .unwrap_or_default();
    let mounts = fs::read_to_string(proc_root.join("mounts"))
        .map(|s| parse_mounts(&s))
        .unwrap_or_default();

    let (mut dock, peripherals) =
        probe_usb_tree(sys_root, proc_root, &default_routes, &mounts, runner);
    if let Some(Value::Object(ref mut dock_obj)) = dock
        && !displays.is_empty()
    {
        dock_obj.insert("has_display_pass".into(), Value::Bool(true));
    }

    let has_usb_or_display = dock.is_some() || !peripherals.is_empty() || !displays.is_empty();
    let is_direct_charger = ac_online && !has_usb_or_display;
    let is_reverse_power = !ac_online && has_usb_or_display;

    let internal = probe_internal(sys_root, proc_root, &default_routes, &mounts, runner);
    let bluetooth = bluetooth::probe_bluetooth(sys_root, runner, &mut errors);

    json!({
        "observed_at": now,
        "usb_c": {
            "supply_protocol": supply_protocol,
            "is_direct_charger": is_direct_charger,
            "is_reverse_power": is_reverse_power,
            "displays": displays,
            "dock": dock,
            "peripherals": peripherals
        },
        "internal": internal,
        "bluetooth": bluetooth,
        "errors": errors
    })
}
