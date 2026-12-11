import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useContext, useState, type ReactNode } from "react";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import AppEntry from "./AppEntry";
import AuthGate from "../components/AuthGate";
import { GlobalInfoContext } from "../context/globalInfo";
import { createMockGlobalContext } from "../test/mocks";
import { usePwaInstallPrompt } from "../hooks/usePwaInstallPrompt";
import { getAppOs } from "../utils/platform";
import { isCapacitorNative } from "../utils/environment";
import * as platformCapabilities from "../utils/platformCapabilities";
import { isCreateChurchUiEnabled } from "../utils/devFeatures";

jest.mock("../utils/devFeatures", () => ({
  isCreateChurchUiEnabled: jest.fn(() => true),
}));

jest.mock("../utils/environment", () => ({
  ...jest.requireActual("../utils/environment"),
  isElectron: jest.fn(() => false),
  isCapacitorNative: jest.fn(() => false),
}));

jest.mock("../utils/platform", () => ({
  ...jest.requireActual("../utils/platform"),
  getAppOs: jest.fn(() => "windows"),
}));

jest.mock("../utils/githubRelease", () => ({
  getLatestReleaseUrl: jest.fn(
    () => "https://github.com/K-Cheddar/worship-sync/releases/latest",
  ),
  fetchLatestWindowsInstallerUrl: jest.fn(() => Promise.resolve(null)),
  fetchLatestMacInstallerUrl: jest.fn(() => Promise.resolve(null)),
  fetchLatestLinuxInstallerUrl: jest.fn(() => Promise.resolve(null)),
}));

jest.mock("../hooks/usePwaInstallPrompt", () => ({
  usePwaInstallPrompt: jest.fn(),
}));

const mockUsePwaInstallPrompt = jest.mocked(usePwaInstallPrompt);
const mockGetAppOs = jest.mocked(getAppOs);
const mockIsCapacitorNative = jest.mocked(isCapacitorNative);
const mockIsCreateChurchUiEnabled = jest.mocked(isCreateChurchUiEnabled);

const LoginReturnPathProbe = () => {
  const location = useLocation();
  const from = (location.state as {
    from?: { pathname?: string; search?: string; hash?: string };
  } | null)?.from;
  return (
    <div data-testid="login-return-path">
      {`${from?.pathname ?? ""}${from?.search ?? ""}${from?.hash ?? ""}`}
    </div>
  );
};

const ExpiringSessionProvider = ({ children }: { children: ReactNode }) => {
  const [expired, setExpired] = useState(false);
  const context = {
    ...createMockGlobalContext({
      loginState: expired ? "idle" : "success",
      sessionKind: expired ? null : "human",
      bootstrapStatus: "ready",
      authServerStatus: "online",
    }),
    expireSession: () => setExpired(true),
  };

  return (
    <GlobalInfoContext.Provider value={context as any}>
      {children}
    </GlobalInfoContext.Provider>
  );
};

const ExpireSessionButton = () => {
  const context = useContext(GlobalInfoContext) as unknown as {
    expireSession: () => void;
  };
  return (
    <button type="button" onClick={context.expireSession}>
      Expire session
    </button>
  );
};

