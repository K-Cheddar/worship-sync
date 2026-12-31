import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
process.env.FIREBASE_PROJECT_ID = "";
process.env.FIREBASE_CLIENT_EMAIL = "";
process.env.FIREBASE_PRIVATE_KEY = "";
process.env.FIREBASE_DATABASE_URL = "";
process.env.FIRESTORE_EMULATOR_HOST = "";
process.env.RESEND_API_KEY = "";
process.env.AUTH_DESKTOP_AUTH_TTL_MS = "2000";

import { createHash } from "node:crypto";
import { createDigestFirestore } from "./fixtures/digestFirestore.js";
import { getDeviceFingerprintCandidates } from "./deviceFingerprint.js";

const auth = await import("../authService.js");
const secondServer = await import("../authService.js?desktop-auth-second-instance");
const { authHandlers, COLLECTIONS } = auth;

afterEach(() => {
  auth.setVerifyIdTokenForServerTests(null);
  auth.setServerFirestoreForTests(null);
  secondServer.setVerifyIdTokenForServerTests(null);
  secondServer.setServerFirestoreForTests(null);
});

const createReq = (body = {}) => ({
  body,
  headers: {},
  session: {},
  ip: "127.0.0.1",
  socket: { remoteAddress: "127.0.0.1" },
});

const hash = (value) => createHash("sha256").update(String(value)).digest("hex");

const seedBroker = async ({ userIds = ["broker-user"], clientType = "capacitor" } = {}) => {
  const deviceId = "native-device-1";
  const deviceIdForFingerprint = "device-1";
  const userAgent = "Mozilla/5.0 (Linux; Android 14; Pixel) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36; wv";
  const platform = "Android";
  const fingerprintHash = hash(JSON.stringify({
    deviceId: deviceIdForFingerprint,
    userAgent,
    platform,
  }));
  const churchId = "broker-church";
  const seed = {
    [COLLECTIONS.churches]: {
      [churchId]: {
        churchId,
        name: "Broker Test Church",
        status: "active",
        contentDatabaseKey: "broker-test-content",
        firebaseNamespace: churchId,
      },
    },
    [COLLECTIONS.users]: {},
    [COLLECTIONS.memberships]: {},
    [COLLECTIONS.trustedHumanDevices]: {},
  };
  for (const userId of userIds) {
    seed[COLLECTIONS.users][userId] = {
      uid: userId,
      email: `${userId}@example.test`,
      primaryEmail: `${userId}@example.test`,
      normalizedEmail: `${userId}@example.test`,
      displayName: userId,
      linkedMethods: ["google.com"],
    };
    seed[COLLECTIONS.memberships][`${churchId}_${userId}`] = {
      churchId,
      userId,
      role: "admin",
      status: "active",
      controllerAccess: "full",
      appAccess: "full",
      permissions: { teams: "edit", services: "edit", teamScopes: {} },
    };
    seed[COLLECTIONS.trustedHumanDevices][`${deviceId}_${userId}`] = {
      userId,
      deviceId: `${deviceId}_${userId}`,
      deviceFingerprintHash: fingerprintHash,
      label: "Test native device",
      revokedAt: null,
    };
  }
  const db = createDigestFirestore(seed);
  auth.setServerFirestoreForTests(db);
  secondServer.setServerFirestoreForTests(db);

  const tokens = new Map(userIds.map((userId) => [
    `id-token-${userId}`,
    {
      uid: userId,
      email: `${userId}@example.test`,
      name: userId,
      email_verified: true,
    },
  ]));
  const verify = async (token) => {
    const verified = tokens.get(token);
    if (!verified) throw new Error("Invalid Firebase identity token");
    return verified;
  };
  auth.setVerifyIdTokenForServerTests(verify);
  secondServer.setVerifyIdTokenForServerTests(verify);

  const startRes = createRes();
  await authHandlers.startDesktopAuth(createReq({
    provider: "google",
    clientType,
    deviceId: deviceIdForFingerprint,
    userAgent,
    platform,
    deviceLabel: "Test native device",
  }), startRes);
  assert.equal(startRes.statusCode, 200);
  return {
    db,
    deviceId,
    churchId,
    userIds,
    start: startRes.payload,
    tokenFor: (userId) => `id-token-${userId}`,
  };
};

