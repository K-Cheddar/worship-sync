process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
process.env.FIREBASE_PROJECT_ID = "";
process.env.FIREBASE_CLIENT_EMAIL = "";
process.env.FIREBASE_PRIVATE_KEY = "";
process.env.RESEND_API_KEY = "";
process.env.NODE_ENV = "test";

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getDatabase } from "firebase-admin/database";
import { getFirestore } from "firebase-admin/firestore";
import { createAuthorizationGrantMigration } from "./authorizationGrantMigration.js";
import { createMembershipGrantLifecycle } from "./authorizationGrantLifecycle.js";
import { createRestrictiveAuthorizationFenceCoordinator } from "./restrictiveAuthorizationFence.js";
import { createAuthorizationOutboxWorker } from "./authorizationOutboxWorker.js";
import { buildMembershipAuthorizationRecord, buildAuthorizationOutboxEvent } from "./authorizationRevisions.js";

const emulatorEnabled = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
if (process.env.FIRESTORE_EMULATOR_REQUIRED === "true" && !emulatorEnabled) {
  throw new Error("FIRESTORE_EMULATOR_REQUIRED=true but FIRESTORE_EMULATOR_HOST is missing.");
}
const projectId = "demo-worshipsync";
const auth = await import("../authService.js");

const withFirestore = async (task, { realtime = false } = {}) => {
  const app = initializeApp({
    projectId,
    ...(realtime ? { databaseURL: `https://${process.env.RTDB_NAMESPACE || "demo-worshipsync-default-rtdb"}.firebaseio.com` } : {}),
  }, `auth004-${randomUUID()}`);
  const db = getFirestore(app);
  const rtdb = realtime ? getDatabase(app) : null;
  try {
    await task({ db, rtdb, app });
  } finally {
    await db.terminate();
    await deleteApp(app);
  }
};

const churchRow = (churchId) => ({ churchId, status: "active", name: "AUTH-004 emulator church" });
const baseMembership = (churchId, membershipId, values = {}) => ({
  membershipId,
  churchId,
  userId: `user-${membershipId}`,
  role: "member",
  status: "active",
  controllerAccess: "none",
  permissions: { teams: "none", services: "none", teamScopes: {} },
  permissionsRevision: 1,
  ...values,
});
const teamRow = (churchId, teamId, values = {}) => ({ teamId, churchId, status: "active", ...values });
const adminGrant = (churchId, actorUid, id = "church-admin") => ({
  id,
  capability: "church.admin",
  scope: { type: "church", id: churchId },
  status: "active",
  grantRevision: 1,
  provenance: { type: "administrator", actorId: actorUid },
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  createdBy: actorUid,
  updatedBy: actorUid,
});
const membershipState = (source, updatedBy = "auth004-test") => source === "grant-authoritative"
  ? { version: 1, source, grantSchemaVersion: 1, migrationVersion: 1, updatedAt: "2026-12-01T00:00:00.000Z", updatedBy }
  : { version: 1, source };
const transactionView = (transaction, {
  get = (ref) => transaction.get(ref),
  create = (ref, value) => transaction.create(ref, value),
  set = transaction.set.bind(transaction),
  update = transaction.update.bind(transaction),
  delete: remove = transaction.delete.bind(transaction),
} = {}) => ({ get, create, set, update, delete: remove });

const instrumentTransactionOperations = (firestore) => {
  let totals = { readOperations: 0, readDocuments: 0, writeOperations: 0 };
  return {
    firestore: {
      collection: firestore.collection.bind(firestore),
      runTransaction: (callback, options) => firestore.runTransaction((transaction) => callback(transactionView(transaction, {
        get: async (ref) => {
          const snapshot = await transaction.get(ref);
          totals.readOperations += 1;
          totals.readDocuments += Array.isArray(snapshot.docs) ? snapshot.size : 1;
          return snapshot;
        },
        create: (ref, value) => { totals.writeOperations += 1; return transaction.create(ref, value); },
        set: (...args) => { totals.writeOperations += 1; return transaction.set(...args); },
        update: (...args) => { totals.writeOperations += 1; return transaction.update(...args); },
        delete: (...args) => { totals.writeOperations += 1; return transaction.delete(...args); },
      })), options),
    },
    takeMetrics: () => {
      const result = totals;
      totals = { readOperations: 0, readDocuments: 0, writeOperations: 0 };
      return result;
    },
  };
};

test("Firestore dry-run reports explicit mappings and performs zero writes", { skip: !emulatorEnabled }, async () => {
  await withFirestore(async ({ db }) => {
    const churchId = `auth004_dry_${randomUUID().replaceAll("-", "")}`;
    const membershipId = `${churchId}_member`;
    await db.collection("churches").doc(churchId).set(churchRow(churchId));
    await db.collection("teams").doc("camera").set(teamRow(churchId, "camera"));
    await db.collection("memberships").doc(membershipId).set(baseMembership(churchId, membershipId, {
      permissions: { teams: "edit", services: "none", teamScopes: {} },
    }));
    // Random church IDs isolate this fixture in the disposable emulator.

    const migration = createAuthorizationGrantMigration({ firestore: db });
    const report = await migration.run({ churchId, dryRun: true });
    const after = await db.collection("memberships").doc(membershipId).get();
    assert.equal(report.membershipsEligible, 1);
    assert.ok(report.proposedGrantCountsByFamily.teams > 0);
    assert.equal(report.actualOperations.firestoreWrites, 0);
    assert.equal(after.get("authorizationState"), undefined);
    assert.equal((await db.collection("securityEvents").where("churchId", "==", churchId).get()).size, 0);
    assert.equal((await db.collection("authorizationOutbox").where("churchId", "==", churchId).get()).size, 0);
  });
});

