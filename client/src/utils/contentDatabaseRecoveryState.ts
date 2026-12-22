import type { ContentDatabaseRecoveryRecord, ContentRecoveryReason } from "./contentDatabaseRecovery";

const RECOVERY_STATE_DATABASE = "worshipsync-content-recovery-state";
const RECOVERY_STATE_STORE = "states";
const CONTENT_DATABASE_RECOVERY_VERSION = 1;

export const classifyContentRecoveryFailure = (
  error: unknown,
  isCurrent: boolean,
): ContentRecoveryReason => {
  if (!isCurrent) return "multiple-contexts";
  const failure = error as { status?: number; name?: string } | null;
  if (failure?.status === 403 || failure?.name?.toLowerCase() === "forbidden") {
    return "server-access-denied";
  }
  const errorMessage = error instanceof Error ? error.message : String(error);
  const isConnectionFailure =
    (typeof failure?.status === "number" && (
      failure.status === 0 ||
      failure.status === 401 ||
      failure.status >= 500
    )) ||
    failure?.name === "TypeError" ||
    failure?.name === "AbortError" ||
    /network|fetch|offline|timeout|connection|socket/i.test(errorMessage);
  return isConnectionFailure ? "network-or-authentication" : "recovery-state-unavailable";
};

export const supportsContentDatabaseStructuralRecovery = (adapter: string) =>
  adapter === "idb";

export const getUnsupportedAdapterRecovery = (
  record: ContentDatabaseRecoveryRecord | undefined,
  baseDatabaseName: string,
) => {
  if (!record || record.selectedDatabaseName === baseDatabaseName) return undefined;
  return {
    enabled: false as const,
    selectedDatabaseName: record.selectedDatabaseName,
    status: "deferred" as const,
    reason: "recovery-unsupported" as const,
    record,
  };
};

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

const sameRecoveryGeneration = (
  current: ContentDatabaseRecoveryRecord | undefined,
  expected: ContentDatabaseRecoveryRecord | undefined,
) => {
  if (!current || !expected) return current === expected;
  return current.key === expected.key &&
    current.tenantId === expected.tenantId &&
    current.baseDatabaseName === expected.baseDatabaseName &&
    current.version === expected.version &&
    current.status === expected.status &&
    current.selectedDatabaseName === expected.selectedDatabaseName &&
    current.generationId === expected.generationId &&
    current.replacementDatabaseName === expected.replacementDatabaseName &&
    current.attemptCount === expected.attemptCount &&
    current.phase === expected.phase &&
    current.startedAt === expected.startedAt &&
    current.reason === expected.reason &&
    current.retryAfter === expected.retryAfter &&
    current.lastFailureAt === expected.lastFailureAt &&
    current.completedAt === expected.completedAt &&
    current.lastSuccessfulInspectionAt === expected.lastSuccessfulInspectionAt &&
    current.lastInspectionAttemptAt === expected.lastInspectionAttemptAt &&
    current.lastEligibilityRevalidationAt === expected.lastEligibilityRevalidationAt &&
    current.auditCompleted === expected.auditCompleted &&
    JSON.stringify(current.originalUpdateSequence) === JSON.stringify(expected.originalUpdateSequence) &&
    current.cleanupAfter === expected.cleanupAfter &&
    current.cleanupStartedAt === expected.cleanupStartedAt &&
    current.originalDatabaseCleanedAt === expected.originalDatabaseCleanedAt &&
    current.originalRetainedBecauseChanged === expected.originalRetainedBecauseChanged &&
    current.legacyContextPreparedAt === expected.legacyContextPreparedAt;
};

/** Compare the current owner and target generation in the same IDB transaction. */
export const writeRecoveryRecordIfCurrent = async (
  record: ContentDatabaseRecoveryRecord,
  expected: ContentDatabaseRecoveryRecord | undefined,
) => {
  const database = await openRecoveryStateDatabase();
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const transaction = database.transaction(RECOVERY_STATE_STORE, "readwrite");
      const store = transaction.objectStore(RECOVERY_STATE_STORE);
      let updated = false;
      const sourceKey = expected?.key ?? record.key;
      const sourceLegacyKey = legacyRecoveryStateKey(
        expected?.tenantId ?? record.tenantId,
        expected?.baseDatabaseName ?? record.baseDatabaseName,
      );
      const writeIfCurrent = (
        value: ContentDatabaseRecoveryRecord | undefined,
        storedKey: string | undefined,
      ) => {
        const current = value && expected ? { ...value, key: expected.key } : value;
        if (!sameRecoveryGeneration(current, expected)) return;
        const putIfTargetAvailable = () => {
          if (record.key === storedKey || record.key === sourceKey) {
            store.put(record);
            updated = true;
            return;
          }
          const target = store.get(record.key);
          target.onsuccess = () => {
            if (target.result) return;
            store.put(record);
            updated = true;
          };
          target.onerror = () => reject(target.error ?? new Error("recovery-state-read-failed"));
        };
        putIfTargetAvailable();
      };
      const primary = store.get(sourceKey);
      primary.onsuccess = () => {
        if (primary.result) {
          writeIfCurrent(primary.result as ContentDatabaseRecoveryRecord, sourceKey);
          return;
        }
        const legacy = store.get(sourceLegacyKey);
        legacy.onsuccess = () => writeIfCurrent(
          legacy.result as ContentDatabaseRecoveryRecord | undefined,
          legacy.result ? sourceLegacyKey : undefined,
        );
        legacy.onerror = () => reject(legacy.error ?? new Error("recovery-state-read-failed"));
      };
      primary.onerror = () => reject(primary.error ?? new Error("recovery-state-read-failed"));
      transaction.oncomplete = () => resolve(updated);
      transaction.onabort = () => reject(transaction.error ?? new Error("recovery-state-write-aborted"));
      transaction.onerror = () => reject(transaction.error ?? new Error("recovery-state-write-failed"));
    });
  } finally {
    database.close();
  }
};

export const retryContentDatabaseRecoveryRecord = async (
  record: ContentDatabaseRecoveryRecord | undefined,
  acquireExclusiveLock: (tenantId: string) => Promise<{ release: () => void } | null>,
) => {
  if (!record || record.key !== recoveryStateKey(record.tenantId, record.baseDatabaseName)) return false;
  if (record.retryAfter && Date.now() < record.retryAfter) return false;
  if (
    (record.status !== "deferred" && record.status !== "running") ||
    (record.status === "running" && !record.reason) ||
    record.reason === "replacement-missing-after-cutover" ||
    record.reason === "recovery-unsupported"
  ) return false;
  const lease = await acquireExclusiveLock(record.tenantId);
  if (!lease) return false;
  const next: ContentDatabaseRecoveryRecord = {
    ...record,
    status: "eligible",
    reason: undefined,
    retryAfter: undefined,
    legacyContextPreparedAt: Date.now(),
  };
  try {
    return await writeRecoveryRecordIfCurrent(next, record);
  } finally {
    lease.release();
  }
};
