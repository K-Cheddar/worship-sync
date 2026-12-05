import {
  initialCreateItemState,
} from "../store/createItemSlice";
import {
  buildCreateItemDraftOwner,
  clearCreateItemDraft,
  getCreateItemDraftStorageKey,
  readCreateItemDraft,
  saveCreateItemDraft,
} from "./createItemDraftPersistence";

const owner = (overrides: Partial<{
  churchId: string;
  userId: string;
  databaseKey: string;
  context: string;
}> = {}) => buildCreateItemDraftOwner({
  churchId: "church-a",
  userId: "user-a",
  databaseKey: "db-a",
  context: "song-library",
  ...overrides,
});

describe("create item draft persistence", () => {
  beforeEach(() => localStorage.clear());

  it("saves only meaningful draft fields under an account and context scope", () => {
    const firstOwner = owner();
    const draft = {
      ...initialCreateItemState,
      name: "New song",
      text: "Verse one",
      lyricsImportError: "Temporary lookup error",
      lyricsImportCandidates: [],
    };

    expect(saveCreateItemDraft(firstOwner, draft)).toBe(true);
    expect(readCreateItemDraft(firstOwner)).toEqual({
      ...initialCreateItemState,
      name: "New song",
      text: "Verse one",
      lyricsImportCandidates: [],
      lyricsImportError: "",
    });
    expect(localStorage.getItem(getCreateItemDraftStorageKey(firstOwner)!))
      .not.toContain("Temporary lookup error");
  });

  it("does not expose a draft to another church or creation context", () => {
    const firstOwner = owner();
    const draft = { ...initialCreateItemState, name: "New song" };
    expect(saveCreateItemDraft(firstOwner, draft)).toBe(true);

    expect(readCreateItemDraft(owner({ churchId: "church-b" }))).toBeNull();
    expect(readCreateItemDraft(owner({ context: "controller" }))).toBeNull();
    expect(readCreateItemDraft(owner({ userId: "user-b" }))).toBeNull();
  });

  it("preserves reviewed song metadata and edited fields across reload recovery", () => {
    const draftOwner = owner();
    const draft = {
      ...initialCreateItemState,
      name: "Reviewed title",
      text: "Edited lyrics",
      songArtist: "Reviewed artist",
      songAlbum: "Reviewed album",
      songMetadata: {
        source: "genius" as const,
        trackName: "Original title",
        artistName: "Original artist",
        albumName: "Original album",
        importedAt: "2026-12-04T00:00:00.000Z",
        geniusId: 42,
        geniusUrl: "https://genius.com/example",
        plainLyrics: "Original imported lyrics",
        syncedLyrics: null,
      },
    };

    expect(saveCreateItemDraft(draftOwner, draft)).toBe(true);
    expect(readCreateItemDraft(draftOwner)).toMatchObject({
      name: "Reviewed title",
      text: "Edited lyrics",
      songArtist: "Reviewed artist",
      songAlbum: "Reviewed album",
      songMetadata: expect.objectContaining({
        source: "genius",
        geniusId: 42,
        geniusUrl: "https://genius.com/example",
        trackName: "Original title",
        plainLyrics: "Original imported lyrics",
      }),
    });
  });

  it("clears a saved draft when requested", () => {
    const draftOwner = owner();
    expect(saveCreateItemDraft(draftOwner, {
      ...initialCreateItemState,
      name: "New song",
    })).toBe(true);

    expect(clearCreateItemDraft(draftOwner)).toBe(true);
    expect(readCreateItemDraft(draftOwner)).toBeNull();
  });

  it("requires an account identifier before writing local draft data", () => {
    const anonymousOwner = buildCreateItemDraftOwner({
      churchId: "church-a",
      databaseKey: "db-a",
      context: "song-library",
    });

    expect(getCreateItemDraftStorageKey(anonymousOwner)).toBeNull();
    expect(saveCreateItemDraft(anonymousOwner, {
      ...initialCreateItemState,
      name: "New song",
    })).toBe(false);
  });

  it("requires a church scope and treats an absent scope as having nothing to clear", () => {
    const noChurchOwner = buildCreateItemDraftOwner({
      userId: "user-a",
      databaseKey: "db-a",
      context: "song-library",
    });

    expect(getCreateItemDraftStorageKey(noChurchOwner)).toBeNull();
    expect(clearCreateItemDraft(noChurchOwner)).toBe(true);
  });
});