test("Firestore migration prepares mapped grants, reports unsafe scopes, and leaves inactive and pending records untouched", { skip: !emulatorEnabled }, async (t) => {
  await withFirestore(async ({ db }) => {
    const churchId = `auth004_matrix_${randomUUID().replaceAll("-", "")}`;
    const foreignChurch = `${churchId}_foreign`;
    await Promise.all([
      db.collection("churches").doc(churchId).set(churchRow(churchId)),
      db.collection("churches").doc(foreignChurch).set(churchRow(foreignChurch)),
      db.collection("teams").doc("auth004_team_a").set(teamRow(churchId, "auth004_team_a")),
      db.collection("teams").doc("auth004_team_b").set(teamRow(churchId, "auth004_team_b")),
      db.collection("teams").doc("auth004_archived").set(teamRow(churchId, "auth004_archived", { status: "archived" })),
      db.collection("teams").doc("auth004_foreign").set(teamRow(foreignChurch, "auth004_foreign")),
      db.collection("teamCategories").doc("auth004_foreign_category").set({ categoryId: "auth004_foreign_category", churchId: foreignChurch, teamId: "auth004_foreign", status: "active" }),
      db.collection("scheduleMutationPrototypeServiceTypes").doc("auth004_sunday").set({ serviceTypeId: "auth004_sunday", churchId, status: "active" }),
    ]);
    const members = {
      admin: baseMembership(churchId, `${churchId}_admin`, { role: "admin" }),
      ordinary: baseMembership(churchId, `${churchId}_ordinary`),
      globalEdit: baseMembership(churchId, `${churchId}_global-edit`, { permissions: { teams: "edit", services: "none", teamScopes: {} } }),
      globalView: baseMembership(churchId, `${churchId}_global-view`, { permissions: { teams: "view", services: "none", teamScopes: {} } }),
      teamEdit: baseMembership(churchId, `${churchId}_team-edit`, { permissions: { teams: "none", services: "none", teamScopes: { auth004_team_a: "edit" } } }),
      teamView: baseMembership(churchId, `${churchId}_team-view`, { permissions: { teams: "none", services: "none", teamScopes: { auth004_team_b: "view" } } }),
      services: baseMembership(churchId, `${churchId}_services`, { permissions: { teams: "none", services: "view", teamScopes: {} } }),
      music: baseMembership(churchId, `${churchId}_music`, { controllerAccess: "music" }),
      board: baseMembership(churchId, `${churchId}_board`, { permissions: { teams: "none", services: "none", teamScopes: {}, boards: { moderate: true } } }),
      validExplicit: baseMembership(churchId, `${churchId}_valid-explicit`, { authorizationGrants: [{
        id: "independent-service-view", capability: "services.plan.view", scope: { type: "church", id: churchId },
        status: "active", grantRevision: 2, provenance: { type: "administrator", actorId: "seed-admin" },
        createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-02T00:00:00.000Z",
        createdBy: "seed-admin", updatedBy: "seed-admin",
      }] }),
      missingScope: baseMembership(churchId, `${churchId}_missing-scope`, { permissions: { teams: "none", services: "none", teamScopes: { auth004_missing: "edit" } } }),
      archivedScope: baseMembership(churchId, `${churchId}_archived-scope`, { permissions: { teams: "none", services: "none", teamScopes: { auth004_archived: "edit" } } }),
      foreignScope: baseMembership(churchId, `${churchId}_foreign-scope`, { authorizationGrants: [{
        id: "foreign-category-view", capability: "teams.view", scope: { type: "category", id: "auth004_foreign_category" },
        status: "active", grantRevision: 1, provenance: { type: "administrator", actorId: "seed-admin" },
        createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", createdBy: "seed-admin", updatedBy: "seed-admin",
      }] }),
      ambiguousGrant: baseMembership(churchId, `${churchId}_ambiguous-grant`, { authorizationGrants: [{
        id: "unknown-origin", capability: "services.plan.view", scope: { type: "church", id: churchId }, status: "active",
      }] }),
      inactive: baseMembership(churchId, `${churchId}_inactive`, { status: "removed", role: "admin" }),
    };
    await Promise.all(Object.values(members).map((row) => db.collection("memberships").doc(row.membershipId).set(row)));
    const safeInviteId = `${churchId}_pending-safe`;
    const unsafeInviteId = `${churchId}_pending-unsafe`;
    const grantInviteId = `${churchId}_pending-grants`;
    await db.collection("invites").doc(safeInviteId).set({ inviteId: safeInviteId, churchId, status: "pending", role: "member", permissions: { teams: "none", services: "view", teamScopes: {} } });
    await db.collection("invites").doc(unsafeInviteId).set({ inviteId: unsafeInviteId, churchId, status: "pending", permissions: { teams: "edit" } });
    await db.collection("invites").doc(grantInviteId).set({
      inviteId: grantInviteId, churchId, status: "pending", role: "member", permissions: { teams: "none", services: "none", teamScopes: {} },
      authorizationGrants: [{ id: "existing-board-grant", capability: "boards.moderate", scope: { type: "church", id: churchId }, status: "active" }],
    });
    // Random church IDs isolate this synthetic cohort in the disposable emulator.
    const report = await createAuthorizationGrantMigration({ firestore: db, pageSize: 5 }).run({ churchId, dryRun: false, maxMemberships: 100 });
    t.diagnostic(`AUTH-004 migration sample: ${JSON.stringify({
      membershipsInspected: report.membershipsInspected,
      membershipsEligible: report.membershipsEligible,
      prepared: report.membershipsPrepared,
      grantCountSummary: report.grantCountSummary,
      membershipDocumentSizes: report.membershipDocumentSizes,
      estimatedOperations: report.estimatedOperations,
      actualOperations: report.actualOperations,
      elapsedMs: report.elapsedMs,
      unresolvedReasonCodes: report.unresolvedRecords.map(({ reasonCode }) => reasonCode),
    })}`);
    assert.equal(report.membershipsPrepared, 10);
    assert.equal(report.inactiveMemberships, 1);
    assert.equal(report.pendingInvitationsDeferred, 1);
    assert.equal(report.pendingInvitationsRequiringReview, 2);
    assert.equal(report.successful, false);
    assert.ok(report.unresolvedRecords.some((record) => record.reasonCode === "missing-or-archived-scope"));
    assert.ok(report.unresolvedRecords.some((record) =>
      ["cross-church-scope", "cross-church-or-inconsistent-scope"].includes(record.reasonCode)));
    assert.ok(report.unresolvedRecords.some((record) => record.reasonCode === "existing-explicit-grant-provenance-unknown"));
    assert.ok(report.unresolvedRecords.some((record) => record.reasonCode === "pending-invitation-grant-review"));
    assert.ok(report.potentialAccessExpansions.some((expansion) =>
      expansion.code === "preserved-explicit-grant-not-derived-from-legacy" &&
      expansion.family === "services" && expansion.scopeType === "church" &&
      expansion.requiresShadowVerification === true &&
      expansion.membershipRef === createHash("sha256").update(`${churchId}\0${members.validExplicit.membershipId}`).digest("hex").slice(0, 20)));
    assert.equal(report.verifiedPreparedMemberships, report.membershipsPrepared);
    assert.equal(report.actualOperations.firestoreWrites, report.membershipsPrepared * 3);

    const getGrants = async (key) => (await db.collection("memberships").doc(members[key].membershipId).get()).get("authorizationGrants") || [];
    assert.equal((await getGrants("admin")).some((grant) => grant.capability === "church.admin"), true);
    assert.deepEqual(await getGrants("ordinary"), []);
    assert.equal((await getGrants("globalEdit")).some((grant) => grant.capability === "teams.schedule.assignments.edit" && grant.scope.type === "church"), true);
    assert.equal((await getGrants("globalView")).some((grant) => grant.capability === "teams.schedule.assignments.edit"), false);
    assert.equal((await getGrants("teamEdit")).some((grant) => grant.capability === "teams.schedule.assignments.edit" && grant.scope.id === "auth004_team_a"), true);
    assert.equal((await getGrants("teamView")).some((grant) => grant.capability === "teams.schedule.assignments.edit"), false);
    assert.deepEqual(new Set((await getGrants("services")).map((grant) => grant.capability)), new Set(["services.plan.view", "services.participants.view"]));
    assert.equal((await getGrants("music")).some((grant) => grant.capability === "controller.music.edit"), true);
    assert.equal((await getGrants("music")).some((grant) => grant.capability === "controller.presentation.operate"), false);
    assert.deepEqual(new Set((await getGrants("board")).map((grant) => grant.capability)), new Set(["boards.view", "boards.moderate"]));
    assert.equal((await getGrants("validExplicit")).find((grant) => grant.id === "independent-service-view")?.grantRevision, 2);
    assert.equal((await db.collection("memberships").doc(members.inactive.membershipId).get()).get("authorizationState"), undefined);
    assert.equal((await db.collection("memberships").doc(members.ambiguousGrant.membershipId).get()).get("authorizationState"), undefined);
    assert.equal((await db.collection("invites").doc(safeInviteId).get()).get("status"), "pending");
    assert.equal((await db.collection("invites").doc(grantInviteId).get()).get("status"), "pending");
    const lifecycle = createMembershipGrantLifecycle({ firestore: db, environment: { NODE_ENV: "test" } });
    const rolledBack = await lifecycle.rollbackPreparedMembership({
      churchId,
      membershipId: members.ordinary.membershipId,
      actorMembershipId: members.admin.membershipId,
      actorUid: members.admin.userId,
    });
    assert.equal(rolledBack.status, "committed");
    const rolledBackMembership = await db.collection("memberships").doc(members.ordinary.membershipId).get();
    assert.equal(rolledBackMembership.get("authorizationState.source"), "legacy-authoritative");
    assert.equal(rolledBackMembership.get("permissionsRevision"), 3);
    assert.deepEqual(rolledBackMembership.get("authorizationGrants"), []);
  });
});

