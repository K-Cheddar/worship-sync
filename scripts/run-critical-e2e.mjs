import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import { existsSync, readFileSync } from "node:fs";
import { copyFile, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { startCriticalE2EServer } from "./critical-e2e-server.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const clientRoot = resolve(repoRoot, "client");
const projectId = "demo-worshipsync-critical-e2e";
const authApiKey = "critical-e2e-local-api-key";
const cwdBefore = process.cwd();
const originalEnv = { ...process.env };
let tempRoot;
let emulator;
let appServer;
let testProcess;
let interruptSignal;
let cleanupPromise;
const generatedSecrets = [];

const println = (line) => process.stdout.write(`${line}\n`);
const fail = (message) => { throw new Error(message); };
const asProcessEnv = (source, extra = {}) => {
  const allowed = ["PATH", "Path", "SystemRoot", "WINDIR", "TEMP", "TMP", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "JAVA_HOME", "PLAYWRIGHT_BROWSERS_PATH", "ComSpec"];
  const result = Object.fromEntries(allowed.filter((key) => source[key]).map((key) => [key, source[key]]));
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
      return;
    } catch (error) {
      lastError = error?.name || "connection failed";
    }
    await new Promise((resolvePoll) => setTimeout(resolvePoll, 200));
  }
  fail(`${label} did not become ready on loopback (${lastError}).`);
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
  const record = (chunk) => {
    pending += chunk.toString("utf8");
    const split = pending.split(/\r?\n/);
    pending = split.pop() || "";
    for (const line of split) {
      const safeLine = redactDiagnostic(line);
      output.push(safeLine);
      if (output.length > lines) output.shift();
      if (/error|ready|emulator|failed|warning/i.test(safeLine)) println(`[${label}] ${safeLine}`);
    }
  };
  child.stdout?.on("data", record);
  child.stderr?.on("data", record);
  return () => output.slice();
};
const spawnCaptured = (command, args, options, label) => {
  const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
  const getOutput = captureChild(child, { label });
  return { child, getOutput };
};
const findFirebaseCli = () => {
  const rootRequire = createRequire(resolve(repoRoot, "package.json"));
  for (const candidate of ["firebase-tools/lib/bin/firebase.js", "firebase-tools/bin/firebase.js"]) {
    try {
      const entry = rootRequire.resolve(candidate);
      return { command: process.execPath, args: [entry], shell: false, packageRoot: resolve(dirname(entry), "../..") };
    } catch { /* try the installed CLI shim */ }
  }
  const probeCommand = process.platform === "win32" ? "where.exe" : "which";
  const probe = spawnSync(probeCommand, ["firebase"], { encoding: "utf8", windowsHide: true, env: asProcessEnv(originalEnv) });
  const cli = probe.status === 0 ? probe.stdout.split(/\r?\n/).find((line) => /firebase(?:\.cmd|\.exe)?$/i.test(line.trim()))?.trim() : undefined;
  if (!cli) return undefined;
  if (process.platform === "win32") {
    const globalEntry = resolve(dirname(cli), "node_modules/firebase-tools/lib/bin/firebase.js");
    if (existsSync(globalEntry)) return { command: process.execPath, args: [globalEntry], shell: false, packageRoot: resolve(dirname(globalEntry), "../..") };
  }
  const packageRoot = process.platform === "win32" ? undefined : resolve(dirname(cli), "../..");
  return { command: cli, args: [], shell: process.platform === "win32" && /\.cmd$/i.test(cli), packageRoot };
};
const probe = (command, args) => spawnSync(command, args, { encoding: "utf8", timeout: 4000, windowsHide: true, env: asProcessEnv(originalEnv) });

async function preflight() {
  const failures = [];
  if (Number(process.versions.node.split(".")[0]) !== 24) failures.push(`Node.js 24 is required; found ${process.versions.node}.`);
  const java = probe("java", ["-version"]);
  if (java.error || java.status !== 0) failures.push("A Java runtime is required by the Firebase Emulator Suite; `java -version` did not succeed.");
  const firebase = findFirebaseCli();
  if (!firebase) failures.push("Firebase CLI is not installed or not on PATH.");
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
  if (failures.length) fail(`Critical E2E prerequisites are missing:\n- ${failures.join("\n- ")}`);
  const versionArgs = [...firebase.args, "--version"];
  const version = spawnSync(firebase.command, versionArgs, { encoding: "utf8", timeout: 10_000, windowsHide: true, shell: firebase.shell, env: asProcessEnv(originalEnv) });
  if (version.error || version.status !== 0) fail("Firebase CLI could not be started; check the installed CLI and PATH.");
  return { firebase, playwright, cachedDatabaseEmulator, databaseEmulatorName };
}

