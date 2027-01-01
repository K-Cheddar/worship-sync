import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import BootstrapLoadingScreen from "../BootstrapLoadingScreen";
import ControllerLoadingOverlay from "./ControllerLoadingOverlay";
import { SLOW_STARTUP_MESSAGE_DELAY_MS } from "../../constants";
import { ControllerInfoContext } from "../../context/controllerInfo";
import type { ControllerStartupInfo } from "../../context/controllerInfo";
import { GlobalInfoContext } from "../../context/globalInfo";

const setElectronApi = (api: Partial<typeof window.electronAPI> | undefined) => {
  if (api) window.electronAPI = api as typeof window.electronAPI;
  else delete window.electronAPI;
};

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
    setElectronApi(undefined);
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

    expect(screen.getByText("0% complete")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Church content sync progress" }))
      .toHaveAttribute("aria-valuenow", "0");
    expect(screen.queryByRole("button", { name: "Retry startup" })).toBeNull();
    act(() => jest.advanceTimersByTime(SLOW_STARTUP_MESSAGE_DELAY_MS));
    expect(screen.getByText(/hasn.*reported progress for a while/)).toBeInTheDocument();
    expect(screen.getByText("0% complete")).toBeInTheDocument();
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
    expect(screen.getByRole("progressbar", { name: "Church content sync progress" }))
      .not.toHaveAttribute("aria-valuenow");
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
      "Restoring sync",
    );
    expect(screen.getByRole("heading", { name: "Restoring sync" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Getting WorshipSync ready" })).toBeNull();
    expect(screen.getByTestId("content-database-recovery-overlay")).toHaveTextContent(
      "WorshipSync is restoring saved content on this device so your changes can sync again.",
    );
    expect(screen.queryByText(/Database sync:/)).toBeNull();
  });

  it("shows the three recovery stages with measured counts or indeterminate download activity", () => {
    const { rerender } = render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: {
          status: "optimizing",
          progress: { stage: "checking", completed: 8, total: 40 },
        },
      } as never}>
        <ControllerLoadingOverlay dbProgress={100} startupInfo={makeStartupInfo()} />
      </ControllerInfoContext.Provider>,
    );

    expect(screen.getByTestId("content-database-recovery-overlay")).toHaveTextContent("Checking saved content");
    expect(screen.getByText("8 of 40")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "8");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuetext", "8 of 40");

    rerender(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: {
          status: "optimizing",
          progress: { stage: "refreshing", downloadedCount: 27 },
        },
      } as never}>
        <ControllerLoadingOverlay dbProgress={100} startupInfo={makeStartupInfo()} />
      </ControllerInfoContext.Provider>,
    );
    expect(screen.getByTestId("content-database-recovery-overlay")).toHaveTextContent("Restoring saved content");
    expect(screen.getByText("Downloaded 27 items so far.")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");

    rerender(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: {
          status: "optimizing",
          progress: { stage: "verifying", completed: 39, total: 40 },
        },
      } as never}>
        <ControllerLoadingOverlay dbProgress={100} startupInfo={makeStartupInfo()} />
      </ControllerInfoContext.Provider>,
    );
    expect(screen.getByTestId("content-database-recovery-overlay")).toHaveTextContent("Checking restored content");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "39");
    expect(screen.getByText("39 of 40")).toBeInTheDocument();
  });

  it("shows the approved compact banner and keeps technical diagnostics out of the app", () => {
    render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: {
          status: "deferred",
          savedContentAvailable: true,
          reason: "single-context-prerequisite",
          message: "Close other windows sharing this storage.",
          record: {
            status: "deferred",
            originalMetrics: {
              documentCount: 1,
              metadataBytes: 8_322_999,
              nodeEntries: 136_916,
              duplicateNodeEntries: 134_498,
              complexDocumentCount: 1,
            },
          },
        },
        retryContentDatabaseRecovery: jest.fn(),
      } as never}>
        <ControllerLoadingOverlay dbProgress={null} startupInfo={makeStartupInfo()} />
      </ControllerInfoContext.Provider>,
    );

    expect(screen.getByTestId("content-database-recovery-deferred-banner")).toBeInTheDocument();
    expect(screen.queryByTestId("content-database-recovery-deferred")).toBeNull();
    expect(screen.getByText("Sync paused")).toBeInTheDocument();
    expect(screen.getByText("WorshipSync needs to fix an issue on this device before your changes can sync.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fix sync" })).toBeInTheDocument();
    expect(screen.queryByText(/More details|Show technical details|136,916|134,498|single-context-prerequisite/)).toBeNull();
    expect(screen.queryByText(/health finding|revision metadata|duplicate/i)).toBeNull();
    const fixSyncButton = screen.getByRole("button", { name: "Fix sync" });
    fireEvent.click(fixSyncButton);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Fix synchronization");
    expect(dialog).toHaveTextContent("WorshipSync needs to repair how content is stored on this device.");
    expect(dialog).toHaveTextContent("Save any unfinished work and close any other open WorshipSync tabs or windows before continuing.");
    expect(screen.getByRole("button", { name: "Fix and restart" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Fix sync" })).toBeEnabled();
  });

  it("keeps the screen blocked until the selected copy has passed the offline readiness check", () => {
    render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: {
          status: "deferred",
          savedContentAvailable: false,
          reason: "network-or-authentication",
        },
        retryContentDatabaseRecovery: jest.fn(),
      } as never}>
        <ControllerLoadingOverlay dbProgress={100} startupInfo={makeStartupInfo({ stage: "completed" })} />
      </ControllerInfoContext.Provider>,
    );

    expect(screen.getByTestId("content-database-recovery-deferred")).toBeInTheDocument();
    expect(screen.queryByTestId("content-database-recovery-deferred-banner")).toBeNull();
    expect(screen.getByText(/can't reach the server/i)).toBeInTheDocument();
    expect(screen.getByText(/reconnect to the internet and sign in if asked/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("explains that recovery needs normal startup before retrying", () => {
    render(
      <ControllerInfoContext.Provider value={{
        isContentDatabaseRecoveryEnabled: false,
        contentDatabaseRecovery: {
          status: "deferred",
          savedContentAvailable: false,
          reason: "recovery-disabled-after-deferral",
        },
        retryContentDatabaseRecovery: jest.fn(),
      } as never}>
        <ControllerLoadingOverlay dbProgress={null} startupInfo={makeStartupInfo()} />
      </ControllerInfoContext.Provider>,
    );

    expect(screen.getByTestId("content-database-recovery-deferred")).toHaveTextContent("Close this screen and reopen WorshipSync normally to try again.");
    expect(screen.getByTestId("content-database-recovery-deferred")).toHaveTextContent("can't sync changes here");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("offers a safe retry after normal startup resumes", () => {
    const retryContentDatabaseRecovery = jest.fn();
    render(
      <ControllerInfoContext.Provider value={{
        isContentDatabaseRecoveryEnabled: true,
        contentDatabaseRecovery: {
          status: "deferred",
          savedContentAvailable: true,
          reason: "recovery-disabled-after-deferral",
        },
        retryContentDatabaseRecovery,
      } as never}>
        <ControllerLoadingOverlay dbProgress={100} startupInfo={makeStartupInfo({ stage: "completed" })} />
      </ControllerInfoContext.Provider>,
    );

    expect(screen.getByTestId("content-database-recovery-deferred-banner")).toHaveTextContent("Sync is still paused on this device. Try again to restore it.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("WorshipSync will try to restore sync on this device.");
    expect(dialog).toHaveTextContent("Save any unfinished work and close any other open WorshipSync tabs or windows before continuing.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(retryContentDatabaseRecovery).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  });

  it("shows a connection-specific action when saved content is available", () => {
    render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: {
          status: "deferred",
          savedContentAvailable: true,
          reason: "network-or-authentication",
        },
        retryContentDatabaseRecovery: jest.fn(),
      } as never}>
        <ControllerLoadingOverlay dbProgress={100} startupInfo={makeStartupInfo({ stage: "completed" })} />
      </ControllerInfoContext.Provider>,
    );

    expect(screen.getByTestId("content-database-recovery-deferred-banner")).toHaveTextContent("Reconnect to the internet and sign in if asked");
    expect(screen.queryByText(/close other WorshipSync windows sharing this storage/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("does not replay recovery success from persistent completed status", () => {
    const completedRecovery = {
      status: "complete" as const,
      completedAt: Date.now(),
      syncResumed: true,
    };
    const { rerender } = render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: completedRecovery,
      } as never}>
        <ControllerLoadingOverlay
          dbProgress={100}
          startupInfo={makeStartupInfo({ stage: "completed" })}
          connectionStatus={{ status: "connected", retryCount: 0 }}
        />
      </ControllerInfoContext.Provider>,
    );

    expect(screen.queryByText(/Sync restored/)).toBeNull();
    rerender(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: completedRecovery,
      } as never}>
        <ControllerLoadingOverlay
          dbProgress={100}
          startupInfo={makeStartupInfo({ stage: "completed" })}
          connectionStatus={{ status: "retrying", retryCount: 1 }}
        />
      </ControllerInfoContext.Provider>,
    );
    expect(screen.queryByText(/Sync restored/)).toBeNull();
  });

  it("gives a plain next step after a live-sync failure without promising local data is available", () => {
    render(
      <ControllerLoadingOverlay
        dbProgress={100}
        startupInfo={makeStartupInfo({ stage: "completed" })}
        connectionStatus={{ status: "failed", retryCount: 0 }}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "WorshipSync couldn't sync your changes. Check your connection, then try again.",
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByText(/saved content on this device is available/i)).toBeNull();
  });

  it("checks the existing Electron updater after terminal database authentication failure", async () => {
    const checkForUpdates = jest.fn().mockResolvedValue({
      available: true,
      updateInfo: { version: "2.60.0" },
    });
    const installUpdate = jest.fn().mockResolvedValue({ ok: true });
    const logout = jest.fn().mockResolvedValue(undefined);
    setElectronApi({
      isElectron: jest.fn().mockResolvedValue(true),
      checkForUpdates,
      installUpdate,
    });
    render(
      <GlobalInfoContext.Provider value={{ logout } as never}>
        <ControllerLoadingOverlay
          dbProgress={42}
          startupInfo={makeStartupInfo({
            stage: "failed",
            failure: {
              kind: "authentication",
              message: "WorshipSync couldn't verify its database session.",
            },
          })}
          connectionStatus={{ status: "failed", failureReason: "authentication", retryCount: 6 }}
        />
      </GlobalInfoContext.Provider>,
    );

    await act(async () => { await Promise.resolve(); });
    expect(checkForUpdates).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeInTheDocument();
    const updateButton = screen.getByRole("button", { name: "Update now" });
    fireEvent.click(updateButton);
    expect(installUpdate).toHaveBeenCalledTimes(1);
  });

  it("keeps authentication recovery available after an Electron update download error", async () => {
    let reportUpdateError: ((error: { message: string }) => void) | undefined;
    const checkForUpdates = jest.fn().mockResolvedValue({ available: true });
    const logout = jest.fn().mockResolvedValue(undefined);
    setElectronApi({
      isElectron: jest.fn().mockResolvedValue(true),
      checkForUpdates,
      onUpdateError: jest.fn((callback) => {
        reportUpdateError = callback;
        return jest.fn();
      }),
    });

    render(
      <GlobalInfoContext.Provider value={{ logout } as never}>
        <ControllerLoadingOverlay
          dbProgress={42}
          startupInfo={makeStartupInfo({
            stage: "failed",
            failure: { kind: "authentication", message: "Session expired." },
          })}
          connectionStatus={{ status: "failed", failureReason: "authentication", retryCount: 6 }}
        />
      </GlobalInfoContext.Provider>,
    );

    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole("button", { name: "Update now" })).toBeInTheDocument();
    act(() => reportUpdateError?.({ message: "download failed" }));

    expect(screen.getByRole("status")).toHaveTextContent(
      "The Electron update failed. Sign in again or reconnect to continue.",
    );
    expect(screen.queryByRole("button", { name: "Update now" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeEnabled();
  });

  it("disables recovery while installation starts and restores it when installUpdate returns ok false", async () => {
    let finishInstall: ((result: { ok: true } | { ok: false; error?: string }) => void) | undefined;
    const installUpdate = jest.fn(() => new Promise<{ ok: true } | { ok: false; error?: string }>((resolve) => {
      finishInstall = resolve;
    }));
    const logout = jest.fn().mockResolvedValue(undefined);
    setElectronApi({
      isElectron: jest.fn().mockResolvedValue(true),
      checkForUpdates: jest.fn().mockResolvedValue({ available: true }),
      installUpdate,
    });

    render(
      <GlobalInfoContext.Provider value={{ logout } as never}>
        <ControllerLoadingOverlay
          dbProgress={42}
          startupInfo={makeStartupInfo({
            stage: "failed",
            failure: { kind: "authentication", message: "Session expired." },
          })}
          connectionStatus={{ status: "failed", failureReason: "authentication", retryCount: 6 }}
        />
      </GlobalInfoContext.Provider>,
    );

    await act(async () => { await Promise.resolve(); });
    fireEvent.click(screen.getByRole("button", { name: "Update now" }));
    expect(installUpdate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Starting update…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeDisabled();

    await act(async () => { finishInstall?.({ ok: false, error: "Install unavailable" }); });
    expect(screen.getByRole("status")).toHaveTextContent(
      "WorshipSync couldn't start the update. Sign in again or reconnect to continue.",
    );
    expect(screen.getByRole("button", { name: "Update now" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeEnabled();
    expect(screen.queryByText(/from About/i)).not.toBeInTheDocument();
  });

  it("restores authentication recovery when installUpdate rejects", async () => {
    const logout = jest.fn().mockResolvedValue(undefined);
    setElectronApi({
      isElectron: jest.fn().mockResolvedValue(true),
      checkForUpdates: jest.fn().mockResolvedValue({ available: true }),
      installUpdate: jest.fn().mockRejectedValue(new Error("Install failed")),
    });

    render(
      <GlobalInfoContext.Provider value={{ logout } as never}>
        <ControllerLoadingOverlay
          dbProgress={100}
          startupInfo={makeStartupInfo({ stage: "completed" })}
          connectionStatus={{ status: "failed", failureReason: "authentication", retryCount: 6 }}
        />
      </GlobalInfoContext.Provider>,
    );

    await act(async () => { await Promise.resolve(); });
    fireEvent.click(screen.getByRole("button", { name: "Update now" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Sign in again" })).toBeEnabled());

    expect(screen.getByTestId("database-connection-banner")).toHaveTextContent(
      "WorshipSync couldn't start the update. Sign in again or reconnect to continue.",
    );
    expect(screen.getByRole("button", { name: "Update now" })).toBeEnabled();
    expect(screen.queryByText(/from About/i)).not.toBeInTheDocument();
  });

  it("offers sign-in for terminal authentication failure when no Electron update is available", async () => {
    const checkForUpdates = jest.fn().mockResolvedValue({ available: false });
    const logout = jest.fn().mockResolvedValue(undefined);
    setElectronApi({
      isElectron: jest.fn().mockResolvedValue(true),
      checkForUpdates,
    });
    render(
      <GlobalInfoContext.Provider value={{ logout } as never}>
        <ControllerLoadingOverlay
          dbProgress={42}
          startupInfo={makeStartupInfo({
            stage: "failed",
            failure: { kind: "authentication", message: "Session expired." },
          })}
          connectionStatus={{ status: "failed", failureReason: "authentication", retryCount: 6 }}
        />
      </GlobalInfoContext.Provider>,
    );

    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Sign in again" })).toBeEnabled());
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it.each([
    { dbProgress: 42, surface: "startup overlay" },
    { dbProgress: 100, surface: "connection banner" },
  ])("guards repeated Sign in again clicks and restores the action after logout fails in the $surface", async ({ dbProgress }) => {
    let rejectLogout: ((reason?: unknown) => void) | undefined;
    const checkForUpdates = jest.fn(() => new Promise<{ available: boolean }>(() => {}));
    const logout = jest.fn(() => new Promise<void>((_resolve, reject) => {
      rejectLogout = reject;
    }));
    setElectronApi({
      isElectron: jest.fn().mockResolvedValue(true),
      checkForUpdates,
    });
    render(
      <GlobalInfoContext.Provider value={{ logout } as never}>
        <ControllerLoadingOverlay
          dbProgress={dbProgress}
          startupInfo={dbProgress === 100
            ? makeStartupInfo({ stage: "completed" })
            : makeStartupInfo({
                stage: "failed",
                failure: { kind: "authentication", message: "Session expired." },
              })}
          connectionStatus={{ status: "failed", failureReason: "authentication", retryCount: 6 }}
        />
      </GlobalInfoContext.Provider>,
    );

    expect(checkForUpdates).toHaveBeenCalledTimes(1);
    const signInButton = screen.getByRole("button", { name: "Sign in again" });
    fireEvent.click(signInButton);
    fireEvent.click(signInButton);

    expect(logout).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Signing out…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Signing out…" })).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      rejectLogout?.(new Error("Sign out failed"));
      await Promise.resolve();
    });

    expect(screen.getByText("WorshipSync couldn't open sign in. Try again.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeEnabled();
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it("reconnects a paired workstation after auth failure without signing out or clearing its pairing", async () => {
    const logout = jest.fn().mockResolvedValue(undefined);
    const recoverContentReplication = jest.fn().mockResolvedValue(undefined);
    render(
      <GlobalInfoContext.Provider value={{ logout, sessionKind: "workstation" } as never}>
        <ControllerInfoContext.Provider value={{ recoverContentReplication } as never}>
          <ControllerLoadingOverlay
            dbProgress={42}
            startupInfo={makeStartupInfo({
              stage: "failed",
              failure: { kind: "authentication", message: "Session expired." },
            })}
            connectionStatus={{ status: "failed", failureReason: "authentication", retryCount: 6 }}
          />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Reconnect" })).toBeEnabled());

    expect(recoverContentReplication).toHaveBeenCalledTimes(1);
    expect(logout).not.toHaveBeenCalled();
  });

  it("offers retry for terminal connection failures and removes the banner after recovery", async () => {
    const recoverContentReplication = jest.fn().mockResolvedValue(undefined);
    const status = { status: "failed" as const, failureReason: "server-connection" as const, retryCount: 3 };
    const makeTree = (connectionStatus: typeof status | { status: "connected"; retryCount: number }) => (
      <ControllerInfoContext.Provider value={{ recoverContentReplication } as never}>
        <ControllerLoadingOverlay
          dbProgress={100}
          startupInfo={makeStartupInfo({
            stage: connectionStatus.status === "failed" ? "failed" : "completed",
            failure: connectionStatus.status === "failed"
              ? { kind: "server-connection", message: "The server is unavailable." }
              : null,
          })}
          connectionStatus={connectionStatus}
        />
      </ControllerInfoContext.Provider>
    );
    const view = render(makeTree(status));

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await act(async () => { await Promise.resolve(); });
    expect(recoverContentReplication).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("database-connection-banner")).toBeInTheDocument();

    view.rerender(makeTree({ status: "connected", retryCount: 0 }));
    expect(screen.queryByTestId("database-connection-banner")).not.toBeInTheDocument();
  });

  it("clears a terminal authentication banner when the database session recovers", () => {
    const startupInfo = makeStartupInfo({
      stage: "failed",
      failure: { kind: "authentication", message: "Session expired." },
    });
    const { rerender } = render(
      <ControllerLoadingOverlay
        dbProgress={100}
        startupInfo={startupInfo}
        connectionStatus={{ status: "failed", failureReason: "authentication", retryCount: 6 }}
      />,
    );
    expect(screen.getByTestId("database-connection-banner")).toBeInTheDocument();

    rerender(
      <ControllerLoadingOverlay
        dbProgress={100}
        startupInfo={startupInfo}
        connectionStatus={{ status: "connected", retryCount: 0 }}
      />,
    );

    expect(screen.queryByTestId("database-connection-banner")).not.toBeInTheDocument();
  });

  it("dismisses the failure message without changing the failed sync state", () => {
    render(
      <ControllerLoadingOverlay
        dbProgress={100}
        startupInfo={makeStartupInfo({ stage: "completed" })}
        connectionStatus={{ status: "failed", failureReason: "server-connection", retryCount: 2 }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Dismiss sync message" }));
    expect(screen.queryByTestId("database-connection-banner")).not.toBeInTheDocument();
    expect(screen.queryByText("Sync restored")).not.toBeInTheDocument();
  });

  it("shows an escalated authentication failure after a connection banner was dismissed", () => {
    const makeTree = (failureReason: "server-connection" | "authentication", message: string) => (
      <GlobalInfoContext.Provider value={{ logout: jest.fn() } as never}>
        <ControllerLoadingOverlay
          dbProgress={100}
          startupInfo={makeStartupInfo({ stage: "completed" })}
          connectionStatus={{ status: "failed", failureReason, retryCount: 2, message }}
        />
      </GlobalInfoContext.Provider>
    );
    const view = render(makeTree("server-connection", "The server is unavailable."));

    expect(screen.getByTestId("database-connection-banner")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss sync message" }));
    expect(screen.queryByTestId("database-connection-banner")).not.toBeInTheDocument();

    view.rerender(makeTree("authentication", "Sign in again before sync can continue."));

    expect(screen.getByTestId("database-connection-banner")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeInTheDocument();
  });

  it("shows no recovery notice for a healthy installation after an app update", () => {
    render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: { status: "healthy", savedContentAvailable: true },
      } as never}>
        <ControllerLoadingOverlay
          dbProgress={100}
          startupInfo={makeStartupInfo({ stage: "completed" })}
          connectionStatus={{ status: "connected", retryCount: 0 }}
        />
      </ControllerInfoContext.Provider>,
    );

    expect(screen.queryByTestId("content-database-recovery-deferred-banner")).toBeNull();
    expect(screen.queryByTestId("content-database-recovery-overlay")).toBeNull();
    expect(screen.queryByTestId("controller-loading-overlay")).toBeNull();
  });

  it("removes the deferred banner after success without rendering a success banner", () => {
    const { rerender } = render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: {
          status: "deferred",
          savedContentAvailable: true,
          reason: "single-context-prerequisite",
        },
        retryContentDatabaseRecovery: jest.fn(),
      } as never}>
        <ControllerLoadingOverlay dbProgress={100} startupInfo={makeStartupInfo({ stage: "completed" })} />
      </ControllerInfoContext.Provider>,
    );
    expect(screen.getByTestId("content-database-recovery-deferred-banner")).toBeInTheDocument();

    rerender(
      <ControllerInfoContext.Provider value={{
      contentDatabaseRecovery: { status: "complete", completedAt: Date.now(), syncResumed: true },
      } as never}>
        <ControllerLoadingOverlay
          dbProgress={100}
          startupInfo={makeStartupInfo({ stage: "completed" })}
          connectionStatus={{ status: "connected", retryCount: 0 }}
        />
      </ControllerInfoContext.Provider>,
    );
    expect(screen.queryByTestId("content-database-recovery-deferred-banner")).toBeNull();
    expect(screen.queryByText(/Sync restored/)).toBeNull();
  });

  it("requires confirmation before restarting an ordinary recovery", async () => {
    const retryContentDatabaseRecovery = jest.fn().mockResolvedValue(true);
    render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: {
          status: "deferred",
          savedContentAvailable: true,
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

    fireEvent.click(screen.getByRole("button", { name: "Fix sync" }));
    expect(retryContentDatabaseRecovery).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Fix and restart" }));
    await waitFor(() => expect(retryContentDatabaseRecovery).toHaveBeenCalledWith(true));
  });

  it("returns to a usable banner when the confirmation is canceled", () => {
    const retryContentDatabaseRecovery = jest.fn();
    render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: { status: "deferred", savedContentAvailable: true, reason: "multiple-contexts" },
        retryContentDatabaseRecovery,
      } as never}>
        <ControllerLoadingOverlay
          dbProgress={100}
          startupInfo={makeStartupInfo({ stage: "completed" })}
          connectionStatus={{ status: "failed", retryCount: 0 }}
        />
      </ControllerInfoContext.Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Fix sync" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(retryContentDatabaseRecovery).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Fix sync" })).toBeEnabled();
  });

  it("keeps retry pending when the provider is reloading", async () => {
    const retryContentDatabaseRecovery = jest.fn().mockResolvedValue(true);
    render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: { status: "deferred", savedContentAvailable: true, reason: "multiple-contexts" },
        retryContentDatabaseRecovery,
      } as never}>
        <ControllerLoadingOverlay
          dbProgress={100}
          startupInfo={makeStartupInfo({ stage: "completed" })}
          connectionStatus={{ status: "failed", retryCount: 0 }}
        />
      </ControllerInfoContext.Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Fix sync" }));
    fireEvent.click(screen.getByRole("button", { name: "Fix and restart" }));
    await waitFor(() => expect(retryContentDatabaseRecovery).toHaveBeenCalledWith(true));
    expect(screen.getByRole("button", { name: "Restarting…" })).toBeDisabled();
  });

  it("explains when recovery backoff temporarily prevents a retry", async () => {
    const retryAfter = Date.now() + 60_000;
    const retryContentDatabaseRecovery = jest.fn().mockResolvedValue(false);
    render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: {
          status: "deferred",
          savedContentAvailable: true,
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

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Try again after");
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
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

    expect(screen.getByText(/couldn't confirm saved content on this device/i)).toBeInTheDocument();
    expect(screen.getByText(/contact support before clearing saved content/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("explains that a deferred recovery needs normal startup before retry", () => {
    render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: {
          status: "deferred",
          savedContentAvailable: true,
          reason: "recovery-disabled-after-deferral",
          message: "The saved content refresh is paused. Saved content remains available on this device, but changes from this device are paused too.",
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

    expect(screen.getByRole("alert")).toHaveTextContent("Close this screen and reopen WorshipSync normally to try again");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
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

    expect(screen.getByText("42% complete")).toBeInTheDocument();
    expect(screen.getByTestId("startup-stage")).toHaveTextContent(
      "Syncing your church’s content…",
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
    expect(screen.getByText("42% complete")).toBeInTheDocument();
  });

  it("keeps routine startup reconnection out of the overlay status notices", () => {
    render(
      <ControllerLoadingOverlay
        dbProgress={null}
        startupInfo={makeStartupInfo({ stage: "reconnecting" })}
        connectionStatus={{ status: "retrying", retryCount: 3 }}
      />,
    );

    expect(screen.getByTestId("startup-stage")).toHaveTextContent("Reconnecting to the server");
    expect(screen.queryByText(/automatically try again/)).not.toBeInTheDocument();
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

  it("keeps routine reconnection banner-free while preserving actionable failure banners", () => {
    const { rerender } = render(
      <ControllerLoadingOverlay
        dbProgress={100}
        connectionStatus={{ status: "retrying", retryCount: 1 }}
      />,
    );

    expect(screen.queryByTestId("database-connection-banner")).not.toBeInTheDocument();
    expect(screen.queryByText(/WorshipSync is reconnecting/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("loading-logo")).toBeNull();

    rerender(
      <ControllerLoadingOverlay
        dbProgress={100}
        connectionStatus={{
          status: "failed",
          failureReason: "server-connection",
          retryCount: 6,
          message: "WorshipSync couldn't reconnect to the server. Check your connection, then try again.",
        }}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "WorshipSync couldn't reconnect to the server. Check your connection, then try again.",
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("keeps the logo continuous while the standalone bootstrap screen rotates its copy", () => {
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
    expect(screen.getAllByText("Preparing your workspace…")).toHaveLength(1);

    act(() => jest.advanceTimersByTime(4500));
    expect(screen.getAllByText("Getting everything in place…")).toHaveLength(1);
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
      "Syncing your church’s content…",
    );
  });
});
