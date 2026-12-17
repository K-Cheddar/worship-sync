import assert from "node:assert/strict";
import test from "node:test";
import { ensureBoardAliasAggregate } from "./boardAliasMigration.js";
import { createBoardAliasAggregateStore } from "./boardAliasAggregateStore.js";

const legacyFixture = () => {
  const aliasId = "sunday";
  const database = "church-a";
  let alias = {
    _id: "alias:sunday",
    _rev: "1-alias",
    type: "alias",
    aliasId,
    database,
    currentBoardId: "board-current",
    history: ["board-old"],
    title: "Sunday",
    createdAt: 1,
  };
  const docs = new Map([
    ["board:board-current", { _id: "board:board-current", type: "board", id: "board-current", aliasId, database, createdAt: 2 }],
    ["board:board-old", { _id: "board:board-old", type: "board", id: "board-old", aliasId, database, createdAt: 1, archived: true }],
    ["post:board-current:p1", { _id: "post:board-current:p1", type: "post", aliasId, database, boardId: "board-current", text: "Current post" }],
    ["post:board-old:p2", { _id: "post:board-old:p2", type: "post", aliasId, database, boardId: "board-old", text: "Archived post" }],
  ]);
  let revision = 1;
  let conflictNextPut = false;
  return {
    getAliasDoc: async () => structuredClone(alias),
    getLegacyDocuments: async (expectedAlias, expectedDatabase) => [...docs.values()]
      .filter((doc) => doc.aliasId === expectedAlias && doc.database === expectedDatabase)
      .map((doc) => structuredClone(doc)),
    putAliasDoc: async (next) => {
      if (conflictNextPut) {
        conflictNextPut = false;
        revision += 1;
        alias = { ...alias, _rev: `${revision}-alias`, title: "Renamed during migration" };
        const error = new Error("revision conflict");
        error.status = 409;
        throw error;
      }
      if (next._rev !== alias._rev) {
        const error = new Error("revision conflict");
        error.status = 409;
        throw error;
      }
      revision += 1;
      alias = { ...structuredClone(next), _rev: `${revision}-alias` };
      return { rev: alias._rev };
    },
    deleteLegacyDocuments: async (requested) => {
      for (const doc of requested) docs.delete(doc._id);
      return { failedCount: 0 };
    },
    createBoardDoc: ({ aliasId: owner, database: db, boardId }) => ({
      _id: `board:${boardId}`,
      type: "board",
      id: boardId,
      aliasId: owner,
      database: db,
      archived: false,
    }),
    conflictNextPut: () => { conflictNextPut = true; },
    docs,
    get alias() { return structuredClone(alias); },
    args: { aliasId, database },
  };
};

const migrate = (fixture) => ensureBoardAliasAggregate({
  aliasDoc: fixture.alias,
  ...fixture.args,
  getAliasDoc: fixture.getAliasDoc,
  getLegacyDocuments: fixture.getLegacyDocuments,
  putAliasDoc: fixture.putAliasDoc,
  deleteLegacyDocuments: fixture.deleteLegacyDocuments,
  createBoardDoc: fixture.createBoardDoc,
});

test("migration keeps current and historical sessions with all their posts", async () => {
  const fixture = legacyFixture();
  const aggregate = await migrate(fixture);
  assert.equal(aggregate.schemaVersion, 2);
  assert.deepEqual(aggregate.sessions.map((session) => session.id), ["board-old", "board-current"]);
  assert.deepEqual(aggregate.sessions.find((session) => session.id === "board-old").posts.map((post) => post.text), ["Archived post"]);
  assert.deepEqual(aggregate.sessions.find((session) => session.id === "board-current").posts.map((post) => post.text), ["Current post"]);
  assert.equal(fixture.docs.size, 0);
  assert.equal(aggregate.currentBoardId, "board-current");
});

test("migration retries a stale alias revision and preserves the concurrent alias update", async () => {
  const fixture = legacyFixture();
  fixture.conflictNextPut();
  const aggregate = await migrate(fixture);
  assert.equal(aggregate.title, "Renamed during migration");
  assert.equal(aggregate.schemaVersion, 2);
  assert.equal(fixture.docs.size, 0);
});

