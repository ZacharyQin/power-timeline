import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadRun, runArtifacts, sourceFingerprint } from "../../scripts/run-contract.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");

export function expectedReplayBundleNames(root = ROOT) {
  const devicesDir = path.join(root, "tests", "fixtures", "devices");
  if (!existsSync(devicesDir) || lstatSync(devicesDir).isSymbolicLink()) {
    throw new Error(`Missing or linked device fixtures directory: ${devicesDir}`);
  }
  const names = [];
  for (const entry of readdirSync(devicesDir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      throw new Error(`Device fixture must not be a symlink: ${path.join(devicesDir, entry.name)}`);
    }
    if (entry.isFile() && entry.name.endsWith(".json")) {
      names.push(`${entry.name.slice(0, -".json".length)}.replayed.json`);
    }
  }
  names.sort();
  if (names.length === 0) {
    throw new Error(`No device fixtures discovered under ${devicesDir}`);
  }
  return names;
}

export function assertCompleteReplayDir(dir, expectedNames) {
  if (!existsSync(dir) || lstatSync(dir).isSymbolicLink()) {
    throw new Error(`Missing or linked replayed-devices directory: ${dir}`);
  }
  const present = new Set();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.name.endsWith(".replayed.json")) continue;
    if (entry.isSymbolicLink() || !entry.isFile()) {
      throw new Error(`Invalid replayed device snapshot entry: ${path.join(dir, entry.name)}`);
    }
    present.add(entry.name);
  }
  const expectedSet = new Set(expectedNames);
  const missing = expectedNames.filter((name) => !present.has(name));
  const unexpected = [...present].filter((name) => !expectedSet.has(name)).sort();
  if (missing.length > 0 || unexpected.length > 0) {
    throw new Error(
      `Incomplete or unexpected replayed-devices in ${dir}: missing=${JSON.stringify(missing)}, unexpected=${JSON.stringify(unexpected)}`,
    );
  }
}

function isCompleteReplayDir(dir, expectedNames) {
  try {
    assertCompleteReplayDir(dir, expectedNames);
    return true;
  } catch {
    return false;
  }
}

function readSnapshotsFromDir(dir, expectedNames) {
  assertCompleteReplayDir(dir, expectedNames);
  return expectedNames.map((file) => JSON.parse(readFileSync(path.join(dir, file), "utf8")));
}

