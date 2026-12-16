import PouchDB from "pouchdb-browser";
import { recordVerifiedInitialContentReplication } from "./contentReplicationActivity";
import {
  createLocalPouchDatabase,
  destroyLocalPouchDatabase,
  releaseLocalPouchDatabase,
} from "./localPouchDatabase";
import {
  classifyContentDatabaseHealth,
  isPathologicalRevisionTree,
  type ContentDatabaseHealthClassification,
  type ContentRecoveryMetrics,
  type LocalRevisionLeaf,
  type RevisionTreeMetrics,
} from "./contentRevisionTree";
import {
  getUnsupportedAdapterRecovery,
  retryContentDatabaseRecoveryRecord,
  supportsContentDatabaseStructuralRecovery,
  writeRecoveryRecordIfCurrent,
} from "./contentDatabaseRecoveryState";

export const CONTENT_DATABASE_RECOVERY_VERSION = 1;
export const CONTENT_DATABASE_RECOVERY_ROLLBACK_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_CONTENT_DATABASE_HEALTH_CHECK_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000;
const configuredHealthCheckInterval = Number(
  import.meta.env?.VITE_CONTENT_DB_HEALTH_CHECK_INTERVAL_MS,
);
export const CONTENT_DATABASE_HEALTH_CHECK_INTERVAL_MS = Number.isFinite(configuredHealthCheckInterval) &&
  configuredHealthCheckInterval >= 24 * 60 * 60 * 1000 &&
  configuredHealthCheckInterval <= 365 * 24 * 60 * 60 * 1000
  ? configuredHealthCheckInterval
  : DEFAULT_CONTENT_DATABASE_HEALTH_CHECK_INTERVAL_MS;
const RECOVERY_RETRY_BASE_MS = 15 * 60 * 1000;
const RECOVERY_RETRY_MAX_MS = 24 * 60 * 60 * 1000;
const BACKOFF_RECOVERY_FAILURES = new Set<ContentRecoveryReason>([
  "inspection-incomplete",
  "replication-incomplete",
  "replacement-verification-failed",
  "revision-content-unavailable",
  "network-or-authentication",
]);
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

export type ContentRecoveryStatus = "disabled" | "inspecting" | "healthy" | "unknown" | "optimizing" | "complete" | "deferred";
export type ContentRecoveryReason =
  | "inspection-incomplete"
  | "recovery-unsupported"
  | "local-state-unaccounted"
  | "multiple-contexts"
  | "single-context-prerequisite"
  | "revision-audit-incomplete"
  | "revision-content-unavailable"
  | "local-revisions-not-acknowledged"
  | "replacement-missing-after-cutover"
  | "local-database-changed"
  | "replication-incomplete"
  | "replacement-verification-failed"
  | "network-or-authentication"
  | "recovery-disabled-after-deferral"
  | "recovery-state-unavailable"
  | "recovery-state-changed";

export type ContentDatabaseRecoveryRecord = {
  key: string;
  tenantId: string;
  baseDatabaseName: string;
  version: number;
  status: "healthy" | "unknown" | "eligible" | "running" | "complete" | "deferred";
  healthClassification?: ContentDatabaseHealthClassification;
  phase?: "audit" | "media" | "replication" | "verification";
  startedAt?: number;
  reason?: ContentRecoveryReason;
  selectedDatabaseName: string;
  replacementDatabaseName?: string;
  originalMetrics?: ContentRecoveryMetrics;
  replacementMetrics?: ContentRecoveryMetrics;
  lastInspectedMetrics?: ContentRecoveryMetrics;
  auditCompleted?: boolean;
  missingRevisionCount?: number;
  originalUpdateSequence?: unknown;
  lastFailureAt?: number;
  retryAfter?: number;
  attemptCount: number;
  lastSuccessfulInspectionAt?: number;
  lastInspectionAttemptAt?: number;
  lastEligibilityRevalidationAt?: number;
  generationId?: string;
  completedAt?: number;
  cleanupAfter?: number;
  originalDatabaseCleanedAt?: number;
  cleanupStartedAt?: number;
  originalRetainedBecauseChanged?: boolean;
  legacyContextPreparedAt?: number;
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

export type ContentDatabaseStorageAdapter = "idb" | "cordova-sqlite" | string;

/** Structural inspection and cutover are implemented only for PouchDB's IDB adapter. */
export { supportsContentDatabaseStructuralRecovery };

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
  ]);

const legacyRecoveryStateKey = (tenantId: string, baseDatabaseName: string) =>
  JSON.stringify([
    typeof globalThis.location === "undefined" ? "unknown-origin" : globalThis.location.origin,
    tenantId,
    baseDatabaseName,
    CONTENT_DATABASE_RECOVERY_VERSION,
  ]);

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
      const store = transaction.objectStore(RECOVERY_STATE_STORE);
      const request = store.get(key);
      request.onsuccess = () => {
        if (request.result) {
          resolve(request.result as ContentDatabaseRecoveryRecord);
          return;
        }
        const legacyRequest = store.get(legacyRecoveryStateKey(tenantId, baseDatabaseName));
        legacyRequest.onsuccess = () => resolve(legacyRequest.result
          ? {
            ...(legacyRequest.result as ContentDatabaseRecoveryRecord),
            key,
          }
          : undefined);
        legacyRequest.onerror = () => reject(
          legacyRequest.error ?? new Error("recovery-state-read-failed"),
        );
      };
      request.onerror = () => reject(request.error ?? new Error("recovery-state-read-failed"));
      transaction.onabort = () => reject(transaction.error ?? new Error("recovery-state-read-aborted"));
    });
  } finally {
    database.close();
  }
};

