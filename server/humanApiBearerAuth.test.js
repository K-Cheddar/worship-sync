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
import crypto from "node:crypto";
import express from "express";
import session from "express-session";
import { createTeamsStreamRouteHandler } from "./teamsStreamRoute.js";
import { addTeamsSseClient, emitTeamsEvent, removeTeamsSseClient } from "./teamsSse.js";

const {
  authHandlers,
  COLLECTIONS,
  appendHumanApiToken,
  createHumanCredentialHttpLifecycle,
  getDoc,
  requireBroadTeamsViewSession,
  resolveRequestBootstrap,
  seedActiveHumanBearerForServerTests,
  canSeedHumanBearerAuthForServerTests,
  setAuthReadObserverForServerTests,
  setFirebaseAuthForServerTests,
  setServerFirestoreForTests,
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

test("human bootstrap publishes current authority revisions without lifetime churn", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const { humanApiToken, membershipId } = await seedActiveHumanBearerForServerTests({
    req: createReq(),
    userId: "test_human_revision_scope_uid",
    email: "human-revision-scope@example.com",
    churchId: "test_human_revision_scope_church",
  });
  await setDoc(COLLECTIONS.memberships, membershipId, { permissionsRevision: 8 }, { merge: true });

  const response = createRes();
  await authHandlers.getAuthMe(createReq({
    headers: { authorization: `Bearer ${humanApiToken}` },
  }), response);
  assert.equal(response.payload?.authorizationScope?.membershipRevision, 8);
  assert.equal(response.payload?.authorizationScope?.applicationCredentialRevision, 1);
  assert.ok(response.payload?.authorizationScope?.applicationCredentialId);
  assert.equal("lifetimeRevision" in response.payload.authorizationScope, false);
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

test("human credential resolution does not mutate Express session state", async (t) => {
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
  assert.equal(upgradeRes.cookies.length, 0);

  const missing = createHumanSessionReq("missing-device-id");
  assert.equal(await resolveRequestBootstrap(missing.req), null);
  assert.equal(missing.wasDestroyed(), false);

  await setDoc(
    "trustedHumanDevices",
    deviceId,
    { userId, revokedAt: new Date().toISOString() },
    { merge: true },
  );
  const revoked = createHumanSessionReq();
  assert.equal(await resolveRequestBootstrap(revoked.req), null);
  assert.equal(revoked.wasDestroyed(), false);

  await setDoc(
    "trustedHumanDevices",
    deviceId,
    { userId: "another-user", revokedAt: null },
    { merge: true },
  );
  const foreign = createHumanSessionReq();
  assert.equal(await resolveRequestBootstrap(foreign.req), null);
  assert.equal(foreign.wasDestroyed(), false);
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

test("HttpOnly human credential resolution is response side-effect free", async (t) => {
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
  assert.equal(res.cookies.length, 0);
});

test("legacy Electron bearer remains usable when cookie acceptance is unverified", async (t) => {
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
  assert.equal(response.cookies.length, 0);

  const staleBearerResponse = createRes();
  await authHandlers.getAuthMe(createReq({
    headers: { authorization: `Bearer ${humanApiToken}` },
  }), staleBearerResponse);
  assert.equal(staleBearerResponse.payload?.authenticated, true);
});

test("temporary durable resolver failures remain indeterminate on REST and SSE", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const suffix = Date.now();
  const { humanApiToken, churchId } = await seedActiveHumanBearerForServerTests({
    req: createReq(),
    userId: `human_outage_${suffix}`,
    email: `human-outage-${suffix}@example.com`,
    churchId: `human_outage_church_${suffix}`,
  });

  for (const code of ["unavailable", "deadline-exceeded", "ECONNRESET"]) {
    const failure = Object.assign(new Error("temporary auth record lookup failure"), { code });
    setServerFirestoreForTests({
      collection: () => ({
        where() { return this; },
        limit() { return this; },
        async get() { throw failure; },
      }),
    });
    try {
      const response = createRes();
      await authHandlers.getAuthMe(createReq({
        headers: { authorization: `Bearer ${humanApiToken}` },
      }), response);
      assert.equal(response.statusCode, 503, `REST ${code}`);
      assert.equal(response.payload.authenticated, undefined, `REST ${code}`);
      assert.equal(response.payload.code, "AUTHORIZATION_UNAVAILABLE", `REST ${code}`);
    } finally {
      setServerFirestoreForTests(null);
    }
  }

  const failure = Object.assign(new Error("Firestore deadline exceeded"), { code: "deadline-exceeded" });
  setServerFirestoreForTests({
    collection: () => ({
      where() { return this; },
      limit() { return this; },
      async get() { throw failure; },
    }),
  });
  const app = express();
  app.use(session({ secret: "test-auth-session", resave: false, saveUninitialized: false }));
  app.use("/api", createHumanCredentialHttpLifecycle());
  app.get("/api/churches/:churchId/teams/stream", createTeamsStreamRouteHandler({
    requireBroadTeamsViewSession,
    addTeamsSseClient,
    removeTeamsSseClient,
    onError: () => {},
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(() => new Promise((resolve) => {
    setServerFirestoreForTests(null);
    server.close(() => resolve());
    server.closeAllConnections();
  }));
  const address = server.address();
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/churches/${churchId}/teams/stream`, {
      headers: {
        authorization: `Bearer ${humanApiToken}`,
        accept: "text/event-stream",
      },
    });
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.code, "AUTHORIZATION_UNAVAILABLE");
    assert.equal(body.error, "Could not verify current access. Try again.");
  } finally {
    setServerFirestoreForTests(null);
  }
});

test("durable credential resolver revalidates an established SSE response without cookie or session writes", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const suffix = Date.now();
  const { humanApiToken, churchId } = await seedActiveHumanBearerForServerTests({
    req: createReq(),
    userId: `human_sse_resolver_${suffix}`,
    email: `human-sse-resolver-${suffix}@example.com`,
    churchId: `human_sse_resolver_church_${suffix}`,
  });
  const credentialId = `hac_${crypto.createHash("sha256").update(humanApiToken).digest("hex")}`;
  const activityBefore = (await getDoc(COLLECTIONS.humanApiCredentials, credentialId)).lastActivityAt;
  const app = express();
  app.use(session({ secret: "test-auth-session", resave: false, saveUninitialized: false }));
  app.use("/api", createHumanCredentialHttpLifecycle());
  let authorizationChecks = 0;
  app.get("/api/churches/:churchId/teams/stream", createTeamsStreamRouteHandler({
    requireBroadTeamsViewSession: async (req, tenantId) => {
      authorizationChecks += 1;
      return requireBroadTeamsViewSession(req, tenantId);
    },
    addTeamsSseClient,
    removeTeamsSseClient,
    heartbeatIntervalMs: 35,
    maxConnectionLifetimeMs: 5_000,
    onError: () => {},
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(() => new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));
  const address = server.address();
  const response = await fetch(
    `http://127.0.0.1:${address.port}/api/churches/${churchId}/teams/stream`,
    {
      headers: {
        authorization: `Bearer ${humanApiToken}`,
        accept: "text/event-stream",
        "x-worshipsync-human-activity": String(Date.now()),
      },
    },
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("set-cookie"), null);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let streamText = "";
  const readUntil = async (expected, timeoutMs = 1_500) => {
    const deadline = Date.now() + timeoutMs;
    while (!streamText.includes(expected) && Date.now() < deadline) {
      let timeout;
      const result = await Promise.race([
        reader.read(),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${expected}`)), Math.max(1, deadline - Date.now()));
        }),
      ]).finally(() => clearTimeout(timeout));
      if (result.done) break;
      streamText += decoder.decode(result.value, { stream: true });
    }
    assert.match(streamText, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  };
  try {
    await readUntil("authorization-verified");
    await readUntil("keep-alive");
    assert.ok(authorizationChecks >= 2, `fresh checks=${authorizationChecks}`);
    emitTeamsEvent(churchId, "schedule-updated");
    await readUntil("teams-data-changed");
    assert.ok(authorizationChecks >= 3, `event checks=${authorizationChecks}`);
    assert.equal(response.headers.get("set-cookie"), null);
    const activityAfter = (await getDoc(COLLECTIONS.humanApiCredentials, credentialId)).lastActivityAt;
    assert.equal(activityAfter, activityBefore);
  } finally {
    await reader.cancel().catch(() => {});
  }
});

test("an established durable SSE closes on credential expiry, revocation, or indeterminate lookup", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const suffix = Date.now();
  const userId = `human_sse_lifecycle_${suffix}`;
  const churchId = `human_sse_lifecycle_church_${suffix}`;
  const tokens = await Promise.all([0, 1, 2].map(() => seedActiveHumanBearerForServerTests({
    req: createReq(),
    userId,
    email: `human-sse-lifecycle-${suffix}@example.com`,
    churchId,
  }).then(({ humanApiToken }) => ({
    token: humanApiToken,
    id: `hac_${crypto.createHash("sha256").update(humanApiToken).digest("hex")}`,
  }))));
  const app = express();
  app.use(session({ secret: "test-auth-session", resave: false, saveUninitialized: false }));
  app.use("/api", createHumanCredentialHttpLifecycle());
  const streamErrors = [];
  app.get("/api/churches/:churchId/teams/stream", createTeamsStreamRouteHandler({
    requireBroadTeamsViewSession,
    addTeamsSseClient,
    removeTeamsSseClient,
    heartbeatIntervalMs: 30,
    maxConnectionLifetimeMs: 5_000,
    onError: (_message, error) => streamErrors.push(error),
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(() => new Promise((resolve) => {
    setServerFirestoreForTests(null);
    server.close(() => resolve());
    server.closeAllConnections();
  }));
  const address = server.address();
  const openStream = async (token) => {
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/churches/${churchId}/teams/stream`,
      {
        headers: {
          authorization: `Bearer ${token}`,
          accept: "text/event-stream",
        },
      },
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("set-cookie"), null);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const deadline = Date.now() + 1_500;
    while (!text.includes("authorization-verified") && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    assert.match(text, /authorization-verified/);
    return { reader, decoder, text };
  };
  const waitForStreamClose = async (stream) => {
    const deadline = Date.now() + 1_500;
    while (Date.now() < deadline) {
      let timeout;
      const result = await Promise.race([
        stream.reader.read(),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error("SSE did not close after authorization changed.")), 500);
        }),
      ]).finally(() => clearTimeout(timeout));
      if (result.done) return;
      stream.text += stream.decoder.decode(result.value, { stream: true });
    }
    throw new Error("SSE did not close after authorization changed.");
  };

  const expired = await openStream(tokens[0].token);
  await setDoc(COLLECTIONS.humanApiCredentials, tokens[0].id, {
    lastActivityAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
  }, { merge: true });
  await waitForStreamClose(expired);
  assert.equal(expired.text.includes("access-revoked"), false);

  const revoked = await openStream(tokens[1].token);
  await setDoc(COLLECTIONS.humanApiCredentials, tokens[1].id, {
    revokedAt: new Date().toISOString(),
  }, { merge: true });
  await waitForStreamClose(revoked);
  assert.equal(revoked.text.includes("access-revoked"), false);

  const unavailable = await openStream(tokens[2].token);
  setServerFirestoreForTests({
    collection: () => ({
      where() { return this; },
      limit() { return this; },
      async get() {
        throw Object.assign(new Error("Firestore temporarily unavailable"), {
          code: "unavailable",
        });
      },
    }),
  });
  try {
    await waitForStreamClose(unavailable);
    assert.equal(unavailable.text.includes("access-revoked"), false);
    assert.ok(streamErrors.some((error) => error?.code === "unavailable"));
  } finally {
    setServerFirestoreForTests(null);
    for (const stream of [expired, revoked, unavailable]) {
      await stream.reader.cancel().catch(() => {});
    }
  }
});

test("HTTP activity renewal is throttled and the cookie stops at authorized lifetime", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const suffix = Date.now();
  const { humanApiToken } = await seedActiveHumanBearerForServerTests({
    req: createReq(),
    userId: `human_activity_${suffix}`,
    email: `human-activity-${suffix}@example.com`,
    churchId: `human_activity_church_${suffix}`,
  });
  const credentialId = `hac_${crypto.createHash("sha256").update(humanApiToken).digest("hex")}`;
  const oldActivityAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  await setDoc(COLLECTIONS.humanApiCredentials, credentialId, {
    lastActivityAt: oldActivityAt,
  }, { merge: true });
  const app = express();
  app.use(session({ secret: "test-auth-session", resave: false, saveUninitialized: false }));
  app.use("/api", createHumanCredentialHttpLifecycle());
  app.get("/api/private", async (req, res) => {
    const bootstrap = await resolveRequestBootstrap(req);
    return res.json({ authenticated: bootstrap?.authenticated === true });
  });
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(() => new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}/api/private`;
  const activityAt = Date.now();
  const response = await fetch(url, {
    headers: {
      cookie: `worshipsync_human_auth=${humanApiToken}`,
      "x-worshipsync-human-activity": String(activityAt),
    },
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).authenticated, true);
  const activityAfter = await getDoc(COLLECTIONS.humanApiCredentials, credentialId);
  assert.equal(activityAfter.lastActivityAt, new Date(activityAt).toISOString());
  assert.equal(activityAfter.authorizationRevision, 1);
  assert.equal(activityAfter.lifetimeRevision, 2);
  const setCookie = response.headers.get("set-cookie");
  assert.match(setCookie || "", /worshipsync_human_auth=/);
  assert.match(setCookie || "", /HttpOnly/i);

  const secondActivityAt = Date.now();
  const nextResponse = await fetch(url, {
    headers: {
      cookie: `worshipsync_human_auth=${humanApiToken}`,
      "x-worshipsync-human-activity": String(secondActivityAt),
    },
  });
  assert.equal(nextResponse.status, 200);
  assert.equal(nextResponse.headers.get("set-cookie"), null);
  assert.equal(
    (await getDoc(COLLECTIONS.humanApiCredentials, credentialId)).lastActivityAt,
    activityAfter.lastActivityAt,
  );
  assert.equal((await getDoc(COLLECTIONS.humanApiCredentials, credentialId)).lifetimeRevision, 2);
});

test("Electron credential replacement uses a bounded handover confirmed by an authenticated HTTP request", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const suffix = Date.now();
  const parentReq = createReq();
  const { humanApiToken: parentToken, userId, churchId } =
    await seedActiveHumanBearerForServerTests({
      req: parentReq,
      userId: `human_handover_${suffix}`,
      email: `human-handover-${suffix}@example.com`,
      churchId: `human_handover_church_${suffix}`,
    });
  const parentId = `hac_${crypto.createHash("sha256").update(parentToken).digest("hex")}`;
  const handoverReq = createReq({
    headers: {
      authorization: `Bearer ${parentToken}`,
      origin: "null",
      "x-worshipsync-client": "electron",
    },
    session: parentReq.session,
  });
  const issuedRes = createRes();
  const payload = await appendHumanApiToken(
    handoverReq,
    issuedRes,
    { success: true },
    { user: { uid: userId }, church: { churchId }, device: null },
  );
  const childToken = payload.humanApiToken;
  assert.match(childToken, /^wsh_/);
  assert.equal(issuedRes.cookies.length, 1);

  const parentBeforeConfirmation = await getDoc(COLLECTIONS.humanApiCredentials, parentId);
  assert.equal(parentBeforeConfirmation.revokedAt, null);
  assert.ok(parentBeforeConfirmation.pendingReplacementId);
  const childId = `hac_${crypto.createHash("sha256").update(childToken).digest("hex")}`;
  const childBeforeConfirmation = await getDoc(COLLECTIONS.humanApiCredentials, childId);
  assert.equal(childBeforeConfirmation.pendingHandover, true);
  assert.equal(childBeforeConfirmation.createdAt, parentBeforeConfirmation.createdAt);
  assert.ok(Date.parse(childBeforeConfirmation.handoverExpiresAt) <= Date.parse(
    new Date(Date.parse(parentBeforeConfirmation.createdAt) + 30 * 24 * 60 * 60 * 1000).toISOString(),
  ));
  assert.ok(Date.parse(childBeforeConfirmation.handoverExpiresAt) <= Date.now() + 7 * 24 * 60 * 60 * 1000);

  const app = express();
  app.use(session({ secret: "test-auth-session", resave: false, saveUninitialized: false }));
  app.use("/api", createHumanCredentialHttpLifecycle());
  app.get("/api/auth/me", authHandlers.getAuthMe);
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(() => new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));
  const address = server.address();
  const response = await fetch(`http://127.0.0.1:${address.port}/api/auth/me`, {
    headers: {
      authorization: `Bearer ${childToken}`,
      origin: "null",
      "x-worshipsync-client": "electron",
    },
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).authenticated, true);
  assert.ok((await getDoc(COLLECTIONS.humanApiCredentials, parentId)).revokedAt);
  assert.equal((await getDoc(COLLECTIONS.humanApiCredentials, childId)).pendingHandover, false);
});

test("expired or revoked parent handovers cannot be confirmed", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const suffix = Date.now();
  const issueReplacement = async (label) => {
    const parentReq = createReq();
    const { humanApiToken, userId, churchId } = await seedActiveHumanBearerForServerTests({
      req: parentReq,
      userId: `human_handover_invalid_${label}_${suffix}`,
      email: `human-handover-invalid-${label}-${suffix}@example.com`,
      churchId: `human_handover_invalid_${label}_church_${suffix}`,
    });
    const parentId = `hac_${crypto.createHash("sha256").update(humanApiToken).digest("hex")}`;
    const replacement = await appendHumanApiToken(createReq({
      headers: {
        authorization: `Bearer ${humanApiToken}`,
        origin: "null",
        "x-worshipsync-client": "electron",
      },
      session: parentReq.session,
    }), createRes(), { success: true }, { user: { uid: userId }, church: { churchId }, device: null });
    return {
      parentId,
      parentToken: humanApiToken,
      childId: `hac_${crypto.createHash("sha256").update(replacement.humanApiToken).digest("hex")}`,
      childToken: replacement.humanApiToken,
    };
  };
  const expired = await issueReplacement("expired");
  const expiry = new Date(0).toISOString();
  await setDoc(COLLECTIONS.humanApiCredentials, expired.parentId, {
    pendingReplacementExpiresAt: expiry,
  }, { merge: true });
  await setDoc(COLLECTIONS.humanApiCredentials, expired.childId, {
    handoverExpiresAt: expiry,
  }, { merge: true });

  const revoked = await issueReplacement("revoked");
  await setDoc(COLLECTIONS.humanApiCredentials, revoked.parentId, {
    revokedAt: new Date().toISOString(),
  }, { merge: true });

  const app = express();
  app.use(session({ secret: "test-auth-session", resave: false, saveUninitialized: false }));
  app.use("/api", createHumanCredentialHttpLifecycle());
  app.get("/api/auth/me", authHandlers.getAuthMe);
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(() => new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));
  const address = server.address();
  for (const replacement of [expired, revoked]) {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/auth/me`, {
      headers: {
        authorization: `Bearer ${replacement.childToken}`,
        origin: "null",
        "x-worshipsync-client": "electron",
      },
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).authenticated, false);
    assert.equal((await getDoc(COLLECTIONS.humanApiCredentials, replacement.childId)).pendingHandover, true);
  }
  assert.equal((await getDoc(COLLECTIONS.humanApiCredentials, expired.parentId)).revokedAt, null);
});

test("an account switch cannot claim and retire the prior account credential", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const suffix = Date.now();
  const parentReq = createReq();
  const { humanApiToken: parentToken, userId: parentUserId } =
    await seedActiveHumanBearerForServerTests({
      req: parentReq,
      userId: `human_handover_parent_${suffix}`,
      email: `human-handover-parent-${suffix}@example.com`,
      churchId: `human_handover_parent_church_${suffix}`,
    });
  const parentId = `hac_${crypto.createHash("sha256").update(parentToken).digest("hex")}`;
  const childPayload = await appendHumanApiToken(
    createReq({
      headers: {
        authorization: `Bearer ${parentToken}`,
        origin: "null",
        "x-worshipsync-client": "electron",
      },
    }),
    createRes(),
    { success: true },
    {
      user: { uid: `human_handover_other_${suffix}` },
      church: { churchId: `human_handover_other_church_${suffix}` },
      device: null,
    },
  );
  const childId = `hac_${crypto.createHash("sha256").update(childPayload.humanApiToken).digest("hex")}`;
  const parent = await getDoc(COLLECTIONS.humanApiCredentials, parentId);
  const child = await getDoc(COLLECTIONS.humanApiCredentials, childId);
  assert.equal(parent.userId, parentUserId);
  assert.equal(parent.revokedAt, null);
  assert.equal(parent.pendingReplacementId, undefined);
  assert.equal(child.userId, `human_handover_other_${suffix}`);
  assert.equal(child.pendingHandover, undefined);
  assert.equal(child.parentCredentialId, undefined);
});

test("a church switch starts an independent credential without retiring the prior church session", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const suffix = Date.now();
  const parentReq = createReq();
  const { humanApiToken: parentToken, userId, churchId } = await seedActiveHumanBearerForServerTests({
    req: parentReq,
    userId: `human_handover_church_switch_${suffix}`,
    email: `human-handover-church-switch-${suffix}@example.com`,
    churchId: `human_handover_church_a_${suffix}`,
  });
  const otherChurchId = `human_handover_church_b_${suffix}`;
  await setDoc(COLLECTIONS.churches, otherChurchId, {
    churchId: otherChurchId,
    name: "Second synthetic church",
    status: "active",
    adminCount: 0,
    contentDatabaseKey: `db_${otherChurchId}`,
  });
  await setDoc(COLLECTIONS.memberships, `${otherChurchId}_${userId}`, {
    membershipId: `${otherChurchId}_${userId}`,
    churchId: otherChurchId,
    userId,
    role: "member",
    status: "active",
    controllerAccess: "full",
    appAccess: "full",
    permissions: { teams: "none", services: "none", teamScopes: {} },
  });

  const parentId = `hac_${crypto.createHash("sha256").update(parentToken).digest("hex")}`;
  const replacement = await appendHumanApiToken(createReq({
    headers: {
      authorization: `Bearer ${parentToken}`,
      origin: "null",
      "x-worshipsync-client": "electron",
    },
    session: parentReq.session,
  }), createRes(), { success: true }, {
    user: { uid: userId },
    church: { churchId: otherChurchId },
    device: null,
  });
  const childId = `hac_${crypto.createHash("sha256").update(replacement.humanApiToken).digest("hex")}`;
  const parent = await getDoc(COLLECTIONS.humanApiCredentials, parentId);
  const child = await getDoc(COLLECTIONS.humanApiCredentials, childId);
  assert.equal(parent.revokedAt, null);
  assert.equal(parent.pendingReplacementId, undefined);
  assert.equal(child.churchId, otherChurchId);
  assert.equal(child.pendingHandover, undefined);
  assert.equal(child.parentCredentialId, undefined);

  const originalBootstrap = createRes();
  await authHandlers.getAuthMe(createReq({ headers: { authorization: `Bearer ${parentToken}` } }), originalBootstrap);
  const switchedBootstrap = createRes();
  await authHandlers.getAuthMe(createReq({ headers: { authorization: `Bearer ${replacement.humanApiToken}` } }), switchedBootstrap);
  assert.equal(originalBootstrap.payload.churchId, churchId);
  assert.equal(switchedBootstrap.payload.churchId, otherChurchId);
});

test("logout during a pending credential handover revokes both linked credentials", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const suffix = Date.now();
  const parentReq = createReq();
  const { humanApiToken: parentToken, userId, churchId } =
    await seedActiveHumanBearerForServerTests({
      req: parentReq,
      userId: `human_handover_logout_${suffix}`,
      email: `human-handover-logout-${suffix}@example.com`,
      churchId: `human_handover_logout_church_${suffix}`,
    });
  const parentId = `hac_${crypto.createHash("sha256").update(parentToken).digest("hex")}`;
  const issueRes = createRes();
  const payload = await appendHumanApiToken(
    createReq({
      headers: {
        authorization: `Bearer ${parentToken}`,
        origin: "null",
        "x-worshipsync-client": "electron",
      },
      session: parentReq.session,
    }),
    issueRes,
    { success: true },
    { user: { uid: userId }, church: { churchId }, device: null },
  );
  const childToken = payload.humanApiToken;
  const childId = `hac_${crypto.createHash("sha256").update(childToken).digest("hex")}`;
  const bootstrap = createRes();
  await authHandlers.getAuthMe(createReq({
    headers: { authorization: `Bearer ${parentToken}` },
  }), bootstrap);
  const logout = createRes();
  await authHandlers.logout(createReq({
    headers: {
      authorization: `Bearer ${parentToken}`,
      "x-csrf-token": bootstrap.payload.csrfToken,
    },
  }), logout);
  assert.equal(logout.statusCode, 200);
  assert.ok((await getDoc(COLLECTIONS.humanApiCredentials, parentId)).revokedAt);
  assert.ok((await getDoc(COLLECTIONS.humanApiCredentials, childId)).revokedAt);
  const after = createRes();
  await authHandlers.getAuthMe(createReq({
    headers: { authorization: `Bearer ${childToken}` },
  }), after);
  assert.equal(after.payload.authenticated, false);
});

test("legacy Express session migration can happen at SSE admission only", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const suffix = Date.now();
  const { userId, churchId } = await seedActiveHumanBearerForServerTests({
    req: createReq(),
    userId: `human_sse_migration_${suffix}`,
    email: `human-sse-migration-${suffix}@example.com`,
    churchId: `human_sse_migration_church_${suffix}`,
  });
  const app = express();
  app.use(session({ secret: "test-auth-session", resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    req.session.auth = {
      sessionKind: "human",
      userId,
      churchId,
      issuedAt: Date.now(),
    };
    next();
  });
  app.use("/api", createHumanCredentialHttpLifecycle());
  app.get("/api/auth/me", authHandlers.getAuthMe);
  app.get("/api/churches/:churchId/teams/stream", createTeamsStreamRouteHandler({
    requireBroadTeamsViewSession,
    addTeamsSseClient,
    removeTeamsSseClient,
    heartbeatIntervalMs: 35,
    maxConnectionLifetimeMs: 5_000,
    onError: () => {},
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(() => new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));
  const address = server.address();
  const response = await fetch(
    `http://127.0.0.1:${address.port}/api/churches/${churchId}/teams/stream`,
    { headers: { accept: "text/event-stream" } },
  );
  assert.equal(response.status, 200);
  const issuedCookies = response.headers.getSetCookie();
  const durableCookie = issuedCookies.find((cookie) => cookie.startsWith("worshipsync_human_auth="));
  assert.ok(durableCookie);
  const token = decodeURIComponent(durableCookie.split(";", 1)[0].split("=", 2)[1]);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let streamText = "";
  try {
    while (!streamText.includes("keep-alive")) {
      const { value, done } = await reader.read();
      if (done) break;
      streamText += decoder.decode(value, { stream: true });
    }
    assert.match(streamText, /authorization-verified/);
    assert.equal(response.headers.getSetCookie().filter((cookie) => cookie.startsWith("worshipsync_human_auth=")).length, 1);
  } finally {
    await reader.cancel().catch(() => {});
  }

  const bootstrapResponse = await fetch(`http://127.0.0.1:${address.port}/api/auth/me`, {
    headers: { cookie: `worshipsync_human_auth=${encodeURIComponent(token)}` },
  });
  assert.equal(bootstrapResponse.status, 200);
  assert.equal((await bootstrapResponse.json()).authenticated, true);
});

