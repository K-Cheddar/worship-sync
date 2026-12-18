process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
process.env.FIREBASE_PROJECT_ID = "";
process.env.FIREBASE_CLIENT_EMAIL = "";
process.env.FIREBASE_PRIVATE_KEY = "";
process.env.RESEND_API_KEY = "";
process.env.NODE_ENV = "test";
process.env.AUTHZ_SHADOW_MODE = "false";
process.env.AUTHZ_GRANULAR_ENFORCEMENT = "true";
process.env.AUTHZ_PRODUCTION_ENFORCEMENT_APPROVED = "false";

import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { createTeamLeadershipManager } from "./teamLeadership.js";

const {
  authHandlers,
  COLLECTIONS,
  seedActiveHumanBearerForServerTests,
  setDoc,
  setServerFirestoreForTests,
  setAuthReadObserverForServerTests,
} = await import("../authService.js");

const emulatorEnabled = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
if (process.env.FIRESTORE_EMULATOR_REQUIRED === "true" && !emulatorEnabled) {
  throw new Error("FIRESTORE_EMULATOR_REQUIRED=true but FIRESTORE_EMULATOR_HOST is missing.");
}

const projectId = "demo-worshipsync";
const createSession = () => ({
  destroyed: false,
  destroy(callback) { this.destroyed = true; callback?.(); },
});
const createReq = ({ params = {}, headers = {}, session = createSession(), body = {}, query = {} } = {}) => ({
  params,
  headers,
  session,
  body,
  query,
});
const createRes = () => ({
  statusCode: 200,
  payload: null,
  locals: {},
  setHeader() { return this; },
  status(code) { this.statusCode = code; return this; },
  json(payload) { this.payload = payload; return this; },
});

const withFirestore = async (task) => {
  const app = initializeApp({ projectId }, `auth003-scoped-${randomUUID()}`);
  const db = getFirestore(app);
  setServerFirestoreForTests(db);
  try {
    await task(db);
  } finally {
    setServerFirestoreForTests(null);
    await db.terminate();
    await deleteApp(app);
  }
};

const grant = (id, capability, scope, restrictions) => ({
  id,
  capability,
  scope,
  status: "active",
  ...(restrictions ? { restrictions } : {}),
});
const scheduleCapabilities = (scope, restrictions) => [
  grant(`create-${scope.type}-${scope.id}`, "teams.schedule.assignments.create", scope, restrictions),
  grant(`edit-${scope.type}-${scope.id}`, "teams.schedule.assignments.edit", scope, restrictions),
  grant(`remove-${scope.type}-${scope.id}`, "teams.schedule.assignments.remove", scope, restrictions),
  grant(`shadow-${scope.type}-${scope.id}`, "teams.shadows.manage", scope),
];

const createContext = async ({ db, churchId, suffix, role = "member", grants = [] }) => {
  const userId = `auth003-user-${suffix}`;
  const deviceId = `auth003-device-${suffix}`;
  const session = createSession();
  const seeded = await seedActiveHumanBearerForServerTests({
    req: createReq({ session }),
    userId,
    email: `auth003-${suffix}@example.test`,
    churchId,
    deviceId,
    role,
    appAccess: "none",
    permissions: { teams: "none", teamScopes: {} },
  });
  await db.collection(COLLECTIONS.memberships).doc(seeded.membershipId).set({
    membershipId: seeded.membershipId,
    churchId,
    userId,
    role,
    permissions: { teams: "none", teamScopes: {} },
    permissionsRevision: 1,
    authorizationGrants: grants,
    ...(grants.length ? { authorizationState: {
      version: 1,
      source: "grant-authoritative",
      grantSchemaVersion: 1,
      migrationVersion: 1,
      updatedAt: new Date().toISOString(),
      updatedBy: userId,
    } } : {}),
    status: "active",
  });
  const me = createRes();
  await authHandlers.getAuthMe(createReq({
    session,
    headers: { authorization: `Bearer ${seeded.humanApiToken}` },
  }), me);
  assert.equal(me.statusCode, 200, JSON.stringify(me.payload));
  const credentialId = `hac_${createHash("sha256").update(seeded.humanApiToken).digest("hex")}`;
  const now = new Date().toISOString();
  await Promise.all([
    db.collection(COLLECTIONS.trustedHumanDevices).doc(deviceId).set({
      deviceId, userId, authorizationRevision: 1, revokedAt: null,
    }),
    db.collection(COLLECTIONS.humanApiCredentials).doc(credentialId).set({
      credentialHash: createHash("sha256").update(seeded.humanApiToken).digest("hex"),
      userId, churchId, deviceId,
      applicationCredentialId: me.payload.authorizationScope.applicationCredentialId,
      authorizationRevision: me.payload.authorizationScope.applicationCredentialRevision,
      createdAt: now, lastActivityAt: now, revokedAt: null, pendingHandover: false,
    }),
  ]);
  return {
    churchId,
    userId,
    membershipId: seeded.membershipId,
    deviceId,
    credentialId,
    session,
    headers: {
      authorization: `Bearer ${seeded.humanApiToken}`,
      "x-csrf-token": String(me.payload?.csrfToken || ""),
    },
  };
};

test("Firestore emulator consumes persisted category leadership grants for schedule mutations", { skip: !emulatorEnabled }, async () => {
  await withFirestore(async (db) => {
    const suffix = randomUUID();
    const fixture = await createCoreFixture(db, suffix);
    const admin = await createContext({ db, churchId: fixture.churchA, suffix: `preset-admin-${suffix}`, role: "admin" });
    const leader = await createContext({ db, churchId: fixture.churchA, suffix: `preset-leader-${suffix}` });
    await db.collection(COLLECTIONS.memberships).doc(leader.membershipId).update({
      authorizationState: {
        version: 1, source: "grant-authoritative", grantSchemaVersion: 1, migrationVersion: 1,
        updatedAt: new Date().toISOString(), updatedBy: admin.userId,
      },
    });
    const leadership = createTeamLeadershipManager({ firestore: db, environment: { NODE_ENV: "test" } });
    const assigned = await leadership.mutate({
      churchId: fixture.churchA,
      actorMembershipId: admin.membershipId,
      actorUid: admin.userId,
      membershipId: leader.membershipId,
      action: "assign",
      assignmentId: `camera-preset-${suffix}`,
      presetId: "category-leader",
      scope: { type: "category", id: fixture.cameraCategoryA },
      expectedPermissionRevision: 1,
      operationId: `assign-camera-preset-${suffix}`,
    });
    assert.equal(assigned.status, "committed");
    const refreshed = createRes();
    await authHandlers.getAuthMe(createReq({
      session: leader.session,
      headers: leader.headers,
    }), refreshed);
    assert.equal(refreshed.statusCode, 200, JSON.stringify(refreshed.payload));

    const allowed = await callScoped(leader, fixture.scheduleA, envelope("stored-category-lead-camera", [operation(
      "assign", fixture.occurrencesA.get("camera-scope"), fixture.cameraA, null, fixture.members.camera,
    )]));
    assert.equal(allowed.statusCode, 200, JSON.stringify(allowed.payload));
    const denied = await callScoped(leader, fixture.scheduleA, envelope("stored-category-lead-audio", [operation(
      "assign", fixture.occurrencesA.get("audio"), fixture.audioA, null, fixture.members.audio,
    )]));
    assert.equal(denied.statusCode, 403, JSON.stringify(denied.payload));

    await db.collection(COLLECTIONS.trustedHumanDevices).doc(leader.deviceId).update({ revokedAt: new Date().toISOString() });
    const revokedDevice = await callScoped(leader, fixture.scheduleA, envelope("revoked-device-schedule-write", [operation(
      "assign", fixture.occurrencesA.get("offline"), fixture.cameraA, null, fixture.members.camera2,
    )]));
    assert.equal(revokedDevice.statusCode, 401, JSON.stringify(revokedDevice.payload));
    assert.equal(await assignmentAt(db, fixture.scheduleA, fixture.occurrencesA.get("offline"), fixture.cameraA), "");

    const credentialLeader = await createContext({ db, churchId: fixture.churchA, suffix: `revoked-credential-${suffix}` });
    await db.collection(COLLECTIONS.memberships).doc(credentialLeader.membershipId).update({
      authorizationState: {
        version: 1, source: "grant-authoritative", grantSchemaVersion: 1, migrationVersion: 1,
        updatedAt: new Date().toISOString(), updatedBy: admin.userId,
      },
    });
    await leadership.mutate({
      churchId: fixture.churchA,
      actorMembershipId: admin.membershipId,
      actorUid: admin.userId,
      membershipId: credentialLeader.membershipId,
      action: "assign",
      assignmentId: `credential-camera-preset-${suffix}`,
      presetId: "category-leader",
      scope: { type: "category", id: fixture.cameraCategoryA },
      expectedPermissionRevision: 1,
      operationId: `assign-credential-camera-preset-${suffix}`,
    });
    const credentialSession = createRes();
    await authHandlers.getAuthMe(createReq({ session: credentialLeader.session, headers: credentialLeader.headers }), credentialSession);
    assert.equal(credentialSession.statusCode, 200, JSON.stringify(credentialSession.payload));
    await db.collection(COLLECTIONS.humanApiCredentials).doc(credentialLeader.credentialId).update({ revokedAt: new Date().toISOString() });
    const revokedCredential = await callScoped(credentialLeader, fixture.scheduleA, envelope("revoked-credential-schedule-write", [operation(
      "assign", fixture.occurrencesA.get("offline"), fixture.cameraA, null, fixture.members.camera2,
    )]));
    assert.equal(revokedCredential.statusCode, 401, JSON.stringify(revokedCredential.payload));
    assert.equal(await assignmentAt(db, fixture.scheduleA, fixture.occurrencesA.get("offline"), fixture.cameraA), "");
  });
});

