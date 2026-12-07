import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import ControllerInfoProvider from "./controllerInfo";
import { GlobalInfoContext, globalFireDbInfo } from "./globalInfo";
import { ToastProvider } from "./toastContext";
import { useSelector } from "../hooks";
import store from "../store/store";
import { createMockGlobalContext } from "../test/mocks";
import Outlines from "../containers/Toolbar/ToolbarElements/Outlines";
import { useControllerPageLifecycle } from "../pages/Controller/useControllerPageLifecycle";
import { preferencesClusterLoadFallback, setDefaultSongBackgroundBrightness } from "../store/preferencesSlice";
import { itemListSlice } from "../store/itemListSlice";
import { itemListsSlice } from "../store/itemListsSlice";
import { PREFERENCES_POUCH_ID, QUICK_LINKS_POUCH_ID, MONITOR_SETTINGS_POUCH_ID, getControllerMediaRouteFoldersDocId } from "../types";
import type { ItemList } from "../types";
import { setTestLockManager, TestLockManager } from "../test/mocks/lockManager";

const mockDocs = new Map<string, Record<string, unknown>>();
const mockPut = jest.fn(async (doc: Record<string, unknown>) => {
  if (mockDocs.has(String(doc._id)) && !doc._rev) throw Object.assign(new Error("conflict"), { status: 409 });
  mockDocs.set(String(doc._id), doc);
  return { rev: "1-created" };
});
const mockGet = jest.fn(async (id: string) => {
  if (!mockDocs.has(id)) throw Object.assign(new Error("missing"), { status: 404 });
  return mockDocs.get(id);
});
const mockPulls: Array<{ emit: (event: string, value?: unknown) => void }> = [];
const mockChangeFeeds: Array<{ emit: (event: string, value?: unknown) => void }> = [];
let nextTestChurchId = 0;
let currentTestChurchId = "";
const applicationPuts = () => mockPut.mock.calls.filter(([doc]) => !String(doc._id).startsWith("_local/"));
// The default Jest mapper replaces controllerInfo for component tests. These
// consumers must share the actual provider/context to exercise early DB access.
jest.mock("../context/controllerInfo", () => jest.requireActual("./controllerInfo"));
const mockHandle = () => {
  const listeners = new Map<string, (value?: unknown) => void>();
  const handle = {
    on: (event: string, fn: (value?: unknown) => void) => { listeners.set(event, fn); return handle; },
    cancel: jest.fn(), emit: (event: string, value?: unknown) => listeners.get(event)?.(value),
  };
  return handle;
};
jest.mock("pouchdb-browser", () => ({ __esModule: true, default: jest.fn((name: string) => ({
  name, get: mockGet, put: mockPut, destroy: jest.fn().mockResolvedValue(undefined),
  info: jest.fn(async () => ({ doc_count: mockDocs.size })),
  allDocs: jest.fn(async (options: { keys?: string[]; include_docs?: boolean } = {}) => {
    const allowed = options.keys ? new Set(options.keys) : undefined;
    const rows = [...mockDocs.entries()]
      .filter(([id]) => !allowed || allowed.has(id))
      .map(([id, doc]) => ({
        id,
        key: id,
        value: { rev: doc._rev ?? "1-mock" },
        ...(options.include_docs ? { doc } : {}),
      }));
    return { rows, update_seq: rows.length };
  }),
  changes: () => {
    const feed = mockHandle();
    mockChangeFeeds.push(feed);
    return feed;
  },
  sync: mockHandle,
  replicate: { to: (_target: unknown, options: { batch_size?: number; selector?: unknown }) => {
    const handle = mockHandle();
    const emit = handle.emit;
    handle.emit = (event, value) => {
      if (event === "complete") {
        for (const [id, doc] of mockDocs) {
          for (const feed of mockChangeFeeds) feed.emit("change", { id, doc });
        }
      }
      emit(event, value);
    };
    if (options.selector) mockPulls.push(handle);
    return handle;
  } },
})) }));
jest.mock("../hooks/useGlobalBroadcast", () => ({ useGlobalBroadcast: jest.fn() }));
jest.mock("../utils/mediaDocUtils", () => ({
  ...jest.requireActual("../utils/mediaDocUtils"),
  loadMediaLibrary: jest.fn().mockResolvedValue({ list: [], folders: [] }),
  requireMediaLibraryV2: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../utils/dbUtils", () => ({
  ...jest.requireActual("../utils/dbUtils"),
  getAllOverlayHistory: jest.fn().mockResolvedValue([]), getOverlaysByIds: jest.fn().mockResolvedValue([]),
}));

