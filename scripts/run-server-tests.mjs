import { spawn } from "node:child_process";
import { readdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverRoot = path.join(repositoryRoot, "server");

async function findTests(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const discovered = await Promise.all(entries.map(async (entry) => {
    const entryPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      return findTests(entryPath);
    }

    return entry.isFile() && entry.name.endsWith(".test.js") ? [entryPath] : [];
  }));

  return discovered.flat();
}

let testFiles;
try {
  testFiles = (await findTests(serverRoot)).sort();
} catch (error) {
  console.error(`Unable to discover server tests under ${serverRoot}: ${error.message}`);
  process.exitCode = 1;
}

if (testFiles?.length === 0) {
  console.error(`No server test files ending in .test.js were found under ${serverRoot}.`);
  process.exitCode = 1;
}

if (testFiles?.length) {
  // A local run at concurrency 4 exceeded 11 minutes without finishing, so higher concurrency is unverified.
  console.log(`Discovered ${testFiles.length} server test files; running sequentially.`);
  const relativeTestFiles = testFiles.map((testFile) =>
    path.relative(repositoryRoot, testFile).split(path.sep).join("/"),
  );

  const externalServicesAuthorized = process.env.WORSHIPSYNC_ALLOW_REMOTE_TEST_SERVICES === "1";
  const allowedNames = [
    "PATH", "Path", "SystemRoot", "WINDIR", "TEMP", "TMP", "HOME", "USERPROFILE",
    "APPDATA", "LOCALAPPDATA", "JAVA_HOME", "CI",
  ];
  const childEnv = externalServicesAuthorized
    ? { ...process.env, NODE_ENV: "test", WORSHIPSYNC_ALLOW_REMOTE_TEST_SERVICES: "1" }
    : Object.fromEntries(allowedNames.filter((name) => process.env[name]).map((name) => [name, process.env[name]]));
  if (!externalServicesAuthorized) {
    const firestoreEmulatorHost = process.env.FIRESTORE_EMULATOR_HOST || "";
    if (/^(127\.0\.0\.1|localhost|\[?::1\]?):\d+$/.test(firestoreEmulatorHost)) {
      childEnv.FIRESTORE_EMULATOR_HOST = firestoreEmulatorHost;
    } else if (firestoreEmulatorHost) {
      console.error("Ignoring non-loopback FIRESTORE_EMULATOR_HOST in hermetic server-test mode.");
    }
    childEnv.NODE_ENV = "test";
    childEnv.DOTENV_CONFIG_PATH = path.join(await mkdtemp(path.join(tmpdir(), "worshipsync-server-tests-")), ".env");
    childEnv.FIREBASE_PROJECT_ID = "demo-worshipsync";
    childEnv.FIREBASE_CLIENT_EMAIL = "";
    childEnv.FIREBASE_PRIVATE_KEY = "";
    childEnv.FIREBASE_DATABASE_URL = "";
    childEnv.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
  }
  let tempEnvDirectory = childEnv.DOTENV_CONFIG_PATH ? path.dirname(childEnv.DOTENV_CONFIG_PATH) : undefined;
  if (tempEnvDirectory) await writeFile(childEnv.DOTENV_CONFIG_PATH, "", "utf8");
  console.log(externalServicesAuthorized
    ? "Server test mode: explicit external services authorized by WORSHIPSYNC_ALLOW_REMOTE_TEST_SERVICES=1."
    : "Server test mode: hermetic environment; developer provider credentials are removed and only a loopback Firestore emulator is retained.");
  const child = spawn(process.execPath,
    ["--import", "tsx", "--test", "--test-concurrency=1", ...relativeTestFiles],
    { cwd: repositoryRoot, env: childEnv, shell: false, stdio: "inherit" });

  const cleanup = async () => {
    if (!tempEnvDirectory) return;
    await rm(tempEnvDirectory, { recursive: true, force: true });
    tempEnvDirectory = undefined;
  };
  child.once("error", async (error) => {
    console.error(`Unable to start the server test runner: ${error.message}`);
    process.exitCode = 1;
    await cleanup();
  });
  child.once("close", async (code, signal) => {
    await cleanup();
    process.exitCode = signal ? 1 : code ?? 1;
  });
}
