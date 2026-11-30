import {
  CREDIT_HISTORY_ID_PREFIX,
  CREDITS_OUTLINE_INDEX_PREFIX,
  OVERLAY_HISTORY_ID_PREFIX,
  getCreditDocId,
  getCreditHistoryDocId,
  getCreditsDocId,
  getOverlayHistoryDocId,
} from "../types";
import {
  ensureCreditsIndexDoc,
  formatAllDocs,
  getAllCreditDocsForOutline,
  getAllCreditsHistory,
  getCreditUsageByList,
  getAllOverlayDocs,
  getAllOverlayHistory,
  getCreditsByIds,
  getOverlayUsageByList,
  getOverlaysByIds,
  isLegacyPreferencesDoc,
  migrateDocTypes,
  migrateFontSizesToDefaults,
  migrateFontSizesToPixels,
  migrateLegacyCreditsToActiveOutlineIfNeeded,
  migrateSplitPreferencesDocs,
  loadPreferencesBundle,
  putCreditDoc,
  putGeneratedCreditDoc,
  putCreditHistoryDoc,
  appendCreditHistoryLines,
  putOverlayHistoryDoc,
  putOverlayHistoryDocs,
  removeCreditHistoryDoc,
  removeOverlayHistoryDoc,
  updateAllDocs,
  invalidateLibraryRefresh,
} from "./dbUtils";
import { serializeSongToV2Documents } from "./songPersistence";
import { allDocsSlice } from "../store/allDocsSlice";
import type { Cloudinary } from "@cloudinary/url-gen";

type MockDb = {
  get: jest.Mock;
  allDocs: jest.Mock;
  put: jest.Mock;
  remove: jest.Mock;
};

const createDb = (): MockDb => ({
  get: jest.fn(),
  allDocs: jest.fn(),
  put: jest.fn(),
  remove: jest.fn(),
});

const createNotFoundError = () =>
  Object.assign(new Error("Not found"), { status: 404 });

const createMutablePouchDb = (initialDocs: Record<string, unknown>[] = []) => {
  const docs = new Map<string, Record<string, any>>(
    initialDocs.map((doc) => [doc._id as string, { ...doc }]),
  );
  let revision = initialDocs.length;
  const db = createDb();
  db.get.mockImplementation(async (id: string) => {
    const doc = docs.get(id);
    if (!doc) throw createNotFoundError();
    return { ...doc };
  });
  db.put.mockImplementation(async (doc: Record<string, any>) => {
    const current = docs.get(doc._id);
    if (current && current._rev !== doc._rev) {
      throw Object.assign(new Error("Document update conflict"), { status: 409 });
    }
    if (!current && doc._rev) {
      throw Object.assign(new Error("Document update conflict"), { status: 409 });
    }
    const rev = `${++revision}-test`;
    docs.set(doc._id, { ...doc, _rev: rev });
    return { rev };
  });
  return { db, docs };
};

