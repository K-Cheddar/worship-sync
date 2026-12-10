process.env.NODE_ENV = "test";

import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getDatabase } from "firebase-admin/database";
import { getFirestore } from "firebase-admin/firestore";
import { evaluateCapability, AUTHORIZATION_POLICY_VERSION } from "../shared/authorization/evaluator.js";
import { resolveMembershipAuthorizationGrants } from "../shared/authorization/membershipState.js";
import { createAuthorizationOutboxWorker } from "./authorizationOutboxWorker.js";
import { buildAuthorizationOutboxEvent, buildMembershipAuthorizationRecord } from "./authorizationRevisions.js";
import { createRestrictiveAuthorizationFenceCoordinator } from "./restrictiveAuthorizationFence.js";
import {
  createTeamLeadershipManager,
  leadershipAssignmentFingerprint,
  TEAM_LEADERSHIP_PRESETS,
  TEAM_LEADERSHIP_PRESET_VERSION,
} from "./teamLeadership.js";

const emulatorEnabled = Boolean(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_DATABASE_EMULATOR_HOST);
if (process.env.FIRESTORE_EMULATOR_REQUIRED === "true" && !emulatorEnabled) {
  throw new Error("Required Firestore and RTDB emulators are not available for TEAM-002.");
}

const projectId = "demo-worshipsync";
const membership = ({ churchId, membershipId, userId, admin = false, grants = [] }) => ({
  membershipId,
  churchId,
  userId,
  role: admin ? "admin" : "member",
  status: "active",
  permissionsRevision: 1,
  authorizationState: {
    version: 1,
    source: "grant-authoritative",
    grantSchemaVersion: 1,
    migrationVersion: 1,
    updatedAt: new Date().toISOString(),
    updatedBy: userId,
  },
  authorizationGrants: admin ? [{
    id: `admin-${membershipId}`,
    capability: "church.admin",
    scope: { type: "church", id: churchId },
    status: "active",
    grantRevision: 1,
    provenance: { type: "administrator", actorId: userId },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    createdBy: userId,
    updatedBy: userId,
  }, ...grants] : grants,
});

const withFixture = async (task) => {
  const app = initializeApp({
    projectId,
    databaseURL: `https://${process.env.RTDB_NAMESPACE || "demo-worshipsync-default-rtdb"}.firebaseio.com`,
  }, `team-leadership-${randomUUID()}`);
  const db = getFirestore(app);
  const rtdb = getDatabase(app);
  try {
    await task({ db, rtdb });
  } finally {
    await db.terminate();
    await deleteApp(app);
  }
};

const row = async (db, collection, id) => {
  const snapshot = await db.collection(collection).doc(id).get();
  return snapshot.exists ? snapshot.data() : null;
};

const createManager = ({ db, rtdb, failMembershipUpdate = false, assertCurrentAuthority } = {}) => {
  const successfulTransactions = [];
  const fences = createRestrictiveAuthorizationFenceCoordinator({
    getFirestore: () => db,
    getRealtimeDatabase: () => rtdb,
    loadAuthorizationEvent: async ({ churchId, subjectId }) => {
      const snapshot = await db.collection("memberships").doc(subjectId).get();
      const current = { membershipId: subjectId, ...snapshot.data() };
      const record = buildMembershipAuthorizationRecord({ membership: current, membershipId: subjectId, churchId });
      return buildAuthorizationOutboxEvent({ kind: "membership", churchId, subjectId,
        revision: current.permissionsRevision, record, createdAt: new Date().toISOString() });
    },
  });
  const worker = createAuthorizationOutboxWorker({
    getFirestore: () => db,
    getRealtimeDatabase: () => rtdb,
    finalizeRestrictiveFence: (event) => fences.finalizeEvent(event),
  });
  const transactionBase = failMembershipUpdate ? {
    collection: db.collection.bind(db),
    runTransaction: (callback, options) => db.runTransaction((raw) => callback({
      get: raw.get.bind(raw),
      create: raw.create.bind(raw),
      set: raw.set.bind(raw),
      delete: raw.delete.bind(raw),
      update: (ref, ...args) => {
        if (ref.path.startsWith("memberships/")) throw new Error("injected membership write failure");
        return raw.update(ref, ...args);
      },
    }), options),
  } : db;
  const firestore = {
    collection: db.collection.bind(db),
    runTransaction: (callback, options) => transactionBase.runTransaction((raw) => {
      const counts = { documentReads: 0, queryOperations: 0, returnedDocuments: 0, writes: 0 };
      const transaction = {
        get: async (reference) => {
          const snapshot = await raw.get(reference);
          if (Array.isArray(snapshot?.docs)) {
            counts.queryOperations += 1;
            counts.returnedDocuments += snapshot.docs.length;
          } else {
            counts.documentReads += 1;
            counts.returnedDocuments += 1;
          }
          return snapshot;
        },
        create: (...args) => { counts.writes += 1; return raw.create(...args); },
        set: (...args) => { counts.writes += 1; return raw.set(...args); },
        update: (...args) => { counts.writes += 1; return raw.update(...args); },
        delete: (...args) => { counts.writes += 1; return raw.delete(...args); },
      };
      return Promise.resolve(callback(transaction)).then((result) => {
        successfulTransactions.push(counts);
        return result;
      });
    }, options),
  };
  const manager = createTeamLeadershipManager({
    firestore,
    restrictiveAuthorizationFences: fences,
    assertCurrentAuthority,
    dispatchOutboxBestEffort: (eventId) => worker.processEvent(eventId),
    environment: { NODE_ENV: "test" },
  });
  return { manager, fences, successfulTransactions };
};

