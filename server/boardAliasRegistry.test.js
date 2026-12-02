import assert from "node:assert/strict";
import test from "node:test";
import { createBoardAliasRegistry, BOARD_ALIAS_REGISTRY_COLLECTION } from "./boardAliasRegistry.js";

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
  await registry.release("sunday", { ownerToken: "another-operation" });
  assert.ok(await registry.get("sunday"));
  await registry.release("sunday", { ownerToken: claim.ownerToken });
  assert.equal(await registry.get("sunday"), null);
});

test("migration registry backfill is idempotent and reports conflicting ownership", async () => {
  const { registry } = memoryStore();
  assert.deepEqual(await registry.registerExisting("youth", "worship-sync-church-a"), { registered: true });
  assert.equal((await registry.registerExisting("youth", "worship-sync-church-a")).registered, false);
  const conflict = await registry.registerExisting("youth", "worship-sync-church-b");
  assert.equal(conflict.conflict, true);
});
