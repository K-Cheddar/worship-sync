import { startItemCacheSync } from "../store/itemCacheSync";
import { resetItemCache } from "../store/allDocsSlice";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import PouchDB from "pouchdb-browser";
import {
  createLocalPouchDatabase,
  destroyLocalPouchDatabase,
  releaseLocalPouchDatabase,
} from "../utils/localPouchDatabase";
import { Cloudinary } from "@cloudinary/url-gen";
import { GlobalInfoContext, globalFireDbInfo } from "./globalInfo";
import { useLocation } from "react-router-dom";
import { useDispatch, useSelector } from "../hooks";
import { backoff } from "../utils/generalUtils";
import {
  isCapacitorNative,
} from "../utils/environment";
import { authenticatedApiFetchWithRecovery } from "../api/auth";
import { subscribeToNativeRecovery } from "../utils/nativeLifecycle";
import { CLOUDINARY_CLOUD_NAME } from "../utils/cloudinaryConfig";
import { MAX_INITIAL_SESSION_RETRIES, MAX_REPLICATION_AUTH_RETRIES } from "../constants";
import { seedOfflineGuestDatabase } from "../utils/offlineGuestSeed";
import {
  flushContentDatabaseBeforeTeardown,
  flushPendingItemMutationsForContentDatabase,
  getActiveContentDatabaseOwner,
  getContentDatabaseForOwner,
  setActiveContentDatabase,
} from "../store/deferredItemMutations";
import {
  trackContentReplication,
  beginContentDatabaseSession,
  type ContentReplicationActivity,
  hasSuccessfulInitialContentReplication,
  recordVerifiedInitialContentReplication,
  subscribeToContentActivity,
} from "../utils/contentReplicationActivity";
import { cancelBibleItemCleanupRetry } from "../utils/bibleItemCleanup";
import {
  clearDeniedContentDocuments,
  getDeniedContentDocumentIds,
  recordDeniedContentDocuments,
} from "../utils/deniedContentReplication";
import { getCouchDbAuthModeMismatch, getServerVersionInfo } from "../utils/versionUtils";
import {
  clearCouchDbCredentialScope,
  createScopedCouchDbFetch,
  ensureScopedCouchDbCredential,
  isScopedCouchDbAuthEnabled,
  setCouchDbCredentialScope,
  subscribeToCouchDbCredentialUpdates,
} from "../utils/couchDbCredentials";
import { BIBLE_DATABASE_NAME } from "../utils/couchDbCredentialTransport";

export type ConnectionStatus = {
  status: "connecting" | "retrying" | "failed" | "connected";
  retryCount: number;
  failureReason?: "push-too-large" | "replication" | "auth-mode";
  message?: string;
};

export const nextSyncBatchSize = (current: number) => Math.max(1, Math.floor(current / 2));
export const canRetrySync413 = (batchSize: number) => batchSize > 1;

export const describeControllerSyncError = (error: unknown) => {
  if (error && typeof error === "object") {
    const value = error as { status?: number; reason?: string; message?: string; name?: string };
    return value.reason || value.message || value.name || (value.status ? `HTTP ${value.status}` : "Unknown replication error");
  }
  return String(error);
};

type ControllerInfoContextType = {
  db: PouchDB.Database | undefined;
  bootstrapReady: boolean;
  canCreateBootstrapDocuments: () => boolean;
  bibleDb: PouchDB.Database | undefined;
  cloud: Cloudinary;
  updater: EventTarget;
  /** True while `loginState === "guest"` (local demo DB; no remote sync). */
  isGuestSession: boolean;
  isMobile: boolean;
  isPhone: boolean;
  dbProgress: number;
  bibleDbProgress: number;
  connectionStatus: ConnectionStatus;
  setIsMobile: (val: boolean) => void;
  setIsPhone: (val: boolean) => void;
  logout: () => Promise<void>;
  login: ({
    email,
    password,
  }: {
    email: string;
    password: string;
  }) => Promise<void>;
  pullFromRemote: () => void;
};

export const ControllerInfoContext =
  createContext<ControllerInfoContextType | null>(null);

export let globalDb: PouchDB.Database | undefined = undefined;
export let globalBibleDb: PouchDB.Database | undefined = undefined;
export let globalBroadcastRef: BroadcastChannel | undefined = undefined;

export const setGlobalContentDatabase = (
  databaseInstance: PouchDB.Database | undefined,
  scope?: { databaseKey: string; churchId: string; accountId?: string },
) => {
  if (!databaseInstance || !scope) {
    const previousOwner = getActiveContentDatabaseOwner();
    if (previousOwner) {
      flushPendingItemMutationsForContentDatabase(previousOwner.scopeId);
    }
    globalDb = databaseInstance;
    setActiveContentDatabase(null);
    return;
  }

  const databaseKey = scope.databaseKey.toLowerCase();
  const churchId = scope.churchId || "";
  const accountId = scope.accountId || "anonymous";
  const scopeId = JSON.stringify([
    churchId,
    accountId,
    databaseKey,
    databaseInstance.name,
  ]);
  const owner = { scopeId, databaseKey, churchId, accountId };
  const previousOwner = getActiveContentDatabaseOwner();
  if (
    previousOwner &&
    (previousOwner.scopeId !== owner.scopeId ||
      getContentDatabaseForOwner(previousOwner) !== databaseInstance)
  ) {
    flushPendingItemMutationsForContentDatabase(previousOwner.scopeId);
  }
  globalDb = databaseInstance;
  setActiveContentDatabase(owner, databaseInstance);
};

type CleanupMaintenanceState = {
  lastStartedAt: number;
  running?: Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
  abortController?: AbortController;
  consecutiveFailures: number;
  rerunRequested: boolean;
  cancelled: boolean;
};
const cleanupMaintenanceRuns = new WeakMap<PouchDB.Database, CleanupMaintenanceState>();
export const cancelSongV2CleanupMaintenance = (db: PouchDB.Database | undefined) => {
  if (!db) return;
  const state = cleanupMaintenanceRuns.get(db);
  if (!state || state.cancelled) return;
  state.cancelled = true;
  state.rerunRequested = false;
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = undefined;
  }
  state.abortController?.abort();
};
export const scheduleSongV2CleanupMaintenance = (db: PouchDB.Database, force = false) => {
  const state = cleanupMaintenanceRuns.get(db) ?? {
    lastStartedAt: 0,
    consecutiveFailures: 0,
    rerunRequested: false,
    cancelled: false,
  };
  cleanupMaintenanceRuns.set(db, state);
  const isActive = () => !state.cancelled && cleanupMaintenanceRuns.get(db) === state;

  const scheduleAfter = (delay: number) => {
    if (!isActive()) return;
    if (state.timer) return;
    state.timer = setTimeout(() => {
      state.timer = undefined;
      if (!isActive()) return;
      scheduleSongV2CleanupMaintenance(db, true);
    }, delay);
  };
  const retryDelay = () => Math.min(30_000 * 2 ** Math.min(state.consecutiveFailures - 1, 4), 300_000);

  if (!isActive()) return;
  if (state.running) {
    state.rerunRequested = true;
    return;
  }
  if (state.timer) {
    if (!force) return;
    clearTimeout(state.timer);
    state.timer = undefined;
  }
  const throttleRemaining = 30_000 - (Date.now() - state.lastStartedAt);
  if (!force && throttleRemaining > 0) {
    scheduleAfter(throttleRemaining);
    return;
  }
  state.lastStartedAt = Date.now();
  const abortController = new AbortController();
  state.abortController = abortController;
  state.running = import("../utils/songV2Writer")
    .then(({ reconcilePendingSongV2Cleanup }) => {
      if (!isActive() || abortController.signal.aborted) return undefined;
      return reconcilePendingSongV2Cleanup(db, 20, abortController.signal);
    })
    .then((result) => {
      if (!isActive() || abortController.signal.aborted || result?.cancelled) return;
      if (!result) return;
      if (result.quarantined.length) {
        console.warn("Song cleanup records were quarantined after their target revisions changed:", result.quarantined);
      }
      if (result.cleanupErrors.length) {
        console.error("Song cleanup maintenance left records for a later retry:", result.cleanupErrors);
      }
      state.consecutiveFailures = result.cleanupErrors.length ? state.consecutiveFailures + 1 : 0;
      if (result.cleanupErrors.length) scheduleAfter(retryDelay());
      else if (result.hasMore) scheduleAfter(250);
    })
    .catch((error) => {
      if (!isActive() || abortController.signal.aborted) return;
      state.consecutiveFailures += 1;
      console.error("Could not run song cleanup maintenance:", error);
      scheduleAfter(retryDelay());
    })
    .finally(() => {
      if (cleanupMaintenanceRuns.get(db) !== state) return;
      state.running = undefined;
      state.abortController = undefined;
      if (isActive() && state.rerunRequested) {
        state.rerunRequested = false;
        scheduleAfter(0);
      }
    });
};

