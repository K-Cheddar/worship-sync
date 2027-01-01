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
  getLocalPouchAdapter,
  releaseLocalPouchDatabase,
} from "../utils/localPouchDatabase";
import { Cloudinary } from "@cloudinary/url-gen";
import {
  GlobalInfoContext,
  getWriteAuthorityRevision,
  globalFireDbInfo,
} from "./globalInfo";
import { ToastContext } from "./toastContext";
import {
  getFirebaseWriteSessionRevision,
  subscribeToFirebaseWriteSession,
} from "../utils/firebaseWriteSession";
import {
  subscribeToActiveControllerPresence,
} from "../utils/activeControllerPresence";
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
import type { NativeRecoveryEvent } from "../utils/nativeLifecycle";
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
  clearDeniedContentRevisions,
  createDeniedContentRecoveryTarget,
  getLocalDeniedContentChangesPage,
  getDeniedContentRecoveryState,
  getLocalDeniedContentLeafRevisions,
  migrateLegacyDeniedContentRevisions,
  parseDeniedContentReplicationEvent,
  recordDeniedContentRecoveryNeeded,
  recordDeniedContentAuditPage,
  recordDeniedContentRevisions,
} from "../utils/deniedContentReplication";
import { getCouchDbAuthModeMismatch, getServerVersionInfo } from "../utils/versionUtils";
import {
  clearCouchDbCredentialScope,
  createScopedCouchDbFetch,
  ensureScopedCouchDbCredential,
  getCouchDbAccountId,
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
import {
  BOUNDED_REVISION_MIN_LEAVES,
  BOUNDED_REVISION_MIN_METADATA_COMPLEXITY,
  installBoundedRevisionWrites,
  type RevisionBatchComplexity,
} from "../utils/revisionReplication";
import {
  acquireContentSessionLock,
  cleanupRetainedContentDatabase,
  getPersistedContentDatabaseRecovery,
  prepareContentDatabaseRecovery,
  retryContentDatabaseRecovery,
  runContentDatabaseRecovery,
  requestContentDatabaseHealthInspection,
  setContentDatabaseRecoveryDeferred,
  supportsContentDatabaseStructuralRecovery,
  tryAcquireContentRecoveryLock,
  type ContentDatabaseRecoveryRecord,
  type ContentRecoveryLockLease,
  type ContentRecoveryReason,
  type ContentRecoveryStatus,
} from "../utils/contentDatabaseRecovery";
import {
  contentDatabaseRecoverySafetyMessage,
  getContentDatabaseRecoveryCopy,
  retainedContentDatabaseCleanupConfirmationMessage,
} from "../utils/contentDatabaseRecoveryUi";

export type ConnectionStatus = {
  status: "connecting" | "retrying" | "failed" | "connected";
  retryCount: number;
  failureReason?: "push-too-large" | "replication" | "auth-mode" | "authentication" | "server-connection";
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
  status?: number;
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
    | "resuming-database-content"
    | "optimizing-offline-content"
    | "finalizing-initialization"
    | "reconnecting"
    | "completed"
    | "failed";
  startedAt: number;
  lastMeaningfulActivityAt: number;
  failure: StartupFailure | null;
};

export type ContentDatabaseRecoveryUi = {
  status: ContentRecoveryStatus;
  savedContentAvailable?: boolean;
  reason?: ContentRecoveryReason;
  message?: string;
  record?: ContentDatabaseRecoveryRecord;
  progress?: ContentDatabaseRecoveryProgress;
  completedAt?: number;
  syncResumed?: boolean;
};

export type ContentDatabaseRecoveryProgress = {
  stage: "checking" | "refreshing" | "verifying";
  completed?: number;
  total?: number;
  downloadedCount?: number;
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

const CONTENT_ACCESS_DENIED_MESSAGE =
  "The server denied access to your church's shared content. Check your account's content access or contact your church administrator. Saved changes stay on this device while sync is paused.";

const isContentAccessDenied = (error: unknown) => {
  const value = error as { status?: unknown; name?: unknown } | null;
  return value?.status === 403 ||
    (typeof value?.name === "string" && value.name.toLowerCase() === "forbidden");
};

export const getContentDatabaseRecoveryMessage = (
  recovery: Pick<ContentDatabaseRecoveryUi, "status" | "reason" | "record"> & {
    recoveryEnabled?: boolean;
  },
) => {
  if (recovery.status === "optimizing") {
    return "WorshipSync is restoring saved content on this device so your changes can sync again.";
  }
  if (recovery.status !== "deferred") return undefined;
  return getContentDatabaseRecoveryCopy(
    recovery.reason,
    {
      terminalRecoveryFailure: recovery.reason === "recovery-unsupported" &&
        recovery.record?.status === "complete",
      recoveryEnabled: recovery.recoveryEnabled,
    },
  ).message;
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
  contentDatabaseRecovery?: ContentDatabaseRecoveryUi;
  isContentDatabaseRecoveryEnabled?: boolean;
  retryContentDatabaseRecovery?: (safetyPrerequisiteAcknowledged?: boolean) => Promise<boolean>;
  bibleStartupFailure: StartupFailure | null;
  retryBibleSetup: () => void;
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
  recoverContentReplication: () => Promise<void>;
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
  | "resuming"
  | "finalizing";

type ReplicationRecoverySignal = {
  sessionKey: string;
  databaseName: string;
  state: "starting" | "active" | "idle" | "retrying" | "failed" | "complete";
  lastProgressAt: number;
};

type InitialPullProgressState = {
  key: string;
  maxPending: number | null;
  hasDownloadedDocuments: boolean;
  indeterminate: boolean;
  lastProgress: number | null;
};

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
  const bibleDbSessionRef = useRef<string | null>(null);
  const [dbProgress, setDbProgress] = useState<number | null>(null);
  const [contentLiveSyncActiveScope, setContentLiveSyncActiveScope] = useState<string | null>(null);
  const [bibleDbProgress, setBibleDbProgress] = useState<number | null>(null);
  const isMobile = !useMediaQuery("(min-width: 1024px)");
  const [isPhone, setIsPhone] = useState(false);
  const [isDbSetup, setIsDbSetup] = useState(false);
  const [isBibleDbSetup, setIsBibleDbSetup] = useState(false);
  const [bibleSetupRetryNonce, setBibleSetupRetryNonce] = useState(0);
  const [initialPullRestartVersion, setInitialPullRestartVersion] = useState(0);
  const [biblePullRestartVersion, setBiblePullRestartVersion] = useState(0);
  const [hasCouchSession, setHasCouchSession] = useState(false);
  const hasCouchSessionRef = useRef(hasCouchSession);
  hasCouchSessionRef.current = hasCouchSession;
  const [hasCheckedSession, setHasCheckedSession] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>({
    status: "connecting",
    retryCount: 0,
  });
  const connectionStatusRef = useRef(connectionStatus);
  connectionStatusRef.current = connectionStatus;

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
    sessionKind,
    device,
    hostId,
    loginState,
    logout,
    setLoginState,
    login,
    firebaseDb,
  } = useContext(GlobalInfoContext) || {};
  const showToast = useContext(ToastContext)?.showToast;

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
  const contentStorageAdapter = getLocalPouchAdapter(isCapacitorNative());
  const activeDatabaseKey = (database || DEMO_DATABASE_KEY).toLowerCase();
  const scopedCouchDbAuthEnabled = isScopedCouchDbAuthEnabled();
  const contentAccountId = getCouchDbAccountId({
    sessionKind,
    userId,
    deviceId: device?.deviceId,
    isGuestSession,
  });
  const broadcastDatabaseKey = isGuestSession
    ? `${DEMO_DATABASE_KEY}-guest`
    : activeDatabaseKey;
  const databaseSessionKey = JSON.stringify([
    churchId || "",
    sessionKind || "",
    contentAccountId,
    broadcastDatabaseKey,
  ]);
  const [contentRecoverySession, setContentRecoverySession] = useState<{
    sessionKey: string;
    status: ContentRecoveryStatus;
    reason?: ContentRecoveryReason;
    record?: ContentDatabaseRecoveryRecord;
    progress?: ContentDatabaseRecoveryProgress;
    completedAt?: number;
  }>({ sessionKey: "", status: "disabled" });
  const contentRecoveryLeaseRef = useRef<ContentRecoveryLockLease | null>(null);
  const contentRecoverySourceDbRef = useRef<PouchDB.Database | null>(null);
  const contentRecoveryAbortRef = useRef<AbortController | null>(null);
  const pendingRecoverySuccessToastAtRef = useRef<number | null>(null);
  const contentRecoveryInspectionPendingRef = useRef(false);
  const contentRecoveryInspectionGenerationRef = useRef(0);
  const protectedContentDatabasesRef = useRef(new WeakSet<object>());
  const activeContentRecovery = contentRecoverySession.sessionKey === databaseSessionKey
    ? contentRecoverySession
    : { sessionKey: databaseSessionKey, status: "disabled" as const };
  const selectedLocalContentDatabaseName = isGuestSession
    ? GUEST_DATABASE_NAME
    : activeContentRecovery.record?.selectedDatabaseName ?? `worship-sync-${activeDatabaseKey}`;
  const isContentDatabaseRecoveryEnabled =
    shouldInitializeContentDatabase &&
    isAuthenticatedSession &&
    !isGuestSession &&
    supportsContentDatabaseStructuralRecovery(contentStorageAdapter) &&
    startupDiagnosticMode === "off";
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
  const databaseSessionRef = useRef(databaseSessionKey);
  databaseSessionRef.current = databaseSessionKey;
  const dbSessionRef = useRef<string | null>(null);
  const activeDatabaseKeyRef = useRef(activeDatabaseKey);
  activeDatabaseKeyRef.current = activeDatabaseKey;

  useEffect(() => {
    setContentLiveSyncActiveScope(null);
  }, [databaseSessionKey, db?.name, isAuthenticatedSession]);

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
  const retryBibleSetup = useCallback(() => {
    const sessionKey = databaseSessionRef.current;
    bibleSetupGenerationRef.current += 1;
    bibleSetupSessionRef.current = null;
    bibleReplicateRef.current?.cancel();
    bibleSyncRef.current?.cancel();
    bibleReplicateRef.current = null;
    bibleSyncRef.current = null;
    bibleLocalInitRetryCountRef.current = 0;
    if (bibleLocalInitRetryTimeoutRef.current) {
      clearTimeout(bibleLocalInitRetryTimeoutRef.current);
      bibleLocalInitRetryTimeoutRef.current = null;
    }
    setBibleFailureSession({ sessionKey, failure: null });
    setBibleDbProgress(null);
    setIsBibleDbSetup(false);
    setBibleSetupRetryNonce((current) => current + 1);
  }, []);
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
  const protectContentDatabase = useCallback((localDb: PouchDB.Database) => {
    if (protectedContentDatabasesRef.current.has(localDb)) return;
    protectedContentDatabasesRef.current.add(localDb);
    installBoundedRevisionWrites(localDb as unknown as {
      bulkDocs: (...args: unknown[]) => Promise<unknown[]>;
    }, {
      getBoundedWriteScheduling: (summary: RevisionBatchComplexity) => {
        const session = contentDatabaseSessionRef.current;
        const expensiveBatch = summary.maxLeafCountPerDocument >= BOUNDED_REVISION_MIN_LEAVES ||
          summary.estimatedMetadataComplexity >= BOUNDED_REVISION_MIN_METADATA_COMPLEXITY;
        return expensiveBatch && session && hasSuccessfulInitialContentReplication(localDb.name, session.token)
          ? "paced"
          : "none";
      },
    });
  }, []);
  const exposeOriginalContentDatabaseAfterDeferral = useCallback(async (
    sessionKey: string,
    sourceDb: PouchDB.Database | null,
    reason: ContentRecoveryReason,
    record?: ContentDatabaseRecoveryRecord,
  ) => {
    const localDb = sourceDb ?? contentRecoverySourceDbRef.current;
    if (!localDb || databaseSessionRef.current !== sessionKey) return false;
    contentRecoveryAbortRef.current?.abort();
    contentRecoveryAbortRef.current = null;
    let deferredRecord = record;
    if (record) {
      try {
        deferredRecord = await setContentDatabaseRecoveryDeferred(record, reason);
      } catch {
        // The in-memory gate still keeps this session off ordinary sync.
      }
    }
    if (databaseSessionRef.current !== sessionKey) return false;
    contentRecoveryLeaseRef.current?.release();
    contentRecoveryLeaseRef.current = null;
    const sharedLease = await acquireContentSessionLock(churchId || activeDatabaseKey);
    if (databaseSessionRef.current !== sessionKey) {
      sharedLease?.release();
      return false;
    }
    contentRecoverySourceDbRef.current = null;
    contentRecoveryLeaseRef.current = sharedLease;
    protectContentDatabase(localDb);
    contentDbRef.current = localDb;
    dbSessionRef.current = sessionKey;
    setGlobalContentDatabase(localDb, {
      databaseKey: activeDatabaseKey,
      churchId: churchId || "",
      accountId: contentAccountId,
    });
    setDb(localDb);
    setIsDbSetup(true);
    setContentRecoverySession({
      sessionKey,
      status: "deferred",
      reason,
      record: deferredRecord,
    });
    setConnectionStatus({
      status: "failed",
      retryCount: 0,
      failureReason: "replication",
              message: getContentDatabaseRecoveryMessage({
                status: "deferred",
                reason,
                record: deferredRecord,
                recoveryEnabled: isContentDatabaseRecoveryEnabled,
              }),
    });
    recordStartupDiagnostic("content", "recovery.deferred", {
      reason,
      attempt: deferredRecord?.attemptCount ?? 0,
      durationMs: deferredRecord?.startedAt
        ? Math.max(0, Date.now() - deferredRecord.startedAt)
        : null,
    });
    noteStartupActivity(sessionKey, true);
    return true;
  }, [
    activeDatabaseKey,
    churchId,
    contentAccountId,
    isContentDatabaseRecoveryEnabled,
    noteStartupActivity,
    protectContentDatabase,
  ]);

  useEffect(() => {
    dbProgressSessionRef.current = databaseSessionKey;
    bibleProgressSessionRef.current = databaseSessionKey;
    liveSyncRecoverySignalRef.current = null;
    contentLiveSetupGenerationRef.current = null;
    initialPullRecoverySignalRef.current = null;
    initialPullAuthRecoveryRef.current = false;
    initialPullProgressRef.current = null;
    bibleDbSessionRef.current = null;
    setDbProgress(null);
    setBibleDbProgress(null);
    setBibleFailureSession({ sessionKey: databaseSessionKey, failure: null });
    setReplicationPhaseState({
      sessionKey: databaseSessionKey,
      phase: "waiting",
    });
    setInitialPullRestartVersion(0);
    setBiblePullRestartVersion(0);
    setItemCacheHydratedFor(null);
    setContentPullCompletedFor(null);
  }, [databaseSessionKey]);

  useEffect(() => {
    lastPublishedStartupActivityAtRef.current = initialStartupMetadata.startedAt;
    setStartupMetadata(initialStartupMetadata);
  }, [initialStartupMetadata]);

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
    if (activeContentRecovery.status === "optimizing") {
      setItemCacheHydratedFor(null);
      recordStartupDiagnostic("redux", "item-cache.hydration-skipped", {
        reason: "content-database-recovery",
      });
      return;
    }
    if (
      isContentDatabaseRecoveryEnabled &&
      (activeContentRecovery.status === "disabled" ||
        activeContentRecovery.status === "inspecting")
    ) {
      setItemCacheHydratedFor(null);
      return;
    }
    const expectedName = selectedLocalContentDatabaseName;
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
    activeContentRecovery.status,
    activeDatabaseKey,
    databaseSessionKey,
    cacheSession,
    isGuestSession,
    isAuthenticatedSession,
    isContentDatabaseRecoveryEnabled,
    isSequentialStartup,
    startupDiagnosticMode,
    dispatch,
    reduxStore,
    churchId,
    selectedLocalContentDatabaseName,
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
  const deniedContentRetryRef = useRef<any>(null);
  const deniedContentAuditRef = useRef<any>(null);
  const contentSyncActivityRef = useRef<ContentReplicationActivity | null>(
    null,
  );
  const initialContentReplicationActivityRef =
    useRef<ContentReplicationActivity | null>(null);
  const manualContentPullRef = useRef<any>(null);
  const manualContentPullActivityRef =
    useRef<ContentReplicationActivity | null>(null);
  const syncGenerationRef = useRef(0);
  const contentReconnectRequestRef = useRef<Promise<void> | null>(null);
  const contentReconnectRequestedAgainRef = useRef(false);
  const liveSyncRecoverySignalRef = useRef<ReplicationRecoverySignal | null>(null);
  const contentLiveSetupGenerationRef = useRef<number | null>(null);
  const initialPullRecoverySignalRef = useRef<ReplicationRecoverySignal | null>(null);
  const initialPullAuthRecoveryRef = useRef(false);
  const initialPullProgressRef = useRef<InitialPullProgressState | null>(null);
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
  const startupSessionRequestControllerRef = useRef<AbortController | null>(null);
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
      deniedContentRetryRef.current?.cancel();
      deniedContentRetryRef.current = null;
      deniedContentAuditRef.current?.cancel();
      deniedContentAuditRef.current = null;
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
            status: (error as { status?: number })?.status,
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
            status: response.status,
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
          status: response.status,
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
      if (
        (isContentDatabaseRecoveryEnabled &&
          (activeContentRecovery.status === "disabled" ||
            activeContentRecovery.status === "inspecting")) ||
        activeContentRecovery.status === "optimizing" ||
        activeContentRecovery.status === "deferred"
      ) return;
      const generation = ++syncGenerationRef.current;
      const liveSignal: ReplicationRecoverySignal = {
        sessionKey: databaseSessionKey,
        databaseName: localDb.name,
        state: "starting",
        lastProgressAt: 0,
      };
      liveSyncRecoverySignalRef.current = liveSignal;
      const updateLiveSignal = (
        state: ReplicationRecoverySignal["state"],
        progressed = false,
      ) => {
        if (liveSyncRecoverySignalRef.current !== liveSignal) return;
        liveSignal.state = state;
        if (progressed) liveSignal.lastProgressAt = Date.now();
      };
      const previousActivity = contentSyncActivityRef.current;
      const syncActivity = trackContentReplication(localDb.name);
      contentSyncActivityRef.current = syncActivity;
      previousActivity?.release();
      contentDatabaseSessionRef.current?.invalidateLiveReplication();
      contentLiveSyncDiagnosticRunRef.current?.finish("replaced");
      contentLiveSyncDiagnosticRunRef.current = null;
      const previousSync = syncRef.current;
      syncRef.current = null;
      previousSync?.cancel();
      const previousDeniedRetry = deniedContentRetryRef.current;
      deniedContentRetryRef.current = null;
      previousDeniedRetry?.cancel();
      const previousDeniedAudit = deniedContentAuditRef.current;
      deniedContentAuditRef.current = null;
      previousDeniedAudit?.cancel();
      let authRecovery: Promise<void> | null = null;
      let startAttempt: Promise<void> | null = null;
      let restartAfterAttempt = false;

      const isCurrentSyncGeneration = () =>
        generation === syncGenerationRef.current &&
        activeDatabaseKeyRef.current === churchKey;

      const verifyRemoteRevisions = async (revisions: Array<{ documentId: string; revisionId: string }>) => {
        const confirmed: Array<{ documentId: string; revisionId: string }> = [];
        let request: Record<string, string[]> = {};
        let requestCount = 0;
        const maxRequestBytes = 64 * 1024;
        const encodedRequestBytes = (value: Record<string, string[]>) =>
          new TextEncoder().encode(JSON.stringify(value)).byteLength;
        const verifyBatch = async () => {
          if (!requestCount) return;
          if (!isCurrentSyncGeneration()) return;
          const result = await remoteDb.revsDiff(request);
          if (!result || typeof result !== "object" || Array.isArray(result)) {
            throw new Error("Remote revision verification returned an invalid response.");
          }
          for (const [documentId, revisionIds] of Object.entries(request)) {
            const documentResult = (result as Record<string, unknown>)[documentId];
            if (documentResult === undefined) {
              for (const revisionId of revisionIds) confirmed.push({ documentId, revisionId });
              continue;
            }
            const missing = (documentResult as { missing?: unknown })?.missing;
            if (!Array.isArray(missing) || missing.some((revisionId) => typeof revisionId !== "string")) {
              throw new Error("Remote revision verification returned an invalid revision list.");
            }
            const missingSet = new Set(missing);
            for (const revisionId of revisionIds) {
              if (!missingSet.has(revisionId)) confirmed.push({ documentId, revisionId });
            }
          }
          request = {};
          requestCount = 0;
        };

        for (const { documentId, revisionId } of revisions) {
          const current = request[documentId];
          if (current?.includes(revisionId)) continue;
          const candidate = {
            ...request,
            [documentId]: [...(current ?? []), revisionId],
          };
          if (requestCount && (requestCount >= 100 || encodedRequestBytes(candidate) > maxRequestBytes)) {
            await verifyBatch();
          }
          (request[documentId] ??= []).push(revisionId);
          requestCount += 1;
          if (encodedRequestBytes(request) > maxRequestBytes) {
            throw new Error("Remote revision verification entry exceeded its bounded request limit.");
          }
        }
        await verifyBatch();
        return confirmed;
      };

      const MAX_AUDIT_REVISIONS_PER_PAGE = 2048;

      const startLiveSync = () => {
        if (!isCurrentSyncGeneration()) return;
        if (startAttempt) return;
        contentLiveSetupGenerationRef.current = generation;
        startAttempt = (async () => {
          let queueState = await getDeniedContentRecoveryState(localDb);
          if (!isCurrentSyncGeneration()) return;
          while (queueState.legacyDocumentIds.length) {
            const legacyBatch = queueState.legacyDocumentIds.slice(0, 50);
            const migrated: Array<{ documentId: string; revisionIds: string[] }> = [];
            for (const documentId of legacyBatch) {
              if (!isCurrentSyncGeneration()) return;
              const leaves = await getLocalDeniedContentLeafRevisions(localDb, documentId);
              migrated.push({ documentId, revisionIds: leaves.map(({ revisionId }) => revisionId) });
            }
            if (migrated.some(({ revisionIds }) => revisionIds.length === 0)) {
              await recordDeniedContentRecoveryNeeded(localDb);
              queueState = await getDeniedContentRecoveryState(localDb);
              break;
            }
            await migrateLegacyDeniedContentRevisions(localDb, migrated);
            queueState = await getDeniedContentRecoveryState(localDb);
          }
          if (!isCurrentSyncGeneration()) return;
          let auditPages = 0;
          if (queueState.needsAudit) {
            setConnectionStatus({
              status: "retrying",
              retryCount: syncRetryRef.current,
              message: "Checking changes saved on this device before sync resumes.",
            });
          }
          while (queueState.needsAudit && auditPages < 10_000) {
            if (!isCurrentSyncGeneration()) return;
            const since = queueState.auditSince ?? 0;
            const auditGeneration = queueState.auditGeneration;
            const changesPage = getLocalDeniedContentChangesPage(localDb, since, 50) as any;
            deniedContentAuditRef.current = changesPage;
            let page: Awaited<typeof changesPage>;
            try {
              page = await changesPage;
            } finally {
              if (deniedContentAuditRef.current === changesPage) deniedContentAuditRef.current = null;
            }
            if (!isCurrentSyncGeneration()) return;
            const rows = Array.isArray(page?.results) ? page.results : null;
            if (!rows || page.last_seq === undefined) throw new Error("Local revision audit returned an incomplete page.");
            const scannedRevisions: Array<{ documentId: string; revisionId: string }> = [];
            for (const row of rows) {
              if (typeof row?.id !== "string" || row.id === "media") continue;
              if (!Array.isArray(row.changes) || row.changes.some((change: any) => typeof change?.rev !== "string")) {
                throw new Error("Local revision audit returned an invalid revision row.");
              }
              if (scannedRevisions.length + row.changes.length > MAX_AUDIT_REVISIONS_PER_PAGE) {
                // Leave the cursor unchanged so this page cannot be mistaken for a complete audit.
                throw new Error("Local revision audit page exceeded its bounded revision limit.");
              }
              for (const change of row.changes) {
                scannedRevisions.push({ documentId: row.id, revisionId: change.rev });
              }
            }
            const confirmed = await verifyRemoteRevisions(scannedRevisions);
            if (!isCurrentSyncGeneration()) return;
            const confirmedSet = new Set(confirmed.map(({ documentId, revisionId }) => `${documentId}\u0000${revisionId}`));
            const missingRevisions = scannedRevisions.filter(({ documentId, revisionId }) =>
              !confirmedSet.has(`${documentId}\u0000${revisionId}`),
            );
            const localInfo = await localDb.info();
            const complete = rows.length < 50 &&
              JSON.stringify(page.last_seq) === JSON.stringify(localInfo.update_seq);
            const auditPageCommitted = await recordDeniedContentAuditPage(localDb, {
              scannedRevisions,
              missingRevisions,
              nextSince: page.last_seq,
              complete,
              auditGeneration,
            });
            const priorCursor = JSON.stringify(since);
            queueState = await getDeniedContentRecoveryState(localDb);
            auditPages += 1;
            if (!auditPageCommitted || queueState.auditGeneration !== auditGeneration) continue;
            if (queueState.needsAudit && JSON.stringify(queueState.auditSince ?? 0) === priorCursor) break;
            if (!rows.length && !complete) {
              if (JSON.stringify(page.last_seq) === priorCursor) throw new Error("Local revision audit did not advance.");
            }
          }
          if (!isCurrentSyncGeneration()) return;
          if (queueState.legacyDocumentIds.length || (queueState.needsAudit && !queueState.revisions.length)) {
            setConnectionStatus({
              status: "failed",
              retryCount: syncRetryRef.current,
              failureReason: "replication",
              message: "Some changes are saved on this device but haven't synced. Keep WorshipSync open; sync will continue checking them when you reconnect.",
            });
            syncActivity.release();
            return;
          }
          if (queueState.revisions.length) {
            const pendingIds = [...new Set(queueState.revisions.map(({ documentId }) => documentId))];
            let authenticationExpired = false;
            let permissionDenied = false;
            let queuePersistenceFailed = false;
            let denialPersistence = Promise.resolve();
            const persistRetryDenial = (error: unknown) => {
              const parsed = parseDeniedContentReplicationEvent(error);
              if (parsed.status === 401 || parsed.errorName === "unauthorized") authenticationExpired = true;
              if (parsed.status === 403 || parsed.errorName === "forbidden") permissionDenied = true;
              denialPersistence = denialPersistence.then(async () => {
                if (!isCurrentSyncGeneration()) return;
                if (!parsed.documentId) {
                  await recordDeniedContentRecoveryNeeded(localDb);
                  return;
                }
                if (parsed.revisionId) {
                  await recordDeniedContentRevisions(localDb, [{
                    documentId: parsed.documentId,
                    revisionId: parsed.revisionId,
                  }]);
                  return;
                }
                const localLeaves = await getLocalDeniedContentLeafRevisions(localDb, parsed.documentId);
                if (localLeaves.length) await recordDeniedContentRevisions(localDb, localLeaves);
                else await recordDeniedContentRecoveryNeeded(localDb);
              }).catch((error) => {
                queuePersistenceFailed = true;
                console.error("Could not save targeted content sync recovery state:", sanitizeStartupDiagnostic(error));
              });
              return denialPersistence;
            };
            const nativeRetry = isCapacitorNative();
            const retryIdBatchSize = 100;
            const retryOptions = getReplicationOptions(nativeRetry).contentRetry;
            let retryError: unknown;
            for (let index = 0; index < pendingIds.length; index += retryIdBatchSize) {
              if (!isCurrentSyncGeneration()) return;
              const targetedRetry = localDb.replicate.to(remoteDb, {
                retry: false,
                doc_ids: pendingIds.slice(index, index + retryIdBatchSize),
                ...retryOptions,
                checkpoint: false,
              }).on("denied", persistRetryDenial);
              deniedContentRetryRef.current = targetedRetry;
              try {
                const retryResult: any = await targetedRetry;
                for (const error of retryResult?.errors || []) await persistRetryDenial(error);
              } catch (error) {
                retryError = error;
                const parsed = parseDeniedContentReplicationEvent(error);
                if (parsed.status === 401 || parsed.errorName === "unauthorized") authenticationExpired = true;
                if (parsed.status === 403 || parsed.errorName === "forbidden") permissionDenied = true;
              } finally {
                if (deniedContentRetryRef.current === targetedRetry) deniedContentRetryRef.current = null;
              }
              await denialPersistence;
            }
            if (!isCurrentSyncGeneration()) return;
            if (authenticationExpired) {
              if (authRecovery) return authRecovery;
              const retryCount = syncRetryRef.current + 1;
              syncRetryRef.current = retryCount;
              setHasCouchSession(false);
              setConnectionStatus({ status: "retrying", retryCount });
              if (retryCount >= MAX_REPLICATION_AUTH_RETRIES) {
                setConnectionStatus({
                  status: "failed",
                  retryCount,
                  failureReason: "authentication",
                  message: "Sign in again before your saved changes can sync.",
                });
                syncActivity.release();
                return;
              }
              authRecovery = (async () => {
                const result = await getCouchSession(isCurrentSyncGeneration);
                if (!isCurrentSyncGeneration()) return;
                if (!result.success) await backoff(retryCount);
                if (!isCurrentSyncGeneration()) return;
                if (result.success) syncRetryRef.current = 0;
                restartAfterAttempt = true;
              })().finally(() => {
                authRecovery = null;
              });
              return authRecovery;
            }

            if (!queuePersistenceFailed) {
              const latestQueue = await getDeniedContentRecoveryState(localDb);
              const confirmed = await verifyRemoteRevisions(latestQueue.revisions);
              if (!isCurrentSyncGeneration()) return;
              await clearDeniedContentRevisions(localDb, confirmed);
            }
            const remaining = await getDeniedContentRecoveryState(localDb);
            if (!isCurrentSyncGeneration()) return;
            if (queuePersistenceFailed || remaining.needsAudit || remaining.legacyDocumentIds.length || remaining.revisions.length) {
              setConnectionStatus({
                status: "failed",
                retryCount: syncRetryRef.current,
                failureReason: "replication",
                message: queuePersistenceFailed
                  ? "Some changes are saved on this device, but sync recovery couldn't be saved. Keep WorshipSync open and contact support before signing out or clearing saved content."
                  : permissionDenied
                    ? "Some changes are saved on this device but haven't synced. Check that your account can update this content, then reconnect to try again."
                    : "Some changes are saved on this device but haven't synced. Keep WorshipSync open while WorshipSync checks them.",
              });
              syncActivity.release();
              return;
            }
            if (retryError) {
              const status = (retryError as { status?: number })?.status;
              if (status === 401) return;
              console.warn("A targeted content retry ended before all changes were checked.", sanitizeStartupDiagnostic(retryError));
            }
          }
          if (!isCurrentSyncGeneration()) return;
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
          setContentLiveSyncActiveScope(null);
          const recoveryGatedRemoteDb = createDeniedContentRecoveryTarget(remoteDb, localDb);
          const liveSync = localDb.sync(recoveryGatedRemoteDb, syncOptions);
          syncRef.current = liveSync;
          updateLiveSignal("starting");
          const isCurrentAttempt = () =>
            generation === syncGenerationRef.current &&
            activeDatabaseKeyRef.current === churchKey &&
            syncRef.current === liveSync;
          let unresolvedLocalDenial = false;
          let unresolvedRemoteDenial = false;
          let denialRequiresAudit = false;
          let authenticationExpired = false;
          let authenticationRecoveryStarted = false;
          const pendingDenialMessage = () => denialRequiresAudit
              ? "Some changes need checking before sync can be confirmed. Keep WorshipSync open and contact support before signing out or clearing saved content."
              : "Some changes are saved on this device but haven't synced. Check your connection and content access; WorshipSync will try again when sync restarts.";
          const recoverAuthenticationAfterDenialCapture = () => {
            if (!authenticationExpired || authenticationRecoveryStarted || !isCurrentAttempt()) return;
            authenticationRecoveryStarted = true;
            void handleSyncError({ status: 401 }, liveSync);
          };
          const acceptDeniedEvent = (value: unknown) => {
            if (!isCurrentAttempt()) return;
            const event = parseDeniedContentReplicationEvent(value);
            const unauthorized = event.status === 401 || event.errorName === "unauthorized";
            if (event.direction === "pull" && unauthorized) {
              authenticationExpired = true;
              recoverAuthenticationAfterDenialCapture();
              return;
            }
            contentDatabaseSessionRef.current?.invalidateLiveReplication();
            if (event.direction === "pull") {
              unresolvedRemoteDenial = true;
              setConnectionStatus({
                status: "failed",
                retryCount: syncRetryRef.current,
                failureReason: "replication",
                message: "Some shared content couldn't sync. Check your connection or account access, then reconnect to try again.",
              });
              return;
            }
            unresolvedLocalDenial = true;
            if (unauthorized) authenticationExpired = true;
            if (event.direction !== "push" || !event.documentId) {
              denialRequiresAudit = true;
            }
            setConnectionStatus({
              status: "failed",
              retryCount: syncRetryRef.current,
              failureReason: "replication",
              message: pendingDenialMessage(),
            });
            recoverAuthenticationAfterDenialCapture();
          };
          liveSync
          .on("change", (event) => {
            if (!isCurrentAttempt()) return;
            const changeDocs = (event as { change?: { docs?: unknown[] } })
              ?.change?.docs;
            updateLiveSignal("active", Boolean(changeDocs?.length));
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
          .on("checkpoint" as any, () => {
            if (!isCurrentAttempt()) return;
            updateLiveSignal("active", true);
          })
          .on("active", () => {
            if (!isCurrentAttempt()) return;
            updateLiveSignal("active");
            syncRetryRef.current = 0;
            setContentLiveSyncActiveScope(JSON.stringify([databaseSessionKey, localDb.name]));
            recordStartupDiagnostic("content", "live-sync.active");
            contentDatabaseSessionRef.current?.invalidateLiveReplication();
            syncActivity.setBusy(true);
            setConnectionStatus(unresolvedLocalDenial || unresolvedRemoteDenial
              ? {
                  status: "failed",
                  retryCount: syncRetryRef.current,
                  failureReason: "replication",
                  message: unresolvedLocalDenial
                    ? pendingDenialMessage()
                    : "Some shared content couldn't sync. Check your connection or account access, then reconnect to try again.",
                }
              : { status: "connected", retryCount: syncRetryRef.current });
          })
          .on("paused", (error?: unknown) => {
            if (!isCurrentAttempt()) return;
            updateLiveSignal(error ? "retrying" : "idle");
            if (error) {
              diagnosticRun.recordRetry((error as { status?: number }).status);
              contentDatabaseSessionRef.current?.invalidateLiveReplication();
            } else if (unresolvedLocalDenial || unresolvedRemoteDenial) {
              contentDatabaseSessionRef.current?.invalidateLiveReplication();
            } else {
              contentDatabaseSessionRef.current?.markLiveReplicationComplete();
            }
            syncActivity.setBusy(Boolean(error));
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
              setConnectionStatus(unresolvedLocalDenial || unresolvedRemoteDenial
                ? {
                    status: "failed",
                    retryCount: 0,
                    failureReason: "replication",
                    message: unresolvedLocalDenial
                      ? pendingDenialMessage()
                      : "Some shared content couldn't sync. Check your connection or account access, then reconnect to try again.",
                  }
                : { status: "connected", retryCount: 0 });
            }
          })
          .on("denied", (error: any) => {
            updateLiveSignal("failed");
            acceptDeniedEvent(error);
          })
          .on("error", (error: any) => {
            if (!isCurrentAttempt()) return;
            updateLiveSignal("retrying");
            contentDatabaseSessionRef.current?.invalidateLiveReplication();
            syncActivity.setBusy(true);
            void handleSyncError(error, liveSync);
          })
          .on("complete", () => {
            if (!isCurrentAttempt()) return;
            updateLiveSignal("complete");
            contentDatabaseSessionRef.current?.invalidateLiveReplication();
            diagnosticRun.finish("complete");
            if (contentLiveSyncDiagnosticRunRef.current === diagnosticRun) {
              contentLiveSyncDiagnosticRunRef.current = null;
            }
            syncRef.current = null;
            syncActivity.release();
            if (contentSyncActivityRef.current === syncActivity) {
              contentSyncActivityRef.current = null;
            }
          });
        })().catch(async (error) => {
          updateLiveSignal("failed");
          if (
            generation === syncGenerationRef.current &&
            activeDatabaseKeyRef.current === churchKey
          ) {
            const status = parseDeniedContentReplicationEvent(error).status;
            if (status === 401) {
              const retryCount = syncRetryRef.current + 1;
              syncRetryRef.current = retryCount;
              setHasCouchSession(false);
              if (retryCount >= MAX_REPLICATION_AUTH_RETRIES) {
                setConnectionStatus({
                  status: "failed",
                  retryCount,
                  failureReason: "authentication",
                  message: "Sign in again before your saved changes can sync.",
                });
                syncActivity.release();
                return;
              }
              setConnectionStatus({ status: "retrying", retryCount });
              const current = () =>
                generation === syncGenerationRef.current && activeDatabaseKeyRef.current === churchKey;
              const session = await getCouchSession(current);
              if (!current()) return;
              if (session.success) syncRetryRef.current = 0;
              else await backoff(retryCount);
              if (current()) restartAfterAttempt = true;
              return;
            }
            if (isContentAccessDenied(error)) {
              console.error("Saved content retry was denied by the server:", sanitizeStartupDiagnostic(error));
              syncActivity.release();
              setConnectionStatus({
                status: "failed",
                retryCount: syncRetryRef.current,
                failureReason: "replication",
                message: CONTENT_ACCESS_DENIED_MESSAGE,
              });
              return;
            }
            console.error("Could not verify saved content changes before sync:", sanitizeStartupDiagnostic(error));
            syncActivity.release();
            setConnectionStatus({
              status: "failed",
              retryCount: syncRetryRef.current,
              failureReason: "replication",
              message: "WorshipSync couldn't verify that all saved changes reached the shared library. Keep WorshipSync open and reconnect to try again.",
            });
          }
        }).finally(() => {
          startAttempt = null;
          if (contentLiveSetupGenerationRef.current === generation) {
            contentLiveSetupGenerationRef.current = null;
          }
          if (restartAfterAttempt && isCurrentSyncGeneration()) {
            restartAfterAttempt = false;
            startLiveSync();
          }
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
              "Some changes may not have synced yet. Keep WorshipSync open and contact support before clearing saved content on this device.";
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
            syncActivity.release();
            if (contentSyncActivityRef.current === syncActivity) {
              contentSyncActivityRef.current = null;
            }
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
                  "WorshipSync needs you to sign in again before your changes can sync.";
                setConnectionStatus({
                  status: "failed",
                  retryCount,
                  failureReason: "authentication",
                  message,
                });
                syncActivity.release();
                if (contentSyncActivityRef.current === syncActivity) {
                  contentSyncActivityRef.current = null;
                }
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

        if (isContentAccessDenied(error)) {
          syncRef.current = null;
          failedSync.cancel();
          setConnectionStatus({
            status: "failed",
            retryCount: syncRetryRef.current,
            failureReason: "replication",
            message: CONTENT_ACCESS_DENIED_MESSAGE,
          });
          syncActivity.release();
          if (contentSyncActivityRef.current === syncActivity) {
            contentSyncActivityRef.current = null;
          }
          return;
        }

        syncRef.current = null;
        failedSync.cancel();
        const detail = describeControllerSyncError(error);
        console.error("Controller replication stopped:", detail);
        setConnectionStatus({
          status: "failed",
          retryCount: syncRetryRef.current,
          failureReason: "replication",
          message: "WorshipSync couldn't sync your changes. Check your connection and sign in if asked, then reload to try again.",
        });
        syncActivity.release();
        if (contentSyncActivityRef.current === syncActivity) {
          contentSyncActivityRef.current = null;
        }
      };

      startLiveSync();
    },
    [activeContentRecovery.status, databaseSessionKey, getCouchSession, isContentDatabaseRecoveryEnabled],
  );

  const pullFromRemote = useCallback(() => {
    const remote = remoteDbRef.current;
    if (
      !db ||
      !remote ||
      !isAuthenticatedSession ||
      (isContentDatabaseRecoveryEnabled &&
        (activeContentRecovery.status === "disabled" ||
          activeContentRecovery.status === "inspecting")) ||
      activeContentRecovery.status === "optimizing" ||
      activeContentRecovery.status === "deferred"
    ) return;
    const previousPull = manualContentPullRef.current;
    const previousActivity = manualContentPullActivityRef.current;
    const activity = trackContentReplication(db.name);
    manualContentPullActivityRef.current = activity;
    previousPull?.cancel();
    previousActivity?.release();
    const pull = remote.replicate
      .to(db, {
        retry: false,
        ...getReplicationOptions(isCapacitorNative()).content,
        selector: { _id: { $ne: "media" } },
      })
      .on("change", (info: any) => {
        if (manualContentPullActivityRef.current !== activity) return;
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
  }, [db, isAuthenticatedSession, activeContentRecovery.status, isContentDatabaseRecoveryEnabled]);

  const recoverContentReplication = useCallback((event?: NativeRecoveryEvent) => {
    if (event?.reason === "foreground" && event.native) {
      const status = connectionStatusRef.current;
      if (
        initialPullAuthRecoveryRef.current ||
        contentLiveSetupGenerationRef.current === syncGenerationRef.current
      ) {
        return Promise.resolve();
      }

      const localDb = db;
      const initialSignal = initialPullRecoverySignalRef.current;
      if (
        localDb &&
        replicateRef.current &&
        initialRemoteDatabaseRef.current !== localDb &&
        initialSignal?.sessionKey === databaseSessionKey &&
        initialSignal.databaseName === localDb.name
      ) {
        const progressedAfterResume =
          initialSignal.lastProgressAt > event.interruptedAt;
        const healthyInitialPull =
          status.status === "connected" &&
          (initialSignal.state === "idle" ||
            (initialSignal.state === "active" && progressedAfterResume));
        if (healthyInitialPull || initialSignal.state === "starting") {
          return Promise.resolve();
        }
        if (
          status.failureReason === "authentication" ||
          status.message === CONTENT_ACCESS_DENIED_MESSAGE
        ) {
          return Promise.resolve();
        }
        setConnectionStatus({
          status: "retrying",
          retryCount: syncRetryRef.current,
        });
        setInitialPullRestartVersion((current) => current + 1);
        return Promise.resolve();
      }

      const liveSignal = liveSyncRecoverySignalRef.current;
      const healthyLiveSync =
        syncRef.current &&
        status.status === "connected" &&
        liveSignal?.sessionKey === databaseSessionKey &&
        liveSignal.databaseName === db?.name &&
        (liveSignal.state === "idle" ||
          (liveSignal.state === "active" &&
            liveSignal.lastProgressAt > event.interruptedAt));
      if (healthyLiveSync) {
        return Promise.resolve();
      }
      if (
        status.failureReason === "authentication" ||
        status.failureReason === "push-too-large" ||
        status.message === CONTENT_ACCESS_DENIED_MESSAGE ||
        contentLiveSetupGenerationRef.current === syncGenerationRef.current ||
        syncRetryRef.current >= MAX_REPLICATION_AUTH_RETRIES
      ) {
        return Promise.resolve();
      }
      syncRetryRef.current += 1;
    }

    if (contentReconnectRequestRef.current) {
      if (navigator.onLine !== false) contentReconnectRequestedAgainRef.current = true;
      return contentReconnectRequestRef.current;
    }

    const localDb = db;
    const sessionKey = databaseSessionKey;
    const churchKey = activeDatabaseKey;
    const generation = syncGenerationRef.current;
    const isCurrentRequest = () =>
      Boolean(
        localDb &&
        isAuthenticatedSession &&
        !isGuestSession &&
        databaseSessionRef.current === sessionKey &&
        dbSessionRef.current === sessionKey &&
        activeDatabaseKeyRef.current === churchKey &&
        syncGenerationRef.current === generation &&
        db === localDb,
      );
    const recoveryBlocked =
      !localDb ||
      !isCurrentRequest() ||
      (isContentDatabaseRecoveryEnabled &&
        (activeContentRecovery.status === "disabled" ||
          activeContentRecovery.status === "inspecting")) ||
      activeContentRecovery.status === "optimizing" ||
      activeContentRecovery.status === "deferred";
    if (recoveryBlocked) return Promise.resolve();

    setConnectionStatus({ status: "retrying", retryCount: syncRetryRef.current });
    contentDatabaseSessionRef.current?.invalidateLiveReplication();
    manualContentPullRef.current?.cancel();
    manualContentPullRef.current = null;
    manualContentPullActivityRef.current?.release();
    manualContentPullActivityRef.current = null;

    let restartRequested = false;
    const request = (async () => {
      if (!hasCouchSessionRef.current) {
        const session = await getCouchSession(isCurrentRequest);
        if (!isCurrentRequest()) return;
        if (!session.success) {
          const permissionDenied = session.status === 403;
          setConnectionStatus({
            status: "failed",
            retryCount: syncRetryRef.current,
            failureReason: permissionDenied
              ? "replication"
              : session.failureKind ?? "server-connection",
            message: permissionDenied
              ? CONTENT_ACCESS_DENIED_MESSAGE
              : session.failureKind === "authentication"
                ? "WorshipSync needs you to sign in again before your changes can sync."
                : "WorshipSync couldn't reconnect to the server for database sync. Check your connection, then try again.",
          });
          return;
        }
      }
      if (!isCurrentRequest()) return;

      startupSessionRequestControllerRef.current?.abort();
      startupSessionRequestControllerRef.current = null;
      setHasCheckedSession(true);
      const remoteDb = remoteDbRef.current;
      if (!remoteDb || initialRemoteDatabaseRef.current !== localDb) {
        setInitialPullRestartVersion((current) => current + 1);
        restartRequested = true;
        return;
      }
      syncDb(localDb, remoteDb, churchKey);
      restartRequested = true;
    })()
      .catch((error: unknown) => {
        if (!isCurrentRequest()) return;
        setConnectionStatus({
          status: "failed",
          retryCount: syncRetryRef.current,
          failureReason: "replication",
          message: "WorshipSync couldn't reconnect your saved content. Check your connection, then try again.",
        });
        console.error("Could not restart content replication:", sanitizeStartupDiagnostic(error));
      })
      .finally(() => {
        if (contentReconnectRequestRef.current === request) {
          contentReconnectRequestRef.current = null;
          const requestedAgain = contentReconnectRequestedAgainRef.current;
          contentReconnectRequestedAgainRef.current = false;
          if (
            requestedAgain &&
            !restartRequested &&
            navigator.onLine !== false &&
            isCurrentRequest()
          ) {
            void recoverContentReplication();
          }
        }
      });
    contentReconnectRequestRef.current = request;
    return request;
  }, [
    db,
    databaseSessionKey,
    activeDatabaseKey,
    isAuthenticatedSession,
    isGuestSession,
    isContentDatabaseRecoveryEnabled,
    activeContentRecovery.status,
    getCouchSession,
    syncDb,
  ]);

  useEffect(() => {
    if (!isAuthenticatedSession || isGuestSession) return;
    return subscribeToNativeRecovery((event) => {
      void recoverContentReplication(event);
    });
  }, [isAuthenticatedSession, isGuestSession, recoverContentReplication]);

  const retryCurrentContentDatabaseRecovery = useCallback(async (
    safetyPrerequisiteAcknowledged = false,
  ) => {
    if (!isContentDatabaseRecoveryEnabled) return false;
    if (activeContentRecovery.status !== "deferred") return false;
    if (
      activeContentRecovery.reason === "replacement-missing-after-cutover" ||
      (
        activeContentRecovery.reason === "recovery-unsupported" &&
        activeContentRecovery.record?.status === "complete"
      )
    ) return false;
    if (!safetyPrerequisiteAcknowledged && !window.confirm(
      `${contentDatabaseRecoverySafetyMessage} Continue?`,
    )) return false;
    if (activeContentRecovery.record) {
      const retrySessionKey = databaseSessionKey;
      const priorLease = contentRecoveryLeaseRef.current;
      priorLease?.release();
      if (contentRecoveryLeaseRef.current === priorLease) {
        contentRecoveryLeaseRef.current = null;
      }
      const accepted = await retryContentDatabaseRecovery(activeContentRecovery.record);
      if (!accepted) {
        const latest = await getPersistedContentDatabaseRecovery(
          churchId || activeDatabaseKey,
          activeContentRecovery.record.baseDatabaseName,
          contentStorageAdapter,
        ).catch(() => undefined);
        const currentRecord = activeContentRecovery.record;
        const stateChanged = !latest?.record ||
          latest.record.status !== currentRecord.status ||
          latest.record.generationId !== currentRecord.generationId ||
          latest.record.selectedDatabaseName !== currentRecord.selectedDatabaseName ||
          latest.record.attemptCount !== currentRecord.attemptCount;
        const sharedLease = await acquireContentSessionLock(churchId || activeDatabaseKey);
        if (databaseSessionRef.current !== retrySessionKey) {
          sharedLease?.release();
          return false;
        }
        contentRecoveryLeaseRef.current = sharedLease;
        setContentRecoverySession({
          sessionKey: retrySessionKey,
          status: "deferred",
          reason: stateChanged ? "recovery-state-changed" : "multiple-contexts",
          record: stateChanged ? latest?.record : currentRecord,
        });
        return false;
      }
    }
    recordStartupDiagnostic("content", "recovery.retry.requested", {
      attempt: (activeContentRecovery.record?.attemptCount ?? 0) + 1,
    });
    window.location.reload();
    return true;
  }, [
    activeContentRecovery.status,
    activeContentRecovery.reason,
    activeContentRecovery.record,
    databaseSessionKey,
    churchId,
    activeDatabaseKey,
    contentStorageAdapter,
    isContentDatabaseRecoveryEnabled,
  ]);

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
              bibleDbSessionRef.current = databaseSessionKey;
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
    [databaseSessionKey, getCouchSession, scopedCouchDbAuthEnabled]
  );

  useEffect(() => {
    let cancelled = false;
    let retryTimeout: number | undefined;
    let resolveRetry: (() => void) | undefined;
    const requestController = new AbortController();
    const resolveRetryOnAbort = () => {
      if (retryTimeout !== undefined) {
        window.clearTimeout(retryTimeout);
        retryTimeout = undefined;
      }
      const resolve = resolveRetry;
      resolveRetry = undefined;
      resolve?.();
    };
    requestController.signal.addEventListener("abort", resolveRetryOnAbort);
    const isCurrentSession = () =>
      !cancelled &&
      !requestController.signal.aborted &&
      databaseSessionRef.current === databaseSessionKey;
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
        startupSessionRequestControllerRef.current = requestController;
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
            setInitialPullRestartVersion((current) => current + 1);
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
          failureReason: failureKind,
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
      requestController.signal.removeEventListener("abort", resolveRetryOnAbort);
      if (startupSessionRequestControllerRef.current === requestController) {
        startupSessionRequestControllerRef.current = null;
      }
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
        const baseDbName = isGuestSession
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

          const localDb = await createLocalPouchDatabase(baseDbName, { signal: databaseOpenController.signal });
          protectContentDatabase(localDb);
          recordLocalDatabaseOpen("content", localDb);
          if (!preserveGuestDatabase) {
            try {
              await seedOfflineGuestDatabase(localDb);
            } catch (error) {
              await releaseLocalPouchDatabase(baseDbName, localDb);
              throw error;
            }
          }
          if (!isCurrentSession()) {
            await releaseLocalPouchDatabase(baseDbName, localDb);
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

        let dbName = baseDbName;
        if (isContentDatabaseRecoveryEnabled) {
          contentRecoveryInspectionPendingRef.current = true;
          contentRecoveryInspectionGenerationRef.current += 1;
          setContentRecoverySession({
            sessionKey: sessionAtStart,
            status: "inspecting",
          });
          let prepared = await prepareContentDatabaseRecovery({
            tenantId: churchId || activeDatabaseKey,
            baseDatabaseName: baseDbName,
            storageAdapter: contentStorageAdapter,
          });
          if (!isCurrentSession()) return;
          contentRecoveryInspectionPendingRef.current = false;
          if (
            prepared.status === "complete" &&
            prepared.record?.cleanupAfter &&
            Date.now() >= prepared.record.cleanupAfter
          ) {
            const cleanupLease = await tryAcquireContentRecoveryLock(
              churchId || activeDatabaseKey,
            );
            if (cleanupLease) {
              const legacyContextsClosed = window.confirm(
                retainedContentDatabaseCleanupConfirmationMessage,
              );
              const canCleanup = () => isCurrentSession() &&
                cleanupLease.mode === "exclusive" &&
                legacyContextsClosed;
              const cleanupOutcome = await cleanupRetainedContentDatabase(
                prepared.record,
                canCleanup,
                contentStorageAdapter,
              );
              recordStartupDiagnostic("content", "recovery.original-cleanup", {
                outcome: cleanupOutcome,
              });
              cleanupLease.release();
              if (!isCurrentSession()) return;
              prepared = await prepareContentDatabaseRecovery({
                tenantId: churchId || activeDatabaseKey,
                baseDatabaseName: baseDbName,
                storageAdapter: contentStorageAdapter,
              });
            }
          }
          if (!isCurrentSession()) return;
          recordStartupDiagnostic("content", "recovery.eligibility", {
            eligible: prepared.status === "optimizing",
            healthClassification: prepared.record?.healthClassification ?? "unknown",
            selectedDatabaseName: prepared.selectedDatabaseName,
            reason: prepared.reason ?? prepared.status,
            metadataBytes: prepared.record?.lastInspectedMetrics?.metadataBytes ?? prepared.record?.originalMetrics?.metadataBytes ?? null,
            nodeEntries: prepared.record?.lastInspectedMetrics?.nodeEntries ?? prepared.record?.originalMetrics?.nodeEntries ?? null,
            duplicateNodeEntries: prepared.record?.lastInspectedMetrics?.duplicateNodeEntries ?? prepared.record?.originalMetrics?.duplicateNodeEntries ?? null,
            duplicateRatio: (() => {
              const metrics = prepared.record?.lastInspectedMetrics ?? prepared.record?.originalMetrics;
              return metrics && metrics.nodeEntries > 0
                ? metrics.duplicateNodeEntries / metrics.nodeEntries
                : null;
            })(),
            maxMetadataBytesPerDocument:
              prepared.record?.lastInspectedMetrics?.maxMetadataBytesPerDocument ??
              prepared.record?.originalMetrics?.maxMetadataBytesPerDocument ?? null,
            maxNodeEntriesPerDocument:
              prepared.record?.lastInspectedMetrics?.maxNodeEntriesPerDocument ??
              prepared.record?.originalMetrics?.maxNodeEntriesPerDocument ?? null,
            maxDuplicateNodeEntriesPerDocument:
              prepared.record?.lastInspectedMetrics?.maxDuplicateNodeEntriesPerDocument ??
              prepared.record?.originalMetrics?.maxDuplicateNodeEntriesPerDocument ?? null,
            maxDuplicateRatioPerDocument:
              prepared.record?.lastInspectedMetrics?.maxDuplicateRatioPerDocument ??
              prepared.record?.originalMetrics?.maxDuplicateRatioPerDocument ?? null,
            documentCount: prepared.record?.lastInspectedMetrics?.documentCount ?? prepared.record?.originalMetrics?.documentCount ?? null,
            complexDocumentCount: prepared.record?.lastInspectedMetrics?.complexDocumentCount ?? prepared.record?.originalMetrics?.complexDocumentCount ?? null,
          });

          if (prepared.status === "optimizing" && !prepared.record?.legacyContextPreparedAt) {
            prepared = { ...prepared, status: "deferred", reason: "single-context-prerequisite" };
          }

          if (prepared.status === "optimizing") {
            const exclusiveLease = await tryAcquireContentRecoveryLock(
              churchId || activeDatabaseKey,
            );
            if (exclusiveLease && isCurrentSession()) {
              const sourceDatabaseName = prepared.selectedDatabaseName;
              let sourceDb: PouchDB.Database | undefined;
              try {
                sourceDb = new PouchDB(sourceDatabaseName);
                await sourceDb.info();
              } catch (error) {
                exclusiveLease.release();
                await sourceDb?.close().catch(() => undefined);
                throw error;
              }
              if (!isCurrentSession()) {
                exclusiveLease.release();
                await sourceDb.close().catch(() => undefined);
                return;
              }
              const activeOwner = getActiveContentDatabaseOwner();
              const activeDatabase = activeOwner
                ? getContentDatabaseForOwner(activeOwner)
                : undefined;
              if (activeOwner && activeDatabase?.name === sourceDatabaseName) {
                setGlobalContentDatabase(undefined);
                try {
                  await flushContentDatabaseBeforeTeardown(activeOwner, activeDatabase);
                } catch (error) {
                  setGlobalContentDatabase(activeDatabase, {
                    databaseKey: activeDatabaseKey,
                    churchId: churchId || "",
                    accountId: contentAccountId,
                  });
                  exclusiveLease.release();
                  await sourceDb.close().catch(() => undefined);
                  throw error;
                }
              }
              if (!isCurrentSession()) {
                exclusiveLease.release();
                await sourceDb.close().catch(() => undefined);
                return;
              }
              protectContentDatabase(sourceDb);
              contentRecoveryLeaseRef.current = exclusiveLease;
              contentRecoverySourceDbRef.current = sourceDb;
              contentDbRef.current = sourceDb;
              dbSessionRef.current = sessionAtStart;
              setGlobalContentDatabase(undefined);
              setContentRecoverySession({
                sessionKey: sessionAtStart,
                status: "optimizing",
                record: prepared.record,
              });
              setDb(sourceDb);
              setIsDbSetup(true);
              setDbProgress(null);
              recordLocalDatabaseOpen("content", sourceDb);
              recordStartupDiagnostic("content", "recovery.started", {
                phase: "waiting-for-authenticated-remote",
                attempt: (prepared.record?.attemptCount ?? 0) + 1,
              });
              noteStartupActivity(sessionAtStart, true);
              return;
            }

            const sharedLease = await acquireContentSessionLock(
              churchId || activeDatabaseKey,
            );
            if (!isCurrentSession()) {
              sharedLease?.release();
              return;
            }
            contentRecoveryLeaseRef.current = sharedLease;
            prepared = await prepareContentDatabaseRecovery({
              tenantId: churchId || activeDatabaseKey,
              baseDatabaseName: baseDbName,
              storageAdapter: contentStorageAdapter,
            });
            if (prepared.status === "optimizing") {
              if (prepared.record) {
                await setContentDatabaseRecoveryDeferred(prepared.record, "multiple-contexts");
              }
              prepared = { ...prepared, status: "deferred", reason: "multiple-contexts" };
            }
          } else {
            const sharedLease = await acquireContentSessionLock(
              churchId || activeDatabaseKey,
            );
            if (!isCurrentSession()) {
              sharedLease?.release();
              return;
            }
            contentRecoveryLeaseRef.current = sharedLease;
            if (prepared.status !== "deferred") {
              prepared = await prepareContentDatabaseRecovery({
                tenantId: churchId || activeDatabaseKey,
                baseDatabaseName: baseDbName,
                storageAdapter: contentStorageAdapter,
              });
              if (prepared.status === "optimizing") {
                if (prepared.record) {
                  await setContentDatabaseRecoveryDeferred(prepared.record, "multiple-contexts");
                }
                prepared = { ...prepared, status: "deferred", reason: "multiple-contexts" };
              }
            }
          }

          if (!isCurrentSession()) return;
          contentRecoveryInspectionPendingRef.current = false;
          if (
            prepared.status === "optimizing" &&
            !prepared.record?.legacyContextPreparedAt
          ) {
            prepared = { ...prepared, status: "deferred", reason: "single-context-prerequisite" };
          }
          if (
            prepared.reason === "replacement-missing-after-cutover" ||
            prepared.reason === "recovery-unsupported" ||
            prepared.reason === "recovery-state-unavailable"
          ) {
            setContentRecoverySession({
              sessionKey: sessionAtStart,
              status: "deferred",
              reason: prepared.reason,
              record: prepared.record,
            });
            setConnectionStatus({
              status: "failed",
              retryCount: 0,
              failureReason: "replication",
              message: getContentDatabaseRecoveryMessage({
                status: "deferred",
                reason: prepared.reason,
                record: prepared.record,
                recoveryEnabled: isContentDatabaseRecoveryEnabled,
              }),
            });
            setDbProgress(null);
            recordStartupDiagnostic("content", "recovery.deferred", {
              reason: prepared.reason,
            });
            noteStartupActivity(sessionAtStart, true);
            return;
          }
          dbName = prepared.selectedDatabaseName;
          const recoveryStatus = prepared.status === "optimizing"
            ? "optimizing"
            : prepared.status;
          setContentRecoverySession({
            sessionKey: sessionAtStart,
            status: recoveryStatus,
            reason: prepared.reason,
            record: prepared.record,
          });
          if (prepared.status === "deferred") {
            recordStartupDiagnostic("content", "recovery.deferred", {
              reason: prepared.reason ?? "inspection-incomplete",
            });
            setConnectionStatus({
              status: "failed",
              retryCount: 0,
              failureReason: "replication",
              message: getContentDatabaseRecoveryMessage({
                status: "deferred",
                reason: prepared.reason ?? "inspection-incomplete",
                recoveryEnabled: isContentDatabaseRecoveryEnabled,
              }),
            });
          }
        } else {
          const previousRecovery = isAuthenticatedSession && !isGuestSession
            ? await getPersistedContentDatabaseRecovery(
              churchId || activeDatabaseKey,
              baseDbName,
              contentStorageAdapter,
            )
            : undefined;
          if (!isCurrentSession()) return;
          if (previousRecovery) dbName = previousRecovery.selectedDatabaseName;
          if (previousRecovery?.status === "deferred") {
            setContentRecoverySession({
              sessionKey: sessionAtStart,
              status: "deferred",
              reason: previousRecovery.reason,
              record: previousRecovery.record,
            });
            setConnectionStatus({
              status: "failed",
              retryCount: 0,
              failureReason: "replication",
              message: getContentDatabaseRecoveryMessage({
                status: "deferred",
                reason: previousRecovery.reason,
                record: previousRecovery.record,
                recoveryEnabled: isContentDatabaseRecoveryEnabled,
              }),
            });
            setDbProgress(null);
            recordStartupDiagnostic("content", "recovery.deferred", {
              reason: previousRecovery.reason ?? "recovery-state-unavailable",
            });
            noteStartupActivity(sessionAtStart, true);
            if (
              previousRecovery.reason === "replacement-missing-after-cutover" ||
              previousRecovery.reason === "recovery-unsupported" ||
              previousRecovery.reason === "recovery-state-unavailable"
            ) return;
          } else if (previousRecovery?.status === "complete") {
            dbName = previousRecovery.selectedDatabaseName;
            setContentRecoverySession({
              sessionKey: sessionAtStart,
              status: "complete",
              record: previousRecovery.record,
            });
          } else {
            setContentRecoverySession({ sessionKey: sessionAtStart, status: "disabled" });
          }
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

        protectContentDatabase(localDb);
        recordLocalDatabaseOpen("content", localDb);
        if (!isCurrentSession()) {
          await releaseLocalPouchDatabase(dbName, localDb);
          return;
        }
        // Local content is usable offline while the initial remote pull retries.
        dbSessionRef.current = sessionAtStart;
        contentDbRef.current = localDb;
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
        contentRecoveryInspectionPendingRef.current = false;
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
    isAuthenticatedSession,
    isDbSetup,
    noteStartupActivity,
    setStartupFailure,
    isContentDatabaseRecoveryEnabled,
    contentStorageAdapter,
    protectContentDatabase,
    hostId,
  ]);

  const initialRemoteDatabaseRef = useRef<PouchDB.Database | null>(null);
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
      (!isContentDatabaseRecoveryEnabled ||
        (activeContentRecovery.status !== "disabled" &&
          activeContentRecovery.status !== "inspecting")) &&
        session && hasSuccessfulInitialContentReplication(db.name, session.token),
    );
  }, [
    db,
    databaseSessionKey,
    isGuestSession,
    isAuthenticatedSession,
    isContentDatabaseRecoveryEnabled,
    activeContentRecovery.status,
    shouldInitializeContentDatabase,
  ]);
  const bootstrapReady = useSyncExternalStore(
    subscribeToContentActivity,
    canCreateBootstrapDocuments,
    () => false,
  );
  const currentLocalDatabaseName = selectedLocalContentDatabaseName;
  const localDatabaseReady = Boolean(
    isDbSetup &&
    db &&
    db.name === currentLocalDatabaseName &&
    dbSessionRef.current === databaseSessionKey,
  );
  const startupStage: ControllerStartupInfo["stage"] = (() => {
    if (!shouldInitializeControllerData) return "idle";
    if (activeContentRecovery.status === "optimizing") return "optimizing-offline-content";
    if (activeStartupMetadata.failure) return "failed";
    if (bootstrapReady) return "completed";
    if (activeReplicationPhase === "resuming") {
      return "resuming-database-content";
    }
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
  const contentDatabaseRecovery = useMemo<ContentDatabaseRecoveryUi>(
    () => ({
      status: activeContentRecovery.status,
      savedContentAvailable: activeContentRecovery.status === "deferred" && Boolean(
        db &&
        activeContentRecovery.record?.selectedDatabaseName === db.name &&
        db.name === selectedLocalContentDatabaseName &&
        (bootstrapReady || (
          dbProgressSessionRef.current === databaseSessionKey && dbProgress === 100
        )),
      ),
      reason: activeContentRecovery.reason,
      progress: activeContentRecovery.progress,
      completedAt: activeContentRecovery.completedAt,
      syncResumed: activeContentRecovery.status === "complete" &&
        Boolean(contentDatabaseScope && contentLiveSyncActiveScope === contentDatabaseScope),
      message: getContentDatabaseRecoveryMessage({
        status: activeContentRecovery.status,
        reason: activeContentRecovery.reason,
        record: activeContentRecovery.record,
        recoveryEnabled: isContentDatabaseRecoveryEnabled,
      }),
      record: activeContentRecovery.record,
    }),
    [
      activeContentRecovery.status,
      activeContentRecovery.reason,
      activeContentRecovery.progress,
      activeContentRecovery.completedAt,
      activeContentRecovery.record,
      isContentDatabaseRecoveryEnabled,
      contentDatabaseScope,
      contentLiveSyncActiveScope,
      db,
      selectedLocalContentDatabaseName,
      bootstrapReady,
      dbProgress,
      databaseSessionKey,
    ],
  );
  useEffect(() => {
    if (
      pendingRecoverySuccessToastAtRef.current === null ||
      !showToast ||
      activeContentRecovery.status !== "complete" ||
      contentDatabaseRecovery.syncResumed !== true ||
      dbProgress !== 100 ||
      connectionStatus.status !== "connected"
    ) {
      return;
    }

    pendingRecoverySuccessToastAtRef.current = null;
    showToast("Sync restored.", "success");
  }, [
    activeContentRecovery.status,
    contentDatabaseRecovery.syncResumed,
    dbProgress,
    connectionStatus.status,
    showToast,
  ]);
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
      !hasCouchSessionRef.current ||
      !isAuthenticatedSession ||
      (isContentDatabaseRecoveryEnabled &&
        (activeContentRecovery.status === "disabled" ||
          activeContentRecovery.status === "inspecting")) ||
      activeContentRecovery.status === "deferred" ||
      !canStartContentPull ||
      dbSessionRef.current !== databaseSessionKey ||
      initialRemoteDatabaseRef.current === db
    )
      return;
    const inspectionGeneration = contentRecoveryInspectionGenerationRef.current;
    if (
      isContentDatabaseRecoveryEnabled &&
      contentRecoveryInspectionPendingRef.current &&
      activeContentRecovery.status !== "optimizing"
    ) return;
    if (
      activeContentRecovery.status === "optimizing" &&
      contentRecoverySourceDbRef.current !== db
    ) return;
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
      !cancelled &&
      databaseSessionRef.current === sessionAtStart &&
      inspectionGeneration === contentRecoveryInspectionGenerationRef.current;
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
        initialPullAuthRecoveryRef.current = true;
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
            failureReason: lastFailureKind,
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
          initialPullAuthRecoveryRef.current = false;
          authRecovery = null;
        });
        return authRecovery;
      };
      try {
        const remoteSourceDbName = `worship-sync-${
          isGuestSession ? DEMO_DATABASE_KEY : activeDatabaseKey
        }`;
        const progressKey = JSON.stringify([
          sessionAtStart,
          localDb.name,
          remoteSourceDbName,
        ]);
        if (initialPullProgressRef.current?.key !== progressKey) {
          initialPullProgressRef.current = {
            key: progressKey,
            maxPending: null,
            hasDownloadedDocuments: false,
            indeterminate: false,
            lastProgress: null,
          };
        }
        const progressState = initialPullProgressRef.current!;
        if (
          progressState.maxPending === null &&
          !progressState.hasDownloadedDocuments
        ) {
          const [localInfo, hasCompletedPull] = await Promise.all([
            localDb.info(),
            hasVerifiedInitialContentReplication(localDb, remoteSourceDbName)
              .catch(() => false),
          ]);
          if (!isActivePull()) return;
          if (!hasCompletedPull && localInfo.doc_count > 0) {
            progressState.hasDownloadedDocuments = true;
            progressState.indeterminate = true;
          }
        }
        if (progressState.indeterminate) {
          setDbProgress(null);
          setReplicationPhase(sessionAtStart, "resuming");
        } else if (progressState.lastProgress !== null) {
          setDbProgress(progressState.lastProgress);
          setReplicationPhase(sessionAtStart, "synchronizing");
        } else {
          setDbProgress(null);
          setReplicationPhase(sessionAtStart, "preparing");
        }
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
          const recoveryWasDeferred =
            activeContentRecovery.status === "optimizing" &&
            contentRecoverySourceDbRef.current === localDb;
          if (recoveryWasDeferred) {
            await exposeOriginalContentDatabaseAfterDeferral(
              sessionAtStart,
              localDb,
              "network-or-authentication",
              activeContentRecovery.record,
            );
          }
          if (isActivePull() && !recoveryWasDeferred) {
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
        if (
          activeContentRecovery.status === "optimizing" &&
          contentRecoverySourceDbRef.current === localDb
        ) {
          const abortController = new AbortController();
          contentRecoveryAbortRef.current = abortController;
          recordStartupDiagnostic("content", "recovery.audit.started", {
            attempt: (activeContentRecovery.record?.attemptCount ?? 0) + 1,
          });
          let lastRecoveryProgressPublishedAt = 0;
          let lastRecoveryProgressKey = "";
          let lastRecoveryCounterStage: ContentDatabaseRecoveryProgress["stage"] | null = null;
          const publishRecoveryProgress = (
            progress: ContentDatabaseRecoveryProgress,
            force = false,
          ) => {
            const key = JSON.stringify(progress);
            const now = Date.now();
            if (key === lastRecoveryProgressKey) return false;
            const hasCounter = progress.completed !== undefined || progress.downloadedCount !== undefined;
            const firstCounterInStage = hasCounter && lastRecoveryCounterStage !== progress.stage;
            if (!force && !firstCounterInStage && now - lastRecoveryProgressPublishedAt < 200) return false;
            lastRecoveryProgressKey = key;
            lastRecoveryProgressPublishedAt = now;
            if (hasCounter) lastRecoveryCounterStage = progress.stage;
            setContentRecoverySession((current) =>
              current.sessionKey === sessionAtStart && current.status === "optimizing"
                ? { ...current, progress }
                : current,
            );
            return true;
          };
          const recoveryResult = await runContentDatabaseRecovery({
            tenantId: churchId || activeDatabaseKey,
            baseDatabaseName: localDb.name,
            sourceDb: localDb,
            remoteDb,
            remoteSourceDatabaseName: remoteSourceDbName,
            replicationOptions: getReplicationOptions(isCapacitorNative()).content,
            signal: abortController.signal,
            isExclusive: () => Boolean(
              contentRecoveryLeaseRef.current?.mode === "exclusive",
            ),
            isCurrent: () => isActivePull() &&
              contentRecoverySourceDbRef.current === localDb &&
              !abortController.signal.aborted,
            onPhase: (phase) => {
              const stage = phase === "audit"
                ? "checking"
                : phase === "verification"
                  ? "verifying"
                  : "refreshing";
              publishRecoveryProgress({ stage }, true);
              recordStartupDiagnostic("content", "recovery.phase", {
                phase: phase ?? "unknown",
              });
              noteStartupActivity(sessionAtStart);
            },
            onAuditProgress: (completed, total) => {
              if (publishRecoveryProgress({ stage: "checking", completed, total })) {
                recordStartupDiagnostic("content", "recovery.audit.progress", {
                  completed,
                  total,
                });
                noteStartupActivity(sessionAtStart);
              }
            },
            onReplicationProgress: (docsRead, docsWritten) => {
              if (publishRecoveryProgress({
                stage: "refreshing",
                downloadedCount: docsRead,
              })) {
                recordStartupDiagnostic("content", "recovery.replication.progress", {
                  docsRead,
                  docsWritten,
                });
                noteStartupActivity(sessionAtStart);
              }
            },
            onVerificationProgress: (completed, total) => {
              if (publishRecoveryProgress({ stage: "verifying", completed, total })) {
                recordStartupDiagnostic("content", "recovery.verification.progress", {
                  completed,
                  total,
                });
                noteStartupActivity(sessionAtStart);
              }
            },
          });
          contentRecoveryAbortRef.current = null;
          if (!isActivePull()) {
            void remoteDb.close();
            return;
          }

          if (recoveryResult.status === "complete") {
            const oldDatabaseMetrics = recoveryResult.record.originalMetrics;
            const replacementMetrics = recoveryResult.record.replacementMetrics;
            contentRecoveryLeaseRef.current?.release();
            contentRecoveryLeaseRef.current = await acquireContentSessionLock(
              churchId || activeDatabaseKey,
            );
            if (!isActivePull()) {
              contentRecoveryLeaseRef.current?.release();
              contentRecoveryLeaseRef.current = null;
              await localDb.close().catch(() => undefined);
              void remoteDb.close();
              return;
            }
            const replacementDb = new PouchDB(recoveryResult.record.selectedDatabaseName);
            await replacementDb.info();
            protectContentDatabase(replacementDb);
            recordLocalDatabaseOpen("content", replacementDb);
            await localDb.close().catch(() => undefined);
            if (globalRemoteContentDb === remoteDb) globalRemoteContentDb = undefined;
            if (remoteDbRef.current === remoteDb) remoteDbRef.current = null;
            await remoteDb.close().catch(() => undefined);
            contentRecoverySourceDbRef.current = null;
            contentDbRef.current = replacementDb;
            dbSessionRef.current = sessionAtStart;
            setGlobalContentDatabase(replacementDb, {
              databaseKey: activeDatabaseKey,
              churchId: churchId || "",
              accountId: contentAccountId,
            });
            setDb(replacementDb);
            setIsDbSetup(true);
            setDbProgress(null);
            initialRemoteDatabaseRef.current = null;
            const completedAt = Date.now();
            pendingRecoverySuccessToastAtRef.current = completedAt;
            setContentRecoverySession({
              sessionKey: sessionAtStart,
              status: "complete",
              record: recoveryResult.record,
              completedAt,
            });
            setInitialPullRestartVersion((current) => current + 1);
            setConnectionStatus({ status: "connecting", retryCount: 0 });
            recordStartupDiagnostic("content", "recovery.completed", {
              durationMs: Math.max(0, Date.now() - (recoveryResult.record.startedAt ?? Date.now())),
              originalNodeEntries: oldDatabaseMetrics?.nodeEntries ?? null,
              replacementNodeEntries: replacementMetrics?.nodeEntries ?? null,
              originalDuplicateEntries: oldDatabaseMetrics?.duplicateNodeEntries ?? null,
              replacementDuplicateEntries: replacementMetrics?.duplicateNodeEntries ?? null,
            });
            noteStartupActivity(sessionAtStart, true);
          } else {
            pullActive = false;
            if (globalRemoteContentDb === remoteDb) globalRemoteContentDb = undefined;
            if (remoteDbRef.current === remoteDb) remoteDbRef.current = null;
            await remoteDb.close().catch(() => undefined);
            await exposeOriginalContentDatabaseAfterDeferral(
              sessionAtStart,
              localDb,
              recoveryResult.reason,
              recoveryResult.record,
            );
          }
          pullActive = false;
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
        setReplicationPhase(
          sessionAtStart,
          progressState.indeterminate
            ? "resuming"
            : progressState.lastProgress === null
              ? "preparing"
              : "synchronizing",
        );
        noteStartupActivity(sessionAtStart, true);
        const progressForThisReplication = createReplicationProgressTracker(
          progressState.maxPending,
        );
        let lastObservedPendingChangeRows: number | null = null;
        const replicationOptions = getReplicationOptions(isCapacitorNative()).content;
        initialPullDiagnosticRun = beginStartupReplication("content", {
          batchSize: replicationOptions.batch_size,
          batchesLimit: replicationOptions.batches_limit,
        });
        let consecutiveComplexityFailures = 0;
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
              const complexBatch = summary.maxLeafCountPerDocument >= 25 ||
                summary.estimatedMetadataComplexity >= 8_000 ||
                summary.maxRevisionHistoryDepth >= 500;
              if (outcome === "failure" && metrics.failedDocumentCount > 0 && complexBatch) {
                consecutiveComplexityFailures += 1;
                if (consecutiveComplexityFailures >= 2 && isContentDatabaseRecoveryEnabled) {
                  recordStartupDiagnostic("content", "recovery.health-inspection.requested", {
                    reason: "repeated-complex-write-failures",
                    consecutiveFailures: consecutiveComplexityFailures,
                    maxLeafCountPerDocument: summary.maxLeafCountPerDocument,
                    estimatedMetadataComplexity: summary.estimatedMetadataComplexity,
                    maxRevisionHistoryDepth: summary.maxRevisionHistoryDepth,
                    failedDocumentCount: metrics.failedDocumentCount,
                  });
                  void requestContentDatabaseHealthInspection(
                    churchId || activeDatabaseKey,
                    localDb.name,
                  ).catch(() => undefined);
                  consecutiveComplexityFailures = 0;
                }
              } else if (outcome === "complete") {
                consecutiveComplexityFailures = 0;
              }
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
        const pullSignal: ReplicationRecoverySignal = {
          sessionKey: sessionAtStart,
          databaseName: localDb.name,
          state: "starting",
          lastProgressAt: 0,
        };
        initialPullRecoverySignalRef.current = pullSignal;
        replicateRef.current = initialReplication
          .on("change", (info) => {
            if (!isActivePull()) return;
            const change = info as { pending?: unknown; docs?: unknown[] };
            const downloadedDocuments = change.docs?.length ?? 0;
            pullSignal.state = "active";
            if (downloadedDocuments > 0) {
              pullSignal.lastProgressAt = Date.now();
              progressState.hasDownloadedDocuments = true;
            }
            lastObservedPendingChangeRows = Number.isFinite(change.pending)
              ? Number(change.pending)
              : null;
            initialPullDiagnosticRun?.recordBatch(downloadedDocuments);
            noteStartupActivity(sessionAtStart);
            if (downloadedDocuments > 0) {
              setReplicationPhase(sessionAtStart, "synchronizing");
            }
            const progress = progressForThisReplication(change.pending);
            const previousMaxPending = progressState.maxPending;
            const currentMaxPending = progressForThisReplication.getMaxPending();
            if (
              previousMaxPending !== null &&
              currentMaxPending !== null &&
              currentMaxPending > previousMaxPending &&
              progressState.lastProgress !== null
            ) {
              // New remote writes changed the pending baseline after a partial
              // pull; keep the UI indeterminate instead of inventing a ratio.
              progressState.indeterminate = true;
            }
            progressState.maxPending = currentMaxPending;
            if (progressState.indeterminate) {
              setDbProgress(null);
              setReplicationPhase(sessionAtStart, "resuming");
              return;
            }
            if (progress === null) return;
            progressState.lastProgress = progress;
            setReplicationPhase(sessionAtStart, "synchronizing");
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
            pullSignal.state = "active";
            recordStartupDiagnostic("content", "replication.active");
            if (!progressState.indeterminate) {
              setReplicationPhase(sessionAtStart, "synchronizing");
            }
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
              pullSignal.state = "active";
              pullSignal.lastProgressAt = Date.now();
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
            pullSignal.state = error ? "retrying" : "idle";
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
            pullSignal.state = error?.status === 401 ? "retrying" : "failed";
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
              pullSignal.state = "complete";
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
                setStartupMetadata((current) =>
                  current.sessionKey === sessionAtStart &&
                  (current.failure?.kind === "authentication" ||
                    current.failure?.kind === "server-connection")
                    ? {
                        ...current,
                        failure: null,
                        lastMeaningfulActivityAt: Date.now(),
                      }
                    : current,
                );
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
      syncGenerationRef.current += 1;
      contentReconnectRequestRef.current = null;
      contentReconnectRequestedAgainRef.current = false;
      contentDatabaseSession.invalidateLiveReplication();
      contentLiveSyncDiagnosticRunRef.current?.finish("cancelled");
      contentLiveSyncDiagnosticRunRef.current = null;
      initialPullDiagnosticRun?.finish("cancelled");
      syncRef.current?.cancel();
      syncRef.current = null;
      contentSyncActivityRef.current?.release();
      contentSyncActivityRef.current = null;
      void cancelInitialContentReplication();
      const remoteDb = remoteDbRef.current;
      remoteDbRef.current = null;
      if (initialRemoteDatabaseRef.current === localDb) {
        initialRemoteDatabaseRef.current = null;
      }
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
    isAuthenticatedSession,
    databaseSessionKey,
    activeDatabaseKey,
    broadcastDatabaseKey,
    isGuestSession,
    initialPullRestartVersion,
    syncDb,
    getCouchSession,
    cancelInitialContentReplication,
    activeContentRecovery.status,
    activeContentRecovery.record?.attemptCount,
    activeContentRecovery.record,
    churchId,
    hostId,
    contentAccountId,
    protectContentDatabase,
    exposeOriginalContentDatabaseAfterDeferral,
    isContentDatabaseRecoveryEnabled,
    scopedCouchDbAuthEnabled,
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
      activeContentRecovery.status !== "optimizing" ||
      !hasCheckedSession ||
      hasCouchSession ||
      !isAuthenticatedSession ||
      !db ||
      dbSessionRef.current !== databaseSessionKey
    ) return;
    void exposeOriginalContentDatabaseAfterDeferral(
      databaseSessionKey,
      contentRecoverySourceDbRef.current ?? db,
      "network-or-authentication",
      activeContentRecovery.record,
    );
  }, [
    activeContentRecovery.status,
    activeContentRecovery.record,
    databaseSessionKey,
    db,
    hasCheckedSession,
    hasCouchSession,
    isAuthenticatedSession,
    exposeOriginalContentDatabaseAfterDeferral,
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
    const reportBibleSetupFailure = (
      kind: StartupFailure["kind"],
      message: string,
      error?: unknown,
    ) => {
      if (!isCurrentBibleSetup()) return;
      setBibleDbProgress(0);
      setBibleFailureSession({
        sessionKey: databaseSessionKey,
        failure: {
          kind,
          message,
          diagnostic: error ? sanitizeStartupDiagnostic(error) : undefined,
        },
      });
    };
    const scheduleLocalOpenRetry = () => {
      if (!isCurrentBibleSetup()) return;
      const retryNumber = ++bibleLocalInitRetryCountRef.current;
      if (retryNumber >= 4) {
        reportBibleSetupFailure(
          "local-storage",
          "Couldn't prepare the Bible database. Try again.",
        );
        return;
      }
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
            reportBibleSetupFailure(
              "local-storage",
              "Couldn't prepare the Bible database. Try again.",
              error,
            );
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
        bibleDbSessionRef.current = databaseSessionKey;
        setIsBibleDbSetup(true);
        setBibleFailureSession({ sessionKey: databaseSessionKey, failure: null });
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
          reportBibleSetupFailure(
            "local-storage",
            "Couldn't prepare the Bible database. Try again.",
            error,
          );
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
      bibleDbSessionRef.current = databaseSessionKey;
      globalBibleDb = localDb;
      if (scopedCouchDbAuthEnabled && bibleAuthorizationRetryBlockedRef.current) {
        reportBibleSetupFailure(
          "authentication",
          "Couldn't sync the Bible. Check your connection and try again.",
        );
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
        reportBibleSetupFailure(
          "remote-database",
          "Couldn't connect to the Bible database. Try again.",
          error,
        );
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
              bibleDbSessionRef.current = databaseSessionKey;
              reportBibleSetupFailure(
                "authentication",
                "Couldn't sync the Bible. Check your connection and try again.",
                error,
              );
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
              reportBibleSetupFailure(
                "authentication",
                "Couldn't verify access to the Bible database. Try again.",
                error,
              );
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
              reportBibleSetupFailure(
                "authentication",
                "Couldn't verify access to the Bible database. Try again.",
              );
              return;
            }
            bibleSetupSessionRef.current = null;
            setBiblePullRestartVersion((current) => current + 1);
            // Do not reset bibleReplicateRetryRef here; allow cap to stop the loop
          } else {
            reportBibleSetupFailure(
              "replication",
              "Bible sync couldn't finish. Check your connection and try again.",
              error,
            );
            bibleReplicateRef.current?.cancel();
          }
        })
        .on("complete", (result: { status?: string; ok?: boolean; errors?: unknown[] }) => {
          biblePullDiagnosticRun?.finish(
            result?.status === "cancelled" ? "cancelled" : "complete",
          );
          if (!isCurrentBibleSetup() || result?.status === "cancelled") return;
          if (result?.ok === false || result?.errors?.length) {
            reportBibleSetupFailure(
              "replication",
              "Bible sync couldn't finish. Check your connection and try again.",
            );
            return;
          }
          setBibleDbProgress(100);
          setBibleDb(localDb);
          bibleDbSessionRef.current = databaseSessionKey;
          setIsBibleDbSetup(true);
          setBibleFailureSession({ sessionKey: databaseSessionKey, failure: null });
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
    const recoverySourceDb = contentRecoverySourceDbRef.current;
    const preserveContentDatabase = Boolean(
      mainDb && (
        mainDb === recoverySourceDb ||
        contentRecoverySession.status === "deferred" ||
        (
          contentRecoverySession.status === "complete" &&
          contentRecoverySession.record?.selectedDatabaseName === mainDb.name
        )
      ),
    );
    contentRecoveryAbortRef.current?.abort();
    contentRecoveryAbortRef.current = null;
    contentRecoverySourceDbRef.current = null;
    contentRecoveryLeaseRef.current?.release();
    contentRecoveryLeaseRef.current = null;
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
    deniedContentRetryRef.current?.cancel();
    deniedContentRetryRef.current = null;
    deniedContentAuditRef.current?.cancel();
    deniedContentAuditRef.current = null;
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
    bibleDbSessionRef.current = null;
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
      const databasesToDestroy = localDatabases.filter(
        (database) => database !== mainDb || !preserveContentDatabase,
      );
      await Promise.all(
        databasesToDestroy.map((database) =>
          destroyLocalPouchDatabase(database.name).catch((error) =>
            console.error(error),
          ),
        ),
      );
    }
    setIsDbSetup(false);
    setIsBibleDbSetup(false);
  }, [db, bibleDb, dispatch, scopedCouchDbAuthEnabled, cancelInitialContentReplication, contentRecoverySession]);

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
      deniedContentRetryRef.current?.cancel();
      deniedContentRetryRef.current = null;
      deniedContentAuditRef.current?.cancel();
      deniedContentAuditRef.current = null;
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
      contentRecoveryAbortRef.current?.abort();
      contentRecoveryAbortRef.current = null;
      contentRecoverySourceDbRef.current = null;
      contentRecoveryLeaseRef.current?.release();
      contentRecoveryLeaseRef.current = null;
    };
  }, [cancelInitialContentReplication]);

  const value = useMemo(
    () => ({
      db: dbSessionRef.current === databaseSessionKey &&
        activeContentRecovery.status !== "optimizing"
        ? db
        : undefined,
      bootstrapReady,
      canCreateBootstrapDocuments,
      cloud,
      updater: updater.current,
      isGuestSession,
      bibleDb: bibleDbSessionRef.current === databaseSessionKey ? bibleDb : undefined,
      bibleDbProgress: currentBibleDbProgress,
      bibleStartupFailure: activeBibleStartupFailure,
      retryBibleSetup,
      logout: _logout,
      isMobile,
      isPhone,
      setIsPhone,
      dbProgress: currentDbProgress,
      connectionStatus,
      startupInfo,
      contentDatabaseRecovery,
      isContentDatabaseRecoveryEnabled,
      retryContentDatabaseRecovery: retryCurrentContentDatabaseRecovery,
      subscribeToStartupActivity,
      login: _login,
      pullFromRemote,
      recoverContentReplication,
    }),
    [
      db,
      databaseSessionKey,
      activeContentRecovery.status,
      bootstrapReady,
      canCreateBootstrapDocuments,
      bibleDb,
      currentBibleDbProgress,
      activeBibleStartupFailure,
      retryBibleSetup,
      currentDbProgress,
      isGuestSession,
      isMobile,
      isPhone,
      connectionStatus,
      startupInfo,
      contentDatabaseRecovery,
      isContentDatabaseRecoveryEnabled,
      retryCurrentContentDatabaseRecovery,
      subscribeToStartupActivity,
      _logout,
      _login,
      pullFromRemote,
      recoverContentReplication,
    ],
  );

  return (
    <ControllerInfoContext.Provider value={value}>
      {children}
    </ControllerInfoContext.Provider>
  );
};

export default ControllerInfoProvider;
