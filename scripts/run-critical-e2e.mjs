import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import { createWriteStream, existsSync, readFileSync, readdirSync } from "node:fs";
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, parse, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { startCriticalE2EServer } from "./critical-e2e-server.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const clientRoot = resolve(repoRoot, "client");
const projectId = "demo-worshipsync-critical-e2e";
const authApiKey = "critical-e2e-local-api-key";
const requiredNodeMajor = 24;
const requiredJavaMajor = 21;
const requiredFirebaseCliVersion = "15.13.0";
const requiredCouchDbImage = "couchdb:3.5.3";
const originalEnv = { ...process.env };
const runId = process.env.CRITICAL_E2E_RUN_ID || `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
const artifactDir = resolve(repoRoot, "artifacts", "test-critical", runId);
const report = {
  runId,
  commit: "unknown",
  packageVersion: "unknown",
  status: "running",
  startedAt: new Date().toISOString(),
  runtime: { node: process.versions.node },
  timings: {},
  cleanup: { status: "pending", details: [] },
  workflowsExecuted: false,
  blockedWorkflows: ["Journey 1", "Journey 2", "Journey 3"],
  tests: [],
  counts: { passed: 0, failed: 0, skipped: 0, blocked: 3 },
};
let tempRoot;
let emulator;
let emulatorAuditPorts = [];
let emulatorOwnedJavaPids = [];
let appServer;
let testProcess;
let dockerCommand;
let dockerEnv;
let couchContainerName;
let couchDbPassword;
let interruptSignal;
let cleanupPromise;
let emulatorLogsFlushed = Promise.resolve();
const generatedSecrets = [];
let currentPrerequisite = "runtime dependencies";
let exitCode = 0;

const println = (line) => process.stdout.write(`${line}\n`);
const fail = (message) => { throw new Error(message); };
const defaultPlaywrightBrowsersPath = process.platform === "win32"
  ? resolve(originalEnv.LOCALAPPDATA || resolve(originalEnv.USERPROFILE || homedir(), "AppData", "Local"), "ms-playwright")
  : process.platform === "darwin"
    ? resolve(homedir(), "Library", "Caches", "ms-playwright")
    : resolve(originalEnv.XDG_CACHE_HOME || resolve(homedir(), ".cache"), "ms-playwright");
const asProcessEnv = (source, extra = {}) => {
  const allowed = [
    "PATH", "Path", "SystemRoot", "WINDIR", "TEMP", "TMP", "HOME",
    "USERPROFILE", "APPDATA", "LOCALAPPDATA", "JAVA_HOME",
    "PLAYWRIGHT_BROWSERS_PATH", "ComSpec", "ProgramFiles",
    "ProgramFiles(x86)", "ProgramW6432", "OS", "PATHEXT",
    "HOMEDRIVE", "HOMEPATH",
  ];
  const result = Object.fromEntries(allowed.filter((key) => source[key]).map((key) => [key, source[key]]));
  if (tempRoot) {
    const isolatedHome = resolve(tempRoot, "home");
    Object.assign(result, {
      HOME: isolatedHome,
      USERPROFILE: isolatedHome,
      APPDATA: resolve(isolatedHome, "AppData", "Roaming"),
      LOCALAPPDATA: resolve(isolatedHome, "AppData", "Local"),
      XDG_CONFIG_HOME: resolve(isolatedHome, ".config"),
      XDG_CACHE_HOME: resolve(isolatedHome, ".cache"),
      // The browser archive is a read-only prerequisite, unlike Firebase
      // credentials/config and user data which stay inside isolatedHome.
      PLAYWRIGHT_BROWSERS_PATH: source.PLAYWRIGHT_BROWSERS_PATH || defaultPlaywrightBrowsersPath,
    });
    if (process.platform === "win32") {
      const homeRoot = parse(isolatedHome).root;
      if (homeRoot) {
        result.HOMEDRIVE = homeRoot.replace(/[\\/]$/, "");
        result.HOMEPATH = isolatedHome.slice(homeRoot.length - 1);
      }
    }
  }
  Object.assign(result, { CI: "true", NO_COLOR: "1", FIREBASE_CLI_DISABLE_TELEMETRY: "1" }, extra);
  return result;
};
const portFreeOnLoopback = async () => new Promise((resolvePort, reject) => {
  const server = createNetServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    server.close((error) => error ? reject(error) : resolvePort(port));
  });
});
const waitForHttp = async (url, child, label, timeoutMs = 45_000) => {
  const started = performance.now();
  let lastError = "not responding";
  while (performance.now() - started < timeoutMs) {
    if (child.exitCode !== null) fail(`${label} exited before becoming ready (code ${child.exitCode}).`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
      await response.body?.cancel();
      if (response.status < 500) return response.status;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error?.name || "connection failed";
    }
    await new Promise((resolvePoll) => setTimeout(resolvePoll, 200));
  }
  fail(`${label} did not become ready on loopback (${lastError}).`);
};
const waitForCouchDb = async (url, username, password, timeoutMs = 45_000) => {
  const started = performance.now();
  const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
  let lastError = "not responding";
  while (performance.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${url}/`, {
        headers: { authorization, accept: "application/json" },
        signal: AbortSignal.timeout(1500),
      });
      if (response.ok) {
        const details = await response.json();
        if (details.couchdb === "Welcome" && String(details.version).startsWith("3.5.")) return;
        lastError = "unexpected version or server identity";
      } else {
        lastError = `HTTP ${response.status}`;
      }
    } catch (error) {
      lastError = error?.name || "connection failed";
    }
    await new Promise((resolvePoll) => setTimeout(resolvePoll, 200));
  }
  fail(`Disposable CouchDB did not become ready on loopback (${lastError}).`);
};
const isOwnedEmulatorJavaPid = (pid, ownedTempRoot) => {
  if (process.platform !== "win32" || !Number.isSafeInteger(pid) || pid <= 0) return false;
  const escapedRoot = ownedTempRoot.replace(/'/g, "''");
  const script = `$p = Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}" -ErrorAction SilentlyContinue; if ($p -and $p.Name -match '^java(\\.exe)?$' -and $p.CommandLine -and $p.CommandLine.IndexOf('${escapedRoot}', [System.StringComparison]::OrdinalIgnoreCase) -ge 0) { [Console]::Out.Write($p.ProcessId) }`;
  const inspect = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", timeout: 4000, windowsHide: true });
  return inspect.status === 0 && inspect.stdout.trim() === String(pid);
};
const findOwnedEmulatorJavaPids = (ports, ownedTempRoot) => {
  if (process.platform !== "win32" || !ports.length) return [];
  const netstat = spawnSync("netstat.exe", ["-ano", "-p", "tcp"], { encoding: "utf8", timeout: 4000, windowsHide: true });
  if (netstat.error || netstat.status !== 0) return [];
  const listeningPids = new Set();
  for (const line of String(netstat.stdout || "").split(/\r?\n/)) {
    const columns = line.trim().split(/\s+/);
    if (columns.length < 5 || columns.at(-2)?.toUpperCase() !== "LISTENING") continue;
    const localPort = Number(columns[1].match(/:(\d+)$/)?.[1]);
    if (ports.includes(localPort)) listeningPids.add(Number(columns.at(-1)));
  }
  const owned = [];
  for (const pid of listeningPids) {
    if (isOwnedEmulatorJavaPid(pid, ownedTempRoot)) owned.push(pid);
  }
  return owned;
};
const isWindowsPidAlive = (pid) => {
  const result = spawnSync("tasklist.exe", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8", timeout: 3000, windowsHide: true });
  return result.status === 0 && new RegExp(`^"${pid}"(?:,|$)`, "m").test(String(result.stdout || ""));
};
const redactDiagnostic = (input) => {
  let line = String(input);
  for (const secret of generatedSecrets.filter(Boolean).sort((left, right) => right.length - left.length)) {
    line = line.split(secret).join("[redacted]");
  }
  return line
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/((?:authorization|cookie|password|token|secret|api[_-]?key|private[_-]?key)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1[redacted]")
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, "[redacted-email]")
    .replace(/\beyJ[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9_-]{8,}(?:\.[a-zA-Z0-9_-]*)?\b/g, "[redacted-jwt]")
    .replace(/([?#])[^\s#]*/g, "$1[redacted]")
    .slice(0, 500);
};
const captureChild = (child, { label, lines = 200 } = {}) => {
  const output = [];
  let pending = "";
  const logPath = resolve(artifactDir, `${label}.log`);
  const logStream = createWriteStream(logPath, { flags: "a" });
  let resolveFlushed;
  const flushed = new Promise((resolveFlush) => { resolveFlushed = resolveFlush; });
  const record = (chunk) => {
    pending += chunk.toString("utf8");
    const split = pending.split(/\r?\n/);
    pending = split.pop() || "";
    for (const line of split) {
      const safeLine = redactDiagnostic(line);
      output.push(safeLine);
      if (output.length > lines) output.shift();
      logStream.write(`${safeLine}\n`);
      println(`[${label}] ${safeLine}`);
    }
  };
  child.stdout?.on("data", record);
  child.stderr?.on("data", record);
  child.once("close", () => {
    if (pending) logStream.write(`${redactDiagnostic(pending)}\n`);
    logStream.end(resolveFlushed);
  });
  return { getOutput: () => output.slice(), flushed };
};
const spawnCaptured = (command, args, options, label) => {
  const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
  const capture = captureChild(child, { label });
  return { child, ...capture };
};
const findFirebaseCli = () => {
  const rootRequire = createRequire(resolve(repoRoot, "package.json"));
  for (const candidate of ["firebase-tools/lib/bin/firebase.js", "firebase-tools/bin/firebase.js"]) {
    try {
      const entry = rootRequire.resolve(candidate);
      return { command: process.execPath, args: [entry], shell: false, packageRoot: resolve(dirname(entry), "../..") };
    } catch { /* try the installed CLI shim */ }
  }
  const configuredRoot = originalEnv.WORSHIPSYNC_FIREBASE_CLI_ROOT;
  if (configuredRoot) {
    const entry = resolve(configuredRoot, "lib/bin/firebase.js");
    if (existsSync(entry)) return { command: process.execPath, args: [entry], shell: false, packageRoot: configuredRoot };
  }
  const probeCommand = process.platform === "win32" ? "where.exe" : "which";
  const probe = spawnSync(probeCommand, ["firebase"], { encoding: "utf8", windowsHide: true, env: asProcessEnv(originalEnv) });
  const paths = probe.status === 0 ? probe.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : [];
  for (const cli of paths) {
    if (!/firebase(?:\.cmd|\.exe|\.ps1)?$/i.test(cli)) continue;
    const base = dirname(cli);
    const entries = [
      resolve(base, "node_modules/firebase-tools/lib/bin/firebase.js"),
      resolve(base, "../node_modules/firebase-tools/lib/bin/firebase.js"),
      resolve(base, "../lib/node_modules/firebase-tools/lib/bin/firebase.js"),
    ];
    const entry = entries.find(existsSync);
    if (entry) return { command: process.execPath, args: [entry], shell: false, packageRoot: resolve(dirname(entry), "../..") };
  }
  return undefined;
};
const probe = (command, args, extraEnv = {}) => spawnSync(command, args, { encoding: "utf8", timeout: 4000, windowsHide: true, env: asProcessEnv(originalEnv, extraEnv) });

function findJava() {
  const executableName = process.platform === "win32" ? "java.exe" : "java";
  const candidates = [];
  if (originalEnv.JAVA_HOME) candidates.push(resolve(originalEnv.JAVA_HOME, "bin", executableName));
  const pathProbe = probe(process.platform === "win32" ? "where.exe" : "which", ["java"]);
  if (pathProbe.status === 0) candidates.push(...String(pathProbe.stdout).split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean));
  if (process.platform === "win32") {
    for (const root of ["C:\\Program Files\\Eclipse Adoptium", "C:\\Program Files\\Java"]) {
      try {
        for (const name of readdirSync(root)) {
          if (new RegExp(`^jdk-${requiredJavaMajor}(?:[.-]|$)`, "i").test(name)) candidates.push(resolve(root, name, "bin", executableName));
        }
      } catch { /* a known Java vendor directory is optional */ }
    }
  }
  const available = [...new Set(candidates)].filter(existsSync);
  let fallback;
  for (const executable of available) {
    const result = spawnSync(executable, ["-version"], { encoding: "utf8", timeout: 4000, windowsHide: true, env: asProcessEnv(originalEnv) });
    const output = `${result.stdout || ""}\n${result.stderr || ""}`;
    const version = output.match(/version\s+"?([0-9]+(?:\.[0-9]+)*)/i)?.[1];
    const found = { executable, javaHome: resolve(dirname(dirname(executable))), result, output, version };
    if (!fallback) fallback = found;
    if (Number(version?.split(".")[0]) === requiredJavaMajor) return found;
  }
  return fallback ?? {};
}

const sanitizeValue = (value) => {
  if (typeof value === "string") return redactDiagnostic(value);
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
      key,
      /authorization|cookie|password|token|secret|credential|private.?key|api.?key/i.test(key)
        ? "[redacted]"
        : sanitizeValue(entry),
    ]));
  }
  return value;
};

function collectPlaywrightTests(suites, preflightSucceeded) {
  const tests = [];
  const visit = (suite, ancestors = []) => {
    const parents = suite.title ? [...ancestors, suite.title] : ancestors;
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const results = test.results ?? [];
        const latest = results.at(-1);
        const errors = results.flatMap((result) => result.errors ?? []).map((error) => ({
          message: redactDiagnostic(error.message ?? ""),
          stack: redactDiagnostic(error.stack ?? ""),
        }));
        const blockedByPreflight = !preflightSucceeded;
        let status = blockedByPreflight ? "blocked" : latest?.status ?? "blocked";
        if (test.expectedStatus === "skipped" || status === "skipped") status = "skipped";
        else if (["timedOut", "interrupted"].includes(status)) status = "failed";
        else if (status === "passed" || status === "expected") status = "passed";
        else if (status !== "blocked") status = "failed";
        tests.push({
          name: [...parents, spec.title].filter(Boolean).join(" › "),
          status,
          durationMs: results.reduce((total, result) => total + Number(result.duration ?? 0), 0),
          source: { file: redactDiagnostic(spec.file ?? ""), line: spec.line ?? null },
          errors,
        });
      }
    }
    for (const child of suite.suites ?? []) visit(child, parents);
  };
  for (const suite of suites ?? []) visit(suite);
  return tests;
}

