#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryDirectory = path.resolve(scriptDirectory, "..");
const pouchBundlePath = path.join(
  repositoryDirectory,
  "node_modules",
  "pouchdb",
  "dist",
  "pouchdb.js",
);
const BROWSER_FIXTURE_REVISION_LIMIT = 2100;

const fail = (message) => {
  throw new Error(message);
};

const readArgument = (name) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
};

const fixturePath = readArgument("--fixture");
if (!fixturePath || fixturePath.startsWith("--")) {
  fail("Pass the private metadata export with --fixture <path>.");
}

const parseFixture = (raw) => {
  const wrapper = JSON.parse(raw);
  if (!wrapper?.metadataRecord || typeof wrapper.metadataRecord.data !== "string") {
    fail("The fixture is not a PouchDB metadata export.");
  }
  const metadata = JSON.parse(wrapper.metadataRecord.data);
  if (!Array.isArray(metadata.rev_tree) || typeof wrapper.documentId !== "string") {
    fail("The fixture does not contain the expected document revision tree.");
  }
  return { wrapper, metadata };
};

const extractUniqueLeaves = (tree) => {
  const leaves = new Map();
  const visit = (pos, node, ancestors) => {
    const [hash, options = {}, children = []] = node;
    const pathToNode = [...ancestors, { pos, hash }];
    if (children.length === 0) {
      const rev = `${pos}-${hash}`;
      const deleted = options.deleted === true;
      const previous = leaves.get(rev);
      if (previous && previous.deleted !== deleted) {
        fail("Repeated fixture leaves disagree about deletion state.");
      }
      if (!previous || pathToNode.length > previous.path.length) {
        leaves.set(rev, { rev, deleted, path: pathToNode });
      }
      return;
    }
    for (const child of children) visit(pos + 1, child, pathToNode);
  };

  for (const branch of tree) visit(branch.pos, branch.ids, []);
  return [...leaves.values()];
};

const leavesToDocuments = (leaves, documentId, winningRev) => {
  const attachmentData = Buffer.from("temporary Chromium recovery proof", "utf8").toString("base64");
  return leaves.map((leaf) => {
    const document = {
      _id: documentId,
      _rev: leaf.rev,
      _revisions: {
        start: leaf.path.at(-1).pos,
        ids: leaf.path.slice().reverse().map(({ hash }) => hash),
      },
      recoveryProofBody: true,
    };
    if (leaf.deleted) document._deleted = true;
    if (leaf.rev === winningRev) {
      document._attachments = {
        "recovery-proof.txt": {
          content_type: "text/plain",
          data: attachmentData,
        },
      };
    }
    return document;
  });
};

const rawTreeStats = (tree) => {
  const allRevisionIds = new Set();
  const leafRevisions = new Map();
  let nodeCount = 0;
  let leafEntryCount = 0;
  let maxPathDepth = 0;
  const visit = (pos, node, depth) => {
    nodeCount += 1;
    const [hash, options = {}, children = []] = node;
    const rev = `${pos}-${hash}`;
    allRevisionIds.add(rev);
    if (children.length === 0) {
      leafEntryCount += 1;
      maxPathDepth = Math.max(maxPathDepth, depth);
      leafRevisions.set(rev, options.deleted === true);
    } else {
      for (const child of children) visit(pos + 1, child, depth + 1);
    }
  };
  for (const branch of tree) visit(branch.pos, branch.ids, 1);
  return {
    nodeCount,
    uniqueRevisionCount: allRevisionIds.size,
    leafEntryCount,
    uniqueLeafCount: leafRevisions.size,
    deletedLeafCount: [...leafRevisions.values()].filter(Boolean).length,
    maxPathDepth,
    leafRevisions,
  };
};

const fixtureRaw = await readFile(fixturePath, "utf8");
const { wrapper, metadata } = parseFixture(fixtureRaw);
const fixtureLeaves = extractUniqueLeaves(metadata.rev_tree);
const fixtureDocuments = leavesToDocuments(
  fixtureLeaves,
  wrapper.documentId,
  metadata.winningRev,
);
let browser;
let server;
let currentStage = "temporary local test server";

