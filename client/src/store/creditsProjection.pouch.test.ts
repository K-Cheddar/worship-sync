import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import { configureStore, createAction, type UnknownAction } from "@reduxjs/toolkit";
import { waitFor } from "@testing-library/react";
import allDocs from "./allDocsSlice";
import { creditsSlice } from "./creditsSlice";
import { startCreditsProjection } from "./creditsProjection";
import { startItemCacheSync } from "./itemCacheSync";
import type { RootState } from "./store";
import { getCreditDocId, getCreditsDocId, type DBCredit, type DBCredits } from "../types";
import { CreditDraftConflict, ensureCreditsIndexDoc, putCreditDoc, putGeneratedCreditDoc } from "../utils/dbUtils";
import { saveCreditOrder } from "../utils/saveCreditOrder";

const scope = createAction<string>("test/outline");
const outline = "service-a";
const indexId = getCreditsDocId(outline);
const rowId = getCreditDocId(outline, "band");
const databaseInstances: PouchDB.Database[] = [];
const stops: (() => void)[] = [];
let nextDb = 0;

function database(name = `credits-pilot-${++nextDb}`) {
  const db = new PouchDB(name);
  databaseInstances.push(db);
  return db;
}

function controller(
  db: PouchDB.Database,
  initial = outline,
  publish = jest.fn(),
) {
  const initialState = { present: {
    itemLists: { activeList: { _id: initial }, selectedList: { _id: initial } },
    credits: creditsSlice.getInitialState(),
  } };
  const undoable = (state = initialState, action: UnknownAction) => ({
    present: {
      itemLists: scope.match(action) ? { ...state.present.itemLists, selectedList: { _id: action.payload } } : state.present.itemLists,
      credits: creditsSlice.reducer(state.present.credits, action),
    },
  });
  const store = configureStore({
    reducer: {
      allDocs,
      undoable,
    },
  });
  let current = true;
  const projection = startCreditsProjection(db, {
    ...store, getState: () => store.getState() as unknown as RootState,
  }, () => current, publish);
  const disconnect = startItemCacheSync(db, store.dispatch, { onDocumentChanges: projection.onDocumentChanges });
  let feedStopped = false;
  const stopFeed = () => {
    if (feedStopped) return;
    feedStopped = true;
    disconnect();
  };
  stops.push(() => { projection.stop(); stopFeed(); });
  return {
    store, publish, projection, stopFeed,
    retire: () => { current = false; },
    credits: () => store.getState().undoable.present.credits,
  };
}

async function seed(db: PouchDB.Database) {
  await db.put({ _id: rowId, outlineId: outline, id: "band", heading: "Band", text: "Original", docType: "credit" });
  await saveCreditOrder(db, outline, [], ["band"]);
}

const liveLeaves = async (db: PouchDB.Database, id: string) => {
  const doc = await db.get(id, { conflicts: true });
  return 1 + (doc._conflicts?.length ?? 0);
};

it("re-reads the active PouchDB winner before republishing after synchronization", async () => {
  const db = database();
  await seed(db);
  const work = controller(db);
  await waitFor(() => expect(work.publish).toHaveBeenLastCalledWith([
    expect.objectContaining({ id: "band", text: "Original" }),
  ]));
  work.stopFeed();
  work.publish.mockClear();
  const current = await db.get<DBCredit>(rowId);
  await db.put({ ...current, text: "Pulled winner" });

  work.projection.republishActive();
  expect(work.publish).not.toHaveBeenCalled();
  await waitFor(() => expect(work.publish).toHaveBeenLastCalledWith([
    expect.objectContaining({ id: "band", text: "Pulled winner" }),
  ]));
});

