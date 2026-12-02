import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import type {
  DBOverlay,
  DBOverlayTemplates,
  SavedTemplate,
  TemplatesByType,
} from "../types";
import { persistExistingOverlayDoc } from "./persistOverlayDoc";
import { persistOverlayTemplatesMutation } from "./persistOverlayTemplatesMutation";

const databases: PouchDB.Database[] = [];
let databaseIndex = 0;
const database = (prefix = "phase2-persistence") => {
  const db = new PouchDB(`${prefix}-${++databaseIndex}`);
  databases.push(db);
  return db;
};

const updateSequence = async (db: PouchDB.Database) => (await db.info()).update_seq;
const liveLeaves = async (db: PouchDB.Database, id: string) => {
  const doc = await db.get(id, { conflicts: true });
  return 1 + (doc._conflicts?.length ?? 0);
};
const emptyTemplates = (): TemplatesByType => ({
  participant: [],
  "stick-to-bottom": [],
  "qr-code": [],
  image: [],
});
const template = (id: string, name: string): SavedTemplate => ({
  id,
  name,
  formatting: {},
  createdAt: "created",
  updatedAt: "updated",
});

afterEach(async () => {
  const unique = new Map(databases.splice(0).map((db) => [db.name, db]));
  for (const db of unique.values()) await db.destroy();
});

it("saves a changed overlay field against the latest winner and skips audit-only revisions", async () => {
  const local = database("overlay-a");
  const remote = database("overlay-b");
  const seed = {
    _id: "overlay-1",
    id: "1",
    type: "participant",
    title: "Welcome",
    name: "Guest",
    formatting: { fontSize: 28, fontColor: "white" },
    createdAt: "created",
    updatedAt: "seed",
  } as DBOverlay;
  await local.put(seed);
  await local.replicate.to(remote);

  const original = await remote.get<DBOverlay>(seed._id);
  await remote.put({ ...original, formatting: { ...original.formatting, fontSize: 42 } });
  await remote.replicate.to(local);
  await persistExistingOverlayDoc(local, { id: "1", title: "Opening" });
  const sync = await local.sync(remote);
  expect(sync.push?.docs_written).toBe(1);
  const current = await local.get<DBOverlay>(seed._id);
  expect(current.title).toBe("Opening");
  expect(current.formatting).toEqual({ fontSize: 42, fontColor: "white" });
  expect(await liveLeaves(local, seed._id)).toBe(1);

  const before = await updateSequence(local);
  const unchanged = await persistExistingOverlayDoc(local, { id: "1", title: "Opening" });
  expect(unchanged.updatedAt).toBe(current.updatedAt);
  expect(await updateSequence(local)).toBe(before);
  expect((await local.sync(remote)).push?.docs_written).toBe(0);
});

it("does not recreate a deleted overlay when a stale edit arrives", async () => {
  const db = database();
  await db.put({
    _id: "overlay-deleted",
    id: "deleted",
    type: "participant",
    title: "Before",
  } as DBOverlay);
  await db.remove(await db.get("overlay-deleted"));
  const before = await updateSequence(db);
  await expect(persistExistingOverlayDoc(db, { id: "deleted", title: "Stale edit" }))
    .rejects.toMatchObject({ status: 404 });
  expect(await updateSequence(db)).toBe(before);
  await expect(db.get("overlay-deleted")).rejects.toMatchObject({ status: 404 });
});

it("retries a real stale overlay revision while preserving a peer formatting edit", async () => {
  const db = database("overlay-race");
  const peer = new PouchDB(db.name);
  databases.push(peer);
  await db.put({
    _id: "overlay-race",
    id: "race",
    type: "participant",
    title: "Welcome",
    formatting: { fontSize: 28 },
  } as DBOverlay);
  let firstPut = true;
  let attempts = 0;
  const racingHandle = {
    get: (id: string) => db.get(id),
    put: async (doc: unknown) => {
      attempts += 1;
      if (firstPut) {
        firstPut = false;
        const remote = await peer.get<DBOverlay>("overlay-race");
        await peer.put({ ...remote, formatting: { ...remote.formatting, fontSize: 42 } });
      }
      return db.put(doc as PouchDB.Core.PutDocument<DBOverlay>);
    },
  } as unknown as PouchDB.Database;

  const saved = await persistExistingOverlayDoc(racingHandle, { id: "race", title: "Opening" });
  expect(attempts).toBe(2);
  expect(saved.title).toBe("Opening");
  expect(saved.formatting?.fontSize).toBe(42);
  expect(await liveLeaves(db, "overlay-race")).toBe(1);
});

it("merges independent template categories after a pull and skips identical saves", async () => {
  const local = database("templates-a");
  const remote = database("templates-b");
  const templatesByType = emptyTemplates();
  templatesByType.participant = [template("p1", "Participant")];
  templatesByType.image = [template("i1", "Image")];
  await local.put({
    _id: "overlay-templates",
    templatesByType,
    defaultTemplateIdsByType: {},
    createdAt: "created",
    updatedAt: "seed",
  } as DBOverlayTemplates);
  await local.replicate.to(remote);

  await persistOverlayTemplatesMutation(remote, {
    templatesByType: { participant: [template("p1", "Participant remote edit")] },
  });
  await remote.replicate.to(local);
  await persistOverlayTemplatesMutation(local, {
    templatesByType: { image: [template("i1", "Image local edit")] },
  });
  const sync = await local.sync(remote);
  expect(sync.push?.docs_written).toBe(1);

  for (const replica of [local, remote]) {
    const saved = await replica.get<DBOverlayTemplates>("overlay-templates");
    expect(saved.templatesByType.participant[0].name).toBe("Participant remote edit");
    expect(saved.templatesByType.image[0].name).toBe("Image local edit");
    expect(await liveLeaves(replica, "overlay-templates")).toBe(1);
  }

  const before = await updateSequence(local);
  const noOp = await persistOverlayTemplatesMutation(local, {
    templatesByType: { image: [template("i1", "Image local edit")] },
  });
  expect(noOp).toBeNull();
  expect(await updateSequence(local)).toBe(before);
});

it("preserves native conflict leaves for simultaneous offline edits without extra reconciliation writes", async () => {
  const local = database("overlay-offline-a");
  const remote = database("overlay-offline-b");
  await local.put({ _id: "overlay-conflict", id: "conflict", type: "participant", title: "Welcome", name: "Guest" } as DBOverlay);
  await local.replicate.to(remote);
  const localDoc = await local.get<DBOverlay>("overlay-conflict");
  const remoteDoc = await remote.get<DBOverlay>("overlay-conflict");
  await local.put({ ...localDoc, title: "Opening" });
  await remote.put({ ...remoteDoc, name: "Speaker" });
  await local.sync(remote);

  expect(await liveLeaves(local, "overlay-conflict")).toBe(2);
  const before = await updateSequence(local);
  const winner = await local.get<DBOverlay>("overlay-conflict");
  // Reading and projecting the winner never writes a merge or rewrites a losing leaf.
  expect([
    ["Opening", "Guest"],
    ["Welcome", "Speaker"],
  ]).toContainEqual([winner.title, winner.name]);
  expect(await updateSequence(local)).toBe(before);
});