const DEMO_DATABASE_KEY = "demo";
const GUEST_DATABASE_NAME = "worship-sync-demo-guest";

export const updateGlobalBroadcast = (database: string) => {
  if (globalBroadcastRef) {
    globalBroadcastRef.close();
  }
  globalBroadcastRef = new BroadcastChannel(`worship-sync-${database}-updates`);
};

export type CouchResponse = {
  success: boolean;
  message: string;
};

const cloud = new Cloudinary({
  cloud: {
    cloudName: CLOUDINARY_CLOUD_NAME,
    apiKey: import.meta.env.VITE_CLOUDINARY_KEY,
    apiSecret: import.meta.env.VITE_CLOUDINARY_SECRET,
  },
});

let pendingMax = 0;

const ControllerInfoProvider = ({ children }: any) => {
  const [db, setDb] = useState<PouchDB.Database | undefined>(undefined);
  const [closedContentDatabaseRequest, setClosedContentDatabaseRequest] = useState<{
    database: PouchDB.Database;
    sessionKey: string;
  } | undefined>(undefined);
  const closedContentDatabaseRequestRef = useRef<typeof closedContentDatabaseRequest>(undefined);
  const guestDatabaseRecoverySessionRef = useRef<string | null>(null);
  const contentDbRef = useRef<PouchDB.Database | undefined>(db);
  contentDbRef.current = db;
  const [bibleDb, setBibleDb] = useState<PouchDB.Database | undefined>(
    undefined
  );
  const [dbProgress, setDbProgress] = useState(0);
  const [bibleDbProgress, setBibleDbProgress] = useState(0);
  const [isMobile, setIsMobile] = useState(false);
  const [isPhone, setIsPhone] = useState(false);
  const [isDbSetup, setIsDbSetup] = useState(false);
  const [isBibleDbSetup, setIsBibleDbSetup] = useState(false);
  const [bibleSetupRetryNonce, setBibleSetupRetryNonce] = useState(0);
  const [hasCouchSession, setHasCouchSession] = useState(false);
  const [hasCheckedSession, setHasCheckedSession] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>({
    status: "connecting",
    retryCount: 0,
  });

  const location = useLocation();
  const dispatch = useDispatch();
  // A full Redux session reset retires the feed even if the database name is unchanged.
  const cacheSession = useSelector((state) => state.allDocs.session);

  const { database, churchId, userId, loginState, logout, setLoginState, login } =
    useContext(GlobalInfoContext) || {};

  const isAuthenticatedSession = loginState === "success";
  const isGuestSession = loginState === "guest";
  const isLoginAuthSurface =
    location.pathname === "/login" ||
    location.pathname.startsWith("/login/");
  const shouldInitializeControllerData =
    (isAuthenticatedSession || isGuestSession) &&
    location.pathname !== "/" &&
    !isLoginAuthSurface;
  const activeDatabaseKey = (database || DEMO_DATABASE_KEY).toLowerCase();
  const scopedCouchDbAuthEnabled = isScopedCouchDbAuthEnabled();
  const broadcastDatabaseKey = isGuestSession
    ? `${DEMO_DATABASE_KEY}-guest`
    : activeDatabaseKey;
  const databaseSessionKey = JSON.stringify([churchId || "", userId || "", broadcastDatabaseKey]);
  const contentAccountId = userId || (isGuestSession ? "guest" : "anonymous");
  const databaseSessionRef = useRef(databaseSessionKey);
  databaseSessionRef.current = databaseSessionKey;
  const dbSessionRef = useRef<string | null>(null);
  const activeDatabaseKeyRef = useRef(activeDatabaseKey);
  activeDatabaseKeyRef.current = activeDatabaseKey;

  useEffect(() => {
    if (!scopedCouchDbAuthEnabled || !isAuthenticatedSession || isGuestSession) {
      clearCouchDbCredentialScope();
      return;
    }
    const scope = {
      churchId: churchId || "",
      accountId: contentAccountId,
      databaseKey: activeDatabaseKey,
    };
    setCouchDbCredentialScope(scope);
    return () => clearCouchDbCredentialScope();
  }, [
    scopedCouchDbAuthEnabled,
    isAuthenticatedSession,
    isGuestSession,
    churchId,
    contentAccountId,
    activeDatabaseKey,
  ]);

  // Update broadcast channel when database changes
  useEffect(() => {
    if (broadcastDatabaseKey) {
      updateGlobalBroadcast(broadcastDatabaseKey);
    }
  }, [broadcastDatabaseKey]);

  /** Which local PouchDB name we should be using; stable through loading/error so guest DB stays valid until sign-in finishes. */
  const [localDbIdentity, setLocalDbIdentity] = useState<string | null>(null);

  useEffect(() => {
    if (loginState === "guest") {
      setLocalDbIdentity(databaseSessionKey);
    } else if (loginState === "success") {
      setLocalDbIdentity(databaseSessionKey);
    } else if (loginState === "loading" || loginState === "error") {
      // keep prior identity during sign-in attempts and recoverable errors
    } else {
      setLocalDbIdentity(null);
    }
  }, [loginState, databaseSessionKey]);

  useEffect(() => {
    const expectedName = isGuestSession ? GUEST_DATABASE_NAME : `worship-sync-${activeDatabaseKey}`;
    if (!db || db.name !== expectedName || dbSessionRef.current !== databaseSessionKey || !(isGuestSession || isAuthenticatedSession)) {
      dispatch(resetItemCache());
      return;
    }
    const onClosedDatabase = isCapacitorNative()
      ? () => {
        if (
          databaseSessionRef.current !== databaseSessionKey ||
          dbSessionRef.current !== databaseSessionKey ||
          contentDbRef.current !== db
        ) {
          return;
        }
        if (closedContentDatabaseRequestRef.current?.database === db) return;
        const request = { database: db, sessionKey: databaseSessionKey };
        closedContentDatabaseRequestRef.current = request;
        setClosedContentDatabaseRequest(request);
      }
      : undefined;
    return startItemCacheSync(db, dispatch, { onClosedDatabase });
  }, [db, activeDatabaseKey, databaseSessionKey, cacheSession, isGuestSession, isAuthenticatedSession, dispatch]);

  const updater = useRef(new EventTarget());
  const syncRef = useRef<any>(null);
  const contentSyncActivityRef = useRef<ContentReplicationActivity | null>(null);
  const initialContentReplicationActivityRef =
    useRef<ContentReplicationActivity | null>(null);
  const manualContentPullRef = useRef<any>(null);
  const manualContentPullActivityRef =
    useRef<ContentReplicationActivity | null>(null);
  const syncGenerationRef = useRef(0);
  const syncBatchSizeRef = useRef(40);
  const remoteDbRef = useRef<PouchDB.Database | null>(null);
  const syncRetryRef = useRef(0);
  const replicateRetryRef = useRef(0);
  const replicateRef = useRef<any>(null);
  const bibleSyncRef = useRef<any>(null);
  const bibleSyncRetryRef = useRef(0);
  const bibleReplicateRetryRef = useRef(0);
  const bibleReplicateRef = useRef<any>(null);
  const bibleRemoteDbRef = useRef<PouchDB.Database | null>(null);
  const bibleSetupSessionRef = useRef<string | null>(null);
  const bibleSetupGenerationRef = useRef(0);
  const bibleAuthorizationRetryBlockedRef = useRef(false);
  const bibleLocalInitRetryCountRef = useRef(0);
  const bibleLocalInitRetryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialSessionRetryRef = useRef(0);
  const prevLocalDbIdentityRef = useRef<string | null>(null);

  useEffect(() => {
    const request = closedContentDatabaseRequest;
    if (!request) return;

    const clearRequest = () => {
      if (closedContentDatabaseRequestRef.current !== request) return;
      closedContentDatabaseRequestRef.current = undefined;
      setClosedContentDatabaseRequest((current) => current === request ? undefined : current);
    };

    if (db === request.database) {
      cancelSongV2CleanupMaintenance(request.database);
      syncGenerationRef.current += 1;
      syncRef.current?.cancel();
      syncRef.current = null;
      replicateRef.current?.cancel();
      replicateRef.current = null;
      manualContentPullRef.current?.cancel();
      manualContentPullRef.current = null;
      contentSyncActivityRef.current?.release();
      contentSyncActivityRef.current = null;
      initialContentReplicationActivityRef.current?.release();
      initialContentReplicationActivityRef.current = null;
      manualContentPullActivityRef.current?.release();
      manualContentPullActivityRef.current = null;
      setGlobalContentDatabase(undefined);
      contentDbRef.current = undefined;
      setDb(undefined);
      setDbProgress(0);
      return;
    }

    let active = true;
    void releaseLocalPouchDatabase(request.database.name, request.database)
      .catch((error) => console.error("Could not release the closed local database:", error))
      .then(() => {
        if (!active) return;
        const requestSessionIsCurrent =
          databaseSessionRef.current === request.sessionKey &&
          dbSessionRef.current === request.sessionKey &&
          (isGuestSession || isAuthenticatedSession);
        if (requestSessionIsCurrent) {
          if (isGuestSession) guestDatabaseRecoverySessionRef.current = request.sessionKey;
          setIsDbSetup(false);
        }
        clearRequest();
      });

    return () => {
      active = false;
    };
  }, [closedContentDatabaseRequest, db, databaseSessionKey, isAuthenticatedSession, isGuestSession]);

  const getCouchSession = useCallback(async (canCommit: () => boolean = () => true) => {
    const sessionAtRequest = databaseSessionKey;
    const mayCommit = () =>
      databaseSessionRef.current === sessionAtRequest && canCommit();
    if (scopedCouchDbAuthEnabled) {
      try {
        await ensureScopedCouchDbCredential({
          churchId: churchId || "",
          accountId: contentAccountId,
          databaseKey: activeDatabaseKey,
        });
        if (mayCommit()) setHasCouchSession(true);
        return true;
      } catch (error) {
        if (mayCommit()) setHasCouchSession(false);
        if (!(error instanceof Error && error.name === "CouchDbCredentialScopeChangedError")) {
          console.error("Could not acquire scoped CouchDB credentials:", error instanceof Error ? error.message : "request failed");
        }
        return false;
      }
    }
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30000); // 30s timeout

    try {
      const response = await authenticatedApiFetchWithRecovery("api/getDbSession", {
        method: "GET",
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      // Check if response is actually JSON
      const contentType = response.headers.get("content-type");
      if (!contentType || !contentType.includes("application/json")) {
        console.warn("getCouchSession: Response is not JSON, skipping");
        return false;
      }

      const data = await response.json();
      if (mayCommit()) setHasCouchSession(data.success);
      return data.success;
    } catch (error: any) {
      clearTimeout(timeoutId);
      // Network error (server down, no internet, timeout)
      if (error.name === "AbortError" || error.name === "TypeError") {
        console.error("getCouchSession: Network error or timeout:", error);
      } else {
        console.error("getCouchSession: Error fetching session:", error);
      }
      return false;
    }
  }, [scopedCouchDbAuthEnabled, churchId, contentAccountId, activeDatabaseKey, databaseSessionKey]);

  const syncDb = useCallback(
    (localDb: PouchDB.Database, remoteDb: PouchDB.Database, churchKey: string) => {
      contentSyncActivityRef.current?.release();
      const syncActivity = trackContentReplication(localDb.name);
      contentSyncActivityRef.current = syncActivity;
      syncRef.current?.cancel();
      syncRef.current = null;
      const generation = ++syncGenerationRef.current;
      let authRecovery: Promise<void> | null = null;
      let startAttempt: Promise<void> | null = null;

      const startLiveSync = () => {
        if (
          generation !== syncGenerationRef.current ||
          activeDatabaseKeyRef.current !== churchKey
        ) return;
        if (startAttempt) return;
        startAttempt = (async () => {
          const pendingIds = await getDeniedContentDocumentIds(localDb);
          if (pendingIds.length) {
            const deniedIds = new Set<string>();
            let unscopedFailure = false;
            const rememberDeniedId = (error: any) => {
              const documentId = error?.id || error?.doc?._id;
              if (typeof documentId === "string" && documentId) deniedIds.add(documentId);
              else unscopedFailure = true;
            };
            const targetedRetry = localDb.replicate.to(remoteDb, {
              retry: false,
              doc_ids: pendingIds,
              batch_size: 50,
            }).on("denied", (error: any) => {
              rememberDeniedId(error);
            });
            const retryResult: any = await targetedRetry;
            for (const error of retryResult?.errors || []) {
              rememberDeniedId(error);
            }
            await clearDeniedContentDocuments(
              localDb,
              pendingIds.filter((documentId) => !unscopedFailure && !deniedIds.has(documentId)),
            );
            if (deniedIds.size) {
              const documentId = deniedIds.values().next().value;
              setConnectionStatus({
                status: "failed",
                retryCount: syncRetryRef.current,
                failureReason: "replication",
                message: `CouchDB still denies a local content change${documentId ? ` (${documentId})` : ""}. It remains saved on this device and will be retried when content permission is available.`,
              });
              syncActivity.release();
              return;
            }
          }
          if (
            generation !== syncGenerationRef.current ||
            activeDatabaseKeyRef.current !== churchKey
          ) return;
          const liveSync = localDb.sync(remoteDb, {
            retry: true,
            live: true,
            selector: { _id: { $ne: "media" } },
            batch_size: syncBatchSizeRef.current,
            batches_limit: 5,
          });
          syncRef.current = liveSync;
          liveSync
          .on("change", (event) => {
            if (event.direction === "pull") {
              updater.current.dispatchEvent(
                new CustomEvent("update", { detail: event.change.docs })
              );
              if ((event.change.docs as Array<{ docType?: string }> | undefined)
                ?.some((doc) => doc.docType === "song-v2-cleanup" || doc.docType === "song-v2-cleanup-discovery")) {
                scheduleSongV2CleanupMaintenance(localDb);
              }
            }
          })
          .on("active", () => {
            syncActivity.setBusy(true);
            if (syncRef.current === liveSync) {
              setConnectionStatus({ status: "connected", retryCount: syncRetryRef.current });
            }
          })
          .on("paused", (error?: unknown) => {
            syncActivity.setBusy(Boolean(error));
            if (syncRef.current === liveSync) {
              if (error) {
                setConnectionStatus((current) => current.status === "failed"
                  ? current
                  : { status: "retrying", retryCount: Math.max(syncRetryRef.current, 1) });
              } else {
                syncRetryRef.current = 0;
                setConnectionStatus({ status: "connected", retryCount: 0 });
              }
            }
          })
          .on("denied", (error: any) => {
            syncActivity.setBusy(true);
            if (error?.status === 401) {
              void handleSyncError(error, liveSync);
              return;
            }
            const documentId = error?.id || error?.doc?._id;
            if (typeof documentId === "string" && documentId) {
              void recordDeniedContentDocuments(localDb, [documentId]).catch((queueError) => {
                console.error("Could not queue a denied local content change for retry:", describeControllerSyncError(queueError));
              });
            }
            if (syncRef.current === liveSync) {
              syncRef.current = null;
              liveSync.cancel();
              setConnectionStatus({
                status: "failed",
                retryCount: syncRetryRef.current,
                failureReason: "replication",
                message: `CouchDB denied a local content change${documentId ? ` (${documentId})` : ""}. The change is still saved on this device and queued for retry when content permission is available.`,
              });
            }
          })
          .on("error", (error: any) => {
            syncActivity.setBusy(true);
            void handleSyncError(error, liveSync);
          })
          .on("complete", () => {
            syncActivity.release();
          });
        })().catch((error) => {
          if (
            generation === syncGenerationRef.current &&
            activeDatabaseKeyRef.current === churchKey
          ) {
            syncActivity.release();
            setConnectionStatus({
              status: "failed",
              retryCount: syncRetryRef.current,
              failureReason: "replication",
              message: `Sync stopped while retrying a saved content change: ${describeControllerSyncError(error)}. Local data was kept.`,
            });
          }
        }).finally(() => {
          startAttempt = null;
        });
      };

      const handleSyncError = async (error: any, failedSync: any) => {
        if (syncRef.current !== failedSync) return;
        if (error?.status === 413) {
          if (!canRetrySync413(syncBatchSizeRef.current)) {
            syncRef.current = null;
            failedSync.cancel();
            const message = "Sync is blocked because one database document is too large to upload. Local changes remain on this device and may not reach other devices. Contact support before continuing.";
            console.error(
              "Controller replication blocked by HTTP 413 at batch_size 1; an individual document is likely too large.",
              error,
            );
            setConnectionStatus({ status: "failed", retryCount: 0, failureReason: "push-too-large", message });
            return;
          }
          syncBatchSizeRef.current = nextSyncBatchSize(syncBatchSizeRef.current);
          syncRef.current = null;
          failedSync.cancel();
          console.warn(
            "Controller replication received HTTP 413; retrying with smaller batch_size:",
            syncBatchSizeRef.current,
          );
          setConnectionStatus({ status: "retrying", retryCount: 0 });
          startLiveSync();
          return;
        }

        if (error?.status === 401) {
          if (authRecovery) return authRecovery;
          syncRef.current = null;
          failedSync.cancel();
          const retryCount = syncRetryRef.current + 1;
          syncRetryRef.current = retryCount;
          setHasCouchSession(false);
          setConnectionStatus({ status: "retrying", retryCount });
          authRecovery = (async () => {
            const success = await getCouchSession(() =>
              generation === syncGenerationRef.current &&
              activeDatabaseKeyRef.current === churchKey,
            );
            if (
              generation !== syncGenerationRef.current ||
              activeDatabaseKeyRef.current !== churchKey
            ) return;
            if (syncRef.current !== null) return;
            if (!success) {
              if (retryCount >= MAX_REPLICATION_AUTH_RETRIES) {
                const message = "Sync could not renew the server session. Sign in again to resume syncing.";
                setConnectionStatus({ status: "failed", retryCount, failureReason: "replication", message });
                return;
              }
              await backoff(retryCount);
              if (
                generation !== syncGenerationRef.current ||
                activeDatabaseKeyRef.current !== churchKey
              ) return;
              if (syncRef.current === null) startLiveSync();
              return;
            }
            syncRetryRef.current = 0;
            startLiveSync();
          })().finally(() => {
            authRecovery = null;
          });
          return authRecovery;
        }

        syncRef.current = null;
        failedSync.cancel();
        const detail = describeControllerSyncError(error);
        console.error("Controller replication stopped:", detail);
        setConnectionStatus({
          status: "failed",
          retryCount: syncRetryRef.current,
          failureReason: "replication",
          message: `Sync stopped: ${detail}. Check your connection and reload to try again.`,
        });
      };

      startLiveSync();
    },
    [getCouchSession]
  );

  const pullFromRemote = useCallback(() => {
    const remote = remoteDbRef.current;
    if (!db || !remote || !isAuthenticatedSession) return;
    manualContentPullRef.current?.cancel();
    manualContentPullActivityRef.current?.release();
    const activity = trackContentReplication(db.name);
    manualContentPullActivityRef.current = activity;
    const pull = remote
      .replicate.to(db, { retry: false, selector: { _id: { $ne: "media" } } })
      .on("change", (info: any) => {
        if (info.docs?.length) {
          updater.current.dispatchEvent(
            new CustomEvent("update", { detail: info.docs })
          );
        }
      })
      .on("complete", () => {
        activity.release();
        if (manualContentPullActivityRef.current === activity) {
          manualContentPullActivityRef.current = null;
          manualContentPullRef.current = null;
        }
      })
      .on("error", () => {
        activity.release();
        if (manualContentPullActivityRef.current === activity) {
          manualContentPullActivityRef.current = null;
          manualContentPullRef.current = null;
        }
      });
    manualContentPullRef.current = pull;
  }, [db, isAuthenticatedSession]);

  const bibleSyncDb = useCallback(
    (localDb: PouchDB.Database, remoteDb: PouchDB.Database, isCurrentSetup: () => boolean) => {
      bibleSyncRef.current?.cancel();

      bibleSyncRef.current = remoteDb
        .replicate.to(localDb, {
          live: true,
          retry: true,
          batch_size: 1000,
          batches_limit: 25,
        })
        .on("error", async (error: any) => {
          if (!isCurrentSetup()) return;
          if (error.status === 401 || error.status === 403) {
            if (scopedCouchDbAuthEnabled) {
              setBibleDb(localDb);
              setBibleDbProgress(100);
              setIsBibleDbSetup(true);
              // Scoped fetch already performs bounded 401 recovery. A denied
              // Bible pull must never invalidate church content authorization.
              if (error.status === 403) bibleSyncRef.current?.cancel();
              return;
            }
            setConnectionStatus({ status: "retrying", retryCount: bibleSyncRetryRef.current + 1 });
            setHasCouchSession(false);
            const success = await getCouchSession(isCurrentSetup);
            if (!isCurrentSetup()) return;
            if (!success) {
              bibleSyncRetryRef.current++;
              if (bibleSyncRetryRef.current > MAX_REPLICATION_AUTH_RETRIES) {
                setConnectionStatus({ status: "failed", retryCount: bibleSyncRetryRef.current });
                return;
              }
              await backoff(bibleSyncRetryRef.current);
            } else {
              bibleSyncRetryRef.current = 0;
            }
          }
        });
    },
    [getCouchSession, scopedCouchDbAuthEnabled]
  );

  useEffect(() => {
    const attemptSession = async () => {
      if (isGuestSession && shouldInitializeControllerData) {
        if (
          !hasCheckedSession ||
          !hasCouchSession ||
          connectionStatus.status !== "connected"
        ) {
          initialSessionRetryRef.current = 0;
          setHasCouchSession(true);
          setConnectionStatus({ status: "connected", retryCount: 0 });
          setHasCheckedSession(true);
        }
        return;
      }

      if (shouldInitializeControllerData && !hasCheckedSession && !isGuestSession) {
        setConnectionStatus({ status: "connecting", retryCount: 0 });
        const sessionAtCheck = databaseSessionKey;
        const serverVersion = await getServerVersionInfo();
        if (databaseSessionRef.current !== sessionAtCheck) return;
        if (serverVersion) {
          const expectedMode = scopedCouchDbAuthEnabled ? "scoped" : "legacy";
          const mismatch = getCouchDbAuthModeMismatch(expectedMode, serverVersion.couchDbAuthMode);
          if (mismatch) {
            setConnectionStatus({
              status: "failed",
              retryCount: 0,
              failureReason: "auth-mode",
              message: mismatch,
            });
            setHasCheckedSession(true);
            return;
          }
        }
        const success = await getCouchSession();

        if (!success) {
          initialSessionRetryRef.current++;

          if (initialSessionRetryRef.current <= MAX_INITIAL_SESSION_RETRIES) {
            setConnectionStatus({
              status: "retrying",
              retryCount: initialSessionRetryRef.current,
            });
            // Start at 5 seconds (base=5000ms), grow exponentially, cap at 30 seconds
            await backoff(initialSessionRetryRef.current, 5000, 30000);
            attemptSession();
          } else {
            console.error(
              `Failed to establish session after ${MAX_INITIAL_SESSION_RETRIES} attempts. Server may be down.`
            );
            setConnectionStatus({
              status: "failed",
              retryCount: MAX_INITIAL_SESSION_RETRIES,
            });
            setHasCheckedSession(true);
          }
        } else {
          // Success! Reset retry counter and mark as checked
          initialSessionRetryRef.current = 0;
          setConnectionStatus({ status: "connected", retryCount: 0 });
          setHasCheckedSession(true);
        }
      }
    };

    attemptSession();
  }, [
    connectionStatus.status,
    databaseSessionKey,
    getCouchSession,
    scopedCouchDbAuthEnabled,
    hasCheckedSession,
    hasCouchSession,
    isGuestSession,
    shouldInitializeControllerData,
  ]);

  useEffect(() => {
    if (!scopedCouchDbAuthEnabled || !isAuthenticatedSession || isGuestSession) return;
    return subscribeToCouchDbCredentialUpdates((update) => {
      const sameSession = update.scope.churchId === (churchId || "") &&
        update.scope.accountId === contentAccountId &&
        String(update.scope.databaseKey || "").toLowerCase() === activeDatabaseKey;
      if (!sameSession) return;
      const hasBibleAccess = update.authorizedDatabases.includes(BIBLE_DATABASE_NAME);
      if (!hasBibleAccess) {
        bibleAuthorizationRetryBlockedRef.current = true;
        bibleReplicateRef.current?.cancel();
        bibleReplicateRef.current = null;
        return;
      }
      if (bibleAuthorizationRetryBlockedRef.current) {
        bibleAuthorizationRetryBlockedRef.current = false;
        bibleSetupSessionRef.current = null;
        setIsBibleDbSetup(false);
        setBibleSetupRetryNonce((current) => current + 1);
      }
    });
  }, [scopedCouchDbAuthEnabled, isAuthenticatedSession, isGuestSession, churchId, contentAccountId, activeDatabaseKey]);

  // Reset retry counter when login state or database changes
  useEffect(() => {
    if (isGuestSession) return;
    initialSessionRetryRef.current = 0;
    setHasCheckedSession(false);
    setHasCouchSession(false);
    setConnectionStatus({ status: "connecting", retryCount: 0 });
  }, [loginState, activeDatabaseKey, isGuestSession]);

  useEffect(() => {
    let cancelled = false;
    const databaseOpenController = new AbortController();
    const setupDb = async () => {
      const sessionAtStart = databaseSessionKey;
      const isCurrentSession = () => !cancelled && databaseSessionRef.current === sessionAtStart;
      try {
        const dbName = isGuestSession
          ? GUEST_DATABASE_NAME
          : `worship-sync-${activeDatabaseKey}`;

        if (isGuestSession) {
          setDbProgress(0);
          const preserveGuestDatabase = guestDatabaseRecoverySessionRef.current === sessionAtStart;
          if (!preserveGuestDatabase) {
            try {
              await destroyLocalPouchDatabase(GUEST_DATABASE_NAME);
            } catch (error) {
              // Ignore "missing database" and continue with a fresh setup.
            }
          }

          const localDb = await createLocalPouchDatabase(dbName, { signal: databaseOpenController.signal });
          if (!preserveGuestDatabase) {
            try {
              await seedOfflineGuestDatabase(localDb);
            } catch (error) {
              await releaseLocalPouchDatabase(dbName, localDb);
              throw error;
            }
          }
          if (!isCurrentSession()) {
            await releaseLocalPouchDatabase(dbName, localDb);
            return;
          }
          if (preserveGuestDatabase) guestDatabaseRecoverySessionRef.current = null;
          dbSessionRef.current = sessionAtStart;
          setDbProgress(100);
          contentDbRef.current = localDb;
          setDb(localDb);
          setIsDbSetup(true);
          setGlobalContentDatabase(localDb, {
            databaseKey: broadcastDatabaseKey,
            churchId: globalFireDbInfo.churchId || "",
            accountId: contentAccountId,
          });
          scheduleSongV2CleanupMaintenance(localDb, true);
          if (broadcastDatabaseKey) {
            updateGlobalBroadcast(broadcastDatabaseKey);
          }
          return;
        }

        // Wrap PouchDB initialization in try-catch to handle IndexedDB errors
        let localDb: PouchDB.Database;
        try {
          localDb = await createLocalPouchDatabase(dbName, { signal: databaseOpenController.signal });
        } catch (dbError: any) {
          console.error("Error creating local PouchDB:", dbError);
          // If IndexedDB fails, try to handle it gracefully
          if (!isCapacitorNative() && (dbError.name === "IndexedDBError" || dbError.message?.includes("IndexedDB"))) {
            console.error("IndexedDB error detected. This may be due to browser storage issues.");
            // Try to clear and retry once
            try {
              // Wait a bit and retry
              await new Promise(resolve => setTimeout(resolve, 1000));
              localDb = await createLocalPouchDatabase(dbName, { signal: databaseOpenController.signal });
            } catch (retryError) {
              console.error("Failed to create PouchDB after retry:", retryError);
              // Set error state or show user notification
              setDbProgress(0);
              return;
            }
          } else {
            throw dbError;
          }
        }

        if (!isCurrentSession()) {
          await releaseLocalPouchDatabase(dbName, localDb);
          return;
        }
        // Local content is usable offline while the initial remote pull retries.
        dbSessionRef.current = sessionAtStart;
        setGlobalContentDatabase(localDb, {
          databaseKey: activeDatabaseKey,
          churchId: churchId || "",
          accountId: contentAccountId,
        });
        setDb(localDb);
        setIsDbSetup(true);

      } catch (error) {
        if (!isCurrentSession()) return;
        console.error("Error in setupDb:", error);
        setDbProgress(0);
      }
    };
    if (shouldInitializeControllerData && !isDbSetup) void setupDb();
    return () => {
      cancelled = true;
      databaseOpenController.abort();
    };
  }, [shouldInitializeControllerData, databaseSessionKey, churchId, activeDatabaseKey, broadcastDatabaseKey, contentAccountId, isGuestSession, isDbSetup]);

  const initialRemoteDatabaseRef = useRef<PouchDB.Database | null>(null);
  useEffect(
    () =>
      subscribeToNativeRecovery(() => {
        if (!isAuthenticatedSession || isGuestSession) return;
        initialRemoteDatabaseRef.current = null;
        syncRef.current?.cancel();
        syncRef.current = null;
        replicateRef.current?.cancel();
        setHasCheckedSession(false);
        setHasCouchSession(false);
      }),
    [isAuthenticatedSession, isGuestSession],
  );
  const contentDatabaseSessionRef = useRef<
    ReturnType<typeof beginContentDatabaseSession> | null
  >(null);
  const canCreateBootstrapDocuments = useCallback(() => {
    if (!isAuthenticatedSession && !isGuestSession) return false;
    if (!db || globalDb !== db || databaseSessionRef.current !== databaseSessionKey || dbSessionRef.current !== databaseSessionKey) return false;
    if (isGuestSession) return true;
    const session = contentDatabaseSessionRef.current;
    return Boolean(session && hasSuccessfulInitialContentReplication(db.name, session.token));
  }, [db, databaseSessionKey, isGuestSession, isAuthenticatedSession]);
  const bootstrapReady = useSyncExternalStore(
    subscribeToContentActivity,
    canCreateBootstrapDocuments,
    () => false,
  );
  useEffect(() => {
    if (!db || !isAuthenticatedSession || dbSessionRef.current !== databaseSessionKey) {
      return;
    }
    const localDb = db;
    const contentDatabaseSession = beginContentDatabaseSession(localDb.name);
    contentDatabaseSessionRef.current = contentDatabaseSession;
    // This concrete PouchDB instance already completed its first remote pull.
    // Keep that fact when authentication refreshes the same local DB session.
    if (initialRemoteDatabaseRef.current === localDb) {
      contentDatabaseSession.markInitialReplicationComplete();
    }
    return () => {
      cancelBibleItemCleanupRetry(localDb, contentDatabaseSession.token);
      contentDatabaseSession.release();
      if (contentDatabaseSessionRef.current === contentDatabaseSession) {
        contentDatabaseSessionRef.current = null;
      }
    };
  }, [db, databaseSessionKey, isAuthenticatedSession]);

  useEffect(() => {
    if (!db || !hasCouchSession || !isAuthenticatedSession || dbSessionRef.current !== databaseSessionKey || initialRemoteDatabaseRef.current === db) return;
    let cancelled = false;
    const sessionAtStart = databaseSessionKey;
    const isCurrentSession = () => !cancelled && databaseSessionRef.current === sessionAtStart;
    const localDb = db;
    const contentDatabaseSession = contentDatabaseSessionRef.current;
    if (!contentDatabaseSession) return;
    const connectRemote = async () => {
      let pullActivity: ContentReplicationActivity | null = null;
      let pullFailed = false;
      try {
        const remoteSourceDbName = `worship-sync-${isGuestSession ? DEMO_DATABASE_KEY : activeDatabaseKey
          }`;
        const remoteUrl = `${import.meta.env.VITE_COUCHDB_HOST}/${remoteSourceDbName}`;
        let remoteDb: PouchDB.Database;
        try {
          const credentialScope = {
            churchId: churchId || "",
            accountId: contentAccountId,
            databaseKey: activeDatabaseKey,
          };
          remoteDb = new PouchDB(remoteUrl, {
            fetch: scopedCouchDbAuthEnabled
              ? createScopedCouchDbFetch(credentialScope)
              : (url, options: any) =>
                  fetch(url, { ...(options ?? {}), credentials: "include" }),
          });
          remoteDbRef.current = remoteDb;
        } catch (remoteError) {
          console.error("Error creating remote PouchDB:", remoteError);
          setDbProgress(0);
          return;
        }

        syncRef.current?.cancel();
        replicateRef.current?.cancel();
        initialContentReplicationActivityRef.current?.release();
        const activePullActivity = trackContentReplication(localDb.name);
        pullActivity = activePullActivity;
        initialContentReplicationActivityRef.current = activePullActivity;
        pendingMax = 0;

        replicateRef.current = remoteDb.replicate
          .to(localDb, {
            retry: true,
            batch_size: 150,
            batches_limit: 15,
            selector: { _id: { $ne: "media" } },
          })
          .on("change", (info) => {
            if (!isCurrentSession()) return;
            const pending: number = (info as any).pending; // this property exists when printing info
            pendingMax = pendingMax < pending ? pending : pendingMax;
            if (pendingMax > 0) {
              setDbProgress(Math.floor((1 - pending / pendingMax) * 100));
            } else {
              setDbProgress(100);
            }
          })
          .on("error", async (error: any) => {
            if (!isCurrentSession()) return;
            pullFailed = true;
            console.error("Replication error:", error);
            if (error.status === 401) {
              setHasCouchSession(false);
              replicateRef.current?.cancel();

              replicateRetryRef.current++;
              if (replicateRetryRef.current > MAX_REPLICATION_AUTH_RETRIES) {
                setConnectionStatus({
                  status: "failed",
                  retryCount: replicateRetryRef.current,
                });
                return;
              }

              setConnectionStatus({
                status: "retrying",
                retryCount: replicateRetryRef.current,
              });
              const success = await getCouchSession(isCurrentSession);
              if (!isCurrentSession()) return;
              if (!success) {
                setConnectionStatus({
                  status: "failed",
                  retryCount: replicateRetryRef.current,
                });
                return;
              }
              // Do not reset replicateRetryRef here; allow cap to stop the loop
            } else if (error.status === 403) {
              replicateRef.current?.cancel();
              activePullActivity.release();
              if (initialContentReplicationActivityRef.current === activePullActivity) {
                initialContentReplicationActivityRef.current = null;
              }
              setConnectionStatus({
                status: "failed",
                retryCount: replicateRetryRef.current,
                failureReason: "replication",
                message: "CouchDB denied content access. Local content remains on this device and was not removed.",
              });
            }
          })
          .on("complete", (result: { status?: string; ok?: boolean; errors?: unknown[] }) => {
            if (!isCurrentSession() || pullFailed || result?.status === "cancelled" || result?.ok === false || result?.errors?.length) return;
            void (async () => {
              try {
                await recordVerifiedInitialContentReplication(localDb, remoteSourceDbName);
              } catch (error) {
                // The current session is still ready from the successful pull;
                // without this local-only record, a later offline restart will
                // safely wait for another successful initial pull.
                console.error("Could not save the local content replication checkpoint:", error);
              }
              if (!isCurrentSession()) return;
              contentDatabaseSession.markInitialReplicationComplete();
              activePullActivity.release();
              if (initialContentReplicationActivityRef.current === activePullActivity) {
                initialContentReplicationActivityRef.current = null;
              }
              setDbProgress(100);
              initialRemoteDatabaseRef.current = localDb;
              contentDbRef.current = localDb;
              scheduleSongV2CleanupMaintenance(localDb, true);
              if (broadcastDatabaseKey) {
                updateGlobalBroadcast(broadcastDatabaseKey);
              }
              if (isAuthenticatedSession) {
                syncDb(localDb, remoteDb, activeDatabaseKey);
              }
            })();
          });
      } catch (error) {
        pullActivity?.release();
        if (initialContentReplicationActivityRef.current === pullActivity) {
          initialContentReplicationActivityRef.current = null;
        }
        if (isCurrentSession()) console.error("Error connecting content replication:", error);
      }
    };
    void connectRemote();
    return () => {
      cancelled = true;
      syncRef.current?.cancel();
      syncRef.current = null;
      replicateRef.current?.cancel();
      replicateRef.current = null;
      const remoteDb = remoteDbRef.current;
      remoteDbRef.current = null;
      if (typeof remoteDb?.close === "function") {
        void remoteDb.close().catch(() => undefined);
      }
      initialContentReplicationActivityRef.current?.release();
      initialContentReplicationActivityRef.current = null;
    };
  }, [db, hasCouchSession, isAuthenticatedSession, databaseSessionKey, activeDatabaseKey, broadcastDatabaseKey, isGuestSession, syncDb, getCouchSession, scopedCouchDbAuthEnabled, churchId, contentAccountId]);

  useEffect(() => {
    if (
      !shouldInitializeControllerData ||
      isBibleDbSetup ||
      !isDbSetup ||
      (!hasCouchSession && !scopedCouchDbAuthEnabled) ||
      bibleSetupSessionRef.current === databaseSessionKey
    ) return;

    const generationAtStart = ++bibleSetupGenerationRef.current;
    const databaseOpenController = new AbortController();
    let localDb: PouchDB.Database | undefined;
    let ownershipTransferred = false;
    let localSetupFinished = false;
    const isCurrentBibleSetup = () =>
      generationAtStart === bibleSetupGenerationRef.current &&
      databaseSessionRef.current === databaseSessionKey;
    const scheduleLocalOpenRetry = () => {
      if (!isCurrentBibleSetup()) return;
      const retryNumber = ++bibleLocalInitRetryCountRef.current;
      const delayMs = Math.min(30_000, 1_000 * 2 ** Math.min(retryNumber - 1, 5));
      if (bibleLocalInitRetryTimeoutRef.current) {
        clearTimeout(bibleLocalInitRetryTimeoutRef.current);
      }
      bibleLocalInitRetryTimeoutRef.current = setTimeout(() => {
        bibleLocalInitRetryTimeoutRef.current = null;
        if (!isCurrentBibleSetup()) return;
        bibleSetupSessionRef.current = null;
        setBibleSetupRetryNonce((current) => current + 1);
      }, delayMs);
    };

    const setupBibleDb = async () => {
      if (isGuestSession) {
        try {
          await destroyLocalPouchDatabase("worship-sync-bibles-guest");
        } catch {
          // Ignore missing local guest Bible DB.
        }
        try {
          localDb = await createLocalPouchDatabase("worship-sync-bibles-guest", {
            signal: databaseOpenController.signal,
          });
        } catch (error) {
          if (isCurrentBibleSetup() && (error as Error)?.name !== "AbortError") {
            console.error("Could not open the local guest Bible database:", error);
            setBibleDbProgress(0);
            scheduleLocalOpenRetry();
          }
          return;
        }
        if (!isCurrentBibleSetup()) {
          await releaseLocalPouchDatabase(localDb.name, localDb);
          return;
        }
        bibleLocalInitRetryCountRef.current = 0;
        ownershipTransferred = true;
        localSetupFinished = true;
        setBibleDbProgress(100);
        setBibleDb(localDb);
        setIsBibleDbSetup(true);
        globalBibleDb = localDb;
        return;
      }

      const dbName = BIBLE_DATABASE_NAME;
      try {
        localDb = await createLocalPouchDatabase(dbName, {
          signal: databaseOpenController.signal,
        });
      } catch (error) {
        if (isCurrentBibleSetup() && (error as Error)?.name !== "AbortError") {
          console.error("Could not open the local Bible database:", error);
          setBibleDbProgress(0);
          scheduleLocalOpenRetry();
        }
        return;
      }
      if (!isCurrentBibleSetup()) {
        await releaseLocalPouchDatabase(localDb.name, localDb);
        return;
      }

      bibleLocalInitRetryCountRef.current = 0;
      if (bibleLocalInitRetryTimeoutRef.current) {
        clearTimeout(bibleLocalInitRetryTimeoutRef.current);
        bibleLocalInitRetryTimeoutRef.current = null;
      }
      // Keep the existing local store available if CouchDB is offline or the
      // scoped Bible read role has not yet been provisioned.
      ownershipTransferred = true;
      localSetupFinished = true;
      setBibleDb(localDb);
      setIsBibleDbSetup(true);
      globalBibleDb = localDb;
      if (scopedCouchDbAuthEnabled && bibleAuthorizationRetryBlockedRef.current) {
        setBibleDbProgress(100);
        return;
      }
      const remoteUrl = `${import.meta.env.VITE_COUCHDB_HOST}/${dbName}`;
      let remoteDb: PouchDB.Database;
      try {
        const credentialScope = {
          churchId: churchId || "",
          accountId: contentAccountId,
          databaseKey: activeDatabaseKey,
        };
        remoteDb = new PouchDB(remoteUrl, {
          fetch: scopedCouchDbAuthEnabled
            ? createScopedCouchDbFetch(credentialScope)
            : (url, options: any) =>
                fetch(url, { ...(options ?? {}), credentials: "include" }),
        });
      } catch (error) {
        console.error("Could not create remote Bible PouchDB:", error);
        setBibleDbProgress(100);
        return;
      }
      if (!isCurrentBibleSetup()) {
        await remoteDb.close().catch(() => undefined);
        return;
      }
      const previousRemoteDb = bibleRemoteDbRef.current;
      if (typeof previousRemoteDb?.close === "function") {
        void previousRemoteDb.close().catch(() => undefined);
      }
      bibleRemoteDbRef.current = remoteDb;

      bibleSyncRef.current?.cancel();
      bibleReplicateRef.current?.cancel();
      pendingMax = 0;

      bibleReplicateRef.current = remoteDb.replicate
        .to(localDb, { retry: true, batch_size: 1000, batches_limit: 25 })
        .on("change", (info) => {
          if (!isCurrentBibleSetup()) return;
          const pending: number = (info as any).pending; // this property exists when printing info
          pendingMax = pendingMax < pending ? pending : pendingMax;
          if (pendingMax > 0) {
            setBibleDbProgress(Math.floor((1 - pending / pendingMax) * 100));
          } else {
            setBibleDbProgress(100);
          }
        })
        .on("error", async (error: any) => {
          if (!isCurrentBibleSetup()) return;
          if (error.status === 401 || error.status === 403) {
            if (scopedCouchDbAuthEnabled) {
              if (error.status === 403) bibleAuthorizationRetryBlockedRef.current = true;
              setBibleDb(localDb);
              setBibleDbProgress(100);
              setIsBibleDbSetup(true);
              // The scoped fetch has already attempted one credential refresh.
              // Keep Bible failures isolated from the church content session.
              if (error.status === 403) bibleReplicateRef.current?.cancel();
              return;
            }
            setHasCouchSession(false);
            bibleReplicateRef.current?.cancel();

            bibleReplicateRetryRef.current++;
            if (bibleReplicateRetryRef.current > MAX_REPLICATION_AUTH_RETRIES) {
              setConnectionStatus({
                status: "failed",
                retryCount: bibleReplicateRetryRef.current,
              });
              return;
            }

            setConnectionStatus({
              status: "retrying",
              retryCount: bibleReplicateRetryRef.current,
            });
            const success = await getCouchSession(isCurrentBibleSetup);
            if (!isCurrentBibleSetup()) return;
            if (!success) {
              setConnectionStatus({
                status: "failed",
                retryCount: bibleReplicateRetryRef.current,
              });
              return;
            }
            // Do not reset bibleReplicateRetryRef here; allow cap to stop the loop
          } else {
            // Leave PouchDB's retry active, but allow cached Scripture to open.
            setBibleDb(localDb);
            setBibleDbProgress(100);
            setIsBibleDbSetup(true);
          }
        })
        .on("complete", (result: { status?: string; ok?: boolean; errors?: unknown[] }) => {
          if (!isCurrentBibleSetup() || result?.status === "cancelled" || result?.ok === false || result?.errors?.length) return;
          setBibleDbProgress(100);
          setBibleDb(localDb);
          setIsBibleDbSetup(true);
          globalBibleDb = localDb;
          if (isAuthenticatedSession) {
            bibleSyncDb(localDb!, remoteDb, isCurrentBibleSetup);
          }
        });
    };

    bibleSetupSessionRef.current = databaseSessionKey;
    void setupBibleDb();
    return () => {
      databaseOpenController.abort();
      if (!localSetupFinished) {
        if (bibleSetupGenerationRef.current === generationAtStart) {
          bibleSetupGenerationRef.current += 1;
        }
        if (bibleSetupSessionRef.current === databaseSessionKey) {
          bibleSetupSessionRef.current = null;
        }
        if (localDb && !ownershipTransferred) {
          void releaseLocalPouchDatabase(localDb.name, localDb);
        }
      }
    };
  }, [
    shouldInitializeControllerData,
    isBibleDbSetup,
    isDbSetup,
    hasCouchSession,
    bibleSyncDb,
    getCouchSession,
    isAuthenticatedSession,
    isGuestSession,
    scopedCouchDbAuthEnabled,
    churchId,
    contentAccountId,
    activeDatabaseKey,
    databaseSessionKey,
    bibleSetupRetryNonce,
  ]);

  const tearDownLocalDatabases = useCallback(async () => {
    const mainDb = db;
    const bibleDbInstance = bibleDb;
    const pendingRecoveryDb = closedContentDatabaseRequestRef.current?.database;
    closedContentDatabaseRequestRef.current = undefined;
    setClosedContentDatabaseRequest(undefined);
    guestDatabaseRecoverySessionRef.current = null;
    const contentOwnerAtTeardown = getActiveContentDatabaseOwner();
    const contentDatabaseAtTeardown = contentOwnerAtTeardown
      ? getContentDatabaseForOwner(contentOwnerAtTeardown)
      : mainDb;
    cancelSongV2CleanupMaintenance(mainDb);
    if (contentDbRef.current === mainDb) contentDbRef.current = undefined;
    // Invalidate auth-recovery continuations before cancelling handles or
    // destroying the database owned by the previous church.
    syncGenerationRef.current += 1;
    bibleSetupGenerationRef.current += 1;
    bibleSetupSessionRef.current = null;
    bibleAuthorizationRetryBlockedRef.current = false;
    bibleLocalInitRetryCountRef.current = 0;
    if (bibleLocalInitRetryTimeoutRef.current) {
      clearTimeout(bibleLocalInitRetryTimeoutRef.current);
      bibleLocalInitRetryTimeoutRef.current = null;
    }
    await syncRef.current?.cancel();
    await bibleSyncRef.current?.cancel();
    await replicateRef.current?.cancel();
    await bibleReplicateRef.current?.cancel();
    manualContentPullRef.current?.cancel();
    contentSyncActivityRef.current?.release();
    contentSyncActivityRef.current = null;
    initialContentReplicationActivityRef.current?.release();
    initialContentReplicationActivityRef.current = null;
    manualContentPullActivityRef.current?.release();
    manualContentPullActivityRef.current = null;
    manualContentPullRef.current = null;
    remoteDbRef.current = null;
    const bibleRemoteDb = bibleRemoteDbRef.current;
    bibleRemoteDbRef.current = null;
    if (typeof bibleRemoteDb?.close === "function") {
      await bibleRemoteDb.close().catch(() => undefined);
    }
    if (contentOwnerAtTeardown && contentDatabaseAtTeardown) {
      await flushContentDatabaseBeforeTeardown(
        contentOwnerAtTeardown,
        contentDatabaseAtTeardown,
      );
    }
    setGlobalContentDatabase(undefined);
    globalBibleDb = undefined;
    setDb(undefined);
    setDbProgress(0);
    setBibleDb(undefined);
    setBibleDbProgress(0);
    pendingMax = 0;
    dispatch({ type: "RESET_INITIALIZATION" });

    const localDatabases = [mainDb, bibleDbInstance, pendingRecoveryDb].filter(
      (database): database is PouchDB.Database => Boolean(database),
    );
    await Promise.all(
      localDatabases.map((database) =>
        releaseLocalPouchDatabase(database.name, database).catch((error) =>
          console.error(error),
        ),
      ),
    );
    if (!scopedCouchDbAuthEnabled) {
      await Promise.all(
        localDatabases.map((database) =>
          destroyLocalPouchDatabase(database.name).catch((error) =>
            console.error(error),
          ),
        ),
      );
    }
    setIsDbSetup(false);
    setIsBibleDbSetup(false);
  }, [db, bibleDb, dispatch, scopedCouchDbAuthEnabled]);

  useEffect(() => {
    const prev = prevLocalDbIdentityRef.current;
    if (prev === localDbIdentity) {
      return;
    }
    if (prev !== null) {
      syncBatchSizeRef.current = 40;
      syncRetryRef.current = 0;
    }

    if (prev === null && localDbIdentity !== null) {
      prevLocalDbIdentityRef.current = localDbIdentity;
      return;
    }

    const needsTeardown =
      (prev !== null &&
        localDbIdentity !== null &&
        prev !== localDbIdentity) ||
      (prev !== null && localDbIdentity === null);

    if (needsTeardown) {
      void tearDownLocalDatabases();
    }

    prevLocalDbIdentityRef.current = localDbIdentity;
  }, [localDbIdentity, tearDownLocalDatabases]);

  const _logout = useCallback(async () => {
    if (scopedCouchDbAuthEnabled) clearCouchDbCredentialScope();
    setLoginState?.("loading");
    await tearDownLocalDatabases();
    await logout?.();
  }, [logout, setLoginState, tearDownLocalDatabases, scopedCouchDbAuthEnabled]);

  const _login = useCallback(
    async ({
      email,
      password,
    }: {
      email: string;
      password: string;
    }) => {
      await login?.({ method: "password", email, password });
    },
    [login]
  );

  useEffect(() => {
    return () => {
      // Auth recovery may still be awaiting session renewal or backoff.
      // Prevent its continuation from reconnecting after provider unmount.
      cancelSongV2CleanupMaintenance(contentDbRef.current);
      syncGenerationRef.current += 1;
      bibleSetupGenerationRef.current += 1;
      bibleSetupSessionRef.current = null;
      if (bibleLocalInitRetryTimeoutRef.current) {
        clearTimeout(bibleLocalInitRetryTimeoutRef.current);
        bibleLocalInitRetryTimeoutRef.current = null;
      }
      syncRef.current?.cancel();
      contentSyncActivityRef.current?.release();
      contentSyncActivityRef.current = null;
      initialContentReplicationActivityRef.current?.release();
      initialContentReplicationActivityRef.current = null;
      bibleSyncRef.current?.cancel();
      replicateRef.current?.cancel();
      bibleReplicateRef.current?.cancel();
      manualContentPullRef.current?.cancel();
      const contentRemoteDb = remoteDbRef.current;
      remoteDbRef.current = null;
      void Promise.resolve(contentRemoteDb?.close?.()).catch(() => undefined);
      const bibleRemoteDb = bibleRemoteDbRef.current;
      bibleRemoteDbRef.current = null;
      if (typeof bibleRemoteDb?.close === "function") {
        void bibleRemoteDb.close().catch(() => undefined);
      }
      const localDatabases = [contentDbRef.current, globalBibleDb].filter(
        (database): database is PouchDB.Database => Boolean(database),
      );
      const pendingRecoveryDb = closedContentDatabaseRequestRef.current?.database;
      closedContentDatabaseRequestRef.current = undefined;
      contentDbRef.current = undefined;
      globalBibleDb = undefined;
      void Promise.all(
        [...new Set([...localDatabases, ...(pendingRecoveryDb ? [pendingRecoveryDb] : [])])].map((database) =>
          releaseLocalPouchDatabase(database.name, database).catch((error) =>
            console.error(error),
          ),
        ),
      );
      manualContentPullActivityRef.current?.release();
      manualContentPullActivityRef.current = null;
      manualContentPullRef.current = null;
    };
  }, []);

  const value = useMemo(
    () => ({
      db: dbSessionRef.current === databaseSessionKey ? db : undefined,
      bootstrapReady,
      canCreateBootstrapDocuments,
      cloud,
      updater: updater.current,
      isGuestSession,
      bibleDb,
      bibleDbProgress,
      logout: _logout,
      isMobile,
      setIsMobile,
      isPhone,
      setIsPhone,
      dbProgress,
      connectionStatus,
      login: _login,
      pullFromRemote,
    }),
    [
      db,
      databaseSessionKey,
      bootstrapReady,
      canCreateBootstrapDocuments,
      bibleDb,
      bibleDbProgress,
      dbProgress,
      isGuestSession,
      isMobile,
      isPhone,
      connectionStatus,
      _logout,
      _login,
      pullFromRemote,
    ]
  );

  return (
    <ControllerInfoContext.Provider value={value}>
      {children}
    </ControllerInfoContext.Provider>
  );
};

export default ControllerInfoProvider;