test("Firestore emulator projects persisted leadership assignments into grant-aware schedule reads", { skip: !emulatorEnabled }, async () => {
  await withFirestore(async (db) => {
    const suffix = randomUUID();
    const fixture = await createCoreFixture(db, suffix);
    const admin = await createContext({ db, churchId: fixture.churchA, suffix: `read-admin-${suffix}`, role: "admin" });
    const teamLeader = await createContext({ db, churchId: fixture.churchA, suffix: `read-team-${suffix}` });
    const categoryLeader = await createContext({ db, churchId: fixture.churchA, suffix: `read-category-${suffix}` });
    const positionLeader = await createContext({ db, churchId: fixture.churchA, suffix: `read-position-${suffix}` });
    const multiScopeLeader = await createContext({ db, churchId: fixture.churchA, suffix: `read-multi-${suffix}` });
    const leadership = createTeamLeadershipManager({ firestore: db, environment: { NODE_ENV: "test" } });

    const assignPersisted = async ({ context, assignmentId, presetId, scope }) => {
      const membershipRef = db.collection(COLLECTIONS.memberships).doc(context.membershipId);
      let snapshot = await membershipRef.get();
      if (!snapshot.get("authorizationState")) {
        await membershipRef.update({
          authorizationState: {
            version: 1,
            source: "grant-authoritative",
            grantSchemaVersion: 1,
            migrationVersion: 1,
            updatedAt: new Date().toISOString(),
            updatedBy: admin.userId,
          },
        });
        snapshot = await membershipRef.get();
      }
      return leadership.mutate({
        churchId: fixture.churchA,
        actorMembershipId: admin.membershipId,
        actorUid: admin.userId,
        membershipId: context.membershipId,
        action: "assign",
        assignmentId,
        presetId,
        scope,
        expectedPermissionRevision: snapshot.get("permissionsRevision") || 1,
        operationId: `assign-${assignmentId}`,
      });
    };
    const refreshContext = async (context) => {
      const response = createRes();
      await authHandlers.getAuthMe(createReq({ session: context.session, headers: context.headers }), response);
      assert.equal(response.statusCode, 200, JSON.stringify(response.payload));
    };
    const bootstrapFor = async (context, churchId = fixture.churchA, observer) => {
      const response = createRes();
      if (observer) setAuthReadObserverForServerTests(observer);
      try {
        await authHandlers.getTeamsBootstrap(createReq({
          params: { churchId },
          headers: context.headers,
          session: context.session,
          query: { schedules: "summary" },
        }), response);
      } finally {
        if (observer) setAuthReadObserverForServerTests(null);
      }
      return response;
    };
    const detailFor = async (context, scheduleId, churchId = fixture.churchA) => {
      const response = createRes();
      await authHandlers.getTeamScheduleDetail(createReq({
        params: { churchId, scheduleId },
        headers: context.headers,
        session: context.session,
      }), response);
      return response;
    };

    const publishedOccurrenceId = fixture.occurrencesA.get("camera-scope");
    const draftCameraOccurrenceId = fixture.occurrencesA.get("camera");
    const draftSharedOccurrenceId = fixture.occurrencesA.get("audio");
    const scheduleRef = db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleA);
    const currentScheduleSnapshot = await scheduleRef.get();
    const currentSchedule = currentScheduleSnapshot.data();
    const cell = (positionId) => `${positionId}::0`;
    const publishedAssignments = {
      [publishedOccurrenceId]: { [cell(fixture.cameraA)]: { primaryMemberId: fixture.members.camera } },
      [draftSharedOccurrenceId]: {
        [cell(fixture.cameraA)]: { primaryMemberId: fixture.members.camera2 },
        [cell(fixture.audioA)]: {
          primaryMemberId: fixture.members.audio,
          shadows: [{ memberId: fixture.members.restrictedEvening, kind: "reverse_shadow" }],
        },
      },
    };
    await Promise.all([
      db.collection(COLLECTIONS.teamRosterMembers).doc(fixture.members.camera).update({
        firstName: "Camera",
        lastName: "Volunteer",
        email: "read-private-contact@example.test",
        phoneNumber: "+15555550123",
        userId: "read-private-user-id",
        birthDate: { month: 3, day: 5, year: 2000 },
        isMinor: true,
        notes: "read-private-profile-note",
        blockoutDates: [{ startDate: "2026-12-20", endDate: "2026-12-20", notes: "read-private-blockout-reason" }],
        serviceAvailability: {
          [publishedOccurrenceId]: "unavailable",
          [draftSharedOccurrenceId]: "available",
          "unrelated-occurrence": "unavailable",
        },
      }),
      db.collection(COLLECTIONS.teamRosterMembers).doc(fixture.members.audio).update({
        firstName: "Audio",
        lastName: "Volunteer",
      }),
      scheduleRef.update({
        published: true,
        assignments: publishedAssignments,
        responses: { [publishedOccurrenceId]: { [cell(fixture.cameraA)]: "private-response" } },
        microphoneAssignments: { private: "private-microphone" },
        adminOnlyExtension: "private-schedule-extension",
      }),
    ]);
    const draftScheduleId = `auth003-draft-${suffix}`;
    await db.collection(COLLECTIONS.teamSchedules).doc(draftScheduleId).set({
      ...currentSchedule,
      scheduleId: draftScheduleId,
      name: "Read test draft",
      published: false,
      assignments: {
        [draftCameraOccurrenceId]: {
          [cell(fixture.cameraA)]: {
            primaryMemberId: fixture.members.camera,
            shadows: [{ memberId: fixture.members.camera2, kind: "shadow" }],
          },
        },
        [draftSharedOccurrenceId]: {
          [cell(fixture.cameraA)]: { primaryMemberId: fixture.members.camera2 },
          [cell(fixture.audioA)]: { primaryMemberId: fixture.members.audio },
        },
      },
      responses: { [draftSharedOccurrenceId]: { [cell(fixture.cameraA)]: "private-draft-response" } },
      microphoneAssignments: { private: "private-draft-microphone" },
      adminOnlyExtension: "private-draft-extension",
    });

    const teamAssignmentId = `read-team-assignment-${suffix}`;
    const categoryAssignmentId = `read-category-assignment-${suffix}`;
    const positionAssignmentId = `read-position-assignment-${suffix}`;
    const multiCategoryAssignmentId = `read-multi-category-assignment-${suffix}`;
    const multiPositionAssignmentId = `read-multi-position-assignment-${suffix}`;
    assert.equal((await assignPersisted({ context: teamLeader, assignmentId: teamAssignmentId,
      presetId: "team-leader", scope: { type: "team", id: fixture.teamA } })).status, "committed");
    assert.equal((await assignPersisted({ context: categoryLeader, assignmentId: categoryAssignmentId,
      presetId: "category-leader", scope: { type: "category", id: fixture.cameraCategoryA } })).status, "committed");
    assert.equal((await assignPersisted({ context: positionLeader, assignmentId: positionAssignmentId,
      presetId: "position-leader", scope: { type: "position", id: fixture.cameraA } })).status, "committed");
    assert.equal((await assignPersisted({ context: multiScopeLeader, assignmentId: multiCategoryAssignmentId,
      presetId: "category-leader", scope: { type: "category", id: fixture.cameraCategoryA } })).status, "committed");
    assert.equal((await assignPersisted({ context: multiScopeLeader, assignmentId: multiPositionAssignmentId,
      presetId: "position-leader", scope: { type: "position", id: fixture.audioA } })).status, "committed");
    await Promise.all([teamLeader, categoryLeader, positionLeader, multiScopeLeader].map(refreshContext));

    const measuredReads = [];
    const categoryBootstrap = await bootstrapFor(categoryLeader, fixture.churchA, (read) => measuredReads.push(read));
    assert.equal(categoryBootstrap.statusCode, 200, JSON.stringify(categoryBootstrap.payload));
    assert.deepEqual(categoryBootstrap.payload.teams.map((team) => team.teamId), [fixture.teamA]);
    assert.ok(categoryBootstrap.payload.schedules.every((schedule) => schedule.teamId === fixture.teamA));
    assert.equal(categoryBootstrap.payload.scheduleAccess.authority, "grant-authoritative");
    assert.equal(categoryBootstrap.payload.scheduleAccess.scheduleMutationsAvailable, true);
    assert.equal(categoryBootstrap.payload.scheduleAccess.effectiveCapabilitiesByTeamId[fixture.teamA].assign, false);
    assert.equal(categoryBootstrap.payload.scheduleAccess.effectiveCapabilitiesByTeamId[fixture.teamA].publish, false);
    assert.equal(categoryBootstrap.payload.scheduleAccess.effectiveCapabilitiesByTeamId[fixture.teamA].notify, false);
    const serializedBootstrap = JSON.stringify(categoryBootstrap.payload);
    for (const privateValue of [
      "read-private-contact@example.test", "+15555550123", "read-private-user-id",
      "read-private-profile-note", "read-private-blockout-reason", "private-response",
      "private-microphone", "private-schedule-extension", fixture.members.audio,
    ]) assert.equal(serializedBootstrap.includes(privateValue), false, `bootstrap leaked ${privateValue}`);
    const publishedSchedule = categoryBootstrap.payload.schedules.find((schedule) => schedule.scheduleId === fixture.scheduleA);
    assert.ok(publishedSchedule);
    assert.equal(publishedSchedule.published, true);
    const publishedAssignmentId = publishedSchedule.assignments[publishedOccurrenceId][cell(fixture.cameraA)].primaryMemberId;
    assert.equal(publishedAssignmentId, fixture.members.camera, "editable published cells retain the authoritative assignment identity");
    assert.equal(publishedSchedule.assignmentCapabilitiesByOccurrenceId[publishedOccurrenceId][fixture.cameraA].create, true);
    assert.equal(publishedSchedule.assignmentCapabilitiesByOccurrenceId[publishedOccurrenceId][fixture.audioA], undefined);
    const publishedAudioCell = publishedSchedule.assignments[draftSharedOccurrenceId]?.[cell(fixture.audioA)];
    assert.notEqual(publishedAudioCell?.primaryMemberId, fixture.members.audio, "published team context does not expose roster identity keys");
    assert.ok(categoryBootstrap.payload.members.some((member) => member.memberId === publishedAudioCell?.primaryMemberId && member.firstName === "Audio"));
    assert.equal(publishedAudioCell.shadows[0].kind, "reverse_shadow");
    assert.notEqual(publishedAudioCell.shadows[0].memberId, fixture.members.restrictedEvening);
    assert.equal(publishedSchedule.responses, undefined);
    assert.equal(publishedSchedule.microphoneAssignments, undefined);
    assert.equal(publishedSchedule.adminOnlyExtension, undefined);

    const serviceRestrictedReader = await createContext({
      db,
      churchId: fixture.churchA,
      suffix: `read-service-restricted-${suffix}`,
      grants: [
        ...scheduleCapabilities({ type: "position", id: fixture.cameraA }, { serviceTypeIds: [fixture.sunday] }),
        grant(`read-sunday-${suffix}`, "teams.schedule.viewPublished", { type: "position", id: fixture.cameraA }, { serviceTypeIds: [fixture.sunday] }),
      ],
    });
    const restrictedDetail = await detailFor(serviceRestrictedReader, fixture.scheduleA);
    assert.equal(restrictedDetail.statusCode, 200, JSON.stringify(restrictedDetail.payload));
    assert.ok(restrictedDetail.payload.schedule.occurrences.length > 0);
    assert.ok(restrictedDetail.payload.schedule.occurrences.every((occurrence) => occurrence.serviceTypeId === fixture.sunday));

    const categoryDraft = await detailFor(categoryLeader, draftScheduleId);
    assert.equal(categoryDraft.statusCode, 200, JSON.stringify(categoryDraft.payload));
    const cameraDraftCell = categoryDraft.payload.schedule.assignments[draftCameraOccurrenceId][cell(fixture.cameraA)];
    const audioDraftCell = categoryDraft.payload.schedule.assignments[draftSharedOccurrenceId][cell(fixture.audioA)];
    assert.equal(cameraDraftCell.primaryMemberId, fixture.members.camera);
    assert.deepEqual(cameraDraftCell.shadows, [{ memberId: fixture.members.camera2, kind: "shadow" }]);
    assert.notEqual(audioDraftCell.primaryMemberId, fixture.members.audio);
    assert.ok(categoryDraft.payload.members.some((member) => member.memberId === audioDraftCell.primaryMemberId && member.firstName === "Assigned"));
    assert.equal(JSON.stringify(categoryDraft.payload).includes(fixture.members.audio), false);
    assert.equal(JSON.stringify(categoryDraft.payload).includes("private-draft-response"), false);
    assert.equal(JSON.stringify(categoryDraft.payload).includes("private-draft-microphone"), false);
    assert.deepEqual(categoryDraft.payload.relatedSchedules, []);

    const positionDraft = await detailFor(positionLeader, draftScheduleId);
    assert.equal(positionDraft.statusCode, 200, JSON.stringify(positionDraft.payload));
    const positionDraftAudioCell = positionDraft.payload.schedule.assignments[draftSharedOccurrenceId][cell(fixture.audioA)];
    assert.notEqual(positionDraftAudioCell.primaryMemberId, fixture.members.audio);
    assert.ok(positionDraft.payload.members.some((member) => member.memberId === positionDraftAudioCell.primaryMemberId && member.firstName === "Assigned"));
    const teamDraft = await detailFor(teamLeader, draftScheduleId);
    assert.equal(teamDraft.statusCode, 200, JSON.stringify(teamDraft.payload));
    assert.equal(teamDraft.payload.schedule.assignments[draftSharedOccurrenceId][cell(fixture.audioA)].primaryMemberId, fixture.members.audio);
    const multiDraft = await detailFor(multiScopeLeader, draftScheduleId);
    assert.equal(multiDraft.statusCode, 200, JSON.stringify(multiDraft.payload));
    assert.equal(multiDraft.payload.schedule.assignments[draftSharedOccurrenceId][cell(fixture.audioA)].primaryMemberId, fixture.members.audio);

    const unrelatedTeamSchedule = await detailFor(categoryLeader, fixture.scheduleB);
    assert.equal(unrelatedTeamSchedule.statusCode, 403);
    const crossChurchBootstrap = await bootstrapFor(teamLeader, fixture.churchB);
    assert.equal(crossChurchBootstrap.statusCode, 403);
    const adminBootstrap = await bootstrapFor(admin);
    assert.equal(adminBootstrap.statusCode, 200, JSON.stringify(adminBootstrap.payload));
    assert.deepEqual(new Set(adminBootstrap.payload.teams.map((team) => team.teamId)), new Set([fixture.teamA, fixture.teamB]));

    // A stale broad legacy permission must not reopen the grant-authoritative
    // member routes that still use the older Teams guard.
    await db.collection(COLLECTIONS.memberships).doc(categoryLeader.membershipId).update({
      permissions: { teams: "edit", teamScopes: { [fixture.teamA]: "edit" } },
    });
    await refreshContext(categoryLeader);
    const broadReadBypass = createRes();
    await authHandlers.getServicePlanMicrophones(createReq({
      params: { churchId: fixture.churchA },
      headers: categoryLeader.headers,
      session: categoryLeader.session,
    }), broadReadBypass);
    assert.equal(broadReadBypass.statusCode, 403);

    const beforeMutationBypass = (await db.collection(COLLECTIONS.teamSchedules).doc(draftScheduleId).get()).data();
    const mutationBypass = createRes();
    await authHandlers.updateTeamScheduleAssignment(createReq({
      params: { churchId: fixture.churchA, scheduleId: draftScheduleId },
      headers: categoryLeader.headers,
      session: categoryLeader.session,
      body: {
        serviceId: draftCameraOccurrenceId,
        positionSlotKey: cell(fixture.cameraA),
        memberId: fixture.members.camera2,
        serviceDate: "2026-12-07",
      },
    }), mutationBypass);
    assert.equal(mutationBypass.statusCode, 403);
    const afterMutationBypass = (await db.collection(COLLECTIONS.teamSchedules).doc(draftScheduleId).get()).data();
    assert.deepEqual(afterMutationBypass.assignments, beforeMutationBypass.assignments);
    assert.equal(afterMutationBypass.updatedAt, beforeMutationBypass.updatedAt);

    const categoryMembershipRef = db.collection(COLLECTIONS.memberships).doc(categoryLeader.membershipId);
    await categoryMembershipRef.update({ permissions: { teams: "none", teamScopes: {} } });
    const categoryMembership = (await categoryMembershipRef.get()).data();
    const revokedAt = new Date().toISOString();
    await categoryMembershipRef.update({
      permissionsRevision: categoryMembership.permissionsRevision + 1,
      authorizationGrants: categoryMembership.authorizationGrants.map((grant) =>
        grant.provenance?.reference === categoryAssignmentId && grant.status === "active"
          ? {
              ...grant,
              status: "revoked",
              grantRevision: (grant.grantRevision || 1) + 1,
              revokedAt,
              revokedBy: admin.userId,
              updatedAt: revokedAt,
              updatedBy: admin.userId,
            }
          : grant,
      ),
    });
    await refreshContext(categoryLeader);
    assert.equal((await bootstrapFor(categoryLeader)).statusCode, 403);

    const reassignedLeader = await createContext({ db, churchId: fixture.churchA, suffix: `read-reassigned-${suffix}` });
    const reassignmentId = `read-reassigned-assignment-${suffix}`;
    assert.equal((await assignPersisted({ context: reassignedLeader, assignmentId: reassignmentId,
      presetId: "category-leader", scope: { type: "category", id: fixture.cameraCategoryA } })).status, "committed");
    await refreshContext(reassignedLeader);
    const beforeReassignment = await bootstrapFor(reassignedLeader);
    assert.equal(beforeReassignment.statusCode, 200, JSON.stringify(beforeReassignment.payload));
    await db.collection(COLLECTIONS.teamPositions).doc(fixture.cameraA).update({ categoryId: fixture.audioCategoryA });
    assert.equal((await bootstrapFor(reassignedLeader)).statusCode, 403);

    const profile = categoryBootstrap.locals.grantAwareScheduleReadProfile;
    assert.ok(profile.responseBytes > 0);
    assert.equal(profile.requestCount, 1);
    assert.equal(profile.scopedRosterRequests, 1);
    const authorizationReadOverhead = measuredReads.filter((read) => [
      COLLECTIONS.memberships, COLLECTIONS.humanApiCredentials, COLLECTIONS.trustedHumanDevices,
    ].includes(read.collectionName)).length;
    console.log("[team-003a-read-measurements]", JSON.stringify({
      bootstrapRequests: profile.requestCount,
      responseBytes: profile.responseBytes,
      scopedRosterRequests: profile.scopedRosterRequests,
      scopedRosterReadOperations: profile.scopedRosterReadOperations,
      scopedRosterQueryOperations: profile.scopedRosterQueryOperations,
      scopedRosterReturnedDocuments: profile.scopedRosterReturnedDocuments,
      authorizationReadOverhead,
      observedFirestoreReads: measuredReads.length,
    }));
  });
});

