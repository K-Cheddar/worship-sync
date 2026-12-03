import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import { waitFor } from "@testing-library/react";
import type { PendingPreferenceMutation } from "../utils/preferenceMutationQueue";
import {
  MONITOR_SETTINGS_POUCH_ID,
  PREFERENCES_POUCH_ID,
} from "../types";

jest.setTimeout(30_000);

const loadPreferenceStore = (
  local: PouchDB.Database,
  remote: PouchDB.Database,
  firebaseInfo: Record<string, unknown>,
  firebaseMocks: {
    ref: jest.Mock;
    get: jest.Mock;
    runTransaction: jest.Mock;
  },
  postMessage = jest.fn(),
) => {
  let store: any;
  let actions: any;
  let contentSession: any;
  let sessionToken: symbol | null = null;
  let firebaseWriteSession: any;
  let preferenceQueue: any;
  let contentActivity: any;

  jest.isolateModules(() => {
    jest.doMock("../context/controllerInfo", () => ({
      get globalDb() { return local; },
      get globalRemoteContentDb() { return remote; },
      globalBroadcastRef: { postMessage },
    }));
    jest.doMock("../context/globalInfo", () => ({
      globalFireDbInfo: firebaseInfo,
      globalHostId: "host-preference-recovery-test",
      getWriteAuthorityRevision: () => 1,
    }));
    jest.doMock("firebase/database", () => ({
      ref: firebaseMocks.ref,
      get: firebaseMocks.get,
      runTransaction: firebaseMocks.runTransaction,
      set: jest.fn(),
      update: jest.fn(),
    }));
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    contentActivity = require("../utils/contentReplicationActivity");
    contentSession = contentActivity.beginContentDatabaseSession(local.name);
    contentSession.markLiveReplicationComplete();
    sessionToken = contentActivity.getContentDatabaseSessionToken(local.name);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    firebaseWriteSession = require("../utils/firebaseWriteSession");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    preferenceQueue = require("../utils/preferenceMutationQueue");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    store = require("./store").default;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    actions = require("./preferencesSlice").preferencesSlice.actions;
  });

  return {
    store,
    actions,
    contentSession,
    sessionToken,
    firebaseWriteSession,
    preferenceQueue,
    contentActivity,
    postMessage,
  };
};