test("Firestore apply resumes after pagination and retries without duplicate grants or audits", { skip: !emulatorEnabled }, async (t) => {
  await withFirestore(async ({ db }) => {
    const churchId = `auth004_resume_${randomUUID().replaceAll("-", "")}`;
    await db.collection("churches").doc(churchId).set(churchRow(churchId));
    const rows = ["a", "b", "c"].map((suffix) => baseMembership(churchId, `${churchId}_${suffix}`));
    await Promise.all(rows.map((row) => db.collection("memberships").doc(row.membershipId).set(row)));
    const migration = createAuthorizationGrantMigration({ firestore: db, pageSize: 2 });
    const first = await migration.run({ churchId, dryRun: false, maxMemberships: 1 });
    assert.equal(first.complete, false);
    const resumed = await migration.run({ churchId, dryRun: false, reportState: first });
    assert.equal(resumed.complete, true);
    assert.equal(resumed.successful, true);
    assert.equal(resumed.membershipsPrepared, 3);
    const retry = await migration.run({ churchId, dryRun: false });
    assert.equal(retry.successful, true);
    assert.equal(retry.membershipsAlreadyPrepared, 3);
    assert.equal(retry.actualOperations.firestoreWrites, 0);
    assert.equal((await db.collection("securityEvents").where("churchId", "==", churchId).get()).size, 3);
    assert.equal((await db.collection("authorizationOutbox").where("churchId", "==", churchId).get()).size, 3);
  });
});

