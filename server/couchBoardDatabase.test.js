import assert from "node:assert/strict";
import test from "node:test";
import {
  applyWorshipSyncBoardDatabaseSecurity,
  ensureNewWorshipSyncBoardDatabaseSecure,
  ensureWorshipSyncBoardDatabaseSecure,
  inspectWorshipSyncBoardDatabaseSecurity,
} from "./couchBoardDatabase.js";
import { getCouchDbBoardRole } from "./couchDbJwt.js";
import { createCouchBoardValidatorDesignDoc } from "./couchBoardValidator.js";

const makeCouch = ({ exists = true, secured = false } = {}) => {
  const databaseName = "worship-sync-$boards-church-a";
  let security = secured
    ? { admins: { names: [], roles: ["_admin"] }, members: { names: [], roles: [getCouchDbBoardRole("church-a").reader] } }
    : { admins: { names: [], roles: ["_admin"] }, members: { names: [], roles: ["ws:boards:provisioning-lock"] } };
  let validator = secured ? createCouchBoardValidatorDesignDoc("church-a") : null;
  const calls = [];
  const request = async (options) => {
    calls.push(options);
    if (options.url.endsWith("/_node/_local/_config/couchdb/default_security")) return { status: 200, data: "admin_only" };
    if (options.method === "HEAD") return { status: exists ? 200 : 404 };
    if (options.url.endsWith("/_security")) {
      if (options.method === "GET") return { status: exists ? 200 : 404, data: security };
      security = options.data;
      return { status: 200 };
    }
    if (options.url.endsWith("/_design/worshipsync_board_security")) {
      if (options.method === "GET") return validator ? { status: 200, data: validator } : { status: 404 };
      validator = options.data;
      return { status: 201 };
    }
    if (options.method === "PUT" && options.url.endsWith(`/${encodeURIComponent(databaseName)}`)) {
      exists = true;
      return { status: 201 };
    }
    throw new Error(`Unexpected request ${options.method} ${options.url}`);
  };
  return { request, calls, getSecurity: () => security };
};

const optionsFor = (request) => ({ baseUrl: "http://127.0.0.1:5984", user: "test", password: "test", request });

test("new tenant board database is restricted before tenant reader access is granted", async () => {
  const couch = makeCouch({ exists: false });
  const result = await ensureNewWorshipSyncBoardDatabaseSecure("church-a", optionsFor(couch.request));
  assert.equal(result.dbName, "worship-sync-$boards-church-a");
  assert.equal(result.created, true);
  assert.equal(result.secured, true);
  assert.deepEqual(couch.getSecurity().members.roles, [getCouchDbBoardRole("church-a").reader]);
  const lockIndex = couch.calls.findIndex((call) => call.method === "PUT" && call.url.endsWith("/_security"));
  const validatorIndex = couch.calls.findIndex((call) => call.method === "PUT" && call.url.endsWith("/_design/worshipsync_board_security"));
  const grantIndex = couch.calls.findLastIndex((call) => call.method === "PUT" && call.url.endsWith("/_security"));
  assert.ok(lockIndex < validatorIndex && validatorIndex < grantIndex);
  assert.ok(couch.calls.some((call) => call.url.endsWith("/_node/_local/_config/couchdb/default_security")));
});

test("existing tenant database inspection is read-only and fails closed until secured", async () => {
  const couch = makeCouch();
  const inspection = await inspectWorshipSyncBoardDatabaseSecurity("church-a", optionsFor(couch.request));
  assert.equal(inspection.exists, true);
  assert.equal(inspection.secured, false);
  assert.ok(couch.calls.every((call) => call.method === "HEAD" || call.method === "GET"));
  await assert.rejects(ensureWorshipSyncBoardDatabaseSecure("church-a", optionsFor(couch.request)), /not provisioned/);
});

test("board security backfill applies an explicit read-only membership role", async () => {
  const couch = makeCouch();
  const result = await applyWorshipSyncBoardDatabaseSecurity("church-a", optionsFor(couch.request));
  assert.equal(result.changed, true);
  assert.equal((await inspectWorshipSyncBoardDatabaseSecurity("church-a", optionsFor(couch.request))).secured, true);
});
