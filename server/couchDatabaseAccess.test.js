import assert from "node:assert/strict";
import test from "node:test";
import { createCouchDatabasePathGuard } from "./couchDatabaseAccess.js";
import { toWorshipSyncContentDbName } from "./couchContentDatabase.js";

const runGuard = (url, database = "church-one") => {
  let nextCalled = false;
  const response = {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    send(payload) {
      this.payload = payload;
      return this;
    },
  };
  createCouchDatabasePathGuard(toWorshipSyncContentDbName)(
    { originalUrl: url, appSession: { database } },
    response,
    () => { nextCalled = true; },
  );
  return { response, nextCalled };
};

test("CouchDB bridge accepts only the active church's content database", () => {
  assert.equal(runGuard("/db/worship-sync-church-one/_changes").nextCalled, true);
  assert.equal(runGuard("/db/worship-sync-church-two/_changes").response.statusCode, 403);
  assert.equal(runGuard("/db/_all_dbs").response.statusCode, 403);
  assert.equal(runGuard("/db/worship-sync-church-one%2F..%2Fusers/_all_docs").response.statusCode, 403);
});
