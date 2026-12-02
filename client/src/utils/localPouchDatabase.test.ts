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
const mockNativeInstances: Array<any> = [];

jest.mock("pouchdb-browser", () => {
  const PouchDBMock: any = jest.fn().mockImplementation((name: string) => {
    const instance = {
      name,
      adapter: "cordova-sqlite",
      info: jest.fn(() => mockInfoBehavior(name)),
      close: jest.fn().mockResolvedValue(undefined),
      destroy: jest.fn().mockResolvedValue(undefined),
    };
    mockNativeInstances.push(instance);
    return instance;
  });
  PouchDBMock.plugin = jest.fn();
  return { __esModule: true, default: PouchDBMock };
});

jest.mock("./environment", () => ({ isCapacitorNative: () => mockIsNative }));
jest.mock("pouchdb-adapter-cordova-sqlite", () => ({ __esModule: true, default: {} }));

const makeSqlHandle = () => {
  let closeCount = 0;
  const handle = {
    transaction: (run: (transaction: any) => void, _error?: (error: Error) => void, success?: () => void) => {
      run({
        executeSql: (statement: string, _values: unknown[], onSuccess: (_tx: unknown, result: any) => void) => {
          const rows = statement.includes("sqlite_master")
            ? ["document-store", "by-sequence", "metadata-store"].map((name) => ({ name }))
            : statement.includes("page_count") ? [{ page_count: 8 }] : [{ page_size: 4096 }];
          onSuccess(null, { rows: { length: rows.length, item: (index: number) => rows[index] } });
        },
      });
      success?.();
    },
    close: (onSuccess?: () => void) => {
      closeCount += 1;
      onSuccess?.();
    },
    get closeCount() { return closeCount; },
  };
  return handle;
};

const setupSqlitePlugin = () => {
  const handles: ReturnType<typeof makeSqlHandle>[] = [];
  Object.defineProperty(window, "sqlitePlugin", {
    configurable: true,
    value: { openDatabase: jest.fn(() => { const handle = makeSqlHandle(); handles.push(handle); return handle; }) },
  });
  return handles;
};

describe("local PouchDB lifecycle", () => {
  beforeEach(() => {
    mockIsNative = false;
    mockNativeInstances.length = 0;
    mockInfoBehavior = async () => ({ db_name: "test", doc_count: 0 });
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
    await releaseLocalPouchDatabase("board-a", reopened);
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

  it("keeps diagnostics on temporary SQLite handles and preserves the active PouchDB reference", async () => {
    mockIsNative = true;
    const sqlHandles = setupSqlitePlugin();
    const database = await createLocalPouchDatabase("diagnostic-board");
    expect(sqlHandles[0].closeCount).toBe(1);
    const diagnostics = await getNativePouchDiagnostics();
    expect(diagnostics).toEqual([expect.objectContaining({
      name: "diagnostic-board",
      verifiedBackend: "SQLite",
      storageBytes: 32768,
    })]);
    expect(sqlHandles.every((handle) => handle.closeCount === 1)).toBe(true);
    expect(mockNativeInstances[0].close).not.toHaveBeenCalled();
    await releaseLocalPouchDatabase("diagnostic-board", database);
    expect(mockNativeInstances[0].close).toHaveBeenCalledTimes(1);
    const reopened = await createLocalPouchDatabase("diagnostic-board");
    expect(reopened).not.toBe(database);
    await releaseLocalPouchDatabase("diagnostic-board", reopened);
  });
});
