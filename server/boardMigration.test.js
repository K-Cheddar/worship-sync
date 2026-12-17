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
  _rev: "2-current",
  _revisions: { start: 2, ids: ["current", "shared-parent"] },
  _conflicts: ["2-competing"],
  docType: "board-post",
  id: "post-a",
  aliasId: "sunday",
  boardId: "board-current",
  database: "Church-A",
  moderated: true,
  _attachments: { image: { digest: "md5-synthetic" } },
};
const competingPost = {
  ...post,
  _rev: "2-competing",
  _revisions: { start: 2, ids: ["competing", "shared-parent"] },
  text: "a competing live branch",
};
const validDocuments = [post, currentBoard, alias, historicalBoard];
const validLeaves = new Map([[post._id, [post, competingPost]]]);

test("inventory validates revision leaves and groups board relationships regardless of document order", () => {
  const inventory = classifyBoardMigrationInventory({
    documents: [post, currentBoard, historicalBoard, alias],
    tombstones: [{ id: "post:board-history:deleted-post" }],
    conflictDocsById: validLeaves,
  });

  assert.deepEqual(inventory.report.churches, ["church-a"]);
  assert.equal(inventory.report.tenantDocumentCounts["church-a"], 5);
  assert.equal(inventory.report.conflictDocumentCount, 1);
  assert.equal(inventory.report.attachmentCount, 1);
  assert.deepEqual(inventory.report.aliases, [{ aliasId: "sunday", database: "church-a", databaseKey: "church-a" }]);
  assert.deepEqual(inventory.report.ambiguousDocuments, []);
  assert.deepEqual(inventory.report.unverifiableOwnership, []);
  assert.deepEqual(inventory.report.orphanedDocuments, []);
  assert.deepEqual(inventory.groups.get("church-a"), [
    "alias:sunday",
    "board:board-current",
    "board:board-history",
    "post:board-current:post-a",
    "post:board-history:deleted-post",
  ]);
});

test("retired lifecycle markers are inventoried as technical markers, never active aliases", () => {
  const marker = {
    _id: "alias:sunday",
    _rev: "4-retired",
    type: "alias-lifecycle",
    docType: "board-alias-lifecycle",
    lifecycleState: "retired",
    database: "Church-A",
    retirementId: "delete-op",
  };
  const inventory = classifyBoardMigrationInventory({ documents: [marker] });

  assert.deepEqual(inventory.report.aliases, []);
  assert.deepEqual(inventory.report.lifecycleMarkers, [{
    id: "alias:sunday", database: "church-a", state: "retired",
  }]);
  assert.deepEqual(inventory.groups.get("church-a"), ["alias:sunday"]);
  assert.deepEqual(inventory.report.unknownDocuments, []);
  assert.deepEqual(inventory.report.malformedOwnership, []);
});

test("inventory refuses to guess an unlinked tombstone owner", () => {
  const inventory = classifyBoardMigrationInventory({
    documents: validDocuments,
    conflictDocsById: validLeaves,
    tombstones: [{ id: "post:forgotten-board:gone" }],
  });

  assert.ok(inventory.report.ambiguousDocuments.some((item) => item.id === "post:forgotten-board:gone"));
  assert.equal(inventory.groups.get("church-a").includes("post:forgotten-board:gone"), false);
});

test("cross-tenant live conflict branches cannot be overridden into one tenant", () => {
  const otherTenantLeaf = {
    ...competingPost,
    database: "Church-B",
  };
  const inventory = classifyBoardMigrationInventory({
    documents: validDocuments,
    conflictDocsById: new Map([[post._id, [post, otherTenantLeaf]]]),
    ownershipOverrides: { [post._id]: "church-a" },
  });

  assert.ok(inventory.report.ambiguousDocuments.some((item) => item.id === post._id));
  assert.equal(inventory.groups.get("church-a").includes(post._id), false);
  assert.deepEqual(inventory.report.ownershipOverridesUsed, []);
});

test("malformed live ownership is reported and an override must agree with verified relationships", () => {
  const missingOwnerPost = { ...post, database: undefined, _conflicts: [] };
  const inventoryWithoutOverride = classifyBoardMigrationInventory({
    documents: [missingOwnerPost, alias, currentBoard, historicalBoard],
  });
  assert.ok(inventoryWithoutOverride.report.unverifiableOwnership.some((item) => item.id === post._id));
  assert.equal(inventoryWithoutOverride.groups.get("church-a").includes(post._id), false);

  const wrongOverride = classifyBoardMigrationInventory({
    documents: [missingOwnerPost, alias, currentBoard, historicalBoard],
    ownershipOverrides: { [post._id]: "church-b" },
  });
  assert.ok(wrongOverride.report.ambiguousDocuments.some((item) => item.id === post._id));
  assert.equal(wrongOverride.groups.get("church-b"), undefined);

  const reviewedOverride = classifyBoardMigrationInventory({
    documents: [missingOwnerPost, alias, currentBoard, historicalBoard],
    ownershipOverrides: { [post._id]: "church-a" },
  });
  assert.ok(reviewedOverride.groups.get("church-a").includes(post._id));
  assert.deepEqual(reviewedOverride.report.unverifiableOwnership, []);
  assert.deepEqual(reviewedOverride.report.ownershipOverridesUsed, [{ id: post._id, database: "church-a" }]);
});

test("board and alias ownership conflicts are found when posts precede their relationships", () => {
  const crossTenantBoard = { ...currentBoard, database: "Church-B" };
  const inventory = classifyBoardMigrationInventory({
    documents: [post, crossTenantBoard, historicalBoard, alias],
  });

  assert.ok(inventory.report.ambiguousDocuments.some((item) => item.id === currentBoard._id));
  assert.ok(inventory.report.ambiguousDocuments.some((item) => item.id === post._id));
  assert.equal(inventory.groups.get("church-a").includes(currentBoard._id), false);
  assert.equal(inventory.groups.get("church-a").includes(post._id), false);
});

