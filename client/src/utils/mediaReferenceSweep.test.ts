import {
  PREFERENCES_POUCH_ID,
  QUICK_LINKS_POUCH_ID,
  type DBItem,
  type MediaType,
} from "../types";
import {
  hasSupersededMediaReferences,
  replaceMediaReferencesForReplacement,
  sweepMediaReferencesBeforeDelete,
} from "./mediaReferenceSweep";

const videoInputMedia = (sourceId: string): MediaType => ({
  id: `local_input_${sourceId}`,
  name: "Booth camera",
  type: "video",
  path: "",
  createdAt: "",
  updatedAt: "",
  format: "live",
  height: 1080,
  width: 1920,
  publicId: `local_input_${sourceId}`,
  background: `local-video-input://${encodeURIComponent(sourceId)}`,
  thumbnail: "",
  placeholderImage: "",
  source: "local",
  localVideoInput: {
    kind: "local-video-input",
    sourceId,
    label: "Booth camera",
  },
});

describe("sweepMediaReferencesBeforeDelete", () => {
  const matchingPreferences = (background: string) => ({
    _id: PREFERENCES_POUCH_ID,
    _rev: "1-prefs",
    preferences: {
      defaultSongBackground: { background },
      defaultTimerBackground: { background: "" },
      defaultBibleBackground: { background: "" },
      defaultFreeFormBackground: { background: "" },
    },
  });

  it("rolls back earlier reference writes when a later document write fails", async () => {
    const media = { id: "deleted", background: "https://cdn.example/deleted.png" } as MediaType;
    const preferences = matchingPreferences(media.background);
    const item = {
      _id: "saved-item",
      _rev: "1-item",
      type: "free",
      background: media.background,
      slides: [],
      arrangements: [],
    };
    const docs = new Map<string, any>([[preferences._id, preferences], [item._id, item]]);
    let putCount = 0;
    const db = {
      get: jest.fn(async (id: string) => {
        const doc = docs.get(id);
        if (doc) return doc;
        throw Object.assign(new Error("missing"), { status: 404 });
      }),
      allDocs: jest.fn(async () => ({ rows: [{ id: item._id, doc: item }], update_seq: 1 })),
      info: jest.fn(async () => ({ update_seq: 1 })),
      put: jest.fn(async (doc: any) => {
        putCount += 1;
        if (putCount === 2) throw Object.assign(new Error("disk error"), { id: item._id });
        const saved = { ...doc, _rev: `${putCount + 1}-saved` };
        docs.set(doc._id, saved);
        return { rev: saved._rev };
      }),
    } as unknown as PouchDB.Database;

    const result = await sweepMediaReferencesBeforeDelete(db, new Set([media.id]), [media]);

    expect(result).toMatchObject({ ok: false, rollbackStatus: "complete", failedDocIds: [item._id] });
    expect(docs.get(preferences._id).preferences.defaultSongBackground.background)
      .toBe(media.background);
    expect(docs.get(item._id).background).toBe(media.background);
    expect(db.put).toHaveBeenCalledTimes(3);
  });

  it("aborts on a quick-links read error but treats a missing quick-links doc as empty", async () => {
    const media = { id: "deleted", background: "https://cdn.example/deleted.png" } as MediaType;
    const preferences = matchingPreferences(media.background);
    const makeDb = (quickLinksError: Error & { status: number }) => ({
      get: jest.fn(async (id: string) => {
        if (id === PREFERENCES_POUCH_ID) return preferences;
        if (id === QUICK_LINKS_POUCH_ID) throw quickLinksError;
        throw Object.assign(new Error("missing"), { status: 404 });
      }),
      allDocs: jest.fn(async () => ({ rows: [], update_seq: 1 })),
      info: jest.fn(async () => ({ update_seq: 1 })),
      put: jest.fn(async () => ({ rev: "2" })),
    } as unknown as PouchDB.Database);

    const failingDb = makeDb(Object.assign(new Error("io"), { status: 500 }));
    const failed = await sweepMediaReferencesBeforeDelete(failingDb, new Set([media.id]), [media]);
    expect(failed).toMatchObject({ ok: false, failedDocIds: [QUICK_LINKS_POUCH_ID] });
    expect(failingDb.put).not.toHaveBeenCalled();

    const missingDb = makeDb(Object.assign(new Error("missing"), { status: 404 }));
    const missing = await sweepMediaReferencesBeforeDelete(missingDb, new Set([media.id]), [media]);
    expect(missing.ok).toBe(true);
    expect(missingDb.put).toHaveBeenCalledWith(expect.objectContaining({
      _id: PREFERENCES_POUCH_ID,
    }));
  });

  it("never rewrites v2 media storage rows that resemble saved image items", async () => {
    const mediaDoc = {
      _id: "media-item:image-1",
      _rev: "1-media",
      docType: "mediaItem",
      id: "image-1",
      type: "image",
      background: "https://cdn.example/deleted.png",
    };
    const put = jest.fn(async () => ({ ok: true, rev: "2" }));
    const db = {
      get: jest.fn(async (id: string) => {
        if (id === PREFERENCES_POUCH_ID) {
          return {
            _id: PREFERENCES_POUCH_ID,
            _rev: "1-prefs",
            preferences: {
              defaultSongBackground: { background: "song-bg" },
              defaultTimerBackground: { background: "" },
              defaultBibleBackground: { background: "bible-bg" },
              defaultFreeFormBackground: { background: "free-bg" },
            },
          };
        }
        if (id === QUICK_LINKS_POUCH_ID) {
          return { _id: QUICK_LINKS_POUCH_ID, _rev: "1-ql", quickLinks: [] };
        }
        throw Object.assign(new Error("missing"), { status: 404 });
      }),
      put,
      allDocs: jest.fn(async () => ({ rows: [{ id: mediaDoc._id, doc: mediaDoc }], update_seq: 1 })),
      info: jest.fn(async () => ({ update_seq: 1 })),
    } as unknown as PouchDB.Database;

    const deletedRow = {
      id: "image-1",
      type: "image",
      background: mediaDoc.background,
    } as MediaType;
    const result = await sweepMediaReferencesBeforeDelete(
      db,
      new Set([deletedRow.id]),
      [deletedRow],
    );

    expect(result.ok).toBe(true);
    expect(put).not.toHaveBeenCalled();
  });

  it("clears slide mediaSource for deleted live video inputs", async () => {
    const sourceId = "cam-1";
    const media = videoInputMedia(sourceId);
    const item: DBItem = {
      _id: "Live Cam Item",
      _rev: "1-abc",
      name: "Live Cam Item",
      type: "free",
      background: "",
      selectedArrangement: 0,
      arrangements: [],
      slides: [
        {
          id: "s1",
          type: "Section",
          name: "Section 1",
          mediaSource: {
            kind: "local-video-input",
            sourceId,
            label: "Booth camera",
          },
          boxes: [
            {
              words: "",
              background: "",
              fontSize: 40,
              width: 1920,
              height: 1080,
            },
            {
              words: "",
              background: "",
              fontSize: 40,
              width: 1920,
              height: 1080,
            },
          ],
        },
      ],
      shouldSendTo: { projector: true, monitor: true, stream: true },
    };

    const put = jest.fn(async (doc: DBItem) => ({
      ok: true,
      id: doc._id,
      rev: "2-def",
    }));

    const db = {
      get: jest.fn(async (id: string) => {
        if (id === PREFERENCES_POUCH_ID) {
          return {
            _id: PREFERENCES_POUCH_ID,
            _rev: "1-prefs",
            preferences: {
              defaultSongBackground: { background: "song-bg" },
              defaultTimerBackground: { background: "" },
              defaultBibleBackground: { background: "bible-bg" },
              defaultFreeFormBackground: { background: "free-bg" },
            },
          };
        }
        if (id === QUICK_LINKS_POUCH_ID) {
          return {
            _id: QUICK_LINKS_POUCH_ID,
            _rev: "1-ql",
            quickLinks: [],
          };
        }
        const missing = new Error("not_found") as Error & {
          status: number;
          name: string;
        };
        missing.status = 404;
        missing.name = "not_found";
        throw missing;
      }),
      put,
      allDocs: jest.fn(async () => ({
        rows: [{ id: item._id, doc: item }],
        update_seq: 1,
      })),
      info: jest.fn(async () => ({ update_seq: 1 })),
    } as unknown as PouchDB.Database;

    const result = await sweepMediaReferencesBeforeDelete(
      db,
      new Set([media.id]),
      [media],
    );

    expect(result.ok).toBe(true);
    expect(put).toHaveBeenCalled();
    const saved = put.mock.calls[0][0] as DBItem;
    expect(saved.slides?.[0]?.mediaSource).toBeUndefined();
  });
});