const writeSummary = async () => {
  report.finishedAt = new Date().toISOString();
  report.status = exitCode === 0 && report.workflowsExecuted ? "passed" : "failed";
  report.timings.totalMs = Math.round(performance.now() - processStartedAt);
  report.counts = report.tests.reduce((counts, test) => {
    if (test.status in counts) counts[test.status] += 1;
    return counts;
  }, { passed: 0, failed: 0, skipped: 0, blocked: report.tests.length ? 0 : 3 });
  await writeFile(resolve(artifactDir, "summary.json"), JSON.stringify(sanitizeValue(report), null, 2), "utf8");
};

const processStartedAt = performance.now();

async function preflight() {
  const failures = [];
  const nodeChildProbe = spawnSync(process.execPath, ["-e", "require('node:crypto').randomBytes(1)"], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 5_000,
    windowsHide: true,
    env: asProcessEnv(originalEnv),
  });
  report.runtime.nodeChildProcess = {
    status: !nodeChildProbe.error && nodeChildProbe.status === 0 ? "passed" : "failed",
    systemRootPresent: Boolean(asProcessEnv(originalEnv).SystemRoot),
    windowsProgramPathsPresent: process.platform !== "win32" || Boolean(asProcessEnv(originalEnv).ProgramFiles),
  };
  if (nodeChildProbe.error || nodeChildProbe.status !== 0) {
    const detail = redactDiagnostic(nodeChildProbe.stderr || nodeChildProbe.error?.message || `exit ${nodeChildProbe.status ?? "unknown"}`);
    failures.push(`Node.js child-process startup/crypto probe failed before emulators started: ${detail}`);
  }
  if (Number(process.versions.node.split(".")[0]) !== requiredNodeMajor) failures.push(`Node.js ${requiredNodeMajor}.x is required; found ${process.versions.node}.`);
  const javaRuntime = findJava();
  const java = javaRuntime.result ?? probe("java", ["-version"]);
  const javaText = javaRuntime.output ?? `${java.stdout || ""}\n${java.stderr || ""}`;
  const javaVersion = javaRuntime.version ?? javaText.match(/version\s+"?([0-9]+(?:\.[0-9]+)*)/i)?.[1];
  const javaMajor = javaVersion ? Number(javaVersion.split(".")[0]) : undefined;
  if (java.error || java.status !== 0 || javaMajor !== requiredJavaMajor) failures.push(`Java ${requiredJavaMajor} is required by the Firebase Emulator Suite; java -version did not report ${requiredJavaMajor}.x.`);
  const firebase = findFirebaseCli();
  if (!firebase) failures.push(`Firebase CLI ${requiredFirebaseCliVersion} is not available as a repository or configured installation. Install it with npm install --global firebase-tools@${requiredFirebaseCliVersion}; the runner does not download packages.`);
  let databaseEmulatorName;
  if (firebase?.packageRoot) {
    try {
      const details = JSON.parse(readFileSync(resolve(firebase.packageRoot, "lib/emulator/downloadableEmulatorInfo.json"), "utf8"));
      databaseEmulatorName = details.database.downloadPathRelativeToCacheDir;
    } catch { failures.push("Could not read the installed Firebase CLI Realtime Database emulator metadata."); }
  } else if (firebase) {
    failures.push("Could not resolve the Firebase CLI installation path for the offline emulator check.");
  }
  const cachedEmulatorRoot = originalEnv.FIREBASE_EMULATORS_PATH || resolve(homedir(), ".cache", "firebase", "emulators");
  const cachedDatabaseEmulator = databaseEmulatorName ? resolve(cachedEmulatorRoot, databaseEmulatorName) : undefined;
  if (cachedDatabaseEmulator && !existsSync(cachedDatabaseEmulator)) failures.push(`The cached Realtime Database emulator is missing (${databaseEmulatorName}); offline E2E will not download it.`);
  const rootRequire = createRequire(resolve(repoRoot, "package.json"));
  let playwright;
  try { playwright = rootRequire("playwright"); } catch { failures.push("The repository Playwright dependency is not installed."); }
  if (playwright) {
    if (!existsSync(playwright.chromium.executablePath())) failures.push("Playwright Chromium is not installed; run `npx playwright install chromium`.");
  }
  dockerCommand = process.platform === "win32" ? "docker.exe" : "docker";
  const dockerConfig = resolve(tempRoot, "docker-config");
  await mkdir(dockerConfig, { recursive: true });
  const dockerEnvForProbe = { DOCKER_CONFIG: dockerConfig };
  const dockerVersionResult = probe(dockerCommand, ["--version"], dockerEnvForProbe);
  const dockerVersion = `${dockerVersionResult.stdout || ""}${dockerVersionResult.stderr || ""}`.match(/Docker version ([0-9.]+)/i)?.[1];
  if (dockerVersionResult.error || dockerVersionResult.status !== 0 || !dockerVersion) {
    failures.push("Docker Desktop or Docker Engine is required for the disposable CouchDB-backed critical E2E suite.");
  }
  const dockerInfo = dockerVersion
    ? probe(dockerCommand, ["info", "--format", "{{.ServerVersion}}"], dockerEnvForProbe)
    : undefined;
  if (dockerVersion && (dockerInfo?.error || dockerInfo?.status !== 0)) {
    failures.push("Docker is installed but its local engine is unavailable. Start Docker Desktop and allow loopback access.");
  }
  const imageInfo = dockerInfo?.status === 0
    ? probe(dockerCommand, ["image", "inspect", requiredCouchDbImage, "--format", "{{.Id}}"], dockerEnvForProbe)
    : undefined;
  if (dockerInfo?.status === 0 && (imageInfo?.error || imageInfo?.status !== 0)) {
    failures.push(`Pinned CouchDB image ${requiredCouchDbImage} is not cached; install it separately with \`docker pull ${requiredCouchDbImage}\`. The test runner does not download images.`);
  }
  let firebaseVersion = "unavailable";
  if (firebase) {
    const version = spawnSync(firebase.command, [...firebase.args, "--version"], { encoding: "utf8", timeout: 10_000, windowsHide: true, env: asProcessEnv(originalEnv) });
    firebaseVersion = String(version.stdout || version.stderr || "").trim().split(/\s+/)[0];
    if (version.error || version.status !== 0 || firebaseVersion !== requiredFirebaseCliVersion) {
      failures.push(`Firebase CLI ${requiredFirebaseCliVersion} is required; found ${firebaseVersion || "an unreadable version"}.`);
    }
  }
  report.runtime.java = javaVersion || "unavailable";
  report.runtime.platform = `${process.platform} ${process.arch}`;
  report.runtime.firebaseCli = firebaseVersion;
  if (dockerVersion) report.runtime.docker = dockerVersion;
  if (imageInfo?.status === 0) report.runtime.couchDb = requiredCouchDbImage;
  if (playwright) report.runtime.playwright = createRequire(resolve(repoRoot, "package.json"))("playwright/package.json").version;
  if (failures.length) fail(`Critical E2E prerequisites are missing:\n- ${failures.join("\n- ")}`);
  return { firebase, playwright, cachedEmulatorRoot, cachedDatabaseEmulator, databaseEmulatorName, firebaseVersion, javaHome: javaRuntime.javaHome, dockerVersion, dockerConfig };
}

