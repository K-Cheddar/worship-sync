import assert from "node:assert/strict";
import test from "node:test";
import {
  createBoardAliasCreationHandler,
  createPendingBoardCreationCompleter,
} from "./boardAliasCreation.js";
import {
  createAliasDoc,
  getAliasDocId,
  getBoardSessionFromAlias,
  validateAliasInput,
} from "./boardService.js";

const response = () => ({
  statusCode: 200,
  payload: null,
  status(code) { this.statusCode = code; return this; },
  json(payload) { this.payload = payload; return this; },
});

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

const createMemoryRegistry = () => {
  const records = new Map();
  let sequence = 0;
  return {
    records,
    async get(aliasId) {
      const record = records.get(aliasId);
      return record ? structuredClone(record) : null;
    },
    async claim(aliasId, database, currentBoardId, metadata = {}) {
      const existing = records.get(aliasId);
      if (existing) return { claimed: false, owner: structuredClone(existing) };
      const token = `reservation-${++sequence}`;
      records.set(aliasId, {
        aliasId,
        database,
        currentBoardId,
        ownerToken: token,
        reservationId: token,
        state: "pending",
        ...metadata,
      });
      return { claimed: true, ownerToken: token };
    },
    async activate(aliasId, ownerToken, { currentBoardId } = {}) {
      const record = records.get(aliasId);
      if (!record || record.ownerToken !== ownerToken || record.state !== "pending") throw new Error("Reservation changed.");
      records.set(aliasId, {
        ...record,
        state: "active",
        ownerToken: "",
        ...(currentBoardId ? { currentBoardId } : {}),
      });
      return true;
    },
    async release(aliasId, { ownerToken, expectedReservationId, database }) {
      const record = records.get(aliasId);
      if (!record || (ownerToken && record.ownerToken !== ownerToken) ||
        record.reservationId !== expectedReservationId || record.database !== database) return false;
      records.delete(aliasId);
      return true;
    },
  };
};

const createHarness = ({
  durableRegistryEnabled = false,
  registry = createMemoryRegistry(),
  onGetAlias,
  onPutAlias,
  onCompletePending,
  initialTombstoneRevision = "",
} = {}) => {
  const documents = new Map();
  const tombstones = new Map();
  if (initialTombstoneRevision) tombstones.set(getAliasDocId("sunday"), initialTombstoneRevision);
  const events = [];
  let boardSequence = 0;
  let writeCount = 0;
  let committedWriteCount = 0;
  const getBoardDoc = async (id, database) => {
    if (id === getAliasDocId("sunday")) await onGetAlias?.(database);
    const doc = documents.get(id);
    return doc ? structuredClone(doc) : null;
  };
  const getDeletedBoardAliasRevision = async (aliasId) => tombstones.get(getAliasDocId(aliasId)) || "";
  const putBoardDoc = async (doc, database) => {
    writeCount += 1;
    const result = onPutAlias ? await onPutAlias({ doc, database, documents }) : null;
    const existing = documents.get(doc._id);
    const tombstoneRevision = tombstones.get(doc._id) || "";
    if (result === "conflict" || existing || (tombstoneRevision && doc._rev !== tombstoneRevision) ||
      (!tombstoneRevision && doc._rev)) {
      throw Object.assign(new Error("revision conflict"), { status: 409 });
    }
    const priorGeneration = Number.parseInt(String(doc._rev || tombstoneRevision || "0").split("-")[0], 10) || 0;
    const persisted = { ...structuredClone(doc), _rev: `${priorGeneration + 1}-${writeCount}` };
    documents.set(doc._id, persisted);
    tombstones.delete(doc._id);
    committedWriteCount += 1;
    if (result === "lost-response") throw new Error("The response was lost after commit.");
    return { rev: persisted._rev };
  };
  const completePendingBoardCreation = createPendingBoardCreationCompleter({
    registry,
    normalizeAliasId: (value) => value.trim().toLowerCase(),
    getAliasDocId,
    getBoardDoc,
    createAliasDoc,
    putBoardDoc,
  });
  const handler = createBoardAliasCreationHandler({
    durableRegistryEnabled,
    registry,
    validateAliasInput,
    ensureBoardDbExists: async () => {},
    createBoardDoc: ({ aliasId, database, timestamp }) => ({
      _id: `board:${database}:${++boardSequence}`,
      id: `board-${database}-${boardSequence}`,
      type: "board",
      docType: "board",
      aliasId,
      database,
      createdAt: timestamp,
      archived: false,
    }),
    createAliasDoc,
    getAliasDocId,
    getBoardDoc,
    getDeletedBoardAliasRevision,
    putBoardDoc,
    getBoardSessionFromAlias,
    serializeBoardAlias: (doc) => doc,
    serializeBoardDoc: (doc) => doc,
    completePendingBoardCreation: onCompletePending || completePendingBoardCreation,
    emitBoardEvent: (...args) => events.push(args),
    invalidateBoardAliasIdsByDatabaseCache: () => {},
    now: () => 100,
  });
  return {
    handler,
    documents,
    tombstones,
    completePendingBoardCreation,
    deleteAliasDoc: (aliasId = "sunday") => {
      const id = getAliasDocId(aliasId);
      const current = documents.get(id);
      if (!current) return;
      const generation = Number.parseInt(String(current._rev).split("-")[0], 10) || 0;
      writeCount += 1;
      documents.delete(id);
      tombstones.set(id, `${generation + 1}-deleted-${writeCount}`);
      return tombstones.get(id);
    },
    events,
    registry,
    get writeCount() { return writeCount; },
    get committedWriteCount() { return committedWriteCount; },
    request: (database = "church-a") => ({
      params: {},
      appSession: { database },
      body: { aliasId: "Sunday", title: "Sunday Board" },
    }),
  };
};