describe("AppEntry", () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    localStorage.clear();
    mockUsePwaInstallPrompt.mockReturnValue({
      canShowInstall: false,
      installPwa: jest.fn(),
      isStandalone: false,
    });
    mockGetAppOs.mockReturnValue("windows");
    mockIsCapacitorNative.mockReturnValue(false);
    mockIsCreateChurchUiEnabled.mockReturnValue(true);
  });

  it("uses native preparation messaging and hides code pairing", () => {
    mockIsCapacitorNative.mockReturnValue(true);
    jest.spyOn(platformCapabilities, "getPlatformCapabilities").mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("capacitor"),
    );
    render(
      <GlobalInfoContext.Provider
        value={
          createMockGlobalContext({
            loginState: "idle",
            sessionKind: null,
            authServerStatus: "online",
          }) as any
        }
      >
        <MemoryRouter initialEntries={["/"]}>
          <Routes>
            <Route path="/" element={<AppEntry />} />
          </Routes>
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    expect(screen.getByRole("heading", { name: "Keep every part of worship in sync" })).toBeInTheDocument();
    expect(screen.getByText("Song library")).toBeInTheDocument();
    expect(screen.getByText("Service plans and scheduling")).toBeInTheDocument();
    expect(screen.getByText("Live presentation")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Link with code/i })).not.toBeInTheDocument();
    const moreWays = screen.getByRole("region", {
      name: "More ways to get started",
    });
    const setupGrid = within(moreWays).getByTestId("setup-actions");
    expect(setupGrid).toHaveClass("grid-cols-1", "sm:grid-cols-1");
    expect(within(setupGrid).getAllByRole("link")).toHaveLength(1);
    expect(within(moreWays).getByRole("link", { name: "Create church" })).toHaveClass("w-full");
  });

  it("shows the product landing with a header Sign in action", async () => {
    const user = userEvent.setup();
    render(
      <GlobalInfoContext.Provider
        value={
          createMockGlobalContext({
            loginState: "idle",
            sessionKind: null,
            authServerStatus: "online",
          }) as any
        }
      >
        <MemoryRouter initialEntries={["/"]}>
          <Routes>
            <Route path="/" element={<AppEntry />} />
            <Route path="/login" element={<div>Login page</div>} />
          </Routes>
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    expect(
      screen.getByRole("heading", {
        name: "Keep every part of worship in sync",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "What you can do" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Live presentation")).toBeInTheDocument();
    expect(screen.getByText("Service plans and scheduling")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/login",
    );
    expect(
      screen.getByRole("button", { name: /Explore the demo/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Link with code/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Create church/i })).toHaveAttribute(
      "href",
      "/login?createChurch=1",
    );
    const moreWays = screen.getByRole("region", {
      name: "More ways to get started",
    });
    const setupGrid = within(moreWays).getByTestId("setup-actions");
    expect(setupGrid).toHaveClass("grid-cols-1", "sm:grid-cols-2");
    expect(within(setupGrid).getAllByRole("button")).toHaveLength(1);
    expect(within(setupGrid).getAllByRole("link")).toHaveLength(1);
    expect(screen.getByRole("link", { name: /^Support$/i })).toHaveAttribute(
      "href",
      "/support",
    );
    expect(
      screen.getByRole("link", { name: /Privacy Policy/i }),
    ).toHaveAttribute("href", "/privacy");
    expect(
      screen.getByRole("link", { name: /Terms of Service/i }),
    ).toHaveAttribute("href", "/terms");

    await user.click(screen.getByRole("button", { name: /open menu/i }));
    expect(
      screen.getByRole("menuitem", { name: /^Install$/i }),
    ).toBeInTheDocument();
  });

  it("lets Link with code fill the setup area when Create church is unavailable", () => {
    mockIsCreateChurchUiEnabled.mockReturnValue(false);
    render(
      <GlobalInfoContext.Provider
        value={
          createMockGlobalContext({
            loginState: "idle",
            sessionKind: null,
            authServerStatus: "online",
          }) as any
        }
      >
        <MemoryRouter initialEntries={["/"]}>
          <Routes>
            <Route path="/" element={<AppEntry />} />
          </Routes>
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    const moreWays = screen.getByRole("region", {
      name: "More ways to get started",
    });
    const setupGrid = within(moreWays).getByTestId("setup-actions");
    expect(setupGrid).toHaveClass("grid-cols-1", "sm:grid-cols-1");
    expect(within(setupGrid).getAllByRole("button")).toHaveLength(1);
    expect(within(moreWays).getByRole("button", { name: "Link with code" })).toHaveClass("w-full");
    expect(within(moreWays).queryByRole("link", { name: "Create church" })).toBeNull();
  });

  it("keeps a protected destination through session expiration and the sign-in entry", async () => {
    const user = userEvent.setup();
    render(
      <ExpiringSessionProvider>
        <MemoryRouter
          initialEntries={[
            {
              pathname: "/current-service",
              search: "?tab=plan",
              hash: "#item-2",
            },
          ]}
        >
          <Routes>
            <Route
              path="/current-service"
              element={
                <AuthGate allowedKinds={["human", "workstation"]}>
                  <>
                    <div>Current service</div>
                    <ExpireSessionButton />
                  </>
                </AuthGate>
              }
            />
            <Route path="/" element={<AppEntry />} />
            <Route path="/login" element={<LoginReturnPathProbe />} />
          </Routes>
        </MemoryRouter>
      </ExpiringSessionProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Expire session" }));
    await user.click(screen.getByRole("link", { name: "Sign in" }));

    expect(await screen.findByTestId("login-return-path")).toHaveTextContent(
      "/current-service?tab=plan#item-2",
    );
  });

  it("keeps the product landing and shows an offline notice near more ways to get started", () => {
    const refreshAuthBootstrap = jest.fn();
    render(
      <GlobalInfoContext.Provider
        value={
          createMockGlobalContext({
            loginState: "idle",
            sessionKind: null,
            authServerStatus: "offline",
            refreshAuthBootstrap,
          }) as any
        }
      >
        <MemoryRouter initialEntries={["/"]}>
          <Routes>
            <Route path="/" element={<AppEntry />} />
          </Routes>
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    expect(
      screen.getByRole("heading", {
        name: "Keep every part of worship in sync",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "What you can do" }),
    ).toBeInTheDocument();

    const moreWays = screen.getByRole("region", {
      name: "More ways to get started",
    });
    expect(within(moreWays).getByText("Could not reach WorshipSync.")).toBeInTheDocument();
    expect(
      within(moreWays).getByText(
        "Sign-in and device linking need a connection. You can still use the offline demo on this device.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(
      screen.getByRole("button", { name: /Link with code/i }),
    ).toBeDisabled();
    const guestDemo = screen.getByRole("button", { name: /Explore the demo/i });
    expect(guestDemo).toBeInTheDocument();
    expect(guestDemo).not.toBeDisabled();

    fireEvent.click(within(moreWays).getByRole("button", { name: "Try again" }));

    expect(refreshAuthBootstrap).toHaveBeenCalledTimes(1);
  });

  it("shows loading state while retrying offline reconnect", async () => {
    let resolveRefresh: (() => void) | null = null;
    const refreshAuthBootstrap = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRefresh = resolve;
        }),
    );

    render(
      <GlobalInfoContext.Provider
        value={
          createMockGlobalContext({
            loginState: "idle",
            sessionKind: null,
            authServerStatus: "offline",
            refreshAuthBootstrap,
          }) as any
        }
      >
        <MemoryRouter initialEntries={["/"]}>
          <Routes>
            <Route path="/" element={<AppEntry />} />
          </Routes>
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    const tryAgainButton = screen.getByRole("button", { name: "Try again" });
    fireEvent.click(tryAgainButton);

    expect(refreshAuthBootstrap).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("button", { name: "Trying again..." }),
    ).toBeDisabled();

    await act(async () => {
      resolveRefresh?.();
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
    });
  });

  it("explains that a saved session could not be verified when offline", () => {
    localStorage.setItem("loggedIn", "true");

    render(
      <GlobalInfoContext.Provider
        value={
          createMockGlobalContext({
            loginState: "idle",
            sessionKind: null,
            authServerStatus: "offline",
          }) as any
        }
      >
        <MemoryRouter initialEntries={["/"]}>
          <Routes>
            <Route path="/" element={<AppEntry />} />
          </Routes>
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    expect(screen.getByText("Could not verify this device.")).toBeInTheDocument();
    expect(screen.getByText("Reconnect to continue")).toBeInTheDocument();
    expect(
      screen.getByText("This device has a saved sign-in or link."),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "WorshipSync can't verify this device with your church right now. You can retry or use the offline demo on this device.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "What you can do" }),
    ).toBeInTheDocument();
  });

  it("redirects shared workstation from root to /home (matches human Home navigation)", async () => {
    render(
      <GlobalInfoContext.Provider
        value={
          createMockGlobalContext({
            sessionKind: "workstation",
            operatorName: "Alex",
          }) as any
        }
      >
        <MemoryRouter initialEntries={["/"]}>
          <Routes>
            <Route path="/" element={<AppEntry />} />
            <Route
              path="/home"
              element={<div data-testid="home-hub">Home hub</div>}
            />
            <Route
              path="/controller"
              element={<div data-testid="controller">Controller</div>}
            />
          </Routes>
        </MemoryRouter>
      </GlobalInfoContext.Provider>,
    );

    expect(await screen.findByTestId("home-hub")).toBeInTheDocument();
    expect(screen.queryByTestId("controller")).not.toBeInTheDocument();
  });
});
