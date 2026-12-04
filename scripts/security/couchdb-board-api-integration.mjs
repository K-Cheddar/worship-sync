import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import axios from "axios";
import { register as registerTsx } from "tsx/esm/api";
import { toWorshipSyncBoardsDbName } from "../../server/couchDatabaseName.js";

const clone = (value) => value === undefined ? undefined : structuredClone(value);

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
    "COUCHDB_JWT_ISSUER", "COUCHDB_JWT_AUDIENCE", "AUTH_SESSION_SECRET", "FIREBASE_PROJECT_ID",
    "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY", "WORSHIPSYNC_SERVER_TEST_SUPPORT",
    "WORSHIPSYNC_SERVER_TEST_NO_LISTEN", "WORSHIPSYNC_DISABLE_BACKGROUND_WORKERS", "NODE_ENV", "PORT",
  ];
  const previousEnvironment = new Map(variables.map((name) => [name, process.env[name]]));
  const host = new URL(couchDbUrl).host;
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
    COUCHDB_JWT_PRIVATE_KEY: "not-used-by-board-api-routes",
    COUCHDB_JWT_KEY_ID: "board-api-integration",
    COUCHDB_JWT_ISSUER: "board-api-integration",
    COUCHDB_JWT_AUDIENCE: "board-api-integration",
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

    const crossTenantCreate = await apiRequest("/api/boards/admin/aliases", {
      method: "POST",
      token: other.humanApiToken,
      body: { aliasId, title: "Must not claim the same public alias" },
    });
    assert.equal(crossTenantCreate.status, 409, "actual admin routing should enforce global alias uniqueness across churches");

    const aliasResolution = await apiRequest(`/api/boards/${aliasId}`);
    assert.equal(aliasResolution.status, 200, "public alias resolution should read the server-indexed tenant database");
    assert.equal(aliasResolution.json?.alias?.database, ownerDatabase);

    const submitted = await apiRequest(`/api/boards/${aliasId}/posts`, {
      method: "POST",
      body: {
        author: "API attendee",
        authorId: `attendee-${suffix}`,
        text: "Submitted through the scoped board API",
      },
    });
    assert.equal(submitted.status, 201, "public submissions should write through the server-only identity");
    const post = submitted.json?.post;
    assert.ok(post?._id);

    const wrongTenantModeration = await apiRequest(`/api/boards/admin/posts/${encodeURIComponent(post._id)}/hidden`, {
      method: "POST",
      token: other.humanApiToken,
      body: { value: true },
    });
    assert.equal(wrongTenantModeration.status, 404, "another church's scoped API request should not find the post");

    const moderation = await apiRequest(`/api/boards/admin/posts/${encodeURIComponent(post._id)}/hidden`, {
      method: "POST",
      token: owner.humanApiToken,
      body: { value: true },
    });
    assert.equal(moderation.status, 200, "the owning church's full-access session should moderate its post");
    assert.equal(moderation.json?.post?.hidden, true);

    const hiddenPublicRead = await apiRequest(`/api/boards/${aliasId}/posts`);
    assert.equal(hiddenPublicRead.status, 200);
    assert.equal(hiddenPublicRead.json?.posts?.length, 0, "public reads should honor moderator-hidden state");
    const authorPublicRead = await apiRequest(`/api/boards/${aliasId}/posts?viewerAuthorId=${encodeURIComponent(`attendee-${suffix}`)}`);
    assert.equal(authorPublicRead.json?.posts?.length, 1, "the post author should still see their own hidden submission");

    const deleted = await apiRequest(`/api/boards/admin/aliases/${aliasId}`, {
      method: "DELETE",
      token: owner.humanApiToken,
    });
    assert.equal(deleted.status, 200, "actual admin routing should delete tenant board data before releasing its alias");
    assert.equal(deleted.json?.deletedAliasId, aliasId);
    assert.ok(deleted.json?.deletedCount >= 3, "deletion count should include the post, session, and alias rows");
    assert.equal((await apiRequest(`/api/boards/${aliasId}`)).status, 404);

    const recreated = await apiRequest("/api/boards/admin/aliases", {
      method: "POST",
      token: owner.humanApiToken,
      body: { aliasId, title: "Reused after confirmed deletion" },
    });
    assert.equal(recreated.status, 201, "an exact released reservation and alias tombstone should support safe reuse");
    const recreatedAlias = await apiRequest(`/api/boards/${aliasId}`);
    assert.equal(recreatedAlias.status, 200);
    const deletedAgain = await apiRequest(`/api/boards/admin/aliases/${aliasId}`, {
      method: "DELETE",
      token: owner.humanApiToken,
    });
    assert.equal(deletedAgain.status, 200);

    assert.ok(couchAuthorizationHeaders.length > 0, "board routes should make authenticated CouchDB requests");
    assert.ok(couchAuthorizationHeaders.every((header) => header === provisionerAuthorization), "every scoped board request should use only the provisioner identity");
    const databaseName = toWorshipSyncBoardsDbName(ownerDatabase);
    console.log("PASS actual board HTTP routes: creation, global alias reservation, public alias/posts reads, submission, moderation, tenant isolation, deletion, tombstone reuse, and provisioner-only CouchDB access");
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
