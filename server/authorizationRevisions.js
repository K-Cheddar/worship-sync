import { createHash } from "node:crypto";
import { AUTHORIZATION_POLICY_VERSION } from "../shared/authorization/evaluator.js";

export const AUTHORIZATION_RECORD_SCHEMA_VERSION = 1;

export const membershipPermissionRevision = (membership) =>
  Number.isSafeInteger(membership?.permissionsRevision) &&
  membership.permissionsRevision > 0
    ? membership.permissionsRevision
    : 1;

export const nextMembershipPermissionRevision = (membership) => {
  const current = membershipPermissionRevision(membership);
  if (current >= Number.MAX_SAFE_INTEGER) {
    throw new RangeError("Membership permission revision is exhausted.");
  }
  return current + 1;
};

export const deviceAuthorizationRevision = (device) =>
  Number.isSafeInteger(device?.deviceRevision) && device.deviceRevision > 0
    ? device.deviceRevision
    : 1;

export const nextDeviceAuthorizationRevision = (device) => {
  const current = deviceAuthorizationRevision(device);
  if (current >= Number.MAX_SAFE_INTEGER) {
    throw new RangeError("Device authorization revision is exhausted.");
  }
  return current + 1;
};

export const buildMembershipAuthorizationRecord = ({
  membership,
  membershipId = membership?.membershipId || membership?.id,
  churchId = membership?.churchId,
  userId = membership?.userId,
  permissionsRevision = membershipPermissionRevision(membership),
  updatedAt = new Date().toISOString(),
}) => {
  if (!membershipId || !churchId || !userId || !Number.isSafeInteger(permissionsRevision)) {
    throw new TypeError("Membership authorization identity and revision are required.");
  }
  return Object.freeze({
    schemaVersion: AUTHORIZATION_RECORD_SCHEMA_VERSION,
    policyVersion: AUTHORIZATION_POLICY_VERSION,
    membershipId: String(membershipId),
    churchId: String(churchId),
    userId: String(userId),
    active: membership?.status === "active",
    permissionsRevision,
    updatedAt: String(updatedAt),
  });
};

export const buildDeviceAuthorizationRecord = ({
  deviceId,
  device,
  revision = device?.deviceRevision,
  updatedAt = new Date().toISOString(),
}) => {
  if (!deviceId || !device?.churchId || !Number.isSafeInteger(revision) || revision < 1) {
    throw new TypeError("Device authorization identity and revision are required.");
  }
  return Object.freeze({
    schemaVersion: AUTHORIZATION_RECORD_SCHEMA_VERSION,
    policyVersion: AUTHORIZATION_POLICY_VERSION,
    churchId: String(device.churchId),
    deviceId: String(deviceId),
    ...(device.authUid ? { authUid: String(device.authUid) } : {}),
    active: device.status === "active" && !device.revokedAt,
    revision,
    ...(device.outputId ? { outputId: String(device.outputId) } : {}),
    updatedAt: String(updatedAt),
  });
};

const outboxDigest = (value) => createHash("sha256").update(value).digest("hex");

export const buildAuthorizationOutboxEvent = ({
  kind,
  churchId,
  subjectId,
  revision,
  record,
  createdAt = new Date().toISOString(),
}) => {
  if (!new Set(["membership", "device"]).has(kind) || !churchId || !subjectId ||
      !Number.isSafeInteger(revision) || revision < 1 || !record) {
    throw new TypeError("Authorization outbox event is incomplete.");
  }
  const path = `churches/${churchId}/authorization/${kind === "membership" ? "members" : "devices"}/${subjectId}`;
  const eventId = `authz_${outboxDigest(`${path}:${revision}`).slice(0, 48)}`;
  return Object.freeze({
    eventId,
    kind,
    churchId: String(churchId),
    subjectId: String(subjectId),
    revision,
    path,
    record,
    status: "pending",
    attempts: 0,
    nextAttemptAt: String(createdAt),
    createdAt: String(createdAt),
    updatedAt: String(createdAt),
  });
};

const authorizationRecordRevision = (record, kind) =>
  kind === "membership" ? record?.permissionsRevision : record?.revision;

const recordsMatch = (left, right, kind) => {
  const fields = kind === "membership"
    ? ["schemaVersion", "policyVersion", "membershipId", "churchId", "userId", "active", "permissionsRevision"]
    : ["schemaVersion", "policyVersion", "deviceId", "authUid", "churchId", "active", "revision", "outputId"];
  return fields.every((field) => (left?.[field] ?? null) === (right?.[field] ?? null));
};

/**
 * Decide whether an outbox delivery may replace an RTDB authorization record.
 * A delayed event can never lower the revision, and an equal-revision
 * disagreement is surfaced rather than silently selecting an authority.
 */
export const compareAuthorizationRecordRevision = ({ current, incoming, kind }) => {
  if (!new Set(["membership", "device"]).has(kind)) {
    return { action: "conflict", reason: "unknown-record-kind" };
  }
  const currentRevision = authorizationRecordRevision(current, kind);
  const incomingRevision = authorizationRecordRevision(incoming, kind);
  if (!Number.isSafeInteger(incomingRevision) || incomingRevision < 1) {
    return { action: "conflict", reason: "invalid-incoming-revision" };
  }
  if (current === null || current === undefined) return { action: "apply" };
  if (!Number.isSafeInteger(currentRevision) || currentRevision < 1) {
    return { action: "conflict", reason: "invalid-current-revision" };
  }
  if (currentRevision > incomingRevision) {
    return { action: "ignore-stale", currentRevision, incomingRevision };
  }
  if (currentRevision === incomingRevision) {
    return recordsMatch(current, incoming, kind)
      ? { action: "already-applied", currentRevision }
      : { action: "conflict", reason: "equal-revision-disagreement", currentRevision };
  }
  return { action: "apply" };
};