it("does not let a refresh requested during an older read be consumed by that read", async () => {
  const db = database();
  await seed(db);
  const allDocs = db.allDocs.bind(db);
  let release!: () => void;
  let started!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const reading = new Promise<void>(resolve => { started = resolve; });
  let delayedSnapshot = false;
  let membershipReads = 0;
  const held = {
    name: db.name,
    changes: db.changes.bind(db),
    allDocs: async (options: PouchDB.Core.AllDocsOptions) => {
      const snapshot = await allDocs(options);
      if ("keys" in options && Array.isArray(options.keys) && options.keys.length === 2) {
        membershipReads += 1;
        if (!delayedSnapshot) {
          delayedSnapshot = true;
          started();
          await delayed;
        }
      }
      return snapshot;
    },
  } as unknown as PouchDB.Database;
  const work = controller(held);
  await reading;
  work.stopFeed();

  const current = await db.get<DBCredit>(rowId);
  await db.put({ ...current, text: "Saved during the outstanding read" });
  work.projection.republishActive();
  work.projection.republishActive();
  release();

  await waitFor(() => expect(work.publish).toHaveBeenLastCalledWith([
    expect.objectContaining({ id: "band", text: "Saved during the outstanding read" }),
  ]));
  expect(work.credits().list[0]?.text).toBe("Saved during the outstanding read");
  // Two refreshes during one read coalesce into one fresh membership snapshot.
  expect(membershipReads).toBe(2);
});

it("retains a rejected publication until a later authoritative refresh accepts it", async () => {
  const db = database();
  await seed(db);
  const publish = jest.fn()
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true);
  const work = controller(db, outline, publish);

  await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(publish).toHaveBeenCalledTimes(1);

  work.projection.republishActive();
  await waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(publish).toHaveBeenCalledTimes(2);
  expect(publish).toHaveBeenLastCalledWith([
    expect.objectContaining({ id: "band", text: "Original" }),
  ]);
});

it("retries transient publication failures a bounded number of times and resumes after a new refresh", async () => {
  const db = database();
  await seed(db);
  const publish = jest.fn().mockReturnValue("retry");
  const work = controller(db, outline, publish);

  await waitFor(() => expect(publish).toHaveBeenCalledTimes(4), { timeout: 18000 });
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(publish).toHaveBeenCalledTimes(4);

  publish.mockReturnValueOnce(true);
  work.projection.republishActive();
  await waitFor(() => expect(publish).toHaveBeenCalledTimes(5));
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(publish).toHaveBeenCalledTimes(5);
});

it("ignores passive navigation, unrelated content, duplicate notifications, hidden edits and inactive credits", async () => {
  const db = database();
  await seed(db);
  const hiddenId = getCreditDocId(outline, "hidden");
  const order = await db.get<DBCredits>(indexId);
  await saveCreditOrder(db, outline, order.creditIds, ["band", "hidden"]);
  await db.put({
    _id: hiddenId, outlineId: outline, id: "hidden", heading: "Hidden", text: "Private note",
    hidden: true, docType: "credit",
  });
  await saveCreditOrder(db, "service-b", [], ["other"]);
  await db.put({
    _id: getCreditDocId("service-b", "other"), outlineId: "service-b", id: "other",
    heading: "Other", text: "Inactive", docType: "credit",
  });
  const work = controller(db);
  await waitFor(() => expect(work.publish).toHaveBeenCalled());
  work.publish.mockClear();

  work.projection.onDocumentChanges([{ id: "unrelated-item", seq: 100, doc: { _id: "unrelated-item" } }]);
  expect(work.publish).not.toHaveBeenCalled();

  const hidden = await db.get<DBCredit>(hiddenId);
  const editedHidden = { ...hidden, text: "Edited hidden note" };
  await db.put(editedHidden);
  const hiddenSequence = Number((await db.info()).update_seq);
  const hiddenChange = { id: hiddenId, seq: hiddenSequence, doc: editedHidden };
  work.projection.onDocumentChanges([hiddenChange]);
  expect(work.publish).not.toHaveBeenCalled();
  work.projection.onDocumentChanges([hiddenChange]);
  expect(work.publish).not.toHaveBeenCalled();

  work.store.dispatch(scope("service-b"));
  await waitFor(() => expect(work.credits().indexOwner?.outlineId).toBe("service-b"));
  expect(work.publish).not.toHaveBeenCalled();
  const inactive = await db.get<DBCredit>(getCreditDocId("service-b", "other"));
  const editedInactive = { ...inactive, text: "Edited while inactive" };
  await db.put(editedInactive);
  const inactiveSequence = Number((await db.info()).update_seq);
  work.projection.onDocumentChanges([{
    id: editedInactive._id,
    seq: inactiveSequence,
    doc: editedInactive,
  }]);
  expect(work.publish).not.toHaveBeenCalled();
});

