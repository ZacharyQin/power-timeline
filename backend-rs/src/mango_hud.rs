//! Declarative MangoApp (`~/.config/MangoHud/presets.conf`) compiler and tiered `/dev/shm`
//! hardware telemetry feeder. Zero background work or disk/tmpfs writes when disabled.

use crate::{
    engine::Config,
    model::ClockReading,
    power_info,
    telemetry::Telemetry,
    util::{self, Error, Result, num, text},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
#[cfg(not(feature = "fixture"))]
use std::{
    ffi::CString,
    os::unix::{ffi::OsStrExt, io::AsRawFd},
};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, OpenOptions},
    io::Write,
    os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

pub const MANAGED_HEADER: &str =
    "# Managed by Power Timeline HUD Studio v1 — reset safely in Power Timeline Settings";
const STUDIO_STATE_FILE: &str = "mango-hud-studio.json";
const BACKUP_FILE_NAME: &str = "presets.conf.pt-backup";

#[derive(Clone, Copy, Debug)]
pub struct HudFieldMeta {
    pub id: &'static str,
    pub group: &'static str, // "native" | "pt"
    pub short_tag: &'static str,
    pub refresh_ms: u32, // 0 = frame, 500 = sampling_ms, >=1000 = backend tier
    pub width_px: u16,
    pub sample_preview: &'static str,
}

pub const HUD_FIELD_CATALOG: &[HudFieldMeta] = &[
    // Native MangoApp fields (rendered directly inside mangoapp with zero IPC)
    HudFieldMeta { id: "fps", group: "native", short_tag: "FPS", refresh_ms: 500, width_px: 72, sample_preview: "60" },
    HudFieldMeta { id: "frametime", group: "native", short_tag: "FT", refresh_ms: 500, width_px: 68, sample_preview: "16.7ms" },
    HudFieldMeta { id: "frame_timing", group: "native", short_tag: "GRAPH", refresh_ms: 0, width_px: 128, sample_preview: "▁▂▃▂▁▂" },
    HudFieldMeta { id: "gpu_stats", group: "native", short_tag: "GPU", refresh_ms: 500, width_px: 74, sample_preview: "76%" },
    HudFieldMeta { id: "gpu_power", group: "native", short_tag: "GPUW", refresh_ms: 500, width_px: 62, sample_preview: "8.4W" },
    HudFieldMeta { id: "gpu_temp", group: "native", short_tag: "GTMP", refresh_ms: 500, width_px: 60, sample_preview: "58°C" },
    HudFieldMeta { id: "gpu_core_clock", group: "native", short_tag: "GMHZ", refresh_ms: 500, width_px: 76, sample_preview: "1600MHz" },
    HudFieldMeta { id: "graph_gpu_temp", group: "native", short_tag: "GTMP~", refresh_ms: 500, width_px: 148, sample_preview: "▂▃▄▅▄▃" },
    HudFieldMeta { id: "cpu_stats", group: "native", short_tag: "CPU", refresh_ms: 500, width_px: 74, sample_preview: "34%" },
    HudFieldMeta { id: "cpu_power", group: "native", short_tag: "CPUW", refresh_ms: 500, width_px: 62, sample_preview: "4.2W" },
    HudFieldMeta { id: "cpu_temp", group: "native", short_tag: "CTMP", refresh_ms: 500, width_px: 60, sample_preview: "56°C" },
    HudFieldMeta { id: "cpu_mhz", group: "native", short_tag: "CMHZ", refresh_ms: 500, width_px: 76, sample_preview: "3200MHz" },
    HudFieldMeta { id: "core_load", group: "native", short_tag: "CORE", refresh_ms: 500, width_px: 108, sample_preview: "42/38/51%" },
    HudFieldMeta { id: "graph_cpu_temp", group: "native", short_tag: "CTMP~", refresh_ms: 500, width_px: 148, sample_preview: "▁▂▃▄▃▂" },
    HudFieldMeta { id: "vram", group: "native", short_tag: "VRAM", refresh_ms: 500, width_px: 84, sample_preview: "4.8G" },
    HudFieldMeta { id: "ram", group: "native", short_tag: "RAM", refresh_ms: 500, width_px: 84, sample_preview: "9.4G" },
    HudFieldMeta { id: "battery_native", group: "native", short_tag: "BATT", refresh_ms: 500, width_px: 104, sample_preview: "78%" },
    HudFieldMeta { id: "fan_native", group: "native", short_tag: "FAN", refresh_ms: 500, width_px: 82, sample_preview: "2600rpm" },
    HudFieldMeta { id: "hdr_fsr_vrr", group: "native", short_tag: "FSR", refresh_ms: 500, width_px: 84, sample_preview: "HDR · FSR" },
    HudFieldMeta { id: "refresh_rate", group: "native", short_tag: "HZ", refresh_ms: 500, width_px: 64, sample_preview: "90Hz" },
    HudFieldMeta { id: "gamescope_debug", group: "native", short_tag: "APP", refresh_ms: 500, width_px: 88, sample_preview: "11.2ms" },
    HudFieldMeta { id: "time", group: "native", short_tag: "TIME", refresh_ms: 1000, width_px: 66, sample_preview: "21:35" },

    // Power Timeline atomic tiered /dev/shm fields (freely combinable with `/` via `pt_a+pt_b`)
    HudFieldMeta { id: "pt_chip_temp", group: "pt", short_tag: "APU", refresh_ms: 2000, width_px: 72, sample_preview: "58°C" },
    HudFieldMeta { id: "pt_bat_temp", group: "pt", short_tag: "BTMP", refresh_ms: 2000, width_px: 74, sample_preview: "31°C" },
    HudFieldMeta { id: "pt_nvme_temp", group: "pt", short_tag: "NVME", refresh_ms: 15000, width_px: 76, sample_preview: "39°C" },
    HudFieldMeta { id: "pt_wifi_temp", group: "pt", short_tag: "WIFI", refresh_ms: 15000, width_px: 76, sample_preview: "43°C" },
    HudFieldMeta { id: "pt_sys_power", group: "pt", short_tag: "SYS", refresh_ms: 1000, width_px: 80, sample_preview: "14.6W" },
    HudFieldMeta { id: "pt_rest_power", group: "pt", short_tag: "REST", refresh_ms: 1000, width_px: 80, sample_preview: "3.8W" },
    HudFieldMeta { id: "pt_bat_net", group: "pt", short_tag: "BAT", refresh_ms: 1000, width_px: 114, sample_preview: "78% -14.6W" },
    HudFieldMeta { id: "pt_usb_pd", group: "pt", short_tag: "PD", refresh_ms: 10000, width_px: 102, sample_preview: "20V·3.0A" },
    HudFieldMeta { id: "pt_fan_rpm", group: "pt", short_tag: "FAN", refresh_ms: 2000, width_px: 92, sample_preview: "2480rpm" },
    HudFieldMeta { id: "pt_ssd_health", group: "pt", short_tag: "SSD", refresh_ms: 60000, width_px: 104, sample_preview: "98% 10.1T" },
    HudFieldMeta { id: "pt_gamepad_bat", group: "pt", short_tag: "PAD", refresh_ms: 30000, width_px: 72, sample_preview: "85%" },
    HudFieldMeta { id: "pt_sailing", group: "pt", short_tag: "SAIL", refresh_ms: 2000, width_px: 92, sample_preview: "Sail 80%" },
];

pub fn find_field(id: &str) -> Option<&'static HudFieldMeta> {
    HUD_FIELD_CATALOG.iter().find(|f| f.id == id)
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct HudPresetSpec {
    pub mode: String, // "custom" | "stock"
    pub orientation: String, // "horizontal" | "vertical"
    pub position: String, // "top-left" | "top-center" | "top-right" | "bottom-left" | "bottom-right"
    pub compact: bool,
    #[serde(default)]
    pub histogram: bool,
    pub sampling_ms: u32, // 250 | 500 | 1000 | 2000
    pub label_style: String, // "short_tag" | "value_only"
    pub background_alpha: f64, // 0.0..=1.0
    pub font_scale: f64, // 0.85..=1.15
    pub fields: Vec<String>,
}

