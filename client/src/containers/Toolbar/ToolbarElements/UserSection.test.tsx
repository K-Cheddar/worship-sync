import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import UserSection from "./UserSection";
import ControllerLoadingOverlay from "../../../components/ControllerPageShell/ControllerLoadingOverlay";
import { GlobalInfoContext } from "../../../context/globalInfo";
import { ControllerInfoContext } from "../../../context/controllerInfo";
import { useChat } from "../../../chat/ChatContext";
import {
  createMockControllerContext,
  createMockGlobalInfo,
} from "../../../test/mocks";
import {
  beginContentDatabaseSession,
  trackContentReplication,
} from "../../../utils/contentReplicationActivity";

jest.mock("../../../chat/ChatContext", () => ({
  useChat: jest.fn(() => null),
}));

jest.mock("../../../chat/ChatLauncher", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("firebase/auth", () => ({
  onAuthStateChanged: jest.fn((_auth, callback) => {
    callback({ displayName: "Alex Operator" });
    return () => undefined;
  }),
}));

jest.mock("../../../firebase/apps", () => ({
  getHumanAuth: jest.fn(() => ({})),
}));

const mockedUseChat = jest.mocked(useChat);

jest.mock("../../../hooks", () => ({
  useSelector: () => false,
}));

jest.mock("../../../components/Button/Button", () => ({
  __esModule: true,
  default: ({
    children,
    onClick,
    className,
    disabled,
    type = "button",
    "aria-label": ariaLabel,
  }: {
    children?: ReactNode;
    onClick?: () => void;
    className?: string;
    disabled?: boolean;
    type?: "button" | "submit" | "reset";
    "aria-label"?: string;
  }) => (
    <button
      type={type}
      className={className}
      disabled={disabled}
      aria-label={ariaLabel}
      onClick={onClick}
    >
      {children}
    </button>
  ),
}));

jest.mock("../../../components/PopOver/PopoverPanel", () => ({
  __esModule: true,
  default: ({
    children,
    TriggeringButton,
  }: {
    children: ReactNode;
    TriggeringButton: ReactNode;
  }) => (
    <div>
      {TriggeringButton}
      <div>{children}</div>
    </div>
  ),
}));

jest.mock("../../../components/Input/Input", () => ({
  __esModule: true,
  default: ({
    value,
    onChange,
  }: {
    value: string;
    onChange: (value: string) => void;
  }) => (
    <input
      aria-label="Display name"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

jest.mock("../../../components/ChurchLogoImg", () => ({
  ChurchLogoImg: () => <div>Logo</div>,
}));

jest.mock("../../../components/Icon/Icon", () => ({
  __esModule: true,
  default: () => <div />,
}));

describe("UserSection", () => {
  beforeEach(() => {
    mockedUseChat.mockReturnValue(null);
  });

  it("uses a compact responsive account summary with a 44px touch target", () => {
    const databaseName = "toolbar-compact-synced";
    const contentSession = beginContentDatabaseSession(databaseName);
    contentSession.markLiveReplicationComplete();
    const globalInfo = createMockGlobalInfo({
      user: "Alex Operator",
      userEmail: "alex@example.com",
      churchName: "Fixture Church",
      sessionKind: "human",
    });
    const controllerInfo = createMockControllerContext({ db: { name: databaseName } as never });

    render(
      <GlobalInfoContext.Provider value={globalInfo as never}>
        <ControllerInfoContext.Provider value={controllerInfo as never}>
          <UserSection variant="responsiveCompact" />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>
    );

    const accountButton = screen.getByRole("button", { name: /Account: Alex Operator/i });
    expect(accountButton).toHaveClass("min-h-[44px]!", "max-lg:min-h-[44px]!", "lg:min-h-0!", "lg:p-0!");
    expect(accountButton).toHaveTextContent("Synced");
    expect(accountButton).toHaveTextContent("Alex");
    expect(screen.getAllByText("Fixture Church").some((node) => node.classList.contains("max-lg:hidden"))).toBe(true);
    contentSession.release();
  });

  it.each(["compact", "responsiveCompact"] as const)(
    "stacks sync above long display names for the %s controller mode",
    (variant) => {
      const longDisplayName =
        "AlexandriaWithANameThatIsMuchLongerThanTheAvailableToolbarSpace";
      mockedUseChat.mockReturnValue({ unreadCount: 4 } as never);
      const globalInfo = createMockGlobalInfo({
        user: longDisplayName,
        churchName: "Fixture Church",
        sessionKind: "human",
      });
      const controllerInfo = createMockControllerContext({
        isMobile: true,
        connectionStatus: { status: "retrying", retryCount: 1 },
      });

      render(
        <GlobalInfoContext.Provider value={globalInfo as never}>
          <ControllerInfoContext.Provider value={controllerInfo as never}>
            <UserSection variant={variant} />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>,
      );

      const summary = screen.getByTestId("toolbar-account-summary");
      const syncSummary = screen.getByTestId("toolbar-sync-summary");
      const displayName = screen.getByTestId("toolbar-display-name");
      expect(summary).toHaveClass("max-md:flex-col", "max-md:items-center");
      expect(syncSummary).toHaveClass("max-md:min-w-[4.5rem]");
      expect(displayName).toHaveClass("max-md:max-w-full", "max-md:text-center");
      expect(screen.getByRole("button", { name: /Account:/i })).toHaveTextContent(
        "Syncing...",
      );
      expect(screen.getByRole("button", { name: /Account:/i })).toHaveTextContent(
        "4",
      );
    },
  );

  it("keeps the application toolbar account summary horizontal and touch accessible", () => {
    const databaseName = "toolbar-application-synced";
    const contentSession = beginContentDatabaseSession(databaseName);
    contentSession.markLiveReplicationComplete();
    const globalInfo = createMockGlobalInfo({
      user: "Alex Operator",
      userEmail: "alex@example.com",
      churchName: "Fixture Church",
      sessionKind: "human",
    });
    const controllerInfo = createMockControllerContext({ db: { name: databaseName } as never });

    render(
      <GlobalInfoContext.Provider value={globalInfo as never}>
        <ControllerInfoContext.Provider value={controllerInfo as never}>
          <UserSection variant="toolbarCompact" />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>,
    );

    const accountButton = screen.getByRole("button", { name: /Account: Alex Operator/i });
    expect(accountButton).toHaveClass("max-lg:min-h-[44px]!", "max-lg:min-w-[44px]!", "lg:min-h-0!");
    expect(accountButton).toHaveTextContent("Synced");
    expect(accountButton).toHaveTextContent("Alex");
    expect(accountButton).toHaveClass("font-normal");
    contentSession.release();
  });

  it("shows Syncing while content replication is active without a pending autosave", () => {
    const databaseName = "toolbar-replication-status";
    const activity = trackContentReplication(databaseName);
    const contentSession = beginContentDatabaseSession(databaseName);
    contentSession.markLiveReplicationComplete();
    const controllerInfo = createMockControllerContext({ db: { name: databaseName } as never });
    render(
      <GlobalInfoContext.Provider value={createMockGlobalInfo() as never}>
        <ControllerInfoContext.Provider value={controllerInfo as never}>
          <UserSection variant="responsiveCompact" />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>,
    );

    expect(screen.getByText("Syncing...")).toBeInTheDocument();
    act(() => activity.setBusy(false));
    expect(screen.getByText("Synced")).toBeInTheDocument();
    activity.release();
    contentSession.release();
  });

  it("fills toolbar height with the responsive account summary and preserves its phone target", () => {
    const databaseName = "toolbar-responsive-synced";
    const contentSession = beginContentDatabaseSession(databaseName);
    contentSession.markLiveReplicationComplete();
    const globalInfo = createMockGlobalInfo({
      user: "Alex Operator",
      churchName: "Fixture Church",
      sessionKind: "human",
    });
    const controllerInfo = createMockControllerContext({ db: { name: databaseName } as never });
    render(
      <GlobalInfoContext.Provider value={globalInfo as never}>
        <ControllerInfoContext.Provider value={controllerInfo as never}>
          <UserSection variant="responsiveCompact" fillHeight />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>,
    );

    const accountButton = screen.getByRole("button", { name: /Account: Alex Operator/i });
    expect(accountButton).toHaveClass("h-full", "min-h-[44px]!", "max-lg:min-h-[44px]!");
    expect(accountButton).toHaveTextContent("Synced");
    expect(accountButton).toHaveTextContent("Alex");
    contentSession.release();
  });

  it("keeps Syncing when activity is idle but live replication has not caught up", () => {
    const databaseName = "toolbar-stalled-replication";
    const contentSession = beginContentDatabaseSession(databaseName);
    const controllerInfo = createMockControllerContext({
      db: { name: databaseName } as never,
      connectionStatus: { status: "connected", retryCount: 0 },
    });

    render(
      <GlobalInfoContext.Provider value={createMockGlobalInfo() as never}>
        <ControllerInfoContext.Provider value={controllerInfo as never}>
          <UserSection variant="responsiveCompact" />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>,
    );

    expect(screen.getByText("Syncing...")).toBeInTheDocument();
    expect(screen.queryByText("Synced")).not.toBeInTheDocument();
    contentSession.release();
  });

  it("does not report Synced after a connection failure and shows retry recovery as Syncing", () => {
    const globalInfo = createMockGlobalInfo();
    const failedContext = createMockControllerContext({
      connectionStatus: { status: "failed", retryCount: 3, message: "Sync failed" },
    });
    const retryingContext = createMockControllerContext({
      connectionStatus: { status: "retrying", retryCount: 1 },
    });
    const renderSection = (controllerInfo: ReturnType<typeof createMockControllerContext>) => (
      <GlobalInfoContext.Provider value={globalInfo as never}>
        <ControllerInfoContext.Provider value={controllerInfo as never}>
          <UserSection variant="responsiveCompact" />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>
    );

    const view = render(renderSection(failedContext));
    expect(screen.queryByText("Synced")).not.toBeInTheDocument();
    expect(screen.queryByText("Syncing...")).not.toBeInTheDocument();
    expect(screen.getByText("Sync paused")).toBeInTheDocument();

    view.rerender(renderSection(retryingContext));
    expect(screen.getByText("Syncing...")).toBeInTheDocument();
    expect(screen.queryByText("Synced")).not.toBeInTheDocument();
    expect(screen.queryByText("Sync paused")).not.toBeInTheDocument();
  });

  it("returns to Synced after automatic reconnection and live replication catch up", () => {
    const databaseName = "toolbar-reconnected-sync";
    const contentSession = beginContentDatabaseSession(databaseName);
    contentSession.markLiveReplicationComplete();
    const globalInfo = createMockGlobalInfo();
    const renderSection = (status: "retrying" | "connected") => (
      <GlobalInfoContext.Provider value={globalInfo as never}>
        <ControllerInfoContext.Provider value={createMockControllerContext({
          db: { name: databaseName } as never,
          connectionStatus: { status, retryCount: status === "retrying" ? 1 : 0 },
        }) as never}>
          <UserSection variant="responsiveCompact" />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>
    );

    const view = render(renderSection("retrying"));
    expect(screen.getByText("Syncing...")).toBeInTheDocument();
    expect(screen.queryByText("Synced")).not.toBeInTheDocument();

    view.rerender(renderSection("connected"));
    expect(screen.getByText("Synced")).toBeInTheDocument();
    expect(screen.queryByText("Syncing...")).not.toBeInTheDocument();
    contentSession.release();
  });

  it("keeps the paused sync indicator after dismissing a connection banner", () => {
    const controllerInfo = createMockControllerContext({
      connectionStatus: { status: "failed", failureReason: "server-connection", retryCount: 2 },
    });
    render(
      <GlobalInfoContext.Provider value={createMockGlobalInfo() as never}>
        <ControllerInfoContext.Provider value={controllerInfo as never}>
          <ControllerLoadingOverlay
            dbProgress={100}
            connectionStatus={controllerInfo.connectionStatus}
          />
          <UserSection variant="responsiveCompact" />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>,
    );

    expect(screen.getByTestId("database-connection-banner")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss sync message" }));

    expect(screen.queryByTestId("database-connection-banner")).not.toBeInTheDocument();
    expect(screen.getByText("Sync paused")).toBeInTheDocument();
    expect(screen.queryByText("Synced")).not.toBeInTheDocument();
  });

  it("does not count displays in the active session total", () => {
    const globalInfo = createMockGlobalInfo({
      user: "Alex Operator",
      userEmail: "alex@example.com",
      hostId: "host-1",
      activeInstances: [
        {
          database: "main",
          hostId: "host-1",
          isOnController: true,
          lastActive: new Date().toISOString(),
          user: "Alex Operator",
          name: "Alex Operator",
          sessionKind: "human",
          presenceSurface: "controller",
          presenceRoute: "/controller",
        },
        {
          database: "main",
          hostId: "display-1",
          isOnController: false,
          lastActive: new Date().toISOString(),
          user: "Projector PC",
          name: "Projector PC",
          sessionKind: "display",
          presenceSurface: "display",
          presenceRoute: "/projector",
        },
      ],
    });
    const controllerInfo = createMockControllerContext();

    render(
      <GlobalInfoContext.Provider value={globalInfo as never}>
        <ControllerInfoContext.Provider value={controllerInfo as never}>
          <UserSection />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>
    );

    expect(
      screen.getByRole("button", { name: /1 active session/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /2 active sessions/i }),
    ).not.toBeInTheDocument();
  });

  it("shows inline edit button next to name and toggles edit mode", () => {
    const updateSelfDisplayName = jest.fn().mockResolvedValue(true);
    const globalInfo = createMockGlobalInfo({
      user: "Alex Operator",
      userEmail: "alex@example.com",
      sessionKind: "human",
      updateSelfDisplayName,
    });
    const controllerInfo = createMockControllerContext();

    render(
      <GlobalInfoContext.Provider value={globalInfo as never}>
        <ControllerInfoContext.Provider value={controllerInfo as never}>
          <UserSection />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>
    );

    expect(screen.getByRole("button", { name: /edit name/i })).toBeInTheDocument();
    expect(screen.queryByLabelText("Display name")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /edit name/i }));

    expect(screen.getByLabelText("Display name")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /cancel/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /save/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));

    expect(screen.queryByLabelText("Display name")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /edit name/i })).toBeInTheDocument();
  });

  it("groups display routes into a single expandable row", () => {
    const globalInfo = createMockGlobalInfo({
      user: "Alex Operator",
      userEmail: "alex@example.com",
      hostId: "host-1",
      activeInstances: [
        {
          database: "main",
          hostId: "host-1",
          isOnController: true,
          lastActive: new Date().toISOString(),
          user: "Alex Operator",
          name: "Alex Operator",
          sessionKind: "human",
          presenceSurface: "controller",
          presenceRoute: "/controller",
        },
        {
          database: "main",
          hostId: "display-1",
          isOnController: false,
          lastActive: new Date().toISOString(),
          user: "Projector PC",
          name: "Projector PC",
          sessionKind: "display",
          presenceSurface: "display",
          presenceRoute: "/projector",
        },
        {
          database: "main",
          hostId: "display-2",
          isOnController: false,
          lastActive: new Date().toISOString(),
          user: "Stream Mac",
          name: "Stream Mac",
          sessionKind: "display",
          presenceSurface: "display",
          presenceRoute: "/stream",
        },
      ],
    });
    const controllerInfo = createMockControllerContext();

    render(
      <GlobalInfoContext.Provider value={globalInfo as never}>
        <ControllerInfoContext.Provider value={controllerInfo as never}>
          <UserSection />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>
    );

    expect(screen.getAllByText("Alex Operator").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /2 displays/i })).toBeInTheDocument();
    expect(screen.queryByText("Projector PC")).not.toBeInTheDocument();
    expect(screen.queryByText("Stream Mac")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /2 displays/i }));

    expect(screen.getByText("Projector PC")).toBeInTheDocument();
    expect(screen.getByText("Stream Mac")).toBeInTheDocument();
    expect(screen.getByText("Projector")).toBeInTheDocument();
    expect(screen.getByText("Stream")).toBeInTheDocument();
  });

  it("keeps email notifications collapsed until expanded", () => {
    const setNotificationPreference = jest.fn().mockResolvedValue(true);
    const globalInfo = createMockGlobalInfo({
      user: "Alex Operator",
      userEmail: "alex@example.com",
      sessionKind: "human",
      notificationPreferences: {
        scheduleAssignments: "default",
        scheduleReminders: "off",
        scheduleResponses: "default",
        intakeSubmissions: "off",
      },
      setNotificationPreference,
    });
    const controllerInfo = createMockControllerContext();

    render(
      <GlobalInfoContext.Provider value={globalInfo as never}>
        <ControllerInfoContext.Provider value={controllerInfo as never}>
          <UserSection />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>
    );

    expect(
      screen.getByRole("button", { name: /email notifications/i }),
    ).toBeInTheDocument();
    expect(screen.getByText("3 of 5 on")).toBeInTheDocument();
    expect(
      screen.queryByRole("switch", { name: /email me when i am scheduled/i }),
    ).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /email notifications/i }),
    );

    expect(
      screen.getByRole("switch", { name: /email me when i am scheduled/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("switch", {
        name: /email me reminders before i serve/i,
      }),
    ).toBeInTheDocument();
  });

  it("shows unread chat count beside active sessions instead of an overlapping badge", () => {
    mockedUseChat.mockReturnValue({
      available: true,
      unreadCount: 3,
    } as ReturnType<typeof useChat>);
    const globalInfo = createMockGlobalInfo({
      user: "Alex Operator",
      userEmail: "alex@example.com",
      hostId: "host-1",
      activeInstances: [
        {
          database: "main",
          hostId: "host-1",
          isOnController: true,
          lastActive: new Date().toISOString(),
          user: "Alex Operator",
          name: "Alex Operator",
          sessionKind: "human",
          presenceSurface: "controller",
          presenceRoute: "/controller",
        },
      ],
    });
    const controllerInfo = createMockControllerContext({ isMobile: false });

    render(
      <GlobalInfoContext.Provider value={globalInfo as never}>
        <ControllerInfoContext.Provider value={controllerInfo as never}>
          <UserSection />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>,
    );

    const accountButton = screen.getByRole("button", {
      name: /3 unread team chat messages/i,
    });
    expect(accountButton).toHaveTextContent("1");
    expect(accountButton).toHaveTextContent("3");
    expect(
      screen.getByTitle("3 unread team chat messages"),
    ).toBeInTheDocument();
    expect(screen.getByTitle("Active sessions")).toBeInTheDocument();
  });
});
