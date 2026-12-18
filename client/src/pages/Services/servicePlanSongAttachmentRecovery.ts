import type { ServicePlanSongAttachmentIntent } from "./servicePlanSongQuickAttach";

export type ServicePlanSongAttachmentRecoveryStatus =
  | "prepared"
  | "attempted"
  | "pre-commit-failure"
  | "uncertain"
  | "destination-invalidated"
  | "confirmed";

export type ServicePlanSongAttachmentRecovery = {
  version: 1 | 2;
  ownerKey: string;
  churchId: string;
  planKey: string;
  songId: string;
  intent: ServicePlanSongAttachmentIntent;
  priorReferenceIds: string[];
  status: ServicePlanSongAttachmentRecoveryStatus;
  everAttempted: boolean;
  updatedAt: number;
  /** Revision of the exact operation record, used to reject stale window writes. */
  storageRevision?: number;
};

export type PersistedServicePlanSongAttachmentRecovery = ServicePlanSongAttachmentRecovery & {
  storageRevision: number;
};

const DATABASE_NAME = "worshipsync-service-plan-song-attachment-recovery";
const DATABASE_VERSION = 1;
const STORE_NAME = "records";
const LEGACY_STORAGE_PREFIX = "worshipsync.service-plan-song-attachment.v1:";
const STORAGE_PREFIX = "worshipsync.service-plan-song-attachment.v2:";
const INVALID_RECOVERY_MESSAGE =
  "Saved attachment recovery details are invalid. Review the service plan before trying again.";
const CONFLICTING_RECOVERY_MESSAGE =
  "Attachment recovery changed in another WorshipSync window. Review the saved service plan before trying again.";
const UNAVAILABLE_MESSAGE =
  "This device cannot store attachment recovery details. The service plan was not changed. Try again when device storage is available.";

type RecoveryScope = Pick<
  ServicePlanSongAttachmentRecovery,
  "ownerKey" | "churchId" | "planKey" | "songId"
>;

type SearchScope = Omit<RecoveryScope, "planKey"> & { planKey?: string };

type OperationEntry = {
  id: string;
  kind: "operation";
  record: ServicePlanSongAttachmentRecovery;
};

type LegacyEntry = {
  id: string;
  kind: "legacy";
  record: ServicePlanSongAttachmentRecovery;
  sourceKey: string;
  sourceRaw: string;
  /** Keeps a copied migration snapshot from competing with later operation revisions. */
  migrationState?: "unacknowledged" | "pending" | "acknowledged";
};

type RecoveryEntry = OperationEntry | LegacyEntry;
type LegacySnapshot = Pick<LegacyEntry, "sourceKey" | "sourceRaw" | "record">;

let databasePromise: Promise<IDBDatabase> | null = null;

const scopeTuple = ({ ownerKey, churchId, planKey, songId }: RecoveryScope) => [
  ownerKey,
  churchId,
  planKey,
  songId,
];

const operationId = (scope: RecoveryScope, id: string) =>
  JSON.stringify([...scopeTuple(scope), id]);

const operationStorageId = (record: ServicePlanSongAttachmentRecovery) =>
  `operation:${operationId(record, record.intent.operationId)}`;

const legacyEntryId = (key: string, raw: string, suffix = "") =>
  `legacy:${encodeURIComponent(key)}:${raw.length.toString(36)}:${hashLegacyValue(raw)}${suffix}`;

const hashLegacyValue = (value: string) => {
  let first = 2166136261;
  let second = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 16777619);
    second = Math.imul(second ^ code, 0x85ebca6b);
  }
  return `${(first >>> 0).toString(36)}-${(second >>> 0).toString(36)}`;
};

const openDatabase = () => {
  if (typeof indexedDB === "undefined") {
    return Promise.reject<IDBDatabase>(new Error(UNAVAILABLE_MESSAGE));
  }
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      let request: IDBOpenDBRequest;
      try {
        request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      } catch {
        databasePromise = null;
        reject(new Error(UNAVAILABLE_MESSAGE));
        return;
      }
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
          request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      };
      request.onerror = () => {
        databasePromise = null;
        reject(request.error ?? new Error(UNAVAILABLE_MESSAGE));
      };
      request.onblocked = () => {
        databasePromise = null;
        reject(new Error("Attachment recovery is waiting for another WorshipSync window."));
      };
      request.onsuccess = () => {
        const database = request.result;
        database.onversionchange = () => {
          database.close();
          databasePromise = null;
        };
        resolve(database);
      };
    });
  }
  return databasePromise;
};