const callScoped = async (context, scheduleId, body, churchId = context.churchId) => {
  const response = createRes();
  await authHandlers.updateTeamScheduleAssignmentsScoped(createReq({
    params: { churchId, scheduleId },
    headers: context.headers,
    session: context.session,
    body,
  }), response);
  return response;
};

const createCoreFixture = async (db, suffix, options = {}) => {
  const churchA = `auth003-church-a-${suffix}`;
  const churchB = `auth003-church-b-${suffix}`;
  const teamA = `auth003-team-a-${suffix}`;
  const teamB = `auth003-team-b-${suffix}`;
  const cameraCategoryA = `auth003-camera-category-a-${suffix}`;
  const audioCategoryA = `auth003-audio-category-a-${suffix}`;
  const cameraCategoryB = `auth003-camera-category-b-${suffix}`;
  const cameraA = `auth003-camera-a-${suffix}`;
  const audioA = `auth003-audio-a-${suffix}`;
  const cameraB = `auth003-camera-b-${suffix}`;
  const sunday = `auth003-sunday-${suffix}`;
  const evening = `auth003-evening-${suffix}`;
  const scheduleA = `auth003-schedule-a-${suffix}`;
  const scheduleB = `auth003-schedule-b-${suffix}`;

  await Promise.all([
    db.collection(COLLECTIONS.churches).doc(churchA).set({ churchId: churchA, name: "Church A", status: "active" }),
    db.collection(COLLECTIONS.churches).doc(churchB).set({ churchId: churchB, name: "Church B", status: "active" }),
    db.collection(COLLECTIONS.teams).doc(teamA).set({ teamId: teamA, churchId: churchA, status: "active", memberIds: [] }),
    db.collection(COLLECTIONS.teams).doc(teamB).set({ teamId: teamB, churchId: churchA, status: "active", memberIds: [] }),
    db.collection(COLLECTIONS.teamCategories).doc(cameraCategoryA).set({ categoryId: cameraCategoryA, churchId: churchA, teamId: teamA, name: "Media", status: "active", revision: 1 }),
    db.collection(COLLECTIONS.teamCategories).doc(audioCategoryA).set({ categoryId: audioCategoryA, churchId: churchA, teamId: teamA, name: "Audio", status: "active", revision: 1 }),
    db.collection(COLLECTIONS.teamCategories).doc(cameraCategoryB).set({ categoryId: cameraCategoryB, churchId: churchA, teamId: teamB, name: "Media", status: "active", revision: 1 }),
    db.collection("scheduleMutationPrototypeServiceTypes").doc(sunday).set({ serviceTypeId: sunday, churchId: churchA, name: "Sunday", status: "active" }),
    db.collection("scheduleMutationPrototypeServiceTypes").doc(evening).set({ serviceTypeId: evening, churchId: churchA, name: "Evening", status: "active" }),
    db.collection("scheduleMutationPrototypeServiceTypes").doc(`${sunday}-b`).set({ serviceTypeId: `${sunday}-b`, churchId: churchA, name: "Sunday", status: "active" }),
  ]);

  await Promise.all([
    db.collection(COLLECTIONS.teamPositions).doc(cameraA).set({ positionId: cameraA, churchId: churchA, teamId: teamA, categoryId: cameraCategoryA, name: "Camera", status: "active" }),
    db.collection(COLLECTIONS.teamPositions).doc(audioA).set({ positionId: audioA, churchId: churchA, teamId: teamA, categoryId: audioCategoryA, name: "Audio", status: "active" }),
    db.collection(COLLECTIONS.teamPositions).doc(cameraB).set({ positionId: cameraB, churchId: churchA, teamId: teamB, categoryId: cameraCategoryB, name: "Camera", status: "active" }),
  ]);

  const members = {
    camera: `auth003-member-camera-${suffix}`,
    camera2: `auth003-member-camera2-${suffix}`,
    audio: `auth003-member-audio-${suffix}`,
    teamB: `auth003-member-b-${suffix}`,
    restrictedSunday: `auth003-member-restricted-sunday-${suffix}`,
    restrictedEvening: `auth003-member-restricted-evening-${suffix}`,
  };
  const teamAMemberIds = [members.camera, members.camera2, members.audio, members.restrictedSunday, members.restrictedEvening];
  const teamBMemberIds = [members.teamB];
  await Promise.all([
    db.collection(COLLECTIONS.teams).doc(teamA).update({ memberIds: teamAMemberIds }),
    db.collection(COLLECTIONS.teams).doc(teamB).update({ memberIds: teamBMemberIds }),
    ...teamAMemberIds.map((memberId) => db.collection(COLLECTIONS.teamRosterMembers).doc(memberId).set({
      memberId, churchId: churchA, status: "active", archivedAt: null,
      positionIds: memberId === members.audio ? [audioA] : [cameraA],
      blockoutDates: [], recurringAvailability: { weeksOfMonth: [], includeLastWeekOfMonth: false },
    })),
    ...teamBMemberIds.map((memberId) => db.collection(COLLECTIONS.teamRosterMembers).doc(memberId).set({
      memberId, churchId: churchA, status: "active", archivedAt: null,
      positionIds: [cameraB], blockoutDates: [],
      recurringAvailability: { weeksOfMonth: [], includeLastWeekOfMonth: false },
    })),
  ]);

  const occurrencesA = options.occurrencesA || [
    { id: "team", type: "sunday", positionIds: [cameraA, audioA] },
    { id: "camera", type: "sunday", positionIds: [cameraA] },
    { id: "audio", type: "sunday", positionIds: [cameraA, audioA] },
    { id: "position", type: "sunday", positionIds: [cameraA, audioA] },
    { id: "sunday-restricted", type: "sunday", positionIds: [cameraA] },
    { id: "evening-restricted", type: "evening", positionIds: [cameraA] },
    { id: "qualified", type: "sunday", positionIds: [cameraA] },
    { id: "camera-scope", type: "sunday", positionIds: [cameraA] },
    { id: "allowed-move-from", type: "sunday", positionIds: [cameraA] },
    { id: "allowed-move-to", type: "sunday", positionIds: [cameraA] },
    { id: "allowed-swap", type: "sunday", positionIds: [cameraA], positionCounts: { [cameraA]: 2 } },
    { id: "remove", type: "sunday", positionIds: [cameraA] },
    { id: "replace", type: "sunday", positionIds: [cameraA] },
    { id: "shadow", type: "sunday", positionIds: [cameraA] },
    { id: "reverse-shadow", type: "sunday", positionIds: [cameraA] },
    { id: "undo-redo", type: "sunday", positionIds: [cameraA] },
    { id: "mixed-camera", type: "sunday", positionIds: [cameraA] },
    { id: "mixed-audio", type: "sunday", positionIds: [audioA] },
    { id: "move", type: "sunday", positionIds: [cameraA, audioA] },
    { id: "swap", type: "sunday", positionIds: [cameraA, audioA] },
    { id: "independent-a", type: "sunday", positionIds: [cameraA] },
    { id: "independent-b", type: "sunday", positionIds: [cameraA] },
    { id: "same-cell", type: "sunday", positionIds: [cameraA] },
    { id: "idempotent", type: "sunday", positionIds: [cameraA] },
    { id: "offline", type: "sunday", positionIds: [cameraA] },
    { id: "large-1", type: "sunday", positionIds: [cameraA] },
  ];
  const makeOccurrences = (entries, churchId, serviceTypeSunday, serviceTypeEvening) => entries.map((entry, index) => {
    const serviceTypeId = entry.type === "evening" ? serviceTypeEvening : serviceTypeSunday;
    const day = String(7 + (index % 20)).padStart(2, "0");
    return {
      occurrenceId: `${entry.id}-${churchId}`,
      serviceId: `auth003-service-${entry.id}-${churchId}`,
      serviceTypeId,
      name: entry.id,
      startsAt: `2026-12-${day}T14:00:00.000Z`,
      serviceDate: `2026-12-${day}`,
      positionRequirements: entry.positionIds.map((positionId) => ({
        positionId,
        count: Math.max(1, Number(entry.positionCounts?.[positionId]) || 1),
      })),
    };
  });
  const savedOccurrencesA = makeOccurrences(occurrencesA, churchA, sunday, evening);
  const entriesB = options.occurrencesB || [
    { id: "admin", type: "sunday", positionIds: [cameraB] },
    { id: "camera-scope", type: "sunday", positionIds: [cameraB] },
    { id: "qualified", type: "sunday", positionIds: [cameraB] },
  ];
  const savedOccurrencesB = makeOccurrences(entriesB, churchB, `${sunday}-b`, `${evening}-b`);
  const scheduleData = (scheduleId, churchId, teamId, occurrences) => ({
    scheduleId,
    churchId,
    teamId,
    name: "December",
    startDate: "2026-12-07",
    endDate: "2026-12-31",
    serviceIds: occurrences.map((item) => item.serviceId),
    occurrences,
    assignments: {},
    responses: {},
    guests: [],
    microphoneAssignments: { hidden: "preserve" },
    adminOnlyExtension: { keep: true },
    updatedAt: "2026-12-01T00:00:00.000Z",
    updatedByUid: "seed",
  });
  await Promise.all([
    db.collection(COLLECTIONS.teamSchedules).doc(scheduleA).set(scheduleData(scheduleA, churchA, teamA, savedOccurrencesA)),
    db.collection(COLLECTIONS.teamSchedules).doc(scheduleB).set(scheduleData(scheduleB, churchA, teamB, savedOccurrencesB)),
  ]);
  return {
    churchA, churchB, teamA, teamB,
    cameraCategoryA, audioCategoryA, cameraCategoryB,
    cameraA, audioA, cameraB, sunday, evening, scheduleA, scheduleB,
    members,
    occurrencesA: new Map(savedOccurrencesA.map((item) => [item.name, item.occurrenceId])),
    occurrencesB: new Map(savedOccurrencesB.map((item) => [item.name, item.occurrenceId])),
  };
};

