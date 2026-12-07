process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
process.env.FIREBASE_PROJECT_ID = "";
process.env.FIREBASE_CLIENT_EMAIL = "";
process.env.FIREBASE_PRIVATE_KEY = "";
process.env.RESEND_API_KEY = "";

import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

const auth = await import("../authService.js");
const enabled = (process.env.WORSHIPSYNC_SERVER_TEST_MODE === "emulator" && Boolean(process.env.FIRESTORE_EMULATOR_HOST));
const response = () => ({
  statusCode: 200,
  payload: null,
  status(code) { this.statusCode = code; return this; },
  json(payload) { this.payload = payload; return this; },
  set() { return this; },
});

test("Firestore church registration resumes owner-bound CouchDB work and protects committed membership", { skip: !enabled }, async (t) => {
  const suffix = randomUUID();
  const projectId = "demo-worshipsync";
  const app = initializeApp({ projectId }, `church-create-${suffix}`);
  const db = getFirestore(app);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(":");
  db.settings({ host, port: Number(port), ssl: false });
  const uid = `church-create-user-${suffix}`;
  const email = `${suffix}@example.test`;
  const attemptId = "00000000-0000-4000-8000-000000000001";
  const token = `token-${suffix}`;
  const responseFor = async (body = {}) => {
    const result = response();
    await auth.authHandlers.createChurchAccount({
      body: {
        churchName: "Recovery Church",
        adminName: "Recovery Admin",
        idToken: token,
        provisioningAttemptId: attemptId,
        deviceId: `device-${suffix}`,
        platform: "test",
        deviceLabel: "Recovery device",
        ...body,
      },
      headers: {},
      ip: `church-create-${suffix}`,
    }, result);
    return result;
  };
  const databases = new Set();
  const outlines = new Set();
  let databaseCreates = 0;
  let outlineCreates = 0;
  let failAfterOutlineCreate = true;
  const emails = [];

  auth.setServerFirestoreForTests(db);
  auth.setVerifyIdTokenForServerTests(async () => ({ uid, email, name: "Recovery Admin", email_verified: true }));
  auth.setFirebaseAuthForServerTests({ getUser: async userId => ({ uid: userId }), updateUser: async () => {} });
  auth.setSendEmailForServerTests(async message => { emails.push(message); });
  auth.setChurchContentDatabaseProvisionersForServerTests({
    ensureDatabase: async churchId => {
      if (!databases.has(churchId)) { databases.add(churchId); databaseCreates += 1; }
    },
    provisionInitialOutline: async churchId => {
      if (!outlines.has(churchId)) { outlines.add(churchId); outlineCreates += 1; }
      if (failAfterOutlineCreate) {
        failAfterOutlineCreate = false;
        throw new Error("response lost after the outline was created");
      }
    },
  });
  t.after(async () => {
    auth.setServerFirestoreForTests(null);
    auth.setVerifyIdTokenForServerTests(null);
    auth.setFirebaseAuthForServerTests(null);
    auth.setSendEmailForServerTests(null);
    auth.setChurchContentDatabaseProvisionersForServerTests(null);
    await db.terminate();
    await deleteApp(app);
  });

  const failed = await responseFor();
  assert.equal(failed.statusCode, 500);
  assert.match(failed.payload.errorMessage, /response lost after the outline was created/);
  const attempts = await db.collection(auth.COLLECTIONS.churchCreationAttempts)
    .where("uid", "==", uid).limit(2).get();
  assert.equal(attempts.size, 1, "the test owner has exactly one durable registration attempt");
  const attempt = attempts.docs[0];
  const churchId = attempt.id;
  const ownChurches = () => db.collection(auth.COLLECTIONS.churches)
    .where("createdByUid", "==", uid).get();
  const ownMemberships = () => db.collection(auth.COLLECTIONS.memberships)
    .where("userId", "==", uid).get();
  assert.equal(attempt.get("status"), "provisioning");
  assert.equal((await db.collection(auth.COLLECTIONS.churches).doc(churchId).get()).exists, false);
  assert.equal((await ownMemberships()).size, 0);

  const recovered = await responseFor();
  assert.equal(recovered.statusCode, 200, JSON.stringify(recovered.payload));
  assert.equal(recovered.payload.success, true);
  assert.equal(databaseCreates, 1);
  assert.equal(outlineCreates, 1);
  assert.equal((await ownChurches()).size, 1);
  assert.equal((await ownMemberships()).size, 1);
  assert.equal((await db.collection(auth.COLLECTIONS.churchCreationAttempts).doc(attempt.id).get()).get("status"), "committed");

  const repeated = await responseFor();
  assert.equal(repeated.statusCode, 200, JSON.stringify(repeated.payload));
  assert.equal(databaseCreates, 1);
  assert.equal(outlineCreates, 1);
  assert.equal((await ownChurches()).size, 1);
  assert.equal((await ownMemberships()).size, 1);
  assert.equal(emails.length, 2);

  auth.setVerifyIdTokenForServerTests(async () => ({
    uid: `different-user-${suffix}`, email, name: "Other Admin", email_verified: true,
  }));
  const otherOwner = await responseFor({ churchName: "Other Church", adminName: "Other Admin" });
  assert.equal(otherOwner.statusCode, 409);
  assert.equal((await ownChurches()).size, 1);
  assert.equal((await ownMemberships()).size, 1);
});
