/* eslint-disable testing-library/no-node-access -- Compare the launcher SVG path data to verify shared icon identity. */
import { act, fireEvent, render as rtlRender, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Home from "../Home";
import More from "../More";
import { PAGE_APPEARANCES } from "../pageAppearances";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { GlobalInfoContext } from "../../context/globalInfo";
import {
  createMockControllerContext,
  createMockGlobalContext,
} from "../../test/mocks";
import { usePwaInstallPrompt } from "../../hooks/usePwaInstallPrompt";
import {
  PendingRouteNavigationProvider,
  PendingRouteReady,
} from "../../hooks/usePendingRouteNavigation";
import { getAppOs } from "../../utils/platform";
import { isCapacitorNative } from "../../utils/environment";
import * as authApi from "../../api/auth";
import {
  controllerProfilesSlice,
  reorderControllerProfiles,
  setControllerProfilesForChurch,
} from "../../store/controllerProfilesSlice";
import { displayOutputsSlice, setDisplayOutputsForChurch } from "../../store/displayOutputsSlice";
import {
  getDefaultControllerProfileDescription,
  getDefaultControllerProfiles,
} from "../../utils/controllerProfiles";
import { getDefaultDisplayOutputs } from "../../utils/displayOutputs";
import type { ServiceTime } from "../../types";
import { calendarDateInTimeZone } from "../../utils/teamScheduleOccurrences";
import { getHomeNavigationCacheKey, readHomeNavigationMetadata, writeHomeNavigationMetadata } from "../home/homeNavigationCache";
import {
  acknowledgeHomeFeatureHint,
  hasAcknowledgedHomeFeatureHint,
  writeHomePreferences,
} from "../home/homeShortcutPreference";
import * as platformCapabilities from "../../utils/platformCapabilities";

jest.mock("../pageAppearances", () => {
  const actual = jest.requireActual<typeof import("../pageAppearances")>("../pageAppearances");
  const { AlarmClock } = jest.requireActual<typeof import("lucide-react")>("lucide-react");
  return {
    ...actual,
    PAGE_APPEARANCES: Object.fromEntries(
      Object.keys(actual.PAGE_APPEARANCES).map((key) => [key, {
        icon: AlarmClock,
        iconColorClass: `test-appearance-${key}`,
      }]),
    ),
  };
});

jest.mock("../../containers/Toolbar/ToolbarElements/UserSection", () => () => (
  <div>User</div>
));

jest.mock("../../context/churchServiceTimeZone", () => ({
  ...jest.requireActual<typeof import("../../context/churchServiceTimeZone")>("../../context/churchServiceTimeZone"),
  useChurchServiceTimeZone: () => ({ status: "ready", timeZone: "America/New_York", isConfigured: true }),
}));

jest.mock("../../utils/environment", () => ({
  ...jest.requireActual("../../utils/environment"),
  isElectron: jest.fn(() => false),
  isCapacitorNative: jest.fn(() => false),
  getApiBasePath: jest.fn(() => "/"),
}));

// Home reads the OS through the platform capability layer. `isMobileBrowser` /
// `isIosBrowser` stay real so the user-agent set by each test still drives them.
jest.mock("../../utils/platform", () => ({
  ...jest.requireActual("../../utils/platform"),
  getAppOs: jest.fn(() => "windows"),
}));

jest.mock("../../utils/githubRelease", () => ({
  getLatestReleaseUrl: jest.fn(
    () => "https://github.com/K-Cheddar/worship-sync/releases/latest",
  ),
  fetchLatestWindowsInstallerUrl: jest.fn(() => Promise.resolve(null)),
  fetchLatestMacInstallerUrl: jest.fn(() => Promise.resolve(null)),
  fetchLatestLinuxInstallerUrl: jest.fn(() => Promise.resolve(null)),
  fetchLatestAndroidRelease: jest.fn(() => Promise.resolve({ status: "none" })),
}));

jest.mock("../../hooks/usePwaInstallPrompt", () => ({
  usePwaInstallPrompt: jest.fn(),
}));

const mockUsePwaInstallPrompt = jest.mocked(usePwaInstallPrompt);
const mockGetAppOs = jest.mocked(getAppOs);
const mockIsCapacitorNative = jest.mocked(isCapacitorNative);
const mockGetPlatformCapabilities = jest.spyOn(
  platformCapabilities,
  "getPlatformCapabilities",
);
const originalUserAgent = window.navigator.userAgent;
const originalInnerWidth = window.innerWidth;
const originalMatchMedia = window.matchMedia;

const setHomeViewport = (width: number) => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: jest.fn((query: string) => ({
      matches: query === "(max-width: 1023px)" && width <= 1023,
      media: query,
      onchange: null,
      addListener: jest.fn(),
      removeListener: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    })),
  });
};

type HomeStoreOptions = {
  profiles?: ReturnType<typeof getDefaultControllerProfiles>;
  profilesLoaded?: boolean;
  displayOutputs?: ReturnType<typeof getDefaultDisplayOutputs>;
  displayOutputsLoaded?: boolean;
  services?: ServiceTime[];
  servicesInitialized?: boolean;
};

const createHomeStore = (options: HomeStoreOptions = {}) =>
  configureStore({
    reducer: {
      controllerProfiles: controllerProfilesSlice.reducer,
      displayOutputs: displayOutputsSlice.reducer,
      undoable: (state = { present: { preferences: { scrollbarWidth: 0 }, serviceTimes: {
        list: options.services ?? [],
        isInitialized: options.servicesInitialized ?? false,
      } } }) => state,
    },
    preloadedState: {
      controllerProfiles: {
        list: options.profiles ?? getDefaultControllerProfiles(),
        isLoaded: options.profilesLoaded ?? true,
        syncedChurchId: options.profilesLoaded === false ? null : "church-1",
        remoteRevision: 0,
      },
      displayOutputs: {
        list: options.displayOutputs ?? getDefaultDisplayOutputs(),
        isLoaded: options.displayOutputsLoaded ?? true,
        syncedChurchId: options.displayOutputsLoaded === false ? null : "church-1",
      },
      undoable: { present: { preferences: { scrollbarWidth: 0 }, serviceTimes: {
        list: options.services ?? [],
        isInitialized: options.servicesInitialized ?? false,
      } } },
    },
  });

const render = (
  ui: ReactElement,
  options: HomeStoreOptions = {},
) => {
  const store = createHomeStore(options);
  const wrap = (node: ReactElement) => (
    <Provider store={store}>{node}</Provider>
  );
  const view = rtlRender(wrap(ui));
  return {
    store,
    ...view,
    rerender: (node: ReactElement) => view.rerender(wrap(node)),
  };
};

const HomeLocationProbe = () => {
  const location = useLocation();
  return <output data-testid="home-location-state">{JSON.stringify(location.state)}</output>;
};

const HomePathProbe = () => {
  const location = useLocation();
  return <output data-testid="home-location-path">{location.pathname}</output>;
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

const homeWithGlobalContext = (globalInfo: unknown) => (
  <MemoryRouter initialEntries={["/home"]}>
    <GlobalInfoContext.Provider value={globalInfo as any}>
      <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
        <Home />
        <HomeLocationProbe />
      </ControllerInfoContext.Provider>
    </GlobalInfoContext.Provider>
  </MemoryRouter>
);

const renderHomeWithGlobalOverrides = (overrides: Record<string, unknown> = {}) =>
  render(homeWithGlobalContext(createMockGlobalContext(overrides)));

const homeWithTeamsNavigationContext = (globalInfo: unknown) => (
  <MemoryRouter initialEntries={["/home"]}>
    <PendingRouteNavigationProvider>
      <GlobalInfoContext.Provider value={globalInfo as any}>
        <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
          <Home />
          <HomePathProbe />
          <PendingRouteReady routePath="/teams-and-services/groups" />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>
    </PendingRouteNavigationProvider>
  </MemoryRouter>
);

const moreWithGlobalContext = (globalInfo: unknown) => (
  <MemoryRouter initialEntries={["/more"]}>
    <GlobalInfoContext.Provider value={globalInfo as any}>
      <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
        <More />
      </ControllerInfoContext.Provider>
    </GlobalInfoContext.Provider>
  </MemoryRouter>
);

const renderMoreWithGlobalOverrides = (overrides: Record<string, unknown> = {}) =>
  render(moreWithGlobalContext(createMockGlobalContext(overrides)));

const openHomeHubMenu = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: /open menu/i }));
};

/** Radix submenu clicks are unreliable with user-event in JSDOM; use native click events. */
const fireClickInstallSubmenuItem = (label: RegExp) => {
  fireEvent.click(screen.getByRole("menuitem", { name: /^Install$/i }));
  fireEvent.click(screen.getByRole("menuitem", { name: label }));
};

const setUserAgent = (userAgent: string) => {
  Object.defineProperty(window.navigator, "userAgent", {
    configurable: true,
    value: userAgent,
  });
};

const setVisibleElementLayout = () => jest.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(
  () => [{ width: 80, height: 44 } as DOMRect] as unknown as DOMRectList,
);

const homePreferenceIdentity = {
  loginState: "success",
  sessionKind: "human",
  churchId: "church-1",
  userId: "test-user-id",
  hostId: "test-host",
};

