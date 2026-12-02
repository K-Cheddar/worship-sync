import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyBoardMigrationInventory,
  getBoardMigrationBatchSize,
  getTenantBoardMigrationDestination,
  isBoardMigrationProductionTarget,
  replicateBoardDocumentIds,
  verifyBoardDocumentIdentities,
} from "./boardMigration.js";

const alias = {
  _id: "alias:sunday",
  docType: "board-alias",
  aliasId: "sunday",
  database: "Church-A",
  currentBoardId: "board-current",
  history: ["board-history"],
};
const currentBoard = {
  _id: "board:board-current",
  docType: "board",
  id: "board-current",
  aliasId: "sunday",
  database: "Church-A",
};
const historicalBoard = {
  _id: "board:board-history",
  docType: "board",
  id: "board-history",
  aliasId: "sunday",
  database: "Church-A",
  archived: true,
};
const post = {
  _id: "post:board-current:post-a",
  docType: "board-post",
  id: "post-a",
  aliasId: "sunday",
  boardId: "board-current",
  database: "Church-A",
  moderated: true,
  _attachments: { image: { digest: "md5-synthetic" } },
  _conflicts: ["2-conflict"],
};

test("inventory groups representative board relationships and attached/conflicted post docs by tenant", () => {
  const inventory = classifyBoardMigrationInventory({
    documents: [post, currentBoard, alias, historicalBoard],
    tombstones: [{ id: "post:board-history:deleted-post" }],
    conflictDocsById: new Map([[post._id, [{ ...post, _rev: "2-conflict" }]]]),
  });
  assert.deepEqual(inventory.report.churches, ["church-a"]);
  assert.equal(inventory.report.tenantDocumentCounts["church-a"], 5);
  assert.equal(inventory.report.conflictDocumentCount, 1);
  assert.equal(inventory.report.attachmentCount, 1);
  assert.deepEqual(inventory.report.aliases, [{ aliasId: "sunday", database: "Church-A", databaseKey: "church-a" }]);
  assert.deepEqual(inventory.report.ambiguousDocuments, []);
  assert.deepEqual(inventory.groups.get("church-a"), [
    "alias:sunday",
    "board:board-current",
    "board:board-history",
    "post:board-current:post-a",
    "post:board-history:deleted-post",
  ]);
});

test("inventory refuses to guess ownership for tombstones without a board relationship", () => {
  const inventory = classifyBoardMigrationInventory({ documents: [alias], tombstones: [{ id: "post:forgotten-board:gone" }] });
  assert.deepEqual(inventory.report.ambiguousDocuments, [
    { id: "post:forgotten-board:gone", reason: "tombstone-has-no-safe-tenant-owner" },
  ]);
  assert.equal(inventory.groups.get("church-a").includes("post:forgotten-board:gone"), false);
});

test("inventory rejects conflicting revision ownership and permits explicit resolution", () => {
  const withoutOverride = classifyBoardMigrationInventory({
    documents: [alias],
    conflictDocsById: new Map([[alias._id, [{ ...alias, database: "Church-B", _rev: "2-conflict" }]]]),
  });
  assert.ok(withoutOverride.report.ambiguousDocuments.some((item) => item.id === alias._id));
  const resolved = classifyBoardMigrationInventory({
    documents: [alias],
    conflictDocsById: new Map([[alias._id, [{ ...alias, database: "Church-B", _rev: "2-conflict" }]]]),
    ownershipOverrides: { [alias._id]: "church-a" },
  });
  assert.deepEqual(resolved.report.ambiguousDocuments, []);
  assert.deepEqual(resolved.groups.get("church-a"), ["alias:sunday"]);
});

test("migration destination and bounded batch sizes are deterministic", async () => {
  assert.equal(getTenantBoardMigrationDestination("Church-A"), "worship-sync-boards-church-a");
  assert.throws(() => getBoardMigrationBatchSize(0), /1 through 500/);
  const batches = [];
  const result = await replicateBoardDocumentIds({
    request: async (_method, path, body) => {
      batches.push({ path, body });
      return { ok: true, history: [] };
    },
    targetDatabase: "worship-sync-boards-church-a",
    documentIds: ["alias:sunday", "board:b", "post:b:p"],
    batchSize: 2,
  });
  assert.deepEqual(result.map((item) => item.documentCount), [2, 1]);
  assert.deepEqual(batches.map((batch) => batch.body.doc_ids), [["alias:sunday", "board:b"], ["post:b:p"]]);
  assert.ok(batches.every((batch) => batch.path === "_replicate" && batch.body.source === "worship-sync-boards"));
  assert.ok(batches.every((batch) => batch.body.create_target === false));
});

test("production migration confirmation detects explicit modes and configured production hosts", () => {
  assert.equal(isBoardMigrationProductionTarget({ nodeEnv: "production" }), true);
  assert.equal(isBoardMigrationProductionTarget({ migrationTarget: "production" }), true);
  assert.equal(isBoardMigrationProductionTarget({
    migrationUrl: "https://boards.example.test:6984",
    productionHost: "boards.example.test",
  }), true);
  assert.equal(isBoardMigrationProductionTarget({
    migrationUrl: "https://staging.example.test",
    productionHost: "boards.example.test",
  }), false);
});

test("verification checks revision leaves, deletion state, and attachment digests without logging content", async () => {
  const document = {
    _id: "post:board-current:post-a",
    _rev: "3-leaf",
    _revisions: { start: 3, ids: ["leaf", "parent", "root"] },
    _attachments: { image: { digest: "md5-synthetic", data: "not-compared" } },
    _deleted: true,
    text: "private post text must not be included in a report",
  };
  const results = await verifyBoardDocumentIdentities({
    documentIds: [document._id],
    fetchSourceLeaves: async () => [document],
    fetchTargetLeaves: async () => [{ ...document, text: "different content is intentionally not in the summary" }],
  });
  assert.deepEqual(results, [{ id: document._id, matches: true, sourceRevisions: 1, targetRevisions: 1 }]);
  const mismatch = await verifyBoardDocumentIdentities({
    documentIds: [document._id],
    fetchSourceLeaves: async () => [document],
    fetchTargetLeaves: async () => [{ ...document, _attachments: { image: { digest: "md5-changed" } } }],
  });
  assert.equal(mismatch[0].matches, false);
});