it.each([
  { failureCount: 1, recovery: "Firebase reconnects", hangs: false },
  { failureCount: 100, recovery: "the unchanged setting is repeated", hangs: false },
  { failureCount: 0, recovery: "Firebase reconnects while the earlier request is still pending", hangs: true },
])("bounds retries after $failureCount publication failures and recovers when $recovery", async ({
  failureCount,
  hangs,
}) => {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
  const local = new PouchDB(`preference-recovery-local-${suffix}`);
  const remote = new PouchDB(`preference-recovery-remote-${suffix}`);
  let firebaseValue: Record<string, unknown> | undefined;
  let failedPublishedWrites = failureCount;
  let hangNextPublishedWrite = hangs;
  let publicationAttempts = 0;
  let releaseHangingPublication!: () => void;
  let announceHangingPublication!: () => void;
  const hangingPublicationStarted = new Promise<void>((resolve) => {
    announceHangingPublication = resolve;
  });
  const hangingPublicationGate = new Promise<void>((resolve) => {
    releaseHangingPublication = resolve;
  });
  let authorityRevision = 1;
  let preferenceStore: any;
  let preferenceActions: any;
  let contentSession: { markLiveReplicationComplete: () => void; release: () => void } | undefined;
  let firebaseWriteSession: { notifyFirebaseWriteSessionChanged: () => void } | undefined;
  let controllerPosts: jest.Mock;
  let transactionMock: jest.Mock;
  let getMock: jest.Mock;
  const firebaseDb = { name: `test-firebase-${suffix}` };
  const firebaseInfo = {
    db: firebaseDb,
    isConnected: false,
    churchId: `church-${suffix}`,
    canWriteSongContent: false,
    writeCapabilities: {
      presentation: true,
      timers: false,
      serviceRuntime: false,
      serviceManagement: false,
    },
  };
  const postMessage = jest.fn();
  controllerPosts = postMessage;
  const refMock = jest.fn((_database: unknown, path: string) => path);
  getMock = jest.fn(async () => {
    const snapshot = firebaseValue === undefined ? undefined : structuredClone(firebaseValue);
    return { val: () => snapshot };
  });
  transactionMock = jest.fn(async (_reference: unknown, update: (current: unknown) => unknown) => {
    const next = update(firebaseValue === undefined ? undefined : structuredClone(firebaseValue));
    if (next === undefined) {
      return { committed: false, snapshot: { val: () => firebaseValue } };
    }
    const value = next as Record<string, unknown>;
    if (Object.hasOwn(value, "__worshipSyncPublishedSequence")) {
      publicationAttempts += 1;
      if (hangNextPublishedWrite) {
        hangNextPublishedWrite = false;
        announceHangingPublication();
        await hangingPublicationGate;
        const retried = update(firebaseValue === undefined ? undefined : structuredClone(firebaseValue));
        if (retried === undefined) {
          return { committed: false, snapshot: { val: () => firebaseValue } };
        }
        firebaseValue = retried as Record<string, unknown>;
        return { committed: true, snapshot: { val: () => firebaseValue } };
      }
      if (failedPublishedWrites > 0) {
        failedPublishedWrites -= 1;
        throw new Error("temporary Firebase transaction failure");
      }
    }
    firebaseValue = value;
    return { committed: true, snapshot: { val: () => firebaseValue } };
  });

  try {
    jest.isolateModules(() => {
      jest.doMock("../context/controllerInfo", () => ({
        get globalDb() { return local; },
        get globalRemoteContentDb() { return remote; },
        globalBroadcastRef: { postMessage },
      }));
      jest.doMock("../context/globalInfo", () => ({
        globalFireDbInfo: firebaseInfo,
        globalHostId: "host-recovery-test",
        getWriteAuthorityRevision: () => authorityRevision,
      }));
      jest.doMock("firebase/database", () => ({
        ref: refMock,
        get: getMock,
        runTransaction: transactionMock,
        set: jest.fn(),
        update: jest.fn(),
      }));

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const contentActivity = require("../utils/contentReplicationActivity");
      contentSession = contentActivity.beginContentDatabaseSession(local.name);
      contentSession!.markLiveReplicationComplete();
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      firebaseWriteSession = require("../utils/firebaseWriteSession");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      preferenceStore = require("./store").default;
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      preferenceActions = require("./preferencesSlice").preferencesSlice.actions;
    });

    const errors = jest.spyOn(console, "error").mockImplementation(() => {});
    preferenceStore.dispatch(preferenceActions.setIsInitialized(true));
    preferenceStore.dispatch(preferenceActions.setMonitorTimerFontSize(90));
    await waitFor(async () => {
      await expect(local.get(MONITOR_SETTINGS_POUCH_ID)).resolves.toBeDefined();
    }, { timeout: 5_000 });
    // Firebase is still unavailable. An unrelated preference save and its
    // local broadcast complete while monitor publication stays queued.
    preferenceStore.dispatch(preferenceActions.setDefaultSlidesPerRow(5));
    await waitFor(async () => {
      await expect(local.get(PREFERENCES_POUCH_ID)).resolves.toMatchObject({
        preferences: { defaultSlidesPerRow: 5 },
      });
    }, { timeout: 5_000 });
    await local.replicate.to(remote);
    const durableUpdateSequence = (await local.info()).update_seq;
    const durableMonitorRevision = (await local.get(MONITOR_SETTINGS_POUCH_ID))._rev;

    // A failed publication remains visibly pending without a successful UI
    // acknowledgement.
    firebaseInfo.isConnected = true;
    firebaseWriteSession!.notifyFirebaseWriteSessionChanged();
    await waitFor(() => expect(publicationAttempts).toBe(1));
    expect(preferenceStore.getState().autosaveIndicator.debouncedSaveDepth[
      "debounced/preference-publication"
    ]).toBeGreaterThan(0);
    expect(firebaseValue?.__worshipSyncPublishedSequence).toBeUndefined();

    const waitForHangingRequestRecovery = async () => {
      await waitFor(() => expect(firebaseValue?.__worshipSyncPublishedSequence).toBe(1));
    };
    const retryUntilBounded = async () => {
      await waitFor(() => expect(publicationAttempts).toBe(4), { timeout: 20_000 });
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(publicationAttempts).toBe(4);
      expect(preferenceStore.getState().autosaveIndicator.debouncedSaveDepth[
        "debounced/preference-publication"
      ]).toBeGreaterThan(0);
      failedPublishedWrites = 0;
      preferenceStore.dispatch(preferenceActions.setMonitorTimerFontSize(90));
    };

    if (hangs) {
      await hangingPublicationStarted;
      firebaseInfo.isConnected = false;
      firebaseWriteSession!.notifyFirebaseWriteSessionChanged();
      firebaseInfo.isConnected = true;
      firebaseWriteSession!.notifyFirebaseWriteSessionChanged();
      await waitForHangingRequestRecovery();
      releaseHangingPublication();
      await new Promise((resolve) => setTimeout(resolve, 0));
    } else if (failureCount > 1) {
      // The retry budget stops after four total attempts. Repeating the
      // already-selected setting is a deliberate, coalesced recovery trigger.
      await retryUntilBounded();
    } else {
      firebaseInfo.isConnected = false;
      firebaseWriteSession!.notifyFirebaseWriteSessionChanged();
      firebaseInfo.isConnected = true;
      firebaseWriteSession!.notifyFirebaseWriteSessionChanged();
    }

    await waitFor(() => expect(firebaseValue?.__worshipSyncPublishedSequence).toBe(1));
    await waitFor(() => expect(preferenceStore.getState().autosaveIndicator.debouncedSaveDepth[
      "debounced/preference-publication"
    ]).toBeUndefined());

    const failedAttempts = failureCount > 1 ? 4 : 1;
    const successfulAttempts = hangs ? 1 : 1;
    expect(publicationAttempts).toBe(failedAttempts + successfulAttempts);
    expect(transactionMock).toHaveBeenCalledTimes(failedAttempts + successfulAttempts + 1);
    expect(getMock).toHaveBeenCalledTimes(failedAttempts + successfulAttempts);
    expect(firebaseValue).toMatchObject({
      timerFontSize: 90,
      __worshipSyncPublicationSequence: 1,
      __worshipSyncPublishedSequence: 1,
    });
    expect((await local.info()).update_seq).toBe(durableUpdateSequence);
    expect((await local.get(MONITOR_SETTINGS_POUCH_ID))._rev).toBe(durableMonitorRevision);
    expect(controllerPosts).toHaveBeenCalledTimes(2);

    // Repeated connection notifications after acknowledgement do not replay
    // or duplicate the successful Firebase write.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      firebaseWriteSession!.notifyFirebaseWriteSessionChanged();
    }
    await Promise.resolve();
    expect(transactionMock).toHaveBeenCalledTimes(failedAttempts + successfulAttempts + 1);
    errors.mockRestore();
  } finally {
    contentSession?.release();
    await Promise.all([local.destroy(), remote.destroy()]);
  }
});

