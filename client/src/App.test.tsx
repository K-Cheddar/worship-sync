import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { Provider } from "react-redux";
import { StrictMode } from "react";
import { configureStore } from "@reduxjs/toolkit";
import App, { AppRoutes } from "./App";
import * as startupDiagnostics from "./utils/startupDiagnostics";
import { isCapacitorNative } from "./utils/environment";
import * as platformCapabilities from "./utils/platformCapabilities";
import { GlobalInfoContext } from "./context/globalInfo";
import { createMockGlobalContext } from "./test/mocks";
import {
  createMemoryRouter,
  MemoryRouter,
  RouterProvider,
} from "react-router-dom";
import { presentationSlice } from "./store/presentationSlice";
import { itemSlice } from "./store/itemSlice";
import { overlaysSlice } from "./store/overlaysSlice";
import { bibleSlice } from "./store/bibleSlice";
import { itemListSlice } from "./store/itemListSlice";
import { itemLibraryUiSlice } from "./store/itemLibraryUiSlice";
import { createItemSlice } from "./store/createItemSlice";
import { preferencesSlice } from "./store/preferencesSlice";
import { itemListsSlice } from "./store/itemListsSlice";
import { mediaItemsSlice } from "./store/mediaSlice";
import { allDocsSlice } from "./store/allDocsSlice";
import { creditsSlice } from "./store/creditsSlice";

let mockBoardPending: Promise<void> | null = null;
const mockControllerWrapperLifecycle = { mount: jest.fn(), unmount: jest.fn() };
let mockBoardControllerPending: Promise<void> | null = null;
const mockIsCapacitorNative = jest.mocked(isCapacitorNative);
const mockGetPlatformCapabilities = jest.spyOn(
  platformCapabilities,
  "getPlatformCapabilities",
);
const mockGlobalManagerMounts = {
  chatProvider: jest.fn(),
  chatWindowHost: jest.fn(),
  routePersistence: jest.fn(),
  displayOutputsSync: jest.fn(),
  controllerProfilesSync: jest.fn(),
  timerManager: jest.fn(),
  rehearsalPlaybackProvider: jest.fn(),
  rehearsalPlayerHost: jest.fn(),
};

jest.mock("./utils/startupDiagnostics", () => {
  const actual = jest.requireActual("./utils/startupDiagnostics");
  return {
    ...actual,
    getStartupDiagnosticMode: jest.fn(() => "normal"),
    recordStartupDiagnostic: jest.fn(),
  };
});

jest.mock("./chat/ChatContext", () => {
  const React = jest.requireActual("react");
  return {
    ChatProvider: ({ children }: { children: ReactNode }) => {
      React.useEffect(() => mockGlobalManagerMounts.chatProvider(), []);
      return React.createElement(React.Fragment, null, children,
        React.createElement("div", { "data-testid": "mock-chat-provider" }));
    },
  };
});
jest.mock("./chat/ChatWindowHost", () => {
  const React = jest.requireActual("react");
  return () => {
    React.useEffect(() => mockGlobalManagerMounts.chatWindowHost(), []);
    return React.createElement("div", { "data-testid": "mock-chat-window-host" });
  };
});
jest.mock("./components/RoutePersistence/RoutePersistence", () => {
  const React = jest.requireActual("react");
  return () => {
    React.useEffect(() => mockGlobalManagerMounts.routePersistence(), []);
    return React.createElement("div", { "data-testid": "mock-route-persistence" });
  };
});
jest.mock("./components/DisplayOutputsSync/DisplayOutputsSync", () => {
  const React = jest.requireActual("react");
  return () => {
    React.useEffect(() => mockGlobalManagerMounts.displayOutputsSync(), []);
    return React.createElement("div", { "data-testid": "mock-display-outputs-sync" });
  };
});
jest.mock("./components/ControllerProfilesSync/ControllerProfilesSync", () => {
  const React = jest.requireActual("react");
  return () => {
    React.useEffect(() => mockGlobalManagerMounts.controllerProfilesSync(), []);
    return React.createElement("div", { "data-testid": "mock-controller-profiles-sync" });
  };
});
jest.mock("./components/TimerManager/TimerManager", () => {
  const React = jest.requireActual("react");
  return () => {
    React.useEffect(() => mockGlobalManagerMounts.timerManager(), []);
    return React.createElement("div", { "data-testid": "mock-timer-manager" });
  };
});
jest.mock("./components/RehearsalPlayer/RehearsalPlaybackContext", () => {
  const React = jest.requireActual("react");
  return {
    RehearsalPlaybackProvider: ({ children }: { children: ReactNode }) => {
      React.useEffect(() => mockGlobalManagerMounts.rehearsalPlaybackProvider(), []);
      return React.createElement(React.Fragment, null, children,
        React.createElement("div", { "data-testid": "mock-rehearsal-playback-provider" }));
    },
  };
});
jest.mock("./components/RehearsalPlayer/RehearsalPlayerHost", () => {
  const React = jest.requireActual("react");
  return () => {
    React.useEffect(() => mockGlobalManagerMounts.rehearsalPlayerHost(), []);
    return React.createElement("div", { "data-testid": "mock-rehearsal-player-host" });
  };
});

