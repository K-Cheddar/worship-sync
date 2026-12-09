import PouchDB from "pouchdb-browser";
import { recordVerifiedInitialContentReplication } from "./contentReplicationActivity";
import {
  isPathologicalRevisionTree,
  type ContentRecoveryMetrics,
  type LocalRevisionLeaf,
  type RevisionTreeMetrics,
} from "./contentRevisionTree";

export const CONTENT_DATABASE_RECOVERY_VERSION = 1;
export const CONTENT_DATABASE_RECOVERY_ROLLBACK_MS = 30 * 24 * 60 * 60 * 1000;
const RECOVERY_STATE_DATABASE = "worshipsync-content-recovery-state";
const RECOVERY_STATE_STORE = "states";
const MAX_REVS_DIFF_REVISIONS = 100;
const MAX_REVS_DIFF_BYTES = 64 * 1024;
const MAX_ATTACHMENT_BYTES_PER_REVISION = 64 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES_PER_RECOVERY = 512 * 1024 * 1024;
const MEDIA_DOCUMENT_ID = "media";
const APP_REPLICATION_MARKER_ID = "_local/worship-sync-initial-content-replication-v1";
const KNOWN_POUCH_LOCAL_DOCUMENTS = new Set([
  APP_REPLICATION_MARKER_ID,
  "_local/compaction",
  "_local/purges",
  "_local/_pouch_dependentDbs",
  "_local/purgeSeq",
  "_local/lastSeq",
]);

export type ContentRecoveryStatus = "disabled" | "healthy" | "optimizing" | "complete" | "deferred";
export type ContentRecoveryReason =
  | "inspection-incomplete"
  | "recovery-unsupported"
  | "local-state-unaccounted"
  | "multiple-contexts"
  | "revision-audit-incomplete"
  | "revision-content-unavailable"
  | "local-revisions-not-acknowledged"
  | "replacement-missing-after-cutover"
  | "local-database-changed"
  | "replication-incomplete"
  | "replacement-verification-failed"
  | "network-or-authentication"
  | "recovery-disabled-after-deferral"
  | "recovery-state-unavailable";

export type ContentDatabaseRecoveryRecord = {
  key: string;
  tenantId: string;
  baseDatabaseName: string;
  version: number;
  status: "healthy" | "eligible" | "running" | "complete" | "deferred";
  phase?: "audit" | "media" | "replication" | "verification";
  startedAt?: number;
  reason?: ContentRecoveryReason;
  selectedDatabaseName: string;
  replacementDatabaseName?: string;
  originalMetrics?: ContentRecoveryMetrics;
  replacementMetrics?: ContentRecoveryMetrics;
  auditCompleted?: boolean;
  missingRevisionCount?: number;
  originalUpdateSequence?: unknown;
  lastFailureAt?: number;
  attemptCount: number;
  completedAt?: number;
  cleanupAfter?: number;
  originalDatabaseCleanedAt?: number;
  originalRetainedBecauseChanged?: boolean;
};

export type ContentRecoveryInspection = {
  kind: "complete" | "missing" | "incomplete";
  reason?: string;
  metrics?: ContentRecoveryMetrics;
  leaves?: LocalRevisionLeaf[];
  complexDocuments?: RevisionTreeMetrics[];
  localDocumentIds?: string[];
};

export type PreparedContentDatabase = {
  enabled: boolean;
  selectedDatabaseName: string;
  status: ContentRecoveryStatus;
  reason?: ContentRecoveryReason;
  record?: ContentDatabaseRecoveryRecord;
};

type RecoveryReplicationOptions = Record<string, unknown>;

export type ContentRecoveryLockLease = {
  release: () => void;
  mode: "shared" | "exclusive";
};

const recoveryLockName = (tenantId: string) => JSON.stringify([
  "worshipsync-content-database-recovery",
  typeof globalThis.location === "undefined" ? "unknown-origin" : globalThis.location.origin,
  tenantId,
]);

const acquireRecoveryLock = async (
  tenantId: string,
  mode: "shared" | "exclusive",
  ifAvailable: boolean,
): Promise<ContentRecoveryLockLease | null> => {
  if (typeof navigator === "undefined" || !navigator.locks) return null;
  let releaseHold: (() => void) | undefined;
  let resolveAcquired!: (lease: ContentRecoveryLockLease | null) => void;
  const acquired = new Promise<ContentRecoveryLockLease | null>((resolve) => {
    resolveAcquired = resolve;
  });
  const hold = new Promise<void>((resolve) => { releaseHold = resolve; });
  const requestOptions: LockOptions = { mode, ...(ifAvailable ? { ifAvailable: true } : {}) };
  void navigator.locks.request(recoveryLockName(tenantId), requestOptions, async (lock) => {
    if (!lock) {
      resolveAcquired(null);
      return;
    }
    let released = false;
    resolveAcquired({
      mode,
      release: () => {
        if (released) return;
        released = true;
        releaseHold?.();
      },
    });
    await hold;
  }).catch(() => resolveAcquired(null));
  return acquired;
};