describe("replaceMediaReferencesForReplacement", () => {
  it("persists song replacement without root slide or monitor clone fields", async () => {
    const oldMedia = {
      id: "old-song-image",
      name: "Old",
      type: "image",
      background: "https://cdn.example/old-song.png",
    } as MediaType;
    const newMedia = {
      ...oldMedia,
      id: "new-song-image",
      background: "https://cdn.example/new-song.png",
    } as MediaType;
    const song: DBItem = {
      _id: "song-replacement",
      _rev: "1-song",
      name: "Song",
      type: "song",
      slides: [{
        id: "legacy-root",
        type: "Verse",
        name: "Verse 1",
        boxes: [],
        monitorCurrentBandBoxes: [{ id: "root-clone" }],
      }],
      monitorLayout: { currentFontSizePx: 18, nextFontSizePx: 17 },
      arrangements: [{
        id: "arr-1",
        name: "Master",
        formattedLyrics: [],
        songOrder: [],
        monitorLayout: { currentFontSizePx: 30, nextFontSizePx: 29 },
        slides: [{
          id: "song-slide",
          type: "Verse",
          name: "Verse 1",
          boxes: [{ id: "background", background: oldMedia.background, mediaInfo: oldMedia }],
          monitorCurrentBandBoxes: [{ id: "arr-clone" }],
          monitorNextBandBoxes: [{ id: "arr-next-clone" }],
        }],
      }],
    } as unknown as DBItem;
    const preferences = {
      _id: PREFERENCES_POUCH_ID,
      _rev: "1-prefs",
      preferences: {
        defaultSongBackground: { background: "" },
        defaultTimerBackground: { background: "" },
        defaultBibleBackground: { background: "" },
        defaultFreeFormBackground: { background: "" },
      },
    };
    const docs = new Map<string, any>([[PREFERENCES_POUCH_ID, preferences], [song._id, song]]);
    const db = {
      get: jest.fn(async (id: string) => docs.get(id)),
      put: jest.fn(async (doc: any) => {
        docs.set(doc._id, doc);
        return { ok: true, id: doc._id, rev: "2-saved" };
      }),
      allDocs: jest.fn(async () => ({ rows: [...docs.values()].map((doc) => ({ id: doc._id, doc })), update_seq: 1 })),
      info: jest.fn(async () => ({ update_seq: 1 })),
    } as unknown as PouchDB.Database;

    const result = await replaceMediaReferencesForReplacement(db, { oldMedia, newMedia });

    expect(result.ok).toBe(true);
    const saved = docs.get(song._id) as DBItem;
    expect(saved).not.toHaveProperty("slides");
    expect(saved).not.toHaveProperty("monitorLayout");
    expect(saved.arrangements[0].monitorLayout).toEqual({ currentFontSizePx: 30, nextFontSizePx: 29 });
    expect(saved.arrangements[0].slides[0].boxes[0].mediaInfo).toEqual(newMedia);
    expect(saved.arrangements[0].slides[0]).not.toHaveProperty("monitorCurrentBandBoxes");
    expect(saved.arrangements[0].slides[0]).not.toHaveProperty("monitorNextBandBoxes");
  });

  it("migrates saved item, arrangement, preference, quick-link, and overlay references", async () => {
    const oldMedia = {
      id: "canva-image-1",
      name: "Welcome",
      type: "image",
      background: "https://cdn.example/old.png?signature=old",
      thumbnail: "https://cdn.example/old-thumb.png?x=1",
    } as MediaType;
    const newMedia = {
      ...oldMedia,
      background: "https://cdn.example/new.png",
      thumbnail: "https://cdn.example/new-thumb.png",
      publicId: "new-public-id",
    } as MediaType;
    const item = {
      _id: "item-1",
      type: "free",
      background: "https://cdn.example/old.png",
      slides: [
        {
          id: "slide-1",
          type: "Section",
          name: "Keep this label",
          boxes: [
            {
              words: "Keep this text",
              background: "https://cdn.example/old.png?cache=1",
              mediaInfo: { ...oldMedia },
              width: 1920,
              height: 1080,
            },
          ],
          monitorCurrentBandBoxes: [
            {
              words: "Keep monitor text",
              background: oldMedia.background,
              mediaInfo: { ...oldMedia },
              width: 1920,
              height: 540,
            },
          ],
        },
      ],
      arrangements: [
        {
          name: "Arrangement",
          slides: [
            {
              id: "arrangement-slide",
              type: "Section",
              name: "Arrangement slide",
              boxes: [
                {
                  background: oldMedia.background,
                  mediaInfo: { ...oldMedia },
                  width: 1920,
                  height: 1080,
                },
              ],
            },
          ],
        },
      ],
    };
    const preferences = {
      _id: PREFERENCES_POUCH_ID,
      _rev: "1-prefs",
      preferences: {
        defaultSongBackground: {
          background: oldMedia.background,
          mediaInfo: { ...oldMedia },
        },
        defaultTimerBackground: { background: "" },
        defaultBibleBackground: { background: "bible" },
        defaultFreeFormBackground: { background: "free" },
      },
    };
    const quickLinks = {
      _id: QUICK_LINKS_POUCH_ID,
      _rev: "1-quick-links",
      quickLinks: [
        {
          id: "ql-1",
          label: "Welcome",
          canDelete: true,
          presentationInfo: {
            type: "free",
            name: "Welcome",
            slide: {
              id: "quick-slide",
              type: "Section",
              name: "Quick slide",
              boxes: [
                {
                  background: oldMedia.background,
                  mediaInfo: { ...oldMedia },
                  width: 1920,
                  height: 1080,
                },
              ],
            },
            nextSlide: null,
            imageOverlayInfo: {
              id: "overlay-image",
              type: "image",
              imageUrl: oldMedia.background,
            },
          },
        },
      ],
    };
    const overlay = {
      _id: "overlay-1",
      _rev: "1-overlay",
      id: "overlay-1",
      type: "image",
      imageUrl: "https://cdn.example/old.png?overlay=1",
    };
    const docs = new Map<string, any>([
      [PREFERENCES_POUCH_ID, preferences],
      [QUICK_LINKS_POUCH_ID, quickLinks],
      [item._id, item],
      [overlay._id, overlay],
    ]);
    const put = jest.fn(async (doc: any) => {
      docs.set(doc._id, { ...doc, _rev: `${Number(doc._rev?.[0] || 1) + 1}-saved` });
      return { ok: true, id: doc._id, rev: docs.get(doc._id)._rev };
    });
    const db = {
      get: jest.fn(async (id: string) => docs.get(id)),
      put,
      allDocs: jest.fn(async () => ({
        rows: [...docs.values()].map((doc) => ({ id: doc._id, doc })),
        update_seq: 1,
      })),
      info: jest.fn(async () => ({ update_seq: 1 })),
    } as unknown as PouchDB.Database;

    const result = await replaceMediaReferencesForReplacement(db, {
      oldMedia,
      newMedia,
    });

    expect(result.ok).toBe(true);
    expect(result.rollbackStatus).toBe("not_needed");
    const savedItem = docs.get(item._id);
    expect(savedItem.background).toBe(newMedia.background);
    expect(savedItem.slides[0].boxes[0].background).toBe(newMedia.background);
    expect(savedItem.slides[0].boxes[0].mediaInfo).toEqual(newMedia);
    expect(savedItem.slides[0].boxes[0].words).toBe("Keep this text");
    expect(savedItem.arrangements[0].slides[0].boxes[0].mediaInfo).toEqual(
      newMedia,
    );
    expect(docs.get(PREFERENCES_POUCH_ID).preferences.defaultSongBackground).toEqual({
      background: newMedia.background,
      mediaInfo: newMedia,
    });
    expect(
      docs.get(QUICK_LINKS_POUCH_ID).quickLinks[0].presentationInfo.slide
        .boxes[0].mediaInfo,
    ).toEqual(newMedia);
    expect(
      docs.get(QUICK_LINKS_POUCH_ID).quickLinks[0].presentationInfo
        .imageOverlayInfo.imageUrl,
    ).toBe(newMedia.background);
    expect(docs.get(overlay._id).imageUrl).toBe(newMedia.background);
  });

  it("rolls back already-written documents when a later reference save fails", async () => {
    const oldMedia = {
      id: "old",
      background: "https://cdn.example/old.png",
    } as MediaType;
    const newMedia = {
      ...oldMedia,
      background: "https://cdn.example/new.png",
    } as MediaType;
    const preferences = {
      _id: PREFERENCES_POUCH_ID,
      _rev: "1-prefs",
      preferences: {
        defaultSongBackground: { background: oldMedia.background },
        defaultTimerBackground: { background: "" },
        defaultBibleBackground: { background: "" },
        defaultFreeFormBackground: { background: "" },
      },
    };
    const item = {
      _id: "item-rollback",
      type: "free",
      background: oldMedia.background,
      slides: [],
      arrangements: [],
    };
    const docs = new Map<string, any>([[PREFERENCES_POUCH_ID, preferences], [item._id, item]]);
    let putCount = 0;
    const db = {
      get: jest.fn(async (id: string) => docs.get(id)),
      allDocs: jest.fn(async () => ({ rows: [{ id: item._id, doc: item }], update_seq: 1 })),
      info: jest.fn(async () => ({ update_seq: 1 })),
      put: jest.fn(async (doc: any) => {
        putCount += 1;
        if (putCount === 2) throw new Error("conflict");
        docs.set(doc._id, doc);
        return { rev: "2-saved" };
      }),
    } as unknown as PouchDB.Database;

    const result = await replaceMediaReferencesForReplacement(db, {
      oldMedia,
      newMedia,
    });

    expect(result.ok).toBe(false);
    expect(result.rollbackStatus).toBe("complete");
    expect(docs.get(PREFERENCES_POUCH_ID).preferences.defaultSongBackground.background).toBe(
      oldMedia.background,
    );
  });

  it("keeps song rollback documents in the canonical persisted shape", async () => {
    const oldMedia = {
      id: "old-song-rollback",
      background: "https://cdn.example/old-song-rollback.png",
    } as MediaType;
    const newMedia = {
      ...oldMedia,
      background: "https://cdn.example/new-song-rollback.png",
    } as MediaType;
    const song = {
      _id: "song-rollback",
      _rev: "1-song",
      name: "Legacy Song",
      type: "song",
      selectedArrangement: 0,
      slides: [{
        id: "legacy-slide",
        type: "Verse",
        name: "Verse 1",
        boxes: [{ id: "background", background: oldMedia.background, mediaInfo: oldMedia }],
        monitorCurrentBandBoxes: [{ id: "legacy-monitor" }],
      }],
      monitorLayout: { currentFontSizePx: 18, nextFontSizePx: 17 },
      arrangements: [{ id: "arr-1", name: "Master", formattedLyrics: [], songOrder: [], slides: [] }],
    };
    const laterItem = {
      _id: "free-after-song",
      type: "free",
      slides: [{ boxes: [{ background: oldMedia.background, mediaInfo: oldMedia }] }],
      arrangements: [],
    };
    const docs = new Map<string, any>([[song._id, song], [laterItem._id, laterItem]]);
    let putCount = 0;
    const put = jest.fn(async (doc: any) => {
      putCount += 1;
      if (putCount === 2) throw new Error("later reference failed");
      docs.set(doc._id, doc);
      return { rev: "2-saved" };
    });
    const db = {
      get: jest.fn(async (id: string) => {
        if (id === PREFERENCES_POUCH_ID) {
          return {
            _id: PREFERENCES_POUCH_ID,
            _rev: "1-prefs",
            preferences: {
              defaultSongBackground: { background: "" },
              defaultTimerBackground: { background: "" },
              defaultBibleBackground: { background: "" },
              defaultFreeFormBackground: { background: "" },
            },
          };
        }
        throw Object.assign(new Error("not found"), { status: 404 });
      }),
      put,
      allDocs: jest.fn(async () => ({
        rows: [...docs.values()].map((doc) => ({ id: doc._id, doc })),
        update_seq: 1,
      })),
      info: jest.fn(async () => ({ update_seq: 1 })),
    } as unknown as PouchDB.Database;

    const result = await replaceMediaReferencesForReplacement(db, { oldMedia, newMedia });

    expect(result.ok).toBe(false);
    expect(result.rollbackStatus).toBe("complete");
    const rollbackSong = put.mock.calls[2][0] as DBItem;
    expect(rollbackSong).not.toHaveProperty("slides");
    expect(rollbackSong).not.toHaveProperty("monitorLayout");
    expect(rollbackSong.arrangements[0].slides[0].boxes[0].background).toBe(oldMedia.background);
    expect(rollbackSong.arrangements[0].slides[0]).not.toHaveProperty("monitorCurrentBandBoxes");
  });

  it("reports uncertain rollback when restoring a written document fails", async () => {
    const oldMedia = {
      id: "old-uncertain",
      background: "https://cdn.example/old-uncertain.png",
    } as MediaType;
    const newMedia = {
      ...oldMedia,
      background: "https://cdn.example/new-uncertain.png",
    } as MediaType;
    const preferences = {
      _id: PREFERENCES_POUCH_ID,
      _rev: "1-prefs",
      preferences: {
        defaultSongBackground: { background: oldMedia.background },
        defaultTimerBackground: { background: "" },
        defaultBibleBackground: { background: "" },
        defaultFreeFormBackground: { background: "" },
      },
    };
    const item = {
      _id: "item-uncertain",
      type: "free",
      background: oldMedia.background,
      slides: [],
      arrangements: [],
    };
    const docs = new Map<string, any>([
      [PREFERENCES_POUCH_ID, preferences],
      [item._id, item],
    ]);
    let putCount = 0;
    const db = {
      get: jest.fn(async (id: string) => docs.get(id)),
      allDocs: jest.fn(async () => ({ rows: [{ id: item._id, doc: item }], update_seq: 1 })),
      info: jest.fn(async () => ({ update_seq: 1 })),
      put: jest.fn(async (doc: any) => {
        putCount += 1;
        if (putCount === 2) throw new Error("conflict");
        if (putCount === 3) throw new Error("rollback conflict");
        docs.set(doc._id, doc);
        return { rev: "2-saved" };
      }),
    } as unknown as PouchDB.Database;

    const result = await replaceMediaReferencesForReplacement(db, {
      oldMedia,
      newMedia,
    });

    expect(result.ok).toBe(false);
    expect(result.rollbackStatus).toBe("uncertain");
  });

  it("detects saved references that still point at a superseded rendition", async () => {
    const oldMedia = { id: "canva-ref", background: "https://cdn.example/old.png", publicId: "old" } as MediaType;
    const currentMedia = { ...oldMedia, background: "https://cdn.example/new.png", publicId: "new" } as MediaType;
    const docs = new Map<string, any>([
      ["media", { _id: "media", list: [currentMedia] }],
      ["item-stale", { _id: "item-stale", type: "free", slides: [{ boxes: [{ mediaInfo: oldMedia, background: oldMedia.background }] }] }],
    ]);
    const db = {
      allDocs: jest.fn(async () => ({ rows: [...docs.values()].map((doc) => ({ id: doc._id, doc })), update_seq: 1 })),
      info: jest.fn(async () => ({ update_seq: 1 })),
    } as unknown as PouchDB.Database;

    await expect(hasSupersededMediaReferences(db, oldMedia, currentMedia)).resolves.toBe(true);
    docs.set("item-stale", { _id: "item-stale", type: "free", slides: [{ boxes: [{ mediaInfo: currentMedia, background: currentMedia.background }] }] });
    await expect(hasSupersededMediaReferences(db, oldMedia, currentMedia)).resolves.toBe(false);
  });
});
