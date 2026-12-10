import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import BootstrapLoadingScreen from "../BootstrapLoadingScreen";
import ControllerLoadingOverlay from "./ControllerLoadingOverlay";
import { SLOW_STARTUP_MESSAGE_DELAY_MS } from "../../constants";
import { ControllerInfoContext } from "../../context/controllerInfo";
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

  it("shows the recovery status without inventing replication progress", () => {
    render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: { status: "optimizing" },
      } as never}>
        <ControllerLoadingOverlay
          dbProgress={100}
          startupInfo={makeStartupInfo({ stage: "optimizing-offline-content" })}
          connectionStatus={{ status: "connecting", retryCount: 0 }}
        />
      </ControllerInfoContext.Provider>,
    );

    expect(screen.getByTestId("content-database-recovery-overlay")).toHaveTextContent(
      "Optimizing offline content",
    );
    expect(screen.getByTestId("content-database-recovery-overlay")).toHaveTextContent(
      "WorshipSync is refreshing your local content database to improve performance.",
    );
    expect(screen.queryByText(/Database sync:/)).toBeNull();
  });

  it("offers retry when a recovery is deferred", async () => {
    const retryContentDatabaseRecovery = jest.fn().mockResolvedValue(undefined);
    render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: {
          status: "deferred",
          reason: "multiple-contexts",
          message: "Another WorshipSync session is using this church. Close the other sessions, then retry.",
        },
        retryContentDatabaseRecovery,
      } as never}>
        <ControllerLoadingOverlay
          dbProgress={100}
          startupInfo={makeStartupInfo({ stage: "completed" })}
          connectionStatus={{ status: "failed", retryCount: 0 }}
        />
      </ControllerInfoContext.Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Retry recovery" }));
    expect(retryContentDatabaseRecovery).toHaveBeenCalledTimes(1);
  });

  it("restores the retry action after confirmation is canceled", async () => {
    let resolveRetry!: (accepted: boolean) => void;
    const retryContentDatabaseRecovery = jest.fn(() => new Promise<boolean>((resolve) => {
      resolveRetry = resolve;
    }));
    render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: { status: "deferred", reason: "multiple-contexts" },
        retryContentDatabaseRecovery,
      } as never}>
        <ControllerLoadingOverlay
          dbProgress={100}
          startupInfo={makeStartupInfo({ stage: "completed" })}
          connectionStatus={{ status: "failed", retryCount: 0 }}
        />
      </ControllerInfoContext.Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Retry recovery" }));
    expect(screen.getByRole("button", { name: "Preparing retry…" })).toBeDisabled();
    await act(async () => resolveRetry(false));
    expect(screen.getByRole("button", { name: "Retry recovery" })).toBeEnabled();
  });

  it("keeps retry pending when the provider is reloading", async () => {
    const retryContentDatabaseRecovery = jest.fn().mockResolvedValue(true);
    render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: { status: "deferred", reason: "multiple-contexts" },
        retryContentDatabaseRecovery,
      } as never}>
        <ControllerLoadingOverlay
          dbProgress={100}
          startupInfo={makeStartupInfo({ stage: "completed" })}
          connectionStatus={{ status: "failed", retryCount: 0 }}
        />
      </ControllerInfoContext.Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Retry recovery" }));
    await waitFor(() => expect(retryContentDatabaseRecovery).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Preparing retry…" })).toBeDisabled();
  });

  it("explains when recovery backoff temporarily prevents a retry", async () => {
    const retryAfter = Date.now() + 60_000;
    const retryContentDatabaseRecovery = jest.fn().mockResolvedValue(false);
    render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: {
          status: "deferred",
          reason: "network-or-authentication",
          record: { retryAfter },
        },
        retryContentDatabaseRecovery,
      } as never}>
        <ControllerLoadingOverlay
          dbProgress={100}
          startupInfo={makeStartupInfo({ stage: "completed" })}
          connectionStatus={{ status: "failed", retryCount: 0 }}
        />
      </ControllerInfoContext.Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Retry recovery" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Recovery is temporarily paused. Try again after");
    expect(screen.getByRole("button", { name: "Retry recovery" })).toBeEnabled();
  });

  it("does not offer retry when the completed replacement is missing", () => {
    render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: {
          status: "deferred",
          reason: "replacement-missing-after-cutover",
          message: "WorshipSync couldn't find the recovered local database. It has kept the retained database untouched. Contact support before retrying or clearing this browser's data.",
        },
        retryContentDatabaseRecovery: jest.fn(),
      } as never}>
        <ControllerLoadingOverlay
          dbProgress={null}
          startupInfo={makeStartupInfo()}
          connectionStatus={{ status: "failed", retryCount: 0 }}
        />
      </ControllerInfoContext.Provider>,
    );

    expect(screen.getByText(/couldn't find the recovered local database/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry recovery" })).toBeNull();
  });

  it("offers retry after a diagnostic startup paused a pending recovery", () => {
    render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: {
          status: "deferred",
          reason: "recovery-disabled-after-deferral",
          message: "Recovery is currently disabled for this church. Your existing local content remains available, but synchronization is paused until recovery is re-enabled.",
        },
        retryContentDatabaseRecovery: jest.fn(),
      } as never}>
        <ControllerLoadingOverlay
          dbProgress={100}
          startupInfo={makeStartupInfo({ stage: "completed" })}
          connectionStatus={{ status: "failed", retryCount: 0 }}
        />
      </ControllerInfoContext.Provider>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("synchronization is paused");
    expect(screen.getByRole("button", { name: "Retry recovery" })).toBeInTheDocument();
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
