import assert from "node:assert/strict";
import test from "node:test";
import { createBoardAliasAggregateStore } from "./boardAliasAggregateStore.js";
import { createBoardAliasRegistry, BOARD_ALIAS_REGISTRY_COLLECTION } from "./boardAliasRegistry.js";
import { createBoardCleanupHandlers } from "./boardCleanupHandlers.js";
import { inspectBoardBulkDeleteResults } from "./boardBulkDelete.js";
import { getAliasDocId, rotateAliasDoc } from "./boardService.js";

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

const makeResponse = () => ({
  statusCode: 200,
  payload: null,
  status(code) { this.statusCode = code; return this; },
  json(payload) { this.payload = payload; return this; },
});

const callHandler = async (handler, server, aliasId = server.aliasId, body = {}, database = server.database) => {
  const response = makeResponse();
  await handler({ params: { aliasId }, body, appSession: { database } }, response);
  return response;
};

const createMemoryBoardServer = ({
  aliasId = "sunday",
  database = "church-a",
  boardId = "board-a",
  authMode = "scoped",
  durableRegistryEnabled = authMode === "scoped",
} = {}) => {
  const documents = new Map();
  const registryDocuments = new Map();
  let sequence = 0;
  const registry = createBoardAliasRegistry({
    getDoc: async (collection, id) => {
      assert.equal(collection, BOARD_ALIAS_REGISTRY_COLLECTION);
      return registryDocuments.has(id) ? structuredClone(registryDocuments.get(id)) : null;
    },
    setDoc: async (_collection, id, document) => registryDocuments.set(id, structuredClone(document)),
    deleteDoc: async (_collection, id) => registryDocuments.delete(id),
    id: () => `token-${++sequence}`,
  });
  registry.listByDatabase = async (targetDatabase) => [...registryDocuments.values()]
    .filter((record) => record.database === targetDatabase && record.state === "deleting" && record.deletion?.retryable !== false)
    .map((record) => structuredClone(record));
  let revision = 1;
  const failNextDeleteIds = new Map();
  let bulkDeleteCalls = 0;

  const add = (document) => documents.set(document._id, structuredClone(document));
  const aliasDocument = (currentBoardId = boardId, rev = "1-alias", sessions) => ({
    _id: getAliasDocId(aliasId),
    _rev: rev,
    type: "alias",
    docType: "board-alias",
    aliasId,
    database,
    currentBoardId,
    history: [],
    schemaVersion: 2,
    sessions: sessions || [{
      _id: `board:${currentBoardId}`,
      type: "board",
      docType: "board",
      id: currentBoardId,
      aliasId,
      database,
      createdAt: 10,
      archived: false,
      posts: [],
    }],
  });
  const addBoard = (id) => add({ _id: `board:${id}`, _rev: `1-${id}`, type: "board", aliasId, database, id });
  const addPost = (id, board = boardId) => add({
    _id: `post:${board}:${id}`,
    _rev: `1-${id}`,
    type: "post",
    docType: "board-post",
    aliasId,
    database,
    boardId: board,
  });
  const getBoardDoc = async (id) => documents.has(id) ? structuredClone(documents.get(id)) : null;
  const getBoardDocsByRange = async ({ startkey, endkey, keys }) => {
    const docs = [...documents.values()];
    if (keys) return keys.map((id) => documents.get(id)).filter(Boolean).map((doc) => ({ doc: structuredClone(doc) }));
    if (startkey === "board:" || startkey === "post:") {
      return docs.filter((doc) => doc._id.startsWith(startkey)).map((doc) => ({ doc: structuredClone(doc) }));
    }
    return docs.filter((doc) => doc._id >= startkey && doc._id <= endkey)
      .map((doc) => ({ doc: structuredClone(doc) }));
  };
  const bulkDeleteBoardDocs = async (requested, targetDatabase) => {
    bulkDeleteCalls += 1;
    const results = requested.map((requestedDoc) => {
      const current = documents.get(requestedDoc._id);
      const injectedFailure = failNextDeleteIds.get(requestedDoc._id);
      if (injectedFailure) {
        failNextDeleteIds.delete(requestedDoc._id);
        return { id: requestedDoc._id, error: injectedFailure, reason: "Injected delete failure." };
      }
      if (requestedDoc.database !== targetDatabase || !current || current._rev !== requestedDoc._rev) {
        return { id: requestedDoc._id, error: "conflict", reason: "The document changed before deletion." };
      }
      documents.delete(requestedDoc._id);
      return { id: requestedDoc._id, ok: true };
    });
    return inspectBoardBulkDeleteResults(requested, results);
  };
  const store = createBoardAliasAggregateStore({
    getAliasDoc: async (id) => getBoardDoc(getAliasDocId(id)),
    putAliasDoc: async (doc) => {
      const current = documents.get(doc._id);
      if ((!current && doc._rev) || (current && current._rev !== doc._rev)) {
        const error = new Error("revision conflict");
        error.status = 409;
        throw error;
      }
      revision += 1;
      const rev = `${revision}-alias`;
      documents.set(doc._id, { ...structuredClone(doc), _rev: rev });
      return { rev };
    },
    deleteAliasDoc: (doc, targetDatabase) => bulkDeleteBoardDocs([doc], targetDatabase),
  });
  const handlers = createBoardCleanupHandlers({
    authMode,
    useDurableAliasRegistry: durableRegistryEnabled,
    normalizeAliasId: (value) => value.trim().toLowerCase(),
    getAliasDocId,
    getBoardAliasDoc: async (id) => getBoardDoc(getAliasDocId(id)),
    getBoardDoc,
    getBoardDocsByRange,
    bulkDeleteBoardDocs,
    updateBoardAliasAggregate: store.update,
    deleteBoardAliasAggregate: store.remove,
    requireBoardDatabaseAccess: () => true,
    registry,
    emitBoardEvent: () => {},
    invalidateBoardAliasIdsByDatabaseCache: () => {},
    closeBoardSseClients: () => {},
  });
  const claim = async (generation = boardId) => {
    const result = await registry.claim(aliasId, database, generation);
    await registry.activate(aliasId, result.ownerToken);
    return result;
  };

  return {
    aliasId,
    database,
    documents,
    registryDocuments,
    registry,
    handlers,
    store,
    add,
    addAlias: (currentBoardId = boardId, rev = "1-alias", sessions) => add(aliasDocument(currentBoardId, rev, sessions)),
    addBoard,
    addPost,
    claim,
    failNextDelete: (id, error = "forbidden") => failNextDeleteIds.set(id, error),
    get bulkDeleteCalls() { return bulkDeleteCalls; },
  };
};

