use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Clone, Debug, Serialize)]
pub struct Rail {
    pub w: Option<f64>,
    pub voltage_v: Option<f64>,
    pub current_a: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
pub struct GpuMetrics {
    pub apu_w: Option<f64>,
    pub cpu_w: Option<f64>,
    pub soc_w: Option<f64>,
    pub gpu_w: Option<f64>,
    pub has_soc_rail: bool,
    pub rails: BTreeMap<&'static str, Rail>,
    pub cores_w: Vec<Option<f64>>,
    #[serde(skip)]
    pub raw_v3_core_slots_w: Option<[Option<f64>; 16]>,
}

fn word(data: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes([data[offset], data[offset + 1]])
}
fn scaled(value: u16) -> Option<f64> {
    (value != u16::MAX).then_some(f64::from(value) / 1000.0)
}

fn scaled_u32(data: &[u8], offset: usize) -> Option<f64> {
    let value = u32::from(word(data, offset)) | (u32::from(word(data, offset + 2)) << 16);
    (value != u32::MAX).then_some(f64::from(value) / 1000.0)
}

pub fn supported_gpu_metrics(major: u8, minor: u8, size: usize) -> bool {
    matches!((major, minor), (2, 0 | 1) if size >= 120)
        || matches!((major, minor), (2, 2) if size >= 128)
        || matches!((major, minor), (2, 3) if size >= 152)
        || matches!((major, minor), (2, 4) if size >= 168)
        || matches!((major, minor), (3, 0) if size >= 264)
}

// gpu_metrics_v3_0 (Strix Point, Ryzen AI Z2 Extreme) exposes average_apu_power (120),
// average_gfx_power (124), and average_all_core_power (132), plus a separate average_ipu_power
// (116) without a dedicated average_soc_power sensor; keep soc_w strictly None rather than
// disguising package uncore/NPU remainder as a hardware SoC sensor.
fn decode_v3_0(data: &[u8]) -> GpuMetrics {
    let [apu_w, gpu_w, cpu_w] = [120, 124, 132].map(|offset| scaled_u32(data, offset));
    let soc_w = None;
    let rails = [("cpu", cpu_w), ("soc", soc_w), ("gpu", gpu_w)]
        .into_iter()
        .map(|(key, w)| (key, Rail { w, voltage_v: None, current_a: None }))
        .collect();
    // kgd_pp_interface.h struct gpu_metrics_v3_0: uint16_t average_core_power[16] [mW]
    // immediately follows uint32_t average_all_core_power (132..136) at bytes 136..168.
    // Harvested Strix Point dies (e.g. 8-core Ryzen AI Z2 Extreme) leave fused-off CCX slots at 0 mW
    // rather than 0xFFFF; drop sparse 0 mW slots when active cores (> 0 mW) are present.
    let raw: [Option<f64>; 16] = std::array::from_fn(|i| scaled(word(data, 136 + 2 * i)));
    let some_count = raw.iter().filter(|v| v.is_some()).count();
    let positive: Vec<Option<f64>> = raw
        .iter()
        .copied()
        .filter(|v| v.is_some_and(|w| w > 0.0))
        .collect();
    let cores_w = if !positive.is_empty() && some_count > positive.len() {
        positive
    } else {
        match raw.iter().rposition(|v| v.is_some()) {
            Some(last) => raw[..=(last.max(3))].to_vec(),
            None => vec![None; 4],
        }
    };
    GpuMetrics {
        apu_w,
        cpu_w,
        soc_w,
        gpu_w,
        has_soc_rail: false,
        rails,
        cores_w,
        raw_v3_core_slots_w: Some(raw),
    }
}

pub fn decode_gpu_metrics(data: &[u8]) -> Result<GpuMetrics, String> {
    if data.len() < 4 {
        return Err("gpu_metrics header truncated".into());
    }
    let size = usize::from(word(data, 0));
    let (major, minor) = (data[2], data[3]);
    if !supported_gpu_metrics(major, minor, size) || data.len() < size {
        return Err(format!("unsupported gpu_metrics {major}.{minor}/{size}"));
    }
    if (major, minor) == (3, 0) {
        return Ok(decode_v3_0(data));
    }
    // Linux kernel kgd_pp_interface.h struct gpu_metrics_v2_0..v2_4 layouts for Van Gogh / Aerith & Sephiroth:
    // v2.0 places uint64_t system_clock_counter at offset 8 (+4 alignment shift); v2.1..v2.4 share offsets 40 & 48;
    // only v2.4 (size >= 168) appends average_{cpu,soc,gfx}_{voltage,current} at offsets 152 & 158.
    let (power_offset, core_offset, has_vi) = match (major, minor) {
        (2, 0) => (44, 52, false),
        (2, 1..=3) => (40, 48, false),
        (2, 4) => (40, 48, true),
        _ => return Err(format!("unsupported gpu_metrics {major}.{minor}/{size}")),
    };
    let powers: [Option<f64>; 4] =
        std::array::from_fn(|i| scaled(word(data, power_offset + 2 * i)));
    let mut rails = BTreeMap::new();
    for (i, key) in ["cpu", "soc", "gpu"].iter().enumerate() {
        rails.insert(
            *key,
            Rail {
                w: powers[i + 1],
                voltage_v: has_vi.then(|| scaled(word(data, 152 + 2 * i))).flatten(),
                current_a: has_vi.then(|| scaled(word(data, 158 + 2 * i))).flatten(),
            },
        );
    }
    Ok(GpuMetrics {
        apu_w: powers[0],
        cpu_w: powers[1],
        soc_w: powers[2],
        gpu_w: powers[3],
        has_soc_rail: true,
        rails,
        cores_w: (0..4).map(|i| scaled(word(data, core_offset + 2 * i))).collect(),
        raw_v3_core_slots_w: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn write(data: &mut [u8], offset: usize, value: u16) {
        data[offset..offset + 2].copy_from_slice(&value.to_le_bytes());
    }
    #[test]
    fn decodes_watts_rails_and_invalid_sentinels() {
        let mut data = vec![0; 168];
        write(&mut data, 0, 168);
        data[2] = 2;
        data[3] = 4;
        for (i, value) in [5000, 2000, 1000, u16::MAX].iter().enumerate() {
            write(&mut data, 40 + 2 * i, *value);
        }
        write(&mut data, 152, 800);
        write(&mut data, 158, 2500);
        write(&mut data, 48, 500);
        let result = decode_gpu_metrics(&data).unwrap();
        assert!(result.has_soc_rail);
        assert_eq!(result.apu_w, Some(5.0));
        assert_eq!(result.soc_w, Some(1.0));
        assert_eq!(result.gpu_w, None);
        assert_eq!(result.rails["cpu"].voltage_v, Some(0.8));
        assert_eq!(result.rails["cpu"].current_a, Some(2.5));
        assert_eq!(result.cores_w[0], Some(0.5));
        assert_eq!(result.cores_w[1], Some(0.0));
    }
    #[test]
    fn decodes_v3_0_power_from_rog_xbox_ally_x() {
        let mut data = vec![0; 264];
        data[136..168].fill(0xff);
        write(&mut data, 0, 264);
        data[2] = 3;
        data[3] = 0;
        for (offset, value) in [(112, 6663), (120, 6663), (124, 1947), (132, 1741)] {
            write(&mut data, offset, value);
        }
        for (core_idx, mw) in [240u16, 210, 230, 195, 180, 175, 260, 251].into_iter().enumerate() {
            write(&mut data, 136 + 2 * core_idx, mw);
        }
        let result = decode_gpu_metrics(&data).unwrap();
        assert!(!result.has_soc_rail);
        assert_eq!((result.apu_w, result.gpu_w, result.cpu_w), (Some(6.663), Some(1.947), Some(1.741)));
        assert_eq!(result.soc_w, None);
        assert_eq!(result.rails["soc"].w, None);
        assert_eq!(result.rails["cpu"].w, Some(1.741));
        assert_eq!(result.cores_w.len(), 8);
        assert_eq!(result.cores_w[0], Some(0.24));
        assert_eq!(result.cores_w[7], Some(0.251));
        // 0x0000FFFF (65.535 W) is a valid u32 reading, not a u16::MAX sentinel
        write(&mut data, 120, u16::MAX);
        write(&mut data, 122, 0);
        assert_eq!(decode_gpu_metrics(&data).unwrap().apu_w, Some(65.535));
        write(&mut data, 120, 6663);
        write(&mut data, 122, 1);
        assert_eq!(decode_gpu_metrics(&data).unwrap().apu_w, Some(72.199));
        data[124..128].fill(0xff);
        let result = decode_gpu_metrics(&data).unwrap();
        assert_eq!((result.gpu_w, result.soc_w), (None, None));
        assert!(decode_gpu_metrics(&data[..200]).is_err());
        data[3] = 1;
        assert!(decode_gpu_metrics(&data).is_err());
    }
    #[test]
    fn rejects_truncated_and_unsupported_abi() {
        assert_eq!(
            decode_gpu_metrics(&[0; 3]).unwrap_err(),
            "gpu_metrics header truncated"
        );
        let mut data = vec![0; 168];
        write(&mut data, 0, 168);
        data[2] = 2;
        data[3] = 5;
        assert!(decode_gpu_metrics(&data).is_err());
        data[3] = 3;
        write(&mut data, 0, 150);
        assert!(decode_gpu_metrics(&data).is_err());
        data[3] = 4;
        write(&mut data, 0, 169);
        assert!(decode_gpu_metrics(&data).is_err());
    }
    #[test]
    fn decodes_legacy_lcd_v2_0_through_v2_3_without_fabricating_vi_rails() {
        for (minor, len, p_off, c_off) in [
            (0u8, 120usize, 44usize, 52usize),
            (1, 120, 40, 48),
            (2, 128, 40, 48),
            (3, 152, 40, 48),
        ] {
            let mut data = vec![0xFF; len];
            write(&mut data, 0, len as u16);
            data[2] = 2;
            data[3] = minor;
            for (i, v) in [9200u16, 3500, 1200, 4500].into_iter().enumerate() {
                write(&mut data, p_off + 2 * i, v);
            }
            for (i, v) in [900u16, 850, 880, 870].into_iter().enumerate() {
                write(&mut data, c_off + 2 * i, v);
            }
            let m = decode_gpu_metrics(&data).unwrap();
            assert_eq!((m.apu_w, m.cpu_w, m.soc_w, m.gpu_w), (Some(9.2), Some(3.5), Some(1.2), Some(4.5)));
            assert_eq!(m.cores_w, [Some(0.9), Some(0.85), Some(0.88), Some(0.87)]);
            assert_eq!(m.rails["cpu"].w, Some(3.5));
            assert!(m.rails["cpu"].voltage_v.is_none());
            assert!(m.rails["cpu"].current_a.is_none());
        }
    }
}