async function run() {
  const { firebase, playwright, cachedDatabaseEmulator, databaseEmulatorName } = await preflight();
  const started = performance.now();
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  const churchId = `critical-e2e-${suffix}`;
  const email = `critical-e2e-${suffix}@example.test`;
  const password = `E2e-${Math.random().toString(36).slice(2)}-safe`;
  const displayToken = `critical-e2e-display-${suffix}-${Math.random().toString(36).slice(2)}`;
  const fixtureSecret = `critical-e2e-fixture-${suffix}-${Math.random().toString(36).slice(2)}`;
  generatedSecrets.push(email, password, displayToken, fixtureSecret);
  const authPort = await portFreeOnLoopback();
  const databasePort = await portFreeOnLoopback();
  const appPort = await portFreeOnLoopback();
  const hubPort = await portFreeOnLoopback();
  if (new Set([authPort, databasePort, appPort, hubPort]).size !== 4) fail("Could not allocate four independent loopback ports.");

  tempRoot = await mkdtemp(resolve(tmpdir(), "worshipsync-critical-e2e-"));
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

  const emulatorEnv = asProcessEnv(originalEnv, {
    GCLOUD_PROJECT: projectId,
    FIREBASE_PROJECT: projectId,
    FIREBASE_CLI_DISABLE_UPDATE_CHECK: "1",
    FIREBASE_EMULATORS_PATH: emulatorCache,
  });
  const emulatorArgs = [...firebase.args, "emulators:start", "--only", "auth,database", "--project", projectId, "--config", configPath];
  const emulatorRun = spawnCaptured(firebase.command, emulatorArgs, { cwd: emulatorDirectory, env: emulatorEnv, shell: firebase.shell, windowsHide: true }, "firebase");
  emulator = emulatorRun.child;
  const emuLogs = emulatorRun.getOutput;
  await waitForHttp(`http://127.0.0.1:${authPort}/`, emulator, "Firebase Auth emulator");
  await waitForHttp(`http://127.0.0.1:${databasePort}/`, emulator, "Firebase Realtime Database emulator");
  println(`[critical-e2e] Auth and Realtime Database emulators ready on loopback in ${Math.round(performance.now() - started)} ms.`);

  const signUp = await fetch(`http://127.0.0.1:${authPort}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=${authApiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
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
  appServer = await startCriticalE2EServer({ repoRoot, clientRoot, port: appPort, envDir, fixtureSecret, churchId, userId: authUser.localId, email, displayToken });

  const playwrightCli = createRequire(resolve(repoRoot, "package.json")).resolve("@playwright/test/cli");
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
    CRITICAL_E2E_DISPLAY_TOKEN: displayToken,
    CRITICAL_E2E_FIXTURE_SECRET: fixtureSecret,
    CRITICAL_E2E_DATABASE_NAME: `rtdb_${churchId}`,
    CRITICAL_E2E_OUTPUT_DIR: resolve(tempRoot, "playwright-results"),
    DOTENV_CONFIG_PATH: emptyDotenvPath,
  });
  const testArgs = [playwrightCli, "test", "--config", resolve(repoRoot, "scripts/critical-playwright.config.mjs"), ...process.argv.slice(2)];
  const testStarted = performance.now();
  const testRun = spawnCaptured(process.execPath, testArgs, { cwd: repoRoot, env: testEnv, windowsHide: true }, "playwright");
  testProcess = testRun.child;
  testProcess.once("exit", (code) => { if (typeof code === "number") process.exitCode = code; });
  const code = await new Promise((resolveExit, reject) => {
    testProcess.once("error", reject);
    testProcess.once("exit", (exitCode, signal) => signal ? reject(new Error(`Playwright exited on ${signal}.`)) : resolveExit(exitCode ?? 1));
  });
  println(`[critical-e2e] Playwright finished with exit ${code} in ${Math.round(performance.now() - testStarted)} ms.`);
  if (code !== 0) {
    const failures = testRun.getOutput().filter((line) => /error|failed|timed out|not found/i.test(line)).slice(-30);
    if (failures.length) println(`[critical-e2e] Diagnostics:\n${failures.join("\n")}`);
    process.exitCode = code;
  }
  void playwright;
  void emuLogs;
}

const cleanup = () => cleanupPromise ||= (async () => {
  if (testProcess && testProcess.exitCode === null) testProcess.kill("SIGTERM");
  if (appServer) {
    try { await appServer.close(); } catch (error) { println(`[critical-e2e] API/Vite cleanup failed: ${error?.name || "Error"}.`); process.exitCode = process.exitCode || 1; }
    appServer = null;
  }
  if (emulator && emulator.exitCode === null) {
    emulator.kill("SIGTERM");
    await new Promise((resolveExit) => {
      const timer = setTimeout(() => {
        if (process.platform === "win32" && emulator?.pid) {
          const killTree = spawnSync("taskkill.exe", ["/PID", String(emulator.pid), "/T", "/F"], { windowsHide: true, timeout: 5000 });
          if (killTree.error || killTree.status !== 0) process.exitCode = process.exitCode || 1;
        } else {
          emulator?.kill("SIGKILL");
        }
        resolveExit();
      }, 12_000);
      emulator.once("exit", () => { clearTimeout(timer); resolveExit(); });
    });
  }
  if (tempRoot) {
    try { await rm(tempRoot, { recursive: true, force: true }); } catch { process.exitCode = process.exitCode || 1; }
  }
  process.chdir(cwdBefore);
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, originalEnv);
})();

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => { interruptSignal = signal; void cleanup().finally(() => { process.exitCode = signal === "SIGINT" ? 130 : 143; }); });
}

try {
  await run();
} catch (error) {
  const detail = redactDiagnostic(error?.message || error).slice(0, 5000);
  println(`[critical-e2e] FAIL: ${detail}`);
  process.exitCode = 1;
} finally {
  if (!interruptSignal) await cleanup();
}
