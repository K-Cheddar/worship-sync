import { readAssignmentCellHolderId, readAssignmentResponse } from "./scheduleResponses.js";

/** Stable for one declined assignment generation, including legacy assignments. */
export const replacementVacancyGeneration = ({ schedule, occurrenceId, cellKey, hashValue }) => {
  const holderId = readAssignmentCellHolderId(schedule?.assignments?.[occurrenceId]?.[cellKey]);
  const response = readAssignmentResponse(schedule?.responses?.[occurrenceId]?.[cellKey], holderId);
  if (!holderId || response.response !== "declined") return null;
  const assignmentCreatedAt = String(schedule?.primaryAssignmentCreatedAt?.[occurrenceId]?.[cellKey] || "");
  return hashValue(JSON.stringify([holderId, assignmentCreatedAt || "legacy-assignment", response.respondedAt || "legacy-decline"]));
};

/** The stable, one-per-cell claim remains authoritative across invitation history pages. */
export const replacementVacancyClaimId = ({ churchId, scheduleId, occurrenceId, cellKey, hashValue }) =>
  hashValue(`${churchId}|replacement-vacancy|${scheduleId}|${occurrenceId}|${cellKey}`);

/** Each released invitation attempt retains a separate historical identity. */
export const replacementInvitationIntentId = ({ churchId, scheduleId, occurrenceId, cellKey,
  vacancyGeneration, memberId, attempt, hashValue }) => hashValue(
  `${churchId}|notification-intent|replacement_request|${scheduleId}|${occurrenceId}|${cellKey}|${vacancyGeneration}|${memberId}|${attempt}`,
);

export const replacementInvitationExpiry = ({ authorizedAtMs, serviceStartsAt }) => {
  const startsAtMs = Date.parse(serviceStartsAt || "");
  if (!Number.isFinite(authorizedAtMs) || !Number.isFinite(startsAtMs) || startsAtMs <= authorizedAtMs) return null;
  return Math.min(authorizedAtMs + 48 * 60 * 60 * 1000, startsAtMs);
};

