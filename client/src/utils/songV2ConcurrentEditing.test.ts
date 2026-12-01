import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import type { DBItem } from "../types";
import { createSongV2, saveSongV2 } from "./songV2Writer";
import { getSongV2ArrangementDocId, getSongV2RootDocId, getSongV2SlideDocId, loadSongV2Snapshot, saveSong } from "./songPersistence";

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
const extraSlide = (id: string, words = id) => ({
  id, name: id, type: "Verse" as const,
  boxes: [{ id: `box-${id}`, words, width: 100, height: 100 }],
});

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

  it("keeps independent edits to different arrangements in the winning hydrated song", async () => {
    const a = database("different-arrangements-a");
    const b = database("different-arrangements-b");
    const songId = `different-arrangements-${sequence}`;
    const initial = source(songId);
    initial.arrangements.push({
      ...copy(initial.arrangements[0]), id: "alternate", name: "Alternate",
      slides: [extraSlide("alternate-A"), extraSlide("alternate-B")],
    });
    await createSongV2(a, initial);
    await a.replicate.to(b);
    const baseA = await loadSongV2Snapshot(a, songId);
    const baseB = await loadSongV2Snapshot(b, songId);
    const editA = copy(baseA.hydrated);
    const editB = copy(baseB.hydrated);
    editA.arrangements[0].slides[0].boxes[0].words = "Main arrangement edit";
    editB.arrangements[1].slides[0].boxes[0].words = "Alternate arrangement edit";

    await saveSong(a, editA, baseA.hydrated, undefined, baseA);
    await saveSong(b, editB, baseB.hydrated, undefined, baseB);
    await a.replicate.to(b);
    await b.replicate.to(a);

    for (const replica of [a, b]) {
      const snapshot = await loadSongV2Snapshot(replica, songId);
      expect(snapshot.hydrated.arrangements.map(arrangement => arrangement.slides[0].boxes[0].words))
        .toEqual(["Main arrangement edit", "Alternate arrangement edit"]);
      expect(snapshot.root.arrangementIds).toEqual(["main", "alternate"]);
    }
  });

  it("keeps concurrent lyric slide sets readable and follows the winning arrangement", async () => {
    const a = database("lyrics-a");
    const b = database("lyrics-b");
    const songId = `lyrics-${sequence}`;
    await createSongV2(a, source(songId));
    await a.replicate.to(b);
    const baseA = await loadSongV2Snapshot(a, songId);
    const baseB = await loadSongV2Snapshot(b, songId);
    const lyricEditA = copy(baseA.hydrated);
    const lyricEditB = copy(baseB.hydrated);
    for (const [draft, suffix] of [[lyricEditA, "A"], [lyricEditB, "B"]] as const) {
      draft.arrangements[0].formattedLyrics = [{
        id: `lyric-${suffix}`, type: "Verse", name: `Verse ${suffix}`, words: `Lyrics ${suffix}`, slideSpan: 1,
      }];
      draft.arrangements[0].songOrder = [{ id: `lyric-${suffix}`, name: `Verse ${suffix}` }];
      draft.arrangements[0].slides = [extraSlide(`lyric-slide-${suffix}`, `Slide ${suffix}`)];
    }

    await saveSong(a, lyricEditA, baseA.hydrated, undefined, baseA);
    await saveSong(b, lyricEditB, baseB.hydrated, undefined, baseB);
    await a.replicate.to(b);
    await b.replicate.to(a);
    await a.replicate.to(b);

    for (const replica of [a, b]) {
      const snapshot = await loadSongV2Snapshot(replica, songId);
      const arrangement = snapshot.hydrated.arrangements[0];
      const suffix = arrangement.formattedLyrics[0].words === "Lyrics A" ? "A" : "B";
      expect(arrangement.formattedLyrics[0].words).toBe(`Lyrics ${suffix}`);
      expect(arrangement.slides.map(slide => slide.boxes[0].words)).toEqual([`Slide ${suffix}`]);
      expect(snapshot.slides.map(slide => slide.id)).toEqual([`lyric-slide-${suffix}`]);
      expect(await replica.get(`song-v2:slide:${encodeURIComponent(songId)}:main:lyric-slide-${suffix}`))
        .toMatchObject({ docType: "song-v2-slide" });
    }
  });

  it("keeps concurrent additions on independent arrangement references valid", async () => {
    const a = database("add-arrangement-a");
    const b = database("add-arrangement-b");
    const songId = `add-arrangement-${sequence}`;
    await createSongV2(a, source(songId));
    await a.replicate.to(b);
    const baseA = await loadSongV2Snapshot(a, songId);
    const baseB = await loadSongV2Snapshot(b, songId);
    const addA = copy(baseA.hydrated);
    const addB = copy(baseB.hydrated);
    addA.arrangements.push({ id: "offline-A", name: "Offline A", formattedLyrics: [], songOrder: [], slides: [extraSlide("A1")] });
    addB.arrangements.push({ id: "offline-B", name: "Offline B", formattedLyrics: [], songOrder: [], slides: [extraSlide("B1")] });

    await saveSong(a, addA, baseA.hydrated, undefined, baseA);
    await saveSong(b, addB, baseB.hydrated, undefined, baseB);
    await a.replicate.to(b);
    await b.replicate.to(a);
    await a.replicate.to(b);

    for (const replica of [a, b]) {
      const snapshot = await loadSongV2Snapshot(replica, songId);
      expect(snapshot.root.arrangementIds).toHaveLength(2);
      expect(snapshot.root.arrangementIds[0]).toBe("main");
      expect(["offline-A", "offline-B"]).toContain(snapshot.root.arrangementIds[1]);
      expect(snapshot.hydrated.arrangements[1].slides[0].boxes[0].words)
        .toBe(snapshot.root.arrangementIds[1] === "offline-A" ? "A1" : "B1");
      expect(await replica.get(getSongV2ArrangementDocId(songId, snapshot.root.arrangementIds[1]!)))
        .toBeDefined();
    }
  });

  it("resolves root-first and arrangement-first partial replication after reconnect", async () => {
    const a = database("partial-replication-a");
    const b = database("partial-replication-b");
    const songId = `partial-replication-${sequence}`;
    await createSongV2(a, source(songId));
    await a.replicate.to(b);
    const baseline = await loadSongV2Snapshot(a, songId);
    const desired = copy(baseline.hydrated);
    desired.arrangements.push({
      id: "new-arrangement", name: "New arrangement", formattedLyrics: [], songOrder: [],
      slides: [extraSlide("new-slide")],
    });
    await saveSong(a, desired, baseline.hydrated, undefined, baseline);

    await a.replicate.to(b, { doc_ids: [getSongV2RootDocId(songId)] });
    await expect(loadSongV2Snapshot(b, songId)).rejects.toThrow(/references missing arrangement new-arrangement/);

    await a.replicate.to(b, { doc_ids: [getSongV2ArrangementDocId(songId, "new-arrangement")] });
    await expect(loadSongV2Snapshot(b, songId)).rejects.toThrow(/references missing slide new-slide/);

    await a.replicate.to(b, { doc_ids: [getSongV2SlideDocId(songId, "new-arrangement", "new-slide")] });
    const resumed = await loadSongV2Snapshot(b, songId);
    expect(resumed.hydrated.arrangements[1].slides.map(slide => slide.id)).toEqual(["new-slide"]);
  });

  it("classifies child-first deletion replication as temporary and resolves it with the parent", async () => {
    const a = database("child-delete-a");
    const b = database("child-delete-b");
    const songId = `child-delete-${sequence}`;
    await createSongV2(a, source(songId));
    await a.replicate.to(b);
    const baseline = await loadSongV2Snapshot(a, songId);
    const desired = copy(baseline.hydrated);
    desired.arrangements[0].slides = desired.arrangements[0].slides.filter(slide => slide.id !== "B");
    await saveSongV2(a, baseline, desired);

    await a.replicate.to(b, { doc_ids: [getSongV2SlideDocId(songId, "main", "B")] });
    await expect(loadSongV2Snapshot(b, songId)).rejects.toThrow(/references missing slide B/);

    await a.replicate.to(b, { doc_ids: [getSongV2ArrangementDocId(songId, "main")] });
    expect((await loadSongV2Snapshot(b, songId)).hydrated.arrangements[0].slides.map(slide => slide.id))
      .toEqual(["A", "C"]);
    await b.replicate.to(a);
    expect((await loadSongV2Snapshot(a, songId)).hydrated.arrangements[0].slides.map(slide => slide.id))
      .toEqual(["A", "C"]);
  });

  it("keeps apply-all formatting and a concurrent individual slide edit valid", async () => {
    const a = database("format-all-a");
    const b = database("format-all-b");
    const songId = `format-all-${sequence}`;
    await createSongV2(a, source(songId));
    await a.replicate.to(b);
    const baseA = await loadSongV2Snapshot(a, songId);
    const baseB = await loadSongV2Snapshot(b, songId);
    const formatAll = copy(baseA.hydrated);
    const individualEdit = copy(baseB.hydrated);
    formatAll.arrangements[0].slides.forEach(slide => { slide.boxes[0].isBold = true; });
    individualEdit.arrangements[0].slides[0].boxes[0].words = "Individual slide edit";

    await saveSong(a, formatAll, baseA.hydrated, undefined, baseA);
    await saveSong(b, individualEdit, baseB.hydrated, undefined, baseB);
    await a.replicate.to(b);
    await b.replicate.to(a);

    for (const replica of [a, b]) {
      const snapshot = await loadSongV2Snapshot(replica, songId);
      const slides = snapshot.hydrated.arrangements[0].slides;
      expect(slides.slice(1).every(slide => slide.boxes[0].isBold)).toBe(true);
      expect(["Base A", "Individual slide edit"]).toContain(slides[0].boxes[0].words);
      expect(slides[0].boxes[0].isBold).toBe(
        slides[0].boxes[0].words === "Base A" ? true : undefined,
      );
      const physical = await replica.get<typeof snapshot.slides[number] & { _conflicts?: string[] }>(
        getSongV2SlideDocId(songId, "main", "A"),
        { conflicts: true },
      );
      expect(physical._conflicts).toHaveLength(1);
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

  it("keeps winning slide references valid after offline removal and reorder branches", async () => {
    const invalidSongs: string[] = [];
    let reorderedWinningBranches = 0;
    const winningSlideReferencesValid: boolean[] = [];
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const a = database(`remove-reorder-a-${attempt}`);
      const b = database(`remove-reorder-b-${attempt}`);
      const songId = `remove-reorder-${sequence}-${attempt}`;
      await createSongV2(a, source(songId));
      await a.replicate.to(b);
      const baseA = await loadSongV2Snapshot(a, songId);
      const baseB = await loadSongV2Snapshot(b, songId);

      const removeSlide = copy(baseA.hydrated);
      removeSlide.arrangements[0].slides = removeSlide.arrangements[0].slides.filter(slide => slide.id !== "B");
      const reorderAndRename = copy(baseB.hydrated);
      reorderAndRename.name = `Peer title ${attempt}`;
      reorderAndRename.arrangements[0].slides = [
        reorderAndRename.arrangements[0].slides[1],
        reorderAndRename.arrangements[0].slides[0],
        reorderAndRename.arrangements[0].slides[2],
      ];
      await saveSong(a, removeSlide, baseA.hydrated, undefined, baseA);
      await saveSong(b, reorderAndRename, baseB.hydrated, undefined, baseB);
      await a.replicate.to(b);
      await b.replicate.to(a);
      await a.replicate.to(b);
      await b.replicate.to(a);

      for (const replica of [a, b]) {
        try {
          const snapshot = await loadSongV2Snapshot(replica, songId);
          if (snapshot.arrangements[0]?.slideIds.includes("B")) {
            reorderedWinningBranches += 1;
            winningSlideReferencesValid.push(snapshot.slides.some(slide => slide.id === "B"));
          }
        } catch {
          invalidSongs.push(songId);
          break;
        }
      }
    }
    expect(reorderedWinningBranches).toBeGreaterThan(0);
    expect(winningSlideReferencesValid.every(Boolean)).toBe(true);
    expect(invalidSongs).toEqual([]);
  });

  it("keeps winning arrangement references valid after offline arrangement removal and edit", async () => {
    let peerRootWinners = 0;
    const invalidSongs: string[] = [];
    const winningArrangementChildrenValid: boolean[] = [];
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const a = database(`remove-arrangement-a-${attempt}`);
      const b = database(`remove-arrangement-b-${attempt}`);
      const songId = `remove-arrangement-${sequence}-${attempt}`;
      await createSongV2(a, source(songId));
      await a.replicate.to(b);
      const baseA = await loadSongV2Snapshot(a, songId);
      const baseB = await loadSongV2Snapshot(b, songId);
      const removeArrangement = copy(baseA.hydrated);
      removeArrangement.arrangements = [];
      removeArrangement.selectedArrangement = 0;
      const editArrangement = copy(baseB.hydrated);
      editArrangement.name = `Peer root ${attempt}`;
      editArrangement.arrangements[0].name = `Peer arrangement ${attempt}`;

      await saveSong(a, removeArrangement, baseA.hydrated, undefined, baseA);
      await saveSong(b, editArrangement, baseB.hydrated, undefined, baseB);
      await a.replicate.to(b);
      await b.replicate.to(a);
      await a.replicate.to(b);
      await b.replicate.to(a);

      for (const replica of [a, b]) {
        try {
          const snapshot = await loadSongV2Snapshot(replica, songId);
          if (snapshot.root.arrangementIds.includes("main")) {
            peerRootWinners += 1;
            winningArrangementChildrenValid.push(snapshot.hydrated.arrangements[0].slides.length === 3);
          }
        } catch {
          invalidSongs.push(songId);
          break;
        }
      }
    }
    expect(peerRootWinners).toBeGreaterThan(0);
    expect(winningArrangementChildrenValid.every(Boolean)).toBe(true);
    expect(invalidSongs).toEqual([]);
  });
});
