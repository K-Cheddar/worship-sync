import { allDocsSlice } from "../../store/allDocsSlice";
import { configureStore } from "@reduxjs/toolkit";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import Bible from "./Bible";
import {
  createItemSlice,
  initialCreateItemState,
} from "../../store/createItemSlice";
import {
  bibleSlice,
  chapterLoaded,
  getBibleChapterSelectionKey,
  selectBibleChapterReady,
  setVersion,
} from "../../store/bibleSlice";
import { presentationSlice } from "../../store/presentationSlice";
import { itemLibraryUiSlice } from "../../store/itemLibraryUiSlice";
import { itemListSlice } from "../../store/itemListSlice";
import { itemSlice } from "../../store/itemSlice";
import { preferencesSlice } from "../../store/preferencesSlice";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { GlobalInfoContext } from "../../context/globalInfo";
import { ChurchBibleVersionProvider } from "../../context/churchBibleVersion";
import { ToastProvider } from "../../context/toastContext";
import { createMockControllerContext } from "../../test/mocks";
import type { ItemState } from "../../types";
import { createNewBible } from "../../utils/itemUtil";
import {
  createBibleItemFromParsedReference,
  loadBibleChapterVerses,
  selectBibleVersesFromRange,
} from "../../utils/servicePlanningBibleImport";
import { getChurchDefaultBibleVersion } from "../../api/auth";
import { getVerses } from "../../api/getVerses";

jest.mock("../../api/auth", () => ({
  ...jest.requireActual("../../api/auth"),
  getChurchDefaultBibleVersion: jest.fn(),
}));

const mockedGetChurchDefaultBibleVersion = jest.mocked(getChurchDefaultBibleVersion);
const mockedGetVerses = jest.mocked(getVerses);

jest.mock("../../api/getVerses", () => ({
  getVerses: jest.fn(),
}));

jest.mock("../../utils/itemUtil", () => {
  const actual = jest.requireActual("../../utils/itemUtil");
  return {
    ...actual,
    createNewBible: jest.fn(),
  };
});

const mockedCreateNewBible = createNewBible as jest.MockedFunction<
  typeof createNewBible
>;

jest.mock("../../utils/servicePlanningBibleImport", () => ({
  createBibleItemFromParsedReference: jest.fn(),
  loadBibleChapterVerses: jest.fn(),
  selectBibleVersesFromRange: jest.fn((verses) => verses),
}));

const mockedCreateBibleItemFromParsedReference =
  createBibleItemFromParsedReference as jest.MockedFunction<
    typeof createBibleItemFromParsedReference
  >;
const mockedLoadBibleChapterVerses =
  loadBibleChapterVerses as jest.MockedFunction<typeof loadBibleChapterVerses>;
const mockedSelectBibleVersesFromRange =
  selectBibleVersesFromRange as jest.MockedFunction<
    typeof selectBibleVersesFromRange
  >;

const createMockItem = (overrides: Partial<ItemState> = {}): ItemState => ({
  name: "Created Bible",
  _id: "bible-1",
  type: "bible",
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
  },
  future: [],
});

const bulkImportReviewHeading = { name: "Bible import review" };

