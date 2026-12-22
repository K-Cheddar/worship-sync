import assert from "node:assert/strict";
import test from "node:test";
import { createBoardAliasRegistry, BOARD_ALIAS_REGISTRY_COLLECTION } from "./boardAliasRegistry.js";

const memoryRegistry = () => {
  const records = new Map();
  let sequence = 0;
  return {
    records,
    registry: createBoardAliasRegistry({
      getDoc: async (collection, id) => {
        assert.equal(collection, BOARD_ALIAS_REGISTRY_COLLECTION);
        return records.has(id) ? structuredClone(records.get(id)) : null;
      },
      setDoc: async (_collection, id, document) => records.set(id, structuredClone(document)),
      deleteDoc: async (_collection, id) => records.delete(id),
      now: () => 100,
      id: () => `token-${++sequence}`,
    }),
  };
};

test("alias reservations are exclusive and public resolution starts after activation", async () => {
  const { registry } = memoryRegistry();
  const first = await registry.claim("sunday", "church-a", "board-a", {
    creation: { title: "Sunday", boardId: "board-a" },
  });
  assert.equal(first.claimed, true);
  assert.equal(await registry.resolve("sunday"), null);
  assert.equal((await registry.claim("sunday", "church-b", "board-b")).claimed, false);
  await registry.activate("sunday", first.ownerToken);
  assert.deepEqual(await registry.resolve("sunday"), {
    aliasId: "sunday",
    database: "church-a",
    currentBoardId: "board-a",
    creation: { title: "Sunday", boardId: "board-a" },
    ownerToken: "",
    reservationId: first.ownerToken,
    state: "active",
    updatedAt: 100,
  });
});

test("a failed create can release only its own pending reservation", async () => {
  const { registry } = memoryRegistry();
  const first = await registry.claim("sunday", "church-a", "board-a");
  const second = await registry.claim("sunday", "church-a", "board-b");
  assert.equal(second.claimed, false);
  assert.equal(await registry.release("sunday", {
    ownerToken: "other-token",
    database: "church-a",
    expectedReservationId: first.ownerToken,
  }), false);
  assert.equal(await registry.release("sunday", {
    ownerToken: first.ownerToken,
    database: "church-a",
    expectedReservationId: first.ownerToken,
  }), true);
  assert.equal(await registry.get("sunday"), null);
});

test("a pending creation can be recovered only for its reserved board identity", async () => {
  const { registry } = memoryRegistry();
  const reservation = await registry.claim("sunday", "church-a", "board-a", {
    creation: { title: "Sunday", boardId: "board-a" },
  });
  assert.equal(await registry.recoverPending("sunday", "church-a", "board-other", reservation.ownerToken), false);
  assert.equal(await registry.recoverPending("sunday", "church-a", "board-a", reservation.ownerToken), true);
  assert.equal((await registry.resolve("sunday")).currentBoardId, "board-a");
});

test("pending reservation recovery can adopt a later Couch session after verifying its lineage", async () => {
  const { registry } = memoryRegistry();
  const reservation = await registry.claim("sunday", "church-a", "board-created");
  assert.equal(await registry.recoverPending("sunday", "church-a", "board-rotated", reservation.ownerToken), false);
  assert.equal(await registry.recoverPending(
    "sunday", "church-a", "board-rotated", reservation.ownerToken,
    { allowGenerationAdvance: true },
  ), true);
  assert.equal((await registry.resolve("sunday")).currentBoardId, "board-rotated");
});

test("deletion intent uses the Couch generation and is not fenced by a stale registry pointer", async () => {
  const { registry } = memoryRegistry();
  const reservation = await registry.claim("sunday", "church-a", "board-old");
  await registry.activate("sunday", reservation.ownerToken);
  const result = await registry.beginDeletion("sunday", {
    database: "church-a",
    expectedReservationId: reservation.ownerToken,
    expectedCurrentBoardId: "board-current-from-couch",
    boardIds: ["board-current-from-couch", "board-old"],
  });
  assert.equal(result.started, true);
  assert.equal(result.deletion.expectedCurrentBoardId, "board-current-from-couch");
  assert.equal((await registry.get("sunday")).state, "deleting");
});

test("a deleting reservation blocks reuse until exact deletion completion", async () => {
  const { registry } = memoryRegistry();
  const first = await registry.claim("sunday", "church-a", "board-a");
  await registry.activate("sunday", first.ownerToken);
  const deletion = await registry.beginDeletion("sunday", {
    database: "church-a",
    expectedReservationId: first.ownerToken,
    expectedCurrentBoardId: "board-a",
    boardIds: ["board-a"],
  });
  assert.equal((await registry.claim("sunday", "church-a", "board-b")).claimed, false);
  assert.equal(await registry.release("sunday", {
    database: "church-a",
    expectedReservationId: first.ownerToken,
    expectedDeletionId: "stale-deletion",
  }), false);
  assert.equal(await registry.release("sunday", {
    database: "church-a",
    expectedReservationId: first.ownerToken,
    expectedDeletionId: deletion.deletionId,
  }), true);
  assert.equal((await registry.claim("sunday", "church-a", "board-b")).claimed, true);
});

test("registerExisting does not replace a conflicting or deleting owner", async () => {
  const { registry } = memoryRegistry();
  assert.equal((await registry.registerExisting("youth", "church-a", "board-a")).registered, true);
  assert.equal((await registry.registerExisting("youth", "church-a", "board-a")).registered, false);
  assert.equal((await registry.registerExisting("youth", "church-b", "board-b")).conflict, true);
});