export function resolveReplayedDevicesDir(options = {}) {
  const root = path.resolve(options.root ?? ROOT);
  const env = options.env ?? process.env;
  const tmpRoot = path.resolve(options.tmpRoot ?? os.tmpdir());
  const expectedNames = expectedReplayBundleNames(root);
  const runId = env.POWER_TEST_RUN_ID;

  if (runId) {
    const record = loadRun(root, runId);
    if (!env.POWER_TEST_RUN_OWNER || record.owner !== env.POWER_TEST_RUN_OWNER) {
      throw new Error(`Run ownership mismatch for bound replayed-devices (${runId})`);
    }
    const reportsDir = path.join(root, "test-results");
    if (!existsSync(reportsDir) || lstatSync(reportsDir).isSymbolicLink()) {
      throw new Error(`Missing or linked test-results directory: ${reportsDir}`);
    }
    const realReportsDir = realpathSync(reportsDir);
    const nativeSuites = runArtifacts(root, record).filter(
      (artifact) => artifact.role === "native" && path.basename(artifact.directory).startsWith(`native-${runId}-`),
    );
    if (nativeSuites.length !== 1) {
      throw new Error(
        `Expected exactly 1 bound native-${runId}-* artifact directory, found ${nativeSuites.length}`,
      );
    }
    const candidateNativeDir = nativeSuites[0].directory;
    if (!existsSync(candidateNativeDir) || lstatSync(candidateNativeDir).isSymbolicLink()) {
      throw new Error(`Invalid or linked bound native artifact directory: ${candidateNativeDir}`);
    }
    const realNativeDir = realpathSync(candidateNativeDir);
    if (
      path.dirname(realNativeDir) !== realReportsDir ||
      !path.basename(realNativeDir).startsWith(`native-${runId}-`)
    ) {
      throw new Error(`Bound native directory escaped worktree test-results: ${realNativeDir}`);
    }
    const boundDir = path.join(realNativeDir, "replayed-devices");
    assertCompleteReplayDir(boundDir, expectedNames);
    const realBoundDir = realpathSync(boundDir);
    if (path.dirname(realBoundDir) !== realNativeDir) {
      throw new Error(`Bound replayed-devices escaped native artifact directory: ${realBoundDir}`);
    }
    return realBoundDir;
  }

  // Unbound developer invocation (`node --test` without POWER_TEST_RUN_ID):
  // key strictly by full sourceFingerprint(root) and generate ONLY via scripts/test-native.py (bwrap).
  const fp = sourceFingerprint(root);
  const cacheDir = path.join(tmpRoot, `pt-replayed-devices-${fp}`);
  if (isCompleteReplayDir(cacheDir, expectedNames)) {
    return cacheDir;
  }

  rmSync(cacheDir, { recursive: true, force: true });
  const reportsRoot = path.join(root, "test-results");
  const hadReportsRoot = existsSync(reportsRoot);
  const python =
    env.TEST_PYTHON ??
    (existsSync(path.join(root, ".venv-test", "bin", "python"))
      ? path.join(root, ".venv-test", "bin", "python")
      : "python3");
  const childEnv = { ...env };
  delete childEnv.POWER_TEST_RUN_ID;
  delete childEnv.POWER_TEST_RUN_OWNER;

  const stdout =
    typeof options.runNative === "function"
      ? options.runNative({ root, python, env: childEnv })
      : execFileSync(python, ["-B", path.join(root, "scripts", "test-native.py")], {
          cwd: root,
          env: childEnv,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          maxBuffer: 32 * 1024 * 1024,
        });

  const jsonLine = String(stdout)
    .trim()
    .split("\n")
    .reverse()
    .find((line) => line.trim().startsWith("{"));
  if (!jsonLine) {
    throw new Error("scripts/test-native.py did not emit native artifact metadata JSON");
  }
  const meta = JSON.parse(jsonLine);
  const nativeReportDir = meta.artifacts ? path.resolve(meta.artifacts) : "";
  if (!nativeReportDir || !existsSync(nativeReportDir)) {
    throw new Error(`scripts/test-native.py returned invalid artifacts path: ${meta.artifacts}`);
  }

  const exportedDir = path.join(nativeReportDir, "replayed-devices");
  const stagingDir = path.join(tmpRoot, `pt-replayed-devices-${fp}.tmp-${process.pid}-${Date.now()}`);
  try {
    assertCompleteReplayDir(exportedDir, expectedNames);
    mkdirSync(stagingDir, { recursive: true });
    for (const name of expectedNames) {
      copyFileSync(path.join(exportedDir, name), path.join(stagingDir, name));
    }
    if (!existsSync(cacheDir)) {
      renameSync(stagingDir, cacheDir);
    }
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
    if (nativeReportDir.startsWith(reportsRoot + path.sep)) {
      rmSync(nativeReportDir, { recursive: true, force: true });
      if (!hadReportsRoot && existsSync(reportsRoot) && readdirSync(reportsRoot).length === 0) {
        rmSync(reportsRoot, { recursive: true, force: true });
      }
    }
  }

  assertCompleteReplayDir(cacheDir, expectedNames);
  return cacheDir;
}

export function loadReplayedDevices(options = {}) {
  const root = path.resolve(options.root ?? ROOT);
  const expectedNames = expectedReplayBundleNames(root);
  const dir = resolveReplayedDevicesDir(options);
  return readSnapshotsFromDir(dir, expectedNames);
}

export function auditGamepadCcBitBinding({ requiresAuxCc, activatedLabels }) {
  const labels = Array.isArray(activatedLabels) ? activatedLabels.filter((x) => typeof x === "string" && x.length > 0) : [];
  if (requiresAuxCc) {
    return {
      valid: labels.length === 1 && labels[0] === "CC",
      requiresAuxCc: true,
      activatedLabels: labels,
      unexpectedLabels: labels.filter((l) => l !== "CC"),
    };
  }
  return {
    valid: labels.length === 0,
    requiresAuxCc: false,
    activatedLabels: labels,
    unexpectedLabels: labels,
  };
}
