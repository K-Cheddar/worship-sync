import { normalizeAliasId } from "./boardService.js";
import { toWorshipSyncBoardsDbName, toWorshipSyncContentDbName } from "./couchDatabaseName.js";

const LEGACY_BOARD_DATABASE = "worship-sync-boards";
const BATCH_SIZE_DEFAULT = 100;

const canonicalKey = (value) => {
  const name = toWorshipSyncContentDbName(value);
  return name.slice("worship-sync-".length);
};

const hostnameFromTarget = (value) => {
  const target = String(value || "").trim();
  if (!target) return "";
  try {
    return new URL(target.includes("://") ? target : `https://${target}`).hostname.toLowerCase();
  } catch {
    return "";
  }
};

export const isBoardMigrationProductionTarget = ({
  nodeEnv,
  migrationTarget,
  migrationUrl,
  host,
  productionHost,
} = {}) => {
  if (String(nodeEnv || "").toLowerCase() === "production" ||
    String(migrationTarget || "").toLowerCase() === "production") return true;
  const configuredProductionHost = hostnameFromTarget(productionHost);
  const configuredTargetHost = hostnameFromTarget(migrationUrl || host);
  return Boolean(configuredProductionHost && configuredTargetHost === configuredProductionHost);
};

const attachmentDigests = (doc) => Object.fromEntries(
  Object.entries(doc?._attachments || {})
    .map(([name, value]) => [name, value?.digest || ""])
    .sort(([left], [right]) => left.localeCompare(right)),
);

const revisionSignature = (doc) => ({
  rev: doc?._rev || "",
  start: doc?._revisions?.start || 0,
  ids: Array.isArray(doc?._revisions?.ids) ? doc._revisions.ids : [],
  deleted: Boolean(doc?._deleted),
  attachments: attachmentDigests(doc),
});

const assignOwnership = (ownership, docId, database, report) => {
  if (!database) return;
  try {
    const key = canonicalKey(database);
    const current = ownership.get(docId);
    if (current && current !== key) {
      report.ambiguousDocuments.push({ id: docId, reason: "conflicting-tenant-ownership" });
      ownership.delete(docId);
      return;
    }
    ownership.set(docId, key);
  } catch {
    report.malformedOwnership.push({ id: docId, reason: "invalid-database-key" });
  }
};

