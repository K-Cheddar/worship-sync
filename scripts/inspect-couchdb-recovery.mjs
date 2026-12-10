#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const MAX_BATCH_SIZE = 200;
const REQUEST_TIMEOUT_MS = 30_000;

const usage = () => [
  "Read-only CouchDB recovery diagnostic",
  "",
  "Usage:",
  "  node --env-file=.env scripts/inspect-couchdb-recovery.mjs --database <church-key> --document-id <id>",
  "    [--local-audit <browser-export.json>] [--batch-size 100] [--exclude-id <id>]",
  "",
  "Reads the server root, database _revs_limit, and the target document's current leaf ancestry.",
  "When --local-audit is supplied, compares local unique leaf revisions using POST _revs_diff.",
  "Only GET and POST _revs_diff requests are allowed; no bodies are written or changed.",
].join("\n");

const positiveInteger = (value, label, maximum) => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new Error(`${label} must be an integer from 1 to ${maximum}.`);
  }
  return parsed;
};

const parseArgs = (argv) => {
  const result = { database: null, documentId: null, localAudit: null, batchSize: 100, excludeIds: [], help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (name === "--help" || name === "-h") {
      result.help = true;
      continue;
    }
    if (name === "--exclude-id") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error("Missing value for --exclude-id.");
      result.excludeIds.push(value);
      index += 1;
      continue;
    }
    const key = ({
      "--database": "database",
      "--document-id": "documentId",
      "--local-audit": "localAudit",
      "--batch-size": "batchSize",
    })[name];
    if (!key) throw new Error(`Unknown option: ${name}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${name}.`);
    result[key] = value;
    index += 1;
  }
  if (result.help) return result;
  if (!result.database) throw new Error("--database is required.");
  if (!result.documentId) throw new Error("--document-id is required.");
  const database = result.database.trim();
  if (!database || database.includes("/") || database.includes("\\")) {
    throw new Error("--database must be a CouchDB database key or exact database name.");
  }
  result.database = database.startsWith("worship-sync-") ? database : `worship-sync-${database.toLowerCase()}`;
  result.batchSize = positiveInteger(result.batchSize, "--batch-size", MAX_BATCH_SIZE);
  return result;
};

const createRemoteClient = (environment) => {
  const hostText = String(environment.COUCHDB_HOST ?? "").trim();
  const user = environment.COUCHDB_USER;
  const password = environment.COUCHDB_PASSWORD;
  if (!hostText || !user || !password) {
    throw new Error("COUCHDB_HOST, COUCHDB_USER, and COUCHDB_PASSWORD must be configured locally.");
  }
  const host = new URL(/^[a-z]+:\/\//i.test(hostText) ? hostText : `https://${hostText}`);
  if (host.username || host.password || host.search || host.hash) {
    throw new Error("COUCHDB_HOST must not contain credentials, a query, or a fragment.");
  }
  if (host.protocol !== "https:" && !["localhost", "127.0.0.1", "::1"].includes(host.hostname)) {
    throw new Error("Use HTTPS for remote CouchDB hosts.");
  }
  host.pathname = `${host.pathname.replace(/\/+$/, "")}/`;
  const authorization = `Basic ${Buffer.from(`${user}:${password}`, "utf8").toString("base64")}`;

  const send = async ({ method = "GET", url, body }) => {
    const pathname = new URL(url).pathname;
    const allowed = method === "GET" || (method === "POST" && pathname.endsWith("/_revs_diff"));
    if (!allowed) throw new Error(`Blocked non-read-only CouchDB request: ${method} ${pathname}`);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method,
        headers: {
          Authorization: authorization,
          Accept: "application/json",
          ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
        },
        ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      try {
        return await response.json();
      } catch {
        throw new Error("CouchDB returned invalid JSON.");
      }
    } catch (error) {
      throw new Error(`Read failed (${error instanceof Error ? error.message : "network error"}).`);
    } finally {
      clearTimeout(timeout);
    }
  };
  return {
    host,
    get: (url) => send({ method: "GET", url }),
    post: (url, body) => send({ method: "POST", url, body }),
  };
};

const byteLength = (value) => Buffer.byteLength(JSON.stringify(value), "utf8");

