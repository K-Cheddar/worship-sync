import assert from "node:assert/strict";
import { createSign, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import PouchDB from "pouchdb";
import { tsImport } from "tsx/esm/api";

import {
  ensureNewWorshipSyncContentDatabaseSecure,
} from "../../server/couchContentDatabase.js";
import { issueCouchDbJwt } from "../../server/couchDbJwt.js";

const { createScopedCouchDbCredentialTransport } = await tsImport(
  "../../client/src/utils/couchDbCredentialTransport.ts",
  import.meta.url,
);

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

const createPouchFetch = (baseOrigin, tokenProvider, trace = []) => {
  const transport = createScopedCouchDbCredentialTransport({
    acquireCredential: () => tokenProvider.current(),
    fetchImpl: (request) => {
      trace.push(`${request.method} ${new URL(request.url).pathname}`);
      return fetch(request);
    },
  });
  transport.setScope(tokenProvider.scope);
  return transport.createFetch(tokenProvider.scope, baseOrigin);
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

const assertBulkDocsAccepted = (result, expectedCount, label) => {
  assert.equal(result.response.status, 201, `${label}: CouchDB bulk endpoint status`);
  assert.ok(Array.isArray(result.json), `${label}: bulk response must be a per-document result array`);
  assert.equal(result.json.length, expectedCount, `${label}: one result is required for each submitted document`);
  for (const item of result.json) {
    assert.equal(item.ok, true, `${label}: ${item.id || "document"} failed: ${item.error || "unknown error"} ${item.reason || ""}`);
  }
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
  const parsedCouchDbUrl = new URL(couchDbUrl);
  const loopbackHost = parsedCouchDbUrl.hostname.replace(/^\[|\]$/g, "");
  if (
    parsedCouchDbUrl.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "::1"].includes(loopbackHost) ||
    !parsedCouchDbUrl.port || parsedCouchDbUrl.username || parsedCouchDbUrl.password ||
    (parsedCouchDbUrl.pathname !== "/" && parsedCouchDbUrl.pathname !== "") ||
    parsedCouchDbUrl.search || parsedCouchDbUrl.hash
  ) {
    throw new Error("CouchDB integration only accepts an explicit loopback HTTP test endpoint.");
  }
  const adminAuth = basic(adminUser, adminPassword);
  const provisioner = {
    baseUrl: couchDbUrl,
    user: adminUser,
    password: adminPassword,
  };
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const encodedSongId = encodeURIComponent("song:integration");
  const churchAKey = `integration-a-${suffix}`;
  const churchBKey = `integration-b-${suffix}`;
  const dbA = `worship-sync-${churchAKey}`;
  const dbB = `worship-sync-${churchBKey}`;
  const boardDb = `worship-sync-boards-integration-${suffix}`;
  const localNames = [
    `scoped-integration-pull-${suffix}`,
    `scoped-integration-reader-${suffix}`,
    `scoped-integration-music-${suffix}`,
    `scoped-integration-renewal-${suffix}`,
    `scoped-integration-foreign-${suffix}`,
    `scoped-integration-reader-push-${suffix}`,
    `scoped-integration-pull-b-${suffix}`,
    `scoped-integration-music-denied-${suffix}`,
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
  const tokenA = {
    scope: { churchId: `church-${suffix}-a`, accountId: `user-a-${suffix}`, databaseKey: churchAKey },
    current: async () => credentialsA,
  };
  const tokenB = {
    scope: { churchId: `church-${suffix}-b`, accountId: `user-b-${suffix}`, databaseKey: churchBKey },
    current: async () => credentialsB,
  };

  try {
    const ensuredA = await ensureNewWorshipSyncContentDatabaseSecure(churchAKey, provisioner);
    const ensuredB = await ensureNewWorshipSyncContentDatabaseSecure(churchBKey, provisioner);
    assert.equal(ensuredA.created, true);
    assert.equal(ensuredB.created, true);
    assert.equal((await ensureNewWorshipSyncContentDatabaseSecure(churchAKey, provisioner)).created, false);
    for (const systemDb of ["_users", "_replicator", "_global_changes"]) {
      const systemDbCreate = await couchRequest(couchDbUrl, `/${systemDb}`, {
        method: "PUT",
        auth: adminAuth,
        body: {},
      });
      assert.ok([201, 202, 412].includes(systemDbCreate.response.status), `required system DB ${systemDb} should be initialized`);
    }
    const boardCreate = await couchRequest(couchDbUrl, `/${boardDb}`, {
      method: "PUT",
      body: {},
      auth: adminAuth,
      headers: { "Content-Type": "application/json" },
    });
    assert.ok([201, 202, 412].includes(boardCreate.response.status), "shared boards test DB should exist");

    remoteA = new PouchDB(dbUrlA, { fetch: createPouchFetch(new URL(dbUrlA).origin, tokenA, traceA) });
    remoteB = new PouchDB(dbUrlB, { fetch: createPouchFetch(new URL(dbUrlB).origin, tokenB) });

    const tokenAResponse = await couchRequest(couchDbUrl, "/_session", { auth: authenticate(credentialsA.token) });
    const tokenBResponse = await couchRequest(couchDbUrl, "/_session", { auth: authenticate(credentialsB.token) });
    assert.equal(tokenAResponse.response.status, 200);
    assert.equal(tokenAResponse.json?.userCtx?.name, `user-a-${suffix}`);
    assert.ok(tokenAResponse.json?.userCtx?.roles?.includes(ensuredA.expectedMemberRole));
    assert.equal(tokenBResponse.response.status, 200);
    assert.equal(tokenBResponse.json?.userCtx?.name, `user-b-${suffix}`);
    const workstationCredential = getCredential(`church-${suffix}-a`, churchAKey, `device-${suffix}`, "music", "workstation");
    const workstationSession = await couchRequest(couchDbUrl, "/_session", { auth: authenticate(workstationCredential.token) });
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
          { _id: "preferences", docType: "preferences", controller: { theme: "default" } },
          { _id: "service-outline", docType: "itemListDetails", items: [], overlays: [] },
          { _id: "media-item:protected", docType: "mediaItem", fileName: "protected.mp4" },
        ],
      },
    });
    assertBulkDocsAccepted(seed, 7, "administrator seed bulk write");
    const seedB = await couchRequest(couchDbUrl, `/${dbB}/_bulk_docs`, {
      method: "POST",
      auth: adminAuth,
      headers: { "Content-Type": "application/json" },
      body: { docs: [{ _id: "church-b-seed", type: "free", docType: "item", text: "Synthetic church B" }] },
    });
    assertBulkDocsAccepted(seedB, 1, "Church B seed bulk write");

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
    const readerCredentialProvider = {
      scope: { churchId: `church-${suffix}-a`, accountId: `reader-${suffix}`, databaseKey: churchAKey },
      current: async () => readerCredential,
    };
    const readerDb = new PouchDB(dbUrlA, {
      fetch: createPouchFetch(new URL(dbUrlA).origin, readerCredentialProvider),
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
    const readerPushOutcome = await readerPush.then(
      (result) => ({ result }),
      (error) => ({ error }),
    );
    if (readerPushOutcome.error) {
      assert.ok(
        deniedStatus.has(readerPushOutcome.error.status) || readerDenied.length > 0,
        `reader push should fail with an authorization denial: ${readerPushOutcome.error.message}`,
      );
    }
    assert.ok(
      readerDenied.length > 0 || readerPushOutcome.error || readerPushOutcome.result?.docs_written < 1,
      "PouchDB push should report a reader's per-document denial or reject with an authorization error",
    );
    assert.equal(await readerPushLocal.get("reader-replication-write").then(() => true, () => false), true, "reader pending edit must remain local");
    assert.equal(await readerDb.get("reader-replication-write").then(() => true, () => false), false);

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
    const musicCredentialProvider = {
      scope: { churchId: `church-${suffix}-a`, accountId: `music-${suffix}`, databaseKey: churchAKey },
      current: async () => musicCredential,
    };
    const musicTrace = [];
    const musicDb = new PouchDB(dbUrlA, {
      fetch: createPouchFetch(new URL(dbUrlA).origin, musicCredentialProvider, musicTrace),
    });
    const musicSong = await musicDb.put({ _id: "music-song", type: "song", docType: "item", name: "Synthetic music edit" });
    assert.ok(musicSong.rev);
    const existingLegacySong = await musicDb.get("legacy-song");
    const editedLegacySong = await musicDb.put({ ...existingLegacySong, name: "Music edited legacy hymn" });
    assert.ok(editedLegacySong.rev);
    const musicOtherDoc = await musicDb.put({ _id: "music-custom", type: "free", docType: "item", text: "must fail" }).catch((error) => error);
    assert.ok(deniedStatus.has(musicOtherDoc.status), "Music must not write custom item documents");
    const musicUnknown = await musicDb.put({ _id: "music-unknown", docType: "future-document" }).catch((error) => error);
    assert.ok(deniedStatus.has(musicUnknown.status), "unknown document types must fail closed");
    const reservedSong = await musicDb.put({ _id: "ItemLists", type: "song", docType: "item" }).catch((error) => error);
    assert.ok(deniedStatus.has(reservedSong.status), "Music cannot classify a reserved preference ID as a song");
    const existingPreferences = await musicDb.get("preferences");
    const preferenceEdit = await musicDb.put({ ...existingPreferences, controller: { theme: "changed" } }).catch((error) => error);
    assert.ok(deniedStatus.has(preferenceEdit.status), "Music cannot modify church preferences");
    const preferenceToSong = await musicDb.put({ ...existingPreferences, docType: "item", type: "song" }).catch((error) => error);
    assert.ok(deniedStatus.has(preferenceToSong.status), "Music cannot change a preference document's category");
    const existingOutline = await musicDb.get("service-outline");
    const outlineEdit = await musicDb.put({ ...existingOutline, items: [{ id: "unauthorized" }] }).catch((error) => error);
    assert.ok(deniedStatus.has(outlineEdit.status), "Music cannot create or modify service outlines");
    const existingMedia = await musicDb.get("media-item:protected");
    const mediaEdit = await musicDb.put({ ...existingMedia, fileName: "changed.mp4" }).catch((error) => error);
    assert.ok(deniedStatus.has(mediaEdit.status), "Music cannot modify protected media resources");

    const existingCustomItem = await musicDb.get("reader-target");
    const unrelatedSongUpgrade = await musicDb.put({ ...existingCustomItem, type: "song" }).catch((error) => error);
    assert.ok(deniedStatus.has(unrelatedSongUpgrade.status), "Music cannot reclassify a custom document as a song");

    const existingCustomWithHistory = await couchRequest(couchDbUrl, `/${dbA}/reader-target?revs=true`, {
      auth: authenticate(musicCredential.token),
    });
    assert.equal(existingCustomWithHistory.response.status, 200);
    const baseHistory = existingCustomWithHistory.json._revisions;
    assert.ok(baseHistory?.ids?.length, "the revision attack fixture needs the existing ancestor history");
    const branchHash = randomBytes(16).toString("hex");
    const reclassifiedBranch = {
      ...existingCustomWithHistory.json,
      type: "song",
      _rev: `${baseHistory.start + 1}-${branchHash}`,
      _revisions: { start: baseHistory.start + 1, ids: [branchHash, ...baseHistory.ids] },
    };
    const reclassifiedBulk = await couchRequest(couchDbUrl, `/${dbA}/_bulk_docs`, {
      method: "POST",
      auth: authenticate(musicCredential.token),
      headers: { "Content-Type": "application/json" },
      body: { docs: [reclassifiedBranch], new_edits: false },
    });
    assert.equal(reclassifiedBulk.response.status, 201, "CouchDB reports replication document results in the bulk body");
    assert.equal(reclassifiedBulk.json[0]?.error, "forbidden", "Music cannot reclassify an existing non-song through revision insertion");

    const missingAncestorHash = randomBytes(16).toString("hex");
    const missingAncestorBranchHash = randomBytes(16).toString("hex");
    const missingAncestorBranch = {
      ...existingCustomWithHistory.json,
      type: "song",
      _rev: `${baseHistory.start + 2}-${missingAncestorBranchHash}`,
      _revisions: {
        start: baseHistory.start + 2,
        ids: [missingAncestorBranchHash, missingAncestorHash, ...baseHistory.ids],
      },
    };
    const missingAncestorBulk = await couchRequest(couchDbUrl, `/${dbA}/_bulk_docs`, {
      method: "POST",
      auth: authenticate(musicCredential.token),
      headers: { "Content-Type": "application/json" },
      body: { docs: [missingAncestorBranch], new_edits: false },
    });
    assert.equal(missingAncestorBulk.response.status, 201);
    assert.equal(missingAncestorBulk.json[0]?.error, "forbidden", "missing-ancestor branches cannot bypass category validation");

    const tombstoneHash = randomBytes(16).toString("hex");
    const unrelatedTombstone = {
      _id: "reader-target",
      _deleted: true,
      _rev: `${baseHistory.start + 1}-${tombstoneHash}`,
      _revisions: {
        start: baseHistory.start + 1,
        ids: [tombstoneHash, ...baseHistory.ids],
      },
    };
    const deniedTombstone = await couchRequest(couchDbUrl, `/${dbA}/_bulk_docs`, {
      method: "POST",
      auth: authenticate(musicCredential.token),
      headers: { "Content-Type": "application/json" },
      body: { docs: [unrelatedTombstone], new_edits: false },
    });
    assert.equal(deniedTombstone.response.status, 201);
    assert.equal(deniedTombstone.json[0]?.error, "forbidden", "Music cannot tombstone an unrelated document through replication");

    await expectDenied(couchDbUrl, `/${dbA}/_design/worshipsync_security`, authenticate(musicCredential.token), "Music validator replacement", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: { language: "javascript", validate_doc_update: "function(){return;}" },
    });
    await expectDenied(couchDbUrl, `/${dbA}/_security`, authenticate(musicCredential.token), "Music security write", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: { admins: { names: [], roles: [] }, members: { names: [], roles: [] } },
    });

    const deniedMusicLocal = new PouchDB(localNames[7]);
    localDbs.push(deniedMusicLocal);
    await deniedMusicLocal.put({
      _id: "music-replication-denied-retry",
      type: "free",
      docType: "item",
      text: "pending until authorized",
    });
    const deniedMusicPush = deniedMusicLocal.replicate.to(musicDb, { retry: false });
    const musicDeniedEvents = [];
    deniedMusicPush.on("denied", (error) => musicDeniedEvents.push(error));
    const deniedMusicOutcome = await deniedMusicPush.then(
      (result) => ({ result }),
      (error) => ({ error }),
    );
    assert.ok(
      musicDeniedEvents.length > 0 || deniedMusicOutcome.error || deniedMusicOutcome.result?.doc_write_failures > 0,
      "Music replication must report denied non-song writes",
    );
    assert.equal(await deniedMusicLocal.get("music-replication-denied-retry").then(() => true, () => false), true);
    assert.equal(await musicDb.get("music-replication-denied-retry").then(() => true, () => false), false);
    assert.ok(musicTrace.some((entry) => entry.includes("/_local/")), "denied replication must still record its PouchDB checkpoint");

    const fullRetryCredential = getCredential(`church-${suffix}-a`, churchAKey, `full-retry-${suffix}`, "full");
    const fullRetryProvider = {
      scope: { churchId: `church-${suffix}-a`, accountId: `full-retry-${suffix}`, databaseKey: churchAKey },
      current: async () => fullRetryCredential,
    };
    const fullRetryDb = new PouchDB(dbUrlA, {
      fetch: createPouchFetch(new URL(dbUrlA).origin, fullRetryProvider),
    });
    const sameCheckpointRetry = await deniedMusicLocal.replicate.to(fullRetryDb, { retry: false });
    assert.equal(sameCheckpointRetry.docs_written, 0, "the normal checkpoint skips a denied document after permissions change");
    assert.equal(await fullRetryDb.get("music-replication-denied-retry").then(() => true, () => false), false);
    const targetedRetry = await deniedMusicLocal.replicate.to(fullRetryDb, {
      retry: false,
      doc_ids: ["music-replication-denied-retry"],
    });
    assert.equal(targetedRetry.docs_written, 1, "a doc_ids retry uses a fresh checkpoint and resends the preserved local revision");
    assert.equal((await fullRetryDb.get("music-replication-denied-retry")).text, "pending until authorized");

    const musicLocal = new PouchDB(localNames[2]);
    localDbs.push(musicLocal);
    await remoteA.replicate.to(musicLocal, { retry: false });
    await musicLocal.put({
      _id: "music-replication-song",
      type: "song",
      docType: "item",
      name: "Offline song",
      lyrics: "Authorized offline edit",
      _attachments: {
        score: { content_type: "text/plain", data: Buffer.from("offline song attachment") },
      },
    });
    await musicLocal.put({
      _id: `song-v2:root:${encodedSongId}`,
      docType: "song-v2-root",
      songId: "song:integration",
      songSchemaVersion: 2,
      name: "V2 integration song",
      selectedArrangement: 0,
      arrangementIds: ["verse"],
    });
    await musicLocal.put({
      _id: `song-v2:arrangement:${encodedSongId}:verse`,
      docType: "song-v2-arrangement",
      songId: "song:integration",
      arrangementId: "verse",
      name: "Verse",
      formattedLyrics: [],
      songOrder: [],
      slideIds: ["slide-1"],
    });
    await musicLocal.put({
      _id: `song-v2:slide:${encodedSongId}:verse:slide-1`,
      docType: "song-v2-slide",
      songId: "song:integration",
      arrangementId: "verse",
      id: "slide-1",
      text: "V2 lyric",
    });
    const cleanupChildId = `song-v2:arrangement:${encodedSongId}:orphaned`;
    const cleanupRevision = "4-abcd";
    await musicLocal.put({
      _id: `song-v2:cleanup:${encodedSongId}:${encodeURIComponent(cleanupChildId)}`,
      docType: "song-v2-cleanup",
      songId: "song:integration",
      documentId: cleanupChildId,
      revision: cleanupRevision,
    });
    const arrangementPrefix = `song-v2:arrangement:${encodedSongId}:`;
    await musicLocal.put({
      _id: `song-v2:cleanup-discovery:${encodedSongId}`,
      docType: "song-v2-cleanup-discovery",
      songId: "song:integration",
      pendingPrefixes: [arrangementPrefix],
      cursors: { [arrangementPrefix]: cleanupChildId },
    });
    await musicLocal.put({
      _id: `song-v2:cleanup-quarantine:${encodedSongId}:${encodeURIComponent(cleanupChildId)}:${encodeURIComponent(cleanupRevision)}`,
      docType: "song-v2-cleanup-quarantine",
      songId: "song:integration",
      documentId: cleanupChildId,
      failedRevision: cleanupRevision,
      currentRevision: "5-ef01",
      reason: "stale revision",
      quarantinedAt: new Date().toISOString(),
    });
    const musicReplicator = musicLocal.replicate.to(musicDb, { retry: false });
    const denied = [];
    musicReplicator.on("denied", (error) => denied.push(error));
    const musicReplicationResult = await musicReplicator;
    assert.equal(denied.length, 0, "authorized Music song revisions must not be reported as denied");
    assert.ok(musicReplicationResult.docs_written >= 7, "authorized Music song and cleanup changes must replicate");
    assert.equal((await musicDb.get("music-replication-song")).lyrics, "Authorized offline edit");
    assert.equal((await musicDb.get(`song-v2:root:${encodedSongId}`)).name, "V2 integration song");
    assert.equal((await musicDb.get(`song-v2:arrangement:${encodedSongId}:verse`)).slideIds[0], "slide-1");
    const musicAttachment = await musicDb.getAttachment("music-replication-song", "score");
    const musicAttachmentText = Buffer.isBuffer(musicAttachment)
      ? musicAttachment.toString("utf8")
      : await musicAttachment.text();
    assert.equal(musicAttachmentText, "offline song attachment");

    const formattedArrangement = await musicLocal.get(`song-v2:arrangement:${encodedSongId}:verse`);
    const formattedArrangementWrite = await musicLocal.put({
      ...formattedArrangement,
      formattedLyrics: [{ type: "lyrics", name: "Verse", words: "Formatted words", slideSpan: 1, id: "formatted-1" }],
      songOrder: [{ id: "formatted-1", name: "Verse" }],
    });
    assert.ok(formattedArrangementWrite.rev);
    await musicLocal.replicate.to(musicDb, { retry: false });
    const storedArrangement = await musicDb.get(`song-v2:arrangement:${encodedSongId}:verse`);
    assert.equal(storedArrangement.formattedLyrics[0].words, "Formatted words");

    const musicDelete = await musicLocal.get("music-replication-song");
    await musicLocal.remove(musicDelete);
    await musicLocal.replicate.to(musicDb, { retry: false });
    assert.equal(await musicDb.get("music-replication-song").then(() => true, () => false), false, "Music song tombstones must synchronize");

    const tenantBTransportProvider = {
      scope: { churchId: `church-${suffix}-b`, accountId: `cross-tenant-${suffix}`, databaseKey: churchBKey },
      current: async () => credentialsA,
    };
    const tenantAOnB = new PouchDB(dbUrlB, {
      fetch: createPouchFetch(new URL(dbUrlB).origin, tenantBTransportProvider),
    });
    const foreignLocal = new PouchDB(localNames[4]);
    localDbs.push(foreignLocal);
    await assert.rejects(
      tenantAOnB.replicate.to(foreignLocal, { retry: false }),
      /credential response was invalid/,
      "the production transport must reject a tenant A token returned for a tenant B scope",
    );
    assert.equal(await foreignLocal.allDocs().then((result) => result.total_rows), 0, "cross-tenant pull must not disclose documents");
    await tenantAOnB.close();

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
    for (const missingClaim of ["exp", "iat", "iss", "aud"]) {
      const missingClaims = {
        sub: `missing-${missingClaim}-${suffix}`,
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        iss: issuer,
        aud: audience,
        jti: randomUUID(),
        "_couchdb.roles": [ensuredA.expectedMemberRole],
      };
      delete missingClaims[missingClaim];
      const missingClaimsToken = makeRawJwt({ privateKey, kid, payload: missingClaims });
      const missingClaimsResult = await couchRequest(couchDbUrl, `/${dbA}/_all_docs?limit=0`, {
        auth: authenticate(missingClaimsToken),
      });
      assert.equal(missingClaimsResult.response.status, 404, `missing required JWT claim ${missingClaim} should receive CouchDB's missing-claim response`);
    }
    const validTokenParts = credentialsA.token.split(".");
    const signature = validTokenParts[2];
    const changedSignature = `${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;
    await expectDenied(
      couchDbUrl,
      `/${dbA}/_all_docs?limit=0`,
      authenticate(`${validTokenParts[0]}.${validTokenParts[1]}.${changedSignature}`),
      "modified JWT signature",
    );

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
    const renewedCredential = () => getCredential(`church-${suffix}-a`, churchAKey, `renewal-${suffix}`, "full");
    const renewalState = {
      scope: { churchId: `church-${suffix}-a`, accountId: `renewal-${suffix}`, databaseKey: churchAKey },
      current: async () => {
        renewalCount += 1;
        return renewalCount === 1 ? {
          database: dbA,
          token: renewalState.token,
          expiresAt: new Date(Date.now() + 4 * 60_000).toISOString(),
        } : renewedCredential();
      },
      token: "",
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