export const tryAcquireContentRecoveryLock = (tenantId: string) =>
  acquireRecoveryLock(tenantId, "exclusive", true);

export const acquireContentSessionLock = (tenantId: string) =>
  acquireRecoveryLock(tenantId, "shared", false);

const recoveryStateKey = (tenantId: string, baseDatabaseName: string) =>
  JSON.stringify([
    typeof globalThis.location === "undefined" ? "unknown-origin" : globalThis.location.origin,
    tenantId,
    baseDatabaseName,
    CONTENT_DATABASE_RECOVERY_VERSION,
  ]);

export const parseContentRecoveryTenantAllowlist = (value: unknown): Set<string> =>
  new Set(
    String(value ?? "")
      .split(",")
      .map((tenant) => tenant.trim().toLowerCase())
      .filter(Boolean),
  );

export const isContentRecoveryEnabledForTenant = (
  tenantKey: string,
  allowlist: ReadonlySet<string> = parseContentRecoveryTenantAllowlist(
    import.meta.env.VITE_CONTENT_DB_RECOVERY_TENANTS,
  ),
) => allowlist.has(tenantKey.trim().toLowerCase());

const openRecoveryStateDatabase = () => new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open(RECOVERY_STATE_DATABASE, 1);
  request.onupgradeneeded = () => {
    const database = request.result;
    if (!database.objectStoreNames.contains(RECOVERY_STATE_STORE)) {
      database.createObjectStore(RECOVERY_STATE_STORE, { keyPath: "key" });
    }
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error ?? new Error("recovery-state-open-failed"));
  request.onblocked = () => reject(new Error("recovery-state-open-blocked"));
});

const readRecoveryRecord = async (tenantId: string, baseDatabaseName: string) => {
  const key = recoveryStateKey(tenantId, baseDatabaseName);
  const database = await openRecoveryStateDatabase();
  try {
    return await new Promise<ContentDatabaseRecoveryRecord | undefined>((resolve, reject) => {
      const transaction = database.transaction(RECOVERY_STATE_STORE, "readonly");
      const request = transaction.objectStore(RECOVERY_STATE_STORE).get(key);
      request.onsuccess = () => resolve(request.result as ContentDatabaseRecoveryRecord | undefined);
      request.onerror = () => reject(request.error ?? new Error("recovery-state-read-failed"));
      transaction.onabort = () => reject(transaction.error ?? new Error("recovery-state-read-aborted"));
    });
  } finally {
    database.close();
  }
};

const writeRecoveryRecord = async (record: ContentDatabaseRecoveryRecord) => {
  const database = await openRecoveryStateDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(RECOVERY_STATE_STORE, "readwrite");
      transaction.objectStore(RECOVERY_STATE_STORE).put(record);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error("recovery-state-write-aborted"));
      transaction.onerror = () => reject(transaction.error ?? new Error("recovery-state-write-failed"));
    });
  } finally {
    database.close();
  }
};

const inspectContentDatabaseInWorker = (
  databaseName: string,
): Promise<ContentRecoveryInspection> => new Promise((resolve, reject) => {
  if (typeof Worker === "undefined") {
    resolve({ kind: "incomplete", reason: "inspection-worker-unavailable" });
    return;
  }
  const worker = new Worker(new URL("./contentDatabaseRecovery.worker.ts", import.meta.url), {
    type: "module",
  });
  const timeout = window.setTimeout(() => {
    worker.terminate();
    resolve({ kind: "incomplete", reason: "inspection-timeout" });
  }, 120_000);
  worker.onmessage = (event: MessageEvent<ContentRecoveryInspection>) => {
    window.clearTimeout(timeout);
    worker.terminate();
    resolve(event.data);
  };
  worker.onerror = () => {
    window.clearTimeout(timeout);
    worker.terminate();
    resolve({ kind: "incomplete", reason: "inspection-worker-failed" });
  };
  worker.postMessage({
    indexedDbName: `_pouch_${databaseName}`,
  });
});

const indexedDbExists = async (name: string): Promise<boolean | null> => {
  const factory = indexedDB as IDBFactory & {
    databases?: () => Promise<Array<{ name?: string }>>;
  };
  try {
    if (typeof factory.databases === "function") {
      const databases = await factory.databases();
      return databases.some((entry) => entry.name === name);
    }
    return await new Promise<boolean | null>((resolve) => {
      const request = factory.open(name);
      let knownMissing = false;
      let settled = false;
      const finish = (result: boolean | null) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      request.onupgradeneeded = (event) => {
        if ((event as IDBVersionChangeEvent).oldVersion === 0) {
          knownMissing = true;
          request.transaction?.abort();
        }
      };
      request.onsuccess = () => {
        request.result.close();
        finish(true);
      };
      request.onerror = () => finish(knownMissing ? false : null);
      request.onblocked = () => finish(null);
    });
  } catch {
    return null;
  }
};