test("Firestore migration rejects a concurrent legacy permission edit and rolls back audit failures", { skip: !emulatorEnabled }, async (t) => {
  await withFirestore(async ({ db }) => {
    const churchId = `auth004_race_${randomUUID().replaceAll("-", "")}`;
    const membershipId = `${churchId}_member`;
    await db.collection("churches").doc(churchId).set(churchRow(churchId));
    await db.collection("memberships").doc(membershipId).set(baseMembership(churchId, membershipId, {
      permissions: { teams: "edit", services: "none", teamScopes: {} },
    }));
    let enteredResolve;
    let releaseResolve;
    const entered = new Promise((resolve) => { enteredResolve = resolve; });
    const release = new Promise((resolve) => { releaseResolve = resolve; });
    let held = false;
    const gatedDb = {
      collection: db.collection.bind(db),
      runTransaction: (callback, options) => db.runTransaction((raw) => callback(transactionView(raw, {
        get: async (ref) => {
          if (!held && ref.path === `memberships/${membershipId}`) {
            held = true;
            enteredResolve();
            await release;
          }
          return raw.get(ref);
        },
      })), options),
    };
    const migration = createAuthorizationGrantMigration({ firestore: gatedDb });
    const pending = migration.run({ churchId, dryRun: false });
    await entered;
    await db.collection("memberships").doc(membershipId).update({ permissions: { teams: "none", services: "none", teamScopes: {} } });
    releaseResolve();
    const report = await pending;
    assert.equal(report.concurrentModificationConflicts, 1);
    assert.ok(report.unresolvedRecords.some((record) => record.reasonCode === "concurrent-permission-modification"));
    assert.equal((await db.collection("memberships").doc(membershipId).get()).get("authorizationState"), undefined);

    const failingDb = {
      collection: db.collection.bind(db),
      runTransaction: (callback, options) => db.runTransaction((raw) => callback(transactionView(raw, {
        create: (ref, value) => {
          if (ref.path.startsWith("securityEvents/")) throw new Error("injected audit write failure");
          return raw.create(ref, value);
        },
      })), options),
    };
    await assert.rejects(createAuthorizationGrantMigration({ firestore: failingDb }).run({ churchId, dryRun: false }), /audit write failure/);
    const after = await db.collection("memberships").doc(membershipId).get();
    assert.equal(after.get("authorizationState"), undefined);
    assert.equal((await db.collection("securityEvents").where("churchId", "==", churchId).get()).size, 0);
    assert.equal((await db.collection("authorizationOutbox").where("churchId", "==", churchId).get()).size, 0);
  });
});

