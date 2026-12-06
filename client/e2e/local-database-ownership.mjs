import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { build, preview } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const root = process.cwd();
const outDir = resolve(root, "node_modules/.cache/local-database-ownership-build");
const viteOptions = {
  configFile: false,
  root,
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: {
      input: resolve(root, "e2e/local-database-ownership-fixture.html"),
    },
  },
};

await build(viteOptions);
const server = await preview({
  ...viteOptions,
  preview: { host: "127.0.0.1", port: 0 },
});
const address = server.httpServer.address();
if (!address || typeof address === "string") throw new Error("Vite preview did not bind an HTTP port");
const origin = `http://127.0.0.1:${address.port}/e2e/local-database-ownership-fixture.html`;
const browser = await chromium.launch({ headless: true });

try {
  const context = await browser.newContext();
  const firstTab = await context.newPage();
  const secondTab = await context.newPage();
  await Promise.all([firstTab.goto(origin), secondTab.goto(origin)]);
  const browserLocksAvailable = await firstTab.evaluate(() => Boolean(navigator.locks));
  assert.equal(browserLocksAvailable, true, "Chromium localhost must expose Web Locks in a secure context");

  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const concurrentName = `worship-sync-browser-concurrent-${suffix}`;
  const [firstRecord, secondRecord] = await Promise.all([
    firstTab.evaluate(async (databaseName) => window.localDatabaseOwnership.beginLocalDatabaseCleanup(
      databaseName,
      "logout",
      "owner-one",
    ), concurrentName),
    secondTab.evaluate(async (databaseName) => window.localDatabaseOwnership.beginLocalDatabaseCleanup(
      databaseName,
      "permission-change",
      "owner-two",
    ), concurrentName),
  ]);
  assert.equal(firstRecord.token, secondRecord.token, "simultaneous tabs must converge on one cleanup token");
  assert.equal(firstRecord.ownerKey, secondRecord.ownerKey, "the first registered cleanup owner must be retained");
  assert.equal(await firstTab.evaluate((databaseName) => {
    const pending = window.localDatabaseOwnership.getPendingLocalDatabaseCleanup(databaseName);
    if (!pending) throw new Error("The cleanup token disappeared before it was finished");
    return window.localDatabaseOwnership.finishLocalDatabaseCleanup(pending);
  }, concurrentName), true);

  const databaseName = `worship-sync-browser-handoff-${suffix}`;
  await firstTab.evaluate((name) => window.localDatabaseOwnership.holdLease(name), databaseName);
  const cleanup = await secondTab.evaluate((name) =>
    window.localDatabaseOwnership.beginLocalDatabaseCleanup(name, "logout", "original-owner"), databaseName);
  const blockedReason = await secondTab.evaluate(async (name) => {
    try {
      const lease = await window.localDatabaseOwnership.acquireLocalDatabaseUseLease(name);
      lease.release();
      return null;
    } catch (error) {
      return error?.reason ?? "unknown";
    }
  }, databaseName);
  assert.equal(blockedReason, "cleanup-pending");

  let exclusiveSettled = false;
  const exclusive = secondTab.evaluate(async ({ name, record }) =>
    window.localDatabaseOwnership.withExclusiveLocalDatabaseLock(name, 2_000, async () => {
      const ready = await window.localDatabaseOwnership.markLocalDatabaseCleanupReady(record);
      const finished = window.localDatabaseOwnership.finishLocalDatabaseCleanupUnderExclusiveLock(record);
      window.localDatabaseOwnership.cleanupFinishedWhileExclusive = true;
      await new Promise((resolveRelease) => {
        window.localDatabaseOwnership.releaseExclusive = () => resolveRelease();
      });
      return { ready, finished };
    }), { name: databaseName, record: cleanup })
    .then((result) => {
      exclusiveSettled = true;
      return result;
    });
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  assert.equal(exclusiveSettled, false, "exclusive cleanup must wait for the other tab's shared lease");
  await firstTab.evaluate((name) => window.localDatabaseOwnership.releaseLease(name), databaseName);
  await secondTab.waitForFunction(() => window.localDatabaseOwnership.cleanupFinishedWhileExclusive);
  let successorSettled = false;
  const successor = firstTab.evaluate(async (name) => {
    const lease = await window.localDatabaseOwnership.acquireLocalDatabaseUseLease(name);
    lease.release();
    return true;
  }, databaseName).then((value) => {
    successorSettled = true;
    return value;
  });
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  assert.equal(successorSettled, false, "successor admission must wait for exclusive cleanup to release the database lock");
  await secondTab.evaluate(() => window.localDatabaseOwnership.releaseExclusive?.());
  const result = await exclusive;
  assert.deepEqual(result, {
    acquired: true,
    value: { ready: true, finished: true },
  });
  assert.equal(await secondTab.evaluate((name) =>
    window.localDatabaseOwnership.getPendingLocalDatabaseCleanup(name), databaseName), null);
  assert.equal(await successor, true);
  await context.close();
  console.log("PASS real Chromium multi-page Web Locks, cleanup-token convergence, lease retirement, and successor admission");
} finally {
  await browser.close();
  await server.close();
}
