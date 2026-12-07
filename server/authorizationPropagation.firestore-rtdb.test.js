import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getDatabase } from "firebase-admin/database";
import { createAuthorizationBackfill } from "./authorizationBackfill.js";
import { createAuthorizationOutboxWorker } from "./authorizationOutboxWorker.js";
import {
  buildAuthorizationOutboxEvent,
  buildApplicationCredentialAuthorizationRecord,
  buildMembershipAuthorizationRecord,
} from "./authorizationRevisions.js";

const enabled = Boolean(
  process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_DATABASE_EMULATOR_HOST,
);
if (process.env.FIRESTORE_EMULATOR_REQUIRED === "true" && !enabled) {
  throw new Error("The authorization propagation test requires both Firestore and RTDB emulators.");
}

let appCounter = 0;
const createEmulators = () => {
  const app = initializeApp(
    {
      projectId: process.env.GCLOUD_PROJECT || "demo-worshipsync-authz",
      databaseURL: `https://${process.env.RTDB_NAMESPACE || "demo-worshipsync-authz-default-rtdb"}.firebaseio.com`,
    },
    `authz-propagation-${++appCounter}-${randomUUID()}`,
  );
  return { app, db: getFirestore(app), rtdb: getDatabase(app) };
};

const deleteChurchDocuments = async (db, churchId) => {
  for (const collection of ["memberships", "workstationDevices", "displayDevices", "humanApiCredentials", "authorizationOutbox", "securityEvents"]) {
    const snapshot = await db.collection(collection).where("churchId", "==", churchId).get();
    await Promise.all(snapshot.docs.map((document) => document.ref.delete()));
  }
};