it("retries monitor publication after live CouchDB replication invalidates its fence", async () => {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
  const local = new PouchDB(`preference-replication-fence-local-${suffix}`);
  const remote = new PouchDB(`preference-replication-fence-remote-${suffix}`);
  let firebaseValue: Record<string, unknown> | undefined;
  let transactionCount = 0;
  let abortedPublicationCount = 0;
  let committedPublicationCount = 0;
  let publicationHeld = false;
  let releasePublication!: () => void;
  let announcePublication!: () => void;
  const publicationStarted = new Promise<void>((resolve) => { announcePublication = resolve; });
  const publicationGate = new Promise<void>((resolve) => { releasePublication = resolve; });
  const refMock = jest.fn((_database: unknown, path: string) => path);
  const getMock = jest.fn(async () => ({ val: () => firebaseValue ?? null }));
  const transactionMock = jest.fn(async (_reference: unknown, update: (current: unknown) => unknown) => {
    transactionCount += 1;
    if (transactionCount === 2 && !publicationHeld) {
      publicationHeld = true;
      announcePublication();
      await publicationGate;
    }
    const next = update(firebaseValue ?? null);
    if (next === undefined) {
      if (transactionCount > 1) abortedPublicationCount += 1;
      return { committed: false, snapshot: { val: () => firebaseValue ?? null } };
    }
    firebaseValue = structuredClone(next as Record<string, unknown>);
    if (Object.hasOwn(firebaseValue, "__worshipSyncPublishedSequence")) {
      committedPublicationCount += 1;
    }
    return { committed: true, snapshot: { val: () => firebaseValue } };
  });
  const firebaseInfo = {
    db: { name: `preference-replication-fence-firebase-${suffix}` },
    isConnected: false,
    churchId: `preference-replication-fence-church-${suffix}`,
    writeCapabilities: { presentation: true },
  };
  const harness = loadPreferenceStore(local, remote, firebaseInfo, {
    ref: refMock,
    get: getMock,
    runTransaction: transactionMock,
  });
  let replicationActivity: { release: () => void } | undefined;
  const errors = jest.spyOn(console, "error").mockImplementation(() => {});

  try {
    harness.store.dispatch(harness.actions.setIsInitialized(true));
    harness.store.dispatch(harness.actions.setMonitorTimerFontSize(90));
    await waitFor(async () => {
      await expect(local.get<any>(MONITOR_SETTINGS_POUCH_ID)).resolves.toMatchObject({
        monitorSettings: { timerFontSize: 90 },
      });
    }, { timeout: 5_000 });
    await local.replicate.to(remote);

    firebaseInfo.isConnected = true;
    harness.firebaseWriteSession.notifyFirebaseWriteSessionChanged();
    await publicationStarted;

    // Model a CouchDB pull that begins after freshness validation and brings
    // a newer winning revision before Firebase's transaction callback resumes.
    const activeReplication = harness.contentActivity.trackContentReplication(local.name);
    replicationActivity = activeReplication;
    harness.contentSession.invalidateLiveReplication();
    const remoteMonitor = await remote.get<any>(MONITOR_SETTINGS_POUCH_ID);
    await remote.put({
      ...remoteMonitor,
      monitorSettings: { ...remoteMonitor.monitorSettings, timerFontSize: 110 },
    });
    await remote.replicate.to(local);
    harness.contentSession.markLiveReplicationComplete();
    activeReplication.release();
    replicationActivity = undefined;
    releasePublication();

    await waitFor(() => expect(firebaseValue).toMatchObject({
      timerFontSize: 110,
      __worshipSyncPublicationSequence: 1,
      __worshipSyncPublishedSequence: 1,
    }), { timeout: 5_000 });
    await waitFor(() => expect(harness.store.getState().autosaveIndicator.debouncedSaveDepth[
      "debounced/preference-publication"
    ]).toBeUndefined(), { timeout: 5_000 });

    expect(transactionCount).toBe(3);
    expect(abortedPublicationCount).toBe(1);
    expect(committedPublicationCount).toBe(1);
    const localWinner = await local.get<any>(MONITOR_SETTINGS_POUCH_ID);
    const remoteWinner = await remote.get<any>(MONITOR_SETTINGS_POUCH_ID);
    expect(localWinner.monitorSettings.timerFontSize).toBe(110);
    expect(localWinner._rev).toBe(remoteWinner._rev);
    expect(localWinner._rev?.split("-")[0]).toBe("2");
    expect((await local.info()).update_seq).toBe(2);
    expect(harness.preferenceQueue.getPendingPreferenceMutations(
      local,
      harness.sessionToken,
      firebaseInfo.churchId,
    )).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
  } finally {
    releasePublication();
    replicationActivity?.release();
    errors.mockRestore();
    harness.contentSession.release();
    await Promise.all([local.destroy(), remote.destroy()]);
  }
});

