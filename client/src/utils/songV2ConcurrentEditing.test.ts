import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import type { DBItem } from "../types";
import { createSongV2 } from "./songV2Writer";
import { loadSongV2Snapshot, saveSong } from "./songPersistence";

const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const source = (id: string): DBItem => ({
  _id: id,
  type: "song",
  name: "Replica song",
  selectedArrangement: 0,
  slides: [],
  arrangements: [{
    id: "main",
    name: "Master",
    formattedLyrics: [],
    songOrder: [],
    slides: ["A", "B", "C"].map(slideId => ({
      id: slideId,
      name: `Verse ${slideId}`,
      type: "Verse",
      boxes: [{ id: `box-${slideId}`, words: `Base ${slideId}`, width: 100, height: 100 }],
    })),
  }],
} as unknown as DBItem);

describe("Song V2 policy over real PouchDB replicas", () => {
  let sequence = 0;
  const databases: PouchDB.Database[] = [];
  const database = (label: string) => {
    sequence += 1;
    const db = new PouchDB(`song-v2-policy-${label}-${Date.now()}-${sequence}`, { adapter: "idb" });
    databases.push(db);
    return db;
  };

  afterEach(async () => {
    jest.restoreAllMocks();
    await Promise.all(databases.splice(0).map(db => db.destroy()));
  });

  it("replicates independent slide edits between two offline controllers", async () => {
    const a = database("independent-a");
    const b = database("independent-b");
    await createSongV2(a, source(`independent-${sequence}`));
    await a.replicate.to(b);
    const baseA = await loadSongV2Snapshot(a, `independent-${sequence}`);
    const baseB = await loadSongV2Snapshot(b, `independent-${sequence}`);
    const editA = copy(baseA.hydrated);
    const editB = copy(baseB.hydrated);
    editA.arrangements[0].slides[0].boxes[0].words = "Controller A";
    editB.arrangements[0].slides[1].boxes[0].words = "Controller B";

    await saveSong(a, editA, baseA.hydrated, undefined, baseA);
    await saveSong(b, editB, baseB.hydrated, undefined, baseB);
    await a.replicate.to(b);
    await b.replicate.to(a);

    const [snapshotA, snapshotB] = await Promise.all([
      loadSongV2Snapshot(a, baseA.root.songId),
      loadSongV2Snapshot(b, baseB.root.songId),
    ]);
    for (const snapshot of [snapshotA, snapshotB]) {
      expect(snapshot.hydrated.arrangements[0].slides.map(slide => slide.boxes[0].words))
        .toEqual(["Controller A", "Controller B", "Base C"]);
      expect(snapshot.root.arrangementIds).toEqual(["main"]);
      expect(snapshot.arrangements[0].slideIds).toEqual(["A", "B", "C"]);
    }
  });

  it("edits a valid winning snapshot with retained same-slide leaves and leaves them intact", async () => {
    const a = database("same-slide-a");
    const b = database("same-slide-b");
    const songId = `same-slide-${sequence}`;
    await createSongV2(a, source(songId));
    await a.replicate.to(b);
    const baseA = await loadSongV2Snapshot(a, songId);
    const baseB = await loadSongV2Snapshot(b, songId);
    const editA = copy(baseA.hydrated);
    const editB = copy(baseB.hydrated);
    editA.arrangements[0].slides[0].boxes[0].words = "Offline A";
    editB.arrangements[0].slides[0].boxes[0].words = "Offline B";
    await saveSong(a, editA, baseA.hydrated, undefined, baseA);
    await saveSong(b, editB, baseB.hydrated, undefined, baseB);
    await a.replicate.to(b);
    await b.replicate.to(a);

    const getA = jest.spyOn(a, "get");
    const allDocsA = jest.spyOn(a, "allDocs");
    const snapshot = await loadSongV2Snapshot(a, songId);
    expect(getA).toHaveBeenCalledTimes(1);
    expect(allDocsA).toHaveBeenCalledTimes(2);
    const followUp = copy(snapshot.hydrated);
    followUp.arrangements[0].slides[1].boxes[0].words = "Current winner follow-up";
    const putA = jest.spyOn(a, "put");
    const removeA = jest.spyOn(a, "remove");
    await saveSong(a, followUp, snapshot.hydrated, undefined, snapshot);

    expect(getA).toHaveBeenCalledTimes(1);
    expect(allDocsA).toHaveBeenCalledTimes(2);
    expect(putA.mock.calls.map(([document]) => document._id))
      .toEqual([snapshot.slides.find(slide => slide.id === "B")!._id]);
    expect(removeA).not.toHaveBeenCalled();
    expect(getA.mock.calls.some(([, options]) => {
      const requested = options as unknown as { rev?: string; conflicts?: boolean };
      return requested?.rev || requested?.conflicts;
    })).toBe(false);
    const winner = await loadSongV2Snapshot(a, songId);
    expect(winner.hydrated.arrangements[0].slides[1].boxes[0].words).toBe("Current winner follow-up");
    const physical = await a.get<typeof winner.slides[number] & { _conflicts?: string[] }>(
      winner.slides.find(slide => slide.id === "A")!._id,
      { conflicts: true },
    );
    expect(physical._conflicts).toHaveLength(1);
  });
});
