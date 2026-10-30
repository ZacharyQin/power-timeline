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
    if major != 2 || minor != 4 || size < 168 || data.len() < size {
        return Err(format!("unsupported gpu_metrics {major}.{minor}/{size}"));
    }
    let powers: [Option<f64>; 4] = std::array::from_fn(|i| scaled(word(data, 40 + 2 * i)));
    let mut rails = BTreeMap::new();
    for (i, key) in ["cpu", "soc", "gpu"].iter().enumerate() {
        rails.insert(
            *key,
            Rail {
                w: powers[i + 1],
                voltage_v: scaled(word(data, 152 + 2 * i)),
                current_a: scaled(word(data, 158 + 2 * i)),
            },
        );
    }
    Ok(GpuMetrics {
        apu_w: powers[0],
        cpu_w: powers[1],
        soc_w: powers[2],
        gpu_w: powers[3],
        rails,
        cores_w: std::array::from_fn(|i| scaled(word(data, 48 + 2 * i))),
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
        data[3] = 3;
        assert!(decode_gpu_metrics(&data).is_err());
        data[3] = 4;
        write(&mut data, 0, 169);
        assert!(decode_gpu_metrics(&data).is_err());
    }
}
