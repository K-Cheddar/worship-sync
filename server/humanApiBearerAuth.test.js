/**
 * Human API bearer regression tests. Sets WORSHIPSYNC_SERVER_TEST_SUPPORT for seed helpers.
 * Positive-path cases skip when Firestore is configured: seeding uses in-memory Maps only
 * so we never write disposable test rows to a real project (see authService seed helper).
 */
process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
// Keep this suite independent from a developer's local Firebase credentials.
// authService imports dotenv/config, which otherwise restores these values.
process.env.FIREBASE_PROJECT_ID = "";
process.env.FIREBASE_CLIENT_EMAIL = "";
process.env.FIREBASE_PRIVATE_KEY = "";

import test from "node:test";
import assert from "node:assert/strict";

const {
  authHandlers,
  authRuntimeInfo,
  resolveRequestBootstrap,
  seedActiveHumanBearerForServerTests,
  canSeedHumanBearerAuthForServerTests,
  setAuthReadObserverForServerTests,
  setDoc,
} = await import("../authService.js");

const createReq = ({ headers = {}, session = null, body = {} } = {}) => {
  const sess =
    session ||
    Object.assign(
      {},
      {
        destroy(callback) {
          callback?.();
        },
      },
    );
  return { headers, session: sess, body };
};

const createRes = () => {
  const res = {
    statusCode: 200,
    payload: null,
    cookies: [],
    clearedCookies: [],
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
    set() {
      return this;
    },
    cookie(name, value, options) {
      this.cookies.push({ name, value, options });
      return this;
    },
    clearCookie(name, options) {
      this.clearedCookies.push({ name, options });
      return this;
    },
  };
  return res;
};

test("getAuthMe returns unauthenticated for unknown Bearer token", async () => {
  const res = createRes();
  await authHandlers.getAuthMe(
    createReq({ headers: { authorization: "Bearer wsh_invalidtoken" } }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload?.authenticated, false);
});

test("createSharedDataToken returns 401 for unknown Bearer token", async () => {
  const res = createRes();
  await authHandlers.createSharedDataToken(
    createReq({ headers: { authorization: "Bearer wsh_invalidtoken" } }),
    res,
  );
  assert.equal(res.statusCode, 401);
  assert.equal(res.payload?.success, false);
});

const skipUnlessHumanBearerSeedInMemory = (t) => {
  if (!canSeedHumanBearerAuthForServerTests()) {
    t.skip(
      "human bearer seed uses in-memory auth only (skip when Firestore is configured)",
    );
    return true;
  }
  return false;
};

test("resolveRequestBootstrap returns human bootstrap for valid Bearer credential", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const req = createReq();
  const { humanApiToken, churchId } = await seedActiveHumanBearerForServerTests(
    {
      req,
      userId: "test_human_bearer_uid_1",
      email: "human-bearer-test-1@example.com",
      churchId: "test_human_bearer_church_1",
    },
  );
  const bootstrap = await resolveRequestBootstrap(
    createReq({
      headers: { authorization: `Bearer ${humanApiToken}` },
    }),
  );
  assert.ok(bootstrap);
  assert.equal(bootstrap.authenticated, true);
  assert.equal(bootstrap.sessionKind, "human");
  assert.equal(bootstrap.churchId, churchId);
  assert.equal(bootstrap.database, `rtdb_${churchId}`);
});

