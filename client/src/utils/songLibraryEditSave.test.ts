import type { DBItem } from "../types";
import * as songPersistence from "./songPersistence";
import * as songV2Writer from "./songV2Writer";
import {
  getSongLibraryBaselineSignature,
  getSongLibraryEditIntentSignature,
  rebaseSongEditorDraft,
  saveSongLibraryEdit,
} from "./songLibraryEditSave";

const song = (): DBItem => ({
  _id: "song-a",
  _rev: "3-root",
  type: "song",
  name: "Song A",
  selectedArrangement: 0,
  slides: [],
  shouldSendTo: { projector: true, monitor: true, stream: true },
  arrangements: [{
    id: "arrangement-a",
    name: "Master",
    formattedLyrics: [],
    songOrder: [],
    slides: [],
  }],
});

const partialProgress = {
  written: ["song-v2:slide:song-a:arrangement-a:slide-a"],
  created: [],
  deleted: [],
  cleanupErrors: [],
};

const resumeRecord = {
  documentId: "song-v2:slide:song-a:arrangement-a:slide-b",
  cause: { name: "Error", message: "temporary write failure" },
  state: {
    documents: {},
    steps: [],
    progress: partialProgress,
  },
  progress: partialProgress,
};

describe("saveSongLibraryEdit", () => {
  const db = {} as PouchDB.Database;
  const mutationGuard = () => true;

  afterEach(() => jest.restoreAllMocks());

  it("uses the existing song persistence pipeline for a new legacy edit", async () => {
    const baseline = song();
    const desired = song();
    desired.arrangements[0].formattedLyrics = [{
      id: "section-a",
      type: "Verse",
      name: "Verse 1",
      words: "Updated words",
      slideSpan: 1,
    }];
    const saved = { ...desired, _rev: "4-root" };
    const saveSpy = jest.spyOn(songPersistence, "saveSong").mockResolvedValue(saved);
    const resumeSpy = jest.spyOn(songV2Writer, "resumeSongV2Write");

    await expect(saveSongLibraryEdit({ db, baseline, desired, mutationGuard })).resolves.toBe(saved);

    expect(saveSpy).toHaveBeenCalledWith(db, desired, baseline, undefined, undefined, mutationGuard);
    expect(resumeSpy).not.toHaveBeenCalled();
  });

  it("resumes a persisted Song V2 operation instead of starting another write", async () => {
    const baseline = song();
    const desired = song();
    const saved = { ...baseline, _rev: "4-root" };
    const saveSpy = jest.spyOn(songPersistence, "saveSong");
    const resumeSpy = jest.spyOn(songV2Writer, "resumeSongV2Write").mockResolvedValue({
      song: saved,
      snapshot: {} as songPersistence.SongV2Snapshot,
      ...partialProgress,
    });
    const boundResumeRecord = {
      ...resumeRecord,
      editIntentSignature: getSongLibraryEditIntentSignature({
        arrangements: desired.arrangements,
        selectedArrangement: desired.selectedArrangement,
        songMetadata: desired.songMetadata,
      }),
      editBaselineSignature: getSongLibraryBaselineSignature(baseline),
    };

    await expect(saveSongLibraryEdit({ db, baseline, desired, mutationGuard, recoveryRetry: boundResumeRecord })).resolves.toBe(saved);

    expect(resumeSpy).toHaveBeenCalledWith(db, expect.any(songV2Writer.SongV2WriteError), mutationGuard);
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it("does not resume persisted partial progress for a different baseline or intent", async () => {
    const baseline = song();
    const desired = song();
    const resumeSpy = jest.spyOn(songV2Writer, "resumeSongV2Write");
    const saveSpy = jest.spyOn(songPersistence, "saveSong");

    await expect(saveSongLibraryEdit({
      db,
      baseline,
      desired,
      mutationGuard,
      recoveryRetry: {
        ...resumeRecord,
        editIntentSignature: "different-draft",
        editBaselineSignature: getSongLibraryBaselineSignature(baseline),
      },
    })).rejects.toMatchObject({ code: "SONG_V2_RECOVERY_INTENT_MISMATCH", status: 409 });

    expect(resumeSpy).not.toHaveBeenCalled();
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it("retries in-memory partial progress only for the same baseline and intent", async () => {
    const baseline = song();
    const desired = song();
    const error = new songV2Writer.SongV2WriteError(
      "song-v2:slide:song-a:arrangement-a:slide-b",
      new Error("temporary write failure"),
      { documents: {}, steps: [], progress: partialProgress } as never,
    );
    const saved = { ...baseline, _rev: "4-root" };
    const saveSpy = jest.spyOn(songPersistence, "saveSong");
    const resumeSpy = jest.spyOn(songV2Writer, "resumeSongV2Write").mockResolvedValue({
      song: saved,
      snapshot: {} as songPersistence.SongV2Snapshot,
      ...partialProgress,
    });
    const inMemoryRetry = {
      error,
      intentSignature: getSongLibraryEditIntentSignature({
        arrangements: desired.arrangements,
        selectedArrangement: desired.selectedArrangement,
        songMetadata: desired.songMetadata,
      }),
      baselineSignature: getSongLibraryBaselineSignature(baseline),
      ownerIdentity: null,
      database: db,
    };

    await expect(saveSongLibraryEdit({ db, baseline, desired, mutationGuard, ownerIdentity: null, inMemoryRetry })).resolves.toBe(saved);

    expect(resumeSpy).toHaveBeenCalledWith(db, error, mutationGuard);
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it("does not resume a partial write after its authored intent changes", async () => {
    const baseline = song();
    const desired = song();
    const error = new songV2Writer.SongV2WriteError(
      "song-v2:slide:song-a:arrangement-a:slide-b",
      new Error("temporary write failure"),
      { documents: {}, steps: [], progress: partialProgress } as never,
    );
    const originalIntent = getSongLibraryEditIntentSignature({
      arrangements: desired.arrangements,
      selectedArrangement: desired.selectedArrangement,
      songMetadata: desired.songMetadata,
    });
    const resumeSpy = jest.spyOn(songV2Writer, "resumeSongV2Write");
    const saveSpy = jest.spyOn(songPersistence, "saveSong");

    desired.arrangements[0].formattedLyrics = [{
      id: "new-section",
      type: "Verse",
      name: "Verse 1",
      words: "Changed authored words",
      slideSpan: 1,
    }];
    await expect(saveSongLibraryEdit({
      db,
      baseline,
      desired,
      mutationGuard,
      ownerIdentity: null,
      inMemoryRetry: {
        error,
        intentSignature: originalIntent,
        baselineSignature: getSongLibraryBaselineSignature(baseline),
        ownerIdentity: null,
        database: db,
      },
    })).rejects.toBe(error);

    expect(resumeSpy).not.toHaveBeenCalled();
    expect(saveSpy).not.toHaveBeenCalled();
  });
});

describe("rebaseSongEditorDraft", () => {
  it("keeps post-submit lyric edits while adopting peer metadata, additions, removals, and ordering", () => {
    const submitted = [
      { id: "main", name: "Master", slides: [
        { id: "a", words: "Submitted A" },
        { id: "b", words: "Submitted B" },
      ] },
      { id: "alternate", name: "Alternate", slides: [] },
    ];
    const latestDraft = [
      { id: "alternate", name: "Alternate", slides: [] },
      { id: "main", name: "Master", slides: [
        { id: "a", words: "Typed after submit" },
      ] },
      { id: "local-addition", name: "New local", slides: [] },
    ];
    const authoritative = [
      { id: "main", name: "Master", slides: [
        { id: "a", words: "Submitted A" },
        { id: "b", words: "Peer B" },
      ] },
      { id: "alternate", name: "Alternate renamed by peer", slides: [] },
      { id: "peer-addition", name: "Peer arrangement", slides: [] },
    ];

    expect(rebaseSongEditorDraft(submitted, latestDraft, authoritative)).toEqual([
      { id: "alternate", name: "Alternate renamed by peer", slides: [] },
      { id: "main", name: "Master", slides: [{ id: "a", words: "Typed after submit" }] },
      { id: "local-addition", name: "New local", slides: [] },
      { id: "peer-addition", name: "Peer arrangement", slides: [] },
    ]);
  });

  it("preserves local post-submit metadata changes and keeps other peer metadata", () => {
    expect(rebaseSongEditorDraft(
      { artist: "Original", copyright: "Old" },
      { artist: "Typed after submit", copyright: "Old" },
      { artist: "Peer artist", copyright: "Peer copyright" },
    )).toEqual({ artist: "Typed after submit", copyright: "Peer copyright" });
  });
});