const operation = (kind, occurrenceId, positionId, expectedCell, nextCell) => ({
  kind,
  changes: [{
    occurrenceId,
    positionSlotKey: `${positionId}::0`,
    expectedCell,
    nextCell,
  }],
});
const envelope = (operationId, operations, extra = {}) => ({ operationId, operations, ...extra });
const readSchedule = (db, scheduleId) => db.collection(COLLECTIONS.teamSchedules).doc(scheduleId).get();
const assignmentAt = async (db, scheduleId, occurrenceId, positionId) =>
  (await readSchedule(db, scheduleId)).get(`assignments.${occurrenceId}.${positionId}::0`) || "";

test("Firestore emulator enforces schedule grants against authoritative ownership and service type", { skip: !emulatorEnabled }, async () => {
  await withFirestore(async (db) => {
    const suffix = randomUUID();
    const fixture = await createCoreFixture(db, suffix);
    const admin = await createContext({ db, churchId: fixture.churchA, suffix: `admin-${suffix}`, role: "admin" });
    const teamLead = await createContext({
      db, churchId: fixture.churchA, suffix: `team-${suffix}`,
      grants: scheduleCapabilities({ type: "team", id: fixture.teamA }),
    });
    const cameraLead = await createContext({
      db, churchId: fixture.churchA, suffix: `camera-${suffix}`,
      grants: [
        ...scheduleCapabilities({ type: "category", id: fixture.cameraCategoryA }),
        grant(`audio-view-${suffix}`, "teams.schedule.viewPublished", { type: "category", id: fixture.audioCategoryA }),
      ],
    });
    const positionLead = await createContext({
      db, churchId: fixture.churchA, suffix: `position-${suffix}`,
      grants: scheduleCapabilities({ type: "position", id: fixture.cameraA }),
    });
    const restrictedLead = await createContext({
      db, churchId: fixture.churchA, suffix: `restricted-${suffix}`,
      grants: scheduleCapabilities({ type: "position", id: fixture.cameraA }, { serviceTypeIds: [fixture.sunday] }),
    });
    const qualifiedVolunteer = await createContext({ db, churchId: fixture.churchA, suffix: `qualified-${suffix}` });
    const empty = null;

    const enforcementFlag = process.env.AUTHZ_GRANULAR_ENFORCEMENT;
    process.env.AUTHZ_GRANULAR_ENFORCEMENT = "false";
    let hiddenPrototype;
    try {
      hiddenPrototype = await callScoped(teamLead, fixture.scheduleA, envelope("feature-flag-off", [operation(
        "assign", fixture.occurrencesA.get("team"), fixture.cameraA, empty, fixture.members.camera,
      )]));
    } finally {
      process.env.AUTHZ_GRANULAR_ENFORCEMENT = enforcementFlag;
    }
    assert.equal(hiddenPrototype.statusCode, 404);

    const adminWrite = await callScoped(admin, fixture.scheduleB, envelope("admin-any-team", [operation(
      "assign", fixture.occurrencesB.get("admin"), fixture.cameraB, empty, fixture.members.teamB,
    )]));
    assert.equal(adminWrite.statusCode, 200, JSON.stringify(adminWrite.payload));

    const ownTeamWrite = await callScoped(teamLead, fixture.scheduleA, envelope("team-own", [operation(
      "assign", fixture.occurrencesA.get("team"), fixture.cameraA, empty, fixture.members.camera,
    )]));
    assert.equal(ownTeamWrite.statusCode, 200, JSON.stringify(ownTeamWrite.payload));
    const otherTeamWrite = await callScoped(teamLead, fixture.scheduleB, envelope("team-other", [operation(
      "assign", fixture.occurrencesB.get("camera-scope"), fixture.cameraB, empty, fixture.members.teamB,
    )]));
    assert.equal(otherTeamWrite.statusCode, 403);
    assert.equal(otherTeamWrite.payload.code, "UNAUTHORIZED_OPERATION");

    const cameraWrite = await callScoped(cameraLead, fixture.scheduleA, envelope("camera-cell", [operation(
      "assign", fixture.occurrencesA.get("camera"), fixture.cameraA, empty, fixture.members.camera2,
    )]));
    assert.equal(cameraWrite.statusCode, 200, JSON.stringify(cameraWrite.payload));
    const audioWrite = await callScoped(cameraLead, fixture.scheduleA, envelope("audio-cell", [operation(
      "assign", fixture.occurrencesA.get("audio"), fixture.audioA, empty, fixture.members.audio,
    )]));
    assert.equal(audioWrite.statusCode, 403);
    assert.equal(audioWrite.payload.code, "UNAUTHORIZED_OPERATION");
    assert.equal(JSON.stringify(audioWrite.payload).includes(fixture.members.audio), false);

    const positionWrite = await callScoped(positionLead, fixture.scheduleA, envelope("position-cell", [operation(
      "assign", fixture.occurrencesA.get("position"), fixture.cameraA, empty, fixture.members.camera,
    )]));
    assert.equal(positionWrite.statusCode, 200, JSON.stringify(positionWrite.payload));
    const otherPositionWrite = await callScoped(positionLead, fixture.scheduleA, envelope("position-other", [operation(
      "assign", fixture.occurrencesA.get("audio"), fixture.audioA, empty, fixture.members.audio,
    )]));
    assert.equal(otherPositionWrite.statusCode, 403);

    const allowedServiceType = await callScoped(restrictedLead, fixture.scheduleA, envelope("service-type-sunday", [operation(
      "assign", fixture.occurrencesA.get("sunday-restricted"), fixture.cameraA, empty, fixture.members.restrictedSunday,
    )]));
    assert.equal(allowedServiceType.statusCode, 200, JSON.stringify(allowedServiceType.payload));
    const deniedServiceType = await callScoped(restrictedLead, fixture.scheduleA, envelope("service-type-evening", [operation(
      "assign", fixture.occurrencesA.get("evening-restricted"), fixture.cameraA, empty, fixture.members.restrictedEvening,
    )]));
    assert.equal(deniedServiceType.statusCode, 403);

    const sameNameOtherTeam = await callScoped(cameraLead, fixture.scheduleB, envelope("same-name-other-team", [operation(
      "assign", fixture.occurrencesB.get("qualified"), fixture.cameraB, empty, fixture.members.teamB,
    )]));
    assert.equal(sameNameOtherTeam.statusCode, 403);
    const qualificationIsNotLeadership = await callScoped(qualifiedVolunteer, fixture.scheduleA, envelope("qualification-only", [operation(
      "assign", fixture.occurrencesA.get("qualified"), fixture.cameraA, empty, fixture.members.camera,
    )]));
    assert.equal(qualificationIsNotLeadership.statusCode, 403);

    const foreignLeader = await createContext({ db, churchId: fixture.churchB, suffix: `foreign-${suffix}` });
    const foreignSchedule = await callScoped(foreignLeader, fixture.scheduleA, envelope("cross-church", [operation(
      "assign", fixture.occurrencesB.get("admin"), fixture.cameraB, empty, fixture.members.teamB,
    )]), fixture.churchB);
    assert.equal(foreignSchedule.statusCode, 409);
    assert.equal(foreignSchedule.payload.code, "RESOURCE_CHANGED");
  });
});