const isDestination = (value: unknown): value is ServicePlanSongAttachmentIntent["destination"] =>
  Boolean(value && typeof value === "object" && "kind" in value &&
    ((value.kind === "existing-section" && "sectionId" in value && typeof value.sectionId === "string") ||
      (value.kind === "initially-empty-plan" && "sectionId" in value && typeof value.sectionId === "string")));

const isRecoveryRecord = (value: unknown): value is ServicePlanSongAttachmentRecovery => {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<ServicePlanSongAttachmentRecovery>;
  const intent = record.intent;
  return (record.version === 1 || record.version === 2) && typeof record.ownerKey === "string" &&
    typeof record.churchId === "string" && typeof record.planKey === "string" &&
    typeof record.songId === "string" && Array.isArray(record.priorReferenceIds) &&
    record.priorReferenceIds.every((id) => typeof id === "string") &&
    typeof record.everAttempted === "boolean" && Number.isFinite(record.updatedAt) &&
    (record.storageRevision === undefined || Number.isSafeInteger(record.storageRevision)) &&
    ["prepared", "attempted", "pre-commit-failure", "uncertain", "destination-invalidated", "confirmed"].includes(String(record.status)) &&
    Boolean(intent && intent.ownerKey === record.ownerKey && intent.churchId === record.churchId &&
      intent.planKey === record.planKey && intent.songId === record.songId &&
      typeof intent.sectionId === "string" && isDestination(intent.destination) &&
      typeof intent.elementId === "string" && typeof intent.referenceId === "string" &&
      typeof intent.operationId === "string");
};

const decodeScopeKey = (key: string): unknown => {
  const prefix = key.startsWith(STORAGE_PREFIX)
    ? STORAGE_PREFIX
    : key.startsWith(LEGACY_STORAGE_PREFIX)
      ? LEGACY_STORAGE_PREFIX
      : null;
  if (!prefix) return null;
  try {
    return JSON.parse(decodeURIComponent(key.slice(prefix.length)));
  } catch {
    return null;
  }
};

const matchesSearchScope = (record: ServicePlanSongAttachmentRecovery, scope: SearchScope) =>
  record.ownerKey === scope.ownerKey && record.churchId === scope.churchId &&
  record.songId === scope.songId &&
  (scope.planKey === undefined || record.planKey === scope.planKey);

/**
 * Capture the old localStorage values before opening a transaction. Migration
 * writes those exact snapshots to IndexedDB first, then removes only a source
 * key that still contains the value that was durably copied.
 */
const readLegacySnapshots = (scope: SearchScope): LegacySnapshot[] => {
  if (typeof window === "undefined") return [];
  let length: number;
  try {
    length = window.localStorage.length;
  } catch {
    throw new Error(UNAVAILABLE_MESSAGE);
  }

  const snapshots: LegacySnapshot[] = [];
  for (let index = 0; index < length; index += 1) {
    let key: string | null;
    try {
      key = window.localStorage.key(index);
    } catch {
      throw new Error(UNAVAILABLE_MESSAGE);
    }
    if (!key?.startsWith(STORAGE_PREFIX) && !key?.startsWith(LEGACY_STORAGE_PREFIX)) continue;
    const keyScope = decodeScopeKey(key);
    if (!Array.isArray(keyScope) || (keyScope.length !== 4 && keyScope.length !== 5) ||
      keyScope[0] !== scope.ownerKey || keyScope[1] !== scope.churchId ||
      keyScope[3] !== scope.songId ||
      (scope.planKey !== undefined && keyScope[2] !== scope.planKey)) continue;

    let raw: string | null;
    try {
      raw = window.localStorage.getItem(key);
    } catch {
      throw new Error(UNAVAILABLE_MESSAGE);
    }
    if (raw === null) continue;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new Error(INVALID_RECOVERY_MESSAGE);
    }
    if (!isRecoveryRecord(value) || value.ownerKey !== keyScope[0] ||
      value.churchId !== keyScope[1] || value.planKey !== keyScope[2] ||
      value.songId !== keyScope[3] ||
      (keyScope.length === 5 && keyScope[4] !== value.intent.operationId) ||
      !matchesSearchScope(value, scope)) {
      throw new Error(INVALID_RECOVERY_MESSAGE);
    }
    snapshots.push({ sourceKey: key, sourceRaw: raw, record: value });
  }
  return snapshots;
};