test("grant lifecycle validates admin actors and scopes, commits audit and outbox, fences revocation, and protects the last admin", { skip: !emulatorEnabled }, async (t) => {
  await withFirestore(async ({ db, rtdb, app }) => {
    const churchId = `auth004_lifecycle_${randomUUID().replaceAll("-", "")}`;
    const actorId = `${churchId}_actor`;
    const targetId = `${churchId}_target`;
    const now = Date.now();
    await db.collection("churches").doc(churchId).set({ ...churchRow(churchId), adminCount: 1 });
    await db.collection("teams").doc("auth004_team").set(teamRow(churchId, "auth004_team"));
    await db.collection("teams").doc("auth004_foreign_team").set(teamRow(`${churchId}_foreign`, "auth004_foreign_team"));
    await db.collection("teamCategories").doc("auth004_category").set({ categoryId: "auth004_category", churchId, teamId: "auth004_team", status: "active" });
    await db.collection("teamPositions").doc("auth004_position").set({ positionId: "auth004_position", churchId, teamId: "auth004_team", categoryId: "auth004_category", status: "active" });
    await db.collection("scheduleMutationPrototypeServiceTypes").doc("auth004_type_a").set({ serviceTypeId: "auth004_type_a", churchId, status: "active" });
    await db.collection("memberships").doc(actorId).set(baseMembership(churchId, actorId, {
      role: "admin", userId: "actor-user", authorizationState: membershipState("grant-authoritative"),
      authorizationGrants: [adminGrant(churchId, "actor-user", "actor-admin")],
    }));
    await db.collection("memberships").doc(targetId).set(baseMembership(churchId, targetId, {
      authorizationState: membershipState("grant-authoritative"), authorizationGrants: [], userId: "target-user",
    }));
    // Random IDs isolate all Firestore/RTDB fence records in the disposable emulators.

    const fences = createRestrictiveAuthorizationFenceCoordinator({
      getFirestore: () => db,
      getRealtimeDatabase: () => rtdb,
      loadAuthorizationEvent: async (scope) => {
        const snapshot = await db.collection("memberships").doc(scope.subjectId).get();
        const membership = { id: snapshot.id, ...snapshot.data() };
        const record = buildMembershipAuthorizationRecord({ membership, membershipId: scope.subjectId, churchId });
        return buildAuthorizationOutboxEvent({ kind: "membership", churchId, subjectId: scope.subjectId,
          revision: membership.permissionsRevision, record, createdAt: new Date().toISOString() });
      },
      now: () => now + 60_000,
    });
    const worker = createAuthorizationOutboxWorker({
      getFirestore: () => db,
      getRealtimeDatabase: () => rtdb,
      now: () => now + 60_000,
      finalizeRestrictiveFence: (event) => fences.finalizeEvent(event),
    });
    const measuredTransactions = instrumentTransactionOperations(db);
    const lifecycle = createMembershipGrantLifecycle({
      firestore: measuredTransactions.firestore,
      restrictiveAuthorizationFences: fences,
      dispatchOutboxBestEffort: async (eventId) => worker.processEvent(eventId),
      clock: () => now,
      environment: { NODE_ENV: "test" },
    });
    const created = await lifecycle.mutateGrant({
      action: "create", churchId, membershipId: targetId, actorMembershipId: actorId, actorUid: "actor-user",
      grantId: "service-plan-view", capability: "services.plan.view", scope: { type: "serviceType", id: "auth004_type_a" },
    });
    assert.equal(created.status, "committed");
    const createMetrics = measuredTransactions.takeMetrics();
    const modified = await lifecycle.mutateGrant({
      action: "modify", churchId, membershipId: targetId, actorMembershipId: actorId, actorUid: "actor-user",
      grantId: "service-plan-view", expectedGrantRevision: 1,
      expiresAt: new Date(now + 86_400_000).toISOString(),
    });
    assert.equal(modified.status, "committed");
    const modifyMetrics = measuredTransactions.takeMetrics();
    await assert.rejects(lifecycle.mutateGrant({
      action: "modify", churchId, membershipId: targetId, actorMembershipId: actorId, actorUid: "actor-user",
      grantId: "service-plan-view", expectedGrantRevision: 1, expiresAt: null,
    }), { statusCode: 409, code: "AUTHORIZATION_CONFLICT" });
    const afterStaleModify = await db.collection("memberships").doc(targetId).get();
    assert.equal(afterStaleModify.get("authorizationGrants").find((grant) => grant.id === "service-plan-view")
      .expiresAt, new Date(now + 86_400_000).toISOString());
    const revoked = await lifecycle.mutateGrant({
      action: "revoke", churchId, membershipId: targetId, actorMembershipId: actorId, actorUid: "actor-user",
      grantId: "service-plan-view", expectedGrantRevision: 2,
    });
    assert.equal(revoked.status, "committed");
    const revokeMetrics = measuredTransactions.takeMetrics();
    t.diagnostic(`AUTH-004 lifecycle transaction sample: ${JSON.stringify({ create: createMetrics, modify: modifyMetrics, revoke: revokeMetrics })}`);
    const categoryGrant = await lifecycle.mutateGrant({
      action: "create", churchId, membershipId: targetId, actorMembershipId: actorId, actorUid: "actor-user",
      grantId: "category-view", capability: "teams.view", scope: { type: "category", id: "auth004_category" },
    });
    const positionGrant = await lifecycle.mutateGrant({
      action: "create", churchId, membershipId: targetId, actorMembershipId: actorId, actorUid: "actor-user",
      grantId: "position-view", capability: "teams.view", scope: { type: "position", id: "auth004_position" },
    });
    assert.equal(categoryGrant.status, "committed");
    assert.equal(positionGrant.status, "committed");
    const target = await db.collection("memberships").doc(targetId).get();
    const targetGrants = target.get("authorizationGrants") || [];
    assert.equal(target.get("permissionsRevision"), 6);
    assert.equal(targetGrants[0]?.status, "revoked");
    assert.equal(targetGrants.find((grant) => grant.id === "category-view")?.scope.type, "category");
    assert.equal(targetGrants.find((grant) => grant.id === "position-view")?.scope.type, "position");
    assert.equal((await db.collection("securityEvents").where("churchId", "==", churchId).get()).size, 5);
    assert.equal((await db.collection("authorizationOutbox").where("churchId", "==", churchId).get()).size, 5);
    assert.equal((await rtdb.ref(`churches/${churchId}/authorization/members/${targetId}`).get()).val()?.permissionsRevision, 6);

    await assert.rejects(lifecycle.mutateGrant({
      action: "create", churchId, membershipId: targetId, actorMembershipId: actorId, actorUid: "actor-user",
      grantId: "temporary-admin", capability: "church.admin", scope: { type: "church", id: churchId },
      expiresAt: new Date(now + 86_400_000).toISOString(),
    }), { code: "AUTHORIZATION_CONFLICT" });
    await assert.rejects(lifecycle.mutateGrant({
      action: "create", churchId, membershipId: targetId, actorMembershipId: actorId, actorUid: "actor-user",
      grantId: "foreign-team", capability: "teams.admin", scope: { type: "team", id: "auth004_foreign_team" },
    }), { code: "AUTHORIZATION_CONFLICT" });
    await assert.rejects(lifecycle.mutateGrant({
      action: "revoke", churchId, membershipId: actorId, actorMembershipId: actorId, actorUid: "actor-user",
      grantId: "actor-admin", expectedGrantRevision: 1,
    }), { code: "AUTHORIZATION_CONFLICT" });
    await assert.rejects(lifecycle.rollbackPreparedMembership({
      churchId, membershipId: targetId, actorMembershipId: actorId, actorUid: "actor-user",
    }), { code: "AUTHORIZATION_CONFLICT" });
    assert.equal((await db.collection("memberships").doc(actorId).get()).get("authorizationGrants")?.[0]?.status, "active");
    const wrongActor = await db.collection("memberships").doc(`${churchId}_non-admin`).set(baseMembership(churchId, `${churchId}_non-admin`, { userId: "non-admin" }));
    void wrongActor;
    await assert.rejects(lifecycle.mutateGrant({
      action: "create", churchId, membershipId: targetId, actorMembershipId: `${churchId}_non-admin`, actorUid: "non-admin",
      grantId: "unauthorized", capability: "teams.view", scope: { type: "church", id: churchId },
    }), { statusCode: 403 });
  }, { realtime: true });
});