test("Firestore emulator preserves concurrent cells, rejects stale batches, and recovers idempotent operations", { skip: !emulatorEnabled }, async () => {
  await withFirestore(async (db) => {
    const suffix = randomUUID();
    const fixture = await createCoreFixture(db, suffix);
    const scope = { type: "category", id: fixture.cameraCategoryA };
    const grants = scheduleCapabilities(scope);
    const leaderA = await createContext({ db, churchId: fixture.churchA, suffix: `leader-a-${suffix}`, grants });
    const leaderB = await createContext({ db, churchId: fixture.churchA, suffix: `leader-b-${suffix}`, grants });

    const independentStart = Date.now();
    const independent = await Promise.all([
      callScoped(leaderA, fixture.scheduleA, envelope("independent-a", [operation(
        "assign", fixture.occurrencesA.get("independent-a"), fixture.cameraA, null, fixture.members.camera,
      )])),
      callScoped(leaderB, fixture.scheduleA, envelope("independent-b", [operation(
        "assign", fixture.occurrencesA.get("independent-b"), fixture.cameraA, null, fixture.members.camera2,
      )])),
    ]);
    const independentLatencyMs = Date.now() - independentStart;
    assert.deepEqual(independent.map(({ statusCode }) => statusCode), [200, 200]);
    assert.equal((await assignmentAt(db, fixture.scheduleA, fixture.occurrencesA.get("independent-a"), fixture.cameraA)).primaryMemberId, fixture.members.camera);
    assert.equal((await assignmentAt(db, fixture.scheduleA, fixture.occurrencesA.get("independent-b"), fixture.cameraA)).primaryMemberId, fixture.members.camera2);

    const sameCellStart = Date.now();
    const sameCell = await Promise.all([
      callScoped(leaderA, fixture.scheduleA, envelope("same-cell-a", [operation(
        "assign", fixture.occurrencesA.get("same-cell"), fixture.cameraA, null, fixture.members.restrictedSunday,
      )])),
      callScoped(leaderB, fixture.scheduleA, envelope("same-cell-b", [operation(
        "assign", fixture.occurrencesA.get("same-cell"), fixture.cameraA, null, fixture.members.restrictedEvening,
      )])),
    ]);
    const sameCellLatencyMs = Date.now() - sameCellStart;
    assert.deepEqual(sameCell.map(({ statusCode }) => statusCode).sort(), [200, 409], JSON.stringify(sameCell.map(({ statusCode, payload }) => ({ statusCode, payload }))));
    const stale = sameCell.find(({ statusCode }) => statusCode === 409);
    assert.equal(stale.payload.code, "STALE_CELL_CONFLICT");
    assert.ok((stale.payload.metrics?.attempts || 1) >= 1);
    assert.ok(sameCell.some(({ payload }) => (payload.metrics?.attempts || 0) >= 2));

    const mixed = await callScoped(leaderA, fixture.scheduleA, envelope("mixed-batch", [{
      kind: "undo",
      changes: [
        { occurrenceId: fixture.occurrencesA.get("mixed-camera"), positionSlotKey: `${fixture.cameraA}::0`, expectedCell: null, nextCell: fixture.members.camera },
        { occurrenceId: fixture.occurrencesA.get("mixed-audio"), positionSlotKey: `${fixture.audioA}::0`, expectedCell: null, nextCell: fixture.members.audio },
      ],
    }]));
    assert.equal(mixed.statusCode, 403);
    assert.deepEqual(mixed.payload.failedCellIndexes, [1]);
    assert.equal(await assignmentAt(db, fixture.scheduleA, fixture.occurrencesA.get("mixed-camera"), fixture.cameraA), "");
    assert.equal(await assignmentAt(db, fixture.scheduleA, fixture.occurrencesA.get("mixed-audio"), fixture.audioA), "");

    const moveOccurrence = fixture.occurrencesA.get("move");
    await db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleA).update({
      [`assignments.${moveOccurrence}.${fixture.cameraA}::0`]: fixture.members.camera,
    });
    const crossScopeMove = await callScoped(leaderA, fixture.scheduleA, envelope("cross-scope-move", [{
      kind: "move",
      changes: [
        { occurrenceId: moveOccurrence, positionSlotKey: `${fixture.cameraA}::0`, expectedCell: fixture.members.camera, nextCell: null },
        { occurrenceId: moveOccurrence, positionSlotKey: `${fixture.audioA}::0`, expectedCell: null, nextCell: fixture.members.camera },
      ],
    }]));
    assert.equal(crossScopeMove.statusCode, 403);
    assert.equal(await assignmentAt(db, fixture.scheduleA, moveOccurrence, fixture.cameraA), fixture.members.camera);
    assert.equal(await assignmentAt(db, fixture.scheduleA, moveOccurrence, fixture.audioA), "");

    const swapOccurrence = fixture.occurrencesA.get("swap");
    await db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleA).update({
      [`assignments.${swapOccurrence}.${fixture.cameraA}::0`]: fixture.members.camera,
      [`assignments.${swapOccurrence}.${fixture.audioA}::0`]: fixture.members.audio,
    });
    const crossScopeSwap = await callScoped(leaderA, fixture.scheduleA, envelope("cross-scope-swap", [{
      kind: "swap",
      changes: [
        { occurrenceId: swapOccurrence, positionSlotKey: `${fixture.cameraA}::0`, expectedCell: fixture.members.camera, nextCell: fixture.members.audio },
        { occurrenceId: swapOccurrence, positionSlotKey: `${fixture.audioA}::0`, expectedCell: fixture.members.audio, nextCell: fixture.members.camera },
      ],
    }]));
    assert.equal(crossScopeSwap.statusCode, 403);
    assert.equal(await assignmentAt(db, fixture.scheduleA, swapOccurrence, fixture.cameraA), fixture.members.camera);
    assert.equal(await assignmentAt(db, fixture.scheduleA, swapOccurrence, fixture.audioA), fixture.members.audio);

    const idempotentBody = envelope("retry-same-id", [operation(
      "assign", fixture.occurrencesA.get("idempotent"), fixture.cameraA, null, fixture.members.camera,
    )]);
    const first = await callScoped(leaderA, fixture.scheduleA, idempotentBody);
    const retry = await callScoped(leaderA, fixture.scheduleA, idempotentBody);
    assert.equal(first.statusCode, 200);
    assert.equal(first.payload.status, "applied");
    assert.equal(retry.statusCode, 200);
    assert.equal(retry.payload.status, "replayed");
    const audit = await db.collection(COLLECTIONS.securityEvents)
      .where("churchId", "==", fixture.churchA)
      .where("operationId", "==", "retry-same-id")
      .get();
    assert.equal(audit.size, 1);
    const reuse = await callScoped(leaderA, fixture.scheduleA, envelope("retry-same-id", [operation(
      "assign", fixture.occurrencesA.get("offline"), fixture.cameraA, null, fixture.members.camera2,
    )]));
    assert.equal(reuse.statusCode, 409);
    assert.equal(reuse.payload.code, "OPERATION_ID_REUSED");

    await db.collection(COLLECTIONS.memberships).doc(leaderA.membershipId).update({
      authorizationGrants: [],
      permissionsRevision: 2,
    });
    const revokedReplay = await callScoped(leaderA, fixture.scheduleA, idempotentBody);
    assert.equal(revokedReplay.statusCode, 403);
    assert.equal(revokedReplay.payload.code, "UNAUTHORIZED_OPERATION");
    const undoAfterRevocation = await callScoped(leaderA, fixture.scheduleA, envelope("undo-after-revoke", [operation(
      "undo", fixture.occurrencesA.get("idempotent"), fixture.cameraA, fixture.members.camera, null,
    )]));
    const redoAfterRevocation = await callScoped(leaderA, fixture.scheduleA, envelope("redo-after-revoke", [operation(
      "redo", fixture.occurrencesA.get("idempotent"), fixture.cameraA, null, fixture.members.camera,
    )]));
    const offlineAfterRevocation = await callScoped(leaderA, fixture.scheduleA, envelope("offline-after-revoke", [operation(
      "assign", fixture.occurrencesA.get("offline"), fixture.cameraA, null, fixture.members.camera2,
    )]));
    assert.deepEqual([undoAfterRevocation.statusCode, redoAfterRevocation.statusCode, offlineAfterRevocation.statusCode], [403, 403, 403]);

    const finalSchedule = await readSchedule(db, fixture.scheduleA);
    assert.equal(finalSchedule.get("adminOnlyExtension.keep"), true);
    assert.deepEqual(finalSchedule.get("microphoneAssignments"), { hidden: "preserve" });
    assert.deepEqual(finalSchedule.get("guests"), []);
    console.log(JSON.stringify({
      contention: {
        independentLatencyMs,
        independentMutations: independent.map(({ payload }) => payload.metrics),
        sameCellLatencyMs,
        sameCellMutations: sameCell.map(({ statusCode, payload }) => ({ statusCode, ...payload.metrics })),
      },
    }));
  });
});

