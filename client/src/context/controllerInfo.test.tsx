import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider, useSelector } from "react-redux";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import store from "../store/store";
import { flushItemCacheChanges } from "../store/itemCacheSync";
import ControllerInfoProvider, {
  canRetrySync413,
  cancelSongV2CleanupMaintenance,
  ControllerInfoContext,
  getContentDatabaseRecoveryMessage,
  nextSyncBatchSize,
  scheduleSongV2CleanupMaintenance,
  setGlobalContentDatabase,
} from "./controllerInfo";
import { GlobalInfoContext } from "./globalInfo";
import { ToastContext } from "./toastContext";
import { createMockGlobalContext } from "../test/mocks";
import {
  isContentReplicationIdle,
  hasSuccessfulInitialContentReplication,
  hasSuccessfulLiveContentReplication,
} from "../utils/contentReplicationActivity";
import * as authStorage from "../utils/authStorage";
import * as couchDbCredentials from "../utils/couchDbCredentials";
import * as runtimeEnvironment from "../utils/environment";
import * as startupDiagnostics from "../utils/startupDiagnostics";
import { getReplicationDiagnosticsSnapshot } from "../utils/replicationDiagnostics";
import {
  getContentDatabaseRecoveryCopy,
  retainedContentDatabaseCleanupConfirmationMessage,
} from "../utils/contentDatabaseRecoveryUi";
import { getActiveContentDatabaseOwner } from "../store/deferredItemMutations";
import {
  recordDeniedContentRecoveryNeeded,
  recordDeniedContentRevisions,
} from "../utils/deniedContentReplication";
import AppEntry from "../pages/AppEntry";

const mockNativeRecoveryListeners: Array<(event: any) => void> = [];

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