it("retries failed local monitor persistence when the unchanged setting is repeated", async () => {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
  const local = new PouchDB(`preference-local-retry-${suffix}`);
  const remote = new PouchDB(`preference-local-retry-remote-${suffix}`);
  let firebaseValue: Record<string, unknown> | undefined;
  let failFirstPut = true;
  let releaseRetryPut!: () => void;
  let announceRetryPut!: () => void;
  const retryPutStarted = new Promise<void>((resolve) => { announceRetryPut = resolve; });
  const retryPutGate = new Promise<void>((resolve) => { releaseRetryPut = resolve; });
  let holdRetryPut = true;
  const refMock = jest.fn((_database: unknown, path: string) => path);
  const getMock = jest.fn(async () => ({ val: () => firebaseValue ?? null }));
  const transactionMock = jest.fn(async (_reference: unknown, update: (current: unknown) => unknown) => {
    const next = update(firebaseValue ?? null);
    if (next === undefined) return { committed: false, snapshot: { val: () => firebaseValue ?? null } };
    firebaseValue = structuredClone(next as Record<string, unknown>);
    return { committed: true, snapshot: { val: () => firebaseValue } };
  });
  const firebaseInfo = {
    db: { name: `preference-local-retry-firebase-${suffix}` },
    isConnected: false,
    churchId: `preference-local-retry-church-${suffix}`,
    writeCapabilities: { presentation: true },
  };
  const harness = loadPreferenceStore(local, remote, firebaseInfo, {
    ref: refMock,
    get: getMock,
    runTransaction: transactionMock,
  });
  const originalPut = local.put.bind(local);
  const putSpy = jest.spyOn(local, "put").mockImplementation((async (doc: any) => {
    if (doc._id === MONITOR_SETTINGS_POUCH_ID && failFirstPut) {
      failFirstPut = false;
      throw new Error("temporary PouchDB failure");
    }
    if (doc._id === MONITOR_SETTINGS_POUCH_ID && holdRetryPut) {
      holdRetryPut = false;
      announceRetryPut();
      await retryPutGate;
    }
    return originalPut(doc);
  }) as typeof local.put);
  const errors = jest.spyOn(console, "error").mockImplementation(() => {});

  try {
    harness.store.dispatch(harness.actions.setIsInitialized(true));
    harness.store.dispatch(harness.actions.setMonitorTimerFontSize(90));
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1), { timeout: 5_000 });
    await waitFor(() => expect(errors).toHaveBeenCalled(), { timeout: 5_000 });
    expect((await local.info()).update_seq).toBe(0);

    // Another authored setting joins the same retained queue. An unchanged
    // repeat of the first value retries both local sections without adding a
    // third authored mutation.
    harness.store.dispatch(harness.actions.setMonitorClockFontSize(80));
    await Promise.resolve();
    firebaseInfo.writeCapabilities.presentation = false;
    harness.store.dispatch(harness.actions.setMonitorTimerFontSize(90));
    await retryPutStarted;
    expect(harness.preferenceQueue.getPendingPreferenceMutations(
      local,
      harness.sessionToken,
      firebaseInfo.churchId,
    )).toHaveLength(2);

    // Repeating again while PouchDB is already writing must coalesce at the
    // serialized boundary. The queued recovery sees the exact acknowledgments
    // and performs no second successful local write.
    harness.store.dispatch(harness.actions.setMonitorTimerFontSize(90));
    await Promise.resolve();
    releaseRetryPut();
    await waitFor(async () => {
      await expect(local.get(MONITOR_SETTINGS_POUCH_ID)).resolves.toMatchObject({
        monitorSettings: { timerFontSize: 90, clockFontSize: 80 },
      });
    }, { timeout: 5_000 });
    await waitFor(() => expect(
      harness.store.getState().autosaveIndicator.debouncedSaveDepth["debounced/preferences"],
    ).toBeUndefined(), { timeout: 5_000 });

    const afterLocalSave = await local.get<Record<string, unknown>>(MONITOR_SETTINGS_POUCH_ID);
    expect(afterLocalSave._rev?.split("-")[0]).toBe("1");
    expect((await local.info()).update_seq).toBe(1);
    const pendingAfterLocalAck: PendingPreferenceMutation[] = harness.preferenceQueue.getPendingPreferenceMutations(
      local,
      harness.sessionToken,
      firebaseInfo.churchId,
    );
    expect(pendingAfterLocalAck).toHaveLength(2);
    expect(pendingAfterLocalAck.every(({ pendingSections }) =>
      pendingSections.length === 1 && pendingSections[0] === "monitorSettingsFirebase",
    )).toBe(true);
    expect(transactionMock).not.toHaveBeenCalled();

    await local.replicate.to(remote);
    firebaseInfo.isConnected = true;
    firebaseInfo.writeCapabilities.presentation = true;
    harness.firebaseWriteSession.notifyFirebaseWriteSessionChanged();
    await waitFor(() => expect(firebaseValue).toMatchObject({
      timerFontSize: 90,
      clockFontSize: 80,
      __worshipSyncPublishedSequence: 1,
    }), { timeout: 5_000 });
    expect(transactionMock).toHaveBeenCalledTimes(2);
    expect(getMock).toHaveBeenCalledTimes(1);
    expect(harness.preferenceQueue.getPendingPreferenceMutations(
      local,
      harness.sessionToken,
      firebaseInfo.churchId,
    )).toEqual([]);

    const syncedRevision = (await local.get(MONITOR_SETTINGS_POUCH_ID))._rev;
    const syncedUpdateSequence = (await local.info()).update_seq;
    const syncedPutAttemptCount = putSpy.mock.calls.length;
    harness.store.dispatch(harness.actions.setMonitorTimerFontSize(90));
    await Promise.resolve();
    await Promise.resolve();
    expect(putSpy).toHaveBeenCalledTimes(syncedPutAttemptCount);
    expect((await local.info()).update_seq).toBe(syncedUpdateSequence);
    expect((await local.get(MONITOR_SETTINGS_POUCH_ID))._rev).toBe(syncedRevision);
    expect(transactionMock).toHaveBeenCalledTimes(2);
  } finally {
    releaseRetryPut();
    errors.mockRestore();
    harness.contentSession.release();
    await Promise.all([local.destroy(), remote.destroy()]);
  }
});

