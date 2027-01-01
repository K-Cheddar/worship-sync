import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createHermeticServerTestEnvironment,
  resolveServerTestMode,
} from "./server-test-environment.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverRoot = path.join(repositoryRoot, "server");
const runnerArgs = process.argv.slice(2);
const requestedFiles = [];
const modeArgs = [];
for (let index = 0; index < runnerArgs.length; index += 1) {
  if (runnerArgs[index] === "--file") {
    const file = runnerArgs[index + 1];
    if (!file) {
      console.error("--file requires a server test path.");
      process.exit(2);
    }
    requestedFiles.push(file);
    index += 1;
  } else modeArgs.push(runnerArgs[index]);
}
const testMode = resolveServerTestMode(modeArgs, process.env);
if (!testMode.ok) {
  console.error(testMode.error);
  process.exit(2);
}

async function findTests(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const discovered = await Promise.all(entries.map(async (entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return findTests(entryPath);
    return entry.isFile() && entry.name.endsWith(".test.js") ? [entryPath] : [];
  }));
  return discovered.flat();
}

let testFiles;
try {
  if (requestedFiles.length) {
    testFiles = requestedFiles.map((file) => path.resolve(repositoryRoot, file));
    if (testFiles.some((file) => path.relative(serverRoot, file).startsWith("..") || !file.endsWith(".test.js"))) {
      throw new Error("Focused test paths must be .test.js files inside the server directory.");
    }
  } else testFiles = (await findTests(serverRoot)).sort();
} catch (error) {
  console.error(`Unable to prepare server tests: ${error.message}`);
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
    testEnvironment = await createHermeticServerTestEnvironment(process.env, testMode.mode);
    console.log(`Server test mode: ${testMode.mode}; developer provider credentials are removed and Firebase uses the isolated ${testMode.mode === "offline" ? "offline guard" : "loopback emulator"} configuration.`);
    const child = spawn(process.execPath, [
      "--import", "tsx", "--test", "--test-concurrency=1", "--test-timeout=60000", ...relativeTestFiles,
    ], { cwd: repositoryRoot, env: testEnvironment.env, shell: false, stdio: "inherit" });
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
