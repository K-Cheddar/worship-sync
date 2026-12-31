import assert from "node:assert/strict";
import test from "node:test";
import {
  filterBoardDocumentsForGeneration,
  inspectBoardBulkDeleteResults,
} from "./boardBulkDelete.js";

test("stale board cleanup selects only the board generation named by the request", () => {
  const documents = [
    { _id: "board:old", type: "board", id: "old" },
    { _id: "post:old:1", type: "post", boardId: "old" },
    { _id: "board:new", type: "board", id: "new" },
    { _id: "post:new:1", type: "post", boardId: "new" },
  ];

  assert.deepEqual(
    filterBoardDocumentsForGeneration(documents, "old"),
    documents.slice(0, 2),
  );
  assert.deepEqual(filterBoardDocumentsForGeneration(documents, ""), []);
});

test("bulk board deletion reports confirmed rows and partial failures by document", () => {
  const result = inspectBoardBulkDeleteResults(
    [{ _id: "post:board-a:1" }, { _id: "post:board-a:2" }, { _id: "alias:sunday" }],
    [
      { ok: true, id: "post:board-a:1", rev: "2-deleted" },
      { id: "post:board-a:2", error: "conflict", reason: "Document update conflict." },
    ],
  );

  assert.equal(result.requestedCount, 3);
  assert.equal(result.deletedCount, 1);
  assert.equal(result.failedCount, 2);
  assert.deepEqual(result.deletedDocumentIds, ["post:board-a:1"]);
  assert.deepEqual(result.failures.map(({ id }) => id), ["post:board-a:2", "alias:sunday"]);
  assert.equal(result.failures[1].error, "not_confirmed");
});

test("empty bulk deletion succeeds without fabricating deleted rows", () => {
  assert.deepEqual(inspectBoardBulkDeleteResults([], []), {
    requestedCount: 0,
    deletedCount: 0,
    deletedDocumentIds: [],
    failedCount: 0,
    failures: [],
  });
});
