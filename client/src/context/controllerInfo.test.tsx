import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider, useSelector } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import store from "../store/store";
import { flushItemCacheChanges } from "../store/itemCacheSync";
import ControllerInfoProvider, {
  canRetrySync413,
  cancelSongV2CleanupMaintenance,
  ControllerInfoContext,
  nextSyncBatchSize,
  scheduleSongV2CleanupMaintenance,
  setGlobalContentDatabase,
} from "./controllerInfo";
import { GlobalInfoContext } from "./globalInfo";
import { createMockGlobalContext } from "../test/mocks";
import {
  hasSuccessfulInitialContentReplication,
  hasSuccessfulLiveContentReplication,
} from "../utils/contentReplicationActivity";
import * as authStorage from "../utils/authStorage";
import * as couchDbCredentials from "../utils/couchDbCredentials";
import * as runtimeEnvironment from "../utils/environment";
import * as startupDiagnostics from "../utils/startupDiagnostics";
import { getReplicationDiagnosticsSnapshot } from "../utils/replicationDiagnostics";
import { getActiveContentDatabaseOwner } from "../store/deferredItemMutations";

jest.mock("../utils/startupDiagnostics", () => {
  const actual = jest.requireActual("../utils/startupDiagnostics");
  return {
    ...actual,
    getStartupDiagnosticMode: jest.fn(() => "off"),
    isStartupDiagnosticsActive: jest.fn(() => false),
    recordStartupDiagnostic: jest.fn(),
    beginStartupReplication: jest.fn(() => ({
      recordBatch: jest.fn(),
      recordRetry: jest.fn(),
      finish: jest.fn(),
    })),
  };
});

const mockPouchInstances: Array<{
  name: string;
  adapter: string;
  info: jest.Mock;
  close: jest.Mock;
  get: jest.Mock;
  put: jest.Mock;
  destroy: jest.Mock;
  bulkDocs: jest.Mock;
  originalBulkDocs: jest.Mock;
  allDocs: jest.Mock;
  changes: jest.Mock;
  sync: jest.Mock;
  replicate: { to: jest.Mock };
}> = [];
let mockLocalItemDocs: Array<Record<string, unknown>> = [];
const liveSyncHandles: Array<{
  cancel: jest.Mock;
  emit: (event: string, value?: any) => void;
}> = [];
const liveSyncBatchSizes: number[] = [];
const liveSyncOwners: string[] = [];
const liveSyncOptions: Array<Record<string, unknown>> = [];
const replicationCalls: Array<{
  name: string;
  targetName?: string;
  options?: Record<string, unknown>;
  handle: ReturnType<typeof createSyncHandle>;
}> = [];
const initialPullHandles: Array<{ emit: (event: string, value?: any) => void }> = [];
const bibleInitialPullHandles: Array<ReturnType<typeof createSyncHandle>> = [];
const itemCacheHandles: Array<ReturnType<typeof createSyncHandle>> = [];
const changeFeedHandles: Array<{
  databaseName: string;
  emit: (event: string, value?: any) => void;
}> = [];
let completeInitialPullAutomatically = true;
let localPouchConstructorFailureName: string | null = null;
let deferredLocalItemSnapshot: Promise<unknown> | null = null;
const verifiedCheckpointDatabaseNames = new Set<string>();

describe("content database owner identity", () => {
  afterEach(() => setGlobalContentDatabase(undefined));

  it("stays stable when the same account and church database is reopened", () => {
    const scope = { churchId: "church-a", accountId: "account-a", databaseKey: "church-db-a" };
    const openedDatabase = { name: "worship-sync-church-db-a" } as PouchDB.Database;
    setGlobalContentDatabase(openedDatabase, scope);
    const firstOwner = getActiveContentDatabaseOwner();

    setGlobalContentDatabase(undefined);
    const reopenedDatabase = { name: "worship-sync-church-db-a" } as PouchDB.Database;
    setGlobalContentDatabase(reopenedDatabase, scope);
    const reopenedOwner = getActiveContentDatabaseOwner();

    expect(reopenedOwner).toEqual(firstOwner);
    expect(reopenedOwner?.scopeId).toBe(JSON.stringify([
      "church-a", "account-a", "church-db-a", "worship-sync-church-db-a",
    ]));
  });
});

const createSyncHandle = (completeAfterSetup = false) => {
  const listeners = new Map<string, (value?: any) => void>();
  let handle: { cancel: jest.Mock; on: jest.Mock; emit: (event: string, value?: any) => void };
  handle = {
    cancel: jest.fn(),
    on: jest.fn((event: string, listener: (value?: any) => void) => {
      listeners.set(event, listener);
      if (event === "complete" && completeAfterSetup) setTimeout(() => listener({}), 0);
      return handle;
    }),
    emit: (event: string, value?: any) => listeners.get(event)?.(value),
  };
  return handle;
};

jest.mock("pouchdb-browser", () => {
  const PouchDBMock = jest.fn().mockImplementation((name: string) => {
    if (name === localPouchConstructorFailureName) {
      throw new Error("Local PouchDB initialization failed");
    }
    const localDocs = new Map<string, Record<string, unknown>>();
    const originalBulkDocs = jest.fn().mockResolvedValue([]);
    const instance = {
      name,
      adapter: "cordova-sqlite",
      info: jest.fn(async () => ({ db_name: name, doc_count: mockLocalItemDocs.length, update_seq: 0 })),
      get: jest.fn(async (id: string) => {
        if (
          id === "_local/worship-sync-initial-content-replication-v1" &&
          verifiedCheckpointDatabaseNames.has(name)
        ) {
          return {
            _id: id,
            localDatabaseName: name,
            sourceDatabaseName: name,
            complete: true,
          };
        }
        const doc = localDocs.get(id);
        if (!doc) throw Object.assign(new Error("missing"), { status: 404, name: "not_found" });
        return { ...doc };
      }),
      put: jest.fn(async (doc: Record<string, unknown>) => {
        const stored = { ...doc, _rev: "1-local" };
        localDocs.set(String(doc._id), stored);
        return { ok: true, id: doc._id, rev: "1-local" };
      }),
      destroy: jest.fn().mockResolvedValue(undefined),
      close: jest.fn().mockResolvedValue(undefined),
      bulkDocs: originalBulkDocs,
      originalBulkDocs,
      allDocs: jest.fn().mockImplementation(() => deferredLocalItemSnapshot ?? Promise.resolve({ update_seq: 0, rows: mockLocalItemDocs.map((doc) => ({ doc })) })),
      sync: jest.fn((_remote: unknown, options?: Record<string, unknown>) => {
        liveSyncOwners.push(name);
        liveSyncOptions.push(options ?? {});
        if (typeof options?.batch_size === "number") liveSyncBatchSizes.push(options.batch_size);
        const handle = createSyncHandle();
        liveSyncHandles.push(handle);
        return handle;
      }),
      replicate: {
        to: jest.fn((target: { name?: string }, options?: Record<string, unknown>) => {
          const handle = createSyncHandle(completeInitialPullAutomatically);
          replicationCalls.push({ name, targetName: target?.name, options, handle });
          if (
            !name.includes("bibles") &&
            !options?.live &&
            !options?.doc_ids &&
            (options?.batch_size === 150 || options?.batch_size === 20)
          ) initialPullHandles.push(handle);
          if (
            options?.batch_size !== undefined &&
            [1000, 64].includes(Number(options.batch_size)) &&
            !options.live
          ) bibleInitialPullHandles.push(handle);
          return handle;
        }),
      },
      changes: jest.fn(() => {
        const handle = createSyncHandle();
        itemCacheHandles.push(handle);
        changeFeedHandles.push({ databaseName: name, emit: handle.emit });
        return handle;
      }),
    };
    mockPouchInstances.push(instance);
    return instance;
  });
  (PouchDBMock as any).plugin = jest.fn();

  return {
    __esModule: true,
    default: PouchDBMock,
  };
});