/** Honor an already completed selection even after the tenant leaves the rollout allowlist. */
export const getPersistedContentDatabaseRecovery = async (
  tenantId: string,
  baseDatabaseName: string,
): Promise<PreparedContentDatabase | undefined> => {
  try {
    const stateDatabaseExists = await indexedDbExists(RECOVERY_STATE_DATABASE);
    if (stateDatabaseExists === false) return undefined;
    if (stateDatabaseExists === null) {
      return {
        enabled: false,
        selectedDatabaseName: baseDatabaseName,
        status: "deferred",
        reason: "recovery-state-unavailable",
      };
    }
    const record = await readRecoveryRecord(tenantId, baseDatabaseName);
    if (!record || record.status === "healthy") return undefined;
    if (record.status === "eligible" || record.status === "running") {
      const deferredRecord: ContentDatabaseRecoveryRecord = {
        ...record,
        status: "deferred",
        reason: "recovery-disabled-after-deferral",
        lastFailureAt: Date.now(),
      };
      await writeRecoveryRecord(deferredRecord);
      return {
        enabled: false,
        selectedDatabaseName: baseDatabaseName,
        status: "deferred",
        reason: deferredRecord.reason,
        record: deferredRecord,
      };
    }
    if (record.status === "deferred") {
      const reason = record.reason === "replacement-missing-after-cutover"
        ? record.reason
        : "recovery-disabled-after-deferral";
      return {
        enabled: false,
        selectedDatabaseName: record.selectedDatabaseName,
        status: "deferred",
        reason,
        record,
      };
    }
    const replacementExists = await indexedDbExists(`_pouch_${record.selectedDatabaseName}`);
    if (replacementExists === true) {
      return {
        enabled: false,
        selectedDatabaseName: record.selectedDatabaseName,
        status: "complete",
        record,
      };
    }
    if (replacementExists === false) {
      const originalExists = await indexedDbExists(`_pouch_${baseDatabaseName}`);
      if (originalExists === false) return undefined;
    }
    const deferredRecord: ContentDatabaseRecoveryRecord = {
      ...record,
      status: replacementExists === null ? "complete" : "deferred",
      reason: replacementExists === false
        ? "replacement-missing-after-cutover"
        : "recovery-unsupported",
      lastFailureAt: Date.now(),
    };
    await writeRecoveryRecord(deferredRecord);
    return {
      enabled: false,
      selectedDatabaseName: record.selectedDatabaseName,
      status: "deferred",
      reason: deferredRecord.reason,
      record: deferredRecord,
    };
  } catch {
    return {
      enabled: false,
      selectedDatabaseName: baseDatabaseName,
      status: "deferred",
      reason: "recovery-state-unavailable",
    };
  }
};