const inspectRemoteDocument = async (request, database, documentId) => {
  const dbUrl = new URL(`${encodeURIComponent(database)}/`, request.host);
  const url = new URL(encodeURIComponent(documentId), dbUrl);
  url.searchParams.set("open_revs", "all");
  url.searchParams.set("revs", "true");
  url.searchParams.set("attachments", "false");
  const rows = await request.get(url);
  if (!Array.isArray(rows)) throw new Error("Expected the open_revs response to be an array.");

  const leaves = [];
  const errors = [];
  const allAncestryRevisions = new Set();
  let ancestryEntries = 0;
  for (const row of rows) {
    const doc = row?.ok;
    if (!doc || typeof doc._rev !== "string") {
      errors.push({ missing: row?.missing ?? null, error: row?.error ?? "invalid-open-revs-row" });
      continue;
    }
    const history = doc._revisions;
    if (!Number.isInteger(history?.start) || !Array.isArray(history?.ids) || !history.ids.every((id) => typeof id === "string")) {
      errors.push({ rev: doc._rev, error: "revision-ancestry-not-returned" });
      continue;
    }
    const ancestry = history.ids.map((hash, index) => `${history.start - index}-${hash}`);
    ancestryEntries += ancestry.length;
    for (const rev of ancestry) allAncestryRevisions.add(rev);
    leaves.push({
      rev: doc._rev,
      deleted: doc._deleted === true,
      ancestryDepth: history.ids.length,
      oldestReturnedGeneration: history.start - history.ids.length + 1,
      revisionMetadataBytes: byteLength(history),
    });
  }
  const depths = leaves.map((leaf) => leaf.ancestryDepth);
  return {
    documentId,
    returnedLeafRows: rows.length,
    uniqueReturnedLeaves: new Set(leaves.map((leaf) => leaf.rev)).size,
    repeatedLeafEntries: rows.length - new Set(leaves.map((leaf) => leaf.rev)).size,
    liveLeaves: leaves.filter((leaf) => !leaf.deleted).length,
    deletedLeaves: leaves.filter((leaf) => leaf.deleted).length,
    ancestryDepthRange: depths.length ? [Math.min(...depths), Math.max(...depths)] : [null, null],
    uniqueRevisionIdsAcrossReturnedAncestries: allAncestryRevisions.size,
    sharedAncestryPathEntries: ancestryEntries - allAncestryRevisions.size,
    revisionMetadataBytes: leaves.reduce((sum, leaf) => sum + leaf.revisionMetadataBytes, 0),
    leaves,
    errors,
    note: "Reads current CouchDB leaf bodies with attachment data excluded; reports only revision ancestry and identifiers, not document content. Shared ancestry appears once per leaf path and is not by itself duplicate tree structure.",
  };
};

export const readLocalAudit = async (file, database) => {
  if (!file) return null;
  const parsed = JSON.parse(await readFile(file, "utf8"));
  if (parsed?.format !== "worship-sync-local-leaf-audit-v1" || !Array.isArray(parsed.documents)) {
    throw new Error("--local-audit is not a browser-local-leaf-audit-v1 export.");
  }
  const remoteDatabaseName = parsed.remoteDatabaseName ?? parsed.databaseName;
  if (remoteDatabaseName !== database) {
    throw new Error(`Browser export CouchDB database ${remoteDatabaseName} does not match requested CouchDB database ${database}.`);
  }
  if (parsed.remoteDatabaseName && (
    typeof parsed.indexedDbName !== "string" ||
    !parsed.indexedDbName.startsWith("_pouch_") ||
    parsed.localDatabaseName !== parsed.indexedDbName.slice("_pouch_".length)
  )) throw new Error("Browser export must distinguish its IndexedDB and local PouchDB names.");
  return parsed;
};

