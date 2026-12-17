import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider, useSelector } from "react-redux";
import { MemoryRouter, useNavigate } from "react-router-dom";
import store from "../store/store";
import { flushItemCacheChanges } from "../store/itemCacheSync";
import ControllerInfoProvider, {
  canRetrySync413,
  cancelSongV2CleanupMaintenance,
  ControllerInfoContext,
  getContentDatabaseRecoveryMessage,
  nextSyncBatchSize,
  scheduleSongV2CleanupMaintenance,
} from "./controllerInfo";
import { GlobalInfoContext } from "./globalInfo";
import { ToastContext } from "./toastContext";
import { createMockGlobalContext } from "../test/mocks";
import {
  isContentReplicationIdle,
  hasSuccessfulInitialContentReplication,
  hasSuccessfulLiveContentReplication,
} from "../utils/contentReplicationActivity";
import * as startupDiagnostics from "../utils/startupDiagnostics";
import { getReplicationDiagnosticsSnapshot } from "../utils/replicationDiagnostics";
import {
  getContentDatabaseRecoveryCopy,
  retainedContentDatabaseCleanupConfirmationMessage,
} from "../utils/contentDatabaseRecoveryUi";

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

jest.mock("../utils/contentDatabaseRecovery", () => ({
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
  tryAcquireContentRecoveryLock: jest.fn().mockResolvedValue(null),
}));

const mockPouchInstances: Array<{
  name: string;
  get: jest.Mock;
  info: jest.Mock;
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
  databaseName: string;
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
}> = [];
const initialPullHandles: Array<{ emit: (event: string, value?: any) => void }> = [];
const changeFeedHandles: Array<{
  databaseName: string;
  emit: (event: string, value?: any) => void;
}> = [];
let completeInitialPullAutomatically = true;
let localPouchConstructorFailureName: string | null = null;
let deferredLocalItemSnapshot: Promise<unknown> | null = null;
const verifiedCheckpointDatabaseNames = new Set<string>();
const mockDatabaseDocuments = new Map<string, Map<string, Record<string, unknown>>>();
let reuseMockDatabaseDocuments = false;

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
      get: jest.fn(async (id: string) => {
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
      info: jest.fn().mockResolvedValue({ doc_count: 0 }),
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
          replicationCalls.push({
            name,
            targetName: (target as { name?: string })?.name,
            options,
          });
          const handle = createSyncHandle(completeInitialPullAutomatically);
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
      <div data-testid="content-db-name">{context?.db?.name}</div>
      <div data-testid="recovery-status">{context?.contentDatabaseRecovery?.status}</div>
      <div data-testid="recovery-message">{context?.contentDatabaseRecovery?.message}</div>
      <div data-testid="recovery-content-available">{String(context?.contentDatabaseRecovery?.savedContentAvailable ?? false)}</div>
      <div data-testid="recovery-enabled">{String(context?.isContentDatabaseRecoveryEnabled ?? false)}</div>
      <div data-testid="recovery-sync-resumed">{String(context?.contentDatabaseRecovery?.syncResumed ?? false)}</div>
      <div data-testid="recovery-progress">{JSON.stringify(context?.contentDatabaseRecovery?.progress ?? null)}</div>
      <div data-testid="bootstrap-ready">{context?.bootstrapReady ? "yes" : "no"}</div>
      <div data-testid="startup-stage">{context?.startupInfo?.stage}</div>
      <div data-testid="startup-failure">{context?.startupInfo?.failure?.kind}</div>
      <button type="button" onClick={() => context?.pullFromRemote()}>Pull</button>
      <button type="button" onClick={() => void context?.retryContentDatabaseRecovery?.()}>Retry recovery</button>
    </div>
  );
};

const RecoveryNavigationProbe = () => {
  const navigate = useNavigate();
  return (
    <>
      <Probe />
      <button type="button" onClick={() => navigate("/workstation/settings")}>Settings</button>
      <button type="button" onClick={() => navigate("/workstation/operator")}>Operator</button>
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
        instance.originalBulkDocs.mock.calls.length > 0,
    );
    expect(seededDb?.originalBulkDocs).toHaveBeenCalledWith(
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
  beforeEach(() => {
    mockLocalItemDocs = [];
    mockPouchInstances.length = 0;
    liveSyncHandles.length = 0;
    liveSyncBatchSizes.length = 0;
    liveSyncOwners.length = 0;
    liveSyncOptions.length = 0;
    replicationCalls.length = 0;
    initialPullHandles.length = 0;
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
