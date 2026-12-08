// Run manually against an expendable loopback CouchDB, or use
// BENCH_LOCAL_FIXTURE=1 to serve a read-only local export over a CouchDB-style
// HTTP fixture into one disposable browser IndexedDB target.
// No application imports this file.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { chromium } from "playwright";
import { build } from "esbuild";

const localFixtureMode = process.env.BENCH_LOCAL_FIXTURE === "1";
const origin = new URL(process.env.BENCH_COUCH_URL || "http://127.0.0.1:15984");
if (!localFixtureMode) {
  assert.equal(origin.hostname, "127.0.0.1");
  assert.equal(origin.pathname, "/");
}
const password = process.env.BENCH_COUCH_PASSWORD || "";
if (!localFixtureMode) assert.ok(password, "Set BENCH_COUCH_PASSWORD for the disposable loopback server.");
const auth = "Basic " + Buffer.from(`benchmark:${password}`).toString("base64");
const database = "credits-benchmark-" + randomUUID();
let databaseUrl = new URL(database, origin).href;
const request = async (path, method = "GET", body) => {
  const response = await fetch(databaseUrl + path, {
    method, redirect: "error", headers: { Authorization: auth, Accept: "application/json", "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.ok(response.ok, `CouchDB ${method} failed (${response.status})`);
  return response.json();
};

// An optional local JSON array of open_revs=all&revs=true rows reproduces the exact tree.
// Otherwise use a deterministic synthetic fan-out with the reported leaf count and depth.
const hash = (value) => createHash("sha256").update(value).digest("hex");
function syntheticFixture() {
  return Array.from({ length: 175 }, (_, leaf) => {
    const ids = Array.from({ length: 1000 }, (_, depth) =>
      hash(`${depth < 750 ? leaf : "common"}/${depth}`).slice(0, 32));
    return { _id: "credits", _rev: "1000-" + ids[0], _revisions: { start: 1000, ids },
      docType: "credits", creditIds: ["one", "two", String(leaf)] };
  });
}
const fixtureDocs = process.argv[2]
  ? JSON.parse(await readFile(process.argv[2], "utf8")).map(row => row.ok ?? row)
  : syntheticFixture();
const ordinaryFixture = () => Array.from({ length: 150 }, (_, index) => {
  const ids = Array.from({ length: 5 }, (_, depth) => hash(`ordinary/${index}/${depth}`).slice(0, 32));
  return {
    _id: `ordinary-fixture-${index}`,
    _rev: `5-${ids[0]}`,
    _revisions: { start: 5, ids },
    docType: "song",
    title: `Ordinary fixture ${index}`,
  };
});
const workload = process.env.BENCH_WORKLOAD || "complex";
assert.ok(["complex", "ordinary", "mixed"].includes(workload), "BENCH_WORKLOAD must be complex, ordinary, or mixed.");
const scenario = process.env.BENCH_SCENARIO || "fresh";
assert.ok(["fresh", "established-catchup", "established-live", "established-reconnect", "established-interrupted"].includes(scenario),
  "BENCH_SCENARIO must be fresh or an established-* lifecycle.");
const writeLimits = (process.env.BENCH_WRITE_LIMITS || "0,1,2,4,8")
  .split(",")
  .map(value => Number(value.trim()));
assert.ok(writeLimits.length > 0 && writeLimits.every(value => Number.isSafeInteger(value) && value >= 0),
  "BENCH_WRITE_LIMITS must be a comma-separated list of nonnegative integers.");
const interruptWriteLimit = Number(process.env.BENCH_INTERRUPT_LIMIT || "4");
assert.ok(Number.isSafeInteger(interruptWriteLimit) && interruptWriteLimit > 0);
const docs = workload === "ordinary"
  ? ordinaryFixture()
  : workload === "mixed" ? [...fixtureDocs, ...ordinaryFixture()] : fixtureDocs;
const ids = [...new Set(docs.map(doc => doc._id))];
const id = workload === "ordinary" ? docs[0]._id : fixtureDocs[0]._id;
assert.ok(docs.length > 0 && docs.every(doc => doc._id && doc._revisions));
const docPath = "/" + encodeURIComponent(id);
const docsByIdRevision = new Map(docs.map(doc => [`${doc._id}::${doc._rev}`, doc]));
const chooseWinner = (revisions) => revisions.reduce((winner, doc) => {
  if (!winner) return doc;
  const generation = Number(doc._rev.split("-", 1)[0]);
  const winnerGeneration = Number(winner._rev.split("-", 1)[0]);
  if (Boolean(winner._deleted) !== Boolean(doc._deleted)) return winner._deleted ? doc : winner;
  if (generation !== winnerGeneration) return generation > winnerGeneration ? doc : winner;
  return doc._rev.slice(doc._rev.indexOf("-") + 1) > winner._rev.slice(winner._rev.indexOf("-") + 1) ? doc : winner;
}, null);
const revisionMetrics = docs.reduce((metrics, doc) => {
  metrics.leafRevisions += 1;
  metrics.maxHistoryDepth = Math.max(metrics.maxHistoryDepth, doc._revisions.ids.length);
  metrics.metadataComplexity += doc._revisions.ids.length;
  metrics.leavesPerDocument.set(doc._id, (metrics.leavesPerDocument.get(doc._id) ?? 0) + 1);
  return metrics;
}, { leafRevisions: 0, maxHistoryDepth: 0, metadataComplexity: 0, leavesPerDocument: new Map() });
const maxLeavesPerDocument = Math.max(...revisionMetrics.leavesPerDocument.values());

// Time the installed adapter's metadata codecs (including its stack-safe fallback).
// Only this in-memory benchmark bundle is instrumented.
const requireClient = createRequire(new URL("../../client/package.json", import.meta.url));
const clientDirectory = dirname(fileURLToPath(new URL("../../client/package.json", import.meta.url)));
const clientNodeModules = join(clientDirectory, "node_modules");
const entry = requireClient.resolve("pouchdb-browser/lib/index.js");
const resolveClientModules = {
  name: "resolve-client-modules",
  setup(build) {
    build.onLoad({ filter: /pouchdb-browser[\\/]lib[\\/]index\.js$/ }, () => ({
      contents: source,
      loader: "js",
      resolveDir: dirname(entry),
    }));
    build.onResolve({ filter: /.*/ }, args => {
      try {
        if (args.path.startsWith(".")) {
          return { path: resolve(args.resolveDir, args.path) };
        }
        if (args.path === "uuid") {
          return { path: join(clientNodeModules, "uuid", "dist", "esm-browser", "index.js") };
        }
        return { path: requireClient.resolve(args.path === "events" ? "events/" : args.path) };
      } catch {
        return null;
      }
    });
  },
};
let source = await readFile(entry, "utf8");
for (const codec of ["safeJsonParse", "safeJsonStringify"]) {
  const signature = "function " + codec + "(";
  assert.ok(source.includes(signature));
  source = source.replace(signature, `function ${codec}(value) {
    const start = performance.now();
    try { return original${codec}(value); }
    finally { window.measureCodec?.("${codec}", performance.now() - start); }
  }
  function original${codec}(`);
}
const bundle = (await build({ entryPoints: [entry], absWorkingDir: clientDirectory, bundle: true, write: false,
  platform: "browser", globalName: "PouchDB", define: {global: "globalThis"},
  plugins: [resolveClientModules] })).outputFiles[0].text;
const revisionEntry = fileURLToPath(new URL("../../client/src/utils/revisionReplication.ts", import.meta.url));
const revisionSource = await readFile(revisionEntry, "utf8");
const revisionBundle = (await build({ stdin: { contents: revisionSource, resolveDir: dirname(revisionEntry),
  sourcefile: "revisionReplication.ts", loader: "ts" }, bundle: true, write: false,
  platform: "browser", format: "iife", globalName: "RevisionReplication" })).outputFiles[0].text;

// Outside the measured interval, compare all leaf application bodies and ancestry with the fixture.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}
async function measure(browser, label, writeLimit = 0, interruptOnce = false) {
  const context = await browser.newContext(localFixtureMode ? {} : { extraHTTPHeaders: { Authorization: auth } });
  if (!localFixtureMode) {
    await context.route("**/*", route => new URL(route.request().url()).origin === origin.origin
      ? route.continue() : route.abort());
  } else {
    const checkpoints = new Map();
    const winner = chooseWinner(docs.filter(doc => doc._id === id));
    const changes = ids.map((documentId, index) => ({
      seq: index + 1,
      id: documentId,
      changes: docs.filter(doc => doc._id === documentId).map(doc => ({ rev: doc._rev })),
    }));
    await context.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin.origin) return route.abort();
      if (url.pathname === "/") {
        return route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><html><body></body></html>" });
      }
      const suffix = url.pathname.slice(url.pathname.indexOf(database) + database.length + 1);
      const method = route.request().method();
      const json = (body, status = 200) => route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
      if (!suffix || suffix === "/") {
        return json({ db_name: database, doc_count: ids.length, update_seq: ids.length, uuid: "local-fixture", compact_running: false });
      }
      if (suffix.startsWith("_changes")) {
        const since = Number(url.searchParams.get("since") || "0");
        const limit = Number(url.searchParams.get("limit") || String(changes.length));
        return json({
          results: changes.filter(change => change.seq > since).slice(0, limit),
          last_seq: ids.length,
          pending: 0,
        });
      }
      if (suffix === "_revs_diff" && method === "POST") {
        const requested = await route.request().postDataJSON();
        return json(Object.fromEntries(Object.entries(requested).map(([documentId, revs]) => [
          documentId,
          { missing: revs },
        ])));
      }
      if (suffix.startsWith("_bulk_get") && method === "POST") {
        const requested = await route.request().postDataJSON();
        return json({ results: requested.docs.map(request => ({
          id: request.id,
          docs: [{ ok: docsByIdRevision.get(`${request.id}::${request.rev}`) }],
        })) });
      }
      if (suffix.startsWith("_local/")) {
        const localId = decodeURIComponent(suffix.slice("_local/".length));
        if (method === "GET") {
          return checkpoints.has(localId)
            ? json(checkpoints.get(localId))
            : json({ error: "not_found", reason: "missing" }, 404);
        }
        if (method === "PUT") {
          const body = await route.request().postDataJSON();
          const stored = { ...body, _rev: `0-${checkpoints.size + 1}` };
          checkpoints.set(localId, stored);
          return json({ ok: true, id: body._id, rev: stored._rev }, 201);
        }
      }
      if (method === "GET") {
        const documentId = decodeURIComponent(suffix.split("?", 1)[0]);
        const sourceBody = documentId === id
          ? winner
          : docs.find(doc => doc._id === documentId);
        if (!sourceBody) return json({ error: "not_found", reason: "missing" }, 404);
        const body = { ...sourceBody };
        delete body._revisions;
        return json(body);
      }
      return json({ error: "not_found", reason: "unsupported local fixture request" }, 404);
    });
  }
  try {
    const page = await context.newPage();
    await page.goto(origin.href);
    await page.addScriptTag({ content: bundle });
    await page.addScriptTag({ content: revisionBundle });
    const result = await page.evaluate(async ({ databaseUrl, writeLimit, interruptOnce, id, ids }) => {
      const target = new PouchDB("fresh");
      const remote = new PouchDB(databaseUrl);
      const options = { batch_size: 150, batches_limit: 15, selector: { _id: { $ne: "media" } } };
      const pull = () => remote.replicate.to(target, options);
      let failNext = interruptOnce;
      const metrics = { peakMiB: 0, safeJsonParse: 0, safeJsonStringify: 0, writeTransactions: 0,
        maxWriteTransactionSize: 0, boundedTransactions: 0, boundedRevisionWrites: 0 };
      const bulkDocs = target.bulkDocs.bind(target);
      target.bulkDocs = async (...args) => {
        const rows = await bulkDocs(...args);
        metrics.writeTransactions += 1;
        const request = args[0];
        const documents = Array.isArray(request) ? request : request?.docs;
        metrics.maxWriteTransactionSize = Math.max(metrics.maxWriteTransactionSize,
          Array.isArray(documents) ? documents.length : 0);
        if (failNext) { failNext = false; throw Error("injected after first committed chunk"); }
        return rows;
      };
      const boundedWriter = writeLimit
        ? RevisionReplication.installBoundedRevisionWrites(target, {
          writeLimit,
          onTransaction: (_token, transaction) => {
            if (!transaction.bounded) return;
            metrics.boundedTransactions += 1;
            metrics.boundedRevisionWrites += transaction.documentCount;
          },
        })
        : null;
      const sample = () => {
        metrics.peakMiB = Math.max(metrics.peakMiB, performance.memory.usedJSHeapSize / 1048576);
      };
      window.measureCodec = (name, ms) => { metrics[name] += ms; sample(); };
      sample();
      const timer = setInterval(sample, 25);
      const start = performance.now();
      if (interruptOnce) {
        let failed = false;
        try { await pull(); } catch (err) {
          if (!String(err).includes("injected after first committed chunk")) throw err;
          failed = true;
        }
        if (!failed) throw Error("interruption did not occur");
      }
      const run = await pull();
      const durationMs = performance.now() - start;
      sample();
      clearInterval(timer);
      delete window.measureCodec;
      const warmStart = performance.now();
      const warm = await pull();
      const warmMs = performance.now() - warmStart;
      boundedWriter?.restore();
      const winner = await target.get(id);
      const winners = await Promise.all(ids.map(async docId => [docId, await target.get(docId)]));
      const sourceWinners = await Promise.all(ids.map(async docId => [docId, await remote.get(docId)]));
      const sourceInfo = await remote.info();
      const open = indexedDB.open("_pouch_fresh");
      const readResult = req => new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const raw = await readResult(open);
      const tx = raw.transaction(["document-store", "by-sequence"]);
      const [documentMetadata, records] = await Promise.all([
        readResult(tx.objectStore("document-store").getAll()), readResult(tx.objectStore("by-sequence").getAll()),
      ]);
      const trees = new Map(documentMetadata.map(row => [row.id, JSON.parse(row.data).rev_tree]));
      const treeBytes = [...trees.values()].reduce((bytes, tree) => bytes + new Blob([JSON.stringify(tree)]).size, 0);
      const stack = [...trees.entries()].flatMap(([docId, tree]) => tree.map(root => ({ docId, node: root.ids, pos: root.pos, parent: null })));
      const paths = {};
      let nodes = 0;
      while (stack.length) {
        const current = stack.pop();
        nodes++;
        const [rev, , children] = current.node;
        if (children.length === 0) {
          const ids = [];
          for (let item = current; item && ids.length < 1000; item = item.parent) ids.push(item.node[0]);
          paths[`${current.docId}::${current.pos}-${rev}`] = { start: current.pos, ids };
        }
        children.forEach(node => stack.push({ docId: current.docId, node, pos: current.pos + 1, parent: current }));
      }
      raw.close();
      const leaves = records.map(({ _doc_id_rev, ...body }) => {
        const separator = _doc_id_rev.lastIndexOf("::");
        const docId = _doc_id_rev.slice(0, separator);
        const rev = _doc_id_rev.slice(separator + 2);
        return { ...body, _id: docId, _rev: rev, _revisions: paths[_doc_id_rev] };
      });
      return { ...metrics, durationMs, warmMs, nodes, treeBytes, winner, winners, sourceWinners, leaves,
        docsWritten: run.docs_written, failures: run.doc_write_failures, warmWrites: warm.docs_written,
        lastSeq: run.last_seq, warmSeq: warm.last_seq, sourceSeq: sourceInfo.update_seq, adapter: target.type() };
    }, { databaseUrl, writeLimit, interruptOnce, id, ids });
    const expected = localFixtureMode
      ? docs
      : (await Promise.all(ids.map(docId => request(
        "/" + encodeURIComponent(docId) + "?open_revs=all&revs=true",
      )))).flat().map(row => row.ok);
    const sorted = values => values.map(canonical).sort((a, b) => `${a._id}::${a._rev}`.localeCompare(`${b._id}::${b._rev}`));
    if (!isDeepStrictEqual(sorted(result.leaves), sorted(expected))) {
      throw new Error("Replicated leaf bodies or revision histories differ from the saved fixture.");
    }
    if (localFixtureMode) {
      if (!isDeepStrictEqual(result.winners, result.sourceWinners)) {
        throw new Error("Replicated winning revisions differ from the saved fixture winner selection.");
      }
    } else if (!isDeepStrictEqual(result.winner, await request(docPath))) {
      throw new Error("Replicated winning revision differs from the CouchDB source.");
    }
    assert.equal(result.adapter, "idb");
    assert.equal(result.failures, 0);
    assert.equal(result.warmWrites, 0);
    assert.deepEqual(result.lastSeq, result.warmSeq);
    assert.deepEqual(result.lastSeq, result.sourceSeq);
    const { leaves, winner, winners, sourceWinners, lastSeq, warmSeq, sourceSeq, ...stats } = result;
    console.log(JSON.stringify({ label, workload, ...stats, leaves: leaves.length,
      tombstones: leaves.filter(doc => doc._deleted).length, allBodiesAndPathsVerified: true }));
    return stats;
  } finally { await context.close(); }
}

