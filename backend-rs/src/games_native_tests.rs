//! Procfs/VDF discovery and stale metadata behavior using actual native I/O.
use crate::{games::GameTracker, util};
use serde_json::json;
use std::{
    fs,
    os::unix::fs::symlink,
    path::{Path, PathBuf},
};
struct Root(PathBuf);
impl Root {
    fn new() -> Self {
        assert_eq!(std::env::current_dir().unwrap(), Path::new("/fixture"));
        let p = Path::new("/fixture").join(format!("games-{}", util::uuid().unwrap()));
        fs::create_dir(&p).unwrap();
        let r = Self(p);
        r.put("proc/stat", "cpu 1 2 3 4 5 6 7 8 9 10\n");
        r
    }
    fn put(&self, name: &str, body: impl AsRef<[u8]>) {
        let p = self.0.join(name);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, body).unwrap();
    }
    fn process(&self, pid: i64, start: i64, environment: &[u8]) {
        let mut fields = vec!["0".to_string(); 20];
        fields[11] = "10".into();
        fields[12] = "2".into();
        fields[19] = start.to_string();
        self.put(
            &format!("proc/{pid}/stat"),
            format!("{pid} (owned (game) process) {}", fields.join(" ")),
        );
        self.put(&format!("proc/{pid}/environ"), environment);
        fs::create_dir_all(self.0.join(format!("proc/{pid}/fd"))).unwrap();
    }
    fn fd(&self, pid: i64, n: i64, target: &str, info: &str) {
        let p = self.0.join(format!("proc/{pid}/fd/{n}"));
        let _ = fs::remove_file(&p);
        symlink(target, p).unwrap();
        self.put(&format!("proc/{pid}/fdinfo/{n}"), info);
    }
    fn tracker(&self) -> GameTracker {
        GameTracker::new(&self.0.join("proc"), &self.0.join("steam"))
    }
}
impl Drop for Root {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
fn shortcut(name: &str) -> Vec<u8> {
    let mut v = b"\0shortcuts\0\x000\0\x02appid\0".to_vec();
    v.extend(0x80000001u32.to_le_bytes());
    v.extend(b"\x01appname\0");
    v.extend(name.as_bytes());
    v.extend([0, 8, 8, 8]);
    v
}
#[test]
fn appid_precedence_gameid_fallback_cached_identity_and_pid_reuse() {
    let r = Root::new();
    r.process(510, 99, b"SteamAppId=10\0SteamGameId=20\0ignored\0");
    r.process(511, 100, b"SteamAppId=0\0SteamGameId=20\0");
    r.process(512, 101, b"SteamAppId=invalid\0SteamGameId=0\0");
    r.put("proc/not-a-pid/stat", "invalid");
    let mut t = r.tracker();
    let groups = t.scan();
    assert_eq!(groups.len(), 2);
    assert!(groups.iter().any(|g| g["game_id"] == "10"));
    assert!(groups.iter().any(|g| g["game_id"] == "20"));
    assert_eq!(groups[0]["cpu_total_ticks"], 36);
    fs::remove_file(r.0.join("proc/510/environ")).unwrap();
    assert_eq!(t.scan().len(), 2);
    r.process(510, 199, b"SteamGameId=30\0");
    let groups = t.scan();
    assert!(!groups.iter().any(|g| g["game_id"] == "10"));
    assert!(groups.iter().any(|g| g["game_id"] == "30"));
    r.process(512, 101, b"SteamAppId=40\0");
    for _ in 0..5 {
        t.scan();
    }
    assert!(t.scan().iter().any(|g| g["game_id"] == "40"));
}
#[test]
fn gpu_clients_deduplicate_overlap_and_shared_game_ownership_becomes_unknown() {
    let r = Root::new();
    r.process(510, 1, b"SteamAppId=10\0");
    r.fd(510,4,"/dev/dri/renderD128","drm-client-id: 5\ndrm-pdev: 0000:03:00.0\ndrm-driver: amdgpu\ndrm-engine-gfx: 40 ns\ndrm-engine-compute: 60 ns\n");
    r.fd(510,5,"/dev/dri/renderD128","drm-client-id: 5\ndrm-pdev: 0000:03:00.0\ndrm-driver: amdgpu\ndrm-engine-gfx: 30 ns\ndrm-engine-compute: 50 ns\n");
    r.fd(510, 6, "/fixture/not-dri", "ignored");
    let mut t = r.tracker();
    let groups = t.scan();
    assert_eq!(groups[0]["processes"][0]["gpu_ns"], 60);
    assert_eq!(groups[0]["gpu_complete"], true);
    r.process(511, 2, b"SteamAppId=20\0");
    r.fd(
        511,
        4,
        "/dev/dri/renderD128",
        "drm-client-id: 5\ndrm-pdev: 0000:03:00.0\ndrm-driver: amdgpu\ndrm-engine-gfx: 40 ns\n",
    );
    let groups = t.scan();
    assert_eq!(groups.len(), 2);
    assert!(groups.iter().all(|g| g["gpu_complete"] == false));
}
#[test]
fn unreadable_fd_invalid_units_and_cpu_counters_remain_unknown() {
    let r = Root::new();
    r.process(510, 1, b"SteamAppId=10\0");
    r.fd(
        510,
        4,
        "/dev/dri/renderD128",
        "drm-client-id: 1\ndrm-pdev: x\ndrm-driver: amdgpu\ndrm-engine-gfx: 8 ms\n",
    );
    r.put("proc/stat", "cpu invalid\n");
    let mut t = r.tracker();
    let groups = t.scan();
    assert_eq!(groups[0]["gpu_complete"], false);
    assert!(groups[0]["cpu_total_ticks"].is_null());
    assert!(groups[0]["processes"][0]["gpu_ns"].is_null());
    fs::remove_dir_all(r.0.join("proc/510/fd")).unwrap();
    assert_eq!(t.scan()[0]["gpu_complete"], false);
    r.put("proc/510/stat", "invalid");
    assert!(t.scan().is_empty());
}
#[test]
fn conflicting_shortcuts_refresh_drop_conflicts_and_keep_last_good_parse() {
    let r = Root::new();
    r.put("steam/userdata/1/config/shortcuts.vdf", shortcut("First"));
    r.put("steam/userdata/2/config/shortcuts.vdf", shortcut("Second"));
    r.put("steam/userdata/3/config/other", "ignored");
    let mut t = r.tracker();
    assert!(t.resolve_names(vec!["2147483649".into()]).is_empty());
    fs::remove_file(r.0.join("steam/userdata/2/config/shortcuts.vdf")).unwrap();
    for _ in 0..5 {
        t.scan();
    }
    assert_eq!(
        t.resolve_names(vec!["2147483649".into()])[0]["name"],
        "First"
    );
    let revision = t.name_revision;
    r.put("steam/userdata/1/config/shortcuts.vdf", b"broken data");
    for _ in 0..5 {
        t.scan();
    }
    assert_eq!(t.name_revision, revision);
    assert_eq!(
        t.resolve_names(vec!["2147483649".into()])[0]["name"],
        "First"
    );
    r.put("steam/userdata/1/config/shortcuts.vdf", shortcut("Updated"));
    for _ in 0..5 {
        t.scan();
    }
    assert_eq!(
        t.resolve_names(vec!["2147483649".into()])[0]["name"],
        "Updated"
    );
}
#[test]
fn invalid_manifests_names_and_quoted_escapes_do_not_override_valid_metadata() {
    let r = Root::new();
    r.put(
        "steam/steamapps/appmanifest_10.acf",
        b"\"appid\" \"10\" \"name\" \"Escaped \\\"Name\\\" \\\\ Path\"",
    );
    r.put(
        "steam/steamapps/appmanifest_11.acf",
        b"\"appid\" \"not-numeric\" \"name\" \"ignored\"",
    );
    r.put(
        "steam/steamapps/appmanifest_12.acf",
        b"\"appid\" \"12\" \"name\" \"unterminated",
    );
    let mut t = r.tracker();
    assert!(t.resolve_names(vec!["11".into(), "12".into()]).is_empty());
    assert_eq!(
        t.resolve_names(vec!["10".into()])[0]["name"],
        "Escaped \"Name\" \\ Path"
    );
    let revision = t.name_revision;
    t.observe_names(&[
        json!({"game_id":"10","name":null}),
        json!({"game_id":"bad","name":"no"}),
        json!({"game_id":"","name":"no"}),
        json!({"game_id":"10","name":"  "}),
    ]);
    assert_eq!(t.name_revision, revision);
    t.observe_names(&[json!({"game_id":"10","name":"Repeated"})]);
    let revision = t.name_revision;
    t.observe_names(&[json!({"game_id":"10","name":"Repeated"})]);
    assert_eq!(t.name_revision, revision);
}

#[test]
fn delayed_drm_fd_opening_is_captured_during_initial_scans() {
    let r = Root::new();
    r.process(610, 10, b"SteamAppId=100\0");
    let mut t = r.tracker();
    for _ in 0..5 {
        let groups = t.scan();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0]["gpu_complete"], true);
        assert_eq!(groups[0]["processes"][0]["gpu_ns"], 0);
    }
    r.fd(
        610,
        4,
        "/dev/dri/renderD128",
        "drm-client-id: 11\ndrm-pdev: 0000:03:00.0\ndrm-driver: amdgpu\ndrm-engine-gfx: 150 ns\n",
    );
    let groups = t.scan();
    assert_eq!(groups[0]["gpu_complete"], true);
    assert_eq!(groups[0]["processes"][0]["gpu_ns"], 150);
}

