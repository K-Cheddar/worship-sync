import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAuthorizationOutboxEvent,
  buildApplicationCredentialAuthorizationRecord,
  buildDeviceAuthorizationRecord,
  buildTrustedDeviceAuthorizationRecord,
  buildMembershipAuthorizationRecord,
  nextDeviceAuthorizationRevision,
  nextApplicationCredentialAuthorizationRevision,
  compareAuthorizationRecordRevision,
  membershipPermissionRevision,
  nextMembershipPermissionRevision,
} from "./authorizationRevisions.js";

test("membership revisions have a positive legacy baseline and increment monotonically", () => {
  assert.equal(membershipPermissionRevision({}), 1);
  assert.equal(membershipPermissionRevision({ permissionsRevision: 0 }), 1);
  assert.equal(membershipPermissionRevision({ permissionsRevision: 4 }), 4);
  assert.equal(nextMembershipPermissionRevision({ permissionsRevision: 4 }), 5);
  assert.throws(
    () => nextMembershipPermissionRevision({ permissionsRevision: Number.MAX_SAFE_INTEGER }),
    /exhausted/,
  );
});

test("membership records bind the stable church membership and contain no grant map", () => {
  const record = buildMembershipAuthorizationRecord({
    membership: {
      membershipId: "church-a_user-a",
      churchId: "church-a",
      userId: "user-a",
      status: "inactive",
      permissions: { privateGrantData: true },
      permissionsRevision: 8,
    },
    updatedAt: "2026-12-06T12:00:00.000Z",
  });
  assert.deepEqual(record, {
    schemaVersion: 1,
    policyVersion: "auth-001.3",
    membershipId: "church-a_user-a",
    churchId: "church-a",
    userId: "user-a",
    active: false,
    permissionsRevision: 8,
    updatedAt: "2026-12-06T12:00:00.000Z",
  });
});

test("device records include active state, revision and assigned output", () => {
  assert.deepEqual(buildDeviceAuthorizationRecord({
    deviceId: "display-a",
    device: {
      churchId: "church-a",
      status: "active",
      revokedAt: null,
      authUid: "display_display-a",
      outputId: "projector-a",
      deviceRevision: 3,
    },
    updatedAt: "2026-12-06T12:00:00.000Z",
  }), {
    schemaVersion: 1,
    policyVersion: "auth-001.3",
    churchId: "church-a",
    deviceId: "display-a",
    authUid: "display_display-a",
    active: true,
    revision: 3,
    outputId: "projector-a",
    updatedAt: "2026-12-06T12:00:00.000Z",
  });
});

test("device authorization revisions increment from the legacy baseline", () => {
  assert.equal(nextDeviceAuthorizationRevision({}), 2);
  assert.equal(nextDeviceAuthorizationRevision({ deviceRevision: 9 }), 10);
  assert.throws(() => nextDeviceAuthorizationRevision({ deviceRevision: Number.MAX_SAFE_INTEGER }), RangeError);
});

test("application credential authorization records isolate sessions and enforce expiry", () => {
  const credential = {
    churchId: "church-a",
    userId: "user-a",
    deviceId: "trusted-device-a",
    authorizationRevision: 4,
    createdAt: "2026-12-01T00:00:00.000Z",
    lastActivityAt: "2026-12-06T11:00:00.000Z",
  };
  const first = buildApplicationCredentialAuthorizationRecord({
    authorizationId: "opaque-session-1",
    credential,
    expiresAt: Date.parse("2026-12-13T11:00:00.000Z"),
    updatedAt: "2026-12-06T12:00:00.000Z",
  });
  const second = buildApplicationCredentialAuthorizationRecord({
    authorizationId: "opaque-session-2",
    credential: { ...credential, authorizationRevision: 1 },
    expiresAt: Date.parse("2026-12-13T11:00:00.000Z"),
    updatedAt: "2026-12-06T12:00:00.000Z",
  });
  assert.notEqual(first.applicationCredentialId, second.applicationCredentialId);
  assert.equal(first.active, true);
  assert.equal(first.expiresAt, Date.parse("2026-12-13T11:00:00.000Z"));
  assert.equal("credentialHash" in first, false);
  assert.equal(nextApplicationCredentialAuthorizationRevision(credential), 5);
  assert.throws(() => nextApplicationCredentialAuthorizationRevision({ authorizationRevision: Number.MAX_SAFE_INTEGER }), /exhausted/);
  assert.equal(buildApplicationCredentialAuthorizationRecord({
    authorizationId: "pending-session",
    credential: { ...credential, pendingHandover: true },
    expiresAt: Date.parse("2026-12-13T11:00:00.000Z"),
  }).active, false);
});