function resolveConflictsWithDeletionRevisions(documents, revisionLimit = 20) {
  const grouped = new Map();
  for (const document of documents) {
    const group = grouped.get(document._id) ?? [];
    group.push(document);
    grouped.set(document._id, group);
  }
  const resolved = [];
  let deletedConflictCount = 0;
  for (const [documentId, revisions] of grouped) {
    const winner = chooseWinner(revisions.filter(document => !document._deleted));
    if (!winner) {
      resolved.push(...revisions);
      continue;
    }
    resolved.push(winner);
    for (const losingRevision of revisions) {
      if (losingRevision === winner) continue;
      const previousHash = losingRevision._rev.slice(losingRevision._rev.indexOf("-") + 1);
      const nextGeneration = Number(losingRevision._rev.split("-", 1)[0]) + 1;
      const nextHash = hash(`conflict-resolution/${documentId}/${losingRevision._rev}`).slice(0, 32);
      const ancestry = [nextHash, ...losingRevision._revisions.ids].slice(0, revisionLimit);
      assert.equal(ancestry[1], previousHash, "A conflict tombstone must descend from the deleted leaf.");
      resolved.push({
        _id: documentId,
        _rev: `${nextGeneration}-${nextHash}`,
        _deleted: true,
        _revisions: { start: nextGeneration, ids: ancestry },
      });
      deletedConflictCount += 1;
    }
  }
  return { documents: resolved, deletedConflictCount, revisionLimit };
}