async function run() {
  tempRoot = await mkdtemp(resolve(tmpdir(), "worshipsync-critical-e2e-"));
  if (process.env.CRITICAL_E2E_CLEANUP_NONCE) {
    await writeFile(resolve(artifactDir, "temp-cleanup-target.json"), JSON.stringify({
      tempRoot,
      nonce: process.env.CRITICAL_E2E_CLEANUP_NONCE,
    }), "utf8");
  }
  const isolatedHome = resolve(tempRoot, "home");
  await mkdir(resolve(isolatedHome, "AppData", "Roaming"), { recursive: true });
  await mkdir(resolve(isolatedHome, "AppData", "Local"), { recursive: true });
  await mkdir(resolve(isolatedHome, ".config"), { recursive: true });
  await mkdir(resolve(isolatedHome, ".cache"), { recursive: true });
  currentPrerequisite = "runtime dependency checks";
  const { firebase, playwright, cachedEmulatorRoot, cachedDatabaseEmulator, databaseEmulatorName, firebaseVersion, javaHome, dockerVersion, dockerConfig } = await preflight();
  report.runtime.firebaseCli = firebaseVersion;
  const started = performance.now();
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  const churchId = `critical-e2e-${suffix}`;
  const email = `critical-e2e-${suffix}@example.test`;
  const password = `E2e-${Math.random().toString(36).slice(2)}-safe`;
  const displayTokens = {
    projector: `critical-e2e-projector-${suffix}-${Math.random().toString(36).slice(2)}`,
    monitor: `critical-e2e-monitor-${suffix}-${Math.random().toString(36).slice(2)}`,
    lateProjector: `critical-e2e-late-projector-${suffix}-${Math.random().toString(36).slice(2)}`,
  };
  const fixtureSecret = `critical-e2e-fixture-${suffix}-${Math.random().toString(36).slice(2)}`;
  generatedSecrets.push(email, password, ...Object.values(displayTokens), fixtureSecret);
  const authPort = await portFreeOnLoopback();
  const databasePort = await portFreeOnLoopback();
  const couchPort = await portFreeOnLoopback();
  const appPort = await portFreeOnLoopback();
  const hubPort = await portFreeOnLoopback();
  if (new Set([authPort, databasePort, couchPort, appPort, hubPort]).size !== 5) fail("Could not allocate five independent loopback ports.");
  emulatorAuditPorts = [authPort, databasePort];

  const envDir = resolve(tempRoot, "empty-env");
  const emulatorDirectory = resolve(tempRoot, "firebase");
  const emulatorCache = resolve(tempRoot, "emulator-cache");
  await mkdir(envDir, { recursive: true });
  await mkdir(emulatorDirectory, { recursive: true });
  await mkdir(emulatorCache, { recursive: true });
  await copyFile(cachedDatabaseEmulator, resolve(emulatorCache, databaseEmulatorName));
  await writeFile(resolve(envDir, ".env"), "", "utf8");
  await writeFile(resolve(envDir, ".env.local"), "", "utf8");
  const rulesPath = resolve(tempRoot, "database.rules.json");
  const configPath = resolve(tempRoot, "firebase.json");
  await writeFile(rulesPath, JSON.stringify({ rules: {
    ".read": false,
    ".write": false,
    churches: { "$churchId": { data: {
      ".read": "auth != null && auth.token.worshipsyncE2E == true && auth.token.churchId == $churchId",
      ".write": "auth != null && auth.token.worshipsyncE2E == true && auth.token.churchId == $churchId",
    } } },
  } }, null, 2));
  await writeFile(configPath, JSON.stringify({
    database: { rules: rulesPath },
    emulators: {
      auth: { host: "127.0.0.1", port: authPort },
      database: { host: "127.0.0.1", port: databasePort },
      hub: { host: "127.0.0.1", port: hubPort },
      ui: { enabled: false },
      singleProjectMode: true,
    },
  }, null, 2));

  currentPrerequisite = "disposable CouchDB startup";
  const couchStarted = performance.now();
  const couchUsername = "critical_e2e_admin";
  couchDbPassword = `Couch-${randomUUID()}-${randomUUID()}`;
  generatedSecrets.push(couchDbPassword);
  couchContainerName = `worshipsync-critical-couch-${randomUUID().slice(0, 8)}`;
  dockerEnv = asProcessEnv(originalEnv, {
    DOCKER_CONFIG: dockerConfig,
    COUCHDB_USER: couchUsername,
    COUCHDB_PASSWORD: couchDbPassword,
  });
  const runDocker = (args, timeout = 20_000) => spawnSync(dockerCommand, args, {
    cwd: repoRoot,
    encoding: "utf8",
    timeout,
    windowsHide: true,
    env: dockerEnv,
  });
  const createCouch = runDocker([
    "create", "--rm",
    "--name", couchContainerName,
    "--label", `worshipsync.critical-e2e=${runId}`,
    "--publish", `127.0.0.1:${couchPort}:5984`,
    "--env", "COUCHDB_USER",
    "--env", "COUCHDB_PASSWORD",
    requiredCouchDbImage,
  ]);
  if (createCouch.error || createCouch.status !== 0) {
    fail(`Could not create the owned CouchDB container: ${redactDiagnostic(createCouch.stderr || createCouch.error?.message || "Docker returned a nonzero exit code")}`);
  }
  const copyCouchConfig = runDocker([
    "cp",
    resolve(repoRoot, "scripts", "critical-e2e-couchdb.ini"),
    `${couchContainerName}:/opt/couchdb/etc/local.d/10-critical-e2e-single-node.ini`,
  ]);
  if (copyCouchConfig.error || copyCouchConfig.status !== 0) {
    fail(`Could not configure the disposable CouchDB container for single-node mode: ${redactDiagnostic(copyCouchConfig.stderr || copyCouchConfig.error?.message || "Docker returned a nonzero exit code")}`);
  }
  const startCouch = runDocker(["start", couchContainerName]);
  if (startCouch.error || startCouch.status !== 0) {
    fail(`Could not start the disposable CouchDB container: ${redactDiagnostic(startCouch.stderr || startCouch.error?.message || "Docker returned a nonzero exit code")}`);
  }
  const couchUrl = `http://127.0.0.1:${couchPort}`;
  await waitForCouchDb(couchUrl, couchUsername, couchDbPassword);
  report.timings.couchDbStartupMs = Math.round(performance.now() - couchStarted);
  report.runtime.docker = dockerVersion;
  report.runtime.couchDb = requiredCouchDbImage;
  println(`[critical-e2e] Disposable CouchDB ${requiredCouchDbImage} ready on loopback in ${report.timings.couchDbStartupMs} ms.`);

  const emulatorEnv = asProcessEnv(originalEnv, {
    GCLOUD_PROJECT: projectId,
    FIREBASE_PROJECT: projectId,
    FIREBASE_CLI_DISABLE_UPDATE_CHECK: "1",
    FIREBASE_EMULATORS_PATH: emulatorCache,
  });
  if (javaHome) {
    emulatorEnv.JAVA_HOME = javaHome;
    const pathKey = Object.keys(emulatorEnv).find((key) => key.toLowerCase() === "path") || "PATH";
    emulatorEnv[pathKey] = `${resolve(javaHome, "bin")}${process.platform === "win32" ? ";" : ":"}${emulatorEnv[pathKey] || ""}`;
  }
  currentPrerequisite = "Firebase Auth and Realtime Database emulator startup";
  const emulatorArgs = [...firebase.args, "emulators:start", "--only", "auth,database", "--project", projectId, "--config", configPath];
  const emulatorRun = spawnCaptured(firebase.command, emulatorArgs, { cwd: emulatorDirectory, env: emulatorEnv, shell: firebase.shell, windowsHide: true }, "firebase");
  emulator = emulatorRun.child;
  emulatorLogsFlushed = emulatorRun.flushed;
  const emuLogs = emulatorRun.getOutput;
  const authEmulatorStatus = await waitForHttp(`http://127.0.0.1:${authPort}/`, emulator, "Firebase Auth emulator");
  const databaseEmulatorStatus = await waitForHttp(`http://127.0.0.1:${databasePort}/`, emulator, "Firebase Realtime Database emulator");
  report.readiness = { authEmulatorHttpStatus: authEmulatorStatus, databaseEmulatorHttpStatus: databaseEmulatorStatus };
  emulatorOwnedJavaPids = findOwnedEmulatorJavaPids(emulatorAuditPorts, tempRoot);
  report.timings.emulatorStartupMs = Math.round(performance.now() - started);
  println(`[critical-e2e] Auth and Realtime Database emulators ready on loopback in ${report.timings.emulatorStartupMs} ms.`);

  currentPrerequisite = "synthetic Firebase Auth Emulator account creation";
  let signUp;
  try {
    signUp = await fetch(`http://127.0.0.1:${authPort}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=${authApiKey}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    fail(`Could not connect to the ready Auth Emulator to create the synthetic account (${error?.cause?.code || error?.name || "network failure"}).`);
  }
  if (!signUp.ok) fail(`Could not create the synthetic Auth Emulator account (HTTP ${signUp.status}).`);
  const authUser = await signUp.json();
  if (!authUser.localId || authUser.email !== email) fail("Auth Emulator returned an unexpected test identity.");

  const cleanEnv = asProcessEnv(originalEnv, {
    NODE_ENV: "test",
    DOTENV_CONFIG_PATH: resolve(tempRoot, "empty-dotenv"),
    FIREBASE_PROJECT_ID: projectId,
    FIREBASE_CLIENT_EMAIL: "",
    FIREBASE_PRIVATE_KEY: "",
    FIREBASE_DATABASE_URL: "",
    FIREBASE_AUTH_EMULATOR_HOST: `127.0.0.1:${authPort}`,
    WORSHIPSYNC_SERVER_TEST_SUPPORT: "1",
    VITE_FIREBASE_API_KEY: authApiKey,
    VITE_FIREBASE_AUTH_DOMAIN: "127.0.0.1",
    VITE_FIREBASE_AUTH_EMULATOR_HOST: `http://127.0.0.1:${authPort}`,
    VITE_FIREBASE_DATABASE_URL: `https://${projectId}-default-rtdb.firebaseio.com`,
    VITE_FIREBASE_DATABASE_EMULATOR_HOST: `127.0.0.1:${databasePort}`,
    VITE_FIREBASE_PROJECT_ID: projectId,
    VITE_FIREBASE_STORAGE_BUCKET: `${projectId}.appspot.com`,
    VITE_FIREBASE_MESSAGING_SENDER_ID: "000000000000",
    VITE_FIREBASE_APP_ID: "1:000000000000:web:critical-e2e",
    VITE_STARTUP_DIAGNOSTIC_MODE: "off",
    VITE_COUCHDB_HOST: `http://127.0.0.1:${appPort}/__e2e/couch`,
  });
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, cleanEnv);
  const emptyDotenvPath = resolve(tempRoot, "empty-dotenv");
  await writeFile(emptyDotenvPath, "", "utf8");
  process.chdir(tempRoot);
  currentPrerequisite = "isolated application server startup";
  const appStarted = performance.now();
  appServer = await startCriticalE2EServer({ repoRoot, clientRoot, port: appPort, envDir, fixtureSecret, churchId, userId: authUser.localId, email, displayTokens, couchDb: { url: couchUrl, username: couchUsername, password: couchDbPassword } });
  // The isolated server switches cwd to resolve the client Vite config. It
  // has explicit absolute roots now, so restore the runner cwd immediately;
  // the runner must never keep a generated temp directory as its cwd while
  // Windows cleanup tries to remove it.
  process.chdir(repoRoot);
  await waitForHttp(appServer.url, { exitCode: null }, "isolated application server");
  report.timings.appServerStartupMs = Math.round(performance.now() - appStarted);
  println(`[critical-e2e] Isolated app and Vite server ready in ${report.timings.appServerStartupMs} ms.`);

  const playwrightCli = createRequire(resolve(repoRoot, "package.json")).resolve("@playwright/test/cli");
  const playwrightOutputDir = resolve(tempRoot, "playwright-results");
  const playwrightJsonReport = resolve(tempRoot, "playwright-report.json");
  const testEnv = asProcessEnv(originalEnv, {
    CI: "true",
    CRITICAL_E2E_BASE_URL: appServer.url,
    CRITICAL_E2E_AUTH_EMULATOR_HOST: `127.0.0.1:${authPort}`,
    CRITICAL_E2E_DATABASE_EMULATOR_HOST: `127.0.0.1:${databasePort}`,
    CRITICAL_E2E_PROJECT_ID: projectId,
    CRITICAL_E2E_CHURCH_ID: churchId,
    CRITICAL_E2E_EMAIL: email,
    CRITICAL_E2E_PASSWORD: password,
    CRITICAL_E2E_USER_ID: authUser.localId,
    CRITICAL_E2E_PROJECTOR_TOKEN: displayTokens.projector,
    CRITICAL_E2E_MONITOR_TOKEN: displayTokens.monitor,
    CRITICAL_E2E_LATE_PROJECTOR_TOKEN: displayTokens.lateProjector,
    CRITICAL_E2E_FIXTURE_SECRET: fixtureSecret,
    CRITICAL_E2E_DATABASE_NAME: `rtdb_${churchId}`,
    CRITICAL_E2E_OUTPUT_DIR: playwrightOutputDir,
    CRITICAL_E2E_JSON_REPORT: playwrightJsonReport,
    CRITICAL_E2E_REPORT_DIR: artifactDir,
    CRITICAL_E2E_PREFLIGHT_REPORT: resolve(artifactDir, "preflight.json"),
    DOTENV_CONFIG_PATH: emptyDotenvPath,
  });
  const testArgs = [playwrightCli, "test", "--config", resolve(repoRoot, "scripts/critical-playwright.config.mjs"), ...process.argv.slice(2)];
  const testStarted = performance.now();
  currentPrerequisite = "normal application initialization and critical browser workflows";
  const testRun = spawnCaptured(process.execPath, testArgs, { cwd: repoRoot, env: testEnv, windowsHide: true }, "playwright");
  testProcess = testRun.child;
  testProcess.once("exit", (code) => { if (typeof code === "number") process.exitCode = code; });
  const code = await new Promise((resolveExit, reject) => {
    testProcess.once("error", reject);
    testProcess.once("exit", (exitCode, signal) => signal ? reject(new Error(`Playwright exited on ${signal}.`)) : resolveExit(exitCode ?? 1));
  });
  await testRun.flushed;
  report.timings.playwrightMs = Math.round(performance.now() - testStarted);
  println(`[critical-e2e] Playwright finished with exit ${code} in ${report.timings.playwrightMs} ms.`);
  const preflightData = await readFile(resolve(artifactDir, "preflight.json"), "utf8").then(JSON.parse).catch(() => ({ status: "failed" }));
  report.workflowsExecuted = preflightData.status === "passed";
  report.blockedWorkflows = report.workflowsExecuted ? [] : ["Journey 1", "Journey 2", "Journey 3"];
  if (!report.workflowsExecuted) report.failedPrerequisite = preflightData.failedPrerequisite || "shared browser readiness preflight";
  const playwrightData = await readFile(playwrightJsonReport, "utf8").then(JSON.parse).catch(() => null);
  report.tests = collectPlaywrightTests(playwrightData?.suites, report.workflowsExecuted);
  report.rawPlaywrightSummary = sanitizeValue({
    errors: playwrightData?.errors ?? [],
    suites: report.tests,
  });
  if (code !== 0) exitCode = code;
  void playwright;
  void emuLogs;
  void cachedEmulatorRoot;
  void testRun.getOutput;
}

