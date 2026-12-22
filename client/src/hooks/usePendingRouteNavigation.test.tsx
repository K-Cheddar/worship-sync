import { lazy, Suspense, type ComponentType } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  MemoryRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import {
  PendingRouteNavigationProvider,
  PendingNavigationLink,
  PendingRouteReady,
  usePendingRouteNavigation,
} from "./usePendingRouteNavigation";

const deferredModules: Record<string, {
  promise: Promise<{ default: ComponentType }>;
  resolve: () => void;
}> = {};

const makeDeferredPage = (key: string, label: string) => {
  let resolveModule: () => void = () => undefined;
  const promise = new Promise<{ default: ComponentType }>((resolve) => {
    resolveModule = () => resolve({
      default: () => <><h1>{label}</h1><PendingRouteReady routePath={`/account/${key}`} /></>,
    });
  });
  deferredModules[key] = { promise, resolve: resolveModule };
  return lazy(() => promise);
};

const DeferredControllers = makeDeferredPage("controllers", "Controllers");
const DeferredBranding = makeDeferredPage("branding", "Branding");

const Navigation = () => {
  const location = useLocation();
  const { pathname, request } = usePendingRouteNavigation();
  const selected = pathname || location.pathname;
  return (
    <>
      <button onClick={() => request("/account/controllers")}>Controllers link</button>
      <button onClick={() => request("/account/branding")}>Branding link</button>
      <output aria-label="Selected route">{selected}</output>
      <output aria-label="Committed route">{location.pathname}</output>
    </>
  );
};

const renderRouter = () => render(
  <MemoryRouter initialEntries={["/account/people"]}>
    <PendingRouteNavigationProvider>
      <Navigation />
      <Routes>
        <Route path="/account/people" element={<><h1>People</h1><PendingRouteReady routePath="/account/people" /></>} />
        <Route path="/account/controllers" element={<Suspense fallback={<div role="status">Loading controllers</div>}><DeferredControllers /></Suspense>} />
        <Route path="/account/branding" element={<Suspense fallback={<div role="status">Loading branding</div>}><DeferredBranding /></Suspense>} />
      </Routes>
    </PendingRouteNavigationProvider>
  </MemoryRouter>,
);

const PendingLinkHarness = () => {
  const location = useLocation();
  return (
    <>
      <PendingNavigationLink
        to="/redirect"
        state={{ openSongId: "song-1" }}
        pendingLabel="Destination"
        aria-label="Open destination"
        className="pending-link"
      >
        {(pending) => (
          <>
            <span data-testid="pending-indicator">{pending ? "Loading" : "Icon"}</span>
            <span>Destination</span>
          </>
        )}
      </PendingNavigationLink>
      <output data-testid="pending-location">{`${location.pathname}:${JSON.stringify(location.state)}`}</output>
      <PendingRouteReady routePath={location.pathname} />
      <Routes>
        <Route path="/source" element={<h1>Source</h1>} />
        <Route path="/redirect" element={<RedirectPreservingState />} />
        <Route path="/destination" element={<h1>Destination</h1>} />
      </Routes>
    </>
  );
};

const RedirectPreservingState = () => {
  const location = useLocation();
  return <Navigate to="/destination" replace state={location.state} />;
};

const renderPendingLink = () => render(
  <MemoryRouter initialEntries={["/source"]}>
    <PendingRouteNavigationProvider>
      <PendingLinkHarness />
    </PendingRouteNavigationProvider>
  </MemoryRouter>,
);