const writes = async (db: PouchDB.Database) => Number((await db.info()).update_seq);

afterEach(async () => {
  stops.splice(0).reverse().forEach(stop => stop());
  const databases = new Map(databaseInstances.splice(0).map(db => [db.name, db]));
  for (const db of databases.values()) await db.destroy();
});

it("reproduces idle index branches with the old initializer and avoids them during passive navigation", async () => {
  const oldA = database();
  const oldB = database();
  await ensureCreditsIndexDoc(oldA, outline);
  // The former initializer sets wall-clock audit fields on independent devices.
  await new Promise(resolve => setTimeout(resolve, 5));
  await ensureCreditsIndexDoc(oldB, outline);
  expect(await writes(oldA) + await writes(oldB)).toBe(2);
  const oldSync = await oldA.sync(oldB);
  expect([oldSync.pull?.docs_written, oldSync.push?.docs_written]).toEqual([1, 1]);
  expect(await liveLeaves(oldA, indexId)).toBe(2);

  const newA = database();
  const newB = database();
  const a = controller(newA);
  const b = controller(newB);
  await waitFor(() => expect(a.credits().isStarterList).toBe(true));
  await waitFor(() => expect(b.credits().isStarterList).toBe(true));
  for (const id of ["other", outline, "next", outline]) {
    a.store.dispatch(scope(id));
    await waitFor(() => expect(a.credits().indexOwner?.outlineId).toBe(id));
  }
  const newSync = await newA.sync(newB);
  expect([newSync.pull?.docs_written, newSync.push?.docs_written]).toEqual([0, 0]);
  expect(await writes(newA) + await writes(newB)).toBe(0);
  await expect(newA.get(indexId)).rejects.toMatchObject({ status: 404 });
});

it("converges after offline editing and updates independent handles without rewriting received content", async () => {
  const local = database();
  const remote = database();
  const secondHandle = database(local.name);
  await seed(local);
  await local.replicate.to(remote);
  const a = controller(local);
  const tab = controller(secondHandle);
  const b = controller(remote);
  await waitFor(() => expect(tab.credits().list[0]?.text).toBe("Original"));
  await waitFor(() => expect(b.credits().list[0]?.text).toBe("Original"));
  const baseline = await local.get<DBCredit>(rowId);
  const localBefore = await writes(local);
  const remoteBefore = await writes(remote);
  await putCreditDoc(local, outline, { id: "band", text: "Edited offline" }, { baseline });
  await waitFor(() => expect(tab.credits().list[0]?.text).toBe("Edited offline"));
  expect(b.credits().list[0]?.text).toBe("Original");

  const synced = await local.sync(remote);
  expect(synced.push?.docs_written).toBe(1);
  expect(synced.pull?.docs_written).toBe(0);
  await waitFor(() => expect(b.credits().list[0]?.text).toBe("Edited offline"));
  const after = await local.get<DBCredit>(rowId);
  await putCreditDoc(local, outline, { id: "band", text: "Edited offline" });
  const repeat = await local.sync(remote);
  expect([repeat.push?.docs_written, repeat.pull?.docs_written]).toEqual([0, 0]);
  a.projection.onDocumentChanges([
    { id: rowId, doc: after, seq: localBefore + 1 },
    { id: rowId, doc: baseline, seq: localBefore },
  ]);
  expect(a.credits().list[0]?.text).toBe("Edited offline");
  expect(await local.get(rowId)).toEqual(after);
  expect(await writes(local)).toBe(localBefore + 1);
  expect(await writes(remote)).toBe(remoteBefore + 1);
  expect(await liveLeaves(remote, rowId)).toBe(1);
  expect(await liveLeaves(remote, indexId)).toBe(1);

  const index = await local.get<DBCredits>(indexId);
  await saveCreditOrder(local, outline, index.creditIds, []);
  await local.replicate.to(remote);
  await waitFor(() => expect(b.credits().list).toEqual([]));
  expect(b.credits().isStarterList).toBe(false);
  await expect(remote.get(rowId)).resolves.toBeDefined();
});

