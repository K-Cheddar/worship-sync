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

export const applicationCredentialAuthorizationRevision = (credential) =>
  Number.isSafeInteger(credential?.authorizationRevision) && credential.authorizationRevision > 0
    ? credential.authorizationRevision
    : 1;

export const applicationCredentialLifetimeRevision = (credential) =>
  Number.isSafeInteger(credential?.lifetimeRevision) && credential.lifetimeRevision > 0
    ? credential.lifetimeRevision
    : 1;

export const nextApplicationCredentialLifetimeRevision = (credential) => {
  const current = applicationCredentialLifetimeRevision(credential);
  if (current >= Number.MAX_SAFE_INTEGER) {
    throw new RangeError("Application credential lifetime revision is exhausted.");
  }
  return current + 1;
};

export const nextApplicationCredentialAuthorizationRevision = (credential) => {
  const current = applicationCredentialAuthorizationRevision(credential);
  if (current >= Number.MAX_SAFE_INTEGER) {
    throw new RangeError("Application credential authorization revision is exhausted.");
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

export const buildApplicationCredentialAuthorizationRecord = ({
  authorizationId,
  credential,
  revision = applicationCredentialAuthorizationRevision(credential),
  expiresAt,
  updatedAt = new Date().toISOString(),
}) => {
  const churchId = String(credential?.churchId || "");
  const userId = String(credential?.userId || "");
  const expiration = Number(expiresAt);
  if (!authorizationId || !churchId || !userId || !Number.isSafeInteger(revision) || revision < 1 ||
      !Number.isSafeInteger(expiration) || expiration < 1) {
    throw new TypeError("Application credential identity, revision and expiry are required.");
  }
  return Object.freeze({
    schemaVersion: AUTHORIZATION_RECORD_SCHEMA_VERSION,
    policyVersion: AUTHORIZATION_POLICY_VERSION,
    applicationCredentialId: String(authorizationId),
    churchId,
    userId,
    active: credential.status === undefined
      ? !credential.revokedAt && credential.pendingHandover !== true
      : credential.status === "active" && !credential.revokedAt && credential.pendingHandover !== true,
    authorizationRevision: revision,
    lifetimeRevision: applicationCredentialLifetimeRevision(credential),
    expiresAt: expiration,
    ...(credential.deviceId ? { deviceId: String(credential.deviceId) } : {}),
    updatedAt: String(updatedAt),
  });
};

export const buildTrustedDeviceAuthorizationRecord = ({
  deviceId,
  device,
  revision = Number.isSafeInteger(device?.authorizationRevision) && device.authorizationRevision > 0
    ? device.authorizationRevision : 1,
  updatedAt = new Date().toISOString(),
}) => {
  if (!deviceId || !device?.userId || !Number.isSafeInteger(revision) || revision < 1) {
    throw new TypeError("Trusted device identity and revision are required.");
  }
  return Object.freeze({
    schemaVersion: AUTHORIZATION_RECORD_SCHEMA_VERSION,
    policyVersion: AUTHORIZATION_POLICY_VERSION,
    trustedDeviceId: String(deviceId),
    userId: String(device.userId),
    active: !device.revokedAt,
    revision,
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
  if (!new Set(["membership", "device", "applicationCredential", "trustedDevice"]).has(kind) || !churchId || !subjectId ||
      !Number.isSafeInteger(revision) || revision < 1 || !record) {
    throw new TypeError("Authorization outbox event is incomplete.");
  }
  const path = kind === "trustedDevice"
    ? `authorization/trustedDevices/${subjectId}`
    : `churches/${churchId}/authorization/${
        kind === "membership" ? "members" :
          kind === "applicationCredential" ? "applicationCredentials" : "devices"
      }/${subjectId}`;
  const identity = kind === "applicationCredential" &&
    applicationCredentialLifetimeRevision(record) > 1
    ? `${path}:${revision}:lifetime:${applicationCredentialLifetimeRevision(record)}`
    : `${path}:${revision}`;
  const eventId = `authz_${outboxDigest(identity).slice(0, 48)}`;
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
  kind === "membership" ? record?.permissionsRevision :
    kind === "applicationCredential" ? record?.authorizationRevision : record?.revision;

const recordsMatch = (left, right, kind) => {
  const fields = kind === "membership"
    ? ["schemaVersion", "policyVersion", "membershipId", "churchId", "userId", "active", "permissionsRevision"]
    : kind === "applicationCredential"
      ? ["schemaVersion", "policyVersion", "applicationCredentialId", "churchId", "userId", "active", "authorizationRevision", "expiresAt", "deviceId"]
      : kind === "trustedDevice"
        ? ["schemaVersion", "policyVersion", "trustedDeviceId", "userId", "active", "revision"]
      : ["schemaVersion", "policyVersion", "deviceId", "authUid", "churchId", "active", "revision", "outputId"];
  return fields.every((field) => (left?.[field] ?? null) === (right?.[field] ?? null)) &&
    (kind !== "applicationCredential" ||
      applicationCredentialLifetimeRevision(left) === applicationCredentialLifetimeRevision(right));
};

/**
 * Decide whether an outbox delivery may replace an RTDB authorization record.
 * A delayed event can never lower the revision, and an equal-revision
 * disagreement is surfaced rather than silently selecting an authority.
 */
export const compareAuthorizationRecordRevision = ({ current, incoming, kind }) => {
  if (!new Set(["membership", "device", "applicationCredential", "trustedDevice"]).has(kind)) {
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
  if (kind === "applicationCredential" && currentRevision === incomingRevision) {
    const sameAuthority = ["schemaVersion", "policyVersion", "applicationCredentialId", "churchId", "userId", "active", "authorizationRevision", "deviceId"]
      .every((field) => (current?.[field] ?? null) === (incoming?.[field] ?? null));
    if (!sameAuthority) {
      return { action: "conflict", reason: "equal-authorization-revision-disagreement", currentRevision };
    }
    const currentLifetimeRevision = applicationCredentialLifetimeRevision(current);
    const incomingLifetimeRevision = applicationCredentialLifetimeRevision(incoming);
    if (currentLifetimeRevision > incomingLifetimeRevision) {
      return {
        action: "ignore-stale",
        currentRevision,
        incomingRevision,
        currentLifetimeRevision,
        incomingLifetimeRevision,
      };
    }
    if (currentLifetimeRevision < incomingLifetimeRevision) {
      return { action: "apply" };
    }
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