const evaluate = ({ grants, churchId, capability, scope, directory }) => evaluateCapability({
  principal: {
    type: "human", authenticated: true, credentialActive: true, churchId,
    userId: "leader-user", membership: { churchId, active: true }, grants,
  },
  churchId,
  capability,
  resource: { churchId, scope },
  ownership: directory,
  now: Date.now(),
});

test("emulator leadership assignments stay scoped, additive, revision-bound and fenced", { skip: !emulatorEnabled }, async () => {
  await withFixture(async ({ db, rtdb }) => {
    const suffix = randomUUID().replaceAll("-", "");
    const churchId = `lead_church_${suffix}`;
    const actorId = `${churchId}_admin`;
    const leaderId = `${churchId}_leader`;
    const otherLeaderId = `${churchId}_other`;
    const nonAdminId = `${churchId}_nonadmin`;
    const foreignMembershipId = `${churchId}_foreign`;
    const foreignChurchId = `lead_foreign_church_${suffix}`;
    const teamA = `lead_team_a_${suffix}`;
    const teamB = `lead_team_b_${suffix}`;
    const camera = `lead_camera_${suffix}`;
    const audio = `lead_audio_${suffix}`;
    const cameraPosition = `lead_camera_position_${suffix}`;
    const audioPosition = `lead_audio_position_${suffix}`;
    await Promise.all([
      db.collection("churches").doc(churchId).set({ churchId, name: "Leadership test", status: "active" }),
      db.collection("churches").doc(foreignChurchId).set({ churchId: foreignChurchId, status: "active" }),
      db.collection("teams").doc(teamA).set({ teamId: teamA, churchId, status: "active" }),
      db.collection("teams").doc(teamB).set({ teamId: teamB, churchId, status: "active" }),
      db.collection("teamCategories").doc(camera).set({ categoryId: camera, teamId: teamA, churchId, name: "Camera", status: "active" }),
      db.collection("teamCategories").doc(audio).set({ categoryId: audio, teamId: teamA, churchId, name: "Audio", status: "active" }),
      db.collection("teamPositions").doc(cameraPosition).set({ positionId: cameraPosition, teamId: teamA, categoryId: camera, churchId, status: "active" }),
      db.collection("teamPositions").doc(audioPosition).set({ positionId: audioPosition, teamId: teamA, categoryId: audio, churchId, status: "active" }),
    ]);
    const audioView = {
      id: `independent-audio-view-${suffix}`, capability: "teams.schedule.viewPublished",
      scope: { type: "category", id: audio }, status: "active", grantRevision: 1,
      provenance: { type: "administrator", actorId: "seed-admin" },
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), createdBy: "seed-admin", updatedBy: "seed-admin",
    };
    await Promise.all([
      db.collection("memberships").doc(actorId).set(membership({ churchId, membershipId: actorId, userId: "admin-user", admin: true })),
      db.collection("memberships").doc(leaderId).set(membership({ churchId, membershipId: leaderId, userId: "leader-user", grants: [audioView] })),
      db.collection("memberships").doc(otherLeaderId).set(membership({ churchId, membershipId: otherLeaderId, userId: "other-user" })),
      db.collection("memberships").doc(nonAdminId).set(membership({ churchId, membershipId: nonAdminId, userId: "nonadmin-user" })),
      db.collection("memberships").doc(foreignMembershipId).set(membership({ churchId: foreignChurchId, membershipId: foreignMembershipId, userId: "foreign-user" })),
    ]);
    const { manager, successfulTransactions } = createManager({ db, rtdb });
    const actor = { churchId, actorMembershipId: actorId, actorUid: "admin-user" };
    const first = await manager.mutate({ ...actor, action: "assign", membershipId: leaderId, assignmentId: `camera-lead-${suffix}`, presetId: "category-leader", scope: { type: "category", id: camera }, expectedPermissionRevision: 1, operationId: `op-camera-${suffix}` });
    assert.equal(first.status, "committed");
    assert.equal(first.grantCount, TEAM_LEADERSHIP_PRESETS.category.capabilities.length);
    let leader = await row(db, "memberships", leaderId);
    assert.equal(leader.permissionsRevision, 2);
    const assignmentMeasurements = successfulTransactions.at(-1);
    const cameraGrants = leader.authorizationGrants.filter((grant) => grant.provenance?.reference === first.assignmentId && grant.status === "active");
    assert.equal(cameraGrants.length, TEAM_LEADERSHIP_PRESETS.category.capabilities.length);
    assert.ok(cameraGrants.every((grant) => grant.provenance.field === "category-leader" && grant.provenance.version === TEAM_LEADERSHIP_PRESET_VERSION));
    const state = resolveMembershipAuthorizationGrants({ membership: leader });
    assert.equal(state.source, "grant-authoritative");
    const directory = {
      churches: { [churchId]: { churchId, status: "active" } },
      teams: { [teamA]: { teamId: teamA, churchId, status: "active" }, [teamB]: { teamId: teamB, churchId, status: "active" } },
      categories: { [camera]: { categoryId: camera, teamId: teamA, churchId, name: "Camera 2", status: "active" }, [audio]: { categoryId: audio, teamId: teamA, churchId, status: "active" } },
      positions: {
        [cameraPosition]: { positionId: cameraPosition, teamId: teamA, categoryId: camera, churchId, status: "active" },
        [audioPosition]: { positionId: audioPosition, teamId: teamA, categoryId: audio, churchId, status: "active" },
      },
      serviceTypes: {},
    };
    assert.equal(evaluate({ grants: state.grants, churchId, capability: "teams.schedule.assignments.edit", scope: { type: "position", id: cameraPosition }, directory }).status, "allow");
    assert.equal(evaluate({ grants: state.grants, churchId, capability: "teams.schedule.assignments.edit", scope: { type: "position", id: audioPosition }, directory }).status, "deny");
    assert.equal(evaluate({ grants: state.grants, churchId, capability: "teams.schedule.publish", scope: { type: "team", id: teamA }, directory }).status, "deny");
    assert.equal(evaluate({ grants: state.grants, churchId, capability: "teams.schedule.viewPublished", scope: { type: "position", id: audioPosition }, directory }).status, "allow");
    assert.equal(evaluate({ grants: state.grants, churchId, capability: "teams.schedule.assignments.edit", scope: { type: "position", id: audioPosition }, directory }).status, "deny");
    assert.equal(evaluate({ grants: state.grants, churchId, capability: "services.plan.edit", scope: { type: "team", id: teamA }, directory }).status, "deny");
    assert.equal(evaluate({ grants: state.grants, churchId, capability: "church.memberships.manage", scope: { type: "church", id: churchId }, directory }).status, "deny");

    const otherScope = await manager.mutate({ ...actor, action: "assign", membershipId: leaderId, assignmentId: `camera-position-${suffix}`, presetId: "position-leader", scope: { type: "position", id: cameraPosition }, expectedPermissionRevision: 2, operationId: `op-position-${suffix}` });
    assert.equal(otherScope.status, "committed");
    const secondLeader = await manager.mutate({ ...actor, action: "assign", membershipId: otherLeaderId, assignmentId: `camera-co-lead-${suffix}`, presetId: "category-leader", scope: { type: "category", id: camera }, expectedPermissionRevision: 1, operationId: `op-co-lead-${suffix}` });
    assert.equal(secondLeader.status, "committed");
    await assert.rejects(manager.mutate({ ...actor, action: "assign", membershipId: foreignMembershipId,
      assignmentId: `cross-church-${suffix}`, presetId: "category-leader", scope: { type: "category", id: camera },
      expectedPermissionRevision: 1, operationId: `op-cross-church-${suffix}` }),
    { statusCode: 409, code: "AUTHORIZATION_CONFLICT" });

    const listed = await manager.listAssignments({ ...actor, membershipId: leaderId });
    assert.equal(listed.assignments.length, 2);
    assert.ok(listed.effectiveAccess.some((entry) => entry.capability === "teams.schedule.assignments.edit" && entry.scope.id === camera));
    const staleAttempt = await assert.rejects(manager.mutate({ ...actor, action: "assign", membershipId: leaderId, assignmentId: `stale-${suffix}`, presetId: "category-leader", scope: { type: "category", id: audio }, expectedPermissionRevision: 2, operationId: `op-stale-${suffix}` }), { statusCode: 409, code: "AUTHORIZATION_CONFLICT" });
    void staleAttempt;
    await assert.rejects(manager.mutate({ ...actor, actorMembershipId: nonAdminId, actorUid: "nonadmin-user", action: "assign", membershipId: leaderId, assignmentId: `nonadmin-${suffix}`, presetId: "team-leader", scope: { type: "team", id: teamA }, expectedPermissionRevision: 3, operationId: `op-nonadmin-${suffix}` }), { statusCode: 403, code: "ADMIN_REQUIRED" });

    await db.collection("teamCategories").doc(camera).update({ name: "Cameras renamed", order: 4 });
    await db.collection("teamPositions").doc(cameraPosition).update({ name: "Camera 1" });
    assert.equal(evaluate({ grants: state.grants, churchId, capability: "teams.schedule.assignments.edit", scope: { type: "position", id: cameraPosition }, directory }).status, "allow");
    const moveCategory = await db.collection("teamPositions").doc(cameraPosition).update({ categoryId: audio });
    void moveCategory;
    directory.positions[cameraPosition].categoryId = audio;
    assert.equal(evaluate({ grants: state.grants, churchId, capability: "teams.schedule.assignments.edit", scope: { type: "position", id: cameraPosition }, directory }).status, "deny");
    await db.collection("teamPositions").doc(cameraPosition).update({ teamId: teamB, categoryId: null });
    directory.positions[cameraPosition] = { ...directory.positions[cameraPosition], teamId: teamB, categoryId: null };
    const movedLeader = await row(db, "memberships", leaderId);
    const positionGrants = movedLeader.authorizationGrants.filter((grant) => grant.provenance?.reference === otherScope.assignmentId && grant.status === "active");
    assert.equal(evaluate({ grants: positionGrants, churchId, capability: "teams.schedule.assignments.edit", scope: { type: "position", id: cameraPosition }, directory }).status, "deny");

    const archivedCategoryId = `lead_archived_category_${suffix}`;
    await db.collection("teamCategories").doc(archivedCategoryId).set({ categoryId: archivedCategoryId, teamId: teamA, churchId, status: "archived", archivedAt: new Date().toISOString() });
    await assert.rejects(manager.mutate({ ...actor, action: "assign", membershipId: otherLeaderId,
      assignmentId: `archived-scope-${suffix}`, presetId: "category-leader", scope: { type: "category", id: archivedCategoryId },
      expectedPermissionRevision: 2, operationId: `op-archived-${suffix}` }),
    { statusCode: 409, code: "AUTHORIZATION_CONFLICT" });
    directory.categories[camera].status = "archived";
    directory.categories[camera].archivedAt = new Date().toISOString();
    assert.equal(evaluate({ grants: cameraGrants, churchId, capability: "teams.qualifications.manage", scope: { type: "category", id: camera }, directory }).status, "deny");

    const adminTeamLeader = await manager.mutate({ ...actor, action: "assign", membershipId: otherLeaderId, assignmentId: `team-lead-${suffix}`, presetId: "team-leader", scope: { type: "team", id: teamA }, expectedPermissionRevision: 2, operationId: `op-team-${suffix}` });
    assert.equal(adminTeamLeader.grantCount, TEAM_LEADERSHIP_PRESETS.team.capabilities.length);
    assert.equal(evaluate({ grants: (await row(db, "memberships", otherLeaderId)).authorizationGrants, churchId, capability: "teams.schedule.publish", scope: { type: "team", id: teamA }, directory }).status, "allow");
    assert.equal(evaluate({ grants: (await row(db, "memberships", otherLeaderId)).authorizationGrants, churchId, capability: "teams.schedule.publish", scope: { type: "team", id: teamB }, directory }).status, "deny");
    console.log("[team-leadership-measurements]", JSON.stringify({
      categoryGrantCount: TEAM_LEADERSHIP_PRESETS.category.capabilities.length,
      teamGrantCount: TEAM_LEADERSHIP_PRESETS.team.capabilities.length,
      membershipBytesAfterCategoryAssignment: Buffer.byteLength(JSON.stringify(leader), "utf8"),
      assignmentTransaction: assignmentMeasurements,
    }));
  });
});