const MAX_ATOMS_PER_GROUP: usize = 4;

fn expand_legacy_token(raw: &str) -> &str {
    match raw {
        "pt_chip_bat_temp" => "pt_chip_temp+pt_bat_temp",
        "pt_nvme_wifi_temp" => "pt_nvme_temp+pt_wifi_temp",
        other => other,
    }
}

pub fn parse_pt_group_atoms(token: &str) -> Option<Vec<String>> {
    let expanded = expand_legacy_token(token);
    let mut out = Vec::new();
    for part in expanded.split('+') {
        let meta = find_field(part)?;
        if meta.group != "pt" {
            return None;
        }
        if !out.iter().any(|x| x == part) && out.len() < MAX_ATOMS_PER_GROUP {
            out.push(part.to_string());
        }
    }
    if out.is_empty() { None } else { Some(out) }
}

impl HudPresetSpec {
    pub fn sanitize(&mut self) {
        if !matches!(self.mode.as_str(), "custom" | "stock") {
            self.mode = "custom".into();
        }
        if !matches!(self.orientation.as_str(), "horizontal" | "vertical") {
            self.orientation = "horizontal".into();
        }
        if !matches!(
            self.position.as_str(),
            "top-left" | "top-center" | "top-right" | "bottom-left" | "bottom-right"
        ) {
            self.position = "top-left".into();
        }
        if !matches!(self.sampling_ms, 250 | 500 | 1000 | 2000) {
            self.sampling_ms = 500;
        }
        if !matches!(self.label_style.as_str(), "short_tag" | "value_only") {
            self.label_style = "short_tag".into();
        }
        if !self.background_alpha.is_finite() {
            self.background_alpha = 0.45;
        }
        self.background_alpha = (self.background_alpha.clamp(0.0, 1.0) * 100.0).round() / 100.0;
        if !self.font_scale.is_finite() {
            self.font_scale = 1.0;
        }
        self.font_scale = (self.font_scale.clamp(0.85, 1.15) * 100.0).round() / 100.0;

        let mut seen_atoms = BTreeSet::new();
        let mut cleaned = Vec::with_capacity(self.fields.len());
        for raw in &self.fields {
            let token = expand_legacy_token(raw);
            if token.contains('+') {
                let mut atoms = Vec::new();
                for part in token.split('+') {
                    if atoms.len() >= MAX_ATOMS_PER_GROUP {
                        break;
                    }
                    if find_field(part).is_some_and(|m| m.group == "pt")
                        && seen_atoms.insert(part.to_string())
                    {
                        atoms.push(part);
                    }
                }
                if !atoms.is_empty() {
                    cleaned.push(atoms.join("+"));
                }
            } else if find_field(token).is_some() && seen_atoms.insert(token.to_string()) {
                cleaned.push(token.to_string());
            }
        }
        self.fields = cleaned;
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct MangoHudStudioConfig {
    pub enabled: bool,
    pub presets: BTreeMap<String, HudPresetSpec>,
}

/// Exact Valve SteamOS `mangoapp` default preset layouts (`overlay_params.cpp:1350-1435`).
pub fn stock_preset_spec(level: &str) -> HudPresetSpec {
    match level {
        "1" => HudPresetSpec {
            mode: "stock".into(),
            orientation: "horizontal".into(),
            position: "top-left".into(),
            compact: true,
            histogram: false,
            sampling_ms: 500,
            label_style: "short_tag".into(),
            background_alpha: 0.50,
            font_scale: 1.0,
            fields: vec!["fps".into()],
        },
        "2" => HudPresetSpec {
            mode: "stock".into(),
            orientation: "horizontal".into(),
            position: "top-left".into(),
            compact: true,
            histogram: false,
            sampling_ms: 500,
            label_style: "short_tag".into(),
            background_alpha: 0.50,
            font_scale: 1.0,
            fields: vec![
                "fps".into(),
                "frame_timing".into(),
                "cpu_stats".into(),
                "cpu_power".into(),
                "gpu_stats".into(),
                "gpu_power".into(),
                "ram".into(),
                "vram".into(),
                "battery_native".into(),
            ],
        },
        "3" => HudPresetSpec {
            mode: "stock".into(),
            orientation: "vertical".into(),
            position: "top-left".into(),
            compact: false,
            histogram: false,
            sampling_ms: 500,
            label_style: "short_tag".into(),
            background_alpha: 0.50,
            font_scale: 1.0,
            fields: vec![
                "gpu_stats".into(),
                "gpu_power".into(),
                "gpu_temp".into(),
                "gpu_core_clock".into(),
                "cpu_stats".into(),
                "cpu_power".into(),
                "cpu_temp".into(),
                "cpu_mhz".into(),
                "vram".into(),
                "ram".into(),
                "battery_native".into(),
                "hdr_fsr_vrr".into(),
                "fps".into(),
                "frametime".into(),
                "frame_timing".into(),
            ],
        },
        _ => HudPresetSpec {
            mode: "stock".into(),
            orientation: "vertical".into(),
            position: "top-left".into(),
            compact: false,
            histogram: false,
            sampling_ms: 500,
            label_style: "short_tag".into(),
            background_alpha: 0.50,
            font_scale: 1.0,
            fields: vec![
                "gpu_stats".into(),
                "gpu_power".into(),
                "gpu_temp".into(),
                "gpu_core_clock".into(),
                "cpu_stats".into(),
                "cpu_power".into(),
                "cpu_temp".into(),
                "cpu_mhz".into(),
                "core_load".into(),
                "vram".into(),
                "ram".into(),
                "battery_native".into(),
                "fan_native".into(),
                "hdr_fsr_vrr".into(),
                "fps".into(),
                "frametime".into(),
                "frame_timing".into(),
                "gamescope_debug".into(),
                "refresh_rate".into(),
            ],
        },
    }
}

impl Default for MangoHudStudioConfig {
    fn default() -> Self {
        let mut presets = BTreeMap::new();
        for lvl in ["1", "2", "3", "4"] {
            presets.insert(lvl.into(), stock_preset_spec(lvl));
        }
        Self {
            enabled: false,
            presets,
        }
    }
}

impl MangoHudStudioConfig {
    pub fn sanitize(&mut self) {
        let defaults = Self::default();
        let mut clean = BTreeMap::new();
        for level in ["1", "2", "3", "4"] {
            let mut spec = self
                .presets
                .remove(level)
                .unwrap_or_else(|| defaults.presets[level].clone());
            spec.sanitize();
            clean.insert(level.to_string(), spec);
        }
        self.presets = clean;
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct HudSlotBinding {
    pub file_name: String,
    pub label: String,
    pub label_style: String,
    pub inline_first_tag: bool,
    pub groups: Vec<Vec<String>>,
}

impl HudSlotBinding {
    pub fn all_atom_ids(&self) -> impl Iterator<Item = &String> {
        self.groups.iter().flat_map(|g| g.iter())
    }
}

enum CompiledEntry {
    Native(String),
    PtSlot(Vec<Vec<String>>),
}

const MAX_EXEC_SLOTS_PER_PRESET: usize = 3;

fn is_temp_atom(id: &str) -> bool {
    matches!(
        id,
        "pt_chip_temp" | "pt_bat_temp" | "pt_nvme_temp" | "pt_wifi_temp"
    )
}

fn is_watt_atom(id: &str) -> bool {
    matches!(id, "pt_sys_power" | "pt_rest_power")
}

pub fn derive_pt_group_tag(atoms: &[String]) -> String {
    if atoms.is_empty() {
        return "PT".into();
    }
    if atoms.len() == 1 {
        return find_field(&atoms[0])
            .map(|m| m.short_tag)
            .unwrap_or("PT")
            .to_string();
    }
    if atoms.iter().all(|a| is_temp_atom(a)) {
        return "TEMP".into();
    }
    if atoms.iter().all(|a| is_watt_atom(a)) {
        return "PWR".into();
    }
    let t0 = find_field(&atoms[0]).map(|m| m.short_tag).unwrap_or("PT");
    if atoms.len() == 2 {
        let t1 = find_field(&atoms[1]).map(|m| m.short_tag).unwrap_or("PT");
        format!("{t0}/{t1}")
    } else {
        format!("{t0}+")
    }
}

fn is_numeric_measure_prefix(prefix: &str) -> bool {
    !prefix.is_empty()
        && prefix
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'-' | b'+' | b'/'))
}

pub fn format_pt_slash_group(
    atoms: &[String],
    values: &BTreeMap<String, String>,
) -> (String, String) {
    let tag = derive_pt_group_tag(atoms);
    let raw_vals: Vec<&str> = atoms
        .iter()
        .map(|fid| {
            values
                .get(fid)
                .map(String::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| find_field(fid).map(|m| m.sample_preview).unwrap_or("--"))
        })
        .collect();

    if raw_vals.len() <= 1 {
        return (tag, raw_vals.first().copied().unwrap_or("--").to_string());
    }

    for suffix in ["°C", "rpm", "W", "%"] {
        let mut any_real = false;
        let mut all_match = true;
        for &v in &raw_vals {
            if v == "--" {
                continue;
            }
            if let Some(pref) = v.strip_suffix(suffix) {
                if is_numeric_measure_prefix(pref) {
                    any_real = true;
                    continue;
                }
            }
            all_match = false;
            break;
        }
        if any_real && all_match {
            let stripped: Vec<&str> = raw_vals
                .iter()
                .map(|&v| v.strip_suffix(suffix).unwrap_or(v))
                .collect();
            return (tag, format!("{}{suffix}", stripped.join("/")));
        }
    }

    (tag, raw_vals.join("/"))
}

/// Compiles `MangoHudStudioConfig` into `~/.config/MangoHud/presets.conf` text plus
/// at most 3 `/dev/shm` slot bindings per preset level (`3 * 50ms < 250ms` hwinfo budget).
pub fn compile_presets_conf(
    cfg: &MangoHudStudioConfig,
    shm_dir: &Path,
) -> (String, Vec<HudSlotBinding>) {
    let mut lines = vec![MANAGED_HEADER.to_string()];
    let mut bindings = Vec::new();

    for level in ["1", "2", "3", "4"] {
        let Some(spec) = cfg.presets.get(level) else {
            continue;
        };
        if spec.mode != "custom" || spec.fields.is_empty() {
            continue;
        }

        let is_horizontal = spec.orientation == "horizontal";

        lines.push(String::new());
        lines.push(format!("[preset {level}]"));
        lines.push("legacy_layout=0".into());
        // Match main 24px font atlas instead of MangoHud v0.8.3's default 0.55x (13.2px) secondary font
        lines.push("font_size_secondary=24".into());
        lines.push(format!("fps_sampling_period={}", spec.sampling_ms));
        lines.push(format!("position={}", spec.position));
        lines.push(format!("background_alpha={:.2}", spec.background_alpha));
        lines.push(format!("font_scale={:.2}", spec.font_scale));
        if is_horizontal && !(spec.fields.len() == 1 && spec.fields[0] == "fps") {
            lines.push("horizontal".into());
            lines.push("table_columns=28".into());
        } else if !is_horizontal {
            lines.push("table_columns=3".into());
        }
        // Only emit hud_no_margin (like Valve stock preset 2); never emit hud_compact which strips GiB/C units and 5px padding
        if spec.compact {
            lines.push("hud_no_margin".into());
        }

        if is_horizontal && spec.fields.len() == 1 && spec.fields[0] == "fps" {
            lines.push("width=40".into());
            lines.push("frametime=0".into());
            lines.push("fps_only=1".into());
            continue;
        }

        let has_ft = spec.fields.iter().any(|f| f == "frametime");
        // NOTE: "frametime" and "histogram" are NOT in MangoHud's display_params map, so they
        // never push an empty ordered_functions entry or orphan horizontal separator.
        lines.push(if has_ft {
            "frametime=1".into()
        } else {
            "frametime=0".into()
        });
        if spec.histogram {
            lines.push("histogram".into());
        }

        // Allocate up to 3 independent exec slots per preset; each slash-merged `pt_a+pt_b`
        // capsule occupies only ONE exec slot!
        let mut entries: Vec<CompiledEntry> = Vec::new();
        let mut pt_slots = 0usize;
        let mut last_slot_idx: Option<usize> = None;

        for token in &spec.fields {
            if let Some(atoms) = parse_pt_group_atoms(token) {
                if pt_slots < MAX_EXEC_SLOTS_PER_PRESET {
                    pt_slots += 1;
                    entries.push(CompiledEntry::PtSlot(vec![atoms]));
                    last_slot_idx = Some(entries.len() - 1);
                } else if let Some(idx) = last_slot_idx {
                    if let Some(CompiledEntry::PtSlot(groups)) = entries.get_mut(idx) {
                        groups.push(atoms);
                    }
                }
            } else if find_field(token).is_some() {
                entries.push(CompiledEntry::Native(token.clone()));
            }
        }

        let mut slot_seq = 0usize;
        let mut emitted_cpu_stats = false;
        let mut emitted_gpu_stats = false;

        for entry in entries {
            match entry {
                CompiledEntry::Native(fid) => match fid.as_str() {
                    "fps" => lines.push("fps".into()),
                    "frametime" => {}
                    "frame_timing" => lines.push("frame_timing".into()),
                    "refresh_rate" => lines.push("refresh_rate".into()),
                    "hdr_fsr_vrr" => {
                        lines.push("fsr".into());
                        lines.push("hdr".into());
                        lines.push("vrr".into());
                    }
                    "cpu_stats" => {
                        if !emitted_cpu_stats {
                            lines.push("cpu_stats".into());
                            emitted_cpu_stats = true;
                        }
                    }
                    "cpu_power" => {
                        if !emitted_cpu_stats {
                            lines.push("cpu_stats".into());
                            emitted_cpu_stats = true;
                        }
                        lines.push("cpu_power".into());
                    }
                    "cpu_mhz" => {
                        if !emitted_cpu_stats {
                            lines.push("cpu_stats".into());
                            emitted_cpu_stats = true;
                        }
                        lines.push("cpu_mhz".into());
                    }
                    "cpu_temp" => {
                        if !emitted_cpu_stats {
                            lines.push("cpu_stats".into());
                            emitted_cpu_stats = true;
                        }
                        lines.push("cpu_temp".into());
                    }
                    "graph_cpu_temp" => {
                        if !emitted_cpu_stats {
                            lines.push("cpu_stats".into());
                            emitted_cpu_stats = true;
                        }
                        lines.push("graphs=cpu_temp".into());
                    }
                    "core_load" => lines.push("core_load".into()),
                    "gpu_stats" => {
                        if !emitted_gpu_stats {
                            lines.push("gpu_stats".into());
                            emitted_gpu_stats = true;
                        }
                    }
                    "gpu_power" => {
                        if !emitted_gpu_stats {
                            lines.push("gpu_stats".into());
                            emitted_gpu_stats = true;
                        }
                        lines.push("gpu_power".into());
                    }
                    "gpu_core_clock" => {
                        if !emitted_gpu_stats {
                            lines.push("gpu_stats".into());
                            emitted_gpu_stats = true;
                        }
                        lines.push("gpu_core_clock".into());
                    }
                    "gpu_temp" => {
                        if !emitted_gpu_stats {
                            lines.push("gpu_stats".into());
                            emitted_gpu_stats = true;
                        }
                        lines.push("gpu_temp".into());
                    }
                    "graph_gpu_temp" => {
                        if !emitted_gpu_stats {
                            lines.push("gpu_stats".into());
                            emitted_gpu_stats = true;
                        }
                        lines.push("graphs=gpu_temp".into());
                    }
                    "ram" => lines.push("ram".into()),
                    "vram" => lines.push("vram".into()),
                    "battery_native" => {
                        lines.push("battery".into());
                        lines.push("battery_watt".into());
                        lines.push("battery_time".into());
                    }
                    "fan_native" => lines.push("fan".into()),
                    "gamescope_debug" => lines.push("debug".into()),
                    "time" => {
                        lines.push("time".into());
                        lines.push("time_format=%H:%M".into());
                    }
                    _ => {}
                },
                CompiledEntry::PtSlot(groups) => {
                    if groups.is_empty() {
                        continue;
                    }
                    slot_seq += 1;
                    let file_name = format!("p{level}_s{slot_seq}.txt");
                    let full_path = shm_dir.join(&file_name);
                    let first_tag = derive_pt_group_tag(&groups[0]);
                    let want_tag = spec.label_style != "value_only";
                    let label = if want_tag { first_tag } else { String::new() };
                    if is_horizontal {
                        // In horizontal mode, MangoHud draws a purple separator after EVERY ordered_function.
                        // Inline the short tag directly inside the /dev/shm value instead of custom_text.
                        lines.push(format!("exec=cat {}", full_path.display()));
                    } else {
                        // In vertical mode, custom_text starts column 0 and exec right-aligns in column 1.
                        lines.push(format!("custom_text={label}"));
                        lines.push(format!("exec=cat {}", full_path.display()));
                    }
                    bindings.push(HudSlotBinding {
                        file_name,
                        label,
                        label_style: spec.label_style.clone(),
                        inline_first_tag: is_horizontal && want_tag,
                        groups,
                    });
                }
            }
        }
    }

    lines.push(String::new());
    (lines.join("\n"), bindings)
}

pub fn format_slot_line(
    binding: &HudSlotBinding,
    values: &BTreeMap<String, String>,
) -> String {
    let mut parts = Vec::new();
    let want_tag = binding.label_style != "value_only";
    for (idx, group) in binding.groups.iter().enumerate() {
        let (tag, val) = format_pt_slash_group(group, values);
        let show_tag_here = if idx == 0 {
            binding.inline_first_tag
        } else {
            want_tag
        };
        if show_tag_here {
            parts.push(format!("{tag} {val}"));
        } else {
            parts.push(val);
        }
    }
    parts.join("  ")
}

#[repr(C)]
#[allow(dead_code)]
struct NvmeAdminCmd {
    opcode: u8,
    flags: u8,
    rsvd1: u16,
    nsid: u32,
    cdw2: u32,
    cdw3: u32,
    metadata: u64,
    addr: u64,
    metadata_len: u32,
    data_len: u32,
    cdw10: u32,
    cdw11: u32,
    cdw12: u32,
    cdw13: u32,
    cdw14: u32,
    cdw15: u32,
    timeout_ms: u32,
    result: u32,
}

const NVME_IOCTL_ADMIN_CMD: libc::c_ulong = 0xC048_4E41;

#[cfg_attr(feature = "fixture", allow(dead_code))]
pub(crate) fn parse_nvme_smart_log(buf: &[u8; 512]) -> String {
    let pct_used = buf[5];
    let health = 100u8.saturating_sub(pct_used);
    let mut written_bytes = [0u8; 16];
    written_bytes.copy_from_slice(&buf[48..64]);
    let units_written = u128::from_le_bytes(written_bytes);
    let tbw = (units_written as f64 * 512_000.0) / 1_000_000_000_000.0;
    format!("{health}% {tbw:.1}T")
}

fn probe_ssd_health_text(sys_root: &Path) -> Option<String> {
    #[cfg(not(feature = "fixture"))]
    if let Ok(file) = OpenOptions::new().read(true).open("/dev/nvme0") {
        let mut buf = [0u8; 512];
        let mut cmd = NvmeAdminCmd {
            opcode: 0x02,
            flags: 0,
            rsvd1: 0,
            nsid: 0xFFFF_FFFF,
            cdw2: 0,
            cdw3: 0,
            metadata: 0,
            addr: buf.as_mut_ptr() as u64,
            metadata_len: 0,
            data_len: 512,
            cdw10: 0x02 | (((512 / 4 - 1) as u32) << 16),
            cdw11: 0,
            cdw12: 0,
            cdw13: 0,
            cdw14: 0,
            cdw15: 0,
            timeout_ms: 800,
            result: 0,
        };
        if unsafe { libc::ioctl(file.as_raw_fd(), NVME_IOCTL_ADMIN_CMD, &mut cmd) } == 0 {
            return Some(parse_nvme_smart_log(&buf));
        }
    }
    #[cfg(feature = "fixture")]
    let _ = (NVME_IOCTL_ADMIN_CMD, std::mem::size_of::<NvmeAdminCmd>());
    let emmc_life = sys_root.join("block/mmcblk0/device/life_time");
    if let Ok(raw) = fs::read_to_string(emmc_life) {
        let first = raw.split_whitespace().next().unwrap_or("");
        if let Some(hex) = first.strip_prefix("0x").or_else(|| first.strip_prefix("0X")) {
            if let Ok(step) = u8::from_str_radix(hex, 16) {
                if (1..=10).contains(&step) {
                    let rem = 100u8.saturating_sub((step - 1) * 10);
                    return Some(format!("eMMC ~{rem}%"));
                }
            }
        }
    }
    None
}

fn probe_external_gamepad_battery(sys_root: &Path) -> Option<String> {
    for psy in util::children(sys_root.join("class/power_supply")) {
        let name = psy
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if name.starts_with("bat") || name.starts_with("acad") || name.starts_with("ucsi") {
            continue;
        }
        let scope = fs::read_to_string(psy.join("scope")).unwrap_or_default();
        let is_device = scope.trim().eq_ignore_ascii_case("device")
            || name.contains("controller")
            || name.contains("hid")
            || name.contains("gamepad")
            || name.contains("joycon")
            || name.contains("dualsense")
            || name.contains("xbox");
        if !is_device {
            continue;
        }
        if let Ok(cap) = util::read_int(psy.join("capacity")) {
            if (0..=100).contains(&cap) {
                return Some(format!("{cap}%"));
            }
        }
    }
    None
}

fn resolve_user_home_and_owner(steam_root: &Path) -> (PathBuf, Option<(u32, u32)>) {
    let home = std::env::var_os("DECKY_USER_HOME")
        .map(PathBuf::from)
        .or_else(|| {
            steam_root
                .parent()
                .and_then(|p| {
                    if p.file_name().and_then(|n| n.to_str()) == Some(".steam") {
                        p.parent().map(Path::to_path_buf)
                    } else {
                        None
                    }
                })
        })
        .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from("/home/deck"));
    let owner = fs::metadata(&home).ok().map(|m| (m.uid(), m.gid()));
    (home, owner)
}

fn chown_if_needed(path: &Path, owner: Option<(u32, u32)>) {
    #[cfg(not(feature = "fixture"))]
    if let Some((uid, gid)) = owner {
        if unsafe { libc::geteuid() } == 0 {
            if let Ok(c_path) = CString::new(path.as_os_str().as_bytes()) {
                unsafe {
                    let _ = libc::chown(c_path.as_ptr(), uid, gid);
                }
            }
        }
    }
    #[cfg(feature = "fixture")]
    {
        let _ = (path, owner);
    }
}

fn atomic_write_public(path: &Path, bytes: &[u8], owner: Option<(u32, u32)>) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
        let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o755));
        chown_if_needed(parent, owner);
    }
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("hud.txt");
    let tmp = path.with_file_name(format!(".{file_name}.pt-tmp"));
    {
        let mut f = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o644)
            .open(&tmp)?;
        f.write_all(bytes)?;
        f.flush()?;
    }
    let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o644));
    chown_if_needed(&tmp, owner);
    fs::rename(&tmp, path)?;
    Ok(())
}

