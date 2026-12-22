#!/usr/bin/env node

import { readFile, writeFile } from "node:fs/promises";
import { createBoardAliasRegistry } from "../../server/boardAliasRegistry.js";
import {
  classifyBoardMigrationInventory,
  getBoardMigrationBatchSize,
  getTenantBoardMigrationDestination,
  isBoardMigrationProductionTarget,
  replicateBoardDocumentIds,
  verifyBoardDocumentIdentities,
} from "../../server/boardMigration.js";
import {
  ensureNewWorshipSyncBoardDatabaseSecure,
} from "../../server/couchBoardDatabase.js";
import { toWorshipSyncBoardsDbName, toWorshipSyncContentDbName } from "../../server/couchDatabaseName.js";

const SOURCE_DATABASE = "worship-sync-boards";
const PAGE_SIZE = 1000;

const parseArgs = (args) => {
  const options = { apply: false, confirmProduction: false, batchSize: 100, ownershipMap: "", reportPath: "" };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--apply") options.apply = true;
    else if (arg === "--confirm-production-change") options.confirmProduction = true;
    else if (["--batch-size", "--ownership-map", "--report"].includes(arg)) {
      const value = args[++index];
      if (!value) throw new Error(`${arg} requires a value.`);
      if (arg === "--batch-size") options.batchSize = getBoardMigrationBatchSize(value);
      if (arg === "--ownership-map") options.ownershipMap = value;
      if (arg === "--report") options.reportPath = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
};

const resolveCouchOrigin = () => {
  const explicitUrl = String(process.env.COUCHDB_MIGRATION_URL || "").trim();
  const host = String(process.env.COUCHDB_HOST || "").trim();
  if (!explicitUrl && !host) throw new Error("Set COUCHDB_HOST or COUCHDB_MIGRATION_URL for the migration target.");
  const url = new URL(explicitUrl || `https://${host}`);
  const localHttp = url.protocol === "http:" && ["127.0.0.1", "localhost", "::1"].includes(url.hostname.replace(/^\[|\]$/g, ""));
  if ((url.protocol !== "https:" && !localHttp) || url.username || url.password || (url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) {
    throw new Error("The migration CouchDB URL must be HTTPS or an explicit loopback HTTP URL with no credentials or path.");
  }
  const username = String(process.env.COUCHDB_PROVISIONER_USER || "").trim();
  const password = String(process.env.COUCHDB_PROVISIONER_PASSWORD || "");
  if (!username || !password) throw new Error("Set the server-only CouchDB provisioner credentials before inspecting or migrating boards.");
  const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
  const request = async (method, path, body) => {
    const response = await fetch(`${url.origin}/${path.replace(/^\/+/, "")}`, {
      method,
      headers: {
        Authorization: authorization,
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* Return status without logging upstream bodies. */ }
    if (!response.ok) {
      const error = new Error(`CouchDB ${method} request failed with HTTP ${response.status}.`);
      error.statusCode = response.status;
      throw error;
    }
    return { status: response.status, data };
  };
  return { origin: url.origin, request, username, password };
};

const dbPath = (database, suffix = "") => `${encodeURIComponent(database)}${suffix}`;

const readAllDocuments = async (request, database) => {
  const result = await request("GET", dbPath(database, "/_all_docs?include_docs=true&conflicts=true"));
  return (result.data?.rows || []).flatMap((row) => row.doc ? [row.doc] : []);
};

const readAllDocumentIds = async (request, database) => {
  const [documents, changes] = await Promise.all([
    readAllDocuments(request, database),
    readChanges(request, database),
  ]);
  return new Set([
    ...documents.map((document) => document._id),
    ...changes.map((change) => change.id),
  ].filter(Boolean));
};

const readChanges = async (request, database) => {
  const changes = [];
  let since = "0";
  while (true) {
    const query = new URLSearchParams({ since, style: "all_docs", include_docs: "true", limit: String(PAGE_SIZE) });
    const result = await request("GET", dbPath(database, `/_changes?${query}`));
    const rows = Array.isArray(result.data?.results) ? result.data.results : [];
    changes.push(...rows);
    if (rows.length < PAGE_SIZE) break;
    const next = String(result.data?.last_seq ?? "");
    if (!next || next === since) throw new Error("CouchDB changes pagination stopped advancing; inventory is incomplete.");
    since = next;
  }
  return changes;
};

const readLeaves = async (request, database, docId) => {
  const result = await request("GET", dbPath(database, `/${encodeURIComponent(docId)}?open_revs=all&revs=true&attachments=true`));
  if (!Array.isArray(result.data)) throw new Error(`CouchDB did not return revision leaves for ${docId}.`);
  const missing = result.data.filter((entry) => !entry?.ok);
  if (missing.length) {
    throw new Error(`CouchDB could not return every available revision leaf for ${docId}.`);
  }
  return result.data.map((entry) => entry.ok);
};

const readConflictRevisions = async (request, database, documents, tombstones) => {
  const revisionsById = new Map();
  const documentsById = new Map(documents.map((doc) => [doc._id, doc]));
  const ids = new Set(documents.filter((item) => item?._conflicts?.length).map((doc) => doc._id));
  for (const tombstone of tombstones) {
    const id = String(tombstone?.id || tombstone?._id || "");
    if (id && !documentsById.has(id)) ids.add(id);
  }
  for (const id of ids) {
    const revisions = await readLeaves(request, database, id);
    const currentDocument = documentsById.get(id);
    if (currentDocument?._conflicts?.length) {
      const expectedRevisions = [currentDocument._rev, ...currentDocument._conflicts].filter(Boolean);
      const availableRevisions = new Set(revisions.map((revision) => revision?._rev));
      const missing = expectedRevisions.filter((revision) => !availableRevisions.has(revision));
      if (missing.length) throw new Error(`CouchDB did not return all conflicting revision leaves for ${id}.`);
    }
    revisionsById.set(id, revisions);
  }
  return revisionsById;
};

const readSourceUpdateSequence = async (request) => {
  const result = await request("GET", dbPath(SOURCE_DATABASE));
  if (result.data?.update_seq === undefined) throw new Error("The source board database did not expose an update sequence.");
  return result.data.update_seq;
};

const sameUpdateSequence = (left, right) => JSON.stringify(left) === JSON.stringify(right);

const requireWritableInventory = (report) => {
  const blockers = [
    report.ambiguousDocuments.length && `${report.ambiguousDocuments.length} ambiguous ownership records`,
    report.malformedOwnership.length && `${report.malformedOwnership.length} malformed ownership records`,
    report.unverifiableOwnership.length && `${report.unverifiableOwnership.length} unverifiable ownership records`,
    report.duplicateAliases.length && `${report.duplicateAliases.length} duplicate alias ownerships`,
    report.orphanedDocuments.length && `${report.orphanedDocuments.length} orphaned relationships`,
    report.unknownDocuments.length && `${report.unknownDocuments.length} unknown document types`,
  ].filter(Boolean);
  if (blockers.length) {
    throw new Error(`Apply is blocked until inventory issues are explicitly resolved: ${blockers.join(", ")}.`);
  }
};

const writeReport = async (reportPath, report) => {
  const output = JSON.stringify(report, null, 2);
  if (reportPath) await writeFile(reportPath, `${output}\n`, { encoding: "utf8", flag: "w" });
  console.log(output);
};

const main = async () => {
  const options = parseArgs(process.argv.slice(2));
  const productionTarget = isBoardMigrationProductionTarget({
    nodeEnv: process.env.NODE_ENV,
    migrationTarget: process.env.COUCHDB_MIGRATION_TARGET,
    migrationUrl: process.env.COUCHDB_MIGRATION_URL,
    host: process.env.COUCHDB_HOST,
    productionHost: process.env.COUCHDB_PRODUCTION_HOST,
  });
  if (options.apply && productionTarget && !options.confirmProduction) {
    throw new Error("Production migration requires --confirm-production-change after the approved backup and change window are verified.");
  }

  const { request, origin, username, password } = resolveCouchOrigin();
  const sourceHead = await request("HEAD", dbPath(SOURCE_DATABASE));
  if (sourceHead.status !== 200) throw new Error("The legacy shared board source database is unavailable.");
  const sourceUpdateSeq = await readSourceUpdateSequence(request);
  const [documents, changes] = await Promise.all([
    readAllDocuments(request, SOURCE_DATABASE),
    readChanges(request, SOURCE_DATABASE),
  ]);
  const tombstones = changes.filter((row) => row.deleted || row.doc?._deleted).map((row) => ({ id: row.id }));
  const conflictDocsById = await readConflictRevisions(request, SOURCE_DATABASE, documents, tombstones);
  let ownershipOverrides = {};
  if (options.ownershipMap) {
    const parsed = JSON.parse(await readFile(options.ownershipMap, "utf8"));
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") throw new Error("Ownership map must be a JSON object from document IDs to church database keys.");
    ownershipOverrides = parsed;
  }
  const inventory = classifyBoardMigrationInventory({ documents, tombstones, conflictDocsById, ownershipOverrides });
  const sourceSequenceAfterInventory = await readSourceUpdateSequence(request);
  if (!sameUpdateSequence(sourceUpdateSeq, sourceSequenceAfterInventory)) {
    throw new Error("The legacy board source changed during inventory; rerun inspection against a stable source before applying.");
  }
  const report = {
    mode: options.apply ? "apply" : "dry-run",
    target: origin,
    sourceDatabase: SOURCE_DATABASE,
    createdAt: new Date().toISOString(),
    sourceConsistency: {
      updateSequence: sourceUpdateSeq,
      unchangedDuringInventory: true,
    },
    inventory: inventory.report,
    destinations: [],
    aliasRegistry: [],
    migrationStatus: options.apply ? "not-started" : "inspection-only",
  };

  if (!options.apply) {
    await writeReport(options.reportPath, report);
    console.log("Inspection only. Pass --apply for a reviewed migration; production writes also require --confirm-production-change.");
    return;
  }

  requireWritableInventory(inventory.report);
  if (!inventory.groups.size) throw new Error("No unambiguous church-owned board documents were found to migrate.");
  const { getServerFirestore, getDoc, setDoc, deleteDoc } = await import("../../authService.js");
  if (!getServerFirestore()) throw new Error("Firestore must be configured to preserve and verify the global public alias registry before migration.");
  const registry = createBoardAliasRegistry({
    getFirestore: getServerFirestore,
    getDoc,
    setDoc,
    deleteDoc,
    requireFirestore: true,
  });

  const sourceSequenceBeforeApply = await readSourceUpdateSequence(request);
  if (!sameUpdateSequence(sourceUpdateSeq, sourceSequenceBeforeApply)) {
    throw new Error("The legacy board source changed after inventory; freeze source writes and rerun before applying.");
  }

  for (const [databaseKey, documentIds] of inventory.groups) {
    const destination = getTenantBoardMigrationDestination(databaseKey);
    const secure = await ensureNewWorshipSyncBoardDatabaseSecure(databaseKey, {
      baseUrl: origin,
      user: username,
      password,
    });
    const allowed = new Set(documentIds);
    const existingIds = await readAllDocumentIds(request, destination);
    const extra = [...existingIds].filter((id) =>
      id !== "_design/worshipsync_board_security" && !allowed.has(id),
    );
    if (extra.length) {
      report.destinations.push({ database: destination, status: "blocked", unexpectedDocumentCount: extra.length });
      throw new Error(`Destination ${destination} already contains documents outside this tenant's source inventory.`);
    }
    const batches = await replicateBoardDocumentIds({
      readSourceLeaves: (id) => readLeaves(request, SOURCE_DATABASE, id),
      readTargetLeaves: (id) => readLeaves(request, destination, id),
      writeTargetLeaves: async (docs) => {
        const result = await request("POST", dbPath(destination, "/_bulk_docs"), { docs, new_edits: false });
        return result.data;
      },
      sourceDatabase: SOURCE_DATABASE,
      targetDatabase: destination,
      documentIds,
      batchSize: options.batchSize,
    });
    const verification = await verifyBoardDocumentIdentities({
      documentIds,
      fetchSourceLeaves: (id) => readLeaves(request, SOURCE_DATABASE, id),
      fetchTargetLeaves: (id) => readLeaves(request, destination, id),
    });
    const mismatchCount = verification.filter((item) => !item.matches).length;
    const targetAfterCopyIds = await readAllDocumentIds(request, destination);
    const extraAfterCopy = [...targetAfterCopyIds].filter((id) =>
      id !== "_design/worshipsync_board_security" && !allowed.has(id),
    );
    if (extraAfterCopy.length) {
      report.destinations.push({ database: destination, status: "blocked-after-copy", unexpectedDocumentCount: extraAfterCopy.length });
      throw new Error(`Destination ${destination} contains unexpected documents after replication.`);
    }
    const sourceSequenceAfterCopy = await readSourceUpdateSequence(request);
    if (!sameUpdateSequence(sourceUpdateSeq, sourceSequenceAfterCopy)) {
      report.destinations.push({ database: destination, status: "source-changed-during-copy" });
      throw new Error("The legacy board source changed while documents were being copied; keep the destination secured and rerun after the source is stable.");
    }
    report.destinations.push({
      database: destination,
      secured: secure.secured,
      created: Boolean(secure.created),
      documentCount: documentIds.length,
      batches,
      verifiedDocumentCount: verification.length - mismatchCount,
      mismatchCount,
      status: mismatchCount ? "verification-failed" : "verified",
    });
    if (mismatchCount) throw new Error(`Document revision or attachment verification failed for ${destination}.`);
  }

  const sourceSequenceBeforeAliasRegistration = await readSourceUpdateSequence(request);
  if (!sameUpdateSequence(sourceUpdateSeq, sourceSequenceBeforeAliasRegistration)) {
    throw new Error("The legacy board source changed before alias registration; the tenant destination was not exposed.");
  }
  for (const alias of inventory.report.aliases) {
    const destination = getTenantBoardMigrationDestination(alias.databaseKey);
    const verifiedAlias = await request("GET", dbPath(destination, `/${encodeURIComponent(`alias:${alias.aliasId}`)}`));
    const verifiedDatabaseKey = verifiedAlias.data?.database
      ? toWorshipSyncContentDbName(verifiedAlias.data.database).slice("worship-sync-".length)
      : "";
    if ((verifiedAlias.data?.type !== "alias" && verifiedAlias.data?.docType !== "board-alias") ||
      (verifiedAlias.data?.type && verifiedAlias.data.type !== "alias") ||
      (verifiedAlias.data?.docType && verifiedAlias.data.docType !== "board-alias") ||
      verifiedAlias.data?.lifecycleState || verifiedAlias.data?.aliasId !== alias.aliasId ||
      verifiedDatabaseKey !== alias.databaseKey) {
      throw new Error(`Migrated alias ${alias.aliasId} does not match the verified tenant ownership.`);
    }
    let registration = await registry.registerExisting(alias.aliasId, alias.databaseKey);
    let status = registration.conflict ? "ownership-conflict" : registration.registered ? "registered" : "already-registered";
    if (
      registration.conflict && registration.existing?.state === "pending" &&
      registration.existing.database === alias.databaseKey
    ) {
      // A prior interrupted create already wrote this tenant's alias. Migration
      // has now verified the destination, so finish the pending reservation.
      const expectedBoardId = registration.existing.creation?.boardId || verifiedAlias.data.currentBoardId;
      const hasExpectedIncarnation = !registration.existing.creation?.boardId ||
        (verifiedAlias.data.incarnationId || verifiedAlias.data.currentBoardId) === expectedBoardId;
      const hasExpectedLifecycle = !registration.existing.creation?.lifecycleRevision ||
        (verifiedAlias.data.creationReservationId === registration.existing.reservationId &&
          verifiedAlias.data.creationLifecycleRevision === registration.existing.creation.lifecycleRevision);
      const recovered = hasExpectedIncarnation && hasExpectedLifecycle && await registry.recoverPending(
        alias.aliasId,
        alias.databaseKey,
        expectedBoardId,
        registration.existing.reservationId,
        { lifecycleRevision: registration.existing.creation?.lifecycleRevision },
      );
      if (recovered) {
        status = "recovered-pending";
        registration = { conflict: false };
      }
    }
    report.aliasRegistry.push({
      aliasId: alias.aliasId,
      database: alias.databaseKey,
      status,
    });
    if (registration.conflict) throw new Error(`The public alias ${alias.aliasId} is already registered to a different church.`);
  }
  const sourceSequenceAfterAliasRegistration = await readSourceUpdateSequence(request);
  report.sourceConsistency.unchangedThroughAliasRegistration = sameUpdateSequence(
    sourceUpdateSeq,
    sourceSequenceAfterAliasRegistration,
  );
  if (!report.sourceConsistency.unchangedThroughAliasRegistration) {
    throw new Error("The legacy board source changed during alias registration; inspect the report and reconcile before exposing more aliases.");
  }
  report.migrationStatus = "complete";
  await writeReport(options.reportPath, report);
  console.log("Source board database retained. No documents or databases were deleted.");
};

main().catch((error) => {
  console.error(`Board migration stopped: ${error?.message || "unknown error"}`);
  process.exitCode = 1;
});
