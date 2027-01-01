import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { reportDirectory } from "./fixture-process.mjs";
import { sourceFingerprint } from "./run-contract.mjs";

const root = resolve(import.meta.dirname, "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const errors = [];
const fail = (msg) => errors.push(msg);

// 1. Canonical version & SemVer check
const pkg = JSON.parse(read("package.json"));
const version = pkg.version;
if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  fail(`package.json has invalid SemVer version: ${JSON.stringify(version)}`);
}
const repoUrl = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
if (repoUrl !== "https://github.com/ZacharyQin/power-timeline") {
  fail(`package.json must declare repository "https://github.com/ZacharyQin/power-timeline" for DeckyHub verification (got ${JSON.stringify(pkg.repository)})`);
}

// 2. Version parity across repository files
const versionChecks = [
  { file: "backend-rs/Cargo.toml", pattern: /^version\s*=\s*"([^"]+)"/m, label: "Cargo.toml [package].version" },
  { file: "backend-rs/Cargo.lock", pattern: /name = "power-timeline-core"\nversion = "([^"]+)"/m, label: "Cargo.lock power-timeline-core" },
  { file: "main.py", pattern: /identity\.get\("version"\)\s*!=\s*"([^"]+)"/, label: "main.py backend version guard" },
  { file: "backend-rs/src/failure_native_tests.rs", pattern: /power-timeline-core ([0-9]+\.[0-9]+\.[0-9]+[^\s")]*)/, label: "failure_native_tests.rs --version assertion" },
  { file: "tests/fixtures/native_runtime.py", pattern: /'version':\s*'([^']+)'/, label: "native_runtime.py fixture identity" },
];
for (const { file, pattern, label } of versionChecks) {
  const m = read(file).match(pattern);
  if (!m) fail(`Missing version pattern in ${file} (${label})`);
  else if (m[1] !== version) fail(`Version mismatch in ${file} (${label}): found ${m[1]}, expected ${version}`);
}
const hostTest = read("tests/test_native_host.py");
const hostVersions = [...hostTest.matchAll(/'version':\s*'([^']+)'/g)].map((m) => m[1]);
if (!hostVersions.length) fail("Missing version assertions in tests/test_native_host.py");
for (const found of hostVersions) {
  if (found !== version) fail(`Version mismatch in tests/test_native_host.py: found ${found}, expected ${version}`);
}
if (existsSync(join(root, "bin/backend.json"))) {
  const backendMeta = JSON.parse(read("bin/backend.json"));
  if (backendMeta.version !== version) {
    fail(`Version mismatch in bin/backend.json: found ${backendMeta.version}, expected ${version}`);
  }
}

// 3. i18n parity across all 6 locales (keys + placeholders + non-empty)
const locales = ["en", "zh-cn", "zh-tw", "pt", "es", "ja", "ko"];
const parseLocale = (name) => {
  const text = read(`src/locales/${name}.ts`);
  const map = new Map();
  for (const m of text.matchAll(/^\s*"([^"]+)":\s*"((?:\\.|[^"])*)"\s*,?\s*$/gm)) {
    if (map.has(m[1])) fail(`Duplicate locale key in ${name}.ts: ${m[1]}`);
    map.set(m[1], m[2]);
  }
  return map;
};
const localeMaps = Object.fromEntries(locales.map((l) => [l, parseLocale(l)]));
const enMap = localeMaps.en;
if (enMap.size === 0) fail("Failed to parse any keys from src/locales/en.ts");
const placeholdersOf = (str) => [...new Set([...str.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]))].sort().join(",");

for (const loc of locales) {
  const map = localeMaps[loc];
  for (const [key, enVal] of enMap) {
    if (!map.has(key)) {
      fail(`Missing locale key in ${loc}.ts: ${key}`);
      continue;
    }
    const val = map.get(key);
    if (!val.trim()) fail(`Empty locale value in ${loc}.ts: ${key}`);
    const enPh = placeholdersOf(enVal);
    const locPh = placeholdersOf(val);
    if (enPh !== locPh) fail(`Placeholder mismatch in ${loc}.ts for ${key}: expected {${enPh}}, got {${locPh}}`);
  }
  for (const key of map.keys()) {
    if (!enMap.has(key)) fail(`Extra locale key in ${loc}.ts: ${key}`);
  }
}

// 4. Scan src/*.ts(x) for hardcoded CJK and t(...).slice(...)
const cjkAllowFiles = new Set(["LocaleFlags.tsx", "i18n.ts"]);
for (const file of readdirSync(join(root, "src")).filter((f) => /\.(ts|tsx)$/.test(f)).sort()) {
  const text = read(`src/${file}`);
  const lines = text.split("\n");
  lines.forEach((line, idx) => {
    const code = line.replace(/\/\/.*$/, "").replace(/\/\*[\s\S]*?\*\//g, "");
    if (!cjkAllowFiles.has(file) && /[\u4e00-\u9fff]/.test(code)) {
      fail(`Hardcoded CJK in src/${file}:${idx + 1}: ${line.trim().slice(0, 100)}`);
    }
    if (/\bt\([^)]*\)\.slice\(/.test(code)) {
      fail(`Do not truncate localized text with .slice() in src/${file}:${idx + 1}: ${line.trim().slice(0, 100)}`);
    }
  });
}

// 5. CHANGELOG release section & hygiene check
const changelog = read("CHANGELOG.md");
const clLines = changelog.split("\n");
const staleUnreleased = clLines.filter((l) => /^## \d+\.\d+\.\d+.*Unreleased/i.test(l));
if (staleUnreleased.length > 0) {
  fail(`Stale versioned Unreleased section(s) in CHANGELOG.md: ${staleUnreleased.join("; ")}`);
}
const prefix = `## ${version}`;
const start = clLines.findIndex((l) => l === prefix || l.startsWith(`${prefix} `));
if (start === -1) {
  fail(`CHANGELOG.md has no section matching "${prefix}" (required by .github/workflows/release.yml)`);
} else {
  const end = clLines.findIndex((l, i) => i > start && l.startsWith("## "));
  const section = clLines.slice(start, end === -1 ? clLines.length : end).join("\n");
  if (!/^### English$/m.test(section)) fail(`CHANGELOG.md section ${prefix} is missing "### English"`);
  if (!/^### 中文$/m.test(section)) fail(`CHANGELOG.md section ${prefix} is missing "### 中文"`);
}

// 6. Pre-release isolation guard in .github/workflows/release.yml (when in repo checkout)
if (existsSync(join(root, ".github/workflows/release.yml"))) {
  const releaseWf = read(".github/workflows/release.yml");
  if (!releaseWf.includes("Resolve Release Channel")) {
    fail(".github/workflows/release.yml is missing \"Resolve Release Channel\" pre-release detector");
  }
  if (!releaseWf.includes("--prerelease --latest=false")) {
    fail(".github/workflows/release.yml must pass \"--prerelease --latest=false\" for pre-release tags");
  }
  const channelGuards = releaseWf.split("if: steps.meta.outputs.prerelease != 'true'").length - 1;
  if (channelGuards < 3) {
    fail(`.github/workflows/release.yml must guard manifest signing, CDN mirrors, and jsDelivr purge from pre-releases (found ${channelGuards}/3 guards)`);
  }
}

// 7. Fan UI attribution, toast granularity & cross-surface alignment gate
{
  const fanControlSrc = read("src/FanControl.tsx");
  const qamSheetSrc = read("src/QamDetailSheet.tsx");
  const tempPageSrc = read("src/TemperaturePage.tsx");
  const qamSummarySrc = read("src/QamSummary.tsx");
  for (const [label, src] of [
    ["src/FanControl.tsx", fanControlSrc],
    ["src/QamDetailSheet.tsx", qamSheetSrc],
    ["src/TemperaturePage.tsx", tempPageSrc],
  ]) {
    if (!src.includes("deriveFanUiModel")) {
      fail(`${label} must derive fan state via deriveFanUiModel (single-source UI alignment gate)`);
    }
  }
  if (!fanControlSrc.includes("evaluateFanToastDecision") || !fanControlSrc.includes("disabled={ui.tabsDisabled}") || !fanControlSrc.includes("pt-fan-notice")) {
    fail("src/FanControl.tsx must use evaluateFanToastDecision, disabled={ui.tabsDisabled}, and inline .pt-fan-notice");
  }
  if (qamSheetSrc.includes('fanStatus.available ? t("qam.fanOk")')) {
    fail("src/QamDetailSheet.tsx must not display qam.fanOk unconditionally when available");
  }
  if (!qamSummarySrc.includes(".pt-seg:disabled") || !tempPageSrc.includes("button.pt-seg.DialogButton:disabled")) {
    fail("Both QamSummary.tsx and TemperaturePage.tsx must define explicit :disabled styles for .pt-seg buttons");
  }
  if ((localeMaps["zh-cn"]?.get("fan.externalControl") ?? "").includes("外部控制器")) {
    fail("zh-cn fan.externalControl must not use gamepad-ambiguous '外部控制器'");
  }
}

// 8. Zero unreferenced i18n keys across src/ (prevents dead locale bloat in dist/index.js)
{
  const nonLocaleSources = readdirSync(join(root, "src"))
    .filter((f) => /\.(ts|tsx)$/.test(f))
    .sort()
    .map((f) => read(`src/${f}`))
    .join("\n");
  const dynamicAllowedKeys = new Set([
    ...["project", "bundled", "icons", "host", "artwork"].map((g) => `licenses.${g}`),
    ...["history", "health", "icons", "backups", "settings", "all"].map((c) => `storage.${c}`),
    ...["history", "health", "icons", "backups", "settings", "all"].map((c) => `storage.confirm.${c}`),
    ...[...enMap.keys()].filter((k) => k.startsWith("gamepad.transport.")),
  ]);
  const unusedKeys = [];
  for (const key of enMap.keys()) {
    if (dynamicAllowedKeys.has(key)) continue;
    if (
      !nonLocaleSources.includes(`"${key}"`) &&
      !nonLocaleSources.includes(`'${key}'`) &&
      !nonLocaleSources.includes(`\`${key}\``)
    ) {
      unusedKeys.push(key);
    }
  }
  if (unusedKeys.length > 0) {
    fail(
      `Found ${unusedKeys.length} unreferenced locale key(s) in src/locales/en.ts (e.g. ${unusedKeys.slice(0, 8).join(", ")})`,
    );
  }
}

// 9. Bidirectional Python <-> backend.ts RPC parity & zero dead backend.ts callables
{
  const mainPy = read("main.py");
  const pyRpcs = [...mainPy.matchAll(/^ {4}async def ([a-zA-Z0-9_]+)\(/gm)]
    .map((m) => m[1])
    .filter((name) => !name.startsWith("_"))
    .sort();
  const backendTs = read("src/backend.ts");
  const tsCallables = [...backendTs.matchAll(/export const (\w+)\s*=\s*callable(?:<[\s\S]*?>)?\(\s*"(\w+)"\s*\)/g)].map(
    (m) => ({ exportName: m[1], rpcName: m[2] }),
  );
  const tsRpcSet = new Set(tsCallables.map((c) => c.rpcName));
  const pyRpcSet = new Set(pyRpcs);
  for (const pyName of pyRpcs) {
    if (!tsRpcSet.has(pyName)) {
      fail(`Unreferenced Python RPC in main.py (missing from src/backend.ts): ${pyName}`);
    }
  }
  for (const { rpcName } of tsCallables) {
    if (!pyRpcSet.has(rpcName)) {
      fail(`Frontend callable in src/backend.ts has no matching async def in main.py: ${rpcName}`);
    }
  }
  const nonBackendSrc = readdirSync(join(root, "src"))
    .filter((f) => /\.(ts|tsx)$/.test(f) && f !== "backend.ts")
    .sort()
    .map((f) => read(`src/${f}`))
    .join("\n");
  for (const { exportName, rpcName } of tsCallables) {
    const refRe = new RegExp(`\\b${exportName}\\b`);
    if (!refRe.test(nonBackendSrc)) {
      fail(`Dead callable wrapper exported by src/backend.ts with zero callers in src/: ${exportName} ("${rpcName}")`);
    }
  }

  // Layer 3 <-> Layer 4: main.py (_call / _request) <-> backend-rs/{server.rs,engine.rs} IPC dispatch parity
  const pyDaemonCalls = new Set(
    [...mainPy.matchAll(/self\._(?:call|request)\(\s*"([a-z0-9_]+)"/g)].map((m) => m[1]),
  );
  const rustDispatchSrc = `${read("backend-rs/src/server.rs")}\n${read("backend-rs/src/engine.rs")}`;
  const rustDispatched = new Set(
    [...rustDispatchSrc.matchAll(/method\s*==\s*"([a-z0-9_]+)"|"([a-z0-9_]+)"\s*=>/g)]
      .map((m) => m[1] || m[2])
      .filter((name) => Boolean(name) && !name.startsWith("fixture_")),
  );
  for (const pyCmd of [...pyDaemonCalls].sort()) {
    if (!rustDispatched.has(pyCmd)) {
      fail(`Python host dispatches "${pyCmd}" in main.py, but backend-rs/src/{server.rs,engine.rs} has no matching handler`);
    }
  }
  for (const rsCmd of [...rustDispatched].sort()) {
    if (!pyDaemonCalls.has(rsCmd)) {
      fail(`Dead Rust IPC handler "${rsCmd}" in backend-rs/src/{server.rs,engine.rs} is never called by main.py`);
    }
  }
}

// 10. Mandatory static UI invariants & formal model checkers (enforced in both repo checkouts and source archives)
{
  const pythonBin = process.env.TEST_PYTHON || (existsSync(join(root, ".venv-test/bin/python")) ? join(root, ".venv-test/bin/python") : "python3");
  const gates = [
    {
      label: "check-ui-invariants.mjs",
      script: ".agents/skills/verify-power-timeline/scripts/check-ui-invariants.mjs",
      cmd: process.execPath,
      extraArgs: [],
    },
    {
      label: "check_effect_session.py (P1..P4)",
      script: ".agents/skills/verify-formal-effect-session/scripts/check_effect_session.py",
      cmd: pythonBin,
      extraArgs: ["--prove-ability-to-fail"],
    },
    {
      label: "check_view_state.py (V1..V2)",
      script: ".agents/skills/verify-formal-effect-session/scripts/check_view_state.py",
      cmd: pythonBin,
      extraArgs: ["--prove-ability-to-fail"],
    },
    {
      label: "check_third_party_hardware.py (P1..P13)",
      script: ".agents/skills/verify-formal-third-party-hardware/scripts/check_third_party_hardware.py",
      cmd: pythonBin,
      extraArgs: ["--prove-ability-to-fail"],
    },
  ];
  for (const g of gates) {
    const scriptPath = join(root, g.script);
    if (!existsSync(scriptPath)) {
      fail(`Missing required formal/UI gate script: ${g.script}`);
      continue;
    }
    const res = spawnSync(g.cmd, [scriptPath, ...g.extraArgs], { cwd: root, encoding: "utf8" });
    if (res.status !== 0) {
      fail(`Formal/UI gate ${g.label} failed (exit ${res.status}): ${(res.stderr || res.stdout || "").trim().slice(0, 400)}`);
    }
  }
}

if (errors.length > 0) {
  console.error(`check-release FAILED (${errors.length} issue${errors.length === 1 ? "" : "s"}):`);
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}
const stampPath = resolve(reportDirectory(root), ".formal-verified.stamp");
if (existsSync(stampPath) && lstatSync(stampPath).isSymbolicLink()) {
  throw new Error("Formal verification stamp must not be a symlink");
}
writeFileSync(
  stampPath,
  JSON.stringify({ source_fingerprint: sourceFingerprint(root) }, null, 2) + "\n",
);
console.log(`check-release PASSED: version=${version}, locales=${locales.length}x${enMap.size} keys, i18n/version/CHANGELOG verified.`);
