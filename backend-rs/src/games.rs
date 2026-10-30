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
    if fields.get("drm-driver") != Some(&"amdgpu") {
        return Ok(None);
    }
    let mut engines = json!({"gfx":0,"compute":0});
    for name in ["gfx", "compute"] {
        if let Some(value) = fields.get(format!("drm-engine-{name}").as_str()) {
            let fields: Vec<_> = value.split_whitespace().collect();
            if fields.len() != 2 || fields[1] != "ns" {
                return Ok(None);
            }
            let value = fields[0].parse::<i64>().map_err(|e| Error(e.to_string()))?;
            if value < 0 {
                return Ok(None);
            }
            engines[name] = json!(value);
        }
    }
    Ok(Some((format!("{device}/{client}"), engines)))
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
pub struct GameTracker {
    pub proc_root: PathBuf,
    pub steam_root: PathBuf,
    identities: BTreeMap<(i64, i64), String>,
    names: BTreeMap<String, String>,
    shortcut_files: BTreeMap<PathBuf, ShortcutFile>,
    shortcut_names: BTreeMap<String, String>,
    pub name_revision: u64,
    scan_number: u64,
}
impl GameTracker {
    pub fn new(proc_root: &Path, steam_root: &Path) -> Self {
        let mut value = Self {
            proc_root: proc_root.into(),
            steam_root: steam_root.into(),
            identities: BTreeMap::new(),
            names: BTreeMap::new(),
            shortcut_files: BTreeMap::new(),
            shortcut_names: BTreeMap::new(),
            name_revision: 0,
            scan_number: 0,
        };
        value.load_names();
        value.refresh_shortcuts();
        value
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
        let mut groups = BTreeMap::new();
        let mut current = BTreeMap::new();
        for proc in util::children(&self.proc_root) {
            let Some(pid) = proc
                .file_name()
                .and_then(|p| p.to_str())
                .and_then(|p| p.parse::<i64>().ok())
            else {
                continue;
            };
            let _result: Result<()> = (|| {
                let (start, cpu_ticks) = parse_stat(&fs::read_to_string(proc.join("stat"))?)?;
                let key = (pid, start);
                let mut cached = self.identities.get(&key).cloned();
                if cached.is_none() || (cached.as_deref() == Some("") && self.scan_number % 5 == 0)
                {
                    let environment = fs::read(proc.join("environ"))?;
                    let mut app = String::new();
                    let mut game = String::new();
                    for entry in environment.split(|b| *b == 0) {
                        if let Some(index) = entry.iter().position(|b| *b == b'=') {
                            let (name, value) = (
                                &entry[..index],
                                String::from_utf8_lossy(&entry[index + 1..]).to_string(),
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
                    cached = Some(if valid(&app) {
                        app
                    } else if valid(&game) {
                        game
                    } else {
                        String::new()
                    });
                }
                let id = cached.unwrap();
                current.insert(key, id.clone());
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
                let mut clients = serde_json::Map::new();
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
                            match fs::read_to_string(proc.join("fdinfo").join(fd.file_name()))
                                .map_err(Error::from)
                                .and_then(|s| parse_fdinfo(&s))
                            {
                                Ok(Some((client, engines))) => {
                                    merge_clients(&mut clients, &client, &engines)
                                }
                                _ => complete = false,
                            }
                        }
                    }
                }
                if parse_stat(&fs::read_to_string(proc.join("stat"))?)?.0 != start {
                    return Ok(());
                }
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
}