test("Firestore emulator applies authorized remove, replace, move, swap, shadow, reverse-shadow, undo and redo operations", { skip: !emulatorEnabled }, async () => {
  await withFirestore(async (db) => {
    const suffix = randomUUID();
    const fixture = await createCoreFixture(db, suffix);
    const leader = await createContext({
      db,
      churchId: fixture.churchA,
      suffix: `operation-kinds-${suffix}`,
      grants: scheduleCapabilities({ type: "category", id: fixture.cameraCategoryA }),
    });
    const scheduleRef = db.collection(COLLECTIONS.teamSchedules).doc(fixture.scheduleA);
    const slot0 = `${fixture.cameraA}::0`;
    const slot1 = `${fixture.cameraA}::1`;
    const seedCell = async (occurrenceName, slotKey, memberId) => {
      const occurrenceId = fixture.occurrencesA.get(occurrenceName);
      await scheduleRef.update({ [`assignments.${occurrenceId}.${slotKey}`]: memberId });
      return occurrenceId;
    };

    const removeOccurrence = await seedCell("remove", slot0, fixture.members.camera);
    const removed = await callScoped(leader, fixture.scheduleA, envelope("operation-remove", [operation(
      "remove", removeOccurrence, fixture.cameraA, fixture.members.camera, null,
    )]));
    assert.equal(removed.statusCode, 200, JSON.stringify(removed.payload));
    assert.equal(await assignmentAt(db, fixture.scheduleA, removeOccurrence, fixture.cameraA), "");

    const replaceOccurrence = await seedCell("replace", slot0, fixture.members.camera);
    const replaced = await callScoped(leader, fixture.scheduleA, envelope("operation-replace", [operation(
      "replace", replaceOccurrence, fixture.cameraA, fixture.members.camera, fixture.members.camera2,
    )]));
    assert.equal(replaced.statusCode, 200, JSON.stringify(replaced.payload));
    assert.equal((await assignmentAt(db, fixture.scheduleA, replaceOccurrence, fixture.cameraA)).primaryMemberId, fixture.members.camera2);

    const moveFrom = fixture.occurrencesA.get("allowed-move-from");
    const moveTo = fixture.occurrencesA.get("allowed-move-to");
    await scheduleRef.update({ [`assignments.${moveFrom}.${slot0}`]: fixture.members.camera });
    const moved = await callScoped(leader, fixture.scheduleA, envelope("operation-move", [{
      kind: "move",
      changes: [
        { occurrenceId: moveFrom, positionSlotKey: slot0, expectedCell: fixture.members.camera, nextCell: null },
        { occurrenceId: moveTo, positionSlotKey: slot0, expectedCell: null, nextCell: fixture.members.camera },
      ],
    }]));
    assert.equal(moved.statusCode, 200, JSON.stringify(moved.payload));
    assert.equal(await assignmentAt(db, fixture.scheduleA, moveFrom, fixture.cameraA), "");
    assert.equal((await assignmentAt(db, fixture.scheduleA, moveTo, fixture.cameraA)).primaryMemberId, fixture.members.camera);

    const swapOccurrence = fixture.occurrencesA.get("allowed-swap");
    await scheduleRef.update({
      [`assignments.${swapOccurrence}.${slot0}`]: fixture.members.camera,
      [`assignments.${swapOccurrence}.${slot1}`]: fixture.members.camera2,
    });
    const swapped = await callScoped(leader, fixture.scheduleA, envelope("operation-swap", [{
      kind: "swap",
      changes: [
        { occurrenceId: swapOccurrence, positionSlotKey: slot0, expectedCell: fixture.members.camera, nextCell: fixture.members.camera2 },
        { occurrenceId: swapOccurrence, positionSlotKey: slot1, expectedCell: fixture.members.camera2, nextCell: fixture.members.camera },
      ],
    }]));
    assert.equal(swapped.statusCode, 200, JSON.stringify(swapped.payload));
    assert.equal((await assignmentAt(db, fixture.scheduleA, swapOccurrence, fixture.cameraA)).primaryMemberId, fixture.members.camera2);
    assert.equal((await readSchedule(db, fixture.scheduleA)).get(`assignments.${swapOccurrence}.${slot1}.primaryMemberId`), fixture.members.camera);

    const shadowOccurrence = await seedCell("shadow", slot0, fixture.members.camera);
    const primaryOnly = { primaryMemberId: fixture.members.camera, shadows: [] };
    const withShadow = { primaryMemberId: fixture.members.camera, shadows: [{ memberId: fixture.members.camera2, kind: "shadow" }] };
    const shadowed = await callScoped(leader, fixture.scheduleA, envelope("operation-shadow", [operation(
      "shadow", shadowOccurrence, fixture.cameraA, primaryOnly, withShadow,
    )]));
    assert.equal(shadowed.statusCode, 200, JSON.stringify(shadowed.payload));
    assert.equal((await assignmentAt(db, fixture.scheduleA, shadowOccurrence, fixture.cameraA)).shadows[0].kind, "shadow");

    const reverseShadowOccurrence = await seedCell("reverse-shadow", slot0, fixture.members.camera);
    const withReverseShadow = { primaryMemberId: fixture.members.camera, shadows: [{ memberId: fixture.members.camera2, kind: "reverse_shadow" }] };
    const reverseShadowed = await callScoped(leader, fixture.scheduleA, envelope("operation-reverse-shadow", [operation(
      "shadow", reverseShadowOccurrence, fixture.cameraA, primaryOnly, withReverseShadow,
    )]));
    assert.equal(reverseShadowed.statusCode, 200, JSON.stringify(reverseShadowed.payload));
    assert.equal((await assignmentAt(db, fixture.scheduleA, reverseShadowOccurrence, fixture.cameraA)).shadows[0].kind, "reverse_shadow");

    const undoRedoOccurrence = fixture.occurrencesA.get("undo-redo");
    const applied = await callScoped(leader, fixture.scheduleA, envelope("operation-undo-redo-apply", [operation(
      "assign", undoRedoOccurrence, fixture.cameraA, null, fixture.members.camera,
    )]));
    assert.equal(applied.statusCode, 200, JSON.stringify(applied.payload));
    const undone = await callScoped(leader, fixture.scheduleA, envelope("operation-undo", [operation(
      "undo", undoRedoOccurrence, fixture.cameraA, fixture.members.camera, null,
    )]));
    assert.equal(undone.statusCode, 200, JSON.stringify(undone.payload));
    const redone = await callScoped(leader, fixture.scheduleA, envelope("operation-redo", [operation(
      "redo", undoRedoOccurrence, fixture.cameraA, null, fixture.members.camera,
    )]));
    assert.equal(redone.statusCode, 200, JSON.stringify(redone.payload));
    assert.equal((await assignmentAt(db, fixture.scheduleA, undoRedoOccurrence, fixture.cameraA)).primaryMemberId, fixture.members.camera);
  });
});