const Consumers = () => {
  useControllerPageLifecycle();
  const brightness = useSelector((state) => state.undoable.present.preferences.preferences.defaultSongBackgroundBrightness);
  const routes = useSelector((state) => state.undoable.present.preferences.mediaRouteFolders);
  const itemName = useSelector((state) => state.undoable.present.itemList.list[0]?.name);
  return <><Outlines /><span data-testid="brightness">{brightness}</span><span data-testid="folder">{routes["controller-default"]}</span><span data-testid="item">{itemName}</span></>;
};

const seedSaved = () => {
  mockDocs.set("ItemLists", { _id: "ItemLists", itemLists: [{ _id: "saved", name: "Saved Sunday" }], activeList: { _id: "saved", name: "Saved Sunday" } });
  mockDocs.set("saved", { _id: "saved", items: [{ _id: "song", type: "song", name: "Saved song" }], overlays: [] });
  mockDocs.set(PREFERENCES_POUCH_ID, { _id: PREFERENCES_POUCH_ID, preferences: { ...preferencesClusterLoadFallback.preferences, defaultSongBackgroundBrightness: 83 } });
  mockDocs.set(QUICK_LINKS_POUCH_ID, { _id: QUICK_LINKS_POUCH_ID, quickLinks: [] });
  mockDocs.set(MONITOR_SETTINGS_POUCH_ID, { _id: MONITOR_SETTINGS_POUCH_ID, monitorSettings: preferencesClusterLoadFallback.monitorSettings });
  const routeId = getControllerMediaRouteFoldersDocId("presentation");
  mockDocs.set(routeId, { _id: routeId, controllerProfileId: "presentation", mediaRouteFolders: { "controller-default": "saved-folder" } });
};
const mount = () => render(<Provider store={store}><GlobalInfoContext.Provider value={createMockGlobalContext({
  firebaseDb: undefined,
  churchId: currentTestChurchId,
  database: currentTestChurchId,
}) as never}>
  <MemoryRouter initialEntries={["/controller"]}><ToastProvider><ControllerInfoProvider><Consumers /></ControllerInfoProvider></ToastProvider></MemoryRouter>
</GlobalInfoContext.Provider></Provider>);

