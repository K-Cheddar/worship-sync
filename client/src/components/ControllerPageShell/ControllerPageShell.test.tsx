import { fireEvent, render, screen, within } from "@testing-library/react";
import { useContext, useLayoutEffect, useState } from "react";
import ControllerPageShell from "./ControllerPageShell";
import { FocusedLyricsEditorContext } from "./FocusedLyricsEditorContext";
import { useThumbnailPreviewMode } from "../../context/thumbnailPreviewMode";
import { ControllerInfoContext } from "../../context/controllerInfo";

jest.mock("../../containers/Toolbar/Toolbar", () => ({
  __esModule: true,
  default: () => {
    const { setPreviewMode } = require(
      "../../context/thumbnailPreviewMode",
    ).useThumbnailPreviewMode();
    return (
      <button type="button" onClick={() => setPreviewMode("stream")}>
        Select Stream from toolbar
      </button>
    );
  },
}));

const PreviewModeProbe = () => {
  const { previewMode } = useThumbnailPreviewMode();
  return <output data-testid="preview-mode">{previewMode}</output>;
};

const FocusedLyricsEditorProbe = () => {
  const focusedEditor = useContext(FocusedLyricsEditorContext);
  const [isOpen, setIsOpen] = useState(false);

  useLayoutEffect(() => {
    if (!isOpen || !focusedEditor) return;
    focusedEditor.setEditorOpen("test-library-song", true);
    return () => focusedEditor.setEditorOpen("test-library-song", false);
  }, [focusedEditor, isOpen]);

  return (
    <button type="button" onClick={() => setIsOpen((open) => !open)}>
      {isOpen ? "Close focused editor" : "Open focused editor"}
    </button>
  );
};

