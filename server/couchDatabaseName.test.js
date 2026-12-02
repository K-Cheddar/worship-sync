import assert from "node:assert/strict";
import test from "node:test";
import { toWorshipSyncBoardsDbName, toWorshipSyncContentDbName } from "./couchDatabaseName.js";

test("tenant board database names derive deterministically from the canonical content key", () => {
  assert.equal(toWorshipSyncBoardsDbName("Church-A"), "worship-sync-$boards-church-a");
  assert.equal(toWorshipSyncBoardsDbName("worship-sync-CHURCH-A"), "worship-sync-$boards-church-a");
  assert.notEqual(toWorshipSyncBoardsDbName("church-a"), toWorshipSyncBoardsDbName("church-b"));
  assert.throws(() => toWorshipSyncBoardsDbName("../other"), /Invalid/);
  assert.equal(toWorshipSyncContentDbName("Church-A"), "worship-sync-church-a");
});

test("content, shared Bible, legacy boards, and tenant board names occupy disjoint namespaces", () => {
  const contentKeys = ["boards-demo", "bibles-demo", "church-a"];
  const contentNames = contentKeys.map(toWorshipSyncContentDbName);
  const sharedNames = ["worship-sync-boards", "worship-sync-bibles"];
  const tenantBoardNames = contentKeys.map(toWorshipSyncBoardsDbName);

  assert.equal(toWorshipSyncContentDbName("boards-demo"), "worship-sync-boards-demo");
  assert.equal(toWorshipSyncContentDbName("bibles-demo"), "worship-sync-bibles-demo");
  assert.throws(() => toWorshipSyncContentDbName("boards"), /reserved/);
  assert.throws(() => toWorshipSyncContentDbName("bibles"), /reserved/);
  assert.throws(() => toWorshipSyncContentDbName("worship-sync-boards"), /reserved/);
  assert.throws(() => toWorshipSyncContentDbName("worship-sync-bibles"), /reserved/);

  const allNames = [...contentNames, ...sharedNames, ...tenantBoardNames];
  assert.equal(new Set(allNames).size, allNames.length);
  assert.ok(tenantBoardNames.every((name) => name.startsWith("worship-sync-$boards-")));
});
