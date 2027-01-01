import { act, render, screen, waitFor } from "@testing-library/react";
import BoardSyncProvider, {
  describeBoardSyncError,
  isBoardAuthError,
  useBoardSync,
} from "./BoardSyncContext";
import { AUTH_SIGN_IN_AGAIN_MESSAGE } from "../utils/authUserMessages";
import { GlobalInfoContext } from "../context/globalInfo";

const mockCredentialListeners: Array<(update: any) => void> = [];
const mockNativeRecoveryListeners: Array<(event: any) => void> = [];

jest.mock("../context/globalInfo", () => {
  const ReactModule = jest.requireActual("react");
  return { GlobalInfoContext: ReactModule.createContext(null) };
});

jest.mock("../utils/environment", () => ({
  getApiBasePath: () => "",
  getApiUrl: (path: string) => `/${path.replace(/^\/+/, "")}`,
  isCapacitorNative: () => (globalThis as any).__worshipSyncNative === true,
  usesHumanBearerAuthentication: () => false,
  isPackagedElectronRenderer: () => false,
}));

jest.mock("../utils/nativeLifecycle", () => ({
  subscribeToNativeRecovery: jest.fn((recover: (event: any) => void) => {
    mockNativeRecoveryListeners.push(recover);
    return () => {
      const index = mockNativeRecoveryListeners.indexOf(recover);
      if (index >= 0) mockNativeRecoveryListeners.splice(index, 1);
    };
  }),
}));

jest.mock("../utils/couchDbCredentials", () => {
  const actual = jest.requireActual<typeof import("../utils/couchDbCredentials")>("../utils/couchDbCredentials");
  return {
    getCouchDbAccountId: actual.getCouchDbAccountId,
    isScopedCouchDbAuthEnabled: () =>
      (globalThis as any).__worshipSyncScopedCouchDbAuth === true,
    createScopedCouchDbFetch: jest.fn(() => global.fetch),
    subscribeToCouchDbCredentialUpdates: jest.fn((listener: (update: any) => void) => {
      mockCredentialListeners.push(listener);
      return () => {
        const index = mockCredentialListeners.indexOf(listener);
        if (index >= 0) mockCredentialListeners.splice(index, 1);
      };
    }),
  };
});

jest.mock("./api", () => ({
  createBoardRequestHeaders: () => ({}),
}));

jest.mock("pouchdb-browser", () => ({
  __esModule: true,
  default: Object.assign(
    jest.fn((name: string, options?: { adapter?: string }) => ({
      name,
      adapter: options?.adapter || "idb",
      info: jest.fn(async () => ({ db_name: name, doc_count: 0, update_seq: 0 })),
      close: jest.fn().mockResolvedValue(undefined),
      sync: jest.fn(),
      replicate: { to: jest.fn() },
    })),
    { plugin: jest.fn() },
  ),
}));

jest.mock("pouchdb-adapter-cordova-sqlite", () => ({ __esModule: true, default: {} }));

jest.mock("../utils/localPouchDatabase", () => ({
  createLocalPouchDatabase: jest.fn(async (name: string) => {
    const PouchDBMock = jest.requireMock("pouchdb-browser").default;
    const native = (globalThis as any).__worshipSyncNative === true;
    return PouchDBMock(name, { adapter: native ? "cordova-sqlite" : "idb" });
  }),
  isClosedNativeSqliteDatabaseError: (error: unknown) => {
    if (!error || typeof error !== "object") return false;
    const details = error as { name?: unknown; message?: unknown; reason?: unknown };
    return [details.name, details.message, details.reason].some(
      (value) => typeof value === "string" && value.toLowerCase().includes("database not open"),
    );
  },
  releaseLocalPouchDatabase: jest.fn(async (_name: string, database: { close?: () => Promise<void> }) => {
    await database.close?.();
  }),
}));

type MockPouchEvent = {
  on: jest.Mock;
  cancel: jest.Mock;
  emit: (eventName: string, payload?: unknown) => void;
};

