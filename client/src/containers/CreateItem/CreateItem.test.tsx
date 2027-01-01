import { useSelector } from "../../hooks";
import type { RootState } from "../../store/store";
import React from "react";
import userEvent from "@testing-library/user-event";
import { configureStore } from "@reduxjs/toolkit";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Provider } from "react-redux";
import {
  BrowserRouter,
  MemoryRouter,
  Route,
  Routes,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import CreateItem from "./CreateItem";
import {
  createItemSlice,
  initialCreateItemState,
} from "../../store/createItemSlice";
import { itemLibraryUiSlice } from "../../store/itemLibraryUiSlice";
import { allDocsSlice } from "../../store/allDocsSlice";
import { itemListSlice } from "../../store/itemListSlice";
import { itemSlice } from "../../store/itemSlice";
import { timersSlice } from "../../store/timersSlice";
import { bibleSlice } from "../../store/bibleSlice";
import { presentationSlice } from "../../store/presentationSlice";
import { preferencesSlice } from "../../store/preferencesSlice";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { GlobalInfoContext } from "../../context/globalInfo";
import { ActiveControllerProvider } from "../../context/activeController";
import {
  createMockControllerContext,
  createMockGlobalContext,
} from "../../test/mocks";
import type { ItemState, ServiceItem } from "../../types";
import type { NormalizedLrclibTrack } from "../../utils/lrclib";
import {
  buildCreateItemDraftOwner,
  getCreateItemDraftStorageKey,
  readCreateItemDraft,
  resolveCreateItemDraftOwner,
  saveCreateItemDraft,
  saveCreateItemDraftIfUnchanged,
} from "../../utils/createItemDraftPersistence";
import {
  createNewFreeForm,
  createNewSong,
  createNewTimer,
} from "../../utils/itemUtil";
import {
  fetchGeniusLyricsLocally,
  resolveLrclibImport,
} from "../../api/lrclib";
import generateRandomId from "../../utils/generateRandomId";

jest.mock("../../utils/itemUtil", () => {
  const actual = jest.requireActual("../../utils/itemUtil");
  return {
    ...actual,
    createNewSong: jest.fn(),
    createNewFreeForm: jest.fn(),
    createNewTimer: jest.fn(),
  };
});

jest.mock("../../api/lrclib", () => ({
  resolveLrclibImport: jest.fn(),
  fetchGeniusLyricsLocally: jest.fn(),
}));

jest.mock("../../utils/generateRandomId");

const AUX_CONTROLLER_ID = "ctrl_lobby";

const mockedCreateNewSong = createNewSong as jest.MockedFunction<
  typeof createNewSong
>;
const mockedCreateNewFreeForm = createNewFreeForm as jest.MockedFunction<
  typeof createNewFreeForm
>;
const mockedCreateNewTimer = createNewTimer as jest.MockedFunction<
  typeof createNewTimer
>;
const mockedResolveLrclibImport = resolveLrclibImport as jest.MockedFunction<
  typeof resolveLrclibImport
>;
const mockedFetchGeniusLyricsLocally = fetchGeniusLyricsLocally as jest.MockedFunction<
  typeof fetchGeniusLyricsLocally
>;
const mockedGenerateRandomId = jest.mocked(generateRandomId);

const createMockItem = (overrides: Partial<ItemState> = {}): ItemState => ({
  name: "Created Item",
  _id: "item-123",
  type: "song",
  selectedArrangement: 0,
  arrangements: [],
  slides: [],
  shouldSendTo: {
    projector: true,
    monitor: true,
    stream: true,
  },
  selectedSlide: 0,
  selectedBox: 0,
  ...overrides,
});

const createUndoableState = () => ({
  past: [],
  present: {
    preferences: preferencesSlice.getInitialState(),
    item: itemSlice.getInitialState(),
    itemList: itemListSlice.getInitialState(),
  },
  future: [],
});

const BibleRouteProbe = () => {
  const [searchParams] = useSearchParams();
  return <div data-testid="bible-page">{searchParams.get("name")}</div>;
};

const ItemRouteProbe = () => {
  const { _id: itemId, listId } = useSelector((state: RootState) => state.undoable.present.item);
  return (
    <div data-testid="item-page">
      {itemId}:{listId}
    </div>
  );
};

const createTestStore = ({
  createItem = initialCreateItemState,
  libraryEntries = [],
  allSongDocs = [],
  isItemCacheInitialized = true,
}: {
  createItem?: ReturnType<typeof createItemSlice.reducer>;
  libraryEntries?: ServiceItem[];
  allSongDocs?: ItemState[];
  isItemCacheInitialized?: boolean;
} = {}) => {
  const undoableState = createUndoableState();

  return configureStore({
    reducer: {
      createItem: createItemSlice.reducer,
      itemLibraryUi: itemLibraryUiSlice.reducer,
      allDocs: allDocsSlice.reducer,
      itemList: itemListSlice.reducer,
      item: itemSlice.reducer,
      timers: timersSlice.reducer,
      bible: bibleSlice.reducer,
      presentation: presentationSlice.reducer,
      undoable: (state = undoableState, action: Parameters<typeof itemSlice.reducer>[1]) => ({ ...state, present: { ...state.present, item: itemSlice.reducer(state.present.item, action), itemList: itemListSlice.reducer(state.present.itemList, action) } }),
    } as any,
    preloadedState: {
      createItem,
      itemLibraryUi: itemLibraryUiSlice.getInitialState(),
      allDocs: {
        ...allDocsSlice.getInitialState(),
        allSongDocs: allSongDocs.length ? allSongDocs : libraryEntries.filter((item) => item.type === "song"),
        allFreeFormDocs: libraryEntries.filter((item) => item.type === "free"),
        allTimerDocs: libraryEntries.filter((item) => item.type === "timer"),
        isInitialized: isItemCacheInitialized,
      },
      itemList: itemListSlice.getInitialState(),
      item: itemSlice.getInitialState(),
      timers: timersSlice.getInitialState(),
      bible: bibleSlice.getInitialState(),
      presentation: presentationSlice.getInitialState(),
      undoable: undoableState,
    } as any,
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({
        serializableCheck: false,
        immutableCheck: false,
      }),
  });
};

const renderCreateItem = ({
  store = createTestStore(),
  initialEntry = "/controller/create",
  controllerProfileId,
  db,
  globalContext = createMockGlobalContext(),
}: {
  store?: ReturnType<typeof createTestStore>;
  initialEntry?: string;
  controllerProfileId?: string;
  db?: PouchDB.Database;
  globalContext?: ReturnType<typeof createMockGlobalContext>;
} = {}) => {
  const controllerContext = createMockControllerContext(db ? { db } : {});

  const routes = (
    <Routes>
      <Route path="/controller/create" element={<CreateItem />} />
      <Route path="/controller/bible" element={<BibleRouteProbe />} />
      <Route
        path="/controller"
        element={<ItemRouteProbe />}
      />
      <Route
        path="/aux-controller/:profileId/create"
        element={<CreateItem />}
      />
    </Routes>
  );

  return {
    store,
    ...render(
      <Provider store={store}>
        <ControllerInfoContext.Provider value={controllerContext as any}>
          <GlobalInfoContext.Provider value={globalContext as any}>
            <MemoryRouter initialEntries={[initialEntry]}>
              {controllerProfileId ? (
                <ActiveControllerProvider profileId={controllerProfileId}>
                  {routes}
                </ActiveControllerProvider>
              ) : (
                routes
              )}
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>
    ),
  };
};

const renderEmbeddedSongCreate = ({
  store = createTestStore(),
  onCancel = jest.fn(),
  globalContext = createMockGlobalContext(),
  onSelectExistingSong,
  draftContext = "song-library",
}: {
  store?: ReturnType<typeof createTestStore>;
  onCancel?: jest.Mock;
  globalContext?: ReturnType<typeof createMockGlobalContext>;
  onSelectExistingSong?: (song: ServiceItem) => void;
  draftContext?: string;
} = {}) => {
  const controllerContext = createMockControllerContext();
  const view = render(
    <Provider store={store}>
      <ControllerInfoContext.Provider value={controllerContext as any}>
        <GlobalInfoContext.Provider value={globalContext as any}>
          <MemoryRouter initialEntries={["/song-library/create"]}>
            <CreateItem
              variant="embedded"
              embeddedType="song"
              title=""
              draftContext={draftContext}
              onCancel={onCancel}
              onSelectExistingSong={onSelectExistingSong}
              existingSongActionLabel="Open existing"
            />
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </ControllerInfoContext.Provider>
    </Provider>,
  );
  return { store, onCancel, globalContext, ...view };
};

describe("CreateItem", () => {
  it("keeps the song-library start actions and validates lyrics search without a title", async () => {
    const user = userEvent.setup();
    renderEmbeddedSongCreate();

    expect(screen.getByLabelText("Lyrics:")).toBeInTheDocument();
    expect(screen.getByLabelText("Song name:")).toHaveValue("");
    const methods = screen.getByRole("region", { name: "Song creation methods" });
    const findLyricsButton = within(methods).getByRole("button", { name: "Find lyrics online" });
    expect(findLyricsButton).toBeEnabled();
    expect(screen.getByText(/Enter a song name to search online/)).toBeInTheDocument();
    expect(within(methods).getByRole("button", { name: "Import TXT" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create song" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back to Song Library" })).toBeInTheDocument();
    expect(within(methods).getByText("Start your song")).toBeInTheDocument();
    expect(within(methods).getByRole("button", { name: "Enter or paste lyrics" })).toBeEnabled();
    expect(screen.getAllByRole("button", { name: "Find lyrics online" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "Import TXT" })).toHaveLength(2);

    await user.click(findLyricsButton);
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a song title before importing lyrics.");
    expect(mockedResolveLrclibImport).not.toHaveBeenCalled();
  });

  it("keeps service-plan creation labels tied to the plan workflow", () => {
    renderEmbeddedSongCreate({ draftContext: "service-plan-song:/services/plan-123" });

    expect(screen.getByRole("button", { name: "Create and attach" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back to song search" })).toBeInTheDocument();
  });

  it("asks before abandoning a nonempty embedded song draft and saves it on return", async () => {
    const user = userEvent.setup();
    const store = createTestStore({ createItem: {
      ...initialCreateItemState,
      name: "Draft song",
      text: "Draft lyrics",
    } });
    const { onCancel, globalContext } = renderEmbeddedSongCreate({ store });
    const owner = buildCreateItemDraftOwner({
      churchId: globalContext.churchId,
      userId: globalContext.userId,
      hostId: globalContext.hostId,
      sessionKind: globalContext.sessionKind,
      databaseKey: globalContext.database,
      context: "song-library",
    });

    await user.click(screen.getByRole("button", { name: "Back to Song Library" }));
    expect(screen.getByRole("dialog", { name: "Leave song creation?" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save draft and return" }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(readCreateItemDraft(owner)).toMatchObject({
      name: "Draft song",
      text: "Draft lyrics",
    });
  });

  it("does not prompt when an embedded song draft is empty", async () => {
    const user = userEvent.setup();
    const { onCancel } = renderEmbeddedSongCreate();

    await user.click(screen.getByRole("button", { name: "Back to Song Library" }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: "Leave song creation?" })).not.toBeInTheDocument();
  });

  it("saves a guest draft on cancellation without exposing it to an authenticated account", async () => {
    const user = userEvent.setup();
    const guestContext = createMockGlobalContext({
      loginState: "guest",
      churchId: "",
      userId: "",
      hostId: "",
      database: "demo",
    });
    const { onCancel } = renderEmbeddedSongCreate({ globalContext: guestContext });
    await user.type(screen.getByLabelText("Song name:"), "Guest song");
    await user.type(screen.getByLabelText(/^Lyrics/i), "Guest lyrics");

    await user.click(screen.getByRole("button", { name: "Back to Song Library" }));
    await user.click(screen.getByRole("button", { name: "Save draft and return" }));

    const guestOwner = resolveCreateItemDraftOwner({
      loginState: "guest",
      databaseKey: "demo",
      context: "song-library",
    });
    const authenticatedOwner = resolveCreateItemDraftOwner({
      loginState: "success",
      churchId: "church-1",
      userId: "test-user-id",
      databaseKey: "demo",
      context: "song-library",
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(readCreateItemDraft(guestOwner)).toMatchObject({
      name: "Guest song",
      text: "Guest lyrics",
    });
    expect(readCreateItemDraft(authenticatedOwner)).toBeNull();
  });

  it("keeps direct Song Library creation disabled for users without song-edit access", () => {
    renderEmbeddedSongCreate({
      store: createTestStore({ createItem: {
        ...initialCreateItemState,
        name: "Read-only draft",
        text: "Words",
      } }),
      globalContext: createMockGlobalContext({ access: "none" }),
    });

    expect(screen.getByText("Your access allows you to browse songs, but not create or edit them.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create song" })).toBeDisabled();
    expect(mockedCreateNewSong).not.toHaveBeenCalled();
  });

  it("blocks song creation when a view-only user opens the Controller create route directly", async () => {
    const user = userEvent.setup();
    renderCreateItem({
      store: createTestStore({ createItem: {
        ...initialCreateItemState,
        name: "View-only song",
        text: "Lyrics",
      } }),
      globalContext: createMockGlobalContext({ access: "view" }),
    });

    const createButton = screen.getAllByRole("button").find((button) =>
      /^Create/i.test(button.textContent?.trim() ?? ""),
    );
    if (!createButton) throw new Error("Create action is not available");
    expect(createButton).toBeDisabled();
    await user.click(createButton);

    expect(mockedCreateNewSong).not.toHaveBeenCalled();
    expect(screen.getByText("Your access allows you to browse songs, but not create or edit them.")).toBeInTheDocument();
  });

  it("only discards an embedded song draft after explicit confirmation", async () => {
    const user = userEvent.setup();
    const store = createTestStore({ createItem: {
      ...initialCreateItemState,
      name: "Discard me",
      text: "Words",
    } });
    const { onCancel, globalContext } = renderEmbeddedSongCreate({ store });
    const owner = buildCreateItemDraftOwner({
      churchId: globalContext.churchId,
      userId: globalContext.userId,
      hostId: globalContext.hostId,
      sessionKind: globalContext.sessionKind,
      databaseKey: globalContext.database,
      context: "song-library",
    });

    await user.click(screen.getByRole("button", { name: "Back to Song Library" }));
    expect(store.getState().createItem.name).toBe("Discard me");
    await user.click(screen.getByRole("button", { name: "Discard draft and return" }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(store.getState().createItem.name).toBe("");
    expect(readCreateItemDraft(owner)).toBeNull();
  });

  it("saves the current draft before opening a possible duplicate", async () => {
    const user = userEvent.setup();
    const existingSong = createMockItem({
      _id: "existing-song",
      name: "Library title",
      songMetadata: {
        source: "manual",
        trackName: "Library title",
        artistName: "",
        importedAt: "",
        ccliSongNumber: "123",
      },
    });
    const store = createTestStore({
      createItem: {
        ...initialCreateItemState,
        name: "Alternate title",
        text: "Unfinished lyrics",
        songMetadata: {
          source: "manual",
          trackName: "Alternate title",
          artistName: "",
          importedAt: "",
          ccliSongNumber: "123",
        },
      },
      allSongDocs: [existingSong],
    });
    const onSelectExistingSong = jest.fn();
    const { globalContext } = renderEmbeddedSongCreate({ store, onSelectExistingSong });

    await user.click(screen.getByRole("button", { name: "Create song" }));
    await user.click(screen.getByRole("button", { name: "Open existing Library title" }));

    const owner = buildCreateItemDraftOwner({
      churchId: globalContext.churchId,
      userId: globalContext.userId,
      hostId: globalContext.hostId,
      sessionKind: globalContext.sessionKind,
      databaseKey: globalContext.database,
      context: "song-library",
    });
    expect(onSelectExistingSong).toHaveBeenCalledWith(expect.objectContaining({ _id: "existing-song" }));
    expect(readCreateItemDraft(owner)).toMatchObject({
      name: "Alternate title",
      text: "Unfinished lyrics",
    });
  });

  it("ignores an import result after the song draft is renamed", async () => {
    let finish!: (value: Awaited<ReturnType<typeof resolveLrclibImport>>) => void;
    mockedResolveLrclibImport.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const a = createMockItem({ _id: "song-A", name: "Song A" });
    const b = createMockItem({ _id: "song-B", name: "Song B" });
    const docs = new Map([[a._id, a], [b._id, b]]);
    const db = {
      get: jest.fn(async (id: string) => {
        const found = docs.get(id);
        if (!found) throw Object.assign(new Error("not found"), { status: 404 });
        return found;
      }),
      put: jest.fn(async (doc: ItemState) => { docs.set(doc._id, doc); return { rev: "1-created" }; }),
    };
    mockedCreateNewSong.mockImplementation(jest.requireActual("../../utils/itemUtil").createNewSong);
    const store = createTestStore({
      createItem: { ...initialCreateItemState, name: "Song A" }, allSongDocs: [a, b],
    });
    renderCreateItem({ store, db: db as never });
    fireEvent.click(screen.getByRole("button", { name: "Find lyrics online" }));
    fireEvent.change(screen.getByLabelText("Song name:"), { target: { value: "Song B" } });
    await act(async () => finish({
      match: { source: "genius", geniusId: 17, trackName: "Song A", artistName: "Artist A",
        albumName: "", plainLyrics: "Song A exclusive imported lyrics", syncedLyrics: null },
      candidates: [],
    }));
    expect(store.getState().createItem.name).toBe("Song B");
    expect(store.getState().createItem.text).toBe("");
    expect(store.getState().allDocs.allSongDocs).toEqual([a, b]);
    fireEvent.click(screen.getByRole("button", { name: "Create Song" }));
    fireEvent.click(screen.getByRole("button", { name: "Create separate song" }));
    await waitFor(() => expect(db.put).toHaveBeenCalledTimes(1));
    const created = [...docs.values()].filter(doc => !["song-A", "song-B"].includes(doc._id));
    expect(created).toHaveLength(1);
    expect(created[0].name).toBe("Song B");
    expect(JSON.stringify(created[0])).not.toContain("Song A exclusive imported lyrics");
    expect(docs.get(a._id)).toEqual(a);
    expect(docs.get(b._id)).toEqual(b);
  });

  it("keeps lyrics typed manually while an import is pending", async () => {
    let finish!: (value: Awaited<ReturnType<typeof resolveLrclibImport>>) => void;
    mockedResolveLrclibImport.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const store = createTestStore({
      createItem: { ...initialCreateItemState, name: "Song A" },
    });
    renderCreateItem({ store });

    fireEvent.click(screen.getByRole("button", { name: "Find lyrics online" }));
    fireEvent.change(screen.getByLabelText("Lyrics:"), {
      target: { value: "Operator's manual lyrics" },
    });
    await act(async () => finish({
      match: {
        source: "genius",
        geniusId: 19,
        trackName: "Song A",
        artistName: "Artist A",
        albumName: "",
        plainLyrics: "Late imported lyrics",
        syncedLyrics: null,
      },
      candidates: [],
    }));

    expect(store.getState().createItem.text).toBe("Operator's manual lyrics");
  });

  it("retires online search when results are closed", async () => {
    let finish!: (value: Awaited<ReturnType<typeof resolveLrclibImport>>) => void;
    mockedResolveLrclibImport.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const store = createTestStore();
    renderCreateItem({ store });

    const searchButton = screen.getByRole("button", { name: "Find lyrics online" });
    expect(searchButton).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Song name:"), {
      target: { value: "Song A" },
    });
    expect(searchButton).toBeEnabled();
    fireEvent.click(searchButton);
    expect(screen.getByRole("status", { name: "Loading lyrics results" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close import lyrics" }));

    await act(async () => finish({
      match: {
        source: "genius",
        geniusId: 23,
        trackName: "Song A",
        artistName: "Artist A",
        albumName: "",
        plainLyrics: "Late lyrics after closing search",
        syncedLyrics: null,
      },
      candidates: [],
    }));

    expect(screen.queryByRole("status", { name: "Loading lyrics results" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use Lyrics" })).not.toBeInTheDocument();
    expect(store.getState().createItem.text).toBe("");
    expect(screen.getByLabelText("Lyrics:")).toHaveValue("");
  });

  it("ignores an older request after a newer import starts", async () => {
    const resolvers: Array<(value: Awaited<ReturnType<typeof resolveLrclibImport>>) => void> = [];
    mockedResolveLrclibImport.mockImplementation(() => new Promise(resolve => { resolvers.push(resolve); }));
    const store = createTestStore({
      createItem: { ...initialCreateItemState, name: "Song A" },
    });
    renderCreateItem({ store });

    fireEvent.click(screen.getByRole("button", { name: "Find lyrics online" }));
    fireEvent.change(screen.getByLabelText("Song name:"), { target: { value: "Song B" } });
    fireEvent.click(screen.getByRole("button", { name: "Find lyrics online" }));
    expect(resolvers).toHaveLength(2);

    await act(async () => resolvers[0]({
      match: {
        source: "genius",
        geniusId: 20,
        trackName: "Song A",
        artistName: "Artist A",
        albumName: "",
        plainLyrics: "Song A only",
        syncedLyrics: null,
      },
      candidates: [],
    }));
    expect(store.getState().createItem.name).toBe("Song B");
    expect(store.getState().createItem.text).toBe("");
    expect(screen.getByRole("status", { name: "Loading lyrics results" })).toBeInTheDocument();

    await act(async () => resolvers[1]({
      match: {
        source: "genius",
        geniusId: 21,
        trackName: "Song B",
        artistName: "Artist B",
        albumName: "",
        plainLyrics: "Song B only",
        syncedLyrics: null,
      },
      candidates: [],
    }));
    expect(store.getState().createItem.text).toBe("Song B only");
  });

  it("ignores an import that finishes after leaving and returning to Create Item", async () => {
    let finish!: (value: Awaited<ReturnType<typeof resolveLrclibImport>>) => void;
    mockedResolveLrclibImport.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const store = createTestStore({
      createItem: { ...initialCreateItemState, name: "Song A" },
    });
    const view = renderCreateItem({ store });
    fireEvent.click(screen.getByRole("button", { name: "Find lyrics online" }));
    view.unmount();
    renderCreateItem({ store });

    await act(async () => finish({
      match: {
        source: "genius",
        geniusId: 22,
        trackName: "Song A",
        artistName: "Artist A",
        albumName: "",
        plainLyrics: "Late page lyrics",
        syncedLyrics: null,
      },
      candidates: [],
    }));

    expect(store.getState().createItem.name).toBe("Song A");
    expect(store.getState().createItem.text).toBe("");
  });

  beforeEach(() => {
    localStorage.clear();
    mockedCreateNewSong.mockReset();
    mockedCreateNewFreeForm.mockReset();
    mockedCreateNewTimer.mockReset();
    mockedResolveLrclibImport.mockReset();
    mockedFetchGeniusLyricsLocally.mockReset();
    let n = 0;
    mockedGenerateRandomId.mockImplementation(() => `list-id-${++n}`);
  });

  it("restores a meaningful draft after the create screen is reopened", async () => {
    const user = userEvent.setup();
    const { unmount } = renderCreateItem();
    await user.type(screen.getByLabelText("Song name:"), "Draft song");

    await waitFor(() => {
      expect(screen.getByText("Draft saved on this device.")).toBeInTheDocument();
    });
    unmount();

    renderCreateItem({ store: createTestStore() });

    expect(screen.getByLabelText("Song name:")).toHaveValue("Draft song");
  });

  it("protects browser back, saves the draft, and restores it after browser forward", async () => {
    const user = userEvent.setup();
    window.history.replaceState({ idx: 0 }, "", "/controller");
    const store = createTestStore();
    const controllerContext = createMockControllerContext();
    const globalContext = createMockGlobalContext();
    const BrowserCreateHarness = () => {
      const navigate = useNavigate();
      return (
        <Routes>
          <Route path="/controller" element={(
            <button type="button" onClick={() => navigate("/controller/create")}>
              Open create form
            </button>
          )} />
          <Route path="/controller/create" element={<CreateItem />} />
        </Routes>
      );
    };
    const view = render(
      <Provider store={store}>
        <ControllerInfoContext.Provider value={controllerContext as any}>
          <GlobalInfoContext.Provider value={globalContext as any}>
            <BrowserRouter><BrowserCreateHarness /></BrowserRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    await user.click(screen.getByRole("button", { name: "Open create form" }));
    await user.type(screen.getByLabelText("Song name:"), "Browser back draft");
    await act(async () => window.history.back());

    expect(await screen.findByRole("dialog", { name: "Leave song creation?" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Leave with draft" }));
    expect(await screen.findByRole("button", { name: "Open create form" })).toBeInTheDocument();

    await act(async () => window.history.forward());
    await waitFor(() => expect(screen.getByLabelText("Song name:")).toHaveValue("Browser back draft"));
    view.unmount();
    window.history.replaceState(null, "", "/");
  });

  it.each([
    ["church", { churchId: "different-church" }],
    ["account", { userId: "different-user" }],
  ])("keeps an unfinished draft private after a %s switch", async (_scope, identityChange) => {
    const store = createTestStore({ createItem: {
      ...initialCreateItemState,
      name: "Private draft",
      text: "Unfinished lyrics",
    } });
    const firstGlobalContext = createMockGlobalContext({ churchId: "first-church", userId: "first-user" });
    const nextGlobalContext = createMockGlobalContext({
      churchId: "first-church",
      userId: "first-user",
      ...identityChange,
    });
    const ownerFor = (context: ReturnType<typeof createMockGlobalContext>) => buildCreateItemDraftOwner({
      churchId: context.churchId,
      userId: context.userId,
      hostId: context.hostId,
      sessionKind: context.sessionKind,
      databaseKey: context.database,
      context: "song-library",
    });
    const controllerContext = createMockControllerContext();
    const treeFor = (globalContext: ReturnType<typeof createMockGlobalContext>) => (
      <Provider store={store}>
        <ControllerInfoContext.Provider value={controllerContext as any}>
          <GlobalInfoContext.Provider value={globalContext as any}>
            <MemoryRouter initialEntries={["/song-library/create"]}>
              <CreateItem
                variant="embedded"
                embeddedType="song"
                draftContext="song-library"
              />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>
    );

    const view = render(treeFor(firstGlobalContext));
    await waitFor(() => expect(store.getState().createItem.draftOwnerKey).toBeTruthy());
    view.rerender(treeFor(nextGlobalContext));

    await waitFor(() => expect(screen.getByLabelText("Song name:")).toHaveValue(""));
    expect(readCreateItemDraft(ownerFor(firstGlobalContext))).toMatchObject({
      name: "Private draft",
      text: "Unfinished lyrics",
    });
    expect(readCreateItemDraft(ownerFor(nextGlobalContext))).toBeNull();
    expect(store.getState().createItem.draftOwnerKey).toBe(
      getCreateItemDraftStorageKey(ownerFor(nextGlobalContext)),
    );
  });

  it("keeps both unresolved drafts when switching owners", async () => {
    const firstGlobalContext = createMockGlobalContext({
      churchId: "northside-church",
      userId: "operator-42",
      database: "northside_042",
    });
    const nextGlobalContext = createMockGlobalContext({
      churchId: "southside-church",
      userId: "operator-42",
      database: "southside_017",
    });
    const firstDb = { name: "worship-sync-northside_042" } as PouchDB.Database;
    const nextDb = { name: "worship-sync-southside_017" } as PouchDB.Database;
    const ownerFor = (context: ReturnType<typeof createMockGlobalContext>, db: PouchDB.Database) =>
      resolveCreateItemDraftOwner({
        churchId: context.churchId,
        userId: context.userId,
        loginState: context.loginState,
        databaseKey: context.database,
        physicalDatabaseKey: db.name,
        context: "song-library",
      });
    const firstOwner = ownerFor(firstGlobalContext, firstDb);
    const legacyOwner = buildCreateItemDraftOwner({
      churchId: "northside-church",
      userId: "operator-42",
      databaseKey: "worship-sync-northside_042",
      context: "song-library",
    });
    const canonicalDraft = { ...initialCreateItemState, name: "Current draft" };
    const legacyDraft = { ...initialCreateItemState, name: "Earlier draft" };
    expect(saveCreateItemDraft(firstOwner, canonicalDraft)).toBe(true);
    expect(saveCreateItemDraft(legacyOwner, legacyDraft)).toBe(true);
    const store = createTestStore();
    const treeFor = (
      globalContext: ReturnType<typeof createMockGlobalContext>,
      db: PouchDB.Database,
    ) => (
      <Provider store={store}>
        <ControllerInfoContext.Provider value={createMockControllerContext({ db }) as any}>
          <GlobalInfoContext.Provider value={globalContext as any}>
            <MemoryRouter initialEntries={["/song-library/create"]}>
              <CreateItem variant="embedded" embeddedType="song" draftContext="song-library" />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>
    );
    const view = render(treeFor(firstGlobalContext, firstDb));
    expect(await screen.findByRole("region", { name: "Multiple saved song drafts" })).toBeInTheDocument();

    view.rerender(treeFor(nextGlobalContext, nextDb));

    await waitFor(() => expect(store.getState().createItem.draftOwnerKey).toBe(
      getCreateItemDraftStorageKey(ownerFor(nextGlobalContext, nextDb)),
    ));
    expect(readCreateItemDraft(firstOwner)).toMatchObject({ name: "Current draft" });
    expect(readCreateItemDraft(legacyOwner)).toMatchObject({ name: "Earlier draft" });
    expect(readCreateItemDraft(ownerFor(nextGlobalContext, nextDb))).toBeNull();
  });

  it("pauses autosave when another tab changes the current draft", async () => {
    const globalContext = createMockGlobalContext({
      churchId: "northside-church",
      userId: "operator-42",
      database: "northside_042",
    });
    const owner = resolveCreateItemDraftOwner({
      churchId: globalContext.churchId,
      userId: globalContext.userId,
      databaseKey: globalContext.database,
      context: "controller:/controller",
    });
    const currentDraft = { ...initialCreateItemState, name: "Current tab", text: "My lyrics" };
    const store = createTestStore({ createItem: currentDraft });
    renderCreateItem({ store, globalContext });
    await waitFor(() => expect(readCreateItemDraft(owner)).toMatchObject({ text: "My lyrics" }));
    const baseline = readCreateItemDraft(owner);
    const otherTabDraft = { ...currentDraft, text: "Other tab lyrics" };
    expect(saveCreateItemDraftIfUnchanged(owner, otherTabDraft, baseline).status).toBe("saved");
    const key = getCreateItemDraftStorageKey(owner)!;
    window.dispatchEvent(new StorageEvent("storage", {
      key,
      storageArea: window.localStorage,
      newValue: window.localStorage.getItem(key),
    }));

    expect(await screen.findByRole("region", { name: "Unfinished song draft" })).toBeInTheDocument();
    expect(store.getState().createItem.text).toBe("My lyrics");
    expect(readCreateItemDraft(owner)).toMatchObject({ text: "Other tab lyrics" });
  });

  it("disables an open song draft when song-edit access is removed without deleting it", async () => {
    const userContext = createMockGlobalContext({
      churchId: "northside-church",
      userId: "operator-42",
      database: "northside_042",
      access: "full",
    });
    const db = { name: "worship-sync-northside_042" } as PouchDB.Database;
    const owner = resolveCreateItemDraftOwner({
      churchId: userContext.churchId,
      userId: userContext.userId,
      loginState: userContext.loginState,
      databaseKey: userContext.database,
      physicalDatabaseKey: db.name,
      context: "song-library",
    });
    const store = createTestStore({ createItem: {
      ...initialCreateItemState,
      name: "Protected draft",
      text: "Keep these lyrics",
    } });
    const treeFor = (access: "full" | "view") => (
      <Provider store={store}>
        <ControllerInfoContext.Provider value={createMockControllerContext({ db }) as any}>
          <GlobalInfoContext.Provider value={{ ...userContext, access } as any}>
            <MemoryRouter initialEntries={["/song-library/create"]}>
              <CreateItem variant="embedded" embeddedType="song" draftContext="song-library" />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>
    );
    const view = render(treeFor("full"));
    await waitFor(() => expect(readCreateItemDraft(owner)).toMatchObject({ text: "Keep these lyrics" }));

    view.rerender(treeFor("view"));

    expect(screen.getByLabelText(/Song name/i)).toBeDisabled();
    expect(screen.getByLabelText(/^Lyrics/i)).toBeDisabled();
    expect(screen.getAllByRole("button", { name: "Find lyrics online" })).toHaveLength(2);
    screen.getAllByRole("button", { name: "Find lyrics online" }).forEach((button) => {
      expect(button).toBeDisabled();
    });
    expect(readCreateItemDraft(owner)).toMatchObject({
      name: "Protected draft",
      text: "Keep these lyrics",
    });
  });

  it("keeps song first and selected on the presentation controller", () => {
    renderCreateItem();

    const typeRadios = screen.getAllByRole("radio");
    expect(typeRadios[0]).toHaveAccessibleName(/Song/);
    expect(typeRadios[2]).toHaveAccessibleName(/Custom Item/);
    expect(screen.getByLabelText("Song:")).toBeChecked();
  });

  it("defaults to custom first on aux controllers", async () => {
    const store = createTestStore();
    renderCreateItem({
      store,
      initialEntry: `/aux-controller/${AUX_CONTROLLER_ID}/create`,
      controllerProfileId: AUX_CONTROLLER_ID,
    });

    await waitFor(() => {
      expect(screen.getByLabelText("Custom Item:")).toBeChecked();
    });
    const typeRadios = screen.getAllByRole("radio");
    expect(typeRadios[0]).toHaveAccessibleName(/Custom Item/);
    expect(typeRadios[1]).toHaveAccessibleName(/Song/);
    expect(store.getState().createItem.type).toBe("free");
  });

  it("does not overwrite an in-progress draft when opened on aux", () => {
    const store = createTestStore({
      createItem: {
        ...initialCreateItemState,
        type: "song",
        name: "Already drafting",
        text: "Verse",
      },
    });

    renderCreateItem({
      store,
      initialEntry: `/aux-controller/${AUX_CONTROLLER_ID}/create`,
      controllerProfileId: AUX_CONTROLLER_ID,
    });

    expect(screen.getByLabelText("Song:")).toBeChecked();
    expect(screen.getByLabelText("Song name:")).toHaveValue("Already drafting");
    expect(store.getState().createItem.type).toBe("song");
  });

  it("lets the operator switch away from the aux custom default", async () => {
    const store = createTestStore();
    renderCreateItem({
      store,
      initialEntry: `/aux-controller/${AUX_CONTROLLER_ID}/create`,
      controllerProfileId: AUX_CONTROLLER_ID,
    });

    await waitFor(() => {
      expect(screen.getByLabelText("Custom Item:")).toBeChecked();
    });

    fireEvent.click(screen.getByLabelText("Song:"));

    expect(screen.getByLabelText("Song:")).toBeChecked();
    expect(store.getState().createItem.type).toBe("song");
    expect(store.getState().createItem.hasUserSelectedType).toBe(true);
  });

  it("keeps an explicit blank song choice on aux after remount", async () => {
    const store = createTestStore();
    const view = renderCreateItem({
      store,
      initialEntry: `/aux-controller/${AUX_CONTROLLER_ID}/create`,
      controllerProfileId: AUX_CONTROLLER_ID,
    });

    await waitFor(() => {
      expect(screen.getByLabelText("Custom Item:")).toBeChecked();
    });

    fireEvent.click(screen.getByLabelText("Song:"));
    view.unmount();

    renderCreateItem({
      store,
      initialEntry: `/aux-controller/${AUX_CONTROLLER_ID}/create`,
      controllerProfileId: AUX_CONTROLLER_ID,
    });

    expect(screen.getByLabelText("Song:")).toBeChecked();
    expect(store.getState().createItem.type).toBe("song");
  });

  it("adopts the presentation default when a blank aux draft opens on main", async () => {
    const store = createTestStore({
      createItem: {
        ...initialCreateItemState,
        type: "free",
        hasUserSelectedType: false,
      },
    });

    renderCreateItem({ store });

    await waitFor(() => {
      expect(screen.getByLabelText("Song:")).toBeChecked();
    });
    expect(store.getState().createItem.type).toBe("song");
  });

  it("persists the song draft when leaving and returning", () => {
    const store = createTestStore();
    const view = renderCreateItem({ store });

    fireEvent.change(screen.getByLabelText("Song name:"), {
      target: { value: "Amazing Grace" },
    });
    fireEvent.change(screen.getByLabelText("Lyrics:"), {
      target: { value: "Verse 1" },
    });

    view.unmount();
    renderCreateItem({ store });

    expect(screen.getByLabelText("Song name:")).toHaveValue("Amazing Grace");
    expect(screen.getByLabelText("Lyrics:")).toHaveValue("Verse 1");
  });

  it("persists timer values when leaving and returning", () => {
    const store = createTestStore();
    const view = renderCreateItem({ store });

    fireEvent.click(screen.getAllByLabelText("Timer:")[0]);
    fireEvent.change(screen.getByLabelText("Hours:"), {
      target: { value: "1" },
    });
    fireEvent.change(screen.getByLabelText("Minutes:"), {
      target: { value: "2" },
    });
    fireEvent.change(screen.getByLabelText("Seconds:"), {
      target: { value: "3" },
    });
    fireEvent.click(screen.getByLabelText("Countdown:"));
    fireEvent.change(screen.getByLabelText("Countdown To:"), {
      target: { value: "09:30" },
    });

    view.unmount();
    renderCreateItem({ store });

    expect(screen.getByLabelText("Countdown:")).toBeChecked();
    expect(screen.getByLabelText("Countdown To:")).toHaveValue("09:30");
    expect(store.getState().createItem.hours).toBe(1);
    expect(store.getState().createItem.minutes).toBe(2);
    expect(store.getState().createItem.seconds).toBe(3);
  });

  it("lets filtered-list query params override the saved draft", async () => {
    const store = createTestStore({
      createItem: {
        ...initialCreateItemState,
        name: "Old Draft",
        type: "timer",
        text: "Keep me",
        songArtist: "",
        songAlbum: "",
        songMetadata: null,
        hours: 4,
        minutes: 5,
        seconds: 6,
        time: "10:45",
        timerType: "countdown",
        lyricsImportCandidates: [],
        lyricsImportError: "",
        hasUserSelectedType: true,
      },
    });

    renderCreateItem({
      store,
      initialEntry: "/controller/create?type=song&name=Grace",
    });

    await waitFor(() => {
      expect(screen.getByLabelText("Song name:")).toHaveValue("Grace");
    });

    expect(screen.getByLabelText("Song:")).toBeChecked();
    expect(screen.getByLabelText("Lyrics:")).toHaveValue("");
    expect(store.getState().createItem).toMatchObject({
      name: "Grace",
      type: "song",
      hasUserSelectedType: true,
    });
    expect(store.getState().createItem.draftId).toBeGreaterThan(
      initialCreateItemState.draftId,
    );
  });

  it("clears the draft after a successful song create", async () => {
    mockedCreateNewSong.mockResolvedValue(
      createMockItem({
        name: "Created Song",
        _id: "song-1",
        type: "song",
      })
    );

    const store = createTestStore({
      createItem: {
        ...initialCreateItemState,
        name: "Created Song",
        text: "Verse 1",
      },
    });

    renderCreateItem({ store });

    fireEvent.click(screen.getByRole("button", { name: "Create Song" }));

    await waitFor(() => {
      expect(mockedCreateNewSong).toHaveBeenCalled();
    });

    expect({ ...store.getState().createItem, draftId: 0 }).toEqual(initialCreateItemState);
    expect(store.getState().createItem.draftId).not.toBe(0);
    await waitFor(() => {
      expect(screen.getByTestId("item-page")).toBeInTheDocument();
    });
    expect(store.getState().itemList.list).toHaveLength(1);
  });

  it("registers an ordinarily created custom item in the library", async () => {
    mockedCreateNewFreeForm.mockResolvedValue(
      createMockItem({
        name: "Welcome Slides",
        _id: "welcome-slides",
        type: "free",
        background: "welcome-background",
        slides: [{ id: "slide-1" }] as ItemState["slides"],
      }),
    );
    const store = createTestStore({
      createItem: {
        ...initialCreateItemState,
        type: "free",
        hasUserSelectedType: true,
        name: "Welcome Slides",
        text: "Welcome",
      },
    });

    renderCreateItem({ store });
    expect(
      screen.getByLabelText("Remove ad-libs in parentheses:"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Create Custom Item" }));

    await waitFor(() => {
      expect(mockedCreateNewFreeForm).toHaveBeenCalledTimes(1);
    });
    expect(mockedCreateNewFreeForm).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Welcome Slides",
        text: "Welcome",
        emptyItem: false,
      }),
    );
    expect(store.getState().allDocs.allFreeFormDocs).toEqual([]);

  });

  it("creates a custom item from its name without an initial slide", async () => {
    mockedCreateNewFreeForm.mockResolvedValue(
      createMockItem({
        name: "Welcome Images",
        _id: "welcome-images",
        type: "free",
        slides: [],
      }),
    );
    const store = createTestStore({
      createItem: {
        ...initialCreateItemState,
        type: "free",
        hasUserSelectedType: true,
        name: "Welcome Images",
        text: "",
      },
    });

    renderCreateItem({ store });

    const textField = screen.getByLabelText("Text (optional):");
    expect(textField).toHaveAttribute("rows", "2");
    expect(textField).toHaveClass("min-h-24");
    expect(
      screen.queryByLabelText("Remove ad-libs in parentheses:"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Create Custom Item" }));

    await waitFor(() => {
      expect(mockedCreateNewFreeForm).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Welcome Images",
          text: "",
          emptyItem: true,
        }),
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId("item-page")).toBeInTheDocument();
    });
    expect(store.getState().undoable.present.item.slides).toEqual([]);
    expect(store.getState().itemList.list[0]).toMatchObject({
      _id: "welcome-images",
      name: "Welcome Images",
      type: "free",
    });
  });

  it("navigates to the inserted outline row listId after creating a song", async () => {
    mockedCreateNewSong.mockResolvedValue(
      createMockItem({
        name: "Created Song",
        _id: "song-1",
        type: "song",
      })
    );

    const store = createTestStore({
      createItem: {
        ...initialCreateItemState,
        name: "Created Song",
        text: "Verse 1",
      },
    });

    renderCreateItem({ store });

    fireEvent.click(screen.getByRole("button", { name: "Create Song" }));

    await waitFor(() => {
      expect(screen.getByTestId("item-page")).toBeInTheDocument();
    });

    const insertedListId = store.getState().itemList.list[0].listId;
    expect(screen.getByTestId("item-page")).toHaveTextContent(
      `song-1:${insertedListId}`,
    );
  });

  it("persists manually entered artist and album metadata", async () => {
    mockedCreateNewSong.mockResolvedValue(createMockItem({ name: "Manual Song" }));
    const store = createTestStore({ createItem: {
      ...initialCreateItemState,
      name: "Manual Song",
      text: "Pasted lyrics",
      songArtist: "Manual Artist",
      songAlbum: "Manual Album",
    } });

    renderCreateItem({ store });
    fireEvent.click(screen.getByRole("button", { name: "Create Song" }));

    await waitFor(() => expect(mockedCreateNewSong).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Manual Song",
        songMetadata: expect.objectContaining({
          source: "manual",
          trackName: "Manual Song",
          artistName: "Manual Artist",
          albumName: "Manual Album",
        }),
      }),
    ));
  });

  it("imports Genius lyrics into the song draft and passes song metadata to createNewSong", async () => {
    mockedResolveLrclibImport.mockResolvedValue({
      match: {
        source: "genius",
        geniusId: 17,
        geniusUrl: "https://genius.com/amazing-grace-lyrics",
        trackName: "Amazing Grace",
        artistName: "Traditional",
        albumName: "Hymns",
        plainLyrics: "Amazing grace",
        syncedLyrics: null,
      },
      candidates: [],
    });
    mockedCreateNewSong.mockResolvedValue(
      createMockItem({
        name: "Amazing Grace",
        _id: "song-17",
        type: "song",
      }),
    );

    const store = createTestStore({
      createItem: {
        ...initialCreateItemState,
        name: "Amazing Grace",
      },
    });

    renderCreateItem({ store });

    fireEvent.click(screen.getByRole("button", { name: "Find lyrics online" }));

    await waitFor(() => {
      expect(screen.getByLabelText("Lyrics:")).toHaveValue(
        "Amazing grace",
      );
    });

    expect(store.getState().createItem.songMetadata).toEqual(
      expect.objectContaining({
        source: "genius",
        geniusId: 17,
        trackName: "Amazing Grace",
        artistName: "Traditional",
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Create Song" }));

    await waitFor(() => {
      expect(mockedCreateNewSong).toHaveBeenCalledWith(
        expect.objectContaining({
          songMetadata: expect.objectContaining({
            source: "genius",
            geniusId: 17,
          }),
        }),
      );
    });
  });

  it("asks before external lyrics replace lyrics already entered in the draft", async () => {
    const user = userEvent.setup();
    mockedResolveLrclibImport.mockResolvedValue({
      match: {
        source: "lrclib",
        lrclibId: 45,
        trackName: "Amazing Grace",
        artistName: "Traditional",
        albumName: "Hymns",
        plainLyrics: "Imported lyrics",
        syncedLyrics: null,
      },
      candidates: [],
    });
    const store = createTestStore({ createItem: {
      ...initialCreateItemState,
      name: "Amazing Grace",
      text: "Lyrics already entered",
      songArtist: "My artist note",
    } });
    renderEmbeddedSongCreate({ store });

    expect(screen.getByLabelText("Lyrics:")).toHaveValue("Lyrics already entered");
    expect(store.getState().createItem.songArtist).toBe("My artist note");

    await user.click(within(screen.getByRole("region", { name: "Song creation methods" })).getByRole("button", { name: "Find lyrics online" }));

    expect(await screen.findByRole("dialog", { name: "Replace song draft content?" })).toBeInTheDocument();
    expect(screen.getByLabelText("Lyrics:")).toHaveValue("Lyrics already entered");
    expect(store.getState().createItem.songArtist).toBe("My artist note");

    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByRole("dialog", { name: "Replace song draft content?" })).not.toBeInTheDocument();
    expect(store.getState().createItem.text).toBe("Lyrics already entered");
    expect(store.getState().createItem.songArtist).toBe("My artist note");
  });

  it("opens full lyrics in a drawer when import returns multiple candidates", async () => {
    mockedResolveLrclibImport.mockResolvedValue({
      match: null,
      candidates: [
        {
          source: "lrclib",
          lrclibId: 42,
          trackName: "Owe You Praise",
          artistName: "Elevation Worship",
          albumName: "Living Room Sessions",
          plainLyrics: "Verse 1\nLine one\nLine two\nBridge\nFinal line",
          syncedLyrics: null,
        },
      ],
    });

    const store = createTestStore({
      createItem: {
        ...initialCreateItemState,
        name: "Owe You Praise",
      },
    });

    renderCreateItem({ store });

    fireEvent.click(screen.getByRole("button", { name: "Find lyrics online" }));

    await waitFor(() => {
      expect(screen.getByText("Choose song")).toBeInTheDocument();
    });

    let resolveSecondImport: (
      value: Awaited<ReturnType<typeof resolveLrclibImport>>,
    ) => void = () => undefined;
    const secondImport = new Promise<
      Awaited<ReturnType<typeof resolveLrclibImport>>
    >((resolve) => {
      resolveSecondImport = resolve;
    });
    mockedResolveLrclibImport.mockReturnValueOnce(secondImport);

    fireEvent.click(screen.getByRole("button", { name: "Find lyrics online" }));

    expect(
      screen.getByRole("status", { name: "Loading lyrics results" }),
    ).toHaveTextContent("Searching for lyrics...");
    expect(
      screen.queryByRole("button", { name: "Use Lyrics" }),
    ).not.toBeInTheDocument();

    resolveSecondImport({
      match: null,
      candidates: [
        {
          source: "lrclib",
          lrclibId: 42,
          trackName: "Owe You Praise",
          artistName: "Elevation Worship",
          albumName: "Living Room Sessions",
          plainLyrics: "Verse 1\nLine one\nLine two\nBridge\nFinal line",
          syncedLyrics: null,
        },
      ],
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Use Lyrics" })).toBeInTheDocument();
    });

    expect(screen.queryByRole("button", { name: "Expand preview" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "View lyrics" }));

    expect(
      screen.getByRole("heading", { name: "Lyrics — Owe You Praise" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Bridge").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    fireEvent.click(screen.getByRole("button", { name: "Use Lyrics" }));

    await waitFor(() => {
      expect(screen.getByLabelText("Lyrics:")).toHaveValue(
        "Verse 1\nLine one\nLine two\nBridge\nFinal line",
      );
    });
  });

  it("keeps successful Genius candidates when another local page hydration fails", async () => {
    const successfulCandidate = {
      source: "genius" as const,
      geniusId: 31,
      geniusUrl: "https://genius.com/successful-song-lyrics",
      trackName: "Successful Song",
      artistName: "Example Artist",
      plainLyrics: null,
      syncedLyrics: null,
    };
    const failedCandidate = {
      source: "genius" as const,
      geniusId: 32,
      geniusUrl: "https://genius.com/failed-song-lyrics",
      trackName: "Failed Song",
      artistName: "Example Artist",
      plainLyrics: null,
      syncedLyrics: null,
    };
    mockedResolveLrclibImport.mockResolvedValue({
      match: null,
      candidates: [successfulCandidate, failedCandidate],
    });
    let resolveSuccessfulHydration: (
      candidate: NormalizedLrclibTrack,
    ) => void = () => undefined;
    const successfulHydration = new Promise<NormalizedLrclibTrack>(
      (resolve) => {
        resolveSuccessfulHydration = resolve;
      },
    );
    mockedFetchGeniusLyricsLocally
      .mockReturnValueOnce(successfulHydration)
      .mockRejectedValueOnce(new Error("Genius page unavailable"));

    const store = createTestStore({
      createItem: {
        ...initialCreateItemState,
        name: "Example Song",
      },
    });

    renderCreateItem({ store });
    fireEvent.click(screen.getByRole("button", { name: "Find lyrics online" }));

    await waitFor(() => {
      expect(screen.getByText("Successful Song")).toBeInTheDocument();
    });
    expect(screen.getByText("Failed Song")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Use Lyrics" })).toHaveLength(2);
    expect(screen.getByText("Lyrics loading from Genius...")).toBeInTheDocument();
    expect(
      screen.getByText("Genius lyrics are unavailable for this result."),
    ).toBeInTheDocument();

    resolveSuccessfulHydration({
      ...successfulCandidate,
      plainLyrics: "Successful lyrics",
    });

    await waitFor(() => {
      expect(store.getState().createItem.lyricsImportCandidates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            geniusId: 31,
            plainLyrics: "Successful lyrics",
          }),
          expect.objectContaining({ geniusId: 32, plainLyrics: null }),
        ]),
      );
    });
  });

  it("keeps the draft after adding an existing item to the outline", () => {
    const store = createTestStore({
      createItem: {
        ...initialCreateItemState,
        name: "Amazing Grace",
        text: "Verse 1",
      },
      libraryEntries: [
        {
          _id: "existing-song",
          listId: "list-1",
          name: "Amazing Grace",
          type: "song",
        },
      ],
    });

    renderCreateItem({ store });

    fireEvent.click(screen.getByRole("button", { name: "Add to outline" }));

    expect(store.getState().createItem.name).toBe("Amazing Grace");
    expect(store.getState().createItem.text).toBe("Verse 1");
  });

  it("requires explicit separate creation when another song with the same name exists", async () => {
    mockedCreateNewSong.mockResolvedValue(
      createMockItem({
        name: "Amazing Grace",
        _id: "song-2",
        type: "song",
      }),
    );

    const store = createTestStore({
      createItem: {
        ...initialCreateItemState,
        name: "Amazing Grace",
        text: "Verse 1",
      },
      libraryEntries: [
        {
          _id: "existing-song",
          listId: "list-1",
          name: "Amazing Grace",
          type: "song",
        },
      ],
    });

    renderCreateItem({ store });

    const createButton = screen.getByRole("button", { name: "Create Song" });
    expect(createButton).toBeEnabled();

    fireEvent.click(createButton);

    // The requested duplicate safeguard now requires an explicit separate create.
    expect(mockedCreateNewSong).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Create separate song" }));

    await waitFor(() => {
      expect(mockedCreateNewSong).toHaveBeenCalled();
    });
  });

  it("shows an existing song without controller actions when an embedded caller has no attachment callback", () => {
    const store = createTestStore({
      createItem: {
        ...initialCreateItemState,
        name: "Amazing Grace",
      },
      allSongDocs: [
        createMockItem({
          _id: "existing-song",
          name: "Amazing Grace",
          type: "song",
        }),
      ],
    });

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter>
              <CreateItem variant="embedded" />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    expect(
      screen.getByText(/A song named “Amazing Grace” already exists\./),
    ).toBeInTheDocument();
    const draftBefore = store.getState().createItem;
    fireEvent.click(screen.getByRole("button", { name: "Create and attach" }));
    expect(screen.getByRole("region", { name: "Possible duplicate songs" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open Amazing Grace" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Attach Amazing Grace" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Return to editing" }));
    expect(store.getState().createItem).toEqual(draftBefore);
    expect(mockedCreateNewSong).not.toHaveBeenCalled();
  });

  it("waits for the shared item index before embedded song creation", () => {
    const store = createTestStore({
      createItem: {
        ...initialCreateItemState,
        name: "New Song",
      },
      isItemCacheInitialized: false,
    });

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter>
              <CreateItem variant="embedded" />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      "Song library is still connecting.",
    );
    expect(
      screen.getByRole("button", { name: /Create and attach/i }),
    ).toBeDisabled();
  });

  it("creates a custom document from the embedded form and returns it to the caller", async () => {
    const createdDocument = createMockItem({
      _id: "new-document",
      name: "Prayer Guide",
      type: "free",
    });
    mockedCreateNewFreeForm.mockResolvedValue(createdDocument);
    const onCreated = jest.fn();
    const store = createTestStore({
      createItem: {
        ...initialCreateItemState,
        type: "free",
        hasUserSelectedType: true,
      },
    });

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter>
              <CreateItem variant="embedded" embeddedType="free" onCreated={onCreated} />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    expect(screen.getByLabelText("Item Name:")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Item Name:"), {
      target: { value: "Prayer Guide" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create and attach" }));

    await waitFor(() => expect(mockedCreateNewFreeForm).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Prayer Guide",
        text: "",
        emptyItem: false,
      }),
    ));
    expect(onCreated).toHaveBeenCalledWith(createdDocument);
  });

  it("keeps custom-document creation pending and ignores duplicate activation", async () => {
    const createdDocument = createMockItem({
      _id: "new-document",
      name: "Prayer Guide",
      type: "free",
    });
    let resolveCreate!: (item: ItemState) => void;
    mockedCreateNewFreeForm.mockReturnValue(
      new Promise((resolve) => {
        resolveCreate = resolve;
      }),
    );
    const onCreated = jest.fn();
    const store = createTestStore({
      createItem: {
        ...initialCreateItemState,
        name: "Prayer Guide",
        type: "free",
        hasUserSelectedType: true,
      },
    });

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter>
              <CreateItem variant="embedded" embeddedType="free" onCreated={onCreated} />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    const createButton = screen.getByRole("button", { name: "Create and attach" });
    fireEvent.click(createButton);
    fireEvent.click(createButton);

    expect(mockedCreateNewFreeForm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog", { name: "Creating item" })).toHaveTextContent(
      "Saving your item. Keep WorshipSync open until this finishes.",
    );

    await act(async () => resolveCreate(createdDocument));
    expect(onCreated).toHaveBeenCalledWith(createdDocument);
  });

  it("allows retry after custom-document creation fails", async () => {
    const createdDocument = createMockItem({
      _id: "new-document",
      name: "Prayer Guide",
      type: "free",
    });
    mockedCreateNewFreeForm
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(createdDocument);
    const onCreated = jest.fn();
    const store = createTestStore({
      createItem: {
        ...initialCreateItemState,
        name: "Prayer Guide",
        type: "free",
        hasUserSelectedType: true,
      },
    });

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter>
              <CreateItem variant="embedded" embeddedType="free" onCreated={onCreated} />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Create and attach" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not create the custom document.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Create and attach" }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(createdDocument));
    expect(mockedCreateNewFreeForm).toHaveBeenCalledTimes(2);
  });

  it("keeps the draft when navigating to Bible and back without creating", async () => {
    const store = createTestStore();
    const view = renderCreateItem({ store });

    fireEvent.click(screen.getByLabelText("Bible:"));
    fireEvent.change(screen.getByLabelText("Item Name:"), {
      target: { value: "John Reading" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Create Bible" }));

    await waitFor(() => {
      expect(screen.getByTestId("bible-page")).toHaveTextContent("John Reading");
    });

    expect(store.getState().createItem.name).toBe("John Reading");
    expect(store.getState().createItem.type).toBe("bible");

    view.unmount();
    renderCreateItem({ store });

    expect(screen.getByLabelText("Item Name:")).toHaveValue("John Reading");
    expect(screen.getByLabelText("Bible:")).toBeChecked();
  });

  it("reviews and applies TXT without saving, then creates using the existing song action", async () => {
    const user = userEvent.setup();
    mockedCreateNewSong.mockResolvedValue(createMockItem({ name: "TXT Song" }));
    const { store } = renderCreateItem();
    const file = new File(["lyrics"], "import.txt", { type: "text/plain" });
    Object.defineProperty(file, "arrayBuffer", { value: async () => new TextEncoder().encode("Title: TXT Song\nArtist: Example\nVerse 1\nOriginal words!\nCCLI Song # 123\n© Example").buffer });
    await user.click(screen.getByRole("button", { name: "Import TXT" }));
    await user.upload(screen.getByLabelText("TXT song file"), file);
    expect(await screen.findByRole("region", { name: "Review TXT import" })).toBeInTheDocument();
    expect(store.getState().createItem.text).toBe("");
    expect(mockedCreateNewSong).not.toHaveBeenCalled();
    await user.click(screen.getByText("Formatted sections"));
    expect(await screen.findByText("Verse")).toBeInTheDocument();
    expect(screen.getByText("Original words!")).toBeInTheDocument();
    await user.clear(screen.getByLabelText("Imported song name:"));
    await user.type(screen.getByLabelText("Imported song name:"), "Reviewed Song");
    await user.click(screen.getByRole("button", { name: "Apply TXT to draft" }));
    await user.clear(screen.getByLabelText("Artist (optional):"));
    await user.type(screen.getByLabelText("Artist (optional):"), "Reviewed Artist");
    await user.type(screen.getByLabelText("Album (optional):"), "Reviewed Album");
    expect(store.getState().createItem).toMatchObject({ name: "Reviewed Song", songArtist: "Reviewed Artist", songAlbum: "Reviewed Album", text: "Verse 1\nOriginal words!", songMetadata: { ccliSongNumber: "123", copyright: "© Example" } });
    expect(mockedCreateNewSong).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Create Song" }));
    expect(mockedCreateNewSong).toHaveBeenCalledWith(expect.objectContaining({ name: "Reviewed Song", songMetadata: expect.objectContaining({ ccliSongNumber: "123", trackName: "Reviewed Song", artistName: "Reviewed Artist", albumName: "Reviewed Album" }) }));
  });

  it("leaves an existing draft intact on cancel and requires confirmation to replace it", async () => {
    const user = userEvent.setup();
    const store = createTestStore({ createItem: { ...initialCreateItemState, name: "My draft", text: "My words" } });
    renderCreateItem({ store });
    const file = new File(["Lyrics"], "new.txt", { type: "text/plain" });
    Object.defineProperty(file, "arrayBuffer", { value: async () => new TextEncoder().encode("New lyrics").buffer });
    await user.upload(screen.getByLabelText("TXT song file"), file);
    await user.click(await screen.findByRole("button", { name: "Apply TXT to draft" }));
    expect(store.getState().createItem.text).toBe("My words");
    await user.click(screen.getByRole("button", { name: "Cancel TXT import" }));
    expect(store.getState().createItem.text).toBe("My words");
    await user.upload(screen.getByLabelText("TXT song file"), file);
    await user.click(await screen.findByRole("button", { name: "Apply TXT to draft" }));
    await user.click(screen.getByRole("button", { name: "Replace current draft with TXT" }));
    expect(store.getState().createItem.text).toBe("New lyrics");
    expect(mockedCreateNewSong).not.toHaveBeenCalled();
  });

  it("detects a CCLI duplicate with a different title and allows opening or returning to editing", async () => {
    const user = userEvent.setup();
    const store = createTestStore({ createItem: { ...initialCreateItemState, name: "Another title", text: "Words", songMetadata: { source: "manual", trackName: "Another title", artistName: "", importedAt: "", ccliSongNumber: "123" } }, allSongDocs: [createMockItem({ _id: "existing", name: "Library title", songMetadata: { source: "manual", trackName: "Library title", artistName: "", importedAt: "", ccliSongNumber: "123" } })] });
    renderCreateItem({ store });
    await user.click(screen.getByRole("button", { name: "Create Song" }));
    expect(screen.getByRole("button", { name: "Open Library title" })).toBeInTheDocument();
    expect(mockedCreateNewSong).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Return to editing" }));
    expect(screen.queryByRole("region", { name: "Possible duplicate songs" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create Song" }));
    await user.click(screen.getByRole("button", { name: "Open Library title" }));
    expect(await screen.findByTestId("item-page")).toBeInTheDocument();
    expect(mockedCreateNewSong).not.toHaveBeenCalled();
  });

  it("discards a pending TXT read when the draft is reset", async () => {
    const user = userEvent.setup();
    const { store } = renderCreateItem();
    let finish!: (value: ArrayBuffer) => void;
    const file = new File(["Lyrics"], "old.txt", { type: "text/plain" });
    Object.defineProperty(file, "arrayBuffer", { value: () => new Promise<ArrayBuffer>(resolve => { finish = resolve; }) });
    await user.upload(screen.getByLabelText("TXT song file"), file);
    expect(screen.getByRole("button", { name: "Reading TXT..." })).toBeDisabled();
    act(() => { store.dispatch(createItemSlice.actions.resetCreateItem()); });
    await act(async () => finish(new TextEncoder().encode("Old lyrics").buffer));
    expect(screen.queryByRole("region", { name: "Review TXT import" })).not.toBeInTheDocument();
    expect(store.getState().createItem.text).toBe("");
  });

  it("cancels a pending TXT read and ignores its late result", async () => {
    const user = userEvent.setup();
    const { store } = renderCreateItem();
    let finish!: (value: ArrayBuffer) => void;
    const file = new File(["Lyrics"], "old.txt", { type: "text/plain" });
    Object.defineProperty(file, "arrayBuffer", { value: () => new Promise<ArrayBuffer>(resolve => { finish = resolve; }) });
    await user.upload(screen.getByLabelText("TXT song file"), file);
    await user.click(screen.getByRole("button", { name: "Cancel TXT import" }));
    await act(async () => finish(new TextEncoder().encode("Old lyrics").buffer));
    expect(screen.queryByRole("region", { name: "Review TXT import" })).not.toBeInTheDocument();
    expect(store.getState().createItem.text).toBe("");
  });

  it("keeps a newer draft intact when an older song creation finishes", async () => {
    const user = userEvent.setup();
    let finish!: (value: ItemState) => void;
    mockedCreateNewSong.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const store = createTestStore({ createItem: { ...initialCreateItemState, name: "Older song", text: "Words" } });
    renderCreateItem({ store });
    await user.click(screen.getByRole("button", { name: "Create Song" }));
    expect(screen.getByRole("dialog", { name: "Creating song" })).toHaveTextContent(
      "Saving your song. Keep WorshipSync open until this finishes.",
    );
    act(() => { store.dispatch(createItemSlice.actions.setCreateItem({ ...initialCreateItemState, name: "New draft" })); });
    await act(async () => finish(createMockItem({ name: "Older song" })));
    expect(store.getState().createItem.name).toBe("New draft");
    expect(store.getState().itemList.list).toHaveLength(0);
    expect(screen.queryByTestId("item-page")).not.toBeInTheDocument();
  });

  it("retries failed song creation with the same durable song identity", async () => {
    const user = userEvent.setup();
    mockedCreateNewSong
      .mockRejectedValueOnce(new Error("temporary write failure"))
      .mockResolvedValueOnce(createMockItem({ _id: "song-stable-retry-id", name: "Retry song" }));
    const store = createTestStore({ createItem: {
      ...initialCreateItemState,
      name: "Retry song",
      text: "Lyrics",
    } });
    renderCreateItem({ store });

    await user.click(screen.getByRole("button", { name: "Create Song" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not create the song. Check your connection and try again.");
    const firstSongId = mockedCreateNewSong.mock.calls[0][0].songId;
    expect(screen.queryByRole("dialog", { name: "Creating song" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Create Song" }));
    await waitFor(() => expect(mockedCreateNewSong).toHaveBeenCalledTimes(2));

    expect(mockedCreateNewSong.mock.calls[1][0].songId).toBe(firstSongId);
    expect(firstSongId).toMatch(/^song-/);
  });

  it("does not start song creation when the retry identity cannot be persisted", async () => {
    const user = userEvent.setup();
    const setItem = jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Storage unavailable", "QuotaExceededError");
    });
    try {
      const store = createTestStore({ createItem: {
        ...initialCreateItemState,
        name: "Protected retry",
        text: "Lyrics",
      } });
      renderCreateItem({ store });

      await user.click(screen.getByRole("button", { name: "Create Song" }));

      expect(await screen.findByText(
        "Could not safely save this song's retry information on this device. Keep the form open and try again.",
      )).toBeInTheDocument();
      expect(mockedCreateNewSong).not.toHaveBeenCalled();
      expect(store.getState().createItem.name).toBe("Protected retry");
    } finally {
      setItem.mockRestore();
    }
  });

  it("keeps a pending song write in its original database after a database switch", async () => {
    const user = userEvent.setup();
    let finish!: (value: { ok: boolean }) => void;
    const databaseA = {
      name: "church-a",
      get: jest.fn().mockRejectedValue(Object.assign(new Error("not found"), { status: 404 })),
      put: jest.fn(() => new Promise(resolve => { finish = resolve; })),
    };
    const databaseB = { name: "church-b", get: jest.fn(), put: jest.fn() };
    mockedCreateNewSong.mockImplementation(jest.requireActual("../../utils/itemUtil").createNewSong);
    const store = createTestStore({ createItem: { ...initialCreateItemState, name: "Song", text: "Words" } });
    const surface = (database: unknown) => <Provider store={store}>
      <ControllerInfoContext.Provider value={createMockControllerContext({ db: database as PouchDB.Database }) as any}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <MemoryRouter><CreateItem /></MemoryRouter>
        </GlobalInfoContext.Provider>
      </ControllerInfoContext.Provider>
    </Provider>;
    const { rerender } = render(surface(databaseA));
    await user.click(screen.getByRole("button", { name: "Create Song" }));
    await waitFor(() => expect(databaseA.put).toHaveBeenCalledTimes(1));
    rerender(surface(databaseB));
    await act(async () => finish({ ok: true }));
    expect(databaseB.get).not.toHaveBeenCalled();
    expect(databaseB.put).not.toHaveBeenCalled();
    expect(store.getState().createItem.name).toBe("Song");
    expect(store.getState().allDocs.allSongDocs).toHaveLength(0);
  });

  it("does not publish a song creation after its form unmounts", async () => {
    const user = userEvent.setup();
    let finish!: (value: ItemState) => void;
    mockedCreateNewSong.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const store = createTestStore({ createItem: { ...initialCreateItemState, name: "Song", text: "Words" } });
    const { unmount } = renderCreateItem({ store });
    await user.click(screen.getByRole("button", { name: "Create Song" }));
    unmount();
    await act(async () => finish(createMockItem({ name: "Song" })));
    expect(store.getState().createItem.name).toBe("Song");
    expect(store.getState().itemList.list).toHaveLength(0);
    expect(store.getState().allDocs.allSongDocs).toHaveLength(0);
  });

  it("shows remove-ad-libs toggle for songs without opening Advanced", () => {
    renderCreateItem();

    expect(
      screen.getByLabelText("Remove ad-libs in parentheses:"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Sends to:")).not.toBeInTheDocument();
  });

  it("keeps Sends to behind the Advanced toggle", () => {
    renderCreateItem();

    expect(screen.queryByText("Sends to:")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));

    expect(screen.getByText("Sends to:")).toBeInTheDocument();
  });

  it("strips parenthetical phrases from lyrics on create when the option is enabled", async () => {
    mockedCreateNewSong.mockResolvedValue(
      createMockItem({
        name: "Created Song",
        _id: "song-1",
        type: "song",
      })
    );

    const store = createTestStore({
      createItem: {
        ...initialCreateItemState,
        name: "Created Song",
        text: "Praises (Only You)",
      },
    });

    renderCreateItem({ store });

    fireEvent.click(screen.getByLabelText("Remove ad-libs in parentheses:"));
    fireEvent.click(screen.getByRole("button", { name: "Create Song" }));

    await waitFor(() => {
      expect(mockedCreateNewSong).toHaveBeenCalled();
    });

    const formattedLyrics = mockedCreateNewSong.mock.calls[0][0].formattedLyrics;
    expect(formattedLyrics.some((lyric) => lyric.words.includes("("))).toBe(
      false,
    );
    expect(formattedLyrics[0].words).toBe("Praises");
  });
});