test("request bootstrap shares concurrent work and resolves fresh work per request", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const seedReq = createReq();
  const { humanApiToken } = await seedActiveHumanBearerForServerTests({
    req: seedReq,
    userId: "test_human_request_cache_uid",
    email: "human-request-cache@example.com",
    churchId: "test_human_request_cache_church",
  });
  const reads = [];
  setAuthReadObserverForServerTests((read) => reads.push(read));
  try {
    const firstReq = createReq({
      headers: { authorization: `Bearer ${humanApiToken}` },
    });
    const [first, second, third] = await Promise.all([
      resolveRequestBootstrap(firstReq),
      resolveRequestBootstrap(firstReq),
      resolveRequestBootstrap(firstReq),
    ]);
    assert.equal(first.sessionKind, "human");
    assert.equal(second, first);
    assert.equal(third, first);
    assert.equal(
      reads.filter((read) => read.collectionName === "humanApiCredentials").length,
      1,
    );

    await resolveRequestBootstrap(
      createReq({ headers: { authorization: `Bearer ${humanApiToken}` } }),
    );
    assert.equal(
      reads.filter((read) => read.collectionName === "humanApiCredentials").length,
      2,
    );

    const beforeNullResolutions = reads.filter(
      (read) => read.collectionName === "humanApiCredentials",
    ).length;
    const unknownReq = createReq({
      headers: { authorization: "Bearer wsh_unknown_cached_token" },
    });
    const [unknownFirst, unknownSecond] = await Promise.all([
      resolveRequestBootstrap(unknownReq),
      resolveRequestBootstrap(unknownReq),
    ]);
    assert.equal(unknownFirst, null);
    assert.equal(unknownSecond, null);
    assert.equal(
      reads.filter((read) => read.collectionName === "humanApiCredentials")
        .length - beforeNullResolutions,
      1,
    );
  } finally {
    setAuthReadObserverForServerTests(null);
  }
});

test("bearer human authentication validates its exact trusted device document", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const seedReq = createReq();
  const { humanApiToken, userId, deviceId } =
    await seedActiveHumanBearerForServerTests({
      req: seedReq,
      userId: "test_human_bearer_device_uid",
      email: "human-bearer-device@example.com",
      churchId: "test_human_bearer_device_church",
      deviceId: "test_human_bearer_device_doc",
    });
  const reads = [];
  setAuthReadObserverForServerTests((read) => reads.push(read));
  try {
    const bootstrap = await resolveRequestBootstrap(
      createReq({ headers: { authorization: `Bearer ${humanApiToken}` } }),
    );
    assert.equal(bootstrap.sessionKind, "human");
    assert.equal(bootstrap.device.deviceId, deviceId);
    assert.equal(
      reads.filter(
        (read) =>
          read.type === "getDoc" &&
          read.collectionName === "trustedHumanDevices" &&
          read.id === deviceId,
      ).length,
      1,
    );
    assert.equal(
      reads.filter(
        (read) =>
          read.type === "queryDocs" &&
          read.collectionName === "trustedHumanDevices",
      ).length,
      0,
    );

    await setDoc(
      "trustedHumanDevices",
      deviceId,
      { userId: "another-user", revokedAt: null },
      { merge: true },
    );
    const mismatched = await resolveRequestBootstrap(
      createReq({ headers: { authorization: `Bearer ${humanApiToken}` } }),
    );
    assert.equal(mismatched, null);

    await setDoc(
      "trustedHumanDevices",
      deviceId,
      { userId, revokedAt: new Date().toISOString() },
      { merge: true },
    );
    const revoked = await resolveRequestBootstrap(
      createReq({ headers: { authorization: `Bearer ${humanApiToken}` } }),
    );
    assert.equal(revoked, null);
  } finally {
    setAuthReadObserverForServerTests(null);
  }
});