pub(crate) fn poke_mangoapp_reload_in(run_user: &Path) -> bool {
    let mut candidates = vec![run_user.join("gamescope-stats/mangohud.config")];
    if let Ok(entries) = fs::read_dir(run_user) {
        for ent in entries.flatten() {
            let p = ent.path();
            if p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("gamescope."))
            {
                candidates.push(p.join("mangohud.config"));
            }
        }
    }
    for cfg_path in candidates {
        if let Ok(bytes) = fs::read(&cfg_path) {
            if bytes.len() <= 4096 {
                if let Ok(mut f) = OpenOptions::new().write(true).open(&cfg_path) {
                    if f.write_all(&bytes).is_ok() && f.flush().is_ok() {
                        return true;
                    }
                }
            }
        }
    }
    false
}

/// Triggers `mangoapp`'s `IN_MODIFY` (`0x002`) watcher on `mangohud.config` without altering
/// a single byte of Steam's runtime FSR/NIS/preset state.
fn poke_mangoapp_reload(owner: Option<(u32, u32)>) -> bool {
    if cfg!(feature = "fixture") {
        let _ = owner;
        return false;
    }
    let uid = owner.map(|(u, _)| u).unwrap_or(1000);
    poke_mangoapp_reload_in(&PathBuf::from(format!("/run/user/{uid}")))
}