test("simultaneous creation requests cannot replace the board that wins CouchDB's alias revision", async () => {
  let releaseReaders;
  const readersReady = new Promise((resolve) => { releaseReaders = resolve; });
  let readCount = 0;
  const harness = createHarness({
    onGetAlias: async () => {
      readCount += 1;
      if (readCount === 2) releaseReaders();
      if (readCount <= 2) await readersReady;
    },
  });
  const firstResponse = response();
  const secondResponse = response();

  await Promise.all([
    harness.handler(harness.request(), firstResponse),
    harness.handler(harness.request(), secondResponse),
  ]);

  assert.deepEqual([firstResponse.statusCode, secondResponse.statusCode].sort(), [201, 409]);
  const aliasDoc = harness.documents.get(getAliasDocId("sunday"));
  assert.ok(aliasDoc);
  assert.equal(aliasDoc.schemaVersion, 2);
  assert.equal(aliasDoc.sessions.length, 1);
  assert.equal(aliasDoc.title, "Sunday Board");
  assert.equal(harness.committedWriteCount, 1);
  assert.equal(harness.events.length, 1);
});

test("a lost create response is repaired from its exact pending reservation without a second write", async () => {
  const registry = createMemoryRegistry();
  let putOnce = true;
  const harness = createHarness({
    durableRegistryEnabled: true,
    registry,
    onPutAlias: async () => {
      if (putOnce) {
        putOnce = false;
        return "lost-response";
      }
      return null;
    },
    onCompletePending: async (reservation) => {
      const alias = harness.documents.get(getAliasDocId("sunday"));
      if (alias?.currentBoardId !== reservation.creation.boardId) return null;
      await registry.activate("sunday", reservation.ownerToken, { currentBoardId: alias.currentBoardId });
      return alias;
    },
  });

  const first = response();
  await harness.handler(harness.request(), first);
  assert.equal(first.statusCode, 503);
  assert.equal(first.payload.outcome, "pending");
  const savedBoardId = harness.documents.get(getAliasDocId("sunday")).currentBoardId;

  const retry = response();
  await harness.handler(harness.request(), retry);
  assert.equal(retry.statusCode, 200);
  assert.equal(retry.payload.alias.currentBoardId, savedBoardId);
  assert.equal(harness.committedWriteCount, 1);
  assert.equal(harness.registry.records.get("sunday").state, "active");
});

test("a delayed original create cannot restore the alias after recovery and deletion", async () => {
  const registry = createMemoryRegistry();
  const claimReached = deferred();
  const resumeOriginal = deferred();
  const originalClaim = registry.claim.bind(registry);
  registry.claim = async (...args) => {
    const result = await originalClaim(...args);
    claimReached.resolve();
    await resumeOriginal.promise;
    return result;
  };
  const harness = createHarness({
    durableRegistryEnabled: true,
    registry,
    initialTombstoneRevision: "3-old-deletion",
  });
  const originalResponse = response();
  const originalRequest = harness.handler(harness.request(), originalResponse);

  await claimReached.promise;
  const pending = await registry.get("sunday");
  assert.equal(pending.creation.baseAliasRevision, "3-old-deletion");
  const recovered = await harness.completePendingBoardCreation(pending);
  assert.equal(recovered.currentBoardId, pending.creation.boardId);
  assert.equal((await registry.get("sunday")).state, "active");

  const deletionRevision = harness.deleteAliasDoc();
  assert.ok(deletionRevision);
  assert.equal(await registry.release("sunday", {
    database: "church-a",
    expectedReservationId: pending.reservationId,
  }), true);

  resumeOriginal.resolve();
  await originalRequest;
  assert.equal(originalResponse.statusCode, 409);
  assert.equal(harness.documents.has(getAliasDocId("sunday")), false);
  assert.equal(harness.tombstones.get(getAliasDocId("sunday")), deletionRevision);
  assert.equal(await registry.get("sunday"), null);
});

