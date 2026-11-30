import assert from "node:assert/strict";
import { createSign, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import PouchDB from "pouchdb";

import {
  ensureNewWorshipSyncContentDatabaseSecure,
} from "../../server/couchContentDatabase.js";
import { issueCouchDbJwt } from "../../server/couchDbJwt.js";

const base64url = (value) => Buffer.from(value).toString("base64url");
const deniedStatus = new Set([401, 403]);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const makeBootstrap = ({ churchId, database, userId, access, sessionKind = "human" }) => ({
  authenticated: true,
  sessionKind,
  churchId,
  churchStatus: "active",
  database,
  role: "member",
  controllerAccess: access,
  appAccess: access,
  user: sessionKind === "human" ? { uid: userId } : null,
  device: sessionKind === "workstation" ? { deviceId: userId } : null,
});

const makeRawJwt = ({ privateKey, kid, payload }) => {
  const head = base64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
  const body = base64url(JSON.stringify(payload));
  const unsigned = `${head}.${body}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  return `${unsigned}.${signer.sign(privateKey, "base64url")}`;
};

const createPouchFetch = (baseOrigin, tokenProvider, trace = []) => async (input, init = {}) => {
  const requestUrl = input instanceof Request ? input.url : String(input);
  const parsedUrl = new URL(requestUrl);
  if (parsedUrl.origin !== baseOrigin) {
    throw new Error("PouchDB attempted to send CouchDB credentials to another origin.");
  }

  const run = async (token) => {
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init.headers || {}).forEach((value, name) => headers.set(name, value));
    headers.set("Authorization", `Bearer ${token}`);
    const request = new Request(input, {
      ...init,
      headers,
      credentials: "omit",
      redirect: "error",
    });
    trace.push(`${request.method} ${new URL(request.url).pathname}`);
    return fetch(request);
  };

  let response = await run(tokenProvider.current());
  if (response.status === 401 && tokenProvider.refresh) {
    await response.arrayBuffer();
    const token = await tokenProvider.refresh();
    response = await run(token);
  }
  return response;
};

const couchRequest = async (base, path, { method = "GET", body, headers = {}, auth } = {}) => {
  const requestHeaders = new Headers(headers);
  if (auth) requestHeaders.set("Authorization", auth);
  const response = await fetch(`${base}${path}`, {
    method,
    headers: requestHeaders,
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(10000),
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* CouchDB may return text/plain. */ }
  return { response, text, json };
};

const authenticate = (token) => `Bearer ${token}`;
const basic = (name, password) => `Basic ${Buffer.from(`${name}:${password}`).toString("base64")}`;

const expectDenied = async (base, path, auth, label, options = {}) => {
  const result = await couchRequest(base, path, { ...options, auth });
  assert.ok(deniedStatus.has(result.response.status), `${label}: expected denial, received ${result.response.status}`);
};

const waitForDocument = async (db, id, timeoutMs = 10000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { return await db.get(id); } catch { await delay(100); }
  }
  throw new Error(`Timed out waiting for synchronized document ${id}.`);
};

export const runCouchDbTenantIntegration = async ({
  couchDbUrl,
  adminUser,
  adminPassword,
  privateKey,
  kid,
  issuer,
  audience,
}) => {
  const adminAuth = basic(adminUser, adminPassword);
  const provisioner = {
    baseUrl: couchDbUrl,
    user: adminUser,
    password: adminPassword,
  };
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const churchAKey = `integration-a-${suffix}`;
  const churchBKey = `integration-b-${suffix}`;
  const dbA = `worship-sync-${churchAKey}`;
  const dbB = `worship-sync-${churchBKey}`;
  const boardDb = "worship-sync-boards";
  const localNames = [
    `scoped-integration-pull-${suffix}`,
    `scoped-integration-reader-${suffix}`,
    `scoped-integration-music-${suffix}`,
    `scoped-integration-renewal-${suffix}`,
    `scoped-integration-foreign-${suffix}`,
    `scoped-integration-reader-push-${suffix}`,
    `scoped-integration-pull-b-${suffix}`,
  ];
  const localDbs = [];
  let remoteA;
  let remoteB;

  const getCredential = (churchId, database, userId, access, sessionKind = "human") =>
    issueCouchDbJwt({
      bootstrap: makeBootstrap({ churchId, database, userId, access, sessionKind }),
      privateKey,
      keyId: kid,
      issuer,
      audience,
      lifetimeSeconds: 300,
    });

  const credentialsA = getCredential(`church-${suffix}-a`, churchAKey, `user-a-${suffix}`, "full");
  const credentialsB = getCredential(`church-${suffix}-b`, churchBKey, `user-b-${suffix}`, "full");
  const dbUrlA = `${couchDbUrl}/${encodeURIComponent(dbA)}`;
  const dbUrlB = `${couchDbUrl}/${encodeURIComponent(dbB)}`;
  const traceA = [];
  const tokenA = { current: () => credentialsA.token };
  const tokenB = { current: () => credentialsB.token };

  try {
    const ensuredA = await ensureNewWorshipSyncContentDatabaseSecure(churchAKey, provisioner);
    const ensuredB = await ensureNewWorshipSyncContentDatabaseSecure(churchBKey, provisioner);
    assert.equal(ensuredA.created, true);
    assert.equal(ensuredB.created, true);
    assert.equal((await ensureNewWorshipSyncContentDatabaseSecure(churchAKey, provisioner)).created, false);
    const boardCreate = await couchRequest(couchDbUrl, `/${boardDb}`, {
      method: "PUT",
      body: {},
      auth: adminAuth,
      headers: { "Content-Type": "application/json" },
    });
    assert.ok([201, 202, 412].includes(boardCreate.response.status), "shared boards test DB should exist");

    remoteA = new PouchDB(dbUrlA, { fetch: createPouchFetch(new URL(dbUrlA).origin, tokenA, traceA) });
    remoteB = new PouchDB(dbUrlB, { fetch: createPouchFetch(new URL(dbUrlB).origin, tokenB) });

    const tokenAResponse = await couchRequest(couchDbUrl, `/${dbA}/_session`, { auth: authenticate(credentialsA.token) });
    const tokenBResponse = await couchRequest(couchDbUrl, `/${dbB}/_session`, { auth: authenticate(credentialsB.token) });
    assert.equal(tokenAResponse.response.status, 200);
    assert.equal(tokenAResponse.json?.userCtx?.name, `user-a-${suffix}`);
    assert.ok(tokenAResponse.json?.userCtx?.roles?.includes(ensuredA.expectedMemberRole));
    assert.equal(tokenBResponse.response.status, 200);
    assert.equal(tokenBResponse.json?.userCtx?.name, `user-b-${suffix}`);
    const workstationCredential = getCredential(`church-${suffix}-a`, churchAKey, `device-${suffix}`, "music", "workstation");
    const workstationSession = await couchRequest(couchDbUrl, `/${dbA}/_session`, { auth: authenticate(workstationCredential.token) });
    assert.equal(workstationSession.json?.userCtx?.name, `workstation:device-${suffix}`);

    await expectDenied(couchDbUrl, `/${dbA}/_all_docs?limit=0`, undefined, "anonymous church A");
    await expectDenied(couchDbUrl, `/${dbB}/_all_docs?limit=0`, undefined, "anonymous church B");
    const allowedA = await couchRequest(couchDbUrl, `/${dbA}/_all_docs?limit=0`, { auth: authenticate(credentialsA.token) });
    const allowedB = await couchRequest(couchDbUrl, `/${dbB}/_all_docs?limit=0`, { auth: authenticate(credentialsB.token) });
    assert.equal(allowedA.response.status, 200);
    assert.equal(allowedB.response.status, 200);
    await expectDenied(couchDbUrl, `/${dbB}/_all_docs?limit=0`, authenticate(credentialsA.token), "A to B");
    await expectDenied(couchDbUrl, `/${dbA}/_all_docs?limit=0`, authenticate(credentialsB.token), "B to A");
    await expectDenied(couchDbUrl, `/${boardDb}/_all_docs?limit=0`, authenticate(credentialsA.token), "tenant JWT to shared boards");
    await expectDenied(couchDbUrl, `/${boardDb}/_all_docs?limit=0`, undefined, "anonymous shared boards");
    await expectDenied(couchDbUrl, "/_all_dbs", authenticate(credentialsA.token), "tenant JWT _all_dbs");
    await expectDenied(couchDbUrl, `/worship-sync-unauthorized-${suffix}`, authenticate(credentialsA.token), "tenant database creation", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: {},
    });

    const seed = await couchRequest(couchDbUrl, `/${dbA}/_bulk_docs`, {
      method: "POST",
      auth: adminAuth,
      headers: { "Content-Type": "application/json" },
      body: {
        docs: [
          { _id: "legacy-song", type: "song", docType: "item", name: "Synthetic hymn" },
          { _id: "reader-target", type: "free", docType: "item", text: "Synthetic text" },
          { _id: "unknown-target", docType: "unknown", payload: "synthetic" },
          { _id: "conflict-target", type: "free", docType: "item", text: "baseline" },
        ],
      },
    });
    assert.equal(seed.response.status, 201);
    const seedB = await couchRequest(couchDbUrl, `/${dbB}/_bulk_docs`, {
      method: "POST",
      auth: adminAuth,
      headers: { "Content-Type": "application/json" },
      body: { docs: [{ _id: "church-b-seed", type: "free", docType: "item", text: "Synthetic church B" }] },
    });
    assert.equal(seedB.response.status, 201);

    const localPull = new PouchDB(localNames[0]);
    localDbs.push(localPull);
    const initialPull = await remoteA.replicate.to(localPull, { retry: false });
    assert.equal((await localPull.get("legacy-song")).name, "Synthetic hymn");
    assert.ok(traceA.some((entry) => entry.includes("/_local/")), "replication should create CouchDB checkpoints");
    assert.ok(traceA.some((entry) => entry.includes("/_changes")), "PouchDB should use CouchDB changes feed");

    const replayTraceStart = traceA.length;
    await remoteA.replicate.to(localPull, { retry: false });
    const replayTrace = traceA.slice(replayTraceStart);
    assert.ok(replayTrace.some((entry) => entry.includes("/_local/")), "checkpoint should be reused on subsequent pull");
    assert.equal(initialPull.ok, true);
    const localPullB = new PouchDB(localNames[6]);
    localDbs.push(localPullB);
    const initialPullB = await remoteB.replicate.to(localPullB, { retry: false });
    assert.equal(initialPullB.ok, true);
    assert.equal((await localPullB.get("church-b-seed")).text, "Synthetic church B");

    await localPull.put({ _id: "full-write", type: "free", docType: "item", text: "kept local and synced" });
    const fullPush = await localPull.replicate.to(remoteA, { retry: false });
    assert.equal(fullPush.ok, true);
    assert.equal((await remoteA.get("full-write")).text, "kept local and synced");
    assert.ok(traceA.some((entry) => entry.includes("/_bulk_docs")), "PouchDB push should use bulk document replication");

    await localPull.put({
      _id: "attachment-song",
      type: "song",
      docType: "item",
      name: "Synthetic attachment song",
      _attachments: {
        score: { content_type: "text/plain", data: Buffer.from("synthetic attachment") },
      },
    });
    await localPull.replicate.to(remoteA, { retry: false });
    const attachment = await remoteA.getAttachment("attachment-song", "score");
    const attachmentText = Buffer.isBuffer(attachment)
      ? attachment.toString("utf8")
      : await attachment.text();
    assert.equal(attachmentText, "synthetic attachment");

    const readerCredential = getCredential(`church-${suffix}-a`, churchAKey, `reader-${suffix}`, "view");
    const readerDb = new PouchDB(dbUrlA, {
      fetch: createPouchFetch(new URL(dbUrlA).origin, { current: () => readerCredential.token }),
    });
    const readerPut = await readerDb.put({ _id: "reader-write", type: "free", docType: "item" }).catch((error) => error);
    assert.ok(deniedStatus.has(readerPut.status), "reader direct PUT should be rejected");
    await expectDenied(couchDbUrl, `/${dbA}/_security`, authenticate(readerCredential.token), "reader _security write", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: { admins: { names: [], roles: [] }, members: { names: [], roles: [] } },
    });

    const readerPushLocal = new PouchDB(localNames[5]);
    localDbs.push(readerPushLocal);
    await readerPushLocal.put({ _id: "reader-replication-write", type: "free", docType: "item", text: "preserve this pending edit" });
    const readerPush = readerPushLocal.replicate.to(readerDb, { retry: false });
    const readerDenied = [];
    readerPush.on("denied", (error) => readerDenied.push(error));
    const readerPushResult = await readerPush;
    assert.ok(readerDenied.length > 0 || readerPushResult.docs_written < 1, "PouchDB push should report reader's per-document denial");
    assert.equal(await readerPushLocal.get("reader-replication-write").then(() => true, () => false), true, "reader pending edit must remain local");
    assert.equal(await readerDb.get("reader-replication-write").then(() => true, () => false), false);

    const foreignLocal = new PouchDB(localNames[4]);
    localDbs.push(foreignLocal);
    const tenantARemoteB = new PouchDB(dbUrlB, {
      fetch: createPouchFetch(new URL(dbUrlB).origin, tokenA),
    });
    const foreignPull = tenantARemoteB.replicate.to(foreignLocal, { retry: false });
    const foreignDenied = [];
    foreignPull.on("denied", (error) => foreignDenied.push(error));
    const foreignPullResult = await foreignPull;
    assert.ok(foreignDenied.length > 0 || foreignPullResult.ok === false, "PouchDB cross-tenant pull should be denied");
    assert.equal(await foreignLocal.allDocs().then((result) => result.total_rows), 0, "cross-tenant pull must not disclose documents");
    await tenantARemoteB.close();

    const designWrite = await couchRequest(couchDbUrl, `/${dbA}/_design/tenant-attack`, {
      method: "PUT",
      auth: authenticate(credentialsA.token),
      headers: { "Content-Type": "application/json" },
      body: { language: "javascript", views: {} },
    });
    assert.ok(deniedStatus.has(designWrite.response.status), "tenant design doc write should be rejected");
    await expectDenied(couchDbUrl, `/${dbA}`, authenticate(credentialsA.token), "tenant database delete", { method: "DELETE" });
    await expectDenied(couchDbUrl, `/${dbA}/_security`, authenticate(credentialsA.token), "full tenant _security write", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: { admins: { names: [], roles: [] }, members: { names: [], roles: [] } },
    });

    const musicCredential = getCredential(`church-${suffix}-a`, churchAKey, `music-${suffix}`, "music");
    const musicDb = new PouchDB(dbUrlA, {
      fetch: createPouchFetch(new URL(dbUrlA).origin, { current: () => musicCredential.token }),
    });
    const musicSong = await musicDb.put({ _id: "music-song", type: "song", docType: "item", name: "Synthetic music edit" });
    assert.ok(musicSong.rev);
    const musicOtherDoc = await musicDb.put({ _id: "music-custom", type: "free", docType: "item", text: "must fail" }).catch((error) => error);
    assert.ok(deniedStatus.has(musicOtherDoc.status), "Music must not write custom item documents");
    const musicUnknown = await musicDb.put({ _id: "music-unknown", docType: "future-document" }).catch((error) => error);
    assert.ok(deniedStatus.has(musicUnknown.status), "unknown document types must fail closed");

    const musicLocal = new PouchDB(localNames[2]);
    localDbs.push(musicLocal);
    await remoteA.replicate.to(musicLocal, { retry: false });
    await musicLocal.put({ _id: "music-replication-song", type: "song", docType: "item", name: "Offline song" });
    const musicReplicator = musicLocal.replicate.to(musicDb, { retry: false });
    const denied = [];
    musicReplicator.on("denied", (error) => denied.push(error));
    const musicReplicationResult = await musicReplicator;
    assert.ok(denied.length > 0 || musicReplicationResult.docs_written < 1, "PouchDB must report a denied per-document write");
    assert.equal(await musicDb.get("music-replication-song").then(() => true, () => false), false);
    assert.equal(await musicLocal.get("music-replication-song").then(() => true, () => false), true, "denied local changes must remain available");

    const conflictBase = await couchRequest(couchDbUrl, `/${dbA}/conflict-target`, { auth: adminAuth });
    const pulledConflict = await localPull.get("conflict-target");
    await localPull.put({ ...pulledConflict, text: "client branch" });
    const serverBranch = { ...conflictBase.json, text: "server branch" };
    const remoteBranch = await couchRequest(couchDbUrl, `/${dbA}/conflict-target`, {
      method: "PUT",
      auth: adminAuth,
      headers: { "Content-Type": "application/json" },
      body: serverBranch,
    });
    assert.equal(remoteBranch.response.status, 201);
    await localPull.replicate.to(remoteA, { retry: false });
    const conflictResult = await remoteA.get("conflict-target", { conflicts: true });
    assert.ok(conflictResult._conflicts?.length, "authorized conflict revisions should replicate without being flattened");
    await remoteA.replicate.to(localPull, { retry: false });
    assert.ok((await localPull.get("conflict-target", { conflicts: true }))._conflicts?.length);

    const deleteLocal = new PouchDB(localNames[0]);
    const deleteDoc = await deleteLocal.get("full-write");
    await deleteLocal.remove(deleteDoc);
    await deleteLocal.replicate.to(remoteA, { retry: false });
    assert.equal(await remoteA.get("full-write").then(() => true, () => false), false, "deletion tombstones should replicate");

    const legacyUser = `legacy_shared_${suffix}`;
    const legacyPassword = randomBytes(24).toString("base64url");
    const legacyUserDocId = `_users/org.couchdb.user:${legacyUser}`;
    const legacyCreate = await couchRequest(couchDbUrl, `/${legacyUserDocId}`, {
      method: "PUT",
      auth: adminAuth,
      headers: { "Content-Type": "application/json" },
      body: { name: legacyUser, password: legacyPassword, roles: [], type: "user" },
    });
    assert.equal(legacyCreate.response.status, 201);
    const legacySession = await couchRequest(couchDbUrl, "/_session", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `name=${encodeURIComponent(legacyUser)}&password=${encodeURIComponent(legacyPassword)}`,
    });
    const oldAuthSession = legacySession.response.headers.get("set-cookie")?.match(/AuthSession=([^;]+)/)?.[1];
    assert.equal(legacySession.response.status, 200);
    assert.ok(oldAuthSession, "synthetic legacy test user should receive a test cookie");
    await expectDenied(couchDbUrl, `/${dbA}/_all_docs?limit=0`, `Cookie: AuthSession=${oldAuthSession}`, "legacy cookie while cookie auth is disabled");

    const legacyUserRead = await couchRequest(couchDbUrl, `/${legacyUserDocId}`, { auth: adminAuth });
    assert.equal(legacyUserRead.response.status, 200);
    const legacyRevoke = await couchRequest(couchDbUrl, `/${legacyUserDocId}?rev=${encodeURIComponent(legacyUserRead.json._rev)}`, {
      method: "DELETE",
      auth: adminAuth,
    });
    assert.equal(legacyRevoke.response.status, 200);
    const revokedLegacySession = await couchRequest(couchDbUrl, "/_session", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `name=${encodeURIComponent(legacyUser)}&password=${encodeURIComponent(legacyPassword)}`,
    });
    assert.ok(deniedStatus.has(revokedLegacySession.response.status), "revoked legacy credentials must fail session issuance");
    await expectDenied(couchDbUrl, `/${dbA}/_all_docs?limit=0`, `Cookie: AuthSession=${oldAuthSession}`, "legacy cookie after user revocation");

    // The normal issuer enforces a five-minute minimum. Build a genuinely
    // expired but correctly signed test token to exercise CouchDB's verifier.
    const expiredPayload = {
      sub: `expired-${suffix}`,
      iss: issuer,
      aud: audience,
      iat: Math.floor(Date.now() / 1000) - 60,
      exp: Math.floor(Date.now() / 1000) - 30,
      jti: randomUUID(),
      "_couchdb.roles": [ensuredA.expectedMemberRole],
    };
    const expiredToken = makeRawJwt({ privateKey, kid, payload: expiredPayload });
    await expectDenied(couchDbUrl, `/${dbA}/_all_docs?limit=0`, authenticate(expiredToken), "expired JWT");
    const missingClaimsToken = makeRawJwt({
      privateKey,
      kid,
      payload: {
        sub: `missing-claims-${suffix}`,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 300,
        "_couchdb.roles": [ensuredA.expectedMemberRole],
      },
    });
    await expectDenied(couchDbUrl, `/${dbA}/_all_docs?limit=0`, authenticate(missingClaimsToken), "missing required JWT claims");

    const untrusted = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const untrustedToken = makeRawJwt({
      privateKey: untrusted.privateKey,
      kid: "untrusted-test-key",
      payload: {
        sub: `untrusted-${suffix}`,
        iss: issuer,
        aud: audience,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 300,
        jti: randomUUID(),
        "_couchdb.roles": [ensuredA.expectedMemberRole],
      },
    });
    await expectDenied(couchDbUrl, `/${dbA}/_all_docs?limit=0`, authenticate(untrustedToken), "untrusted signing key");

    let renewalCount = 0;
    const renewedToken = () => getCredential(`church-${suffix}-a`, churchAKey, `renewal-${suffix}`, "full").token;
    const renewalState = {
      current: () => renewalState.token,
      token: getCredential(`church-${suffix}-a`, churchAKey, `renewal-${suffix}`, "full").token,
      refresh: async () => {
        renewalCount += 1;
        renewalState.token = renewedToken();
        return renewalState.token;
      },
    };
    const shortPayload = {
      sub: `renewal-${suffix}`,
      iss: issuer,
      aud: audience,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 2,
      jti: randomUUID(),
      "_couchdb.roles": [
        ensuredA.expectedMemberRole,
        `ws:content:${(await import("../../server/couchDbJwt.js")).getCouchDbTenantRoles(dbA).tenantId}:full`,
      ],
    };
    renewalState.token = makeRawJwt({ privateKey, kid, payload: shortPayload });
    const renewalRemote = new PouchDB(dbUrlA, {
      fetch: createPouchFetch(new URL(dbUrlA).origin, renewalState),
    });
    const renewalLocal = new PouchDB(localNames[3]);
    localDbs.push(renewalLocal);
    const liveSync = renewalLocal.sync(renewalRemote, { live: true, retry: true, batch_size: 5 });
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Live PouchDB replication did not become active.")), 10000);
      liveSync.once("active", () => { clearTimeout(timeout); resolve(); });
      liveSync.once("error", (error) => { clearTimeout(timeout); reject(error); });
    });
    await delay(2500);
    await renewalLocal.put({ _id: "renewal-offline-edit", type: "free", docType: "item", text: "survived credential expiry" });
    const renewalSynced = await waitForDocument(renewalRemote, "renewal-offline-edit", 15000);
    assert.equal(renewalSynced.text, "survived credential expiry");
    assert.ok(renewalCount > 0, "live PouchDB replication should renew an expired JWT after 401");
    liveSync.cancel();

    console.log("PASS anonymous and tenant-scoped authorization matrix");
    console.log("PASS capability validation, protected CouchDB endpoints, JWT expiry, and trusted signing key checks");
    console.log("PASS PouchDB pull, push, bulk docs, attachment, conflict, tombstone, and checkpoint replication");
    console.log("PASS live replication credential renewal and preservation of offline edits");
    console.log("PASS revoked synthetic legacy Basic user and disabled AuthSession cookie acceptance");
  } finally {
    for (const database of localDbs) await database.destroy().catch(() => undefined);
    await remoteA?.close().catch(() => undefined);
    await remoteB?.close().catch(() => undefined);
    await couchRequest(couchDbUrl, `/${dbA}`, { method: "DELETE", auth: adminAuth }).catch(() => undefined);
    await couchRequest(couchDbUrl, `/${dbB}`, { method: "DELETE", auth: adminAuth }).catch(() => undefined);
    await couchRequest(couchDbUrl, `/${boardDb}`, { method: "DELETE", auth: adminAuth }).catch(() => undefined);
  }
};
