import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "@playwright/test";

const clientDirectory = resolve(fileURLToPath(new URL("..", import.meta.url)));
const fixtureArgument = process.argv.indexOf("--fixture");
const fixtureRaw = fixtureArgument >= 0
  ? await readFile(process.argv[fixtureArgument + 1], "utf8")
  : null;
const deniedQueueOnly = process.argv.includes("--denied-queue-only");
const esbuildOptions = {
  absWorkingDir: clientDirectory,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  write: false,
};
const [proofBundle, workerBundle] = await Promise.all([
  build({
    ...esbuildOptions,
    entryPoints: [resolve(clientDirectory, "e2e/content-database-recovery-entry.ts")],
  }),
  build({
    ...esbuildOptions,
    entryPoints: [resolve(clientDirectory, "src/utils/contentDatabaseRecovery.worker.ts")],
  }),
]);
const proofJavaScript = proofBundle.outputFiles[0].text;
const workerJavaScript = workerBundle.outputFiles[0].text;

const server = createServer((request, response) => {
  if (request.url === "/private-fixture.json" && fixtureRaw) {
    response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    response.end(fixtureRaw);
    return;
  }
  if (request.url === "/proof.js") {
    response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
    response.end(proofJavaScript);
    return;
  }
  if (request.url === "/contentDatabaseRecovery.worker.ts") {
    response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
    response.end(workerJavaScript);
    return;
  }
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end("<!doctype html><html><head><meta charset=\"utf-8\"></head><body><script type=\"module\" src=\"/proof.js\"></script></body></html>");
});

let browser;
try {
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(180_000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(`http://127.0.0.1:${address.port}`);
  await page.waitForFunction(() => typeof window.runContentDatabaseRecoveryProof === "function");
  if (deniedQueueOnly) {
    await page.waitForFunction(() => typeof window.runDeniedQueueReplacementProof === "function");
    const result = await page.evaluate(() => window.runDeniedQueueReplacementProof());
    assert.deepEqual(pageErrors, [], "Chromium reported an uncaught browser error");
    console.log(JSON.stringify({
      runtime: "Chromium + PouchDB 9 IndexedDB",
      deniedQueueReplacement: result,
    }, null, 2));
  } else {
    assert.equal(await page.evaluate(() => window.probeRecoveryLock("shared")), true);
    const sharedContext = await context.newPage();
    await sharedContext.goto(`http://127.0.0.1:${address.port}`);
    await sharedContext.waitForFunction(() => typeof window.probeRecoveryLock === "function");
    assert.equal(await sharedContext.evaluate(() => window.probeRecoveryLock("exclusive")), false,
      "a second context sharing IndexedDB acquired the exclusive recovery lock");
    await page.evaluate(() => window.releaseRecoveryLock());
    assert.equal(await sharedContext.evaluate(() => window.probeRecoveryLock("exclusive")), true,
      "shared-storage recovery lock was not released");
    await sharedContext.evaluate(() => window.releaseRecoveryLock());

    assert.equal(await page.evaluate(() => window.probeRecoveryLock("shared")), true);
    const independentContext = await browser.newContext();
    const independentPage = await independentContext.newPage();
    await independentPage.goto(`http://127.0.0.1:${address.port}`);
    await independentPage.waitForFunction(() => typeof window.probeRecoveryLock === "function");
    assert.equal(await independentPage.evaluate(() => window.probeRecoveryLock("exclusive")), true,
      "an independent local replica was blocked by another profile's recovery lock");
    await independentPage.evaluate(() => window.releaseRecoveryLock());
    await independentContext.close();
    await page.evaluate(() => window.releaseRecoveryLock());
    const outcome = await page.evaluate(async () => {
      try {
        return { ok: true, result: await window.runContentDatabaseRecoveryProof() };
      } catch (error) {
        const value = error || {};
        return {
          ok: false,
          error: { name: value.name, message: value.message, status: value.status, reason: value.reason, proofStage: value.proofStage, error: value.error, stack: value.stack },
        };
      }
    });
    assert.ok(outcome.ok, `Browser recovery proof failed: ${JSON.stringify(outcome)}`);
    const safetyRegression = await page.evaluate(() => window.runRecoverySafetyRegressionProof());
    const healthRevalidation = await page.evaluate(() => window.runRecoveryHealthRevalidationProof());
    assert.deepEqual(pageErrors, [], "Chromium reported an uncaught browser error");
    const productionFixtureResult = fixtureRaw
      ? await page.evaluate(async () => {
        const fixture = await (await fetch("/private-fixture.json", { cache: "no-store" })).json();
        return window.runProductionShapedRecoveryProof(fixture);
      })
      : null;
    console.log(JSON.stringify({
      runtime: "Chromium + PouchDB 9 IndexedDB",
      localStorageCoordination: "same-profile context deferred; independent profile acquired exclusive lock",
      result: outcome.result,
      safetyRegression,
      healthRevalidation,
      productionShapedFixture: productionFixtureResult,
    }, null, 2));
  }
} finally {
  if (browser) await browser.close().catch(() => undefined);
  await new Promise((resolveClose) => server.close(resolveClose));
}
