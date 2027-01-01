import { render, screen, fireEvent, waitFor, act, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { BrowserRouter } from "react-router-dom";
import CreditsEditor from "../CreditsEditor";
import { configureStore } from "@reduxjs/toolkit";
import { ControllerInfoContext } from "../../../context/controllerInfo";
import { GlobalInfoContext } from "../../../context/globalInfo";
import { ToastProvider } from "../../../context/toastContext";
import { creditsSlice } from "../../../store/creditsSlice";
import { itemListsSlice } from "../../../store/itemListsSlice";
import { overlaysSlice } from "../../../store/overlaysSlice";
import { getCreditsDocId } from "../../../types";
import undoable from "redux-undo";
import {
  createMockControllerContext,
  createMockGlobalContext,
  createMockPouchDB,
} from "../../../test/mocks";
import { SLOW_STARTUP_MESSAGE_DELAY_MS } from "../../../constants";
import { isCapacitorNative } from "../../../utils/environment";
import * as platformCapabilities from "../../../utils/platformCapabilities";

// controllerInfo uses import.meta – replaced by jest.config.cjs moduleNameMapper (__mocks__)
// ResizeObserver – setupTests.ts

// Mock the components and hooks
jest.mock("../../../containers/Credits/Credits", () => () => (
  <div data-testid="credits-preview">Credits Preview</div>
));
jest.mock("../../../containers/Credits/CreditsEditor", () => ({
  __esModule: true,
  default: ({ className }: { className?: string }) => (
    <div data-testid="credits-editor" className={className}>
      Credits Editor
    </div>
  ),
}));
jest.mock(
  "../../../containers/Toolbar/ToolbarElements/UserSection",
  () => () => <div data-testid="user-section">User Section</div>,
);
jest.mock("../../../containers/Toolbar/ToolbarElements/Undo", () => () => (
  <div data-testid="undo">Undo</div>
));
jest.mock("firebase/database", () => ({
  ref: jest.fn(),
  onValue: jest.fn(),
  set: jest.fn(),
}));

interface RootState {
  credits: ReturnType<typeof creditsSlice.reducer>;
  overlays: ReturnType<typeof overlaysSlice.reducer>;
  itemLists: ReturnType<typeof itemListsSlice.reducer>;
}

const outlineSeed = { _id: "outline-1", name: "Test Outline" };

const mockPouchDB = createMockPouchDB({
  allDocs: jest.fn().mockResolvedValue({ rows: [] }),
  get: jest.fn().mockImplementation((id: string) => {
    if (id === "ItemLists") {
      return Promise.resolve({
        itemLists: [outlineSeed],
        activeList: outlineSeed,
      });
    }
    if (id === "outline-1") {
      return Promise.resolve({ overlays: [] });
    }
    if (id === getCreditsDocId("outline-1")) {
      return Promise.resolve({
        _id: id,
        outlineId: "outline-1",
        creditIds: [],
        docType: "credits",
      });
    }
    return Promise.reject({ name: "not_found" });
  }),
});
const mockControllerContext = createMockControllerContext({ db: mockPouchDB });
const mockGlobalContext = createMockGlobalContext();

// Mock redux hooks (must export createAsyncThunk - itemSlice imports it via store)
jest.mock("../../../hooks/reduxHooks", () => {
  const { createAsyncThunk } = require("@reduxjs/toolkit");
  const { creditsSlice } = require("../../../store/creditsSlice");
  const { itemListsSlice } = require("../../../store/itemListsSlice");
  const { overlaysSlice } = require("../../../store/overlaysSlice");
  const { preferencesSlice } = require("../../../store/preferencesSlice");
  let mockDispatch = jest.fn();

  const mockState = {
    undoable: {
      present: {
        preferences: {
          ...preferencesSlice.getInitialState(),
        },
        credits: {
          ...creditsSlice.getInitialState(),
          list: [
            { id: "1", heading: "Sabbath School", text: "" },
            { id: "2", heading: "Welcome", text: "" },
            { id: "3", heading: "Call to Praise", text: "" },
            { id: "4", heading: "Invocation", text: "" },
            { id: "5", heading: "Reading of the Word", text: "" },
            { id: "6", heading: "Intercessory Prayer", text: "" },
            { id: "7", heading: "Offertory", text: "" },
            { id: "8", heading: "Special Song", text: "" },
            { id: "9", heading: "Sermon", text: "" },
            { id: "10", heading: "Technical Director", text: "" },
            { id: "11", heading: "Production Coordinators", text: "" },
            { id: "12", heading: "Audio Engineers", text: "" },
            { id: "13", heading: "Camera Operators", text: "" },
            { id: "14", heading: "Graphics", text: "" },
          ],
          isLoading: false,
        },
        itemLists: {
          ...itemListsSlice.getInitialState(),
          currentLists: [{ _id: "outline-1", name: "Test Outline" }],
          activeList: { _id: "outline-1", name: "Test Outline" },
          selectedList: { _id: "outline-1", name: "Test Outline" },
          isInitialized: true,
        },
        overlays: {
          ...overlaysSlice.getInitialState(),
          list: [
            { id: "1", name: "Test Overlay", event: "sabbath school" },
            { id: "2", name: "Welcome Overlay", event: "welcome" },
            { id: "3", name: "Praise Overlay", event: "call to praise" },
            { id: "4", name: "Invocation Overlay", event: "invocation" },
            { id: "5", name: "Reading Overlay", event: "reading" },
            { id: "6", name: "Prayer Overlay", event: "intercessor" },
            { id: "7", name: "Offertory Overlay", event: "offertory" },
            { id: "8", name: "Special Overlay", event: "special" },
            { id: "9", name: "Sermon Overlay", event: "sermon" },
          ],
        },
      },
    },
  };

  return {
    useDispatch: () => mockDispatch,
    useSelector: (selector: any) => selector(mockState),
    createAsyncThunk,
    __setMockDispatch: (dispatch: any) => {
      mockDispatch = dispatch;
    },
    __getMockState: () => mockState,
  };
});

describe("CreditsEditor", () => {
  const mockGetPlatformCapabilities = jest.spyOn(
    platformCapabilities,
    "getPlatformCapabilities",
  );
  let mockDispatch: jest.Mock;
  let mockStore: ReturnType<typeof configureStore>;

  const renderWithProviders = (component: React.ReactElement) => {
    return render(
      <Provider store={mockStore}>
        <ControllerInfoContext.Provider
          value={mockControllerContext as React.ComponentProps<
            typeof ControllerInfoContext.Provider
          >["value"]}
        >
          <GlobalInfoContext.Provider value={mockGlobalContext}>
            <ToastProvider>
              <BrowserRouter>{component}</BrowserRouter>
            </ToastProvider>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(isCapacitorNative).mockReturnValue(false);
    mockGetPlatformCapabilities.mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("desktop-browser"),
    );
    mockDispatch = jest.fn();
    require("../../../hooks/reduxHooks").__setMockDispatch(mockDispatch);

    // Create the mock store with initial state
    const mockState = require("../../../hooks/reduxHooks").__getMockState();

    mockStore = configureStore({
      reducer: {
        undoable: undoable(
          (state: RootState = mockState.undoable.present, action) => {
            return {
              ...state,
              credits: creditsSlice.reducer(state.credits, action),
              overlays: overlaysSlice.reducer(state.overlays, action),
              itemLists: itemListsSlice.reducer(state.itemLists, action),
            };
          },
          {
            filter: () => true,
          },
        ),
      },
    });

    // Set up the mock selector to return the initial state
    jest
      .spyOn(require("../../../hooks/reduxHooks"), "useSelector")
      .mockImplementation((selector: any) => selector(mockState));
  });

  it("renders the editor and preview sections", () => {
    renderWithProviders(<CreditsEditor />);

    expect(screen.getByTestId("credits-editor")).toBeInTheDocument();
    expect(screen.getByTestId("credits-preview")).toBeInTheDocument();
  });

  it("navigates directly to Home from the menu", async () => {
    const user = userEvent.setup();
    renderWithProviders(<CreditsEditor />);

    await user.click(screen.getByRole("button", { name: /open menu/i }));
    await user.click(await screen.findByRole("menuitem", { name: "Home" }));

    expect(window.location.pathname).toBe("/home");
  });

  it("shows loading state when dbProgress is not 100", () => {
    const contextWithLoading = {
      ...mockControllerContext,
      dbProgress: 50,
    };

    render(
      <Provider store={mockStore}>
        <ControllerInfoContext.Provider
          value={contextWithLoading as React.ComponentProps<
            typeof ControllerInfoContext.Provider
          >["value"]}
        >
          <GlobalInfoContext.Provider value={mockGlobalContext}>
            <ToastProvider>
              <BrowserRouter>
                <CreditsEditor />
              </BrowserRouter>
            </ToastProvider>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    // Check for the loading overlay (dbProgress may be undefined if context is mocked globally)
    const loadingOverlay = screen.getByTestId("controller-loading-overlay");
    expect(loadingOverlay).toBeInTheDocument();
    expect(loadingOverlay).toHaveClass(
      "bg-homepage-canvas/85",
      "backdrop-blur-[2px]",
    );
    expect(screen.getByRole("img", { name: "WorshipSync" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Getting WorshipSync ready" }))
      .toBeInTheDocument();
    expect(loadingOverlay).toHaveTextContent("50% complete");
  });

  it("offers retry during a slow Credits Editor startup", () => {
    jest.useFakeTimers();
    try {
      const contextWithLoading = {
        ...mockControllerContext,
        dbProgress: 7,
        startupInfo: {
          stage: "connecting-to-server" as const,
          startedAt: Date.now(),
          lastMeaningfulActivityAt: Date.now(),
          failure: null,
        },
        connectionStatus: { status: "connecting" as const, retryCount: 0 },
      };

      render(
        <Provider store={mockStore}>
          <ControllerInfoContext.Provider
            value={contextWithLoading as React.ComponentProps<
              typeof ControllerInfoContext.Provider
            >["value"]}
          >
            <GlobalInfoContext.Provider value={mockGlobalContext}>
              <ToastProvider>
                <BrowserRouter>
                  <CreditsEditor />
                </BrowserRouter>
              </ToastProvider>
            </GlobalInfoContext.Provider>
          </ControllerInfoContext.Provider>
        </Provider>,
      );

      act(() => {
        jest.advanceTimersByTime(SLOW_STARTUP_MESSAGE_DELAY_MS);
      });

      expect(screen.getByText(/reported progress for a while/)).toBeInTheDocument();
      expect(screen.getByRole("img", { name: "WorshipSync" })).toBeInTheDocument();
      expect(screen.getByText("7% complete")).toBeInTheDocument();
      const retryButton = screen.getByRole("button", { name: "Retry startup" });
      const inertContent = screen.getByTestId("credits-editor-content");
      expect(inertContent).toHaveAttribute("inert");
      expect(within(inertContent).queryByRole("button", { name: "Retry startup" })).toBeNull();
      expect(retryButton).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it("toggles preview mode on mobile", async () => {
    renderWithProviders(<CreditsEditor />);

    const previewTab = screen.getByRole("tab", { name: "Preview" });
    const editorTab = screen.getByRole("tab", { name: "Editor" });

    // Initially both sections should be visible
    expect(screen.getByTestId("credits-editor")).toBeVisible();
    expect(screen.getByTestId("credits-preview")).toBeVisible();

    // Radix TabsTrigger selects on pointer down (not click alone in jsdom).
    fireEvent.mouseDown(previewTab, { button: 0 });
    await waitFor(() => {
      expect(screen.getByTestId("credits-editor")).toHaveClass("max-md:hidden");
    });

    fireEvent.mouseDown(editorTab, { button: 0 });
    await waitFor(() => {
      expect(screen.getByTestId("credits-preview-container")).toHaveClass(
        "max-md:hidden",
      );
    });
  });

  it("updates transition and credits scenes", async () => {
    const user = userEvent.setup();
    renderWithProviders(<CreditsEditor />);

    const menuButton = screen.getByRole("button", { name: /open menu/i });
    await user.click(menuButton);
    const settingsItem = await screen.findByRole("menuitem", {
      name: /settings/i,
    });
    await user.click(settingsItem);

    const transitionInput = await screen.findByRole("textbox", {
      name: /transition scene:/i,
    });
    const creditsInput = screen.getByRole("textbox", {
      name: /credits scene:/i,
    });

    fireEvent.change(transitionInput, { target: { value: "New Transition" } });
    await waitFor(() => {
      expect(mockDispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: expect.stringContaining("credits/setTransitionScene"),
          payload: "New Transition",
        }),
      );
    });

    fireEvent.change(creditsInput, { target: { value: "New Credits" } });
    await waitFor(() => {
      expect(mockDispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: expect.stringContaining("credits/setCreditsScene"),
          payload: "New Credits",
        }),
      );
    });
  });

  it("keeps Credits Editor and supported controller shortcuts available on native", async () => {
    jest.mocked(isCapacitorNative).mockReturnValue(true);
    mockGetPlatformCapabilities.mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("capacitor"),
    );
    const user = userEvent.setup();
    renderWithProviders(<CreditsEditor />);

    expect(screen.getByTestId("credits-editor")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /open menu/i }));
    expect(screen.getByRole("menuitem", { name: /Presentation Controller/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Overlay Controller/i })).toBeInTheDocument();
  });


  it("handles database errors gracefully", async () => {
    const rejectingGet = jest.fn().mockRejectedValue({ name: "not_found" });
    const contextWithError = {
      ...mockControllerContext,
      db: {
        ...mockPouchDB,
        get: rejectingGet,
      },
    };

    render(
      <Provider store={mockStore}>
        <ControllerInfoContext.Provider
          value={contextWithError as React.ComponentProps<
            typeof ControllerInfoContext.Provider
          >["value"]}
        >
          <GlobalInfoContext.Provider value={mockGlobalContext}>
            <ToastProvider>
              <BrowserRouter>
                <CreditsEditor />
              </BrowserRouter>
            </ToastProvider>
          </GlobalInfoContext.Provider>
        </ControllerInfoContext.Provider>
      </Provider>,
    );

    // Component should render without crashing when db.get rejects (e.g. not_found).
    // Full error path (dispatch initiateCreditsList([]), db.put) runs when context is provided;
    // here we assert the component settles and the editor is visible.
    await waitFor(
      () => {
        expect(screen.getByTestId("credits-editor")).toBeInTheDocument();
      },
      { timeout: 3000 },
    );
    expect(screen.getByTestId("credits-preview")).toBeInTheDocument();
  });
});