test("a tombstone is ambiguous when its board relationship has cross-tenant leaves", () => {
  const otherBoardLeaf = { ...currentBoard, database: "Church-B", _rev: "2-other-owner" };
  const inventory = classifyBoardMigrationInventory({
    documents: [alias, currentBoard, historicalBoard],
    conflictDocsById: new Map([[currentBoard._id, [currentBoard, otherBoardLeaf]]]),
    tombstones: [{ id: "post:board-current:deleted-post" }],
  });

  assert.ok(inventory.report.ambiguousDocuments.some((item) => item.id === "post:board-current:deleted-post"));
  assert.equal(inventory.groups.get("church-a").includes("post:board-current:deleted-post"), false);
});

test("a deleted conflict leaf without a verified owner relationship is not assigned", () => {
  const livePost = { ...post, _conflicts: ["3-deleted"] };
  const deletedLeaf = {
    _id: post._id,
    _rev: "3-deleted",
    _deleted: true,
    _revisions: { start: 3, ids: ["deleted", "current", "shared-parent"] },
  };
  const inventory = classifyBoardMigrationInventory({
    documents: [livePost],
    conflictDocsById: new Map([[post._id, [livePost, deletedLeaf]]]),
  });

  assert.ok(inventory.report.unverifiableOwnership.some((item) =>
    item.id === post._id && item.reason === "deleted-revision-owner-is-not-verified-by-relationship"));
  assert.equal(inventory.groups.get("church-a"), undefined);
});

test("migration destination and bounded batch sizes are deterministic and rerunnable", async () => {
  assert.equal(getTenantBoardMigrationDestination("Church-A"), "worship-sync-$boards-church-a");
  assert.throws(() => getBoardMigrationBatchSize(0), /1 through 500/);
  const source = new Map([
    ["alias:sunday", [{ _id: "alias:sunday", _rev: "1-alias", _revisions: { start: 1, ids: ["alias"] } }]],
    ["board:b", [{ _id: "board:b", _rev: "2-board", _revisions: { start: 2, ids: ["board", "root"] } }]],
    ["post:b:p", [{ _id: "post:b:p", _rev: "3-post", _revisions: { start: 3, ids: ["post", "board", "root"] } }]],
  ]);
  const target = new Map();
  const writeCalls = [];
  const options = {
    readSourceLeaves: async (id) => structuredClone(source.get(id) || []),
    readTargetLeaves: async (id) => structuredClone(target.get(id) || []),
    writeTargetLeaves: async (documents) => {
      writeCalls.push(documents.map((doc) => doc._id));
      for (const document of documents) {
        const existing = target.get(document._id) || [];
        if (!existing.some((leaf) => leaf._rev === document._rev)) {
          target.set(document._id, [...existing, structuredClone(document)]);
        }
      }
      return [];
    },
    targetDatabase: "worship-sync-$boards-church-a",
    documentIds: ["alias:sunday", "board:b", "post:b:p"],
    batchSize: 2,
  };
  assert.deepEqual((await replicateBoardDocumentIds(options)).map((item) => item.documentCount), [2, 1]);
  assert.deepEqual((await replicateBoardDocumentIds(options)).map((item) => item.documentCount), [2, 1]);
  assert.equal(writeCalls.length, 4);
  assert.equal(writeCalls[0].length, 2);
  assert.equal(writeCalls[0][0], "alias:sunday");
  assert.equal(writeCalls[0][1], "board:b");
  assert.equal(writeCalls[2][0], "alias:sunday", "a safe rerun should re-submit the source revision set for verification");
  await assert.rejects(() => replicateBoardDocumentIds({ ...options, targetDatabase: "worship-sync-boards-church-a" }), /not a tenant board database/);

  await assert.rejects(() => replicateBoardDocumentIds({
    ...options,
    documentIds: ["missing-document"],
  }), /complete source revision history/);
  await assert.rejects(() => replicateBoardDocumentIds({
    ...options,
    documentIds: ["alias:sunday"],
    writeTargetLeaves: async () => [{ id: "alias:sunday", error: "forbidden" }],
    readTargetLeaves: async () => [],
  }), /readback did not match.*write errors/);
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

test("verification detects revision, deletion, and attachment mismatches without logging content", async () => {
  const document = {
    _id: "post:board-current:post-a",
    _rev: "3-leaf",
    _revisions: { start: 3, ids: ["leaf", "parent", "root"] },
    _attachments: { image: { digest: "md5-synthetic", data: "not-compared" } },
    _deleted: true,
    text: "private post text must not be included in a report",
  };
  const verify = (target) => verifyBoardDocumentIdentities({
    documentIds: [document._id],
    fetchSourceLeaves: async () => [document],
    fetchTargetLeaves: async () => target,
  });

  assert.deepEqual(await verify([{ ...document, text: "different private content" }]), [
    { id: document._id, matches: true, sourceRevisions: 1, targetRevisions: 1 },
  ]);
  assert.equal((await verify([{ ...document, _attachments: { image: { digest: "md5-changed" } } }]))[0].matches, false);
  assert.equal((await verify([{ ...document, _deleted: false }]))[0].matches, false);
  assert.equal((await verify([{ ...document, _revisions: { start: 3, ids: ["leaf", "other-parent", "root"] } }]))[0].matches, false);
  assert.equal((await verify([]))[0].matches, false);
  assert.equal((await verify([{ ...document, _revisions: undefined }]))[0].matches, false);
});
