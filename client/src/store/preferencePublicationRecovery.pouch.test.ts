import "core-js/stable/structured-clone";
import "fake-indexeddb/auto";
import PouchDB from "pouchdb-browser";
import { waitFor } from "@testing-library/react";
import { MONITOR_SETTINGS_POUCH_ID, PREFERENCES_POUCH_ID } from "../types";

jest.setTimeout(30_000);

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