const sameIntent = (
  left: ServicePlanSongAttachmentIntent,
  right: ServicePlanSongAttachmentIntent,
) => JSON.stringify(left) === JSON.stringify(right);

/** Ignores only storage format and timestamps; operation data must still match. */
const sameRecoveryContent = (
  left: ServicePlanSongAttachmentRecovery,
  right: ServicePlanSongAttachmentRecovery,
) => sameIntent(left.intent, right.intent) &&
  left.priorReferenceIds.length === right.priorReferenceIds.length &&
  left.priorReferenceIds.every((id, index) => id === right.priorReferenceIds[index]) &&
  left.status === right.status && left.everAttempted === right.everAttempted;

const selectNewest = (records: ServicePlanSongAttachmentRecovery[]) =>
  [...records].sort((left, right) =>
    (right.storageRevision ?? 0) - (left.storageRevision ?? 0) ||
    right.updatedAt - left.updatedAt,
  )[0];

const entryMatchesScope = (entry: RecoveryEntry, scope: SearchScope) =>
  matchesSearchScope(entry.record, scope);

const groupByOperation = (entries: RecoveryEntry[]) => {
  const groups = new Map<string, RecoveryEntry[]>();
  entries.forEach((entry) => {
    const key = operationStorageId(entry.record);
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  });
  return groups;
};

const legacySourceKeyIsSafe = (
  entry: LegacyEntry,
  operation: OperationEntry | undefined,
  group: RecoveryEntry[],
) => {
  if (entry.migrationState === "acknowledged") return true;
  if (operation) {
    return sameRecoveryContent(entry.record, operation.record);
  }
  return group.every((candidate) =>
    (candidate.kind === "legacy" && candidate.migrationState === "acknowledged") ||
    sameRecoveryContent(entry.record, candidate.record));
};