struct InnerState {
    config: MangoHudStudioConfig,
    bindings: Vec<HudSlotBinding>,
    active_pt_fields: BTreeSet<String>,
    live_values: BTreeMap<String, String>,
    last_slot_texts: BTreeMap<String, String>,
    next_2s: f64,
    next_10s: f64,
    next_15s: f64,
    next_30s: f64,
    next_60s: f64,
}

pub struct MangoHudService {
    state_file: PathBuf,
    mango_dir: PathBuf,
    shm_dir: PathBuf,
    sailing_state_path: PathBuf,
    owner: Option<(u32, u32)>,
    needs_feed: AtomicBool,
    inner: Mutex<InnerState>,
}

impl MangoHudService {
    pub fn new(
        runtime_dir: &Path,
        settings_dir: Option<&Path>,
        steam_root: &Path,
    ) -> Self {
        let state_base = settings_dir.unwrap_or(runtime_dir);
        let state_file = state_base.join(STUDIO_STATE_FILE);
        let (mango_dir, shm_dir, owner) = if cfg!(feature = "fixture") {
            (
                runtime_dir.join("mangohud-config"),
                runtime_dir.join("hud-shm"),
                None,
            )
        } else {
            let (home, owner) = resolve_user_home_and_owner(steam_root);
            (
                home.join(".config/MangoHud"),
                PathBuf::from("/dev/shm/power-timeline-hud"),
                owner,
            )
        };
        let sailing_state_path = runtime_dir.join("sailing/state.json");

        let mut cfg = util::bounded_json(&state_file, 65536)
            .ok()
            .and_then(|v| serde_json::from_value::<MangoHudStudioConfig>(v).ok())
            .unwrap_or_default();
        cfg.sanitize();

        let (_, bindings) = if cfg.enabled {
            compile_presets_conf(&cfg, &shm_dir)
        } else {
            (String::new(), Vec::new())
        };
        let active_pt_fields: BTreeSet<String> = bindings
            .iter()
            .flat_map(|b| b.all_atom_ids().cloned())
            .collect();
        let needs_feed = cfg.enabled && !bindings.is_empty();

        let mut live_values = BTreeMap::new();
        for f in HUD_FIELD_CATALOG {
            live_values.insert(f.id.to_string(), f.sample_preview.to_string());
        }

        let svc = Self {
            state_file,
            mango_dir,
            shm_dir,
            sailing_state_path,
            owner,
            needs_feed: AtomicBool::new(needs_feed),
            inner: Mutex::new(InnerState {
                config: cfg,
                bindings,
                active_pt_fields,
                live_values,
                last_slot_texts: BTreeMap::new(),
                next_2s: 0.0,
                next_10s: 0.0,
                next_15s: 0.0,
                next_30s: 0.0,
                next_60s: 0.0,
            }),
        };
        if svc.inner.lock().map(|s| s.config.enabled).unwrap_or(false) {
            if let Ok(cfg_clone) = svc.inner.lock().map(|s| s.config.clone()) {
                let _ = svc.write_or_restore_presets(&cfg_clone);
            }
        }
        if needs_feed {
            let _ = svc.seed_shm_placeholders();
        }
        svc
    }