describe("PendingRouteNavigationProvider", () => {
  it("acknowledges the latest destination immediately and ignores stale completion", async () => {
    const user = userEvent.setup();
    renderRouter();

    await user.click(screen.getByRole("button", { name: "Controllers link" }));
    expect(screen.getByLabelText("Selected route")).toHaveTextContent("/account/controllers");
    expect(screen.getByLabelText("Committed route")).toHaveTextContent("/account/controllers");
    expect(screen.getByText("Loading controllers")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Branding link" }));
    expect(screen.getByLabelText("Selected route")).toHaveTextContent("/account/branding");
    expect(screen.getByText("Loading branding")).toBeInTheDocument();

    await act(async () => deferredModules.controllers.resolve());
    expect(screen.getByLabelText("Selected route")).toHaveTextContent("/account/branding");
    expect(screen.getByText("Loading branding")).toBeInTheDocument();

    await act(async () => deferredModules.branding.resolve());
    expect(await screen.findByRole("heading", { name: "Branding" })).toBeInTheDocument();
    expect(screen.getByLabelText("Selected route")).toHaveTextContent("/account/branding");
  });

  it("shows pending feedback before navigation, preserves link behavior and route state, then clears after a redirect", async () => {
    const originalRequestAnimationFrame = window.requestAnimationFrame;
    const originalCancelAnimationFrame = window.cancelAnimationFrame;
    let scheduledFrame: FrameRequestCallback | null = null;
    const requestFrame = jest.fn((callback: FrameRequestCallback) => {
      scheduledFrame = callback;
      return 1;
    });
    const cancelFrame = jest.fn();
    Object.defineProperty(window, "requestAnimationFrame", { configurable: true, value: requestFrame });
    Object.defineProperty(window, "cancelAnimationFrame", { configurable: true, value: cancelFrame });
    try {
      renderPendingLink();
      const link = screen.getByRole("link", { name: "Open destination" });
      expect(link).toHaveAttribute("href", "/redirect");
      expect(link).not.toHaveAttribute("aria-busy");

      const modifiedClick = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
      fireEvent(link, modifiedClick);
      expect(modifiedClick.defaultPrevented).toBe(false);
      expect(link).not.toHaveAttribute("aria-busy");

      fireEvent.click(link);
      expect(link).toHaveAttribute("aria-busy", "true");
      expect(screen.getByText("Opening Destination.", { exact: true })).toBeInTheDocument();
      expect(screen.getByTestId("pending-indicator")).toHaveTextContent("Loading");
      expect(link).toHaveClass("pending-link");
      fireEvent.click(link);
      expect(requestFrame).toHaveBeenCalledTimes(1);

      await act(async () => scheduledFrame?.(0));
      expect(await screen.findByRole("heading", { name: "Destination" })).toBeInTheDocument();
      expect(screen.getByTestId("pending-location")).toHaveTextContent('/destination:{"openSongId":"song-1"}');
      expect(screen.getByRole("link", { name: "Open destination" })).not.toHaveAttribute("aria-busy");
    } finally {
      Object.defineProperty(window, "requestAnimationFrame", { configurable: true, value: originalRequestAnimationFrame });
      Object.defineProperty(window, "cancelAnimationFrame", { configurable: true, value: originalCancelAnimationFrame });
    }
  });

  it("cancels a scheduled navigation on browser history movement", () => {
    const originalRequestAnimationFrame = window.requestAnimationFrame;
    const originalCancelAnimationFrame = window.cancelAnimationFrame;
    let scheduledFrame: FrameRequestCallback | null = null;
    Object.defineProperty(window, "requestAnimationFrame", {
      configurable: true,
      value: (callback: FrameRequestCallback) => {
        scheduledFrame = callback;
        return 1;
      },
    });
    Object.defineProperty(window, "cancelAnimationFrame", { configurable: true, value: jest.fn() });
    try {
      renderPendingLink();
      const link = screen.getByRole("link", { name: "Open destination" });
      fireEvent.click(link);
      expect(link).toHaveAttribute("aria-busy", "true");

      fireEvent(window, new PopStateEvent("popstate"));
      expect(link).not.toHaveAttribute("aria-busy");
      act(() => scheduledFrame?.(0));
      expect(screen.getByTestId("pending-location")).toHaveTextContent("/source:null");
    } finally {
      Object.defineProperty(window, "requestAnimationFrame", { configurable: true, value: originalRequestAnimationFrame });
      Object.defineProperty(window, "cancelAnimationFrame", { configurable: true, value: originalCancelAnimationFrame });
    }
  });
});