const waitForExit = (child, timeoutMs) => new Promise((resolveExit) => {
  if (child.exitCode !== null || child.signalCode !== null) return resolveExit(true);
  const timer = setTimeout(() => resolveExit(false), timeoutMs);
  child.once("close", () => { clearTimeout(timer); resolveExit(true); });
});

const stopOwnedProcessTree = async (child, label) => {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    // Stop the exact runner-owned process tree before signaling the root. A
    // graceful signal can close the Node CLI while leaving its Java emulator
    // descendants alive, so Windows cleanup must target the owned PID first.
    const result = child.pid
      ? spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 8_000 })
      : { status: 1, error: new Error("Owned child has no PID") };
    const closed = await waitForExit(child, 8_000);
    if (result.status !== 0 || !closed) {
      throw new Error(`${label} process tree could not be confirmed stopped (PID ${child.pid ?? "unknown"}, taskkill exit ${result.status ?? "unknown"}${result.error?.code ? `, ${result.error.code}` : ""}${!closed ? ", root still running" : ""}).`);
    }
    return;
  }
  child.kill("SIGTERM");
  if (await waitForExit(child, 5_000)) return;
  child.kill("SIGKILL");
  if (!await waitForExit(child, 5_000)) throw new Error(`${label} process did not exit after SIGKILL.`);
};

