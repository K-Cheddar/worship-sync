import { configureStore } from "@reduxjs/toolkit";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { BrowserRouter, MemoryRouter, useLocation } from "react-router-dom";
import ServicePlanLibraryPicker from "./ServicePlanLibraryPicker";
import { createNewSong } from "../../utils/itemUtil";
import {
  createMockControllerContext,
  createMockGlobalContext,
} from "../../test/mocks";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { GlobalInfoContext } from "../../context/globalInfo";
import {
  createItemSlice,
  initialCreateItemState,
} from "../../store/createItemSlice";
import { itemLibraryUiSlice } from "../../store/itemLibraryUiSlice";
import { allDocsSlice } from "../../store/allDocsSlice";
import { itemListSlice } from "../../store/itemListSlice";
import { itemSlice } from "../../store/itemSlice";
import { preferencesSlice } from "../../store/preferencesSlice";
import {
  getCreateItemDraftStorageKey,
  resolveCreateItemDraftOwner,
} from "../../utils/createItemDraftPersistence";

jest.mock("../../utils/itemUtil", () => {
  const actual = jest.requireActual("../../utils/itemUtil");
  return {
    ...actual,
    createNewSong: jest.fn(),
  };
});

jest.mock("../../api/lrclib", () => ({
  resolveLrclibImport: jest.fn(),
  searchLrclibTracks: jest.fn().mockResolvedValue([]),
}));

const mockCreateNewSong = jest.mocked(createNewSong);

const songDocs = [
  {
    _id: "song-1",
    name: "Living Hope",
    type: "song" as const,
    arrangements: [
      {
        name: "Default",
        formattedLyrics: [
          { name: "Verse 1", words: "How great the chasm that lay between us" },
        ],
      },
    ],
  },
  {
    _id: "song-2",
    name: "Great Are You Lord",
    type: "song" as const,
    arrangements: [
      {
        name: "Default",
        formattedLyrics: [
          { name: "Verse 1", words: "You give life, You are love" },
        ],
      },
    ],
  },
];

const createUndoableState = () => ({
  past: [],
  present: {
    preferences: preferencesSlice.getInitialState(),
  },
  future: [],
});

const createPickerStore = ({
  allSongDocs = songDocs,
  isItemCacheLoading = false,
}: {
  allSongDocs?: typeof songDocs;
  isItemCacheLoading?: boolean;
} = {}) => {
  const undoableState = createUndoableState();

  return configureStore({
    reducer: {
      createItem: createItemSlice.reducer,
      itemLibraryUi: itemLibraryUiSlice.reducer,
      allDocs: allDocsSlice.reducer,
      itemList: itemListSlice.reducer,
      item: itemSlice.reducer,
      undoable: (state = undoableState) => state,
    } as never,
    preloadedState: {
      createItem: initialCreateItemState,
      itemLibraryUi: itemLibraryUiSlice.getInitialState(),
      allDocs: {
        ...allDocsSlice.getInitialState(),
        allSongDocs,
        isInitialized: !isItemCacheLoading,
      },
      itemList: itemListSlice.getInitialState(),
      item: itemSlice.getInitialState(),
      undoable: undoableState,
    } as never,
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({
        serializableCheck: false,
        immutableCheck: false,
      }),
  });
};

const songTitleMatcher = (name: string) => (_: string, element: Element | null) => {
  if (!element) return false;
  const isTitle = element.tagName.toLowerCase() === "p" || (
    element.tagName.toLowerCase() === "span" &&
    element.classList.contains("block") &&
    element.classList.contains("text-base")
  );
  if (!isTitle) return false;
  const compact = (value: string) => value.replace(/\s+/g, "");
  return compact(element.textContent || "") === compact(name);
};

const attachSongNamed = async (
  user: ReturnType<typeof userEvent.setup>,
  songName: string,
) => {
  await screen.findByText(songTitleMatcher(songName));
  const row = screen
    .getAllByRole("listitem")
    .find((item) => within(item).queryByText(songTitleMatcher(songName)));
  expect(row).toBeTruthy();
  let attachButton!: HTMLElement;
  await waitFor(() => {
    attachButton = within(row as HTMLElement).getByRole("button", { name: /^Attach$/i });
    expect(attachButton).toBeEnabled();
  });
  await user.click(attachButton);
};