describe("Home", () => {
  beforeEach(() => {
    localStorage.clear();
    setUserAgent(originalUserAgent);
    // Reset alongside the user agent; the iPad case sets it and it would
    // otherwise leak into later tests as a false iPadOS signal.
    Object.defineProperty(window.navigator, "maxTouchPoints", {
      configurable: true,
      value: 0,
    });
    mockUsePwaInstallPrompt.mockReturnValue({
      canShowInstall: false,
      installPwa: jest.fn(),
      isStandalone: false,
    });
    mockGetAppOs.mockReturnValue("windows");
    mockIsCapacitorNative.mockReturnValue(false);
    mockGetPlatformCapabilities.mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("desktop-browser"),
    );
  });

  afterEach(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
    Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: originalMatchMedia });
  });

  it("keeps Home focused on the dashboard and exposes the shared All tools route on desktop", () => {
    setHomeViewport(1440);
    render(homeWithTeamsNavigationContext(createMockGlobalContext()));

    expect(screen.getByTestId("home-quick-access")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Management" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Controllers" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "All tools", hidden: true })).toHaveAttribute("href", "/more");
    expect(screen.queryByTestId("display-outputs-details")).not.toBeInTheDocument();
  });

  it("shows a compact customization hint on an eligible first visit", async () => {
    setHomeViewport(390);
    const layoutSpy = setVisibleElementLayout();
    try {
      renderHomeWithGlobalOverrides();
      const hint = await screen.findByRole("group", { name: "Make it yours" });

      expect(within(hint).getAllByText(/shortcuts and sections that matter to you/i)).toHaveLength(2);
      expect(within(hint).getByText(/mobile navigation/i)).toBeInTheDocument();
      expect(hint).toHaveClass("w-[min(22rem,calc(100vw-3rem))]");
      expect(within(hint).getByRole("button", { name: "Got it" })).toBeInTheDocument();
    } finally {
      layoutSpy.mockRestore();
    }
  });

  it("anchors the desktop hint below the Customize control with end alignment", async () => {
    setHomeViewport(1440);
    const layoutSpy = setVisibleElementLayout();
    try {
      renderHomeWithGlobalOverrides();
      const hint = await screen.findByRole("group", { name: "Make it yours" });
      expect(hint).toHaveAttribute("data-side", "bottom");
      expect(hint).toHaveAttribute("data-align", "end");
      expect(within(hint).getAllByText(/shortcuts and sections that matter to you/i)[0]).toHaveClass("hidden");
    } finally {
      layoutSpy.mockRestore();
    }
  });

  it("does not show the hint while authentication preferences are unresolved", async () => {
    const layoutSpy = setVisibleElementLayout();
    try {
      renderHomeWithGlobalOverrides({ bootstrapStatus: "loading" });
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByRole("group", { name: "Make it yours" })).not.toBeInTheDocument();
    } finally {
      layoutSpy.mockRestore();
    }
  });

  it("does not show the hint after acknowledgement or an explicit home customization", async () => {
    const layoutSpy = setVisibleElementLayout();
    try {
      acknowledgeHomeFeatureHint(homePreferenceIdentity, "home-customization-v1");
      const { unmount } = renderHomeWithGlobalOverrides();
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByRole("group", { name: "Make it yours" })).not.toBeInTheDocument();
      expect(hasAcknowledgedHomeFeatureHint(homePreferenceIdentity, "home-customization-v1")).toBe(true);
      unmount();
    } finally {
      layoutSpy.mockRestore();
    }

    localStorage.clear();
    writeHomePreferences(homePreferenceIdentity, ["service-plans"], ["home", "more"]);
    const secondLayoutSpy = setVisibleElementLayout();
    try {
      renderHomeWithGlobalOverrides();
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByRole("group", { name: "Make it yours" })).not.toBeInTheDocument();
    } finally {
      secondLayoutSpy.mockRestore();
    }
  });

  it("dismisses and persists the hint while Customize opens its existing dialog", async () => {
    const layoutSpy = setVisibleElementLayout();
    const user = userEvent.setup();
    try {
      const { unmount } = renderHomeWithGlobalOverrides();
      await screen.findByRole("group", { name: "Make it yours" });
      await user.click(screen.getByRole("button", { name: "Customize" }));

      expect(screen.getByRole("dialog", { name: "Customize Home" })).toBeInTheDocument();
      expect(screen.queryByRole("group", { name: "Make it yours" })).not.toBeInTheDocument();
      expect(hasAcknowledgedHomeFeatureHint(homePreferenceIdentity, "home-customization-v1")).toBe(true);
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("group", { name: "Make it yours" })).not.toBeInTheDocument();
      unmount();
      renderHomeWithGlobalOverrides();
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByRole("group", { name: "Make it yours" })).not.toBeInTheDocument();
    } finally {
      layoutSpy.mockRestore();
    }
  });

  it("loads the shared dashboard data once on desktop layouts", async () => {
    setHomeViewport(1440);
    const plansRequest = jest.spyOn(authApi, "listServicePlans").mockResolvedValue({ success: true, servicePlans: [] });
    const assignmentsRequest = jest.spyOn(authApi, "getMyTeamAssignments").mockResolvedValue({ success: true, member: null, occurrences: [] });
    try {
      renderHomeWithGlobalOverrides();
      await act(async () => { await Promise.resolve(); });
      expect(plansRequest).toHaveBeenCalledTimes(1);
      expect(assignmentsRequest).toHaveBeenCalledTimes(1);
    } finally {
      plansRequest.mockRestore();
      assignmentsRequest.mockRestore();
    }
  });

  it("keeps navigation usable while optional service and assignment requests load, then distinguishes no upcoming service", async () => {
    setHomeViewport(390);
    const planRequest = deferred<Awaited<ReturnType<typeof authApi.listServicePlans>>>();
    const assignmentRequest = deferred<Awaited<ReturnType<typeof authApi.getMyTeamAssignments>>>();
    const plansRequest = jest.spyOn(authApi, "listServicePlans").mockReturnValue(planRequest.promise);
    const assignmentsRequest = jest.spyOn(authApi, "getMyTeamAssignments").mockReturnValue(assignmentRequest.promise);
    try {
      render(homeWithGlobalContext(createMockGlobalContext({
        role: "member",
        access: "none",
        controllerAccess: "none",
        canViewTeams: false,
        canViewServices: true,
        permissions: { teams: "none", services: "view", teamScopes: {} },
      })), { services: [], servicesInitialized: true });

      expect(screen.getByRole("heading", { name: "Quick access" })).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "What's happening" })).toBeInTheDocument();
      expect(await screen.findByRole("status", { name: "Loading upcoming service information" })).toBeInTheDocument();
      expect(await screen.findByRole("status", { name: "Loading assignment information" })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "No upcoming service scheduled" })).not.toBeInTheDocument();
      expect(screen.getByRole("navigation", { name: "Primary navigation" })).toBeInTheDocument();

      await act(async () => {
        planRequest.resolve({ success: true, servicePlans: [] });
        assignmentRequest.resolve({ success: true, member: null, occurrences: [] });
      });
      expect(await screen.findByRole("heading", { name: "No upcoming service scheduled" })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Needs attention" })).not.toBeInTheDocument();
      expect(plansRequest).toHaveBeenCalledTimes(1);
      expect(assignmentsRequest).toHaveBeenCalledTimes(1);
    } finally {
      plansRequest.mockRestore();
      assignmentsRequest.mockRestore();
    }
  });

  it("reports optional service and assignment failures as unavailable instead of absent", async () => {
    setHomeViewport(390);
    const plansRequest = jest.spyOn(authApi, "listServicePlans").mockRejectedValue(new Error("offline"));
    const assignmentsRequest = jest.spyOn(authApi, "getMyTeamAssignments").mockRejectedValue(new Error("offline"));
    try {
      render(homeWithGlobalContext(createMockGlobalContext({
        role: "member",
        access: "none",
        controllerAccess: "none",
        canViewTeams: false,
        canViewServices: true,
        permissions: { teams: "none", services: "view", teamScopes: {} },
      })), {
        services: [{ id: "community", name: "Community gathering", timerType: "countdown", reccurence: "one_time", dateTimeISO: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() }],
        servicesInitialized: true,
      });

      expect(await screen.findByText(/Plan details are temporarily unavailable/)).toBeInTheDocument();
      expect(await screen.findByText(/Your assignments are temporarily unavailable/)).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "No upcoming service scheduled" })).not.toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Needs attention" })).not.toBeInTheDocument();
    } finally {
      plansRequest.mockRestore();
      assignmentsRequest.mockRestore();
    }
  });

  it("does not request personal assignments for shared workstation sessions", () => {
    setHomeViewport(390);
    const assignmentsRequest = jest.spyOn(authApi, "getMyTeamAssignments").mockResolvedValue({
      success: true,
      member: null,
      occurrences: [],
    });
    try {
      renderHomeWithGlobalOverrides({
        loginState: "success",
        sessionKind: "workstation",
        permissions: { teams: "none", services: "view", teamScopes: {} },
        canViewTeams: false,
        canViewServices: true,
        canEditServices: false,
      });

      expect(assignmentsRequest).not.toHaveBeenCalled();
      expect(screen.queryByText(/assignment information/i)).not.toBeInTheDocument();
    } finally {
      assignmentsRequest.mockRestore();
    }
  });

  it("keeps upcoming unanswered assignments discoverable in What's happening", async () => {
    setHomeViewport(390);
    const user = userEvent.setup();
    const assignments = Array.from({ length: 5 }, (_, index) => {
      const startsAt = new Date(Date.now() + (45 + index * 30) * 24 * 60 * 60 * 1000).toISOString();
      return {
        occurrenceId: `pending-${index}`,
        name: `Service ${index + 1}`,
        serviceIds: [`service-${index}`],
        date: calendarDateInTimeZone(new Date(startsAt), "America/New_York"),
        startsAt,
        serving: [{
          memberId: "me",
          name: "Volunteer",
          isMe: true,
          isPrimary: true,
          response: "pending" as const,
          scheduleId: `schedule-${index}`,
          teamId: "worship",
          teamName: "Worship",
          positionId: `position-${index}`,
          positionName: `Position ${index + 1}`,
          columnKey: `column-${index}`,
        }],
        plan: null,
      };
    });
    const plansRequest = jest.spyOn(authApi, "listServicePlans").mockResolvedValue({ success: true, servicePlans: [] });
    const assignmentsRequest = jest.spyOn(authApi, "getMyTeamAssignments").mockResolvedValue({
      success: true,
      member: null,
      serviceTimeZone: "America/New_York",
      occurrences: assignments as never,
    });
    const responseRequest = jest.spyOn(authApi, "respondToMyAssignment").mockResolvedValue({ success: true, response: "accepted" });
    try {
      renderHomeWithGlobalOverrides({ permissions: { teams: "view", services: "view", teamScopes: {} } });
      expect(await screen.findByRole("heading", { name: "What's happening" })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Needs attention" })).not.toBeInTheDocument();
      expect(await screen.findAllByRole("button", { name: /Accept Position/ })).toHaveLength(3);
      expect(screen.getAllByRole("button", { name: /Decline Position/ })).toHaveLength(3);
      expect(screen.getByText("2 more assignments need a response.")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "View my schedule" })).toHaveAttribute("href", "/my-schedule");
      expect(screen.getByRole("link", { name: "Open Service 1 in My Schedule" })).toBeInTheDocument();
      expect(assignmentsRequest).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole("button", { name: /Accept Position 1/ }));
      expect(responseRequest).toHaveBeenCalledTimes(1);
      expect(responseRequest).toHaveBeenCalledWith("church-1", {
        scheduleId: "schedule-0",
        occurrenceId: "pending-0",
        cellKey: "column-0",
        response: "accepted",
      });
      expect(await screen.findByText("Accepted")).toBeInTheDocument();
      expect(assignmentsRequest).toHaveBeenCalledTimes(1);
    } finally {
      plansRequest.mockRestore();
      assignmentsRequest.mockRestore();
      responseRequest.mockRestore();
    }
  });

  it("checks an uncertain response without submitting it again and offers a read-only retry", async () => {
    setHomeViewport(390);
    const user = userEvent.setup();
    const startsAt = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
    const occurrence = {
      occurrenceId: "schedule-occurrence",
      name: "Sunday worship",
      serviceIds: ["sunday"],
      date: calendarDateInTimeZone(new Date(startsAt), "America/New_York"),
      startsAt,
      serving: [{
        memberId: "me", name: "Volunteer", isMe: true, isPrimary: true, response: "pending" as const,
        scheduleId: "schedule-1", teamId: "worship", teamName: "Worship", positionId: "keys",
        positionName: "Keys", columnKey: "keys-cell",
      }],
      plan: null,
    };
    const plansRequest = jest.spyOn(authApi, "listServicePlans").mockResolvedValue({ success: true, servicePlans: [] });
    const assignmentsRequest = jest.spyOn(authApi, "getMyTeamAssignments")
      .mockResolvedValueOnce({ success: true, member: null, occurrences: [occurrence] as never })
      .mockResolvedValueOnce({
        success: true,
        member: null,
        occurrences: [{ ...occurrence, serving: [{ ...occurrence.serving[0], response: "declined" as const }] }] as never,
        assignmentVerification: { status: "assigned", response: "declined", scheduleId: "schedule-1" },
      })
      .mockResolvedValueOnce({
        success: true,
        member: null,
        occurrences: [{ ...occurrence, serving: [{ ...occurrence.serving[0], response: "declined" as const }] }] as never,
        assignmentVerification: { status: "assigned", response: "declined", scheduleId: "schedule-1" },
      });
    const responseRequest = jest.spyOn(authApi, "respondToMyAssignment").mockRejectedValue(new Error("connection closed"));
    try {
      renderHomeWithGlobalOverrides({ permissions: { teams: "none", services: "view", teamScopes: {} }, canViewTeams: false });
      await user.click(await screen.findByRole("button", { name: /Accept Keys/ }));
      expect(await screen.findByText("Your saved response for Keys for Sunday worship is Declined. We did not change it to accept.")).toBeInTheDocument();
      expect(assignmentsRequest).toHaveBeenCalledTimes(2);
      expect(assignmentsRequest).toHaveBeenLastCalledWith("church-1", {
        occurrenceId: "schedule-occurrence", scheduleId: "schedule-1", verificationCellKey: "keys-cell", summary: true,
      });
      expect(responseRequest).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole("button", { name: /Retry refresh for your response to Keys/ }));
      expect(await screen.findByText("Declined")).toBeInTheDocument();
      expect(screen.queryByText("Your saved response for Keys for Sunday worship is Declined. We did not change it to accept.")).not.toBeInTheDocument();
      expect(assignmentsRequest).toHaveBeenCalledTimes(3);
      expect(responseRequest).toHaveBeenCalledTimes(1);
    } finally {
      plansRequest.mockRestore();
      assignmentsRequest.mockRestore();
      responseRequest.mockRestore();
    }
  });
  it("shows the nearest plan and the user's own assignment, then removes the plan card after service access is reduced", async () => {
    setHomeViewport(390);
    const serviceStartsAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const assignmentStartsAt = new Date(Date.now() + 36 * 60 * 60 * 1000).toISOString();
    const serviceDate = calendarDateInTimeZone(new Date(serviceStartsAt), "America/New_York");
    const planKey = `sabbath@${serviceDate}`;
    const plansRequest = jest.spyOn(authApi, "listServicePlans").mockResolvedValue({
      success: true,
      servicePlans: [{ planKey, serviceId: "sabbath", date: serviceDate, startsAt: serviceStartsAt, name: "Next Sabbath" }],
    });
    const assignmentsRequest = jest.spyOn(authApi, "getMyTeamAssignments").mockResolvedValue({
      success: true,
      member: null,
      serviceTimeZone: "America/New_York",
      occurrences: [
        {
          occurrenceId: "others-first",
          name: "Someone Else's Service",
          serviceIds: ["sabbath"],
          date: assignmentStartsAt.slice(0, 10),
          startsAt: new Date(Date.now() + 25 * 60 * 60 * 1000).toISOString(),
          serving: [{ isMe: false, positionName: "Singer" }],
        },
        {
          occurrenceId: "my-next-service",
          name: "My Assigned Service",
          serviceIds: ["other-service"],
          date: assignmentStartsAt.slice(0, 10),
          startsAt: assignmentStartsAt,
          serving: [{ isMe: true, positionName: "Keys" }],
        },
      ] as never,
    });
    const currentContext = createMockGlobalContext({
      permissions: { teams: "edit", services: "view", teamScopes: {} },
      canViewServices: true,
    });

    try {
      const view = render(homeWithGlobalContext(currentContext), {
        services: [{
          id: "sabbath",
          name: "Sabbath",
          timerType: "countdown",
          reccurence: "one_time",
          dateTimeISO: serviceStartsAt,
        }],
        servicesInitialized: true,
      });
      expect(await screen.findByRole("heading", { name: "Sabbath" })).toBeInTheDocument();
      expect(screen.getByText("Sabbath")).toBeInTheDocument();
      expect(await screen.findByText("My Assigned Service")).toBeInTheDocument();
      expect(screen.queryByText("Someone Else's Service")).not.toBeInTheDocument();
      expect(screen.getByText("Keys")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("link", { name: /Open plan/i }));
      await waitFor(() => expect(screen.getByTestId("home-location-state")).toHaveTextContent(
        JSON.stringify({ openServicePlan: { churchId: "church-1", planKey } }),
      ));

      view.rerender(homeWithGlobalContext(createMockGlobalContext({
        role: "member",
        permissions: { teams: "none", services: "none", teamScopes: {} },
        canViewTeams: false,
        canViewServices: false,
      })));
      await waitFor(() => expect(screen.queryByRole("heading", { name: "Sabbath" })).not.toBeInTheDocument());
      expect(plansRequest).toHaveBeenCalledTimes(1);
      expect(assignmentsRequest).toHaveBeenCalledTimes(2);
    } finally {
      plansRequest.mockRestore();
      assignmentsRequest.mockRestore();
    }
  });

  it("shows scheduled service information without offering a nonexistent plan action", async () => {
    setHomeViewport(390);
    const serviceStartsAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const plansRequest = jest.spyOn(authApi, "listServicePlans").mockResolvedValue({ success: true, servicePlans: [] });
    const assignmentsRequest = jest.spyOn(authApi, "getMyTeamAssignments").mockResolvedValue({ success: true, member: null, occurrences: [] });
    try {
      render(homeWithGlobalContext(createMockGlobalContext({
        role: "member",
        access: "none",
        controllerAccess: "none",
        canViewTeams: false,
        canViewServices: true,
        permissions: { teams: "none", services: "view", teamScopes: {} },
      })), {
        services: [{ id: "community", name: "Community gathering", timerType: "countdown", reccurence: "one_time", dateTimeISO: serviceStartsAt }],
        servicesInitialized: true,
      });

      const heading = await screen.findByRole("heading", { name: "Community gathering" });
      const serviceCard = heading.closest("section");
      expect(serviceCard).not.toBeNull();
      expect(await within(serviceCard!).findByText("No service plan has been saved for this service yet.")).toBeInTheDocument();
      expect(within(serviceCard!).queryByRole("link", { name: /Open plan|Open Viewer|Open Workspace/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: /No upcoming service scheduled/i })).not.toBeInTheDocument();
      expect(plansRequest).toHaveBeenCalledTimes(1);
      expect(assignmentsRequest).toHaveBeenCalledTimes(1);
    } finally {
      plansRequest.mockRestore();
      assignmentsRequest.mockRestore();
    }
  });

  it("shows a known upcoming occurrence while plan details load and keeps generic Workspace in Quick access", async () => {
    setHomeViewport(390);
    const serviceStartsAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const planRequest = deferred<Awaited<ReturnType<typeof authApi.listServicePlans>>>();
    const plansRequest = jest.spyOn(authApi, "listServicePlans").mockReturnValue(planRequest.promise);
    const assignmentsRequest = jest.spyOn(authApi, "getMyTeamAssignments").mockResolvedValue({ success: true, member: null, occurrences: [] });
    try {
      render(homeWithGlobalContext(createMockGlobalContext({
        role: "admin",
        access: "full",
        controllerAccess: "full",
        canViewTeams: true,
        canViewServices: true,
        canEditServices: true,
        permissions: { teams: "edit", services: "edit", teamScopes: {} },
      })), {
        services: [{ id: "community", name: "Community gathering", timerType: "countdown", reccurence: "one_time", dateTimeISO: serviceStartsAt }],
        servicesInitialized: true,
      });

      const serviceHeading = await screen.findByRole("heading", { name: "Community gathering" });
      const serviceCard = serviceHeading.closest("section");
      expect(serviceCard).not.toBeNull();
      expect(within(serviceCard!).getByText("Checking plan details…")).toBeInTheDocument();
      expect(within(serviceCard!).queryByRole("link", { name: /Open Workspace/ })).not.toBeInTheDocument();
      expect(within(serviceCard!).queryByRole("link", { name: /Open plan/ })).not.toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Current Service Workspace" })).toHaveAttribute("href", "/current-service");
      expect(screen.queryByText("No service plan has been saved for this service yet.")).not.toBeInTheDocument();

      await act(async () => planRequest.resolve({ success: true, servicePlans: [] }));
      expect(await screen.findByText("No service plan has been saved for this service yet.")).toBeInTheDocument();
      expect(within(serviceCard!).queryByRole("link", { name: /Open Workspace|Open plan/ })).not.toBeInTheDocument();
    } finally {
      plansRequest.mockRestore();
      assignmentsRequest.mockRestore();
    }
  });

  it("combines a service with the user's own pending, accepted, declined, and shadow responsibilities", async () => {
    setHomeViewport(390);
    const user = userEvent.setup();
    const serviceStartsAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const serviceDate = calendarDateInTimeZone(new Date(serviceStartsAt), "America/New_York");
    const planKey = `group:combined@${serviceDate}`;
    const plansRequest = jest.spyOn(authApi, "listServicePlans").mockResolvedValue({
      success: true,
      servicePlans: [{ planKey, serviceId: "early", serviceIds: ["early", "late"], groupId: "combined", date: serviceDate, startsAt: serviceStartsAt, name: "Combined plan" }],
    });
    const assignmentId = "my-combined-assignment";
    const assignmentsRequest = jest.spyOn(authApi, "getMyTeamAssignments").mockResolvedValue({
      success: true,
      member: null,
      serviceTimeZone: "America/New_York",
      occurrences: [{
        occurrenceId: assignmentId,
        name: "Early Service & Late Service",
        serviceIds: ["late", "early"],
        date: serviceDate,
        startsAt: serviceStartsAt,
        plan: null,
        serving: [
          { memberId: "me", name: "Me", isMe: true, isPrimary: true, response: "pending", scheduleId: "schedule", teamId: "worship", teamName: "Worship", positionId: "keys", positionName: "Keys", columnKey: "keys" },
          { memberId: "me", name: "Me", isMe: true, isPrimary: true, response: "accepted", scheduleId: "schedule", teamId: "worship", teamName: "Worship", positionId: "vocals", positionName: "Vocals", columnKey: "vocals" },
          { memberId: "me", name: "Me", isMe: true, isPrimary: true, response: "declined", scheduleId: "schedule", teamId: "media", teamName: "Media", positionId: "audio", positionName: "Audio", columnKey: "audio" },
          { memberId: "me", name: "Me", isMe: true, isPrimary: false, scheduleId: "schedule", teamId: "media", teamName: "Media", positionId: "monitor", positionName: "Monitor", columnKey: "monitor" },
          { memberId: "other", name: "Teammate", isMe: false, isPrimary: true, scheduleId: "schedule", teamId: "media", teamName: "Media", positionId: "stream", positionName: "Stream", columnKey: "stream", response: "declined" },
        ],
      }] as never,
    });
    const responseRequest = jest.spyOn(authApi, "respondToMyAssignment").mockResolvedValue({ success: true, response: "accepted" });
    try {
      render(homeWithGlobalContext(createMockGlobalContext({
        permissions: { teams: "view", services: "view", teamScopes: {} },
        canViewTeams: true,
        canViewServices: true,
      })), {
        services: [
          { id: "early", name: "Early Service", timerType: "countdown", reccurence: "one_time", dateTimeISO: serviceStartsAt, serviceGroupId: "combined" },
          { id: "late", name: "Late Service", timerType: "countdown", reccurence: "one_time", dateTimeISO: serviceStartsAt, serviceGroupId: "combined" },
        ],
        servicesInitialized: true,
      });

      const serviceHeading = await screen.findByRole("heading", { name: /Early Service.*Late Service/ });
      const serviceCard = serviceHeading.closest("section");
      expect(serviceCard).not.toBeNull();
      expect(screen.getAllByRole("heading", { name: /Early Service.*Late Service/ })).toHaveLength(1);
      expect(await within(serviceCard!).findByText("Keys")).toBeInTheDocument();
      expect(within(serviceCard!).getByText("Awaiting response")).toBeInTheDocument();
      expect(within(serviceCard!).getByText("Vocals")).toBeInTheDocument();
      expect(within(serviceCard!).getByText("Accepted")).toBeInTheDocument();
      expect(within(serviceCard!).getByText("Audio")).toBeInTheDocument();
      expect(within(serviceCard!).getByText("Declined")).toBeInTheDocument();
      expect(within(serviceCard!).getByText("Monitor")).toBeInTheDocument();
      expect(within(serviceCard!).getByText("Shadow assignment")).toBeInTheDocument();
      expect(within(serviceCard!).queryByText("Stream")).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: /Open Early Service & Late Service in My Schedule/ })).not.toBeInTheDocument();
      expect(within(serviceCard!).getByRole("link", { name: "Open plan" })).toHaveAttribute("href", "/teams-and-services/services");
      expect(within(serviceCard!).getByRole("link", { name: "My assignment" })).toHaveAttribute("href", "/my-schedule");

      await user.click(within(serviceCard!).getByRole("button", { name: /Accept Keys/ }));
      expect(responseRequest).toHaveBeenCalledWith("church-1", {
        scheduleId: "schedule", occurrenceId: assignmentId, cellKey: "keys", response: "accepted",
      });
      expect(within(serviceCard!).getAllByText("Accepted")).toHaveLength(2);

      await user.click(within(serviceCard!).getByRole("link", { name: "My assignment" }));
      await waitFor(() => expect(screen.getByTestId("home-location-state")).toHaveTextContent(JSON.stringify({
        openOccurrenceId: assignmentId, openScheduleId: "schedule",
      })));
      await user.click(within(serviceCard!).getByRole("link", { name: "Open plan" }));
      await waitFor(() => expect(screen.getByTestId("home-location-state")).toHaveTextContent(JSON.stringify({ openServicePlan: { churchId: "church-1", planKey } })));
      expect(plansRequest).toHaveBeenCalledTimes(1);
      expect(assignmentsRequest).toHaveBeenCalledTimes(1);
    } finally {
      plansRequest.mockRestore();
      assignmentsRequest.mockRestore();
      responseRequest.mockRestore();
    }
  });

  it.each([
    ["manual", true],
    ["schedule", false],
  ] as const)("uses the saved service runtime mode (%s) to decide whether a service is in progress", async (mode, expectedLive) => {
    setHomeViewport(390);
    const startsAt = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const date = calendarDateInTimeZone(new Date(startsAt), "America/New_York");
    const planKey = `active-service@${date}`;
    const plansRequest = jest.spyOn(authApi, "listServicePlans").mockResolvedValue({
      success: true,
      servicePlans: [{ planKey, serviceId: "active-service", date, startsAt, name: "Active plan" }],
    });
    const viewerRequest = jest.spyOn(authApi, "getServicePlanViewer").mockResolvedValue({
      success: true,
      plan: null,
      snapshot: { service: { live: { mode } } } as never,
    });
    const assignmentsRequest = jest.spyOn(authApi, "getMyTeamAssignments").mockResolvedValue({
      success: true,
      member: null,
      occurrences: [{
        occurrenceId: "current-assignment",
        name: "Current service",
        serviceIds: ["active-service"],
        date,
        startsAt,
        plan: null,
        serving: [{
          memberId: "me", name: "Volunteer", isMe: true, isPrimary: true, response: "pending",
          scheduleId: "current-schedule", teamId: "worship", teamName: "Worship", positionId: "keys",
          positionName: "Keys", columnKey: "current-keys",
        }],
      }] as never,
    });
    try {
      render(homeWithGlobalContext(createMockGlobalContext({
        role: "member",
        access: "none",
        controllerAccess: "none",
        canViewTeams: false,
        canViewServices: true,
        permissions: { teams: "none", services: "view", teamScopes: {} },
      })), {
        services: [{ id: "active-service", name: "Current service", timerType: "countdown", reccurence: "one_time", dateTimeISO: startsAt }],
        servicesInitialized: true,
      });

      await waitFor(() => expect(viewerRequest).toHaveBeenCalledWith("church-1", planKey));
      const activeServiceStatus = expectedLive
        ? await screen.findByText("Service in progress")
        : screen.queryByText("Service in progress");
      const viewerDestination = screen.queryByRole("link", { name: "Open Viewer" })?.getAttribute("href") ?? null;
      expect(Boolean(activeServiceStatus)).toBe(expectedLive);
      expect(viewerDestination).toBe(expectedLive ? "/current-service/view" : null);
      expect(screen.getByText("Keys")).toBeInTheDocument();
      expect(screen.getByText("Awaiting response")).toBeInTheDocument();
      expect(viewerRequest).toHaveBeenCalledTimes(1);
      expect(plansRequest).toHaveBeenCalledTimes(1);
      expect(assignmentsRequest).toHaveBeenCalledTimes(1);
    } finally {
      plansRequest.mockRestore();
      viewerRequest.mockRestore();
      assignmentsRequest.mockRestore();
    }
  });

  it("keeps supported controller navigation on native while hiding display outputs", () => {
    mockIsCapacitorNative.mockReturnValue(true);
    mockGetPlatformCapabilities.mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("capacitor"),
    );
    writeHomeNavigationMetadata({
      churchId: "church-1",
      controllers: [
        { id: "presentation", name: "Cached Presentation", icon: "presentation", iconColor: "orange", order: 0 },
        { id: "ctrl_lobby", name: "Cached Lobby", icon: "monitor", iconColor: "cyan", order: 2 },
      ],
      displays: [
        { id: "projector", name: "Cached Projector", type: "projector", order: 0 },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/more"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
      { profilesLoaded: false, displayOutputsLoaded: false },
    );

    expect(screen.getByRole("region", { name: "Controllers" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Controllers" })).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText("Cached Presentation")).toBeInTheDocument();
    expect(screen.getByText("Cached Lobby")).toBeInTheDocument();
    expect(screen.queryByText("Display outputs")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Cached Projector/ })).not.toBeInTheDocument();

    expect(screen.getAllByRole("link", { name: /^Song Library/ })[0]).toHaveAttribute("href", "/song-library");
    expect(screen.getAllByRole("link", { name: /^Services/ })[0]).toHaveAttribute("href", "/teams-and-services/services");
    expect(screen.getByRole("link", { name: /^Board moderation/ })).toHaveAttribute("href", "/boards/controller");
    expect(screen.getByRole("link", { name: /^Credits Editor/ })).toHaveAttribute("href", "/credits-editor");
    expect(screen.getByRole("switch", { name: "Show what each page does" })).toBeInTheDocument();
    expect(readHomeNavigationMetadata("church-1")?.controllers[0]?.name).toBe("Cached Presentation");
  });

  it.each([
    "desktop-browser",
    "mobile-browser",
    "pwa",
    "electron",
    "capacitor",
  ] as const)("keeps Song Library discoverable on %s", (surface) => {
    mockGetPlatformCapabilities.mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities(surface),
    );

    renderHomeWithGlobalOverrides({ access: "music" });

    expect(screen.getAllByRole("link", { name: /^Song Library/ })[0]).toHaveAttribute(
      "href",
      "/song-library",
    );
  });

  it("removes the native Install action and offers Preferences", async () => {
    mockGetPlatformCapabilities.mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("capacitor"),
    );
    mockUsePwaInstallPrompt.mockReturnValue({
      canShowInstall: true,
      installPwa: jest.fn(),
      isStandalone: false,
    });
    const user = userEvent.setup();
    renderHomeWithGlobalOverrides();

    await openHomeHubMenu(user);

    expect(screen.queryByRole("menuitem", { name: /^Install$/i })).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Preferences/ })).toBeInTheDocument();
  });

  it("keeps controller, service, and song routes behind their existing access rules", () => {
    mockIsCapacitorNative.mockReturnValue(true);
    mockGetPlatformCapabilities.mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("capacitor"),
    );
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider
          value={createMockGlobalContext({
            role: "member",
            access: "none",
            permissions: { teams: "none", services: "none", teamScopes: {} },
            canViewTeams: false,
            canViewServices: false,
            canEditTeams: false,
            canEditServices: false,
          }) as any}
        >
          <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.queryByRole("region", { name: "Controllers" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Management" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Song Library/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Services/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Credits Editor/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Board moderation/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /My schedule/i })[0]).toHaveAttribute("href", "/my-schedule");
  });

  it("uses the same two, three, and four column grid across launcher sections", () => {
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    const grids = screen.getAllByRole("group", { name: /navigation$/i });
    expect(grids.length).toBeGreaterThanOrEqual(3);
    for (const grid of grids) {
      expect(grid).toHaveClass("grid-cols-1", "sm:grid-cols-2", "lg:grid-cols-3", "xl:grid-cols-4");
    }
    expect(screen.queryByTestId("home-quick-access-grid")).not.toBeInTheDocument();
    for (const sectionName of [
      "Management",
      "Personal and service tools",
      "Controllers",
    ]) {
      expect(screen.getByRole("region", { name: sectionName })).toHaveClass(
        "rounded-2xl",
        "border",
        "border-gray-700",
        "bg-gray-900/40",
        "p-3",
        "sm:p-4",
      );
    }
    expect(within(screen.getByRole("region", { name: "Management" })).getByRole("link", { name: /^Administration\b/ })).toHaveAttribute("href", "/account");
    expect(screen.queryByRole("heading", { name: "Church administration" })).not.toBeInTheDocument();
  });

  it("shows the Teams destination only with broad team access", () => {
    const { unmount } = renderHomeWithGlobalOverrides({
      role: "member",
      canViewTeams: true,
    });
    expect(
      screen.getAllByRole("link", { name: /^Teams\b/ })[0],
    ).toHaveAttribute("href", "/teams-and-services/groups");
    unmount();

    renderHomeWithGlobalOverrides({
      role: "member",
      canViewTeams: false,
      canViewServices: false,
      permissions: { teams: "none", services: "none", teamScopes: {} },
    });
    expect(
      screen.queryByRole("link", { name: /^Teams\b/ }),
    ).not.toBeInTheDocument();
  });

  it("keeps saved management shortcuts and direct links across Home and Customize Home", async () => {
    const managementIds = ["teams-and-services", "service-plans", "manage-schedules"];
    writeHomePreferences(homePreferenceIdentity, managementIds, managementIds);
    const user = userEvent.setup();
    render(homeWithTeamsNavigationContext(createMockGlobalContext()));
    const quickAccess = screen.getByTestId("home-quick-access");

    expect(within(quickAccess).getByRole("link", { name: /^Teams\b/ })).toHaveAttribute("href", "/teams-and-services/groups");
    expect(within(quickAccess).getByRole("link", { name: /^Services\b/ })).toHaveAttribute("href", "/teams-and-services/services");
    expect(within(quickAccess).getByRole("link", { name: /^Scheduling\b/ })).toHaveAttribute("href", "/teams-and-services/schedules");

    await user.click(within(quickAccess).getByRole("link", { name: /^Teams\b/ }));
    await waitFor(() => {
      expect(screen.getByTestId("home-location-path")).toHaveTextContent("/teams-and-services/groups");
    });

    await user.click(screen.getByRole("button", { name: "Customize" }));
    const dialog = screen.getByRole("dialog", { name: "Customize Home" });
    const selectedShortcuts = within(dialog).getByRole("region", { name: "Selected shortcuts" });
    expect(within(selectedShortcuts).getByRole("button", { name: "Remove Teams" })).toBeInTheDocument();
    expect(within(selectedShortcuts).getByRole("button", { name: "Remove Services" })).toBeInTheDocument();
    expect(within(selectedShortcuts).getByRole("button", { name: "Remove Scheduling" })).toBeInTheDocument();

    await user.click(within(dialog).getByRole("tab", { name: "Mobile navigation" }));
    const selectedDestinations = within(dialog).getByRole("region", { name: "Selected destinations" });
    expect(within(selectedDestinations).getByRole("button", { name: "Remove Teams" })).toBeInTheDocument();
    expect(within(selectedDestinations).getByRole("button", { name: "Remove Services" })).toBeInTheDocument();
    expect(within(selectedDestinations).getByRole("button", { name: "Remove Scheduling" })).toBeInTheDocument();
  });

  it("renders fixed launcher appearances from the shared map", () => {
    const cases: Array<readonly [keyof typeof PAGE_APPEARANCES, string]> = [
      ["churchAdministration", "Administration"],
      ["teamsAndServices", "Teams"],
      ["resources", "Resources"],
      ["mySchedule", "My schedule"],
      ["serviceWorkspace", "Current Service Workspace"],
      ["currentServiceViewer", "Current Service Viewer"],
      ["boardModeration", "Board moderation"],
      ["creditsEditor", "Credits Editor"],
    ];

    const assertAppearances = (
      visibleCases: readonly (readonly [keyof typeof PAGE_APPEARANCES, string])[],
    ) => {
      for (const [key, title] of visibleCases) {
        const appearance = PAGE_APPEARANCES[key];
        const card = screen.getAllByRole("link", {
          name: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"),
        })[0];
        const iconContainer = within(card).getByTestId("home-navigation-icon");
        const expectedContainer = document.createElement("div");
        expectedContainer.innerHTML = renderToStaticMarkup(createElement(appearance.icon));

        expect(iconContainer).toHaveClass(appearance.iconColorClass);
        expect(iconContainer.querySelector("svg")?.innerHTML).toBe(
          expectedContainer.querySelector("svg")?.innerHTML,
        );
      }
    };

    const view = renderMoreWithGlobalOverrides();
    assertAppearances(cases);
    view.unmount();

    renderMoreWithGlobalOverrides({ canViewTeams: false });
    assertAppearances([["myTeams", "My teams"]]);
  });

  it("shows descriptions by default and toggles them across the homepage", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    const toggle = screen.getByRole("switch", { name: "Show what each page does" });
    expect(toggle).toBeChecked();
    expect(screen.getByText("Manage resources, access, teams, and schedules.")).toBeInTheDocument();
    expect(screen.getByText("Access shared files and church resources.")).toBeInTheDocument();
    expect(screen.getByText(getDefaultControllerProfileDescription("presentation"))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Display outputs/ })).toHaveAttribute("aria-expanded", "false");

    await user.click(toggle);

    expect(toggle).not.toBeChecked();
    expect(screen.queryByText("Manage resources, access, teams, and schedules.")).not.toBeInTheDocument();
    expect(screen.queryByText("Access shared files and church resources.")).not.toBeInTheDocument();
    expect(screen.queryByText(getDefaultControllerProfileDescription("presentation"))).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Display outputs/ })).toHaveAttribute("aria-expanded", "false");
    expect(
      readHomeNavigationMetadata("church-1")?.controllers.find(({ id }) => id === "presentation"),
    ).not.toHaveProperty("description");

    await user.click(toggle);

    expect(toggle).toBeChecked();
    expect(screen.getByText("Manage resources, access, teams, and schedules.")).toBeInTheDocument();
    expect(screen.getByText("View assignments, prepare services, and follow the current plan.")).toBeInTheDocument();
    expect(screen.getByText("Run presentations, overlays, and configured controllers.")).toBeInTheDocument();
    expect(screen.getByText("Access shared files and church resources.")).toBeInTheDocument();
    expect(screen.getByText(getDefaultControllerProfileDescription("presentation"))).toBeInTheDocument();
    expect(screen.getByText("Open configured room displays or copy browser-source links.")).toBeInTheDocument();

    await user.click(toggle);

    expect(toggle).not.toBeChecked();
    expect(screen.queryByText("Manage resources, access, teams, and services.")).not.toBeInTheDocument();
    expect(screen.queryByText("Access shared files and church resources.")).not.toBeInTheDocument();
    expect(screen.queryByText(getDefaultControllerProfileDescription("presentation"))).not.toBeInTheDocument();
  });

  it("restores the saved descriptions preference on a new Home mount", async () => {
    const user = userEvent.setup();
    localStorage.setItem("worshipsync.home-descriptions.v1", "false");
    const { unmount } = render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByRole("switch", { name: "Show what each page does" })).not.toBeChecked();
    await user.click(screen.getByRole("switch", { name: "Show what each page does" }));
    expect(localStorage.getItem("worshipsync.home-descriptions.v1")).toBe("true");
    unmount();

    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByRole("switch", { name: "Show what each page does" })).toBeChecked();
    expect(screen.getByText("Access shared files and church resources.")).toBeInTheDocument();
  });

  it("hydrates cached controller labels without making cached-only routes actionable", () => {
    localStorage.setItem("worshipsync.home-descriptions.v1", "true");
    writeHomeNavigationMetadata({
      churchId: "church-1",
      controllers: [
        { id: "presentation", name: "Text Master", icon: "captions", iconColor: "teal", order: 0 },
        { id: "ctrl_lobby", name: "Lobby Screen", icon: "monitor", iconColor: "cyan", order: 2 },
      ],
      displays: [],
    });
    const { store } = render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
      { profilesLoaded: false, displayOutputsLoaded: false },
    );

    expect(screen.getByText("Text Master")).toBeInTheDocument();
    expect(screen.getByText("Lobby Screen")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Text Master\b/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Lobby Screen\b/ })).not.toBeInTheDocument();
    expect(screen.getByText(getDefaultControllerProfileDescription("presentation"))).toBeInTheDocument();
    expect(screen.getByText(getDefaultControllerProfileDescription("aux-presentation"))).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Controllers" })).toHaveAttribute("aria-busy", "true");
    expect(store.getState().controllerProfiles.isLoaded).toBe(false);
  });

  it("resolves legacy built-in labels on Home without changing saved profiles", () => {
    const profiles = getDefaultControllerProfiles().map((profile) =>
      profile.id === "presentation"
        ? { ...profile, name: "Presentation Controller" }
        : profile.id === "overlay"
          ? { ...profile, name: "Graphics Operator" }
          : profile,
    );
    const { store } = render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
      { profiles },
    );

    expect(screen.getByRole("link", { name: /^Presentation\b/ })).toHaveAttribute(
      "href",
      "/controller",
    );
    expect(screen.getByRole("link", { name: /^Overlays\b/ })).toHaveAttribute(
      "href",
      "/overlay-controller",
    );
    expect(screen.queryByText("Presentation Controller")).not.toBeInTheDocument();
    expect(screen.queryByText("Graphics Operator")).not.toBeInTheDocument();
    expect(store.getState().controllerProfiles.list.map(({ name }) => name)).toEqual([
      "Presentation Controller",
      "Graphics Operator",
    ]);
  });

  it("resolves cached legacy built-in labels while preserving auxiliary names", () => {
    localStorage.setItem("worshipsync.home-descriptions.v1", "true");
    localStorage.setItem(
      getHomeNavigationCacheKey("church-1"),
      JSON.stringify({
        version: 1,
        updatedAt: Date.now(),
        churchId: "church-1",
        controllers: [
          { id: "presentation", name: "Presentation Controller", icon: "presentation", iconColor: "orange", order: 0 },
          { id: "overlay", name: "Overlay Controller", icon: "layers", iconColor: "purple", order: 1 },
          { id: "ctrl_lobby", name: "Graphics Operator", icon: "monitor", iconColor: "cyan", order: 2 },
        ],
        displays: [],
      }),
    );

    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
      { profilesLoaded: false, displayOutputsLoaded: false },
    );

    expect(screen.getByText("Presentation", { exact: true })).toBeInTheDocument();
    expect(screen.getByText("Overlays", { exact: true })).toBeInTheDocument();
    expect(screen.getByText("Graphics Operator", { exact: true })).toBeInTheDocument();
    expect(screen.queryByText("Presentation Controller")).not.toBeInTheDocument();
    expect(screen.queryByText("Overlay Controller")).not.toBeInTheDocument();
    expect(
      readHomeNavigationMetadata("church-1")?.controllers.map(({ name }) => name),
    ).toEqual(["Presentation", "Overlays", "Graphics Operator"]);
  });

  it("shows the refreshed Presentation default from a legacy navigation cache immediately", () => {
    const oldDefault = "Build and run the main presentation. Arrange service items, edit slides, and send output to projector, monitor, and stream.";
    localStorage.setItem("worshipsync.home-descriptions.v1", "true");
    localStorage.setItem(
      getHomeNavigationCacheKey("church-1"),
      JSON.stringify({
        version: 1,
        updatedAt: Date.now(),
        churchId: "church-1",
        controllers: [
          { id: "presentation", name: "Text Master", description: oldDefault, icon: "presentation", iconColor: "orange", order: 0 },
        ],
        displays: [],
      }),
    );

    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
      { profilesLoaded: false, displayOutputsLoaded: false },
    );

    expect(screen.getByText("Present slides, songs, and scripture on your screens.")).toBeInTheDocument();
    expect(screen.queryByText(oldDefault)).not.toBeInTheDocument();
    expect(
      JSON.parse(localStorage.getItem(getHomeNavigationCacheKey("church-1")) ?? "{}").controllers[0],
    ).not.toHaveProperty("description");
  });

  it("does not show another church's cached navigation during a church change", () => {
    writeHomeNavigationMetadata({
      churchId: "church-1",
      controllers: [
        { id: "ctrl_lobby", name: "Church One Lobby", icon: "monitor", iconColor: "cyan", order: 2 },
      ],
      displays: [],
    });
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({ churchId: "church-2" }) as any}>
          <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
      { profilesLoaded: false, displayOutputsLoaded: false },
    );

    expect(screen.queryByText("Church One Lobby")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /ctrl_lobby/i })).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Loading controller settings" })).toBeInTheDocument();
  });

  it("does not show another church's live registry while the new church is syncing", async () => {
    const profiles = getDefaultControllerProfiles().map((profile) =>
      profile.id === "presentation" ? { ...profile, name: "Church One Slides" } : profile,
    );
    const outputs = getDefaultDisplayOutputs().map((output) =>
      output.id === "projector" ? { ...output, name: "Church One Projector" } : output,
    );
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext({ churchId: "church-2" }) as any}>
          <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
      { profiles, displayOutputs: outputs },
    );

    expect(screen.queryByText("Church One Slides")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Church One Slides\b/ })).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Loading controller settings" })).toBeInTheDocument();

    await userEvent.click(screen.getByText("Display outputs"));
    expect(screen.getByText("Loading this church's displays...")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Open Church One Projector\b/ })).not.toBeInTheDocument();
  });

  it("replaces cached controller metadata with remote names and removes retired entries", () => {
    localStorage.setItem("worshipsync.home-descriptions.v1", "true");
    writeHomeNavigationMetadata({
      churchId: "church-1",
      controllers: [
        { id: "presentation", name: "Text Master", icon: "captions", iconColor: "teal", description: "Cached controller instructions.", order: 0 },
        { id: "overlay", name: "Old Overlay", icon: "layers", iconColor: "purple", order: 1 },
        { id: "ctrl_lobby", name: "Lobby Screen", icon: "monitor", iconColor: "cyan", order: 2 },
      ],
      displays: [],
    });
    const defaults = getDefaultControllerProfiles();
    const { store } = render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
      { profilesLoaded: false, displayOutputsLoaded: false },
    );

    expect(screen.getByText("Lobby Screen")).toBeInTheDocument();
    act(() => {
      store.dispatch(setControllerProfilesForChurch({
        churchId: "church-1",
        data: [
          { ...defaults[0], name: "Sunday Slides", description: "Current controller instructions.", icon: "presentation", iconColor: "orange", order: 0 },
          { ...defaults[1], enabled: false, order: 1 },
        ],
      }));
      store.dispatch(setDisplayOutputsForChurch({
        churchId: "church-1",
        data: getDefaultDisplayOutputs(),
      }));
    });

    expect(screen.getByRole("link", { name: /^Sunday Slides/ })).toHaveAttribute("href", "/controller");
    expect(screen.queryByText("Lobby Screen")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Old Overlay\b/ })).not.toBeInTheDocument();
    expect(screen.getByText("Current controller instructions.")).toBeInTheDocument();
    expect(screen.queryByText("Cached controller instructions.")).not.toBeInTheDocument();
    expect(readHomeNavigationMetadata("church-1")?.controllers).toEqual([
      expect.objectContaining({ id: "presentation", name: "Sunday Slides", iconColor: "orange", description: "Current controller instructions." }),
    ]);
  });

  it("omits disabled displays from the homepage output groups", async () => {
    const user = userEvent.setup();
    const outputs = getDefaultDisplayOutputs().map((output) =>
      output.id === "monitor" ? { ...output, enabled: false } : output,
    );
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
      { displayOutputs: outputs },
    );

    await user.click(screen.getByText("Display outputs"));
    expect(
      screen.queryByRole("link", { name: "Open Monitor fullscreen link" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Copy Monitor fullscreen link" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open Projector fullscreen link" }),
    ).toHaveAttribute("href", "/projector?output=projector");
  });

  it("renders built-ins first, keeps saved additional order, and hides disabled controllers", () => {
    localStorage.setItem("worshipsync.home-descriptions.v1", "true");
    const lobby = {
      id: "ctrl_lobby",
      type: "aux-presentation" as const,
      name: "Lobby",
      description: "Drive this lobby screen with its own outline.",
      order: 2,
      enabled: true,
      outputIds: [],
      outputsConfigured: true,
      defaultSendOutputIds: [],
      outlineScope: "ctrl_lobby",
    };
    const disabled = { ...lobby, id: "ctrl_disabled", name: "Disabled", enabled: false, outlineScope: "ctrl_disabled" };
    const { store } = render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
      { profiles: [...getDefaultControllerProfiles(), lobby, disabled] },
    );
    act(() => store.dispatch(reorderControllerProfiles(["ctrl_lobby", "overlay", "presentation"])));

    const controllerGrid = screen.getByRole("group", { name: "Controllers navigation" });
    const hrefs = within(controllerGrid).getAllByRole("link").map((link) => link.getAttribute("href"));
    expect(hrefs.slice(0, 3)).toEqual([
      "/controller",
      "/overlay-controller",
      "/aux-controller/ctrl_lobby",
    ]);
    expect(store.getState().controllerProfiles.list.slice(0, 3).map((profile) => profile.id)).toEqual([
      "ctrl_lobby",
      "overlay",
      "presentation",
    ]);
    expect(screen.getByRole("link", { name: /^Lobby/ })).toBeInTheDocument();
    expect(screen.getByText("Drive this lobby screen with its own outline.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Disabled" })).not.toBeInTheDocument();
  });

  it("opens and copies canonical display URLs with the configured output id", async () => {
    const user = userEvent.setup();
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const outputs = getDefaultDisplayOutputs()
      .filter((output) => output.id !== "projector")
      .concat({
        ...getDefaultDisplayOutputs()[0],
        id: "out_sanctuary",
        name: "Sanctuary",
        order: 0,
      }, {
        ...getDefaultDisplayOutputs()[0],
        id: "out_tvs",
        name: "TVs",
        order: 6,
      });
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider value={createMockControllerContext() as any}>
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
      { displayOutputs: outputs },
    );

    expect(screen.getByRole("button", { name: /Display outputs/ })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("display-outputs-details")).toHaveClass(
      "rounded-2xl",
      "border",
      "border-gray-700",
      "bg-gray-900/40",
      "p-3",
      "sm:p-4",
    );
    await user.click(screen.getByRole("button", { name: /Display outputs/ }));
    expect(screen.getByRole("button", { name: /Display outputs/ })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("heading", { name: "Fullscreen in the browser" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Browser sources (streaming)" })).toBeInTheDocument();
    expect(screen.getByText("Open these displays full-screen in your browser.")).toBeInTheDocument();
    expect(screen.getByText("Copy these links into OBS or other streaming software as browser sources.")).toBeInTheDocument();
    expect(screen.getAllByText("Sanctuary", { exact: true })).toHaveLength(2);
    expect(screen.queryByText("Show full-screen projection content.")).not.toBeInTheDocument();
    expect(screen.queryByText("Use as a browser source in streaming software.")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Sanctuary fullscreen link" })).toHaveAttribute("href", "/projector?output=out_sanctuary");
    expect(screen.getByRole("link", { name: "Open Sanctuary browser source link" })).toHaveAttribute("href", "/projector-full?output=out_sanctuary");
    expect(screen.getByRole("link", { name: "Open TVs fullscreen link" })).toHaveAttribute("href", "/projector?output=out_tvs");
    expect(screen.getByRole("link", { name: "Open TVs browser source link" })).toHaveAttribute("href", "/projector-full?output=out_tvs");
    expect(screen.getByRole("link", { name: "Open Stream browser source link" })).toHaveAttribute("href", "/stream?output=stream");
    expect(screen.getByRole("link", { name: "Open Monitor fullscreen link" })).toHaveAttribute("href", "/monitor?output=monitor");
    expect(screen.getByRole("link", { name: "Open Board fullscreen link" })).toHaveAttribute("href", "/boards/display");
    expect(screen.getByRole("link", { name: "Open Credits browser source link" })).toHaveAttribute("href", "/credits");
    expect(screen.getByRole("link", { name: "Open Stream Info browser source link" })).toHaveAttribute("href", "/stream-info");

    const descriptionsToggle = screen.getByRole("switch", { name: "Show what each page does" });
    await user.click(descriptionsToggle);
    expect(screen.queryByText("Open these displays full-screen in your browser.")).not.toBeInTheDocument();
    expect(screen.queryByText("Copy these links into OBS or other streaming software as browser sources.")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Fullscreen in the browser" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Browser sources (streaming)" })).toBeInTheDocument();
    expect(screen.getAllByText("Sanctuary", { exact: true })).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Copy Sanctuary fullscreen link" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy Sanctuary browser source link" })).toBeInTheDocument();
    await user.click(descriptionsToggle);

    await user.click(screen.getByRole("button", { name: "Copy Sanctuary fullscreen link" }));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("#/projector?output=out_sanctuary"));
    expect(await screen.findByText("Link copied for Sanctuary fullscreen.")).toHaveAttribute("role", "status");
    expect(screen.getByRole("button", { name: "Copied Sanctuary fullscreen link" })).toHaveClass("text-emerald-300");
    await user.click(screen.getByRole("button", { name: "Copy Sanctuary browser source link" }));
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining("#/projector-full?output=out_sanctuary"));
    const copyStatuses = await screen.findAllByRole("status");
    expect(copyStatuses[copyStatuses.length - 1]).toHaveTextContent(
      "Link copied for Sanctuary browser source.",
    );
    writeText.mockRejectedValueOnce(new Error("Clipboard unavailable"));
    await user.click(screen.getByRole("button", { name: "Copied Sanctuary browser source link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't copy the browser source link for Sanctuary.",
    );
  });

  it("shows the compact launcher, preserves destinations, and keeps installation available", async () => {
    const user = userEvent.setup();
    const openSpy = jest.spyOn(window, "open").mockImplementation(() => null);
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <Home />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getByTestId("home-quick-access")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Quick access" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Management" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Controllers" })).not.toBeInTheDocument();
    expect(screen.queryByAltText("WorshipSync")).not.toBeInTheDocument();

    await openHomeHubMenu(user);
    fireClickInstallSubmenuItem(/Download Windows app/i);
    expect(openSpy).toHaveBeenCalledWith(
      "https://github.com/K-Cheddar/worship-sync/releases/latest",
      "_blank",
      "noopener,noreferrer",
    );
    expect(
      await screen.findByText(/Download for Windows/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Your download should begin automatically/),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /release page/i })).toHaveAttribute(
      "href",
      "https://github.com/K-Cheddar/worship-sync/releases/latest",
    );
    expect(
      screen.getByRole("button", { name: /Download again/i }),
    ).toBeInTheDocument();
    openSpy.mockRestore();
  });

  it("cancels shortcut edits without persisting them and saves an intentionally empty selection", async () => {
    setHomeViewport(390);
    const user = userEvent.setup();
    renderHomeWithGlobalOverrides();

    const workspaceShortcut = screen.getByRole("link", { name: /Current Service Workspace/i });
    expect(workspaceShortcut).toHaveAttribute("href", "/current-service");
    await user.click(screen.getByRole("button", { name: "Customize" }));
    const dialog = screen.getByRole("dialog", { name: "Customize Home" });
    const selectedSection = within(dialog).getByRole("region", { name: "Selected shortcuts" });
    await user.click(within(selectedSection).getByRole("button", { name: "Remove Current Service Workspace" }));
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("link", { name: /Current Service Workspace/i })).toHaveAttribute("href", "/current-service");

    await user.click(screen.getByRole("button", { name: "Customize" }));
    const reopenedDialog = screen.getByRole("dialog", { name: "Customize Home" });
    const reopenedSelection = within(reopenedDialog).getByRole("region", { name: "Selected shortcuts" });
    while (within(reopenedSelection).queryAllByRole("button", { name: /^Remove /i }).length > 0) {
      await user.click(within(reopenedSelection).getAllByRole("button", { name: /^Remove /i })[0]);
    }
    await user.click(within(reopenedDialog).getByRole("button", { name: "Save" }));

    expect(screen.getByText("No shortcuts selected.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Current Service Workspace/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Customize" }));
    expect(screen.getByText(/save this empty selection/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  it("shows catalog descriptions in both customization tabs while keeping selected rows compact", async () => {
    setHomeViewport(375);
    localStorage.setItem("worshipsync.home-descriptions.v1", "false");
    const configuredControllerDescription = "Configured controller description for this church.";
    const profiles = getDefaultControllerProfiles().map((profile) => profile.id === "presentation"
      ? { ...profile, name: "Sunday Slides", description: configuredControllerDescription }
      : profile);
    const user = userEvent.setup();
    render(homeWithGlobalContext(createMockGlobalContext()), { profiles });

    await user.click(screen.getByRole("button", { name: "Customize" }));
    const dialog = screen.getByRole("dialog", { name: "Customize Home" });
    const availableTools = within(dialog).getByRole("region", { name: "Available tools" });
    const selectedShortcuts = within(dialog).getByRole("region", { name: "Selected shortcuts" });

    expect(within(availableTools).getByText("Prepare and manage the service plan.", { exact: true })).toBeInTheDocument();
    expect(within(availableTools).getByText(configuredControllerDescription, { exact: true })).toBeInTheDocument();
    await user.click(within(availableTools).getByRole("button", { name: "Add Sunday Slides" }));
    expect(within(selectedShortcuts).getByRole("button", { name: "Remove Sunday Slides" })).toBeInTheDocument();
    expect(within(selectedShortcuts).queryByText("Prepare and manage the service plan.", { exact: true })).not.toBeInTheDocument();
    expect(within(selectedShortcuts).queryByText(configuredControllerDescription, { exact: true })).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("tab", { name: "Mobile navigation" }));
    const availableNavigation = within(dialog).getByRole("region", { name: "Available tools" });
    const selectedDestinations = within(dialog).getByRole("region", { name: "Selected destinations" });
    expect(within(availableNavigation).getByText("Services", { exact: true })).toBeInTheDocument();
    expect(within(availableNavigation).getByText("Manage services and prepare service plans.", { exact: true })).toBeInTheDocument();
    expect(within(availableNavigation).getByText(configuredControllerDescription, { exact: true })).toBeInTheDocument();
    expect(within(availableNavigation).queryByText(/Shown as “Services”/)).not.toBeInTheDocument();
    expect(within(selectedDestinations).getByRole("button", { name: "Remove Services" })).toBeInTheDocument();
    expect(within(selectedDestinations).queryByText("Manage services and prepare service plans.", { exact: true })).not.toBeInTheDocument();
    expect(within(selectedDestinations).queryByText(configuredControllerDescription, { exact: true })).not.toBeInTheDocument();
  });

  it.each(["none", "view", "music", "full"] as const)(
    "gives a %s Controller human without normal Teams access a My teams entry",
    (access) => {
      render(
        <MemoryRouter initialEntries={["/home"]}>
          <GlobalInfoContext.Provider
            value={
              createMockGlobalContext({
                access,
                role: "member",
                permissions: {
                  teams: "none",
                  services: "none",
                  teamScopes: {},
                },
                canViewTeams: false,
                canViewServices: false,
                canEditTeams: false,
                canEditServices: false,
              }) as any
            }
          >
            <ControllerInfoContext.Provider
              value={createMockControllerContext() as any}
            >
              <More />
            </ControllerInfoContext.Provider>
          </GlobalInfoContext.Provider>
        </MemoryRouter>,
      );

      expect(screen.getByRole("link", { name: /My teams/i })).toHaveAttribute(
        "href",
        "/teams-and-services/groups",
      );
      expect(
        screen.queryByRole("link", { name: /^Teams\b/i }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText("View your team rosters, positions, and schedules."),
      ).not.toBeInTheDocument();
    },
  );

  it("keeps Controller None Home free of operator cards", () => {
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider
          value={
            createMockGlobalContext({
              access: "none",
              role: "member",
              permissions: { teams: "none", services: "none", teamScopes: {} },
              canViewTeams: false,
              canViewServices: false,
              canEditTeams: false,
              canEditServices: false,
            }) as any
          }
        >
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <Home />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.queryByRole("heading", { name: "Management" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Resources/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Service Workspace/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Presentation/ })).not.toBeInTheDocument();
  });

  it("keeps the existing Teams shortcut without a duplicate My Teams card", () => {
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider
          value={createMockGlobalContext({ canViewTeams: true }) as any}
        >
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <Home />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    expect(screen.getAllByRole("link", { name: /^Teams\b/i })[0]).toHaveAttribute(
      "href",
      "/teams-and-services/groups",
    );
    expect(screen.queryByRole("link", { name: /My teams/ })).not.toBeInTheDocument();
  });

  it("shows a pending state on a directory card before navigation completes", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/more"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    const overlayLink = screen.getByRole("link", {
      name: /^Overlays\b/i,
    });
    // Busy state is opt-in and remains absent before activation.
    expect(overlayLink).not.toHaveAttribute("aria-busy");

    await user.click(overlayLink);

    expect(overlayLink).toHaveAttribute("aria-busy", "true");
    expect(within(overlayLink).getByRole("status")).toHaveTextContent("Opening Overlays.");
  });

  it("offers install app and desktop download from the menu when both are available", async () => {
    const user = userEvent.setup();
    const installPwa = jest.fn().mockResolvedValue(undefined);
    mockUsePwaInstallPrompt.mockReturnValue({
      canShowInstall: true,
      installPwa,
      isStandalone: false,
    });
    const openSpy = jest.spyOn(window, "open").mockImplementation(() => null);
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <Home />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    await openHomeHubMenu(user);
    fireEvent.click(screen.getByRole("menuitem", { name: /^Install$/i }));
    expect(
      screen.getByRole("menuitem", { name: /^Install app$/i }),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("menuitem", { name: /Download Windows app/i }),
    );
    expect(openSpy).toHaveBeenCalledWith(
      "https://github.com/K-Cheddar/worship-sync/releases/latest",
      "_blank",
      "noopener,noreferrer",
    );
    expect(
      screen.getByRole("dialog", { name: /Download for Windows/i }),
    ).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await openHomeHubMenu(user);
    fireEvent.click(screen.getByRole("menuitem", { name: /^Install$/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Install app$/i }));
    expect(installPwa).toHaveBeenCalled();

    openSpy.mockRestore();
  });

  it("hides board moderation when the user is not logged in", () => {
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider
          value={createMockGlobalContext({ loginState: "guest" }) as any}
        >
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    expect(
      screen.queryByRole("link", { name: /Board moderation/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /^Credits Editor\b/ }),
    ).toHaveAttribute("href", "/credits-editor");
  });

  it("keeps guest Home focused on the sample workflow and labels its content", () => {
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider
          value={createMockGlobalContext({ loginState: "guest" }) as any}
        >
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <Home />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("heading", { name: /Offline demo/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Quick access" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /Available after sign in/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Show what each page does" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Management" })).not.toBeInTheDocument();
  });

  it("hides the personal schedule from shared workstations", () => {
    const provider = createMockGlobalContext({
      loginState: "success",
      sessionKind: "workstation",
      permissions: { teams: "none", services: "view" },
      canViewTeams: false,
      canEditTeams: false,
      canEditServices: false,
      canViewServices: true,
    });

    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={provider as any}>
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    expect(
      screen.queryByRole("link", { name: /My schedule/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /Service Workspace/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /Current Service/i }),
    ).toHaveAttribute("href", "/current-service/view");
  });

  it("shows Service Workspace on booth workstations with Teams view", () => {
    const provider = createMockGlobalContext({
      loginState: "success",
      sessionKind: "workstation",
      permissions: { teams: "view", services: "edit" },
      canViewTeams: true,
      canEditTeams: false,
      canEditServices: true,
      canViewServices: true,
    });

    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={provider as any}>
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("link", { name: /Service Workspace/i }),
    ).toHaveAttribute("href", "/current-service");
  });

  it("places Service Workspace beside My schedule, not under Controllers", () => {
    setHomeViewport(1440);
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    const tools = within(screen.getByRole("region", { name: "Personal and service tools" }));
    expect(tools.getByRole("link", { name: /My schedule/i })).toHaveAttribute("href", "/my-schedule");
    expect(tools.getByRole("link", { name: /Current Service Workspace/i })).toHaveAttribute("href", "/current-service");
    expect(within(screen.getByRole("region", { name: "Controllers" })).queryByRole("link", { name: /Current Service Workspace/i })).not.toBeInTheDocument();
  });

  it("shows configured controller names, icons, and colors on the home card", () => {
    const profiles = getDefaultControllerProfiles().map((profile) =>
      profile.id === "presentation"
        ? {
          ...profile,
          name: "Text Master",
          description: "Run slides for the sanctuary.",
          icon: "captions" as const,
          iconColor: "teal" as const,
        }
        : profile,
    );

    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
      { profiles },
    );

    expect(
      screen.getByRole("link", {
        name: /^Text Master\b/,
      }),
    ).toHaveAttribute("href", "/controller");
    expect(
      within(screen.getByRole("link", { name: /^Text Master\b/ })).getByTestId("home-navigation-icon"),
    ).toHaveClass("text-teal-300");
    expect(screen.getByText("Run slides for the sanctuary.")).toBeInTheDocument();
  });

  it("hides built-in controllers that are switched off in Controllers admin", () => {
    const profiles = getDefaultControllerProfiles().map((profile) =>
      profile.id === "presentation" || profile.id === "overlay"
        ? { ...profile, enabled: false }
        : profile,
    );

    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
      { profiles },
    );

    expect(
      screen.queryByRole("link", { name: /^Presentation\b/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /^Overlays\b/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /^Credits Editor\b/ }),
    ).toHaveAttribute("href", "/credits-editor");
  });

  it("hides board moderation and display outputs for view access", () => {
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider
          value={
            createMockGlobalContext({
              loginState: "success",
              access: "view",
            }) as any
          }
        >
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    expect(
      screen.queryByRole("link", { name: /Board moderation/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Display outputs"),
    ).not.toBeInTheDocument();
    const outboundLinks = screen.getAllByRole("link");
    const hrefs = outboundLinks.map((el) => el.getAttribute("href") || "");
    expect(hrefs.some((h) => h.includes("/monitor"))).toBe(false);
    expect(hrefs.some((h) => h.includes("/stream"))).toBe(false);
    expect(
      screen.getByRole("link", { name: /^Credits Editor\b/ }),
    ).toHaveAttribute("href", "/credits-editor");
  });

  it("shows only presentation controller for music access", () => {
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider
          value={
            createMockGlobalContext({
              loginState: "success",
              access: "music",
            }) as any
          }
        >
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("link", { name: /^Presentation\b/i }),
    ).toHaveAttribute("href", "/controller");
    expect(
      screen.queryByRole("link", { name: /^Overlays\b/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /^Credits Editor\b/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /Board moderation/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Display outputs"),
    ).not.toBeInTheDocument();

    const outboundLinks = screen.getAllByRole("link");
    const hrefs = outboundLinks.map((el) => el.getAttribute("href") || "");
    expect(hrefs.some((h) => h.includes("/monitor"))).toBe(false);
    expect(hrefs.some((h) => h.includes("/stream"))).toBe(false);
  });

  it("hides display output links when the user is not logged in and explains why", () => {
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider
          value={createMockGlobalContext({ loginState: "idle" }) as any}
        >
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <More />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    // Unavailable display actions are omitted until an authorized church session exists.
    expect(screen.queryByRole("button", { name: /Display outputs/ })).not.toBeInTheDocument();
    const outboundLinks = screen.getAllByRole("link");
    const hrefs = outboundLinks.map((el) => el.getAttribute("href") || "");
    expect(hrefs.some((h) => h.includes("/monitor"))).toBe(false);
    expect(hrefs.some((h) => h.includes("/stream"))).toBe(false);
    expect(screen.queryByText("Sign in to show display links.")).not.toBeInTheDocument();
  });

  it("offers Mac DMG download in the popover when on macOS", async () => {
    mockGetAppOs.mockReturnValue("mac");
    const user = userEvent.setup();
    const openSpy = jest.spyOn(window, "open").mockImplementation(() => null);
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <Home />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    await openHomeHubMenu(user);
    fireClickInstallSubmenuItem(/Download Mac app/i);
    expect(openSpy).toHaveBeenCalledWith(
      "https://github.com/K-Cheddar/worship-sync/releases/latest",
      "_blank",
      "noopener,noreferrer",
    );
    expect(await screen.findByText(/Download for Mac/)).toBeInTheDocument();
    expect(
      screen.getByText(/Mac disk image.*\.dmg/i),
    ).toBeInTheDocument();
    openSpy.mockRestore();
  });

  it("offers Linux desktop download in the popover when on Linux", async () => {
    mockGetAppOs.mockReturnValue("linux");
    const user = userEvent.setup();
    const openSpy = jest.spyOn(window, "open").mockImplementation(() => null);
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <Home />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    await openHomeHubMenu(user);
    fireClickInstallSubmenuItem(/Download Linux app/i);
    expect(openSpy).toHaveBeenCalledWith(
      "https://github.com/K-Cheddar/worship-sync/releases/latest",
      "_blank",
      "noopener,noreferrer",
    );
    expect(await screen.findByText(/Download for Linux/)).toBeInTheDocument();
    expect(screen.getByText(/Linux AppImage or \.deb/i)).toBeInTheDocument();
    openSpy.mockRestore();
  });

  it("shows iOS Safari install instructions when prompt event is unavailable on mobile", async () => {
    setUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile Safari/604.1");
    mockGetAppOs.mockReturnValue("ios");
    mockGetPlatformCapabilities.mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("mobile-browser"),
    );
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <Home />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    await openHomeHubMenu(user);
    fireEvent.click(screen.getByRole("menuitem", { name: /^Install$/i }));
    expect(
      await screen.findByRole("dialog", { name: /Install WorshipSync/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/On iPhone and iPad, open Safari's Share menu/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Add to Home Screen/i)).toBeInTheDocument();
  });

  it("tells iOS Chrome users to open Safari for Add to Home Screen", async () => {
    setUserAgent(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/123.0.6312.52 Mobile/15E148 Safari/604.1",
    );
    mockGetAppOs.mockReturnValue("ios");
    mockGetPlatformCapabilities.mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("mobile-browser"),
    );
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <Home />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    await openHomeHubMenu(user);
    fireEvent.click(screen.getByRole("menuitem", { name: /^Install$/i }));
    expect(
      await screen.findByRole("dialog", { name: /Install WorshipSync/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Add to Home Screen only works in Safari/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Open this site in Safari/i)).toBeInTheDocument();
    expect(
      screen.queryByText(/On iPhone and iPad, open Safari's Share menu/i),
    ).not.toBeInTheDocument();
  });

  it("offers iPad the mobile install path, not a Mac installer", async () => {
    // iPadOS 13+ reports a desktop "Macintosh" user agent; before the platform
    // layer resolved ios ahead of mac, iPads were offered a Mac DMG.
    setUserAgent(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
    );
    Object.defineProperty(window.navigator, "maxTouchPoints", {
      configurable: true,
      value: 5,
    });
    mockGetAppOs.mockReturnValue("ios");
    mockGetPlatformCapabilities.mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("mobile-browser"),
    );
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <Home />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    await openHomeHubMenu(user);
    expect(
      screen.queryByRole("menuitem", { name: /Download Mac app/i }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("menuitem", { name: /^Install$/i }));
    expect(
      await screen.findByRole("dialog", { name: /Install WorshipSync/i }),
    ).toBeInTheDocument();
  });

  it("uses beforeinstallprompt install flow on mobile when available", async () => {
    setUserAgent("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Mobile Safari/537.36");
    mockGetAppOs.mockReturnValue("android");
    mockGetPlatformCapabilities.mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("mobile-browser"),
    );
    let canShowInstall = true;
    const installPwa = jest.fn().mockImplementation(async () => {
      canShowInstall = false;
    });
    mockUsePwaInstallPrompt.mockImplementation(() => ({
      canShowInstall,
      installPwa,
      isStandalone: false,
    }));
    const user = userEvent.setup();

    const { rerender } = render(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <Home />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );

    await openHomeHubMenu(user);
    fireEvent.click(screen.getByRole("menuitem", { name: /^Install$/i }));
    expect(installPwa).toHaveBeenCalled();
    rerender(
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <Home />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>,
    );
    expect(
      screen.queryByRole("dialog", { name: /Install WorshipSync/i }),
    ).not.toBeInTheDocument();
  });

  it("hides install controls when already running as the installed PWA", async () => {
    mockUsePwaInstallPrompt.mockReturnValue({
      canShowInstall: false,
      installPwa: jest.fn(),
      isStandalone: true,
    });

    const providerTree = (
      <MemoryRouter initialEntries={["/home"]}>
        <GlobalInfoContext.Provider value={createMockGlobalContext() as any}>
          <ControllerInfoContext.Provider
            value={createMockControllerContext() as any}
          >
            <Home />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </MemoryRouter>
    );

    const user = userEvent.setup();
    const { unmount } = render(providerTree);
    await openHomeHubMenu(user);
    expect(
      screen.queryByRole("menuitem", { name: /^Install$/i }),
    ).not.toBeInTheDocument();
    unmount();

    setUserAgent(
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Mobile Safari/537.36",
    );
    mockGetAppOs.mockReturnValue("android");
    render(providerTree);
    await openHomeHubMenu(user);
    expect(
      screen.queryByRole("menuitem", { name: /^Install$/i }),
    ).not.toBeInTheDocument();
  });
});
