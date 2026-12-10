import { createHash } from "node:crypto";

export const SCHEDULE_COMMUNICATED_CONTENT_VERSION = 2;

const clean = (value) => String(value ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
const compareText = (left, right) => String(left || "").localeCompare(String(right || ""));
const sortedUnique = (values) => [...new Set((Array.isArray(values) ? values : [])
  .map(clean).filter(Boolean))].sort(compareText);
const stableValue = (value) => {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  }
  return value;
};
const digest = (value) => createHash("sha256").update(JSON.stringify(stableValue(value))).digest("hex");

const normalizeAssignment = (row, recipientId, purpose) => {
  const occurrence = row?.occurrence || row || {};
  const position = row?.position || row || {};
  return {
    recipientId: clean(row?.recipientId || recipientId),
    assignmentStatus: row?.assignmentStatus === "removed" ? "removed" : "assigned",
    assignmentGeneration: clean(row?.assignmentGeneration),
    assignmentCreatedAt: clean(row?.assignmentCreatedAt),
    occurrenceId: clean(row?.occurrenceId || occurrence.occurrenceId),
    logicalOccurrenceId: clean(row?.logicalOccurrenceId || occurrence.logicalOccurrenceId || row?.occurrenceId),
    serviceId: clean(row?.serviceId || occurrence.serviceId),
    serviceIds: sortedUnique(row?.serviceIds?.length ? row.serviceIds : occurrence.serviceIds?.length
      ? occurrence.serviceIds : [row?.serviceId || occurrence.serviceId]),
    groupId: clean(row?.groupId || occurrence.groupId),
    serviceName: clean(row?.serviceName || occurrence.name),
    serviceDate: clean(row?.serviceDate || occurrence.serviceDate),
    startsAt: clean(row?.startsAt || occurrence.startsAt),
    cancellationState: clean(row?.cancellationState || occurrence.cancellationState ||
      (occurrence.cancelledAt || occurrence.canceledAt || occurrence.cancelled === true || occurrence.canceled === true
        ? "cancelled" : "active")),
    cancellationId: clean(row?.cancellationId || occurrence.cancellationId || occurrence.cancellationEventId),
    cellKey: String(row?.cellKey || ""),
    positionId: clean(row?.positionId || position.positionId || position.id),
    positionName: clean(row?.positionName || position.name || position.label),
    purpose: clean(row?.purpose) || clean(purpose),
  };
};

/**
 * Compact evidence captured at the existing provider dispatch boundary. It
 * contains the assignment facts a message represented, never its body,
 * destination, response credential, or provider payload.
 */
export const createScheduleCommunicationContentSnapshot = ({ recipientId, channel, purpose,
  templateVersion, messageFingerprint, assignments = [] } = {}) => {
  const normalizedAssignments = [...(Array.isArray(assignments) ? assignments : [])]
    .map((row) => normalizeAssignment(row, recipientId, purpose))
    .filter((row) => row.recipientId && row.occurrenceId && row.cellKey && row.positionId)
    .sort((left, right) => compareText(left.logicalOccurrenceId, right.logicalOccurrenceId) ||
      compareText(left.occurrenceId, right.occurrenceId) || compareText(left.cellKey, right.cellKey) ||
      compareText(left.assignmentGeneration, right.assignmentGeneration));
  if (!recipientId || !["email", "sms"].includes(channel) || !purpose || !normalizedAssignments.length) return null;
  const content = {
    version: SCHEDULE_COMMUNICATED_CONTENT_VERSION,
    recipientId: clean(recipientId),
    channel,
    purpose: clean(purpose),
    templateVersion: clean(templateVersion),
    messageFingerprint: clean(messageFingerprint),
    assignments: normalizedAssignments,
  };
  return { ...content, contentFingerprint: digest(content) };
};

export const scheduleCommunicationContentForCoverage = (snapshot, coverage) => {
  if (!snapshot || !coverage) return null;
  const occurrenceId = clean(coverage.coverageOccurrenceId || coverage.occurrenceId);
  const cellKey = String(coverage.cellKey || "");
  const generation = clean(coverage.assignmentGeneration);
  const match = (snapshot.assignments || []).find((row) => row.recipientId === snapshot.recipientId &&
    row.occurrenceId === occurrenceId && row.cellKey === cellKey &&
    row.assignmentGeneration === generation);
  if (!match) return null;
  const content = {
    version: snapshot.version,
    recipientId: snapshot.recipientId,
    channel: snapshot.channel,
    purpose: match.purpose || snapshot.purpose,
    templateVersion: snapshot.templateVersion,
    messageFingerprint: snapshot.messageFingerprint,
    assignments: [match],
  };
  return {
    ...content,
    contentFingerprint: digest(content),
    assignment: match,
    ...(snapshot.dispatchedAt ? { dispatchedAt: snapshot.dispatchedAt } : {}),
    ...(snapshot.dispatchAuthorizedAt ? { dispatchAuthorizedAt: snapshot.dispatchAuthorizedAt } : {}),
    ...(snapshot.acceptedAt ? { acceptedAt: snapshot.acceptedAt } : {}),
    ...(snapshot.deliveryConfirmed === true ? { deliveryConfirmed: true } : {}),
  };
};

/** Canonical state fingerprint used by revision-bound leader reviews. */
export const scheduleCommunicatedStateFingerprint = (rows = []) => digest(
  [...(Array.isArray(rows) ? rows : [])].map((row) => stableValue(row))
    .sort((left, right) => compareText(JSON.stringify(left), JSON.stringify(right))),
);

export const scheduleChangeReviewFingerprint = (value = {}) => digest(value);
