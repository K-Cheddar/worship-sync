import assert from "node:assert/strict";
import test from "node:test";
import { createBoardAliasAggregateStore } from "./boardAliasAggregateStore.js";
import { rotateAliasDoc } from "./boardService.js";

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

const createFakeCouch = () => {
  let revision = 1;
  let alias = {
    _id: "alias:sunday",
    _rev: "1-a",
    aliasId: "sunday",
    database: "church-a",
    currentBoardId: "board-a",
    history: [],
    schemaVersion: 2,
    sessions: [{ id: "board-a", posts: [] }],
  };
  return {
    get: async () => alias ? structuredClone(alias) : null,
    put: async (next) => {
      if (!alias || next._rev !== alias._rev) {
        const error = new Error("revision conflict");
        error.status = 409;
        throw error;
      }
      revision += 1;
      alias = { ...structuredClone(next), _rev: `${revision}-a` };
      return { rev: alias._rev };
    },
    remove: async (current) => {
      if (!alias || current._rev !== alias._rev) return { failedCount: 1 };
      alias = null;
      return { failedCount: 0 };
    },
    read: () => alias && structuredClone(alias),
  };
};

const makeStore = (couch) => createBoardAliasAggregateStore({
  getAliasDoc: couch.get,
  putAliasDoc: couch.put,
  deleteAliasDoc: couch.remove,
});

test("a delayed writer cannot commit after alias deletion wins", async () => {
  const couch = createFakeCouch();
  const writerStore = makeStore(couch);
  const deletionStore = makeStore(couch); // separate server instance
  const reachedTransform = deferred();
  const resumeWriter = deferred();

  const writer = writerStore.update("sunday", "church-a", async (current) => {
    reachedTransform.resolve();
    await resumeWriter.promise;
    return {
      ...current,
      sessions: [{ ...current.sessions[0], posts: [{ _id: "post:late" }] }],
    };
  }, { expectedCurrentBoardId: "board-a" });

  await reachedTransform.promise;
  await deletionStore.update("sunday", "church-a", (current) => ({
    ...current,
    deletionPending: true,
    deletionCurrentBoardId: current.currentBoardId,
  }), { expectedCurrentBoardId: "board-a", allowDeletionPending: true });
  const deletion = await deletionStore.remove("sunday", "church-a", {
    authorizedBoardIds: ["board-a"],
  });
  assert.equal(deletion.deleted, true);
  resumeWriter.resolve();
  assert.equal(await writer, null);
  assert.equal(couch.read(), null);
});

test("a writer that commits before deletion is included in the deleted aggregate", async () => {
  const couch = createFakeCouch();
  const writerStore = makeStore(couch);
  const deletionStore = makeStore(couch);
  await writerStore.update("sunday", "church-a", (current) => ({
    ...current,
    sessions: [{ ...current.sessions[0], posts: [{ _id: "post:committed" }] }],
  }), { expectedCurrentBoardId: "board-a" });

  await deletionStore.update("sunday", "church-a", (current) => ({
    ...current,
    deletionPending: true,
    deletionCurrentBoardId: current.currentBoardId,
  }), { expectedCurrentBoardId: "board-a", allowDeletionPending: true });
  const deletion = await deletionStore.remove("sunday", "church-a", {
    authorizedBoardIds: ["board-a"],
  });
  assert.equal(deletion.deleted, true);
  assert.deepEqual(deletion.deletedDoc.sessions[0].posts, [{ _id: "post:committed" }]);
  assert.equal(couch.read(), null);
});

test("a stale deletion cannot remove a session rotated before its delete commit", async () => {
  const couch = createFakeCouch();
  const writerStore = makeStore(couch);
  const deletionStore = makeStore(couch);
  await writerStore.update("sunday", "church-a", (current) => ({
    ...current,
    currentBoardId: "board-b",
    history: ["board-a"],
    sessions: [
      ...current.sessions,
      { id: "board-b", posts: [] },
    ],
  }), { expectedCurrentBoardId: "board-a" });

  await assert.rejects(deletionStore.update("sunday", "church-a", (current) => ({
    ...current,
    deletionPending: true,
    deletionCurrentBoardId: current.currentBoardId,
  }), { expectedCurrentBoardId: "board-a", allowDeletionPending: true }), { statusCode: 409 });
  assert.equal(couch.read().currentBoardId, "board-b");
});