    pub fn needs_live_feed(&self) -> bool {
        self.needs_feed.load(Ordering::Relaxed)
    }

    fn presets_path(&self) -> PathBuf {
        self.mango_dir.join("presets.conf")
    }

    fn backup_path(&self) -> PathBuf {
        self.mango_dir.join(BACKUP_FILE_NAME)
    }

    fn is_managed_presets_file(&self) -> bool {
        fs::read_to_string(self.presets_path())
            .ok()
            .is_some_and(|s| s.starts_with(MANAGED_HEADER))
    }

    fn seed_shm_placeholders(&self) -> Result<()> {
        let Ok(mut st) = self.inner.lock() else {
            return Ok(());
        };
        for b in st.bindings.clone() {
            let line = format_slot_line(&b, &st.live_values);
            let target = self.shm_dir.join(&b.file_name);
            let _ = atomic_write_public(&target, format!("{line}\n").as_bytes(), self.owner);
            st.last_slot_texts.insert(b.file_name, line);
        }
        Ok(())
    }

    fn clear_shm_files(&self) {
        if let Ok(entries) = fs::read_dir(&self.shm_dir) {
            for ent in entries.flatten() {
                let p = ent.path();
                if p.extension().and_then(|e| e.to_str()) == Some("txt") {
                    let _ = fs::remove_file(p);
                }
            }
        }
    }

    fn write_or_restore_presets(&self, cfg: &MangoHudStudioConfig) -> Result<bool> {
        let presets_file = self.presets_path();
        let backup_file = self.backup_path();
        if cfg.enabled {
            let (compiled, _) = compile_presets_conf(cfg, &self.shm_dir);
            if presets_file.is_file() && !self.is_managed_presets_file() && !backup_file.exists() {
                fs::create_dir_all(&self.mango_dir)?;
                let _ = fs::copy(&presets_file, &backup_file);
                chown_if_needed(&backup_file, self.owner);
            }
            atomic_write_public(&presets_file, compiled.as_bytes(), self.owner)?;
        } else if self.is_managed_presets_file() {
            if backup_file.is_file() {
                let _ = fs::rename(&backup_file, &presets_file);
                chown_if_needed(&presets_file, self.owner);
            } else {
                let _ = fs::remove_file(&presets_file);
            }
        }
        Ok(poke_mangoapp_reload(self.owner))
    }