jest.mock("pouchdb-adapter-cordova-sqlite", () => ({ __esModule: true, default: jest.fn() }));

const Probe = () => {
  const context = React.useContext(ControllerInfoContext);
  const itemName = useSelector((state: ReturnType<typeof store.getState>) => state.allDocs.allSongDocs[0]?.name);
  return (
    <div>
      <div data-testid="cache-name">{itemName}</div>
      <div data-testid="progress">{context?.dbProgress}</div>
      <div data-testid="status">{context?.connectionStatus.status}</div>
      <div data-testid="message">{context?.connectionStatus.message}</div>
      <div data-testid="has-db">{context?.db ? "yes" : "no"}</div>
      <div data-testid="bootstrap-ready">{context?.bootstrapReady ? "yes" : "no"}</div>
      <div data-testid="has-bible-db">{context?.bibleDb ? "yes" : "no"}</div>
      <div data-testid="bible-progress">{context?.bibleDbProgress}</div>
      <div data-testid="startup-stage">{context?.startupInfo?.stage}</div>
      <div data-testid="startup-failure">{context?.startupInfo?.failure?.kind}</div>
      <div data-testid="failure-message">{context?.startupInfo?.failure?.message}</div>
      <button type="button" onClick={() => context?.pullFromRemote()}>Pull</button>
    </div>
  );
};