it("skips the redundant audit-only write made by the former row saver", async () => {
  const old = database();
  const peer = database();
  await seed(old);
  await old.replicate.to(peer);
  const before = await writes(old);
  const original = await old.get<DBCredit>(rowId);
  // The previous putCreditDoc unconditionally set updatedAt and put the row.
  await old.put({ ...original, text: original.text, updatedAt: new Date().toISOString() });
  expect(await writes(old)).toBe(before + 1);
  expect((await old.replicate.to(peer)).docs_written).toBe(1);
  const pilotBefore = await writes(peer);
  await putCreditDoc(peer, outline, { id: "band", text: original.text });
  expect(await writes(peer)).toBe(pilotBefore);
  expect((await peer.replicate.to(old)).docs_written).toBe(0);
});

it("uses the PouchDB winner, retains historical leaves, and distinguishes dirty-field collisions", async () => {
  const local = database();
  const remote = database();
  await seed(local);
  await local.replicate.to(remote);
  const base = await local.get<DBCredit>(rowId);
  await putCreditDoc(local, outline, { id: "band", text: "Device A" });
  await putCreditDoc(remote, outline, { id: "band", text: "Device B" });
  await local.sync(remote);
  expect(await liveLeaves(local, rowId)).toBe(2);
  const a = controller(local);
  const current = await local.get<DBCredit>(rowId);
  await waitFor(() => expect(a.credits().list[0]?.text).toBe(current.text));

  await expect(putCreditDoc(local, outline, { id: "band", text: "Draft" }, { baseline: base }))
    .rejects.toBeInstanceOf(CreditDraftConflict);
  await expect(local.get(rowId)).resolves.toEqual(current);
  await putCreditDoc(local, outline, { id: "band", heading: "New heading" }, { baseline: base });
  await waitFor(() => expect(a.credits().list[0]).toMatchObject({ heading: "New heading", text: current.text }));
  expect(await liveLeaves(local, rowId)).toBe(2);
  await local.sync(remote);
  expect(await remote.get(rowId)).toEqual(await local.get(rowId));
});

it("retries a real stale-write 409 while preserving a simultaneous edit in another handle", async () => {
  const local = database();
  const otherWindow = database(local.name);
  await seed(local);
  const original = await local.get<DBCredit>(rowId);
  const before = await writes(local);
  let attempted = 0;
  const racingHandle = {
    get: local.get.bind(local),
    put: async (doc: DBCredit) => {
      if (attempted++ === 0) await otherWindow.put({ ...original, heading: "Peer heading" });
      return local.put(doc);
    },
  } as unknown as PouchDB.Database;

  await expect(putCreditDoc(racingHandle, outline, { id: "band", text: "Authored text" }, { baseline: original }))
    .resolves.toMatchObject({ heading: "Peer heading", text: "Authored text" });
  expect(attempted).toBe(2);
  expect(await writes(local)).toBe(before + 2);
  expect(await liveLeaves(local, rowId)).toBe(1);
});

