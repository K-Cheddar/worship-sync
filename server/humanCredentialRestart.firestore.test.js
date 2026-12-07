process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT ||= "1";

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getDatabase } from "firebase-admin/database";
import { buildAuthorizationOutboxEvent } from "./authorizationRevisions.js";
import * as auth from "../authService.js";

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
if (process.env.FIRESTORE_EMULATOR_REQUIRED === "true" && !emulatorHost) {
  throw new Error("FIRESTORE_EMULATOR_REQUIRED is set but FIRESTORE_EMULATOR_HOST is missing.");
}
const enabled = Boolean(emulatorHost);
const projectId = process.env.GCLOUD_PROJECT || "demo-worshipsync";
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let appCounter = 0;

const startInstance = async () => {
  const child = spawn(process.execPath, ["--import", "tsx", "server/humanCredentialInstanceHarness.js"], {
    cwd: repositoryRoot,
    env: {
      ...process.env,
      GCLOUD_PROJECT: projectId,
      FIREBASE_PROJECT_ID: "",
      FIREBASE_CLIENT_EMAIL: "",
      FIREBASE_PRIVATE_KEY: "",
      GOOGLE_APPLICATION_CREDENTIALS: "",
      WORSHIPSYNC_SERVER_TEST_SUPPORT: "1",
      WORSHIPSYNC_AUTH_LIFECYCLE_HARNESS: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let errors = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { errors += chunk; });
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    const readyLine = output.split(/\r?\n/).find((line) => line.startsWith("WORSHIPSYNC_HUMAN_AUTH_READY="));
    if (readyLine) {
      const { port } = JSON.parse(readyLine.slice("WORSHIPSYNC_HUMAN_AUTH_READY=".length));
      return { child, baseUrl: `http://127.0.0.1:${port}` };
    }
    if (child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  child.kill();
  throw new Error(`Human credential test server did not start. ${errors}`);
};

const stopInstance = async (instance) => {
  if (!instance?.child || instance.child.exitCode !== null) return;
  instance.child.kill();
  await Promise.race([
    once(instance.child, "exit"),
    new Promise((resolve) => setTimeout(resolve, 5_000)),
  ]);
  if (instance.child.exitCode === null) instance.child.kill();
};

const requestJson = async (instance, route, { method = "GET", token, csrfToken, activityAt, sessionCookie, body } = {}) => {
  const headers = {};
  if (token) {
    headers.cookie = `${sessionCookie ? `${sessionCookie}; ` : ""}worshipsync_human_auth=${encodeURIComponent(token)}`;
  } else if (sessionCookie) headers.cookie = sessionCookie;
  if (csrfToken) headers["x-csrf-token"] = csrfToken;
  if (activityAt) headers["x-worshipsync-human-activity"] = String(activityAt);
  if (body) headers["content-type"] = "application/json";
  let response;
  try {
    response = await fetch(`${instance.baseUrl}${route}`, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(8_000),
    });
  } catch (error) {
    throw new Error(`${method} ${route} failed: ${error?.name || "Error"}: ${error?.message || "request failed"}`, {
      cause: error,
    });
  }
  return { status: response.status, body: await response.json() };
};

const waitForCredentialLifetimeDelivery = async (db, credential) => {
  const eventId = buildAuthorizationOutboxEvent({
    kind: "applicationCredential",
    churchId: credential.churchId,
    subjectId: credential.applicationCredentialId,
    revision: Number.isSafeInteger(credential.authorizationRevision)
      ? credential.authorizationRevision : 1,
    record: { lifetimeRevision: credential.lifetimeRevision },
  }).eventId;
  const eventRef = db.collection(auth.COLLECTIONS.authorizationOutbox).doc(eventId);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const event = await eventRef.get();
    if (event.exists && event.get("status") === "delivered") return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const event = await eventRef.get();
  assert.equal(event.get("status"), "delivered", `credential lifetime event ${eventId} must be delivered`);
};

test("durable human credential survives an independent server restart and shared-instance revocation", {
  skip: !enabled,
}, async (t) => {
  assert.equal(projectId, "demo-worshipsync", "must use the isolated demo project");
  const firebaseApp = initializeApp({
    projectId,
    databaseURL: `https://${process.env.RTDB_NAMESPACE || "demo-worshipsync-default-rtdb"}.firebaseio.com`,
  }, `human-credential-restart-test-${++appCounter}-${randomUUID()}`);
  const db = getFirestore(firebaseApp);
  const rtdb = getDatabase(firebaseApp);
  auth.setServerFirestoreForTests(db);
  const suffix = randomUUID().replaceAll("-", "");
  const churchId = `human_restart_${suffix}`;
  const userId = `human_restart_user_${suffix}`;
  const membershipId = `${churchId}_${userId}`;
  const servers = [];
  let credentialIds = [];

  t.after(async () => {
    await Promise.all(servers.map(stopInstance));
    auth.setServerFirestoreForTests(null);
    const credentials = await Promise.all(credentialIds.map(async (id) =>
      (await db.collection(auth.COLLECTIONS.humanApiCredentials).doc(id).get()).data(),
    ));
    await Promise.all([
      rtdb.ref(`churches/${churchId}`).remove(),
      ...credentials.filter(Boolean).map((credential) => credential.applicationCredentialId)
        .filter(Boolean).map((credentialId) =>
          rtdb.ref(`authorization/restrictiveFences/applicationCredential/${credentialId}`).remove(),
        ),
    ]);
    const childCredentials = await db.collection(auth.COLLECTIONS.humanApiCredentials)
      .where("parentCredentialId", "==", credentialIds[0])
      .get();
    await Promise.all(childCredentials.docs.map((doc) => doc.ref.delete().catch(() => {})));
    await Promise.all(credentialIds.map((id) => db.collection(auth.COLLECTIONS.humanApiCredentials).doc(id).delete().catch(() => {})));
    const [outboxEvents, auditEvents, fenceOperations] = await Promise.all([
      db.collection(auth.COLLECTIONS.authorizationOutbox).where("churchId", "==", churchId).get(),
      db.collection(auth.COLLECTIONS.securityEvents).where("churchId", "==", churchId).get(),
      db.collection(auth.COLLECTIONS.authorizationFenceOperations).where("churchId", "==", churchId).get(),
    ]);
    await Promise.all([
      db.collection(auth.COLLECTIONS.memberships).doc(membershipId).delete().catch(() => {}),
      db.collection(auth.COLLECTIONS.users).doc(userId).delete().catch(() => {}),
      db.collection(auth.COLLECTIONS.churches).doc(churchId).delete().catch(() => {}),
      db.collection("teamsStreamInvalidations")
        .doc(createHash("sha256").update(churchId).digest("hex")).delete().catch(() => {}),
      ...[...outboxEvents.docs, ...auditEvents.docs, ...fenceOperations.docs]
        .map((document) => document.ref.delete().catch(() => {})),
    ]);
    await deleteApp(firebaseApp);
  });

  await Promise.all([
    db.collection(auth.COLLECTIONS.churches).doc(churchId).set({
      churchId,
      name: "Synthetic restart test church",
      status: "active",
      adminCount: 0,
      contentDatabaseKey: `db_${churchId}`,
    }),
    db.collection(auth.COLLECTIONS.users).doc(userId).set({
      uid: userId,
      email: `${userId}@example.test`,
      primaryEmail: `${userId}@example.test`,
      displayName: userId,
    }),
    db.collection(auth.COLLECTIONS.memberships).doc(membershipId).set({
      membershipId,
      churchId,
      userId,
      role: "member",
      status: "active",
      controllerAccess: "full",
      appAccess: "full",
      permissions: { teams: "edit", services: "none", teamScopes: {} },
    }),
  ]);

  let instanceA = await startInstance();
  servers.push(instanceA);
  const signIn = await requestJson(instanceA, "/__test/sign-in", {
    method: "POST",
    body: { userId, churchId },
  });
  assert.equal(signIn.status, 200);
  const tokenA = signIn.body.humanApiToken;
  assert.match(tokenA, /^wsh_/);
  const tokenAId = `hac_${createHash("sha256").update(tokenA).digest("hex")}`;
  credentialIds.push(tokenAId);
  const initial = await requestJson(instanceA, "/api/auth/me", { token: tokenA });
  assert.equal(initial.status, 200);
  assert.equal(initial.body.authenticated, true);

  // Two simultaneous replacements from A must converge on one bounded child.
  // Treat the replacement response as lost; the parent must continue working
  // until a later request confirms the child or logout revokes both.
  const rotations = await Promise.all([
    requestJson(instanceA, "/__test/rotate", {
      method: "POST",
      body: { parentToken: tokenA, userId, churchId },
    }),
    requestJson(instanceA, "/__test/rotate", {
      method: "POST",
      body: { parentToken: tokenA, userId, churchId },
    }),
  ]);
  assert.ok(rotations.every((result) => result.status === 200));
  const replacementTokens = rotations.map((result) => result.body.humanApiToken).filter(Boolean);
  assert.equal(replacementTokens.length, 1);
  const replacementToken = replacementTokens[0];
  const replacementId = `hac_${createHash("sha256").update(replacementToken).digest("hex")}`;
  credentialIds.push(replacementId);
  const parentRecord = await db.collection(auth.COLLECTIONS.humanApiCredentials).doc(tokenAId).get();
  assert.equal(parentRecord.get("pendingReplacementId"), replacementId);
  assert.equal(parentRecord.get("revokedAt"), null);

  // A separate credential for the same user stands in for another legitimate
  // browser/device session and must remain valid when tokenA is logged out.
  const secondSignIn = await requestJson(instanceA, "/__test/sign-in", {
    method: "POST",
    body: { userId, churchId },
  });
  assert.equal(secondSignIn.status, 200);
  const tokenB = secondSignIn.body.humanApiToken;
  const tokenBId = `hac_${createHash("sha256").update(tokenB).digest("hex")}`;
  credentialIds.push(tokenBId);

  const thirdSignIn = await requestJson(instanceA, "/__test/sign-in", {
    method: "POST",
    body: { userId, churchId },
  });
  assert.equal(thirdSignIn.status, 200);
  const tokenC = thirdSignIn.body.humanApiToken;
  const tokenCId = `hac_${createHash("sha256").update(tokenC).digest("hex")}`;
  credentialIds.push(tokenCId);

  await stopInstance(instanceA);
  instanceA = null;
  const instanceB = await startInstance();
  servers.push(instanceB);
  const recovered = await requestJson(instanceB, "/api/auth/me", { token: tokenA });
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.authenticated, true);
  assert.equal(recovered.body.churchId, churchId);

  // Before the snapshot gate, each of these ten already-authorized requests
  // entered a renewal transaction. With ordinary activity, none is due.
  await requestJson(instanceB, "/__test/operation-counts/reset", { method: "POST", body: {} });
  const ordinaryRequests = await Promise.all(Array.from({ length: 10 }, () =>
    requestJson(instanceB, "/api/test/authenticated", { token: tokenA, activityAt: Date.now() }),
  ));
  assert.ok(ordinaryRequests.every((result) => result.status === 200 && result.body.authenticated));
  const ordinaryOperations = await requestJson(instanceB, "/__test/operation-counts");
  assert.equal(ordinaryOperations.body.transactionCalls, 0);

  const oldActivityAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  await db.collection(auth.COLLECTIONS.humanApiCredentials).doc(tokenAId).update({ lastActivityAt: oldActivityAt });
  await requestJson(instanceB, "/__test/operation-counts/reset", { method: "POST", body: {} });
  const mutation = await requestJson(instanceB, "/api/test/csrf-mutation", {
    method: "POST",
    token: tokenA,
    csrfToken: recovered.body.csrfToken,
    activityAt: Date.now(),
    body: {},
  });
  assert.equal(mutation.status, 200);
  const renewedRecord = await db.collection(auth.COLLECTIONS.humanApiCredentials).doc(tokenAId).get();
  assert.notEqual(renewedRecord.get("lastActivityAt"), oldActivityAt);
  await waitForCredentialLifetimeDelivery(db, renewedRecord.data());
  const dueRenewalOperations = await requestJson(instanceB, "/__test/operation-counts");
  // One lifetime transaction plus the outbox claim and delivery acknowledgement.
  assert.equal(dueRenewalOperations.body.transactionCalls, 3);

  await db.collection(auth.COLLECTIONS.humanApiCredentials).doc(tokenAId).update({ lastActivityAt: oldActivityAt });
  await requestJson(instanceB, "/__test/operation-counts/reset", { method: "POST", body: {} });
  await requestJson(instanceB, "/__test/renewal-concurrency-barrier", { method: "POST", body: {} });
  const concurrentActivityAt = [Date.now() - 2_000, Date.now() - 1_000];
  const concurrentRenewals = await Promise.all(concurrentActivityAt.map((activityAt) =>
    requestJson(instanceB, "/api/test/authenticated", { token: tokenA, activityAt }),
  ));
  assert.ok(concurrentRenewals.every((result) => result.status === 200 && result.body.authenticated));
  const concurrentRenewedRecord = await db.collection(auth.COLLECTIONS.humanApiCredentials).doc(tokenAId).get();
  await waitForCredentialLifetimeDelivery(db, concurrentRenewedRecord.data());
  const concurrentRenewalOperations = await requestJson(instanceB, "/__test/operation-counts");
  // Two request transactions plus one outbox claim and its delivery acknowledgement.
  assert.equal(concurrentRenewalOperations.body.transactionCalls, 4);
  const concurrentActivityRecord = concurrentRenewedRecord;
  const persistedActivityAt = concurrentActivityRecord.get("lastActivityAt");
  const persistedActivityAtMs = typeof persistedActivityAt?.toMillis === "function"
    ? persistedActivityAt.toMillis()
    : typeof persistedActivityAt === "number"
      ? persistedActivityAt
      : Date.parse(persistedActivityAt);
  const oldestConcurrentActivityAt = Math.min(...concurrentActivityAt);
  const newestConcurrentActivityAt = Math.max(...concurrentActivityAt);
  // Activity writes are throttled hourly. These two concurrent observations
  // are one second apart, so the transaction that commits first may be the
  // only write; the later transaction must preserve it without writing again.
  assert.ok(
    Number.isFinite(persistedActivityAtMs) &&
      persistedActivityAtMs >= oldestConcurrentActivityAt &&
      persistedActivityAtMs <= newestConcurrentActivityAt,
    `Concurrent renewal must preserve one observed activity inside the accepted interval (stored=${JSON.stringify(persistedActivityAt)}, parsedMs=${persistedActivityAtMs}, intervalMs=${oldestConcurrentActivityAt}..${newestConcurrentActivityAt})`,
  );

  await db.collection(auth.COLLECTIONS.humanApiCredentials).doc(tokenCId).update({
    lastActivityAt: oldActivityAt,
  });
  await requestJson(instanceB, "/__test/operation-counts/reset", { method: "POST", body: {} });
  await requestJson(instanceB, "/__test/revoke-before-next-transaction", {
    method: "POST",
    body: { credentialId: tokenCId },
  });
  const revokedDuringRenewal = await requestJson(instanceB, "/api/test/authenticated", {
    token: tokenC,
    activityAt: Date.now(),
  });
  assert.equal(revokedDuringRenewal.status, 401);
  const revocationRaceOperations = await requestJson(instanceB, "/__test/operation-counts");
  assert.equal(revocationRaceOperations.body.transactionCalls, 1);

  const logout = await requestJson(instanceB, "/api/auth/logout", {
    method: "POST",
    token: tokenA,
    csrfToken: recovered.body.csrfToken,
    body: {},
  });
  assert.equal(logout.status, 200);
  assert.ok((await db.collection(auth.COLLECTIONS.humanApiCredentials).doc(tokenAId).get()).get("revokedAt"));
  assert.ok((await db.collection(auth.COLLECTIONS.humanApiCredentials).doc(replacementId).get()).get("revokedAt"));
  const independent = await requestJson(instanceB, "/api/auth/me", { token: tokenB });
  assert.equal(independent.body.authenticated, true, "logout leaves the independent session valid");

  const legacySession = await fetch(`${instanceB.baseUrl}/__test/legacy-session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userId, churchId }),
  });
  assert.equal(legacySession.status, 200);
  const legacySessionCookie = legacySession.headers.getSetCookie()
    .find((cookie) => cookie.startsWith("connect.sid="))
    ?.split(";", 1)[0];
  assert.ok(legacySessionCookie);
  const staleCredentialWithSession = await requestJson(instanceB, "/api/auth/me", {
    token: tokenA,
    sessionCookie: legacySessionCookie,
  });
  assert.equal(staleCredentialWithSession.body.authenticated, false);
  assert.equal((await requestJson(instanceB, "/api/auth/me", { token: tokenB })).body.authenticated, true);

  const instanceAAfterRestart = await startInstance();
  servers.push(instanceAAfterRestart);
  const revokedOnA = await requestJson(instanceAAfterRestart, "/api/auth/me", { token: tokenA });
  assert.equal(revokedOnA.body.authenticated, false);
  const stillValidOnA = await requestJson(instanceAAfterRestart, "/api/auth/me", { token: tokenB });
  assert.equal(stillValidOnA.body.authenticated, true);

  // The idle boundary is server-authoritative and cannot renew after expiry.
  await db.collection(auth.COLLECTIONS.humanApiCredentials).doc(tokenBId).update({
    lastActivityAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
  });
  const idleExpiredOnB = await requestJson(instanceB, "/api/auth/me", { token: tokenB });
  assert.equal(idleExpiredOnB.body.authenticated, false);

  const absoluteBoundarySignIn = await requestJson(instanceB, "/__test/sign-in", {
    method: "POST",
    body: { userId, churchId },
  });
  assert.equal(absoluteBoundarySignIn.status, 200);
  const tokenD = absoluteBoundarySignIn.body.humanApiToken;
  const tokenDId = `hac_${createHash("sha256").update(tokenD).digest("hex")}`;
  credentialIds.push(tokenDId);
  const absoluteBoundary = Date.now() - 30 * 24 * 60 * 60 * 1000;
  await db.collection(auth.COLLECTIONS.humanApiCredentials).doc(tokenDId).update({
    createdAt: new Date(absoluteBoundary).toISOString(),
    lastActivityAt: new Date(Date.now()).toISOString(),
  });
  await requestJson(instanceB, "/__test/operation-counts/reset", { method: "POST", body: {} });
  const absoluteExpired = await requestJson(instanceB, "/api/test/authenticated", {
    token: tokenD,
    activityAt: Date.now(),
  });
  assert.equal(absoluteExpired.body.authenticated, false);
  assert.equal((await requestJson(instanceB, "/__test/operation-counts")).body.transactionCalls, 0);

  const finalSignIn = await requestJson(instanceB, "/__test/sign-in", {
    method: "POST",
    body: { userId, churchId },
  });
  assert.equal(finalSignIn.status, 200);
  const tokenE = finalSignIn.body.humanApiToken;
  const tokenEId = `hac_${createHash("sha256").update(tokenE).digest("hex")}`;
  credentialIds.push(tokenEId);
  const tokenEMe = await requestJson(instanceB, "/api/auth/me", { token: tokenE });
  assert.equal(tokenEMe.body.authenticated, true);

  const sseResponse = await fetch(
    `${instanceAAfterRestart.baseUrl}/api/churches/${churchId}/teams/stream`,
    {
      headers: {
        authorization: `Bearer ${tokenE}`,
        accept: "text/event-stream",
      },
      signal: AbortSignal.timeout(8_000),
    },
  );
  assert.equal(sseResponse.status, 200);
  assert.equal(sseResponse.headers.get("set-cookie"), null);
  const sseReader = sseResponse.body.getReader();
  const sseDecoder = new TextDecoder();
  let sseText = "";
  const readSseUntil = async (predicate, timeoutMs = 3_000) => {
    const deadline = Date.now() + timeoutMs;
    while (!predicate(sseText) && Date.now() < deadline) {
      let timeout;
      const result = await Promise.race([
        sseReader.read(),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error("Timed out waiting for Teams SSE.")), timeoutMs);
        }),
      ]).finally(() => clearTimeout(timeout));
      if (result.done) return false;
      sseText += sseDecoder.decode(result.value, { stream: true });
    }
    return predicate(sseText);
  };
  try {
    assert.equal(await readSseUntil((value) => value.includes("authorization-verified")), true);
    const firstEventOffset = sseText.length;
    assert.equal((await requestJson(instanceAAfterRestart, "/__test/emit-teams-event", {
      method: "POST",
      body: { churchId },
    })).status, 200);
    assert.equal(await readSseUntil((value) => value.slice(firstEventOffset).includes("teams-data-changed")), true);

    const logoutOnInstanceB = await requestJson(instanceB, "/api/auth/logout", {
      method: "POST",
      token: tokenE,
      csrfToken: tokenEMe.body.csrfToken,
      body: {},
    });
    assert.equal(logoutOnInstanceB.status, 200);
    const beforeRevokedDelivery = sseText.length;
    await requestJson(instanceAAfterRestart, "/__test/emit-teams-event", {
      method: "POST",
      body: { churchId },
    });
    let streamClosed = false;
    const closeDeadline = Date.now() + 3_000;
    while (!streamClosed && Date.now() < closeDeadline) {
      let timeout;
      const result = await Promise.race([
        sseReader.read(),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error("Revoked Teams SSE remained open.")), 500);
        }),
      ]).finally(() => clearTimeout(timeout));
      if (result.done) streamClosed = true;
      else sseText += sseDecoder.decode(result.value, { stream: true });
    }
    assert.equal(streamClosed, true);
    const afterRevocation = sseText.slice(beforeRevokedDelivery);
    assert.equal(afterRevocation.includes("teams-data-changed"), false);
    assert.equal(afterRevocation.includes("access-revoked"), false);
  } finally {
    await sseReader.cancel().catch(() => {});
  }
});
