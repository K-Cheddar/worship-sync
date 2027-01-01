import { normalizeAliasId } from "./boardService.js";
import {
  toWorshipSyncBoardsDbName,
  toWorshipSyncContentDbName,
  WORSHIP_SYNC_TENANT_BOARDS_DB_PREFIX,
} from "./couchDatabaseName.js";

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

const revisionSignature = (doc) => {
  const rev = String(doc?._rev || "");
  const [generationText, revisionHash] = rev.split("-", 2);
  const start = doc?._revisions?.start || 0;
  const ids = Array.isArray(doc?._revisions?.ids) ? doc._revisions.ids : [];
  return {
    rev,
    start,
    ids,
    historyValid: Number(generationText) === start && Boolean(revisionHash) && ids[0] === revisionHash,
    deleted: Boolean(doc?._deleted),
    attachments: attachmentDigests(doc),
  };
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
    lifecycleMarkers: [],
    churches: [],
    orphanedDocuments: [],
    malformedOwnership: [],
    ambiguousDocuments: [],
    unverifiableOwnership: [],
    duplicateAliases: [],
    serverOwnedDesignDocuments: [],
    unknownDocuments: [],
    ownershipOverridesUsed: [],
    tenantDocumentCounts: {},
  };
  const knownType = (doc) => {
    if (doc?.docType === "board-alias-lifecycle" && doc?.type === "alias-lifecycle" &&
      ["creating", "retired"].includes(doc.lifecycleState)) return "lifecycle";
    if (doc?.docType === "board-alias" || doc?.type === "alias") return "alias";
    if (doc?.docType === "board" || doc?.type === "board") return "board";
    if (doc?.docType === "board-post" || doc?.type === "post") return "post";
    return "unknown";
  };
  const addUnique = (items, entry) => {
    if (!items.some((item) => item.id === entry.id && item.reason === entry.reason)) items.push(entry);
  };
  const records = new Map();
  const docsById = new Map();
  const hardAmbiguous = new Set();
  const explicitOwners = new Map();
  const relationshipOwners = new Map();
  const ownership = new Map();
  const addAmbiguous = (id, reason, hard = true) => {
    addUnique(report.ambiguousDocuments, { id, reason });
    if (hard) hardAmbiguous.add(id);
  };
  const addUnverifiable = (id, reason) => addUnique(report.unverifiableOwnership, { id, reason });
  const addMalformed = (id, reason) => addUnique(report.malformedOwnership, { id, reason });
  const addOrphan = (id, reason) => addUnique(report.orphanedDocuments, { id, reason });
  const addOwner = (id, rawDatabase, { deleted = false } = {}) => {
    if (!rawDatabase) {
      if (!deleted) {
        addMalformed(id, "live-revision-missing-database-owner");
        addUnverifiable(id, "live-revision-owner-is-missing");
      }
      return;
    }
    try {
      const owner = canonicalKey(rawDatabase);
      const values = explicitOwners.get(id) || new Set();
      values.add(owner);
      explicitOwners.set(id, values);
    } catch {
      addMalformed(id, deleted ? "deleted-revision-has-invalid-owner" : "live-revision-has-invalid-owner");
      addUnverifiable(id, "revision-owner-could-not-be-verified");
    }
  };

  for (const doc of documents) {
    if (!doc?._id) continue;
    docsById.set(doc._id, doc);
    if (doc._conflicts?.length) report.conflictDocumentCount += 1;
    report.attachmentCount += Object.keys(doc._attachments || {}).length;
    if (doc._id.startsWith("_design/")) {
      report.serverOwnedDesignDocuments.push({ id: doc._id });
      continue;
    }
    if (doc._id.startsWith("_local/")) continue;

    const suppliedLeaves = conflictDocsById.get(doc._id) || [];
    const revisions = [...new Map([doc, ...suppliedLeaves].map((revision, index) => [
      revision?._rev || `no-rev:${index}:${JSON.stringify(revision)}`,
      revision,
    ])).values()];
    const liveRevisions = revisions.filter((revision) => !revision?._deleted);
    const leafTypes = new Set(liveRevisions.map(knownType));
    const type = [...leafTypes].find((value) => value !== "unknown") || "unknown";
    const record = {
      id: doc._id,
      type,
      revisions,
      liveRevisions,
      ownerKeys: new Set(),
      aliasIds: new Set(),
      boardIds: new Set(),
      referencedBoardIds: new Set(),
      identityValid: true,
      deletedRevisionOwnershipMissing: false,
    };
    records.set(doc._id, record);

    if (doc._conflicts?.length && suppliedLeaves.length < doc._conflicts.length + 1) {
      addUnverifiable(doc._id, "conflicting-leaf-revisions-could-not-be-inspected");
    }
    if (leafTypes.size > 1) {
      addAmbiguous(doc._id, "conflicting-revision-document-types");
    }
    if (!liveRevisions.length) {
      addUnverifiable(doc._id, "document-has-no-inspectable-live-leaf");
    }
    if (type === "unknown") {
      addUnique(report.unknownDocuments, { id: doc._id, reason: "unrecognized-document-type" });
    }

    for (const revision of revisions) {
      const deleted = Boolean(revision?._deleted);
      if (deleted) {
        if (!revision.database) record.deletedRevisionOwnershipMissing = true;
        addOwner(doc._id, revision.database, { deleted: true });
      }
      if (!deleted) addOwner(doc._id, revision.database);
      if (!deleted && type !== "unknown" && knownType(revision) !== type) {
        addAmbiguous(doc._id, "conflicting-revision-document-types");
        record.identityValid = false;
        continue;
      }
      if (deleted || type === "unknown") continue;

      if (type === "lifecycle") {
        const aliasId = String(revision._id || "").slice("alias:".length);
        if (!revision._id?.startsWith("alias:") || !aliasId ||
          !["creating", "retired"].includes(revision.lifecycleState)) {
          addMalformed(doc._id, "malformed-alias-lifecycle-marker");
          record.identityValid = false;
        }
        if (revision.lifecycleState === "retired" &&
          ["aliasId", "title", "currentBoardId", "history", "sessions", "presentationFontScale", "posts", "participants"]
            .some((field) => Object.hasOwn(revision, field))) {
          addMalformed(doc._id, "retired-alias-marker-retains-board-content");
          record.identityValid = false;
        }
        continue;
      }

      if (type === "alias") {
        const aliasId = normalizeAliasId(String(revision.aliasId || ""));
        if (!aliasId || revision._id !== `alias:${aliasId}` || aliasId !== revision.aliasId) {
          addMalformed(doc._id, "malformed-alias-identity");
          record.identityValid = false;
        } else record.aliasIds.add(aliasId);
        for (const boardId of [revision.currentBoardId, ...(Array.isArray(revision.history) ? revision.history : [])]) {
          if (typeof boardId === "string" && boardId.trim()) record.referencedBoardIds.add(boardId);
        }
      } else if (type === "board") {
        const aliasId = normalizeAliasId(String(revision.aliasId || ""));
        if (!revision.id || revision._id !== `board:${revision.id}` || !aliasId || aliasId !== revision.aliasId) {
          addMalformed(doc._id, "malformed-board-identity-or-alias");
          record.identityValid = false;
        } else {
          record.boardIds.add(revision.id);
          record.aliasIds.add(aliasId);
        }
      } else if (type === "post") {
        const aliasId = normalizeAliasId(String(revision.aliasId || ""));
        if (!revision.id || !revision.boardId || revision._id !== `post:${revision.boardId}:${revision.id}` || !aliasId || aliasId !== revision.aliasId) {
          addMalformed(doc._id, "malformed-post-identity-or-alias");
          record.identityValid = false;
        } else {
          record.boardIds.add(revision.boardId);
          record.aliasIds.add(aliasId);
        }
      }
    }

    record.ownerKeys = explicitOwners.get(doc._id) || new Set();
    record.liveRevisionOwnerCount = record.liveRevisions.filter((revision) => {
      try { canonicalKey(revision.database); return true; }
      catch { return false; }
    }).length;
    if (record.ownerKeys.size > 1) {
      addAmbiguous(doc._id, "conflicting-tenant-ownership-across-revisions");
    }
    if (record.type !== "unknown" && record.liveRevisions.length && record.liveRevisionOwnerCount !== record.liveRevisions.length) {
      addUnverifiable(doc._id, "not-every-live-leaf-has-verifiable-tenant-ownership");
    }
    if ((type === "board" || type === "post") && record.aliasIds.size > 1) {
      addAmbiguous(doc._id, `${type}-revisions-have-conflicting-alias-relationships`);
    }
    if (type === "post" && record.boardIds.size > 1) {
      addAmbiguous(doc._id, "post-revisions-have-conflicting-board-relationships");
    }
  }

  const tombstoneIds = new Set();
  for (const tombstone of tombstones) {
    const id = String(tombstone?.id || tombstone?._id || "");
    if (id && !docsById.has(id)) tombstoneIds.add(id);
  }
  for (const id of tombstoneIds) {
    if (id.startsWith("_design/") || id.startsWith("_local/")) continue;
    if (!records.has(id)) {
      const revisions = conflictDocsById.get(id) || [];
      for (const revision of revisions) addOwner(id, revision?.database, { deleted: Boolean(revision?._deleted) });
      const ownerKeys = explicitOwners.get(id) || new Set();
      if (ownerKeys.size > 1) addAmbiguous(id, "deleted-revisions-have-conflicting-tenant-ownership");
      records.set(id, {
        id,
        type: id.startsWith("alias:") ? "alias" : id.startsWith("board:") ? "board" : id.startsWith("post:") ? "post" : "unknown",
        revisions,
        liveRevisions: revisions.filter((revision) => !revision?._deleted),
        ownerKeys,
        aliasIds: new Set(),
        boardIds: new Set(),
        referencedBoardIds: new Set(),
        identityValid: false,
        tombstoneOnly: true,
      });
    }
  }

  const aliasRecords = new Map();
  const boardRecords = new Map();
  for (const record of records.values()) {
    if (record.type === "alias" && record.aliasIds.size === 1) {
      const aliasId = [...record.aliasIds][0];
      if (!aliasRecords.has(aliasId)) aliasRecords.set(aliasId, record);
      else {
        const prior = aliasRecords.get(aliasId);
        addUnique(report.duplicateAliases, {
          aliasId,
          databases: [...new Set([...prior.ownerKeys, ...record.ownerKeys])].sort(),
        });
        addAmbiguous(prior.id, "duplicate-alias-identity");
        addAmbiguous(record.id, "duplicate-alias-identity");
      }
    }
    if (record.type === "lifecycle" && record.liveRevisions.length === 1 &&
      record.liveRevisions[0].lifecycleState === "retired" && record.identityValid &&
      record.ownerKeys.size === 1) {
      report.lifecycleMarkers.push({
        id: record.id,
        database: [...record.ownerKeys][0],
        state: "retired",
      });
    }
    if (record.type === "board" && record.boardIds.size === 1) {
      boardRecords.set([...record.boardIds][0], record);
    }
  }

  const referencedAliasIdsByBoard = new Map();
  for (const [aliasId, record] of aliasRecords) {
    for (const boardId of record.referencedBoardIds) {
      const aliasesForBoard = referencedAliasIdsByBoard.get(boardId) || new Set();
      aliasesForBoard.add(aliasId);
      referencedAliasIdsByBoard.set(boardId, aliasesForBoard);
      if (record.ownerKeys.size === 1) {
        const owners = relationshipOwners.get(`board:${boardId}`) || new Set();
        owners.add([...record.ownerKeys][0]);
        relationshipOwners.set(`board:${boardId}`, owners);
      }
    }
    if (record.ownerKeys.size === 1 && record.aliasIds.size === 1) {
      relationshipOwners.set(record.id, new Set(record.ownerKeys));
    }
  }

  for (const record of boardRecords.values()) {
    const aliasId = record.aliasIds.size === 1 ? [...record.aliasIds][0] : "";
    const aliasRecord = aliasRecords.get(aliasId);
    const boardId = [...record.boardIds][0];
    if (!aliasRecord) {
      if (!record.tombstoneOnly) addOrphan(record.id, "board-alias-is-missing");
      const aliasesReferencingBoard = referencedAliasIdsByBoard.get(boardId) || new Set();
      for (const referencedAliasId of aliasesReferencingBoard) {
        const ownerSet = aliasRecords.get(referencedAliasId)?.ownerKeys || new Set();
        for (const owner of ownerSet) {
          const owners = relationshipOwners.get(record.id) || new Set();
          owners.add(owner);
          relationshipOwners.set(record.id, owners);
        }
      }
      continue;
    }
    if (!aliasRecord.referencedBoardIds.has(boardId)) {
      addAmbiguous(record.id, "board-is-not-referenced-by-its-alias");
    }
    if (record.ownerKeys.size && aliasRecord.ownerKeys.size &&
      [...record.ownerKeys].some((owner) => !aliasRecord.ownerKeys.has(owner))) {
      addAmbiguous(record.id, "board-owner-disagrees-with-alias");
      addAmbiguous(aliasRecord.id, "alias-owner-disagrees-with-board");
    }
    const owners = relationshipOwners.get(record.id) || new Set();
    for (const owner of aliasRecord.ownerKeys) owners.add(owner);
    for (const owner of record.ownerKeys) owners.add(owner);
    relationshipOwners.set(record.id, owners);
  }

  for (const record of boardRecords.values()) {
    if (record.ownerKeys.size !== 1) continue;
    for (const aliasId of record.aliasIds) {
      const aliasDocumentId = `alias:${aliasId}`;
      const owners = relationshipOwners.get(aliasDocumentId) || new Set();
      for (const owner of record.ownerKeys) owners.add(owner);
      relationshipOwners.set(aliasDocumentId, owners);
    }
  }

  for (const record of records.values()) {
    if (record.type !== "post" || record.tombstoneOnly) continue;
    const firstRevision = record.liveRevisions[0];
    const boardId = firstRevision?.boardId;
    const aliasId = record.aliasIds.size === 1 ? [...record.aliasIds][0] : "";
    const boardRecord = boardRecords.get(boardId);
    const aliasRecord = aliasRecords.get(aliasId);
    if (!boardRecord || !aliasRecord) addOrphan(record.id, "post-board-or-alias-is-missing");
    if (boardRecord && aliasId && !boardRecord.aliasIds.has(aliasId)) {
      addAmbiguous(record.id, "post-alias-disagrees-with-board");
    }
    for (const relatedRecord of [boardRecord, aliasRecord].filter(Boolean)) {
      if (record.ownerKeys.size && relatedRecord.ownerKeys.size &&
        [...record.ownerKeys].some((owner) => !relatedRecord.ownerKeys.has(owner))) {
        addAmbiguous(record.id, "post-owner-disagrees-with-board-or-alias");
        addAmbiguous(relatedRecord.id, "related-post-has-conflicting-owner");
      }
      const owners = relationshipOwners.get(record.id) || new Set();
      for (const owner of relatedRecord.ownerKeys) owners.add(owner);
      relationshipOwners.set(record.id, owners);
    }
    if (record.ownerKeys.size) relationshipOwners.set(record.id, new Set(record.ownerKeys));
  }

  for (const [boardId, aliasIds] of referencedAliasIdsByBoard) {
    const boardRecord = boardRecords.get(boardId);
    if (boardRecord) continue;
    const tombstoneId = `board:${boardId}`;
    if (!tombstoneIds.has(tombstoneId)) {
      for (const aliasId of aliasIds) addOrphan(`alias:${aliasId}`, "alias-references-missing-board");
    }
  }

  for (const record of records.values()) {
    if (!record.deletedRevisionOwnershipMissing || record.tombstoneOnly) continue;
    const relatedOwners = relationshipOwners.get(record.id) || new Set();
    const relationBlocked = record.identityValid === false ||
      report.ambiguousDocuments.some((item) => item.id === record.id) ||
      report.malformedOwnership.some((item) => item.id === record.id) ||
      report.orphanedDocuments.some((item) => item.id === record.id) ||
      report.unknownDocuments.some((item) => item.id === record.id);
    if (record.ownerKeys.size !== 1 || relatedOwners.size !== 1 ||
      !relatedOwners.has([...record.ownerKeys][0]) || relationBlocked) {
      addUnverifiable(record.id, "deleted-revision-owner-is-not-verified-by-relationship");
    }
  }

  const inferTombstoneOwner = (id) => {
    const record = records.get(id);
    if (id.startsWith("alias:")) {
      return aliasRecords.get(normalizeAliasId(id.slice("alias:".length)))?.ownerKeys?.size === 1
        ? [...aliasRecords.get(normalizeAliasId(id.slice("alias:".length))).ownerKeys][0]
        : undefined;
    }
    if (id.startsWith("board:")) {
      const boardId = id.slice("board:".length);
      const owners = relationshipOwners.get(id) || new Set();
      return owners.size === 1 ? [...owners][0] : undefined;
    }
    if (id.startsWith("post:")) {
      const boardId = id.slice("post:".length).split(":", 1)[0];
      const board = boardRecords.get(boardId);
      const ownerCandidates = new Set(relationshipOwners.get(`board:${boardId}`) || []);
      if (board) {
        for (const aliasId of board.aliasIds) {
          for (const owner of aliasRecords.get(aliasId)?.ownerKeys || []) ownerCandidates.add(owner);
        }
      }
      return ownerCandidates.size === 1 ? [...ownerCandidates][0] : undefined;
    }
    return undefined;
  };

  for (const id of tombstoneIds) {
    if (id.startsWith("_design/") || id.startsWith("_local/")) continue;
    const record = records.get(id);
    const inferred = inferTombstoneOwner(id);
    if (record?.ownerKeys?.size > 1) {
      addAmbiguous(id, "deleted-revisions-have-conflicting-tenant-ownership");
    } else {
      const explicitOwner = record?.ownerKeys?.size === 1 ? [...record.ownerKeys][0] : undefined;
      if (explicitOwner && inferred && explicitOwner !== inferred) {
        addAmbiguous(id, "tombstone-owner-disagrees-with-verified-relationship");
      } else if (explicitOwner || inferred) {
        const owner = explicitOwner || inferred;
        ownership.set(id, owner);
        relationshipOwners.set(id, new Set([inferred || owner]));
      } else addAmbiguous(id, "tombstone-has-no-verifiable-tenant-owner", false);
    }
  }

  for (const record of records.values()) {
    if (record.type === "unknown" || record.tombstoneOnly) continue;
    if (record.ownerKeys.size === 1) ownership.set(record.id, [...record.ownerKeys][0]);
    const relationOwners = relationshipOwners.get(record.id);
    if (record.ownerKeys.size === 1 && relationOwners?.size &&
      [...relationOwners].some((owner) => owner !== [...record.ownerKeys][0])) {
      addAmbiguous(record.id, "verified-relationship-disagrees-with-revision-owner");
    }
  }

  const knownDocumentIds = new Set([...docsById.keys(), ...tombstoneIds]);
  for (const [docId, rawDatabase] of Object.entries(ownershipOverrides)) {
    if (!knownDocumentIds.has(docId)) {
      addMalformed(docId, "ownership-override-does-not-match-an-inventory-document");
      continue;
    }
    let database;
    try { database = canonicalKey(rawDatabase); }
    catch {
      addMalformed(docId, "invalid-ownership-override");
      continue;
    }
    const owners = explicitOwners.get(docId) || new Set();
    const relatedOwners = relationshipOwners.get(docId) || new Set();
    if (hardAmbiguous.has(docId) || [...owners, ...relatedOwners].some((owner) => owner !== database)) {
      addAmbiguous(docId, "ownership-override-conflicts-with-revision-or-relationship-evidence");
      continue;
    }
    ownership.set(docId, database);
    report.ownershipOverridesUsed.push({ id: docId, database });
    report.ambiguousDocuments = report.ambiguousDocuments.filter((item) => item.id !== docId);
    report.unverifiableOwnership = report.unverifiableOwnership.filter((item) => item.id !== docId);
    report.orphanedDocuments = report.orphanedDocuments.filter((item) => item.id !== docId);
    report.unknownDocuments = report.unknownDocuments.filter((item) => item.id !== docId);
    report.malformedOwnership = report.malformedOwnership.filter((item) =>
      item.id !== docId || item.reason !== "live-revision-missing-database-owner",
    );
  }

  for (const [docId, owners] of explicitOwners) {
    if (owners.size > 1) addAmbiguous(docId, "conflicting-tenant-ownership-across-revisions");
  }
  for (const [aliasId, record] of aliasRecords) {
    const docId = `alias:${aliasId}`;
    const owner = ownership.get(docId);
    if (owner && !hardAmbiguous.has(docId) && !report.ambiguousDocuments.some((item) => item.id === docId) &&
      !report.unverifiableOwnership.some((item) => item.id === docId) &&
      !report.orphanedDocuments.some((item) => item.id === docId) &&
      !report.malformedOwnership.some((item) => item.id === docId)) {
      report.aliases.push({ aliasId, database: owner, databaseKey: owner });
    }
    if (record.ownerKeys.size > 1) addAmbiguous(docId, "alias-leaves-have-conflicting-tenant-ownership");
  }

  const blockedIds = new Set([
    ...report.ambiguousDocuments.map((item) => item.id),
    ...report.unverifiableOwnership.map((item) => item.id),
    ...report.malformedOwnership.map((item) => item.id),
    ...report.orphanedDocuments.map((item) => item.id),
    ...report.unknownDocuments.map((item) => item.id),
  ]);
  const groups = new Map();
  for (const [docId, database] of ownership) {
    if (!knownDocumentIds.has(docId) || blockedIds.has(docId)) continue;
    const ids = groups.get(database) || new Set();
    ids.add(docId);
    groups.set(database, ids);
  }
  report.aliases.sort((a, b) => a.aliasId.localeCompare(b.aliasId));
  report.churches = [...groups.keys()].sort();
  report.tenantDocumentCounts = Object.fromEntries(
    [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([database, ids]) => [database, ids.size]),
  );
  report.ambiguousDocuments = [...new Map(report.ambiguousDocuments.map((item) => [`${item.id}:${item.reason}`, item])).values()];
  return { report, groups: new Map([...groups].map(([key, ids]) => [key, [...ids].sort()])), ownership };
};

