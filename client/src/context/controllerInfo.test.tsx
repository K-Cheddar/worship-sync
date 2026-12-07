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
} from "./controllerInfo";
import { GlobalInfoContext } from "./globalInfo";
import { createMockGlobalContext } from "../test/mocks";
import {
  hasSuccessfulInitialContentReplication,
  hasSuccessfulLiveContentReplication,
} from "../utils/contentReplicationActivity";
import * as startupDiagnostics from "../utils/startupDiagnostics";
import { getReplicationDiagnosticsSnapshot } from "../utils/replicationDiagnostics";
import { setTestLockManager, TestLockManager } from "../test/mocks/lockManager";
import {
  beginLocalDatabaseCleanup,
  getPendingLocalDatabaseCleanup,
  withExclusiveLocalDatabaseLock,
} from "../utils/localDatabaseOwnership";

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
  get: jest.Mock;
  close: jest.Mock;
  info: jest.Mock;
  put: jest.Mock;
  destroy: jest.Mock;
  bulkDocs: jest.Mock;
  originalBulkDocs: jest.Mock;
  allDocs: jest.Mock;
  changes: jest.Mock;
  sync: jest.Mock;
  replicate: { to: jest.Mock };
  constructorOptions: Record<string, unknown>;
}> = [];
let mockLocalItemDocs: Array<Record<string, unknown>> = [];
const liveSyncHandles: Array<{
  cancel: jest.Mock;
  emit: (event: string, value?: any) => void;
}> = [];
const liveSyncBatchSizes: number[] = [];
const liveSyncOwners: string[] = [];
const liveSyncOptions: Array<Record<string, unknown>> = [];
const replicationCalls: Array<{ name: string; options?: Record<string, unknown> }> = [];
const abandonedRecoveryCalls: Array<{
  databaseName: string;
  remoteName: string;
  options?: Record<string, unknown>;
  handle: ReturnType<typeof createSyncHandle>;
}> = [];
const initialPullHandles: Array<{
  cancel: jest.Mock;
  emit: (event: string, value?: any) => void;
}> = [];
const changeFeedHandles: Array<{
  databaseName: string;
  emit: (event: string, value?: any) => void;
}> = [];
let completeInitialPullAutomatically = true;
let completeAbandonedCleanupAutomatically = true;
let abandonedRecoveryCompletionValue: Record<string, unknown> | null = null;
let localPouchConstructorFailureName: string | null = null;
let remotePouchConstructorFailureDatabaseName: string | null = null;
let deferredLocalItemSnapshot: Promise<unknown> | null = null;
let deferredLocalDatabaseInfo: Promise<unknown> | null = null;
let deferredLocalDatabaseInfoName: string | null = null;
let deferredAbandonedRemoteInitialization: Promise<unknown> | null = null;
let deferredAbandonedRemoteDatabaseName: string | null = null;
const verifiedCheckpointDatabaseNames = new Set<string>();
const mockLocalDocsByName = new Map<string, Map<string, Record<string, unknown>>>();

const clearLocalDatabaseCleanupMarkers = () => {
  const prefix = "worship-sync:local-db-cleanup:v1:";
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(prefix)) localStorage.removeItem(key);
  }
};

const createSyncHandle = (completeAfterSetup = false, completionValue: unknown = {}) => {
  const listeners = new Map<string, Set<(value?: any) => void>>();
  let handle: {
    cancel: jest.Mock;
    catch: jest.Mock;
    then: jest.Mock;
    on: jest.Mock;
    removeListener: jest.Mock;
    emit: (event: string, value?: any) => void;
  };
  handle = {
    cancel: jest.fn(),
    catch: jest.fn((handler?: (reason: unknown) => unknown) => Promise.resolve().catch(handler)),
    then: jest.fn((resolve?: (value: unknown) => unknown, reject?: (error: unknown) => unknown) => {
      handle.on("complete", (value?: any) => resolve?.(value));
      handle.on("error", (error: unknown) => reject?.(error));
      return handle;
    }),
    on: jest.fn((event: string, listener: (value?: any) => void) => {
      const eventListeners = listeners.get(event) ?? new Set();
      eventListeners.add(listener);
      listeners.set(event, eventListeners);
      if (event === "complete" && completeAfterSetup) {
        setTimeout(() => listener(completionValue), 0);
      }
      return handle;
    }),
    removeListener: jest.fn((event: string, listener: (value?: any) => void) => {
      listeners.get(event)?.delete(listener);
      return handle;
    }),
    emit: (event: string, value?: any) => {
      listeners.get(event)?.forEach((listener) => listener(value));
    },
  };
  return handle;
};

const mockCouchSessionFetch = (ownerKey?: string) => {
  (global.fetch as jest.Mock).mockImplementation(async (_input, init) => {
    const requestHeaders = (init as RequestInit | undefined)?.headers as
      | Record<string, string>
      | undefined;
    const responseOwnerKey = ownerKey ?? requestHeaders?.["X-WorshipSync-Database-Owner"];
    return {
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ success: true, ownerKey: responseOwnerKey }),
    };
  });
};

jest.mock("pouchdb-browser", () => {
  const PouchDBMock = jest.fn().mockImplementation((name: string, constructorOptions: Record<string, unknown> = {}) => {
    if (name === localPouchConstructorFailureName) {
      throw new Error("Local PouchDB initialization failed");
    }
    if (
      remotePouchConstructorFailureDatabaseName &&
      name !== remotePouchConstructorFailureDatabaseName &&
      name.includes(remotePouchConstructorFailureDatabaseName)
    ) {
      throw new Error("Remote PouchDB initialization failed");
    }
    const localDocs = name.includes("storage-recovery-")
      ? mockLocalDocsByName.get(name) ?? new Map<string, Record<string, unknown>>()
      : new Map<string, Record<string, unknown>>();
    if (name.includes("storage-recovery-")) mockLocalDocsByName.set(name, localDocs);
    const originalBulkDocs = jest.fn().mockResolvedValue([]);
    const instance = {
      name,
      constructorOptions,
      close: jest.fn().mockResolvedValue(undefined),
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
      info: jest.fn().mockImplementation(() =>
        deferredAbandonedRemoteInitialization &&
        deferredAbandonedRemoteDatabaseName &&
        name !== deferredAbandonedRemoteDatabaseName &&
        name.includes(deferredAbandonedRemoteDatabaseName)
          ? deferredAbandonedRemoteInitialization
          : deferredLocalDatabaseInfo && (!deferredLocalDatabaseInfoName || deferredLocalDatabaseInfoName === name)
          ? deferredLocalDatabaseInfo
          : Promise.resolve({ db_name: name, doc_count: 0 }),
      ),
      put: jest.fn(async (doc: Record<string, unknown>) => {
        const stored = { ...doc, _rev: "1-local" };
        localDocs.set(String(doc._id), stored);
        return { ok: true, id: doc._id, rev: "1-local" };
      }),
      destroy: jest.fn().mockResolvedValue(undefined),
      bulkDocs: originalBulkDocs,
      originalBulkDocs,
      allDocs: jest.fn().mockImplementation(() => deferredLocalItemSnapshot ?? Promise.resolve({ update_seq: 0, rows: mockLocalItemDocs.map((doc) => ({ doc })) })),
      sync: jest.fn((_remote: unknown, options?: Record<string, unknown>) => {
        liveSyncOwners.push(name);
        liveSyncOptions.push(options ?? {});
        if (typeof options?.batch_size === "number") liveSyncBatchSizes.push(options.batch_size);
        const handle = createSyncHandle(options?.retry === false);
        liveSyncHandles.push(handle);
        return handle;
      }),
      replicate: {
        to: jest.fn((target: { name?: string }, options?: Record<string, unknown>) => {
          const isAbandonedCleanupRecovery =
            options?.retry === false && options?.checkpoint === false;
          const completion = abandonedRecoveryCompletionValue ?? {
            status: "complete",
            ok: true,
            docs_written: 0,
            doc_write_failures: 0,
            errors: [],
            last_seq: 0,
          };
          const handle = createSyncHandle(
            isAbandonedCleanupRecovery
              ? completeAbandonedCleanupAutomatically
              : completeInitialPullAutomatically,
            completion,
          );
          if (isAbandonedCleanupRecovery) {
            abandonedRecoveryCalls.push({
              databaseName: name,
              remoteName: target?.name ?? "",
              options,
              handle,
            });
            return handle;
          }
          replicationCalls.push({ name, options });
          if (!name.includes("bibles")) initialPullHandles.push(handle);
          return handle;
        }),
      },
      changes: jest.fn(() => {
        const handle = createSyncHandle();
        changeFeedHandles.push({ databaseName: name, emit: handle.emit });
        return handle;
      }),
    };
    mockPouchInstances.push(instance);
    return instance;
  });

  return {
    __esModule: true,
    default: PouchDBMock,
  };
});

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
      <div data-testid="saved-content-available">{context?.savedContentAvailable ? "yes" : "no"}</div>
      <div data-testid="bootstrap-ready">{context?.bootstrapReady ? "yes" : "no"}</div>
      <div data-testid="startup-stage">{context?.startupInfo?.stage}</div>
      <div data-testid="startup-failure">{context?.startupInfo?.failure?.kind}</div>
      <div data-testid="startup-failure-allow-reload">{String(context?.startupInfo?.failure?.allowReload ?? true)}</div>
      <div data-testid="startup-diagnostic">{context?.startupInfo?.failure?.diagnostic}</div>
      <button type="button" onClick={() => context?.pullFromRemote()}>Pull</button>
      <button type="button" onClick={() => { void context?.logout(); }}>Logout</button>
    </div>
  );
};

