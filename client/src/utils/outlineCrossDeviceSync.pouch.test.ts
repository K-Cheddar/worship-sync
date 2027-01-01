import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import type { DBItemListDetails, ServiceItem } from "../types";
import {
  persistServiceListItemsWithResult,
  persistServiceListOverlaysWithResult,
  ServiceListConflictError,
} from "./persistServiceListField";
import { createOutlineMoveIntent, type OutlineMoveIntent } from "./outlineSync";

const row = (listId: string, name: string, id = `song-${listId}`): ServiceItem => ({
  _id: id,
  listId,
  name,
  type: "song",
});

const databases: PouchDB.Database[] = [];
let nextDatabase = 0;
const database = (name: string) => {
  const db = new PouchDB(`outline-phase4-${name}-${++nextDatabase}`);
  databases.push(db);
  return db;
};

const saveItems = (db: PouchDB.Database, items: ServiceItem[], baseline: ServiceItem[], moves: OutlineMoveIntent[] = []) =>
  persistServiceListItemsWithResult(db as never, "outline", items, baseline, () => true, moves);

afterEach(async () => {
  await Promise.all(databases.splice(0).map(db => db.destroy()));
});

describe("outline winner and intention behavior across PouchDB replicas", () => {
  it("catches up PWA and desktop outline changes after a live sync is replaced", async () => {
    const shared = database("resume-shared");
    const pwa = database("resume-pwa");
    const desktop = database("resume-desktop");
    await shared.put({ _id: "outline-pwa", docType: "itemListDetails", items: [row("pwa-before", "Before")], overlays: [] });
    await shared.put({ _id: "outline-desktop", docType: "itemListDetails", items: [row("desktop-before", "Before")], overlays: [] });
    await Promise.all([pwa.sync(shared), desktop.sync(shared)]);

    const interrupted = pwa.sync(shared, { live: true, retry: true });
    await interrupted.cancel();
    const pwaOutline = await pwa.get<DBItemListDetails>("outline-pwa");
    await pwa.put({
      ...pwaOutline,
      items: [...(pwaOutline.items ?? []), row("pwa-during-away", "Saved on PWA")],
    });
    const desktopOutline = await desktop.get<DBItemListDetails>("outline-desktop");
    await desktop.put({
      ...desktopOutline,
      items: [...(desktopOutline.items ?? []), row("desktop-during-away", "Saved on desktop")],
    });
    await desktop.sync(shared);

    await pwa.sync(shared);

    expect((await shared.get<DBItemListDetails>("outline-pwa")).items?.map(item => item.name)).toContain("Saved on PWA");
    expect((await pwa.get<DBItemListDetails>("outline-desktop")).items?.map(item => item.name)).toContain("Saved on desktop");
  });

  it("replays a pending move over a received insertion and preserves remote row metadata", async () => {
    const shared = database("compatible-shared");
    const local = database("compatible-local");
    const peer = database("compatible-peer");
    const baseline = [row("a", "A"), row("b", "B"), row("c", "C")];
    await shared.put({ _id: "outline", docType: "itemListDetails", items: baseline, overlays: [] });
    await Promise.all([local.replicate.from(shared), peer.replicate.from(shared)]);

    const localItems = [baseline[2], baseline[0], baseline[1]];
    const move = createOutlineMoveIntent({
      outlineId: "outline", ownerKey: "controller-a", movedIds: ["c"], resultingItems: localItems,
    })!;
    const remoteItems = [baseline[0], row("remote", "Remote insertion"), { ...baseline[1], name: "B updated remotely" }, baseline[2]];
    const peerDoc = await peer.get<DBItemListDetails>("outline");
    await peer.put({ ...peerDoc, items: remoteItems });
    await peer.replicate.to(shared);
    await local.replicate.from(shared);

    const saved = await saveItems(local, localItems, baseline, [move]);
    expect(saved.didWrite).toBe(true);
    expect(saved.document.items?.map(item => item.listId)).toEqual(["c", "a", "remote", "b"]);
    expect(saved.document.items?.find(item => item.listId === "b")?.name).toBe("B updated remotely");
    expect((await shared.get<DBItemListDetails>("outline")).items).toEqual(remoteItems);
  });

  it("does not silently restore a peer-deleted row for a pending move", async () => {
    const shared = database("delete-shared");
    const local = database("delete-local");
    const peer = database("delete-peer");
    const baseline = [row("a", "A"), row("b", "B"), row("c", "C")];
    await shared.put({ _id: "outline", docType: "itemListDetails", items: baseline, overlays: [] });
    await Promise.all([local.replicate.from(shared), peer.replicate.from(shared)]);
    const localItems = [baseline[0], baseline[2], baseline[1]];
    const move = createOutlineMoveIntent({
      outlineId: "outline", ownerKey: "controller-a", movedIds: ["b"], resultingItems: localItems,
    })!;

    const peerDoc = await peer.get<DBItemListDetails>("outline");
    await peer.put({ ...peerDoc, items: [baseline[0], baseline[2]] });
    await peer.replicate.to(shared);
    await local.replicate.from(shared);
    const writeSpy = jest.spyOn(local, "put");

    await expect(saveItems(local, localItems, baseline, [move])).rejects.toBeInstanceOf(ServiceListConflictError);
    expect((await local.get<DBItemListDetails>("outline")).items?.map(item => item.listId)).toEqual(["a", "c"]);
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it("keeps duplicate occurrences and distinct additions when replaying onto the current winner", async () => {
    const shared = database("duplicates-shared");
    const local = database("duplicates-local");
    const peer = database("duplicates-peer");
    const baseline = [row("original", "Song", "same-song")];
    await shared.put({ _id: "outline", docType: "itemListDetails", items: baseline, overlays: [] });
    await Promise.all([local.replicate.from(shared), peer.replicate.from(shared)]);
    const localItems = [...baseline, row("occurrence-a", "Song", "same-song")];
    const peerDoc = await peer.get<DBItemListDetails>("outline");
    await peer.put({ ...peerDoc, items: [...baseline, row("occurrence-b", "Song", "same-song")] });
    await peer.replicate.to(shared);
    await local.replicate.from(shared);

    const saved = await saveItems(local, localItems, baseline);
    expect(saved.document.items?.map(item => item.listId)).toEqual(["original", "occurrence-b", "occurrence-a"]);
    expect(saved.document.items?.filter(item => item._id === "same-song")).toHaveLength(3);
  });

  it("retains a genuine same-field unsaved collision without writing over the winner", async () => {
    const shared = database("collision-shared");
    const local = database("collision-local");
    const peer = database("collision-peer");
    const baseline = [row("a", "Original")];
    await shared.put({ _id: "outline", docType: "itemListDetails", items: baseline, overlays: [] });
    await Promise.all([local.replicate.from(shared), peer.replicate.from(shared)]);
    const localDraft = [{ ...baseline[0], name: "My unsaved edit" }];
    const peerDoc = await peer.get<DBItemListDetails>("outline");
    await peer.put({ ...peerDoc, items: [{ ...baseline[0], name: "Saved peer edit" }] });
    await peer.replicate.to(shared);
    await local.replicate.from(shared);
    const writeSpy = jest.spyOn(local, "put");

    await expect(saveItems(local, localDraft, baseline)).rejects.toMatchObject({
      name: "ServiceListConflictError",
      remoteItems: [{ name: "Saved peer edit" }],
    });
    expect((await local.get<DBItemListDetails>("outline")).items?.[0].name).toBe("Saved peer edit");
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it("preserves item and overlay updates as separate fields when the peer change has been received", async () => {
    const shared = database("fields-shared");
    const itemController = database("fields-items");
    const overlayController = database("fields-overlays");
    const baseline = [row("a", "A")];
    await shared.put({ _id: "outline", docType: "itemListDetails", items: baseline, overlays: ["overlay-a"] });
    await Promise.all([itemController.replicate.from(shared), overlayController.replicate.from(shared)]);

    await saveItems(itemController, [...baseline, row("b", "B")], baseline);
    await itemController.replicate.to(shared);
    await overlayController.replicate.from(shared);
    const overlaySave = await persistServiceListOverlaysWithResult(
      overlayController as never,
      "outline",
      ["overlay-b", "overlay-a"],
      () => true,
    );
    await overlayController.replicate.to(shared);

    const saved = await shared.get<DBItemListDetails>("outline");
    expect(saved.items?.map(item => item.listId)).toEqual(["a", "b"]);
    expect(saved.overlays).toEqual(["overlay-b", "overlay-a"]);
    expect(overlaySave.didWrite).toBe(true);
  });

  it("replays an overlay removal onto a received peer addition", async () => {
    const shared = database("overlay-membership-shared");
    const controllerA = database("overlay-membership-a");
    const controllerB = database("overlay-membership-b");
    await shared.put({ _id: "outline", docType: "itemListDetails", items: [], overlays: ["A", "B"] });
    await Promise.all([controllerA.replicate.from(shared), controllerB.replicate.from(shared)]);

    const added = await persistServiceListOverlaysWithResult(
      controllerA as never,
      "outline",
      ["A", "B", "C"],
      () => true,
      ["A", "B"],
    );
    expect(added.didWrite).toBe(true);
    await controllerA.replicate.to(shared);
    await controllerB.replicate.from(shared);

    const removed = await persistServiceListOverlaysWithResult(
      controllerB as never,
      "outline",
      ["B", "C"],
      () => true,
      ["A", "B", "C"],
    );
    await controllerB.replicate.to(shared);

    expect(removed.document.overlays).toEqual(["B", "C"]);
    expect((await shared.get<DBItemListDetails>("outline")).overlays).toEqual(["B", "C"]);
  });

  it("preserves received additions while saving an independent overlay addition", async () => {
    const shared = database("overlay-additions-shared");
    const controllerA = database("overlay-additions-a");
    const controllerB = database("overlay-additions-b");
    await shared.put({ _id: "outline", docType: "itemListDetails", items: [], overlays: ["A", "B"] });
    await Promise.all([controllerA.replicate.from(shared), controllerB.replicate.from(shared)]);

    await persistServiceListOverlaysWithResult(controllerA as never, "outline", ["A", "B", "C"], () => true, ["A", "B"]);
    await controllerA.replicate.to(shared);
    await controllerB.replicate.from(shared);
    const saved = await persistServiceListOverlaysWithResult(controllerB as never, "outline", ["A", "B", "D"], () => true, ["A", "B"]);
    await controllerB.replicate.to(shared);

    expect(saved.document.overlays).toEqual(["A", "B", "D", "C"]);
    expect((await shared.get<DBItemListDetails>("outline")).overlays).toEqual(["A", "B", "D", "C"]);
  });

  it("places a local overlay addition against a peer-reordered winning list", async () => {
    const shared = database("overlay-add-reorder-shared");
    const controllerA = database("overlay-add-reorder-a");
    const controllerB = database("overlay-add-reorder-b");
    const baseline = ["A", "B", "C"];
    await shared.put({ _id: "outline", docType: "itemListDetails", items: [], overlays: baseline });
    await Promise.all([controllerA.replicate.from(shared), controllerB.replicate.from(shared)]);

    await persistServiceListOverlaysWithResult(controllerA as never, "outline", ["B", "A", "C"], () => true, baseline);
    await controllerA.replicate.to(shared);
    await controllerB.replicate.from(shared);
    const saved = await persistServiceListOverlaysWithResult(
      controllerB as never,
      "outline",
      ["A", "B", "D", "C"],
      () => true,
      baseline,
    );
    await controllerB.replicate.to(shared);

    expect(saved.document.overlays).toEqual(["B", "A", "D", "C"]);
    expect((await shared.get<DBItemListDetails>("outline")).overlays).toEqual(["B", "A", "D", "C"]);
  });

  it("preserves a peer reorder without restoring a deleted overlay", async () => {
    const shared = database("overlay-move-delete-shared");
    const controllerA = database("overlay-move-delete-a");
    const controllerB = database("overlay-move-delete-b");
    await shared.put({ _id: "outline", docType: "itemListDetails", items: [], overlays: ["A", "B", "C"] });
    await Promise.all([controllerA.replicate.from(shared), controllerB.replicate.from(shared)]);

    await persistServiceListOverlaysWithResult(controllerA as never, "outline", ["A", "C"], () => true, ["A", "B", "C"]);
    await controllerA.replicate.to(shared);
    await controllerB.replicate.from(shared);
    const saved = await persistServiceListOverlaysWithResult(controllerB as never, "outline", ["C", "A", "B"], () => true, ["A", "B", "C"]);
    await controllerB.replicate.to(shared);

    expect(saved.document.overlays).toEqual(["C", "A"]);
    expect((await shared.get<DBItemListDetails>("outline")).overlays).toEqual(["C", "A"]);
  });

  it("does not create a revision for an unchanged overlay membership", async () => {
    const db = database("overlay-noop");
    await db.put({ _id: "outline", docType: "itemListDetails", items: [], overlays: ["A", "B"] });
    const before = Number((await db.info()).update_seq);

    const result = await persistServiceListOverlaysWithResult(db as never, "outline", ["A", "B"], () => true, ["A", "B"]);

    expect(result.didWrite).toBe(false);
    expect(Number((await db.info()).update_seq)).toBe(before);
  });

  it("treats independently committed disconnected branches as a native winner decision", async () => {
    const shared = database("winner-shared");
    const controllerA = database("winner-a");
    const controllerB = database("winner-b");
    const baseline = [row("a", "A"), row("b", "B")];
    await shared.put({ _id: "outline", docType: "itemListDetails", items: baseline, overlays: [] });
    await Promise.all([controllerA.replicate.from(shared), controllerB.replicate.from(shared)]);
    const baseA = await controllerA.get<DBItemListDetails>("outline");
    const baseB = await controllerB.get<DBItemListDetails>("outline");
    await controllerA.put({ ...baseA, items: [{ ...baseline[0], name: "Saved on A" }, baseline[1]] });
    await controllerB.put({ ...baseB, items: [baseline[0], { ...baseline[1], name: "Saved on B" }] });
    await Promise.all([controllerA.replicate.to(shared), controllerB.replicate.to(shared)]);
    await Promise.all([controllerA.replicate.from(shared), controllerB.replicate.from(shared)]);

    const winnerA = await controllerA.get<DBItemListDetails>("outline");
    const winnerB = await controllerB.get<DBItemListDetails>("outline");
    expect(winnerA._rev).toBe(winnerB._rev);
    expect(winnerA.items).toEqual(winnerB.items);
    expect(winnerA.items?.filter(item => ["Saved on A", "Saved on B"].includes(item.name)))
      .toHaveLength(1);
    const conflictAware = await controllerA.get<DBItemListDetails & { _conflicts?: string[] }>("outline", { conflicts: true });
    expect(conflictAware._conflicts).toHaveLength(1);
    const loser = await controllerA.get<DBItemListDetails>("outline", { rev: conflictAware._conflicts![0] });
    expect(loser.items).not.toEqual(winnerA.items);
  });
});