test("cookie human authentication destroys sessions with missing, revoked, or foreign devices", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const seedReq = createReq();
  const { userId, churchId, deviceId } =
    await seedActiveHumanBearerForServerTests({
      req: seedReq,
      userId: "test_human_cookie_device_uid",
      email: "human-cookie-device@example.com",
      churchId: "test_human_cookie_device_church",
      deviceId: "test_human_cookie_device_doc",
    });
  const createHumanSessionReq = (sessionDeviceId = deviceId) => {
    let destroyed = false;
    const req = createReq({
      session: {
        auth: {
          sessionKind: "human",
          issuedAt: Date.now(),
          userId,
          churchId,
          deviceId: sessionDeviceId,
        },
        destroy(callback) {
          destroyed = true;
          callback?.();
        },
      },
    });
    return { req, wasDestroyed: () => destroyed };
  };

  const valid = createHumanSessionReq();
  const upgradeRes = createRes();
  valid.req.res = upgradeRes;
  const validBootstrap = await resolveRequestBootstrap(valid.req);
  assert.equal(validBootstrap.sessionKind, "human");
  assert.equal(valid.wasDestroyed(), false);
  assert.equal(upgradeRes.cookies.length, 1);
  assert.equal(upgradeRes.cookies[0].name, "worshipsync_human_auth");
  const recoveredAfterRestart = await resolveRequestBootstrap(
    createReq({
      headers: {
        cookie: `worshipsync_human_auth=${upgradeRes.cookies[0].value}`,
      },
    }),
  );
  assert.equal(recoveredAfterRestart?.authenticated, true);
  assert.equal(recoveredAfterRestart?.churchId, churchId);

  const missing = createHumanSessionReq("missing-device-id");
  assert.equal(await resolveRequestBootstrap(missing.req), null);
  assert.equal(missing.wasDestroyed(), true);

  await setDoc(
    "trustedHumanDevices",
    deviceId,
    { userId, revokedAt: new Date().toISOString() },
    { merge: true },
  );
  const revoked = createHumanSessionReq();
  assert.equal(await resolveRequestBootstrap(revoked.req), null);
  assert.equal(revoked.wasDestroyed(), true);

  await setDoc(
    "trustedHumanDevices",
    deviceId,
    { userId: "another-user", revokedAt: null },
    { merge: true },
  );
  const foreign = createHumanSessionReq();
  assert.equal(await resolveRequestBootstrap(foreign.req), null);
  assert.equal(foreign.wasDestroyed(), true);
});

test("trusted-device listing keeps list queries and fingerprint deduplication", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const seedReq = createReq();
  const { userId, churchId, deviceId } =
    await seedActiveHumanBearerForServerTests({
      req: seedReq,
      userId: "test_human_device_listing_uid",
      email: "human-device-listing@example.com",
      churchId: "test_human_device_listing_church",
      deviceId: "test_human_device_listing_active",
    });
  await setDoc(
    "trustedHumanDevices",
    deviceId,
    {
      deviceFingerprintHash: "shared-device-fingerprint",
      lastSeenAt: "2026-01-01T00:00:00.000Z",
    },
    { merge: true },
  );
  await setDoc("trustedHumanDevices", "test_human_device_listing_revoked", {
    userId,
    deviceFingerprintHash: "shared-device-fingerprint",
    label: "Older revoked record",
    createdAt: "2025-01-01T00:00:00.000Z",
    lastSeenAt: "2026-02-01T00:00:00.000Z",
    revokedAt: "2026-02-02T00:00:00.000Z",
  });
  const req = createReq({
    session: {
      auth: {
        sessionKind: "human",
        issuedAt: Date.now(),
        userId,
        churchId,
        deviceId,
      },
      destroy(callback) {
        callback?.();
      },
    },
  });
  const reads = [];
  setAuthReadObserverForServerTests((read) => reads.push(read));
  try {
    const res = createRes();
    await authHandlers.listTrustedHumanDevices(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.payload.devices.length, 1);
    assert.equal(res.payload.devices[0].deviceId, deviceId);
    assert.equal(res.payload.devices[0].revokedAt, null);
    assert.ok(
      reads.some(
        (read) =>
          read.type === "queryDocs" &&
          read.collectionName === "trustedHumanDevices",
      ),
    );
  } finally {
    setAuthReadObserverForServerTests(null);
  }
});

test("getAuthMe returns authenticated human session for valid Bearer credential", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const req = createReq();
  const { humanApiToken, churchId } = await seedActiveHumanBearerForServerTests(
    {
      req,
      userId: "test_human_bearer_uid_2",
      email: "human-bearer-test-2@example.com",
      churchId: "test_human_bearer_church_2",
    },
  );
  const res = createRes();
  await authHandlers.getAuthMe(
    createReq({
      headers: { authorization: `Bearer ${humanApiToken}` },
    }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload?.authenticated, true);
  assert.equal(res.payload?.sessionKind, "human");
  assert.equal(res.payload?.churchId, churchId);
  assert.ok(String(res.payload?.csrfToken || "").length > 0);
});