test("Firestore membership/device/credential backfill is dry-run safe and delivers idempotently to RTDB", {
  skip: !enabled,
}, async (t) => {
  const { app, db, rtdb } = createEmulators();
  const churchId = `authz_backfill_${randomUUID().replaceAll("-", "")}`;
  const membershipId = `${churchId}_member`;
  await db.collection("memberships").doc(membershipId).set({
    membershipId,
    churchId,
    userId: "synthetic-member",
    role: "member",
    status: "active",
  });
  await db.collection("memberships").doc(`${churchId}_removed`).set({
    membershipId: `${churchId}_removed`,
    churchId,
    userId: "synthetic-removed",
    role: "member",
    status: "removed",
  });
  await db.collection("workstationDevices").doc("ws-synthetic").set({
    churchId,
    status: "active",
    appAccess: "full",
  });
  await db.collection("displayDevices").doc("display-synthetic").set({
    churchId,
    status: "revoked",
    revokedAt: new Date().toISOString(),
    outputId: "projector-a",
  });
  await db.collection("humanApiCredentials").doc("hac_credential-active").set({
    churchId,
    userId: "synthetic-member",
    credentialHash: "not-a-real-credential",
    createdAt: new Date().toISOString(),
    lastActivityAt: new Date().toISOString(),
  });
  await db.collection("humanApiCredentials").doc("hac_credential-active-sibling").set({
    churchId,
    userId: "synthetic-member",
    credentialHash: "not-a-real-credential",
    createdAt: new Date().toISOString(),
    lastActivityAt: new Date().toISOString(),
  });
  await db.collection("humanApiCredentials").doc("hac_credential-pending").set({
    churchId,
    userId: "synthetic-member",
    credentialHash: "not-a-real-credential",
    createdAt: new Date().toISOString(),
    lastActivityAt: new Date().toISOString(),
    pendingHandover: true,
  });
  await db.collection("humanApiCredentials").doc("hac_credential-revoked").set({
    churchId,
    userId: "synthetic-member",
    credentialHash: "not-a-real-credential",
    createdAt: new Date().toISOString(),
    lastActivityAt: new Date().toISOString(),
    revokedAt: new Date().toISOString(),
  });
  await db.collection("humanApiCredentials").doc("hac_credential-expired").set({
    churchId,
    userId: "synthetic-member",
    credentialHash: "not-a-real-credential",
    createdAt: "2026-01-01T00:00:00.000Z",
    lastActivityAt: "2026-01-01T00:00:00.000Z",
  });
  t.after(async () => {
    await deleteChurchDocuments(db, churchId);
    await rtdb.ref(`churches/${churchId}`).remove();
    await deleteApp(app);
  });

  const backfill = createAuthorizationBackfill({
    firestore: db,
    realtimeDatabase: rtdb,
    pageSize: 2,
  });
  const firstPage = await backfill.run({ churchId, dryRun: true, maxDocuments: 3 });
  assert.equal(firstPage.inspected, 3);
  assert.equal(firstPage.complete, false);
  const dryRun = await backfill.run({
    churchId,
    dryRun: true,
    after: firstPage.lastDocumentIdByCollection,
  });
  assert.equal(firstPage.inspected + dryRun.inspected, 9);
  assert.equal(firstPage.missingRevisionFields + dryRun.missingRevisionFields, 9);
  assert.equal(firstPage.missingRtdbRecords + dryRun.missingRtdbRecords, 9);
  assert.equal(firstPage.inactiveOrRevoked + dryRun.inactiveOrRevoked, 5);
  assert.equal((await db.collection("memberships").doc(membershipId).get()).get("permissionsRevision"), undefined);
  assert.equal((await db.collection("authorizationOutbox").where("churchId", "==", churchId).get()).size, 0);
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization`).get()).exists(), false);

  const applied = await backfill.run({ churchId, dryRun: false });
  assert.equal(applied.complete, true);
  assert.equal((await db.collection("memberships").doc(membershipId).get()).get("permissionsRevision"), 1);
  assert.equal((await db.collection("memberships").doc(`${churchId}_removed`).get()).get("status"), "removed");
  assert.equal((await db.collection("authorizationOutbox").where("churchId", "==", churchId).get()).size, 9);

  const worker = createAuthorizationOutboxWorker({
    getFirestore: () => db,
    getRealtimeDatabase: () => rtdb,
    pollIntervalMs: 60_000,
  });
  const result = await worker.runOnce();
  assert.equal(result.scanned, 9);
  assert.equal(result.delivered, 9);
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization/members/${membershipId}`).get()).val().active, true);
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization/members/${churchId}_removed`).get()).val().active, false);
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization/devices/ws-synthetic`).get()).val().active, true);
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization/devices/display-synthetic`).get()).val().active, false);
  const credentialId = (documentId) => `hacauth_${createHash("sha256").update(documentId).digest("hex").slice(0, 32)}`;
  const activeCredentialId = credentialId("hac_credential-active");
  const siblingCredentialId = credentialId("hac_credential-active-sibling");
  const pendingCredentialId = credentialId("hac_credential-pending");
  const expiredCredentialId = credentialId("hac_credential-expired");
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization/applicationCredentials/${activeCredentialId}`).get()).val().active, true);
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization/applicationCredentials/${siblingCredentialId}`).get()).val().active, true);
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization/applicationCredentials/${pendingCredentialId}`).get()).val().active, false);
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization/applicationCredentials/${expiredCredentialId}`).get()).val().active, false);
  assert.equal((await db.collection("authorizationOutbox").where("churchId", "==", churchId).where("status", "==", "delivered").get()).size, 9);

  const repeated = await backfill.run({ churchId, dryRun: false });
  assert.equal(repeated.complete, true);
  assert.equal(repeated.requiringInitialization, 0);
  assert.equal(repeated.requiringReconciliation, 0);
  assert.equal((await db.collection("authorizationOutbox").where("churchId", "==", churchId).get()).size, 9);
  assert.equal((await worker.runOnce()).scanned, 0);

  const credentialRef = db.collection("humanApiCredentials").doc("hac_credential-active");
  const credentialSnapshot = await credentialRef.get();
  const revokedAt = new Date().toISOString();
  const revokedCredential = {
    ...credentialSnapshot.data(),
    revokedAt,
    authorizationRevision: 2,
  };
  const revokedRecord = buildApplicationCredentialAuthorizationRecord({
    authorizationId: activeCredentialId,
    credential: revokedCredential,
    revision: 2,
    expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
    updatedAt: revokedAt,
  });
  const revokedEvent = buildAuthorizationOutboxEvent({
    kind: "applicationCredential",
    churchId,
    subjectId: activeCredentialId,
    revision: 2,
    record: revokedRecord,
    createdAt: revokedAt,
  });
  await db.runTransaction(async (transaction) => {
    transaction.update(credentialRef, {
      revokedAt,
      authorizationRevision: 2,
      authorizationUpdatedAt: revokedAt,
    });
    transaction.create(db.collection("authorizationOutbox").doc(revokedEvent.eventId), revokedEvent);
    transaction.create(db.collection("securityEvents").doc(`test_${revokedEvent.eventId}`), {
      type: "human_credential_revoked",
      churchId,
      applicationCredentialId: activeCredentialId,
      credentialRevision: 2,
      createdAt: revokedAt,
    });
  });
  const revokedPropagation = await worker.runOnce();
  assert.equal(revokedPropagation.delivered, 1);
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization/applicationCredentials/${activeCredentialId}`).get()).val().active, false);
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization/applicationCredentials/${siblingCredentialId}`).get()).val().active, true);
});

test("Firestore outbox leases and RTDB revisions protect duplicate and out-of-order workers", {
  skip: !enabled,
}, async (t) => {
  const { app, db, rtdb } = createEmulators();
  const churchId = `authz_order_${randomUUID().replaceAll("-", "")}`;
  const membershipId = `${churchId}_member`;
  t.after(async () => {
    await deleteChurchDocuments(db, churchId);
    await rtdb.ref(`churches/${churchId}`).remove();
    await deleteApp(app);
  });
  const membership = {
    membershipId,
    churchId,
    userId: "synthetic-member",
    status: "active",
    permissionsRevision: 1,
  };
  const first = buildAuthorizationOutboxEvent({
    kind: "membership",
    churchId,
    subjectId: membershipId,
    revision: 1,
    record: buildMembershipAuthorizationRecord({ membership }),
  });
  const secondRecord = buildMembershipAuthorizationRecord({
    membership: { ...membership, status: "removed", permissionsRevision: 2 },
  });
  const second = buildAuthorizationOutboxEvent({
    kind: "membership",
    churchId,
    subjectId: membershipId,
    revision: 2,
    record: secondRecord,
  });
  await Promise.all([
    db.collection("authorizationOutbox").doc(first.eventId).set(first),
    db.collection("authorizationOutbox").doc(second.eventId).set(second),
  ]);
  const workerA = createAuthorizationOutboxWorker({ getFirestore: () => db, getRealtimeDatabase: () => rtdb });
  const workerB = createAuthorizationOutboxWorker({ getFirestore: () => db, getRealtimeDatabase: () => rtdb });
  const claims = await Promise.all([
    workerA.processEvent(second.eventId),
    workerB.processEvent(second.eventId),
  ]);
  assert.equal(claims.filter((result) => result === "delivered").length, 1);
  assert.equal(claims.filter((result) => result === "not-claimed").length, 1);
  assert.equal(await workerA.processEvent(first.eventId), "superseded");
  const current = (await rtdb.ref(`churches/${churchId}/authorization/members/${membershipId}`).get()).val();
  assert.equal(current.permissionsRevision, 2);
  assert.equal(current.active, false);
});
