import assert from "node:assert/strict";
import test from "node:test";
import { createBoardAliasRegistry, BOARD_ALIAS_REGISTRY_COLLECTION } from "./boardAliasRegistry.js";
import { filterBoardDocumentsForGeneration } from "./boardBulkDelete.js";
import { isBoardAliasReservationForGeneration } from "./boardRouting.js";

const memoryStore = () => {
  const records = new Map();
  return {
    records,
    registry: createBoardAliasRegistry({
      getDoc: async (collection, id) => {
        assert.equal(collection, BOARD_ALIAS_REGISTRY_COLLECTION);
        const value = records.get(id);
        return value ? { ...value } : null;
      },
      setDoc: async (_collection, id, value) => records.set(id, { ...value }),
      deleteDoc: async (_collection, id) => records.delete(id),
      id: (() => { let next = 0; return () => `owner-${++next}`; })(),
    }),
  };
};

test("alias ownership remains globally unique and resolves only after activation", async () => {
  const { registry } = memoryStore();
  const claim = await registry.claim("easter", "worship-sync-church-a");
  assert.equal(claim.claimed, true);
  assert.equal(await registry.resolve("easter"), null);
  await registry.activate("easter", claim.ownerToken);
  assert.equal((await registry.resolve("easter")).database, "worship-sync-church-a");
  const duplicate = await registry.claim("easter", "worship-sync-church-b");
  assert.equal(duplicate.claimed, false);
  assert.equal(duplicate.owner.database, "worship-sync-church-a");
});

test("failed alias creation can release only its own reservation", async () => {
  const { registry } = memoryStore();
  const claim = await registry.claim("sunday", "worship-sync-church-a");
  assert.equal(await registry.release("sunday", {
    ownerToken: "another-operation",
    expectedReservationId: claim.ownerToken,
  }), false);
  assert.ok(await registry.get("sunday"));
  assert.equal(await registry.release("sunday", {
    ownerToken: claim.ownerToken,
    expectedReservationId: claim.ownerToken,
  }), true);
  assert.equal(await registry.get("sunday"), null);
});

test("interrupted alias deletion releases only the exact active reservation before reuse", async () => {
  const { registry } = memoryStore();
  const original = await registry.claim("sunday", "worship-sync-church-a");
  await registry.activate("sunday", original.ownerToken);

  const blocked = await registry.claim("sunday", "worship-sync-church-a");
  assert.equal(blocked.claimed, false);
  assert.equal(blocked.owner.reservationId, original.ownerToken);
  assert.equal(await registry.release("sunday", {
    database: "worship-sync-church-a",
    expectedReservationId: "stale-reservation",
  }), false);
  assert.equal((await registry.get("sunday")).state, "active");
  assert.equal(await registry.release("sunday", {
    database: "worship-sync-church-a",
    expectedReservationId: original.ownerToken,
  }), true);
  const recovered = await registry.claim("sunday", "worship-sync-church-b");
  assert.equal(recovered.claimed, true);
});

test("alias reservation keeps its board generation current before deletion recovery", async () => {
  const { registry } = memoryStore();
  const original = await registry.claim("sunday", "worship-sync-church-a", "board-original");
  await registry.activate("sunday", original.ownerToken);

  assert.equal(await registry.setCurrentBoardId("sunday", {
    database: "worship-sync-church-a",
    expectedReservationId: "stale-reservation",
    currentBoardId: "board-replacement",
  }), false);
  assert.equal((await registry.get("sunday")).currentBoardId, "board-original");

  assert.equal(await registry.setCurrentBoardId("sunday", {
    database: "worship-sync-church-a",
    expectedReservationId: original.ownerToken,
    currentBoardId: "board-replacement",
  }), true);
  assert.equal((await registry.get("sunday")).currentBoardId, "board-replacement");

  assert.equal(await registry.release("sunday", {
    database: "worship-sync-church-a",
    expectedReservationId: "stale-reservation",
  }), false);
  assert.equal((await registry.get("sunday")).reservationId, original.ownerToken);
});

test("a delayed cleanup cannot delete or release a recreated alias generation", async () => {
  const { registry } = memoryStore();
  const original = await registry.claim("sunday", "worship-sync-church-a", "board-original");
  await registry.activate("sunday", original.ownerToken);
  assert.equal(await registry.release("sunday", {
    database: "worship-sync-church-a",
    expectedReservationId: original.ownerToken,
  }), true);

  const replacement = await registry.claim("sunday", "worship-sync-church-b", "board-replacement");
  await registry.activate("sunday", replacement.ownerToken);
  const persistedBoardDocs = [
    { _id: "board:replacement", type: "board", id: "board-replacement" },
    { _id: "post:replacement:1", type: "post", boardId: "board-replacement" },
  ];

  assert.equal(isBoardAliasReservationForGeneration(
    await registry.get("sunday"),
    "worship-sync-church-b",
    "board-original",
  ), false);
  assert.deepEqual(
    filterBoardDocumentsForGeneration(persistedBoardDocs, "board-original"),
    [],
  );
  assert.equal(await registry.release("sunday", {
    database: "worship-sync-church-b",
    expectedReservationId: original.ownerToken,
  }), false);
  assert.equal((await registry.get("sunday")).reservationId, replacement.ownerToken);
  assert.equal((await registry.get("sunday")).currentBoardId, "board-replacement");
});

test("migration registry backfill is idempotent and reports conflicting ownership", async () => {
  const { registry } = memoryStore();
  assert.deepEqual(await registry.registerExisting("youth", "worship-sync-church-a"), { registered: true });
  assert.equal((await registry.registerExisting("youth", "worship-sync-church-a")).registered, false);
  const conflict = await registry.registerExisting("youth", "worship-sync-church-b");
  assert.equal(conflict.conflict, true);
});
