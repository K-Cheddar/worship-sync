import assert from "node:assert/strict";
import test from "node:test";
import {
  createBoardAliasCreationHandler,
  createPendingBoardCreationCompleter,
} from "./boardAliasCreation.js";
import {
  createAliasDoc,
  createPendingBoardAliasLifecycleDoc,
  createRetiredBoardAliasLifecycleDoc,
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
    async activate(aliasId, ownerToken, { currentBoardId, lifecycleRevision } = {}) {
      const record = records.get(aliasId);
      if (record?.state === "active" && record.reservationId === ownerToken &&
        (!currentBoardId || record.currentBoardId === currentBoardId) &&
        (!record.creation?.lifecycleRevision || record.creation.lifecycleRevision === lifecycleRevision)) return true;
      if (!record || record.ownerToken !== ownerToken || record.state !== "pending") throw new Error("Reservation changed.");
      if (record.creation?.boardId && record.creation.boardId !== currentBoardId) throw new Error("Board incarnation changed.");
      if (record.creation?.lifecycleRevision &&
        record.creation.lifecycleRevision !== lifecycleRevision) throw new Error("Lifecycle changed.");
      records.set(aliasId, {
        ...record,
        state: "active",
        ownerToken: "",
        ...(currentBoardId ? { currentBoardId } : {}),
      });
      return true;
    },
    async bindCreationLifecycle(aliasId, ownerToken, { boardId, lifecycleRevision } = {}) {
      const record = records.get(aliasId);
      if (!record || record.ownerToken !== ownerToken || record.state !== "pending" ||
        record.creation?.boardId !== boardId || !lifecycleRevision) return false;
      if (record.creation.lifecycleRevision && record.creation.lifecycleRevision !== lifecycleRevision) return false;
      records.set(aliasId, {
        ...record,
        creation: { ...record.creation, lifecycleRevision },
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
  let boardPublishCount = 0;
  const putHistory = [];
  let putHook = onPutAlias;
  const getBoardDoc = async (id, database) => {
    if (id === getAliasDocId("sunday")) {
      await onGetAlias?.(database, documents.get(id) ? structuredClone(documents.get(id)) : null);
    }
    const doc = documents.get(id);
    return doc ? structuredClone(doc) : null;
  };
  const getDeletedBoardAliasRevision = async (aliasId) => tombstones.get(getAliasDocId(aliasId)) || "";
  const putBoardDoc = async (doc, database) => {
    writeCount += 1;
    putHistory.push({ doc: structuredClone(doc), database });
    const result = putHook ? await putHook({ doc, database, documents }) : null;
    const existing = documents.get(doc._id);
    const tombstoneRevision = tombstones.get(doc._id) || "";
    if (result === "conflict" || (existing && doc._rev !== existing._rev) ||
      (tombstoneRevision && doc._rev) ||
      (!existing && !tombstoneRevision && doc._rev)) {
      throw Object.assign(new Error("revision conflict"), { status: 409 });
    }
    const priorGeneration = Number.parseInt(String(doc._rev || tombstoneRevision || "0").split("-")[0], 10) || 0;
    const persisted = { ...structuredClone(doc), _rev: `${priorGeneration + 1}-${writeCount}` };
    documents.set(doc._id, persisted);
    tombstones.delete(doc._id);
    committedWriteCount += 1;
    if (doc.type === "alias" && doc.docType === "board-alias") boardPublishCount += 1;
    if (result === "lost-response") throw new Error("The response was lost after commit.");
    return { rev: persisted._rev };
  };
  const completePendingBoardCreation = createPendingBoardCreationCompleter({
    durableRegistryEnabled,
    registry,
    normalizeAliasId: (value) => value.trim().toLowerCase(),
    getAliasDocId,
    getBoardDoc,
    createAliasDoc,
    putBoardDoc,
    emitBoardEvent: (...args) => events.push(args),
    invalidateBoardAliasIdsByDatabaseCache: () => {},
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
    putHistory,
    putBoardDoc,
    setOnPutAlias: (hook) => { putHook = hook; },
    completePendingBoardCreation,
    deleteAliasDoc: (aliasId = "sunday", retirementId = "delete-op") => {
      const id = getAliasDocId(aliasId);
      const current = documents.get(id);
      if (!current) return;
      const generation = Number.parseInt(String(current._rev).split("-")[0], 10) || 0;
      writeCount += 1;
      const retired = {
        ...createRetiredBoardAliasLifecycleDoc({ aliasId, database: current.database, retirementId }),
        _rev: `${generation + 1}-retired-${writeCount}`,
      };
      documents.set(id, retired);
      committedWriteCount += 1;
      return retired._rev;
    },
    deleteToTombstone: (id = getAliasDocId("sunday")) => {
      const current = documents.get(id);
      if (!current) return null;
      const generation = Number.parseInt(String(current._rev).split("-")[0], 10) || 0;
      writeCount += 1;
      documents.delete(id);
      const revision = `${generation + 1}-deleted-${writeCount}`;
      tombstones.set(id, revision);
      return revision;
    },
    events,
    registry,
    get writeCount() { return writeCount; },
    get committedWriteCount() { return committedWriteCount; },
    get boardPublishCount() { return boardPublishCount; },
    request: (database = "church-a") => ({
      params: {},
      appSession: { database },
      body: { aliasId: "Sunday", title: "Sunday Board" },
    }),
  };
};

test("the CouchDB fixture allows revisionless resurrection but rejects deleted revisions", async () => {
  const harness = createHarness();
  const id = getAliasDocId("sunday");
  const marker = createPendingBoardAliasLifecycleDoc({
    aliasId: "sunday", database: "church-a", boardId: "board-a",
    reservationId: "reservation-a", title: "Sunday Board", timestamp: 100,
  });

  await harness.putBoardDoc(marker, "church-a");
  const firstLiveRevision = harness.documents.get(id)._rev;
  assert.ok(firstLiveRevision);
  const firstTombstoneRevision = harness.deleteToTombstone(id);
  await assert.rejects(harness.putBoardDoc({ ...marker, _rev: firstLiveRevision }, "church-a"),
    (error) => error.status === 409);
  await harness.putBoardDoc(marker, "church-a");
  const secondTombstoneRevision = harness.deleteToTombstone(id);
  await assert.rejects(harness.putBoardDoc({ ...marker, _rev: firstTombstoneRevision }, "church-a"),
    (error) => error.status === 409);
  await assert.rejects(harness.putBoardDoc({ ...marker, _rev: secondTombstoneRevision }, "church-a"),
    (error) => error.status === 409);
  await harness.putBoardDoc(marker, "church-a");
  assert.equal(harness.documents.get(id).lifecycleState, "creating");
  assert.notEqual(harness.documents.get(id)._rev, secondTombstoneRevision);
});

test("first-time creation initializes a hidden marker revision before publishing board content", async () => {
  const harness = createHarness();
  const created = response();
  await harness.handler(harness.request(), created);

  assert.equal(created.statusCode, 201);
  const [placeholderWrite, boardWrite] = harness.putHistory.map(({ doc }) => doc);
  assert.equal(placeholderWrite.type, "alias-lifecycle");
  assert.equal(placeholderWrite.lifecycleState, "creating");
  assert.equal("_rev" in placeholderWrite, false);
  assert.equal("sessions" in placeholderWrite, false);
  assert.equal("currentBoardId" in placeholderWrite, false);
  assert.equal(boardWrite.type, "alias");
  assert.equal(boardWrite._rev, harness.documents.get(getAliasDocId("sunday")).creationLifecycleRevision);
  assert.equal(boardWrite.creationReservationId, placeholderWrite.reservationId);
  assert.equal(harness.boardPublishCount, 1);
});

test("recovery overlapping the original first-time request publishes one incarnation", async () => {
  const registry = createMemoryRegistry();
  const claimReached = deferred();
  const resumeOriginal = deferred();
  const claim = registry.claim.bind(registry);
  registry.claim = async (...args) => {
    const result = await claim(...args);
    claimReached.resolve();
    await resumeOriginal.promise;
    return result;
  };
  const harness = createHarness({ durableRegistryEnabled: true, registry });
  const originalResponse = response();
  const originalRequest = harness.handler(harness.request(), originalResponse);
  await claimReached.promise;

  const pending = await registry.get("sunday");
  const recovered = await harness.completePendingBoardCreation(pending);
  assert.equal(recovered.currentBoardId, pending.creation.boardId);
  resumeOriginal.resolve();
  await originalRequest;

  const alias = harness.documents.get(getAliasDocId("sunday"));
  assert.equal(alias.currentBoardId, pending.creation.boardId);
  assert.equal(harness.boardPublishCount, 1);
  assert.equal((await registry.get("sunday")).state, "active");
});

test("a delayed recovery publish cannot replace the board after deletion", async () => {
  const registry = createMemoryRegistry();
  const harness = createHarness({ durableRegistryEnabled: true, registry });
  const claim = await registry.claim("sunday", "church-a", "board-recovery", {
    creation: {
      aliasId: "sunday", title: "Sunday Board", boardId: "board-recovery",
      timestamp: 100, baseAliasRevision: "",
    },
  });
  const staleRecovery = await registry.get("sunday");
  const publishPaused = deferred();
  const resumePublish = deferred();
  let pauseOnce = true;
  harness.setOnPutAlias(async ({ doc }) => {
    if (pauseOnce && doc.type === "alias") {
      pauseOnce = false;
      publishPaused.resolve();
      await resumePublish.promise;
    }
    return null;
  });

  const delayed = harness.completePendingBoardCreation(staleRecovery);
  await publishPaused.promise;
  const retry = await harness.completePendingBoardCreation(await registry.get("sunday"));
  assert.equal(retry.currentBoardId, "board-recovery");
  const retirementRevision = harness.deleteAliasDoc("sunday", "retirement-recovery");
  assert.equal(await registry.release("sunday", {
    database: "church-a", expectedReservationId: claim.ownerToken,
  }), true);

  resumePublish.resolve();
  assert.equal(await delayed, null);
  const marker = harness.documents.get(getAliasDocId("sunday"));
  assert.equal(marker.lifecycleState, "retired");
  assert.equal(marker._rev, retirementRevision);
  assert.equal(harness.boardPublishCount, 1);
  assert.equal(await registry.get("sunday"), null);
});

test("creation against an obsolete tombstone revision cannot replace its newer tombstone", async () => {
  const registry = createMemoryRegistry();
  const claimReached = deferred();
  const resumeCreate = deferred();
  const claim = registry.claim.bind(registry);
  registry.claim = async (...args) => {
    const result = await claim(...args);
    claimReached.resolve();
    await resumeCreate.promise;
    return result;
  };
  const harness = createHarness({
    durableRegistryEnabled: true,
    registry,
    initialTombstoneRevision: "5-current-at-read",
  });
  const result = response();
  const request = harness.handler(harness.request(), result);
  await claimReached.promise;
  harness.tombstones.set(getAliasDocId("sunday"), "6-newer-tombstone");
  resumeCreate.resolve();
  await request;

  assert.equal(result.statusCode, 409);
  assert.equal(harness.documents.has(getAliasDocId("sunday")), false);
  assert.equal(harness.tombstones.get(getAliasDocId("sunday")), "6-newer-tombstone");
  assert.equal(harness.boardPublishCount, 0);
  assert.equal(await registry.get("sunday"), null);
});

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
  assert.equal(harness.boardPublishCount, 1);
  assert.equal(harness.committedWriteCount, 2);
  assert.equal(harness.events.length, 1);
});

test("a lost placeholder acknowledgement is adopted before publishing with its exact revision", async () => {
  const registry = createMemoryRegistry();
  let putOnce = true;
  const harness = createHarness({
    durableRegistryEnabled: true,
    registry,
    onPutAlias: async ({ doc }) => {
      if (putOnce && doc.type === "alias-lifecycle") {
        putOnce = false;
        return "lost-response";
      }
      return null;
    },
  });

  const first = response();
  await harness.handler(harness.request(), first);
  assert.equal(first.statusCode, 201);
  assert.equal(first.payload.alias.type, "alias");
  assert.equal(harness.committedWriteCount, 2);
  assert.equal(harness.boardPublishCount, 1);
  assert.equal(harness.registry.records.get("sunday").state, "active");
});

test("a delayed original first-time create cannot restore a retired alias after recovery and deletion", async () => {
  const registry = createMemoryRegistry();
  const placeholderWritePaused = deferred();
  const resumePlaceholderWrite = deferred();
  let pausePlaceholderOnce = true;
  const harness = createHarness({
    durableRegistryEnabled: true,
    registry,
    onPutAlias: async ({ doc }) => {
      if (pausePlaceholderOnce && doc.type === "alias-lifecycle" && doc.lifecycleState === "creating") {
        pausePlaceholderOnce = false;
        placeholderWritePaused.resolve();
        await resumePlaceholderWrite.promise;
      }
    },
  });
  const originalResponse = response();
  const originalRequest = harness.handler(harness.request(), originalResponse);

  await placeholderWritePaused.promise;
  const pending = await registry.get("sunday");
  assert.equal(pending.creation.baseAliasRevision, "");
  const recovered = await harness.completePendingBoardCreation(pending);
  assert.equal(recovered.currentBoardId, pending.creation.boardId);
  assert.equal((await registry.get("sunday")).state, "active");

  const deletionRevision = harness.deleteAliasDoc();
  assert.ok(deletionRevision);
  assert.equal(await registry.release("sunday", {
    database: "church-a",
    expectedReservationId: pending.reservationId,
  }), true);

  resumePlaceholderWrite.resolve();
  await originalRequest;
  assert.equal(originalResponse.statusCode, 409);
  const retired = harness.documents.get(getAliasDocId("sunday"));
  assert.equal(retired.lifecycleState, "retired");
  assert.equal(retired.retirementId, "delete-op");
  assert.equal(retired._rev, deletionRevision);
  assert.equal("sessions" in retired, false);
  assert.equal("title" in retired, false);
  assert.equal(harness.boardPublishCount, 1);
  assert.equal(await registry.get("sunday"), null);
});

test("a delayed creation recovery cannot write through a newer retirement marker", async () => {
  const registry = createMemoryRegistry();
  const recoveryPublishPaused = deferred();
  const resumeRecoveryPublish = deferred();
  let pauseFirstPublish = true;
  const harness = createHarness({
    durableRegistryEnabled: true,
    registry,
    onPutAlias: async ({ doc }) => {
      if (pauseFirstPublish && doc.type === "alias") {
        pauseFirstPublish = false;
        recoveryPublishPaused.resolve();
        await resumeRecoveryPublish.promise;
      }
    },
  });
  const claim = await registry.claim("sunday", "church-a", "board-recovered", {
    creation: {
      aliasId: "sunday",
      title: "Sunday Board",
      boardId: "board-recovered",
      timestamp: 100,
      baseAliasRevision: "",
    },
  });
  const staleRecovery = structuredClone(await registry.get("sunday"));
  const delayedRecovery = harness.completePendingBoardCreation(staleRecovery);
  await recoveryPublishPaused.promise;
  const recovered = await harness.completePendingBoardCreation(staleRecovery);
  assert.equal(recovered.currentBoardId, "board-recovered");
  const deletionRevision = harness.deleteAliasDoc();
  await registry.release("sunday", {
    database: "church-a",
    expectedReservationId: claim.ownerToken,
  });

  resumeRecoveryPublish.resolve();
  assert.equal(await delayedRecovery, null);
  const retired = harness.documents.get(getAliasDocId("sunday"));
  assert.equal(retired.lifecycleState, "retired");
  assert.equal(retired._rev, deletionRevision);
  assert.equal("sessions" in retired, false);
  assert.equal(harness.boardPublishCount, 1);
  assert.equal(await registry.get("sunday"), null);
});

test("legacy auth mode keeps publication fenced through deletion and permits revision-checked reuse", async () => {
  const activeReadPaused = deferred();
  const resumeActiveRead = deferred();
  let paused = false;
  const harness = createHarness({
    durableRegistryEnabled: false,
    onGetAlias: async (_database, current) => {
      if (!paused && current?.type === "alias") {
        paused = true;
        activeReadPaused.resolve();
        await resumeActiveRead.promise;
      }
    },
  });
  const first = response();
  const firstRequest = harness.handler(harness.request(), first);

  await activeReadPaused.promise;
  const initialAlias = harness.documents.get(getAliasDocId("sunday"));
  assert.equal(initialAlias.type, "alias", "the first board aggregate is durably published before its response completes");
  const retiredRevision = harness.deleteAliasDoc("sunday", "legacy-delete");
  resumeActiveRead.resolve();
  await firstRequest;

  assert.equal(first.statusCode, 409, "the delayed legacy completion observes the retired document after deletion");
  assert.equal(harness.documents.get(getAliasDocId("sunday")).lifecycleState, "retired");
  assert.equal(harness.documents.get(getAliasDocId("sunday"))._rev, retiredRevision);

  const recreated = response();
  await harness.handler(harness.request(), recreated);
  assert.equal(recreated.statusCode, 201, "the next legacy-mode creator reuses the current retirement revision");
  const activeAlias = harness.documents.get(getAliasDocId("sunday"));
  assert.equal(activeAlias.type, "alias");
  assert.notEqual(activeAlias.currentBoardId, initialAlias.currentBoardId);
  assert.equal(harness.boardPublishCount, 2);
});

test("creation cannot use a deleted document revision as a safe creation boundary", async () => {
  const registry = createMemoryRegistry();
  const harness = createHarness({
    durableRegistryEnabled: true,
    registry,
    initialTombstoneRevision: "8-prior-board-deleted",
  });
  const created = response();
  await harness.handler(harness.request("church-a"), created);

  assert.equal(created.statusCode, 409, "a physical tombstone cannot provide a revision-checked initializer");
  assert.equal(harness.documents.has(getAliasDocId("sunday")), false);
  assert.equal(harness.tombstones.get(getAliasDocId("sunday")), "8-prior-board-deleted");
  assert.equal(harness.boardPublishCount, 0);
  assert.equal(await registry.get("sunday"), null);
});

test("creation reuses the live retirement marker for the same church or a new church", async () => {
  const registry = createMemoryRegistry();
  const sameChurch = createHarness({
    durableRegistryEnabled: true,
    registry,
  });
  const sameChurchResponse = response();
  await sameChurch.handler(sameChurch.request("church-a"), sameChurchResponse);
  assert.equal(sameChurchResponse.statusCode, 201);
  const oldIncarnation = sameChurch.documents.get(getAliasDocId("sunday")).incarnationId;
  const oldReservation = await registry.get("sunday");
  const retirementRevision = sameChurch.deleteAliasDoc();
  await registry.release("sunday", {
    database: "church-a",
    expectedReservationId: oldReservation.reservationId,
  });

  const recreatedByOriginalChurch = response();
  await sameChurch.handler(sameChurch.request("church-a"), recreatedByOriginalChurch);
  assert.equal(recreatedByOriginalChurch.statusCode, 201);
  assert.notEqual(recreatedByOriginalChurch.payload.alias.incarnationId, oldIncarnation);
  const originalChurchRegistry = await registry.get("sunday");
  assert.equal(originalChurchRegistry.database, "church-a");
  const secondRetirementRevision = sameChurch.deleteAliasDoc("sunday", "delete-again");
  assert.ok(secondRetirementRevision);
  await registry.release("sunday", {
    database: "church-a",
    expectedReservationId: originalChurchRegistry.reservationId,
  });

  const otherChurch = createHarness({ durableRegistryEnabled: true, registry });
  const otherChurchResponse = response();
  await otherChurch.handler(otherChurch.request("church-b"), otherChurchResponse);
  assert.equal(otherChurchResponse.statusCode, 201);
  const newAlias = otherChurch.documents.get(getAliasDocId("sunday"));
  assert.equal(newAlias.database, "church-b");
  assert.notEqual(newAlias.incarnationId, oldIncarnation);
  assert.equal(newAlias.creationLifecycleRevision.startsWith("1-"), true);
  assert.equal((await registry.get("sunday")).database, "church-b");
  assert.equal(sameChurch.documents.get(getAliasDocId("sunday")).lifecycleState, "retired");
  assert.ok(retirementRevision);
});

test("an activation failure is recovered after restart without republishing board content", async () => {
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
  assert.equal(harness.boardPublishCount, 1);
  assert.equal(harness.committedWriteCount, 2);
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
