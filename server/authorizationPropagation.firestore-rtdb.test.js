import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getDatabase } from "firebase-admin/database";
import { createAuthorizationBackfill } from "./authorizationBackfill.js";
import { createAuthorizationOutboxWorker } from "./authorizationOutboxWorker.js";
import { createRestrictiveAuthorizationFenceCoordinator } from "./restrictiveAuthorizationFence.js";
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
  for (const collection of ["memberships", "workstationDevices", "displayDevices", "humanApiCredentials", "authorizationOutbox", "authorizationFenceOperations", "securityEvents"]) {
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
    deviceRevision: 7,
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
  assert.equal(firstPage.missingRevisionFields + dryRun.missingRevisionFields, 8);
  assert.equal(firstPage.missingRtdbRecords + dryRun.missingRtdbRecords, 9);
  assert.equal(firstPage.inactiveOrRevoked + dryRun.inactiveOrRevoked, 5);
  assert.equal((await db.collection("memberships").doc(membershipId).get()).get("permissionsRevision"), undefined);
  assert.equal((await db.collection("authorizationOutbox").where("churchId", "==", churchId).get()).size, 0);
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization`).get()).exists(), false);

  const applied = await backfill.run({ churchId, dryRun: false });
  assert.equal(applied.complete, true);
  assert.equal((await db.collection("memberships").doc(membershipId).get()).get("permissionsRevision"), 1);
  assert.equal((await db.collection("workstationDevices").doc("ws-synthetic").get()).get("deviceRevision"), 7);
  for (const credentialId of [
    "hac_credential-active",
    "hac_credential-active-sibling",
    "hac_credential-pending",
    "hac_credential-revoked",
    "hac_credential-expired",
  ]) {
    assert.equal((await db.collection("humanApiCredentials").doc(credentialId).get()).get("lifetimeRevision"), 1);
  }
  assert.equal((await db.collection("memberships").doc(`${churchId}_removed`).get()).get("status"), "removed");
  assert.equal((await db.collection("authorizationOutbox").where("churchId", "==", churchId).get()).size, 9);

  const worker = createAuthorizationOutboxWorker({
    getFirestore: () => db,
    getRealtimeDatabase: () => rtdb,
    pollIntervalMs: 60_000,
    // Backfill timestamps each event as it is written. The immediate test
    // delivery can otherwise race the event's nextAttemptAt by a few ms.
    now: () => Date.now() + 60_000,
  });
  const backfillEvents = await db.collection("authorizationOutbox").where("churchId", "==", churchId).get();
  assert.equal(backfillEvents.size, 9);
  for (const event of backfillEvents.docs) {
    assert.equal(await worker.processEvent(event.id), "delivered");
  }
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization/members/${membershipId}`).get()).val().active, true);
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization/members/${churchId}_removed`).get()).val().active, false);
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization/devices/ws-synthetic`).get()).val().active, true);
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization/devices/ws-synthetic`).get()).val().revision, 7);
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
  assert.equal((await db.collection("authorizationOutbox").where("churchId", "==", churchId)
    .where("status", "==", "pending").get()).size, 0);

  // A delivered event is not evidence that the RTDB record still exists.
  // Reconcile a missing row by re-queuing the authoritative Firestore value.
  await rtdb.ref(`churches/${churchId}/authorization/members/${membershipId}`).remove();
  const repairedMissingRealtimeRecord = await backfill.run({ churchId, dryRun: false });
  assert.equal(repairedMissingRealtimeRecord.missingRtdbRecords, 1);
  const membershipEvents = await db.collection("authorizationOutbox")
    .where("churchId", "==", churchId)
    .where("kind", "==", "membership")
    .get();
  const membershipEvent = membershipEvents.docs.find((event) => event.data().subjectId === membershipId);
  assert.ok(membershipEvent, "backfill must queue the active membership for missing-record repair");
  assert.equal(await worker.processEvent(membershipEvent.id), "delivered");
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization/members/${membershipId}`).get()).val().active, true);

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
  assert.equal(await worker.processEvent(revokedEvent.eventId), "delivered");
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization/applicationCredentials/${activeCredentialId}`).get()).val().active, false);
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization/applicationCredentials/${siblingCredentialId}`).get()).val().active, true);
});

