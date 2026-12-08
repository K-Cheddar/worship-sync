process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
process.env.FIREBASE_PROJECT_ID = "";
process.env.FIREBASE_CLIENT_EMAIL = "";
process.env.FIREBASE_PRIVATE_KEY = "";

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import express from "express";
import session from "express-session";
import test from "node:test";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getDatabase } from "firebase-admin/database";
import { getFirestore } from "firebase-admin/firestore";
import { createAuthorizationBackfill } from "./authorizationBackfill.js";
import { createAuthorizationOutboxWorker } from "./authorizationOutboxWorker.js";
import {
  buildAuthorizationOutboxEvent,
  buildTrustedDeviceAuthorizationRecord,
} from "./authorizationRevisions.js";

const emulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
const enabled = Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST);
const issuanceEnabled = Boolean(
  process.env.FIREBASE_AUTH_EMULATOR_HOST &&
  process.env.FIRESTORE_EMULATOR_HOST &&
  process.env.FIREBASE_DATABASE_EMULATOR_HOST,
);
if (process.env.AUTHZ_EMULATORS_REQUIRED === "true" && !enabled) {
  throw new Error("The authorization integration test requires the Firebase Auth emulator.");
}

const authService = await import("../authService.js");

const encodeSegment = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const createUnsignedTestCustomToken = (uid, claims) => {
  const issuedAt = Math.floor(Date.now() / 1000);
  const projectId = process.env.GCLOUD_PROJECT || "demo-worshipsync-authz";
  const header = encodeSegment({ alg: "none", typ: "JWT" });
  const payload = encodeSegment({
    iss: "authz-emulator-test@example.com",
    sub: "authz-emulator-test@example.com",
    aud: "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit",
    iat: issuedAt,
    exp: issuedAt + 3600,
    uid,
    claims,
  });
  return `${header}.${payload}.`;
};

const decodePayload = (token) => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));

const exchangeCustomToken = async (customToken) => {
  const response = await fetch(
    `http://${emulatorHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake-api-key`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: customToken, returnSecureToken: true }),
    },
  );
  const body = await response.json();
  assert.equal(response.ok, true, `Firebase Auth emulator exchange failed: ${JSON.stringify(body)}`);
  return body;
};

test("Firebase Auth exchange preserves credential-scoped realtime claims and refreshes identity", {
  skip: !enabled,
}, async () => {
  const projectId = process.env.GCLOUD_PROJECT || "demo-worshipsync-authz";
  const userId = "firebase-human-principal";
  const credentialIds = ["credential-one", "credential-two"];
  const claims = (applicationCredentialId) => ({
    worshipsyncRealtime: true,
    sessionKind: "human",
    churchId: "church-authz-test",
    principalUserId: userId,
    membershipId: "church-authz-test_firebase-human-principal",
    permissionsRevision: 4,
    applicationCredentialId,
    applicationCredentialRevision: 3,
    deviceId: "trusted-device-authz-test",
    trustedDeviceId: "trusted-device-authz-test",
    trustedDeviceRevision: 2,
    instanceId: `instance-${applicationCredentialId}`,
  });
  const identities = [];
  for (const applicationCredentialId of credentialIds) {
    const uid = `human_${createHash("sha256").update(`${userId}:${applicationCredentialId}`).digest("hex").slice(0, 40)}`;
    const response = await exchangeCustomToken(createUnsignedTestCustomToken(uid, claims(applicationCredentialId)));
    const idToken = decodePayload(response.idToken);
    assert.equal(idToken.aud, projectId);
    assert.equal(idToken.iss, `https://securetoken.google.com/${projectId}`);
    const realtimeUid = idToken.user_id ?? idToken.sub;
    identities.push({ uid: realtimeUid, claims: idToken });
    assert.equal(realtimeUid, uid, JSON.stringify(idToken));
    assert.equal(idToken.principalUserId, userId);
    assert.equal(idToken.applicationCredentialId, applicationCredentialId);
    assert.equal(idToken.applicationCredentialRevision, 3);
    assert.equal(idToken.trustedDeviceId, "trusted-device-authz-test");
    assert.equal(idToken.trustedDeviceRevision, 2);
    assert.equal(idToken.instanceId, `instance-${applicationCredentialId}`);
  }
  assert.notEqual(identities[0].uid, identities[1].uid);
});

