use power_timeline_core::{
    engine::{Config, Engine},
    server,
    util::{Error, Result, error},
};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[cfg(feature = "fixture")]
const BUILD_KIND: &str = "POWER_TIMELINE_FIXTURE_ONLY_V1";
#[cfg(not(feature = "fixture"))]
const BUILD_KIND: &str = "POWER_TIMELINE_PRODUCTION_V1";

fn config(arguments: &[String]) -> Result<(Config, PathBuf)> {
    let mut runtime = None;
    let mut settings = None;
    let mut steam = None;
    let mut plugin = None;
    let mut fixture = None;
    let mut sys = PathBuf::from("/sys");
    let mut proc = PathBuf::from("/proc");
    let mut fan = PathBuf::from("/run/power-timeline/fan");
    let mut fan_overridden = false;
    let mut sailing = None;
    let mut clock = None;
    let mut manual = false;
    let mut max_bytes = 256 * 1024 * 1024;
    let mut index = 0;
    while index < arguments.len() {
        let flag = &arguments[index];
        index += 1;
        if flag == "--manual" {
            if !cfg!(feature = "fixture") {
                return error("Fixture flags are unavailable in production builds");
            }
            manual = true;
            continue;
        }
        let value = arguments
            .get(index)
            .ok_or_else(|| Error(format!("Missing value for {flag}")))?;
        index += 1;
        match flag.as_str() {
            "--runtime-dir" => runtime = Some(PathBuf::from(value)),
            "--settings-dir" => settings = Some(PathBuf::from(value)),
            "--steam-root" => steam = Some(PathBuf::from(value)),
            "--plugin-root" => plugin = Some(PathBuf::from(value)),
            "--fixture-root" | "--sys-root" | "--proc-root" | "--fan-dir" | "--sailing-dir"
            | "--clock-file" | "--max-bytes" => {
                if !cfg!(feature = "fixture") {
                    return error("Fixture flags are unavailable in production builds");
                }
                match flag.as_str() {
                    "--fixture-root" => fixture = Some(PathBuf::from(value)),
                    "--sys-root" => sys = value.into(),
                    "--proc-root" => proc = value.into(),
                    "--fan-dir" => {
                        fan = value.into();
                        fan_overridden = true;
                    }
                    "--sailing-dir" => sailing = Some(PathBuf::from(value)),
                    "--clock-file" => clock = Some(PathBuf::from(value)),
                    "--max-bytes" => {
                        max_bytes = value
                            .parse::<u64>()
                            .map_err(|_| Error("Invalid storage size limit".into()))?
                    }
                    _ => unreachable!(),
                }
            }
            _ => return error(format!("Unknown backend argument: {flag}")),
        }
    }
    let runtime = runtime.ok_or_else(|| Error("DECKY_PLUGIN_RUNTIME_DIR is unavailable".into()))?;
    let sailing = sailing.unwrap_or_else(|| {
        if fan_overridden {
            power_timeline_core::sailing::derive_lease_dir_for_runtime(&runtime, &fan)
        } else {
            PathBuf::from(power_timeline_core::sailing::DEFAULT_LEASE_DIRECTORY)
        }
    });
    let user_home = std::env::var_os("DECKY_USER_HOME")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .ok_or_else(|| Error("Steam user home is unavailable".into()))?;
    let steam_root = steam.unwrap_or_else(|| user_home.join(".steam/steam"));
    let executable = std::env::current_exe()?;
    let plugin_root = plugin
        .or_else(|| {
            executable
                .parent()
                .and_then(Path::parent)
                .map(Path::to_path_buf)
        })
        .ok_or_else(|| Error("Plugin root is unavailable".into()))?;
    if cfg!(feature = "fixture") {
        let fixture = fixture.ok_or_else(|| {
            Error("Fixture builds require an owned OS-isolated fixture root".into())
        })?;
        if fixture != Path::new("/fixture")
            || fs::canonicalize(&fixture)? != fixture
            || fs::read_to_string(fixture.join(".power-timeline-fixture"))?
                != "power-timeline-fixture-v1\n"
        {
            return error("Invalid native fixture boundary");
        }
        for path in [&runtime, &sys, &proc, &steam_root, &fan, &sailing]
            .into_iter()
            .chain(settings.iter())
            .chain(clock.iter())
        {
            if !path.is_absolute()
                || !path.starts_with(&fixture)
                || path
                    .components()
                    .any(|c| matches!(c, std::path::Component::ParentDir))
            {
                return error("Native fixture inputs must remain inside their owned boundary");
            }
            let mut parent = path.as_path();
            while !parent.exists() {
                parent = parent
                    .parent()
                    .ok_or_else(|| Error("Invalid native fixture input".into()))?;
            }
            if !fs::canonicalize(parent)?.starts_with(&fixture) {
                return error("Native fixture inputs cannot follow external symlinks");
            }
        }
    }
    power_timeline_core::sailing::validate_runtime_sailing_directories(&runtime, &fan, &sailing)?;
    let cfg = Config {
        runtime,
        settings,
        sys_root: sys,
        proc_root: proc,
        steam_root,
        plugin_root,
        fan_directory: fan,
        clock_file: clock,
        manual,
        max_bytes,
    };
    Ok((cfg, sailing))
}
fn internal(arguments: &[String]) -> Result<bool> {
    let Some(mode) = arguments.first().map(String::as_str) else {
        return Ok(false);
    };
    let count = match mode {
        "--sailing-guard" => 5,
        "--fan-worker" | "--fan-cleanup" => 3,
        _ => return Ok(false),
    };
    if arguments.len() < count {
        return error("Invalid independent controller command");
    }
    let directory = Path::new(&arguments[1]);
    let session = &arguments[2];
    let mut lease_dir = power_timeline_core::sailing::Sailing::derive_lease_dir(directory);
    let mut rest = count;
    if mode == "--sailing-guard" && arguments.get(rest).map(String::as_str) == Some("--lease-dir") {
        let value = arguments
            .get(rest + 1)
            .ok_or_else(|| Error("Invalid independent controller flags".into()))?;
        lease_dir = PathBuf::from(value);
        rest += 2;
    }
    let mut sys = PathBuf::from("/sys");
    let mut proc = PathBuf::from("/proc");
    if arguments.len() != rest {
        if !cfg!(feature = "fixture")
            || arguments.len() != rest + 4
            || arguments[rest] != "--sys-root"
            || arguments[rest + 2] != "--proc-root"
        {
            return error("Invalid independent controller flags");
        }
        sys = PathBuf::from(&arguments[rest + 1]);
        proc = PathBuf::from(&arguments[rest + 3]);
    }
    if cfg!(feature = "fixture") {
        let valid_lease = lease_dir.is_absolute()
            && lease_dir.starts_with("/fixture")
            && !lease_dir
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir))
            && {
                let mut parent = lease_dir.as_path();
                while !parent.exists() {
                    let Some(next) = parent.parent() else {
                        return error("Invalid independent controller fixture boundary");
                    };
                    parent = next;
                }
                fs::canonicalize(parent)?.starts_with("/fixture")
            };
        if fs::read_to_string("/fixture/.power-timeline-fixture")? != "power-timeline-fixture-v1\n"
            || !fs::canonicalize(directory)?.starts_with("/fixture")
            || (mode == "--sailing-guard" && !valid_lease)
            || !fs::canonicalize(&sys)?.starts_with("/fixture")
            || proc != Path::new("/proc")
        {
            return error("Invalid independent controller fixture boundary");
        }
    }
    match mode {
        "--sailing-guard" => power_timeline_core::sailing::run_guard_with_lease(
            directory,
            &lease_dir,
            session,
            arguments[3]
                .parse()
                .map_err(|_| Error("Invalid guard owner".into()))?,
            &arguments[4],
            &sys,
            &proc,
        )?,
        _ => power_timeline_core::fan::run_worker(
            directory,
            session,
            &sys,
            &proc,
            mode == "--fan-cleanup",
        )?,
    }
    Ok(true)
}
fn run() -> Result<()> {
    let arguments: Vec<_> = std::env::args().skip(1).collect();
    if arguments == ["--version"] {
        println!(
            "power-timeline-core {} protocol=1 {BUILD_KIND}",
            env!("CARGO_PKG_VERSION")
        );
        return Ok(());
    }
    if internal(&arguments)? {
        return Ok(());
    }
    let (config, sailing_directory) = config(&arguments)?;
    let mut engine = Engine::new(config)?;
    let controls = power_timeline_core::controllers::Controllers::with_sailing_directory(
        &engine.config,
        &sailing_directory,
    );
    engine.controls = Some(Box::new(controls));
    server::serve(engine)
}
fn main() {
    if let Err(error) = run() {
        eprintln!("Power Timeline Rust backend: {error}");
        std::process::exit(1);
    }
}