test("emulator overlapping removal keeps independent authority and operation retries are idempotent", { skip: !emulatorEnabled }, async () => {
  await withFixture(async ({ db, rtdb }) => {
    const suffix = randomUUID().replaceAll("-", "");
    const churchId = `lead_overlap_${suffix}`;
    const actorId = `${churchId}_admin`;
    const leaderId = `${churchId}_leader`;
    const teamId = `lead_team_${suffix}`;
    const categoryId = `lead_category_${suffix}`;
    const positionId = `lead_position_${suffix}`;
    await Promise.all([
      db.collection("churches").doc(churchId).set({ churchId, status: "active" }),
      db.collection("teams").doc(teamId).set({ teamId, churchId, status: "active" }),
      db.collection("teamCategories").doc(categoryId).set({ categoryId, teamId, churchId, status: "active" }),
      db.collection("teamPositions").doc(positionId).set({ positionId, categoryId, teamId, churchId, status: "active" }),
      db.collection("memberships").doc(actorId).set(membership({ churchId, membershipId: actorId, userId: "admin", admin: true })),
      db.collection("memberships").doc(leaderId).set(membership({ churchId, membershipId: leaderId, userId: "leader" })),
    ]);
    const { manager, successfulTransactions } = createManager({ db, rtdb });
    const actor = { churchId, actorMembershipId: actorId, actorUid: "admin" };
    const categoryGrant = await manager.mutate({ ...actor, action: "assign", membershipId: leaderId, assignmentId: "camera", presetId: "category-leader", scope: { type: "category", id: categoryId }, expectedPermissionRevision: 1, operationId: "assign-camera" });
    const positionGrant = await manager.mutate({ ...actor, action: "assign", membershipId: leaderId, assignmentId: "camera-position", presetId: "position-leader", scope: { type: "position", id: positionId }, expectedPermissionRevision: 2, operationId: "assign-camera-position" });
    const positionDirectory = {
      churches: { [churchId]: { churchId, status: "active" } },
      teams: { [teamId]: { teamId, churchId, status: "active" } },
      categories: { [categoryId]: { categoryId, teamId, churchId, status: "active" } },
      positions: { [positionId]: { positionId, teamId, categoryId, churchId, status: "active" } },
      serviceTypes: {},
    };
    const positionOnlyGrants = (await row(db, "memberships", leaderId)).authorizationGrants.filter((grant) =>
      grant.provenance?.reference === positionGrant.assignmentId && grant.status === "active");
    assert.equal(evaluate({ grants: positionOnlyGrants, churchId, capability: "teams.schedule.assignments.edit",
      scope: { type: "position", id: positionId }, directory: positionDirectory }).status, "allow");
    await db.collection("teamPositions").doc(positionId).update({ status: "archived", archivedAt: new Date().toISOString() });
    positionDirectory.positions[positionId].status = "archived";
    positionDirectory.positions[positionId].archivedAt = new Date().toISOString();
    assert.equal(evaluate({ grants: positionOnlyGrants, churchId, capability: "teams.schedule.assignments.edit",
      scope: { type: "position", id: positionId }, directory: positionDirectory }).status, "deny");
    const duplicate = await manager.mutate({ ...actor, action: "assign", membershipId: leaderId, assignmentId: "camera-position", presetId: "position-leader", scope: { type: "position", id: positionId }, expectedPermissionRevision: 2, operationId: "assign-camera-position" });
    assert.equal(duplicate.status, "already-applied");
    let current = await row(db, "memberships", leaderId);
    const currentGroup = current.authorizationGrants.filter((grant) => grant.provenance?.reference === categoryGrant.assignmentId && grant.status === "active");
    const removed = await manager.mutate({ ...actor, action: "remove", membershipId: leaderId, assignmentId: categoryGrant.assignmentId, expectedPermissionRevision: 3, expectedAssignmentFingerprint: leadershipAssignmentFingerprint(currentGroup), operationId: "remove-camera" });
    assert.equal(removed.status, "committed");
    const removalMeasurements = successfulTransactions.at(-1);
    current = await row(db, "memberships", leaderId);
    assert.equal(current.authorizationGrants.filter((grant) => grant.provenance?.reference === categoryGrant.assignmentId && grant.status === "active").length, 0);
    assert.equal(current.authorizationGrants.filter((grant) => grant.provenance?.reference === positionGrant.assignmentId && grant.status === "active").length, TEAM_LEADERSHIP_PRESETS.position.capabilities.length);
    const fence = await rtdb.ref(`authorization/restrictiveFences/membership/${leaderId}`).get();
    assert.equal(fence.val(), null, "successful outbox delivery clears the temporary revoke fence");
    assert.ok(current.authorizationGrants.filter((grant) => grant.provenance?.reference === categoryGrant.assignmentId).every((grant) => grant.status === "revoked"));
    const positionGroup = current.authorizationGrants.filter((grant) => grant.provenance?.reference === positionGrant.assignmentId && grant.status === "active");
    const removedPosition = await manager.mutate({ ...actor, action: "remove", membershipId: leaderId,
      assignmentId: positionGrant.assignmentId, expectedPermissionRevision: 4,
      expectedAssignmentFingerprint: leadershipAssignmentFingerprint(positionGroup), operationId: "remove-camera-position" });
    assert.equal(removedPosition.status, "committed");
    current = await row(db, "memberships", leaderId);
    assert.equal(current.authorizationGrants.filter((grant) => grant.provenance?.reference === positionGrant.assignmentId && grant.status === "active").length, 0);
    const remaining = resolveMembershipAuthorizationGrants({ membership: current });
    const directory = {
      churches: { [churchId]: { churchId, status: "active" } },
      teams: { [teamId]: { teamId, churchId, status: "active" } },
      categories: { [categoryId]: { categoryId, teamId, churchId, status: "active" } },
      positions: { [positionId]: { positionId, teamId, categoryId, churchId, status: "active" } },
      serviceTypes: {},
    };
    assert.equal(evaluate({ grants: remaining.grants, churchId, capability: "teams.schedule.assignments.edit", scope: { type: "position", id: positionId }, directory }).status, "deny");
    console.log("[team-leadership-removal-measurements]", JSON.stringify(removalMeasurements));
  });
});