export const prepareContentDatabaseRecovery = async ({
  tenantId,
  tenantKey,
  baseDatabaseName,
  enabled,
}: {
  tenantId: string;
  tenantKey: string;
  baseDatabaseName: string;
  enabled: boolean;
}): Promise<PreparedContentDatabase> => {
  if (!enabled || !isContentRecoveryEnabledForTenant(tenantKey)) {
    return { enabled: false, selectedDatabaseName: baseDatabaseName, status: "disabled" };
  }

  try {
    const current = await readRecoveryRecord(tenantId, baseDatabaseName);
    if (current?.status === "complete") {
      const replacementExists = await indexedDbExists(`_pouch_${current.selectedDatabaseName}`);
      if (replacementExists === null) {
        return {
          enabled: true,
          selectedDatabaseName: current.selectedDatabaseName,
          status: "deferred",
          reason: "recovery-unsupported",
          record: current,
        };
      }
      if (!replacementExists) {
        const originalExists = await indexedDbExists(`_pouch_${baseDatabaseName}`);
        if (originalExists === false) {
          const freshRecord: ContentDatabaseRecoveryRecord = {
            ...current,
            status: "healthy",
            selectedDatabaseName: baseDatabaseName,
            replacementDatabaseName: undefined,
            originalMetrics: undefined,
            replacementMetrics: undefined,
            originalUpdateSequence: undefined,
            completedAt: undefined,
            cleanupAfter: undefined,
            originalDatabaseCleanedAt: undefined,
            originalRetainedBecauseChanged: undefined,
          };
          await writeRecoveryRecord(freshRecord);
          return { enabled: true, selectedDatabaseName: baseDatabaseName, status: "healthy", record: freshRecord };
        }
        if (originalExists === null) {
          return {
            enabled: true,
            selectedDatabaseName: baseDatabaseName,
            status: "deferred",
            reason: "recovery-unsupported",
            record: current,
          };
        }
        const missingReplacementRecord: ContentDatabaseRecoveryRecord = {
          ...current,
          status: "deferred",
          reason: "replacement-missing-after-cutover",
        };
        await writeRecoveryRecord(missingReplacementRecord);
        return {
          enabled: true,
          selectedDatabaseName: current.selectedDatabaseName,
          status: "deferred",
          reason: missingReplacementRecord.reason,
          record: missingReplacementRecord,
        };
      }
      return {
        enabled: true,
        selectedDatabaseName: current.selectedDatabaseName,
        status: "complete",
        record: current,
      };
    }
    if (current?.status === "healthy") {
      return { enabled: true, selectedDatabaseName: baseDatabaseName, status: "healthy", record: current };
    }
    if (current?.status === "deferred") {
      return {
        enabled: true,
        selectedDatabaseName: baseDatabaseName,
        status: "deferred",
        reason: current.reason,
        record: current,
      };
    }
    if (current?.status === "eligible" || current?.status === "running") {
      return {
        enabled: true,
        selectedDatabaseName: baseDatabaseName,
        status: "optimizing",
        record: current,
      };
    }

    const inspection = await inspectContentDatabaseInWorker(baseDatabaseName);
    const baseRecord: ContentDatabaseRecoveryRecord = {
      key: recoveryStateKey(tenantId, baseDatabaseName),
      tenantId,
      baseDatabaseName,
      version: CONTENT_DATABASE_RECOVERY_VERSION,
      status: "healthy",
      selectedDatabaseName: baseDatabaseName,
      attemptCount: 0,
    };
    if (inspection.kind === "missing") {
      await writeRecoveryRecord(baseRecord);
      return { enabled: true, selectedDatabaseName: baseDatabaseName, status: "healthy", record: baseRecord };
    }
    if (inspection.kind !== "complete" || !inspection.metrics || !inspection.leaves || !inspection.localDocumentIds) {
      const deferredRecord: ContentDatabaseRecoveryRecord = {
        ...baseRecord,
        status: "deferred",
        reason: "inspection-incomplete",
      };
      await writeRecoveryRecord(deferredRecord);
      return {
        enabled: true,
        selectedDatabaseName: baseDatabaseName,
        status: "deferred",
        reason: deferredRecord.reason,
        record: deferredRecord,
      };
    }
    if (inspection.metrics.complexDocumentCount === 0) {
      await writeRecoveryRecord(baseRecord);
      return { enabled: true, selectedDatabaseName: baseDatabaseName, status: "healthy", record: baseRecord };
    }

    const eligibleRecord: ContentDatabaseRecoveryRecord = {
      ...baseRecord,
      status: "eligible",
      originalMetrics: inspection.metrics,
    };
    await writeRecoveryRecord(eligibleRecord);
    return {
      enabled: true,
      selectedDatabaseName: baseDatabaseName,
      status: "optimizing",
      record: eligibleRecord,
    };
  } catch {
    return {
      enabled: true,
      selectedDatabaseName: baseDatabaseName,
      status: "deferred",
      reason: "recovery-state-unavailable",
    };
  }
};

export const retryContentDatabaseRecovery = async (record?: ContentDatabaseRecoveryRecord) => {
  if (!record) return false;
  const next: ContentDatabaseRecoveryRecord = {
    ...record,
    status: "eligible",
    reason: undefined,
  };
  await writeRecoveryRecord(next);
  return true;
};

export const setContentDatabaseRecoveryDeferred = async (
  record: ContentDatabaseRecoveryRecord,
  reason: ContentRecoveryReason,
  missingRevisionCount?: number,
) => {
  const next: ContentDatabaseRecoveryRecord = {
    ...record,
    status: "deferred",
    reason,
    missingRevisionCount,
    lastFailureAt: Date.now(),
  };
  await writeRecoveryRecord(next);
  return next;
};

export const cleanupRetainedContentDatabase = async (
  record: ContentDatabaseRecoveryRecord,
  canCleanup: () => boolean,
) => {
  if (
    record.status !== "complete" ||
    !record.cleanupAfter ||
    Date.now() < record.cleanupAfter ||
    record.originalDatabaseCleanedAt ||
    record.originalRetainedBecauseChanged
  ) return "not-due" as const;
  if (!canCleanup()) return "deferred" as const;
  let originalDb: PouchDB.Database | undefined;
  try {
    const pouchName = `_pouch_${record.baseDatabaseName}`;
    const originalExists = await indexedDbExists(pouchName);
    if (originalExists === null) return "deferred" as const;
    if (!originalExists) {
      const cleaned: ContentDatabaseRecoveryRecord = {
        ...record,
        cleanupAfter: undefined,
        originalDatabaseCleanedAt: Date.now(),
      };
      await writeRecoveryRecord(cleaned);
      return "already-absent" as const;
    }

    originalDb = new PouchDB(record.baseDatabaseName);
    const info = await originalDb.info();
    if (
      record.originalUpdateSequence === undefined ||
      stableSequence(info.update_seq) !== stableSequence(record.originalUpdateSequence)
    ) {
      const retained: ContentDatabaseRecoveryRecord = {
        ...record,
        cleanupAfter: undefined,
        originalRetainedBecauseChanged: true,
      };
      await writeRecoveryRecord(retained);
      return "retained-after-changes" as const;
    }
    if (!canCleanup()) return "deferred" as const;
    await originalDb.destroy();
    const cleaned: ContentDatabaseRecoveryRecord = {
      ...record,
      cleanupAfter: undefined,
      originalDatabaseCleanedAt: Date.now(),
    };
    await writeRecoveryRecord(cleaned);
    return "cleaned" as const;
  } catch {
    return "deferred" as const;
  } finally {
    await originalDb?.close().catch(() => undefined);
  }
};