const preparedFromLatestRecoveryRecord = async (
  tenantId: string,
  baseDatabaseName: string,
): Promise<PreparedContentDatabase> => {
  const stored = await readRecoveryRecord(tenantId, baseDatabaseName);
  const record = stored?.status === "complete"
    ? await resolveLatestSelectedGeneration(tenantId, stored)
    : stored;
  if (!record) return { enabled: true, selectedDatabaseName: baseDatabaseName, status: "unknown" };
  if (record.status === "healthy") {
    return { enabled: true, selectedDatabaseName: record.selectedDatabaseName, status: "healthy", record };
  }
  if (record.status === "unknown") {
    return { enabled: true, selectedDatabaseName: record.selectedDatabaseName, status: "unknown", record };
  }
  if (record.status === "complete") {
    return { enabled: true, selectedDatabaseName: record.selectedDatabaseName, status: "complete", record };
  }
  if (record.status === "deferred" || (record.retryAfter && Date.now() < record.retryAfter)) {
    return {
      enabled: true,
      selectedDatabaseName: record.selectedDatabaseName,
      status: "deferred",
      reason: record.reason,
      record,
    };
  }
  return { enabled: true, selectedDatabaseName: record.selectedDatabaseName, status: "optimizing", record };
};

const recoveryRetryAfter = (attemptCount: number, reason: ContentRecoveryReason) => {
  if (!BACKOFF_RECOVERY_FAILURES.has(reason) || attemptCount < 1) return undefined;
  const exponent = Math.min(20, Math.max(0, attemptCount - 1));
  return Date.now() + Math.min(RECOVERY_RETRY_MAX_MS, RECOVERY_RETRY_BASE_MS * (2 ** exponent));
};