const completeBrowserHandoff = async ({ start, userId = "broker-user" }) => {
  const response = createRes();
  await authHandlers.completeDesktopAuth(createReq({
    desktopAuthId: start.desktopAuthId,
    idToken: `id-token-${userId}`,
  }), response);
  return response;
};

const desktopStatus = async ({ desktopAuthId, desktopAuthSecret }, handler = authHandlers) => {
  const response = createRes();
  await handler.getDesktopAuthStatus(createReq({ desktopAuthId, desktopAuthSecret }), response);
  return response;
};

const createRes = () => {
  const res = {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
  return res;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("desktop/start returns handshake and desktop/status validates secret", async () => {
  const startReq = createReq({
    provider: "google",
    deviceId: "device-1",
    userAgent: "node-test",
    platform: "linux",
    deviceLabel: "Test Device",
  });
  const startRes = createRes();
  await authHandlers.startDesktopAuth(startReq, startRes);

  assert.equal(startRes.statusCode, 200);
  assert.equal(startRes.payload?.success, true);
  assert.equal(startRes.payload?.clientType, "electron");
  assert.ok(startRes.payload?.desktopAuthId);
  assert.ok(startRes.payload?.desktopAuthSecret);
  assert.match(startRes.payload?.browserUrl || "", /#\/login\?/);
  assert.match(startRes.payload?.browserUrl || "", /provider=google/);

  const statusReq = createReq({
    desktopAuthId: startRes.payload.desktopAuthId,
    desktopAuthSecret: startRes.payload.desktopAuthSecret,
  });
  const statusRes = createRes();
  await authHandlers.getDesktopAuthStatus(statusReq, statusRes);
  assert.equal(statusRes.statusCode, 200);
  assert.equal(statusRes.payload?.success, true);
  assert.equal(statusRes.payload?.status, "pending");

  const badSecretReq = createReq({
    desktopAuthId: startRes.payload.desktopAuthId,
    desktopAuthSecret: "wrong-secret",
  });
  const badSecretRes = createRes();
  await authHandlers.getDesktopAuthStatus(badSecretReq, badSecretRes);
  assert.equal(badSecretRes.statusCode, 403);
  assert.equal(badSecretRes.payload?.success, false);
  assert.match(badSecretRes.payload?.errorMessage || "", /not valid/i);
});

test("desktop/start accepts the Capacitor browser handoff and rejects unknown app types", async () => {
  const nativeRes = createRes();
  await authHandlers.startDesktopAuth(createReq({
    provider: "microsoft",
    clientType: "capacitor",
    deviceId: "native-device-1",
    userAgent: "android-test",
    platform: "Android",
  }), nativeRes);
  assert.equal(nativeRes.statusCode, 200);
  assert.equal(nativeRes.payload?.clientType, "capacitor");

  const invalidRes = createRes();
  await authHandlers.startDesktopAuth(createReq({
    provider: "google",
    clientType: "unknown-shell",
    deviceId: "invalid-device-1",
  }), invalidRes);
  assert.equal(invalidRes.statusCode, 400);
  assert.equal(invalidRes.payload?.success, false);
});

test("desktop/exchange rejects when request is not awaiting exchange", async () => {
  const startRes = createRes();
  await authHandlers.startDesktopAuth(
    createReq({
      provider: "microsoft",
      deviceId: "device-exchange-1",
      userAgent: "node-test",
      platform: "windows",
    }),
    startRes,
  );

  assert.equal(startRes.payload?.success, true);

  const exchangeRes = createRes();
  await authHandlers.exchangeDesktopAuth(
    createReq({
      desktopAuthId: startRes.payload.desktopAuthId,
      desktopAuthSecret: startRes.payload.desktopAuthSecret,
      exchangeCode: "not-ready-code",
    }),
    exchangeRes,
  );

  assert.equal(exchangeRes.statusCode, 409);
  assert.equal(exchangeRes.payload?.success, false);
  assert.match(exchangeRes.payload?.errorMessage || "", /not ready/i);
});

test("desktop/status returns expired after ttl passes", async () => {
  const startRes = createRes();
  await authHandlers.startDesktopAuth(
    createReq({
      provider: "google",
      deviceId: "device-expire-1",
      userAgent: "node-test",
      platform: "darwin",
    }),
    startRes,
  );

  assert.equal(startRes.payload?.success, true);
  await sleep(2200);

  const statusRes = createRes();
  await authHandlers.getDesktopAuthStatus(
    createReq({
      desktopAuthId: startRes.payload.desktopAuthId,
      desktopAuthSecret: startRes.payload.desktopAuthSecret,
    }),
    statusRes,
  );

  assert.equal(statusRes.statusCode, 200);
  assert.equal(statusRes.payload?.success, true);
  assert.equal(statusRes.payload?.status, "expired");
});

test("desktop/complete leaves a bad identity-token attempt retryable without claiming it", async () => {
  const startRes = createRes();
  await authHandlers.startDesktopAuth(
    createReq({
      provider: "google",
      deviceId: "device-fail-1",
      userAgent: "node-test",
      platform: "linux",
    }),
    startRes,
  );
  assert.equal(startRes.payload?.success, true);

  const completeRes = createRes();
  await authHandlers.completeDesktopAuth(
    createReq({
      desktopAuthId: startRes.payload.desktopAuthId,
      idToken: "invalid-or-unavailable",
    }),
    completeRes,
  );
  assert.equal(completeRes.payload?.success, false);

  const statusRes = await desktopStatus(startRes.payload);
  assert.equal(statusRes.statusCode, 200);
  assert.equal(statusRes.payload?.status, "pending");
});

test("concurrent exchanges across service instances consume one code and expose only terminal status", async () => {
  const fixture = await seedBroker();
  const completedBrowser = await completeBrowserHandoff({ start: fixture.start });
  assert.equal(completedBrowser.statusCode, 200);
  assert.equal(completedBrowser.payload?.status, "awaiting_exchange");
  const migratedDevice = fixture.db.read(
    COLLECTIONS.trustedHumanDevices,
    `${fixture.deviceId}_broker-user`,
  );
  assert.equal(
    migratedDevice.deviceFingerprintHash,
    getDeviceFingerprintCandidates({
      deviceId: "device-1",
      clientType: "capacitor",
      userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36; wv",
      platform: "Android",
    }).fingerprintHash,
  );
  const status = await desktopStatus(fixture.start);
  assert.equal(status.statusCode, 200);
  assert.equal(status.payload?.status, "awaiting_exchange");
  const exchangeBody = {
    desktopAuthId: fixture.start.desktopAuthId,
    desktopAuthSecret: fixture.start.desktopAuthSecret,
    exchangeCode: status.payload.exchangeCode,
  };
  const firstResponse = createRes();
  const secondResponse = createRes();
  await Promise.all([
    authHandlers.exchangeDesktopAuth(createReq(exchangeBody), firstResponse),
    secondServer.authHandlers.exchangeDesktopAuth(createReq(exchangeBody), secondResponse),
  ]);

  assert.deepEqual(
    [firstResponse.statusCode, secondResponse.statusCode].sort(),
    [200, 409],
  );
  const request = fixture.db.read(COLLECTIONS.desktopAuthRequests, fixture.start.desktopAuthId);
  assert.equal(request.status, "completed");
  assert.equal(request.exchangeCodeHash, null);
  assert.equal(request.exchangeCodePlaintext, null);
  assert.equal(request.secretHash, null);
  assert.ok(request.statusSecretHash);

  const completedStatus = await desktopStatus(fixture.start, secondServer.authHandlers);
  assert.equal(completedStatus.statusCode, 200);
  assert.equal(completedStatus.payload?.status, "completed");
  assert.equal(completedStatus.payload?.userId, "broker-user");

  const replayResponse = createRes();
  await secondServer.authHandlers.exchangeDesktopAuth(createReq(exchangeBody), replayResponse);
  assert.notEqual(replayResponse.statusCode, 200);
});

test("concurrent Capacitor broker completions migrate one legacy device without duplicates", async () => {
  const fixture = await seedBroker();
  const secondStart = createRes();
  await secondServer.authHandlers.startDesktopAuth(createReq({
    provider: "google",
    clientType: "capacitor",
    deviceId: "device-1",
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36; wv",
    platform: "Android",
    deviceLabel: "Test native device",
  }), secondStart);

  const [first, second] = await Promise.all([
    completeBrowserHandoff({ start: fixture.start }),
    (async () => {
      const response = createRes();
      await secondServer.authHandlers.completeDesktopAuth(createReq({
        desktopAuthId: secondStart.payload.desktopAuthId,
        idToken: fixture.tokenFor("broker-user"),
      }), response);
      return response;
    })(),
  ]);
  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  const trustedDevices = await fixture.db.collection(COLLECTIONS.trustedHumanDevices)
    .where("userId", "==", "broker-user")
    .get();
  assert.equal(trustedDevices.size, 1);
  assert.equal(
    fixture.db.read(COLLECTIONS.trustedHumanDevices, "native-device-1_broker-user").deviceFingerprintHash,
    getDeviceFingerprintCandidates({
      deviceId: "device-1",
      clientType: "capacitor",
      userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36; wv",
      platform: "Android",
    }).fingerprintHash,
  );
});

test("concurrent browser completion has one durable owner", async () => {
  const fixture = await seedBroker({ userIds: ["broker-user", "other-user"] });
  const firstResponse = createRes();
  const secondResponse = createRes();
  await Promise.all([
    authHandlers.completeDesktopAuth(createReq({
      desktopAuthId: fixture.start.desktopAuthId,
      idToken: fixture.tokenFor("broker-user"),
    }), firstResponse),
    secondServer.authHandlers.completeDesktopAuth(createReq({
      desktopAuthId: fixture.start.desktopAuthId,
      idToken: fixture.tokenFor("other-user"),
    }), secondResponse),
  ]);

  assert.deepEqual(
    [firstResponse.statusCode, secondResponse.statusCode].sort(),
    [200, 409],
  );
  const request = fixture.db.read(COLLECTIONS.desktopAuthRequests, fixture.start.desktopAuthId);
  const successfulUid = firstResponse.statusCode === 200 ? "broker-user" : "other-user";
  assert.equal(request.userId, successfulUid);
  assert.equal(request.status, "awaiting_exchange");
  assert.equal(request.browserClaimId, null);
});

test("an abandoned browser-completion claim expires back to a retryable request", async () => {
  const fixture = await seedBroker();
  const requestRef = fixture.db.collection(COLLECTIONS.desktopAuthRequests)
    .doc(fixture.start.desktopAuthId);
  await requestRef.update({
    status: "completing_browser",
    browserClaimId: "abandoned-browser-claim",
    browserClaimUserId: "broker-user",
    browserClaimExpiresAt: Date.now() - 1,
  });

  const status = await desktopStatus(fixture.start);
  assert.equal(status.statusCode, 200);
  assert.equal(status.payload?.status, "pending");
  assert.equal(fixture.db.read(COLLECTIONS.desktopAuthRequests, fixture.start.desktopAuthId).browserClaimId, null);

  const completion = await completeBrowserHandoff({ start: fixture.start });
  assert.equal(completion.statusCode, 200);
  assert.equal(completion.payload?.status, "awaiting_exchange");
});

test("an abandoned exchange claim becomes terminal and cannot replay its consumed code", async () => {
  const fixture = await seedBroker();
  await completeBrowserHandoff({ start: fixture.start });
  const status = await desktopStatus(fixture.start);
  const exchangeBody = {
    desktopAuthId: fixture.start.desktopAuthId,
    desktopAuthSecret: fixture.start.desktopAuthSecret,
    exchangeCode: status.payload.exchangeCode,
  };
  const requestRef = fixture.db.collection(COLLECTIONS.desktopAuthRequests)
    .doc(fixture.start.desktopAuthId);
  await requestRef.update({
    status: "exchanging",
    exchangeClaimId: "abandoned-exchange-claim",
    exchangeClaimExpiresAt: Date.now() - 1,
    exchangeCodeHash: null,
    exchangeCodePlaintext: null,
    exchangeCodeExpiresAt: null,
  });

  const terminalStatus = await desktopStatus(fixture.start);
  assert.equal(terminalStatus.statusCode, 200);
  assert.equal(terminalStatus.payload?.status, "failed");
  const stored = fixture.db.read(COLLECTIONS.desktopAuthRequests, fixture.start.desktopAuthId);
  assert.equal(stored.exchangeClaimId, null);
  assert.equal(stored.secretHash, null);
  assert.ok(stored.statusSecretHash);

  const replay = createRes();
  await authHandlers.exchangeDesktopAuth(createReq(exchangeBody), replay);
  assert.notEqual(replay.statusCode, 200);
});

test("a revoked trusted device cannot finish a claimed exchange", async () => {
  const fixture = await seedBroker();
  await completeBrowserHandoff({ start: fixture.start });
  const status = await desktopStatus(fixture.start);
  const trustedDeviceId = `${fixture.deviceId}_broker-user`;
  await fixture.db.collection(COLLECTIONS.trustedHumanDevices)
    .doc(trustedDeviceId)
    .update({ revokedAt: new Date().toISOString() });
  const request = createReq({
    desktopAuthId: fixture.start.desktopAuthId,
    desktopAuthSecret: fixture.start.desktopAuthSecret,
    exchangeCode: status.payload.exchangeCode,
  });
  const response = createRes();

  await authHandlers.exchangeDesktopAuth(request, response);

  assert.equal(response.statusCode, 409);
  assert.equal(response.payload?.success, false);
  assert.match(response.payload?.errorMessage || "", /trusted device is no longer available/i);
  assert.equal(request.session.auth, undefined);
  assert.equal(fixture.db.read(COLLECTIONS.desktopAuthRequests, fixture.start.desktopAuthId).status, "failed");
  assert.equal(fixture.db.read(COLLECTIONS.humanApiCredentials, `hac_${hash("broker-user|native-device-1_broker-user")}`), undefined);
});

test("revokes an issued bearer credential when the completion transaction fails", async () => {
  const fixture = await seedBroker();
  await completeBrowserHandoff({ start: fixture.start });
  const status = await desktopStatus(fixture.start);
  const exchangeBody = {
    desktopAuthId: fixture.start.desktopAuthId,
    desktopAuthSecret: fixture.start.desktopAuthSecret,
    exchangeCode: status.payload.exchangeCode,
  };
  let transactionCount = 0;
  fixture.db.beforeTransaction = async () => {
    transactionCount += 1;
    if (transactionCount === 3) throw new Error("simulated broker completion transaction failure");
  };
  const request = createReq(exchangeBody);
  const response = createRes();

  await authHandlers.exchangeDesktopAuth(request, response);

  const credentialId = `hac_${hash("broker-user|native-device-1_broker-user")}`;
  const credential = fixture.db.read(COLLECTIONS.humanApiCredentials, credentialId);
  assert.notEqual(response.statusCode, 200);
  assert.equal(transactionCount, 5);
  assert.equal(credential.userId, "broker-user");
  assert.ok(credential.credentialHash);
  assert.ok(credential.revokedAt);
  assert.equal(fixture.db.read(COLLECTIONS.desktopAuthRequests, fixture.start.desktopAuthId).status, "failed");
  assert.equal(request.session.auth, undefined);
});

test("session credential persistence failure releases the claim and consumes the code", async () => {
  const fixture = await seedBroker();
  await completeBrowserHandoff({ start: fixture.start });
  const status = await desktopStatus(fixture.start);
  const exchangeBody = {
    desktopAuthId: fixture.start.desktopAuthId,
    desktopAuthSecret: fixture.start.desktopAuthSecret,
    exchangeCode: status.payload.exchangeCode,
  };
  fixture.db.beforeSet = async (collectionName) => {
    if (collectionName === COLLECTIONS.humanApiCredentials) {
      throw new Error("simulated credential-store failure");
    }
  };
  const failedExchange = createRes();
  const request = createReq(exchangeBody);
  await authHandlers.exchangeDesktopAuth(request, failedExchange);
  assert.notEqual(failedExchange.statusCode, 200);
  assert.equal(request.session.auth, undefined);

  fixture.db.beforeSet = null;
  const stored = fixture.db.read(COLLECTIONS.desktopAuthRequests, fixture.start.desktopAuthId);
  assert.equal(stored.status, "failed");
  assert.equal(stored.exchangeClaimId, null);
  assert.equal(stored.exchangeCodeHash, null);
  assert.equal(stored.secretHash, null);

  const retry = createRes();
  await authHandlers.exchangeDesktopAuth(createReq(exchangeBody), retry);
  assert.notEqual(retry.statusCode, 200);
});