async function measureEstablished(browser, label, writeLimit = 0) {
  const context = await browser.newContext();
  const checkpoints = new Map();
  const sourceDocsByRevision = new Map();
  const sourceKnownRevisions = new Set();
  const feedWaiters = new Set();
  let sourceDocuments = docs;
  let feedRows = [];
  let sourceSequence = 0;
  const requestCounts = { changesRequests: 0, changeFeedRows: 0, remoteRevsDiffRequests: 0,
    bulkGetRequests: 0, revisionBodiesServed: 0 };
  let liveResolutionPending = false;
  const applyRemoteResolution = () => {
    sourceDocuments = resolvedFixture.documents;
    rebuildRevisionIndex();
    appendChange(id);
  };
  const rebuildRevisionIndex = () => {
    sourceDocsByRevision.clear();
    sourceKnownRevisions.clear();
    for (const document of sourceDocuments) {
      sourceDocsByRevision.set(`${document._id}::${document._rev}`, document);
      sourceKnownRevisions.add(`${document._id}::${document._rev}`);
      const ancestry = document._revisions;
      if (Array.isArray(ancestry?.ids) && Number.isSafeInteger(ancestry.start)) {
        ancestry.ids.forEach((revisionHash, index) => {
          const generation = ancestry.start - index;
          if (generation > 0 && typeof revisionHash === "string") {
            sourceKnownRevisions.add(`${document._id}::${generation}-${revisionHash}`);
          }
        });
      }
    }
  };
  const changesForDocument = documentId => sourceDocuments
    .filter(document => document._id === documentId)
    .map(document => ({ rev: document._rev }));
  const appendChange = documentId => {
    sourceSequence += 1;
    feedRows.push({ seq: sourceSequence, id: documentId, changes: changesForDocument(documentId) });
    for (const wake of feedWaiters) wake();
  };
  const waitForFeedChange = since => new Promise(resolve => {
    let settled = false;
    const finish = () => {
      if (settled || sourceSequence <= since) return;
      settled = true;
      clearTimeout(timeout);
      feedWaiters.delete(finish);
      resolve();
    };
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      feedWaiters.delete(finish);
      resolve();
    }, 2_000);
    feedWaiters.add(finish);
    finish();
  });
  for (const documentId of ids) appendChange(documentId);
  rebuildRevisionIndex();
  const compactedHistoryLimit = Number(process.env.BENCH_REMOTE_REVS_LIMIT || "20");
  assert.ok(Number.isSafeInteger(compactedHistoryLimit) && compactedHistoryLimit > 0);
  const resolvedFixture = resolveConflictsWithDeletionRevisions(docs, compactedHistoryLimit);
  const incomingMethod = scenario === "established-live" ? "live" : "pull";
  const replicationOptions = {
    batch_size: Number(process.env.BENCH_BATCH_SIZE || "150"),
    batches_limit: Number(process.env.BENCH_BATCHES_LIMIT || "15"),
    selector: { _id: { $ne: "media" } },
  };
  const localEditId = "benchmark-unsynchronized-local-edit";
  const offlineEdit = {
    _id: localEditId,
    docType: "song",
    title: "Preserved offline edit",
    lyrics: ["local-only benchmark content"],
  };

  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin.origin) return route.abort();
    if (url.pathname === "/") {
      return route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><html><body></body></html>" });
    }
    const marker = url.pathname.indexOf(database);
    if (marker < 0) return route.fulfill({ status: 404, body: "missing database" });
    const suffix = url.pathname.slice(marker + database.length + 1);
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (!suffix || suffix === "/") {
      return json({ db_name: database, doc_count: new Set(sourceDocuments.map(document => document._id)).size,
        update_seq: sourceSequence, uuid: "established-lifecycle-fixture", compact_running: false });
    }
    if (suffix.startsWith("_changes")) {
      requestCounts.changesRequests += 1;
      const sinceText = url.searchParams.get("since") || "0";
      const since = Number(sinceText === "now" ? sourceSequence : sinceText);
      if (liveResolutionPending) {
        liveResolutionPending = false;
        applyRemoteResolution();
      }
      const limit = Number(url.searchParams.get("limit") || String(feedRows.length));
      let results = feedRows.filter(change => change.seq > since).slice(0, limit);
      if (scenario === "established-live" && url.searchParams.get("feed") === "longpoll" && results.length === 0) {
        await waitForFeedChange(since);
        results = feedRows.filter(change => change.seq > since).slice(0, limit);
      }
      requestCounts.changeFeedRows += results.length;
      const lastSeq = results.at(-1)?.seq ?? since;
      return json({ results, last_seq: lastSeq, pending: Math.max(0, sourceSequence - lastSeq) });
    }
    if (suffix === "_revs_diff" && method === "POST") {
      requestCounts.remoteRevsDiffRequests += 1;
      const requested = await route.request().postDataJSON();
      const diff = {};
      for (const [documentId, revisions] of Object.entries(requested)) {
        const missing = revisions.filter(revision => !sourceKnownRevisions.has(`${documentId}::${revision}`));
        if (missing.length) diff[documentId] = { missing };
      }
      return json(diff);
    }
    if (suffix.startsWith("_bulk_get") && method === "POST") {
      requestCounts.bulkGetRequests += 1;
      const requested = await route.request().postDataJSON();
      requestCounts.revisionBodiesServed += requested.docs.length;
      return json({ results: requested.docs.map(request => {
        const document = sourceDocsByRevision.get(`${request.id}::${request.rev}`);
        return { id: request.id, docs: [document ? { ok: document } : { missing: request.rev }] };
      }) });
    }
    if (suffix.startsWith("_local/")) {
      const localId = decodeURIComponent(suffix.slice("_local/".length));
      if (method === "GET") return checkpoints.has(localId)
        ? json(checkpoints.get(localId))
        : json({ error: "not_found", reason: "missing" }, 404);
      if (method === "PUT") {
        const body = await route.request().postDataJSON();
        const stored = { ...body, _rev: `0-${checkpoints.size + 1}` };
        checkpoints.set(localId, stored);
        return json({ ok: true, id: body._id, rev: stored._rev }, 201);
      }
    }
    if (suffix === "_bulk_docs" && method === "POST") {
      const body = await route.request().postDataJSON();
      const pushedDocs = Array.isArray(body) ? body : body.docs;
      const response = [];
      for (const document of pushedDocs ?? []) {
        const parentHash = document._revisions?.ids?.[1];
        const parentGeneration = Number(document._revisions?.start) - 1;
        const parentRevision = parentHash && parentGeneration > 0 ? `${parentGeneration}-${parentHash}` : null;
        sourceDocuments = sourceDocuments.filter(candidate => candidate._id !== document._id || candidate._rev !== parentRevision);
        if (!sourceDocsByRevision.has(`${document._id}::${document._rev}`)) sourceDocuments.push(document);
        rebuildRevisionIndex();
        appendChange(document._id);
        response.push({ ok: true, id: document._id, rev: document._rev });
      }
      return json(response);
    }
    if (method === "GET") {
      const documentId = decodeURIComponent(suffix.split("?", 1)[0]);
      const current = sourceDocuments.filter(document => document._id === documentId && !document._deleted);
      const winner = chooseWinner(current);
      return winner ? json(winner) : json({ error: "not_found", reason: "missing" }, 404);
    }
    return json({ error: "not_found", reason: "unsupported fixture request" }, 404);
  });

  try {
    const page = await context.newPage();
    await page.goto(origin.href);
    await page.addScriptTag({ content: bundle });
    await page.addScriptTag({ content: revisionBundle });
    const warmState = await page.evaluate(async ({ databaseUrl, replicationOptions, id, offlineEdit }) => {
      const target = new PouchDB("established");
      const remote = new PouchDB(databaseUrl);
      const initial = await remote.replicate.to(target, replicationOptions);
      const original = await target.get(id, { conflicts: true });
      const localEditRevision = await target.put(offlineEdit);
      return { adapter: target.type(), initialWrites: initial.docs_written, initialFailures: initial.doc_write_failures,
        initialLeaves: (original._conflicts?.length ?? 0) + 1, localEditRevision: localEditRevision.rev };
    }, { databaseUrl, replicationOptions, id, offlineEdit });
    assert.equal(warmState.adapter, "idb");
    assert.equal(warmState.initialFailures, 0);
    assert.equal(warmState.initialLeaves, docs.filter(document => document._id === id).length);
    const requestCountsBeforeReconciliation = { ...requestCounts };

    if (scenario === "established-live") liveResolutionPending = true;
    else applyRemoteResolution();
    const startingSourceSequence = sourceSequence;
    const result = await page.evaluate(async ({ databaseUrl, replicationOptions, writeLimit, scenario, incomingMethod,
      id, localEditId, offlineEdit, expectedDocuments, startingSourceSequence }) => {
      const assert = {
        equal(actual, expected, message) {
          if (actual !== expected) throw Error(message ?? `Expected ${String(actual)} to equal ${String(expected)}.`);
        },
        ok(value, message) {
          if (!value) throw Error(message ?? "Expected a truthy value.");
        },
        deepEqual(actual, expected, message) {
          if (JSON.stringify(canonical(actual)) !== JSON.stringify(canonical(expected))) throw Error(message ?? "Values did not match.");
        },
      };
      const canonical = value => {
        if (Array.isArray(value)) return value.map(canonical);
        if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
        return value;
      };
      const target = new PouchDB("established");
      const remote = new PouchDB(databaseUrl);
      let failNextTransaction = scenario === "established-interrupted";
      const metrics = { peakMiB: 0, startMiB: 0, safeJsonParse: 0, safeJsonStringify: 0,
        settledMiB: 0, longTaskCount: 0, maxLongTaskMs: 0, totalLongTaskMs: 0,
        writeTransactions: 0, maxWriteTransactionSize: 0, boundedTransactions: 0, boundedRevisionWrites: 0,
        totalWriteDurationMs: 0, maxWriteDurationMs: 0, localRevsDiffCalls: 0,
        localRevsDiffDocumentCount: 0, localRevsDiffDurationMs: 0 };
      const originalRevsDiff = target.revsDiff.bind(target);
      target.revsDiff = async (...args) => {
        const diffStartedAt = performance.now();
        const diff = await originalRevsDiff(...args);
        metrics.localRevsDiffCalls += 1;
        metrics.localRevsDiffDurationMs += performance.now() - diffStartedAt;
        metrics.localRevsDiffDocumentCount += Object.values(diff).reduce(
          (total, entry) => total + (Array.isArray(entry.missing) ? entry.missing.length : 0),
          0,
        );
        return diff;
      };
      const originalBulkDocs = target.bulkDocs.bind(target);
      target.bulkDocs = async (...args) => {
        const rows = await originalBulkDocs(...args);
        const request = args[0];
        const requestDocs = Array.isArray(request) ? request : request?.docs;
        const count = Array.isArray(requestDocs) ? requestDocs.length : 0;
        metrics.writeTransactions += 1;
        metrics.maxWriteTransactionSize = Math.max(metrics.maxWriteTransactionSize, count);
        if (failNextTransaction && count > 0) {
          failNextTransaction = false;
          throw Error("injected after a committed target write");
        }
        return rows;
      };
      const boundedWriter = writeLimit
        ? RevisionReplication.installBoundedRevisionWrites(target, {
          writeLimit,
          onTransaction: (_token, transaction) => {
            if (!transaction.bounded) return;
            metrics.boundedTransactions += 1;
            metrics.boundedRevisionWrites += transaction.documentCount;
            metrics.totalWriteDurationMs += transaction.durationMs;
            metrics.maxWriteDurationMs = Math.max(metrics.maxWriteDurationMs, transaction.durationMs);
          },
        })
        : null;
      const sample = () => {
        metrics.peakMiB = Math.max(metrics.peakMiB, performance.memory.usedJSHeapSize / 1048576);
      };
      const longTasks = new PerformanceObserver(entries => {
        for (const entry of entries.getEntries()) {
          metrics.longTaskCount += 1;
          metrics.totalLongTaskMs += entry.duration;
          metrics.maxLongTaskMs = Math.max(metrics.maxLongTaskMs, entry.duration);
        }
      });
      longTasks.observe({ type: "longtask" });
      if (window.gc) window.gc();
      metrics.startMiB = performance.memory.usedJSHeapSize / 1048576;
      window.measureCodec = (name, ms) => { metrics[name] += ms; sample(); };
      sample();
      const timer = setInterval(sample, 20);
      const startedAt = performance.now();
      let run;
      let interrupted = false;
      try {
        if (incomingMethod === "live") {
          let sawResolvedPull = false;
          const liveEventTrace = [];
          const live = target.sync(remote, { ...replicationOptions, retry: false, live: true });
          await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(Error(`live reconciliation timed out: ${JSON.stringify({
              events: liveEventTrace, metrics, peakMiB: performance.memory.usedJSHeapSize / 1048576,
            })}`)), 180_000);
            live.on("change", event => {
              const documents = event.change?.docs ?? [];
              liveEventTrace.push({ type: "change", direction: event.direction, documentCount: documents.length,
                deletedCount: documents.filter(document => document._deleted).length });
              if (event.direction === "pull" && documents.some(document => document._deleted)) sawResolvedPull = true;
            }).on("paused", error => {
              liveEventTrace.push({ type: "paused", error: error ? String(error) : null, sawResolvedPull });
              if (error) {
                clearTimeout(timeout);
                reject(error);
              } else if (sawResolvedPull) {
                clearTimeout(timeout);
                resolve();
              }
            }).on("error", error => {
              liveEventTrace.push({ type: "error", error: String(error) });
              clearTimeout(timeout);
              reject(error);
            });
          });
          live.cancel();
          run = { docs_written: metrics.boundedRevisionWrites, doc_write_failures: 0, last_seq: startingSourceSequence };
        } else if (failNextTransaction) {
          try {
            await remote.replicate.to(target, replicationOptions);
          } catch (error) {
            if (!String(error).includes("injected after a committed target write")) throw error;
            interrupted = true;
          }
          assert.ok(interrupted, "The interruption fixture must stop after a committed target write.");
          run = await remote.replicate.to(target, replicationOptions);
        } else {
          run = await remote.replicate.to(target, replicationOptions);
        }
      } finally {
        clearInterval(timer);
        delete window.measureCodec;
      }
      const durationMs = performance.now() - startedAt;
      sample();
      const warmStart = performance.now();
      const warm = await remote.replicate.to(target, replicationOptions);
      const warmMs = performance.now() - warmStart;
      if (window.gc) window.gc();
      metrics.settledMiB = performance.memory.usedJSHeapSize / 1048576;
      longTasks.disconnect();
      boundedWriter?.restore();
      const winner = await target.get(id, { conflicts: true });
      const localEdit = await target.get(localEditId);
      const info = await remote.info();
      const open = indexedDB.open("_pouch_established");
      const readResult = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
      const raw = await readResult(open);
      const tx = raw.transaction(["document-store", "by-sequence"]);
      const [documentMetadata, records] = await Promise.all([
        readResult(tx.objectStore("document-store").getAll()), readResult(tx.objectStore("by-sequence").getAll()),
      ]);
      const trees = new Map(documentMetadata.map(row => [row.id, JSON.parse(row.data).rev_tree]));
      const stack = [...trees.entries()].flatMap(([documentId, tree]) => tree.map(root => ({ documentId, node: root.ids, pos: root.pos, parent: null })));
      const paths = {};
      while (stack.length) {
        const current = stack.pop();
        const [revisionHash, , children] = current.node;
        if (children.length === 0) {
          const ids = [];
          for (let item = current; item && ids.length < 1_000; item = item.parent) ids.push(item.node[0]);
          paths[`${current.documentId}::${current.pos}-${revisionHash}`] = { start: current.pos, ids };
        }
        children.forEach(node => stack.push({ documentId: current.documentId, node, pos: current.pos + 1, parent: current }));
      }
      raw.close();
      const leaves = records.flatMap(({ _doc_id_rev, ...body }) => {
        const path = paths[_doc_id_rev];
        if (!path) return [];
        const separator = _doc_id_rev.lastIndexOf("::");
        const documentId = _doc_id_rev.slice(0, separator);
        const revision = _doc_id_rev.slice(separator + 2);
        return [{ ...body, _id: documentId, _rev: revision, _revisions: path }];
      });
      const currentLeaves = leaves.filter(document => document._id === id);
      const expectedLeaves = expectedDocuments.filter(document => document._id === id);
      const actualByRevision = new Map(currentLeaves.map(document => [document._rev, document]));
      assert.equal(currentLeaves.length, expectedLeaves.length, "All live and deleted conflict leaves must remain in the established local tree.");
      for (const expected of expectedLeaves) {
        const actual = actualByRevision.get(expected._rev);
        assert.ok(actual, `Missing reconciled leaf ${expected._rev}`);
        assert.equal(Boolean(actual._deleted), Boolean(expected._deleted));
        if (expected._deleted) {
          assert.equal(actual._revisions.ids[1], expected._revisions.ids[1], "Deletion revisions must remain attached to their original losing branch.");
        } else {
          assert.deepEqual(canonical({ ...actual, _revisions: undefined }), canonical({ ...expected, _revisions: undefined }));
        }
      }
      assert.equal(winner._rev, expectedLeaves.find(document => !document._deleted)._rev);
      assert.equal(winner._conflicts?.filter(revision => !expectedLeaves.some(document => document._rev === revision && document._deleted)).length ?? 0, 0,
        "Resolved losing branches must not return as live conflicts.");
      assert.deepEqual({ ...localEdit, _rev: undefined }, { ...offlineEdit, _rev: undefined });
      assert.equal(warm.doc_write_failures, 0);
      assert.equal(warm.docs_written, 0, "A warm restart must not rewrite reconciled revisions.");
      assert.equal(warm.last_seq, info.update_seq, "The final pull checkpoint must match the fixture update sequence.");
      assert.equal(run.doc_write_failures, 0);
      assert.equal(target.type(), "idb");
      return { ...metrics, durationMs, warmMs, leaves: currentLeaves.length, deletedLeaves: currentLeaves.filter(document => document._deleted).length,
        initialWrites: run.docs_written, warmWrites: warm.docs_written, lastSeq: run.last_seq, sourceSeq: info.update_seq,
        adapter: target.type(), winnerRevision: winner._rev, preservedOfflineEdit: true, interrupted, allLeavesVerified: true };
    }, { databaseUrl, replicationOptions, writeLimit, scenario, incomingMethod, id, localEditId, offlineEdit,
      expectedDocuments: resolvedFixture.documents, startingSourceSequence });
    const reconciliationRequestCounts = Object.fromEntries(Object.entries(requestCounts).map(([name, value]) =>
      [name, value - requestCountsBeforeReconciliation[name]]));
    console.log(JSON.stringify({ label, scenario, workload, writeLimit, remoteRevisionLimit: compactedHistoryLimit,
      deletedConflictCount: resolvedFixture.deletedConflictCount, batchSize: replicationOptions.batch_size,
      batchesLimit: replicationOptions.batches_limit, reconciliationRequestCounts, ...result }));
    return result;
  } finally {
    await context.close();
  }
}