test("backfill derives same-revision concurrent authority changes from the transaction snapshot", {
  skip: !enabled,
}, async (t) => {
  const { app, db, rtdb } = createEmulators();
  const churchId = `authz_fresh_${randomUUID().replaceAll("-", "")}`;
  const membershipId = `${churchId}_member`;
  const membershipRef = db.collection("memberships").doc(membershipId);
  await membershipRef.set({
    membershipId,
    churchId,
    userId: "synthetic-member",
    role: "member",
    status: "active",
    permissionsRevision: 4,
  });
  t.after(async () => {
    await deleteChurchDocuments(db, churchId);
    await rtdb.ref(`churches/${churchId}`).remove();
    await deleteApp(app);
  });

  let changedAfterScan = false;
  const wrapQuery = (query) => new Proxy(query, {
    get(target, key) {
      if (key === "get") {
        return async (...args) => {
          const snapshot = await target.get(...args);
          if (!changedAfterScan) {
            changedAfterScan = true;
            // Reproduce a legacy authority writer that failed to advance the
            // revision between the paginated scan and the Firestore transaction.
            await membershipRef.update({ status: "removed" });
          }
          return snapshot;
        };
      }
      const value = target[key];
      if (typeof value !== "function") return value;
      return (...args) => {
        const result = value.apply(target, args);
        return result && typeof result.where === "function" ? wrapQuery(result) : result;
      };
    },
  });
  const scanSnapshotFirestore = {
    collection(name) {
      const collection = db.collection(name);
      return new Proxy(collection, {
        get(target, key) {
          const value = target[key];
          if (typeof value !== "function") return value;
          return (...args) => {
            const result = value.apply(target, args);
            return result && typeof result.where === "function" ? wrapQuery(result) : result;
          };
        },
      });
    },
    runTransaction: db.runTransaction.bind(db),
  };
  const backfill = createAuthorizationBackfill({
    firestore: scanSnapshotFirestore,
    realtimeDatabase: rtdb,
    pageSize: 10,
  });
  const report = await backfill.run({ churchId, dryRun: false });
  assert.equal(report.complete, true);
  assert.equal(changedAfterScan, true);
  const membership = await membershipRef.get();
  assert.equal(membership.get("status"), "removed");
  assert.equal(membership.get("permissionsRevision"), 5);
  const event = (await db.collection("authorizationOutbox")
    .where("churchId", "==", churchId)
    .where("kind", "==", "membership")
    .get()).docs[0].data();
  assert.equal(event.record.active, false);
  assert.equal(event.revision, 5);
  const worker = createAuthorizationOutboxWorker({ getFirestore: () => db, getRealtimeDatabase: () => rtdb });
  assert.equal(await worker.processEvent(event.eventId), "delivered");
  assert.equal((await rtdb.ref(`churches/${churchId}/authorization/members/${membershipId}`).get()).val().active, false);
});

