import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import { configureStore, type UnknownAction } from "@reduxjs/toolkit";
import { waitFor } from "@testing-library/react";
import preferencesReducer, { preferencesSlice } from "./preferencesSlice";
import { startPreferencesProjection } from "./preferencesProjection";
import { startItemCacheSync, subscribeToContentDocumentChanges } from "./itemCacheSync";
import {
  MONITOR_SETTINGS_POUCH_ID,
  PREFERENCES_POUCH_ID,
  QUICK_LINKS_POUCH_ID,
  type MonitorSettingsType,
  type PreferencesType,
  type QuickLinkType,
} from "../types";
import {
  defaultMonitorSettingsValue,
  defaultPreferencesValue,
  defaultQuickLinksValue,
  applyQuickLinkMutation,
  diffQuickLinks,
  mergeSettingsFields,
  persistPreferenceDocMutation,
} from "../utils/persistPreferenceMutation";
import {
  acknowledgePreferenceMutations,
  enqueuePreferenceMutation,
  getPendingPreferenceMutations,
} from "../utils/preferenceMutationQueue";
import { loadOrCreatePreferencesBundle } from "../utils/controllerBootstrapDocs";

type TestState = { present: { preferences: ReturnType<typeof preferencesReducer> } };
const makeStore = () => configureStore({
  reducer: {
    undoable: (state: TestState | undefined, action: UnknownAction): TestState => ({
      present: {
        preferences: preferencesReducer(
          state?.present.preferences ?? preferencesSlice.getInitialState(),
          action,
        ),
      },
    }),
  },
});

const databases: PouchDB.Database[] = [];
let databaseIndex = 0;
const database = (prefix = "preferences-projection") => {
  const db = new PouchDB(`${prefix}-${++databaseIndex}`);
  databases.push(db);
  return db;
};

const stops: (() => void)[] = [];
const project = (
  db: PouchDB.Database,
  readDb: PouchDB.Database = db,
  owner: { sessionToken: symbol | null; churchId: string } = {
    sessionToken: null,
    churchId: "test-church",
  },
  isMusic = false,
) => {
  const store = makeStore();
  const stopFeed = startItemCacheSync(db, store.dispatch, { getCachedDocuments: () => [] });
  const stopProjection = startPreferencesProjection(readDb, store as never, {
    isCurrentSession: () => true,
    isMusic,
    getPendingMutations: () => getPendingPreferenceMutations(
      db,
      owner.sessionToken,
      owner.churchId,
    ).map(({ values }) => values),
    subscribe: (listener) => subscribeToContentDocumentChanges(db, (changes) =>
      listener(changes.map(({ id }) => id)),
    ),
  });
  stops.push(stopFeed, stopProjection);
  return store;
};
const waitForProjectedSlidesPerRow = (
  store: ReturnType<typeof makeStore>,
  expected: number,
) => new Promise<void>((resolve) => {
  let unsubscribe = () => {};
  const check = () => {
    if (store.getState().undoable.present.preferences.preferences.defaultSlidesPerRow === expected) {
      unsubscribe();
      resolve();
    }
  };
  unsubscribe = store.subscribe(check);
  check();
});

const updateSequence = async (db: PouchDB.Database) => (await db.info()).update_seq;
type SavedPreferencesReadResult = { rows: Array<{ doc: Record<string, unknown> }> };
const savedPreferencesReadResult = (defaultSlidesPerRow: number): SavedPreferencesReadResult => ({
  rows: [{
    doc: {
      _id: PREFERENCES_POUCH_ID,
      docType: "preferences",
      preferences: { ...defaultPreferencesValue, defaultSlidesPerRow },
    },
  }],
});
const flushMicrotasks = async () => {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
};
const liveLeaves = async (db: PouchDB.Database, id: string) => {
  const doc = await db.get(id, { conflicts: true });
  return 1 + (doc._conflicts?.length ?? 0);
};
const persistedPreferences = (value: PreferencesType) =>
  JSON.parse(JSON.stringify(value)) as PreferencesType;

afterEach(async () => {
  stops.splice(0).reverse().forEach((stop) => stop());
  const unique = new Map(databases.splice(0).map((db) => [db.name, db]));
  for (const db of unique.values()) await db.destroy();
});