describe("ControllerInfoProvider", () => {
  const renderAuthenticatedStartup = (path = "/workstation/operator") => render(
    <Provider store={store}>
      <GlobalInfoContext.Provider value={createMockGlobalContext({
        loginState: "success",
        sessionKind: "workstation",
        database: "startup-test-church",
      }) as any}>
        <MemoryRouter initialEntries={[path]}>
          <ControllerInfoProvider><Probe /></ControllerInfoProvider>
        </MemoryRouter>
      </GlobalInfoContext.Provider>
    </Provider>,
  );

  const resolveCouchSession = () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
  };

  beforeEach(() => {
    jest.mocked(runtimeEnvironment.isCapacitorNative).mockReturnValue(false);
    jest.mocked(runtimeEnvironment.usesHumanBearerAuthentication).mockReturnValue(false);
    mockLocalItemDocs = [];
    mockPouchInstances.length = 0;
    liveSyncHandles.length = 0;
    liveSyncBatchSizes.length = 0;
    liveSyncOwners.length = 0;
    liveSyncOptions.length = 0;
    replicationCalls.length = 0;
    initialPullHandles.length = 0;
    bibleInitialPullHandles.length = 0;
    itemCacheHandles.length = 0;
    changeFeedHandles.length = 0;
    completeInitialPullAutomatically = true;
    localPouchConstructorFailureName = null;
    deferredLocalItemSnapshot = null;
    verifiedCheckpointDatabaseNames.clear();
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("off");
    jest.mocked(startupDiagnostics.isStartupDiagnosticsActive).mockReturnValue(false);
    jest.mocked(startupDiagnostics.recordStartupDiagnostic).mockClear();
    global.fetch = jest.fn() as jest.Mock;
    (global as unknown as { BroadcastChannel: typeof BroadcastChannel }).BroadcastChannel =
      jest.fn().mockImplementation(() => ({
        close: jest.fn(),
        postMessage: jest.fn(),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
      })) as unknown as typeof BroadcastChannel;
  });

  afterEach(() => {
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("off");
    jest.mocked(startupDiagnostics.isStartupDiagnosticsActive).mockReturnValue(false);
    jest.restoreAllMocks();
    jest.useRealTimers();
    delete (window as any).Capacitor;
    delete (window as any).sqlitePlugin;
  });

  const enableNativeSqlite = () => {
    jest.spyOn(runtimeEnvironment, "isCapacitorNative").mockReturnValue(true);
    Object.defineProperty(window, "Capacitor", {
      configurable: true,
      value: { isNativePlatform: () => true, getPlatform: () => "android" },
    });
    const connections = new Map<string, { open: boolean }>();
    Object.defineProperty(window, "sqlitePlugin", {
      configurable: true,
      value: {
        openDatabase: jest.fn(({ name }: { name: string }) => {
          const connection = connections.get(name) ?? { open: true };
          connection.open = true;
          connections.set(name, connection);
          return {
            transaction: (run: (transaction: any) => void, error?: (error: Error) => void, success?: () => void) => {
              if (!connection.open) {
                error?.(new Error("database not open"));
                return;
              }
              run({ executeSql: (_sql: string, _values: unknown[], onSuccess: (tx: unknown, result: unknown) => void) => onSuccess(null, {}) });
              success?.();
            },
            close: (onSuccess?: () => void) => {
              connection.open = false;
              onSuccess?.();
            },
          };
        }),
      },
    });
  };

  it("hydrates and listens on the Services route before the remote session resolves", async () => {
    let resolveSession!: (value: unknown) => void;
    (global.fetch as jest.Mock).mockReturnValue(new Promise((resolve) => { resolveSession = resolve; }));
    mockLocalItemDocs = [{ _id: "song", type: "song", name: "Offline local song" }];
    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({ database: "offline-church" }) as any}>
          <MemoryRouter initialEntries={["/teams/services"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(screen.getByTestId("cache-name")).toHaveTextContent("Offline local song"));
    expect(liveSyncHandles).toHaveLength(0);
    const localDb = mockPouchInstances.find((instance) => instance.name === "worship-sync-offline-church")!;
    expect(localDb.allDocs).toHaveBeenCalledTimes(1);
    const feed = localDb.changes.mock.results[0].value;
    await act(async () => {
      feed.emit("change", { seq: 1, id: "song", doc: { _id: "song", type: "song", name: "Local edit" } });
      await flushItemCacheChanges(localDb as never);
    });
    expect(screen.getByTestId("cache-name")).toHaveTextContent("Local edit");
    mockLocalItemDocs = [{ _id: "song", type: "song", name: "New session" }];
    act(() => { store.dispatch({ type: "RESET" }); });
    await waitFor(() => expect(screen.getByTestId("cache-name")).toHaveTextContent("New session"));
    expect(localDb.allDocs).toHaveBeenCalledTimes(2);
    act(() => feed.emit("change", { seq: 2, id: "song", doc: { _id: "song", type: "song", name: "Retired session" } }));
    expect(screen.getByTestId("cache-name")).toHaveTextContent("New session");
    view.unmount();
    expect(feed.cancel).toHaveBeenCalled();
    expect(store.getState().allDocs.allSongDocs).toEqual([]);
    await act(async () => { resolveSession({ headers: { get: () => "application/json" }, json: async () => ({ success: true }) }); });
  });

  it("reopens the same native content database after a permanent closed-handle error", async () => {
    enableNativeSqlite();
    (global.fetch as jest.Mock).mockResolvedValue({
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    mockLocalItemDocs = [{ _id: "song", type: "song", name: "Saved offline song" }];
    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({ database: "recovery-church" }) as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(screen.getByTestId("cache-name")).toHaveTextContent("Saved offline song"));
    const databaseName = "worship-sync-recovery-church";
    const originalDatabase = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    const originalFeed = itemCacheHandles[0];

    act(() => originalFeed.emit("error", {
      status: 500,
      name: "web_sql_went_bad",
      message: "unknown",
      error: true,
      reason: "database not open",
    }));

    await waitFor(() => expect(mockPouchInstances.filter((instance) => instance.name === databaseName)).toHaveLength(2));
    await waitFor(() => expect(itemCacheHandles).toHaveLength(2));
    expect(originalDatabase.close).toHaveBeenCalled();
    expect(originalDatabase.destroy).not.toHaveBeenCalled();
    expect(mockPouchInstances.filter((instance) => instance.name === databaseName)[1].allDocs).toHaveBeenCalled();
    expect(screen.getByTestId("cache-name")).toHaveTextContent("Saved offline song");
  });

  it("does not reopen a native database after its church session is superseded", async () => {
    enableNativeSqlite();
    mockLocalItemDocs = [{ _id: "song", type: "song", name: "Saved offline song" }];
    jest.spyOn(couchDbCredentials, "isScopedCouchDbAuthEnabled").mockReturnValue(true);
    jest.spyOn(couchDbCredentials, "ensureScopedCouchDbCredential").mockResolvedValue();
    jest.spyOn(couchDbCredentials, "createScopedCouchDbFetch").mockReturnValue(jest.fn() as unknown as typeof fetch);
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      headers: { get: () => "application/json" },
      json: async () => ({ success: true, version: "test", couchDbAuthMode: "scoped" }),
    });
    const tree = (church: string, loginState = "success") => (
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({ churchId: church, database: church, loginState }) as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>
    );
    const view = render(tree("church-a"));
    await waitFor(() => expect(screen.getByTestId("has-db")).toHaveTextContent("yes"));
    const oldFeed = itemCacheHandles[0];
    // eslint-disable-next-line testing-library/no-unnecessary-act -- reproduce an error and church switch before passive recovery runs.
    act(() => {
      oldFeed.emit("error", {
        status: 500,
        name: "web_sql_went_bad",
        message: "unknown",
        error: true,
        reason: "database not open",
      });
      view.rerender(tree("church-b"));
    });

    await waitFor(() => expect(mockPouchInstances.some((instance) => instance.name === "worship-sync-church-b")).toBe(true));
    expect(mockPouchInstances.filter((instance) => instance.name === "worship-sync-church-a")).toHaveLength(1);
    view.rerender(tree("church-a"));
    await waitFor(() => expect(mockPouchInstances.filter((instance) => instance.name === "worship-sync-church-a")).toHaveLength(2));
    await waitFor(() => expect(itemCacheHandles.length).toBeGreaterThanOrEqual(3));
    expect(screen.getByTestId("cache-name")).toHaveTextContent("Saved offline song");
    view.unmount();
  });

  it("reopens the same native content database after sign-out and sign-in", async () => {
    enableNativeSqlite();
    jest.spyOn(couchDbCredentials, "isScopedCouchDbAuthEnabled").mockReturnValue(true);
    jest.spyOn(couchDbCredentials, "ensureScopedCouchDbCredential").mockResolvedValue();
    jest.spyOn(couchDbCredentials, "createScopedCouchDbFetch").mockReturnValue(jest.fn() as unknown as typeof fetch);
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      headers: { get: () => "application/json" },
      json: async () => ({ success: true, version: "test", couchDbAuthMode: "scoped" }),
    });
    mockLocalItemDocs = [{ _id: "song", type: "song", name: "Saved offline song" }];
    const tree = (loginState: string) => (
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          churchId: "relogin-church",
          database: "relogin-church",
          loginState,
        }) as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>
    );
    const view = render(tree("success"));
    await waitFor(() => expect(screen.getByTestId("cache-name")).toHaveTextContent("Saved offline song"));
    const databaseName = "worship-sync-relogin-church";
    const originalDatabase = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    const originalFeed = itemCacheHandles[0];

    // eslint-disable-next-line testing-library/no-unnecessary-act -- keep the closed-feed error and sign-out in one commit to exercise the stale-session race.
    act(() => {
      originalFeed.emit("error", {
        status: 500,
        name: "web_sql_went_bad",
        message: "unknown",
        error: true,
        reason: "database not open",
      });
      view.rerender(tree("idle"));
    });

    await waitFor(() => expect(screen.getByTestId("has-db")).toHaveTextContent("no"));
    expect(mockPouchInstances.filter((instance) => instance.name === databaseName)).toHaveLength(1);
    view.rerender(tree("success"));
    await waitFor(() => expect(mockPouchInstances.filter((instance) => instance.name === databaseName)).toHaveLength(2));
    await waitFor(() => expect(itemCacheHandles).toHaveLength(2));
    const reopenedDatabase = mockPouchInstances.filter((instance) => instance.name === databaseName)[1];
    expect(originalDatabase.close).toHaveBeenCalled();
    expect(originalDatabase.destroy).not.toHaveBeenCalled();
    expect(reopenedDatabase.allDocs).toHaveBeenCalled();
    expect(screen.getByTestId("cache-name")).toHaveTextContent("Saved offline song");
    view.unmount();
  });

  it("sets up guest mode from the bundled seed without a server session", async () => {
    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider
          value={
            createMockGlobalContext({
              loginState: "guest",
              sessionKind: null,
              database: "demo",
            }) as any
          }
        >
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider>
              <Probe />
            </ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("has-db")).toHaveTextContent("yes");
    });

    expect(screen.getByTestId("progress")).toHaveTextContent("100");
    expect(screen.getByTestId("status")).toHaveTextContent("connected");
    expect(global.fetch).not.toHaveBeenCalled();

    const seededDb = mockPouchInstances.find(
      (instance) =>
        instance.name === "worship-sync-demo-guest" &&
        instance.bulkDocs.mock.calls.length > 0,
    );
    expect(seededDb?.bulkDocs).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ _id: "ItemLists" }),
        expect.objectContaining({ _id: "offline-demo-outline" }),
      ]),
    );
  });

  it("restores pull-only Bible replication through the scoped credential transport", async () => {
    completeInitialPullAutomatically = false;
    jest.spyOn(couchDbCredentials, "isScopedCouchDbAuthEnabled").mockReturnValue(true);
    jest.spyOn(couchDbCredentials, "ensureScopedCouchDbCredential").mockResolvedValue();
    jest.spyOn(couchDbCredentials, "createScopedCouchDbFetch").mockReturnValue(jest.fn() as unknown as typeof fetch);
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ version: "test", couchDbAuthMode: "scoped" }),
    });

    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({ database: "church-a", churchId: "church-1", userId: "user-1" }) as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => expect(bibleInitialPullHandles).toHaveLength(1));
    expect(screen.getByTestId("has-bible-db")).toHaveTextContent("yes");
    expect(couchDbCredentials.ensureScopedCouchDbCredential).toHaveBeenCalled();
    const bibleInitialPull = replicationCalls.find(({ name, options }) =>
      name.includes("worship-sync-bibles") && options?.batch_size === 1000 && !options.live,
    );
    expect(bibleInitialPull).toEqual(expect.objectContaining({
      targetName: "worship-sync-bibles",
      options: { retry: true, batch_size: 1000, batches_limit: 25 },
    }));

    act(() => bibleInitialPullHandles[0].emit("complete", { ok: true }));
    await waitFor(() => expect(replicationCalls.some(({ name, targetName, options }) =>
      name.includes("worship-sync-bibles") && targetName === "worship-sync-bibles" && options?.live === true,
    )).toBe(true));
    expect(replicationCalls.filter(({ name }) => name === "worship-sync-bibles")).toHaveLength(0);
    expect(screen.getByTestId("status")).toHaveTextContent("connected");
  });

  it("keeps cached Bible access and church status after scoped Bible authorization fails", async () => {
    completeInitialPullAutomatically = false;
    jest.spyOn(couchDbCredentials, "isScopedCouchDbAuthEnabled").mockReturnValue(true);
    jest.spyOn(couchDbCredentials, "ensureScopedCouchDbCredential").mockResolvedValue();
    jest.spyOn(couchDbCredentials, "createScopedCouchDbFetch").mockReturnValue(jest.fn() as unknown as typeof fetch);
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ version: "test", couchDbAuthMode: "scoped" }),
    });

    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({ database: "church-a" }) as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => expect(bibleInitialPullHandles).toHaveLength(1));
    await act(async () => {
      bibleInitialPullHandles[0].emit("error", { status: 403, name: "forbidden" });
      await Promise.resolve();
    });
    expect(screen.getByTestId("has-bible-db")).toHaveTextContent("yes");
    expect(screen.getByTestId("status")).toHaveTextContent("connected");
    expect(screen.getByTestId("bible-progress")).toHaveTextContent("100");
  });

  it("restarts Bible pull-only replication when scoped Bible authorization returns", async () => {
    completeInitialPullAutomatically = false;
    jest.spyOn(couchDbCredentials, "isScopedCouchDbAuthEnabled").mockReturnValue(true);
    jest.spyOn(couchDbCredentials, "ensureScopedCouchDbCredential").mockResolvedValue();
    jest.spyOn(couchDbCredentials, "createScopedCouchDbFetch").mockReturnValue(jest.fn() as unknown as typeof fetch);
    const credentialListeners: Array<(update: any) => void> = [];
    jest.spyOn(couchDbCredentials, "subscribeToCouchDbCredentialUpdates").mockImplementation((listener) => {
      credentialListeners.push(listener);
      return () => {
        const index = credentialListeners.indexOf(listener);
        if (index >= 0) credentialListeners.splice(index, 1);
      };
    });
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ version: "test", couchDbAuthMode: "scoped" }),
    });

    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({ database: "church-a", churchId: "church-1", userId: "user-1" }) as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => expect(bibleInitialPullHandles).toHaveLength(1));
    expect(credentialListeners).toHaveLength(1);
    await act(async () => {
      bibleInitialPullHandles[0].emit("error", { status: 403, name: "forbidden" });
      await Promise.resolve();
    });
    expect(bibleInitialPullHandles[0].cancel).toHaveBeenCalled();
    expect(screen.getByTestId("has-bible-db")).toHaveTextContent("yes");
    expect(screen.getByTestId("status")).toHaveTextContent("connected");

    const publishCredentialUpdate = (authorizedDatabases: string[]) => credentialListeners[0]?.({
      scope: { churchId: "church-1", accountId: "user-1", databaseKey: "church-a" },
      authorizedDatabases,
      expiresAt: Date.now() + 60_000,
      includeBoardDatabase: false,
    });
    act(() => publishCredentialUpdate(["worship-sync-church-a"]));
    expect(credentialListeners).toHaveLength(1);
    expect(bibleInitialPullHandles).toHaveLength(1);
    act(() => publishCredentialUpdate(["worship-sync-church-a", "worship-sync-bibles"]));
    expect(credentialListeners).toHaveLength(1);
    await waitFor(() => expect(bibleInitialPullHandles).toHaveLength(2));
    expect(screen.getByTestId("has-bible-db")).toHaveTextContent("yes");
    expect(screen.getByTestId("status")).toHaveTextContent("connected");
    expect(replicationCalls.filter(({ name }) => name.includes("worship-sync-bibles"))).toHaveLength(2);
  });
  it("skips both database initializations without starting session retries", async () => {
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("skip-databases");
    renderAuthenticatedStartup();

    await waitFor(() => expect(screen.getByTestId("startup-stage")).toHaveTextContent("idle"));
    expect(mockPouchInstances).toHaveLength(0);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(screen.getByTestId("has-db")).toHaveTextContent("no");
    expect(startupDiagnostics.recordStartupDiagnostic).toHaveBeenCalledWith(
      "startup",
      "database-plan",
      expect.objectContaining({
        mode: "skip-databases",
        content: false,
        bible: false,
        contentInitialPullBatchSize: 150,
        contentInitialPullBatchesLimit: 15,
        bibleInitialPullBatchSize: 1000,
        bibleInitialPullBatchesLimit: 25,
      }),
    );
  });

  it("initializes content only with the original baseline settings", async () => {
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("content-only");
    resolveCouchSession();
    renderAuthenticatedStartup();

    await waitFor(() => expect(replicationCalls).toHaveLength(1));
    expect(replicationCalls[0].name).not.toContain("bibles");
    expect(replicationCalls[0].options).toEqual(expect.objectContaining({
      batch_size: 150,
      batches_limit: 15,
      selector: { _id: { $ne: "media" } },
    }));
    await waitFor(() => expect(screen.getByTestId("startup-stage")).toHaveTextContent("completed"));
    expect(startupDiagnostics.recordStartupDiagnostic).not.toHaveBeenCalledWith(
      "startup",
      "application.ready",
      expect.anything(),
    );
  });

  it("runs a full content pull without hydrating the cache or starting live consumers", async () => {
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("replication-only");
    resolveCouchSession();
    renderAuthenticatedStartup();

    await waitFor(() => expect(replicationCalls).toHaveLength(1));
    expect(replicationCalls[0].options).toEqual(expect.objectContaining({
      batch_size: 150,
      batches_limit: 15,
      selector: { _id: { $ne: "media" } },
    }));
    await waitFor(() => expect(screen.getByTestId("startup-stage")).toHaveTextContent("completed"));

    const localContentDb = mockPouchInstances.find(({ name }) => name === "worship-sync-startup-test-church");
    expect(localContentDb?.allDocs).not.toHaveBeenCalled();
    expect(localContentDb?.sync).not.toHaveBeenCalled();
    expect(mockPouchInstances.some(({ name }) => name.includes("bibles"))).toBe(false);
    expect(startupDiagnostics.recordStartupDiagnostic).toHaveBeenCalledWith(
      "redux",
      "item-cache-subscriber.skipped",
      { mode: "replication-only" },
    );
  });

  it("initializes Bible only when its authenticated database session is ready", async () => {
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("bible-only");
    resolveCouchSession();
    renderAuthenticatedStartup();

    await waitFor(() => expect(replicationCalls).toHaveLength(1));
    expect(replicationCalls[0].name).toContain("bibles");
    expect(replicationCalls[0].options).toEqual(expect.objectContaining({
      batch_size: 1000,
      batches_limit: 25,
    }));
    expect(mockPouchInstances.some((instance) => instance.name === "worship-sync-startup-test-church")).toBe(false);
  });

  it("passes the production settings to both initial pulls with no stored mode", async () => {
    const diagnostics = jest.requireActual<typeof startupDiagnostics>("../utils/startupDiagnostics");
    expect(sessionStorage.getItem(diagnostics.STARTUP_DIAGNOSTIC_STORAGE_KEY)).toBeNull();
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockImplementation(diagnostics.getStartupDiagnosticMode);
    resolveCouchSession();
    renderAuthenticatedStartup();

    await waitFor(() => expect(replicationCalls).toHaveLength(2));
    expect(replicationCalls.find(({ name }) => !name.includes("bibles"))?.options).toMatchObject({
      batch_size: 150, batches_limit: 15, selector: { _id: { $ne: "media" } },
    });
    expect(replicationCalls.find(({ name }) => name.includes("bibles"))?.options).toMatchObject({
      batch_size: 1000, batches_limit: 25,
    });
  });

  it("uses the native human bearer when preparing a legacy database session", async () => {
    enableNativeSqlite();
    jest.mocked(runtimeEnvironment.usesHumanBearerAuthentication).mockReturnValue(true);
    jest.spyOn(authStorage, "getHumanApiToken").mockReturnValue("native-session-token");
    resolveCouchSession();
    renderAuthenticatedStartup();

    await waitFor(() => expect(replicationCalls.length).toBeGreaterThan(0));

    const sessionRequest = (global.fetch as jest.Mock).mock.calls.find(([url]) =>
      String(url).endsWith("api/getDbSession"),
    );
    expect(sessionRequest?.[1]?.headers).toEqual(
      expect.objectContaining({ Authorization: "Bearer native-session-token" }),
    );
  });

  it("uses smaller native SQLite budgets for content, Bible, and live sync", async () => {
    enableNativeSqlite();
    resolveCouchSession();
    renderAuthenticatedStartup();

    await waitFor(() => expect(replicationCalls).toHaveLength(2));
    expect(replicationCalls.find(({ name }) => !name.includes("bibles"))?.options).toMatchObject({
      batch_size: 20,
      batches_limit: 2,
      selector: { _id: { $ne: "media" } },
    });
    expect(replicationCalls.find(({ name }) => name.includes("bibles"))?.options).toMatchObject({
      batch_size: 64,
      batches_limit: 1,
    });
    await waitFor(() => expect(liveSyncOptions.some(({ batch_size }) => batch_size === 16)).toBe(true));
    expect(liveSyncOptions).toEqual(expect.arrayContaining([
      expect.objectContaining({ batch_size: 16, batches_limit: 1 }),
    ]));
    expect(startupDiagnostics.recordStartupDiagnostic).toHaveBeenCalledWith(
      "startup",
      "database-plan",
      expect.objectContaining({
        nativeSqlite: true,
        contentInitialPullBatchSize: 20,
        contentInitialPullBatchesLimit: 2,
        bibleInitialPullBatchSize: 64,
        bibleInitialPullBatchesLimit: 1,
      }),
    );
  });

  it("waits for content's initial pull before opening the Bible database in sequential mode", async () => {
    jest.mocked(runtimeEnvironment.isCapacitorNative).mockReturnValue(false);
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("sequential");
    resolveCouchSession();
    completeInitialPullAutomatically = false;
    let resolveItemSnapshot!: (value: unknown) => void;
    deferredLocalItemSnapshot = new Promise((resolve) => { resolveItemSnapshot = resolve; });
    renderAuthenticatedStartup();

    await waitFor(() => expect(mockPouchInstances.find(({ name }) => name === "worship-sync-startup-test-church")?.allDocs).toHaveBeenCalled());
    expect(replicationCalls).toHaveLength(0);
    expect(mockPouchInstances.some((instance) => instance.name === "worship-sync-bibles")).toBe(false);

    await act(async () => {
      resolveItemSnapshot({ update_seq: 0, rows: [] });
    });
    await waitFor(() => expect(replicationCalls).toHaveLength(1));
    expect(replicationCalls[0].name).not.toContain("bibles");
    expect(replicationCalls[0].options).toEqual(expect.objectContaining({
      batch_size: 150,
      batches_limit: 15,
    }));
    expect(mockPouchInstances.some((instance) => instance.name === "worship-sync-bibles")).toBe(false);

    await act(async () => {
      initialPullHandles[0].emit("complete", { ok: true });
    });
    await waitFor(() => expect(replicationCalls).toHaveLength(2));
    expect(replicationCalls[1].name).toContain("bibles");
    expect(replicationCalls[1].options).toEqual(expect.objectContaining({
      batch_size: 1000,
      batches_limit: 25,
    }));
    await waitFor(() => expect(screen.getByTestId("startup-stage")).toHaveTextContent("completed"));
    expect(startupDiagnostics.recordStartupDiagnostic).toHaveBeenCalledWith(
      "startup",
      "application.ready",
      expect.objectContaining({ sessionKind: "authenticated" }),
    );
  });

  it("keeps subsequent Bible synchronization active with the original settings", async () => {
    jest.mocked(runtimeEnvironment.isCapacitorNative).mockReturnValue(false);
    completeInitialPullAutomatically = false;
    resolveCouchSession();
    const { unmount } = renderAuthenticatedStartup();

    await waitFor(() => expect(bibleInitialPullHandles).toHaveLength(1));
    expect(replicationCalls.find(({ name }) => name.includes("bibles"))?.options).toEqual(
      expect.objectContaining({ batch_size: 1000, batches_limit: 25 }),
    );
    act(() => bibleInitialPullHandles[0].emit("complete", { ok: true }));
    await waitFor(() => expect(replicationCalls.some(
      ({ name, options }) => name.includes("bibles") && options?.live === true,
    )).toBe(true));
    const bibleLiveReplication = replicationCalls.find(
      ({ name, options }) => name.includes("bibles") && options?.live === true,
    )!;
    expect(bibleLiveReplication.options).toEqual(
      expect.objectContaining({ batch_size: 1000, batches_limit: 25 }),
    );

    try {
      act(() => bibleLiveReplication.handle.emit("change", { docs: [{ _id: "bible-test" }] }));
      expect(bibleLiveReplication.handle.cancel).not.toHaveBeenCalled();
      expect(replicationCalls.filter(
        ({ name, options }) => name.includes("bibles") && options?.live === true,
      )).toHaveLength(1);
    } finally {
      unmount();
    }
  });
});

