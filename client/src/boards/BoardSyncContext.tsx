import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import PouchDB from "pouchdb-browser";
import { isCapacitorNative } from "../utils/environment";
import { getReplicationOptions } from "../utils/startupDiagnostics";
import {
  createLocalPouchDatabase,
  isClosedNativeSqliteDatabaseError,
  releaseLocalPouchDatabase,
} from "../utils/localPouchDatabase";
import { subscribeToNativeRecovery } from "../utils/nativeLifecycle";
import type { NativeRecoveryEvent } from "../utils/nativeLifecycle";
import { BOARD_REMOTE_DB_NAME, getTenantBoardRemoteDbName } from "./boardUtils";
import { GlobalInfoContext } from "../context/globalInfo";
import {
  MAX_INITIAL_SESSION_RETRIES,
  MAX_REPLICATION_AUTH_RETRIES,
} from "../constants";
import type { BoardConnectionStatus } from "./useBoardData";
import { createBoardRequestHeaders } from "./api";
import { authenticatedApiFetchWithRecovery } from "../api/auth";
import { AUTH_SIGN_IN_AGAIN_MESSAGE } from "../utils/authUserMessages";
import {
  createScopedCouchDbFetch,
  getCouchDbAccountId,
  isScopedCouchDbAuthEnabled,
  subscribeToCouchDbCredentialUpdates,
} from "../utils/couchDbCredentials";

const BOARD_SESSION_TIMEOUT_MS = 15000;
const getRetryDelay = (attempt: number) => Math.min(30000, 5000 * 2 ** attempt);

type TrackedReplication = {
  handle: any;
  result: Promise<void>;
  settled: Promise<void>;
  state: "starting" | "active" | "idle" | "retrying" | "failed" | "complete";
  lastStateAt: number;
};

const trackReplication = (handle: any): TrackedReplication => {
  let settle!: (error?: unknown) => void;
  const terminal = new Promise<{ error?: unknown }>((resolve) => {
    settle = (error) => resolve({ error });
  });
  const result = terminal.then(({ error }) => {
    if (error) throw error;
  });
  void result.catch(() => undefined);
  const tracked: TrackedReplication = {
    handle,
    result,
    settled: terminal.then(() => undefined),
    state: "starting",
    lastStateAt: 0,
  };
  handle.on("complete", () => {
    tracked.state = "complete";
    tracked.lastStateAt = performance.now();
    settle();
  });
  handle.on("error", (error: unknown) => {
    tracked.state = "failed";
    tracked.lastStateAt = performance.now();
    settle(error);
  });
  handle.on("active", () => {
    tracked.state = "active";
    tracked.lastStateAt = performance.now();
  });
  handle.on("change", () => {
    tracked.state = "active";
    tracked.lastStateAt = performance.now();
  });
  handle.on("checkpoint", () => {
    tracked.state = "active";
    tracked.lastStateAt = performance.now();
  });
  handle.on("paused", (error?: unknown) => {
    tracked.state = error ? "retrying" : "idle";
    tracked.lastStateAt = performance.now();
  });
  return tracked;
};

/** Pull a human-readable line out of the varied shapes PouchDB/fetch throw
 * (PouchDB errors serialize to `{}` through console, hiding the real cause). */
export const describeBoardSyncError = (error: unknown): string => {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === "object") {
    const e = error as {
      status?: number;
      name?: string;
      reason?: string;
      message?: string;
    };
    return (
      e.reason ||
      e.message ||
      e.name ||
      (typeof e.status === "number" ? `HTTP ${e.status}` : "") ||
      "Unknown error"
    );
  }
  return String(error);
};

/** True when the failure is an expired/absent session rather than a transient
 * network fault — i.e. retrying won't help until the operator signs in again. */
export const isBoardAuthError = (error: unknown): boolean => {
  if (error instanceof Error && error.message === AUTH_SIGN_IN_AGAIN_MESSAGE) {
    return true;
  }
  if (error && typeof error === "object") {
    const e = error as { status?: number; name?: string };
    return e.status === 401 || e.status === 403 || e.name === "unauthorized";
  }
  return false;
};

/** The sync provider adds "paused" (replication is intentionally not running
 * because the operator isn't signed in) on top of the shared connection states,
 * so the UI can say "waiting for sign-in" instead of a misleading "connecting". */
