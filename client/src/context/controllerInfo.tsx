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
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import PouchDB from "pouchdb-browser";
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
import type { RootState } from "../store/store";
import type { ItemContentOwner } from "../types";
import { backoff } from "../utils/generalUtils";
import { getApiBasePath } from "../utils/environment";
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
import { createReplicationProgressTracker } from "../utils/replicationProgress";
import {
  beginStartupReplication,
  getStartupDiagnosticMode,
  isStartupDiagnosticsActive,
  recordStartupAggregate,
  recordStartupDiagnostic,
  beginReplicationBatchDiagnostics,
  configureReplicationDiagnosticScope,
  finishReplicationBatchDiagnostics,
  markReplicationBatchCheckpoint,
  recordReplicationWriteTransaction,
  resolveStartupDatabasePlan,
  REPLICATION_OPTIONS,
  type ReplicationBatchDiagnosticToken,
  type StartupDatabaseKind,
  type StartupReplicationRun,
} from "../utils/startupDiagnostics";
import {
  classifyLocalIndexedDbFailure,
  installBoundedRevisionWrites,
  waitForRevisionWritesIdle,
  waitForRevisionTransaction,
  type LocalIndexedDbFailureClass,
  type RevisionWriteTransactionLifecycle,
} from "../utils/revisionReplication";
import {
  acquireLocalDatabaseUseLease,
  beginLocalDatabaseCleanup,
  finishLocalDatabaseCleanupUnderExclusiveLock,
  getPendingLocalDatabaseCleanup,
  markLocalDatabaseCleanupReady,
  subscribeToLocalDatabaseCleanup,
  withExclusiveLocalDatabaseLock,
  LocalDatabaseOwnershipError,
  type LocalDatabaseUseLease,
  type PendingLocalDatabaseCleanup,
} from "../utils/localDatabaseOwnership";

const LOCAL_DATABASE_WRITE_STALL_TIMEOUT_MS = 120_000;
const LOCAL_STORAGE_RECOVERY_MAX_ATTEMPTS = 1;
const LOCAL_STORAGE_RECOVERY_BACKOFF_MS = 1_000;
const LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS = 30_000;
const LOCAL_DATABASE_RECOVERY_INACTIVITY_TIMEOUT_MS = LOCAL_DATABASE_WRITE_STALL_TIMEOUT_MS;
const FOREGROUND_TIMER_RESUME_GRACE_MS = 1_000;

type OperationStageWaitOptions = {
  foregroundAware?: boolean;
  subscribeToMeaningfulProgress?: (recordProgress: () => void) => () => void;
};

type ManagedLocalDatabaseLifecycle = {
  id: number;
  kind: "content" | "bible";
  databaseName: string;
  ownerKey: string;
  sessionKey: string;
  generation: number;
  phase: "opening" | "active" | "retiring" | "recovery-pending" | "cleanup-pending" | "released";
  database?: PouchDB.Database;
  remoteDatabase?: PouchDB.Database;
  contentOwner?: ItemContentOwner;
  lease: LocalDatabaseUseLease | null;
  cleanup: PendingLocalDatabaseCleanup | null;
  replicationHandles: Set<{ cancel?: () => unknown }>;
  revisionWrites: ReturnType<typeof installBoundedRevisionWrites> | null;
  cancelAcceptedWork: (() => Promise<void>) | null;
  initialReplication: { cancel?: () => unknown } | null;
  liveSyncTimer: ReturnType<typeof setTimeout> | null;
  cleanupPromise: Promise<boolean> | null;
  recovery?: AbandonedDatabaseRecovery;
};