test("cutover evidence is server-recorded, revision-bound, consumed once, and invalidated by remigration", { skip: !emulatorEnabled }, async () => {
  await withFirestore(async ({ db, rtdb }) => {
    const churchId = `auth004_verify_${randomUUID().replaceAll("-", "")}`;
    const actorId = `${churchId}_actor`;
    const readyId = `${churchId}_ready`;
    const staleId = `${churchId}_stale`;
    const fixedNow = Date.parse("2026-12-10T12:00:00.000Z");
    await db.collection("churches").doc(churchId).set(churchRow(churchId));
    await db.collection("memberships").doc(actorId).set(baseMembership(churchId, actorId, {
      role: "admin",
      userId: "verification-admin",
      authorizationState: membershipState("grant-authoritative"),
      authorizationGrants: [adminGrant(churchId, "verification-admin")],
    }));
    await Promise.all([readyId, staleId].map((membershipId) =>
      db.collection("memberships").doc(membershipId).set(baseMembership(churchId, membershipId))));

    const migration = createAuthorizationGrantMigration({ firestore: db, clock: () => fixedNow });
    const prepared = await migration.run({ churchId, dryRun: false });
    assert.equal(prepared.successful, true);
    assert.equal(prepared.membershipsPrepared, 2);

    const fences = createRestrictiveAuthorizationFenceCoordinator({
      getFirestore: () => db,
      getRealtimeDatabase: () => rtdb,
      loadAuthorizationEvent: async (scope) => {
        const snapshot = await db.collection("memberships").doc(scope.subjectId).get();
        const membership = { id: snapshot.id, ...snapshot.data() };
        const record = buildMembershipAuthorizationRecord({ membership, membershipId: scope.subjectId, churchId });
        return buildAuthorizationOutboxEvent({ kind: "membership", churchId, subjectId: scope.subjectId,
          revision: membership.permissionsRevision, record, createdAt: new Date(fixedNow).toISOString() });
      },
      now: () => fixedNow,
    });
    const worker = createAuthorizationOutboxWorker({
      getFirestore: () => db,
      getRealtimeDatabase: () => rtdb,
      now: () => fixedNow,
      finalizeRestrictiveFence: (event) => fences.finalizeEvent(event),
    });
    const lifecycle = createMembershipGrantLifecycle({
      firestore: db,
      restrictiveAuthorizationFences: fences,
      dispatchOutboxBestEffort: async (eventId) => worker.processEvent(eventId),
      clock: () => fixedNow,
      environment: { NODE_ENV: "test" },
      verificationProvider: {
        verifyPreparedMembership: async (context) => ({
          verificationRunId: `checks-${context.membershipId}`,
          verifierId: "checks-workflow",
          verifiedBy: "checks-service",
          verifiedAt: new Date(fixedNow).toISOString(),
          preparedGrantFingerprint: context.preparedGrantFingerprint,
          permissionRevision: context.permissionRevision,
          authorizationSchemaVersion: context.authorizationSchemaVersion,
          grantSchemaVersion: context.grantSchemaVersion,
          migrationVersion: context.migrationVersion,
          authorizationPolicyVersion: context.authorizationPolicyVersion,
          endpointFamilyCoverage: context.requiredEndpointFamilies,
          legacyDecisions: 0,
          grantDecisions: 0,
          mismatches: 0,
          classificationCounts: {
            intendedCompatibility: 0,
            confirmedLegacyVulnerability: 0,
            unexpectedAccessExpansion: 0,
            unexpectedAccessReduction: 0,
            indeterminate: 0,
          },
          mismatchReview: {
            reviewed: true,
            reviewedBy: context.actorUid,
            reviewedAt: new Date(fixedNow).toISOString(),
            results: [],
          },
          approvalReferences: [],
        }),
      },
    });

    const readyMembership = await db.collection("memberships").doc(readyId).get();
    const readyRevision = readyMembership.get("permissionsRevision");
    const evidence = await lifecycle.prepareMembershipVerification({
      churchId, membershipId: readyId, actorMembershipId: actorId, actorUid: "verification-admin",
      expectedPermissionRevision: readyRevision,
    });
    assert.equal(evidence.status, "verified");
    const verificationRecord = await db.collection("authorizationVerificationRecords").doc(evidence.verificationRecordId).get();
    assert.equal(verificationRecord.get("status"), "ready");
    assert.equal(verificationRecord.get("permissionRevision"), readyRevision);
    assert.equal(verificationRecord.get("preparedGrantFingerprint"), evidence.preparedGrantFingerprint);
    assert.equal(verificationRecord.get("authorizationPolicyVersion"), "auth-001.3");

    await assert.rejects(lifecycle.activatePreparedMembership({
      churchId, membershipId: readyId, actorMembershipId: actorId, actorUid: "verification-admin",
      expectedPermissionRevision: readyRevision,
      verification: { endpointFamilyCoverage: ["teams", "services"] },
      adoptedEndpointFamilies: ["teams", "services", "controller", "board-moderation", "membership-administration",
        "volunteer-self-service", "notifications", "schedule-publication"],
    }), { code: "VERIFICATION_RECORD_REQUIRED" });

    const activated = await lifecycle.activatePreparedMembership({
      churchId, membershipId: readyId, actorMembershipId: actorId, actorUid: "verification-admin",
      expectedPermissionRevision: readyRevision, verificationRecordId: evidence.verificationRecordId,
    });
    assert.equal(activated.status, "committed");
    assert.equal((await db.collection("memberships").doc(readyId).get()).get("authorizationState.source"), "grant-authoritative");
    assert.equal((await db.collection("authorizationVerificationRecords").doc(evidence.verificationRecordId).get()).get("status"), "consumed");
    const retry = await lifecycle.activatePreparedMembership({
      churchId, membershipId: readyId, actorMembershipId: actorId, actorUid: "verification-admin",
      expectedPermissionRevision: readyRevision, verificationRecordId: evidence.verificationRecordId,
    });
    assert.equal(retry.status, "already-activated");

    const staleMembership = await db.collection("memberships").doc(staleId).get();
    const staleRevision = staleMembership.get("permissionsRevision");
    const staleEvidence = await lifecycle.prepareMembershipVerification({
      churchId, membershipId: staleId, actorMembershipId: actorId, actorUid: "verification-admin",
      expectedPermissionRevision: staleRevision,
    });
    await db.collection("memberships").doc(staleId).update({ controllerAccess: "view" });
    const remigrated = await migration.run({ churchId, dryRun: false });
    assert.equal(remigrated.successful, true);
    const staleRecord = await db.collection("authorizationVerificationRecords").doc(staleEvidence.verificationRecordId).get();
    assert.equal(staleRecord.get("status"), "stale");
    await assert.rejects(lifecycle.activatePreparedMembership({
      churchId, membershipId: staleId, actorMembershipId: actorId, actorUid: "verification-admin",
      expectedPermissionRevision: staleRevision, verificationRecordId: staleEvidence.verificationRecordId,
    }), { code: "AUTHORIZATION_CONFLICT" });
  }, { realtime: true });
});