#[test]
fn drm_fd_cache_fast_path_invalidation_and_periodic_rescan() {
    let r = Root::new();
    r.process(620, 10, b"SteamAppId=200\0");
    r.fd(
        620,
        4,
        "/dev/dri/renderD128",
        "drm-client-id: 1\ndrm-pdev: 0000:03:00.0\ndrm-driver: amdgpu\ndrm-engine-gfx: 100 ns\n",
    );
    let mut t = r.tracker();
    // Scan 1: full scan caches fd 4.
    let groups = t.scan();
    assert_eq!(groups[0]["processes"][0]["gpu_ns"], 100);
    // Update fd 4 counter and add a new fd 5; scan 2 takes fast path and only reads cached fd 4.
    r.fd(
        620,
        4,
        "/dev/dri/renderD128",
        "drm-client-id: 1\ndrm-pdev: 0000:03:00.0\ndrm-driver: amdgpu\ndrm-engine-gfx: 200 ns\n",
    );
    r.fd(
        620,
        5,
        "/dev/dri/renderD128",
        "drm-client-id: 2\ndrm-pdev: 0000:03:00.0\ndrm-driver: amdgpu\ndrm-engine-gfx: 50 ns\n",
    );
    let groups = t.scan();
    assert_eq!(groups[0]["gpu_complete"], true);
    assert_eq!(groups[0]["processes"][0]["gpu_ns"], 200);
    // Closing cached fd 4 invalidates cache and immediately rescans fd directory (finds fd 5).
    fs::remove_file(r.0.join("proc/620/fd/4")).unwrap();
    fs::remove_file(r.0.join("proc/620/fdinfo/4")).unwrap();
    let groups = t.scan();
    assert_eq!(groups[0]["gpu_complete"], true);
    assert_eq!(groups[0]["processes"][0]["gpu_ns"], 50);
    // Retargeting cached fd 5 to a non-DRI target invalidates cache and rescans (finds fd 6).
    r.fd(620, 5, "/fixture/not-dri", "ignored");
    r.fd(
        620,
        6,
        "/dev/dri/renderD128",
        "drm-client-id: 3\ndrm-pdev: 0000:03:00.0\ndrm-driver: amdgpu\ndrm-engine-gfx: 75 ns\n",
    );
    let groups = t.scan();
    assert_eq!(groups[0]["gpu_complete"], true);
    assert_eq!(groups[0]["processes"][0]["gpu_ns"], 75);
    // Add fd 7 while fd 6 stays valid: scans 5..13 stay on fast path, scan 14 triggers 10-tick full rescan.
    r.fd(
        620,
        7,
        "/dev/dri/renderD128",
        "drm-client-id: 4\ndrm-pdev: 0000:03:00.0\ndrm-driver: amdgpu\ndrm-engine-gfx: 25 ns\n",
    );
    for _ in 0..9 {
        let groups = t.scan();
        assert_eq!(groups[0]["processes"][0]["gpu_ns"], 75);
    }
    let groups = t.scan();
    assert_eq!(groups[0]["gpu_complete"], true);
    assert_eq!(groups[0]["processes"][0]["gpu_ns"], 100);
}

