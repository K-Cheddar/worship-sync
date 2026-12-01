import test from "node:test";
import assert from "node:assert/strict";
import {
  ensureWorshipSyncContentDatabase,
  provisionInitialOutlineDocuments,
  toWorshipSyncContentDbName,
} from "./couchContentDatabase.js";

test("toWorshipSyncContentDbName prefixes worship-sync-", () => {
  assert.equal(
    toWorshipSyncContentDbName("church_abc"),
    "worship-sync-church_abc",
  );
});

test("toWorshipSyncContentDbName leaves an already-prefixed name alone", () => {
  assert.equal(
    toWorshipSyncContentDbName("worship-sync-eliathah"),
    "worship-sync-eliathah",
  );
});

test("toWorshipSyncContentDbName matches the client's lowercase database identity", () => {
  assert.equal(toWorshipSyncContentDbName("Eliathah"), "worship-sync-eliathah");
  assert.equal(toWorshipSyncContentDbName("WORSHIP-SYNC-Eliathah"), "worship-sync-eliathah");
});

test("toWorshipSyncContentDbName rejects unsafe keys", () => {
  assert.throws(() => toWorshipSyncContentDbName("../evil"), /Invalid/);
  assert.throws(() => toWorshipSyncContentDbName(""), /Invalid/);
  assert.throws(() => toWorshipSyncContentDbName("has space"), /Invalid/);
});

test("ensureWorshipSyncContentDatabase PUTs the remote database", async () => {
  const calls = [];
  const request = async (options) => {
    calls.push(options);
    return { status: 201, data: { ok: true } };
  };

  const result = await ensureWorshipSyncContentDatabase("church_new", {
    host: "db.example.com",
    user: "admin",
    password: "secret",
    request,
  });

  assert.equal(result.dbName, "worship-sync-church_new");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "PUT");
  assert.equal(calls[0].url, "https://db.example.com/worship-sync-church_new");
  assert.match(calls[0].headers.Authorization, /^Basic /);
});

test("ensureWorshipSyncContentDatabase treats 412 as already present", async () => {
  const request = async () => {
    const error = new Error("Precondition Failed");
    error.response = { status: 412, data: { error: "file_exists" } };
    throw error;
  };

  const result = await ensureWorshipSyncContentDatabase("church_existing", {
    host: "db.example.com",
    user: "admin",
    password: "secret",
    request,
  });

  assert.equal(result.dbName, "worship-sync-church_existing");
  assert.equal(result.created, false);
});

test("ensureWorshipSyncContentDatabase fails closed when CouchDB is unset", async () => {
  await assert.rejects(
    () =>
      ensureWorshipSyncContentDatabase("church_x", {
        host: "",
        user: "admin",
        password: "secret",
        request: async () => {
          throw new Error("should not call");
        },
      }),
    /not configured/i,
  );
});

test("provisions an initial outline and registry before controllers receive access", async () => {
  const docs = new Map();
  const calls = [];
  const request = async (options) => {
    calls.push(options);
    const id = decodeURIComponent(options.url.split("/").at(-1));
    if (options.method === "GET") {
      return docs.has(id)
        ? { status: 200, data: docs.get(id) }
        : { status: 404, data: { error: "not_found" } };
    }
    if (docs.has(id)) return { status: 409, data: { error: "conflict" } };
    docs.set(id, { ...options.data, _rev: "1-created" });
    return { status: 201, data: { ok: true } };
  };

  const result = await provisionInitialOutlineDocuments("church_new", {
    host: "db.example.com",
    user: "admin",
    password: "secret",
    request,
    createdAt: "2026-11-30T12:00:00.000Z",
  });

  assert.equal(result.dbName, "worship-sync-church_new");
  assert.deepEqual([...docs.keys()], ["New Outline", "ItemLists"]);
  assert.deepEqual(docs.get("New Outline"), {
    _id: "New Outline",
    name: "New Outline",
    items: [],
    overlays: [],
    createdAt: "2026-11-30T12:00:00.000Z",
    updatedAt: "2026-11-30T12:00:00.000Z",
    docType: "itemListDetails",
    _rev: "1-created",
  });
  assert.deepEqual(docs.get("ItemLists").itemLists, [{ _id: "New Outline", name: "New Outline" }]);
  assert.equal(docs.get("ItemLists").activeList._id, "New Outline");
  assert.deepEqual(calls.filter(({ method }) => method === "PUT").map(({ url }) => url.split("/").at(-1)), [
    "New%20Outline",
    "ItemLists",
  ]);
  assert.ok(calls.filter(({ method }) => method === "PUT").every(({ headers }) => headers["If-None-Match"] === "*"));
});