const createMockPouchEvent = (): MockPouchEvent => {
  const listeners = new Map<string, Array<(payload?: unknown) => void>>();
  const event: MockPouchEvent = {
    on: jest.fn(),
    cancel: jest.fn(),
    emit: (eventName, payload) => listeners.get(eventName)?.forEach((listener) => listener(payload)),
  };
  event.on.mockImplementation(
    (eventName: string, listener: (payload?: unknown) => void) => {
      const current = listeners.get(eventName) ?? [];
      current.push(listener);
      listeners.set(eventName, current);
      return event;
    },
  );
  event.cancel.mockImplementation(() => event.emit("complete"));
  return event;
};

const mockPouchDB = jest.requireMock("pouchdb-browser").default as jest.Mock;

const Consumer = () => {
  const sync = useBoardSync();
  return (
    <>
      <div data-testid="status">{sync?.status}</div>
      <div data-testid="message">{sync?.connectionStatus.message}</div>
      <div data-testid="db">{String(Boolean(sync?.db))}</div>
    </>
  );
};

const renderProvider = (contextValue: unknown) =>
  render(
    <GlobalInfoContext.Provider value={contextValue as never}>
      <BoardSyncProvider>
        <Consumer />
      </BoardSyncProvider>
    </GlobalInfoContext.Provider>,
  );

describe("describeBoardSyncError", () => {
  it("prefers an Error message", () => {
    expect(describeBoardSyncError(new Error("boom"))).toBe("boom");
  });

  it("digs a message out of PouchDB-style objects that print as {}", () => {
    expect(describeBoardSyncError({ status: 401, reason: "unauthorized" })).toBe(
      "unauthorized",
    );
    expect(describeBoardSyncError({ status: 500 })).toBe("HTTP 500");
  });
});

describe("isBoardAuthError", () => {
  it("flags the sign-in-again error and 401/unauthorized shapes", () => {
    expect(isBoardAuthError(new Error(AUTH_SIGN_IN_AGAIN_MESSAGE))).toBe(true);
    expect(isBoardAuthError({ status: 401 })).toBe(true);
    expect(isBoardAuthError({ status: 403 })).toBe(true);
    expect(isBoardAuthError({ name: "unauthorized" })).toBe(true);
  });

  it("does not flag transient network faults", () => {
    expect(isBoardAuthError(new Error("Failed to fetch"))).toBe(false);
    expect(isBoardAuthError({ status: 503 })).toBe(false);
  });
});

