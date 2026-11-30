import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import type { DBItemListDetails, ServiceItem } from "../types";
import { persistServiceListItemsWithResult } from "./persistServiceListField";

const databases: PouchDB.Database[] = [];
let nextId = 0;
const database = (label: string) => {
  const db = new PouchDB(`outline-policy-${label}-${++nextId}`);
  databases.push(db);
  return db;
};

const row = (id: string, name: string): ServiceItem => ({
  _id: `song-${id}`, listId: id, name, type: "song",
});

afterEach(async () => {
  await Promise.all(databases.splice(0).map(db => db.destroy()));
});

it("edits the PouchDB winner without reading or retiring historical leaves", async () => {
  const shared = database("shared");
  const a = database("a");
  const b = database("b");
  await shared.put({ _id: "outline", name: "Sunday", items: [row("a", "A"), row("b", "B")], overlays: [] });
  await Promise.all([a.replicate.from(shared), b.replicate.from(shared)]);

  const baselineA = (await a.get<DBItemListDetails>("outline")).items!;
  const baselineB = (await b.get<DBItemListDetails>("outline")).items!;
  await Promise.all([
    persistServiceListItemsWithResult(a, "outline", [row("a", "A from Controller A"), baselineA[1]], baselineA),
    persistServiceListItemsWithResult(b, "outline", [baselineB[0], row("b", "B from Controller B")], baselineB),
  ]);
  await Promise.all([a.replicate.to(shared), b.replicate.to(shared)]);
  await Promise.all([a.replicate.from(shared), b.replicate.from(shared)]);

  const before = await a.get<DBItemListDetails & { _conflicts?: string[] }>("outline", { conflicts: true });
  expect(before._conflicts).toHaveLength(1);
  const winnerRows = before.items!;
  const reads = jest.spyOn(a, "get");
  const puts = jest.spyOn(a, "put");
  const removes = jest.spyOn(a, "remove");
  const nextRows = winnerRows.map(item => item.listId === "a" ? { ...item, background: "blue" } : item);

  const saved = await persistServiceListItemsWithResult(a, "outline", nextRows, winnerRows);

  expect(saved.didWrite).toBe(true);
  expect(saved.document.items).toEqual(nextRows);
  expect(reads).toHaveBeenCalledTimes(1);
  expect(reads).toHaveBeenCalledWith("outline");
  expect(puts).toHaveBeenCalledTimes(1);
  expect(removes).not.toHaveBeenCalled();
  reads.mockRestore(); puts.mockRestore(); removes.mockRestore();

  const after = await a.get<DBItemListDetails & { _conflicts?: string[] }>("outline", { conflicts: true });
  expect(after.items).toEqual(nextRows);
  expect(after._conflicts).toEqual(before._conflicts);
  const losing = await a.get<DBItemListDetails>("outline", { rev: after._conflicts![0] });
  expect(losing.items).not.toEqual(nextRows);
});

it("uses PouchDB's winner for independent offline commits and leaves the loser recoverable", async () => {
  const shared = database("offline-shared");
  const a = database("offline-a");
  const b = database("offline-b");
  const baseItems = [row("a", "A"), row("b", "B")];
  await shared.put({ _id: "outline", name: "Sunday", items: baseItems, overlays: [] });
  await Promise.all([a.replicate.from(shared), b.replicate.from(shared)]);

  await Promise.all([
    persistServiceListItemsWithResult(a, "outline", [row("a", "A offline"), baseItems[1]], baseItems),
    persistServiceListItemsWithResult(b, "outline", [baseItems[0], row("b", "B offline")], baseItems),
  ]);
  await Promise.all([a.replicate.to(shared), b.replicate.to(shared)]);
  await Promise.all([a.replicate.from(shared), b.replicate.from(shared)]);

  const winnerA = await a.get<DBItemListDetails & { _conflicts?: string[] }>("outline", { conflicts: true });
  const winnerB = await b.get<DBItemListDetails & { _conflicts?: string[] }>("outline", { conflicts: true });
  expect(winnerA.items).toEqual(winnerB.items);
  expect(winnerA.items).not.toEqual([row("a", "A offline"), row("b", "B offline")]);
  expect(winnerA._conflicts).toHaveLength(1);
  const losing = await a.get<DBItemListDetails>("outline", { rev: winnerA._conflicts![0] });
  expect([winnerA.items, losing.items]).toContainEqual([row("a", "A offline"), row("b", "B")]);
  expect([winnerA.items, losing.items]).toContainEqual([row("a", "A"), row("b", "B offline")]);
});
