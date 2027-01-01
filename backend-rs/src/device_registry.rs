//! Single-source handheld hardware profile registry & capability contracts.
//!
//! All DMI board/product identification and device-specific capability policies live here.
//! Business modules (`topology`, `power_info`, `sailing`, `fan`, `hid_watch`, `gamepad_tester`)
//! consume these capability structs and enums rather than scattering ad-hoc model string checks.

use std::fs;
use std::path::Path;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DeviceId {
    SteamDeckGalileo,
    SteamDeckJupiter,
    MsiClawA1m,
    MsiClaw7AiPlus,
    MsiClawA8,
    MsiClaw8AiPlus,
    RogAlly,
    RogAllyX,
    RogXboxAlly,
    RogXboxAllyX,
    LegionGo,
    LegionGoS,
    LegionGo2,
    ZotacZone,
    AyaneoNext,
    GenericHandheld,
    NonHandheld,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChargeLimitStrategy {
    /// Valve Steam Deck EC `hwmon` (`steamdeck_hwmon` / `jupiter` `max_battery_charge_level`),
    /// supporting full Sailing Mode takeover and independent guard restoration.
    DeckHwmonMaxLevel,
    /// Standard Linux kernel `power_supply/BAT*/charge_control_end_threshold` (`1..=99` active,
    /// `0` or `100` disabled); read-only topology probe without Deck EC Sailing takeover.
    SysfsBatteryEndThreshold,
    /// Desktop / unknown platform without handheld charge-limit contract.
    Unsupported,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FanControlStrategy {
    /// Valve Steam Deck controllable single fan (`jupiter-fan-control.service` + `fan1_target`).
    DeckControllableSingle,
    /// Read-only `hwmon` fan RPM telemetry (single or dual blowers managed by EC/BIOS).
    ReadOnlyHwmon,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BatteryPackLayout {
    /// Steam Deck L-shaped 2-series (`2S1P`) pack.
    DeckLShaped2S1P,
    /// Rectangular multi-cell pack whose series count (`2S` / `3S` / `4S`) derives from design/live voltage.
    RectangularAutoSeries,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HandheldHostProfile {
    pub model: String,
    pub display_name: String,
    pub default_rear_paddles: u8,
    pub has_native_touchpad: bool,
    pub has_dual_trackpads: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DeviceSpec {
    pub id: DeviceId,
    pub canonical_board_model: Option<String>,
    pub ram_type: Option<&'static str>,
    pub is_slotless: bool,
    pub include_uma_vram_in_ram_gb: bool,
    pub charge_limit: ChargeLimitStrategy,
    pub fan_control: FanControlStrategy,
    pub battery_pack: BatteryPackLayout,
    pub handheld_gamepad: Option<HandheldHostProfile>,
}

impl DeviceSpec {
    pub fn supports_deck_sailing(&self) -> bool {
        self.charge_limit == ChargeLimitStrategy::DeckHwmonMaxLevel
    }

    pub fn supports_deck_fan_control(&self) -> bool {
        self.fan_control == FanControlStrategy::DeckControllableSingle
    }
}

fn read_trimmed(path: impl AsRef<Path>) -> String {
    fs::read_to_string(path)
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

pub fn read_dmi_field(sys_root: &Path, field: &str) -> String {
    let primary = read_trimmed(sys_root.join("class/dmi/id").join(field));
    if !primary.is_empty() {
        return primary;
    }
    read_trimmed(sys_root.join("devices/virtual/dmi/id").join(field))
}

pub fn normalize_board_model_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.eq_ignore_ascii_case("F7A") {
        "Jupiter".to_string()
    } else if trimmed.eq_ignore_ascii_case("F7G") {
        "Galileo".to_string()
    } else {
        trimmed.to_string()
    }
}

fn contains_any(haystack: &str, tokens: &[&str]) -> bool {
    tokens.iter().any(|tok| haystack.contains(tok))
}

fn has_word_pair(haystack: &str, first: &str, second: &str) -> bool {
    let words: Vec<&str> = haystack
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();
    words.windows(2).any(|w| w[0] == first && w[1] == second)
}

pub fn is_slotless_board_model(model: &str) -> bool {
    let lower = model.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    if contains_any(&lower, &["next 2", "next ii", "mini pc", "m1 mini"]) {
        return false;
    }
    contains_any(
        &lower,
        &[
            "ayaneo 2021",
            "aya neo 2021",
            "ayaneo next",
            "next lite",
            "next advance",
            "next pro",
            "onexplayer mini",
            "oxp mini",
        ],
    )
}

pub fn is_zero_paddle_handheld_dmi(combined: &str) -> bool {
    if contains_any(combined, &["next 2", "next ii", "mini pc", "m1 mini"]) {
        return false;
    }
    contains_any(
        combined,
        &[
            "ayaneo 2021",
            "aya neo 2021",
            "ayaneo next",
            "next lite",
            "next advance",
            "next pro",
            "ayaneo 2s",
            "ayaneo geek",
            "ayaneo air",
            "ayaneo slide",
            "onexplayer mini",
            "oxp mini",
        ],
    ) || has_word_pair(combined, "ayaneo", "2")
}

const OTHER_HANDHELD_DMI_TOKENS: &[&str] = &[
    "ayaneo",
    "aya neo",
    "onexplayer",
    "oxp",
    "aokzoe",
    "zotac zone",
    "orangepi neo",
    "antec core",
    "gpd",
    "msi claw",
];

pub fn resolve_dmi_spec(vendor: &str, product: &str, board: &str) -> DeviceSpec {
    let raw_model = if !product.trim().is_empty() {
        product.trim()
    } else {
        board.trim()
    };
    let canonical_model = if raw_model.is_empty() {
        None
    } else {
        Some(normalize_board_model_name(raw_model))
    };

    if product.trim().is_empty() && board.trim().is_empty() {
        return DeviceSpec {
            id: DeviceId::SteamDeckGalileo,
            canonical_board_model: None,
            ram_type: None,
            is_slotless: false,
            include_uma_vram_in_ram_gb: true,
            charge_limit: ChargeLimitStrategy::DeckHwmonMaxLevel,
            fan_control: FanControlStrategy::DeckControllableSingle,
            battery_pack: BatteryPackLayout::DeckLShaped2S1P,
            handheld_gamepad: None,
        };
    }

    let combined = format!(
        "{} {} {}",
        vendor.trim(),
        normalize_board_model_name(product),
        normalize_board_model_name(board)
    )
    .to_ascii_lowercase();

    // 1. Valve Steam Deck (Jupiter LCD / Galileo OLED)
    if contains_any(&combined, &["jupiter", "galileo", "steam deck"]) {
        let is_jupiter = contains_any(&combined, &["jupiter"]);
        return DeviceSpec {
            id: if is_jupiter {
                DeviceId::SteamDeckJupiter
            } else {
                DeviceId::SteamDeckGalileo
            },
            canonical_board_model: canonical_model,
            ram_type: Some("LPDDR5"),
            is_slotless: false,
            include_uma_vram_in_ram_gb: true,
            charge_limit: ChargeLimitStrategy::DeckHwmonMaxLevel,
            fan_control: FanControlStrategy::DeckControllableSingle,
            battery_pack: BatteryPackLayout::DeckLShaped2S1P,
            handheld_gamepad: None,
        };
    }

    let make_third_party = |id: DeviceId,
                            gp_model: &str,
                            gp_title: String,
                            paddles: u8,
                            tp: bool,
                            dual_tp: bool,
                            ram_type: Option<&'static str>| {
        let slotless = canonical_model
            .as_deref()
            .is_some_and(is_slotless_board_model)
            || is_slotless_board_model(&combined);
        DeviceSpec {
            id,
            canonical_board_model: canonical_model.clone(),
            ram_type,
            is_slotless: slotless,
            include_uma_vram_in_ram_gb: true,
            charge_limit: ChargeLimitStrategy::SysfsBatteryEndThreshold,
            fan_control: FanControlStrategy::ReadOnlyHwmon,
            battery_pack: BatteryPackLayout::RectangularAutoSeries,
            handheld_gamepad: Some(HandheldHostProfile {
                model: gp_model.into(),
                display_name: gp_title,
                default_rear_paddles: paddles,
                has_native_touchpad: tp,
                has_dual_trackpads: dual_tp,
            }),
        }
    };

    // 2. MSI Claw family (check Claw 7 AI+ MS-1T42 & Claw A8 MS-1T8K before `a2vm` substring)
    if contains_any(&combined, &["claw a1m", "ms-1t41"]) {
        return make_third_party(
            DeviceId::MsiClawA1m,
            "msi_claw_a1m",
            "MSI Claw A1M Controller".into(),
            2,
            false,
            false,
            Some("LPDDR5"),
        );
    }
    if contains_any(&combined, &["claw 7", "ms-1t42"]) {
        return make_third_party(
            DeviceId::MsiClaw7AiPlus,
            "msi_claw_a1m",
            "MSI Claw 7 AI+ Controller".into(),
            2,
            false,
            false,
            Some("LPDDR5X"),
        );
    }
    if contains_any(&combined, &["claw a8", "ms-1t8k", "bz2em"]) {
        return make_third_party(
            DeviceId::MsiClawA8,
            "msi_claw_a1m",
            "MSI Claw A8 Controller".into(),
            2,
            false,
            false,
            Some("LPDDR5X"),
        );
    }
    if contains_any(&combined, &["claw 8", "a2vm", "ms-1t52"]) {
        return make_third_party(
            DeviceId::MsiClaw8AiPlus,
            "msi_claw_8",
            "MSI Claw 8 AI+ Controller".into(),
            2,
            false,
            false,
            Some("LPDDR5X"),
        );
    }

    // 3. ASUS ROG Xbox Ally / ROG Ally family
    if contains_any(&combined, &["rog xbox ally", "rc73xa", "rc73ya"]) {
        let is_ally_x = contains_any(&combined, &["rc73xa", "ally x"]);
        return make_third_party(
            if is_ally_x {
                DeviceId::RogXboxAllyX
            } else {
                DeviceId::RogXboxAlly
            },
            if is_ally_x {
                "rog_xbox_ally_x"
            } else {
                "rog_xbox_ally"
            },
            if is_ally_x {
                "ROG Xbox Ally X Controller".into()
            } else {
                "ROG Xbox Ally Controller".into()
            },
            2,
            false,
            false,
            Some("LPDDR5X"),
        );
    }
    if contains_any(&combined, &["rog ally x", "rc72la", "rc72l"]) {
        return make_third_party(
            DeviceId::RogAllyX,
            "rog_ally_x",
            "ROG Ally X Controller".into(),
            2,
            false,
            false,
            Some("LPDDR5X"),
        );
    }
    if contains_any(&combined, &["rog ally", "rc71l"]) {
        return make_third_party(
            DeviceId::RogAlly,
            "rog_ally",
            "ROG Ally Controller".into(),
            2,
            false,
            false,
            Some("LPDDR5"),
        );
    }

    // 4. Lenovo Legion Go / Go S / Go 2 family
    if contains_any(
        &combined,
        &[
            "legion go",
            "83e1",
            "8apu1",
            "83l3",
            "8arp1",
            "83n6",
            "83n0",
            "83n1",
            "8asp2",
            "8ahp2",
        ],
    ) {
        let is_go_s = contains_any(&combined, &["go s", "83l3", "8arp1", "83n6"]);
        let is_go_2 = !is_go_s && contains_any(&combined, &["go 2", "83n0", "83n1", "8asp2", "8ahp2"]);
        let (dev_id, gp_model, title, paddles) = if is_go_s {
            (DeviceId::LegionGoS, "legion_go_s", "Legion Go S Controller", 2)
        } else if is_go_2 {
            (DeviceId::LegionGo2, "legion_go", "Legion Go 2 Controller", 4)
        } else {
            (DeviceId::LegionGo, "legion_go", "Legion Go Controller", 4)
        };
        return make_third_party(dev_id, gp_model, title.into(), paddles, true, false, Some("LPDDR5X"));
    }

    // 5. ZOTAC ZONE, AYANEO, OneXPlayer, GPD & generic PC handhelds
    if contains_any(&combined, OTHER_HANDHELD_DMI_TOKENS) {
        let clean_title = if !product.trim().is_empty() {
            product.trim()
        } else {
            board.trim()
        };
        let has_dual = contains_any(&combined, &["zotac zone", "ayaneo kun", "next 2", "next ii"]);
        let has_single_tp = contains_any(&combined, &["win mini", "win max 2", "pocket evo"]);
        let rear_paddles = if contains_any(&combined, &["ayaneo kun", "next 2", "next ii"]) {
            4
        } else if is_zero_paddle_handheld_dmi(&combined) {
            0
        } else {
            2
        };
        let (dev_id, gp_model) = if contains_any(&combined, &["zotac zone", "zotac gaming zone", "g1a1w"]) {
            (DeviceId::ZotacZone, "zotac_zone")
        } else if contains_any(&combined, &["ayaneo next"])
            && !contains_any(&combined, &["next 2", "next ii"])
        {
            (DeviceId::AyaneoNext, "ayaneo_next")
        } else {
            (DeviceId::GenericHandheld, "generic_handheld")
        };
        return make_third_party(
            dev_id,
            gp_model,
            format!("{clean_title} Controller"),
            rear_paddles,
            has_dual || has_single_tp,
            has_dual,
            None,
        );
    }

    // 6. Non-handheld desktop/laptop fallback
    DeviceSpec {
        id: DeviceId::NonHandheld,
        canonical_board_model: canonical_model,
        ram_type: None,
        is_slotless: false,
        include_uma_vram_in_ram_gb: false,
        charge_limit: ChargeLimitStrategy::Unsupported,
        fan_control: FanControlStrategy::ReadOnlyHwmon,
        battery_pack: BatteryPackLayout::RectangularAutoSeries,
        handheld_gamepad: None,
    }
}

pub fn resolve_device_spec(sys_root: &Path) -> DeviceSpec {
    let vendor = read_dmi_field(sys_root, "sys_vendor");
    let product = read_dmi_field(sys_root, "product_name");
    let board = read_dmi_field(sys_root, "board_name");
    resolve_dmi_spec(&vendor, &product, &board)
}


/// Recognizes native Valve Steam Deck HID (`28de:1205`) and InputPlumber's virtual
/// Steam Deck HID targets (`28de:12f0..=12ff`, covering ROG Ally/Xbox Ally `12fd`,
/// MSI Claw `12fa`, Legion Go `12fe`, Legion Go S `12ff`, Legion Go 2 `12fb`,
/// ZOTAC ZONE `12fc`, and Generic `12f0`), returning the normalized lowercase hex PID.
pub fn parse_deck_compatible_hid_pid(vid: &str, pid: &str) -> Option<String> {
    let v = vid.trim().trim_start_matches('0');
    let p = pid.trim().trim_start_matches('0');
    if !v.eq_ignore_ascii_case("28de") || p.is_empty() {
        return None;
    }
    let Ok(code) = u16::from_str_radix(p, 16) else {
        return None;
    };
    if code == 0x1205 || (0x12f0..=0x12ff).contains(&code) {
        Some(format!("{code:04x}"))
    } else {
        None
    }
}

pub fn is_deck_compatible_hid(vid: &str, pid: &str) -> bool {
    parse_deck_compatible_hid_pid(vid, pid).is_some()
}

/// Parses Linux `power_supply/*/usb_type` active bracketed selection (e.g. `"C [PD] PD_PPS"` -> `Some("pd")`).
/// Callers MUST verify `online == 1` on the power_supply node first because `ucsi_acpi` can leave
/// stale `usb_type` selections on unplugged ports.
pub fn parse_active_usb_type_protocol(usb_type: &str) -> Option<&'static str> {
    let start = usb_type.find('[')?;
    let end = usb_type[start + 1..].find(']')? + start + 1;
    let active = usb_type[start + 1..end].trim().to_ascii_uppercase();
    match active.as_str() {
        "PD_PPS" | "PPS" => Some("pd_pps"),
        "PD" | "PD_DRP" => Some("pd"),
        "DCP" | "APPLE_BRICK_ID" | "ACA" => Some("dcp"),
        "CDP" => Some("cdp"),
        "SDP" => Some("sdp"),
        "C" => Some("usb_c"),
        _ => None,
    }
}

/// Infers battery series cell count (`2S`, `3S`, `4S`) from layout strategy and design/live pack voltage.
pub fn infer_battery_series_cells(
    layout: BatteryPackLayout,
    design_voltage_v: Option<f64>,
    live_voltage_v: Option<f64>,
) -> Option<u8> {
    if layout == BatteryPackLayout::DeckLShaped2S1P {
        return Some(2);
    }
    let ref_v = design_voltage_v
        .filter(|v| *v >= 5.5 && *v <= 25.0)
        .or_else(|| live_voltage_v.filter(|v| *v >= 5.5 && *v <= 25.0))?;
    if ref_v >= 13.6 {
        Some(4)
    } else if ref_v >= 9.8 {
        Some(3)
    } else if ref_v >= 6.0 {
        Some(2)
    } else {
        None
    }
}

/// Verifies that the active kernel/EC sysfs tree actually exposes a hardware battery charge-limit
/// node (`steamdeck_hwmon`/`jupiter` `max_battery_charge_level` or `power_supply/BAT*/charge_control_end_threshold`).
/// Prevents rendering a no-op charge-limit slider on handhelds whose mainline ACPI driver lacks threshold support.
pub fn has_hardware_charge_limit_node(sys_root: &Path, strategy: ChargeLimitStrategy) -> bool {
    match strategy {
        ChargeLimitStrategy::DeckHwmonMaxLevel => {
            let Ok(entries) = fs::read_dir(sys_root.join("class/hwmon")) else {
                return false;
            };
            for entry in entries.flatten() {
                let dir = entry.path();
                let name = read_trimmed(dir.join("name"));
                if (name == "steamdeck_hwmon" || name == "jupiter")
                    && dir.join("max_battery_charge_level").is_file()
                {
                    return true;
                }
            }
            false
        }
        ChargeLimitStrategy::SysfsBatteryEndThreshold => {
            let Ok(entries) = fs::read_dir(sys_root.join("class/power_supply")) else {
                return false;
            };
            for entry in entries.flatten() {
                let name = entry.file_name();
                if name.to_string_lossy().starts_with("BAT")
                    && entry.path().join("charge_control_end_threshold").is_file()
                {
                    return true;
                }
            }
            false
        }
        ChargeLimitStrategy::Unsupported => false,
    }
}

pub fn detect_handheld_host_profile(sys_root: &Path) -> Option<HandheldHostProfile> {
    resolve_device_spec(sys_root).handheld_gamepad
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_every_supported_device_family_with_isolated_capabilities() {
        let gal = resolve_dmi_spec("Valve", "Galileo", "F7G");
        assert_eq!(gal.id, DeviceId::SteamDeckGalileo);
        assert!(gal.supports_deck_sailing());
        assert!(gal.supports_deck_fan_control());
        assert_eq!(gal.battery_pack, BatteryPackLayout::DeckLShaped2S1P);
        assert_eq!(gal.ram_type, Some("LPDDR5"));
        assert!(gal.handheld_gamepad.is_none());

        let jup = resolve_dmi_spec("Valve", "", "F7A");
        assert_eq!(jup.id, DeviceId::SteamDeckJupiter);
        assert_eq!(jup.canonical_board_model.as_deref(), Some("Jupiter"));
        assert!(jup.supports_deck_sailing());

        let rc73xa = resolve_dmi_spec("ASUSTeK COMPUTER INC.", "ROG Xbox Ally X RC73XA_RC73XA", "RC73XA");
        assert_eq!(rc73xa.id, DeviceId::RogXboxAllyX);
        assert!(!rc73xa.supports_deck_sailing());
        assert!(!rc73xa.supports_deck_fan_control());
        assert_eq!(rc73xa.charge_limit, ChargeLimitStrategy::SysfsBatteryEndThreshold);
        assert_eq!(rc73xa.battery_pack, BatteryPackLayout::RectangularAutoSeries);
        assert!(!rc73xa.is_slotless);
        let gp = rc73xa.handheld_gamepad.unwrap();
        assert_eq!(gp.model, "rog_xbox_ally_x");
        assert_eq!(gp.default_rear_paddles, 2);

        let rc73ya = resolve_dmi_spec("ASUSTeK", "ROG Xbox Ally RC73YA", "RC73YA");
        assert_eq!(rc73ya.id, DeviceId::RogXboxAlly);

        let rc72 = resolve_dmi_spec("ASUSTeK", "ROG Ally X RC72LA", "RC72LA");
        assert_eq!(rc72.id, DeviceId::RogAllyX);

        let rc71 = resolve_dmi_spec("ASUSTeK", "ROG Ally RC71L", "RC71L");
        assert_eq!(rc71.id, DeviceId::RogAlly);

        let claw1 = resolve_dmi_spec("Micro-Star", "Claw A1M", "MS-1T41");
        assert_eq!(claw1.id, DeviceId::MsiClawA1m);
        let claw7 = resolve_dmi_spec("Micro-Star", "Claw 7 AI+ A2VM", "MS-1T42");
        assert_eq!(claw7.id, DeviceId::MsiClaw7AiPlus);
        let clawa8 = resolve_dmi_spec("Micro-Star", "Claw A8 BZ2EM", "MS-1T8K");
        assert_eq!(clawa8.id, DeviceId::MsiClawA8);
        let claw8 = resolve_dmi_spec("Micro-Star", "Claw 8 AI+ A2VM", "MS-1T52");
        assert_eq!(claw8.id, DeviceId::MsiClaw8AiPlus);

        let go = resolve_dmi_spec("LENOVO", "83E1", "Legion Go 8APU1");
        assert_eq!(go.id, DeviceId::LegionGo);
        assert_eq!(go.handheld_gamepad.unwrap().default_rear_paddles, 4);

        let gos = resolve_dmi_spec("LENOVO", "83N6", "LNVNB161216");
        assert_eq!(gos.id, DeviceId::LegionGoS);
        assert_eq!(gos.handheld_gamepad.unwrap().default_rear_paddles, 2);

        let go2 = resolve_dmi_spec("LENOVO", "83N0", "Legion Go 8ASP2");
        assert_eq!(go2.id, DeviceId::LegionGo2);
        assert_eq!(go2.handheld_gamepad.unwrap().default_rear_paddles, 4);

        let zone = resolve_dmi_spec("ZOTAC", "ZOTAC ZONE", "G1A1W");
        assert_eq!(zone.id, DeviceId::ZotacZone);
        assert!(zone.handheld_gamepad.unwrap().has_dual_trackpads);

        let next = resolve_dmi_spec("AYANEO", "AYANEO NEXT", "NEXT");
        assert_eq!(next.id, DeviceId::AyaneoNext);
        assert!(next.is_slotless);
        assert_eq!(next.handheld_gamepad.unwrap().default_rear_paddles, 0);

        let next2 = resolve_dmi_spec("AYANEO", "AYANEO NEXT 2", "NEXT 2");
        assert_eq!(next2.id, DeviceId::GenericHandheld);
        assert!(!next2.is_slotless);
        assert_eq!(next2.handheld_gamepad.unwrap().default_rear_paddles, 4);

        let aya2 = resolve_dmi_spec("AYANEO", "AYANEO 2", "AYANEO 2");
        assert_eq!(aya2.handheld_gamepad.unwrap().default_rear_paddles, 0);

        let gpd = resolve_dmi_spec("GPD", "G1617-01", "GPD Win Mini");
        assert_eq!(gpd.id, DeviceId::GenericHandheld);
        assert!(gpd.handheld_gamepad.unwrap().has_native_touchpad);

        let desktop = resolve_dmi_spec("ASUS", "Desktop Z790", "MS-7D89");
        assert_eq!(desktop.id, DeviceId::NonHandheld);
        assert_eq!(desktop.charge_limit, ChargeLimitStrategy::Unsupported);
        assert!(desktop.handheld_gamepad.is_none());

        let empty = resolve_dmi_spec("", "", "");
        assert_eq!(empty.id, DeviceId::SteamDeckGalileo);
        assert!(!is_slotless_board_model(""));
        assert_eq!(normalize_board_model_name("F7G"), "Galileo");
        assert_eq!(parse_deck_compatible_hid_pid("000028DE", "00001205").as_deref(), Some("1205"));
        assert_eq!(parse_deck_compatible_hid_pid("000028DE", "000012FD").as_deref(), Some("12fd"));
        assert_eq!(parse_deck_compatible_hid_pid("28de", "12fa").as_deref(), Some("12fa"));
        assert_eq!(parse_deck_compatible_hid_pid("28de", "12ff").as_deref(), Some("12ff"));
        assert!(parse_deck_compatible_hid_pid("28de", "11ff").is_none());
        assert_eq!(parse_active_usb_type_protocol("C [PD] PD_PPS"), Some("pd"));
        assert_eq!(parse_active_usb_type_protocol("C PD [PD_PPS]"), Some("pd_pps"));
        assert_eq!(parse_active_usb_type_protocol("[C] PD PD_PPS"), Some("usb_c"));
        assert_eq!(parse_active_usb_type_protocol("PD"), None);
        assert_eq!(infer_battery_series_cells(BatteryPackLayout::DeckLShaped2S1P, None, None), Some(2));
        assert_eq!(infer_battery_series_cells(BatteryPackLayout::RectangularAutoSeries, Some(16.065), Some(17.1)), Some(4));
        assert_eq!(infer_battery_series_cells(BatteryPackLayout::RectangularAutoSeries, Some(11.55), None), Some(3));
        assert_eq!(infer_battery_series_cells(BatteryPackLayout::RectangularAutoSeries, None, Some(7.8)), Some(2));
        assert_eq!(infer_battery_series_cells(BatteryPackLayout::RectangularAutoSeries, None, Some(4.2)), None);

        let tmp = std::env::temp_dir().join(format!("pt-reg-cl-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(tmp.join("class/hwmon/hwmon0")).unwrap();
        fs::create_dir_all(tmp.join("class/power_supply/BAT0")).unwrap();
        assert!(!has_hardware_charge_limit_node(&tmp, ChargeLimitStrategy::DeckHwmonMaxLevel));
        assert!(!has_hardware_charge_limit_node(&tmp, ChargeLimitStrategy::SysfsBatteryEndThreshold));
        assert!(!has_hardware_charge_limit_node(&tmp, ChargeLimitStrategy::Unsupported));
        fs::write(tmp.join("class/hwmon/hwmon0/name"), "steamdeck_hwmon\n").unwrap();
        fs::write(tmp.join("class/hwmon/hwmon0/max_battery_charge_level"), "80\n").unwrap();
        fs::write(tmp.join("class/power_supply/BAT0/charge_control_end_threshold"), "80\n").unwrap();
        assert!(has_hardware_charge_limit_node(&tmp, ChargeLimitStrategy::DeckHwmonMaxLevel));
        assert!(has_hardware_charge_limit_node(&tmp, ChargeLimitStrategy::SysfsBatteryEndThreshold));
        let _ = fs::remove_dir_all(&tmp);
    }
}