/** Inventory only, using the board document relationships and explicit overrides. */
export const classifyBoardMigrationInventory = ({
  documents = [],
  tombstones = [],
  conflictDocsById = new Map(),
  ownershipOverrides = {},
} = {}) => {
  const report = {
    sourceDatabase: LEGACY_BOARD_DATABASE,
    documentCount: documents.length + tombstones.length,
    liveDocumentCount: documents.length,
    tombstoneCount: tombstones.length,
    conflictDocumentCount: 0,
    attachmentCount: 0,
    aliases: [],
    churches: [],
    orphanedDocuments: [],
    malformedOwnership: [],
    ambiguousDocuments: [],
    duplicateAliases: [],
    serverOwnedDesignDocuments: [],
    unknownDocuments: [],
    ownershipOverridesUsed: [],
    tenantDocumentCounts: {},
  };
  const aliases = new Map();
  const boardOwners = new Map();
  const aliasBoards = new Map();
  const ownership = new Map();
  const docsById = new Map(documents.map((doc) => [doc?._id, doc]));

  for (const doc of documents) {
    if (!doc?._id) continue;
    if (doc._conflicts?.length) report.conflictDocumentCount += 1;
    report.attachmentCount += Object.keys(doc._attachments || {}).length;
    if (doc._id.startsWith("_design/")) {
      report.serverOwnedDesignDocuments.push({ id: doc._id });
      continue;
    }
    if (doc._id.startsWith("_local/")) continue;
    if (doc.docType === "board-alias" || doc.type === "alias") {
      const aliasId = normalizeAliasId(String(doc.aliasId || ""));
      if (!aliasId || doc._id !== `alias:${aliasId}` || aliasId !== doc.aliasId) {
        report.malformedOwnership.push({ id: doc._id, reason: "malformed-alias-identity" });
        continue;
      }
      const aliasOwnerKeys = new Set();
      let invalidRevisionOwner = false;
      const revisions = [doc, ...(conflictDocsById.get(doc._id) || [])];
      for (const revision of revisions) {
        try { aliasOwnerKeys.add(canonicalKey(revision.database)); }
        catch {
          invalidRevisionOwner = true;
          report.malformedOwnership.push({ id: doc._id, reason: "missing-or-invalid-alias-database" });
        }
      }
      if (aliasOwnerKeys.size !== 1 || invalidRevisionOwner) {
        report.ambiguousDocuments.push({ id: doc._id, reason: "alias-conflict-has-ambiguous-ownership" });
        continue;
      }
      const owner = [...aliasOwnerKeys][0];
      if (aliases.has(aliasId) && aliases.get(aliasId) !== owner) {
        report.duplicateAliases.push({ aliasId, databases: [aliases.get(aliasId), owner].sort() });
        report.ambiguousDocuments.push({ id: doc._id, reason: "duplicate-alias-ownership" });
        continue;
      }
      aliases.set(aliasId, owner);
      const relatedBoards = new Set([doc.currentBoardId, ...(Array.isArray(doc.history) ? doc.history : [])].filter(Boolean));
      aliasBoards.set(aliasId, relatedBoards);
      for (const boardId of relatedBoards) {
        const existingOwner = boardOwners.get(boardId);
        if (existingOwner && existingOwner !== owner) {
          report.ambiguousDocuments.push({ id: `board:${boardId}`, reason: "board-referenced-by-multiple-tenants" });
          boardOwners.delete(boardId);
        } else boardOwners.set(boardId, owner);
      }
      assignOwnership(ownership, doc._id, owner, report);
      report.aliases.push({ aliasId, database: doc.database, databaseKey: owner });
      continue;
    }
    if (doc.docType === "board" || doc.type === "board") {
      if (!doc.id || doc._id !== `board:${doc.id}`) {
        report.malformedOwnership.push({ id: doc._id, reason: "malformed-board-identity" });
        continue;
      }
      assignOwnership(ownership, doc._id, doc.database, report);
      let owner;
      try { owner = canonicalKey(doc.database); } catch { owner = undefined; }
      if (owner) {
        const aliasOwner = aliases.get(normalizeAliasId(String(doc.aliasId || "")));
        if (aliasOwner && aliasOwner !== owner) {
          report.ambiguousDocuments.push({ id: doc._id, reason: "board-owner-disagrees-with-alias" });
          ownership.delete(doc._id);
        } else boardOwners.set(doc.id, owner);
      } else report.malformedOwnership.push({ id: doc._id, reason: "board-owner-missing" });
      continue;
    }
    if (doc.docType === "board-post" || doc.type === "post") {
      if (!doc.id || !doc.boardId || doc._id !== `post:${doc.boardId}:${doc.id}`) {
        report.malformedOwnership.push({ id: doc._id, reason: "malformed-post-identity" });
        continue;
      }
      assignOwnership(ownership, doc._id, doc.database, report);
      let owner;
      try { owner = canonicalKey(doc.database); } catch { owner = undefined; }
      const boardOwner = boardOwners.get(doc.boardId);
      const aliasOwner = aliases.get(normalizeAliasId(String(doc.aliasId || "")));
      if (!owner) {
        report.malformedOwnership.push({ id: doc._id, reason: "post-owner-missing" });
        continue;
      }
      if ((boardOwner && boardOwner !== owner) || (aliasOwner && aliasOwner !== owner)) {
        report.ambiguousDocuments.push({ id: doc._id, reason: "post-owner-disagrees-with-board-or-alias" });
        ownership.delete(doc._id);
        continue;
      }
      if (!boardOwner || !aliasOwner) report.orphanedDocuments.push({ id: doc._id, reason: "post-board-or-alias-missing" });
      continue;
    }
    report.unknownDocuments.push({ id: doc._id, reason: "unrecognized-document-type" });
  }

  for (const tombstone of tombstones) {
    const docId = String(tombstone?.id || tombstone?._id || "");
    if (!docId) continue;
    let inferred;
    if (docId.startsWith("alias:")) inferred = aliases.get(normalizeAliasId(docId.slice("alias:".length)));
    else if (docId.startsWith("board:")) inferred = boardOwners.get(docId.slice("board:".length));
    else if (docId.startsWith("post:")) inferred = boardOwners.get(docId.slice("post:".length).split(":", 1)[0]);
    if (inferred) assignOwnership(ownership, docId, inferred, report);
    else report.ambiguousDocuments.push({ id: docId, reason: "tombstone-has-no-safe-tenant-owner" });
  }

  for (const [docId, rawDatabase] of Object.entries(ownershipOverrides)) {
    try {
      const database = canonicalKey(rawDatabase);
      ownership.set(docId, database);
      report.ownershipOverridesUsed.push({ id: docId, database });
      report.ambiguousDocuments = report.ambiguousDocuments.filter((item) => item.id !== docId);
      report.malformedOwnership = report.malformedOwnership.filter((item) => item.id !== docId);
      report.unknownDocuments = report.unknownDocuments.filter((item) => item.id !== docId);
    } catch {
      report.malformedOwnership.push({ id: docId, reason: "invalid-ownership-override" });
    }
  }

  const groups = new Map();
  for (const [docId, database] of ownership) {
    if (!docsById.has(docId) && !tombstones.some((item) => (item?.id || item?._id) === docId)) continue;
    if (report.ambiguousDocuments.some((item) => item.id === docId)) continue;
    const ids = groups.get(database) || new Set();
    ids.add(docId);
    groups.set(database, ids);
  }
  report.aliases.sort((a, b) => a.aliasId.localeCompare(b.aliasId));
  report.churches = [...groups.keys()].sort();
  report.tenantDocumentCounts = Object.fromEntries(
    [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([database, ids]) => [database, ids.size]),
  );
  report.ambiguousDocuments = [...new Map(report.ambiguousDocuments.map((item) => [item.id, item])).values()];
  return { report, groups: new Map([...groups].map(([key, ids]) => [key, [...ids].sort()])), ownership };
};