test("temporary legacy-session lookup failures preserve the session for recovery", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const suffix = Date.now();
  const { userId, churchId } = await seedActiveHumanBearerForServerTests({
    req: createReq(),
    userId: `human_legacy_outage_${suffix}`,
    email: `human-legacy-outage-${suffix}@example.com`,
    churchId: `human_legacy_outage_church_${suffix}`,
  });
  const app = express();
  app.use(session({ secret: "test-auth-session", resave: false, saveUninitialized: false }));
  app.post("/__test/legacy-session", (req, res) => {
    req.session.auth = { sessionKind: "human", userId, churchId, issuedAt: Date.now() };
    return res.json({ success: true });
  });
  app.use("/api", createHumanCredentialHttpLifecycle());
  app.get("/api/auth/me", authHandlers.getAuthMe);
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(() => new Promise((resolve) => {
    setServerFirestoreForTests(null);
    server.close(() => resolve());
    server.closeAllConnections();
  }));
  const address = server.address();
  const started = await fetch(`http://127.0.0.1:${address.port}/__test/legacy-session`, {
    method: "POST",
  });
  const sessionCookie = started.headers.getSetCookie()
    .find((cookie) => cookie.startsWith("connect.sid="))
    ?.split(";", 1)[0];
  assert.ok(sessionCookie, "the fixture establishes a persisted Express session");
  const readMe = () => fetch(`http://127.0.0.1:${address.port}/api/auth/me`, {
    headers: { cookie: sessionCookie },
  });
  const failingFirestore = (failure) => ({
    collection: () => ({
      where() { return this; },
      limit() { return this; },
      async get() { throw failure; },
    }),
  });

  setServerFirestoreForTests(failingFirestore(
    Object.assign(new Error("Firestore lookup deadline exceeded"), { code: "deadline-exceeded" }),
  ));
  const firestoreOutage = await readMe();
  assert.equal(firestoreOutage.status, 503);
  assert.equal((await firestoreOutage.json()).code, "AUTHORIZATION_UNAVAILABLE");

  setServerFirestoreForTests(null);
  const recovered = await readMe();
  assert.equal(recovered.status, 200);
  assert.equal((await recovered.json()).authenticated, true);

  await setDoc(COLLECTIONS.memberships, `${churchId}_${userId}`, { status: "revoked" }, { merge: true });
  const permissionLoss = await readMe();
  assert.equal(permissionLoss.status, 403);
  await setDoc(COLLECTIONS.memberships, `${churchId}_${userId}`, { status: "active" }, { merge: true });

  setServerFirestoreForTests(failingFirestore(
    Object.assign(new Error("Network connection reset"), { code: "ECONNRESET" }),
  ));
  const networkInterruption = await readMe();
  assert.equal(networkInterruption.status, 503);
  assert.equal((await networkInterruption.json()).code, "AUTHORIZATION_UNAVAILABLE");

  setServerFirestoreForTests(null);
  const recoveredAgain = await readMe();
  assert.equal(recoveredAgain.status, 200);
  assert.equal((await recoveredAgain.json()).authenticated, true);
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

test("legacy Express session migration can mint shared-data tokens without a resolved credential identity", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const { churchId, userId } = await seedActiveHumanBearerForServerTests({
    req: createReq(),
    userId: "test_human_legacy_token_uid",
    email: "human-legacy-token@example.com",
    churchId: "test_human_legacy_token_church",
  });
  const signed = [];
  setFirebaseAuthForServerTests({
    createCustomToken: async (uid, claims) => {
      signed.push({ uid, claims });
      return "injectable-test-custom-token";
    },
  });
  const originalFlag = process.env.AUTHZ_RTDB_HARDENED_ISSUANCE;
  process.env.AUTHZ_RTDB_HARDENED_ISSUANCE = "false";
  t.after(() => {
    setFirebaseAuthForServerTests(null);
    if (originalFlag === undefined) delete process.env.AUTHZ_RTDB_HARDENED_ISSUANCE;
    else process.env.AUTHZ_RTDB_HARDENED_ISSUANCE = originalFlag;
  });

  const req = createReq({
    headers: { "x-worshipsync-instance-id": "legacy-session-tab-1234" },
    session: {
      auth: { sessionKind: "human", userId, churchId, issuedAt: Date.now() },
      cookie: { expires: new Date(Date.now() + 60 * 60 * 1000).toISOString() },
    },
  });
  req.originalUrl = "/api/auth/shared-data-token";
  const migrationResponse = createRes();
  let nextCalled = false;
  await createHumanCredentialHttpLifecycle()(req, migrationResponse, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);
  assert.equal(migrationResponse.cookies.length, 1);

  const response = createRes();
  await authHandlers.createSharedDataToken(req, response);
  assert.equal(response.statusCode, 200);
  assert.equal(response.payload?.success, true);
  assert.equal(response.payload?.database, `rtdb_${churchId}`);
  assert.equal(response.payload?.token, "injectable-test-custom-token");
  assert.equal(signed.length, 1);
  assert.equal(signed[0].uid, userId);
  assert.equal(signed[0].claims.sessionKind, "human");
  assert.equal(signed[0].claims.applicationCredentialId, undefined);
  assert.equal(signed[0].claims.applicationCredentialRevision, undefined);
  assert.ok(response.payload?.instanceId);
});

