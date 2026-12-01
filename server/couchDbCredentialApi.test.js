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

test("credentials response is uncached and returns only the scoped token tuple", async () => {
  const middlewareResponse = createResponse();
  setNoStoreHeaders({}, middlewareResponse, () => undefined);
  assert.equal(middlewareResponse.headers["Cache-Control"], "no-store");
  assert.equal(middlewareResponse.headers.Pragma, "no-cache");

  let ensuredDatabase;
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
    issueCredential: () => ({ database: "worship-sync-church-a", token: "synthetic-test-token", expiresAt: "2030-01-01T00:00:00.000Z" }),
  });
  const response = createResponse();
  await handler({}, response);
  assert.equal(ensuredDatabase, "worship-sync-church-a");
  assert.deepEqual(response.body, {
    database: "worship-sync-church-a",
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
      issueCredential: () => ({ database: "worship-sync-church-b", token: "never-return-this", expiresAt: "2030-01-01T00:00:00.000Z" }),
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
    assert.deepEqual(failureResponse.body, { error: "Scoped content synchronization is unavailable." });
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
  assert.deepEqual(response.body, { error: "Scoped content synchronization is unavailable." });
  assert.equal(issued, false);
});