export const getBoardMigrationBatchSize = (value) => {
  const size = Number(value ?? BATCH_SIZE_DEFAULT);
  if (!Number.isInteger(size) || size < 1 || size > 500) {
    throw new Error("Migration batch size must be an integer from 1 through 500.");
  }
  return size;
};

export const replicateBoardDocumentIds = async ({ request, sourceDatabase = LEGACY_BOARD_DATABASE, targetDatabase, documentIds, batchSize = BATCH_SIZE_DEFAULT }) => {
  if (sourceDatabase !== LEGACY_BOARD_DATABASE) throw new Error("Board migration source must be the legacy shared board database.");
  const expectedPrefix = "worship-sync-boards-";
  if (!String(targetDatabase || "").startsWith(expectedPrefix)) throw new Error("Board migration destination is not a tenant board database.");
  const size = getBoardMigrationBatchSize(batchSize);
  const batches = [];
  for (let start = 0; start < documentIds.length; start += size) {
    const ids = documentIds.slice(start, start + size);
    const result = await request("POST", "_replicate", {
      source: sourceDatabase,
      target: targetDatabase,
      doc_ids: ids,
      create_target: false,
    });
    if (!result || result.ok !== true) throw new Error("CouchDB replication did not confirm a board migration batch.");
    batches.push({ documentCount: ids.length, historyCount: Array.isArray(result.history) ? result.history.length : 0 });
  }
  return batches;
};

export const verifyBoardDocumentIdentities = async ({ fetchSourceLeaves, fetchTargetLeaves, documentIds }) => {
  const results = [];
  for (const id of documentIds) {
    const [source, target] = await Promise.all([fetchSourceLeaves(id), fetchTargetLeaves(id)]);
    const normalize = (leaves) => leaves.map(revisionSignature).sort((a, b) => a.rev.localeCompare(b.rev));
    const sourceSignature = normalize(source);
    const targetSignature = normalize(target);
    const matches = JSON.stringify(sourceSignature) === JSON.stringify(targetSignature);
    results.push({ id, matches, sourceRevisions: sourceSignature.length, targetRevisions: targetSignature.length });
  }
  return results;
};

export const getTenantBoardMigrationDestination = (databaseKey) => toWorshipSyncBoardsDbName(databaseKey);