test("Firestore emulator reads current authorization and ownership before commit and fails closed on lookup errors", { skip: !emulatorEnabled }, async () => {
  await withFirestore(async (db) => {
    const suffix = randomUUID();
    const fixture = await createCoreFixture(db, suffix);
    const context = await createContext({
      db,
      churchId: fixture.churchA,
      suffix: `racing-leader-${suffix}`,
      grants: scheduleCapabilities({ type: "category", id: fixture.cameraCategoryA }),
    });
    const mutation = envelope("permission-race", [operation(
      "assign", fixture.occurrencesA.get("camera-scope"), fixture.cameraA, null, fixture.members.camera,
    )]);

    let enteredResolve;
    let releaseResolve;
    const entered = new Promise((resolve) => { enteredResolve = resolve; });
    const release = new Promise((resolve) => { releaseResolve = resolve; });
    let paused = false;
    const gatedDb = {
      collection: db.collection.bind(db),
      runTransaction: (callback, options) => db.runTransaction((rawTransaction) => {
        const transaction = {
          get: async (reference) => {
            if (!paused && reference.path === `${COLLECTIONS.memberships}/${context.membershipId}`) {
              paused = true;
              enteredResolve();
              await release;
            }
            return rawTransaction.get(reference);
          },
          update: (...args) => rawTransaction.update(...args),
          create: (...args) => rawTransaction.create(...args),
          set: (...args) => rawTransaction.set(...args),
          delete: (...args) => rawTransaction.delete(...args),
        };
        return callback(transaction);
      }, options),
    };
    setServerFirestoreForTests(gatedDb);
    const pendingMutation = callScoped(context, fixture.scheduleA, mutation);
    await entered;
    await db.collection(COLLECTIONS.memberships).doc(context.membershipId).update({
      authorizationGrants: [],
      permissionsRevision: 2,
    });
    releaseResolve();
    const revokedDuringTransaction = await pendingMutation;
    setServerFirestoreForTests(db);
    assert.equal(revokedDuringTransaction.statusCode, 503, JSON.stringify(revokedDuringTransaction.payload));
    assert.equal(revokedDuringTransaction.payload.code, "AUTHORIZATION_UNAVAILABLE");
    assert.equal(await assignmentAt(db, fixture.scheduleA, fixture.occurrencesA.get("camera-scope"), fixture.cameraA), "");
    assert.ok((revokedDuringTransaction.payload.metrics?.attempts || 0) >= 1);

    const ownershipContext = await createContext({
      db,
      churchId: fixture.churchA,
      suffix: `ownership-leader-${suffix}`,
      grants: scheduleCapabilities({ type: "category", id: fixture.cameraCategoryA }),
    });
    let ownershipEnteredResolve;
    let ownershipReleaseResolve;
    const ownershipEntered = new Promise((resolve) => { ownershipEnteredResolve = resolve; });
    const ownershipRelease = new Promise((resolve) => { ownershipReleaseResolve = resolve; });
    let ownershipPaused = false;
    const ownershipDb = {
      collection: db.collection.bind(db),
      runTransaction: (callback, options) => db.runTransaction((rawTransaction) => callback({
        get: async (reference) => {
          if (!ownershipPaused && reference.path === `${COLLECTIONS.teamPositions}/${fixture.cameraA}`) {
            ownershipPaused = true;
            ownershipEnteredResolve();
            await ownershipRelease;
          }
          return rawTransaction.get(reference);
        },
        update: (...args) => rawTransaction.update(...args),
        create: (...args) => rawTransaction.create(...args),
        set: (...args) => rawTransaction.set(...args),
        delete: (...args) => rawTransaction.delete(...args),
      }), options),
    };
    setServerFirestoreForTests(ownershipDb);
    const pendingOwnershipMutation = callScoped(ownershipContext, fixture.scheduleA, envelope("ownership-race", [operation(
      "assign", fixture.occurrencesA.get("qualified"), fixture.cameraA, null, fixture.members.camera,
    )]));
    await ownershipEntered;
    await db.collection(COLLECTIONS.teamPositions).doc(fixture.cameraA).update({ categoryId: fixture.audioCategoryA });
    ownershipReleaseResolve();
    const movedOwnership = await pendingOwnershipMutation;
    setServerFirestoreForTests(db);
    assert.equal(movedOwnership.statusCode, 403);
    assert.equal(movedOwnership.payload.code, "UNAUTHORIZED_OPERATION");
    assert.equal(await assignmentAt(db, fixture.scheduleA, fixture.occurrencesA.get("qualified"), fixture.cameraA), "");

    await db.collection(COLLECTIONS.teamPositions).doc(fixture.cameraA).update({ categoryId: fixture.cameraCategoryA });
    const deleteContext = await createContext({
      db,
      churchId: fixture.churchA,
      suffix: `delete-position-leader-${suffix}`,
      grants: scheduleCapabilities({ type: "category", id: fixture.cameraCategoryA }),
    });
    let deleteEnteredResolve;
    let deleteReleaseResolve;
    const deleteEntered = new Promise((resolve) => { deleteEnteredResolve = resolve; });
    const deleteRelease = new Promise((resolve) => { deleteReleaseResolve = resolve; });
    let deletePaused = false;
    const deleteRaceDb = {
      collection: db.collection.bind(db),
      runTransaction: (callback, options) => db.runTransaction((rawTransaction) => callback({
        get: async (reference) => {
          if (!deletePaused && reference.path === `${COLLECTIONS.teamPositions}/${fixture.cameraA}`) {
            deletePaused = true;
            deleteEnteredResolve();
            await deleteRelease;
          }
          return rawTransaction.get(reference);
        },
        update: (...args) => rawTransaction.update(...args),
        create: (...args) => rawTransaction.create(...args),
        set: (...args) => rawTransaction.set(...args),
        delete: (...args) => rawTransaction.delete(...args),
      }), options),
    };
    setServerFirestoreForTests(deleteRaceDb);
    const pendingDeleteRace = callScoped(deleteContext, fixture.scheduleA, envelope("delete-position-race", [operation(
      "assign", fixture.occurrencesA.get("offline"), fixture.cameraA, null, fixture.members.camera,
    )]));
    await deleteEntered;
    await db.collection(COLLECTIONS.teamPositions).doc(fixture.cameraA).delete();
    deleteReleaseResolve();
    const deletedDuringMutation = await pendingDeleteRace;
    setServerFirestoreForTests(db);
    assert.equal(deletedDuringMutation.statusCode, 409);
    assert.equal(deletedDuringMutation.payload.code, "RESOURCE_CHANGED");
    assert.equal(await assignmentAt(db, fixture.scheduleA, fixture.occurrencesA.get("offline"), fixture.cameraA), "");

    const unavailableDb = {
      collection: db.collection.bind(db),
      runTransaction: async () => { throw Object.assign(new Error("temporary transaction outage"), { code: "unavailable" }); },
    };
    setServerFirestoreForTests(unavailableDb);
    const unavailable = await callScoped(ownershipContext, fixture.scheduleA, envelope("lookup-unavailable", [operation(
      "assign", fixture.occurrencesA.get("offline"), fixture.cameraA, null, fixture.members.camera2,
    )]));
    setServerFirestoreForTests(db);
    assert.equal(unavailable.statusCode, 503);
    assert.equal(unavailable.payload.code, "AUTHORIZATION_UNAVAILABLE");
    assert.equal(ownershipContext.session.destroyed, false);
    assert.equal(await assignmentAt(db, fixture.scheduleA, fixture.occurrencesA.get("offline"), fixture.cameraA), "");
  });
});