const waitForOperationStage = <T,>(
  operation: Promise<T>,
  timeoutMs: number,
  options: OperationStageWaitOptions = {},
) =>
  new Promise<
    | { status: "completed"; value: T }
    | { status: "rejected"; error: unknown }
    | { status: "timed-out" }
  >((resolve) => {
    let complete = false;
    let remainingMs = Math.max(0, timeoutMs);
    let foregroundStartedAt: number | null = null;
    let wallClockStartedAt: number | null = null;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let unsubscribeFromProgress: (() => void) | undefined;
    const stopForegroundTimer = (countElapsed = true) => {
      if (timeout !== undefined) {
        clearTimeout(timeout);
        timeout = undefined;
      }
      if (foregroundStartedAt !== null) {
        if (countElapsed) {
          remainingMs = Math.max(0, remainingMs - (performance.now() - foregroundStartedAt));
        }
        foregroundStartedAt = null;
        wallClockStartedAt = null;
      }
    };
    const finish = (
      result:
        | { status: "completed"; value: T }
        | { status: "rejected"; error: unknown }
        | { status: "timed-out" },
    ) => {
      if (complete) return;
      complete = true;
      stopForegroundTimer();
      if (options.foregroundAware && typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      unsubscribeFromProgress?.();
      resolve(result);
    };
    const startForegroundTimer = () => {
      if (complete || foregroundStartedAt !== null) return;
      if (
        options.foregroundAware &&
        typeof document !== "undefined" &&
        document.visibilityState !== "visible"
      ) {
        return;
      }
      foregroundStartedAt = performance.now();
      wallClockStartedAt = Date.now();
      const scheduledFor = remainingMs;
      timeout = setTimeout(() => {
        const now = Date.now();
        const elapsed = now - (wallClockStartedAt ?? now);
        const lateBy = Math.max(0, elapsed - scheduledFor);
        if (
          options.foregroundAware &&
          typeof document !== "undefined" &&
          document.visibilityState !== "visible"
        ) {
          stopForegroundTimer(false);
          return;
        }
        if (options.foregroundAware && lateBy > FOREGROUND_TIMER_RESUME_GRACE_MS) {
          stopForegroundTimer(false);
          remainingMs = timeoutMs;
          startForegroundTimer();
          return;
        }
        finish({ status: "timed-out" });
      }, remainingMs);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") startForegroundTimer();
      else stopForegroundTimer();
    };
    const recordProgress = () => {
      if (complete || !options.subscribeToMeaningfulProgress) return;
      stopForegroundTimer();
      remainingMs = timeoutMs;
      startForegroundTimer();
    };

    if (options.foregroundAware && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    if (options.subscribeToMeaningfulProgress) {
      unsubscribeFromProgress = options.subscribeToMeaningfulProgress(recordProgress);
    }
    void operation.then(
      (value) => finish({ status: "completed", value }),
      (error) => finish({ status: "rejected", error }),
    );
    startForegroundTimer();
  });

const subscribeToMeaningfulRecoveryProgress = (
  replication: {
    on: (event: string, listener: (value?: unknown) => void) => unknown;
    removeListener?: (event: string, listener: (value?: unknown) => void) => unknown;
  },
  recordProgress: () => void,
) => {
  let lastWrittenCount = 0;
  let lastCheckpoint: string | undefined;
  const onChange = (value?: unknown) => {
    if (!value || typeof value !== "object") return;
    const docsWritten = (value as Record<string, unknown>).docs_written;
    if (Number.isSafeInteger(docsWritten) && Number(docsWritten) > lastWrittenCount) {
      lastWrittenCount = Number(docsWritten);
      recordProgress();
    }
  };
  const onCheckpoint = (value?: unknown) => {
    if (!value || typeof value !== "object" ||
      !Object.prototype.hasOwnProperty.call(value, "checkpoint")) return;
    let checkpoint: string;
    try {
      checkpoint = JSON.stringify((value as Record<string, unknown>).checkpoint) ??
        String((value as Record<string, unknown>).checkpoint);
    } catch {
      checkpoint = String((value as Record<string, unknown>).checkpoint);
    }
    if (checkpoint === lastCheckpoint) return;
    lastCheckpoint = checkpoint;
    recordProgress();
  };
  replication.on("change", onChange);
  replication.on("checkpoint", onCheckpoint);
  return () => {
    replication.removeListener?.("change", onChange);
    replication.removeListener?.("checkpoint", onCheckpoint);
  };
};

const isLocalDatabaseBlocked = (databaseName: string) => {
  try {
    return Boolean(getPendingLocalDatabaseCleanup(databaseName));
  } catch {
    return true;
  }
};

export type ConnectionStatus = {
  status: "connecting" | "retrying" | "failed" | "connected";
  retryCount: number;
  failureReason?: "push-too-large" | "replication";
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
  cleanupDatabaseName?: string;
  cleanupToken?: string;
  savedContentAvailable?: boolean;
  allowReload?: boolean;
};

type CouchSessionResult = {
  success: boolean;
  failureKind?: "server-connection" | "authentication";
  diagnostic?: string;
};

type AbandonedDatabaseRecovery = {
  cleanupToken: string;
  abortController: AbortController;
  operation: Promise<boolean> | null;
  outcome: Promise<boolean>;
  resolveOutcome: (success: boolean) => void;
  outcomeSettled: boolean;
  retired: boolean;
};

type DatabaseRetirementIntent =
  | { kind: "security-cleanup"; reason: PendingLocalDatabaseCleanup["reason"] }
  | { kind: "provider-unmount" };

export type ControllerStartupInfo = {
  stage:
    | "idle"
    | "preparing-local-database"
    | "preparing-local-database-and-connecting"
    | "preparing-local-database-and-reconnecting"
    | "connecting-to-server"
    | "preparing-database-sync"
    | "synchronizing-database-content"
    | "processing-content-locally"
    | "recovering-local-storage"
    | "waiting-for-database-ownership"
    | "verifying-original-session"
    | "recovering-saved-changes"
    | "finalizing-recovery"
    | "completing-database-cleanup"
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
  savedContentAvailable?: boolean;
  bootstrapReady: boolean;
  canCreateBootstrapDocuments: () => boolean;
  bibleDb: PouchDB.Database | undefined;
  cloud: Cloudinary;
  updater: EventTarget;
  /** True while `loginState === "guest"` (local demo DB; no remote sync). */
  isGuestSession: boolean;
  isMobile: boolean;
  isPhone: boolean;
  dbProgress: number | null;
  bibleDbProgress: number | null;
  connectionStatus: ConnectionStatus;
  startupInfo: ControllerStartupInfo;
  bibleStartupFailure: StartupFailure | null;
  subscribeToStartupActivity: StartupActivitySubscription;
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
  | "processing"
  | "recovering-local-storage"
  | "waiting-for-database-ownership"
  | "verifying-original-session"
  | "recovering-saved-changes"
  | "finalizing-recovery"
  | "completing-database-cleanup"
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

const canonicalizeDatabaseOwnerValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalizeDatabaseOwnerValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, entry]) => [key, canonicalizeDatabaseOwnerValue(entry)]),
  );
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
  const bibleDbRef = useRef<PouchDB.Database | undefined>(bibleDb);
  const openingBibleDbRef = useRef<PouchDB.Database | undefined>(undefined);
  const [dbProgress, setDbProgress] = useState<number | null>(null);
  const [bibleDbProgress, setBibleDbProgress] = useState<number | null>(null);
  const [isMobile, setIsMobile] = useState(false);
  const [isPhone, setIsPhone] = useState(false);
  const [isDbSetup, setIsDbSetup] = useState(false);
  const [isBibleDbSetup, setIsBibleDbSetup] = useState(false);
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
    user,
    device,
    loginState,
    sessionKind,
    access,
    permissions,
    role,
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
  const broadcastDatabaseKey = isGuestSession
    ? `${DEMO_DATABASE_KEY}-guest`
    : activeDatabaseKey;
  const databaseSessionKey = JSON.stringify([
    churchId || "",
    userId || "",
    broadcastDatabaseKey,
    sessionKind || "",
    device?.deviceId || "",
    sessionKind === "workstation" ? user || "" : "",
    access || "",
    role || "",
    permissions || {},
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
  const [initialContentFinalizationBlockedSession, setInitialContentFinalizationBlockedSession] =
    useState<string | null>(null);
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
  const databaseOwnerKey = JSON.stringify(canonicalizeDatabaseOwnerValue([
    churchId || "",
    contentAccountId,
    activeDatabaseKey,
    sessionKind || "",
    device?.deviceId || "",
    sessionKind === "workstation" ? user || "" : "",
    access || "",
    role || "",
    permissions || {},
  ]));
  const databaseSessionRef = useRef(databaseSessionKey);
  databaseSessionRef.current = databaseSessionKey;
  const contentDatabaseLifetimeRef = useRef(0);
  const bibleDatabaseLifetimeRef = useRef(0);
  const databaseLifetimeSessionRef = useRef(databaseSessionKey);
  useLayoutEffect(() => {
    if (databaseLifetimeSessionRef.current === databaseSessionKey) return;
    databaseLifetimeSessionRef.current = databaseSessionKey;
    // Fence old async work before passive database setup can start for the
    // newly rendered authorization context.
    contentDatabaseLifetimeRef.current += 1;
    bibleDatabaseLifetimeRef.current += 1;
  }, [databaseSessionKey]);
  const currentAuthorizationRef = useRef({
    loginState,
    isGuestSession,
    databaseOwnerKey,
  });
  currentAuthorizationRef.current = {
    loginState,
    isGuestSession,
    databaseOwnerKey,
  };
  const dbSessionRef = useRef<string | null>(null);
  const activeDatabaseKeyRef = useRef(activeDatabaseKey);
  activeDatabaseKeyRef.current = activeDatabaseKey;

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
  const setBibleStartupFailure = useCallback(
    (sessionKey: string, failure: StartupFailure) => {
      if (databaseSessionRef.current !== sessionKey) return;
      setBibleFailureSession((current) =>
        current.sessionKey === sessionKey ? { ...current, failure } : current,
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
    const contentReplicationOptions = REPLICATION_OPTIONS.content;
    const bibleReplicationOptions = REPLICATION_OPTIONS.bible;
    recordStartupDiagnostic("startup", "database-plan", {
      mode: startupDiagnosticMode,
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

  useLayoutEffect(() => {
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
      isLocalDatabaseBlocked(db.name) ||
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
    const stopItemCache = startItemCacheSync(db, dispatch, {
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
      onHydrated: () => setItemCacheHydratedFor(owner),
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
  const syncBatchSizeRef = useRef(40);
  const contentLiveSyncDiagnosticRunRef = useRef<StartupReplicationRun | null>(
    null,
  );
  const remoteDbRef = useRef<PouchDB.Database | null>(null);
  const syncRetryRef = useRef(0);
  const replicateRef = useRef<any>(null);
  const initialContentRevisionWritesRef = useRef<ReturnType<
    typeof installBoundedRevisionWrites
  > | null>(null);
  const retiredInitialContentRevisionWritesRef = useRef<
    ReturnType<typeof installBoundedRevisionWrites> | null
  >(null);
  const contentStorageRecoveryRef = useRef<{
    sessionKey: string;
    attempts: number;
  } | null>(null);
  const localStorageWriteFailureRef = useRef<{
    attempt: object;
    failureClass: LocalIndexedDbFailureClass;
  } | null>(null);
  const initialContentCheckpointSettlementRef = useRef<
    ((outcome: "complete" | "cancelled" | "failure") => void) | null
  >(null);
  const bibleSyncRef = useRef<any>(null);
  const bibleSyncRetryRef = useRef(0);
  const bibleReplicateRef = useRef<any>(null);
  const initialSessionRetryRef = useRef(0);
  const lastSessionFailureKindRef =
    useRef<CouchSessionResult["failureKind"]>("server-connection");
  const lastSessionFailureDiagnosticRef = useRef<string | undefined>(undefined);
  const prevLocalDbIdentityRef = useRef<string | null>(null);
  const managedDatabaseLifecyclesRef = useRef(new Map<number, ManagedLocalDatabaseLifecycle>());
  const nextDatabaseLifecycleIdRef = useRef(0);
  const providerMountGenerationRef = useRef(0);
  const cleanupReasonRef = useRef<PendingLocalDatabaseCleanup["reason"]>(
    "session-change",
  );
  const [localDatabaseCleanupVersion, setLocalDatabaseCleanupVersion] =
    useState(0);
  const registerDatabaseLifecycle = useCallback((lifecycle: Omit<ManagedLocalDatabaseLifecycle, "id">) => {
    const record: ManagedLocalDatabaseLifecycle = {
      ...lifecycle,
      id: ++nextDatabaseLifecycleIdRef.current,
    };
    managedDatabaseLifecyclesRef.current.set(record.id, record);
    return record;
  }, []);
  const releaseDatabaseLifecycleLease = useCallback((lifecycle: ManagedLocalDatabaseLifecycle) => {
    const lease = lifecycle.lease;
    if (!lease) return;
    lifecycle.lease = null;
    lease.release();
  }, []);
  const forgetDatabaseLifecycle = useCallback((lifecycle: ManagedLocalDatabaseLifecycle) => {
    releaseDatabaseLifecycleLease(lifecycle);
    lifecycle.phase = "released";
    managedDatabaseLifecyclesRef.current.delete(lifecycle.id);
  }, [releaseDatabaseLifecycleLease]);

  const cancelInitialContentReplication = useCallback(async () => {
    const settleCheckpoints = initialContentCheckpointSettlementRef.current;
    initialContentCheckpointSettlementRef.current = null;
    settleCheckpoints?.("cancelled");
    const revisionWrites = initialContentRevisionWritesRef.current;
    initialContentRevisionWritesRef.current = null;
    revisionWrites?.cancel();
    if (revisionWrites?.hasInFlightWrite) {
      retiredInitialContentRevisionWritesRef.current = revisionWrites;
    } else if (retiredInitialContentRevisionWritesRef.current === revisionWrites) {
      retiredInitialContentRevisionWritesRef.current = null;
    }
    revisionWrites?.restore();
    const replication = replicateRef.current;
    replicateRef.current = null;
    await replication?.cancel();
  }, []);

  const getCouchSession = useCallback(
    async (
      canCommit: () => boolean = () => true,
      signal?: AbortSignal,
      expectedOwnerKey?: string,
    ) => {
      const sessionRequestStartedAt = performance.now();
      recordStartupDiagnostic("database-session", "request.started");
      const controller = new AbortController();
      const abortRequest = () => controller.abort();
      if (signal?.aborted) controller.abort();
      else signal?.addEventListener("abort", abortRequest, { once: true });
      const timeoutId = setTimeout(() => controller.abort(), 30000); // 30s timeout

      try {
        const response = await fetch(`${getApiBasePath()}api/getDbSession`, {
          credentials: "include",
          signal: controller.signal,
          ...(expectedOwnerKey
            ? { headers: { "X-WorshipSync-Database-Owner": expectedOwnerKey } }
            : {}),
        });

        clearTimeout(timeoutId);

        // Check if response is actually JSON
        const contentType = response.headers.get("content-type");
        if (!contentType || !contentType.includes("application/json")) {
          console.warn("getCouchSession: Response is not JSON, skipping");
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
        const ownerMatches = !expectedOwnerKey || data.ownerKey === expectedOwnerKey;
        const success = response.ok !== false && data.success === true && ownerMatches;
        if (canCommit()) setHasCouchSession(success);
        recordStartupDiagnostic("database-session", "request.finished", {
          success,
          status: response.status,
          durationMs: Math.round(performance.now() - sessionRequestStartedAt),
        });
        if (success) return { success: true } satisfies CouchSessionResult;
        return {
          success: false,
          failureKind:
            !ownerMatches ||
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
    [],
  );

  const syncDb = useCallback(
    (
      localDb: PouchDB.Database,
      remoteDb: PouchDB.Database,
      churchKey: string,
      lifecycle?: ManagedLocalDatabaseLifecycle,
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

      const startLiveSync = () => {
        if (
          generation !== syncGenerationRef.current ||
          activeDatabaseKeyRef.current !== churchKey
        )
          return;
        const syncOptions = {
          retry: true,
          live: true,
          selector: { _id: { $ne: "media" } },
          batch_size: syncBatchSizeRef.current,
          batches_limit: 5,
        };
        const diagnosticRun = beginStartupReplication("content", {
          kind: "live-sync",
          batchSize: syncOptions.batch_size,
          batchesLimit: syncOptions.batches_limit,
        });
        contentLiveSyncDiagnosticRunRef.current = diagnosticRun;
        const liveSync = localDb.sync(remoteDb, syncOptions);
        syncRef.current = liveSync;
        lifecycle?.replicationHandles.add(liveSync);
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
            void handleSyncError(error, liveSync);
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

        if (error?.status === 401 || error?.status === 403) {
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
      .to(db, { retry: false, selector: { _id: { $ne: "media" } } })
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
    async (
      localDb: PouchDB.Database,
      remoteDb: PouchDB.Database,
      lifecycle?: ManagedLocalDatabaseLifecycle,
    ) => {
      bibleSyncRef.current?.cancel();
      recordStartupDiagnostic("bible", "live-change-feed.started");

      const changes = localDb
        .changes({ since: "now", live: true })
        .on("change", () => {
          if (lifecycle?.liveSyncTimer) clearTimeout(lifecycle.liveSyncTimer);
          if (lifecycle) lifecycle.liveSyncTimer = setTimeout(() => {
            lifecycle.liveSyncTimer = null;
            const replicationOptions = REPLICATION_OPTIONS.bible;
            const diagnosticRun = beginStartupReplication("bible", {
              kind: "live-sync",
              batchSize: replicationOptions.batch_size,
              batchesLimit: replicationOptions.batches_limit,
            });
            const sync = localDb
              .sync(remoteDb, { retry: true, ...replicationOptions });
            lifecycle?.replicationHandles.add(sync);
            sync
              .on("change", (event) => {
                const changeDocs = (event as { change?: { docs?: unknown[] } })
                  ?.change?.docs;
                diagnosticRun.recordBatch(changeDocs?.length ?? 0);
              })
              .on("active", () => {
                recordStartupDiagnostic("bible", "live-sync.active");
              })
              .on("paused", (error?: unknown) => {
                if (error)
                  diagnosticRun.recordRetry(
                    (error as { status?: number }).status,
                  );
              })
              .on("complete", () => diagnosticRun.finish("complete"))
              .on("error", (error: unknown) => {
                diagnosticRun.finish("error");
                recordStartupDiagnostic("bible", "live-sync.error", {
                  statusCode: (error as { status?: number })?.status ?? null,
                });
              });
          }, 10000); // Wait 10 second after last change
        })
        .on("error", async (error: any) => {
          if (error.status === 401 || error.status === 403) {
            setConnectionStatus({
              status: "retrying",
              retryCount: bibleSyncRetryRef.current + 1,
            });
            setHasCouchSession(false);
            const sessionResult = await getCouchSession();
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
        });
      bibleSyncRef.current = changes;
      lifecycle?.replicationHandles.add(changes);
    },
    [getCouchSession],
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
    hasCheckedSession,
    isGuestSession,
    shouldInitializeControllerData,
    databaseSessionKey,
    noteStartupActivity,
    setStartupFailure,
  ]);

  // Reset retry counter when login state or database changes
  useEffect(() => {
    if (isGuestSession) return;
    initialSessionRetryRef.current = 0;
    setHasCheckedSession(false);
    setHasCouchSession(false);
    setConnectionStatus({ status: "connecting", retryCount: 0 });
  }, [loginState, databaseSessionKey, isGuestSession]);

  const reportPendingDatabaseCleanup = useCallback(
    (
      sessionKey: string,
      databaseName: string,
      detail: string,
      pending?: PendingLocalDatabaseCleanup | null,
      message = "WorshipSync kept this local database closed while earlier cleanup is unresolved. Reauthenticate with the exact account that owned this database, then reload to sync and verify its saved data before cleanup continues. A different account cannot open this database.",
      allowReload = true,
    ) => {
      if (databaseSessionRef.current === sessionKey) {
        setConnectionStatus({
          status: "failed",
          retryCount: 0,
          failureReason: "replication",
          message,
        });
      }
      setStartupFailure(sessionKey, {
        kind: "local-storage",
        message,
        diagnostic: `${databaseName}: ${detail}`,
        cleanupDatabaseName: databaseName,
        cleanupToken: pending?.token,
        allowReload,
      });
      if (!allowReload) {
        setStartupMetadata((current) =>
          current.sessionKey === sessionKey &&
          (!current.failure || (
            current.failure.cleanupDatabaseName === databaseName &&
            current.failure.cleanupToken === pending?.token
          ))
            ? {
                ...current,
                failure: {
                  kind: "local-storage",
                  message,
                  diagnostic: `${databaseName}: ${detail}`,
                  cleanupDatabaseName: databaseName,
                  cleanupToken: pending?.token,
                  allowReload: false,
                },
              }
            : current,
        );
      }
    },
    [setStartupFailure],
  );

  const completePendingDatabaseCleanup = useCallback(
    async (
      databaseName: string,
      sessionKey: string,
      kind: ManagedLocalDatabaseLifecycle["kind"],
      generation: number,
    ) => {
      let pending: PendingLocalDatabaseCleanup | null;
      try {
        pending = getPendingLocalDatabaseCleanup(databaseName);
      } catch (error) {
        reportPendingDatabaseCleanup(sessionKey, databaseName, sanitizeStartupDiagnostic(error));
        return false;
      }
      if (!pending) return true;

      const cleanupToken = pending.token;
      const cleanupReason = pending.reason;
      const reportAndStop = (detail: string, message?: string, allowReload = true) => {
        reportPendingDatabaseCleanup(
          sessionKey,
          databaseName,
          detail,
          pending,
          message,
          allowReload,
        );
        return false;
      };
      const clearScopedCleanupFailure = () => {
        setStartupMetadata((current) =>
          current.sessionKey === sessionKey &&
          current.failure?.cleanupDatabaseName === databaseName &&
          current.failure.cleanupToken === cleanupToken
            ? { ...current, failure: null }
            : current,
        );
        setConnectionStatus((current) =>
          current.status === "failed" &&
          current.message?.startsWith("WorshipSync kept this local database closed")
            ? { status: "connecting", retryCount: 0 }
            : current,
        );
      };
      const lifecycleLifetimeIsCurrent = () =>
        kind === "content"
          ? contentDatabaseLifetimeRef.current === generation
          : bibleDatabaseLifetimeRef.current === generation;
      const isCleanupTokenCurrent = (
        allowedStatus: PendingLocalDatabaseCleanup["status"] = "pending",
      ) => {
        try {
          const current = getPendingLocalDatabaseCleanup(databaseName);
          return current?.token === cleanupToken && current.status === allowedStatus;
        } catch {
          return false;
        }
      };
      const isOwnerCurrent = () =>
        databaseSessionRef.current === sessionKey &&
        lifecycleLifetimeIsCurrent() &&
        currentAuthorizationRef.current.loginState === "success" &&
        !currentAuthorizationRef.current.isGuestSession &&
        currentAuthorizationRef.current.databaseOwnerKey === pending?.ownerKey;

      if (pending.status === "pending") {
        const existingRecovery = [...managedDatabaseLifecyclesRef.current.values()]
          .find((lifecycle) =>
            lifecycle.databaseName === databaseName &&
            lifecycle.recovery?.cleanupToken === cleanupToken &&
            lifecycle.phase !== "released",
          );
        if (existingRecovery?.recovery) {
          if (existingRecovery.recovery.retired) {
            return reportAndStop(
              "Recovery for this cleanup token has already been retired; reload to start a new owner lifecycle",
            );
          }
          return existingRecovery.recovery.outcome;
        }

        // Keep startup feedback truthful while an older retirement is still
        // settling accepted writes. No database is opened until that barrier
        // finishes and the full owner context is checked below.
        setReplicationPhase(sessionKey, "recovering-local-storage");
        if (databaseSessionRef.current === sessionKey) {
          setConnectionStatus({ status: "retrying", retryCount: 0 });
        }

        // An older in-tab security retirement owns accepted writes and must
        // settle before an abandoned cleanup is allowed to recover the DB.
        const activeRetirement = [...managedDatabaseLifecyclesRef.current.values()]
          .find((lifecycle) =>
            lifecycle.databaseName === databaseName &&
            lifecycle.cleanupPromise &&
            lifecycle.phase !== "released",
          );
        if (activeRetirement?.cleanupPromise) {
          const retirement = await waitForOperationStage(
            activeRetirement.cleanupPromise,
            LOCAL_DATABASE_WRITE_STALL_TIMEOUT_MS,
          );
          if (retirement.status === "timed-out") {
            return reportAndStop(
              "The in-tab database retirement is still waiting for accepted writes to settle",
              "WorshipSync kept this local database closed while an earlier save is still finishing. Keep this tab open and reload after it settles.",
            );
          }
          if (retirement.status === "rejected") {
            return reportAndStop(
              `The in-tab database retirement failed: ${sanitizeStartupDiagnostic(retirement.error)}`,
            );
          }
          pending = getPendingLocalDatabaseCleanup(databaseName);
          if (!pending) {
            clearScopedCleanupFailure();
            return true;
          }
          if (pending.token !== cleanupToken) {
            return reportAndStop("A newer cleanup token replaced the in-tab retirement");
          }
        }
        if (!pending) return true;
        if (pending.status === "ready-to-destroy") {
          return completePendingDatabaseCleanup(
            databaseName,
            sessionKey,
            kind,
            generation,
          );
        }
        if (!isOwnerCurrent()) {
          return reportAndStop(
            "Cleanup recovery requires the complete original account, church, database, device, operator, session type, role, access, and permissions context",
            "WorshipSync kept this local database closed because it could not verify the full original owner context. Sign in to the original authorized session and reload; if this cleanup record predates the current ownership checks, contact support.",
          );
        }

        let resolveOutcome!: (success: boolean) => void;
        const recovery: AbandonedDatabaseRecovery = {
          cleanupToken,
          abortController: new AbortController(),
          operation: null,
          outcome: new Promise<boolean>((resolve) => { resolveOutcome = resolve; }),
          resolveOutcome: () => undefined,
          outcomeSettled: false,
          retired: false,
        };
        recovery.resolveOutcome = (success) => {
          if (recovery.outcomeSettled) return;
          recovery.outcomeSettled = true;
          resolveOutcome(success);
        };
        const lifecycle = registerDatabaseLifecycle({
          kind,
          databaseName,
          ownerKey: pending.ownerKey,
          sessionKey,
          generation,
          phase: "recovery-pending",
          database: undefined,
          remoteDatabase: undefined,
          lease: null,
          cleanup: pending,
          replicationHandles: new Set(),
          revisionWrites: null,
          cancelAcceptedWork: null,
          initialReplication: null,
          liveSyncTimer: null,
          cleanupPromise: null,
          recovery,
        });

        const recoveryIsCurrent = (
          allowedCleanupStatus: PendingLocalDatabaseCleanup["status"] | null = "pending",
        ) =>
          !recovery.retired &&
          lifecycle.phase === "recovery-pending" &&
          managedDatabaseLifecyclesRef.current.get(lifecycle.id) === lifecycle &&
          isOwnerCurrent() &&
          (allowedCleanupStatus === null || isCleanupTokenCurrent(allowedCleanupStatus));
        const stopRecovery = (detail: string, message?: string, allowReload = true) => {
          if (!recovery.retired) {
            recovery.retired = true;
            recovery.abortController.abort();
            lifecycle.replicationHandles.forEach((handle) => {
              try {
                handle.cancel?.();
              } catch {
                // Cancellation is best-effort; the exclusive lock stays held
                // until the replication promise itself settles.
              }
            });
          }
          if (databaseSessionRef.current === sessionKey) {
            reportAndStop(detail, message, allowReload);
          }
          recovery.resolveOutcome(false);
        };
        const closeRecoveryHandle = async (
          database: PouchDB.Database,
          label: "local" | "remote",
        ) => {
          const closeOperation = Promise.resolve().then(() => database.close());
          const closeStage = await waitForOperationStage(
            closeOperation,
            LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
            { foregroundAware: true },
          );
          if (closeStage.status === "timed-out") {
            stopRecovery(
              `The ${label} recovery database close did not settle within 30 seconds`,
              "WorshipSync is still waiting for a recovery database handle to close. The database stays protected until the close settles.",
              false,
            );
            const settled = await closeOperation.then(
              () => true,
              (error: unknown) => {
                stopRecovery(
                  `The ${label} recovery database close rejected after its deadline: ${sanitizeStartupDiagnostic(error)}`,
                  "PouchDB did not confirm that a recovery database handle closed. This tab is holding database ownership and the cleanup barrier remains pending. Keep this tab open and contact support.",
                  false,
                );
                return false;
              },
            );
            if (!settled) return false;
          } else if (closeStage.status === "rejected") {
            stopRecovery(
              `The ${label} recovery database close failed: ${sanitizeStartupDiagnostic(closeStage.error)}`,
              "PouchDB did not confirm that a recovery database handle closed. This tab is holding database ownership and the cleanup barrier remains pending. Keep this tab open and contact support.",
              false,
            );
            return false;
          } else if (closeStage.status !== "completed") {
            return false;
          }
          if (label === "local" && lifecycle.database === database) {
            lifecycle.database = undefined;
          }
          if (label === "remote" && lifecycle.remoteDatabase === database) {
            lifecycle.remoteDatabase = undefined;
          }
          return true;
        };
        const closeRecoveryHandles = async () => {
          let allHandlesClosed = true;
          if (lifecycle.remoteDatabase) {
            allHandlesClosed = await closeRecoveryHandle(lifecycle.remoteDatabase, "remote") &&
              allHandlesClosed;
          }
          if (lifecycle.database) {
            allHandlesClosed = await closeRecoveryHandle(lifecycle.database, "local") &&
              allHandlesClosed;
          }
          return allHandlesClosed;
        };
        const recoveryFetch = (
          url: RequestInfo | URL,
          options: RequestInit = {},
        ) => {
          if (!recoveryIsCurrent()) {
            return Promise.reject(Object.assign(
              new Error("The original database recovery owner has retired."),
              { name: "AbortError" },
            ));
          }
          const requestController = new AbortController();
          const requestSignal = options.signal;
          const abortRequest = () => requestController.abort();
          recovery.abortController.signal.addEventListener("abort", abortRequest, { once: true });
          requestSignal?.addEventListener("abort", abortRequest, { once: true });
          if (requestSignal?.aborted) requestController.abort();
          const requestOptions: RequestInit = {
            ...options,
            credentials: "include",
            signal: requestController.signal,
          };
          return (async () => {
            try {
              if (!recoveryIsCurrent()) {
                throw Object.assign(
                  new Error("The original database recovery owner has retired."),
                  { name: "AbortError" },
                );
              }
              return await fetch(url, requestOptions);
            } finally {
              recovery.abortController.signal.removeEventListener("abort", abortRequest);
              requestSignal?.removeEventListener("abort", abortRequest);
            }
          })();
        };

        const operation = (async () => {
          let success = false;
          try {
            const replicationOptions = kind === "content"
              ? {
                  ...REPLICATION_OPTIONS.content,
                  selector: { _id: { $ne: "media" } },
                }
              : REPLICATION_OPTIONS.bible;
            const setRecoveryStage = (
              stage: Extract<StartupReplicationPhase,
                | "waiting-for-database-ownership"
                | "verifying-original-session"
                | "recovering-saved-changes"
                | "finalizing-recovery"
                | "completing-database-cleanup"
              >,
            ) => {
              setReplicationPhase(sessionKey, stage);
              recordStartupDiagnostic(kind, "abandoned-cleanup.recovery.stage", {
                databaseName,
                lifecycle: lifecycle.id,
                stage,
              });
            };

            setRecoveryStage("waiting-for-database-ownership");
            const recoveryLockResult = await withExclusiveLocalDatabaseLock(
              databaseName,
              LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
              async () => {
                if (!recoveryIsCurrent()) return false;
                const current = getPendingLocalDatabaseCleanup(databaseName);
                if (
                  current?.token !== cleanupToken ||
                  current.status !== "pending" ||
                  current.ownerKey !== pending!.ownerKey
                ) {
                  return false;
                }

                let replicationVerified = false;
                setRecoveryStage("verifying-original-session");
                try {
                  if (!recoveryIsCurrent()) return false;
                  const sessionOperation = getCouchSession(
                    recoveryIsCurrent,
                    recovery.abortController.signal,
                    pending!.ownerKey,
                  );
                  const sessionStage = await waitForOperationStage(
                    sessionOperation,
                    LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
                    { foregroundAware: true },
                  );
                  if (sessionStage.status === "timed-out") {
                    stopRecovery(
                      "Original-owner CouchDB session verification did not settle within 30 seconds of foreground time",
                      "WorshipSync couldn't verify the original session in time. The database stays protected until session verification settles.",
                      false,
                    );
                    await sessionOperation.catch(() => undefined);
                    throw new Error("Original-owner session verification timed out");
                  }
                  if (sessionStage.status === "rejected") throw sessionStage.error;
                  if (!recoveryIsCurrent()) return false;
                  if (!sessionStage.value.success) {
                    throw new Error(
                      `Original-owner authentication could not be verified: ${sessionStage.value.diagnostic ?? "server session could not be verified"}`,
                    );
                  }

                  setRecoveryStage("recovering-saved-changes");
                  const localDb = new PouchDB(databaseName);
                  lifecycle.database = localDb;
                  const localInitialization = Promise.resolve().then(() => localDb.info());
                  const localInitializationStage = await waitForOperationStage(
                    localInitialization,
                    LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
                    { foregroundAware: true },
                  );
                  if (localInitializationStage.status === "timed-out") {
                    stopRecovery(
                      "Local recovery database initialization did not settle within 30 seconds of foreground time",
                      "WorshipSync is still opening the saved database. It will keep the database protected until initialization settles.",
                      false,
                    );
                    await localInitialization.catch(() => undefined);
                    throw new Error("Local recovery database initialization timed out");
                  }
                  if (localInitializationStage.status === "rejected") {
                    throw localInitializationStage.error;
                  }
                  if (!recoveryIsCurrent()) return false;

                  const remoteDb = new PouchDB(
                    `${import.meta.env.VITE_COUCHDB_HOST}/${databaseName}`,
                    { fetch: recoveryFetch as typeof fetch },
                  );
                  lifecycle.remoteDatabase = remoteDb;
                  const remoteInitialization = Promise.resolve().then(() => remoteDb.info());
                  const remoteInitializationStage = await waitForOperationStage(
                    remoteInitialization,
                    LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
                    { foregroundAware: true },
                  );
                  if (remoteInitializationStage.status === "timed-out") {
                    stopRecovery(
                      "Remote recovery database initialization did not settle within 30 seconds of foreground time",
                      "WorshipSync couldn't connect to the original saved database in time. The database stays protected until initialization settles.",
                      false,
                    );
                    await remoteInitialization.catch(() => undefined);
                    throw new Error("Remote recovery database initialization timed out");
                  }
                  if (remoteInitializationStage.status === "rejected") {
                    throw remoteInitializationStage.error;
                  }
                  if (!recoveryIsCurrent()) return false;

                  // Push only saved local revisions. Disabling recovery-only
                  // checkpoints forces each interrupted retry to recheck every
                  // local leaf, including leaves PouchDB may have checkpointed
                  // after a permission-denied row.
                  const replication = localDb.replicate.to(remoteDb, {
                    retry: false,
                    checkpoint: false,
                    style: "all_docs",
                    ...replicationOptions,
                  } as any);
                  lifecycle.replicationHandles.add(replication);
                  let deniedCount = 0;
                  replication.on("denied", () => { deniedCount += 1; });
                  const replicationOperation = Promise.resolve(replication);
                  void replicationOperation.finally(() => {
                    lifecycle.replicationHandles.delete(replication);
                  }).catch(() => undefined);
                  const replicationStage = await waitForOperationStage(
                    replicationOperation,
                    LOCAL_DATABASE_RECOVERY_INACTIVITY_TIMEOUT_MS,
                    {
                      foregroundAware: true,
                      subscribeToMeaningfulProgress: (recordProgress) =>
                        subscribeToMeaningfulRecoveryProgress(
                          replication as unknown as Parameters<typeof subscribeToMeaningfulRecoveryProgress>[0],
                          () => {
                            noteStartupActivity(sessionKey);
                            recordStartupDiagnostic(kind, "abandoned-cleanup.recovery.progress", {
                              databaseName,
                              lifecycle: lifecycle.id,
                            });
                            recordProgress();
                          },
                        ),
                    },
                  );
                  if (replicationStage.status === "timed-out") {
                    stopRecovery(
                      "Local-to-remote recovery made no verified progress for two minutes of foreground time",
                      "WorshipSync stopped recovery after two minutes without verified progress. Your saved database remains protected until the recovery operation settles.",
                      false,
                    );
                    const cancellationStage = await waitForOperationStage(
                      replicationOperation,
                      LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
                      { foregroundAware: true },
                    );
                    if (cancellationStage.status === "timed-out") {
                      reportAndStop(
                        "Cancelled recovery replication did not settle within 30 seconds of foreground time",
                        "Recovery is still winding down. Your saved database remains protected until the operation settles. Keep this tab open.",
                        false,
                      );
                      await replicationOperation.catch(() => undefined);
                    }
                    throw new Error("Local-to-remote recovery became inactive");
                  }
                  if (replicationStage.status === "rejected") throw replicationStage.error;
                  if (!recoveryIsCurrent()) return false;

                  const result = replicationStage.value as {
                    status?: string;
                    ok?: boolean;
                    docs_written?: number;
                    doc_write_failures?: number;
                    last_seq?: unknown;
                    errors?: unknown;
                    push?: Record<string, unknown>;
                    pull?: Record<string, unknown>;
                  };
                  const replicationResults = [result, result?.push, result?.pull]
                    .filter((entry): entry is Record<string, unknown> => Boolean(entry));
                  const failedResult = replicationResults.some((entry) =>
                    (entry.status !== undefined && entry.status !== "complete") ||
                    entry.ok === false ||
                    (Array.isArray(entry.errors) && entry.errors.length > 0) ||
                    (entry.errors !== undefined && !Array.isArray(entry.errors)) ||
                    (Number(entry.doc_write_failures) > 0) ||
                    (Number(entry.docs_failed) > 0),
                  );
                  if (
                    result?.status !== "complete" ||
                    result.ok === false ||
                    !Number.isSafeInteger(result.docs_written) ||
                    result.last_seq === undefined ||
                    deniedCount > 0 ||
                    failedResult
                  ) {
                    throw new Error(
                      "Local-to-remote recovery reported denied, failed, cancelled, or incomplete revision writes",
                    );
                  }
                  replicationVerified = recoveryIsCurrent();
                } finally {
                  setRecoveryStage("finalizing-recovery");
                  const handlesClosed = await closeRecoveryHandles();
                  if (!handlesClosed) {
                    if (!recovery.retired) {
                      stopRecovery(
                        "A recovery database handle did not confirm successful closure",
                        "PouchDB did not confirm that a recovery database handle closed. This tab is holding database ownership and the cleanup barrier remains pending. Keep this tab open and contact support.",
                        false,
                      );
                    }
                    // PouchDB marks a handle closed before its adapter close
                    // finishes, so a rejected close cannot be safely retried
                    // or treated as confirmation. Keep this lock until the
                    // browser context retires and releases its Web Lock.
                    await new Promise<never>(() => undefined);
                  }
                }

                if (!replicationVerified || !recoveryIsCurrent()) return false;
                setRecoveryStage("completing-database-cleanup");
                const readinessOperation = markLocalDatabaseCleanupReady(
                  current,
                  () => recoveryIsCurrent() && isCleanupTokenCurrent(),
                );
                const readinessStage = await waitForOperationStage(
                  readinessOperation,
                  LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
                  { foregroundAware: true },
                );
                if (readinessStage.status === "timed-out") {
                  stopRecovery(
                    "Cleanup readiness persistence did not settle within 30 seconds of foreground time",
                    "WorshipSync kept the local database closed because it couldn't confirm recovery. It will keep ownership until the storage operation settles.",
                    false,
                  );
                  await readinessOperation.catch(() => undefined);
                  return false;
                }
                if (readinessStage.status === "rejected") throw readinessStage.error;
                return readinessStage.value && recoveryIsCurrent("ready-to-destroy");
              },
              recovery.abortController.signal,
              { foregroundAware: true },
            );
            if (!recoveryLockResult.acquired) {
              if (recoveryIsCurrent()) {
                const reason = recoveryLockResult.reason === "timeout"
                  ? "Exclusive database ownership was not available within 30 seconds of foreground time"
                  : "Exclusive database ownership could not be acquired safely";
                stopRecovery(
                  reason,
                  "WorshipSync couldn't get exclusive access to the saved database. Keep it closed and reload after other tabs finish their database work.",
                );
              } else {
                recovery.resolveOutcome(false);
              }
              return false;
            }
            if (!recoveryLockResult.value) {
              if (recoveryIsCurrent()) {
                throw new Error("The cleanup owner, token, or exclusive database ownership changed during recovery");
              }
              return false;
            }
            if (!recoveryIsCurrent("ready-to-destroy")) {
              return false;
            }

            setRecoveryStage("completing-database-cleanup");
            const destroyResult = await withExclusiveLocalDatabaseLock(
              databaseName,
              LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
              async () => {
                const current = getPendingLocalDatabaseCleanup(databaseName);
                if (
                  !recoveryIsCurrent("ready-to-destroy") ||
                  current?.token !== cleanupToken ||
                  current.status !== "ready-to-destroy"
                ) {
                  return false;
                }
                const destroy = Promise.resolve().then(() => new PouchDB(databaseName).destroy());
                const destroyStage = await waitForOperationStage(
                  destroy,
                  LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
                  { foregroundAware: true },
                );
                if (destroyStage.status === "timed-out") {
                  stopRecovery(
                    "Physical database destruction did not settle within 30 seconds of foreground time",
                    "WorshipSync verified the saved changes, but local cleanup is still finishing. The database remains protected until cleanup settles.",
                    false,
                  );
                  await destroy;
                  return finishLocalDatabaseCleanupUnderExclusiveLock(current);
                } else if (destroyStage.status === "rejected") {
                  throw destroyStage.error;
                }
                return finishLocalDatabaseCleanupUnderExclusiveLock(current);
              },
              recovery.abortController.signal,
              { foregroundAware: true },
            );
            if (!destroyResult.acquired) {
              stopRecovery(
                destroyResult.reason === "timeout"
                  ? "Cleanup ownership could not be reacquired within 30 seconds of foreground time"
                  : "Cleanup ownership could not be reacquired safely",
                "WorshipSync verified the saved changes, but couldn't finish database cleanup yet. The cleanup barrier remains active. Reload after other tabs finish their database work.",
              );
              return false;
            }
            if (!destroyResult.value) {
              if (recoveryIsCurrent()) {
                throw new Error("The cleanup token changed before the recovered database could be destroyed");
              }
              return false;
            }

            success = true;
            if (recoveryIsCurrent(null)) {
              setLocalDatabaseCleanupVersion((version) => version + 1);
              clearScopedCleanupFailure();
              recordStartupDiagnostic("content", "local-database.cleanup.completed", {
                databaseName,
                reason: cleanupReason,
                lifecycle: lifecycle.id,
              });
            }
            return true;
          } catch (error) {
            if (!recovery.retired && recoveryIsCurrent()) {
              stopRecovery(
                `Same-owner push/verification failed: ${sanitizeStartupDiagnostic(error)}`,
                "WorshipSync kept the saved database in place because it could not verify that every saved local revision reached the server. Sign in to the original authorized session and reload to retry recovery.",
              );
            } else {
              recovery.resolveOutcome(false);
            }
            return false;
          } finally {
            if (success) {
              recovery.resolveOutcome(true);
              lifecycle.phase = "released";
              managedDatabaseLifecyclesRef.current.delete(lifecycle.id);
            } else if (lifecycle.phase === "recovery-pending") {
              lifecycle.phase = "cleanup-pending";
            }
            if (!recovery.outcomeSettled) recovery.resolveOutcome(false);
          }
        })();
        recovery.operation = operation;
        void operation.then(() => {
          if (databaseSessionRef.current !== sessionKey) return;
          let currentCleanup: PendingLocalDatabaseCleanup | null = null;
          try {
            currentCleanup = getPendingLocalDatabaseCleanup(databaseName);
          } catch {
            return;
          }
          if (currentCleanup?.token !== cleanupToken || currentCleanup.status !== "pending") return;

          const message =
            "The earlier recovery operation has settled. Your saved database remains protected. Reload WorshipSync to retry as the original authorized owner.";
          setStartupMetadata((current) =>
            current.sessionKey === sessionKey &&
            current.failure?.cleanupDatabaseName === databaseName &&
            current.failure.cleanupToken === cleanupToken &&
            current.failure.allowReload === false
              ? {
                  ...current,
                  failure: { ...current.failure, message, allowReload: true },
                }
              : current,
          );
          setConnectionStatus((current) =>
            current.status === "failed" && current.failureReason === "replication"
              ? { ...current, message }
              : current,
          );
        }).catch(() => undefined);
        void operation.catch(() => undefined);
        return recovery.outcome;
      }

      // A ready-to-destroy record proves that a previous lifecycle completed
      // its durability barrier. It is safe to finish without CouchDB access.
      const destroyOperation = await withExclusiveLocalDatabaseLock(
        databaseName,
        LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
        async () => {
          const current = getPendingLocalDatabaseCleanup(databaseName);
          if (!current) return true;
          if (current.token !== cleanupToken || current.status !== "ready-to-destroy") {
            return false;
          }
          const destroy = Promise.resolve().then(() => new PouchDB(databaseName).destroy());
          const stage = await waitForOperationStage(
            destroy,
            LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
            { foregroundAware: true },
          );
          if (stage.status === "timed-out") {
            if (databaseSessionRef.current === sessionKey) {
              reportAndStop(
                "Physical database destruction did not settle within 30 seconds of foreground time",
                "WorshipSync verified cleanup earlier, but local database destruction is still finishing. The database remains protected until cleanup settles.",
                false,
              );
            }
            await destroy;
          } else if (stage.status === "rejected") {
            throw stage.error;
          }
          return finishLocalDatabaseCleanupUnderExclusiveLock(current);
        },
        undefined,
        { foregroundAware: true },
      );
      if (!destroyOperation.acquired) {
        reportAndStop(
          destroyOperation.reason === "timeout"
            ? "Exclusive cleanup ownership could not be acquired within 30 seconds of foreground time"
            : "Exclusive cleanup ownership could not be acquired safely",
          "WorshipSync kept the cleanup barrier closed because another tab is using the database. Reload after its database work settles.",
        );
        return false;
      }
      if (!destroyOperation.value) {
        return reportAndStop("The prior cleanup token changed before database destruction");
      }
      setLocalDatabaseCleanupVersion((version) => version + 1);
      clearScopedCleanupFailure();
      recordStartupDiagnostic("content", "local-database.cleanup.completed", {
        databaseName,
        reason: cleanupReason,
      });
      return true;
    },
    [
      getCouchSession,
      noteStartupActivity,
      registerDatabaseLifecycle,
      reportPendingDatabaseCleanup,
      setReplicationPhase,
    ],
  );

  useEffect(() => {
    let cancelled = false;
    const setupDb = async () => {
      const sessionAtStart = databaseSessionKey;
      const lifetimeAtStart = contentDatabaseLifetimeRef.current;
      const isCurrentSession = () =>
        !cancelled &&
        databaseSessionRef.current === sessionAtStart &&
        contentDatabaseLifetimeRef.current === lifetimeAtStart;
      const setupStartedAt = performance.now();
      let acquiredLease: LocalDatabaseUseLease | null = null;
      let lifecycle: ManagedLocalDatabaseLifecycle | null = null;
      if (
        contentStorageRecoveryRef.current?.sessionKey === sessionAtStart &&
        contentStorageRecoveryRef.current.attempts >= LOCAL_STORAGE_RECOVERY_MAX_ATTEMPTS
      ) {
        return;
      }
      recordStartupDiagnostic("content", "database-setup.started");
      noteStartupActivity(sessionAtStart, true);
      try {
        const dbName = isGuestSession
          ? GUEST_DATABASE_NAME
          : `worship-sync-${activeDatabaseKey}`;

        if (isGuestSession) {
          setDbProgress(null);
          try {
            await new PouchDB(GUEST_DATABASE_NAME).destroy();
          } catch (error) {
            // Ignore "missing database" and continue with a fresh setup.
          }

          const localDb = new PouchDB(dbName);
          lifecycle = registerDatabaseLifecycle({
            kind: "content",
            databaseName: dbName,
            ownerKey: databaseOwnerKey,
            sessionKey: sessionAtStart,
            generation: lifetimeAtStart,
            phase: "opening",
            database: localDb,
            remoteDatabase: undefined,
            contentOwner: {
              scopeId: JSON.stringify([
                churchId || "",
                contentAccountId,
                broadcastDatabaseKey,
                localDb.name,
              ]),
              databaseKey: broadcastDatabaseKey.toLowerCase(),
              churchId: churchId || "",
              accountId: contentAccountId,
            },
            lease: null,
            cleanup: null,
            replicationHandles: new Set(),
            revisionWrites: null,
            cancelAcceptedWork: null,
            initialReplication: null,
            liveSyncTimer: null,
            cleanupPromise: null,
          });
          recordLocalDatabaseOpen("content", localDb);
          await seedOfflineGuestDatabase(localDb);
          if (!isCurrentSession()) {
            await localDb.close().catch(() => undefined);
            forgetDatabaseLifecycle(lifecycle);
            lifecycle = null;
            return;
          }
          noteStartupActivity(sessionAtStart, true);
          dbSessionRef.current = sessionAtStart;
          setDbProgress(100);
          contentDbRef.current = localDb;
          setDb(localDb);
          setIsDbSetup(true);
          lifecycle.phase = "active";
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

        if (!(await completePendingDatabaseCleanup(
          dbName,
          sessionAtStart,
          "content",
          lifetimeAtStart,
        ))) return;
        if (!isCurrentSession()) return;
        acquiredLease = await acquireLocalDatabaseUseLease(dbName);
        if (!isCurrentSession()) {
          acquiredLease.release();
          return;
        }
        if (getPendingLocalDatabaseCleanup(dbName)) {
          acquiredLease.release();
          acquiredLease = null;
          reportPendingDatabaseCleanup(
            sessionAtStart,
            dbName,
            "A new security cleanup barrier appeared while opening the database",
          );
          return;
        }
        lifecycle = registerDatabaseLifecycle({
          kind: "content",
          databaseName: dbName,
          ownerKey: databaseOwnerKey,
          sessionKey: sessionAtStart,
          generation: lifetimeAtStart,
          phase: "opening",
          database: undefined,
          remoteDatabase: undefined,
          contentOwner: {
            scopeId: JSON.stringify([
              churchId || "",
              contentAccountId,
              activeDatabaseKey,
              dbName,
            ]),
            databaseKey: activeDatabaseKey.toLowerCase(),
            churchId: churchId || "",
            accountId: contentAccountId,
          },
          lease: acquiredLease,
          cleanup: null,
          replicationHandles: new Set(),
          revisionWrites: null,
          cancelAcceptedWork: null,
          initialReplication: null,
          liveSyncTimer: null,
          cleanupPromise: null,
        });
        acquiredLease = null;

        // Wrap PouchDB initialization in try-catch to handle IndexedDB errors
        let localDb: PouchDB.Database;
        try {
          localDb = new PouchDB(dbName);
          lifecycle.database = localDb;
          recordLocalDatabaseOpen("content", localDb);
        } catch (dbError: any) {
          console.error("Error creating local PouchDB:", dbError);
          // If IndexedDB fails, try to handle it gracefully
          if (
            dbError.name === "IndexedDBError" ||
            dbError.message?.includes("IndexedDB")
          ) {
            console.error(
              "IndexedDB error detected. This may be due to browser storage issues.",
            );
            // Try to clear and retry once
            try {
              // Wait a bit and retry
              await new Promise((resolve) => setTimeout(resolve, 1000));
              if (!isCurrentSession()) {
                forgetDatabaseLifecycle(lifecycle);
                lifecycle = null;
                return;
              }
              localDb = new PouchDB(dbName);
              lifecycle.database = localDb;
              recordLocalDatabaseOpen("content", localDb);
            } catch (retryError) {
              console.error(
                "Failed to create PouchDB after retry:",
                retryError,
              );
              if (isCurrentSession()) {
                setStartupFailure(sessionAtStart, {
                  kind: "local-storage",
                  message:
                    "WorshipSync couldn't open the local database. Check that browser storage is available, then reload WorshipSync.",
                  diagnostic: sanitizeStartupDiagnostic(retryError),
                });
              }
              throw retryError;
            }
          } else {
            throw dbError;
          }
        }

        if (!isCurrentSession() || getPendingLocalDatabaseCleanup(dbName)) {
          await localDb.close().catch(() => undefined);
          forgetDatabaseLifecycle(lifecycle);
          lifecycle = null;
          if (getPendingLocalDatabaseCleanup(dbName)) {
            reportPendingDatabaseCleanup(
              sessionAtStart,
              dbName,
              "The database became unavailable before it could be adopted",
            );
          }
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
        lifecycle.phase = "active";
        recordStartupDiagnostic("content", "database-setup.ready", {
          durationMs: Math.round(performance.now() - setupStartedAt),
        });
        noteStartupActivity(sessionAtStart, true);
      } catch (error) {
        acquiredLease?.release();
        if (lifecycle) {
          if (lifecycle.database && error instanceof LocalDatabaseOwnershipError) {
            lifecycle.phase = "cleanup-pending";
          } else {
            forgetDatabaseLifecycle(lifecycle);
          }
        }
        if (!isCurrentSession()) return;
        console.error("Error in setupDb:", error);
        recordStartupDiagnostic("content", "database-setup.failed", {
          durationMs: Math.round(performance.now() - setupStartedAt),
        });
        setStartupFailure(sessionAtStart, {
          kind: "local-storage",
          message:
            "WorshipSync couldn't prepare the local workspace. Check that browser storage is available, then reload WorshipSync.",
          diagnostic: sanitizeStartupDiagnostic(error),
        });
      }
    };
    if (shouldInitializeContentDatabase && !isDbSetup) void setupDb();
    return () => {
      cancelled = true;
    };
  }, [
    shouldInitializeContentDatabase,
    databaseSessionKey,
    churchId,
    activeDatabaseKey,
    completePendingDatabaseCleanup,
    broadcastDatabaseKey,
    contentAccountId,
    isGuestSession,
    isDbSetup,
    localDatabaseCleanupVersion,
    noteStartupActivity,
    reportPendingDatabaseCleanup,
    setStartupFailure,
    registerDatabaseLifecycle,
    forgetDatabaseLifecycle,
    databaseOwnerKey,
  ]);

  const initialRemoteDatabaseRef = useRef<PouchDB.Database | null>(null);
  const contentDatabaseSessionRef = useRef<ReturnType<
    typeof beginContentDatabaseSession
  > | null>(null);
  const isDatabaseCleanupBlocked = db ? isLocalDatabaseBlocked(db.name) : false;
  const canCreateBootstrapDocuments = useCallback(() => {
    if (
      (!isAuthenticatedSession && !isGuestSession) ||
      !shouldInitializeContentDatabase
    )
      return false;
    if (
      !db ||
      initialContentFinalizationBlockedSession === databaseSessionKey ||
      isDatabaseCleanupBlocked ||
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
    initialContentFinalizationBlockedSession,
    isDatabaseCleanupBlocked,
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
    !isLocalDatabaseBlocked(db.name) &&
    db.name === currentLocalDatabaseName &&
    dbSessionRef.current === databaseSessionKey,
  );
  const savedContentAvailable = localDatabaseReady && isItemCacheHydrated;
  const startupStage: ControllerStartupInfo["stage"] = (() => {
    if (!shouldInitializeControllerData) return "idle";
    if (activeStartupMetadata.failure) return "failed";
    if (bootstrapReady) return "completed";
    if (activeReplicationPhase === "recovering-local-storage") {
      return "recovering-local-storage";
    }
    if (
      activeReplicationPhase === "waiting-for-database-ownership" ||
      activeReplicationPhase === "verifying-original-session" ||
      activeReplicationPhase === "recovering-saved-changes" ||
      activeReplicationPhase === "finalizing-recovery" ||
      activeReplicationPhase === "completing-database-cleanup"
    ) {
      return activeReplicationPhase;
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
    if (activeReplicationPhase === "processing") {
      return "processing-content-locally";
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
          message:
            "WorshipSync couldn't verify the local database. Check that browser storage is available, then reload WorshipSync.",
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
    let recoveryInProgress = false;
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
      const lifetimeAtStart = contentDatabaseLifetimeRef.current;
    const isCurrentSession = () =>
      (!cancelled || recoveryInProgress) &&
      databaseSessionRef.current === sessionAtStart &&
        contentDatabaseLifetimeRef.current === lifetimeAtStart;
    const isActivePull = () => pullActive && isCurrentSession();
    const localDb = db;
    const localLifecycle = [...managedDatabaseLifecyclesRef.current.values()]
      .find((lifecycle) => lifecycle.kind === "content" &&
        lifecycle.database === localDb && lifecycle.sessionKey === databaseSessionKey);
    const contentDatabaseSession = contentDatabaseSessionRef.current;
    if (!contentDatabaseSession) return;
    const blockLocalDatabaseAccessForSession = () => {
      contentStorageRecoveryRef.current = {
        sessionKey: databaseSessionKey,
        attempts: LOCAL_STORAGE_RECOVERY_MAX_ATTEMPTS,
      };
      if (contentDbRef.current === localDb) contentDbRef.current = undefined;
      if (globalDb === localDb) {
        globalDb = undefined;
        setActiveContentDatabase(null);
      }
      if (localLifecycle) localLifecycle.phase = "recovery-pending";
      setDb(undefined);
      setDbProgress(null);
      setIsDbSetup(false);
      setItemCacheHydratedFor(null);
      dispatch(resetItemCache());
      dispatch({ type: "RESET_INITIALIZATION" });
    };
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
          remoteDb = new PouchDB(remoteUrl, {
            fetch: async (url, options: any) => {
              const opts = options ?? {};
              opts.credentials = "include";
              const startedAt = performance.now();
              try {
                return await fetch(url, opts);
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
          if (localLifecycle) localLifecycle.remoteDatabase = remoteDb;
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
        const retiredWriter = retiredInitialContentRevisionWritesRef.current;
        if (retiredWriter?.hasInFlightWrite) {
          recordStartupDiagnostic("content", "local-write-retirement.waiting");
          const previousWriteSettled = await waitForRevisionWritesIdle(
            retiredWriter,
            LOCAL_DATABASE_WRITE_STALL_TIMEOUT_MS,
          );
          if (!isActivePull()) return;
          if (!previousWriteSettled) {
            const message =
              "A local database write from an earlier sync is still pending. WorshipSync stopped sync to protect your saved data. Return to the app and reload to resume from the last completed checkpoint.";
            pullActive = false;
            recordStartupDiagnostic("content", "local-write-retirement.pending");
            setConnectionStatus({
              status: "failed",
              retryCount: 0,
              failureReason: "replication",
              message,
            });
            setStartupFailure(sessionAtStart, {
              kind: "local-storage",
              message,
              diagnostic: "An earlier local database write did not settle while the app was foregrounded",
            });
            void remoteDb.close();
            return;
          }
          recordStartupDiagnostic("content", "local-write-retirement.settled");
        }
        if (retiredInitialContentRevisionWritesRef.current === retiredWriter) {
          retiredInitialContentRevisionWritesRef.current = null;
        }
        initialContentReplicationActivityRef.current?.release();
        const activePullActivity = trackContentReplication(localDb.name);
        pullActivity = activePullActivity;
        initialContentReplicationActivityRef.current = activePullActivity;
        setReplicationPhase(sessionAtStart, "preparing");
        noteStartupActivity(sessionAtStart, true);
        const progressForThisReplication = createReplicationProgressTracker();
        let lastObservedPendingChangeRows: number | null = null;
        const replicationOptions = REPLICATION_OPTIONS.content;
        localStorageWriteFailureRef.current = null;
        const replicationAttempt = {};
        let localStorageRecoveryStarted = false;
        let localStorageRecovery: Promise<void> | null = null;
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
            onTransactionStart: (
              _documentCount,
              bounded,
              transaction: RevisionWriteTransactionLifecycle,
            ) => {
              if (!isActivePull()) return;
              if (bounded) setReplicationPhase(sessionAtStart, "processing");
              noteStartupActivity(sessionAtStart);
              void waitForRevisionTransaction(
                transaction,
                LOCAL_DATABASE_WRITE_STALL_TIMEOUT_MS,
              ).then((stalled) => {
                if (!stalled || !isActivePull()) return;
                pullActive = false;
                blockLocalDatabaseAccessForSession();
                recordStartupDiagnostic("content", "local-write-stall.foreground-timeout", {
                  timeoutMs: LOCAL_DATABASE_WRITE_STALL_TIMEOUT_MS,
                  bounded,
                });
                const message =
                  "A local database write is still pending, so WorshipSync stopped synchronization to protect your saved data. Reload to resume from the last completed checkpoint.";
                setConnectionStatus({
                  status: "failed",
                  retryCount: 0,
                  failureReason: "replication",
                  message,
                });
                setStartupFailure(sessionAtStart, {
                  kind: "local-storage",
                  message,
                  diagnostic: "A local database write remained pending for two minutes of foreground time",
                });
                void cancelInitialContentReplication().catch((cancelError) => {
                  recordStartupDiagnostic("content", "local-write-stall.cancel-failed", {
                    error: sanitizeStartupDiagnostic(cancelError),
                  });
                });
              });
            },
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
            onWriteFailure: (error) => {
              const failureClass = classifyLocalIndexedDbFailure(error);
              if (failureClass && isActivePull()) {
                localStorageWriteFailureRef.current = {
                  attempt: replicationAttempt,
                  failureClass,
                };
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
              if (outcome === "complete") {
                setReplicationPhase(sessionAtStart, "synchronizing");
                noteStartupActivity(sessionAtStart, true);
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
        if (localLifecycle) localLifecycle.revisionWrites = revisionWrites;
        initialContentCheckpointSettlementRef.current =
          settlePendingCheckpointTokens;
        collectFetchTimings = true;

        const initialReplication = remoteDb.replicate.to(localDb, {
          retry: true,
          ...replicationOptions,
          selector: { _id: { $ne: "media" } },
        });
        if (localLifecycle) {
          localLifecycle.initialReplication = initialReplication;
          localLifecycle.replicationHandles.add(initialReplication);
        }
        if (localLifecycle) {
          localLifecycle.cancelAcceptedWork = async () => {
            if (initialContentCheckpointSettlementRef.current === settlePendingCheckpointTokens) {
              initialContentCheckpointSettlementRef.current = null;
            }
            settlePendingCheckpointTokens("cancelled");
            const writer = localLifecycle.revisionWrites;
            writer?.cancel();
            writer?.restore();
            if (initialContentRevisionWritesRef.current === writer) {
              initialContentRevisionWritesRef.current = null;
            }
            if (retiredInitialContentRevisionWritesRef.current === writer) {
              retiredInitialContentRevisionWritesRef.current = null;
            }
            if (replicateRef.current === initialReplication) replicateRef.current = null;
            await initialReplication.cancel();
          };
        }
        const finishStorageRecoveryFailure = (
          message: string,
          diagnostic: string,
          failureClass: LocalIndexedDbFailureClass,
        ) => {
          if (!isCurrentSession() || db !== localDb) return;
          recoveryInProgress = false;
          blockLocalDatabaseAccessForSession();
          recordStartupDiagnostic("content", "local-storage.recovery.failed", {
            failureClass,
            diagnostic,
          });
          setConnectionStatus({
            status: "failed",
            retryCount: contentStorageRecoveryRef.current?.attempts ?? 0,
            failureReason: "replication",
            message,
          });
          setStartupFailure(sessionAtStart, {
            kind: "local-storage",
            message,
            diagnostic,
          });
        };
        const recoverLocalStorageFailure = (
          failureClass: LocalIndexedDbFailureClass,
        ) => {
          if (localStorageRecoveryStarted) return localStorageRecovery;
          localStorageRecoveryStarted = true;
          recoveryInProgress = true;
          localStorageRecovery = (async () => {
            pullActive = false;
            pullFailed = true;
            initialPullDiagnosticRun?.finish("error");
            settlePendingCheckpointTokens("failure");
            if (
              initialContentCheckpointSettlementRef.current ===
              settlePendingCheckpointTokens
            ) {
              initialContentCheckpointSettlementRef.current = null;
            }
            if (localStorageWriteFailureRef.current?.attempt === replicationAttempt) {
              localStorageWriteFailureRef.current = null;
            }

            const previous = contentStorageRecoveryRef.current;
            const recoveryAttempts = previous?.sessionKey === sessionAtStart
              ? previous.attempts
              : 0;
            if (recoveryAttempts >= LOCAL_STORAGE_RECOVERY_MAX_ATTEMPTS) {
              const message =
                "WorshipSync couldn't recover local database writes after another storage error. Your local data was left in place. Reload WorshipSync to try again. If this continues, contact support.";
              void cancelInitialContentReplication();
              finishStorageRecoveryFailure(
                message,
                `Automatic recovery was already used for this database session (${failureClass})`,
                failureClass,
              );
              return;
            }

            contentStorageRecoveryRef.current = {
              sessionKey: sessionAtStart,
              attempts: recoveryAttempts + 1,
            };
            recordStartupDiagnostic("content", "local-storage.recovery.started", {
              attempt: recoveryAttempts + 1,
              failureClass,
              backoffMs: LOCAL_STORAGE_RECOVERY_BACKOFF_MS,
            });
            setReplicationPhase(sessionAtStart, "recovering-local-storage");
            setConnectionStatus({ status: "retrying", retryCount: recoveryAttempts + 1 });
            noteStartupActivity(sessionAtStart, true);

            try {
              const cancellation = cancelInitialContentReplication();
              const cancellationStage = await waitForOperationStage(
                cancellation,
                LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
              );
              if (cancellationStage.status === "timed-out") {
                const message =
                  "WorshipSync stopped automatic local storage recovery because the retired replication did not stop in time. Your local data was left in place. Reload WorshipSync before trying again.";
                finishStorageRecoveryFailure(
                  message,
                  "The previous replication cancellation did not settle within 30 seconds",
                  failureClass,
                );
                await cancellation.catch(() => undefined);
                return;
              }
              if (cancellationStage.status === "rejected") {
                finishStorageRecoveryFailure(
                  "WorshipSync couldn't stop the failed replication safely. Your local data was left in place. Reload WorshipSync before trying again.",
                  sanitizeStartupDiagnostic(cancellationStage.error),
                  failureClass,
                );
                return;
              }
              if (!isCurrentSession() || db !== localDb) return;

              if (remoteDbRef.current === remoteDb) remoteDbRef.current = null;
              if (globalRemoteContentDb === remoteDb) globalRemoteContentDb = undefined;
              const remoteClose = remoteDb.close();
              const remoteCloseStage = await waitForOperationStage(
                remoteClose,
                LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
              );
              if (remoteCloseStage.status === "timed-out") {
                finishStorageRecoveryFailure(
                  "WorshipSync couldn't close the retired sync handle in time. Your local data was left in place. Reload WorshipSync before trying again.",
                  "The remote replication handle did not close within 30 seconds",
                  failureClass,
                );
                await remoteClose.catch(() => undefined);
                return;
              }
              if (remoteCloseStage.status === "rejected") {
                finishStorageRecoveryFailure(
                  "WorshipSync couldn't close the retired sync handle. Your local data was left in place. Reload WorshipSync before trying again.",
                  sanitizeStartupDiagnostic(remoteCloseStage.error),
                  failureClass,
                );
                return;
              }
              if (localLifecycle?.remoteDatabase === remoteDb) {
                localLifecycle.remoteDatabase = undefined;
              }

              const writerSettled = await waitForRevisionWritesIdle(
                revisionWrites,
                LOCAL_DATABASE_WRITE_STALL_TIMEOUT_MS,
              );
              if (!isCurrentSession() || db !== localDb) return;
              if (!writerSettled) {
                finishStorageRecoveryFailure(
                  "A local database write is still pending, so WorshipSync stopped automatic recovery to protect your saved data. Return to the app and reload to resume from the last completed checkpoint.",
                  "The affected local database write has not settled",
                  failureClass,
                );
                return;
              }

              // Retire consumer-facing access before closing the concrete handle.
              blockLocalDatabaseAccessForSession();
              const close = localDb.close();
              const closeStage = await waitForOperationStage(
                close,
                LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
              );
              if (closeStage.status === "timed-out") {
                finishStorageRecoveryFailure(
                  "WorshipSync couldn't close the affected local database in time. Your local data was left in place. Reload WorshipSync to try again.",
                  "The local database close did not settle within 30 seconds",
                  failureClass,
                );
                await close.catch(() => undefined);
                return;
              }
              if (closeStage.status === "rejected") {
                finishStorageRecoveryFailure(
                  "WorshipSync couldn't close the affected local database. Your local data was left in place. Reload WorshipSync to try again.",
                  sanitizeStartupDiagnostic(closeStage.error),
                  failureClass,
                );
                return;
              }
              if (!isCurrentSession() || db !== localDb) return;

              await new Promise<void>((resolve) =>
                setTimeout(resolve, LOCAL_STORAGE_RECOVERY_BACKOFF_MS),
              );
              if (!isCurrentSession() || db !== localDb) return;

              const reopenedDb = new PouchDB(localDb.name);
              const verification = reopenedDb.info();
              const verificationStage = await waitForOperationStage(
                verification,
                LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
              );
              if (verificationStage.status === "timed-out") {
                finishStorageRecoveryFailure(
                  "WorshipSync couldn't verify the reopened local database in time. Your local data was left in place. Reload WorshipSync to try again.",
                  "The replacement database verification did not settle within 30 seconds",
                  failureClass,
                );
                void verification
                  .then(() => reopenedDb.close())
                  .catch(() => reopenedDb.close())
                  .catch(() => undefined);
                return;
              }
              if (verificationStage.status === "rejected") {
                void reopenedDb.close().catch(() => undefined);
                finishStorageRecoveryFailure(
                  "WorshipSync couldn't verify the reopened local database. Your local data was left in place. Reload WorshipSync to try again.",
                  sanitizeStartupDiagnostic(verificationStage.error),
                  failureClass,
                );
                return;
              }
              if (
                !isCurrentSession() ||
                db !== localDb ||
                getPendingLocalDatabaseCleanup(localDb.name)
              ) {
                void reopenedDb.close().catch(() => undefined);
                return;
              }

              recordLocalDatabaseOpen("content", reopenedDb);
              if (localLifecycle) {
                localLifecycle.database = reopenedDb;
                localLifecycle.phase = "active";
              }
              setGlobalContentDatabase(reopenedDb, {
                databaseKey: activeDatabaseKey,
                churchId: churchId || "",
                accountId: contentAccountId,
              });
              setDb(reopenedDb);
              setIsDbSetup(true);
              setDbProgress(null);
              recoveryInProgress = false;
              setStartupMetadata((current) =>
                current.sessionKey === sessionAtStart
                  ? { ...current, failure: null }
                  : current,
              );
              recordStartupDiagnostic("content", "local-storage.recovery.completed", {
                attempt: recoveryAttempts + 1,
                failureClass,
              });
              noteStartupActivity(sessionAtStart, true);
            } catch (recoveryError) {
              if (!isCurrentSession()) return;
              finishStorageRecoveryFailure(
                "WorshipSync couldn't reopen the local database after a storage error. Your local data was left in place. Reload WorshipSync to try again. If this continues, contact support.",
                sanitizeStartupDiagnostic(recoveryError),
                failureClass,
              );
            }
          })();
          return localStorageRecovery;
        };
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
            const failureClass =
              classifyLocalIndexedDbFailure(error) ??
              (localStorageWriteFailureRef.current?.attempt === replicationAttempt
                ? localStorageWriteFailureRef.current.failureClass
                : null);
            if (failureClass) {
              void recoverLocalStorageFailure(failureClass);
              return;
            }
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
            if (!isCurrentSession()) return;
            pullFailed = true;
            console.error(
              "Replication error:",
              sanitizeStartupDiagnostic(error),
            );
            const localStorageFailure =
              localStorageWriteFailureRef.current?.attempt === replicationAttempt
                ? localStorageWriteFailureRef.current.failureClass
                : classifyLocalIndexedDbFailure(error);
            if (localStorageWriteFailureRef.current?.attempt === replicationAttempt) {
              localStorageWriteFailureRef.current = null;
            }
            if (localStorageFailure) {
              void recoverLocalStorageFailure(localStorageFailure);
              return;
            }
            initialPullDiagnosticRun?.finish("error");
            settlePendingCheckpointTokens("failure");
            if (initialContentRevisionWritesRef.current === revisionWrites) {
              revisionWrites.cancel();
              revisionWrites.restore();
              initialContentRevisionWritesRef.current = null;
            }
            if (error.status === 401 || error.status === 403) {
              await recoverInitialReplicationSession();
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
                const reportFinalizationFailure = (
                  operation: string,
                  detail: string,
                ) => {
                  pullActive = false;
                  const message =
                    "WorshipSync couldn't finish verifying local startup. Your saved local content remains available, and default setup is paused until verification succeeds. Reload WorshipSync to try again.";
                  recordStartupDiagnostic("content", "startup.finalization.failed", {
                    operation,
                    detail,
                  });
                  setConnectionStatus({
                    status: "failed",
                    retryCount: 0,
                    failureReason: "replication",
                    message,
                  });
                  setStartupFailure(sessionAtStart, {
                    kind: "local-storage",
                    message,
                    diagnostic: `${operation}: ${detail}`,
                    savedContentAvailable: true,
                  });
                  setInitialContentFinalizationBlockedSession(sessionAtStart);
                };
                const checkpointWrite = recordVerifiedInitialContentReplication(
                  localDb,
                  remoteSourceDbName,
                );
                const checkpointStage = await waitForOperationStage(
                  checkpointWrite,
                  LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
                );
                if (!isActivePull()) return;
                if (checkpointStage.status === "timed-out") {
                  reportFinalizationFailure(
                    "verified-checkpoint",
                    "The local checkpoint write did not settle within 30 seconds",
                  );
                  return;
                }
                if (checkpointStage.status === "rejected") {
                  reportFinalizationFailure(
                    "verified-checkpoint",
                    sanitizeStartupDiagnostic(checkpointStage.error),
                  );
                  return;
                }
                if (startupDiagnosticMode === "replication-only") {
                  recordStartupDiagnostic(
                    "content",
                    "item-cache.hydration-skipped",
                  );
                } else {
                  const cacheDrainStartedAt = performance.now();
                  const cacheDrain = flushItemCacheChanges(localDb);
                  const cacheDrainStage = await waitForOperationStage(
                    cacheDrain,
                    LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
                  );
                  if (!isActivePull()) return;
                  if (cacheDrainStage.status === "timed-out") {
                    reportFinalizationFailure(
                      "item-cache-drain",
                      "The item-cache drain did not settle within 30 seconds",
                    );
                    return;
                  }
                  if (cacheDrainStage.status === "rejected") {
                    reportFinalizationFailure(
                      "item-cache-drain",
                      sanitizeStartupDiagnostic(cacheDrainStage.error),
                    );
                    return;
                  }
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
                setInitialContentFinalizationBlockedSession((current) =>
                  current === sessionAtStart ? null : current,
                );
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
                    syncDb(localDb, remoteDb, activeDatabaseKey, localLifecycle ?? undefined);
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
      initialPullDiagnosticRun?.finish("cancelled");
      void cancelInitialContentReplication();
      initialContentReplicationActivityRef.current?.release();
      initialContentReplicationActivityRef.current = null;
    };
  }, [
    shouldInitializeContentDatabase,
    db,
    hasCouchSession,
    isAuthenticatedSession,
    canStartContentPull,
    isSequentialStartup,
    databaseSessionKey,
    activeDatabaseKey,
    churchId,
    contentAccountId,
    broadcastDatabaseKey,
    isGuestSession,
    initialPullRestartVersion,
    syncDb,
    getCouchSession,
    noteStartupActivity,
    setStartupFailure,
    setReplicationPhase,
    dispatch,
    startupDiagnosticMode,
    cancelInitialContentReplication,
  ]);

  useEffect(() => {
    let cancelled = false;
    let biblePullDiagnosticRun: StartupReplicationRun | null = null;
    const sessionAtStart = databaseSessionKey;
    const lifetimeAtStart = bibleDatabaseLifetimeRef.current;
    const isCurrentSession = () =>
      !cancelled &&
      databaseSessionRef.current === sessionAtStart &&
      bibleDatabaseLifetimeRef.current === lifetimeAtStart;
    const setupBibleDb = async () => {
      const setupStartedAt = performance.now();
      let acquiredLease: LocalDatabaseUseLease | null = null;
      let lifecycle: ManagedLocalDatabaseLifecycle | null = null;
      recordStartupDiagnostic("bible", "database-setup.started");
      try {
        if (isGuestSession) {
          try {
            await new PouchDB("worship-sync-bibles-guest").destroy();
          } catch {
            // Ignore missing local guest Bible DB.
          }
          if (!isCurrentSession()) return;
          const localDb = new PouchDB("worship-sync-bibles-guest");
          lifecycle = registerDatabaseLifecycle({
            kind: "bible",
            databaseName: localDb.name,
            ownerKey: databaseOwnerKey,
            sessionKey: sessionAtStart,
            generation: lifetimeAtStart,
            phase: "opening",
            database: localDb,
            remoteDatabase: undefined,
            lease: null,
            cleanup: null,
            replicationHandles: new Set(),
            revisionWrites: null,
            cancelAcceptedWork: null,
            initialReplication: null,
            liveSyncTimer: null,
            cleanupPromise: null,
          });
          openingBibleDbRef.current = localDb;
          recordLocalDatabaseOpen("bible", localDb);
          setBibleDbProgress(100);
          setBibleDb(localDb);
          setIsBibleDbSetup(true);
          globalBibleDb = localDb;
          bibleDbRef.current = localDb;
          lifecycle.phase = "active";
          recordStartupDiagnostic("bible", "database-setup.ready", {
            durationMs: Math.round(performance.now() - setupStartedAt),
          });
          return;
        }

        const dbName = "worship-sync-bibles";
        if (!(await completePendingDatabaseCleanup(
          dbName,
          sessionAtStart,
          "bible",
          lifetimeAtStart,
        ))) return;
        if (!isCurrentSession()) return;
        acquiredLease = await acquireLocalDatabaseUseLease(dbName);
        if (!isCurrentSession()) {
          acquiredLease.release();
          return;
        }
        if (getPendingLocalDatabaseCleanup(dbName)) {
          acquiredLease.release();
          acquiredLease = null;
          reportPendingDatabaseCleanup(
            sessionAtStart,
            dbName,
            "A new security cleanup barrier appeared while opening the database",
          );
          return;
        }
        lifecycle = registerDatabaseLifecycle({
          kind: "bible",
          databaseName: dbName,
          ownerKey: databaseOwnerKey,
          sessionKey: sessionAtStart,
          generation: lifetimeAtStart,
          phase: "opening",
          database: undefined,
          remoteDatabase: undefined,
          lease: acquiredLease,
          cleanup: null,
          replicationHandles: new Set(),
          revisionWrites: null,
          cancelAcceptedWork: null,
          initialReplication: null,
          liveSyncTimer: null,
          cleanupPromise: null,
        });
        acquiredLease = null;
        const localDb = new PouchDB(dbName);
        lifecycle.database = localDb;
        openingBibleDbRef.current = localDb;
        recordLocalDatabaseOpen("bible", localDb);
        const remoteUrl = `${import.meta.env.VITE_COUCHDB_HOST}/${dbName}`;
        const remoteDb = new PouchDB(remoteUrl, {
          fetch: (url, options: any) => {
            const opts = options ?? {};
            opts.credentials = "include";
            return fetch(url, opts);
          },
        });
        lifecycle.remoteDatabase = remoteDb;
        recordStartupDiagnostic("bible", "remote-client.created");
        if (!isCurrentSession() || getPendingLocalDatabaseCleanup(dbName)) {
          await localDb.close().catch(() => undefined);
          await remoteDb.close().catch(() => undefined);
          if (openingBibleDbRef.current === localDb) openingBibleDbRef.current = undefined;
          forgetDatabaseLifecycle(lifecycle);
          lifecycle = null;
          if (getPendingLocalDatabaseCleanup(dbName)) {
            reportPendingDatabaseCleanup(
              sessionAtStart,
              dbName,
              "The database became unavailable before it could be adopted",
            );
          }
          return;
        }

        bibleSyncRef.current?.cancel();
        bibleReplicateRef.current?.cancel();
        const progressForThisReplication = createReplicationProgressTracker();
        let pullFailed = false;
        let authRecovery: Promise<void> | null = null;
        const recoverBibleSession = () => {
          if (authRecovery) return authRecovery;
          authRecovery = (async () => {
            let lastFailureKind: NonNullable<
              CouchSessionResult["failureKind"]
            > = "authentication";
            let lastFailureDiagnostic: string | undefined;
            for (
              let retryCount = 1;
              retryCount <= MAX_REPLICATION_AUTH_RETRIES;
              retryCount += 1
            ) {
              if (!isCurrentSession()) return;
              biblePullDiagnosticRun?.recordRetry();
              recordStartupDiagnostic("bible", "session-recovery.attempt", {
                attempt: retryCount,
              });
              const sessionResult = await getCouchSession(() => false);
              if (!isCurrentSession()) return;
              if (sessionResult.success) {
                setHasCouchSession(true);
                setBiblePullRestartVersion((current) => current + 1);
                return;
              }
              lastFailureKind =
                sessionResult.failureKind ?? "server-connection";
              lastFailureDiagnostic = sessionResult.diagnostic;
              if (retryCount < MAX_REPLICATION_AUTH_RETRIES) {
                await backoff(retryCount, 5000, 30000);
              }
            }
            if (!isCurrentSession()) return;
            const message =
              lastFailureKind === "authentication"
                ? "WorshipSync couldn't verify its database session for Bible sync after automatic retries. Reload WorshipSync to try again. If this continues, contact support."
                : "WorshipSync couldn't reconnect to the server for Bible sync. Check your connection, then reload WorshipSync.";
            setBibleStartupFailure(sessionAtStart, {
              kind: lastFailureKind,
              message,
              diagnostic:
                lastFailureDiagnostic ??
                (lastFailureKind === "authentication"
                  ? "The server rejected the renewed session"
                  : "Server connection attempts were exhausted"),
            });
          })().finally(() => {
            authRecovery = null;
          });
          return authRecovery;
        };

        const replicationOptions = REPLICATION_OPTIONS.bible;
        const bibleLifecycle = lifecycle;
        if (!bibleLifecycle) return;
        biblePullDiagnosticRun = beginStartupReplication("bible", {
          batchSize: replicationOptions.batch_size,
          batchesLimit: replicationOptions.batches_limit,
        });
        const bibleReplication = remoteDb.replicate
          .to(localDb, { retry: true, ...replicationOptions })
          .on("change", (info) => {
            if (!isCurrentSession()) return;
            const change = info as { pending?: unknown; docs?: unknown[] };
            biblePullDiagnosticRun?.recordBatch(change.docs?.length ?? 0);
            const progress = progressForThisReplication(change.pending);
            if (progress === null) return;
            setBibleDbProgress((current) =>
              isCurrentSession() && current !== progress ? progress : current,
            );
          })
          .on("active", () => {
            recordStartupDiagnostic("bible", "replication.active");
          })
          .on("paused", (error?: unknown) => {
            if (!isCurrentSession()) return;
            if (error) {
              const status = (error as { status?: number })?.status;
              biblePullDiagnosticRun?.recordRetry(status);
              if (status === 401 || status === 403) {
                void recoverBibleSession();
              }
            }
          })
          .on("error", async (error: any) => {
            biblePullDiagnosticRun?.finish("error");
            if (!isCurrentSession()) return;
            pullFailed = true;
            console.error(
              "Bible replication error:",
              sanitizeStartupDiagnostic(error),
            );
            if (error.status === 401 || error.status === 403) {
              await recoverBibleSession();
              return;
            }
            setBibleStartupFailure(sessionAtStart, {
              kind: "replication",
              message:
                "Bible synchronization couldn't finish. Check your connection, then reload WorshipSync to try again.",
              diagnostic: sanitizeStartupDiagnostic(error),
            });
          })
          .on(
            "complete",
            (result: { status?: string; ok?: boolean; errors?: unknown[] }) => {
              biblePullDiagnosticRun?.finish(
                result?.status === "cancelled" ? "cancelled" : "complete",
              );
              if (!isCurrentSession() || pullFailed) return;
              if (
                result?.status === "cancelled" ||
                result?.ok === false ||
                result?.errors?.length
              ) {
                setBibleStartupFailure(sessionAtStart, {
                  kind: "replication",
                  message:
                    "Bible synchronization ended before it was complete. Check your connection, then reload WorshipSync to try again.",
                  diagnostic: sanitizeStartupDiagnostic(
                    result?.errors?.[0] ?? result,
                  ),
                });
                return;
              }
              setBibleDbProgress(100);
              setBibleDb(localDb);
              setIsBibleDbSetup(true);
              bibleDbRef.current = localDb;
              if (openingBibleDbRef.current === localDb) openingBibleDbRef.current = undefined;
              bibleLifecycle.phase = "active";
              globalBibleDb = localDb;
              recordStartupDiagnostic("bible", "database-setup.ready", {
                durationMs: Math.round(performance.now() - setupStartedAt),
              });
              if (isAuthenticatedSession) {
                bibleSyncDb(localDb, remoteDb, bibleLifecycle);
              }
            },
          );
        bibleReplicateRef.current = bibleReplication;
        bibleLifecycle.replicationHandles.add(bibleReplication);
      } catch (error) {
        acquiredLease?.release();
        if (lifecycle?.database) lifecycle.phase = "recovery-pending";
        else if (lifecycle) forgetDatabaseLifecycle(lifecycle);
        if (!isCurrentSession()) return;
        console.error(
          "Error preparing Bible database:",
          sanitizeStartupDiagnostic(error),
        );
        setBibleStartupFailure(sessionAtStart, {
          kind: "local-storage",
          message:
            "WorshipSync couldn't prepare the local Bible database. Check that browser storage is available, then reload WorshipSync.",
          diagnostic: sanitizeStartupDiagnostic(error),
        });
      }
    };

    if (
      shouldInitializeBibleDatabase &&
      !isBibleDbSetup &&
      (!shouldInitializeContentDatabase || isDbSetup) &&
      canStartBiblePull &&
      hasCouchSession
    ) {
      setupBibleDb();
    }
    return () => {
      cancelled = true;
      biblePullDiagnosticRun?.finish("cancelled");
      bibleReplicateRef.current?.cancel();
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
    completePendingDatabaseCleanup,
    startupDiagnosticMode,
    isAuthenticatedSession,
    isGuestSession,
    databaseSessionKey,
    localDatabaseCleanupVersion,
    biblePullRestartVersion,
    reportPendingDatabaseCleanup,
    setBibleStartupFailure,
    registerDatabaseLifecycle,
    forgetDatabaseLifecycle,
    databaseOwnerKey,
  ]);

  const retireDatabaseLifecycle = useCallback((
    lifecycle: ManagedLocalDatabaseLifecycle,
    intent: DatabaseRetirementIntent,
    updateReact = true,
  ): Promise<boolean> => {
    if (lifecycle.phase === "released") return Promise.resolve(true);
    if (lifecycle.cleanupPromise) return lifecycle.cleanupPromise;

    const database = lifecycle.database;
    const wasExposed = lifecycle.phase === "active" || lifecycle.phase === "opening" ||
      lifecycle.phase === "recovery-pending";
    lifecycle.phase = "retiring";
    const reason = intent.kind === "security-cleanup"
      ? intent.reason
      : "session-change";
    if (wasExposed) {
      if (lifecycle.kind === "content") {
        if (databaseSessionRef.current === lifecycle.sessionKey) {
          contentDatabaseLifetimeRef.current += 1;
        }
        syncGenerationRef.current += 1;
      } else {
        if (databaseSessionRef.current === lifecycle.sessionKey) {
          bibleDatabaseLifetimeRef.current += 1;
        }
      }
    }

    if (lifecycle.recovery) {
      const recovery = lifecycle.recovery;
      recovery.retired = true;
      recovery.abortController.abort();
      recovery.resolveOutcome(false);
      lifecycle.replicationHandles.forEach((handle) => {
        try {
          handle.cancel?.();
        } catch {
          // The recovery operation remains protected until it settles.
        }
      });
      const operation = (async () => {
        try {
          const recoveryOperation = recovery.operation;
          if (recoveryOperation) {
            const stage = await waitForOperationStage(
              recoveryOperation,
              LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
            );
            if (stage.status === "timed-out" && databaseSessionRef.current === lifecycle.sessionKey) {
              reportPendingDatabaseCleanup(
                lifecycle.sessionKey,
                lifecycle.databaseName,
                "Retired recovery is still waiting for accepted PouchDB work to settle",
                lifecycle.cleanup,
                "WorshipSync kept the local database closed while recovery settles. Reload after the database operation completes.",
              );
            }
            await recoveryOperation.catch(() => false);
          }
          releaseDatabaseLifecycleLease(lifecycle);
          let currentCleanup: PendingLocalDatabaseCleanup | null = null;
          try {
            currentCleanup = getPendingLocalDatabaseCleanup(lifecycle.databaseName);
          } catch {
            // A malformed barrier must remain fail-closed.
          }
          if (!currentCleanup) {
            lifecycle.phase = "released";
            managedDatabaseLifecyclesRef.current.delete(lifecycle.id);
          } else if (intent.kind === "provider-unmount") {
            lifecycle.phase = "released";
            managedDatabaseLifecyclesRef.current.delete(lifecycle.id);
          } else {
            lifecycle.phase = "cleanup-pending";
          }
          return true;
        } finally {
          if (lifecycle.phase !== "released") lifecycle.cleanupPromise = null;
        }
      })();
      lifecycle.cleanupPromise = operation;
      return operation;
    }

    if (lifecycle.liveSyncTimer) {
      clearTimeout(lifecycle.liveSyncTimer);
      lifecycle.liveSyncTimer = null;
    }

    const isContentConsumerHandle = Boolean(database &&
      (contentDbRef.current === database || globalDb === database));
    const isBibleConsumerHandle = Boolean(database &&
      (bibleDbRef.current === database || globalBibleDb === database));

    if (database && lifecycle.kind === "content") {
      cancelSongV2CleanupMaintenance(database);
      if (contentDbRef.current === database) contentDbRef.current = undefined;
      if (globalDb === database) {
        globalDb = undefined;
        setActiveContentDatabase(null);
      }
      if (globalRemoteContentDb === lifecycle.remoteDatabase) globalRemoteContentDb = undefined;
      if (remoteDbRef.current === lifecycle.remoteDatabase) remoteDbRef.current = null;
      if (isContentConsumerHandle) {
        dbSessionRef.current = null;
        if (updateReact) {
          setDb(undefined);
          setDbProgress(null);
          setItemCacheHydratedFor(null);
          dispatch(resetItemCache());
          dispatch({ type: "RESET_INITIALIZATION" });
          setIsDbSetup(false);
          setReplicationPhaseState({
            sessionKey: databaseSessionRef.current,
            phase: "waiting",
          });
        }
        if (contentLiveSyncDiagnosticRunRef.current) {
          contentLiveSyncDiagnosticRunRef.current.finish("cancelled");
          contentLiveSyncDiagnosticRunRef.current = null;
        }
        contentSyncActivityRef.current?.release();
        contentSyncActivityRef.current = null;
        initialContentReplicationActivityRef.current?.release();
        initialContentReplicationActivityRef.current = null;
        manualContentPullActivityRef.current?.release();
        manualContentPullActivityRef.current = null;
      }
    }

    if (database && lifecycle.kind === "bible") {
      if (openingBibleDbRef.current === database) openingBibleDbRef.current = undefined;
      if (bibleDbRef.current === database) bibleDbRef.current = undefined;
      if (globalBibleDb === database) globalBibleDb = undefined;
      if (isBibleConsumerHandle && updateReact) {
        setBibleDb(undefined);
        setBibleDbProgress(null);
        setIsBibleDbSetup(false);
      }
    }

    const handles = new Set(lifecycle.replicationHandles);
    if (lifecycle.kind === "content" && isContentConsumerHandle) {
      if (syncRef.current) handles.add(syncRef.current);
      if (replicateRef.current) handles.add(replicateRef.current);
      if (manualContentPullRef.current) handles.add(manualContentPullRef.current);
    }
    if (lifecycle.kind === "bible" && (isBibleConsumerHandle ||
        openingBibleDbRef.current === database)) {
      if (bibleSyncRef.current) handles.add(bibleSyncRef.current);
      if (bibleReplicateRef.current) handles.add(bibleReplicateRef.current);
    }

    const cancelHandle = (handle: { cancel?: () => unknown }) =>
      Promise.resolve().then(() => handle.cancel?.()).then(() => undefined);
    const cancellationTasks: Promise<unknown>[] = [...handles]
      .filter((handle) => handle !== lifecycle.initialReplication)
      .map(cancelHandle);
    if (lifecycle.cancelAcceptedWork) cancellationTasks.push(lifecycle.cancelAcceptedWork());
    if (lifecycle.kind === "content") {
      if (syncRef.current && handles.has(syncRef.current)) syncRef.current = null;
      if (replicateRef.current && handles.has(replicateRef.current)) replicateRef.current = null;
      if (manualContentPullRef.current && handles.has(manualContentPullRef.current)) {
        manualContentPullRef.current = null;
      }
    } else {
      if (bibleSyncRef.current && handles.has(bibleSyncRef.current)) bibleSyncRef.current = null;
      if (bibleReplicateRef.current && handles.has(bibleReplicateRef.current)) bibleReplicateRef.current = null;
    }

    const privateDatabase = lifecycle.databaseName !== GUEST_DATABASE_NAME &&
      lifecycle.databaseName !== "worship-sync-bibles-guest";
    const operation = (async () => {
      try {
        let cleanup = lifecycle.cleanup;
        if (privateDatabase && !cleanup && intent.kind === "security-cleanup") {
          cleanup = await beginLocalDatabaseCleanup(
            lifecycle.databaseName,
            reason,
            lifecycle.ownerKey,
          );
          lifecycle.cleanup = cleanup;
        }

        const cancellation = Promise.all(cancellationTasks);
        const cancellationStage = await waitForOperationStage(
          cancellation,
          LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
        );
        if (cancellationStage.status === "timed-out") {
          recordStartupDiagnostic("content", "local-database.cleanup.cancel-pending", {
            databaseName: lifecycle.databaseName,
            lifecycle: lifecycle.id,
          });
          const sessionForDatabase =
            lifecycle.databaseName === `worship-sync-${activeDatabaseKeyRef.current}` ||
            lifecycle.databaseName === "worship-sync-bibles"
              ? databaseSessionRef.current
              : lifecycle.sessionKey;
          reportPendingDatabaseCleanup(
            sessionForDatabase,
            lifecycle.databaseName,
            "Database cancellation is still pending; cleanup remains protected until it settles",
          );
          await cancellation;
        } else if (cancellationStage.status === "rejected") {
          throw cancellationStage.error;
        }

        const retiredWriter = lifecycle.revisionWrites ??
          (database && contentDbRef.current === database
            ? initialContentRevisionWritesRef.current
            : null);
        if (retiredWriter) {
          const writerSettled = await waitForRevisionWritesIdle(
            retiredWriter,
            LOCAL_DATABASE_WRITE_STALL_TIMEOUT_MS,
          );
          if (!writerSettled) {
            recordStartupDiagnostic("content", "local-write-retirement.teardown-pending", {
              databaseName: lifecycle.databaseName,
              lifecycle: lifecycle.id,
            });
            const sessionForDatabase =
              lifecycle.databaseName === `worship-sync-${activeDatabaseKeyRef.current}` ||
              lifecycle.databaseName === "worship-sync-bibles"
                ? databaseSessionRef.current
                : lifecycle.sessionKey;
            reportPendingDatabaseCleanup(
              sessionForDatabase,
              lifecycle.databaseName,
              "An accepted local write is still pending; the database remains protected until it settles",
            );
            await retiredWriter.whenIdle();
          }
        }

        if (lifecycle.remoteDatabase) {
          const remote = lifecycle.remoteDatabase;
          const remoteClose = Promise.resolve().then(() => remote.close());
          const remoteCloseStage = await waitForOperationStage(
            remoteClose,
            LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
          );
          if (remoteCloseStage.status === "rejected") throw remoteCloseStage.error;
          if (remoteCloseStage.status === "timed-out") await remoteClose;
          if (lifecycle.remoteDatabase === remote) lifecycle.remoteDatabase = undefined;
        }

        if (lifecycle.kind === "content" && database) {
          if (!lifecycle.contentOwner) {
            throw new Error("The content database lifecycle has no captured save owner.");
          }
          const flush = flushContentDatabaseBeforeTeardown(lifecycle.contentOwner, database);
          const flushStage = await waitForOperationStage(
            flush,
            LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
          );
          if (flushStage.status === "rejected") throw flushStage.error;
          if (flushStage.status === "timed-out") await flush;
        }

        if (privateDatabase && !cleanup && intent.kind === "provider-unmount") {
          if (database) {
            const close = Promise.resolve().then(() => database.close());
            const closeStage = await waitForOperationStage(
              close,
              LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
            );
            if (closeStage.status === "rejected") throw closeStage.error;
            if (closeStage.status === "timed-out") await close;
            if (lifecycle.database === database) lifecycle.database = undefined;
          }
          releaseDatabaseLifecycleLease(lifecycle);
          lifecycle.phase = "released";
          managedDatabaseLifecyclesRef.current.delete(lifecycle.id);
          recordStartupDiagnostic("content", "local-database.provider-unmounted", {
            databaseName: lifecycle.databaseName,
            lifecycle: lifecycle.id,
          });
          return true;
        }

        if (privateDatabase && !cleanup) {
          lifecycle.phase = "cleanup-pending";
          return false;
        }
        if (privateDatabase && cleanup && !(await markLocalDatabaseCleanupReady(cleanup))) {
          lifecycle.phase = "cleanup-pending";
          return false;
        }

        lifecycle.phase = privateDatabase ? "cleanup-pending" : "retiring";
        releaseDatabaseLifecycleLease(lifecycle);

        if (privateDatabase && cleanup) {
          const result = await withExclusiveLocalDatabaseLock(
            lifecycle.databaseName,
            LOCAL_DATABASE_WRITE_STALL_TIMEOUT_MS,
            async () => {
              const current = getPendingLocalDatabaseCleanup(lifecycle.databaseName);
              if (!current) return true;
              if (current.token !== cleanup!.token || current.status !== "ready-to-destroy") {
                return false;
              }
              const destroy = (lifecycle.database ?? new PouchDB(lifecycle.databaseName)).destroy();
              const stage = await waitForOperationStage(
                destroy,
                LOCAL_DATABASE_RECOVERY_STAGE_TIMEOUT_MS,
              );
              if (stage.status === "rejected") throw stage.error;
              if (stage.status === "timed-out") await destroy;
              // Remove this token while still holding the exclusive lock. A
              // queued successor then observes that destruction already
              // completed instead of destroying a newly opened database.
              return finishLocalDatabaseCleanupUnderExclusiveLock(cleanup!);
            },
          );
          if (!result.acquired || !result.value) {
            const sessionForDatabase =
              lifecycle.databaseName === `worship-sync-${activeDatabaseKeyRef.current}` ||
              lifecycle.databaseName === "worship-sync-bibles"
                ? databaseSessionRef.current
                : lifecycle.sessionKey;
            reportPendingDatabaseCleanup(
              sessionForDatabase,
              lifecycle.databaseName,
              result.acquired
                ? "Cleanup changed while this lifecycle was finishing"
                : result.reason === "unsupported"
                  ? "This browser can't coordinate safe cross-tab database cleanup"
                  : "Another tab still owns the local database",
            );
            return false;
          }
          if (!result.value) {
            const current = getPendingLocalDatabaseCleanup(lifecycle.databaseName);
            if (current) {
              reportPendingDatabaseCleanup(
                databaseSessionRef.current,
                lifecycle.databaseName,
                "A newer cleanup record replaced this lifecycle before it could finish",
              );
              return false;
            }
          }
        } else if (database) {
          await database.destroy();
        }

        if (lifecycle.kind === "content" && initialContentRevisionWritesRef.current === lifecycle.revisionWrites) {
          initialContentRevisionWritesRef.current = null;
        }
        lifecycle.phase = "released";
        managedDatabaseLifecyclesRef.current.delete(lifecycle.id);
        if (updateReact && databaseSessionRef.current === lifecycle.sessionKey) {
          setLocalDatabaseCleanupVersion((version) => version + 1);
        }
        recordStartupDiagnostic("content", "local-database.cleanup.completed", {
          databaseName: lifecycle.databaseName,
          reason,
          lifecycle: lifecycle.id,
        });
        return true;
      } catch (error) {
        lifecycle.phase = "cleanup-pending";
        recordStartupDiagnostic("content", "local-database.cleanup.failed", {
          databaseName: lifecycle.databaseName,
          lifecycle: lifecycle.id,
          error: sanitizeStartupDiagnostic(error),
        });
        const sessionForDatabase =
          lifecycle.databaseName === `worship-sync-${activeDatabaseKeyRef.current}` ||
          lifecycle.databaseName === "worship-sync-bibles"
            ? databaseSessionRef.current
            : lifecycle.sessionKey;
        reportPendingDatabaseCleanup(
          sessionForDatabase,
          lifecycle.databaseName,
          sanitizeStartupDiagnostic(error),
        );
        return false;
      } finally {
        if (lifecycle.phase !== "released") lifecycle.cleanupPromise = null;
      }
    })();
    lifecycle.cleanupPromise = operation;
    return operation;
  }, [
    dispatch,
    releaseDatabaseLifecycleLease,
    reportPendingDatabaseCleanup,
  ]);

  const tearDownLocalDatabases = useCallback(() => {
    const ownerSessionAtTeardown = prevLocalDbIdentityRef.current ?? databaseSessionKey;
    const cleanupReason = cleanupReasonRef.current;
    cleanupReasonRef.current = "session-change";
    const lifecycles = [...managedDatabaseLifecyclesRef.current.values()].filter(
      (lifecycle) => lifecycle.sessionKey === ownerSessionAtTeardown &&
        lifecycle.phase !== "released",
    );

    return Promise.all(lifecycles.map((lifecycle) =>
      retireDatabaseLifecycle(lifecycle, { kind: "security-cleanup", reason: cleanupReason }),
    )).then((results) => results.every(Boolean));
  }, [databaseSessionKey, retireDatabaseLifecycle]);

  useEffect(
    () => subscribeToLocalDatabaseCleanup((cleanup, databaseName, error) => {
      setLocalDatabaseCleanupVersion((version) => version + 1);
      if (!cleanup && !error) return;
      const affected = [...managedDatabaseLifecyclesRef.current.values()].filter(
        (lifecycle) => lifecycle.databaseName === databaseName &&
          lifecycle.phase !== "released",
      );
      affected.forEach((lifecycle) => {
        if (cleanup) lifecycle.cleanup = cleanup;
        void retireDatabaseLifecycle(
          lifecycle,
          { kind: "security-cleanup", reason: cleanup?.reason ?? "session-change" },
        );
      });
      if (error && affected.length === 0 &&
          (databaseName === `worship-sync-${activeDatabaseKeyRef.current}` ||
            databaseName === "worship-sync-bibles")) {
        reportPendingDatabaseCleanup(
          databaseSessionRef.current,
          databaseName,
          sanitizeStartupDiagnostic(error),
        );
      }
    }),
    [retireDatabaseLifecycle, reportPendingDatabaseCleanup],
  );
  useLayoutEffect(() => {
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
      (prev !== null && localDbIdentity !== null && prev !== localDbIdentity) ||
      (prev !== null && localDbIdentity === null);

    if (needsTeardown) {
      // A previous identity may still have an IndexedDB verification promise
      // in flight. Its eventual completion cannot be allowed to keep the new
      // session behind the old provider-level "setup complete" flag.
      setDb(undefined);
      setIsDbSetup(false);
      setDbProgress(null);
      try {
        const previousParts = JSON.parse(prev ?? "null") as unknown[] | null;
        const nextParts = JSON.parse(localDbIdentity ?? "null") as unknown[] | null;
        const sameAccountScope = Boolean(
          previousParts &&
            nextParts &&
            JSON.stringify(previousParts.slice(0, 6)) ===
              JSON.stringify(nextParts.slice(0, 6)),
        );
        cleanupReasonRef.current = sameAccountScope
          ? "permission-change"
          : "session-change";
      } catch {
        cleanupReasonRef.current = "session-change";
      }
      void tearDownLocalDatabases();
    }

    prevLocalDbIdentityRef.current = localDbIdentity;
  }, [localDbIdentity, tearDownLocalDatabases]);

  const _logout = useCallback(async () => {
    cleanupReasonRef.current = "logout";
    setLoginState?.("loading");
    // The security barrier and local access retirement happen synchronously
    // before the first storage wait. Authentication termination must not wait
    // for a stalled IndexedDB transaction or physical database deletion.
    void tearDownLocalDatabases();
    await logout?.();
  }, [logout, setLoginState, tearDownLocalDatabases]);

  const _login = useCallback(
    async ({ email, password }: { email: string; password: string }) => {
      await login?.({ method: "password", email, password });
    },
    [login],
  );

  const scheduleProviderUnmountRetirement = useCallback((
    mountGeneration: number,
    lifecyclesByOwner: Map<number, ManagedLocalDatabaseLifecycle>,
  ) => {
    // Strict Mode replays effect cleanup/setup in the same turn. Let the new
    // setup claim this generation before retiring real provider-owned work.
    queueMicrotask(() => {
      if (providerMountGenerationRef.current !== mountGeneration) return;
      const lifecycles = [...lifecyclesByOwner.values()];
      lifecycles.forEach((lifecycle) => {
        void retireDatabaseLifecycle(
          lifecycle,
          { kind: "provider-unmount" },
          false,
        );
      });
    });
  }, [retireDatabaseLifecycle]);

  useEffect(() => {
    const lifecyclesByOwner = managedDatabaseLifecyclesRef.current;
    const mountGeneration = ++providerMountGenerationRef.current;
    return () => scheduleProviderUnmountRetirement(mountGeneration, lifecyclesByOwner);
  }, [scheduleProviderUnmountRetirement]);

  const databaseCleanupBlocked = db ? isLocalDatabaseBlocked(db.name) : false;
  const bibleDatabaseCleanupBlocked = bibleDb
    ? isLocalDatabaseBlocked(bibleDb.name)
    : false;
  const value = useMemo(
    () => ({
      db:
        dbSessionRef.current === databaseSessionKey &&
        db &&
        !databaseCleanupBlocked
          ? db
          : undefined,
      savedContentAvailable,
      bootstrapReady,
      canCreateBootstrapDocuments,
      cloud,
      updater: updater.current,
      isGuestSession,
      bibleDb:
        bibleDb && !bibleDatabaseCleanupBlocked
          ? bibleDb
          : undefined,
      bibleDbProgress: currentBibleDbProgress,
      bibleStartupFailure: activeBibleStartupFailure,
      logout: _logout,
      isMobile,
      setIsMobile,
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
      databaseCleanupBlocked,
      savedContentAvailable,
      bibleDatabaseCleanupBlocked,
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
