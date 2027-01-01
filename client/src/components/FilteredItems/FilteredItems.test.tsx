import React from "react";
import { configureStore } from "@reduxjs/toolkit";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";

import FilteredItems from "./FilteredItems";
import { createItemSlice, initialCreateItemState } from "../../store/createItemSlice";
import { createMockControllerContext, createMockGlobalContext } from "../../test/mocks";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { GlobalInfoContext } from "../../context/globalInfo";
import { TransferProvider } from "../../context/transferContext";
import { searchLrclibTracks } from "../../api/lrclib";
import { deleteSongAudioWithRetry } from "../../api/auth";
import { PresentationControllerModeProvider } from "../../context/presentationControllerMode";
import type { LibraryFilter } from "../../store/itemLibraryUiSlice";

jest.mock("../../api/lrclib", () => ({
  searchLrclibTracks: jest.fn(),
}));
jest.mock("../../api/auth", () => ({
  deleteSongAudioWithRetry: jest.fn(),
  getSongAudioUrl: jest.fn(),
  uploadSongAudio: jest.fn(),
}));
jest.mock("../../hooks/useCachedMediaUrl", () => ({
  useCachedMediaUrl: (url?: string) => url,
  useResolvedCachedMediaUrl: (url?: string) => url,
}));

const mockedSearchLrclibTracks = searchLrclibTracks as jest.MockedFunction<
  typeof searchLrclibTracks
>;
const mockedDeleteSongAudio = deleteSongAudioWithRetry as jest.MockedFunction<
  typeof deleteSongAudioWithRetry
>;

const renderStandaloneSongList = ({
  songs = [],
  documents = songs,
  query = "",
  access = "full",
  isLoading = false,
  setSearchValue = jest.fn(),
  onSongDetailsVisibilityChange,
  onAddSongToServicePlan,
  usageContext = "standalone-song-library",
}: {
  songs?: any[];
  documents?: any[];
  query?: string;
  access?: string;
  isLoading?: boolean;
  setSearchValue?: (value: string) => void;
  onSongDetailsVisibilityChange?: (isOpen: boolean) => void;
  onAddSongToServicePlan?: (song: any) => void;
  usageContext?: "standalone-song-library" | "controller-item-library";
} = {}) => render(
  <Provider store={createTestStore()}>
    <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
      <GlobalInfoContext.Provider value={createMockGlobalContext({ access }) as any}>
        <MemoryRouter initialEntries={["/song-library"]}>
          <FilteredItems
            list={songs}
            type="all"
            heading="Songs"
            label="song"
            isLoading={isLoading}
            allDocs={documents}
            searchValue={query}
            setSearchValue={setSearchValue}
            usageContext={usageContext}
            libraryFilter="song"
            onSongDetailsVisibilityChange={onSongDetailsVisibilityChange}
            onAddSongToServicePlan={onAddSongToServicePlan}
          />
        </MemoryRouter>
      </GlobalInfoContext.Provider>
    </ControllerInfoContext.Provider>
  </Provider>,
);

const CreateRouteProbe = () => {
  const location = useLocation();
  return <div data-testid="route-path">{location.pathname}</div>;
};

const createTestStore = () =>
  configureStore({
    reducer: {
      createItem: createItemSlice.reducer,
      allDocs: (state = { session: 1 }) => state,
      undoable: (state = { present: { itemList: { outlineOwnerKey: "owner-1", loadedOutlineId: "outline-1" } } }) => state,
      timers: (state = { timers: [], shouldUpdateTimers: false }) => state,
    },
    preloadedState: {
      createItem: initialCreateItemState,
    },
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({
        serializableCheck: false,
        immutableCheck: false,
      }),
  });

