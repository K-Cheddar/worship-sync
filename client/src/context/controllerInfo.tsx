import {
  flushItemCacheChanges,
  startItemCacheSync,
} from "../store/itemCacheSync";
import { startCreditsProjection } from "../store/creditsProjection";
import { updateLiveCreditsFromRemote } from "../store/creditsSlice";
import {
  isCreditsPublicationFresh,
  publishCreditsListIfNeeded,
} from "../utils/creditsPublication";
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
import {
  GlobalInfoContext,
  getWriteAuthorityRevision,
  globalFireDbInfo,
} from "./globalInfo";
import {
  getFirebaseWriteSessionRevision,
  subscribeToFirebaseWriteSession,
} from "../utils/firebaseWriteSession";
import { subscribeToActiveControllerPresence } from "../utils/activeControllerPresence";
import { useLocation } from "react-router-dom";
import { useStore } from "react-redux";
import { useDispatch, useSelector } from "../hooks";
import { useMediaQuery } from "../hooks/useMediaQuery";
import type { RootState } from "../store/store";
import { backoff } from "../utils/generalUtils";
import { isCapacitorNative } from "../utils/environment";
import { getPlatformCapabilities } from "../utils/platformCapabilities";
import { getLocalDatabaseFailureMessage } from "../utils/startupMessages";
import { authenticatedApiFetchWithRecovery } from "../api/auth";
import { subscribeToNativeRecovery } from "../utils/nativeLifecycle";
import { CLOUDINARY_CLOUD_NAME } from "../utils/cloudinaryConfig";
import {
  MAX_INITIAL_SESSION_RETRIES,
  MAX_REPLICATION_AUTH_RETRIES,
} from "../constants";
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
  hasSuccessfulLiveContentReplication,
  getLiveContentReplicationFence,
  isLiveContentReplicationFenceCurrent,
  isContentReplicationIdle,
  hasVerifiedInitialContentReplication,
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
import { createReplicationProgressTracker } from "../utils/replicationProgress";
import {
  beginStartupReplication,
  getStartupDiagnosticMode,
  getReplicationOptions,
  isStartupDiagnosticsActive,
  recordStartupAggregate,
  recordStartupDiagnostic,
  beginReplicationBatchDiagnostics,
  configureReplicationDiagnosticScope,
  finishReplicationBatchDiagnostics,
  markReplicationBatchCheckpoint,
  recordReplicationWriteTransaction,
  resolveStartupDatabasePlan,
  type ReplicationBatchDiagnosticToken,
  type StartupDatabaseKind,
  type StartupReplicationRun,
} from "../utils/startupDiagnostics";
import { installBoundedRevisionWrites } from "../utils/revisionReplication";

export type ConnectionStatus = {
  status: "connecting" | "retrying" | "failed" | "connected";
  retryCount: number;
  failureReason?: "push-too-large" | "replication" | "auth-mode";
  message?: string;
};

export type StartupFailure = {
  kind:
    | "local-storage"
    | "server-connection"
    | "authentication"
    | "remote-database"
    | "replication";
  message: string;
  diagnostic?: string;
};

type CouchSessionResult = {
  success: boolean;
  failureKind?: "server-connection" | "authentication";
  diagnostic?: string;
};

export type ControllerStartupInfo = {
  stage:
    | "idle"
    | "preparing-local-database"
    | "preparing-local-database-and-connecting"
    | "preparing-local-database-and-reconnecting"
    | "connecting-to-server"
    | "preparing-database-sync"
    | "synchronizing-database-content"
    | "finalizing-initialization"
    | "reconnecting"
    | "completed"
    | "failed";
  startedAt: number;
  lastMeaningfulActivityAt: number;
  failure: StartupFailure | null;
};

export type StartupActivitySubscription = (
  listener: (activityAt: number) => void,
) => () => void;

export const nextSyncBatchSize = (current: number) =>
  Math.max(1, Math.floor(current / 2));
export const canRetrySync413 = (batchSize: number) => batchSize > 1;