// controllerInfo/env use import.meta – replaced by jest.config.cjs moduleNameMapper (__mocks__)

// Mock react-router-dom: use MemoryRouter so useLocation/useNavigate work in tests
jest.mock("react-router-dom", () => {
  const originalModule = jest.requireActual("react-router-dom");
  return {
    ...originalModule,
    HashRouter: originalModule.MemoryRouter,
  };
});

// Create a mock store with initial state
const createMockStore = () => {
  return configureStore({
    reducer: {
      presentation: presentationSlice.reducer,
      item: itemSlice.reducer,
      overlays: overlaysSlice.reducer,
      bible: bibleSlice.reducer,
      itemList: itemListSlice.reducer,
      itemLibraryUi: itemLibraryUiSlice.reducer,
      createItem: createItemSlice.reducer,
      preferences: preferencesSlice.reducer,
      itemLists: itemListsSlice.reducer,
      media: mediaItemsSlice.reducer,
      allDocs: allDocsSlice.reducer,
      credits: creditsSlice.reducer,
    },
    preloadedState: {
      presentation: presentationSlice.getInitialState(),
      item: itemSlice.getInitialState(),
      overlays: overlaysSlice.getInitialState(),
      bible: bibleSlice.getInitialState(),
      itemList: itemListSlice.getInitialState(),
      itemLibraryUi: itemLibraryUiSlice.getInitialState(),
      createItem: createItemSlice.getInitialState(),
      preferences: preferencesSlice.getInitialState(),
      itemLists: itemListsSlice.getInitialState(),
      media: mediaItemsSlice.getInitialState(),
      allDocs: allDocsSlice.getInitialState(),
      credits: creditsSlice.getInitialState(),
    },
  });
};

afterEach(() => {
  jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("normal");
  mockIsCapacitorNative.mockReturnValue(false);
  mockGetPlatformCapabilities.mockReturnValue(
    platformCapabilities.resolvePlatformCapabilities("desktop-browser"),
  );
  Object.values(mockGlobalManagerMounts).forEach((mount) => mount.mockClear());
});

// Mock GSAP and its plugins
jest.mock("gsap", () => ({
  registerPlugin: jest.fn(),
  ticker: {
    lagSmoothing: jest.fn(),
  },
}));

jest.mock("@gsap/react", () => ({
  useGSAP: jest.fn(),
}));

jest.mock("gsap/ScrollToPlugin", () => ({
  ScrollToPlugin: {},
}));

// Mock Cloudinary
jest.mock("@cloudinary/react", () => ({
  CloudinaryContext: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  Image: () => <div>Cloudinary Image</div>,
}));

jest.mock("@cloudinary/url-gen", () => ({
  Cloudinary: jest.fn(),
}));

jest.mock("@cloudinary/url-gen/actions/resize", () => ({
  fill: jest.fn(),
}));

