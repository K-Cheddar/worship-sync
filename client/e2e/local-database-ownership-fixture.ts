import {
  acquireLocalDatabaseUseLease,
  beginLocalDatabaseCleanup,
  finishLocalDatabaseCleanup,
  finishLocalDatabaseCleanupUnderExclusiveLock,
  getPendingLocalDatabaseCleanup,
  markLocalDatabaseCleanupReady,
  withExclusiveLocalDatabaseLock,
} from "../src/utils/localDatabaseOwnership";

declare global {
  interface Window {
    localDatabaseOwnership: {
      acquireLocalDatabaseUseLease: typeof acquireLocalDatabaseUseLease;
      beginLocalDatabaseCleanup: typeof beginLocalDatabaseCleanup;
      finishLocalDatabaseCleanup: typeof finishLocalDatabaseCleanup;
      finishLocalDatabaseCleanupUnderExclusiveLock: typeof finishLocalDatabaseCleanupUnderExclusiveLock;
      getPendingLocalDatabaseCleanup: typeof getPendingLocalDatabaseCleanup;
      markLocalDatabaseCleanupReady: typeof markLocalDatabaseCleanupReady;
      withExclusiveLocalDatabaseLock: typeof withExclusiveLocalDatabaseLock;
      holdLease: (databaseName: string) => Promise<void>;
      releaseLease: (databaseName: string) => void;
      cleanupFinishedWhileExclusive: boolean;
      releaseExclusive: (() => void) | null;
    };
  }
}

const leases = new Map<string, Awaited<ReturnType<typeof acquireLocalDatabaseUseLease>>>();
window.localDatabaseOwnership = {
  acquireLocalDatabaseUseLease,
  beginLocalDatabaseCleanup,
  finishLocalDatabaseCleanup,
  finishLocalDatabaseCleanupUnderExclusiveLock,
  getPendingLocalDatabaseCleanup,
  markLocalDatabaseCleanupReady,
  withExclusiveLocalDatabaseLock,
  holdLease: async (databaseName) => {
    leases.set(databaseName, await acquireLocalDatabaseUseLease(databaseName));
  },
  releaseLease: (databaseName) => {
    leases.get(databaseName)?.release();
    leases.delete(databaseName);
  },
  cleanupFinishedWhileExclusive: false,
  releaseExclusive: null,
};