const LocationProbe = () => <div data-testid="current-route">{useLocation().pathname}</div>;

const renderPicker = (
  store = createPickerStore(),
  props: {
    initialQuery?: string;
    initialLyrics?: string;
    startInCreate?: boolean;
    onSelectSong?: jest.Mock;
    onClose?: jest.Mock;
    controllerContext?: ReturnType<typeof createMockControllerContext>;
    globalContext?: ReturnType<typeof createMockGlobalContext>;
  } = {},
) => {
  const {
    onSelectSong = jest.fn(),
    onClose = jest.fn(),
    controllerContext = createMockControllerContext(),
    globalContext = createMockGlobalContext(),
    ...pickerProps
  } = props;
  const view = render(
    <Provider store={store}>
      <MemoryRouter initialEntries={["/services/plan-123"]}>
        <LocationProbe />
        <ControllerInfoContext.Provider value={controllerContext as never}>
          <GlobalInfoContext.Provider value={globalContext as never}>
            <ServicePlanLibraryPicker
              isOpen
              onClose={onClose}
              onSelectSong={onSelectSong}
              {...pickerProps}
            />
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </MemoryRouter>
    </Provider>,
  );
  return { onSelectSong, onClose, store, ...view };
};

describe("ServicePlanLibraryPicker", () => {
  let getBoundingClientRectSpy: jest.SpyInstance;

  beforeEach(() => {
    localStorage.clear();
    jest.clearAllMocks();
    mockCreateNewSong.mockResolvedValue({
      _id: "song-new",
      name: "Brand New Song",
      type: "song",
      background: "",
    } as never);
    getBoundingClientRectSpy = jest
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        return {
          width: 800,
          height: 600,
          top: 0,
          left: 0,
          bottom: 600,
          right: 800,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        };
      });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      value: 600,
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      value: 600,
    });
  });

  afterEach(() => {
    getBoundingClientRectSpy.mockRestore();
  });

  it("attaches an existing library song as a reference via FilteredItems", async () => {
    const user = userEvent.setup();
    const { onSelectSong } = renderPicker();
    await waitFor(() => {
      expect(screen.getByText(songTitleMatcher("Living Hope"))).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "Select items" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Select all results" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Sort results by" })).not.toBeInTheDocument();
    await attachSongNamed(user, "Living Hope");

    expect(onSelectSong).toHaveBeenCalledWith({
      kind: "library",
      songId: "song-1",
      songName: "Living Hope",
    });
  });

  it("keeps existing-song attachment available while hiding song creation from view-only users", async () => {
    const user = userEvent.setup();
    const { onSelectSong } = renderPicker(createPickerStore(), {
      globalContext: createMockGlobalContext({ access: "view" }),
    });

    await waitFor(() => {
      expect(screen.getByText(songTitleMatcher("Living Hope"))).toBeInTheDocument();
    });
    expect(screen.getByText("You can attach existing songs here. Your access does not allow song creation or editing.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Create a new song/i })).not.toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Search:" }), "Living");
    await waitFor(() => expect(screen.getByRole("button", { name: /Search online by song title/i })).toBeEnabled());
    expect(screen.getByRole("button", { name: /Search online by song title/i })).toBeInTheDocument();

    await attachSongNamed(user, "Living Hope");
    expect(onSelectSong).toHaveBeenCalledWith({
      kind: "library",
      songId: "song-1",
      songName: "Living Hope",
    });
  });

  it("shows songs from allSongDocs before the cache loading flag settles (Teams session)", async () => {
    renderPicker(
      createPickerStore({ isItemCacheLoading: true }),
    );

    await waitFor(() => {
      expect(screen.getByText(songTitleMatcher("Living Hope"))).toBeInTheDocument();
    });
    expect(screen.queryByText(/Songs are loading/i)).not.toBeInTheDocument();
  });

  it("keeps existing document-backed songs when a newly created song arrives incrementally", async () => {
    const store = createPickerStore();
    store.dispatch(
      allDocsSlice.actions.applyItemDocumentChange({ id: "song-new", doc: {
        _id: "song-new",
        name: "Brand New Song",
        type: "song",
      } as never }),
    );

    renderPicker(store);

    expect(await screen.findByText(songTitleMatcher("Living Hope"))).toBeInTheDocument();
    expect(screen.getByText(songTitleMatcher("Great Are You Lord"))).toBeInTheDocument();
    expect(screen.getByText(songTitleMatcher("Brand New Song"))).toBeInTheDocument();
  });

  it("shows create chrome under search and hides outline delete", async () => {
    renderPicker();

    await waitFor(() => {
      expect(screen.getByText(songTitleMatcher("Living Hope"))).toBeInTheDocument();
    });
    expect(screen.getAllByRole("button", { name: /View song details/i }).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /Add to outline/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Search online by song title/i })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /Create a new song/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Create a new song/i })).toBeInTheDocument();
  });

  it("filters the library by search", async () => {
    const user = userEvent.setup();
    renderPicker();

    await waitFor(() => {
      expect(screen.getByText(songTitleMatcher("Living Hope"))).toBeInTheDocument();
    });

    await user.type(screen.getByRole("textbox", { name: "Search:" }), "Are You Lord");

    await waitFor(() => {
      expect(screen.queryByText(songTitleMatcher("Living Hope"))).not.toBeInTheDocument();
    });
    expect(screen.getByText(songTitleMatcher("Great Are You Lord"))).toBeInTheDocument();
  });

  it("replaces the search UI with the Controller create song form", async () => {
    const user = userEvent.setup();
    renderPicker();

    await waitFor(() => {
      expect(screen.getByText(songTitleMatcher("Living Hope"))).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /Create a new song/i }));

    expect(screen.getByRole("heading", { name: /Create song/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/Song name/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Import TXT file/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Lyrics/i)).toBeInTheDocument();
    expect(screen.queryByText(songTitleMatcher("Living Hope"))).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Back to song search/i }),
    ).toBeInTheDocument();
  });

  it("opens on the create form with a pending title and lyrics seeded", async () => {
    renderPicker(createPickerStore(), {
      startInCreate: true,
      initialQuery: "Appeal Song",
      initialLyrics: "Come as you are",
    });

    expect(
      await screen.findByRole("heading", { name: /Create song/i }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Song name/i)).toHaveValue("Appeal Song");
    expect(screen.getByLabelText(/^Lyrics/i)).toHaveValue("Come as you are");
    expect(screen.queryByText(songTitleMatcher("Living Hope"))).not.toBeInTheDocument();
  });

  it("preserves typed lyrics when opening props and physical database readiness change", async () => {
    const user = userEvent.setup();
    const store = createPickerStore();
    const globalContext = createMockGlobalContext({ database: "northside_042" });
    const pickerTree = (initialQuery: string, initialLyrics: string, db?: { name: string }) => (
      <Provider store={store}>
        <MemoryRouter initialEntries={["/services/plan-123"]}>
          <LocationProbe />
          <ControllerInfoContext.Provider value={createMockControllerContext({ db: db as never }) as never}>
            <GlobalInfoContext.Provider value={globalContext as never}>
              <ServicePlanLibraryPicker
                isOpen
                onClose={jest.fn()}
                onSelectSong={jest.fn()}
                startInCreate
                initialQuery={initialQuery}
                initialLyrics={initialLyrics}
              />
            </GlobalInfoContext.Provider>
          </ControllerInfoContext.Provider>
        </MemoryRouter>
      </Provider>
    );
    const view = render(pickerTree("New song", "Seed lyrics"));
    const lyrics = screen.getByLabelText(/^Lyrics/i);
    await user.clear(lyrics);
    await user.type(lyrics, "Typed lyrics to preserve");

    view.rerender(pickerTree(
      "Changed prop",
      "Changed seed",
      { name: "worship-sync-northside_042" },
    ));

    expect(screen.getByLabelText(/Song name/i)).toHaveValue("New song");
    expect(screen.getByLabelText(/^Lyrics/i)).toHaveValue("Typed lyrics to preserve");
    expect(store.getState().createItem.text).toBe("Typed lyrics to preserve");
  });

  it("keeps the picker open while an attachment is pending and reports failure", async () => {
    const user = userEvent.setup();
    let finishAttach!: (value?: void) => void;
    const onSelectSong = jest.fn(() => new Promise<void>((resolve) => { finishAttach = resolve; }));
    const onClose = jest.fn();
    const view = renderPicker(createPickerStore(), { onSelectSong, onClose });

    await attachSongNamed(user, "Living Hope");
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Close modal" })).toBeDisabled();

    await act(async () => finishAttach());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    view.unmount();

    const rejectedSelect = jest.fn().mockRejectedValue(new Error("plan save failed"));
    const utils = renderPicker(createPickerStore(), { onSelectSong: rejectedSelect });
    await attachSongNamed(user, "Living Hope");
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not attach this song. Try again.");
    expect(screen.getByText(songTitleMatcher("Living Hope"))).toBeInTheDocument();
    utils.unmount();
  });

  it("protects a current draft when browser back tries to close the picker", async () => {
    const user = userEvent.setup();
    window.history.replaceState({ idx: 0 }, "", "/services");
    window.history.pushState({ idx: 1 }, "", "/services/plan-123");
    const globalContext = createMockGlobalContext({
      churchId: "northside-church",
      userId: "operator-42",
      database: "northside_042",
    });
    const owner = resolveCreateItemDraftOwner({
      churchId: globalContext.churchId,
      userId: globalContext.userId,
      databaseKey: globalContext.database,
      context: "service-plan-song:/services/plan-123",
    });
    const store = createPickerStore();
    store.dispatch(createItemSlice.actions.setCreateItem({
      ...initialCreateItemState,
      name: "Unfinished song",
      text: "Lyrics to keep",
      draftOwnerKey: getCreateItemDraftStorageKey(owner),
    }));
    const onClose = jest.fn();
    render(
      <Provider store={store}>
        <BrowserRouter>
          <LocationProbe />
          <ControllerInfoContext.Provider value={createMockControllerContext() as never}>
            <GlobalInfoContext.Provider value={globalContext as never}>
              <ServicePlanLibraryPicker isOpen onClose={onClose} onSelectSong={jest.fn()} />
            </GlobalInfoContext.Provider>
          </ControllerInfoContext.Provider>
        </BrowserRouter>
      </Provider>,
    );

    await act(async () => window.history.back());
    expect(await screen.findByRole("dialog", { name: "Unfinished song draft" })).toBeInTheDocument();
    expect(screen.getByTestId("current-route")).toHaveTextContent("/services/plan-123");
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId("current-route")).toHaveTextContent("/services/plan-123");
    window.history.replaceState(null, "", "/");
  });

  it("creates a new library song through CreateItem and attaches it", async () => {
    const user = userEvent.setup();
    const { onSelectSong } = renderPicker();

    await user.click(screen.getByRole("button", { name: /Create a new song/i }));
    await user.type(screen.getByLabelText(/Song name/i), "Brand New Song");
    await user.click(screen.getByRole("button", { name: /Create and attach/i }));

    await waitFor(() => expect(mockCreateNewSong).toHaveBeenCalled());
    expect(mockCreateNewSong.mock.calls[0][0]).toMatchObject({
      name: "Brand New Song",
    });
    expect(onSelectSong).toHaveBeenCalledWith({
      kind: "library",
      songId: "song-new",
      songName: "Brand New Song",
    });
  });

  it("imports TXT in the embedded form and waits for Create and attach", async () => {
    const user = userEvent.setup();
    const { onSelectSong } = renderPicker();
    await user.click(screen.getByRole("button", { name: /Create a new song/i }));
    const file = new File(["Lyrics"], "new.txt", { type: "text/plain" });
    Object.defineProperty(file, "arrayBuffer", { value: async () => new TextEncoder().encode("Title: Brand New Song\nVerse 1\nWords to sing\nCCLI Song # 789\n© Example").buffer });
    await user.click(screen.getByRole("button", { name: "Import TXT file" }));
    await user.upload(screen.getByLabelText("TXT song file"), file);
    await user.click(await screen.findByRole("button", { name: "Apply TXT to draft" }));
    expect(mockCreateNewSong).not.toHaveBeenCalled();
    expect(onSelectSong).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /Create and attach/i }));
    await waitFor(() => expect(onSelectSong).toHaveBeenCalledWith({ kind: "library", songId: "song-new", songName: "Brand New Song" }));
    expect(mockCreateNewSong).toHaveBeenCalledWith(expect.objectContaining({ songMetadata: expect.objectContaining({ ccliSongNumber: "789" }) }));
  });

  it.each(["title", "CCLI"])("attaches a %s duplicate from the embedded TXT form without leaving the plan", async (matchBy) => {
    const user = userEvent.setup();
    const documents = songDocs.map((song, index) => index === 0 ? {
      ...song, songMetadata: { source: "manual" as const, trackName: song.name, artistName: "Library artist", importedAt: "", ccliSongNumber: "456", key: "F" },
    } : song);
    const store = createPickerStore({ allSongDocs: documents });
    const { onSelectSong, onClose } = renderPicker(store);
    await user.click(screen.getByRole("button", { name: /Create a new song/i }));
    const importedTitle = matchBy === "title" ? "Living Hope" : "Different imported title";
    const file = new File(["Lyrics"], "duplicate.txt", { type: "text/plain" });
    Object.defineProperty(file, "arrayBuffer", { value: async () => new TextEncoder().encode(`Title: ${importedTitle}\nArtist: Imported artist\nVerse 1\nImported words\nAuthors: Imported writer\nCCLI Song # ${matchBy === "CCLI" ? "456" : "789"}\n© Imported copyright`).buffer });
    await user.upload(screen.getByLabelText("TXT song file"), file);
    await user.click(await screen.findByRole("button", { name: "Apply TXT to draft" }));
    const draftBefore = store.getState().createItem;
    const docsBefore = JSON.parse(JSON.stringify(store.getState().allDocs.allSongDocs));
    const indexBefore = store.getState().allDocs.allSongDocs;
    await user.click(screen.getByRole("button", { name: "Create and attach" }));
    await user.click(screen.getByRole("button", { name: "Return to editing" }));
    expect(store.getState().createItem).toEqual(draftBefore);
    expect(onSelectSong).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Create and attach" }));
    await user.click(screen.getByRole("button", { name: "Attach existing song Living Hope" }));
    expect(screen.getByTestId("current-route")).toHaveTextContent("/services/plan-123");
    expect(onSelectSong).toHaveBeenCalledTimes(1);
    expect(onSelectSong).toHaveBeenCalledWith({ kind: "library", songId: "song-1", songName: "Living Hope", key: "F" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockCreateNewSong).not.toHaveBeenCalled();
    expect(store.getState().allDocs.allSongDocs).toEqual(docsBefore);
    expect(store.getState().allDocs.allSongDocs).toEqual(indexBefore);
    expect(store.getState().itemList.list).toHaveLength(0);
  });

  it("waits for the song library before allowing a new song to be attached", async () => {
    const user = userEvent.setup();
    const controllerContext = {
      ...createMockControllerContext(),
      db: undefined,
    } as unknown as ReturnType<typeof createMockControllerContext>;
    renderPicker(createPickerStore(), {
      controllerContext,
    });

    await user.click(screen.getByRole("button", { name: /Create a new song/i }));
    await user.type(screen.getByLabelText(/Song name/i), "Brand New Song");

    expect(screen.getByRole("status")).toHaveTextContent(
      "Song library is still connecting.",
    );
    expect(screen.getByRole("button", { name: /Create and attach/i })).toBeDisabled();
  });
  it("uses shared typo and lyric ranking in the real attach modal", async () => {
    const user = userEvent.setup();
    const docs = [
      { ...songDocs[0], name: "Amazing Grace", arrangements: [{ name: "Default", formattedLyrics: [{ name: "Verse 1", words: "how sweet the sound" }] }] },
      { ...songDocs[1], name: "Sound of Praise", arrangements: [] },
    ];
    const { onSelectSong } = renderPicker(createPickerStore({ allSongDocs: docs }), { initialQuery: "how sweet the sound" });
    const results = await screen.findByTestId("filtered-items-results");
    await waitFor(() => expect(results).toHaveAttribute("data-search-query", "how sweet the sound"));
    expect(within(results).getAllByRole("listitem").map((row) => row.getAttribute("data-item-id"))).toEqual(["song-1", "song-2"]);
    const input = screen.getByLabelText(/^Search:/);
    await user.clear(input);
    await user.type(input, "amzing grace");
    await waitFor(() => expect(results).toHaveAttribute("data-search-query", "amzing grace"));
    await attachSongNamed(user, "Amazing Grace");
    expect(onSelectSong).toHaveBeenCalledWith(expect.objectContaining({ songId: "song-1", songName: "Amazing Grace" }));
  });

});