it.each([false, true])(
  "recovers after both immediate publication attempts are superseded (reconnect while retry is pending: %s)",
  async (reconnectWhilePending) => {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
    const local = new PouchDB(`preference-supersession-local-${suffix}`);
    const peer = new PouchDB(local.name);
    const remote = new PouchDB(`preference-supersession-remote-${suffix}`);
    const churchId = `preference-supersession-church-${suffix}`;
    let firebaseValue: Record<string, unknown> | undefined;
    let remainingSupersessions = 2;
    let publicationAttempts = 0;
    const refMock = jest.fn((_database: unknown, path: string) => path);
    const getMock = jest.fn(async () => ({ val: () => firebaseValue ?? null }));
    const transactionMock = jest.fn(async (_reference: unknown, update: (current: unknown) => unknown) => {
      const next = update(firebaseValue ?? null);
      if (next === undefined) return { committed: false, snapshot: { val: () => firebaseValue ?? null } };
      const candidate = next as Record<string, unknown>;
      if (Object.hasOwn(candidate, "__worshipSyncPublishedSequence")) {
        publicationAttempts += 1;
        if (remainingSupersessions > 0) {
          const competitorValue = remainingSupersessions === 2 ? 100 : 110;
          remainingSupersessions -= 1;
          firebaseValue = {
            ...(firebaseValue ?? {}),
            timerFontSize: competitorValue,
            __worshipSyncPublicationSequence:
              Number(firebaseValue?.__worshipSyncPublicationSequence ?? 0) + 1,
          };

          // Model the competing controller's committed PouchDB winner too.
          // The worker must re-read both local and remote winners on retry.
          const current = await peer.get<any>(MONITOR_SETTINGS_POUCH_ID);
          await peer.put({
            ...current,
            monitorSettings: { ...current.monitorSettings, timerFontSize: competitorValue },
          });
          await peer.replicate.to(remote);

          // Re-run the transaction update against the winner that arrived
          // after the freshness read. Its ticket must now be rejected.
          if (update(firebaseValue) !== undefined) {
            throw new Error("A superseded publication transaction must not commit.");
          }
          return { committed: false, snapshot: { val: () => firebaseValue } };
        }
      }
      firebaseValue = structuredClone(candidate);
      return { committed: true, snapshot: { val: () => firebaseValue } };
    });
    const firebaseInfo = {
      db: { name: `preference-supersession-firebase-${suffix}` },
      isConnected: false,
      churchId,
      writeCapabilities: { presentation: true },
    };
    const harness = loadPreferenceStore(local, remote, firebaseInfo, {
      ref: refMock,
      get: getMock,
      runTransaction: transactionMock,
    });
    const errors = jest.spyOn(console, "error").mockImplementation(() => {});

    try {
      harness.store.dispatch(harness.actions.setIsInitialized(true));
      harness.store.dispatch(harness.actions.setMonitorTimerFontSize(90));
      await waitFor(async () => {
        await expect(local.get(MONITOR_SETTINGS_POUCH_ID)).resolves.toBeDefined();
      }, { timeout: 5_000 });
      await local.replicate.to(remote);

      firebaseInfo.isConnected = true;
      harness.firebaseWriteSession.notifyFirebaseWriteSessionChanged();
      await waitFor(() => expect(transactionMock).toHaveBeenCalledTimes(5), { timeout: 5_000 });
      expect(publicationAttempts).toBe(2);
      expect(firebaseValue?.__worshipSyncPublishedSequence).toBeUndefined();
      expect(harness.preferenceQueue.getPendingPreferenceMutations(
        local,
        harness.sessionToken,
        churchId,
      )).toHaveLength(1);

      if (reconnectWhilePending) {
        firebaseInfo.isConnected = false;
        harness.firebaseWriteSession.notifyFirebaseWriteSessionChanged();
        firebaseInfo.isConnected = true;
        harness.firebaseWriteSession.notifyFirebaseWriteSessionChanged();
      }

      await waitFor(() => expect(firebaseValue).toMatchObject({
        timerFontSize: 110,
        __worshipSyncPublicationSequence: 5,
        __worshipSyncPublishedSequence: 5,
      }), { timeout: 5_000 });
      await waitFor(() => expect(harness.store.getState().autosaveIndicator.debouncedSaveDepth[
        "debounced/preference-publication"
      ]).toBeUndefined(), { timeout: 5_000 });

      expect(publicationAttempts).toBe(3);
      expect(transactionMock).toHaveBeenCalledTimes(6);
      expect(getMock).toHaveBeenCalledTimes(3);
      expect(harness.preferenceQueue.getPendingPreferenceMutations(
        local,
        harness.sessionToken,
        churchId,
      )).toEqual([]);
      const finalMonitor = await local.get<any>(MONITOR_SETTINGS_POUCH_ID);
      expect(finalMonitor.monitorSettings.timerFontSize).toBe(110);
      // One local save and the two competing controllers' saved winners; the
      // Firebase recovery itself does not create another PouchDB revision.
      expect(finalMonitor._rev?.split("-")[0]).toBe("3");
      expect((await local.info()).update_seq).toBe(3);
    } finally {
      errors.mockRestore();
      harness.contentSession.release();
      await Promise.all([local.destroy(), peer.destroy(), remote.destroy()]);
    }
  },
);