test("backfill records a concurrent credential renewal as a lifetime revision", {
  skip: !enabled,
}, async (t) => {
  const { app, db, rtdb } = createEmulators();
  const churchId = `authz_lifetime_${randomUUID().replaceAll("-", "")}`;
  const credentialRef = db.collection("humanApiCredentials").doc(`${churchId}_credential`);
  const scanActivityAt = "2026-12-06T10:00:00.000Z";
  const renewedActivityAt = "2026-12-06T11:00:00.000Z";
  await credentialRef.set({
    applicationCredentialId: `${churchId}_app_credential`,
    churchId,
    userId: "synthetic-human",
    credentialHash: "not-a-real-credential",
    status: "active",
    authorizationRevision: 1,
    lifetimeRevision: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    lastActivityAt: scanActivityAt,
  });
  t.after(async () => {
    await deleteChurchDocuments(db, churchId);
    await rtdb.ref(`churches/${churchId}`).remove();
    await deleteApp(app);
  });

  let renewedAfterScan = false;
  const wrapQuery = (query) => new Proxy(query, {
    get(target, key) {
      if (key === "get") {
        return async (...args) => {
          const snapshot = await target.get(...args);
          if (!renewedAfterScan) {
            renewedAfterScan = true;
            await credentialRef.update({ lastActivityAt: renewedActivityAt });
          }
          return snapshot;
        };
      }
      const value = target[key];
      if (typeof value !== "function") return value;
      return (...args) => {
        const result = value.apply(target, args);
        return result && typeof result.where === "function" ? wrapQuery(result) : result;
      };
    },
  });
  const scanSnapshotFirestore = {
    collection(name) {
      const collection = db.collection(name);
      return new Proxy(collection, {
        get(target, key) {
          const value = target[key];
          if (typeof value !== "function") return value;
          return (...args) => {
            const result = value.apply(target, args);
            return name === "humanApiCredentials" && result && typeof result.where === "function"
              ? wrapQuery(result)
              : result;
          };
        },
      });
    },
    runTransaction: db.runTransaction.bind(db),
  };

  const backfill = createAuthorizationBackfill({
    firestore: scanSnapshotFirestore,
    realtimeDatabase: rtdb,
    now: () => Date.parse("2026-12-06T12:00:00.000Z"),
  });
  const report = await backfill.run({ churchId, dryRun: false });
  assert.equal(report.complete, true);
  assert.equal(renewedAfterScan, true);
  const freshCredential = await credentialRef.get();
  assert.equal(freshCredential.get("authorizationRevision"), 1);
  assert.equal(freshCredential.get("lifetimeRevision"), 2);
  assert.equal(freshCredential.get("lastActivityAt"), renewedActivityAt);
  const event = (await db.collection("authorizationOutbox")
    .where("churchId", "==", churchId)
    .where("kind", "==", "applicationCredential")
    .get()).docs[0].data();
  assert.equal(event.revision, 1);
  assert.equal(event.record.lifetimeRevision, 2);
  const worker = createAuthorizationOutboxWorker({
    getFirestore: () => db,
    getRealtimeDatabase: () => rtdb,
    now: () => Date.now() + 60_000,
  });
  assert.equal(await worker.processEvent(event.eventId), "delivered");
  const realtimeCredential = (await rtdb.ref(event.path).get()).val();
  assert.equal(realtimeCredential.authorizationRevision, 1);
  assert.equal(realtimeCredential.lifetimeRevision, 2);
  assert.ok(realtimeCredential.expiresAt > Date.parse("2026-12-06T10:00:00.000Z") + 7 * 24 * 60 * 60 * 1000);
});

