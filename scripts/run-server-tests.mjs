import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHermeticServerTestEnvironment } from "./server-test-environment.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverRoot = path.join(repositoryRoot, "server");

async function findTests(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const discovered = await Promise.all(entries.map(async (entry) => {
    const entryPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      return findTests(entryPath);
    }

    if (!entry.isFile() || !entry.name.endsWith(".test.js")) return [];
    // This rules suite owns its baseline/candidate RTDB emulators and is run
    // through `npm run test:authorization:rtdb`; the Firestore-backed server
    // suite must not import it without those emulator settings.
    if (entry.name === "rtdbRulesEmulator.test.js") return [];
    // These suites run as an explicit required step in the dual-emulator CI
    // job, before the broad server suite. Keep the Firestore aggregate usable
    // on its own without silently treating missing RTDB/Auth coverage as pass.
    if (entry.name === "authorizationPropagation.firestore-rtdb.test.js" ||
        entry.name === "realtimeAuth.auth-emulator.test.js") return [];
    return [entryPath];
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

  let testEnvironment;
  try {
    testEnvironment = await createHermeticServerTestEnvironment();
    console.log("Server test mode: hermetic environment; developer provider credentials are removed and only a loopback Firestore emulator is retained.");
    const child = spawn(process.execPath,
      ["--import", "tsx", "--test", "--test-concurrency=1", ...relativeTestFiles],
      { cwd: repositoryRoot, env: testEnvironment.env, shell: false, stdio: "inherit" });
    let finalized = false;
    const cleanup = async () => {
      if (finalized) return;
      finalized = true;
      try {
        await testEnvironment.cleanup();
      } catch (error) {
        console.error(`Unable to clean up the server test environment: ${error.message}`);
        process.exitCode = 1;
      }
    };
    child.once("error", async (error) => {
      console.error(`Unable to start the server test runner: ${error.message}`);
      process.exitCode = 1;
      await cleanup();
    });
    child.once("close", async (code, signal) => {
      await cleanup();
      if (process.exitCode !== 1) process.exitCode = signal ? 1 : code ?? 1;
    });
  } catch (error) {
    console.error(`Unable to initialize the server test environment: ${error.message}`);
    process.exitCode = 1;
    await testEnvironment?.cleanup();
  }
}
