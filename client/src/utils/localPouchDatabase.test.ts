import {
  createLocalPouchDatabase,
  destroyLocalPouchDatabase,
  getLocalPouchAdapter,
  getLocalPouchOptions,
  getNativePouchDiagnostics,
  releaseLocalPouchDatabase,
} from "./localPouchDatabase";

let mockIsNative = false;
let mockInfoBehavior: (name: string) => Promise<unknown> = async () => ({ db_name: "test", doc_count: 0 });
let mockDestroyBehavior: (name: string) => Promise<unknown> = async () => undefined;
const mockNativeInstances: Array<any> = [];
const mockSqlConnections = new Map<string, { open: boolean; openCount: number; closeCount: number }>();
const mockSqlHandles: Array<any> = [];
const mockPouchHandles = new Map<string, any>();
const mockReplications: Array<{ cancel: jest.Mock }> = [];

const deferred = <T,>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

jest.mock("pouchdb-browser", () => {
  const PouchDBMock: any = jest.fn().mockImplementation((name: string) => {
    const sqlitePlugin = (window as any).sqlitePlugin;
    let sqliteHandle = mockPouchHandles.get(name);
    if (!sqliteHandle && sqlitePlugin) {
      sqliteHandle = sqlitePlugin.openDatabase({ name });
      mockPouchHandles.set(name, sqliteHandle);
    }
    const readNativeConnection = async () => {
      if (!sqliteHandle) return;
      await new Promise<void>((resolve, reject) => {
        sqliteHandle.readTransaction(
          (transaction: any) => transaction.executeSql("SELECT 1", [], () => resolve(), (_tx: unknown, error: Error) => reject(error)),
          reject,
          resolve,
        );
      });
    };
    const instance: any = {
      name,
      adapter: "cordova-sqlite",
      info: jest.fn(async () => {
        await readNativeConnection();
        return mockInfoBehavior(name);
      }),
      allDocs: jest.fn(async () => {
        await readNativeConnection();
        return { rows: [] };
      }),
      close: jest.fn().mockResolvedValue(undefined),
      destroy: jest.fn(() => mockDestroyBehavior(name)),
    };
    instance.replicate = {
      to: jest.fn(() => {
        const replication = { cancel: jest.fn() };
        mockReplications.push(replication);
        void instance.allDocs();
        return replication;
      }),
    };
    mockNativeInstances.push(instance);
    return instance;
  });
  PouchDBMock.plugin = jest.fn();
  return { __esModule: true, default: PouchDBMock };
});

jest.mock("./environment", () => ({ isCapacitorNative: () => mockIsNative }));
jest.mock("pouchdb-adapter-cordova-sqlite", () => ({ __esModule: true, default: {} }));

const makeSqlHandle = (name: string) => {
  const connection = mockSqlConnections.get(name)!;
  const handle = {
    transaction: (run: (transaction: any) => void, error?: (error: Error) => void, success?: () => void) => {
      if (!connection.open) {
        error?.(new Error("database not open"));
        return;
      }
      run({ executeSql: (_statement: string, _values: unknown[], onSuccess: () => void) => onSuccess() });
      success?.();
    },
    readTransaction: (run: (transaction: any) => void, error?: (error: Error) => void, success?: () => void) =>
      handle.transaction(run, error, success),
    close: (onSuccess?: () => void) => {
      connection.closeCount += 1;
      connection.open = false;
      onSuccess?.();
    },
    get closeCount() { return connection.closeCount; },
  };
  mockSqlHandles.push(handle);
  return handle;
};

const setupSqlitePlugin = () => {
  Object.defineProperty(window, "sqlitePlugin", {
    configurable: true,
    value: {
      openDatabase: jest.fn(({ name }: { name: string }) => {
        let connection = mockSqlConnections.get(name);
        if (!connection) {
          connection = { open: false, openCount: 0, closeCount: 0 };
          mockSqlConnections.set(name, connection);
        }
        if (!connection.open) {
          connection.open = true;
          connection.openCount += 1;
        }
        return makeSqlHandle(name);
      }),
    },
  });
  return (window as any).sqlitePlugin;
};