const reconcileLegacyRecords = async (
  scope: SearchScope,
): Promise<RecoveryEntry[]> => {
  const snapshots = readLegacySnapshots(scope);
  const database = await openDatabase();

  return new Promise<RecoveryEntry[]>((resolve, reject) => {
    let transaction: IDBTransaction;
    try {
      // IndexedDB serializes these read-modify-write transactions across
      // windows, so no Web Locks API or long-lived network transaction is used.
      transaction = database.transaction(STORE_NAME, "readwrite");
    } catch {
      reject(new Error(UNAVAILABLE_MESSAGE));
      return;
    }
    const store = transaction.objectStore(STORE_NAME);
    const request = store.getAll();
    let result: RecoveryEntry[] = [];
    let safeLegacySnapshots: LegacySnapshot[] = [];
    let conflict = false;

    request.onsuccess = () => {
      const entries = new Map<string, RecoveryEntry>(
        (request.result as RecoveryEntry[]).map((entry) => [entry.id, entry]),
      );

      snapshots.forEach((snapshot) => {
        const baseId = legacyEntryId(snapshot.sourceKey, snapshot.sourceRaw);
        let id = baseId;
        let suffix = 0;
        while (entries.has(id)) {
          const existing = entries.get(id) as LegacyEntry;
          if (existing.kind === "legacy" && existing.sourceKey === snapshot.sourceKey &&
            existing.sourceRaw === snapshot.sourceRaw) {
            if (existing.migrationState === "acknowledged") {
              // The source had been removed when this snapshot was acknowledged.
              // Its exact reappearance is a new legacy write, even if the bytes
              // happen to match the archived migration evidence.
              existing.migrationState = "unacknowledged";
              store.put(existing);
            }
            return;
          }
          suffix += 1;
          id = legacyEntryId(snapshot.sourceKey, snapshot.sourceRaw, `:${suffix}`);
        }
        const entry: LegacyEntry = {
          id,
          kind: "legacy",
          record: snapshot.record,
          sourceKey: snapshot.sourceKey,
          sourceRaw: snapshot.sourceRaw,
          migrationState: "unacknowledged",
        };
        entries.set(id, entry);
        store.put(entry);
      });

      const matchingEntries = [...entries.values()].filter((entry) => entryMatchesScope(entry, scope));
      const groups = groupByOperation(matchingEntries);
      groups.forEach((group) => {
        const operation = group.find((entry): entry is OperationEntry => entry.kind === "operation");
        const legacy = group.filter((entry): entry is LegacyEntry => entry.kind === "legacy");
        const activeLegacy = legacy.filter((entry) => entry.migrationState !== "acknowledged");

        if (!operation && activeLegacy.length > 0) {
          const first = activeLegacy[0].record;
          if (activeLegacy.every((entry) => sameRecoveryContent(entry.record, first))) {
            activeLegacy.forEach((entry) => {
              entry.migrationState = "pending";
              store.put(entry);
            });
            const newest = selectNewest(activeLegacy.map((entry) => entry.record));
            const migrated: OperationEntry = {
              id: operationStorageId(newest),
              kind: "operation",
              record: {
                ...newest,
                version: 2,
                storageRevision: newest.storageRevision ?? 1,
              },
            };
            entries.set(migrated.id, migrated);
            store.put(migrated);
          } else {
            conflict = true;
          }
        } else if (operation) {
          activeLegacy.forEach((entry) => {
            const exactSourceStillPresent = snapshots.some((snapshot) =>
              snapshot.sourceKey === entry.sourceKey && snapshot.sourceRaw === entry.sourceRaw);
            // Phase 5A stored migration snapshots before this acknowledgement field
            // existed. If that exact legacy value is no longer present, it is
            // historical evidence; any replacement was captured above as a new,
            // explicitly unacknowledged entry and is still compared below.
            const needsAcknowledgement = entry.migrationState === "pending" ||
              entry.migrationState === undefined;
            if (needsAcknowledgement && !exactSourceStillPresent) {
              entry.migrationState = "acknowledged";
              store.put(entry);
            }
          });
          if (legacy.some((entry) => entry.migrationState !== "acknowledged" &&
            !sameRecoveryContent(entry.record, operation.record))) {
            conflict = true;
          }
        }
      });

      result = [...entries.values()];
      safeLegacySnapshots = snapshots.filter((snapshot) => {
        const legacy = result.filter((entry): entry is LegacyEntry => entry.kind === "legacy" &&
          entry.sourceKey === snapshot.sourceKey && entry.sourceRaw === snapshot.sourceRaw);
        if (legacy.length === 0) return false;
        const safe = legacy.every((entry) => {
          const group = groups.get(operationStorageId(entry.record)) ?? [];
          const operation = group.find((candidate): candidate is OperationEntry => candidate.kind === "operation");
          return legacySourceKeyIsSafe(entry, operation, group);
        });
        if (safe) {
          legacy.forEach((entry) => {
            if (entry.migrationState !== "acknowledged") {
              entry.migrationState = "pending";
              store.put(entry);
            }
          });
        }
        return safe;
      });
    };

    request.onerror = () => reject(request.error ?? new Error(UNAVAILABLE_MESSAGE));
    transaction.oncomplete = () => {
      // Once the IndexedDB transaction commits, remove only the exact local
      // value copied. A changed value from an older open app remains for the
      // next reconciliation pass instead of being deleted as stale data.
      let changedSource = false;
      let sourceStorageUnavailable = false;
      safeLegacySnapshots.forEach(({ sourceKey, sourceRaw }) => {
        try {
          const currentValue = window.localStorage.getItem(sourceKey);
          if (currentValue === sourceRaw) {
            window.localStorage.removeItem(sourceKey);
          } else if (currentValue !== null) {
            changedSource = true;
          }
        } catch {
          sourceStorageUnavailable = true;
          // The durable IndexedDB copy is authoritative; an old shadow can be
          // retried on the next read if browser storage is temporarily blocked.
        }
      });
      if (conflict || changedSource) {
        reject(new Error(CONFLICTING_RECOVERY_MESSAGE));
        return;
      }
      if (sourceStorageUnavailable) {
        reject(new Error(UNAVAILABLE_MESSAGE));
        return;
      }
      resolve(result);
    };
    transaction.onerror = () => reject(transaction.error ?? new Error(UNAVAILABLE_MESSAGE));
    transaction.onabort = () => reject(transaction.error ?? new Error(UNAVAILABLE_MESSAGE));
  });
};