export type BoardSyncStatus = BoardConnectionStatus["status"] | "paused";

type BoardSyncConnectionStatus = {
  status: BoardSyncStatus;
  retryCount: number;
  message?: string;
};

export type BoardSyncChange = {
  id?: string;
  deleted?: boolean;
  doc?: unknown;
};

export type BoardSyncChangeListener = (change: BoardSyncChange) => void;

type BoardSyncContextType = {
  db: PouchDB.Database | undefined;
  status: BoardSyncStatus;
  connectionStatus: BoardSyncConnectionStatus;
  subscribeToChanges: (listener: BoardSyncChangeListener) => () => void;
  pullFromRemote: () => Promise<void>;
  retryNow: () => void;
};

export const BoardSyncContext = createContext<BoardSyncContextType | null>(null);

export const useBoardSync = () => useContext(BoardSyncContext);

const getBoardSession = async (scoped: boolean) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), BOARD_SESSION_TIMEOUT_MS);
  try {
    const bootstrapResponse = await authenticatedApiFetchWithRecovery(
      "api/boards/admin/bootstrap",
      {
        credentials: "include",
        headers: createBoardRequestHeaders(),
        signal: controller.signal,
      },
    );
    if (!bootstrapResponse.ok) {
      if (bootstrapResponse.status === 401 || bootstrapResponse.status === 403) {
        const authError = new Error(AUTH_SIGN_IN_AGAIN_MESSAGE);
        Object.assign(authError, { status: bootstrapResponse.status });
        throw authError;
      }
      throw new Error("Could not prepare discussion boards.");
    }
    if (scoped) return;
    const response = await authenticatedApiFetchWithRecovery("api/getDbSession", {
      credentials: "include",
      headers: createBoardRequestHeaders(),
      signal: controller.signal,
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        const authError = new Error(AUTH_SIGN_IN_AGAIN_MESSAGE);
        Object.assign(authError, { status: response.status });
        throw authError;
      }
      throw new Error("Could not connect. Check your connection and try again.");
    }
    const data = await response.json();
    if (!data.success) {
      throw new Error("Could not connect. Check your connection and sign-in.");
    }
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === "AbortError" || error.name === "TypeError")
    ) {
      throw new Error("Could not connect. Check the server and try again.");
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
};