test("legacy deletion does not register another church's persisted alias", async () => {
  const server = createMemoryBoardServer({
    database: "church-a",
    authMode: "legacy",
    durableRegistryEnabled: true,
  });
  server.addAlias("board-a");
  const before = structuredClone(server.documents.get(getAliasDocId(server.aliasId)));

  const response = await callHandler(
    server.handlers.deleteAlias,
    server,
    server.aliasId,
    { expectedCurrentBoardId: "board-a" },
    "church-b",
  );

  assert.equal(response.statusCode, 404);
  assert.deepEqual(server.documents.get(getAliasDocId(server.aliasId)), before);
  assert.equal(server.registryDocuments.size, 0);
  assert.equal(await server.registry.get(server.aliasId), null);
});

test("legacy deletion validates the requested board generation before registering it", async () => {
  const server = createMemoryBoardServer({ authMode: "legacy", durableRegistryEnabled: true });
  server.addAlias("board-a");
  const before = structuredClone(server.documents.get(getAliasDocId(server.aliasId)));

  const response = await callHandler(
    server.handlers.deleteAlias,
    server,
    server.aliasId,
    { expectedCurrentBoardId: "stale-board" },
  );

  assert.equal(response.statusCode, 409);
  assert.deepEqual(server.documents.get(getAliasDocId(server.aliasId)), before);
  assert.equal(server.registryDocuments.size, 0);
});

