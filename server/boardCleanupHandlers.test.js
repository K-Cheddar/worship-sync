import assert from "node:assert/strict";
import test from "node:test";
import { createBoardAliasRegistry, BOARD_ALIAS_REGISTRY_COLLECTION } from "./boardAliasRegistry.js";
import { createBoardCleanupHandlers } from "./boardCleanupHandlers.js";
import { inspectBoardBulkDeleteResults } from "./boardBulkDelete.js";
import { getAliasDocId, getBoardPostRange } from "./boardService.js";
import { isBoardAliasReservationForGeneration } from "./boardRouting.js";

const makeResponse = () => ({
  statusCode: 200,
  payload: null,
  status(code) { this.statusCode = code; return this; },
  json(payload) { this.payload = payload; return this; },
});

const callHandler = async (handler, aliasId, body = {}) => {
  const response = makeResponse();
  await handler({ params: { aliasId }, body }, response);
  return response;
};

const createMemoryBoardServer = ({ aliasId = "sunday", database = "church-a", boardId = "board-a" } = {}) => {
  const documents = new Map();
  const registryDocuments = new Map();
  const registry = createBoardAliasRegistry({
    getDoc: async (collection, id) => {
      assert.equal(collection, BOARD_ALIAS_REGISTRY_COLLECTION);
      return registryDocuments.has(id) ? structuredClone(registryDocuments.get(id)) : null;
    },
    setDoc: async (_collection, id, document) => registryDocuments.set(id, structuredClone(document)),
    deleteDoc: async (_collection, id) => registryDocuments.delete(id),
    id: (() => { let sequence = 0; return () => `reservation-${++sequence}`; })(),
  });
  let beforeBulkDelete;
  let beforeBulkDeleteUsed = false;
  const bulkDeleteCalls = [];
  const failNextDeleteIds = new Set();

  const add = (document) => documents.set(document._id, structuredClone(document));
  const aliasDocument = (currentBoardId = boardId, revision = "1-alias") => ({
    _id: getAliasDocId(aliasId),
    _rev: revision,
    type: "alias",
    aliasId,
    database,
    currentBoardId,
    history: [],
  });
  const addBoard = (id, revision = `1-${id}`) => add({
    _id: `board:${id}`,
    _rev: revision,
    type: "board",
    aliasId,
    database,
    id,
  });
  const addPost = (id, board = boardId, revision = `1-${id}`) => add({
    _id: `post:${board}:${id}`,
    _rev: revision,
    type: "post",
    aliasId,
    database,
    boardId: board,
  });

  const getBoardDocsByRange = async ({ startkey, endkey, keys }) => {
    const docs = [...documents.values()];
    if (keys) return keys.map((id) => documents.get(id)).filter(Boolean).map((doc) => ({ doc: structuredClone(doc) }));
    if (startkey === "board:" || startkey === "post:") {
      return docs.filter((doc) => doc._id.startsWith(startkey)).map((doc) => ({ doc: structuredClone(doc) }));
    }
    return docs.filter((doc) => doc._id >= startkey && doc._id <= endkey)
      .map((doc) => ({ doc: structuredClone(doc) }));
  };
  const getBoardDoc = async (id) => documents.has(id) ? structuredClone(documents.get(id)) : null;
  const getBoardAliasDoc = async (id) => getBoardDoc(getAliasDocId(id));
  const bulkDeleteBoardDocs = async (requested, targetDatabase) => {
    bulkDeleteCalls.push(requested.map((doc) => doc._id));
    if (beforeBulkDelete && !beforeBulkDeleteUsed) {
      beforeBulkDeleteUsed = true;
      await beforeBulkDelete(requested);
    }
    const results = requested.map((requestedDoc) => {
      const current = documents.get(requestedDoc._id);
      if (failNextDeleteIds.delete(requestedDoc._id)) {
        return { id: requestedDoc._id, error: "forbidden", reason: "Injected per-document delete failure." };
      }
      if (requestedDoc.database !== targetDatabase || !current || current._rev !== requestedDoc._rev) {
        return { id: requestedDoc._id, error: "conflict", reason: "The document changed before deletion." };
      }
      documents.delete(requestedDoc._id);
      return { id: requestedDoc._id, ok: true };
    });
    return inspectBoardBulkDeleteResults(requested, results);
  };

  const claim = async (generation = boardId) => {
    const reservation = await registry.claim(aliasId, database, generation);
    await registry.activate(aliasId, reservation.ownerToken);
    return reservation;
  };
  const handlers = createBoardCleanupHandlers({
    authMode: "scoped",
    normalizeAliasId: (value) => value.trim().toLowerCase(),
    getAliasDocId,
    getBoardAliasDoc,
    getBoardDoc,
    getBoardDocsByRange,
    bulkDeleteBoardDocs,
    requireBoardDatabaseAccess: () => true,
    registry,
    isBoardAliasReservationForGeneration,
    emitBoardEvent: () => {},
    invalidateBoardAliasIdsByDatabaseCache: () => {},
    closeBoardSseClients: () => {},
  });

  return {
    aliasId,
    database,
    documents,
    registry,
    handlers,
    bulkDeleteCalls,
    add,
    addAlias: (currentBoardId = boardId, revision = "1-alias") => add(aliasDocument(currentBoardId, revision)),
    addBoard,
    addPost,
    claim,
    setBeforeBulkDelete: (callback) => {
      beforeBulkDelete = callback;
      beforeBulkDeleteUsed = false;
    },
    failNextDelete: (id) => failNextDeleteIds.add(id),
  };
};

