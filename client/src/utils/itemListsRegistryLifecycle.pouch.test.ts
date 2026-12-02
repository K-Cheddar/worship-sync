import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import type { DBItemLists, ItemList } from "../types";
import { loadItemListsDoc } from "./controllerBootstrapDocs";
import {
  persistItemListsRegistry,
  registrySnapshot,
} from "./persistItemListsRegistry";

const databases: PouchDB.Database[] = [];
let next = 0;
const database = (label: string) => {
  const db = new PouchDB(`item-lists-registry-${label}-${++next}`);
  databases.push(db);
  return db;
};

const outline = (id: string, name = id): ItemList => ({ _id: id, name });
const listIds = (doc: DBItemLists) => (doc.itemLists ?? []).map(({ _id }) => _id);
const registryWrites = (spy: jest.SpyInstance) =>
  spy.mock.calls.filter(([doc]) => (doc as { _id?: string })?._id === "ItemLists").length;
const liveLeaves = async (db: PouchDB.Database, id: string) => {
  const doc = await db.get<DBItemLists & { _conflicts?: string[] }>(id, { conflicts: true });
  return 1 + (doc._conflicts?.length ?? 0);
};

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.destroy()));
});

it("shows the former idle startup branches and keeps passive startup read-only on replicas", async () => {
  const oldA = database("old-a");
  const oldB = database("old-b");
  const oldRemote = database("old-remote");
  const oldBootstrap = async (db: PouchDB.Database, createdAt: string) => {
    const service = outline("New Outline", "New Outline");
    await db.put({
      _id: "New Outline", name: "New Outline", items: [], overlays: [],
      createdAt, updatedAt: createdAt, docType: "itemListDetails",
    });
    await db.put({
      _id: "ItemLists", itemLists: [service], activeList: service,
      createdAt, updatedAt: createdAt, docType: "itemLists",
    });
  };
  await oldBootstrap(oldA, "2026-11-30T12:00:00.000Z");
  await oldBootstrap(oldB, "2026-11-30T12:00:01.000Z");
  await oldA.replicate.to(oldRemote);
  await oldB.replicate.to(oldRemote);
  expect(await liveLeaves(oldRemote, "ItemLists")).toBe(2);

  const localA = database("new-a");
  const localB = database("new-b");
  const remote = database("new-remote");
  const beforeA = Number((await localA.info()).update_seq);
  const beforeB = Number((await localB.info()).update_seq);
  const reads = [jest.spyOn(localA, "get"), jest.spyOn(localB, "get")];

  await expect(loadItemListsDoc(localA)).resolves.toBeUndefined();
  await expect(loadItemListsDoc(localB)).resolves.toBeUndefined();
  const synced = await Promise.all([localA.replicate.to(remote), localB.replicate.to(remote)]);

  expect(Number((await localA.info()).update_seq)).toBe(beforeA);
  expect(Number((await localB.info()).update_seq)).toBe(beforeB);
  expect(synced.map(({ docs_written }) => docs_written)).toEqual([0, 0]);
  expect(reads.map((read) => read.mock.calls.filter(([id]) => id === "ItemLists")))
    .toEqual([[["ItemLists"]], [["ItemLists"]]]);
  await expect(remote.get("ItemLists")).rejects.toMatchObject({ status: 404 });
});

it("hydrates one provisioned winner, replays a received creation, and skips unchanged saves", async () => {
  const remote = database("provisioned-remote");
  const a = database("provisioned-a");
  const b = database("provisioned-b");
  const initialLists = [outline("a", "A"), outline("b", "B")];
  await remote.put({
    _id: "ItemLists", itemLists: initialLists, activeList: initialLists[0], docType: "itemLists",
  });
  await Promise.all([a.replicate.from(remote), b.replicate.from(remote)]);
  const loadedA = await loadItemListsDoc(a);
  const loadedB = await loadItemListsDoc(b);
  expect(loadedA?._rev).toBe(loadedB?._rev);
  expect(listIds(loadedA!)).toEqual(["a", "b"]);

  const base = registrySnapshot(loadedB!);
  const addC = {
    before: base,
    after: { ...base, currentLists: [...base.currentLists, outline("c", "C")] },
  };
  const addD = {
    before: base,
    after: { ...base, currentLists: [...base.currentLists, outline("d", "D")] },
  };
  const writeA = jest.spyOn(a, "put");
  const writeB = jest.spyOn(b, "put");

  await persistItemListsRegistry(a, [addC]);
  await a.replicate.to(remote);
  await b.replicate.from(remote);
  const savedB = await persistItemListsRegistry(b, [addD]);
  await b.replicate.to(remote);

  expect(listIds(savedB)).toEqual(["a", "b", "d", "c"]);
  expect(listIds(await remote.get<DBItemLists>("ItemLists"))).toEqual(["a", "b", "d", "c"]);
  expect(registryWrites(writeA)).toBe(1);
  expect(registryWrites(writeB)).toBe(1);
  expect(await liveLeaves(remote, "ItemLists")).toBe(1);

  const beforeNoop = Number((await b.info()).update_seq);
  const same = registrySnapshot(savedB);
  const noOp = await persistItemListsRegistry(b, [{ before: same, after: same }]);
  expect(noOp._rev).toBe(savedB._rev);
  expect(Number((await b.info()).update_seq)).toBe(beforeNoop);
  expect(registryWrites(writeB)).toBe(1);
});