describe("controller replication 413 batch policy", () => {
  beforeEach(() => {
    jest.mocked(runtimeEnvironment.isCapacitorNative).mockReturnValue(false);
    jest.mocked(runtimeEnvironment.usesHumanBearerAuthentication).mockReturnValue(false);
    mockLocalItemDocs = [];
    mockPouchInstances.length = 0;
    liveSyncHandles.length = 0;
    liveSyncBatchSizes.length = 0;
    liveSyncOwners.length = 0;
    liveSyncOptions.length = 0;
    replicationCalls.length = 0;
    initialPullHandles.length = 0;
    bibleInitialPullHandles.length = 0;
    changeFeedHandles.length = 0;
    completeInitialPullAutomatically = true;
    localPouchConstructorFailureName = null;
    verifiedCheckpointDatabaseNames.clear();
    global.fetch = jest.fn() as jest.Mock;
    (global as unknown as { BroadcastChannel: typeof BroadcastChannel }).BroadcastChannel =
      jest.fn().mockImplementation(() => ({
        close: jest.fn(),
        postMessage: jest.fn(),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
      })) as unknown as typeof BroadcastChannel;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("reduces batch sizes down to one and stops restarting at one", () => {
    const sizes = [40];
    while (canRetrySync413(sizes[sizes.length - 1])) {
      sizes.push(nextSyncBatchSize(sizes[sizes.length - 1]));
    }
    expect(sizes).toEqual([40, 20, 10, 5, 2, 1]);
    expect(canRetrySync413(1)).toBe(false);
  });

  it("restarts with smaller batches through one handle and blocks at size one", async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(liveSyncHandles).toHaveLength(1));

    for (let index = 0; index < 5; index += 1) {
      const current = liveSyncHandles[liveSyncHandles.length - 1];
      act(() => current.emit("error", { status: 413, message: "Content Too Large" }));
      await waitFor(() => expect(liveSyncHandles).toHaveLength(index + 2));
      expect(current.cancel).toHaveBeenCalledTimes(1);
    }

    const smallestBatch = liveSyncHandles[liveSyncHandles.length - 1];
    act(() => smallestBatch.emit("error", { status: 413, message: "Content Too Large" }));
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("failed"));
    expect(liveSyncHandles).toHaveLength(6);
    expect(liveSyncBatchSizes).toEqual([40, 20, 10, 5, 2, 1]);
    expect(liveSyncOptions[0]).toEqual(expect.objectContaining({
      selector: { _id: { $ne: "media" } },
    }));
    expect(smallestBatch.cancel).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("message")).toHaveTextContent("one database document is too large");
  });

  it("replaces an auth-failed live handle after renewing the session", async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(liveSyncHandles).toHaveLength(1));
    const failedHandle = liveSyncHandles[0];
    act(() => failedHandle.emit("denied", { status: 401, name: "unauthorized" }));
    await waitFor(() => expect(liveSyncHandles).toHaveLength(2));
    expect(failedHandle.cancel).toHaveBeenCalledTimes(1);
    expect(liveSyncHandles[1].cancel).not.toHaveBeenCalled();
    act(() => liveSyncHandles[1].emit("active"));
    expect(screen.getByTestId("status")).toHaveTextContent("connected");
    expect(hasSuccessfulLiveContentReplication("worship-sync-test")).toBe(false);
    act(() => liveSyncHandles[1].emit("paused"));
    await waitFor(() => expect(hasSuccessfulLiveContentReplication("worship-sync-test")).toBe(true));
  });

  it("excludes the legacy media aggregate from startup and reconnect pulls", async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(liveSyncHandles).toHaveLength(1));

    const startupPull = replicationCalls.find(({ options }) => options?.batch_size === 150);
    expect(startupPull?.options).toEqual(expect.objectContaining({
      selector: { _id: { $ne: "media" } },
    }));

    fireEvent.click(screen.getByRole("button", { name: "Pull" }));
    await waitFor(() => expect(replicationCalls.filter(({ options }) => options?.retry === false)).toHaveLength(1));
    expect(replicationCalls.find(({ options }) => options?.retry === false)?.options).toEqual(expect.objectContaining({
      selector: { _id: { $ne: "media" } },
    }));
  });

  it("does not expose initial content replication as complete until its successful pull settles", async () => {
    completeInitialPullAutomatically = false;
    (global.fetch as jest.Mock).mockResolvedValue({
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    const databaseName = "worship-sync-test";
    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => expect(initialPullHandles.length).toBeGreaterThan(0));
    expect(hasSuccessfulInitialContentReplication(databaseName)).toBe(false);
    expect(hasSuccessfulLiveContentReplication(databaseName)).toBe(false);
    expect(screen.getByTestId("has-db")).toHaveTextContent("yes");
    act(() => initialPullHandles.at(-1)!.emit("change", { pending: 12, docs: [{ _id: "song" }] }));
    expect(screen.getByTestId("progress")).toHaveTextContent("0");
    act(() => initialPullHandles.at(-1)!.emit("change", { pending: 0, docs: [{ _id: "song" }] }));
    expect(screen.getByTestId("progress")).toHaveTextContent("99");
    expect(screen.getByTestId("bootstrap-ready")).toHaveTextContent("no");
    act(() => initialPullHandles.at(-1)!.emit("paused", { status: 0, message: "offline" }));
    expect(screen.getByTestId("bootstrap-ready")).toHaveTextContent("no");
    act(() => initialPullHandles[initialPullHandles.length - 1].emit("complete"));
    await waitFor(() => {
      expect(hasSuccessfulInitialContentReplication(databaseName)).toBe(true);
    });
    expect(hasSuccessfulLiveContentReplication(databaseName)).toBe(false);
    expect(screen.getByTestId("bootstrap-ready")).toHaveTextContent("yes");
    await waitFor(() => expect(liveSyncHandles.length).toBeGreaterThan(0));
    act(() => liveSyncHandles.at(-1)!.emit("paused"));
    await waitFor(() => expect(hasSuccessfulLiveContentReplication(databaseName)).toBe(true));
    const localDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    await expect(localDb.get("_local/worship-sync-initial-content-replication-v1")).resolves.toEqual(
      expect.objectContaining({
        localDatabaseName: databaseName,
        sourceDatabaseName: databaseName,
        complete: true,
      }),
    );
  });

  it("does not treat a saved offline checkpoint as a successful live pull", async () => {
    completeInitialPullAutomatically = false;
    verifiedCheckpointDatabaseNames.add("worship-sync-startup-test-church");
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          database: "startup-test-church",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => expect(initialPullHandles.length).toBeGreaterThan(0));
    const databaseName = "worship-sync-startup-test-church";
    expect(hasSuccessfulInitialContentReplication(databaseName)).toBe(true);
    expect(hasSuccessfulLiveContentReplication(databaseName)).toBe(false);

    act(() => initialPullHandles.at(-1)!.emit("complete"));
    await waitFor(() => expect(liveSyncHandles.length).toBeGreaterThan(0));
    expect(hasSuccessfulLiveContentReplication(databaseName)).toBe(false);
    act(() => liveSyncHandles.at(-1)!.emit("paused"));
    await waitFor(() => expect(hasSuccessfulLiveContentReplication(databaseName)).toBe(true));
  });

  it("bounds expensive content initial-pull writes and marks diagnostics complete only after a checkpoint", async () => {
    completeInitialPullAutomatically = false;
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("normal");
    jest.mocked(startupDiagnostics.isStartupDiagnosticsActive).mockReturnValue(true);
    const databaseName = "worship-sync-startup-test-church";
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          database: "startup-test-church",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => expect(initialPullHandles.length).toBeGreaterThan(0));
    const localDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    localDb.originalBulkDocs.mockImplementation(async () => []);
    const docs = Array.from({ length: 8 }, (_, index) => {
      const ids = Array.from({ length: 1000 }, (_, depth) => `history-${depth}-${index}`);
      return {
        _id: "complex-document",
        _rev: `1000-revision-${index}`,
        _revisions: { start: 1000, ids },
        type: "credits",
        body: `content-${index}`,
      };
    });

    let result: unknown[] = [];
    await act(async () => {
      result = await localDb.bulkDocs({ docs, new_edits: false });
    });

    expect(localDb.originalBulkDocs).toHaveBeenCalledTimes(2);
    expect(localDb.originalBulkDocs.mock.calls.map(([request]) =>
      (request as { docs: unknown[] }).docs.length)).toEqual([4, 4]);
    expect(result).toEqual([]);
    expect(getReplicationDiagnosticsSnapshot(true).expensiveBatches.at(-1)?.outcome)
      .toBe("writes-complete");

    act(() => initialPullHandles.at(-1)!.emit("checkpoint", { checkpoint: "local-sequence" }));
    expect(getReplicationDiagnosticsSnapshot(true).expensiveBatches.at(-1)?.outcome)
      .toBe("complete");
    expect(getReplicationDiagnosticsSnapshot(true).boundedWriteStatistics.transactions)
      .toBeGreaterThanOrEqual(2);
    view.unmount();
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("off");
    jest.mocked(startupDiagnostics.isStartupDiagnosticsActive).mockReturnValue(false);
  });

  it("keeps a replacement pull's checkpoint token isolated from a retired pull", async () => {
    completeInitialPullAutomatically = false;
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("normal");
    jest.mocked(startupDiagnostics.isStartupDiagnosticsActive).mockReturnValue(true);
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    const renderForChurch = (church: string) => (
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId: church,
          database: church,
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>
    );
    const view = render(renderForChurch("checkpoint-a"));
    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    const pullA = initialPullHandles[0];
    const dbA = mockPouchInstances.find((instance) => instance.name === "worship-sync-checkpoint-a")!;
    let resumeFirstWrite!: (rows: unknown[]) => void;
    dbA.originalBulkDocs.mockImplementationOnce(() => new Promise((resolve) => {
      resumeFirstWrite = resolve;
    }));
    const docs = Array.from({ length: 8 }, (_, index) => ({
      _id: "shared-document-id",
      _rev: `1000-a-${index}`,
      _revisions: { start: 1000, ids: Array.from({ length: 1000 }, (_, depth) => `a-${depth}-${index}`) },
    }));
    act(() => pullA.emit("checkpoint", { start_next_batch: "sequence-a" }));
    let pendingWriteA!: Promise<unknown[]>;
    act(() => { pendingWriteA = dbA.bulkDocs({ docs, new_edits: false }); });
    await waitFor(() => expect(dbA.originalBulkDocs).toHaveBeenCalledTimes(1));

    view.rerender(renderForChurch("checkpoint-b"));
    await waitFor(() => expect(initialPullHandles).toHaveLength(2));
    const pullB = initialPullHandles[1];
    const dbB = mockPouchInstances.find((instance) => instance.name === "worship-sync-checkpoint-b")!;
    act(() => pullB.emit("checkpoint", { start_next_batch: "sequence-b" }));
    await act(async () => {
      await dbB.bulkDocs({
        docs: docs.map((doc) => ({ ...doc, _rev: doc._rev.replace("a-", "b-") })),
        new_edits: false,
      });
    });
    expect(getReplicationDiagnosticsSnapshot(true).expensiveBatches.at(-1)?.outcome)
      .toBe("writes-complete");

    await act(async () => {
      resumeFirstWrite([]);
      await pendingWriteA;
    });
    expect(dbA.originalBulkDocs).toHaveBeenCalledTimes(2);
    act(() => {
      pullA.emit("checkpoint", { checkpoint: "sequence-a" });
      pullA.emit("complete", { ok: true });
    });
    expect(getReplicationDiagnosticsSnapshot(true).expensiveBatches.at(-1)?.outcome)
      .toBe("writes-complete");

    act(() => pullB.emit("checkpoint", { checkpoint: "sequence-b" }));
    expect(getReplicationDiagnosticsSnapshot(true).expensiveBatches.at(-1)?.outcome)
      .toBe("complete");
    view.unmount();
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("off");
    jest.mocked(startupDiagnostics.isStartupDiagnosticsActive).mockReturnValue(false);
  });

  it("keeps a previously verified local database ready while the server is unavailable", async () => {
    completeInitialPullAutomatically = false;
    verifiedCheckpointDatabaseNames.add("worship-sync-offline-ready");
    (global.fetch as jest.Mock).mockResolvedValue({
      headers: { get: () => "application/json" },
      json: async () => ({ success: false }),
    });
    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider
          value={createMockGlobalContext({ database: "offline-ready" }) as any}
        >
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("bootstrap-ready")).toHaveTextContent("yes");
    });
    expect(screen.getByTestId("progress")).toHaveTextContent("100");
    expect(screen.getByTestId("has-db")).toHaveTextContent("yes");
    expect(initialPullHandles).toHaveLength(0);
  });

  it("exposes failed initial replication results without granting readiness", async () => {
    completeInitialPullAutomatically = false;
    (global.fetch as jest.Mock).mockResolvedValue({
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => expect(initialPullHandles.length).toBeGreaterThan(0));
    act(() =>
      initialPullHandles.at(-1)!.emit("complete", {
        ok: false,
        errors: [{ status: 500, name: "server_error" }],
      }),
    );

    expect(screen.getByTestId("bootstrap-ready")).toHaveTextContent("no");
    expect(screen.getByTestId("startup-failure")).toHaveTextContent("replication");
    expect(screen.getByTestId("startup-stage")).toHaveTextContent("failed");
    expect(liveSyncHandles).toHaveLength(0);
  });

  it("exposes a terminal local database initialization failure", async () => {
    localPouchConstructorFailureName = "worship-sync-local-failure";
    (global.fetch as jest.Mock).mockResolvedValue({
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider
          value={createMockGlobalContext({ database: "local-failure" }) as any}
        >
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("startup-failure")).toHaveTextContent(
        "local-storage",
      );
    });
    expect(screen.getByTestId("startup-stage")).toHaveTextContent("failed");
    expect(screen.getByTestId("progress")).toBeEmptyDOMElement();
    expect(screen.getByTestId("failure-message")).toHaveTextContent("Check that browser storage is available");
  });

  it("keeps automatic server retries going before exposing a recovery action", async () => {
    jest.useFakeTimers();
    (global.fetch as jest.Mock).mockResolvedValue({
      headers: { get: () => "application/json" },
      json: async () => ({ success: false }),
    });
    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await act(async () => {
      await jest.runAllTimersAsync();
    });
    expect(global.fetch).toHaveBeenCalledTimes(7);
    expect(screen.getByTestId("startup-failure")).toHaveTextContent(
      "server-connection",
    );
    expect(screen.getByTestId("message")).toHaveTextContent(
      "couldn't connect to the server after 5 retries",
    );
  });

  it("keeps the initial session backoff instead of restarting when status becomes retrying", async () => {
    jest.useFakeTimers();
    global.fetch = jest.fn((input: RequestInfo | URL) => {
      if (String(input).endsWith("api/version")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ version: "test", couchDbAuthMode: "legacy" }),
        } as Response);
      }
      return Promise.resolve({
        ok: false,
        status: 401,
        headers: { get: () => "application/json" },
        json: async () => ({ success: false, failureKind: "authentication" }),
      } as unknown as Response);
    }) as jest.Mock;
    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("status")).toHaveTextContent("retrying");
    await act(async () => {
      await jest.advanceTimersByTimeAsync(9_999);
    });
    expect(global.fetch).toHaveBeenCalledTimes(2);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(1);
    });
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(3));
  });

  it("identifies exhausted session authentication failures separately from network failures", async () => {
    jest.useFakeTimers();
    (global.fetch as jest.Mock).mockResolvedValue({
      headers: { get: () => "application/json" },
      json: async () => ({ success: false, failureKind: "authentication" }),
    });
    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await act(async () => {
      await jest.runAllTimersAsync();
    });
    expect(global.fetch).toHaveBeenCalledTimes(7);
    expect(screen.getByTestId("startup-failure")).toHaveTextContent(
      "authentication",
    );
    expect(screen.getByTestId("message")).toHaveTextContent(
      "couldn't verify its database session",
    );
  });

  it.each(["cancelled", "failed"])("does not enable bootstrap defaults after a %s initial pull", async (outcome) => {
    completeInitialPullAutomatically = false;
    (global.fetch as jest.Mock).mockResolvedValue({ headers: { get: () => "application/json" }, json: async () => ({ success: true }) });
    render(<Provider store={store}><GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
      <MemoryRouter initialEntries={["/controller"]}><ControllerInfoProvider><Probe /></ControllerInfoProvider></MemoryRouter>
    </GlobalInfoContext.Provider></Provider>);
    await waitFor(() => expect(initialPullHandles.length).toBeGreaterThan(0));
    act(() => initialPullHandles.at(-1)!.emit("complete", outcome === "cancelled" ? { status: "cancelled" } : { ok: false, errors: [{ status: 500 }] }));
    expect(screen.getByTestId("bootstrap-ready")).toHaveTextContent("no");
    expect(liveSyncHandles).toHaveLength(0);
  });

  it("ignores a previous church's delayed initial pull", async () => {
    completeInitialPullAutomatically = false;
    (global.fetch as jest.Mock).mockResolvedValue({ headers: { get: () => "application/json" }, json: async () => ({ success: true }) });
    const tree = (church: string) => <Provider store={store}><GlobalInfoContext.Provider value={createMockGlobalContext({ churchId: church, database: church }) as any}>
      <MemoryRouter initialEntries={["/controller"]}><ControllerInfoProvider><Probe /></ControllerInfoProvider></MemoryRouter>
    </GlobalInfoContext.Provider></Provider>;
    const view = render(tree("a"));
    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    const oldPull = initialPullHandles[0];
    view.rerender(tree("b"));
    await waitFor(() => expect(initialPullHandles).toHaveLength(2));
    act(() => oldPull.emit("complete", { ok: true }));
    expect(screen.getByTestId("bootstrap-ready")).toHaveTextContent("no");
    expect(liveSyncHandles).toHaveLength(0);
    act(() => initialPullHandles[1].emit("complete", { ok: true }));
    await waitFor(() => expect(screen.getByTestId("bootstrap-ready")).toHaveTextContent("yes"));
    expect(liveSyncOwners).toEqual(["worship-sync-b"]);
  });

  it("does not resume an old church sync after renewal finishes", async () => {
    let resolveOldRenewal!: (response: unknown) => void;
    const oldRenewal = new Promise((resolve) => { resolveOldRenewal = resolve; });
    let resolveNewChurchSession!: (response: unknown) => void;
    const newChurchSession = new Promise((resolve) => { resolveNewChurchSession = resolve; });
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ version: "test", couchDbAuthMode: "legacy" }),
      })
      .mockResolvedValueOnce({
        headers: { get: () => "application/json" },
        json: async () => ({ success: true }),
      })
      .mockReturnValueOnce(oldRenewal)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ version: "test", couchDbAuthMode: "legacy" }),
      })
      .mockReturnValueOnce(newChurchSession)
      .mockResolvedValue({
        headers: { get: () => "application/json" },
        json: async () => ({ success: true }),
      });
    const renderForChurch = (church: string) => (
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({ database: church }) as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>
    );
    const view = render(renderForChurch("church-a"));
    await waitFor(() => expect(liveSyncHandles).toHaveLength(1));

    act(() => liveSyncHandles[0].emit("denied", { status: 401, name: "unauthorized" }));
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(3));
    view.rerender(renderForChurch("church-b"));
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(5));

    resolveOldRenewal({
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    await act(async () => { await oldRenewal; await Promise.resolve(); });
    expect(liveSyncOwners.filter((owner) => owner === "worship-sync-church-a")).toHaveLength(1);

    resolveNewChurchSession({
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    await act(async () => { await newChurchSession; await Promise.resolve(); });
    await waitFor(() => expect(liveSyncOwners).toContain("worship-sync-church-b"));

    expect(liveSyncHandles).toHaveLength(2);
    expect(liveSyncBatchSizes).toEqual([40, 40]);
  });

  it("cancels a scheduled church retry before teardown and keeps the next church independent", async () => {
    jest.useFakeTimers();
    jest.spyOn(console, "error").mockImplementation(() => {});
    let startedOldCleanup!: () => void;
    const oldCleanupStarted = new Promise<void>(resolve => { startedOldCleanup = resolve; });
    const oldDb = {
      name: "worship-sync-church-a",
      allDocs: jest.fn(async () => {
        startedOldCleanup();
        throw new Error("temporary cleanup scan failure");
      }),
      destroy: jest.fn().mockResolvedValue(undefined),
    } as unknown as PouchDB.Database;
    scheduleSongV2CleanupMaintenance(oldDb, true);
    await oldCleanupStarted;
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    expect(jest.getTimerCount()).toBe(1);

    cancelSongV2CleanupMaintenance(oldDb);
    await oldDb.destroy();
    const oldDatabaseCalls = (oldDb.allDocs as jest.Mock).mock.calls.length;
    await jest.advanceTimersByTimeAsync(300_000);
    expect(oldDb.destroy).toHaveBeenCalledTimes(1);
    expect(oldDb.allDocs).toHaveBeenCalledTimes(oldDatabaseCalls);

    const newDb = {
      name: "worship-sync-church-b",
      allDocs: jest.fn().mockResolvedValue({ rows: [] }),
      destroy: jest.fn().mockResolvedValue(undefined),
    } as unknown as PouchDB.Database;
    scheduleSongV2CleanupMaintenance(newDb, true);
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    expect(newDb.allDocs).toHaveBeenCalledTimes(2);
    expect(oldDb.allDocs).toHaveBeenCalledTimes(oldDatabaseCalls);
    jest.useRealTimers();
  });

  it("does not continue in-flight cleanup after the original database is torn down", async () => {
    jest.useFakeTimers();
    let started!: () => void;
    const operationStarted = new Promise<void>(resolve => { started = resolve; });
    let finishEnumeration!: (result: { rows: [] }) => void;
    const enumeration = new Promise<{ rows: [] }>(resolve => { finishEnumeration = resolve; });
    const oldDb = {
      name: "worship-sync-church-a-in-flight",
      allDocs: jest.fn(() => {
        started();
        return enumeration;
      }),
      destroy: jest.fn().mockResolvedValue(undefined),
    } as unknown as PouchDB.Database;
    scheduleSongV2CleanupMaintenance(oldDb, true);
    await operationStarted;

    cancelSongV2CleanupMaintenance(oldDb);
    await oldDb.destroy();
    finishEnumeration({ rows: [] });
    for (let index = 0; index < 10; index += 1) await Promise.resolve();

    expect(oldDb.allDocs).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
  });

  it("does not restart sync when auth recovery finishes after provider unmount", async () => {
    let resolveRenewal!: (response: unknown) => void;
    const renewal = new Promise((resolve) => { resolveRenewal = resolve; });
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ version: "test", couchDbAuthMode: "legacy" }),
      })
      .mockResolvedValueOnce({
        headers: { get: () => "application/json" },
        json: async () => ({ success: true }),
      })
      .mockReturnValueOnce(renewal);
    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(liveSyncHandles).toHaveLength(1));
    act(() => liveSyncHandles[0].emit("denied", { status: 401, name: "unauthorized" }));
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(3));
    view.unmount();

    resolveRenewal({
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    await act(async () => { await renewal; await Promise.resolve(); });

    expect(liveSyncHandles).toHaveLength(1);
  });
});