export const compareLocalLeaves = async (request, database, audit, batchSize, commandLineExclusions) => {
  const excludedIds = new Set(commandLineExclusions);
  const documents = new Map();
  const exclusions = [...(audit.exclusions ?? [])];
  for (const doc of audit.documents) {
    if (typeof doc?.documentId !== "string" || !Array.isArray(doc.leaves)) {
      exclusions.push({ documentId: doc?.documentId ?? null, reason: "invalid-export-document" });
      continue;
    }
    if (excludedIds.has(doc.documentId)) {
      exclusions.push({ documentId: doc.documentId, reason: "operator-excluded" });
      continue;
    }
    const unique = new Map();
    for (const leaf of doc.leaves) {
      if (typeof leaf?.rev !== "string" || !/^\d+-[^\s]+$/.test(leaf.rev)) {
        exclusions.push({ documentId: doc.documentId, revision: leaf?.rev ?? null, reason: "invalid-leaf-revision" });
        continue;
      }
      unique.set(leaf.rev, {
        rev: leaf.rev,
        deleted: leaf.deleted === null ? null : leaf.deleted === true,
        inconsistentDeletedState: leaf.inconsistentDeletedState === true,
        metadataAvailability: leaf.metadataAvailability ?? "unknown",
        state: "pending",
      });
    }
    documents.set(doc.documentId, unique);
  }

  const pairs = [];
  for (const [documentId, leaves] of documents) {
    for (const rev of leaves.keys()) pairs.push({ documentId, rev });
  }
  const batches = [];
  for (let index = 0; index < pairs.length; index += batchSize) batches.push(pairs.slice(index, index + batchSize));
  const requestErrors = [];
  const dbUrl = new URL(`${encodeURIComponent(database)}/`, request.host);

  for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
    const batch = batches[batchIndex];
    const body = Object.create(null);
    for (const { documentId, rev } of batch) (body[documentId] ??= []).push(rev);
    try {
      const response = await request.post(new URL("_revs_diff", dbUrl), body);
      if (!response || typeof response !== "object" || Array.isArray(response)) {
        throw new Error("CouchDB returned an invalid _revs_diff response.");
      }
      for (const { documentId, rev } of batch) {
        const leaf = documents.get(documentId)?.get(rev);
        const result = Object.hasOwn(response, documentId) ? response[documentId] : undefined;
        if (result && typeof result.error === "string") {
          leaf.state = "error";
          leaf.error = result.error;
          continue;
        }
        if (result !== undefined && (!Array.isArray(result?.missing) || result.missing.some((value) => typeof value !== "string"))) {
          leaf.state = "error";
          leaf.error = "invalid-revs-diff-response";
          continue;
        }
        leaf.state = result?.missing?.includes(rev) ? "missing" : "present";
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown request failure";
      requestErrors.push({ batch: batchIndex + 1, revisionCount: batch.length, error: message });
      for (const { documentId, rev } of batch) {
        const leaf = documents.get(documentId)?.get(rev);
        leaf.state = "error";
        leaf.error = message;
      }
    }
  }

  const reportDocuments = [...documents.entries()].map(([documentId, leaves]) => {
    const values = [...leaves.values()];
    const byState = (state) => values.filter((leaf) => leaf.state === state);
    return {
      documentId,
      localUniqueLeafRevisions: values.length,
      couchdbPresentCount: byState("present").length,
      couchdbMissing: byState("missing").map(({ rev, deleted, metadataAvailability, inconsistentDeletedState }) => ({
        rev, deleted, metadataAvailability, inconsistentDeletedState,
      })),
      requestErrors: byState("error").map(({ rev, error }) => ({ rev, error })),
      revisionPresenceDoesNotConfirmBodyAvailability: true,
    };
  });
  const allLeaves = [...documents.values()].flatMap((map) => [...map.values()]);
  return {
    input: {
      capturedAt: audit.capturedAt ?? null,
      localDatabaseName: audit.localDatabaseName ?? audit.databaseName,
      localMetadataRows: audit.summary?.metadataRowsRead ?? null,
      localDocuments: audit.documents.length,
      excludedRows: exclusions,
      operatorExcludedDocumentIds: commandLineExclusions,
    },
    summary: {
      localUniqueLeafRevisionsCompared: pairs.length,
      couchdbPresent: allLeaves.filter((leaf) => leaf.state === "present").length,
      couchdbMissing: allLeaves.filter((leaf) => leaf.state === "missing").length,
      errors: allLeaves.filter((leaf) => leaf.state === "error").length,
      boundedBatchSize: batchSize,
      batchCount: batches.length,
    },
    bodyAvailability: {
      remote: "_revs_diff confirms that CouchDB recognizes a revision ID; it does not prove that a retrievable body or attachment is available.",
      local: "Browser metadata availability flags are hints only; this audit does not read local revision bodies or attachment blobs.",
    },
    documents: reportDocuments,
    requestErrors,
  };
};

const run = async () => {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  const request = createRemoteClient(process.env);
  const databaseUrl = new URL(`${encodeURIComponent(args.database)}/`, request.host);
  const [serverInfo, databaseInfo, revsLimit, target, localAudit] = await Promise.all([
    request.get(new URL("", request.host)),
    request.get(databaseUrl),
    request.get(new URL("_revs_limit", databaseUrl)),
    inspectRemoteDocument(request, args.database, args.documentId),
    readLocalAudit(args.localAudit, args.database),
  ]);
  const localComparison = localAudit
    ? await compareLocalLeaves(request, args.database, localAudit, args.batchSize, args.excludeIds)
    : null;

  process.stdout.write(`${JSON.stringify({
    generatedAt: new Date().toISOString(),
    readOnly: true,
    database: args.database,
    server: {
      version: serverInfo?.version ?? null,
      couchdb: serverInfo?.couchdb ?? null,
      welcome: serverInfo?.welcome ?? null,
      note: "GET / reports the node that served this request; verify each node separately if this is a multi-node cluster.",
    },
    databaseInfo: {
      name: databaseInfo?.db_name ?? args.database,
      documentCount: databaseInfo?.doc_count ?? null,
      updateSequence: databaseInfo?.update_seq ?? null,
    },
    databaseRevisionLimit: revsLimit,
    remoteDocument: target,
    localRevisionComparison: localComparison,
    noRevisionBodiesWritten: true,
  }, null, 2)}\n`);
};

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  run().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "Recovery inspection failed."}\n\n${usage()}\n`);
    process.exitCode = 1;
  });
}
