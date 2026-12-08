import {
  initialCreateItemState,
} from "../store/createItemSlice";
import {
  buildCreateItemDraftOwner,
  clearCreateItemDraft,
  clearCreateItemDraftIfUnchanged,
  getCreateItemDraftStorageKey,
  migrateCreateItemDraftToCanonical,
  readCreateItemDraft,
  readCreateItemDraftRecovery,
  resolveCreateItemDraftConflict,
  resolveCreateItemDraftOwner,
  saveCreateItemDraft,
  saveCreateItemDraftIfUnchanged,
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

  it("refuses to replace or clear a newer draft saved by another screen", () => {
    const draftOwner = owner();
    const original = { ...initialCreateItemState, name: "Original draft", text: "Original words" };
    expect(saveCreateItemDraftIfUnchanged(draftOwner, original, null).status).toBe("saved");
    const baseline = readCreateItemDraft(draftOwner);
    expect(baseline).not.toBeNull();

    const newer = { ...original, text: "Newer words" };
    expect(saveCreateItemDraftIfUnchanged(draftOwner, newer, baseline).status).toBe("saved");

    const staleWrite = saveCreateItemDraftIfUnchanged(
      draftOwner,
      { ...original, text: "Stale tab words" },
      baseline,
    );
    expect(staleWrite.status).toBe("conflict");
    expect(clearCreateItemDraft(draftOwner, baseline)).toBe(false);
    expect(readCreateItemDraft(draftOwner)).toMatchObject({ text: "Newer words" });
  });

  it("distinguishes a changed draft from storage failure when clearing", () => {
    const draftOwner = owner();
    const original = { ...initialCreateItemState, name: "Original draft" };
    const newer = { ...initialCreateItemState, name: "Newer draft" };
    expect(saveCreateItemDraftIfUnchanged(draftOwner, original, null).status).toBe("saved");

    expect(saveCreateItemDraftIfUnchanged(draftOwner, newer, original).status).toBe("saved");
    expect(clearCreateItemDraftIfUnchanged(draftOwner, original)).toMatchObject({
      status: "conflict",
      draft: expect.objectContaining({ name: "Newer draft" }),
    });

    const key = getCreateItemDraftStorageKey(draftOwner)!;
    const removeItem = jest.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("Storage unavailable", "SecurityError");
    });
    try {
      expect(clearCreateItemDraftIfUnchanged(draftOwner, newer).status).toBe("unavailable");
      expect(localStorage.getItem(key)).not.toBeNull();
      expect(clearCreateItemDraft(draftOwner, newer)).toBe(false);
    } finally {
      removeItem.mockRestore();
    }
  });

  it("reports unavailable storage reads instead of treating them as an empty draft", () => {
    const draftOwner = owner();
    const getItem = jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("Storage blocked", "SecurityError");
    });
    try {
      expect(readCreateItemDraftRecovery(draftOwner)).toMatchObject({ available: false });
      expect(saveCreateItemDraftIfUnchanged(draftOwner, {
        ...initialCreateItemState,
        name: "Song draft",
      }).status).toBe("unavailable");
    } finally {
      getItem.mockRestore();
    }
  });

  it("uses the logical database key before and after the physical database initializes", () => {
    const beforeDatabaseReady = resolveCreateItemDraftOwner({
      churchId: "northside-church",
      userId: "operator-42",
      databaseKey: "Northside_042",
      context: "song-library",
    });
    const afterDatabaseReady = resolveCreateItemDraftOwner({
      churchId: "northside-church",
      userId: "operator-42",
      databaseKey: "Northside_042",
      physicalDatabaseKey: "worship-sync-northside_042",
      context: "song-library",
    });

    expect(getCreateItemDraftStorageKey(beforeDatabaseReady)).toBe(
      getCreateItemDraftStorageKey(afterDatabaseReady),
    );
    expect(afterDatabaseReady).toMatchObject({
      databaseKey: "northside_042",
      legacyDatabaseKey: "worship-sync-northside_042",
    });
  });

  it("migrates a prior prefixed physical database draft to its logical owner", () => {
    const previousOwner = owner({ databaseKey: "worship-sync-northside_042" });
    const currentOwner = resolveCreateItemDraftOwner({
      churchId: "church-a",
      userId: "user-a",
      databaseKey: "northside_042",
      physicalDatabaseKey: "worship-sync-northside_042",
      context: "song-library",
    });
    const draft = { ...initialCreateItemState, name: "Recovered song", text: "Saved lyrics" };

    expect(saveCreateItemDraft(previousOwner, draft)).toBe(true);
    expect(readCreateItemDraft(currentOwner)).toMatchObject({ name: "Recovered song" });
    expect(migrateCreateItemDraftToCanonical(currentOwner).status).toBe("saved");
    expect(localStorage.getItem(getCreateItemDraftStorageKey(previousOwner)!)).toBeNull();
    expect(readCreateItemDraft(currentOwner)).toMatchObject({
      name: "Recovered song",
      text: "Saved lyrics",
    });
  });

  it("preserves both drafts until an explicit choice resolves a migration conflict", () => {
    const previousOwner = owner({ databaseKey: "worship-sync-northside_042" });
    const currentOwner = resolveCreateItemDraftOwner({
      churchId: "church-a",
      userId: "user-a",
      databaseKey: "northside_042",
      physicalDatabaseKey: "worship-sync-northside_042",
      context: "song-library",
    });
    const canonicalDraft = { ...initialCreateItemState, name: "Current draft" };
    const legacyDraft = { ...initialCreateItemState, name: "Earlier draft" };
    expect(saveCreateItemDraft(currentOwner, canonicalDraft)).toBe(true);
    expect(saveCreateItemDraft(previousOwner, legacyDraft)).toBe(true);

    const recovery = readCreateItemDraftRecovery(currentOwner);
    expect(recovery.hasConflict).toBe(true);
    expect(migrateCreateItemDraftToCanonical(currentOwner).status).toBe("conflict");
    expect(localStorage.getItem(getCreateItemDraftStorageKey(currentOwner)!)).not.toBeNull();
    expect(localStorage.getItem(getCreateItemDraftStorageKey(previousOwner)!)).not.toBeNull();

    expect(resolveCreateItemDraftConflict(currentOwner, recovery, "legacy").status).toBe("saved");
    expect(readCreateItemDraft(currentOwner)).toMatchObject({ name: "Earlier draft" });
    expect(localStorage.getItem(getCreateItemDraftStorageKey(previousOwner)!)).toBeNull();
  });

  it("keeps guest drafts separate from authenticated church drafts", () => {
    const guestOwner = resolveCreateItemDraftOwner({
      loginState: "guest",
      databaseKey: "demo",
      context: "service-plan-song:/services/demo",
    });
    const authenticatedOwner = resolveCreateItemDraftOwner({
      loginState: "success",
      churchId: "demo-church",
      userId: "guest",
      databaseKey: "demo",
      context: "service-plan-song:/services/demo",
    });
    const draft = { ...initialCreateItemState, name: "Guest song" };

    expect(saveCreateItemDraft(guestOwner, draft)).toBe(true);
    expect(getCreateItemDraftStorageKey(guestOwner)).not.toBe(
      getCreateItemDraftStorageKey(authenticatedOwner),
    );
    expect(readCreateItemDraft(guestOwner)).toMatchObject({ name: "Guest song" });
    expect(readCreateItemDraft(authenticatedOwner)).toBeNull();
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