const stableSequence = (value: unknown) => {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
};

const isKnownLocalControlDocument = (id: string) =>
  KNOWN_POUCH_LOCAL_DOCUMENTS.has(id) ||
  /^_local\/[A-Za-z0-9._]{22}==$/.test(id) ||
  /^_local\/doc_.+$/.test(id);

const compareRemoteRevisionPresence = async (
  remoteDb: PouchDB.Database,
  leaves: LocalRevisionLeaf[],
  isCurrent: () => boolean,
  onProgress?: (completed: number, total: number) => void,
) => {
  const requested = leaves.filter((leaf) => leaf.documentId !== MEDIA_DOCUMENT_ID);
  const batches: Array<Record<string, string[]>> = [];
  let batch: Record<string, string[]> = {};
  let batchRevisionCount = 0;
  let batchBytes = 2;
  for (const leaf of requested) {
    const existing = batch[leaf.documentId];
    if (existing?.includes(leaf.revisionId)) continue;
    const additionBytes = leaf.documentId.length + leaf.revisionId.length + 8;
    if (batchRevisionCount && (batchRevisionCount >= MAX_REVS_DIFF_REVISIONS || batchBytes + additionBytes > MAX_REVS_DIFF_BYTES)) {
      batches.push(batch);
      batch = {};
      batchRevisionCount = 0;
      batchBytes = 2;
    }
    (batch[leaf.documentId] ??= []).push(leaf.revisionId);
    batchRevisionCount += 1;
    batchBytes += additionBytes;
  }
  if (batchRevisionCount) batches.push(batch);

  const missing = new Set<string>();
  let completed = 0;
  for (const request of batches) {
    if (!isCurrent()) throw new Error("recovery-context-retired");
    const response = await remoteDb.revsDiff(request);
    if (!response || typeof response !== "object" || Array.isArray(response)) {
      throw new Error("revs-diff-invalid-response");
    }
    for (const [documentId, difference] of Object.entries(response)) {
      const revisions = (difference as { missing?: unknown })?.missing;
      if (!Array.isArray(revisions) || revisions.some((revision) => typeof revision !== "string")) {
        throw new Error("revs-diff-invalid-row");
      }
      for (const revision of revisions) missing.add(`${documentId}\u0000${revision}`);
    }
    completed += Object.values(request).reduce((total, revisions) => total + revisions.length, 0);
    onProgress?.(completed, requested.length);
  }
  return { missingRevisionCount: missing.size };
};

type RevisionDocument = {
  _id?: unknown;
  _rev?: unknown;
  _deleted?: unknown;
  _attachments?: Record<string, {
    digest?: unknown;
    length?: unknown;
    data?: unknown;
    stub?: unknown;
  }>;
};

type BulkRevisionResult = {
  results?: Array<{
    id?: unknown;
    docs?: Array<{ ok?: RevisionDocument; error?: unknown }>;
  }>;
};

const readRevisionBodyBatch = async (
  database: PouchDB.Database,
  leaves: LocalRevisionLeaf[],
) => {
  const bulkDatabase = database as unknown as {
    bulkGet: (options: {
      docs: Array<{ id: string; rev: string }>;
      attachments?: boolean;
      binary?: boolean;
    }) => Promise<BulkRevisionResult>;
  };
  if (typeof bulkDatabase.bulkGet !== "function") throw new Error("bulk-get-unavailable");

  const response = await bulkDatabase.bulkGet({
    docs: leaves.map(({ documentId, revisionId }) => ({ id: documentId, rev: revisionId })),
  });
  if (!Array.isArray(response?.results)) throw new Error("bulk-get-invalid-response");
  const documents = new Map<string, RevisionDocument>();
  for (const result of response.results) {
    if (typeof result.id !== "string" || !Array.isArray(result.docs)) {
      throw new Error("bulk-get-invalid-row");
    }
    for (const entry of result.docs) {
      if (!entry.ok || entry.error) throw new Error("revision-body-unavailable");
      const document = entry.ok;
      if (document._id !== result.id || typeof document._rev !== "string") {
        throw new Error("revision-body-mismatch");
      }
      documents.set(`${document._id}\u0000${document._rev}`, document);
    }
  }
  for (const leaf of leaves) {
    if (!documents.has(`${leaf.documentId}\u0000${leaf.revisionId}`)) {
      throw new Error("revision-body-unavailable");
    }
  }
  return documents;
};