test("Firestore emulator records small and larger sparse-mutation read/write measurements", { skip: !emulatorEnabled }, async () => {
  await withFirestore(async (db) => {
    const suffix = randomUUID();
    const many = Array.from({ length: 40 }, (_, index) => ({
      id: `large-${index + 1}`,
      type: "sunday",
      positionIds: [`auth003-camera-a-${suffix}`],
    }));
    const fixture = await createCoreFixture(db, suffix, { occurrencesA: many });
    const leader = await createContext({
      db,
      churchId: fixture.churchA,
      suffix: `metered-${suffix}`,
      grants: scheduleCapabilities({ type: "category", id: fixture.cameraCategoryA }),
    });
    const beforeLarge = await readSchedule(db, fixture.scheduleA);
    const largeBytes = Buffer.byteLength(JSON.stringify(beforeLarge.data()));
    const smallScheduleId = `auth003-small-schedule-${suffix}`;
    const smallOccurrence = {
      occurrenceId: `auth003-small-occurrence-${suffix}`,
      serviceId: `auth003-small-service-${suffix}`,
      serviceTypeId: fixture.sunday,
      startsAt: "2026-12-07T14:00:00.000Z",
      serviceDate: "2026-12-07",
      positionRequirements: [{ positionId: fixture.cameraA, count: 1 }],
    };
    await db.collection(COLLECTIONS.teamSchedules).doc(smallScheduleId).set({
      churchId: fixture.churchA,
      teamId: fixture.teamA,
      scheduleId: smallScheduleId,
      name: "Small",
      startDate: "2026-12-07",
      endDate: "2026-12-07",
      serviceIds: [smallOccurrence.serviceId],
      occurrences: [smallOccurrence],
      assignments: {},
      responses: {},
    });
    let categoryAuthorizationReads = 0;
    const countedDb = new Proxy(db, {
      get(target, property) {
        if (property === "runTransaction") {
          return (callback, options) => target.runTransaction((transaction) => callback({
            get: async (reference) => {
              if (reference.path?.startsWith(`${COLLECTIONS.teamCategories}/`)) {
                categoryAuthorizationReads += 1;
              }
              return transaction.get(reference);
            },
            update: (...args) => transaction.update(...args),
            create: (...args) => transaction.create(...args),
            set: (...args) => transaction.set(...args),
            delete: (...args) => transaction.delete(...args),
          }), options);
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    setServerFirestoreForTests(countedDb);
    const smallStart = Date.now();
    const small = await callScoped(leader, smallScheduleId, envelope("measure-small", [operation(
      "assign", smallOccurrence.occurrenceId, fixture.cameraA, null, fixture.members.camera,
    )]));
    setServerFirestoreForTests(db);
    const smallLatencyMs = Date.now() - smallStart;
    const multiChanges = Array.from({ length: 5 }, (_, index) => ({
      occurrenceId: fixture.occurrencesA.get(`large-${index + 1}`),
      positionSlotKey: `${fixture.cameraA}::0`,
      expectedCell: null,
      nextCell: index % 2 === 0 ? fixture.members.camera2 : fixture.members.restrictedSunday,
    }));
    const largeStart = Date.now();
    const large = await callScoped(leader, fixture.scheduleA, envelope("measure-large", [{ kind: "undo", changes: multiChanges }]));
    const largeLatencyMs = Date.now() - largeStart;
    assert.equal(small.statusCode, 200, JSON.stringify(small.payload));
    assert.equal(large.statusCode, 200, JSON.stringify(large.payload));
    assert.equal(small.payload.metrics.writesInFinalAttempt, 2);
    assert.equal(large.payload.metrics.writesInFinalAttempt, 2);
    assert.equal(categoryAuthorizationReads, 1);
    assert.ok(large.payload.metrics.readsInFinalAttempt > small.payload.metrics.readsInFinalAttempt);
    console.log(JSON.stringify({
      measurements: {
        smallScheduleBytes: Buffer.byteLength(JSON.stringify((await readSchedule(db, smallScheduleId)).data())),
        largerScheduleBytes: largeBytes,
        categoryAuthorizationReads,
        singleCell: { latencyMs: smallLatencyMs, ...small.payload.metrics },
        fiveCell: { latencyMs: largeLatencyMs, ...large.payload.metrics },
      },
    }));
  });
});