test("outbox events are stable per subject revision and separate by church", () => {
  const record = buildMembershipAuthorizationRecord({
    membership: {
      membershipId: "church-a_user-a",
      churchId: "church-a",
      userId: "user-a",
      status: "active",
      permissionsRevision: 2,
    },
  });
  const event = buildAuthorizationOutboxEvent({
    kind: "membership",
    churchId: "church-a",
    subjectId: "church-a_user-a",
    revision: 2,
    record,
    createdAt: "2026-12-06T12:00:00.000Z",
  });
  const duplicate = buildAuthorizationOutboxEvent({
    kind: "membership",
    churchId: "church-a",
    subjectId: "church-a_user-a",
    revision: 2,
    record,
    createdAt: "2026-12-06T12:01:00.000Z",
  });
  const otherChurch = buildAuthorizationOutboxEvent({
    kind: "membership",
    churchId: "church-b",
    subjectId: "church-b_user-a",
    revision: 2,
    record: { ...record, churchId: "church-b", membershipId: "church-b_user-a" },
    createdAt: "2026-12-06T12:00:00.000Z",
  });
  assert.equal(event.path, "churches/church-a/authorization/members/church-a_user-a");
  assert.equal(event.eventId, duplicate.eventId);
  assert.notEqual(event.eventId, otherChurch.eventId);
});

test("out-of-order authorization events cannot replace newer revisions", () => {
  const current = {
    schemaVersion: 1,
    membershipId: "church-a_user-a",
    churchId: "church-a",
    userId: "user-a",
    active: false,
    permissionsRevision: 5,
  };
  assert.deepEqual(compareAuthorizationRecordRevision({
    current,
    incoming: { ...current, active: true, permissionsRevision: 4 },
    kind: "membership",
  }), { action: "ignore-stale", currentRevision: 5, incomingRevision: 4 });
  assert.deepEqual(compareAuthorizationRecordRevision({
    current,
    incoming: { ...current },
    kind: "membership",
  }), { action: "already-applied", currentRevision: 5 });
  assert.deepEqual(compareAuthorizationRecordRevision({
    current,
    incoming: { ...current, active: true },
    kind: "membership",
  }), { action: "conflict", reason: "equal-revision-disagreement", currentRevision: 5 });
  assert.deepEqual(compareAuthorizationRecordRevision({
    current,
    incoming: { ...current, active: true, permissionsRevision: 6 },
    kind: "membership",
  }), { action: "apply" });
});

test("application credential outbox records are scoped by opaque identity and reject stale events", () => {
  const record = buildApplicationCredentialAuthorizationRecord({
    authorizationId: "opaque-session-1",
    credential: {
      churchId: "church-a",
      userId: "user-a",
      authorizationRevision: 2,
      revokedAt: "2026-12-06T12:00:00.000Z",
    },
    expiresAt: Date.parse("2026-12-13T11:00:00.000Z"),
  });
  const event = buildAuthorizationOutboxEvent({
    kind: "applicationCredential",
    churchId: "church-a",
    subjectId: "opaque-session-1",
    revision: 2,
    record,
  });
  assert.equal(event.path, "churches/church-a/authorization/applicationCredentials/opaque-session-1");
  assert.deepEqual(compareAuthorizationRecordRevision({
    current: record,
    incoming: { ...record, active: true, authorizationRevision: 1 },
    kind: "applicationCredential",
  }), { action: "ignore-stale", currentRevision: 2, incomingRevision: 1 });
});

test("credential lifetime extension is monotonic without changing authorization revision", () => {
  const base = buildApplicationCredentialAuthorizationRecord({
    authorizationId: "session-a",
    credential: {
      churchId: "church-a", userId: "user-a", authorizationRevision: 4,
      lifetimeRevision: 1, createdAt: "2026-12-01T00:00:00.000Z",
    },
    expiresAt: Date.parse("2026-12-08T00:00:00.000Z"),
  });
  const extended = {
    ...base,
    lifetimeRevision: 2,
    expiresAt: Date.parse("2026-12-15T00:00:00.000Z"),
  };
  assert.deepEqual(compareAuthorizationRecordRevision({
    current: base, incoming: extended, kind: "applicationCredential",
  }), { action: "apply" });
  assert.equal(compareAuthorizationRecordRevision({
    current: extended, incoming: base, kind: "applicationCredential",
  }).action, "ignore-stale");
  assert.equal(compareAuthorizationRecordRevision({
    current: extended,
    incoming: { ...extended, expiresAt: Date.parse("2026-12-16T00:00:00.000Z") },
    kind: "applicationCredential",
  }).action, "conflict");
  const firstEvent = buildAuthorizationOutboxEvent({
    kind: "applicationCredential", churchId: "church-a", subjectId: "session-a",
    revision: 4, record: base,
  });
  const secondEvent = buildAuthorizationOutboxEvent({
    kind: "applicationCredential", churchId: "church-a", subjectId: "session-a",
    revision: 4, record: extended,
  });
  assert.notEqual(firstEvent.eventId, secondEvent.eventId);
});

test("trusted device records have a global revisioned authorization boundary", () => {
  const record = buildTrustedDeviceAuthorizationRecord({
    deviceId: "trusted-a",
    device: { userId: "user-a", authorizationRevision: 3, revokedAt: "2026-12-06T00:00:00.000Z" },
  });
  assert.deepEqual(record, {
    schemaVersion: 1,
    policyVersion: "auth-001.3",
    trustedDeviceId: "trusted-a",
    userId: "user-a",
    active: false,
    revision: 3,
    updatedAt: record.updatedAt,
  });
  const event = buildAuthorizationOutboxEvent({
    kind: "trustedDevice", churchId: "church-a", subjectId: "trusted-a", revision: 3, record,
  });
  assert.equal(event.path, "authorization/trustedDevices/trusted-a");
});
