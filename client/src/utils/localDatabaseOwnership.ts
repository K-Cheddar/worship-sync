export type PendingLocalDatabaseCleanup = {
  token: string;
  databaseName: string;
  reason: "session-change" | "logout" | "permission-change";
  ownerKey: string;
  status: "pending" | "ready-to-destroy";
  startedAt: number;
};

export class LocalDatabaseOwnershipError extends Error {
  constructor(
    message: string,
    readonly reason: "unsupported" | "timeout" | "cleanup-pending" | "storage",
  ) {
    super(message);
    this.name = "LocalDatabaseOwnershipError";
  }
}

export type LocalDatabaseUseLease = {
  crossTabSafe: true;
  release: () => void;
};

const CLEANUP_KEY_PREFIX = "worship-sync:local-db-cleanup:v1:";
const LOCK_KEY_PREFIX = "worship-sync:local-db-owner:v1:";
const COORDINATION_LOCK_KEY_PREFIX = "worship-sync:local-db-coordination:v1:";
const COORDINATION_TIMEOUT_MS = 5_000;
const USE_LEASE_ACQUISITION_TIMEOUT_MS = 10_000;

const localBlocks = new Map<string, string>();

/** Reset runtime-only blocks between isolated unit tests; application code must not call this. */
export const resetLocalDatabaseOwnershipBlocksForTests = () => localBlocks.clear();

const cleanupKey = (databaseName: string) =>
  `${CLEANUP_KEY_PREFIX}${encodeURIComponent(databaseName)}`;
const lockKey = (databaseName: string) =>
  `${LOCK_KEY_PREFIX}${encodeURIComponent(databaseName)}`;
const coordinationLockKey = (databaseName: string) =>
  `${COORDINATION_LOCK_KEY_PREFIX}${encodeURIComponent(databaseName)}`;

const createCleanupToken = () => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
};

const getLockManager = (): LockManager | null =>
  typeof navigator !== "undefined" && "locks" in navigator
    ? navigator.locks
    : null;

const ownershipError = (databaseName: string, message: string, reason: LocalDatabaseOwnershipError["reason"]) => {
  const error = new LocalDatabaseOwnershipError(message, reason);
  localBlocks.set(databaseName, message);
  return error;
};

const parseCleanupRecord = (
  raw: string | null,
  databaseName: string,
): PendingLocalDatabaseCleanup | null => {
  if (!raw) return null;
  const parsed: unknown = JSON.parse(raw);
  if (
    !parsed ||
    typeof parsed !== "object" ||
    (parsed as PendingLocalDatabaseCleanup).databaseName !== databaseName ||
    typeof (parsed as PendingLocalDatabaseCleanup).token !== "string" ||
    !["pending", "ready-to-destroy"].includes(
      String((parsed as PendingLocalDatabaseCleanup).status),
    ) ||
    !["session-change", "logout", "permission-change"].includes(
      String((parsed as PendingLocalDatabaseCleanup).reason),
    ) ||
    typeof (parsed as PendingLocalDatabaseCleanup).ownerKey !== "string"
  ) {
    throw new Error("The local database cleanup record is invalid.");
  }
  return parsed as PendingLocalDatabaseCleanup;
};

const readStoredCleanupRecord = (databaseName: string) => {
  try {
    return parseCleanupRecord(localStorage.getItem(cleanupKey(databaseName)), databaseName);
  } catch (error) {
    throw ownershipError(
      databaseName,
      "WorshipSync couldn't read the local database cleanup record. Keep this database closed and contact support before switching accounts.",
      "storage",
    );
  }
};

const readCleanupRecord = (databaseName: string) => {
  const blocked = localBlocks.get(databaseName);
  if (blocked) {
    throw new LocalDatabaseOwnershipError(blocked, "storage");
  }
  return readStoredCleanupRecord(databaseName);
};

/** Read the durable per-database barrier; malformed or unreadable state fails closed. */
export const getPendingLocalDatabaseCleanup = (
  databaseName: string,
): PendingLocalDatabaseCleanup | null => readCleanupRecord(databaseName);