test("failed lifecycle audit writes leave grants, revision, and outbox unchanged", { skip: !emulatorEnabled }, async (t) => {
  await withFirestore(async ({ db }) => {
    const churchId = `auth004_audit_${randomUUID().replaceAll("-", "")}`;
    const actorId = `${churchId}_actor`;
    const targetId = `${churchId}_target`;
    await db.collection("churches").doc(churchId).set({ ...churchRow(churchId), adminCount: 1 });
    await db.collection("memberships").doc(actorId).set(baseMembership(churchId, actorId, { role: "admin", userId: "actor-user" }));
    await db.collection("memberships").doc(targetId).set(baseMembership(churchId, targetId, {
      authorizationState: membershipState("grant-authoritative"), authorizationGrants: [], userId: "target-user",
    }));
    const failingDb = {
      collection: db.collection.bind(db),
      runTransaction: (callback, options) => db.runTransaction((raw) => callback(transactionView(raw, {
        create: (ref, value) => {
          if (ref.path.startsWith("securityEvents/")) throw new Error("injected lifecycle audit failure");
          return raw.create(ref, value);
        },
      })), options),
    };
    const lifecycle = createMembershipGrantLifecycle({ firestore: failingDb, environment: { NODE_ENV: "test" } });
    await assert.rejects(lifecycle.mutateGrant({
      action: "create", churchId, membershipId: targetId, actorMembershipId: actorId, actorUid: "actor-user",
      grantId: "services-view", capability: "services.plan.view", scope: { type: "church", id: churchId },
    }), /lifecycle audit failure/);
    const target = await db.collection("memberships").doc(targetId).get();
    assert.equal(target.get("permissionsRevision"), 1);
    assert.deepEqual(target.get("authorizationGrants"), []);
    assert.equal((await db.collection("securityEvents").where("churchId", "==", churchId).get()).size, 0);
    assert.equal((await db.collection("authorizationOutbox").where("churchId", "==", churchId).get()).size, 0);
  });
});

