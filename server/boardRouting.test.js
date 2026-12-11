import assert from "node:assert/strict";
import test from "node:test";
import {
  getBoardDatabaseNameForMode,
  hasBoardDatabaseSessionAccess,
  resolveBoardAliasDocument,
} from "./boardRouting.js";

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

test("spoofed or malformed alias ownership is rejected", async () => {
  const wrongDatabase = makeResolver({ document: aliasDoc("sunday", "church-b") });
  assert.equal(await resolve(wrongDatabase), null);

  const wrongAlias = makeResolver({ document: aliasDoc("sunday-elsewhere", "church-a") });
  assert.equal(await resolve(wrongAlias), null);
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
