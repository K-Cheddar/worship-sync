import assert from "node:assert/strict";
import test from "node:test";
import { createBoardAliasCreationHandler } from "./boardAliasCreation.js";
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

const createMemoryRegistry = () => {
  const records = new Map();
  let sequence = 0;
  return {
    records,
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
      if (!record || record.ownerToken !== ownerToken || record.reservationId !== expectedReservationId || record.database !== database) return false;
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
} = {}) => {
  const documents = new Map();
  const events = [];
  let boardSequence = 0;
  let writeCount = 0;
  let committedWriteCount = 0;
  const getBoardDoc = async (id, database) => {
    if (id === getAliasDocId("sunday")) await onGetAlias?.(database);
    const doc = documents.get(id);
    return doc ? structuredClone(doc) : null;
  };
  const handler = createBoardAliasCreationHandler({
    durableRegistryEnabled,
    registry,
    validateAliasInput,
    ensureBoardDbExists: async () => {},
    createBoardDoc: ({ aliasId, database, timestamp }) => ({
      _id: `board:${++boardSequence}`,
      id: `board-${boardSequence}`,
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
    getDeletedBoardAliasRevision: async () => "",
    putBoardDoc: async (doc, database) => {
      writeCount += 1;
      const result = onPutAlias ? await onPutAlias({ doc, database, documents }) : null;
      if (result === "conflict" || documents.has(doc._id)) {
        throw Object.assign(new Error("revision conflict"), { status: 409 });
      }
      const persisted = { ...structuredClone(doc), _rev: `1-${writeCount}` };
      documents.set(doc._id, persisted);
      committedWriteCount += 1;
      if (result === "lost-response") throw new Error("The response was lost after commit.");
      return { rev: persisted._rev };
    },
    getBoardSessionFromAlias,
    serializeBoardAlias: (doc) => doc,
    serializeBoardDoc: (doc) => doc,
    completePendingBoardCreation: onCompletePending || (async () => null),
    emitBoardEvent: (...args) => events.push(args),
    invalidateBoardAliasIdsByDatabaseCache: () => {},
    now: () => 100,
  });
  return {
    handler,
    documents,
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