// Mock the components to avoid testing their internal logic
jest.mock("./pages/Home", () => {
  const React = jest.requireActual("react");
  const { useLocation } = jest.requireActual("react-router-dom");
  return () => {
    const location = useLocation();
    const message = location.state?.platformFeatureUnavailable?.message;
    return React.createElement(
      React.Fragment,
      null,
      React.createElement("div", { "data-testid": "home-page" }, "Home Page"),
      typeof message === "string"
        ? React.createElement("p", { role: "status" }, message)
        : null,
    );
  };
});
jest.mock("./pages/SongLibrary", () => () => (
  <div data-testid="song-library-page">Song Library</div>
));
jest.mock("./pages/AppEntry", () => () => (
  <div data-testid="app-entry-page">App Entry Page</div>
));
jest.mock("./pages/Controller/Controller", () => () => (
  <div data-testid="controller-page">Controller Page</div>
));
jest.mock("./pages/OverlayController/OverlayController", () => () => (
  <div data-testid="overlay-controller-page">Overlay Controller Page</div>
));
jest.mock("./pages/Projector", () => () => (
  <div data-testid="projector-page">Projector Page</div>
));
jest.mock("./pages/Monitor", () => () => (
  <div data-testid="monitor-page">Monitor Page</div>
));
jest.mock("./pages/Stream", () => () => (
  <div data-testid="stream-page">Stream Page</div>
));
jest.mock("./pages/Login", () => () => (
  <div data-testid="login-page">Sign in</div>
));
jest.mock("./pages/Credits", () => () => (
  <div data-testid="credits-page">Credits Page</div>
));
jest.mock("./pages/ProjectorFull", () => () => (
  <div data-testid="projector-full-page">Projector Full Page</div>
));
jest.mock("./pages/CreditsEditor/CreditsEditor", () => () => (
  <div data-testid="credits-editor-page">Credits Editor Page</div>
));
jest.mock("./pages/BoardController", () => () => {
  if (mockBoardControllerPending) throw mockBoardControllerPending;
  return <div data-testid="board-controller-page">Board Controller Page</div>;
});
jest.mock("./pages/BoardDisplay", () => () => (
  <div data-testid="board-display-page">Board Display Page</div>
));
jest.mock("./pages/BoardPage", () => () => (
  <div data-testid="board-page">Board Page</div>
));
jest.mock("./pages/BoardPresent", () => () => {
  if (mockBoardPending) throw mockBoardPending;
  return <div data-testid="board-present-page">Board Present Page</div>;
});
jest.mock("./pages/WorkstationPair", () => () => (
  <div data-testid="workstation-pair-page">Workstation Pair Page</div>
));
jest.mock("./pages/WorkstationOperator", () => () => (
  <div data-testid="workstation-operator-page">Workstation Operator Page</div>
));
jest.mock("./pages/InviteAccept", () => () => (
  <div data-testid="invite-accept-page">Invite Accept Page</div>
));
jest.mock("./pages/PasswordReset", () => () => (
  <div data-testid="password-reset-page">Password Reset Page</div>
));
jest.mock("./pages/RecoveryConfirm", () => () => (
  <div data-testid="recovery-confirm-page">Recovery Confirm Page</div>
));
jest.mock("./pages/Account", () => () => (
  <div data-testid="account-page">Account Page</div>
));
jest.mock("./pages/Teams/TeamsAndServices", () => () => (
  <div data-testid="teams-page">Teams Page</div>
));

// Mock the context providers (value shape from shared mocks)
jest.mock("./context/globalInfo", () => {
  const React = require("react");
  const { createMockGlobalContext } = require("./test/mocks");
  const mockValue = createMockGlobalContext({
    user: "Demo",
    database: "demo",
    firebaseDb: undefined,
  });
  const GlobalInfoContext = React.createContext(mockValue);
  return {
    __esModule: true,
    GlobalInfoContext,
    default: ({ children }: { children: React.ReactNode }) => (
      <GlobalInfoContext.Provider value={mockValue}>
        {children}
      </GlobalInfoContext.Provider>
    ),
  };
});

jest.mock("./ControllerContextWrapper", () => {
  const React = require("react");
  const { Outlet, useNavigate } = require("react-router-dom");
  const MockControllerContextWrapper = ({ children }: { children?: React.ReactNode }) => {
    const navigate = useNavigate();
    React.useEffect(() => {
      mockControllerWrapperLifecycle.mount();
      return () => mockControllerWrapperLifecycle.unmount();
    }, []);
    return <><button type="button" data-testid="go-to-board-controller" onClick={() => navigate("/boards/controller")}>Open board controller</button>{children ?? <Outlet />}</>;
  };
  return { __esModule: true, default: MockControllerContextWrapper };
});

