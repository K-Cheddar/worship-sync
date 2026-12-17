import type { DBItem, ItemContentOwner, ItemState, SongV2Documents } from "../types";
import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import { Cloudinary } from "@cloudinary/url-gen";
import React from "react";
import { Provider } from "react-redux";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Undo from "../containers/Toolbar/ToolbarElements/Undo";
import { loadSongV2Snapshot } from "../utils/songPersistence";
import { createSongV2 } from "../utils/songV2Writer";
import { createBox, createNewSlide, createSlideFromMedia, insertSlidesAt } from "../utils/slideCreation";
import { getMonitorLayoutForSlides } from "../utils/monitorSlideFormatter";
import { createOutlineMoveIntent } from "../utils/outlineSync";
import { formatItemList } from "../utils/formatItemList";
import { CLOUDINARY_CLOUD_NAME } from "../utils/cloudinaryConfig";
import {
  MONITOR_SETTINGS_POUCH_ID,
  PREFERENCES_POUCH_ID,
  QUICK_LINKS_POUCH_ID,
} from "../types";

const mockedCrossWindowLocks = new Map<string, Promise<void>>();
if (typeof navigator !== "undefined") {
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: async (name: string, _options: unknown, callback: (lock: unknown) => Promise<unknown>) => {
        const previous = mockedCrossWindowLocks.get(name) ?? Promise.resolve();
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const queued = previous.catch(() => undefined).then(() => held);
        mockedCrossWindowLocks.set(name, queued);
        await previous.catch(() => undefined);
        try {
          return await callback({ name, mode: "exclusive" });
        } finally {
          release();
          if (mockedCrossWindowLocks.get(name) === queued) mockedCrossWindowLocks.delete(name);
        }
      },
    },
  });
}

const flushListenerEffects = async () => {
  for (let attempt = 0; attempt < 12; attempt += 1) await Promise.resolve();
};

// Pure selectors/helpers from the slot-based presentation slice (no store side effects).
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { toLegacyPresentationShape } = require("./presentationSlice");

const waitForListenerDelay = async (ms = 30) => {
  await new Promise((resolve) => setTimeout(resolve, ms));
  await flushListenerEffects();
};

const createScreenSlide = (id: string, words: string) => ({
  id,
  name: id,
  type: "Verse",
  boxes: [{ words }],
});

const createScreenPresentation = (
  displayType: "projector" | "monitor" | "stream",
  time: number,
  overrides: Record<string, unknown> = {},
) => ({
  displayType,
  name: `${displayType}-presentation`,
  type: "slide",
  slide: createScreenSlide(
    `${displayType}-slide-${time}`,
    `${displayType}-${time}`,
  ),
  time,
  ...overrides,
});

const loadStoreWithPresentationSync = (
  options: {
    firebaseDb?: string;
    firebaseReady?: boolean;
    realtimeConnected?: boolean;
    servicePersistenceMode?: "legacy" | "split-v1";
    serviceRecords?: Record<string, unknown>;
    writeCapabilities?: Partial<{
      presentation: boolean;
      timers: boolean;
      serviceRuntime: boolean;
      serviceManagement: boolean;
    }>;
  } = {},
) => {
  let storeModule: any;
  let presentationSliceModule: any;
  let serviceTimesSliceModule: any;
  let timersSliceModule: any;
  let presentationSyncErrorBusModule: any;
  const setMock = jest.fn();
  const serviceRecords = { ...(options.serviceRecords || {}) };
  const updateMock = jest.fn(async (reference: unknown, updates?: Record<string, unknown>) => {
    if (!updates || typeof updates !== "object") return;
    const parentPath = String(reference || "").replace(/\/$/, "");
    Object.entries(updates).forEach(([path, value]) => {
      serviceRecords[parentPath ? `${parentPath}/${path}` : path] = value;
    });
  });
  const getMock = jest.fn(async (reference: unknown) => ({
    val: () => serviceRecords[String(reference)] ?? null,
  }));
  const runTransactionMock = jest.fn(
    async (_path: unknown, update: (current: unknown) => unknown) => {
      const value = update([]);
      return {
        committed: true,
        snapshot: { val: () => value },
      };
    },
  );
  const refMock = jest.fn((_db: unknown, path: string) => path);
  const globalFireDbInfo = {
    db:
      options.firebaseReady === false
        ? undefined
        : options.firebaseDb || "firebase-db",
    database: "main",
    churchId: "church-main",
    isConnected:
      options.firebaseReady === false
        ? false
        : options.realtimeConnected !== false,
    writeCapabilities: {
      presentation: true,
      timers: true,
      serviceRuntime: true,
      serviceManagement: true,
      ...options.writeCapabilities,
    },
    servicePersistenceMode: options.servicePersistenceMode || "legacy",
  };

  jest.isolateModules(() => {
    jest.doMock("../context/controllerInfo", () => ({
      globalDb: undefined,
      globalBroadcastRef: undefined,
    }));
    jest.doMock("../context/globalInfo", () => ({
      globalFireDbInfo,
      globalHostId: "host-123",
      getWriteAuthorityRevision: () => 1,
    }));
    jest.doMock("firebase/database", () => ({
      ref: refMock,
      runTransaction: runTransactionMock,
      set: setMock,
      update: updateMock,
      get: getMock,
    }));

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    storeModule = require("./store");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    presentationSliceModule = require("./presentationSlice");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    serviceTimesSliceModule = require("./serviceTimesSlice");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    timersSliceModule = require("./timersSlice");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    presentationSyncErrorBusModule = require("../utils/presentationSyncErrorBus");
  });

  return {
    store: storeModule.default,
    writePresentationSnapshotToFirebase:
      storeModule.writePresentationSnapshotToFirebase,
    presentationSlice: presentationSliceModule.presentationSlice,
    serviceTimesSlice: serviceTimesSliceModule.serviceTimesSlice,
    timersSlice: timersSliceModule.timersSlice,
    registerPresentationSyncErrorHandler:
      presentationSyncErrorBusModule.registerPresentationSyncErrorHandler,
    globalFireDbInfo,
    setMock,
    updateMock,
    refMock,
    getMock,
    serviceRecords,
    runTransactionMock,
  };
};

const loadStoreWithMediaPersistence = () => {
  let storeModule: any;
  let mediaSliceModule: any;
  const postMessage = jest.fn();
  const db = {
    get: jest.fn(),
    put: jest.fn(),
    remove: jest.fn(),
    allDocs: jest.fn(),
  };
  let activeDb: any = db;

  jest.isolateModules(() => {
    jest.doMock("../context/controllerInfo", () => ({
      get globalDb() { return activeDb; },
      globalBroadcastRef: { postMessage },
    }));
    jest.doMock("../context/globalInfo", () => ({
      globalFireDbInfo: { db: undefined, database: undefined },
      globalHostId: "host-123",
    }));
    jest.doMock("firebase/database", () => ({
      ref: jest.fn(),
      set: jest.fn(),
      get: jest.fn(),
    }));

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    storeModule = require("./store");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    mediaSliceModule = require("./mediaSlice");
  });

  return {
    store: storeModule.default,
    mediaSlice: mediaSliceModule.mediaItemsSlice,
    db,
    postMessage,
    setGlobalDb: (next: unknown) => { activeDb = next; },
  };
};

const loadStoreWithOverlayTemplatePersistence = () => {
  let storeModule: any;
  let overlayTemplatesSliceModule: any;
  const db = {
    get: jest.fn(),
    put: jest.fn(),
  };

  jest.isolateModules(() => {
    jest.doMock("../context/controllerInfo", () => ({
      globalDb: db,
      globalBroadcastRef: undefined,
    }));
    jest.doMock("../context/globalInfo", () => ({
      globalFireDbInfo: { db: undefined, database: undefined },
      globalHostId: "host-123",
    }));
    jest.doMock("firebase/database", () => ({
      ref: jest.fn(),
      set: jest.fn(),
      get: jest.fn(),
    }));

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    storeModule = require("./store");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    overlayTemplatesSliceModule = require("./overlayTemplatesSlice");
  });

  return {
    store: storeModule.default,
    overlayTemplatesSlice: overlayTemplatesSliceModule.overlayTemplatesSlice,
    db,
  };
};

const loadStoreWithItemPersistence = (
  recoveryStore = new Map<string, any>(),
  useRealRecoveryStorage = false,
  databaseOverride?: PouchDB.Database,
) => {
  let storeModule: any;
  let itemSliceModule: any;
  let timersSliceModule: any;
  let songPersistenceModule: any;
  let pouchAuditModule: any;
  let recoveryStorage: any;
  let deferredMutations!: typeof import("./deferredItemMutations");
  let contentReplicationActivity!: typeof import("../utils/contentReplicationActivity");
  let selectionModule: typeof import("./controllerItemSelection");
  const postMessage = jest.fn();
  const db = {
    name: "item-content-db",
    get: jest.fn(),
    put: jest.fn(),
    remove: jest.fn(),
    allDocs: jest.fn(),
  };
  let activeDatabase: any = databaseOverride ?? db;
  const globalFireDbInfo = {
    db: undefined,
    database: undefined,
    churchId: "",
    canWriteSongContent: true,
  };

  jest.isolateModules(() => {
    jest.doMock("../utils/songV2AutosaveRecovery", () => {
      const actual = jest.requireActual("../utils/songV2AutosaveRecovery");
      if (useRealRecoveryStorage) return actual;
      const sameOwner = (left: ItemContentOwner, right: ItemContentOwner) =>
        left.scopeId === right.scopeId && left.databaseKey === right.databaseKey &&
        left.churchId === right.churchId && left.accountId === right.accountId;
      return {
        ...actual,
        putSongV2AutosaveRecovery: jest.fn(async (record: any) => { recoveryStore.set(record.id, record); return true; }),
        listSongV2AutosaveRecoveries: jest.fn(async (owner: ItemContentOwner) =>
          [...recoveryStore.values()].filter(record => sameOwner(record.owner, owner))),
        markSongV2AutosaveRecoveryNeedsReview: jest.fn(async (id: string, owner: ItemContentOwner) => {
          const record = recoveryStore.get(id);
          if (record && sameOwner(record.owner, owner)) recoveryStore.set(id, { ...record, status: "needs-review" });
        }),
        markSongV2AutosaveRecoveryDiscarded: jest.fn(async (id: string, owner: ItemContentOwner) => {
          const record = recoveryStore.get(id);
          if (record && sameOwner(record.owner, owner)) {
            recoveryStore.set(id, { id, owner: record.owner, itemId: record.itemId, status: "discarded" });
          }
        }),
        deleteSongV2AutosaveRecovery: jest.fn(async (id: string, owner: ItemContentOwner) => {
          const record = recoveryStore.get(id);
          if (record && sameOwner(record.owner, owner)) recoveryStore.delete(id);
        }),
      };
    });
    jest.doMock("../utils/songPersistence", () => {
      const actual = jest.requireActual("../utils/songPersistence");
      return {
        ...actual,
        saveSong: jest.fn(actual.saveSong),
      };
    });
    jest.doMock("../context/controllerInfo", () => ({
      get globalDb() { return activeDatabase; },
      globalBroadcastRef: { postMessage },
    }));
    jest.doMock("../context/globalInfo", () => ({
      globalFireDbInfo,
      globalHostId: "host-123",
    }));
    jest.doMock("firebase/database", () => ({
      ref: jest.fn(),
      set: jest.fn(),
      get: jest.fn(),
    }));

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    storeModule = require("./store");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    recoveryStorage = require("../utils/songV2AutosaveRecovery");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    itemSliceModule = require("./itemSlice");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    timersSliceModule = require("./timersSlice");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    songPersistenceModule = require("../utils/songPersistence");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    pouchAuditModule = require("../utils/pouchAudit");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    deferredMutations = require("./deferredItemMutations");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    contentReplicationActivity = require("../utils/contentReplicationActivity");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    selectionModule = require("./controllerItemSelection");
  });

  return {
    store: storeModule.default,
    itemSlice: itemSliceModule.itemSlice,
    timersSlice: timersSliceModule.timersSlice,
    pouchAudit: pouchAuditModule,
    selectControllerItem: selectionModule!.selectControllerItem,
    updateSlides: itemSliceModule.updateSlides,
    updateBoxes: itemSliceModule.updateBoxes,
    updateSlideVideoBackgroundLoop: itemSliceModule.updateSlideVideoBackgroundLoop,
    updateSlideVideoBackgroundSendMode: itemSliceModule.updateSlideVideoBackgroundSendMode,
    db,
    recoveryStore,
    recoveryStorage,
    globalFireDbInfo,
    postMessage,
    setGlobalDb: (next: unknown) => { activeDatabase = next; },
    songPersistence: songPersistenceModule,
    deferredMutations,
    contentReplicationActivity,
    songV2DocumentsChanged: storeModule.songV2DocumentsChanged,
  };
};

describe("v2 remote refresh and pending-input boundaries", () => {
  const structuredClone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
  function setup(
    recoveryStore?: Map<string, any>,
    options: {
      useRealRecoveryStorage?: boolean;
      source?: any;
      seedDocuments?: Map<string, any>;
      sharedDocuments?: Map<string, any>;
      database?: PouchDB.Database;
      baseline?: any;
    } = {},
  ) {
    const env = loadStoreWithItemPersistence(
      recoveryStore,
      options.useRealRecoveryStorage,
      options.database,
    );
    const source = options.source ?? createSongDoc({ arrangements: [{ id: "a", name: "Master", formattedLyrics: [], songOrder: [],
      slides: ["A", "B"].map(id => ({ id, name: `Verse 1${id}`, type: "Verse", boxes: [{ id: `${id}-box`, words: id, width: 100, height: 100 }] })),
    }] });
    const physical: SongV2Documents = env.songPersistence.serializeSongToV2Documents(source);
    const docs = options.sharedDocuments ?? (options.seedDocuments
      ? new Map([...options.seedDocuments.entries()].map(([id, document]) => [id, structuredClone(document)]))
      : new Map<string, any>([physical.root, ...physical.arrangements, ...physical.slides].map(doc => [doc._id, { ...doc, _rev: "1-base" }])));
    if (!options.database) {
      env.db.get.mockImplementation(async id => {
        const doc = docs.get(id);
        if (!doc) throw Object.assign(new Error("missing"), { status: 404 });
        return structuredClone(doc);
      });
      mockV2AllDocs(env.db, docs);
      env.db.put.mockImplementation(async next => {
        const old = docs.get(next._id);
        if (old && old._rev !== next._rev) throw Object.assign(new Error("conflict"), { status: 409 });
        const rev = `${Number(old?._rev.split("-")[0] ?? 0) + 1}-saved`;
        docs.set(next._id, structuredClone({ ...next, _rev: rev }));
        return { ok: true, id: next._id, rev };
      });
    }
    const baseline = options.baseline ?? env.songPersistence.hydrateSongFromV2Documents(docs.get(physical.root._id), physical.arrangements.map(doc => docs.get(doc._id)), physical.slides.map(doc => docs.get(doc._id)), true);
    env.store.dispatch(env.itemSlice.actions.setActiveItem(baseline));
    const edit = (words: string) => {
      const slides = structuredClone(env.store.getState().undoable.present.item.arrangements[0].slides);
      slides[0].boxes[0].words = words;
      env.store.dispatch(env.itemSlice.actions._updateSlides(slides));
    };
    const editSong = (name: string, words: string) => {
      env.store.dispatch(env.itemSlice.actions._setName(name));
      edit(words);
    };
    return { ...env, docs, physical, baseline, edit, editSong };
  }
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("refreshes a structurally valid winning song without inspecting or retiring historical leaves", async () => {
    const env = setup();
    const arrangement = env.docs.get(env.physical.arrangements[0]._id);
    env.docs.set(arrangement._id, { ...arrangement, _conflicts: ["2-retained-leaf"] });

    env.store.dispatch(env.songV2DocumentsChanged([{ songId: "song-1", libraryChanged: false, database: env.db as never }]));
    await jest.advanceTimersByTimeAsync(50);
    await flushListenerEffects();

    const active = env.store.getState().undoable.present.item;
    expect(active._id).toBe("song-1");
    expect(active.arrangements[0].slides[0].boxes[0].words).toBe("A");
    expect(env.db.put).not.toHaveBeenCalled();
    expect(env.db.remove).not.toHaveBeenCalled();
    expect(env.db.get.mock.calls.some(([, options]) => options?.rev || options?.conflicts)).toBe(false);
    expect(env.docs.get(arrangement._id)._conflicts).toEqual(["2-retained-leaf"]);
  });
  it("autosaves resumed edits through the restored account owner after conflict resolution", async () => {
    const env = setup();
    const owner: ItemContentOwner = {
      scopeId: "user-a:church-a:db-a",
      databaseKey: "db-a",
      churchId: "",
      accountId: "user-a",
    };
    env.deferredMutations.setActiveContentDatabase(owner, env.db as never);
    env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...env.baseline, contentOwner: owner }));
    const unrelatedDb = {
      name: "unrelated-account-db",
      get: jest.fn((...args: any[]) => env.db.get(...args)),
      put: jest.fn(),
      allDocs: jest.fn((...args: any[]) => env.db.allDocs(...args)),
    };
    env.setGlobalDb(unrelatedDb);

    env.edit("Resumed edit after resolution");
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(env.db.put).toHaveBeenCalled();
    expect(env.docs.get(env.physical.slides[0]._id).boxes[0].words).toBe("Resumed edit after resolution");
    expect(unrelatedDb.put).not.toHaveBeenCalled();
    expect(env.store.getState().undoable.present.item.contentOwner).toEqual(owner);
  });

  it("retries a pending V2 save without waiting for another replication event", async () => {
    const env = setup();
    const owner: ItemContentOwner = {
      scopeId: "user-a:church-a:db-a", databaseKey: "db-a", churchId: "church-a", accountId: "user-a",
    };
    env.globalFireDbInfo.churchId = owner.churchId;
    const session = env.contentReplicationActivity.beginContentDatabaseSession(env.db.name);
    env.deferredMutations.setActiveContentDatabase(owner, env.db as never);
    session.markInitialReplicationComplete();
    env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...env.baseline, contentOwner: owner }));
    env.recoveryStorage.putSongV2AutosaveRecovery.mockRejectedValueOnce(new Error("IndexedDB temporarily blocked"));

    env.editSong("Retry title", "Retry lyrics");
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(env.db.put).not.toHaveBeenCalled();
    expect(env.recoveryStore.size).toBe(0);
    expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(true);

    await jest.advanceTimersByTimeAsync(500);
    await flushListenerEffects();
    expect(env.docs.get(env.physical.root._id).name).toBe("Retry title");
    expect(env.docs.get(env.physical.slides[0]._id).boxes[0].words).toBe("Retry lyrics");
    expect(env.recoveryStore.size).toBe(0);
    expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(false);

    session.release();
    env.deferredMutations.setActiveContentDatabase(null);
  });

  it("keeps the draft visibly pending and stops after bounded checkpoint retries", async () => {
    const env = setup();
    const owner: ItemContentOwner = {
      scopeId: "user-a:church-a:db-a", databaseKey: "db-a", churchId: "church-a", accountId: "user-a",
    };
    env.globalFireDbInfo.churchId = owner.churchId;
    const session = env.contentReplicationActivity.beginContentDatabaseSession(env.db.name);
    env.deferredMutations.setActiveContentDatabase(owner, env.db as never);
    session.markInitialReplicationComplete();
    env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...env.baseline, contentOwner: owner }));
    env.recoveryStorage.putSongV2AutosaveRecovery.mockRejectedValue(new Error("IndexedDB remains unavailable"));
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);

    env.editSong("Pending title", "Pending lyrics");
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    for (const delay of [500, 1_000, 2_000, 4_000, 8_000]) {
      await jest.advanceTimersByTimeAsync(delay);
      await flushListenerEffects();
    }

    const { selectAnyAutosavePending } = require("./autosaveIndicatorSlice");
    expect(env.recoveryStorage.putSongV2AutosaveRecovery).toHaveBeenCalledTimes(6);
    expect(env.db.put).not.toHaveBeenCalled();
    expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(true);
    expect(selectAnyAutosavePending(env.store.getState())).toBe(true);

    errorSpy.mockRestore();
    session.release();
    env.deferredMutations.setActiveContentDatabase(null);
  });

  it("keeps the draft and recovery record when durable Use Their Changes discard fails", async () => {
    const recoveryStore = new Map<string, any>();
    const env = setup(recoveryStore);
    const owner: ItemContentOwner = {
      scopeId: "user-a:church-a:db-a", databaseKey: "db-a", churchId: "church-a", accountId: "user-a",
    };
    env.globalFireDbInfo.churchId = owner.churchId;
    const desired = {
      ...env.baseline,
      contentOwner: owner,
      name: "Rejected local title",
    };
    const record = {
      id: env.recoveryStorage.createSongV2AutosaveRecoveryId(owner, desired._id),
      owner,
      itemId: desired._id,
      desired,
      baseline: env.baseline,
      mutationVersion: 1,
      status: "needs-review",
    };
    recoveryStore.set(record.id, record);
    const session = env.contentReplicationActivity.beginContentDatabaseSession(env.db.name);
    env.deferredMutations.setActiveContentDatabase(owner, env.db as never);
    env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...env.baseline, contentOwner: owner }));
    session.markInitialReplicationComplete();
    for (let attempt = 0; attempt < 100 &&
      env.store.getState().undoable.present.item.name !== desired.name; attempt += 1) {
      await flushListenerEffects();
    }
    const remoteItem = {
      ...env.baseline,
      name: "Remote title",
    };
    env.docs.set(env.physical.root._id, {
      ...env.docs.get(env.physical.root._id),
      name: remoteItem.name,
    });
    env.store.dispatch(env.itemSlice.actions.bufferRemoteItemUpdate(remoteItem));
    env.store.dispatch(env.itemSlice.actions.setRemoteUpdateReason("song-content-conflict"));
    env.recoveryStorage.markSongV2AutosaveRecoveryDiscarded.mockRejectedValueOnce(
      new Error("IndexedDB transaction aborted"),
    );

    await env.store.dispatch(env.itemSlice.actions.applyPendingRemoteItem());

    expect(env.store.getState().undoable.present.item.name).toBe(desired.name);
    expect(env.store.getState().undoable.present.item.pendingRemoteItem.name).toBe("Remote title");
    expect(env.store.getState().undoable.present.item.remoteUpdateReason).toBe("song-recovery-discard-failed");
    expect(recoveryStore.get(record.id).status).toBe("needs-review");
    expect(env.db.put).not.toHaveBeenCalled();

    await env.store.dispatch(env.itemSlice.actions.applyPendingRemoteItem());
    expect(env.store.getState().undoable.present.item.name).toBe("Remote title");
    expect(recoveryStore.get(record.id)).toEqual({
      id: record.id,
      owner,
      itemId: record.itemId,
      status: "discarded",
    });

    session.release();
    env.deferredMutations.setActiveContentDatabase(null);
  });

  it("keeps a remote choice pending when authoritative snapshot verification fails", async () => {
    const recoveryStore = new Map<string, any>();
    const env = setup(recoveryStore);
    const owner: ItemContentOwner = {
      scopeId: "user-a:church-a:db-a", databaseKey: "db-a", churchId: "church-a", accountId: "user-a",
    };
    env.globalFireDbInfo.churchId = owner.churchId;
    const desired = { ...env.baseline, contentOwner: owner, name: "Rejected local title" };
    const record = {
      id: env.recoveryStorage.createSongV2AutosaveRecoveryId(owner, desired._id),
      owner,
      itemId: desired._id,
      desired,
      baseline: env.baseline,
      mutationVersion: 1,
      status: "needs-review",
    };
    recoveryStore.set(record.id, record);
    const session = env.contentReplicationActivity.beginContentDatabaseSession(env.db.name);
    env.deferredMutations.setActiveContentDatabase(owner, env.db as never);
    env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...env.baseline, contentOwner: owner }));
    session.markInitialReplicationComplete();
    for (let attempt = 0; attempt < 100 &&
      env.store.getState().undoable.present.item.name !== desired.name; attempt += 1) {
      await flushListenerEffects();
    }

    const remoteItem = { ...env.baseline, name: "Remote title" };
    env.docs.set(env.physical.root._id, {
      ...env.docs.get(env.physical.root._id),
      name: remoteItem.name,
    });
    env.store.dispatch(env.itemSlice.actions.bufferRemoteItemUpdate(remoteItem));
    env.store.dispatch(env.itemSlice.actions.setRemoteUpdateReason("song-content-conflict"));
    const snapshotReadError = new Error("PouchDB temporarily unavailable");
    const snapshotSpy = jest.spyOn(env.songPersistence, "loadSongV2Snapshot")
      .mockRejectedValueOnce(snapshotReadError);
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);

    await env.store.dispatch(env.itemSlice.actions.applyPendingRemoteItem());

    const current = env.store.getState().undoable.present.item;
    expect(current.name).toBe(desired.name);
    expect(current.pendingRemoteItem?.name).toBe("Remote title");
    expect(current.remoteUpdateReason).toBe("song-recovery-discard-failed");
    expect(recoveryStore.get(record.id).status).toBe("needs-review");
    expect(env.recoveryStorage.markSongV2AutosaveRecoveryDiscarded).not.toHaveBeenCalled();
    expect(env.db.put).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      "Could not verify the current song before applying the remote snapshot",
      snapshotReadError,
    );

    snapshotSpy.mockRestore();
    errorSpy.mockRestore();
    session.release();
    env.deferredMutations.setActiveContentDatabase(null);
  });

  it("preserves edits typed while Use Their Changes is waiting for durable discard", async () => {
    const recoveryStore = new Map<string, any>();
    const env = setup(recoveryStore);
    const owner: ItemContentOwner = {
      scopeId: "user-a:church-a:db-a", databaseKey: "db-a", churchId: "church-a", accountId: "user-a",
    };
    env.globalFireDbInfo.churchId = owner.churchId;
    const desired = { ...env.baseline, contentOwner: owner, name: "Local title" };
    const record = {
      id: env.recoveryStorage.createSongV2AutosaveRecoveryId(owner, desired._id),
      owner,
      itemId: desired._id,
      desired,
      baseline: env.baseline,
      mutationVersion: 1,
      status: "needs-review",
    };
    recoveryStore.set(record.id, record);
    const session = env.contentReplicationActivity.beginContentDatabaseSession(env.db.name);
    env.deferredMutations.setActiveContentDatabase(owner, env.db as never);
    env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...env.baseline, contentOwner: owner }));
    session.markInitialReplicationComplete();
    for (let attempt = 0; attempt < 100 &&
      env.store.getState().undoable.present.item.name !== desired.name; attempt += 1) {
      await flushListenerEffects();
    }
    const remoteItem = structuredClone(env.baseline);
    remoteItem.arrangements[0].slides[1].boxes[0].words = "Remote slide B";
    const remoteDocuments = env.songPersistence.serializeSongToV2Documents(remoteItem) as SongV2Documents;
    const remoteSlideB = remoteDocuments.slides.find(slide => slide.id === "B");
    expect(remoteSlideB).toBeDefined();
    env.docs.set(remoteSlideB!._id, {
      ...remoteSlideB,
      _rev: env.docs.get(remoteSlideB!._id)._rev,
    });
    env.store.dispatch(env.itemSlice.actions.bufferRemoteItemUpdate(remoteItem));
    env.store.dispatch(env.itemSlice.actions.setRemoteUpdateReason("song-content-conflict"));

    let discardStarted!: () => void;
    let finishDiscard!: () => void;
    const started = new Promise<void>(resolve => { discardStarted = resolve; });
    const gate = new Promise<void>(resolve => { finishDiscard = resolve; });
    env.recoveryStorage.markSongV2AutosaveRecoveryDiscarded.mockImplementationOnce(async (id: string, discardOwner: ItemContentOwner) => {
      discardStarted();
      await gate;
      const current = recoveryStore.get(id);
      if (current && current.owner.accountId === discardOwner.accountId) {
        recoveryStore.set(id, { id, owner: current.owner, itemId: current.itemId, status: "discarded" });
      }
    });

    const apply = env.store.dispatch(env.itemSlice.actions.applyPendingRemoteItem());
    await started;
    env.edit("Typed while discarding");
    finishDiscard();
    await apply;
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    const current = env.store.getState().undoable.present.item;
    expect(current.name).toBe("Local title");
    expect(current.arrangements[0].slides[0].boxes[0].words).toBe("Typed while discarding");
    expect(current.hasRemoteUpdate).toBe(true);
    expect(env.docs.get(env.physical.root._id).name).toBe("Local title");
    expect(env.docs.get(env.physical.slides[0]._id).boxes[0].words).toBe("Typed while discarding");
    expect(env.docs.get(env.physical.slides[1]._id).boxes[0].words).toBe("Remote slide B");
    expect(recoveryStore.get(record.id).status).toBe("discarded");

    session.release();
    env.deferredMutations.setActiveContentDatabase(null);
  });

  it("adopts the current PouchDB snapshot after a remote title conflicts with a partial save", async () => {
    jest.useRealTimers();
    const songId = `store-v2-remote-choice-${Date.now()}-${Math.random()}`;
    const localDb = new PouchDB(`${songId}-local`, { adapter: "idb" });
    const remoteDb = new PouchDB(`${songId}-remote`, { adapter: "idb" });
    const source = createSongDoc({
      _id: songId,
      arrangements: [{
        id: "a", name: "Master", formattedLyrics: [], songOrder: [],
        slides: ["A", "B"].map(id => ({
          id, name: `Verse ${id}`, type: "Verse",
          boxes: [{ id: `${id}-box`, words: id, width: 100, height: 100 }],
        })),
      }],
    }) as Parameters<typeof createSongV2>[1];
    let releaseFirstWrite!: () => void;
    const firstWriteGate = new Promise<void>(resolve => { releaseFirstWrite = resolve; });
    let firstWriteCommitted!: () => void;
    const firstWrite = new Promise<void>(resolve => { firstWriteCommitted = resolve; });
    let env: ReturnType<typeof setup> | undefined;
    let session: { release: () => void } | undefined;
    let applyingRemote: Promise<unknown> | undefined;
    let put: jest.SpyInstance | undefined;
    let consoleErrorSpy: jest.SpyInstance | undefined;

    try {
      consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
      await createSongV2(localDb, source);
      await localDb.replicate.to(remoteDb);
      const baseline = (await loadSongV2Snapshot(localDb, songId)).hydrated;
      const startingRootRevision = baseline._rev;
      env = setup(undefined, {
        useRealRecoveryStorage: true,
        source,
        database: localDb,
        baseline,
      });
      await env.recoveryStorage.clearSongV2AutosaveRecoveriesForTests();
      const owner: ItemContentOwner = {
        scopeId: "user-a:church-a:db-a", databaseKey: "db-a", churchId: "church-a", accountId: "user-a",
      };
      env.globalFireDbInfo.churchId = owner.churchId;
      const contentSession = env.contentReplicationActivity.beginContentDatabaseSession(localDb.name);
      session = contentSession;
      env.deferredMutations.setActiveContentDatabase(owner, localDb as never);
      contentSession.markInitialReplicationComplete();
      env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...baseline, contentOwner: owner }));
      env.store.dispatch(env.itemSlice.actions.setIsLyricsEditorOpen(true));

      const originalPut = localDb.put.bind(localDb);
      put = jest.spyOn(localDb, "put").mockImplementation(async document => {
        const result = await originalPut(document);
        if (document._id === `song-v2:slide:${songId}:a:A`) {
          firstWriteCommitted();
          await firstWriteGate;
        }
        return result;
      });

      env.editSong("Local title", "Local lyrics");
      await firstWrite;
      const partial = await loadSongV2Snapshot(localDb, songId);
      expect(partial.hydrated.name).toBe(baseline.name);
      expect(partial.hydrated.arrangements[0].slides[0].boxes[0].words).toBe("Local lyrics");
      const partialSlideA = partial.slides.find(slide => slide.id === "A");
      const remoteSlideA = (await loadSongV2Snapshot(remoteDb, songId)).slides.find(slide => slide.id === "A");
      expect(partialSlideA?.boxes[0].words).toBe("Local lyrics");
      expect(remoteSlideA?.boxes[0].words).toBe("A");

      const remoteBaseline = await loadSongV2Snapshot(remoteDb, songId);
      const remoteEdit = structuredClone(remoteBaseline.hydrated);
      remoteEdit.name = "Remote title";
      await env.songPersistence.saveSong(
        remoteDb,
        remoteEdit,
        remoteBaseline.hydrated,
        undefined,
        remoteBaseline,
      );
      const remoteSaved = await loadSongV2Snapshot(remoteDb, songId);
      expect(remoteSaved.root._rev).not.toBe(startingRootRevision);
      await remoteDb.replicate.to(localDb);

      const replicated = await loadSongV2Snapshot(localDb, songId);
      expect(replicated.root._rev).toBe(remoteSaved.root._rev);
      expect(replicated.hydrated.name).toBe("Remote title");
      expect(replicated.hydrated.arrangements[0].slides[0].boxes[0].words).toBe("Local lyrics");
      expect(env.store.getState().undoable.present.item.pendingRemoteItem).toBeNull();

      env.store.dispatch(env.songV2DocumentsChanged([{
        songId,
        libraryChanged: false,
        database: localDb as never,
        owner,
        sessionToken: contentSession.token,
      }]));
      await new Promise(resolve => setTimeout(resolve, 70));
      await flushListenerEffects();

      const buffered = env.store.getState().undoable.present.item;
      expect(buffered.hasRemoteUpdate).toBe(true);
      expect(buffered.pendingRemoteItem?.name).toBe("Remote title");
      expect(buffered.pendingRemoteItem?.arrangements[0].slides[0].boxes[0].words).toBe("Local lyrics");
      expect(buffered.isLyricsEditorOpen).toBe(true);
      const remoteDecision = env.store.dispatch(env.itemSlice.actions.applyPendingRemoteItem());
      applyingRemote = remoteDecision;
      let remoteDecisionSettled = false;
      void remoteDecision.then(
        () => { remoteDecisionSettled = true; },
        () => { remoteDecisionSettled = true; },
      );
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(remoteDecisionSettled).toBe(false);
      releaseFirstWrite();
      await remoteDecision;

      const physical = await loadSongV2Snapshot(localDb, songId);
      const editor = env.store.getState().undoable.present.item;
      expect(put?.mock.calls.map(([document]) => document._id)).toContain(physical.root._id);
      expect(physical.hydrated.name).toBe("Remote title");
      expect(physical.hydrated.arrangements[0].slides[0].boxes[0].words).toBe("Local lyrics");
      expect(editor.name).toBe(physical.hydrated.name);
      expect(editor.arrangements[0].slides[0].boxes[0].words).toBe(physical.hydrated.arrangements[0].slides[0].boxes[0].words);
      expect(editor.baseItem?._rev).toBe(physical.root._rev);
      expect(editor.hasPendingUpdate).toBe(false);
      expect(editor.hasRemoteUpdate).toBe(false);
      expect(editor.pendingRemoteItem).toBeNull();
      expect(editor.remoteUpdateReason).toBeNull();
      expect(await env.recoveryStorage.listSongV2AutosaveRecoveries(owner)).toEqual([expect.objectContaining({ status: "discarded" })]);
      expect(physical.root._rev).toBe(remoteSaved.root._rev);
      expect(physical.root._rev).not.toBe(startingRootRevision);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        "Could not save active song draft",
        expect.objectContaining({ name: "SongV2ConcurrentEditError" }),
      );
    } finally {
      releaseFirstWrite();
      await applyingRemote?.catch(() => undefined);
      if (put) put.mockRestore();
      consoleErrorSpy?.mockRestore();
      if (session) {
        session.release();
        env?.deferredMutations.setActiveContentDatabase(null);
      }
      await env?.recoveryStorage.clearSongV2AutosaveRecoveriesForTests();
      await Promise.all([localDb.destroy(), remoteDb.destroy()]);
    }
  });

  it("does not leave a stale remote slide snapshot after an in-flight local save succeeds", async () => {
    jest.useRealTimers();
    const songId = `store-v2-remote-slide-choice-${Date.now()}-${Math.random()}`;
    const localDb = new PouchDB(`${songId}-local`, { adapter: "idb" });
    const remoteDb = new PouchDB(`${songId}-remote`, { adapter: "idb" });
    const source = createSongDoc({
      _id: songId,
      arrangements: [{
        id: "a", name: "Master", formattedLyrics: [], songOrder: [],
        slides: ["A", "B"].map(id => ({
          id, name: `Verse ${id}`, type: "Verse",
          boxes: [{ id: `${id}-box`, words: id, width: 100, height: 100 }],
        })),
      }],
    }) as Parameters<typeof createSongV2>[1];
    let releaseFirstWrite!: () => void;
    const firstWriteGate = new Promise<void>(resolve => { releaseFirstWrite = resolve; });
    let firstWriteCommitted!: () => void;
    const firstWrite = new Promise<void>(resolve => { firstWriteCommitted = resolve; });
    let env: ReturnType<typeof setup> | undefined;
    let session: { release: () => void } | undefined;
    let applyingRemote: Promise<unknown> | undefined;
    let put: jest.SpyInstance | undefined;

    try {
      await createSongV2(localDb, source);
      await localDb.replicate.to(remoteDb);
      const baseline = (await loadSongV2Snapshot(localDb, songId)).hydrated;
      env = setup(undefined, {
        useRealRecoveryStorage: true,
        source,
        database: localDb,
        baseline,
      });
      await env.recoveryStorage.clearSongV2AutosaveRecoveriesForTests();
      const owner: ItemContentOwner = {
        scopeId: "user-a:church-a:db-a", databaseKey: "db-a", churchId: "church-a", accountId: "user-a",
      };
      env.globalFireDbInfo.churchId = owner.churchId;
      const contentSession = env.contentReplicationActivity.beginContentDatabaseSession(localDb.name);
      session = contentSession;
      env.deferredMutations.setActiveContentDatabase(owner, localDb as never);
      contentSession.markInitialReplicationComplete();
      env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...baseline, contentOwner: owner }));
      env.store.dispatch(env.itemSlice.actions.setIsLyricsEditorOpen(true));

      const originalPut = localDb.put.bind(localDb);
      put = jest.spyOn(localDb, "put").mockImplementation(async document => {
        const result = await originalPut(document);
        if (document._id === `song-v2:slide:${songId}:a:A`) {
          firstWriteCommitted();
          await firstWriteGate;
        }
        return result;
      });

      env.editSong("Local title", "Local lyrics");
      await firstWrite;
      const remoteBaseline = await loadSongV2Snapshot(remoteDb, songId);
      const remoteEdit = structuredClone(remoteBaseline.hydrated);
      remoteEdit.arrangements[0].slides[1].boxes[0].words = "Remote slide B";
      await env.songPersistence.saveSong(
        remoteDb,
        remoteEdit,
        remoteBaseline.hydrated,
        undefined,
        remoteBaseline,
      );
      const remoteSaved = await loadSongV2Snapshot(remoteDb, songId);
      expect(remoteSaved.root._rev).toBe(baseline._rev);
      await remoteDb.replicate.to(localDb);

      const replicated = await loadSongV2Snapshot(localDb, songId);
      expect(replicated.hydrated.name).toBe(baseline.name);
      expect(replicated.hydrated.arrangements[0].slides[0].boxes[0].words).toBe("Local lyrics");
      expect(replicated.hydrated.arrangements[0].slides[1].boxes[0].words).toBe("Remote slide B");
      env.store.dispatch(env.songV2DocumentsChanged([{
        songId,
        libraryChanged: false,
        database: localDb as never,
        owner,
        sessionToken: contentSession.token,
      }]));
      await new Promise(resolve => setTimeout(resolve, 70));
      await flushListenerEffects();

      const buffered = env.store.getState().undoable.present.item;
      expect(buffered.hasRemoteUpdate).toBe(true);
      expect(buffered.pendingRemoteItem?.arrangements[0].slides[1].boxes[0].words).toBe("Remote slide B");
      const remoteDecision = env.store.dispatch(env.itemSlice.actions.applyPendingRemoteItem());
      applyingRemote = remoteDecision;
      releaseFirstWrite();
      await remoteDecision;

      const physical = await loadSongV2Snapshot(localDb, songId);
      expect(put?.mock.calls.map(([document]) => document._id)).toContain(physical.root._id);
      expect(physical.hydrated.name).toBe("Local title");
      expect(physical.hydrated.arrangements[0].slides[0].boxes[0].words).toBe("Local lyrics");
      expect(physical.hydrated.arrangements[0].slides[1].boxes[0].words).toBe("Remote slide B");

      const refreshedEditor = env.store.getState().undoable.present.item;
      expect(refreshedEditor.hasRemoteUpdate).toBe(true);
      expect(refreshedEditor.pendingRemoteItem?.name).toBe(physical.hydrated.name);
      expect(refreshedEditor.pendingRemoteItem?.arrangements[0].slides[0].boxes[0].words)
        .toBe(physical.hydrated.arrangements[0].slides[0].boxes[0].words);
      expect(refreshedEditor.pendingRemoteItem?.arrangements[0].slides[1].boxes[0].words)
        .toBe(physical.hydrated.arrangements[0].slides[1].boxes[0].words);

      const refreshedRemoteDecision = env.store.dispatch(env.itemSlice.actions.applyPendingRemoteItem());
      if (refreshedRemoteDecision instanceof Promise) applyingRemote = refreshedRemoteDecision;
      await refreshedRemoteDecision;
      const editor = env.store.getState().undoable.present.item;
      expect(editor.name).toBe(physical.hydrated.name);
      expect(editor.arrangements[0].slides[0].boxes[0].words).toBe(physical.hydrated.arrangements[0].slides[0].boxes[0].words);
      expect(editor.arrangements[0].slides[1].boxes[0].words).toBe(physical.hydrated.arrangements[0].slides[1].boxes[0].words);
      expect(editor.baseItem?._rev).toBe(physical.root._rev);
      expect(editor.hasPendingUpdate).toBe(false);
      expect(editor.hasRemoteUpdate).toBe(false);
      expect(editor.pendingRemoteItem).toBeNull();
      expect(await env.recoveryStorage.listSongV2AutosaveRecoveries(owner)).toEqual([]);
    } finally {
      releaseFirstWrite();
      await applyingRemote?.catch(() => undefined);
      if (put) put.mockRestore();
      if (session) {
        session.release();
        env?.deferredMutations.setActiveContentDatabase(null);
      }
      await env?.recoveryStorage.clearSongV2AutosaveRecoveriesForTests();
      await Promise.all([localDb.destroy(), remoteDb.destroy()]);
    }
  });

  it("detects an optional slide field added while a remote choice is being verified", async () => {
    jest.useRealTimers();
    const songId = `store-v2-remote-optional-slide-field-${Date.now()}-${Math.random()}`;
    const localDb = new PouchDB(`${songId}-local`, { adapter: "idb" });
    const remoteDb = new PouchDB(`${songId}-remote`, { adapter: "idb" });
    const source = createSongDoc({
      _id: songId,
      arrangements: [{
        id: "a", name: "Master", formattedLyrics: [], songOrder: [],
        slides: ["A", "B"].map(id => ({
          id, name: `Verse ${id}`, type: "Verse",
          boxes: [{ id: `${id}-box`, words: id, width: 100, height: 100 }],
        })),
      }],
    }) as Parameters<typeof createSongV2>[1];
    let releaseFirstWrite!: () => void;
    const firstWriteGate = new Promise<void>(resolve => { releaseFirstWrite = resolve; });
    let firstWriteCommitted!: () => void;
    const firstWrite = new Promise<void>(resolve => { firstWriteCommitted = resolve; });
    let releaseSnapshotRead!: () => void;
    const snapshotReadGate = new Promise<void>(resolve => { releaseSnapshotRead = resolve; });
    let verificationReadStarted!: () => void;
    const verificationRead = new Promise<void>(resolve => { verificationReadStarted = resolve; });
    let env: ReturnType<typeof setup> | undefined;
    let session: { release: () => void } | undefined;
    let put: jest.SpyInstance | undefined;
    let snapshotSpy: jest.SpyInstance<
      ReturnType<typeof loadSongV2Snapshot>,
      Parameters<typeof loadSongV2Snapshot>
    > | undefined;
    let unsubscribe: (() => void) | undefined;
    let applyingRemote: Promise<unknown> | undefined;

    try {
      await createSongV2(localDb, source);
      await localDb.replicate.to(remoteDb);
      const baseline = (await loadSongV2Snapshot(localDb, songId)).hydrated;
      env = setup(undefined, {
        useRealRecoveryStorage: true,
        source,
        database: localDb,
        baseline,
      });
      await env.recoveryStorage.clearSongV2AutosaveRecoveriesForTests();
      const owner: ItemContentOwner = {
        scopeId: "user-a:church-a:db-a", databaseKey: "db-a", churchId: "church-a", accountId: "user-a",
      };
      env.globalFireDbInfo.churchId = owner.churchId;
      const contentSession = env.contentReplicationActivity.beginContentDatabaseSession(localDb.name);
      session = contentSession;
      env.deferredMutations.setActiveContentDatabase(owner, localDb as never);
      contentSession.markInitialReplicationComplete();
      env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...baseline, contentOwner: owner }));
      env.store.dispatch(env.itemSlice.actions.setIsLyricsEditorOpen(true));

      const originalPut = localDb.put.bind(localDb);
      put = jest.spyOn(localDb, "put").mockImplementation(async document => {
        const result = await originalPut(document);
        if (document._id === `song-v2:slide:${songId}:a:A`) {
          firstWriteCommitted();
          await firstWriteGate;
        }
        return result;
      });

      let pauseNextSnapshotRead = false;
      unsubscribe = env.store.subscribe(() => {
        const current = env!.store.getState().undoable.present.item;
        if (current.arrangements[0]?.slides[0]?.boxes[0]?.words === "Local slide A" &&
          !current.hasPendingUpdate && !current.pendingRemoteItem) {
          pauseNextSnapshotRead = true;
        }
      });
      const originalLoadSnapshot = env.songPersistence.loadSongV2Snapshot.bind(env.songPersistence);
      snapshotSpy = jest.spyOn(env.songPersistence, "loadSongV2Snapshot") as unknown as NonNullable<typeof snapshotSpy>;
      snapshotSpy.mockImplementation(
        async (database: PouchDB.Database, requestedSongId: string, includeConflicts?: boolean) => {
          if (pauseNextSnapshotRead && requestedSongId === songId) {
            pauseNextSnapshotRead = false;
            verificationReadStarted();
            await snapshotReadGate;
          }
          return originalLoadSnapshot(database, requestedSongId, includeConflicts);
        },
      );

      env.edit("Local slide A");
      await firstWrite;
      const remoteBaseline = await loadSongV2Snapshot(remoteDb, songId);
      const firstRemoteEdit = structuredClone(remoteBaseline.hydrated);
      firstRemoteEdit.arrangements[0].slides[1].boxes[0].words = "Remote slide B";
      await env.songPersistence.saveSong(
        remoteDb,
        firstRemoteEdit,
        remoteBaseline.hydrated,
        undefined,
        remoteBaseline,
      );
      const firstRemoteSave = await loadSongV2Snapshot(remoteDb, songId);
      expect(firstRemoteSave.root._rev).toBe(baseline._rev);
      await remoteDb.replicate.to(localDb);
      env.store.dispatch(env.songV2DocumentsChanged([{
        songId,
        libraryChanged: false,
        database: localDb as never,
        owner,
        sessionToken: contentSession.token,
      }]));
      await new Promise(resolve => setTimeout(resolve, 70));
      await flushListenerEffects();

      const offeredItem = env.store.getState().undoable.present.item.pendingRemoteItem;
      expect(offeredItem?.arrangements[0].slides[1].boxes[0].words).toBe("Remote slide B");
      expect(offeredItem?.arrangements[0].slides[1].mediaSource).toBeUndefined();
      const remoteDecision = env.store.dispatch(env.itemSlice.actions.applyPendingRemoteItem());
      applyingRemote = remoteDecision;
      let remoteDecisionSettled = false;
      void remoteDecision.then(
        () => { remoteDecisionSettled = true; },
        () => { remoteDecisionSettled = true; },
      );

      releaseFirstWrite();
      await verificationRead;
      expect(remoteDecisionSettled).toBe(false);

      // Keep the Redux offer at the earlier revision while the physical child
      // update arrives during the authoritative reread.
      const latestRemoteBaseline = await loadSongV2Snapshot(remoteDb, songId);
      const latestRemoteEdit = structuredClone(latestRemoteBaseline.hydrated);
      latestRemoteEdit.arrangements[0].slides[1].mediaSource = {
        kind: "local-video-input",
        sourceId: "camera-1",
        label: "Camera 1",
      };
      await env.songPersistence.saveSong(
        remoteDb,
        latestRemoteEdit,
        latestRemoteBaseline.hydrated,
        undefined,
        latestRemoteBaseline,
      );
      const latestRemoteSave = await loadSongV2Snapshot(remoteDb, songId);
      expect(latestRemoteSave.root._rev).toBe(baseline._rev);
      expect(latestRemoteSave.hydrated.arrangements[0].slides[1].mediaSource)
        .toEqual(latestRemoteEdit.arrangements[0].slides[1].mediaSource);
      await remoteDb.replicate.to(localDb);
      releaseSnapshotRead();
      await remoteDecision;

      const physical = await loadSongV2Snapshot(localDb, songId);
      expect(physical.root._rev).toBe(baseline._rev);
      expect(physical.hydrated.arrangements[0].slides[0].boxes[0].words).toBe("Local slide A");
      expect(physical.hydrated.arrangements[0].slides[1].boxes[0].words).toBe("Remote slide B");
      expect(physical.hydrated.arrangements[0].slides[1].mediaSource)
        .toEqual(latestRemoteEdit.arrangements[0].slides[1].mediaSource);

      const refreshedEditor = env.store.getState().undoable.present.item;
      expect(refreshedEditor.hasRemoteUpdate).toBe(true);
      expect(refreshedEditor.pendingRemoteItem?.arrangements[0].slides[1].mediaSource)
        .toEqual(physical.hydrated.arrangements[0].slides[1].mediaSource);

      const refreshedDecision = env.store.dispatch(env.itemSlice.actions.applyPendingRemoteItem());
      if (refreshedDecision instanceof Promise) applyingRemote = refreshedDecision;
      await refreshedDecision;
      const editor = env.store.getState().undoable.present.item;
      expect(editor.arrangements[0].slides[1].mediaSource)
        .toEqual(physical.hydrated.arrangements[0].slides[1].mediaSource);
      expect(editor.hasRemoteUpdate).toBe(false);
      expect(editor.pendingRemoteItem).toBeNull();
      expect(await env.recoveryStorage.listSongV2AutosaveRecoveries(owner)).toEqual([]);
    } finally {
      releaseFirstWrite();
      releaseSnapshotRead();
      await applyingRemote?.catch(() => undefined);
      unsubscribe?.();
      snapshotSpy?.mockRestore();
      put?.mockRestore();
      if (session) {
        session.release();
        env?.deferredMutations.setActiveContentDatabase(null);
      }
      await env?.recoveryStorage.clearSongV2AutosaveRecoveriesForTests();
      await Promise.all([localDb.destroy(), remoteDb.destroy()]);
    }
  });

  it("ignores unrelated slides, coalesces active notifications, and uses only scoped reads", async () => {
    const env = setup();
    env.store.dispatch(env.songV2DocumentsChanged([{ songId: "unrelated", libraryChanged: false }]));
    await jest.advanceTimersByTimeAsync(50);
    expect(env.db.get).not.toHaveBeenCalled();
    expect(env.db.allDocs).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) env.store.dispatch(env.songV2DocumentsChanged([{ songId: "song-1", libraryChanged: false }]));
    await jest.advanceTimersByTimeAsync(50);
    expect(env.db.get).toHaveBeenCalledTimes(1);
    expect(env.db.allDocs).toHaveBeenCalledTimes(2);
    expect(env.db.allDocs.mock.calls.every(([options]) => Array.isArray(options.keys))).toBe(true);
  });

  it("flushes accepted input during its 200ms debounce before buffering a remote update", async () => {
    const env = setup();
    const owner = env.deferredMutations.getItemMutationOwner(env.store.getState().undoable.present.item);
    env.store.dispatch(env.itemSlice.actions.setHasPendingUpdate(true));
    env.deferredMutations.scheduleOwnedItemMutation(owner!, 200, () => env.edit("typed B"));
    env.store.dispatch(env.itemSlice.actions.bufferRemoteItemUpdate({ ...env.baseline, name: "remote" }));
    expect(env.store.getState().undoable.present.item.arrangements[0].slides[0].boxes[0].words).toBe("typed B");
    expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(true);
    await jest.advanceTimersByTimeAsync(1700);
    expect(env.docs.get(env.physical.slides[0]._id).boxes[0].words).toBe("typed B");
  });

  it("saves a root edit while historical child leaves remain untouched", async () => {
    const env = setup();
    const arrangement = env.docs.get(env.physical.arrangements[0]._id);
    env.docs.set(arrangement._id, { ...arrangement, _conflicts: ["2-retained-leaf"] });
    env.store.dispatch(env.itemSlice.actions._setName("Unreviewed edit"));
    await jest.advanceTimersByTimeAsync(1700);
    expect(env.store.getState().undoable.present.item.name).toBe("Unreviewed edit");
    expect(env.db.put).toHaveBeenCalledTimes(1);
    expect(env.db.put.mock.calls[0][0]).toMatchObject({
      _id: env.physical.root._id,
      name: "Unreviewed edit",
    });
    expect(env.docs.get(arrangement._id)._conflicts).toEqual(["2-retained-leaf"]);
  });

  it("flushes other owned pending mutations before a broad refresh decides the editor is clean", async () => {
    const env = setup();
    const owner = env.deferredMutations.getItemMutationOwner(env.store.getState().undoable.present.item);
    env.deferredMutations.scheduleOwnedItemMutation(owner!, 200, () => env.edit("accepted input"));
    const remoteB = env.docs.get(env.physical.slides[1]._id);
    env.docs.set(remoteB._id, { ...remoteB, _rev: "2-remote", boxes: [{ ...remoteB.boxes[0], words: "remote B" }] });
    env.store.dispatch({ type: "allDocs/updateAllSongDocs", payload: [env.songPersistence.songToLibraryProjection(env.baseline)] });
    await jest.advanceTimersByTimeAsync(0);
    expect(env.store.getState().undoable.present.item.arrangements[0].slides[0].boxes[0].words).toBe("accepted input");
    expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(true);
    await jest.advanceTimersByTimeAsync(1500);
    expect(env.docs.get(env.physical.slides[0]._id).boxes[0].words).toBe("accepted input");
    expect(env.docs.get(env.physical.slides[1]._id).boxes[0].words).toBe("remote B");
  });

  it("rechecks cleanliness when a stale automatic adoption runs after new input was accepted", async () => {
    const env = setup();
    env.store.dispatch(env.itemSlice.actions.bufferRemoteItemUpdate(env.baseline));
    env.store.dispatch(env.itemSlice.actions.setIsLyricsEditorOpen(true));
    env.store.dispatch(env.itemSlice.actions.applyPendingRemoteItem(true));
    expect(env.store.getState().undoable.present.item.hasRemoteUpdate).toBe(true);
    env.store.dispatch(env.itemSlice.actions.applyPendingRemoteItem(true, true));
    expect(env.store.getState().undoable.present.item.hasRemoteUpdate).toBe(false);
    env.store.dispatch(env.itemSlice.actions.setIsLyricsEditorOpen(false));
    env.store.dispatch(env.itemSlice.actions.bufferRemoteItemUpdate(env.baseline));
    const owner = env.deferredMutations.getItemMutationOwner(env.store.getState().undoable.present.item);
    env.deferredMutations.scheduleOwnedItemMutation(owner!, 200, () => env.edit("typed after clean render"));
    env.store.dispatch(env.itemSlice.actions.applyPendingRemoteItem(true));
    expect(env.store.getState().undoable.present.item.arrangements[0].slides[0].boxes[0].words).toBe("typed after clean render");
    expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(true);
    expect(env.store.getState().undoable.present.item.hasRemoteUpdate).toBe(true);
    await jest.advanceTimersByTimeAsync(1500);
    expect(env.docs.get(env.physical.slides[0]._id).boxes[0].words).toBe("typed after clean render");
  });

  it("does not acknowledge text typed during an in-flight save until that text is written", async () => {
    const env = setup();
    const originalPut = env.db.put.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    env.db.put.mockImplementationOnce(async next => { await gate; return originalPut(next); });
    env.edit("first");
    await jest.advanceTimersByTimeAsync(1500);
    const owner = env.deferredMutations.getItemMutationOwner(env.store.getState().undoable.present.item);
    env.store.dispatch(env.itemSlice.actions.setHasPendingUpdate(true));
    env.deferredMutations.scheduleOwnedItemMutation(owner!, 200, () => env.edit("second typed"));
    release();
    await jest.advanceTimersByTimeAsync(0);
    expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(true);
    expect(env.store.getState().undoable.present.item.arrangements[0].slides[0].boxes[0].words).toBe("second typed");
    expect(env.docs.get(env.physical.slides[0]._id).boxes[0].words).toBe("first");
    await jest.advanceTimersByTimeAsync(1500);
    expect(env.docs.get(env.physical.slides[0]._id).boxes[0].words).toBe("second typed");
    expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
  });

  it("finishes a multi-document V2 save after a newer edit supersedes it mid-commit", async () => {
    const env = setup();
    const originalPut = env.db.put.getMockImplementation()!;
    let committedFirstDocument!: () => void;
    let releaseFirstDocument!: () => void;
    let committedThirdDocument!: () => void;
    let releaseThirdDocument!: () => void;
    const firstCommit = new Promise<void>(resolve => { committedFirstDocument = resolve; });
    const firstCommitGate = new Promise<void>(resolve => { releaseFirstDocument = resolve; });
    const thirdCommit = new Promise<void>(resolve => { committedThirdDocument = resolve; });
    const thirdCommitGate = new Promise<void>(resolve => { releaseThirdDocument = resolve; });
    let writes = 0;
    env.db.put.mockImplementation(async next => {
      const result = await originalPut(next);
      writes += 1;
      if (writes === 1) {
        committedFirstDocument();
        await firstCommitGate;
      } else if (writes === 3) {
        committedThirdDocument();
        await thirdCommitGate;
      }
      return result;
    });

    env.editSong("First save title", "First save lyrics");
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    await firstCommit;
    expect(env.docs.get(env.physical.slides[0]._id).boxes[0].words).toBe("First save lyrics");
    expect(env.docs.get(env.physical.root._id).name).toBe(env.baseline.name);

    env.editSong("Latest save title", "Latest save lyrics");
    await jest.advanceTimersByTimeAsync(1500);
    releaseFirstDocument();
    await flushListenerEffects();
    await thirdCommit;
    expect(env.docs.get(env.physical.root._id).name).toBe("First save title");
    expect(env.store.getState().undoable.present.item.name).toBe("Latest save title");
    expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(true);
    releaseThirdDocument();
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    const latest = (await env.songPersistence.loadSongV2Snapshot(env.db as never, env.baseline._id)).hydrated;
    expect(writes).toBeGreaterThanOrEqual(4);
    expect(latest.name).toBe("Latest save title");
    expect(latest.arrangements[0].slides[0].boxes[0].words).toBe("Latest save lyrics");
    expect(env.docs.get(env.physical.root._id).name).not.toBe("First save title");
    expect(env.docs.get(env.physical.slides[0]._id).boxes[0].words).not.toBe("First save lyrics");
    expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
  });

  it("recovers an interrupted partial V2 save after the same authorized session owner returns", async () => {
    const env = setup();
    const owner: ItemContentOwner = {
      scopeId: "user-a:church-a:db-a", databaseKey: "db-a", churchId: "church-a", accountId: "user-a",
    };
    env.globalFireDbInfo.churchId = owner.churchId;
    const firstSession = env.contentReplicationActivity.beginContentDatabaseSession(env.db.name);
    env.deferredMutations.setActiveContentDatabase(owner, env.db as never);
    firstSession.markInitialReplicationComplete();
    env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...env.baseline, contentOwner: owner }));

    const originalPut = env.db.put.getMockImplementation()!;
    let committedFirstDocument!: () => void;
    let releaseFirstDocument!: () => void;
    const firstCommit = new Promise<void>(resolve => { committedFirstDocument = resolve; });
    const firstCommitGate = new Promise<void>(resolve => { releaseFirstDocument = resolve; });
    let writes = 0;
    env.db.put.mockImplementation(async next => {
      const result = await originalPut(next);
      writes += 1;
      if (writes === 1) {
        committedFirstDocument();
        await firstCommitGate;
      }
      return result;
    });

    env.editSong("First save title", "First save lyrics");
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    await firstCommit;
    expect(env.docs.get(env.physical.slides[0]._id).boxes[0].words).toBe("First save lyrics");
    expect(env.docs.get(env.physical.root._id).name).toBe(env.baseline.name);

    // A newer edit is coalesced while the first operation is already durable
    // on one slide document but has not yet published its root metadata.
    env.editSong("Latest save title", "Latest save lyrics");
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    env.globalFireDbInfo.canWriteSongContent = false;
    env.globalFireDbInfo.churchId = "";
    firstSession.release();
    env.deferredMutations.setActiveContentDatabase(null);
    releaseFirstDocument();
    await flushListenerEffects();

    expect(writes).toBe(1);
    expect(env.docs.get(env.physical.root._id).name).toBe(env.baseline.name);
    expect(env.docs.get(env.physical.slides[0]._id).boxes[0].words).toBe("First save lyrics");
    expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(true);

    env.globalFireDbInfo.churchId = owner.churchId;
    env.globalFireDbInfo.canWriteSongContent = true;
    const restoredSession = env.contentReplicationActivity.beginContentDatabaseSession(env.db.name);
    env.deferredMutations.setActiveContentDatabase(owner, env.db as never);
    restoredSession.markInitialReplicationComplete();
    for (let attempt = 0; attempt < 100 &&
      env.docs.get(env.physical.root._id).name !== "Latest save title"; attempt += 1) {
      await flushListenerEffects();
    }
    await flushListenerEffects();

    const latest = (await env.songPersistence.loadSongV2Snapshot(env.db as never, env.baseline._id)).hydrated;
    expect(latest.name).toBe("Latest save title");
    expect(latest.arrangements[0].slides[0].boxes[0].words).toBe("Latest save lyrics");
    expect(env.docs.get(env.physical.root._id).name).not.toBe("First save title");
    expect(env.docs.get(env.physical.slides[0]._id).boxes[0].words).not.toBe("First save lyrics");
    expect(writes).toBeGreaterThanOrEqual(4);
    expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(false);

    restoredSession.release();
    env.deferredMutations.setActiveContentDatabase(null);
  });

  it("keeps one window's partial checkpoint when another independent store saves the same song", async () => {
    jest.useRealTimers();
    const first = setup(undefined, { useRealRecoveryStorage: true });
    await first.recoveryStorage.clearSongV2AutosaveRecoveriesForTests();
    const owner: ItemContentOwner = {
      scopeId: "user-a:church-a:db-a", databaseKey: "db-a", churchId: "church-a", accountId: "user-a",
    };
    first.globalFireDbInfo.churchId = owner.churchId;
    const firstSession = first.contentReplicationActivity.beginContentDatabaseSession(first.db.name);
    first.deferredMutations.setActiveContentDatabase(owner, first.db as never);
    firstSession.markInitialReplicationComplete();
    first.store.dispatch(first.itemSlice.actions.setActiveItem({ ...first.baseline, contentOwner: owner }));

    const firstPut = first.db.put.getMockImplementation()!;
    let firstCommitted!: () => void;
    let releaseFirst!: () => void;
    const firstCommit = new Promise<void>(resolve => { firstCommitted = resolve; });
    const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
    first.db.put.mockImplementationOnce(async document => {
      const result = await firstPut(document);
      firstCommitted();
      await firstGate;
      return result;
    });
    first.editSong("Window A title", "Window A lyrics");
    await new Promise(resolve => setTimeout(resolve, 1600));
    await flushListenerEffects();
    await firstCommit;
    const firstRecord = (await first.recoveryStorage.listSongV2AutosaveRecoveries(owner))[0];
    expect(firstRecord).toBeDefined();
    expect(first.docs.get(first.physical.slides[0]._id).boxes[0].words).toBe("Window A lyrics");

    const second = setup(undefined, {
      useRealRecoveryStorage: true,
      source: first.baseline,
      sharedDocuments: first.docs,
    });
    second.globalFireDbInfo.churchId = owner.churchId;
    const secondSession = second.contentReplicationActivity.beginContentDatabaseSession(second.db.name);
    second.deferredMutations.setActiveContentDatabase(owner, second.db as never);
    secondSession.markInitialReplicationComplete();
    second.store.dispatch(second.itemSlice.actions.setActiveItem({ ...second.baseline, contentOwner: owner }));
    for (let attempt = 0; attempt < 100 &&
      second.store.getState().undoable.present.item.name !== "Window A title"; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const secondSlides = structuredClone(second.store.getState().undoable.present.item.arrangements[0].slides);
    secondSlides[1].boxes[0].words = "Window B lyrics";
    second.store.dispatch(second.itemSlice.actions._updateSlides(secondSlides));
    await new Promise(resolve => setTimeout(resolve, 1600));
    await flushListenerEffects();

    const recordsAfterSecondSave = await second.recoveryStorage.listSongV2AutosaveRecoveries(owner);
    expect(second.db.put).not.toHaveBeenCalled();
    expect(recordsAfterSecondSave).toHaveLength(1);
    expect(recordsAfterSecondSave[0].id).toBe(firstRecord.id);
    expect(recordsAfterSecondSave[0].desired.name).toBe("Window A title");
    expect(second.docs.get(second.physical.slides[0]._id).boxes[0].words).toBe("Window A lyrics");

    first.globalFireDbInfo.canWriteSongContent = false;
    first.globalFireDbInfo.churchId = "";
    releaseFirst();
    for (let attempt = 0; attempt < 300 &&
      second.docs.get(second.physical.slides[1]._id).boxes[0].words !== "Window B lyrics"; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 10));
      await flushListenerEffects();
    }
    await flushListenerEffects();
    const retained = await first.recoveryStorage.listSongV2AutosaveRecoveries(owner);
    expect(retained).toEqual([]);
    expect(first.docs.get(first.physical.root._id).name).toBe("Window A title");
    expect(first.docs.get(first.physical.slides[0]._id).boxes[0].words).toBe("Window A lyrics");
    expect(first.docs.get(first.physical.slides[1]._id).boxes[0].words).toBe("Window B lyrics");

    await first.recoveryStorage.clearSongV2AutosaveRecoveriesForTests();
    firstSession.release();
    first.deferredMutations.setActiveContentDatabase(null);
    secondSession.release();
    second.deferredMutations.setActiveContentDatabase(null);
  });

  it("does not restore a durably discarded draft after a renderer restart", async () => {
    jest.useRealTimers();
    const env = setup(undefined, { useRealRecoveryStorage: true });
    await env.recoveryStorage.clearSongV2AutosaveRecoveriesForTests();
    const owner: ItemContentOwner = {
      scopeId: "user-a:church-a:db-a", databaseKey: "db-a", churchId: "church-a", accountId: "user-a",
    };
    env.globalFireDbInfo.churchId = owner.churchId;
    const rejectedDraft = { ...env.baseline, contentOwner: owner, name: "Rejected draft" };
    await env.recoveryStorage.putSongV2AutosaveRecovery({
      id: env.recoveryStorage.createSongV2AutosaveRecoveryId(owner, rejectedDraft._id),
      owner,
      itemId: rejectedDraft._id,
      desired: rejectedDraft,
      baseline: env.baseline,
      mutationVersion: 1,
      status: "needs-review",
    });
    const session = env.contentReplicationActivity.beginContentDatabaseSession(env.db.name);
    env.deferredMutations.setActiveContentDatabase(owner, env.db as never);
    env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...env.baseline, contentOwner: owner }));
    session.markInitialReplicationComplete();
    for (let attempt = 0; attempt < 100 &&
      env.store.getState().undoable.present.item.name !== rejectedDraft.name; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 10));
      await flushListenerEffects();
    }
    env.docs.set(env.physical.root._id, {
      ...env.docs.get(env.physical.root._id),
      name: "Accepted remote title",
    });
    env.store.dispatch(env.itemSlice.actions.bufferRemoteItemUpdate({
      ...env.baseline,
      name: "Accepted remote title",
    }));
    env.store.dispatch(env.itemSlice.actions.setRemoteUpdateReason("song-content-conflict"));

    await env.store.dispatch(env.itemSlice.actions.applyPendingRemoteItem());
    expect(env.store.getState().undoable.present.item.name).toBe("Accepted remote title");
    expect(await env.recoveryStorage.listSongV2AutosaveRecoveries(owner)).toEqual([{
      id: expect.any(String),
      owner,
      itemId: rejectedDraft._id,
      status: "discarded",
    }]);

    const restarted = setup(undefined, {
      useRealRecoveryStorage: true,
      source: env.baseline,
      seedDocuments: env.docs,
    });
    restarted.globalFireDbInfo.churchId = owner.churchId;
    const restartedSession = restarted.contentReplicationActivity.beginContentDatabaseSession(restarted.db.name);
    restarted.deferredMutations.setActiveContentDatabase(owner, restarted.db as never);
    restarted.store.dispatch(restarted.itemSlice.actions.setActiveItem({ ...restarted.baseline, contentOwner: owner }));
    restartedSession.markInitialReplicationComplete();
    const recoveryAfterRestart = await restarted.recoveryStorage.listSongV2AutosaveRecoveries(owner);
    await flushListenerEffects();

    expect(recoveryAfterRestart).toEqual([expect.objectContaining({
      owner,
      itemId: rejectedDraft._id,
      status: "discarded",
    })]);
    expect(restarted.store.getState().undoable.present.item.name).not.toBe(rejectedDraft.name);
    expect(restarted.store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
    expect(restarted.db.put).not.toHaveBeenCalled();

    await env.recoveryStorage.clearSongV2AutosaveRecoveriesForTests();
    session.release();
    env.deferredMutations.setActiveContentDatabase(null);
    restartedSession.release();
    restarted.deferredMutations.setActiveContentDatabase(null);
  });

  it("does not load or write a persisted recovery in a view-only Controller session", async () => {
    jest.useRealTimers();
    const env = setup(undefined, { useRealRecoveryStorage: true });
    await env.recoveryStorage.clearSongV2AutosaveRecoveriesForTests();
    const owner: ItemContentOwner = {
      scopeId: "user-a:church-a:db-a", databaseKey: "db-a", churchId: "church-a", accountId: "user-a",
    };
    const draft = { ...env.baseline, contentOwner: owner, name: "Saved local draft" };
    const record = {
      id: env.recoveryStorage.createSongV2AutosaveRecoveryId(owner, draft._id),
      owner,
      itemId: draft._id,
      desired: draft,
      baseline: env.baseline,
      mutationVersion: 1,
      status: "pending" as const,
    };
    await env.recoveryStorage.putSongV2AutosaveRecovery(record);
    env.globalFireDbInfo.churchId = owner.churchId;
    env.globalFireDbInfo.canWriteSongContent = false;
    const session = env.contentReplicationActivity.beginContentDatabaseSession(env.db.name);
    env.deferredMutations.setActiveContentDatabase(owner, env.db as never);
    env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...env.baseline, contentOwner: owner }));
    session.markInitialReplicationComplete();
    await new Promise(resolve => setTimeout(resolve, 30));

    expect(env.db.get).not.toHaveBeenCalled();
    expect(env.db.put).not.toHaveBeenCalled();
    expect(env.store.getState().undoable.present.item.name).toBe(env.baseline.name);
    expect(await env.recoveryStorage.listSongV2AutosaveRecoveries(owner)).toEqual([record]);

    await env.recoveryStorage.clearSongV2AutosaveRecoveriesForTests();
    session.release();
    env.deferredMutations.setActiveContentDatabase(null);
  });

  it("waits for initial replication and recovers a partial V2 save after a renderer reload", async () => {
    jest.useRealTimers();
    const env = setup(undefined, { useRealRecoveryStorage: true });
    await env.recoveryStorage.clearSongV2AutosaveRecoveriesForTests();
    const owner: ItemContentOwner = {
      scopeId: "user-a:church-a:db-a", databaseKey: "db-a", churchId: "church-a", accountId: "user-a",
    };
    env.globalFireDbInfo.churchId = owner.churchId;
    const firstSession = env.contentReplicationActivity.beginContentDatabaseSession(env.db.name);
    env.deferredMutations.setActiveContentDatabase(owner, env.db as never);
    firstSession.markInitialReplicationComplete();
    env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...env.baseline, contentOwner: owner }));

    const originalPut = env.db.put.getMockImplementation()!;
    let committedFirstDocument!: () => void;
    let releaseFirstDocument!: () => void;
    const firstCommit = new Promise<void>(resolve => { committedFirstDocument = resolve; });
    const firstCommitGate = new Promise<void>(resolve => { releaseFirstDocument = resolve; });
    env.db.put.mockImplementationOnce(async next => {
      expect(await env.recoveryStorage.listSongV2AutosaveRecoveries(owner)).toHaveLength(1);
      const result = await originalPut(next);
      committedFirstDocument();
      await firstCommitGate;
      return result;
    });

    env.editSong("Recovered title", "Recovered lyrics");
    await new Promise(resolve => setTimeout(resolve, 1600));
    await flushListenerEffects();
    await firstCommit;
    expect(await env.recoveryStorage.listSongV2AutosaveRecoveries(owner)).toHaveLength(1);

    env.globalFireDbInfo.canWriteSongContent = false;
    env.globalFireDbInfo.churchId = "";
    firstSession.release();
    env.deferredMutations.setActiveContentDatabase(null);
    releaseFirstDocument();
    await flushListenerEffects();
    expect(env.docs.get(env.physical.slides[0]._id).boxes[0].words).toBe("Recovered lyrics");
    expect(env.docs.get(env.physical.root._id).name).toBe(env.baseline.name);

    // A fresh renderer has a fresh store and PouchDB object. The owner-scoped
    // IndexedDB recovery survives, while the new local PouchDB starts empty.
    const restored = setup(undefined, { useRealRecoveryStorage: true });
    restored.docs.clear();
    restored.db.get.mockClear();
    restored.db.put.mockClear();
    restored.globalFireDbInfo.churchId = owner.churchId;
    restored.globalFireDbInfo.canWriteSongContent = true;
    const otherOwner: ItemContentOwner = {
      ...owner,
      scopeId: "user-b:church-a:db-a",
      accountId: "user-b",
    };
    const otherSession = restored.contentReplicationActivity.beginContentDatabaseSession(restored.db.name);
    restored.deferredMutations.setActiveContentDatabase(otherOwner, restored.db as never);
    restored.store.dispatch(restored.itemSlice.actions.setActiveItem({ ...restored.baseline, contentOwner: otherOwner }));
    otherSession.markInitialReplicationComplete();
    await flushListenerEffects();
    expect(restored.db.get).not.toHaveBeenCalled();
    expect(restored.db.put).not.toHaveBeenCalled();
    expect(await restored.recoveryStorage.listSongV2AutosaveRecoveries(owner)).toHaveLength(1);
    expect(await restored.recoveryStorage.listSongV2AutosaveRecoveries(otherOwner)).toHaveLength(0);
    otherSession.release();
    restored.deferredMutations.setActiveContentDatabase(null);

    const otherChurchOwner: ItemContentOwner = {
      ...owner,
      scopeId: "user-a:church-b:db-a",
      churchId: "church-b",
    };
    restored.globalFireDbInfo.churchId = otherChurchOwner.churchId;
    const otherChurchSession = restored.contentReplicationActivity.beginContentDatabaseSession(restored.db.name);
    restored.deferredMutations.setActiveContentDatabase(otherChurchOwner, restored.db as never);
    restored.store.dispatch(restored.itemSlice.actions.setActiveItem({
      ...restored.baseline,
      contentOwner: otherChurchOwner,
    }));
    otherChurchSession.markInitialReplicationComplete();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(restored.db.get).not.toHaveBeenCalled();
    expect(restored.db.put).not.toHaveBeenCalled();
    expect(await restored.recoveryStorage.listSongV2AutosaveRecoveries(otherChurchOwner)).toHaveLength(0);
    expect(await restored.recoveryStorage.listSongV2AutosaveRecoveries(owner)).toHaveLength(1);
    otherChurchSession.release();
    restored.deferredMutations.setActiveContentDatabase(null);

    restored.globalFireDbInfo.churchId = owner.churchId;
    const restoredSession = restored.contentReplicationActivity.beginContentDatabaseSession(restored.db.name);
    restored.deferredMutations.setActiveContentDatabase(owner, restored.db as never);
    restored.store.dispatch(restored.itemSlice.actions.setActiveItem({ ...restored.baseline, contentOwner: owner }));
    await flushListenerEffects();
    expect(restored.db.get).not.toHaveBeenCalled();
    expect(restored.db.put).not.toHaveBeenCalled();

    // Initial remote pull populates the partially committed slide before the
    // readiness signal releases recovery.
    for (const document of env.docs.values()) {
      restored.docs.set(document._id, structuredClone(document));
    }
    restored.db.get.mockRejectedValueOnce(Object.assign(
      new Error("Song root has not arrived in the first pull yet"),
      { status: 404 },
    ));
    restoredSession.markInitialReplicationComplete();
    for (let attempt = 0; attempt < 100 && restored.db.get.mock.calls.length === 0; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 10));
      await flushListenerEffects();
    }
    expect(restored.db.get).toHaveBeenCalledTimes(1);
    expect(restored.db.put).not.toHaveBeenCalled();
    expect(await restored.recoveryStorage.listSongV2AutosaveRecoveries(owner)).toHaveLength(1);

    // A later replication activity retries the retained record after the
    // initial-ready attempt hit a transient local 404.
    const laterReplication = restored.contentReplicationActivity.trackContentReplication(restored.db.name);
    laterReplication.release();
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await flushListenerEffects();
      if ((await restored.recoveryStorage.listSongV2AutosaveRecoveries(owner)).length === 0) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }

    const latest = (await restored.songPersistence.loadSongV2Snapshot(
      restored.db as never,
      restored.baseline._id,
    )).hydrated;
    expect(latest.name).toBe("Recovered title");
    expect(latest.arrangements[0].slides[0].boxes[0].words).toBe("Recovered lyrics");
    expect(await restored.recoveryStorage.listSongV2AutosaveRecoveries(owner)).toHaveLength(0);
    expect(restored.db.put).toHaveBeenCalled();

    await restored.recoveryStorage.clearSongV2AutosaveRecoveriesForTests();
    restoredSession.release();
    restored.deferredMutations.setActiveContentDatabase(null);
  });

  it("re-reads an older remote response after a successful save instead of replacing the saved content", async () => {
    const env = setup();
    const read = env.db.allDocs.getMockImplementation()!;
    let release!: () => void;
    let calls = 0;
    const gate = new Promise<void>(resolve => { release = resolve; });
    env.db.allDocs.mockImplementation(async options => {
      const result = structuredClone(await read(options));
      if (++calls === 2) await gate;
      return result;
    });
    env.store.dispatch(env.songV2DocumentsChanged([{ songId: "song-1", libraryChanged: false }]));
    await jest.advanceTimersByTimeAsync(50);
    env.edit("newest");
    await jest.advanceTimersByTimeAsync(1500);
    expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
    release();
    await jest.advanceTimersByTimeAsync(50);
    const item = env.store.getState().undoable.present.item;
    expect(item.arrangements[0].slides[0].boxes[0].words).toBe("newest");
    expect(item.hasRemoteUpdate).toBe(false);
    expect(item.pendingRemoteItem).toBeNull();
  });

  it("ignores a changed-song load after switching databases with the same item ID", async () => {
    const env = setup();
    let release!: (doc: unknown) => void;
    env.db.get.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    env.store.dispatch(env.songV2DocumentsChanged([{ songId: "song-1", libraryChanged: true }]));
    await jest.advanceTimersByTimeAsync(50);
    const otherDb = { get: jest.fn(), put: jest.fn(), allDocs: jest.fn() };
    env.setGlobalDb(otherDb);
    env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...env.baseline, name: "Other church" }));
    release(env.docs.get(env.physical.root._id));
    await jest.advanceTimersByTimeAsync(50);
    expect(env.store.getState().undoable.present.item.name).toBe("Other church");
    expect(env.store.getState().undoable.present.item.pendingRemoteItem).toBeNull();
    expect(otherDb.get).not.toHaveBeenCalled();
    expect(otherDb.put).not.toHaveBeenCalled();
  });

});

const createOverlay = (id: string, name: string) => ({
  id,
  type: "participant" as const,
  name,
  duration: 7,
  imageUrl: "",
  heading: "",
  subHeading: "",
  event: "",
  title: "",
  url: "",
  description: "",
  formatting: {},
});

const defaultShouldSendTo = {
  projector: true,
  monitor: true,
  stream: true,
};

const createSongDoc = (overrides: Record<string, unknown> = {}) => ({
  _id: "song-1",
  type: "song",
  name: "Song 1",
  selectedArrangement: 0,
  background: "background-a.jpg",
  arrangements: [],
  slides: [],
  shouldSendTo: defaultShouldSendTo,
  ...overrides,
});

const mockV2AllDocs = (db: { allDocs?: jest.Mock }, docs: Map<string, any>) => {
  db.allDocs = jest.fn(async ({ keys, startkey, endkey }: {
    keys?: string[];
    startkey?: string;
    endkey?: string;
  }) => {
    const selected = keys
      ? keys.map((id) => [id, docs.get(id)] as const)
      : [...docs.entries()].filter(([id]) =>
          (!startkey || id >= startkey) && (!endkey || id <= endkey),
        );
    return {
      rows: selected.map(([id, doc]) => doc
        ? { id, key: id, value: { rev: doc._rev }, doc }
        : { id, key: id, error: "not_found" }),
    };
  });
};

describe("authoritative Song V2 reads in controller and Undo/Redo paths", () => {
  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
  const songId = "migrated-song";
  let activeDeferredMutations: ReturnType<typeof loadStoreWithItemPersistence>["deferredMutations"] | undefined;
  const setup = () => {
    const env = loadStoreWithItemPersistence();
    activeDeferredMutations = env.deferredMutations;
    const source = createSongDoc({
      _id: songId,
      name: "Migrated song",
      arrangements: [{
        id: "a",
        name: "Master",
        formattedLyrics: [],
        songOrder: [],
        slides: ["A", "B"].map(id => ({
          id, name: `Verse 1${id}`, type: "Verse",
          boxes: [{ id: `${id}-box`, words: id === "A" ? "Authoritative V2 lyrics" : "Second V2 slide", width: 100, height: 100 }],
        })),
      }],
    }) as any;
    const physical: SongV2Documents = env.songPersistence.serializeSongToV2Documents(source);
    const staleV1 = clone({
      ...source,
      name: "Stale V1 predecessor",
      arrangements: [{
        ...source.arrangements[0],
        slides: source.arrangements[0].slides.map((slide: any, index: number) => ({
          ...slide, boxes: [{ ...slide.boxes[0], words: index === 0 ? "Obsolete V1 lyrics" : "Old V1 slide" }],
        })),
      }],
    });
    const docs = new Map<string, any>([
      ...[physical.root, ...physical.arrangements, ...physical.slides]
        .map(doc => [doc._id, { ...doc, _rev: "1-base" }] as const),
      [songId, staleV1],
    ]);
    env.db.get.mockImplementation(async (id: string, options?: { rev?: string }) => {
      const doc = docs.get(id);
      if (!doc) throw Object.assign(new Error(`missing ${id}`), { status: 404, name: "not_found" });
      if (options?.rev && doc._conflicts?.includes(options.rev)) {
        const branch = clone(doc);
        delete branch._conflicts;
        branch._rev = options.rev;
        branch.name = `${branch.name} competing authored name`;
        return branch;
      }
      return clone(doc);
    });
    (env.db as any).changes = jest.fn(async () => ({ results: [] }));
    mockV2AllDocs(env.db, docs);
    env.db.put.mockImplementation(async next => {
      const previous = docs.get(next._id);
      if (previous && next._rev !== previous._rev) throw Object.assign(new Error("conflict"), { status: 409 });
      const rev = `${Number(previous?._rev?.split("-")[0] ?? 0) + 1}-written`;
      docs.set(next._id, clone({ ...next, _rev: rev }));
      return { ok: true, id: next._id, rev };
    });
    env.db.remove.mockImplementation(async (id: string, rev: string) => {
      const current = docs.get(id);
      if (!current || current._rev !== rev) throw Object.assign(new Error("missing revision"), { status: 404 });
      docs.delete(id);
      return { ok: true, id, rev };
    });
    const baseline = env.songPersistence.hydrateSongFromV2Documents(
      docs.get(physical.root._id),
      physical.arrangements.map(doc => docs.get(doc._id)),
      physical.slides.map(doc => docs.get(doc._id)),
      true,
    );
    const updateLyrics = (words: string) => {
      const active = env.store.getState().undoable.present.item;
      const slides = clone(active.arrangements[0].slides);
      slides[0].boxes[0].words = words;
      env.store.dispatch(env.itemSlice.actions._updateSlides(slides));
    };
    return { ...env, docs, physical, staleV1, baseline, updateLyrics };
  };

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    activeDeferredMutations?.setActiveContentDatabase(null);
    activeDeferredMutations = undefined;
    jest.useRealTimers();
  });

  it("keeps a migrated song's baseline authoritative through Undo, Redo, and a later save", async () => {
    const env = setup();
    const owner: ItemContentOwner = {
      scopeId: "user-a:church-a:db-a", databaseKey: "db-a", churchId: "", accountId: "user-a",
    };
    env.deferredMutations.setActiveContentDatabase(owner, env.db as never);
    env.store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
    jest.runAllTimers();
    env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...env.baseline, contentOwner: owner }));
    env.updateLyrics("First V2 edit");
    expect(env.store.getState().undoable.past.length).toBeGreaterThan(0);
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(env.docs.get(env.physical.slides[0]._id).boxes[0].words).toBe("First V2 edit");
    expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
    const verifiedLatest = await env.songPersistence.loadItemWithSongHydration(env.db as never, songId);
    expect(verifiedLatest.arrangements[0].slides[0].boxes[0].words).toBe("First V2 edit");
    const readsBeforeUndo = env.db.get.mock.calls.length;
    const rebase = jest.spyOn(env.itemSlice.actions, "rebaseItemPersistence");

    env.store.dispatch({ type: "@@redux-undo/UNDO" });
    await flushListenerEffects();
    const afterUndo = env.store.getState().undoable.present.item;
    expect(env.db.get).toHaveBeenCalledTimes(readsBeforeUndo);
    expect(rebase).not.toHaveBeenCalled();
    expect(afterUndo.arrangements[0].slides[0].boxes[0].words).toBe("Authoritative V2 lyrics");
    expect(afterUndo.baseItem).toMatchObject({ docType: "song-v2-root", _id: songId });
    expect(afterUndo.baseItem.arrangements[0].slides[0].boxes[0].words).toBe("First V2 edit");
    expect(afterUndo.hasPendingUpdate).toBe(true);
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    env.store.dispatch({ type: "@@redux-undo/REDO" });
    await flushListenerEffects();
    expect(env.store.getState().undoable.present.item.arrangements[0].slides[0].boxes[0].words).toBe("First V2 edit");
    env.updateLyrics("Saved after redo");
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(env.docs.get(env.physical.slides[0]._id).boxes[0].words).toBe("Saved after redo");
    expect(env.docs.get(songId)).toEqual(env.staleV1);
  });

  it("keeps a synchronous Undo baseline when a newer component edit follows immediately", async () => {
    const env = setup();
    const owner: ItemContentOwner = {
      scopeId: "user-a:church-a:db-a", databaseKey: "db-a", churchId: "", accountId: "user-a",
    };
    env.deferredMutations.setActiveContentDatabase(owner, env.db as never);
    env.store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
    jest.runAllTimers();
    env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...env.baseline, contentOwner: owner }));
    env.updateLyrics("Saved V2 edit");
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    const baselineBeforeUndo = env.store.getState().undoable.present.item.baseItem;
    env.store.dispatch({ type: "@@redux-undo/UNDO" });
    expect(env.store.getState().undoable.present.item.baseItem).toEqual(baselineBeforeUndo);
    expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(true);
    env.updateLyrics("Component edit immediately after undo");
    await flushListenerEffects();

    expect(env.store.getState().undoable.present.item.arrangements[0].slides[0].boxes[0].words)
      .toBe("Component edit immediately after undo");
    expect(env.store.getState().undoable.present.item.baseItem).toMatchObject({ docType: "song-v2-root", _id: songId });
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(env.docs.get(env.physical.slides[0]._id).boxes[0].words).toBe("Component edit immediately after undo");
  });

  it("hydrates the active V2 song without modifying a stale V1 predecessor", async () => {
    const env = setup();
    env.globalFireDbInfo.canWriteSongContent = false;

    await env.store.dispatch(env.selectControllerItem({ _id: songId, listId: "view-outline", type: "song" }, env.db as never));
    const active = env.store.getState().undoable.present.item;
    expect(active.name).toBe("Migrated song");
    expect(active.arrangements[0].slides[0].boxes[0].words).toBe("Authoritative V2 lyrics");
    expect(env.db.put).not.toHaveBeenCalled();
    expect(env.db.remove).not.toHaveBeenCalled();
    expect(env.docs.get(songId)).toEqual(env.staleV1);
  });

  it("restores calculated monitor layout when activating a V2 snapshot without persisted layout", async () => {
    const env = setup();
    expect(env.physical.arrangements[0]).not.toHaveProperty("monitorLayout");
    const expected = await env.songPersistence.loadSong(env.db as never, songId);
    expect(expected.arrangements[0].monitorLayout).toBeDefined();

    await env.store.dispatch(env.selectControllerItem(
      { _id: songId, listId: "monitor-layout-outline", type: "song" }, env.db as never,
    ));

    const active = env.store.getState().undoable.present.item;
    expect(active.arrangements[0].monitorLayout).toEqual(expected.arrangements[0].monitorLayout);
    expect(env.store.getState().allDocs.allSongDocs.find((doc: any) => doc._id === songId)
      ?.arrangements[0].monitorLayout).toEqual(expected.arrangements[0].monitorLayout);
    expect(env.db.put).not.toHaveBeenCalled();
    expect(env.db.remove).not.toHaveBeenCalled();
  });

  it("opens a valid winning snapshot with retained leaves and performs no conflict cleanup", async () => {
    const env = setup();
    const arrangement = env.docs.get(env.physical.arrangements[0]._id);
    env.docs.set(arrangement._id, { ...arrangement, _conflicts: ["2-retained-leaf"] });
    env.store.dispatch(env.itemSlice.actions.setActiveItem(env.baseline));

    await env.store.dispatch(env.selectControllerItem(
      { _id: songId, listId: "editor-outline", type: "song" }, env.db as never,
    ));

    expect(env.store.getState().undoable.present.item.arrangements[0].slides[0].boxes[0].words)
      .toBe("Authoritative V2 lyrics");
    expect(env.db.put).not.toHaveBeenCalled();
    expect(env.db.remove).not.toHaveBeenCalled();
    expect(env.db.get.mock.calls.some(([, options]) => options?.rev || options?.conflicts)).toBe(false);
    expect(env.docs.get(arrangement._id)._conflicts).toEqual(["2-retained-leaf"]);
  });});

describe("song undo and redo persistence against PouchDB", () => {
  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
  const readWords = (item: any) => item.arrangements?.[0]?.slides?.[0]?.boxes?.[0]?.words ??
    item.slides?.[0]?.boxes?.[0]?.words;
  const waitForSavedWords = async (store: any, words: string) => {
    const matches = () => {
      const item = store.getState().undoable.present.item;
      return !item.hasPendingUpdate && readWords(item) === words && readWords(item.baseItem) === words;
    };
    if (matches()) return;
    await new Promise<void>((resolve) => {
      let unsubscribe = () => {};
      const check = () => {
        if (!matches()) return;
        unsubscribe();
        resolve();
      };
      unsubscribe = store.subscribe(check);
      check();
    });
  };

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it.each(["legacy", "song-v2"] as const)("saves lyrics through Undo, Redo, and a third edit for %s songs", async format => {
    const songId = `undo-${format}-${Date.now()}-${Math.random()}`;
    const database = new PouchDB(songId, { adapter: "idb" });
    const recoveryStore = new Map<string, any>();
    const env = loadStoreWithItemPersistence(recoveryStore, false, database);
    const owner: ItemContentOwner = {
      scopeId: `user-a:church-a:${database.name}`,
      databaseKey: database.name,
      churchId: "church-a",
      accountId: "user-a",
    };
    const session = env.contentReplicationActivity.beginContentDatabaseSession(database.name);
    session.markInitialReplicationComplete();
    env.globalFireDbInfo.churchId = owner.churchId;
    env.deferredMutations.setActiveContentDatabase(owner, database as never);
    env.store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
    jest.runAllTimers();

    try {
      const slide = {
        id: "verse-1",
        name: "Verse 1",
        type: "Verse",
        boxes: [{ id: "verse-box", words: "Original lyrics", width: 100, height: 100 }],
      };
      const source = createSongDoc({
        _id: songId,
        name: "Undo Song",
        slides: [slide],
        arrangements: [{
          id: "master",
          name: "Master",
          formattedLyrics: [],
          songOrder: [],
          slides: [slide],
        }],
      }) as DBItem;

      if (format === "legacy") {
        const result = await database.put(source as any);
        const baseline = await database.get<DBItem>(result.id);
        env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...baseline, contentOwner: owner }));
      } else {
        const physical = env.songPersistence.serializeSongToV2Documents(source);
        for (const document of [physical.root, ...physical.arrangements, ...physical.slides]) {
          await database.put(document as any);
        }
        const baseline = await env.songPersistence.loadItemWithSongHydration(database as never, songId);
        env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...baseline, contentOwner: owner }));
      }

      const updateWords = (words: string) => {
        const item = env.store.getState().undoable.present.item;
        const slides = clone(item.arrangements?.[item.selectedArrangement ?? 0]?.slides ?? item.slides);
        slides[0].boxes[0].words = words;
        env.store.dispatch(env.itemSlice.actions._updateSlides(slides));
      };
      const saveWords = async (words: string) => {
        const saved = waitForSavedWords(env.store, words);
        await jest.advanceTimersByTimeAsync(1500);
        await flushListenerEffects();
        await saved;
      };
      const persistedWords = async () => format === "legacy"
        ? readWords(await database.get(songId))
        : readWords((await env.songPersistence.loadSongV2Snapshot(database as never, songId)).hydrated);

      updateWords("First saved edit");
      await saveWords("First saved edit");
      expect(await persistedWords()).toBe("First saved edit");
      expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(false);

      env.store.dispatch({ type: "@@redux-undo/UNDO" });
      expect(readWords(env.store.getState().undoable.present.item)).toBe("Original lyrics");
      expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(true);
      expect(readWords(env.store.getState().undoable.present.item.baseItem)).toBe("First saved edit");
      await saveWords("Original lyrics");
      expect(await persistedWords()).toBe("Original lyrics");

      env.store.dispatch({ type: "@@redux-undo/REDO" });
      expect(readWords(env.store.getState().undoable.present.item)).toBe("First saved edit");
      expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(true);
      await saveWords("First saved edit");
      expect(await persistedWords()).toBe("First saved edit");

      updateWords("Third edit after Redo");
      await saveWords("Third edit after Redo");
      expect(await persistedWords()).toBe("Third edit after Redo");
      const finalItem = env.store.getState().undoable.present.item;
      expect(finalItem.hasPendingUpdate).toBe(false);
      expect(finalItem.hasRemoteUpdate).toBe(false);
      expect(finalItem.pendingRemoteItem).toBeNull();
      expect(await env.recoveryStorage.listSongV2AutosaveRecoveries(owner)).toEqual([]);
    } finally {
      session.release();
      env.deferredMutations.setActiveContentDatabase(null);
      await database.destroy();
    }
  });

  it("persists free-item monitor layout edits and slide-driven recalculations to PouchDB", async () => {
    const itemId = `monitor-layout-${Date.now()}-${Math.random()}`;
    jest.setSystemTime(new Date("2026-11-18T12:00:00.000Z"));
    const database = new PouchDB(itemId, { adapter: "idb" });
    const env = loadStoreWithItemPersistence(new Map<string, any>(), false, database);
    const owner: ItemContentOwner = {
      scopeId: `user-a:church-a:${database.name}`,
      databaseKey: database.name,
      churchId: "church-a",
      accountId: "user-a",
    };
    const session = env.contentReplicationActivity.beginContentDatabaseSession(database.name);
    session.markInitialReplicationComplete();
    env.globalFireDbInfo.churchId = owner.churchId;
    env.deferredMutations.setActiveContentDatabase(owner, database as never);
    env.store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
    jest.runAllTimers();
    const baseSlides = [{
      id: "free-slide",
      name: "Section 1",
      type: "Section",
      boxes: [
        { id: "background", width: 100, height: 100 },
        { id: "text", width: 80, height: 40, words: "Short text", fontSize: 40 },
      ],
    }];
    const initialLayout = { currentFontSizePx: 36, nextFontSizePx: 30 };
    const put = await database.put({
      _id: itemId,
      type: "free",
      name: "Free item",
      slides: baseSlides,
      monitorLayout: initialLayout,
      formattedSections: [],
      shouldSendTo: { projector: true, monitor: true, stream: true },
    } as any);
    const baseline = await database.get<DBItem>(put.id);
    env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...baseline, contentOwner: owner }));
    env.pouchAudit.setAuditSnapshot({ displayName: "Custom Editor" });

    const waitForSavedLayout = async (layout: { currentFontSizePx: number; nextFontSizePx: number }) => {
      const matches = () => {
        const current = env.store.getState().undoable.present.item;
        return !current.hasPendingUpdate &&
          JSON.stringify(current.monitorLayout) === JSON.stringify(layout) &&
          JSON.stringify(current.baseItem?.monitorLayout) === JSON.stringify(layout);
      };
      if (!matches()) {
        const saved = new Promise<void>((resolve) => {
          let unsubscribe = () => {};
          const check = () => {
            if (!matches()) return;
            unsubscribe();
            resolve();
          };
          unsubscribe = env.store.subscribe(check);
          check();
        });
        await jest.advanceTimersByTimeAsync(1500);
        await flushListenerEffects();
        await saved;
      }
      expect((await database.get<DBItem>(itemId)).monitorLayout).toEqual(layout);
    };

    try {
      const layoutOnlyEdit = { currentFontSizePx: 32, nextFontSizePx: 25 };
      env.store.dispatch(env.itemSlice.actions._updateMonitorLayout(layoutOnlyEdit));
      await waitForSavedLayout(layoutOnlyEdit);
      const firstSavedDocument = await database.get<DBItem>(itemId);
      expect(firstSavedDocument.createdAt).toBeUndefined();
      expect(firstSavedDocument.updatedAt).toBe(new Date(Date.now()).toISOString());
      expect(firstSavedDocument.updatedBy).toBe("Custom Editor");

      jest.setSystemTime(new Date("2026-11-18T12:01:00.000Z"));
      const nextSlides = baseSlides.map((slide) => ({
        ...slide,
        boxes: [slide.boxes[0], { ...slide.boxes[1], words: "A much longer free-form line that changes the monitor sizing calculation" }],
      }));
      await env.store.dispatch(env.updateSlides({ slides: nextSlides }) as never);
      const calculatedLayout = getMonitorLayoutForSlides(nextSlides as any);
      await waitForSavedLayout(calculatedLayout);
      const editedDocument = await database.get<DBItem>(itemId);
      expect(editedDocument.slides?.[0].boxes[1].words).toContain("much longer");
      expect(editedDocument.createdAt).toBeUndefined();
      expect(editedDocument.updatedAt).toBe(new Date(Date.now()).toISOString());
      expect(editedDocument.updatedBy).toBe("Custom Editor");

      env.store.dispatch({ type: "@@redux-undo/UNDO" });
      expect(env.store.getState().undoable.present.item.monitorLayout).toEqual(layoutOnlyEdit);
      const undoSave = waitForSavedLayout(layoutOnlyEdit);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await undoSave;
      expect((await database.get<DBItem>(itemId)).slides?.[0].boxes[1].words).toBe("Short text");

      env.store.dispatch({ type: "@@redux-undo/REDO" });
      expect(env.store.getState().undoable.present.item.monitorLayout).toEqual(calculatedLayout);
      const redoSave = waitForSavedLayout(calculatedLayout);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await redoSave;
      expect((await database.get<DBItem>(itemId)).slides?.[0].boxes[1].words)
        .toContain("much longer");
    } finally {
      session.release();
      env.deferredMutations.setActiveContentDatabase(null);
      await database.destroy();
    }
  });

  it("preserves timer creation audit fields and stamps authored timer edits", async () => {
    const itemId = `timer-audit-${Date.now()}-${Math.random()}`;
    jest.setSystemTime(new Date("2026-11-18T13:00:00.000Z"));
    const database = new PouchDB(itemId, { adapter: "idb" });
    const env = loadStoreWithItemPersistence(new Map<string, any>(), false, database);
    const owner: ItemContentOwner = {
      scopeId: `user-a:church-a:${database.name}`,
      databaseKey: database.name,
      churchId: "church-a",
      accountId: "user-a",
    };
    const session = env.contentReplicationActivity.beginContentDatabaseSession(database.name);
    session.markInitialReplicationComplete();
    env.globalFireDbInfo.churchId = owner.churchId;
    env.deferredMutations.setActiveContentDatabase(owner, database as never);
    env.store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
    jest.runAllTimers();

    const timerInfo = {
      ...createTimerItem().timerInfo,
      id: itemId,
      name: "Persisted Timer",
      duration: 5,
      remainingTime: 5,
      countdownTime: "00:05",
    };
    const result = await database.put({
      ...createTimerItem({ _id: itemId, name: "Persisted Timer", timerInfo }),
      createdAt: "original-created",
      createdBy: "Original Creator",
      updatedAt: "prior-update",
      updatedBy: "Prior Editor",
    } as any);
    const baseline = await database.get<DBItem>(result.id);
    env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...baseline, contentOwner: owner }));
    await flushListenerEffects();
    env.store.dispatch(env.timersSlice.actions.syncTimers([baseline.timerInfo!]));
    await flushListenerEffects();
    env.pouchAudit.setAuditSnapshot({ displayName: "Timer Editor" });

    try {
      env.store.dispatch(env.timersSlice.actions.updateTimer({
        id: itemId,
        timerInfo: {
          ...baseline.timerInfo!,
          duration: 300,
          remainingTime: 300,
          countdownTime: "05:00",
        },
      }));
      expect(env.store.getState().timers.timers.find((timer: any) => timer.id === itemId))
        .toEqual(expect.objectContaining({ duration: 300, countdownTime: "05:00" }));
      await flushListenerEffects();
      expect(env.store.getState().undoable.present.item.timerInfo)
        .toEqual(expect.objectContaining({ duration: 300, countdownTime: "05:00" }));
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await new Promise<void>((resolve) => {
        let unsubscribe = () => {};
        const checkSaved = () => {
          const activeItem = env.store.getState().undoable.present.item;
          if (activeItem.hasPendingUpdate || activeItem.baseItem?.timerInfo?.duration !== 300) return;
          unsubscribe();
          resolve();
        };
        unsubscribe = env.store.subscribe(checkSaved);
        checkSaved();
      });

      const persisted = await database.get<DBItem>(itemId);
      expect(persisted.timerInfo).toEqual(expect.objectContaining({ duration: 300, countdownTime: "05:00" }));
      expect(persisted.createdAt).toBe("original-created");
      expect(persisted.createdBy).toBe("Original Creator");
      expect(persisted.updatedAt).toBe(new Date(Date.now()).toISOString());
      expect(persisted.updatedBy).toBe("Timer Editor");
    } finally {
      session.release();
      env.deferredMutations.setActiveContentDatabase(null);
      await database.destroy();
    }
  });

  it("keeps incompatible monitor layouts in review across two Pouch-backed Controllers", async () => {
    const itemId = `monitor-layout-conflict-${Date.now()}-${Math.random()}`;
    const controllerADb = new PouchDB(`${itemId}-a`, { adapter: "idb" });
    const controllerBDb = new PouchDB(`${itemId}-b`, { adapter: "idb" });
    const envA = loadStoreWithItemPersistence(new Map<string, any>(), false, controllerADb);
    const envB = loadStoreWithItemPersistence(new Map<string, any>(), false, controllerBDb);
    const ownerA: ItemContentOwner = {
      scopeId: `controller-a:${controllerADb.name}`,
      databaseKey: controllerADb.name,
      churchId: "church-a",
      accountId: "controller-a",
    };
    const ownerB: ItemContentOwner = {
      scopeId: `controller-b:${controllerBDb.name}`,
      databaseKey: controllerBDb.name,
      churchId: "church-a",
      accountId: "controller-b",
    };
    const sessionA = envA.contentReplicationActivity.beginContentDatabaseSession(controllerADb.name);
    const sessionB = envB.contentReplicationActivity.beginContentDatabaseSession(controllerBDb.name);
    const initialLayout = { currentFontSizePx: 36, nextFontSizePx: 30 };
    const layoutA = { currentFontSizePx: 32, nextFontSizePx: 25 };
    const layoutB = { currentFontSizePx: 28, nextFontSizePx: 21 };
    const source = {
      _id: itemId,
      type: "free",
      name: "Free item",
      slides: [],
      monitorLayout: initialLayout,
      shouldSendTo: { projector: true, monitor: true, stream: true },
    };
    try {
      sessionA.markInitialReplicationComplete();
      sessionB.markInitialReplicationComplete();
      await controllerADb.put(source as any);
      await controllerADb.replicate.to(controllerBDb);
      const baseline = await controllerADb.get<DBItem>(itemId);
      envA.globalFireDbInfo.churchId = ownerA.churchId;
      envB.globalFireDbInfo.churchId = ownerB.churchId;
      envA.deferredMutations.setActiveContentDatabase(ownerA, controllerADb as never);
      envB.deferredMutations.setActiveContentDatabase(ownerB, controllerBDb as never);
      envA.store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
      envB.store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
      envA.store.dispatch(envA.itemSlice.actions.setActiveItem({ ...baseline, contentOwner: ownerA }));
      envB.store.dispatch(envB.itemSlice.actions.setActiveItem({ ...baseline, contentOwner: ownerB }));

      const waitForSavedLayout = async (
        env: ReturnType<typeof loadStoreWithItemPersistence>,
        database: PouchDB.Database,
        layout: { currentFontSizePx: number; nextFontSizePx: number },
      ) => {
        const matches = () => {
          const current = env.store.getState().undoable.present.item;
          return !current.hasPendingUpdate &&
            JSON.stringify(current.monitorLayout) === JSON.stringify(layout) &&
            JSON.stringify(current.baseItem?.monitorLayout) === JSON.stringify(layout);
        };
        if (!matches()) {
          const saved = new Promise<void>((resolve) => {
            let unsubscribe = () => {};
            const check = () => {
              if (!matches()) return;
              unsubscribe();
              resolve();
            };
            unsubscribe = env.store.subscribe(check);
            check();
          });
          await jest.advanceTimersByTimeAsync(1500);
          await flushListenerEffects();
          await saved;
        }
        expect((await database.get<DBItem>(itemId)).monitorLayout).toEqual(layout);
      };

      envA.store.dispatch(envA.itemSlice.actions._updateMonitorLayout(layoutA));
      await waitForSavedLayout(envA, controllerADb, layoutA);
      await controllerADb.replicate.to(controllerBDb);
      const remoteLayoutItem = await controllerBDb.get<DBItem>(itemId);
      expect(remoteLayoutItem.monitorLayout).toEqual(layoutA);
      envB.store.dispatch(envB.itemSlice.actions.bufferRemoteItemUpdate(remoteLayoutItem));
      await flushListenerEffects();

      envB.store.dispatch(envB.itemSlice.actions._updateMonitorLayout(layoutB));
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      const conflicting = envB.store.getState().undoable.present.item;
      expect(conflicting.monitorLayout).toEqual(layoutB);
      expect(conflicting.hasRemoteUpdate).toBe(true);
      expect(conflicting.pendingRemoteItem?.monitorLayout).toEqual(layoutA);
      expect((await controllerBDb.get<DBItem>(itemId)).monitorLayout).toEqual(layoutA);

      envB.store.dispatch(envB.itemSlice.actions.applyPendingRemoteItem());
      await flushListenerEffects();
      expect(envB.store.getState().undoable.present.item.monitorLayout).toEqual(layoutA);
      expect(envB.store.getState().undoable.present.item.pendingRemoteItem).toBeNull();
    } finally {
      sessionA.release();
      sessionB.release();
      envA.deferredMutations.setActiveContentDatabase(null);
      envB.deferredMutations.setActiveContentDatabase(null);
      await controllerADb.destroy();
      await controllerBDb.destroy();
    }
  });
});

describe("custom item autosave integrity against PouchDB", () => {
  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
  const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => { resolve = done; });
    return { promise, resolve };
  };
  const media = (id: string) => ({
    id,
    name: `Media ${id}`,
    type: "image" as const,
    path: `/media/${id}.jpg`,
    format: "jpg",
    width: 1920,
    height: 1080,
    background: `https://media.test/${id}.jpg`,
    thumbnail: `https://media.test/${id}-thumb.jpg`,
    publicId: id,
    createdAt: "created",
    updatedAt: "updated",
  });
  const makeSlides = () => [
    createNewSlide({ type: "Section", name: "Section A", words: ["", "Alpha"] }),
    createNewSlide({ type: "Section", name: "Section B", words: ["", "Bravo"] }),
  ];
  const seedItem = async (database: PouchDB.Database, itemId: string, slides = makeSlides()) => {
    await database.put({
      _id: itemId,
      type: "free",
      docType: "item",
      name: `Custom ${itemId}`,
      slides,
      formattedSections: [],
      shouldSendTo: { projector: true, monitor: true, stream: true },
    } as any);
    return database.get<DBItem>(itemId);
  };
  const openItem = async (
    database: PouchDB.Database,
    itemId: string,
    accountId = "editor-a",
  ) => {
    const env = loadStoreWithItemPersistence(new Map<string, any>(), false, database);
    const owner: ItemContentOwner = {
      scopeId: `${accountId}:church-a:${database.name}`,
      databaseKey: database.name,
      churchId: "church-a",
      accountId,
    };
    const session = env.contentReplicationActivity.beginContentDatabaseSession(database.name);
    session.markInitialReplicationComplete();
    env.globalFireDbInfo.churchId = owner.churchId;
    env.deferredMutations.setActiveContentDatabase(owner, database as never);
    env.store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
    jest.runAllTimers();
    const baseline = await database.get<DBItem>(itemId).catch(async (error: { status?: number }) => {
      if (error.status !== 404) throw error;
      return seedItem(database, itemId);
    });
    env.store.dispatch({
      type: "allDocs/applyItemDocumentChange",
      payload: { id: itemId, doc: baseline },
    });
    env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...baseline, contentOwner: owner }));
    await flushListenerEffects();
    return {
      ...env,
      owner,
      session,
      baseline,
      close: async () => {
        session.release();
        env.deferredMutations.setActiveContentDatabase(null);
        await database.destroy();
      },
    };
  };
  const waitForSaved = async (
    env: ReturnType<typeof loadStoreWithItemPersistence>,
    database: PouchDB.Database,
    itemId: string,
    expected: { name?: string; slides?: unknown[] },
  ) => {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      await flushListenerEffects();
      const persisted = await database.get<DBItem>(itemId);
      const active = env.store.getState().undoable.present.item;
      const matches =
        !active.hasPendingUpdate &&
        (!expected.name || persisted.name === expected.name) &&
        (!expected.slides || JSON.stringify(persisted.slides) === JSON.stringify(expected.slides)) &&
        active.baseItem?._rev === persisted._rev;
      if (matches) return persisted;
      await jest.advanceTimersByTimeAsync(25);
    }
    throw new Error(`Custom item ${itemId} did not finish saving`);
  };
  const waitForItemState = async (
    env: ReturnType<typeof loadStoreWithItemPersistence>,
    predicate: (item: ItemState) => boolean,
    description: string,
  ) => {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      await flushListenerEffects();
      const item = env.store.getState().undoable.present.item as ItemState;
      if (predicate(item)) return item;
      await jest.advanceTimersByTimeAsync(25);
    }
    throw new Error(`Custom item did not reach ${description}`);
  };
  const addMediaSlide = (slides: any[], mediaId: string, index = slides.length) =>
    insertSlidesAt(slides, [createSlideFromMedia(media(mediaId))], index);

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("persists one media insertion, ignores metadata-only cache echoes, and reloads the saved slide", async () => {
    const itemId = `custom-media-${Date.now()}-${Math.random()}`;
    const database = new PouchDB(itemId, { adapter: "idb" });
    const env = await openItem(database, itemId);
    try {
      const slides = addMediaSlide(clone(env.baseline.slides ?? []), "image-one", 1);
      await env.store.dispatch(env.updateSlides({ slides }) as never);

      const beforeEcho = await database.get<DBItem>(itemId);
      const echoResult = await database.put({
        ...beforeEcho,
        updatedAt: "metadata-only-replication-echo",
        updatedBy: "same editor",
      } as any);
      const echo = await database.get<DBItem>(echoResult.id);
      env.store.dispatch({
        type: "allDocs/applyItemDocumentChange",
        payload: { id: itemId, doc: echo },
      });
      await flushListenerEffects();
      await jest.advanceTimersByTimeAsync(10);
      await flushListenerEffects();

      expect(env.store.getState().undoable.present.item.hasRemoteUpdate).toBe(false);
      expect(env.store.getState().undoable.present.item.pendingRemoteItem).toBeNull();
      expect(env.store.getState().undoable.present.item.slides).toEqual(slides);

      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      const saved = await waitForSaved(env, database, itemId, { slides });
      const reloaded = await database.get<DBItem>(itemId);
      expect(reloaded.slides).toEqual(slides);
      expect(reloaded.slides?.[1].boxes?.[0].mediaInfo?.id).toBe("image-one");

      // Release a delayed own-save cache echo after the acknowledgment.
      env.store.dispatch({
        type: "allDocs/applyItemDocumentChange",
        payload: { id: itemId, doc: saved },
      });
      await flushListenerEffects();
      await jest.advanceTimersByTimeAsync(10);
      expect(env.store.getState().undoable.present.item.hasRemoteUpdate).toBe(false);
      expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
    } finally {
      await env.close();
    }
  });

  it("does not turn a delayed Pouch JSON echo into a conflict while a newer custom draft is open", async () => {
    const itemId = `custom-json-echo-${Date.now()}-${Math.random()}`;
    const database = new PouchDB(itemId, { adapter: "idb" });
    const env = await openItem(database, itemId);
    try {
      const firstSlides = clone(env.baseline.slides ?? []);
      firstSlides[0].boxes[0].words = "First saved value";
      firstSlides[0].boxes[0].mediaInfo = undefined;
      await env.store.dispatch(env.updateSlides({ slides: firstSlides }) as never);
      await jest.advanceTimersByTimeAsync(1500);
      const firstSaved = await waitForSaved(env, database, itemId, { slides: firstSlides });
      const delayedEcho = await database.get<DBItem>(itemId);
      expect(delayedEcho._rev).toBe(firstSaved._rev);
      expect(Object.prototype.hasOwnProperty.call(delayedEcho.slides?.[0].boxes?.[0], "mediaInfo"))
        .toBe(false);

      const newerSlides = clone(env.store.getState().undoable.present.item.slides);
      newerSlides[0].boxes[0].words = "Newer value to keep";
      await env.store.dispatch(env.updateSlides({ slides: newerSlides }) as never);
      env.store.dispatch({
        type: "allDocs/applyItemDocumentChange",
        payload: { id: itemId, doc: delayedEcho },
      });
      await flushListenerEffects();

      const duringNewerEdit = env.store.getState().undoable.present.item;
      expect(duringNewerEdit.hasRemoteUpdate).toBe(false);
      expect(duringNewerEdit.hasPendingUpdate).toBe(true);
      expect(duringNewerEdit.slides[0].boxes[0].words).toBe("Newer value to keep");

      await jest.advanceTimersByTimeAsync(1500);
      const saved = await waitForSaved(env, database, itemId, { slides: newerSlides });
      const reloaded = await database.get<DBItem>(itemId);
      expect(saved.slides).toEqual(newerSlides);
      expect(reloaded.slides?.[0].boxes?.[0].words).toBe("Newer value to keep");
    } finally {
      await env.close();
    }
  });

  it("saves a custom box insertion without treating its derived monitor layout as remote", async () => {
    const itemId = `custom-add-box-${Date.now()}-${Math.random()}`;
    const database = new PouchDB(itemId, { adapter: "idb" });
    const originalSlides = [{
      id: "slide-a",
      name: "Section A",
      type: "Section",
      boxes: [{ id: "box-a", words: "Original", width: 100, height: 100 }],
    }];
    await seedItem(database, itemId, originalSlides as any);
    const env = await openItem(database, itemId);
    try {
      expect(env.baseline.monitorLayout).toBeUndefined();
      expect(env.store.getState().undoable.present.item.baseItem?.monitorLayout).toBeDefined();

      const addedBox = createBox({ words: "Added box", width: 75, height: 75, x: 12.5, y: 12.5 });
      await env.store.dispatch(env.updateBoxes({
        boxes: [...originalSlides[0].boxes, addedBox],
      }) as never);
      await jest.advanceTimersByTimeAsync(1500);
      const persisted = await waitForSaved(env, database, itemId, {});

      expect(persisted.slides?.[0].boxes).toHaveLength(2);
      expect(persisted.slides?.[0].boxes?.[1].words).toBe("Added box");
      expect(env.store.getState().undoable.present.item.hasRemoteUpdate).toBe(false);
      expect((await database.get<DBItem>(itemId)).slides?.[0].boxes).toHaveLength(2);
    } finally {
      await env.close();
    }
  });

  it("keeps rapid media insertions in order when the first Pouch write is still in flight", async () => {
    const itemId = `custom-media-rapid-${Date.now()}-${Math.random()}`;
    const database = new PouchDB(itemId, { adapter: "idb" });
    const env = await openItem(database, itemId);
    const firstPutStarted = deferred<void>();
    const releaseFirstPut = deferred<void>();
    const secondPutStarted = deferred<void>();
    const releaseSecondPut = deferred<void>();
    const realPut = database.put.bind(database);
    let itemPutCount = 0;
    jest.spyOn(database, "put").mockImplementation(async (document: any) => {
      if (document._id === itemId && itemPutCount === 0) {
        itemPutCount += 1;
        firstPutStarted.resolve();
        await releaseFirstPut.promise;
      } else if (document._id === itemId && itemPutCount === 1) {
        itemPutCount += 1;
        secondPutStarted.resolve();
        await releaseSecondPut.promise;
      }
      return realPut(document);
    });

    try {
      const firstSlides = addMediaSlide(clone(env.baseline.slides ?? []), "image-one");
      await env.store.dispatch(env.updateSlides({ slides: firstSlides }) as never);
      await jest.advanceTimersByTimeAsync(1500);
      await firstPutStarted.promise;

      const secondSlides = addMediaSlide(clone(env.store.getState().undoable.present.item.slides), "image-two");
      await env.store.dispatch(env.updateSlides({ slides: secondSlides }) as never);
      const thirdSlides = addMediaSlide(clone(env.store.getState().undoable.present.item.slides), "image-three");
      await env.store.dispatch(env.updateSlides({ slides: thirdSlides }) as never);
      await jest.advanceTimersByTimeAsync(1500);
      releaseFirstPut.resolve();
      await flushListenerEffects();
      await secondPutStarted.promise;

      // The first save is now acknowledged, but the newer save is still in
      // flight. Deliver its delayed cache echo while Redux still has the older
      // baseItem; the acknowledged autosave baseline must prevent a false conflict.
      const firstSaveEcho = await database.get<DBItem>(itemId);
      expect(env.store.getState().undoable.present.item.baseItem?._rev).toBe(env.baseline._rev);
      expect(firstSaveEcho._rev).not.toBe(env.baseline._rev);
      env.store.dispatch({
        type: "allDocs/applyItemDocumentChange",
        payload: { id: itemId, doc: firstSaveEcho },
      });
      await flushListenerEffects();
      expect(env.store.getState().undoable.present.item.hasRemoteUpdate).toBe(false);
      expect(env.store.getState().undoable.present.item.pendingRemoteItem).toBeNull();
      expect(env.store.getState().undoable.present.item.slides).toEqual(thirdSlides);

      releaseSecondPut.resolve();
      await flushListenerEffects();

      const persisted = await waitForSaved(env, database, itemId, { slides: thirdSlides });
      expect(persisted.slides?.map((slide) => slide.boxes?.[0].mediaInfo?.id).filter(Boolean))
        .toEqual(["image-one", "image-two", "image-three"]);
    } finally {
      releaseFirstPut.resolve();
      releaseSecondPut.resolve();
      await env.close();
    }
  });

  it("re-reads and merges a non-overlapping Pouch revision race", async () => {
    const itemId = `custom-race-merge-${Date.now()}-${Math.random()}`;
    const database = new PouchDB(itemId, { adapter: "idb" });
    const env = await openItem(database, itemId);
    const realPut = database.put.bind(database);
    let introducedRace = false;
    jest.spyOn(database, "put").mockImplementation(async (document: any) => {
      if (document._id === itemId && !introducedRace) {
        introducedRace = true;
        const current = await database.get<DBItem>(itemId);
        await realPut({ ...current, name: "Remote rename" } as any);
      }
      return realPut(document);
    });

    try {
      const slides = addMediaSlide(clone(env.baseline.slides ?? []), "image-local");
      await env.store.dispatch(env.updateSlides({ slides }) as never);
      await jest.advanceTimersByTimeAsync(1500);
      const persisted = await waitForSaved(env, database, itemId, {
        name: "Remote rename",
        slides,
      });

      expect(introducedRace).toBe(true);
      expect(persisted.name).toBe("Remote rename");
      expect(persisted.slides).toEqual(slides);
      expect(env.store.getState().undoable.present.item.hasRemoteUpdate).toBe(false);
      expect(env.store.getState().undoable.present.item.itemPersistenceError).toBeNull();
    } finally {
      await env.close();
    }
  });

  it("keeps an overlapping revision race for review and saves Keep Editing Mine once", async () => {
    const itemId = `custom-race-conflict-${Date.now()}-${Math.random()}`;
    const database = new PouchDB(itemId, { adapter: "idb" });
    const env = await openItem(database, itemId);
    const baseSlides = clone(env.baseline.slides ?? []);
    const remoteSlides = [...baseSlides, createNewSlide({ type: "Section", name: "Remote", words: ["", "Remote"] })];
    const localSlides = addMediaSlide(baseSlides, "image-local");
    const realPut = database.put.bind(database);
    let introducedRace = false;
    jest.spyOn(database, "put").mockImplementation(async (document: any) => {
      if (document._id === itemId && !introducedRace) {
        introducedRace = true;
        const current = await database.get<DBItem>(itemId);
        await realPut({ ...current, slides: remoteSlides } as any);
      }
      return realPut(document);
    });

    try {
      await env.store.dispatch(env.updateSlides({ slides: localSlides }) as never);
      await jest.advanceTimersByTimeAsync(1500);
      const conflicted = await waitForItemState(
        env,
        (item) => !!item.hasRemoteUpdate,
        "remote conflict review",
      );
      expect(conflicted.hasRemoteUpdate).toBe(true);
      expect(conflicted.hasPendingUpdate).toBe(true);
      expect(conflicted.slides).toEqual(localSlides);
      expect(conflicted.pendingRemoteItem?.slides).toEqual(remoteSlides);
      expect((await database.get<DBItem>(itemId)).slides).toEqual(remoteSlides);

      env.store.dispatch(env.itemSlice.actions.keepLocalItemChanges());
      await jest.advanceTimersByTimeAsync(1500);
      const persisted = await waitForSaved(env, database, itemId, { slides: localSlides });
      expect(persisted.slides).toEqual(localSlides);
      expect(env.store.getState().undoable.present.item.hasRemoteUpdate).toBe(false);

      env.store.dispatch({
        type: "allDocs/applyItemDocumentChange",
        payload: { id: itemId, doc: persisted },
      });
      await flushListenerEffects();
      await jest.advanceTimersByTimeAsync(10);
      expect(env.store.getState().undoable.present.item.hasRemoteUpdate).toBe(false);
      expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
    } finally {
      await env.close();
    }
  });

  it("preserves a failed draft and lets the operator retry the write", async () => {
    const itemId = `custom-save-retry-${Date.now()}-${Math.random()}`;
    const database = new PouchDB(itemId, { adapter: "idb" });
    const env = await openItem(database, itemId);
    const before = clone(env.baseline.slides ?? []);
    const slides = addMediaSlide(before, "image-retry");
    const realPut = database.put.bind(database);
    let failed = false;
    jest.spyOn(database, "put").mockImplementation(async (document: any) => {
      if (document._id === itemId && !failed) {
        failed = true;
        throw Object.assign(new Error("write interrupted"), { status: 500 });
      }
      return realPut(document);
    });

    try {
      await env.store.dispatch(env.updateSlides({ slides }) as never);
      await jest.advanceTimersByTimeAsync(1500);
      await waitForItemState(
        env,
        (item) => item.itemPersistenceError != null,
        "recoverable save error",
      );

      expect(failed).toBe(true);
      expect((await database.get<DBItem>(itemId)).slides).toEqual(before);
      expect(env.store.getState().undoable.present.item.slides).toEqual(slides);
      expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(true);
      expect(env.store.getState().undoable.present.item.itemPersistenceError).not.toBeNull();

      env.store.dispatch(env.itemSlice.actions.retryItemSave());
      await flushListenerEffects();
      const persisted = await waitForSaved(env, database, itemId, { slides });
      expect(persisted.slides).toEqual(slides);
      expect(env.store.getState().undoable.present.item.itemPersistenceError).toBeNull();
    } finally {
      await env.close();
    }
  });

  it("persists custom rename, reorder, delete, formatting, background, Undo, and Redo", async () => {
    const itemId = `custom-workflows-${Date.now()}-${Math.random()}`;
    const initialSlides = [
      createNewSlide({ type: "Section", name: "One", words: ["", "One"] }),
      createNewSlide({ type: "Section", name: "Two", words: ["", "Two"] }),
      createNewSlide({ type: "Section", name: "Three", words: ["", "Three"] }),
    ];
    const database = new PouchDB(itemId, { adapter: "idb" });
    await seedItem(database, itemId, initialSlides);
    const env = await openItem(database, itemId);
    const persistSlides = async (slides: any[]) => {
      await env.store.dispatch(env.updateSlides({ slides }) as never);
      await jest.advanceTimersByTimeAsync(1500);
      return waitForSaved(env, database, itemId, { slides });
    };

    try {
      env.store.dispatch(env.itemSlice.actions._setName("Renamed custom item"));
      await jest.advanceTimersByTimeAsync(1500);
      await waitForSaved(env, database, itemId, { name: "Renamed custom item" });

      const reordered = [initialSlides[2], initialSlides[0], initialSlides[1]];
      await persistSlides(reordered);
      expect((await database.get<DBItem>(itemId)).slides?.map((slide) => slide.name))
        .toEqual(["Three", "One", "Two"]);

      const deleted = [reordered[0], reordered[2]];
      await persistSlides(deleted);
      expect((await database.get<DBItem>(itemId)).slides).toEqual(deleted);

      const formatted = clone(deleted);
      formatted[1].boxes[1].isBold = true;
      formatted[1].boxes[1].fontSize = 54;
      await persistSlides(formatted);
      expect((await database.get<DBItem>(itemId)).slides?.[1].boxes[1])
        .toEqual(expect.objectContaining({ isBold: true, fontSize: 54 }));

      const formattedAt = Date.now();
      jest.setSystemTime(formattedAt + 1000);
      env.store.dispatch({ type: "@@redux-undo/UNDO" });
      await jest.advanceTimersByTimeAsync(1500);
      const undone = await waitForSaved(env, database, itemId, { slides: deleted });
      expect(undone.slides).toEqual(deleted);

      jest.setSystemTime(formattedAt + 2000);
      env.store.dispatch({ type: "@@redux-undo/REDO" });
      await jest.advanceTimersByTimeAsync(1500);
      const redone = await waitForSaved(env, database, itemId, { slides: formatted });
      expect(redone.slides).toEqual(formatted);

      const withBackground = clone(formatted);
      withBackground[0].boxes[0].background = "https://media.test/background.jpg";
      await persistSlides(withBackground);
      expect((await database.get<DBItem>(itemId)).slides?.[0].boxes[0].background)
        .toBe("https://media.test/background.jpg");
    } finally {
      await env.close();
    }
  });

  it("saves pending edits for item A under A while item B is edited", async () => {
    const itemIdA = `custom-switch-a-${Date.now()}-${Math.random()}`;
    const itemIdB = `${itemIdA}-b`;
    const database = new PouchDB(itemIdA, { adapter: "idb" });
    const baselineA = await seedItem(database, itemIdA);
    const baselineB = await seedItem(database, itemIdB);
    const env = await openItem(database, itemIdA);

    try {
      const slidesA = addMediaSlide(clone(baselineA.slides ?? []), "image-a");
      await env.store.dispatch(env.updateSlides({ slides: slidesA }) as never);
      env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...baselineB, contentOwner: env.owner }));
      const slidesB = addMediaSlide(clone(baselineB.slides ?? []), "image-b");
      await env.store.dispatch(env.updateSlides({ slides: slidesB }) as never);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();

      const persistedA = await database.get<DBItem>(itemIdA);
      const persistedB = await waitForSaved(env, database, itemIdB, { slides: slidesB });
      expect(persistedA.slides).toEqual(slidesA);
      expect(persistedB.slides).toEqual(slidesB);
      expect(env.store.getState().undoable.present.item._id).toBe(itemIdB);
    } finally {
      await env.close();
    }
  });

  it("does not recreate a remotely deleted custom item from a stale autosave", async () => {
    const itemId = `custom-delete-race-${Date.now()}-${Math.random()}`;
    const databaseA = new PouchDB(`${itemId}-a`, { adapter: "idb" });
    const databaseB = new PouchDB(`${itemId}-b`, { adapter: "idb" });
    await seedItem(databaseA, itemId);
    await databaseA.replicate.to(databaseB);
    const env = await openItem(databaseA, itemId);
    const realPut = databaseA.put.bind(databaseA);
    const localItemPuts = jest.spyOn(databaseA, "put").mockImplementation((document: any) => realPut(document));

    try {
      env.store.dispatch(env.itemSlice.actions._setName("Stale local draft"));
      await flushListenerEffects();

      const peerWinner = await databaseB.get<DBItem>(itemId);
      await databaseB.remove(peerWinner);
      await databaseB.replicate.to(databaseA);
      await jest.advanceTimersByTimeAsync(1500);
      await waitForItemState(
        env,
        (item) => item.itemPersistenceError != null,
        "a missing-document save error",
      );

      await expect(databaseA.get(itemId)).rejects.toMatchObject({ status: 404 });
      expect(localItemPuts.mock.calls.filter(([document]) => document._id === itemId)).toHaveLength(0);
      expect(env.store.getState().undoable.present.item).toMatchObject({
        name: "Stale local draft",
        hasPendingUpdate: true,
      });
    } finally {
      await env.close();
      await databaseB.destroy();
    }
  });

  it("converges clean editors to PouchDB's winning revision after independent offline saves", async () => {
    jest.useRealTimers();
    const itemId = `custom-two-controllers-${Date.now()}-${Math.random()}`;
    const databaseA = new PouchDB(`${itemId}-a`, { adapter: "idb" });
    const databaseB = new PouchDB(`${itemId}-b`, { adapter: "idb" });
    const envA = loadStoreWithItemPersistence(new Map<string, any>(), false, databaseA);
    const envB = loadStoreWithItemPersistence(new Map<string, any>(), false, databaseB);
    const ownerA: ItemContentOwner = {
      scopeId: `controller-a:church-a:${databaseA.name}`,
      databaseKey: databaseA.name,
      churchId: "church-a",
      accountId: "controller-a",
    };
    const ownerB: ItemContentOwner = {
      scopeId: `controller-b:church-a:${databaseB.name}`,
      databaseKey: databaseB.name,
      churchId: "church-a",
      accountId: "controller-b",
    };
    const sessionA = envA.contentReplicationActivity.beginContentDatabaseSession(databaseA.name);
    const sessionB = envB.contentReplicationActivity.beginContentDatabaseSession(databaseB.name);
    const baseline = await seedItem(databaseA, itemId);
    await databaseA.replicate.to(databaseB);
    const baseB = await databaseB.get<DBItem>(itemId);
    envA.globalFireDbInfo.churchId = ownerA.churchId;
    envB.globalFireDbInfo.churchId = ownerB.churchId;
    envA.deferredMutations.setActiveContentDatabase(ownerA, databaseA as never);
    envB.deferredMutations.setActiveContentDatabase(ownerB, databaseB as never);
    envA.store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
    envB.store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
    envA.store.dispatch(envA.itemSlice.actions.setActiveItem({ ...baseline, contentOwner: ownerA }));
    envB.store.dispatch(envB.itemSlice.actions.setActiveItem({ ...baseB, contentOwner: ownerB }));
    const localSlidesA = clone(baseline.slides ?? []);
    localSlidesA[0].boxes[1].words = "Controller A edit";
    const localSlidesB = clone(baseB.slides ?? []);
    localSlidesB[0].boxes[1].words = "Controller B edit";

    const waitForRealSave = async (env: ReturnType<typeof loadStoreWithItemPersistence>, db: PouchDB.Database, slides: any[]) => {
      for (let attempt = 0; attempt < 300; attempt += 1) {
        await flushListenerEffects();
        const persisted = await db.get<DBItem>(itemId);
        const current = env.store.getState().undoable.present.item;
        if (!current.hasPendingUpdate && JSON.stringify(persisted.slides) === JSON.stringify(slides)) return persisted;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error("Controller item save did not finish");
    };
    const waitForWinner = async (env: ReturnType<typeof loadStoreWithItemPersistence>, revision: string) => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        await flushListenerEffects();
        if (env.store.getState().undoable.present.item.baseItem?._rev === revision) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error("Controller did not adopt the Pouch winning revision");
    };

    try {
      await envA.store.dispatch(envA.updateSlides({ slides: localSlidesA }) as never);
      await envB.store.dispatch(envB.updateSlides({ slides: localSlidesB }) as never);
      await Promise.all([
        waitForRealSave(envA, databaseA, localSlidesA),
        waitForRealSave(envB, databaseB, localSlidesB),
      ]);

      await databaseA.replicate.to(databaseB);
      await databaseB.replicate.to(databaseA);
      const winnerA = await databaseA.get<DBItem & { _conflicts?: string[] }>(itemId, { conflicts: true });
      const winnerB = await databaseB.get<DBItem & { _conflicts?: string[] }>(itemId, { conflicts: true });
      expect(winnerA._conflicts).toHaveLength(1);
      expect(winnerB._conflicts).toHaveLength(1);
      expect(winnerA._rev).toBe(winnerB._rev);
      const { _conflicts: _conflictsA, ...visibleA } = winnerA;
      const { _conflicts: _conflictsB, ...visibleB } = winnerB;
      envA.store.dispatch({ type: "allDocs/applyItemDocumentChange", payload: { id: itemId, doc: visibleA } });
      envB.store.dispatch({ type: "allDocs/applyItemDocumentChange", payload: { id: itemId, doc: visibleB } });
      await Promise.all([waitForWinner(envA, winnerA._rev!), waitForWinner(envB, winnerB._rev!)]);

      expect(envA.store.getState().undoable.present.item.slides).toEqual(winnerA.slides);
      expect(envB.store.getState().undoable.present.item.slides).toEqual(winnerB.slides);
      expect(envA.store.getState().undoable.present.item.hasRemoteUpdate).toBe(false);
      expect(envB.store.getState().undoable.present.item.hasRemoteUpdate).toBe(false);
      expect(envA.store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
      expect(envB.store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
      expect(envA.store.getState().undoable.present.item.pendingRemoteItem).toBeNull();
      expect(envB.store.getState().undoable.present.item.pendingRemoteItem).toBeNull();
    } finally {
      sessionA.release();
      sessionB.release();
      envA.deferredMutations.setActiveContentDatabase(null);
      envB.deferredMutations.setActiveContentDatabase(null);
      await databaseA.destroy();
      await databaseB.destroy();
    }
  });

  it("saves custom edits over historical leaves without a false conflict or extra revision", async () => {
    const itemId = `custom-historical-leaf-${Date.now()}-${Math.random()}`;
    const database = new PouchDB(itemId, { adapter: "idb" });
    const env = loadStoreWithItemPersistence(new Map<string, any>(), false, database);
    const owner: ItemContentOwner = {
      scopeId: `controller-a:church-a:${database.name}`,
      databaseKey: database.name,
      churchId: "church-a",
      accountId: "controller-a",
    };
    const session = env.contentReplicationActivity.beginContentDatabaseSession(database.name);
    const baseline = await seedItem(database, itemId);
    env.globalFireDbInfo.churchId = owner.churchId;
    env.deferredMutations.setActiveContentDatabase(owner, database as never);
    env.store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
    env.store.dispatch({ type: "allDocs/applyItemDocumentChange", payload: { id: itemId, doc: baseline } });
    env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...baseline, contentOwner: owner }));
    await flushListenerEffects();

    // Seed two real Pouch leaves from the same parent. They differ only in
    // audit metadata, so no persisted editor field conflicts with the baseline.
    const parentHash = baseline._rev!.split("-")[1];
    const branch = (revision: string, updatedAt: string) => ({
      ...baseline,
      _rev: `2-${revision}`,
      _revisions: { start: 2, ids: [revision, parentHash] },
      updatedAt,
    });
    await database.bulkDocs([
      branch("auditwinner", "2026-11-01T00:00:00.000Z"),
      branch("auditloser", "2026-11-02T00:00:00.000Z"),
    ] as any, { new_edits: false } as any);
    const conflictHead = await database.get<DBItem & { _conflicts?: string[] }>(itemId, { conflicts: true });
    expect(conflictHead._conflicts?.length).toBeGreaterThan(0);
    const { _conflicts: _ignoredConflicts, ...winner } = conflictHead;

    const reads: boolean[] = [];
    const realGet = database.get.bind(database);
    jest.spyOn(database, "get").mockImplementation(((id: string, options?: { conflicts?: boolean }) => {
      if (id === itemId) reads.push(Boolean(options?.conflicts));
      return realGet(id, options as any);
    }) as any);
    env.store.dispatch({ type: "allDocs/applyItemDocumentChange", payload: { id: itemId, doc: winner } });
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await flushListenerEffects();
      if (env.store.getState().undoable.present.item.baseItem?._rev === winner._rev) break;
      await jest.advanceTimersByTimeAsync(25);
    }
    expect(env.store.getState().undoable.present.item.hasRemoteUpdate).toBe(false);
    expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
    expect(env.store.getState().undoable.present.item.baseItem?._rev).toBe(winner._rev);
    expect(reads).toEqual([false]);

    const sequenceBeforeSave = (await database.info()).update_seq;
    const realPut = database.put.bind(database);
    const writes = jest.spyOn(database, "put").mockImplementation((document: any) => realPut(document));
    env.store.dispatch(env.itemSlice.actions._setName("Ordinary rename"));
    expect(env.store.getState().undoable.present.item).toMatchObject({
      name: "Ordinary rename",
      hasPendingUpdate: true,
    });
    await flushListenerEffects();
    await jest.advanceTimersByTimeAsync(1500);
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await flushListenerEffects();
      if (!env.store.getState().undoable.present.item.hasPendingUpdate) break;
      await jest.advanceTimersByTimeAsync(25);
    }
    expect(writes).toHaveBeenCalledTimes(1);
    expect(env.store.getState().undoable.present.item.hasRemoteUpdate).toBe(false);
    expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
    expect(reads).toEqual([false, false, false]);
    const saved = await database.get<DBItem>(itemId);
    expect(saved.name).toBe("Ordinary rename");
    expect(Number(saved._rev!.split("-")[0])).toBe(Number(winner._rev!.split("-")[0]) + 1);
    const authoredChanges = await database.changes({
      since: sequenceBeforeSave,
      include_docs: true,
    });
    expect(authoredChanges.results.filter((change) => change.id === itemId)).toHaveLength(1);

    const afterHead = await database.get<DBItem & { _conflicts?: string[] }>(itemId, { conflicts: true });
    expect(afterHead._conflicts?.sort()).toEqual(conflictHead._conflicts?.sort());

    const beforeNoOpRevision = saved._rev;
    const sequenceBeforeNoOp = (await database.info()).update_seq;
    env.store.dispatch(env.itemSlice.actions.forceUpdate());
    await flushListenerEffects();
    await jest.advanceTimersByTimeAsync(1500);
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await flushListenerEffects();
      if (!env.store.getState().undoable.present.item.hasPendingUpdate) break;
      await jest.advanceTimersByTimeAsync(25);
    }
    expect(writes).toHaveBeenCalledTimes(1);
    expect((await database.get<DBItem>(itemId))._rev).toBe(beforeNoOpRevision);
    expect((await database.info()).update_seq).toBe(sequenceBeforeNoOp);

    session.release();
    env.deferredMutations.setActiveContentDatabase(null);
    await database.destroy();
  });

  it("acknowledges a peer revision that already contains the pending custom draft", async () => {
    jest.useRealTimers();
    const itemId = `custom-peer-ack-${Date.now()}-${Math.random()}`;
    const databaseA = new PouchDB(`${itemId}-a`, { adapter: "idb" });
    const databaseB = new PouchDB(`${itemId}-b`, { adapter: "idb" });
    const env = loadStoreWithItemPersistence(new Map<string, any>(), false, databaseA);
    const owner: ItemContentOwner = {
      scopeId: `controller-a:church-a:${databaseA.name}`,
      databaseKey: databaseA.name,
      churchId: "church-a",
      accountId: "controller-a",
    };
    const session = env.contentReplicationActivity.beginContentDatabaseSession(databaseA.name);
    const baseline = await seedItem(databaseA, itemId);
    await databaseA.replicate.to(databaseB);
    const peerBaseline = await databaseB.get<DBItem>(itemId);
    env.globalFireDbInfo.churchId = owner.churchId;
    env.deferredMutations.setActiveContentDatabase(owner, databaseA as never);
    env.store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
    env.store.dispatch({ type: "allDocs/applyItemDocumentChange", payload: { id: itemId, doc: baseline } });
    env.store.dispatch(env.itemSlice.actions.setActiveItem({ ...baseline, contentOwner: owner }));
    await flushListenerEffects();

    const realPut = databaseA.put.bind(databaseA);
    const authoredPuts = jest.spyOn(databaseA, "put").mockImplementation((document: any) => realPut(document));
    const draftName = "Saved by the peer first";
    env.store.dispatch(env.itemSlice.actions._setName(draftName));
    await flushListenerEffects();
    const sequenceBeforePeerRevision = (await databaseA.info()).update_seq;
    await databaseB.put({ ...peerBaseline, name: draftName } as any);
    await databaseB.replicate.to(databaseA);
    const peerWinner = await databaseA.get<DBItem>(itemId);
    const receivedChanges = await databaseA.changes({
      since: sequenceBeforePeerRevision,
      include_docs: true,
    });
    env.store.dispatch({ type: "allDocs/applyItemDocumentChange", payload: { id: itemId, doc: peerWinner } });

    for (let attempt = 0; attempt < 220; attempt += 1) {
      await flushListenerEffects();
      const active = env.store.getState().undoable.present.item;
      if (!active.hasPendingUpdate && active.baseItem?._rev === peerWinner._rev) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    expect(authoredPuts.mock.calls.filter(([document]) => document._id === itemId)).toHaveLength(0);
    expect(env.store.getState().undoable.present.item.name).toBe(draftName);
    expect(env.store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
    expect(env.store.getState().undoable.present.item.hasRemoteUpdate).toBe(false);
    expect(env.store.getState().undoable.present.item.baseItem?._rev).toBe(peerWinner._rev);
    expect((await databaseA.get<DBItem>(itemId))._rev).toBe(peerWinner._rev);
    expect(receivedChanges.results.filter((change) => change.id === itemId)).toHaveLength(1);

    session.release();
    env.deferredMutations.setActiveContentDatabase(null);
    await databaseA.destroy();
    await databaseB.destroy();
  });
});

// Item persistence regressions cover editor intent through PouchDB writes and
// synchronization events, including the former false-conflict cases.
describe("item content integrity investigation", () => {
  const fixture = (id: string, type = "song") => createSongDoc({
    _id: id, _rev: "1-original", name: id, type,
    slides: [createScreenSlide(id + "-slide", id + " exclusive words")],
    arrangements: type === "song" ? [{
      id: id + "-arrangement", name: "Master",
      monitorLayout: { currentFontSizePx: 300, nextFontSizePx: 300 },
      slides: [createScreenSlide(id + "-arr-slide", id + " exclusive words")],
      formattedLyrics: [{ id: id + "-section", type: "Verse", name: "Verse",
        words: id + " exclusive words", slideSpan: 1 }],
      songOrder: [{ id: id + "-order", name: "Verse" }],
    }] : [],
  });
  type Fixture = ReturnType<typeof fixture> & { _rev?: string; formattedSections?: unknown; songAudio?: ReturnType<typeof createSongAudio> };
  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
  const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => { resolve = done; });
    return { promise, resolve };
  };
  const setup = () => {
    const runtime = loadStoreWithItemPersistence();
    const docs = new Map<string, Fixture>([
      ["song-A", fixture("song-A")], ["song-B", fixture("song-B")],
      ["free-A", { ...fixture("free-A", "free"),
        formattedSections: [{ sectionNum: 1, words: "free-A exclusive words", slideSpan: 1 }] }],
      ["free-B", fixture("free-B", "free")],
    ]);
    runtime.db.get.mockImplementation(async (id: string) => {
      const document = docs.get(id);
      if (!document) {
        throw Object.assign(new Error(`missing ${id}`), { status: 404, name: "not_found" });
      }
      return clone(document);
    });
    const commit = async (doc: Fixture) => {
      const current = docs.get(doc._id);
      if (current?._rev !== doc._rev) throw Object.assign(new Error("conflict"), { status: 409 });
      const rev = String(Number(current?._rev?.split("-")[0] ?? 0) + 1) + "-written";
      docs.set(doc._id, clone({ ...doc, _rev: rev }));
      return { ok: true, id: doc._id, rev };
    };
    runtime.db.put.mockImplementation(commit);
    const select = (id: string) => runtime.store.dispatch(
      runtime.itemSlice.actions.setActiveItem(clone(docs.get(id))),
    );
    const edit = (name: string) => runtime.store.dispatch(runtime.itemSlice.actions._setName(name));
    const tick = async () => { await jest.advanceTimersByTimeAsync(1500); await flushListenerEffects(); };
    return { ...runtime, docs, select, edit, tick, commit };
  };
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("persists slide loop overrides to the original item after navigation and restores both settings", async () => {
    const { docs, select, tick, store, updateSlideVideoBackgroundLoop, updateSlideVideoBackgroundSendMode } = setup();
    const beforeB = clone(docs.get("song-B"));
    select("song-A");
    await store.dispatch(updateSlideVideoBackgroundLoop({ loop: false }));
    await store.dispatch(updateSlideVideoBackgroundSendMode({ mode: "restart" }));
    select("song-B");
    await tick();
    expect(docs.get("song-A")).toMatchObject({
      arrangements: [expect.objectContaining({ slides: [expect.objectContaining({ videoBackgroundLoop: false, videoBackgroundSendMode: "restart" })] })],
    });
    expect(docs.get("song-A")).not.toHaveProperty("slides");
    expect(docs.get("song-B")).toEqual(beforeB);
    select("song-A");
    expect(store.getState().undoable.present.item.slides).toEqual([]);
    expect(store.getState().undoable.present.item.arrangements[0].slides[0]).toMatchObject({ videoBackgroundLoop: false, videoBackgroundSendMode: "restart" });
    await store.dispatch(updateSlideVideoBackgroundLoop({ loop: true }));
    await tick();
    expect(docs.get("song-A")).toMatchObject({ arrangements: [expect.objectContaining({ slides: [expect.objectContaining({ videoBackgroundLoop: true, videoBackgroundSendMode: "restart" })] })] });
    expect(docs.get("song-A")).not.toHaveProperty("slides");
  });

  it("preserves newer unsaved input through an earlier local Pouch change and save acknowledgment", async () => {
    const { select, edit, tick, db, commit, store, docs } = setup();
    const held = deferred<void>();
    db.put.mockImplementationOnce(async (doc: Fixture) => {
      const result = await commit(doc);
      await held.promise;
      store.dispatch({ type: "allDocs/applyItemDocumentChange", payload: { id: doc._id, doc: docs.get(doc._id) } });
      return result;
    });
    select("song-A");
    edit("First edit");
    await tick();
    edit("Newer unsaved edit");
    held.resolve();
    await flushListenerEffects();
    expect(store.getState().undoable.present.item.name).toBe("Newer unsaved edit");
    await tick();
    expect(docs.get("song-A")?.name).toBe("Newer unsaved edit");
    expect(store.getState().undoable.present.item.hasRemoteUpdate).toBe(false);
  });

  it("saves captured A under A after switching to B during debounce", async () => {
    const { docs, select, edit, tick, db } = setup();
    const beforeB = clone(docs.get("song-B"));
    select("song-A"); edit("A edited"); select("song-B");
    await tick();
    expect(docs.get("song-A")?.name).toBe("A edited");
    expect(docs.get("song-B")).toEqual(beforeB);
    expect(db.get).toHaveBeenCalledWith("song-A");
    expect(db.get).not.toHaveBeenCalledWith("song-B");
  });

  it("saves pending A edits under A when an edit of B starts another autosave", async () => {
    const { docs, select, edit, tick } = setup();
    select("song-A"); edit("A lost"); select("song-B"); edit("B edited");
    await tick();
    expect(docs.get("song-A")?.name).toBe("A lost");
    expect(docs.get("song-B")?.name).toBe("B edited");
    expect(docs.get("song-B")?.arrangements).toEqual(fixture("song-B").arrangements);
  });

  it("finishes an initiated A put under A without reconciling B", async () => {
    const { docs, select, edit, tick, db, commit, store, postMessage } = setup();
    const held = deferred<void>();
    db.put.mockImplementation(async (doc: Fixture) => { await held.promise; return commit(doc); });
    select("song-A"); edit("A in flight"); await tick();
    expect(db.put).toHaveBeenCalledTimes(1);
    select("song-B"); held.resolve(); await flushListenerEffects(); await flushListenerEffects();
    expect(docs.get("song-A")?.name).toBe("A in flight");
    expect(docs.get("song-B")?.name).toBe("song-B");
    expect(store.getState().undoable.present.item._id).toBe("song-B");
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("finishes A after its delayed get resolves while B starts a newer save", async () => {
    const { docs, select, edit, tick, db } = setup();
    const held = deferred<Fixture>();
    let heldARead = false;
    db.get.mockImplementation((id: string) => {
      if (id === "song-A" && !heldARead) {
        heldARead = true;
        return held.promise;
      }
      const document = docs.get(id);
      if (!document) {
        return Promise.reject(Object.assign(new Error(`missing ${id}`), { status: 404, name: "not_found" }));
      }
      return Promise.resolve(clone(document));
    });
    select("song-A"); edit("A canceled"); await tick();
    select("song-B"); edit("B saved");
    held.resolve(clone(docs.get("song-A")!)); await flushListenerEffects();
    await tick();
    expect(docs.get("song-A")?.name).toBe("A canceled");
    expect(docs.get("song-B")?.name).toBe("B saved");
    expect(db.put).toHaveBeenCalledTimes(2);
    expect(db.put).toHaveBeenCalledWith(expect.objectContaining({ _id: "song-A" }));
    expect(db.put).toHaveBeenCalledWith(expect.objectContaining({ _id: "song-B" }));
  });

  it("does not inherit stale free-A sections when free-B has none", async () => {
    const { docs, select, edit, tick } = setup();
    select("free-A"); select("free-B"); edit("B renamed");
    await tick();
    expect(docs.get("free-B")?.formattedSections).not.toEqual(docs.get("free-A")?.formattedSections);
    expect(docs.get("free-B")?.formattedSections).toBeUndefined();
    expect(docs.get("free-B")?.slides).toEqual(fixture("free-B", "free").slides);
  });

  it("keeps custom sections with their custom item across song navigation", async () => {
    const { docs, select, edit, tick } = setup();
    select("free-A"); select("song-A"); edit("Song renamed"); await tick();
    expect(docs.get("song-A")?.formattedSections).toBeUndefined();
    expect(docs.get("song-A")?.arrangements).toEqual(fixture("song-A").arrangements);
    select("free-B"); edit("Free renamed"); await tick();
    expect(docs.get("free-B")?.formattedSections).toBeUndefined();
    expect(docs.get("free-B")?.formattedSections).not.toEqual(docs.get("free-A")?.formattedSections);
  });

  it("preserves a second client's content when a local name edit saves", async () => {
    const { docs, select, edit, tick } = setup();
    select("song-A"); edit("Local rename");
    const remote = { ...fixture("song-A"), _rev: "2-remote",
      arrangements: fixture("song-B").arrangements };
    docs.set("song-A", remote);
    await tick();
    expect(docs.get("song-A")?.arrangements).toEqual(remote.arrangements);
    expect(docs.get("song-A")?.name).toBe("Local rename");
    expect(docs.get("song-A")?._rev).not.toBe(remote._rev);
    expect(docs.get("song-B")?.arrangements).toEqual(fixture("song-B").arrangements);
  });

  it.each([["attach", "keep"], ["remove", "keep"], ["attach", "remote"], ["remove", "remote"]])("protects B's lyrics after A's %s audio write before the %s decision", async (operation, decision) => {
    const { docs, select, tick, store, itemSlice, db } = setup();
    const audioModule = await import("../utils/persistSongAudioAttachment");
    select("song-A");
    const baseline = clone(store.getState().undoable.present.item.baseItem);
    const local = [{ id: "song-A-arrangement", name: "Master", slides: [],
      formattedLyrics: [{ id: "song-A-section", type: "Verse", name: "Verse", words: "A local lyrics", slideSpan: 1 }],
      songOrder: [{ id: "song-A-order", name: "Verse" }],
    }];
    store.dispatch(itemSlice.actions._updateArrangements(local));
    const remote = { ...fixture("song-A"), _rev: "2-remote",
      arrangements: fixture("song-B").arrangements, songAudio: createSongAudio("old") };
    docs.set("song-A", remote);
    store.dispatch(itemSlice.actions.bufferRemoteItemUpdate(remote));
    const upload = deferred<void>();
    const audio = operation === "attach" ? createSongAudio("new") : null;
    const audioWrite = upload.promise.then(async () => {
      const saved = await audioModule.persistSongAudioAttachment({ db: db as unknown as Parameters<typeof audioModule.persistSongAudioAttachment>[0]["db"], songId: "song-A", audio });
      const item = store.getState().undoable.present.item;
      const owner = { ...item.contentOwner, itemId: item._id, itemType: item.type };
      store.dispatch(itemSlice.actions.applyPersistedSongAudio({ persistedDoc: saved, songAudio: audio ?? undefined, owner }));
      return saved;
    });
    upload.resolve();
    const savedAudio = await audioWrite;
    expect({ stage: "savedAudio", audio: savedAudio.songAudio }).toEqual({ stage: "savedAudio", audio: audio ?? undefined });
    expect({ stage: "persisted", audio: docs.get("song-A")?.songAudio }).toEqual({ stage: "persisted", audio: audio ?? undefined });
    expect({ stage: "editor", audio: store.getState().undoable.present.item.songAudio }).toEqual({ stage: "editor", audio: audio ?? undefined });
    expect(savedAudio.arrangements).toEqual(remote.arrangements);
    expect(store.getState().undoable.present.item.baseItem.arrangements).toEqual(baseline.arrangements);
    expect(store.getState().undoable.present.item.pendingRemoteItem.arrangements).toEqual(remote.arrangements);
    expect(store.getState().undoable.present.item.hasRemoteUpdate).toBe(true);
    await tick();
    expect(docs.get("song-A")?.arrangements).toEqual(remote.arrangements);
    expect(store.getState().undoable.present.item.arrangements).toEqual(local);
    expect(store.getState().undoable.present.item.hasPendingUpdate).toBe(true);
    expect(db.put).toHaveBeenCalledTimes(1);
    expect({ stage: "pendingRemote", audio: store.getState().undoable.present.item.pendingRemoteItem.songAudio }).toEqual({ stage: "pendingRemote", audio: audio ?? undefined });
    store.dispatch(decision === "remote" ? itemSlice.actions.applyPendingRemoteItem() : itemSlice.actions.keepLocalItemChanges());
    await tick();
    const expectedLyrics = decision === "remote" ? remote.arrangements : local;
    expect(store.getState().undoable.present.item.arrangements).toEqual(expectedLyrics);
    expect(store.getState().undoable.present.item.hasRemoteUpdate).toBe(false);
    expect(docs.get("song-A")?.arrangements).toEqual(expectedLyrics);
    expect(store.getState().undoable.present.item.songAudio).toEqual(audio ?? undefined);
    expect(docs.get("song-A")?.songAudio).toEqual(audio ?? undefined);
    expect(store.getState().undoable.present.item.baseItem.arrangements).toEqual(expectedLyrics);
    expect(store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
  });

  it("does not restore old audio when an already committed autosave acknowledges after audio persistence", async () => {
    const { docs, select, edit, tick, store, itemSlice, db, commit, postMessage } = setup();
    const acknowledgment = deferred<void>();
    db.put.mockImplementationOnce(async (doc: Fixture) => {
      const result = await commit(doc);
      await acknowledgment.promise;
      return result;
    });
    select("song-A"); edit("Saved lyric title");
    await tick();
    expect(docs.get("song-A")?.name).toBe("Saved lyric title");
    const audio = createSongAudio("new");
    const audioModule = await import("../utils/persistSongAudioAttachment");
    const saved = await audioModule.persistSongAudioAttachment({ db: db as unknown as Parameters<typeof audioModule.persistSongAudioAttachment>[0]["db"], songId: "song-A", audio });
    const item = store.getState().undoable.present.item;
    store.dispatch(itemSlice.actions.applyPersistedSongAudio({ persistedDoc: saved, songAudio: audio,
      owner: { ...item.contentOwner, itemId: item._id, itemType: item.type } }));
    acknowledgment.resolve();
    await tick();
    expect(store.getState().undoable.present.item.songAudio).toEqual(audio);
    expect(docs.get("song-A")?.songAudio).toEqual(audio);
    expect(store.getState().undoable.present.item.baseItem.songAudio).toEqual(audio);
    expect(store.getState().undoable.present.item.baseItem.name).toBe(docs.get("song-A")?.name);
    expect(store.getState().undoable.present.item.baseItem._rev).toBe(docs.get("song-A")?._rev);
    expect(postMessage).not.toHaveBeenCalled();
    expect(store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
  });

  it("does not republish a committed older save after Use Their Changes", async () => {
    const { docs, select, edit, tick, store, itemSlice, db, commit, postMessage } = setup();
    const acknowledgment = deferred<void>();
    db.put.mockImplementationOnce(async (doc: Fixture) => {
      const result = await commit(doc);
      await acknowledgment.promise;
      return result;
    });
    select("song-A"); edit("A saved before B"); await tick();
    const remote = { ...fixture("song-A"), _rev: "3-remote", name: "B newest" };
    docs.set("song-A", remote);
    store.dispatch(itemSlice.actions.bufferRemoteItemUpdate(remote));
    store.dispatch(itemSlice.actions.applyPendingRemoteItem());
    acknowledgment.resolve(); await tick();
    expect(store.getState().undoable.present.item.name).toBe("B newest");
    expect(store.getState().undoable.present.item.baseItem._rev).toBe("3-remote");
    expect(docs.get("song-A")).toEqual(remote);
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("Use Their Changes cancels a deferred autosave read and adopts remote content and audio", async () => {
    const { docs, select, edit, tick, store, itemSlice, db } = setup();
    select("song-A"); edit("Local edit");
    const read = deferred<Fixture>();
    db.get.mockReturnValueOnce(read.promise);
    await tick();
    const remote = { ...fixture("song-A"), _rev: "2-remote", name: "Remote edit", songAudio: createSongAudio("new") };
    docs.set("song-A", remote);
    store.dispatch(itemSlice.actions.bufferRemoteItemUpdate(remote));
    store.dispatch(itemSlice.actions.applyPendingRemoteItem());
    read.resolve(remote);
    await tick();
    expect(db.put).not.toHaveBeenCalled();
    expect(docs.get("song-A")).toEqual(remote);
    expect(store.getState().undoable.present.item.name).toBe("Remote edit");
    expect(store.getState().undoable.present.item.songAudio).toEqual(remote.songAudio);
    expect(store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
  });

  it("leaves failed writes pending without changing stored content", async () => {
    const { docs, select, edit, tick, db, store } = setup();
    const before = clone([...docs]);
    const diagnostics = jest.spyOn(console, "debug").mockImplementation(() => undefined);
    db.put.mockRejectedValue(Object.assign(new Error("write failed"), { status: 500 }));
    select("song-A"); edit("Failed edit"); await tick();
    expect([...docs]).toEqual(before);
    expect(store.getState().undoable.present.item.hasPendingUpdate).toBe(true);
    expect(diagnostics).toHaveBeenCalledWith("[item persistence]", expect.objectContaining({
      event: "write_failed", itemId: "song-A", status: 500, changedFields: ["name"],
    }));
    diagnostics.mockRestore();
  });

  it("stops autosave after persistent failures until Retry or a real edit", async () => {
    const { docs, select, edit, tick, db, store, itemSlice, commit } = setup();
    let failWrites = true;
    db.put.mockImplementation(async (document: Fixture) => {
      if (failWrites) throw Object.assign(new Error("storage unavailable"), { status: 500 });
      return commit(document);
    });

    select("song-A");
    edit("Draft retained after failure");
    await tick();

    expect(db.put).toHaveBeenCalledTimes(1);
    expect(store.getState().undoable.present.item).toMatchObject({
      name: "Draft retained after failure",
      hasPendingUpdate: true,
    });
    expect(store.getState().undoable.present.item.itemPersistenceError).not.toBeNull();

    await jest.advanceTimersByTimeAsync(6_000);
    await flushListenerEffects();
    expect(db.put).toHaveBeenCalledTimes(1);
    expect(docs.get("song-A")?.name).toBe("song-A");

    failWrites = false;
    store.dispatch(itemSlice.actions.retryItemSave());
    await flushListenerEffects();
    await tick();

    expect(db.put).toHaveBeenCalledTimes(2);
    expect(docs.get("song-A")?.name).toBe("Draft retained after failure");
    expect(store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
    expect(store.getState().undoable.present.item.itemPersistenceError).toBeNull();

    edit("Later user edit");
    await tick();
    expect(db.put).toHaveBeenCalledTimes(3);
    expect(docs.get("song-A")?.name).toBe("Later user edit");
  });

  it("preserves the remote revision when a second client writes between get and put", async () => {
    const { docs, select, edit, tick, db, commit, store } = setup();
    const diagnostics = jest.spyOn(console, "debug").mockImplementation(() => undefined);
    const remote = { ...fixture("song-A"), _rev: "2-remote", name: "Remote won" };
    db.put.mockImplementation(async (doc: Fixture) => {
      docs.set("song-A", remote);
      return commit(doc);
    });
    select("song-A"); edit("Local losing edit"); await tick();
    expect(docs.get("song-A")).toEqual(remote);
    expect(docs.get("song-B")?.name).toBe("song-B");
    expect(store.getState().undoable.present.item.hasPendingUpdate).toBe(true);
    expect(diagnostics).toHaveBeenCalledWith("[item persistence]", expect.objectContaining({
      event: "superseded_write_failed", itemId: "song-A", status: 409,
    }));
    diagnostics.mockRestore();
  });

  it("detects a same-field remote conflict instead of overwriting either edit", async () => {
    const { docs, select, edit, tick, store } = setup();
    select("song-A"); edit("Local edit");
    const remote = { ...fixture("song-A"), _rev: "2-remote", name: "Remote edit" };
    docs.set("song-A", remote);
    store.dispatch({ type: "allDocs/hydrateItemCache", payload: [remote, docs.get("song-B")] });
    // Active songs use arrangement-owned slide content even when the remote
    // library row still has legacy root slides.
    const { normalizeItemSlides } = require("../utils/activeItemSlides");
    expect(store.getState().undoable.present.item.hasRemoteUpdate).toBe(true);
    await tick();
    expect(docs.get("song-A")).toEqual(remote);
    expect(docs.get("song-B")?.name).toBe("song-B");
    expect(store.getState().undoable.present.item.name).toBe("Local edit");
    expect(store.getState().undoable.present.item.hasPendingUpdate).toBe(true);
    expect(store.getState().undoable.present.item.pendingRemoteItem).toMatchObject({
      _id: remote._id,
      name: remote.name,
      background: remote.background,
      arrangements: normalizeItemSlides(remote).arrangements,
    });
  });

  it("does not clear a newer pending indicator when an older save completes", async () => {
    const { docs, select, edit, tick, db, commit, store } = setup();
    const firstPut = deferred<void>();
    db.put.mockImplementationOnce(async (doc: Fixture) => {
      await firstPut.promise;
      return commit(doc);
    });

    select("song-A");
    edit("First edit");
    await tick();
    expect(db.put).toHaveBeenCalledTimes(1);

    edit("Second edit");
    firstPut.resolve();
    await flushListenerEffects();
    expect(store.getState().undoable.present.item.name).toBe("Second edit");
    expect(store.getState().undoable.present.item.hasPendingUpdate).toBe(true);
    await tick();

    expect(docs.get("song-A")?.name).toBe("Second edit");
    expect(store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
  });

  it("restores and retries a failed item draft when its owner is reopened", async () => {
    const { docs, select, edit, tick, db, store } = setup();
    const errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
    db.put.mockRejectedValueOnce(Object.assign(new Error("write failed"), { status: 500 }));

    select("song-A");
    edit("A pending after failure");
    await tick();
    expect(store.getState().undoable.present.item.hasPendingUpdate).toBe(true);

    select("song-B");
    select("song-A");
    expect(store.getState().undoable.present.item.name).toBe("A pending after failure");
    expect(store.getState().undoable.present.item.hasPendingUpdate).toBe(true);
    await tick();

    expect(docs.get("song-A")?.name).toBe("A pending after failure");
    expect(store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
    errors.mockRestore();
  });

  it("flushes an accepted debounced editor mutation before cached selection changes its owner", async () => {
    const { store, docs, selectControllerItem, deferredMutations, itemSlice, tick } = setup();
    store.dispatch({ type: "allDocs/hydrateItemCache", payload: [...docs.values()] });
    store.dispatch(selectControllerItem({ _id: "song-A", listId: "A" }));
    const owner = deferredMutations.getItemMutationOwner(store.getState().undoable.present.item)!;
    const flush = jest.fn(() => store.dispatch(itemSlice.actions._setName("A deferred editor text")));
    deferredMutations.scheduleOwnedItemMutation(owner, 5000, flush);
    store.dispatch(selectControllerItem({ _id: "song-B", listId: "B" }));
    expect(flush).toHaveBeenCalledTimes(1);
    expect(store.getState().undoable.present.item._id).toBe("song-B");
    await tick();
    expect(docs.get("song-A")?.name).toBe("A deferred editor text");
    expect(docs.get("song-B")?.name).toBe("song-B");
  });

  it("cached Redux selection preserves delayed A saves and restores pending A without writing into B", async () => {
    const runtime = setup();
    const { store, db, docs, edit, tick, selectControllerItem, itemSlice } = runtime;
    store.dispatch({ type: "allDocs/hydrateItemCache", payload: [...docs.values()] });
    const open = (id: string, listId = id) => store.dispatch(selectControllerItem({ _id: id, listId }));
    open("song-A");
    let finishRead!: (doc: Fixture) => void;
    db.get.mockImplementationOnce(() => new Promise((done) => { finishRead = done; }));
    edit("A owned draft");
    await jest.advanceTimersByTimeAsync(1500);
    open("song-B");
    edit("B owned draft");
    open("song-A", "A-repeat");
    expect(store.getState().undoable.present.item).toMatchObject({ _id: "song-A", listId: "A-repeat", name: "A owned draft" });
    finishRead(clone(docs.get("song-A")) as Fixture);
    await tick();
    expect(docs.get("song-A")?.name).toBe("A owned draft");
    expect(docs.get("song-B")?.name).toBe("B owned draft");
    expect(store.getState().undoable.present.item._id).toBe("song-A");
    // Occurrence-only changes do not accept stale cached conflict baselines.
    store.dispatch(itemSlice.actions.bufferRemoteItemUpdate({ ...docs.get("song-A"), name: "Competing controller" }));
    open("song-A", "A-third");
    expect(store.getState().undoable.present.item.hasRemoteUpdate).toBe(true);
  });

  it("rapid back-and-forth navigation saves each pending payload under its own ID", async () => {
    const { docs, select, edit, tick } = setup();
    select("song-A"); edit("A lost"); select("song-B"); edit("B survives");
    select("song-A"); select("song-B"); await tick();
    expect(docs.get("song-A")?.name).toBe("A lost");
    expect(docs.get("song-B")?.name).toBe("B survives");
    expect(docs.get("song-B")?.arrangements).toEqual(fixture("song-B").arrangements);
  });

  it("undo and redo after changing items persist each restored snapshot under its own identity", async () => {
    const { docs, select, edit, tick, store } = setup();
    store.dispatch({ type: "CREDITS_EDITOR_PAGE_READY" });
    await jest.runOnlyPendingTimersAsync();
    select("song-A"); edit("A edited"); await tick();
    select("song-B");
    store.dispatch({ type: "@@redux-undo/UNDO" }); await tick();
    expect(docs.get("song-A")?.name).toBe("song-A");
    expect(docs.get("song-B")?.name).toBe("song-B");
    store.dispatch({ type: "@@redux-undo/REDO" }); await tick();
    expect(docs.get("song-A")?.arrangements).toEqual(fixture("song-A").arrangements);
    expect(docs.get("song-B")?.arrangements).toEqual(fixture("song-B").arrangements);
  });
});

const createSongAudio = (id: string) => ({
  id,
  key: `churches/church-1/songs/song-1/${id}.mp3`,
  fileName: `${id}.mp3`,
  contentType: "audio/mpeg" as const,
  sizeBytes: 1234,
  uploadedAt: "2026-08-09T12:00:00.000Z",
});

const createTimerItem = (overrides: Record<string, unknown> = {}) => ({
  _id: "timer-item",
  type: "timer",
  name: "Countdown",
  selectedArrangement: 0,
  background: "",
  arrangements: [],
  slides: [
    {
      id: "timer-slide",
      name: "Countdown",
      type: "Timer",
      boxes: [{}, { words: "{{timer}}" }],
    },
    {
      id: "wrap-up-slide",
      name: "Wrap Up",
      type: "Timer",
      boxes: [{}, { words: "Thanks for joining" }],
    },
  ],
  timerInfo: {
    id: "timer-1",
    hostId: "host-123",
    name: "Countdown",
    timerType: "timer",
    status: "stopped",
    isActive: false,
    countdownTime: "00:05",
    duration: 5,
    remainingTime: 0,
    endTime: new Date(0).toISOString(),
    showMinutesOnly: false,
  },
  shouldSendTo: defaultShouldSendTo,
  ...overrides,
});

describe("store module", () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    jest.resetModules();
    jest.clearAllMocks();
    localStorage.clear();
  });

  it("does not publish blank presentation state during initialization or controller reset", async () => {
    const { store, updateMock } = loadStoreWithPresentationSync();
    await waitForListenerDelay();
    expect(updateMock).not.toHaveBeenCalled();

    store.dispatch({ type: "RESET_CONTROLLER_SESSION" });
    await waitForListenerDelay();

    expect(updateMock).not.toHaveBeenCalled();
  });

  it("repairs an unmatched service plan song when song docs load later", async () => {
    let storeModule: any;
    let allDocsSliceModule: any;
    let servicePlanningImportSliceModule: any;

    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: undefined,
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      allDocsSliceModule = require("./allDocsSlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      servicePlanningImportSliceModule = require("./servicePlanningImportSlice");
    });

    const store = storeModule.default;
    const { hydrateItemCache } = allDocsSliceModule;
    const { setServicePlanningServiceOutline } =
      servicePlanningImportSliceModule;
    const unmatchedCandidate = {
      sectionName: "Praise",
      headingName: "Praise",
      sourceRowIndex: 0,
      elementType: "Song of Praise",
      title: "How Great is Our God",
      cleanedTitle: "How Great is Our God",
      outlineItemType: "song",
      overlayReady: true,
      outlineAlreadyPresent: false,
      matchedLibraryItem: null,
      parsedRef: null,
    };

    store.dispatch(
      setServicePlanningServiceOutline({
        source: "servicePlanning",
        loadedAt: "2026-09-20T12:00:00.000Z",
        sourceUrl: "https://example.com/plan",
        planLabel: "Sunday",
        preview: {
          overlayCandidates: [],
          overlayPlan: [],
          outlineCandidates: [unmatchedCandidate],
          lineItems: [{ ...unmatchedCandidate, selectedForOutline: true, ledBy: "" }],
          teamAssignments: [],
        },
      }),
    );

    store.dispatch(
      hydrateItemCache([
        createSongDoc({
          _id: "song-how-great",
          name: "How Great is Our God",
        }),
      ]),
    );
    await flushListenerEffects();

    const preview = store.getState().servicePlanningImport.preview;
    expect(preview?.outlineCandidates[0]?.matchedLibraryItem?._id).toBe(
      "song-how-great",
    );
    expect(preview?.lineItems[0]?.matchedLibraryItem?._id).toBe(
      "song-how-great",
    );
  });

  it("broadcastCreditsUpdate posts docs with hostId when broadcast channel exists", () => {
    const postMessage = jest.fn();

    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: { postMessage },
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: { db: undefined, database: undefined },
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { broadcastCreditsUpdate } = require("./store");
      broadcastCreditsUpdate([{ _id: "credit-1" }]);
    });

    expect(postMessage).toHaveBeenCalledWith({
      type: "update",
      data: { docs: [{ _id: "credit-1" }], hostId: "host-123" },
    });
  });

  it("broadcastCreditsUpdate is a no-op when no broadcast channel exists", () => {
    const postMessage = jest.fn();

    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: { db: undefined, database: undefined },
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { broadcastCreditsUpdate } = require("./store");
      broadcastCreditsUpdate([{ _id: "credit-1" }]);
    });

    expect(postMessage).not.toHaveBeenCalled();
  });

  it("marks initialization complete on page-ready and resets on RESET_INITIALIZATION", () => {
    jest.useFakeTimers();

    jest.isolateModules(() => {
      const clearHistory = jest.fn(() => ({ type: "TEST_CLEAR_HISTORY" }));
      jest.doMock("redux-undo", () => {
        const actual = jest.requireActual("redux-undo");
        return {
          __esModule: true,
          ...actual,
          ActionCreators: { clearHistory },
        };
      });
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: { db: undefined, database: undefined },
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const storeModule = require("./store");
      const store = storeModule.default;

      expect(storeModule.hasFinishedInitialization).toBe(false);

      store.dispatch({ type: storeModule.CREDITS_EDITOR_PAGE_READY });
      jest.runAllTimers();

      expect(storeModule.hasFinishedInitialization).toBe(true);
      expect(clearHistory).toHaveBeenCalledTimes(1);

      store.dispatch({ type: "RESET_INITIALIZATION" });
      expect(storeModule.hasFinishedInitialization).toBe(false);
    });
  });

  it("enables aux history without overlay-only slices and preserves session boundaries", () => {
    jest.useFakeTimers();
    let storeModule: any;
    let itemSliceModule: any;
    let allDocsSliceModule: any;
    let preferencesSliceModule: any;
    let itemListSliceModule: any;
    let itemListsSliceModule: any;
    let mediaSliceModule: any;

    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: { db: undefined, database: undefined },
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      itemSliceModule = require("./itemSlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      allDocsSliceModule = require("./allDocsSlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      preferencesSliceModule = require("./preferencesSlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      itemListSliceModule = require("./itemListSlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      itemListsSliceModule = require("./itemListsSlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      mediaSliceModule = require("./mediaSlice");
    });

    const store = storeModule.default;
    const { itemSlice } = itemSliceModule;
    const item = {
      name: "Original Name",
      _id: "aux-item",
      type: "song",
      selectedArrangement: 0,
      selectedSlide: 0,
      selectedBox: 0,
      arrangements: [],
      slides: [],
      shouldSendTo: { projector: true, monitor: true, stream: true },
    };

    store.dispatch(allDocsSliceModule.hydrateItemCache([]));
    store.dispatch(preferencesSliceModule.setIsInitialized(true));
    store.dispatch(itemListSliceModule.setIsInitialized(true));
    store.dispatch(itemListsSliceModule.setIsInitialized(true));
    store.dispatch(mediaSliceModule.setIsInitialized(true));

    expect(
      storeModule.areControllerSlicesReady(store.getState(), {
        includeOverlayState: false,
      }),
    ).toBe(true);
    expect(storeModule.areControllerSlicesReady(store.getState())).toBe(false);

    store.dispatch({ type: storeModule.CONTROLLER_PAGE_READY });
    jest.runAllTimers();
    store.dispatch(itemListsSliceModule.setOutlineScope("aux"));
    expect(store.getState().undoable.past).toHaveLength(0);
    store.dispatch(itemSlice.actions.setActiveItem(item));
    store.dispatch(itemSlice.actions._setName("Edited Name"));

    expect(store.getState().undoable.past).toHaveLength(1);
    store.dispatch({ type: "@@redux-undo/UNDO" });
    expect(store.getState().undoable.present.item.name).toBe("Original Name");
    store.dispatch({ type: "@@redux-undo/REDO" });
    expect(store.getState().undoable.present.item.name).toBe("Edited Name");

    store.dispatch({ type: "RESET_CONTROLLER_SESSION" });
    expect(store.getState().undoable.past).toHaveLength(0);
  });

  it("does not let a deferred initialization clear cross a reset", () => {
    jest.useFakeTimers();
    let storeModule: any;
    let itemSliceModule: any;

    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: { db: undefined, database: undefined },
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      itemSliceModule = require("./itemSlice");
    });

    const store = storeModule.default;
    store.dispatch({ type: storeModule.CREDITS_EDITOR_PAGE_READY });
    store.dispatch(
      itemSliceModule.itemSlice.actions.setActiveItem({
        ...createSongDoc(),
        _id: "aux-item",
        name: "Original Name",
      }),
    );
    store.dispatch(itemSliceModule.itemSlice.actions._setName("Aux edit"));
    expect(store.getState().undoable.past).toHaveLength(1);
    store.dispatch({ type: "RESET_INITIALIZATION" });
    jest.runAllTimers();

    expect(store.getState().undoable.past).toHaveLength(1);
  });

  it("does not write empty published credits to RTDB when store RESET runs", () => {
    let setMock: jest.Mock;

    jest.isolateModules(() => {
      setMock = jest.fn();
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: {
          db: "firebase-db",
          database: "main",
          churchId: "church-test",
        },
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn((_db: unknown, path: string) => path),
        set: setMock,
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { initiateItemLists } = require("./itemListsSlice");
      const store = storeModule.default;

      store.dispatch(
        initiateItemLists([{ _id: "outline-a", name: "Service A" }]),
      );
      setMock.mockClear();

      store.dispatch({ type: "RESET" });
    });

    const clearedPublishedList = setMock!.mock.calls.some(
      (call) =>
        typeof call[0] === "string" &&
        call[0].includes("publishedList") &&
        Array.isArray(call[1]) &&
        call[1].length === 0,
    );
    expect(clearedPublishedList).toBe(false);
  });

  it("keeps active-outline credits reads on Church A when the church changes mid-migration", async () => {
    let storeModule: any;
    let itemListsSliceModule: any;
    let resolveMigration!: () => void;
    const migrationGate = new Promise<void>((resolve) => { resolveMigration = resolve; });
    const migrate = jest.fn(() => migrationGate);
    const ensure = jest.fn().mockResolvedValue(undefined);
    const getCredits = jest.fn().mockResolvedValue([]);
    const activeA = { get: jest.fn(), put: jest.fn() };
    const activeB = { get: jest.fn(), put: jest.fn() };
    const firebaseA = { church: "a" };
    const firebaseB = { church: "b" };
    const fireInfo: any = { db: firebaseA, churchId: "church-a", writeCapabilities: { presentation: true } };
    let activeDb: any = activeA;
    const refMock = jest.fn((_firebase: unknown, path: string) => ({ path }));
    const setMock = jest.fn();

    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        get globalDb() { return activeDb; },
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({ globalFireDbInfo: fireInfo, globalHostId: "host-123" }));
      jest.doMock("../utils/dbUtils", () => ({
        invalidateLibraryRefresh: jest.fn(),
        migrateLegacyCreditsToActiveOutlineIfNeeded: migrate,
        ensureCreditsIndexDoc: ensure,
        getCreditsByIds: getCredits,
      }));
      jest.doMock("firebase/database", () => ({ ref: refMock, set: setMock, get: jest.fn() }));
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      itemListsSliceModule = require("./itemListsSlice");
    });

    const store = storeModule.default;
    store.dispatch(itemListsSliceModule.updateItemListsFromRemote({
      itemLists: [{ _id: "same-outline", name: "Church A outline" }],
      activeListId: "same-outline",
    }));
    for (let attempt = 0; attempt < 20 && migrate.mock.calls.length === 0; attempt += 1) await Promise.resolve();
    expect(migrate).toHaveBeenCalledWith(activeA, "same-outline", expect.any(Function));
    const canCommit = (migrate.mock.calls[0] as unknown[])[2] as () => boolean;
    expect(canCommit()).toBe(true);

    activeDb = activeB;
    fireInfo.db = firebaseB;
    fireInfo.churchId = "church-b";
    expect(canCommit()).toBe(false);
    resolveMigration();
    await flushListenerEffects();

    expect(ensure).not.toHaveBeenCalled();
    expect(activeA.get).not.toHaveBeenCalled();
    expect(activeB.get).not.toHaveBeenCalled();
    expect(getCredits).not.toHaveBeenCalled();
    expect(setMock).not.toHaveBeenCalled();
  });

  it("keeps controller and display registries across RESET_CONTROLLER_SESSION", () => {
    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: { db: undefined, database: undefined },
        globalHostId: "host-123",
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const {
        setControllerProfilesFromRemote,
      } = require("./controllerProfilesSlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { setDisplayOutputsFromRemote } = require("./displayOutputsSlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { initiateItemLists } = require("./itemListsSlice");
      const store = storeModule.default;

      store.dispatch(
        setControllerProfilesFromRemote([
          {
            id: "presentation",
            type: "presentation",
            name: "Sanctuary",
            description: "",
            order: 0,
            enabled: true,
            outputIds: [],
            outputsConfigured: false,
            defaultSendOutputIds: [],
            outlineScope: "presentation",
          },
          {
            id: "overlay",
            type: "overlay",
            name: "Stream Desk",
            description: "",
            order: 1,
            enabled: true,
            outputIds: [],
            outputsConfigured: false,
            defaultSendOutputIds: [],
            outlineScope: "presentation",
          },
        ]),
      );
      store.dispatch(setDisplayOutputsFromRemote(null));
      store.dispatch(
        initiateItemLists([{ _id: "outline-a", name: "Service A" }]),
      );

      store.dispatch({ type: "RESET_CONTROLLER_SESSION" });

      const state = store.getState();
      expect(state.controllerProfiles.isLoaded).toBe(true);
      expect(
        state.controllerProfiles.list.find(
          (p: { id: string }) => p.id === "presentation",
        )?.name,
      ).toBe("Sanctuary");
      expect(
        state.controllerProfiles.list.find(
          (p: { id: string }) => p.id === "overlay",
        )?.name,
      ).toBe("Stream Desk");
      expect(state.displayOutputs.isLoaded).toBe(true);
      expect(state.undoable.present.itemLists.activeList).toBeUndefined();
    });
  });

  it("clears controller and display registries on full RESET", () => {
    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: { db: undefined, database: undefined },
        globalHostId: "host-123",
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const {
        setControllerProfilesFromRemote,
      } = require("./controllerProfilesSlice");
      const store = storeModule.default;

      store.dispatch(
        setControllerProfilesFromRemote([
          {
            id: "presentation",
            type: "presentation",
            name: "Sanctuary",
            description: "",
            order: 0,
            enabled: true,
            outputIds: [],
            outputsConfigured: false,
            defaultSendOutputIds: [],
            outlineScope: "presentation",
          },
        ]),
      );
      expect(store.getState().controllerProfiles.isLoaded).toBe(true);

      store.dispatch({ type: "RESET" });

      expect(store.getState().controllerProfiles.isLoaded).toBe(false);
      expect(
        store
          .getState()
          .controllerProfiles.list.find(
            (p: { id: string }) => p.id === "presentation",
          )?.name,
      ).toBe("Presentation");
    });
  });

  it("treats a failed media load as settled without marking media initialized", () => {
    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: { db: undefined, database: undefined },
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const storeModule = require("./store");
      const state = storeModule.default.getState();
      const readyExceptForMedia = {
        ...state,
        allDocs: { ...state.allDocs, isInitialized: true },
        media: {
          ...state.media,
          isInitialized: false,
          loadStatus: "error",
        },
        undoable: {
          ...state.undoable,
          present: {
            ...state.undoable.present,
            preferences: {
              ...state.undoable.present.preferences,
              isInitialized: true,
            },
            itemList: {
              ...state.undoable.present.itemList,
              isInitialized: true,
            },
            overlays: {
              ...state.undoable.present.overlays,
              isInitialized: true,
            },
            itemLists: {
              ...state.undoable.present.itemLists,
              isInitialized: true,
            },
            overlayTemplates: {
              ...state.undoable.present.overlayTemplates,
              isInitialized: true,
            },
          },
        },
      };

      expect(readyExceptForMedia.media.isInitialized).toBe(false);
      expect(storeModule.areControllerSlicesReady(readyExceptForMedia)).toBe(
        true,
      );
    });
  });

  it("discards a delayed media save when RESET replaces its state snapshot", async () => {
    jest.useFakeTimers();
    const { store, mediaSlice, db } = loadStoreWithMediaPersistence();

    store.dispatch(
      mediaSlice.actions.initiateMediaFromDoc({
        list: [{ id: "media-1", name: "Original" }],
        folders: [],
      }),
    );
    store.dispatch(
      mediaSlice.actions.updateMediaItemFields({
        id: "media-1",
        patch: { name: "Renamed" },
      }),
    );
    store.dispatch({ type: "RESET" });

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.get).not.toHaveBeenCalled();
    expect(db.put).not.toHaveBeenCalled();
  });

  it("discards a delayed media save after a remote media update", async () => {
    jest.useFakeTimers();
    const { store, mediaSlice, db } = loadStoreWithMediaPersistence();

    store.dispatch(
      mediaSlice.actions.initiateMediaFromDoc({
        list: [{ id: "media-1", name: "Original" }],
        folders: [],
      }),
    );
    store.dispatch(
      mediaSlice.actions.updateMediaItemFields({
        id: "media-1",
        patch: { name: "Local rename" },
      }),
    );
    store.dispatch(
      mediaSlice.actions.syncMediaFromRemote({
        list: [{ id: "media-1", name: "Remote rename" }],
        folders: [],
      }),
    );

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.get).not.toHaveBeenCalled();
    expect(db.put).not.toHaveBeenCalled();
    expect(store.getState().media.list[0].name).toBe("Remote rename");
  });

  it("keeps a pending local edit when an unrelated item replicates", async () => {
    jest.useFakeTimers();
    const { store, mediaSlice, db } = loadStoreWithMediaPersistence();
    const persisted = new Map<string, Record<string, unknown>>([
      ["media-item:media-1", {
        _id: "media-item:media-1", _rev: "1-a", docType: "mediaItem", id: "media-1", name: "Original",
      }],
      ["media-item:remote", {
        _id: "media-item:remote", _rev: "1-b", docType: "mediaItem", id: "remote", name: "Remote item",
      }],
    ]);
    db.get.mockImplementation(async (id: string) => {
      if (id === "media-library-meta") return { _id: id, schemaVersion: 2 };
      const doc = persisted.get(id);
      if (doc) return doc;
      throw Object.assign(new Error("missing"), { status: 404 });
    });
    db.allDocs.mockResolvedValue({ rows: [...persisted.values()].map((doc) => ({ id: doc._id, doc })) } as any);
    db.put.mockImplementation(async (doc: Record<string, unknown>) => {
      persisted.set(String(doc._id), { ...doc, _rev: "2" });
      return { ok: true } as any;
    });

    store.dispatch(mediaSlice.actions.initiateMediaFromDoc({
      list: [{ id: "media-1", name: "Original" }],
      folders: [],
    }));
    store.dispatch(mediaSlice.actions.updateMediaItemFields({
      id: "media-1",
      patch: { name: "Local edit" },
    }));
    store.dispatch(mediaSlice.actions.upsertMediaItemFromRemote({
      id: "remote",
      name: "Remote item",
    }));

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(persisted.get("media-item:media-1")?.name).toBe("Local edit");
    expect(store.getState().media.list).toEqual([
      { id: "media-1", name: "Local edit" },
      { id: "remote", name: "Remote item" },
    ]);
  });

  it("discards a delayed media save when RESET occurs during the document read", async () => {
    jest.useFakeTimers();
    const { store, mediaSlice, db } = loadStoreWithMediaPersistence();
    db.get.mockImplementation(async (id: string) => {
      if (id === "media-library-meta") return { _id: id, schemaVersion: 2 };
      store.dispatch({ type: "RESET" });
      return { _id: id, _rev: "1-item", id: "media-1", name: "Original", docType: "mediaItem" };
    });

    store.dispatch(
      mediaSlice.actions.initiateMediaFromDoc({
        list: [{ id: "media-1", name: "Original" }],
        folders: [],
      }),
    );
    store.dispatch(
      mediaSlice.actions.updateMediaItemFields({
        id: "media-1",
        patch: { name: "Renamed" },
      }),
    );

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.get).toHaveBeenCalledWith("media-library-meta");
    expect(db.get).toHaveBeenCalledWith("media-item:media-1");
    expect(db.put).not.toHaveBeenCalled();
  });

  it("persists media when the initialized state snapshot remains current", async () => {
    jest.useFakeTimers();
    const { store, mediaSlice, db } = loadStoreWithMediaPersistence();
    db.get.mockImplementation(async (id: string) => {
      if (id === "media-library-meta") return { _id: id, schemaVersion: 2 };
      if (id === "media-item:media-1") {
        return { _id: id, _rev: "1-item", id: "media-1", name: "Original", docType: "mediaItem" };
      }
      throw Object.assign(new Error("missing"), { status: 404 });
    });
    db.put.mockResolvedValue({ ok: true, id: "media-item:media-1", rev: "2-item" });

    store.dispatch(
      mediaSlice.actions.initiateMediaFromDoc({
        list: [{ id: "media-1", name: "Original" }],
        folders: [],
      }),
    );
    store.dispatch(
      mediaSlice.actions.updateMediaItemFields({
        id: "media-1",
        patch: { name: "Renamed" },
      }),
    );

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.put).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: "media-item:media-1",
        _rev: "1-item",
        id: "media-1",
        docType: "mediaItem",
        name: "Renamed",
      }),
    );
  });

  it("persists every item changed during one debounced v2 window", async () => {
    jest.useFakeTimers();
    const { store, mediaSlice, db } = loadStoreWithMediaPersistence();
    const persisted = new Map<string, Record<string, unknown>>([
      ["media-item:media-a", {
        _id: "media-item:media-a", _rev: "1-a", docType: "mediaItem", id: "media-a", name: "Before A",
      }],
      ["media-item:media-b", {
        _id: "media-item:media-b", _rev: "1-b", docType: "mediaItem", id: "media-b", name: "Before B",
      }],
    ]);
    db.get.mockImplementation(async (id: string) => {
      if (id === "media-library-meta") return { _id: id, schemaVersion: 2 };
      const doc = persisted.get(id);
      if (doc) return doc;
      throw Object.assign(new Error("missing"), { status: 404 });
    });
    db.allDocs.mockResolvedValue({
      rows: [...persisted.values()].map((doc) => ({ id: doc._id, doc })),
    });
    db.put.mockImplementation(async (doc: Record<string, unknown>) => {
      persisted.set(String(doc._id), { ...doc, _rev: "2" });
      return { ok: true };
    });
    store.dispatch(mediaSlice.actions.initiateMediaFromDoc({
      list: [{ id: "media-a", name: "Before A" }, { id: "media-b", name: "Before B" }],
      folders: [],
    }));
    store.dispatch(mediaSlice.actions.updateMediaItemFields({
      id: "media-a",
      patch: { name: "After A" },
    }));
    store.dispatch(mediaSlice.actions.updateMediaItemFields({
      id: "media-b",
      patch: { name: "After B" },
    }));

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.put).toHaveBeenCalledTimes(2);
    expect(db.put).toHaveBeenCalledWith(expect.objectContaining({ _id: "media-item:media-a", name: "After A" }));
    expect(db.put).toHaveBeenCalledWith(expect.objectContaining({ _id: "media-item:media-b", name: "After B" }));
  });

  it("serializes overlapping media saves and acknowledges only the exact persisted revision", async () => {
    jest.useFakeTimers();
    const { store, mediaSlice, db, postMessage } = loadStoreWithMediaPersistence();
    let finishFirstPut: (() => void) | undefined;
    const persisted = new Map<string, Record<string, unknown>>([
      ["media-item:media-1", {
        _id: "media-item:media-1", _rev: "1-a", docType: "mediaItem", id: "media-1", name: "A",
      }],
    ]);
    db.get.mockImplementation(async (id: string) => {
      if (id === "media-library-meta") return { _id: id, schemaVersion: 2 };
      const doc = persisted.get(id);
      if (doc) return doc;
      throw Object.assign(new Error("missing"), { status: 404 });
    });
    db.allDocs.mockResolvedValue({ rows: [...persisted.values()].map((doc) => ({ id: doc._id, doc })) } as any);
    db.put.mockImplementation((doc: Record<string, unknown>) => {
      if (doc.name === "B") {
        // The document is committed while the first save acknowledgment is delayed.
        persisted.set(String(doc._id), { ...doc, _rev: "2-b" });
        return new Promise((resolve) => {
          finishFirstPut = () => resolve({ ok: true, id: doc._id, rev: "2-b" });
        }) as any;
      }
      persisted.set(String(doc._id), { ...doc, _rev: "3-c" });
      return Promise.resolve({ ok: true, id: doc._id, rev: "3-c" }) as any;
    });

    store.dispatch(mediaSlice.actions.initiateMediaFromDoc({ list: [{ id: "media-1", name: "A" }], folders: [] }));
    store.dispatch(mediaSlice.actions.updateMediaItemFields({ id: "media-1", patch: { name: "B" } }));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(db.put).toHaveBeenCalledTimes(1);

    store.dispatch(mediaSlice.actions.updateMediaItemFields({ id: "media-1", patch: { name: "C" } }));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(db.put).toHaveBeenCalledTimes(1);

    finishFirstPut?.();
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
    await flushListenerEffects();

    expect(db.put).toHaveBeenCalledTimes(2);
    expect(db.put.mock.calls[0][0]).toEqual(expect.objectContaining({ name: "B" }));
    expect(db.put.mock.calls[1][0]).toEqual(expect.objectContaining({ _rev: "2-b", name: "C" }));
    expect(persisted.get("media-item:media-1")?.name).toBe("C");
    expect(postMessage.mock.calls.map(([message]) => message.data.docs[0].name)).toEqual(["B", "C"]);
    expect(store.getState().media.list[0].name).toBe("C");
  });

  it("keeps a newer media edit pending when the overlapping earlier write fails", async () => {
    jest.useFakeTimers();
    const { store, mediaSlice, db, postMessage } = loadStoreWithMediaPersistence();
    let failFirstPut: (() => void) | undefined;
    const persisted = new Map<string, Record<string, unknown>>([
      ["media-item:media-1", {
        _id: "media-item:media-1", _rev: "1-a", docType: "mediaItem", id: "media-1", name: "A",
      }],
    ]);
    db.get.mockImplementation(async (id: string) => {
      if (id === "media-library-meta") return { _id: id, schemaVersion: 2 };
      const doc = persisted.get(id);
      if (doc) return doc;
      throw Object.assign(new Error("missing"), { status: 404 });
    });
    db.allDocs.mockResolvedValue({ rows: [...persisted.values()].map((doc) => ({ id: doc._id, doc })) } as any);
    db.put.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      failFirstPut = () => reject(new Error("write failed"));
    }) as any);
    db.put.mockImplementation((doc: Record<string, unknown>) => {
      persisted.set(String(doc._id), { ...doc, _rev: "2-c" });
      return Promise.resolve({ ok: true, id: doc._id, rev: "2-c" }) as any;
    });
    const logError = jest.spyOn(console, "error").mockImplementation(() => undefined);

    store.dispatch(mediaSlice.actions.initiateMediaFromDoc({ list: [{ id: "media-1", name: "A" }], folders: [] }));
    store.dispatch(mediaSlice.actions.updateMediaItemFields({ id: "media-1", patch: { name: "B" } }));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(db.put).toHaveBeenCalledTimes(1);

    store.dispatch(mediaSlice.actions.updateMediaItemFields({ id: "media-1", patch: { name: "C" } }));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(db.put).toHaveBeenCalledTimes(1);

    failFirstPut?.();
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
    await flushListenerEffects();

    expect(db.put).toHaveBeenCalledTimes(2);
    expect(db.put.mock.calls[1][0]).toEqual(expect.objectContaining({ _rev: "1-a", name: "C" }));
    expect(persisted.get("media-item:media-1")?.name).toBe("C");
    expect(postMessage.mock.calls.map(([message]) => message.data.docs[0].name)).toEqual(["C"]);
    expect(store.getState().media.list[0].name).toBe("C");
    logError.mockRestore();
  });

  it("confirms an ambiguous media write before persisting a later edit", async () => {
    jest.useFakeTimers();
    const { store, mediaSlice, db, postMessage } = loadStoreWithMediaPersistence();
    const persisted = new Map<string, Record<string, unknown>>([
      ["media-item:media-1", {
        _id: "media-item:media-1", _rev: "1-a", docType: "mediaItem", id: "media-1", name: "A",
      }],
    ]);
    db.get.mockImplementation(async (id: string) => {
      if (id === "media-library-meta") return { _id: id, schemaVersion: 2 };
      const doc = persisted.get(id);
      if (doc) return doc;
      throw Object.assign(new Error("missing"), { status: 404 });
    });
    db.allDocs.mockResolvedValue({ rows: [...persisted.values()].map((doc) => ({ id: doc._id, doc })) } as any);
    db.put.mockImplementationOnce((doc: Record<string, unknown>) => {
      persisted.set(String(doc._id), { ...doc, _rev: "2-b" });
      return Promise.reject(new Error("write acknowledgment was lost")) as any;
    });
    db.put.mockImplementation((doc: Record<string, unknown>) => {
      persisted.set(String(doc._id), { ...doc, _rev: "3-c" });
      return Promise.resolve({ ok: true, id: doc._id, rev: "3-c" }) as any;
    });

    store.dispatch(mediaSlice.actions.initiateMediaFromDoc({ list: [{ id: "media-1", name: "A" }], folders: [] }));
    store.dispatch(mediaSlice.actions.updateMediaItemFields({ id: "media-1", patch: { name: "B" } }));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    store.dispatch(mediaSlice.actions.updateMediaItemFields({ id: "media-1", patch: { name: "C" } }));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.put).toHaveBeenCalledTimes(2);
    expect(db.put.mock.calls.map(([doc]) => doc.name)).toEqual(["B", "C"]);
    expect(db.put.mock.calls[1][0]._rev).toBe("2-b");
    expect(persisted.get("media-item:media-1")?.name).toBe("C");
    expect(postMessage.mock.calls.map(([message]) => message.data.docs[0].name)).toEqual(["B", "C"]);
  });

  it("confirms an ambiguous folder write before persisting a later edit", async () => {
    jest.useFakeTimers();
    const { store, mediaSlice, db, postMessage } = loadStoreWithMediaPersistence();
    const folderA = { id: "folder-1", name: "A", parentId: null, createdAt: "1", updatedAt: "1" };
    const folderB = { ...folderA, name: "B", updatedAt: "2" };
    const folderC = { ...folderA, name: "C", updatedAt: "3" };
    const persisted = new Map<string, Record<string, unknown>>([
      ["media-folders", { _id: "media-folders", _rev: "1-f", docType: "mediaFolders", folders: [folderA] }],
    ]);
    db.get.mockImplementation(async (id: string) => {
      if (id === "media-library-meta") return { _id: id, schemaVersion: 2 };
      const doc = persisted.get(id);
      if (doc) return doc;
      throw Object.assign(new Error("missing"), { status: 404 });
    });
    db.allDocs.mockResolvedValue({ rows: [...persisted.values()].map((doc) => ({ id: doc._id, doc })) } as any);
    db.put.mockImplementationOnce((doc: Record<string, unknown>) => {
      persisted.set(String(doc._id), { ...doc, _rev: "2-b" });
      return Promise.reject(new Error("folder write acknowledgment was lost")) as any;
    });
    db.put.mockImplementation((doc: Record<string, unknown>) => {
      persisted.set(String(doc._id), { ...doc, _rev: "3-c" });
      return Promise.resolve({ ok: true, id: doc._id, rev: "3-c" }) as any;
    });

    store.dispatch(mediaSlice.actions.initiateMediaFromDoc({ list: [], folders: [folderA] }));
    store.dispatch(mediaSlice.actions.setMediaListAndFolders({ list: [], folders: [folderB] }));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    store.dispatch(mediaSlice.actions.setMediaListAndFolders({ list: [], folders: [folderC] }));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.put).toHaveBeenCalledTimes(2);
    expect(db.put.mock.calls.map(([doc]) => (doc.folders as typeof folderA[])[0].name)).toEqual(["B", "C"]);
    expect(db.put.mock.calls[1][0]._rev).toBe("2-b");
    expect((persisted.get("media-folders")?.folders as typeof folderA[])[0].name).toBe("C");
    expect(postMessage.mock.calls.map(([message]) => message.data.docs[0].folders[0].name)).toEqual(["B", "C"]);
  });

  it("keeps an in-flight media write scoped to its original database after a church switch", async () => {
    jest.useFakeTimers();
    const { store, mediaSlice, db: dbA, postMessage, setGlobalDb } = loadStoreWithMediaPersistence();
    let finishAWrite: (() => void) | undefined;
    const persistedA = new Map<string, Record<string, unknown>>([
      ["media-item:shared-id", {
        _id: "media-item:shared-id", _rev: "1-a", docType: "mediaItem", id: "shared-id", name: "Church A",
      }],
    ]);
    dbA.get.mockImplementation(async (id: string) => {
      if (id === "media-library-meta") return { _id: id, schemaVersion: 2 };
      const doc = persistedA.get(id);
      if (doc) return doc;
      throw Object.assign(new Error("missing"), { status: 404 });
    });
    dbA.allDocs.mockResolvedValue({ rows: [...persistedA.values()].map((doc) => ({ id: doc._id, doc })) } as any);
    dbA.put.mockImplementation((doc: Record<string, unknown>) => new Promise((resolve) => {
      finishAWrite = () => {
        persistedA.set(String(doc._id), { ...doc, _rev: "2-a" });
        resolve({ ok: true, id: doc._id, rev: "2-a" });
      };
    }) as any);
    const dbB = { get: jest.fn(), put: jest.fn(), remove: jest.fn(), allDocs: jest.fn() };

    store.dispatch(mediaSlice.actions.initiateMediaFromDoc({ list: [{ id: "shared-id", name: "Church A" }], folders: [] }));
    store.dispatch(mediaSlice.actions.updateMediaItemFields({ id: "shared-id", patch: { name: "Church A edit" } }));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(dbA.put).toHaveBeenCalledTimes(1);

    store.dispatch({ type: "RESET" });
    setGlobalDb(dbB);
    store.dispatch(mediaSlice.actions.initiateMediaFromDoc({ list: [{ id: "shared-id", name: "Church B" }], folders: [] }));
    finishAWrite?.();
    await flushListenerEffects();

    expect(persistedA.get("media-item:shared-id")?.name).toBe("Church A edit");
    expect(dbB.get).not.toHaveBeenCalled();
    expect(dbB.put).not.toHaveBeenCalled();
    expect(store.getState().media.list[0].name).toBe("Church B");
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("persists a newer edit after an earlier media write finishes in flight", async () => {
    jest.useFakeTimers();
    const { store, mediaSlice, db, postMessage } = loadStoreWithMediaPersistence();
    let resolveFirstPut: ((value: unknown) => void) | undefined;
    const persisted = new Map<string, Record<string, unknown>>([
      ["media-item:media-1", {
        _id: "media-item:media-1", _rev: "1-a", docType: "mediaItem", id: "media-1", name: "Original",
      }],
    ]);
    db.get.mockImplementation(async (id: string) => {
      if (id === "media-library-meta") return { _id: id, schemaVersion: 2 };
      const doc = persisted.get(id);
      if (doc) return doc;
      throw Object.assign(new Error("missing"), { status: 404 });
    });
    db.allDocs.mockResolvedValue({ rows: [...persisted.values()].map((doc) => ({ id: doc._id, doc })) } as any);
    db.put.mockImplementation((doc: Record<string, unknown>) => {
      if (doc.name === "First edit") {
        return new Promise((resolve) => {
          resolveFirstPut = (value) => {
            persisted.set(String(doc._id), { ...doc, _rev: "2-a" });
            resolve(value);
          };
        }) as any;
      }
      persisted.set(String(doc._id), { ...doc, _rev: "3-a" });
      return Promise.resolve({ ok: true }) as any;
    });

    store.dispatch(mediaSlice.actions.initiateMediaFromDoc({
      list: [{ id: "media-1", name: "Original" }],
      folders: [],
    }));
    store.dispatch(mediaSlice.actions.updateMediaItemFields({ id: "media-1", patch: { name: "First edit" } }));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(db.put).toHaveBeenCalledTimes(1);

    store.dispatch(mediaSlice.actions.updateMediaItemFields({ id: "media-1", patch: { name: "Newer edit" } }));
    resolveFirstPut?.({ ok: true });
    await flushListenerEffects();
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage.mock.calls[0][0].data.docs).toEqual([
      expect.objectContaining({ _id: "media-item:media-1", name: "First edit" }),
    ]);
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.put).toHaveBeenCalledTimes(2);
    expect(persisted.get("media-item:media-1")?.name).toBe("Newer edit");
    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage.mock.calls[1][0].data.docs).toEqual([
      expect.objectContaining({ _id: "media-item:media-1", name: "Newer edit" }),
    ]);
  });

  it("broadcasts a committed local row while retaining an unrelated remote row", async () => {
    jest.useFakeTimers();
    const { store, mediaSlice, db, postMessage } = loadStoreWithMediaPersistence();
    let resolvePut: ((value: unknown) => void) | undefined;
    const persisted = new Map<string, Record<string, unknown>>([
      ["media-item:local", { _id: "media-item:local", _rev: "1-a", docType: "mediaItem", id: "local", name: "Before" }],
      ["media-item:remote", { _id: "media-item:remote", _rev: "1-b", docType: "mediaItem", id: "remote", name: "Before remote" }],
    ]);
    db.get.mockImplementation(async (id: string) => {
      if (id === "media-library-meta") return { _id: id, schemaVersion: 2 };
      const doc = persisted.get(id);
      if (doc) return doc;
      throw Object.assign(new Error("missing"), { status: 404 });
    });
    db.allDocs.mockResolvedValue({ rows: [...persisted.values()].map((doc) => ({ id: doc._id, doc })) } as any);
    db.put.mockImplementation((doc: Record<string, unknown>) => new Promise((resolve) => {
      resolvePut = (value) => {
        persisted.set(String(doc._id), { ...doc, _rev: "2-local" });
        resolve(value);
      };
    }) as any);

    store.dispatch(mediaSlice.actions.initiateMediaFromDoc({
      list: [{ id: "local", name: "Before" }, { id: "remote", name: "Before remote" }],
      folders: [],
    }));
    store.dispatch(mediaSlice.actions.updateMediaItemFields({ id: "local", patch: { name: "Saved local" } }));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    store.dispatch(mediaSlice.actions.upsertMediaItemFromRemote({ id: "remote", name: "Remote update" }));
    resolvePut?.({ ok: true });
    await flushListenerEffects();

    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage.mock.calls[0][0].data.docs).toEqual([
      expect.objectContaining({ _id: "media-item:local", name: "Saved local" }),
    ]);
    expect(store.getState().media.list).toEqual([
      { id: "local", name: "Saved local" },
      { id: "remote", name: "Remote update" },
    ]);
    expect(persisted.get("media-item:remote")?.name).toBe("Before remote");
  });

  it("does not write a remote-winning row after another v2 row finishes", async () => {
    jest.useFakeTimers();
    const { store, mediaSlice, db, postMessage } = loadStoreWithMediaPersistence();
    let resolveAWrite: ((value: unknown) => void) | undefined;
    const persisted = new Map<string, Record<string, unknown>>([
      ["media-item:a", { _id: "media-item:a", _rev: "1-a", docType: "mediaItem", id: "a", name: "Before A" }],
      ["media-item:b", { _id: "media-item:b", _rev: "1-b", docType: "mediaItem", id: "b", name: "Before B" }],
    ]);
    db.get.mockImplementation(async (id: string) => {
      if (id === "media-library-meta") return { _id: id, schemaVersion: 2 };
      const doc = persisted.get(id);
      if (doc) return doc;
      throw Object.assign(new Error("missing"), { status: 404 });
    });
    db.allDocs.mockResolvedValue({ rows: [...persisted.values()].map((doc) => ({ id: doc._id, doc })) } as any);
    db.put.mockImplementation((doc: Record<string, unknown>) => new Promise((resolve) => {
      resolveAWrite = (value) => {
        persisted.set(String(doc._id), { ...doc, _rev: "2-a" });
        resolve(value);
      };
    }) as any);

    store.dispatch(mediaSlice.actions.initiateMediaFromDoc({
      list: [{ id: "a", name: "Before A" }, { id: "b", name: "Before B" }],
      folders: [],
    }));
    store.dispatch(mediaSlice.actions.updateMediaItemFields({ id: "a", patch: { name: "Local A" } }));
    store.dispatch(mediaSlice.actions.updateMediaItemFields({ id: "b", patch: { name: "Stale local B" } }));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.put).toHaveBeenCalledTimes(1);
    persisted.set("media-item:b", {
      _id: "media-item:b", _rev: "2-b", docType: "mediaItem", id: "b", name: "Remote B",
    });
    store.dispatch(mediaSlice.actions.upsertMediaItemFromRemote({ id: "b", name: "Remote B" }));
    resolveAWrite?.({ ok: true });
    await flushListenerEffects();

    expect(db.put).toHaveBeenCalledTimes(1);
    expect(db.put).toHaveBeenCalledWith(expect.objectContaining({ _id: "media-item:a", name: "Local A" }));
    expect(store.getState().media.list).toEqual([
      { id: "a", name: "Local A" },
      { id: "b", name: "Remote B" },
    ]);
    expect(persisted.get("media-item:b")?.name).toBe("Remote B");
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage.mock.calls[0][0].data.docs).toEqual([
      expect.objectContaining({ _id: "media-item:a", name: "Local A" }),
    ]);
  });

  it("does not write remote-winning folders after a v2 row finishes", async () => {
    jest.useFakeTimers();
    const { store, mediaSlice, db, postMessage } = loadStoreWithMediaPersistence();
    let resolveAWrite: ((value: unknown) => void) | undefined;
    const remoteFolders = [{ id: "remote-folder", name: "Remote folder", parentId: null }];
    const persisted = new Map<string, Record<string, unknown>>([
      ["media-item:a", { _id: "media-item:a", _rev: "1-a", docType: "mediaItem", id: "a", name: "Before A" }],
      ["media-folders", { _id: "media-folders", _rev: "1-f", docType: "mediaFolders", folders: [] }],
    ]);
    db.get.mockImplementation(async (id: string) => {
      if (id === "media-library-meta") return { _id: id, schemaVersion: 2 };
      const doc = persisted.get(id);
      if (doc) return doc;
      throw Object.assign(new Error("missing"), { status: 404 });
    });
    db.allDocs.mockResolvedValue({ rows: [...persisted.values()].map((doc) => ({ id: doc._id, doc })) } as any);
    db.put.mockImplementation((doc: Record<string, unknown>) => new Promise((resolve) => {
      resolveAWrite = (value) => {
        persisted.set(String(doc._id), { ...doc, _rev: "2-a" });
        resolve(value);
      };
    }) as any);

    store.dispatch(mediaSlice.actions.initiateMediaFromDoc({
      list: [{ id: "a", name: "Before A" }],
      folders: [],
    }));
    store.dispatch(mediaSlice.actions.updateMediaItemFields({ id: "a", patch: { name: "Local A" } }));
    store.dispatch(mediaSlice.actions.setMediaListAndFolders({
      list: [{ id: "a", name: "Local A" }],
      folders: [{ id: "local-folder", name: "Local folder", parentId: null }],
    }));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.put).toHaveBeenCalledTimes(1);
    persisted.set("media-folders", {
      _id: "media-folders", _rev: "2-f", docType: "mediaFolders", folders: remoteFolders,
    });
    store.dispatch(mediaSlice.actions.updateMediaFoldersFromRemote(remoteFolders));
    resolveAWrite?.({ ok: true });
    await flushListenerEffects();

    expect(db.put).toHaveBeenCalledTimes(1);
    expect(persisted.get("media-folders")?.folders).toEqual(remoteFolders);
    expect(store.getState().media.folders).toEqual(remoteFolders);
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage.mock.calls[0][0].data.docs).toEqual([
      expect.objectContaining({ _id: "media-item:a", name: "Local A" }),
    ]);
  });

  it("keeps unrelated media edits pending when a remote update wins a row conflict", async () => {
    jest.useFakeTimers();
    const { store, mediaSlice, db } = loadStoreWithMediaPersistence();
    const persisted = new Map<string, Record<string, unknown>>([
      ["media-item:media-a", {
        _id: "media-item:media-a", _rev: "1-a", docType: "mediaItem", id: "media-a", name: "Before A",
      }],
      ["media-item:media-b", {
        _id: "media-item:media-b", _rev: "1-b", docType: "mediaItem", id: "media-b", name: "Before B",
      }],
    ]);
    db.get.mockImplementation(async (id: string) => {
      if (id === "media-library-meta") return { _id: id, schemaVersion: 2 };
      const doc = persisted.get(id);
      if (doc) return doc;
      throw Object.assign(new Error("missing"), { status: 404 });
    });
    db.allDocs.mockResolvedValue({ rows: [...persisted.values()].map((doc) => ({ id: doc._id, doc })) } as any);
    db.put.mockImplementation(async (doc: Record<string, unknown>) => {
      persisted.set(String(doc._id), { ...doc, _rev: "2" });
      return { ok: true } as any;
    });

    store.dispatch(mediaSlice.actions.initiateMediaFromDoc({
      list: [{ id: "media-a", name: "Before A" }, { id: "media-b", name: "Before B" }],
      folders: [],
    }));
    store.dispatch(mediaSlice.actions.updateMediaItemFields({ id: "media-a", patch: { name: "Local A" } }));
    store.dispatch(mediaSlice.actions.updateMediaItemFields({ id: "media-b", patch: { name: "Local B" } }));
    store.dispatch(mediaSlice.actions.upsertMediaItemFromRemote({ id: "media-a", name: "Remote A" }));

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(store.getState().media.list.find((item: { id: string }) => item.id === "media-a")?.name).toBe("Remote A");
    expect(persisted.get("media-item:media-a")?.name).toBe("Before A");
    expect(persisted.get("media-item:media-b")?.name).toBe("Local B");
  });

  it("does not recreate a directly tombstoned row when an older debounce wakes", async () => {
    jest.useFakeTimers();
    const { store, mediaSlice, db } = loadStoreWithMediaPersistence();
    const persisted = new Map<string, Record<string, unknown>>();
    db.get.mockImplementation(async (id: string) => {
      if (id === "media-library-meta") return { _id: id, schemaVersion: 2 };
      const doc = persisted.get(id);
      if (doc) return doc;
      throw Object.assign(new Error("missing"), { status: 404 });
    });
    db.put.mockImplementation(async (doc: Record<string, unknown>) => {
      persisted.set(String(doc._id), doc);
      return { ok: true } as any;
    });

    store.dispatch(mediaSlice.actions.initiateMediaFromDoc({
      list: [{ id: "delete-race", name: "Before" }],
      folders: [],
    }));
    store.dispatch(mediaSlice.actions.updateMediaItemFields({
      id: "delete-race",
      patch: { name: "Stale edit" },
    }));
    // The delete path has already committed this Pouch tombstone.
    store.dispatch(mediaSlice.actions.removeMediaItemFromRemote("delete-race"));

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(store.getState().media.list).toEqual([]);
    expect(db.put).not.toHaveBeenCalled();
    expect(persisted.has("media-item:delete-race")).toBe(false);
  });

  it("does not resurrect a row when an item put is already in flight as deletion begins", async () => {
    jest.useFakeTimers();
    const { store, mediaSlice, db } = loadStoreWithMediaPersistence();
    const id = "in-flight-delete-race";
    const docId = `media-item:${id}`;
    const persisted = new Map<string, Record<string, unknown>>([[docId, {
      _id: docId,
      _rev: "1-current",
      docType: "mediaItem",
      id,
      name: "Before",
    }]]);
    let resolveWrite!: () => void;
    let markWriteStarted!: () => void;
    const writeStarted = new Promise<void>((resolve) => { markWriteStarted = resolve; });
    const writeGate = new Promise<void>((resolve) => { resolveWrite = resolve; });
    db.get.mockImplementation(async (requestedId: string) => {
      if (requestedId === "media-library-meta") {
        return { _id: requestedId, schemaVersion: 2 };
      }
      const doc = persisted.get(requestedId);
      if (doc) return doc;
      throw Object.assign(new Error("missing"), { status: 404 });
    });
    db.put.mockImplementation(async (doc: Record<string, unknown>) => {
      markWriteStarted();
      await writeGate;
      const current = persisted.get(String(doc._id));
      if (!current || current._rev !== doc._rev) {
        throw Object.assign(new Error("revision conflict"), { status: 409 });
      }
      persisted.set(String(doc._id), { ...doc, _rev: "2-written" });
      return { ok: true, rev: "2-written" } as any;
    });
    db.remove.mockImplementation(async (doc: Record<string, unknown>) => {
      const current = persisted.get(String(doc._id));
      if (!current || current._rev !== doc._rev) {
        throw Object.assign(new Error("revision conflict"), { status: 409 });
      }
      persisted.delete(String(doc._id));
      return { ok: true, id: doc._id } as any;
    });

    store.dispatch(mediaSlice.actions.initiateMediaFromDoc({
      list: [{ id, name: "Before" }],
      folders: [],
    }));
    store.dispatch(mediaSlice.actions.updateMediaItemFields({
      id,
      patch: { name: "Edit being saved" },
    }));
    await jest.advanceTimersByTimeAsync(1500);
    await writeStarted;

    // Deletion reads and tombstones the current persisted revision while the
    // older Pouch put is pending. Pouch revision checking rejects that late put.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { removeMediaItem } = require("../utils/mediaDocUtils");
    await removeMediaItem(db, id);
    store.dispatch(mediaSlice.actions.removeMediaItemFromRemote(id));
    resolveWrite();
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(store.getState().media.list).toEqual([]);
    expect(persisted.has(docId)).toBe(false);
    expect(db.put).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });

  it("does not write, broadcast, or cache stale local media after a remote row wins during a v2 read", async () => {
    jest.useFakeTimers();
    const { store, mediaSlice, db, postMessage } = loadStoreWithMediaPersistence();
    const previousElectronApiDescriptor = Object.getOwnPropertyDescriptor(window, "electronAPI");
    const syncMediaCache = jest.fn().mockResolvedValue({ downloaded: 0, cleaned: 0 });
    const getMediaCacheMap = jest.fn().mockResolvedValue({});
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { syncMediaCache, getMediaCacheMap },
    });
    const persisted = new Map<string, Record<string, unknown>>([
      ["media-item:media-1", {
        _id: "media-item:media-1", _rev: "1-a", docType: "mediaItem", id: "media-1",
        name: "Original", type: "image", background: "https://example.test/original.png",
      }],
    ]);
    let remoteWon = false;
    db.get.mockImplementation(async (id: string) => {
      if (id === "media-library-meta") return { _id: id, schemaVersion: 2 };
      const doc = persisted.get(id);
      if (id === "media-item:media-1" && !remoteWon) {
        remoteWon = true;
        const remoteDoc = {
          ...doc,
          _rev: "2-remote",
          name: "Remote rename",
          background: "https://example.test/remote.png",
        };
        persisted.set(id, remoteDoc);
        store.dispatch(mediaSlice.actions.upsertMediaItemFromRemote({
          id: "media-1",
          name: "Remote rename",
          type: "image",
          background: "https://example.test/remote.png",
        } as any));
        return remoteDoc;
      }
      if (doc) return doc;
      throw Object.assign(new Error("missing"), { status: 404 });
    });
    db.allDocs.mockImplementation(async () => ({
      rows: [...persisted.values()].map((doc) => ({ id: doc._id, doc })),
    } as any));

    store.dispatch(mediaSlice.actions.initiateMediaFromDoc({
      list: [{ id: "media-1", name: "Original", type: "image", background: "https://example.test/original.png" } as any],
      folders: [],
    }));
    store.dispatch(mediaSlice.actions.updateMediaItemFields({
      id: "media-1",
      patch: { name: "Local rename" },
    }));

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    await flushListenerEffects();

    expect(remoteWon).toBe(true);
    expect(db.put).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
    expect(persisted.get("media-item:media-1")).toEqual(expect.objectContaining({
      name: "Remote rename",
      background: "https://example.test/remote.png",
    }));
    expect(syncMediaCache).toHaveBeenCalledWith(["https://example.test/remote.png"]);
    expect(syncMediaCache).not.toHaveBeenCalledWith(["https://example.test/original.png"]);
    expect(getMediaCacheMap).toHaveBeenCalledTimes(1);
    if (previousElectronApiDescriptor) {
      Object.defineProperty(window, "electronAPI", previousElectronApiDescriptor);
    } else {
      Reflect.deleteProperty(window, "electronAPI");
    }
  });

  it("fallback initialization completes when credits slice becomes initialized", () => {
    jest.useFakeTimers();

    jest.isolateModules(() => {
      const clearHistory = jest.fn(() => ({ type: "TEST_CLEAR_HISTORY" }));
      jest.doMock("redux-undo", () => {
        const actual = jest.requireActual("redux-undo");
        return {
          __esModule: true,
          ...actual,
          ActionCreators: { clearHistory },
        };
      });
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: undefined,
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { initiateCreditsList } = require("./creditsSlice");
      const store = storeModule.default;

      expect(storeModule.hasFinishedInitialization).toBe(false);

      store.dispatch(initiateCreditsList([]));
      jest.runAllTimers();

      expect(storeModule.hasFinishedInitialization).toBe(true);
      expect(clearHistory).toHaveBeenCalledTimes(1);
    });
  });

  it("verifies pending content against storage after audio reconciliation", async () => {
    jest.useFakeTimers();
    const { store, itemSlice, db } = loadStoreWithItemPersistence();
    const previousAudio = createSongAudio("audio-old");
    const attachedAudio = createSongAudio("audio-new");
    db.get.mockImplementation(async (id: string) => {
      if (id.startsWith("song-v2:root:")) {
        throw Object.assign(new Error("missing v2 root"), { status: 404, name: "not_found" });
      }
      if (id === "song-1") {
        return createSongDoc({ _rev: "2-song", name: "Edited while uploading", songAudio: attachedAudio });
      }
      throw Object.assign(new Error(`missing ${id}`), { status: 404, name: "not_found" });
    });
    db.put.mockResolvedValue({ rev: "3-song" });

    store.dispatch(
      itemSlice.actions.setActiveItem(
        createSongDoc({ _rev: "1-song", songAudio: previousAudio }),
      ),
    );
    store.dispatch(itemSlice.actions._setName("Edited while uploading"));
    store.dispatch(
      itemSlice.actions.applyPersistedSongAudio({
        owner: { ...store.getState().undoable.present.item.contentOwner, itemId: "song-1", itemType: "song" },
        songAudio: attachedAudio,
        persistedDoc: createSongDoc({
          _rev: "2-song",
          name: "Edited while uploading",
          songAudio: attachedAudio,
        }),
      }),
    );

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.get).toHaveBeenCalledWith("song-1");
    // The audio operation already committed the same song title. The autosave
    // acknowledges that authored intention without creating another revision.
    expect(db.put).not.toHaveBeenCalled();
    expect(store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
    expect(store.getState().undoable.present.item.baseItem?._rev).toBe("2-song");
    expect(store.getState().undoable.present.item.songAudio).toEqual(
      attachedAudio,
    );
  });

  it("preserves newer persisted song audio during an ordinary item autosave", async () => {
    jest.useFakeTimers();
    const { store, itemSlice, db, songPersistence } = loadStoreWithItemPersistence();
    const staleAudio = createSongAudio("audio-old");
    const persistedAudio = createSongAudio("audio-new");
    const persistedSong = createSongDoc({ _rev: "2-song", songAudio: persistedAudio });
    db.get.mockImplementation(async (id: string) => {
      if (id.startsWith("song-v2:root:")) {
        throw Object.assign(new Error("Not found"), { status: 404 });
      }
      return persistedSong;
    });
    db.put.mockResolvedValue({ ok: true, id: "song-1", rev: "3-song" });

    store.dispatch(
      itemSlice.actions.setActiveItem(
        createSongDoc({ _rev: "1-song", songAudio: staleAudio }),
      ),
    );
    store.dispatch(itemSlice.actions._setName("Edited Song"));

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.put).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Edited Song",
        songAudio: persistedAudio,
      }),
    );
    expect(songPersistence.saveSong).toHaveBeenCalledTimes(1);
    expect(songPersistence.saveSong).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ name: "Edited Song", songAudio: persistedAudio }),
      expect.objectContaining({ _rev: "2-song", songAudio: persistedAudio }),
      undefined,
      undefined,
      expect.any(Function),
    );
    songPersistence.saveSong.mockClear();
  });

  it("uses baseItem intent for v2 autosave, preserves remote siblings, and advances the baseline", async () => {
    jest.useFakeTimers();
    const { store, itemSlice, db } = loadStoreWithItemPersistence();
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const persistence = require("../utils/songPersistence");
    const { serializeSongToV2Documents, hydrateSongFromV2Documents } = persistence;
    const authored = createSongDoc({
      arrangements: [{ id: "a", name: "A", formattedLyrics: [], songOrder: [], slides: [
        { id: "a1", name: "A1", type: "Verse", boxes: [{ id: "a-box", words: "A old", width: 1920, height: 1080 }] },
        { id: "b1", name: "B1", type: "Verse", boxes: [{ id: "b-box", words: "B old", width: 1920, height: 1080 }] },
      ] }],
    });
    const physical = serializeSongToV2Documents(authored);
    const docs = new Map<string, any>();
    docs.set(physical.root._id, { ...physical.root, _rev: "1-root" });
    physical.arrangements.forEach((doc: any) => docs.set(doc._id, { ...doc, _rev: "1-arr" }));
    physical.slides.forEach((doc: any) => docs.set(doc._id, { ...doc, _rev: "1-slide" }));
    db.get.mockImplementation(async (id: string) => {
      const found = docs.get(id);
      if (!found) throw Object.assign(new Error("missing"), { status: 404, name: "not_found" });
      return found;
    });
    mockV2AllDocs(db as any, docs);
    let sequence = 1;
    db.put.mockImplementation(async (next: any) => {
      const existing = docs.get(next._id);
      if (existing && next._rev !== existing._rev) throw Object.assign(new Error("conflict"), { status: 409 });
      const rev = `${++sequence}-saved`;
      docs.set(next._id, { ...next, _rev: rev });
      return { ok: true, id: next._id, rev };
    });
    const baseline = hydrateSongFromV2Documents(docs.get(physical.root._id), physical.arrangements.map((doc: any) => docs.get(doc._id)), physical.slides.map((doc: any) => docs.get(doc._id)));
    const remoteB = docs.get(physical.slides[1]._id);
    docs.set(remoteB._id, { ...remoteB, boxes: [{ ...remoteB.boxes[0], words: "B remote" }], _rev: "2-remote" });
    store.dispatch(itemSlice.actions.setActiveItem(baseline));
    const localSlides = baseline.arrangements[0].slides.map((slide: any) => ({ ...slide, boxes: slide.id === "a1" ? [{ ...slide.boxes[0], words: "A local" }] : slide.boxes }));
    store.dispatch(itemSlice.actions._updateSlides(localSlides));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.put.mock.calls.map(([doc]: [any]) => doc._id)).toEqual([physical.slides[0]._id]);
    expect(store.getState().undoable.present.item.baseItem.arrangements[0].slides[1].boxes[0].words).toBe("B remote");
    expect(store.getState().undoable.present.item.hasRemoteUpdate).toBe(false);
    expect(store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
    const librarySong = store.getState().allDocs.allSongDocs.find((doc: any) => doc._id === "song-1");
    expect(librarySong.arrangements[0].slides).toEqual([]);
    store.dispatch(itemSlice.actions.applyPendingRemoteItem());
    expect(store.getState().undoable.present.item.arrangements[0].slides[1].boxes[0].words).toBe("B remote");
    const nextSlides = store.getState().undoable.present.item.arrangements[0].slides.map((slide: any) => ({ ...slide, boxes: slide.id === "b1" ? [{ ...slide.boxes[0], words: "B next" }] : slide.boxes }));
    store.dispatch(itemSlice.actions._updateSlides(nextSlides));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(docs.get(physical.slides[1]._id).boxes[0].words).toBe("B next");
    expect(store.getState().undoable.present.item.baseItem.arrangements[0].slides[1].boxes[0].words).toBe("B next");
  });

  it("keeps a v2 same-slide draft dirty when a concurrent edit conflicts", async () => {
    jest.useFakeTimers();
    const { store, itemSlice, db } = loadStoreWithItemPersistence();
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const persistence = require("../utils/songPersistence");
    const { serializeSongToV2Documents, hydrateSongFromV2Documents } = persistence;
    const authored = createSongDoc({ arrangements: [{ id: "a", name: "A", formattedLyrics: [], songOrder: [], slides: [
      { id: "a1", name: "A1", type: "Verse", boxes: [{ id: "box", words: "old", width: 1920, height: 1080 }] },
    ] }] });
    const physical = serializeSongToV2Documents(authored);
    const docs = new Map<string, any>([
      [physical.root._id, { ...physical.root, _rev: "1-root" }],
      ...physical.arrangements.map((doc: any) => [doc._id, { ...doc, _rev: "1-arr" }]),
      ...physical.slides.map((doc: any) => [doc._id, { ...doc, _rev: "1-slide" }]),
    ]);
    db.get.mockImplementation(async (id: string) => {
      const found = docs.get(id);
      if (!found) throw Object.assign(new Error("missing"), { status: 404, name: "not_found" });
      return found;
    });
    mockV2AllDocs(db as any, docs);
    const slide = docs.get(physical.slides[0]._id);
    docs.set(slide._id, { ...slide, boxes: [{ ...slide.boxes[0], words: "remote" }], _rev: "2-remote" });
    const baseline = hydrateSongFromV2Documents(docs.get(physical.root._id), physical.arrangements.map((doc: any) => docs.get(doc._id)), [slide]);
    store.dispatch(itemSlice.actions.setActiveItem(baseline));
    store.dispatch(itemSlice.actions._updateSlides([{ ...baseline.arrangements[0].slides[0], boxes: [{ ...baseline.arrangements[0].slides[0].boxes[0], words: "local" }] }]));
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.put).not.toHaveBeenCalled();
    expect(store.getState().undoable.present.item.hasPendingUpdate).toBe(true);
    expect(store.getState().undoable.present.item.hasRemoteUpdate).toBe(true);
    expect(store.getState().undoable.present.item.arrangements[0].slides[0].boxes[0].words).toBe("local");
    expect(store.getState().undoable.present.item.remoteUpdateReason).toBe("song-content-conflict");

    // A late acknowledgment must not replace the unresolved remote choice or
    // make the local draft look persisted.
    store.dispatch(itemSlice.actions.markItemPersisted(baseline, baseline));
    expect(store.getState().undoable.present.item.hasPendingUpdate).toBe(true);
    expect(store.getState().undoable.present.item.hasRemoteUpdate).toBe(true);
    expect(store.getState().undoable.present.item.remoteUpdateReason).toBe("song-content-conflict");
    expect(store.getState().undoable.present.item.arrangements[0].slides[0].boxes[0].words).toBe("local");
    expect(store.getState().undoable.present.item.pendingRemoteItem.arrangements[0].slides[0].boxes[0].words).toBe("remote");
    expect(errorSpy).toHaveBeenCalledWith("Could not save active song draft", expect.objectContaining({ name: "SongV2ConcurrentEditError" }));
  });

  it("keeps a failed Song v2 network save pending without classifying it as a content conflict", async () => {
    jest.useFakeTimers();
    const { store, itemSlice, db } = loadStoreWithItemPersistence();
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const persistence = require("../utils/songPersistence");
    const { serializeSongToV2Documents, hydrateSongFromV2Documents } = persistence;
    const authored = createSongDoc({ arrangements: [{ id: "a", name: "A", formattedLyrics: [], songOrder: [], slides: [
      { id: "a1", name: "A1", type: "Verse", boxes: [{ id: "box", words: "old", width: 1920, height: 1080 }] },
    ] }] });
    const physical = serializeSongToV2Documents(authored);
    const docs = new Map<string, any>([
      [physical.root._id, { ...physical.root, _rev: "1-root" }],
      ...physical.arrangements.map((doc: any) => [doc._id, { ...doc, _rev: "1-arr" }]),
      ...physical.slides.map((doc: any) => [doc._id, { ...doc, _rev: "1-slide" }]),
    ]);
    db.get.mockImplementation(async (id: string) => {
      const found = docs.get(id);
      if (!found) throw Object.assign(new Error("missing"), { status: 404, name: "not_found" });
      return found;
    });
    mockV2AllDocs(db as any, docs);
    db.put.mockRejectedValue(Object.assign(new Error("offline"), { status: 500 }));
    const baseline = hydrateSongFromV2Documents(
      docs.get(physical.root._id),
      physical.arrangements.map((doc: any) => docs.get(doc._id)),
      physical.slides.map((doc: any) => docs.get(doc._id)),
    );
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    store.dispatch(itemSlice.actions.setActiveItem(baseline));
    store.dispatch(itemSlice.actions._updateSlides([{
      ...baseline.arrangements[0].slides[0],
      boxes: [{ ...baseline.arrangements[0].slides[0].boxes[0], words: "local draft" }],
    }]));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    const active = store.getState().undoable.present.item;
    expect(docs.get(physical.slides[0]._id).boxes[0].words).toBe("old");
    expect(active.arrangements[0].slides[0].boxes[0].words).toBe("local draft");
    expect(active.hasPendingUpdate).toBe(true);
    expect(active.remoteUpdateReason).toBeNull();
    expect(active.hasRemoteUpdate).toBe(false);
    errorSpy.mockRestore();
  });

  it("preserves an open v1 draft and surfaces a migration that wins at the commit check", async () => {
    jest.useFakeTimers();
    const { store, itemSlice, db } = loadStoreWithItemPersistence();
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { serializeSongToV2Documents } = require("../utils/songPersistence");
    const authored: any = createSongDoc({ arrangements: [{ id: "a", name: "A", formattedLyrics: [], songOrder: [], slides: [
      { id: "a1", name: "A1", type: "Verse", boxes: [{ id: "box", words: "before", width: 1920, height: 1080 }] },
    ] }] });
    const physical = serializeSongToV2Documents(authored);
    const v2Docs = new Map<string, any>([
      [physical.root._id, { ...physical.root, _rev: "2-root" }],
      ...physical.arrangements.map((doc: any) => [doc._id, { ...doc, _rev: "2-arr" }]),
      ...physical.slides.map((doc: any) => [doc._id, { ...doc, _rev: "2-slide" }]),
    ]);
    let rootReads = 0;
    db.get.mockImplementation(async (id: string) => {
      if (id === physical.root._id) {
        rootReads += 1;
        if (rootReads >= 2) return v2Docs.get(id);
        throw Object.assign(new Error("not found"), { status: 404, name: "not_found" });
      }
      if (id === authored._id) return authored;
      const doc = v2Docs.get(id);
      if (doc) return doc;
      throw Object.assign(new Error("not found"), { status: 404, name: "not_found" });
    });
    mockV2AllDocs(db as any, v2Docs);
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    store.dispatch(itemSlice.actions.setActiveItem(authored));
    store.dispatch(itemSlice.actions._updateSlides([{
      ...authored.arrangements[0].slides[0],
      boxes: [{ ...authored.arrangements[0].slides[0].boxes[0], words: "draft from old editor" }],
    }]));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    const active = store.getState().undoable.present.item;
    expect(db.put).not.toHaveBeenCalled();
    expect(active.hasPendingUpdate).toBe(true);
    expect(active.hasRemoteUpdate).toBe(true);
    expect(active.remoteUpdateReason).toBe("song-version-transition");
    expect(active.arrangements[0].slides[0].boxes[0].words).toBe("draft from old editor");
    expect(active.pendingRemoteItem.docType).toBe("song-v2-root");
    expect(errorSpy).toHaveBeenCalledWith("Could not save active song draft", expect.objectContaining({ name: "SongV2VersionTransitionError" }));
  });

  it("retries a partial v2 autosave, advances the baseline, and clears dirty state", async () => {
    jest.useFakeTimers();
    const { store, itemSlice, db } = loadStoreWithItemPersistence();
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { serializeSongToV2Documents, hydrateSongFromV2Documents } = require("../utils/songPersistence");
    const authored = createSongDoc({ shouldSkipTitle: false, arrangements: [{ id: "a", name: "A", formattedLyrics: [], songOrder: [], slides: [
      { id: "a1", name: "A1", type: "Verse", boxes: [{ id: "a-box", words: "A old", width: 1920, height: 1080 }] },
      { id: "b1", name: "B1", type: "Verse", boxes: [{ id: "b-box", words: "B old", width: 1920, height: 1080 }] },
    ] }] });
    const physical = serializeSongToV2Documents(authored);
    const docs = new Map<string, any>([
      [physical.root._id, { ...physical.root, _rev: "1-root" }],
      ...physical.arrangements.map((doc: any) => [doc._id, { ...doc, _rev: "1-arr" }]),
      ...physical.slides.map((doc: any) => [doc._id, { ...doc, _rev: "1-slide" }]),
    ]);
    db.get.mockImplementation(async (id: string) => {
      const found = docs.get(id);
      if (!found) throw Object.assign(new Error("missing"), { status: 404, name: "not_found" });
      return found;
    });
    mockV2AllDocs(db as any, docs);
    let sequence = 1;
    let failed = false;
    db.put.mockImplementation(async (next: any) => {
      if (next._id === physical.slides[1]._id && !failed) {
        failed = true;
        throw new Error("temporary offline failure");
      }
      const existing = docs.get(next._id);
      if (existing && next._rev !== existing._rev) throw Object.assign(new Error("conflict"), { status: 409 });
      const rev = `${++sequence}-saved`;
      docs.set(next._id, { ...next, _rev: rev });
      return { ok: true, id: next._id, rev };
    });
    const baseline = hydrateSongFromV2Documents(docs.get(physical.root._id), physical.arrangements.map((doc: any) => docs.get(doc._id)), physical.slides.map((doc: any) => docs.get(doc._id)));
    store.dispatch(itemSlice.actions.setActiveItem(baseline));
    const localSlides = baseline.arrangements[0].slides.map((slide: any, index: number) => ({ ...slide, boxes: [{ ...slide.boxes[0], words: `Local ${index + 1}` }] }));
    store.dispatch(itemSlice.actions._updateSlides(localSlides));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(db.put.mock.calls.map(([doc]: [any]) => doc._id)).toEqual([physical.slides[0]._id, physical.slides[1]._id]);
    expect(store.getState().undoable.present.item.hasPendingUpdate).toBe(true);
    expect(store.getState().undoable.present.item.baseItem.arrangements[0].slides[0].boxes[0].words).toBe("A old");

    store.dispatch(itemSlice.actions._updateSlides(store.getState().undoable.present.item.arrangements[0].slides));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(db.put.mock.calls.slice(2).map(([doc]: [any]) => doc._id)).toEqual([physical.slides[1]._id]);
    expect(store.getState().undoable.present.item.baseItem.arrangements[0].slides.map((slide: any) => slide.boxes[0].words)).toEqual(["Local 1", "Local 2"]);
    expect(store.getState().undoable.present.item.hasPendingUpdate).toBe(false);
    expect(store.getState().undoable.present.item.hasRemoteUpdate).toBe(false);
    expect(store.getState().allDocs.allSongDocs.find((doc: any) => doc._id === "song-1").arrangements[0].slides).toEqual([]);
  });

  it("buffers remote content after a late v2 Pouch 409 while preserving the dirty draft", async () => {
    jest.useFakeTimers();
    const { store, itemSlice, db } = loadStoreWithItemPersistence();
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { serializeSongToV2Documents, hydrateSongFromV2Documents } = require("../utils/songPersistence");
    const authored = createSongDoc({ shouldSkipTitle: false, arrangements: [{ id: "a", name: "A", formattedLyrics: [], songOrder: [], slides: [
      { id: "a1", name: "A1", type: "Verse", boxes: [{ id: "box", words: "old", width: 1920, height: 1080 }] },
    ] }] });
    const physical = serializeSongToV2Documents(authored);
    const docs = new Map<string, any>([
      [physical.root._id, { ...physical.root, _rev: "1-root" }],
      ...physical.arrangements.map((doc: any) => [doc._id, { ...doc, _rev: "1-arr" }]),
      ...physical.slides.map((doc: any) => [doc._id, { ...doc, _rev: "1-slide" }]),
    ]);
    db.get.mockImplementation(async (id: string) => {
      const found = docs.get(id);
      if (!found) throw Object.assign(new Error("missing"), { status: 404, name: "not_found" });
      return found;
    });
    mockV2AllDocs(db as any, docs);
    db.put.mockImplementation(async (next: any) => {
      const remote = { ...next, boxes: [{ ...next.boxes[0], words: "remote" }], _rev: "2-remote" };
      docs.set(next._id, remote);
      throw Object.assign(new Error("late conflict"), { status: 409 });
    });
    const baseline = hydrateSongFromV2Documents(docs.get(physical.root._id), physical.arrangements.map((doc: any) => docs.get(doc._id)), physical.slides.map((doc: any) => docs.get(doc._id)));
    store.dispatch(itemSlice.actions.setActiveItem(baseline));
    store.dispatch(itemSlice.actions._updateSlides([{ ...baseline.arrangements[0].slides[0], boxes: [{ ...baseline.arrangements[0].slides[0].boxes[0], words: "local" }] }]));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    const item = store.getState().undoable.present.item;
    expect(item.hasPendingUpdate).toBe(true);
    expect(item.hasRemoteUpdate).toBe(true);
    expect(item.arrangements[0].slides[0].boxes[0].words).toBe("local");
    expect(item.pendingRemoteItem.arrangements[0].slides[0].boxes[0].words).toBe("remote");
    expect(item.baseItem.arrangements[0].slides[0].boxes[0].words).toBe("old");
  });

  it("omits legacy root slides from song saves and retains non-song slide persistence", async () => {
    jest.useFakeTimers();
    const { store, itemSlice, db, songPersistence } = loadStoreWithItemPersistence();
    const arrangementSlide = { id: "arr-slide", name: "Verse", type: "Verse", boxes: [] };
    const persistedSong = createSongDoc({
      _rev: "1-song", slides: [{ id: "legacy", name: "Legacy", type: "Verse", boxes: [] }],
      arrangements: [{ id: "arr-1", name: "Master", formattedLyrics: [], songOrder: [], slides: [arrangementSlide] }],
    });
    db.get.mockImplementation(async (id: string) => {
      if (id.startsWith("song-v2:root:")) {
        throw Object.assign(new Error("Not found"), { status: 404 });
      }
      return persistedSong;
    });
    db.put.mockResolvedValue({ ok: true, id: "song-1", rev: "2-song" });
    store.dispatch(itemSlice.actions.setActiveItem(createSongDoc({
      _rev: "1-song", slides: [{ id: "legacy", name: "Legacy", type: "Verse", boxes: [] }],
      arrangements: [{ id: "arr-1", name: "Master", formattedLyrics: [], songOrder: [], slides: [arrangementSlide] }],
    })));
    store.dispatch(itemSlice.actions._setName("Saved Song"));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    const savedSong = db.put.mock.calls[0][0];
    expect(savedSong).not.toHaveProperty("slides");
    expect(savedSong.arrangements[0].slides).toEqual([arrangementSlide]);
    expect(songPersistence.saveSong).toHaveBeenCalledTimes(1);
    songPersistence.saveSong.mockClear();

    const nonSong = createTimerItem({ _rev: "1-timer" });
    store.dispatch(itemSlice.actions.setActiveItem(nonSong));
    db.get.mockResolvedValue(nonSong);
    db.put.mockClear();
    store.dispatch(itemSlice.actions._setName("Saved Timer"));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(db.put.mock.calls[0][0].slides).toEqual(nonSong.slides);
    expect(songPersistence.saveSong).not.toHaveBeenCalled();
  });

  it("updates the selected arrangement's compact monitor layout when source sizing inputs change", async () => {
    const { store, itemSlice, updateSlides } = loadStoreWithItemPersistence();
    const initialSlide = {
      id: "verse-1",
      name: "Verse 1",
      type: "Verse",
      boxes: [{ words: "" }, { words: "short", width: 100, isBold: false, isItalic: false }],
    };
    store.dispatch(itemSlice.actions.setActiveItem(createSongDoc({
      monitorLayout: undefined,
      arrangements: [{
        id: "arr-1", name: "Master", formattedLyrics: [], songOrder: [],
        monitorLayout: { currentFontSizePx: 1, nextFontSizePx: 2 },
        slides: [initialSlide],
      }],
    })));

    const updatedSlide = {
      ...initialSlide,
      boxes: [initialSlide.boxes[0], { ...initialSlide.boxes[1], words: "a much longer lyric line that should need more space" }],
    };
    await store.dispatch(updateSlides({ slides: [updatedSlide] })).unwrap();

    const state = store.getState().undoable.present.item;
    expect(state.slides).toEqual([]);
    expect(state.arrangements[0].slides).toEqual([updatedSlide]);
    expect(state.arrangements[0].monitorLayout).not.toEqual({
      currentFontSizePx: 1,
      nextFontSizePx: 2,
    });
  });

  it("does not restore removed song audio during an ordinary item autosave", async () => {
    jest.useFakeTimers();
    const { store, itemSlice, db } = loadStoreWithItemPersistence();
    const staleAudio = createSongAudio("audio-old");
    db.get.mockImplementation(async (id: string) => {
      if (id !== "song-1") {
        throw Object.assign(new Error("missing document"), { status: 404 });
      }
      return createSongDoc({ _rev: "2-song" });
    });
    db.put.mockResolvedValue({ ok: true, id: "song-1", rev: "3-song" });

    store.dispatch(
      itemSlice.actions.setActiveItem(
        createSongDoc({ _rev: "1-song", songAudio: staleAudio }),
      ),
    );
    store.dispatch(itemSlice.actions._setName("Edited Song"));

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.put).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Edited Song",
        _id: "song-1",
        type: "song",
      }),
    );
    expect(db.put.mock.calls[0][0]).not.toHaveProperty("songAudio");
  });

  it("keeps a delayed item save on its original database and out of the new church state", async () => {
    jest.useFakeTimers();
    const { store, itemSlice, db: dbA, postMessage, setGlobalDb } =
      loadStoreWithItemPersistence();
    dbA.get.mockImplementation(async (id: string) => {
      if (id.startsWith("song-v2:root:")) {
        throw Object.assign(new Error("missing"), { status: 404, name: "not_found" });
      }
      return createSongDoc({ _rev: "1-song", _id: id });
    });
    dbA.put.mockResolvedValue({ ok: true, id: "song-1", rev: "2-song" });
    const dbB = { get: jest.fn(), put: jest.fn() };

    store.dispatch(itemSlice.actions.setActiveItem(createSongDoc({ _rev: "1-song" })));
    await flushListenerEffects();
    dbA.put.mockClear();
    postMessage.mockClear();
    store.dispatch(itemSlice.actions._setName("Church A edit"));
    store.dispatch({ type: "RESET" });
    setGlobalDb(dbB);

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(dbB.get).not.toHaveBeenCalled();
    expect(dbB.put).not.toHaveBeenCalled();
    expect(dbA.put).toHaveBeenCalledWith(expect.objectContaining({ name: "Church A edit" }));
    expect(postMessage).not.toHaveBeenCalled();
    expect(store.getState().undoable.present.item.name).not.toBe("Church A edit");
    jest.useRealTimers();
  });

  it("persists and reloads a custom free section name", async () => {
    jest.useFakeTimers();
    const { store, itemSlice, updateSlides, db } =
      loadStoreWithItemPersistence();
    const slides = [
      {
        id: "section-4",
        type: "Section",
        name: "Section 4",
        boxes: [],
      },
    ];
    const renamedSections = [
      {
        sectionNum: 4,
        name: "First",
        words: "Section text",
        slideSpan: 1,
      },
    ];
    db.get.mockResolvedValue(
      createSongDoc({
        _rev: "1-free",
        _id: "free-1",
        type: "free",
        slides,
        formattedSections: [
          { sectionNum: 4, words: "Section text", slideSpan: 1 },
        ],
      }),
    );
    db.put.mockResolvedValue({ ok: true, id: "free-1", rev: "2-free" });

    store.dispatch(
      itemSlice.actions.setActiveItem(
        createSongDoc({
          _rev: "1-free",
          _id: "free-1",
          type: "free",
          slides,
          formattedSections: [
            { sectionNum: 4, words: "Section text", slideSpan: 1 },
          ],
        }),
      ),
    );
    store.dispatch(
      updateSlides({ slides, formattedSections: renamedSections }),
    );

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.put).toHaveBeenCalledWith(
      expect.objectContaining({ formattedSections: renamedSections }),
    );
    const savedItem = db.put.mock.calls[0][0];
    store.dispatch(itemSlice.actions.setActiveItem(savedItem));
    expect(store.getState().undoable.present.item.formattedSections).toEqual(
      renamedSections,
    );
  });

  it("clears transient item loading flags after undo restores a prior item snapshot", async () => {
    jest.useFakeTimers();

    let storeModule: any;
    let itemSliceModule: any;
    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: { db: undefined, database: undefined },
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      itemSliceModule = require("./itemSlice");
    });

    const store = storeModule.default;
    const { itemSlice } = itemSliceModule;

    store.dispatch({ type: storeModule.CREDITS_EDITOR_PAGE_READY });
    jest.runAllTimers();

    store.dispatch(
      itemSlice.actions.setActiveItem({
        name: "Original Name",
        _id: "item-b",
        type: "song",
        selectedArrangement: 0,
        selectedSlide: 0,
        selectedBox: 1,
        arrangements: [],
        slides: [],
        shouldSendTo: {
          projector: true,
          monitor: true,
          stream: true,
        },
      }),
    );
    store.dispatch(itemSlice.actions.setItemIsLoading(true));
    store.dispatch(itemSlice.actions._setName("Edited Name"));
    store.dispatch(itemSlice.actions.setItemIsLoading(false));

    expect(store.getState().undoable.past).toHaveLength(1);

    store.dispatch({ type: "@@redux-undo/UNDO" });
    await Promise.resolve();

    const state = store.getState().undoable.present.item;
    expect(state._id).toBe("item-b");
    expect(state.name).toBe("Original Name");
    expect(state.isLoading).toBe(false);
    expect(state.isSectionLoading).toBe(false);
  });

  it("preserves slide selection but clears background-target UI on item undo/redo", async () => {
    jest.useFakeTimers();

    let storeModule: any;
    let itemSliceModule: any;
    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: { db: undefined, database: undefined },
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      itemSliceModule = require("./itemSlice");
    });

    const store = storeModule.default;
    const { itemSlice } = itemSliceModule;

    store.dispatch({ type: storeModule.CREDITS_EDITOR_PAGE_READY });
    jest.runAllTimers();

    const slides = [
      { id: "s1", name: "V1", type: "Verse", boxes: [{ words: "a" }] },
      { id: "s2", name: "C", type: "Chorus", boxes: [{ words: "b" }] },
      { id: "s3", name: "V2", type: "Verse", boxes: [{ words: "c" }] },
    ];
    store.dispatch(
      itemSlice.actions.setActiveItem({
        ...createSongDoc(),
        arrangements: [{ name: "A", slides }],
        slides: [],
      }),
    );
    store.dispatch(itemSlice.actions._setName("Edited Name"));
    store.dispatch(itemSlice.actions.setSelectedSlide(2));
    store.dispatch(itemSlice.actions.toggleBackgroundTargetSlideId("s2"));
    store.dispatch(itemSlice.actions.setBackgroundTargetRangeAnchorId("s1"));
    store.dispatch(itemSlice.actions.setMobileBackgroundTargetSelectMode(true));

    expect(store.getState().undoable.past).toHaveLength(1);

    store.dispatch({ type: "@@redux-undo/UNDO" });
    await Promise.resolve();

    let item = store.getState().undoable.present.item;
    expect(item.name).toBe("Song 1");
    expect(item.selectedSlide).toBe(2);
    expect(item.backgroundTargetSlideIds).toEqual([]);
    expect(item.backgroundTargetRangeAnchorId).toBeNull();
    expect(item.mobileBackgroundTargetSelectMode).toBe(false);

    store.dispatch({ type: "@@redux-undo/REDO" });
    await Promise.resolve();

    item = store.getState().undoable.present.item;
    expect(item.name).toBe("Edited Name");
    expect(item.selectedSlide).toBe(2);
    expect(item.backgroundTargetSlideIds).toEqual([]);
    expect(item.backgroundTargetRangeAnchorId).toBeNull();
    expect(item.mobileBackgroundTargetSelectMode).toBe(false);
  });

  it("keeps overlay undo focused on the overlay whose edit was undone", async () => {
    jest.useFakeTimers();

    let storeModule: any;
    let overlaySliceModule: any;
    let overlaysSliceModule: any;
    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: undefined,
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      overlaySliceModule = require("./overlaySlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      overlaysSliceModule = require("./overlaysSlice");
    });

    const store = storeModule.default;
    const { overlaySlice } = overlaySliceModule;
    const { overlaysSlice } = overlaysSliceModule;

    const overlayA = createOverlay("overlay-a", "Alpha");
    const overlayB = createOverlay("overlay-b", "Beta");

    store.dispatch({ type: storeModule.CREDITS_EDITOR_PAGE_READY });
    jest.runAllTimers();

    store.dispatch(
      overlaysSlice.actions.initiateOverlayList([overlayA, overlayB]),
    );
    store.dispatch({ type: "@@redux-undo/CLEAR_HISTORY" });
    store.dispatch(overlaySlice.actions.selectOverlay(overlayA));

    jest.setSystemTime(1000);
    store.dispatch(
      overlaySlice.actions.updateOverlay({ ...overlayA, name: "Alpha 1" }),
    );
    store.dispatch(
      overlaysSlice.actions.updateOverlayInList({
        ...overlayA,
        name: "Alpha 1",
      }),
    );

    store.dispatch(overlaySlice.actions.selectOverlay(overlayB));

    jest.setSystemTime(2000);
    store.dispatch(
      overlaySlice.actions.updateOverlay({ ...overlayB, name: "Beta 1" }),
    );
    store.dispatch(
      overlaysSlice.actions.updateOverlayInList({
        ...overlayB,
        name: "Beta 1",
      }),
    );

    store.dispatch({ type: "@@redux-undo/UNDO" });
    await flushListenerEffects();

    let state = store.getState().undoable.present;
    expect(state.overlay.selectedOverlay).toEqual(
      expect.objectContaining({ id: "overlay-b", name: "Beta" }),
    );
    expect(state.overlays.list).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "overlay-a", name: "Alpha 1" }),
        expect.objectContaining({ id: "overlay-b", name: "Beta" }),
      ]),
    );

    store.dispatch({ type: "@@redux-undo/UNDO" });
    await flushListenerEffects();

    state = store.getState().undoable.present;
    expect(state.overlay.selectedOverlay).toEqual(
      expect.objectContaining({ id: "overlay-a", name: "Alpha" }),
    );
    expect(state.overlays.list).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "overlay-a", name: "Alpha" }),
        expect.objectContaining({ id: "overlay-b", name: "Beta" }),
      ]),
    );

    store.dispatch({ type: "@@redux-undo/REDO" });
    await flushListenerEffects();

    state = store.getState().undoable.present;
    expect(state.overlay.selectedOverlay).toEqual(
      expect.objectContaining({ id: "overlay-a", name: "Alpha 1" }),
    );
    expect(state.overlays.list).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "overlay-a", name: "Alpha 1" }),
        expect.objectContaining({ id: "overlay-b", name: "Beta" }),
      ]),
    );

    store.dispatch({ type: "@@redux-undo/REDO" });
    await flushListenerEffects();

    state = store.getState().undoable.present;
    expect(state.overlay.selectedOverlay).toEqual(
      expect.objectContaining({ id: "overlay-b", name: "Beta 1" }),
    );
    expect(state.overlays.list).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "overlay-a", name: "Alpha 1" }),
        expect.objectContaining({ id: "overlay-b", name: "Beta 1" }),
      ]),
    );
  });

  it("restores selection on undo after deleting an overlay and clears it on redo", async () => {
    jest.useFakeTimers();

    let storeModule: any;
    let overlaySliceModule: any;
    let overlaysSliceModule: any;
    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: undefined,
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      overlaySliceModule = require("./overlaySlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      overlaysSliceModule = require("./overlaysSlice");
    });

    const store = storeModule.default;
    const { overlaySlice } = overlaySliceModule;
    const { overlaysSlice } = overlaysSliceModule;

    const overlayA = createOverlay("overlay-a", "Alpha");
    const overlayB = createOverlay("overlay-b", "Beta");

    store.dispatch({ type: storeModule.CREDITS_EDITOR_PAGE_READY });
    jest.runAllTimers();

    store.dispatch(
      overlaysSlice.actions.initiateOverlayList([overlayA, overlayB]),
    );
    store.dispatch({ type: "@@redux-undo/CLEAR_HISTORY" });
    store.dispatch(overlaySlice.actions.selectOverlay(overlayB));

    jest.setSystemTime(1000);
    store.dispatch(overlaysSlice.actions.deleteOverlayFromList("overlay-b"));
    store.dispatch(overlaySlice.actions.deleteOverlay("overlay-b"));

    store.dispatch({ type: "@@redux-undo/UNDO" });
    await flushListenerEffects();

    let state = store.getState().undoable.present;
    expect(state.overlay.selectedOverlay).toEqual(
      expect.objectContaining({ id: "overlay-b", name: "Beta" }),
    );
    expect(state.overlays.list).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "overlay-a" }),
        expect.objectContaining({ id: "overlay-b" }),
      ]),
    );

    store.dispatch({ type: "@@redux-undo/REDO" });
    await flushListenerEffects();

    state = store.getState().undoable.present;
    expect(state.overlay.selectedOverlay).toBeUndefined();
    expect(state.overlays.list).toEqual([
      expect.objectContaining({ id: "overlay-a", name: "Alpha" }),
    ]);
  });

  it("clears overlay pending-update after deleting the currently selected overlay", async () => {
    jest.useFakeTimers();

    let storeModule: any;
    let overlaySliceModule: any;
    let overlaysSliceModule: any;
    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: undefined,
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      overlaySliceModule = require("./overlaySlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      overlaysSliceModule = require("./overlaysSlice");
    });

    const store = storeModule.default;
    const { overlaySlice } = overlaySliceModule;
    const { overlaysSlice } = overlaysSliceModule;

    const overlayA = createOverlay("overlay-a", "Alpha");
    const overlayB = createOverlay("overlay-b", "Beta");

    store.dispatch({ type: storeModule.CREDITS_EDITOR_PAGE_READY });
    jest.runAllTimers();

    store.dispatch(
      overlaysSlice.actions.initiateOverlayList([overlayA, overlayB]),
    );
    store.dispatch(overlaySlice.actions.selectOverlay(overlayB));
    store.dispatch(overlaysSlice.actions.deleteOverlayFromList("overlay-b"));
    store.dispatch(overlaySlice.actions.deleteOverlay("overlay-b"));

    jest.runAllTimers();
    await flushListenerEffects();

    const state = store.getState().undoable.present.overlay;
    expect(state.selectedOverlay).toBeUndefined();
    expect(state.hasPendingUpdate).toBe(false);
  });

  it("keeps the selected overlay current when undoing a multi-overlay formatting change", async () => {
    jest.useFakeTimers();

    let storeModule: any;
    let overlaySliceModule: any;
    let overlaysSliceModule: any;
    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: undefined,
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      overlaySliceModule = require("./overlaySlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      overlaysSliceModule = require("./overlaysSlice");
    });

    const store = storeModule.default;
    const { overlaySlice } = overlaySliceModule;
    const { overlaysSlice } = overlaysSliceModule;

    const overlayA = createOverlay("overlay-a", "Alpha");
    const overlayB = createOverlay("overlay-b", "Beta");

    store.dispatch({ type: storeModule.CREDITS_EDITOR_PAGE_READY });
    jest.runAllTimers();

    store.dispatch(
      overlaysSlice.actions.initiateOverlayList([overlayA, overlayB]),
    );
    store.dispatch({ type: "@@redux-undo/CLEAR_HISTORY" });
    store.dispatch(overlaySlice.actions.selectOverlay(overlayB));

    const selectedBeforeUpdate =
      store.getState().undoable.present.overlay.selectedOverlay;
    const updatedFormatting = {
      ...selectedBeforeUpdate.formatting,
      backgroundColor: "#123456",
    };

    jest.setSystemTime(1000);
    store.dispatch(
      overlaySlice.actions.updateOverlay({
        ...selectedBeforeUpdate,
        formatting: updatedFormatting,
      }),
    );
    store.dispatch(
      overlaysSlice.actions.updateOverlayInList({
        id: "overlay-a",
        formatting: updatedFormatting,
      }),
    );
    store.dispatch(
      overlaysSlice.actions.updateOverlayInList({
        id: "overlay-b",
        formatting: updatedFormatting,
      }),
    );

    store.dispatch({ type: "@@redux-undo/UNDO" });
    await flushListenerEffects();

    const state = store.getState().undoable.present;
    expect(state.overlay.selectedOverlay).toEqual(
      expect.objectContaining({ id: "overlay-b" }),
    );
    expect(state.overlay.selectedOverlay?.formatting?.backgroundColor).not.toBe(
      "#123456",
    );
    expect(
      state.overlays.list.find((overlay: any) => overlay.id === "overlay-a")
        ?.formatting?.backgroundColor,
    ).not.toBe("#123456");
    expect(
      state.overlays.list.find((overlay: any) => overlay.id === "overlay-b")
        ?.formatting?.backgroundColor,
    ).not.toBe("#123456");
  });

  it("keeps every undo overlay write on its original database during a church switch", async () => {
    jest.useFakeTimers();

    let storeModule: any;
    let overlaySliceModule: any;
    let overlaysSliceModule: any;
    const getMock = jest.fn((id: string) => {
      if (id === "overlay-overlay-a") {
        return Promise.resolve({
          _id: id,
          _rev: "1-a",
          docType: "overlay",
          ...createOverlay("overlay-a", "Alpha"),
        });
      }
      if (id === "overlay-overlay-c") {
        return Promise.resolve({
          _id: id,
          _rev: "1-c",
          docType: "overlay",
          ...createOverlay("overlay-c", "Gamma"),
        });
      }
      return Promise.reject(new Error(`Unexpected get ${id}`));
    });
    let releaseFirstPut!: (value: { rev: string }) => void;
    const firstPut = new Promise<{ rev: string }>((resolve) => { releaseFirstPut = resolve; });
    let putCount = 0;
    const putMock = jest.fn((doc: any) => {
      putCount += 1;
      return putCount === 1 ? firstPut : Promise.resolve({ rev: `${doc._rev || "1"}-next` });
    });
    const dbA = { get: getMock, put: putMock };
    const dbB = { get: jest.fn(), put: jest.fn() };
    let activeDb: any = dbA;

    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        get globalDb() { return activeDb; },
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: undefined,
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      overlaySliceModule = require("./overlaySlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      overlaysSliceModule = require("./overlaysSlice");
    });

    const store = storeModule.default;
    const { overlaySlice } = overlaySliceModule;
    const { overlaysSlice } = overlaysSliceModule;

    const overlayA = createOverlay("overlay-a", "Alpha");
    const overlayB = createOverlay("overlay-b", "Beta");
    const overlayC = createOverlay("overlay-c", "Gamma");

    store.dispatch({ type: storeModule.CREDITS_EDITOR_PAGE_READY });
    jest.runAllTimers();

    store.dispatch(
      overlaysSlice.actions.initiateOverlayList([overlayA, overlayB, overlayC]),
    );
    store.dispatch({ type: "@@redux-undo/CLEAR_HISTORY" });
    store.dispatch(overlaySlice.actions.selectOverlay(overlayB));
    const selectedBeforeUpdate = store.getState().undoable.present.overlay.selectedOverlay;
    const updatedFormatting = {
      ...selectedBeforeUpdate.formatting,
      backgroundColor: "#123456",
    };
    store.dispatch(overlaySlice.actions.updateOverlay({
      ...selectedBeforeUpdate,
      formatting: updatedFormatting,
    }));
    store.dispatch(overlaysSlice.actions.updateOverlayList([
      { ...overlayA, formatting: { ...overlayA.formatting, backgroundColor: "#123456" } },
      overlayB,
      { ...overlayC, formatting: { ...overlayC.formatting, backgroundColor: "#123456" } },
    ]));

    store.dispatch({ type: "@@redux-undo/UNDO" });
    jest.runAllTimers();
    for (let attempt = 0; attempt < 20 && putCount === 0; attempt += 1) await Promise.resolve();
    expect(putCount).toBeGreaterThan(0);
    activeDb = dbB;
    releaseFirstPut({ rev: "2-first" });
    for (let attempt = 0; attempt < 100 && putCount < 2; attempt += 1) {
      await Promise.resolve();
    }

    expect(getMock).toHaveBeenCalledWith("overlay-overlay-a");
    expect(getMock).toHaveBeenCalledWith("overlay-overlay-c");
    expect(putMock).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: "overlay-overlay-a",
        id: "overlay-a",
      }),
    );
    expect(putMock).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: "overlay-overlay-c",
        id: "overlay-c",
      }),
    );
    expect(dbB.get).not.toHaveBeenCalled();
    expect(dbB.put).not.toHaveBeenCalled();

    const state = store.getState().undoable.present;
    expect(state.overlay.selectedOverlay).toEqual(
      expect.objectContaining({ id: "overlay-b" }),
    );
    expect(state.overlay.selectedOverlay?.formatting?.backgroundColor).not.toBe("#123456");
    expect(state.overlays.list.find((overlay: any) => overlay.id === "overlay-a")?.formatting?.backgroundColor).not.toBe("#123456");
    expect(state.overlays.list.find((overlay: any) => overlay.id === "overlay-c")?.formatting?.backgroundColor).not.toBe("#123456");
  });

  it("buffers remote item docs instead of applying them while the active item is being edited", async () => {
    let storeModule: any;
    let itemSliceModule: any;
    let allDocsSliceModule: any;

    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: undefined,
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      itemSliceModule = require("./itemSlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      allDocsSliceModule = require("./allDocsSlice");
    });

    const store = storeModule.default;
    const { itemSlice } = itemSliceModule;
    const { allDocsSlice } = allDocsSliceModule;

    const baseDoc = createSongDoc();
    const remoteDoc = createSongDoc({
      name: "Remote Song Update",
      background: "background-b.jpg",
      songMetadata: {
        source: "lrclib",
        lrclibId: 5,
        trackName: "Remote Song Update",
        artistName: "Remote Artist",
        plainLyrics: "Words",
        syncedLyrics: null,
        importedAt: "2026-03-30T12:00:00.000Z",
      },
    });

    store.dispatch(
      itemSlice.actions.setActiveItem({ ...baseDoc, listId: "list-1" }),
    );
    store.dispatch(itemSlice.actions.setIsLyricsEditorOpen(true));
    store.dispatch(allDocsSlice.actions.applyItemDocumentChange({ id: remoteDoc._id, doc: remoteDoc }));
    await flushListenerEffects();

    const state = store.getState().undoable.present.item;
    expect(state.name).toBe("Song 1");
    expect(state.background).toBe("background-a.jpg");
    expect(state.hasRemoteUpdate).toBe(true);
    expect(state.pendingRemoteItem).toEqual(
      expect.objectContaining({
        _id: "song-1",
        name: "Remote Song Update",
        background: "background-b.jpg",
      }),
    );
  });

  it("does not buffer when refreshed doc matches local editor state (sync echo)", async () => {
    let storeModule: any;
    let itemSliceModule: any;
    let allDocsSliceModule: any;

    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: undefined,
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      itemSliceModule = require("./itemSlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      allDocsSliceModule = require("./allDocsSlice");
    });

    const store = storeModule.default;
    const { itemSlice } = itemSliceModule;
    const { allDocsSlice } = allDocsSliceModule;

    const baseDoc = createSongDoc();
    const remoteDoc = createSongDoc({
      background: "background-b.jpg",
      _rev: "2-rev",
      updatedAt: "2026-04-01T12:00:00.000Z",
    });

    store.dispatch(
      itemSlice.actions.setActiveItem({ ...baseDoc, listId: "list-1" }),
    );
    store.dispatch(itemSlice.actions.setBackground("background-b.jpg"));
    store.dispatch(allDocsSlice.actions.applyItemDocumentChange({ id: remoteDoc._id, doc: remoteDoc }));
    await flushListenerEffects();

    const state = store.getState().undoable.present.item;
    expect(state.background).toBe("background-b.jpg");
    expect(state.hasRemoteUpdate).toBe(false);
    expect(state.pendingRemoteItem).toBeNull();
  });

  it("applies refreshed remote docs immediately when the active item is not dirty", async () => {
    let storeModule: any;
    let itemSliceModule: any;
    let allDocsSliceModule: any;

    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: undefined,
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      itemSliceModule = require("./itemSlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      allDocsSliceModule = require("./allDocsSlice");
    });

    const store = storeModule.default;
    const { itemSlice } = itemSliceModule;
    const { allDocsSlice } = allDocsSliceModule;

    const baseDoc = createSongDoc({
      slides: [{ id: "slide-a", name: "A", type: "Verse", boxes: [] }],
    });
    const remoteDoc = createSongDoc({
      name: "Remote Song Update",
      background: "background-b.jpg",
      songMetadata: {
        source: "lrclib",
        lrclibId: 5,
        trackName: "Remote Song Update",
        artistName: "Remote Artist",
        plainLyrics: "Words",
        syncedLyrics: null,
        importedAt: "2026-03-30T12:00:00.000Z",
      },
      slides: [
        { id: "slide-a", name: "A", type: "Verse", boxes: [] },
        { id: "slide-b", name: "B", type: "Verse", boxes: [] },
      ],
    });

    store.dispatch(
      itemSlice.actions.setActiveItem({
        ...baseDoc,
        listId: "list-1",
        selectedSlide: 0,
        selectedBox: 1,
      }),
    );
    store.dispatch(allDocsSlice.actions.applyItemDocumentChange({ id: remoteDoc._id, doc: remoteDoc }));
    await flushListenerEffects();

    const state = store.getState().undoable.present.item;
    expect(state.name).toBe("Remote Song Update");
    expect(state.background).toBe("background-b.jpg");
    expect(state.listId).toBe("list-1");
    expect(state.songMetadata).toEqual(
      expect.objectContaining({
        source: "lrclib",
        lrclibId: 5,
        artistName: "Remote Artist",
      }),
    );
    expect(state.hasRemoteUpdate).toBe(false);
    expect(state.pendingRemoteItem).toBeNull();
  });

  it("switches quick-link monitor timers to the wrap-up slide when they expire", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

    let storeModule: any;
    let itemSliceModule: any;
    let timersSliceModule: any;
    let presentationSliceModule: any;

    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: { db: undefined, database: undefined },
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      itemSliceModule = require("./itemSlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      timersSliceModule = require("./timersSlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      presentationSliceModule = require("./presentationSlice");
    });

    const store = storeModule.default;
    const { itemSlice } = itemSliceModule;
    const { timersSlice } = timersSliceModule;
    const { presentationSlice } = presentationSliceModule;

    const timerItem = createTimerItem({ timerInfo: undefined });

    store.dispatch(itemSlice.actions.setActiveItem(timerItem));
    store.dispatch(presentationSlice.actions.toggleMonitorTransmitting());
    store.dispatch(
      presentationSlice.actions.updateMonitor({
        slide: timerItem.slides[0],
        name: "Countdown",
        type: "slide",
        timerId: "timer-1",
        itemId: "timer-item",
        skipTransmissionCheck: true,
      }),
    );
    store.dispatch(
      timersSlice.actions.addTimer({
        id: "timer-1",
        hostId: "host-123",
        name: "Countdown",
        timerType: "timer",
        status: "running",
        isActive: true,
        countdownTime: "00:05",
        duration: 5,
        remainingTime: 5,
        endTime: new Date("2026-01-01T00:00:01.000Z").toISOString(),
        showMinutesOnly: false,
      }),
    );

    jest.setSystemTime(new Date("2026-01-01T00:00:02.000Z"));
    store.dispatch(timersSlice.actions.tickTimers());
    await flushListenerEffects();

    const timerState = store
      .getState()
      .timers.timers.find((timer: any) => timer.id === "timer-1");
    const monitorInfo = toLegacyPresentationShape(
      store.getState().presentation,
    ).monitorInfo;
    expect(timerState).toEqual(
      expect.objectContaining({
        remainingTime: 0,
        status: "stopped",
      }),
    );
    expect(monitorInfo.slide).toEqual(timerItem.slides[1]);
    expect(monitorInfo.type).toBe("timer");
    expect(monitorInfo.timerId).toBe("timer-1");
    expect(monitorInfo.itemId).toBe("timer-item");
  });

  it("does not apply a Church A timer wrap-up slide after the active church changes", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    let storeModule: any;
    let itemSliceModule: any;
    let timersSliceModule: any;
    let presentationSliceModule: any;
    let resolveItem!: (item: any) => void;
    const dbA = { get: jest.fn(() => new Promise((resolve) => { resolveItem = resolve; })), put: jest.fn() };
    const dbB = { get: jest.fn(), put: jest.fn() };
    const firebaseA = { church: "a" };
    const firebaseB = { church: "b" };
    const fireInfo: any = { db: firebaseA, churchId: "church-a", canWriteSharedData: false, database: "main" };
    let activeDb: any;

    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        get globalDb() { return activeDb; },
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({ globalFireDbInfo: fireInfo, globalHostId: "host-123" }));
      jest.doMock("firebase/database", () => ({ ref: jest.fn((_db: unknown, path: string) => path), set: jest.fn(), get: jest.fn() }));
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      itemSliceModule = require("./itemSlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      timersSliceModule = require("./timersSlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      presentationSliceModule = require("./presentationSlice");
    });

    const store = storeModule.default;
    const { itemSlice } = itemSliceModule;
    const { timersSlice } = timersSliceModule;
    const { presentationSlice } = presentationSliceModule;
    const activeItem = createTimerItem({ _id: "church-b-active-item", timerInfo: undefined });
    const timerItem = createTimerItem({ _id: "church-a-timer-item", timerInfo: undefined });
    store.dispatch(itemSlice.actions.setActiveItem(activeItem));
    activeDb = dbA;
    store.dispatch(presentationSlice.actions.toggleMonitorTransmitting());
    const churchASlide = timerItem.slides[0];
    store.dispatch(presentationSlice.actions.updateMonitor({
      slide: churchASlide,
      name: "Church A timer",
      type: "slide",
      timerId: "timer-1",
      itemId: "church-a-wrap-up-item",
      skipTransmissionCheck: true,
    }));
    store.dispatch(timersSlice.actions.addTimer({
      id: "timer-1",
      hostId: "host-123",
      name: "Church A timer",
      timerType: "timer",
      status: "running",
      isActive: true,
      countdownTime: "00:05",
      duration: 5,
      remainingTime: 5,
      endTime: new Date("2026-01-01T00:00:01.000Z").toISOString(),
      showMinutesOnly: false,
    }));

    jest.setSystemTime(new Date("2026-01-01T00:00:02.000Z"));
    store.dispatch(timersSlice.actions.tickTimers());
    expect(store.getState().timers.timers.find((timer: any) => timer.id === "timer-1")).toEqual(
      expect.objectContaining({ remainingTime: 0, status: "stopped" }),
    );
    expect(toLegacyPresentationShape(store.getState().presentation).monitorInfo.itemId).toBe("church-a-wrap-up-item");
    for (let attempt = 0; attempt < 20 && dbA.get.mock.calls.length === 0; attempt += 1) await Promise.resolve();
    expect(dbA.get).toHaveBeenCalledWith("church-a-wrap-up-item");

    activeDb = dbB;
    fireInfo.db = firebaseB;
    fireInfo.churchId = "church-b";
    const churchBSlide = createScreenSlide("church-b-current", "Church B current");
    store.dispatch(presentationSlice.actions.updateMonitor({
      slide: churchBSlide,
      name: "Church B presentation",
      type: "slide",
      timerId: "timer-b",
      itemId: "church-b-item",
      skipTransmissionCheck: true,
    }));
    resolveItem(createSongDoc({ _id: "church-a-wrap-up-item", slides: [churchASlide, createScreenSlide("church-a-wrap-up", "A wrap-up")] }));
    await flushListenerEffects();

    const monitorInfo = toLegacyPresentationShape(store.getState().presentation).monitorInfo;
    expect(monitorInfo.slide).toEqual(churchBSlide);
    expect(monitorInfo.itemId).toBe("church-b-item");
    expect(dbB.get).not.toHaveBeenCalled();
    jest.useRealTimers();
  });

  it("persists finalized timer runtime onto the active timer item after starting", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-04-05T12:00:00.000Z"));

    let storeModule: any;
    let itemSliceModule: any;
    let timersSliceModule: any;

    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: { db: undefined, database: undefined },
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      itemSliceModule = require("./itemSlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      timersSliceModule = require("./timersSlice");
    });

    const store = storeModule.default;
    const { itemSlice } = itemSliceModule;
    const { timersSlice } = timersSliceModule;

    const timerItem = createTimerItem({
      timerInfo: {
        id: "timer-1",
        hostId: "host-123",
        name: "Countdown",
        timerType: "timer",
        status: "stopped",
        isActive: false,
        countdownTime: "00:05",
        duration: 5,
        remainingTime: 5,
        showMinutesOnly: false,
      },
    });

    store.dispatch(itemSlice.actions.setActiveItem(timerItem));
    store.dispatch(
      timersSlice.actions.updateTimer({
        id: "timer-1",
        timerInfo: {
          ...timerItem.timerInfo,
          status: "running",
          startedAt: new Date("2026-04-05T12:00:00.000Z").toISOString(),
        },
      }),
    );
    await flushListenerEffects();

    expect(store.getState().undoable.present.item.timerInfo).toEqual(
      expect.objectContaining({
        status: "running",
        isActive: true,
        endTime: new Date("2026-04-05T12:00:05.000Z").toISOString(),
      }),
    );
  });

  it("keeps the active timer item synced with live ticking state", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-04-05T12:00:00.000Z"));

    let storeModule: any;
    let itemSliceModule: any;
    let timersSliceModule: any;

    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: { db: undefined, database: undefined },
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: jest.fn(),
        set: jest.fn(),
        get: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      itemSliceModule = require("./itemSlice");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      timersSliceModule = require("./timersSlice");
    });

    const store = storeModule.default;
    const { itemSlice } = itemSliceModule;
    const { timersSlice } = timersSliceModule;

    const timerItem = createTimerItem({
      timerInfo: {
        id: "timer-1",
        hostId: "host-123",
        name: "Countdown",
        timerType: "timer",
        status: "running",
        isActive: true,
        countdownTime: "00:05",
        duration: 5,
        remainingTime: 5,
        endTime: new Date("2026-04-05T12:00:05.000Z").toISOString(),
        showMinutesOnly: false,
      },
    });

    store.dispatch(itemSlice.actions.setActiveItem(timerItem));
    store.dispatch(timersSlice.actions.syncTimers([timerItem.timerInfo]));
    await flushListenerEffects();

    jest.setSystemTime(new Date("2026-04-05T12:00:02.000Z"));
    store.dispatch(timersSlice.actions.tickTimers());
    await flushListenerEffects();

    expect(store.getState().undoable.present.item.timerInfo).toEqual(
      expect.objectContaining({
        status: "running",
        remainingTime: 3,
      }),
    );
  });

  it("keeps timer writes pending while Firebase is unavailable and flushes them after reconnect", async () => {
    let storeModule: any;
    let timersSliceModule: any;
    let transactionValue: unknown;
    const runTransactionMock = jest.fn(async (_ref: unknown, update: (current: unknown) => unknown) => {
      transactionValue = update([]);
      return { committed: true, snapshot: { val: () => transactionValue } };
    });
    const refMock = jest.fn((_db: unknown, path: string) => path);
    const globalFireDbInfo = {
      db: undefined as unknown,
      database: "main",
      churchId: "church-main",
      writeCapabilities: { presentation: true, timers: true, serviceRuntime: true, serviceManagement: true },
    };

    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo,
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: refMock,
        runTransaction: runTransactionMock,
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      timersSliceModule = require("./timersSlice");
    });

    const store = storeModule.default;
    const { timersSlice } = timersSliceModule;

    store.dispatch(
      timersSlice.actions.addTimer({
        id: "timer-1",
        hostId: "host-123",
        name: "Countdown",
        timerType: "timer",
        status: "running",
        isActive: true,
        countdownTime: "00:05",
        duration: 5,
        remainingTime: 5,
        endTime: "2026-04-05T12:00:05.000Z",
        showMinutesOnly: false,
        time: 100,
      }),
    );
    await waitForListenerDelay();

    expect(localStorage.getItem("timerInfo")).toContain("timer-1");
    expect(runTransactionMock).not.toHaveBeenCalled();
    expect(store.getState().timers.shouldUpdateTimers).toBe(true);

    globalFireDbInfo.db = "firebase-db";
    store.dispatch(timersSlice.actions.flushPendingTimerWrites());
    await waitForListenerDelay();

    expect(refMock).toHaveBeenCalledWith(
      "firebase-db",
      "churches/church-main/data/timers",
    );
    expect(runTransactionMock).toHaveBeenCalledWith(
      "churches/church-main/data/timers",
      expect.any(Function),
      { applyLocally: false },
    );
    expect(transactionValue).toEqual([
      expect.objectContaining({ id: "timer-1", hostId: "host-123", status: "running", time: 100 }),
    ]);
    expect(store.getState().timers.shouldUpdateTimers).toBe(false);
  });

  it("does not overwrite a newer Firebase timer when flushing a stale pending local timer", async () => {
    let storeModule: any;
    let timersSliceModule: any;
    const remoteTimer = {
      id: "timer-1",
      hostId: "remote-host",
      name: "Remote Countdown",
      timerType: "timer",
      status: "running",
      isActive: true,
      countdownTime: "00:05",
      duration: 5,
      remainingTime: 4,
      endTime: "2026-04-05T12:00:05.000Z",
      showMinutesOnly: false,
      time: 200,
    };
    let transactionValue: unknown;
    const runTransactionMock = jest.fn(async (_ref: unknown, update: (current: unknown) => unknown) => {
      transactionValue = update([remoteTimer]);
      return { committed: true, snapshot: { val: () => transactionValue } };
    });
    const refMock = jest.fn((_db: unknown, path: string) => path);
    const globalFireDbInfo = {
      db: undefined as unknown,
      database: "main",
      churchId: "church-main",
      writeCapabilities: { presentation: true, timers: true, serviceRuntime: true, serviceManagement: true },
    };

    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo,
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: refMock,
        runTransaction: runTransactionMock,
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      timersSliceModule = require("./timersSlice");
    });

    const store = storeModule.default;
    const { timersSlice } = timersSliceModule;

    store.dispatch(
      timersSlice.actions.addTimer({
        id: "timer-1",
        hostId: "host-123",
        name: "Local Stale Countdown",
        timerType: "timer",
        status: "stopped",
        isActive: false,
        countdownTime: "00:05",
        duration: 5,
        remainingTime: 5,
        endTime: "2026-04-05T12:00:05.000Z",
        showMinutesOnly: false,
        time: 100,
      }),
    );
    await waitForListenerDelay();

    globalFireDbInfo.db = "firebase-db";
    store.dispatch(timersSlice.actions.flushPendingTimerWrites());
    await waitForListenerDelay();

    expect(transactionValue).toEqual([
      expect.objectContaining({
        id: "timer-1",
        hostId: "remote-host",
        status: "running",
        time: 200,
      }),
    ]);
    expect(store.getState().timers.shouldUpdateTimers).toBe(false);
  });

  it("recomputes timer merges after a Firebase transaction retries with concurrent changes", async () => {
    let storeModule: any;
    let timersSliceModule: any;
    const remoteBefore = [
      { id: "remote-edit", hostId: "remote-host", name: "Original", time: 20 },
    ];
    const remoteAfter = [
      { id: "remote-edit", hostId: "remote-host", name: "Edited elsewhere", time: 21 },
      { id: "remote-created", hostId: "other-host", name: "New timer", time: 1 },
    ];
    let committedValue: unknown;
    const runTransactionMock = jest.fn(async (_ref: unknown, update: (current: unknown) => unknown) => {
      const firstAttempt = update(remoteBefore);
      expect(firstAttempt).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: "remote-edit", name: "Original" }),
      ]));
      committedValue = update(remoteAfter);
      return { committed: true, snapshot: { val: () => committedValue } };
    });
    const refMock = jest.fn((_db: unknown, path: string) => path);
    const globalFireDbInfo = {
      db: "firebase-db",
      database: "main",
      churchId: "church-main",
      writeCapabilities: { presentation: true, timers: true, serviceRuntime: true, serviceManagement: true },
    };

    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({ globalDb: undefined, globalBroadcastRef: undefined }));
      jest.doMock("../context/globalInfo", () => ({ globalFireDbInfo, globalHostId: "host-123" }));
      jest.doMock("firebase/database", () => ({ ref: refMock, runTransaction: runTransactionMock }));
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      timersSliceModule = require("./timersSlice");
    });

    const store = storeModule.default;
    const { timersSlice } = timersSliceModule;
    store.dispatch(timersSlice.actions.addTimer({
      id: "local-timer",
      hostId: "host-123",
      name: "Local timer",
      timerType: "timer",
      status: "stopped",
      isActive: false,
      countdownTime: "00:05",
      duration: 5,
      remainingTime: 5,
      showMinutesOnly: false,
      time: 30,
    }));
    await waitForListenerDelay();

    expect(runTransactionMock).toHaveBeenCalledTimes(1);
    expect(committedValue).toEqual([
      ...remoteAfter,
      expect.objectContaining({ id: "local-timer", hostId: "host-123" }),
    ]);
    expect(store.getState().timers.shouldUpdateTimers).toBe(false);
  });

  it("removes this host's last timer from localStorage and Firebase", async () => {
    let storeModule: any;
    let timersSliceModule: any;
    const initialRemoteTimers = [
          {
            id: "timer-1",
            hostId: "host-123",
            name: "Countdown",
            timerType: "timer",
            status: "stopped",
            isActive: false,
            countdownTime: "00:05",
            duration: 5,
            remainingTime: 5,
            endTime: new Date(0).toISOString(),
            showMinutesOnly: false,
          },
          {
            id: "timer-2",
            hostId: "remote-host",
            name: "Remote Countdown",
            timerType: "timer",
            status: "stopped",
            isActive: false,
            countdownTime: "00:10",
            duration: 10,
            remainingTime: 10,
            endTime: new Date(0).toISOString(),
            showMinutesOnly: false,
          },
        ];
    let transactionValue: unknown;
    const runTransactionMock = jest.fn(async (_ref: unknown, update: (current: unknown) => unknown) => {
      transactionValue = update(initialRemoteTimers);
      return { committed: true, snapshot: { val: () => transactionValue } };
    });
    const refMock = jest.fn((_db: unknown, path: string) => path);
    const removeItemSpy = jest.spyOn(Storage.prototype, "removeItem");

    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        globalDb: undefined,
        globalBroadcastRef: undefined,
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: {
          db: "firebase-db",
          database: "main",
          churchId: "church-main",
          writeCapabilities: { presentation: true, timers: true, serviceRuntime: true, serviceManagement: true },
        },
        globalHostId: "host-123",
      }));
      jest.doMock("firebase/database", () => ({
        ref: refMock,
        runTransaction: runTransactionMock,
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      storeModule = require("./store");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      timersSliceModule = require("./timersSlice");
    });

    const store = storeModule.default;
    const { timersSlice } = timersSliceModule;

    store.dispatch(
      timersSlice.actions.syncTimers([
        {
          id: "timer-1",
          hostId: "host-123",
          name: "Countdown",
          timerType: "timer",
          status: "stopped",
          isActive: false,
          countdownTime: "00:05",
          duration: 5,
          remainingTime: 5,
          endTime: new Date(0).toISOString(),
          showMinutesOnly: false,
        },
        {
          id: "timer-2",
          hostId: "remote-host",
          name: "Remote Countdown",
          timerType: "timer",
          status: "stopped",
          isActive: false,
          countdownTime: "00:10",
          duration: 10,
          remainingTime: 10,
          endTime: new Date(0).toISOString(),
          showMinutesOnly: false,
        },
      ]),
    );
    await waitForListenerDelay();

    store.dispatch(timersSlice.actions.deleteTimer("timer-1"));
    await waitForListenerDelay();

    expect(removeItemSpy).toHaveBeenCalledWith("timerInfo");
    expect(refMock).toHaveBeenCalledWith(
      "firebase-db",
      "churches/church-main/data/timers",
    );
    expect(transactionValue).toEqual([
      expect.objectContaining({
        id: "timer-2",
        hostId: "remote-host",
      }),
    ]);
  });

  it("persists a selected default when creating the overlay templates document", async () => {
    jest.useFakeTimers();
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    const { store, overlayTemplatesSlice, db } =
      loadStoreWithOverlayTemplatePersistence();
    db.get.mockRejectedValue(Object.assign(new Error("missing"), { status: 404, name: "not_found" }));
    db.put.mockResolvedValue({
      ok: true,
      id: "overlay-templates",
      rev: "1-overlay-templates",
    });

    store.dispatch(overlayTemplatesSlice.actions.initiateTemplates(undefined));
    store.dispatch(
      overlayTemplatesSlice.actions.addTemplate({
        type: "participant",
        template: {
          id: "participant-default",
          name: "Participant default",
          formatting: {},
          createdAt: "2026-08-25T00:00:00.000Z",
          updatedAt: "2026-08-25T00:00:00.000Z",
        },
      }),
    );
    store.dispatch(
      overlayTemplatesSlice.actions.setDefaultTemplate({
        type: "participant",
        templateId: "participant-default",
      }),
    );

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.put).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: "overlay-templates",
        defaultTemplateIdsByType: {
          participant: "participant-default",
        },
      }),
    );
  });

  it("does not let a view-only display publish timers or service times", async () => {
    jest.useFakeTimers();
    const {
      store,
      serviceTimesSlice,
      timersSlice,
      setMock,
      runTransactionMock,
    } = loadStoreWithPresentationSync({ writeCapabilities: { presentation: false, timers: false, serviceRuntime: false, serviceManagement: false } });

    store.dispatch(
      serviceTimesSlice.actions.initiateServices([
        {
          id: "service-1",
          name: "Remote Service",
          timerType: "countdown",
          reccurence: "one_time",
          dateTimeISO: "2026-04-05T12:00:00.000Z",
        },
      ]),
    );
    store.dispatch(
      timersSlice.actions.addTimer({
        id: "timer-1",
        hostId: "host-123",
        name: "Display Timer",
        timerType: "timer",
        status: "stopped",
        isActive: false,
        countdownTime: "00:05",
        duration: 5,
        remainingTime: 5,
        showMinutesOnly: false,
        time: 100,
      }),
    );
    store.dispatch(
      serviceTimesSlice.actions.addService({
        id: "service-2",
        name: "Blocked Display Edit",
        timerType: "countdown",
        reccurence: "one_time",
        dateTimeISO: "2026-04-05T12:30:00.000Z",
      }),
    );

    await jest.advanceTimersByTimeAsync(1600);

    expect(setMock).not.toHaveBeenCalled();
    expect(runTransactionMock).not.toHaveBeenCalled();
    expect(store.getState().timers.shouldUpdateTimers).toBe(false);
    expect(localStorage.getItem("timerInfo")).toContain("Display Timer");
  });

  it("lets a Controller-None Services editor persist service times without operator writes", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-04-05T11:58:00.000Z"));
    const { store, serviceTimesSlice, timersSlice, presentationSlice, writePresentationSnapshotToFirebase, setMock, updateMock, runTransactionMock } =
      loadStoreWithPresentationSync({
        servicePersistenceMode: "split-v1",
        writeCapabilities: { presentation: false, timers: false, serviceRuntime: false, serviceManagement: true },
      });

    store.dispatch(serviceTimesSlice.actions.initiateServices([]));
    store.dispatch(serviceTimesSlice.actions.addService({
      id: "service-plan",
      name: "Planner edit",
      timerType: "countdown",
      reccurence: "one_time",
      dateTimeISO: "2026-04-05T12:30:00.000Z",
    }));
    store.dispatch(timersSlice.actions.addTimer({
      id: "timer-1", hostId: "host-123", name: "Operator timer",
      timerType: "timer", status: "stopped", isActive: false,
      countdownTime: "00:05", duration: 5, remainingTime: 5,
      showMinutesOnly: false, time: 100,
    }));
    store.dispatch(presentationSlice.actions.updateParticipantOverlayInfo({
      id: "operator-overlay", name: "Operator overlay", duration: 10,
    }));

    await jest.advanceTimersByTimeAsync(1600);
    await writePresentationSnapshotToFirebase(store.getState());

    expect(runTransactionMock).not.toHaveBeenCalled();
    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateMock.mock.calls[0][1]).toEqual(expect.objectContaining({
      "data/serviceDefinitions/service-plan": expect.objectContaining({
        id: "service-plan", name: "Planner edit", revision: 1, generation: 1,
      }),
      "data/servicePlanningDetails/service-plan": expect.objectContaining({
        id: "service-plan", revision: 1,
      }),
    }));
    expect(updateMock.mock.calls[0][1]).not.toHaveProperty("data/serviceRuntime/service-plan");
    expect(setMock).not.toHaveBeenCalled();
  });

  it("persists a combined-service planning edit as one split-path update", async () => {
    const dataPath = "churches/church-main/data";
    const primary = {
      id: "group-primary", name: "Primary", timerType: "countdown",
      reccurence: "weekly", time: "09:00", serviceGroupId: undefined,
    };
    const partner = {
      id: "group-partner", name: "Partner", timerType: "countdown",
      reccurence: "weekly", time: "10:00", serviceGroupId: undefined,
    };
    const { store, serviceTimesSlice, updateMock, runTransactionMock } =
      loadStoreWithPresentationSync({
        servicePersistenceMode: "split-v1",
        writeCapabilities: {
          presentation: false,
          timers: false,
          serviceRuntime: false,
          serviceManagement: true,
        },
        serviceRecords: Object.fromEntries([primary, partner].flatMap((service) => [
          [`${dataPath}/serviceDefinitions/${service.id}`, {
            id: service.id, name: service.name, timerType: service.timerType,
            reccurence: service.reccurence, time: service.time,
            revision: 2, generation: 1, updatedAt: "2026-04-05T11:00:00.000Z", deletedAt: null,
          }],
          [`${dataPath}/servicePlanningDetails/${service.id}`, {
            id: service.id, revision: 3, updatedAt: "2026-04-05T11:00:00.000Z",
          }],
        ])),
      });

    store.dispatch(serviceTimesSlice.actions.initiateServices([primary, partner] as any));
    store.dispatch(serviceTimesSlice.actions.applyServiceGroupMutation({
      primary: {
        mode: "update",
        service: { ...primary, serviceGroupId: "combined-sunday" } as any,
      },
      partnerUpdates: [{ id: partner.id, serviceGroupId: "combined-sunday" }],
      requiredPartnerIds: [partner.id],
    }));
    await flushListenerEffects();

    expect(runTransactionMock).not.toHaveBeenCalled();
    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateMock.mock.calls[0][1]).toEqual({
      [`data/servicePlanningDetails/${primary.id}`]: expect.objectContaining({
        id: primary.id, revision: 4, serviceGroupId: "combined-sunday",
      }),
      [`data/servicePlanningDetails/${partner.id}`]: expect.objectContaining({
        id: partner.id, revision: 4, serviceGroupId: "combined-sunday",
      }),
    });
  });

  it("aborts a split-path group edit when a selected partner changed groups remotely", async () => {
    const dataPath = "churches/church-main/data";
    const primary = { id: "group-primary", name: "Primary", serviceGroupId: undefined };
    const partner = { id: "group-partner", name: "Partner", serviceGroupId: undefined };
    const definitions = [primary, partner].map((service) => ({
      id: service.id,
      name: service.name,
      timerType: "countdown",
      reccurence: "weekly",
      time: "10:00",
      revision: 1,
      generation: 1,
      updatedAt: "2026-04-05T11:00:00.000Z",
      deletedAt: null,
    }));
    const details = [
      { id: primary.id, revision: 1, updatedAt: "2026-04-05T11:00:00.000Z" },
      {
        id: partner.id,
        revision: 2,
        serviceGroupId: "another-group",
        updatedAt: "2026-04-05T11:01:00.000Z",
      },
    ];
    const serviceRecords = Object.fromEntries(definitions.flatMap((definition, index) => [
      [`${dataPath}/serviceDefinitions/${definition.id}`, definition],
      [`${dataPath}/servicePlanningDetails/${details[index].id}`, details[index]],
    ]));
    const { store, serviceTimesSlice, updateMock, registerPresentationSyncErrorHandler } =
      loadStoreWithPresentationSync({
        servicePersistenceMode: "split-v1",
        writeCapabilities: {
          presentation: false,
          timers: false,
          serviceRuntime: false,
          serviceManagement: true,
        },
        serviceRecords,
      });
    const syncErrorHandler = jest.fn();
    registerPresentationSyncErrorHandler(syncErrorHandler);

    store.dispatch(serviceTimesSlice.actions.initiateServices([primary, partner] as any));
    store.dispatch(serviceTimesSlice.actions.applyServiceGroupMutation({
      primary: { mode: "update", service: { ...primary, serviceGroupId: "combined-sunday" } as any },
      partnerUpdates: [{ id: partner.id, serviceGroupId: "combined-sunday" }],
      requiredPartnerIds: [partner.id],
    }));
    await flushListenerEffects();

    expect(updateMock).not.toHaveBeenCalled();
    expect(store.getState().undoable.present.serviceTimes.list).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: primary.id }),
      expect.objectContaining({ id: partner.id, serviceGroupId: "another-group" }),
    ]));
    expect(syncErrorHandler).toHaveBeenCalledWith(expect.stringContaining("selected combined-service partner"));
  });

  it("preserves remotely added group members during an atomic split-path deletion", async () => {
    const dataPath = "churches/church-main/data";
    const services = [
      { id: "group-primary", name: "Primary", serviceGroupId: "combined-sunday" },
      { id: "group-partner", name: "Partner", serviceGroupId: "combined-sunday" },
      { id: "group-remote", name: "Added remotely", serviceGroupId: "combined-sunday" },
    ];
    const definitions = Object.fromEntries(services.map((service) => [service.id, {
      id: service.id,
      name: service.name,
      timerType: "countdown",
      reccurence: "weekly",
      time: "10:00",
      revision: 2,
      generation: 1,
      updatedAt: "2026-04-05T11:00:00.000Z",
      deletedAt: null,
    }]));
    const planningDetails = Object.fromEntries(services.map((service) => [service.id, {
      id: service.id,
      revision: 3,
      serviceGroupId: service.serviceGroupId,
      updatedAt: "2026-04-05T11:00:00.000Z",
    }]));
    const serviceRecords = {
      [`${dataPath}/serviceDefinitions`]: definitions,
      [`${dataPath}/servicePlanningDetails`]: planningDetails,
      ...Object.fromEntries(Object.entries(definitions).map(([id, value]) => [
        `${dataPath}/serviceDefinitions/${id}`, value,
      ])),
      ...Object.fromEntries(Object.entries(planningDetails).map(([id, value]) => [
        `${dataPath}/servicePlanningDetails/${id}`, value,
      ])),
    };
    const { store, serviceTimesSlice, updateMock, getMock } =
      loadStoreWithPresentationSync({
        servicePersistenceMode: "split-v1",
        writeCapabilities: {
          presentation: false,
          timers: false,
          serviceRuntime: false,
          serviceManagement: true,
        },
        serviceRecords,
      });

    store.dispatch(serviceTimesSlice.actions.initiateServices(services.slice(0, 2) as any));
    store.dispatch(serviceTimesSlice.actions.applyServiceGroupMutation({
      primary: { mode: "delete", id: "group-primary" },
      // This stale editor planned to dissolve what it believed was a two-service group.
      partnerUpdates: [{ id: "group-partner", serviceGroupId: undefined }],
    }));
    await flushListenerEffects();

    expect(getMock).toHaveBeenCalledWith(`${dataPath}/serviceDefinitions`);
    expect(getMock).toHaveBeenCalledWith(`${dataPath}/servicePlanningDetails`);
    expect(updateMock).toHaveBeenCalledTimes(1);
    const update = updateMock.mock.calls[0][1];
    expect(update).toEqual({
      "data/serviceDefinitions/group-primary": expect.objectContaining({
        id: "group-primary",
        revision: 3,
        generation: 2,
        deletedAt: expect.any(String),
      }),
    });
    expect(update).not.toHaveProperty("data/servicePlanningDetails/group-partner");
    expect(update).not.toHaveProperty("data/servicePlanningDetails/group-remote");
  });

  it("persists Controller Service Times countdown overrides for a runtime-only operator", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-04-05T11:58:00.000Z"));
    const scheduledService = {
      id: "service-runtime",
      name: "Sunday Service",
      timerType: "countdown",
      reccurence: "one_time",
      dateTimeISO: "2026-04-05T12:00:00.000Z",
    };
    const dataPath = "churches/church-main/data";
    const {
      store,
      serviceTimesSlice,
      refMock,
      runTransactionMock,
      updateMock,
      getMock,
    } = loadStoreWithPresentationSync({
      servicePersistenceMode: "split-v1",
      writeCapabilities: {
        presentation: true,
        timers: true,
        serviceRuntime: true,
        serviceManagement: false,
      },
      serviceRecords: {
        [`${dataPath}/serviceDefinitions/service-runtime`]: {
          ...scheduledService, revision: 1, generation: 1,
          updatedAt: "2026-04-05T11:00:00.000Z", deletedAt: null,
        },
        [`${dataPath}/serviceRuntime/service-runtime`]: {
          serviceId: "service-runtime", revision: 1,
          updatedAt: "2026-04-05T11:00:00.000Z",
          timing: { definitionGeneration: 1, overrideDateTimeISO: null },
        },
      },
    });

    store.dispatch(
      serviceTimesSlice.actions.initiateServices([scheduledService]),
    );
    store.dispatch(
      serviceTimesSlice.actions.updateService({
        id: "service-runtime",
        changes: { overrideDateTimeISO: "2026-04-05T12:11:30.000Z" },
      }),
    );

    await flushListenerEffects();

    expect(getMock).toHaveBeenCalledWith(`${dataPath}/serviceDefinitions/service-runtime`);
    expect(getMock).toHaveBeenCalledWith(`${dataPath}/serviceRuntime/service-runtime`);
    expect(getMock).not.toHaveBeenCalledWith(`${dataPath}/servicePlanningDetails/service-runtime`);
    expect(runTransactionMock).not.toHaveBeenCalled();
    expect(refMock).toHaveBeenCalledWith("firebase-db", "churches/church-main");
    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateMock.mock.calls[0][1]).toEqual({
      "data/serviceRuntime/service-runtime": expect.objectContaining({
        serviceId: "service-runtime",
        revision: 2,
        timing: {
          overrideDateTimeISO: "2026-04-05T12:11:30.000Z",
          definitionGeneration: 1,
        },
      }),
    });
  });

  it("rebases a runtime-only edit after a concurrent Controller changes another field", async () => {
    const scheduledService = {
      id: "service-runtime-rebase",
      name: "Sunday Service",
      timerType: "countdown",
      reccurence: "weekly",
      time: "10:00",
      color: "#111111",
    };
    const dataPath = "churches/church-main/data";
    const serviceId = scheduledService.id;
    const runtimePath = `${dataPath}/serviceRuntime/${serviceId}`;
    const {
      store,
      serviceTimesSlice,
      updateMock,
      serviceRecords,
    } = loadStoreWithPresentationSync({
      servicePersistenceMode: "split-v1",
      writeCapabilities: {
        presentation: false,
        timers: false,
        serviceRuntime: true,
        serviceManagement: false,
      },
      serviceRecords: {
        [`${dataPath}/serviceDefinitions/${serviceId}`]: {
          ...scheduledService, revision: 1, generation: 1,
          updatedAt: "2026-04-05T11:00:00.000Z", deletedAt: null,
        },
        [runtimePath]: {
          serviceId, revision: 1,
          updatedAt: "2026-04-05T11:00:00.000Z",
          appearance: { color: "#111111" },
          timing: { definitionGeneration: 1, overrideDateTimeISO: null },
        },
      },
    });
    updateMock.mockImplementationOnce(async () => {
      // Another Controller wins the first commit after our initial read.
      serviceRecords[runtimePath] = {
        ...(serviceRecords[runtimePath] as Record<string, unknown>),
        revision: 2,
        updatedAt: "2026-04-05T11:58:01.000Z",
        appearance: { color: "#224466" },
      };
      throw Object.assign(new Error("Concurrent runtime update advanced the record revision."), {
        code: "PERMISSION_DENIED",
      });
    });

    store.dispatch(serviceTimesSlice.actions.initiateServices([scheduledService]));
    store.dispatch(serviceTimesSlice.actions.updateService({
      id: serviceId,
      changes: { overrideDateTimeISO: "2026-04-05T12:11:30.000Z" },
    }));
    await flushListenerEffects();

    expect(updateMock).toHaveBeenCalledTimes(2);
    expect(updateMock.mock.calls[1][1]).toEqual({
      [`data/serviceRuntime/${serviceId}`]: expect.objectContaining({
        revision: 3,
        appearance: { color: "#224466" },
        timing: {
          overrideDateTimeISO: "2026-04-05T12:11:30.000Z",
          definitionGeneration: 1,
        },
      }),
    });
    expect((serviceRecords[runtimePath] as { appearance: { color: string } }).appearance.color)
      .toBe("#224466");
    await waitFor(() => expect(
      store.getState().undoable.present.serviceTimes.list[0]?.color,
    ).toBe("#224466"));
    expect(store.getState().undoable.present.serviceTimes.list).toEqual([
      expect.objectContaining({
        id: serviceId,
        color: "#224466",
        overrideDateTimeISO: "2026-04-05T12:11:30.000Z",
      }),
    ]);
  });

  it("persists Service Times appearance updates for a runtime-only operator", async () => {
    const scheduledService = {
      id: "service-appearance",
      name: "Sunday Service",
      timerType: "countdown",
      reccurence: "one_time",
      dateTimeISO: "2026-04-05T12:00:00.000Z",
    };
    const dataPath = "churches/church-main/data";
    const { store, serviceTimesSlice, runTransactionMock, updateMock } =
      loadStoreWithPresentationSync({
        servicePersistenceMode: "split-v1",
        writeCapabilities: {
          presentation: true,
          timers: true,
          serviceRuntime: true,
          serviceManagement: false,
        },
        serviceRecords: {
          [`${dataPath}/serviceDefinitions/service-appearance`]: {
            ...scheduledService, revision: 1, generation: 1,
            updatedAt: "2026-04-05T11:00:00.000Z", deletedAt: null,
          },
          [`${dataPath}/serviceRuntime/service-appearance`]: {
            serviceId: "service-appearance", revision: 1,
            updatedAt: "2026-04-05T11:00:00.000Z",
            appearance: { color: "#000000" },
            timing: { definitionGeneration: 1, overrideDateTimeISO: null },
          },
        },
      });

    store.dispatch(
      serviceTimesSlice.actions.initiateServices([scheduledService]),
    );
    store.dispatch(
      serviceTimesSlice.actions.updateService({
        id: "service-appearance",
        changes: { color: "#ffcc00", background: "#101010" },
      }),
    );

    await flushListenerEffects();

    expect(runTransactionMock).not.toHaveBeenCalled();
    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateMock.mock.calls[0][1]).toEqual({
      "data/serviceRuntime/service-appearance": expect.objectContaining({
        revision: 2,
        appearance: expect.objectContaining({ color: "#ffcc00", background: "#101010" }),
      }),
    });
  });

  it("does not persist service path changes when neither Controller nor Services grants write access", async () => {
    const { store, serviceTimesSlice, runTransactionMock, setMock } =
      loadStoreWithPresentationSync({
        writeCapabilities: {
          presentation: false,
          timers: false,
          serviceRuntime: false,
          serviceManagement: false,
        },
      });

    store.dispatch(serviceTimesSlice.actions.initiateServices([]));
    store.dispatch(
      serviceTimesSlice.actions.addService({
        id: "denied-service",
        name: "Denied Service",
        timerType: "countdown",
        reccurence: "one_time",
        dateTimeISO: "2026-04-05T12:30:00.000Z",
      }),
    );

    await flushListenerEffects();

    expect(runTransactionMock).not.toHaveBeenCalled();
    expect(setMock).not.toHaveBeenCalled();
  });

  it("merges a service-time update into Firebase without replacing other services", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-04-05T11:58:00.000Z"));
    const { store, serviceTimesSlice, refMock, runTransactionMock } =
      loadStoreWithPresentationSync();
    const remoteServices = [
      {
        id: "service-1",
        name: "Sunday Service",
        timerType: "countdown",
        reccurence: "one_time",
        dateTimeISO: "2026-04-05T12:00:00.000Z",
      },
      {
        id: "service-2",
        name: "Wednesday Service",
        timerType: "countdown",
        reccurence: "one_time",
        dateTimeISO: "2026-04-08T12:00:00.000Z",
      },
    ];
    let committedServices: any[] = [];
    runTransactionMock.mockImplementationOnce(
      async (_path: unknown, update: (current: unknown) => unknown) => {
        committedServices = update(remoteServices) as any[];
        return {
          committed: true,
          snapshot: { val: () => committedServices },
        };
      },
    );

    store.dispatch(
      serviceTimesSlice.actions.initiateServices([remoteServices[0]]),
    );
    store.dispatch(
      serviceTimesSlice.actions.updateService({
        id: "service-1",
        changes: { overrideDateTimeISO: "2026-04-05T12:05:00.000Z" },
      }),
    );

    await flushListenerEffects();

    expect(refMock).toHaveBeenCalledWith(
      "firebase-db",
      "churches/church-main/data/services",
    );
    expect(runTransactionMock).toHaveBeenCalledTimes(1);
    expect(committedServices).toEqual([
      expect.objectContaining({
        id: "service-1",
        overrideDateTimeISO: "2026-04-05T12:05:00.000Z",
        updatedAt: "2026-04-05T11:58:00.000Z",
      }),
      expect.objectContaining({ id: "service-2" }),
    ]);
    expect(store.getState().undoable.present.serviceTimes.list).toEqual(
      committedServices,
    );
  });

  it("aborts a combined group edit when a selected partner disappeared before the transaction", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-04-05T11:58:00.000Z"));
    const primary = { id: "primary", name: "Primary", serviceGroupId: null };
    const partner = { id: "partner", name: "Partner", serviceGroupId: null };
    const remoteOnly = { id: "remote-only", name: "Added by another client" };
    const current = [primary, remoteOnly];
    const { store, serviceTimesSlice, runTransactionMock, registerPresentationSyncErrorHandler } = loadStoreWithPresentationSync({
      serviceRecords: { "churches/church-main/data/services": current },
    });
    const syncErrorHandler = jest.fn();
    registerPresentationSyncErrorHandler(syncErrorHandler);
    let transactionValue: unknown;
    runTransactionMock.mockImplementationOnce(async (_path: unknown, update: (current: unknown) => unknown) => {
      // The partner was removed remotely while the local editor was open.
      transactionValue = update(current);
      return { committed: false, snapshot: { val: () => current } };
    });

    store.dispatch(serviceTimesSlice.actions.initiateServices([primary, partner] as any));
    store.dispatch(serviceTimesSlice.actions.applyServiceGroupMutation({
      primary: { mode: "update", service: { ...primary, serviceGroupId: "combined-sunday" } as any },
      partnerUpdates: [{ id: "partner", serviceGroupId: "combined-sunday" }],
      requiredPartnerIds: ["partner"],
    }));
    await flushListenerEffects();

    expect(runTransactionMock).toHaveBeenCalledTimes(1);
    expect(transactionValue).toBeUndefined();
    expect(store.getState().undoable.present.serviceTimes.list).toEqual(expect.arrayContaining(current));
    expect(store.getState().undoable.present.serviceTimes.list).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ serviceGroupId: "combined-sunday" })]),
    );
    expect(syncErrorHandler).toHaveBeenCalledWith(expect.stringContaining("selected combined-service partner changed"));
  });

  it("aborts a legacy group transaction when a selected partner changed groups remotely", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-04-05T11:58:00.000Z"));
    const primary = { id: "primary", name: "Primary", serviceGroupId: undefined };
    const partner = { id: "partner", name: "Partner", serviceGroupId: undefined };
    const remoteServices = [primary, { ...partner, serviceGroupId: "another-group" }];
    const { store, serviceTimesSlice, runTransactionMock, registerPresentationSyncErrorHandler } =
      loadStoreWithPresentationSync({
        serviceRecords: { "churches/church-main/data/services": remoteServices },
      });
    const syncErrorHandler = jest.fn();
    registerPresentationSyncErrorHandler(syncErrorHandler);
    let transactionValue: unknown;
    runTransactionMock.mockImplementationOnce(async (_path: unknown, update: (current: unknown) => unknown) => {
      transactionValue = update(remoteServices);
      return { committed: false, snapshot: { val: () => remoteServices } };
    });

    store.dispatch(serviceTimesSlice.actions.initiateServices([primary, partner] as any));
    store.dispatch(serviceTimesSlice.actions.applyServiceGroupMutation({
      primary: { mode: "update", service: { ...primary, serviceGroupId: "combined-sunday" } as any },
      partnerUpdates: [{ id: partner.id, serviceGroupId: "combined-sunday" }],
      requiredPartnerIds: [partner.id],
    }));
    await flushListenerEffects();

    expect(transactionValue).toBeUndefined();
    const reconciledServices = store.getState().undoable.present.serviceTimes.list as Array<{
      id: string;
      serviceGroupId?: string;
    }>;
    expect(reconciledServices).toHaveLength(2);
    expect(reconciledServices.find(({ id }) => id === "primary")?.serviceGroupId).toBeUndefined();
    expect(reconciledServices.find(({ id }) => id === "partner")?.serviceGroupId).toBe("another-group");
    expect(syncErrorHandler).toHaveBeenCalledWith(expect.stringContaining("changed before the edit could be saved"));
  });

  it.each(["duplicate add", "missing update"])(
    "aborts a stale combined-service %s without applying partner changes",
    async (scenario) => {
      jest.useFakeTimers().setSystemTime(new Date("2026-04-05T11:58:00.000Z"));
      const primary = { id: "primary", name: "Primary", serviceGroupId: null };
      const partner = { id: "partner", name: "Partner", serviceGroupId: null };
      const remoteServices = scenario === "duplicate add"
        ? [{ ...primary, name: "Already changed remotely" }, partner]
        : [partner];
      const localServices = scenario === "duplicate add"
        ? [partner]
        : [primary, partner];
      const primaryMutation = scenario === "duplicate add"
        ? { mode: "add", service: { ...primary, serviceGroupId: "combined-sunday" } }
        : { mode: "update", service: { ...primary, name: "Updated locally", serviceGroupId: "combined-sunday" } };
      const { store, serviceTimesSlice, runTransactionMock, registerPresentationSyncErrorHandler } =
        loadStoreWithPresentationSync({
          serviceRecords: { "churches/church-main/data/services": remoteServices },
        });
      const syncErrorHandler = jest.fn();
      registerPresentationSyncErrorHandler(syncErrorHandler);
      let transactionValue: unknown;
      runTransactionMock.mockImplementationOnce(async (_path: unknown, update: (current: unknown) => unknown) => {
        transactionValue = update(remoteServices);
        return {
          committed: transactionValue !== undefined,
          snapshot: { val: () => remoteServices },
        };
      });

      store.dispatch(serviceTimesSlice.actions.initiateServices(localServices as any));
      store.dispatch(serviceTimesSlice.actions.applyServiceGroupMutation({
        primary: primaryMutation as any,
        partnerUpdates: [{ id: partner.id, serviceGroupId: "combined-sunday" }],
        requiredPartnerIds: [partner.id],
      }));
      await flushListenerEffects();

      expect(transactionValue).toBeUndefined();
      expect(store.getState().undoable.present.serviceTimes.list).toEqual(remoteServices);
      expect(store.getState().undoable.present.serviceTimes.list).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ serviceGroupId: "combined-sunday" })]),
      );
      expect(syncErrorHandler).toHaveBeenCalledWith(expect.stringContaining("changed before the edit could be saved"));
    },
  );

  it("leaves an unrelated singleton group unchanged during a combined-service edit", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-04-05T11:58:00.000Z"));
    const { store, serviceTimesSlice, runTransactionMock } = loadStoreWithPresentationSync();
    const primary = { id: "primary", name: "Primary", serviceGroupId: null };
    const partner = { id: "partner", name: "Partner", serviceGroupId: null };
    const unrelatedSingleton = {
      id: "historical-singleton",
      name: "Historical service",
      serviceGroupId: "historical-group",
      updatedAt: "2025-01-01T00:00:00.000Z",
    };
    const authoritative = [primary, partner, unrelatedSingleton];
    let committed: any[] = [];
    runTransactionMock.mockImplementationOnce(async (_path: unknown, update: (current: unknown) => unknown) => {
      committed = update(authoritative) as any[];
      return { committed: true, snapshot: { val: () => committed } };
    });

    store.dispatch(serviceTimesSlice.actions.initiateServices(authoritative as any));
    store.dispatch(serviceTimesSlice.actions.applyServiceGroupMutation({
      primary: { mode: "update", service: { ...primary, serviceGroupId: "combined-sunday" } as any },
      partnerUpdates: [{ id: "partner", serviceGroupId: "combined-sunday" }],
      requiredPartnerIds: ["partner"],
    }));
    await flushListenerEffects();

    expect(committed).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "primary", serviceGroupId: "combined-sunday" }),
      expect.objectContaining({ id: "partner", serviceGroupId: "combined-sunday" }),
    ]));
    expect(committed.find((service) => service.id === unrelatedSingleton.id)).toEqual(unrelatedSingleton);
  });

  it("rolls back a failed group transaction and retries every membership change together", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-04-05T11:58:00.000Z"));
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    const primary = { id: "primary", name: "Primary", serviceGroupId: null };
    const partner = { id: "partner", name: "Partner", serviceGroupId: null };
    const mutation = {
      primary: { mode: "update", service: { ...primary, serviceGroupId: "combined-sunday" } as any },
      partnerUpdates: [{ id: "partner", serviceGroupId: "combined-sunday" }],
      requiredPartnerIds: ["partner"],
    };
    const remoteServices = [primary, partner];
    const { store, serviceTimesSlice, runTransactionMock } = loadStoreWithPresentationSync({
      serviceRecords: { "churches/church-main/data/services": remoteServices },
    });
    let committed: any[] = [];
    runTransactionMock.mockRejectedValueOnce({ code: "PERMISSION_DENIED" });
    store.dispatch(serviceTimesSlice.actions.initiateServices(remoteServices as any));
    store.dispatch(serviceTimesSlice.actions.applyServiceGroupMutation(mutation));
    await flushListenerEffects();
    expect(store.getState().undoable.present.serviceTimes.list).toHaveLength(remoteServices.length);
    expect(store.getState().undoable.present.serviceTimes.list).toEqual(expect.arrayContaining(remoteServices));

    runTransactionMock.mockImplementationOnce(async (_path: unknown, update: (current: unknown) => unknown) => {
      committed = update(remoteServices) as any[];
      return { committed: true, snapshot: { val: () => committed } };
    });
    store.dispatch(serviceTimesSlice.actions.applyServiceGroupMutation(mutation));
    await flushListenerEffects();

    expect(runTransactionMock).toHaveBeenCalledTimes(2);
    expect(committed).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "primary", serviceGroupId: "combined-sunday" }),
      expect.objectContaining({ id: "partner", serviceGroupId: "combined-sunday" }),
    ]));
    expect(store.getState().undoable.present.serviceTimes.list).toEqual(committed);
  });

  it("deletes a grouped service and dissolves its last partner in one retryable transaction", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-04-05T11:58:00.000Z"));
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    const { store, serviceTimesSlice, runTransactionMock } = loadStoreWithPresentationSync();
    const primary = { id: "primary", name: "Primary", serviceGroupId: "combined-sunday" };
    const partner = { id: "partner", name: "Partner", serviceGroupId: "combined-sunday" };
    const services = [primary, partner];
    const deletion = {
      primary: { mode: "delete" as const, id: "primary" },
      partnerUpdates: [{ id: "partner", serviceGroupId: undefined }],
    };
    let committed: any[] = [];
    runTransactionMock.mockImplementationOnce(async (path: unknown, update: (current: unknown) => unknown) => {
      expect(path).toBe("churches/church-main/data/services");
      committed = update(services) as any[];
      return { committed: true, snapshot: { val: () => committed } };
    });
    store.dispatch(serviceTimesSlice.actions.initiateServices(services as any));
    store.dispatch(serviceTimesSlice.actions.applyServiceGroupMutation(deletion));
    await flushListenerEffects();

    expect(runTransactionMock).toHaveBeenCalledTimes(1);
    expect(committed).toHaveLength(1);
    expect(committed[0]).toMatchObject({
      id: "partner", updatedAt: "2026-04-05T11:58:00.000Z",
    });
    expect(committed[0]).not.toHaveProperty("serviceGroupId");
    expect(store.getState().undoable.present.serviceTimes.list).toEqual(expect.arrayContaining(committed));
    expect(store.getState().undoable.present.serviceTimes.list).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "primary" })]),
    );
  });

  it("rolls back a grouped service deletion when its atomic transaction fails", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-04-05T11:58:00.000Z"));
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    const primary = { id: "primary", name: "Primary", serviceGroupId: "combined-sunday" };
    const partner = { id: "partner", name: "Partner", serviceGroupId: "combined-sunday" };
    const services = [primary, partner];
    const { store, serviceTimesSlice, runTransactionMock } = loadStoreWithPresentationSync({
      serviceRecords: { "churches/church-main/data/services": services },
    });
    runTransactionMock.mockRejectedValueOnce({ code: "PERMISSION_DENIED" });

    store.dispatch(serviceTimesSlice.actions.initiateServices(services as any));
    store.dispatch(serviceTimesSlice.actions.applyServiceGroupMutation({
      primary: { mode: "delete", id: "primary" },
      partnerUpdates: [{ id: "partner", serviceGroupId: undefined }],
    }));
    expect(store.getState().undoable.present.serviceTimes.list).toHaveLength(1);
    await flushListenerEffects();

    expect(runTransactionMock).toHaveBeenCalledTimes(1);
    expect(store.getState().undoable.present.serviceTimes.list).toEqual(expect.arrayContaining(services));
  });

  it("recomputes service deletion cleanup against concurrent group members", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-04-05T11:58:00.000Z"));
    const { store, serviceTimesSlice, runTransactionMock } = loadStoreWithPresentationSync();
    const primary = { id: "primary", name: "Primary", serviceGroupId: "combined-sunday" };
    const partner = { id: "partner", name: "Partner", serviceGroupId: "combined-sunday" };
    const concurrentPartner = { id: "remote-partner", name: "Concurrent partner", serviceGroupId: "combined-sunday" };
    const authoritative = [primary, partner, concurrentPartner];
    let committed: any[] = [];
    runTransactionMock.mockImplementationOnce(async (_path: unknown, update: (current: unknown) => unknown) => {
      // A second client adds a group member after the delete editor made its cleanup plan.
      committed = update(authoritative) as any[];
      return { committed: true, snapshot: { val: () => committed } };
    });

    store.dispatch(serviceTimesSlice.actions.initiateServices([primary, partner] as any));
    store.dispatch(serviceTimesSlice.actions.applyServiceGroupMutation({
      primary: { mode: "delete", id: "primary" },
      // This stale hint would incorrectly dissolve the group if trusted.
      partnerUpdates: [{ id: "partner", serviceGroupId: undefined }],
    }));
    await flushListenerEffects();

    expect(committed).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "partner", serviceGroupId: "combined-sunday" }),
      expect.objectContaining({ id: "remote-partner", serviceGroupId: "combined-sunday" }),
    ]));
  });

  it("uses the transaction snapshot when the deleted service changed groups", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-04-05T11:58:00.000Z"));
    const { store, serviceTimesSlice, runTransactionMock } = loadStoreWithPresentationSync();
    const primary = { id: "primary", name: "Primary", serviceGroupId: "old-group" };
    const partner = { id: "partner", name: "Partner", serviceGroupId: "old-group" };
    const historical = { id: "historical", name: "Historical", serviceGroupId: "old-group" };
    const authoritative = [
      { ...primary, serviceGroupId: "current-group" },
      { ...partner, serviceGroupId: "current-group" },
      historical,
    ];
    let committed: any[] = [];
    runTransactionMock.mockImplementationOnce(async (_path: unknown, update: (current: unknown) => unknown) => {
      committed = update(authoritative) as any[];
      return { committed: true, snapshot: { val: () => committed } };
    });

    store.dispatch(serviceTimesSlice.actions.initiateServices([primary, partner] as any));
    store.dispatch(serviceTimesSlice.actions.applyServiceGroupMutation({
      primary: { mode: "delete", id: primary.id },
      partnerUpdates: [{ id: partner.id, serviceGroupId: undefined }],
    }));
    await flushListenerEffects();

    expect(committed.find(({ id }) => id === "partner")).not.toHaveProperty("serviceGroupId");
    expect(committed.find(({ id }) => id === "historical")).toMatchObject({
      serviceGroupId: "old-group",
    });
  });

  it("attempts a service-time update when the connection monitor is disconnected", async () => {
    jest.useFakeTimers();
    const {
      store,
      serviceTimesSlice,
      registerPresentationSyncErrorHandler,
      runTransactionMock,
    } = loadStoreWithPresentationSync({ realtimeConnected: false });
    const syncErrorHandler = jest.fn();
    registerPresentationSyncErrorHandler(syncErrorHandler);
    const originalService = {
      id: "service-1",
      name: "Sunday Service",
      timerType: "countdown",
      reccurence: "one_time",
      dateTimeISO: "2026-04-05T12:00:00.000Z",
    };
    runTransactionMock.mockImplementationOnce(
      async (_path: unknown, update: (current: unknown) => unknown) => {
        const value = update([originalService]);
        return {
          committed: true,
          snapshot: { val: () => value },
        };
      },
    );

    store.dispatch(
      serviceTimesSlice.actions.initiateServices([originalService]),
    );
    store.dispatch(
      serviceTimesSlice.actions.updateService({
        id: "service-1",
        changes: { overrideDateTimeISO: "2026-04-05T12:05:00.000Z" },
      }),
    );

    await flushListenerEffects();

    expect(runTransactionMock).toHaveBeenCalledTimes(1);
    expect(store.getState().undoable.present.serviceTimes.list).toEqual([
      expect.objectContaining({
        ...originalService,
        overrideDateTimeISO: "2026-04-05T12:05:00.000Z",
      }),
    ]);
    expect(syncErrorHandler).not.toHaveBeenCalled();
  });

  it("rolls back a service-time update before Firebase is initialized", async () => {
    jest.useFakeTimers();
    const {
      store,
      serviceTimesSlice,
      registerPresentationSyncErrorHandler,
      runTransactionMock,
    } = loadStoreWithPresentationSync({ firebaseReady: false });
    const syncErrorHandler = jest.fn();
    registerPresentationSyncErrorHandler(syncErrorHandler);
    const originalService = {
      id: "service-1",
      name: "Sunday Service",
      timerType: "countdown",
      reccurence: "one_time",
      dateTimeISO: "2026-04-05T12:00:00.000Z",
    };

    store.dispatch(
      serviceTimesSlice.actions.initiateServices([originalService]),
    );
    store.dispatch(
      serviceTimesSlice.actions.updateService({
        id: "service-1",
        changes: { overrideDateTimeISO: "2026-04-05T12:05:00.000Z" },
      }),
    );

    await flushListenerEffects();

    expect(runTransactionMock).not.toHaveBeenCalled();
    expect(store.getState().undoable.present.serviceTimes.list).toEqual([
      originalService,
    ]);
    expect(syncErrorHandler).toHaveBeenCalledWith(
      "Live sync is not ready. Your change was not saved. Wait for it to finish connecting, then try again.",
    );
  });

  it("rolls back and reports a rejected service-time update", async () => {
    jest.useFakeTimers();
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    const originalService = {
      id: "service-1",
      name: "Sunday Service",
      timerType: "countdown",
      reccurence: "one_time",
      dateTimeISO: "2026-04-05T12:00:00.000Z",
    };
    const {
      store,
      serviceTimesSlice,
      registerPresentationSyncErrorHandler,
      runTransactionMock,
    } = loadStoreWithPresentationSync({
      serviceRecords: { "churches/church-main/data/services": [originalService] },
    });
    const syncErrorHandler = jest.fn();
    registerPresentationSyncErrorHandler(syncErrorHandler);
    runTransactionMock.mockRejectedValueOnce({ code: "PERMISSION_DENIED" });

    store.dispatch(
      serviceTimesSlice.actions.initiateServices([
        originalService,
      ]),
    );
    store.dispatch(
      serviceTimesSlice.actions.updateService({
        id: "service-1",
        changes: { overrideDateTimeISO: "2026-04-05T12:05:00.000Z" },
      }),
    );

    await flushListenerEffects();

    expect(store.getState().undoable.present.serviceTimes.list).toEqual([
      {
        id: "service-1",
        name: "Sunday Service",
        timerType: "countdown",
        reccurence: "one_time",
        dateTimeISO: "2026-04-05T12:00:00.000Z",
      },
    ]);
    expect(syncErrorHandler).toHaveBeenCalledWith(
      "Service time was not synced. Your change was not saved. Check your connection, then try again.",
    );
  });

  it("reconciles to Firebase when another device removed the edited service", async () => {
    jest.useFakeTimers();
    const { store, serviceTimesSlice, runTransactionMock } =
      loadStoreWithPresentationSync();
    runTransactionMock.mockImplementationOnce(
      async (_path: unknown, update: (current: unknown) => unknown) => {
        const value = update([]);
        return {
          committed: true,
          snapshot: { val: () => value },
        };
      },
    );

    store.dispatch(
      serviceTimesSlice.actions.initiateServices([
        {
          id: "service-1",
          name: "Sunday Service",
          timerType: "countdown",
          reccurence: "one_time",
          dateTimeISO: "2026-04-05T12:00:00.000Z",
        },
      ]),
    );
    store.dispatch(
      serviceTimesSlice.actions.updateService({
        id: "service-1",
        changes: { overrideDateTimeISO: "2026-04-05T12:05:00.000Z" },
      }),
    );
    await flushListenerEffects();

    expect(store.getState().undoable.present.serviceTimes.list).toEqual([]);
  });

  it("writes projector, monitor, and stream snapshots to Firebase and localStorage", () => {
    const setItemSpy = jest.spyOn(Storage.prototype, "setItem");
    const {
      store,
      writePresentationSnapshotToFirebase,
      presentationSlice,
      updateMock,
      refMock,
    } = loadStoreWithPresentationSync();

    store.dispatch(presentationSlice.actions.setTransmitToAll(true));
    store.dispatch(
      presentationSlice.actions.updateProjector(
        createScreenPresentation("projector", 101, {
          name: "Projector Song",
        }),
      ),
    );
    store.dispatch(
      presentationSlice.actions.updateMonitor(
        createScreenPresentation("monitor", 202, {
          name: "Monitor Notes",
          nextSlide: createScreenSlide("monitor-next", "monitor-next"),
          bibleInfoBox: { words: "Reference" },
        }),
      ),
    );
    store.dispatch(
      presentationSlice.actions.updateStream(
        createScreenPresentation("stream", 303, {
          name: "Stream Lyrics",
        }),
      ),
    );

    writePresentationSnapshotToFirebase(store.getState());

    expect(refMock).toHaveBeenCalledWith(
      "firebase-db",
      "churches/church-main/data/presentation",
    );
    expect(updateMock).toHaveBeenCalledWith(
      "churches/church-main/data/presentation",
      expect.objectContaining({
        projectorInfo: expect.objectContaining({
          name: "Projector Song",
          displayType: "projector",
        }),
        monitorInfo: expect.objectContaining({
          name: "Monitor Notes",
          displayType: "monitor",
        }),
        streamInfo: expect.objectContaining({
          name: "Stream Lyrics",
          displayType: "stream",
        }),
      }),
    );
    expect(setItemSpy).toHaveBeenCalledWith(
      "projectorInfo",
      expect.stringContaining("Projector Song"),
    );
    expect(setItemSpy).toHaveBeenCalledWith(
      "monitorInfo",
      expect.stringContaining("Monitor Notes"),
    );
    expect(setItemSpy).toHaveBeenCalledWith(
      "streamInfo",
      expect.stringContaining("Stream Lyrics"),
    );
  });

  it("pushes a presentation snapshot after a local projector update", async () => {
    const { store, presentationSlice, updateMock } =
      loadStoreWithPresentationSync();

    store.dispatch(presentationSlice.actions.toggleProjectorTransmitting());
    updateMock.mockClear();

    store.dispatch(
      presentationSlice.actions.updateProjector(
        createScreenPresentation("projector", 111, {
          name: "Live Projector",
        }),
      ),
    );

    await waitForListenerDelay();

    expect(updateMock).toHaveBeenCalledWith(
      "churches/church-main/data/presentation",
      expect.objectContaining({
        projectorInfo: expect.objectContaining({ name: "Live Projector" }),
      }),
    );
  });

  it("persists a local slide before a Firebase write fails", async () => {
    const { store, presentationSlice, writePresentationSnapshotToFirebase, updateMock } =
      loadStoreWithPresentationSync();
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    let rejectFirebaseWrite!: (error: Error) => void;
    updateMock.mockReturnValueOnce(
      new Promise<void>((_resolve, reject) => {
        rejectFirebaseWrite = reject;
      }),
    );
    store.dispatch(
      presentationSlice.actions.updateMonitorFromRemote(
        createScreenPresentation("monitor", 111, {
          name: "Local monitor slide",
        }),
      ),
    );

    const write = writePresentationSnapshotToFirebase(store.getState()).catch(
      () => false,
    );

    expect(JSON.parse(localStorage.getItem("monitorInfo") || "{}")).toMatchObject({
      name: "Local monitor slide",
    });
    expect(updateMock).toHaveBeenCalledTimes(1);
    rejectFirebaseWrite(new Error("temporary Firebase failure"));
    await expect(write).resolves.toBe(false);
  });

  it("publishes only the changed built-in output when another output is stale", async () => {
    const { store, presentationSlice, updateMock } =
      loadStoreWithPresentationSync();
    const staleMonitor = createScreenPresentation("monitor", 500, {
      name: "Monitor controlled elsewhere",
    });
    localStorage.setItem("monitorInfo", JSON.stringify(staleMonitor));
    store.dispatch(
      presentationSlice.actions.updateMonitorFromRemote(staleMonitor),
    );
    store.dispatch(presentationSlice.actions.toggleProjectorTransmitting());
    updateMock.mockClear();

    store.dispatch(
      presentationSlice.actions.updateProjector(
        createScreenPresentation("projector", 600, {
          name: "Projector only update",
        }),
      ),
    );
    await waitForListenerDelay();

    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateMock).toHaveBeenCalledWith(
      "churches/church-main/data/presentation",
      expect.objectContaining({
        projectorInfo: expect.objectContaining({
          name: "Projector only update",
        }),
      }),
    );
    expect(localStorage.getItem("monitorInfo")).toBe(
      JSON.stringify(staleMonitor),
    );
  });

  it("does not mark a rejected Firebase presentation write as published", async () => {
    const { store, writePresentationSnapshotToFirebase, updateMock } =
      loadStoreWithPresentationSync();
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    updateMock
      .mockRejectedValueOnce(new Error("temporary Firebase failure"))
      .mockResolvedValueOnce(undefined);

    await expect(
      writePresentationSnapshotToFirebase(store.getState()),
    ).rejects.toThrow("temporary Firebase failure");
    await expect(
      writePresentationSnapshotToFirebase(store.getState()),
    ).resolves.toBe(true);

    // Legacy fields and output metadata use one atomic multi-path update. The
    // first write rejects, and the retry includes both scopes together.
    expect(updateMock).toHaveBeenCalledTimes(2);
    expect(updateMock.mock.calls.map(([path]) => path)).toEqual([
      "churches/church-main/data/presentation",
      "churches/church-main/data/presentation",
    ]);
  });

  it("pushes the current stream snapshot when stream transmission turns on", async () => {
    const { store, presentationSlice, updateMock } =
      loadStoreWithPresentationSync();

    store.dispatch(
      presentationSlice.actions.updateStreamFromRemote(
        createScreenPresentation("stream", 222, {
          name: "Remote Stream Snapshot",
        }),
      ),
    );
    updateMock.mockClear();

    store.dispatch(presentationSlice.actions.toggleStreamTransmitting());

    await waitForListenerDelay();

    expect(updateMock).toHaveBeenCalledWith(
      "churches/church-main/data/presentation",
      expect.objectContaining({
        streamInfo: expect.objectContaining({ name: "Remote Stream Snapshot" }),
      }),
    );
  });

  it("does not defer an overlay while the realtime socket is disconnected", async () => {
    const setItemSpy = jest.spyOn(Storage.prototype, "setItem");
    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const {
      store,
      presentationSlice,
      registerPresentationSyncErrorHandler,
      globalFireDbInfo,
      updateMock,
    } = loadStoreWithPresentationSync({ realtimeConnected: false });
    const deliveryErrorHandler = jest.fn();
    registerPresentationSyncErrorHandler(deliveryErrorHandler);

    store.dispatch(presentationSlice.actions.setTransmitToAll(true));
    store.dispatch(
      presentationSlice.actions.updateParticipantOverlayInfo({
        id: "participant-queued",
        name: "Queued speaker",
        title: "Pastor",
        duration: 10,
      }),
    );

    await waitForListenerDelay();

    expect(updateMock).not.toHaveBeenCalled();
    expect(setItemSpy).toHaveBeenCalledWith(
      "stream_participantOverlayInfo",
      expect.stringContaining("Queued speaker"),
    );

    globalFireDbInfo.isConnected = true;
    await waitForListenerDelay(50);

    expect(updateMock).not.toHaveBeenCalled();
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "[firebase diagnostic]",
      expect.stringContaining('"event":"presentation_sync_write_unavailable"'),
    );
    expect(deliveryErrorHandler).toHaveBeenCalledWith(
      "Overlay update was not sent. Check your connection and try again.",
    );
  });

  it("does not publish unrelated pre-auth presentation state after hydration", async () => {
    const { store, presentationSlice, globalFireDbInfo, updateMock } =
      loadStoreWithPresentationSync({ firebaseReady: false });

    store.dispatch(
      presentationSlice.actions.updateProjector(
        createScreenPresentation("projector", 404, {
          name: "Pre-auth local projector",
        }),
      ),
    );
    await waitForListenerDelay();

    globalFireDbInfo.db = "firebase-db";
    await waitForListenerDelay(50);

    expect(updateMock).not.toHaveBeenCalled();
  });

  it("reports but does not retry a rejected overlay write", async () => {
    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const {
      store,
      presentationSlice,
      registerPresentationSyncErrorHandler,
      updateMock,
    } = loadStoreWithPresentationSync();
    const deliveryErrorHandler = jest.fn();
    registerPresentationSyncErrorHandler(deliveryErrorHandler);

    store.dispatch(presentationSlice.actions.setTransmitToAll(true));
    await waitForListenerDelay();
    updateMock.mockClear();
    updateMock
      .mockRejectedValueOnce({ code: "PERMISSION_DENIED" })
      .mockResolvedValueOnce(undefined);

    store.dispatch(
      presentationSlice.actions.updateImageOverlayInfo({
        id: "image-retry",
        imageUrl: "https://cdn.example.com/retry.png",
        duration: 10,
      }),
    );

    await waitForListenerDelay(220);

    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "[firebase diagnostic]",
      expect.stringContaining('"event":"firebase_operation_failed"'),
    );
    expect(deliveryErrorHandler).toHaveBeenCalledWith(
      "Overlay update was not sent. Check your connection and try again.",
    );
  });

  it("does not let a view-only display publish presentation state", async () => {
    const {
      store,
      writePresentationSnapshotToFirebase,
      presentationSlice,
      updateMock,
    } = loadStoreWithPresentationSync({ writeCapabilities: { presentation: false, timers: false, serviceRuntime: false, serviceManagement: false } });

    store.dispatch(
      presentationSlice.actions.updateParticipantOverlayInfo({
        id: "display-overlay",
        name: "Display overlay",
        duration: 10,
      }),
    );

    await writePresentationSnapshotToFirebase(store.getState());

    expect(updateMock).not.toHaveBeenCalled();
  });

  it("refreshes a queued presentation delta after a newer remote slide applies", async () => {
    jest.useFakeTimers();
    const { store, presentationSlice, updateMock } = loadStoreWithPresentationSync();
    const remotePresentation = createScreenPresentation(
      "projector",
      Date.now() + 60_000,
      { name: "Newer remote slide" },
    );

    store.dispatch(presentationSlice.actions.toggleProjectorTransmitting());
    store.dispatch({
      type: "debouncedUpdateProjector",
      payload: remotePresentation,
    });
    await flushListenerEffects();
    await jest.advanceTimersByTimeAsync(5);

    store.dispatch(
      presentationSlice.actions.updateProjector(
        createScreenPresentation("projector", Date.now(), {
          name: "Older local slide",
        }),
      ),
    );
    await flushListenerEffects();
    await jest.advanceTimersByTimeAsync(5);
    await flushListenerEffects();

    expect(
      toLegacyPresentationShape(store.getState().presentation).projectorInfo,
    ).toMatchObject({ name: "Newer remote slide" });

    await jest.advanceTimersByTimeAsync(5);
    await flushListenerEffects();

    expect(updateMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        projectorInfo: expect.objectContaining({ name: "Newer remote slide" }),
      }),
    );
  });

  it("applies only newer remote projector updates", async () => {
    const { store, presentationSlice } = loadStoreWithPresentationSync();

    store.dispatch(
      presentationSlice.actions.updateProjectorFromRemote(
        createScreenPresentation("projector", 500, {
          name: "Existing Projector",
        }),
      ),
    );

    store.dispatch({
      type: "debouncedUpdateProjector",
      payload: createScreenPresentation("projector", 400, {
        name: "Stale Projector",
      }),
    });
    await waitForListenerDelay();
    expect(
      toLegacyPresentationShape(store.getState().presentation).projectorInfo
        .name,
    ).toBe("Existing Projector");

    store.dispatch({
      type: "debouncedUpdateProjector",
      payload: createScreenPresentation("projector", 600, {
        name: "New Projector",
      }),
    });
    await waitForListenerDelay();
    expect(
      toLegacyPresentationShape(store.getState().presentation).projectorInfo
        .name,
    ).toBe("New Projector");
  });

  it.each(["projector", "monitor", "stream"] as const)("syncs live %s loop changes without advancing slide time and ignores a stale cue", async (outputType) => {
    const { store, presentationSlice } = loadStoreWithPresentationSync();
    const sliceNames = {
      projector: { remote: "updateProjectorFromRemote", debounced: "debouncedUpdateProjector", info: "projectorInfo" },
      monitor: { remote: "updateMonitorFromRemote", debounced: "debouncedUpdateMonitor", info: "monitorInfo" },
      stream: { remote: "updateStreamFromRemote", debounced: "debouncedUpdateStream", info: "streamInfo" },
    };
    const names = sliceNames[outputType];
    const cue = { mediaKey: "remote:clip", positionSeconds: 12, paused: false, atServerMs: 1_000_000, generation: 5, applySeek: false, loop: true };
    const presentation = createScreenPresentation(outputType, 500, { videoPlayback: cue });
    store.dispatch(presentationSlice.actions[names.remote](presentation));
    store.dispatch({ type: names.debounced, payload: { ...presentation, videoPlayback: { ...cue, loop: false, generation: 6 } } });
    await waitForListenerDelay();
    expect(toLegacyPresentationShape(store.getState().presentation)[names.info]).toMatchObject({ time: 500, videoPlayback: { positionSeconds: 12, loop: false, generation: 6, applySeek: false } });
    store.dispatch({ type: names.debounced, payload: presentation });
    await waitForListenerDelay();
    expect(toLegacyPresentationShape(store.getState().presentation)[names.info].videoPlayback.loop).toBe(false);
  });

  it.each(["projector", "monitor", "stream"] as const)("delivers a cue-less %s Loop update and later explicit transport at the same slide time", async (outputType) => {
    const { store, presentationSlice } = loadStoreWithPresentationSync();
    const names = {
      projector: { remote: "updateProjectorFromRemote", debounced: "debouncedUpdateProjector", info: "projectorInfo" },
      monitor: { remote: "updateMonitorFromRemote", debounced: "debouncedUpdateMonitor", info: "monitorInfo" },
      stream: { remote: "updateStreamFromRemote", debounced: "debouncedUpdateStream", info: "streamInfo" },
    }[outputType];
    const presentation = createScreenPresentation(outputType, 500);
    store.dispatch(presentationSlice.actions[names.remote](presentation));
    const policy = { mediaKey: "remote:clip", positionSeconds: 0, paused: false, atServerMs: 1_000_000, generation: 5, applySeek: false, loop: false, loopOnly: true };
    store.dispatch({ type: names.debounced, payload: { ...presentation, videoPlayback: policy } });
    await waitForListenerDelay();
    expect(toLegacyPresentationShape(store.getState().presentation)[names.info]).toMatchObject({ time: 500, videoPlayback: { loop: false, loopOnly: true, generation: 5 } });
    const { loopOnly: _policyOnly, ...transport } = policy;
    store.dispatch({ type: names.debounced, payload: { ...presentation, videoPlayback: { ...transport, positionSeconds: 12, applySeek: true, generation: 6 } } });
    await waitForListenerDelay();
    const applied = toLegacyPresentationShape(store.getState().presentation)[names.info];
    expect(applied).toMatchObject({ time: 500, videoPlayback: { positionSeconds: 12, applySeek: true, generation: 6 } });
    expect(applied.videoPlayback.loopOnly).toBeUndefined();
  });

  it("applies newer remote videoPlayback cues without a newer slide time", async () => {
    const { store, presentationSlice } = loadStoreWithPresentationSync();
    const slide = createScreenSlide("video-slide", "playing");
    const playingCue = {
      mediaKey: "remote:v1",
      positionSeconds: 10,
      paused: false,
      atServerMs: 1_000_000,
      generation: 5,
      applySeek: false,
    };
    const pausedCue = {
      ...playingCue,
      positionSeconds: 12,
      paused: true,
      atServerMs: 1_000_200,
      generation: 6,
    };

    store.dispatch(
      presentationSlice.actions.updateProjectorFromRemote(
        createScreenPresentation("projector", 500, {
          name: "Live Video",
          slide,
          videoPlayback: playingCue,
        }),
      ),
    );

    store.dispatch({
      type: "debouncedUpdateProjector",
      payload: createScreenPresentation("projector", 500, {
        name: "Live Video",
        slide,
        videoPlayback: pausedCue,
      }),
    });
    await waitForListenerDelay();

    expect(
      toLegacyPresentationShape(store.getState().presentation).projectorInfo
        .videoPlayback,
    ).toEqual(expect.objectContaining({ paused: true, generation: 6 }));
    expect(
      toLegacyPresentationShape(store.getState().presentation).projectorInfo
        .name,
    ).toBe("Live Video");

    store.dispatch({
      type: "debouncedUpdateProjector",
      payload: createScreenPresentation("projector", 500, {
        name: "Live Video",
        slide,
        videoPlayback: playingCue,
      }),
    });
    await waitForListenerDelay();

    expect(
      toLegacyPresentationShape(store.getState().presentation).projectorInfo
        .videoPlayback,
    ).toEqual(expect.objectContaining({ paused: true, generation: 6 }));
  });

  it("applies only newer remote monitor updates", async () => {
    const { store, presentationSlice } = loadStoreWithPresentationSync();

    store.dispatch(
      presentationSlice.actions.updateMonitorFromRemote(
        createScreenPresentation("monitor", 500, {
          name: "Existing Monitor",
          nextSlide: createScreenSlide("monitor-next-old", "next-old"),
        }),
      ),
    );

    store.dispatch({
      type: "debouncedUpdateMonitor",
      payload: createScreenPresentation("monitor", 450, {
        name: "Stale Monitor",
        nextSlide: createScreenSlide("monitor-next-stale", "next-stale"),
      }),
    });
    await waitForListenerDelay();
    expect(
      toLegacyPresentationShape(store.getState().presentation).monitorInfo.name,
    ).toBe("Existing Monitor");

    store.dispatch({
      type: "debouncedUpdateMonitor",
      payload: createScreenPresentation("monitor", 700, {
        name: "New Monitor",
        nextSlide: createScreenSlide("monitor-next-new", "next-new"),
      }),
    });
    await waitForListenerDelay();
    expect(
      toLegacyPresentationShape(store.getState().presentation).monitorInfo.name,
    ).toBe("New Monitor");
    expect(
      toLegacyPresentationShape(store.getState().presentation).monitorInfo
        .nextSlide,
    ).toEqual(createScreenSlide("monitor-next-new", "next-new"));
  });

  it.each([
    ["projector", "updateProjectorFromRemote", "debouncedUpdateProjector", "projectorInfo"],
    ["monitor", "updateMonitorFromRemote", "debouncedUpdateMonitor", "monitorInfo"],
    ["stream", "updateStreamFromRemote", "debouncedUpdateStream", "streamInfo"],
  ] as const)(
    "does not let an older pending %s event cancel the newest slide",
    async (outputType, remoteAction, debouncedAction, infoKey) => {
      const { store, presentationSlice } = loadStoreWithPresentationSync();
      store.dispatch(
        presentationSlice.actions[remoteAction](
          createScreenPresentation(outputType, 100, { name: "Committed A" }),
        ),
      );

      store.dispatch({
        type: debouncedAction,
        payload: createScreenPresentation(outputType, 120, {
          name: "Pending B",
        }),
      });
      store.dispatch({
        type: debouncedAction,
        payload: createScreenPresentation(outputType, 110, {
          name: "Older update",
        }),
      });

      await waitForListenerDelay();

      expect(
        toLegacyPresentationShape(store.getState().presentation)[infoKey],
      ).toMatchObject({ name: "Pending B", time: 120 });
    },
  );

  it.each([
    ["projector", "updateProjectorFromRemote", "debouncedUpdateProjector", "projectorInfo"],
    ["monitor", "updateMonitorFromRemote", "debouncedUpdateMonitor", "monitorInfo"],
    ["stream", "updateStreamFromRemote", "debouncedUpdateStream", "streamInfo"],
  ] as const)(
    "does not let an equal-time duplicate %s event replace the pending slide",
    async (outputType, remoteAction, debouncedAction, infoKey) => {
      const { store, presentationSlice } = loadStoreWithPresentationSync();
      store.dispatch(
        presentationSlice.actions[remoteAction](
          createScreenPresentation(outputType, 100, { name: "Committed A" }),
        ),
      );
      store.dispatch({
        type: debouncedAction,
        payload: createScreenPresentation(outputType, 120, {
          name: "Pending B",
        }),
      });
      store.dispatch({
        type: debouncedAction,
        payload: createScreenPresentation(outputType, 120, {
          name: "Duplicate at the same time",
        }),
      });

      await waitForListenerDelay();

      expect(
        toLegacyPresentationShape(store.getState().presentation)[infoKey],
      ).toMatchObject({ name: "Pending B", time: 120 });
    },
  );

  it.each([
    ["projector", "toggleProjectorTransmitting", "updateProjector", "debouncedUpdateProjector", "projectorInfo"],
    ["monitor", "toggleMonitorTransmitting", "updateMonitor", "debouncedUpdateMonitor", "monitorInfo"],
    ["stream", "toggleStreamTransmitting", "updateStream", "debouncedUpdateStream", "streamInfo"],
  ] as const)(
    "ignores a delayed %s event after a newer local selection",
    async (
      outputType,
      toggleAction,
      localAction,
      remoteAction,
      infoKey,
    ) => {
      const { store, presentationSlice } = loadStoreWithPresentationSync();
      store.dispatch(presentationSlice.actions[toggleAction]());
      store.dispatch(
        presentationSlice.actions[localAction](
          createScreenPresentation(outputType, 100, {
            name: "New local selection",
          }),
        ),
      );
      const localTime = toLegacyPresentationShape(
        store.getState().presentation,
      )[infoKey].time;
      store.dispatch({
        type: remoteAction,
        payload: createScreenPresentation(
          outputType,
          (localTime ?? 1) - 1,
          { name: "Delayed Firebase event" },
        ),
      });

      await waitForListenerDelay();

      expect(
        toLegacyPresentationShape(store.getState().presentation)[infoKey],
      ).toMatchObject({ name: "New local selection", time: localTime });
    },
  );

  it("applies only newer remote stream updates", async () => {
    const { store, presentationSlice } = loadStoreWithPresentationSync();

    store.dispatch(
      presentationSlice.actions.updateStreamFromRemote(
        createScreenPresentation("stream", 800, {
          name: "Existing Stream",
        }),
      ),
    );

    store.dispatch({
      type: "debouncedUpdateStream",
      payload: createScreenPresentation("stream", 750, {
        name: "Stale Stream",
      }),
    });
    await waitForListenerDelay();
    expect(
      toLegacyPresentationShape(store.getState().presentation).streamInfo.name,
    ).toBe("Existing Stream");

    store.dispatch({
      type: "debouncedUpdateStream",
      payload: createScreenPresentation("stream", 900, {
        name: "New Stream",
      }),
    });
    await waitForListenerDelay();
    expect(
      toLegacyPresentationShape(store.getState().presentation).streamInfo.name,
    ).toBe("New Stream");
  });

  it("applies remote service-time updates to shared redux state", async () => {
    const { store, serviceTimesSlice } = loadStoreWithPresentationSync();

    store.dispatch(
      serviceTimesSlice.actions.initiateServices([
        {
          id: "service-1",
          name: "Existing Service",
          timerType: "countdown",
          reccurence: "one_time",
          dateTimeISO: "2026-04-05T12:00:00.000Z",
        },
      ]),
    );

    store.dispatch({
      type: "debouncedUpdateServiceTimes",
      payload: [
        {
          id: "service-2",
          name: "Remote Service",
          timerType: "countdown",
          reccurence: "one_time",
          dateTimeISO: "2026-04-05T12:30:00.000Z",
        },
      ],
    });
    await waitForListenerDelay();

    expect(store.getState().undoable.present.serviceTimes.list).toEqual([
      expect.objectContaining({
        id: "service-2",
        name: "Remote Service",
      }),
    ]);
    expect(store.getState().undoable.present.serviceTimes.isInitialized).toBe(
      true,
    );
    expect(localStorage.getItem("serviceTimes")).toContain("Remote Service");
  });

  it("applies remote bible info when local bible slot is still empty at the same timestamp", async () => {
    const { store, presentationSlice } = loadStoreWithPresentationSync();

    store.dispatch(
      presentationSlice.actions.updateFormattedTextDisplayInfoFromRemote({
        text: "",
        time: 1000,
      }),
    );

    store.dispatch({
      type: "debouncedUpdateBibleDisplayInfo",
      payload: { title: "John 3:16", text: "For God so loved", time: 1000 },
    });
    await waitForListenerDelay();

    const bible = toLegacyPresentationShape(store.getState().presentation)
      .streamInfo.bibleDisplayInfo;
    expect(bible?.title).toBe("John 3:16");
    expect(bible?.text).toBe("For God so loved");
    expect(
      toLegacyPresentationShape(store.getState().presentation).streamInfo.type,
    ).toBe("bible");
  });

  it("ignores a live remote participant overlay when the local slot only has a newer empty placeholder", async () => {
    const { store } = loadStoreWithPresentationSync();

    store.dispatch({
      type: "debouncedUpdateParticipantOverlayInfo",
      payload: { id: "p0", name: "Initial", title: "Host", time: 900 },
    });
    await waitForListenerDelay();

    store.dispatch({
      type: "debouncedUpdateParticipantOverlayInfo",
      payload: { time: 1001, transitionSequence: 11 },
    });
    await waitForListenerDelay();

    store.dispatch({
      type: "debouncedUpdateParticipantOverlayInfo",
      payload: {
        id: "p1",
        name: "Alex",
        title: "Host",
        time: 1000,
        transitionSequence: 10,
      },
    });
    await waitForListenerDelay();

    const participant = toLegacyPresentationShape(store.getState().presentation)
      .streamInfo.participantOverlayInfo;
    expect(participant?.name ?? "").toBe("");
    expect(participant?.title ?? "").toBe("");
    expect(participant?.time).toBe(1001);
    expect(participant?.transitionSequence).toBe(11);
  });

  it("applies a live remote participant overlay when the local slot has no ordering markers yet", async () => {
    const { store } = loadStoreWithPresentationSync();

    store.dispatch({
      type: "debouncedUpdateParticipantOverlayInfo",
      payload: {
        id: "p1",
        name: "Alex",
        title: "Host",
        time: 1000,
        transitionSequence: 10,
      },
    });
    await waitForListenerDelay();

    const participant = toLegacyPresentationShape(store.getState().presentation)
      .streamInfo.participantOverlayInfo;
    expect(participant?.id).toBe("p1");
    expect(participant?.name).toBe("Alex");
    expect(participant?.title).toBe("Host");
    expect(participant?.time).toBe(1000);
    expect(participant?.transitionSequence).toBe(10);
  });

  it("applies a newer remote participant overlay transition when sequence is higher even if timestamp is lower", async () => {
    const { store, presentationSlice } = loadStoreWithPresentationSync();

    store.dispatch(
      presentationSlice.actions.updateParticipantOverlayInfoFromRemote({
        id: "p-old",
        name: "Old Host",
        time: 1000,
        transitionSequence: 10,
      }),
    );

    store.dispatch({
      type: "debouncedUpdateParticipantOverlayInfo",
      payload: {
        id: "p-new",
        name: "New Host",
        time: 999,
        transitionSequence: 11,
      },
    });
    await waitForListenerDelay();

    const participant = toLegacyPresentationShape(store.getState().presentation)
      .streamInfo.participantOverlayInfo;
    expect(participant?.id).toBe("p-new");
    expect(participant?.name).toBe("New Host");
    expect(participant?.time).toBe(999);
    expect(participant?.transitionSequence).toBe(11);
  });
});

const loadStoreWithItemListPersistence = (
  {
    initialReplicationComplete = true,
    databaseOverride,
  }: { initialReplicationComplete?: boolean; databaseOverride?: PouchDB.Database } = {},
) => {
  let storeModule: any;
  let itemListSliceModule: any;
  let itemListsSliceModule: any;
  let overlaySliceModule: any;
  let overlaysSliceModule: any;
  let presentationSyncErrorBusModule: any;
  let allDocsSliceModule: any;
  let servicePlanningImportSliceModule: any;
  let activeControllerPresenceModule: any;
  let contentReplicationActivityModule: any;
  let deferredMutationsModule: any;
  const postMessage = jest.fn();
  const globalFireDbInfo = {
    db: undefined,
    database: "outline-persistence-test-db",
    churchId: "church-test",
    isConnected: true,
  };
  const mockDb = {
    name: "outline-persistence-test-db",
    get: jest.fn(),
    put: jest
      .fn()
      .mockResolvedValue({ ok: true, id: "outline-a", rev: "2-saved" }),
    allDocs: jest.fn(),
    info: jest.fn(),
    bulkDocs: jest.fn(),
  };
  const db: any = databaseOverride ?? mockDb;

  let activeDb: unknown = db;
  let activePostMessage = postMessage;
  jest.isolateModules(() => {
    jest.doMock("../context/controllerInfo", () => ({
      get globalDb() { return activeDb; },
      get globalBroadcastRef() { return { postMessage: activePostMessage }; },
    }));
    jest.doMock("../context/globalInfo", () => ({
      globalFireDbInfo,
      globalHostId: "host-123",
    }));
    jest.doMock("firebase/database", () => ({
      ref: jest.fn(),
      set: jest.fn(),
      get: jest.fn(),
    }));

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    storeModule = require("./store");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    itemListSliceModule = require("./itemListSlice");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    itemListsSliceModule = require("./itemListsSlice");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    overlaySliceModule = require("./overlaySlice");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    overlaysSliceModule = require("./overlaysSlice");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    presentationSyncErrorBusModule = require("../utils/presentationSyncErrorBus");
    allDocsSliceModule = require("./allDocsSlice");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    servicePlanningImportSliceModule = require("./servicePlanningImportSlice");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    activeControllerPresenceModule = require("../utils/activeControllerPresence");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    contentReplicationActivityModule = require("../utils/contentReplicationActivity");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    deferredMutationsModule = require("./deferredItemMutations");
  });

  const contentDatabaseSession =
    contentReplicationActivityModule.beginContentDatabaseSession(db.name);
  if (initialReplicationComplete) {
    contentDatabaseSession.markInitialReplicationComplete();
  }

  return {
    store: storeModule.default,
    itemListSlice: itemListSliceModule.itemListSlice,
    itemListsSlice: itemListsSliceModule.itemListsSlice,
    overlaySlice: overlaySliceModule.overlaySlice,
    overlaysSlice: overlaysSliceModule.overlaysSlice,
    registerPresentationSyncErrorHandler:
      presentationSyncErrorBusModule.registerPresentationSyncErrorHandler,
    allDocsSlice: allDocsSliceModule.allDocsSlice,
    servicePlanningImportSlice: servicePlanningImportSliceModule.servicePlanningImportSlice,
    activeControllerPresence: activeControllerPresenceModule,
    contentReplicationActivity: contentReplicationActivityModule,
    deferredMutations: deferredMutationsModule,
    contentDatabaseSession,
    globalFireDbInfo,
    db,
    setGlobalDb: (next: unknown) => { activeDb = next; },
    postMessage,
    switchDatabase: (next: typeof db, publish: typeof postMessage) => { activeDb = next; activePostMessage = publish; },
  };
};

describe("item list outline persistence", () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { createServiceItem } = require("../test/fixtures");

  const hydrateOutline = (
    store: any,
    itemListSlice: any,
    itemListsSlice: any,
  ) => {
    store.dispatch(
      itemListsSlice.actions.initiateItemLists([
        { _id: "outline-a", name: "Sunday" },
      ]),
    );
    store.dispatch(
      itemListSlice.actions.initiateItemList({
        outlineId: "outline-a",
        items: [
          createServiceItem({ name: "Current", _id: "song-1", listId: "l1" }),
        ],
      }),
    );
  };

  const initializePouchOutlineStore = async (
    database: PouchDB.Database,
    rows: ReturnType<typeof createServiceItem>[],
    controllerRows = rows,
  ) => {
    await database.put({
      _id: "outline-a",
      docType: "itemListDetails",
      name: "Sunday",
      items: rows,
      overlays: [],
    } as any);
    const env = loadStoreWithItemListPersistence({ databaseOverride: database });
    env.store.dispatch(env.itemListsSlice.actions.initiateItemLists([
      { _id: "outline-a", name: "Sunday" },
    ]));
    env.store.dispatch(env.itemListSlice.actions.initiateItemList({ outlineId: "outline-a", items: controllerRows }));
    env.store.dispatch({ type: "CONTROLLER_PAGE_READY" });
    await jest.advanceTimersByTimeAsync(20);
    await flushListenerEffects();
    return env;
  };

  const readPersistedOutlineItems = async (database: PouchDB.Database) =>
    (await database.get<{ items: ReturnType<typeof createServiceItem>[] }>("outline-a")).items;

  it("persists a formatted-row deletion after a remote update through the controller store", async () => {
    jest.useFakeTimers();
    const database = new PouchDB(`outline-formatted-controller-${Date.now()}-${Math.random()}`, { adapter: "idb" });
    const remoteController = new PouchDB(`outline-formatted-remote-${Date.now()}-${Math.random()}`, { adapter: "idb" });
    const cloud = new Cloudinary({ cloud: { cloudName: CLOUDINARY_CLOUD_NAME } });
    const video = createServiceItem({
      name: "Sermon video",
      _id: "video-doc",
      listId: "video-row",
      type: "video",
      background: "media/sermon-thumbnail",
    });
    const song = createServiceItem({
      name: "Opening song",
      _id: "song-doc",
      listId: "song-row",
      background: "media/opening-background",
      localVideoFile: {
        id: "local-song-video",
        ownerDeviceId: "device-a",
        ownerLabel: "Controller A",
        fileName: "opening.mp4",
        contentType: "video/mp4",
        storagePolicy: "local-only",
      },
    });
    const baseline = [video, song];
    const formattedBaseline = formatItemList(baseline, cloud);
    let env: Awaited<ReturnType<typeof initializePouchOutlineStore>> | undefined;

    try {
      env = await initializePouchOutlineStore(database, baseline, formattedBaseline);
      await remoteController.replicate.from(database);

      env.store.dispatch(env.itemListSlice.actions.removeItemsFromList(["video-row"]));
      const remoteDoc = await remoteController.get<any>("outline-a");
      const remoteSong = { ...song, name: "Opening song updated remotely" };
      await remoteController.put({ ...remoteDoc, items: [video, remoteSong] });
      await database.replicate.from(remoteController);

      const latest = await database.get<any>("outline-a");
      env.store.dispatch(env.itemListSlice.actions.updateItemListFromRemote({
        outlineId: "outline-a",
        items: formatItemList(latest.items, cloud),
      }));
      expect(env.store.getState().undoable.present.itemList.remoteConflicts["outline-a"]).toBeUndefined();
      expect(env.store.getState().undoable.present.itemList.list).toEqual([formatItemList([remoteSong], cloud)[0]]);

      const saved = waitForOutlineState(env.store, [remoteSong], false);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await saved;

      expect(await readPersistedOutlineItems(database)).toEqual([remoteSong]);
      expect(env.store.getState().undoable.present.itemList.remoteConflicts).toEqual({});
      expect(env.store.getState().undoable.present.itemList.list[0].background)
        .toBe(formatItemList([remoteSong], cloud)[0].background);
      expect((await database.get<any>("outline-a", { conflicts: true }))._conflicts).toBeUndefined();

      await remoteController.replicate.from(database);
      expect(await readPersistedOutlineItems(remoteController)).toEqual([remoteSong]);
    } finally {
      jest.useRealTimers();
      cleanup();
      await Promise.all([database.destroy(), remoteController.destroy()]);
    }
  });

  const waitForOutlineState = async (
    store: any,
    baseline: ReturnType<typeof createServiceItem>[],
    hasPendingUpdate: boolean,
  ) => {
    const matches = () => {
      const itemList = store.getState().undoable.present.itemList;
      return itemList.hasPendingUpdate === hasPendingUpdate &&
        JSON.stringify(itemList.syncBaseline ?? []) === JSON.stringify(baseline);
    };
    if (matches()) return;
    await new Promise<void>((resolve) => {
      let unsubscribe = () => {};
      const check = () => {
        if (!matches()) return;
        unsubscribe();
        resolve();
      };
      unsubscribe = store.subscribe(check);
      check();
    });
  };

  it("keeps toolbar Undo/Redo and keyboard shortcuts on the same history path", async () => {
    jest.useFakeTimers();
    const env = loadStoreWithItemListPersistence();
    const first = createServiceItem({ name: "A", _id: "song-a", listId: "row-a" });
    const second = createServiceItem({ name: "B", _id: "song-b", listId: "row-b" });
    const added = createServiceItem({ name: "C", _id: "song-c", listId: "row-c" });
    try {
      env.store.dispatch(env.itemListsSlice.actions.initiateItemLists([
        { _id: "outline-a", name: "Sunday" },
      ]));
      env.store.dispatch(env.itemListSlice.actions.initiateItemList({ outlineId: "outline-a", items: [first, second] }));
      env.store.dispatch({ type: "CONTROLLER_PAGE_READY" });
      await jest.advanceTimersByTimeAsync(20);
      await flushListenerEffects();
      env.store.dispatch(env.itemListSlice.actions.updateItemList([first, second, added]));

      render(React.createElement(Provider, {
        store: env.store,
        children: React.createElement(Undo),
      }));
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      expect(env.store.getState().undoable.present.itemList.list).toEqual([first, second]);
      expect(env.store.getState().undoable.present.itemList.hasPendingUpdate).toBe(false);

      fireEvent.keyDown(document.body, { key: "y", ctrlKey: true });
      expect(env.store.getState().undoable.present.itemList.list).toEqual([first, second, added]);
      expect(env.store.getState().undoable.present.itemList.hasPendingUpdate).toBe(true);

      fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
      expect(env.store.getState().undoable.present.itemList.list).toEqual([first, second]);
      expect(env.store.getState().undoable.present.itemList.hasPendingUpdate).toBe(false);

      fireEvent.click(screen.getByRole("button", { name: "Redo" }));
      expect(env.store.getState().undoable.present.itemList.list).toEqual([first, second, added]);
      expect(env.store.getState().undoable.present.itemList.hasPendingUpdate).toBe(true);
    } finally {
      cleanup();
      jest.useRealTimers();
    }
  });

  it("persists a saved addition through Undo and Redo with the original row identity", async () => {
    jest.useFakeTimers();
    const database = new PouchDB(`outline-undo-redo-${Date.now()}-${Math.random()}`, { adapter: "idb" });
    const first = createServiceItem({ name: "A", _id: "song-a", listId: "row-a" });
    const second = createServiceItem({ name: "B", _id: "song-b", listId: "row-b" });
    const added = createServiceItem({ name: "C", _id: "song-c", listId: "row-c" });
    try {
      const env = await initializePouchOutlineStore(database, [first, second]);
      env.store.dispatch(env.itemListSlice.actions.updateItemList([first, second, added]));
      const listId = env.store.getState().undoable.present.itemList.list[2].listId;
      const addedSave = waitForOutlineState(env.store, [first, second, added], false);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await addedSave;
      expect(await readPersistedOutlineItems(database)).toEqual([first, second, added]);
      expect(env.store.getState().undoable.present.itemList.hasPendingUpdate).toBe(false);

      env.store.dispatch({ type: "@@redux-undo/UNDO" });
      expect(env.store.getState().undoable.present.itemList.list).toEqual([first, second]);
      expect(env.store.getState().undoable.present.itemList.syncBaseline).toEqual([first, second, added]);
      expect(env.store.getState().undoable.present.itemList.hasPendingUpdate).toBe(true);
      const deletedSave = waitForOutlineState(env.store, [first, second], false);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await deletedSave;
      expect(await readPersistedOutlineItems(database)).toEqual([first, second]);

      env.store.dispatch({ type: "@@redux-undo/REDO" });
      const redone = env.store.getState().undoable.present.itemList;
      expect(redone.list.map((row: { listId: string }) => row.listId)).toEqual(["row-a", "row-b", listId]);
      expect(redone.hasPendingUpdate).toBe(true);
      const redoneSave = waitForOutlineState(env.store, [first, second, added], false);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await redoneSave;
      expect(await readPersistedOutlineItems(database)).toEqual([first, second, added]);
      expect(env.store.getState().undoable.present.itemList.syncBaseline).toEqual([first, second, added]);
      expect(env.store.getState().undoable.present.itemList.hasPendingUpdate).toBe(false);
      expect(env.store.getState().undoable.present.itemList.remoteConflicts).toEqual({});

      const deletedSecond = [first, added];
      env.store.dispatch(env.itemListSlice.actions.updateItemList(deletedSecond));
      const deleteSave = waitForOutlineState(env.store, deletedSecond, false);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await deleteSave;
      expect(await readPersistedOutlineItems(database)).toEqual(deletedSecond);

      env.store.dispatch({ type: "@@redux-undo/UNDO" });
      expect(env.store.getState().undoable.present.itemList.list).toEqual([first, second, added]);
      expect(env.store.getState().undoable.present.itemList.hasPendingUpdate).toBe(true);
      const restoredDelete = waitForOutlineState(env.store, [first, second, added], false);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await restoredDelete;
      expect(await readPersistedOutlineItems(database)).toEqual([first, second, added]);

      env.store.dispatch({ type: "@@redux-undo/REDO" });
      expect(env.store.getState().undoable.present.itemList.list).toEqual(deletedSecond);
      expect(env.store.getState().undoable.present.itemList.hasPendingUpdate).toBe(true);
      const redoneDelete = waitForOutlineState(env.store, deletedSecond, false);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await redoneDelete;
      expect(await readPersistedOutlineItems(database)).toEqual(deletedSecond);
    } finally {
      jest.useRealTimers();
      await database.destroy();
    }
  });

  it("keeps the acknowledged overlay membership baseline through Undo", async () => {
    jest.useFakeTimers();
    const { store, itemListSlice, itemListsSlice, overlaysSlice, db } =
      loadStoreWithItemListPersistence();
    let currentDoc: Record<string, any> = {
      _id: "outline-a",
      _rev: "1-base",
      items: [],
      overlays: ["overlay-a", "overlay-b"],
    };
    db.get.mockImplementation(async () => ({ ...currentDoc }));
    db.put.mockImplementation(async (document: Record<string, any>) => {
      const revision = `${Number(currentDoc._rev.split("-")[0]) + 1}-saved`;
      currentDoc = { ...document, _rev: revision };
      return { ok: true, rev: revision };
    });

    try {
      hydrateOutline(store, itemListSlice, itemListsSlice);
      store.dispatch(overlaysSlice.actions.initiateOverlayList([
        { id: "overlay-a", name: "A" },
        { id: "overlay-b", name: "B" },
      ]));
      store.dispatch({ type: "CONTROLLER_PAGE_READY" });
      await jest.advanceTimersByTimeAsync(20);
      await flushListenerEffects();

      store.dispatch(overlaysSlice.actions.updateOverlayList([
        { id: "overlay-a", name: "A" },
        { id: "overlay-c", name: "C" },
      ]));
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      expect(currentDoc.overlays).toEqual(["overlay-a", "overlay-c"]);
      expect(store.getState().undoable.present.overlays.membershipBaselineByOutline[
        store.getState().undoable.present.overlays.outlineOwnerKey
      ]).toEqual(["overlay-a", "overlay-c"]);

      store.dispatch({ type: "@@redux-undo/UNDO" });
      expect(store.getState().undoable.present.overlays.list.map(({ id }: { id: string }) => id)).toEqual([
        "overlay-a",
        "overlay-b",
      ]);
      expect(store.getState().undoable.present.overlays.membershipBaselineByOutline[
        store.getState().undoable.present.overlays.outlineOwnerKey
      ]).toEqual(["overlay-a", "overlay-c"]);

      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      expect(currentDoc.overlays).toEqual(["overlay-a", "overlay-b"]);

      store.dispatch({ type: "@@redux-undo/REDO" });
      expect(store.getState().undoable.present.overlays.list.map(({ id }: { id: string }) => id)).toEqual([
        "overlay-a",
        "overlay-c",
      ]);
      expect(store.getState().undoable.present.overlays.membershipBaselineByOutline[
        store.getState().undoable.present.overlays.outlineOwnerKey
      ]).toEqual(["overlay-a", "overlay-b"]);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      expect(currentDoc.overlays).toEqual(["overlay-a", "overlay-c"]);
    } finally {
      jest.useRealTimers();
    }
  });

  it("persists deleting a row and moving a survivor through Undo and Redo", async () => {
    jest.useFakeTimers();
    const database = new PouchDB(`outline-delete-move-undo-${Date.now()}-${Math.random()}`, { adapter: "idb" });
    const first = createServiceItem({ name: "A", _id: "song-a", listId: "row-a" });
    const second = createServiceItem({ name: "B", _id: "song-b", listId: "row-b" });
    const third = createServiceItem({ name: "C", _id: "song-c", listId: "row-c" });
    const fourth = createServiceItem({ name: "D", _id: "song-d", listId: "row-d" });
    const base = [first, second, third, fourth];
    const deleted = [first, third, fourth];
    const moved = [third, first, fourth];
    try {
      const env = await initializePouchOutlineStore(database, base);
      env.store.dispatch(env.itemListSlice.actions.updateItemList(deleted));
      const deleteSave = waitForOutlineState(env.store, deleted, false);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await deleteSave;
      expect(await readPersistedOutlineItems(database)).toEqual(deleted);

      const ownerKey = env.store.getState().undoable.present.itemList.outlineOwnerKey;
      const intent = createOutlineMoveIntent({
        outlineId: "outline-a", ownerKey, resultingItems: moved, movedIds: ["row-c"],
      })!;
      env.store.dispatch(env.itemListSlice.actions.moveItemListRows({ items: moved, intent }));
      const moveSave = waitForOutlineState(env.store, moved, false);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await moveSave;
      expect(await readPersistedOutlineItems(database)).toEqual(moved);

      env.store.dispatch({ type: "@@redux-undo/UNDO" });
      expect(env.store.getState().undoable.present.itemList.list).toEqual(deleted);
      const undoMoveSave = waitForOutlineState(env.store, deleted, false);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await undoMoveSave;
      expect(await readPersistedOutlineItems(database)).toEqual(deleted);

      env.store.dispatch({ type: "@@redux-undo/UNDO" });
      expect(env.store.getState().undoable.present.itemList.list).toEqual(base);
      const undoDeleteSave = waitForOutlineState(env.store, base, false);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await undoDeleteSave;
      expect(await readPersistedOutlineItems(database)).toEqual(base);

      env.store.dispatch({ type: "@@redux-undo/REDO" });
      expect(env.store.getState().undoable.present.itemList.list).toEqual(deleted);
      const redoDeleteSave = waitForOutlineState(env.store, deleted, false);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await redoDeleteSave;
      expect(await readPersistedOutlineItems(database)).toEqual(deleted);

      env.store.dispatch({ type: "@@redux-undo/REDO" });
      expect(env.store.getState().undoable.present.itemList.list).toEqual(moved);
      const redoMoveSave = waitForOutlineState(env.store, moved, false);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await redoMoveSave;
      expect(await readPersistedOutlineItems(database)).toEqual(moved);
      expect(env.store.getState().undoable.present.itemList.pendingMoveIntents).toEqual([]);

    } finally {
      jest.useRealTimers();
      await database.destroy();
    }
  });

  it("coalesces rapid add Undo/Redo actions before the debounce and keeps reordering intent", async () => {
    jest.useFakeTimers();
    const database = new PouchDB(`outline-undo-rapid-${Date.now()}-${Math.random()}`, { adapter: "idb" });
    const first = createServiceItem({ name: "A", _id: "song-a", listId: "row-a" });
    const second = createServiceItem({ name: "B", _id: "song-b", listId: "row-b" });
    const third = createServiceItem({ name: "C", _id: "song-c", listId: "row-c" });
    try {
      const env = await initializePouchOutlineStore(database, [first, second, third]);
      env.store.dispatch(env.itemListSlice.actions.updateItemList([first, second, third, createServiceItem({ name: "D", _id: "song-d", listId: "row-d" })]));
      env.store.dispatch({ type: "@@redux-undo/UNDO" });
      env.store.dispatch({ type: "@@redux-undo/REDO" });
      env.store.dispatch({ type: "@@redux-undo/UNDO" });
      env.store.dispatch({ type: "@@redux-undo/REDO" });
      expect(env.store.getState().undoable.present.itemList.list.map((row: { listId: string }) => row.listId))
        .toEqual(["row-a", "row-b", "row-c", "row-d"]);
      expect(env.store.getState().undoable.present.itemList.hasPendingUpdate).toBe(true);
      const rapidSave = waitForOutlineState(env.store, [first, second, third, createServiceItem({ name: "D", _id: "song-d", listId: "row-d" })], false);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await rapidSave;
      expect((await readPersistedOutlineItems(database)).map((row: { listId: string }) => row.listId))
        .toEqual(["row-a", "row-b", "row-c", "row-d"]);

      const ownerKey = env.store.getState().undoable.present.itemList.outlineOwnerKey;
      const moved = [first, third, second, (await readPersistedOutlineItems(database))[3]];
      const intent = createOutlineMoveIntent({
        outlineId: "outline-a",
        ownerKey,
        resultingItems: moved,
        movedIds: ["row-b"],
      })!;
      env.store.dispatch(env.itemListSlice.actions.moveItemListRows({ items: moved, intent }));
      env.store.dispatch({ type: "@@redux-undo/UNDO" });
      expect(env.store.getState().undoable.present.itemList.pendingMoveIntents).toEqual([]);
      expect(env.store.getState().undoable.present.itemList.hasPendingUpdate).toBe(false);
      env.store.dispatch({ type: "@@redux-undo/REDO" });
      const restoredMove = env.store.getState().undoable.present.itemList;
      expect(restoredMove.pendingMoveIntents).toEqual([intent]);
      expect(restoredMove.hasPendingUpdate).toBe(true);
      const movedSave = waitForOutlineState(env.store, moved, false);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await movedSave;
      expect((await readPersistedOutlineItems(database)).map((row: { listId: string }) => row.listId))
        .toEqual(["row-a", "row-c", "row-b", "row-d"]);
      expect(env.store.getState().undoable.present.itemList.hasPendingUpdate).toBe(false);
    } finally {
      jest.useRealTimers();
      await database.destroy();
    }
  });

  it("keeps incompatible edits from two Controllers in conflict review", async () => {
    jest.useFakeTimers();
    const database = new PouchDB(`outline-undo-conflict-${Date.now()}-${Math.random()}`, { adapter: "idb" });
    const first = createServiceItem({ name: "A", _id: "song-a", listId: "row-a" });
    const second = createServiceItem({ name: "B", _id: "song-b", listId: "row-b" });
    try {
      const controllerA = await initializePouchOutlineStore(database, [first, second]);
      const controllerB = loadStoreWithItemListPersistence({ databaseOverride: database });
      controllerB.store.dispatch(controllerB.itemListsSlice.actions.initiateItemLists([
        { _id: "outline-a", name: "Sunday" },
      ]));
      controllerB.store.dispatch(controllerB.itemListSlice.actions.initiateItemList({
        outlineId: "outline-a",
        items: [first, second],
      }));
      controllerB.store.dispatch({ type: "CONTROLLER_PAGE_READY" });
      await jest.advanceTimersByTimeAsync(20);
      await flushListenerEffects();

      const editA = [{ ...first, name: "A from Controller A" }, second];
      controllerA.store.dispatch(controllerA.itemListSlice.actions.updateItemList(editA));
      const saveA = waitForOutlineState(controllerA.store, editA, false);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await saveA;

      const editB = [{ ...first, name: "A from Controller B" }, second];
      controllerB.store.dispatch(controllerB.itemListSlice.actions.updateItemList(editB));
      const conflictRecorded = new Promise<void>((resolve) => {
        let unsubscribe = () => {};
        const check = () => {
          if (!controllerB.store.getState().undoable.present.itemList.remoteConflicts["outline-a"]) return;
          unsubscribe();
          resolve();
        };
        unsubscribe = controllerB.store.subscribe(check);
        check();
      });
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await conflictRecorded;

      expect(await readPersistedOutlineItems(database)).toEqual(editA);
      expect(controllerB.store.getState().undoable.present.itemList.list).toEqual(editB);
      expect(controllerB.store.getState().undoable.present.itemList.hasPendingUpdate).toBe(true);
      expect(controllerB.store.getState().undoable.present.itemList.remoteConflicts["outline-a"])
        .toMatchObject({ localItems: editB, remoteItems: editA });
    } finally {
      jest.useRealTimers();
      await database.destroy();
    }
  });

  it("saves an Undo deletion after an earlier real PouchDB write settles", async () => {
    jest.useFakeTimers();
    const database = new PouchDB(`outline-undo-inflight-${Date.now()}-${Math.random()}`, { adapter: "idb" });
    const first = createServiceItem({ name: "A", _id: "song-a", listId: "row-a" });
    const second = createServiceItem({ name: "B", _id: "song-b", listId: "row-b" });
    const added = createServiceItem({ name: "C", _id: "song-c", listId: "row-c" });
    let releaseWrite!: () => void;
    let writeStarted!: () => void;
    const writeStartedPromise = new Promise<void>((resolve) => { writeStarted = resolve; });
    const heldWrite = new Promise<void>((resolve) => { releaseWrite = resolve; });
    try {
      const env = await initializePouchOutlineStore(database, [first, second]);
      const originalPut = database.put.bind(database);
      let held = false;
      jest.spyOn(database, "put").mockImplementation(async (document: any, ...args: any[]) => {
        const result = await (originalPut as any)(document, ...args);
        if (document._id === "outline-a" && !held) {
          held = true;
          writeStarted();
          await heldWrite;
        }
        return result;
      });

      env.store.dispatch(env.itemListSlice.actions.updateItemList([first, second, added]));
      const advanceWrite = jest.advanceTimersByTimeAsync(1500);
      await writeStartedPromise;
      expect(await readPersistedOutlineItems(database)).toEqual([first, second, added]);
      env.store.dispatch({ type: "@@redux-undo/UNDO" });
      expect(env.store.getState().undoable.present.itemList.list).toEqual([first, second]);
      const firstAck = waitForOutlineState(env.store, [first, second, added], true);
      releaseWrite();
      await advanceWrite;
      await flushListenerEffects();
      await firstAck;
      expect(env.store.getState().undoable.present.itemList.hasPendingUpdate).toBe(true);
      const finalSave = waitForOutlineState(env.store, [first, second], false);
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      await finalSave;
      expect(await readPersistedOutlineItems(database)).toEqual([first, second]);
      expect(env.store.getState().undoable.present.itemList.hasPendingUpdate).toBe(false);
      expect(env.store.getState().undoable.present.itemList.remoteConflicts).toEqual({});
    } finally {
      jest.useRealTimers();
      await database.destroy();
    }
  });

  it("retains the latest unresolved draft through controller teardown and profile navigation without saving it", async () => {
    jest.useFakeTimers();
    const { store, itemListSlice, itemListsSlice, db } = loadStoreWithItemListPersistence();
    hydrateOutline(store, itemListSlice, itemListsSlice);
    store.dispatch(itemListSlice.actions.updateItemList([createServiceItem({ name: "Local", listId: "l1", _id: "song-1" })]));
    store.dispatch(itemListSlice.actions.updateItemListFromRemote({ outlineId: "outline-a", items: [createServiceItem({ name: "Remote", listId: "l1", _id: "song-1" })] }));
    store.dispatch(itemListSlice.actions.addItemToItemList(createServiceItem({ name: "Added after notice", _id: "later" })));
    const draft = store.getState().undoable.present.itemList.list;
    store.dispatch({ type: "RESET_CONTROLLER_SESSION" });
    store.dispatch(itemListsSlice.actions.initiateItemLists([{ _id: "outline-b", name: "B", controllerScope: "aux" }]));
    store.dispatch(itemListsSlice.actions.setOutlineScope("aux"));
    store.dispatch(itemListSlice.actions.initiateItemList({ outlineId: "outline-b", items: [] }));
    store.dispatch({ type: "RESET_CONTROLLER_SESSION" });
    store.dispatch(itemListsSlice.actions.initiateItemLists([{ _id: "outline-a", name: "A" }]));
    store.dispatch(itemListSlice.actions.initiateItemList({ outlineId: "outline-a", items: [createServiceItem({ name: "Remote", listId: "l1", _id: "song-1" })] }));
    await jest.advanceTimersByTimeAsync(2000);
    expect(store.getState().undoable.present.itemList.list).toEqual(draft);
    expect(store.getState().undoable.present.itemList.remoteConflicts["outline-a"].localItems).toEqual(draft);
    expect(db.put.mock.calls.filter(([document]: [Record<string, unknown>]) => document._id === "outline-a")).toEqual([]);
    jest.useRealTimers();
  });

  it("isolates retained outline drafts when churches use the same outline ID", () => {
    const env = loadStoreWithItemListPersistence();
    hydrateOutline(env.store, env.itemListSlice, env.itemListsSlice);
    env.store.dispatch(env.itemListSlice.actions.updateItemList([createServiceItem({ name: "Local A", listId: "l1", _id: "song-1" })]));
    env.store.dispatch(env.itemListSlice.actions.updateItemListFromRemote({ outlineId: "outline-a", items: [createServiceItem({ name: "Remote A", listId: "l1", _id: "song-1" })] }));
    const otherDb = { get: jest.fn(), put: jest.fn() };
    env.setGlobalDb(otherDb);
    env.store.dispatch({ type: "RESET" });
    hydrateOutline(env.store, env.itemListSlice, env.itemListsSlice);
    expect(env.store.getState().undoable.present.itemList.remoteConflicts).toEqual({});
    expect(env.store.getState().undoable.present.itemList.list[0].name).toBe("Current");
    env.setGlobalDb(env.db);
    env.store.dispatch({ type: "RESET" });
    hydrateOutline(env.store, env.itemListSlice, env.itemListsSlice);
    expect(env.store.getState().undoable.present.itemList.list[0].name).toBe("Current");
    expect(env.store.getState().undoable.present.itemList.remoteConflicts).toEqual({});
    expect(otherDb.put).not.toHaveBeenCalled();
  });

  it("keeps conflict ownership and baseline outside undo history while undoing and redoing later row edits", async () => {
    jest.useFakeTimers();
    const env = loadStoreWithItemListPersistence();
    hydrateOutline(env.store, env.itemListSlice, env.itemListsSlice);
    env.store.dispatch({ type: "CONTROLLER_PAGE_READY" });
    await jest.advanceTimersByTimeAsync(20);
    env.store.dispatch(env.itemListSlice.actions.updateItemList([createServiceItem({ name: "Local", listId: "l1", _id: "song-1" })]));
    env.store.dispatch(env.itemListSlice.actions.updateItemListFromRemote({ outlineId: "outline-a", items: [createServiceItem({ name: "Remote", listId: "l1", _id: "song-1" })] }));
    await jest.advanceTimersByTimeAsync(501);
    env.store.dispatch(env.itemListSlice.actions.addItemToItemList(createServiceItem({ name: "Later row", _id: "later" })));
    const latest = env.store.getState().undoable.present.itemList.list;
    env.store.dispatch({ type: "@@redux-undo/UNDO" });
    const undone = env.store.getState().undoable.present.itemList;
    expect(undone.remoteConflicts["outline-a"]).toBeDefined();
    expect(undone.remoteConflicts["outline-a"].localItems).toEqual(undone.list);
    expect(undone.syncBaseline[0].name).toBe("Remote");
    env.store.dispatch({ type: "@@redux-undo/REDO" });
    const redone = env.store.getState().undoable.present.itemList;
    expect(redone.list).toEqual(latest);
    expect(redone.remoteConflicts["outline-a"].localItems).toEqual(latest);
    expect(env.db.put).not.toHaveBeenCalled();
    jest.useRealTimers();
  });

  it("clears retained outline conflicts and undo history on full account RESET", () => {
    const env = loadStoreWithItemListPersistence();
    const firstDb = env.db;
    const secondDb = { name: "another-church", get: jest.fn(), put: jest.fn() };
    const row = createServiceItem({ name: "Private draft", listId: "l1", _id: "song-1" });
    for (const database of [firstDb, secondDb]) {
      env.setGlobalDb(database);
      env.store.dispatch({ type: "RESET_CONTROLLER_SESSION" });
      hydrateOutline(env.store, env.itemListSlice, env.itemListsSlice);
      env.store.dispatch(env.itemListSlice.actions.updateItemList([row]));
      env.store.dispatch(env.itemListSlice.actions.recordOutlineConflict({
        outlineId: "outline-a", baselineItems: [], localItems: [row], remoteItems: [{ ...row, name: "Saved" }],
      }));
      env.store.dispatch(env.itemListSlice.actions.resolveOutlineConflict({ outlineId: "outline-a", choice: "keep-local" }));
    }
    env.store.dispatch({ type: "RESET" });
    expect(env.store.getState().undoable.past).toEqual([]);
    expect(env.store.getState().undoable.future).toEqual([]);
    expect(env.store.getState().undoable.present.itemList.remoteConflicts).toEqual({});
    for (const database of [secondDb, firstDb]) {
      env.setGlobalDb(database);
      // Simulate the next authenticated account reopening the same databases.
      env.store.dispatch({ type: "RESET_CONTROLLER_SESSION" });
      hydrateOutline(env.store, env.itemListSlice, env.itemListsSlice);
      env.store.dispatch({ type: "@@redux-undo/UNDO" });
      env.store.dispatch({ type: "@@redux-undo/REDO" });
      expect(env.store.getState().undoable.present.itemList.remoteConflicts).toEqual({});
      expect(env.store.getState().undoable.present.itemList.list[0].name).toBe("Current");
    }
    expect(env.db.put).not.toHaveBeenCalled();
    expect(secondDb.put).not.toHaveBeenCalled();
  });

  it.each(["read", "write"])("ignores a late outline %s after logout and sign-in with the same database handle", async (stage) => {
    jest.useFakeTimers();
    const env = loadStoreWithItemListPersistence();
    hydrateOutline(env.store, env.itemListSlice, env.itemListsSlice);
    const row = createServiceItem({ name: "Old account draft", listId: "l1", _id: "song-1" });
    let finish!: (value: unknown) => void;
    const pending = new Promise((resolve) => { finish = resolve; });
    env.db.get.mockResolvedValue({ _id: "outline-a", _rev: "1-base", items: [createServiceItem({ name: "Current", listId: "l1", _id: "song-1" })], overlays: [] });
    if (stage === "read") env.db.get.mockReturnValueOnce(pending);
    else env.db.put.mockReturnValueOnce(pending);
    env.store.dispatch(env.itemListSlice.actions.updateItemList([row]));
    await jest.advanceTimersByTimeAsync(1500);
    env.store.dispatch({ type: "RESET" });
    hydrateOutline(env.store, env.itemListSlice, env.itemListsSlice);
    finish(stage === "read" ? { _id: "outline-a", _rev: "2-remote", items: [{ ...row, name: "Old account remote" }] } : { rev: "2-saved" });
    await flushListenerEffects();
    env.store.dispatch({ type: "RESET_CONTROLLER_SESSION" });
    hydrateOutline(env.store, env.itemListSlice, env.itemListsSlice);
    expect(env.store.getState().undoable.present.itemList.remoteConflicts).toEqual({});
    expect(env.store.getState().undoable.present.itemList.list[0].name).toBe("Current");
    expect(env.postMessage).not.toHaveBeenCalled();
    expect(env.db.put).toHaveBeenCalledTimes(stage === "read" ? 0 : 1);
    jest.useRealTimers();
  });

  it("retains newer edits when an earlier conflict resolution is acknowledged after controller teardown", async () => {
    jest.useFakeTimers();
    const env = loadStoreWithItemListPersistence();
    hydrateOutline(env.store, env.itemListSlice, env.itemListsSlice);
    const remote = createServiceItem({ name: "Remote", listId: "l1", _id: "song-1" });
    env.db.get.mockResolvedValue({ _id: "outline-a", _rev: "2-remote", items: [remote] });
    let finish!: (value: { rev: string }) => void;
    env.db.put.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    env.store.dispatch(env.itemListSlice.actions.updateItemList([{ ...remote, name: "Local" }]));
    env.store.dispatch(env.itemListSlice.actions.updateItemListFromRemote({ outlineId: "outline-a", items: [remote] }));
    env.store.dispatch(env.itemListSlice.actions.resolveOutlineConflict({ outlineId: "outline-a", choice: "keep-local" }));
    await jest.advanceTimersByTimeAsync(1500);
    expect(env.db.put).toHaveBeenCalledTimes(1);
    env.store.dispatch(env.itemListSlice.actions.addItemToItemList(createServiceItem({ name: "After submission", _id: "later" })));
    const latest = env.store.getState().undoable.present.itemList.list;
    env.store.dispatch({ type: "RESET_CONTROLLER_SESSION" });
    finish({ rev: "3-saved" });
    await flushListenerEffects();
    expect(env.store.getState().undoable.present.itemList.loadedOutlineId).toBeUndefined();
    expect(env.store.getState().undoable.present.itemList.remoteConflicts["outline-a"].localItems).toEqual(latest);
    env.store.dispatch(env.itemListsSlice.actions.initiateItemLists([{ _id: "outline-a", name: "Sunday" }]));
    env.store.dispatch(env.itemListSlice.actions.initiateItemList({ outlineId: "outline-a", items: env.db.put.mock.calls[0][0].items }));
    expect(env.store.getState().undoable.present.itemList.list.map((item: { name: string }) => item.name)).toEqual(["Local", "After submission"]);
    jest.useRealTimers();
  });

  it("does not replace a newer remote conflict with an error from an older in-flight read", async () => {
    jest.useFakeTimers();
    const env = loadStoreWithItemListPersistence();
    hydrateOutline(env.store, env.itemListSlice, env.itemListsSlice);
    const row = createServiceItem({ name: "Local", listId: "l1", _id: "song-1" });
    let finish!: (value: unknown) => void;
    env.db.get.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    env.store.dispatch(env.itemListSlice.actions.updateItemList([row]));
    await jest.advanceTimersByTimeAsync(1500);
    env.store.dispatch(env.itemListSlice.actions.updateItemListFromRemote({ outlineId: "outline-a", items: [{ ...row, name: "Newest remote" }] }));
    env.store.dispatch(env.itemListSlice.actions.addItemToItemList(createServiceItem({ name: "Later", _id: "later" })));
    finish({ _id: "outline-a", _rev: "2-older", items: [{ ...row, name: "Older remote" }] });
    await flushListenerEffects();
    const conflict = env.store.getState().undoable.present.itemList.remoteConflicts["outline-a"];
    expect(conflict.remoteItems[0].name).toBe("Newest remote");
    expect(conflict.localItems.map((item: { name: string }) => item.name)).toEqual(["Local", "Later"]);
    expect(env.db.put).not.toHaveBeenCalled();
    jest.useRealTimers();
  });

  it("restores retained drafts when a database handle is recreated for the same church", () => {
    const env = loadStoreWithItemListPersistence();
    Object.assign(env.db, { name: "church-a-content" });
    hydrateOutline(env.store, env.itemListSlice, env.itemListsSlice);
    const row = createServiceItem({ name: "Local A", listId: "l1", _id: "song-1" });
    env.store.dispatch(env.itemListSlice.actions.updateItemList([row]));
    env.store.dispatch(env.itemListSlice.actions.updateItemListFromRemote({ outlineId: "outline-a", items: [{ ...row, name: "Remote A" }] }));
    env.setGlobalDb({ name: "church-a-content", get: jest.fn(), put: jest.fn() });
    env.store.dispatch({ type: "RESET_CONTROLLER_SESSION" });
    hydrateOutline(env.store, env.itemListSlice, env.itemListsSlice);
    expect(env.store.getState().undoable.present.itemList.list).toEqual([row]);
  });

  it("retains a failed authored outline edit and retries it against the current winner", async () => {
    jest.useFakeTimers();
    const env = loadStoreWithItemListPersistence();
    const baseline = createServiceItem({ name: "Current", _id: "song-1", listId: "l1" });
    const authored = { ...baseline, name: "Authored change" };
    env.db.get.mockResolvedValue({ _id: "outline-a", _rev: "1-current", name: "Sunday", items: [baseline], overlays: [] });
    env.db.put.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ rev: "2-saved" });
    hydrateOutline(env.store, env.itemListSlice, env.itemListsSlice);
    env.store.dispatch(env.itemListSlice.actions.updateItemList([authored]));

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    let state = env.store.getState().undoable.present.itemList;
    expect(state.list).toEqual([authored]);
    expect(state.hasPendingUpdate).toBe(true);
    expect(state.remoteConflicts).toEqual({});
    expect(state.saveErrorsByOutline).toEqual({ "outline-a": true });

    env.store.dispatch(env.itemListSlice.actions.forceUpdate());
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    state = env.store.getState().undoable.present.itemList;
    expect(env.db.put).toHaveBeenCalledTimes(2);
    expect(env.db.get.mock.calls.every((call: unknown[]) => call.length === 1 && call[0] === "outline-a"))
      .toBe(true);
    expect(state.list).toEqual([authored]);
    expect(state.hasPendingUpdate).toBe(false);
    expect(state.saveErrorsByOutline).toEqual({});
    expect(state.remoteConflicts).toEqual({});
    jest.useRealTimers();
  });
  it("allows registry Retry save after the creating controller session has unmounted", async () => {
    jest.useFakeTimers();
    const env = loadStoreWithItemListPersistence();
    let current = { _id: "ItemLists", _rev: "1-base", itemLists: [{ _id: "outline-a", name: "A" }], activeList: { _id: "outline-a", name: "A" } };
    env.db.get.mockImplementation(async () => ({ ...current }));
    env.db.put.mockRejectedValueOnce(new Error("offline")).mockImplementation(async (doc: typeof current) => {
      current = { ...doc, _rev: "2-saved" };
      return { rev: current._rev };
    });
    env.store.dispatch(env.itemListsSlice.actions.initiateItemLists(current.itemLists));
    env.store.dispatch(env.itemListsSlice.actions.updateItemLists([{ _id: "outline-a", name: "Unsaved rename" }]));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(env.store.getState().undoable.present.itemLists.registrySave.status).toBe("error");
    env.store.dispatch({ type: "RESET_CONTROLLER_SESSION" });
    env.store.dispatch(env.itemListsSlice.actions.initiateItemLists(current.itemLists));
    await flushListenerEffects();
    expect(env.store.getState().undoable.present.itemLists.registrySave.status).toBe("error");
    expect(env.store.getState().undoable.present.itemLists.currentLists[0].name).toBe("Unsaved rename");
    expect(env.store.getState().undoable.present.itemLists.selectedList?.name).toBe("Unsaved rename");
    env.store.dispatch(env.itemListsSlice.actions.retryRegistrySave());
    await flushListenerEffects();
    expect(current.itemLists[0].name).toBe("Unsaved rename");
    expect(env.store.getState().undoable.present.itemLists.currentLists[0].name).toBe("Unsaved rename");
    expect(env.store.getState().undoable.present.itemLists.registrySave.status).toBe("idle");
    jest.useRealTimers();
  });

  it("completes a delayed registry write only in its original database after a church switch", async () => {
    jest.useFakeTimers();
    const env = loadStoreWithItemListPersistence();
    let finish!: (value: { rev: string }) => void;
    const gate = new Promise<{ rev: string }>((resolve) => { finish = resolve; });
    env.db.get.mockResolvedValue({ _id: "ItemLists", _rev: "1-base", itemLists: [{ _id: "outline-a", name: "A" }], activeList: { _id: "outline-a", name: "A" } });
    env.db.put.mockReturnValueOnce(gate);
    env.store.dispatch(env.itemListsSlice.actions.initiateItemLists([{ _id: "outline-a", name: "A" }]));
    env.store.dispatch(env.itemListsSlice.actions.updateItemLists([{ _id: "outline-a", name: "Church A" }]));
    await jest.advanceTimersByTimeAsync(1500);
    expect(env.db.put).toHaveBeenCalledTimes(1);
    const otherDb = { get: jest.fn(), put: jest.fn() };
    env.setGlobalDb(otherDb);
    env.store.dispatch({ type: "RESET" });
    env.store.dispatch(env.itemListsSlice.actions.initiateItemLists([{ _id: "outline-a", name: "Church B" }]));
    finish({ rev: "2-saved" });
    await flushListenerEffects();
    expect(otherDb.get).not.toHaveBeenCalled();
    expect(otherDb.put).not.toHaveBeenCalled();
    expect(env.store.getState().undoable.present.itemLists.currentLists[0].name).toBe("Church B");
    expect(env.postMessage).not.toHaveBeenCalled();
    jest.useRealTimers();
  });

  const registryOwner = (churchId: string, accountId = "account-test"): ItemContentOwner => ({
    scopeId: JSON.stringify([churchId, accountId, `db-${churchId}`, "outline-persistence-test-db"]),
    databaseKey: `db-${churchId}`,
    churchId,
    accountId,
  });
  const bindRegistryOwner = (
    env: ReturnType<typeof loadStoreWithItemListPersistence>,
    owner: ItemContentOwner,
    database: any,
  ) => {
    env.deferredMutations.setActiveContentDatabase(owner, database);
    return database === env.db
      ? env.contentDatabaseSession
      : env.contentReplicationActivity.beginContentDatabaseSession(database.name);
  };
  const registryDocument = (name: string) => ({
    _id: "ItemLists", _rev: "1-base",
    itemLists: [{ _id: "outline-a", name }],
    activeList: { _id: "outline-a", name },
  });

  it("drains a debounced registry edit before teardown and cancels the old debounce wakeup", async () => {
    jest.useFakeTimers();
    const env = loadStoreWithItemListPersistence();
    const owner = registryOwner("church-test");
    bindRegistryOwner(env, owner, env.db);
    let current = registryDocument("A");
    env.db.get.mockImplementation(async () => ({ ...current }));
    env.db.put.mockImplementation(async (doc: typeof current) => {
      current = { ...doc, _rev: "2-saved" };
      return { rev: current._rev };
    });
    env.store.dispatch(env.itemListsSlice.actions.initiateItemLists(current.itemLists));
    env.store.dispatch(env.itemListsSlice.actions.updateItemLists([{ _id: "outline-a", name: "Unsaved rename" }]));
    await flushListenerEffects();

    await env.deferredMutations.flushContentDatabaseBeforeTeardown(owner, env.db);
    expect(current.itemLists[0].name).toBe("Unsaved rename");
    expect(env.db.put).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(env.db.put).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });

  it("waits for an in-flight registry write during database teardown", async () => {
    jest.useFakeTimers();
    const env = loadStoreWithItemListPersistence();
    const owner = registryOwner("church-test");
    bindRegistryOwner(env, owner, env.db);
    env.db.get.mockResolvedValue(registryDocument("A"));
    let release!: (value: { rev: string }) => void;
    const gate = new Promise<{ rev: string }>((resolve) => { release = resolve; });
    env.db.put.mockReturnValue(gate);
    env.store.dispatch(env.itemListsSlice.actions.initiateItemLists([{ _id: "outline-a", name: "A" }]));
    env.store.dispatch(env.itemListsSlice.actions.updateItemLists([{ _id: "outline-a", name: "In flight" }]));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(env.db.put).toHaveBeenCalledTimes(1);

    let drained = false;
    const teardown = env.deferredMutations.flushContentDatabaseBeforeTeardown(owner, env.db)
      .then(() => { drained = true; });
    await flushListenerEffects();
    expect(drained).toBe(false);
    release({ rev: "2-saved" });
    await teardown;
    expect(drained).toBe(true);
    expect(env.db.put).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });

  it("retains a failed teardown write and retries it after the same owner gets a new DB handle", async () => {
    jest.useFakeTimers();
    const env = loadStoreWithItemListPersistence();
    const owner = registryOwner("church-test");
    bindRegistryOwner(env, owner, env.db);
    env.db.get.mockResolvedValue(registryDocument("A"));
    env.db.put.mockRejectedValue(new Error("offline"));
    env.store.dispatch(env.itemListsSlice.actions.initiateItemLists([{ _id: "outline-a", name: "A" }]));
    env.store.dispatch(env.itemListsSlice.actions.updateItemLists([{ _id: "outline-a", name: "Retained edit" }]));
    await flushListenerEffects();
    await env.deferredMutations.flushContentDatabaseBeforeTeardown(owner, env.db);
    expect(env.store.getState().undoable.present.itemLists.registrySave.status).toBe("error");

    const replacement = {
      name: env.db.name,
      get: jest.fn().mockResolvedValue(registryDocument("A")),
      put: jest.fn().mockResolvedValue({ rev: "2-retried" }),
    };
    const newSession = bindRegistryOwner(env, owner, replacement);
    newSession.markInitialReplicationComplete();
    env.setGlobalDb(replacement);
    env.store.dispatch({ type: "RESET_CONTROLLER_SESSION" });
    env.store.dispatch(env.itemListsSlice.actions.initiateItemLists([{ _id: "outline-a", name: "A" }]));
    await flushListenerEffects();
    expect(env.store.getState().undoable.present.itemLists.currentLists[0].name).toBe("Retained edit");
    env.store.dispatch(env.itemListsSlice.actions.retryRegistrySave());
    await flushListenerEffects();

    expect(replacement.put).toHaveBeenCalledWith(expect.objectContaining({
      _id: "ItemLists",
      itemLists: [{ _id: "outline-a", name: "Retained edit" }],
    }));
    expect(env.store.getState().undoable.present.itemLists.registrySave.status).toBe("idle");
    jest.useRealTimers();
  });

  it("retires failed registry edits on logout before another account opens the same church database", async () => {
    jest.useFakeTimers();
    const env = loadStoreWithItemListPersistence();
    const ownerA = registryOwner("church-test", "account-a");
    bindRegistryOwner(env, ownerA, env.db);
    env.db.get.mockResolvedValue(registryDocument("Sunday"));
    env.db.put.mockRejectedValue(new Error("offline"));
    env.store.dispatch(env.itemListsSlice.actions.initiateItemLists([{ _id: "outline-a", name: "Sunday" }]));
    env.store.dispatch(env.itemListsSlice.actions.updateItemLists([{ _id: "outline-a", name: "Account A private edit" }]));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(env.store.getState().undoable.present.itemLists.registrySave.status).toBe("error");
    await env.deferredMutations.flushContentDatabaseBeforeTeardown(ownerA, env.db);

    env.store.dispatch({ type: "RESET" });
    await flushListenerEffects();
    const ownerB = registryOwner("church-test", "account-b");
    bindRegistryOwner(env, ownerB, env.db);
    env.store.dispatch({ type: "RESET_CONTROLLER_SESSION" });
    env.store.dispatch(env.itemListsSlice.actions.initiateItemLists([{ _id: "outline-a", name: "Sunday" }]));
    await flushListenerEffects();

    expect(env.store.getState().undoable.present.itemLists.currentLists).toEqual([
      { _id: "outline-a", name: "Sunday" },
    ]);
    expect(env.store.getState().undoable.present.itemLists.registrySave.status).toBe("idle");
    env.store.dispatch(env.itemListsSlice.actions.retryRegistrySave());
    await flushListenerEffects();
    expect(env.db.put).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });

  it("finishes an old owner's in-flight teardown write without publishing into the switched church", async () => {
    jest.useFakeTimers();
    const env = loadStoreWithItemListPersistence();
    const ownerA = registryOwner("church-test", "account-a");
    bindRegistryOwner(env, ownerA, env.db);
    env.db.get.mockResolvedValue(registryDocument("Church A"));
    let finish!: (value: { rev: string }) => void;
    env.db.put.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    env.store.dispatch(env.itemListsSlice.actions.initiateItemLists([{ _id: "outline-a", name: "Church A" }]));
    env.store.dispatch(env.itemListsSlice.actions.updateItemLists([{ _id: "outline-a", name: "Local A" }]));
    await flushListenerEffects();

    const teardown = env.deferredMutations.flushContentDatabaseBeforeTeardown(ownerA, env.db);
    await flushListenerEffects();
    expect(env.db.put).toHaveBeenCalledTimes(1);
    const ownerB = registryOwner("church-b", "account-b");
    const churchBDb = {
      name: "church-b-db",
      get: jest.fn().mockResolvedValue(registryDocument("Church B")),
      put: jest.fn().mockResolvedValue({ rev: "2-b" }),
    };
    const sessionB = bindRegistryOwner(env, ownerB, churchBDb);
    sessionB.markInitialReplicationComplete();
    env.setGlobalDb(churchBDb);
    env.globalFireDbInfo.churchId = "church-b";
    env.store.dispatch({ type: "RESET_CONTROLLER_SESSION" });
    env.store.dispatch(env.itemListsSlice.actions.initiateItemLists([{ _id: "outline-a", name: "Church B" }]));
    finish({ rev: "2-a" });
    await teardown;
    await flushListenerEffects();

    expect(churchBDb.get).not.toHaveBeenCalled();
    expect(churchBDb.put).not.toHaveBeenCalled();
    expect(env.store.getState().undoable.present.itemLists.currentLists[0].name).toBe("Church B");
    expect(env.postMessage).not.toHaveBeenCalled();
    jest.useRealTimers();
  });
  const configureBibleCleanupDatabase = (
    db: any,
    bibleDoc: Record<string, any>,
    savedOutlineItems: Array<Record<string, any>> = [],
  ) => {
    let sequence = 1;
    let outlineDoc: Record<string, any> = {
      _id: "outline-a",
      _rev: "1-outline",
      items: [...savedOutlineItems],
      overlays: [],
    };
    const deletedIds = new Set<string>();
    const registry = {
      _id: "ItemLists",
      _rev: "1-registry",
      itemLists: [{ _id: "outline-a", name: "Sunday" }],
    };
    db.get.mockImplementation(async (id: string) =>
      id === "ItemLists" ? { ...registry } : { ...outlineDoc },
    );
    db.put.mockImplementation(async (doc: Record<string, any>) => {
      sequence += 1;
      outlineDoc = { ...doc, _rev: `${sequence}-outline` };
      return { ok: true, rev: outlineDoc._rev };
    });
    db.allDocs.mockImplementation(async ({ keys }: { keys: string[] }) => ({
      rows: keys.map((key) => {
        if (key === "outline-a") return { id: key, doc: { ...outlineDoc } };
        if (key === bibleDoc._id && !deletedIds.has(key)) {
          return { id: key, doc: { ...bibleDoc } };
        }
        return { key, error: "not_found" };
      }),
      update_seq: sequence,
    }));
    db.info.mockImplementation(async () => ({ update_seq: sequence }));
    db.bulkDocs.mockImplementation(async (docs: Array<{ _id: string }>) => {
      docs.forEach(({ _id }) => {
        deletedIds.add(_id);
        sequence += 1;
      });
      return docs.map((doc) => ({ id: doc._id, ok: true }));
    });
    return {
      getOutline: () => outlineDoc,
      setOutlineItems: (items: Array<Record<string, any>>) => {
        outlineDoc = { ...outlineDoc, items: [...items], _rev: `${sequence + 1}-outline` };
        sequence += 1;
      },
      isDeleted: () => deletedIds.has(bibleDoc._id),
    };
  };

  const initializeBibleCleanupState = (
    store: any,
    itemListSlice: any,
    itemListsSlice: any,
    allDocsSlice: any,
    bibleDoc: Record<string, any>,
  ) => {
    store.dispatch(allDocsSlice.actions.hydrateItemCache([bibleDoc]));
    store.dispatch(
      itemListsSlice.actions.initiateItemLists([
        { _id: "outline-a", name: "Sunday" },
      ]),
    );
    store.dispatch(itemListSlice.actions.initiateItemList([]));
  };

  const flushBibleCleanup = async () => {
    for (let attempt = 0; attempt < 40; attempt += 1) await Promise.resolve();
  };

  it("persists the post-debounce outline list onto the latest document rev", async () => {
    jest.useFakeTimers();
    const { store, itemListSlice, itemListsSlice, db, postMessage } =
      loadStoreWithItemListPersistence();
    db.get.mockResolvedValue({
      _id: "outline-a",
      _rev: "5-newer",
      items: [
        createServiceItem({ name: "Current", _id: "song-1", listId: "l1" }),
      ],
      overlays: ["overlay-1"],
    });

    hydrateOutline(store, itemListSlice, itemListsSlice);
    store.dispatch(
      itemListSlice.actions.updateItemList([
        createServiceItem({ name: "Current", _id: "song-1", listId: "l1" }),
        createServiceItem({ name: "Added", _id: "song-2", listId: "l2" }),
      ]),
    );

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.put).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: "outline-a",
        _rev: "5-newer",
        overlays: ["overlay-1"],
        items: expect.arrayContaining([
          expect.objectContaining({ name: "Added" }),
        ]),
      }),
    );
    expect(postMessage).toHaveBeenCalled();
    expect(store.getState().undoable.present.itemList.hasPendingUpdate).toBe(
      false,
    );
  });

  it("cleans Bible items only after a successful outline save and while sync is idle", async () => {
    jest.useFakeTimers();
    const {
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      activeControllerPresence,
      db,
    } =
      loadStoreWithItemListPersistence();
    const presence = activeControllerPresence.beginActiveControllerPresence(
      activeControllerPresence.getControllerPresenceScope(
        "church-test",
        "outline-persistence-test-db",
      ),
    );
    presence.publish(["host-123"]);
    expect(
      activeControllerPresence.isOnlyActiveController(
        activeControllerPresence.getControllerPresenceScope(
          "church-test",
          "outline-persistence-test-db",
        ),
        "host-123",
      ),
    ).toBe(true);
    const bibleDoc = createServiceItem({
      name: "Genesis 1",
      _id: "bible-1",
      _rev: "1-bible",
      listId: "bible-link",
      type: "bible",
      createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      updatedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    });
    const registry = {
      _id: "ItemLists",
      _rev: "1-registry",
      itemLists: [{ _id: "outline-a", name: "Sunday" }],
    };
    let sequence = 1;
    let savedOutline: Record<string, any> = {
      _id: "outline-a",
      _rev: "1-outline",
      items: [bibleDoc],
      overlays: [],
    };
    db.get.mockImplementation(async (id: string) =>
      id === "ItemLists" ? { ...registry } : { ...savedOutline },
    );
    db.put.mockImplementation(async (doc: Record<string, any>) => {
      sequence += 1;
      savedOutline = { ...doc, _rev: "2-outline" };
      return { ok: true, rev: "2-outline" };
    });
    db.allDocs.mockImplementation(async ({ keys }: { keys: string[] }) => ({
      rows: keys.map((key) => key === "outline-a"
        ? { id: key, doc: { ...savedOutline } }
        : { id: key, doc: { ...bibleDoc } }),
      update_seq: sequence,
    }));
    db.info.mockImplementation(async () => ({ update_seq: sequence }));
    db.bulkDocs.mockImplementation(async (docs: Array<{ _id: string }>) => {
      sequence += 1;
      return docs.map((doc) => ({ id: doc._id, ok: true }));
    });

    store.dispatch(allDocsSlice.actions.hydrateItemCache([bibleDoc]));
    store.dispatch(
      itemListsSlice.actions.initiateItemLists([
        { _id: "outline-a", name: "Sunday" },
      ]),
    );
    store.dispatch(itemListSlice.actions.initiateItemList([bibleDoc]));
    expect(store.getState().undoable.present.itemList.list[0].type).toBe("bible");
    store.dispatch(itemListSlice.actions.updateItemList([]));

    await jest.advanceTimersByTimeAsync(1500);
    await flushBibleCleanup();

    expect(savedOutline.items).toEqual([]);
    expect(db.bulkDocs).toHaveBeenCalledWith([
      { _id: "bible-1", _rev: expect.any(String), _deleted: true },
    ]);
  });

  it("defers cleanup while another Controller is active and retries when it leaves", async () => {
    jest.useFakeTimers();
    const {
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      activeControllerPresence,
      db,
    } = loadStoreWithItemListPersistence();
    const presence = activeControllerPresence.beginActiveControllerPresence(
      activeControllerPresence.getControllerPresenceScope(
        "church-test",
        db.name,
      ),
    );
    presence.publish(["host-123", "host-456"]);
    const oldDate = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const bibleDoc = {
      _id: "bible-other-controller",
      _rev: "1-bible",
      type: "bible",
      name: "Genesis 1",
      createdAt: oldDate,
      updatedAt: oldDate,
    };
    const inventory = configureBibleCleanupDatabase(db, bibleDoc);
    initializeBibleCleanupState(
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      bibleDoc,
    );

    await jest.advanceTimersByTimeAsync(1501);
    await flushBibleCleanup();

    expect(db.allDocs).not.toHaveBeenCalled();
    expect(db.bulkDocs).not.toHaveBeenCalled();
    presence.publish(["host-123"]);
    await flushBibleCleanup();
    expect(inventory.isDeleted()).toBe(true);
    expect(db.bulkDocs).toHaveBeenCalledTimes(1);
    presence.release();
  });

  it("defers Bible cleanup when Service Plan synchronization is active", async () => {
    jest.useFakeTimers();
    const {
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      servicePlanningImportSlice,
      db,
    } = loadStoreWithItemListPersistence();
    const bibleDoc = createServiceItem({
      name: "Genesis 1",
      _id: "bible-active-sync",
      listId: "bible-link",
      type: "bible",
    });
    db.get.mockResolvedValue({
      _id: "outline-a",
      _rev: "1-outline",
      items: [bibleDoc],
      overlays: [],
    });
    store.dispatch(allDocsSlice.actions.hydrateItemCache([bibleDoc]));
    store.dispatch(
      itemListsSlice.actions.initiateItemLists([
        { _id: "outline-a", name: "Sunday" },
      ]),
    );
    store.dispatch(itemListSlice.actions.initiateItemList([bibleDoc]));
    store.dispatch(
      servicePlanningImportSlice.actions.startServicePlanningSync({ mode: "outline" }),
    );
    store.dispatch(itemListSlice.actions.updateItemList([]));

    await jest.advanceTimersByTimeAsync(1500);
    for (let attempt = 0; attempt < 30; attempt += 1) await Promise.resolve();

    expect(db.put).toHaveBeenCalledTimes(1);
    expect(db.allDocs).not.toHaveBeenCalled();
    expect(db.bulkDocs).not.toHaveBeenCalled();
  });

  it("reconciles previously orphaned Bible documents once after initial replication and cache hydration", async () => {
    jest.useFakeTimers();
    const {
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      activeControllerPresence,
      db,
    } = loadStoreWithItemListPersistence();
    const presence = activeControllerPresence.beginActiveControllerPresence(
      activeControllerPresence.getControllerPresenceScope(
        "church-test",
        db.name,
      ),
    );
    presence.publish(["host-123"]);
    const oldDate = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const bibleDoc = {
      _id: "previously-orphaned-bible",
      _rev: "1-bible",
      type: "bible",
      name: "Genesis 1",
      createdAt: oldDate,
      updatedAt: oldDate,
    };
    const inventory = configureBibleCleanupDatabase(db, bibleDoc);
    initializeBibleCleanupState(
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      bibleDoc,
    );

    await flushBibleCleanup();
    await jest.advanceTimersByTimeAsync(1500);
    await flushBibleCleanup();
    expect(inventory.isDeleted()).toBe(true);
    expect(db.bulkDocs).toHaveBeenCalledTimes(1);

    presence.publish(["host-123"]);
    presence.publish(["host-123"]);
    await flushBibleCleanup();
    expect(db.allDocs).toHaveBeenCalledTimes(1);
    expect(db.bulkDocs).toHaveBeenCalledTimes(1);
    presence.release();
  });

  it("waits for successful initial replication before reconciliation", async () => {
    jest.useFakeTimers();
    const {
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      activeControllerPresence,
      contentDatabaseSession,
      db,
    } = loadStoreWithItemListPersistence({ initialReplicationComplete: false });
    const presence = activeControllerPresence.beginActiveControllerPresence(
      activeControllerPresence.getControllerPresenceScope("church-test", db.name),
    );
    presence.publish(["host-123"]);
    const oldDate = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const bibleDoc = {
      _id: "initial-sync-gated-bible",
      _rev: "1-bible",
      type: "bible",
      name: "Genesis 1",
      createdAt: oldDate,
      updatedAt: oldDate,
    };
    const inventory = configureBibleCleanupDatabase(db, bibleDoc);
    initializeBibleCleanupState(
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      bibleDoc,
    );
    await flushBibleCleanup();
    await jest.advanceTimersByTimeAsync(5000);
    await flushBibleCleanup();
    expect(db.allDocs).not.toHaveBeenCalled();
    expect(inventory.isDeleted()).toBe(false);

    contentDatabaseSession.markInitialReplicationComplete();
    await flushBibleCleanup();
    await jest.advanceTimersByTimeAsync(1500);
    await flushBibleCleanup();
    expect(inventory.isDeleted()).toBe(true);
    expect(db.bulkDocs).toHaveBeenCalledTimes(1);
    presence.release();
  });

  it("defers reconciliation while Controller presence is unknown", async () => {
    jest.useFakeTimers();
    const { store, itemListSlice, itemListsSlice, allDocsSlice, db } =
      loadStoreWithItemListPersistence();
    const oldDate = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const bibleDoc = {
      _id: "presence-unknown-bible",
      _rev: "1-bible",
      type: "bible",
      name: "Genesis 1",
      createdAt: oldDate,
      updatedAt: oldDate,
    };
    configureBibleCleanupDatabase(db, bibleDoc);
    initializeBibleCleanupState(
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      bibleDoc,
    );

    await flushBibleCleanup();
    await jest.advanceTimersByTimeAsync(1500);
    await flushBibleCleanup();
    expect(db.allDocs).not.toHaveBeenCalled();
    expect(db.bulkDocs).not.toHaveBeenCalled();
  });

  it("retries a temporary Bible-creation activity without another outline edit", async () => {
    jest.useFakeTimers();
    const {
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      activeControllerPresence,
      contentReplicationActivity,
      db,
    } = loadStoreWithItemListPersistence();
    const presence = activeControllerPresence.beginActiveControllerPresence(
      activeControllerPresence.getControllerPresenceScope("church-test", db.name),
    );
    presence.publish(["host-123"]);
    const oldDate = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const bibleDoc = {
      _id: "deferred-bible-cleanup",
      _rev: "1-bible",
      type: "bible",
      name: "Genesis 1",
      createdAt: oldDate,
      updatedAt: oldDate,
    };
    const inventory = configureBibleCleanupDatabase(db, bibleDoc);
    const endActivity = contentReplicationActivity.trackBibleDocumentActivity(db.name);
    initializeBibleCleanupState(
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      bibleDoc,
    );

    await flushBibleCleanup();
    await jest.advanceTimersByTimeAsync(1501);
    await flushBibleCleanup();
    expect(db.allDocs).not.toHaveBeenCalled();
    expect(db.bulkDocs).not.toHaveBeenCalled();

    endActivity();
    await flushBibleCleanup();
    expect(inventory.isDeleted()).toBe(true);
    expect(db.bulkDocs).toHaveBeenCalledTimes(1);
    expect(store.getState().undoable.present.itemList.list).toEqual([]);
    presence.release();
  });

  it("retries a recent orphan after its grace period without an outline edit", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-10-29T12:00:00.000Z"));
    const {
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      activeControllerPresence,
      db,
    } = loadStoreWithItemListPersistence();
    const presence = activeControllerPresence.beginActiveControllerPresence(
      activeControllerPresence.getControllerPresenceScope("church-test", db.name),
    );
    presence.publish(["host-123"]);
    const recentDate = new Date(Date.now() - 60 * 60 * 1000 + 3000).toISOString();
    const bibleDoc = {
      _id: "recent-bible-cleanup",
      _rev: "1-bible",
      type: "bible",
      name: "Genesis 1",
      createdAt: recentDate,
      updatedAt: recentDate,
    };
    const inventory = configureBibleCleanupDatabase(db, bibleDoc);
    initializeBibleCleanupState(
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      bibleDoc,
    );

    await flushBibleCleanup();
    await jest.advanceTimersByTimeAsync(1500);
    await flushBibleCleanup();
    expect(inventory.isDeleted()).toBe(false);
    expect(db.allDocs).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(1501);
    await flushBibleCleanup();
    expect(inventory.isDeleted()).toBe(true);
    expect(db.allDocs).toHaveBeenCalledTimes(2);
    expect(db.bulkDocs).toHaveBeenCalledTimes(1);
    presence.release();
  });

  it("cancels a recent-orphan timer when its database session ends", async () => {
    jest.useFakeTimers();
    const {
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      activeControllerPresence,
      contentDatabaseSession,
      db,
    } = loadStoreWithItemListPersistence();
    const presence = activeControllerPresence.beginActiveControllerPresence(
      activeControllerPresence.getControllerPresenceScope("church-test", db.name),
    );
    presence.publish(["host-123"]);
    const recentDate = new Date(Date.now() - 60 * 60 * 1000 + 3000).toISOString();
    const bibleDoc = {
      _id: "session-owned-recent-bible",
      _rev: "1-bible",
      type: "bible",
      name: "Genesis 1",
      createdAt: recentDate,
      updatedAt: recentDate,
    };
    const inventory = configureBibleCleanupDatabase(db, bibleDoc);
    initializeBibleCleanupState(
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      bibleDoc,
    );
    await flushBibleCleanup();
    await jest.advanceTimersByTimeAsync(1500);
    await flushBibleCleanup();
    expect(db.allDocs).toHaveBeenCalledTimes(1);

    contentDatabaseSession.release();
    await flushBibleCleanup();
    await jest.advanceTimersByTimeAsync(5000);
    await flushBibleCleanup();
    expect(db.allDocs).toHaveBeenCalledTimes(1);
    expect(inventory.isDeleted()).toBe(false);
    presence.release();
  });

  it("preserves a newly created Bible document until its outline reference is saved", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-10-29T12:00:00.000Z"));
    const {
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      activeControllerPresence,
      contentReplicationActivity,
      db,
    } = loadStoreWithItemListPersistence();
    const presence = activeControllerPresence.beginActiveControllerPresence(
      activeControllerPresence.getControllerPresenceScope("church-test", db.name),
    );
    presence.publish(["host-123"]);
    const bibleDoc = {
      _id: "newly-created-bible",
      _rev: "1-bible",
      type: "bible",
      name: "Genesis 1",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const inventory = configureBibleCleanupDatabase(db, bibleDoc);
    const endCreation = contentReplicationActivity.trackBibleDocumentActivity(db.name);
    initializeBibleCleanupState(
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      bibleDoc,
    );
    await flushBibleCleanup();
    await jest.advanceTimersByTimeAsync(1501);
    await flushBibleCleanup();
    expect(db.allDocs).not.toHaveBeenCalled();

    endCreation();
    await flushBibleCleanup();
    expect(inventory.isDeleted()).toBe(false);
    expect(db.bulkDocs).not.toHaveBeenCalled();

    inventory.setOutlineItems([{ _id: bibleDoc._id, type: "bible" }]);
    await jest.advanceTimersByTimeAsync(30 * 60 * 1000);
    presence.publish(["host-123"]);
    await jest.advanceTimersByTimeAsync(10 * 60 * 1000);
    presence.publish(["host-123"]);
    await jest.advanceTimersByTimeAsync(10 * 60 * 1000);
    presence.publish(["host-123"]);
    await jest.advanceTimersByTimeAsync(10 * 60 * 1000 + 5_000);
    await flushBibleCleanup();
    expect(inventory.isDeleted()).toBe(false);
    expect(db.bulkDocs).not.toHaveBeenCalled();
    presence.release();
  });

  it("invalidates cleanup when the database session changes during inventory verification", async () => {
    jest.useFakeTimers();
    const {
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      activeControllerPresence,
      contentDatabaseSession,
      db,
    } = loadStoreWithItemListPersistence();
    const presence = activeControllerPresence.beginActiveControllerPresence(
      activeControllerPresence.getControllerPresenceScope("church-test", db.name),
    );
    presence.publish(["host-123"]);
    const oldDate = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const bibleDoc = {
      _id: "session-switch-during-cleanup",
      _rev: "1-bible",
      type: "bible",
      name: "Genesis 1",
      createdAt: oldDate,
      updatedAt: oldDate,
    };
    configureBibleCleanupDatabase(db, bibleDoc);
    db.info.mockImplementationOnce(async () => {
      contentDatabaseSession.release();
      return { update_seq: 1 };
    });
    initializeBibleCleanupState(
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      bibleDoc,
    );

    await flushBibleCleanup();
    await jest.advanceTimersByTimeAsync(1500);
    await flushBibleCleanup();
    expect(db.bulkDocs).not.toHaveBeenCalled();
    presence.release();
  });

  it.each(["items", "overlays"])("serializes superseded %s saves and acknowledges only the latest persisted draft", async (field) => {
    jest.useFakeTimers();
    const { store, itemListSlice, itemListsSlice, overlaysSlice, db, postMessage } = loadStoreWithItemListPersistence();
    hydrateOutline(store, itemListSlice, itemListsSlice);
    store.dispatch(overlaysSlice.actions.initiateOverlayList([{ id: "base", name: "Base" }]));
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    let doc: Record<string, any> = { _id: "outline-a", _rev: "1-base", items: [], overlays: [] };
    db.get.mockImplementation(async () => ({ ...doc }));
    db.put.mockImplementation(async (next: Record<string, any>) => {
      const name = field === "items" ? next.items[0].name : next.overlays[0];
      if (name === "A") { entered(); await gate; }
      if (doc._rev !== next._rev) throw Object.assign(new Error("conflict"), { status: 409 });
      doc = { ...next, _rev: `${Number(doc._rev[0]) + 1}-saved` };
      return { rev: doc._rev };
    });
    const edit = (name: string) => field === "items"
      ? store.dispatch(itemListSlice.actions.updateItemList([createServiceItem({ _id: name, name, listId: name })]))
      : store.dispatch(overlaysSlice.actions.updateOverlayList([{ id: name, name }]));
    edit("A");
    await jest.advanceTimersByTimeAsync(1500);
    await started;
    edit("B");
    await jest.advanceTimersByTimeAsync(1500);
    expect(store.getState().undoable.present[field === "items" ? "itemList" : "overlays"].hasPendingUpdate).toBe(true);
    expect(postMessage).not.toHaveBeenCalled();
    release();
    await jest.advanceTimersByTimeAsync(0);
    await flushListenerEffects();
    expect(field === "items" ? doc.items[0].name : doc.overlays[0]).toBe("B");
    expect(store.getState().undoable.present[field === "items" ? "itemList" : "overlays"].hasPendingUpdate).toBe(false);
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage.mock.calls[0][0].data.docs[field][0]).toEqual(field === "items" ? expect.objectContaining({ name: "B" }) : "B");
  });

  it("finishes an outgoing outline save even when another outline starts saving", async () => {
    jest.useFakeTimers();
    const { store, itemListSlice, itemListsSlice, db } = loadStoreWithItemListPersistence();
    store.dispatch(itemListsSlice.actions.initiateItemLists([{ _id: "outline-a", name: "A" }, { _id: "outline-b", name: "B" }]));
    store.dispatch(itemListSlice.actions.initiateItemList([]));
    const docs = new Map<string, Record<string, any>>([
      ["outline-a", { _id: "outline-a", _rev: "1-a", items: [], overlays: [] }],
      ["outline-b", { _id: "outline-b", _rev: "1-b", items: [], overlays: [] }],
    ]);
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    db.get.mockImplementation(async (id: string) => ({ ...docs.get(id) }));
    db.put.mockImplementation(async (doc: Record<string, any>) => {
      if (doc._id === "outline-a") { entered(); await gate; }
      docs.set(doc._id, { ...doc, _rev: "2-saved" });
      return { rev: "2-saved" };
    });
    store.dispatch(itemListSlice.actions.updateItemList([createServiceItem({ name: "Outgoing edit" })]));
    store.dispatch(itemListsSlice.actions.selectItemList("outline-b"));
    await started;
    store.dispatch(itemListSlice.actions.initiateItemList([]));
    store.dispatch(itemListSlice.actions.updateItemList([createServiceItem({ name: "New outline edit" })]));
    await jest.advanceTimersByTimeAsync(1500);
    expect(docs.get("outline-b")?.items[0].name).toBe("New outline edit");
    release();
    await jest.advanceTimersByTimeAsync(0);
    expect(docs.get("outline-a")?.items[0].name).toBe("Outgoing edit");
    expect(store.getState().undoable.present.itemList.list[0].name).toBe("New outline edit");
  });

  it("keeps same-ID database saves, acknowledgments and broadcasts with their original owner", async () => {
    jest.useFakeTimers();
    const { store, itemListSlice, itemListsSlice, db, switchDatabase, postMessage } = loadStoreWithItemListPersistence();
    hydrateOutline(store, itemListSlice, itemListsSlice);
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    db.get.mockResolvedValue({ _id: "outline-a", _rev: "1-a", items: [], overlays: [] });
    db.put.mockImplementation(async () => { entered(); await gate; return { rev: "2-a" }; });
    store.dispatch(itemListSlice.actions.updateItemList([createServiceItem({ name: "Church A edit" })]));
    await jest.advanceTimersByTimeAsync(1500);
    await started;
    const publishB = jest.fn();
    const dbB = { ...db, name: "church-b", get: jest.fn().mockResolvedValue({ _id: "outline-a", _rev: "1-b", items: [], overlays: [] }), put: jest.fn().mockResolvedValue({ rev: "2-b" }) };
    switchDatabase(dbB, publishB);
    hydrateOutline(store, itemListSlice, itemListsSlice);
    store.dispatch(itemListSlice.actions.updateItemList([createServiceItem({ name: "Church B edit" })]));
    // A finishes while B is still pending. It must not acknowledge or publish B.
    release();
    await jest.advanceTimersByTimeAsync(0);
    expect(store.getState().undoable.present.itemList.hasPendingUpdate).toBe(true);
    expect(postMessage).not.toHaveBeenCalled();
    expect(publishB).not.toHaveBeenCalled();
    expect(dbB.put).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1500);
    expect(dbB.put).toHaveBeenCalledWith(expect.objectContaining({ items: [expect.objectContaining({ name: "Church B edit" })] }));
    expect(store.getState().undoable.present.itemList.hasPendingUpdate).toBe(false);
    expect(publishB).toHaveBeenCalledTimes(1);
  });

  it("retries after an overlay-order write wins a shared-document revision conflict", async () => {
    jest.useFakeTimers();
    const { store, itemListSlice, itemListsSlice, db } =
      loadStoreWithItemListPersistence();
    let currentDoc: Record<string, any> = {
      _id: "outline-a",
      _rev: "1-base",
      items: [
        createServiceItem({ name: "Current", _id: "song-1", listId: "l1" }),
      ],
      overlays: ["overlay-1"],
    };
    db.get.mockImplementation(async () => ({ ...currentDoc }));
    db.put.mockImplementationOnce(async () => {
      currentDoc = {
        ...currentDoc,
        _rev: "2-overlay-order",
        overlays: ["overlay-2", "overlay-1"],
      };
      throw Object.assign(new Error("conflict"), { status: 409 });
    });
    db.put.mockImplementationOnce(async (document: Record<string, any>) => {
      currentDoc = { ...document, _rev: "3-outline" };
      return { ok: true, rev: "3-outline" };
    });

    hydrateOutline(store, itemListSlice, itemListsSlice);
    store.dispatch(
      itemListSlice.actions.updateItemList([
        createServiceItem({ name: "Current", _id: "song-1", listId: "l1" }),
        createServiceItem({ name: "Added", _id: "song-2", listId: "l2" }),
      ]),
    );

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.get).toHaveBeenCalledTimes(2);
    expect(db.put).toHaveBeenCalledTimes(2);
    expect(currentDoc).toEqual(
      expect.objectContaining({
        _rev: "3-outline",
        overlays: ["overlay-2", "overlay-1"],
        items: expect.arrayContaining([expect.objectContaining({ name: "Added" })]),
      }),
    );
    expect(store.getState().undoable.present.itemList.hasPendingUpdate).toBe(
      false,
    );
  });

  it("keeps outline and overlay-order edits when their saves overlap", async () => {
    jest.useFakeTimers();
    const { store, itemListSlice, itemListsSlice, overlaysSlice, db } =
      loadStoreWithItemListPersistence();
    let currentDoc: Record<string, any> = {
      _id: "outline-a",
      _rev: "1-base",
      items: [
        createServiceItem({ name: "Current", _id: "song-1", listId: "l1" }),
      ],
      overlays: ["overlay-1", "overlay-2"],
    };
    db.get.mockImplementation(async () => ({ ...currentDoc }));
    db.put.mockImplementation(async (document: Record<string, any>) => {
      if (document._rev !== currentDoc._rev) {
        throw Object.assign(new Error("conflict"), { status: 409 });
      }
      const revision = `${Number(currentDoc._rev[0]) + 1}-saved`;
      currentDoc = { ...document, _rev: revision };
      return { ok: true, rev: revision };
    });

    hydrateOutline(store, itemListSlice, itemListsSlice);
    store.dispatch(
      overlaysSlice.actions.initiateOverlayList([
        { id: "overlay-1", name: "First" },
        { id: "overlay-2", name: "Second" },
      ]),
    );
    store.dispatch(
      itemListSlice.actions.updateItemList([
        createServiceItem({ name: "Current", _id: "song-1", listId: "l1" }),
        createServiceItem({ name: "Added", _id: "song-2", listId: "l2" }),
      ]),
    );
    store.dispatch(
      overlaysSlice.actions.updateOverlayList([
        { id: "overlay-2", name: "Second" },
        { id: "overlay-1", name: "First" },
      ]),
    );

    await jest.advanceTimersByTimeAsync(1500);
    for (let attempt = 0; attempt < 20; attempt += 1) await Promise.resolve();
    await flushListenerEffects();

    expect(currentDoc.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "Added" })]),
    );
    expect(currentDoc.overlays).toEqual(["overlay-2", "overlay-1"]);
    expect(store.getState().undoable.present.itemList.hasPendingUpdate).toBe(
      false,
    );
    expect(store.getState().undoable.present.overlays.hasPendingUpdate).toBe(
      false,
    );
  });

  it("persists pending fields to the outgoing outline before switching selection", async () => {
    jest.useFakeTimers();
    const { store, itemListSlice, itemListsSlice, overlaysSlice, db } =
      loadStoreWithItemListPersistence();
    const currentDoc: Record<string, any> = {
      _id: "outline-a",
      _rev: "1-base",
      items: [],
      overlays: ["overlay-1", "overlay-2"],
    };
    const docs = new Map<string, Record<string, any>>([
      ["outline-a", currentDoc],
      ["itemLists", {
        _id: "itemLists",
        _rev: "1-lists",
        itemLists: [
          { _id: "outline-a", name: "Sunday" },
          { _id: "outline-b", name: "Wednesday" },
        ],
        activeList: { _id: "outline-a", name: "Sunday" },
      }],
    ]);
    db.get.mockImplementation(async (id: string) => {
      const document = docs.get(id);
      if (!document) throw Object.assign(new Error("missing"), { status: 404 });
      return { ...document };
    });
    db.put.mockImplementation(async (document: Record<string, any>) => {
      const current = docs.get(String(document._id));
      if (!current || current._rev !== document._rev) {
        throw Object.assign(new Error("conflict"), { status: 409 });
      }
      const revision = `${Number(current._rev[0]) + 1}-saved`;
      docs.set(String(document._id), { ...document, _rev: revision });
      return { ok: true, rev: revision };
    });

    store.dispatch(
      itemListsSlice.actions.initiateItemLists([
        { _id: "outline-a", name: "Sunday" },
        { _id: "outline-b", name: "Wednesday" },
      ]),
    );
    store.dispatch(
      itemListSlice.actions.initiateItemList([
        createServiceItem({ name: "Before", _id: "song-1", listId: "l1" }),
      ]),
    );
    store.dispatch(
      overlaysSlice.actions.initiateOverlayList([
        { id: "overlay-1", name: "First" },
        { id: "overlay-2", name: "Second" },
      ]),
    );
    store.dispatch(
      itemListSlice.actions.updateItemList([
        createServiceItem({ name: "After", _id: "song-2", listId: "l2" }),
      ]),
    );
    store.dispatch(
      overlaysSlice.actions.updateOverlayList([
        { id: "overlay-2", name: "Second" },
        { id: "overlay-1", name: "First" },
      ]),
    );
    store.dispatch(itemListsSlice.actions.selectItemList("outline-b"));

    for (let attempt = 0; attempt < 50; attempt += 1) await Promise.resolve();
    const savedOutline = docs.get("outline-a");
    expect(savedOutline?.items).toEqual([
      expect.objectContaining({ name: "After" }),
    ]);
    expect(savedOutline?.overlays).toEqual(["overlay-2", "overlay-1"]);
    expect(store.getState().undoable.present.itemLists.selectedList?._id).toBe(
      "outline-b",
    );
    expect(store.getState().undoable.present.itemList.hasPendingUpdate).toBe(
      false,
    );
    expect(store.getState().undoable.present.overlays.hasPendingUpdate).toBe(
      false,
    );
  });

  it.each([false, true])("protects outgoing Bible references until saved, including retained failed drafts (save fails: %s)", async (saveFails) => {
    jest.useFakeTimers();
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    const {
      store,
      itemListSlice,
      itemListsSlice,
      allDocsSlice,
      activeControllerPresence,
      db,
    } = loadStoreWithItemListPersistence();
    const presence = activeControllerPresence.beginActiveControllerPresence(
      activeControllerPresence.getControllerPresenceScope(
        "church-test",
        db.name,
      ),
    );
    presence.publish(["host-123"]);

    const oldDate = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const bibleDoc = {
      _id: "bible-outgoing-save",
      _rev: "1-bible",
      type: "bible",
      name: "Genesis 1",
      createdAt: oldDate,
      updatedAt: oldDate,
    };
    const bibleReference = createServiceItem({
      _id: bibleDoc._id,
      name: bibleDoc.name,
      type: "bible",
      listId: "bible-link",
      createdAt: oldDate,
      updatedAt: oldDate,
    });
    let sequence = 1;
    let outlineA: Record<string, any> = {
      _id: "outline-a",
      _rev: "1-outline-a",
      items: [],
      overlays: [],
    };
    const outlineB = {
      _id: "outline-b",
      _rev: "1-outline-b",
      items: [],
      overlays: [],
    };
    let registry: Record<string, any> = {
      _id: "ItemLists",
      _rev: "1-registry",
      itemLists: [
        { _id: "outline-a", name: "Sunday" },
        { _id: "outline-b", name: "Wednesday" },
      ],
      activeList: { _id: "outline-a", name: "Sunday" },
    };
    let signalOutgoingSaveStarted!: () => void;
    const outgoingSaveStarted = new Promise<void>((resolve) => {
      signalOutgoingSaveStarted = resolve;
    });
    let finishOutgoingSave!: () => void;
    const outgoingSaveGate = new Promise<void>((resolve) => {
      finishOutgoingSave = resolve;
    });

    db.get.mockImplementation(async (id: string) => {
      if (id === "ItemLists") return { ...registry };
      if (id === "outline-a") return { ...outlineA };
      if (id === "outline-b") return { ...outlineB };
      throw Object.assign(new Error("missing"), { status: 404 });
    });
    db.put.mockImplementation(async (document: Record<string, any>) => {
      if (document._id === "outline-a") {
        signalOutgoingSaveStarted();
        await outgoingSaveGate;
        if (saveFails) throw new Error("outline save failed");
        sequence += 1;
        outlineA = { ...document, _rev: `${sequence}-outline-a` };
        return { ok: true, rev: outlineA._rev };
      }
      sequence += 1;
      registry = { ...document, _rev: `${sequence}-registry` };
      return { ok: true, rev: registry._rev };
    });
    db.allDocs.mockImplementation(async ({ keys }: { keys: string[] }) => ({
      rows: keys.map((key) => {
        if (key === "outline-a") return { id: key, doc: { ...outlineA } };
        if (key === "outline-b") return { id: key, doc: { ...outlineB } };
        if (key === bibleDoc._id) return { id: key, doc: { ...bibleDoc } };
        return { key, error: "not_found" };
      }),
      update_seq: sequence,
    }));
    db.info.mockImplementation(async () => ({ update_seq: sequence }));
    db.bulkDocs.mockResolvedValue([]);

    store.dispatch(allDocsSlice.actions.hydrateItemCache([bibleDoc]));
    store.dispatch(itemListsSlice.actions.initiateItemLists(registry.itemLists));
    store.dispatch(itemListSlice.actions.initiateItemList([]));
    store.dispatch(itemListSlice.actions.updateItemList([bibleReference]));
    store.dispatch(itemListsSlice.actions.selectItemList("outline-b"));
    store.dispatch(itemListSlice.actions.initiateItemList([]));
    await outgoingSaveStarted;
    await flushListenerEffects();

    expect(store.getState().undoable.present.itemLists.selectedList?._id).toBe(
      "outline-b",
    );
    expect(store.getState().undoable.present.itemList.hasPendingUpdate).toBe(
      false,
    );

    await jest.advanceTimersByTimeAsync(1500);
    await flushBibleCleanup();
    expect(db.allDocs).not.toHaveBeenCalled();
    expect(db.bulkDocs).not.toHaveBeenCalled();

    finishOutgoingSave();
    await flushBibleCleanup();
    expect(outlineA.items).toEqual(saveFails ? [] : [expect.objectContaining({ _id: bibleDoc._id })]);
    expect(db.allDocs).toHaveBeenCalledTimes(saveFails ? 0 : 1);
    expect(db.bulkDocs).not.toHaveBeenCalled();

    presence.release();
    log.mockRestore();
    jest.useRealTimers();
  });

  it("keeps both pending flags when shared-outline writes fail", async () => {
    jest.useFakeTimers();
    const { store, itemListSlice, itemListsSlice, overlaysSlice, db } =
      loadStoreWithItemListPersistence();
    db.get.mockResolvedValue({
      _id: "outline-a",
      _rev: "1-base",
      items: [],
      overlays: ["overlay-1", "overlay-2"],
    });
    db.put.mockRejectedValue(new Error("offline"));
    const logError = jest.spyOn(console, "error").mockImplementation(() => undefined);

    hydrateOutline(store, itemListSlice, itemListsSlice);
    store.dispatch(
      overlaysSlice.actions.initiateOverlayList([
        { id: "overlay-1", name: "First" },
        { id: "overlay-2", name: "Second" },
      ]),
    );
    store.dispatch(
      itemListSlice.actions.updateItemList([
        createServiceItem({ name: "Added", _id: "song-2", listId: "l2" }),
      ]),
    );
    store.dispatch(
      overlaysSlice.actions.updateOverlayList([
        { id: "overlay-2", name: "Second" },
        { id: "overlay-1", name: "First" },
      ]),
    );

    await jest.advanceTimersByTimeAsync(1500);
    for (let attempt = 0; attempt < 20; attempt += 1) await Promise.resolve();

    expect(store.getState().undoable.present.itemList.hasPendingUpdate).toBe(
      true,
    );
    expect(store.getState().undoable.present.overlays.hasPendingUpdate).toBe(
      true,
    );
    logError.mockRestore();
  });

  it("preserves both drafts and pauses autosave after conflicting remote content arrives during debounce", async () => {
    jest.useFakeTimers();
    const { store, itemListSlice, itemListsSlice, db } =
      loadStoreWithItemListPersistence();

    hydrateOutline(store, itemListSlice, itemListsSlice);
    store.dispatch(
      itemListSlice.actions.updateItemList([
        createServiceItem({ name: "Stale Local", _id: "old", listId: "lo" }),
      ]),
    );
    store.dispatch(
      itemListSlice.actions.updateItemListFromRemote([
        createServiceItem({
          name: "Remote Current",
          _id: "r1",
          listId: "lr",
        }),
      ]),
    );

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.put).not.toHaveBeenCalled();
    expect(store.getState().undoable.present.itemList.list[0].name).toBe(
      "Stale Local",
    );
    expect(store.getState().undoable.present.itemList.remoteConflicts["outline-a"]).toEqual(
      expect.objectContaining({
        localItems: [expect.objectContaining({ name: "Stale Local" })],
        remoteItems: [expect.objectContaining({ name: "Remote Current" })],
      }),
    );
  });

  it("merges a remote row edit into local work that is still in autosave debounce", async () => {
    jest.useFakeTimers();
    const { store, itemListSlice, itemListsSlice, db } =
      loadStoreWithItemListPersistence();
    const baseline = [
      createServiceItem({ name: "A", _id: "song-a", listId: "row-a" }),
      createServiceItem({ name: "B", _id: "song-b", listId: "row-b" }),
    ];
    const remote = [baseline[0], { ...baseline[1], name: "B remote" }];
    db.get.mockResolvedValue({
      _id: "outline-a",
      _rev: "2-remote",
      items: remote,
      overlays: [],
    });
    store.dispatch(
      itemListsSlice.actions.initiateItemLists([
        { _id: "outline-a", name: "Sunday" },
      ]),
    );
    store.dispatch(itemListSlice.actions.initiateItemList({
      outlineId: "outline-a",
      items: baseline,
    }));
    store.dispatch(itemListSlice.actions.updateItemList([
      { ...baseline[0], name: "A local" },
      baseline[1],
    ]));
    store.dispatch(itemListSlice.actions.updateItemListFromRemote({
      outlineId: "outline-a",
      items: remote,
    }));

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(store.getState().undoable.present.itemList.list).toEqual([
      expect.objectContaining({ listId: "row-a", name: "A local" }),
      expect.objectContaining({ listId: "row-b", name: "B remote" }),
    ]);
    expect(db.put).toHaveBeenCalledWith(expect.objectContaining({
      _id: "outline-a",
      items: expect.arrayContaining([
        expect.objectContaining({ name: "A local" }),
        expect.objectContaining({ name: "B remote" }),
      ]),
    }));
    expect(store.getState().undoable.present.itemList.hasPendingUpdate).toBe(false);
  });

  it("keeps merged remote rows when a newer local draft arrives before save acknowledgment", async () => {
    jest.useFakeTimers();
    const { store, itemListSlice, itemListsSlice, db } =
      loadStoreWithItemListPersistence();
    const baseline = [
      createServiceItem({ name: "A", _id: "song-a", listId: "row-a" }),
      createServiceItem({ name: "B", _id: "song-b", listId: "row-b" }),
    ];
    let currentDoc: Record<string, any> = {
      _id: "outline-a",
      _rev: "2-remote",
      items: [baseline[0], { ...baseline[1], name: "B remote" }],
      overlays: [],
    };
    let submittedDoc: Record<string, any> | undefined;
    let finishFirstPut!: (result: { ok: boolean; rev: string }) => void;
    db.get.mockImplementation(async () => ({ ...currentDoc }));
    db.put.mockImplementation(async (document: Record<string, any>) => {
      if (!submittedDoc) {
        submittedDoc = { ...document };
        return new Promise((resolve) => {
          finishFirstPut = resolve;
        });
      }
      currentDoc = { ...document, _rev: "4-newer-draft" };
      return { ok: true, rev: "4-newer-draft" };
    });

    store.dispatch(itemListsSlice.actions.initiateItemLists([
      { _id: "outline-a", name: "Sunday" },
    ]));
    store.dispatch(itemListSlice.actions.initiateItemList({
      outlineId: "outline-a",
      items: baseline,
    }));
    const submittedItems = [
      { ...baseline[0], name: "A saved" },
      baseline[1],
    ];
    store.dispatch(itemListSlice.actions.updateItemList(submittedItems));

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(submittedDoc?.items).toEqual([
      expect.objectContaining({ name: "A saved", listId: "row-a" }),
      expect.objectContaining({ name: "B remote", listId: "row-b" }),
    ]);

    store.dispatch(itemListSlice.actions.updateItemList([
      { ...submittedItems[0], name: "A newer draft" },
      baseline[1],
    ]));
    currentDoc = { ...submittedDoc!, _rev: "3-first-save" };
    finishFirstPut({ ok: true, rev: "3-first-save" });
    await flushListenerEffects();

    expect(store.getState().undoable.present.itemList.list).toEqual([
      expect.objectContaining({ name: "A newer draft", listId: "row-a" }),
      expect.objectContaining({ name: "B remote", listId: "row-b" }),
    ]);
    expect(store.getState().undoable.present.itemList.syncBaseline).toEqual(
      submittedDoc?.items,
    );
    expect(store.getState().undoable.present.itemList.hasPendingUpdate).toBe(true);

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(currentDoc.items).toEqual([
      expect.objectContaining({ name: "A newer draft", listId: "row-a" }),
      expect.objectContaining({ name: "B remote", listId: "row-b" }),
    ]);
    expect(store.getState().undoable.present.itemList.hasPendingUpdate).toBe(false);
  });

  it("still persists after selection changes during debounce", async () => {
    jest.useFakeTimers();
    const { store, itemListSlice, itemListsSlice, db } =
      loadStoreWithItemListPersistence();
    db.get.mockResolvedValue({
      _id: "outline-a",
      _rev: "1-base",
      items: [
        createServiceItem({ name: "Current", _id: "song-1", listId: "l1" }),
      ],
      overlays: [],
    });

    hydrateOutline(store, itemListSlice, itemListsSlice);
    store.dispatch(
      itemListSlice.actions.updateItemList([
        createServiceItem({ name: "Current", _id: "song-1", listId: "l1" }),
        createServiceItem({ name: "Added", _id: "song-2", listId: "l2" }),
      ]),
    );
    store.dispatch(itemListSlice.actions.setActiveItemInList("l2"));

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.put).toHaveBeenCalledWith(
      expect.objectContaining({
        items: expect.arrayContaining([
          expect.objectContaining({ name: "Added" }),
        ]),
      }),
    );
  });

  it("rebases a debounced local registry rename over independent replicated changes", async () => {
    jest.useFakeTimers();
    const { store, itemListsSlice, db, postMessage } =
      loadStoreWithItemListPersistence();
    let current: Record<string, any> = {
      _id: "ItemLists",
      _rev: "1-base",
      itemLists: [
        { _id: "outline-a", name: "A" },
        { _id: "outline-b", name: "B" },
      ],
      activeList: { _id: "outline-a", name: "A" },
      selectedIdByScope: { presentation: "outline-a", aux: "outline-b" },
    };
    db.get.mockImplementation(async (id: string) => {
      if (id !== "ItemLists") throw new Error(`Unexpected document ${id}`);
      return { ...current };
    });
    db.put.mockImplementation(async (document: Record<string, any>) => {
      if (document._rev !== current._rev) {
        throw Object.assign(new Error("conflict"), { status: 409 });
      }
      current = { ...document, _rev: "2-saved" };
      return { ok: true, rev: "2-saved" };
    });
    store.dispatch(itemListsSlice.actions.initiateItemLists({
      itemLists: current.itemLists,
    }));
    store.dispatch(itemListsSlice.actions.updateItemLists([
      { _id: "outline-a", name: "A local rename" },
      current.itemLists[1],
    ]));
    current = {
      ...current,
      _rev: "2-remote",
      itemLists: [
        current.itemLists[0],
        { _id: "outline-b", name: "B remote rename" },
        { _id: "outline-c", name: "Remote addition", controllerScope: "aux" },
      ],
      activeList: { _id: "outline-b", name: "B remote rename" },
      selectedIdByScope: {
        presentation: "outline-b",
        aux: "outline-c",
        anotherController: "outline-z",
      },
    };
    store.dispatch(itemListsSlice.actions.updateItemListsFromRemote({
      itemLists: current.itemLists,
      activeListId: current.activeList._id,
    }));

    expect(store.getState().undoable.present.itemLists.currentLists).toEqual([
      { _id: "outline-a", name: "A local rename" },
      { _id: "outline-b", name: "B remote rename" },
      { _id: "outline-c", name: "Remote addition", controllerScope: "aux" },
    ]);
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.get).toHaveBeenCalledWith("ItemLists");
    expect(db.put).toHaveBeenCalledTimes(1);
    expect(current.itemLists).toEqual([
      { _id: "outline-a", name: "A local rename" },
      { _id: "outline-b", name: "B remote rename" },
      { _id: "outline-c", name: "Remote addition", controllerScope: "aux" },
    ]);
    expect(current.selectedIdByScope).toEqual({ presentation: "outline-b", aux: "outline-c", anotherController: "outline-z" });
    expect(current.activeList._id).toBe("outline-b");
    expect(postMessage).toHaveBeenCalled();
  });

  it("keeps outline selection local and does not save selection-only changes", async () => {
    jest.useFakeTimers();
    const { store, itemListsSlice, db } =
      loadStoreWithItemListPersistence();
    const current = [{ _id: "outline-a", name: "A" }, { _id: "outline-b", name: "B" }];
    store.dispatch(itemListsSlice.actions.initiateItemLists([
      ...current,
    ]));
    store.dispatch(itemListsSlice.actions.selectItemList("outline-b"));

    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect(db.get).not.toHaveBeenCalled();
    expect(db.put).not.toHaveBeenCalled();
    expect(store.getState().undoable.present.itemLists.selectedList?._id).toBe("outline-b");
    expect(store.getState().undoable.present.itemLists.activeList?._id).toBe("outline-a");

    store.dispatch(itemListsSlice.actions.updateItemListsFromRemote({
      itemLists: current,
      activeListId: "outline-a",
    }));
    expect(store.getState().undoable.present.itemLists.selectedList?._id).toBe("outline-b");
    jest.useRealTimers();
  });
});

describe("selected overlay persistence races", () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { createOverlay } = require("../test/fixtures");

  it("keeps a newer edit and remote conflict when an older save finishes late", async () => {
    jest.useFakeTimers();
    const { store, overlaySlice, overlaysSlice, db } =
      loadStoreWithItemListPersistence();
    let persisted = {
      _id: "overlay-overlay-1",
      _rev: "1-base",
      docType: "overlay",
      ...createOverlay({ id: "overlay-1", name: "Original", duration: 7 }),
    };
    let finishFirstPut: (() => void) | undefined;
    db.get.mockImplementation(async (id: string) => {
      if (id !== persisted._id) throw new Error(`Unexpected document ${id}`);
      return { ...persisted };
    });
    db.put.mockImplementation((document: Record<string, any>) => {
      if (document.name === "First local edit") {
        persisted = { ...document, _rev: "2-first" };
        return new Promise((resolve) => {
          finishFirstPut = () => resolve({ ok: true, rev: "2-first" });
        }) as any;
      }
      persisted = { ...document, _rev: "3-newer" };
      return Promise.resolve({ ok: true, rev: "3-newer" }) as any;
    });

    const base = createOverlay({ id: "overlay-1", name: "Original", duration: 7 });
    store.dispatch(overlaysSlice.actions.initiateOverlayList([base]));
    store.dispatch(overlaySlice.actions.selectOverlay(base));
    store.dispatch(
      overlaySlice.actions.updateOverlay({ id: "overlay-1", name: "First local edit" }),
    );
    store.dispatch(
      overlaysSlice.actions.updateOverlayInList({ id: "overlay-1", name: "First local edit" }),
    );

    await jest.advanceTimersByTimeAsync(1500);
    for (let attempt = 0; attempt < 20; attempt += 1) await Promise.resolve();
    expect(db.put).toHaveBeenCalledTimes(1);

    store.dispatch(
      overlaySlice.actions.bufferRemoteOverlayUpdate(
        createOverlay({ id: "overlay-1", name: "Remote edit", duration: 7 }),
      ),
    );
    store.dispatch(
      overlaySlice.actions.updateOverlay({ id: "overlay-1", name: "Newer local edit" }),
    );
    store.dispatch(
      overlaysSlice.actions.updateOverlayInList({ id: "overlay-1", name: "Newer local edit" }),
    );

    await jest.advanceTimersByTimeAsync(1500);
    for (let attempt = 0; attempt < 40; attempt += 1) await Promise.resolve();
    expect(db.put).toHaveBeenCalledTimes(1);
    expect(persisted.name).toBe("First local edit");

    finishFirstPut?.();
    for (let attempt = 0; attempt < 60 && db.put.mock.calls.length < 2; attempt += 1) {
      await Promise.resolve();
    }
    expect(db.put).toHaveBeenCalledTimes(2);
    const state = store.getState().undoable.present;
    expect(persisted.name).toBe("Newer local edit");
    expect(state.overlay.selectedOverlay?.name).toBe("Newer local edit");
    expect(state.overlays.list[0]?.name).toBe("Newer local edit");
    expect(state.overlay.hasRemoteUpdate).toBe(true);
    expect(state.overlay.pendingRemoteOverlay?.name).toBe("Remote edit");
  });
});

describe("document cache and library controls", () => {
  it("preserves independent outline backgrounds and occurrence IDs through a library refresh and route reset", () => {
    const { store, itemSlice } = loadStoreWithItemPersistence();
    const outline = [
      { _id: "song-1", type: "song", name: "Outline title", listId: "first", background: "operator-custom" },
      { _id: "song-1", type: "song", name: "Other occurrence", listId: "second", background: "other-custom" },
    ];
    store.dispatch({ type: "itemList/updateItemList", payload: outline });
    store.dispatch(itemSlice.actions.setActiveItem({ ...createSongDoc(), listId: "first" }));
    store.dispatch({ type: "allDocs/applyItemDocumentChange", payload: { id: "song-1", doc: createSongDoc({ name: "Library rename", background: "library-current" }) } });
    expect(store.getState().undoable.present.itemList.list).toEqual(outline);
    expect(store.getState().undoable.present.item.listId).toBe("first");
    const cached = store.getState().allDocs;
    store.dispatch({ type: "RESET_CONTROLLER_SESSION" });
    expect(store.getState().allDocs).toBe(cached);
    expect(store.getState().allDocs.allSongDocs[0].background).toBe("library-current");
  });

  it("does not persist library controls or cached documents as an index", async () => {
    jest.useFakeTimers();
    const { store, db } = loadStoreWithMockControllerDb();
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const ui = require("./itemLibraryUiSlice");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const cache = require("./allDocsSlice");
    store.dispatch(ui.setLibrarySearchValue("grace"));
    store.dispatch(ui.setLibraryFilter("song"));
    store.dispatch(cache.hydrateItemCache([{ _id: "song", type: "song", name: "Grace" }]));
    await jest.advanceTimersByTimeAsync(1500);
    expect(db.put).not.toHaveBeenCalled();
    expect(store.getState()).not.toHaveProperty("allItems");
    jest.useRealTimers();
  });
});

let mockActiveControllerDb: any;
const loadStoreWithMockControllerDb = () => {
  let storeModule: any;
  let preferencesModule: any;
  let preferenceMutationQueueModule: any;
  let rev = 1;
  const docs = new Map<string, Record<string, unknown>>();
  const postMessage = jest.fn();
  const notFound = Object.assign(new Error("missing"), { status: 404, name: "not_found" });
  const db = {
    get: jest.fn(async (id: string) => {
      const doc = docs.get(id);
      if (!doc) throw notFound;
      return { ...doc };
    }),
    put: jest.fn(async (doc: Record<string, unknown>) => {
      const next = { ...doc, _rev: `${rev++}-test` };
      docs.set(String(doc._id), next);
      return { ok: true, rev: next._rev };
    }),
  };
  mockActiveControllerDb = db;
  jest.isolateModules(() => {
    jest.doMock("../context/controllerInfo", () => ({ get globalDb() { return mockActiveControllerDb; }, globalBroadcastRef: { postMessage } }));
    jest.doMock("../context/globalInfo", () => ({ globalFireDbInfo: { db: undefined, churchId: undefined }, globalHostId: "host-123" }));
    jest.doMock("firebase/database", () => ({ ref: jest.fn(), set: jest.fn(), get: jest.fn() }));
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    storeModule = require("./store");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    preferencesModule = require("./preferencesSlice");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    preferenceMutationQueueModule = require("../utils/preferenceMutationQueue");
  });
  return {
    store: storeModule.default,
    preferences: preferencesModule,
    preferenceMutationQueue: preferenceMutationQueueModule,
    docs,
    db,
    postMessage,
    setGlobalDb: (next: unknown) => { mockActiveControllerDb = next; },
  };
};

describe("controller media folder persistence", () => {
  it("writes and broadcasts only the scoped folder doc", async () => {
    jest.useFakeTimers();
    const { store, preferences, docs, db, postMessage } = loadStoreWithMockControllerDb();
    store.dispatch(preferences.setIsInitialized(true));
    store.dispatch(preferences.initiateMediaRouteFolders({ controllerProfileId: "aux-1", mediaRouteFolders: {} }));
    store.dispatch(preferences.setMediaRouteFolder({ controllerProfileId: "aux-1", key: "controller-item-image", folderId: "videos" }));
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();

    expect([...docs.keys()]).toEqual(["mediaRouteFolders:aux-1"]);
    expect(db.put).toHaveBeenCalledTimes(1);
    expect(db.put.mock.calls.every(([doc]) => doc._id === "mediaRouteFolders:aux-1")).toBe(true);
    expect(postMessage.mock.calls[0][0].data.docs[0]).toMatchObject({
      _id: "mediaRouteFolders:aux-1",
      controllerProfileId: "aux-1",
      mediaRouteFolders: { "controller-item-image": "videos" },
    });
    jest.useRealTimers();
  });

  it("keeps a queued folder save owned by its original database and profile", async () => {
    jest.useFakeTimers();
    let releaseFirst!: () => void;
    let firstPut = true;
    const { store, preferences, docs, db, postMessage, setGlobalDb } = loadStoreWithMockControllerDb();
    const dbBdocs = new Map<string, Record<string, unknown>>();
    const dbB = {
      get: jest.fn(async (id: string) => {
        const doc = dbBdocs.get(id);
        if (!doc) throw Object.assign(new Error("missing"), { status: 404, name: "not_found" });
        return { ...doc };
      }),
      put: jest.fn(async (doc: Record<string, unknown>) => {
        const saved = { ...doc, _rev: "1-b" };
        dbBdocs.set(String(doc._id), saved);
        return { ok: true, rev: saved._rev };
      }),
    };
    const originalPut = db.put.getMockImplementation()!;
    db.put.mockImplementation(async (doc) => {
      if (firstPut) {
        firstPut = false;
        await new Promise<void>((resolve) => { releaseFirst = resolve; });
      }
      return originalPut(doc);
    });

    store.dispatch(preferences.setIsInitialized(true));
    store.dispatch(preferences.initiateMediaRouteFolders({ controllerProfileId: "church-a-profile", mediaRouteFolders: {} }));
    store.dispatch(preferences.setMediaRouteFolder({ controllerProfileId: "church-a-profile", key: "controller-item-image", folderId: "a-first" }));
    await flushListenerEffects();
    store.dispatch(preferences.setMediaRouteFolder({ controllerProfileId: "church-a-profile", key: "controller-item-video", folderId: "a-queued" }));
    await flushListenerEffects();

    setGlobalDb(dbB);
    store.dispatch(preferences.initiateMediaRouteFolders({ controllerProfileId: "church-b-profile", mediaRouteFolders: {} }));
    store.dispatch(preferences.setMediaRouteFolder({ controllerProfileId: "church-b-profile", key: "controller-item-image", folderId: "b-only" }));
    await flushListenerEffects();
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    await Promise.resolve();
    releaseFirst();
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
    await flushListenerEffects();

    expect([...docs.keys()]).toEqual(["mediaRouteFolders:church-a-profile"]);
    expect(db.put.mock.calls.every(([doc]) => doc._id === "mediaRouteFolders:church-a-profile")).toBe(true);
    expect([...dbBdocs.keys()]).toEqual(["mediaRouteFolders:church-b-profile"]);
    expect(dbB.put.mock.calls.every(([doc]) => doc._id === "mediaRouteFolders:church-b-profile")).toBe(true);
    expect(postMessage.mock.calls.flatMap(([message]) => message.data.docs).some((doc) =>
      doc.controllerProfileId === "church-a-profile" && doc.mediaRouteFolders?.["controller-item-video"] === "a-queued",
    )).toBe(false);
    expect(store.getState().undoable.present.preferences.mediaRouteFolders).toEqual({ "controller-item-image": "b-only" });
    jest.useRealTimers();
  });
});

describe("preference persistence ordering", () => {
  it("retains a failed authored save for the next explicit preference edit without looping", async () => {
    jest.useFakeTimers();
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    const { store, preferences, docs, db } = loadStoreWithMockControllerDb();
    db.put.mockRejectedValueOnce(new Error("local write failed"));
    store.dispatch(preferences.setIsInitialized(true));
    store.dispatch(preferences.setDefaultPreferences({ defaultSlidesPerRow: 9 }));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(db.put).toHaveBeenCalledTimes(1);
    expect(docs.has(PREFERENCES_POUCH_ID)).toBe(false);

    await jest.advanceTimersByTimeAsync(5000);
    expect(db.put).toHaveBeenCalledTimes(1);

    store.dispatch(preferences.setDefaultPreferences({ defaultSlidesPerRowMobile: 5 }));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(db.put).toHaveBeenCalledTimes(2);
    expect(docs.get(PREFERENCES_POUCH_ID)?.preferences).toMatchObject({
      defaultSlidesPerRow: 9,
      defaultSlidesPerRowMobile: 5,
    });
    log.mockRestore();
    jest.useRealTimers();
  });

  it("commits the latest preference state after an older split-document save settles", async () => {
    jest.useFakeTimers();
    let releaseFirstPut!: () => void;
    let firstPutStarted!: () => void;
    const { store, preferences, docs, db } = loadStoreWithMockControllerDb();
    const originalPut = db.put.getMockImplementation()!;
    const originalGet = db.get.getMockImplementation()!;
    const firstPut = new Promise<void>((resolve) => { firstPutStarted = resolve; });
    const firstPutGate = new Promise<void>((resolve) => { releaseFirstPut = resolve; });
    db.get.mockImplementation(originalGet);
    let pauseFirst = true;
    db.put.mockImplementation(async (doc) => {
      if (pauseFirst) {
        pauseFirst = false;
        firstPutStarted();
        await firstPutGate;
      }
      return originalPut(doc);
    });

    store.dispatch(preferences.setIsInitialized(true));
    store.dispatch(preferences.setDefaultPreferences({ defaultSlidesPerRow: 9 }));
    await jest.advanceTimersByTimeAsync(1500);
    await firstPut;

    store.dispatch(preferences.setDefaultPreferences({ defaultSlidesPerRow: 12 }));
    await jest.advanceTimersByTimeAsync(1500);
    await flushListenerEffects();
    expect(db.put).toHaveBeenCalledTimes(1);
    releaseFirstPut();
    for (let attempt = 0; attempt < 60 && db.put.mock.calls.length < 2; attempt += 1) {
      await Promise.resolve();
    }
    await flushListenerEffects();

    expect(db.put.mock.calls.map(([doc]) => doc._id)).toEqual([
      PREFERENCES_POUCH_ID,
      PREFERENCES_POUCH_ID,
    ]);
    expect(docs.get(PREFERENCES_POUCH_ID)?.preferences).toEqual(
      store.getState().undoable.present.preferences.preferences,
    );
    expect((docs.get(PREFERENCES_POUCH_ID)?.preferences as { defaultSlidesPerRow: number })
      .defaultSlidesPerRow).toBe(12);
    jest.useRealTimers();
  });

  it("re-reads unacknowledged sections before a queued save can replay them", async () => {
    jest.useFakeTimers();
    let releaseFirstPut!: () => void;
    let firstPutStarted!: () => void;
    let firstSequence: number | undefined;
    let pendingAfterFirstAcknowledgment: any[] | undefined;
    const firstPut = new Promise<void>((resolve) => { firstPutStarted = resolve; });
    const firstPutGate = new Promise<void>((resolve) => { releaseFirstPut = resolve; });
    const { store, preferences, docs, db, postMessage, preferenceMutationQueue } =
      loadStoreWithMockControllerDb();
    const initialLinks = [
      { id: "link-a", label: "A" },
      { id: "link-b", label: "B" },
      { id: "link-c", label: "C" },
    ];
    docs.set(MONITOR_SETTINGS_POUCH_ID, {
      _id: MONITOR_SETTINGS_POUCH_ID,
      _rev: "1-seed",
      docType: "monitorSettings",
      monitorSettings: {
        showClock: true,
        showTimer: true,
        showNextSlide: false,
        clockFontSize: 75,
        timerFontSize: 75,
        timerId: null,
      },
    });
    docs.set(QUICK_LINKS_POUCH_ID, {
      _id: QUICK_LINKS_POUCH_ID,
      _rev: "1-seed",
      docType: "quickLinks",
      quickLinks: initialLinks,
    });

    const originalPut = db.put.getMockImplementation()!;
    let pauseFirstMonitorPut = true;
    db.put.mockImplementation(async (doc) => {
      if (doc._id === MONITOR_SETTINGS_POUCH_ID && pauseFirstMonitorPut) {
        pauseFirstMonitorPut = false;
        firstPutStarted();
        await firstPutGate;
      }
      return originalPut(doc);
    });
    postMessage.mockImplementation((message) => {
      if (pendingAfterFirstAcknowledgment ||
          !message.data.docs.some((doc: { _id: string }) => doc._id === MONITOR_SETTINGS_POUCH_ID)) return;
      pendingAfterFirstAcknowledgment = preferenceMutationQueue.getPendingPreferenceMutations(
        db as never,
        null,
        undefined,
      );
      const current = docs.get(MONITOR_SETTINGS_POUCH_ID)!;
      docs.set(MONITOR_SETTINGS_POUCH_ID, {
        ...current,
        _rev: "2-peer",
        monitorSettings: {
          ...(current.monitorSettings as Record<string, unknown>),
          clockFontSize: 120,
        },
      });
    });

    try {
      store.dispatch(preferences.setIsInitialized(true));
      store.dispatch(preferences.initiateQuickLinks(initialLinks));
      store.dispatch(preferences.setMonitorClockFontSize(90));
      await jest.advanceTimersByTimeAsync(1500);
      await firstPut;
      firstSequence = preferenceMutationQueue.getPendingPreferenceMutations(
        db as never,
        null,
        undefined,
      )[0].sequence;

      store.dispatch(preferences.setMonitorTimerFontSize(110));
      await flushListenerEffects();
      store.dispatch(preferences.setQuickLinks([
        { id: "link-b", label: "B" },
        { id: "link-c", label: "C" },
        { id: "link-d", label: "D" },
      ]));
      await jest.advanceTimersByTimeAsync(1500);
      await flushListenerEffects();
      expect(db.put).toHaveBeenCalledTimes(1);

      releaseFirstPut();
      for (let attempt = 0; attempt < 60 && db.put.mock.calls.length < 3; attempt += 1) {
        await Promise.resolve();
      }
      await flushListenerEffects();

      expect(pendingAfterFirstAcknowledgment?.some(({ sequence }) => sequence === firstSequence)).toBe(false);
      expect(pendingAfterFirstAcknowledgment).toHaveLength(2);
      expect(db.put.mock.calls.map(([doc]) => doc._id)).toEqual([
        MONITOR_SETTINGS_POUCH_ID,
        QUICK_LINKS_POUCH_ID,
        MONITOR_SETTINGS_POUCH_ID,
      ]);
      expect(docs.get(MONITOR_SETTINGS_POUCH_ID)?.monitorSettings).toMatchObject({
        clockFontSize: 120,
        timerFontSize: 110,
      });
      expect((docs.get(QUICK_LINKS_POUCH_ID)?.quickLinks as Array<{ id: string }>).map(({ id }) => id))
        .toEqual(["link-b", "link-c", "link-d"]);
      expect(docs.get(MONITOR_SETTINGS_POUCH_ID)?._rev).toBe("3-test");
      expect(docs.get(QUICK_LINKS_POUCH_ID)?._rev).toBe("2-test");
      expect(preferenceMutationQueue.getPendingPreferenceMutations(db as never, null, undefined)).toEqual([]);
    } finally {
      releaseFirstPut();
      await flushListenerEffects();
      jest.useRealTimers();
    }
  });
});