#[test]
fn drm_fd_cache_prevents_start_ticks_reuse_evicts_exited_and_supports_reset() {
    let r = Root::new();
    r.process(630, 100, b"SteamAppId=300\0");
    r.fd(
        630,
        4,
        "/dev/dri/renderD128",
        "drm-client-id: 1\ndrm-pdev: 0000:03:00.0\ndrm-driver: amdgpu\ndrm-engine-gfx: 100 ns\n",
    );
    let mut t = r.tracker();
    assert_eq!(t.scan()[0]["processes"][0]["gpu_ns"], 100);
    // Same PID with new start_ticks must not reuse old fd cache even if fd 4 still exists.
    r.process(630, 200, b"SteamAppId=300\0");
    r.fd(
        630,
        5,
        "/dev/dri/renderD128",
        "drm-client-id: 2\ndrm-pdev: 0000:03:00.0\ndrm-driver: amdgpu\ndrm-engine-gfx: 300 ns\n",
    );
    let groups = t.scan();
    assert_eq!(groups[0]["processes"][0]["start_ticks"], 200);
    assert_eq!(groups[0]["processes"][0]["gpu_ns"], 400);
    // Process exit evicts cached state.
    fs::remove_dir_all(r.0.join("proc/630")).unwrap();
    assert!(t.scan().is_empty());
    // Re-create process and verify reset_cache forces immediate full rescan.
    r.process(630, 200, b"SteamAppId=300\0");
    r.fd(
        630,
        4,
        "/dev/dri/renderD128",
        "drm-client-id: 1\ndrm-pdev: 0000:03:00.0\ndrm-driver: amdgpu\ndrm-engine-gfx: 10 ns\n",
    );
    assert_eq!(t.scan()[0]["processes"][0]["gpu_ns"], 10);
    r.fd(
        630,
        5,
        "/dev/dri/renderD128",
        "drm-client-id: 2\ndrm-pdev: 0000:03:00.0\ndrm-driver: amdgpu\ndrm-engine-gfx: 20 ns\n",
    );
    t.reset_cache();
    assert_eq!(t.scan()[0]["processes"][0]["gpu_ns"], 30);
}

