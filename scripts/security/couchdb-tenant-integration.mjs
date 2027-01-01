import assert from "node:assert/strict";
import { createSign, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import PouchDB from "pouchdb";
import { tsImport } from "tsx/esm/api";

import {
  ensureNewWorshipSyncContentDatabaseSecure,
} from "../../server/couchContentDatabase.js";
import {
  ensureNewWorshipSyncBoardDatabaseSecure,
  inspectWorshipSyncBoardDatabaseSecurity,
} from "../../server/couchBoardDatabase.js";
import {
  applyWorshipSyncBibleDatabaseSecurity,
  BIBLE_DATABASE_NAME,
  BIBLE_READER_ROLE,
  inspectWorshipSyncBibleDatabaseSecurity,
} from "../../server/couchBibleDatabase.js";
import { getCouchDbBoardRole, getCouchDbTenantRoles, issueCouchDbJwt } from "../../server/couchDbJwt.js";
import { toWorshipSyncBoardsDbName } from "../../server/couchDatabaseName.js";
import { runCouchDbBoardApiIntegration } from "./couchdb-board-api-integration.mjs";
import {
  archiveBoardDoc,
  createAliasDoc,
  createBoardDoc,
  createBoardPostDoc,
  createRetiredBoardAliasLifecycleDoc,
  rotateAliasDoc,
} from "../../server/boardService.js";
import {
  classifyBoardMigrationInventory,
  replicateBoardDocumentIds,
  verifyBoardDocumentIdentities,
} from "../../server/boardMigration.js";

const { createScopedCouchDbCredentialTransport } = await tsImport(
  "../../client/src/utils/couchDbCredentialTransport.ts",
  import.meta.url,
);

const base64url = (value) => Buffer.from(value).toString("base64url");
const deniedStatus = new Set([401, 403]);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const withTimeout = (promise, timeoutMs, message) => new Promise((resolve, reject) => {
  const timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
  promise.then(
    (value) => { clearTimeout(timeout); resolve(value); },
    (error) => { clearTimeout(timeout); reject(error); },
  );
});

const replicationCompletions = new WeakMap();
const waitForReplicationCompletion = (replication) => {
  let completion = replicationCompletions.get(replication);
  if (!completion) {
    completion = once(replication, "complete").then(([result]) => result);
    replicationCompletions.set(replication, completion);
  }
  return completion;
};

const waitForDocumentCheckpoint = (replication, documentId, timeoutMs = 10000) => new Promise((resolve, reject) => {
  let sawDocumentChange = false;
  const finish = (callback, value) => {
    clearTimeout(timeout);
    replication.removeListener("change", onChange);
    replication.removeListener("checkpoint", onCheckpoint);
    replication.removeListener("error", onError);
    callback(value);
  };
  const onChange = (change) => {
    if (change.docs?.some((document) => document._id === documentId)) {
      sawDocumentChange = true;
    }
  };
  const onCheckpoint = (checkpoint) => {
    if (sawDocumentChange && Object.hasOwn(checkpoint, "checkpoint")) {
      finish(resolve, checkpoint.checkpoint);
    }
  };
  const onError = (error) => finish(reject, error);
  const timeout = setTimeout(() => {
    finish(reject, new Error(`Timed out waiting for CouchDB replication checkpoint for ${documentId}`));
  }, timeoutMs);

  replication.on("change", onChange);
  replication.on("checkpoint", onCheckpoint);
  replication.on("error", onError);
});

const cancelReplication = async (replication, description, afterCancel) => {
  const completed = waitForReplicationCompletion(replication);
  if (replication.state !== "cancelled" && replication.state !== "complete") {
    replication.cancel();
    afterCancel?.();
  }
  const result = await completed;
  const statuses = result?.push && result?.pull
    ? [result.push.status, result.pull.status]
    : [result?.status];
  assert.ok(
    statuses.length > 0 && statuses.every((status) => status === "cancelled"),
    `${description} should settle as cancelled`,
  );
  return result;
};

const makeBootstrap = ({ churchId, database, userId, access, sessionKind = "human", role = "member" }) => ({
  authenticated: true,
  sessionKind,
  churchId,
  churchStatus: "active",
  database,
  role,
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

const createPouchTransport = (baseOrigin, tokenProvider, trace = [], fetchImpl = fetch) => {
  const transport = createScopedCouchDbCredentialTransport({
    acquireCredential: () => tokenProvider.current(),
    fetchImpl: async (request) => {
      trace.push(`${request.method} ${new URL(request.url).pathname}`);
      let response;
      try {
        response = await fetchImpl(request);
      } catch (error) {
        if (error?.name === "AbortError") {
          console.error(`PouchDB transport aborted ${request.method} ${new URL(request.url).pathname}.`);
        }
        throw error;
      }
      // PouchDB's Node HTTP adapter looks for node-fetch's .buffer() method
      // before falling back to response.blob(). Native Node fetch has no
      // .buffer(), and handing its Blob to PouchDB's LevelDB adapter breaks
      // attachment hashing. Preserve the Node adapter's expected Buffer path.
      if (typeof response.buffer !== "function") {
        Object.defineProperty(response, "buffer", {
          configurable: true,
          value: async () => Buffer.from(await response.arrayBuffer()),
        });
      }
      return response;
    },
  });
  transport.setScope(tokenProvider.scope);
  return transport;
};

const createPouchFetch = (baseOrigin, tokenProvider, trace = [], fetchImpl = fetch) =>
  createPouchTransport(baseOrigin, tokenProvider, trace, fetchImpl)
    .createFetch(tokenProvider.scope, baseOrigin);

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

const expectJwtRejected = async (base, token, expectedReason, label) => {
  const result = await couchRequest(base, "/_session", { auth: authenticate(token) });
  const expectedReasons = new Set(Array.isArray(expectedReason) ? expectedReason : [expectedReason]);
  assert.equal(result.response.status, 400, `${label}: JWT parse/authentication error status`);
  assert.equal(result.json?.error, "bad_request", `${label}: JWT error type`);
  assert.ok(
    expectedReasons.has(result.json?.reason),
    `${label}: expected JWT error reason ${[...expectedReasons].join(" or ")}, received ${result.json?.reason}`,
  );
};

const expectSecurityWriteDenied = async (base, database, auth, adminAuth, label) => {
  const path = `/${database}/_security`;
  const before = await couchRequest(base, path, { auth: adminAuth });
  assert.equal(before.response.status, 200, `${label}: could not read the pre-write ACL`);
  const attempted = await couchRequest(base, path, {
    method: "PUT",
    auth,
    headers: { "Content-Type": "application/json" },
    body: { admins: { names: [], roles: [] }, members: { names: [], roles: [] } },
  });
  // CouchDB 3.3.3 can return 500 when a non-admin tries to write _security.
  // Verify the ACL did not change so this remains a checked denial, not a
  // broad relaxation of the expected authorization statuses.
  assert.ok(
    deniedStatus.has(attempted.response.status) || attempted.response.status === 500,
    `${label}: expected a denied ACL write, received ${attempted.response.status}`,
  );
  const after = await couchRequest(base, path, { auth: adminAuth });
  assert.equal(after.response.status, 200, `${label}: could not read the post-write ACL`);
  assert.deepEqual(after.json, before.json, `${label}: denied request changed the database ACL`);
};

const assertBulkDocsAccepted = (result, expectedCount, label) => {
  assert.equal(result.response.status, 201, `${label}: CouchDB bulk endpoint status`);
  assert.ok(Array.isArray(result.json), `${label}: bulk response must be a per-document result array`);
  assert.equal(result.json.length, expectedCount, `${label}: one result is required for each submitted document`);
  for (const item of result.json) {
    assert.equal(item.ok, true, `${label}: ${item.id || "document"} failed: ${item.error || "unknown error"} ${item.reason || ""}`);
  }
};

const assertBulkDocsDenied = (result, expectedCount, label) => {
  assert.equal(result.response.status, 201, `${label}: CouchDB bulk endpoint status`);
  assert.ok(Array.isArray(result.json), `${label}: bulk response must contain per-document results`);
  assert.equal(result.json.length, expectedCount, `${label}: one result is required for each submitted document`);
  for (const item of result.json) {
    assert.ok(
      item.error === "forbidden" || item.error === "unauthorized",
      `${label}: ${item.id || "document"} should be rejected individually, received ${item.error || "success"}`,
    );
  }
};

const waitForDocument = async (db, id, timeoutMs = 10000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { return await db.get(id); } catch { await delay(100); }
  }
  throw new Error(`Timed out waiting for synchronized document ${id}.`);
};

const waitForDocumentValue = async (db, id, readValue, expected, timeoutMs = 15000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const document = await db.get(id);
      if (readValue(document) === expected) return document;
    } catch { /* The initial pull may not have reached this document yet. */ }
    await delay(100);
  }
  throw new Error(`Timed out waiting for the expected value in ${id}.`);
};

const seedCouchDocument = async (base, database, document, auth) => {
  const result = await couchRequest(
    base,
    `/${encodeURIComponent(database)}/${encodeURIComponent(document._id)}`,
    { method: "PUT", auth, headers: { "Content-Type": "application/json" }, body: document },
  );
  assert.equal(result.response.status, 201, `could not seed ${document._id}`);
  return result.json;
};

const readRevisionLeaves = async (base, database, documentId, auth) => {
  const result = await couchRequest(
    base,
    `/${encodeURIComponent(database)}/${encodeURIComponent(documentId)}?open_revs=all&revs=true&attachments=true`,
    { auth, headers: { Accept: "application/json" } },
  );
  assert.equal(result.response.status, 200, `could not inspect revision leaves for ${documentId}`);
  assert.ok(Array.isArray(result.json), `CouchDB did not return a revision array for ${documentId}`);
  assert.ok(result.json.every((entry) => entry?.ok), `CouchDB did not return every revision leaf for ${documentId}`);
  return result.json.map((entry) => entry.ok);
};

const writeRevisionLeaves = async (base, database, documents, auth) => {
  const result = await couchRequest(base, `/${encodeURIComponent(database)}/_bulk_docs`, {
    method: "POST",
    auth,
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: { docs: documents, new_edits: false },
  });
  assert.equal(result.response.status, 201, `could not write revision leaves to ${database}`);
  return result.json;
};