    /// Updates live values from the latest hardware reading and writes changed `/dev/shm` slots.
    pub fn refresh_live_feed(
        &self,
        clock: ClockReading,
        sample: &Value,
        flow: &Value,
        telemetry: &mut Telemetry,
        config: &Config,
        force_all_for_preview: bool,
    ) {
        if force_all_for_preview {
            telemetry.discover(clock.monotonic);
        }
        let Ok(mut st) = self.inner.lock() else {
            return;
        };

        let check_field = |st: &InnerState, id: &str| -> bool {
            force_all_for_preview || st.active_pt_fields.contains(id)
        };

        // 1s tier: direct reuse of sample & power_flow
        let sys_w = num(&sample["system_w"]).or_else(|| num(&flow["vbus_w"]));
        let apu_w = num(&sample["apu_w"]);
        let bat_w = num(&sample["battery_w"]);
        let bat_pct = num(&sample["battery_percent"]);
        let bat_state = text(&sample["battery_state"]);

        if let Some(sw) = sys_w {
            st.live_values
                .insert("pt_sys_power".into(), format!("{sw:.1}W"));
        } else if text(&sample["supply"]) == "external" {
            st.live_values
                .insert("pt_sys_power".into(), "AC".into());
        }

        if let Some(pct) = bat_pct {
            let net_str = match (bat_state, bat_w) {
                ("Charging", Some(w)) if w > 0.05 => format!("{pct:.0}% +{w:.1}W"),
                ("Discharging", Some(w)) if w > 0.05 => format!("{pct:.0}% -{w:.1}W"),
                (_, Some(w)) if w.abs() <= 0.15 => format!("{pct:.0}% 0.0W"),
                _ => format!("{pct:.0}%"),
            };
            st.live_values.insert("pt_bat_net".into(), net_str);
            st.live_values
                .insert("battery_native".into(), format!("{pct:.0}%"));
        }

        if let (Some(sw), Some(aw)) = (sys_w, apu_w) {
            let rest = (sw - aw).max(0.0);
            st.live_values
                .insert("pt_rest_power".into(), format!("{rest:.1}W"));
        }
        if let Some(cw) = num(&sample["cpu_w"]) {
            st.live_values
                .insert("cpu_power".into(), format!("{cw:.1}W"));
        }
        if let Some(gw) = num(&sample["gpu_w"]) {
            st.live_values
                .insert("gpu_power".into(), format!("{gw:.1}W"));
        }

        // 2s tier: fan RPM, chip/battery temp, Sailing state
        if force_all_for_preview || clock.monotonic >= st.next_2s {
            st.next_2s = clock.monotonic + 2.0;
            if check_field(&st, "pt_fan_rpm")
                || check_field(&st, "pt_chip_temp")
                || check_field(&st, "pt_bat_temp")
            {
                let therm = telemetry.thermal.snapshot();
                if let Some(arr) = therm["fan_rpms"].as_array() {
                    let vals: Vec<String> = arr
                        .iter()
                        .filter_map(|v| v.as_i64())
                        .map(|n| n.to_string())
                        .collect();
                    if !vals.is_empty() {
                        let ftxt = format!("{}rpm", vals.join("/"));
                        st.live_values.insert("pt_fan_rpm".into(), ftxt.clone());
                        st.live_values.insert("fan_native".into(), ftxt);
                    }
                } else if let Some(rpm) = therm["fan_rpm"].as_i64() {
                    let ftxt = format!("{rpm}rpm");
                    st.live_values.insert("pt_fan_rpm".into(), ftxt.clone());
                    st.live_values.insert("fan_native".into(), ftxt);
                }

                let chip = num(&therm["chip_c"]);
                let bat_c = num(&therm["battery_c"]);
                if let Some(c) = chip {
                    st.live_values
                        .insert("cpu_temp".into(), format!("{c:.0}°C"));
                    st.live_values
                        .insert("gpu_temp".into(), format!("{c:.0}°C"));
                }
                if let Some(c) = chip {
                    st.live_values
                        .insert("pt_chip_temp".into(), format!("{c:.0}°C"));
                }
                if let Some(b) = bat_c {
                    st.live_values
                        .insert("pt_bat_temp".into(), format!("{b:.0}°C"));
                }
            }

            if check_field(&st, "pt_sailing") {
                let sail_txt = util::bounded_json(&self.sailing_state_path, 16384)
                    .ok()
                    .and_then(|doc| {
                        let phase = text(&doc["phase"]);
                        let lim = doc["native_limit"].as_i64().unwrap_or(80);
                        if doc["enabled"].as_bool() == Some(true) {
                            Some(match phase {
                                "sailing" => format!("Sail {lim}%"),
                                "charging" => format!("Chg {lim}%"),
                                _ => format!("Guard {lim}%"),
                            })
                        } else if doc["native_enabled"].as_bool() == Some(true) {
                            Some(format!("Lim {lim}%"))
                        } else {
                            None
                        }
                    })
                    .unwrap_or_else(|| {
                        if text(&sample["supply"]) == "external" {
                            "AC Direct".into()
                        } else {
                            "Off".into()
                        }
                    });
                st.live_values.insert("pt_sailing".into(), sail_txt);
            }
        }

        // 10s tier: USB-C PD contract
        if (force_all_for_preview || clock.monotonic >= st.next_10s)
            && check_field(&st, "pt_usb_pd")
        {
            st.next_10s = clock.monotonic + 10.0;
            let (proto, v, a) = power_info::probe_online_usb_supply_pd(&config.sys_root);
            let pd_v = v.or_else(|| num(&flow["pd_voltage_v"])).or_else(|| num(&flow["vbus_v"]));
            let pd_a = a.or_else(|| num(&flow["pd_current_a"])).or_else(|| num(&flow["ibus_a"]));
            let pd_txt = match (proto, pd_v, pd_a) {
                (_, Some(vv), Some(aa)) if vv > 1.0 && aa > 0.05 => format!("{vv:.0}V·{aa:.1}A"),
                (Some(p), Some(vv), None) if vv > 1.0 => format!("{p} {vv:.0}V"),
                (Some(p), None, None) => p.to_string(),
                _ if text(&sample["supply"]) == "external" => "AC Online".into(),
                _ => "Battery".into(),
            };
            st.live_values.insert("pt_usb_pd".into(), pd_txt);
        }

        // 15s tier: Atomic NVMe & Wi-Fi temperatures
        if (force_all_for_preview || clock.monotonic >= st.next_15s)
            && (check_field(&st, "pt_nvme_temp") || check_field(&st, "pt_wifi_temp"))
        {
            st.next_15s = clock.monotonic + 15.0;
            let therm = telemetry.thermal.snapshot();
            if let Some(s) = num(&therm["ssd_c"]) {
                st.live_values
                    .insert("pt_nvme_temp".into(), format!("{s:.0}°C"));
            }
            if let Some(w) = num(&therm["wireless_c"]) {
                st.live_values
                    .insert("pt_wifi_temp".into(), format!("{w:.0}°C"));
            }
        }

        // 30s tier: External controller battery
        if (force_all_for_preview || clock.monotonic >= st.next_30s)
            && check_field(&st, "pt_gamepad_bat")
        {
            st.next_30s = clock.monotonic + 30.0;
            let pad_txt =
                probe_external_gamepad_battery(&config.sys_root).unwrap_or_else(|| "--".into());
            st.live_values.insert("pt_gamepad_bat".into(), pad_txt);
        }

        // 60s tier: Internal SSD SMART health & TBW
        if (force_all_for_preview || clock.monotonic >= st.next_60s)
            && check_field(&st, "pt_ssd_health")
        {
            st.next_60s = clock.monotonic + 60.0;
            if let Some(ssd_txt) = probe_ssd_health_text(&config.sys_root) {
                st.live_values.insert("pt_ssd_health".into(), ssd_txt);
            }
        }

        if !st.config.enabled || st.bindings.is_empty() {
            return;
        }

        let bindings = st.bindings.clone();
        for b in bindings {
            let formatted = format_slot_line(&b, &st.live_values);
            if st.last_slot_texts.get(&b.file_name) != Some(&formatted) {
                let target = self.shm_dir.join(&b.file_name);
                if atomic_write_public(&target, format!("{formatted}\n").as_bytes(), self.owner)
                    .is_ok()
                {
                    st.last_slot_texts.insert(b.file_name, formatted);
                }
            }
        }
    }

    pub fn studio_status(&self) -> Result<Value> {
        let st = self
            .inner
            .lock()
            .map_err(|_| Error("MangoHud studio lock poisoned".into()))?;
        let (compiled_conf, bindings) = compile_presets_conf(&st.config, &self.shm_dir);

        let catalog: Vec<Value> = HUD_FIELD_CATALOG
            .iter()
            .map(|f| {
                json!({
                    "id": f.id,
                    "group": f.group,
                    "short_tag": f.short_tag,
                    "refresh_ms": f.refresh_ms,
                    "width_px": f.width_px,
                    "sample_preview": f.sample_preview,
                })
            })
            .collect();

        let mut stock_presets = serde_json::Map::new();
        for lvl in ["1", "2", "3", "4"] {
            stock_presets.insert(lvl.into(), serde_json::to_value(stock_preset_spec(lvl))?);
        }

        Ok(json!({
            "config": st.config,
            "stock_presets": stock_presets,
            "catalog": catalog,
            "compiled_conf": compiled_conf,
            "live_values": st.live_values,
            "meta": {
                "presets_path": self.presets_path().display().to_string(),
                "shm_dir": self.shm_dir.display().to_string(),
                "managed_on_disk": self.is_managed_presets_file(),
                "has_user_backup": self.backup_path().is_file(),
                "active_shm_slots": if st.config.enabled { bindings.len() } else { 0 },
                "planned_shm_slots": bindings.len(),
            }
        }))
    }

