import {
  acquireLocalDatabaseUseLease,
  beginLocalDatabaseCleanup,
  finishLocalDatabaseCleanup,
  getPendingLocalDatabaseCleanup,
  markLocalDatabaseCleanupReady,
  subscribeToLocalDatabaseCleanup,
  withExclusiveLocalDatabaseLock,
} from "./localDatabaseOwnership";

type LockRequest = {
  name: string;
  mode: "shared" | "exclusive";
  callback: (lock: Lock | null) => unknown;
  signal?: AbortSignal;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  removeAbort?: () => void;
};

class TestLockManager {
  private active = new Map<string, { mode: "shared" | "exclusive"; count: number }>();
  private queue: LockRequest[] = [];

  request = (name: string, options: LockOptions, callback: (lock: Lock | null) => unknown) =>
    new Promise((resolve, reject) => {
      const request: LockRequest = {
        name,
        mode: options.mode ?? "exclusive",
        callback,
        signal: options.signal,
        resolve,
        reject,
      };
      if (request.signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      if (request.signal) {
        const abort = () => {
          this.queue = this.queue.filter((queued) => queued !== request);
          reject(new DOMException("Aborted", "AbortError"));
        };
        request.signal.addEventListener("abort", abort, { once: true });
        request.removeAbort = () => request.signal?.removeEventListener("abort", abort);
      }
      this.queue.push(request);
      this.pump();
    });

  private pump() {
    for (let index = 0; index < this.queue.length;) {
      const request = this.queue[index];
      const active = this.active.get(request.name);
      const canGrant = !active || (
        active.mode === "shared" && request.mode === "shared" &&
        !this.queue.slice(0, index).some((earlier) => earlier.name === request.name && earlier.mode === "exclusive")
      );
      if (!canGrant) {
        index += 1;
        continue;
      }
      this.queue.splice(index, 1);
      request.removeAbort?.();
      if (active) active.count += 1;
      else this.active.set(request.name, { mode: request.mode, count: 1 });
      let callbackResult: unknown;
      try {
        callbackResult = request.callback(null);
      } catch (error) {
        callbackResult = Promise.reject(error);
      }
      Promise.resolve(callbackResult).then(request.resolve, request.reject).finally(() => {
        const granted = this.active.get(request.name);
        if (!granted) return;
        granted.count -= 1;
        if (granted.count === 0) this.active.delete(request.name);
        this.pump();
      });
      if (request.mode === "exclusive") return;
    }
  }
}

describe("local database ownership", () => {
  let previousLocksDescriptor: PropertyDescriptor | undefined;

  const setLockManager = (locks: LockManager | undefined) => {
    if (locks) {
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: locks,
      });
    } else {
      delete (navigator as unknown as Record<string, unknown>).locks;
    }
  };

  beforeEach(() => {
    localStorage.clear();
    previousLocksDescriptor = Object.getOwnPropertyDescriptor(navigator, "locks");
  });

  afterEach(() => {
    if (previousLocksDescriptor) {
      Object.defineProperty(navigator, "locks", previousLocksDescriptor);
    } else {
      delete (navigator as unknown as Record<string, unknown>).locks;
    }
    localStorage.clear();
    jest.useRealTimers();
  });

  it("persists a pending cleanup barrier until the exact token completes", () => {
    const cleanup = beginLocalDatabaseCleanup("worship-sync-church/one", "logout", "old-owner");

    expect(getPendingLocalDatabaseCleanup(cleanup.databaseName)).toEqual(cleanup);
    expect(markLocalDatabaseCleanupReady(cleanup)).toBe(true);
    expect(getPendingLocalDatabaseCleanup(cleanup.databaseName)).toMatchObject({
      token: cleanup.token,
      status: "ready-to-destroy",
    });
    expect(finishLocalDatabaseCleanup({ ...cleanup, token: "stale-token" })).toBe(false);
    expect(getPendingLocalDatabaseCleanup(cleanup.databaseName)).not.toBeNull();
    expect(finishLocalDatabaseCleanup(cleanup)).toBe(true);
    expect(getPendingLocalDatabaseCleanup(cleanup.databaseName)).toBeNull();
  });

  it("retains an existing barrier instead of replacing its cleanup owner or token", () => {
    const first = beginLocalDatabaseCleanup("worship-sync-church", "session-change", "owner-a");
    const second = beginLocalDatabaseCleanup("worship-sync-church", "permission-change", "owner-b");

    expect(second).toEqual(first);
    expect(getPendingLocalDatabaseCleanup(first.databaseName)).toEqual(first);
  });

  it("announces cross-tab cleanup record writes and clears", () => {
    const listener = jest.fn();
    const unsubscribe = subscribeToLocalDatabaseCleanup(listener);
    const cleanup = beginLocalDatabaseCleanup("worship-sync-church", "logout", "owner");
    window.dispatchEvent(new StorageEvent("storage", {
      key: "worship-sync:local-db-cleanup:v1:worship-sync-church",
      newValue: JSON.stringify(cleanup),
    }));
    finishLocalDatabaseCleanup(cleanup);
    window.dispatchEvent(new StorageEvent("storage", {
      key: "worship-sync:local-db-cleanup:v1:worship-sync-church",
      newValue: null,
    }));
    unsubscribe();

    expect(listener).toHaveBeenNthCalledWith(1, cleanup, "worship-sync-church");
    expect(listener).toHaveBeenNthCalledWith(2, null, "worship-sync-church");
  });

  it("waits for all shared tab leases before granting an exclusive cleanup lock", async () => {
    const lockManager = new TestLockManager();
    setLockManager(lockManager as unknown as LockManager);
    const lease = await acquireLocalDatabaseUseLease("worship-sync-church");
    let cleanupStarted = false;
    const cleanup = withExclusiveLocalDatabaseLock("worship-sync-church", 1_000, async () => {
      cleanupStarted = true;
      return "destroyed";
    });
    await Promise.resolve();
    expect(lease.crossTabSafe).toBe(true);
    expect(cleanupStarted).toBe(false);

    lease.release();
    await expect(cleanup).resolves.toEqual({ acquired: true, value: "destroyed" });
    expect(cleanupStarted).toBe(true);
  });

  it("fails closed when browser locks are unavailable", async () => {
    setLockManager(undefined);

    await expect(acquireLocalDatabaseUseLease("worship-sync-church")).resolves.toMatchObject({
      crossTabSafe: false,
    });
    await expect(
      withExclusiveLocalDatabaseLock("worship-sync-church", 100, async () => "destroyed"),
    ).resolves.toEqual({ acquired: false, reason: "unsupported" });
  });

  it("reports an exclusive lock timeout without running database destruction", async () => {
    jest.useFakeTimers();
    let release!: () => void;
    setLockManager({
      request: jest.fn((_name: string, _options: LockOptions, callback: (lock: Lock | null) => unknown) => {
        if (_options.mode === "shared") return Promise.resolve(callback(null));
        return new Promise((_resolve, reject) => {
          release = () => reject(new DOMException("Aborted", "AbortError"));
          _options.signal?.addEventListener("abort", release, { once: true });
        });
      }),
    } as unknown as LockManager);
    const operation = jest.fn(async () => "destroyed");
    const result = withExclusiveLocalDatabaseLock("worship-sync-church", 100, operation);

    await jest.advanceTimersByTimeAsync(100);
    await expect(result).resolves.toEqual({ acquired: false, reason: "timeout" });
    expect(operation).not.toHaveBeenCalled();
    release();
  });
});
