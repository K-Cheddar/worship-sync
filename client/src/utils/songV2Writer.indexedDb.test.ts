import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import type { DBItem } from "../types";
import { createSong, deleteSong, deleteSongV2AfterValidation, loadSong, loadSongV2Snapshot, saveSong, songToLibraryProjection, SongV2DeletedError, SongV2DeletionDeferredError, SongV2DeletionIncompleteError } from "./songPersistence";
import { createSongV2, ensureSongV2CleanupDiscovery, persistSongV2CleanupErrors, reconcilePendingSongV2Cleanup, reconcileSongV2Orphans, resumeSongV2Write, saveSongV2, saveSongV2FromBaseline, SongV2MutationNotAuthorizedError, SongV2WriteError } from "./songV2Writer";
import { persistLocalImageCloudCopy } from "./localImageAssets";

const source = (): DBItem => ({
  _id: "real-song", name: "Song", type: "song", selectedArrangement: 0, slides: [],
  shouldSendTo: { projector: true, monitor: true, stream: true },
  arrangements: [{
    id: "a", name: "A", formattedLyrics: [], songOrder: [],
    slides: [1, 2, 3].map(n => ({
      id: `s${n}`, name: `Verse ${n}`, type: "Verse",
      boxes: [{ id: `box${n}`, words: `Words ${n}`, width: 1920, height: 1080 }],
    })),
  }],
});
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
let sequence = 0;

