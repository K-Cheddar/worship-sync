process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT ||= "1";
process.env.FIREBASE_PROJECT_ID = "";
process.env.FIREBASE_CLIENT_EMAIL = "";
process.env.FIREBASE_PRIVATE_KEY = "";

import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import * as auth from "../authService.js";

if (process.env.FIRESTORE_EMULATOR_REQUIRED === "true" && !process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error("FIRESTORE_EMULATOR_REQUIRED is set but FIRESTORE_EMULATOR_HOST is missing.");
}

const { COLLECTIONS: C, authHandlers } = auth;
let counter = 0;

const response = () => ({
  statusCode: 200,
  status(code) { this.statusCode = code; return this; },
  json(payload) { this.payload = payload; return this; },
  set() { return this; },
});

const call = async (handler, context, { params = {}, body = {} } = {}) => {
  const result = response();
  await handler({
    session: context.session,
    headers: context.headers,
    params: { churchId: context.churchId, ...params },
    body,
  }, result);
  return result;
};

const createEmulator = async () => {
  const app = initializeApp(
    { projectId: process.env.GCLOUD_PROJECT || "worshipsync-admin-transaction-tests" },
    `admin-transaction-test-${++counter}-${randomUUID()}`,
  );
  const db = getFirestore(app);
  auth.setServerFirestoreForTests(db);
  return { app, db };
};

const seedChurch = async (db, churchId, userIds) => {
  await db.collection(C.churches).doc(churchId).set({
    churchId,
    name: "Synthetic transaction test church",
    status: "active",
    adminCount: userIds.length,
    contentDatabaseKey: `db_${churchId}`,
    recoveryEmail: "audit@example.test",
  });
  await Promise.all(userIds.map(async (userId) => {
    const role = userId.includes("_admin") ? "admin" : "member";
    await Promise.all([
      db.collection(C.users).doc(userId).set({
        uid: userId,
        churchId,
        email: `${userId}@example.test`,
        primaryEmail: `${userId}@example.test`,
        displayName: userId,
      }),
      db.collection(C.memberships).doc(`${churchId}_${userId}`).set({
        membershipId: `${churchId}_${userId}`,
        churchId,
        userId,
        role,
        status: "active",
        controllerAccess: "full",
        appAccess: "full",
        permissions: { teams: "none", services: "none", teamScopes: {} },
      }),
    ]);
  }));
};

const adminContext = async (churchId, userId) => {
  const context = {
    churchId,
    session: {
      auth: { sessionKind: "human", userId, churchId, issuedAt: Date.now() },
      destroy(callback) { callback?.(); },
      regenerate(callback) { delete this.auth; callback?.(); },
    },
    headers: {},
  };
  const me = await call(authHandlers.getAuthMe, context);
  assert.equal(me.statusCode, 200);
  context.headers["x-csrf-token"] = me.payload.csrfToken;
  return context;
};

