process.env.NODE_ENV = "test";

import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { createTeamLeadershipManager } from "./teamLeadership.js";
import { createTeamLeadershipRosterService } from "./teamLeadershipRoster.js";

const emulatorEnabled = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
if (process.env.FIRESTORE_EMULATOR_REQUIRED === "true" && !emulatorEnabled) {
  throw new Error("FIRESTORE_EMULATOR_REQUIRED=true but Firestore emulator is missing.");
}

test("emulator scoped roster edits preserve global and other-category data", { skip: !emulatorEnabled }, async () => {
  const app = initializeApp({ projectId: "demo-worshipsync" }, `team-roster-${randomUUID()}`);
  const db = getFirestore(app);
  try {
    const suffix = randomUUID().replaceAll("-", "");
    const churchId = `roster_church_${suffix}`;
    const teamId = `roster_team_${suffix}`;
    const cameraCategory = `roster_camera_${suffix}`;
    const audioCategory = `roster_audio_${suffix}`;
    const cameraPosition = `roster_camera_position_${suffix}`;
    const audioPosition = `roster_audio_position_${suffix}`;
    const memberId = `roster_member_${suffix}`;
    const adminMembershipId = `roster_admin_membership_${suffix}`;
    const leaderMembershipId = `roster_leader_membership_${suffix}`;
    const teamLeaderMembershipId = `roster_team_leader_membership_${suffix}`;
    const adminUid = `roster_admin_${suffix}`;
    const leaderUid = `roster_leader_${suffix}`;
    const teamLeaderUid = `roster_team_leader_${suffix}`;
    await Promise.all([
      db.collection("churches").doc(churchId).set({ churchId, status: "active" }),
      db.collection("teams").doc(teamId).set({ teamId, churchId, status: "active", memberIds: [memberId] }),
      db.collection("teamCategories").doc(cameraCategory).set({ categoryId: cameraCategory, teamId, churchId, status: "active", name: "Camera" }),
      db.collection("teamCategories").doc(audioCategory).set({ categoryId: audioCategory, teamId, churchId, status: "active", name: "Audio" }),
      db.collection("teamPositions").doc(cameraPosition).set({ positionId: cameraPosition, teamId, categoryId: cameraCategory, churchId, status: "active", name: "Camera" }),
      db.collection("teamPositions").doc(audioPosition).set({ positionId: audioPosition, teamId, categoryId: audioCategory, churchId, status: "active", name: "Audio" }),
      db.collection("teamQualificationAreas").doc(`${cameraCategory}-area`).set({ areaId: `${cameraCategory}-area`, categoryId: cameraCategory, teamId, churchId, status: "active", name: "Camera Certification" }),
      db.collection("teamQualificationAreas").doc(`${audioCategory}-area`).set({ areaId: `${audioCategory}-area`, categoryId: audioCategory, teamId, churchId, status: "active", name: "Audio Certification" }),
      db.collection("teamRosterMembers").doc(memberId).set({
        memberId, churchId, status: "active", firstName: "Alex", lastName: "Volunteer",
        email: "private@example.test", phoneNumber: "555-0100", globalVolunteerProfile: { note: "preserve" },
        permissions: { church: "admin" },
        positionIds: [cameraPosition, audioPosition], desiredPositionIds: [cameraPosition, audioPosition],
        qualifications: [
          { qualificationId: "camera-cert", areaId: `${cameraCategory}-area`, status: "in_training" },
          { qualificationId: "camera-old", areaId: `${cameraCategory}-area`, status: "completed" },
          { qualificationId: "audio-cert", areaId: `${audioCategory}-area`, status: "completed" },
        ],
        blockoutDates: [{ startDate: "2027-02-01", endDate: "2027-02-02", notes: "private reason" }],
      }),
      db.collection("memberships").doc(adminMembershipId).set({
        membershipId: adminMembershipId, churchId, userId: adminUid, role: "admin", status: "active", permissionsRevision: 1,
      }),
      db.collection("memberships").doc(leaderMembershipId).set({
        membershipId: leaderMembershipId, churchId, userId: leaderUid, role: "member", status: "active", permissionsRevision: 1,
        authorizationState: { version: 1, source: "grant-authoritative", grantSchemaVersion: 1, migrationVersion: 1,
          updatedAt: new Date().toISOString(), updatedBy: adminUid },
        authorizationGrants: [],
      }),
      db.collection("memberships").doc(teamLeaderMembershipId).set({
        membershipId: teamLeaderMembershipId, churchId, userId: teamLeaderUid, role: "member", status: "active", permissionsRevision: 1,
        authorizationState: { version: 1, source: "grant-authoritative", grantSchemaVersion: 1, migrationVersion: 1,
          updatedAt: new Date().toISOString(), updatedBy: adminUid },
        authorizationGrants: [],
      }),
    ]);
    const leadership = createTeamLeadershipManager({ firestore: db, environment: { NODE_ENV: "test" } });
    await leadership.mutate({
      churchId, actorMembershipId: adminMembershipId, actorUid: adminUid,
      membershipId: leaderMembershipId, action: "assign", assignmentId: `camera-lead-${suffix}`,
      presetId: "category-leader", scope: { type: "category", id: cameraCategory },
      expectedPermissionRevision: 1, operationId: `assign-camera-${suffix}`,
    });
    await leadership.mutate({
      churchId, actorMembershipId: adminMembershipId, actorUid: adminUid,
      membershipId: teamLeaderMembershipId, action: "assign", assignmentId: `team-lead-${suffix}`,
      presetId: "team-leader", scope: { type: "team", id: teamId },
      expectedPermissionRevision: 1, operationId: `assign-team-${suffix}`,
    });
    let currentAuthorityChecks = 0;
    const roster = createTeamLeadershipRosterService({
      firestore: db,
      environment: { NODE_ENV: "test" },
      assertCurrentAuthority: async ({ transaction, currentMembership, membershipId }) => {
        assert.ok(transaction, "the live Firestore transaction is supplied to credential verification");
        assert.equal(currentMembership.membershipId, membershipId);
        currentAuthorityChecks += 1;
      },
    });
    const scope = { type: "category", id: cameraCategory };
    const actor = { churchId, teamId, actorUserId: leaderUid, actorMembershipId: leaderMembershipId };
    const view = await roster.getRoster({ ...actor, scope, securityContext: { test: true } });
    assert.equal(view.count, 1);
    assert.equal(view.members[0].positionIds.length, 1);
    assert.deepEqual(view.members[0].qualifications.map(({ qualificationId }) => qualificationId).sort(), ["camera-cert", "camera-old"]);
    assert.equal(JSON.stringify(view).includes("private@example.test"), false);
    assert.equal(JSON.stringify(view).includes("private reason"), false);
    assert.equal(Object.hasOwn(view.members[0], "permissions"), false);
    assert.equal(Object.hasOwn(view.members[0], "email"), false);
    assert.equal(Object.hasOwn(view.members[0], "phoneNumber"), false);
    console.log("[team-roster-read-measurements]", JSON.stringify(view.readProfile));

    const updated = await roster.updateMember({
      ...actor,
      scope,
      memberId,
      operationId: `edit-camera-${suffix}`,
      expectedScopeFingerprint: view.members[0].scopeFingerprint,
      positionIds: [cameraPosition],
      qualificationChanges: [
        { action: "upsert", qualificationId: "camera-cert", status: "completed", completedAt: "2026-10-01" },
        { action: "remove", qualificationId: "camera-old" },
      ],
      securityContext: { test: true },
    });
    assert.equal(updated.status, "committed");
    const stored = (await db.collection("teamRosterMembers").doc(memberId).get()).data();
    assert.deepEqual(stored.positionIds.sort(), [audioPosition, cameraPosition].sort());
    assert.deepEqual(stored.desiredPositionIds.sort(), [audioPosition, cameraPosition].sort());
    assert.deepEqual(stored.qualifications.map(({ qualificationId }) => qualificationId).sort(), ["audio-cert", "camera-cert"]);
    assert.equal(stored.qualifications.find(({ qualificationId }) => qualificationId === "camera-cert").status, "completed");
    assert.equal(stored.email, "private@example.test");
    assert.deepEqual(stored.globalVolunteerProfile, { note: "preserve" });
    assert.deepEqual(stored.permissions, { church: "admin" });
    const replay = await roster.updateMember({
      ...actor,
      scope,
      memberId,
      operationId: `edit-camera-${suffix}`,
      expectedScopeFingerprint: view.members[0].scopeFingerprint,
      positionIds: [cameraPosition],
      qualificationChanges: [
        { action: "upsert", qualificationId: "camera-cert", status: "completed", completedAt: "2026-10-01" },
        { action: "remove", qualificationId: "camera-old" },
      ],
      securityContext: { test: true },
    });
    assert.equal(replay.status, "already-applied");
    assert.equal(currentAuthorityChecks, 3);
    await db.collection("memberships").doc(leaderMembershipId).update({ authorizationGrants: [] });
    await assert.rejects(roster.updateMember({
      ...actor,
      scope,
      memberId,
      operationId: `edit-camera-${suffix}`,
      expectedScopeFingerprint: view.members[0].scopeFingerprint,
      positionIds: [cameraPosition],
      qualificationChanges: [
        { action: "upsert", qualificationId: "camera-cert", status: "completed", completedAt: "2026-10-01" },
        { action: "remove", qualificationId: "camera-old" },
      ],
      securityContext: { test: true },
    }), { code: "UNAUTHORIZED_OPERATION", statusCode: 403 });
    assert.equal(currentAuthorityChecks, 4);

    const teamActor = { churchId, teamId, actorUserId: teamLeaderUid, actorMembershipId: teamLeaderMembershipId };
    const teamView = await roster.getRoster({ ...teamActor, scope: { type: "team", id: teamId }, securityContext: { test: true } });
    assert.equal(teamView.count, 1);
    assert.deepEqual(teamView.members[0].positionIds.sort(), [cameraPosition, audioPosition].sort());
    const teamUpdate = await roster.updateMember({
      ...teamActor,
      memberId,
      scope: { type: "team", id: teamId },
      operationId: `edit-team-qualification-${suffix}`,
      expectedScopeFingerprint: teamView.members[0].scopeFingerprint,
      qualificationChanges: [{ action: "upsert", qualificationId: "audio-cert", areaId: `${audioCategory}-area`, status: "in_training" }],
      securityContext: { test: true },
    });
    assert.equal(teamUpdate.status, "committed");
    const afterTeamUpdate = (await db.collection("teamRosterMembers").doc(memberId).get()).data();
    assert.equal(afterTeamUpdate.qualifications.find(({ qualificationId }) => qualificationId === "audio-cert").status, "in_training");
    assert.equal(afterTeamUpdate.qualifications.find(({ qualificationId }) => qualificationId === "camera-cert").status, "completed");
    assert.equal(currentAuthorityChecks, 6);
  } finally {
    await db.terminate();
    await deleteApp(app);
  }
});