describe("App Component", () => {
  it("opens native presentation controller deep links", async () => {
    mockIsCapacitorNative.mockReturnValue(true);
    mockGetPlatformCapabilities.mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("capacitor"),
    );
    render(
      <GlobalInfoContext.Provider value={createMockGlobalContext({ bootstrapStatus: "ready" })}>
        <MemoryRouter initialEntries={["/controller/outline"]}>
          <AppRoutes />
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    expect(await screen.findByTestId("controller-page")).toBeInTheDocument();
  });

  it("keeps the shared Song Library route available on native", async () => {
    mockIsCapacitorNative.mockReturnValue(true);
    mockGetPlatformCapabilities.mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("capacitor"),
    );
    render(
      <GlobalInfoContext.Provider value={createMockGlobalContext({ bootstrapStatus: "ready" })}>
        <MemoryRouter initialEntries={["/song-library"]}>
          <AppRoutes />
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    expect(await screen.findByTestId("song-library-page")).toBeInTheDocument();
  });

  it("keeps the shared controller lifetime mounted when navigating into Board controller", async () => {
    mockControllerWrapperLifecycle.mount.mockClear();
    mockControllerWrapperLifecycle.unmount.mockClear();
    render(
      <GlobalInfoContext.Provider value={createMockGlobalContext({ bootstrapStatus: "ready" })}>
        <MemoryRouter initialEntries={["/controller"]}><AppRoutes /></MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    expect(await screen.findByTestId("controller-page")).toBeInTheDocument();
    expect(mockControllerWrapperLifecycle.mount).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("go-to-board-controller"));
    expect(await screen.findByTestId("board-controller-page")).toBeInTheDocument();
    expect(mockControllerWrapperLifecycle.mount).toHaveBeenCalledTimes(1);
    expect(mockControllerWrapperLifecycle.unmount).not.toHaveBeenCalled();
  });

  afterEach(() => {
    mockBoardPending = null;
    mockBoardControllerPending = null;
  });

  it("keeps the actual route Suspense fallback empty while a display chunk is pending", async () => {
    let finish!: () => void;
    mockBoardPending = new Promise<void>((resolve) => { finish = resolve; });
    const { container } = render(
      <GlobalInfoContext.Provider value={createMockGlobalContext({ bootstrapStatus: "ready" })}>
        <MemoryRouter initialEntries={["/boards/present/alias?outputId=main"]}>
          <AppRoutes />
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );
    // Flush the actual lazy import before checking its suspended fallback.
    // eslint-disable-next-line testing-library/no-unnecessary-act
    await act(async () => {});
    expect(container).toBeEmptyDOMElement();
    await act(async () => { mockBoardPending = null; finish(); });
    expect(screen.getByTestId("board-present-page")).toBeInTheDocument();
  });

  it.each(["/home", "/controller"])("uses the shared app startup screen on %s", (path) => {
    render(
      <GlobalInfoContext.Provider value={createMockGlobalContext({ bootstrapStatus: "loading" })}>
        <MemoryRouter initialEntries={[path]}><AppRoutes /></MemoryRouter>
      </GlobalInfoContext.Provider>,
    );
    expect(screen.getByText("Getting WorshipSync ready")).toBeInTheDocument();
    expect(screen.getByText("Preparing your workspace…")).toBeInTheDocument();
    expect(document.body.style.backgroundColor).toBe("rgb(43, 53, 68)");
  });

  it("shows regular application routes in normal diagnostic mode", async () => {
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("normal");
    render(
      <GlobalInfoContext.Provider value={createMockGlobalContext({ bootstrapStatus: "ready" })}>
        <MemoryRouter initialEntries={["/home"]}><AppRoutes /></MemoryRouter>
      </GlobalInfoContext.Provider>,
    );
    expect(await screen.findByTestId("home-page")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Startup diagnostics" })).not.toBeInTheDocument();
    expect(startupDiagnostics.recordStartupDiagnostic).toHaveBeenCalledWith(
      "route",
      "changed",
      { route: "home" },
    );
  });

  it("locks operator routes in replication-only mode and explains its isolation scope", () => {
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("replication-only");
    expect(startupDiagnostics.getStartupDiagnosticMode()).toBe("replication-only");
    expect(startupDiagnostics.shouldShowStartupDiagnosticsPanel("replication-only", "/controller")).toBe(true);
    render(
      <GlobalInfoContext.Provider value={createMockGlobalContext({ bootstrapStatus: "ready" })}>
        <MemoryRouter initialEntries={["/controller"]}><AppRoutes /></MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    expect(screen.getByRole("heading", { name: "Startup diagnostics" })).toBeInTheDocument();
    expect(screen.getByText(/without the item-cache subscriber, Bible database, or app managers/)).toBeInTheDocument();
    expect(screen.getByLabelText("Test mode")).toHaveValue("replication-only");
    expect(screen.queryByLabelText(/Estimate document payload sizes/)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    expect(screen.queryByTestId("controller-page")).not.toBeInTheDocument();
  });

  it("locks isolated display routes without painting an opaque stream background", () => {
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("content-only");
    const { container } = render(
      <GlobalInfoContext.Provider value={createMockGlobalContext({ bootstrapStatus: "ready" })}>
        <MemoryRouter initialEntries={["/stream"]}><AppRoutes /></MemoryRouter>
      </GlobalInfoContext.Provider>,
    );
    expect(screen.getByTestId("startup-diagnostics-display-lock")).toHaveClass("bg-transparent");
    expect(screen.queryByTestId("stream-page")).not.toBeInTheDocument();
    expect(container).not.toHaveTextContent("Startup diagnostics");
    expect(document.body.style.backgroundColor).toBe("transparent");
  });

  it("keeps the shared startup screen visible while the initial lazy route loads", async () => {
    let finish!: () => void;
    mockBoardControllerPending = new Promise<void>((resolve) => { finish = resolve; });
    const loadingContext = createMockGlobalContext({
      bootstrapStatus: "loading",
      loginState: "loading",
    });
    const { rerender } = render(
      <StrictMode>
        <GlobalInfoContext.Provider value={loadingContext}>
          <MemoryRouter initialEntries={["/boards/controller"]}>
            <AppRoutes />
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </StrictMode>,
    );

    expect(screen.getByText("Getting WorshipSync ready")).toBeInTheDocument();

    rerender(
      <StrictMode>
        <GlobalInfoContext.Provider
          value={createMockGlobalContext({ bootstrapStatus: "ready", loginState: "success" })}
        >
          <MemoryRouter initialEntries={["/boards/controller"]}>
            <AppRoutes />
          </MemoryRouter>
        </GlobalInfoContext.Provider>
      </StrictMode>,
    );
    // The route module resolves, then the mocked route holds on its own promise.
    const initialFallback = await screen.findByTestId("route-chunk-splash");

    expect(initialFallback).toHaveClass("route-chunk-splash--initial");
    expect(screen.getByText("Getting WorshipSync ready")).toBeInTheDocument();
    expect(screen.getByText("Preparing your workspace…")).toBeInTheDocument();

    await act(async () => { mockBoardControllerPending = null; finish(); });
    expect(await screen.findByTestId("board-controller-page")).toBeInTheDocument();
  });

  it("keeps the delayed splash reveal for a quick normal lazy-route navigation", async () => {
    let finish!: () => void;
    mockBoardControllerPending = new Promise<void>((resolve) => { finish = resolve; });
    const router = createMemoryRouter(
      [{ path: "*", element: <AppRoutes /> }],
      { initialEntries: ["/home"] },
    );
    render(
      <GlobalInfoContext.Provider value={createMockGlobalContext()}>
        <RouterProvider router={router} />
      </GlobalInfoContext.Provider>,
    );
    expect(screen.getByTestId("home-page")).toBeInTheDocument();

    await act(async () => {
      await router.navigate("/boards/controller", { flushSync: true });
    });
    const routeFallback = await screen.findByTestId("route-chunk-splash");

    expect(routeFallback).toHaveClass("route-chunk-splash");
    expect(routeFallback).not.toHaveClass(
      "route-chunk-splash--initial",
    );
    expect(screen.getByText("Getting WorshipSync ready")).toBeInTheDocument();

    await act(async () => { mockBoardControllerPending = null; finish(); });
    expect(await screen.findByTestId("board-controller-page")).toBeInTheDocument();
  });

  it("retains offline guidance during bootstrap instead of rotating loading copy", () => {
    render(
      <GlobalInfoContext.Provider
        value={createMockGlobalContext({
          bootstrapStatus: "loading",
          authServerStatus: "offline",
          authServerRetryCount: 2,
        })}
      >
        <MemoryRouter initialEntries={["/home"]}>
          <AppRoutes />
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    expect(screen.getByText(/Trying again \(attempt 2\)/)).toBeInTheDocument();
    expect(screen.queryByText("Getting WorshipSync ready")).not.toBeInTheDocument();
  });
  it.each(["human", "display", "workstation"].flatMap((sessionKind) =>
    ["/stream", "/stream-info", "/projector", "/projector-full", "/monitor", "/credits", "/boards/display"]
      .map((route) => ({ sessionKind, route })),
  ))(
    "keeps $route authentication transparent for $sessionKind sessions",
    ({ sessionKind, route }) => {
      const { container } = render(
        <GlobalInfoContext.Provider value={createMockGlobalContext({ bootstrapStatus: "loading", sessionKind })}>
          <MemoryRouter initialEntries={[`${route}?outputId=main`]}>
            <AppRoutes />
          </MemoryRouter>
        </GlobalInfoContext.Provider>,
      );
      expect(container.textContent).toBe("");
      expect(screen.queryByAltText("")).toBeNull();
      expect(document.body.style.backgroundColor).toBe("transparent");
    },
  );
  const renderApp = () => {
    const store = createMockStore();
    return render(
      <Provider store={store}>
        <App />
      </Provider>,
    );
  };

  test("renders without crashing", () => {
    renderApp();
  });

  test("skips application-wide consumers in replication-only diagnostic mode", () => {
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("replication-only");
    jest.mocked(startupDiagnostics.recordStartupDiagnostic).mockClear();
    renderApp();

    expect(startupDiagnostics.recordStartupDiagnostic).toHaveBeenCalledWith(
      "manager",
      "app-global-managers.skipped",
      expect.objectContaining({
        chat: false,
        chatWindowHost: false,
        routePersistence: false,
        displayOutputsSync: false,
        controllerProfilesSync: false,
        timerManager: false,
        rehearsalPlaybackProvider: false,
        rehearsalPlayerHost: false,
      }),
    );
    expect(startupDiagnostics.recordStartupDiagnostic).not.toHaveBeenCalledWith(
      "manager",
      "app-global-managers.mounted",
      expect.anything(),
    );
  });

  test("does not render or mount application-wide managers in replication-only mode", () => {
    jest.mocked(startupDiagnostics.getStartupDiagnosticMode).mockReturnValue("replication-only");
    renderApp();

    [
      "mock-chat-provider",
      "mock-chat-window-host",
      "mock-route-persistence",
      "mock-display-outputs-sync",
      "mock-controller-profiles-sync",
      "mock-timer-manager",
      "mock-rehearsal-playback-provider",
      "mock-rehearsal-player-host",
    ].forEach((marker) => expect(screen.queryByTestId(marker)).not.toBeInTheDocument());
    Object.values(mockGlobalManagerMounts).forEach((mount) => expect(mount).not.toHaveBeenCalled());
  });

  test("renders app entry page by default", () => {
    renderApp();
    expect(screen.getByTestId("app-entry-page")).toBeInTheDocument();
  });

  test.each(["capacitor", "pwa", "desktop-browser", "mobile-browser", "electron"] as const)(
    "mounts the shared rehearsal player host on %s",
    (surface) => {
      mockIsCapacitorNative.mockReturnValue(surface === "capacitor");
      mockGetPlatformCapabilities.mockReturnValue(
        platformCapabilities.resolvePlatformCapabilities(surface),
      );
      renderApp();

      expect(screen.getByTestId("mock-rehearsal-playback-provider")).toBeInTheDocument();
      expect(screen.getByTestId("mock-rehearsal-player-host")).toBeInTheDocument();
      expect(mockGlobalManagerMounts.rehearsalPlaybackProvider).toHaveBeenCalled();
      expect(mockGlobalManagerMounts.rehearsalPlayerHost).toHaveBeenCalled();
      expect(startupDiagnostics.recordStartupDiagnostic).toHaveBeenCalledWith(
        "manager",
        "app-global-managers.mounted",
        expect.objectContaining({ rehearsalPlaybackProvider: true, rehearsalPlayerHost: true }),
      );
    },
  );

  test("keeps native navigation registries ready and defers live presentation managers", () => {
    mockIsCapacitorNative.mockReturnValue(true);
    mockGetPlatformCapabilities.mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("capacitor"),
    );
    renderApp();

    expect(screen.getByTestId("mock-display-outputs-sync")).toBeInTheDocument();
    expect(screen.getByTestId("mock-controller-profiles-sync")).toBeInTheDocument();
    expect(screen.queryByTestId("mock-timer-manager")).not.toBeInTheDocument();
    expect(screen.getByTestId("mock-rehearsal-player-host")).toBeInTheDocument();
    expect(screen.getByTestId("mock-rehearsal-playback-provider")).toBeInTheDocument();
    expect(mockGlobalManagerMounts.displayOutputsSync).toHaveBeenCalled();
    expect(mockGlobalManagerMounts.controllerProfilesSync).toHaveBeenCalled();
    expect(mockGlobalManagerMounts.timerManager).not.toHaveBeenCalled();
    expect(mockGlobalManagerMounts.rehearsalPlaybackProvider).toHaveBeenCalled();
    expect(mockGlobalManagerMounts.rehearsalPlayerHost).toHaveBeenCalled();
  });
});