test("hardened shared-data token issuance signs current durable authority through the real handler", {
  skip: !issuanceEnabled,
}, async (t) => {
  assert.equal(process.env.GCLOUD_PROJECT, "demo-worshipsync", "must use the isolated demo project");
  const suffix = randomUUID().replaceAll("-", "");
  const churchId = `authz_token_${suffix}`;
  const userId = `human_${suffix}`;
  const membershipId = `${churchId}_${userId}`;
  const deviceId = `trusted_${suffix}`;
  const applicationCredentialId = `app_credential_${suffix}`;
  const token = `wsh_test_${randomUUID()}`;
  const credentialId = `hac_${createHash("sha256").update(token).digest("hex")}`;
  const now = new Date().toISOString();
  const firebaseApp = initializeApp({
    projectId: process.env.GCLOUD_PROJECT,
    databaseURL: `https://${process.env.RTDB_NAMESPACE || "demo-worshipsync-default-rtdb"}.firebaseio.com`,
  }, `authz-token-issuance-${suffix}`);
  const db = getFirestore(firebaseApp);
  const rtdb = getDatabase(firebaseApp);
  const originalFlags = {
    hardened: process.env.AUTHZ_RTDB_HARDENED_ISSUANCE,
    approved: process.env.AUTHZ_PRODUCTION_ENFORCEMENT_APPROVED,
  };
  const signedTokens = [];
  let server;

  authService.setServerFirestoreForTests(db);
  authService.setServerRealtimeDatabaseForTests(rtdb);
  authService.setFirebaseAuthForServerTests({
    createCustomToken: async (uid, claims) => {
      const customToken = `injected-custom-token-${signedTokens.length + 1}`;
      signedTokens.push({ uid, claims, customToken });
      return customToken;
    },
    getUser: async (uid) => ({ uid, displayName: "Synthetic token issuer" }),
  });
  process.env.AUTHZ_RTDB_HARDENED_ISSUANCE = "true";
  process.env.AUTHZ_PRODUCTION_ENFORCEMENT_APPROVED = "false";

  const credentialRef = db.collection(authService.COLLECTIONS.humanApiCredentials).doc(credentialId);
  const membershipRef = db.collection(authService.COLLECTIONS.memberships).doc(membershipId);
  const trustedDeviceRef = db.collection(authService.COLLECTIONS.trustedHumanDevices).doc(deviceId);
  t.after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    authService.setFirebaseAuthForServerTests(null);
    authService.setServerFirestoreForTests(null);
    authService.setServerRealtimeDatabaseForTests(null);
    if (originalFlags.hardened === undefined) delete process.env.AUTHZ_RTDB_HARDENED_ISSUANCE;
    else process.env.AUTHZ_RTDB_HARDENED_ISSUANCE = originalFlags.hardened;
    if (originalFlags.approved === undefined) delete process.env.AUTHZ_PRODUCTION_ENFORCEMENT_APPROVED;
    else process.env.AUTHZ_PRODUCTION_ENFORCEMENT_APPROVED = originalFlags.approved;
    await Promise.all([
      db.collection(authService.COLLECTIONS.churches).doc(churchId).delete().catch(() => {}),
      db.collection(authService.COLLECTIONS.users).doc(userId).delete().catch(() => {}),
      credentialRef.delete().catch(() => {}),
      membershipRef.delete().catch(() => {}),
      trustedDeviceRef.delete().catch(() => {}),
      db.collection(authService.COLLECTIONS.authorizationOutbox).where("churchId", "==", churchId).get()
        .then((snapshot) => Promise.all(snapshot.docs.map((document) => document.ref.delete()))),
      rtdb.ref(`churches/${churchId}`).remove(),
      rtdb.ref(`authorization/trustedDevices/${deviceId}`).remove(),
    ]);
    await deleteApp(firebaseApp);
  });

  await Promise.all([
    db.collection(authService.COLLECTIONS.churches).doc(churchId).set({
      churchId,
      name: "Synthetic token issuance church",
      status: "active",
      contentDatabaseKey: `rtdb_${churchId}`,
      recoveryEmail: `${userId}@example.test`,
    }),
    db.collection(authService.COLLECTIONS.users).doc(userId).set({
      uid: userId,
      email: `${userId}@example.test`,
      primaryEmail: `${userId}@example.test`,
      displayName: "Synthetic token issuer",
      linkedMethods: ["password"],
    }),
    membershipRef.set({
      membershipId,
      churchId,
      userId,
      role: "member",
      status: "active",
      controllerAccess: "full",
      appAccess: "full",
      permissions: { teams: "view", services: "view", teamScopes: {} },
      permissionsRevision: 4,
    }),
    trustedDeviceRef.set({
      userId,
      deviceFingerprintHash: `fingerprint_${suffix}`,
      label: "Synthetic trusted device",
      createdAt: now,
      lastSeenAt: now,
      authorizationRevision: 3,
      revokedAt: null,
    }),
    credentialRef.set({
      credentialHash: createHash("sha256").update(token).digest("hex"),
      userId,
      churchId,
      deviceId,
      csrfToken: `csrf_${suffix}`,
      createdAt: now,
      lastActivityAt: now,
      revokedAt: null,
      status: "active",
      applicationCredentialId,
      authorizationRevision: 6,
      lifetimeRevision: 1,
      authorizationUpdatedAt: now,
    }),
  ]);

  // Establish the server-owned records the hardened issuer requires, using
  // the same backfill and outbox path exercised in production.
  const backfill = createAuthorizationBackfill({ firestore: db, realtimeDatabase: rtdb });
  const backfillReport = await backfill.run({ churchId, dryRun: false });
  assert.equal(backfillReport.complete, true, JSON.stringify(backfillReport));
  const trustedDevice = { deviceId, userId, authorizationRevision: 3, revokedAt: null };
  const trustedDeviceEvent = buildAuthorizationOutboxEvent({
    kind: "trustedDevice",
    churchId,
    subjectId: deviceId,
    revision: trustedDevice.authorizationRevision,
    record: buildTrustedDeviceAuthorizationRecord({
      deviceId,
      device: trustedDevice,
      revision: trustedDevice.authorizationRevision,
      updatedAt: now,
    }),
    createdAt: now,
  });
  await db.collection(authService.COLLECTIONS.authorizationOutbox)
    .doc(trustedDeviceEvent.eventId).set(trustedDeviceEvent);
  const propagationWorker = createAuthorizationOutboxWorker({
    getFirestore: () => db,
    getRealtimeDatabase: () => rtdb,
    now: () => Date.now() + 60_000,
  });
  const scopedEvents = await db.collection(authService.COLLECTIONS.authorizationOutbox)
    .where("churchId", "==", churchId).get();
  for (const event of scopedEvents.docs) {
    assert.equal(await propagationWorker.processEvent(event.id), "delivered", event.id);
  }

  const app = express();
  app.use(session({ secret: `authz-token-test-${suffix}`, resave: false, saveUninitialized: false }));
  app.use("/api", authService.createHumanCredentialHttpLifecycle());
  app.get("/api/auth/shared-data-token", authService.authHandlers.createSharedDataToken);
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/shared-data-token`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.success, true);
  assert.equal(body.token, "injected-custom-token-1");
  assert.equal(body.database, `rtdb_${churchId}`);
  assert.equal(signedTokens.length, 1);
  assert.equal(signedTokens[0].claims.applicationCredentialId, applicationCredentialId);
  assert.equal(signedTokens[0].claims.applicationCredentialRevision, 6);
  assert.equal(signedTokens[0].claims.permissionsRevision, 4);
  assert.equal(signedTokens[0].claims.trustedDeviceId, deviceId);
  assert.equal(signedTokens[0].claims.trustedDeviceRevision, 3);

  const originalInstanceId = signedTokens[0].claims.instanceId;
  await credentialRef.update({ authorizationRevision: 7 });
  const refreshedBackfill = await backfill.run({ churchId, dryRun: false });
  assert.equal(refreshedBackfill.complete, true, JSON.stringify(refreshedBackfill));
  const refreshedEvents = await db.collection(authService.COLLECTIONS.authorizationOutbox)
    .where("churchId", "==", churchId)
    .where("kind", "==", "applicationCredential")
    .get();
  const refreshedEvent = refreshedEvents.docs.find((document) =>
    document.data().subjectId === applicationCredentialId && document.data().revision === 7);
  assert.ok(refreshedEvent, "backfill must persist the revised credential propagation intent");
  assert.equal(await propagationWorker.processEvent(refreshedEvent.id), "delivered");

  const refreshedResponse = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/shared-data-token`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const refreshedBody = await refreshedResponse.json();
  assert.equal(refreshedResponse.status, 200, JSON.stringify(refreshedBody));
  assert.equal(signedTokens.length, 2);
  assert.equal(signedTokens[1].claims.applicationCredentialRevision, 7);
  assert.notEqual(signedTokens[1].claims.instanceId, originalInstanceId);
});