it("hydrates virtual defaults through the shared feed without creating settings documents", async () => {
  const db = database();
  const store = project(db);
  await waitFor(() => expect(store.getState().undoable.present.preferences.isInitialized).toBe(true));
  expect(store.getState().undoable.present.preferences.preferences.defaultSlidesPerRow).toBe(4);
  expect(await updateSequence(db)).toBe(0);
  for (const id of [PREFERENCES_POUCH_ID, QUICK_LINKS_POUCH_ID, MONITOR_SETTINGS_POUCH_ID]) {
    await expect(db.get(id)).rejects.toMatchObject({ status: 404 });
  }
});

it("initializes a fresh music controller from virtual defaults without writing PouchDB", async () => {
  const db = database("fresh-music-preferences");
  const store = project(db, db, undefined, true);
  await waitFor(() => expect(store.getState().undoable.present.preferences.isInitialized).toBe(true));

  const preferences = store.getState().undoable.present.preferences;
  expect(preferences.isMusic).toBe(true);
  expect(preferences.slidesPerRow).toBe(defaultPreferencesValue.defaultSlidesPerRowMusic);
  expect(preferences.slidesPerRowMobile).toBe(defaultPreferencesValue.defaultSlidesPerRowMusicMobile);
  expect(await updateSequence(db)).toBe(0);
  await expect(db.get(PREFERENCES_POUCH_ID)).rejects.toMatchObject({ status: 404 });
});

it("sets music mode when saved preferences equal Redux defaults", async () => {
  const db = database("saved-default-music-preferences");
  await db.put({
    _id: PREFERENCES_POUCH_ID,
    preferences: defaultPreferencesValue,
    docType: "preferences",
  });
  const store = project(db, db, undefined, true);

  await waitFor(() => expect(store.getState().undoable.present.preferences.isInitialized).toBe(true));
  const preferences = store.getState().undoable.present.preferences;
  expect(preferences.isMusic).toBe(true);
  expect(preferences.slidesPerRow).toBe(defaultPreferencesValue.defaultSlidesPerRowMusic);
  expect(preferences.slidesPerRowMobile).toBe(defaultPreferencesValue.defaultSlidesPerRowMusicMobile);
});

it("does not reset temporary music layout adjustments on an identical saved projection", async () => {
  const db = database("music-layout-adjustment");
  await db.put({
    _id: PREFERENCES_POUCH_ID,
    preferences: defaultPreferencesValue,
    docType: "preferences",
  });
  const store = project(db, db, undefined, true);
  await waitFor(() => expect(store.getState().undoable.present.preferences.isInitialized).toBe(true));
  store.dispatch(preferencesSlice.actions.setSlides(2));

  const saved = await db.get<Record<string, unknown> & { preferences: PreferencesType }>(PREFERENCES_POUCH_ID);
  await db.put({ ...saved, incidentalMetadata: "trigger-projection-refresh" });
  await waitFor(() => expect(store.getState().undoable.present.preferences.slidesPerRow).toBe(2));
  expect(store.getState().undoable.present.preferences.isMusic).toBe(true);
});