export const runCouchDbTenantIntegration = async ({
  couchDbUrl,
  adminUser,
  adminPassword,
  privateKey,
  kid,
  issuer,
  audience,
  localDbDirectory,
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
  const boardDb = "worship-sync-boards";
  const boardDbA = toWorshipSyncBoardsDbName(churchAKey);
  const boardDbB = toWorshipSyncBoardsDbName(churchBKey);
  const bibleDbUrl = `${couchDbUrl}/${encodeURIComponent(BIBLE_DATABASE_NAME)}`;
  if (typeof localDbDirectory !== "string" || !path.isAbsolute(localDbDirectory)) {
    throw new Error("CouchDB integration requires an absolute temporary directory for local PouchDB data.");
  }
  await mkdir(localDbDirectory, { recursive: true });
  const localNames = [
    `scoped-integration-pull-${suffix}`,
    `scoped-integration-reader-${suffix}`,
    `scoped-integration-music-${suffix}`,
    `scoped-integration-renewal-${suffix}`,
    `scoped-integration-foreign-${suffix}`,
    `scoped-integration-reader-push-${suffix}`,
    `scoped-integration-pull-b-${suffix}`,
    `scoped-integration-music-denied-${suffix}`,
    `scoped-integration-bible-a-${suffix}`,
    `scoped-integration-bible-b-${suffix}`,
    `scoped-integration-bible-denied-${suffix}`,
    `scoped-integration-bible-network-${suffix}`,
    `scoped-integration-bible-renewal-${suffix}`,
    `scoped-integration-bible-switch-${suffix}`,
    `scoped-integration-board-a-${suffix}`,
    `scoped-integration-board-b-${suffix}`,
    `scoped-integration-board-network-${suffix}`,
    `scoped-integration-board-renewal-${suffix}`,
    `scoped-integration-board-push-denied-${suffix}`,
    `scoped-integration-music-sync-denied-${suffix}`,
  ].map((name) => path.join(localDbDirectory, name));
  const localDbs = [];
  let integrationFailure;
  let remoteA;
  let remoteB;
  let remoteBibleA;
  let remoteBibleB;
  let remoteBoardA;
  let remoteBoardB;
  let localBoardA;
  let localBoardB;
  let bibleLocal;
  let bibleLocalB;
  let readerDb;
  let musicDb;
  let fullRetryDb;
  let lostAcknowledgementDb;
  let tenantAOnB;
  let renewalRemote;
  let renewalBibleRemote;
  let liveSync;
  let bibleLiveSync;
  let boardLiveSync;
  let boardRenewalRemote;
  let boardRenewalLiveSync;
  let localBoardRetirementChanges;

  const getCredential = (churchId, database, userId, access, sessionKind = "human", role = "member", includeBoardDatabase = false) =>
    issueCouchDbJwt({
      bootstrap: makeBootstrap({ churchId, database, userId, access, sessionKind, role }),
      privateKey,
      keyId: kid,
      issuer,
      audience,
      lifetimeSeconds: 300,
      includeBoardDatabase,
    });

  const credentialsA = getCredential(`church-${suffix}-a`, churchAKey, `user-a-${suffix}`, "full");
  const credentialsB = getCredential(`church-${suffix}-b`, churchBKey, `user-b-${suffix}`, "full");
  const boardCredentialsA = getCredential(`church-${suffix}-a`, churchAKey, `board-user-a-${suffix}`, "full", "human", "member", true);
  const boardCredentialsB = getCredential(`church-${suffix}-b`, churchBKey, `board-user-b-${suffix}`, "full", "human", "member", true);
  const dbUrlA = `${couchDbUrl}/${encodeURIComponent(dbA)}`;
  const dbUrlB = `${couchDbUrl}/${encodeURIComponent(dbB)}`;
  const boardDbUrlA = `${couchDbUrl}/${encodeURIComponent(boardDbA)}`;
  const boardDbUrlB = `${couchDbUrl}/${encodeURIComponent(boardDbB)}`;
  const traceA = [];
  const tokenA = {
    scope: { churchId: `church-${suffix}-a`, accountId: `user-a-${suffix}`, databaseKey: churchAKey },
    current: async () => credentialsA,
  };
  const tokenB = {
    scope: { churchId: `church-${suffix}-b`, accountId: `user-b-${suffix}`, databaseKey: churchBKey },
    current: async () => credentialsB,
  };
  const boardTokenA = {
    scope: { churchId: `church-${suffix}-a`, accountId: `board-user-a-${suffix}`, databaseKey: churchAKey },
    current: async () => boardCredentialsA,
  };
  const boardTokenB = {
    scope: { churchId: `church-${suffix}-b`, accountId: `board-user-b-${suffix}`, databaseKey: churchBKey },
    current: async () => boardCredentialsB,
  };

  try {
    // CouchDB 3.3.3 single_node=true creates _users and _replicator at startup.
    // _global_changes is optional and is explicitly ensured for the harness.
    for (const systemDb of ["_users", "_replicator", "_global_changes"]) {
      const systemDbCreate = await couchRequest(couchDbUrl, `/${systemDb}`, {
        method: "PUT",
        auth: adminAuth,
        body: {},
      });
      assert.ok([201, 202, 412].includes(systemDbCreate.response.status), `required system DB ${systemDb} should be initialized`);
      const systemDbInfo = await couchRequest(couchDbUrl, `/${systemDb}`, { auth: adminAuth });
      assert.equal(systemDbInfo.response.status, 200, `required system DB ${systemDb} should be readable after initialization`);
    }

    const ensuredA = await ensureNewWorshipSyncContentDatabaseSecure(churchAKey, provisioner);
    const ensuredB = await ensureNewWorshipSyncContentDatabaseSecure(churchBKey, provisioner);
    assert.equal(ensuredA.created, true);
    assert.equal(ensuredB.created, true);
    assert.equal((await ensureNewWorshipSyncContentDatabaseSecure(churchAKey, provisioner)).created, false);
    const bibleCreate = await couchRequest(couchDbUrl, `/${BIBLE_DATABASE_NAME}`, {
      method: "PUT",
      body: {},
      auth: adminAuth,
      headers: { "Content-Type": "application/json" },
    });
    assert.ok([201, 202, 412].includes(bibleCreate.response.status), "shared Bible database should exist under its production name");
    const bibleSecurity = await applyWorshipSyncBibleDatabaseSecurity(provisioner);
    assert.equal(bibleSecurity.memberRole, BIBLE_READER_ROLE);
    assert.equal(bibleSecurity.changed, true);
    assert.equal((await applyWorshipSyncBibleDatabaseSecurity(provisioner)).changed, false, "Bible security provisioning should be idempotent");
    assert.equal((await inspectWorshipSyncBibleDatabaseSecurity(provisioner)).secured, true);
    const boardCreate = await couchRequest(couchDbUrl, `/${boardDb}`, {
      method: "PUT",
      body: {},
      auth: adminAuth,
      headers: { "Content-Type": "application/json" },
    });
    assert.ok([201, 202, 412].includes(boardCreate.response.status), "shared boards test DB should exist");
    const securedBoardA = await ensureNewWorshipSyncBoardDatabaseSecure(churchAKey, provisioner);
    const securedBoardB = await ensureNewWorshipSyncBoardDatabaseSecure(churchBKey, provisioner);
    assert.equal(securedBoardA.dbName, boardDbA);
    assert.equal(securedBoardB.dbName, boardDbB);
    assert.equal(securedBoardA.created, true);
    assert.equal(securedBoardB.created, true);
    assert.equal((await ensureNewWorshipSyncBoardDatabaseSecure(churchAKey, provisioner)).created, false);
    assert.equal((await inspectWorshipSyncBoardDatabaseSecurity(churchAKey, provisioner)).secured, true);

    // Seed representative legacy shapes, including archived history, moderation,
    // attachments, a conflicted post, a tombstone and an unknown document.
    const aliasAId = `integration-a-${suffix}`;
    const boardAHistory = createBoardDoc({ aliasId: aliasAId, database: churchAKey, timestamp: 1000 });
    const boardACurrent = createBoardDoc({ aliasId: aliasAId, database: churchAKey, timestamp: 2000 });
    const aliasA = rotateAliasDoc({
      aliasDoc: createAliasDoc({ aliasId: aliasAId, title: "Integration Church A", database: churchAKey, boardId: boardAHistory.id, timestamp: 1000 }),
      nextBoardId: boardACurrent.id,
      timestamp: 2000,
    });
    await seedCouchDocument(couchDbUrl, boardDb, archiveBoardDoc(boardAHistory, 2000), adminAuth);
    await seedCouchDocument(couchDbUrl, boardDb, boardACurrent, adminAuth);
    await seedCouchDocument(couchDbUrl, boardDb, aliasA, adminAuth);
    const postA = {
      ...createBoardPostDoc({ aliasId: aliasAId, boardId: boardACurrent.id, database: churchAKey, author: "A attendee", authorId: `attendee-a-${suffix}`, text: "Synthetic hidden post with an attachment", postId: "current-post-a", timestamp: 3000 }),
      hidden: true,
      _attachments: { image: { content_type: "text/plain", data: Buffer.from("synthetic board attachment").toString("base64") } },
    };
    const postASeed = await seedCouchDocument(couchDbUrl, boardDb, postA, adminAuth);
    const [, previousHash] = postASeed.rev.split("-");
    const hiddenBranchHash = randomBytes(16).toString("hex");
    const highlightedBranchHash = randomBytes(16).toString("hex");
    const conflictLeaves = [
      {
        ...postA,
        hidden: true,
        highlighted: false,
        _rev: `2-${hiddenBranchHash}`,
        _revisions: { start: 2, ids: [hiddenBranchHash, previousHash] },
      },
      {
        ...postA,
        text: "Synthetic highlighted conflict branch with an attachment",
        hidden: false,
        highlighted: true,
        _rev: `2-${highlightedBranchHash}`,
        _revisions: { start: 2, ids: [highlightedBranchHash, previousHash] },
      },
    ];
    const conflictSeed = await couchRequest(couchDbUrl, `/${boardDb}/_bulk_docs`, {
      method: "POST",
      auth: adminAuth,
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: { docs: conflictLeaves, new_edits: false },
    });
    assert.equal(conflictSeed.response.status, 201);
    const conflictSeedRows = Array.isArray(conflictSeed.json)
      ? conflictSeed.json
      : conflictSeed.json && typeof conflictSeed.json === "object" ? [conflictSeed.json] : [];
    const conflictSeedErrors = conflictSeedRows
      .filter((row) => row?.error)
      .map(({ id, error, reason }) => ({ id, error, reason }));
    assert.deepEqual(conflictSeedErrors, [], "legacy board revision insertion should not report individual errors");
    const conflictResponseShape = Array.isArray(conflictSeed.json)
      ? `JSON array (${conflictSeed.json.length} rows)`
      : conflictSeed.json && typeof conflictSeed.json === "object"
        ? `JSON object (${Object.keys(conflictSeed.json).join(",") || "no fields"})`
        : `no parsed JSON (${conflictSeed.response.headers.get("content-type") || "no content type"})`;
    console.log(
      `Observed new_edits=false _bulk_docs response: HTTP ${conflictSeed.response.status}, ` +
      `${conflictResponseShape}; ${conflictSeedErrors.length} individual errors; ` +
      `${conflictLeaves.length} expected revisions read back from CouchDB.`,
    );
    const seededConflictLeaves = await readRevisionLeaves(couchDbUrl, boardDb, postA._id, adminAuth);
    assert.deepEqual(
      seededConflictLeaves.map((doc) => doc._rev).sort(),
      conflictLeaves.map((doc) => doc._rev).sort(),
      "both competing live board-post leaves should be readable after the HTTP 201 response",
    );
    const seededConflictByRev = new Map(seededConflictLeaves.map((doc) => [doc._rev, doc]));
    assert.equal(seededConflictByRev.get(conflictLeaves[0]._rev)?.hidden, true);
    assert.equal(seededConflictByRev.get(conflictLeaves[1]._rev)?.highlighted, true);
    assert.ok(seededConflictLeaves.every((doc) => doc._revisions?.ids?.[1] === previousHash), "both competing leaves should share the same generation-1 ancestor");
    assert.ok(seededConflictLeaves.every((doc) => doc._attachments?.image?.digest), "both conflict branches should preserve representative attachment metadata");
    const conflictHead = await couchRequest(couchDbUrl, `/${boardDb}/${encodeURIComponent(postA._id)}?conflicts=true`, { auth: adminAuth });
    assert.equal(conflictHead.response.status, 200);
    assert.equal(conflictHead.json._conflicts?.length, 1, "CouchDB should report a genuine two-leaf conflict");
    const deletedPost = createBoardPostDoc({ aliasId: aliasAId, boardId: boardAHistory.id, database: churchAKey, author: "A attendee", authorId: `attendee-a-${suffix}`, text: "Deleted historical post", postId: "deleted-post-a", timestamp: 1500 });
    const deletedPostSeed = await seedCouchDocument(couchDbUrl, boardDb, deletedPost, adminAuth);
    const deletedPostResult = await couchRequest(couchDbUrl, `/${boardDb}/${encodeURIComponent(deletedPost._id)}?rev=${encodeURIComponent(deletedPostSeed.rev)}`, {
      method: "DELETE",
      auth: adminAuth,
    });
    assert.equal(deletedPostResult.response.status, 200, "historical post tombstone should seed");
    const aliasBId = `integration-b-${suffix}`;
    const boardBCurrent = createBoardDoc({ aliasId: aliasBId, database: churchBKey, timestamp: 4000 });
    const aliasB = createAliasDoc({ aliasId: aliasBId, title: "Integration Church B", database: churchBKey, boardId: boardBCurrent.id, timestamp: 4000 });
    await seedCouchDocument(couchDbUrl, boardDb, boardBCurrent, adminAuth);
    await seedCouchDocument(couchDbUrl, boardDb, aliasB, adminAuth);
    await seedCouchDocument(couchDbUrl, boardDb, createBoardPostDoc({ aliasId: aliasBId, boardId: boardBCurrent.id, database: churchBKey, author: "B attendee", authorId: `attendee-b-${suffix}`, text: "Synthetic church B post", postId: "current-post-b", timestamp: 5000 }), adminAuth);
    await seedCouchDocument(couchDbUrl, boardDb, { _id: `future-board-doc:${suffix}`, docType: "future-board-document", database: churchAKey, payload: "not classified as a board owner" }, adminAuth);

    const legacyRows = await couchRequest(couchDbUrl, `/${boardDb}/_all_docs?include_docs=true&conflicts=true`, { auth: adminAuth });
    assert.equal(legacyRows.response.status, 200);
    const legacyDocs = legacyRows.json.rows.flatMap((row) => row.doc ? [row.doc] : []);
    const legacyChanges = await couchRequest(couchDbUrl, `/${boardDb}/_changes?style=all_docs&include_docs=true`, { auth: adminAuth });
    assert.equal(legacyChanges.response.status, 200);
    const legacyTombstones = legacyChanges.json.results.filter((row) => row.deleted || row.doc?._deleted).map((row) => ({ id: row.id }));
    const conflictDocsById = new Map();
    for (const doc of legacyDocs.filter((item) => item._conflicts?.length)) {
      conflictDocsById.set(doc._id, await readRevisionLeaves(couchDbUrl, boardDb, doc._id, adminAuth));
    }
    const migrationInventory = classifyBoardMigrationInventory({
      documents: legacyDocs,
      tombstones: legacyTombstones,
      conflictDocsById,
    });
    assert.deepEqual(migrationInventory.report.churches, [churchAKey, churchBKey].sort());
    assert.ok(migrationInventory.report.unknownDocuments.some((item) => item.id.startsWith("future-board-doc:")));
    assert.ok(migrationInventory.report.ambiguousDocuments.some((item) => item.id === deletedPost._id) === false, "tombstones with a board relationship have safe ownership");
    assert.ok(migrationInventory.groups.get(churchAKey).includes(deletedPost._id), "historical tombstones should follow their board owner");
    assert.equal(migrationInventory.groups.get(churchAKey).includes(`future-board-doc:${suffix}`), false, "unknown documents must not be guessed into a tenant database");

    for (const [databaseKey, documentIds] of migrationInventory.groups) {
      const destination = toWorshipSyncBoardsDbName(databaseKey);
      let requestCount = 0;
      const migrationOptions = {
        targetDatabase: destination,
        documentIds,
        readSourceLeaves: (id) => readRevisionLeaves(couchDbUrl, boardDb, id, adminAuth),
        readTargetLeaves: (id) => readRevisionLeaves(couchDbUrl, destination, id, adminAuth),
        writeTargetLeaves: (documents) => writeRevisionLeaves(couchDbUrl, destination, documents, adminAuth),
      };
      if (databaseKey === churchAKey) {
        await assert.rejects(() => replicateBoardDocumentIds({
          ...migrationOptions,
          batchSize: 1,
          writeTargetLeaves: async (documents) => {
            requestCount += 1;
            if (requestCount === 2) throw new Error("synthetic interruption after first batch");
            return writeRevisionLeaves(couchDbUrl, destination, documents, adminAuth);
          },
        }), /synthetic interruption/);
      }
      await replicateBoardDocumentIds({
        ...migrationOptions,
        batchSize: 2,
      });
      const verification = await verifyBoardDocumentIdentities({
        documentIds,
        fetchSourceLeaves: (id) => readRevisionLeaves(couchDbUrl, boardDb, id, adminAuth),
        fetchTargetLeaves: (id) => readRevisionLeaves(couchDbUrl, destination, id, adminAuth),
      });
      assert.equal(verification.filter((item) => !item.matches).length, 0, `all board revisions and attachment digests should migrate to ${destination}`);
      if (databaseKey === churchAKey) {
        const copiedConflictLeaves = await readRevisionLeaves(couchDbUrl, destination, postA._id, adminAuth);
        const copiedConflictByRev = new Map(copiedConflictLeaves.map((doc) => [doc._rev, doc]));
        assert.deepEqual(
          copiedConflictLeaves.map((doc) => doc._rev).sort(),
          seededConflictLeaves.map((doc) => doc._rev).sort(),
          "both live conflict leaves should remain after migration",
        );
        for (const sourceLeaf of seededConflictLeaves) {
          const copiedLeaf = copiedConflictByRev.get(sourceLeaf._rev);
          assert.ok(copiedLeaf, `conflict leaf ${sourceLeaf._rev} should be present in the tenant database`);
          assert.deepEqual(copiedLeaf._revisions, sourceLeaf._revisions, "conflict revision ancestry should be preserved");
          assert.deepEqual(
            copiedLeaf._attachments?.image?.digest,
            sourceLeaf._attachments?.image?.digest,
            "attachment digests should be preserved on both conflict branches",
          );
          assert.equal(Boolean(copiedLeaf._deleted), Boolean(sourceLeaf._deleted), "leaf deletion state should be preserved");
        }
        const copiedConflictHead = await couchRequest(couchDbUrl, `/${destination}/${encodeURIComponent(postA._id)}?conflicts=true`, { auth: adminAuth });
        assert.equal(copiedConflictHead.response.status, 200);
        assert.equal(copiedConflictHead.json._conflicts?.length, 1, "CouchDB should still report the migrated live conflict");
      }
      if (databaseKey === churchAKey) {
        const sourceDeletedLeaves = await readRevisionLeaves(couchDbUrl, boardDb, deletedPost._id, adminAuth);
        const targetDeletedLeaves = await readRevisionLeaves(couchDbUrl, destination, deletedPost._id, adminAuth);
        assert.ok(sourceDeletedLeaves.some((doc) => doc._deleted), "the source should expose the post tombstone leaf");
        assert.ok(targetDeletedLeaves.some((doc) => doc._deleted), "the tenant database should preserve the post tombstone leaf");
      }
      const destinationRows = await couchRequest(couchDbUrl, `/${destination}/_all_docs?include_docs=true`, { auth: adminAuth });
      assert.equal(destinationRows.response.status, 200);
      const destinationDocs = destinationRows.json.rows.flatMap((row) => row.doc ? [row.doc] : []).filter((doc) => !doc._id.startsWith("_design/"));
      const liveDocumentIds = documentIds.filter((id) => legacyDocs.some((doc) => doc._id === id));
      assert.deepEqual(destinationDocs.map((doc) => doc._id).sort(), liveDocumentIds.sort(), "tenant destinations must contain only their classified live source IDs");
      assert.ok(destinationDocs.every((doc) => doc.database === databaseKey), "board ownership fields must remain unchanged through migration");
    }

    const deltaPostA = createBoardPostDoc({ aliasId: aliasAId, boardId: boardACurrent.id, database: churchAKey, author: "A attendee", authorId: `attendee-a-${suffix}`, text: "Final delta post", postId: "delta-post-a", timestamp: 6000 });
    await seedCouchDocument(couchDbUrl, boardDb, deltaPostA, adminAuth);
    await replicateBoardDocumentIds({
      targetDatabase: boardDbA,
      documentIds: [deltaPostA._id],
      readSourceLeaves: (id) => readRevisionLeaves(couchDbUrl, boardDb, id, adminAuth),
      readTargetLeaves: (id) => readRevisionLeaves(couchDbUrl, boardDbA, id, adminAuth),
      writeTargetLeaves: (documents) => writeRevisionLeaves(couchDbUrl, boardDbA, documents, adminAuth),
    });
    const deltaVerification = await verifyBoardDocumentIdentities({
      documentIds: [deltaPostA._id],
      fetchSourceLeaves: (id) => readRevisionLeaves(couchDbUrl, boardDb, id, adminAuth),
      fetchTargetLeaves: (id) => readRevisionLeaves(couchDbUrl, boardDbA, id, adminAuth),
    });
    assert.equal(deltaVerification[0].matches, true, "final delta replication should reconcile new legacy posts");

    remoteA = new PouchDB(dbUrlA, { fetch: createPouchFetch(new URL(dbUrlA).origin, tokenA, traceA) });
    remoteB = new PouchDB(dbUrlB, { fetch: createPouchFetch(new URL(dbUrlB).origin, tokenB) });
    const boardTraceA = [];
    remoteBoardA = new PouchDB(boardDbUrlA, { fetch: createPouchFetch(new URL(boardDbUrlA).origin, boardTokenA, boardTraceA) });
    remoteBoardB = new PouchDB(boardDbUrlB, { fetch: createPouchFetch(new URL(boardDbUrlB).origin, boardTokenB) });
    const bibleTrace = [];
    remoteBibleA = new PouchDB(bibleDbUrl, { fetch: createPouchFetch(new URL(bibleDbUrl).origin, tokenA, bibleTrace) });
    remoteBibleB = new PouchDB(bibleDbUrl, { fetch: createPouchFetch(new URL(bibleDbUrl).origin, tokenB) });
    console.log("PouchDB integration: scoped CouchDB clients created.");

    const tokenAResponse = await couchRequest(couchDbUrl, "/_session", { auth: authenticate(credentialsA.token) });
    const tokenBResponse = await couchRequest(couchDbUrl, "/_session", { auth: authenticate(credentialsB.token) });
    assert.equal(tokenAResponse.response.status, 200);
    assert.equal(tokenAResponse.json?.userCtx?.name, `user-a-${suffix}`);
    assert.ok(tokenAResponse.json?.userCtx?.roles?.includes(ensuredA.expectedMemberRole));
    assert.ok(tokenAResponse.json?.userCtx?.roles?.includes(BIBLE_READER_ROLE));
    assert.ok(boardCredentialsA.authorizedDatabases.includes(boardDbA));
    assert.ok(boardCredentialsB.authorizedDatabases.includes(boardDbB));
    assert.ok(boardCredentialsA.authorizedDatabases.includes(dbA));
    assert.equal(boardCredentialsA.authorizedDatabases.includes(boardDbB), false);
    const boardTokenSession = await couchRequest(couchDbUrl, "/_session", { auth: authenticate(boardCredentialsA.token) });
    assert.ok(boardTokenSession.json?.userCtx?.roles?.includes(getCouchDbBoardRole(churchAKey).reader));
    assert.equal(boardTokenSession.json?.userCtx?.roles?.includes(getCouchDbBoardRole(churchBKey).reader), false);
    assert.equal(tokenBResponse.response.status, 200);
    assert.equal(tokenBResponse.json?.userCtx?.name, `user-b-${suffix}`);
    const workstationCredential = getCredential(`church-${suffix}-a`, churchAKey, `device-${suffix}`, "music", "workstation");
    const workstationSession = await couchRequest(couchDbUrl, "/_session", { auth: authenticate(workstationCredential.token) });
    assert.equal(workstationSession.json?.userCtx?.name, `workstation:device-${suffix}`);
    assert.ok(workstationSession.json?.userCtx?.roles?.includes(BIBLE_READER_ROLE));

    await expectDenied(couchDbUrl, `/${dbA}/_all_docs?limit=0`, undefined, "anonymous church A");
    await expectDenied(couchDbUrl, `/${dbB}/_all_docs?limit=0`, undefined, "anonymous church B");
    await expectDenied(couchDbUrl, `/${BIBLE_DATABASE_NAME}/_all_docs?limit=0`, undefined, "anonymous shared Bible");
    const allowedA = await couchRequest(couchDbUrl, `/${dbA}/_all_docs?limit=0`, { auth: authenticate(credentialsA.token) });
    const allowedB = await couchRequest(couchDbUrl, `/${dbB}/_all_docs?limit=0`, { auth: authenticate(credentialsB.token) });
    assert.equal(allowedA.response.status, 200);
    assert.equal(allowedB.response.status, 200);
    await expectDenied(couchDbUrl, `/${dbB}/_all_docs?limit=0`, authenticate(credentialsA.token), "A to B");
    await expectDenied(couchDbUrl, `/${dbA}/_all_docs?limit=0`, authenticate(credentialsB.token), "B to A");
    await expectDenied(couchDbUrl, `/${boardDb}/_all_docs?limit=0`, authenticate(credentialsA.token), "tenant JWT to shared boards");
    await expectDenied(couchDbUrl, `/${boardDb}/_all_docs?limit=0`, authenticate(boardCredentialsA.token), "tenant board JWT to legacy shared boards");
    await expectDenied(couchDbUrl, `/${boardDb}/_all_docs?limit=0`, authenticate(credentialsB.token), "Church B JWT to shared boards");
    await expectDenied(couchDbUrl, `/${boardDbA}/_all_docs?limit=0`, undefined, "anonymous tenant A boards");
    await expectDenied(couchDbUrl, `/${boardDbB}/_all_docs?limit=0`, undefined, "anonymous tenant B boards");
    await expectDenied(couchDbUrl, `/${boardDbA}/_all_docs?limit=0`, authenticate(credentialsA.token), "Bible/content credential without board role");
    await expectDenied(couchDbUrl, `/${boardDbA}/_all_docs?limit=0`, authenticate(boardCredentialsB.token), "Church B to Church A boards");
    await expectDenied(couchDbUrl, `/${boardDbB}/_all_docs?limit=0`, authenticate(boardCredentialsA.token), "Church A to Church B boards");
    await expectDenied(couchDbUrl, `/${dbB}/_all_docs?limit=0`, authenticate(boardCredentialsA.token), "Church A board credential to Church B content");
    const boardReadA = await couchRequest(couchDbUrl, `/${boardDbA}/_all_docs?include_docs=true`, { auth: authenticate(boardCredentialsA.token) });
    const boardReadB = await couchRequest(couchDbUrl, `/${boardDbB}/_all_docs?include_docs=true`, { auth: authenticate(boardCredentialsB.token) });
    assert.equal(boardReadA.response.status, 200, "Church A's scoped board role can read only Church A's board DB");
    assert.equal(boardReadB.response.status, 200, "Church B's scoped board role can read only Church B's board DB");
    const bibleReadByA = await couchRequest(couchDbUrl, `/${BIBLE_DATABASE_NAME}/_all_docs?limit=0`, { auth: authenticate(credentialsA.token) });
    const bibleReadByB = await couchRequest(couchDbUrl, `/${BIBLE_DATABASE_NAME}/_all_docs?limit=0`, { auth: authenticate(credentialsB.token) });
    const bibleReadByWorkstation = await couchRequest(couchDbUrl, `/${BIBLE_DATABASE_NAME}/_all_docs?limit=0`, { auth: authenticate(workstationCredential.token) });
    assert.equal(bibleReadByA.response.status, 200, "authorized Church A can read the shared Bible database");
    assert.equal(bibleReadByB.response.status, 200, "authorized Church B can read the same shared Bible database");
    assert.equal(bibleReadByWorkstation.response.status, 200, "eligible workstation can read the shared Bible database");
    await expectDenied(couchDbUrl, `/${boardDb}/_all_docs?limit=0`, undefined, "anonymous shared boards");
    await expectDenied(couchDbUrl, "/_all_dbs", authenticate(credentialsA.token), "tenant JWT _all_dbs");
    await expectDenied(couchDbUrl, `/worship-sync-unauthorized-${suffix}`, authenticate(credentialsA.token), "tenant database creation", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: {},
    });
    assert.throws(
      () => getCredential(`church-${suffix}-a`, churchAKey, `unauthorized-${suffix}`, "none"),
      { statusCode: 403 },
      "an authenticated session without content/Bible entitlements cannot acquire Bible access",
    );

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

    const bibleSeed = await couchRequest(couchDbUrl, `/${BIBLE_DATABASE_NAME}/_bulk_docs`, {
      method: "POST",
      auth: adminAuth,
      headers: { "Content-Type": "application/json" },
      body: {
        docs: [
          {
            _id: "asv-Genesis-1",
            version: "asv",
            book: "Genesis",
            chapter: "1",
            verses: [
              { index: 0, name: "1", text: "Synthetic beginning." },
              { index: 1, name: "2", text: "Synthetic second verse." },
            ],
            isFromBibleGateway: true,
            lastUpdated: new Date().toISOString(),
          },
          {
            _id: "asv-Genesis-2",
            version: "asv",
            book: "Genesis",
            chapter: "2",
            verses: [{ index: 0, name: "1", text: "Synthetic second chapter." }],
            isFromBibleGateway: true,
            lastUpdated: new Date().toISOString(),
          },
          {
            _id: "asv-John-1",
            version: "asv",
            book: "John",
            chapter: "1",
            verses: [{ index: 0, name: "1", text: "Synthetic Word." }],
            isFromBibleGateway: true,
            lastUpdated: new Date().toISOString(),
          },
        ],
      },
    });
    assertBulkDocsAccepted(bibleSeed, 3, "Bible maintenance seed");

    const authorizedBibleDoc = await couchRequest(couchDbUrl, `/${BIBLE_DATABASE_NAME}/asv-Genesis-1`, {
      auth: authenticate(credentialsA.token),
    });
    assert.equal(authorizedBibleDoc.response.status, 200);
    assert.equal(authorizedBibleDoc.json.book, "Genesis");
    assert.equal(authorizedBibleDoc.json.verses[0].text, "Synthetic beginning.");

    const clientCreate = await couchRequest(couchDbUrl, `/${BIBLE_DATABASE_NAME}/client-create`, {
      method: "PUT",
      auth: authenticate(credentialsA.token),
      headers: { "Content-Type": "application/json" },
      body: { _id: "client-create", book: "Genesis", chapter: "3", verses: [] },
    });
    assert.ok(deniedStatus.has(clientCreate.response.status), "Bible reader cannot create scripture documents");
    const clientUpdate = await couchRequest(couchDbUrl, `/${BIBLE_DATABASE_NAME}/asv-Genesis-1`, {
      method: "PUT",
      auth: authenticate(credentialsA.token),
      headers: { "Content-Type": "application/json" },
      body: { ...authorizedBibleDoc.json, verses: [{ index: 0, name: "1", text: "Unauthorized edit." }] },
    });
    assert.ok(deniedStatus.has(clientUpdate.response.status), "Bible reader cannot update scripture documents");
    const clientDelete = await couchRequest(
      couchDbUrl,
      `/${BIBLE_DATABASE_NAME}/asv-John-1?rev=${encodeURIComponent((await couchRequest(couchDbUrl, `/${BIBLE_DATABASE_NAME}/asv-John-1`, { auth: adminAuth })).json._rev)}`,
      { method: "DELETE", auth: authenticate(credentialsA.token) },
    );
    assert.ok(deniedStatus.has(clientDelete.response.status), "Bible reader cannot delete scripture documents");

    const fullBibleCredential = credentialsA;
    const churchAdminBibleCredential = getCredential(
      `church-${suffix}-a`,
      churchAKey,
      `church-admin-${suffix}`,
      "none",
      "human",
      "admin",
    );
    for (const [label, credential] of [
      ["Full-access church user", fullBibleCredential],
      ["church administrator", churchAdminBibleCredential],
    ]) {
      const write = await couchRequest(couchDbUrl, `/${BIBLE_DATABASE_NAME}/${encodeURIComponent(`client-${label.replaceAll(" ", "-")}`)}`, {
        method: "PUT",
        auth: authenticate(credential.token),
        headers: { "Content-Type": "application/json" },
        body: { _id: `client-${label.replaceAll(" ", "-")}`, book: "Genesis", chapter: "4", verses: [] },
      });
      assert.ok(deniedStatus.has(write.response.status), `${label} cannot write remote Bible documents`);
    }
    const readerBulk = await couchRequest(couchDbUrl, `/${BIBLE_DATABASE_NAME}/_bulk_docs`, {
      method: "POST",
      auth: authenticate(credentialsB.token),
      headers: { "Content-Type": "application/json" },
      body: {
        docs: [
          { _id: "bulk-reader-create", book: "John", chapter: "2", verses: [] },
          { _id: "bulk-reader-create-2", book: "John", chapter: "3", verses: [] },
        ],
      },
    });
    assertBulkDocsDenied(readerBulk, 2, "Bible reader bulk create");

    const bibleHistory = await couchRequest(couchDbUrl, `/${BIBLE_DATABASE_NAME}/asv-Genesis-2?revs=true`, {
      auth: authenticate(credentialsA.token),
    });
    assert.equal(bibleHistory.response.status, 200);
    const bibleDeleteHistory = await couchRequest(couchDbUrl, `/${BIBLE_DATABASE_NAME}/asv-Genesis-1?revs=true`, {
      auth: authenticate(credentialsA.token),
    });
    assert.equal(bibleDeleteHistory.response.status, 200);
    const bibleRevisionHash = randomBytes(16).toString("hex");
    const replicatedBibleUpdate = {
      ...bibleHistory.json,
      verses: [{ index: 0, name: "1", text: "Unauthorized replicated revision." }],
      _rev: `${bibleHistory.json._revisions.start + 1}-${bibleRevisionHash}`,
      _revisions: {
        start: bibleHistory.json._revisions.start + 1,
        ids: [bibleRevisionHash, ...bibleHistory.json._revisions.ids],
      },
    };
    const bibleTombstoneHash = randomBytes(16).toString("hex");
    const bibleDeleteRevisions = bibleDeleteHistory.json._revisions;
    const replicatedBibleDelete = {
      _id: "asv-Genesis-1",
      _deleted: true,
      _rev: `${bibleDeleteRevisions.start + 1}-${bibleTombstoneHash}`,
      _revisions: {
        start: bibleDeleteRevisions.start + 1,
        ids: [bibleTombstoneHash, ...bibleDeleteRevisions.ids],
      },
    };
    const bibleCreateHash = randomBytes(16).toString("hex");
    const replicatedBibleBulk = await couchRequest(couchDbUrl, `/${BIBLE_DATABASE_NAME}/_bulk_docs`, {
      method: "POST",
      auth: authenticate(credentialsA.token),
      headers: { "Content-Type": "application/json" },
      body: {
        docs: [
          {
            _id: `asv-Unauthorized-${suffix}`,
            _rev: `1-${bibleCreateHash}`,
            _revisions: { start: 1, ids: [bibleCreateHash] },
            book: "Genesis",
            chapter: "99",
            verses: [],
          },
          replicatedBibleUpdate,
          replicatedBibleDelete,
        ],
        new_edits: false,
      },
    });
    assertBulkDocsDenied(replicatedBibleBulk, 3, "Bible reader replicated bulk update/create/delete");

    await expectDenied(couchDbUrl, `/${BIBLE_DATABASE_NAME}`, authenticate(credentialsA.token), "client Bible database delete", { method: "DELETE" });
    await expectSecurityWriteDenied(couchDbUrl, BIBLE_DATABASE_NAME, authenticate(credentialsA.token), adminAuth, "Bible reader _security write");
    const bibleValidator = await couchRequest(couchDbUrl, `/${BIBLE_DATABASE_NAME}/_design/worshipsync_bible_security`, { auth: adminAuth });
    assert.equal(bibleValidator.response.status, 200);
    const bibleValidatorAttack = await couchRequest(couchDbUrl, `/${BIBLE_DATABASE_NAME}/_design/worshipsync_bible_security`, {
      method: "PUT",
      auth: authenticate(credentialsA.token),
      headers: { "Content-Type": "application/json" },
      body: { ...bibleValidator.json, validate_doc_update: "function(){return;}" },
    });
    assert.ok(deniedStatus.has(bibleValidatorAttack.response.status), "Bible reader cannot modify the validator design document");
    const localPull = new PouchDB(localNames[0]);
    localDbs.push(localPull);
    bibleLocal = new PouchDB(localNames[8]);
    localDbs.push(bibleLocal);
    localBoardA = new PouchDB(localNames[14]);
    localDbs.push(localBoardA);
    const [initialPull, initialBiblePull, initialBoardPull] = await Promise.all([
      remoteA.replicate.to(localPull, { retry: false }),
      remoteBibleA.replicate.to(bibleLocal, { retry: false }),
      remoteBoardA.replicate.to(localBoardA, { retry: false, selector: { database: churchAKey } }),
    ]);
    console.log("PouchDB integration: initial scoped pulls completed.");
    assert.equal((await localPull.get("legacy-song")).name, "Synthetic hymn");
    assert.ok(traceA.some((entry) => entry.includes("/_local/")), "replication should create CouchDB checkpoints");
    assert.ok(traceA.some((entry) => entry.includes("/_changes")), "PouchDB should use CouchDB changes feed");
    assert.equal(initialBiblePull.ok, true);
    assert.equal((await bibleLocal.get("asv-Genesis-1")).verses[0].text, "Synthetic beginning.");
    assert.equal((await bibleLocal.get("asv-John-1")).book, "John");
    assert.ok(bibleTrace.some((entry) => entry.includes("/_local/")), "Bible replication should create CouchDB checkpoints");
    assert.ok(bibleTrace.some((entry) => entry.includes("/_changes")), "Bible PouchDB should use CouchDB changes feed");
    assert.equal(initialBoardPull.ok, true, "scoped board replication should pull successfully");
    assert.equal((await localBoardA.get(aliasA._id)).title, "Integration Church A", "board pull should preserve the public alias document");
    assert.equal((await localBoardA.get(boardAHistory._id)).archived, true, "board pull should preserve historical board records");
    const localConflictLeaves = await localBoardA.get(postA._id, { open_revs: "all" });
    const localConflictDocs = localConflictLeaves.flatMap((entry) => entry.ok ? [entry.ok] : []);
    assert.equal(localConflictDocs.length, 2, "board pull should preserve both conflicting post leaves");
    assert.ok(localConflictDocs.some((doc) => doc.hidden === true), "board pull should preserve the hidden moderation branch");
    assert.ok(localConflictDocs.some((doc) => doc.highlighted === true), "board pull should preserve the highlighted moderation branch");
    assert.equal((await localBoardA.get(deltaPostA._id)).text, "Final delta post", "board pull should include the final delta batch");
    const boardAttachment = await localBoardA.getAttachment(postA._id, "image");
    const boardAttachmentText = Buffer.isBuffer(boardAttachment) ? boardAttachment.toString("utf8") : await boardAttachment.text();
    assert.equal(boardAttachmentText, "synthetic board attachment", "board pull should preserve attachment bytes");
    assert.ok(boardTraceA.some((entry) => entry.includes("/_local/")), "board replication should create CouchDB checkpoints");
    assert.ok(boardTraceA.some((entry) => entry.includes("/_changes")), "board PouchDB should use the scoped changes feed");

    const bibleMaintenanceDoc = await couchRequest(
      couchDbUrl,
      `/${BIBLE_DATABASE_NAME}/asv-Genesis-1`,
      { auth: adminAuth },
    );
    assert.equal(bibleMaintenanceDoc.response.status, 200);
    const bibleMaintenanceUpdate = await couchRequest(
      couchDbUrl,
      `/${BIBLE_DATABASE_NAME}/asv-Genesis-1`,
      {
        method: "PUT",
        auth: adminAuth,
        headers: { "Content-Type": "application/json" },
        body: {
          ...bibleMaintenanceDoc.json,
          verses: [{ index: 0, name: "1", text: "Updated by authorized server maintenance." }],
          lastUpdated: new Date().toISOString(),
        },
      },
    );
    assert.equal(bibleMaintenanceUpdate.response.status, 201, "authorized server maintenance can update Bible documents");
    const incrementalBiblePull = await remoteBibleA.replicate.to(bibleLocal, { retry: false });
    assert.equal(incrementalBiblePull.ok, true);
    assert.equal((await bibleLocal.get("asv-Genesis-1")).verses[0].text, "Updated by authorized server maintenance.");
    const checkpointBibleReplay = await remoteBibleA.replicate.to(bibleLocal, { retry: false });
    assert.equal(checkpointBibleReplay.docs_read, 0, "the Bible checkpoint avoids another full pull when there are no changes");
    assert.ok(bibleTrace.some((entry) => entry.includes("/_local/")), "Bible checkpoints should be reused across pulls");

    const replayTraceStart = traceA.length;
    await remoteA.replicate.to(localPull, { retry: false });
    const replayTrace = traceA.slice(replayTraceStart);
    assert.ok(replayTrace.some((entry) => entry.includes("/_local/")), "checkpoint should be reused on subsequent pull");
    assert.equal(initialPull.ok, true);
    const localPullB = new PouchDB(localNames[6]);
    localDbs.push(localPullB);
    bibleLocalB = new PouchDB(localNames[9]);
    localDbs.push(bibleLocalB);
    localBoardB = new PouchDB(localNames[15]);
    localDbs.push(localBoardB);
    const [initialPullB, initialBiblePullB, initialBoardPullB] = await Promise.all([
      remoteB.replicate.to(localPullB, { retry: false }),
      remoteBibleB.replicate.to(bibleLocalB, { retry: false }),
      remoteBoardB.replicate.to(localBoardB, { retry: false, selector: { database: churchBKey } }),
    ]);
    assert.equal(initialPullB.ok, true);
    assert.equal((await localPullB.get("church-b-seed")).text, "Synthetic church B");
    assert.equal(initialBiblePullB.ok, true);
    assert.equal((await bibleLocalB.get("asv-Genesis-1")).book, "Genesis");
    assert.equal(initialBoardPullB.ok, true, "Church B PouchDB should pull Church B boards");
    assert.equal((await localBoardB.get(aliasB._id)).title, "Integration Church B");
    assert.equal((await localBoardB.get(boardBCurrent._id)).database, churchBKey);

    const deltaCurrent = await couchRequest(couchDbUrl, `/${boardDbA}/${encodeURIComponent(deltaPostA._id)}`, { auth: adminAuth });
    const deltaUpdate = await couchRequest(couchDbUrl, `/${boardDbA}/${encodeURIComponent(deltaPostA._id)}`, {
      method: "PUT",
      auth: adminAuth,
      headers: { "Content-Type": "application/json" },
      body: { ...deltaCurrent.json, text: "Incremental board update" },
    });
    assert.equal(deltaUpdate.response.status, 201);
    const incrementalBoardPull = await remoteBoardA.replicate.to(localBoardA, { retry: false, selector: { database: churchAKey } });
    assert.equal(incrementalBoardPull.ok, true);
    assert.equal((await localBoardA.get(deltaPostA._id)).text, "Incremental board update", "board checkpoint should pull incremental updates");

    boardLiveSync = remoteBoardA.replicate.to(localBoardA, {
      live: true,
      retry: true,
      selector: { database: churchAKey },
    });
    // An idle live changes feed can remain paused without an `active` event;
    // prove it is running by observing a new remote write arrive locally and
    // then waiting for PouchDB to finish its checkpoint request before canceling.
    const livePost = createBoardPostDoc({ aliasId: aliasAId, boardId: boardACurrent.id, database: churchAKey, author: "A attendee", authorId: `attendee-a-${suffix}`, text: "Live board update", postId: "live-post-a", timestamp: 7000 });
    await Promise.all([
      waitForDocumentCheckpoint(boardLiveSync, livePost._id),
      seedCouchDocument(couchDbUrl, boardDbA, livePost, adminAuth),
      waitForDocumentValue(localBoardA, livePost._id, (document) => document.text, "Live board update"),
    ]);
    await cancelReplication(boardLiveSync, "Board live replication");

    const directBoardWrite = await remoteBoardA.put({
      _id: `post:${boardACurrent.id}:client-put-${suffix}`,
      docType: "board-post",
      type: "post",
      database: churchAKey,
    }).catch((error) => error);
    assert.ok(deniedStatus.has(directBoardWrite.status), "tenant board readers cannot directly create posts");
    const deniedBoardPushLocal = new PouchDB(localNames[18]);
    localDbs.push(deniedBoardPushLocal);
    const clientBoardDocId = `post:${boardACurrent.id}:client-push-${suffix}`;
    await deniedBoardPushLocal.put({ _id: clientBoardDocId, docType: "board-post", type: "post", database: churchAKey });
    const deniedBoardPush = deniedBoardPushLocal.replicate.to(remoteBoardA, { retry: false });
    const deniedBoardEvents = [];
    deniedBoardPush.on("denied", (error) => deniedBoardEvents.push(error));
    const deniedBoardOutcome = await deniedBoardPush.then((result) => ({ result }), (error) => ({ error }));
    assert.ok(
      deniedBoardEvents.length > 0 || deniedBoardOutcome.error || deniedBoardOutcome.result?.docs_written < 1,
      "PouchDB replicated bulk writes must be rejected per document for board readers",
    );
    assert.equal(await remoteBoardA.get(clientBoardDocId).then(() => true, () => false), false);
    await expectDenied(couchDbUrl, `/${boardDbA}`, authenticate(boardCredentialsA.token), "tenant board database delete", { method: "DELETE" });
    await expectSecurityWriteDenied(couchDbUrl, boardDbA, authenticate(boardCredentialsA.token), adminAuth, "tenant board _security write");
    const boardValidator = await couchRequest(couchDbUrl, `/${boardDbA}/_design/worshipsync_board_security`, { auth: adminAuth });
    assert.equal(boardValidator.response.status, 200);
    const boardValidatorAttack = await couchRequest(couchDbUrl, `/${boardDbA}/_design/worshipsync_board_security`, {
      method: "PUT",
      auth: authenticate(boardCredentialsA.token),
      headers: { "Content-Type": "application/json" },
      body: { ...boardValidator.json, validate_doc_update: "function(){return;}" },
    });
    assert.ok(deniedStatus.has(boardValidatorAttack.response.status), "board readers cannot modify the server-owned validator");

    const deniedBibleLocal = new PouchDB(localNames[10]);
    localDbs.push(deniedBibleLocal);
    await deniedBibleLocal.put({
      _id: `asv-local-only-${suffix}`,
      version: "asv",
      book: "Genesis",
      chapter: "99",
      verses: [{ index: 0, name: "1", text: "Must remain local." }],
    });
    const deniedBibleEvents = [];
    const deniedBiblePush = deniedBibleLocal.replicate.to(remoteBibleA, { retry: false });
    deniedBiblePush.on("denied", (error) => deniedBibleEvents.push(error));
    const deniedBibleOutcome = await deniedBiblePush.then(
      (result) => ({ result }),
      (error) => ({ error }),
    );
    assert.ok(
      deniedBibleEvents.length > 0 || deniedBibleOutcome.error || deniedBibleOutcome.result?.docs_written === 0,
      "ordinary PouchDB replicated bulk writes must be rejected by the Bible validator",
    );
    assert.equal((await deniedBibleLocal.get(`asv-local-only-${suffix}`)).verses[0].text, "Must remain local.");
    assert.equal(await remoteBibleA.get(`asv-local-only-${suffix}`).then(() => true, () => false), false);
    assert.ok(bibleTrace.some((entry) => entry.includes("/_local/")), "Bible push denial must not break checkpoint handling");

    const noBibleRoleToken = makeRawJwt({
      privateKey,
      kid,
      payload: {
        sub: `content-only-${suffix}`,
        iss: issuer,
        aud: audience,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 300,
        jti: randomUUID(),
        "_couchdb.roles": [ensuredA.expectedMemberRole],
      },
    });
    await expectDenied(
      couchDbUrl,
      `/${BIBLE_DATABASE_NAME}/_all_docs?limit=0`,
      authenticate(noBibleRoleToken),
      "content-only credential without Bible reader role",
    );
    assert.equal(
      (await bibleLocal.get("asv-Genesis-1")).verses[0].text,
      "Updated by authorized server maintenance.",
      "Bible cache remains readable after remote authentication failure",
    );

    let networkFailures = 0;
    const networkTrace = [];
    const networkTransport = createPouchTransport(
      new URL(bibleDbUrl).origin,
      tokenA,
      networkTrace,
      async (request) => {
        if (new URL(request.url).pathname.endsWith("/_changes") && networkFailures === 0) {
          networkFailures += 1;
          throw new TypeError("synthetic temporary network failure");
        }
        return fetch(request);
      },
    );
    const networkRemote = new PouchDB(bibleDbUrl, {
      fetch: networkTransport.createFetch(tokenA.scope, new URL(bibleDbUrl).origin),
    });
    const networkLocal = new PouchDB(localNames[11]);
    localDbs.push(networkLocal);
    const networkPull = networkRemote.replicate.to(networkLocal, { retry: true });
    const networkPullResult = await withTimeout(
      networkPull,
      25_000,
      "Bible replication did not recover from a temporary network failure.",
    );
    assert.ok(networkFailures > 0, "the first Bible pull must encounter the injected network failure");
    assert.equal(networkPullResult.ok, true);
    assert.equal((await networkLocal.get("asv-Genesis-1")).book, "Genesis");
    await networkRemote.close();
    networkTransport.clearScope();

    let boardNetworkFailures = 0;
    const boardNetworkTransport = createPouchTransport(
      new URL(boardDbUrlA).origin,
      boardTokenA,
      [],
      async (request) => {
        if (new URL(request.url).pathname.endsWith("/_changes") && boardNetworkFailures === 0) {
          boardNetworkFailures += 1;
          throw new TypeError("synthetic temporary board network failure");
        }
        return fetch(request);
      },
    );
    const boardNetworkRemote = new PouchDB(boardDbUrlA, {
      fetch: boardNetworkTransport.createFetch(boardTokenA.scope, new URL(boardDbUrlA).origin),
    });
    const boardNetworkLocal = new PouchDB(localNames[16]);
    localDbs.push(boardNetworkLocal);
    const boardNetworkPull = boardNetworkRemote.replicate.to(boardNetworkLocal, { retry: true });
    const boardNetworkResult = await withTimeout(
      boardNetworkPull,
      25_000,
      "Tenant board replication did not recover from a temporary network failure.",
    );
    assert.ok(boardNetworkFailures > 0, "the first board pull must encounter the injected network failure");
    assert.equal(boardNetworkResult.ok, true);
    assert.equal((await boardNetworkLocal.get(aliasA._id)).title, "Integration Church A");
    await boardNetworkRemote.close();
    boardNetworkTransport.clearScope();

    const switchTrace = [];
    const switchTransport = createPouchTransport(new URL(bibleDbUrl).origin, tokenA, switchTrace);
    const switchRemote = new PouchDB(bibleDbUrl, {
      fetch: switchTransport.createFetch(tokenA.scope, new URL(bibleDbUrl).origin),
    });
    const switchLocal = bibleLocal;
    const switchPull = switchRemote.replicate.to(switchLocal, { live: true, retry: true });
    await withTimeout(
      (async () => {
        while (!switchTrace.some((entry) => entry.includes("/_changes"))) await delay(10);
      })(),
      10000,
      "Bible live pull did not issue its changes request before the session switch.",
    );
    await cancelReplication(switchPull, "Bible pull on session switch", () => {
      switchTransport.setScope(tokenB.scope);
    });
    assert.equal((await switchLocal.get("asv-Genesis-1")).book, "Genesis", "session switching preserves the local Bible cache");
    assert.ok(switchTrace.some((entry) => entry.includes("/_changes")), "the cancelled switch pull should have used the real changes feed");
    await switchRemote.close();
    switchTransport.clearScope();

    const boardSwitchTrace = [];
    const boardSwitchTransport = createPouchTransport(new URL(boardDbUrlA).origin, boardTokenA, boardSwitchTrace);
    const boardSwitchRemote = new PouchDB(boardDbUrlA, {
      fetch: boardSwitchTransport.createFetch(boardTokenA.scope, new URL(boardDbUrlA).origin),
    });
    const boardSwitchPull = boardSwitchRemote.replicate.to(localBoardA, { live: true, retry: true });
    await withTimeout(
      (async () => {
        while (!boardSwitchTrace.some((entry) => entry.includes("/_changes"))) await delay(10);
      })(),
      10_000,
      "Tenant board live pull did not issue its changes request before session switching.",
    );
    await cancelReplication(boardSwitchPull, "Board pull on session switch", () => {
      boardSwitchTransport.setScope(boardTokenB.scope);
    });
    assert.equal((await localBoardA.get(aliasA._id)).title, "Integration Church A", "session switching must preserve the local board cache");
    assert.ok(boardSwitchTrace.some((entry) => entry.includes("/_changes")));
    await boardSwitchRemote.close();
    boardSwitchTransport.clearScope();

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
    readerDb = new PouchDB(dbUrlA, {
      fetch: createPouchFetch(new URL(dbUrlA).origin, readerCredentialProvider),
    });
    const readerPut = await readerDb.put({ _id: "reader-write", type: "free", docType: "item" }).catch((error) => error);
    assert.ok(deniedStatus.has(readerPut.status), "reader direct PUT should be rejected");
    await expectSecurityWriteDenied(couchDbUrl, dbA, authenticate(readerCredential.token), adminAuth, "reader _security write");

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
    await expectSecurityWriteDenied(couchDbUrl, dbA, authenticate(credentialsA.token), adminAuth, "full tenant _security write");

    const musicCredential = getCredential(`church-${suffix}-a`, churchAKey, `music-${suffix}`, "music");
    const musicCredentialProvider = {
      scope: { churchId: `church-${suffix}-a`, accountId: `music-${suffix}`, databaseKey: churchAKey },
      current: async () => musicCredential,
    };
    const musicTrace = [];
    musicDb = new PouchDB(dbUrlA, {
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

    const validatorBeforeAttack = await couchRequest(couchDbUrl, `/${dbA}/_design/worshipsync_security`, { auth: adminAuth });
    assert.equal(validatorBeforeAttack.response.status, 200, "administrator should be able to read the installed validator");
    const validatorReplacement = await couchRequest(couchDbUrl, `/${dbA}/_design/worshipsync_security`, {
      method: "PUT",
      auth: authenticate(musicCredential.token),
      headers: { "Content-Type": "application/json" },
      body: {
        ...validatorBeforeAttack.json,
        validate_doc_update: "function(){return;}",
      },
    });
    assert.ok(
      deniedStatus.has(validatorReplacement.response.status),
      `Music validator replacement should be denied, received ${validatorReplacement.response.status}`,
    );
    const validatorAfterAttack = await couchRequest(couchDbUrl, `/${dbA}/_design/worshipsync_security`, { auth: adminAuth });
    assert.equal(validatorAfterAttack.response.status, 200, "administrator should still be able to read the validator after the attack");
    assert.deepEqual(validatorAfterAttack.json, validatorBeforeAttack.json, "denied Music request must not replace the content validator");
    await expectSecurityWriteDenied(couchDbUrl, dbA, authenticate(musicCredential.token), adminAuth, "Music security write");

    const deniedMusicLocal = new PouchDB(localNames[7]);
    localDbs.push(deniedMusicLocal);
    const deniedMusicWrite = await deniedMusicLocal.put({
      _id: "music-replication-denied-retry",
      type: "free",
      docType: "item",
      text: "pending until authorized",
    });
    const deniedMusicWriteB = await deniedMusicLocal.put({
      _id: "music-replication-denied-retry-b",
      type: "free",
      docType: "item",
      text: "another pending change",
    });
    await deniedMusicLocal.put({
      _id: "music-replication-partial-success",
      type: "song",
      docType: "item",
      name: "Authorized song in a partially denied batch",
      lyrics: "This song should sync while the other changes are denied.",
    });
    console.log("PouchDB integration: testing denied Music writes and recovery.");
    const deniedBatchTraceStart = musicTrace.length;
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
    const deniedIds = ["music-replication-denied-retry", "music-replication-denied-retry-b"];
    const deniedRevisions = new Map([
      [deniedIds[0], deniedMusicWrite.rev],
      [deniedIds[1], deniedMusicWriteB.rev],
    ]);
    for (const id of deniedIds) {
      const event = musicDeniedEvents.find((candidate) => candidate?.id === id);
      assert.ok(event, `PouchDB must identify rejected document ${id}`);
      assert.ok(
        ["forbidden", "unauthorized"].includes(String(event.name || event.error || "").toLowerCase()),
        `${id}: PouchDB preserves the CouchDB denial name`,
      );
      // CouchDB 3.3 can include status: 500 on the individual error row even
      // though the enclosing _bulk_docs request succeeded with HTTP 201.
      assert.ok(
        event.status === undefined || [401, 403, 500].includes(event.status),
        `${id}: unexpected per-document denial status ${event.status}`,
      );
      assert.equal(
        event.rev ?? event._rev,
        deniedRevisions.get(id),
        `${id}: PouchDB preserves the exact denied revision identity`,
      );
    }
    assert.equal(await deniedMusicLocal.get("music-replication-denied-retry").then(() => true, () => false), true);
    assert.equal(await musicDb.get("music-replication-denied-retry").then(() => true, () => false), false);
    assert.equal(await musicDb.get("music-replication-denied-retry-b").then(() => true, () => false), false);
    assert.equal(await musicDb.get("music-replication-partial-success").then(() => true, () => false), true);
    assert.equal(deniedMusicOutcome.error, undefined, "per-document validation denials do not fail the replication task");
    assert.equal(deniedMusicOutcome.result?.doc_write_failures, 2, "the result counts both denied documents");
    assert.deepEqual(
      deniedMusicOutcome.result.errors.map((error) => error.id).sort(),
      deniedIds,
      "the completed replication result retains every rejected document ID",
    );
    const deniedBatchTrace = musicTrace.slice(deniedBatchTraceStart);
    const bulkDocsIndex = deniedBatchTrace.findIndex((entry) => entry.includes("/_bulk_docs"));
    const checkpointIndex = deniedBatchTrace.findIndex((entry) =>
      /^(PUT|POST) /.test(entry) && entry.includes("/_local/"));
    assert.ok(bulkDocsIndex >= 0 && checkpointIndex > bulkDocsIndex, "PouchDB writes its checkpoint after the denied bulk response");
    const deniedRevisionState = await musicDb.revsDiff({
      "music-replication-denied-retry": [deniedMusicWrite.rev],
    });
    assert.deepEqual(
      deniedRevisionState["music-replication-denied-retry"]?.missing,
      [deniedMusicWrite.rev],
      "revsDiff positively identifies the exact denied revision as still missing",
    );
    const deniedRevisionStateB = await musicDb.revsDiff({
      "music-replication-denied-retry-b": [deniedMusicWriteB.rev],
    });
    assert.deepEqual(
      deniedRevisionStateB["music-replication-denied-retry-b"]?.missing,
      [deniedMusicWriteB.rev],
      "revsDiff positively identifies every denied revision as still missing",
    );
    assert.ok(musicTrace.some((entry) => entry.includes("/_local/")), "denied replication must still record its PouchDB checkpoint");

    const syncDeniedLocal = new PouchDB(localNames[19]);
    localDbs.push(syncDeniedLocal);
    const syncDeniedId = "music-sync-wrapper-denied";
    const syncDeniedWrite = await syncDeniedLocal.put({
      _id: syncDeniedId,
      type: "free",
      docType: "item",
      text: "sync wrapper denial",
    });
    const syncDeniedEvents = [];
    const deniedSync = syncDeniedLocal.sync(musicDb, {
      retry: false,
      selector: { _id: { $eq: syncDeniedId } },
    });
    deniedSync.on("denied", (event) => syncDeniedEvents.push(event));
    const deniedSyncResult = await withTimeout(deniedSync, 15000, "PouchDB sync with a denied outgoing change");
    const deniedSyncEvent = syncDeniedEvents.find((event) => event?.direction === "push");
    assert.ok(
      deniedSyncEvent?.doc?.id === syncDeniedId &&
      ["forbidden", "unauthorized"].includes(String(deniedSyncEvent?.doc?.name || deniedSyncEvent?.doc?.error || "").toLowerCase()),
      "sync wraps the denied push with direction and its nested CouchDB denial name",
    );
    assert.ok(
      deniedSyncEvent?.doc?.status === undefined || [401, 403, 500].includes(deniedSyncEvent.doc.status),
      "sync preserves the CouchDB per-document denial status without using the outer HTTP 201 status",
    );
    assert.equal(
      deniedSyncEvent?.doc?.rev ?? deniedSyncEvent?.doc?._rev,
      syncDeniedWrite.rev,
      "sync preserves the exact denied revision identity in the nested event",
    );
    assert.equal(deniedSyncResult.push?.doc_write_failures, 1, "sync completion reports the rejected write in its push result");

    const fullRetryCredential = getCredential(`church-${suffix}-a`, churchAKey, `full-retry-${suffix}`, "full");
    const fullRetryProvider = {
      scope: { churchId: `church-${suffix}-a`, accountId: `full-retry-${suffix}`, databaseKey: churchAKey },
      current: async () => fullRetryCredential,
    };
    fullRetryDb = new PouchDB(dbUrlA, {
      fetch: createPouchFetch(new URL(dbUrlA).origin, fullRetryProvider),
    });
    const sameCheckpointRetry = await deniedMusicLocal.replicate.to(fullRetryDb, { retry: false });
    assert.equal(sameCheckpointRetry.docs_written, 0, "the normal checkpoint skips a denied document after permissions change");
    assert.equal(await fullRetryDb.get("music-replication-denied-retry").then(() => true, () => false), false);
    const deniedTargetedRetry = await deniedMusicLocal.replicate.to(musicDb, {
      retry: false,
      doc_ids: deniedIds,
    });
    assert.equal(deniedTargetedRetry.doc_write_failures, 2, "a targeted recovery retry reports both denied changes");
    const repeatedTargetedCheckpoint = await deniedMusicLocal.replicate.to(fullRetryDb, {
      retry: false,
      doc_ids: deniedIds,
    });
    assert.equal(repeatedTargetedCheckpoint.docs_written, 0, "the advanced targeted checkpoint reproduces the skipped retry");
    const checkpointIndependentDenial = await deniedMusicLocal.replicate.to(musicDb, {
      retry: false,
      doc_ids: deniedIds,
      checkpoint: false,
    });
    assert.equal(checkpointIndependentDenial.doc_write_failures, 2, "checkpoint:false retries the same missing revisions while access is still denied");
    const targetedRetry = await deniedMusicLocal.replicate.to(fullRetryDb, {
      retry: false,
      doc_ids: deniedIds,
      checkpoint: false,
    });
    assert.equal(targetedRetry.docs_written, 2, "checkpoint:false resends both revisions after access is restored without a local edit");
    assert.equal((await fullRetryDb.get("music-replication-denied-retry")).text, "pending until authorized");
    assert.equal((await fullRetryDb.get("music-replication-denied-retry-b")).text, "another pending change");
    const recoveredRevisionState = await fullRetryDb.revsDiff({
      "music-replication-denied-retry": [deniedMusicWrite.rev],
      "music-replication-denied-retry-b": [deniedMusicWriteB.rev],
    });
    assert.equal(
      recoveredRevisionState["music-replication-denied-retry"],
      undefined,
      "exact-revision presence is confirmed before the recovery queue may clear",
    );
    assert.equal(
      recoveredRevisionState["music-replication-denied-retry-b"],
      undefined,
      "the second exact revision is confirmed after permission restoration",
    );

    const descendantId = "music-replication-descendant-resolves-denied-ancestor";
    const deniedAncestor = await deniedMusicLocal.put({
      _id: descendantId,
      type: "free",
      docType: "item",
      text: "denied ancestor before the document became a song",
    });
    const deniedAncestorRetry = await deniedMusicLocal.replicate.to(musicDb, {
      retry: false,
      doc_ids: [descendantId],
    });
    assert.equal(deniedAncestorRetry.doc_write_failures, 1, "the ancestor should remain denied before its permitted edit");
    const permittedDescendant = await deniedMusicLocal.put({
      _id: descendantId,
      _rev: deniedAncestor.rev,
      type: "song",
      docType: "item",
      name: "Permitted descendant",
      lyrics: "This descendant carries the earlier local revision in its history.",
    });
    const descendantRetry = await deniedMusicLocal.replicate.to(musicDb, {
      retry: false,
      doc_ids: [descendantId],
    });
    assert.equal(descendantRetry.docs_written, 1, "the permitted descendant should sync");
    const descendantAncestorState = await musicDb.revsDiff({
      [descendantId]: [deniedAncestor.rev],
    });
    assert.equal(
      descendantAncestorState[descendantId],
      undefined,
      "CouchDB confirms a denied ancestor by recognizing it in the successfully stored descendant revision tree",
    );
    assert.equal((await musicDb.get(descendantId))._rev, permittedDescendant.rev);

    const lostAcknowledgementId = "music-replication-lost-acknowledgement";
    const lostAcknowledgementWrite = await deniedMusicLocal.put({
      _id: lostAcknowledgementId,
      type: "song",
      docType: "item",
      name: "Song persisted before its acknowledgement was lost",
      lyrics: "The exact revision should still be verifiable.",
    });
    let acknowledgementLost = false;
    const loseCommittedBulkDocsAcknowledgement = async (request) => {
      const response = await fetch(request);
      if (!acknowledgementLost && new URL(request.url).pathname.endsWith("/_bulk_docs")) {
        acknowledgementLost = true;
        await response.arrayBuffer();
        throw new TypeError("simulated connection loss after CouchDB accepted the write");
      }
      return response;
    };
    lostAcknowledgementDb = new PouchDB(dbUrlA, {
      fetch: createPouchFetch(
        new URL(dbUrlA).origin,
        fullRetryProvider,
        [],
        loseCommittedBulkDocsAcknowledgement,
      ),
    });
    const lostAcknowledgementOutcome = await deniedMusicLocal.replicate.to(lostAcknowledgementDb, {
      retry: false,
      doc_ids: [lostAcknowledgementId],
    }).then(
      (result) => ({ result }),
      (error) => ({ error }),
    );
    assert(acknowledgementLost, "the lost-acknowledgement fixture did not intercept a committed bulk write");
    assert(lostAcknowledgementOutcome.error, "replication unexpectedly treated the lost acknowledgement as complete");
    const lostAcknowledgementRevisionState = await lostAcknowledgementDb.revsDiff({
      [lostAcknowledgementId]: [lostAcknowledgementWrite.rev],
    });
    assert.equal(
      lostAcknowledgementRevisionState[lostAcknowledgementId],
      undefined,
      "remote revision verification resolves a lost acknowledgement after CouchDB committed the write",
    );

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
    tenantAOnB = new PouchDB(dbUrlB, {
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

    const deleteDoc = await localPull.get("full-write");
    await localPull.remove(deleteDoc);
    await localPull.replicate.to(remoteA, { retry: false });
    assert.equal(await remoteA.get("full-write").then(() => true, () => false), false, "deletion tombstones should replicate");

    const legacyUser = `legacy_shared_${suffix}`;
    const legacyPassword = randomBytes(24).toString("base64url");
    const legacyUserDocId = `_users/org.couchdb.user:${legacyUser}`;
    const legacyCreate = await couchRequest(couchDbUrl, `/${legacyUserDocId}`, {
      method: "PUT",
      auth: adminAuth,
      headers: { "Content-Type": "application/json" },
      body: { name: legacyUser, password: legacyPassword, roles: [ensuredA.expectedMemberRole], type: "user" },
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
    const oldCookieOptions = { headers: { Cookie: `AuthSession=${oldAuthSession}` } };
    const legacyReadBeforeRevoke = await couchRequest(couchDbUrl, `/${dbA}/_all_docs?limit=0`, {
      auth: basic(legacyUser, legacyPassword),
    });
    assert.equal(legacyReadBeforeRevoke.response.status, 200, "synthetic legacy member should be authorized before revocation");
    await expectDenied(couchDbUrl, `/${dbA}/_all_docs?limit=0`, undefined, "legacy cookie while cookie auth is disabled", oldCookieOptions);

    const legacyUserRead = await couchRequest(couchDbUrl, `/${legacyUserDocId}`, { auth: adminAuth });
    assert.equal(legacyUserRead.response.status, 200);
    const legacyRevoke = await couchRequest(couchDbUrl, `/${legacyUserDocId}?rev=${encodeURIComponent(legacyUserRead.json._rev)}`, {
      method: "DELETE",
      auth: adminAuth,
    });
    assert.equal(legacyRevoke.response.status, 200);
    const revokedLegacyUser = await couchRequest(couchDbUrl, `/${legacyUserDocId}`, { auth: adminAuth });
    assert.equal(revokedLegacyUser.response.status, 404, "revoked legacy user must be absent from _users before testing a new login");
    const legacyRevocationStartedAt = Date.now();
    let firstRevokedLegacyBasicStatus;
    let revokedLegacyBasic;
    do {
      revokedLegacyBasic = await couchRequest(couchDbUrl, `/${dbA}/_all_docs?limit=0`, {
        auth: basic(legacyUser, legacyPassword),
      });
      firstRevokedLegacyBasicStatus ??= revokedLegacyBasic.response.status;
      if (deniedStatus.has(revokedLegacyBasic.response.status)) break;
      assert.equal(revokedLegacyBasic.response.status, 200, "unexpected status while waiting for legacy-user revocation");
      if (Date.now() - legacyRevocationStartedAt >= 1000) {
        assert.fail("revoked legacy Basic credentials remained authorized for more than 1000ms after the _users document disappeared");
      }
      await delay(10);
    } while (true);
    const legacyRevocationLatencyMs = Date.now() - legacyRevocationStartedAt;
    if (firstRevokedLegacyBasicStatus === 200) {
      console.warn(`OBSERVED revoked legacy Basic credentials remained authorized for ${legacyRevocationLatencyMs}ms after CouchDB returned 404 for the _users document.`);
    }
    const revokedLegacySession = await couchRequest(couchDbUrl, "/_session", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `name=${encodeURIComponent(legacyUser)}&password=${encodeURIComponent(legacyPassword)}`,
    });
    assert.ok(
      deniedStatus.has(revokedLegacySession.response.status) || revokedLegacySession.response.status === 200,
      `unexpected legacy session status after revocation: ${revokedLegacySession.response.status}`,
    );
    if (revokedLegacySession.response.status === 200) {
      assert.equal(revokedLegacySession.json?.name, legacyUser, "3.3.3 cached session response should identify only the synthetic user");
      const newAuthSession = revokedLegacySession.response.headers.get("set-cookie")?.match(/AuthSession=([^;]+)/)?.[1];
      assert.ok(newAuthSession, "a successful cached session response should have an AuthSession cookie");
      await expectDenied(couchDbUrl, `/${dbA}/_all_docs?limit=0`, undefined, "cached legacy session cookie after user revocation", {
        headers: { Cookie: `AuthSession=${newAuthSession}` },
      });
      console.warn("OBSERVED CouchDB returned a cached _session context after deleting its synthetic user; the resulting AuthSession cookie could not access the tenant database.");
    }
    await expectDenied(couchDbUrl, `/${dbA}/_all_docs?limit=0`, undefined, "legacy cookie after user revocation", oldCookieOptions);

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
    for (const missingClaim of ["exp", "iat", "iss"]) {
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
      assert.equal(missingClaimsResult.response.status, 400, `missing required JWT claim ${missingClaim} should return HTTP 400 on CouchDB 3.3.3`);
      assert.equal(missingClaimsResult.json?.reason, `Missing ${missingClaim} claim`, `CouchDB 3.3.3 should identify the missing ${missingClaim} claim`);
    }
    const mismatchedIssuerToken = makeRawJwt({
      privateKey,
      kid,
      payload: {
        sub: `mismatched-iss-${suffix}`,
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        iss: "unexpected-issuer",
        aud: audience,
        jti: randomUUID(),
        "_couchdb.roles": [ensuredA.expectedMemberRole],
      },
    });
    const mismatchedIssuerResult = await couchRequest(couchDbUrl, `/${dbA}/_all_docs?limit=0`, {
      auth: authenticate(mismatchedIssuerToken),
    });
    assert.ok(mismatchedIssuerResult.response.status >= 400, "CouchDB 3.3.3 must reject a JWT with an unexpected issuer value");

    // CouchDB 3.3.3 does not recognize `aud` in required_claims or validate
    // its value. The trusted RS256 key remains the issuer boundary; these
    // assertions record 3.3.3's actual audience semantics.
    const differentAudienceToken = makeRawJwt({
      privateKey,
      kid,
      payload: {
        sub: `different-audience-${suffix}`,
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        iss: issuer,
        aud: "another-audience",
        jti: randomUUID(),
        "_couchdb.roles": [ensuredA.expectedMemberRole],
      },
    });
    const differentAudienceResult = await couchRequest(couchDbUrl, `/${dbA}/_all_docs?limit=0`, {
      auth: authenticate(differentAudienceToken),
    });
    assert.equal(differentAudienceResult.response.status, 200, "CouchDB 3.3.3 does not validate the audience value");
    const noAudienceToken = makeRawJwt({
      privateKey,
      kid,
      payload: {
        sub: `no-audience-${suffix}`,
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        iss: issuer,
        jti: randomUUID(),
        "_couchdb.roles": [ensuredA.expectedMemberRole],
      },
    });
    const noAudienceResult = await couchRequest(couchDbUrl, `/${dbA}/_all_docs?limit=0`, {
      auth: authenticate(noAudienceToken),
    });
    assert.equal(noAudienceResult.response.status, 200, "CouchDB 3.3.3 does not validate the audience claim or require it by default");
    const validTokenParts = credentialsA.token.split(".");
    const signature = validTokenParts[2];
    const changedSignature = `${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;
    await expectJwtRejected(
      couchDbUrl,
      `${validTokenParts[0]}.${validTokenParts[1]}.${changedSignature}`,
      ["Bad signature", "Bad signature in authentication token"],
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
    await expectJwtRejected(couchDbUrl, untrustedToken, "Unknown kid", "untrusted signing key");

    let renewalCount = 0;
    const renewedCredential = () => getCredential(`church-${suffix}-a`, churchAKey, `renewal-${suffix}`, "full");
    const renewalState = {
      scope: { churchId: `church-${suffix}-a`, accountId: `renewal-${suffix}`, databaseKey: churchAKey },
      current: async () => {
        renewalCount += 1;
        return renewalCount === 1 ? {
          database: dbA,
          authorizedDatabases: [dbA, BIBLE_DATABASE_NAME],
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
        BIBLE_READER_ROLE,
        `ws:content:${(await import("../../server/couchDbJwt.js")).getCouchDbTenantRoles(dbA).tenantId}:full`,
      ],
    };
    renewalState.token = makeRawJwt({ privateKey, kid, payload: shortPayload });
    renewalRemote = new PouchDB(dbUrlA, {
      fetch: createPouchFetch(new URL(dbUrlA).origin, renewalState),
    });
    const renewalLocal = new PouchDB(localNames[3]);
    localDbs.push(renewalLocal);
    liveSync = renewalLocal.sync(renewalRemote, { live: true, retry: true, batch_size: 5 });
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Live PouchDB replication did not become active.")), 10000);
      liveSync.once("active", () => { clearTimeout(timeout); resolve(); });
      liveSync.once("error", (error) => { clearTimeout(timeout); reject(error); });
    });

    let bibleRenewalCount = 0;
    const renewedBibleCredential = () => getCredential(`church-${suffix}-a`, churchAKey, `bible-renewal-${suffix}`, "full");
    const bibleRenewalState = {
      scope: { churchId: `church-${suffix}-a`, accountId: `bible-renewal-${suffix}`, databaseKey: churchAKey },
      current: async () => {
        bibleRenewalCount += 1;
        return bibleRenewalCount === 1 ? {
          database: dbA,
          authorizedDatabases: [dbA, BIBLE_DATABASE_NAME],
          token: bibleRenewalState.token,
          expiresAt: new Date(Date.now() + 4 * 60_000).toISOString(),
        } : renewedBibleCredential();
      },
      token: "",
    };
    const bibleShortPayload = {
      sub: `bible-renewal-${suffix}`,
      iss: issuer,
      aud: audience,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 2,
      jti: randomUUID(),
      "_couchdb.roles": [
        ensuredA.expectedMemberRole,
        BIBLE_READER_ROLE,
        `ws:content:${(await import("../../server/couchDbJwt.js")).getCouchDbTenantRoles(dbA).tenantId}:full`,
      ],
    };
    bibleRenewalState.token = makeRawJwt({ privateKey, kid, payload: bibleShortPayload });
    renewalBibleRemote = new PouchDB(bibleDbUrl, {
      fetch: createPouchFetch(new URL(bibleDbUrl).origin, bibleRenewalState),
    });
    const bibleRenewalLocal = new PouchDB(localNames[12]);
    localDbs.push(bibleRenewalLocal);
    bibleLiveSync = renewalBibleRemote.replicate.to(bibleRenewalLocal, {
      live: true,
      retry: true,
      batch_size: 1000,
      batches_limit: 25,
    });
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Bible live replication did not become active.")), 10000);
      bibleLiveSync.once("active", () => { clearTimeout(timeout); resolve(); });
      bibleLiveSync.once("error", (error) => { clearTimeout(timeout); reject(error); });
    });
    await delay(2500);
    await renewalLocal.put({ _id: "renewal-offline-edit", type: "free", docType: "item", text: "survived credential expiry" });
    const renewalSynced = await waitForDocument(renewalRemote, "renewal-offline-edit", 15000);
    assert.equal(renewalSynced.text, "survived credential expiry");
    assert.ok(renewalCount > 0, "live PouchDB replication should renew an expired JWT after 401");
    const renewalBibleDoc = await couchRequest(couchDbUrl, `/${BIBLE_DATABASE_NAME}/asv-John-1`, { auth: adminAuth });
    assert.equal(renewalBibleDoc.response.status, 200);
    const renewalBibleUpdate = await couchRequest(couchDbUrl, `/${BIBLE_DATABASE_NAME}/asv-John-1`, {
      method: "PUT",
      auth: adminAuth,
      headers: { "Content-Type": "application/json" },
      body: { ...renewalBibleDoc.json, verses: [{ index: 0, name: "1", text: "Updated after Bible token expiry." }] },
    });
    assert.equal(renewalBibleUpdate.response.status, 201);
    await waitForDocumentValue(
      bibleRenewalLocal,
      "asv-John-1",
      (document) => document.verses?.[0]?.text,
      "Updated after Bible token expiry.",
    );
    assert.ok(bibleRenewalCount > 1, "Bible replication should renew its credential after an expired JWT is rejected");

    let boardRenewalCount = 0;
    const renewedBoardCredential = () => getCredential(
      `church-${suffix}-a`,
      churchAKey,
      `board-renewal-${suffix}`,
      "full",
      "human",
      "member",
      true,
    );
    const boardRenewalState = {
      scope: { churchId: `church-${suffix}-a`, accountId: `board-renewal-${suffix}`, databaseKey: churchAKey },
      current: async () => {
        boardRenewalCount += 1;
        return boardRenewalCount === 1 ? {
          database: dbA,
          authorizedDatabases: [dbA, BIBLE_DATABASE_NAME, boardDbA],
          token: boardRenewalState.token,
          expiresAt: new Date(Date.now() + 4 * 60_000).toISOString(),
        } : renewedBoardCredential();
      },
      token: "",
    };
    const tenantRolesA = getCouchDbTenantRoles(dbA);
    const boardShortPayload = {
      sub: `board-renewal-${suffix}`,
      iss: issuer,
      aud: audience,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 2,
      jti: randomUUID(),
      "_couchdb.roles": [
        tenantRolesA.member,
        tenantRolesA.full,
        BIBLE_READER_ROLE,
        getCouchDbBoardRole(churchAKey).reader,
      ],
    };
    boardRenewalState.token = makeRawJwt({ privateKey, kid, payload: boardShortPayload });
    boardRenewalRemote = new PouchDB(boardDbUrlA, {
      fetch: createPouchFetch(new URL(boardDbUrlA).origin, boardRenewalState),
    });
    const boardRenewalLocal = new PouchDB(localNames[17]);
    localDbs.push(boardRenewalLocal);
    boardRenewalLiveSync = boardRenewalRemote.replicate.to(boardRenewalLocal, {
      live: true,
      retry: true,
      selector: { database: churchAKey },
    });
    // Let the initial credential expire, then the later update verifies that
    // the live feed renewed its JWT and continued delivering board changes.
    await delay(2500);
    const renewedBoardPost = createBoardPostDoc({
      aliasId: aliasAId,
      boardId: boardACurrent.id,
      database: churchAKey,
      author: "A attendee",
      authorId: `attendee-a-${suffix}`,
      text: "Updated after board token expiry",
      postId: "renewed-board-post-a",
      timestamp: 8000,
    });
    await seedCouchDocument(couchDbUrl, boardDbA, renewedBoardPost, adminAuth);
    await waitForDocumentValue(boardRenewalLocal, renewedBoardPost._id, (document) => document.text, "Updated after board token expiry");
    assert.ok(boardRenewalCount > 1, "live board replication should renew an expired board-scoped JWT");
    await Promise.all([
      cancelReplication(liveSync, "Content live replication"),
      cancelReplication(bibleLiveSync, "Bible live replication"),
      cancelReplication(boardRenewalLiveSync, "Board renewal live replication"),
    ]);

    const cachedAliasBeforeRetirement = await localBoardA.get(aliasA._id);
    assert.equal(cachedAliasBeforeRetirement.type, "alias");
    assert.equal(cachedAliasBeforeRetirement.title, "Integration Church A");
    assert.ok(cachedAliasBeforeRetirement.sessions?.length, "the local client has previously cached active board content");
    let resolveRetirementChange;
    const retirementChangePromise = new Promise((resolve) => { resolveRetirementChange = resolve; });
    localBoardRetirementChanges = localBoardA.changes({ since: "now", live: true, include_docs: true });
    localBoardRetirementChanges.on("change", (change) => {
      if (change.id === aliasA._id) resolveRetirementChange(change);
    });
    const currentTenantAlias = await couchRequest(couchDbUrl, `/${boardDbA}/${encodeURIComponent(aliasA._id)}`, { auth: adminAuth });
    assert.equal(currentTenantAlias.response.status, 200);
    const retirementDoc = {
      ...createRetiredBoardAliasLifecycleDoc({
        aliasId: aliasAId,
        database: churchAKey,
        retirementId: `replicated-retirement-${suffix}`,
      }),
      _id: aliasA._id,
      _rev: currentTenantAlias.json._rev,
    };
    const retireAlias = await couchRequest(couchDbUrl, `/${boardDbA}/${encodeURIComponent(aliasA._id)}`, {
      method: "PUT",
      auth: adminAuth,
      headers: { "Content-Type": "application/json" },
      body: retirementDoc,
    });
    assert.equal(retireAlias.response.status, 201, "CouchDB accepts the revision-checked aggregate retirement");
    const retirementPull = await remoteBoardA.replicate.to(localBoardA, { retry: false, selector: { database: churchAKey } });
    assert.equal(retirementPull.ok, true, "the scoped tenant client pulls the retirement revision");
    const retirementChange = await withTimeout(retirementChangePromise, 10000, "replicated alias retirement change");
    assert.equal(Boolean(retirementChange.deleted), false, "retirement is delivered as a live revision, not a PouchDB tombstone");
    assert.equal(retirementChange.doc.lifecycleState, "retired");
    const cachedRetiredAlias = await localBoardA.get(aliasA._id);
    assert.equal(cachedRetiredAlias.lifecycleState, "retired");
    assert.equal(cachedRetiredAlias._rev, retireAlias.json.rev);
    assert.deepEqual(
      Object.keys(cachedRetiredAlias).sort(),
      ["_id", "_rev", "database", "docType", "lifecycleState", "retirementId", "type"].sort(),
      "replication replaces the previously cached aggregate body with the minimal lifecycle marker",
    );
    localBoardRetirementChanges.cancel();
    localBoardRetirementChanges = undefined;

    await runCouchDbBoardApiIntegration({ couchDbUrl, adminUser, adminPassword, suffix });

    console.log("PASS anonymous and tenant-scoped authorization matrix");
    console.log("PASS shared Bible authorization, read-only validation, maintenance access, and tenant/board isolation");
    console.log("PASS tenant board provisioning, alias/history/post migration, conflict/tombstone/attachment verification, and safe reruns");
    console.log("PASS scoped board authorization, read-only PouchDB pulls, live updates, renewal, and network/session recovery");
    console.log("PASS real PouchDB replication replaces cached alias content with a live retirement marker");
    console.log("PASS capability validation, protected CouchDB endpoints, JWT expiry, and trusted signing key checks");
    console.log("PASS concurrent Bible/content pulls, incremental updates, checkpoints, denied writes, network recovery, cancellation, and session switching");
    console.log("PASS live Bible/content credential renewal and preservation of offline data");
    console.log("PASS revoked synthetic legacy Basic user cannot access its tenant database; AuthSession cookies are rejected");
  } catch (error) {
    integrationFailure = error;
    console.error(`CouchDB integration test failed: ${error?.stack || error?.message || "unknown error"}`);
    throw error;
  } finally {
    const cleanupProgress = (message) => {
      if (integrationFailure) console.error(`CouchDB integration cleanup: ${message}`);
    };
    const cancelForCleanup = async (replication, description) => {
      if (!replication || replication.state === "complete") return;
      try {
        await cancelReplication(replication, description);
      } catch (error) {
        cleanupProgress(`${description} did not cancel cleanly: ${error instanceof Error ? error.message : String(error)}`);
        if (!integrationFailure) integrationFailure = error;
      }
    };
    await Promise.all([
      cancelForCleanup(liveSync, "Content live replication cleanup"),
      cancelForCleanup(bibleLiveSync, "Bible live replication cleanup"),
      cancelForCleanup(boardLiveSync, "Board live replication cleanup"),
      cancelForCleanup(boardRenewalLiveSync, "Board renewal live replication cleanup"),
    ]);
    localBoardRetirementChanges?.cancel();
    cleanupProgress("closing reader database");
    await readerDb?.close().catch(() => undefined);
    cleanupProgress("closing renewal database");
    await renewalRemote?.close().catch(() => undefined);
    await renewalBibleRemote?.close().catch(() => undefined);
    await boardRenewalRemote?.close().catch(() => undefined);
    cleanupProgress("closing Church A database");
    await remoteA?.close().catch(() => undefined);
    cleanupProgress("closing Church B database");
    await remoteB?.close().catch(() => undefined);
    cleanupProgress("closing tenant board databases");
    await remoteBoardA?.close().catch(() => undefined);
    await remoteBoardB?.close().catch(() => undefined);
    cleanupProgress("closing shared Bible database connections");
    await remoteBibleA?.close().catch(() => undefined);
    await remoteBibleB?.close().catch(() => undefined);
    cleanupProgress("closing Music database");
    await musicDb?.close().catch(() => undefined);
    cleanupProgress("closing full access retry database");
    await fullRetryDb?.close().catch(() => undefined);
    await lostAcknowledgementDb?.close().catch(() => undefined);
    await tenantAOnB?.close().catch(() => undefined);
    cleanupProgress("destroying local PouchDB stores");
    for (const database of localDbs) await database.destroy().catch(() => undefined);
    cleanupProgress("deleting synthetic tenant databases");
    await couchRequest(couchDbUrl, `/${dbA}`, { method: "DELETE", auth: adminAuth }).catch(() => undefined);
    await couchRequest(couchDbUrl, `/${dbB}`, { method: "DELETE", auth: adminAuth }).catch(() => undefined);
    await couchRequest(couchDbUrl, `/${boardDbA}`, { method: "DELETE", auth: adminAuth }).catch(() => undefined);
    await couchRequest(couchDbUrl, `/${boardDbB}`, { method: "DELETE", auth: adminAuth }).catch(() => undefined);
    await couchRequest(couchDbUrl, `/${boardDb}`, { method: "DELETE", auth: adminAuth }).catch(() => undefined);
    await couchRequest(couchDbUrl, `/${BIBLE_DATABASE_NAME}`, { method: "DELETE", auth: adminAuth }).catch(() => undefined);
  }
};
