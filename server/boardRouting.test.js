import assert from "node:assert/strict";
import test from "node:test";
import {
  getBoardDatabaseNameForMode,
  hasBoardDatabaseSessionAccess,
  isBoardAliasReservationForGeneration,
  resolveBoardAliasDocument,
} from "./boardRouting.js";
import { createBoardAliasRegistry, BOARD_ALIAS_REGISTRY_COLLECTION } from "./boardAliasRegistry.js";

const aliasDoc = (aliasId, database) => ({
  _id: `alias:${aliasId}`,
  docType: "board-alias",
  aliasId,
  database,
});

const makeResolver = ({ state = "active", database = "church-a", document = aliasDoc("sunday", "church-a") } = {}) => {
  const calls = [];
  let recovered = false;
  const registry = {
    resolve: async () => state === "active" ? { state, database } : null,
    get: async () => state === "pending" ? { state, database } : null,
    recoverPending: async () => { recovered = true; return true; },
  };
  return {
    calls,
    wasRecovered: () => recovered,
    registry,
    getBoardDoc: async (id, databaseKey) => {
      calls.push({ id, databaseKey });
      return document;
    },
  };
};

const resolve = (resolver, authMode = "scoped") => resolveBoardAliasDocument({
  authMode,
  aliasId: "sunday",
  registry: resolver.registry,
  getBoardDoc: resolver.getBoardDoc,
  getAliasDocId: (aliasId) => `alias:${aliasId}`,
  normalizeAliasId: (aliasId) => String(aliasId).trim().toLowerCase(),
});

test("public alias routing reads only the server-indexed tenant database", async () => {
  const resolver = makeResolver();
  assert.deepEqual(await resolve(resolver), aliasDoc("sunday", "church-a"));
  assert.deepEqual(resolver.calls, [{ id: "alias:sunday", databaseKey: "church-a" }]);
});

test("pending alias reservation is repaired only after its document matches the reserved owner", async () => {
  const resolver = makeResolver({ state: "pending" });
  assert.deepEqual(await resolve(resolver), aliasDoc("sunday", "church-a"));
  assert.equal(resolver.wasRecovered(), true);

  const mismatched = makeResolver({ state: "pending", document: aliasDoc("sunday", "church-b") });
  assert.equal(await resolve(mismatched), null);
  assert.equal(mismatched.wasRecovered(), false);
});

test("pending alias recovery records the current board generation", async () => {
  const document = { ...aliasDoc("sunday", "church-a"), currentBoardId: "board-pending" };
  const recoveryArgs = [];
  const registry = {
    resolve: async () => null,
    get: async () => ({ state: "pending", database: "church-a" }),
    recoverPending: async (...args) => { recoveryArgs.push(args); return true; },
  };
  await resolveBoardAliasDocument({
    authMode: "scoped",
    aliasId: "sunday",
    registry,
    getBoardDoc: async () => document,
    getAliasDocId: (aliasId) => `alias:${aliasId}`,
    normalizeAliasId: (aliasId) => String(aliasId).trim().toLowerCase(),
  });

  assert.deepEqual(recoveryArgs, [["sunday", "church-a", "board-pending", undefined, { lifecycleRevision: undefined }]]);
});

test("interrupted creation repairs only the exact persisted board generation", async () => {
  const registryDocuments = new Map();
  const registry = createBoardAliasRegistry({
    getDoc: async (collection, id) => {
      assert.equal(collection, BOARD_ALIAS_REGISTRY_COLLECTION);
      const record = registryDocuments.get(id);
      return record ? { ...record } : null;
    },
    setDoc: async (_collection, id, record) => registryDocuments.set(id, { ...record }),
    deleteDoc: async (_collection, id) => registryDocuments.delete(id),
    id: () => "reservation-original",
  });
  const reservation = await registry.claim("sunday", "church-a", "board-original");
  const alias = { ...aliasDoc("sunday", "church-a"), currentBoardId: "board-replacement" };
  const resolve = () => resolveBoardAliasDocument({
    authMode: "scoped",
    aliasId: "sunday",
    registry,
    getBoardDoc: async () => alias,
    getAliasDocId: (aliasId) => `alias:${aliasId}`,
    normalizeAliasId: (aliasId) => String(aliasId).trim().toLowerCase(),
  });

  assert.equal(await resolve(), null);
  assert.equal((await registry.get("sunday")).state, "pending");

  alias.currentBoardId = "board-original";
  assert.deepEqual(await resolve(), alias);
  const recovered = await registry.get("sunday");
  assert.equal(recovered.state, "active");
  assert.equal(recovered.currentBoardId, "board-original");
  assert.equal(recovered.reservationId, reservation.ownerToken);
  assert.equal(recovered.ownerToken, "");
});