const cleanup = () => cleanupPromise ||= (async () => {
  report.cleanup.status = "running";
  try {
    await stopOwnedProcessTree(testProcess, "Playwright");
    report.cleanup.details.push("Playwright process tree stopped.");
  } catch (error) {
    report.cleanup.details.push(`Playwright cleanup failed: ${redactDiagnostic(error?.message || error)}`);
    exitCode ||= 1;
  }
  if (appServer) {
    try {
      await appServer.close();
      report.cleanup.details.push("Isolated app and Vite server closed.");
    } catch (error) {
      report.cleanup.details.push(`App server cleanup failed: ${redactDiagnostic(error?.message || error)}`);
      exitCode ||= 1;
    }
    appServer = null;
  }
  if (couchContainerName && dockerCommand && dockerEnv) {
    try {
      const inspect = spawnSync(dockerCommand, ["inspect", "--format", '{{index .Config.Labels "worshipsync.critical-e2e"}}', couchContainerName], {
        cwd: repoRoot,
        encoding: "utf8",
        timeout: 8_000,
        windowsHide: true,
        env: dockerEnv,
      });
      if (inspect.status === 0) {
        if (inspect.stdout.trim() !== runId) throw new Error("Owned CouchDB label did not match this run; refusing container cleanup.");
        const remove = spawnSync(dockerCommand, ["rm", "--force", couchContainerName], {
          cwd: repoRoot,
          encoding: "utf8",
          timeout: 15_000,
          windowsHide: true,
          env: dockerEnv,
        });
        if (remove.error || remove.status !== 0) throw new Error("Owned CouchDB container did not stop and remove cleanly.");
        report.cleanup.details.push("Owned disposable CouchDB container stopped and removed.");
      } else if (/no such (object|container)/i.test(`${inspect.stdout || ""}\n${inspect.stderr || ""}`)) {
        report.cleanup.details.push("Owned disposable CouchDB container had already stopped and been removed.");
      } else {
        throw new Error("Could not verify ownership of the disposable CouchDB container during cleanup.");
      }
    } catch (error) {
      report.cleanup.details.push(`CouchDB cleanup failed: ${redactDiagnostic(error?.message || error)}`);
      exitCode ||= 1;
    }
    couchContainerName = null;
    couchDbPassword = null;
  }
  try {
    await stopOwnedProcessTree(emulator, "Firebase Emulator Suite");
    await emulatorLogsFlushed;
    const remainingOwnedJava = emulatorOwnedJavaPids.filter((pid) => isOwnedEmulatorJavaPid(pid, tempRoot));
    for (const pid of remainingOwnedJava) {
      spawnSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 8_000 });
      const waitStarted = performance.now();
      while (isWindowsPidAlive(pid) && performance.now() - waitStarted < 5_000) {
        await new Promise((resolvePoll) => setTimeout(resolvePoll, 100));
      }
      if (isWindowsPidAlive(pid)) throw new Error(`Owned Firebase emulator Java process ${pid} did not stop.`);
    }
    emulatorOwnedJavaPids = [];
    report.cleanup.details.push(remainingOwnedJava.length
      ? `Firebase Emulator Suite process tree stopped; ${remainingOwnedJava.length} detached run-owned Java emulator process(es) were also stopped.`
      : "Firebase Emulator Suite process tree stopped; no detached run-owned Java emulator process remained.");
  } catch (error) {
    report.cleanup.details.push(`Firebase emulator cleanup failed: ${redactDiagnostic(error?.message || error)}`);
    exitCode ||= 1;
  }
  // Vite changes the process working directory to clientRoot. Restore it
  // before deleting the runner's temporary config and credentials on Windows.
  // No owned child needs the synthetic credentials or HOME after this point.
  // Restore the caller environment before any native cleanup helper starts.
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, originalEnv);
  try {
    process.chdir(repoRoot);
    const currentDirectory = resolve(process.cwd()).replace(/\\/g, "/").toLowerCase();
    const tempDirectory = resolve(tempRoot || tmpdir()).replace(/\\/g, "/").toLowerCase();
    if (currentDirectory === tempDirectory || currentDirectory.startsWith(`${tempDirectory}/`)) {
      process.chdir(repoRoot);
    }
    report.cleanup.details.push(`Runner working directory restored to the repository (${resolve(process.cwd())}).`);
  } catch (error) {
    report.cleanup.details.push(`Runner working-directory restoration failed: ${redactDiagnostic(error?.message || error)}`);
    exitCode ||= 1;
  }
  if (tempRoot) {
    const resolvedTempRoot = resolve(tempRoot);
    const allowedTempRoot = `${resolve(tmpdir())}/`.replace(/\\/g, "/").toLowerCase();
    const normalizedTempRoot = `${resolvedTempRoot}/`.replace(/\\/g, "/").toLowerCase();
    if (!normalizedTempRoot.startsWith(allowedTempRoot) || !resolvedTempRoot.split(/[\\/]/).at(-1)?.startsWith("worshipsync-critical-e2e-")) {
      report.cleanup.details.push("Temporary directory cleanup refused because its resolved path was outside the runner-owned temp root.");
      exitCode ||= 1;
    } else {
      let cleanupError;
      let removed = false;
      const retryDelays = [0, 250, 750, 1_500, 3_000, 5_000];
      for (const delay of retryDelays) {
        if (delay) await new Promise((resolveRetry) => setTimeout(resolveRetry, delay));
        try {
          await rm(resolvedTempRoot, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
          removed = true;
          if (delay) report.cleanup.details.push("Runner-owned temporary files removed after Windows released a transient child-process handle.");
          else report.cleanup.details.push("Runner-owned temporary credentials, config, and raw Playwright results removed.");
          break;
        } catch (error) {
          cleanupError = error;
          if (!/EBUSY|EPERM|ENOTEMPTY/i.test(String(error?.code || ""))) break;
        }
      }
      if (!removed) {
        report.cleanup.details.push(`Temporary directory cleanup failed: ${redactDiagnostic(cleanupError?.message || cleanupError)}`);
        exitCode ||= 1;
      }
    }
    tempRoot = null;
  }
  report.cleanup.status = report.cleanup.details.some((detail) => /failed|refused/i.test(detail)) ? "failed" : "passed";
})();

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => { interruptSignal = signal; void cleanup().finally(() => { process.exitCode = signal === "SIGINT" ? 130 : 143; }); });
}

