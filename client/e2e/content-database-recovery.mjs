import assert from "node:assert/strict";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "@playwright/test";

const clientDirectory = resolve(fileURLToPath(new URL("..", import.meta.url)));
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
    entryPoints: ["e2e/content-database-recovery-entry.ts"],
    define: {
      "import.meta.env.VITE_CONTENT_DB_RECOVERY_TENANTS": '"fixture-tenant"',
    },
  }),
  build({ ...esbuildOptions, entryPoints: ["src/utils/contentDatabaseRecovery.worker.ts"] }),
]);
const proofJavaScript = proofBundle.outputFiles[0].text;
const workerJavaScript = workerBundle.outputFiles[0].text;

const server = createServer((request, response) => {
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
  assert.deepEqual(pageErrors, [], "Chromium reported an uncaught browser error");
  console.log(JSON.stringify({ runtime: "Chromium + PouchDB 9 IndexedDB", result: outcome.result }, null, 2));
} finally {
  if (browser) await browser.close().catch(() => undefined);
  await new Promise((resolveClose) => server.close(resolveClose));
}