test("finishes a partial initial provision after a retry generates new timestamps without rewriting completed documents", async () => {
  const docs = new Map();
  let failRegistryPut = true;
  let outlinePuts = 0;
  let registryPuts = 0;
  const request = async (options) => {
    const id = decodeURIComponent(options.url.split("/").at(-1));
    if (options.method === "GET") {
      return docs.has(id)
        ? { status: 200, data: docs.get(id) }
        : { status: 404, data: { error: "not_found" } };
    }
    if (id === "ItemLists" && failRegistryPut) {
      failRegistryPut = false;
      throw new Error("temporary CouchDB failure");
    }
    if (id === "New Outline") outlinePuts += 1;
    if (id === "ItemLists") registryPuts += 1;
    docs.set(id, { ...options.data, _rev: "1-created" });
    return { status: 201, data: { ok: true } };
  };

  const firstRequest = {
    host: "db.example.com",
    user: "admin",
    password: "secret",
    request,
    createdAt: "2026-11-30T12:00:00.000Z",
  };
  await assert.rejects(provisionInitialOutlineDocuments("church_retry", firstRequest), /temporary CouchDB failure/);
  await provisionInitialOutlineDocuments("church_retry", {
    ...firstRequest,
    createdAt: "2026-11-30T12:01:00.000Z",
  });

  assert.equal(outlinePuts, 1);
  assert.equal(registryPuts, 1);
  assert.equal(docs.get("New Outline").createdAt, "2026-11-30T12:00:00.000Z");
  assert.ok(docs.has("ItemLists"));
});

test("does not rewrite completed registry content when a retry supplies another timestamp", async () => {
  const docs = new Map();
  let puts = 0;
  const request = async (options) => {
    const id = decodeURIComponent(options.url.split("/").at(-1));
    if (options.method === "GET") {
      return docs.has(id)
        ? { status: 200, data: docs.get(id) }
        : { status: 404, data: { error: "not_found" } };
    }
    puts += 1;
    docs.set(id, { ...options.data, _rev: "1-created" });
    return { status: 201, data: { ok: true } };
  };

  await provisionInitialOutlineDocuments("church_retry", {
    host: "db.example.com", user: "admin", password: "secret", request,
    createdAt: "2026-11-30T12:00:00.000Z",
  });
  await provisionInitialOutlineDocuments("church_retry", {
    host: "db.example.com", user: "admin", password: "secret", request,
    createdAt: "2026-11-30T12:01:00.000Z",
  });

  assert.equal(puts, 2);
  assert.equal(docs.get("ItemLists").createdAt, "2026-11-30T12:00:00.000Z");
});

test("does not overwrite a pre-existing initial outline with different content", async () => {
  const request = async (options) => {
    if (options.method === "GET" && decodeURIComponent(options.url.split("/").at(-1)) === "New Outline") {
      return { status: 200, data: { _id: "New Outline", name: "Operator outline" } };
    }
    throw new Error("unexpected request");
  };

  await assert.rejects(
    provisionInitialOutlineDocuments("church_existing", {
      host: "db.example.com", user: "admin", password: "secret", request,
    }),
    /already exists with different content/,
  );
});