it("measures the old idle split-document branches against read-only startup", async () => {
  const oldA = database("old-settings-a");
  const oldB = database("old-settings-b");
  await loadOrCreatePreferencesBundle(oldA, () => true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  await loadOrCreatePreferencesBundle(oldB, () => true);
  const oldSync = await oldA.sync(oldB);
  expect(oldSync.push?.docs_written).toBe(3);
  expect(oldSync.pull?.docs_written).toBe(3);
  for (const id of [PREFERENCES_POUCH_ID, QUICK_LINKS_POUCH_ID, MONITOR_SETTINGS_POUCH_ID]) {
    expect(await liveLeaves(oldA, id)).toBe(2);
  }

  const newA = database("new-settings-a");
  const newB = database("new-settings-b");
  const a = project(newA);
  const b = project(newB);
  await waitFor(() => expect(a.getState().undoable.present.preferences.isInitialized).toBe(true));
  await waitFor(() => expect(b.getState().undoable.present.preferences.isInitialized).toBe(true));
  const newSync = await newA.sync(newB);
  expect(newSync.push?.docs_written).toBe(0);
  expect(newSync.pull?.docs_written).toBe(0);
  expect(await updateSequence(newA)).toBe(0);
  expect(await updateSequence(newB)).toBe(0);
});

it("drops a delayed stale read and projects the latest PouchDB winner", async () => {
  const db = database();
  const initial = { ...defaultPreferencesValue, defaultSlidesPerRow: 3 };
  await db.put({ _id: PREFERENCES_POUCH_ID, preferences: initial, docType: "preferences" });
  const allDocs = db.allDocs.bind(db);
  let holdRead = true;
  let releaseRead!: () => void;
  let announceRead!: () => void;
  const heldRead = new Promise<void>((resolve) => { releaseRead = resolve; });
  const readStarted = new Promise<void>((resolve) => { announceRead = resolve; });
  const delayedDb = {
    name: db.name,
    allDocs: async (options: PouchDB.Core.AllDocsOptions) => {
      const result = await allDocs(options);
      const keys = (options as { keys?: string[] }).keys;
      if (holdRead && keys?.includes(PREFERENCES_POUCH_ID)) {
        holdRead = false;
        announceRead();
        await heldRead;
      }
      return result;
    },
  } as unknown as PouchDB.Database;
  const store = project(db, delayedDb);
  await readStarted;
  const current = await db.get(PREFERENCES_POUCH_ID);
  await db.put({ ...current, preferences: { ...initial, defaultSlidesPerRow: 6 } });
  releaseRead();
  await waitFor(() => expect(store.getState().undoable.present.preferences.preferences.defaultSlidesPerRow).toBe(6));
});

it("retries read failures without a tight loop and prioritizes a newer invalidation", async () => {
  const db = database("preferences-projection-read-retry");
  await db.put({ _id: PREFERENCES_POUCH_ID, preferences: defaultPreferencesValue, docType: "preferences" });
  const store = makeStore();
  const allDocs = db.allDocs.bind(db);
  let readCount = 0;
  let failNextRead = false;
  let publishChange!: (ids: readonly string[]) => void;
  let errorCount = 0;
  const retryDb = {
    name: db.name,
    allDocs: async (options: PouchDB.Core.AllDocsOptions) => {
      readCount += 1;
      if (failNextRead) {
        failNextRead = false;
        throw new Error("temporary PouchDB read failure");
      }
      return allDocs(options);
    },
  } as unknown as PouchDB.Database;
  const stop = startPreferencesProjection(retryDb, store as never, {
    isCurrentSession: () => true,
    isMusic: false,
    subscribe: (listener) => {
      publishChange = listener;
      return () => {};
    },
    onError: () => { errorCount += 1; },
  });
  stops.push(stop);
  await waitFor(() => expect(store.getState().undoable.present.preferences.isInitialized).toBe(true));
  expect(readCount).toBe(1);

  failNextRead = true;
  publishChange([PREFERENCES_POUCH_ID]);
  await waitFor(() => expect(errorCount).toBe(1));
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(readCount).toBe(2);

  publishChange([PREFERENCES_POUCH_ID]);
  await waitFor(() => expect(readCount).toBe(3));
  expect(errorCount).toBe(1);
});

it("promptly rereads after an incoming invalidation supersedes a saved-settings read", async () => {
  jest.useFakeTimers();
  const reads: Array<(result: SavedPreferencesReadResult) => void> = [];
  const delayedDb = {
    name: "preferences-superseded-read",
    allDocs: () => new Promise<SavedPreferencesReadResult>((resolve) => reads.push(resolve)),
  } as unknown as PouchDB.Database;
  const store = makeStore();
  let currentSession = true;
  let invalidate!: (ids: readonly string[]) => void;
  const stop = startPreferencesProjection(delayedDb, store as never, {
    isCurrentSession: () => currentSession,
    isMusic: false,
    subscribe: (listener) => {
      invalidate = listener;
      return () => {};
    },
  });

  try {
    jest.advanceTimersByTime(0);
    expect(reads).toHaveLength(1);
    reads[0](savedPreferencesReadResult(4));
    await flushMicrotasks();
    expect(store.getState().undoable.present.preferences.isInitialized).toBe(true);

    invalidate([PREFERENCES_POUCH_ID]);
    jest.advanceTimersByTime(0);
    expect(reads).toHaveLength(2);

    // The first read observed an older winner. This feed invalidation arrives
    // while that read is still pending, so its result must be discarded.
    invalidate([PREFERENCES_POUCH_ID]);
    invalidate([PREFERENCES_POUCH_ID, QUICK_LINKS_POUCH_ID]);
    invalidate([MONITOR_SETTINGS_POUCH_ID]);
    reads[1](savedPreferencesReadResult(9));
    await flushMicrotasks();
    jest.advanceTimersByTime(0);

    expect(reads).toHaveLength(3);
    reads[2](savedPreferencesReadResult(6));
    await flushMicrotasks();
    expect(store.getState().undoable.present.preferences.preferences.defaultSlidesPerRow).toBe(6);

    invalidate([PREFERENCES_POUCH_ID]);
    jest.advanceTimersByTime(0);
    expect(reads).toHaveLength(4);
    currentSession = false;
    stop();
    reads[3](savedPreferencesReadResult(7));
    await flushMicrotasks();
    expect(store.getState().undoable.present.preferences.preferences.defaultSlidesPerRow).toBe(6);
  } finally {
    stop();
    jest.useRealTimers();
  }
});

it("backs off before retrying an actual saved-settings read failure", async () => {
  jest.useFakeTimers();
  let readCount = 0;
  let errorCount = 0;
  const delayedDb = {
    name: "preferences-read-error",
    allDocs: () => {
      readCount += 1;
      if (readCount === 1) return Promise.reject(new Error("temporary settings read failure"));
      return Promise.resolve(savedPreferencesReadResult(6));
    },
  } as unknown as PouchDB.Database;
  const store = makeStore();
  const stop = startPreferencesProjection(delayedDb, store as never, {
    isCurrentSession: () => true,
    isMusic: false,
    subscribe: () => () => {},
    onError: () => { errorCount += 1; },
  });

  try {
    jest.advanceTimersByTime(0);
    await flushMicrotasks();
    expect(readCount).toBe(1);
    expect(errorCount).toBe(1);
    expect(store.getState().undoable.present.preferences.isInitialized).toBe(true);

    jest.advanceTimersByTime(999);
    expect(readCount).toBe(1);
    jest.advanceTimersByTime(1);
    expect(readCount).toBe(2);
    await flushMicrotasks();
    expect(store.getState().undoable.present.preferences.preferences.defaultSlidesPerRow).toBe(6);
  } finally {
    stop();
    jest.useRealTimers();
  }
});

it("coalesces duplicate invalidations into one read and no Redux update", async () => {
  const db = database();
  await db.put({ _id: PREFERENCES_POUCH_ID, preferences: defaultPreferencesValue, docType: "preferences" });
  const allDocs = db.allDocs.bind(db);
  let readCount = 0;
  const countedDb = {
    name: db.name,
    allDocs: async (options: PouchDB.Core.AllDocsOptions) => {
      readCount += 1;
      return allDocs(options);
    },
  } as unknown as PouchDB.Database;
  const store = makeStore();
  let notify!: (ids: readonly string[]) => void;
  let subscriptionCount = 0;
  const stop = startPreferencesProjection(countedDb, store as never, {
    isCurrentSession: () => true,
    isMusic: false,
    subscribe: (listener) => {
      subscriptionCount += 1;
      notify = listener;
      return () => { subscriptionCount -= 1; };
    },
  });
  await waitFor(() => expect(store.getState().undoable.present.preferences.isInitialized).toBe(true));
  let reduxUpdates = 0;
  const unsubscribeStore = store.subscribe(() => { reduxUpdates += 1; });
  notify([PREFERENCES_POUCH_ID, PREFERENCES_POUCH_ID]);
  await waitFor(() => expect(readCount).toBe(2));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(subscriptionCount).toBe(1);
  expect(reduxUpdates).toBe(0);
  expect(await updateSequence(db)).toBe(1);
  unsubscribeStore();
  stop();
  expect(subscriptionCount).toBe(0);
});

it("saves independent preference and monitor edits across offline PouchDB replicas", async () => {
  const local = database("preferences-device-a");
  const remote = database("preferences-device-b");
  await local.put({ _id: PREFERENCES_POUCH_ID, preferences: defaultPreferencesValue, docType: "preferences" });
  await local.put({ _id: MONITOR_SETTINGS_POUCH_ID, monitorSettings: defaultMonitorSettingsValue, docType: "monitorSettings" });
  await local.replicate.to(remote);

  const localPrefs = { ...defaultPreferencesValue, defaultSlidesPerRow: 6 };
  const remoteMonitor = { ...defaultMonitorSettingsValue, showClock: false };
  await persistPreferenceDocMutation<PreferencesType>(
    local,
    PREFERENCES_POUCH_ID,
    (current) => mergeSettingsFields(current, { defaultSlidesPerRow: localPrefs.defaultSlidesPerRow }),
    defaultPreferencesValue,
  );
  await persistPreferenceDocMutation<MonitorSettingsType>(
    remote,
    MONITOR_SETTINGS_POUCH_ID,
    (current) => mergeSettingsFields(current, { showClock: remoteMonitor.showClock }),
    defaultMonitorSettingsValue,
  );

  const sync = await local.sync(remote);
  expect(sync.push?.docs_written).toBe(1);
  expect(sync.pull?.docs_written).toBe(1);
  for (const replica of [local, remote]) {
    expect((await replica.get<{ preferences: PreferencesType }>(PREFERENCES_POUCH_ID)).preferences.defaultSlidesPerRow).toBe(6);
    expect((await replica.get<{ monitorSettings: MonitorSettingsType }>(MONITOR_SETTINGS_POUCH_ID)).monitorSettings.showClock).toBe(false);
    expect(await liveLeaves(replica, PREFERENCES_POUCH_ID)).toBe(1);
    expect(await liveLeaves(replica, MONITOR_SETTINGS_POUCH_ID)).toBe(1);
  }

  const before = await updateSequence(local);
  const saved = await persistPreferenceDocMutation<PreferencesType>(
    local,
    PREFERENCES_POUCH_ID,
    (current) => mergeSettingsFields(current, { defaultSlidesPerRow: 6 }),
    defaultPreferencesValue,
  );
  expect(saved).toBeUndefined();
  expect(await updateSequence(local)).toBe(before);
});

it("preserves a peer-inserted Quick Link's saved position while applying a local reorder", async () => {
  const local = database("quick-links-order-local");
  const peer = new PouchDB(local.name);
  databases.push(peer);
  const link = (id: string) => ({ id, label: id.toUpperCase(), canDelete: true });
  const baseline = [link("a"), link("b"), link("c")];
  await local.put({ _id: QUICK_LINKS_POUCH_ID, quickLinks: baseline, docType: "quickLinks" });

  const mutation = diffQuickLinks(baseline, [link("c"), link("a"), link("b")]);
  const savedByPeer = await peer.get<{ quickLinks: typeof baseline }>(QUICK_LINKS_POUCH_ID);
  await peer.put({
    ...savedByPeer,
    quickLinks: [link("a"), link("x"), link("b"), link("c")],
  });

  await persistPreferenceDocMutation<QuickLinkType[]>(
    local,
    QUICK_LINKS_POUCH_ID,
    (current) => applyQuickLinkMutation(current, mutation),
    defaultQuickLinksValue,
  );

  const saved = await local.get<{ quickLinks: QuickLinkType[] }>(QUICK_LINKS_POUCH_ID);
  expect(saved.quickLinks.map(({ id }) => id)).toEqual(["c", "a", "x", "b"]);
});

it("uses a legacy monitor object when saving the first split monitor document", async () => {
  const db = database("legacy-monitor-write");
  const legacyMonitor = {
    ...defaultMonitorSettingsValue,
    showClock: false,
    showTimer: false,
    clockFontSize: 41,
    timerFontSize: 52,
  };
  await db.put({
    _id: PREFERENCES_POUCH_ID,
    preferences: defaultPreferencesValue,
    quickLinks: [],
    monitorSettings: legacyMonitor,
    docType: "preferences",
  });

  await persistPreferenceDocMutation<MonitorSettingsType>(
    db,
    MONITOR_SETTINGS_POUCH_ID,
    (current) => mergeSettingsFields(current, { timerFontSize: 68 }),
    defaultMonitorSettingsValue,
  );

  const saved = await db.get<{ monitorSettings: MonitorSettingsType }>(MONITOR_SETTINGS_POUCH_ID);
  expect(saved.monitorSettings).toEqual({ ...legacyMonitor, timerFontSize: 68 });
});

it("converges both projections to the PouchDB winner after independent offline edits commit", async () => {
  const local = database("preferences-winner-a");
  const remote = database("preferences-winner-b");
  await local.put({ _id: PREFERENCES_POUCH_ID, preferences: defaultPreferencesValue, docType: "preferences" });
  await local.replicate.to(remote);
  const ownerA = { sessionToken: Symbol("a"), churchId: "church-a" };
  const ownerB = { sessionToken: Symbol("b"), churchId: "church-a" };
  const a = project(local, local, ownerA);
  const b = project(remote, remote, ownerB);
  await waitFor(() => expect(a.getState().undoable.present.preferences.isInitialized).toBe(true));
  await waitFor(() => expect(b.getState().undoable.present.preferences.isInitialized).toBe(true));

  const authoredA = { preferences: { defaultSlidesPerRow: 6 } };
  const authoredB = { preferences: { defaultSlidesPerRow: 9 } };
  const sequenceA = enqueuePreferenceMutation(local, ownerA.sessionToken, ownerA.churchId, authoredA);
  const sequenceB = enqueuePreferenceMutation(remote, ownerB.sessionToken, ownerB.churchId, authoredB);
  a.dispatch(preferencesSlice.actions.setDefaultPreferences(authoredA.preferences));
  b.dispatch(preferencesSlice.actions.setDefaultPreferences(authoredB.preferences));
  await persistPreferenceDocMutation<PreferencesType>(
    local,
    PREFERENCES_POUCH_ID,
    (current) => mergeSettingsFields(current, authoredA.preferences),
    defaultPreferencesValue,
  );
  acknowledgePreferenceMutations(local, ownerA.sessionToken, ownerA.churchId, [sequenceA], "preferences");
  await persistPreferenceDocMutation<PreferencesType>(
    remote,
    PREFERENCES_POUCH_ID,
    (current) => mergeSettingsFields(current, authoredB.preferences),
    defaultPreferencesValue,
  );
  acknowledgePreferenceMutations(remote, ownerB.sessionToken, ownerB.churchId, [sequenceB], "preferences");
  expect(getPendingPreferenceMutations(local, ownerA.sessionToken, ownerA.churchId)).toEqual([]);
  expect(getPendingPreferenceMutations(remote, ownerB.sessionToken, ownerB.churchId)).toEqual([]);

  await local.sync(remote);
  const winner = (await local.get<{ preferences: PreferencesType }>(PREFERENCES_POUCH_ID)).preferences;
  expect((await remote.get<{ preferences: PreferencesType }>(PREFERENCES_POUCH_ID)).preferences).toEqual(winner);
  await Promise.all([
    waitForProjectedSlidesPerRow(a, winner.defaultSlidesPerRow),
    waitForProjectedSlidesPerRow(b, winner.defaultSlidesPerRow),
  ]);
  await waitFor(() => expect([
    persistedPreferences(a.getState().undoable.present.preferences.preferences),
    persistedPreferences(b.getState().undoable.present.preferences.preferences),
  ]).toEqual([winner, winner]));
  expect(persistedPreferences(a.getState().undoable.present.preferences.preferences)).toEqual(
    persistedPreferences(b.getState().undoable.present.preferences.preferences),
  );
  expect(await liveLeaves(local, PREFERENCES_POUCH_ID)).toBe(2);
});

it("protects an explicit pending edit during an incoming projection, then releases it on acknowledgment", async () => {
  const local = database("preferences-pending-local");
  const remote = database("preferences-pending-remote");
  await local.put({ _id: PREFERENCES_POUCH_ID, preferences: defaultPreferencesValue, docType: "preferences" });
  await local.replicate.to(remote);
  const owner = { sessionToken: Symbol("pending"), churchId: "church-pending" };
  const store = project(local, local, owner);
  await waitFor(() => expect(store.getState().undoable.present.preferences.isInitialized).toBe(true));

  const intended = { preferences: { defaultSlidesPerRow: 11 } };
  const sequence = enqueuePreferenceMutation(local, owner.sessionToken, owner.churchId, intended);
  store.dispatch(preferencesSlice.actions.setDefaultPreferences(intended.preferences));
  const savedRemote = await remote.get<{ preferences: PreferencesType }>(PREFERENCES_POUCH_ID);
  await remote.put({ ...savedRemote, preferences: { ...savedRemote.preferences, defaultSlidesPerRow: 5 } });
  await remote.replicate.to(local);
  await waitFor(() => expect(store.getState().undoable.present.preferences.preferences.defaultSlidesPerRow).toBe(11));

  await persistPreferenceDocMutation<PreferencesType>(
    local,
    PREFERENCES_POUCH_ID,
    (current) => mergeSettingsFields(current, intended.preferences),
    defaultPreferencesValue,
  );
  acknowledgePreferenceMutations(local, owner.sessionToken, owner.churchId, [sequence], "preferences");
  await waitFor(() => expect(store.getState().undoable.present.preferences.preferences.defaultSlidesPerRow).toBe(11));
});

it("keeps pending preference intentions isolated by database session and church", async () => {
  const db = database("preferences-owner-boundary");
  await db.put({ _id: PREFERENCES_POUCH_ID, preferences: defaultPreferencesValue, docType: "preferences" });
  const ownerA = { sessionToken: Symbol("account-a"), churchId: "church-a" };
  const ownerB = { sessionToken: Symbol("account-b"), churchId: "church-b" };
  enqueuePreferenceMutation(db, ownerA.sessionToken, ownerA.churchId, {
    preferences: { defaultSlidesPerRow: 12 },
  });
  const storeA = project(db, db, ownerA);
  const storeB = project(db, db, ownerB);
  await waitFor(() => expect(storeA.getState().undoable.present.preferences.isInitialized).toBe(true));
  await waitFor(() => expect(storeB.getState().undoable.present.preferences.isInitialized).toBe(true));
  expect(storeA.getState().undoable.present.preferences.preferences.defaultSlidesPerRow).toBe(12);
  expect(storeB.getState().undoable.present.preferences.preferences.defaultSlidesPerRow)
    .toBe(defaultPreferencesValue.defaultSlidesPerRow);
  expect(getPendingPreferenceMutations(db, ownerB.sessionToken, ownerB.churchId)).toEqual([]);
});

it("retries a real stale preference write after another handle changes an independent field", async () => {
  const db = database("preferences-race");
  const otherWindow = new PouchDB(db.name);
  databases.push(otherWindow);
  await db.put({ _id: PREFERENCES_POUCH_ID, preferences: defaultPreferencesValue, docType: "preferences" });
  let firstPut = true;
  let attempts = 0;
  const racingHandle = {
    name: db.name,
    get: (id: string) => db.get(id),
    put: async (doc: Record<string, unknown>) => {
      attempts += 1;
      if (firstPut) {
        firstPut = false;
        const peer = await otherWindow.get<{ preferences: PreferencesType }>(PREFERENCES_POUCH_ID);
        await otherWindow.put({
          ...peer,
          preferences: { ...(peer.preferences as PreferencesType), defaultSlidesPerRowMobile: 5 },
        });
      }
      return db.put(doc);
    },
  } as unknown as PouchDB.Database;

  await persistPreferenceDocMutation<PreferencesType>(
    racingHandle,
    PREFERENCES_POUCH_ID,
    (current) => mergeSettingsFields(current, { defaultSlidesPerRow: 6 }),
    defaultPreferencesValue,
  );
  const saved = await db.get<{ preferences: PreferencesType }>(PREFERENCES_POUCH_ID);
  expect(saved.preferences.defaultSlidesPerRow).toBe(6);
  expect(saved.preferences.defaultSlidesPerRowMobile).toBe(5);
  expect(attempts).toBe(2);
  expect(await liveLeaves(db, PREFERENCES_POUCH_ID)).toBe(1);
});