test("legacy permission writes cannot update a grant-authoritative membership and invite reactivation revokes stale grants", { skip: !emulatorEnabled }, async (t) => {
  await withFirestore(async ({ db }) => {
    const churchId = `auth004_compat_${randomUUID().replaceAll("-", "")}`;
    auth.setServerFirestoreForTests(db);
    const adminSession = {};
    const admin = await auth.seedActiveHumanBearerForServerTests({
      req: { session: adminSession }, userId: `admin-${randomUUID()}`, email: `admin-${randomUUID()}@example.test`, churchId,
      role: "admin", controllerAccess: "full", permissions: { teams: "edit", services: "edit", teamScopes: {} },
    });
    const me = { statusCode: 200, payload: null, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await auth.authHandlers.getAuthMe({ session: adminSession, headers: { authorization: `Bearer ${admin.humanApiToken}` } }, me);
    assert.equal(me.statusCode, 200, JSON.stringify(me.payload));
    const userId = `reactivated-${randomUUID()}`;
    const membershipId = `${churchId}_${userId}`;
    const inviteId = `auth004-invite-${randomUUID()}`;
    const token = `auth004-token-${randomUUID()}`;
    const email = `invite-${randomUUID()}@example.test`;
    const oldGrant = {
      id: "old-team-grant", capability: "teams.admin", scope: { type: "church", id: churchId }, status: "active", grantRevision: 1,
      provenance: { type: "administrator", actorId: "previous-admin" },
      createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", createdBy: "previous-admin", updatedBy: "previous-admin",
    };
    await db.collection("memberships").doc(membershipId).set(baseMembership(churchId, membershipId, {
      userId, status: "active", permissionsRevision: 4,
      authorizationState: membershipState("grant-authoritative"), authorizationGrants: [oldGrant],
    }));
    await db.collection("invites").doc(inviteId).set({
      inviteId, churchId, email, role: "member", controllerAccess: "none", appAccess: "member", createdByUid: "invite-sender",
      permissions: { teams: "none", services: "view", teamScopes: {} }, status: "pending",
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: new Date().toISOString(),
    });
    t.after(async () => {
      auth.setServerFirestoreForTests(null);
      auth.setVerifyIdTokenForServerTests(null);
      auth.setSendEmailForServerTests(null);
    });
    auth.setVerifyIdTokenForServerTests(async () => ({ uid: userId, email }));
    auth.setSendEmailForServerTests(async () => {});
    const request = {
      params: { churchId, userId },
      headers: { authorization: `Bearer ${admin.humanApiToken}`, "x-csrf-token": String(me.payload.csrfToken || "") },
      session: adminSession,
      body: { controllerAccess: "none", permissions: { teams: "none", services: "none", teamScopes: {} } },
    };
    const rejected = { statusCode: 200, payload: null, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await auth.authHandlers.updateMemberAccess(request, rejected);
    assert.equal(rejected.statusCode, 409);
    assert.equal(rejected.payload.errorMessage, "This member's permissions require a grant-aware client.");

    await db.collection("memberships").doc(membershipId).update({ status: "removed" });
    const accepted = { statusCode: 200, payload: null, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await auth.authHandlers.acceptInvite({ body: { token, idToken: "test-id-token" }, headers: {}, query: {} }, accepted);
    assert.equal(accepted.statusCode, 200, JSON.stringify(accepted.payload));
    const membership = await db.collection("memberships").doc(membershipId).get();
    assert.equal(membership.get("status"), "active");
    assert.equal(membership.get("authorizationState.source"), "legacy-authoritative");
    assert.equal(membership.get("permissions.services"), "view");
    assert.equal(membership.get("authorizationGrants")?.[0]?.status, "revoked");
    assert.equal((await db.collection("securityEvents").where("churchId", "==", churchId)
      .where("type", "==", "invitation_reactivated_membership_grants_revoked").get()).size, 1);

    const grantInviteUserId = `grant-invite-${randomUUID()}`;
    const grantInviteEmail = `grant-invite-${randomUUID()}@example.test`;
    const grantInviteId = `auth004-invite-grants-${randomUUID()}`;
    const grantInviteToken = `auth004-token-grants-${randomUUID()}`;
    await db.collection("invites").doc(grantInviteId).set({
      inviteId: grantInviteId,
      churchId,
      email: grantInviteEmail,
      role: "member",
      controllerAccess: "none",
      permissions: { teams: "none", services: "none", teamScopes: {} },
      authorizationGrants: [{ id: "pending-board-moderator", capability: "boards.moderate", scope: { type: "church", id: churchId }, status: "active" }],
      createdByUid: "invite-sender",
      status: "pending",
      tokenHash: createHash("sha256").update(grantInviteToken).digest("hex"),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      createdAt: new Date().toISOString(),
    });
    auth.setVerifyIdTokenForServerTests(async () => ({ uid: grantInviteUserId, email: grantInviteEmail }));
    const blockedGrantInvite = { statusCode: 200, payload: null, status(code) { this.statusCode = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await auth.authHandlers.acceptInvite({ body: { token: grantInviteToken, idToken: "test-id-token" }, headers: {}, query: {} }, blockedGrantInvite);
    assert.equal(blockedGrantInvite.statusCode, 409);
    assert.equal((await db.collection("invites").doc(grantInviteId).get()).get("status"), "pending");
  });
});
