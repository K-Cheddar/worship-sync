import assert from "node:assert/strict";
import test from "node:test";
import { createCouchDbCredentialsHandler, setNoStoreHeaders } from "./couchDbCredentialApi.js";

const createResponse = () => ({
  headers: {},
  statusCode: 200,
  body: null,
  setHeader(name, value) { this.headers[name] = value; },
  status(value) { this.statusCode = value; return this; },
  json(value) { this.body = value; return this; },
});

test("credentials response is uncached and returns only authorized database paths and the scoped token", async () => {
  const middlewareResponse = createResponse();
  setNoStoreHeaders({}, middlewareResponse, () => undefined);
  assert.equal(middlewareResponse.headers["Cache-Control"], "no-store");
  assert.equal(middlewareResponse.headers.Pragma, "no-cache");

  let ensuredDatabase;
  let ensuredBible = false;
  const handler = createCouchDbCredentialsHandler({
    resolveRequestBootstrap: async () => ({
      authenticated: true,
      sessionKind: "human",
      churchId: "church-a",
      churchStatus: "active",
      database: "church-a",
      role: "member",
      controllerAccess: "full",
      user: { uid: "user-a" },
    }),
    ensureDatabaseSecure: async (database) => { ensuredDatabase = database; },
    ensureBibleDatabaseSecure: async () => { ensuredBible = true; },
    issueCredential: () => ({
      database: "worship-sync-church-a",
      authorizedDatabases: ["worship-sync-church-a", "worship-sync-bibles"],
      token: "synthetic-test-token",
      expiresAt: "2030-01-01T00:00:00.000Z",
    }),
  });
  const response = createResponse();
  await handler({}, response);
  assert.equal(ensuredDatabase, "worship-sync-church-a");
  assert.equal(ensuredBible, true);
  assert.deepEqual(response.body, {
    database: "worship-sync-church-a",
    authorizedDatabases: ["worship-sync-church-a", "worship-sync-bibles"],
    token: "synthetic-test-token",
    expiresAt: "2030-01-01T00:00:00.000Z",
  });
});

test("credential handler refuses database mismatch and does not expose upstream details", async () => {
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args);
  try {
    const handler = createCouchDbCredentialsHandler({
      resolveRequestBootstrap: async () => ({
        authenticated: true,
        sessionKind: "human",
        churchId: "church-a",
        churchStatus: "active",
        database: "church-a",
        role: "member",
        controllerAccess: "full",
        user: { uid: "user-a" },
      }),
      ensureDatabaseSecure: async () => undefined,
      ensureBibleDatabaseSecure: async () => undefined,
      issueCredential: () => ({
        database: "worship-sync-church-b",
        authorizedDatabases: ["worship-sync-church-b", "worship-sync-bibles"],
        token: "never-return-this",
        expiresAt: "2030-01-01T00:00:00.000Z",
      }),
    });
    const response = createResponse();
    await handler({}, response);
    assert.equal(response.statusCode, 403);
    assert.equal(JSON.stringify(response.body).includes("never-return-this"), false);

    const failing = createCouchDbCredentialsHandler({
      resolveRequestBootstrap: async () => { throw Object.assign(new Error("private CouchDB error"), { statusCode: 502, cause: { token: "secret" } }); },
      ensureDatabaseSecure: async () => undefined,
      issueCredential: () => { throw new Error("unreachable"); },
    });
    const failureResponse = createResponse();
    await failing({}, failureResponse);
    assert.equal(failureResponse.statusCode, 502);
    assert.deepEqual(failureResponse.body, { error: "Scoped database synchronization is unavailable." });
    assert.equal(JSON.stringify(errors).includes("secret"), false);
  } finally {
    console.error = originalError;
  }
});

test("credential handler fails closed when database security provisioning is incomplete", async () => {
  let issued = false;
  const handler = createCouchDbCredentialsHandler({
    resolveRequestBootstrap: async () => ({
      authenticated: true,
      sessionKind: "human",
      churchId: "church-a",
      churchStatus: "active",
      database: "church-a",
      role: "member",
      controllerAccess: "full",
      user: { uid: "user-a" },
    }),
    ensureDatabaseSecure: async () => {
      throw Object.assign(new Error("validator is missing"), { statusCode: 503 });
    },
    ensureBibleDatabaseSecure: async () => undefined,
    issueCredential: () => {
      issued = true;
      return { database: "worship-sync-church-a", token: "should-not-exist", expiresAt: "2030-01-01T00:00:00.000Z" };
    },
  });
  const response = createResponse();
  const originalError = console.error;
  console.error = () => undefined;
  try {
    await handler({}, response);
  } finally {
    console.error = originalError;
  }
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.body, { error: "Scoped database synchronization is unavailable." });
  assert.equal(issued, false);
});

test("Bible security failure keeps a scoped church content credential available without Bible access", async () => {
  let issueOptions;
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args);
  try {
    const handler = createCouchDbCredentialsHandler({
      resolveRequestBootstrap: async () => ({
        authenticated: true,
        sessionKind: "human",
        churchId: "church-a",
        churchStatus: "active",
        database: "church-a",
        role: "member",
        controllerAccess: "full",
        user: { uid: "user-a" },
      }),
      ensureDatabaseSecure: async () => undefined,
      ensureBibleDatabaseSecure: async () => {
        throw Object.assign(new Error("Bible DB is not configured"), {
          statusCode: 503,
          securityInspection: { reason: "configuration-mismatch" },
        });
      },
      issueCredential: (options) => {
        issueOptions = options;
        return {
          database: "worship-sync-church-a",
          authorizedDatabases: ["worship-sync-church-a"],
          token: "content-only-test-token",
          expiresAt: "2030-01-01T00:00:00.000Z",
        };
      },
    });
    const response = createResponse();
    await handler({}, response);
    assert.equal(issueOptions.includeBibleDatabase, false);
    assert.deepEqual(response.body.authorizedDatabases, ["worship-sync-church-a"]);
    assert.equal(response.body.token, "content-only-test-token");
    assert.equal(warnings.length, 1);
  } finally {
    console.warn = originalWarn;
  }
});

