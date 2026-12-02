process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
process.env.FIREBASE_PROJECT_ID = "";
process.env.FIREBASE_CLIENT_EMAIL = "";
process.env.FIREBASE_PRIVATE_KEY = "";
process.env.RESEND_API_KEY = "";

import test from "node:test";
import assert from "node:assert/strict";
import {
  ensureWorshipSyncContentDatabase,
  provisionInitialOutlineDocuments,
} from "./couchContentDatabase.js";

const auth = await import("../authService.js");

const createResponse = () => ({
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
  set() {
    return this;
  },
});

test("church-create retry resumes the same CouchDB provision after a partial failure", async (t) => {
  if (auth.authRuntimeInfo.hasFirestore || auth.authRuntimeInfo.hasFirebaseAdmin) {
    t.skip("Church creation recovery tests use in-memory auth and storage only.");
    return;
  }

  const databases = new Set();
  const documentsByDatabase = new Map();
  const databaseNames = [];
  let failFirstRegistryWrite = true;
  let outlineWrites = 0;
  let registryWrites = 0;
  const request = async (options) => {
    const segments = new URL(options.url).pathname.split("/").filter(Boolean);
    const databaseName = decodeURIComponent(segments[0]);
    databaseNames.push(databaseName);
    if (segments.length === 1) {
      if (options.method === "PUT") {
        if (databases.has(databaseName)) return { status: 412, data: { error: "file_exists" } };
        databases.add(databaseName);
        documentsByDatabase.set(databaseName, new Map());
        return { status: 201, data: { ok: true } };
      }
      throw new Error("Unexpected database request");
    }

    const id = decodeURIComponent(segments[1]);
    const documents = documentsByDatabase.get(databaseName);
    if (options.method === "GET") {
      return documents.has(id)
        ? { status: 200, data: documents.get(id) }
        : { status: 404, data: { error: "not_found" } };
    }
    if (options.method !== "PUT") throw new Error("Unexpected document request");
    if (id === "ItemLists" && failFirstRegistryWrite) {
      failFirstRegistryWrite = false;
      throw new Error("temporary registry write failure");
    }
    if (id === "New Outline") outlineWrites += 1;
    if (id === "ItemLists") registryWrites += 1;
    documents.set(id, { ...options.data, _rev: "1-created" });
    return { status: 201, data: { ok: true } };
  };
  const couchOptions = {
    host: "db.example.invalid",
    user: "test-user",
    password: "test-password",
    request,
  };

  auth.setVerifyIdTokenForServerTests(async () => ({
    uid: "church-create-recovery-user",
    email: "create-recovery@example.invalid",
    name: "Recovery Admin",
  }));
  auth.setFirebaseAuthForServerTests({
    getUser: async (uid) => ({ uid, displayName: "Recovery Admin" }),
    updateUser: async () => {},
  });
  auth.setSendEmailForServerTests(async () => {});
  auth.setChurchContentDatabaseProvisionersForServerTests({
    ensureDatabase: (key) => ensureWorshipSyncContentDatabase(key, couchOptions),
    provisionInitialOutline: (key, options) => provisionInitialOutlineDocuments(key, {
      ...couchOptions,
      ...options,
    }),
  });
  t.after(() => {
    auth.setVerifyIdTokenForServerTests(null);
    auth.setFirebaseAuthForServerTests(null);
    auth.setSendEmailForServerTests(null);
    auth.setChurchContentDatabaseProvisionersForServerTests(null);
  });

  const body = {
    churchName: "Recovery Church",
    adminName: "Recovery Admin",
    idToken: "test-id-token",
    provisioningAttemptId: "00000000-0000-4000-8000-000000000001",
    deviceId: "recovery-device",
    userAgent: "server-test",
    platform: "test",
    deviceLabel: "Recovery device",
  };
  const callCreate = async () => {
    const response = createResponse();
    await auth.authHandlers.createChurchAccount({ body, headers: {}, ip: "church-create-retry-test" }, response);
    return response;
  };

  const failed = await callCreate();
  assert.equal(failed.statusCode, 500);
  assert.match(failed.payload.errorMessage, /temporary registry write failure/);
  assert.equal(outlineWrites, 1);
  assert.equal(registryWrites, 0);

  const recovered = await callCreate();
  assert.equal(recovered.statusCode, 200, JSON.stringify(recovered.payload));
  assert.equal(recovered.payload.success, true);
  assert.equal(outlineWrites, 1, "retry reuses the saved outline");
  assert.equal(registryWrites, 1, "retry finishes the missing registry write");

  assert.equal(new Set(databaseNames).size, 1, "all requests target one CouchDB database");
  assert.equal(databases.size, 1);
});