describe("dbUtils", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("loads complete song documents from the provided database", async () => {
    const db = createDb();
    const song = {
      _id: "song-1",
      name: "Trust and Obey",
      type: "song",
      songAudio: { id: "audio-1" },
    };
    db.allDocs.mockResolvedValue({ rows: [{ doc: song }] });
    const dispatch = jest.fn();

    await expect(updateAllDocs(dispatch, db as unknown as PouchDB.Database)).resolves.toBe(true);

    expect(dispatch).toHaveBeenCalledWith({
      type: "allDocs/replaceSongLibrarySnapshot",
      payload: { songs: [song], diagnostics: [], activatedSongIds: [] },
    });
  });

  it("discovers legacy songs and lightweight v2 projections without exposing children", async () => {
    const db = createDb();
    const legacySong = {
      _id: "song-legacy",
      name: "Legacy song",
      type: "song",
      arrangements: [],
    };
    const v2Docs = serializeSongToV2Documents({
      _id: "song-v2",
      type: "song",
      name: "V2 song",
      arrangements: [{
        id: "arr-1",
        name: "Arrangement",
        formattedLyrics: [],
        songOrder: [],
        slides: [{ id: "slide-1", type: "Verse", name: "Verse 1", boxes: [] }],
      }],
      selectedArrangement: 0,
      slides: [],
    } as unknown as import("../types").DBItem);
    const documents = [legacySong, v2Docs.root, ...v2Docs.arrangements, ...v2Docs.slides];
    db.allDocs.mockImplementation(async ({ keys }: { keys?: string[] } = {}) => ({
      rows: documents
        .filter((doc) => !keys || keys.includes(doc._id))
        .map((doc) => ({ id: doc._id, key: doc._id, doc })),
    }));
    const dispatch = jest.fn();

    await expect(updateAllDocs(dispatch, db as unknown as PouchDB.Database)).resolves.toBe(true);

    expect(dispatch).toHaveBeenCalledWith({
      type: "allDocs/replaceSongLibrarySnapshot",
      payload: {
        songs: [legacySong, expect.objectContaining({ _id: "song-v2", docType: "song-v2-root", arrangements: [expect.objectContaining({ slides: [] })] })],
        diagnostics: [],
        activatedSongIds: ["song-v2"],
      },
    });
    expect(v2Docs.root).not.toHaveProperty("type");
    expect(v2Docs.arrangements[0]).not.toHaveProperty("type");
    expect(v2Docs.slides[0].type).not.toBe("song");
  });

  it("does not fetch v2 slide bodies for library refresh", async () => {
    const db = createDb();
    const docs = serializeSongToV2Documents({
      _id: "song-v2", type: "song", name: "V2", selectedArrangement: 0,
      arrangements: [{ id: "a", name: "Master", formattedLyrics: [], songOrder: [], slides: [{ id: "s", type: "Verse", name: "Verse", boxes: [] }] }],
    } as unknown as import("../types").DBItem);
    const documents = [docs.root, ...docs.arrangements, ...docs.slides];
    db.allDocs.mockImplementation(async ({ keys, include_docs }) => ({
      rows: documents.filter((doc) => !keys || keys.includes(doc._id)).map((doc) => ({ id: doc._id, ...(include_docs ? { doc } : {}) })),
    }));
    await updateAllDocs(jest.fn(), db as unknown as PouchDB.Database);
    expect(db.allDocs.mock.calls).toEqual([
      [{ include_docs: false, update_seq: true }],
      [{ keys: [docs.root._id, docs.arrangements[0]._id], include_docs: true }],
    ]);
    expect(db.get).not.toHaveBeenCalled();
  });

  it("does not format v2 infrastructure as legacy item documents", async () => {
    const db = createDb();
    const docs = serializeSongToV2Documents({
      _id: "song-v2", type: "song", name: "V2", selectedArrangement: 0,
      arrangements: [{ id: "a", name: "Master", formattedLyrics: [], songOrder: [], slides: [{ id: "s", type: "Verse", name: "Verse", boxes: [] }] }],
    } as unknown as import("../types").DBItem);
    db.allDocs.mockResolvedValue({ rows: [docs.root, ...docs.arrangements, ...docs.slides].map((doc) => ({ doc })) });

    await formatAllDocs(db as unknown as PouchDB.Database, {} as Cloudinary);

    expect(db.put).not.toHaveBeenCalled();
  });

  it("does not classify v2 root or child documents as legacy items for font migration", async () => {
    const db = createDb();
    const legacySong = {
      _id: "song-legacy",
      name: "Legacy song",
      type: "song",
      arrangements: [],
      slides: [],
    };
    const v2Docs = serializeSongToV2Documents({
      _id: "song-v2",
      type: "song",
      name: "V2 song",
      arrangements: [{
        id: "arr-1",
        name: "Arrangement",
        formattedLyrics: [],
        songOrder: [],
        slides: [{ id: "slide-1", type: "Verse", name: "Verse 1", boxes: [] }],
      }],
      selectedArrangement: 0,
      slides: [],
    } as unknown as import("../types").DBItem);
    db.allDocs.mockResolvedValue({
      rows: [legacySong, v2Docs.root, ...v2Docs.arrangements, ...v2Docs.slides]
        .map((doc) => ({ doc })),
    });
    db.put.mockResolvedValue({ ok: true, id: legacySong._id, rev: "2-legacy" });

    await expect(migrateFontSizesToPixels(db as unknown as PouchDB.Database)).resolves.toEqual({
      migratedCount: 1,
      errorCount: 0,
    });

    expect(db.put).toHaveBeenCalledTimes(1);
    expect(db.put).toHaveBeenCalledWith(expect.objectContaining({ _id: legacySong._id }));
  });

  it("keeps song library state arrangement-canonical without measuring monitor sizing", async () => {
    const db = createDb();
    const legacySlide = {
      id: "legacy", type: "Verse", name: "Verse 1", boxes: [],
      monitorCurrentBandBoxes: [{ id: "clone", fontSize: 27 }],
    };
    const song = {
      _id: "song-legacy", name: "Legacy Song", type: "song", slides: [legacySlide],
      monitorLayout: { currentFontSizePx: 35, nextFontSizePx: 34 },
      arrangements: [{
        id: "arr", name: "Master", slides: [], formattedLyrics: [], songOrder: [],
      }],
    };
    db.allDocs.mockResolvedValue({ rows: [{ doc: song }] });
    let state = allDocsSlice.getInitialState();
    const dispatch = jest.fn((action) => {
      state = allDocsSlice.reducer(state, action as any);
    });

    await updateAllDocs(dispatch, db as unknown as PouchDB.Database);

    const [librarySong] = state.allSongDocs;
    expect(librarySong).not.toHaveProperty("slides");
    expect(librarySong).not.toHaveProperty("monitorLayout");
    expect(librarySong.arrangements[0].slides).toEqual([{
      id: "legacy",
      type: "Verse",
      name: "Verse 1",
      boxes: [],
    }]);
    expect(librarySong.arrangements[0].slides[0]).not.toHaveProperty("monitorCurrentBandBoxes");
    expect(librarySong.arrangements[0]).not.toHaveProperty("monitorNextBandBoxes");
    expect(librarySong.arrangements[0].monitorLayout).toEqual({
      currentFontSizePx: 27,
      nextFontSizePx: 27,
    });
  });

  it("loads durable custom documents from the same initialization scan", async () => {
    const db = createDb();
    const welcomeSlides = {
      _id: "welcome-slides",
      name: "Welcome Slides",
      type: "free",
      slides: [{ id: "slide-1" }, { id: "slide-2" }],
    };
    db.allDocs.mockResolvedValue({ rows: [{ doc: welcomeSlides }] });
    const dispatch = jest.fn();

    await expect(updateAllDocs(dispatch, db as unknown as PouchDB.Database)).resolves.toBe(true);

    expect(dispatch).toHaveBeenCalledWith({
      type: "allDocs/updateAllFreeFormDocs",
      payload: [welcomeSlides],
    });
  });

  it("does not dispatch a stale document load after its route is inactive", async () => {
    const db = createDb();
    db.allDocs.mockResolvedValue({ rows: [{ doc: { _id: "song-1", type: "song" } }] });
    const dispatch = jest.fn();

    await expect(updateAllDocs(dispatch, db as unknown as PouchDB.Database, () => false)).resolves.toBe(false);

    expect(dispatch).not.toHaveBeenCalled();
  });

  it("ignores a broad refresh invalidated by a newer targeted update", async () => {
    const db = createDb();
    let release!: (value: unknown) => void;
    db.allDocs.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const dispatch = jest.fn();
    const pending = updateAllDocs(dispatch, db as unknown as PouchDB.Database);
    invalidateLibraryRefresh(db as unknown as PouchDB.Database);
    release({ rows: [] });
    await expect(pending).resolves.toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    ["credit history batch writer", getCreditHistoryDocId("race-credit-batch"),
      (db: PouchDB.Database, values: string[]) => appendCreditHistoryLines(db, { "race-credit-batch": values }, ["race-credit-batch"]),
      { heading: "race-credit-batch", lines: ["initial"], docType: "credit-history" }, ["initial", "newest", "older"]],
    ["credit history single writer", getCreditHistoryDocId("race-credit-single"),
      (db: PouchDB.Database, values: string[]) => putCreditHistoryDoc(db, "race-credit-single", values),
      { heading: "race-credit-single", lines: ["initial"], docType: "credit-history" }, ["newest"]],
    ["overlay history batch writer", getOverlayHistoryDocId("race-overlay-batch" as never),
      (db: PouchDB.Database, values: string[]) => putOverlayHistoryDocs(db, { "race-overlay-batch": values }, ["race-overlay-batch"]),
      { key: "race-overlay-batch", values: ["initial"], docType: "overlay-history" }, ["newest"]],
    ["overlay history single writer", getOverlayHistoryDocId("race-overlay-single" as never),
      (db: PouchDB.Database, values: string[]) => putOverlayHistoryDoc(db, "race-overlay-single", values),
      { key: "race-overlay-single", values: ["initial"], docType: "overlay-history" }, ["newest"]],
  ])("serializes overlapping saves in the %s", async (_label, id, write, fields, expected) => {
    let stored: Record<string, any> = { _id: id, _rev: "1-initial", ...fields };
    let getCount = 0;
    let putCount = 0;
    let releaseFirstPut!: () => void;
    let releaseSecondRead!: () => void;
    let firstPutStarted!: () => void;
    let secondReadStarted!: () => void;
    const firstPutGate = new Promise<void>((resolve) => { releaseFirstPut = resolve; });
    const secondReadGate = new Promise<void>((resolve) => { releaseSecondRead = resolve; });
    const firstPut = new Promise<void>((resolve) => { firstPutStarted = resolve; });
    const secondRead = new Promise<void>((resolve) => { secondReadStarted = resolve; });
    const db = {
      get: jest.fn(async () => {
        getCount += 1;
        const snapshot = { ...stored };
        if (getCount === 2) {
          secondReadStarted();
          await secondReadGate;
        }
        return snapshot;
      }),
      put: jest.fn(async (doc: Record<string, any>) => {
        const currentPut = putCount++;
        if (currentPut === 0) {
          firstPutStarted();
          await firstPutGate;
        }
        if (stored._rev !== doc._rev) {
          throw Object.assign(new Error("Document update conflict"), { status: 409 });
        }
        stored = { ...doc, _rev: `${currentPut + 2}-saved` };
        return { rev: stored._rev };
      }),
    } as unknown as PouchDB.Database;

    const olderSave = write(db, ["older"]);
    await firstPut;
    const newestSave = write(db, ["newest"]);
    await Promise.resolve();
    releaseFirstPut();
    await olderSave;
    await secondRead;
    releaseSecondRead();
    await newestSave;

    const latestField = "lines" in stored ? stored.lines : stored.values;
    expect(latestField).toEqual(expected);
  });

  it("replaces stale V2 activation only after a complete library scan", async () => {
    const db = createDb();
    const legacy = { _id: "song-rollback", type: "song", name: "Restored legacy" };
    const root = { _id: "song-v2:root:song-rollback", docType: "song-v2-root", songId: "song-rollback" };
    let includeRoot = false;
    let incomplete = false;
    db.allDocs.mockImplementation(async ({ keys }: { keys?: string[] } = {}) => {
      const manifest = includeRoot ? [legacy, root] : [legacy];
      const selected = keys ? manifest.filter((doc) => keys.includes(doc._id)) : manifest;
      const rows = (incomplete && keys ? selected.filter((doc) => doc !== root) : selected)
        .map((doc) => ({ id: doc._id, key: doc._id, doc }));
      return { rows };
    });
    let state = allDocsSlice.getInitialState();
    const v2Projection = { ...legacy, name: "Stale V2 projection", docType: "song-v2-root" as const };
    state = allDocsSlice.reducer(state, allDocsSlice.actions.applySongLibraryRefresh({ songId: legacy._id, projection: v2Projection as any }));
    const dispatch = jest.fn((action) => { state = allDocsSlice.reducer(state, action as any); });

    await expect(updateAllDocs(dispatch, db as unknown as PouchDB.Database)).resolves.toBe(true);
    expect(state.activatedSongIds[legacy._id]).toBeUndefined();
    expect(state.allSongDocs).toEqual([expect.objectContaining({ _id: legacy._id, name: "Restored legacy" })]);

    includeRoot = true;
    incomplete = true;
    const errorLog = jest.spyOn(console, "error").mockImplementation(() => {});
    await expect(updateAllDocs(dispatch, db as unknown as PouchDB.Database)).resolves.toBe(false);
    expect(state.activatedSongIds[legacy._id]).toBeUndefined();
    expect(state.allSongDocs).toEqual([expect.objectContaining({ _id: legacy._id, name: "Restored legacy" })]);
    errorLog.mockRestore();
  });

  it("builds overlay usage map from item lists and skips unreadable lists", async () => {
    const db = createDb();
    db.get.mockImplementation(async (id: string) => {
      if (id === "ItemLists") {
        return {
          itemLists: [
            { _id: "list-1", name: "Sunday AM" },
            { _id: "list-2", name: "Sunday PM" },
          ],
        };
      }
      if (id === "list-1")
        return { name: "Sunday Morning", overlays: ["a", "b", "a"] };
      if (id === "list-2") throw new Error("broken list");
      return {};
    });

    const usage = await getOverlayUsageByList(
      db as unknown as PouchDB.Database,
    );

    expect(Array.from(usage.entries())).toEqual([
      ["a", ["Sunday Morning"]],
      ["b", ["Sunday Morning"]],
    ]);
  });

  it("builds credit usage map from each outline credits index", async () => {
    const db = createDb();
    const listA = "list-a";
    const listB = "list-b";
    db.get.mockImplementation(async (id: string) => {
      if (id === "ItemLists") {
        return {
          itemLists: [
            { _id: listA, name: "Outline A" },
            { _id: listB, name: "Outline B" },
          ],
        };
      }
      if (id === listA) {
        return { _id: listA, name: "Sunday AM" };
      }
      if (id === listB) {
        return { _id: listB, name: "Sunday PM" };
      }
      if (id === getCreditsDocId(listA)) {
        return { _id: id, creditIds: ["c1", "c2"] };
      }
      if (id === getCreditsDocId(listB)) {
        return { _id: id, creditIds: ["c1"] };
      }
      return {};
    });

    const usage = await getCreditUsageByList(db as unknown as PouchDB.Database);

    expect(Array.from(usage.entries())).toEqual([
      ["c1", ["Sunday AM", "Sunday PM"]],
      ["c2", ["Sunday AM"]],
    ]);
  });

  it("loads overlays by ids and filters missing docs", async () => {
    const db = createDb();
    db.allDocs.mockResolvedValue({
      rows: [{ doc: { _id: "overlay-a", id: "a", type: "participant" } }, {}],
    });

    const overlays = await getOverlaysByIds(db as unknown as PouchDB.Database, [
      "a",
      "missing",
    ]);

    expect(db.allDocs).toHaveBeenCalledWith({
      keys: ["overlay-a", "overlay-missing"],
      include_docs: true,
    });
    expect(overlays).toHaveLength(1);
    expect(overlays[0]._id).toBe("overlay-a");
  });

  it("gets all overlay docs excluding templates and history docs", async () => {
    const db = createDb();
    db.allDocs.mockResolvedValue({
      rows: [
        { doc: { _id: "overlay-a" } },
        { doc: { _id: "overlay-templates" } },
        { doc: { _id: "overlay-history-participant.name" } },
      ],
    });

    const docs = await getAllOverlayDocs(db as unknown as PouchDB.Database);

    expect(docs).toEqual([{ _id: "overlay-a" }]);
  });

  it("loads credits history and decodes heading when heading field is absent", async () => {
    const db = createDb();
    db.allDocs.mockResolvedValue({
      rows: [
        {
          doc: {
            _id: getCreditHistoryDocId("Psalm 23"),
            lines: ["The Lord is my shepherd"],
          },
        },
        { doc: { _id: `${CREDIT_HISTORY_ID_PREFIX}ignored`, lines: "bad" } },
      ],
    });

    const map = await getAllCreditsHistory(db as unknown as PouchDB.Database);

    expect(map).toEqual({
      "Psalm 23": ["The Lord is my shepherd"],
    });
  });

  it("appends to existing history, creates missing headings, and skips empty additions", async () => {
    const db = createDb();
    db.get.mockImplementation(async (id: string) => {
      if (id === getCreditHistoryDocId("Existing")) {
        return { _id: id, _rev: "1-a", heading: "Existing", lines: ["old"] };
      }
      throw createNotFoundError();
    });

    await appendCreditHistoryLines(
      db as unknown as PouchDB.Database,
      {
        Existing: ["new line"],
        NewHeading: ["another line"],
        EmptyHeading: [],
      },
      ["Existing", "NewHeading", "EmptyHeading"],
    );

    expect(db.put).toHaveBeenCalledTimes(2);
    expect(db.put.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        _id: getCreditHistoryDocId("Existing"),
        _rev: "1-a",
        heading: "Existing",
        lines: ["new line", "old"],
      }),
    );
    expect(db.put.mock.calls[1][0]).toEqual(
      expect.objectContaining({
        _id: getCreditHistoryDocId("NewHeading"),
        heading: "NewHeading",
        lines: ["another line"],
        docType: "credit-history",
      }),
    );
  });

  it("skips credit history writes when heading and ordered lines already match", async () => {
    const db = createDb();
    db.get.mockResolvedValue({
      _id: getCreditHistoryDocId("Speakers"),
      _rev: "7-current",
      heading: "Speakers",
      lines: ["Alice", "Bob"],
    });

    await appendCreditHistoryLines(
      db as unknown as PouchDB.Database,
      { Speakers: ["Alice", "Bob"] },
      ["Speakers"],
    );
    await putCreditHistoryDoc(
      db as unknown as PouchDB.Database,
      "Speakers",
      ["Alice", "Bob"],
    );

    expect(db.put).not.toHaveBeenCalled();
  });

  it("removes credit history docs and ignores 404", async () => {
    const db = createDb();
    db.get.mockResolvedValue({
      _id: getCreditHistoryDocId("ToDelete"),
      _rev: "1-a",
    });

    await removeCreditHistoryDoc(db as unknown as PouchDB.Database, "ToDelete");
    expect(db.remove).toHaveBeenCalledWith({
      _id: getCreditHistoryDocId("ToDelete"),
      _rev: "1-a",
    });

    db.get.mockRejectedValueOnce({ status: 404 });
    await expect(
      removeCreditHistoryDoc(db as unknown as PouchDB.Database, "Missing"),
    ).resolves.toBeUndefined();
  });

  it("loads overlay history and decodes key from doc id fallback", async () => {
    const db = createDb();
    db.allDocs.mockResolvedValue({
      rows: [
        {
          doc: {
            _id: getOverlayHistoryDocId("participant.name"),
            values: ["Alice"],
          },
        },
      ],
    });

    const map = await getAllOverlayHistory(db as unknown as PouchDB.Database);
    expect(map["participant.name"]).toEqual(["Alice"]);
  });

  it("upserts a single overlay history doc", async () => {
    const db = createDb();
    const key = "qr-code.description";
    const id = getOverlayHistoryDocId(key);
    db.get.mockRejectedValueOnce({ status: 404 });

    await putOverlayHistoryDoc(db as unknown as PouchDB.Database, key, ["v1"]);
    expect(db.put).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: id,
        key,
        values: ["v1"],
        docType: "overlay-history",
      }),
    );

    db.get.mockResolvedValueOnce({ _id: id, _rev: "1-a", key, values: [] });
    await putOverlayHistoryDoc(db as unknown as PouchDB.Database, key, ["v2"]);
    expect(db.put).toHaveBeenLastCalledWith(
      expect.objectContaining({
        _id: id,
        _rev: "1-a",
        key,
        values: ["v2"],
      }),
    );
  });

  it("removes overlay history and ignores missing docs", async () => {
    const db = createDb();
    const id = `${OVERLAY_HISTORY_ID_PREFIX}participant.name`;
    db.get.mockResolvedValueOnce({ _id: id, _rev: "1-a" });
    await removeOverlayHistoryDoc(
      db as unknown as PouchDB.Database,
      "participant.name",
    );
    expect(db.remove).toHaveBeenCalledWith({ _id: id, _rev: "1-a" });

    db.get.mockRejectedValueOnce({ status: 404 });
    await expect(
      removeOverlayHistoryDoc(
        db as unknown as PouchDB.Database,
        "participant.name",
      ),
    ).resolves.toBeUndefined();
  });

  it("gets credits by ids preserving requested order", async () => {
    const db = createDb();
    const outlineId = "outline-1";
    db.allDocs.mockResolvedValue({
      rows: [
        { doc: { id: "b", heading: "B", text: "Tb", hidden: false } },
        { doc: { id: "a", heading: "A", text: "Ta", hidden: true } },
      ],
    });

    const credits = await getCreditsByIds(
      db as unknown as PouchDB.Database,
      outlineId,
      ["a", "missing", "b"],
    );

    expect(db.allDocs).toHaveBeenCalledWith({
      keys: [
        getCreditDocId(outlineId, "a"),
        getCreditDocId(outlineId, "missing"),
        getCreditDocId(outlineId, "b"),
      ],
      include_docs: true,
    });
    expect(credits).toEqual([
      { id: "a", heading: "A", text: "Ta", hidden: true },
      { id: "b", heading: "B", text: "Tb", hidden: false },
    ]);
  });

  it("lists all outline-scoped credit docs and skips wrong docType", async () => {
    const db = createDb();
    const outlineId = "outline-xyz";
    const prefix = `${CREDITS_OUTLINE_INDEX_PREFIX}${encodeURIComponent(outlineId)}-credit-`;
    db.allDocs.mockResolvedValue({
      rows: [
        {
          doc: {
            _id: `${prefix}a`,
            id: "a",
            heading: "H",
            text: "t",
            docType: "credit",
          },
        },
        {
          doc: {
            _id: `${prefix}bad`,
            id: "bad",
            docType: "credits",
          },
        },
      ],
    });

    const result = await getAllCreditDocsForOutline(
      db as unknown as PouchDB.Database,
      outlineId,
    );

    expect(db.allDocs).toHaveBeenCalledWith({
      include_docs: true,
      startkey: prefix,
      endkey: `${prefix}\uffff`,
    });
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("a");
  });

  it("updates a credit doc and returns null on error", async () => {
    const db = createDb();
    const oid = "ol-1";
    db.get.mockResolvedValueOnce({
      _id: getCreditDocId(oid, "c1"),
      _rev: "1-a",
      id: "c1",
      heading: "Old",
      text: "Old text",
      hidden: false,
    });
    db.put.mockResolvedValueOnce({ rev: "2-credit" });
    const updated = await putCreditDoc(db as unknown as PouchDB.Database, oid, {
      id: "c1",
      heading: "New heading",
      text: "New text",
      hidden: true,
    });
    expect(updated).toEqual(
      expect.objectContaining({
        id: "c1",
        heading: "New heading",
        text: "New text",
        hidden: true,
        _rev: "2-credit",
      }),
    );

    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    db.get.mockRejectedValueOnce(new Error("db down"));
    const failed = await putCreditDoc(db as unknown as PouchDB.Database, oid, {
      id: "c2",
      heading: "x",
      text: "y",
      hidden: false,
    });
    expect(failed).toBeNull();
    expect(errorSpy).toHaveBeenCalled();
  });

  it("persists a heading-only credit edit without overwriting generated text or visibility", async () => {
    const db = createDb();
    const outlineId = "ol-1";
    db.get.mockResolvedValueOnce({
      _id: getCreditDocId(outlineId, "c1"),
      _rev: "2-generated",
      id: "c1",
      heading: "Old heading",
      text: "Explicitly regenerated name",
      hidden: true,
      generatedBaselineText: "Explicitly regenerated name",
      generatedSource: "Participant overlays",
      generatedTextOverridden: false,
      formatting: { fontSize: 18 },
    });
    db.put.mockResolvedValueOnce({ rev: "3-heading" });

    const updated = await putCreditDoc(db as unknown as PouchDB.Database, outlineId, {
      id: "c1",
      heading: "Updated heading",
    });

    expect(updated).toEqual(expect.objectContaining({
      heading: "Updated heading",
      text: "Explicitly regenerated name",
      hidden: true,
      generatedBaselineText: "Explicitly regenerated name",
      generatedTextOverridden: false,
      formatting: { fontSize: 18 },
    }));
    expect(db.put).toHaveBeenCalledWith(expect.objectContaining({
      heading: "Updated heading",
      text: "Explicitly regenerated name",
      hidden: true,
      generatedTextOverridden: false,
      formatting: { fontSize: 18 },
    }));
  });

  it("retries a heading-only edit after generation wins the Pouch revision race", async () => {
    const db = createDb();
    const outlineId = "ol-1";
    db.get
      .mockResolvedValueOnce({
        _id: getCreditDocId(outlineId, "c1"),
        _rev: "1-before-generation",
        id: "c1",
        heading: "Old heading",
        text: "Old name",
        hidden: false,
      })
      .mockResolvedValueOnce({
        _id: getCreditDocId(outlineId, "c1"),
        _rev: "2-generated",
        id: "c1",
        heading: "Old heading",
        text: "Explicitly regenerated name",
        hidden: true,
        generatedBaselineText: "Explicitly regenerated name",
        generatedSource: "Participant overlays",
        generatedTextOverridden: false,
      });
    db.put
      .mockRejectedValueOnce({ status: 409 })
      .mockResolvedValueOnce({ rev: "3-heading" });

    const updated = await putCreditDoc(db as unknown as PouchDB.Database, outlineId, {
      id: "c1",
      heading: "Updated heading",
    });

    expect(updated).toEqual(expect.objectContaining({
      _rev: "3-heading",
      heading: "Updated heading",
      text: "Explicitly regenerated name",
      hidden: true,
      generatedTextOverridden: false,
    }));
    expect(db.get).toHaveBeenCalledTimes(2);
    expect(db.put).toHaveBeenCalledTimes(2);
  });

  it("updates generated fields on the latest credit doc and preserves concurrent non-generated fields", async () => {
    const db = createDb();
    const outlineId = "ol-1";
    db.get.mockResolvedValueOnce({
      _id: getCreditDocId(outlineId, "c1"),
      _rev: "2-latest",
      id: "c1",
      heading: "Heading edited during generation",
      text: "Old participant",
      hidden: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      formatting: { fontSize: 18, color: "cyan" },
      generatedBaselineText: "Earlier name",
      generatedSource: "Participant overlays",
      generatedTextOverridden: true,
    });
    db.put.mockResolvedValueOnce({ rev: "3-generated" });

    const result = await putGeneratedCreditDoc(db as unknown as PouchDB.Database, outlineId, {
      id: "c1",
      text: "Current participant",
      generatedSource: "Participant overlays",
    });

    expect(result).toEqual({
      doc: expect.objectContaining({
        _rev: "3-generated",
        heading: "Heading edited during generation",
        text: "Current participant",
        hidden: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        formatting: { fontSize: 18, color: "cyan" },
        generatedBaselineText: "Current participant",
        generatedSource: "Participant overlays",
        generatedTextOverridden: false,
      }),
      changed: true,
      textChanged: true,
    });
    expect(db.put).toHaveBeenCalledWith(expect.objectContaining({
      _rev: "2-latest",
      heading: "Heading edited during generation",
      text: "Current participant",
      hidden: true,
      formatting: { fontSize: 18, color: "cyan" },
    }));
  });

  it("re-reads after a revision conflict and preserves the intervening credit edit", async () => {
    const db = createDb();
    const outlineId = "ol-1";
    db.get
      .mockResolvedValueOnce({
        _id: getCreditDocId(outlineId, "c1"),
        _rev: "1-before-edit",
        id: "c1",
        heading: "Welcome",
        text: "Old participant",
        hidden: false,
      })
      .mockResolvedValueOnce({
        _id: getCreditDocId(outlineId, "c1"),
        _rev: "2-concurrent-edit",
        id: "c1",
        heading: "Welcome (updated)",
        text: "Old participant",
        hidden: true,
        formatting: { fontSize: 18 },
      });
    db.put
      .mockRejectedValueOnce({ status: 409 })
      .mockResolvedValueOnce({ rev: "3-generated" });

    const result = await putGeneratedCreditDoc(db as unknown as PouchDB.Database, outlineId, {
      id: "c1",
      text: "Current participant",
      generatedSource: "Participant overlays",
    });

    expect(result).toEqual({
      doc: expect.objectContaining({
        _rev: "3-generated",
        heading: "Welcome (updated)",
        text: "Current participant",
        hidden: true,
        formatting: { fontSize: 18 },
      }),
      changed: true,
      textChanged: true,
    });
    expect(db.get).toHaveBeenCalledTimes(2);
    expect(db.put).toHaveBeenCalledTimes(2);
    expect(db.put).toHaveBeenLastCalledWith(expect.objectContaining({
      _rev: "2-concurrent-edit",
      heading: "Welcome (updated)",
      text: "Current participant",
      hidden: true,
      formatting: { fontSize: 18 },
    }));
  });

  it("reports unchanged generated text without writing an already-current credit", async () => {
    const db = createDb();
    const outlineId = "ol-1";
    db.get.mockResolvedValueOnce({
      _id: getCreditDocId(outlineId, "c1"),
      _rev: "1-current",
      id: "c1",
      heading: "Welcome",
      text: "Current participant",
      hidden: false,
      generatedBaselineText: "Current participant",
      generatedSource: "Participant overlays",
      generatedTextOverridden: false,
    });

    const result = await putGeneratedCreditDoc(db as unknown as PouchDB.Database, outlineId, {
      id: "c1",
      text: "Current participant",
      generatedSource: "Participant overlays",
    });

    expect(result).toEqual({
      doc: expect.objectContaining({ _rev: "1-current", text: "Current participant" }),
      changed: false,
      textChanged: false,
    });
    expect(db.put).not.toHaveBeenCalled();
  });

  it("returns null when a generated credit write fails", async () => {
    const db = createDb();
    db.get.mockResolvedValueOnce({
      _id: getCreditDocId("ol-1", "c1"),
      _rev: "1-a",
      id: "c1",
      heading: "Welcome",
      text: "Old participant",
      hidden: false,
    });
    db.put.mockRejectedValueOnce(new Error("disk full"));
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    const result = await putGeneratedCreditDoc(db as unknown as PouchDB.Database, "ol-1", {
      id: "c1",
      text: "New participant",
      generatedSource: "Participant overlays",
    });

    expect(result).toBeNull();
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("creates a generated credit and appends it after existing indexed credits", async () => {
    const outlineId = "ol-1";
    const indexId = getCreditsDocId(outlineId);
    const { db, docs } = createMutablePouchDb([
      {
        _id: indexId,
        _rev: "1-index",
        outlineId,
        creditIds: ["existing-1", "existing-2"],
        docType: "credits",
      },
    ]);

    const result = await putGeneratedCreditDoc(
      db as unknown as PouchDB.Database,
      outlineId,
      {
        id: "generated-schedule-position-camera",
        heading: "Camera",
        text: "Alice Jones",
        generatedSource: "Media schedule: July Media",
        createIfMissing: true,
      },
    );

    expect(result).toEqual(expect.objectContaining({
      changed: true,
      textChanged: true,
      addedToIndex: true,
      creditDocCreated: true,
      indexDoc: expect.objectContaining({
        creditIds: ["existing-1", "existing-2", "generated-schedule-position-camera"],
      }),
      doc: expect.objectContaining({
        id: "generated-schedule-position-camera",
        heading: "Camera",
        text: "Alice Jones",
        generatedBaselineText: "Alice Jones",
        generatedSource: "Media schedule: July Media",
        generatedTextOverridden: false,
        docType: "credit",
      }),
    }));
    expect(result?.doc.hidden).toBeUndefined();
    expect(docs.get(indexId)?.creditIds).toEqual([
      "existing-1",
      "existing-2",
      "generated-schedule-position-camera",
    ]);
  });

  it("updates a deterministic generated credit on retry without adding a duplicate", async () => {
    const outlineId = "ol-1";
    const { db, docs } = createMutablePouchDb();
    const input = {
      id: "generated-schedule-position-camera",
      heading: "Camera",
      text: "Alice Jones",
      generatedSource: "Media schedule: July Media",
      createIfMissing: true,
    };

    const first = await putGeneratedCreditDoc(
      db as unknown as PouchDB.Database,
      outlineId,
      input,
    );
    const retry = await putGeneratedCreditDoc(
      db as unknown as PouchDB.Database,
      outlineId,
      { ...input, text: "Alice Jones\nSam Taylor" },
    );

    expect(first?.addedToIndex).toBe(true);
    expect(first?.creditDocCreated).toBe(true);
    expect(retry).toEqual(expect.objectContaining({
      addedToIndex: false,
      creditDocCreated: false,
      changed: true,
      textChanged: true,
      doc: expect.objectContaining({ text: "Alice Jones\nSam Taylor" }),
    }));
    expect(docs.get(getCreditsDocId(outlineId))?.creditIds).toEqual([
      "generated-schedule-position-camera",
    ]);
    expect(
      [...docs.values()].filter((doc) => doc.docType === "credit"),
    ).toHaveLength(1);
  });

  it("recovers when the credit doc persisted but its index update failed", async () => {
    const { db, docs } = createMutablePouchDb();
    let failIndexAppend = true;
    db.put.mockImplementation(async (doc: Record<string, any>) => {
      if (doc.docType === "credits" && doc.creditIds?.includes("generated-schedule-position-camera") && failIndexAppend) {
        failIndexAppend = false;
        throw new Error("index write failed");
      }
      const current = docs.get(doc._id);
      if (current && current._rev !== doc._rev) {
        throw Object.assign(new Error("Document update conflict"), { status: 409 });
      }
      if (!current && doc._rev) {
        throw Object.assign(new Error("Document update conflict"), { status: 409 });
      }
      const rev = `${docs.size + 1}-retry`;
      docs.set(doc._id, { ...doc, _rev: rev });
      return { rev };
    });
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    const input = {
      id: "generated-schedule-position-camera",
      heading: "Camera",
      text: "Alice Jones",
      generatedSource: "Media schedule",
      createIfMissing: true,
    };

    await expect(putGeneratedCreditDoc(
      db as unknown as PouchDB.Database,
      "ol-1",
      input,
    )).resolves.toBeNull();
    const recovered = await putGeneratedCreditDoc(
      db as unknown as PouchDB.Database,
      "ol-1",
      input,
    );

    expect(recovered?.addedToIndex).toBe(true);
    expect(docs.get(getCreditsDocId("ol-1"))?.creditIds).toEqual([
      "generated-schedule-position-camera",
    ]);
    expect(
      [...docs.values()].filter((doc) => doc.docType === "credit"),
    ).toHaveLength(1);
    errorSpy.mockRestore();
  });

  it("serializes concurrent creation of the same scheduled role into one indexed credit", async () => {
    const { db, docs } = createMutablePouchDb();
    const input = {
      id: "generated-schedule-position-camera",
      heading: "Camera",
      text: "Alice Jones",
      generatedSource: "Media schedule",
      createIfMissing: true,
    };

    const results = await Promise.all([
      putGeneratedCreditDoc(db as unknown as PouchDB.Database, "ol-1", input),
      putGeneratedCreditDoc(db as unknown as PouchDB.Database, "ol-1", input),
    ]);

    expect(results.every(Boolean)).toBe(true);
    expect(docs.get(getCreditsDocId("ol-1"))?.creditIds).toEqual([
      "generated-schedule-position-camera",
    ]);
    expect(
      [...docs.values()].filter((doc) => doc.docType === "credit"),
    ).toHaveLength(1);
  });

  it("preserves additions for different roles when controllers create concurrently", async () => {
    const outlineId = "ol-1";
    const indexId = getCreditsDocId(outlineId);
    const { db, docs } = createMutablePouchDb([
      {
        _id: indexId,
        _rev: "1-index",
        outlineId,
        creditIds: ["existing-1"],
        docType: "credits",
      },
    ]);
    const create = (id: string, heading: string) =>
      putGeneratedCreditDoc(db as unknown as PouchDB.Database, outlineId, {
        id,
        heading,
        text: "Alice Jones",
        generatedSource: "Media schedule",
        createIfMissing: true,
      });

    const results = await Promise.all([
      create("generated-schedule-audio", "Audio"),
      create("generated-schedule-stream", "Stream"),
    ]);

    expect(results.every(Boolean)).toBe(true);
    expect(docs.get(indexId)?.creditIds).toEqual([
      "existing-1",
      "generated-schedule-audio",
      "generated-schedule-stream",
    ]);
  });

  it("preserves generated provenance and marks ordinary text edits as overrides", async () => {
    const db = createDb();
    const outlineId = "ol-1";
    db.get.mockResolvedValueOnce({
      _id: getCreditDocId(outlineId, "c1"),
      _rev: "1-a",
      id: "c1",
      heading: "Welcome",
      text: "Generated welcome",
      hidden: false,
      generatedBaselineText: "Generated welcome",
      generatedSource: "Overlay: Welcome",
      generatedTextOverridden: false,
    });
    db.put.mockResolvedValueOnce({ rev: "2-credit" });

    const updated = await putCreditDoc(db as unknown as PouchDB.Database, outlineId, {
      id: "c1",
      heading: "Welcome",
      text: "Corrected by operator",
      hidden: false,
    });

    expect(updated).toEqual(expect.objectContaining({
      generatedBaselineText: "Generated welcome",
      generatedSource: "Overlay: Welcome",
      generatedTextOverridden: true,
    }));
    expect(db.put).toHaveBeenCalledWith(expect.objectContaining({
      text: "Corrected by operator",
      generatedBaselineText: "Generated welcome",
      generatedSource: "Overlay: Welcome",
      generatedTextOverridden: true,
    }));
  });

  it("clears a stale override flag when generation restores the persisted baseline", async () => {
    const db = createDb();
    const outlineId = "ol-1";
    db.get.mockResolvedValueOnce({
      _id: getCreditDocId(outlineId, "c1"),
      _rev: "1-a",
      id: "c1",
      heading: "Welcome",
      text: "Corrected by operator",
      hidden: false,
      generatedBaselineText: "Generated welcome",
      generatedSource: "Overlay: Welcome",
      generatedTextOverridden: true,
    });
    db.put.mockResolvedValueOnce({ rev: "2-credit" });

    const updated = await putCreditDoc(db as unknown as PouchDB.Database, outlineId, {
      id: "c1",
      heading: "Welcome",
      text: "Generated welcome",
      hidden: false,
      generatedBaselineText: "Generated welcome",
      generatedSource: "Overlay: Welcome",
      generatedTextOverridden: false,
    });

    expect(updated).toEqual(expect.objectContaining({
      text: "Generated welcome",
      generatedBaselineText: "Generated welcome",
      generatedTextOverridden: false,
    }));
    expect(db.put).toHaveBeenCalledWith(expect.objectContaining({
      text: "Generated welcome",
      generatedBaselineText: "Generated welcome",
      generatedTextOverridden: false,
    }));
  });

  it("keeps provenance unchanged when only heading and visibility change", async () => {
    const db = createDb();
    const outlineId = "ol-1";
    db.get.mockResolvedValueOnce({
      _id: getCreditDocId(outlineId, "c1"),
      _rev: "1-a",
      id: "c1",
      heading: "Welcome",
      text: "Generated welcome",
      hidden: false,
      generatedBaselineText: "Generated welcome",
      generatedSource: "Overlay: Welcome",
      generatedTextOverridden: false,
    });
    db.put.mockResolvedValueOnce({ rev: "2-credit" });

    const updated = await putCreditDoc(db as unknown as PouchDB.Database, outlineId, {
      id: "c1",
      heading: "Updated heading",
      text: "Generated welcome",
      hidden: true,
    });

    expect(updated).toEqual(expect.objectContaining({
      heading: "Updated heading",
      hidden: true,
      generatedBaselineText: "Generated welcome",
      generatedSource: "Overlay: Welcome",
      generatedTextOverridden: false,
    }));
  });

  describe("migrateLegacyCreditsToActiveOutlineIfNeeded", () => {
    it("copies legacy credits into scoped docs when scoped is missing", async () => {
      const db = createDb();
      const outlineId = "o1";
      const scopedId = getCreditsDocId(outlineId);
      db.get.mockImplementation(async (id: string) => {
        if (id === scopedId) {
          const e: { status: number } = { status: 404 };
          throw e;
        }
        if (id === "credits") {
          return { _id: "credits", creditIds: ["x"], docType: "credits" };
        }
        if (id === "credit-x") {
          return {
            _id: "credit-x",
            _rev: "1-a",
            id: "x",
            heading: "H",
            text: "T",
            hidden: false,
          };
        }
        throw new Error(`unexpected ${id}`);
      });
      db.put.mockResolvedValue({ ok: true, id: "x", rev: "1" } as never);

      await migrateLegacyCreditsToActiveOutlineIfNeeded(
        db as unknown as PouchDB.Database,
        outlineId,
      );

      expect(db.put).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: scopedId,
          outlineId,
          creditIds: ["x"],
        }),
      );
      expect(db.put).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: getCreditDocId(outlineId, "x"),
          outlineId,
          id: "x",
          heading: "H",
        }),
      );
    });

    it("skips when scoped index already exists", async () => {
      const db = createDb();
      const outlineId = "o1";
      db.get.mockResolvedValue({
        _id: getCreditsDocId(outlineId),
        creditIds: [],
      });

      await migrateLegacyCreditsToActiveOutlineIfNeeded(
        db as unknown as PouchDB.Database,
        outlineId,
      );

      expect(db.put).not.toHaveBeenCalled();
    });
  });

  it("migrates font sizes to pixels for slides and arrangement slides", async () => {
    const db = createDb();
    db.allDocs.mockResolvedValue({
      rows: [
        {
          doc: {
            _id: "song-1",
            type: "song",
            slides: [
              {
                boxes: [{ fontSize: 10 }],
                monitorCurrentBandBoxes: [{ fontSize: 8 }],
                monitorNextBandBoxes: [{ fontSize: 6 }],
              },
            ],
            arrangements: [
              {
                slides: [
                  {
                    boxes: [{ fontSize: 4 }],
                  },
                ],
              },
            ],
          },
        },
      ],
    });

    const result = await migrateFontSizesToPixels(
      db as unknown as PouchDB.Database,
    );

    expect(result).toEqual({ migratedCount: 1, errorCount: 0 });
    expect(db.put).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: "song-1",
        arrangements: [
          expect.objectContaining({
            slides: [
              expect.objectContaining({
                boxes: [expect.objectContaining({ fontSize: 18 })],
              }),
            ],
          }),
        ],
      }),
    );
    const savedSong = db.put.mock.calls[0][0];
    expect(savedSong).not.toHaveProperty("slides");
    expect(savedSong).not.toHaveProperty("monitorLayout");
    expect(savedSong.arrangements[0].slides[0]).not.toHaveProperty("monitorCurrentBandBoxes");
    expect(savedSong.arrangements[0].slides[0]).not.toHaveProperty("monitorNextBandBoxes");
  });

  it("migrates font sizes to defaults by item type", async () => {
    const db = createDb();
    db.allDocs.mockResolvedValue({
      rows: [
        {
          doc: {
            _id: "song-1",
            name: "Song",
            type: "song",
            slides: [
              { boxes: [{ fontSize: 1 }] },
              { boxes: [{ fontSize: 1 }] },
            ],
            arrangements: [
              {
                slides: [
                  { boxes: [{ fontSize: 1 }] },
                  { boxes: [{ fontSize: 1 }] },
                ],
              },
            ],
          },
        },
        {
          doc: {
            _id: "bible-1",
            name: "Bible",
            type: "bible",
            slides: [{ boxes: [{ fontSize: 1 }] }, { boxes: [{}, {}, {}] }],
            arrangements: [],
          },
        },
      ],
    });

    const result = await migrateFontSizesToDefaults(
      db as unknown as PouchDB.Database,
    );

    expect(result).toEqual({ migratedCount: 2, errorCount: 0 });

    const songPut = db.put.mock.calls[0][0];
    expect(songPut).not.toHaveProperty("slides");
    expect(songPut.arrangements[0].slides[0].boxes[0].fontSize).toBe(180);
    expect(songPut.arrangements[0].slides[1].boxes[0].fontSize).toBe(108);

    const biblePut = db.put.mock.calls[1][0];
    expect(biblePut.slides[0].boxes[0].fontSize).toBe(180);
    expect(biblePut.slides[1].boxes[1].fontSize).toBe(108);
    expect(biblePut.slides[1].boxes[2].fontSize).toBe(90);
  });

  it("migrateFontSizesToDefaults handles free and timer types", async () => {
    const db = createDb();
    db.allDocs.mockResolvedValue({
      rows: [
        {
          doc: {
            _id: "free-1",
            name: "Announcement",
            type: "free",
            slides: [{ boxes: [{ fontSize: 1 }] }],
            arrangements: [],
          },
        },
        {
          doc: {
            _id: "timer-1",
            name: "Timer",
            type: "timer",
            slides: [{ boxes: [{ fontSize: 1 }] }],
            arrangements: [],
          },
        },
      ],
    });

    await migrateFontSizesToDefaults(db as unknown as PouchDB.Database);

    const freePut = db.put.mock.calls[0][0];
    expect(freePut.slides[0].boxes[0].fontSize).toBe(108);

    const timerPut = db.put.mock.calls[1][0];
    expect(timerPut.slides[0].boxes[0].fontSize).toBe(180);
  });

  it("migrateFontSizesToDefaults returns zeroes when db is falsy", async () => {
    const result = await migrateFontSizesToDefaults(null as any);
    expect(result).toEqual({ migratedCount: 0, errorCount: 0 });
  });

  it("migrateFontSizesToPixels returns zeroes when db is falsy", async () => {
    const result = await migrateFontSizesToPixels(null as any);
    expect(result).toEqual({ migratedCount: 0, errorCount: 0 });
  });

  it("migrateDocTypes returns zeroes when db is falsy", async () => {
    const result = await migrateDocTypes(null as any);
    expect(result).toEqual({ updatedCount: 0, errorCount: 0, skippedCount: 0 });
  });

  it("migrates doc types and skips unchanged or design docs", async () => {
    const db = createDb();
    db.allDocs.mockResolvedValue({
      rows: [
        { doc: { _id: "_design/index" } },
        { doc: { _id: "media", list: [{ id: "large-legacy-item" }], folders: [] } },
        { doc: { _id: "allItems", docType: "allItems" } },
        { doc: { _id: "overlay-abc", type: "participant" } },
        { doc: { _id: "credit-xyz" } },
        { doc: { _id: "credits-outline-seed-outline" } },
        { doc: { _id: "mediaRouteFolders:aux%2Fone", controllerProfileId: "aux/one", mediaRouteFolders: {} } },
        { doc: { _id: "list-1", items: [], overlays: [] } },
        { doc: { _id: "unknown-1" } },
      ],
    });
    db.put.mockImplementation(async (doc: { _id: string }) => {
      if (doc._id === "unknown-1") throw new Error("cannot write");
      return doc;
    });

    const result = await migrateDocTypes(db as unknown as PouchDB.Database);

    expect(result).toEqual({ updatedCount: 5, errorCount: 1, skippedCount: 3 });
    expect(db.put).not.toHaveBeenCalledWith(expect.objectContaining({ _id: "media" }));
    expect(db.put).toHaveBeenCalledWith(
      expect.objectContaining({ _id: "overlay-abc", docType: "overlay" }),
    );
    expect(db.put).toHaveBeenCalledWith(
      expect.objectContaining({ _id: "credit-xyz", docType: "credit" }),
    );
    expect(db.put).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: "credits-outline-seed-outline",
        docType: "credits",
      }),
    );
    expect(db.put).toHaveBeenCalledWith(
      expect.objectContaining({ _id: "list-1", docType: "itemListDetails" }),
    );
    expect(db.put).toHaveBeenCalledWith(
      expect.objectContaining({ _id: "mediaRouteFolders:aux%2Fone", docType: "mediaRouteFolders" }),
    );
  });

  it("loadPreferencesBundle loads only split preference docs", async () => {
    const db = createDb();
    db.get.mockImplementation(async (id: string) => {
      if (id === "preferences") {
        return {
          _id: "preferences",
          _rev: "1-p",
          preferences: { defaultSlidesPerRow: 4 },
          docType: "preferences",
        };
      }
      if (id === "quickLinks") {
        return {
          _id: "quickLinks",
          _rev: "1-q",
          quickLinks: [{ id: "q1", label: "Quick", canDelete: true }],
          docType: "quickLinks",
        };
      }
      if (id === "monitorSettings") {
        return {
          _id: "monitorSettings",
          _rev: "1-m",
          monitorSettings: {
            showClock: true,
            showTimer: true,
            showNextSlide: false,
            clockFontSize: 75,
            timerFontSize: 75,
            timerId: null,
          },
          docType: "monitorSettings",
        };
      }
      if (id === "mediaRouteFolders") {
        return {
          _id: "mediaRouteFolders",
          _rev: "1-f",
          mediaRouteFolders: { "controller-default": "folder-a" },
          docType: "mediaRouteFolders",
        };
      }
      throw createNotFoundError();
    });

    const bundle = await loadPreferencesBundle(
      db as unknown as PouchDB.Database,
    );

    expect(bundle).toMatchObject({
      preferences: { defaultSlidesPerRow: 4 },
      quickLinks: [{ id: "q1", label: "Quick", canDelete: true }],
      monitorSettings: {
        showClock: true,
        showTimer: true,
        showNextSlide: false,
        clockFontSize: 75,
        timerFontSize: 75,
        timerId: null,
      },
      mediaRouteFolders: { "controller-default": "folder-a" },
    });
  });

  it("loadPreferencesBundle falls back to legacy monolithic preferences docs", async () => {
    const db = createDb();
    db.get.mockImplementation(async (id: string) => {
      if (id === "preferences") {
        return {
          _id: "preferences",
          _rev: "1-p",
          preferences: { defaultSlidesPerRow: 4 },
          quickLinks: [{ id: "legacy" }],
          monitorSettings: { showClock: true },
          mediaRouteFolders: { "controller-default": "legacy-folder" },
        };
      }
      throw createNotFoundError();
    });

    const bundle = await loadPreferencesBundle(
      db as unknown as PouchDB.Database,
    );
    expect(bundle).toMatchObject({
      preferences: { defaultSlidesPerRow: 4 },
      quickLinks: [{ id: "legacy" }],
      monitorSettings: { showClock: true },
      mediaRouteFolders: { "controller-default": "legacy-folder" },
    });
  });

  it("migrateSplitPreferencesDocs splits legacy monolithic preferences into four docs", async () => {
    const db = createDb();
    const legacyPrefs = {
      _id: "preferences",
      _rev: "1-legacy",
      preferences: {
        defaultSongBackground: { background: "x" },
        defaultTimerBackground: { background: "" },
        defaultBibleBackground: { background: "b" },
        defaultFreeFormBackground: { background: "f" },
        defaultSongBackgroundBrightness: 50,
        defaultTimerBackgroundBrightness: 75,
        defaultBibleBackgroundBrightness: 60,
        defaultFreeFormBackgroundBrightness: 100,
        defaultSlidesPerRow: 4,
        defaultSlidesPerRowMobile: 3,
        defaultSlidesPerRowMusic: 6,
        defaultSlidesPerRowMusicMobile: 3,
        defaultFormattedLyricsPerRow: 4,
        defaultMediaItemsPerRow: 4,
        defaultShouldShowItemEditor: true,
        defaultIsMediaExpanded: false,
        defaultBibleFontMode: "separate" as const,
        defaultFreeFormFontMode: "separate" as const,
      },
      quickLinks: [{ id: "q1", label: "L", canDelete: true }],
      monitorSettings: {
        showClock: true,
        showTimer: true,
        showNextSlide: false,
        clockFontSize: 75,
        timerFontSize: 75,
        timerId: null,
      },
      mediaRouteFolders: { "controller-default": "folder-a" },
    };
    db.get.mockImplementation(async (id: string) => {
      if (id === "preferences") return legacyPrefs;
      throw createNotFoundError();
    });
    let revCounter = 2;
    db.put.mockImplementation(async (doc: { _id: string }) => ({
      ok: true,
      id: doc._id,
      rev: `${revCounter++}-x`,
    }));

    const result = await migrateSplitPreferencesDocs(
      db as unknown as PouchDB.Database,
    );

    expect(result.status).toBe("migrated");
    expect(result.puts).toBe(4);
    const puts = db.put.mock.calls.map((c) => c[0]) as Record<
      string,
      unknown
    >[];
    const byId = new Map(puts.map((p) => [p._id as string, p]));
    expect(byId.get("quickLinks")).toMatchObject({
      quickLinks: legacyPrefs.quickLinks,
      docType: "quickLinks",
    });
    expect(byId.get("monitorSettings")).toMatchObject({
      monitorSettings: legacyPrefs.monitorSettings,
      docType: "monitorSettings",
    });
    expect(byId.get("mediaRouteFolders")).toMatchObject({
      mediaRouteFolders: legacyPrefs.mediaRouteFolders,
      docType: "mediaRouteFolders",
    });
    expect(byId.get("preferences")).toMatchObject({
      preferences: legacyPrefs.preferences,
      docType: "preferences",
    });
    expect(byId.get("preferences")).not.toHaveProperty("quickLinks");
  });

  it("isLegacyPreferencesDoc returns true when doc has quickLinks array", () => {
    expect(isLegacyPreferencesDoc({ quickLinks: [] } as any)).toBe(true);
    expect(isLegacyPreferencesDoc({ quickLinks: [{ id: "q1" }] } as any)).toBe(true);
  });

  it("isLegacyPreferencesDoc returns false when quickLinks is absent or non-array", () => {
    expect(isLegacyPreferencesDoc({} as any)).toBe(false);
    expect(isLegacyPreferencesDoc({ quickLinks: "bad" } as any)).toBe(false);
  });

  it("getOverlaysByIds returns empty array immediately for empty input", async () => {
    const db = createDb();
    const result = await getOverlaysByIds(db as unknown as PouchDB.Database, []);
    expect(result).toEqual([]);
    expect(db.allDocs).not.toHaveBeenCalled();
  });

  it("getCreditsByIds returns empty array immediately for empty input", async () => {
    const db = createDb();
    const result = await getCreditsByIds(db as unknown as PouchDB.Database, "ol-1", []);
    expect(result).toEqual([]);
    expect(db.allDocs).not.toHaveBeenCalled();
  });

  it("ensureCreditsIndexDoc creates index when absent", async () => {
    const db = createDb();
    db.get.mockRejectedValue({ status: 404 });
    db.put.mockResolvedValue({ ok: true });
    await ensureCreditsIndexDoc(db as unknown as PouchDB.Database, "ol-1");
    expect(db.put).toHaveBeenCalledWith(
      expect.objectContaining({ creditIds: [], outlineId: "ol-1" }),
    );
  });

  it("ensureCreditsIndexDoc is a no-op when index already exists", async () => {
    const db = createDb();
    db.get.mockResolvedValue({ _id: getCreditsDocId("ol-1") });
    await ensureCreditsIndexDoc(db as unknown as PouchDB.Database, "ol-1");
    expect(db.put).not.toHaveBeenCalled();
  });

  it("putCreditHistoryDoc creates a new doc when it does not exist", async () => {
    const db = createDb();
    db.get.mockRejectedValue({ status: 404 });
    db.put.mockResolvedValue({ ok: true });
    await putCreditHistoryDoc(db as unknown as PouchDB.Database, "Speakers", ["Alice"]);
    expect(db.put).toHaveBeenCalledWith(
      expect.objectContaining({
        heading: "Speakers",
        lines: ["Alice"],
        docType: "credit-history",
      }),
    );
  });

  it("putCreditHistoryDoc updates an existing doc", async () => {
    const db = createDb();
    const id = getCreditHistoryDocId("Speakers");
    db.get.mockResolvedValue({ _id: id, _rev: "1-a", heading: "Speakers", lines: ["Old"] });
    db.put.mockResolvedValue({ ok: true });
    await putCreditHistoryDoc(db as unknown as PouchDB.Database, "Speakers", ["New"]);
    expect(db.put).toHaveBeenCalledWith(
      expect.objectContaining({ lines: ["New"], _rev: "1-a" }),
    );
  });

  it("putOverlayHistoryDocs skips keys with empty values array", async () => {
    const db = createDb();
    db.get.mockRejectedValue({ status: 404 });
    db.put.mockResolvedValue({ ok: true });
    await putOverlayHistoryDocs(
      db as unknown as PouchDB.Database,
      { "participant.name": [], "qr-code.url": ["https://example.com"] },
      ["participant.name", "qr-code.url"],
    );
    expect(db.put).toHaveBeenCalledTimes(1);
    expect(db.put).toHaveBeenCalledWith(
      expect.objectContaining({ values: ["https://example.com"] }),
    );
  });

  it("skips overlay history writes when key and ordered values already match", async () => {
    const db = createDb();
    const key = "participant.name";
    const id = getOverlayHistoryDocId(key as any);
    db.get.mockResolvedValue({
      _id: id,
      _rev: "4-current",
      key,
      values: ["Alice", "Bob"],
    });

    await putOverlayHistoryDocs(
      db as unknown as PouchDB.Database,
      { [key]: ["Alice", "Bob"] },
      [key],
    );
    await putOverlayHistoryDoc(db as unknown as PouchDB.Database, key, ["Alice", "Bob"]);

    expect(db.put).not.toHaveBeenCalled();
  });

  it("getAllCreditDocsForOutline includes docs with no docType (legacy)", async () => {
    const db = createDb();
    const outlineId = "ol-2";
    const prefix = `${CREDITS_OUTLINE_INDEX_PREFIX}${encodeURIComponent(outlineId)}-credit-`;
    db.allDocs.mockResolvedValue({
      rows: [
        { doc: { _id: `${prefix}a`, id: "a", heading: "H" } }, // no docType
        { doc: null }, // null row
        { doc: { _id: `${prefix}b`, id: null } }, // null id
      ],
    });
    const result = await getAllCreditDocsForOutline(
      db as unknown as PouchDB.Database,
      outlineId,
    );
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("a");
  });

  it("loadPreferencesBundle throws when preferences doc is missing", async () => {
    const db = createDb();
    db.get.mockRejectedValue({ status: 404 });
    await expect(
      loadPreferencesBundle(db as unknown as PouchDB.Database),
    ).rejects.toThrow("Missing or invalid preferences document");
  });

  it("loadPreferencesBundle falls back to defaults when no split docs and no legacy fields", async () => {
    const db = createDb();
    db.get.mockImplementation(async (id: string) => {
      if (id === "preferences") {
        return {
          _id: "preferences",
          preferences: { defaultSlidesPerRow: 5 },
          docType: "preferences",
        };
      }
      throw createNotFoundError();
    });
    const bundle = await loadPreferencesBundle(db as unknown as PouchDB.Database);
    expect(bundle.quickLinks).toEqual([]);
    expect(bundle.monitorSettings.showClock).toBe(true);
    expect(bundle.mediaRouteFolders).toEqual({});
  });

  it("migrateSplitPreferencesDocs returns skipped when no preferences doc exists", async () => {
    const db = createDb();
    db.get.mockRejectedValue({ status: 404 });
    const result = await migrateSplitPreferencesDocs(db as unknown as PouchDB.Database);
    expect(result.status).toBe("skipped");
    expect(result.puts).toBe(0);
  });

  it("migrateSplitPreferencesDocs is idempotent when preferences is already slim", async () => {
    const db = createDb();
    const slimPrefs = {
      _id: "preferences",
      _rev: "1-slim",
      preferences: {
        defaultSongBackground: { background: "x" },
        defaultTimerBackground: { background: "" },
        defaultBibleBackground: { background: "b" },
        defaultFreeFormBackground: { background: "f" },
        defaultSongBackgroundBrightness: 50,
        defaultTimerBackgroundBrightness: 75,
        defaultBibleBackgroundBrightness: 60,
        defaultFreeFormBackgroundBrightness: 100,
        defaultSlidesPerRow: 4,
        defaultSlidesPerRowMobile: 3,
        defaultSlidesPerRowMusic: 6,
        defaultSlidesPerRowMusicMobile: 3,
        defaultFormattedLyricsPerRow: 4,
        defaultMediaItemsPerRow: 4,
        defaultShouldShowItemEditor: true,
        defaultIsMediaExpanded: false,
        defaultBibleFontMode: "separate" as const,
        defaultFreeFormFontMode: "separate" as const,
      },
      docType: "preferences",
    };
    db.get.mockImplementation(async (id: string) => {
      if (id === "preferences") return slimPrefs;
      if (id === "quickLinks")
        return {
          _id: "quickLinks",
          _rev: "1-ql",
          quickLinks: [],
          docType: "quickLinks",
        };
      if (id === "monitorSettings")
        return {
          _id: "monitorSettings",
          _rev: "1-m",
          monitorSettings: {
            showClock: true,
            showTimer: true,
            showNextSlide: false,
            clockFontSize: 75,
            timerFontSize: 75,
            timerId: null,
          },
          docType: "monitorSettings",
        };
      if (id === "mediaRouteFolders")
        return {
          _id: "mediaRouteFolders",
          _rev: "1-f",
          mediaRouteFolders: {},
          docType: "mediaRouteFolders",
        };
      throw createNotFoundError();
    });

    const result = await migrateSplitPreferencesDocs(
      db as unknown as PouchDB.Database,
    );

    expect(result.status).toBe("skipped");
    expect(db.put).not.toHaveBeenCalled();
  });
});