    pub fn apply_config(&self, raw_cfg: &Value) -> Result<Value> {
        let mut parsed: MangoHudStudioConfig = serde_json::from_value(raw_cfg.clone())
            .map_err(|e| Error(format!("Invalid MangoApp HUD config: {e}")))?;
        parsed.sanitize();

        let (_, bindings) = if parsed.enabled {
            compile_presets_conf(&parsed, &self.shm_dir)
        } else {
            (String::new(), Vec::new())
        };
        let active_pt_fields: BTreeSet<String> = bindings
            .iter()
            .flat_map(|b| b.all_atom_ids().cloned())
            .collect();

        if let Some(parent) = self.state_file.parent() {
            fs::create_dir_all(parent)?;
        }
        let persisted_val = serde_json::to_value(&parsed)?;
        util::atomic_json(&self.state_file, &persisted_val)?;

        let reload_signaled = self.write_or_restore_presets(&parsed)?;

        {
            let mut st = self
                .inner
                .lock()
                .map_err(|_| Error("MangoHud studio lock poisoned".into()))?;
            st.config = parsed.clone();
            st.bindings = bindings.clone();
            st.active_pt_fields = active_pt_fields;
            st.last_slot_texts.clear();
            st.next_2s = 0.0;
            st.next_10s = 0.0;
            st.next_15s = 0.0;
            st.next_30s = 0.0;
            st.next_60s = 0.0;
        }

        let need = parsed.enabled && !bindings.is_empty();
        self.needs_feed.store(need, Ordering::Release);
        if need {
            let _ = self.seed_shm_placeholders();
        } else {
            self.clear_shm_files();
        }

        let mut res = self.studio_status()?;
        res["meta"]["reload_signaled"] = json!(reload_signaled);
        Ok(res)
    }

    pub fn reset_to_stock(&self) -> Result<Value> {
        let mut defaults = MangoHudStudioConfig::default();
        defaults.enabled = false;
        let val = serde_json::to_value(&defaults)?;
        self.apply_config(&val)
    }

