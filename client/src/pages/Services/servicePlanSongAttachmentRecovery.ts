import type { ServicePlanSongAttachmentIntent } from "./servicePlanSongQuickAttach";

export type ServicePlanSongAttachmentRecoveryStatus =
  | "prepared"
  | "attempted"
  | "pre-commit-failure"
  | "uncertain"
  | "destination-invalidated"
  | "confirmed";

export type ServicePlanSongAttachmentRecovery = {
  version: 1;
  ownerKey: string;
  churchId: string;
  planKey: string;
  songId: string;
  intent: ServicePlanSongAttachmentIntent;
  priorReferenceIds: string[];
  status: ServicePlanSongAttachmentRecoveryStatus;
  everAttempted: boolean;
  updatedAt: number;
};

const STORAGE_PREFIX = "worshipsync.service-plan-song-attachment.v1:";

const storageKey = ({ ownerKey, churchId, planKey, songId }: Pick<
  ServicePlanSongAttachmentRecovery,
  "ownerKey" | "churchId" | "planKey" | "songId"
>) => `${STORAGE_PREFIX}${encodeURIComponent(JSON.stringify([
  ownerKey,
  churchId,
  planKey,
  songId,
]))}`;

const isDestination = (value: unknown): value is ServicePlanSongAttachmentIntent["destination"] =>
  Boolean(value && typeof value === "object" && "kind" in value &&
    ((value.kind === "existing-section" && "sectionId" in value && typeof value.sectionId === "string") ||
      (value.kind === "initially-empty-plan" && "sectionId" in value && typeof value.sectionId === "string")));

const isRecoveryRecord = (value: unknown): value is ServicePlanSongAttachmentRecovery => {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<ServicePlanSongAttachmentRecovery>;
  const intent = record.intent;
  return record.version === 1 && typeof record.ownerKey === "string" &&
    typeof record.churchId === "string" && typeof record.planKey === "string" &&
    typeof record.songId === "string" && Array.isArray(record.priorReferenceIds) &&
    record.priorReferenceIds.every((id) => typeof id === "string") &&
    typeof record.everAttempted === "boolean" && Number.isFinite(record.updatedAt) &&
    ["prepared", "attempted", "pre-commit-failure", "uncertain", "destination-invalidated", "confirmed"].includes(String(record.status)) &&
    Boolean(intent && intent.ownerKey === record.ownerKey && intent.churchId === record.churchId &&
      intent.planKey === record.planKey && intent.songId === record.songId &&
      typeof intent.sectionId === "string" && isDestination(intent.destination) &&
      typeof intent.elementId === "string" && typeof intent.referenceId === "string" &&
      typeof intent.operationId === "string");
};

export const readServicePlanSongAttachmentRecovery = (
  scope: Pick<ServicePlanSongAttachmentRecovery, "ownerKey" | "churchId" | "planKey" | "songId">,
): ServicePlanSongAttachmentRecovery | null => {
  const raw = window.localStorage.getItem(storageKey(scope));
  if (!raw) return null;
  const value: unknown = JSON.parse(raw);
  if (!isRecoveryRecord(value) || value.ownerKey !== scope.ownerKey ||
    value.churchId !== scope.churchId || value.planKey !== scope.planKey ||
    value.songId !== scope.songId) {
    throw new Error("Saved attachment recovery details are invalid. Review the service plan before trying again.");
  }
  return value;
};

export const saveServicePlanSongAttachmentRecovery = (
  record: ServicePlanSongAttachmentRecovery,
) => {
  window.localStorage.setItem(storageKey(record), JSON.stringify(record));
};

export const clearServicePlanSongAttachmentRecovery = (
  scope: Pick<ServicePlanSongAttachmentRecovery, "ownerKey" | "churchId" | "planKey" | "songId">,
) => {
  window.localStorage.removeItem(storageKey(scope));
};

export const findLatestServicePlanSongAttachmentRecovery = (
  scope: Pick<ServicePlanSongAttachmentRecovery, "ownerKey" | "churchId" | "songId">,
  planKeys: string[],
) => {
  const candidatePlanKeys = new Set(planKeys);
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (!key?.startsWith(STORAGE_PREFIX)) continue;
    try {
      const keyScope: unknown = JSON.parse(decodeURIComponent(key.slice(STORAGE_PREFIX.length)));
      if (!Array.isArray(keyScope) || keyScope.length !== 4 ||
        keyScope[0] !== scope.ownerKey || keyScope[1] !== scope.churchId ||
        keyScope[3] !== scope.songId || typeof keyScope[2] !== "string") continue;
      candidatePlanKeys.add(keyScope[2]);
    } catch {
      // Unreadable keys cannot be assigned to this owner/song scope.
    }
  }

  return Array.from(candidatePlanKeys)
    .map((planKey) => readServicePlanSongAttachmentRecovery({ ...scope, planKey }))
    .filter((record): record is ServicePlanSongAttachmentRecovery => Boolean(record))
    .sort((left, right) => right.updatedAt - left.updatedAt)[0] ?? null;
};