const readOperationRecords = async (scope: SearchScope) => {
  const entries = await reconcileLegacyRecords(scope);
  const matching = entries.filter((entry) => entryMatchesScope(entry, scope));
  const resolved: ServicePlanSongAttachmentRecovery[] = [];
  groupByOperation(matching).forEach((group) => {
    const operation = group.find((entry): entry is OperationEntry => entry.kind === "operation");
    const legacy = group.filter((entry): entry is LegacyEntry => entry.kind === "legacy");
    if (operation) {
      if (legacy.some((entry) => entry.migrationState !== "acknowledged" &&
        !sameRecoveryContent(entry.record, operation.record))) {
        throw new Error(CONFLICTING_RECOVERY_MESSAGE);
      }
      resolved.push(operation.record);
      return;
    }
    const activeLegacy = legacy.filter((entry) => entry.migrationState !== "acknowledged");
    if (activeLegacy.length === 0) return;
    if (!activeLegacy.every((entry) => sameRecoveryContent(entry.record, activeLegacy[0].record))) {
      throw new Error(CONFLICTING_RECOVERY_MESSAGE);
    }
    resolved.push(selectNewest(activeLegacy.map((entry) => entry.record)));
  });
  return resolved;
};

const latestUnresolved = (records: ServicePlanSongAttachmentRecovery[]) => records
  .filter((record) => record.status !== "confirmed")
  .sort((left, right) => right.updatedAt - left.updatedAt)[0] ?? null;

const assertSameOperation = (
  current: ServicePlanSongAttachmentRecovery,
  requested: ServicePlanSongAttachmentRecovery,
) => {
  if (current.intent.operationId !== requested.intent.operationId ||
    current.ownerKey !== requested.ownerKey || current.churchId !== requested.churchId ||
    current.planKey !== requested.planKey || current.songId !== requested.songId ||
    !sameIntent(current.intent, requested.intent)) {
    throw new Error("This attachment recovery record belongs to another operation.");
  }
};

export const readServicePlanSongAttachmentRecovery = async (
  scope: RecoveryScope,
): Promise<ServicePlanSongAttachmentRecovery | null> =>
  latestUnresolved(await readOperationRecords(scope));

export const saveServicePlanSongAttachmentRecovery = async (
  record: ServicePlanSongAttachmentRecovery,
): Promise<PersistedServicePlanSongAttachmentRecovery> => {
  const existingRecords = await readOperationRecords(record);
  const matching = existingRecords.find((candidate) => candidate.intent.operationId === record.intent.operationId);
  if (matching) assertSameOperation(matching, record);

  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    const id = operationStorageId(record);
    const request = store.get(id);
    let result: PersistedServicePlanSongAttachmentRecovery | null = null;
    let revisionConflict = false;
    let recordConflict = false;

    request.onsuccess = () => {
      const entry = request.result as OperationEntry | undefined;
      const current = entry?.kind === "operation" ? entry.record : undefined;
      if (current) {
        try {
          assertSameOperation(current, record);
        } catch {
          recordConflict = true;
          return;
        }
      }
      const expectedRevision = record.storageRevision ?? 0;
      const currentRevision = current?.storageRevision ?? 0;
      if ((current && current.storageRevision === undefined) || expectedRevision !== currentRevision) {
        revisionConflict = true;
        return;
      }
      if (current?.status === "confirmed" && record.status !== "confirmed") {
        result = {
          ...current,
          storageRevision: current.storageRevision as number,
        };
        return;
      }

      result = {
        ...record,
        version: 2,
        storageRevision: currentRevision + 1,
      };
      store.put({ id, kind: "operation", record: result } satisfies OperationEntry);
    };
    request.onerror = () => reject(request.error ?? new Error(UNAVAILABLE_MESSAGE));
    transaction.oncomplete = () => {
      if (recordConflict) {
        reject(new Error("This attachment recovery record belongs to another operation."));
      } else if (revisionConflict || !result) {
        reject(new Error(CONFLICTING_RECOVERY_MESSAGE));
      } else {
        resolve(result);
      }
    };
    transaction.onerror = () => reject(transaction.error ?? new Error(UNAVAILABLE_MESSAGE));
    transaction.onabort = () => reject(transaction.error ?? new Error(UNAVAILABLE_MESSAGE));
  });
};

