import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider, useSelector } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import store from "../store/store";
import ControllerInfoProvider, {
  canRetrySync413,
  cancelSongV2CleanupMaintenance,
  ControllerInfoContext,
  nextSyncBatchSize,
  scheduleSongV2CleanupMaintenance,
} from "./controllerInfo";
import { GlobalInfoContext } from "./globalInfo";
import { createMockGlobalContext } from "../test/mocks";
import { hasSuccessfulInitialContentReplication } from "../utils/contentReplicationActivity";
import * as couchDbCredentials from "../utils/couchDbCredentials";
import * as runtimeEnvironment from "../utils/environment";

const mockPouchInstances: Array<{
  name: string;
  adapter: string;
  info: jest.Mock;
  close: jest.Mock;
  get: jest.Mock;
  put: jest.Mock;
  destroy: jest.Mock;
  bulkDocs: jest.Mock;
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
let completeInitialPullAutomatically = true;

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
    const localDocs = new Map<string, Record<string, unknown>>();
    const instance = {
      name,
      adapter: "cordova-sqlite",
      info: jest.fn(async () => ({ db_name: name, doc_count: mockLocalItemDocs.length, update_seq: 0 })),
      get: jest.fn(async (id: string) => {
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
      bulkDocs: jest.fn().mockResolvedValue([]),
      allDocs: jest.fn().mockImplementation(async () => ({ update_seq: 0, rows: mockLocalItemDocs.map((doc) => ({ doc })) })),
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
          if (options?.batch_size === 150) initialPullHandles.push(handle);
          if (options?.batch_size === 1000 && !options.live) bibleInitialPullHandles.push(handle);
          return handle;
        }),
      },
      changes: jest.fn(() => {
        const handle = createSyncHandle();
        itemCacheHandles.push(handle);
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
      <button type="button" onClick={() => context?.pullFromRemote()}>Pull</button>
    </div>
  );
};

describe("ControllerInfoProvider", () => {
  beforeEach(() => {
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
    completeInitialPullAutomatically = true;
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
    act(() => feed.emit("change", { seq: 1, id: "song", doc: { _id: "song", type: "song", name: "Local edit" } }));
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
});

describe("controller replication 413 batch policy", () => {
  beforeEach(() => {
    mockLocalItemDocs = [];
    mockPouchInstances.length = 0;
    liveSyncHandles.length = 0;
    liveSyncBatchSizes.length = 0;
    liveSyncOwners.length = 0;
    liveSyncOptions.length = 0;
    replicationCalls.length = 0;
    initialPullHandles.length = 0;
    bibleInitialPullHandles.length = 0;
    completeInitialPullAutomatically = true;
    global.fetch = jest.fn() as jest.Mock;
    (global as unknown as { BroadcastChannel: typeof BroadcastChannel }).BroadcastChannel =
      jest.fn().mockImplementation(() => ({
        close: jest.fn(),
        postMessage: jest.fn(),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
      })) as unknown as typeof BroadcastChannel;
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
    expect(screen.getByTestId("has-db")).toHaveTextContent("yes");
    act(() => initialPullHandles.at(-1)!.emit("change", { pending: 0 }));
    expect(screen.getByTestId("progress")).toHaveTextContent("100");
    expect(screen.getByTestId("bootstrap-ready")).toHaveTextContent("no");
    act(() => initialPullHandles.at(-1)!.emit("paused", { status: 0, message: "offline" }));
    expect(screen.getByTestId("bootstrap-ready")).toHaveTextContent("no");
    act(() => initialPullHandles[initialPullHandles.length - 1].emit("complete"));
    await waitFor(() => {
      expect(hasSuccessfulInitialContentReplication(databaseName)).toBe(true);
    });
    expect(screen.getByTestId("bootstrap-ready")).toHaveTextContent("yes");
    const localDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    await expect(localDb.get("_local/worship-sync-initial-content-replication-v1")).resolves.toEqual(
      expect.objectContaining({
        localDatabaseName: databaseName,
        sourceDatabaseName: databaseName,
        complete: true,
      }),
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