const readRevisionWithAttachments = async (
  database: PouchDB.Database,
  leaf: LocalRevisionLeaf,
) => {
  const bulkDatabase = database as unknown as {
    bulkGet: (options: {
      docs: Array<{ id: string; rev: string }>;
      attachments: boolean;
      binary: boolean;
    }) => Promise<BulkRevisionResult>;
  };
  if (typeof bulkDatabase.bulkGet !== "function") throw new Error("bulk-get-unavailable");
  const response = await bulkDatabase.bulkGet({
    docs: [{ id: leaf.documentId, rev: leaf.revisionId }],
    attachments: true,
    binary: true,
  });
  const document = response.results?.flatMap((row) => row.docs ?? [])
    .find((entry) => entry.ok?._id === leaf.documentId && entry.ok?._rev === leaf.revisionId)?.ok;
  if (!document) throw new Error("revision-attachment-body-unavailable");
  return document;
};

const getAttachmentBytes = async (data: unknown): Promise<Uint8Array | null> => {
  if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (typeof data !== "string") return null;
  try {
    const decoded = atob(data);
    const bytes = new Uint8Array(decoded.length);
    for (let index = 0; index < decoded.length; index += 1) bytes[index] = decoded.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
};

const areBytesEqual = (left: Uint8Array, right: Uint8Array) =>
  left.length === right.length && left.every((byte, index) => byte === right[index]);

const verifyRevisionBodiesAndAttachments = async (
  sourceDb: PouchDB.Database,
  replacementDb: PouchDB.Database,
  leaves: LocalRevisionLeaf[],
) => {
  let attachmentBytes = 0;
  for (let offset = 0; offset < leaves.length; offset += 100) {
    const batch = leaves.slice(offset, offset + 100);
    const sourceDocuments = await readRevisionBodyBatch(sourceDb, batch);
    const replacementDocuments = await readRevisionBodyBatch(replacementDb, batch);
    for (const leaf of batch) {
      const key = `${leaf.documentId}\u0000${leaf.revisionId}`;
      const source = sourceDocuments.get(key)!;
      const replacement = replacementDocuments.get(key)!;
      if (Boolean(source._deleted) !== Boolean(replacement._deleted)) return false;
      const sourceAttachments = source._attachments ?? {};
      const replacementAttachments = replacement._attachments ?? {};
      const attachmentNames = Object.keys(sourceAttachments).sort();
      if (JSON.stringify(attachmentNames) !== JSON.stringify(Object.keys(replacementAttachments).sort())) {
        return false;
      }
      if (!attachmentNames.length) continue;
      const sourceWithAttachments = await readRevisionWithAttachments(sourceDb, leaf);
      const replacementWithAttachments = await readRevisionWithAttachments(replacementDb, leaf);
      for (const name of attachmentNames) {
        const sourceAttachment = sourceAttachments[name];
        const replacementAttachment = replacementAttachments[name];
        if (
          sourceAttachment.digest !== replacementAttachment.digest ||
          sourceAttachment.length !== replacementAttachment.length ||
          typeof sourceAttachment.length !== "number" ||
          sourceAttachment.length < 0 ||
          sourceAttachment.length > MAX_ATTACHMENT_BYTES_PER_REVISION ||
          attachmentBytes + sourceAttachment.length > MAX_ATTACHMENT_BYTES_PER_RECOVERY
        ) return false;
        const sourceBytes = await getAttachmentBytes(sourceWithAttachments._attachments?.[name]?.data);
        const replacementBytes = await getAttachmentBytes(replacementWithAttachments._attachments?.[name]?.data);
        if (
          !sourceBytes ||
          !replacementBytes ||
          sourceBytes.length !== sourceAttachment.length ||
          replacementBytes.length !== sourceAttachment.length ||
          !areBytesEqual(sourceBytes, replacementBytes)
        ) return false;
        attachmentBytes += replacementBytes.length;
      }
    }
  }
  return true;
};

const isReplicationComplete = (result: unknown) => {
  if (!result || typeof result !== "object") return false;
  const value = result as {
    ok?: boolean;
    status?: string;
    errors?: unknown[];
    doc_write_failures?: number;
  };
  return value.ok !== false && value.status !== "cancelled" && !value.errors?.length && !(value.doc_write_failures ?? 0);
};

export type RunContentRecoveryResult =
  | { status: "complete"; record: ContentDatabaseRecoveryRecord }
  | { status: "deferred"; record: ContentDatabaseRecoveryRecord; reason: ContentRecoveryReason };

export const runContentDatabaseRecovery = async ({
  tenantId,
  baseDatabaseName,
  sourceDb,
  remoteDb,
  remoteSourceDatabaseName,
  replicationOptions,
  isExclusive,
  isCurrent,
  signal,
  onPhase,
  onReplicationProgress,
}: {
  tenantId: string;
  baseDatabaseName: string;
  sourceDb: PouchDB.Database;
  remoteDb: PouchDB.Database;
  remoteSourceDatabaseName: string;
  replicationOptions: RecoveryReplicationOptions;
  isExclusive: () => boolean;
  isCurrent: () => boolean;
  signal?: AbortSignal;
  onPhase?: (phase: ContentDatabaseRecoveryRecord["phase"]) => void;
  onReplicationProgress?: (docsRead: number, docsWritten: number) => void;
}): Promise<RunContentRecoveryResult> => {
  let record = await readRecoveryRecord(tenantId, baseDatabaseName);
  if (!record || (record.status !== "eligible" && record.status !== "running")) {
    throw new Error("recovery-not-eligible");
  }
  if (!isExclusive() || !isCurrent()) {
    const deferred = await setContentDatabaseRecoveryDeferred(record, "multiple-contexts");
    return { status: "deferred", record: deferred, reason: "multiple-contexts" };
  }

  const replacementDatabaseName = record.replacementDatabaseName ??
    `${baseDatabaseName}-recovery-v${CONTENT_DATABASE_RECOVERY_VERSION}`;
  const startedRecord: ContentDatabaseRecoveryRecord = {
    ...record,
    status: "running",
    phase: "audit",
    replacementDatabaseName,
    attemptCount: record.attemptCount + 1,
    startedAt: Date.now(),
    reason: undefined,
  };
  await writeRecoveryRecord(startedRecord);
  record = startedRecord;

  const defer = async (
    reason: ContentRecoveryReason,
    missingRevisionCount?: number,
    keepResumable = false,
  ) => {
    if (keepResumable) {
      const resumable: ContentDatabaseRecoveryRecord = {
        ...record!,
        status: "running",
        reason,
        lastFailureAt: Date.now(),
        missingRevisionCount,
      };
      await writeRecoveryRecord(resumable);
      return { status: "deferred" as const, record: resumable, reason };
    }
    const deferred = await setContentDatabaseRecoveryDeferred(record!, reason, missingRevisionCount);
    return { status: "deferred" as const, record: deferred, reason };
  };

  try {
    onPhase?.("audit");
    const originalInfoBefore = await sourceDb.info();
    const originalSnapshot = await inspectContentDatabaseInWorker(baseDatabaseName);
    if (originalSnapshot.kind !== "complete" || !originalSnapshot.metrics || !originalSnapshot.leaves || !originalSnapshot.localDocumentIds) {
      return await defer("inspection-incomplete");
    }
    if (originalSnapshot.metrics.complexDocumentCount === 0) {
      return await defer("replacement-verification-failed");
    }
    const unknownLocalState = originalSnapshot.localDocumentIds.some((id) => !isKnownLocalControlDocument(id));
    if (unknownLocalState) return await defer("local-state-unaccounted");
    if (!isExclusive() || !isCurrent()) return await defer("multiple-contexts");

    const beforeAuditInfo = await sourceDb.info();
    if (stableSequence(beforeAuditInfo.update_seq) !== stableSequence(originalInfoBefore.update_seq)) {
      return await defer("local-database-changed");
    }
    const revisionAudit = await compareRemoteRevisionPresence(
      remoteDb,
      originalSnapshot.leaves,
      () => isCurrent() && isExclusive(),
    );
    record = {
      ...record,
      originalMetrics: originalSnapshot.metrics,
      missingRevisionCount: revisionAudit.missingRevisionCount,
      auditCompleted: true,
      originalUpdateSequence: originalInfoBefore.update_seq,
      phase: "media",
    };
    await writeRecoveryRecord(record);
    if (revisionAudit.missingRevisionCount > 0) {
      return await defer("local-revisions-not-acknowledged", revisionAudit.missingRevisionCount);
    }
    if (!isExclusive() || !isCurrent()) return await defer("multiple-contexts");
    const afterAuditInfo = await sourceDb.info();
    if (stableSequence(afterAuditInfo.update_seq) !== stableSequence(originalInfoBefore.update_seq)) {
      return await defer("local-database-changed");
    }

    const replacementDb = new PouchDB(replacementDatabaseName);
    try {
      await replacementDb.info();
      if (!isExclusive() || !isCurrent()) return await defer("multiple-contexts");

      onPhase?.("media");
      const mediaReplication = await sourceDb.replicate.to(replacementDb, {
        retry: false,
        doc_ids: [MEDIA_DOCUMENT_ID],
      });
      if (!isReplicationComplete(mediaReplication)) return await defer("replication-incomplete", undefined, true);

      record = { ...record, phase: "replication" };
      await writeRecoveryRecord(record);
      onPhase?.("replication");
      const replication = remoteDb.replicate.to(replacementDb, {
        retry: false,
        ...replicationOptions,
        selector: { _id: { $ne: MEDIA_DOCUMENT_ID } },
      });
      const cancelReplication = () => replication.cancel();
      if (signal?.aborted) replication.cancel();
      else signal?.addEventListener("abort", cancelReplication, { once: true });
      replication.on("change", (change: { docs_read?: number; docs_written?: number }) => {
        if (!isCurrent()) replication.cancel();
        onReplicationProgress?.(change.docs_read ?? 0, change.docs_written ?? 0);
      });
      let replicationResult: unknown;
      try {
        replicationResult = await replication;
      } finally {
        signal?.removeEventListener("abort", cancelReplication);
      }
      if (!isReplicationComplete(replicationResult)) return await defer("replication-incomplete", undefined, true);
      if (!isExclusive() || !isCurrent()) return await defer("multiple-contexts");
      const originalInfoAfterReplication = await sourceDb.info();
      if (stableSequence(originalInfoAfterReplication.update_seq) !== stableSequence(originalInfoBefore.update_seq)) {
        return await defer("local-database-changed");
      }

      onPhase?.("verification");
      record = { ...record, phase: "verification" };
      await writeRecoveryRecord(record);
      await recordVerifiedInitialContentReplication(replacementDb, remoteSourceDatabaseName);
      const replacementSnapshot = await inspectContentDatabaseInWorker(replacementDatabaseName);
      if (replacementSnapshot.kind !== "complete" || !replacementSnapshot.metrics || !replacementSnapshot.leaves) {
        return await defer("replacement-verification-failed");
      }
      const replacementLeafMap = new Map(
        replacementSnapshot.leaves.map((leaf) => [
          `${leaf.documentId}\u0000${leaf.revisionId}`,
          leaf.deleted,
        ]),
      );
      const uncoveredLeafCount = originalSnapshot.leaves.reduce((count, leaf) => {
        const key = `${leaf.documentId}\u0000${leaf.revisionId}`;
        return count + (replacementLeafMap.get(key) === leaf.deleted ? 0 : 1);
      }, 0);
      const originalComplexById = new Map<string, RevisionTreeMetrics>(
        originalSnapshot.complexDocuments?.map((metric) => [metric.documentId, metric]) ?? [],
      );
      const replacementById = new Map<string, RevisionTreeMetrics>(
        replacementSnapshot.complexDocuments?.map((metric) => [metric.documentId, metric]) ?? [],
      );
      const complexDocumentImproved = [...originalComplexById].every(([id, before]) => {
        const after = replacementById.get(id);
        return !after || (
          !isPathologicalRevisionTree(after) &&
          after.duplicateNodeEntries <= Math.max(16, before.duplicateNodeEntries * 0.1) &&
          after.metadataBytes <= before.metadataBytes * 0.5
        );
      });
      const structuralReduction = originalSnapshot.metrics.duplicateNodeEntries > 0 &&
        replacementSnapshot.metrics.duplicateNodeEntries <= Math.max(
          32,
          Math.floor(originalSnapshot.metrics.duplicateNodeEntries * 0.01),
        ) &&
        replacementSnapshot.metrics.metadataBytes <= originalSnapshot.metrics.metadataBytes * 0.5;
      if (uncoveredLeafCount || !complexDocumentImproved || !structuralReduction) {
        return await defer("replacement-verification-failed");
      }
      let revisionContentAvailable = false;
      try {
        revisionContentAvailable = await verifyRevisionBodiesAndAttachments(
          sourceDb,
          replacementDb,
          originalSnapshot.leaves,
        );
      } catch {
        revisionContentAvailable = false;
      }
      if (!revisionContentAvailable) return await defer("revision-content-unavailable");
      if (!isExclusive() || !isCurrent()) return await defer("multiple-contexts");
      const finalSourceInfo = await sourceDb.info();
      if (stableSequence(finalSourceInfo.update_seq) !== stableSequence(originalInfoBefore.update_seq)) {
        return await defer("local-database-changed");
      }

      const now = Date.now();
      const completed: ContentDatabaseRecoveryRecord = {
        ...record,
        status: "complete",
        phase: undefined,
        reason: undefined,
        selectedDatabaseName: replacementDatabaseName,
        replacementDatabaseName,
        originalMetrics: originalSnapshot.metrics,
        replacementMetrics: replacementSnapshot.metrics,
        auditCompleted: true,
        missingRevisionCount: 0,
        originalUpdateSequence: originalInfoBefore.update_seq,
        completedAt: now,
        cleanupAfter: now + CONTENT_DATABASE_RECOVERY_ROLLBACK_MS,
      };
      await writeRecoveryRecord(completed);
      return { status: "complete", record: completed };
    } finally {
      await replacementDb.close().catch(() => undefined);
    }
  } catch (error) {
    const failure = error as { status?: number; name?: string };
    const errorMessage = error instanceof Error ? error.message : String(error);
    const isConnectionFailure =
      (typeof failure?.status === "number" && (
        failure.status === 0 ||
        failure.status === 401 ||
        failure.status === 403 ||
        failure.status >= 500
      )) ||
      failure?.name === "TypeError" ||
      failure?.name === "AbortError" ||
      /network|fetch|offline|timeout|connection|socket/i.test(errorMessage);
    const reason: ContentRecoveryReason =
      !isCurrent()
        ? "multiple-contexts"
        : isConnectionFailure
          ? "network-or-authentication"
          : "recovery-state-unavailable";
    return await defer(reason, undefined, true);
  }
};

export const inspectRecoveryTreePair = (
  source: RevisionTreeMetrics,
  replacement: RevisionTreeMetrics | undefined,
) => Boolean(
  replacement &&
  !isPathologicalRevisionTree(replacement) &&
  replacement.metadataBytes <= source.metadataBytes * 0.5 &&
  replacement.duplicateNodeEntries <= Math.max(32, Math.floor(source.duplicateNodeEntries * 0.01)),
);