const submitBulkImport = async (
  text: string,
  expectedPassageLoads = 1,
) => {
  fireEvent.click(screen.getByRole("button", { name: "Import" }));
  const referencesInput = await screen.findByLabelText(/^Bible references:/i);
  fireEvent.change(referencesInput, { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Import multiple" }));

  await waitFor(() => {
    expect(mockedLoadBibleChapterVerses).toHaveBeenCalledTimes(
      expectedPassageLoads,
    );
  });

  return screen.findByRole("heading", bulkImportReviewHeading, {
    timeout: 3000,
  });
};

const createBibleStore = () => {
  const undoableState = createUndoableState();
  const verses = [{ name: "1", index: 0, text: "For God so loved the world" }];
  const chapters = [{ name: "3", index: 0, verses }];
  const books = [{ name: "John", index: 0, chapters }];

  return configureStore({
    reducer: {
      createItem: createItemSlice.reducer,
      bible: bibleSlice.reducer,
      presentation: presentationSlice.reducer,
      itemLibraryUi: itemLibraryUiSlice.reducer,
      allDocs: allDocsSlice.reducer,
      itemList: itemListSlice.reducer,
      item: itemSlice.reducer,
      undoable: (state = undoableState) => state,
    } as any,
    preloadedState: {
      createItem: {
        name: "John Reading",
        type: "bible",
        text: "Draft text",
        hours: 1,
        minutes: 2,
        seconds: 3,
        time: "09:30",
        timerType: "countdown",
      },
      bible: {
        ...bibleSlice.getInitialState(),
        books,
        chapters,
        verses,
        book: 0,
        chapter: 0,
        startVerse: 0,
        endVerse: 0,
        loadedChapterKey: getBibleChapterSelectionKey({
          version: "nkjv",
          book: 0,
          chapter: 0,
        }),
      },
      presentation: presentationSlice.getInitialState(),
      itemLibraryUi: itemLibraryUiSlice.getInitialState(),
      itemList: itemListSlice.getInitialState(),
      item: itemSlice.getInitialState(),
      undoable: undoableState,
    } as any,
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({
        serializableCheck: false,
        immutableCheck: false,
      }),
  });
};

describe("Bible", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    mockedCreateNewBible.mockReset();
    mockedCreateBibleItemFromParsedReference.mockReset();
    mockedLoadBibleChapterVerses.mockReset();
    mockedSelectBibleVersesFromRange.mockClear();
    mockedSelectBibleVersesFromRange.mockImplementation((verses) => verses);
    mockedGetChurchDefaultBibleVersion.mockReset();
    mockedGetVerses.mockReset();
  });

  it("uses compact mobile selector controls and a fixed four-column selection grid", async () => {
    const store = createBibleStore();

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider
          value={createMockControllerContext({ isMobile: true }) as any}
        >
          <MemoryRouter initialEntries={["/controller/bible"]}>
            <Bible />
          </MemoryRouter>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    const version = screen.getByRole("combobox", { name: "Version:" });
    const search = screen.getByRole("textbox", {
      name: "Search Bible references:",
    });
    const importButton = screen.getByRole("button", { name: "Import" });
    const columns = screen.getByTestId("bible-selector-columns");

    expect(version).toHaveClass("h-[32px]", "max-md:min-h-[32px]");
    expect(search).toHaveClass("h-[32px]", "max-md:min-h-[32px]");
    expect(importButton).toHaveClass("max-md:min-h-[32px]");
    expect(columns).toHaveClass(
      "grid-cols-[minmax(0,1.75fr)_repeat(3,minmax(0,1fr))]",
      "grid-rows-1",
      "lg:flex",
    );
    expect(
      screen.getByRole("button", { name: "Verse Selector" }),
    ).toHaveClass("max-md:min-h-[32px]");

    fireEvent.change(search, { target: { value: "John" } });
    const clearButton = screen.getByRole("button", { name: "Clear search" });
    expect(clearButton).toHaveClass("size-[32px]", "min-h-[32px]");
    expect(clearButton).not.toHaveClass("max-md:size-[44px]");
  });

  it("keeps the toolbar layout and gates default settings by edit permissions", () => {
    const store = createBibleStore();
    const renderForPermissions = (globalInfo: Record<string, unknown>) =>
      render(
        <GlobalInfoContext.Provider value={globalInfo as any}>
          <ToastProvider>
            <Provider store={store}>
              <ControllerInfoContext.Provider
                value={createMockControllerContext({ isMobile: true }) as any}
              >
                <MemoryRouter initialEntries={["/controller/bible"]}>
                  <Bible />
                </MemoryRouter>
              </ControllerInfoContext.Provider>
            </Provider>
          </ToastProvider>
        </GlobalInfoContext.Provider>,
      );

    const { unmount: unmountAdmin } = renderForPermissions({
      role: "admin",
      loginState: "success",
      sessionKind: "human",
      controllerAccess: "full",
      canEditServices: true,
    });
    const toolbar = screen.getByTestId("bible-toolbar");
    const versionControls = screen.getByTestId("bible-version-controls");
    const searchControls = screen.getByTestId("bible-search-controls");
    const defaultSettings = screen.getByRole("button", {
      name: "Set default Bible version",
    });

    expect(toolbar).toHaveClass("flex-wrap", "items-center");
    expect(toolbar).not.toHaveClass("flex-col");
    expect(versionControls).toHaveClass("grow", "basis-[10rem]", "min-w-0");
    expect(searchControls).toHaveClass("grow", "basis-[12.5rem]", "min-w-0");
    expect(
      within(versionControls).getByRole("combobox", { name: "Version:" }),
    ).toBeInTheDocument();
    expect(
      within(versionControls).getByRole("button", {
        name: "Set default Bible version",
      }),
    ).toBe(defaultSettings);
    unmountAdmin();
    const permissionCases = [
      { role: "member", loginState: "success", sessionKind: "human", controllerAccess: "music", allowed: true },
      { role: "member", loginState: "success", sessionKind: "human", controllerAccess: "full", allowed: true },
      { role: "member", loginState: "success", sessionKind: "human", canEditServices: true, allowed: true },
      { role: null, loginState: "success", sessionKind: "workstation", controllerAccess: "music", allowed: true },
      { role: null, loginState: "success", sessionKind: "workstation", controllerAccess: "full", allowed: true },
      { role: null, loginState: "success", sessionKind: "workstation", canEditServices: true, allowed: true },
      { role: "member", loginState: "success", sessionKind: "human", controllerAccess: "view", allowed: false },
      { role: "member", loginState: "success", sessionKind: "human", permissions: { services: "view" }, allowed: false },
      { role: "member", loginState: "success", sessionKind: "human", controllerAccess: "none", allowed: false },
      { role: "admin", loginState: "success", sessionKind: "display", controllerAccess: "full", canEditServices: true, allowed: false },
      { role: "member", loginState: "guest", sessionKind: "human", controllerAccess: "full", allowed: false },
    ];
    for (const permissionCase of permissionCases) {
      const { allowed, ...globalInfo } = permissionCase;
      const { unmount } = renderForPermissions(globalInfo);
      const settings = screen.queryByRole("button", {
        name: "Set default Bible version",
      });
      expect(Boolean(settings)).toBe(allowed);
      unmount();
    }
  });

  it("shows a recoverable message when initial Bible sync fails", async () => {
    const retryBibleSetup = jest.fn();
    const store = createBibleStore();

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider
          value={createMockControllerContext({
            bibleDbProgress: 0,
            bibleStartupFailure: {
              kind: "replication",
              message: "Bible sync couldn't finish. Check your connection and try again.",
            },
            retryBibleSetup,
          }) as any}
        >
          <MemoryRouter initialEntries={["/controller/bible"]}>
            <Bible />
          </MemoryRouter>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Bible sync couldn't finish. Check your connection and try again.",
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));
    expect(retryBibleSetup).toHaveBeenCalledTimes(1);
  });

  it("clears the create-item draft after a successful Bible add", async () => {
    mockedCreateNewBible.mockResolvedValue(
      createMockItem({
        name: "John 3:1 NKJV",
      })
    );

    const store = createBibleStore();

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider
          value={createMockControllerContext() as any}
        >
          <MemoryRouter initialEntries={["/controller/bible?name=John%20Reading"]}>
            <Bible />
          </MemoryRouter>
        </ControllerInfoContext.Provider>
      </Provider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Add to outline" }));

    await waitFor(() => {
      expect(mockedCreateNewBible).toHaveBeenCalled();
    });

    expect({ ...store.getState().createItem, draftId: 0 }).toEqual(
      initialCreateItemState,
    );
    expect(store.getState().createItem.draftId).not.toBe(
      initialCreateItemState.draftId,
    );
  });

  it("clears loaded NKJV text when the church default arrives as NLT", async () => {
    let resolveDefault!: (value: { success: true; defaultBibleVersion: string }) => void;
    mockedGetChurchDefaultBibleVersion.mockImplementationOnce(
      () => new Promise((resolve) => { resolveDefault = resolve; }),
    );
    const store = createBibleStore();

    render(
      <GlobalInfoContext.Provider value={{
        churchId: "church-1",
        loginState: "success",
        sessionKind: "human",
        userId: "admin-1",
        device: null,
      } as any}>
        <ChurchBibleVersionProvider>
          <Provider store={store}>
            <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
              <MemoryRouter initialEntries={["/controller/bible"]}>
                <Bible />
              </MemoryRouter>
            </ControllerInfoContext.Provider>
          </Provider>
        </ChurchBibleVersionProvider>
      </GlobalInfoContext.Provider>,
    );

    await waitFor(() => expect(mockedGetChurchDefaultBibleVersion).toHaveBeenCalledWith("church-1"));
    act(() => {
      const selection = store.getState().bible;
      store.dispatch(chapterLoaded({
        requestId: selection.chapterRequestId,
        key: getBibleChapterSelectionKey(selection),
        verses: [{ name: "1", index: 0, text: "NKJV chapter text" }],
      }));
    });
    expect(selectBibleChapterReady(store.getState().bible)).toBe(true);

    await act(async () => {
      resolveDefault({ success: true, defaultBibleVersion: "nlt" });
      await Promise.resolve();
    });

    await waitFor(() => expect(store.getState().bible.version).toBe("nlt"));
    expect(store.getState().bible.verses).toEqual([]);
    expect(selectBibleChapterReady(store.getState().bible)).toBe(false);
    expect(screen.getByRole("button", { name: "Add to outline" })).toBeDisabled();
    expect(screen.queryByText("NKJV chapter text")).not.toBeInTheDocument();
    expect(mockedCreateNewBible).not.toHaveBeenCalled();
  });

  it("keeps a newer chapter response when an older translation request finishes later", async () => {
    let resolveNkjv!: (value: { name: string; index: number; verses: { name: string; index: number; text: string }[] }) => void;
    let resolveEsv!: (value: { name: string; index: number; verses: { name: string; index: number; text: string }[] }) => void;
    mockedGetVerses.mockImplementation(({ version }) => new Promise((resolve) => {
      if (version === "nkjv") resolveNkjv = resolve;
      if (version === "esv") resolveEsv = resolve;
    }));
    jest.useFakeTimers();
    try {
      const store = createBibleStore();
      const bibleDb = {
        get: jest.fn().mockResolvedValue({
          verses: [],
          lastUpdated: new Date(0).toISOString(),
          isFromBibleGateway: false,
        }),
        put: jest.fn(),
      };

      render(
        <Provider store={store}>
          <ControllerInfoContext.Provider value={createMockControllerContext({ bibleDb }) as any}>
            <MemoryRouter initialEntries={["/controller/bible"]}>
              <Bible />
            </MemoryRouter>
          </ControllerInfoContext.Provider>
        </Provider>,
      );

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mockedGetVerses).toHaveBeenCalledWith({ book: "John", chapter: 0, version: "nkjv" });

      act(() => store.dispatch(setVersion("esv")));
      await act(async () => {
        jest.advanceTimersByTime(500);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mockedGetVerses).toHaveBeenCalledWith({ book: "John", chapter: 0, version: "esv" });

      await act(async () => {
        resolveEsv({ name: "3", index: 0, verses: [{ name: "1", index: 0, text: "Current ESV verse" }] });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(selectBibleChapterReady(store.getState().bible)).toBe(true);
      expect(store.getState().bible.verses[0]?.text).toBe("Current ESV verse");

      await act(async () => {
        resolveNkjv({ name: "3", index: 0, verses: [{ name: "1", index: 0, text: "Stale NKJV verse" }] });
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(store.getState().bible.version).toBe("esv");
      expect(store.getState().bible.verses[0]?.text).toBe("Current ESV verse");
      expect(screen.getByText("Current ESV verse")).toBeInTheDocument();
      expect(screen.queryByText("Stale NKJV verse")).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it("uses an in-flight NKJV chapter result after switching away and back", async () => {
    let resolveNkjv!: (value: { name: string; index: number; verses: { name: string; index: number; text: string }[] }) => void;
    mockedGetVerses.mockImplementation(({ version }) => new Promise((resolve) => {
      if (version === "nkjv") resolveNkjv = resolve;
    }));
    jest.useFakeTimers();
    try {
      const store = createBibleStore();
      const bibleDb = {
        get: jest.fn().mockResolvedValue({
          verses: [],
          lastUpdated: new Date(0).toISOString(),
          isFromBibleGateway: false,
        }),
        put: jest.fn(),
      };

      render(
        <Provider store={store}>
          <ControllerInfoContext.Provider value={createMockControllerContext({ bibleDb }) as any}>
            <MemoryRouter initialEntries={["/controller/bible"]}>
              <Bible />
            </MemoryRouter>
          </ControllerInfoContext.Provider>
        </Provider>,
      );

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mockedGetVerses).toHaveBeenCalledTimes(1);
      expect(mockedGetVerses).toHaveBeenCalledWith({ book: "John", chapter: 0, version: "nkjv" });

      act(() => store.dispatch(setVersion("esv")));
      await act(async () => {
        jest.advanceTimersByTime(500);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mockedGetVerses).toHaveBeenCalledWith({ book: "John", chapter: 0, version: "esv" });

      act(() => store.dispatch(setVersion("nkjv")));
      await act(async () => {
        jest.advanceTimersByTime(500);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mockedGetVerses).toHaveBeenCalledTimes(2);
      expect(mockedGetVerses.mock.calls.filter(([request]) => request.version === "nkjv")).toHaveLength(1);

      await act(async () => {
        resolveNkjv({ name: "3", index: 0, verses: [{ name: "1", index: 0, text: "Current NKJV verse" }] });
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(store.getState().bible.version).toBe("nkjv");
      expect(selectBibleChapterReady(store.getState().bible)).toBe(true);
      expect(store.getState().bible.verses[0]?.text).toBe("Current NKJV verse");
      expect(screen.getByText("Current NKJV verse")).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it("retries a chapter after the provider returns no verses", async () => {
    let nkjvAttempts = 0;
    mockedGetVerses.mockImplementation(({ version }) => {
      if (version !== "nkjv") return Promise.resolve(null);
      nkjvAttempts += 1;
      return Promise.resolve(nkjvAttempts === 1 ? null : {
        name: "3",
        index: 0,
        verses: [{ name: "1", index: 0, text: "Retried NKJV verse" }],
      });
    });
    jest.useFakeTimers();
    try {
      const store = createBibleStore();
      const bibleDb = {
        get: jest.fn().mockResolvedValue({
          verses: [],
          lastUpdated: new Date(0).toISOString(),
          isFromBibleGateway: false,
        }),
        put: jest.fn(),
      };
      render(
        <Provider store={store}>
          <ControllerInfoContext.Provider value={createMockControllerContext({ bibleDb }) as any}>
            <MemoryRouter initialEntries={["/controller/bible"]}>
              <Bible />
            </MemoryRouter>
          </ControllerInfoContext.Provider>
        </Provider>,
      );

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(nkjvAttempts).toBe(1);

      act(() => store.dispatch(setVersion("esv")));
      await act(async () => {
        jest.advanceTimersByTime(500);
        await Promise.resolve();
        await Promise.resolve();
      });
      act(() => store.dispatch(setVersion("nkjv")));
      await act(async () => {
        jest.advanceTimersByTime(500);
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(nkjvAttempts).toBe(2);
      expect(selectBibleChapterReady(store.getState().bible)).toBe(true);
      expect(screen.getByText("Retried NKJV verse")).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it("hydrates Bible from routed search and version params", async () => {
    const store = createBibleStore();

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider
          value={createMockControllerContext() as any}
        >
          <MemoryRouter
            initialEntries={["/controller/bible?search=John%203:1&version=NIV"]}
          >
            <Bible />
          </MemoryRouter>
        </ControllerInfoContext.Provider>
      </Provider>
    );

    await waitFor(() => {
      expect(store.getState().bible.searchValues.startVerse).toBe("1");
    });

    const state = store.getState().bible;
    expect(state.version).toBe("niv");
    expect(state.search).toBe("John 3:1");
    expect(state.searchValues.book).toBe("John");
    expect(state.searchValues.chapter).toBe("3");
  });

  it("hydrates a Bible search with a trailing version code", async () => {
    const store = createBibleStore();
    store.dispatch(bibleSlice.actions.setVersion("esv"));

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider
          value={createMockControllerContext() as any}
        >
          <MemoryRouter
            initialEntries={[
              "/controller/bible?search=Psalm%2078%2040-64%20NKJV",
            ]}
          >
            <Bible />
          </MemoryRouter>
        </ControllerInfoContext.Provider>
      </Provider>
    );

    await waitFor(() => {
      expect(store.getState().bible.searchValues.endVerse).toBe("64");
    });

    const state = store.getState().bible;
    expect(state.version).toBe("nkjv");
    expect(state.searchValues.book).toBe("Psalm");
    expect(state.searchValues.chapter).toBe("78");
    expect(state.searchValues.startVerse).toBe("40");
  });

  it("imports multiple Bible references into a review view", async () => {
    const store = createBibleStore();
    mockedLoadBibleChapterVerses.mockImplementation(async () => [
      { name: "16", index: 15, text: "I will ask the Father" },
    ]);

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider
          value={createMockControllerContext() as any}
        >
          <MemoryRouter initialEntries={["/controller/bible"]}>
            <Bible />
          </MemoryRouter>
        </ControllerInfoContext.Provider>
      </Provider>
    );

    expect(
      await submitBulkImport("Main Text: John 14:16-18\nAll NKJV"),
    ).toBeInTheDocument();
    expect(screen.getByText("John 14:16-18 NKJV")).toBeInTheDocument();
    expect(screen.getByText("I will ask the Father")).toBeInTheDocument();
  });

  it("adds selected imported Bible references one at a time", async () => {
    const store = createBibleStore();
    mockedLoadBibleChapterVerses.mockImplementation(async () => [
      { name: "16", index: 15, text: "I will ask the Father" },
    ]);
    mockedCreateBibleItemFromParsedReference
      .mockResolvedValueOnce(
        createMockItem({ _id: "bulk-1", name: "John 14:16-18 NKJV" }),
      )
      .mockResolvedValueOnce(
        createMockItem({ _id: "bulk-2", name: "Acts 1:4-8 NKJV" }),
      );

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider
          value={createMockControllerContext() as any}
        >
          <MemoryRouter initialEntries={["/controller/bible"]}>
            <Bible />
          </MemoryRouter>
        </ControllerInfoContext.Provider>
      </Provider>
    );

    await submitBulkImport("John 14:16-18; Acts 1:4-8\nAll NKJV", 2);
    fireEvent.click(screen.getByRole("button", { name: "Add selected" }));

    await waitFor(() => {
      expect(mockedCreateBibleItemFromParsedReference).toHaveBeenCalledTimes(2);
    });
    expect(mockedCreateBibleItemFromParsedReference).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        parsedRef: expect.objectContaining({
          book: "John",
          chapter: "14",
          verseRange: "16-18",
          version: "nkjv",
        }),
      }),
    );
    expect(mockedCreateBibleItemFromParsedReference).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        parsedRef: expect.objectContaining({
          book: "Acts",
          chapter: "1",
          verseRange: "4-8",
          version: "nkjv",
        }),
      }),
    );
    expect(store.getState().itemList.list).toHaveLength(2);
    await waitFor(() => {
      expect(
        screen.queryByRole("heading", bulkImportReviewHeading),
      ).not.toBeInTheDocument();
    });
    expect(window.sessionStorage.getItem("worshipSync_bibleBulkImport_activeId"))
      .toBeNull();
  });

  it("restores the active import review when returning to the Bible page", async () => {
    const store = createBibleStore();
    const review = {
      id: "review-1",
      createdAt: new Date().toISOString(),
      inputVersion: "nkjv",
      rows: [
        {
          id: "john-14-16-18-nkjv-0",
          book: "John",
          chapter: "14",
          verseRange: "16-18",
          version: "nkjv",
          sourceText: "John 14:16-18",
          status: "ready",
          textPreview: "I will ask the Father",
        },
      ],
    };
    window.sessionStorage.setItem(
      "worshipSync_bibleBulkImport_activeId",
      "review-1",
    );
    window.sessionStorage.setItem(
      "worshipSync_bibleBulkImport_review-1",
      JSON.stringify(review),
    );

    render(
      <Provider store={store}>
        <ControllerInfoContext.Provider
          value={createMockControllerContext() as any}
        >
          <MemoryRouter initialEntries={["/controller/bible"]}>
            <Bible />
          </MemoryRouter>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    expect(
      await screen.findByRole("heading", bulkImportReviewHeading, {
        timeout: 3000,
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("John 14:16-18 NKJV")).toBeInTheDocument();
  });
});