const BoardSyncProvider = ({ children }: { children: React.ReactNode }) => {
  const { database, churchId, userId, device, sessionKind, loginState } = useContext(GlobalInfoContext) || {};
  const isAuthenticated = loginState === "success";
  const couchDbAccountId = getCouchDbAccountId({
    sessionKind,
    userId,
    deviceId: device?.deviceId,
  });
  const scopedCouchDbAuthEnabled = isScopedCouchDbAuthEnabled();
  const [db, setDb] = useState<PouchDB.Database | undefined>(undefined);
  const [changesReadyDb, setChangesReadyDb] = useState<PouchDB.Database | undefined>(undefined);
  const [retryNonce, setRetryNonce] = useState(0);
  const [connectionStatus, setConnectionStatus] =
    useState<BoardSyncConnectionStatus>({
      status: "connecting",
      retryCount: 0,
    });
  const connectionStatusRef = useRef(connectionStatus);
  connectionStatusRef.current = connectionStatus;
  const syncRef = useRef<PouchDB.Replication.Sync<{}> | null>(null);
  const syncReplicationRef = useRef<TrackedReplication | null>(null);
  const initialPullRef = useRef<TrackedReplication | null>(null);
  const setupInProgressRef = useRef(false);
  const manualPullsRef = useRef(new Set<TrackedReplication>());
  const closePromiseRef = useRef<Promise<void> | null>(null);
  const remoteDbRef = useRef<PouchDB.Database | null>(null);
  const localDbRef = useRef<PouchDB.Database | null>(null);
  const retryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryCountRef = useRef(0);
  const authorizationRetryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const authorizationRetryCountRef = useRef(0);
  const boardAuthorizationKnownRef = useRef(false);
  const boardAuthorizationBlockedRef = useRef(false);
  const boardAuthorizationEpochRef = useRef(0);
  const credentialScopeKeyRef = useRef("");
  const changeListenersRef = useRef(new Set<BoardSyncChangeListener>());

  const clearRetryTimeout = useCallback(() => {
    if (retryTimeoutRef.current) {
      clearTimeout(retryTimeoutRef.current);
      retryTimeoutRef.current = null;
    }
  }, []);

  const clearAuthorizationRetryTimeout = useCallback(() => {
    if (authorizationRetryTimeoutRef.current) {
      clearTimeout(authorizationRetryTimeoutRef.current);
      authorizationRetryTimeoutRef.current = null;
    }
  }, []);

  const scheduleAuthorizationRetry = useCallback(() => {
    if (!scopedCouchDbAuthEnabled || !isAuthenticated) return;
    clearAuthorizationRetryTimeout();
    const retryNumber = ++authorizationRetryCountRef.current;
    const delayMs = Math.min(30_000, 1_000 * 2 ** Math.min(retryNumber - 1, 5));
    authorizationRetryTimeoutRef.current = setTimeout(() => {
      authorizationRetryTimeoutRef.current = null;
      if (isAuthenticated) setRetryNonce((current) => current + 1);
    }, delayMs);
  }, [clearAuthorizationRetryTimeout, isAuthenticated, scopedCouchDbAuthEnabled]);

  const closeConnections = useCallback(async () => {
    if (closePromiseRef.current) return closePromiseRef.current;
    const sync = syncReplicationRef.current;
    const initialPull = initialPullRef.current;
    const manualPulls = [...manualPullsRef.current];
    sync?.handle.cancel();
    initialPull?.handle.cancel();
    manualPulls.forEach((pull) => pull.handle.cancel());
    syncRef.current = null;
    syncReplicationRef.current = null;
    initialPullRef.current = null;
    manualPullsRef.current.clear();

    const remoteDb = remoteDbRef.current;
    const localDb = localDbRef.current;
    remoteDbRef.current = null;
    localDbRef.current = null;
    const closePromise = (async () => {
      await Promise.all([sync?.settled, initialPull?.settled, ...manualPulls.map((pull) => pull.settled)]);
      await Promise.resolve(remoteDb?.close?.()).catch(() => undefined);
      if (localDb) await releaseLocalPouchDatabase(localDb.name, localDb);
    })();
    closePromiseRef.current = closePromise;
    try {
      await closePromise;
    } finally {
      if (closePromiseRef.current === closePromise) closePromiseRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!scopedCouchDbAuthEnabled || !isAuthenticated) {
      boardAuthorizationKnownRef.current = false;
      boardAuthorizationBlockedRef.current = false;
      return;
    }
    const scopeKey = JSON.stringify([
      churchId || "",
      couchDbAccountId,
      String(database || "").toLowerCase(),
    ]);
    if (credentialScopeKeyRef.current !== scopeKey) {
      credentialScopeKeyRef.current = scopeKey;
      boardAuthorizationKnownRef.current = false;
      boardAuthorizationBlockedRef.current = false;
      authorizationRetryCountRef.current = 0;
      clearAuthorizationRetryTimeout();
    }
    return subscribeToCouchDbCredentialUpdates((update) => {
      if (!update.includeBoardDatabase) return;
      const sameScope = update.scope.churchId === (churchId || "") &&
        update.scope.accountId === couchDbAccountId &&
        String(update.scope.databaseKey || "").toLowerCase() === String(database || "").toLowerCase();
      if (!sameScope) return;
      const authorized = update.authorizedDatabases.includes(getTenantBoardRemoteDbName(database || ""));
      if (!authorized) {
        if (!boardAuthorizationKnownRef.current || boardAuthorizationBlockedRef.current) return;
        boardAuthorizationEpochRef.current += 1;
        boardAuthorizationKnownRef.current = false;
        boardAuthorizationBlockedRef.current = true;
        syncRef.current = null;
        setDb(undefined);
        setConnectionStatus({ status: "paused", retryCount: 0 });
        void closeConnections();
        scheduleAuthorizationRetry();
        return;
      }
      boardAuthorizationKnownRef.current = true;
      if (boardAuthorizationBlockedRef.current) {
        boardAuthorizationEpochRef.current += 1;
        boardAuthorizationBlockedRef.current = false;
        authorizationRetryCountRef.current = 0;
        clearAuthorizationRetryTimeout();
        setRetryNonce((current) => current + 1);
      }
    });
  }, [
    scopedCouchDbAuthEnabled,
    isAuthenticated,
    churchId,
    couchDbAccountId,
    database,
    closeConnections,
    scheduleAuthorizationRetry,
    clearAuthorizationRetryTimeout,
  ]);

  const pullFromRemote = useCallback(async () => {
    const localDb = localDbRef.current;
    const remoteDb = remoteDbRef.current;
    if (!localDb || !remoteDb || !database || !isAuthenticated ||
      (scopedCouchDbAuthEnabled && boardAuthorizationBlockedRef.current)) return;
    const authorizationEpoch = boardAuthorizationEpochRef.current;
    const isCurrent = () => isAuthenticated && database &&
      authorizationEpoch === boardAuthorizationEpochRef.current &&
      !(scopedCouchDbAuthEnabled && boardAuthorizationBlockedRef.current) &&
      localDbRef.current === localDb && remoteDbRef.current === remoteDb;
    const pull = trackReplication(remoteDb.replicate.to(localDb, {
      retry: false,
      ...getReplicationOptions(isCapacitorNative()).board,
      selector: { database },
    }));
    manualPullsRef.current.add(pull);
    void pull.settled.finally(() => manualPullsRef.current.delete(pull));
    await pull.result;
    if (!isCurrent()) throw new Error("Board access changed while refreshing. Reload the board and try again.");
  }, [database, isAuthenticated, scopedCouchDbAuthEnabled]);

  const retryNow = useCallback((event?: NativeRecoveryEvent) => {
    if (event?.reason === "foreground" && event.native) {
      const status = connectionStatusRef.current.status;
      const initialPull = initialPullRef.current;
      const replication = initialPull ?? syncReplicationRef.current;
      if (
        boardAuthorizationBlockedRef.current ||
        status === "paused" ||
        retryTimeoutRef.current ||
        (setupInProgressRef.current && !replication)
      ) {
        return;
      }
      const hasFreshState = Boolean(
        replication && replication.lastStateAt > event.resumedAt,
      );
      const hasHealthyFreshState =
        hasFreshState &&
        (replication?.state === "idle" || replication?.state === "active");
      const healthyInitialPull = initialPull !== null && hasHealthyFreshState;
      const healthyLiveReplication =
        initialPull === null && hasHealthyFreshState && status === "connected";
      if (healthyInitialPull || healthyLiveReplication) return;

      const nextRetryCount = retryCountRef.current + 1;
      if (nextRetryCount > MAX_INITIAL_SESSION_RETRIES) return;
      retryCountRef.current = nextRetryCount;
      setConnectionStatus({ status: "retrying", retryCount: nextRetryCount });
    } else {
      retryCountRef.current = 0;
      authorizationRetryCountRef.current = 0;
      boardAuthorizationBlockedRef.current = false;
      setConnectionStatus({ status: "connecting", retryCount: 0 });
    }
    clearRetryTimeout();
    clearAuthorizationRetryTimeout();
    setRetryNonce((current) => current + 1);
  }, [clearRetryTimeout, clearAuthorizationRetryTimeout]);

  useEffect(
    () => subscribeToNativeRecovery((event) => retryNow(event)),
    [retryNow],
  );

  const subscribeToChanges = useCallback(
    (listener: BoardSyncChangeListener) => {
      changeListenersRef.current.add(listener);
      return () => {
        changeListenersRef.current.delete(listener);
      };
    },
    [],
  );

  useEffect(() => {
    if (!db) return;
    let active = true;
    let changes: PouchDB.Core.Changes<Record<string, unknown>> | undefined;
    setChangesReadyDb(undefined);
    void db.info().then((info) => {
      if (!active) return;
      // Capture the sequence before exposing the DB to consumers. Writes after
      // this boundary are delivered by the feed; earlier writes are visible to
      // the consumers' initial reads.
      changes = db
        .changes({ since: info.update_seq, live: true, include_docs: true })
        .on("change", (change) => {
          if (!active) return;
          changeListenersRef.current.forEach((listener) => {
            listener(change as BoardSyncChange);
          });
        })
        .on("error", () => {
          if (!active) return;
          setChangesReadyDb(undefined);
          retryNow();
        });
      setChangesReadyDb(db);
    }).catch(() => {
      if (active) retryNow();
    });

    return () => {
      active = false;
      changes?.cancel();
    };
  }, [db, retryNow]);

  useEffect(() => {
    // Still loading the church context — genuinely mid-connect.
    if (!database) {
      setConnectionStatus({ status: "connecting", retryCount: 0 });
      return;
    }
    // Board replication requires an authenticated app session. Legacy mode uses
    // the session cookie; scoped mode resolves a tenant-scoped JWT. Until signed
    // in, don't attempt it — a stale/absent session just 401s and loops (the
    // "Board sync setup failed: {}" spam after a session expires on refresh).
    // Surface a distinct "paused" state so the UI reads "waiting for sign-in"
    // rather than a hung "connecting". This effect re-runs when loginState flips
    // to "success" after (re-)sign-in, so sync resumes on its own.
    if (!isAuthenticated) {
      setConnectionStatus({ status: "paused", retryCount: 0 });
      return;
    }
    let cancelled = false;
    let runtimeAuthRecovery: Promise<void> | null = null;
    let runtimeAuthRetryCount = 0;
    let setupGeneration = 0;
    const effectAuthorizationEpoch = boardAuthorizationEpochRef.current;
    const isSetupCurrent = (
      generation: number,
      localDb?: PouchDB.Database,
      remoteDb?: PouchDB.Database,
    ) => !cancelled && generation === setupGeneration && isAuthenticated &&
      effectAuthorizationEpoch === boardAuthorizationEpochRef.current &&
      !(scopedCouchDbAuthEnabled && boardAuthorizationBlockedRef.current) &&
      (!localDb || localDbRef.current === localDb) &&
      (!remoteDb || remoteDbRef.current === remoteDb);

    const scheduleRetry = (nextRetryCount: number) => {
      if (cancelled) return;

      if (nextRetryCount > MAX_INITIAL_SESSION_RETRIES) {
        setConnectionStatus({
          status: "failed",
          retryCount: MAX_INITIAL_SESSION_RETRIES,
        });
        return;
      }

      retryCountRef.current = nextRetryCount;
      setConnectionStatus({
        status: "retrying",
        retryCount: nextRetryCount,
      });

      clearRetryTimeout();
      retryTimeoutRef.current = setTimeout(() => {
        void setup();
      }, getRetryDelay(nextRetryCount));
    };

    const recoverLiveSyncAuth = (
      error: unknown,
      localDb: PouchDB.Database,
      remoteDb: PouchDB.Database,
      failedSync: PouchDB.Replication.Sync<{}>,
      generation: number,
    ) => {
      if (!isBoardAuthError(error) || runtimeAuthRecovery) return;
      const status = (error as { status?: number } | null)?.status;
      if (scopedCouchDbAuthEnabled && status === 403) {
        if (!boardAuthorizationBlockedRef.current) {
          boardAuthorizationEpochRef.current += 1;
          boardAuthorizationKnownRef.current = false;
          boardAuthorizationBlockedRef.current = true;
          scheduleAuthorizationRetry();
        }
        syncRef.current = null;
        setDb(undefined);
        setConnectionStatus({ status: "paused", retryCount: 0 });
        void closeConnections();
        return;
      }

      const nextRetryCount = runtimeAuthRetryCount + 1;
      runtimeAuthRetryCount = nextRetryCount;
      setConnectionStatus({
        status: "retrying",
        retryCount: nextRetryCount,
      });

      runtimeAuthRecovery = (async () => {
        try {
          // /api/getDbSession renews the browser's CouchDB session cookie while
          // the app session is still valid. Recreate the live handle afterward;
          // PouchDB's failed handle will not reliably pick up the new cookie.
          await getBoardSession(scopedCouchDbAuthEnabled);

          if (
            !isSetupCurrent(generation, localDb, remoteDb) ||
            localDbRef.current !== localDb ||
            remoteDbRef.current !== remoteDb ||
            syncRef.current !== failedSync
          ) {
            return;
          }

          runtimeAuthRetryCount = 0;
          const restarted = await startLiveSync(localDb, remoteDb, generation);
          if (!restarted || !isSetupCurrent(generation, localDb, remoteDb)) return;
          setConnectionStatus({ status: "connected", retryCount: 0 });
        } catch (recoveryError) {
          if (!isSetupCurrent(generation, localDb, remoteDb)) return;

          if (isBoardAuthError(recoveryError)) {
            setDb(undefined);
            await closeConnections();
            setConnectionStatus({ status: "paused", retryCount: 0 });
            return;
          }

          if (nextRetryCount >= MAX_REPLICATION_AUTH_RETRIES) {
            setConnectionStatus({
              status: "failed",
              retryCount: nextRetryCount,
            });
            return;
          }

          scheduleRetry(nextRetryCount);
        } finally {
          runtimeAuthRecovery = null;
        }
      })();
    };

    const recoverClosedNativeDatabase = (
      error: unknown,
      localDb: PouchDB.Database,
      remoteDb: PouchDB.Database,
      failedSync: PouchDB.Replication.Sync<{}>,
      generation: number,
    ): boolean => {
      if (!isCapacitorNative() || !isClosedNativeSqliteDatabaseError(error)) {
        return false;
      }
      if (
        !isSetupCurrent(generation, localDb, remoteDb) ||
        localDbRef.current !== localDb ||
        remoteDbRef.current !== remoteDb ||
        syncRef.current !== failedSync
      ) {
        return true;
      }

      syncRef.current = null;
      setDb(undefined);
      const nextRetryCount = retryCountRef.current + 1;
      setConnectionStatus({ status: "retrying", retryCount: nextRetryCount });
      void closeConnections()
        .then(() => {
          if (!cancelled) scheduleRetry(nextRetryCount);
        })
        .catch((recoveryError) => {
          if (cancelled) return;
          console.error(
            "Could not release the closed local board database:",
            describeBoardSyncError(recoveryError),
          );
          scheduleRetry(nextRetryCount);
        });
      return true;
    };

    async function startLiveSync(
      localDb: PouchDB.Database,
      remoteDb: PouchDB.Database,
      generation: number,
    ) {
      const previous = syncReplicationRef.current;
      previous?.handle.cancel();
      if (previous) await previous.settled;
      if (!isSetupCurrent(generation, localDb, remoteDb)) return false;
      const replicationOptions = getReplicationOptions(isCapacitorNative()).boardLive;
      const liveSync = localDb.sync(remoteDb, {
        live: true,
        retry: true,
        ...replicationOptions,
        selector: { database },
      });
      syncRef.current = liveSync;
      syncReplicationRef.current = trackReplication(liveSync);
      liveSync
        .on("paused", () => {
          if (syncRef.current === liveSync) {
            setConnectionStatus({ status: "connected", retryCount: 0 });
          }
        })
        .on("active", () => {
          if (syncRef.current === liveSync) {
            setConnectionStatus({ status: "connected", retryCount: 0 });
          }
        })
        .on("denied", (error: unknown) => {
          if (syncRef.current !== liveSync) return;
          if (isBoardAuthError(error)) {
            recoverLiveSyncAuth(error, localDb, remoteDb, liveSync, generation);
            return;
          }
          setConnectionStatus({
            status: "failed",
            retryCount: retryCountRef.current,
          });
        })
        .on("error", (error: unknown) => {
          if (syncRef.current !== liveSync) return;
          if (recoverClosedNativeDatabase(error, localDb, remoteDb, liveSync, generation)) {
            return;
          }
          if (isBoardAuthError(error)) {
            recoverLiveSyncAuth(error, localDb, remoteDb, liveSync, generation);
            return;
          }
          setConnectionStatus({
            status: "retrying",
            retryCount: Math.max(retryCountRef.current, 1),
          });
        });
      return true;
    }

    const openController = new AbortController();
    const setup = async () => {
      const generation = ++setupGeneration;
      setupInProgressRef.current = true;
      clearRetryTimeout();
      clearAuthorizationRetryTimeout();
      setConnectionStatus({
        status: retryCountRef.current > 0 ? "retrying" : "connecting",
        retryCount: retryCountRef.current,
      });

      try {
        await closeConnections();
        if (!isSetupCurrent(generation)) return;
        await getBoardSession(scopedCouchDbAuthEnabled);

        if (!isSetupCurrent(generation)) return;

        const localDb = await createLocalPouchDatabase(
          `${BOARD_REMOTE_DB_NAME}-${database}`,
          { signal: openController.signal },
        );
        if (!isSetupCurrent(generation)) {
          await releaseLocalPouchDatabase(localDb.name, localDb);
          return;
        }
        const remoteDatabaseName = scopedCouchDbAuthEnabled
          ? getTenantBoardRemoteDbName(database)
          : BOARD_REMOTE_DB_NAME;
        const credentialScope = {
          churchId: churchId || "",
          accountId: couchDbAccountId,
          databaseKey: database,
        };
        if (!isSetupCurrent(generation)) {
          await releaseLocalPouchDatabase(localDb.name, localDb);
          return;
        }
        const remoteDb = new PouchDB(
          `${import.meta.env.VITE_COUCHDB_HOST}/${remoteDatabaseName}`,
          {
            fetch: scopedCouchDbAuthEnabled
              ? createScopedCouchDbFetch(credentialScope)
              : (url, options: RequestInit = {}) =>
                  fetch(url, { ...options, credentials: "include" }),
          },
        );

        localDbRef.current = localDb;
        remoteDbRef.current = remoteDb;

        const initialReplicationOptions = getReplicationOptions(isCapacitorNative()).board;
        const initialPull = trackReplication(remoteDb.replicate.to(localDb, {
          retry: false,
          ...initialReplicationOptions,
          selector: { database },
        }));
        initialPullRef.current = initialPull;
        await initialPull.result;
        if (initialPullRef.current === initialPull) initialPullRef.current = null;

        if (!isSetupCurrent(generation, localDb, remoteDb)) return;

        const started = await startLiveSync(localDb, remoteDb, generation);
        if (!started || !isSetupCurrent(generation, localDb, remoteDb)) return;

        setDb(localDb);
        retryCountRef.current = 0;
        authorizationRetryCountRef.current = 0;
        boardAuthorizationBlockedRef.current = false;
        clearAuthorizationRetryTimeout();
        setConnectionStatus({ status: "connected", retryCount: 0 });
      } catch (error) {
        if (!isSetupCurrent(generation)) return;
        setDb(undefined);
        await closeConnections();
        if (!isSetupCurrent(generation)) return;

        if (isBoardAuthError(error)) {
          // Session expired or the operator signed out. Retrying without a fresh
          // session is futile and just spams failures — pause and wait for
          // re-sign-in (loginState → "success") to re-run this effect.
          console.warn(
            "Board sync paused — sign in again to resume:",
            describeBoardSyncError(error),
          );
          retryCountRef.current = 0;
          if (scopedCouchDbAuthEnabled) {
            boardAuthorizationEpochRef.current += 1;
            boardAuthorizationKnownRef.current = false;
            boardAuthorizationBlockedRef.current = true;
            scheduleAuthorizationRetry();
          }
          setConnectionStatus({ status: "paused", retryCount: 0 });
          return;
        }

        console.error(
          "Board sync setup failed:",
          describeBoardSyncError(error),
        );
        scheduleRetry(retryCountRef.current + 1);
      } finally {
        if (setupGeneration === generation) setupInProgressRef.current = false;
      }
    };

    setup();

    return () => {
      cancelled = true;
      setupInProgressRef.current = false;
      openController.abort();
      clearRetryTimeout();
      clearAuthorizationRetryTimeout();
      void closeConnections();
      setDb(undefined);
    };
  }, [database, churchId, couchDbAccountId, isAuthenticated, retryNonce, clearRetryTimeout, clearAuthorizationRetryTimeout, closeConnections, scheduleAuthorizationRetry, scopedCouchDbAuthEnabled]);

  const value = useMemo(
    () => ({
      db: changesReadyDb === db ? db : undefined,
      status: connectionStatus.status,
      connectionStatus,
      subscribeToChanges,
      pullFromRemote,
      retryNow,
    }),
    [db, changesReadyDb, connectionStatus, pullFromRemote, retryNow, subscribeToChanges],
  );

  return (
    <BoardSyncContext.Provider value={value}>
      {children}
    </BoardSyncContext.Provider>
  );
};

export default BoardSyncProvider;