test("concurrent instance updates retry on the winning Couch revision", async () => {
  const couch = createFakeCouch();
  const readGate = deferred();
  let reads = 0;
  const gatedCouch = {
    ...couch,
    get: async (...args) => {
      const snapshot = await couch.get(...args);
      reads += 1;
      if (reads <= 2) {
        if (reads === 2) readGate.resolve();
        await readGate.promise;
      }
      return snapshot;
    },
  };
  const gatedStores = [makeStore(gatedCouch), makeStore(gatedCouch)];
  await Promise.all(gatedStores.map((store, index) => store.update(
    "sunday",
    "church-a",
    (current) => ({
      ...current,
      sessions: [{
        ...current.sessions[0],
        posts: [...current.sessions[0].posts, { _id: `post:${index}` }],
      }],
    }),
    { expectedCurrentBoardId: "board-a" },
  )));
  assert.deepEqual(couch.read().sessions[0].posts.map((post) => post._id).sort(), ["post:0", "post:1"]);
});

test("a failed rotation write leaves the old session authoritative and retry rotates once", async () => {
  const couch = createFakeCouch();
  const store = makeStore({
    ...couch,
    put: async () => { throw new Error("CouchDB is temporarily unavailable."); },
  });
  await assert.rejects(store.update("sunday", "church-a", (current) =>
    rotateAliasDoc({ aliasDoc: current, nextBoardId: "board-b" }),
  { expectedCurrentBoardId: "board-a" }), /temporarily unavailable/);
  assert.equal(couch.read().currentBoardId, "board-a");

  await makeStore(couch).update("sunday", "church-a", (current) =>
    rotateAliasDoc({ aliasDoc: current, nextBoardId: "board-b" }),
  { expectedCurrentBoardId: "board-a" });
  assert.equal(couch.read().currentBoardId, "board-b");
  assert.deepEqual(couch.read().history, ["board-a"]);
  assert.equal(couch.read().sessions.length, 2);
});

test("a lost rotation acknowledgement does not create a duplicate session on retry", async () => {
  const couch = createFakeCouch();
  const store = makeStore({
    ...couch,
    put: async (next) => {
      await couch.put(next);
      throw new Error("The rotation response was lost after commit.");
    },
  });
  await assert.rejects(store.update("sunday", "church-a", (current) =>
    rotateAliasDoc({ aliasDoc: current, nextBoardId: "board-b" }),
  { expectedCurrentBoardId: "board-a" }), /response was lost/);
  assert.equal(couch.read().currentBoardId, "board-b");
  assert.equal(couch.read().sessions.length, 2);

  await assert.rejects(makeStore(couch).update("sunday", "church-a", (current) =>
    rotateAliasDoc({ aliasDoc: current, nextBoardId: "board-c" }),
  { expectedCurrentBoardId: "board-a" }), { statusCode: 409 });
  assert.equal(couch.read().currentBoardId, "board-b");
  assert.equal(couch.read().sessions.length, 2);
});

test("concurrent rotations of the same session produce one next session", async () => {
  const couch = createFakeCouch();
  const readGate = deferred();
  let reads = 0;
  const gatedCouch = {
    ...couch,
    get: async (...args) => {
      const snapshot = await couch.get(...args);
      reads += 1;
      if (reads <= 2) {
        if (reads === 2) readGate.resolve();
        await readGate.promise;
      }
      return snapshot;
    },
  };
  const stores = [makeStore(gatedCouch), makeStore(gatedCouch)];
  const results = await Promise.allSettled(stores.map((store, index) => store.update(
    "sunday",
    "church-a",
    (current) => rotateAliasDoc({ aliasDoc: current, nextBoardId: `board-${index}` }),
    { expectedCurrentBoardId: "board-a" },
  )));

  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
  assert.equal(couch.read().history.filter((id) => id === "board-a").length, 1);
  assert.equal(couch.read().sessions.length, 2);
  assert.notEqual(couch.read().currentBoardId, "board-a");
});