it("creates a missing registry only for an authored outline addition and never revives a tombstone", async () => {
  const db = database("explicit-create");
  await expect(loadItemListsDoc(db)).resolves.toBeUndefined();
  expect(Number((await db.info()).update_seq)).toBe(0);

  const empty = { currentLists: [], activeList: undefined };
  const created = await persistItemListsRegistry(db, [{
    before: empty,
    after: { currentLists: [outline("new", "New service")], activeList: outline("new", "New service") },
  }]);
  expect(listIds(created)).toEqual(["new"]);
  expect(created.activeList?._id).toBe("new");
  expect(await loadItemListsDoc(db)).toEqual(created);

  const deleted = database("deleted-registry");
  await deleted.put({ _id: "ItemLists", itemLists: [], activeList: undefined });
  await deleted.remove(await deleted.get("ItemLists"));
  const attempt = {
    before: empty,
    after: { currentLists: [outline("resurrect", "Must remain deleted")], activeList: outline("resurrect", "Must remain deleted") },
  };
  await expect(persistItemListsRegistry(deleted, [attempt])).rejects.toMatchObject({ status: 404, reason: "deleted" });
  await expect(loadItemListsDoc(deleted)).resolves.toBeUndefined();
});

it("keeps a peer-deleted outline out of a delayed local reorder", async () => {
  const remote = database("delete-reorder-remote");
  const controllerA = database("delete-reorder-a");
  const controllerB = database("delete-reorder-b");
  const lists = [outline("a", "A"), outline("b", "B"), outline("c", "C")];
  await remote.put({ _id: "ItemLists", itemLists: lists, activeList: lists[0], docType: "itemLists" });
  await Promise.all([controllerA.replicate.from(remote), controllerB.replicate.from(remote)]);
  const baseline = registrySnapshot((await loadItemListsDoc(controllerA))!);
  const reorder = {
    before: baseline,
    after: { ...baseline, currentLists: [lists[2], lists[0], lists[1]] },
  };
  const removal = {
    before: baseline,
    after: { ...baseline, currentLists: [lists[0], lists[2]] },
  };

  await persistItemListsRegistry(controllerB, [removal]);
  await controllerB.replicate.to(remote);
  await controllerA.replicate.from(remote);
  const saved = await persistItemListsRegistry(controllerA, [reorder]);
  await controllerA.replicate.to(remote);

  expect(listIds(saved)).toEqual(["c", "a"]);
  expect(listIds(await remote.get<DBItemLists>("ItemLists"))).toEqual(["c", "a"]);
  expect(await liveLeaves(remote, "ItemLists")).toBe(1);
});

it("does not restore a remotely deleted registry for a delayed authored mutation", async () => {
  const remote = database("deleted-winner-remote");
  const local = database("deleted-winner-local");
  const initial = outline("a", "A");
  await remote.put({ _id: "ItemLists", itemLists: [initial], activeList: initial, docType: "itemLists" });
  await local.replicate.from(remote);
  const baseline = registrySnapshot((await loadItemListsDoc(local))!);
  await remote.remove(await remote.get("ItemLists"));
  await local.replicate.from(remote);
  const put = jest.spyOn(local, "put");

  await expect(loadItemListsDoc(local)).resolves.toBeUndefined();
  await expect(persistItemListsRegistry(local, [{
    before: baseline,
    after: { ...baseline, currentLists: [{ ...initial, name: "Stale rename" }] },
  }])).rejects.toMatchObject({ status: 404, reason: "deleted" });
  expect(put.mock.calls.filter(([doc]) => (doc as { _id?: string })?._id === "ItemLists")).toHaveLength(0);
  await expect(local.get("ItemLists")).rejects.toMatchObject({ status: 404 });
});