jest.mock("../utils/nativeLifecycle", () => ({
  subscribeToNativeRecovery: jest.fn((recover: (event: any) => void) => {
    mockNativeRecoveryListeners.push(recover);
    let wasOffline = false;
    const onOffline = () => { wasOffline = true; };
    const onOnline = () => {
      if (!wasOffline) return;
      wasOffline = false;
      recover({ reason: "connectivity", interruptedAt: null });
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      const index = mockNativeRecoveryListeners.indexOf(recover);
      if (index >= 0) mockNativeRecoveryListeners.splice(index, 1);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }),
}));

jest.mock("../utils/contentDatabaseRecovery", () => ({
  ...jest.requireActual("../utils/contentDatabaseRecovery"),
  acquireContentSessionLock: jest.fn().mockResolvedValue(null),
  cleanupRetainedContentDatabase: jest.fn().mockResolvedValue("not-due"),
  getPersistedContentDatabaseRecovery: jest.fn().mockResolvedValue(undefined),
  prepareContentDatabaseRecovery: jest.fn(async ({ baseDatabaseName }: { baseDatabaseName: string }) => ({
    enabled: true,
    selectedDatabaseName: baseDatabaseName,
    status: "healthy",
  })),
  retryContentDatabaseRecovery: jest.fn(),
  runContentDatabaseRecovery: jest.fn(),
  setContentDatabaseRecoveryDeferred: jest.fn(),
  supportsContentDatabaseStructuralRecovery: (adapter: string) => adapter === "idb",
  tryAcquireContentRecoveryLock: jest.fn().mockResolvedValue(null),
}));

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
  revsDiff: jest.Mock;
  sync: jest.Mock;
  replicate: { to: jest.Mock };
}> = [];
let mockLocalItemDocs: Array<Record<string, unknown>> = [];
const liveSyncHandles: Array<{
  databaseName: string;
  remoteDatabaseName: string;
  cancel: jest.Mock;
  emit: (event: string, value?: any) => void;
  pushLocalDocument: (id: string) => Promise<void>;
  pullRemoteDocument: (id: string) => Promise<void>;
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
let localCheckpointVerificationFailureName: string | null = null;
let deferredLocalItemSnapshot: Promise<unknown> | null = null;
const verifiedCheckpointDatabaseNames = new Set<string>();
const mockDatabaseDocuments = new Map<string, Map<string, Record<string, unknown>>>();
let reuseMockDatabaseDocuments = false;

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
    let localDocs = reuseMockDatabaseDocuments
      ? mockDatabaseDocuments.get(name)
      : undefined;
    if (!localDocs) {
      localDocs = new Map<string, Record<string, unknown>>();
      if (reuseMockDatabaseDocuments) mockDatabaseDocuments.set(name, localDocs);
    }
    const originalBulkDocs = jest.fn().mockResolvedValue([]);
    const instance = {
      name,
      adapter: "cordova-sqlite",
      info: jest.fn(async () => ({ db_name: name, doc_count: mockLocalItemDocs.length, update_seq: 0 })),
      get: jest.fn(async (id: string) => {
        if (
          id === "_local/worship-sync-initial-content-replication-v1" &&
          name === localCheckpointVerificationFailureName
        ) {
          throw new Error("Local checkpoint storage is unavailable");
        }
        if (
          id === "_local/worship-sync-initial-content-replication-v1" &&
          verifiedCheckpointDatabaseNames.has(name)
        ) {
          return {
            _id: id,
            localDatabaseName: name,
            sourceDatabaseName: name.replace(/-recovery-generation-\d+$/, ""),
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
        const remoteName = (_remote as { name: string }).name;
        liveSyncHandles.push({
          databaseName: name,
          remoteDatabaseName: remoteName,
          cancel: handle.cancel,
          emit: handle.emit,
          pushLocalDocument: async (id: string) => {
            const doc = localDocs!.get(id);
            if (!doc) throw new Error(`Missing local test document: ${id}`);
            const remoteDocs = mockDatabaseDocuments.get(remoteName)!;
            remoteDocs.set(id, { ...doc });
          },
          pullRemoteDocument: async (id: string) => {
            const remoteDocs = mockDatabaseDocuments.get(remoteName)!;
            const doc = remoteDocs.get(id);
            if (!doc) throw new Error(`Missing remote test document: ${id}`);
            localDocs!.set(id, { ...doc });
          },
        });
        return handle;
      }),
      replicate: {
        to: jest.fn((target: unknown, options?: Record<string, unknown>) => {
          const handle = createSyncHandle(completeInitialPullAutomatically);
          replicationCalls.push({
            name,
            targetName: (target as { name?: string })?.name,
            options,
            handle,
          });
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
      revsDiff: jest.fn(async () => ({})),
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
      <div data-testid="connection-failure-reason">{context?.connectionStatus.failureReason}</div>
      <div data-testid="message">{context?.connectionStatus.message}</div>
      <div data-testid="has-db">{context?.db ? "yes" : "no"}</div>
      <div data-testid="content-db-name">{context?.db?.name}</div>
      <div data-testid="recovery-status">{context?.contentDatabaseRecovery?.status}</div>
      <div data-testid="recovery-message">{context?.contentDatabaseRecovery?.message}</div>
      <div data-testid="recovery-content-available">{String(context?.contentDatabaseRecovery?.savedContentAvailable ?? false)}</div>
      <div data-testid="recovery-enabled">{String(context?.isContentDatabaseRecoveryEnabled ?? false)}</div>
      <div data-testid="recovery-sync-resumed">{String(context?.contentDatabaseRecovery?.syncResumed ?? false)}</div>
      <div data-testid="recovery-progress">{JSON.stringify(context?.contentDatabaseRecovery?.progress ?? null)}</div>
      <div data-testid="bootstrap-ready">{context?.bootstrapReady ? "yes" : "no"}</div>
      <div data-testid="has-bible-db">{context?.bibleDb ? "yes" : "no"}</div>
      <div data-testid="bible-progress">{context?.bibleDbProgress}</div>
      <div data-testid="startup-stage">{context?.startupInfo?.stage}</div>
      <div data-testid="startup-failure">{context?.startupInfo?.failure?.kind}</div>
      <div data-testid="failure-message">{context?.startupInfo?.failure?.message}</div>
      <div data-testid="bible-failure">{context?.bibleStartupFailure?.kind}</div>
      <button type="button" onClick={() => context?.pullFromRemote()}>Pull</button>
      <button type="button" onClick={() => void context?.recoverContentReplication()}>Recover content</button>
      <button type="button" onClick={() => context?.retryBibleSetup()}>Retry Bible</button>
      <button type="button" onClick={() => void context?.retryContentDatabaseRecovery?.()}>Retry recovery</button>
    </div>
  );
};

const RecoveryNavigationProbe = () => {
  const navigate = useNavigate();
  const location = useLocation();
  if (location.pathname === "/") return <AppEntry />;
  return (
    <>
      <Probe />
      <div data-testid="route-path">{location.pathname}</div>
      <button type="button" onClick={() => navigate("/workstation/settings")}>Settings</button>
      <button type="button" onClick={() => navigate("/workstation/operator")}>Operator</button>
      <button type="button" onClick={() => navigate("/")}>Home entry</button>
    </>
  );
};

describe("ControllerInfoProvider", () => {
  it("uses the approved brief copy for the ordinary recovery prerequisite", () => {
    const message = getContentDatabaseRecoveryMessage({
      status: "deferred",
      reason: "multiple-contexts",
    });

    expect(message).toBe("WorshipSync needs to fix an issue on this device before your changes can sync.");
    expect(message).not.toMatch(/browser profile|Electron|other church devices|revision/i);
  });

  it("provides reason-specific next steps and keeps the same-storage confirmation separate", () => {
    const network = getContentDatabaseRecoveryCopy("network-or-authentication");
    expect(network.message).toMatch(/reconnect to the internet and sign in if asked/i);
    expect(network.message).not.toMatch(/close other/i);

    const unsynced = getContentDatabaseRecoveryCopy("local-revisions-not-acknowledged");
    expect(unsynced.message).toMatch(/Some changes haven't synced yet/i);
    expect(unsynced.message).toMatch(/keep this window open/i);

    const accessDenied = getContentDatabaseRecoveryCopy("server-access-denied");
    expect(accessDenied.message).toMatch(/server denied access/i);
    expect(accessDenied.message).toMatch(/account's content access/i);
    expect(accessDenied.message).toMatch(/saved content on this device is unchanged/i);
    expect(accessDenied.actionLabel).toBe("Try again");

    const ordinary = getContentDatabaseRecoveryCopy("single-context-prerequisite");
    expect(ordinary.title).toBe("Sync paused");
    expect(ordinary.actionLabel).toBe("Fix sync");
    expect(ordinary.confirmation).toEqual({
      title: "Fix synchronization",
      message: "WorshipSync needs to repair how content is stored on this device.",
      safetyMessage: "Save any unfinished work and close any other open WorshipSync tabs or windows before continuing.",
      confirmLabel: "Fix and restart",
    });

    expect(getContentDatabaseRecoveryCopy("replacement-missing-after-cutover").actionLabel).toBeUndefined();
    expect(getContentDatabaseRecoveryCopy("recovery-unsupported", { terminalRecoveryFailure: true }).actionLabel).toBeUndefined();
    expect(getContentDatabaseRecoveryCopy("recovery-disabled-after-deferral").actionLabel).toBeUndefined();
    expect(getContentDatabaseRecoveryCopy("recovery-disabled-after-deferral", { recoveryEnabled: true })).toMatchObject({
      actionLabel: "Try again",
      message: "Sync is still paused on this device. Try again to restore it.",
    });
    expect(retainedContentDatabaseCleanupConfirmationMessage).toContain(
      "Save any unfinished work and close any other open WorshipSync tabs or windows before continuing.",
    );
    expect(retainedContentDatabaseCleanupConfirmationMessage).toContain("Cancel keeps it.");
    expect(retainedContentDatabaseCleanupConfirmationMessage).not.toMatch(/browser profile|Electron|other church devices/i);
  });

  const renderAuthenticatedStartup = (
    path = "/workstation/operator",
    showToast?: jest.Mock,
    navigationProbe = false,
  ) => render(
    <Provider store={store}>
      <GlobalInfoContext.Provider value={createMockGlobalContext({
        loginState: "success",
        sessionKind: "workstation",
        database: "startup-test-church",
      }) as any}>
        <MemoryRouter initialEntries={[path]}>
          <ToastContext.Provider value={showToast ? {
            showToast,
            updateToast: jest.fn(),
            removeToast: jest.fn(),
          } : null}>
            <ControllerInfoProvider>{navigationProbe ? <RecoveryNavigationProbe /> : <Probe />}</ControllerInfoProvider>
          </ToastContext.Provider>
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
    const recovery = jest.requireMock("../utils/contentDatabaseRecovery") as Record<string, jest.Mock>;
    recovery.acquireContentSessionLock.mockReset().mockResolvedValue(null);
    recovery.cleanupRetainedContentDatabase.mockReset().mockResolvedValue("not-due");
    recovery.getPersistedContentDatabaseRecovery.mockReset().mockResolvedValue(undefined);
    recovery.prepareContentDatabaseRecovery.mockReset().mockImplementation(async ({ baseDatabaseName }: { baseDatabaseName: string }) => ({
      enabled: true,
      selectedDatabaseName: baseDatabaseName,
      status: "healthy",
    }));
    recovery.retryContentDatabaseRecovery.mockReset();
    recovery.runContentDatabaseRecovery.mockReset();
    recovery.setContentDatabaseRecoveryDeferred.mockReset();
    recovery.tryAcquireContentRecoveryLock.mockReset().mockResolvedValue(null);
    jest.mocked(runtimeEnvironment.isCapacitorNative).mockReturnValue(false);
    mockNativeRecoveryListeners.length = 0;
    jest.mocked(runtimeEnvironment.usesHumanBearerAuthentication).mockReturnValue(false);
    mockLocalItemDocs = [];
    mockPouchInstances.length = 0;
    liveSyncHandles.length = 0;
    mockDatabaseDocuments.clear();
    reuseMockDatabaseDocuments = false;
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
    localCheckpointVerificationFailureName = null;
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

  it("continues initial pull progress across credential renewal and leaves a healthy resumed live sync alone", async () => {
    completeInitialPullAutomatically = false;
    resolveCouchSession();
    renderAuthenticatedStartup();

    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    act(() => {
      initialPullHandles[0].emit("change", { pending: 10, docs: [{ _id: "first-batch" }] });
      initialPullHandles[0].emit("change", { pending: 6, docs: [{ _id: "second-batch" }] });
    });
    expect(screen.getByTestId("progress")).toHaveTextContent("40");

    await act(async () => {
      initialPullHandles[0].emit("error", { status: 401, name: "unauthorized" });
    });
    await waitFor(() => expect(initialPullHandles).toHaveLength(2));
    expect(screen.getByTestId("progress")).toHaveTextContent("40");
    act(() => initialPullHandles[1].emit("change", {
      pending: 5,
      docs: [{ _id: "third-batch" }],
    }));
    expect(screen.getByTestId("progress")).toHaveTextContent("50");

    const contentPulls = replicationCalls.filter(({ options }) =>
      JSON.stringify(options?.selector) === JSON.stringify({ _id: { $ne: "media" } }),
    );
    expect(contentPulls).toHaveLength(2);
    expect(contentPulls[1]).toMatchObject({
      name: contentPulls[0].name,
      targetName: contentPulls[0].targetName,
      options: contentPulls[0].options,
    });

    await act(async () => initialPullHandles[1].emit("complete", { ok: true }));
    await waitFor(() => expect(liveSyncHandles).toHaveLength(1));
    const resumedAt = performance.now() - 1;
    act(() => liveSyncHandles[0].emit("paused"));
    const recover = mockNativeRecoveryListeners.at(-1)!;
    act(() => recover({
      reason: "foreground",
      interruptedAt: resumedAt - 15_000,
      resumedAt,
      native: true,
    }));
    expect(liveSyncHandles).toHaveLength(1);
    expect(liveSyncHandles[0].cancel).not.toHaveBeenCalled();
  });

  it("restarts content replication when its idle state predates foreground return", async () => {
    completeInitialPullAutomatically = false;
    resolveCouchSession();
    renderAuthenticatedStartup();

    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    await act(async () => initialPullHandles[0].emit("complete", { ok: true }));
    await waitFor(() => expect(liveSyncHandles).toHaveLength(1));
    act(() => liveSyncHandles[0].emit("paused"));

    const recover = mockNativeRecoveryListeners.at(-1)!;
    act(() => recover({
      reason: "foreground",
      interruptedAt: Date.now() - 15_000,
      resumedAt: performance.now() + 1,
      native: true,
    }));

    await waitFor(() => expect(liveSyncHandles).toHaveLength(2));
    expect(liveSyncHandles[0].cancel).toHaveBeenCalled();
  });

  it("restarts the initial content pull when foreground returns without fresh replication state", async () => {
    completeInitialPullAutomatically = false;
    resolveCouchSession();
    renderAuthenticatedStartup();

    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    const recover = mockNativeRecoveryListeners.at(-1)!;
    act(() => recover({
      reason: "foreground",
      interruptedAt: Date.now() - 15_000,
      resumedAt: performance.now() + 1,
      native: true,
    }));

    await waitFor(() => expect(initialPullHandles).toHaveLength(2));
  });

  it("shows an indeterminate resuming state when saved data makes a fresh progress baseline unreliable", async () => {
    completeInitialPullAutomatically = false;
    mockLocalItemDocs = [{ _id: "saved-local-document", type: "song" }];
    resolveCouchSession();
    renderAuthenticatedStartup();

    await waitFor(() => expect(initialPullHandles).toHaveLength(1));
    expect(screen.getByTestId("progress")).toBeEmptyDOMElement();
    expect(screen.getByTestId("startup-stage")).toHaveTextContent("resuming-database-content");
    act(() => initialPullHandles[0].emit("change", {
      pending: 20,
      docs: [{ _id: "more-remote-data" }],
    }));
    expect(screen.getByTestId("progress")).toBeEmptyDOMElement();
    expect(screen.getByTestId("startup-stage")).toHaveTextContent("resuming-database-content");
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
        instance.originalBulkDocs.mock.calls.length > 0,
    );
    expect(seededDb?.originalBulkDocs).toHaveBeenCalledWith(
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

  it("uses the stable workstation device identity for content and Bible credentials", async () => {
    completeInitialPullAutomatically = false;
    jest.spyOn(couchDbCredentials, "isScopedCouchDbAuthEnabled").mockReturnValue(true);
    const ensureCredential = jest.spyOn(couchDbCredentials, "ensureScopedCouchDbCredential").mockResolvedValue();
    const createFetch = jest.spyOn(couchDbCredentials, "createScopedCouchDbFetch")
      .mockReturnValue(jest.fn() as unknown as typeof fetch);
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ version: "test", couchDbAuthMode: "scoped" }),
    });

    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({
          database: "booth-church",
          churchId: "church-1",
          userId: "",
          sessionKind: "workstation",
          device: { deviceId: "booth-device-7" },
        }) as any}>
          <MemoryRouter initialEntries={["/workstation/operator"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => expect(ensureCredential).toHaveBeenCalledWith(expect.objectContaining({
      accountId: "workstation:booth-device-7",
      churchId: "church-1",
      databaseKey: "booth-church",
    })));
    expect(createFetch).toHaveBeenCalledWith(expect.objectContaining({
      accountId: "workstation:booth-device-7",
      churchId: "church-1",
      databaseKey: "booth-church",
    }));
    expect(getActiveContentDatabaseOwner()).toMatchObject({ accountId: "workstation:booth-device-7" });
  });

  it("keeps church status healthy and blocks Bible access after scoped authorization fails", async () => {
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
    expect(screen.getByTestId("bible-progress")).toHaveTextContent("0");
    expect(screen.getByTestId("bible-failure")).toHaveTextContent("authentication");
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
    expect(screen.getByTestId("bible-progress")).toHaveTextContent("0");
    expect(replicationCalls.filter(({ name }) => name.includes("worship-sync-bibles"))).toHaveLength(2);
    act(() => bibleInitialPullHandles[1].emit("complete", { ok: true }));
    await waitFor(() => expect(screen.getByTestId("bible-progress")).toHaveTextContent("100"));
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

  it("opens the persisted selected generation during diagnostic startup after a deferred subsequent generation", async () => {
    const recovery = jest.requireMock("../utils/contentDatabaseRecovery");
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("replication-only");
    verifiedCheckpointDatabaseNames.add("worship-sync-startup-test-church-recovery-generation-2");
    recovery.getPersistedContentDatabaseRecovery.mockResolvedValue({
      enabled: false,
      selectedDatabaseName: "worship-sync-startup-test-church-recovery-generation-2",
      status: "deferred",
      reason: "recovery-disabled-after-deferral",
      record: {
        tenantId: "startup-test-church",
        baseDatabaseName: "worship-sync-startup-test-church-recovery-generation-1",
        status: "deferred",
        selectedDatabaseName: "worship-sync-startup-test-church-recovery-generation-2",
      },
    });
    resolveCouchSession();
    renderAuthenticatedStartup();

    await waitFor(() => expect(screen.getByTestId("content-db-name")).toHaveTextContent(
      "worship-sync-startup-test-church-recovery-generation-2",
    ));
    expect(screen.getByTestId("recovery-status")).toHaveTextContent("deferred");
    expect(screen.getByTestId("recovery-content-available")).toHaveTextContent("true");
    expect(screen.getByTestId("recovery-enabled")).toHaveTextContent("false");
    expect(mockPouchInstances.map(({ name }) => name)).toContain(
      "worship-sync-startup-test-church-recovery-generation-2",
    );
    expect(replicationCalls.filter(({ name }) => !name.includes("bibles"))).toHaveLength(0);
    const confirm = jest.spyOn(window, "confirm");
    fireEvent.click(screen.getByRole("button", { name: "Retry recovery" }));
    expect(confirm).not.toHaveBeenCalled();
    expect(recovery.retryContentDatabaseRecovery).not.toHaveBeenCalled();
  });

  it("honors a completed selected generation in diagnostic startup mode", async () => {
    const recovery = jest.requireMock("../utils/contentDatabaseRecovery");
    recovery.getPersistedContentDatabaseRecovery.mockResolvedValue({
      enabled: false,
      selectedDatabaseName: "worship-sync-startup-test-church-recovery-generation-2",
      status: "complete",
      record: {
        tenantId: "startup-test-church",
        baseDatabaseName: "worship-sync-startup-test-church",
        status: "complete",
        selectedDatabaseName: "worship-sync-startup-test-church-recovery-generation-2",
      },
    });
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("replication-only");
    resolveCouchSession();
    renderAuthenticatedStartup();

    await waitFor(() => expect(screen.getByTestId("content-db-name")).toHaveTextContent(
      "worship-sync-startup-test-church-recovery-generation-2",
    ));
    expect(mockPouchInstances.map(({ name }) => name)).toContain(
      "worship-sync-startup-test-church-recovery-generation-2",
    );
  });

  it("allows a deferred diagnostic-mode recovery to be retried after normal startup resumes", async () => {
    const recovery = jest.requireMock("../utils/contentDatabaseRecovery");
    recovery.prepareContentDatabaseRecovery.mockResolvedValue({
      enabled: true,
      selectedDatabaseName: "worship-sync-startup-test-church-recovery-generation-2",
      status: "deferred",
      reason: "recovery-disabled-after-deferral",
      record: {
        tenantId: "startup-test-church",
        baseDatabaseName: "worship-sync-startup-test-church",
        status: "deferred",
        reason: "recovery-disabled-after-deferral",
        selectedDatabaseName: "worship-sync-startup-test-church-recovery-generation-2",
      },
    });
    resolveCouchSession();
    renderAuthenticatedStartup();

    await waitFor(() => expect(screen.getByTestId("recovery-status")).toHaveTextContent("deferred"));
    expect(screen.getByTestId("recovery-enabled")).toHaveTextContent("true");
    expect(screen.getByTestId("recovery-message")).toHaveTextContent("Sync is still paused on this device. Try again to restore it.");
  });

  it("defers pathological startup until the operator confirms the same-storage update prerequisite", async () => {
    const recovery = jest.requireMock("../utils/contentDatabaseRecovery") as Record<string, jest.Mock>;
    recovery.tryAcquireContentRecoveryLock.mockResolvedValue({ mode: "exclusive", release: jest.fn() });
    recovery.prepareContentDatabaseRecovery.mockResolvedValue({
      enabled: true,
      selectedDatabaseName: "worship-sync-startup-test-church",
      status: "optimizing",
      record: {
        tenantId: "church-1",
        baseDatabaseName: "worship-sync-startup-test-church",
        status: "eligible",
        selectedDatabaseName: "worship-sync-startup-test-church",
        attemptCount: 0,
      },
    });
    resolveCouchSession();
    renderAuthenticatedStartup();

    await waitFor(() => expect(screen.getByTestId("recovery-status")).toHaveTextContent("deferred"));
    expect(screen.getByTestId("recovery-message")).toHaveTextContent("WorshipSync needs to fix an issue on this device before your changes can sync.");
    expect(recovery.runContentDatabaseRecovery).not.toHaveBeenCalled();
    expect(replicationCalls.filter(({ name }) => !name.includes("bibles"))).toHaveLength(0);
  });

  it("keeps the selected generation available when the operator cancels recovery retry", async () => {
    const recovery = jest.requireMock("../utils/contentDatabaseRecovery") as Record<string, jest.Mock>;
    const selectedGeneration = "worship-sync-startup-test-church-recovery-generation-1";
    recovery.prepareContentDatabaseRecovery.mockResolvedValue({
      enabled: true,
      selectedDatabaseName: selectedGeneration,
      status: "deferred",
      reason: "network-or-authentication",
      record: {
        tenantId: "church-1",
        baseDatabaseName: "worship-sync-startup-test-church",
        status: "deferred",
        selectedDatabaseName: selectedGeneration,
        attemptCount: 1,
      },
    });
    const confirm = jest.spyOn(window, "confirm").mockReturnValue(false);
    resolveCouchSession();
    renderAuthenticatedStartup();

    await waitFor(() => expect(screen.getByTestId("content-db-name")).toHaveTextContent(selectedGeneration));
    await waitFor(() => expect(screen.getByTestId("recovery-status")).toHaveTextContent("deferred"));
    fireEvent.click(screen.getByRole("button", { name: "Retry recovery" }));

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith(
      "Save any unfinished work and close any other open WorshipSync tabs or windows before continuing. Continue?",
    );
    expect(recovery.retryContentDatabaseRecovery).not.toHaveBeenCalled();
    expect(screen.getByTestId("content-db-name")).toHaveTextContent(selectedGeneration);
    expect(replicationCalls.filter(({ name }) => !name.includes("bibles"))).toHaveLength(0);
  });

  it("does not label a partial selected database as saved content available", async () => {
    const recovery = jest.requireMock("../utils/contentDatabaseRecovery") as Record<string, jest.Mock>;
    const selectedGeneration = "worship-sync-startup-test-church-recovery-generation-1";
    recovery.prepareContentDatabaseRecovery.mockResolvedValue({
      enabled: true,
      selectedDatabaseName: selectedGeneration,
      status: "deferred",
      reason: "network-or-authentication",
      record: {
        tenantId: "church-1",
        baseDatabaseName: selectedGeneration,
        status: "deferred",
        selectedDatabaseName: selectedGeneration,
        attemptCount: 1,
      },
    });
    mockLocalItemDocs = [{ _id: "partial-local-song", type: "song", name: "Partial download" }];
    completeInitialPullAutomatically = false;
    resolveCouchSession();
    renderAuthenticatedStartup();

    await waitFor(() => expect(screen.getByTestId("content-db-name")).toHaveTextContent(selectedGeneration));
    await waitFor(() => expect(screen.getByTestId("recovery-status")).toHaveTextContent("deferred"));
    expect(screen.getByTestId("progress")).not.toHaveTextContent("100");
    expect(screen.getByTestId("recovery-content-available")).toHaveTextContent("false");
    expect(replicationCalls.filter(({ name }) => !name.includes("bibles"))).toHaveLength(0);
  });

  it("keeps ordinary startup and synchronization available when health is unknown", async () => {
    const recovery = jest.requireMock("../utils/contentDatabaseRecovery") as Record<string, jest.Mock>;
    recovery.prepareContentDatabaseRecovery.mockResolvedValue({
      enabled: true,
      selectedDatabaseName: "worship-sync-startup-test-church",
      status: "unknown",
      record: {
        tenantId: "church-1",
        baseDatabaseName: "worship-sync-startup-test-church",
        status: "unknown",
        selectedDatabaseName: "worship-sync-startup-test-church",
        attemptCount: 0,
        lastInspectionAttemptAt: Date.now(),
      },
    });
    resolveCouchSession();
    renderAuthenticatedStartup();

    await waitFor(() => expect(screen.getByTestId("recovery-status")).toHaveTextContent("unknown"));
    await waitFor(() => expect(replicationCalls.some(({ name, options }) =>
      !name.includes("bibles") && options?.retry === true,
    )).toBe(true));
    expect(recovery.runContentDatabaseRecovery).not.toHaveBeenCalled();
  });

  it("selects a verified replacement through the provider and resumes normal synchronization", async () => {
    const showToast = jest.fn();
    const recovery = jest.requireMock("../utils/contentDatabaseRecovery") as Record<string, jest.Mock>;
    const baseDatabase = "worship-sync-startup-test-church";
    const selectedGeneration = "worship-sync-startup-test-church-recovery-generation-1";
    reuseMockDatabaseDocuments = true;
    let finishRecovery!: (result: unknown) => void;
    let recoveryCallbacks!: {
      onPhase: (phase: "audit" | "media" | "replication" | "verification") => void;
      onAuditProgress: (completed: number, total: number) => void;
      onReplicationProgress: (docsRead: number, docsWritten: number) => void;
      onVerificationProgress: (completed: number, total: number) => void;
    };
    recovery.tryAcquireContentRecoveryLock.mockResolvedValue({ mode: "exclusive", release: jest.fn() });
    recovery.prepareContentDatabaseRecovery.mockResolvedValue({
      enabled: true,
      selectedDatabaseName: "worship-sync-startup-test-church",
      status: "optimizing",
      record: {
        tenantId: "church-1",
        baseDatabaseName: "worship-sync-startup-test-church",
        status: "eligible",
        selectedDatabaseName: "worship-sync-startup-test-church",
        attemptCount: 0,
        legacyContextPreparedAt: Date.now(),
      },
    });
    recovery.runContentDatabaseRecovery.mockImplementation((options) => new Promise((resolve) => {
      finishRecovery = resolve;
      recoveryCallbacks = options;
    }));
    const recoveryResult = {
      status: "complete",
      record: {
        tenantId: "church-1",
        baseDatabaseName: baseDatabase,
        status: "complete",
        selectedDatabaseName: selectedGeneration,
        replacementDatabaseName: selectedGeneration,
        attemptCount: 1,
        startedAt: Date.now(),
        originalMetrics: { nodeEntries: 10, duplicateNodeEntries: 4 },
        replacementMetrics: { nodeEntries: 6, duplicateNodeEntries: 0 },
      },
    };
    resolveCouchSession();
    const view = renderAuthenticatedStartup("/workstation/operator", showToast, true);

    await waitFor(() => expect(recovery.runContentDatabaseRecovery).toHaveBeenCalled());
    act(() => {
      recoveryCallbacks.onPhase("audit");
      recoveryCallbacks.onAuditProgress(4, 12);
    });
    await waitFor(() => expect(screen.getByTestId("recovery-progress")).toHaveTextContent('"completed":4,"total":12'));
    act(() => {
      recoveryCallbacks.onPhase("replication");
      recoveryCallbacks.onReplicationProgress(27, 24);
    });
    await waitFor(() => expect(screen.getByTestId("recovery-progress")).toHaveTextContent('"downloadedCount":27'));
    act(() => {
      recoveryCallbacks.onPhase("verification");
      recoveryCallbacks.onVerificationProgress(2, 12);
    });
    await waitFor(() => expect(screen.getByTestId("recovery-progress")).toHaveTextContent('"stage":"verifying","completed":2,"total":12'));
    const originalDb = mockPouchInstances.find(({ name }) => name === baseDatabase)!;
    await originalDb.put({ _id: "pre-recovery-work", value: "keep-on-original" });
    const originalWriteCount = originalDb.put.mock.calls.length;
    const originalBulkWriteCount = originalDb.originalBulkDocs.mock.calls.length;
    await act(async () => finishRecovery(recoveryResult));

    await waitFor(() => expect(screen.getByTestId("content-db-name")).toHaveTextContent(selectedGeneration));
    expect(screen.getByTestId("recovery-status")).toHaveTextContent("complete");
    // The initial pull is remote.replicate.to(local), so its recorded owner is
    // the remote URL. The provider's ordinary bidirectional sync is local.sync(remote).
    await waitFor(() => expect(liveSyncOwners).toContain(selectedGeneration));
    const liveSyncIndex = liveSyncOwners.indexOf(selectedGeneration);
    expect(liveSyncOptions[liveSyncIndex]).toMatchObject({
      retry: true,
      live: true,
      selector: { _id: { $ne: "media" } },
    });
    const liveSync = liveSyncHandles.find(({ databaseName }) => databaseName === selectedGeneration)!;
    expect(screen.getByTestId("recovery-sync-resumed")).toHaveTextContent("false");
    expect(showToast).not.toHaveBeenCalled();
    act(() => liveSync.emit("active"));
    expect(screen.getByTestId("recovery-sync-resumed")).toHaveTextContent("true");
    await waitFor(() => expect(showToast).toHaveBeenCalledTimes(1));
    expect(showToast).toHaveBeenCalledWith("Sync restored.", "success");
    act(() => {
      liveSync.emit("paused");
      liveSync.emit("active");
    });
    expect(showToast).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Operator" }));
    expect(showToast).toHaveBeenCalledTimes(1);
    const replacementDb = mockPouchInstances.find(({ name }) => name === selectedGeneration)!;
    const remoteDb = mockPouchInstances.find(({ name }) => name.includes(`/${baseDatabase}`))!;
    expect(replicationCalls.some(({ name, options }) =>
      name === remoteDb.name && options?.retry === true,
    )).toBe(true);
    expect(replicationCalls.some(({ name, targetName }) =>
      name === remoteDb.name && targetName === selectedGeneration,
    )).toBe(true);

    await replacementDb.put({ _id: "edit-after-cutover", value: "local-edit" });
    await liveSync.pushLocalDocument("edit-after-cutover");
    expect(await remoteDb.get("edit-after-cutover")).toMatchObject({ value: "local-edit" });

    await remoteDb.put({ _id: "remote-edit-after-cutover", value: "remote-edit" });
    await liveSync.pullRemoteDocument("remote-edit-after-cutover");
    expect(await replacementDb.get("remote-edit-after-cutover")).toMatchObject({ value: "remote-edit" });
    expect(await originalDb.get("pre-recovery-work")).toMatchObject({ value: "keep-on-original" });
    expect(originalDb.put).toHaveBeenCalledTimes(originalWriteCount);
    expect(originalDb.originalBulkDocs).toHaveBeenCalledTimes(originalBulkWriteCount);
    expect(liveSyncOwners).not.toContain(baseDatabase);

    // A fresh provider lifecycle must honor the persisted generation and start
    // its ordinary pull/live-sync against that same selected database.
    view.unmount();
    recovery.prepareContentDatabaseRecovery.mockResolvedValue({
      enabled: true,
      selectedDatabaseName: selectedGeneration,
      status: "complete",
      record: recoveryResult.record,
    });
    const { unmount: unmountReloaded } = renderAuthenticatedStartup("/workstation/operator", showToast);
    await waitFor(() => expect(screen.getByTestId("content-db-name")).toHaveTextContent(selectedGeneration));
    await waitFor(() => expect(liveSyncHandles.filter(({ databaseName }) => databaseName === selectedGeneration).length).toBeGreaterThan(1));
    expect(replicationCalls.some(({ name, targetName }) =>
      name.includes(`/${baseDatabase}`) && targetName === selectedGeneration,
    )).toBe(true);
    const reloadedDb = mockPouchInstances.filter(({ name }) => name === selectedGeneration).at(-1)!;
    expect(await reloadedDb.get("edit-after-cutover")).toMatchObject({ value: "local-edit" });
    expect(await reloadedDb.get("remote-edit-after-cutover")).toMatchObject({ value: "remote-edit" });
    expect(showToast).toHaveBeenCalledTimes(1);
    unmountReloaded();

    await replacementDb.put({ _id: "saved-in-generation-a", type: "song", name: "Saved in generation A" });
    verifiedCheckpointDatabaseNames.add(selectedGeneration);
    mockLocalItemDocs = [{ _id: "saved-in-generation-a", type: "song", name: "Saved in generation A" }];
    recovery.prepareContentDatabaseRecovery.mockResolvedValue({
      enabled: true,
      selectedDatabaseName: selectedGeneration,
      status: "deferred",
      reason: "network-or-authentication",
      record: {
        tenantId: "church-1",
        baseDatabaseName: selectedGeneration,
        status: "deferred",
        selectedDatabaseName: selectedGeneration,
        attemptCount: 1,
      },
    });
    const replicationCountBeforeDeferredStartup = replicationCalls.filter(({ name }) => !name.includes("bibles")).length;
    const { unmount: unmountDeferred } = renderAuthenticatedStartup();
    await waitFor(() => expect(screen.getByTestId("content-db-name")).toHaveTextContent(selectedGeneration));
    await waitFor(() => expect(screen.getByTestId("cache-name")).toHaveTextContent("Saved in generation A"));
    expect(screen.getByTestId("recovery-status")).toHaveTextContent("deferred");
    expect(screen.getByTestId("recovery-content-available")).toHaveTextContent("true");
    expect(replicationCalls.filter(({ name }) => !name.includes("bibles"))).toHaveLength(replicationCountBeforeDeferredStartup);
    unmountDeferred();

    const secondGeneration = `${baseDatabase}-recovery-generation-2`;
    let finishSecondRecovery!: (result: unknown) => void;
    recovery.runContentDatabaseRecovery.mockClear();
    recovery.prepareContentDatabaseRecovery.mockResolvedValue({
      enabled: true,
      selectedDatabaseName: selectedGeneration,
      status: "optimizing",
      record: {
        tenantId: "church-1",
        baseDatabaseName: selectedGeneration,
        status: "eligible",
        selectedDatabaseName: selectedGeneration,
        attemptCount: 1,
        legacyContextPreparedAt: Date.now(),
      },
    });
    recovery.runContentDatabaseRecovery.mockImplementation(() => new Promise((resolve) => {
      finishSecondRecovery = resolve;
    }));
    const secondLeaseRelease = jest.fn();
    recovery.tryAcquireContentRecoveryLock.mockResolvedValue({ mode: "exclusive", release: secondLeaseRelease });
    const { unmount: unmountSecondRecovery } = renderAuthenticatedStartup("/workstation/operator", showToast);
    await waitFor(() => expect(recovery.runContentDatabaseRecovery).toHaveBeenCalledTimes(1));
    const secondRun = recovery.runContentDatabaseRecovery.mock.calls[0][0] as {
      baseDatabaseName: string;
      sourceDb: { name: string };
    };
    expect(secondRun.baseDatabaseName).toBe(selectedGeneration);
    expect(secondRun.sourceDb.name).toBe(selectedGeneration);
    expect(secondLeaseRelease).not.toHaveBeenCalled();
    await act(async () => finishSecondRecovery({
      status: "complete",
      record: {
        tenantId: "church-1",
        baseDatabaseName: selectedGeneration,
        status: "complete",
        selectedDatabaseName: secondGeneration,
        replacementDatabaseName: secondGeneration,
        attemptCount: 2,
        originalMetrics: { nodeEntries: 10, duplicateNodeEntries: 5 },
        replacementMetrics: { nodeEntries: 6, duplicateNodeEntries: 0 },
      },
    }));
    await waitFor(() => expect(screen.getByTestId("content-db-name")).toHaveTextContent(secondGeneration));
    await waitFor(() => expect(liveSyncOwners).toContain(secondGeneration));
    const secondReplacementDb = mockPouchInstances.filter(({ name }) => name === secondGeneration).at(-1)!;
    const secondLiveSync = liveSyncHandles.filter(({ databaseName }) => databaseName === secondGeneration).at(-1)!;
    expect(showToast).toHaveBeenCalledTimes(1);
    act(() => secondLiveSync.emit("active"));
    await waitFor(() => expect(showToast).toHaveBeenCalledTimes(2));
    expect(showToast).toHaveBeenLastCalledWith("Sync restored.", "success");
    const currentRemoteDb = mockPouchInstances.find(({ name }) => name.includes(`/${baseDatabase}`))!;
    await secondReplacementDb.put({ _id: "generation-b-push", value: "push from B" });
    await secondLiveSync.pushLocalDocument("generation-b-push");
    expect(await currentRemoteDb.get("generation-b-push")).toMatchObject({ value: "push from B" });
    await currentRemoteDb.put({ _id: "generation-b-pull", value: "pull to B" });
    await secondLiveSync.pullRemoteDocument("generation-b-pull");
    expect(await secondReplacementDb.get("generation-b-pull")).toMatchObject({ value: "pull to B" });
    unmountSecondRecovery();

    recovery.prepareContentDatabaseRecovery.mockResolvedValue({
      enabled: true,
      selectedDatabaseName: secondGeneration,
      status: "complete",
      record: {
        tenantId: "church-1",
        baseDatabaseName: baseDatabase,
        status: "complete",
        selectedDatabaseName: secondGeneration,
      },
    });
    const { unmount: unmountGenerationBReload } = renderAuthenticatedStartup("/workstation/operator", showToast);
    await waitFor(() => expect(screen.getByTestId("content-db-name")).toHaveTextContent(secondGeneration));
    await waitFor(() => expect(liveSyncHandles.filter(({ databaseName }) => databaseName === secondGeneration).length).toBeGreaterThan(1));
    const reloadedGenerationB = mockPouchInstances.filter(({ name }) => name === secondGeneration).at(-1)!;
    expect(await reloadedGenerationB.get("generation-b-push")).toMatchObject({ value: "push from B" });
    expect(await reloadedGenerationB.get("generation-b-pull")).toMatchObject({ value: "pull to B" });
    expect(showToast).toHaveBeenCalledTimes(2);
    unmountGenerationBReload();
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

  it("keeps a completed Bible setup ready through Home entry and controller reentry", async () => {
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("bible-only");
    resolveCouchSession();
    const user = userEvent.setup();
    const bibleInitialPulls = () => replicationCalls.filter(
      ({ name, options }) => name.includes("bibles") && !options?.live,
    );
    renderAuthenticatedStartup("/workstation/operator", undefined, true);

    await waitFor(() => expect(bibleInitialPulls()).toHaveLength(1));
    act(() => {
      bibleInitialPullHandles.at(-1)!.emit("change", { docs: [], pending: 0 });
      bibleInitialPullHandles.at(-1)!.emit("complete", { status: "complete", ok: true });
    });
    await waitFor(() => expect(screen.getByTestId("bible-progress")).toHaveTextContent("100"));
    expect(bibleInitialPulls()).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Home entry" }));
    await waitFor(() => expect(screen.getByTestId("route-path")).toHaveTextContent("/home"));
    expect(screen.getByTestId("bible-progress")).toHaveTextContent("100");
    await user.click(screen.getByRole("button", { name: "Operator" }));

    expect(screen.getByTestId("bible-progress")).toHaveTextContent("100");
    expect(bibleInitialPulls()).toHaveLength(1);
  });

  it("keeps Bible access blocked after failed initial sync and retries on request", async () => {
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("bible-only");
    resolveCouchSession();
    completeInitialPullAutomatically = false;
    const user = userEvent.setup();
    const bibleInitialPulls = () => replicationCalls.filter(
      ({ name, options }) => name.includes("bibles") && !options?.live,
    );
    renderAuthenticatedStartup();

    await waitFor(() => expect(bibleInitialPulls()).toHaveLength(1));
    act(() => bibleInitialPullHandles.at(-1)!.emit("complete", {
      ok: false,
      errors: [{ status: 500, name: "server_error" }],
    }));
    expect(screen.getByTestId("bible-progress")).toHaveTextContent("0");
    expect(screen.getByTestId("bible-failure")).toHaveTextContent("replication");

    await user.click(screen.getByRole("button", { name: "Retry Bible" }));
    await waitFor(() => expect(bibleInitialPulls()).toHaveLength(2));
    act(() => bibleInitialPullHandles.at(-1)!.emit("complete", { ok: true }));
    await waitFor(() => expect(screen.getByTestId("bible-progress")).toHaveTextContent("100"));
    expect(screen.getByTestId("bible-failure")).toBeEmptyDOMElement();
  });

  it("ignores a stale Bible replication completion after the church session changes", async () => {
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("bible-only");
    resolveCouchSession();
    completeInitialPullAutomatically = false;
    const renderProvider = (context: ReturnType<typeof createMockGlobalContext>) => (
      <Provider store={store}>
        <GlobalInfoContext.Provider value={context as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>
    );
    const view = render(renderProvider(createMockGlobalContext({
      database: "church-a",
      churchId: "church-a",
      userId: "user-a",
    })));
    await waitFor(() => expect(bibleInitialPullHandles).toHaveLength(1));
    const oldChurchPull = bibleInitialPullHandles[0];

    view.rerender(renderProvider(createMockGlobalContext({
      database: "church-b",
      churchId: "church-b",
      userId: "user-a",
    })));
    await waitFor(() => expect(bibleInitialPullHandles).toHaveLength(2));
    act(() => oldChurchPull.emit("complete", { ok: true }));
    expect(screen.getByTestId("bible-progress")).toBeEmptyDOMElement();

    act(() => bibleInitialPullHandles[1].emit("complete", { ok: true }));
    await waitFor(() => expect(screen.getByTestId("bible-progress")).toHaveTextContent("100"));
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
    reuseMockDatabaseDocuments = false;
    mockDatabaseDocuments.clear();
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
    expect(isContentReplicationIdle("worship-sync-test")).toBe(false);

    for (let index = 0; index < 5; index += 1) {
      const current = liveSyncHandles[liveSyncHandles.length - 1];
      act(() => current.emit("error", { status: 413, message: "Content Too Large" }));
      await waitFor(() => expect(liveSyncHandles).toHaveLength(index + 2));
      expect(current.cancel).toHaveBeenCalledTimes(1);
      expect(isContentReplicationIdle("worship-sync-test")).toBe(false);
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
    expect(screen.getByTestId("message")).toHaveTextContent("Some changes may not have synced yet");
    expect(screen.getByTestId("message")).toHaveTextContent("contact support before clearing saved content");
    expect(screen.getByTestId("message")).not.toHaveTextContent("database document");
    expect(isContentReplicationIdle("worship-sync-test")).toBe(true);
  });

  it("explains a live content access denial without suggesting a network or sign-in retry", async () => {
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

    act(() => liveSyncHandles[0].emit("error", { status: 403, name: "forbidden" }));

    expect(screen.getByTestId("status")).toHaveTextContent("failed");
    expect(screen.getByTestId("message")).toHaveTextContent(/server denied access/i);
    expect(screen.getByTestId("message")).toHaveTextContent(/contact your church administrator/i);
    expect(screen.getByTestId("message")).toHaveTextContent(/saved changes stay on this device/i);
    expect(screen.getByTestId("message")).not.toHaveTextContent(/check your connection and sign in/i);
    expect(liveSyncHandles[0].cancel).toHaveBeenCalledTimes(1);
  });

  it("renews authentication after a denied revision is durably queued", async () => {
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
    const localDb = mockPouchInstances.find(({ name }) => name === "worship-sync-test")!;
    await localDb.put({ _id: "denied-401-song", _rev: "1-local", type: "item" });
    await recordDeniedContentRevisions(localDb, [{ documentId: "denied-401-song", revisionId: "1-local" }]);
    const queueWritesBeforeDenial = localDb.put.mock.calls.filter(([document]) =>
      (document as { _id?: string })._id === "_local/worshipsync-denied-content",
    ).length;
    expect((await localDb.get("_local/worshipsync-denied-content")).revisions).toEqual([
      { documentId: "denied-401-song", revisionId: "1-local" },
    ]);
    const failedHandle = liveSyncHandles[0];
    act(() => failedHandle.emit("denied", {
      direction: "push",
      doc: { id: "denied-401-song", status: 401, error: "unauthorized" },
    }));
    expect(localDb.put.mock.calls.filter(([document]) =>
      (document as { _id?: string })._id === "_local/worshipsync-denied-content",
    )).toHaveLength(queueWritesBeforeDenial);
    await waitFor(() => expect(liveSyncHandles).toHaveLength(2));
    expect((await localDb.get("_local/worshipsync-denied-content")).revisions).toEqual([]);
    expect(replicationCalls.find(({ options }) =>
      (options?.doc_ids as string[] | undefined)?.includes("denied-401-song"),
    )?.options).toEqual(expect.objectContaining({ checkpoint: false }));
    expect(failedHandle.cancel).toHaveBeenCalledTimes(1);
    expect(liveSyncHandles[1].cancel).not.toHaveBeenCalled();
    expect(isContentReplicationIdle("worship-sync-test")).toBe(false);

    act(() => {
      failedHandle.emit("active");
      failedHandle.emit("paused");
      failedHandle.emit("complete");
      failedHandle.emit("denied", { status: 403, name: "forbidden" });
      failedHandle.emit("error", { status: 500, message: "stale failure" });
    });
    expect(screen.getByTestId("status")).toHaveTextContent("retrying");
    expect(hasSuccessfulLiveContentReplication("worship-sync-test")).toBe(false);
    expect(isContentReplicationIdle("worship-sync-test")).toBe(false);

    act(() => liveSyncHandles[1].emit("active"));
    expect(screen.getByTestId("status")).toHaveTextContent("connected");
    expect(hasSuccessfulLiveContentReplication("worship-sync-test")).toBe(false);
    act(() => liveSyncHandles[1].emit("paused"));
    await waitFor(() => expect(hasSuccessfulLiveContentReplication("worship-sync-test")).toBe(true));
    expect(isContentReplicationIdle("worship-sync-test")).toBe(true);
  });

  it("keeps every outgoing denial in a batch unresolved after the checkpoint barrier", async () => {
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
    const localDb = mockPouchInstances.find(({ name }) => name === "worship-sync-test")!;
    const [{ rev: revisionA }, { rev: revisionB }] = await Promise.all([
      localDb.put({ _id: "blocked-song-a", _rev: "2-a", type: "item" }),
      localDb.put({ _id: "blocked-song-b", _rev: "3-b", type: "item" }),
    ]);
    await recordDeniedContentRevisions(localDb, [
      { documentId: "blocked-song-a", revisionId: revisionA },
      { documentId: "blocked-song-b", revisionId: revisionB },
    ]);

    act(() => {
      liveSyncHandles[0].emit("denied", {
        direction: "push",
        doc: { id: "blocked-song-a", status: 403, error: "forbidden" },
      });
      liveSyncHandles[0].emit("denied", {
        direction: "push",
        doc: { id: "blocked-song-b", status: 403, error: "forbidden" },
      });
    });

    await waitFor(async () => {
      const queue = await localDb.get("_local/worshipsync-denied-content");
      expect(queue.revisions).toEqual([
        { documentId: "blocked-song-a", revisionId: revisionA },
        { documentId: "blocked-song-b", revisionId: revisionB },
      ]);
    });
    expect(screen.getByTestId("status")).toHaveTextContent("failed");
    expect(screen.getByTestId("message")).toHaveTextContent("saved on this device but haven't synced");
    expect(liveSyncHandles).toHaveLength(1);
    expect(liveSyncHandles[0].cancel).not.toHaveBeenCalled();
  });

  it("keeps an unidentified outgoing denial in durable recovery-needed state", async () => {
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
    const localDb = mockPouchInstances.find(({ name }) => name === "worship-sync-test")!;
    await recordDeniedContentRecoveryNeeded(localDb);

    act(() => liveSyncHandles[0].emit("denied", {
      direction: "push",
      doc: { status: 403, error: "forbidden" },
    }));

    await waitFor(async () => {
      const queue = await localDb.get("_local/worshipsync-denied-content");
      expect(queue).toMatchObject({ needsAudit: true, auditSince: 0 });
    });
    expect(screen.getByTestId("status")).toHaveTextContent("failed");
    expect(screen.getByTestId("message")).toHaveTextContent("Some changes need checking before sync can be confirmed");
    expect(liveSyncHandles[0].cancel).not.toHaveBeenCalled();
  });

  it("keeps an incoming denial out of the local write recovery queue", async () => {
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
    const localDb = mockPouchInstances.find(({ name }) => name === "worship-sync-test")!;

    act(() => liveSyncHandles[0].emit("denied", {
      direction: "pull",
      doc: { id: "shared-song", status: 403, error: "forbidden" },
    }));

    expect(screen.getByTestId("message")).toHaveTextContent("Some shared content couldn't sync");
    await expect(localDb.get("_local/worshipsync-denied-content")).rejects.toMatchObject({ status: 404 });
    expect(liveSyncHandles[0].cancel).not.toHaveBeenCalled();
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

  it("replaces an idle live connection and catches up local and remote outline edits", async () => {
    reuseMockDatabaseDocuments = true;
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ success: true, couchDbAuthMode: "legacy" }),
    });
    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({ database: "sync-recovery-test" }) as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(liveSyncHandles).toHaveLength(1));
    const localDb = mockPouchInstances.find(({ name }) => name === "worship-sync-sync-recovery-test")!;
    const remoteDb = mockPouchInstances.find(
      ({ name }) => name === liveSyncHandles[0].remoteDatabaseName,
    )!;
    act(() => liveSyncHandles[0].emit("paused"));
    expect(hasSuccessfulLiveContentReplication(localDb.name)).toBe(true);

    await localDb.put({ _id: "local-outline-edit", title: "Local edit" });
    await remoteDb.put({ _id: "remote-outline-edit", title: "Remote edit" });
    fireEvent.click(screen.getByRole("button", { name: "Recover content" }));
    fireEvent.click(screen.getByRole("button", { name: "Recover content" }));

    await waitFor(() => expect(liveSyncHandles).toHaveLength(2));
    expect(liveSyncHandles[0].cancel).toHaveBeenCalled();
    expect(liveSyncHandles[1].remoteDatabaseName).toBe(liveSyncHandles[0].remoteDatabaseName);
    expect(liveSyncOptions[1]).toEqual(expect.objectContaining({
      retry: true,
      live: true,
      selector: { _id: { $ne: "media" } },
    }));
    await liveSyncHandles[1].pushLocalDocument("local-outline-edit");
    await liveSyncHandles[1].pullRemoteDocument("remote-outline-edit");
    await expect(remoteDb.get("local-outline-edit")).resolves.toMatchObject({ title: "Local edit" });
    await expect(localDb.get("remote-outline-edit")).resolves.toMatchObject({ title: "Remote edit" });

    act(() => liveSyncHandles[1].emit("paused"));
    expect(screen.getByTestId("status")).toHaveTextContent("connected");
    expect(hasSuccessfulLiveContentReplication(localDb.name)).toBe(true);
  });

  it("recovers live replication after a failed manual pull", async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ success: true, couchDbAuthMode: "legacy" }),
    });
    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({ database: "sync-manual-recovery" }) as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(liveSyncHandles).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "Pull" }));
    await waitFor(() => expect(replicationCalls.some(({ options }) => options?.retry === false)).toBe(true));
    const manualPull = replicationCalls.find(({ options }) => options?.retry === false)!;
    act(() => manualPull.handle.emit("error", { status: 503, name: "network_error" }));
    fireEvent.click(screen.getByRole("button", { name: "Recover content" }));

    await waitFor(() => expect(liveSyncHandles).toHaveLength(2));
    expect(liveSyncHandles[0].cancel).toHaveBeenCalled();
    expect(liveSyncOptions[1]).toEqual(expect.objectContaining({ retry: true, live: true }));
  });

  it("recovers after an unexpected live replication termination and ignores retired callbacks", async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ success: true, couchDbAuthMode: "legacy" }),
    });
    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({ database: "sync-terminated-recovery" }) as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(liveSyncHandles).toHaveLength(1));

    act(() => liveSyncHandles[0].emit("complete", { status: "complete" }));
    fireEvent.click(screen.getByRole("button", { name: "Recover content" }));
    await waitFor(() => expect(liveSyncHandles).toHaveLength(2));

    act(() => liveSyncHandles[0].emit("error", { status: 403, name: "forbidden" }));
    expect(screen.getByTestId("status")).toHaveTextContent("retrying");
    act(() => liveSyncHandles[1].emit("paused"));
    expect(screen.getByTestId("status")).toHaveTextContent("connected");
  });

  it("keeps one bounded writer installed across initial, live, and manual content pulls", async () => {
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
    const localDb = mockPouchInstances.find(({ name }) => name === "worship-sync-test");
    expect(localDb).toBeDefined();
    const guardedBulkDocs = localDb!.bulkDocs;
    expect(guardedBulkDocs).not.toBe(localDb!.originalBulkDocs);

    const tombstones = Array.from({ length: 9 }, (_, index) => ({
      _id: "resolved-conflicts",
      _rev: `21-deleted-${index}`,
      _deleted: true,
      _revisions: { start: 21, ids: [`deleted-${index}`, `parent-${index}`] },
    }));
    localDb!.originalBulkDocs.mockClear();
    await act(async () => {
      await localDb!.bulkDocs({ docs: tombstones, new_edits: false });
    });
    expect(localDb!.originalBulkDocs.mock.calls.map(([request]) =>
      (request as { docs: unknown[] }).docs.length)).toEqual([4, 4, 1]);

    fireEvent.click(screen.getByRole("button", { name: "Pull" }));
    await waitFor(() => expect(replicationCalls.filter(({ options }) => options?.retry === false)).toHaveLength(1));
    expect(localDb!.bulkDocs).toBe(guardedBulkDocs);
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
    await waitFor(() => expect(isContentReplicationIdle(databaseName)).toBe(false));
    expect(screen.getByTestId("startup-stage")).toHaveTextContent("completed");
    expect(screen.getByTestId("bootstrap-ready")).toHaveTextContent("yes");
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

  it.each([
    ["a late authentication failure", false],
    ["a late authentication success", true],
  ] as const)(
    "ignores %s from an older startup request after content recovery succeeds",
    async (_description, olderRequestSucceeds) => {
      completeInitialPullAutomatically = false;
      let resolveOlderStartupRequest!: (response: unknown) => void;
      const olderStartupRequest = new Promise((resolve) => {
        resolveOlderStartupRequest = resolve;
      });
      const olderRequestSignal: { current: AbortSignal | null } = { current: null };
      let sessionRequestCount = 0;
      const makeSessionResponse = (success: boolean) => ({
        ok: success,
        status: success ? 200 : 401,
        headers: { get: () => "application/json" },
        json: async () => ({
          success,
          ...(success ? {} : { failureKind: "authentication" }),
        }),
      });
      global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith("api/version")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ version: "test", couchDbAuthMode: "legacy" }),
          } as Response);
        }
        sessionRequestCount += 1;
        if (sessionRequestCount === 1) {
          olderRequestSignal.current = init?.signal as AbortSignal;
          return olderStartupRequest as Promise<Response>;
        }
        return Promise.resolve(makeSessionResponse(true) as unknown as Response);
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

      await waitFor(() => expect(screen.getByTestId("has-db")).toHaveTextContent("yes"));
      await waitFor(() => expect(sessionRequestCount).toBe(1));
      fireEvent.click(screen.getByRole("button", { name: "Recover content" }));
      await waitFor(() => expect(sessionRequestCount).toBe(2));
      await waitFor(() => expect(initialPullHandles).toHaveLength(1));
      act(() => initialPullHandles[0].emit("complete", { ok: true }));
      await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("connected"));
      expect(olderRequestSignal.current?.aborted).toBe(true);

      await act(async () => {
        resolveOlderStartupRequest(makeSessionResponse(olderRequestSucceeds));
        await olderStartupRequest;
        await Promise.resolve();
      });

      expect(screen.getByTestId("status")).toHaveTextContent("connected");
      expect(screen.getByTestId("connection-failure-reason")).toBeEmptyDOMElement();
      expect(initialPullHandles).toHaveLength(1);
    },
  );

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
    expect(screen.getByTestId("connection-failure-reason")).toHaveTextContent("authentication");
  });

  it.each(["server-connection", "authentication"] as const)(
    "clears a recovered %s startup failure after the existing database catches up",
    async (failureKind) => {
      jest.useFakeTimers();
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: false,
        status: failureKind === "authentication" ? 401 : 503,
        headers: { get: () => "application/json" },
        json: async () => ({ success: false, failureKind }),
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

      await act(async () => { await jest.runAllTimersAsync(); });
      expect(screen.getByTestId("startup-failure")).toHaveTextContent(failureKind);
      expect(screen.getByTestId("has-db")).toHaveTextContent("yes");
      const localDatabase = mockPouchInstances.find(({ name }) => name === "worship-sync-test");
      expect(localDatabase).toBeDefined();
      (global.fetch as jest.Mock).mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        json: async () => ({ success: true }),
      });

      fireEvent.click(screen.getByRole("button", { name: "Recover content" }));
      await waitFor(() => expect(initialPullHandles.length).toBeGreaterThan(0));
      await waitFor(() => expect(screen.getByTestId("startup-failure")).toBeEmptyDOMElement());

      expect(localDatabase!.destroy).not.toHaveBeenCalled();
      expect(screen.getByTestId("progress")).toHaveTextContent("100");
    },
  );

  it("preserves a local storage startup failure after a successful initial pull", async () => {
    completeInitialPullAutomatically = false;
    localCheckpointVerificationFailureName = "worship-sync-local-checkpoint-failure";
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({ database: "local-checkpoint-failure" }) as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => expect(initialPullHandles.length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.getByTestId("startup-failure")).toHaveTextContent("local-storage"));
    act(() => initialPullHandles.at(-1)!.emit("complete", { ok: true }));
    await waitFor(() => expect(screen.getByTestId("bootstrap-ready")).toHaveTextContent("yes"));

    expect(screen.getByTestId("startup-failure")).toHaveTextContent("local-storage");
  });

  it("retries after connectivity returns while a content recovery request is pending", async () => {
    let sessionRequestCount = 0;
    let resolvePendingSession!: (response: unknown) => void;
    const pendingSession = new Promise((resolve) => { resolvePendingSession = resolve; });
    const originalOnlineDescriptor = Object.getOwnPropertyDescriptor(navigator, "onLine");
    let online = true;
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => online,
    });
    const makeSessionResponse = (success: boolean) => ({
      ok: success,
      status: success ? 200 : 503,
      headers: { get: () => "application/json" },
      json: async () => ({ success, failureKind: "server-connection" }),
    });
    global.fetch = jest.fn((input: RequestInfo | URL) => {
      if (String(input).endsWith("api/version")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ version: "test", couchDbAuthMode: "legacy" }),
        } as Response);
      }
      sessionRequestCount += 1;
      if (sessionRequestCount === 1) return Promise.resolve(makeSessionResponse(false) as unknown as Response);
      if (sessionRequestCount === 2) return pendingSession as Promise<Response>;
      return Promise.resolve(makeSessionResponse(true) as unknown as Response);
    }) as jest.Mock;

    const view = render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );

    try {
      await waitFor(() => expect(screen.getByTestId("has-db")).toHaveTextContent("yes"));
      expect(sessionRequestCount).toBe(1);
      fireEvent.click(screen.getByRole("button", { name: "Recover content" }));
      await waitFor(() => expect(sessionRequestCount).toBe(2));
      act(() => {
        online = false;
        window.dispatchEvent(new Event("offline"));
        online = true;
        window.dispatchEvent(new Event("online"));
      });
      resolvePendingSession(makeSessionResponse(false));

      await waitFor(() => expect(sessionRequestCount).toBe(3));
      await waitFor(() => expect(initialPullHandles.length).toBeGreaterThan(0));
      await waitFor(() => expect(screen.getByTestId("progress")).toHaveTextContent("100"));
    } finally {
      view.unmount();
      if (originalOnlineDescriptor) {
        Object.defineProperty(navigator, "onLine", originalOnlineDescriptor);
      } else {
        Reflect.deleteProperty(navigator, "onLine");
      }
    }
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

  it("does not resume an old church sync or block recovery after a session change", async () => {
    let resolveOldRenewal!: (response: unknown) => void;
    const oldRenewal = new Promise((resolve) => { resolveOldRenewal = resolve; });
    let resolveOldRecovery!: (response: unknown) => void;
    const oldRecovery = new Promise((resolve) => { resolveOldRecovery = resolve; });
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
      .mockReturnValueOnce(oldRecovery)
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
    fireEvent.click(screen.getByRole("button", { name: "Recover content" }));
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(4));
    view.rerender(renderForChurch("church-b"));
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(6));

    resolveOldRenewal({
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    await act(async () => { await oldRenewal; await Promise.resolve(); });
    resolveOldRecovery({
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    await act(async () => { await oldRecovery; await Promise.resolve(); });
    expect(liveSyncOwners.filter((owner) => owner === "worship-sync-church-a")).toHaveLength(1);

    resolveNewChurchSession({
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    await act(async () => { await newChurchSession; await Promise.resolve(); });
    await waitFor(() => expect(liveSyncOwners).toContain("worship-sync-church-b"));

    expect(liveSyncHandles).toHaveLength(2);
    expect(liveSyncBatchSizes).toEqual([40, 40]);
    fireEvent.click(screen.getByRole("button", { name: "Recover content" }));
    await waitFor(() => expect(liveSyncHandles).toHaveLength(3));
    expect(liveSyncOwners.filter((owner) => owner === "worship-sync-church-b")).toHaveLength(2);
  });

  it("keeps the remote database alive while delayed session renewal restores live content sync", async () => {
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

    render(
      <Provider store={store}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({ database: "church-renewal" }) as any}>
          <MemoryRouter initialEntries={["/controller"]}>
            <ControllerInfoProvider><Probe /></ControllerInfoProvider>
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </Provider>,
    );
    await waitFor(() => expect(liveSyncHandles).toHaveLength(1));
    const originalRemoteName = liveSyncHandles[0].remoteDatabaseName;
    const originalRemote = mockPouchInstances.find(({ name }) => name === originalRemoteName)!;

    act(() => liveSyncHandles[0].emit("denied", { status: 401, name: "unauthorized" }));
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(3));
    expect(originalRemote.close).not.toHaveBeenCalled();
    expect(screen.getByTestId("status")).toHaveTextContent("retrying");

    resolveRenewal({
      headers: { get: () => "application/json" },
      json: async () => ({ success: true }),
    });
    await act(async () => { await renewal; await Promise.resolve(); });
    await waitFor(() => expect(liveSyncHandles).toHaveLength(2));
    expect(liveSyncHandles[1].remoteDatabaseName).toBe(originalRemoteName);
    expect(originalRemote.close).not.toHaveBeenCalled();

    act(() => liveSyncHandles[0].emit("error", { status: 403, name: "forbidden" }));
    expect(screen.getByTestId("status")).toHaveTextContent("retrying");
    act(() => liveSyncHandles[1].emit("paused"));
    expect(screen.getByTestId("status")).toHaveTextContent("connected");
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