describe("local PouchDB lifecycle", () => {
  beforeEach(() => {
    mockIsNative = false;
    mockNativeInstances.length = 0;
    mockSqlConnections.clear();
    mockSqlHandles.length = 0;
    mockPouchHandles.clear();
    mockReplications.length = 0;
    mockInfoBehavior = async () => ({ db_name: "test", doc_count: 0 });
    mockDestroyBehavior = async () => undefined;
    setupSqlitePlugin();
  });

  afterEach(() => {
    mockIsNative = false;
    delete (window as any).sqlitePlugin;
  });

  it("uses IndexedDB for web and PWA builds", () => {
    expect(getLocalPouchAdapter(false)).toBe("idb");
    expect(getLocalPouchOptions(false)).toEqual({ adapter: "idb" });
  });

  it("uses Cordova SQLite with the iOS location setting on native", () => {
    expect(getLocalPouchAdapter(true)).toBe("cordova-sqlite");
    expect(getLocalPouchOptions(true)).toEqual({
      adapter: "cordova-sqlite",
      iosDatabaseLocation: "Library",
    });
    expect(getLocalPouchOptions(true)).not.toHaveProperty("location");
  });

  it("shares concurrent opens, closes only after the last release, and reopens a fresh handle", async () => {
    mockIsNative = true;
    const [first, second] = await Promise.all([
      createLocalPouchDatabase("board-a"),
      createLocalPouchDatabase("board-a"),
    ]);
    expect(first).toBe(second);
    expect(mockNativeInstances).toHaveLength(1);
    await releaseLocalPouchDatabase("board-a", first);
    expect(mockNativeInstances[0].close).not.toHaveBeenCalled();
    await releaseLocalPouchDatabase("board-a", second);
    expect(mockNativeInstances[0].close).toHaveBeenCalledTimes(1);

    const reopened = await createLocalPouchDatabase("board-a");
    expect(mockNativeInstances).toHaveLength(2);
    expect(reopened).not.toBe(first);
    await expect(reopened.info()).resolves.toMatchObject({ db_name: "test" });
    await releaseLocalPouchDatabase("board-a", reopened);
  });

  it("keeps three consumers alive when they release in a different order", async () => {
    mockIsNative = true;
    const [first, second, third] = await Promise.all([
      createLocalPouchDatabase("three-consumers"),
      createLocalPouchDatabase("three-consumers"),
      createLocalPouchDatabase("three-consumers"),
    ]);
    expect(first).toBe(second);
    expect(second).toBe(third);

    await releaseLocalPouchDatabase("three-consumers", second);
    await releaseLocalPouchDatabase("three-consumers", first);
    expect(mockNativeInstances[0].close).not.toHaveBeenCalled();
    await releaseLocalPouchDatabase("three-consumers", third);

    expect(mockNativeInstances[0].close).toHaveBeenCalledTimes(1);
    expect(mockSqlConnections.get("three-consumers")?.open).toBe(false);
  });

  it("does not destroy a database while its initial open is still owned", async () => {
    mockIsNative = true;
    const infoResult = deferred<unknown>();
    let markInfoStarted!: () => void;
    const infoStarted = new Promise<void>((resolve) => { markInfoStarted = resolve; });
    mockInfoBehavior = () => {
      markInfoStarted();
      return infoResult.promise;
    };
    const opening = createLocalPouchDatabase("opening-owner");
    await infoStarted;

    await expect(destroyLocalPouchDatabase("opening-owner")).rejects.toThrow("active consumer");
    infoResult.resolve({ db_name: "opening-owner", doc_count: 0 });
    const database = await opening;
    await expect(database.info()).resolves.toMatchObject({ db_name: "opening-owner" });
    await releaseLocalPouchDatabase("opening-owner", database);
    await expect(destroyLocalPouchDatabase("opening-owner")).resolves.toBeUndefined();
  });

  it("makes opens wait for destruction to finish before creating the next generation", async () => {
    mockIsNative = true;
    const database = await createLocalPouchDatabase("destroying-owner");
    await releaseLocalPouchDatabase("destroying-owner", database);
    const destroyResult = deferred<void>();
    mockDestroyBehavior = () => destroyResult.promise;

    const destruction = destroyLocalPouchDatabase("destroying-owner");
    while (mockNativeInstances.length < 2) await Promise.resolve();
    const destroyInstance = mockNativeInstances.at(-1);
    expect(destroyInstance.destroy).toHaveBeenCalledTimes(1);

    let opened = false;
    const opening = createLocalPouchDatabase("destroying-owner").then((result) => {
      opened = true;
      return result;
    });
    await Promise.resolve();
    expect(opened).toBe(false);
    expect(mockNativeInstances).toHaveLength(2);

    destroyResult.resolve();
    await destruction;
    const reopened = await opening;
    expect(reopened).not.toBe(database);
    expect(mockNativeInstances).toHaveLength(3);
    await releaseLocalPouchDatabase("destroying-owner", reopened);
  });

  it("makes a new open wait for the final release to finish closing the old generation", async () => {
    mockIsNative = true;
    const first = await createLocalPouchDatabase("closing-owner");
    const closeResult = deferred<void>();
    mockNativeInstances[0].close.mockReturnValue(closeResult.promise);

    const release = releaseLocalPouchDatabase("closing-owner", first);
    const staleRelease = releaseLocalPouchDatabase("closing-owner", first);
    let opened = false;
    const opening = createLocalPouchDatabase("closing-owner").then((result) => {
      opened = true;
      return result;
    });
    await Promise.resolve();
    expect(opened).toBe(false);
    expect(mockNativeInstances).toHaveLength(1);

    closeResult.resolve();
    await Promise.all([release, staleRelease]);
    const second = await opening;
    expect(mockNativeInstances).toHaveLength(2);
    await releaseLocalPouchDatabase("closing-owner", first);
    expect(mockNativeInstances[1].close).not.toHaveBeenCalled();
    await releaseLocalPouchDatabase("closing-owner", second);
    expect(mockNativeInstances[1].close).toHaveBeenCalledTimes(1);
  });

  it("cancels one pending opener without closing a handle still owned by another consumer", async () => {
    mockIsNative = true;
    let finishInfo!: (value: unknown) => void;
    let markInfoStarted!: () => void;
    const infoStarted = new Promise<void>((resolve) => { markInfoStarted = resolve; });
    mockInfoBehavior = () => new Promise((resolve) => {
      finishInfo = resolve;
      markInfoStarted();
    });
    const controller = new AbortController();
    const firstOpen = createLocalPouchDatabase("pending-board", { signal: controller.signal });
    const secondOpen = createLocalPouchDatabase("pending-board");
    controller.abort();
    await expect(firstOpen).rejects.toMatchObject({ name: "AbortError" });
    await infoStarted;
    finishInfo({ db_name: "pending-board", doc_count: 1 });
    const second = await secondOpen;
    expect(mockNativeInstances).toHaveLength(1);
    expect(mockNativeInstances[0].close).not.toHaveBeenCalled();
    await releaseLocalPouchDatabase("pending-board", second);
    expect(mockNativeInstances[0].close).toHaveBeenCalledTimes(1);
  });

  it("retries after a failed initialization, rejects destruction while owned, and supports destroy/recreate", async () => {
    mockIsNative = true;
    let infoCalls = 0;
    mockInfoBehavior = async () => {
      infoCalls += 1;
      if (infoCalls === 1) throw new Error("synthetic SQLite open failure");
      return { db_name: "retry-board", doc_count: 0 };
    };
    await expect(createLocalPouchDatabase("retry-board")).rejects.toThrow("synthetic SQLite open failure");
    const database = await createLocalPouchDatabase("retry-board");
    await expect(destroyLocalPouchDatabase("retry-board")).rejects.toThrow("active consumer");
    await releaseLocalPouchDatabase("retry-board", database);
    await destroyLocalPouchDatabase("retry-board");
    expect(mockNativeInstances.at(-1).destroy).toHaveBeenCalledTimes(1);
    const recreated = await createLocalPouchDatabase("retry-board");
    expect(recreated).not.toBe(database);
    await releaseLocalPouchDatabase("retry-board", recreated);
  });

  it("allows a failed destruction to be retried without retaining its registry owner", async () => {
    mockIsNative = true;
    const database = await createLocalPouchDatabase("destroy-retry");
    await releaseLocalPouchDatabase("destroy-retry", database);
    let destroyCount = 0;
    mockDestroyBehavior = async () => {
      destroyCount += 1;
      if (destroyCount === 1) throw new Error("synthetic destroy failure");
      return undefined;
    };

    await expect(destroyLocalPouchDatabase("destroy-retry")).rejects.toThrow("synthetic destroy failure");
    await expect(destroyLocalPouchDatabase("destroy-retry")).resolves.toBeUndefined();
    const reopened = await createLocalPouchDatabase("destroy-retry");
    expect(reopened).not.toBe(database);
    await releaseLocalPouchDatabase("destroy-retry", reopened);
  });

  it("propagates a failed shared destruction to every waiting destroy caller", async () => {
    mockIsNative = true;
    const database = await createLocalPouchDatabase("shared-destroy-retry");
    await releaseLocalPouchDatabase("shared-destroy-retry", database);
    const destroyResult = deferred<void>();
    mockDestroyBehavior = () => destroyResult.promise;

    const first = destroyLocalPouchDatabase("shared-destroy-retry");
    while (mockNativeInstances.length < 2) await Promise.resolve();
    const second = destroyLocalPouchDatabase("shared-destroy-retry");
    destroyResult.reject(new Error("shared destroy failed"));

    await expect(first).rejects.toThrow("shared destroy failed");
    await expect(second).rejects.toThrow("shared destroy failed");

    mockDestroyBehavior = async () => undefined;
    await expect(destroyLocalPouchDatabase("shared-destroy-retry")).resolves.toBeUndefined();
  });

  it("keeps PouchDB operations alive after initialization and during repeated diagnostics", async () => {
    mockIsNative = true;
    const sqlitePlugin = setupSqlitePlugin();
    const database = await createLocalPouchDatabase("diagnostic-board");
    await expect(database.info()).resolves.toMatchObject({ db_name: "test" });
    expect(sqlitePlugin.openDatabase).toHaveBeenCalledTimes(2);
    expect(mockSqlConnections.get("diagnostic-board")?.open).toBe(true);
    const replication = database.replicate.to("remote", { live: true });
    const [, firstDiagnostics, secondDiagnostics] = await Promise.all([
      database.allDocs(),
      getNativePouchDiagnostics(),
      getNativePouchDiagnostics(),
    ]);
    expect(firstDiagnostics).toEqual([expect.objectContaining({
      name: "diagnostic-board",
      adapter: "cordova-sqlite",
      verifiedBackend: "SQLite",
    })]);
    expect(secondDiagnostics).toEqual(firstDiagnostics);
    await expect(database.info()).resolves.toMatchObject({ db_name: "test" });
    expect(sqlitePlugin.openDatabase).toHaveBeenCalledTimes(2);
    expect(mockSqlConnections.get("diagnostic-board")?.open).toBe(true);
    expect(mockSqlHandles.every((handle) => handle.closeCount === 0)).toBe(true);
    expect(replication.cancel).not.toHaveBeenCalled();
    expect(mockNativeInstances[0].close).not.toHaveBeenCalled();
    await releaseLocalPouchDatabase("diagnostic-board", database);
    expect(mockNativeInstances[0].close).toHaveBeenCalledTimes(1);
    expect(mockSqlConnections.get("diagnostic-board")?.open).toBe(false);
    const reopened = await createLocalPouchDatabase("diagnostic-board");
    expect(reopened).not.toBe(database);
    expect(mockSqlConnections.get("diagnostic-board")?.open).toBe(true);
    await releaseLocalPouchDatabase("diagnostic-board", reopened);
  });

  it("models the Cordova plugin closing every handle for a database name", async () => {
    mockIsNative = true;
    const sqlitePlugin = setupSqlitePlugin();
    const database = await createLocalPouchDatabase("shared-handle-board");
    const secondHandle = sqlitePlugin.openDatabase({ name: "shared-handle-board" });
    expect(mockSqlConnections.get("shared-handle-board")?.open).toBe(true);
    await new Promise<void>((resolve) => secondHandle.close(resolve));
    await expect(database.info()).rejects.toThrow("database not open");
    await releaseLocalPouchDatabase("shared-handle-board", database);
  });
});
