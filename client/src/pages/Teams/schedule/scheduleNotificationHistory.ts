import type { NotificationIntent } from "../../../api/authTypes";

const STATUS_POLL_MS = 30_000;
const RETRY_POLL_MAX_MS = 5 * 60_000;
const CALLBACK_POLL_WINDOW_MS = 10 * 60_000;

const timestampMs = (...values: unknown[]) => {
  for (const value of values) {
    const parsed = Date.parse(String(value || ""));
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
};

/** Return the next useful, bounded status poll delay; manual review never polls. */
export const scheduleNotificationPollInterval = (
  intents: NotificationIntent[],
  actionState = "",
  now = Date.now(),
) => {
  if (["pending", "claimed"].includes(actionState)) return STATUS_POLL_MS;
  if (actionState === "retryable_failure") return RETRY_POLL_MAX_MS;

  const retryAt = intents
    .filter((intent) => intent.status === "retryable_failure")
    .map((intent) => timestampMs(intent.nextAttemptAt))
    .filter((value): value is number => value !== null && value > now)
    .sort((left, right) => left - right)[0];
  if (retryAt) return Math.max(STATUS_POLL_MS, retryAt - now);

  if (intents.some((intent) => intent.status === "sending" ||
      (intent.status === "ready" && Boolean(intent.batchId)))) return STATUS_POLL_MS;

  const callback = intents
    .filter((intent) => intent.channel === "sms" && ["accepted", "sent"].includes(intent.attemptStatus || ""))
    .map((intent) => timestampMs(intent.providerAcceptedAt, intent.updatedAt, intent.sentAt))
    .filter((value): value is number => value !== null)
    .sort((left, right) => right - left)[0];
  if (callback === undefined || callback === null) return null;
  const elapsed = Math.max(0, now - callback);
  if (elapsed >= CALLBACK_POLL_WINDOW_MS) return null;
  if (elapsed < 60_000) return STATUS_POLL_MS;
  if (elapsed < 3 * 60_000) return 60_000;
  if (elapsed < 6 * 60_000) return 2 * 60_000;
  return 4 * 60_000;
};

export const isPersistedScheduleId = (scheduleId: string) =>
  Boolean(scheduleId) &&
  !scheduleId.startsWith("virtual:") &&
  !scheduleId.startsWith("local-schedule-");

export const scheduleNotificationHistoryScope = (
  churchId: string,
  scheduleId: string,
  canEdit: boolean,
  permissionScope = canEdit ? "edit" : "read",
) => churchId && canEdit && isPersistedScheduleId(scheduleId)
  ? JSON.stringify([churchId, scheduleId, permissionScope])
  : "";

/** Prefer refreshed copies while retaining older pages already loaded by the operator. */
export const mergeScheduleNotificationIntents = (
  current: NotificationIntent[],
  incoming: NotificationIntent[],
) => {
  const byId = new Map<string, NotificationIntent>();
  const updatedAt = (intent: NotificationIntent) => {
    const value = Date.parse(String(intent.updatedAt || ""));
    return Number.isFinite(value) ? value : null;
  };
  const keepNewest = (candidate: NotificationIntent, previous: NotificationIntent) => {
    const candidateUpdatedAt = updatedAt(candidate);
    const previousUpdatedAt = updatedAt(previous);
    if (candidateUpdatedAt === null || previousUpdatedAt === null) {
      return candidateUpdatedAt === null && previousUpdatedAt !== null ? previous : candidate;
    }
    return candidateUpdatedAt >= previousUpdatedAt ? candidate : previous;
  };

  current.forEach((intent) => {
    const previous = byId.get(intent.intentId);
    byId.set(intent.intentId, previous ? keepNewest(intent, previous) : intent);
  });
  incoming.forEach((intent) => {
    const previous = byId.get(intent.intentId);
    byId.set(intent.intentId, previous ? keepNewest(intent, previous) : intent);
  });
  return [...byId.values()].sort((left, right) => {
    const leftCreatedAt = Date.parse(String(left.createdAt || ""));
    const rightCreatedAt = Date.parse(String(right.createdAt || ""));
    if (!Number.isFinite(leftCreatedAt) || !Number.isFinite(rightCreatedAt)) return 0;
    return rightCreatedAt - leftCreatedAt;
  });
};