it("does not restore a physically deleted row or index when a stale autosave arrives", async () => {
  const db = database();
  await seed(db);
  const work = controller(db);
  await waitFor(() => expect(work.credits().list[0]?.id).toBe("band"));
  const row = await db.get<DBCredit>(rowId);
  await db.remove(row);
  await waitFor(() => expect(work.credits().list).toEqual([]));
  const before = await writes(db);
  const expectedError = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(putCreditDoc(db, outline, { id: "band", text: "Stale draft" }, { baseline: row })).resolves.toBeNull();
  } finally {
    expectedError.mockRestore();
  }
  expect(await writes(db)).toBe(before);
  await db.remove(await db.get(indexId));
  await waitFor(() => expect(work.publish).toHaveBeenLastCalledWith([]));
  expect(work.credits().isStarterList).toBe(false);
});

it("drops an older snapshot that resolves after navigating to a different outline", async () => {
  const db = database();
  await seed(db);
  const next = "service-b";
  await saveCreditOrder(db, next, [], ["second"]);
  await db.put({ _id: getCreditDocId(next, "second"), id: "second", heading: "Second outline", text: "Next" });
  const allDocs = db.allDocs.bind(db);
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  const held = {
    name: db.name,
    changes: db.changes.bind(db),
    allDocs: async (options: PouchDB.Core.AllDocsOptions) => {
      const snapshot = await allDocs(options);
      if ("keys" in options && Array.isArray(options.keys) && options.keys.length === 2 && options.keys[0] === indexId) {
        started();
        await delayed;
      }
      return snapshot;
    },
  } as unknown as PouchDB.Database;
  const work = controller(held);
  await reading;
  work.store.dispatch(scope(next));
  release();
  await waitFor(() => expect(work.credits().indexOwner?.outlineId).toBe(next));
  expect(work.credits().list.map(credit => credit.id)).toEqual(["second"]);
});

it("replays a saved row after the shared live feed is interrupted", async () => {
  const db = database();
  await seed(db);
  let interrupt!: () => void;
  const shared = {
    name: db.name,
    allDocs: db.allDocs.bind(db),
    changes: (options: PouchDB.Core.ChangesOptions) => {
      const feed = db.changes(options);
      interrupt ??= () => {
        const live = feed as unknown as { emit: (event: string, error: Error) => void };
        live.emit("error", new Error("Interrupted test feed"));
      };
      return feed;
    },
  } as unknown as PouchDB.Database;
  const expectedError = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    const work = controller(shared);
    await waitFor(() => expect(work.credits().list[0]?.id).toBe("band"));
    await waitFor(() => expect(interrupt).toBeDefined());
    interrupt();
    await putCreditDoc(db, outline, { id: "band", text: "Saved during interruption" });
    await waitFor(() => expect(work.credits().list[0]?.text).toBe("Saved during interruption"), { timeout: 3000 });
  } finally {
    expectedError.mockRestore();
  }
});

it("drops retired scope results and skips redundant regeneration and unchanged order", async () => {
  const db = database();
  await seed(db);
  const next = "service-b";
  await saveCreditOrder(db, next, [], ["second"]);
  await db.put({ _id: getCreditDocId(next, "second"), id: "second", heading: "Second outline", text: "Next" });
  const work = controller(db);
  await waitFor(() => expect(work.credits().list[0]?.id).toBe("band"));
  work.store.dispatch(scope(next));
  work.store.dispatch(scope(outline));
  await waitFor(() => expect(work.credits().indexOwner?.outlineId).toBe(outline));
  const generated = { id: "band", text: "Regenerated", generatedSource: "overlay" };
  const before = await writes(db);
  await putGeneratedCreditDoc(db, outline, generated);
  await putGeneratedCreditDoc(db, outline, generated);
  await saveCreditOrder(db, outline, ["band"], ["band"]);
  expect(await writes(db)).toBe(before + 1);
  await waitFor(() => expect(work.credits().list[0]?.text).toBe("Regenerated"));
  work.retire();
  await putCreditDoc(db, outline, { id: "band", text: "Old session" });
  expect(work.credits().list[0]?.text).toBe("Regenerated");
});