const resolveLatestSelectedGeneration = async (
  tenantId: string,
  initial: ContentDatabaseRecoveryRecord,
) => {
  let current = initial;
  const visited = new Set([current.baseDatabaseName]);
  while (current.status === "complete" && current.selectedDatabaseName !== current.baseDatabaseName) {
    const selected = current.selectedDatabaseName;
    if (visited.has(selected)) break;
    visited.add(selected);
    const next = await readRecoveryRecord(tenantId, selected);
    if (!next) break;
    if (next.status !== "complete") return next;
    current = next;
  }
  return current;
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

/** Honor a persisted generation selection when startup recovery is paused. */
export const getPersistedContentDatabaseRecovery = async (
  tenantId: string,
  baseDatabaseName: string,
  storageAdapter: ContentDatabaseStorageAdapter = "idb",
): Promise<PreparedContentDatabase | undefined> => {
  if (!supportsContentDatabaseStructuralRecovery(storageAdapter)) {
    // Native content lives in SQLite. An IDB record cannot establish SQLite
    // health or authorize selecting an IDB replacement. Ignore absent or
    // unreadable state so normal native replication remains available; stop
    // only when a prior record says another generation was already selected.
    try {
      if (await indexedDbExists(RECOVERY_STATE_DATABASE) !== true) return undefined;
      const stored = await readRecoveryRecord(tenantId, baseDatabaseName);
      const selected = stored?.status === "complete"
        ? await resolveLatestSelectedGeneration(tenantId, stored)
        : stored;
      return getUnsupportedAdapterRecovery(selected, baseDatabaseName);
    } catch {
      return undefined;
    }
  }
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
    const storedRecord = await readRecoveryRecord(tenantId, baseDatabaseName);
    const record = storedRecord?.status === "complete"
      ? await resolveLatestSelectedGeneration(tenantId, storedRecord)
      : storedRecord;
    if (!record) return undefined;
    if (record.status === "healthy") {
      return {
        enabled: false,
        selectedDatabaseName: record.selectedDatabaseName,
        status: "healthy",
        record,
      };
    }
    if (record.status === "unknown") {
      return {
        enabled: false,
        selectedDatabaseName: record.selectedDatabaseName,
        status: "unknown",
        record,
      };
    }
    if (record.status === "eligible" || record.status === "running") {
      const deferredRecord: ContentDatabaseRecoveryRecord = {
        ...record,
        status: "deferred",
        reason: "recovery-disabled-after-deferral",
        lastFailureAt: Date.now(),
      };
      if (!(await writeRecoveryRecordIfCurrent(deferredRecord, record))) {
        return preparedFromLatestRecoveryRecord(tenantId, baseDatabaseName);
      }
      return {
        enabled: false,
        selectedDatabaseName: record.selectedDatabaseName,
        status: "deferred",
        reason: deferredRecord.reason,
        record: deferredRecord,
      };
    }
    if (record.status === "deferred") {
      const selectedExists = await indexedDbExists(`_pouch_${record.selectedDatabaseName}`);
      if (selectedExists !== true) {
        const reason = selectedExists === false
          ? "replacement-missing-after-cutover"
          : "recovery-unsupported";
        return {
          enabled: false,
          selectedDatabaseName: record.selectedDatabaseName,
          status: "deferred",
          reason,
          record: { ...record, reason },
        };
      }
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
    const deferredRecord: ContentDatabaseRecoveryRecord = {
      ...record,
      status: replacementExists === null ? "complete" : "deferred",
      reason: replacementExists === false
        ? "replacement-missing-after-cutover"
        : "recovery-unsupported",
      lastFailureAt: Date.now(),
    };
    if (!(await writeRecoveryRecordIfCurrent(deferredRecord, record))) {
      return preparedFromLatestRecoveryRecord(tenantId, baseDatabaseName);
    }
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
  baseDatabaseName,
  storageAdapter = "idb",
}: {
  tenantId: string;
  baseDatabaseName: string;
  storageAdapter?: ContentDatabaseStorageAdapter;
}): Promise<PreparedContentDatabase> => {
  if (!supportsContentDatabaseStructuralRecovery(storageAdapter)) {
    return await getPersistedContentDatabaseRecovery(
      tenantId,
      baseDatabaseName,
      storageAdapter,
    ) ?? {
      enabled: false,
      selectedDatabaseName: baseDatabaseName,
      status: "unknown",
    };
  }
  try {
    const stored = await readRecoveryRecord(tenantId, baseDatabaseName);
    let current = stored?.status === "complete"
      ? await resolveLatestSelectedGeneration(tenantId, stored)
      : stored;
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
        const missingReplacementRecord: ContentDatabaseRecoveryRecord = {
          ...current,
          status: "deferred",
          reason: "replacement-missing-after-cutover",
        };
        if (!(await writeRecoveryRecordIfCurrent(missingReplacementRecord, current))) {
          return preparedFromLatestRecoveryRecord(tenantId, baseDatabaseName);
        }
        return {
          enabled: true,
          selectedDatabaseName: current.selectedDatabaseName,
          status: "deferred",
          reason: missingReplacementRecord.reason,
          record: missingReplacementRecord,
        };
      }
      const lastInspectionAttemptAt = current.lastInspectionAttemptAt ??
        current.lastSuccessfulInspectionAt ?? current.completedAt ?? 0;
      if (Date.now() - lastInspectionAttemptAt >= CONTENT_DATABASE_HEALTH_CHECK_INTERVAL_MS) {
        const inspection = await inspectContentDatabaseInWorker(current.selectedDatabaseName);
        if (inspection.kind !== "complete" || !inspection.metrics || !inspection.leaves || !inspection.localDocumentIds) {
          const inspectionUnknown: ContentDatabaseRecoveryRecord = {
            ...current,
            lastInspectionAttemptAt: Date.now(),
          };
          if (!(await writeRecoveryRecordIfCurrent(inspectionUnknown, current))) {
            return preparedFromLatestRecoveryRecord(tenantId, baseDatabaseName);
          }
          return {
            enabled: true,
            selectedDatabaseName: current.selectedDatabaseName,
            status: "complete",
            record: inspectionUnknown,
          };
        }
        if (inspection.metrics.complexDocumentCount > 0) {
          const nextGeneration: ContentDatabaseRecoveryRecord = {
            key: recoveryStateKey(tenantId, current.selectedDatabaseName),
            tenantId,
            baseDatabaseName: current.selectedDatabaseName,
            version: CONTENT_DATABASE_RECOVERY_VERSION,
            status: "eligible",
            healthClassification: "recovery-required",
            selectedDatabaseName: current.selectedDatabaseName,
            originalMetrics: inspection.metrics,
            lastInspectedMetrics: inspection.metrics,
            attemptCount: 0,
            generationId: crypto.randomUUID(),
            lastInspectionAttemptAt: Date.now(),
            lastEligibilityRevalidationAt: Date.now(),
          };
          if (!(await writeRecoveryRecordIfCurrent(nextGeneration, current))) {
            return preparedFromLatestRecoveryRecord(tenantId, baseDatabaseName);
          }
          return {
            enabled: true,
            selectedDatabaseName: current.selectedDatabaseName,
            status: "optimizing",
            record: nextGeneration,
          };
        }
        const inspected: ContentDatabaseRecoveryRecord = {
          ...current,
          healthClassification: classifyContentDatabaseHealth(inspection.metrics),
          lastInspectedMetrics: inspection.metrics,
          lastSuccessfulInspectionAt: Date.now(),
          lastInspectionAttemptAt: Date.now(),
        };
        if (!(await writeRecoveryRecordIfCurrent(inspected, current))) {
          return preparedFromLatestRecoveryRecord(tenantId, baseDatabaseName);
        }
        return {
          enabled: true,
          selectedDatabaseName: current.selectedDatabaseName,
          status: "complete",
          record: inspected,
        };
      }
      return {
        enabled: true,
        selectedDatabaseName: current.selectedDatabaseName,
        status: "complete",
        record: current,
      };
    }
    if (
      current?.status === "healthy" &&
      current.lastSuccessfulInspectionAt &&
      Date.now() - current.lastSuccessfulInspectionAt < CONTENT_DATABASE_HEALTH_CHECK_INTERVAL_MS
    ) {
      return { enabled: true, selectedDatabaseName: current.selectedDatabaseName, status: "healthy", record: current };
    }
    if (
      current?.status === "unknown" &&
      current.lastInspectionAttemptAt &&
      Date.now() - current.lastInspectionAttemptAt < CONTENT_DATABASE_HEALTH_CHECK_INTERVAL_MS
    ) {
      return { enabled: true, selectedDatabaseName: current.selectedDatabaseName, status: "unknown", record: current };
    }
    const prerequisiteDeferred = current?.status === "deferred" && [
      "single-context-prerequisite",
      "multiple-contexts",
      "recovery-disabled-after-deferral",
    ].includes(current.reason ?? "");
    if (
      current && (current.status === "eligible" || prerequisiteDeferred) &&
      Date.now() - (current.lastEligibilityRevalidationAt ?? 0) >= CONTENT_DATABASE_HEALTH_CHECK_INTERVAL_MS
    ) {
      const inspectionDatabaseName = current.selectedDatabaseName;
      const inspection = await inspectContentDatabaseInWorker(inspectionDatabaseName);
      const inspectedAt = Date.now();
      const completeInspection = inspection.kind === "complete" &&
        Boolean(inspection.metrics && inspection.leaves && inspection.localDocumentIds);
      if (!completeInspection || !inspection.metrics) {
        current = {
          ...current,
          lastEligibilityRevalidationAt: inspectedAt,
        };
        if (!(await writeRecoveryRecordIfCurrent(current, stored))) {
          return preparedFromLatestRecoveryRecord(tenantId, baseDatabaseName);
        }
      } else {
        const classification = classifyContentDatabaseHealth(inspection.metrics);
        if (classification === "healthy" || classification === "abnormal-but-stable") {
          if (current.status === "eligible" || prerequisiteDeferred) {
            const healthyRecord: ContentDatabaseRecoveryRecord = {
              ...current,
              status: "healthy",
              reason: undefined,
              healthClassification: classification,
              selectedDatabaseName: inspectionDatabaseName,
              lastInspectedMetrics: inspection.metrics,
              lastInspectionAttemptAt: inspectedAt,
              lastSuccessfulInspectionAt: inspectedAt,
              lastEligibilityRevalidationAt: inspectedAt,
            };
            if (!(await writeRecoveryRecordIfCurrent(healthyRecord, current))) {
              return preparedFromLatestRecoveryRecord(tenantId, baseDatabaseName);
            }
            return {
              enabled: true,
              selectedDatabaseName: inspectionDatabaseName,
              status: "healthy",
              record: healthyRecord,
            };
          }
        } else {
          current = {
            ...current,
            ...(current.status === "eligible" ? { status: "eligible" as const } : {}),
            healthClassification: "recovery-required",
            originalMetrics: inspection.metrics,
            lastInspectedMetrics: inspection.metrics,
            lastInspectionAttemptAt: inspectedAt,
            lastEligibilityRevalidationAt: inspectedAt,
          };
          if (!(await writeRecoveryRecordIfCurrent(current, stored))) {
            return preparedFromLatestRecoveryRecord(tenantId, baseDatabaseName);
          }
        }
      }
    }
    if (current?.status === "deferred") {
      return {
        enabled: true,
        selectedDatabaseName: current.selectedDatabaseName,
        status: "deferred",
        reason: current.reason,
        record: current,
      };
    }
    if (current?.status === "eligible" || current?.status === "running") {
      if (current.retryAfter && Date.now() < current.retryAfter) {
        return {
          enabled: true,
          selectedDatabaseName: current.selectedDatabaseName,
          status: "deferred",
          reason: current.reason,
          record: current,
        };
      }
      return {
        enabled: true,
        selectedDatabaseName: current.selectedDatabaseName,
        status: "optimizing",
        record: current,
      };
    }

    const activeDatabaseName = current?.selectedDatabaseName ?? baseDatabaseName;
    const inspection = await inspectContentDatabaseInWorker(activeDatabaseName);
    const baseRecord: ContentDatabaseRecoveryRecord = {
      key: recoveryStateKey(tenantId, activeDatabaseName),
      tenantId,
      baseDatabaseName: activeDatabaseName,
      version: CONTENT_DATABASE_RECOVERY_VERSION,
      status: "healthy",
      selectedDatabaseName: activeDatabaseName,
      attemptCount: current?.attemptCount ?? 0,
    };
    if (inspection.kind === "missing") {
      baseRecord.lastSuccessfulInspectionAt = Date.now();
      baseRecord.lastInspectionAttemptAt = Date.now();
      if (!(await writeRecoveryRecordIfCurrent(baseRecord, stored))) {
        return preparedFromLatestRecoveryRecord(tenantId, baseDatabaseName);
      }
      return { enabled: true, selectedDatabaseName: activeDatabaseName, status: "healthy", record: baseRecord };
    }
    if (inspection.kind !== "complete" || !inspection.metrics || !inspection.leaves || !inspection.localDocumentIds) {
      const unknownHealthRecord: ContentDatabaseRecoveryRecord = {
        ...baseRecord,
        status: "unknown",
        healthClassification: "unknown",
        lastInspectionAttemptAt: Date.now(),
      };
      if (!(await writeRecoveryRecordIfCurrent(unknownHealthRecord, stored))) {
        return preparedFromLatestRecoveryRecord(tenantId, baseDatabaseName);
      }
      return {
        enabled: true,
        selectedDatabaseName: activeDatabaseName,
        status: "unknown",
        record: unknownHealthRecord,
      };
    }
    if (inspection.metrics.complexDocumentCount === 0) {
      baseRecord.healthClassification = classifyContentDatabaseHealth(inspection.metrics);
      baseRecord.lastInspectedMetrics = inspection.metrics;
      baseRecord.lastSuccessfulInspectionAt = Date.now();
      baseRecord.lastInspectionAttemptAt = Date.now();
      if (!(await writeRecoveryRecordIfCurrent(baseRecord, stored))) {
        return preparedFromLatestRecoveryRecord(tenantId, baseDatabaseName);
      }
      return { enabled: true, selectedDatabaseName: activeDatabaseName, status: "healthy", record: baseRecord };
    }

    const eligibleRecord: ContentDatabaseRecoveryRecord = {
      ...baseRecord,
      status: "eligible",
      healthClassification: "recovery-required",
      lastInspectedMetrics: inspection.metrics,
      originalMetrics: inspection.metrics,
      lastInspectionAttemptAt: Date.now(),
      lastEligibilityRevalidationAt: Date.now(),
    };
    if (!(await writeRecoveryRecordIfCurrent(eligibleRecord, stored))) {
      return preparedFromLatestRecoveryRecord(tenantId, baseDatabaseName);
    }
    return {
      enabled: true,
      selectedDatabaseName: activeDatabaseName,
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
  return retryContentDatabaseRecoveryRecord(record, tryAcquireContentRecoveryLock);
};

/** Persist a one-shot inspection request from credible local replication diagnostics. */
export const requestContentDatabaseHealthInspection = async (
  tenantId: string,
  activeDatabaseName: string,
) => {
  let updated = false;
  const database = await openRecoveryStateDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(RECOVERY_STATE_STORE, "readwrite");
      const request = transaction.objectStore(RECOVERY_STATE_STORE).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const record = cursor.value as ContentDatabaseRecoveryRecord;
        if (
          record.tenantId === tenantId &&
          (record.baseDatabaseName === activeDatabaseName ||
            record.selectedDatabaseName === activeDatabaseName) &&
          (record.status === "healthy" || record.status === "complete")
        ) {
          cursor.update({
            ...record,
            lastSuccessfulInspectionAt: 0,
            lastInspectionAttemptAt: 0,
          });
          updated = true;
        }
        cursor.continue();
      };
      request.onerror = () => reject(request.error ?? new Error("recovery-state-read-failed"));
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error("recovery-state-write-aborted"));
    });
  } finally {
    database.close();
  }
  return updated;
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
    retryAfter: recoveryRetryAfter(record.attemptCount, reason),
  };
  const updated = await writeRecoveryRecordIfCurrent(next, record);
  return updated ? next : await readRecoveryRecord(record.tenantId, record.baseDatabaseName) ?? record;
};

