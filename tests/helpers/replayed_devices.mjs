import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { sourceFingerprint } from "../../scripts/run-contract.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");

function readSnapshotsFromDir(dir) {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".replayed.json"))
    .sort();
  return files.map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")));
}

export function resolveReplayedDevicesDir() {
  const reportsRoot = path.join(ROOT, "test-results");
  const runId = process.env.POWER_TEST_RUN_ID;
  if (runId && existsSync(reportsRoot)) {
    const match = readdirSync(reportsRoot)
      .filter((name) => name.startsWith(`native-${runId}-`))
      .sort()
      .at(-1);
    if (match) {
      const candidate = path.join(reportsRoot, match, "replayed-devices");
      if (existsSync(candidate) && readdirSync(candidate).some((f) => f.endsWith(".replayed.json"))) {
        return candidate;
      }
    }
  }

  const fp = sourceFingerprint(ROOT).slice(0, 16);
  const cacheDir = path.join(os.tmpdir(), `pt-replayed-devices-${fp}`);
  if (existsSync(cacheDir) && readdirSync(cacheDir).some((f) => f.endsWith(".replayed.json"))) {
    return cacheDir;
  }

  mkdirSync(cacheDir, { recursive: true });
  const env = { ...process.env, PT_REPLAY_EXPORT_DIR: cacheDir };
  if (env.POWER_RUSTC) env.RUSTC = env.POWER_RUSTC;
  execFileSync(
    "cargo",
    [
      "test",
      "--lib",
      "--locked",
      "--features",
      "fixture",
      "--manifest-path",
      path.join(ROOT, "backend-rs", "Cargo.toml"),
      "device_replay_tests::exports_all_replayed_device_snapshots_for_cross_stack_verification",
      "--",
      "--exact",
    ],
    { cwd: ROOT, env, stdio: "pipe" },
  );
  return cacheDir;
}

export function loadReplayedDevices() {
  return readSnapshotsFromDir(resolveReplayedDevicesDir());
}
