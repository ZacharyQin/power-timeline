use std::{env, fs, path::PathBuf};

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let fixtures_dir = manifest_dir.join("../tests/fixtures/devices");
    println!("cargo:rerun-if-changed={}", fixtures_dir.display());

    let mut entries: Vec<(String, PathBuf)> = Vec::new();
    if let Ok(read_dir) = fs::read_dir(&fixtures_dir) {
        for item in read_dir.flatten() {
            let path = item.path();
            if path.is_file() && path.extension().and_then(|e| e.to_str()) == Some("json") {
                if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                    println!("cargo:rerun-if-changed={}", path.display());
                    entries.push((name.to_string(), path));
                }
            }
        }
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0));

    let mut out = String::from("pub const EMBEDDED_DEVICE_FIXTURES: &[(&str, &str)] = &[\n");
    for (name, path) in entries {
        let canonical = fs::canonicalize(&path).unwrap_or(path);
        let lit_path = canonical.to_str().expect("utf-8 fixture path");
        out.push_str(&format!("    ({name:?}, include_str!({lit_path:?})),\n"));
    }
    out.push_str("];\n");

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    fs::write(out_dir.join("embedded_device_fixtures.rs"), out).expect("write embedded fixtures");
}
