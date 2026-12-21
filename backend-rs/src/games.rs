use crate::util::{self, Error, Result, array, error, text};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
};

pub fn parse_stat(value: &str) -> Result<(i64, i64)> {
    let offset = value
        .rfind(')')
        .ok_or_else(|| Error("invalid process stat".into()))?
        + 1;
    let fields: Vec<_> = value[offset..].split_whitespace().collect();
    let integer = |index: usize| {
        fields
            .get(index)
            .ok_or_else(|| Error("incomplete process stat".into()))?
            .parse::<i64>()
            .map_err(|e| Error(e.to_string()))
    };
    Ok((
        integer(19)?,
        integer(11)?
            .checked_add(integer(12)?)
            .ok_or_else(|| Error("process counter overflow".into()))?,
    ))
}

const PF_KTHREAD: u64 = 0x0020_0000;

#[derive(Clone, Debug, PartialEq, Eq)]
struct ExecStamp {
    comm: String,
    env_span: (u64, u64),
}

#[derive(Clone, Debug)]
struct CachedIdentity {
    id: String,
    stamp: ExecStamp,
    rechecks_left: u8,
}

fn parse_stat_ext(value: &str) -> Result<(i64, i64, ExecStamp, bool)> {
    let (start, cpu_ticks) = parse_stat(value)?;
    let close = value.rfind(')').unwrap();
    let comm = value
        .find('(')
        .and_then(|open| value.get(open + 1..close))
        .unwrap_or("")
        .to_string();
    let fields: Vec<_> = value[close + 1..].split_whitespace().collect();
    let u64_at = |idx: usize| {
        fields
            .get(idx)
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0)
    };
    let is_kthread = (u64_at(6) & PF_KTHREAD) != 0;
    let stamp = ExecStamp {
        comm,
        env_span: (u64_at(47), u64_at(48)),
    };
    Ok((start, cpu_ticks, stamp, is_kthread))
}
fn parse_engine_ns(fields: &BTreeMap<&str, &str>, key: &str) -> Result<Option<i64>> {
    let Some(value) = fields.get(key) else {
        return Ok(Some(0));
    };
    let parts: Vec<_> = value.split_whitespace().collect();
    if parts.len() != 2 || parts[1] != "ns" {
        return Ok(None);
    }
    let ns = parts[0].parse::<i64>().map_err(|e| Error(e.to_string()))?;
    if ns < 0 {
        return Ok(None);
    }
    Ok(Some(ns))
}
pub fn parse_fdinfo(value: &str) -> Result<Option<(String, Value)>> {
    let fields: BTreeMap<_, _> = value
        .lines()
        .filter_map(|l| l.split_once(':').map(|(k, v)| (k, v.trim())))
        .collect();
    let (Some(client), Some(device)) = (
        fields.get("drm-client-id").filter(|v| !v.is_empty()),
        fields.get("drm-pdev").filter(|v| !v.is_empty()),
    ) else {
        return Ok(None);
    };
    let (gfx_key, compute_key) = match fields.get("drm-driver").copied() {
        Some("amdgpu") => ("drm-engine-gfx", "drm-engine-compute"),
        Some("i915" | "xe") => {
            // Intel DRM fdinfo only supports ns attribution when render/compute engine ns counters exist;
            // display-only fds, cycle-only xe fds, or foreign amdgpu-keyed rows return None.
            if !fields.contains_key("drm-engine-render")
                && !fields.contains_key("drm-engine-compute")
            {
                return Ok(None);
            }
            ("drm-engine-render", "drm-engine-compute")
        }
        _ => return Ok(None),
    };
    let (Some(gfx), Some(compute)) = (
        parse_engine_ns(&fields, gfx_key)?,
        parse_engine_ns(&fields, compute_key)?,
    ) else {
        return Ok(None);
    };
    Ok(Some((
        format!("{device}/{client}"),
        json!({"gfx": gfx, "compute": compute}),
    )))
}
fn terminated<'a>(data: &'a [u8], offset: &mut usize) -> Result<&'a [u8]> {
    let end = data
        .get(*offset..)
        .and_then(|d| d.iter().position(|b| *b == 0))
        .map(|n| n + *offset)
        .ok_or_else(|| Error("incomplete shortcut string".into()))?;
    let value = &data[*offset..end];
    *offset = end + 1;
    Ok(value)
}
pub fn shortcut_strings(data: &[u8], field: &[u8]) -> Result<BTreeMap<String, String>> {
    if data.is_empty() {
        return error("empty shortcut data");
    }
    let mut names = BTreeMap::new();
    let mut path: Vec<Vec<u8>> = Vec::new();
    let mut offset = 0;
    let mut app_id: Option<u64> = None;
    let mut name: Option<String> = None;
    while offset < data.len() {
        let kind = data[offset];
        offset += 1;
        if kind == 8 {
            if path.is_empty() {
                if offset != data.len() {
                    return error("trailing shortcut data");
                }
                return Ok(names);
            }
            if path.len() == 2 && path[0] == b"shortcuts" {
                if let (Some(app), Some(name)) = (app_id, name.as_ref().filter(|n| !n.is_empty())) {
                    if app != 0 {
                        names.insert(app.to_string(), name.clone());
                        names.insert(((app << 32) | 0x02000000u64).to_string(), name.clone());
                    }
                }
            }
            path.pop();
            continue;
        }
        let key = terminated(data, &mut offset)?.to_ascii_lowercase();
        if kind == 0 {
            path.push(key);
            if path.len() == 2 && path[0] == b"shortcuts" {
                app_id = None;
                name = None;
            }
            continue;
        }
        let shortcut = path.len() == 2 && path[0] == b"shortcuts";
        match kind {
            1 => {
                let bytes = terminated(data, &mut offset)?;
                if shortcut && key == field {
                    name = Some(
                        std::str::from_utf8(bytes)
                            .map_err(|e| Error(e.to_string()))?
                            .trim()
                            .chars()
                            .take(4096)
                            .collect(),
                    );
                }
            }
            5 => {
                let begin = offset;
                while offset + 2 <= data.len() && data[offset..offset + 2] != [0, 0] {
                    offset += 2;
                }
                if offset + 2 > data.len() {
                    return error("incomplete shortcut string");
                }
                if shortcut && key == field {
                    let code: Vec<_> = data[begin..offset]
                        .chunks_exact(2)
                        .map(|c| u16::from_le_bytes([c[0], c[1]]))
                        .collect();
                    name = Some(
                        String::from_utf16(&code)
                            .map_err(|e| Error(e.to_string()))?
                            .trim_start_matches('\u{feff}')
                            .trim()
                            .chars()
                            .take(4096)
                            .collect(),
                    );
                }
                offset += 2;
            }
            2 | 3 | 4 | 6 | 7 | 10 => {
                let width = if [7, 10].contains(&kind) { 8 } else { 4 };
                if offset + width > data.len() {
                    return error("incomplete shortcut value");
                }
                if shortcut && key == b"appid" && kind == 2 {
                    app_id = Some(
                        u32::from_le_bytes(data[offset..offset + 4].try_into().unwrap()) as u64,
                    );
                }
                offset += width;
            }
            _ => return error("unsupported shortcut value type"),
        }
    }
    if !path.is_empty() {
        return error("incomplete shortcut object");
    }
    Ok(names)
}
fn quoted_fields(value: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        if c == '"' {
            let mut field = String::new();
            let mut closed = false;
            while let Some(c) = chars.next() {
                if c == '"' {
                    closed = true;
                    break;
                }
                if c == '\\' {
                    if let Some(next) = chars.next() {
                        if next != '"' && next != '\\' {
                            field.push('\\');
                        }
                        field.push(next);
                    }
                } else {
                    field.push(c);
                }
            }
            if closed {
                fields.push(field);
            }
        }
    }
    fields
}
#[derive(Clone, PartialEq)]
struct ShortcutFile {
    signature: (i64, i64, u64),
    names: BTreeMap<String, String>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
struct ProcessFdCache {
    drm_fds: BTreeMap<String, PathBuf>,
    first_seen_scan: u64,
    last_fd_scan: u64,
    last_fd_scan_ok: bool,
}
pub struct GameTracker {
    pub proc_root: PathBuf,
    pub steam_root: PathBuf,
    identities: BTreeMap<(i64, i64), CachedIdentity>,
    fd_cache: BTreeMap<(i64, i64), ProcessFdCache>,
    names: BTreeMap<String, String>,
    shortcut_files: BTreeMap<PathBuf, ShortcutFile>,
    shortcut_names: BTreeMap<String, String>,
    pub name_revision: u64,
    pub dual_speed_proc: bool,
    scan_number: u64,
}
impl GameTracker {
    pub fn new(proc_root: &Path, steam_root: &Path) -> Self {
        let mut value = Self {
            proc_root: proc_root.into(),
            steam_root: steam_root.into(),
            identities: BTreeMap::new(),
            fd_cache: BTreeMap::new(),
            names: BTreeMap::new(),
            shortcut_files: BTreeMap::new(),
            shortcut_names: BTreeMap::new(),
            name_revision: 0,
            dual_speed_proc: false,
            scan_number: 0,
        };
        value.load_names();
        value.refresh_shortcuts();
        value
    }
    pub fn reset_cache(&mut self) {
        self.identities.clear();
        self.fd_cache.clear();
    }
    fn load_names(&mut self) {
        let mut roots = vec![self.steam_root.join("steamapps")];
        if let Ok(config) = fs::read_to_string(roots[0].join("libraryfolders.vdf")) {
            let fields = quoted_fields(&config);
            for pair in fields.windows(2) {
                if pair[0] == "path" {
                    roots.push(Path::new(&pair[1]).join("steamapps"));
                }
            }
        }
        for root in roots {
            for path in util::children(root) {
                if !path.file_name().is_some_and(|n| {
                    let n = n.to_string_lossy();
                    n.starts_with("appmanifest_") && n.ends_with(".acf")
                }) {
                    continue;
                }
                if let Ok(value) = fs::read_to_string(path) {
                    let fields = quoted_fields(&value);
                    let field = |key: &str| {
                        fields
                            .windows(2)
                            .find(|p| p[0] == key)
                            .map(|p| p[1].clone())
                    };
                    if let (Some(app), Some(name)) = (field("appid"), field("name")) {
                        if !app.is_empty() && app.bytes().all(|b| b.is_ascii_digit()) {
                            self.names.insert(app, name);
                        }
                    }
                }
            }
        }
    }
    fn refresh_shortcuts(&mut self) {
        let mut files = BTreeMap::new();
        for account in util::children(self.steam_root.join("userdata")) {
            let path = account.join("config/shortcuts.vdf");
            if !path.exists() {
                continue;
            }
            let cached = self.shortcut_files.get(&path);
            let result = (|| {
                let info = fs::metadata(&path)?;
                let signature = (info.mtime(), info.mtime_nsec(), info.len());
                if let Some(cached) = cached {
                    if cached.signature == signature {
                        return Ok(cached.clone());
                    }
                }
                let names = shortcut_strings(&fs::read(&path)?, b"appname")?
                    .into_iter()
                    .map(|(id, name)| (id, name.chars().take(512).collect()))
                    .collect();
                Ok(ShortcutFile { signature, names })
            })();
            let cached: Result<ShortcutFile> = result;
            if let Some(value) = cached
                .ok()
                .or_else(|| self.shortcut_files.get(&path).cloned())
            {
                files.insert(path, value);
            }
        }
        if files == self.shortcut_files {
            return;
        }
        self.shortcut_files = files;
        let mut names = BTreeMap::new();
        let mut conflicts = BTreeSet::new();
        for file in self.shortcut_files.values() {
            for (id, name) in &file.names {
                if names.get(id).is_some_and(|n| n != name) {
                    conflicts.insert(id.clone());
                }
                names.insert(id.clone(), name.clone());
            }
        }
        for id in conflicts {
            names.remove(&id);
        }
        if names != self.shortcut_names {
            self.shortcut_names = names;
            self.name_revision += 1;
        }
    }
    pub fn resolve_names(&self, identities: impl IntoIterator<Item = String>) -> Vec<Value> {
        identities
            .into_iter()
            .filter_map(|id| {
                self.shortcut_names
                    .get(&id)
                    .or_else(|| self.names.get(&id))
                    .filter(|n| !n.is_empty())
                    .map(|name| json!({"game_id":id,"name":name}))
            })
            .collect()
    }
    pub fn observe_names(&mut self, games: &[Value]) {
        for game in games {
            let id = text(&game["game_id"]);
            let Some(name) = game["name"].as_str() else {
                continue;
            };
            if !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()) && !name.trim().is_empty() {
                let name: String = name.trim().chars().take(200).collect();
                if self.names.get(id) != Some(&name) {
                    self.names.insert(id.into(), name);
                    self.name_revision += 1;
                }
            }
        }
    }
    pub fn scan(&mut self) -> Vec<Value> {
        self.scan_number += 1;
        if self.scan_number % 5 == 0 {
            self.refresh_shortcuts();
        }
        let fast_only =
            self.dual_speed_proc && self.scan_number > 1 && self.scan_number % 5 != 0;
        let candidate_procs: Vec<PathBuf> = if fast_only {
            self.identities
                .iter()
                .filter(|(_, entry)| !entry.id.is_empty())
                .map(|((pid, _), _)| self.proc_root.join(pid.to_string()))
                .collect()
        } else {
            util::children(&self.proc_root)
        };
        let mut groups = BTreeMap::new();
        let mut current = if fast_only {
            self.identities
                .iter()
                .filter(|(_, entry)| entry.id.is_empty())
                .map(|(k, v)| (*k, v.clone()))
                .collect()
        } else {
            BTreeMap::new()
        };
        let mut next_fd_cache = BTreeMap::new();
        for proc in candidate_procs {
            let Some(pid) = proc
                .file_name()
                .and_then(|p| p.to_str())
                .and_then(|p| p.parse::<i64>().ok())
            else {
                continue;
            };
            let _result: Result<()> = (|| {
                let (start, cpu_ticks, stamp, is_kthread) =
                    parse_stat_ext(&fs::read_to_string(proc.join("stat"))?)?;
                let key = (pid, start);
                if is_kthread {
                    current.insert(
                        key,
                        CachedIdentity {
                            id: String::new(),
                            stamp,
                            rechecks_left: 0,
                        },
                    );
                    return Ok(());
                }
                let cached_entry = match self.identities.get(&key) {
                    Some(prev) if !prev.id.is_empty() => Some(CachedIdentity {
                        id: prev.id.clone(),
                        stamp: stamp.clone(),
                        rechecks_left: 0,
                    }),
                    Some(prev) if prev.stamp == stamp => {
                        if prev.rechecks_left > 0 && self.scan_number % 5 == 0 {
                            None
                        } else {
                            Some(prev.clone())
                        }
                    }
                    _ => None,
                };
                let entry = match cached_entry {
                    Some(hit) => hit,
                    None => {
                        let is_initial = !self.identities.contains_key(&key);
                        let environment = match fs::read(proc.join("environ")) {
                            Ok(bytes) => bytes,
                            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
                                current.insert(
                                    key,
                                    CachedIdentity {
                                        id: String::new(),
                                        stamp,
                                        rechecks_left: 0,
                                    },
                                );
                                return Ok(());
                            }
                            Err(e) => return Err(e.into()),
                        };
                        let mut app = String::new();
                        let mut game = String::new();
                        for item in environment.split(|b| *b == 0) {
                            if let Some(index) = item.iter().position(|b| *b == b'=') {
                                let (name, value) = (
                                    &item[..index],
                                    String::from_utf8_lossy(&item[index + 1..]).to_string(),
                                );
                                if name == b"SteamAppId" {
                                    app = value;
                                } else if name == b"SteamGameId" {
                                    game = value;
                                }
                            }
                        }
                        let valid = |id: &str| {
                            !id.is_empty() && id != "0" && id.bytes().all(|b| b.is_ascii_digit())
                        };
                        let id = if valid(&app) {
                            app
                        } else if valid(&game) {
                            game
                        } else {
                            String::new()
                        };
                        let rechecks_left = u8::from(id.is_empty() && is_initial);
                        CachedIdentity {
                            id,
                            stamp,
                            rechecks_left,
                        }
                    }
                };
                let id = entry.id.clone();
                current.insert(key, entry);
                if id.is_empty() {
                    return Ok(());
                }
                let name = self
                    .shortcut_names
                    .get(&id)
                    .or_else(|| self.names.get(&id))
                    .cloned()
                    .unwrap_or_else(|| format!("游戏 {id}"));
                let group=groups.entry(id.clone()).or_insert_with(||json!({"game_id":id,"name":name,"processes":[],"cpu_total_ticks":null,"gpu_complete":true,"gpu_clients":{}}));
                let existing_cache = self.fd_cache.get(&key);
                let first_seen_scan = existing_cache
                    .map(|entry| entry.first_seen_scan)
                    .unwrap_or(self.scan_number);
                let needs_full_scan = match existing_cache {
                    None => true,
                    Some(entry) => {
                        !entry.last_fd_scan_ok
                            || (entry.drm_fds.is_empty()
                                && self.scan_number.saturating_sub(entry.first_seen_scan) < 10)
                            || self.scan_number.saturating_sub(entry.last_fd_scan) >= 10
                    }
                };
                let (clients, complete, updated_cache) = if needs_full_scan {
                    let (clients, complete, drm_fds) = scan_process_fds_full(&proc);
                    (
                        clients,
                        complete,
                        ProcessFdCache {
                            drm_fds,
                            first_seen_scan,
                            last_fd_scan: self.scan_number,
                            last_fd_scan_ok: complete,
                        },
                    )
                } else {
                    let entry = existing_cache.unwrap();
                    if let Some(clients) = scan_process_fds_fast(&proc, &entry.drm_fds) {
                        (clients, true, entry.clone())
                    } else {
                        let (clients, complete, drm_fds) = scan_process_fds_full(&proc);
                        (
                            clients,
                            complete,
                            ProcessFdCache {
                                drm_fds,
                                first_seen_scan,
                                last_fd_scan: self.scan_number,
                                last_fd_scan_ok: complete,
                            },
                        )
                    }
                };
                if parse_stat(&fs::read_to_string(proc.join("stat"))?)?.0 != start {
                    return Ok(());
                }
                next_fd_cache.insert(key, updated_cache);
                group["gpu_complete"] = json!(group["gpu_complete"] == true && complete);
                let ns = if complete {
                    Some(
                        clients
                            .values()
                            .map(|e| {
                                e["gfx"]
                                    .as_i64()
                                    .unwrap()
                                    .max(e["compute"].as_i64().unwrap())
                            })
                            .sum::<i64>(),
                    )
                } else {
                    None
                };
                group["processes"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!({"pid":pid,"start_ticks":start,"cpu_ticks":cpu_ticks,"gpu_ns":ns}));
                for (client, engines) in clients {
                    merge_clients(
                        group["gpu_clients"].as_object_mut().unwrap(),
                        &client,
                        &engines,
                    );
                }
                Ok(())
            })();
        }
        self.identities = current;
        self.fd_cache = next_fd_cache;
        let total = fs::read_to_string(self.proc_root.join("stat"))
            .ok()
            .and_then(|s| s.lines().next().map(str::to_string))
            .and_then(|s| {
                s.split_whitespace()
                    .skip(1)
                    .take(8)
                    .map(str::parse::<i64>)
                    .collect::<std::result::Result<Vec<_>, _>>()
                    .ok()
            })
            .and_then(|v| v.into_iter().try_fold(0i64, i64::checked_add));
        let mut owners: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        for (id, game) in &groups {
            for client in game["gpu_clients"].as_object().unwrap().keys() {
                owners.entry(client.clone()).or_default().insert(id.clone());
            }
        }
        for game in groups.values_mut() {
            game["cpu_total_ticks"] = json!(total);
            if game["gpu_clients"]
                .as_object()
                .unwrap()
                .keys()
                .any(|c| owners[c].len() > 1)
            {
                game["gpu_complete"] = json!(false);
            }
        }
        groups
            .into_values()
            .filter(|g| !array(&g["processes"]).is_empty())
            .collect()
    }
}
fn scan_process_fds_full(
    proc: &Path,
) -> (serde_json::Map<String, Value>, bool, BTreeMap<String, PathBuf>) {
    let mut clients = serde_json::Map::new();
    let mut drm_fds = BTreeMap::new();
    let mut complete = true;
    match fs::read_dir(proc.join("fd")) {
        Err(_) => complete = false,
        Ok(fds) => {
            for fd in fds {
                let Ok(fd) = fd else {
                    complete = false;
                    continue;
                };
                let target = match fs::read_link(fd.path()) {
                    Ok(target) => target,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                    Err(_) => {
                        complete = false;
                        continue;
                    }
                };
                if !target.to_string_lossy().starts_with("/dev/dri/") {
                    continue;
                }
                let fd_name = fd.file_name().to_string_lossy().into_owned();
                drm_fds.insert(fd_name.clone(), target);
                match fs::read_to_string(proc.join("fdinfo").join(&fd_name))
                    .map_err(Error::from)
                    .and_then(|s| parse_fdinfo(&s))
                {
                    Ok(Some((client, engines))) => {
                        merge_clients(&mut clients, &client, &engines);
                    }
                    _ => complete = false,
                }
            }
        }
    }
    (clients, complete, drm_fds)
}
fn scan_process_fds_fast(
    proc: &Path,
    drm_fds: &BTreeMap<String, PathBuf>,
) -> Option<serde_json::Map<String, Value>> {
    let mut clients = serde_json::Map::new();
    for (fd_name, expected_target) in drm_fds {
        let actual_target = fs::read_link(proc.join("fd").join(fd_name)).ok()?;
        if &actual_target != expected_target {
            return None;
        }
        let content = fs::read_to_string(proc.join("fdinfo").join(fd_name)).ok()?;
        let (client, engines) = parse_fdinfo(&content).ok()??;
        merge_clients(&mut clients, &client, &engines);
    }
    Some(clients)
}
fn merge_clients(clients: &mut serde_json::Map<String, Value>, client: &str, engines: &Value) {
    let existing = clients
        .entry(client)
        .or_insert_with(|| json!({"gfx":0,"compute":0}));
    for name in ["gfx", "compute"] {
        existing[name] = json!(
            existing[name]
                .as_i64()
                .unwrap()
                .max(engines[name].as_i64().unwrap())
        );
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stat_comm_can_contain_parentheses_and_spaces() {
        let mut fields = vec!["0"; 20];
        fields[11] = "30";
        fields[12] = "12";
        fields[19] = "99";
        assert_eq!(
            parse_stat(&format!("100 (Steam (Game) runner) {}", fields.join(" "))).unwrap(),
            (99, 42)
        );
    }
    #[test]
    fn omitted_gpu_engines_are_zero_but_wrong_units_are_unknown() {
        let identity = "drm-client-id: 1\ndrm-pdev: 0000:03:00.0\ndrm-driver: amdgpu\n";
        assert_eq!(
            parse_fdinfo(identity).unwrap().unwrap().1,
            json!({"gfx":0,"compute":0})
        );
        assert!(
            parse_fdinfo(&format!("{identity}drm-engine-gfx: 10 us\n"))
                .unwrap()
                .is_none()
        );
    }
    #[test]
    fn shortcut_binary_handles_unsigned_and_64bit_identities() {
        let mut data = b"\0shortcuts\0\0entry\0\x02appid\0".to_vec();
        data.extend_from_slice(&0x81234567u32.to_le_bytes());
        data.extend_from_slice(b"\x01appname\0Portable Game\0\x08\x08\x08");
        let names = shortcut_strings(&data, b"appname").unwrap();
        assert_eq!(names[&0x81234567u32.to_string()], "Portable Game");
        assert_eq!(
            names[&((0x81234567u64 << 32) | 0x02000000).to_string()],
            "Portable Game"
        );
        assert!(shortcut_strings(&data[..data.len() - 2], b"appname").is_err());
    }
    #[test]
    fn intel_i915_and_xe_fdinfo_parse_ns_engines_and_reject_cycle_only_xe() {
        let i915 = "drm-client-id: 7\ndrm-pdev: 0000:00:02.0\ndrm-driver: i915\ndrm-engine-render: 120 ns\ndrm-engine-compute: 80 ns\n";
        assert_eq!(
            parse_fdinfo(i915).unwrap().unwrap(),
            ("0000:00:02.0/7".into(), json!({"gfx": 120, "compute": 80}))
        );
        let i915_omitted = "drm-client-id: 7\ndrm-pdev: 0000:00:02.0\ndrm-driver: i915\n";
        assert!(parse_fdinfo(i915_omitted).unwrap().is_none());
        assert_eq!(
            parse_fdinfo(&format!("{i915_omitted}drm-engine-render: 0 ns\n")).unwrap().unwrap().1,
            json!({"gfx": 0, "compute": 0})
        );
        assert!(
            parse_fdinfo(&format!("{i915_omitted}drm-engine-render: 10 us\n"))
                .unwrap()
                .is_none()
        );
        assert!(
            parse_fdinfo(&format!("{i915_omitted}drm-engine-compute: -1 ns\n"))
                .unwrap()
                .is_none()
        );

        let xe_ns = "drm-client-id: 9\ndrm-pdev: 0000:00:02.0\ndrm-driver: xe\ndrm-engine-render: 250 ns\ndrm-engine-compute: 50 ns\n";
        assert_eq!(
            parse_fdinfo(xe_ns).unwrap().unwrap(),
            ("0000:00:02.0/9".into(), json!({"gfx": 250, "compute": 50}))
        );
        let xe_mixed = "drm-client-id: 9\ndrm-pdev: 0000:00:02.0\ndrm-driver: xe\ndrm-engine-render: 300 ns\ndrm-cycles-rcs: 99999\n";
        assert_eq!(
            parse_fdinfo(xe_mixed).unwrap().unwrap().1,
            json!({"gfx": 300, "compute": 0})
        );
        let xe_cycles_only = "drm-client-id: 9\ndrm-pdev: 0000:00:02.0\ndrm-driver: xe\ndrm-cycles-rcs: 99999\ndrm-cycles-ccs: 12345\n";
        assert!(parse_fdinfo(xe_cycles_only).unwrap().is_none());
        let xe_bad_unit = "drm-client-id: 9\ndrm-pdev: 0000:00:02.0\ndrm-driver: xe\ndrm-engine-render: 250 ms\n";
        assert!(parse_fdinfo(xe_bad_unit).unwrap().is_none());
    }
}
