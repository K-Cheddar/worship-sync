import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAuthorizationOutboxEvent,
  buildDeviceAuthorizationRecord,
  buildMembershipAuthorizationRecord,
  nextDeviceAuthorizationRevision,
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
    policyVersion: "auth-001.1",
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
    policyVersion: "auth-001.1",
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