test("requested board access is tenant-scoped and does not depend on Bible readiness", async () => {
  let issued;
  let ensuredBoard;
  const handler = createCouchDbCredentialsHandler({
    resolveRequestBootstrap: async () => ({
      authenticated: true,
      sessionKind: "human",
      churchId: "church-a",
      churchStatus: "active",
      database: "church-a",
      role: "member",
      controllerAccess: "full",
      user: { uid: "user-a" },
    }),
    ensureDatabaseSecure: async () => undefined,
    ensureBibleDatabaseSecure: async () => { throw Object.assign(new Error("not ready"), { statusCode: 503 }); },
    ensureBoardDatabaseSecure: async (database) => { ensuredBoard = database; },
    issueCredential: (options) => {
      issued = options;
      return {
        database: "worship-sync-church-a",
        authorizedDatabases: ["worship-sync-church-a", "worship-sync-$boards-church-a"],
        token: "tenant-board-token",
        expiresAt: "2030-01-01T00:00:00.000Z",
      };
    },
  });
  const response = createResponse();
  await handler({ query: { includeBoardDatabase: "true" } }, response);
  assert.equal(ensuredBoard, "worship-sync-church-a");
  assert.equal(issued.includeBoardDatabase, true);
  assert.equal(issued.includeBibleDatabase, false);
  assert.deepEqual(response.body.authorizedDatabases, ["worship-sync-church-a", "worship-sync-$boards-church-a"]);
});

test("an unauthorized direct board credential request is rejected before board provisioning", async () => {
  let ensuredBoard = false;
  let issued = false;
  const handler = createCouchDbCredentialsHandler({
    resolveRequestBootstrap: async () => ({
      authenticated: true,
      sessionKind: "human",
      churchId: "church-a",
      churchStatus: "active",
      database: "church-a",
      role: "member",
      controllerAccess: "view",
      user: { uid: "user-a" },
    }),
    ensureDatabaseSecure: async () => undefined,
    ensureBibleDatabaseSecure: async () => undefined,
    ensureBoardDatabaseSecure: async () => { ensuredBoard = true; },
    issueCredential: () => { issued = true; throw new Error("must not issue"); },
  });
  const response = createResponse();
  await handler({ query: { includeBoardDatabase: "true" } }, response);
  assert.equal(response.statusCode, 403);
  assert.deepEqual(response.body, {
    error: "Board synchronization is not available for this session.",
  });
  assert.equal(ensuredBoard, false);
  assert.equal(issued, false);
});

test("board authorization failure does not prevent content and Bible credentials", async () => {
  let issued;
  const handler = createCouchDbCredentialsHandler({
    resolveRequestBootstrap: async () => ({
      authenticated: true,
      sessionKind: "human",
      churchId: "church-a",
      churchStatus: "active",
      database: "church-a",
      role: "member",
      controllerAccess: "full",
      user: { uid: "user-a" },
    }),
    ensureDatabaseSecure: async () => undefined,
    ensureBibleDatabaseSecure: async () => undefined,
    ensureBoardDatabaseSecure: async () => { throw Object.assign(new Error("board not ready"), { statusCode: 503 }); },
    issueCredential: (options) => {
      issued = options;
      return {
        database: "worship-sync-church-a",
        authorizedDatabases: ["worship-sync-church-a", "worship-sync-bibles"],
        token: "content-and-bible-token",
        expiresAt: "2030-01-01T00:00:00.000Z",
      };
    },
  });
  const response = createResponse();
  const originalWarn = console.warn;
  console.warn = () => undefined;
  try { await handler({ query: { includeBoardDatabase: "true" } }, response); }
  finally { console.warn = originalWarn; }
  assert.equal(issued.includeBoardDatabase, false);
  assert.equal(issued.includeBibleDatabase, true);
  assert.deepEqual(response.body.authorizedDatabases, ["worship-sync-church-a", "worship-sync-bibles"]);
});

test("credential handler rejects paths outside the server-authorized content and Bible databases", async () => {
  const handler = createCouchDbCredentialsHandler({
    resolveRequestBootstrap: async () => ({
      authenticated: true,
      sessionKind: "human",
      churchId: "church-a",
      churchStatus: "active",
      database: "church-a",
      role: "member",
      controllerAccess: "full",
      user: { uid: "user-a" },
    }),
    ensureDatabaseSecure: async () => undefined,
    ensureBibleDatabaseSecure: async () => undefined,
    issueCredential: () => ({
      database: "worship-sync-church-a",
      authorizedDatabases: ["worship-sync-church-a", "worship-sync-boards"],
      token: "must-not-be-returned",
      expiresAt: "2030-01-01T00:00:00.000Z",
    }),
  });
  const response = createResponse();
  await handler({}, response);
  assert.equal(response.statusCode, 403);
  assert.equal(JSON.stringify(response.body).includes("must-not-be-returned"), false);
});