#[test]
fn intel_i915_and_xe_fdinfo_attribution_in_tracker_scan() {
    let r = Root::new();
    r.process(640, 1, b"SteamAppId=400\0");
    r.fd(
        640,
        4,
        "/dev/dri/renderD128",
        "drm-client-id: 7\ndrm-pdev: 0000:00:02.0\ndrm-driver: i915\ndrm-engine-render: 120 ns\ndrm-engine-compute: 180 ns\n",
    );
    r.process(641, 2, b"SteamAppId=401\0");
    r.fd(
        641,
        4,
        "/dev/dri/renderD128",
        "drm-client-id: 8\ndrm-pdev: 0000:00:02.0\ndrm-driver: xe\ndrm-engine-render: 240 ns\ndrm-cycles-rcs: 99999\n",
    );
    r.process(642, 3, b"SteamAppId=402\0");
    r.fd(
        642,
        4,
        "/dev/dri/renderD128",
        "drm-client-id: 9\ndrm-pdev: 0000:00:02.0\ndrm-driver: xe\ndrm-cycles-rcs: 99999\ndrm-cycles-ccs: 12345\n",
    );
    let mut t = r.tracker();
    let groups = t.scan();
    let by_id = |id: &str| groups.iter().find(|g| g["game_id"] == id).unwrap();
    let g400 = by_id("400");
    assert_eq!(g400["gpu_complete"], true);
    assert_eq!(g400["processes"][0]["gpu_ns"], 180);
    assert_eq!(g400["gpu_clients"]["0000:00:02.0/7"]["gfx"], 120);
    assert_eq!(g400["gpu_clients"]["0000:00:02.0/7"]["compute"], 180);

    let g401 = by_id("401");
    assert_eq!(g401["gpu_complete"], true);
    assert_eq!(g401["processes"][0]["gpu_ns"], 240);
    assert_eq!(g401["gpu_clients"]["0000:00:02.0/8"]["gfx"], 240);

    let g402 = by_id("402");
    assert_eq!(g402["gpu_complete"], false);
    assert!(g402["processes"][0]["gpu_ns"].is_null());
}