test("pending read repair does not expose an alias after its reservation changes", async () => {
  const pending = {
    state: "pending",
    database: "church-a",
    currentBoardId: "board-original",
    reservationId: "reservation-original",
  };
  let currentOwner = null;
  const registry = {
    resolve: async () => currentOwner,
    get: async () => pending,
    recoverPending: async (_aliasId, _database, _boardId, reservationId) => {
      assert.equal(reservationId, "reservation-original");
      currentOwner = {
        state: "active",
        database: "church-a",
        currentBoardId: "board-replacement",
        reservationId: "reservation-replacement",
      };
      return false;
    },
  };

  const resolved = await resolveBoardAliasDocument({
    authMode: "scoped",
    aliasId: "sunday",
    registry,
    getBoardDoc: async () => ({ ...aliasDoc("sunday", "church-a"), currentBoardId: "board-original" }),
    getAliasDocId: (aliasId) => `alias:${aliasId}`,
    normalizeAliasId: (aliasId) => String(aliasId).trim().toLowerCase(),
  });

  assert.equal(resolved, null);
  assert.equal(currentOwner.reservationId, "reservation-replacement");
});

test("spoofed or malformed alias ownership is rejected", async () => {
  const wrongDatabase = makeResolver({ document: aliasDoc("sunday", "church-b") });
  assert.equal(await resolve(wrongDatabase), null);

  const wrongAlias = makeResolver({ document: aliasDoc("sunday-elsewhere", "church-a") });
  assert.equal(await resolve(wrongAlias), null);
});

test("public routing does not expose one winner from an unresolved CouchDB conflict", async () => {
  const conflicted = makeResolver({
    document: { ...aliasDoc("sunday", "church-a"), _conflicts: ["2-competing-alias"] },
  });
  assert.equal(await resolve(conflicted), null);
  assert.equal(await resolve(conflicted, "legacy"), null);
});

test("legacy alias resolution remains on the shared database", async () => {
  const resolver = makeResolver();
  assert.deepEqual(await resolve(resolver, "legacy"), aliasDoc("sunday", "church-a"));
  assert.deepEqual(resolver.calls, [{ id: "alias:sunday", databaseKey: undefined }]);
});

test("board names derive from the canonical church key and legacy stays shared", () => {
  assert.equal(getBoardDatabaseNameForMode("scoped", "Church-A"), "worship-sync-$boards-church-a");
  assert.equal(getBoardDatabaseNameForMode("legacy", "Church-A"), "worship-sync-boards");
});

test("admin route authorization binds the resolved board to the validated app session", () => {
  assert.equal(hasBoardDatabaseSessionAccess({ database: "church-a" }, "church-a"), true);
  assert.equal(hasBoardDatabaseSessionAccess({ database: "church-a" }, "church-b"), false);
  assert.equal(hasBoardDatabaseSessionAccess({ database: "church-a" }, undefined), false);
  assert.equal(hasBoardDatabaseSessionAccess(null, "church-a"), false);
});

test("stale deletion can only resume against the reserved board generation", () => {
  const reservation = {
    state: "active",
    database: "church-a",
    currentBoardId: "board-original",
    reservationId: "reservation-original",
  };

  assert.equal(isBoardAliasReservationForGeneration(reservation, "church-a", "board-original"), true);
  assert.equal(isBoardAliasReservationForGeneration(reservation, "church-b", "board-original"), false);
  assert.equal(isBoardAliasReservationForGeneration(reservation, "church-a", "board-replacement"), false);
  assert.equal(isBoardAliasReservationForGeneration({ ...reservation, currentBoardId: undefined }, "church-a", "board-original"), false);
});