async function seed() {
  if (localFixtureMode) return;
  for (let i = 0; i < docs.length; i += 10) {
    const rows = await request("/_bulk_docs", "POST", { new_edits: false, docs: docs.slice(i, i + 10) });
    assert.ok(!rows.some(row => row.error));
  }
}

let browser;
try {
  if (!localFixtureMode) await request("", "PUT");
  console.log(JSON.stringify({ fixture: process.argv[2] ? "local-export" : "synthetic", workload, sourceLeaves: docs.length,
    uniqueDocuments: ids.length, totalLeafRevisions: revisionMetrics.leafRevisions, maxLeavesPerDocument,
    maxRevisionHistoryDepth: revisionMetrics.maxHistoryDepth, estimatedMetadataComplexity: revisionMetrics.metadataComplexity,
    sourceConnected: !localFixtureMode }));
  await seed();
  browser = await chromium.launch({ args: ["--enable-precise-memory-info", "--js-flags=--expose-gc"] });
  console.log("Chromium", browser.version());
  if (localFixtureMode && scenario !== "fresh") {
    for (const writeLimit of writeLimits) {
      if (browser) {
        await browser.close();
        browser = await chromium.launch({ args: ["--enable-precise-memory-info", "--js-flags=--expose-gc"] });
      }
      await measureEstablished(browser, `${scenario}-write-limit-${writeLimit || "unbounded"}`, writeLimit);
    }
  } else if (localFixtureMode) {
    for (const writeLimit of writeLimits) {
      if (browser) {
        await browser.close();
        browser = await chromium.launch({ args: ["--enable-precise-memory-info"] });
      }
      await measure(browser, writeLimit ? `selective-write-limit-${writeLimit}` : "unmodified", writeLimit);
    }
    if (workload !== "ordinary") {
      if (browser) {
        await browser.close();
        browser = await chromium.launch({ args: ["--enable-precise-memory-info"] });
      }
      await measure(browser, `interrupted-resume-write-limit-${interruptWriteLimit}`, interruptWriteLimit, true);
    }
  } else {
    const baseline = await measure(browser, "unresolved");
    const { _conflicts = [], ...winner } = await request(docPath + "?conflicts=true");
    const selectedInputRevisions = docs
      .filter(doc => doc._id === id)
      .map(doc => doc._rev)
      .sort();
    assert.deepEqual([..._conflicts, winner._rev].sort(), selectedInputRevisions);
    if (_conflicts.length > 0) {
      const writes = await request("/_bulk_docs", "POST", {
        docs: _conflicts.map(_rev => ({ _id: id, _rev, _deleted: true })),
      });
      assert.ok(writes.every(row => row.ok) && writes.length === _conflicts.length);
      assert.deepEqual(await request(docPath + "?conflicts=true"), winner);
    }
    const resolved = await measure(browser, "resolved");
    if (resolved.peakMiB > baseline.peakMiB * 0.5) {
      await measure(browser, "resolved-write-limit-8", 8);
      const resolvedUrl = databaseUrl;
      databaseUrl = new URL("credits-benchmark-" + randomUUID(), origin).href;
      try {
        await request("", "PUT");
        try {
          await seed();
          await measure(browser, "unresolved-write-limit-8", 8);
          await measure(browser, "unresolved-interrupt-resume-8", 8, true);
        } finally { await request("", "DELETE"); }
      } finally { databaseUrl = resolvedUrl; }
    }
  }
} finally {
  try { await browser?.close(); } finally { if (!localFixtureMode) await request("", "DELETE"); }
}
