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
const originRoot = new URL(origin).origin;
const browser = await chromium.launch({ headless: true });

try {
  const context = await browser.newContext();
  const firstTab = await context.newPage();
  const secondTab = await context.newPage();
  firstTab.on("pageerror", (error) => console.error("Chromium page error:", error));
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

  const failedRecoveryDatabaseName = `worship-sync-browser-failed-recovery-${suffix}`;
  const failedCleanup = await firstTab.evaluate(async (name) => {
    const record = await window.localDatabaseOwnership.beginLocalDatabaseCleanup(
      name,
      "logout",
      "original-owner",
    );
    window.localDatabaseOwnership.startFailedRecoveryFinalization(name, record);
    return record;
  }, failedRecoveryDatabaseName);
  await firstTab.waitForFunction(() =>
    window.localDatabaseOwnership.failedRecoveryFinalizationStarted);

  const blockedDestruction = await secondTab.evaluate(async (name) =>
    window.localDatabaseOwnership.withExclusiveLocalDatabaseLock(name, 200, async () => {
      window.localDatabaseOwnership.destructionAttempts += 1;
      return "destroyed";
    }), failedRecoveryDatabaseName);
  assert.deepEqual(blockedDestruction, { acquired: false, reason: "timeout" });
  assert.equal(await secondTab.evaluate(() =>
    window.localDatabaseOwnership.destructionAttempts), 0,
  "a second tab must not begin destruction while failed recovery finalization is pending");
  const unrelatedLock = await secondTab.evaluate(async (name) =>
    window.localDatabaseOwnership.withExclusiveLocalDatabaseLock(name, 1_000, async () => "available"),
  `${failedRecoveryDatabaseName}-unrelated`);
  assert.deepEqual(unrelatedLock, { acquired: true, value: "available" });

  await firstTab.evaluate(() => {
    window.localDatabaseOwnership.releaseFailedRecoveryFinalization?.();
  });
  await firstTab.waitForFunction(() =>
    window.localDatabaseOwnership.failedRecoveryOutcome === false);
  assert.deepEqual(await firstTab.evaluate((name) =>
    window.localDatabaseOwnership.getPendingLocalDatabaseCleanup(name), failedRecoveryDatabaseName),
  failedCleanup);

  const retryAfterFinalization = await secondTab.evaluate(async (name) =>
    window.localDatabaseOwnership.withExclusiveLocalDatabaseLock(name, 1_000, async () => {
      const current = window.localDatabaseOwnership.getPendingLocalDatabaseCleanup(name);
      if (current?.status === "pending") {
        window.localDatabaseOwnership.nextRecoveryObservedPending = true;
        return current.status;
      }
      window.localDatabaseOwnership.destructionAttempts += 1;
      return current?.status ?? "missing";
    }), failedRecoveryDatabaseName);
  assert.deepEqual(retryAfterFinalization, { acquired: true, value: "pending" });
  assert.equal(await secondTab.evaluate(() =>
    window.localDatabaseOwnership.nextRecoveryObservedPending), true);
  assert.equal(await secondTab.evaluate(() =>
    window.localDatabaseOwnership.destructionAttempts), 0);

  const recoveryDatabaseName = `worship-sync-browser-push-${suffix}`;
  const remoteRevisions = new Map([
    ["song", new Map([["3-winner", {
      _id: "song",
      _rev: "3-winner",
      _revisions: { start: 3, ids: ["winner", "common", "root"] },
      title: "winning local revision",
    }]])],
  ]);
  const remoteBulkDocuments = [];
  const remoteRevisionsDiffRequests = [];
  const remoteChangesRequests = [];
  const unexpectedRemoteRequests = [];
  await firstTab.route(`${originRoot}/fake-couch/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const routePath = url.pathname.slice("/fake-couch/".length);
    const normalizedRoutePath = routePath.replace(/\/+$/, "");
    const responseHeaders = { "content-type": "application/json" };
    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: responseHeaders, body: "" });
      return;
    }
    if (request.method() === "GET" && !normalizedRoutePath.includes("/")) {
      await route.fulfill({
        status: 200,
        headers: responseHeaders,
        body: JSON.stringify({
          db_name: normalizedRoutePath,
          doc_count: 1,
          update_seq: 1,
          uuid: "local-recovery-fixture",
        }),
      });
      return;
    }
    if (request.method() === "PUT" && !normalizedRoutePath.includes("/")) {
      await route.fulfill({ status: 201, headers: responseHeaders, body: JSON.stringify({ ok: true }) });
      return;
    }
    if (request.method() === "GET" && normalizedRoutePath.endsWith("/_session")) {
      await route.fulfill({
        status: 200,
        headers: responseHeaders,
        body: JSON.stringify({ ok: true, userCtx: { name: "fixture", roles: [] } }),
      });
      return;
    }
    if (request.method() === "POST" && normalizedRoutePath.endsWith("/_revs_diff")) {
      const body = request.postDataJSON();
      remoteRevisionsDiffRequests.push(body);
      const diff = {};
      for (const [id, revisions] of Object.entries(body)) {
        const known = remoteRevisions.get(id) ?? new Map();
        const missing = (Array.isArray(revisions) ? revisions : [])
          .map((entry) => typeof entry === "string" ? entry : entry?.rev)
          .filter((rev) => typeof rev === "string" && !known.has(rev));
        if (missing.length) diff[id] = { missing, possible_ancestors: [] };
      }
      await route.fulfill({ status: 200, headers: responseHeaders, body: JSON.stringify(diff) });
      return;
    }
    if (request.method() === "POST" && normalizedRoutePath.endsWith("/_bulk_docs")) {
      const body = request.postDataJSON();
      const documents = Array.isArray(body?.docs) ? body.docs : [];
      remoteBulkDocuments.push(...documents);
      const rows = documents.map((doc) => {
        const revisions = remoteRevisions.get(doc._id) ?? new Map();
        revisions.set(doc._rev, structuredClone(doc));
        remoteRevisions.set(doc._id, revisions);
        return { ok: true, id: doc._id, rev: doc._rev };
      });
      await route.fulfill({ status: 201, headers: responseHeaders, body: JSON.stringify(rows) });
      return;
    }
    if (normalizedRoutePath.endsWith("/_changes")) {
      remoteChangesRequests.push({ method: request.method(), path: normalizedRoutePath });
      await route.fulfill({
        status: 200,
        headers: responseHeaders,
        body: JSON.stringify({ results: [], last_seq: 1, pending: 0 }),
      });
      return;
    }
    unexpectedRemoteRequests.push({ method: request.method(), path: normalizedRoutePath });
    await route.fulfill({
      status: 404,
      headers: responseHeaders,
      body: JSON.stringify({ error: "not_found", reason: "Unexpected fixture request" }),
    });
  });
  const realRecovery = await firstTab.evaluate(({ localName, remoteUrl }) =>
    window.localDatabaseOwnership.runAbandonedPushFixture(localName, remoteUrl), {
    localName: recoveryDatabaseName,
    remoteUrl: `${originRoot}/fake-couch/${recoveryDatabaseName}`,
  });
  assert.equal(realRecovery.result.status, "complete", JSON.stringify({
    failure: realRecovery.failure,
    unexpectedRemoteRequests,
    revisionsDiffCalls: remoteRevisionsDiffRequests.length,
    bulkDocumentCount: remoteBulkDocuments.length,
  }));
  assert.equal(realRecovery.result.doc_write_failures, 0);
  assert.equal(realRecovery.retryResult.status, "complete");
  assert.equal(realRecovery.retryResult.docs_written, 0, "an interrupted retry must skip remote revisions already present");
  assert.equal(realRecovery.retryResult.doc_write_failures, 0);
  assert.equal(realRecovery.localLeaves.length, 2, "both local conflicting leaves must remain present");
  assert.deepEqual(new Set(realRecovery.localLeaves.map(({ rev }) => rev)), new Set(["3-winner", "3-losing"]));
  assert.deepEqual(new Set(realRecovery.localLeaves.map(({ title }) => title)), new Set([
    "winning local revision",
    "conflicting local revision",
  ]));
  assert.equal(remoteRevisions.get("song")?.size, 2, "the existing winner and missing conflict leaf must both be preserved remotely");
  assert.equal(remoteRevisions.get("unsynced-local-edit")?.get("1-local")?.title, "saved before recovery");
  assert.equal(remoteRevisions.has("media"), false, "the existing media exclusion must remain in force");
  assert.equal(remoteChangesRequests.length, 0, "push-only recovery must not pull remote database contents");
  assert.equal(remoteRevisionsDiffRequests.length, 2, "checkpoint-free retries must recheck local leaves with revs_diff");
  assert.deepEqual(unexpectedRemoteRequests, []);
  assert.equal(remoteBulkDocuments.some((doc) => doc._id === "song" && doc._rev === "3-losing"), true);
  assert.equal(remoteBulkDocuments.find((doc) => doc._id === "song" && doc._rev === "3-losing")?._revisions?.ids?.[1], "common");
  await context.close();
  console.log("PASS Chromium Web Locks plus real IndexedDB PouchDB push recovery, conflict leaves, and retry verification");
} finally {
  await browser.close();
  await server.close();
}
