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

const LEGACY_STORAGE_PREFIX = "worshipsync.service-plan-song-attachment.v1:";
const STORAGE_PREFIX = "worshipsync.service-plan-song-attachment.v2:";

type RecoveryScope = Pick<
  ServicePlanSongAttachmentRecovery,
  "ownerKey" | "churchId" | "planKey" | "songId"
>;

const scopeTuple = ({ ownerKey, churchId, planKey, songId }: RecoveryScope) => [
  ownerKey,
  churchId,
  planKey,
  songId,
];

const storageKey = (record: ServicePlanSongAttachmentRecovery) =>
  `${STORAGE_PREFIX}${encodeURIComponent(JSON.stringify([
    ...scopeTuple(record),
    record.intent.operationId,
  ]))}`;

const operationLockName = (
  scope: RecoveryScope,
  operationId: string,
) => JSON.stringify([
  "worshipsync-service-plan-song-attachment-recovery",
  ...scopeTuple(scope),
  operationId,
]);

const withOperationLock = <T,>(
  scope: RecoveryScope,
  operationId: string,
  operation: () => T | Promise<T>,
) => {
  if (typeof navigator === "undefined" || !navigator.locks) {
    return Promise.reject<T>(
      new Error("Cross-window attachment recovery coordination is unavailable."),
    );
  }
  return navigator.locks.request(
    operationLockName(scope, operationId),
    { mode: "exclusive" },
    operation,
  );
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

type StoredRecord = {
  key: string;
  record: ServicePlanSongAttachmentRecovery;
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

const readStoredRecords = (
  scope: Omit<RecoveryScope, "planKey"> & { planKey?: string },
): StoredRecord[] => {
  const records: StoredRecord[] = [];
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (!key?.startsWith(STORAGE_PREFIX) && !key?.startsWith(LEGACY_STORAGE_PREFIX)) continue;
    const keyScope = decodeScopeKey(key);
    if (!Array.isArray(keyScope) || keyScope.length < 4 ||
      keyScope[0] !== scope.ownerKey || keyScope[1] !== scope.churchId ||
      keyScope[3] !== scope.songId ||
      (scope.planKey !== undefined && keyScope[2] !== scope.planKey)) continue;

    const raw = window.localStorage.getItem(key);
    if (!raw) continue;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new Error("Saved attachment recovery details are invalid. Review the service plan before trying again.");
    }
    if (!isRecoveryRecord(value) || value.ownerKey !== keyScope[0] ||
      value.churchId !== keyScope[1] || value.planKey !== keyScope[2] ||
      value.songId !== keyScope[3] ||
      (keyScope.length === 5 && keyScope[4] !== value.intent.operationId)) {
      throw new Error("Saved attachment recovery details are invalid. Review the service plan before trying again.");
    }
    records.push({ key, record: value });
  }
  return records;
};

const latestUnresolved = (records: StoredRecord[]) => records
  .map(({ record }) => record)
  .filter((record) => record.status !== "confirmed")
  .sort((left, right) => right.updatedAt - left.updatedAt)[0] ?? null;

export const readServicePlanSongAttachmentRecovery = (
  scope: RecoveryScope,
): ServicePlanSongAttachmentRecovery | null =>
  latestUnresolved(readStoredRecords(scope));

export const saveServicePlanSongAttachmentRecovery = (
  record: ServicePlanSongAttachmentRecovery,
): Promise<ServicePlanSongAttachmentRecovery> => withOperationLock(
  record,
  record.intent.operationId,
  () => {
    const key = storageKey(record);
    const raw = window.localStorage.getItem(key);
    let current: ServicePlanSongAttachmentRecovery | null = null;
    if (raw) {
      let value: unknown;
      try {
        value = JSON.parse(raw);
      } catch {
        throw new Error("Saved attachment recovery details are invalid. Review the service plan before trying again.");
      }
      if (!isRecoveryRecord(value) || value.intent.operationId !== record.intent.operationId ||
        value.ownerKey !== record.ownerKey || value.churchId !== record.churchId ||
        value.planKey !== record.planKey || value.songId !== record.songId) {
        throw new Error("This attachment recovery record belongs to another operation.");
      }
      current = value;
    }

    const expectedRevision = record.storageRevision ?? 0;
    const currentRevision = current?.storageRevision ?? 0;
    if (expectedRevision !== currentRevision) {
      throw new Error("This attachment changed in another WorshipSync window. Reopen it to check the saved plan before retrying.");
    }
    if (current?.status === "confirmed" && record.status !== "confirmed") return current;

    const saved: ServicePlanSongAttachmentRecovery = {
      ...record,
      version: 2,
      storageRevision: currentRevision + 1,
    };
    window.localStorage.setItem(key, JSON.stringify(saved));
    return saved;
  },
);

export const clearServicePlanSongAttachmentRecovery = (
  record: Pick<ServicePlanSongAttachmentRecovery, "ownerKey" | "churchId" | "planKey" | "songId" | "intent">,
): Promise<void> => withOperationLock(record, record.intent.operationId, () => {
  const matching = readStoredRecords(record).filter(({ record: stored }) =>
    stored.intent.operationId === record.intent.operationId);
  matching.forEach(({ key }) => window.localStorage.removeItem(key));
});

export const findLatestServicePlanSongAttachmentRecovery = (
  scope: Omit<RecoveryScope, "planKey">,
  planKeys: string[],
) => {
  const candidatePlanKeys = new Set(planKeys);
  const records = readStoredRecords(scope);
  records.forEach(({ record }) => candidatePlanKeys.add(record.planKey));
  return Array.from(candidatePlanKeys)
    .flatMap((planKey) => readStoredRecords({ ...scope, planKey }))
    .map(({ record }) => record)
    .filter((record) => record.status !== "confirmed")
    .sort((left, right) => right.updatedAt - left.updatedAt)[0] ?? null;
};