test("a delayed creation recovery cannot write through a newer deletion tombstone", async () => {
  const registry = createMemoryRegistry();
  const harness = createHarness({
    durableRegistryEnabled: true,
    registry,
    initialTombstoneRevision: "5-before-create",
  });
  const claim = await registry.claim("sunday", "church-a", "board-recovered", {
    creation: {
      aliasId: "sunday",
      title: "Sunday Board",
      boardId: "board-recovered",
      timestamp: 100,
      baseAliasRevision: "5-before-create",
    },
  });
  const staleRecovery = structuredClone(await registry.get("sunday"));
  const recovered = await harness.completePendingBoardCreation(staleRecovery);
  assert.equal(recovered.currentBoardId, "board-recovered");
  const deletionRevision = harness.deleteAliasDoc();
  await registry.release("sunday", {
    database: "church-a",
    expectedReservationId: claim.ownerToken,
  });

  assert.equal(await harness.completePendingBoardCreation(staleRecovery), null);
  assert.equal(harness.documents.has(getAliasDocId("sunday")), false);
  assert.equal(harness.tombstones.get(getAliasDocId("sunday")), deletionRevision);
  assert.equal(await registry.get("sunday"), null);
});

test("creation can reuse the latest tombstone for the same church or a new church", async () => {
  const registry = createMemoryRegistry();
  const sameChurch = createHarness({
    durableRegistryEnabled: true,
    registry,
    initialTombstoneRevision: "8-prior-board-deleted",
  });
  const sameChurchResponse = response();
  await sameChurch.handler(sameChurch.request("church-a"), sameChurchResponse);
  assert.equal(sameChurchResponse.statusCode, 201);
  const oldIncarnation = sameChurch.documents.get(getAliasDocId("sunday")).incarnationId;
  const oldReservation = await registry.get("sunday");
  const tombstoneRevision = sameChurch.deleteAliasDoc();
  await registry.release("sunday", {
    database: "church-a",
    expectedReservationId: oldReservation.reservationId,
  });

  const otherChurch = createHarness({ durableRegistryEnabled: true, registry });
  const otherChurchResponse = response();
  await otherChurch.handler(otherChurch.request("church-b"), otherChurchResponse);
  assert.equal(otherChurchResponse.statusCode, 201);
  const newAlias = otherChurch.documents.get(getAliasDocId("sunday"));
  assert.equal(newAlias.database, "church-b");
  assert.notEqual(newAlias.incarnationId, oldIncarnation);
  assert.equal(otherChurch.documents.get(getAliasDocId("sunday"))._rev.startsWith("1-"), true);
  assert.ok(tombstoneRevision);
});

test("an activation failure is recovered after restart without a second alias write", async () => {
  const registry = createMemoryRegistry();
  const activate = registry.activate.bind(registry);
  let failOnce = true;
  registry.activate = async (...args) => {
    if (failOnce) {
      failOnce = false;
      throw new Error("Firestore activation was unavailable.");
    }
    return activate(...args);
  };
  const harness = createHarness({ durableRegistryEnabled: true, registry });
  const firstResponse = response();
  await harness.handler(harness.request(), firstResponse);
  assert.equal(firstResponse.statusCode, 503);
  assert.equal((await registry.get("sunday")).state, "pending");
  const savedRev = harness.documents.get(getAliasDocId("sunday"))._rev;

  const restartedProcessResponse = response();
  await harness.handler(harness.request(), restartedProcessResponse);
  assert.equal(restartedProcessResponse.statusCode, 200);
  assert.equal(harness.documents.get(getAliasDocId("sunday"))._rev, savedRev);
  assert.equal((await registry.get("sunday")).state, "active");
  assert.equal(harness.committedWriteCount, 1);
});

test("pending deletion blocks reuse and a reservation owned by another church cannot be claimed", async () => {
  const registry = createMemoryRegistry();
  registry.records.set("sunday", {
    aliasId: "sunday", database: "church-a", currentBoardId: "board-old",
    state: "deleting", ownerToken: "", reservationId: "old-reservation",
    deletion: { id: "delete-1", expectedCurrentBoardId: "board-old" },
  });
  const harness = createHarness({ durableRegistryEnabled: true, registry });

  const pending = response();
  await harness.handler(harness.request("church-a"), pending);
  assert.equal(pending.statusCode, 409);
  assert.equal(pending.payload.outcome, "pending");
  assert.equal(harness.documents.size, 0);

  const crossTenant = response();
  await harness.handler(harness.request("church-b"), crossTenant);
  assert.equal(crossTenant.statusCode, 409);
  assert.equal(crossTenant.payload.outcome, "pending");
  assert.equal(harness.documents.size, 0);
  assert.equal(registry.records.get("sunday").database, "church-a");
});

test("an existing alias is left untouched and a fully removed alias can be reused", async () => {
  const harness = createHarness();
  const existing = createAliasDoc({ aliasId: "sunday", title: "Saved board", database: "church-a", boardId: "saved-board" });
  harness.documents.set(existing._id, existing);

  const conflict = response();
  await harness.handler(harness.request(), conflict);
  assert.equal(conflict.statusCode, 409);
  assert.equal(harness.documents.get(existing._id).currentBoardId, "saved-board");
  assert.equal(harness.writeCount, 0);

  harness.documents.delete(existing._id);
  const reused = response();
  await harness.handler(harness.request(), reused);
  assert.equal(reused.statusCode, 201);
  assert.notEqual(reused.payload.alias.currentBoardId, "saved-board");
});
