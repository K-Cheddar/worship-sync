import { spawn } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workerPath = resolve(repoRoot, "scripts", "run-critical-e2e.mjs");
const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`;
const cleanupNonce = `${runId}:${Math.random().toString(36).slice(2)}`;
const artifactDir = resolve(repoRoot, "artifacts", "test-critical", runId);
const summaryPath = resolve(artifactDir, "summary.json");
const cleanupTargetPath = resolve(artifactDir, "temp-cleanup-target.json");
const worker = spawn(process.execPath, ["--import", "tsx", workerPath, ...process.argv.slice(2)], {
  cwd: repoRoot,
  env: {
    ...process.env,
    CRITICAL_E2E_RUN_ID: runId,
    CRITICAL_E2E_CLEANUP_NONCE: cleanupNonce,
  },
  stdio: "inherit",
  windowsHide: true,
});

const result = await new Promise((resolveResult) => {
  worker.once("error", (error) => resolveResult({ code: 1, error }));
  worker.once("close", (code, signal) => resolveResult({ code: code ?? 1, signal }));
});
let exitCode = result.code;
if (result.error) process.stderr.write(`[critical-e2e-wrapper] Could not start the E2E worker: ${result.error.message}\n`);

let cleanupMs = 0;
let cleanedTempDirectory = false;
let summary;
try { summary = JSON.parse(await readFile(summaryPath, "utf8")); } catch { /* a startup crash may happen before the worker writes its report */ }
try {
  const targetRecord = JSON.parse(await readFile(cleanupTargetPath, "utf8"));
  if (targetRecord.nonce !== cleanupNonce || typeof targetRecord.tempRoot !== "string") {
    throw new Error("The worker cleanup marker did not match this run.");
  }
  const target = resolve(targetRecord.tempRoot);
  const relativeTarget = relative(resolve(tmpdir()), target);
  const staysUnderTemp = relativeTarget !== "" && relativeTarget !== ".." &&
    !relativeTarget.startsWith(`..${sep}`) && !isAbsolute(relativeTarget);
  if (!staysUnderTemp || !basename(target).startsWith("worshipsync-critical-e2e-")) {
    throw new Error("The worker cleanup target was outside the runner-owned temp directory.");
  }
  const cleanupStarted = Date.now();
  await rm(target, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  cleanupMs = Date.now() - cleanupStarted;
  cleanedTempDirectory = true;
  process.stdout.write("[critical-e2e-wrapper] Runner-owned temporary directory removed after the worker exited.\n");
} catch (error) {
  const message = error?.code === "ENOENT" ? "Worker temporary directory was already removed." : error?.message || String(error);
  if (error?.code === "ENOENT") cleanedTempDirectory = true;
  else process.stderr.write(`[critical-e2e-wrapper] Temporary-directory cleanup failed: ${message}\n`);
}

if (summary && cleanedTempDirectory) {
  const details = summary.cleanup?.details ?? [];
  const tempFailure = details.findIndex((detail) => String(detail).startsWith("Temporary directory cleanup failed:"));
  const otherCleanupFailure = details.some((detail, index) => index !== tempFailure && /failed|refused/i.test(String(detail)));
  if (tempFailure >= 0) details.splice(tempFailure, 1);
  details.push("Runner-owned temporary directory removed after the worker process exited.");
  summary.cleanup.details = details;
  summary.cleanup.status = otherCleanupFailure ? "failed" : "passed";
  summary.timings ??= {};
  summary.timings.parentCleanupMs = cleanupMs;
  summary.timings.totalMs = Number(summary.timings.totalMs || 0) + cleanupMs;
  summary.finishedAt = new Date().toISOString();

  const testsPassed = Array.isArray(summary.tests) && summary.tests.length > 0 &&
    summary.tests.every((test) => test.status === "passed");
  const onlyRunnerCleanupFailed = tempFailure >= 0 && !otherCleanupFailure;
  if (result.code === 1 && onlyRunnerCleanupFailed && testsPassed && summary.workflowsExecuted && summary.cleanup.status === "passed") {
    summary.status = "passed";
    exitCode = 0;
  } else if (result.code === 0 && summary.cleanup.status === "passed") {
    summary.status = "passed";
  }
  await writeFile(summaryPath, JSON.stringify(summary, null, 2), "utf8");
}

await rm(cleanupTargetPath, { force: true }).catch(() => undefined);
if (result.signal && exitCode === 0) exitCode = 1;
process.exitCode = exitCode;