test("emulator concurrent edits conflict and a failed grouped write leaves no partial grant set", { skip: !emulatorEnabled }, async () => {
  await withFixture(async ({ db, rtdb }) => {
    const suffix = randomUUID().replaceAll("-", "");
    const churchId = `lead_race_${suffix}`;
    const actorId = `${churchId}_admin`;
    const leaderId = `${churchId}_leader`;
    const teamId = `lead_team_${suffix}`;
    const categoryId = `lead_category_${suffix}`;
    await Promise.all([
      db.collection("churches").doc(churchId).set({ churchId, status: "active" }),
      db.collection("teams").doc(teamId).set({ teamId, churchId, status: "active" }),
      db.collection("teamCategories").doc(categoryId).set({ categoryId, teamId, churchId, status: "active" }),
      db.collection("memberships").doc(actorId).set(membership({ churchId, membershipId: actorId, userId: "admin", admin: true })),
      db.collection("memberships").doc(leaderId).set(membership({ churchId, membershipId: leaderId, userId: "leader" })),
    ]);
    const { manager, successfulTransactions } = createManager({ db, rtdb });
    const actor = { churchId, actorMembershipId: actorId, actorUid: "admin" };
    const concurrent = await Promise.allSettled(["first", "second"].map((label) => manager.mutate({
      ...actor, action: "assign", membershipId: leaderId, assignmentId: label, presetId: "team-leader",
      scope: { type: "team", id: teamId }, expectedPermissionRevision: 1, operationId: `op-${label}`,
    })));
    assert.equal(concurrent.filter((result) => result.status === "fulfilled").length, 1);
    const rejected = concurrent.find((result) => result.status === "rejected");
    assert.equal(rejected.reason.code, "AUTHORIZATION_CONFLICT");
    const committed = await row(db, "memberships", leaderId);
    assert.equal(committed.permissionsRevision, 2);
    assert.equal(committed.authorizationGrants.filter((grant) => grant.provenance?.type === "leadership-preset" && grant.status === "active").length, TEAM_LEADERSHIP_PRESETS.team.capabilities.length);

    const failedManager = createManager({ db, rtdb, failMembershipUpdate: true }).manager;
    const beforeEvents = (await db.collection("securityEvents").where("churchId", "==", churchId).get()).size;
    await assert.rejects(failedManager.mutate({
      ...actor, action: "assign", membershipId: leaderId, assignmentId: "failure", presetId: "category-leader",
      scope: { type: "category", id: categoryId }, expectedPermissionRevision: 2, operationId: "op-failure",
    }), { message: "injected membership write failure" });
    const afterFailure = await row(db, "memberships", leaderId);
    assert.equal(afterFailure.permissionsRevision, 2);
    assert.equal(afterFailure.authorizationGrants.length, committed.authorizationGrants.length);
    assert.equal((await db.collection("securityEvents").where("churchId", "==", churchId).get()).size, beforeEvents);
  });
});