test("HttpOnly human credential cookie restores auth without Express session memory", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const seedReq = createReq();
  const { humanApiToken, churchId } = await seedActiveHumanBearerForServerTests({
    req: seedReq,
    userId: "test_human_cookie_restore_uid",
    email: "human-cookie-restore@example.com",
    churchId: "test_human_cookie_restore_church",
  });
  const req = createReq({
    headers: { cookie: `worshipsync_human_auth=${humanApiToken}` },
  });
  const res = createRes();
  req.res = res;

  await authHandlers.getAuthMe(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.payload?.authenticated, true);
  assert.equal(res.payload?.sessionKind, "human");
  assert.equal(res.payload?.churchId, churchId);
  assert.equal(res.payload?.humanApiToken, undefined);
  assert.equal(res.cookies.length, 1);
  assert.equal(res.cookies[0].name, "worshipsync_human_auth");
  assert.equal(res.cookies[0].value, humanApiToken);
  assert.equal(res.cookies[0].options.httpOnly, true);
  assert.equal(res.cookies[0].options.sameSite, "lax");
});

test("legacy Electron bearer upgrades to a cookie and revokes the old bearer", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const seedReq = createReq();
  const { humanApiToken, churchId } = await seedActiveHumanBearerForServerTests({
    req: seedReq,
    userId: "test_human_legacy_bearer_upgrade_uid",
    email: "human-legacy-bearer-upgrade@example.com",
    churchId: "test_human_legacy_bearer_upgrade_church",
  });
  const request = createReq({ headers: { authorization: `Bearer ${humanApiToken}` } });
  const response = createRes();
  request.res = response;

  await authHandlers.getAuthMe(request, response);

  assert.equal(response.payload?.authenticated, true);
  assert.equal(response.payload?.churchId, churchId);
  assert.equal(response.payload?.humanApiToken, undefined);
  assert.equal(response.cookies.length, 1);
  assert.equal(response.cookies[0].name, "worshipsync_human_auth");
  assert.notEqual(response.cookies[0].value, humanApiToken);

  const staleBearerResponse = createRes();
  await authHandlers.getAuthMe(createReq({
    headers: { authorization: `Bearer ${humanApiToken}` },
  }), staleBearerResponse);
  assert.equal(staleBearerResponse.payload?.authenticated, false);

  const cookieResponse = createRes();
  await authHandlers.getAuthMe(createReq({
    headers: { cookie: `worshipsync_human_auth=${response.cookies[0].value}` },
  }), cookieResponse);
  assert.equal(cookieResponse.payload?.authenticated, true);
});

test("revoked durable cookie does not fall back to a legacy in-memory human session", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const seedReq = createReq();
  const { humanApiToken, userId, churchId } = await seedActiveHumanBearerForServerTests({
    req: seedReq,
    userId: "test_human_revoked_cookie_uid",
    email: "human-revoked-cookie@example.com",
    churchId: "test_human_revoked_cookie_church",
  });
  const bootstrapRes = createRes();
  await authHandlers.getAuthMe(
    createReq({
      headers: { cookie: `worshipsync_human_auth=${humanApiToken}` },
    }),
    bootstrapRes,
  );
  const logoutRes = createRes();
  await authHandlers.logout(
    createReq({
      headers: {
        cookie: `worshipsync_human_auth=${humanApiToken}`,
        "x-csrf-token": bootstrapRes.payload.csrfToken,
      },
    }),
    logoutRes,
  );
  assert.equal(logoutRes.statusCode, 200);
  assert.deepEqual(
    logoutRes.clearedCookies.map(({ name }) => name),
    ["worshipsync_sid", "worshipsync_human_auth"],
  );

  const res = createRes();
  await authHandlers.getAuthMe(
    createReq({
      headers: { cookie: `worshipsync_human_auth=${humanApiToken}` },
      session: {
        auth: {
          sessionKind: "human",
          userId,
          churchId,
          issuedAt: Date.now(),
        },
        destroy(callback) {
          callback?.();
        },
      },
    }),
    res,
  );
  assert.equal(res.payload?.authenticated, false);
});