test("Firestore emulator enforces final-admin invariant across concurrent reductions and commits audit atomically", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async (t) => {
  const { app, db } = await createEmulator();
  const churchId = `admin_tx_${randomUUID().replaceAll("-", "")}`;
  const adminAId = `${churchId}_adminA`;
  const adminBId = `${churchId}_adminB`;
  const memberAId = `${churchId}_memberA`;
  const memberBId = `${churchId}_memberB`;
  t.after(async () => {
    auth.setServerFirestoreForTests(null);
    for (const collection of [C.users, C.memberships, C.securityEvents, C.churches]) {
      const snapshot = await db.collection(collection)
        .where("churchId", "==", churchId)
        .get();
      await Promise.all(snapshot.docs.map((document) => document.ref.delete()));
    }
    await deleteApp(app);
  });
  await seedChurch(db, churchId, [adminAId, adminBId, memberAId, memberBId]);
  const adminA = await adminContext(churchId, adminAId);
  const adminB = await adminContext(churchId, adminBId);

  const concurrent = await Promise.all([
    call(authHandlers.removeAdmin, adminA, { params: { userId: adminBId } }),
    call(authHandlers.removeMember, adminB, { params: { userId: adminAId } }),
  ]);
  assert.equal(concurrent.filter((result) => result.statusCode === 200).length, 1);
  assert.ok(concurrent.every((result) => [200, 400, 404].includes(result.statusCode)));
  let memberships = await db.collection(C.memberships)
    .where("churchId", "==", churchId)
    .where("status", "==", "active")
    .get();
  let admins = memberships.docs.filter((document) => document.get("role") === "admin");
  assert.equal(admins.length, 1);
  let church = await db.collection(C.churches).doc(churchId).get();
  assert.equal(church.get("adminCount"), 1);
  let audit = await db.collection(C.securityEvents)
    .where("churchId", "==", churchId)
    .get();
  assert.equal(audit.docs.filter((document) => document.get("type") === "admin_removed").length, 1);

  const soleAdmin = admins[0].get("userId") === adminAId ? adminA : adminB;
  const memberRemovals = await Promise.all([
    call(authHandlers.removeMember, soleAdmin, { params: { userId: memberAId } }),
    call(authHandlers.removeMember, soleAdmin, { params: { userId: memberBId } }),
  ]);
  assert.deepEqual(memberRemovals.map((result) => result.statusCode), [200, 200]);
  church = await db.collection(C.churches).doc(churchId).get();
  assert.equal(church.get("adminCount"), 1);

  const crossChurch = await call(authHandlers.removeMember, soleAdmin, {
    params: { churchId: "different-church", userId: adminBId },
  });
  assert.equal(crossChurch.statusCode, 403);

  memberships = await db.collection(C.memberships)
    .where("churchId", "==", churchId)
    .where("status", "==", "active")
    .get();
  admins = memberships.docs.filter((document) => document.get("role") === "admin");
  assert.equal(admins.length, 1);
});