test("deletion does not mutate the registry or alias when CouchDB reports competing revisions", async () => {
  const server = createMemoryBoardServer({ authMode: "legacy", durableRegistryEnabled: true });
  server.addAlias("board-a");
  const alias = server.documents.get(getAliasDocId(server.aliasId));
  alias._conflicts = ["2-other-leaf"];
  const before = structuredClone(alias);

  const response = await callHandler(
    server.handlers.deleteAlias,
    server,
    server.aliasId,
    { expectedCurrentBoardId: "board-a" },
  );

  assert.equal(response.statusCode, 409);
  assert.deepEqual(server.documents.get(getAliasDocId(server.aliasId)), before);
  assert.equal(server.registryDocuments.size, 0);
});

test("deletion leaves conflicted legacy post revisions untouched for administrator review", async () => {
  const server = createMemoryBoardServer({ authMode: "legacy", durableRegistryEnabled: true });
  server.addAlias("board-a");
  server.addPost("post-a");
  const post = server.documents.get("post:board-a:post-a");
  post._conflicts = ["2-conflicting-post"];
  const aliasBefore = structuredClone(server.documents.get(getAliasDocId(server.aliasId)));
  const postBefore = structuredClone(post);

  const response = await callHandler(
    server.handlers.deleteAlias,
    server,
    server.aliasId,
    { expectedCurrentBoardId: "board-a" },
  );

  assert.equal(response.statusCode, 409);
  assert.deepEqual(server.documents.get(getAliasDocId(server.aliasId)), aliasBefore);
  assert.deepEqual(server.documents.get("post:board-a:post-a"), postBefore);
  assert.equal(server.registryDocuments.size, 0);
});

test("soft reset clears only the selected session with one alias revision", async () => {
  const server = createMemoryBoardServer();
  server.addAlias("board-a", "1-alias", [{ id: "board-a", posts: [{ _id: "post:a" }, { _id: "post:b" }] }]);
  await server.claim();

  const result = await callHandler(server.handlers.softReset, server, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.outcome, "complete");
  assert.equal(result.payload.deletedCount, 2);
  assert.deepEqual(server.documents.get(getAliasDocId(server.aliasId)).sessions[0].posts, []);
  assert.equal(server.documents.get(getAliasDocId(server.aliasId)).currentBoardId, "board-a");
  assert.equal((await server.registry.get(server.aliasId)).state, "active");
});