#[test]
fn dual_speed_proc_tracks_active_pids_at_1hz_and_discovers_new_pids_every_5_scans() {
    let r = Root::new();
    r.process(601, 10, b"SteamAppId=10\0");
    let mut t = r.tracker();
    t.dual_speed_proc = true;
    assert_eq!(t.scan().len(), 1);
    r.process(602, 20, b"SteamAppId=20\0");
    assert_eq!(t.scan().len(), 1);
    assert_eq!(t.scan().len(), 1);
    assert_eq!(t.scan().len(), 1);
    assert_eq!(t.scan().len(), 2);
}

#[test]
fn kthreads_skip_environ_and_steady_daemons_stop_rereading_until_comm_or_env_span_changes() {
    let r = Root::new();
    let put_stat52 = |pid: i64, comm: &str, flags: u64, start: i64, env_start: u64, env_end: u64| {
        let mut fields = vec!["0".to_string(); 50];
        fields[0] = "S".into();
        fields[6] = flags.to_string();
        fields[11] = "10".into();
        fields[12] = "2".into();
        fields[19] = start.to_string();
        fields[47] = env_start.to_string();
        fields[48] = env_end.to_string();
        r.put(
            &format!("proc/{pid}/stat"),
            format!("{pid} ({comm}) {}", fields.join(" ")),
        );
        fs::create_dir_all(r.0.join(format!("proc/{pid}/fd"))).unwrap();
    };

    // 1. Kernel thread (PF_KTHREAD = 0x0020_0000): never opens environ even on scan #1 or #5
    put_stat52(701, "kworker/u16:0", 0x0020_0000, 10, 0, 0);
    r.put("proc/701/environ", b"SteamAppId=999\0");

    // 2. Steady-state user daemon with 52-col stat (comm + env_start..env_end)
    put_stat52(702, "same-15char-nam", 0, 20, 140_730_000_000, 140_730_000_400);
    r.put("proc/702/environ", b"PATH=/usr/bin\0");

    // 3. Steady-state user shell with 22-col stat (comm change on later execve)
    r.process(703, 30, b"USER=deck\0");

    let mut t = r.tracker();
    t.dual_speed_proc = true;

    // Scans 1..=5: scan #1 discovers 702 & 703, scan #5 runs their single post-spawn grace recheck
    for _ in 1..=5 {
        assert!(t.scan().is_empty());
    }

    // Mutate environ files on disk WITHOUT changing comm or env_span:
    // steady-state slow scans (#10, #15) MUST NOT re-read environ!
    r.put("proc/702/environ", b"SteamAppId=501\0");
    r.put("proc/703/environ", b"SteamAppId=502\0");
    for _ in 6..=15 {
        assert!(t.scan().is_empty());
    }

    // Same-comm execve on pid 702 changes only env_start..env_end (cols 50..51):
    // next slow scan (#20) immediately invalidates cache and discovers 501!
    put_stat52(702, "same-15char-nam", 0, 20, 140_739_990_000, 140_739_990_418);
    for _ in 16..=19 {
        assert!(t.scan().is_empty());
    }
    let g20 = t.scan();
    assert_eq!(g20.len(), 1);
    assert_eq!(g20[0]["game_id"], "501");

    // Cross-binary execve on pid 703 changes comm ("owned (game) process" -> "reaper"):
    // next slow scan (#25) immediately invalidates cache and discovers 502!
    let mut fields22 = vec!["0".to_string(); 20];
    fields22[11] = "10".into();
    fields22[12] = "2".into();
    fields22[19] = "30".into();
    r.put("proc/703/stat", format!("703 (reaper) {}", fields22.join(" ")));
    for _ in 21..=24 {
        assert_eq!(t.scan().len(), 1);
    }
    let g25 = t.scan();
    assert_eq!(g25.len(), 2);
    assert!(g25.iter().any(|g| g["game_id"] == "501"));
    assert!(g25.iter().any(|g| g["game_id"] == "502"));
}