describe("ControllerPageShell thumbnail preview state", () => {
  it("preserves the original horizontal panel layout around inert content", () => {
    render(
      <ControllerPageShell
        dbProgress={100}
        connectionStatus={{ status: "connected", retryCount: 0 }}
      >
        <div data-testid="left-controller-panel">Left panel</div>
        <div data-testid="right-controller-panel">Right panel</div>
      </ControllerPageShell>,
    );

    expect(screen.getByTestId("controller-interaction-layer")).toHaveClass(
      "flex",
      "overflow-hidden",
    );
    expect(screen.getByTestId("controller-interaction-layer")).not.toHaveClass("flex-col");
    expect(screen.getByTestId("left-controller-panel")).toBeInTheDocument();
    expect(screen.getByTestId("right-controller-panel")).toBeInTheDocument();
  });

  it("shares transient view state between the toolbar and page content", () => {
    render(
      <ControllerPageShell
        dbProgress={100}
        connectionStatus={{ status: "connected", retryCount: 0 }}
      >
        <PreviewModeProbe />
      </ControllerPageShell>,
    );

    expect(screen.getByTestId("preview-mode")).toHaveTextContent("projector");
    expect(screen.getByTestId("controller-page-shell-root")).toHaveClass("safe-area-controller-content");
    expect(screen.getByTestId("controller-interaction-layer")).not.toHaveClass("safe-area-controller-content");
    fireEvent.click(
      screen.getByRole("button", { name: "Select Stream from toolbar" }),
    );
    expect(screen.getByTestId("preview-mode")).toHaveTextContent("stream");
  });

  it("hides the controller toolbar in place and restores it without remounting", () => {
    const { rerender } = render(
      <ControllerPageShell
        dbProgress={100}
        connectionStatus={{ status: "connected", retryCount: 0 }}
        hideToolbar
      >
        <div data-testid="controller-page-content">Lyrics editor</div>
      </ControllerPageShell>,
    );

    const toolbar = screen.getByRole("button", {
      name: "Select Stream from toolbar",
      hidden: true,
    });
    expect(screen.getByTestId("controller-toolbar-region")).toHaveClass("hidden");
    expect(toolbar).toBeInTheDocument();

    rerender(
      <ControllerPageShell
        dbProgress={100}
        connectionStatus={{ status: "connected", retryCount: 0 }}
        hideToolbar={false}
      >
        <div data-testid="controller-page-content">Controller content</div>
      </ControllerPageShell>,
    );

    expect(screen.getByTestId("controller-toolbar-region")).not.toHaveClass(
      "hidden",
    );
    expect(
      screen.getByRole("button", { name: "Select Stream from toolbar" }),
    ).toBe(toolbar);
  });

  it("hides the toolbar while a nested lyrics editor registers as focused", () => {
    render(
      <ControllerPageShell
        dbProgress={100}
        connectionStatus={{ status: "connected", retryCount: 0 }}
        mobilePanelNavigation={
          <nav data-testid="controller-mobile-panel-navigation">Panel navigation</nav>
        }
      >
        <FocusedLyricsEditorProbe />
      </ControllerPageShell>,
    );

    const toolbar = screen.getByRole("button", {
      name: "Select Stream from toolbar",
    });
    expect(screen.getByTestId("controller-toolbar-region")).not.toHaveClass(
      "hidden",
    );
    expect(
      screen.getByTestId("controller-mobile-panel-navigation"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Open focused editor" }));
    expect(screen.getByTestId("controller-toolbar-region")).toHaveClass("hidden");
    expect(
      screen.queryByTestId("controller-mobile-panel-navigation"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Close focused editor" }));
    expect(screen.getByTestId("controller-toolbar-region")).not.toHaveClass(
      "hidden",
    );
    expect(
      screen.getByTestId("controller-mobile-panel-navigation"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Select Stream from toolbar" }),
    ).toBe(toolbar);
  });

  it("scopes startup blocking to controller content and leaves toolbar actions available", () => {
    const { rerender } = render(
      <ControllerPageShell
        dbProgress={47}
        connectionStatus={{ status: "connecting", retryCount: 0 }}
      >
        <div data-testid="controller-page-content">Controller content</div>
      </ControllerPageShell>,
    );

    const overlay = screen.getByTestId("controller-loading-overlay");
    expect(overlay).toHaveClass("absolute", "inset-0", "z-[60]", "bg-homepage-canvas/85");
    expect(screen.getByTestId("controller-page-content")).toBeInTheDocument();
    expect(screen.getByText("47% complete")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Church content sync progress" }))
      .toHaveAttribute("aria-valuenow", "47");

    const interactionLayer = screen.getByTestId("controller-interaction-layer");
    expect(interactionLayer).toHaveAttribute("inert");
    const toolbarButton = screen.getByRole("button", { name: "Select Stream from toolbar" });
    expect(toolbarButton).toBeEnabled();

    rerender(
      <ControllerPageShell
        dbProgress={100}
        connectionStatus={{ status: "connected", retryCount: 0 }}
      >
        <div data-testid="controller-page-content">Controller content</div>
      </ControllerPageShell>,
    );
    expect(interactionLayer).not.toHaveAttribute("inert");
    expect(screen.queryByTestId("controller-loading-overlay")).toBeNull();
  });

  it("keeps controller interactions disabled while offline content is optimizing", () => {
    render(
      <ControllerPageShell
        dbProgress={100}
        startupInfo={{
          stage: "optimizing-offline-content",
          startedAt: Date.now(),
          lastMeaningfulActivityAt: Date.now(),
          failure: null,
        }}
      >
        <div>Controller content</div>
      </ControllerPageShell>,
    );

    expect(screen.getByTestId("controller-interaction-layer")).toHaveAttribute("inert");
  });

  it("uses indeterminate startup progress when replication progress is unavailable", () => {
    render(
      <ControllerPageShell dbProgress={null}>
        <div>Controller content</div>
      </ControllerPageShell>,
    );

    expect(screen.getByRole("progressbar", { name: "Church content sync progress" }))
      .not.toHaveAttribute("aria-valuenow");
    expect(screen.getByText("Syncing your church’s content…")).toBeInTheDocument();
  });

  it("keeps the selected saved content interactive under a nonblocking deferred banner", () => {
    render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: {
          status: "deferred",
          savedContentAvailable: true,
          reason: "single-context-prerequisite",
        },
        retryContentDatabaseRecovery: jest.fn(),
      } as never}>
        <ControllerPageShell
          dbProgress={null}
          connectionStatus={{ status: "failed", retryCount: 0 }}
        >
          <div data-testid="controller-page-content">Controller content</div>
        </ControllerPageShell>
      </ControllerInfoContext.Provider>,
    );

    expect(screen.getByTestId("content-database-recovery-deferred-banner")).toBeInTheDocument();
    expect(screen.getByTestId("controller-interaction-layer")).not.toHaveAttribute("inert");
    expect(screen.getByTestId("controller-page-content")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Select Stream from toolbar" })).toBeEnabled();
    expect(screen.getByTestId("content-database-recovery-deferred-banner")).not.toHaveClass("fixed");
  });

  it("keeps Home and toolbar controls accessible beside an in-layout connection banner", () => {
    const homeAction = jest.fn();
    render(
      <ControllerInfoContext.Provider value={{} as never}>
        <ControllerPageShell
          dbProgress={100}
          connectionStatus={{ status: "failed", failureReason: "server-connection", retryCount: 2 }}
        >
          <button type="button" onClick={homeAction}>Home</button>
        </ControllerPageShell>
      </ControllerInfoContext.Provider>,
    );

    const banner = screen.getByTestId("database-connection-banner");
    const homeButton = screen.getByRole("button", { name: "Home" });
    const toolbarButton = screen.getByRole("button", { name: "Select Stream from toolbar" });
    expect(banner).not.toHaveClass("fixed");
    expect(screen.getByTestId("controller-interaction-layer")).not.toHaveAttribute("inert");
    expect(homeButton).toBeEnabled();
    expect(toolbarButton).toBeEnabled();
    fireEvent.click(homeButton);
    fireEvent.click(toolbarButton);
    expect(homeAction).toHaveBeenCalledTimes(1);
  });

  it("keeps Home and toolbar controls available during routine reconnection without a banner", () => {
    const connectionStatus = { status: "retrying" as const, retryCount: 1 };
    render(
      <ControllerInfoContext.Provider value={{ connectionStatus } as never}>
        <ControllerPageShell dbProgress={100} connectionStatus={connectionStatus}>
          <button type="button">Home</button>
        </ControllerPageShell>
      </ControllerInfoContext.Provider>,
    );

    expect(screen.queryByTestId("database-connection-banner")).not.toBeInTheDocument();
    expect(screen.getByTestId("controller-interaction-layer")).not.toHaveAttribute("inert");
    expect(screen.getByRole("button", { name: "Home" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Select Stream from toolbar" })).toBeEnabled();
  });

  it.each(["connection", "database-recovery"] as const)(
    "keeps the %s banner, toolbar, and content under the safe-area owner in portrait and landscape layouts",
    (bannerKind) => {
      const contentRecovery = bannerKind === "database-recovery"
        ? {
            status: "deferred",
            savedContentAvailable: true,
            reason: "single-context-prerequisite",
          }
        : undefined;
      render(
        <ControllerInfoContext.Provider value={{
          contentDatabaseRecovery: contentRecovery,
          retryContentDatabaseRecovery: jest.fn(),
        } as never}>
          <ControllerPageShell
            dbProgress={bannerKind === "connection" ? 100 : null}
            connectionStatus={{ status: "failed", failureReason: "server-connection", retryCount: 1 }}
          >
            <div data-testid="safe-area-controller-content-probe">Controller content</div>
          </ControllerPageShell>
        </ControllerInfoContext.Provider>,
      );

      const shell = screen.getByTestId("controller-page-shell-root");
      const bannerTestId = bannerKind === "connection"
        ? "database-connection-banner"
        : "content-database-recovery-deferred-banner";
      const insetLayouts = [
        { orientation: "portrait", top: "28px", right: "0px", bottom: "24px", left: "0px" },
        { orientation: "landscape", top: "0px", right: "32px", bottom: "0px", left: "32px" },
        { orientation: "desktop", top: "0px", right: "0px", bottom: "0px", left: "0px" },
      ];

      for (const layout of insetLayouts) {
        shell.style.setProperty("--app-safe-area-top", layout.top);
        shell.style.setProperty("--app-safe-area-right", layout.right);
        shell.style.setProperty("--app-safe-area-bottom", layout.bottom);
        shell.style.setProperty("--app-safe-area-left", layout.left);

        expect(shell).toHaveClass("safe-area-controller-content");
        expect(within(shell).getByTestId(bannerTestId)).toBeInTheDocument();
        expect(within(shell).getByTestId("controller-toolbar-region")).toBeInTheDocument();
        expect(within(shell).getByTestId("safe-area-controller-content-probe")).toBeInTheDocument();
        expect(shell.style.getPropertyValue("--app-safe-area-top")).toBe(layout.top);
        expect(shell.style.getPropertyValue("--app-safe-area-right")).toBe(layout.right);
        expect(shell.style.getPropertyValue("--app-safe-area-bottom")).toBe(layout.bottom);
        expect(shell.style.getPropertyValue("--app-safe-area-left")).toBe(layout.left);
        expect(within(shell).getByTestId("controller-interaction-layer")).not.toHaveClass(
          "safe-area-controller-content",
        );
      }
    },
  );

  it("preserves local content and pending changes when retrying database sync", async () => {
    const localDocuments = new Map([["pending-edit", { value: "unsynced local change" }]]);
    const db = {
      name: "worship-sync-controller-shell-retry",
      destroy: jest.fn(),
      get: jest.fn(async (id: string) => localDocuments.get(id)),
    };
    const recoverContentReplication = jest.fn().mockResolvedValue(undefined);
    render(
      <ControllerInfoContext.Provider value={{
        db,
        recoverContentReplication,
      } as never}>
        <ControllerPageShell
          dbProgress={100}
          connectionStatus={{ status: "failed", failureReason: "server-connection", retryCount: 2 }}
        >
          <button type="button">Home</button>
        </ControllerPageShell>
      </ControllerInfoContext.Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(recoverContentReplication).toHaveBeenCalledTimes(1);
    expect(db.destroy).not.toHaveBeenCalled();
    await expect(db.get("pending-edit")).resolves.toEqual({ value: "unsynced local change" });
  });

  it("keeps the controller blocked when the selected copy has not passed offline readiness checks", () => {
    render(
      <ControllerInfoContext.Provider value={{
        contentDatabaseRecovery: {
          status: "deferred",
          savedContentAvailable: false,
          reason: "network-or-authentication",
        },
        retryContentDatabaseRecovery: jest.fn(),
      } as never}>
        <ControllerPageShell
          dbProgress={100}
          connectionStatus={{ status: "failed", retryCount: 0 }}
        >
          <div data-testid="controller-page-content">Partial controller content</div>
        </ControllerPageShell>
      </ControllerInfoContext.Provider>,
    );

    expect(screen.getByTestId("controller-interaction-layer")).toHaveAttribute("inert");
    expect(screen.getByTestId("content-database-recovery-deferred")).toBeInTheDocument();
    expect(screen.queryByTestId("content-database-recovery-deferred-banner")).toBeNull();
  });
});