describe("BoardSyncProvider auth gating", () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    (globalThis as any).__worshipSyncNative = false;
    (globalThis as any).__worshipSyncScopedCouchDbAuth = false;
    mockCredentialListeners.length = 0;
    mockNativeRecoveryListeners.length = 0;
    mockPouchDB.mockReset();
    mockPouchDB.mockImplementation(() => ({
      info: jest.fn(async () => ({ update_seq: 0 })),
      close: jest.fn(),
      sync: jest.fn(),
      changes: jest.fn(() => createMockPouchEvent()),
      replicate: { to: jest.fn() },
    }));
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    warnSpy = jest.spyOn(console, "warn").mockImplementation(() => { });
  });

  afterEach(() => {
    delete (globalThis as any).__worshipSyncNative;
    delete (globalThis as any).__worshipSyncScopedCouchDbAuth;
    delete (window as any).sqlitePlugin;
    global.fetch = originalFetch;
    warnSpy.mockRestore();
    jest.useRealTimers();
  });

  it("pauses (does not attempt replication) until the operator is signed in", async () => {
    renderProvider({ database: "church-db", loginState: "loading" });

    // Nothing should hit the network while unauthenticated — this is what used to
    // 401-loop and spam "Board sync setup failed: {}".
    expect(fetchMock).not.toHaveBeenCalled();
    // "paused" (not "connecting") so the UI can say "waiting for sign-in".
    expect(screen.getByTestId("status")).toHaveTextContent("paused");
  });

  it("reports connecting while the church context is still loading", () => {
    renderProvider({ database: "", loginState: "success" });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("status")).toHaveTextContent("connecting");
  });

  it("uses the tenant board database and shared scoped credential transport", async () => {
    (globalThis as any).__worshipSyncScopedCouchDbAuth = true;
    const initialReplication = createMockPouchEvent();
    const localDb = {
      info: jest.fn(async () => ({ update_seq: 0 })),
      close: jest.fn(),
      changes: jest.fn(() => createMockPouchEvent()),
      sync: jest.fn(() => createMockPouchEvent()),
    };
    const remoteDb = {
      close: jest.fn(),
      replicate: { to: jest.fn(() => initialReplication) },
    };
    mockPouchDB
      .mockImplementationOnce(() => localDb)
      .mockImplementationOnce(() => remoteDb);
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });

    renderProvider({ database: "church-db", churchId: "church-1", userId: "user-1", loginState: "success" });

    await waitFor(() => expect(remoteDb.replicate.to).toHaveBeenCalled());
    expect(mockPouchDB).toHaveBeenNthCalledWith(1, "worship-sync-boards-church-db", expect.anything());
    expect(mockPouchDB).toHaveBeenNthCalledWith(2, expect.stringMatching(/worship-sync-\$boards-church-db$/), expect.objectContaining({ fetch: expect.any(Function) }));
    expect(jest.requireMock("../utils/couchDbCredentials").createScopedCouchDbFetch)
      .toHaveBeenCalledWith(expect.objectContaining({ accountId: "user-1", churchId: "church-1" }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => initialReplication.emit("complete"));
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("connected"));
  });

  it("uses the workstation device identity for board credentials and authorization updates", async () => {
    (globalThis as any).__worshipSyncScopedCouchDbAuth = true;
    const initialReplication = createMockPouchEvent();
    const localDb = {
      info: jest.fn(async () => ({ update_seq: 0 })),
      close: jest.fn().mockResolvedValue(undefined),
      changes: jest.fn(() => createMockPouchEvent()),
      sync: jest.fn(() => createMockPouchEvent()),
    };
    const remoteDb = {
      close: jest.fn().mockResolvedValue(undefined),
      replicate: { to: jest.fn(() => initialReplication) },
    };
    mockPouchDB.mockImplementationOnce(() => localDb).mockImplementationOnce(() => remoteDb);
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });

    renderProvider({
      database: "church-db",
      churchId: "church-1",
      userId: "",
      sessionKind: "workstation",
      device: { deviceId: "booth-device-7" },
      loginState: "success",
    });

    await waitFor(() => expect(remoteDb.replicate.to).toHaveBeenCalled());
    expect(jest.requireMock("../utils/couchDbCredentials").createScopedCouchDbFetch)
      .toHaveBeenCalledWith(expect.objectContaining({
        accountId: "workstation:booth-device-7",
        churchId: "church-1",
        databaseKey: "church-db",
      }));
    await act(async () => initialReplication.emit("complete"));
    const workstationUpdate = (authorizedDatabases: string[]) => mockCredentialListeners[0]?.({
      scope: { churchId: "church-1", accountId: "workstation:booth-device-7", databaseKey: "church-db" },
      authorizedDatabases,
      expiresAt: Date.now() + 60_000,
      includeBoardDatabase: true,
    });
    act(() => workstationUpdate(["worship-sync-church-db", "worship-sync-$boards-church-db"]));
    expect(screen.getByTestId("status")).toHaveTextContent("connected");
    act(() => workstationUpdate(["worship-sync-church-db"]));
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("paused"));
  });

  it("retires one workstation's board session before opening another device in the same church", async () => {
    (globalThis as any).__worshipSyncScopedCouchDbAuth = true;
    const initialPulls: MockPouchEvent[] = [];
    const liveSyncs: MockPouchEvent[] = [];
    const localDbs: Array<{ name: string; close: jest.Mock; changes: jest.Mock; sync: jest.Mock }> = [];
    const remoteDbs: Array<{ close: jest.Mock; replicate: { to: jest.Mock } }> = [];
    mockPouchDB.mockImplementation((name: string, options?: Record<string, unknown>) => {
      if (options?.fetch) {
        const initialPull = createMockPouchEvent();
        initialPulls.push(initialPull);
        const remote = { close: jest.fn().mockResolvedValue(undefined), replicate: { to: jest.fn(() => initialPull) } };
        remoteDbs.push(remote);
        return remote;
      }
      const local = {
        name,
        info: jest.fn(async () => ({ update_seq: 0 })),
        close: jest.fn().mockResolvedValue(undefined),
        changes: jest.fn(() => createMockPouchEvent()),
        sync: jest.fn(() => {
          const live = createMockPouchEvent();
          liveSyncs.push(live);
          return live;
        }),
      };
      localDbs.push(local);
      return local;
    });
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });

    const contextFor = (deviceId: string) => ({
      database: "church-db", churchId: "church-1", userId: "", sessionKind: "workstation",
      device: { deviceId }, loginState: "success",
    });
    const view = renderProvider(contextFor("booth-a"));
    await waitFor(() => expect(remoteDbs).toHaveLength(1));
    await act(async () => initialPulls[0].emit("complete"));
    await waitFor(() => expect(liveSyncs).toHaveLength(1));

    view.rerender(
      <GlobalInfoContext.Provider value={contextFor("booth-b") as never}>
        <BoardSyncProvider><Consumer /></BoardSyncProvider>
      </GlobalInfoContext.Provider>,
    );
    await waitFor(() => expect(remoteDbs).toHaveLength(2));
    expect(jest.requireMock("../utils/couchDbCredentials").createScopedCouchDbFetch)
      .toHaveBeenLastCalledWith(expect.objectContaining({ accountId: "workstation:booth-b", churchId: "church-1" }));
    await waitFor(() => expect(liveSyncs[0].cancel).toHaveBeenCalled());
    await waitFor(() => expect(localDbs[0].close).toHaveBeenCalled());
    await waitFor(() => expect(remoteDbs[0].close).toHaveBeenCalled());
    expect(localDbs.map(({ name }) => name)).toEqual(["worship-sync-boards-church-db", "worship-sync-boards-church-db"]);
    await act(async () => initialPulls[1].emit("complete"));
    await waitFor(() => expect(liveSyncs).toHaveLength(2));
    expect(screen.getByTestId("status")).toHaveTextContent("connected");
  });

  it("requires a fresh post-resume board state and restarts an unfinished initial pull", async () => {
    const initialPulls: MockPouchEvent[] = [];
    const liveSyncs: MockPouchEvent[] = [];
    const localDbs: Array<{ name: string; close: jest.Mock }> = [];
    mockPouchDB.mockImplementation((name: string, options?: Record<string, unknown>) => {
      if (options?.fetch) {
        const initialPull = createMockPouchEvent();
        initialPulls.push(initialPull);
        return {
          close: jest.fn().mockResolvedValue(undefined),
          replicate: { to: jest.fn(() => initialPull) },
        };
      }
      const localDb = {
        name,
        info: jest.fn(async () => ({ update_seq: 0, doc_count: 0 })),
        close: jest.fn().mockResolvedValue(undefined),
        changes: jest.fn(() => createMockPouchEvent()),
        sync: jest.fn(() => {
          const live = createMockPouchEvent();
          liveSyncs.push(live);
          return live;
        }),
      };
      localDbs.push(localDb);
      return localDb;
    });
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });

    const view = renderProvider({
      database: "church-db",
      churchId: "church-1",
      userId: "user-1",
      loginState: "success",
    });
    await waitFor(() => expect(initialPulls).toHaveLength(1));
    await act(async () => initialPulls[0].emit("complete"));
    await waitFor(() => expect(liveSyncs).toHaveLength(1));
    act(() => liveSyncs[0].emit("paused"));

    const recover = mockNativeRecoveryListeners.at(-1)!;
    act(() => recover({
      reason: "foreground",
      interruptedAt: Date.now() - 15_000,
      resumedAt: performance.now() + 1,
      native: true,
    }));
    await waitFor(() => expect(initialPulls).toHaveLength(2));
    expect(liveSyncs[0].cancel).toHaveBeenCalledTimes(1);
    expect(localDbs[0].close).toHaveBeenCalled();

    await act(async () => initialPulls[1].emit("complete"));
    await waitFor(() => expect(liveSyncs).toHaveLength(2));
    const resumedAt = performance.now() - 1;
    act(() => liveSyncs[1].emit("paused"));
    act(() => recover({
      reason: "foreground",
      interruptedAt: resumedAt - 15_000,
      resumedAt,
      native: true,
    }));
    expect(initialPulls).toHaveLength(2);
    view.unmount();
  });

  it("restarts a board pull interrupted before the initial replication reports activity", async () => {
    const initialPulls: MockPouchEvent[] = [];
    mockPouchDB.mockImplementation((name: string, options?: Record<string, unknown>) => {
      if (options?.fetch) {
        const initialPull = createMockPouchEvent();
        initialPulls.push(initialPull);
        return {
          close: jest.fn().mockResolvedValue(undefined),
          replicate: { to: jest.fn(() => initialPull) },
        };
      }
      return {
        name,
        info: jest.fn(async () => ({ update_seq: 0, doc_count: 0 })),
        close: jest.fn().mockResolvedValue(undefined),
        changes: jest.fn(() => createMockPouchEvent()),
        sync: jest.fn(() => createMockPouchEvent()),
      };
    });
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });

    const view = renderProvider({
      database: "church-db",
      churchId: "church-1",
      userId: "user-1",
      loginState: "success",
    });
    await waitFor(() => expect(initialPulls).toHaveLength(1));
    const recover = mockNativeRecoveryListeners.at(-1)!;
    act(() => recover({
      reason: "foreground",
      interruptedAt: Date.now() - 15_000,
      resumedAt: performance.now() + 1,
      native: true,
    }));

    await waitFor(() => expect(initialPulls).toHaveLength(2));
    view.unmount();
  });

  it("keeps a progressing initial board pull when the connection is still connecting", async () => {
    const initialPulls: MockPouchEvent[] = [];
    mockPouchDB.mockImplementation((_name: string, options?: Record<string, unknown>) => {
      if (options?.fetch) {
        const initialPull = createMockPouchEvent();
        initialPulls.push(initialPull);
        return {
          close: jest.fn().mockResolvedValue(undefined),
          replicate: { to: jest.fn(() => initialPull) },
        };
      }
      return {
        name: "worship-sync-boards-church-db",
        info: jest.fn(async () => ({ update_seq: 0, doc_count: 0 })),
        close: jest.fn().mockResolvedValue(undefined),
        changes: jest.fn(() => createMockPouchEvent()),
        sync: jest.fn(() => createMockPouchEvent()),
      };
    });
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });

    const view = renderProvider({
      database: "church-db",
      churchId: "church-1",
      userId: "user-1",
      loginState: "success",
    });
    await waitFor(() => expect(initialPulls).toHaveLength(1));

    const resumedAt = performance.now() - 1;
    act(() => {
      initialPulls[0].emit("active");
      mockNativeRecoveryListeners.at(-1)?.({
        reason: "foreground",
        interruptedAt: Date.now() - 15_000,
        resumedAt,
        native: true,
      });
    });

    expect(screen.getByTestId("status")).toHaveTextContent("connecting");
    expect(initialPulls).toHaveLength(1);
    view.unmount();
  });

  it("restarts a live board replication that is still starting after foreground return", async () => {
    const initialPulls: MockPouchEvent[] = [];
    const liveSyncs: MockPouchEvent[] = [];
    const localDbs: Array<{ name: string; close: jest.Mock }> = [];
    mockPouchDB.mockImplementation((name: string, options?: Record<string, unknown>) => {
      if (options?.fetch) {
        const initialPull = createMockPouchEvent();
        initialPulls.push(initialPull);
        return {
          close: jest.fn().mockResolvedValue(undefined),
          replicate: { to: jest.fn(() => initialPull) },
        };
      }
      const localDb = {
        name,
        info: jest.fn(async () => ({ update_seq: 0, doc_count: 0 })),
        close: jest.fn().mockResolvedValue(undefined),
        changes: jest.fn(() => createMockPouchEvent()),
        sync: jest.fn(() => {
          const live = createMockPouchEvent();
          liveSyncs.push(live);
          return live;
        }),
      };
      localDbs.push(localDb);
      return localDb;
    });
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });

    const view = renderProvider({
      database: "church-db",
      churchId: "church-1",
      userId: "user-1",
      loginState: "success",
    });
    await waitFor(() => expect(initialPulls).toHaveLength(1));
    await act(async () => initialPulls[0].emit("complete"));
    await waitFor(() => expect(liveSyncs).toHaveLength(1));

    act(() => mockNativeRecoveryListeners.at(-1)?.({
      reason: "foreground",
      interruptedAt: Date.now() - 15_000,
      resumedAt: performance.now() + 1,
      native: true,
    }));

    await waitFor(() => expect(initialPulls).toHaveLength(2));
    expect(liveSyncs[0].cancel).toHaveBeenCalledTimes(1);
    expect(localDbs[0].close).toHaveBeenCalled();
    view.unmount();
  });

  it("waits for the initial pull to stop before closing the board database", async () => {
    const initialReplication = createMockPouchEvent();
    initialReplication.cancel.mockImplementation(() => undefined);
    const localDb = {
      info: jest.fn(async () => ({ update_seq: 0 })),
      close: jest.fn().mockResolvedValue(undefined),
      changes: jest.fn(() => createMockPouchEvent()),
      sync: jest.fn(() => createMockPouchEvent()),
    };
    const remoteDb = {
      close: jest.fn().mockResolvedValue(undefined),
      replicate: { to: jest.fn(() => initialReplication) },
    };
    mockPouchDB.mockImplementationOnce(() => localDb).mockImplementationOnce(() => remoteDb);
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });

    const view = renderProvider({ database: "church-db", loginState: "success" });
    await waitFor(() => expect(remoteDb.replicate.to).toHaveBeenCalled());
    view.unmount();

    expect(initialReplication.cancel).toHaveBeenCalledTimes(1);
    expect(remoteDb.close).not.toHaveBeenCalled();
    expect(localDb.close).not.toHaveBeenCalled();
    await act(async () => initialReplication.emit("complete"));
    await waitFor(() => expect(remoteDb.close).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(localDb.close).toHaveBeenCalledTimes(1));
  });

  it("pauses board replication when scoped board authorization is removed and resumes when restored", async () => {
    (globalThis as any).__worshipSyncScopedCouchDbAuth = true;
    const initialReplications: MockPouchEvent[] = [];
    const liveSyncs: MockPouchEvent[] = [];
    const localDbs: Array<{ name: string; close: jest.Mock; changes: jest.Mock; sync: jest.Mock }> = [];
    const remoteDbs: Array<{ close: jest.Mock; replicate: { to: jest.Mock } }> = [];
    mockPouchDB.mockImplementation((name: string, options?: Record<string, unknown>) => {
      if (options?.fetch) {
        const initialReplication = createMockPouchEvent();
        initialReplications.push(initialReplication);
        const remote = {
          close: jest.fn().mockResolvedValue(undefined),
          replicate: { to: jest.fn(() => initialReplication) },
        };
        remoteDbs.push(remote);
        return remote;
      }
      const local = {
        name,
        info: jest.fn(async () => ({ update_seq: 0 })),
        close: jest.fn().mockResolvedValue(undefined),
        changes: jest.fn(() => createMockPouchEvent()),
        sync: jest.fn(() => {
          const liveSync = createMockPouchEvent();
          liveSyncs.push(liveSync);
          return liveSync;
        }),
      };
      localDbs.push(local);
      return local;
    });
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });

    renderProvider({ database: "church-db", churchId: "church-1", userId: "user-1", loginState: "success" });
    await waitFor(() => expect(remoteDbs).toHaveLength(1));
    await act(async () => initialReplications[0].emit("complete"));
    await waitFor(() => expect(liveSyncs).toHaveLength(1));
    expect(screen.getByTestId("status")).toHaveTextContent("connected");

    const update = (authorizedDatabases: string[]) => mockCredentialListeners[0]?.({
      scope: { churchId: "church-1", accountId: "user-1", databaseKey: "church-db" },
      authorizedDatabases,
      expiresAt: Date.now() + 60_000,
      includeBoardDatabase: true,
    });
    act(() => update(["worship-sync-church-db", "worship-sync-$boards-church-db"]));
    act(() => update(["worship-sync-church-db"]));
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("paused"));
    expect(localDbs[0].close).toHaveBeenCalled();

    act(() => update(["worship-sync-church-db", "worship-sync-$boards-church-db"]));
    await waitFor(() => expect(remoteDbs).toHaveLength(2));
    await act(async () => initialReplications[1].emit("complete"));
    await waitFor(() => expect(liveSyncs).toHaveLength(2));
    expect(mockPouchDB).toHaveBeenNthCalledWith(3, "worship-sync-boards-church-db", { adapter: "idb" });
    expect(screen.getByTestId("status")).toHaveTextContent("connected");
  });

  it("does not publish a database when a cancelled initial pull completes after authorization is revoked", async () => {
    (globalThis as any).__worshipSyncScopedCouchDbAuth = true;
    const initialPulls: MockPouchEvent[] = [];
    const liveSyncs: MockPouchEvent[] = [];
    const localDbs: Array<{ name: string; close: jest.Mock; changes: jest.Mock; sync: jest.Mock }> = [];
    const remoteDbs: Array<{ close: jest.Mock; replicate: { to: jest.Mock } }> = [];
    mockPouchDB.mockImplementation((name: string, options?: Record<string, unknown>) => {
      if (options?.fetch) {
        const initialPull = createMockPouchEvent();
        initialPulls.push(initialPull);
        const remote = {
          close: jest.fn().mockResolvedValue(undefined),
          replicate: { to: jest.fn(() => initialPull) },
        };
        remoteDbs.push(remote);
        return remote;
      }
      const local = {
        name,
        info: jest.fn(async () => ({ update_seq: 0 })),
        close: jest.fn().mockResolvedValue(undefined),
        changes: jest.fn(() => createMockPouchEvent()),
        sync: jest.fn(() => {
          const liveSync = createMockPouchEvent();
          liveSyncs.push(liveSync);
          return liveSync;
        }),
      };
      localDbs.push(local);
      return local;
    });
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });

    renderProvider({ database: "church-db", churchId: "church-1", userId: "user-1", loginState: "success" });
    await waitFor(() => expect(initialPulls).toHaveLength(1));
    const update = (authorizedDatabases: string[]) => mockCredentialListeners.at(-1)?.({
      scope: { churchId: "church-1", accountId: "user-1", databaseKey: "church-db" },
      authorizedDatabases,
      expiresAt: Date.now() + 60_000,
      includeBoardDatabase: true,
    });
    act(() => update(["worship-sync-church-db", "worship-sync-$boards-church-db"]));
    act(() => update(["worship-sync-church-db"]));

    await waitFor(() => expect(localDbs[0].close).toHaveBeenCalledTimes(1));
    expect(remoteDbs[0].close).toHaveBeenCalledTimes(1);
    expect(initialPulls[0].cancel).toHaveBeenCalledTimes(1);
    expect(liveSyncs).toHaveLength(0);
    expect(screen.getByTestId("status")).toHaveTextContent("paused");
    expect(screen.getByTestId("db")).toHaveTextContent("false");

    act(() => update(["worship-sync-church-db", "worship-sync-$boards-church-db"]));
    await waitFor(() => expect(initialPulls).toHaveLength(2));
    await act(async () => initialPulls[1].emit("complete"));
    await waitFor(() => expect(liveSyncs).toHaveLength(1));
    expect(screen.getByTestId("status")).toHaveTextContent("connected");
    expect(screen.getByTestId("db")).toHaveTextContent("true");
  });

  it("stops (rather than retry-loops) when the session has expired", async () => {
    fetchMock.mockImplementation((url: string) =>
      String(url).includes("bootstrap")
        ? Promise.resolve({ ok: false, status: 401 })
        : Promise.resolve({ ok: true, json: async () => ({ success: true }) }),
    );

    renderProvider({ database: "church-db", loginState: "success" });

    // Signed in → it tries, hits 401, and settles into paused so the UI can
    // offer "Sign in again" instead of an endless retry.
    await waitFor(() =>
      expect(screen.getByTestId("status")).toHaveTextContent("paused"),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("bootstrap"),
      expect.anything(),
    );
    expect(warnSpy).toHaveBeenCalled();
  });

  it("renews the CouchDB session and restarts live replication after a runtime 403", async () => {
    const initialReplication = createMockPouchEvent();
    const liveSyncs: MockPouchEvent[] = [];
    const localDb = {
      info: jest.fn(async () => ({ update_seq: 0 })),
      close: jest.fn(),
      changes: jest.fn(() => createMockPouchEvent()),
      sync: jest.fn(() => {
        const liveSync = createMockPouchEvent();
        liveSyncs.push(liveSync);
        return liveSync;
      }),
    };
    const remoteDb = {
      close: jest.fn(),
      replicate: { to: jest.fn(() => initialReplication) },
    };
    mockPouchDB
      .mockImplementationOnce(() => localDb)
      .mockImplementationOnce(() => remoteDb);
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    });

    renderProvider({ database: "church-db", loginState: "success" });

    await waitFor(() => expect(remoteDb.replicate.to).toHaveBeenCalled());
    await act(async () => {
      initialReplication.emit("complete");
    });
    await waitFor(() => expect(liveSyncs).toHaveLength(1));
    expect(screen.getByTestId("status")).toHaveTextContent("connected");

    await act(async () => {
      liveSyncs[0]?.emit("denied", { status: 403 });
    });

    await waitFor(() => expect(localDb.sync).toHaveBeenCalledTimes(2));
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(screen.getByTestId("status")).toHaveTextContent("connected");
  });

  it("reopens the same native board database after a closed-handle live-sync error", async () => {
    (globalThis as any).__worshipSyncNative = true;
    const initialPulls: MockPouchEvent[] = [];
    const liveSyncs: MockPouchEvent[] = [];
    const localDbs: Array<{
      name: string;
      adapter: string;
      info: jest.Mock;
      close: jest.Mock;
      sync: jest.Mock;
    }> = [];
    const remoteDbs: Array<{ close: jest.Mock; replicate: { to: jest.Mock } }> = [];
    mockPouchDB.mockImplementation((name: string, options?: Record<string, unknown>) => {
      if (options?.fetch) {
        const initialPull = createMockPouchEvent();
        initialPulls.push(initialPull);
        const remote = {
          close: jest.fn().mockResolvedValue(undefined),
          replicate: { to: jest.fn(() => initialPull) },
        };
        remoteDbs.push(remote);
        return remote;
      }
      const local = {
        name,
        adapter: "cordova-sqlite",
        info: jest.fn(async () => ({ db_name: name, doc_count: 0, update_seq: 0 })),
        close: jest.fn().mockResolvedValue(undefined),
        changes: jest.fn(() => createMockPouchEvent()),
        sync: jest.fn(() => {
          const liveSync = createMockPouchEvent();
          liveSyncs.push(liveSync);
          return liveSync;
        }),
      };
      localDbs.push(local);
      return local;
    });
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });

    renderProvider({ database: "church-db", loginState: "success" });
    await waitFor(() => expect(remoteDbs).toHaveLength(1));
    await act(async () => initialPulls[0].emit("complete"));
    await waitFor(() => expect(liveSyncs).toHaveLength(1));
    expect(screen.getByTestId("status")).toHaveTextContent("connected");

    jest.useFakeTimers();
    await act(async () => {
      liveSyncs[0].emit("error", {
        status: 500,
        name: "web_sql_went_bad",
        message: "unknown",
        error: true,
        reason: "database not open",
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(liveSyncs[0].cancel).toHaveBeenCalledTimes(1);
    expect(localDbs[0].close).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("status")).toHaveTextContent("retrying");

    await act(async () => {
      await jest.advanceTimersByTimeAsync(10_000);
    });
    await waitFor(() => expect(remoteDbs).toHaveLength(2));
    await act(async () => initialPulls[1].emit("complete"));
    await waitFor(() => expect(liveSyncs).toHaveLength(2));
    expect(localDbs.map((database) => database.name)).toEqual([
      "worship-sync-boards-church-db",
      "worship-sync-boards-church-db",
    ]);
    expect(screen.getByTestId("status")).toHaveTextContent("connected");
    expect(mockPouchDB).toHaveBeenCalledWith(
      "worship-sync-boards-church-db",
      expect.objectContaining({ adapter: "cordova-sqlite" }),
    );
    expect(mockPouchDB).toHaveBeenCalledTimes(4);
  });
});