export const clearServicePlanSongAttachmentRecovery = async (
  record: Pick<
    PersistedServicePlanSongAttachmentRecovery,
    "ownerKey" | "churchId" | "planKey" | "songId" | "intent" | "storageRevision"
  >,
): Promise<void> => {
  const existingRecords = await readOperationRecords(record);
  const current = existingRecords.find((candidate) => candidate.intent.operationId === record.intent.operationId);
  if (!current) return;
  if (current.storageRevision !== record.storageRevision) {
    throw new Error(CONFLICTING_RECOVERY_MESSAGE);
  }
  assertSameOperation(current, record as ServicePlanSongAttachmentRecovery);

  const database = await openDatabase();
  const sourceSnapshotsToClear: LegacySnapshot[] = [];
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    const request = store.getAll();
    let stale = false;
    let wrongOwner = false;
    request.onsuccess = () => {
      const entries = (request.result as RecoveryEntry[]).filter((entry) =>
        entry.record.ownerKey === record.ownerKey && entry.record.churchId === record.churchId &&
        entry.record.planKey === record.planKey && entry.record.songId === record.songId &&
        entry.record.intent.operationId === record.intent.operationId);
      const operation = entries.find((entry): entry is OperationEntry => entry.kind === "operation");
      if (entries.some((entry) => !sameIntent(entry.record.intent, record.intent))) {
        wrongOwner = true;
        return;
      }
      if (!operation || operation.record.storageRevision !== record.storageRevision) {
        stale = true;
        return;
      }
      if (entries.some((entry) => entry.kind === "legacy" && entry.migrationState !== "acknowledged" &&
        !sameRecoveryContent(entry.record, operation.record))) {
        stale = true;
        return;
      }
      entries.forEach((entry) => {
        store.delete(entry.id);
        if (entry.kind === "legacy") {
          sourceSnapshotsToClear.push({
            sourceKey: entry.sourceKey,
            sourceRaw: entry.sourceRaw,
            record: entry.record,
          });
        }
      });
    };
    request.onerror = () => reject(request.error ?? new Error(UNAVAILABLE_MESSAGE));
    transaction.oncomplete = () => {
      if (wrongOwner) reject(new Error("This attachment recovery record belongs to another operation."));
      else if (stale) reject(new Error(CONFLICTING_RECOVERY_MESSAGE));
      else resolve();
    };
    transaction.onerror = () => reject(transaction.error ?? new Error(UNAVAILABLE_MESSAGE));
    transaction.onabort = () => reject(transaction.error ?? new Error(UNAVAILABLE_MESSAGE));
  });

  sourceSnapshotsToClear.forEach(({ sourceKey, sourceRaw }) => {
    try {
      if (window.localStorage.getItem(sourceKey) === sourceRaw) {
        const current = JSON.parse(sourceRaw) as ServicePlanSongAttachmentRecovery;
        if (current.intent.operationId === record.intent.operationId) {
          window.localStorage.removeItem(sourceKey);
        }
      }
    } catch {
      // The operation record is already removed durably from IndexedDB.
    }
  });
};

export const findLatestServicePlanSongAttachmentRecovery = async (
  scope: Omit<RecoveryScope, "planKey">,
  planKeys: string[],
): Promise<ServicePlanSongAttachmentRecovery | null> => {
  const records = await readOperationRecords(scope);
  const candidates = new Set(planKeys);
  records.forEach((record) => candidates.add(record.planKey));
  return latestUnresolved(records.filter((record) => candidates.has(record.planKey)));
};

/** Focused IndexedDB reset for the recovery test suite. */
export const clearServicePlanSongAttachmentRecoveriesForTests = async () => {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).clear();
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not clear attachment recovery test data."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Could not clear attachment recovery test data."));
  });
  try {
    for (let index = window.localStorage.length - 1; index >= 0; index -= 1) {
      const key = window.localStorage.key(index);
      if (key?.startsWith(STORAGE_PREFIX) || key?.startsWith(LEGACY_STORAGE_PREFIX)) {
        window.localStorage.removeItem(key);
      }
    }
  } catch {
    // The test store was still reset.
  }
};