try {
  server = createServer((request, response) => {
    if (request.url === "/pouchdb.js") {
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      createReadStream(pouchBundlePath).pipe(response);
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end("<!doctype html><html><head><meta charset=\"utf-8\"></head><body><script src=\"/pouchdb.js\"></script></body></html>");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;

  currentStage = "temporary Chromium launch";
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(180_000);
  await page.goto(origin);
  await page.waitForFunction(() => Boolean(window.PouchDB));

  currentStage = "Chromium IndexedDB experiment";
  const proof = await page.evaluate(async (input) => {
    const prefix = `recovery-proof-${Math.random().toString(36).slice(2)}`;
    const contentId = input.documentId;
    const expectedLeaves = new Map(input.leaves.map((leaf) => [leaf.rev, leaf.deleted]));
    const contentDocuments = input.documents;
    const openDatabases = new Set();

    const assert = (condition, message) => {
      if (!condition) throw Object.assign(new Error(message), { proofCode: message });
    };

    const inspectTree = (tree) => {
      const revisions = new Set();
      const leafRevisions = new Map();
      let nodeCount = 0;
      let leafEntryCount = 0;
      let maxPathDepth = 0;
      const visit = (pos, node, depth) => {
        nodeCount += 1;
        const [hash, options = {}, children = []] = node;
        const rev = `${pos}-${hash}`;
        revisions.add(rev);
        if (children.length === 0) {
          leafEntryCount += 1;
          maxPathDepth = Math.max(maxPathDepth, depth);
          leafRevisions.set(rev, options.deleted === true);
        } else {
          for (const child of children) visit(pos + 1, child, depth + 1);
        }
      };
      for (const branch of tree) visit(branch.pos, branch.ids, 1);
      return {
        nodeCount,
        uniqueRevisionCount: revisions.size,
        leafEntryCount,
        uniqueLeafCount: leafRevisions.size,
        deletedLeafCount: [...leafRevisions.values()].filter(Boolean).length,
        maxPathDepth,
        leafRevisions,
      };
    };

    const createDb = async (suffix, revsLimit) => {
      const db = new PouchDB(`${prefix}-${suffix}`, { adapter: "idb", revs_limit: revsLimit });
      await db.info();
      return db;
    };

    const readRawMetadata = async (documentId, databaseName) => {
      for (const candidate of await indexedDB.databases()) {
        if (!candidate.name || !candidate.name.includes(databaseName)) continue;
        const request = indexedDB.open(candidate.name);
        const idb = await new Promise((resolve, reject) => {
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
          request.onblocked = () => reject(new Error("IndexedDB inspection was blocked."));
        });
        openDatabases.add(idb);
        if (!idb.objectStoreNames.contains("document-store")) continue;
        const rows = await new Promise((resolve, reject) => {
          const transaction = idb.transaction("document-store", "readonly");
          const read = transaction.objectStore("document-store").getAll();
          read.onsuccess = () => resolve(read.result);
          read.onerror = () => reject(read.error);
          transaction.onerror = () => reject(transaction.error);
        });
        const record = rows.find((row) => row.id === documentId);
        if (record) {
          const metadata = typeof record.data === "string" ? JSON.parse(record.data) : record.data;
          return inspectTree(metadata.rev_tree);
        }
      }
      const names = (await indexedDB.databases()).map(({ name }) => name).filter(Boolean);
      throw Object.assign(new Error(), {
        proofCode: `metadata-row-not-found-${names.join("-")}-wanted-${databaseName}`,
      });
    };

    const compareTreeLeaves = (stats, expected, label) => {
      assert(stats.uniqueLeafCount === expected.size, `${label} changed unique leaf count.`);
      for (const [rev, deleted] of expected) {
        assert(stats.leafRevisions.get(rev) === deleted, `${label} changed a leaf or deletion marker.`);
      }
    };

    let stage = "create fixture replica";
    try {
    const source = await createDb("source", input.revisionLimit);
    stage = "import fixture leaves";
    for (const document of contentDocuments) {
      const rows = await source.bulkDocs([document], { new_edits: false });
      const failedRow = Array.isArray(rows) ? rows.find((row) => row.error) : null;
      if (!Array.isArray(rows) || failedRow) {
        const code = String(failedRow?.error ?? "invalid-result").replace(/[^a-z0-9_-]/gi, "").slice(0, 40) || "unknown";
        throw Object.assign(new Error(), { proofCode: `fixture-write-${code}` });
      }
    }
    await source.put({ _id: "proof-unaffected", proofValue: "keep" });
    stage = "inspect fixture replica";
    const sourceStats = await readRawMetadata(contentId, source.name);
    assert(sourceStats.uniqueLeafCount === expectedLeaves.size, "The source fixture lost leaves.");
    compareTreeLeaves(sourceStats, expectedLeaves, "The source fixture");

    stage = "replicate into ordinary 1,000-limit local database";
    const ordinaryLocal = await createDb("ordinary-local", 1000);
    const firstLocalPull = await PouchDB.replicate(source, ordinaryLocal);
    assert(firstLocalPull.doc_write_failures === 0, "The ordinary local pull had write failures.");
    stage = "push synthetic offline-only document back to source";
    await ordinaryLocal.put({ _id: "proof-offline-only", proofValue: "saved offline" });
    const offlineSync = await ordinaryLocal.sync(source);
    assert(offlineSync.push.doc_write_failures === 0, "The offline change did not sync cleanly.");
    const offlineOnRemote = await source.get("proof-offline-only");
    assert(offlineOnRemote.proofValue === "saved offline", "The remote did not receive the offline-only document.");

    stage = "inspect ordinary replica and content hydration";
    const ordinaryStats = await readRawMetadata(contentId, ordinaryLocal.name);
    compareTreeLeaves(ordinaryStats, expectedLeaves, "The ordinary 1,000-limit local replica");
    const ordinaryWinner = await ordinaryLocal.get(contentId, { conflicts: true });
    const ordinaryAllDocsStartedAt = performance.now();
    await ordinaryLocal.allDocs({ include_docs: true, update_seq: true });
    const ordinaryAllDocsDurationMs = Math.round(performance.now() - ordinaryAllDocsStartedAt);

    stage = "interrupt shadow replica";
    const recovered = await createDb("recovered-local", input.revisionLimit);
    const interrupted = PouchDB.replicate(source, recovered, { batch_size: 1 });
    let observedInterruptedBatch = false;
    interrupted.on("change", () => {
      if (observedInterruptedBatch) return;
      observedInterruptedBatch = true;
      interrupted.cancel();
    });
    const interruptedResult = await interrupted;
    assert(observedInterruptedBatch, "The disposable replication was not interrupted after a batch.");

    stage = "retry interrupted shadow replica";
    const retryResult = await PouchDB.replicate(source, recovered, { batch_size: 1 });
    assert(retryResult.doc_write_failures === 0, "The interrupted replication retry had write failures.");

    stage = "verify recovered content semantics";
    const recoveredStats = await readRawMetadata(contentId, recovered.name);
    compareTreeLeaves(recoveredStats, expectedLeaves, "The recovered local replica");
    const recoveredWinner = await recovered.get(contentId, { conflicts: true, attachments: true });
    assert(recoveredWinner._rev === input.winningRev, "The recovered winner revision changed.");
    assert((recoveredWinner._conflicts ?? []).length === 2, "The recovered conflict count changed.");
    assert(await recovered.get("proof-offline-only"), "The recovered replica lost the offline-only document.");
    assert(await recovered.get("proof-unaffected"), "The recovered replica lost the unaffected document.");

    const attachment = await recovered.getAttachment(contentId, "recovery-proof.txt", {
      rev: input.winningRev,
    });
    const attachmentText = await attachment.text();
    assert(attachmentText === "temporary Chromium recovery proof", "The recovered attachment bytes changed.");

    stage = "verify replication checkpoint replay";
    const checkpointReplay = await PouchDB.replicate(source, recovered, { batch_size: 1 });
    assert(checkpointReplay.doc_write_failures === 0, "The checkpoint replay had write failures.");
    assert(checkpointReplay.docs_written === 0, "The checkpoint replay unexpectedly rewrote documents.");
    assert(retryResult.last_seq === checkpointReplay.last_seq, "The replication checkpoint changed on an unchanged retry.");

    stage = "collect final browser measurements";
    const sourceInfo = await source.info();
    const recoveredInfo = await recovered.info();
    const sourceRows = await source.allDocs();
    const recoveredRows = await recovered.allDocs();
    const sourceLiveIds = sourceRows.rows.map((row) => row.id).sort();
    const recoveredLiveIds = recoveredRows.rows.map((row) => row.id).sort();
    assert(
      JSON.stringify(sourceLiveIds) === JSON.stringify(recoveredLiveIds),
      "The recovered live document set changed.",
    );
    const recoveredAllDocsStartedAt = performance.now();
    await recovered.allDocs({ include_docs: true, update_seq: true });
    const recoveredAllDocsDurationMs = Math.round(performance.now() - recoveredAllDocsStartedAt);
    const recoveredTargetStats = await readRawMetadata(contentId, recovered.name);

    for (const db of [source, ordinaryLocal, recovered]) {
      await db.close();
    }
    for (const db of openDatabases) db.close();

    return {
      source: {
        nodes: sourceStats.nodeCount,
        uniqueRevisions: sourceStats.uniqueRevisionCount,
        leafEntries: sourceStats.leafEntryCount,
        uniqueLeaves: sourceStats.uniqueLeafCount,
        deletedLeaves: sourceStats.deletedLeafCount,
        maxDepth: sourceStats.maxPathDepth,
      },
      ordinaryLocal: {
        nodes: ordinaryStats.nodeCount,
        uniqueRevisions: ordinaryStats.uniqueRevisionCount,
        leafEntries: ordinaryStats.leafEntryCount,
        uniqueLeaves: ordinaryStats.uniqueLeafCount,
        deletedLeaves: ordinaryStats.deletedLeafCount,
        maxDepth: ordinaryStats.maxPathDepth,
        conflicts: (ordinaryWinner._conflicts ?? []).length,
        allDocsMs: ordinaryAllDocsDurationMs,
      },
      recoveredLocal: {
        nodes: recoveredTargetStats.nodeCount,
        uniqueRevisions: recoveredTargetStats.uniqueRevisionCount,
        leafEntries: recoveredTargetStats.leafEntryCount,
        uniqueLeaves: recoveredTargetStats.uniqueLeafCount,
        deletedLeaves: recoveredTargetStats.deletedLeafCount,
        maxDepth: recoveredTargetStats.maxPathDepth,
        conflicts: (recoveredWinner._conflicts ?? []).length,
        allDocsMs: recoveredAllDocsDurationMs,
      },
      synchronization: {
        localOnlyChangePushed: offlineOnRemote.proofValue === "saved offline",
        interruptedBatchObserved: observedInterruptedBatch,
        interruptionStatus: interruptedResult.status ?? (interrupted.cancelled ? "cancelled" : "completed"),
        retryDocsWritten: retryResult.docs_written,
        retryLastSequenceMatchesReplay: retryResult.last_seq === checkpointReplay.last_seq,
        replayDocsWritten: checkpointReplay.docs_written,
        sourceLiveRows: sourceRows.rows.length,
        recoveredLiveRows: recoveredRows.rows.length,
        remoteSequence: sourceInfo.update_seq,
        recoverySequence: recoveredInfo.update_seq,
        attachmentBytesPreserved: attachmentText.length,
      },
    };
    } catch (error) {
      const name = error && typeof error === "object" && "name" in error
        ? String(error.name)
        : "Error";
      const status = error && typeof error === "object" && "status" in error
        ? ` status=${Number(error.status) || "unknown"}`
        : "";
      const code = error && typeof error === "object" && "error" in error
        ? ` code=${String(error.error).replace(/[^a-z0-9_-]/gi, "").slice(0, 40)}`
        : "";
      const proofCode = error && typeof error === "object" && "proofCode" in error
        ? ` proof=${String(error.proofCode).replace(/[^a-z0-9_-]/gi, "").slice(0, 60)}`
        : "";
      const referenceCode = error instanceof ReferenceError
        ? ` reference=${String(error.message).replace(/[^a-z0-9_-]/gi, "").slice(0, 60)}`
        : "";
      throw new Error(`proof-stage:${stage} (${name}${status}${code}${proofCode}${referenceCode})`);
    }
  }, {
    documentId: wrapper.documentId,
    winningRev: metadata.winningRev,
    revisionLimit: BROWSER_FIXTURE_REVISION_LIMIT,
    leaves: fixtureLeaves.map(({ rev, deleted }) => ({ rev, deleted })),
    documents: fixtureDocuments,
  });

  const privateTreeStats = rawTreeStats(metadata.rev_tree);
  console.log(JSON.stringify({
    runtime: "Playwright Chromium + PouchDB 9.0.0 IndexedDB adapter",
    fixture: {
      treeNodes: privateTreeStats.nodeCount,
      leafEntries: privateTreeStats.leafEntryCount,
      uniqueLeaves: privateTreeStats.uniqueLeafCount,
      deletedLeaves: privateTreeStats.deletedLeafCount,
      maxStoredPathDepth: privateTreeStats.maxPathDepth,
      fixtureContentsWrittenToRepo: false,
    },
    proof,
  }, null, 2));
} catch (error) {
  const errorName = error && typeof error === "object" && "name" in error
    ? String(error.name)
    : "Error";
  const errorMessage = error && typeof error === "object" && "message" in error &&
    typeof error.message === "string" ? error.message : "";
  const stageMarker = "proof-stage:";
  const stageIndex = errorMessage.indexOf(stageMarker);
  const proofStage = stageIndex >= 0
    ? errorMessage.slice(stageIndex + stageMarker.length).split(/[\r\n]/, 1)[0]
    : currentStage;
  fail(`Disposable Chromium proof failed during ${proofStage} (${errorName}); no fixture contents were logged.`);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) await new Promise((resolve) => server.close(resolve));
}
