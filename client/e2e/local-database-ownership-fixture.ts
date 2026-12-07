import {
  acquireLocalDatabaseUseLease,
  beginLocalDatabaseCleanup,
  finishLocalDatabaseCleanup,
  finishLocalDatabaseCleanupUnderExclusiveLock,
  getPendingLocalDatabaseCleanup,
  markLocalDatabaseCleanupReady,
  withExclusiveLocalDatabaseLock,
} from "../src/utils/localDatabaseOwnership";
import PouchDB from "pouchdb-browser";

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
      failedRecoveryFinalizationStarted: boolean;
      releaseFailedRecoveryFinalization: (() => void) | null;
      failedRecoveryOutcome: boolean | null;
      destructionAttempts: number;
      nextRecoveryObservedPending: boolean;
      startFailedRecoveryFinalization: (
        databaseName: string,
        cleanup: Awaited<ReturnType<typeof beginLocalDatabaseCleanup>>,
      ) => void;
      runAbandonedPushFixture: (databaseName: string, remoteName: string) => Promise<{
        result: {
          status?: string;
          docs_written?: number;
          doc_write_failures?: number;
          errors?: number;
          deniedEvents?: number;
        };
        retryResult: { status?: string; docs_written?: number; doc_write_failures?: number };
        failure?: { name?: string; message?: string; status?: number; stack?: string };
        localLeaves: Array<{ rev: string; title?: string; _revisions?: { start: number; ids: string[] } }>;
      }>;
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
  failedRecoveryFinalizationStarted: false,
  releaseFailedRecoveryFinalization: null,
  failedRecoveryOutcome: null,
  destructionAttempts: 0,
  nextRecoveryObservedPending: false,
  startFailedRecoveryFinalization: (databaseName, cleanup) => {
    window.localDatabaseOwnership.failedRecoveryFinalizationStarted = false;
    window.localDatabaseOwnership.releaseFailedRecoveryFinalization = null;
    window.localDatabaseOwnership.failedRecoveryOutcome = null;
    const operation = withExclusiveLocalDatabaseLock(databaseName, 2_000, async () => {
      const current = getPendingLocalDatabaseCleanup(databaseName);
      if (current?.token !== cleanup.token || current.status !== "pending") return false;
      try {
        throw new Error("Synthetic push replication failure");
      } catch {
        // The failed push leaves the durable cleanup barrier pending.
      } finally {
        window.localDatabaseOwnership.failedRecoveryFinalizationStarted = true;
        await new Promise<void>((resolve) => {
          window.localDatabaseOwnership.releaseFailedRecoveryFinalization = resolve;
        });
      }
      return false;
    });
    void operation.then((result) => {
      window.localDatabaseOwnership.failedRecoveryOutcome =
        result.acquired ? result.value : null;
    }).catch(() => {
      window.localDatabaseOwnership.failedRecoveryOutcome = null;
    });
  },
  runAbandonedPushFixture: async (databaseName, remoteName) => {
    await new PouchDB(databaseName).destroy().catch(() => undefined);
    const local = new PouchDB(databaseName);
    const remote = new PouchDB(remoteName);
    await local.bulkDocs([
      {
        _id: "song",
        _rev: "3-winner",
        _revisions: { start: 3, ids: ["winner", "common", "root"] },
        title: "winning local revision",
      },
      {
        _id: "song",
        _rev: "3-losing",
        _revisions: { start: 3, ids: ["losing", "common", "root"] },
        title: "conflicting local revision",
      },
      { _id: "unsynced-local-edit", _rev: "1-local", title: "saved before recovery" },
      { _id: "media", _rev: "1-media", content: "excluded by the current replication policy" },
    ], { new_edits: false });
    try {
      let result;
      let retryResult;
      let deniedEvents = 0;
      const options = {
        retry: false,
        checkpoint: false,
        style: "all_docs",
        batch_size: 150,
        batches_limit: 15,
        selector: { _id: { $ne: "media" } },
      };
      const firstAttempt = local.replicate.to(remote, options);
      firstAttempt.on("denied", () => { deniedEvents += 1; });
      try {
        result = await firstAttempt;
      } catch (error) {
        const failure = error as { name?: string; message?: string; status?: number };
        result = {
          status: "rejected",
          docs_written: 0,
          doc_write_failures: 1,
          errors: [{ name: failure.name, message: failure.message, status: failure.status }],
        };
      }
      try {
        retryResult = await local.replicate.to(remote, {
          retry: false,
          checkpoint: false,
          style: "all_docs",
          batch_size: 150,
          batches_limit: 15,
          selector: { _id: { $ne: "media" } },
        });
      } catch (error) {
        const failure = error as { name?: string; message?: string; status?: number; stack?: string };
        return {
          result: { status: "error" },
          retryResult: { status: "not-run" },
          localLeaves: [],
          failure: {
            name: failure.name,
            message: failure.message,
            status: failure.status,
            stack: failure.stack,
          },
        };
      }
      const leaves = await local.get("song", { open_revs: "all", revs: true }) as
        Array<{ ok?: { _rev: string; title?: string; _revisions?: { start: number; ids: string[] } } }>;
      return {
        result: {
          status: result.status,
          docs_written: result.docs_written,
          doc_write_failures: result.doc_write_failures,
          errors: Array.isArray(result.errors) ? result.errors.length : 0,
          deniedEvents,
        },
        retryResult: {
          status: retryResult.status,
          docs_written: retryResult.docs_written,
          doc_write_failures: retryResult.doc_write_failures,
        },
        localLeaves: leaves.flatMap((entry) => entry.ok ? [{
          rev: entry.ok._rev,
          title: entry.ok.title,
          _revisions: entry.ok._revisions,
        }] : []),
      };
    } finally {
      await remote.close();
      await local.close();
    }
  },
};