test("a restrictive fence survives the Firestore commit boundary and clears after real dual-emulator delivery", {
  skip: !enabled,
}, async (t) => {
  const { app, db, rtdb } = createEmulators();
  const churchId = "authz_fence_" + randomUUID().replaceAll("-", "");
  const membershipId = churchId + "_member";
  const membershipRef = db.collection("memberships").doc(membershipId);
  const membership = {
    membershipId,
    churchId,
    userId: "fence-member",
    role: "member",
    status: "active",
    permissionsRevision: 1,
  };
  await membershipRef.set(membership);
  const fencePath = "authorization/restrictiveFences/membership/" + membershipId;
  t.after(async () => {
    await deleteChurchDocuments(db, churchId);
    await rtdb.ref("churches/" + churchId).remove();
    await rtdb.ref(fencePath).remove();
    await deleteApp(app);
  });

  const loadCurrentMembershipEvent = async (scope) => {
    const snapshot = await db.collection("memberships").doc(scope.subjectId).get();
    if (!snapshot.exists) return null;
    const current = { membershipId: snapshot.id, ...snapshot.data() };
    const record = buildMembershipAuthorizationRecord({ membership: current });
    return buildAuthorizationOutboxEvent({
      kind: "membership",
      churchId,
      subjectId: membershipId,
      revision: current.permissionsRevision,
      record,
    });
  };
  const revokedMembership = { ...membership, status: "removed", permissionsRevision: 2 };
  let firestoreTransactionCount = 0;
  let realtimeTransactionCount = 0;
  const countedFirestore = new Proxy(db, {
    get(target, key) {
      if (key === "runTransaction") {
        return (...args) => {
          firestoreTransactionCount += 1;
          return target.runTransaction(...args);
        };
      }
      const value = target[key];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const countedRealtimeDatabase = {
    ref(path) {
      const reference = rtdb.ref(path);
      return new Proxy(reference, {
        get(target, key) {
          if (key === "transaction") {
            return (...args) => {
              realtimeTransactionCount += 1;
              return target.transaction(...args);
            };
          }
          const value = target[key];
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
  };
  const measuredFences = createRestrictiveAuthorizationFenceCoordinator({
    getFirestore: () => countedFirestore,
    getRealtimeDatabase: () => countedRealtimeDatabase,
    loadAuthorizationEvent: loadCurrentMembershipEvent,
  });
  const startedAt = Date.now();
  const measuredOperation = await measuredFences.begin({
    kind: "membership",
    churchId,
    subjectId: membershipId,
  });
  assert.equal((await rtdb.ref(fencePath).get()).val().operationId, measuredOperation.operationId);
  const event = buildAuthorizationOutboxEvent({
    kind: "membership",
    churchId,
    subjectId: membershipId,
    revision: revokedMembership.permissionsRevision,
    record: buildMembershipAuthorizationRecord({ membership: revokedMembership }),
  });
  const fencedEvent = await countedFirestore.runTransaction(async (transaction) => {
    const operationRef = await measuredFences.getForTransaction(transaction, countedFirestore, measuredOperation);
    const decorated = measuredFences.commitInTransaction(transaction, measuredOperation, operationRef, event);
    transaction.update(membershipRef, {
      status: "removed",
      permissionsRevision: revokedMembership.permissionsRevision,
    });
    transaction.create(db.collection("authorizationOutbox").doc(event.eventId), decorated);
    return decorated;
  });
  assert.equal((await rtdb.ref(fencePath).get()).val().active, true);

  const worker = createAuthorizationOutboxWorker({
    getFirestore: () => countedFirestore,
    getRealtimeDatabase: () => countedRealtimeDatabase,
    finalizeRestrictiveFence: measuredFences.finalizeEvent,
  });
  assert.equal(await worker.processEvent(fencedEvent.eventId), "delivered");
  const latencyMs = Date.now() - startedAt;
  assert.ok(latencyMs < 60_000, "healthy emulator revocation propagation exceeded 60 seconds: " + latencyMs + "ms");
  const propagated = (await rtdb.ref("churches/" + churchId + "/authorization/members/" + membershipId).get()).val();
  assert.equal(propagated.active, false);
  assert.equal(propagated.permissionsRevision, 2);
  assert.equal((await rtdb.ref(fencePath).get()).val(), null);
  assert.equal((await db.collection("authorizationFenceOperations").doc(measuredOperation.scopeKey).get()).data().status, "delivered");
  const deliveredEvent = (await db.collection("authorizationOutbox").doc(event.eventId).get()).data();
  assert.equal(deliveredEvent.status, "delivered");
  assert.equal(deliveredEvent.attempts, 1);
  assert.equal(firestoreTransactionCount, 6);
  assert.equal(realtimeTransactionCount, 3);
  console.info("AUTHZ_FENCE_EMULATOR_METRIC " + JSON.stringify({
    latencyMs,
    firestoreTransactions: firestoreTransactionCount,
    realtimeTransactions: realtimeTransactionCount,
    outboxDeliveryAttempts: deliveredEvent.attempts,
  }));
});

test("a restarted fence recovery worker releases an uncommitted fence from fresh authority", {
  skip: !enabled,
}, async (t) => {
  const { app, db, rtdb } = createEmulators();
  const churchId = "authz_fence_recovery_" + randomUUID().replaceAll("-", "");
  const membershipId = churchId + "_member";
  const membership = {
    membershipId,
    churchId,
    userId: "fence-recovery-member",
    role: "member",
    status: "active",
    permissionsRevision: 4,
  };
  await db.collection("memberships").doc(membershipId).set(membership);
  const fencePath = "authorization/restrictiveFences/membership/" + membershipId;
  t.after(async () => {
    await deleteChurchDocuments(db, churchId);
    await rtdb.ref("churches/" + churchId).remove();
    await rtdb.ref(fencePath).remove();
    await deleteApp(app);
  });

  const loadCurrentMembershipEvent = async (scope) => {
    const snapshot = await db.collection("memberships").doc(scope.subjectId).get();
    if (!snapshot.exists) return null;
    const current = { membershipId: snapshot.id, ...snapshot.data() };
    return buildAuthorizationOutboxEvent({
      kind: "membership",
      churchId,
      subjectId: membershipId,
      revision: current.permissionsRevision,
      record: buildMembershipAuthorizationRecord({ membership: current }),
    });
  };
  let now = Date.now();
  const firstProcess = createRestrictiveAuthorizationFenceCoordinator({
    getFirestore: () => db,
    getRealtimeDatabase: () => rtdb,
    loadAuthorizationEvent: loadCurrentMembershipEvent,
    now: () => now,
    leaseMs: 10,
  });
  const operation = await firstProcess.begin({ kind: "membership", churchId, subjectId: membershipId });
  now += 20;
  const restartedProcess = createRestrictiveAuthorizationFenceCoordinator({
    getFirestore: () => db,
    getRealtimeDatabase: () => rtdb,
    loadAuthorizationEvent: loadCurrentMembershipEvent,
    now: () => now,
    leaseMs: 10,
  });
  assert.deepEqual(await restartedProcess.recoverDue({ limit: 5 }), { scanned: 1, recovered: 1 });
  assert.equal((await rtdb.ref("churches/" + churchId + "/authorization/members/" + membershipId).get()).val().permissionsRevision, 4);
  assert.equal((await rtdb.ref(fencePath).get()).val(), null);
  assert.equal((await db.collection("authorizationFenceOperations").doc(operation.scopeKey).get()).data().status, "aborted");
});

test("a Firestore mutation failure releases its pre-fence from the unchanged authority", {
  skip: !enabled,
}, async (t) => {
  const { app, db, rtdb } = createEmulators();
  const churchId = "authz_fence_abort_" + randomUUID().replaceAll("-", "");
  const membershipId = churchId + "_member";
  await db.collection("memberships").doc(membershipId).set({
    membershipId,
    churchId,
    userId: "fence-abort-member",
    status: "active",
    role: "member",
    permissionsRevision: 8,
  });
  const fencePath = "authorization/restrictiveFences/membership/" + membershipId;
  const authorityPath = "churches/" + churchId + "/authorization/members/" + membershipId;
  t.after(async () => {
    await deleteChurchDocuments(db, churchId);
    await rtdb.ref("churches/" + churchId).remove();
    await rtdb.ref(fencePath).remove();
    await deleteApp(app);
  });

  const loadCurrentMembershipEvent = async (scope) => {
    const snapshot = await db.collection("memberships").doc(scope.subjectId).get();
    if (!snapshot.exists) return null;
    const current = { membershipId: snapshot.id, ...snapshot.data() };
    return buildAuthorizationOutboxEvent({
      kind: "membership",
      churchId,
      subjectId: membershipId,
      revision: current.permissionsRevision,
      record: buildMembershipAuthorizationRecord({ membership: current }),
    });
  };
  const fences = createRestrictiveAuthorizationFenceCoordinator({
    getFirestore: () => db,
    getRealtimeDatabase: () => rtdb,
    loadAuthorizationEvent: loadCurrentMembershipEvent,
  });
  const operation = await fences.begin({ kind: "membership", churchId, subjectId: membershipId });
  assert.equal((await rtdb.ref(fencePath).get()).val()?.operationId, operation.operationId);

  await assert.rejects(db.runTransaction(async (transaction) => {
    await fences.getForTransaction(transaction, db, operation);
    throw new Error("injected_firestore_mutation_failure");
  }), /injected_firestore_mutation_failure/);
  assert.equal((await db.collection("memberships").doc(membershipId).get()).get("permissionsRevision"), 8);
  assert.equal((await rtdb.ref(fencePath).get()).val()?.active, true);

  assert.equal(await fences.recoverOperation(operation, { force: true }), true);
  assert.equal((await db.collection("authorizationFenceOperations").doc(operation.scopeKey).get()).get("status"), "aborted");
  assert.equal((await rtdb.ref(authorityPath).get()).val()?.permissionsRevision, 8);
  assert.equal((await rtdb.ref(authorityPath).get()).val()?.active, true);
  assert.equal((await rtdb.ref(fencePath).get()).val(), null);
  await fences.assertClear([{ kind: "membership", churchId, subjectId: membershipId }]);
});

test("a committed revocation remains fenced through an RTDB outage and recovers on retry", {
  skip: !enabled,
}, async (t) => {
  const { app, db, rtdb } = createEmulators();
  const churchId = "authz_fence_outage_" + randomUUID().replaceAll("-", "");
  const membershipId = churchId + "_member";
  const membershipRef = db.collection("memberships").doc(membershipId);
  await membershipRef.set({
    membershipId,
    churchId,
    userId: "fence-outage-member",
    status: "active",
    role: "member",
    permissionsRevision: 1,
  });
  const fencePath = "authorization/restrictiveFences/membership/" + membershipId;
  const authorityPath = "churches/" + churchId + "/authorization/members/" + membershipId;
  t.after(async () => {
    await deleteChurchDocuments(db, churchId);
    await rtdb.ref("churches/" + churchId).remove();
    await rtdb.ref(fencePath).remove();
    await deleteApp(app);
  });

  const loadCurrentMembershipEvent = async (scope) => {
    const snapshot = await db.collection("memberships").doc(scope.subjectId).get();
    if (!snapshot.exists) return null;
    const current = { membershipId: snapshot.id, ...snapshot.data() };
    return buildAuthorizationOutboxEvent({
      kind: "membership",
      churchId,
      subjectId: membershipId,
      revision: current.permissionsRevision,
      record: buildMembershipAuthorizationRecord({ membership: current }),
    });
  };
  let rtdbAvailable = true;
  const fences = createRestrictiveAuthorizationFenceCoordinator({
    getFirestore: () => db,
    getRealtimeDatabase: () => rtdbAvailable ? rtdb : null,
    loadAuthorizationEvent: loadCurrentMembershipEvent,
  });
  const operation = await fences.begin({ kind: "membership", churchId, subjectId: membershipId });
  const revokedMembership = { ...((await membershipRef.get()).data()), status: "removed", permissionsRevision: 2 };
  const event = buildAuthorizationOutboxEvent({
    kind: "membership",
    churchId,
    subjectId: membershipId,
    revision: 2,
    record: buildMembershipAuthorizationRecord({ membership: revokedMembership }),
  });
  const fencedEvent = await db.runTransaction(async (transaction) => {
    const operationRef = await fences.getForTransaction(transaction, db, operation);
    const decorated = fences.commitInTransaction(transaction, operation, operationRef, event);
    transaction.update(membershipRef, { status: "removed", permissionsRevision: 2 });
    transaction.create(db.collection("authorizationOutbox").doc(event.eventId), decorated);
    return decorated;
  });
  const worker = createAuthorizationOutboxWorker({
    getFirestore: () => db,
    getRealtimeDatabase: () => rtdbAvailable ? rtdb : null,
    finalizeRestrictiveFence: fences.finalizeEvent,
  });

  rtdbAvailable = false;
  assert.equal(await worker.processEvent(event.eventId), "retry");
  assert.equal((await db.collection("authorizationOutbox").doc(event.eventId).get()).get("status"), "pending");
  assert.equal((await rtdb.ref(fencePath).get()).val()?.active, true);
  await assert.rejects(fences.assertClear([{ kind: "membership", churchId, subjectId: membershipId }]), {
    code: "AUTHORIZATION_UNAVAILABLE",
  });

  rtdbAvailable = true;
  await db.collection("authorizationOutbox").doc(event.eventId).update({
    nextAttemptAt: new Date(Date.now() - 1_000).toISOString(),
  });
  assert.equal(await worker.processEvent(fencedEvent.eventId), "delivered");
  assert.equal((await rtdb.ref(authorityPath).get()).val()?.active, false);
  assert.equal((await rtdb.ref(fencePath).get()).val(), null);
  assert.equal((await db.collection("authorizationFenceOperations").doc(operation.scopeKey).get()).get("status"), "delivered");
  await fences.assertClear([{ kind: "membership", churchId, subjectId: membershipId }]);
});

test("independent recovery workers reconcile one expired fence only once", {
  skip: !enabled,
}, async (t) => {
  const { app, db, rtdb } = createEmulators();
  const churchId = "authz_fence_workers_" + randomUUID().replaceAll("-", "");
  const membershipId = churchId + "_member";
  await db.collection("memberships").doc(membershipId).set({
    membershipId,
    churchId,
    userId: "fence-workers-member",
    status: "active",
    role: "member",
    permissionsRevision: 3,
  });
  const fencePath = "authorization/restrictiveFences/membership/" + membershipId;
  t.after(async () => {
    await deleteChurchDocuments(db, churchId);
    await rtdb.ref("churches/" + churchId).remove();
    await rtdb.ref(fencePath).remove();
    await deleteApp(app);
  });

  const loadCurrentMembershipEvent = async (scope) => {
    const snapshot = await db.collection("memberships").doc(scope.subjectId).get();
    if (!snapshot.exists) return null;
    const current = { membershipId: snapshot.id, ...snapshot.data() };
    return buildAuthorizationOutboxEvent({
      kind: "membership",
      churchId,
      subjectId: membershipId,
      revision: current.permissionsRevision,
      record: buildMembershipAuthorizationRecord({ membership: current }),
    });
  };
  let now = Date.now();
  const createWorker = () => createRestrictiveAuthorizationFenceCoordinator({
    getFirestore: () => db,
    getRealtimeDatabase: () => rtdb,
    loadAuthorizationEvent: loadCurrentMembershipEvent,
    now: () => now,
    leaseMs: 10,
  });
  const owner = createWorker();
  const operation = await owner.begin({ kind: "membership", churchId, subjectId: membershipId });
  now += 20;
  const [workerA, workerB] = [createWorker(), createWorker()];
  const results = await Promise.all([workerA.recoverDue({ limit: 5 }), workerB.recoverDue({ limit: 5 })]);
  assert.equal(results.reduce((sum, result) => sum + result.recovered, 0), 1);
  assert.equal((await db.collection("authorizationFenceOperations").doc(operation.scopeKey).get()).get("status"), "aborted");
  assert.equal((await rtdb.ref(fencePath).get()).val(), null);
  assert.equal((await rtdb.ref("churches/" + churchId + "/authorization/members/" + membershipId).get()).val()?.permissionsRevision, 3);
});

test("a timed-out RTDB transaction that completes late cannot replace newer authority", {
  skip: !enabled,
}, async (t) => {
  const { app, db, rtdb } = createEmulators();
  const churchId = "authz_timeout_" + randomUUID().replaceAll("-", "");
  const membershipId = churchId + "_member";
  const path = "churches/" + churchId + "/authorization/members/" + membershipId;
  t.after(async () => {
    await deleteChurchDocuments(db, churchId);
    await rtdb.ref("churches/" + churchId).remove();
    await deleteApp(app);
  });

  const membership = {
    membershipId,
    churchId,
    userId: "timeout-member",
    status: "active",
    permissionsRevision: 1,
  };
  const oldEvent = buildAuthorizationOutboxEvent({
    kind: "membership",
    churchId,
    subjectId: membershipId,
    revision: 1,
    record: buildMembershipAuthorizationRecord({ membership }),
  });
  const newEvent = buildAuthorizationOutboxEvent({
    kind: "membership",
    churchId,
    subjectId: membershipId,
    revision: 2,
    record: buildMembershipAuthorizationRecord({
      membership: { ...membership, permissionsRevision: 2, controllerAccess: "view" },
    }),
  });
  await Promise.all([
    db.collection("authorizationOutbox").doc(oldEvent.eventId).set(oldEvent),
    db.collection("authorizationOutbox").doc(newEvent.eventId).set(newEvent),
  ]);

  let releaseDelayedTransaction;
  let delayed = false;
  const delayedRealtimeDatabase = {
    ref(targetPath) {
      const reference = rtdb.ref(targetPath);
      return {
        transaction(update) {
          if (targetPath === path && !delayed) {
            delayed = true;
            return new Promise((resolve, reject) => {
              releaseDelayedTransaction = () => reference.transaction(update).then((result) => {
                resolve(result);
                return result;
              }, reject);
            });
          }
          return reference.transaction(update);
        },
      };
    },
  };
  const delayedWorker = createAuthorizationOutboxWorker({
    getFirestore: () => db,
    getRealtimeDatabase: () => delayedRealtimeDatabase,
    deliveryTimeoutMs: 40,
  });
  assert.equal(await delayedWorker.processEvent(oldEvent.eventId), "retry");
  assert.equal((await db.collection("authorizationOutbox").doc(oldEvent.eventId).get()).get("lastErrorCode"), "authorization_delivery_timeout");

  const currentWorker = createAuthorizationOutboxWorker({ getFirestore: () => db, getRealtimeDatabase: () => rtdb });
  assert.equal(await currentWorker.processEvent(newEvent.eventId), "delivered");
  const lateResult = await releaseDelayedTransaction();
  assert.equal(lateResult.committed, false);
  assert.equal((await rtdb.ref(path).get()).val()?.permissionsRevision, 2);

  await db.collection("authorizationOutbox").doc(oldEvent.eventId).update({
    nextAttemptAt: new Date(Date.now() - 1_000).toISOString(),
  });
  assert.equal(await currentWorker.processEvent(oldEvent.eventId), "superseded");
  assert.equal((await rtdb.ref(path).get()).val()?.permissionsRevision, 2);
});

test("Firestore acknowledgement failure after RTDB delivery is repaired idempotently", {
  skip: !enabled,
}, async (t) => {
  const { app, db, rtdb } = createEmulators();
  const churchId = "authz_ack_retry_" + randomUUID().replaceAll("-", "");
  const membershipId = churchId + "_member";
  const path = "churches/" + churchId + "/authorization/members/" + membershipId;
  t.after(async () => {
    await deleteChurchDocuments(db, churchId);
    await rtdb.ref("churches/" + churchId).remove();
    await deleteApp(app);
  });
  const event = buildAuthorizationOutboxEvent({
    kind: "membership",
    churchId,
    subjectId: membershipId,
    revision: 1,
    record: buildMembershipAuthorizationRecord({
      membership: { membershipId, churchId, userId: "ack-retry-member", status: "active", permissionsRevision: 1 },
    }),
  });
  await db.collection("authorizationOutbox").doc(event.eventId).set(event);

  let rtdbDelivered = false;
  let failDeliveredAcknowledgement = true;
  const observedDb = new Proxy(db, {
    get(target, key) {
      if (key === "runTransaction") {
        return (...args) => {
          if (rtdbDelivered && failDeliveredAcknowledgement) {
            failDeliveredAcknowledgement = false;
            const error = new Error("injected_firestore_ack_failure");
            error.code = "unavailable";
            throw error;
          }
          return target.runTransaction(...args);
        };
      }
      const value = target[key];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const observedRtdb = {
    ref(targetPath) {
      const reference = rtdb.ref(targetPath);
      return {
        transaction: async (update) => {
          const result = await reference.transaction(update);
          if (targetPath === path) rtdbDelivered = true;
          return result;
        },
      };
    },
  };
  const worker = createAuthorizationOutboxWorker({
    getFirestore: () => observedDb,
    getRealtimeDatabase: () => observedRtdb,
  });

  assert.equal(await worker.processEvent(event.eventId), "retry");
  assert.equal((await rtdb.ref(path).get()).val()?.permissionsRevision, 1);
  const pending = await db.collection("authorizationOutbox").doc(event.eventId).get();
  assert.equal(pending.get("status"), "pending");
  assert.equal(pending.get("lastErrorCode"), "unavailable");
  await db.collection("authorizationOutbox").doc(event.eventId).update({
    nextAttemptAt: new Date(Date.now() - 1_000).toISOString(),
  });

  const recoveryWorker = createAuthorizationOutboxWorker({ getFirestore: () => db, getRealtimeDatabase: () => rtdb });
  assert.equal(await recoveryWorker.processEvent(event.eventId), "delivered");
  assert.equal((await db.collection("authorizationOutbox").doc(event.eventId).get()).get("deliveryResult"), "delivered");
  assert.equal((await rtdb.ref(path).get()).val()?.permissionsRevision, 1);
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
