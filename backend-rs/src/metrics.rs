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
    pub rails: BTreeMap<&'static str, Rail>,
    pub cores_w: [Option<f64>; 4],
}

fn word(data: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes([data[offset], data[offset + 1]])
}
fn scaled(value: u16) -> Option<f64> {
    (value != u16::MAX).then_some(f64::from(value) / 1000.0)
}

pub fn decode_gpu_metrics(data: &[u8]) -> Result<GpuMetrics, String> {
    if data.len() < 4 {
        return Err("gpu_metrics header truncated".into());
    }
    let size = usize::from(word(data, 0));
    let (major, minor) = (data[2], data[3]);
    // Linux kernel kgd_pp_interface.h struct gpu_metrics_v2_0..v2_4 layouts for Van Gogh / Aerith & Sephiroth:
    // v2.0 places uint64_t system_clock_counter at offset 8 (+4 alignment shift); v2.1..v2.4 share offsets 40 & 48;
    // only v2.4 (size >= 168) appends average_{cpu,soc,gfx}_{voltage,current} at offsets 152 & 158.
    let (min_size, power_offset, core_offset, has_vi) = match (major, minor) {
        (2, 0) => (120, 44, 52, false),
        (2, 1) => (120, 40, 48, false),
        (2, 2) => (128, 40, 48, false),
        (2, 3) => (152, 40, 48, false),
        (2, 4) => (168, 40, 48, true),
        _ => return Err(format!("unsupported gpu_metrics {major}.{minor}/{size}")),
    };
    if size < min_size || data.len() < size {
        return Err(format!("unsupported gpu_metrics {major}.{minor}/{size}"));
    }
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
        rails,
        cores_w: std::array::from_fn(|i| scaled(word(data, core_offset + 2 * i))),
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
        assert_eq!(result.apu_w, Some(5.0));
        assert_eq!(result.gpu_w, None);
        assert_eq!(result.rails["cpu"].voltage_v, Some(0.8));
        assert_eq!(result.rails["cpu"].current_a, Some(2.5));
        assert_eq!(result.cores_w[0], Some(0.5));
        assert_eq!(result.cores_w[1], Some(0.0));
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