    pub fn reset_after_settings_clear(&self) {
        self.needs_feed.store(false, Ordering::Release);
        let defaults = MangoHudStudioConfig::default();
        let _ = self.write_or_restore_presets(&defaults);
        self.clear_shm_files();
        if let Ok(mut st) = self.inner.lock() {
            st.config = defaults;
            st.bindings.clear();
            st.active_pt_fields.clear();
            st.last_slot_texts.clear();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compiler_supports_atomic_slash_merging_legacy_migration_histogram_and_temp_graphs() {
        let mut cfg = MangoHudStudioConfig::default();
        cfg.enabled = true;
        cfg.presets.insert(
            "1".into(),
            HudPresetSpec {
                mode: "custom".into(),
                orientation: "horizontal".into(),
                position: "top-right".into(),
                compact: true,
                histogram: true,
                sampling_ms: 1000,
                label_style: "short_tag".into(),
                background_alpha: 0.50,
                font_scale: 1.5, // clamps to 1.15
                fields: vec![
                    "fps".into(),
                    "frame_timing".into(),
                    "pt_chip_bat_temp".into(), // legacy alias -> pt_chip_temp+pt_bat_temp
                    "pt_sys_power+pt_rest_power".into(), // same-unit W slash group
                    "pt_nvme_temp+pt_fan_rpm".into(), // mixed-unit slash group
                    "pt_ssd_health".into(), // 4th pt capsule overflows into 3rd exec slot
                    "graph_cpu_temp".into(),
                    "graph_gpu_temp".into(),
                    "time".into(),
                ],
            },
        );
        cfg.sanitize();
        assert_eq!(cfg.presets["1"].font_scale, 1.15);
        assert_eq!(cfg.presets["1"].fields[2], "pt_chip_temp+pt_bat_temp");

        let shm = Path::new("/dev/shm/power-timeline-hud");
        let (conf, bindings) = compile_presets_conf(&cfg, shm);

        assert!(conf.starts_with(MANAGED_HEADER));
        assert!(conf.contains("[preset 1]"));
        assert!(!conf.contains("[preset 2]"));
        assert!(conf.contains("font_size_secondary=24"));
        assert!(conf.contains("hud_no_margin"));
        assert!(!conf.contains("hud_compact"));
        assert!(conf.contains("frametime=0"));
        assert!(conf.contains("histogram"));
        assert!(conf.contains("graphs=cpu_temp"));
        assert!(conf.contains("graphs=gpu_temp"));
        assert!(conf.contains("cpu_stats"), "graph_cpu_temp must auto-enable cpu_stats");
        assert!(conf.contains("gpu_stats"), "graph_gpu_temp must auto-enable gpu_stats");
        assert!(!conf.contains("frame_timing=0"), "must never emit display_params=0");
        assert!(!conf.contains("custom_text="), "horizontal mode must not emit custom_text");
        assert_eq!(bindings.len(), 3, "must cap at 3 exec slots per preset");
        assert_eq!(
            bindings[0].groups,
            vec![vec!["pt_chip_temp".to_string(), "pt_bat_temp".to_string()]]
        );
        assert_eq!(
            bindings[1].groups,
            vec![vec!["pt_sys_power".to_string(), "pt_rest_power".to_string()]]
        );
        assert_eq!(
            bindings[2].groups,
            vec![
                vec!["pt_nvme_temp".to_string(), "pt_fan_rpm".to_string()],
                vec!["pt_ssd_health".to_string()],
            ]
        );

        let mut live = BTreeMap::new();
        live.insert("pt_chip_temp".into(), "48°C".into());
        live.insert("pt_bat_temp".into(), "23°C".into());
        live.insert("pt_sys_power".into(), "14.2W".into());
        live.insert("pt_rest_power".into(), "3.4W".into());
        live.insert("pt_nvme_temp".into(), "39°C".into());
        live.insert("pt_fan_rpm".into(), "2600rpm".into());
        live.insert("pt_ssd_health".into(), "98% 10.1T".into());
        assert_eq!(format_slot_line(&bindings[0], &live), "TEMP 48/23°C");
        assert_eq!(format_slot_line(&bindings[1], &live), "PWR 14.2/3.4W");
        assert_eq!(
            format_slot_line(&bindings[2], &live),
            "NVME/FAN 39°C/2600rpm  SSD 98% 10.1T"
        );
    }

    #[test]
    fn lifecycle_backs_up_existing_user_presets_and_restores_cleanly_on_reset() {
        let dir = std::env::temp_dir().join(format!("pt-mhud-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let runtime = dir.join("runtime");
        let steam = dir.join("home/.steam/steam");
        fs::create_dir_all(&runtime).unwrap();
        fs::create_dir_all(&steam).unwrap();

        let svc = MangoHudService::new(&runtime, None, &steam);
        fs::create_dir_all(&svc.mango_dir).unwrap();
        let original_user_conf = "[preset 1]\nfps\ncpu_stats\n";
        fs::write(svc.presets_path(), original_user_conf).unwrap();

        let mut cfg = MangoHudStudioConfig::default();
        cfg.enabled = true;
        cfg.presets.get_mut("2").unwrap().mode = "custom".into();
        cfg.presets.get_mut("2").unwrap().fields.push("pt_sys_power".into());
        let status = svc
            .apply_config(&serde_json::to_value(&cfg).unwrap())
            .unwrap();
        assert_eq!(status["meta"]["managed_on_disk"], true);
        assert_eq!(status["meta"]["has_user_backup"], true);
        assert!(svc.needs_live_feed());
        assert!(
            fs::read_to_string(svc.presets_path())
                .unwrap()
                .starts_with(MANAGED_HEADER)
        );

        let reset = svc.reset_to_stock().unwrap();
        assert_eq!(reset["config"]["enabled"], false);
        assert!(!svc.needs_live_feed());
        assert_eq!(
            fs::read_to_string(svc.presets_path()).unwrap(),
            original_user_conf
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn live_feed_tiers_nvme_smart_reload_poke_and_settings_clear() {
        let dir = std::env::temp_dir().join(format!("pt-mhud-tiers-{}", util::uuid().unwrap()));
        let runtime = dir.join("runtime");
        let settings = dir.join("settings");
        let steam = dir.join("home/.steam/steam");
        let sys_root = dir.join("sys");
        let proc_root = dir.join("proc");
        let run_user = dir.join("run-user");
        fs::create_dir_all(&runtime).unwrap();
        fs::create_dir_all(&settings).unwrap();
        fs::create_dir_all(&steam).unwrap();
        fs::create_dir_all(&sys_root).unwrap();
        fs::create_dir_all(&proc_root).unwrap();
        fs::create_dir_all(run_user.join("gamescope.abc")).unwrap();

        // 1. NVMe SMART log parser (2% used => 98%, 19,762,408 units => 10.1T)
        let mut smart = [0u8; 512];
        smart[5] = 2;
        smart[48..64].copy_from_slice(&19_762_408u128.to_le_bytes());
        assert_eq!(parse_nvme_smart_log(&smart), "98% 10.1T");

        // 2. Gamescope IN_MODIFY reload poke preserves exact bytes
        let gs_cfg = run_user.join("gamescope.abc/mangohud.config");
        let gs_bytes = b"control=mangohud\nmangoapp_steam\nfsr_steam_sharpness=5\nno_display\n";
        fs::write(&gs_cfg, gs_bytes).unwrap();
        assert!(poke_mangoapp_reload_in(&run_user));
        assert_eq!(fs::read(&gs_cfg).unwrap(), gs_bytes);
        assert!(!poke_mangoapp_reload_in(&dir.join("missing-run")));

        // 3. Home resolution from .steam/steam
        let (resolved_home, _) = resolve_user_home_and_owner(&steam);
        assert!(resolved_home.exists() || resolved_home.ends_with("home"));

        // 4. Synthetic sysfs for eMMC health, USB-C PD, gamepad battery & thermal sensors
        let emmc = sys_root.join("block/mmcblk0/device");
        fs::create_dir_all(&emmc).unwrap();
        fs::write(emmc.join("life_time"), "0x02 0x02\n").unwrap();

        let usb_pd = sys_root.join("class/power_supply/ucsi-source-psy-USBC000:001");
        fs::create_dir_all(&usb_pd).unwrap();
        fs::write(usb_pd.join("type"), "USB_PD\n").unwrap();
        fs::write(usb_pd.join("online"), "1\n").unwrap();
        fs::write(usb_pd.join("voltage_now"), "20000000\n").unwrap();
        fs::write(usb_pd.join("current_now"), "2250000\n").unwrap();

        let pad_psy = sys_root.join("class/power_supply/sony_controller_battery_00:11");
        fs::create_dir_all(&pad_psy).unwrap();
        fs::write(pad_psy.join("scope"), "Device\n").unwrap();
        fs::write(pad_psy.join("capacity"), "85\n").unwrap();

        let hwmon = sys_root.join("class/hwmon/hwmon0");
        fs::create_dir_all(&hwmon).unwrap();
        fs::write(hwmon.join("name"), "jupiter\n").unwrap();
        fs::write(hwmon.join("fan1_input"), "2750\n").unwrap();
        fs::write(hwmon.join("temp1_label"), "Battery Temp\n").unwrap();
        fs::write(hwmon.join("temp1_input"), "29000\n").unwrap();

        let nvme_hw = sys_root.join("class/hwmon/hwmon1");
        fs::create_dir_all(&nvme_hw).unwrap();
        fs::write(nvme_hw.join("name"), "nvme\n").unwrap();
        fs::write(nvme_hw.join("temp1_input"), "41000\n").unwrap();

        let wifi_hw = sys_root.join("class/hwmon/hwmon2");
        fs::create_dir_all(&wifi_hw).unwrap();
        fs::write(wifi_hw.join("name"), "mt7921_phy0\n").unwrap();
        fs::write(wifi_hw.join("temp1_input"), "46000\n").unwrap();

        let gpu_hw = sys_root.join("class/hwmon/hwmon3");
        fs::create_dir_all(&gpu_hw).unwrap();
        fs::write(gpu_hw.join("name"), "amdgpu\n").unwrap();
        fs::write(gpu_hw.join("temp1_label"), "edge\n").unwrap();
        fs::write(gpu_hw.join("temp1_input"), "62000\n").unwrap();

        // Sailing state file
        fs::create_dir_all(runtime.join("sailing")).unwrap();
        fs::write(
            runtime.join("sailing/state.json"),
            r#"{"enabled":true,"phase":"sailing","native_limit":80}"#,
        )
        .unwrap();

        let svc = MangoHudService::new(&runtime, Some(&settings), &steam);
        let mut cfg = MangoHudStudioConfig::default();
        cfg.enabled = true;
        cfg.presets.insert(
            "4".into(),
            HudPresetSpec {
                mode: "custom".into(),
                orientation: "vertical".into(),
                position: "bottom-left".into(),
                compact: false,
                histogram: true,
                sampling_ms: 250,
                label_style: "value_only".into(),
                background_alpha: 0.65,
                font_scale: 0.95,
                fields: vec![
                    "fps".into(),
                    "frametime".into(),
                    "pt_sys_power+pt_rest_power".into(),
                    "pt_bat_net".into(),
                    "pt_fan_rpm".into(),
                    "pt_chip_temp+pt_bat_temp+pt_nvme_temp".into(),
                    "pt_wifi_temp".into(),
                    "pt_usb_pd".into(),
                    "pt_sailing".into(),
                    "pt_gamepad_bat".into(),
                    "pt_ssd_health".into(),
                ],
            },
        );
        svc.apply_config(&serde_json::to_value(&cfg).unwrap()).unwrap();

        let engine_cfg = Config {
            runtime: runtime.clone(),
            settings: Some(settings.clone()),
            sys_root: sys_root.clone(),
            proc_root: proc_root.clone(),
            steam_root: steam.clone(),
            plugin_root: dir.clone(),
            fan_directory: runtime.join("fan"),
            clock_file: None,
            manual: true,
            max_bytes: 16 * 1024 * 1024,
        };
        let mut telemetry = Telemetry::new(&sys_root);
        let sample = json!({
            "system_w": 16.4,
            "apu_w": 11.2,
            "cpu_w": 3.8,
            "gpu_w": 7.4,
            "battery_w": 16.4,
            "battery_percent": 78.0,
            "battery_state": "Discharging",
            "supply": "battery"
        });
        let flow = json!({
            "vbus_w": 0.0
        });
        svc.refresh_live_feed(
            ClockReading { timestamp: 1000.0, monotonic: 100.0, boottime: 100.0 },
            &sample,
            &flow,
            &mut telemetry,
            &engine_cfg,
            true,
        );

        let charging_sample = json!({
            "system_w": 24.0,
            "apu_w": 15.0,
            "battery_w": 9.0,
            "battery_percent": 82.0,
            "battery_state": "Charging",
            "supply": "external"
        });
        svc.refresh_live_feed(
            ClockReading { timestamp: 1005.0, monotonic: 170.0, boottime: 170.0 },
            &charging_sample,
            &flow,
            &mut telemetry,
            &engine_cfg,
            false,
        );

        let st = svc.studio_status().unwrap();
        assert_eq!(st["live_values"]["pt_ssd_health"], "eMMC ~90%");
        assert_eq!(st["live_values"]["pt_gamepad_bat"], "85%");
        assert_eq!(st["live_values"]["pt_sailing"], "Sail 80%");
        assert_eq!(st["live_values"]["pt_bat_net"], "82% +9.0W");
        assert_eq!(st["live_values"]["pt_rest_power"], "9.0W");
        assert_eq!(st["live_values"]["pt_chip_temp"], "62°C");
        assert_eq!(st["live_values"]["pt_bat_temp"], "29°C");
        assert_eq!(st["live_values"]["pt_nvme_temp"], "41°C");
        assert_eq!(st["live_values"]["pt_wifi_temp"], "46°C");
        assert!(st["compiled_conf"].as_str().unwrap().contains("[preset 4]"));
        assert!(st["compiled_conf"].as_str().unwrap().contains("histogram"));
        assert!(svc.shm_dir.join("p4_s1.txt").is_file());
        assert_eq!(fs::read_to_string(svc.shm_dir.join("p4_s1.txt")).unwrap().trim(), "24.0/9.0W");
        assert!(fs::read_to_string(svc.shm_dir.join("p4_s3.txt")).unwrap().contains("62/29/41°C"));

        svc.reset_after_settings_clear();
        assert!(!svc.needs_live_feed());
        assert!(!svc.shm_dir.join("p4_s1.txt").exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
