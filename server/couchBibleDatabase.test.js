import assert from "node:assert/strict";
import test from "node:test";
import {
  applyWorshipSyncBibleDatabaseSecurity,
  BIBLE_DATABASE_NAME,
  BIBLE_READER_ROLE,
  ensureWorshipSyncBibleDatabaseSecure,
  inspectWorshipSyncBibleDatabaseSecurity,
} from "./couchBibleDatabase.js";
import { createCouchBibleValidatorDesignDoc } from "./couchBibleValidator.js";

const provisionerOptions = (request) => ({
  baseUrl: "http://127.0.0.1:5984",
  user: "synthetic-provisioner",
  password: "synthetic-test-secret",
  request,
});

test("Bible security backfill locks the DB, installs the validator, grants only the reader role, and verifies", async () => {
  const calls = [];
  let security = { admins: { names: [], roles: ["_admin"] }, members: { names: [], roles: [] } };
  let validator = null;
  const request = async (options) => {
    calls.push(options);
    if (options.method === "GET" && options.url.endsWith("/_security")) return { status: 200, data: security };
    if (options.method === "GET" && options.url.endsWith("/_design/worshipsync_bible_security")) {
      return validator ? { status: 200, data: validator } : { status: 404 };
    }
    if (options.method === "PUT" && options.url.endsWith("/_security")) {
      security = options.data;
      return { status: 200 };
    }
    if (options.method === "PUT" && options.url.endsWith("/_design/worshipsync_bible_security")) {
      validator = options.data;
      return { status: 201 };
    }
    throw new Error(`Unexpected test request: ${options.method} ${options.url}`);
  };

  const result = await applyWorshipSyncBibleDatabaseSecurity(provisionerOptions(request));
  assert.deepEqual(result, { dbName: BIBLE_DATABASE_NAME, memberRole: BIBLE_READER_ROLE, changed: true });
  assert.deepEqual(security, {
    admins: { names: [], roles: ["_admin"] },
    members: { names: [], roles: [BIBLE_READER_ROLE] },
  });
  assert.equal(validator.validate_doc_update, createCouchBibleValidatorDesignDoc().validate_doc_update);
  const writes = calls
    .filter(({ method }) => method === "PUT")
    .map(({ url, data }) => url.endsWith("/_security")
      ? data.members.roles[0] === "ws:bible:provisioning-lock" ? "lock" : "grant"
      : "validator");
  assert.deepEqual(writes, ["lock", "validator", "grant"]);
  assert.ok(calls.every(({ url }) => url.startsWith(`http://127.0.0.1:5984/${BIBLE_DATABASE_NAME}`)));
});

test("Bible security provisioning is idempotent and credential readiness is read-only", async () => {
  const security = {
    admins: { names: [], roles: ["_admin"] },
    members: { names: [], roles: [BIBLE_READER_ROLE] },
  };
  const validator = createCouchBibleValidatorDesignDoc();
  const calls = [];
  const request = async (options) => {
    calls.push(options);
    return options.url.endsWith("/_security")
      ? { status: 200, data: security }
      : { status: 200, data: validator };
  };
  const result = await applyWorshipSyncBibleDatabaseSecurity(provisionerOptions(request));
  assert.deepEqual(result, { dbName: BIBLE_DATABASE_NAME, memberRole: BIBLE_READER_ROLE, changed: false });
  assert.ok(calls.every(({ method }) => method === "GET"));
  const ready = await ensureWorshipSyncBibleDatabaseSecure(provisionerOptions(async (options) =>
    options.url.endsWith("/_security")
      ? { status: 200, data: security }
      : { status: 200, data: validator },
  ));
  assert.equal(ready.secured, true);
});

test("Bible credentials fail closed for missing or unprovisioned databases", async () => {
  const options = provisionerOptions(async () => ({ status: 404 }));
  const missing = await inspectWorshipSyncBibleDatabaseSecurity(options);
  assert.equal(missing.exists, false);
  assert.equal(missing.dbName, BIBLE_DATABASE_NAME);
  await assert.rejects(ensureWorshipSyncBibleDatabaseSecure(options), /approved security provisioning step/);
  await assert.rejects(applyWorshipSyncBibleDatabaseSecurity(options), /will not create or migrate/);
});