test("hardened issuance fails closed for a legacy session without a durable credential identity", async (t) => {
  if (skipUnlessHumanBearerSeedInMemory(t)) return;
  const { churchId, userId } = await seedActiveHumanBearerForServerTests({
    req: createReq(),
    userId: "test_human_hardened_legacy_uid",
    email: "human-hardened-legacy@example.com",
    churchId: "test_human_hardened_legacy_church",
  });
  const signed = [];
  setFirebaseAuthForServerTests({
    createCustomToken: async (uid, claims) => {
      signed.push({ uid, claims });
      return "must-not-be-signed";
    },
  });
  const originalFlag = process.env.AUTHZ_RTDB_HARDENED_ISSUANCE;
  const originalApproval = process.env.AUTHZ_PRODUCTION_ENFORCEMENT_APPROVED;
  process.env.AUTHZ_RTDB_HARDENED_ISSUANCE = "true";
  process.env.AUTHZ_PRODUCTION_ENFORCEMENT_APPROVED = "false";
  t.after(() => {
    setFirebaseAuthForServerTests(null);
    if (originalFlag === undefined) delete process.env.AUTHZ_RTDB_HARDENED_ISSUANCE;
    else process.env.AUTHZ_RTDB_HARDENED_ISSUANCE = originalFlag;
    if (originalApproval === undefined) delete process.env.AUTHZ_PRODUCTION_ENFORCEMENT_APPROVED;
    else process.env.AUTHZ_PRODUCTION_ENFORCEMENT_APPROVED = originalApproval;
  });
  const req = createReq({
    headers: { "x-worshipsync-instance-id": "legacy-session-tab-5678" },
    session: { auth: { sessionKind: "human", userId, churchId, issuedAt: Date.now() } },
  });
  const response = createRes();
  await authHandlers.createSharedDataToken(req, response);
  assert.equal(response.statusCode, 503);
  assert.equal(response.payload?.code, "AUTHORIZATION_UNAVAILABLE");
  assert.equal(signed.length, 0);
});
