export type PendingLocalDatabaseCleanup = {
  token: string;
  databaseName: string;
  reason: "session-change" | "logout" | "permission-change";
  ownerKey: string;
  status: "pending" | "ready-to-destroy";
  startedAt: number;
};

export type LocalDatabaseUseLease = {
  crossTabSafe: boolean;
  release: () => void;
};

const CLEANUP_KEY_PREFIX = "worship-sync:local-db-cleanup:v1:";
const LOCK_KEY_PREFIX = "worship-sync:local-db-owner:v1:";

const cleanupKey = (databaseName: string) =>
  `${CLEANUP_KEY_PREFIX}${encodeURIComponent(databaseName)}`;
const lockKey = (databaseName: string) =>
  `${LOCK_KEY_PREFIX}${encodeURIComponent(databaseName)}`;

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

export const getPendingLocalDatabaseCleanup = (
  databaseName: string,
): PendingLocalDatabaseCleanup | null => {
  const raw = localStorage.getItem(cleanupKey(databaseName));
  if (!raw) return null;
  const parsed: unknown = JSON.parse(raw);
  if (
    !parsed ||
    typeof parsed !== "object" ||
    (parsed as PendingLocalDatabaseCleanup).databaseName !== databaseName ||
    typeof (parsed as PendingLocalDatabaseCleanup).token !== "string"
  ) {
    throw new Error("The local database cleanup record is invalid.");
  }
  return parsed as PendingLocalDatabaseCleanup;
};

export const beginLocalDatabaseCleanup = (
  databaseName: string,
  reason: PendingLocalDatabaseCleanup["reason"],
  ownerKey: string,
): PendingLocalDatabaseCleanup => {
  const existing = getPendingLocalDatabaseCleanup(databaseName);
  if (existing) return existing;
  const record: PendingLocalDatabaseCleanup = {
    token: createCleanupToken(),
    databaseName,
    reason,
    ownerKey,
    status: "pending",
    startedAt: Date.now(),
  };
  localStorage.setItem(cleanupKey(databaseName), JSON.stringify(record));
  return record;
};

export const markLocalDatabaseCleanupReady = (
  cleanup: PendingLocalDatabaseCleanup,
) => {
  const current = getPendingLocalDatabaseCleanup(cleanup.databaseName);
  if (current?.token !== cleanup.token) return false;
  localStorage.setItem(
    cleanupKey(cleanup.databaseName),
    JSON.stringify({ ...current, status: "ready-to-destroy" }),
  );
  return true;
};

export const finishLocalDatabaseCleanup = (
  cleanup: PendingLocalDatabaseCleanup,
) => {
  const current = getPendingLocalDatabaseCleanup(cleanup.databaseName);
  if (current?.token !== cleanup.token) return false;
  localStorage.removeItem(cleanupKey(cleanup.databaseName));
  return true;
};

export const subscribeToLocalDatabaseCleanup = (
  listener: (cleanup: PendingLocalDatabaseCleanup | null, databaseName: string) => void,
) => {
  const onStorage = (event: StorageEvent) => {
    if (!event.key?.startsWith(CLEANUP_KEY_PREFIX)) return;
    const encodedName = event.key.slice(CLEANUP_KEY_PREFIX.length);
    let databaseName: string;
    try {
      databaseName = decodeURIComponent(encodedName);
      listener(getPendingLocalDatabaseCleanup(databaseName), databaseName);
    } catch {
      // A malformed record is handled fail-closed by the next database open.
      try {
        listener(null, decodeURIComponent(encodedName));
      } catch {
        // The key itself was malformed, so there is no safe database name to report.
      }
    }
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
};

/** Hold a shared browser lock for the lifetime of an adopted local database. */
export const acquireLocalDatabaseUseLease = async (
  databaseName: string,
): Promise<LocalDatabaseUseLease> => {
  const locks = getLockManager();
  if (!locks) return { crossTabSafe: false, release: () => undefined };

  let signalAcquired!: () => void;
  let releaseLock!: () => void;
  let didAcquire = false;
  const acquired = new Promise<void>((resolve) => { signalAcquired = resolve; });
  const hold = new Promise<void>((resolve) => { releaseLock = resolve; });
  const lockRequest = locks.request(
    lockKey(databaseName),
    { mode: "shared" },
    async () => {
      didAcquire = true;
      signalAcquired();
      await hold;
    },
  );
  void lockRequest.catch(() => {
    if (!didAcquire) signalAcquired();
  });
  await acquired;
  if (!didAcquire) {
    await lockRequest;
    throw new Error("Could not acquire local database ownership.");
  }

  let released = false;
  return {
    crossTabSafe: true,
    release: () => {
      if (released) return;
      released = true;
      releaseLock();
      void lockRequest.catch(() => undefined);
    },
  };
};

export type ExclusiveDatabaseLockResult<T> =
  | { acquired: true; value: T }
  | { acquired: false; reason: "unsupported" | "timeout" };

/** Run cleanup only after every authorized tab releases its shared database lease. */
export const withExclusiveLocalDatabaseLock = async <T>(
  databaseName: string,
  timeoutMs: number,
  operation: () => Promise<T>,
): Promise<ExclusiveDatabaseLockResult<T>> => {
  const locks = getLockManager();
  if (!locks) return { acquired: false, reason: "unsupported" };

  const abortController = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    abortController.abort();
  }, timeoutMs);
  try {
    const value = await locks.request(
      lockKey(databaseName),
      { mode: "exclusive", signal: abortController.signal },
      operation,
    );
    return { acquired: true, value };
  } catch (error) {
    if (timedOut || abortController.signal.aborted) {
      return { acquired: false, reason: "timeout" };
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
};