test("soft reset reports a remaining post and clears it on retry", async () => {
  const server = createMemoryBoardServer();
  server.addAlias();
  server.addBoard("board-a");
  server.addPost("one");
  server.addPost("two");
  await server.claim();
  server.failNextDelete("post:board-a:two");

  const first = await callHandler(server.handlers.softReset, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(first.statusCode, 207);
  assert.equal(first.payload.success, false);
  assert.equal(first.payload.cleanupStage, "posts");
  assert.equal(server.documents.has("post:board-a:two"), true);
  assert.equal(server.documents.has("post:board-a:one"), false);
  assert.equal(server.documents.has("board:board-a"), true);

  const retry = await callHandler(server.handlers.softReset, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(retry.statusCode, 200);
  assert.equal(retry.payload.success, true);
  assert.equal(server.documents.has("post:board-a:two"), false);
  assert.equal(server.documents.has("board:board-a"), true);
  assert.equal((await server.registry.get(server.aliasId)).currentBoardId, "board-a");
});

test("soft reset detects a concurrent session change and leaves the new session's post intact", async () => {
  const server = createMemoryBoardServer();
  server.addAlias("board-a");
  server.addBoard("board-a");
  server.addPost("old", "board-a");
  const reservation = await server.claim("board-a");
  server.setBeforeBulkDelete(async () => {
    server.add({ ...server.documents.get(getAliasDocId(server.aliasId)), _rev: "2-alias", currentBoardId: "board-b" });
    server.addBoard("board-b");
    server.addPost("new", "board-b");
    await server.registry.setCurrentBoardId(server.aliasId, {
      database: server.database,
      expectedReservationId: reservation.ownerToken,
      currentBoardId: "board-b",
    });
  });

  const result = await callHandler(server.handlers.softReset, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(result.statusCode, 207);
  assert.equal(result.payload.sessionChanged, true);
  assert.equal(server.documents.has("post:board-a:old"), false);
  assert.equal(server.documents.has("post:board-b:new"), true);
  assert.equal((await server.registry.get(server.aliasId)).currentBoardId, "board-b");
});

test("delete retains the alias after partial post cleanup and retry removes persisted board data", async () => {
  const server = createMemoryBoardServer();
  server.addAlias();
  server.addBoard("board-a");
  server.addPost("one");
  server.addPost("two");
  await server.claim();
  server.failNextDelete("post:board-a:two");

  const partial = await callHandler(server.handlers.deleteAlias, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(partial.statusCode, 207);
  assert.equal(partial.payload.success, false);
  assert.equal(partial.payload.error, "Some discussion posts could not be deleted.");
  assert.equal(server.documents.has(getAliasDocId(server.aliasId)), true);
  assert.equal(server.documents.has("post:board-a:two"), true);
  assert.equal((await server.registry.get(server.aliasId)).currentBoardId, "board-a");

  const retry = await callHandler(server.handlers.deleteAlias, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(retry.statusCode, 200);
  assert.equal(retry.payload.deletedAliasId, server.aliasId);
  assert.equal(server.documents.size, 0);
  assert.equal(await server.registry.get(server.aliasId), null);
});

test("alias deletion waits for an admitted post write, then removes that persisted post", async () => {
  const server = createMemoryBoardServer();
  server.addAlias();
  server.addBoard("board-a");
  server.addPost("before-delete");
  const reservation = await server.claim();
  const admittedPost = await server.registry.beginMutation(server.aliasId, {
    database: server.database,
    expectedReservationId: reservation.ownerToken,
    currentBoardId: "board-a",
    operation: "post-create",
  });
  assert.equal(admittedPost.acquired, true);

  const waiting = await callHandler(server.handlers.deleteAlias, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(waiting.statusCode, 207);
  assert.equal(waiting.payload.mutationInProgress, true);
  assert.equal(server.documents.has(getAliasDocId(server.aliasId)), true);
  assert.equal(server.documents.has("post:board-a:before-delete"), true);

  server.addPost("committed-after-delete-started");
  assert.equal(await server.registry.finishMutation(server.aliasId, {
    database: server.database,
    expectedReservationId: reservation.ownerToken,
    token: admittedPost.token,
  }), true);
  const completed = await callHandler(server.handlers.deleteAlias, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(completed.statusCode, 200);
  assert.equal(server.documents.size, 0);
  assert.equal(await server.registry.get(server.aliasId), null);
});

test("retry after a lost delete acknowledgement confirms persisted completion without repeating deletion", async () => {
  const server = createMemoryBoardServer();
  server.addAlias();
  server.addBoard("board-a");
  server.addPost("one");
  await server.claim();

  await callHandler(server.handlers.deleteAlias, server.aliasId, { expectedCurrentBoardId: "board-a" });
  const completedDeleteCalls = server.bulkDeleteCalls.length;
  const retry = await callHandler(server.handlers.deleteAlias, server.aliasId, { expectedCurrentBoardId: "board-a" });

  assert.equal(retry.statusCode, 200);
  assert.equal(retry.payload.alreadyDeleted, true);
  assert.equal(server.bulkDeleteCalls.length, completedDeleteCalls);
  assert.equal(server.documents.size, 0);
  assert.equal(await server.registry.get(server.aliasId), null);
});

test("stale cleanup cannot remove a recreated board or release its newer reservation", async () => {
  const server = createMemoryBoardServer({ database: "church-b", boardId: "board-b" });
  server.addBoard("board-b");
  server.addPost("new", "board-b");
  const replacement = await server.claim("board-b");

  const staleRetry = await callHandler(server.handlers.deleteAlias, server.aliasId, { expectedCurrentBoardId: "board-a" });

  assert.equal(staleRetry.statusCode, 409);
  assert.equal(staleRetry.payload.code, "BOARD_ALIAS_GENERATION_CHANGED");
  assert.equal(server.documents.has("board:board-b"), true);
  assert.equal(server.documents.has("post:board-b:new"), true);
  assert.equal((await server.registry.get(server.aliasId)).reservationId, replacement.ownerToken);
});

test("a concurrent new session cannot be deleted by an older alias delete", async () => {
  const server = createMemoryBoardServer();
  server.addAlias("board-a");
  server.addBoard("board-a");
  server.addPost("old", "board-a");
  const reservation = await server.claim("board-a");
  server.setBeforeBulkDelete(async (requested) => {
    if (!requested.some((document) => document._id === "post:board-a:old")) return;
    server.add({ ...server.documents.get(getAliasDocId(server.aliasId)), _rev: "2-alias", currentBoardId: "board-b" });
    server.addBoard("board-b");
    server.addPost("new", "board-b");
    await server.registry.setCurrentBoardId(server.aliasId, {
      database: server.database,
      expectedReservationId: reservation.ownerToken,
      currentBoardId: "board-b",
    });
  });

  const result = await callHandler(server.handlers.deleteAlias, server.aliasId, { expectedCurrentBoardId: "board-a" });

  assert.equal(result.statusCode, 207);
  assert.equal(server.documents.has(getAliasDocId(server.aliasId)), true);
  assert.equal(server.documents.get(getAliasDocId(server.aliasId)).currentBoardId, "board-b");
  assert.equal(server.documents.has("board:board-b"), true);
  assert.equal(server.documents.has("post:board-b:new"), true);
  assert.equal(result.payload.generationChanged, true);
  assert.equal((await server.registry.get(server.aliasId)).currentBoardId, "board-a");
  assert.deepEqual((await server.registry.get(server.aliasId)).deletion.boardIds, ["board-a"]);
});

test("deletion recovery removes every recorded historical session after the alias document is gone", async () => {
  const server = createMemoryBoardServer({ boardId: "board-current" });
  server.addAlias("board-current");
  server.addBoard("board-current");
  server.addBoard("board-middle");
  server.addBoard("board-old");
  server.addPost("current-post", "board-current");
  server.addPost("middle-post", "board-middle");
  server.addPost("old-post", "board-old");
  const reservation = await server.claim("board-current");
  const started = await server.registry.beginDeletion(server.aliasId, {
    database: server.database,
    expectedReservationId: reservation.ownerToken,
    expectedCurrentBoardId: "board-current",
    boardIds: ["board-current", "board-middle", "board-old"],
    metadata: { aliasId: server.aliasId, title: "Sunday board", currentBoardId: "board-current", history: ["board-middle", "board-old"] },
  });
  assert.equal(started.deletionId !== undefined, true);
  server.documents.delete(getAliasDocId(server.aliasId));
  server.failNextDelete("post:board-old:old-post");

  const partial = await callHandler(server.handlers.deleteAlias, server.aliasId, { expectedCurrentBoardId: "board-current" });
  assert.equal(partial.statusCode, 207);
  assert.deepEqual(partial.payload.remainingDocumentIds, ["post:board-old:old-post"]);
  assert.deepEqual([...server.documents.keys()].sort(), [
    "board:board-current", "board:board-middle", "board:board-old", "post:board-old:old-post",
  ]);
  assert.equal((await server.registry.get(server.aliasId)).state, "deleting");

  server.registry.listByDatabase = async (database) => {
    const current = await server.registry.get(server.aliasId);
    return current?.database === database && current.state === "deleting" ? [current] : [];
  };
  const resumed = await server.handlers.recoverPendingDeletions(server.database);
  assert.equal(resumed.length, 1);
  assert.equal(resumed[0].status, 200);
  assert.equal(server.documents.size, 0);
  assert.equal(await server.registry.get(server.aliasId), null);
});

test("a deleted public link with pending reservation cleanup can be safely retried", async () => {
  const server = createMemoryBoardServer();
  server.addAlias();
  server.addBoard("board-a");
  server.addPost("one");
  await server.claim();
  const release = server.registry.release.bind(server.registry);
  let leaveReservationPending = true;
  server.registry.release = async (...args) => {
    if (leaveReservationPending) {
      leaveReservationPending = false;
      return false;
    }
    return release(...args);
  };

  const pending = await callHandler(server.handlers.deleteAlias, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(pending.statusCode, 207);
  assert.equal(pending.payload.registryReleasePending, true);
  assert.equal(server.documents.size, 0);
  assert.equal((await server.registry.get(server.aliasId)).currentBoardId, "board-a");

  const retry = await callHandler(server.handlers.deleteAlias, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(retry.statusCode, 200);
  assert.equal(retry.payload.deletedAliasId, server.aliasId);
  assert.equal(server.documents.size, 0);
  assert.equal(await server.registry.get(server.aliasId), null);
});