export const describeControllerSyncError = (error: unknown) => {
  if (error && typeof error === "object") {
    const value = error as {
      status?: number;
      reason?: string;
      message?: string;
      name?: string;
    };
    return (
      value.reason ||
      value.message ||
      value.name ||
      (value.status ? `HTTP ${value.status}` : "Unknown replication error")
    );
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
  /** True below the shared `lg` (1024px) viewport breakpoint. */
  isMobile: boolean;
  isPhone: boolean;
  dbProgress: number | null;
  bibleDbProgress: number | null;
  connectionStatus: ConnectionStatus;
  startupInfo: ControllerStartupInfo;
  bibleStartupFailure: StartupFailure | null;
  subscribeToStartupActivity: StartupActivitySubscription;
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
export let globalRemoteContentDb: PouchDB.Database | undefined = undefined;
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
    globalRemoteContentDb = undefined;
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
  globalRemoteContentDb = undefined;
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
const cleanupMaintenanceRuns = new WeakMap<
  PouchDB.Database,
  CleanupMaintenanceState
>();
export const cancelSongV2CleanupMaintenance = (
  db: PouchDB.Database | undefined,
) => {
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
export const scheduleSongV2CleanupMaintenance = (
  db: PouchDB.Database,
  force = false,
) => {
  const state = cleanupMaintenanceRuns.get(db) ?? {
    lastStartedAt: 0,
    consecutiveFailures: 0,
    rerunRequested: false,
    cancelled: false,
  };
  cleanupMaintenanceRuns.set(db, state);
  const isActive = () =>
    !state.cancelled && cleanupMaintenanceRuns.get(db) === state;

  const scheduleAfter = (delay: number) => {
    if (!isActive()) return;
    if (state.timer) return;
    state.timer = setTimeout(() => {
      state.timer = undefined;
      if (!isActive()) return;
      scheduleSongV2CleanupMaintenance(db, true);
    }, delay);
  };
  const retryDelay = () =>
    Math.min(30_000 * 2 ** Math.min(state.consecutiveFailures - 1, 4), 300_000);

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
  const maintenanceStartedAt = performance.now();
  let maintenanceResult:
    | Awaited<
        ReturnType<
          typeof import("../utils/songV2Writer").reconcilePendingSongV2Cleanup
        >
      >
    | undefined;
  let maintenanceFailed = false;
  const abortController = new AbortController();
  state.abortController = abortController;
  state.running = import("../utils/songV2Writer")
    .then(({ reconcilePendingSongV2Cleanup }) => {
      if (!isActive() || abortController.signal.aborted) return undefined;
      return reconcilePendingSongV2Cleanup(db, 20, abortController.signal);
    })
    .then((result) => {
      maintenanceResult = result;
      if (!isActive() || abortController.signal.aborted || result?.cancelled)
        return;
      if (!result) return;
      if (result.quarantined.length) {
        console.warn(
          "Song cleanup records were quarantined after their target revisions changed:",
          result.quarantined,
        );
      }
      if (result.cleanupErrors.length) {
        console.error(
          "Song cleanup maintenance left records for a later retry:",
          result.cleanupErrors,
        );
      }
      state.consecutiveFailures = result.cleanupErrors.length
        ? state.consecutiveFailures + 1
        : 0;
      if (result.cleanupErrors.length) scheduleAfter(retryDelay());
      else if (result.hasMore) scheduleAfter(250);
    })
    .catch((error) => {
      maintenanceFailed = true;
      if (!isActive() || abortController.signal.aborted) return;
      state.consecutiveFailures += 1;
      console.error("Could not run song cleanup maintenance:", error);
      scheduleAfter(retryDelay());
    })
    .finally(() => {
      recordStartupAggregate("post-replication-maintenance", {
        songV2CleanupRuns: 1,
        songV2CleanupDurationMs: performance.now() - maintenanceStartedAt,
        songV2CleanupDeleted: maintenanceResult?.deleted.length ?? 0,
        songV2CleanupRetired: maintenanceResult?.retired.length ?? 0,
        songV2CleanupQuarantined: maintenanceResult?.quarantined.length ?? 0,
        songV2CleanupErrors:
          maintenanceResult?.cleanupErrors.length ??
          (maintenanceFailed ? 1 : 0),
      });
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
  },
});

type ScopedStartupMetadata = {
  sessionKey: string;
  startedAt: number;
  lastMeaningfulActivityAt: number;
  failure: StartupFailure | null;
};

type StartupReplicationPhase =
  | "waiting"
  | "preparing"
  | "synchronizing"
  | "finalizing";

const sanitizeStartupDiagnostic = (error: unknown): string => {
  if (!error || typeof error !== "object") return "Unexpected error";
  const value = error as {
    status?: number | string;
    name?: string;
    code?: string;
  };
  const parts: string[] = [];
  const status = Number(value.status);
  if (Number.isInteger(status) && status >= 100 && status <= 599) {
    parts.push(`HTTP ${status}`);
  }
  for (const token of [value.name, value.code]) {
    if (typeof token === "string" && /^[A-Za-z0-9_.-]{1,48}$/.test(token)) {
      parts.push(token);
    }
  }
  return [...new Set(parts)].join(" · ") || "Unexpected error";
};

const recordLocalDatabaseOpen = (
  database: StartupDatabaseKind,
  db: PouchDB.Database,
) => {
  if (!isStartupDiagnosticsActive()) return;
  const startedAt = performance.now();
  recordStartupDiagnostic("database", "open.started", { database });
  void db
    .info()
    .then((info) => {
      recordStartupDiagnostic("database", "open.completed", {
        database,
        durationMs: Math.round(performance.now() - startedAt),
        documents: info.doc_count,
      });
    })
    .catch(() => {
      recordStartupDiagnostic("database", "open.failed", {
        database,
        durationMs: Math.round(performance.now() - startedAt),
      });
    });
};

const ControllerInfoProvider = ({ children }: any) => {
  const [db, setDb] = useState<PouchDB.Database | undefined>(undefined);
  const [closedContentDatabaseRequest, setClosedContentDatabaseRequest] = useState<{
    database: PouchDB.Database;
    sessionKey: string;
  } | undefined>(undefined);
  const closedContentDatabaseRequestRef = useRef<typeof closedContentDatabaseRequest>(undefined);
  const guestDatabaseRecoverySessionRef = useRef<string | null>(null);
  const [itemCacheHydratedFor, setItemCacheHydratedFor] = useState<
    string | null
  >(null);
  const [contentPullCompletedFor, setContentPullCompletedFor] = useState<
    string | null
  >(null);
  const contentDbRef = useRef<PouchDB.Database | undefined>(db);
  contentDbRef.current = db;
  const [bibleDb, setBibleDb] = useState<PouchDB.Database | undefined>(
    undefined,
  );
  const [dbProgress, setDbProgress] = useState<number | null>(null);
  const [bibleDbProgress, setBibleDbProgress] = useState<number | null>(null);
  const isMobile = !useMediaQuery("(min-width: 1024px)");
  const [isPhone, setIsPhone] = useState(false);
  const [isDbSetup, setIsDbSetup] = useState(false);
  const [isBibleDbSetup, setIsBibleDbSetup] = useState(false);
  const [bibleSetupRetryNonce, setBibleSetupRetryNonce] = useState(0);
  const [initialPullRestartVersion, setInitialPullRestartVersion] = useState(0);
  const [biblePullRestartVersion, setBiblePullRestartVersion] = useState(0);
  const [hasCouchSession, setHasCouchSession] = useState(false);
  const [hasCheckedSession, setHasCheckedSession] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>({
    status: "connecting",
    retryCount: 0,
  });

  const location = useLocation();
  const dispatch = useDispatch();
  const reduxStore = useStore<RootState>();
  const republishCreditsRef = useRef<(() => void) | null>(null);
  // A full Redux session reset retires the feed even if the database name is unchanged.
  const cacheSession = useSelector((state) => state.allDocs.session);

  const {
    database,
    churchId,
    userId,
    device,
    loginState,
    logout,
    setLoginState,
    login,
    firebaseDb,
  } = useContext(GlobalInfoContext) || {};

  const isAuthenticatedSession = loginState === "success";
  const isGuestSession = loginState === "guest";
  const isLoginAuthSurface =
    location.pathname === "/login" || location.pathname.startsWith("/login/");
  const startupDiagnosticMode = getStartupDiagnosticMode();
  const startupDatabasePlan = resolveStartupDatabasePlan(startupDiagnosticMode);
  const shouldInitializeControllerData =
    (isAuthenticatedSession || isGuestSession) &&
    location.pathname !== "/" &&
    !isLoginAuthSurface &&
    (startupDatabasePlan.content || startupDatabasePlan.bible);
  const shouldInitializeContentDatabase =
    shouldInitializeControllerData && startupDatabasePlan.content;
  const shouldInitializeBibleDatabase =
    shouldInitializeControllerData && startupDatabasePlan.bible;
  const isSequentialStartup = startupDatabasePlan.sequential;
  const activeDatabaseKey = (database || DEMO_DATABASE_KEY).toLowerCase();
  const scopedCouchDbAuthEnabled = isScopedCouchDbAuthEnabled();
  const broadcastDatabaseKey = isGuestSession
    ? `${DEMO_DATABASE_KEY}-guest`
    : activeDatabaseKey;
  const databaseSessionKey = JSON.stringify([
    churchId || "",
    userId || "",
    broadcastDatabaseKey,
  ]);
  const contentDatabaseScope = db
    ? JSON.stringify([databaseSessionKey, db.name])
    : "";
  const isItemCacheHydrated = Boolean(
    contentDatabaseScope && itemCacheHydratedFor === contentDatabaseScope,
  );
  const isContentPullComplete = Boolean(
    contentDatabaseScope && contentPullCompletedFor === contentDatabaseScope,
  );
  const canStartContentPull = !isSequentialStartup || isItemCacheHydrated;
  const canStartBiblePull =
    !isSequentialStartup || (isItemCacheHydrated && isContentPullComplete);
  const initialStartupMetadata = useMemo<ScopedStartupMetadata>(() => {
    const now = Date.now();
    return {
      sessionKey: databaseSessionKey,
      startedAt: now,
      lastMeaningfulActivityAt: now,
      failure: null,
    };
    // Restart elapsed-time diagnostics when the controller enters or leaves startup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [databaseSessionKey, shouldInitializeControllerData]);
  const [startupMetadata, setStartupMetadata] = useState<ScopedStartupMetadata>(
    initialStartupMetadata,
  );
  const activeStartupMetadata =
    startupMetadata.sessionKey === databaseSessionKey
      ? startupMetadata
      : initialStartupMetadata;
  const [bibleFailureSession, setBibleFailureSession] = useState<{
    sessionKey: string;
    failure: StartupFailure | null;
  }>({ sessionKey: databaseSessionKey, failure: null });
  const activeBibleStartupFailure =
    bibleFailureSession.sessionKey === databaseSessionKey
      ? bibleFailureSession.failure
      : null;
  const [replicationPhaseState, setReplicationPhaseState] = useState<{
    sessionKey: string;
    phase: StartupReplicationPhase;
  }>({ sessionKey: databaseSessionKey, phase: "waiting" });
  const activeReplicationPhase =
    replicationPhaseState.sessionKey === databaseSessionKey
      ? replicationPhaseState.phase
      : "waiting";
  const dbProgressSessionRef = useRef(databaseSessionKey);
  const bibleProgressSessionRef = useRef(databaseSessionKey);
  const startupActivityListenersRef = useRef(
    new Set<(activityAt: number) => void>(),
  );
  const lastPublishedStartupActivityAtRef = useRef(
    initialStartupMetadata.startedAt,
  );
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

  const subscribeToStartupActivity = useCallback<StartupActivitySubscription>(
    (listener) => {
      startupActivityListenersRef.current.add(listener);
      return () => startupActivityListenersRef.current.delete(listener);
    },
    [],
  );
  const noteStartupActivity = useCallback(
    (sessionKey: string, publishDetails = false) => {
      if (databaseSessionRef.current !== sessionKey) return;
      const activityAt = Date.now();
      startupActivityListenersRef.current.forEach((listener) =>
        listener(activityAt),
      );
      if (
        !publishDetails &&
        activityAt - lastPublishedStartupActivityAtRef.current < 10_000
      ) {
        return;
      }
      lastPublishedStartupActivityAtRef.current = activityAt;
      setStartupMetadata((current) =>
        current.sessionKey === sessionKey
          ? { ...current, lastMeaningfulActivityAt: activityAt }
          : current,
      );
    },
    [],
  );
  const setStartupFailure = useCallback(
    (sessionKey: string, failure: StartupFailure) => {
      if (databaseSessionRef.current !== sessionKey) return;
      const failedAt = Date.now();
      startupActivityListenersRef.current.forEach((listener) =>
        listener(failedAt),
      );
      lastPublishedStartupActivityAtRef.current = failedAt;
      setStartupMetadata((current) =>
        current.sessionKey === sessionKey && !current.failure
          ? {
              ...current,
              failure,
              lastMeaningfulActivityAt: failedAt,
            }
          : current,
      );
    },
    [],
  );
  const setReplicationPhase = useCallback(
    (sessionKey: string, phase: StartupReplicationPhase) => {
      if (databaseSessionRef.current !== sessionKey) return;
      setReplicationPhaseState((current) =>
        current.sessionKey === sessionKey && current.phase === phase
          ? current
          : { sessionKey, phase },
      );
    },
    [],
  );

  useEffect(() => {
    dbProgressSessionRef.current = databaseSessionKey;
    bibleProgressSessionRef.current = databaseSessionKey;
    lastPublishedStartupActivityAtRef.current =
      initialStartupMetadata.startedAt;
    setDbProgress(null);
    setBibleDbProgress(null);
    setStartupMetadata(initialStartupMetadata);
    setBibleFailureSession({ sessionKey: databaseSessionKey, failure: null });
    setReplicationPhaseState({
      sessionKey: databaseSessionKey,
      phase: "waiting",
    });
    setInitialPullRestartVersion(0);
    setBiblePullRestartVersion(0);
    setItemCacheHydratedFor(null);
    setContentPullCompletedFor(null);
  }, [databaseSessionKey, initialStartupMetadata]);

  useEffect(() => {
    const replicationOptions = getReplicationOptions(isCapacitorNative());
    const contentReplicationOptions = replicationOptions.content;
    const contentLiveReplicationOptions = replicationOptions.contentLive;
    const bibleReplicationOptions = replicationOptions.bible;
    recordStartupDiagnostic("startup", "database-plan", {
      mode: startupDiagnosticMode,
      nativeSqlite: isCapacitorNative(),
      content: startupDatabasePlan.content,
      bible: startupDatabasePlan.bible,
      sequential: startupDatabasePlan.sequential,
      contentInitialPullBatchSize: contentReplicationOptions.batch_size,
      contentInitialPullBatchesLimit: contentReplicationOptions.batches_limit,
      contentInitialPullNominalQueuedChangeRows:
        contentReplicationOptions.batch_size *
        contentReplicationOptions.batches_limit,
      bibleInitialPullBatchSize: bibleReplicationOptions.batch_size,
      bibleInitialPullBatchesLimit: bibleReplicationOptions.batches_limit,
      bibleInitialPullNominalQueuedChangeRows:
        bibleReplicationOptions.batch_size *
        bibleReplicationOptions.batches_limit,
      contentLiveBatchSize: contentLiveReplicationOptions.batch_size,
      contentLiveBatchesLimit: contentLiveReplicationOptions.batches_limit,
      bibleLiveBatchSize: replicationOptions.bibleLive.batch_size,
      bibleLiveBatchesLimit: replicationOptions.bibleLive.batches_limit,
    });
  }, [
    startupDatabasePlan.bible,
    startupDatabasePlan.content,
    startupDatabasePlan.sequential,
    startupDiagnosticMode,
  ]);

  useEffect(() => {
    let active = true;
    const scopeSessionKey = databaseSessionKey;
    void configureReplicationDiagnosticScope({
      churchId: churchId || "",
      accountId: contentAccountId,
      databaseKey: activeDatabaseKey,
      deviceId: device?.deviceId,
    })
      .then(({ recoveredInterruptedBatches }) => {
        if (!active || databaseSessionRef.current !== scopeSessionKey) return;
        if (recoveredInterruptedBatches > 0) {
          recordStartupDiagnostic(
            "content",
            "replication.interrupted-batches-recovered",
            {
              count: recoveredInterruptedBatches,
              reportKind: "suspected-interruption",
            },
          );
        }
      })
      .catch(() => {
        // Diagnostic scope setup is optional and cannot block database startup.
      });
    return () => {
      active = false;
    };
  }, [
    activeDatabaseKey,
    churchId,
    contentAccountId,
    databaseSessionKey,
    device?.deviceId,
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
    if (startupDiagnosticMode === "replication-only") {
      setItemCacheHydratedFor(null);
      recordStartupDiagnostic("redux", "item-cache-subscriber.skipped", {
        mode: startupDiagnosticMode,
      });
      return;
    }
    const expectedName = isGuestSession
      ? GUEST_DATABASE_NAME
      : `worship-sync-${activeDatabaseKey}`;
    if (
      !db ||
      db.name !== expectedName ||
      dbSessionRef.current !== databaseSessionKey ||
      !(isGuestSession || isAuthenticatedSession)
    ) {
      dispatch(resetItemCache());
      setItemCacheHydratedFor(null);
      return;
    }
    const owner = JSON.stringify([databaseSessionKey, db.name]);
    setItemCacheHydratedFor(null);
    let active = true;
    let publicationVersion = 0;
    let observedActiveOutline =
      reduxStore.getState().undoable.present.itemLists.activeList?._id;
    const unsubscribeOutline = reduxStore.subscribe(() => {
      const currentOutline =
        reduxStore.getState().undoable.present.itemLists.activeList?._id;
      if (currentOutline !== observedActiveOutline) {
        observedActiveOutline = currentOutline;
        publicationVersion += 1;
      }
    });
    const credits = startCreditsProjection(
      db,
      reduxStore,
      () =>
        globalDb === db &&
        databaseSessionRef.current === databaseSessionKey &&
        dbSessionRef.current === databaseSessionKey,
      async (visible) => {
        const attemptVersion = ++publicationVersion;
        dispatch(updateLiveCreditsFromRemote(visible));
        const outlineId =
          reduxStore.getState().undoable.present.itemLists.activeList?._id;
        const firebase = globalFireDbInfo.db;
        const remote = remoteDbRef.current;
        const contentSession = contentDatabaseSessionRef.current;
        const sessionToken = contentSession?.token ?? null;
        const authorityRevision = getWriteAuthorityRevision();
        const firebaseSessionRevision = getFirebaseWriteSessionRevision();
        if (
          !outlineId ||
          !firebase ||
          !remote ||
          !churchId ||
          !contentSession ||
          !sessionToken
        )
          return "deferred" as const;
        const isCurrentPublication = () =>
          active &&
          attemptVersion === publicationVersion &&
          getWriteAuthorityRevision() === authorityRevision &&
          getFirebaseWriteSessionRevision() === firebaseSessionRevision &&
          globalDb === db &&
          databaseSessionRef.current === databaseSessionKey &&
          dbSessionRef.current === databaseSessionKey &&
          contentDatabaseSessionRef.current === contentSession &&
          contentSession.token === sessionToken &&
          globalFireDbInfo.db === firebase &&
          globalFireDbInfo.isConnected &&
          globalFireDbInfo.churchId === churchId &&
          globalFireDbInfo.writeCapabilities.presentation &&
          reduxStore.getState().undoable.present.itemLists.activeList?._id ===
            outlineId &&
          isContentReplicationIdle(db.name) &&
          remoteDbRef.current === remote;
        if (!isCurrentPublication()) return "deferred" as const;
        const published = JSON.parse(JSON.stringify(visible));
        const fence = getLiveContentReplicationFence(db.name, sessionToken);
        if (!fence) return "deferred" as const;
        const isCurrentTransaction = () =>
          isCurrentPublication() &&
          isLiveContentReplicationFenceCurrent(db.name, fence);
        if (!isCurrentTransaction()) return "deferred" as const;
        try {
          const accepted = await publishCreditsListIfNeeded(
            firebase,
            churchId,
            published,
            isCurrentTransaction,
            () => isCreditsPublicationFresh(db, remote, outlineId, visible),
          );
          if (accepted) return true;
          return isCurrentPublication() ? "retry" as const : "deferred" as const;
        } catch (error) {
          console.error("Could not publish saved credits", error);
          return isCurrentPublication() ? "retry" as const : "deferred" as const;
        }
      },
    );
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
    const stopItemCache = startItemCacheSync(db, dispatch, {
      onClosedDatabase,
      onDocumentChanges: credits.onDocumentChanges,
      getCachedDocuments: () => {
        const cache = reduxStore.getState().allDocs;
        return [
          ...cache.allSongDocs,
          ...cache.allFreeFormDocs,
          ...cache.allTimerDocs,
          ...cache.allBibleDocs,
          ...cache.allServiceTimeDocs,
          ...cache.allHeadingDocs,
        ];
      },
      ...(isSequentialStartup
        ? { onHydrated: () => setItemCacheHydratedFor(owner) }
        : {}),
    });
    republishCreditsRef.current = credits.republishActive;
    let previouslyConnected = globalFireDbInfo.isConnected;
    let observedFirebaseSessionRevision = getFirebaseWriteSessionRevision();
    const republishCreditsOnFirebaseReconnect = () => {
      if (!active) return;
      const sessionRevisionChanged =
        observedFirebaseSessionRevision !== getFirebaseWriteSessionRevision();
      observedFirebaseSessionRevision = getFirebaseWriteSessionRevision();
      if (!globalFireDbInfo.isConnected) {
        previouslyConnected = false;
      } else if (!previouslyConnected || sessionRevisionChanged) {
        previouslyConnected = true;
        republishCreditsRef.current?.();
      }
    };
    republishCreditsOnFirebaseReconnect();
    const unsubscribePresence = subscribeToActiveControllerPresence(
      republishCreditsOnFirebaseReconnect,
    );
    const unsubscribeFirebaseWriteSession = subscribeToFirebaseWriteSession(
      republishCreditsOnFirebaseReconnect,
    );
    return () => {
      active = false;
      publicationVersion += 1;
      unsubscribeOutline();
      unsubscribePresence();
      unsubscribeFirebaseWriteSession();
      republishCreditsRef.current = null;
      credits.stop();
      stopItemCache();
    };
  }, [
    db,
    activeDatabaseKey,
    databaseSessionKey,
    cacheSession,
    isGuestSession,
    isAuthenticatedSession,
    isSequentialStartup,
    startupDiagnosticMode,
    dispatch,
    reduxStore,
    churchId,
  ]);

  useEffect(() => {
    if (firebaseDb) republishCreditsRef.current?.();
  }, [firebaseDb]);

  useEffect(() => {
    if (!db) return;
    const republishWhenReady = () => {
      const token = contentDatabaseSessionRef.current?.token ?? null;
      if (
        globalDb === db &&
        databaseSessionRef.current === databaseSessionKey &&
        hasSuccessfulLiveContentReplication(db.name, token) &&
        isContentReplicationIdle(db.name)
      )
        republishCreditsRef.current?.();
    };
    const unsubscribe = subscribeToContentActivity(republishWhenReady);
    republishWhenReady();
    return unsubscribe;
  }, [db, databaseSessionKey]);

  const updater = useRef(new EventTarget());
  const syncRef = useRef<any>(null);
  const contentSyncActivityRef = useRef<ContentReplicationActivity | null>(
    null,
  );
  const initialContentReplicationActivityRef =
    useRef<ContentReplicationActivity | null>(null);
  const manualContentPullRef = useRef<any>(null);
  const manualContentPullActivityRef =
    useRef<ContentReplicationActivity | null>(null);
  const syncGenerationRef = useRef(0);
  const syncBatchSizeRef = useRef<number>(
    getReplicationOptions(isCapacitorNative()).contentLive.batch_size,
  );
  const contentLiveSyncDiagnosticRunRef = useRef<StartupReplicationRun | null>(
    null,
  );
  const remoteDbRef = useRef<PouchDB.Database | null>(null);
  const syncRetryRef = useRef(0);
  const replicateRef = useRef<any>(null);
  const initialContentRevisionWritesRef = useRef<ReturnType<
    typeof installBoundedRevisionWrites
  > | null>(null);
  const initialContentCheckpointSettlementRef = useRef<
    ((outcome: "complete" | "cancelled" | "failure") => void) | null
  >(null);
  const bibleSyncRef = useRef<any>(null);
  const bibleSyncRetryRef = useRef(0);
  const bibleReplicateRef = useRef<any>(null);
  const bibleReplicateRetryRef = useRef(0);
  const bibleRemoteDbRef = useRef<PouchDB.Database | null>(null);
  const bibleSetupSessionRef = useRef<string | null>(null);
  const bibleSetupGenerationRef = useRef(0);
  const bibleAuthorizationRetryBlockedRef = useRef(false);
  const bibleLocalInitRetryCountRef = useRef(0);
  const bibleLocalInitRetryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialSessionRetryRef = useRef(0);
  const lastSessionFailureKindRef =
    useRef<CouchSessionResult["failureKind"]>("server-connection");
  const lastSessionFailureDiagnosticRef = useRef<string | undefined>(undefined);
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

const cancelInitialContentReplication = useCallback(async () => {
    const settleCheckpoints = initialContentCheckpointSettlementRef.current;
    initialContentCheckpointSettlementRef.current = null;
    settleCheckpoints?.("cancelled");
    const revisionWrites = initialContentRevisionWritesRef.current;
    initialContentRevisionWritesRef.current = null;
    revisionWrites?.restore();
    const replication = replicateRef.current;
    replicateRef.current = null;
    await replication?.cancel();
  }, []);

  const getCouchSession = useCallback(
    async (canCommit: () => boolean = () => true, signal?: AbortSignal) => {
      const sessionRequestStartedAt = performance.now();
      recordStartupDiagnostic("database-session", "request.started");
      const sessionAtRequest = databaseSessionKey;
      const mayCommit = () =>
        databaseSessionRef.current === sessionAtRequest &&
        !signal?.aborted &&
        canCommit();
      if (scopedCouchDbAuthEnabled) {
        try {
          await ensureScopedCouchDbCredential({
            churchId: churchId || "",
            accountId: contentAccountId,
            databaseKey: activeDatabaseKey,
          });
          if (mayCommit()) setHasCouchSession(true);
          recordStartupDiagnostic("database-session", "request.finished", {
            success: true,
            transport: "scoped",
            durationMs: Math.round(performance.now() - sessionRequestStartedAt),
          });
          return { success: true } satisfies CouchSessionResult;
        } catch (error) {
          const authenticationFailure =
            (error as { status?: number })?.status === 401 ||
            (error as { status?: number })?.status === 403;
          if (mayCommit()) setHasCouchSession(false);
          recordStartupDiagnostic("database-session", "request.finished", {
            success: false,
            transport: "scoped",
            durationMs: Math.round(performance.now() - sessionRequestStartedAt),
          });
          if (!(error instanceof Error && error.name === "CouchDbCredentialScopeChangedError")) {
            console.error("Could not acquire scoped CouchDB credentials:", sanitizeStartupDiagnostic(error));
          }
          return {
            success: false,
            failureKind: authenticationFailure ? "authentication" : "server-connection",
            diagnostic: sanitizeStartupDiagnostic(error),
          } satisfies CouchSessionResult;
        }
      }
      const controller = new AbortController();
      const abortRequest = () => controller.abort();
      if (signal?.aborted) controller.abort();
      else signal?.addEventListener("abort", abortRequest, { once: true });
      const timeoutId = setTimeout(() => controller.abort(), 30000); // 30s timeout

      try {
        const response = await authenticatedApiFetchWithRecovery("api/getDbSession", {
          signal: controller.signal,
        });

        clearTimeout(timeoutId);

        // Check if response is actually JSON
        const contentType = response.headers.get("content-type");
        if (!contentType || !contentType.includes("application/json")) {
          console.warn("getCouchSession: Response is not JSON, skipping");
          if (mayCommit()) setHasCouchSession(false);
          recordStartupDiagnostic("database-session", "request.finished", {
            success: false,
            status: response.status,
            durationMs: Math.round(performance.now() - sessionRequestStartedAt),
          });
          return {
            success: false,
            failureKind:
              response.status === 401 || response.status === 403
                ? "authentication"
                : "server-connection",
            diagnostic: sanitizeStartupDiagnostic({
              status: response.status,
              name: "SessionRequestError",
            }),
          } satisfies CouchSessionResult;
        }

        const data = await response.json();
        const success = response.ok !== false && data.success === true;
        if (mayCommit()) setHasCouchSession(success);
        recordStartupDiagnostic("database-session", "request.finished", {
          success,
          status: response.status,
          durationMs: Math.round(performance.now() - sessionRequestStartedAt),
        });
        if (success) return { success: true } satisfies CouchSessionResult;
        return {
          success: false,
          failureKind:
            data.failureKind === "authentication" ||
            response.status === 401 ||
            response.status === 403
              ? "authentication"
              : "server-connection",
          diagnostic: sanitizeStartupDiagnostic({
            status: response.status,
            name: "SessionRequestError",
          }),
        } satisfies CouchSessionResult;
      } catch (error: any) {
        clearTimeout(timeoutId);
        recordStartupDiagnostic("database-session", "request.finished", {
          success: false,
          outcome: "network-error",
          durationMs: Math.round(performance.now() - sessionRequestStartedAt),
        });
        if (signal?.aborted) {
          return {
            success: false,
            failureKind: "server-connection",
            diagnostic: sanitizeStartupDiagnostic(error),
          } satisfies CouchSessionResult;
        }
        // Network error (server down, no internet, timeout)
        if (error.name === "AbortError" || error.name === "TypeError") {
          console.error("getCouchSession: Network error or timeout:", error);
        } else {
          console.error("getCouchSession: Error fetching session:", error);
        }
        return {
          success: false,
          failureKind: "server-connection",
          diagnostic: sanitizeStartupDiagnostic(error),
        } satisfies CouchSessionResult;
      } finally {
        clearTimeout(timeoutId);
        signal?.removeEventListener("abort", abortRequest);
      }
    },
    [scopedCouchDbAuthEnabled, churchId, contentAccountId, activeDatabaseKey, databaseSessionKey],
  );

  const syncDb = useCallback(
    (
      localDb: PouchDB.Database,
      remoteDb: PouchDB.Database,
      churchKey: string,
    ) => {
      contentSyncActivityRef.current?.release();
      contentDatabaseSessionRef.current?.invalidateLiveReplication();
      const syncActivity = trackContentReplication(localDb.name);
      contentSyncActivityRef.current = syncActivity;
      contentLiveSyncDiagnosticRunRef.current?.finish("replaced");
      contentLiveSyncDiagnosticRunRef.current = null;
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
            const nativeRetry = isCapacitorNative();
            const retryIdBatchSize = nativeRetry ? 100 : pendingIds.length;
            const retryOptions = getReplicationOptions(nativeRetry).contentRetry;
            for (let index = 0; index < pendingIds.length; index += retryIdBatchSize) {
              if (
                generation !== syncGenerationRef.current ||
                activeDatabaseKeyRef.current !== churchKey
              ) return;
              const targetedRetry = localDb.replicate.to(remoteDb, {
                retry: false,
                doc_ids: pendingIds.slice(index, index + retryIdBatchSize),
                ...retryOptions,
              }).on("denied", (error: any) => {
                rememberDeniedId(error);
              });
              const retryResult: any = await targetedRetry;
              for (const error of retryResult?.errors || []) {
                rememberDeniedId(error);
              }
            }
            if (
              generation !== syncGenerationRef.current ||
              activeDatabaseKeyRef.current !== churchKey
            ) return;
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
          const contentLiveOptions = getReplicationOptions(isCapacitorNative()).contentLive;
          const syncOptions = {
            retry: true,
            live: true,
            selector: { _id: { $ne: "media" } },
            batch_size: syncBatchSizeRef.current,
            batches_limit: contentLiveOptions.batches_limit,
          };
          const diagnosticRun = beginStartupReplication("content", {
            kind: "live-sync",
            batchSize: syncOptions.batch_size,
            batchesLimit: syncOptions.batches_limit,
          });
          contentLiveSyncDiagnosticRunRef.current = diagnosticRun;
          const liveSync = localDb.sync(remoteDb, syncOptions);
          syncRef.current = liveSync;
          liveSync
          .on("change", (event) => {
            const changeDocs = (event as { change?: { docs?: unknown[] } })
              ?.change?.docs;
            diagnosticRun.recordBatch(changeDocs?.length ?? 0);
            if (event.direction === "pull") {
              updater.current.dispatchEvent(
                new CustomEvent("update", { detail: event.change.docs }),
              );
              if (
                (
                  event.change.docs as Array<{ docType?: string }> | undefined
                )?.some(
                  (doc) =>
                    doc.docType === "song-v2-cleanup" ||
                    doc.docType === "song-v2-cleanup-discovery",
                )
              ) {
                scheduleSongV2CleanupMaintenance(localDb);
              }
            }
          })
          .on("active", () => {
            recordStartupDiagnostic("content", "live-sync.active");
            contentDatabaseSessionRef.current?.invalidateLiveReplication();
            syncActivity.setBusy(true);
            if (syncRef.current === liveSync) {
              setConnectionStatus({
                status: "connected",
                retryCount: syncRetryRef.current,
              });
            }
          })
          .on("paused", (error?: unknown) => {
            if (error) {
              diagnosticRun.recordRetry((error as { status?: number }).status);
              contentDatabaseSessionRef.current?.invalidateLiveReplication();
            } else {
              contentDatabaseSessionRef.current?.markLiveReplicationComplete();
            }
            syncActivity.setBusy(Boolean(error));
            if (syncRef.current === liveSync) {
              if (error) {
                setConnectionStatus((current) =>
                  current.status === "failed"
                    ? current
                    : {
                        status: "retrying",
                        retryCount: Math.max(syncRetryRef.current, 1),
                      },
                );
              } else {
                syncRetryRef.current = 0;
                setConnectionStatus({ status: "connected", retryCount: 0 });
              }
            }
          })
          .on("denied", (error: any) => {
            contentDatabaseSessionRef.current?.invalidateLiveReplication();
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
            contentDatabaseSessionRef.current?.invalidateLiveReplication();
            syncActivity.setBusy(true);
            void handleSyncError(error, liveSync);
          })
          .on("complete", () => {
            contentDatabaseSessionRef.current?.invalidateLiveReplication();
            diagnosticRun.finish("complete");
            if (contentLiveSyncDiagnosticRunRef.current === diagnosticRun) {
              contentLiveSyncDiagnosticRunRef.current = null;
            }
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
        contentLiveSyncDiagnosticRunRef.current?.finish("error");
        contentLiveSyncDiagnosticRunRef.current = null;
        if (error?.status === 413) {
          if (!canRetrySync413(syncBatchSizeRef.current)) {
            syncRef.current = null;
            failedSync.cancel();
            const message =
              "Sync is blocked because one database document is too large to upload. Local changes remain on this device and may not reach other devices. Contact support before continuing.";
            console.error(
              "Controller replication blocked by HTTP 413 at batch_size 1; an individual document is likely too large.",
              error,
            );
            setConnectionStatus({
              status: "failed",
              retryCount: 0,
              failureReason: "push-too-large",
              message,
            });
            return;
          }
          syncBatchSizeRef.current = nextSyncBatchSize(
            syncBatchSizeRef.current,
          );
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
            const sessionResult = await getCouchSession(
              () =>
                generation === syncGenerationRef.current &&
                activeDatabaseKeyRef.current === churchKey,
            );
            if (
              generation !== syncGenerationRef.current ||
              activeDatabaseKeyRef.current !== churchKey
            )
              return;
            if (syncRef.current !== null) return;
            if (!sessionResult.success) {
              if (retryCount >= MAX_REPLICATION_AUTH_RETRIES) {
                const message =
                  "Sync could not renew the server session. Sign in again to resume syncing.";
                setConnectionStatus({
                  status: "failed",
                  retryCount,
                  failureReason: "replication",
                  message,
                });
                return;
              }
              await backoff(retryCount);
              if (
                generation !== syncGenerationRef.current ||
                activeDatabaseKeyRef.current !== churchKey
              )
                return;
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
    [getCouchSession],
  );

  const pullFromRemote = useCallback(() => {
    const remote = remoteDbRef.current;
    if (!db || !remote || !isAuthenticatedSession) return;
    manualContentPullRef.current?.cancel();
    manualContentPullActivityRef.current?.release();
    const activity = trackContentReplication(db.name);
    manualContentPullActivityRef.current = activity;
    const pull = remote.replicate
      .to(db, {
        retry: false,
        ...getReplicationOptions(isCapacitorNative()).content,
        selector: { _id: { $ne: "media" } },
      })
      .on("change", (info: any) => {
        if (info.docs?.length) {
          updater.current.dispatchEvent(
            new CustomEvent("update", { detail: info.docs }),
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
      const replicationOptions = getReplicationOptions(isCapacitorNative()).bibleLive;
      const diagnosticRun = beginStartupReplication("bible", {
        kind: "live-pull",
        batchSize: replicationOptions.batch_size,
        batchesLimit: replicationOptions.batches_limit,
      });
      recordStartupDiagnostic("bible", "live-pull.started");

      bibleSyncRef.current = remoteDb
        .replicate.to(localDb, {
          live: true,
          retry: true,
          ...replicationOptions,
        })
        .on("change", (info) => {
          diagnosticRun.recordBatch(
            (info as { docs?: unknown[] }).docs?.length ?? 0,
          );
        })
        .on("active", () => {
          recordStartupDiagnostic("bible", "live-pull.active");
        })
        .on("paused", (error?: unknown) => {
          if (error) {
            diagnosticRun.recordRetry((error as { status?: number }).status);
          }
        })
        .on("error", async (error: any) => {
          diagnosticRun.finish("error");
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
            const sessionResult = await getCouchSession(isCurrentSetup);
            if (!isCurrentSetup()) return;
            if (!sessionResult.success) {
              bibleSyncRetryRef.current++;
              if (bibleSyncRetryRef.current > MAX_REPLICATION_AUTH_RETRIES) {
                setConnectionStatus({
                  status: "failed",
                  retryCount: bibleSyncRetryRef.current,
                });
                return;
              }
              await backoff(bibleSyncRetryRef.current);
            } else {
              bibleSyncRetryRef.current = 0;
            }
          }
        })
        .on("complete", (result: { status?: string }) => {
          diagnosticRun.finish(
            result?.status === "cancelled" ? "cancelled" : "complete",
          );
        });
    },
    [getCouchSession, scopedCouchDbAuthEnabled]
  );

  useEffect(() => {
    let cancelled = false;
    let retryTimeout: number | undefined;
    let resolveRetry: (() => void) | undefined;
    const requestController = new AbortController();
    const isCurrentSession = () =>
      !cancelled && databaseSessionRef.current === databaseSessionKey;
    const waitForRetry = (retryCount: number) =>
      new Promise<void>((resolve) => {
        resolveRetry = resolve;
        const delay = Math.min(30000, 5000 * 2 ** retryCount);
        retryTimeout = window.setTimeout(() => {
          retryTimeout = undefined;
          resolveRetry = undefined;
          resolve();
        }, delay);
      });
    const attemptSession = async () => {
      if (isGuestSession && shouldInitializeControllerData) {
        if (!hasCheckedSession) {
          initialSessionRetryRef.current = 0;
          setHasCouchSession(true);
          setConnectionStatus({ status: "connected", retryCount: 0 });
          setHasCheckedSession(true);
        }
        return;
      }

      if (
        shouldInitializeControllerData &&
        !hasCheckedSession &&
        !isGuestSession
      ) {
        lastSessionFailureKindRef.current = "server-connection";
        lastSessionFailureDiagnosticRef.current = undefined;
        setConnectionStatus({ status: "connecting", retryCount: 0 });
        const sessionAtCheck = databaseSessionKey;
        const serverVersion = await getServerVersionInfo();
        if (!isCurrentSession() || databaseSessionRef.current !== sessionAtCheck) return;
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
        for (
          let retryCount = 0;
          retryCount <= MAX_INITIAL_SESSION_RETRIES;
          retryCount += 1
        ) {
          if (!isCurrentSession()) return;
          recordStartupDiagnostic("database-session", "attempt", {
            attempt: retryCount + 1,
          });
          noteStartupActivity(databaseSessionKey, true);
          const sessionResult = await getCouchSession(
            isCurrentSession,
            requestController.signal,
          );
          if (!isCurrentSession()) return;
          noteStartupActivity(databaseSessionKey);

          if (sessionResult.success) {
            initialSessionRetryRef.current = 0;
            lastSessionFailureKindRef.current = undefined;
            lastSessionFailureDiagnosticRef.current = undefined;
            setConnectionStatus({ status: "connected", retryCount: 0 });
            noteStartupActivity(databaseSessionKey, true);
            setHasCheckedSession(true);
            return;
          }

          lastSessionFailureKindRef.current =
            sessionResult.failureKind ?? "server-connection";
          lastSessionFailureDiagnosticRef.current = sessionResult.diagnostic;
          initialSessionRetryRef.current = retryCount + 1;
          if (retryCount < MAX_INITIAL_SESSION_RETRIES) {
            const nextRetryCount = retryCount + 1;
            setConnectionStatus({
              status: "retrying",
              retryCount: nextRetryCount,
            });
            noteStartupActivity(databaseSessionKey, true);
            await waitForRetry(nextRetryCount);
          }
        }

        if (!isCurrentSession()) return;
        console.error(
          `Failed to establish session after ${MAX_INITIAL_SESSION_RETRIES} attempts. Server may be down.`,
        );
        const message = `WorshipSync couldn't connect to the server after ${MAX_INITIAL_SESSION_RETRIES} retries. Check your connection, then reload WorshipSync.`;
        const failureKind = lastSessionFailureKindRef.current;
        const failureMessage =
          failureKind === "authentication"
            ? "WorshipSync couldn't verify its database session after automatic retries. Reload WorshipSync to try again. If this continues, contact support."
            : message;
        setConnectionStatus({
          status: "failed",
          retryCount: MAX_INITIAL_SESSION_RETRIES,
          message: failureMessage,
        });
        setStartupFailure(databaseSessionKey, {
          kind: failureKind,
          message: failureMessage,
          diagnostic:
            lastSessionFailureDiagnosticRef.current ??
            (failureKind === "authentication"
              ? "The server rejected the session credentials"
              : "Connection attempts were exhausted"),
        });
        setHasCheckedSession(true);
      }
    };

    void attemptSession();
    return () => {
      cancelled = true;
      requestController.abort();
      if (retryTimeout !== undefined) {
        window.clearTimeout(retryTimeout);
        retryTimeout = undefined;
        resolveRetry?.();
        resolveRetry = undefined;
      }
    };
  }, [
    getCouchSession,
    scopedCouchDbAuthEnabled,
    hasCheckedSession,
    isGuestSession,
    shouldInitializeControllerData,
    databaseSessionKey,
    noteStartupActivity,
    setStartupFailure,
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
  }, [loginState, databaseSessionKey, isGuestSession]);

  useEffect(() => {
    let cancelled = false;
    const databaseOpenController = new AbortController();
    const setupDb = async () => {
      const sessionAtStart = databaseSessionKey;
      const isCurrentSession = () =>
        !cancelled && databaseSessionRef.current === sessionAtStart;
      const setupStartedAt = performance.now();
      recordStartupDiagnostic("content", "database-setup.started");
      noteStartupActivity(sessionAtStart, true);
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
          recordLocalDatabaseOpen("content", localDb);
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
          noteStartupActivity(sessionAtStart, true);
          dbSessionRef.current = sessionAtStart;
          setDbProgress(100);
          contentDbRef.current = localDb;
          setDb(localDb);
          setIsDbSetup(true);
          recordStartupDiagnostic("content", "database-setup.ready", {
            durationMs: Math.round(performance.now() - setupStartedAt),
          });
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
              console.error(
                "Failed to create PouchDB after retry:",
                retryError,
              );
              if (isCurrentSession()) {
                setStartupFailure(sessionAtStart, {
                  kind: "local-storage",
                  message:
                    getLocalDatabaseFailureMessage("open", getPlatformCapabilities().surface),
                  diagnostic: sanitizeStartupDiagnostic(retryError),
                });
              }
              return;
            }
          } else {
            throw dbError;
          }
        }

        recordLocalDatabaseOpen("content", localDb);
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
        recordStartupDiagnostic("content", "database-setup.ready", {
          durationMs: Math.round(performance.now() - setupStartedAt),
        });
        noteStartupActivity(sessionAtStart, true);
      } catch (error) {
        if (!isCurrentSession()) return;
        console.error("Error in setupDb:", error);
        recordStartupDiagnostic("content", "database-setup.failed", {
          durationMs: Math.round(performance.now() - setupStartedAt),
        });
        setStartupFailure(sessionAtStart, {
          kind: "local-storage",
          message: getLocalDatabaseFailureMessage("prepare", getPlatformCapabilities().surface),
          diagnostic: sanitizeStartupDiagnostic(error),
        });
      }
    };
    if (shouldInitializeContentDatabase && !isDbSetup) void setupDb();
    return () => {
      cancelled = true;
      databaseOpenController.abort();
    };
  }, [
    shouldInitializeContentDatabase,
    databaseSessionKey,
    churchId,
    activeDatabaseKey,
    broadcastDatabaseKey,
    contentAccountId,
    isGuestSession,
    isDbSetup,
    noteStartupActivity,
    setStartupFailure,
  ]);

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
  const contentDatabaseSessionRef = useRef<ReturnType<
    typeof beginContentDatabaseSession
  > | null>(null);
  const canCreateBootstrapDocuments = useCallback(() => {
    if (
      (!isAuthenticatedSession && !isGuestSession) ||
      !shouldInitializeContentDatabase
    )
      return false;
    if (
      !db ||
      globalDb !== db ||
      databaseSessionRef.current !== databaseSessionKey ||
      dbSessionRef.current !== databaseSessionKey
    )
      return false;
    if (isGuestSession) return true;
    const session = contentDatabaseSessionRef.current;
    return Boolean(
      session && hasSuccessfulInitialContentReplication(db.name, session.token),
    );
  }, [
    db,
    databaseSessionKey,
    isGuestSession,
    isAuthenticatedSession,
    shouldInitializeContentDatabase,
  ]);
  const bootstrapReady = useSyncExternalStore(
    subscribeToContentActivity,
    canCreateBootstrapDocuments,
    () => false,
  );
  const currentLocalDatabaseName = isGuestSession
    ? GUEST_DATABASE_NAME
    : `worship-sync-${activeDatabaseKey}`;
  const localDatabaseReady = Boolean(
    isDbSetup &&
    db &&
    db.name === currentLocalDatabaseName &&
    dbSessionRef.current === databaseSessionKey,
  );
  const startupStage: ControllerStartupInfo["stage"] = (() => {
    if (!shouldInitializeControllerData) return "idle";
    if (activeStartupMetadata.failure) return "failed";
    if (bootstrapReady) return "completed";
    if (connectionStatus.status === "retrying") {
      return localDatabaseReady
        ? "reconnecting"
        : "preparing-local-database-and-reconnecting";
    }
    if (activeReplicationPhase === "finalizing") {
      return "finalizing-initialization";
    }
    if (activeReplicationPhase === "synchronizing") {
      return "synchronizing-database-content";
    }
    if (activeReplicationPhase === "preparing") {
      return "preparing-database-sync";
    }
    if (!localDatabaseReady) {
      if (!hasCheckedSession && connectionStatus.status === "connecting") {
        return "preparing-local-database-and-connecting";
      }
      return "preparing-local-database";
    }
    if (!hasCheckedSession || !hasCouchSession) return "connecting-to-server";
    return "preparing-database-sync";
  })();
  const startupInfo = useMemo<ControllerStartupInfo>(
    () => ({
      stage: startupStage,
      startedAt: activeStartupMetadata.startedAt,
      lastMeaningfulActivityAt: activeStartupMetadata.lastMeaningfulActivityAt,
      failure: activeStartupMetadata.failure,
    }),
    [
      startupStage,
      activeStartupMetadata.startedAt,
      activeStartupMetadata.lastMeaningfulActivityAt,
      activeStartupMetadata.failure,
    ],
  );
  const readyDiagnosticSessionRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      !startupDatabasePlan.content ||
      !startupDatabasePlan.bible ||
      startupStage !== "completed" ||
      readyDiagnosticSessionRef.current === databaseSessionKey
    ) {
      return;
    }
    readyDiagnosticSessionRef.current = databaseSessionKey;
    recordStartupDiagnostic("startup", "application.ready", {
      startupDurationMs: Math.max(
        0,
        Date.now() - activeStartupMetadata.startedAt,
      ),
      sessionKind: isAuthenticatedSession
        ? "authenticated"
        : isGuestSession
          ? "guest"
          : "unknown",
    });
  }, [
    activeStartupMetadata.startedAt,
    databaseSessionKey,
    isAuthenticatedSession,
    isGuestSession,
    startupDatabasePlan.bible,
    startupDatabasePlan.content,
    startupStage,
  ]);
  const dbProgressForCurrentSession =
    dbProgressSessionRef.current === databaseSessionKey ? dbProgress : null;
  const currentDbProgress =
    bootstrapReady || dbProgressForCurrentSession === 100
      ? 100
      : dbProgressForCurrentSession;
  const currentBibleDbProgress =
    bibleProgressSessionRef.current === databaseSessionKey
      ? bibleDbProgress
      : null;
  useEffect(() => {
    if (
      !db ||
      !isAuthenticatedSession ||
      dbSessionRef.current !== databaseSessionKey
    ) {
      return;
    }
    const localDb = db;
    const contentDatabaseSession = beginContentDatabaseSession(localDb.name);
    contentDatabaseSessionRef.current = contentDatabaseSession;
    const sourceDatabaseName = `worship-sync-${activeDatabaseKey}`;
    noteStartupActivity(databaseSessionKey, true);
    // This concrete PouchDB instance already completed its first remote pull.
    // Keep that fact when authentication refreshes the same local DB session.
    if (initialRemoteDatabaseRef.current === localDb) {
      contentDatabaseSession.markInitialReplicationComplete();
    }
    let active = true;
    const checkpointCheckStartedAt = performance.now();
    void hasVerifiedInitialContentReplication(localDb, sourceDatabaseName)
      .then((wasPreviouslyInitialized) => {
        if (
          !active ||
          databaseSessionRef.current !== databaseSessionKey ||
          contentDatabaseSessionRef.current !== contentDatabaseSession
        ) {
          return;
        }
        recordStartupDiagnostic("content", "checkpoint.checked", {
          exists: wasPreviouslyInitialized,
          durationMs: Math.round(performance.now() - checkpointCheckStartedAt),
        });
        if (wasPreviouslyInitialized) {
          contentDatabaseSession.markInitialReplicationComplete();
          setDbProgress(100);
          noteStartupActivity(databaseSessionKey, true);
        }
      })
      .catch((error) => {
        if (
          !active ||
          databaseSessionRef.current !== databaseSessionKey ||
          contentDatabaseSessionRef.current !== contentDatabaseSession
        ) {
          return;
        }
        recordStartupDiagnostic("content", "checkpoint.failed", {
          durationMs: Math.round(performance.now() - checkpointCheckStartedAt),
        });
        console.error(
          "Could not verify the local content replication checkpoint:",
          error,
        );
        setStartupFailure(databaseSessionKey, {
          kind: "local-storage",
          message: getLocalDatabaseFailureMessage("verify", getPlatformCapabilities().surface),
          diagnostic: sanitizeStartupDiagnostic(error),
        });
      });
    return () => {
      active = false;
      cancelBibleItemCleanupRetry(localDb, contentDatabaseSession.token);
      contentDatabaseSession.release();
      if (contentDatabaseSessionRef.current === contentDatabaseSession) {
        contentDatabaseSessionRef.current = null;
      }
    };
  }, [
    db,
    databaseSessionKey,
    activeDatabaseKey,
    isAuthenticatedSession,
    noteStartupActivity,
    setStartupFailure,
  ]);

  useEffect(() => {
    if (
      !shouldInitializeContentDatabase ||
      !db ||
      !hasCouchSession ||
      !isAuthenticatedSession ||
      !canStartContentPull ||
      dbSessionRef.current !== databaseSessionKey ||
      initialRemoteDatabaseRef.current === db
    )
      return;
    let cancelled = false;
    let pullActive = true;
    let initialPullDiagnosticRun: StartupReplicationRun | null = null;
    let revisionWritesForThisPull: ReturnType<
      typeof installBoundedRevisionWrites
    > | null = null;
    let collectFetchTimings = false;
    let sourceBatchSequence: unknown = null;
    const fetchTiming = {
      totalDurationMs: 0,
      requestCount: 0,
      lastBatchDurationMs: 0,
    };
    const checkpointTokensBySequence = new Map<
      string,
      ReplicationBatchDiagnosticToken
    >();
    const unsequencedCheckpointTokens: ReplicationBatchDiagnosticToken[] = [];
    const sequenceKey = (value: unknown) => {
      try {
        return JSON.stringify(value) ?? String(value);
      } catch {
        return String(value);
      }
    };
    const settlePendingCheckpointTokens = (
      outcome: "complete" | "cancelled" | "failure",
    ) => {
      const pending = [
        ...checkpointTokensBySequence.values(),
        ...unsequencedCheckpointTokens,
      ];
      checkpointTokensBySequence.clear();
      unsequencedCheckpointTokens.splice(0);
      pending.forEach((token) =>
        markReplicationBatchCheckpoint(token, outcome),
      );
    };
    const sessionAtStart = databaseSessionKey;
    const isCurrentSession = () =>
      !cancelled && databaseSessionRef.current === sessionAtStart;
    const isActivePull = () => pullActive && isCurrentSession();
    const localDb = db;
    const contentDatabaseSession = contentDatabaseSessionRef.current;
    if (!contentDatabaseSession) return;
    const connectRemote = async () => {
      let pullActivity: ContentReplicationActivity | null = null;
      let pullFailed = false;
      let authRecovery: Promise<void> | null = null;
      const recoverInitialReplicationSession = () => {
        if (authRecovery) return authRecovery;
        authRecovery = (async () => {
          let lastFailureKind: NonNullable<CouchSessionResult["failureKind"]> =
            "authentication";
          let lastFailureDiagnostic: string | undefined;
          for (
            let retryCount = 1;
            retryCount <= MAX_REPLICATION_AUTH_RETRIES;
            retryCount += 1
          ) {
            if (!isActivePull()) return;
            initialPullDiagnosticRun?.recordRetry();
            recordStartupDiagnostic("content", "session-recovery.attempt", {
              attempt: retryCount,
            });
            setConnectionStatus({ status: "retrying", retryCount });
            noteStartupActivity(sessionAtStart, true);
            const sessionResult = await getCouchSession(() => false);
            if (!isActivePull()) return;
            if (sessionResult.success) {
              setHasCouchSession(true);
              setConnectionStatus({ status: "connected", retryCount: 0 });
              noteStartupActivity(sessionAtStart, true);
              setInitialPullRestartVersion((current) => current + 1);
              return;
            }
            lastFailureKind = sessionResult.failureKind ?? "server-connection";
            lastFailureDiagnostic = sessionResult.diagnostic;
            if (retryCount < MAX_REPLICATION_AUTH_RETRIES) {
              await backoff(retryCount, 5000, 30000);
            }
          }

          if (!isActivePull()) return;
          const message =
            lastFailureKind === "authentication"
              ? "WorshipSync couldn't verify its database session after automatic retries. Reload WorshipSync to try again. If this continues, contact support."
              : "WorshipSync couldn't reconnect to the server for database sync. Check your connection, then reload WorshipSync.";
          setConnectionStatus({
            status: "failed",
            retryCount: MAX_REPLICATION_AUTH_RETRIES,
            message,
          });
          setStartupFailure(sessionAtStart, {
            kind: lastFailureKind,
            message,
            diagnostic:
              lastFailureDiagnostic ??
              (lastFailureKind === "authentication"
                ? "The server rejected the renewed session"
                : "Server connection attempts were exhausted"),
          });
          pullActive = false;
          if (
            initialContentCheckpointSettlementRef.current ===
            settlePendingCheckpointTokens
          ) {
            initialContentCheckpointSettlementRef.current = null;
          }
          initialPullDiagnosticRun?.finish("cancelled");
          await cancelInitialContentReplication();
        })().finally(() => {
          authRecovery = null;
        });
        return authRecovery;
      };
      try {
        const remoteSourceDbName = `worship-sync-${
          isGuestSession ? DEMO_DATABASE_KEY : activeDatabaseKey
        }`;
        const remoteUrl = `${import.meta.env.VITE_COUCHDB_HOST}/${remoteSourceDbName}`;
        let remoteDb: PouchDB.Database;
        try {
          const credentialScope = {
            churchId: churchId || "",
            accountId: contentAccountId,
            databaseKey: activeDatabaseKey,
          };
          const scopedFetch = scopedCouchDbAuthEnabled
            ? createScopedCouchDbFetch(credentialScope)
            : undefined;
          remoteDb = new PouchDB(remoteUrl, {
            fetch: async (url, options: any) => {
              const opts = { ...(options ?? {}), credentials: "include" };
              const startedAt = performance.now();
              try {
                return scopedFetch
                  ? await scopedFetch(url, opts)
                  : await fetch(url, opts);
              } finally {
                if (collectFetchTimings && isActivePull()) {
                  const durationMs = Math.max(0, performance.now() - startedAt);
                  fetchTiming.totalDurationMs += durationMs;
                  fetchTiming.requestCount += 1;
                }
              }
            },
          });
          if (!isActivePull()) {
            void remoteDb.close();
            return;
          }
          recordStartupDiagnostic("content", "remote-client.created");
          remoteDbRef.current = remoteDb;
          globalRemoteContentDb = remoteDb;
        } catch (remoteError) {
          console.error("Error creating remote PouchDB:", remoteError);
          if (isActivePull()) {
            setStartupFailure(sessionAtStart, {
              kind: "remote-database",
              message:
                "WorshipSync couldn't prepare database synchronization. Check your server connection, then reload WorshipSync.",
              diagnostic: sanitizeStartupDiagnostic(remoteError),
            });
          }
          return;
        }

        if (!isActivePull()) {
          void remoteDb.close();
          return;
        }
        contentLiveSyncDiagnosticRunRef.current?.finish("replaced");
        contentLiveSyncDiagnosticRunRef.current = null;
        syncRef.current?.cancel();
        await cancelInitialContentReplication();
        if (!isActivePull()) return;
        initialContentReplicationActivityRef.current?.release();
        const activePullActivity = trackContentReplication(localDb.name);
        pullActivity = activePullActivity;
        initialContentReplicationActivityRef.current = activePullActivity;
        setReplicationPhase(sessionAtStart, "preparing");
        noteStartupActivity(sessionAtStart, true);
        const progressForThisReplication = createReplicationProgressTracker();
        let lastObservedPendingChangeRows: number | null = null;
        const replicationOptions = getReplicationOptions(isCapacitorNative()).content;
        initialPullDiagnosticRun = beginStartupReplication("content", {
          batchSize: replicationOptions.batch_size,
          batchesLimit: replicationOptions.batches_limit,
        });
        const revisionWrites = installBoundedRevisionWrites(
          localDb as unknown as {
            bulkDocs: (...args: unknown[]) => Promise<unknown[]>;
          },
          {
            // An accepted write stays bound to this local database and is allowed to finish
            // even if its pull is retired; the event handlers below suppress stale results.
            onBatchStart: (summary, boundedWriteProcessingActivated) => {
              if (!isActivePull()) return undefined;
              const fetchHeadersDurationMs = Math.max(
                0,
                fetchTiming.totalDurationMs - fetchTiming.lastBatchDurationMs,
              );
              fetchTiming.lastBatchDurationMs = fetchTiming.totalDurationMs;
              return beginReplicationBatchDiagnostics(
                summary,
                boundedWriteProcessingActivated,
                {
                  databaseCategory: "content",
                  replicationKind: "initial-pull",
                  lastObservedPendingChangeRows: lastObservedPendingChangeRows,
                  fetchHeadersDurationMs,
                  detailed: isStartupDiagnosticsActive(),
                },
              );
            },
            onTransaction: (token, transaction) => {
              if (
                isActivePull() &&
                token &&
                typeof token === "object" &&
                "summary" in token
              ) {
                recordReplicationWriteTransaction(
                  token as ReplicationBatchDiagnosticToken,
                  transaction,
                );
              }
            },
            onBatchFinish: (token, summary, metrics, outcome) => {
              if (!token || typeof token !== "object" || !("summary" in token))
                return;
              const diagnosticToken = token as ReplicationBatchDiagnosticToken;
              if (!isActivePull()) {
                finishReplicationBatchDiagnostics(
                  diagnosticToken,
                  summary,
                  metrics,
                  "cancelled",
                );
                return;
              }
              finishReplicationBatchDiagnostics(
                diagnosticToken,
                summary,
                metrics,
                outcome,
              );
              if (outcome === "complete") {
                if (
                  sourceBatchSequence === null ||
                  sourceBatchSequence === undefined
                ) {
                  unsequencedCheckpointTokens.push(diagnosticToken);
                } else {
                  checkpointTokensBySequence.set(
                    sequenceKey(sourceBatchSequence),
                    diagnosticToken,
                  );
                }
              } else {
                markReplicationBatchCheckpoint(
                  diagnosticToken,
                  outcome === "cancelled" ? "cancelled" : "failure",
                );
              }
            },
          },
        );
        revisionWritesForThisPull = revisionWrites;
        initialContentRevisionWritesRef.current = revisionWrites;
        initialContentCheckpointSettlementRef.current =
          settlePendingCheckpointTokens;
        collectFetchTimings = true;

        const initialReplication = remoteDb.replicate.to(localDb, {
          retry: true,
          ...replicationOptions,
          selector: { _id: { $ne: "media" } },
        });
        replicateRef.current = initialReplication
          .on("change", (info) => {
            if (!isActivePull()) return;
            const change = info as { pending?: unknown; docs?: unknown[] };
            lastObservedPendingChangeRows = Number.isFinite(change.pending)
              ? Number(change.pending)
              : null;
            initialPullDiagnosticRun?.recordBatch(change.docs?.length ?? 0);
            noteStartupActivity(sessionAtStart);
            if (Array.isArray(change.docs) && change.docs.length > 0) {
              setReplicationPhase(sessionAtStart, "synchronizing");
            }
            const progress = progressForThisReplication(change.pending);
            if (progress === null) return;
            setDbProgress((current) => {
              if (
                !isActivePull() ||
                hasSuccessfulInitialContentReplication(
                  localDb.name,
                  contentDatabaseSession.token,
                )
              ) {
                return current;
              }
              return current === progress ? current : progress;
            });
          })
          .on("active", () => {
            if (!isActivePull()) return;
            recordStartupDiagnostic("content", "replication.active");
            setReplicationPhase(sessionAtStart, "synchronizing");
            noteStartupActivity(sessionAtStart);
            setConnectionStatus((current) =>
              current.status === "retrying"
                ? { status: "connected", retryCount: 0 }
                : current,
            );
          })
          .on(
            "checkpoint" as any,
            (info: { checkpoint?: unknown; start_next_batch?: unknown }) => {
              if (!isActivePull() || !info) return;
              if (
                Object.prototype.hasOwnProperty.call(info, "start_next_batch")
              ) {
                sourceBatchSequence = info.start_next_batch;
                if (
                  sourceBatchSequence !== null &&
                  sourceBatchSequence !== undefined
                ) {
                  const key = sequenceKey(sourceBatchSequence);
                  const previousAttempt = checkpointTokensBySequence.get(key);
                  if (previousAttempt) {
                    checkpointTokensBySequence.delete(key);
                    markReplicationBatchCheckpoint(previousAttempt, "failure");
                  }
                }
                return;
              }
              if (!Object.prototype.hasOwnProperty.call(info, "checkpoint"))
                return;
              const checkpointKey = sequenceKey(info.checkpoint);
              const checkpointedBatch =
                checkpointTokensBySequence.get(checkpointKey);
              if (checkpointedBatch) {
                checkpointTokensBySequence.delete(checkpointKey);
                markReplicationBatchCheckpoint(checkpointedBatch, "complete");
              } else if (unsequencedCheckpointTokens.length === 1) {
                markReplicationBatchCheckpoint(
                  unsequencedCheckpointTokens.shift()!,
                  "complete",
                );
              }
            },
          )
          .on("paused", (error?: unknown) => {
            if (!isActivePull()) return;
            if (error) {
              const status = (error as { status?: number })?.status;
              initialPullDiagnosticRun?.recordRetry(status);
              setConnectionStatus((current) =>
                current.status === "failed"
                  ? current
                  : {
                      status: "retrying",
                      retryCount: Math.max(current.retryCount, 1),
                    },
              );
              noteStartupActivity(sessionAtStart);
              if (status === 401 || status === 403) {
                void recoverInitialReplicationSession();
              }
            } else {
              setConnectionStatus((current) =>
                current.status === "retrying"
                  ? { status: "connected", retryCount: 0 }
                  : current,
              );
            }
          })
          .on("error", async (error: any) => {
            if (!isActivePull()) return;
            initialPullDiagnosticRun?.finish("error");
            settlePendingCheckpointTokens("failure");
            if (initialContentRevisionWritesRef.current === revisionWrites) {
              revisionWrites.restore();
              initialContentRevisionWritesRef.current = null;
            }
            if (!isCurrentSession()) return;
            pullFailed = true;
            console.error(
              "Replication error:",
              sanitizeStartupDiagnostic(error),
            );
            if (error.status === 401) {
              await recoverInitialReplicationSession();
              return;
            }
            if (error.status === 403) {
              replicateRef.current?.cancel();
              replicateRef.current = null;
              pullActive = false;
              if (
                initialContentCheckpointSettlementRef.current ===
                settlePendingCheckpointTokens
              ) {
                initialContentCheckpointSettlementRef.current = null;
              }
              activePullActivity.release();
              if (initialContentReplicationActivityRef.current === activePullActivity) {
                initialContentReplicationActivityRef.current = null;
              }
              setConnectionStatus({
                status: "failed",
                retryCount: syncRetryRef.current,
                failureReason: "replication",
                message: "CouchDB denied content access. Local content remains on this device and was not removed.",
              });
              initialPullDiagnosticRun?.finish("error");
              return;
            }
            pullActive = false;
            if (
              initialContentCheckpointSettlementRef.current ===
              settlePendingCheckpointTokens
            ) {
              initialContentCheckpointSettlementRef.current = null;
            }
            const message =
              "The initial database sync couldn't finish. Check your connection, then reload WorshipSync to try again.";
            setConnectionStatus((current) => ({
              ...current,
              status: "failed",
              failureReason: "replication",
              message,
            }));
            setStartupFailure(sessionAtStart, {
              kind: "replication",
              message,
              diagnostic: sanitizeStartupDiagnostic(error),
            });
          })
          .on(
            "complete",
            (result: {
              status?: string;
              ok?: boolean;
              errors?: unknown[];
              docs_read?: number;
              docs_written?: number;
              doc_write_failures?: number;
              last_seq?: unknown;
            }) => {
              if (!isActivePull()) return;
              initialPullDiagnosticRun?.finish(
                result?.status === "cancelled" ? "cancelled" : "complete",
              );
              const terminalBatchOutcome =
                result?.status === "cancelled"
                  ? "cancelled"
                  : result?.ok === false || result?.errors?.length
                    ? "failure"
                    : "complete";
              settlePendingCheckpointTokens(terminalBatchOutcome);
              if (terminalBatchOutcome !== "complete") pullActive = false;
              if (
                terminalBatchOutcome !== "complete" &&
                initialContentCheckpointSettlementRef.current ===
                  settlePendingCheckpointTokens
              ) {
                initialContentCheckpointSettlementRef.current = null;
              }
              if (initialContentRevisionWritesRef.current === revisionWrites) {
                revisionWrites.restore();
                initialContentRevisionWritesRef.current = null;
              }
              if (!isCurrentSession() || pullFailed) return;
              if (
                result?.status === "cancelled" ||
                result?.ok === false ||
                result?.errors?.length
              ) {
                const message =
                  "The initial database sync ended before it was complete. Check your connection, then reload WorshipSync to try again.";
                setConnectionStatus((current) => ({
                  ...current,
                  status: "failed",
                  failureReason: "replication",
                  message,
                }));
                setStartupFailure(sessionAtStart, {
                  kind: "replication",
                  message,
                  diagnostic:
                    result?.status === "cancelled"
                      ? "The active replication was cancelled"
                      : sanitizeStartupDiagnostic(
                          result?.errors?.[0] ?? result,
                        ),
                });
                return;
              }
              setReplicationPhase(sessionAtStart, "finalizing");
              noteStartupActivity(sessionAtStart, true);
              void (async () => {
                try {
                  await recordVerifiedInitialContentReplication(
                    localDb,
                    remoteSourceDbName,
                  );
                } catch (error) {
                  // The current session is still ready from the successful pull;
                  // without this local-only record, a later offline restart will
                  // safely wait for another successful initial pull.
                  console.error(
                    "Could not save the local content replication checkpoint:",
                    sanitizeStartupDiagnostic(error),
                  );
                }
                if (startupDiagnosticMode === "replication-only") {
                  recordStartupDiagnostic(
                    "content",
                    "item-cache.hydration-skipped",
                  );
                } else {
                  const cacheDrainStartedAt = performance.now();
                  await flushItemCacheChanges(localDb);
                  recordStartupDiagnostic(
                    "content",
                    "item-cache.pending-batches-drained",
                    {
                      durationMs: Math.round(
                        performance.now() - cacheDrainStartedAt,
                      ),
                    },
                  );
                }
                if (!isActivePull()) return;
                contentDatabaseSession.markInitialReplicationComplete();
                contentDatabaseSession.markLiveReplicationComplete();
                if (isSequentialStartup) {
                  setContentPullCompletedFor(
                    JSON.stringify([sessionAtStart, localDb.name]),
                  );
                }
                setReplicationPhase(sessionAtStart, "waiting");
                activePullActivity.release();
                if (
                  initialContentReplicationActivityRef.current ===
                  activePullActivity
                ) {
                  initialContentReplicationActivityRef.current = null;
                }
                setDbProgress(100);
                setConnectionStatus({ status: "connected", retryCount: 0 });
                noteStartupActivity(sessionAtStart, true);
                initialRemoteDatabaseRef.current = localDb;
                contentDbRef.current = localDb;
                if (startupDiagnosticMode === "replication-only") {
                  recordStartupDiagnostic(
                    "content",
                    "replication-only.completed",
                    {
                      docsRead:
                        (result as { docs_read?: number }).docs_read ?? null,
                      docsWritten:
                        (result as { docs_written?: number }).docs_written ??
                        null,
                      documentWriteFailures:
                        (result as { doc_write_failures?: number })
                          .doc_write_failures ?? null,
                      lastSequence:
                        (result as { last_seq?: string | number }).last_seq ??
                        null,
                    },
                  );
                } else {
                  scheduleSongV2CleanupMaintenance(localDb, true);
                  if (broadcastDatabaseKey) {
                    updateGlobalBroadcast(broadcastDatabaseKey);
                  }
                  if (isAuthenticatedSession) {
                    syncDb(localDb, remoteDb, activeDatabaseKey);
                  }
                }
                pullActive = false;
                if (
                  initialContentCheckpointSettlementRef.current ===
                  settlePendingCheckpointTokens
                ) {
                  initialContentCheckpointSettlementRef.current = null;
                }
              })();
            },
          );
      } catch (error) {
        const pullWasActive = isActivePull();
        if (pullWasActive) {
          initialPullDiagnosticRun?.finish("error");
          settlePendingCheckpointTokens("failure");
          pullActive = false;
          if (
            initialContentCheckpointSettlementRef.current ===
            settlePendingCheckpointTokens
          ) {
            initialContentCheckpointSettlementRef.current = null;
          }
        }
        if (
          revisionWritesForThisPull &&
          initialContentRevisionWritesRef.current === revisionWritesForThisPull
        ) {
          revisionWritesForThisPull.restore();
          initialContentRevisionWritesRef.current = null;
        }
        pullActivity?.release();
        if (initialContentReplicationActivityRef.current === pullActivity) {
          initialContentReplicationActivityRef.current = null;
        }
        if (pullWasActive) {
          console.error(
            "Error connecting content replication:",
            sanitizeStartupDiagnostic(error),
          );
          setStartupFailure(sessionAtStart, {
            kind: "remote-database",
            message:
              "WorshipSync couldn't prepare database synchronization. Check your server connection, then reload WorshipSync.",
            diagnostic: sanitizeStartupDiagnostic(error),
          });
        }
      }
    };
    void connectRemote();
    return () => {
      cancelled = true;
      contentLiveSyncDiagnosticRunRef.current?.finish("cancelled");
      contentLiveSyncDiagnosticRunRef.current = null;
      initialPullDiagnosticRun?.finish("cancelled");
      syncRef.current?.cancel();
      syncRef.current = null;
      void cancelInitialContentReplication();
      const remoteDb = remoteDbRef.current;
      remoteDbRef.current = null;
      if (globalRemoteContentDb === remoteDb) {
        globalRemoteContentDb = undefined;
      }
      if (typeof remoteDb?.close === "function") {
        void remoteDb.close().catch(() => undefined);
      }
      initialContentReplicationActivityRef.current?.release();
      initialContentReplicationActivityRef.current = null;
    };
  }, [
    db,
    hasCouchSession,
    isAuthenticatedSession,
    databaseSessionKey,
    activeDatabaseKey,
    broadcastDatabaseKey,
    isGuestSession,
    initialPullRestartVersion,
    syncDb,
    getCouchSession,
    cancelInitialContentReplication,
    scopedCouchDbAuthEnabled,
    churchId,
    contentAccountId,
    canStartContentPull,
    isSequentialStartup,
    noteStartupActivity,
    setReplicationPhase,
    setStartupFailure,
    shouldInitializeContentDatabase,
    startupDiagnosticMode,
  ]);

  useEffect(() => {
    if (
      !shouldInitializeBibleDatabase ||
      isBibleDbSetup ||
      (shouldInitializeContentDatabase && !isDbSetup) ||
      !canStartBiblePull ||
      (!hasCouchSession && !scopedCouchDbAuthEnabled) ||
      bibleSetupSessionRef.current === databaseSessionKey
    ) return;

    const generationAtStart = ++bibleSetupGenerationRef.current;
    const databaseOpenController = new AbortController();
    let localDb: PouchDB.Database | undefined;
    let ownershipTransferred = false;
    let localSetupFinished = false;
    let pendingMax = 0;
    let biblePullDiagnosticRun: StartupReplicationRun | null = null;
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
      const setupStartedAt = performance.now();
      recordStartupDiagnostic("bible", "database-setup.started");
      noteStartupActivity(databaseSessionKey, true);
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
        recordStartupDiagnostic("bible", "database-setup.ready", {
          durationMs: Math.round(performance.now() - setupStartedAt),
        });
        return;
      }

      const dbName = BIBLE_DATABASE_NAME;
      try {
        localDb = await createLocalPouchDatabase(dbName, {
          signal: databaseOpenController.signal,
        });
        recordLocalDatabaseOpen("bible", localDb);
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
        recordStartupDiagnostic("bible", "remote-client.created");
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
      const replicationOptions = getReplicationOptions(isCapacitorNative()).bible;
      biblePullDiagnosticRun = beginStartupReplication("bible", {
        batchSize: replicationOptions.batch_size,
        batchesLimit: replicationOptions.batches_limit,
      });

      bibleReplicateRef.current = remoteDb.replicate
        .to(localDb, { retry: true, ...replicationOptions })
        .on("change", (info) => {
          if (!isCurrentBibleSetup()) return;
          biblePullDiagnosticRun?.recordBatch(
            (info as { docs?: unknown[] }).docs?.length ?? 0,
          );
          const pending: number = (info as any).pending; // this property exists when printing info
          pendingMax = pendingMax < pending ? pending : pendingMax;
          if (pendingMax > 0) {
            setBibleDbProgress(Math.floor((1 - pending / pendingMax) * 100));
          } else {
            setBibleDbProgress(100);
          }
        })
        .on("active", () => {
          recordStartupDiagnostic("bible", "replication.active");
        })
        .on("paused", (error?: unknown) => {
          if (error) {
            biblePullDiagnosticRun?.recordRetry(
              (error as { status?: number }).status,
            );
          }
        })
        .on("error", async (error: any) => {
          biblePullDiagnosticRun?.finish("error");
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
            const sessionResult = await getCouchSession(isCurrentBibleSetup);
            if (!isCurrentBibleSetup()) return;
            if (!sessionResult.success) {
              setConnectionStatus({
                status: "failed",
                retryCount: bibleReplicateRetryRef.current,
              });
              return;
            }
            bibleSetupSessionRef.current = null;
            setBiblePullRestartVersion((current) => current + 1);
            // Do not reset bibleReplicateRetryRef here; allow cap to stop the loop
          } else {
            // Leave PouchDB's retry active, but allow cached Scripture to open.
            setBibleDb(localDb);
            setBibleDbProgress(100);
            setIsBibleDbSetup(true);
          }
        })
        .on("complete", (result: { status?: string; ok?: boolean; errors?: unknown[] }) => {
          biblePullDiagnosticRun?.finish(
            result?.status === "cancelled" ? "cancelled" : "complete",
          );
          if (!isCurrentBibleSetup() || result?.status === "cancelled" || result?.ok === false || result?.errors?.length) return;
          setBibleDbProgress(100);
          setBibleDb(localDb);
          setIsBibleDbSetup(true);
          bibleReplicateRetryRef.current = 0;
          globalBibleDb = localDb;
          if (isAuthenticatedSession) {
            bibleSyncDb(localDb!, remoteDb, isCurrentBibleSetup);
          }
          recordStartupDiagnostic("bible", "database-setup.ready", {
            durationMs: Math.round(performance.now() - setupStartedAt),
          });
        });
    };

    bibleSetupSessionRef.current = databaseSessionKey;
    void setupBibleDb();
    return () => {
      databaseOpenController.abort();
      biblePullDiagnosticRun?.finish("cancelled");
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
    shouldInitializeBibleDatabase,
    shouldInitializeContentDatabase,
    canStartBiblePull,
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
    biblePullRestartVersion,
    noteStartupActivity,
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
    contentLiveSyncDiagnosticRunRef.current?.finish("cancelled");
    contentLiveSyncDiagnosticRunRef.current = null;
    await syncRef.current?.cancel();
    await bibleSyncRef.current?.cancel();
    await cancelInitialContentReplication();
    await bibleReplicateRef.current?.cancel();
    manualContentPullRef.current?.cancel();
    contentSyncActivityRef.current?.release();
    contentSyncActivityRef.current = null;
    initialContentReplicationActivityRef.current?.release();
    initialContentReplicationActivityRef.current = null;
    manualContentPullActivityRef.current?.release();
    manualContentPullActivityRef.current = null;
    manualContentPullRef.current = null;
    if (globalRemoteContentDb === remoteDbRef.current) {
      globalRemoteContentDb = undefined;
    }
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
    await cancelInitialContentReplication();
    setGlobalContentDatabase(undefined);
    globalBibleDb = undefined;
    setDb(undefined);
    setDbProgress(null);
    setBibleDb(undefined);
    setBibleDbProgress(null);
    setReplicationPhaseState({
      sessionKey: databaseSessionRef.current,
      phase: "waiting",
    });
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
  }, [db, bibleDb, dispatch, scopedCouchDbAuthEnabled, cancelInitialContentReplication]);

  useEffect(() => {
    const prev = prevLocalDbIdentityRef.current;
    if (prev === localDbIdentity) {
      return;
    }
    if (prev !== null) {
      syncBatchSizeRef.current =
        getReplicationOptions(isCapacitorNative()).contentLive.batch_size;
      syncRetryRef.current = 0;
    }

    if (prev === null && localDbIdentity !== null) {
      prevLocalDbIdentityRef.current = localDbIdentity;
      return;
    }

    const needsTeardown =
      (prev !== null && localDbIdentity !== null && prev !== localDbIdentity) ||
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
    async ({ email, password }: { email: string; password: string }) => {
      await login?.({ method: "password", email, password });
    },
    [login],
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
      contentLiveSyncDiagnosticRunRef.current?.finish("cancelled");
      contentLiveSyncDiagnosticRunRef.current = null;
      syncRef.current?.cancel();
      contentSyncActivityRef.current?.release();
      contentSyncActivityRef.current = null;
      initialContentReplicationActivityRef.current?.release();
      initialContentReplicationActivityRef.current = null;
      bibleSyncRef.current?.cancel();
      void cancelInitialContentReplication();
      bibleReplicateRef.current?.cancel();
      manualContentPullRef.current?.cancel();
      const contentRemoteDb = remoteDbRef.current;
      if (globalRemoteContentDb === remoteDbRef.current) {
        globalRemoteContentDb = undefined;
      }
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
  }, [cancelInitialContentReplication]);

  const value = useMemo(
    () => ({
      db: dbSessionRef.current === databaseSessionKey ? db : undefined,
      bootstrapReady,
      canCreateBootstrapDocuments,
      cloud,
      updater: updater.current,
      isGuestSession,
      bibleDb,
      bibleDbProgress: currentBibleDbProgress,
      bibleStartupFailure: activeBibleStartupFailure,
      logout: _logout,
      isMobile,
      isPhone,
      setIsPhone,
      dbProgress: currentDbProgress,
      connectionStatus,
      startupInfo,
      subscribeToStartupActivity,
      login: _login,
      pullFromRemote,
    }),
    [
      db,
      databaseSessionKey,
      bootstrapReady,
      canCreateBootstrapDocuments,
      bibleDb,
      currentBibleDbProgress,
      activeBibleStartupFailure,
      currentDbProgress,
      isGuestSession,
      isMobile,
      isPhone,
      connectionStatus,
      startupInfo,
      subscribeToStartupActivity,
      _logout,
      _login,
      pullFromRemote,
    ],
  );

  return (
    <ControllerInfoContext.Provider value={value}>
      {children}
    </ControllerInfoContext.Provider>
  );
};

export default ControllerInfoProvider;