describe("Song v2 writer with real PouchDB over IndexedDB", () => {
  let db: PouchDB.Database;
  beforeEach(() => {
    sequence += 1;
    db = new PouchDB(`song-v2-writer-${sequence}`, { adapter: "idb" });
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await db.destroy();
  });

  it("rebases a legacy song field edit on the current winner and skips an already-saved intention", async () => {
    const peer = new PouchDB("legacy-song-peer-" + sequence, { adapter: "idb" });
    try {
      await createSong(db, source());
      await db.replicate.to(peer);
      const baseline = await loadSong(db, "real-song");
      const titleEdit = copy(baseline);
      titleEdit.name = "Peer title";
      await saveSong(db, titleEdit, baseline);
      await db.replicate.to(peer);

      const linksEdit = copy(baseline);
      linksEdit.songLinks = [{ id: "link-1", label: "Reference", url: "https://example.com/song" }];
      const put = jest.spyOn(peer, "put");
      const saved = await saveSong(peer, linksEdit, baseline);

      expect(saved.name).toBe("Peer title");
      expect(saved.songLinks).toEqual(linksEdit.songLinks);
      expect(put).toHaveBeenCalledTimes(1);

      const revision = saved._rev;
      const updatedAt = saved.updatedAt;
      const noOp = await saveSong(peer, linksEdit, baseline);
      expect(noOp._rev).toBe(revision);
      expect(noOp.updatedAt).toBe(updatedAt);
      expect(put).toHaveBeenCalledTimes(1);
      expect((await loadSong(peer, "real-song")).name).toBe("Peer title");
    } finally {
      await peer.destroy();
    }
  });

  it("retries a legacy revision race against the winner and keeps the peer's unrelated field", async () => {
    await createSong(db, source());
    const baseline = await loadSong(db, "real-song");
    const desired = copy(baseline);
    desired.songLinks = [{ id: "link-race", label: "Reference", url: "https://example.com/race" }];
    const originalPut = db.put.bind(db);
    let injectedRace = false;
    const put = jest.spyOn(db, "put").mockImplementation(async next => {
      if (!injectedRace) {
        injectedRace = true;
        const current = await db.get<DBItem>("real-song");
        await originalPut({ ...current, name: "Concurrent title" });
        throw Object.assign(new Error("revision conflict"), { status: 409 });
      }
      return originalPut(next);
    });

    const saved = await saveSong(db, desired, baseline);

    expect(put).toHaveBeenCalledTimes(2);
    expect(saved.name).toBe("Concurrent title");
    expect(saved.songLinks).toEqual(desired.songLinks);
    expect((await loadSong(db, "real-song")).name).toBe("Concurrent title");
  });

  it("uses the legacy winner without historical reads and leaves incompatible offline leaves untouched", async () => {
    const peer = new PouchDB("legacy-song-conflict-peer-" + sequence, { adapter: "idb" });
    try {
      await createSong(db, source());
      await db.replicate.to(peer);
      const baseline = await loadSong(db, "real-song");
      const left = copy(baseline);
      const right = copy(baseline);
      left.name = "Offline left";
      right.name = "Offline right";
      await saveSong(db, left, baseline);
      await saveSong(peer, right, baseline);
      await db.replicate.to(peer);
      await peer.replicate.to(db);

      const put = jest.spyOn(db, "put");
      const get = jest.spyOn(db, "get");
      const latest = await loadSong(db, "real-song");
      const intended = copy(baseline);
      intended.name = "Follow-up edit";

      await expect(saveSong(db, intended, baseline)).rejects.toMatchObject({
        code: "LEGACY_SONG_CONCURRENT_EDIT",
        fields: ["name"],
      });

      expect(put).not.toHaveBeenCalled();
      expect(get.mock.calls.some(([, options]) =>
        (options as unknown as { rev?: string })?.rev,
      )).toBe(false);
      const physical = await db.get<DBItem & { _conflicts?: string[] }>("real-song", { conflicts: true });
      expect(physical._conflicts).toHaveLength(1);
      expect((await loadSong(db, "real-song"))._rev).toBe(latest._rev);
    } finally {
      await peer.destroy();
    }
  });

  it("opens and edits a valid winning snapshot with retained historical leaves", async () => {
    const peer = new PouchDB("song-v2-winning-peer-" + sequence, { adapter: "idb" });
    try {
      await createSongV2(db, source());
      await db.replicate.to(peer);
      const baseline = await loadSongV2Snapshot(db, "real-song");
      const left = copy(baseline.hydrated);
      const right = copy(baseline.hydrated);
      left.arrangements[0].slides[0].boxes[0].words = "Offline left";
      right.arrangements[0].slides[0].boxes[0].words = "Offline right";
      await saveSong(db, left, baseline.hydrated, undefined, baseline);
      await saveSong(peer, right, baseline.hydrated, undefined, baseline);
      await db.replicate.to(peer);
      await peer.replicate.to(db);

      const current = await loadSongV2Snapshot(db, "real-song");
      expect(current.hydrated.arrangements[0].slides[0].boxes[0].words)
        .not.toBe("Words 1");
      const firstSlideId = current.slides[0]._id;
      const physicalBefore = await db.get<DBItem & { _conflicts?: string[] }>(firstSlideId, { conflicts: true });
      expect(physicalBefore._conflicts).toHaveLength(1);

      const edited = copy(current.hydrated);
      edited.arrangements[0].slides[1].boxes[0].words = "Winner based edit";
      const put = jest.spyOn(db, "put");
      const get = jest.spyOn(db, "get");
      const readsBefore = get.mock.calls.length;
      const saved = await saveSong(db, edited, current.hydrated, undefined, current);
      const readsDuringSave = get.mock.calls.slice(readsBefore);

      expect(saved.arrangements[0].slides[1].boxes[0].words).toBe("Winner based edit");
      expect(put.mock.calls.map(([document]) => document._id))
        .toEqual(["song-v2:slide:real-song:a:s2"]);
      expect(readsDuringSave.some(([, options]) => {
        const requested = options as unknown as { rev?: string; conflicts?: boolean };
        return requested?.rev || requested?.conflicts;
      })).toBe(false);
      const physicalAfter = await db.get<DBItem & { _conflicts?: string[] }>(firstSlideId, { conflicts: true });
      expect(physicalAfter._conflicts).toEqual(physicalBefore._conflicts);
    } finally {
      await peer.destroy();
    }
  });

  it("does not recreate a deleted legacy song from a stale edit", async () => {
    await createSong(db, source());
    const baseline = await loadSong(db, "real-song");
    await deleteSong(db, "real-song");
    const stale = copy(baseline);
    stale.name = "Stale edit";

    await expect(saveSong(db, stale, baseline)).rejects.toMatchObject({ status: 404 });
    await expect(db.get("real-song")).rejects.toMatchObject({ status: 404 });
  });

  it("independent slide writes survive the same stale baseline, but same-slide writes get a real 409", async () => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const first = copy(baseline.hydrated);
    const second = copy(baseline.hydrated);
    first.arrangements[0].slides[0].boxes[0].words = "First editor";
    second.arrangements[0].slides[1].boxes[0].words = "Second editor";
    await saveSongV2(db, baseline, first);
    await saveSongV2(db, baseline, second);
    const loaded = await loadSongV2Snapshot(db, "real-song");
    expect(loaded.hydrated.arrangements[0].slides.map(doc => doc.boxes[0].words))
      .toEqual(["First editor", "Second editor", "Words 3"]);
    expect(loaded.root._rev).toBe(baseline.root._rev);
    expect(loaded.arrangements[0]._rev).toBe(baseline.arrangements[0]._rev);
    expect(loaded.slides[2]._rev).toBe(baseline.slides[2]._rev);
    const conflicting = copy(baseline.hydrated);
    conflicting.arrangements[0].slides[0].boxes[0].words = "Stale edit";
    await expect(saveSongV2(db, baseline, conflicting)).rejects.toMatchObject({
      status: 409, documentId: baseline.slides[0]._id,
    });
    expect((await loadSongV2Snapshot(db, "real-song")).hydrated.arrangements[0].slides[0].boxes[0].words).toBe("First editor");
  });

  it("rebases only the active editor's changed slide and preserves a remote edit to another slide", async () => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const remote = copy(baseline.hydrated);
    remote.arrangements[0].slides[1].boxes[0].words = "Remote B";
    await saveSongV2(db, baseline, remote);
    const local = copy(baseline.hydrated);
    local.arrangements[0].slides[0].boxes[0].words = "Local A";
    const put = jest.spyOn(db, "put");
    const result = await saveSongV2FromBaseline(db, baseline.hydrated, local);
    expect(result.written).toEqual(["song-v2:slide:real-song:a:s1"]);
    expect(put.mock.calls.map(([doc]) => doc._id)).toEqual(["song-v2:slide:real-song:a:s1"]);
    expect(result.song.arrangements[0].slides.map(slide => slide.boxes[0].words))
      .toEqual(["Local A", "Remote B", "Words 3"]);
  });

  it("retries a partial slide update against the original baseline without rewriting committed slides", async () => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const local = copy(baseline.hydrated);
    local.arrangements[0].slides.forEach((slide, index) => { slide.boxes[0].words = `Local ${index + 1}`; });
    const originalPut = db.put.bind(db);
    const put = jest.spyOn(db, "put");
    let failed = false;
    put.mockImplementation(async doc => {
      if (doc._id === baseline.slides[1]._id && !failed) {
        failed = true;
        throw new Error("temporary offline failure");
      }
      return originalPut(doc);
    });
    await expect(saveSongV2FromBaseline(db, baseline.hydrated, local)).rejects.toMatchObject({
      name: "SongV2WriteError", progress: { written: [baseline.slides[0]._id] },
    });
    put.mockClear();

    const result = await saveSongV2FromBaseline(db, baseline.hydrated, local);
    expect(put.mock.calls.map(([doc]) => doc._id)).toEqual([baseline.slides[1]._id, baseline.slides[2]._id]);
    expect(result.song.arrangements[0].slides.map(slide => slide.boxes[0].words)).toEqual(["Local 1", "Local 2", "Local 3"]);
    expect(result.snapshot.slides[0]._rev).not.toBe(baseline.slides[0]._rev);
  });

  it("converges when a slide write commits but its acknowledgement is lost", async () => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const local = copy(baseline.hydrated);
    local.arrangements[0].slides[0].boxes[0].words = "Local A";
    const originalPut = db.put.bind(db);
    const put = jest.spyOn(db, "put");
    let lostAcknowledgement = false;
    put.mockImplementation(async doc => {
      const response = await originalPut(doc);
      if (doc._id === baseline.slides[0]._id && !lostAcknowledgement) {
        lostAcknowledgement = true;
        throw new Error("connection lost after commit");
      }
      return response;
    });
    await expect(saveSongV2FromBaseline(db, baseline.hydrated, local)).rejects.toMatchObject({
      name: "SongV2WriteError", progress: { written: [] }, documentId: baseline.slides[0]._id,
    });
    put.mockClear();

    const result = await saveSongV2FromBaseline(db, baseline.hydrated, local);
    expect(put).not.toHaveBeenCalled();
    expect(result.snapshot.slides[0]._rev).not.toBe(baseline.slides[0]._rev);
    expect(result.song.arrangements[0].slides[0].boxes[0].words).toBe("Local A");
  });

  it("skips already-applied root and arrangement updates and returns their current revisions", async () => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const local = copy(baseline.hydrated);
    local.name = "Local title";
    local.arrangements[0].formattedLyrics = [{ type: "Verse", name: "Verse 1", words: "Local lyrics", slideSpan: 1, id: "lyric-1" }];
    const put = jest.spyOn(db, "put");
    // Model a prior interactive attempt that durably wrote both authored documents.
    await saveSongV2FromBaseline(db, baseline.hydrated, local);
    const root = await db.get(baseline.root._id);
    const arrangement = await db.get(baseline.arrangements[0]._id);
    put.mockClear();

    const result = await saveSongV2FromBaseline(db, baseline.hydrated, local);
    expect(put).not.toHaveBeenCalled();
    expect(result.snapshot.root._rev).toBe(root._rev);
    expect(result.snapshot.arrangements[0]._rev).toBe(arrangement._rev);
  });

  it("resumes an exact-match orphan slide and still conflicts on a different orphan", async () => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const local = copy(baseline.hydrated);
    local.arrangements[0].slides.push({ id: "new", name: "New", type: "Verse", boxes: [] } as never);
    const originalPut = db.put.bind(db);
    const put = jest.spyOn(db, "put");
    const orphanDocs = (await import("./songPersistence")).serializeSongToV2Documents(local);
    const orphan = orphanDocs.slides[orphanDocs.slides.length - 1];
    const other = copy(baseline.hydrated);
    other.arrangements[0].slides.push({ id: "different", name: "Different", type: "Verse", boxes: [] } as never);
    const differentDocs = (await import("./songPersistence")).serializeSongToV2Documents(other);
    const differentOrphan = differentDocs.slides[differentDocs.slides.length - 1];
    await db.put({ ...differentOrphan, name: "Someone else's content" } as never);
    await expect(saveSongV2FromBaseline(db, baseline.hydrated, other)).rejects.toMatchObject({
      name: "SongV2ConcurrentEditError", documentId: differentOrphan._id, reason: "already-exists",
    });
    let failManifest = true;
    put.mockImplementation(async doc => {
      if (doc._id === baseline.arrangements[0]._id && failManifest) {
        failManifest = false;
        throw new Error("manifest temporarily offline");
      }
      return originalPut(doc);
    });
    await expect(saveSongV2FromBaseline(db, baseline.hydrated, local)).rejects.toMatchObject({
      name: "SongV2WriteError", progress: { created: [orphan._id] },
    });
    const orphanAfterFirstAttempt = await db.get(orphan._id);
    put.mockClear();
    const result = await saveSongV2FromBaseline(db, baseline.hydrated, local);
    expect(put.mock.calls.map(([doc]) => doc._id)).toEqual([baseline.arrangements[0]._id]);
    expect(result.written).toContain(orphan._id);
    expect(result.snapshot.slides.find(slide => slide._id === orphan._id)?._rev).toBe(orphanAfterFirstAttempt._rev);
    expect(result.snapshot.slides.some(slide => slide._id === orphan._id)).toBe(true);

  });

  it("resumes an exact-match orphan arrangement and its slides after root publication fails", async () => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const local = copy(baseline.hydrated);
    local.arrangements.push({ id: "new", name: "New", formattedLyrics: [], songOrder: [], slides: [
      { id: "new-slide", name: "New slide", type: "Verse", boxes: [] },
    ] });
    const originalPut = db.put.bind(db);
    const put = jest.spyOn(db, "put");
    let failed = false;
    put.mockImplementation(async doc => {
      if (doc._id === baseline.root._id && !failed) {
        failed = true;
        throw new Error("root publication failed");
      }
      return originalPut(doc);
    });
    await expect(saveSongV2FromBaseline(db, baseline.hydrated, local)).rejects.toMatchObject({
      name: "SongV2WriteError", progress: { created: ["song-v2:slide:real-song:new:new-slide", "song-v2:arrangement:real-song:new"] },
    });
    const childBeforeRetry = await db.get("song-v2:slide:real-song:new:new-slide");
    const arrangementBeforeRetry = await db.get("song-v2:arrangement:real-song:new");
    put.mockClear();

    const result = await saveSongV2FromBaseline(db, baseline.hydrated, local);
    expect(put.mock.calls.map(([doc]) => doc._id)).toEqual([
      baseline.root._id,
    ]);
    expect(result.snapshot.slides.find(slide => slide._id === childBeforeRetry._id)?._rev).toBe(childBeforeRetry._rev);
    expect(result.snapshot.arrangements.find(arrangement => arrangement._id === arrangementBeforeRetry._id)?._rev)
      .toBe(arrangementBeforeRetry._rev);
    expect(result.song.arrangements.map(arrangement => arrangement.id)).toEqual(["a", "new"]);
    expect(result.song.arrangements[1].slides[0].id).toBe("new-slide");
  });

  it("recognizes completed manifest-backed deletes and rejects a missing referenced slide", async () => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const removedArrangement = copy(baseline.hydrated);
    removedArrangement.arrangements = [];
    const put = jest.spyOn(db, "put");
    await saveSongV2(db, baseline, removedArrangement);
    put.mockClear();
    const retry = await saveSongV2FromBaseline(db, baseline.hydrated, removedArrangement);
    expect(put).not.toHaveBeenCalled();
    expect(retry.snapshot.root._rev).not.toBe(baseline.root._rev);
    expect(retry.snapshot.arrangements).toEqual([]);
    expect(retry.snapshot.slides).toEqual([]);

    const secondSong = source();
    secondSong._id = "other-song";
    await createSongV2(db, secondSong);
    const secondBaseline = await loadSongV2Snapshot(db, "other-song");
    const removeFirstSlide = copy(secondBaseline.hydrated);
    removeFirstSlide.arrangements[0].slides.shift();
    await db.remove(secondBaseline.slides[0]._id, secondBaseline.slides[0]._rev!);
    put.mockClear();
    await expect(saveSongV2FromBaseline(db, secondBaseline.hydrated, removeFirstSlide)).rejects.toMatchObject({
      name: "SongV2DocumentError",
    });
    expect(put).not.toHaveBeenCalled();
  });

  it("retains an unchanged child after its manifest was removed from a live root", async () => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const desired = copy(baseline.hydrated);
    desired.arrangements = [];
    const originalRemove = db.remove.bind(db);
    const remove = jest.spyOn(db, "remove");
    let failArrangementCleanup = true;
    remove.mockImplementation(async (id, rev) => {
      if (id === baseline.arrangements[0]._id && failArrangementCleanup) {
        failArrangementCleanup = false;
        throw new Error("temporary cleanup failure");
      }
      return originalRemove(id, rev);
    });
    const first = await saveSongV2(db, baseline, desired);
    expect(first.cleanupErrors.map(error => error.documentId)).toContain(baseline.arrangements[0]._id);
    expect(first.snapshot.root.arrangementIds).toEqual([]);
    expect(await db.get(baseline.root._id)).toMatchObject({ arrangementIds: [] });
    expect(await db.get(baseline.arrangements[0]._id)).toMatchObject({ _rev: baseline.arrangements[0]._rev });
    remove.mockClear();

    const retry = await saveSongV2FromBaseline(db, baseline.hydrated, desired);
    expect(remove).not.toHaveBeenCalled();
    expect(await db.get(baseline.arrangements[0]._id)).toMatchObject({ _rev: baseline.arrangements[0]._rev });
    expect(retry.snapshot.arrangements).toEqual([]);
  });

  it("routes the normal repository save API through the baseline-aware writer", async () => {
    await createSongV2(db, source());
    const baseline = await loadSong(db, "real-song");
    const desired = copy(baseline);
    desired.name = "Renamed";
    const result = await saveSong(db, desired, baseline);
    expect(result.name).toBe("Renamed");
    expect((await db.get("song-v2:root:real-song") as any).name).toBe("Renamed");
    const projection = songToLibraryProjection(result);
    expect(projection.arrangements[0].slides).toEqual([]);
    expect(projection.slides).toEqual([]);
    await expect(db.get("real-song")).rejects.toMatchObject({ status: 404 });
  });

  it("stops before the next Song V2 write when permission is removed after a child commits", async () => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const desired = copy(baseline.hydrated);
    desired.name = "Permission guarded title";
    desired.arrangements[0].slides[0].boxes[0].words = "First child committed";
    let authorized = true;
    const mutationGuard = Object.assign(
      () => authorized,
      { onWriteCommitted: () => { authorized = false; } },
    );
    const put = jest.spyOn(db, "put");

    let interrupted: SongV2WriteError | null = null;
    try {
      await saveSongV2FromBaseline(db, baseline.hydrated, desired, baseline, mutationGuard);
    } catch (error) {
      if (error instanceof SongV2WriteError) interrupted = error;
      else throw error;
    }

    expect(interrupted).toBeInstanceOf(SongV2WriteError);
    expect(interrupted?.progress.written).toEqual([baseline.slides[0]._id]);
    expect(interrupted?.remainingDocumentIds).toContain(baseline.root._id);
    expect(put.mock.calls.map(([document]) => document._id)).toEqual([baseline.slides[0]._id]);
    expect((await db.get(baseline.slides[0]._id) as any).boxes[0].words).toBe("First child committed");
    expect((await db.get(baseline.root._id) as any).name).toBe("Song");

    authorized = true;
    await resumeSongV2Write(db, interrupted!, mutationGuard);

    expect(put.mock.calls.map(([document]) => document._id)).toEqual([
      baseline.slides[0]._id,
      baseline.root._id,
    ]);
    expect((await db.get(baseline.root._id) as any).name).toBe("Permission guarded title");
    expect((await db.get(baseline.slides[0]._id) as any).boxes[0].words).toBe("First child committed");
  });

  it("enforces the mutation guard before a legacy song commit", async () => {
    await createSong(db, source());
    const baseline = await loadSong(db, "real-song");
    const desired = copy(baseline);
    desired.name = "Unauthorized title";
    const put = jest.spyOn(db, "put");

    await expect(saveSong(db, desired, baseline, undefined, undefined, () => false))
      .rejects.toBeInstanceOf(SongV2MutationNotAuthorizedError);

    expect(put).not.toHaveBeenCalled();
    expect((await loadSong(db, "real-song")).name).toBe("Song");
  });

  it("rejects a same-slide remote edit without overwriting it", async () => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const remote = copy(baseline.hydrated);
    remote.arrangements[0].slides[0].boxes[0].words = "Remote A";
    await saveSongV2(db, baseline, remote);
    const local = copy(baseline.hydrated);
    local.arrangements[0].slides[0].boxes[0].words = "Local A";
    await expect(saveSongV2FromBaseline(db, baseline.hydrated, local)).rejects.toMatchObject({
      name: "SongV2ConcurrentEditError", status: 409,
      songId: "real-song", documentId: "song-v2:slide:real-song:a:s1", documentKind: "slide",
    });
    expect((await loadSongV2Snapshot(db, "real-song")).hydrated.arrangements[0].slides[0].boxes[0].words)
      .toBe("Remote A");
  });

  it.each(["root", "arrangement"] as const)("still conflicts when the same %s unit differs from both baseline and desired", async unit => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const remote = copy(baseline.hydrated);
    const local = copy(baseline.hydrated);
    let documentId: string;
    if (unit === "root") {
      remote.name = "Remote title";
      local.name = "Local title";
      documentId = baseline.root._id;
    } else {
      remote.arrangements[0].formattedLyrics = [{ type: "Verse", name: "Remote", words: "Remote lyrics", slideSpan: 1, id: "remote" }];
      local.arrangements[0].formattedLyrics = [{ type: "Verse", name: "Local", words: "Local lyrics", slideSpan: 1, id: "local" }];
      documentId = baseline.arrangements[0]._id;
    }
    await saveSongV2(db, baseline, remote);
    await expect(saveSongV2FromBaseline(db, baseline.hydrated, local)).rejects.toMatchObject({
      name: "SongV2ConcurrentEditError", documentId, reason: "changed", documentKind: unit,
    });
  });

  it("keeps root, slide, and separate arrangement conflicts independent", async () => {
    const song = source();
    song.arrangements.push({
      id: "b", name: "B", formattedLyrics: [], songOrder: [],
      slides: [{ id: "b1", name: "B1", type: "Verse", boxes: [{ id: "b-box", words: "B old", width: 1920, height: 1080 }] }],
    });
    await createSongV2(db, song);
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const remote = copy(baseline.hydrated);
    remote.name = "Remote title";
    remote.arrangements[1].name = "Remote B";
    await saveSongV2(db, baseline, remote);
    const local = copy(baseline.hydrated);
    local.arrangements[0].slides[0].boxes[0].words = "Local slide";
    local.arrangements[0].name = "Local A";
    const result = await saveSongV2FromBaseline(db, baseline.hydrated, local);
    expect(result.written).toEqual([
      "song-v2:slide:real-song:a:s1",
      "song-v2:arrangement:real-song:a",
    ]);
    expect(result.song.name).toBe("Remote title");
    expect(result.song.arrangements.map(arrangement => arrangement.name)).toEqual(["Local A", "Remote B"]);
  });

  it("allows a root metadata edit when another editor changed a slide", async () => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const remote = copy(baseline.hydrated);
    remote.arrangements[0].slides[1].boxes[0].words = "Remote slide";
    await saveSongV2(db, baseline, remote);
    const local = copy(baseline.hydrated);
    local.songMetadata = { source: "manual", trackName: "Local metadata", importedAt: "test", artistName: "Local metadata" };
    const result = await saveSongV2FromBaseline(db, baseline.hydrated, local);
    expect(result.written).toEqual(["song-v2:root:real-song"]);
    expect(result.song.arrangements[0].slides[1].boxes[0].words).toBe("Remote slide");
    expect(result.song.songMetadata?.artistName).toBe("Local metadata");
  });

  it("conflicts before deleting a slide that changed remotely", async () => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const remote = copy(baseline.hydrated);
    remote.arrangements[0].slides[0].boxes[0].words = "Remote work";
    await saveSongV2(db, baseline, remote);
    const local = copy(baseline.hydrated);
    local.arrangements[0].slides.shift();
    const put = jest.spyOn(db, "put");
    await expect(saveSongV2FromBaseline(db, baseline.hydrated, local)).rejects.toMatchObject({
      name: "SongV2ConcurrentEditError", documentId: "song-v2:slide:real-song:a:s1", documentKind: "slide",
    });
    expect(put).not.toHaveBeenCalled();
    expect((await loadSongV2Snapshot(db, "real-song")).hydrated.arrangements[0].slides[0].boxes[0].words).toBe("Remote work");
  });

  it("does not adopt an orphan that collides with an intended deterministic create", async () => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const orphan = {
      _id: "song-v2:slide:real-song:a:new", docType: "song-v2-slide",
      songId: "real-song", arrangementId: "a", id: "new", name: "Different content",
      type: "Verse", boxes: [],
    };
    await db.put(orphan as never);
    const local = copy(baseline.hydrated);
    local.arrangements[0].slides.push({ id: "new", name: "New", type: "Verse", boxes: [] } as never);
    await expect(saveSongV2FromBaseline(db, baseline.hydrated, local)).rejects.toMatchObject({
      name: "SongV2ConcurrentEditError", documentId: orphan._id, reason: "already-exists",
    });
  });

  it("no-op save changes neither update sequence nor any revisions", async () => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const before = await db.info();
    const result = await saveSongV2(db, baseline, copy(baseline.hydrated));
    expect(result.written).toEqual([]);
    expect((await db.info()).update_seq).toBe(before.update_seq);
    expect(await loadSongV2Snapshot(db, "real-song")).toEqual(baseline);
  });

  it("manifested additions load correctly and removal tombstones only the removed child", async () => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const draft = copy(baseline.hydrated);
    draft.arrangements[0].slides.push({
      id: "new", type: "Verse", name: "New", boxes: [{ id: "new-box", words: "New", width: 1920, height: 1080 }],
    });
    const added = await saveSongV2(db, baseline, draft);
    const afterAdd = await loadSongV2Snapshot(db, "real-song");
    expect(afterAdd.slides).toHaveLength(4);
    const removedDraft = copy(afterAdd.hydrated);
    removedDraft.arrangements[0].slides.pop();
    const removed = await saveSongV2(db, afterAdd, removedDraft);
    expect(removed.deleted).toEqual(added.created);
    await expect(db.get(added.created[0])).rejects.toMatchObject({ status: 404 });
    const rows = await db.allDocs({ keys: added.created });
    expect(rows.rows).toEqual([expect.objectContaining({ value: expect.objectContaining({ deleted: true }) })]);
    const final = await loadSongV2Snapshot(db, "real-song");
    expect(final.slides).toHaveLength(3);
    expect(final.root._rev).toBe(baseline.root._rev);
    expect(final.slides.map(doc => doc._rev)).toEqual(baseline.slides.map(doc => doc._rev));
  });

  it("failed root publication leaves legacy reads intact despite persisted orphan children", async () => {
    const legacy = source();
    legacy.name = "Legacy song";
    const persisted = await createSong(db, legacy);
    const put = db.put.bind(db);
    jest.spyOn(db, "put").mockImplementation(async doc => {
      if (doc._id === "song-v2:root:real-song") throw new Error("root publication failed");
      return put(doc);
    });
    await expect(createSongV2(db, source())).rejects.toMatchObject({
      documentId: "song-v2:root:real-song",
      progress: { written: [
        "song-v2:slide:real-song:a:s1", "song-v2:slide:real-song:a:s2",
        "song-v2:slide:real-song:a:s3", "song-v2:arrangement:real-song:a",
      ] },
    });
    expect((await loadSong(db, "real-song")).name).toBe("Legacy song");
    expect((await db.get("real-song"))._rev).toBe(persisted._rev);
    await expect(loadSongV2Snapshot(db, "real-song")).rejects.toMatchObject({ status: 404 });
    expect(await db.get("song-v2:slide:real-song:a:s1")).toEqual(expect.objectContaining({ id: "s1" }));
  });

  it("finalizes a local image cloud copy in the authoritative v2 slide without a legacy document", async () => {
    const legacy = source();
    legacy.arrangements[0].slides[0].boxes[0].mediaInfo = {
      id: "asset-1", type: "image", background: "local-image://asset-1",
      localImage: { id: "asset-1", storagePolicy: "local-only" },
    } as never;
    const persisted = await createSong(db, legacy);
    await createSongV2(db, persisted);
    await db.remove(persisted._id, persisted._rev!);

    await persistLocalImageCloudCopy({
      db, itemId: persisted._id, assetId: "asset-1", mediaId: "media-1",
      url: "https://res.cloudinary.com/example/image/upload/asset-1.png",
    });

    const snapshot = await loadSongV2Snapshot(db, persisted._id);
    expect(snapshot.slides[0].boxes[0].mediaInfo?.localImage).toEqual(expect.objectContaining({
      id: "asset-1", storagePolicy: "local-and-cloud", cloudMediaId: "media-1",
      cloudUrl: "https://res.cloudinary.com/example/image/upload/asset-1.png",
    }));
    await expect(db.get(persisted._id)).rejects.toMatchObject({ status: 404 });
  });

  it("does not tombstone a removed child while the song root is still live", async () => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const removedDraft = {
      ...baseline.hydrated,
      arrangements: [{ ...baseline.hydrated.arrangements[0], slides: baseline.hydrated.arrangements[0].slides.slice(1) }],
    };
    const candidate = baseline.slides[0]._id;
    const remove = jest.spyOn(db, "remove");
    const onCleanupErrors = jest.fn();
    await expect(saveSong(db, removedDraft, baseline.hydrated, { onCleanupErrors })).resolves.toEqual(expect.objectContaining({
      docType: "song-v2-root",
    }));
    expect(onCleanupErrors).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalledWith(candidate, expect.anything());
    expect(await db.get(candidate)).toMatchObject({ docType: "song-v2-slide", id: "s1" });
    expect((await db.allDocs({ include_docs: true })).rows.some(row => (row.doc as any)?.docType === "song-v2-cleanup")).toBe(false);
    expect((await loadSongV2Snapshot(db, "real-song")).slides.map(slide => slide.id)).toEqual(["s2", "s3"]);
  });

  it("retires an old cleanup token without deleting an unreferenced child of a live song", async () => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const desired = copy(baseline.hydrated);
    desired.arrangements[0].slides.shift();
    const target = baseline.slides[0];
    const originalRemove = db.remove.bind(db);
    const remove = jest.spyOn(db, "remove").mockImplementation(async (id, rev) => {
      if (id === target._id) throw new Error("temporary cleanup failure");
      return originalRemove(id, rev);
    });
    const failedCleanup = await saveSongV2(db, baseline, desired);
    remove.mockRestore();
    await persistSongV2CleanupErrors(db, "real-song", failedCleanup.cleanupErrors);

    const maintenance = await reconcilePendingSongV2Cleanup(db, 20);

    expect(maintenance.deleted).not.toContain(target._id);
    expect(maintenance.retired).toContain(target._id);
    expect(await db.get(target._id)).toMatchObject({ id: target.id, docType: "song-v2-slide" });
    expect((await loadSongV2Snapshot(db, "real-song")).slides.map(slide => slide.id)).toEqual(["s2", "s3"]);
  });

  it("quarantines stale entries so a bounded queue can reach later cleanup work", async () => {
    await createSongV2(db, source());
    const root = await db.get<any>("song-v2:root:real-song");
    await db.put({ ...root, arrangementIds: [], deletedAt: new Date().toISOString() });
    const errors: { documentId: string; revision: string; cause: Error }[] = [];
    for (let index = 0; index < 21; index += 1) {
      const documentId = `song-v2:slide:real-song:a:orphan-${index}`;
      await db.put({
        _id: documentId, docType: "song-v2-slide", songId: "real-song",
        arrangementId: "a", id: `orphan-${index}`, boxes: [],
      } as never);
      errors.push({ documentId, revision: "stale-revision", cause: new Error("prior cleanup failed") });
    }
    await persistSongV2CleanupErrors(db, "real-song", errors);

    const first = await reconcilePendingSongV2Cleanup(db, 20);
    expect(first.quarantined).toHaveLength(20);
    expect(first.hasMore).toBe(true);
    expect((await db.allDocs({
      startkey: "song-v2:cleanup:", endkey: "song-v2:cleanup:\uffff", include_docs: true,
    })).rows.filter(row => (row.doc as any)?.docType === "song-v2-cleanup")).toHaveLength(1);

    const second = await reconcilePendingSongV2Cleanup(db, 20);
    expect(second.quarantined).toHaveLength(1);
    expect(second.hasMore).toBe(false);
    expect((await db.allDocs({
      startkey: "song-v2:cleanup:", endkey: "song-v2:cleanup:\uffff", include_docs: true,
    })).rows.filter(row => (row.doc as any)?.docType === "song-v2-cleanup")).toHaveLength(0);
    expect((await db.allDocs({ include_docs: true })).rows.filter(row => (row.doc as any)?.docType === "song-v2-cleanup-quarantine")).toHaveLength(21);
  });

  it("preserves unreferenced child documents while the song root remains live", async () => {
    await createSongV2(db, source());
    const baseline = await loadSongV2Snapshot(db, "real-song");
    const removedDraft = copy(baseline.hydrated);
    removedDraft.arrangements[0].slides.shift();
    const candidate = baseline.slides[0]._id;
    const originalRemove = db.remove.bind(db);
    jest.spyOn(db, "remove").mockImplementation(async (id, rev) => {
      if (id === candidate) throw new Error("temporary cleanup failure");
      return originalRemove(id, rev);
    });
    const removed = await saveSongV2(db, baseline, removedDraft);
    const failedRevision = removed.cleanupErrors.find(error => error.documentId === candidate)?.revision;
    expect(failedRevision).toBe(baseline.slides[0]._rev);
    jest.spyOn(db, "remove").mockImplementation(originalRemove);

    const afterRemoval = await loadSongV2Snapshot(db, "real-song");
    const republish = copy(afterRemoval.hydrated);
    republish.arrangements[0].slides.unshift(copy(baseline.hydrated.arrangements[0].slides[0]));
    await saveSongV2FromBaseline(db, afterRemoval.hydrated, republish);

    await expect(reconcileSongV2Orphans(db, "real-song", [{ documentId: candidate, revision: failedRevision }])).resolves.toEqual({
      deleted: [], skipped: [candidate], cleanupErrors: [],
    });
    expect((await loadSongV2Snapshot(db, "real-song")).slides.map(doc => doc._id)).toContain(candidate);
  });

  it("keeps whole-song v2 deletion deferred through the normal delete path", async () => {
    const legacy = await createSong(db, source());
    await createSongV2(db, legacy);
    const rootId = "song-v2:root:real-song";

    await expect(deleteSong(db, legacy._id)).rejects.toBeInstanceOf(SongV2DeletionDeferredError);

    expect(await db.get(rootId)).not.toHaveProperty("deletedAt");
    expect(await db.get(legacy._id)).toEqual(expect.objectContaining({ _id: legacy._id, type: "song" }));
    expect(await db.get("song-v2:arrangement:real-song:a")).toHaveProperty("docType", "song-v2-arrangement");
  });

  it("retains internal v2 deletion with a root tombstone before child cleanup", async () => {
    const legacy = await createSong(db, source());
    await createSongV2(db, legacy);

    const deleted = await deleteSongV2AfterValidation(db, legacy._id);

    expect(deleted._id).toBe(legacy._id);
    const tombstone = await db.get("song-v2:root:real-song");
    expect(tombstone).toEqual(expect.objectContaining({ docType: "song-v2-root", deletedAt: expect.any(String), arrangementIds: [] }));
    await expect(loadSong(db, legacy._id)).rejects.toBeInstanceOf(SongV2DeletedError);
    await expect(db.get(legacy._id)).rejects.toMatchObject({ status: 404 });
    await expect(db.get("song-v2:arrangement:real-song:a")).rejects.toMatchObject({ status: 404 });
  });

  it("reports arrangement enumeration failure and retains a durable discovery obligation", async () => {
    const legacy = await createSong(db, source());
    await createSongV2(db, legacy);
    const originalAllDocs = db.allDocs.bind(db);
    jest.spyOn(db, "allDocs").mockImplementation((async (options: PouchDB.Core.AllDocsOptions & { startkey?: string }) => {
      if (options.startkey === "song-v2:arrangement:real-song:") throw new Error("replication unavailable");
      return originalAllDocs(options as never) as never;
    }) as never);

    await expect(deleteSongV2AfterValidation(db, legacy._id)).rejects.toBeInstanceOf(SongV2DeletionIncompleteError);

    expect((await db.get("song-v2:root:real-song") as any).deletedAt).toEqual(expect.any(String));
    expect(await db.get("song-v2:cleanup-discovery:real-song")).toHaveProperty("pendingPrefixes", [
      "song-v2:arrangement:real-song:", "song-v2:slide:real-song:",
    ]);
    expect(await db.get(legacy._id)).toHaveProperty("type", "song");
    expect(await db.get("song-v2:arrangement:real-song:a")).toHaveProperty("docType", "song-v2-arrangement");
  });

  it("keeps a replicated discovery marker until its root tombstone arrives", async () => {
    await createSongV2(db, source());
    await ensureSongV2CleanupDiscovery(db, "real-song");

    const beforeTombstone = await reconcilePendingSongV2Cleanup(db, 20);
    expect(beforeTombstone.cleanupErrors).toHaveLength(1);
    expect(beforeTombstone.hasMore).toBe(true);
    expect(await db.get("song-v2:cleanup-discovery:real-song")).toHaveProperty("docType", "song-v2-cleanup-discovery");
    expect(await db.get("song-v2:arrangement:real-song:a")).toHaveProperty("docType", "song-v2-arrangement");

    const root = await db.get("song-v2:root:real-song") as any;
    await db.put({ ...root, arrangementIds: [], deletedAt: new Date().toISOString() });
    const afterTombstone = await reconcilePendingSongV2Cleanup(db, 20);

    expect(afterTombstone.deleted).toContain("song-v2:arrangement:real-song:a");
    expect(afterTombstone.cleanupErrors).toEqual([]);
    await expect(db.get("song-v2:cleanup-discovery:real-song")).rejects.toMatchObject({ status: 404 });
  });

  it("retains partial discovery when slide enumeration fails", async () => {
    const legacy = await createSong(db, source());
    await createSongV2(db, legacy);
    const originalAllDocs = db.allDocs.bind(db);
    jest.spyOn(db, "allDocs").mockImplementation((async (options: PouchDB.Core.AllDocsOptions & { startkey?: string }) => {
      if (options.startkey === "song-v2:slide:real-song:") throw new Error("replication unavailable");
      return originalAllDocs(options as never) as never;
    }) as never);

    await expect(deleteSongV2AfterValidation(db, legacy._id)).rejects.toBeInstanceOf(SongV2DeletionIncompleteError);

    expect(await db.get("song-v2:cleanup-discovery:real-song")).toHaveProperty("pendingPrefixes", [
      "song-v2:slide:real-song:",
    ]);
    const queued = await db.allDocs({
      startkey: "song-v2:cleanup:", endkey: "song-v2:cleanup:\uffff", include_docs: true,
    });
    expect(queued.rows.filter(row => (row.doc as any)?.docType === "song-v2-cleanup").map(row => (row.doc as any).documentId))
      .toContain("song-v2:arrangement:real-song:a");
    expect(await db.get("song-v2:arrangement:real-song:a")).toHaveProperty("docType", "song-v2-arrangement");
  });

  it("recovers incomplete discovery after replication resumes", async () => {
    const legacy = await createSong(db, source());
    await createSongV2(db, legacy);
    const childIds = new Set([
      "song-v2:arrangement:real-song:a",
      "song-v2:slide:real-song:a:s1",
      "song-v2:slide:real-song:a:s2",
      "song-v2:slide:real-song:a:s3",
    ]);
    const originalAllDocs = db.allDocs.bind(db);
    let replicationAvailable = false;
    jest.spyOn(db, "allDocs").mockImplementation((async (options: PouchDB.Core.AllDocsOptions & { startkey?: string }) => {
      if (options.startkey === "song-v2:slide:real-song:" && !replicationAvailable) throw new Error("replication unavailable");
      return originalAllDocs(options as never) as never;
    }) as never);

    await expect(deleteSongV2AfterValidation(db, legacy._id)).rejects.toBeInstanceOf(SongV2DeletionIncompleteError);
    replicationAvailable = true;

    const result = await reconcilePendingSongV2Cleanup(db, 20);
    expect(result.deleted.sort()).toEqual([...childIds].sort());
    expect(result.cleanupErrors).toEqual([]);
    await expect(db.get("song-v2:cleanup-discovery:real-song")).rejects.toMatchObject({ status: 404 });
    await expect(db.get("song-v2:arrangement:real-song:a")).rejects.toMatchObject({ status: 404 });
    await expect(loadSong(db, legacy._id)).rejects.toBeInstanceOf(SongV2DeletedError);
  });

  it("persists a page cursor when cleanup discovery only enumerates part of the children", async () => {
    const manySlides = source();
    manySlides.arrangements[0].slides = Array.from({ length: 25 }, (_, index) => ({
      id: `slide-${String(index).padStart(2, "0")}`,
      type: "Verse",
      name: `Verse ${index}`,
      boxes: [{ id: `box-${index}`, words: `Words ${index}`, width: 1920, height: 1080 }],
    }));
    const legacy = await createSong(db, manySlides);
    await createSongV2(db, legacy);

    await expect(deleteSongV2AfterValidation(db, legacy._id)).rejects.toBeInstanceOf(SongV2DeletionIncompleteError);

    const discovery = await db.get("song-v2:cleanup-discovery:real-song") as any;
    expect(discovery.pendingPrefixes).toContain("song-v2:slide:real-song:");
    expect(discovery.cursors["song-v2:slide:real-song:"]).toContain("song-v2:slide:real-song:a:");
    const queueRows = await db.allDocs({
      startkey: "song-v2:cleanup:", endkey: "song-v2:cleanup:\uffff", include_docs: true,
    });
    expect(queueRows.rows.filter(row => (row.doc as any)?.docType === "song-v2-cleanup")).toHaveLength(21);

    const resumed = await reconcilePendingSongV2Cleanup(db, 20);
    expect(resumed.cancelled).toBe(false);
    expect(resumed.deleted.length).toBeGreaterThanOrEqual(20);
    expect(resumed.hasMore).toBe(true);
    const final = await reconcilePendingSongV2Cleanup(db, 20);
    expect(final.hasMore).toBe(false);
    expect(final.cleanupErrors).toEqual([]);
    await expect(db.get("song-v2:cleanup-discovery:real-song")).rejects.toMatchObject({ status: 404 });
  });

  it("stops a running cleanup before the next database operation after cancellation", async () => {
    await createSongV2(db, source());
    const targetId = "song-v2:slide:real-song:a:orphan";
    await db.put({
      _id: targetId,
      docType: "song-v2-slide",
      songId: "real-song",
      arrangementId: "a",
      id: "orphan",
      boxes: [],
    } as never);
    await persistSongV2CleanupErrors(db, "real-song", [{
      documentId: targetId,
      revision: (await db.get(targetId))._rev!,
      cause: new Error("cleanup deferred"),
    }]);

    const arrangementId = "song-v2:arrangement:real-song:a";
    const originalGet = db.get.bind(db);
    let enteredArrangementRead!: () => void;
    const arrangementReadStarted = new Promise<void>(resolve => { enteredArrangementRead = resolve; });
    let continueArrangementRead!: () => void;
    const arrangementRead = new Promise<void>(resolve => { continueArrangementRead = resolve; });
    const get = jest.spyOn(db, "get").mockImplementation((async (id: string, options?: unknown) => {
      if (id === arrangementId) {
        enteredArrangementRead();
        await arrangementRead;
      }
      return originalGet(id, options as never);
    }) as any);
    const remove = jest.spyOn(db, "remove");
    const abortController = new AbortController();

    const cleanup = reconcilePendingSongV2Cleanup(db, 20, abortController.signal);
    await arrangementReadStarted;
    abortController.abort();
    continueArrangementRead();

    const result = await cleanup;
    expect(result.cancelled).toBe(true);
    expect(get.mock.calls.some(([id]) => id === targetId)).toBe(false);
    expect(remove).not.toHaveBeenCalled();
    expect(await db.get(targetId)).toHaveProperty("docType", "song-v2-slide");
  });
});