test("logout revokes human API credential so Bearer no longer authenticates", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const session = {
    destroy(callback) {
      callback?.();
    },
  };
  const req = createReq({ session });
  const { humanApiToken } = await seedActiveHumanBearerForServerTests({
    req,
    userId: "test_human_bearer_uid_3",
    email: "human-bearer-test-3@example.com",
    churchId: "test_human_bearer_church_3",
  });

  const meRes = createRes();
  await authHandlers.getAuthMe(
    createReq({
      headers: { authorization: `Bearer ${humanApiToken}` },
    }),
    meRes,
  );
  assert.equal(meRes.payload?.authenticated, true);
  const csrfToken = String(meRes.payload?.csrfToken || "").trim();
  assert.ok(csrfToken.length > 0);

  const logoutRes = createRes();
  await authHandlers.logout(
    createReq({
      headers: {
        authorization: `Bearer ${humanApiToken}`,
        "x-csrf-token": csrfToken,
      },
      session,
    }),
    logoutRes,
  );
  assert.equal(logoutRes.statusCode, 200);
  assert.equal(logoutRes.payload?.success, true);

  const afterRes = createRes();
  await authHandlers.getAuthMe(
    createReq({
      headers: { authorization: `Bearer ${humanApiToken}` },
    }),
    afterRes,
  );
  assert.equal(afterRes.statusCode, 200);
  assert.equal(afterRes.payload?.authenticated, false);
});

test("logout revokes the presented credential without invalidating another session", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const first = await seedActiveHumanBearerForServerTests({
    req: createReq(),
    userId: "test_human_parallel_sessions_uid",
    email: "human-parallel-sessions@example.com",
    churchId: "test_human_parallel_sessions_church",
  });
  const second = await seedActiveHumanBearerForServerTests({
    req: createReq(),
    userId: first.userId,
    email: "human-parallel-sessions@example.com",
    churchId: first.churchId,
  });
  assert.notEqual(first.humanApiToken, second.humanApiToken);

  const firstBootstrap = createRes();
  await authHandlers.getAuthMe(
    createReq({
      headers: { cookie: `worshipsync_human_auth=${first.humanApiToken}` },
    }),
    firstBootstrap,
  );
  const logoutRes = createRes();
  await authHandlers.logout(
    createReq({
      headers: {
        cookie: `worshipsync_human_auth=${first.humanApiToken}`,
        "x-csrf-token": firstBootstrap.payload.csrfToken,
      },
    }),
    logoutRes,
  );
  assert.equal(logoutRes.statusCode, 200);

  const firstAfterLogout = createRes();
  await authHandlers.getAuthMe(
    createReq({
      headers: { cookie: `worshipsync_human_auth=${first.humanApiToken}` },
    }),
    firstAfterLogout,
  );
  const secondAfterLogout = createRes();
  await authHandlers.getAuthMe(
    createReq({
      headers: { cookie: `worshipsync_human_auth=${second.humanApiToken}` },
    }),
    secondAfterLogout,
  );
  assert.equal(firstAfterLogout.payload?.authenticated, false);
  assert.equal(secondAfterLogout.payload?.authenticated, true);
});

test("createSharedDataToken succeeds for valid human Bearer when Firebase Admin is configured", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  if (!authRuntimeInfo.hasFirebaseAdmin) {
    t.skip("needs Firebase Admin credentials for createCustomToken");
    return;
  }
  const req = createReq();
  const { humanApiToken, churchId } = await seedActiveHumanBearerForServerTests(
    {
      req,
      userId: "test_human_bearer_uid_4",
      email: "human-bearer-test-4@example.com",
      churchId: "test_human_bearer_church_4",
    },
  );
  const res = createRes();
  await authHandlers.createSharedDataToken(
    createReq({
      headers: { authorization: `Bearer ${humanApiToken}` },
    }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload?.success, true);
  assert.ok(typeof res.payload?.token === "string" && res.payload.token.length > 0);
  assert.equal(res.payload?.database, `rtdb_${churchId}`);
});
