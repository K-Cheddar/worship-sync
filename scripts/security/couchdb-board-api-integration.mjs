import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { once } from "node:events";
import axios from "axios";
import { register as registerTsx } from "tsx/esm/api";
import { createAliasDoc } from "../../server/boardService.js";
import { toWorshipSyncBoardsDbName } from "../../server/couchDatabaseName.js";

const clone = (value) => value === undefined ? undefined : structuredClone(value);
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const waitWithTimeout = async (promise, description, timeoutMs = 15_000) => {
  let timeout;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${description}.`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
};

class MemoryDocumentReference {
  constructor(database, collectionName, id) {
    this.database = database;
    this.collectionName = collectionName;
    this.id = String(id);
  }

  get store() {
    let collection = this.database.collections.get(this.collectionName);
    if (!collection) {
      collection = new Map();
      this.database.collections.set(this.collectionName, collection);
    }
    return collection;
  }

  async get() {
    const value = this.store.get(this.id);
    return { exists: value !== undefined, id: this.id, data: () => clone(value) };
  }

  async create(value) {
    if (this.store.has(this.id)) {
      const error = new Error("already exists");
      error.code = 6;
      throw error;
    }
    this.store.set(this.id, clone(value));
  }

  async set(value, options = {}) {
    const current = this.store.get(this.id) || {};
    this.store.set(this.id, options.merge ? { ...current, ...clone(value) } : clone(value));
  }

  async update(value) {
    const current = this.store.get(this.id);
    if (current === undefined) throw new Error("document does not exist");
    this.store.set(this.id, { ...current, ...clone(value) });
  }

  async delete() {
    this.store.delete(this.id);
  }
}

class MemoryCollection {
  constructor(database, name, filters = [], maxRows = 0) {
    this.database = database;
    this.name = name;
    this.filters = filters;
    this.maxRows = maxRows;
  }

  doc(id) {
    return new MemoryDocumentReference(this.database, this.name, id);
  }

  where(field, operator, value) {
    return new MemoryCollection(this.database, this.name, [...this.filters, { field, operator, value }], this.maxRows);
  }

  limit(maxRows) {
    return new MemoryCollection(this.database, this.name, this.filters, maxRows);
  }

  orderBy() { return this; }
  startAfter() { return this; }

  async get() {
    const values = this.database.collections.get(this.name) || new Map();
    let rows = [...values.entries()].filter(([, value]) => this.filters.every(({ field, operator, value: expected }) => {
      const actual = field === "__name__" ? undefined : value?.[field];
      if (operator === "==") return actual === expected;
      if (operator === "!=") return actual !== expected;
      return false;
    }));
    if (this.maxRows) rows = rows.slice(0, this.maxRows);
    return {
      docs: rows.map(([id, value]) => ({
        id,
        exists: true,
        data: () => clone(value),
      })),
    };
  }
}

class MemoryFirestore {
  constructor() {
    this.collections = new Map();
  }

  collection(name) {
    return new MemoryCollection(this, name);
  }

  async runTransaction(operation) {
    const transaction = {
      get: (reference) => reference.get(),
      set: (reference, value, options) => reference.set(value, options),
      update: (reference, value) => reference.update(value),
      delete: (reference) => reference.delete(),
    };
    return operation(transaction);
  }
}

export const runCouchDbBoardApiIntegration = async ({ couchDbUrl, adminUser, adminPassword, suffix }) => {
  const variables = [
    "AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET", "COUCHDB_HOST",
    "COUCHDB_USER", "COUCHDB_PASSWORD", "COUCHDB_AUTH_MODE", "COUCHDB_PROVISIONER_USER",
    "COUCHDB_PROVISIONER_PASSWORD", "COUCHDB_JWT_PRIVATE_KEY", "COUCHDB_JWT_KEY_ID",
    "COUCHDB_JWT_ISSUER", "COUCHDB_JWT_AUDIENCE", "COUCHDB_JWT_TTL_SECONDS", "AUTH_SESSION_SECRET", "FIREBASE_PROJECT_ID",
    "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY", "WORSHIPSYNC_SERVER_TEST_SUPPORT",
    "WORSHIPSYNC_SERVER_TEST_NO_LISTEN", "WORSHIPSYNC_DISABLE_BACKGROUND_WORKERS", "NODE_ENV", "PORT",
  ];
  const previousEnvironment = new Map(variables.map((name) => [name, process.env[name]]));
  const host = new URL(couchDbUrl).host;
  const { privateKey: couchJwtPrivateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  Object.assign(process.env, {
    AZURE_TENANT_ID: "synthetic-board-api-tenant",
    AZURE_CLIENT_ID: "synthetic-board-api-client",
    AZURE_CLIENT_SECRET: "synthetic-board-api-client-secret",
    COUCHDB_HOST: host,
    COUCHDB_USER: `revoked-board-api-${suffix}`,
    COUCHDB_PASSWORD: `unavailable-board-api-${suffix}`,
    COUCHDB_AUTH_MODE: "scoped",
    COUCHDB_PROVISIONER_USER: adminUser,
    COUCHDB_PROVISIONER_PASSWORD: adminPassword,
    COUCHDB_JWT_PRIVATE_KEY: couchJwtPrivateKey,
    COUCHDB_JWT_KEY_ID: "board-api-integration",
    COUCHDB_JWT_ISSUER: "board-api-integration",
    COUCHDB_JWT_AUDIENCE: "board-api-integration",
    COUCHDB_JWT_TTL_SECONDS: "300",
    AUTH_SESSION_SECRET: "synthetic-board-api-session-secret",
    FIREBASE_PROJECT_ID: "",
    FIREBASE_CLIENT_EMAIL: "",
    FIREBASE_PRIVATE_KEY: "",
    WORSHIPSYNC_SERVER_TEST_SUPPORT: "1",
    WORSHIPSYNC_SERVER_TEST_NO_LISTEN: "1",
    WORSHIPSYNC_DISABLE_BACKGROUND_WORKERS: "true",
    NODE_ENV: "test",
    PORT: "0",
  });

  const httpAdapter = axios.getAdapter("http");
  const previousAdapter = axios.defaults.adapter;
  const couchAuthorizationHeaders = [];
  const oldAuthorization = `Basic ${Buffer.from(`${process.env.COUCHDB_USER}:${process.env.COUCHDB_PASSWORD}`).toString("base64")}`;
  const provisionerAuthorization = `Basic ${Buffer.from(`${adminUser}:${adminPassword}`).toString("base64")}`;
  let aliasPublicationGate = null;
  let lifecycleInitializationGate = null;
  axios.defaults.adapter = async (config) => {
    const requestUrl = new URL(config.url);
    if (requestUrl.protocol === "https:" && requestUrl.host === host) {
      requestUrl.protocol = "http:";
      config.url = requestUrl.href;
      const authorization = config.headers?.get?.("Authorization") || config.headers?.Authorization;
      couchAuthorizationHeaders.push(authorization || "");
      if (authorization === oldAuthorization) {
        assert.fail("Scoped board API sent the unavailable legacy CouchDB identity.");
      }
    }
    if (config.method?.toLowerCase() === "put") {
      let body = config.data;
      if (typeof body === "string") {
        try { body = JSON.parse(body); } catch { body = null; }
      }
      if (lifecycleInitializationGate && !lifecycleInitializationGate.triggered &&
        body?._id === lifecycleInitializationGate.aliasDocId &&
        body.type === "alias-lifecycle" && body.lifecycleState === "creating") {
        lifecycleInitializationGate.triggered = true;
        lifecycleInitializationGate.paused.resolve();
        await lifecycleInitializationGate.release.promise;
      }
      if (aliasPublicationGate && body?._id === aliasPublicationGate.aliasDocId && body.type === "alias") {
        aliasPublicationGate.publicationCount += 1;
        const publication = aliasPublicationGate.publicationCount;
        if (publication === 1) {
          aliasPublicationGate.originalPaused.resolve();
          await aliasPublicationGate.releaseOriginal.promise;
        } else if (publication === 2) {
          aliasPublicationGate.recoveryPaused.resolve();
          await aliasPublicationGate.releaseRecovery.promise;
        }
      }
    }
    return httpAdapter(config);
  };

  let server;
  let firestore;
  let ownerDatabase = "";
  let unregisterTsx;
  try {
    unregisterTsx = registerTsx();
    const { serverApp } = await import("../../server.js");
    await unregisterTsx();
    unregisterTsx = undefined;
    const authService = await import("../../authService.js");
    firestore = new MemoryFirestore();
    authService.setServerFirestoreForTests(firestore);

    const ownerChurchId = `board_api_owner_${suffix}`;
    const otherChurchId = `board_api_other_${suffix}`;
    const owner = await authService.seedActiveHumanBearerForServerTests({
      req: { session: {} },
      userId: `board_api_admin_${suffix}`,
      email: `board-api-admin-${suffix}@example.test`,
      churchId: ownerChurchId,
      role: "admin",
      appAccess: "full",
    });
    const boardViewer = await authService.seedActiveHumanBearerForServerTests({
      req: { session: {} },
      userId: `board_api_viewer_${suffix}`,
      email: `board-api-viewer-${suffix}@example.test`,
      churchId: ownerChurchId,
      role: "member",
      controllerAccess: "view",
    });
    const boardModerator = await authService.seedActiveHumanBearerForServerTests({
      req: { session: {} },
      userId: `board_api_moderator_${suffix}`,
      email: `board-api-moderator-${suffix}@example.test`,
      churchId: ownerChurchId,
      role: "member",
      controllerAccess: "view",
      permissions: { boards: { moderate: true } },
    });
    const fullController = await authService.seedActiveHumanBearerForServerTests({
      req: { session: {} },
      userId: `board_api_full_controller_${suffix}`,
      email: `board-api-full-controller-${suffix}@example.test`,
      churchId: ownerChurchId,
      role: "member",
      controllerAccess: "full",
    });
    const other = await authService.seedActiveHumanBearerForServerTests({
      req: { session: {} },
      userId: `board_api_other_admin_${suffix}`,
      email: `board-api-other-${suffix}@example.test`,
      churchId: otherChurchId,
      role: "admin",
      appAccess: "full",
    });

    server = serverApp.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    const apiUrl = `http://127.0.0.1:${address.port}`;
    const apiRequest = async (pathname, { method = "GET", token, body } = {}) => {
      const response = await fetch(`${apiUrl}${pathname}`, {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* Keep status-only diagnostics. */ }
      return { status: response.status, json };
    };

    const legacyRequest = await fetch(`${couchDbUrl}/_all_dbs`, { headers: { Authorization: oldAuthorization } });
    assert.ok([401, 403].includes(legacyRequest.status), "the synthetic legacy identity should be unavailable in CouchDB");

    const aliasId = `board-api-${suffix}`;
    const created = await apiRequest("/api/boards/admin/aliases", {
      method: "POST",
      token: owner.humanApiToken,
      body: { aliasId, title: "Scoped board API integration" },
    });
    assert.equal(created.status, 201, "actual admin routing should create a tenant board through the server API");
    ownerDatabase = created.json?.alias?.database;
    assert.ok(ownerDatabase, "created alias should identify its validated tenant database");
    const createdBoardId = created.json?.alias?.currentBoardId;
    assert.ok(createdBoardId, "created alias should identify the board incarnation required for deletion");
    const boardDatabaseName = toWorshipSyncBoardsDbName(ownerDatabase);

    const viewerCredentials = await apiRequest("/api/couchdb/credentials?includeBoardDatabase=true", {
      token: boardViewer.humanApiToken,
    });
    assert.equal(viewerCredentials.status, 403, "a controller without board moderation or full access must not receive board replication credentials");

    const moderatorCredentials = await apiRequest("/api/couchdb/credentials?includeBoardDatabase=true", {
      token: boardModerator.humanApiToken,
    });
    assert.equal(moderatorCredentials.status, 200, "a board moderator should retain private board replication access");
    assert.ok(moderatorCredentials.json?.authorizedDatabases?.includes(boardDatabaseName));

    const fullControllerCredentials = await apiRequest("/api/couchdb/credentials?includeBoardDatabase=true", {
      token: fullController.humanApiToken,
    });
    assert.equal(fullControllerCredentials.status, 200, "a full controller should retain private board replication access");
    assert.ok(fullControllerCredentials.json?.authorizedDatabases?.includes(boardDatabaseName));

    const crossTenantCreate = await apiRequest("/api/boards/admin/aliases", {
      method: "POST",
      token: other.humanApiToken,
      body: { aliasId, title: "Must not claim the same public alias" },
    });
    assert.equal(crossTenantCreate.status, 409, "actual admin routing should enforce global alias uniqueness across churches");

    const aliasResolution = await apiRequest(`/api/boards/${aliasId}`);
    assert.equal(aliasResolution.status, 200, "public alias resolution should read the server-indexed tenant database");
    assert.equal(aliasResolution.json?.alias?.database, ownerDatabase);

    const attendeeId = `attendee-${suffix}`;
    const submitted = await apiRequest(`/api/boards/${aliasId}/posts`, {
      method: "POST",
      body: {
        author: "API attendee",
        authorId: attendeeId,
        text: "Submitted through the scoped board API",
      },
    });
    assert.equal(submitted.status, 201, "public submissions should write through the server-only identity");
    const post = submitted.json?.post;
    assert.ok(post?._id);
    assert.match(submitted.json?.ownerCredential || "", /^bpo_[A-Za-z0-9_-]{43}$/);
    assert.equal(post.ownerCredential, undefined, "the serialized post must not contain its private owner credential");

    const expiredSubmission = await apiRequest(`/api/boards/${aliasId}/posts`, {
      method: "POST",
      body: {
        author: "Expired attendee",
        authorId: `expired-attendee-${suffix}`,
        text: "Post used for expiry verification",
      },
    });
    assert.equal(expiredSubmission.status, 201);

    const wrongPostSubmission = await apiRequest(`/api/boards/${aliasId}/posts`, {
      method: "POST",
      body: {
        author: "Different attendee",
        authorId: `wrong-post-attendee-${suffix}`,
        text: "Post used for post binding verification",
      },
    });
    assert.equal(wrongPostSubmission.status, 201);

    const otherAliasId = `${aliasId}-other-tenant`;
    const otherCreated = await apiRequest("/api/boards/admin/aliases", {
      method: "POST",
      token: other.humanApiToken,
      body: { aliasId: otherAliasId, title: "Other tenant credential source" },
    });
    assert.equal(otherCreated.status, 201);
    const crossTenantSubmission = await apiRequest(`/api/boards/${otherAliasId}/posts`, {
      method: "POST",
      body: {
        author: "API attendee",
        authorId: attendeeId,
        text: "Credential belongs to another tenant",
      },
    });
    assert.equal(crossTenantSubmission.status, 201);

    const expiredCredential = `bpo_${randomBytes(32).toString("base64url")}`;
    const expiredCredentialId = await authService.storeBoardPostOwnerCredential({
      aliasId,
      boardId: createdBoardId,
      postDocId: expiredSubmission.json.post._id,
      participantId: `expired-attendee-${suffix}`,
      credential: expiredCredential,
      expiresAt: Date.now() + 60_000,
    });
    await authService.setDoc(
      authService.COLLECTIONS.boardPostOwnerCredentials,
      expiredCredentialId,
      { expiresAt: Date.now() - 1 },
      { merge: true },
    );

    const wrongTenantModeration = await apiRequest(`/api/boards/admin/posts/${encodeURIComponent(post._id)}/hidden`, {
      method: "POST",
      token: other.humanApiToken,
      body: { value: true },
    });
    assert.equal(wrongTenantModeration.status, 404, "another church's scoped API request should not find the post");

    const moderation = await apiRequest(`/api/boards/admin/posts/${encodeURIComponent(post._id)}/hidden`, {
      method: "POST",
      token: boardModerator.humanApiToken,
      body: { value: true },
    });
    assert.equal(moderation.status, 200, "a board moderator should retain existing moderation functionality");
    assert.equal(moderation.json?.post?.hidden, true);
    for (const hiddenPost of [expiredSubmission.json.post, wrongPostSubmission.json.post]) {
      const hidePost = await apiRequest(`/api/boards/admin/posts/${encodeURIComponent(hiddenPost._id)}/hidden`, {
        method: "POST",
        token: boardModerator.humanApiToken,
        body: { value: true },
      });
      assert.equal(hidePost.status, 200, "authorized moderators should continue to hide posts");
    }

    const hiddenPublicRead = await apiRequest(`/api/boards/${aliasId}/posts`);
    assert.equal(hiddenPublicRead.status, 200);
    assert.equal(hiddenPublicRead.json?.posts?.length, 0, "public viewers must not retrieve hidden posts");
    assert.equal(JSON.stringify(hiddenPublicRead.json).includes(submitted.json.ownerCredential), false);
    const authorPublicRead = await apiRequest(`/api/boards/${aliasId}/posts?viewerAuthorId=${encodeURIComponent(attendeeId)}`);
    assert.equal(authorPublicRead.json?.posts?.length, 0, "a participant ID alone must not establish ownership through the legacy viewer parameter");
    const participantOnlyRead = await apiRequest(`/api/boards/${aliasId}/posts/query`, {
      method: "POST",
      body: { boardId: createdBoardId, participantId: attendeeId },
    });
    assert.equal(participantOnlyRead.status, 200);
    assert.equal(participantOnlyRead.json?.posts?.length, 0, "participant identity without a credential must not return hidden posts");

    const ownerCredential = submitted.json.ownerCredential;
    const readWithCredential = (credential, postDocId = post._id) => apiRequest(
      `/api/boards/${aliasId}/posts/query`,
      {
        method: "POST",
        body: {
          boardId: createdBoardId,
          ownerCredentials: { [postDocId]: credential },
        },
      },
    );
    const incorrectSessionCredential = `bpo_${randomBytes(32).toString("base64url")}`;
    await authService.storeBoardPostOwnerCredential({
      aliasId,
      boardId: "different-board-session",
      postDocId: post._id,
      participantId: attendeeId,
      credential: incorrectSessionCredential,
      expiresAt: Date.now() + 60_000,
    });
    const rejectedCredentialCases = [
      ["invalid", `bpo_${"x".repeat(43)}`, post._id],
      ["expired", expiredCredential, expiredSubmission.json.post._id],
      ["incorrect-post", wrongPostSubmission.json.ownerCredential, post._id],
      ["incorrect-session", incorrectSessionCredential, post._id],
      ["cross-tenant", crossTenantSubmission.json.ownerCredential, post._id],
    ];
    for (const [description, credential, postDocId] of rejectedCredentialCases) {
      const rejected = await readWithCredential(credential, postDocId);
      assert.equal(rejected.status, 200, `${description} owner credential should not turn into an authorized hidden-post read`);
      assert.equal(rejected.json?.posts?.some((candidate) => candidate._id === postDocId), false);
      assert.equal(JSON.stringify(rejected.json).includes(credential), false, "private credentials must not appear in post responses");

      const rejectedMutation = await apiRequest(
        `/api/boards/${aliasId}/posts/${encodeURIComponent(postDocId)}`,
        { method: "PUT", body: { ownerCredential: credential, text: "Unauthorized edit" } },
      );
      assert.equal(rejectedMutation.status, 403, `${description} owner credential must not authorize a post edit`);
    }

    const ownerRead = await readWithCredential(ownerCredential);
    assert.equal(ownerRead.status, 200);
    assert.equal(ownerRead.json?.posts?.length, 1, "a verified owner should retrieve their own hidden post");
    assert.equal(ownerRead.json.posts[0]._id, post._id);
    assert.equal(ownerRead.json.posts[0].hidden, true);
    assert.equal(ownerRead.json.posts[0].ownerCredential, undefined);

    const ownerEdit = await apiRequest(`/api/boards/${aliasId}/posts/${encodeURIComponent(post._id)}`, {
      method: "PUT",
      body: { ownerCredential, text: "Edited through verified ownership" },
    });
    assert.equal(ownerEdit.status, 200, "a verified owner should edit their own hidden post");
    assert.equal(ownerEdit.json?.post?.text, "Edited through verified ownership");
    assert.equal(ownerEdit.json?.post?.ownerCredential, undefined);

    const repeatedParticipantSubmission = await apiRequest(`/api/boards/${aliasId}/posts`, {
      method: "POST",
      body: {
        author: "API attendee",
        authorId: attendeeId,
        text: "A later post from the same participant",
      },
    });
    assert.equal(repeatedParticipantSubmission.status, 201, "the same participant can submit again without a false display-name conflict");

    const ownerDelete = await apiRequest(`/api/boards/${aliasId}/posts/${encodeURIComponent(post._id)}`, {
      method: "DELETE",
      body: { ownerCredential },
    });
    assert.equal(ownerDelete.status, 200, "a verified owner should delete their own hidden post");
    assert.equal(ownerDelete.json?.post?.deleted, true);

    const otherCreatedBoardId = otherCreated.json?.alias?.currentBoardId;
    assert.ok(otherCreatedBoardId);
    const otherTenantDeleted = await apiRequest(`/api/boards/admin/aliases/${otherAliasId}`, {
      method: "DELETE",
      token: other.humanApiToken,
      body: { expectedCurrentBoardId: otherCreatedBoardId },
    });
    assert.equal(otherTenantDeleted.status, 200);

    const deleted = await apiRequest(`/api/boards/admin/aliases/${aliasId}`, {
      method: "DELETE",
      token: owner.humanApiToken,
      body: { expectedCurrentBoardId: createdBoardId },
    });
    assert.equal(deleted.status, 200, "actual admin routing should delete tenant board data before releasing its alias");
    assert.equal(deleted.json?.deletedAliasId, aliasId);
    assert.equal(deleted.json?.deletedCount, 1, "deletion count should include the single aggregate document containing the session and post");
    assert.equal((await apiRequest(`/api/boards/${aliasId}`)).status, 404);

    const recreated = await apiRequest("/api/boards/admin/aliases", {
      method: "POST",
      token: owner.humanApiToken,
      body: { aliasId, title: "Reused after confirmed deletion" },
    });
    assert.equal(recreated.status, 201, "an exact released reservation and alias tombstone should support safe reuse");
    const recreatedBoardId = recreated.json?.alias?.currentBoardId;
    assert.ok(recreatedBoardId, "recreated alias should identify its new board incarnation");
    const recreatedAlias = await apiRequest(`/api/boards/${aliasId}`);
    assert.equal(recreatedAlias.status, 200);
    const deletedAgain = await apiRequest(`/api/boards/admin/aliases/${aliasId}`, {
      method: "DELETE",
      token: owner.humanApiToken,
      body: { expectedCurrentBoardId: recreatedBoardId },
    });
    assert.equal(deletedAgain.status, 200);

    const databaseName = toWorshipSyncBoardsDbName(ownerDatabase);
    const adminHeaders = {
      Authorization: provisionerAuthorization,
      Accept: "application/json",
    };
    const rawCouchRequest = async (documentId, { method = "GET", query = "", body } = {}) => {
      const response = await fetch(
        `${couchDbUrl}/${databaseName}/${encodeURIComponent(documentId)}${query}`,
        {
          method,
          headers: {
            ...adminHeaders,
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
      );
      const text = await response.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* Keep status-only diagnostics. */ }
      return { status: response.status, json };
    };

    // Pin the fixture to CouchDB's actual recreation behavior. Initial
    // revisionless creation is allowed, and revisionless recreation after a
    // delete is also allowed. A tombstone revision cannot safely fence reuse.
    const semanticsAliasId = `revision-semantics-${suffix}`;
    const semanticsDocId = `alias:${semanticsAliasId}`;
    const legacyRevisionlessAlias = createAliasDoc({
      aliasId: semanticsAliasId,
      title: "Alias created by the previous revisionless flow",
      database: ownerDatabase,
      boardId: `revision-semantics-board-${suffix}`,
      timestamp: Date.now(),
    });
    const firstWrite = await rawCouchRequest(semanticsDocId, {
      method: "PUT",
      body: legacyRevisionlessAlias,
    });
    assert.equal(firstWrite.status, 201, "a previously nonexistent document can be created without _rev");
    const revisionlessOverActive = await rawCouchRequest(semanticsDocId, {
      method: "PUT",
      body: legacyRevisionlessAlias,
    });
    assert.equal(revisionlessOverActive.status, 409, "a revisionless placeholder cannot overwrite an existing active alias");
    const deletedFirst = await rawCouchRequest(semanticsDocId, {
      method: "DELETE",
      query: `?rev=${encodeURIComponent(firstWrite.json.rev)}`,
    });
    assert.equal(deletedFirst.status, 200);
    const resurrectedWithoutRevision = await rawCouchRequest(semanticsDocId, {
      method: "PUT",
      body: legacyRevisionlessAlias,
    });
    assert.equal(resurrectedWithoutRevision.status, 201, "the previous alias flow's revisionless PUT recreates a deleted document");
    const resurrectedAlias = (await rawCouchRequest(semanticsDocId)).json;
    assert.equal(resurrectedAlias.type, "alias");
    assert.equal(resurrectedAlias.title, "Alias created by the previous revisionless flow");
    assert.equal(resurrectedAlias.sessions?.[0]?.id, `revision-semantics-board-${suffix}`,
      "the CouchDB recreation restores prior board content, reproducing the previous implementation defect");
    const deletedResurrection = await rawCouchRequest(semanticsDocId, {
      method: "DELETE",
      query: `?rev=${encodeURIComponent(resurrectedWithoutRevision.json.rev)}`,
    });
    assert.equal(deletedResurrection.status, 200);
    const staleLiveRevision = await rawCouchRequest(semanticsDocId, {
      method: "PUT",
      body: { ...legacyRevisionlessAlias, _rev: firstWrite.json.rev, title: "stale-live-write" },
    });
    assert.equal(staleLiveRevision.status, 409, "an obsolete live revision cannot recreate the document");
    const rejectedCurrentTombstoneRevision = await rawCouchRequest(semanticsDocId, {
      method: "PUT",
      body: { ...legacyRevisionlessAlias, _rev: deletedResurrection.json.rev, title: "must-not-recreate-from-tombstone-revision" },
    });
    assert.equal(rejectedCurrentTombstoneRevision.status, 409, "CouchDB rejects a PUT fenced by the current tombstone revision");
    const recreatedRevisionlesslyAgain = await rawCouchRequest(semanticsDocId, {
      method: "PUT",
      body: legacyRevisionlessAlias,
    });
    assert.equal(recreatedRevisionlesslyAgain.status, 201, "revisionless recreation remains allowed after a tombstone");
    const deletedRevisionlessRecreation = await rawCouchRequest(semanticsDocId, {
      method: "DELETE",
      query: `?rev=${encodeURIComponent(recreatedRevisionlesslyAgain.json.rev)}`,
    });
    assert.equal(deletedRevisionlessRecreation.status, 200);
    const staleTombstoneRevision = await rawCouchRequest(semanticsDocId, {
      method: "PUT",
      body: { ...legacyRevisionlessAlias, _rev: deletedResurrection.json.rev, title: "stale-tombstone-write" },
    });
    assert.equal(staleTombstoneRevision.status, 409, "an obsolete tombstone revision cannot recreate the document");
    const nonexistentRevision = await rawCouchRequest(semanticsDocId, {
      method: "PUT",
      body: { ...legacyRevisionlessAlias, _rev: "1-no-such-revision", title: "invalid-revision-write" },
    });
    assert.equal(nonexistentRevision.status, 409, "an unknown revision cannot recreate the document");

    // Reproduce an original first-time request paused before any CouchDB write.
    // A duplicate request recovers its Firestore reservation and creates the
    // board, then deletion leaves a live marker. The original revisionless
    // placeholder initialization must conflict against that retired marker.
    const delayedMarkerAliasId = `delayed-marker-${suffix}`;
    const markerGate = {
      aliasDocId: `alias:${delayedMarkerAliasId}`,
      triggered: false,
      paused: deferred(),
      release: deferred(),
    };
    lifecycleInitializationGate = markerGate;
    try {
      const delayedFirstCreate = apiRequest("/api/boards/admin/aliases", {
        method: "POST",
        token: owner.humanApiToken,
        body: { aliasId: delayedMarkerAliasId, title: "Delayed first-time creator" },
      });
      await waitWithTimeout(markerGate.paused.promise, "the first-time lifecycle marker initialization");
      const recoveredFirstCreate = await apiRequest("/api/boards/admin/aliases", {
        method: "POST",
        token: owner.humanApiToken,
        body: { aliasId: delayedMarkerAliasId, title: "Recovery of first-time reservation" },
      });
      assert.equal(recoveredFirstCreate.status, 200, "the duplicate request recovers the same pending first-time reservation");
      const recoveredBoardId = recoveredFirstCreate.json?.alias?.currentBoardId;
      assert.ok(recoveredBoardId);
      const delayedMarkerRegistryKey = createHash("sha256").update(delayedMarkerAliasId).digest("hex");
      const recoveredReservation = firestore.collections.get("boardAliasRegistry")?.get(delayedMarkerRegistryKey);
      assert.equal(recoveredReservation?.state, "active");
      assert.equal(recoveredReservation?.currentBoardId, recoveredBoardId);
      assert.equal(recoveredReservation?.creation?.baseAliasRevision, "", "the original reservation had no preexisting CouchDB revision");

      const deleteAfterRecovery = await apiRequest(`/api/boards/admin/aliases/${delayedMarkerAliasId}`, {
        method: "DELETE",
        token: owner.humanApiToken,
        body: { expectedCurrentBoardId: recoveredBoardId },
      });
      assert.equal(deleteAfterRecovery.status, 200);
      const markerRetirement = (await rawCouchRequest(`alias:${delayedMarkerAliasId}`)).json;
      assert.equal(markerRetirement.lifecycleState, "retired");
      assert.equal(firestore.collections.get("boardAliasRegistry")?.has(delayedMarkerRegistryKey), false);

      markerGate.release.resolve();
      const staleFirstCreate = await delayedFirstCreate;
      assert.equal(staleFirstCreate.status, 409, "CouchDB rejects the delayed revisionless initializer against the live retirement marker");
      const markerAfterStaleInitializer = (await rawCouchRequest(`alias:${delayedMarkerAliasId}`)).json;
      assert.equal(markerAfterStaleInitializer.lifecycleState, "retired");
      assert.equal(markerAfterStaleInitializer._rev, markerRetirement._rev, "the delayed initializer cannot advance the retirement revision");
      assert.equal(firestore.collections.get("boardAliasRegistry")?.has(delayedMarkerRegistryKey), false);
    } finally {
      markerGate.release.resolve();
      lifecycleInitializationGate = null;
    }

    // Pause both the original first-time creator and its recovery immediately
    // before the content PUT. Recovery wins once, deletion retires the live
    // alias document, and the delayed revision-checked recovery must conflict.
    const delayedAliasId = `delayed-recovery-${suffix}`;
    const publicationGate = {
      aliasDocId: `alias:${delayedAliasId}`,
      publicationCount: 0,
      originalPaused: deferred(),
      releaseOriginal: deferred(),
      recoveryPaused: deferred(),
      releaseRecovery: deferred(),
    };
    aliasPublicationGate = publicationGate;
    try {
      const originalCreate = apiRequest("/api/boards/admin/aliases", {
        method: "POST",
        token: owner.humanApiToken,
        body: { aliasId: delayedAliasId, title: "Original first-time creation" },
      });
      await waitWithTimeout(publicationGate.originalPaused.promise, "the first creation's alias publication");
      const delayedRecovery = apiRequest("/api/boards/admin/aliases", {
        method: "POST",
        token: owner.humanApiToken,
        body: { aliasId: delayedAliasId, title: "Recovery request" },
      });
      await waitWithTimeout(publicationGate.recoveryPaused.promise, "the recovery alias publication");

      publicationGate.releaseOriginal.resolve();
      const originalCreated = await originalCreate;
      assert.equal(originalCreated.status, 201, "the original first-time creation completes from its reserved lifecycle marker");
      const createdBoardId = originalCreated.json?.alias?.currentBoardId;
      assert.ok(createdBoardId, "the persisted alias identifies its board incarnation");
      const registryKey = createHash("sha256").update(delayedAliasId).digest("hex");
      const activeReservation = firestore.collections.get("boardAliasRegistry")?.get(registryKey);
      assert.equal(activeReservation?.state, "active");
      assert.equal(activeReservation?.currentBoardId, createdBoardId);
      assert.ok(activeReservation?.creation?.lifecycleRevision, "Firestore retains the marker revision bound to this creation");

      const deletedDelayedAlias = await apiRequest(`/api/boards/admin/aliases/${delayedAliasId}`, {
        method: "DELETE",
        token: owner.humanApiToken,
        body: { expectedCurrentBoardId: createdBoardId },
      });
      assert.equal(deletedDelayedAlias.status, 200, "deletion completes while the recovery publication is delayed");
      assert.equal((await apiRequest(`/api/boards/${delayedAliasId}`)).status, 404, "a retired alias is unavailable through public resolution");
      const retiredDoc = (await rawCouchRequest(`alias:${delayedAliasId}`)).json;
      assert.equal(retiredDoc.lifecycleState, "retired");
      assert.equal(retiredDoc.database, ownerDatabase);
      assert.ok(retiredDoc.retirementId);
      assert.deepEqual(
        Object.keys(retiredDoc).sort(),
        ["_id", "_rev", "database", "docType", "lifecycleState", "retirementId", "type"].sort(),
        "retirement retains only the routing scope and technical lifecycle metadata",
      );
      assert.equal(firestore.collections.get("boardAliasRegistry")?.has(registryKey), false, "completed deletion releases the global alias reservation");

      publicationGate.releaseRecovery.resolve();
      const recoveredAfterDeletion = await delayedRecovery;
      assert.equal(recoveredAfterDeletion.status, 503, "the in-flight recovery remains unconfirmed after CouchDB rejects its stale revision");
      assert.equal(recoveredAfterDeletion.json?.outcome, "pending");
      const stillRetired = (await rawCouchRequest(`alias:${delayedAliasId}`)).json;
      assert.equal(stillRetired._rev, retiredDoc._rev, "the stale recovery does not advance or replace the retirement revision");
      assert.equal(stillRetired.lifecycleState, "retired");
      assert.equal(firestore.collections.get("boardAliasRegistry")?.has(registryKey), false, "stale recovery does not reacquire a released alias");

      const reusedByOtherChurch = await apiRequest("/api/boards/admin/aliases", {
        method: "POST",
        token: other.humanApiToken,
        body: { aliasId: delayedAliasId, title: "Reused by another authorized church" },
      });
      assert.equal(reusedByOtherChurch.status, 201, "a released public alias can be reused in another authorized church's tenant database");
      assert.notEqual(reusedByOtherChurch.json?.alias?.database, ownerDatabase);
      const routedToNewOwner = await apiRequest(`/api/boards/${delayedAliasId}`);
      assert.equal(routedToNewOwner.status, 200);
      assert.equal(routedToNewOwner.json?.alias?.database, reusedByOtherChurch.json?.alias?.database);
      assert.equal((await rawCouchRequest(`alias:${delayedAliasId}`)).json.lifecycleState, "retired", "the prior tenant's scoped marker cannot override global routing");
      const deleteNewOwner = await apiRequest(`/api/boards/admin/aliases/${delayedAliasId}`, {
        method: "DELETE",
        token: other.humanApiToken,
        body: { expectedCurrentBoardId: reusedByOtherChurch.json?.alias?.currentBoardId },
      });
      assert.equal(deleteNewOwner.status, 200);
    } finally {
      publicationGate.releaseOriginal.resolve();
      publicationGate.releaseRecovery.resolve();
      aliasPublicationGate = null;
    }

    assert.ok(couchAuthorizationHeaders.length > 0, "board routes should make authenticated CouchDB requests");
    assert.ok(couchAuthorizationHeaders.every((header) => header === provisionerAuthorization), "every scoped board request should use only the provisioner identity");
    console.log("PASS CouchDB 3.x board lifecycle: revisionless resurrection semantics, current/stale revision conflicts, delayed recovery after deletion, minimal retirement, cross-church alias reuse, routed API behavior, tenant isolation, and provisioner-only access");
    return { databaseName };
  } finally {
    await unregisterTsx?.();
    server?.closeAllConnections?.();
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    if (ownerDatabase) {
      await fetch(`${couchDbUrl}/${encodeURIComponent(toWorshipSyncBoardsDbName(ownerDatabase))}`, {
        method: "DELETE",
        headers: { Authorization: `Basic ${Buffer.from(`${adminUser}:${adminPassword}`).toString("base64")}` },
      }).catch(() => undefined);
    }
    if (firestore) {
      const { setServerFirestoreForTests } = await import("../../authService.js");
      setServerFirestoreForTests(null);
    }
    axios.defaults.adapter = previousAdapter;
    for (const [name, value] of previousEnvironment) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
};