/**
 * Lock ordering: admission acquires the short coordination lock before a
 * shared database lock. Cleanup never upgrades a shared lease to exclusive.
 * Cleanup may remove its token while holding the exclusive database lock only
 * after destruction completes. That removal must not acquire the coordination
 * lock: an opener that checked the barrier just before removal can hold
 * coordination while queued for a shared lock, and cleanup must be able to
 * release exclusive ownership without waiting on coordination.
 */
const withCoordinationLock = async <T>(
  databaseName: string,
  operation: () => Promise<T> | T,
): Promise<T> => {
  const locks = getLockManager();
  if (!locks) {
    throw new LocalDatabaseOwnershipError(
      "This browser can't coordinate local database access safely. Use a supported browser or contact support before continuing.",
      "unsupported",
    );
  }

  const abortController = new AbortController();
  let acquired = false;
  let timedOut = false;
  const timeout = setTimeout(() => {
    if (acquired) return;
    timedOut = true;
    abortController.abort();
  }, COORDINATION_TIMEOUT_MS);
  try {
    return await locks.request(
      coordinationLockKey(databaseName),
      { mode: "exclusive", signal: abortController.signal },
      async (lock) => {
        if (!lock || abortController.signal.aborted) {
          throw new LocalDatabaseOwnershipError(
            "WorshipSync couldn't acquire the local database coordination lock. Reload and try again.",
            "timeout",
          );
        }
        acquired = true;
        clearTimeout(timeout);
        return operation();
      },
    );
  } catch (error) {
    if (timedOut || abortController.signal.aborted) {
      throw new LocalDatabaseOwnershipError(
        "WorshipSync couldn't coordinate local database access within five seconds. Keep this database closed and retry.",
        "timeout",
      );
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
};

const acquireSharedDatabaseLock = async (databaseName: string) => {
  const locks = getLockManager();
  if (!locks) {
    throw new LocalDatabaseOwnershipError(
      "This browser can't coordinate local database access safely. Use a supported browser or contact support before continuing.",
      "unsupported",
    );
  }

  const abortController = new AbortController();
  let acquired = false;
  let timedOut = false;
  let releaseLock!: () => void;
  const hold = new Promise<void>((resolve) => { releaseLock = resolve; });
  let resolveAcquired!: () => void;
  let rejectAcquired!: (error: unknown) => void;
  const acquiredPromise = new Promise<void>((resolve, reject) => {
    resolveAcquired = resolve;
    rejectAcquired = reject;
  });
  const timeout = setTimeout(() => {
    if (acquired) return;
    timedOut = true;
    abortController.abort();
    rejectAcquired(new LocalDatabaseOwnershipError(
      "WorshipSync couldn't open this local database because another tab still owns it. Return to that tab or wait for it to finish, then retry.",
      "timeout",
    ));
  }, USE_LEASE_ACQUISITION_TIMEOUT_MS);
  const lockRequest = locks.request(
    lockKey(databaseName),
    { mode: "shared", signal: abortController.signal },
    async (lock) => {
      if (!lock || abortController.signal.aborted) {
        throw new LocalDatabaseOwnershipError(
          "WorshipSync couldn't acquire local database ownership.",
          "timeout",
        );
      }
      acquired = true;
      clearTimeout(timeout);
      resolveAcquired();
      await hold;
    },
  );
  void lockRequest.catch((error) => {
    if (!acquired && !timedOut) rejectAcquired(error);
  });

  try {
    await acquiredPromise;
  } catch (error) {
    clearTimeout(timeout);
    throw error;
  }

  let released = false;
  return {
    crossTabSafe: true as const,
    release: () => {
      if (released) return;
      released = true;
      releaseLock();
      void lockRequest.catch(() => undefined);
    },
  } satisfies LocalDatabaseUseLease;
};

/**
 * Create and persist a cleanup barrier atomically with startup admission.
 * Concurrent cleanup calls for one database reuse the same token. A failed
 * write permanently blocks this runtime from adopting that database.
 */
export const beginLocalDatabaseCleanup = async (
  databaseName: string,
  reason: PendingLocalDatabaseCleanup["reason"],
  ownerKey: string,
): Promise<PendingLocalDatabaseCleanup> => withCoordinationLock(databaseName, () => {
  const existing = readStoredCleanupRecord(databaseName);
  if (existing) return existing;
  const record: PendingLocalDatabaseCleanup = {
    token: createCleanupToken(),
    databaseName,
    reason,
    ownerKey,
    status: "pending",
    startedAt: Date.now(),
  };
  try {
    localStorage.setItem(cleanupKey(databaseName), JSON.stringify(record));
    const persisted = parseCleanupRecord(localStorage.getItem(cleanupKey(databaseName)), databaseName);
    if (persisted?.token !== record.token) throw new Error("The cleanup record couldn't be verified.");
    localBlocks.delete(databaseName);
  } catch (error) {
    throw ownershipError(
      databaseName,
      "WorshipSync couldn't secure local database cleanup. The database remains closed in this tab. Keep its data in place and contact support before switching accounts or reloading.",
      "storage",
    );
  }
  return record;
});

export const markLocalDatabaseCleanupReady = async (
  cleanup: PendingLocalDatabaseCleanup,
  isAuthorized: () => boolean = () => true,
) => withCoordinationLock(cleanup.databaseName, () => {
  if (!isAuthorized()) return false;
  const current = readStoredCleanupRecord(cleanup.databaseName);
  if (current?.token !== cleanup.token) return false;
  if (current.status === "ready-to-destroy") {
    localBlocks.delete(cleanup.databaseName);
    return true;
  }
  try {
    localStorage.setItem(
      cleanupKey(cleanup.databaseName),
      JSON.stringify({ ...current, status: "ready-to-destroy" }),
    );
    const persisted = parseCleanupRecord(localStorage.getItem(cleanupKey(cleanup.databaseName)), cleanup.databaseName);
    if (persisted?.token !== cleanup.token || persisted.status !== "ready-to-destroy") {
      throw new Error("The cleanup readiness update couldn't be verified.");
    }
    localBlocks.delete(cleanup.databaseName);
    return true;
  } catch {
    throw ownershipError(
      cleanup.databaseName,
      "WorshipSync couldn't confirm that local writes are safely settled. Keep the database closed and contact support before continuing.",
      "storage",
    );
  }
});

export const finishLocalDatabaseCleanup = async (
  cleanup: PendingLocalDatabaseCleanup,
) => withCoordinationLock(cleanup.databaseName, () => {
  const current = readStoredCleanupRecord(cleanup.databaseName);
  if (current?.token !== cleanup.token) return false;
  try {
    localStorage.removeItem(cleanupKey(cleanup.databaseName));
    if (localStorage.getItem(cleanupKey(cleanup.databaseName)) !== null) {
      throw new Error("The cleanup record couldn't be removed.");
    }
    localBlocks.delete(cleanup.databaseName);
    return true;
  } catch {
    throw ownershipError(
      cleanup.databaseName,
      "WorshipSync couldn't clear the completed cleanup record. Keep this database closed and contact support before continuing.",
      "storage",
    );
  }
});

/**
 * Finish a token while the caller holds the exclusive database lock, without
 * taking the coordination lock and creating a lock-order cycle with an opener
 * that already passed the durable barrier check.
 */
export const finishLocalDatabaseCleanupUnderExclusiveLock = (
  cleanup: PendingLocalDatabaseCleanup,
) => {
  const current = readStoredCleanupRecord(cleanup.databaseName);
  if (current?.token !== cleanup.token) return false;
  try {
    localStorage.removeItem(cleanupKey(cleanup.databaseName));
    if (localStorage.getItem(cleanupKey(cleanup.databaseName)) !== null) {
      throw new Error("The cleanup record couldn't be removed.");
    }
    localBlocks.delete(cleanup.databaseName);
    return true;
  } catch {
    throw ownershipError(
      cleanup.databaseName,
      "WorshipSync couldn't clear the completed cleanup record. Keep this database closed and contact support before continuing.",
      "storage",
    );
  }
};

export const subscribeToLocalDatabaseCleanup = (
  listener: (
    cleanup: PendingLocalDatabaseCleanup | null,
    databaseName: string,
    error?: unknown,
  ) => void,
) => {
  const onStorage = (event: StorageEvent) => {
    if (!event.key?.startsWith(CLEANUP_KEY_PREFIX)) return;
    const encodedName = event.key.slice(CLEANUP_KEY_PREFIX.length);
    try {
      const databaseName = decodeURIComponent(encodedName);
      listener(parseCleanupRecord(event.newValue, databaseName), databaseName);
    } catch (error) {
      try {
        listener(null, decodeURIComponent(encodedName), error);
      } catch {
        // The key itself was malformed, so there is no safe database name.
      }
    }
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
};

/** Acquire the short coordination lock before admitting a shared database lease. */
export const acquireLocalDatabaseUseLease = async (
  databaseName: string,
): Promise<LocalDatabaseUseLease> => withCoordinationLock(databaseName, async () => {
  const pending = readCleanupRecord(databaseName);
  if (pending) {
    throw new LocalDatabaseOwnershipError(
      "This local database is closed while earlier cleanup is unresolved. Return to the previous tab and let it finish, or contact support if that tab is gone.",
      "cleanup-pending",
    );
  }
  return acquireSharedDatabaseLock(databaseName);
});

export type ExclusiveDatabaseLockResult<T> =
  | { acquired: true; value: T }
  | { acquired: false; reason: "unsupported" | "timeout" | "cancelled" };

/** Run cleanup only after every authorized tab releases its shared database lease. */
export const withExclusiveLocalDatabaseLock = async <T>(
  databaseName: string,
  timeoutMs: number,
  operation: () => Promise<T>,
  signal?: AbortSignal,
  options: { foregroundAware?: boolean } = {},
): Promise<ExclusiveDatabaseLockResult<T>> => {
  const locks = getLockManager();
  if (!locks) return { acquired: false, reason: "unsupported" };
  if (signal?.aborted) return { acquired: false, reason: "cancelled" };

  const abortController = new AbortController();
  let acquired = false;
  let timedOut = false;
  let remainingMs = Math.max(0, timeoutMs);
  let foregroundStartedAt: number | null = null;
  let wallClockStartedAt: number | null = null;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const abortRequest = () => {
    if (!acquired) abortController.abort();
  };
  signal?.addEventListener("abort", abortRequest, { once: true });
  const stopAcquisitionTimer = (countElapsed = true) => {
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
  const startAcquisitionTimer = () => {
    if (acquired || foregroundStartedAt !== null) return;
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
        stopAcquisitionTimer(false);
        return;
      }
      if (options.foregroundAware && lateBy > 1_000) {
        stopAcquisitionTimer(false);
        remainingMs = timeoutMs;
        startAcquisitionTimer();
        return;
      }
      timedOut = true;
      abortController.abort();
    }, remainingMs);
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === "visible") startAcquisitionTimer();
    else stopAcquisitionTimer();
  };
  if (options.foregroundAware && typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  startAcquisitionTimer();
  try {
    const value = await locks.request(
      lockKey(databaseName),
      { mode: "exclusive", signal: abortController.signal },
      async (lock) => {
        if (!lock || abortController.signal.aborted) {
          throw new DOMException("Lock acquisition aborted", "AbortError");
        }
        acquired = true;
        stopAcquisitionTimer();
        return operation();
      },
    );
    return { acquired: true, value };
  } catch (error) {
    if (signal?.aborted) return { acquired: false, reason: "cancelled" };
    if (timedOut || abortController.signal.aborted) {
      return { acquired: false, reason: "timeout" };
    }
    throw error;
  } finally {
    stopAcquisitionTimer();
    if (options.foregroundAware && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    signal?.removeEventListener("abort", abortRequest);
  }
};
