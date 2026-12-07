import { act, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import BootstrapLoadingScreen from "../BootstrapLoadingScreen";
import ControllerLoadingOverlay from "./ControllerLoadingOverlay";
import { SLOW_STARTUP_MESSAGE_DELAY_MS } from "../../constants";
import type { ControllerStartupInfo } from "../../context/controllerInfo";

const makeStartupInfo = (
  overrides: Partial<ControllerStartupInfo> = {},
): ControllerStartupInfo => {
  const now = Date.now();
  return {
    stage: "connecting-to-server",
    startedAt: now,
    lastMeaningfulActivityAt: now,
    failure: null,
    ...overrides,
  };
};

describe("ControllerLoadingOverlay", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("offers retry after a prolonged startup while keeping 0% progress visible", () => {
    render(
      <StrictMode>
        <ControllerLoadingOverlay
          dbProgress={0}
          startupInfo={makeStartupInfo()}
          connectionStatus={{ status: "connecting", retryCount: 0 }}
        />
      </StrictMode>,
    );

    expect(screen.getByText("Database sync: 0%")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry startup" })).toBeNull();
    act(() => jest.advanceTimersByTime(SLOW_STARTUP_MESSAGE_DELAY_MS));
    expect(screen.getByText(/hasn.*reported progress for a while/)).toBeInTheDocument();
    expect(screen.getByText("Database sync: 0%")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry startup" })).toBeInTheDocument();
  });

  it("uses indeterminate progress when replication progress is unknown", () => {
    render(
      <ControllerLoadingOverlay
        dbProgress={null}
        startupInfo={makeStartupInfo()}
        connectionStatus={{ status: "connecting", retryCount: 0 }}
      />,
    );
    act(() => jest.advanceTimersByTime(SLOW_STARTUP_MESSAGE_DELAY_MS));

    fireEvent.click(screen.getByTestId("startup-details-summary"));
    expect(screen.getByTestId("startup-details-progress")).toHaveTextContent(
      "Not yet measurable",
    );
    expect(screen.queryByText(/Database sync: 0%/)).toBeNull();
  });

  it("keeps valid progress visible during slow startup", () => {
    render(
      <ControllerLoadingOverlay
        dbProgress={42}
        startupInfo={makeStartupInfo({ stage: "synchronizing-database-content" })}
        connectionStatus={{ status: "connected", retryCount: 0 }}
      />,
    );
    act(() => jest.advanceTimersByTime(SLOW_STARTUP_MESSAGE_DELAY_MS));

    expect(screen.getByText("Database sync: 42%")).toBeInTheDocument();
    expect(screen.getByTestId("startup-stage")).toHaveTextContent(
      "Synchronizing database content",
    );
  });

  it("shows nonblocking sync status after local content has hydrated", () => {
    render(
      <ControllerLoadingOverlay
        dbProgress={42}
        savedContentAvailable
        startupInfo={makeStartupInfo({ stage: "synchronizing-database-content" })}
        connectionStatus={{ status: "connected", retryCount: 0 }}
      />,
    );

    expect(screen.queryByTestId("controller-loading-overlay")).toBeNull();
    expect(screen.getByTestId("saved-content-startup-status")).toHaveTextContent(
      "Database sync: 42%",
    );
  });

  it("shows local processing instead of a misleading near-complete percentage", () => {
    render(
      <ControllerLoadingOverlay
        dbProgress={99}
        startupInfo={makeStartupInfo({ stage: "processing-content-locally" })}
        connectionStatus={{ status: "connected", retryCount: 0 }}
      />,
    );

    expect(screen.getByTestId("startup-stage")).toHaveTextContent(
      "Processing content locally",
    );
    expect(screen.getByText("Processing incoming database content locally."))
      .toBeInTheDocument();
    expect(screen.queryByText("Database sync: 99%")).toBeNull();
    expect(screen.getByTestId("startup-details-progress")).toHaveTextContent(
      "Processing content locally",
    );
  });

  it("replaces stale replication progress with the local database recovery stage", () => {
    render(
      <ControllerLoadingOverlay
        dbProgress={99}
        startupInfo={makeStartupInfo({ stage: "recovering-local-storage" })}
        connectionStatus={{ status: "retrying", retryCount: 1 }}
      />,
    );

    expect(screen.getByTestId("startup-stage")).toHaveTextContent(
      "Recovering local database access",
    );
    expect(screen.getByText("Recovering local database access.")).toBeInTheDocument();
    expect(screen.queryByText("Database sync: 99%")).toBeNull();
    fireEvent.click(screen.getByTestId("startup-details-summary"));
    expect(screen.getByTestId("startup-details-progress")).toHaveTextContent(
      "Recovering local database access",
    );
  });

  it.each([
    ["waiting-for-database-ownership", "Waiting for database ownership"],
    ["verifying-original-session", "Verifying the original saved session"],
    ["recovering-saved-changes", "Recovering saved local changes"],
    ["finalizing-recovery", "Finalizing recovery"],
    ["completing-database-cleanup", "Completing required database cleanup"],
  ] as const)("shows the %s recovery phase without a stale percentage", (stage, label) => {
    render(
      <ControllerLoadingOverlay
        dbProgress={87}
        savedContentAvailable
        startupInfo={makeStartupInfo({ stage })}
        connectionStatus={{ status: "connected", retryCount: 0 }}
      />,
    );

    expect(screen.getByTestId("saved-content-startup-status")).toHaveTextContent(label);
    expect(screen.queryByText("Database sync: 87%")).toBeNull();
  });

  it("clears the slow-startup note when delayed initialization succeeds", () => {
    const connectionStatus = { status: "connected" as const, retryCount: 0 };
    const { rerender } = render(
      <ControllerLoadingOverlay
        dbProgress={0}
        startupInfo={makeStartupInfo()}
        connectionStatus={connectionStatus}
      />,
    );
    act(() => jest.advanceTimersByTime(SLOW_STARTUP_MESSAGE_DELAY_MS));
    expect(screen.getByText(/reported progress for a while/)).toBeInTheDocument();

    rerender(
      <ControllerLoadingOverlay
        dbProgress={100}
        startupInfo={makeStartupInfo({ stage: "completed" })}
        connectionStatus={connectionStatus}
      />,
    );
    expect(screen.queryByTestId("controller-loading-overlay")).toBeNull();
    expect(screen.queryByText(/reported progress for a while/)).toBeNull();
    expect(screen.queryByRole("button", { name: /reload|try again/i })).toBeNull();
  });

  it("resets slow messaging on replication activity even when rounded progress is unchanged", () => {
    let publishActivity: ((activityAt: number) => void) | undefined;
    const subscribeToStartupActivity = (listener: (activityAt: number) => void) => {
      publishActivity = listener;
      return () => {
        publishActivity = undefined;
      };
    };
    render(
      <ControllerLoadingOverlay
        dbProgress={42}
        startupInfo={makeStartupInfo()}
        subscribeToStartupActivity={subscribeToStartupActivity}
        connectionStatus={{ status: "connected", retryCount: 0 }}
      />,
    );

    act(() => jest.advanceTimersByTime(SLOW_STARTUP_MESSAGE_DELAY_MS - 1));
    act(() => publishActivity?.(Date.now()));
    expect(screen.queryByText(/reported progress for a while/)).toBeNull();
    act(() => jest.advanceTimersByTime(SLOW_STARTUP_MESSAGE_DELAY_MS - 1));
    expect(screen.queryByText(/reported progress for a while/)).toBeNull();
    act(() => jest.advanceTimersByTime(1));
    expect(screen.getByText(/reported progress for a while/)).toBeInTheDocument();
    expect(screen.getByText("Database sync: 42%")).toBeInTheDocument();
  });

  it("explains automatic reconnection without offering a reload", () => {
    render(
      <ControllerLoadingOverlay
        dbProgress={null}
        startupInfo={makeStartupInfo({ stage: "reconnecting" })}
        connectionStatus={{ status: "retrying", retryCount: 3 }}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      "Reconnecting to the server… WorshipSync will automatically try again.",
    );
    expect(screen.getByTestId("startup-details-summary")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("startup-details-summary"));
    expect(screen.getByTestId("startup-details-connection")).toHaveTextContent(
      "retrying (retries: 3)",
    );
    act(() => jest.advanceTimersByTime(SLOW_STARTUP_MESSAGE_DELAY_MS * 2));
    expect(screen.queryByRole("button", { name: /reload|try again/i })).toBeNull();
  });

  it("shows a recovery action only for a confirmed local database failure", () => {
    render(
      <ControllerLoadingOverlay
        dbProgress={null}
        startupInfo={makeStartupInfo({
          stage: "failed",
          failure: {
            kind: "local-storage",
            message: "WorshipSync couldn't open the local database.",
            diagnostic: "IndexedDBError",
          },
        })}
        connectionStatus={{ status: "connecting", retryCount: 0 }}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn't open the local database",
    );
    expect(screen.getByRole("button", { name: "Reload WorshipSync" })).toBeEnabled();
  });

  it("keeps reload unavailable while a failed handle close still owns the database lock", () => {
    render(
      <ControllerLoadingOverlay
        dbProgress={null}
        startupInfo={makeStartupInfo({
          stage: "failed",
          failure: {
            kind: "local-storage",
            message: "This tab still owns database protection. Keep it open and contact support.",
            diagnostic: "PouchDB close rejected",
            allowReload: false,
          },
        })}
        connectionStatus={{ status: "failed", retryCount: 0 }}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't open the local database");
    expect(screen.queryByRole("button", { name: "Reload WorshipSync" })).toBeNull();
  });

  it("keeps post-startup connection warnings non-blocking", () => {
    render(
      <ControllerLoadingOverlay
        dbProgress={100}
        connectionStatus={{ status: "retrying", retryCount: 1 }}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      "Sync is reconnecting. New changes may be delayed.",
    );
    expect(screen.queryByTestId("loading-logo")).toBeNull();
  });

  it("keeps the logo and shared message rotation continuous across startup states", () => {
    const { rerender } = render(
      <StrictMode>
        <BootstrapLoadingScreen />
        <ControllerLoadingOverlay
          dbProgress={null}
          startupInfo={makeStartupInfo()}
          connectionStatus={{ status: "connecting", retryCount: 0 }}
        />
      </StrictMode>,
    );
    const logo = screen.getAllByTestId("loading-logo")[1];
    expect(screen.getAllByText("Preparing your workspace…")).toHaveLength(2);

    act(() => jest.advanceTimersByTime(4500));
    expect(screen.getAllByText("Getting everything in place…")).toHaveLength(2);
    rerender(
      <StrictMode>
        <BootstrapLoadingScreen />
        <ControllerLoadingOverlay
          dbProgress={null}
          startupInfo={makeStartupInfo({ stage: "synchronizing-database-content" })}
          connectionStatus={{ status: "connected", retryCount: 0 }}
        />
      </StrictMode>,
    );

    expect(screen.getAllByTestId("loading-logo")[1]).toBe(logo);
    expect(screen.getByTestId("startup-stage")).toHaveTextContent(
      "Synchronizing database content",
    );
  });
});
