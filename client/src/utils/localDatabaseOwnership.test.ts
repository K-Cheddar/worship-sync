import {
  acquireLocalDatabaseUseLease,
  beginLocalDatabaseCleanup,
  finishLocalDatabaseCleanup,
  getPendingLocalDatabaseCleanup,
  markLocalDatabaseCleanupReady,
  resetLocalDatabaseOwnershipBlocksForTests,
  subscribeToLocalDatabaseCleanup,
  withExclusiveLocalDatabaseLock,
} from "./localDatabaseOwnership";
import { setTestLockManager, TestLockManager } from "../test/mocks/lockManager";

describe("local database ownership", () => {
  let previousLocksDescriptor: PropertyDescriptor | undefined;
  let previousVisibilityDescriptor: PropertyDescriptor | undefined;

  const setLockManager = setTestLockManager;

  beforeEach(() => {
    localStorage.clear();
    resetLocalDatabaseOwnershipBlocksForTests();
    previousLocksDescriptor = Object.getOwnPropertyDescriptor(navigator, "locks");
    setLockManager(new TestLockManager() as unknown as LockManager);
  });

  afterEach(() => {
    if (previousLocksDescriptor) {
      Object.defineProperty(navigator, "locks", previousLocksDescriptor);
    } else {
      delete (navigator as unknown as Record<string, unknown>).locks;
    }
    localStorage.clear();
    resetLocalDatabaseOwnershipBlocksForTests();
    jest.useRealTimers();
    if (previousVisibilityDescriptor) {
      Object.defineProperty(document, "visibilityState", previousVisibilityDescriptor);
    } else {
      delete (document as unknown as { visibilityState?: DocumentVisibilityState }).visibilityState;
    }
    previousVisibilityDescriptor = undefined;
  });

  it("persists a pending cleanup barrier until the exact token completes", async () => {
    const cleanup = await beginLocalDatabaseCleanup("worship-sync-church/one", "logout", "old-owner");

    expect(getPendingLocalDatabaseCleanup(cleanup.databaseName)).toEqual(cleanup);
    await expect(markLocalDatabaseCleanupReady(cleanup)).resolves.toBe(true);
    expect(getPendingLocalDatabaseCleanup(cleanup.databaseName)).toMatchObject({
      token: cleanup.token,
      status: "ready-to-destroy",
    });
    await expect(finishLocalDatabaseCleanup({ ...cleanup, token: "stale-token" })).resolves.toBe(false);
    expect(getPendingLocalDatabaseCleanup(cleanup.databaseName)).not.toBeNull();
    await expect(finishLocalDatabaseCleanup(cleanup)).resolves.toBe(true);
    expect(getPendingLocalDatabaseCleanup(cleanup.databaseName)).toBeNull();
  });

  it("retains an existing barrier instead of replacing its cleanup owner or token", async () => {
    const first = await beginLocalDatabaseCleanup("worship-sync-church", "session-change", "owner-a");
    const second = await beginLocalDatabaseCleanup("worship-sync-church", "permission-change", "owner-b");

    expect(second).toEqual(first);
    expect(getPendingLocalDatabaseCleanup(first.databaseName)).toEqual(first);
  });

  it("converges simultaneous cleanup registrations on one durable token", async () => {
    const lockManager = new TestLockManager();
    setLockManager(lockManager as unknown as LockManager);
    const registrations = await Promise.all(Array.from({ length: 8 }, (_, index) =>
      beginLocalDatabaseCleanup(
        "worship-sync-concurrent-cleanup",
        index % 2 ? "logout" : "permission-change",
        `owner-${index}`,
      ),
    ));

    expect(new Set(registrations.map(({ token }) => token)).size).toBe(1);
    expect(new Set(registrations.map(({ ownerKey }) => ownerKey)).size).toBe(1);
    expect(getPendingLocalDatabaseCleanup("worship-sync-concurrent-cleanup"))
      .toEqual(registrations[0]);
  });

  it("does not let a stale readiness or finish transition touch a newer token", async () => {
    const databaseName = "worship-sync-stale-cleanup-transition";
    const first = await beginLocalDatabaseCleanup(databaseName, "logout", "owner-a");
    await expect(markLocalDatabaseCleanupReady(first)).resolves.toBe(true);
    await expect(finishLocalDatabaseCleanup(first)).resolves.toBe(true);
    const replacement = await beginLocalDatabaseCleanup(databaseName, "logout", "owner-b");

    await expect(markLocalDatabaseCleanupReady(first)).resolves.toBe(false);
    await expect(finishLocalDatabaseCleanup(first)).resolves.toBe(false);
    expect(getPendingLocalDatabaseCleanup(databaseName)).toEqual(replacement);
  });

  it("announces cross-tab cleanup record writes and clears", async () => {
    const listener = jest.fn();
    const unsubscribe = subscribeToLocalDatabaseCleanup(listener);
    const cleanup = await beginLocalDatabaseCleanup("worship-sync-church", "logout", "owner");
    window.dispatchEvent(new StorageEvent("storage", {
      key: "worship-sync:local-db-cleanup:v1:worship-sync-church",
      newValue: JSON.stringify(cleanup),
    }));
    await finishLocalDatabaseCleanup(cleanup);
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

    await expect(acquireLocalDatabaseUseLease("worship-sync-church"))
      .rejects.toMatchObject({ reason: "unsupported" });
    await expect(
      withExclusiveLocalDatabaseLock("worship-sync-church", 100, async () => "destroyed"),
    ).resolves.toEqual({ acquired: false, reason: "unsupported" });
  });

  it("bounds shared lease acquisition without adopting a late lock", async () => {
    jest.useFakeTimers();
    const request = jest.fn((name: string, options: LockOptions, callback: (lock: Lock | null) => unknown) => {
      if (name.includes("coordination")) return Promise.resolve(callback({
        name,
        mode: "exclusive",
        clientId: "test",
      } as Lock));
      return new Promise((_resolve, reject) => {
        options.signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
    });
    setLockManager({ request } as unknown as LockManager);
    const acquisition = acquireLocalDatabaseUseLease("worship-sync-shared-timeout");
    const outcome = acquisition.then(
      () => { throw new Error("The lock acquisition unexpectedly succeeded."); },
      (error: unknown) => error,
    );

    await jest.advanceTimersByTimeAsync(10_000);
    await expect(outcome).resolves.toMatchObject({ reason: "timeout" });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0][0]).toContain("coordination");
    expect(request.mock.calls[1][0]).toContain("local-db-owner");
  });

  it("keeps the database blocked after barrier persistence fails, then retries durably", async () => {
    setLockManager(new TestLockManager() as unknown as LockManager);
    const databaseName = "worship-sync-barrier-write-failure";
    const setItem = jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage unavailable");
    });

    await expect(beginLocalDatabaseCleanup(databaseName, "logout", "owner-a"))
      .rejects.toMatchObject({ reason: "storage" });
    expect(() => getPendingLocalDatabaseCleanup(databaseName)).toThrow(/remains closed|couldn't read/i);
    await expect(acquireLocalDatabaseUseLease(databaseName)).rejects.toMatchObject({ reason: "storage" });

    setItem.mockRestore();
    const cleanup = await beginLocalDatabaseCleanup(databaseName, "logout", "owner-a");
    expect(getPendingLocalDatabaseCleanup(databaseName)).toEqual(cleanup);
    const lease = await acquireLocalDatabaseUseLease("worship-sync-unrelated-db");
    expect(lease.crossTabSafe).toBe(true);
    lease.release();
  });

  it("keeps cleanup pending when readiness persistence fails", async () => {
    const databaseName = "worship-sync-readiness-write-failure";
    const cleanup = await beginLocalDatabaseCleanup(databaseName, "logout", "owner-a");
    const key = `worship-sync:local-db-cleanup:v1:${encodeURIComponent(databaseName)}`;
    const originalSetItem = Storage.prototype.setItem;
    const setItem = jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      storageKey: string,
      value: string,
    ) {
      if (storageKey === key && JSON.parse(value).status === "ready-to-destroy") {
        throw new Error("storage unavailable");
      }
      return originalSetItem.call(this, storageKey, value);
    });

    await expect(markLocalDatabaseCleanupReady(cleanup)).rejects.toMatchObject({ reason: "storage" });
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({
      token: cleanup.token,
      status: "pending",
    });
    await expect(acquireLocalDatabaseUseLease(databaseName)).rejects.toMatchObject({ reason: "storage" });
    setItem.mockRestore();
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

  it("pauses foreground-aware exclusive acquisition while hidden and cancels it after a fresh visible window", async () => {
    jest.useFakeTimers();
    previousVisibilityDescriptor = Object.getOwnPropertyDescriptor(document, "visibilityState");
    let visibilityState: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibilityState,
    });
    const databaseName = "worship-sync-foreground-lock-timeout";
    let releaseBlocker!: () => void;
    let blockerAcquired = false;
    const blockerGate = new Promise<void>((resolve) => { releaseBlocker = resolve; });
    const blocker = navigator.locks.request(
      `worship-sync:local-db-owner:v1:${encodeURIComponent(databaseName)}`,
      { mode: "exclusive" },
      async () => {
        blockerAcquired = true;
        await blockerGate;
      },
    );
    await Promise.resolve();
    expect(blockerAcquired).toBe(true);

    const operation = jest.fn(async () => "destroyed");
    const acquisition = withExclusiveLocalDatabaseLock(
      databaseName,
      1_000,
      operation,
      undefined,
      { foregroundAware: true },
    );
    visibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    await jest.advanceTimersByTimeAsync(5_000);
    expect(operation).not.toHaveBeenCalled();

    visibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    jest.setSystemTime(Date.now() + 60_000);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(operation).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(999);
    expect(operation).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await expect(acquisition).resolves.toEqual({ acquired: false, reason: "timeout" });
    expect(operation).not.toHaveBeenCalled();

    releaseBlocker();
    await blocker;
  });
});