try {
  await mkdir(artifactDir, { recursive: true });
  report.commit = spawnSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8", windowsHide: true }).stdout?.trim() || "unknown";
  try { report.packageVersion = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8")).version; } catch { report.packageVersion = "unknown"; }
  await writeFile(resolve(artifactDir, "preflight.json"), JSON.stringify({ status: "pending", runId, commit: report.commit }, null, 2), "utf8");
  await run();
} catch (error) {
  const detail = redactDiagnostic(error?.message || error).slice(0, 5000);
  println(`[critical-e2e] FAIL: ${detail}`);
  const missingPrerequisites = detail.split(/\r?\n/).filter((line) => /^- /.test(line)).map((line) => line.slice(2));
  report.failedPrerequisite = missingPrerequisites[0] || currentPrerequisite;
  if (missingPrerequisites.length) report.missingPrerequisites = missingPrerequisites;
  report.workflowsExecuted = false;
  report.tests = [];
  exitCode = 1;
  process.exitCode = 1;
  await writeFile(resolve(artifactDir, "preflight.json"), JSON.stringify({ status: "failed", runId, failedPrerequisite: report.failedPrerequisite, missingPrerequisites, workflowsExecuted: false, error: detail }, null, 2), "utf8").catch(() => undefined);
} finally {
  if (interruptSignal) exitCode = interruptSignal === "SIGINT" ? 130 : 143;
  await cleanup();
  await writeSummary().catch((error) => {
    println(`[critical-e2e] Could not write retained summary: ${redactDiagnostic(error?.message || error)}`);
    exitCode ||= 1;
  });
  if (exitCode) process.exitCode = exitCode;
}