describe("ControllerInfoProvider", () => {
  let previousLocksDescriptor: PropertyDescriptor | undefined;
  let previousDocumentVisibilityDescriptor: PropertyDescriptor | undefined;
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
    mockCouchSessionFetch();
  };

  beforeEach(() => {
    previousLocksDescriptor = Object.getOwnPropertyDescriptor(navigator, "locks");
    setTestLockManager(new TestLockManager() as unknown as LockManager);
    clearLocalDatabaseCleanupMarkers();
    mockLocalItemDocs = [];
    mockPouchInstances.length = 0;
    liveSyncHandles.length = 0;
    liveSyncBatchSizes.length = 0;
    liveSyncOwners.length = 0;
    liveSyncOptions.length = 0;
    replicationCalls.length = 0;
    abandonedRecoveryCalls.length = 0;
    initialPullHandles.length = 0;
    changeFeedHandles.length = 0;
    completeInitialPullAutomatically = true;
    completeAbandonedCleanupAutomatically = true;
    abandonedRecoveryCompletionValue = null;
    localPouchConstructorFailureName = null;
    remotePouchConstructorFailureDatabaseName = null;
    deferredLocalItemSnapshot = null;
    deferredLocalDatabaseInfo = null;
    deferredLocalDatabaseInfoName = null;
    deferredAbandonedRemoteInitialization = null;
    deferredAbandonedRemoteDatabaseName = null;
    verifiedCheckpointDatabaseNames.clear();
    mockLocalDocsByName.clear();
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
    clearLocalDatabaseCleanupMarkers();
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("off");
    jest.mocked(startupDiagnostics.isStartupDiagnosticsActive).mockReturnValue(false);
    jest.restoreAllMocks();
    jest.useRealTimers();
    if (previousDocumentVisibilityDescriptor) {
      Object.defineProperty(document, "visibilityState", previousDocumentVisibilityDescriptor);
    } else {
      delete (document as unknown as { visibilityState?: DocumentVisibilityState }).visibilityState;
    }
    previousDocumentVisibilityDescriptor = undefined;
    if (previousLocksDescriptor) {
      Object.defineProperty(navigator, "locks", previousLocksDescriptor);
    } else {
      delete (navigator as unknown as Record<string, unknown>).locks;
    }
  });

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

  it("waits for content's initial pull before opening the Bible database in sequential mode", async () => {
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
    resolveCouchSession();
    const { unmount } = renderAuthenticatedStartup();

    await waitFor(() => expect(
      replicationCalls.some(({ name }) => name.includes("bibles")),
    ).toBe(true));
    await waitFor(() => expect(
      changeFeedHandles.some(({ databaseName }) => databaseName.includes("bibles")),
    ).toBe(true));
    expect(replicationCalls.find(({ name }) => name.includes("bibles"))?.options).toEqual(
      expect.objectContaining({ batch_size: 1000, batches_limit: 25 }),
    );

    jest.useFakeTimers();
    try {
      const bibleChangeFeed = changeFeedHandles.find(({ databaseName }) =>
        databaseName.includes("bibles"),
      )!;
      act(() => bibleChangeFeed.emit("change"));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10_000);
      });
      const bibleLiveSyncIndex = liveSyncOwners.lastIndexOf("worship-sync-bibles");
      expect(bibleLiveSyncIndex).toBeGreaterThanOrEqual(0);
      expect(liveSyncOptions[bibleLiveSyncIndex]).toEqual(expect.objectContaining({
        retry: true,
        batch_size: 1000,
        batches_limit: 25,
      }));
    } finally {
      unmount();
      jest.useRealTimers();
    }
  });
});