export const getBoardMigrationBatchSize = (value) => {
  const size = Number(value ?? BATCH_SIZE_DEFAULT);
  if (!Number.isInteger(size) || size < 1 || size > 500) {
    throw new Error("Migration batch size must be an integer from 1 through 500.");
  }
  return size;
};

export const replicateBoardDocumentIds = async ({
  readSourceLeaves,
  readTargetLeaves,
  writeTargetLeaves,
  sourceDatabase = LEGACY_BOARD_DATABASE,
  targetDatabase,
  documentIds,
  batchSize = BATCH_SIZE_DEFAULT,
}) => {
  if (sourceDatabase !== LEGACY_BOARD_DATABASE) throw new Error("Board migration source must be the legacy shared board database.");
  const expectedPrefix = WORSHIP_SYNC_TENANT_BOARDS_DB_PREFIX;
  if (!new RegExp(`^${expectedPrefix.replaceAll("$", "\\$")}[a-z0-9][a-z0-9_-]{0,198}$`).test(String(targetDatabase || ""))) {
    throw new Error("Board migration destination is not a tenant board database.");
  }
  if (typeof readSourceLeaves !== "function" || typeof readTargetLeaves !== "function" || typeof writeTargetLeaves !== "function") {
    throw new Error("Board migration requires authenticated source reads, destination reads, and revision writes.");
  }
  const size = getBoardMigrationBatchSize(batchSize);
  const batches = [];
  for (let start = 0; start < documentIds.length; start += size) {
    const ids = documentIds.slice(start, start + size);
    const revisions = [];
    for (const id of ids) {
      const leaves = await readSourceLeaves(id);
      if (!Array.isArray(leaves) || !leaves.length || leaves.some((leaf) => !revisionSignature(leaf).historyValid)) {
        throw new Error(`CouchDB did not return complete source revision history for ${id}.`);
      }
      revisions.push(...leaves);
    }
    const result = await writeTargetLeaves(revisions);
    const resultRows = Array.isArray(result) ? result : result && typeof result === "object" ? [result] : [];
    const failures = resultRows.filter((row) => row?.error);
    const verification = await verifyBoardDocumentIdentities({
      documentIds: ids,
      fetchSourceLeaves: readSourceLeaves,
      fetchTargetLeaves: readTargetLeaves,
    });
    const mismatches = verification.filter((item) => !item.matches).map((item) => item.id);
    if (mismatches.length) {
      const rejectedIds = failures.map((row) => String(row.id || "unknown-document"));
      const rejectedDetail = rejectedIds.length ? `; CouchDB returned write errors for ${rejectedIds.join(", ")}` : "";
      throw new Error(`CouchDB revision readback did not match the source for ${mismatches.join(", ")}${rejectedDetail}.`);
    }
    batches.push({
      documentCount: ids.length,
      revisionCount: revisions.length,
      verifiedDocumentCount: verification.length,
      reconciledWriteFailureCount: failures.length,
    });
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
    const matches = sourceSignature.length > 0 &&
      sourceSignature.every((revision) => revision.historyValid) &&
      targetSignature.every((revision) => revision.historyValid) &&
      JSON.stringify(sourceSignature) === JSON.stringify(targetSignature);
    results.push({ id, matches, sourceRevisions: sourceSignature.length, targetRevisions: targetSignature.length });
  }
  return results;
};

export const getTenantBoardMigrationDestination = (databaseKey) => toWorshipSyncBoardsDbName(databaseKey);