describe("FilteredItems", () => {
  beforeEach(() => {
    Object.defineProperty(window.navigator, "onLine", { configurable: true, value: true });
  });

  let getBoundingClientRectSpy: jest.SpyInstance;

  beforeEach(() => {
    mockedSearchLrclibTracks.mockReset();
    mockedDeleteSongAudio.mockReset();
    mockedDeleteSongAudio.mockResolvedValue({ success: true });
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
    window.localStorage.removeItem("worshipsync_presentation_controller_mode");
    Object.defineProperty(window.navigator, "onLine", { configurable: true, value: true });
  });

  it("shows loading, genuinely empty, and no-match states without a blank result area", async () => {
    const { unmount } = renderStandaloneSongList({ isLoading: true });
    expect(screen.getByRole("status")).toHaveTextContent("Loading saved songs");
    expect(screen.queryByText("No songs in your library yet.")).not.toBeInTheDocument();
    unmount();

    renderStandaloneSongList();
    expect(screen.getByText("No songs in your library yet.")).toBeInTheDocument();
    expect(screen.getByText("Create or import your first song.")).toBeInTheDocument();
  });

  it("reports the actual song details drawer visibility and returns to closed state", async () => {
    const callback = jest.fn();
    const song = { _id: "details-song", name: "Amazing Grace", type: "song", listId: "details-song" } as any;
    renderStandaloneSongList({ songs: [song], documents: [song], onSongDetailsVisibilityChange: callback });

    await userEvent.setup().click(await screen.findByRole("button", { name: "View song details for Amazing Grace" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await waitFor(() => expect(callback).toHaveBeenLastCalledWith(true));

    fireEvent.click(screen.getByRole("button", { name: "Close drawer" }));
    await waitFor(() => expect(callback).toHaveBeenLastCalledWith(false));
  });

  it("opens wide controller song details from the title and exposes View details as the only overflow action", async () => {
    const previousClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      value: 1200,
    });
    const song = { _id: "wide-song", name: "Wide controller song", type: "song", listId: "wide-song" } as any;
    try {
      renderStandaloneSongList({
        songs: [song],
        documents: [song],
        access: "view",
        usageContext: "controller-item-library",
      });

      const title = await screen.findByRole("button", {
        name: "View song details for Wide controller song",
      });
      expect(within(screen.getByRole("listitem")).getAllByRole("button", {
        name: "View song details for Wide controller song",
      })).toHaveLength(1);
      await userEvent.setup().click(title);
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Edit lyrics" })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Close drawer" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

      await userEvent.setup().click(screen.getByRole("button", { name: "Actions for Wide controller song" }));
      expect(screen.getByRole("menuitem", { name: "View details" })).toBeInTheDocument();
      expect(screen.queryByRole("menuitem", { name: "Edit song" })).not.toBeInTheDocument();
      await userEvent.setup().click(screen.getByRole("menuitem", { name: "View details" }));
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
    } finally {
      if (previousClientWidth) {
        Object.defineProperty(HTMLElement.prototype, "clientWidth", previousClientWidth);
      } else {
        delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
      }
    }
  });

  it("keeps service-plan attachment separate from song editing and row detail opening", async () => {
    const user = userEvent.setup();
    const song = {
      _id: "plan-song",
      name: "Plan Song",
      type: "song",
      listId: "plan-song",
      arrangements: [],
      slides: [],
    } as any;
    const addToPlan = jest.fn();
    renderStandaloneSongList({
      songs: [song],
      documents: [song],
      access: "view",
      onAddSongToServicePlan: addToPlan,
    });

    await user.click(screen.getByRole("button", { name: "Actions for Plan Song" }));
    await user.click(screen.getByRole("menuitem", { name: "Add to service plan" }));

    expect(addToPlan).toHaveBeenCalledWith(song);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "View song details for Plan Song" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "View song details for Plan Song" }));
    expect(await screen.findByRole("button", { name: "Add to service plan" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit lyrics" })).not.toBeInTheDocument();
  });

  it("explains no matches and lets the user clear their search", async () => {
    const song = { _id: "local-song", name: "Amazing Grace", type: "song", listId: "local-song" } as any;
    renderStandaloneSongList({ songs: [song], documents: [song], query: "unmatched phrase" });

    expect(await screen.findByText("No songs match your search.")).toBeInTheDocument();
    expect(screen.getByText("Try another title, artist, or lyric.")).toBeInTheDocument();
    const clearActions = screen.getAllByRole("button", { name: "Clear search" });
    fireEvent.click(clearActions[clearActions.length - 1]);
  });

  it("keeps online lyrics search available offline while explaining that saved songs remain searchable", async () => {
    Object.defineProperty(window.navigator, "onLine", { configurable: true, value: false });
    const song = { _id: "offline-song", name: "Amazing Grace", type: "song", listId: "offline-song" } as any;
    renderStandaloneSongList({ songs: [song], documents: [song], query: "Amazing Grace", access: "view" });

    await userEvent.setup().click(await screen.findByRole("button", { name: "Search online by song title" }));

    expect(await screen.findByText(/You're offline/)).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "View song details for Amazing Grace" })).toBeInTheDocument();
    expect(screen.getByText("Read-only access. You can browse song details; editing is unavailable.")).toBeInTheDocument();
    expect(mockedSearchLrclibTracks).not.toHaveBeenCalled();
  });

  it("shows online search first above a 1,426-song local result set", async () => {
    let finish!: (results: Awaited<ReturnType<typeof searchLrclibTracks>>) => void;
    mockedSearchLrclibTracks.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const songs = Array.from({ length: 1426 }, (_, index) => ({
      _id: `church-song-${index + 1}`,
      name: `Amazing Grace ${index + 1}`,
      type: "song",
      listId: `church-song-${index + 1}`,
    })) as any[];
    const candidate = {
      source: "lrclib",
      lrclibId: 71,
      trackName: "Amazing Grace",
      artistName: "Online Artist",
      plainLyrics: "Online lyrics",
      syncedLyrics: null,
    } as const;
    renderStandaloneSongList({ songs, documents: songs, query: "Amazing Grace" });

    await userEvent.setup().click(await screen.findByRole("button", { name: "Search online by song title" }));

    const resultRows = within(screen.getByTestId("filtered-items-results")).getAllByRole("listitem");
    expect(resultRows[0]).toHaveTextContent("Searching online by song title");
    expect(resultRows[1]).toHaveTextContent("Amazing Grace 1");

    await act(async () => finish([candidate]));
    expect(await screen.findByText("Online song matches")).toBeInTheDocument();
    const completedRows = within(screen.getByTestId("filtered-items-results")).getAllByRole("listitem");
    expect(completedRows[0]).toHaveTextContent("Online song matches");
    expect(completedRows[1]).toHaveTextContent("Online Artist");
    expect(completedRows[2]).toHaveTextContent("Amazing Grace 1");
  });

  it("shows empty online feedback above local results", async () => {
    const user = userEvent.setup();
    mockedSearchLrclibTracks.mockResolvedValueOnce([]);
    const song = { _id: "church-song", name: "Amazing Grace", type: "song", listId: "church-song" } as any;
    renderStandaloneSongList({ songs: [song], documents: [song], query: "Amazing Grace" });

    await user.click(await screen.findByRole("button", { name: "Search online by song title" }));
    expect(await screen.findByText("No online song matches found.")).toBeInTheDocument();
    const rows = within(screen.getByTestId("filtered-items-results")).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Online song matches");
    expect(rows[1]).toHaveTextContent("No online song matches found.");
    expect(rows[2]).toHaveTextContent("Amazing Grace");
  });

  it("reuses cached online matches above the local results", async () => {
    const user = userEvent.setup();
    mockedSearchLrclibTracks.mockResolvedValueOnce([{
      source: "lrclib",
      lrclibId: 72,
      trackName: "Amazing Grace",
      artistName: "Online Artist",
      plainLyrics: "Online lyrics",
      syncedLyrics: null,
    }]);
    const song = { _id: "church-song", name: "Amazing Grace", type: "song", listId: "church-song" } as any;
    renderStandaloneSongList({ songs: [song], documents: [song], query: "Amazing Grace" });

    await user.click(await screen.findByRole("button", { name: "Search online by song title" }));
    expect(await screen.findByText("Online Artist")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Search online by song title" }));
    expect(await screen.findByText("Online Artist")).toBeInTheDocument();
    const rows = within(screen.getByTestId("filtered-items-results")).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Online song matches");
    expect(rows[1]).toHaveTextContent("Amazing Grace");
    expect(mockedSearchLrclibTracks).toHaveBeenCalledTimes(1);
  });

  it("keeps online results readable without offering import to read-only users", async () => {
    mockedSearchLrclibTracks.mockResolvedValue([{
      source: "lrclib",
      lrclibId: 72,
      trackName: "Amazing Grace",
      artistName: "Online Artist",
      plainLyrics: "Amazing grace, how sweet the sound",
      syncedLyrics: null,
    }]);
    renderStandaloneSongList({ query: "Amazing Grace", access: "view" });

    await userEvent.setup().click(await screen.findByRole("button", { name: "Search online by song title" }));

    expect(await screen.findByText("Online Artist")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "View lyrics" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create song" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "New song" })).not.toBeInTheDocument();
  });

  it("preserves the current title when an online search fails and retries", async () => {
    const user = userEvent.setup();
    mockedSearchLrclibTracks
      .mockRejectedValueOnce(new Error("temporarily unavailable"))
      .mockResolvedValueOnce([{
        source: "lrclib",
        lrclibId: 73,
        trackName: "Amazing Grace",
        artistName: "Online Artist",
        plainLyrics: "Online lyrics",
        syncedLyrics: null,
      }]);
    renderStandaloneSongList({ query: "Amazing Grace" });

    await user.click(await screen.findByRole("button", { name: "Search online by song title" }));
    expect(await screen.findByText(/Online search is unavailable right now/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Search songs:" })).toHaveValue("Amazing Grace");
    await user.click(screen.getByRole("button", { name: "Retry online search" }));

    expect(await screen.findByText("Online Artist")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Search songs:" })).toHaveValue("Amazing Grace");
    expect(mockedSearchLrclibTracks).toHaveBeenCalledTimes(2);
  });

  it("ignores an online response after the search query changes", async () => {
    const user = userEvent.setup();
    let finish!: (results: Awaited<ReturnType<typeof searchLrclibTracks>>) => void;
    mockedSearchLrclibTracks.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const store = createTestStore();
    const controllerContext = createMockControllerContext();
    const globalContext = createMockGlobalContext();
    const song = { _id: "church-song", name: "Amazing Grace", type: "song", listId: "church-song" } as any;
    const SearchHarness = () => {
      const [query, setQuery] = React.useState("Amazing Grace");
      return (
        <Provider store={store}>
          <ControllerInfoContext.Provider value={controllerContext as any}>
            <GlobalInfoContext.Provider value={globalContext as any}>
              <MemoryRouter initialEntries={["/song-library"]}>
                <FilteredItems
                  list={[song]}
                  type="all"
                  heading="Songs"
                  label="song"
                  isLoading={false}
                  allDocs={[song]}
                  searchValue={query}
                  setSearchValue={setQuery}
                  usageContext="standalone-song-library"
                  libraryFilter="song"
                />
              </MemoryRouter>
            </GlobalInfoContext.Provider>
          </ControllerInfoContext.Provider>
        </Provider>
      );
    };
    render(<SearchHarness />);

    await user.click(await screen.findByRole("button", { name: "Search online by song title" }));
    const searchInput = screen.getByRole("textbox", { name: "Search songs:" });
    await user.clear(searchInput);
    await user.type(searchInput, "Amazing Grace");
    await act(async () => finish([{
      source: "lrclib",
      lrclibId: 75,
      trackName: "Stale Online Song",
      artistName: "Stale Artist",
      plainLyrics: "Stale lyrics",
      syncedLyrics: null,
    }]));

    expect(screen.queryByText("Stale Online Song")).not.toBeInTheDocument();
    expect(screen.queryByText("Online song matches")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Search songs:" })).toHaveValue("Amazing Grace");
  });

  it("ignores an online response after a workstation host changes", async () => {
    const user = userEvent.setup();
    let finish!: (results: Awaited<ReturnType<typeof searchLrclibTracks>>) => void;
    mockedSearchLrclibTracks.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const store = createTestStore();
    const controllerContext = createMockControllerContext();
    const song = { _id: "church-song", name: "Amazing Grace", type: "song", listId: "church-song" } as any;
    const firstIdentity = createMockGlobalContext({ userId: "", hostId: "host-a", sessionKind: "workstation" });
    const nextIdentity = createMockGlobalContext({ userId: "", hostId: "host-b", sessionKind: "workstation" });
    const SearchHarness = () => {
      const [identity, setIdentity] = React.useState(firstIdentity);
      return (
        <Provider store={store}>
          <ControllerInfoContext.Provider value={controllerContext as any}>
            <GlobalInfoContext.Provider value={identity as any}>
              <MemoryRouter initialEntries={["/song-library"]}>
                <button type="button" onClick={() => setIdentity(nextIdentity)}>Switch workstation</button>
                <FilteredItems
                  list={[song]}
                  type="all"
                  heading="Songs"
                  label="song"
                  isLoading={false}
                  allDocs={[song]}
                  searchValue="Amazing Grace"
                  setSearchValue={jest.fn()}
                  usageContext="standalone-song-library"
                  libraryFilter="song"
                />
              </MemoryRouter>
            </GlobalInfoContext.Provider>
          </ControllerInfoContext.Provider>
        </Provider>
      );
    };
    render(<SearchHarness />);

    await user.click(await screen.findByRole("button", { name: "Search online by song title" }));
    await user.click(screen.getByRole("button", { name: "Switch workstation" }));
    await act(async () => finish([{
      source: "lrclib",
      lrclibId: 76,
      trackName: "Stale Host Song",
      artistName: "Stale Host Artist",
      plainLyrics: "Stale host lyrics",
      syncedLyrics: null,
    }]));

    expect(screen.queryByText("Stale Host Song")).not.toBeInTheDocument();
    expect(screen.queryByText("Online song matches")).not.toBeInTheDocument();
  });

  it.each([
    { type: "song", label: "song", name: "Song title" },
    { type: "free", label: "custom item", name: "Custom title" },
    { type: "timer", label: "timer", name: "Timer title" },
  ])("keeps compact $type rows focused on their primary content", async ({ type, label, name }) => {
    const item = {
      _id: `${type}-1`,
      name,
      type,
      listId: `${type}-1`,
    } as any;

    render(
      <Provider store={createTestStore()}>
        <ControllerInfoContext.Provider
          value={createMockControllerContext() as any}
        >
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter>
              <FilteredItems
                list={[item]}
                type={type}
                heading={type}
                label={label}
                isLoading={false}
                allDocs={[]}
                searchValue=""
                setSearchValue={jest.fn()}
              />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    expect(screen.getByTestId("filtered-items-results")).toHaveAttribute("data-library-layout", "compact");
    expect(screen.queryByRole("img", { name: label })).not.toBeInTheDocument();
    expect(screen.queryByText("Type")).not.toBeInTheDocument();
    expect(screen.queryByText("Name")).not.toBeInTheDocument();
    expect(screen.queryByText("Actions")).not.toBeInTheDocument();
    expect(screen.getByTitle(name)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Add to outline/i })).toBeInTheDocument();
  });

  it.each([
    { type: "free", libraryFilter: "all" as LibraryFilter },
    { type: "all", libraryFilter: "all" as LibraryFilter },
  ])("opens custom item details from the $type filter with keyboard input", async ({ type, libraryFilter }) => {
    const user = userEvent.setup();
    const item = {
      _id: "custom-details-1",
      name: "Welcome Slides",
      type: "free",
      listId: "custom-details-1",
    } as any;
    const document = {
      ...item,
      slides: [{
        id: "welcome-slide",
        name: "Opening slide",
        type: "Title",
        boxes: [
          { id: "welcome-background", words: "", width: 100, height: 100 },
          { id: "welcome-box", words: "Welcome content", width: 80, height: 20, x: 10, y: 10 },
        ],
      }],
    } as any;

    render(
      <Provider store={createTestStore()}>
        <ControllerInfoContext.Provider
          value={createMockControllerContext() as any}
        >
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter>
              <FilteredItems
                list={[item]}
                type={type}
                heading={type === "all" ? "All Items" : "Custom"}
                label={type === "all" ? "item" : "custom item"}
                isLoading={false}
                allDocs={[document]}
                searchValue=""
                setSearchValue={jest.fn()}
                libraryFilter={libraryFilter}
              />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    const viewDetails = await screen.findByRole("button", {
      name: "View custom item details for Welcome Slides",
    });
    expect(viewDetails).not.toHaveClass("hidden");
    viewDetails.focus();
    await user.keyboard("{Enter}");

    expect(await screen.findByRole("dialog", { name: "Welcome Slides" })).toBeInTheDocument();
    expect(screen.getByText("Opening slide")).toBeInTheDocument();
    expect(screen.getByText("Welcome content")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close modal" }));
    expect(screen.getByRole("button", { name: /Add to outline/i })).toBeInTheDocument();
  });

  it("keeps artist metadata beside naturally wrapping song titles in compact rows", async () => {
    const song = {
      _id: "song-with-artist",
      name: "Song with artist",
      type: "song",
      listId: "song-with-artist",
    } as any;
    const songDoc = {
      ...song,
      songMetadata: { artistName: "Traditional" },
    } as any;

    render(
      <Provider store={createTestStore()}>
        <ControllerInfoContext.Provider
          value={createMockControllerContext() as any}
        >
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter>
              <FilteredItems
                list={[song]}
                type="song"
                heading="Songs"
                label="song"
                isLoading={false}
                allDocs={[songDoc]}
                searchValue=""
                setSearchValue={jest.fn()}
              />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("item-library-secondary-metadata")).toHaveTextContent("Traditional");
    });
    expect(screen.getByRole("button", { name: "View song details for Song with artist" })).toBeInTheDocument();
    expect(screen.queryByText("Artist")).not.toBeInTheDocument();
    expect(screen.getByTestId("item-library-secondary-metadata")).toHaveClass("text-sm");
    expect(screen.queryByRole("img", { name: "song" })).not.toBeInTheDocument();
  });

  it("keeps one search across filters and searches song lyrics, artists, and custom slide text", async () => {
    const song = {
      _id: "song-library-1",
      name: "Quiet Hymn",
      type: "song",
      listId: "song-library-1",
    } as any;
    const custom = {
      _id: "custom-library-1",
      name: "Welcome Slides",
      type: "free",
      listId: "custom-library-1",
    } as any;
    const timer = {
      _id: "timer-library-1",
      name: "Five Minute Timer",
      type: "timer",
      listId: "timer-library-1",
    } as any;
    const documents = [
      {
        ...song,
        songMetadata: { artistName: "The Harbor Choir" },
        arrangements: [
          { formattedLyrics: [{ words: "The Lord is my shepherd" }] },
        ],
      },
      {
        ...custom,
        slides: [{ boxes: [{ words: "Welcome our shepherd" }] }],
      },
    ] as any[];

    const UnifiedLibraryHarness = () => {
      const [filter, setFilter] = React.useState<LibraryFilter>("all");
      const [search, setSearch] = React.useState("");
      return (
        <FilteredItems
          list={[song, custom, timer]}
          type="all"
          heading="All Items"
          label="item"
          isLoading={false}
          allDocs={documents}
          searchValue={search}
          setSearchValue={setSearch}
          libraryFilter={filter}
          onLibraryFilterChange={setFilter}
        />
      );
    };

    render(
      <Provider store={createTestStore()}>
        <ControllerInfoContext.Provider
          value={createMockControllerContext() as any}
        >
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter initialEntries={["/controller/songs"]}>
              <UnifiedLibraryHarness />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    const searchInput = screen.getByLabelText(/Search/);
    const results = screen.getByTestId("filtered-items-results");
    fireEvent.change(searchInput, { target: { value: "shepherd" } });
    expect(results).toHaveAttribute("aria-busy", "true");
    expect(results).toHaveAttribute("data-search-query", "");
    await waitFor(() => expect(results).toHaveAttribute("data-search-query", "shepherd"));
    expect(results).toHaveAttribute("aria-busy", "false");
    expect(await screen.findByTitle(song.name)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Custom" }));
    expect(searchInput).toHaveValue("shepherd");
    expect(await screen.findByTitle(custom.name)).toBeInTheDocument();
    expect(screen.queryByTitle(song.name)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Songs" }));
    expect(searchInput).toHaveValue("shepherd");
    expect(await screen.findByTitle(song.name)).toBeInTheDocument();
    expect(screen.queryByTitle(custom.name)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Search online by song title" })).toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: "harbor choir" } });
    expect(results).toHaveAttribute("aria-busy", "true");
    expect(results).toHaveAttribute("data-search-query", "shepherd");
    await waitFor(() => expect(results).toHaveAttribute("data-search-query", "harbor choir"));
    expect(results).toHaveAttribute("aria-busy", "false");
    expect(await screen.findByTitle(song.name)).toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: "no matching item" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));

    expect(searchInput).toHaveValue("");
    expect(results).toHaveAttribute("data-search-query", "");
    expect(results).toHaveAttribute("aria-busy", "false");
    expect(await screen.findByTitle(song.name)).toBeInTheDocument();
    expect(screen.queryByTitle(custom.name)).not.toBeInTheDocument();
    await new Promise((resolve) => window.setTimeout(resolve, 300));
    expect(results).toHaveAttribute("data-search-query", "");
    expect(searchInput).toHaveValue("");
  });

  it("keeps a sorted compact row's lyrics expansion action attached to its source result", async () => {
    const user = userEvent.setup();
    const sourceItems = [
      { _id: "z-song", name: "Zulu Chorus Song", type: "song", listId: "z-song", matchedWords: "red chorus passage" },
      { _id: "a-song", name: "Alpha Song", type: "song", listId: "a-song", matchedWords: "blue chorus passage" },
    ] as any[];
    const documents = [
      { ...sourceItems[0], arrangements: [{ formattedLyrics: [{ words: "red chorus passage" }] }] },
      { ...sourceItems[1], arrangements: [{ formattedLyrics: [{ words: "blue chorus passage" }] }] },
    ] as any[];
    const Harness = () => {
      const [filter, setFilter] = React.useState<LibraryFilter>("all");
      return <FilteredItems list={sourceItems} type="all" heading="All Items" label="item"
        isLoading={false} allDocs={documents} searchValue="chorus" setSearchValue={jest.fn()}
        libraryFilter={filter} onLibraryFilterChange={setFilter} />;
    };
    render(<Provider store={createTestStore()}><MemoryRouter>
      <ControllerInfoContext.Provider value={createMockControllerContext() as never}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as never}><Harness /></GlobalInfoContext.Provider>
      </ControllerInfoContext.Provider>
    </MemoryRouter></Provider>);

    const results = screen.getByTestId("filtered-items-results");
    await waitFor(() => expect(results).toHaveAttribute("data-search-query", "chorus"));
    await user.click(screen.getByRole("button", { name: /^Sort library results/ }));
    await user.click(screen.getByRole("menuitemradio", { name: "Name A–Z" }));
    const sortedRows = within(results).getAllByRole("listitem");
    expect(sortedRows.map((row) => row.getAttribute("data-item-id"))).toEqual(["a-song", "z-song"]);
    expect(sortedRows[0]).toHaveTextContent(/blue chorus passage/i);
    expect(sortedRows[1]).not.toHaveTextContent(/red chorus passage/i);

    await user.click(within(sortedRows[0]).getByRole("button", { name: "Actions for Alpha Song" }));
    await user.click(screen.getByRole("menuitem", { name: /Hide lyrics/ }));

    const updatedRows = within(results).getAllByRole("listitem");
    expect(updatedRows[0]).not.toHaveTextContent(/blue chorus passage/i);
    expect(updatedRows[1]).not.toHaveTextContent(/red chorus passage/i);
  });

  it("selects every matching result across virtualized rows and clears selection when search or type changes", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("worshipsync_presentation_controller_mode", "edit");
    const items = Array.from({ length: 35 }, (_, index) => ({
      _id: `custom-${index}`,
      name: `${index < 10 ? "Custom" : "Other"} ${String(index).padStart(2, "0")}`,
      type: "free",
      listId: `custom-${index}`,
    })) as any[];
    const docs = items.map((item) => ({ ...item, slides: [] }));
    const Harness = () => {
      const [filter, setFilter] = React.useState<LibraryFilter>("all");
      const [query, setQuery] = React.useState("");
      return <FilteredItems
        list={items}
        allDocs={docs as never}
        type="all"
        heading="All Items"
        label="item"
        isLoading={false}
        searchValue={query}
        setSearchValue={setQuery}
        libraryFilter={filter}
        onLibraryFilterChange={setFilter}
      />;
    };
    render(
      <Provider store={createTestStore()}>
        <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <PresentationControllerModeProvider>
              <MemoryRouter><Harness /></MemoryRouter>
            </PresentationControllerModeProvider>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    const compactHeader = screen.getByRole("group", { name: "Compact library controls" });
    expect(within(compactHeader).getByRole("checkbox", { name: "Select all matching items" })).toBeInTheDocument();
    expect(within(compactHeader).getByRole("button", { name: /^Sort library results/ })).toBeInTheDocument();
    const firstRowCheckbox = screen.getByRole("checkbox", { name: "Select Custom 00" });
    const selectAll = await screen.findByRole("checkbox", { name: "Select all matching items" });
    await waitFor(() => expect(selectAll).toBeEnabled());
    await user.click(firstRowCheckbox);
    expect(screen.getByText("1 selected")).toBeInTheDocument();
    expect(selectAll).toHaveAttribute("data-state", "indeterminate");
    await user.click(selectAll);
    expect(screen.getByText("Delete selected (35)")).toBeInTheDocument();
    expect(screen.getAllByRole("checkbox", { name: /^Select Custom/ }).length).toBeLessThan(items.length);

    fireEvent.change(screen.getByLabelText(/Search/), { target: { value: "Custom" } });
    expect(screen.queryByRole("group", { name: "Selection actions" })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("filtered-items-results")).toHaveAttribute("data-search-query", "Custom"));
    const customSelectAll = screen.getByRole("checkbox", { name: "Select all matching items" });
    await waitFor(() => expect(customSelectAll).toBeEnabled());
    await user.click(customSelectAll);
    expect(screen.getByText("Delete selected (10)")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Songs" }));
    expect(screen.queryByRole("group", { name: "Selection actions" })).not.toBeInTheDocument();
  });

  it("selects only saved library matches, excluding pinned and external results", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("worshipsync_presentation_controller_mode", "edit");
    mockedSearchLrclibTracks.mockResolvedValue([{
      source: "genius",
      geniusId: 52,
      geniusUrl: "https://genius.com/external-only-lyrics",
      trackName: "External-only lyrics",
      artistName: "External Artist",
      albumName: "",
      plainLyrics: "External words",
      syncedLyrics: null,
    }]);
    const item = { _id: "saved-song", name: "Amazing Grace", type: "song", listId: "saved-song" } as any;
    render(
      <Provider store={createTestStore()}>
        <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter>
              <FilteredItems
                list={[item]}
                type="all"
                heading="All Items"
                label="item"
                isLoading={false}
                allDocs={[item] as never}
                searchValue="Amazing Grace"
                setSearchValue={jest.fn()}
                libraryFilter="song"
                onLibraryFilterChange={jest.fn()}
                pinnedTopContent={<div role="listitem">Upcoming service</div>}
              />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    expect(await screen.findByTitle("Amazing Grace")).toBeInTheDocument();
    expect(screen.getByText("Upcoming service")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("filtered-items-results")).toHaveAttribute("data-search-query", "Amazing Grace"));
    await user.click(screen.getByRole("button", { name: "Search online by song title" }));
    expect(await screen.findByText("Online song matches")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Create song" })).toBeInTheDocument();

    const selectAll = await screen.findByRole("checkbox", { name: "Select all matching songs" });
    await waitFor(() => expect(selectAll).toBeEnabled());
    await user.click(selectAll);
    expect(screen.getByText("Delete selected (1)")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Select Upcoming service" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Select External-only lyrics" })).not.toBeInTheDocument();
  });

  it("keeps compact sorting available and defaults creation by filter", async () => {
    const song = {
      _id: "all-song",
      name: "All Song",
      type: "song",
      listId: "all-song",
    } as any;
    const custom = {
      _id: "all-custom",
      name: "All Custom",
      type: "free",
      listId: "all-custom",
    } as any;
    const UnifiedLibraryHarness = () => {
      const [filter, setFilter] = React.useState<LibraryFilter>("all");
      return (
        <FilteredItems
          list={[song, custom]}
          type="all"
          heading="All Items"
          label="item"
          isLoading={false}
          allDocs={[
            { ...song, songMetadata: { artistName: "The Harbor Choir" } } as any,
          ]}
          searchValue=""
          setSearchValue={jest.fn()}
          libraryFilter={filter}
          onLibraryFilterChange={setFilter}
        />
      );
    };

    render(
      <Provider store={createTestStore()}>
        <ControllerInfoContext.Provider
          value={createMockControllerContext() as any}
        >
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter initialEntries={["/controller/timers"]}>
              <UnifiedLibraryHarness />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    expect(screen.queryByText("Artist")).not.toBeInTheDocument();
    expect(screen.queryByText("Actions")).not.toBeInTheDocument();
    expect(screen.getByTestId("filtered-items-results")).toHaveAttribute("data-library-layout", "compact");
    expect(screen.getByRole("button", { name: /^Sort library results/ })).toBeInTheDocument();
    expect(screen.queryByText("Updated")).not.toBeInTheDocument();
    expect(screen.queryByText("Updated by")).not.toBeInTheDocument();
    expect(screen.queryAllByRole("columnheader")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "All Items" })).toHaveClass(
      "bg-cyan-500/20",
      "border-cyan-300/50",
    );
    expect(await screen.findByTitle("The Harbor Choir")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "New item" })).toHaveAttribute(
      "href",
      "/controller/create",
    );

    fireEvent.click(screen.getByRole("button", { name: "Timers" }));
    await waitFor(() =>
      expect(screen.getByRole("link", { name: "New timer" })).toHaveAttribute(
        "href",
        "/controller/create?type=timer&name=",
      ),
    );
    expect(screen.getByRole("button", { name: "Timers" })).toHaveClass(
      "bg-cyan-500/20",
      "border-cyan-300/50",
    );
  });

  it("keeps library mutations and creation hidden for view-only access", async () => {
    const item = {
      _id: "view-only-custom",
      name: "Read Only Item",
      type: "free",
      listId: "view-only-custom",
    } as any;
    render(
      <Provider store={createTestStore()}>
        <ControllerInfoContext.Provider
          value={createMockControllerContext() as any}
        >
          <GlobalInfoContext.Provider
            value={createMockGlobalContext({ access: "view" }) as any}
          >
            <MemoryRouter>
              <FilteredItems
                list={[item]}
                type="all"
                heading="All Items"
                label="item"
                isLoading={false}
                allDocs={[]}
                searchValue=""
                setSearchValue={jest.fn()}
                libraryFilter="all"
                onLibraryFilterChange={jest.fn()}
              />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    await screen.findByTitle(item.name);
    expect(screen.queryByRole("link", { name: "Create a new item" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add to outline/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete Read Only Item" })).not.toBeInTheDocument();
  });

  it("keeps a readable compact title when song artist metadata is missing", async () => {
    const song = {
      _id: "song-without-artist",
      name: "Song without artist",
      type: "song",
      listId: "song-without-artist",
    } as any;

    render(
      <Provider store={createTestStore()}>
        <ControllerInfoContext.Provider
          value={createMockControllerContext() as any}
        >
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter>
              <FilteredItems
                list={[song]}
                type="song"
                heading="Songs"
                label="song"
                isLoading={false}
                allDocs={[]}
                searchValue=""
                setSearchValue={jest.fn()}
              />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    expect(screen.getByRole("button", { name: "View song details for Song without artist" })).toBeInTheDocument();
    expect(screen.queryByTitle("No artist listed")).not.toBeInTheDocument();
    expect(screen.queryByText("—")).not.toBeInTheDocument();
  });

  it("keeps the title readable when a virtualized lyric match expands", async () => {
    const song = {
      _id: "song-lyric-match",
      name: "Song title",
      type: "song",
      listId: "song-lyric-match",
    } as any;
    const songDoc = {
      ...song,
      arrangements: [
        { formattedLyrics: [{ words: "The Lord is my shepherd" }] },
      ],
    } as any;

    render(
      <Provider store={createTestStore()}>
        <ControllerInfoContext.Provider
          value={createMockControllerContext() as any}
        >
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter>
              <FilteredItems
                list={[song]}
                type="song"
                heading="Songs"
                label="song"
                isLoading={false}
                allDocs={[songDoc]}
                searchValue="shepherd"
                setSearchValue={jest.fn()}
              />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByText("shepherd")).toBeInTheDocument();
    });
    expect(screen.queryByRole("img", { name: "song" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "View song details for Song title" })).toBeInTheDocument();
  });

  it("removes an attached MP3 from storage after deleting its song document", async () => {
    const user = userEvent.setup();
    const audio = {
      id: "audio-1",
      key: "churches/church-1/songs/song-1/audio-1.mp3",
      fileName: "reference.mp3",
      contentType: "audio/mpeg" as const,
      sizeBytes: 100,
      uploadedAt: "2026-08-06T00:00:00.000Z",
    };
    const song = {
      _id: "song-1",
      name: "Reference Song",
      type: "song",
      songAudio: audio,
    } as any;
    const remove = jest.fn().mockResolvedValue({ ok: true });
    const db = {
      get: jest.fn(async (id: string) => {
        if (id !== song._id) throw Object.assign(new Error("Not found"), { status: 404 });
        return song;
      }),
      remove,
    } as any;

    render(
      <Provider store={createTestStore()}>
        <ControllerInfoContext.Provider
          value={createMockControllerContext({ db }) as any}
        >
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter>
              <TransferProvider>
                <FilteredItems
                  list={[song]}
                  type="song"
                  heading="Songs"
                  label="song"
                  isLoading={false}
                  allDocs={[song]}
                  searchValue=""
                  setSearchValue={jest.fn()}
                />
              </TransferProvider>
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    await user.click(screen.getByRole("button", { name: "Actions for Reference Song" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    await user.click(screen.getByRole("button", { name: "Delete Forever" }));

    await waitFor(() => expect(remove).toHaveBeenCalledWith(song));
    expect(mockedDeleteSongAudio).toHaveBeenCalledWith({
      churchId: "church-1",
      songId: "song-1",
      audio,
    });
  });

  it("keeps partial deletion cleanup in Activity after navigation and retries without deleting the document again", async () => {
    const user = userEvent.setup();
    const audio = {
      id: "audio-retry",
      key: "churches/church-1/songs/song-retry/audio-retry.mp3",
      fileName: "retry.mp3",
      contentType: "audio/mpeg" as const,
      sizeBytes: 100,
      uploadedAt: "2026-08-06T00:00:00.000Z",
    };
    const song = { _id: "song-retry", name: "Retry Song", type: "song", songAudio: audio } as any;
    const remove = jest.fn().mockResolvedValue({ ok: true });
    const db = {
      name: "library-retry-db",
      get: jest.fn(async (id: string) => {
        if (id !== song._id) throw Object.assign(new Error("Not found"), { status: 404 });
        return song;
      }),
      remove,
    } as any;
    mockedDeleteSongAudio
      .mockRejectedValueOnce(new Error("storage unavailable"))
      .mockResolvedValueOnce({ success: true });
    const NavigateAwayButton = () => {
      const navigate = useNavigate();
      return <button onClick={() => navigate("/elsewhere")}>Navigate away</button>;
    };

    render(
      <Provider store={createTestStore()}>
        <ControllerInfoContext.Provider value={createMockControllerContext({ db }) as any}>
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <MemoryRouter initialEntries={["/library"]}>
              <TransferProvider>
                <Routes>
                  <Route path="/library" element={<>
                    <FilteredItems list={[song]} type="song" heading="Songs" label="song"
                      isLoading={false} allDocs={[song]} searchValue="" setSearchValue={jest.fn()} />
                    <NavigateAwayButton />
                  </>} />
                  <Route path="/elsewhere" element={<p>Elsewhere</p>} />
                </Routes>
              </TransferProvider>
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    await user.click(screen.getByRole("button", { name: "Actions for Retry Song" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    await user.click(screen.getByRole("button", { name: "Delete Forever" }));
    const retry = await screen.findByRole("button", { name: "Retry unfinished deletion" });
    await waitFor(() => expect(mockedDeleteSongAudio).toHaveBeenCalledTimes(1));

    const beforeUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(beforeUnload);
    expect(beforeUnload.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Navigate away" }));
    expect(screen.getByText("Elsewhere")).toBeInTheDocument();
    fireEvent.click(retry);

    await waitFor(() => expect(mockedDeleteSongAudio).toHaveBeenCalledTimes(2));
    expect(remove).toHaveBeenCalledTimes(1);
    expect(mockedDeleteSongAudio).toHaveBeenLastCalledWith({
      churchId: "church-1",
      songId: "song-retry",
      audio,
    });
  });

  it("pauses a late deletion completion after identity changes and never redirects it to the new database", async () => {
    const user = userEvent.setup();
    let resolveRemove!: (value: { ok: true }) => void;
    const removePending = new Promise<{ ok: true }>((resolve) => { resolveRemove = resolve; });
    const item = { _id: "late-item", name: "Late Item", type: "free", listId: "late-item" } as any;
    const originalDb = {
      name: "original-db",
      get: jest.fn().mockResolvedValue(item),
      remove: jest.fn(() => removePending),
    } as any;
    const nextDb = {
      name: "next-db",
      get: jest.fn(),
      remove: jest.fn(),
    } as any;
    const NavigateAwayButton = () => {
      const navigate = useNavigate();
      return <button onClick={() => navigate("/elsewhere")}>Navigate away</button>;
    };
    const contextValue = createMockGlobalContext();
    const tree = (db: any, globalInfo: any) => (
      <Provider store={createTestStore()}>
        <ControllerInfoContext.Provider value={createMockControllerContext({ db }) as any}>
          <GlobalInfoContext.Provider value={globalInfo}>
            <MemoryRouter initialEntries={["/library"]}>
              <TransferProvider>
                <Routes>
                  <Route path="/library" element={<>
                    <FilteredItems list={[item]} type="free" heading="Custom" label="custom item"
                      isLoading={false} allDocs={[item]} searchValue="" setSearchValue={jest.fn()} />
                    <NavigateAwayButton />
                  </>} />
                  <Route path="/elsewhere" element={<p>Elsewhere</p>} />
                </Routes>
              </TransferProvider>
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>
    );
    const view = render(tree(originalDb, contextValue));

    await user.click(screen.getByRole("button", { name: "Actions for Late Item" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    await user.click(screen.getByRole("button", { name: "Delete Forever" }));
    await waitFor(() => expect(originalDb.remove).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Navigate away" }));
    view.rerender(tree(nextDb, createMockGlobalContext({ userId: "different-user", database: "next-db" })));
    resolveRemove({ ok: true });

    const retry = await screen.findByRole("button", { name: "Retry unfinished deletion" });
    fireEvent.click(retry);
    await screen.findByRole("button", { name: "Retry unfinished deletion" });
    expect(nextDb.get).not.toHaveBeenCalled();
    expect(nextDb.remove).not.toHaveBeenCalled();
    expect(originalDb.remove).toHaveBeenCalledTimes(1);
  });

  it("keeps the standalone library song-only and enables editing outside controller edit mode", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("worshipsync_presentation_controller_mode", "present");
    const song = {
      _id: "standalone-song",
      name: "A Long Song Title That Can Wrap Across The Narrow Library Row",
      type: "song",
      selectedArrangement: 0,
      arrangements: [{ id: "arrangement-1", name: "Default", formattedLyrics: [], songOrder: [], slides: [] }],
      slides: [],
      songMetadata: { artistName: "Traditional" },
      updatedAt: "2026-11-02T12:00:00.000Z",
      updatedBy: "Song Editor",
    } as any;
    const custom = { _id: "standalone-custom", name: "Custom card", type: "free", listId: "standalone-custom" } as any;
    const timer = { _id: "standalone-timer", name: "Ten minute timer", type: "timer", listId: "standalone-timer" } as any;
    const db = { name: "standalone-db", get: jest.fn().mockResolvedValue(song), put: jest.fn().mockResolvedValue({ ok: true, rev: "2-saved" }) } as any;

    render(
      <Provider store={createTestStore()}>
        <ControllerInfoContext.Provider value={createMockControllerContext({ db }) as any}>
          <GlobalInfoContext.Provider value={createMockGlobalContext({ access: "music" }) as any}>
            <PresentationControllerModeProvider>
              <MemoryRouter initialEntries={["/song-library"]}>
                <FilteredItems
                  list={[song, custom, timer]}
                  type="all"
                  heading="Songs"
                  label="song"
                  isLoading={false}
                  allDocs={[song, custom, timer] as never}
                  searchValue=""
                  setSearchValue={jest.fn()}
                  usageContext="standalone-song-library"
                  libraryFilter="timer"
                  hideHeading
                />
              </MemoryRouter>
            </PresentationControllerModeProvider>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    expect(await screen.findByRole("button", { name: /View song details for A Long Song Title/ })).toBeInTheDocument();
    expect(screen.queryByTitle("Custom card")).not.toBeInTheDocument();
    expect(screen.queryByTitle("Ten minute timer")).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Item type filters" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Songs", level: 2 })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add to outline/i })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Create song" })).toHaveAttribute("href", "/song-library/create");
    const compactHeader = screen.getByRole("group", { name: "Compact library controls" });
    const selectAll = within(compactHeader).getByRole("checkbox", { name: "Select all matching songs" });
    const selectSong = screen.getByRole("checkbox", { name: "Select A Long Song Title That Can Wrap Across The Narrow Library Row" });
    const sortButton = within(compactHeader).getByRole("button", { name: /^Sort library results/ });
    expect(selectAll).toBeInTheDocument();
    expect(sortButton).toHaveTextContent("Default order");
    expect(screen.getByTestId("item-library-secondary-metadata")).toHaveTextContent("Traditional");
    expect(screen.queryByText(/1 arrangement/)).not.toBeInTheDocument();

    await user.click(sortButton);
    await user.click(screen.getByRole("menuitemradio", { name: "Name A–Z" }));
    expect(sortButton).toHaveTextContent("Name A–Z");
    const songTitle = screen.getByRole("button", { name: "View song details for A Long Song Title That Can Wrap Across The Narrow Library Row" });
    expect(songTitle).toHaveTextContent("Traditional");
    expect(songTitle).toHaveTextContent("Updated Nov 2, 2026");

    await user.click(sortButton);
    await user.click(screen.getByRole("menuitemradio", { name: "Newest updated" }));
    expect(sortButton).toHaveTextContent("Newest updated");
    expect(songTitle).toHaveTextContent("Nov 2, 2026");

    await user.click(sortButton);
    await user.click(screen.getByRole("menuitemradio", { name: "Updated by A–Z" }));
    expect(sortButton).toHaveTextContent("Updated by A–Z");
    expect(songTitle).toHaveTextContent("Song Editor");

    await user.click(sortButton);
    await user.click(screen.getByRole("menuitemradio", { name: "Default order" }));
    expect(sortButton).toHaveTextContent("Default order");

    await user.click(selectSong);
    expect(screen.getByRole("group", { name: "Selection actions" })).toHaveTextContent("1 selected");
    expect(selectAll).toHaveAttribute("data-state", "checked");
    expect(screen.queryByRole("dialog", { name: "Song details" })).not.toBeInTheDocument();
    await user.click(selectSong);
    expect(screen.queryByRole("group", { name: "Selection actions" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Actions for A Long Song Title That Can Wrap Across The Narrow Library Row" }));
    expect(screen.getByRole("menuitem", { name: "Delete" })).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Edit song" }));
    const songDetails = await screen.findByRole("dialog", {
      name: "Song details",
    });
    expect(within(songDetails).queryByRole("button", { name: "Edit details" })).not.toBeInTheDocument();
  });

  it("keeps standalone details available but hides song mutations without edit permission", async () => {
    const song = { _id: "view-only-standalone-song", name: "View-only Song", type: "song", arrangements: [], slides: [] } as any;
    render(
      <Provider store={createTestStore()}>
        <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
          <GlobalInfoContext.Provider value={createMockGlobalContext({ access: "view" }) as any}>
            <MemoryRouter>
              <FilteredItems
                list={[song]}
                type="all"
                heading="Songs"
                label="song"
                isLoading={false}
                allDocs={[song] as never}
                searchValue=""
                setSearchValue={jest.fn()}
                usageContext="standalone-song-library"
              />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    expect(await screen.findByRole("button", { name: "View song details for View-only Song" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Create song" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Select all matching songs" })).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Actions for View-only Song" }));
    expect(screen.getByRole("menuitem", { name: "View details" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Edit song" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Delete" })).not.toBeInTheDocument();
  });

  it("hides library delete controls in controller present mode", async () => {
    window.localStorage.setItem("worshipsync_presentation_controller_mode", "present");
    const item = {
      _id: "custom-1",
      name: "Welcome Slides",
      type: "free",
      listId: "custom-1",
    } as any;

    render(
      <Provider store={createTestStore()}>
        <ControllerInfoContext.Provider
          value={createMockControllerContext() as any}
        >
          <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
            <PresentationControllerModeProvider>
              <MemoryRouter>
                <FilteredItems
                  list={[item]}
                  type="free"
                  heading="Custom"
                  label="custom item"
                  isLoading={false}
                  allDocs={[]}
                  searchValue=""
                  setSearchValue={jest.fn()}
                />
              </MemoryRouter>
            </PresentationControllerModeProvider>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Add to outline/i })).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "Delete Welcome Slides" })).not.toBeInTheDocument();
  });

  it("searches external lyrics and opens a prefilled create song draft", async () => {
    mockedSearchLrclibTracks.mockResolvedValue([
      {
        source: "genius",
        geniusId: 51,
        geniusUrl: "https://genius.com/example-song-lyrics",
        trackName: "Amazing Grace",
        artistName: "Traditional",
        albumName: "Hymns",
        plainLyrics:
          "Verse 1\nLine one\nLine two\nVerse 2\nLine four\nLine five\nAmazing grace, how sweet the sound\nLine after\nBridge\nFinal line",
        syncedLyrics: null,
      },
    ]);

    const store = createTestStore();
    const controllerContext = createMockControllerContext();
    const globalContext = createMockGlobalContext();

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider value={controllerContext as any}>
          <GlobalInfoContext.Provider value={globalContext as any}>
            <MemoryRouter initialEntries={["/controller/songs"]}>
              <Routes>
                <Route
                  path="/controller/songs"
                  element={
                    <FilteredItems
                      list={[]}
                      type="song"
                      heading="Songs"
                      label="song"
                      isLoading={false}
                      allDocs={[]}
                      searchValue="Amazing grace"
                      setSearchValue={jest.fn()}
                    />
                  }
                />
                <Route path="/controller/create" element={<CreateRouteProbe />} />
              </Routes>
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Search online by song title" }),
    );

    expect(screen.getByText("Searching online by song title...")).toBeInTheDocument();
    expect(screen.queryByText("External lyrics")).not.toBeInTheDocument();
    expect(screen.queryByText("End of search results")).not.toBeInTheDocument();

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Create song" }),
      ).toBeInTheDocument();
    });
    expect(mockedSearchLrclibTracks).toHaveBeenCalledWith({ trackName: "Amazing grace" });

    expect(screen.getAllByText("Amazing").length).toBeGreaterThan(0);
    expect(screen.queryByText("Verse 1")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "View lyrics" }));

    expect(
      screen.getByRole("heading", { name: "Lyrics — Amazing Grace" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Verse").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    fireEvent.click(screen.getByRole("button", { name: "Create song" }));

    await waitFor(() => {
      expect(screen.getByTestId("route-path")).toHaveTextContent("/controller/create");
    });

    expect(store.getState().createItem).toEqual(
      expect.objectContaining({
        name: "Amazing Grace",
        type: "song",
        text:
          "Verse 1\nLine one\nLine two\nVerse 2\nLine four\nLine five\nAmazing grace, how sweet the sound\nLine after\nBridge\nFinal line",
        songArtist: "Traditional",
        songAlbum: "Hymns",
        lyricsImportCandidates: [],
        lyricsImportError: "",
        songMetadata: expect.objectContaining({
          source: "genius",
          geniusId: 51,
          geniusUrl: "https://genius.com/example-song-lyrics",
          trackName: "Amazing Grace",
          artistName: "Traditional",
          albumName: "Hymns",
          plainLyrics:
            "Verse 1\nLine one\nLine two\nVerse 2\nLine four\nLine five\nAmazing grace, how sweet the sound\nLine after\nBridge\nFinal line",
          syncedLyrics: null,
          importedAt: expect.any(String),
        }),
      }),
    );
  });

  it("supports attach mode without outline add or delete controls", async () => {
    const onAddItem = jest.fn();
    const user = userEvent.setup();
    const store = createTestStore();
    const controllerContext = createMockControllerContext();
    const globalContext = createMockGlobalContext();

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider value={controllerContext as any}>
          <GlobalInfoContext.Provider value={globalContext as any}>
            <MemoryRouter>
              <FilteredItems
                list={[
                  {
                    _id: "song-1",
                    name: "Living Hope",
                    type: "song",
                    listId: "song-1",
                    background: "",
                  },
                ]}
                type="song"
                heading="Songs"
                label="song"
                isLoading={false}
                allDocs={[
                  {
                    _id: "song-1",
                    name: "Living Hope",
                    type: "song",
                    arrangements: [
                      {
                        name: "Default",
                        formattedLyrics: [
                          { name: "Verse 1", words: "How great the chasm" },
                        ],
                      },
                    ],
                  } as never,
                ]}
                searchValue=""
                setSearchValue={jest.fn()}
                usageContext="selection"
                onAddItem={onAddItem}
                addButtonLabel="Attach"
                showDelete={false}
                showCreateAndExternal={false}
                hideHeading
              />
            </MemoryRouter>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^Attach$/i })).toBeInTheDocument();
    });

    expect(screen.queryByRole("button", { name: /Add to outline/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Search online by song title/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Create a new song/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /View song details/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Actions for Living Hope" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Attach$/i }));

    expect(onAddItem).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: "song-1",
        name: "Living Hope",
        type: "song",
      }),
    );

    await user.click(screen.getByRole("button", { name: "View song details for Living Hope" }));
    expect(
      await screen.findByRole("heading", { name: "Song details — Living Hope" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit lyrics" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit details" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close drawer" }));
    await user.click(screen.getByRole("button", { name: "Actions for Living Hope" }));
    expect(screen.getByRole("menuitem", { name: "View details" })).toBeInTheDocument();
  });
  it("ranks a strong lyric phrase above a weak title and keeps highlights tied to the result query", async () => {
    const items = [
      { _id: "weak", name: "Sound of Praise", type: "song", listId: "weak" },
      { _id: "grace", name: "Amazing Grace", type: "song", listId: "grace" },
      { _id: "indexed", name: "Holy Spirit", type: "song", listId: "indexed" },
    ];
    const docs = [{ ...items[1], arrangements: [{ formattedLyrics: [{ words: "how sweet the sound" }] }] }];
    const Harness = () => {
      const [query, setQuery] = React.useState("how sweet the sound");
      return <FilteredItems list={items} allDocs={docs as never} type="all" heading="Items" label="item"
        isLoading={false} searchValue={query} setSearchValue={setQuery} />;
    };
    render(<Provider store={createTestStore()}><MemoryRouter>
      <ControllerInfoContext.Provider value={createMockControllerContext() as never}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as never}><Harness /></GlobalInfoContext.Provider>
      </ControllerInfoContext.Provider>
    </MemoryRouter></Provider>);
    const results = screen.getByTestId("filtered-items-results");
    await waitFor(() => expect(results).toHaveAttribute("data-search-query", "how sweet the sound"));
    expect(within(results).getAllByRole("listitem").map((row) => row.getAttribute("data-item-id"))).toEqual(["grace", "weak"]);
    expect(within(results).getByText("sweet")).toHaveClass("font-semibold");
    fireEvent.change(screen.getByLabelText(/Search/), { target: { value: "holy spirt" } });
    expect(results).toHaveAttribute("data-search-query", "how sweet the sound");
    expect(within(results).getByText("sweet")).toHaveClass("font-semibold");
    await waitFor(() => expect(results).toHaveAttribute("data-search-query", "holy spirt"));
    expect(within(results).getAllByRole("listitem").map((row) => row.getAttribute("data-item-id"))).toEqual(["indexed"]);
    expect(within(results).getByText("Spirit")).toHaveClass("font-medium");
    expect(within(results).queryByText("sweet")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Search/), { target: { value: "" } });
    await waitFor(() => expect(results).toHaveAttribute("data-search-query", ""));
    expect(within(results).getAllByRole("listitem").map((row) => row.getAttribute("data-item-id"))).toEqual(["grace", "indexed", "weak"]);
  });

  it("resolves duplicate custom names by ID in the category-specific picker", async () => {
    const items = ["first", "second"].map((_id) => ({ _id, name: "Announcements", type: "free", listId: _id }));
    const docs = items.map((item, i) => ({ ...item, slides: [{ boxes: [{ words: i ? "volunteer meeting" : "community lunch" }] }] }));
    render(<Provider store={createTestStore()}><MemoryRouter>
      <FilteredItems list={items} allDocs={docs as never} type="free" heading="Custom" label="custom item"
        isLoading={false} searchValue="volunteer" setSearchValue={jest.fn()} />
    </MemoryRouter></Provider>);
    const results = screen.getByTestId("filtered-items-results");
    await waitFor(() => expect(results).toHaveAttribute("data-search-query", "volunteer"));
    expect(within(results).getAllByRole("listitem").map((row) => row.getAttribute("data-item-id"))).toEqual(["second"]);
  });

});