it("does not recover local preference work after its database session is retired", async () => {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
  const local = new PouchDB(`preference-retired-local-${suffix}`);
  const remote = new PouchDB(`preference-retired-remote-${suffix}`);
  let firebaseValue: Record<string, unknown> | undefined;
  const refMock = jest.fn((_database: unknown, path: string) => path);
  const getMock = jest.fn(async () => ({ val: () => firebaseValue ?? null }));
  const transactionMock = jest.fn(async () => ({ committed: false, snapshot: { val: () => null } }));
  const firebaseInfo = {
    db: { name: `preference-retired-firebase-${suffix}` },
    isConnected: false,
    churchId: `preference-retired-church-${suffix}`,
    writeCapabilities: { presentation: true },
  };
  const harness = loadPreferenceStore(local, remote, firebaseInfo, {
    ref: refMock,
    get: getMock,
    runTransaction: transactionMock,
  });
  const putSpy = jest.spyOn(local, "put").mockRejectedValue(new Error("temporary PouchDB failure"));
  const errors = jest.spyOn(console, "error").mockImplementation(() => {});

  try {
    harness.store.dispatch(harness.actions.setIsInitialized(true));
    harness.store.dispatch(harness.actions.setMonitorTimerFontSize(90));
    await waitFor(() => expect(errors).toHaveBeenCalled(), { timeout: 5_000 });
    expect(putSpy).toHaveBeenCalledTimes(1);
    expect(harness.preferenceQueue.getPendingPreferenceMutations(
      local,
      harness.sessionToken,
      firebaseInfo.churchId,
    )).toHaveLength(1);

    harness.contentSession.release();
    harness.store.dispatch(harness.actions.setMonitorTimerFontSize(90));
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.preferenceQueue.getPendingPreferenceMutations(
      local,
      harness.sessionToken,
      firebaseInfo.churchId,
    )).toEqual([]);
    expect(putSpy).toHaveBeenCalledTimes(1);
    expect(transactionMock).not.toHaveBeenCalled();
  } finally {
    errors.mockRestore();
    harness.contentSession.release();
    await Promise.all([local.destroy(), remote.destroy()]);
  }
});