test("TEAM-002 policy version and presets preserve independent service and notification boundaries", () => {
  assert.equal(AUTHORIZATION_POLICY_VERSION, "auth-001.3");
  assert.equal(TEAM_LEADERSHIP_PRESETS.team.capabilities.includes("teams.schedule.publish"), true);
  for (const preset of Object.values(TEAM_LEADERSHIP_PRESETS)) {
    assert.equal(preset.capabilities.includes("teams.replacements.invite"), false);
  }
  for (const preset of [TEAM_LEADERSHIP_PRESETS.category, TEAM_LEADERSHIP_PRESETS.position]) {
    assert.equal(preset.capabilities.includes("teams.schedule.publish"), false);
    assert.equal(preset.capabilities.some((capability) => capability.startsWith("services.")), false);
    assert.equal(preset.capabilities.some((capability) => capability.startsWith("church.")), false);
    assert.equal(preset.capabilities.some((capability) => capability.startsWith("notifications.")), false);
  }
  assert.equal(TEAM_LEADERSHIP_PRESETS.category.capabilities.includes("teams.categories.manage"), false);
  assert.equal(TEAM_LEADERSHIP_PRESETS.position.capabilities.includes("teams.positions.manage"), false);
});

test("leadership assignment reads and writes recheck the current administrator authority", { skip: !emulatorEnabled }, async () => {
  await withFixture(async ({ db, rtdb }) => {
    const suffix = randomUUID().replaceAll("-", "");
    const churchId = `lead_admin_check_church_${suffix}`;
    const actorMembershipId = `lead_admin_check_admin_${suffix}`;
    const targetMembershipId = `lead_admin_check_target_${suffix}`;
    const actorUid = `lead_admin_check_user_${suffix}`;
    await Promise.all([
      db.collection("churches").doc(churchId).set({ churchId, status: "active" }),
      db.collection("memberships").doc(actorMembershipId).set(membership({ churchId, membershipId: actorMembershipId, userId: actorUid, admin: true })),
      db.collection("memberships").doc(targetMembershipId).set(membership({ churchId, membershipId: targetMembershipId, userId: `target_${suffix}` })),
    ]);
    let authorityChecks = 0;
    const manager = createManager({ db, rtdb, assertCurrentAuthority: async ({ transaction, currentMembership, churchId: checkedChurchId, userId, membershipId }) => {
      assert.ok(transaction, "credential verification must share the Firestore transaction");
      assert.equal(checkedChurchId, churchId);
      assert.equal(currentMembership.status, "active");
      assert.equal(userId, actorUid);
      assert.equal(membershipId, actorMembershipId);
      authorityChecks += 1;
    } }).manager;
    const securityContext = { req: { session: true }, session: { authorizationScope: true } };
    const listed = await manager.listAssignments({ churchId, membershipId: targetMembershipId, actorMembershipId,
      actorUid, securityContext });
    assert.deepEqual(listed.assignments, []);
    await assert.rejects(manager.mutate({ churchId, membershipId: targetMembershipId, actorMembershipId, actorUid, securityContext,
      action: "assign", assignmentId: `check_assignment_${suffix}`, presetId: "team-leader",
      scope: { type: "team", id: `team_${suffix}` }, expectedPermissionRevision: 1,
      operationId: `check_operation_${suffix}` }), { code: "AUTHORIZATION_CONFLICT", statusCode: 409 });
    assert.equal(authorityChecks, 2);
  });
});