export const cleanupRetainedContentDatabase = async (
  record: ContentDatabaseRecoveryRecord,
  canCleanup: () => boolean,
  storageAdapter: ContentDatabaseStorageAdapter = "idb",
) => {
  if (!supportsContentDatabaseStructuralRecovery(storageAdapter)) return "deferred" as const;
  if (record.status !== "complete") return "not-due" as const;
  let allRecords: ContentDatabaseRecoveryRecord[];
  let stateDatabase: IDBDatabase | undefined;
  try {
    const openedStateDatabase = await openRecoveryStateDatabase();
    stateDatabase = openedStateDatabase;
    allRecords = await new Promise<ContentDatabaseRecoveryRecord[]>((resolve, reject) => {
      const transaction = openedStateDatabase.transaction(RECOVERY_STATE_STORE, "readonly");
      const request = transaction.objectStore(RECOVERY_STATE_STORE).getAll();
      request.onsuccess = () => resolve(request.result as ContentDatabaseRecoveryRecord[]);
      request.onerror = () => reject(request.error ?? new Error("recovery-state-read-failed"));
      transaction.onabort = () => reject(transaction.error ?? new Error("recovery-state-read-aborted"));
    });
  } catch {
    return "deferred" as const;
  } finally {
    stateDatabase?.close();
  }
  const chain = [record];
  const visited = new Set([record.baseDatabaseName]);
  let cursor = record;
  while (true) {
    let parent: ContentDatabaseRecoveryRecord | undefined;
    for (const candidate of allRecords) {
      if (
        candidate.tenantId === record.tenantId &&
        candidate.status === "complete" &&
        candidate.selectedDatabaseName === cursor.baseDatabaseName &&
        candidate.baseDatabaseName !== cursor.baseDatabaseName
      ) {
        parent = candidate;
        break;
      }
    }
    if (!parent || visited.has(parent.baseDatabaseName)) break;
    visited.add(parent.baseDatabaseName);
    chain.push(parent);
    cursor = parent;
  }

  const cleanOne = async (candidate: ContentDatabaseRecoveryRecord) => {
    if (candidate.originalRetainedBecauseChanged) return "retained-after-changes" as const;
    if (
      !candidate.cleanupAfter ||
      Date.now() < candidate.cleanupAfter ||
      candidate.originalDatabaseCleanedAt
    ) return "not-due" as const;
    if (!canCleanup()) return "deferred" as const;
    let originalDb: PouchDB.Database | undefined;
    try {
      const originalExists = await indexedDbExists(`_pouch_${candidate.baseDatabaseName}`);
      if (originalExists === null) return "deferred" as const;
      if (!originalExists) {
        const markedAbsent: ContentDatabaseRecoveryRecord = {
          ...candidate,
          cleanupAfter: undefined,
          originalDatabaseCleanedAt: Date.now(),
        };
        if (!(await writeRecoveryRecordIfCurrent(markedAbsent, candidate))) return "deferred" as const;
        return "already-absent" as const;
      }
      originalDb = await createLocalPouchDatabase(candidate.baseDatabaseName);
      const originalAdapter =
        (originalDb as PouchDB.Database & { adapter?: string }).adapter;
      if (!supportsContentDatabaseStructuralRecovery(originalAdapter ?? "unknown")) {
        return "deferred" as const;
      }
      const info = await originalDb.info();
      if (
        candidate.originalUpdateSequence === undefined ||
        stableSequence(info.update_seq) !== stableSequence(candidate.originalUpdateSequence)
      ) {
        const retained: ContentDatabaseRecoveryRecord = {
          ...candidate,
          cleanupAfter: undefined,
          originalRetainedBecauseChanged: true,
        };
        if (!(await writeRecoveryRecordIfCurrent(retained, candidate))) return "deferred" as const;
        return "retained-after-changes" as const;
      }
      if (!canCleanup()) return "deferred" as const;
      const cleanupClaim: ContentDatabaseRecoveryRecord = {
        ...candidate,
        cleanupStartedAt: Date.now(),
      };
      if (!(await writeRecoveryRecordIfCurrent(cleanupClaim, candidate))) return "deferred" as const;
      const databaseToDestroy = originalDb;
      originalDb = undefined;
      await releaseLocalPouchDatabase(candidate.baseDatabaseName, databaseToDestroy);
      await destroyLocalPouchDatabase(candidate.baseDatabaseName);
      const cleaned: ContentDatabaseRecoveryRecord = {
        ...cleanupClaim,
        cleanupAfter: undefined,
        originalDatabaseCleanedAt: Date.now(),
        cleanupStartedAt: undefined,
      };
      if (!(await writeRecoveryRecordIfCurrent(cleaned, cleanupClaim))) return "deferred" as const;
      return "cleaned" as const;
    } catch {
      return "deferred" as const;
    } finally {
      if (originalDb) {
        await releaseLocalPouchDatabase(candidate.baseDatabaseName, originalDb).catch(() => undefined);
      }
    }
  };

  let outcome: "not-due" | "deferred" | "cleaned" | "already-absent" | "retained-after-changes" = "not-due";
  for (const candidate of chain) {
    const result = await cleanOne(candidate);
    if (result === "retained-after-changes") outcome = result;
    else if (result === "deferred" && outcome !== "retained-after-changes") outcome = result;
    else if ((result === "cleaned" || result === "already-absent") && outcome === "not-due") outcome = result;
  }
  return outcome;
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

const readRevisionAttachment = async (
  database: PouchDB.Database,
  leaf: LocalRevisionLeaf,
  attachmentName: string,
) => {
  const attachmentDatabase = database as unknown as {
    getAttachment: (documentId: string, attachmentName: string, options: { rev: string }) => Promise<unknown>;
  };
  if (typeof attachmentDatabase.getAttachment !== "function") throw new Error("attachment-read-unavailable");
  return attachmentDatabase.getAttachment(leaf.documentId, attachmentName, { rev: leaf.revisionId });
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

export const verifyRevisionBodiesAndAttachments = async (
  sourceDb: PouchDB.Database,
  replacementDb: PouchDB.Database,
  leaves: LocalRevisionLeaf[],
  pathologicalDocumentIds: ReadonlySet<string>,
  onProgress?: (completed: number, total: number) => void,
) => {
  let attachmentBytes = 0;
  let completed = 0;
  for (let offset = 0; offset < leaves.length;) {
    // A bulkGet for an incident document expands its entire stored ancestry.
    // Read those leaves individually so a batch cannot multiply that peak.
    const batchSize = pathologicalDocumentIds.has(leaves[offset].documentId) ? 1 : 25;
    const batch = leaves.slice(offset, offset + batchSize);
    offset += batch.length;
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
      let revisionAttachmentBytes = 0;
      for (const name of attachmentNames) {
        const sourceAttachment = sourceAttachments[name];
        const replacementAttachment = replacementAttachments[name];
        if (
          typeof sourceAttachment.digest !== "string" ||
          !sourceAttachment.digest ||
          sourceAttachment.digest !== replacementAttachment.digest ||
          sourceAttachment.length !== replacementAttachment.length ||
          typeof sourceAttachment.length !== "number" ||
          !Number.isSafeInteger(sourceAttachment.length) ||
          sourceAttachment.length < 0 ||
          revisionAttachmentBytes + sourceAttachment.length > MAX_ATTACHMENT_BYTES_PER_REVISION ||
          attachmentBytes + sourceAttachment.length > MAX_ATTACHMENT_BYTES_PER_RECOVERY
        ) return false;
        revisionAttachmentBytes += sourceAttachment.length;
      }
      attachmentBytes += revisionAttachmentBytes;

      // Fetch bodies only after all metadata in this revision passes. Read one
      // attachment at a time rather than expanding every body in the revision.
      for (const name of attachmentNames) {
        const sourceBody = await readRevisionAttachment(sourceDb, leaf, name);
        const sourceBytes = await getAttachmentBytes(sourceBody);
        if (!sourceBytes || sourceBytes.length !== sourceAttachments[name].length) return false;
        const replacementBody = await readRevisionAttachment(replacementDb, leaf, name);
        const replacementBytes = await getAttachmentBytes(replacementBody);
        if (
          !replacementBytes ||
          replacementBytes.length !== sourceAttachments[name].length ||
          !areBytesEqual(sourceBytes, replacementBytes)
        ) return false;
      }
    }
    completed += batch.length;
    onProgress?.(completed, leaves.length);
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
  onAuditProgress,
  onReplicationProgress,
  onVerificationProgress,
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
  onAuditProgress?: (completed: number, total: number) => void;
  onReplicationProgress?: (docsRead: number, docsWritten: number) => void;
  onVerificationProgress?: (completed: number, total: number) => void;
}): Promise<RunContentRecoveryResult> => {
  let record = await readRecoveryRecord(tenantId, baseDatabaseName);
  if (!record || (record.status !== "eligible" && record.status !== "running")) {
    throw new Error("recovery-not-eligible");
  }
  const recoveryStateChanged = async (): Promise<RunContentRecoveryResult> => {
    record = await readRecoveryRecord(tenantId, baseDatabaseName) ?? record!;
    if (record.status === "complete") return { status: "complete", record };
    return { status: "deferred", record, reason: "recovery-state-changed" };
  };
  const persistCurrentRecord = async (next: ContentDatabaseRecoveryRecord) => {
    if (!(await writeRecoveryRecordIfCurrent(next, record))) return false;
    record = next;
    return true;
  };
  if (record.retryAfter && Date.now() < record.retryAfter) {
    return {
      status: "deferred",
      record,
      reason: record.reason ?? "network-or-authentication",
    };
  }
  const sourceAdapter = (sourceDb as PouchDB.Database & { adapter?: string }).adapter;
  if (!supportsContentDatabaseStructuralRecovery(sourceAdapter ?? "unknown")) {
    const deferred = await setContentDatabaseRecoveryDeferred(record, "recovery-unsupported");
    if (
      deferred.status === "complete" ||
      deferred.generationId !== record.generationId ||
      deferred.selectedDatabaseName !== record.selectedDatabaseName ||
      deferred.status !== "deferred" ||
      deferred.reason !== "recovery-unsupported"
    ) {
      record = deferred;
      return await recoveryStateChanged();
    }
    return { status: "deferred", record: deferred, reason: "recovery-unsupported" };
  }
  if (!isExclusive() || !isCurrent()) {
    const deferred = await setContentDatabaseRecoveryDeferred(record, "multiple-contexts");
    if (
      deferred.status === "complete" ||
      deferred.generationId !== record.generationId ||
      deferred.selectedDatabaseName !== record.selectedDatabaseName ||
      deferred.status !== "deferred" ||
      deferred.reason !== "multiple-contexts"
    ) {
      record = deferred;
      return await recoveryStateChanged();
    }
    return { status: "deferred", record: deferred, reason: "multiple-contexts" };
  }

  const replacementDatabaseName = record.replacementDatabaseName ??
    `${baseDatabaseName}-recovery-${crypto.randomUUID()}`;
  const startedRecord: ContentDatabaseRecoveryRecord = {
    ...record,
    status: "running",
    phase: "audit",
    replacementDatabaseName,
    attemptCount: record.attemptCount + 1,
    startedAt: Date.now(),
    reason: undefined,
    legacyContextPreparedAt: undefined,
  };
  if (!(await persistCurrentRecord(startedRecord))) return await recoveryStateChanged();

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
        retryAfter: recoveryRetryAfter(record!.attemptCount, reason),
        missingRevisionCount,
      };
      if (!(await persistCurrentRecord(resumable))) return await recoveryStateChanged();
      return { status: "deferred" as const, record: resumable, reason };
    }
    const deferred = await setContentDatabaseRecoveryDeferred(record!, reason, missingRevisionCount);
    if (
      deferred.status === "complete" ||
      deferred.generationId !== record!.generationId ||
      deferred.selectedDatabaseName !== record!.selectedDatabaseName ||
      deferred.status !== "deferred" ||
      deferred.reason !== reason
    ) {
      record = deferred;
      return await recoveryStateChanged();
    }
    record = deferred;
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
      onAuditProgress,
    );
    const auditedRecord: ContentDatabaseRecoveryRecord = {
      ...record!,
      originalMetrics: originalSnapshot.metrics,
      missingRevisionCount: revisionAudit.missingRevisionCount,
      auditCompleted: true,
      originalUpdateSequence: originalInfoBefore.update_seq,
      phase: "media",
    };
    if (!(await persistCurrentRecord(auditedRecord))) return await recoveryStateChanged();
    if (revisionAudit.missingRevisionCount > 0) {
      return await defer("local-revisions-not-acknowledged", revisionAudit.missingRevisionCount);
    }
    if (!isExclusive() || !isCurrent()) return await defer("multiple-contexts");
    const afterAuditInfo = await sourceDb.info();
    if (stableSequence(afterAuditInfo.update_seq) !== stableSequence(originalInfoBefore.update_seq)) {
      return await defer("local-database-changed");
    }

    const replacementDb = await createLocalPouchDatabase(replacementDatabaseName, { signal });
    try {
      const replacementAdapter =
        (replacementDb as PouchDB.Database & { adapter?: string }).adapter;
      if (!supportsContentDatabaseStructuralRecovery(replacementAdapter ?? "unknown")) {
        return await defer("recovery-unsupported");
      }
      await replacementDb.info();
      if (!isExclusive() || !isCurrent()) return await defer("multiple-contexts");

      onPhase?.("media");
      const mediaReplication = await sourceDb.replicate.to(replacementDb, {
        retry: false,
        doc_ids: [MEDIA_DOCUMENT_ID],
      });
      if (!isReplicationComplete(mediaReplication)) return await defer("replication-incomplete", undefined, true);

      const replicationRecord = { ...record!, phase: "replication" as const };
      if (!(await persistCurrentRecord(replicationRecord))) return await recoveryStateChanged();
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
      const verificationRecord = { ...record!, phase: "verification" as const };
      if (!(await persistCurrentRecord(verificationRecord))) return await recoveryStateChanged();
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
          after.duplicateNodeEntries <= Math.max(16, before.duplicateNodeEntries * 0.1)
        );
      });
      const structuralReduction = originalSnapshot.metrics.duplicateNodeEntries > 0 &&
        replacementSnapshot.metrics.duplicateNodeEntries <= Math.max(
          32,
          Math.floor(originalSnapshot.metrics.duplicateNodeEntries * 0.01),
        ) &&
        replacementSnapshot.metrics.complexDocumentCount === 0;
      if (uncoveredLeafCount || !complexDocumentImproved || !structuralReduction) {
        return await defer("replacement-verification-failed");
      }
      let revisionContentAvailable = false;
      try {
        revisionContentAvailable = await verifyRevisionBodiesAndAttachments(
          sourceDb,
          replacementDb,
          originalSnapshot.leaves,
          new Set(originalSnapshot.complexDocuments?.map(({ documentId }) => documentId) ?? []),
          onVerificationProgress,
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
        ...record!,
        status: "complete",
        phase: undefined,
        reason: undefined,
        selectedDatabaseName: replacementDatabaseName,
        replacementDatabaseName,
        originalMetrics: originalSnapshot.metrics,
        replacementMetrics: replacementSnapshot.metrics,
        lastInspectedMetrics: replacementSnapshot.metrics,
        healthClassification: classifyContentDatabaseHealth(replacementSnapshot.metrics),
        lastSuccessfulInspectionAt: now,
        lastInspectionAttemptAt: now,
        lastEligibilityRevalidationAt: now,
        retryAfter: undefined,
        auditCompleted: true,
        missingRevisionCount: 0,
        originalUpdateSequence: originalInfoBefore.update_seq,
        completedAt: now,
        cleanupAfter: now + CONTENT_DATABASE_RECOVERY_ROLLBACK_MS,
      };
      if (!(await persistCurrentRecord(completed))) return await recoveryStateChanged();
      return { status: "complete", record: completed };
    } finally {
      await releaseLocalPouchDatabase(replacementDatabaseName, replacementDb).catch(() => undefined);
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
  replacement.duplicateNodeEntries <= Math.max(32, Math.floor(source.duplicateNodeEntries * 0.01)) &&
  replacement.nodeEntries <= source.nodeEntries - Math.min(source.duplicateNodeEntries, Math.floor(source.duplicateNodeEntries * 0.9)),
);
