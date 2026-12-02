import assert from "node:assert/strict";
import test from "node:test";
import { toWorshipSyncBoardsDbName, toWorshipSyncContentDbName } from "./couchDatabaseName.js";

test("tenant board database names derive deterministically from the canonical content key", () => {
  assert.equal(toWorshipSyncBoardsDbName("Church-A"), "worship-sync-boards-church-a");
  assert.equal(toWorshipSyncBoardsDbName("worship-sync-CHURCH-A"), "worship-sync-boards-church-a");
  assert.notEqual(toWorshipSyncBoardsDbName("church-a"), toWorshipSyncBoardsDbName("church-b"));
  assert.throws(() => toWorshipSyncBoardsDbName("../other"), /Invalid/);
  assert.equal(toWorshipSyncContentDbName("Church-A"), "worship-sync-church-a");
});