test("leadership directory reads one church membership query and returns only eligible revisions and assignments", { skip: !emulatorEnabled }, async () => {
  await withFixture(async ({ db, rtdb }) => {
    const suffix = randomUUID().replaceAll("-", "");
    const churchId = `lead_directory_church_${suffix}`;
    const actorMembershipId = `${churchId}_admin`;
    const leaderMembershipId = `${churchId}_leader`;
    const legacyMembershipId = `${churchId}_legacy`;
    const teamId = `lead_directory_team_${suffix}`;
    const categoryId = `lead_directory_category_${suffix}`;
    const actorUid = `lead_directory_admin_user_${suffix}`;
    await Promise.all([
      db.collection("churches").doc(churchId).set({ churchId, status: "active" }),
      db.collection("teams").doc(teamId).set({ teamId, churchId, status: "active" }),
      db.collection("teamCategories").doc(categoryId).set({ categoryId, teamId, churchId, status: "active" }),
      db.collection("memberships").doc(actorMembershipId).set(membership({ churchId, membershipId: actorMembershipId, userId: actorUid, admin: true })),
      db.collection("memberships").doc(leaderMembershipId).set(membership({ churchId, membershipId: leaderMembershipId, userId: `leader_${suffix}` })),
      db.collection("memberships").doc(legacyMembershipId).set({ membershipId: legacyMembershipId, churchId, userId: `legacy_${suffix}`, status: "active" }),
      db.collection("memberships").doc(`${churchId}_removed`).set(membership({ churchId, membershipId: `${churchId}_removed`, userId: `removed_${suffix}` })).then(() =>
        db.collection("memberships").doc(`${churchId}_removed`).update({ status: "removed" })),
    ]);
    const { manager, successfulTransactions } = createManager({ db, rtdb });
    const actor = { churchId, actorMembershipId, actorUid };
    const assignment = await manager.mutate({
      ...actor,
      action: "assign",
      membershipId: leaderMembershipId,
      assignmentId: `directory_category_${suffix}`,
      presetId: "category-leader",
      scope: { type: "category", id: categoryId },
      expectedPermissionRevision: 1,
      operationId: `directory_assign_${suffix}`,
    });
    const directory = await manager.listAssignmentDirectory(actor);
    assert.equal(directory.churchId, churchId);
    assert.deepEqual(Object.keys(directory).sort(), ["assignments", "churchId", "eligibleMemberships"]);
    assert.deepEqual(directory.eligibleMemberships.map(({ membershipId }) => membershipId).sort(), [actorMembershipId, leaderMembershipId].sort());
    assert.equal(directory.assignments.length, 1);
    assert.deepEqual(directory.assignments[0], {
      membershipId: leaderMembershipId,
      permissionsRevision: 2,
      assignmentId: assignment.assignmentId,
      presetId: "category-leader",
      presetVersion: TEAM_LEADERSHIP_PRESET_VERSION,
      scope: { type: "category", id: categoryId },
      assignmentFingerprint: assignment.assignmentFingerprint,
      grantCount: TEAM_LEADERSHIP_PRESETS.category.capabilities.length,
    });
    assert.deepEqual(successfulTransactions.at(-1), {
      documentReads: 2,
      queryOperations: 1,
      returnedDocuments: 6,
      writes: 0,
    });
    assert.equal("userId" in directory.eligibleMemberships[0], false);
    assert.equal("email" in directory.assignments[0], false);
  });
});