describe("controller bootstrap production consumers", () => {
  let previousLocksDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    previousLocksDescriptor = Object.getOwnPropertyDescriptor(navigator, "locks");
    setTestLockManager(new TestLockManager() as unknown as LockManager);
    store.dispatch({ type: "RESET" });
    mockDocs.clear(); mockPut.mockClear(); mockGet.mockClear(); mockPulls.length = 0;
    mockChangeFeeds.length = 0;
    currentTestChurchId = `controller-bootstrap-${++nextTestChurchId}`;
    globalFireDbInfo.churchId = currentTestChurchId;
    global.fetch = jest.fn().mockResolvedValue({ headers: { get: () => "application/json" }, json: async () => ({ success: true }) });
    global.BroadcastChannel = jest.fn(() => ({ close: jest.fn(), postMessage: jest.fn(), addEventListener: jest.fn(), removeEventListener: jest.fn() })) as unknown as typeof BroadcastChannel;
  });

  afterEach(() => {
    if (previousLocksDescriptor) {
      Object.defineProperty(navigator, "locks", previousLocksDescriptor);
    } else {
      delete (navigator as unknown as Record<string, unknown>).locks;
    }
  });
  it("shows delayed remote outlines, details, preferences and scoped routes without navigation or default writes", async () => {
    mount();
    await waitFor(() => expect(mockPulls).toHaveLength(1));
    await waitFor(() => expect(mockGet).toHaveBeenCalledWith("ItemLists"));
    expect(mockPut).not.toHaveBeenCalled();
    seedSaved();
    act(() => mockPulls[0].emit("complete", { ok: true }));
    await screen.findAllByRole("button", { name: "Saved Sunday" });
    await waitFor(() => expect(screen.getByTestId("brightness")).toHaveTextContent("83"));
    await waitFor(() => expect(screen.getByTestId("folder")).toHaveTextContent("saved-folder"));
    await waitFor(() => expect(screen.getByTestId("item")).toHaveTextContent("Saved song"));
    expect(applicationPuts()).toHaveLength(0);
  });
  it("keeps saved local content available while the first remote pull stalls", async () => {
    seedSaved();
    mount();
    await screen.findAllByRole("button", { name: "Saved Sunday" });
    await waitFor(() => expect(screen.getByTestId("brightness")).toHaveTextContent("83"));
    expect(screen.getByTestId("folder")).toHaveTextContent("saved-folder");
    expect(mockPut).not.toHaveBeenCalled();
  });
  it("refreshes the winning ItemLists document from the shared local changes feed", async () => {
    seedSaved();
    mount();
    await screen.findAllByRole("button", { name: "Saved Sunday" });
    await waitFor(() => expect(mockChangeFeeds.length).toBeGreaterThan(0));
    const renamed = {
      ...mockDocs.get("ItemLists"),
      _rev: "2-peer-winner",
      itemLists: [{ _id: "saved", name: "Updated Sunday" }],
      activeList: { _id: "saved", name: "Updated Sunday" },
    };
    mockDocs.set("ItemLists", renamed);

    act(() => mockChangeFeeds.at(-1)?.emit("change", {
      id: "ItemLists", seq: 50, doc: renamed,
    }));

    await screen.findAllByRole("button", { name: "Updated Sunday" });
    expect(mockGet).toHaveBeenCalledWith("ItemLists");
    expect(applicationPuts()).toHaveLength(0);
  });
  it("uses the replicated aux registry without creating a local default outline", async () => {
    seedSaved();
    mount();
    await screen.findAllByRole("button", { name: "Saved Sunday" });
    await waitFor(() => expect(mockPulls).toHaveLength(1));
    act(() => { store.dispatch(itemListsSlice.actions.setOutlineScope("aux")); });
    expect(mockPut).not.toHaveBeenCalled();
    const registry = mockDocs.get("ItemLists")!;
    mockDocs.set("ItemLists", { ...registry, itemLists: [
      { _id: "saved", name: "Saved Sunday" }, { _id: "saved-aux", name: "Saved Aux", controllerScope: "aux" },
    ] });
    mockDocs.set("saved-aux", { _id: "saved-aux", name: "Saved Aux", items: [], overlays: [] });
    act(() => mockPulls[0].emit("complete", { ok: true }));
    await screen.findAllByRole("button", { name: "Saved Aux" });
    expect(applicationPuts()).toHaveLength(0);
  });
  it("keeps a confirmed empty registry read-only during passive startup", async () => {
    mount();
    await waitFor(() => expect(mockPulls).toHaveLength(1));
    expect(mockPut).not.toHaveBeenCalled();
    act(() => mockPulls[0].emit("complete", { ok: true }));
    await waitFor(() => expect(store.getState().undoable.present.itemLists.isInitialized).toBe(true));
    expect(store.getState().undoable.present.itemLists.currentLists).toEqual([]);
    expect(store.getState().undoable.present.itemLists.selectedList).toBeUndefined();
    expect(applicationPuts()).toHaveLength(0);
  });
  it("keeps registry read failures out of empty state and recovers from a later shared-feed invalidation", async () => {
    seedSaved();
    const get = mockGet.getMockImplementation()!;
    const readFailure = new Error("Local registry read failed");
    mockGet.mockImplementation(async (id: string) => {
      if (id === "ItemLists") throw readFailure;
      return get(id);
    });
    const view = mount();
    await screen.findByText("Could not load service outlines. Reload the page before editing outlines.");
    await waitFor(() => expect(mockChangeFeeds.length).toBeGreaterThan(0));
    expect(store.getState().undoable.present.itemLists.isInitialized).toBe(false);
    expect(store.getState().undoable.present.itemLists.currentLists).toEqual([]);
    expect(applicationPuts()).toHaveLength(0);

    mockGet.mockImplementation(get);
    act(() => mockChangeFeeds.at(-1)?.emit("change", {
      id: "ItemLists", seq: 51, doc: mockDocs.get("ItemLists"),
    }));
    await screen.findAllByRole("button", { name: "Saved Sunday" });
    expect(store.getState().undoable.present.itemLists.isInitialized).toBe(true);
    expect(applicationPuts()).toHaveLength(0);
    view.unmount();
  });
  it("leaves an empty auxiliary scope read-only until an operator creates an outline", async () => {
    mount();
    await waitFor(() => expect(mockPulls).toHaveLength(1));
    act(() => { store.dispatch(itemListsSlice.actions.setOutlineScope("aux")); });
    expect(mockPut).not.toHaveBeenCalled();
    act(() => mockPulls[0].emit("complete", { ok: true }));
    await waitFor(() => expect(store.getState().undoable.present.itemLists.isInitialized).toBe(true));
    expect(store.getState().undoable.present.itemLists.currentLists.filter((list: ItemList) => list.controllerScope === "aux")).toEqual([]);
    expect(store.getState().undoable.present.itemLists.selectedList).toBeUndefined();
    expect(applicationPuts()).toHaveLength(0);
  });

  it("creates an outline only after an explicit request and keeps the registry untouched when detail creation fails", async () => {
    seedSaved();
    const originalPut = mockPut.getMockImplementation()!;
    let entered!: () => void;
    let rejectWrite!: (error: Error) => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((_resolve, reject) => { rejectWrite = reject; });
    const error = new Error("Auxiliary outline detail write failed");
    const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
    mockPut.mockImplementation((doc) => {
      if (doc._id !== "New Outline") return originalPut(doc);
      entered();
      const write = gate.then(() => originalPut(doc));
      void write.catch(() => undefined);
      return write;
    });
    const view = mount();
    await screen.findAllByRole("button", { name: "Saved Sunday" });
    await waitFor(() => expect(mockPulls).toHaveLength(1));
    act(() => { store.dispatch(itemListsSlice.actions.setOutlineScope("aux")); });
    act(() => mockPulls[0].emit("complete", { ok: true }));
    await waitFor(() => expect(store.getState().undoable.present.itemLists.isInitialized).toBe(true));
    fireEvent.click(screen.getByTestId("controller-outline-picker"));
    fireEvent.click(screen.getByRole("button", { name: "Add New Service" }));
    const before = store.getState().undoable.present.itemLists;
    await act(async () => { await started; await Promise.resolve(); });
    const pending = store.getState().undoable.present.itemLists;
    await act(async () => { rejectWrite(error); await gate.catch(() => undefined); });
    const after = store.getState().undoable.present.itemLists;
    view.unmount();
    mockPut.mockImplementation(originalPut);
    log.mockRestore();
    expect(pending.currentLists).toEqual(before.currentLists);
    expect(pending.selectedList).toEqual(before.selectedList);
    expect(after.currentLists).toEqual(before.currentLists);
    expect(after.selectedList).toEqual(before.selectedList);
    expect(mockDocs.has("New Outline")).toBe(false);
    expect(mockDocs.get("ItemLists")?.itemLists).toEqual([{ _id: "saved", name: "Saved Sunday" }]);
  });

  it("refreshes saved values after the pull while preserving operator edits made offline", async () => {
    jest.useFakeTimers();
    seedSaved();
    const view = mount();
    await screen.findAllByRole("button", { name: "Saved Sunday" });
    await waitFor(() => expect(screen.getByTestId("item")).toHaveTextContent("Saved song"));
    await waitFor(() => expect(mockPulls).toHaveLength(1));
    act(() => {
      store.dispatch(setDefaultSongBackgroundBrightness(91));
      store.dispatch(itemListSlice.actions.updateItemList([{ _id: "edited", name: "Operator edit", type: "song" } as never]));
    });
    const routeId = getControllerMediaRouteFoldersDocId("presentation");
    mockDocs.set(routeId, { _id: routeId, controllerProfileId: "presentation", mediaRouteFolders: { "controller-default": "new-remote-folder" } });
    act(() => mockPulls[0].emit("complete", { ok: true }));
    await waitFor(() => expect(screen.getByTestId("folder")).toHaveTextContent("new-remote-folder"));
    expect(screen.getByTestId("brightness")).toHaveTextContent("91");
    expect(screen.getByTestId("item")).toHaveTextContent("Operator edit");
    expect(store.getState().undoable.present.itemList.hasPendingUpdate).toBe(true);
    view.unmount();
    jest.useRealTimers();
  });
});