test("a partial legacy cleanup remains marked and a later attempt finishes it", async () => {
  const fixture = legacyFixture();
  let failOnce = true;
  const deleteLegacyDocuments = async (requested) => {
    let failed = false;
    for (const doc of requested) {
      if (failOnce && doc._id === "post:board-old:p2") {
        failOnce = false;
        failed = true;
        continue;
      }
      fixture.docs.delete(doc._id);
    }
    return { failedCount: failed ? 1 : 0 };
  };
  await assert.rejects(ensureBoardAliasAggregate({
    aliasDoc: fixture.alias,
    ...fixture.args,
    getAliasDoc: fixture.getAliasDoc,
    getLegacyDocuments: fixture.getLegacyDocuments,
    putAliasDoc: fixture.putAliasDoc,
    deleteLegacyDocuments,
    createBoardDoc: fixture.createBoardDoc,
  }), /still being moved/);
  assert.equal(fixture.alias.schemaVersion, 2);
  assert.equal(fixture.alias.legacyCleanupPending, true);
  const completed = await ensureBoardAliasAggregate({
    aliasDoc: fixture.alias,
    ...fixture.args,
    getAliasDoc: fixture.getAliasDoc,
    getLegacyDocuments: fixture.getLegacyDocuments,
    putAliasDoc: fixture.putAliasDoc,
    deleteLegacyDocuments,
    createBoardDoc: fixture.createBoardDoc,
  });
  assert.equal(completed.legacyCleanupPending, undefined);
  assert.equal(fixture.docs.size, 0);
  assert.equal(completed.sessions[0].posts[0].text, "Archived post");
});

test("deletion intent survives an interrupted v1-to-v2 conversion", async () => {
  const fixture = legacyFixture();
  let failOnce = true;
  const deleteLegacyDocuments = async (requested) => {
    let failed = false;
    for (const doc of requested) {
      if (failOnce && doc._id === "post:board-old:p2") {
        failOnce = false;
        failed = true;
      } else {
        fixture.docs.delete(doc._id);
      }
    }
    return { failedCount: failed ? 1 : 0 };
  };
  const store = createBoardAliasAggregateStore({
    getAliasDoc: fixture.getAliasDoc,
    putAliasDoc: fixture.putAliasDoc,
    deleteAliasDoc: async () => ({ failedCount: 0 }),
    ensureAggregate: (aliasDoc) => ensureBoardAliasAggregate({
      aliasDoc,
      ...fixture.args,
      getAliasDoc: fixture.getAliasDoc,
      getLegacyDocuments: fixture.getLegacyDocuments,
      putAliasDoc: fixture.putAliasDoc,
      deleteLegacyDocuments,
      createBoardDoc: fixture.createBoardDoc,
    }),
  });

  await store.update("sunday", "church-a", (current) => ({
    ...current,
    deletionPending: true,
    deletionCurrentBoardId: current.currentBoardId,
    deletionRetryable: true,
  }), { expectedCurrentBoardId: "board-current", allowDeletionPending: true, ensureAggregateBeforeWrite: false });
  assert.equal(fixture.alias.deletionPending, true);

  await assert.rejects(store.update("sunday", "church-a", () => null, {
    expectedCurrentBoardId: "board-current",
    allowDeletionPending: true,
  }), /still being moved/);
  assert.equal(fixture.alias.schemaVersion, 2);
  assert.equal(fixture.alias.deletionPending, true);
  assert.equal(fixture.alias.legacyCleanupPending, true);

  const recovered = await store.update("sunday", "church-a", () => null, {
    expectedCurrentBoardId: "board-current",
    allowDeletionPending: true,
  });
  assert.equal(recovered.aliasDoc.deletionPending, true);
  assert.equal(recovered.aliasDoc.legacyCleanupPending, undefined);
  assert.equal(fixture.docs.size, 0);
});