describe("controller replication 413 batch policy", () => {
  let previousLocksDescriptor: PropertyDescriptor | undefined;
  let previousDocumentVisibilityDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    clearLocalDatabaseCleanupMarkers();
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("off");
    jest.mocked(startupDiagnostics.isStartupDiagnosticsActive).mockReturnValue(false);
    previousLocksDescriptor = Object.getOwnPropertyDescriptor(navigator, "locks");
    setTestLockManager(new TestLockManager() as unknown as LockManager);
    mockLocalItemDocs = [];
    mockPouchInstances.length = 0;
    liveSyncHandles.length = 0;
    liveSyncBatchSizes.length = 0;
    liveSyncOwners.length = 0;
    liveSyncOptions.length = 0;
    replicationCalls.length = 0;
    abandonedRecoveryCalls.length = 0;
    initialPullHandles.length = 0;
    changeFeedHandles.length = 0;
    completeInitialPullAutomatically = true;
    completeAbandonedCleanupAutomatically = true;
    abandonedRecoveryCompletionValue = null;
    localPouchConstructorFailureName = null;
    remotePouchConstructorFailureDatabaseName = null;
    deferredLocalItemSnapshot = null;
    deferredLocalDatabaseInfo = null;
    deferredLocalDatabaseInfoName = null;
    deferredAbandonedRemoteInitialization = null;
    deferredAbandonedRemoteDatabaseName = null;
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
    clearLocalDatabaseCleanupMarkers();
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("off");
    jest.mocked(startupDiagnostics.isStartupDiagnosticsActive).mockReturnValue(false);
    if (previousDocumentVisibilityDescriptor) {
      Object.defineProperty(document, "visibilityState", previousDocumentVisibilityDescriptor);
    } else {
      delete (document as unknown as { visibilityState?: DocumentVisibilityState }).visibilityState;
    }
    previousDocumentVisibilityDescriptor = undefined;
    if (previousLocksDescriptor) {
      Object.defineProperty(navigator, "locks", previousLocksDescriptor);
    } else {
      delete (navigator as unknown as Record<string, unknown>).locks;
    }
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
    mockLocalItemDocs = [{ _id: "song", type: "song", name: "Saved local song" }];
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
    await waitFor(() => expect(screen.getByTestId("saved-content-available")).toHaveTextContent("yes"));
    expect(screen.getByTestId("cache-name")).toHaveTextContent("Saved local song");
    expect(hasSuccessfulInitialContentReplication(databaseName)).toBe(false);
    expect(hasSuccessfulLiveContentReplication(databaseName)).toBe(false);
    expect(screen.getByTestId("has-db")).toHaveTextContent("yes");
    expect(screen.getByTestId("bootstrap-ready")).toHaveTextContent("no");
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
    const docs = Array.from({ length: 52 }, (_, index) => {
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

    expect(localDb.originalBulkDocs).toHaveBeenCalledTimes(13);
    expect(localDb.originalBulkDocs.mock.calls.map(([request]) =>
      (request as { docs: unknown[] }).docs.length)).toEqual(Array(13).fill(4));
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
    expect(initialPullHandles).toHaveLength(1);
    expect(dbA.destroy).not.toHaveBeenCalled();
    await act(async () => {
      resumeFirstWrite([]);
      await expect(pendingWriteA).rejects.toMatchObject({ name: "AbortError" });
    });
    await waitFor(() => expect(initialPullHandles).toHaveLength(2), { timeout: 5_000 });
    await waitFor(() => expect(dbA.destroy).toHaveBeenCalledTimes(1));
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

    expect(dbA.originalBulkDocs).toHaveBeenCalledTimes(1);
    act(() => {
      pullA.emit("checkpoint", { checkpoint: "sequence-a" });
      pullA.emit("complete", { ok: true });
    });
    expect(hasSuccessfulInitialContentReplication(dbB.name)).toBe(false);

    act(() => pullB.emit("checkpoint", { checkpoint: "sequence-b" }));
    expect(getReplicationDiagnosticsSnapshot(true).expensiveBatches.at(-1)?.outcome)
      .toBe("complete");
    act(() => pullB.emit("complete", { ok: true }));
    await waitFor(() => expect(hasSuccessfulInitialContentReplication(dbB.name)).toBe(true));
    view.unmount();
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("off");
    jest.mocked(startupDiagnostics.isStartupDiagnosticsActive).mockReturnValue(false);
  });

  it.each([
    ["terminal error", "error", "direct"],
    ["paused IndexedDB error", "paused", "direct"],
    ["paused retry after the write error", "paused", "associated"],
  ])("reopens the same local database after %s", async (_label, eventName, failureSource) => {
    const recoveryChurch = `storage-recovery-${eventName}-${failureSource}`;
    completeInitialPullAutomatically = false;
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
          churchId: recoveryChurch,
          database: recoveryChurch,
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    const databaseName = `worship-sync-${recoveryChurch}`;
    const originalDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    await originalDb.put({ _id: "pending-local-edit", content: "preserve" });
    const idbFailure = Object.assign(new Error("IndexedDB write failed"), {
      name: "indexed_db_went_bad",
      status: 500,
      reason: "UnknownError",
    });
    originalDb.originalBulkDocs.mockRejectedValueOnce(idbFailure);
    const docs = Array.from({ length: 8 }, (_, index) => ({
      _id: "complex-credit-document",
      _rev: `1000-revision-${index}`,
      _revisions: {
        start: 1000,
        ids: Array.from({ length: 1000 }, (_, depth) => `revision-${depth}-${index}`),
      },
    }));
    await expect(originalDb.bulkDocs({ docs, new_edits: false })).rejects.toMatchObject({
      name: "indexed_db_went_bad",
    });
    await act(async () => {
      await initialPullHandles[0].emit(
        eventName,
        failureSource === "associated" ? undefined : idbFailure,
      );
    });

    await waitFor(() => expect(initialPullHandles).toHaveLength(2), { timeout: 5_000 });
    const reopenedDb = mockPouchInstances
      .filter((instance) => instance.name === databaseName)
      .at(-1)!;
    expect(reopenedDb).not.toBe(originalDb);
    expect(originalDb.close).toHaveBeenCalledTimes(1);
    await expect(reopenedDb.get("pending-local-edit")).resolves.toMatchObject({
      content: "preserve",
    });
    expect(hasSuccessfulInitialContentReplication(databaseName)).toBe(false);

    act(() => initialPullHandles[0].emit("complete", { ok: true }));
    expect(hasSuccessfulInitialContentReplication(databaseName)).toBe(false);
    act(() => initialPullHandles[1].emit("complete", { ok: true }));
    await waitFor(() => expect(hasSuccessfulInitialContentReplication(databaseName)).toBe(true));
    view.unmount();
  });

  it.each(["local", "remote"] as const)(
    "hides a database after the %s recovery close fails and preserves its documents",
    async (failingHandle) => {
    completeInitialPullAutomatically = false;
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
          churchId: "storage-close-failure",
          database: "storage-close-failure",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    const databaseName = "worship-sync-storage-close-failure";
    const localDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    const remoteDb = mockPouchInstances
      .filter((instance) => instance.name.includes("storage-close-failure") && instance.name !== databaseName)
      .at(-1)!;
    await localDb.put({ _id: "unsynced-local-document", content: "keep" });
    const closeTarget = failingHandle === "local" ? localDb : remoteDb;
    closeTarget.close.mockRejectedValueOnce(new Error("close failed"));
    await act(async () => {
      await initialPullHandles[0].emit("error", Object.assign(new Error("IDB failed"), {
        name: "indexed_db_went_bad",
        status: 500,
      }));
    });

    await waitFor(() => expect(screen.getByTestId("startup-failure")).toHaveTextContent("local-storage"));
    expect(screen.getByTestId("has-db")).toHaveTextContent("no");
    expect(closeTarget.close).toHaveBeenCalledTimes(1);
    expect(localDb.destroy).not.toHaveBeenCalled();
    expect(mockPouchInstances.filter((instance) => instance.name === databaseName)).toHaveLength(1);
    await expect(localDb.get("unsynced-local-document")).resolves.toMatchObject({ content: "keep" });
    view.unmount();
  });

  it("fails closed when the local database close does not settle", async () => {
    completeInitialPullAutomatically = false;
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
          churchId: "storage-close-timeout",
          database: "storage-close-timeout",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    const databaseName = "worship-sync-storage-close-timeout";
    const localDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    localDb.close.mockImplementationOnce(() => new Promise(() => undefined));
    jest.useFakeTimers();

    await act(async () => {
      initialPullHandles[0].emit("error", Object.assign(new Error("IDB failed"), {
        name: "indexed_db_went_bad",
        status: 500,
      }));
      for (let index = 0; index < 12; index += 1) await Promise.resolve();
    });
    expect(localDb.close).toHaveBeenCalledTimes(1);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(30_000);
    });

    expect(screen.getByTestId("startup-failure")).toHaveTextContent("local-storage");
    expect(screen.getByTestId("has-db")).toHaveTextContent("no");
    expect(localDb.destroy).not.toHaveBeenCalled();
    expect(mockPouchInstances.filter((instance) => instance.name === databaseName)).toHaveLength(1);
    view.unmount();
  });

  it("does not adopt a reopened database whose verification never settles", async () => {
    completeInitialPullAutomatically = false;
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
          churchId: "storage-verify-timeout",
          database: "storage-verify-timeout",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    const databaseName = "worship-sync-storage-verify-timeout";
    const originalDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    deferredLocalDatabaseInfoName = "worship-sync-storage-verify-timeout";
    deferredLocalDatabaseInfo = new Promise(() => undefined);
    jest.useFakeTimers();

    await act(async () => {
      initialPullHandles[0].emit("error", Object.assign(new Error("IDB failed"), {
        name: "indexed_db_went_bad",
        status: 500,
      }));
      for (let index = 0; index < 12; index += 1) await Promise.resolve();
    });
    expect(originalDb.close).toHaveBeenCalledTimes(1);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1_000);
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
    });
    const unverifiedDb = mockPouchInstances.filter((instance) => instance.name === databaseName).at(-1)!;
    expect(unverifiedDb).not.toBe(originalDb);
    expect(unverifiedDb.info).toHaveBeenCalledTimes(1);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(30_000);
    });

    expect(screen.getByTestId("startup-failure")).toHaveTextContent("local-storage");
    expect(screen.getByTestId("has-db")).toHaveTextContent("no");
    expect(originalDb.destroy).not.toHaveBeenCalled();
    expect(unverifiedDb.destroy).not.toHaveBeenCalled();
    expect(initialPullHandles).toHaveLength(1);
    view.unmount();
  });

  it("closes a late recovery database without adopting it after the church changes", async () => {
    completeInitialPullAutomatically = false;
    deferredLocalDatabaseInfoName = "worship-sync-stale-recovery-a";
    let finishVerification!: (info: unknown) => void;
    deferredLocalDatabaseInfo = new Promise((resolve) => { finishVerification = resolve; });
    mockCouchSessionFetch();
    const tree = (church: string) => (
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
    const view = render(tree("stale-recovery-a"));
    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    await act(async () => {
      await initialPullHandles[0].emit("error", Object.assign(new Error("IDB failed"), {
        name: "indexed_db_went_bad",
        status: 500,
      }));
    });
    await waitFor(() => {
      expect(mockPouchInstances.filter((instance) => instance.name === "worship-sync-stale-recovery-a"))
        .toHaveLength(2);
    }, { timeout: 5_000 });
    const retiredRecoveryDb = mockPouchInstances
      .filter((instance) => instance.name === "worship-sync-stale-recovery-a")
      .at(-1)!;
    expect(retiredRecoveryDb.info).toHaveBeenCalledTimes(1);

    view.rerender(tree("stale-recovery-b"));
    await waitFor(() => expect(initialPullHandles).toHaveLength(2), { timeout: 5_000 });
    await act(async () => { finishVerification({ doc_count: 1 }); });
    await waitFor(() => expect(retiredRecoveryDb.close).toHaveBeenCalledTimes(1));
    expect(mockPouchInstances.filter((instance) => instance.name === "worship-sync-stale-recovery-b"))
      .toHaveLength(1);
    expect(hasSuccessfulInitialContentReplication("worship-sync-stale-recovery-b")).toBe(false);
    view.unmount();
  });

  it("closes an unverified recovery database when the provider unmounts", async () => {
    completeInitialPullAutomatically = false;
    deferredLocalDatabaseInfoName = "worship-sync-unmount-during-recovery";
    let finishVerification!: (info: unknown) => void;
    deferredLocalDatabaseInfo = new Promise((resolve) => { finishVerification = resolve; });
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
          churchId: "unmount-during-recovery",
          database: "unmount-during-recovery",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    await act(async () => {
      initialPullHandles[0].emit("error", Object.assign(new Error("IDB failed"), {
        name: "indexed_db_went_bad",
        status: 500,
      }));
    });
    await waitFor(() => expect(mockPouchInstances.filter(
      (instance) => instance.name === "worship-sync-unmount-during-recovery",
    )).toHaveLength(2), { timeout: 5_000 });
    const unverifiedDb = mockPouchInstances
      .filter((instance) => instance.name === "worship-sync-unmount-during-recovery")
      .at(-1)!;
    expect(unverifiedDb.info).toHaveBeenCalledTimes(1);

    view.unmount();
    await act(async () => { finishVerification({ doc_count: 1 }); });

    await waitFor(() => expect(unverifiedDb.close).toHaveBeenCalledTimes(1));
    expect(initialPullHandles).toHaveLength(1);
  });

  it("destroys the shared local database before reopening after a permission change", async () => {
    completeInitialPullAutomatically = false;
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    const tree = (access: "full" | "view") => (
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId: "permission-change-church",
          database: "permission-change-church",
          access,
          permissions: access === "full" ? { teams: "edit" } : { teams: "view" },
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>
    );
    const view = render(tree("full"));
    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    const databaseName = "worship-sync-permission-change-church";
    const firstDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;

    view.rerender(tree("view"));

    await waitFor(() => expect(initialPullHandles).toHaveLength(2), { timeout: 5_000 });
    const currentDb = mockPouchInstances.filter((instance) => instance.name === databaseName).at(-1)!;
    expect(firstDb.destroy).toHaveBeenCalledTimes(1);
    expect(currentDb).not.toBe(firstDb);
    expect(getPendingLocalDatabaseCleanup(databaseName)).toBeNull();
    view.unmount();
  });

  it("starts logout promptly while a local write remains pending and destroys only after it settles", async () => {
    completeInitialPullAutomatically = false;
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    const globalContext = createMockGlobalContext({
      loginState: "success",
      sessionKind: "workstation",
      churchId: "logout-pending-write",
      database: "logout-pending-write",
    });
    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={globalContext as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    const databaseName = "worship-sync-logout-pending-write";
    const localDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    let finishWrite!: (rows: unknown[]) => void;
    localDb.originalBulkDocs.mockImplementationOnce(() => new Promise((resolve) => {
      finishWrite = resolve;
    }));
    const docs = Array.from({ length: 51 }, (_, index) => ({
      _id: "extreme-revision-conflict",
      _rev: `1000-logout-${index}`,
      _revisions: {
        start: 1000,
        ids: Array.from({ length: 1000 }, (_, depth) => `logout-${depth}-${index}`),
      },
    }));
    const pendingWrite = localDb.bulkDocs({ docs, new_edits: false });
    await waitFor(() => expect(localDb.originalBulkDocs).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Logout" }));

    expect(globalContext.logout).toHaveBeenCalledTimes(1);
    expect(localDb.destroy).not.toHaveBeenCalled();
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({ status: "pending" });
    view.unmount();
    await act(async () => {
      finishWrite([]);
      await expect(pendingWrite).rejects.toMatchObject({ name: "AbortError" });
    });
    await waitFor(() => expect(localDb.destroy).toHaveBeenCalledTimes(1), { timeout: 5_000 });
    expect(getPendingLocalDatabaseCleanup(databaseName)).toBeNull();
  });

  it.each([
    ["the same account reauthenticates", "original-owner", "loggedOut"],
    ["a different account signs in", "replacement-owner", "success"],
  ])("keeps a shared church database closed while a retired write is pending and %s", async (
    _label,
    nextUserId,
    nextLoginState,
  ) => {
    completeInitialPullAutomatically = false;
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    const tree = (userId: string, loginState: string) => (
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState,
          sessionKind: "workstation",
          churchId: "shared-owner-transition",
          database: "shared-owner-transition",
          userId,
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>
    );
    const view = render(tree("original-owner", "success"));
    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    const databaseName = "worship-sync-shared-owner-transition";
    const retiredDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    await retiredDb.put({ _id: "unsynced-local-edit", content: "keep until safe cleanup" });
    let finishWrite!: (rows: unknown[]) => void;
    retiredDb.originalBulkDocs.mockImplementationOnce(() => new Promise((resolve) => {
      finishWrite = resolve;
    }));
    const docs = Array.from({ length: 51 }, (_, index) => ({
      _id: "pending-revision-group",
      _rev: `1000-transition-${index}`,
      _revisions: {
        start: 1000,
        ids: Array.from({ length: 1000 }, (_, depth) => `transition-${depth}-${index}`),
      },
    }));
    const pendingWrite = retiredDb.bulkDocs({ docs, new_edits: false });
    await waitFor(() => expect(retiredDb.originalBulkDocs).toHaveBeenCalledTimes(1));

    if (nextLoginState === "loggedOut") {
      view.rerender(tree("original-owner", "loggedOut"));
      view.rerender(tree(nextUserId, "success"));
    } else {
      view.rerender(tree(nextUserId, nextLoginState));
    }

    await waitFor(() => expect(screen.getByTestId("startup-stage")).toHaveTextContent("recovering-local-storage"));
    expect(screen.getByTestId("startup-failure")).toBeEmptyDOMElement();
    expect(screen.getByTestId("has-db")).toHaveTextContent("no");
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({ status: "pending" });
    expect(mockPouchInstances.filter((instance) => instance.name === databaseName)).toHaveLength(1);
    expect(retiredDb.destroy).not.toHaveBeenCalled();
    await expect(retiredDb.get("unsynced-local-edit")).resolves.toMatchObject({
      content: "keep until safe cleanup",
    });

    await act(async () => {
      finishWrite([]);
      await expect(pendingWrite).rejects.toMatchObject({ name: "AbortError" });
    });
    await waitFor(() => expect(initialPullHandles).toHaveLength(2), { timeout: 5_000 });
    const replacementDb = mockPouchInstances.filter((instance) => instance.name === databaseName).at(-1)!;
    expect(retiredDb.destroy).toHaveBeenCalledTimes(1);
    expect(replacementDb).not.toBe(retiredDb);
    expect(getPendingLocalDatabaseCleanup(databaseName)).toBeNull();
    view.unmount();
  });

  it("does not open a same-name successor while the old database destroy is pending", async () => {
    completeInitialPullAutomatically = false;
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    const tree = (userId: string) => (
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId: "deferred-destroy-church",
          database: "deferred-destroy-church",
          userId,
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>
    );
    const view = render(tree("old-owner"));
    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    const databaseName = "worship-sync-deferred-destroy-church";
    const oldDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    let finishDestroy!: () => void;
    oldDb.destroy.mockImplementationOnce(() => new Promise((resolve) => {
      finishDestroy = () => resolve(undefined);
    }));

    view.rerender(tree("replacement-owner"));
    await waitFor(() => expect(oldDb.destroy).toHaveBeenCalledTimes(1));
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({
      status: "ready-to-destroy",
      ownerKey: JSON.stringify([
        "deferred-destroy-church",
        "old-owner",
        "deferred-destroy-church",
        "workstation",
        "",
        "test-user",
        "full",
        "admin",
        { teams: "edit" },
      ]),
    });
    expect(mockPouchInstances.filter((instance) => instance.name === databaseName)).toHaveLength(1);
    expect(screen.getByTestId("has-db")).toHaveTextContent("no");
    expect(initialPullHandles).toHaveLength(1);

    await act(async () => { finishDestroy(); });
    await waitFor(() => expect(initialPullHandles).toHaveLength(2));
    expect(getPendingLocalDatabaseCleanup(databaseName)).toBeNull();
    expect(mockPouchInstances.filter((instance) => instance.name === databaseName)).toHaveLength(2);
    expect(screen.getByTestId("has-db")).toHaveTextContent("yes");
    view.unmount();
  });

  it("allows a different church to sign in while old cleanup waits without losing its new owner", async () => {
    completeInitialPullAutomatically = false;
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    const tree = (church: string) => (
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId: church,
          database: church,
          userId: "same-account",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>
    );
    const view = render(tree("pending-old-church"));
    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    const oldName = "worship-sync-pending-old-church";
    const oldDb = mockPouchInstances.find((instance) => instance.name === oldName)!;
    let finishWrite!: (rows: unknown[]) => void;
    oldDb.originalBulkDocs.mockImplementationOnce(() => new Promise((resolve) => {
      finishWrite = resolve;
    }));
    const pendingWrite = oldDb.bulkDocs({
      docs: Array.from({ length: 51 }, (_, index) => ({
        _id: "old-church-pending-group",
        _rev: `1000-old-${index}`,
        _revisions: {
          start: 1000,
          ids: Array.from({ length: 1000 }, (_, depth) => `old-${depth}-${index}`),
        },
      })),
      new_edits: false,
    });
    await waitFor(() => expect(oldDb.originalBulkDocs).toHaveBeenCalledTimes(1));

    view.rerender(tree("new-church"));

    await waitFor(() => expect(mockPouchInstances.some(
      (instance) => instance.name === "worship-sync-new-church",
    )).toBe(true));
    const newDb = mockPouchInstances.find((instance) => instance.name === "worship-sync-new-church")!;
    expect(screen.getByTestId("has-db")).toHaveTextContent("yes");
    expect(oldDb.destroy).not.toHaveBeenCalled();
    expect(initialPullHandles).toHaveLength(2);
    expect(getPendingLocalDatabaseCleanup(oldName)).toMatchObject({ status: "pending" });

    await act(async () => {
      finishWrite([]);
      await expect(pendingWrite).rejects.toMatchObject({ name: "AbortError" });
    });
    await waitFor(() => expect(initialPullHandles).toHaveLength(2), { timeout: 5_000 });
    await waitFor(() => expect(oldDb.destroy).toHaveBeenCalledTimes(1));
    expect(getPendingLocalDatabaseCleanup(oldName)).toBeNull();
    expect(newDb.destroy).not.toHaveBeenCalled();
    expect(screen.getByTestId("has-db")).toHaveTextContent("yes");
    view.unmount();
  });

  it("keeps a pending cleanup barrier closed across a reload", async () => {
    const databaseName = "worship-sync-reload-pending-cleanup";
    await beginLocalDatabaseCleanup(databaseName, "logout", "retired-owner");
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
          churchId: "reload-pending-cleanup",
          database: "reload-pending-cleanup",
          userId: "next-owner",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => expect(screen.getByTestId("startup-failure")).toHaveTextContent("local-storage"));
    expect(screen.getByTestId("has-db")).toHaveTextContent("no");
    expect(mockPouchInstances.some((instance) => instance.name === databaseName)).toBe(false);
    expect(initialPullHandles).toHaveLength(0);
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({ status: "pending" });
    view.unmount();
  });

  it("recovers an abandoned cleanup only after the exact owner reauthenticates and syncs it", async () => {
    const churchId = "reload-pending-same-owner";
    const databaseName = `worship-sync-${churchId}`;
    const ownerKey = JSON.stringify([
      churchId,
      "same-owner",
      churchId,
      "workstation",
      "",
      "test-user",
      "full",
      "admin",
      { teams: "edit" },
    ]);
    const cleanup = await beginLocalDatabaseCleanup(databaseName, "logout", ownerKey);
    mockCouchSessionFetch();

    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
          userId: "same-owner",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    expect(abandonedRecoveryCalls).toHaveLength(1);
    expect(abandonedRecoveryCalls[0].databaseName).toBe(databaseName);
    expect(abandonedRecoveryCalls[0].options).toMatchObject({
      retry: false,
      checkpoint: false,
      style: "all_docs",
      batch_size: 150,
      batches_limit: 15,
      selector: { _id: { $ne: "media" } },
    });
    expect(abandonedRecoveryCalls[0].remoteName).toContain(databaseName);
    const localRecoveryDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    const remoteRecoveryDb = mockPouchInstances.find((instance) =>
      instance.name !== databaseName && instance.name.includes(databaseName),
    )!;
    expect(localRecoveryDb.info).toHaveBeenCalledTimes(1);
    expect(remoteRecoveryDb.info).toHaveBeenCalledTimes(1);
    expect(getPendingLocalDatabaseCleanup(databaseName)).toBeNull();
    expect(mockPouchInstances
      .filter((instance) => instance.name === databaseName)
      .some((instance) => instance.destroy.mock.calls.length > 0)).toBe(true);
    expect(screen.getByTestId("has-db")).toHaveTextContent("yes");
    expect(screen.getByTestId("startup-failure")).toBeEmptyDOMElement();
    expect(cleanup.status).toBe("pending");
    view.unmount();
  });

  it("keeps abandoned cleanup pending when the CouchDB session response belongs to another owner", async () => {
    const churchId = "mismatched-couch-session-owner";
    const databaseName = `worship-sync-${churchId}`;
    const ownerKey = JSON.stringify([
      churchId,
      "original-owner",
      churchId,
      "workstation",
      "",
      "test-user",
      "full",
      "admin",
      { teams: "edit" },
    ]);
    await beginLocalDatabaseCleanup(databaseName, "logout", ownerKey);
    mockCouchSessionFetch(JSON.stringify([
      churchId,
      "replacement-owner",
      churchId,
      "workstation",
      "",
      "test-user",
      "full",
      "admin",
      { teams: "edit" },
    ]));
    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
          userId: "original-owner",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(screen.getByTestId("startup-failure")).not.toBeEmptyDOMElement());
    expect((global.fetch as jest.Mock).mock.calls.some(([url, init]) => {
      const headers = (init as RequestInit | undefined)?.headers as
        | Record<string, string>
        | undefined;
      return url === "/api/getDbSession" &&
        headers?.["X-WorshipSync-Database-Owner"] === ownerKey;
    })).toBe(true);
    expect(abandonedRecoveryCalls).toHaveLength(0);
    expect(mockPouchInstances.some((instance) => instance.name === databaseName)).toBe(false);
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({ status: "pending" });
    view.unmount();
  });

  it("closes the opened local database under exclusive ownership when remote initialization fails", async () => {
    const churchId = "abandoned-remote-initialization-failure";
    const databaseName = `worship-sync-${churchId}`;
    const ownerKey = JSON.stringify([
      churchId,
      "same-owner",
      churchId,
      "workstation",
      "",
      "test-user",
      "full",
      "admin",
      { teams: "edit" },
    ]);
    const cleanup = await beginLocalDatabaseCleanup(databaseName, "logout", ownerKey);
    remotePouchConstructorFailureDatabaseName = databaseName;
    mockCouchSessionFetch();
    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
          userId: "same-owner",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => expect(screen.getByTestId("startup-failure")).not.toBeEmptyDOMElement());
    const localDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    expect(localDb.info).toHaveBeenCalledTimes(1);
    expect(localDb.close).toHaveBeenCalledTimes(1);
    expect(localDb.destroy).not.toHaveBeenCalled();
    expect(mockPouchInstances.some((instance) =>
      instance.name !== databaseName && instance.name.includes(databaseName),
    )).toBe(false);
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({
      token: cleanup.token,
      status: "pending",
    });
    view.unmount();
  });

  it("keeps ownership after a remote initialization timeout until the operation really settles", async () => {
    jest.useFakeTimers();
    const churchId = "abandoned-remote-initialization-timeout";
    const databaseName = `worship-sync-${churchId}`;
    const ownerKey = JSON.stringify([
      churchId,
      "same-owner",
      churchId,
      "workstation",
      "",
      "test-user",
      "full",
      "admin",
      { teams: "edit" },
    ]);
    const cleanup = await beginLocalDatabaseCleanup(databaseName, "logout", ownerKey);
    let finishRemoteInitialization!: (value: unknown) => void;
    deferredAbandonedRemoteInitialization = new Promise((resolve) => {
      finishRemoteInitialization = resolve;
    });
    deferredAbandonedRemoteDatabaseName = databaseName;
    mockCouchSessionFetch();
    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
          userId: "same-owner",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await act(async () => { for (let index = 0; index < 80; index += 1) await Promise.resolve(); });
    const localDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    const remoteDb = mockPouchInstances.find((instance) =>
      instance.name !== databaseName && instance.name.includes(databaseName),
    )!;
    expect(remoteDb.info).toHaveBeenCalledTimes(1);
    expect(abandonedRecoveryCalls).toHaveLength(0);

    await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByTestId("startup-failure")).not.toBeEmptyDOMElement();
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({
      token: cleanup.token,
      status: "pending",
    });
    expect(localDb.close).not.toHaveBeenCalled();
    expect(remoteDb.close).not.toHaveBeenCalled();

    const abortAttempt = new AbortController();
    let competingRecoveryStarted = false;
    const competingRecovery = withExclusiveLocalDatabaseLock(
      databaseName,
      5_000,
      async () => {
        competingRecoveryStarted = true;
        return true;
      },
      abortAttempt.signal,
    );
    await act(async () => { for (let index = 0; index < 8; index += 1) await Promise.resolve(); });
    expect(competingRecoveryStarted).toBe(false);
    abortAttempt.abort();
    await expect(competingRecovery).resolves.toEqual({ acquired: false, reason: "cancelled" });

    await act(async () => {
      finishRemoteInitialization({ db_name: remoteDb.name });
      for (let index = 0; index < 40; index += 1) await Promise.resolve();
    });
    expect(localDb.close).toHaveBeenCalledTimes(1);
    expect(remoteDb.close).toHaveBeenCalledTimes(1);
    expect(localDb.destroy).not.toHaveBeenCalled();
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({ status: "pending" });
    await expect(withExclusiveLocalDatabaseLock(
      databaseName,
      1_000,
      async () => getPendingLocalDatabaseCleanup(databaseName)?.status,
    )).resolves.toMatchObject({ acquired: true, value: "pending" });
    view.unmount();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it("keeps exclusive ownership through rejected replication settlement and local handle finalization", async () => {
    const churchId = "abandoned-replication-failure-finalization";
    const databaseName = `worship-sync-${churchId}`;
    const ownerKey = JSON.stringify([
      churchId,
      "same-owner",
      churchId,
      "workstation",
      "",
      "test-user",
      "full",
      "admin",
      { teams: "edit" },
    ]);
    const cleanup = await beginLocalDatabaseCleanup(databaseName, "logout", ownerKey);
    completeAbandonedCleanupAutomatically = false;
    mockCouchSessionFetch();
    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
          userId: "same-owner",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(abandonedRecoveryCalls).toHaveLength(1));
    const localDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    const remoteDb = mockPouchInstances.find((instance) =>
      instance.name !== databaseName && instance.name.includes(databaseName),
    )!;
    let finishLocalClose!: () => void;
    localDb.close.mockImplementationOnce(() => new Promise((resolve) => {
      finishLocalClose = () => resolve(undefined);
    }));

    await act(async () => {
      abandonedRecoveryCalls[0].handle.emit("error", new Error("remote revision write failed"));
      for (let index = 0; index < 24; index += 1) await Promise.resolve();
    });
    expect(remoteDb.close).toHaveBeenCalledTimes(1);
    expect(localDb.close).toHaveBeenCalledTimes(1);
    expect(localDb.destroy).not.toHaveBeenCalled();

    let competingCleanupStarted = false;
    const competingCleanup = withExclusiveLocalDatabaseLock(
      databaseName,
      5_000,
      async () => {
        competingCleanupStarted = true;
        return getPendingLocalDatabaseCleanup(databaseName)?.status;
      },
    );
    await act(async () => { for (let index = 0; index < 8; index += 1) await Promise.resolve(); });
    expect(competingCleanupStarted).toBe(false);
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({
      token: cleanup.token,
      status: "pending",
    });
    await expect(withExclusiveLocalDatabaseLock(
      `${databaseName}-unrelated`,
      1_000,
      async () => "available",
    )).resolves.toMatchObject({ acquired: true, value: "available" });

    await act(async () => {
      finishLocalClose();
      for (let index = 0; index < 32; index += 1) await Promise.resolve();
    });
    await expect(competingCleanup).resolves.toMatchObject({
      acquired: true,
      value: "pending",
    });
    expect(screen.getByTestId("startup-failure")).not.toBeEmptyDOMElement();
    expect(localDb.destroy).not.toHaveBeenCalled();
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({ status: "pending" });
    view.unmount();
  });

  it.each([
    ["missing written count", { status: "complete", ok: true, last_seq: 1, errors: [] }],
    ["incomplete status", { status: "cancelled", ok: false, docs_written: 0, last_seq: 1, errors: [] }],
  ])("keeps cleanup pending after an invalid or incomplete recovery result (%s)", async (_case, result) => {
    const churchId = `abandoned-invalid-result-${String(_case).replaceAll(" ", "-")}`;
    const databaseName = `worship-sync-${churchId}`;
    const ownerKey = JSON.stringify([
      churchId,
      "same-owner",
      churchId,
      "workstation",
      "",
      "test-user",
      "full",
      "admin",
      { teams: "edit" },
    ]);
    const cleanup = await beginLocalDatabaseCleanup(databaseName, "logout", ownerKey);
    completeAbandonedCleanupAutomatically = false;
    mockCouchSessionFetch();
    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
          userId: "same-owner",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(abandonedRecoveryCalls).toHaveLength(1));
    await act(async () => {
      abandonedRecoveryCalls[0].handle.emit("complete", result);
      for (let index = 0; index < 28; index += 1) await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("startup-failure")).not.toBeEmptyDOMElement());
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({
      token: cleanup.token,
      status: "pending",
    });
    expect(mockPouchInstances
      .filter((instance) => instance.name === databaseName)
      .every((instance) => instance.destroy.mock.calls.length === 0)).toBe(true);
    view.unmount();
  });

  it.each([
    ["logout", { loginState: "loggedOut" }],
    ["account switch", { userId: "replacement-owner" }],
    ["church switch", { churchId: "replacement-recovery-church", database: "replacement-recovery-church" }],
    ["permission revocation", { access: "view", permissions: { teams: "view" } }],
    ["workstation operator switch", { user: "replacement-operator" }],
  ])("retires active abandoned recovery on %s without using replacement credentials", async (_change, changes) => {
    jest.useFakeTimers();
    const churchId = "active-recovery-owner";
    const databaseName = `worship-sync-${churchId}`;
    const originalOwnerKey = JSON.stringify([
      churchId,
      "original-owner",
      churchId,
      "workstation",
      "",
      "original-operator",
      "full",
      "admin",
      { teams: "edit" },
    ]);
    await beginLocalDatabaseCleanup(databaseName, "logout", originalOwnerKey);
    completeAbandonedCleanupAutomatically = false;
    mockCouchSessionFetch();
    const tree = (overrides: Record<string, unknown> = {}) => (
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
          userId: "original-owner",
          user: "original-operator",
          ...overrides,
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>
    );
    const view = render(tree());
    await waitFor(() => expect(abandonedRecoveryCalls).toHaveLength(1));
    const recovery = abandonedRecoveryCalls[0];
    const remoteDb = mockPouchInstances.find((instance) =>
      instance.name !== databaseName && instance.name.includes(databaseName),
    )!;

    await act(async () => {
      await jest.advanceTimersByTimeAsync(40_000);
      recovery.handle.emit("checkpoint", { checkpoint: "long-progress-sequence" });
    });
    view.rerender(tree(changes));
    await waitFor(() => expect(recovery.handle.cancel).toHaveBeenCalled());
    await expect((remoteDb.constructorOptions.fetch as typeof fetch)("/api/_changes"))
      .rejects.toMatchObject({ name: "AbortError" });
    expect((global.fetch as jest.Mock).mock.calls
      .filter(([url]) => url === "/api/_changes")).toHaveLength(0);

    await act(async () => {
      recovery.handle.emit("complete", {
        status: "complete",
        ok: true,
        docs_written: 4,
        doc_write_failures: 0,
        errors: [],
        last_seq: 4,
      });
      for (let index = 0; index < 12; index += 1) await Promise.resolve();
    });
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({ status: "pending" });
    expect(mockPouchInstances
      .filter((instance) => instance.name === databaseName)
      .every((instance) => instance.destroy.mock.calls.length === 0)).toBe(true);
    view.unmount();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it("cancels a waiting abandoned recovery lock when the account changes", async () => {
    const churchId = "locked-abandoned-recovery";
    const databaseName = `worship-sync-${churchId}`;
    const ownerKey = JSON.stringify([
      churchId,
      "original-owner",
      churchId,
      "workstation",
      "",
      "test-user",
      "full",
      "admin",
      { teams: "edit" },
    ]);
    await beginLocalDatabaseCleanup(databaseName, "logout", ownerKey);
    mockCouchSessionFetch();

    let releaseLock!: () => void;
    let acquiredLock = false;
    const lockHeld = new Promise<void>((resolve) => { releaseLock = resolve; });
    const lockManager = navigator.locks;
    const lockRequest = lockManager.request(
      `worship-sync:local-db-owner:v1:${encodeURIComponent(databaseName)}`,
      { mode: "exclusive" },
      async () => {
        acquiredLock = true;
        await lockHeld;
      },
    );
    await waitFor(() => expect(acquiredLock).toBe(true));

    const tree = (userId: string) => (
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
          userId,
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>
    );
    const view = render(tree("original-owner"));
    await waitFor(() => expect(screen.getByTestId("startup-stage"))
      .toHaveTextContent("waiting-for-database-ownership"));
    expect((global.fetch as jest.Mock).mock.calls.some(([url, init]) => {
      const headers = (init as RequestInit | undefined)?.headers as
        | Record<string, string>
        | undefined;
      return url === "/api/getDbSession" &&
        headers?.["X-WorshipSync-Database-Owner"] === ownerKey;
    })).toBe(false);
    view.rerender(tree("replacement-owner"));
    releaseLock();
    await lockRequest;
    await act(async () => { for (let index = 0; index < 20; index += 1) await Promise.resolve(); });
    expect(abandonedRecoveryCalls).toHaveLength(0);
    expect((global.fetch as jest.Mock).mock.calls.some(([url, init]) => {
      const headers = (init as RequestInit | undefined)?.headers as
        | Record<string, string>
        | undefined;
      return url === "/api/getDbSession" &&
        headers?.["X-WorshipSync-Database-Owner"] === ownerKey;
    })).toBe(false);
    expect(mockPouchInstances.some((instance) => instance.name === databaseName)).toBe(false);
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({ status: "pending" });
    view.unmount();
  });

  it("cancels abandoned recovery on normal provider unmount and keeps the cleanup barrier", async () => {
    const churchId = "unmount-abandoned-cleanup";
    const databaseName = `worship-sync-${churchId}`;
    const ownerKey = JSON.stringify([
      churchId,
      "same-owner",
      churchId,
      "workstation",
      "",
      "test-user",
      "full",
      "admin",
      { teams: "edit" },
    ]);
    await beginLocalDatabaseCleanup(databaseName, "logout", ownerKey);
    completeAbandonedCleanupAutomatically = false;
    mockCouchSessionFetch();
    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
          userId: "same-owner",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(abandonedRecoveryCalls).toHaveLength(1));
    const recovery = abandonedRecoveryCalls[0];
    const localDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    const remoteDb = mockPouchInstances.find((instance) =>
      instance.name !== databaseName && instance.name.includes(databaseName),
    )!;

    view.unmount();
    await waitFor(() => expect(recovery.handle.cancel).toHaveBeenCalled());
    await act(async () => {
      recovery.handle.emit("complete", {
        status: "complete",
        ok: true,
        docs_written: 1,
        doc_write_failures: 0,
        errors: [],
        last_seq: 1,
      });
      for (let index = 0; index < 12; index += 1) await Promise.resolve();
    });
    await waitFor(() => {
      expect(localDb.close).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => expect(remoteDb.close).toHaveBeenCalledTimes(1));
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({ status: "pending" });
    expect(localDb.destroy).not.toHaveBeenCalled();
  });

  it("keeps a replacement cleanup token pending after the old recovery completes late", async () => {
    const churchId = "replacement-cleanup-token";
    const databaseName = `worship-sync-${churchId}`;
    const ownerKey = JSON.stringify([
      churchId,
      "same-owner",
      churchId,
      "workstation",
      "",
      "test-user",
      "full",
      "admin",
      { teams: "edit" },
    ]);
    await beginLocalDatabaseCleanup(databaseName, "logout", ownerKey);
    completeAbandonedCleanupAutomatically = false;
    mockCouchSessionFetch();
    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
          userId: "same-owner",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(abandonedRecoveryCalls).toHaveLength(1));
    const originalToken = getPendingLocalDatabaseCleanup(databaseName)!.token;
    const cleanupKey = `worship-sync:local-db-cleanup:v1:${encodeURIComponent(databaseName)}`;
    localStorage.removeItem(cleanupKey);
    const replacement = await beginLocalDatabaseCleanup(databaseName, "permission-change", ownerKey);
    expect(replacement.token).not.toBe(originalToken);

    await act(async () => {
      abandonedRecoveryCalls[0].handle.emit("complete", {
        status: "complete",
        ok: true,
        docs_written: 1,
        doc_write_failures: 0,
        errors: [],
        last_seq: 1,
      });
      for (let index = 0; index < 12; index += 1) await Promise.resolve();
    });
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({
      token: replacement.token,
      status: "pending",
    });
    expect(mockPouchInstances
      .filter((instance) => instance.name === databaseName)
      .every((instance) => instance.destroy.mock.calls.length === 0)).toBe(true);
    view.unmount();
  });

  it("leaves abandoned cleanup pending after denied or partially failed local revision writes", async () => {
    const churchId = "failed-abandoned-recovery";
    const databaseName = `worship-sync-${churchId}`;
    const ownerKey = JSON.stringify([
      churchId,
      "same-owner",
      churchId,
      "workstation",
      "",
      "test-user",
      "full",
      "admin",
      { teams: "edit" },
    ]);
    const cleanup = await beginLocalDatabaseCleanup(databaseName, "logout", ownerKey);
    completeAbandonedCleanupAutomatically = false;
    mockCouchSessionFetch();
    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
          userId: "same-owner",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(abandonedRecoveryCalls).toHaveLength(1));
    const recovery = abandonedRecoveryCalls[0];
    await act(async () => {
      recovery.handle.emit("denied", { id: "private-local-edit", status: 403 });
      recovery.handle.emit("complete", {
        status: "complete",
        ok: true,
        docs_written: 2,
        doc_write_failures: 1,
        errors: [{ id: "private-local-edit", status: 403 }],
        last_seq: 2,
      });
      for (let index = 0; index < 12; index += 1) await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("startup-failure")).not.toBeEmptyDOMElement());
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({
      token: cleanup.token,
      status: "pending",
    });
    expect(mockPouchInstances
      .filter((instance) => instance.name === databaseName)
      .every((instance) => instance.destroy.mock.calls.length === 0)).toBe(true);
    view.unmount();
    completeAbandonedCleanupAutomatically = true;
    const { unmount: unmountRetry } = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
          userId: "same-owner",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(abandonedRecoveryCalls).toHaveLength(2));
    await waitFor(() => expect(getPendingLocalDatabaseCleanup(databaseName)).toBeNull());
    expect(abandonedRecoveryCalls[1].options).toMatchObject({ checkpoint: false, retry: false });
    unmountRetry();
  });

  it.each(["local", "remote"])("keeps cleanup pending when the %s recovery handle fails to close", async (handleName) => {
    const churchId = `recovery-${handleName}-close-failure`;
    const databaseName = `worship-sync-${churchId}`;
    const ownerKey = JSON.stringify([
      churchId,
      "same-owner",
      churchId,
      "workstation",
      "",
      "test-user",
      "full",
      "admin",
      { teams: "edit" },
    ]);
    const cleanup = await beginLocalDatabaseCleanup(databaseName, "logout", ownerKey);
    completeAbandonedCleanupAutomatically = false;
    mockCouchSessionFetch();
    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
          userId: "same-owner",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(abandonedRecoveryCalls).toHaveLength(1));
    const localDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    const remoteDb = mockPouchInstances.find((instance) =>
      instance.name !== databaseName && instance.name.includes(databaseName),
    )!;
    const failedHandle = handleName === "local" ? localDb : remoteDb;
    failedHandle.close.mockRejectedValueOnce(new Error("recovery handle close failed"));
    await act(async () => {
      abandonedRecoveryCalls[0].handle.emit("complete", {
        status: "complete",
        ok: true,
        docs_written: 1,
        doc_write_failures: 0,
        errors: [],
        last_seq: 1,
      });
      for (let index = 0; index < 20; index += 1) await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId("startup-failure")).not.toBeEmptyDOMElement());
    expect(screen.getByTestId("startup-failure-allow-reload")).toHaveTextContent("false");
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({
      token: cleanup.token,
      status: "pending",
    });
    expect(localDb.destroy).not.toHaveBeenCalled();
    expect(localDb.close).toHaveBeenCalled();
    expect(remoteDb.close).toHaveBeenCalled();

    const abortAttempt = new AbortController();
    let destructionStarted = false;
    const destructionAttempt = withExclusiveLocalDatabaseLock(
      databaseName,
      1_000,
      async () => {
        destructionStarted = true;
        return true;
      },
      abortAttempt.signal,
    );
    await act(async () => { for (let index = 0; index < 8; index += 1) await Promise.resolve(); });
    expect(destructionStarted).toBe(false);
    await expect(withExclusiveLocalDatabaseLock(
      `${databaseName}-unrelated`,
      1_000,
      async () => "available",
    )).resolves.toMatchObject({ acquired: true, value: "available" });
    abortAttempt.abort();
    await expect(destructionAttempt).resolves.toEqual({ acquired: false, reason: "cancelled" });

    jest.useFakeTimers();
    view.unmount();
    await act(async () => {
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
      await jest.advanceTimersByTimeAsync(120_000);
    });
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it.each(["local", "remote"])(
    "keeps abandoned cleanup protected while the %s recovery handle close stalls",
    async (handleName) => {
      jest.useFakeTimers();
      const churchId = `recovery-${handleName}-close-stall`;
      const databaseName = `worship-sync-${churchId}`;
      const ownerKey = JSON.stringify([
        churchId,
        "same-owner",
        churchId,
        "workstation",
        "",
        "test-user",
        "full",
        "admin",
        { teams: "edit" },
      ]);
      const cleanup = await beginLocalDatabaseCleanup(databaseName, "logout", ownerKey);
      completeAbandonedCleanupAutomatically = false;
      mockCouchSessionFetch();
      const view = render(
        <Provider store={store}>
          <GlobalInfoContext.Provider value={createMockGlobalContext({
            loginState: "success",
            sessionKind: "workstation",
            churchId,
            database: churchId,
            userId: "same-owner",
          }) as any}>
            <MemoryRouter initialEntries={["/workstation/operator"]}>
              <ControllerInfoProvider><Probe /></ControllerInfoProvider>
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </Provider>,
      );
      await act(async () => {
        for (let index = 0; index < 80; index += 1) await Promise.resolve();
      });
      expect(abandonedRecoveryCalls).toHaveLength(1);
      const localDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
      const remoteDb = mockPouchInstances.find((instance) =>
        instance.name !== databaseName && instance.name.includes(databaseName),
      )!;
      const stalledHandle = handleName === "local" ? localDb : remoteDb;
      let finishClose!: () => void;
      stalledHandle.close.mockImplementationOnce(() => new Promise((resolve) => {
        finishClose = () => resolve(undefined);
      }));

      await act(async () => {
        abandonedRecoveryCalls[0].handle.emit("complete", {
          status: "complete",
          ok: true,
          docs_written: 1,
          doc_write_failures: 0,
          errors: [],
          last_seq: 1,
        });
        for (let index = 0; index < 20; index += 1) await Promise.resolve();
      });
      expect(stalledHandle.close).toHaveBeenCalledTimes(1);
      expect(stalledHandle.destroy).not.toHaveBeenCalled();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(30_000);
        for (let index = 0; index < 20; index += 1) await Promise.resolve();
      });
      expect(screen.getByTestId("startup-failure")).not.toBeEmptyDOMElement();
      expect(screen.getByTestId("startup-failure-allow-reload")).toHaveTextContent("false");
      expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({
        token: cleanup.token,
        status: "pending",
      });
      expect(localDb.destroy).not.toHaveBeenCalled();

      await act(async () => {
        finishClose();
        for (let index = 0; index < 40; index += 1) await Promise.resolve();
      });
      expect(screen.getByTestId("startup-failure-allow-reload")).toHaveTextContent("true");
      expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({
        token: cleanup.token,
        status: "pending",
      });
      expect(localDb.destroy).not.toHaveBeenCalled();
      view.unmount();
      jest.clearAllTimers();
      jest.useRealTimers();
    },
  );

  it("preserves a verified database as a warm startup base after normal provider unmount", async () => {
    const churchId = "warm-provider-remount";
    const databaseName = `worship-sync-${churchId}`;
    mockCouchSessionFetch();
    const tree = () => (
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>
    );

    const { unmount: unmountFirstMount } = render(tree());
    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("bootstrap-ready")).toHaveTextContent("yes"));
    const firstDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    verifiedCheckpointDatabaseNames.add(databaseName);

    unmountFirstMount();
    await waitFor(() => expect(firstDb.close).toHaveBeenCalledTimes(1));
    expect(firstDb.destroy).not.toHaveBeenCalled();
    expect(getPendingLocalDatabaseCleanup(databaseName)).toBeNull();

    const { unmount: unmountSecondMount } = render(tree());
    await waitFor(() => expect(screen.getByTestId("has-db")).toHaveTextContent("yes"));
    await waitFor(() => expect(mockPouchInstances.filter((instance) => instance.name === databaseName))
      .toHaveLength(2));
    expect(initialPullHandles).toHaveLength(2);
    expect(getPendingLocalDatabaseCleanup(databaseName)).toBeNull();
    expect(firstDb.destroy).not.toHaveBeenCalled();
    unmountSecondMount();
  });

  it("waits for an accepted local save on normal unmount without creating a cleanup barrier", async () => {
    const churchId = "unmount-with-pending-save";
    const databaseName = `worship-sync-${churchId}`;
    mockCouchSessionFetch();
    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("bootstrap-ready")).toHaveTextContent("yes"));
    const localDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    let finishWrite!: (rows: unknown[]) => void;
    localDb.originalBulkDocs.mockImplementationOnce(() => new Promise((resolve) => {
      finishWrite = resolve;
    }));
    const docs = Array.from({ length: 51 }, (_, index) => ({
      _id: "unmount-pending-revision-group",
      _rev: `1000-unmount-${index}`,
      _revisions: {
        start: 1000,
        ids: Array.from({ length: 1000 }, (_, depth) => `unmount-${depth}-${index}`),
      },
    }));
    const pendingWrite = localDb.bulkDocs({ docs, new_edits: false });
    await waitFor(() => expect(localDb.originalBulkDocs).toHaveBeenCalledTimes(1));

    view.unmount();
    expect(getPendingLocalDatabaseCleanup(databaseName)).toBeNull();
    expect(localDb.destroy).not.toHaveBeenCalled();
    expect(localDb.close).not.toHaveBeenCalled();
    await act(async () => {
      finishWrite([]);
      await expect(pendingWrite).resolves.toEqual([]);
    });
    await waitFor(() => expect(localDb.close).toHaveBeenCalledTimes(1));
    expect(localDb.destroy).not.toHaveBeenCalled();
    expect(getPendingLocalDatabaseCleanup(databaseName)).toBeNull();
  });

  it("keeps the Bible database when its provider unmounts normally", async () => {
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("bible-only");
    const churchId = "bible-provider-unmount";
    mockCouchSessionFetch();
    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => expect(replicationCalls).toHaveLength(1));
    expect(replicationCalls[0].name).toContain("bibles");
    const bibleDatabase = mockPouchInstances.find((instance) => instance.name === "worship-sync-bibles")!;

    view.unmount();

    await waitFor(() => expect(bibleDatabase.close).toHaveBeenCalledTimes(1));
    expect(bibleDatabase.destroy).not.toHaveBeenCalled();
    expect(getPendingLocalDatabaseCleanup(bibleDatabase.name)).toBeNull();
  });

  it("cancels a pending initial pull on normal unmount without losing its database", async () => {
    const churchId = "unmount-pending-initial-pull";
    const databaseName = `worship-sync-${churchId}`;
    completeInitialPullAutomatically = false;
    mockCouchSessionFetch();
    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    const localDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    const initialPull = initialPullHandles[0];

    view.unmount();
    await waitFor(() => expect(initialPull.cancel).toHaveBeenCalled());
    await waitFor(() => expect(localDb.close).toHaveBeenCalledTimes(1));
    expect(localDb.destroy).not.toHaveBeenCalled();
    expect(getPendingLocalDatabaseCleanup(databaseName)).toBeNull();
    await act(async () => {
      initialPull.emit("complete", { status: "complete", docs_written: 10, last_seq: 10 });
      for (let index = 0; index < 10; index += 1) await Promise.resolve();
    });
    expect(hasSuccessfulInitialContentReplication(databaseName)).toBe(false);
  });

  it("reports replication inactivity after foreground time and keeps ownership until settlement", async () => {
    jest.useFakeTimers();
    const churchId = "abandoned-recovery-timeout";
    const databaseName = `worship-sync-${churchId}`;
    const ownerKey = JSON.stringify([
      churchId,
      "same-owner",
      churchId,
      "workstation",
      "",
      "test-user",
      "full",
      "admin",
      { teams: "edit" },
    ]);
    await beginLocalDatabaseCleanup(databaseName, "logout", ownerKey);
    completeAbandonedCleanupAutomatically = false;
    mockCouchSessionFetch();
    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
          userId: "same-owner",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await act(async () => {
      for (let index = 0; index < 80; index += 1) await Promise.resolve();
    });
    expect(abandonedRecoveryCalls).toHaveLength(1);
    const recovery = abandonedRecoveryCalls[0];
    const localDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    recovery.handle.cancel.mockImplementation(() => new Promise(() => undefined));
    await act(async () => {
      for (let interval = 0; interval < 3; interval += 1) {
        await jest.advanceTimersByTimeAsync(40_000);
        recovery.handle.emit("active");
        recovery.handle.emit("paused");
        recovery.handle.emit("checkpoint", { start_next_batch: interval + 1 });
        recovery.handle.emit("checkpoint", { pending_batch: interval + 1 });
        recovery.handle.emit("checkpoint", { revs_diff: { id: "song" } });
      }
    });
    expect(screen.getByTestId("startup-failure")).not.toBeEmptyDOMElement();
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({ status: "pending" });
    expect(localDb.close).not.toHaveBeenCalled();
    expect(localDb.destroy).not.toHaveBeenCalled();

    await act(async () => {
      recovery.handle.emit("complete", {
        status: "complete",
        ok: true,
        docs_written: 1,
        doc_write_failures: 0,
        errors: [],
        last_seq: 1,
      });
      for (let index = 0; index < 20; index += 1) await Promise.resolve();
    });
    expect(localDb.close).toHaveBeenCalledTimes(1);
    expect(localDb.destroy).not.toHaveBeenCalled();
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({ status: "pending" });
    view.unmount();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it("allows recovery to progress for several minutes beyond the prior 30-second limit", async () => {
    jest.useFakeTimers();
    const churchId = "abandoned-recovery-long-progress";
    const databaseName = `worship-sync-${churchId}`;
    const ownerKey = JSON.stringify([
      churchId,
      "same-owner",
      churchId,
      "workstation",
      "",
      "test-user",
      "full",
      "admin",
      { teams: "edit" },
    ]);
    await beginLocalDatabaseCleanup(databaseName, "logout", ownerKey);
    completeAbandonedCleanupAutomatically = false;
    mockCouchSessionFetch();
    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
          userId: "same-owner",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await act(async () => { for (let index = 0; index < 80; index += 1) await Promise.resolve(); });
    expect(abandonedRecoveryCalls).toHaveLength(1);
    const recovery = abandonedRecoveryCalls[0];

    await act(async () => {
      for (let batch = 1; batch <= 3; batch += 1) {
        await jest.advanceTimersByTimeAsync(55_000);
        recovery.handle.emit("checkpoint", { checkpoint: batch });
      }
      await jest.advanceTimersByTimeAsync(35_000);
      recovery.handle.emit("change", { docs_written: 1, docs: [{ _id: "saved-song" }] });
      await jest.advanceTimersByTimeAsync(80_000);
    });
    expect(screen.getByTestId("startup-failure")).toBeEmptyDOMElement();
    expect(getPendingLocalDatabaseCleanup(databaseName)).toMatchObject({ status: "pending" });
    expect(mockPouchInstances.find((instance) => instance.name === databaseName)?.close)
      .not.toHaveBeenCalled();

    await act(async () => {
      recovery.handle.emit("complete", {
        status: "complete",
        ok: true,
        docs_written: 1,
        doc_write_failures: 0,
        errors: [],
        last_seq: 3,
      });
      for (let index = 0; index < 40; index += 1) await Promise.resolve();
    });
    await waitFor(() => expect(getPendingLocalDatabaseCleanup(databaseName)).toBeNull());
    expect(screen.getByTestId("startup-failure")).toBeEmptyDOMElement();
    view.unmount();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it("pauses recovery inactivity while hidden and grants a fresh window after a delayed timer", async () => {
    jest.useFakeTimers();
    previousDocumentVisibilityDescriptor = Object.getOwnPropertyDescriptor(document, "visibilityState");
    let visibilityState: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibilityState,
    });
    const churchId = "abandoned-recovery-backgrounded";
    const databaseName = `worship-sync-${churchId}`;
    const ownerKey = JSON.stringify([
      churchId,
      "same-owner",
      churchId,
      "workstation",
      "",
      "test-user",
      "full",
      "admin",
      { teams: "edit" },
    ]);
    await beginLocalDatabaseCleanup(databaseName, "logout", ownerKey);
    completeAbandonedCleanupAutomatically = false;
    mockCouchSessionFetch();
    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          loginState: "success",
          sessionKind: "workstation",
          churchId,
          database: churchId,
          userId: "same-owner",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await act(async () => { for (let index = 0; index < 80; index += 1) await Promise.resolve(); });
    expect(abandonedRecoveryCalls).toHaveLength(1);

    await act(async () => {
      visibilityState = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      await jest.advanceTimersByTimeAsync(180_000);
    });
    expect(screen.getByTestId("startup-failure")).toBeEmptyDOMElement();
    visibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    jest.setSystemTime(Date.now() + 10 * 60_000);
    await act(async () => { await jest.advanceTimersByTimeAsync(120_000); });
    expect(screen.getByTestId("startup-failure")).toBeEmptyDOMElement();

    await act(async () => {
      abandonedRecoveryCalls[0].handle.emit("complete", {
        status: "complete",
        ok: true,
        docs_written: 0,
        doc_write_failures: 0,
        errors: [],
        last_seq: 1,
      });
      for (let index = 0; index < 40; index += 1) await Promise.resolve();
    });
    await waitFor(() => expect(getPendingLocalDatabaseCleanup(databaseName)).toBeNull());
    view.unmount();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it("keeps a previously verified local database ready while the server is unavailable", async () => {
    jest.useFakeTimers();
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
    jest.clearAllTimers();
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

  it("does not grant readiness when the verified local checkpoint cannot be saved", async () => {
    completeInitialPullAutomatically = false;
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
          churchId: "checkpoint-write-failure",
          database: "checkpoint-write-failure",
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    const databaseName = "worship-sync-checkpoint-write-failure";
    const localDb = mockPouchInstances.find((instance) => instance.name === databaseName)!;
    localDb.put.mockRejectedValueOnce(new Error("QuotaExceededError"));
    act(() => initialPullHandles[0].emit("complete", { ok: true }));

    await waitFor(() => expect(screen.getByTestId("startup-failure")).toHaveTextContent("local-storage"));
    expect(screen.getByTestId("bootstrap-ready")).toHaveTextContent("no");
    expect(screen.getByTestId("has-db")).toHaveTextContent("yes");
    expect(hasSuccessfulInitialContentReplication(databaseName)).toBe(false);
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
    expect(global.fetch).toHaveBeenCalledTimes(6);
    expect(screen.getByTestId("startup-failure")).toHaveTextContent(
      "server-connection",
    );
    expect(screen.getByTestId("message")).toHaveTextContent(
      "couldn't connect to the server after 5 retries",
    );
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
    expect(global.fetch).toHaveBeenCalledTimes(6);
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
        headers: { get: () => "application/json" },
        json: async () => ({ success: true }),
      })
      .mockReturnValueOnce(oldRenewal)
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
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(2));
    view.rerender(renderForChurch("church-b"));
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(3));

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
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(2));
    view.unmount();

    resolveRenewal({
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    await act(async () => { await renewal; await Promise.resolve(); });

    expect(liveSyncHandles).toHaveLength(1);
  });
});