test("soft reset rejects a changed session without clearing its posts", async () => {
  const server = createMemoryBoardServer();
  server.addAlias("board-b", "2-alias", [{ id: "board-b", posts: [{ _id: "post:new" }] }]);
  await server.claim("board-b");
  const result = await callHandler(server.handlers.softReset, server, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(result.statusCode, 409);
  assert.equal(result.payload.outcome, "conflict");
  assert.deepEqual(server.documents.get(getAliasDocId(server.aliasId)).sessions[0].posts, [{ _id: "post:new" }]);
});

test("delete reports pending for failed legacy cleanup and retry removes historical children", async () => {
  const server = createMemoryBoardServer();
  server.addAlias("board-a", "1-alias", [{ id: "board-a", posts: [] }, { id: "board-old", posts: [] }]);
  server.addBoard("board-old");
  server.addPost("old", "board-old");
  await server.claim();
  server.failNextDelete("post:board-old:old");

  const pending = await callHandler(server.handlers.deleteAlias, server, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(pending.statusCode, 207);
  assert.equal(pending.payload.outcome, "pending");
  assert.equal(pending.payload.retryable, false);
  assert.equal(server.documents.has(getAliasDocId(server.aliasId)), true);
  assert.equal(server.documents.get(getAliasDocId(server.aliasId)).deletionPending, true);
  assert.equal(server.documents.has("post:board-old:old"), true);
  assert.equal((await server.registry.get(server.aliasId)).state, "deleting");
  assert.deepEqual(await server.handlers.recoverPendingDeletions(server.database), []);

  const retry = await callHandler(server.handlers.deleteAlias, server, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(retry.statusCode, 200);
  assert.equal(retry.payload.outcome, "complete");
  assert.equal(server.documents.size, 1);
  assert.equal(server.documents.get(getAliasDocId(server.aliasId)).lifecycleState, "retired");
  assert.equal(await server.registry.get(server.aliasId), null);
});

test("a pending deletion without Firestore survives restart and blocks writes and alias reuse", async () => {
  const server = createMemoryBoardServer({ authMode: "legacy", durableRegistryEnabled: false });
  server.addAlias();
  server.addBoard("board-old");
  server.addPost("old", "board-old");
  server.failNextDelete("post:board-old:old", "service_unavailable");

  const pending = await callHandler(server.handlers.deleteAlias, server, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(pending.statusCode, 207);
  assert.equal(pending.payload.outcome, "pending");
  assert.equal(pending.payload.retryable, true);
  assert.equal(server.documents.get(getAliasDocId(server.aliasId)).deletionPending, true);
  assert.equal(server.documents.has("post:board-old:old"), true);

  const blockedReset = await callHandler(server.handlers.softReset, server, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(blockedReset.statusCode, 409);
  assert.equal(blockedReset.payload.outcome, "conflict");
  assert.equal(server.documents.get(getAliasDocId(server.aliasId)).currentBoardId, "board-a");

  const recovered = await server.handlers.recoverPendingDeletions();
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].outcome, "complete");
  assert.equal(server.documents.size, 1);
  assert.equal(server.documents.get(getAliasDocId(server.aliasId)).lifecycleState, "retired");
});

test("deletion fences a delayed writer across independent store instances", async () => {
  const server = createMemoryBoardServer();
  server.addAlias();
  await server.claim();
  const reachedTransform = deferred();
  const resume = deferred();
  const delayedWriter = server.store.update("sunday", server.database, async (current) => {
    reachedTransform.resolve();
    await resume.promise;
    return { ...current, sessions: [{ ...current.sessions[0], posts: [{ _id: "post:late" }] }] };
  }, { expectedCurrentBoardId: "board-a" });
  await reachedTransform.promise;

  const deletion = await callHandler(server.handlers.deleteAlias, server, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(deletion.payload.outcome, "complete");
  resume.resolve();
  assert.equal(await delayedWriter, null);
  assert.equal(server.documents.get(getAliasDocId(server.aliasId)).lifecycleState, "retired");
  assert.equal([...server.documents.keys()].some((id) => id.startsWith("post:")), false);
});

test("a stale deletion leaves a newer board and its reservation intact", async () => {
  const server = createMemoryBoardServer();
  server.addAlias("board-b", "2-alias", [{ id: "board-b", posts: [{ _id: "post:new" }] }]);
  await server.claim("board-b");
  const stale = await callHandler(server.handlers.deleteAlias, server, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.payload.outcome, "conflict");
  assert.equal(server.documents.has(getAliasDocId(server.aliasId)), true);
  assert.equal(server.documents.get(getAliasDocId(server.aliasId)).currentBoardId, "board-b");
  assert.equal((await server.registry.get(server.aliasId)).state, "active");
});

test("a deletion without a session identity cannot target the current board", async () => {
  const server = createMemoryBoardServer({ authMode: "legacy", durableRegistryEnabled: false });
  server.addAlias();
  const deletion = await callHandler(server.handlers.deleteAlias, server, server.aliasId);
  assert.equal(deletion.statusCode, 409);
  assert.equal(deletion.payload.outcome, "conflict");
  assert.equal(server.documents.has(getAliasDocId(server.aliasId)), true);
  assert.equal(server.documents.get(getAliasDocId(server.aliasId)).deletionPending, undefined);
});

test("deletion restores the alias reservation when a concurrent rotation wins", async () => {
  const server = createMemoryBoardServer();
  const priorPost = { _id: "post:board-a:existing", boardId: "board-a", text: "Keep this post." };
  server.addAlias("board-a", "1-alias", [{ id: "board-a", posts: [priorPost] }]);
  const reservation = await server.claim();
  const originalBegin = server.registry.beginDeletion.bind(server.registry);
  server.registry.beginDeletion = async (...args) => {
    const result = await originalBegin(...args);
    if (result.started) {
      await server.store.update(server.aliasId, server.database, (current) =>
        rotateAliasDoc({ aliasDoc: current, nextBoardId: "board-new" }),
      );
    }
    return result;
  };

  const deletion = await callHandler(server.handlers.deleteAlias, server, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(deletion.statusCode, 409);
  assert.equal(deletion.payload.outcome, "conflict");
  assert.equal(server.documents.get(getAliasDocId(server.aliasId)).currentBoardId, "board-new");
  assert.deepEqual(server.documents.get(getAliasDocId(server.aliasId)).sessions[0].posts, [priorPost]);
  const restored = await server.registry.resolve(server.aliasId);
  assert.equal(restored.database, "church-a");
  assert.equal(restored.currentBoardId, "board-new");
  assert.equal(restored.reservationId, reservation.ownerToken);
  assert.equal(restored.state, "active");
});

test("recovery cancels an older deletion after the Couch session has rotated", async () => {
  const server = createMemoryBoardServer();
  server.addAlias();
  const reservation = await server.claim();
  const deletion = await server.registry.beginDeletion(server.aliasId, {
    database: server.database,
    expectedReservationId: reservation.ownerToken,
    expectedCurrentBoardId: "board-a",
    boardIds: ["board-a"],
  });
  await server.store.update(server.aliasId, server.database, (current) =>
    rotateAliasDoc({ aliasDoc: current, nextBoardId: "board-new" }),
  );

  const recovered = await callHandler(server.handlers.deleteAlias, server, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(recovered.statusCode, 409);
  assert.equal(recovered.payload.outcome, "conflict");
  assert.equal(server.documents.get(getAliasDocId(server.aliasId)).currentBoardId, "board-new");
  assert.equal(server.documents.get(getAliasDocId(server.aliasId)).deletionPending, undefined);
  const active = await server.registry.get(server.aliasId);
  assert.equal(active.state, "active");
  assert.equal(active.currentBoardId, "board-new");
  assert.equal(active.reservationId, reservation.ownerToken);
  assert.ok(deletion.deletionId);
});

test("server recovery finishes historical cleanup after alias deletion and releases the exact reservation", async () => {
  const server = createMemoryBoardServer();
  server.addAlias("board-a");
  server.addBoard("board-old");
  server.addPost("old", "board-old");
  const reservation = await server.claim();
  const deletion = await server.registry.beginDeletion(server.aliasId, {
    database: server.database,
    expectedReservationId: reservation.ownerToken,
    expectedCurrentBoardId: "board-a",
    boardIds: ["board-a", "board-old"],
  });
  server.documents.delete(getAliasDocId(server.aliasId)); // Simulate process loss after a prior physical deletion.

  const outcomes = await server.handlers.recoverPendingDeletions(server.database);
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].outcome, "complete");
  assert.equal(outcomes[0].retryable, false);
  assert.equal(server.documents.size, 1);
  assert.equal(server.documents.get(getAliasDocId(server.aliasId)).lifecycleState, "retired");
  assert.equal(await server.registry.get(server.aliasId), null);
  assert.ok(deletion.deletionId);
});

test("release failure stays pending and retry confirms deletion", async () => {
  const server = createMemoryBoardServer();
  server.addAlias();
  await server.claim();
  const originalRelease = server.registry.release.bind(server.registry);
  let failOnce = true;
  server.registry.release = async (...args) => {
    if (failOnce) {
      failOnce = false;
      return false;
    }
    return originalRelease(...args);
  };
  const pending = await callHandler(server.handlers.deleteAlias, server, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(pending.statusCode, 207);
  assert.equal(pending.payload.outcome, "pending");
  assert.equal(pending.payload.registryReleasePending, true);
  const retry = await callHandler(server.handlers.deleteAlias, server, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(retry.payload.outcome, "complete");
  assert.equal(await server.registry.get(server.aliasId), null);
});

test("retry after a lost delete acknowledgement confirms completion", async () => {
  const server = createMemoryBoardServer();
  server.addAlias();
  await server.claim();
  await callHandler(server.handlers.deleteAlias, server, server.aliasId, { expectedCurrentBoardId: "board-a" });
  const priorDeleteCalls = server.bulkDeleteCalls;
  const retry = await callHandler(server.handlers.deleteAlias, server, server.aliasId, { expectedCurrentBoardId: "board-a" });
  assert.equal(retry.statusCode, 200);
  assert.equal(retry.payload.outcome, "complete");
  assert.equal(retry.payload.alreadyDeleted, true);
  assert.equal(server.bulkDeleteCalls, priorDeleteCalls);
});