test("Firestore emulator rolls back a membership mutation when its in-transaction audit write fails", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async (t) => {
  const { app, db } = await createEmulator();
  const churchId = `admin_audit_fail_${randomUUID().replaceAll("-", "")}`;
  const adminAId = `${churchId}_adminA`;
  const adminBId = `${churchId}_adminB`;
  t.after(async () => {
    auth.setServerFirestoreForTests(null);
    for (const collection of [C.users, C.memberships, C.securityEvents, C.churches]) {
      const snapshot = await db.collection(collection)
        .where("churchId", "==", churchId)
        .get();
      await Promise.all(snapshot.docs.map((document) => document.ref.delete()));
    }
    await deleteApp(app);
  });
  await seedChurch(db, churchId, [adminAId, adminBId]);
  const adminA = await adminContext(churchId, adminAId);
  const failingDb = new Proxy(db, {
    get(target, property) {
      if (property === "runTransaction") {
        return (callback, options) => target.runTransaction((transaction) =>
          callback(new Proxy(transaction, {
            get(transactionTarget, transactionProperty) {
              if (transactionProperty === "set") {
                return (reference, ...args) => {
                  if (reference.path.startsWith(`${C.securityEvents}/`)) {
                    throw new Error("Synthetic audit write failure");
                  }
                  return transactionTarget.set(reference, ...args);
                };
              }
              const value = Reflect.get(transactionTarget, transactionProperty, transactionTarget);
              return typeof value === "function" ? value.bind(transactionTarget) : value;
            },
          })), options);
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  auth.setServerFirestoreForTests(failingDb);
  const result = await call(authHandlers.removeAdmin, adminA, {
    params: { userId: adminBId },
  });
  assert.equal(result.statusCode, 500);

  auth.setServerFirestoreForTests(db);
  const target = await db.collection(C.memberships).doc(`${churchId}_${adminBId}`).get();
  assert.equal(target.get("role"), "admin");
  const audits = await db.collection(C.securityEvents)
    .where("churchId", "==", churchId)
    .get();
  assert.equal(audits.size, 0);
});

test("Firestore emulator serializes competing admin reductions and preserves one active admin", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async (t) => {
  const { app, db } = await createEmulator();
  const churchId = `admin_demotion_race_${randomUUID().replaceAll("-", "")}`;
  const adminAId = `${churchId}_adminA`;
  const adminBId = `${churchId}_adminB`;
  t.after(async () => {
    auth.setServerFirestoreForTests(null);
    for (const collection of [C.users, C.memberships, C.securityEvents, C.churches]) {
      const snapshot = await db.collection(collection)
        .where("churchId", "==", churchId)
        .get();
      await Promise.all(snapshot.docs.map((document) => document.ref.delete()));
    }
    await deleteApp(app);
  });
  await seedChurch(db, churchId, [adminAId, adminBId]);
  const adminA = await adminContext(churchId, adminAId);
  const adminB = await adminContext(churchId, adminBId);

  const attempts = await Promise.all([
    call(authHandlers.removeAdmin, adminA, { params: { userId: adminBId } }),
    call(authHandlers.removeAdmin, adminB, { params: { userId: adminAId } }),
  ]);
  assert.equal(attempts.filter((result) => result.statusCode === 200).length, 1);
  assert.ok(attempts.every((result) => [200, 400, 404].includes(result.statusCode)));

  const remainingMemberships = await db.collection(C.memberships)
    .where("churchId", "==", churchId)
    .where("status", "==", "active")
    .get();
  const remainingAdmins = remainingMemberships.docs.filter((document) => document.get("role") === "admin");
  assert.equal(remainingAdmins.length, 1);
  assert.equal((await db.collection(C.churches).doc(churchId).get()).get("adminCount"), 1);
  const soleAdminId = remainingAdmins[0].get("userId");
  const soleAdmin = soleAdminId === adminAId ? adminA : adminB;
  const finalAdminAttempt = await call(authHandlers.removeAdmin, soleAdmin, {
    params: { userId: soleAdminId },
  });
  assert.notEqual(finalAdminAttempt.statusCode, 200);
  assert.match(finalAdminAttempt.payload.errorMessage, /own admin access/i);
  assert.equal((await db.collection(C.churches).doc(churchId).get()).get("adminCount"), 1);
  const audit = await db.collection(C.securityEvents)
    .where("churchId", "==", churchId)
    .get();
  assert.equal(audit.docs.filter((document) => document.get("type") === "admin_removed").length, 1);
});

test("Firestore transaction rejects a stale reduction that would remove the final active admin", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async (t) => {
  const { app, db } = await createEmulator();
  const churchId = `admin_final_stale_${randomUUID().replaceAll("-", "")}`;
  const adminAId = `${churchId}_adminA`;
  const adminBId = `${churchId}_adminB`;
  t.after(async () => {
    auth.setServerFirestoreForTests(null);
    for (const collection of [C.users, C.memberships, C.securityEvents, C.churches]) {
      const snapshot = await db.collection(collection)
        .where("churchId", "==", churchId)
        .get();
      await Promise.all(snapshot.docs.map((document) => document.ref.delete()));
    }
    await deleteApp(app);
  });
  await seedChurch(db, churchId, [adminAId, adminBId]);
  const adminA = await adminContext(churchId, adminAId);
  const originalRunTransaction = db.runTransaction.bind(db);
  let reductionRaceInjected = false;
  db.runTransaction = async (callback, options) => {
    if (!reductionRaceInjected) {
      reductionRaceInjected = true;
      await Promise.all([
        db.collection(C.memberships).doc(`${churchId}_${adminAId}`).update({ role: "member" }),
        db.collection(C.churches).doc(churchId).update({ adminCount: 1 }),
      ]);
    }
    return originalRunTransaction(callback, options);
  };

  const result = await call(authHandlers.removeAdmin, adminA, {
    params: { userId: adminBId },
  });
  assert.equal(reductionRaceInjected, true);
  assert.equal(result.statusCode, 400);
  assert.match(result.payload.errorMessage, /last admin/i);
  const target = await db.collection(C.memberships).doc(`${churchId}_${adminBId}`).get();
  assert.equal(target.get("role"), "admin");
  const church = await db.collection(C.churches).doc(churchId).get();
  assert.equal(church.get("adminCount"), 1);
  const audits = await db.collection(C.securityEvents)
    .where("churchId", "==", churchId)
    .get();
  assert.equal(audits.docs.filter((document) => document.get("type") === "admin_removed").length, 0);
});

test("Firestore emulator preserves the existing admin recovery promotion and accurate count", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async (t) => {
  const { app, db } = await createEmulator();
  const churchId = `admin_recovery_${randomUUID().replaceAll("-", "")}`;
  const userId = `${churchId}_member`;
  const membershipId = `${churchId}_${userId}`;
  const requestId = `${churchId}_request`;
  const mediaTeamId = `${churchId}_media`;
  const foreignTeamId = `${churchId}_foreign`;
  const token = `${churchId}_recovery-token`;
  const tokenHash = createHash("sha256").update(token).digest("hex");
  t.after(async () => {
    auth.setServerFirestoreForTests(null);
    for (const collection of [
      C.users,
      C.memberships,
      C.securityEvents,
      C.churches,
      C.adminRecoveryRequests,
      C.teams,
    ]) {
      const snapshot = await db.collection(collection)
        .where("churchId", "==", churchId)
        .get();
      await Promise.all(snapshot.docs.map((document) => document.ref.delete()));
    }
    await Promise.all([
      db.collection(C.teams).doc(mediaTeamId).delete(),
      db.collection(C.teams).doc(foreignTeamId).delete(),
    ]);
    await deleteApp(app);
  });
  await db.collection(C.churches).doc(churchId).set({
    churchId,
    name: "Synthetic recovery church",
    status: "needs-admin",
    adminCount: 0,
    contentDatabaseKey: `db_${churchId}`,
    recoveryEmail: "audit@example.test",
  });
  await db.collection(C.users).doc(userId).set({ uid: userId, email: `${userId}@example.test` });
  await db.collection(C.memberships).doc(membershipId).set({
    membershipId,
    churchId,
    userId,
    role: "member",
    status: "active",
    controllerAccess: "none",
    appAccess: "member",
    permissions: {
      teams: "none",
      services: "none",
      teamScopes: { [mediaTeamId]: "edit", [foreignTeamId]: "edit" },
      boards: { moderate: true },
    },
    notifications: { scheduleResponses: "off" },
  });
  await Promise.all([
    db.collection(C.teams).doc(mediaTeamId).set({ teamId: mediaTeamId, churchId }),
    db.collection(C.teams).doc(foreignTeamId).set({ teamId: foreignTeamId, churchId: "other-church" }),
    db.collection(C.adminRecoveryRequests).doc(requestId).set({
      requestId,
      churchId,
      requesterUid: userId,
      tokenHash,
      status: "pending",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    }),
  ]);

  const result = await call(authHandlers.confirmRecovery, {
    churchId,
    session: {},
    headers: {},
  }, { body: { token } });
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.payload, { success: true, churchId });

  const membership = await db.collection(C.memberships).doc(membershipId).get();
  assert.equal(membership.get("role"), "admin");
  assert.equal(membership.get("controllerAccess"), "full");
  assert.deepEqual(membership.get("permissions"), {
    teams: "edit",
    services: "edit",
    teamScopes: { [mediaTeamId]: "edit" },
    boards: { moderate: true },
  });
  assert.deepEqual(membership.get("notifications"), { scheduleResponses: "off" });
  const church = await db.collection(C.churches).doc(churchId).get();
  assert.equal(church.get("adminCount"), 1);
  assert.equal(church.get("status"), "active");
  assert.equal((await db.collection(C.adminRecoveryRequests).doc(requestId).get()).get("status"), "approved");
  const audits = await db.collection(C.securityEvents)
    .where("churchId", "==", churchId)
    .get();
  assert.equal(audits.docs.filter((document) => document.get("type") === "admin_recovery_approved").length, 1);
});
