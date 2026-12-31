import {
  createSections,
  createNewSong,
  createNewItemInDb,
  createNewFreeForm,
  runCanvaCustomItemCreationOnce,
  createNewBible,
  createNewTimer,
  updateFormattedSections,
  makeUnique,
  getBibleItemName,
  getBibleVerseRange,
  buildBibleOpenAtSearchParams,
  createItemFromProps,
  updateItemInList,
  patchItemInList,
  getServiceItemListBackgroundPatch,
  buildServiceTimeItem,
  removeParentheticalPhrases,
  createNewItemList,
  createItemListFromExisting,
} from "./itemUtil";
import type { DBItem, ItemState, MediaType, ServiceItem, BibleInfo, verseType } from "../types";
import { isBibleDocumentActivityIdle } from "./contentReplicationActivity";
import { setAuditSnapshot } from "./pouchAudit";

jest.mock("./generateRandomId", () => ({
  __esModule: true,
  default: () => "fixed-id",
}));

jest.mock("./overflow", () => ({
  formatSong: (item: unknown) => item,
  formatFree: (item: unknown) => item,
  formatBible: (opts: { item: unknown }) => opts.item,
}));

describe("itemUtil", () => {
  afterEach(() => setAuditSnapshot({ displayName: "" }));

  it.each(["song", "free"])("returns an existing legacy ID even when creation requested a different type, existing=%s", async (type) => {
    const existing = { _id: "Legacy name", _rev: "1-existing", name: "Legacy name",
      type, selectedArrangement: 0, arrangements: [], slides: [],
      shouldSendTo: { projector: true, monitor: true, stream: true } };
    const docs = new Map([[existing._id, existing]]);
    const db = { get: jest.fn(async (id: string) => docs.get(id)), put: jest.fn() };
    const requested = createItemFromProps({ _id: existing._id, name: "New request", type: "bible" });
    const result = await createNewItemInDb({ item: requested, db: db as never });
    expect(result.type).toBe(type);
    expect(result.name).toBe(existing.name);
    expect(docs.get(existing._id)).toEqual(existing);
    expect(db.put).not.toHaveBeenCalled();
  });

  it("uses exact Unicode and whitespace document identities without aliasing", async () => {
    const ids = ["183 - Hymn", "183 – Hymn", "Praise", "Praise "];
    const docs = new Map(ids.map((id) => [id, createItemFromProps({
      _id: id, name: id, type: "song",
    })]));
    const before = JSON.parse(JSON.stringify([...docs]));
    const db = { get: jest.fn(async (id: string) => docs.get(id)), put: jest.fn() };
    const results = await Promise.all(ids.map((id) =>
      createNewItemInDb({ item: createItemFromProps({ _id: id }), db: db as never }),
    ));
    expect(results.map(doc => doc._id)).toEqual(ids);
    expect([...docs]).toEqual(before);
    expect(db.put).not.toHaveBeenCalled();
  });

  it("propagates a rejected create write rather than reporting a durable new item", async () => {
    const docs = new Map();
    const db = {
      get: jest.fn().mockRejectedValue({ status: 404 }),
      put: jest.fn().mockRejectedValue(new Error("failed write")),
    };
    await expect(createNewItemInDb({
      item: createItemFromProps({ _id: "new-song" }), db: db as never,
    })).rejects.toThrow("failed write");
    expect(docs.size).toBe(0);
  });

  it("stamps new custom documents with current audit metadata", async () => {
    setAuditSnapshot({ displayName: "Custom Author" });
    const put = jest.fn().mockResolvedValue({ ok: true, id: "custom-new", rev: "1-new" });
    const db = {
      get: jest.fn().mockRejectedValue({ status: 404 }),
      put,
    };
    const startedAt = Date.now();

    await createNewItemInDb({
      item: createItemFromProps({ _id: "custom-new", name: "New custom", type: "free" }),
      db: db as never,
    });

    const persisted = put.mock.calls[0][0] as DBItem;
    expect(persisted).toMatchObject({
      _id: "custom-new",
      type: "free",
      createdBy: "Custom Author",
      updatedBy: "Custom Author",
    });
    expect(Date.parse(persisted.createdAt!)).toBeGreaterThanOrEqual(startedAt);
    expect(persisted.updatedAt).toBe(persisted.createdAt);
  });

  it("returns the persisted song revision while retaining transient editor fields", async () => {
    const missing = Object.assign(new Error("missing"), {
      status: 404,
      name: "not_found",
    });
    const put = jest.fn(async (document: DBItem) => ({
      ok: true,
      id: document._id,
      rev: "2-persisted",
    }));
    const db = {
      get: jest.fn(async () => { throw missing; }),
      put,
    } as unknown as PouchDB.Database;
    const item = {
      _id: "song-created",
      type: "song",
      name: "Created song",
      selectedArrangement: 0,
      arrangements: [],
      slides: [],
      shouldSendTo: { projector: true, monitor: true, stream: false },
      selectedSlide: 4,
      selectedBox: 2,
      listId: "plan-list",
    } as ItemState;

    const created = await createNewItemInDb({ item, db });

    expect(created._rev).toBe("2-persisted");
    expect(created).toMatchObject({ selectedSlide: 4, selectedBox: 2, listId: "plan-list" });
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][0]).not.toHaveProperty("slides");
  });

  it("does not replace a song when a repository read fails for a reason other than not found", async () => {
    const readError = Object.assign(new Error("offline"), { status: 503 });
    const put = jest.fn();
    const db = {
      get: jest.fn(async () => { throw readError; }),
      put,
    } as unknown as PouchDB.Database;
    const item = {
      _id: "song-existing",
      type: "song",
      name: "Existing song",
      selectedArrangement: 0,
      arrangements: [],
      slides: [],
      shouldSendTo: { projector: true, monitor: true, stream: false },
      selectedSlide: 0,
      selectedBox: 0,
    } as ItemState;

    await expect(createNewItemInDb({ item, db })).rejects.toBe(readError);
    expect(put).not.toHaveBeenCalled();
  });

  it("shares concurrent Canva custom-item retries for the same operation key", async () => {
    const inFlight = new Map<string, Promise<string>>();
    let finish!: (path: string) => void;
    const create = jest.fn(() => new Promise<string>((resolve) => { finish = resolve; }));

    const attempts = [1, 2, 3].map(() =>
      runCanvaCustomItemCreationOnce(inFlight, "canva-operation-1", create),
    );

    expect(create).toHaveBeenCalledTimes(1);
    finish("/controller/item-canva-operation-1");
    await expect(Promise.all(attempts)).resolves.toEqual([
      "/controller/item-canva-operation-1",
      "/controller/item-canva-operation-1",
      "/controller/item-canva-operation-1",
    ]);
    expect(inFlight.has("canva-operation-1")).toBe(false);
  });

  describe("createSections", () => {
    it("parses unformatted lyrics by double newline and creates sections", () => {
      const result = createSections({
        unformattedLyrics: "Line one\n\nLine two\n\nLine three",
      });
      expect(result.formattedLyrics).toHaveLength(3);
      expect(result.songOrder).toHaveLength(3);
      expect(result.formattedLyrics[0].words).toBe("Line one");
      expect(result.formattedLyrics[0].name).toBe("Verse ");
      expect(result.formattedLyrics[0].type).toBe("Verse");
      expect(result.formattedLyrics[1].words).toBe("Line two");
      expect(result.formattedLyrics[2].words).toBe("Line three");
    });

    it("reuses existing section when words match", () => {
      const result = createSections({
        unformattedLyrics: "Same\n\nSame",
      });
      expect(result.formattedLyrics).toHaveLength(1);
      expect(result.songOrder).toHaveLength(2);
      expect(result.songOrder[0].name).toBe(result.songOrder[1].name);
    });

    it("uses existing formattedLyrics and songOrder when provided", () => {
      const existing = {
        formattedLyrics: [
          {
            type: "Verse" as const,
            name: "Verse 1",
            words: "Existing",
            id: "e1",
            slideSpan: 1,
          },
        ],
        songOrder: [{ name: "Verse 1", id: "s1" }],
      };
      const result = createSections({
        ...existing,
        unformattedLyrics: "New line",
      });
      expect(result.formattedLyrics[0].words).toBe("Existing");
      expect(result.formattedLyrics[1].words).toBe("New line");
      expect(result.songOrder).toHaveLength(2);
    });

    it("assigns deterministic ids when mocked", () => {
      const result = createSections({
        unformattedLyrics: "A\n\nB",
      });
      expect(result.formattedLyrics[0].id).toBe("fixed-id");
      expect(result.songOrder[0].id).toBe("fixed-id");
    });

    it("strips section label from words and assigns correct type", () => {
      const result = createSections({
        unformattedLyrics:
          "Verse\nLine one\nLine two\n\nChorus\nHold on\nHold tight",
      });
      expect(result.formattedLyrics).toHaveLength(2);
      expect(result.formattedLyrics[0].type).toBe("Verse");
      expect(result.formattedLyrics[0].words).toBe("Line one\nLine two");
      expect(result.formattedLyrics[1].type).toBe("Chorus");
      expect(result.formattedLyrics[1].words).toBe("Hold on\nHold tight");
    });

    it("handles pre-chorus and bridge labels", () => {
      const result = createSections({
        unformattedLyrics:
          "Verse\nVerse lyrics\n\nPre-Chorus\nPre-chorus lyrics\n\nChorus\nChorus lyrics\n\nBridge\nBridge lyrics",
      });
      const types = result.formattedLyrics.map((f) => f.type);
      expect(types).toEqual(["Verse", "Pre-Chorus", "Chorus", "Bridge"]);
      expect(result.formattedLyrics[1].words).toBe("Pre-chorus lyrics");
      expect(result.formattedLyrics[2].words).toBe("Chorus lyrics");
    });

    it("is case-insensitive for section labels", () => {
      const result = createSections({
        unformattedLyrics: "CHORUS\nLoud and clear\n\nbridge\nSoft and low",
      });
      expect(result.formattedLyrics[0].type).toBe("Chorus");
      expect(result.formattedLyrics[1].type).toBe("Bridge");
    });

    it("does not strip first line when it is not a known label", () => {
      const result = createSections({
        unformattedLyrics: "Amazing grace\nHow sweet the sound",
      });
      expect(result.formattedLyrics[0].type).toBe("Verse");
      expect(result.formattedLyrics[0].words).toBe(
        "Amazing grace\nHow sweet the sound",
      );
    });

    it("reuses sections matched by stripped words across labels", () => {
      const result = createSections({
        unformattedLyrics: "Chorus\nSame words\n\nChorus\nSame words",
      });
      expect(result.formattedLyrics).toHaveLength(1);
      expect(result.songOrder).toHaveLength(2);
      expect(result.songOrder[0].name).toBe(result.songOrder[1].name);
    });

    it("collapses 3+ consecutive newlines to 2", () => {
      const result = createSections({
        unformattedLyrics: "Line one\n\n\n\nLine two",
      });
      expect(result.formattedLyrics).toHaveLength(2);
      expect(result.formattedLyrics[0].words).toBe("Line one");
      expect(result.formattedLyrics[1].words).toBe("Line two");
    });

    it("parses bracketed section labels like [VERSE 1] and [CHORUS]", () => {
      const result = createSections({
        unformattedLyrics:
          "[VERSE 1]\nLord, we need\nFill this place\n\n[CHORUS]\nHave Your way\nHave Your way",
      });
      expect(result.formattedLyrics).toHaveLength(2);
      expect(result.formattedLyrics[0].type).toBe("Verse");
      expect(result.formattedLyrics[0].words).toBe(
        "Lord, we need\nFill this place",
      );
      expect(result.formattedLyrics[1].type).toBe("Chorus");
      expect(result.formattedLyrics[1].words).toBe(
        "Have Your way\nHave Your way",
      );
    });

    it("parses parenthesis-wrapped labels like (VERSE 1)", () => {
      const result = createSections({
        unformattedLyrics: "(VERSE 1)\nLine one\n\n(CHORUS)\nChorus line",
      });
      expect(result.formattedLyrics[0].type).toBe("Verse");
      expect(result.formattedLyrics[1].type).toBe("Chorus");
    });

    it("parses plain labels with numbers like VERSE 1", () => {
      const result = createSections({
        unformattedLyrics: "VERSE 1\nLine one\n\nCHORUS\nChorus line",
      });
      expect(result.formattedLyrics[0].type).toBe("Verse");
      expect(result.formattedLyrics[1].type).toBe("Chorus");
    });

    it("groups all lines between bracket labels into one section", () => {
      const result = createSections({
        unformattedLyrics:
          "[VERSE 1]\nLine one\n\nLine two\n\n[CHORUS]\nChorus line",
      });
      expect(result.formattedLyrics[0].words).toBe("Line one\nLine two");
    });

    it("treats a bracket label with no content as a repeat of that section type", () => {
      const result = createSections({
        unformattedLyrics:
          "[VERSE 1]\nLord, we need\n\n[CHORUS]\nHave Your way\n\n[VERSE 2]\nSend Your glory\n\n[CHORUS]",
      });
      expect(result.formattedLyrics).toHaveLength(3);
      expect(result.songOrder).toHaveLength(4);
      expect(result.songOrder[3].name).toBe(result.songOrder[1].name);
    });

    it("handles the full worship song example with whitespace and repeats", () => {
      const lyrics = `                   [VERSE 1]

Lord, we need an outpour of your spirit

Fill this place, have Your way



                   [CHORUS]

Have Your way, have Your way

Have Your way, have Your way



                   [VERSE 2]

Send Your glory, send Your power

We won't move until you do

We need your spirit

We need your presence

Fill this place, have Your way





                 [CHORUS]





[BRIDGE]

Ooh ooh ooh...



[VAMP]

Let Your fire fall`;

      const result = createSections({ unformattedLyrics: lyrics });
      const types = result.formattedLyrics.map((f) => f.type);
      expect(types).toEqual(["Verse", "Chorus", "Verse", "Bridge", "Vamp"]);
      expect(result.songOrder).toHaveLength(6);
      // Second [CHORUS] repeats the first
      expect(result.songOrder[3].name).toBe(result.songOrder[1].name);
    });
  });

  describe("removeParentheticalPhrases", () => {
    it("strips an inline parenthetical phrase from a line", () => {
      expect(removeParentheticalPhrases("Praises (Only You)")).toBe("Praises");
    });

    it("strips multiple parenthetical phrases across lines", () => {
      const result = removeParentheticalPhrases(
        "Oh Lord, You deserve (Only You)\nOnly You deserve all my (praises)",
      );
      expect(result).toBe("Oh Lord, You deserve\nOnly You deserve all my");
    });

    it("leaves whole-line section labels untouched", () => {
      const result = removeParentheticalPhrases(
        "(Chorus)\nOh Lord, You deserve (Only You)",
      );
      expect(result).toBe("(Chorus)\nOh Lord, You deserve");
    });

    it("removes whole-line spoken ad-libs in parentheses", () => {
      const result = removeParentheticalPhrases(
        [
          "When I think of all You've done",
          "(Somebody think about it)",
          "When I think about Your love",
          "(I didn't deserve it, I didn't deserve it)",
        ].join("\n"),
      );
      expect(result).toBe(
        [
          "When I think of all You've done",
          "",
          "When I think about Your love",
          "",
        ].join("\n"),
      );
    });

    it("collapses extra whitespace left behind after stripping", () => {
      expect(
        removeParentheticalPhrases("Praises (Only You) all my praises"),
      ).toBe("Praises all my praises");
    });

    it("returns lines without parentheses unchanged", () => {
      expect(
        removeParentheticalPhrases("Amazing grace, how sweet the sound"),
      ).toBe("Amazing grace, how sweet the sound");
    });
  });

  describe("makeUnique", () => {
    it("returns value when not in list", () => {
      const list = [{ name: "Other" }, { name: "Another" }];
      expect(makeUnique({ value: "Unique", property: "name", list })).toBe(
        "Unique",
      );
    });

    it("returns value with (1) when value exists once", () => {
      const list = [{ name: "Item" }];
      expect(makeUnique({ value: "Item", property: "name", list })).toBe(
        "Item (1)",
      );
    });

    it("returns value with (2) when value and (1) exist", () => {
      const list = [{ name: "Item" }, { name: "Item (1)" }];
      expect(makeUnique({ value: "Item", property: "name", list })).toBe(
        "Item (2)",
      );
    });

    it("uses custom property", () => {
      const list = [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ];
      expect(makeUnique({ value: "a", property: "id", list })).toBe("a (1)");
      expect(makeUnique({ value: "c", property: "id", list })).toBe("c");
    });
  });

  describe("createNewSong", () => {
    it("creates a new song with lyrics (formattedLyrics and songOrder)", async () => {
      const { formattedLyrics, songOrder } = createSections({
        unformattedLyrics: "First verse line\n\nChorus line\n\nSecond verse",
      });
      const list: ServiceItem[] = [];
      const item = await createNewSong({
        name: "My Song",
        formattedLyrics,
        songOrder,
        list,
        db: undefined,
        background: "#000",
        brightness: 100,
      });
      expect(item.type).toBe("song");
      expect(item.name).toBe("My Song");
      expect(item.arrangements).toHaveLength(1);
      expect(item.arrangements[0].formattedLyrics).toHaveLength(3);
      expect(item.arrangements[0].formattedLyrics[0].words).toBe(
        "First verse line",
      );
      expect(item.arrangements[0].formattedLyrics[1].words).toBe("Chorus line");
      expect(item.arrangements[0].formattedLyrics[2].words).toBe(
        "Second verse",
      );
      expect(item.arrangements[0].songOrder).toHaveLength(3);
      expect(item.arrangements[0].songOrder.map((s) => s.name)).toEqual(
        item.arrangements[0].formattedLyrics.map((f) => f.name),
      );
      expect(item._id).toBe("song-fixed-id");
    });

    it("creates songs through the canonical persistence boundary", async () => {
      const db = {
        get: jest.fn().mockRejectedValue(Object.assign(new Error("missing"), { status: 404 })),
        put: jest.fn().mockResolvedValue({ ok: true, id: "song-fixed-id", rev: "1-song" }),
      } as unknown as PouchDB.Database;

      await createNewSong({
        name: "Canonical Song",
        formattedLyrics: [],
        songOrder: [],
        list: [],
        db,
        background: "#000",
        brightness: 100,
      });

      expect(db.put).toHaveBeenCalledTimes(1);
      const persisted = (db.put as jest.Mock).mock.calls[0][0];
      expect(persisted.type).toBe("song");
      expect(persisted).not.toHaveProperty("slides");
      expect(persisted).not.toHaveProperty("monitorLayout");
      expect(persisted.arrangements[0].slides).toHaveLength(2);
      expect(persisted.arrangements[0].monitorLayout).toEqual(
        expect.objectContaining({
          currentFontSizePx: expect.any(Number),
          nextFontSizePx: expect.any(Number),
        }),
      );
    });

    it("returns the existing song on retry after the first write committed", async () => {
      const notFound = Object.assign(new Error("missing"), { status: 404 });
      let stored: Record<string, unknown> | null = null;
      const db = {
        get: jest.fn(async (id: string) => {
          if (stored && stored._id === id) return stored;
          throw notFound;
        }),
        put: jest.fn(async (doc: Record<string, unknown>) => {
          stored = { ...doc, _rev: "1-song" };
          return { ok: true, id: doc._id, rev: "1-song" };
        }),
      } as unknown as PouchDB.Database;
      const input = {
        name: "Retry Song",
        formattedLyrics: [],
        songOrder: [],
        list: [],
        db,
        songId: "song-retry-operation",
        background: "#000",
        brightness: 100,
      };

      const first = await createNewSong(input);
      const retry = await createNewSong(input);

      expect(first._id).toBe("song-retry-operation");
      expect(retry._id).toBe(first._id);
      expect(db.put).toHaveBeenCalledTimes(1);
    });

    it("persists song metadata on new songs when provided", async () => {
      const { formattedLyrics, songOrder } = createSections({
        unformattedLyrics: "Verse 1",
      });

      const item = await createNewSong({
        name: "My Song",
        formattedLyrics,
        songOrder,
        list: [],
        db: undefined,
        background: "#000",
        brightness: 100,
        songMetadata: {
          source: "lrclib",
          lrclibId: 10,
          trackName: "My Song",
          artistName: "Artist",
          plainLyrics: "Verse 1",
          syncedLyrics: null,
          importedAt: "2026-03-30T12:00:00.000Z",
        },
      });

      expect(item.songMetadata).toEqual(
        expect.objectContaining({
          source: "lrclib",
          lrclibId: 10,
          artistName: "Artist",
        }),
      );
    });

    it("allows duplicate song names by separating the generated id from the display title", async () => {
      const { formattedLyrics, songOrder } = createSections({
        unformattedLyrics: "Verse 1",
      });

      const item = await createNewSong({
        name: "My Song",
        formattedLyrics,
        songOrder,
        list: [
          {
            _id: "existing-song",
            name: "My Song",
            type: "song",
          } as ServiceItem,
        ],
        db: undefined,
        background: "#000",
        brightness: 100,
      });

      expect(item.name).toBe("My Song");
      expect(item._id).toBe("song-fixed-id");
    });

    it("does not report a new song as created when the database write fails", async () => {
      const saveError = new Error("database unavailable");
      const notFound = Object.assign(new Error("not found"), {
        status: 404,
        name: "not_found",
      });
      const db = {
        get: jest.fn().mockRejectedValue(notFound),
        put: jest.fn().mockRejectedValue(saveError),
      };

      await expect(
        createNewSong({
          name: "My Song",
          formattedLyrics: [],
          songOrder: [],
          list: [],
          db: db as never,
          background: "#000",
          brightness: 100,
        }),
      ).rejects.toThrow(saveError);

      expect(db.put).toHaveBeenCalledTimes(1);
    });
  });

  describe("createNewFreeForm", () => {
    it("creates a new free form item with text", async () => {
      const list: ServiceItem[] = [];
      const item = await createNewFreeForm({
        name: "Announcement",
        text: "Welcome and greeting",
        list,
        db: undefined,
        background: "#1a1a1a",
        brightness: 100,
      });
      expect(item.type).toBe("free");
      expect(item.name).toBe("Announcement");
      expect(item.slides).toHaveLength(1);
      expect(item.slides[0].type).toBe("Section");
      expect(item.slides[0].name).toBe("Section 1");
      const textBox = item.slides[0].boxes?.find((b) =>
        b.words?.includes("Welcome"),
      );
      expect(textBox?.words).toContain("Welcome and greeting");
    });

    it("creates a named custom item without an initial slide", async () => {
      const db = {
        get: jest.fn().mockRejectedValue(Object.assign(new Error("missing"), { status: 404 })),
        put: jest.fn().mockResolvedValue({ ok: true, id: "Welcome Slides", rev: "1-created" }),
      };
      const item = await createNewFreeForm({
        name: "Welcome Slides",
        text: "",
        list: [],
        db: db as never,
        background: "#1a1a1a",
        brightness: 100,
        emptyItem: true,
      });

      expect(item.type).toBe("free");
      expect(item.name).toBe("Welcome Slides");
      expect(item.slides).toEqual([]);
      expect(db.put).toHaveBeenCalledWith(
        expect.objectContaining({ name: "Welcome Slides", slides: [] }),
      );
    });

    it("reuses the full existing custom-item document without replacing edited slides or media", async () => {
      const persistedSlide = {
        id: "edited-slide",
        boxes: [{ background: "https://example.test/user-edited.png", mediaInfo: { id: "edited-media" } }],
      };
      const existingDoc = {
        _id: "canva-operation-1",
        _rev: "2-existing",
        type: "free",
        name: "Edited by user",
        background: "https://example.test/user-edited.png",
        slides: [persistedSlide],
      };
      const db = {
        get: jest.fn().mockResolvedValue(existingDoc),
        put: jest.fn(),
      };

      const item = await createNewFreeForm({
        id: "canva-operation-1",
        name: "Sunday Canva deck",
        text: "",
        list: [],
        db: db as never,
        background: "https://example.test/new-import.png",
        brightness: 100,
        emptyBodyText: true,
        slideDefs: [{ name: "Page 1", background: "https://example.test/new-import.png" }],
      });

      expect(db.put).not.toHaveBeenCalled();
      expect(item.name).toBe("Edited by user");
      expect(item.background).toBe("https://example.test/user-edited.png");
      expect(item.slides).toEqual([persistedSlide]);
      expect(item._id).toBe("canva-operation-1");
    });

    it("retries the same Canva operation after its database document was created", async () => {
      let savedDocument: Record<string, unknown> | undefined;
      const db = {
        get: jest.fn(async () => {
          if (savedDocument) return savedDocument;
          throw Object.assign(new Error("missing"), { status: 404 });
        }),
        put: jest.fn(async (document: Record<string, unknown>) => {
          savedDocument = document;
          return { ok: true, id: "canva-operation-2", rev: "1-created" };
        }),
      };
      const create = (background: string) => createNewFreeForm({
        id: "canva-operation-2",
        name: "Retry deck",
        text: "",
        list: [],
        db: db as never,
        background,
        brightness: 100,
        emptyBodyText: true,
        slideDefs: [{ name: "Page 1", background, mediaInfo: { id: `media-${background}` } as MediaType }],
      });

      const first = await create("https://example.test/original.png");
      const retry = await create("https://example.test/changed.png");

      expect(db.put).toHaveBeenCalledTimes(1);
      expect(retry._id).toBe(first._id);
      expect(retry.slides).toEqual(first.slides);
      expect(retry.slides[0].boxes[0].mediaInfo?.id).toBe("media-https://example.test/original.png");
    });

    it("with emptyBodyText does not put the item name in the first slide body", async () => {
      const list: ServiceItem[] = [];
      const item = await createNewFreeForm({
        name: "Background clip",
        text: "",
        list,
        db: undefined,
        background: "#000",
        brightness: 100,
        emptyBodyText: true,
      });
      const textBox = item.slides[0].boxes[1];
      expect(textBox?.words?.trim()).toBe("");
    });

    it("defaults new media slides to keeping their aspect ratio", async () => {
      const item = await createNewFreeForm({
        name: "Welcome image",
        text: "",
        list: [],
        db: undefined,
        background: "https://example.test/welcome.jpg",
        mediaInfo: {
          id: "image-1",
          name: "Welcome image",
          background: "https://example.test/welcome.jpg",
          type: "image",
        } as any,
        brightness: 100,
        emptyBodyText: true,
      });

      expect(item.slides[0].boxes[0].shouldKeepAspectRatio).toBe(true);
    });

    it("names the slide from a live video input label", async () => {
      const list: ServiceItem[] = [];
      const item = await createNewFreeForm({
        name: "Booth camera",
        text: "",
        list,
        db: undefined,
        background: "",
        brightness: 100,
        emptyBodyText: true,
        mediaSource: {
          kind: "local-video-input",
          sourceId: "local_video_1",
          label: "Booth camera",
          fit: "contain",
        },
      });
      expect(item.slides[0].name).toBe("Booth camera");
      expect(item.slides[0].mediaSource?.sourceId).toBe("local_video_1");
      expect(item.background).toBe("");
      expect(item.slides[0].boxes[0].shouldKeepAspectRatio).toBe(true);
    });

    it("keeps mediaSource when the live input label looks like a section name", async () => {
      const list: ServiceItem[] = [];
      const item = await createNewFreeForm({
        name: "Section 1 camera",
        text: "",
        list,
        db: undefined,
        background: "",
        brightness: 100,
        emptyBodyText: true,
        mediaSource: {
          kind: "local-video-input",
          sourceId: "local_video_section_1",
          label: "Section 1 camera",
          fit: "contain",
        },
      });
      expect(item.slides[0].mediaSource?.sourceId).toBe(
        "local_video_section_1",
      );
      expect(item.slides[0].mediaSource?.label).toBe("Section 1 camera");
    });
  });

  describe("createNewBible", () => {
    it("keeps Bible creation activity active until its local document write settles", async () => {
      let finishPut!: (result: { ok: true; rev: string }) => void;
      let signalPutStarted!: () => void;
      const putStarted = new Promise<void>((resolve) => { signalPutStarted = resolve; });
      const db = {
        name: "bible-create-activity-test-db",
        get: jest.fn(async () => { throw Object.assign(new Error("missing"), { status: 404 }); }),
        put: jest.fn(() => new Promise<{ ok: true; rev: string }>((resolve) => {
          finishPut = resolve;
          signalPutStarted();
        })),
      };
      const pending = createNewBible({
        name: "Genesis 1",
        book: "Genesis",
        chapter: "1",
        version: "NKJV",
        verses: [{ name: "1", index: 0, text: "In the beginning" }],
        list: [],
        db: db as never,
        background: "",
        brightness: 100,
        fontMode: "fit",
      });
      await putStarted;
      expect(db.put).toHaveBeenCalledTimes(1);
      expect(isBibleDocumentActivityIdle(db.name)).toBe(false);

      finishPut({ ok: true, rev: "1-created" });
      await pending;
      expect(isBibleDocumentActivityIdle(db.name)).toBe(true);
    });

    it("avoids an existing document ID even when its display name was changed", async () => {
      const item = await createNewBible({
        name: "John 3:16 NKJV",
        book: "John", chapter: "3", version: "NKJV",
        verses: [{ name: "16", index: 15, text: "For God so loved" }],
        list: [{ _id: "John 3:16 NKJV", name: "Renamed reading", type: "bible", listId: "reading" }],
        db: undefined, background: "bible.jpg", brightness: 47, fontMode: "fit",
      });
      expect(item._id).toBe("John 3:16 NKJV (1)");
      expect(item.name).toBe("John 3:16 NKJV");
      expect(item.background).toBe("bible.jpg");
    });

    it("creates a new bible item with book, chapter, version and verses", async () => {
      const list: ServiceItem[] = [];
      const verses = [
        { name: "1", index: 1, text: "In the beginning" },
        { name: "2", index: 2, text: "God created" },
      ];
      const item = await createNewBible({
        name: "Genesis 1",
        book: "Genesis",
        chapter: "1",
        version: "NIV",
        verses,
        list,
        db: undefined,
        background: "#000",
        brightness: 100,
        fontMode: "separate",
      });
      expect(item.type).toBe("bible");
      expect(item.name).toBe("Genesis 1");
      expect(item._id).toBe("Genesis 1");
    });
  });

  describe("createNewTimer", () => {
    it("creates a new timer item with duration and type", async () => {
      const list: ServiceItem[] = [];
      const item = await createNewTimer({
        name: "Welcome Timer",
        list,
        db: undefined,
        hostId: "host-1",
        duration: 300,
        countdownTime: "00:00",
        timerType: "timer",
        background: "#000",
        brightness: 100,
      });
      expect(item.type).toBe("timer");
      expect(item.name).toBe("Welcome Timer");
      expect(item.slides).toHaveLength(2);
      expect(item.timerInfo).toBeDefined();
      expect(item.timerInfo?.duration).toBe(300);
      expect(item.timerInfo?.timerType).toBe("timer");
      expect(item.timerInfo?.status).toBe("stopped");
    });

    it("creates a countdown timer with countdownTime", async () => {
      const list: ServiceItem[] = [];
      const item = await createNewTimer({
        name: "Countdown",
        list,
        db: undefined,
        hostId: "host-1",
        duration: 0,
        countdownTime: "12:00",
        timerType: "countdown",
        background: "#000",
        brightness: 100,
      });
      expect(item.type).toBe("timer");
      expect(item.timerInfo?.timerType).toBe("countdown");
      expect(item.timerInfo?.countdownTime).toBe("12:00");
    });

    it("stores the timer document before returning the created item", async () => {
      setAuditSnapshot({ displayName: "Timer Author" });
      const put = jest.fn().mockResolvedValue({ ok: true, id: "Durable Timer" });
      const db = {
        get: jest.fn().mockRejectedValue({ status: 404 }),
        put,
      } as unknown as PouchDB.Database;

      const item = await createNewTimer({
        name: "Durable Timer",
        list: [],
        db,
        hostId: "host-1",
        duration: 300,
        countdownTime: "00:00",
        timerType: "timer",
        background: "navy",
        brightness: 100,
      });

      expect(put).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: "Durable Timer",
          name: "Durable Timer",
          type: "timer",
          background: "navy",
          timerInfo: expect.objectContaining({ id: "Durable Timer" }),
          createdBy: "Timer Author",
          updatedBy: "Timer Author",
          createdAt: expect.any(String),
          updatedAt: expect.any(String),
        }),
      );
      expect(put.mock.calls[0][0].updatedAt).toBe(put.mock.calls[0][0].createdAt);
      expect(item._id).toBe("Durable Timer");
    });
  });

  describe("updateFormattedSections", () => {
    it("normalizes section names (Verse -> Verse 1, Verse 2) when editing lyrics", () => {
      const formattedLyrics = [
        {
          type: "Verse",
          name: "Verse 1",
          words: "Line one",
          id: "v1",
          slideSpan: 1,
        },
        {
          type: "Verse",
          name: "Verse 2",
          words: "Line two",
          id: "v2",
          slideSpan: 1,
        },
      ];
      const songOrder = [
        { name: "Verse 1", id: "s1" },
        { name: "Verse 2", id: "s2" },
      ];
      const result = updateFormattedSections({ formattedLyrics, songOrder });
      expect(result.formattedLyrics[0].name).toBe("Verse 1");
      expect(result.formattedLyrics[1].name).toBe("Verse 2");
      expect(result.songOrder[0].name).toBe("Verse 1");
      expect(result.songOrder[1].name).toBe("Verse 2");
    });

    it("preserves single section name when only one section", () => {
      const formattedLyrics = [
        {
          type: "Chorus",
          name: "Chorus",
          words: "Repeat",
          id: "c1",
          slideSpan: 1,
        },
      ];
      const result = updateFormattedSections({
        formattedLyrics,
        songOrder: [{ name: "Chorus", id: "o1" }],
      });
      expect(result.formattedLyrics[0].name).toBe("Chorus");
      expect(result.songOrder[0].name).toBe("Chorus");
    });

    it("builds songOrder from section names when songOrder is empty (edit flow)", () => {
      const formattedLyrics = [
        {
          type: "Verse",
          name: "Verse",
          words: "Edited line",
          id: "v1",
          slideSpan: 1,
        },
      ];
      const result = updateFormattedSections({
        formattedLyrics,
        songOrder: [],
      });
      expect(result.songOrder).toHaveLength(1);
      expect(result.songOrder[0].name).toBe("Verse");
    });
  });

  describe("getBibleItemName", () => {
    const verses: verseType[] = [
      { index: 1, name: "1", text: "In the beginning" },
      { index: 3, name: "3", text: "And God said" },
    ];

    it("returns chapter-only name when verses is empty", () => {
      expect(getBibleItemName("John", "3", [], "esv")).toBe("John 3 ESV");
    });

    it("returns single-verse format when start and end names match", () => {
      const single: verseType[] = [{ index: 1, name: "1", text: "verse" }];
      expect(getBibleItemName("Genesis", "1", single, "esv")).toBe(
        "Genesis 1:1 ESV",
      );
    });

    it("returns range format when start and end names differ", () => {
      expect(getBibleItemName("Genesis", "1", verses, "niv")).toBe(
        "Genesis 1:1 - 3 NIV",
      );
    });

    it("uppercases the version string", () => {
      expect(getBibleItemName("John", "3", verses, "kjv")).toContain("KJV");
    });
  });

  describe("getBibleVerseRange", () => {
    it("returns zero range when bibleInfo is undefined", () => {
      expect(getBibleVerseRange(undefined)).toEqual({
        startVerse: 0,
        endVerse: 0,
      });
    });

    it("returns zero range when verses array is empty", () => {
      const info = { verses: [] } as unknown as BibleInfo;
      expect(getBibleVerseRange(info)).toEqual({ startVerse: 0, endVerse: 0 });
    });

    it("returns first and last verse indices", () => {
      const info: Partial<BibleInfo> = {
        verses: [
          { index: 2, name: "2", text: "" },
          { index: 5, name: "5", text: "" },
          { index: 8, name: "8", text: "" },
        ],
      };
      expect(getBibleVerseRange(info as BibleInfo)).toEqual({
        startVerse: 2,
        endVerse: 8,
      });
    });
  });

  describe("buildBibleOpenAtSearchParams", () => {
    it("returns null when bibleInfo is undefined", () => {
      expect(buildBibleOpenAtSearchParams(undefined)).toBeNull();
    });

    it("returns null when book is missing", () => {
      expect(
        buildBibleOpenAtSearchParams({ chapter: "1", version: "esv" } as any),
      ).toBeNull();
    });

    it("returns null when chapter is missing", () => {
      expect(
        buildBibleOpenAtSearchParams({
          book: "Genesis",
          version: "esv",
        } as any),
      ).toBeNull();
    });

    it("returns null when version is missing", () => {
      expect(
        buildBibleOpenAtSearchParams({ book: "Genesis", chapter: "1" } as any),
      ).toBeNull();
    });

    it("returns URLSearchParams with book, chapter, and version", () => {
      const params = buildBibleOpenAtSearchParams({
        book: "Genesis",
        chapter: "1",
        version: "esv",
      } as any);
      expect(params).not.toBeNull();
      expect(params!.get("book")).toBe("Genesis");
      expect(params!.get("chapter")).toBe("1");
      expect(params!.get("version")).toBe("esv");
    });
  });

  describe("createItemFromProps", () => {
    it("creates a song item with defaults", () => {
      const item = createItemFromProps({ name: "My Song" });
      expect(item.name).toBe("My Song");
      expect(item.type).toBe("song");
      expect(item.selectedArrangement).toBe(0);
      expect(item.shouldSendTo).toEqual({
        projector: true,
        monitor: true,
        stream: true,
      });
    });

    it("uses provided _id when given", () => {
      const item = createItemFromProps({ _id: "my-id", name: "Song" });
      expect(item._id).toBe("my-id");
    });

    it("falls back to generateRandomId when _id is not provided", () => {
      const item = createItemFromProps({ name: "Song" });
      expect(item._id).toBe("fixed-id");
    });

    it("defaults empty arrays for slides and arrangements", () => {
      const item = createItemFromProps({ name: "Song" });
      expect(item.slides).toEqual([]);
      expect(item.arrangements).toEqual([]);
    });

    it("preserves provided type", () => {
      const item = createItemFromProps({ name: "Bible", type: "bible" });
      expect(item.type).toBe("bible");
    });
  });

  describe("updateItemInList", () => {
    it("updates the specified property on the matching item", () => {
      const list = [
        { _id: "i1", name: "Old Name" },
        { _id: "i2", name: "Other" },
      ];
      const result = updateItemInList({
        property: "name",
        value: "New Name",
        id: "i1",
        list,
      });
      expect(result[0].name).toBe("New Name");
      expect(result[1].name).toBe("Other");
    });

    it("returns list unchanged when id is not found", () => {
      const list = [{ _id: "i1", name: "Unchanged" }];
      const result = updateItemInList({
        property: "name",
        value: "New Name",
        id: "missing",
        list,
      });
      expect(result[0].name).toBe("Unchanged");
    });

    it("does not mutate the original list", () => {
      const list = [{ _id: "i1", name: "Original" }];
      const result = updateItemInList({
        property: "name",
        value: "Changed",
        id: "i1",
        list,
      });
      expect(list[0].name).toBe("Original");
      expect(result[0].name).toBe("Changed");
    });
  });

  describe("getServiceItemListBackgroundPatch", () => {
    it("stores localImage and prefers cloudUrl for outline thumbnails", () => {
      const media = {
        type: "image",
        background: "local-image://asset-1",
        localImage: {
          id: "asset-1",
          ownerDeviceId: "device-1",
          ownerLabel: "This PC",
          fileName: "slide.png",
          contentType: "image/png",
          storagePolicy: "local-and-cloud",
          cloudUrl: "https://res.cloudinary.com/example/slide.png",
        },
      } as MediaType;

      expect(
        getServiceItemListBackgroundPatch({
          background: media.background,
          mediaInfo: media,
        }),
      ).toEqual({
        background: "https://res.cloudinary.com/example/slide.png",
        localImage: media.localImage,
        localVideoFile: undefined,
      });
    });

    it("keeps local-image backgrounds when there is no cloud copy yet", () => {
      const media = {
        type: "image",
        background: "local-image://asset-1",
        localImage: {
          id: "asset-1",
          ownerDeviceId: "device-1",
          ownerLabel: "This PC",
          fileName: "slide.png",
          contentType: "image/png",
          storagePolicy: "local-only",
        },
      } as MediaType;

      expect(
        getServiceItemListBackgroundPatch({
          background: media.background,
          mediaInfo: media,
        }),
      ).toEqual({
        background: "local-image://asset-1",
        localImage: media.localImage,
        localVideoFile: undefined,
      });
    });

    it("clears localImage for video placeholders and empty clears", () => {
      expect(
        getServiceItemListBackgroundPatch({
          background: "local-image://asset-1",
          mediaInfo: {
            type: "video",
            placeholderImage: "https://example.com/poster.jpg",
          } as MediaType,
        }),
      ).toEqual({
        background: "https://example.com/poster.jpg",
        localImage: undefined,
        localVideoFile: undefined,
      });
      expect(getServiceItemListBackgroundPatch({ background: "" })).toEqual({
        background: "",
        localImage: undefined,
        localVideoFile: undefined,
      });
    });

    it("keeps localVideoFile metadata for outline stills without exposing reference URLs", () => {
      const media = {
        type: "video",
        background: "local-video-file://video-1",
        placeholderImage: "",
        localVideoFile: {
          id: "video-1",
          ownerDeviceId: "device-1",
          ownerLabel: "This PC",
          fileName: "clip.mp4",
          contentType: "video/mp4",
          storagePolicy: "local-only",
        },
      } as MediaType;

      expect(
        getServiceItemListBackgroundPatch({
          background: media.background,
          mediaInfo: media,
        }),
      ).toEqual({
        background: "",
        localImage: undefined,
        localVideoFile: media.localVideoFile,
      });
    });
  });

  describe("patchItemInList", () => {
    it("merges multiple fields onto the matching item", () => {
      const list: ServiceItem[] = [
        {
          _id: "i1",
          name: "Welcome",
          listId: "l1",
          type: "free",
          background: "old.jpg",
        },
      ];
      const result = patchItemInList({
        id: "i1",
        list,
        patch: {
          background: "https://example.com/new.png",
          localImage: {
            id: "asset-1",
            ownerDeviceId: "device-1",
            ownerLabel: "This PC",
            fileName: "new.png",
            contentType: "image/png",
            storagePolicy: "local-and-cloud",
            cloudUrl: "https://example.com/new.png",
          },
        },
      });
      expect(result[0].background).toBe("https://example.com/new.png");
      expect(result[0].localImage?.id).toBe("asset-1");
      expect(list[0].background).toBe("old.jpg");
    });
  });

  describe("buildServiceTimeItem", () => {
    it("returns a DBItem with the service-time type and expected shape", () => {
      const item = buildServiceTimeItem();
      expect(item.type).toBe("service-time");
      expect(item.name).toBe("Upcoming Service");
      expect(item.slides).toHaveLength(1);
      expect(item.shouldSendTo).toEqual({
        projector: false,
        monitor: true,
        stream: false,
      });
    });

    it("includes the countdown timer placeholder in slide boxes", () => {
      const item = buildServiceTimeItem();
      const boxes = item.slides[0].boxes ?? [];
      const textBox = boxes.find((b) => b.words === "{{service-time}}");
      expect(textBox).toBeDefined();
    });
  });

  describe("createNewItemList", () => {
    it.each([false, true])("waits for the detail write before returning a new outline (failure: %s)", async (fail) => {
      let finish!: () => void;
      let entered!: () => void;
      const gate = new Promise<void>((resolve) => { finish = resolve; });
      const started = new Promise<void>((resolve) => { entered = resolve; });
      const writeError = new Error("Detail write failed");
      const db = {
        get: jest.fn().mockRejectedValue({ status: 404 }),
        put: jest.fn(() => {
          entered();
          const write = gate.then(() => { if (fail) throw writeError; return { rev: "1-new" }; });
          void write.catch(() => undefined);
          return write;
        }),
      };
      let settled = false;
      const result = createNewItemList({ db: db as never, name: "New Outline", currentLists: [], controllerScope: "aux" }).then(
        (list) => { settled = true; return { list, error: undefined }; },
        (error: unknown) => { settled = true; return { list: undefined, error }; },
      );
      await started;
      await Promise.resolve();
      const finishedBeforeWrite = settled;
      finish();
      const outcome = await result;
      expect(finishedBeforeWrite).toBe(false);
      expect(outcome.error).toBe(fail ? writeError : undefined);
      expect(outcome.list).toEqual(fail ? undefined : { _id: "New Outline", name: "New Outline", controllerScope: "aux" });
    });

    it.each([401, 403, 500])("does not create an outline after a %s read failure", async (status) => {
      const error = Object.assign(new Error("Read failed"), { status });
      const db = { get: jest.fn().mockRejectedValue(error), put: jest.fn().mockResolvedValue({ rev: "1-new" }) };
      await expect(createNewItemList({ db: db as never, name: "New Outline", currentLists: [] })).rejects.toBe(error);
      expect(db.put).not.toHaveBeenCalled();
    });

    it("reuses an existing outline without writing", async () => {
      const db = { get: jest.fn().mockResolvedValue({ _id: "New Outline", name: "Saved" }), put: jest.fn() };
      await expect(createNewItemList({ db: db as never, name: "New Outline", currentLists: [], controllerScope: "aux" })).resolves.toEqual({ _id: "New Outline", name: "Saved", controllerScope: "aux" });
      expect(db.put).not.toHaveBeenCalled();
    });

    it("leaves presentation-scoped outlines unscoped on the registry entry", async () => {
      const list = await createNewItemList({
        db: undefined,
        name: "New Outline",
        currentLists: [],
        controllerScope: "presentation",
      });
      expect(list).toEqual({ _id: "New Outline", name: "New Outline" });
      expect(list.controllerScope).toBeUndefined();
    });

    it("stamps auxiliary controller scope onto new outlines", async () => {
      const list = await createNewItemList({
        db: undefined,
        name: "New Outline",
        currentLists: [],
        controllerScope: "ctrl_lobby",
      });
      expect(list).toEqual({
        _id: "New Outline",
        name: "New Outline",
        controllerScope: "ctrl_lobby",
      });
    });
  });

  it("does not return a copied outline when its final detail write fails", async () => {
    const error = new Error("Copied outline write failed");
    const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const db = {
      get: jest.fn().mockResolvedValue({ _id: "source", name: "Source", items: [], overlays: [] }),
      put: jest.fn(() => {
        const write = Promise.reject(error);
        void write.catch(() => undefined);
        return write;
      }),
    };
    const result = await createItemListFromExisting({ db: db as never, currentLists: [], list: { _id: "source", name: "Source" } });
    expect(result).toBeNull();
    expect(log).toHaveBeenCalledWith(error);
    log.mockRestore();
  });
});
