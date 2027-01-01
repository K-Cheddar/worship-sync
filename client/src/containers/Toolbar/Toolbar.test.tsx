import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AriaAttributes, ComponentType, ReactNode, SVGProps } from "react";
import Toolbar from "./Toolbar";
import { ControllerInfoContext } from "../../context/controllerInfo";
import { GlobalInfoContext } from "../../context/globalInfo";
import { preferencesSlice } from "../../store/preferencesSlice";
import type { ControllerConfigurationRoute } from "../../store/preferencesSlice";
import { PresentationControllerModeProvider } from "../../context/presentationControllerMode";
import { getDefaultControllerProfiles } from "../../utils/controllerProfiles";
import type { ControllerProfile } from "../../utils/controllerProfiles";
import { getDefaultDisplayOutputs } from "../../utils/displayOutputs";
import type { ShouldSendTo } from "../../types";
import {
  ThumbnailPreviewModeProvider,
  useThumbnailPreviewMode,
} from "../../context/thumbnailPreviewMode";

const mockDispatch = jest.fn();
let mockPathname = "/controller";

let mockState: {
  undoable: {
    present: {
      item: {
        _id?: string;
        isLyricsEditorOpen: boolean;
        type: string;
        shouldSendTo: ShouldSendTo;
      };
      preferences: ReturnType<typeof preferencesSlice.getInitialState>;
    };
  };
  displayOutputs: { list: ReturnType<typeof getDefaultDisplayOutputs> };
};

let mockActiveControllerProfile: ControllerProfile;

jest.mock("react-router-dom", () => ({
  ...jest.requireActual("react-router-dom"),
  useLocation: () => ({ pathname: mockPathname }),
}));

jest.mock("../../hooks", () => ({
  useDispatch: () => mockDispatch,
  useSelector: (selector: (state: typeof mockState) => unknown) =>
    selector(mockState),
}));

jest.mock("../../components/Button/Button", () => ({
  __esModule: true,
  default: ({
    children,
    className,
    onClick,
    "aria-label": ariaLabel,
    "aria-expanded": ariaExpanded,
    "aria-haspopup": ariaHasPopup,
    "aria-pressed": ariaPressed,
    title,
    disabled,
    svg,
  }: {
    children?: ReactNode;
    className?: string;
    onClick?: () => void;
    "aria-label"?: string;
    "aria-expanded"?: boolean;
    "aria-haspopup"?: AriaAttributes["aria-haspopup"];
    "aria-pressed"?: boolean;
    title?: string;
    disabled?: boolean;
    svg?: ComponentType<SVGProps<SVGSVGElement>>;
  }) => (
    <button
      type="button"
      className={className}
      onClick={onClick}
      aria-label={ariaLabel}
      aria-expanded={ariaExpanded}
      aria-haspopup={ariaHasPopup}
      aria-pressed={ariaPressed}
      title={title}
      disabled={disabled}
      data-icon={svg?.displayName ?? svg?.name}
    >
      {children}
    </button>
  ),
}));

jest.mock("./ToolbarElements/ToolbarButton", () => ({
  __esModule: true,
  default: ({
    children,
    hidden,
    isActive,
    disabled,
    onClick,
    to,
  }: {
    children?: ReactNode;
    hidden?: boolean;
    isActive?: boolean;
    disabled?: boolean;
    onClick?: () => void;
    to?: string;
  }) =>
    hidden ? null : to ? (
      <a href={to} data-active={isActive}>
        {children}
      </a>
    ) : (
      <button type="button" onClick={onClick} disabled={disabled} data-active={isActive}>
        {children}
      </button>
    ),
}));

jest.mock("./ToolbarElements/Menu", () => ({
  __esModule: true,
  default: () => <div>Menu</div>,
}));

jest.mock("./ToolbarElements/Outlines", () => ({
  __esModule: true,
  default: () => <div>Outlines</div>,
}));

jest.mock("./ToolbarElements/SlideEditTools", () => ({
  __esModule: true,
  default: ({ className, applyToAll }: { className?: string; applyToAll?: boolean }) =>
    className?.includes("hidden") ? null : (
      <div data-testid="slide-tools-panel" data-apply-to-all={String(applyToAll)}>
        Slide Tools Panel
      </div>
    ),
}));

jest.mock("./ToolbarElements/ItemEditTools", () => ({
  __esModule: true,
  default: ({ className }: { className?: string }) =>
    className?.includes("hidden") ? null : <div>Item Tools Panel</div>,
}));

jest.mock("./ToolbarElements/Undo", () => ({
  __esModule: true,
  default: ({ disabled }: { disabled?: boolean }) => <button disabled={disabled}>Undo</button>,
}));

jest.mock("./ToolbarElements/UserSection", () => ({
  __esModule: true,
  default: ({ variant, fillHeight }: { variant?: string; fillHeight?: boolean }) => (
    <div
      data-testid={
        variant === "compact"
          ? "compact-user"
          : variant === "responsiveCompact"
            ? "responsive-user"
            : "full-user"
      }
      data-fill-height={String(fillHeight ?? false)}
    >
      User
    </div>
  ),
}));

jest.mock("./ToolbarElements/FormattedTextEditor", () => ({
  __esModule: true,
  default: () => <div>Formatted Text Editor</div>,
}));

jest.mock("./ToolbarElements/BoxEditor", () => ({
  __esModule: true,
  default: ({ applyToAll }: { applyToAll?: boolean }) => (
    <div data-testid="box-tools-panel" data-apply-to-all={String(applyToAll)}>
      Box Tools Panel
    </div>
  ),
}));

jest.mock("./ToolbarElements/MediaSurfaceDiagnostics", () => ({
  __esModule: true,
  default: ({ className }: { className?: string }) => (
    <button type="button" className={className} data-testid="videos-button">
      Videos
    </button>
  ),
}));

jest.mock("../../components/Drawer/Drawer", () => ({
  __esModule: true,
  default: ({
    children,
    title,
    position,
    size,
    isOpen,
    contentClassName,
  }: {
    children?: ReactNode;
    title?: string;
    position?: string;
    size?: string;
    isOpen?: boolean;
    contentClassName?: string;
  }) => (
    <div
      data-testid={title === "All Tools" ? "all-tools-drawer" : "drawer"}
      data-position={position}
      data-size={size}
      data-open={isOpen}
      data-content-class={contentClassName}
    >
      {children}
    </div>
  ),
}));

jest.mock("../../pages/Controller/QuickLinks", () => ({
  __esModule: true,
  default: () => <div>Quick Links Page</div>,
}));

jest.mock("../../components/ErrorBoundary/ErrorBoundary", () => ({
  __esModule: true,
  default: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));

jest.mock("../../hooks/useGenerateCreditsFromOverlays", () => ({
  useGenerateCreditsFromOverlays: () => ({
    generateFromOverlays: jest.fn(),
    isGenerating: false,
    justGenerated: false,
    hasOverlays: true,
  }),
}));

jest.mock("../../context/activeController", () => ({
  useControllerBasePath: () => mockControllerBasePath,
  useActiveControllerProfile: () => mockActiveControllerProfile,
}));

let mockControllerBasePath = "/controller";

const PreviewModeProbe = () => {
  const { previewMode } = useThumbnailPreviewMode();
  return <span data-testid="thumbnail-preview-mode">{previewMode}</span>;
};

const renderToolbar = ({
  access,
  itemType,
  lastControllerConfigurationRoute,
  variant,
  workspaceMode,
  contentReady = true,
  isMobile = false,
  shouldSendTo = { projector: true, monitor: true, stream: true },
}: {
  access: "full" | "music" | "view";
  itemType: string;
  lastControllerConfigurationRoute?: ControllerConfigurationRoute;
  variant?: "default" | "aux" | "overlay";
  workspaceMode?: "present" | "edit";
  contentReady?: boolean;
  isMobile?: boolean;
  shouldSendTo?: ShouldSendTo;
}) => {
  if (workspaceMode) {
    localStorage.setItem("worshipsync_presentation_controller_mode", workspaceMode);
  }
  mockState = {
    undoable: {
      present: {
        item: {
          _id: "item-a",
          isLyricsEditorOpen: false,
          type: itemType,
          shouldSendTo,
        },
        preferences: {
          ...preferencesSlice.getInitialState(),
          ...(lastControllerConfigurationRoute
            ? { lastControllerConfigurationRoute }
            : {}),
        },
      },
    },
    displayOutputs: { list: getDefaultDisplayOutputs() },
  };
  mockActiveControllerProfile = getDefaultControllerProfiles().find(
    (profile) => profile.id === "presentation",
  ) as ControllerProfile;

  const toolbar = <Toolbar className="toolbar" variant={variant} contentReady={contentReady} />;
  return render(
    <ThumbnailPreviewModeProvider>
      <GlobalInfoContext.Provider value={{ access } as any}>
        <ControllerInfoContext.Provider value={{ isPhone: false, isMobile } as any}>
          {workspaceMode ? (
            <PresentationControllerModeProvider>{toolbar}</PresentationControllerModeProvider>
          ) : toolbar}
          <PreviewModeProbe />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>
    </ThumbnailPreviewModeProvider>,
  );
};

const renderToolbarOverlay = ({
  access,
  overlayPanel = "overlays",
  workspaceMode = "edit",
}: {
  access: "full" | "music" | "view";
  overlayPanel?:
  | "overlays"
  | "boardPosts"
  | "overlaysAndPosts"
  | "credits"
  | "serviceTimes";
  workspaceMode?: "present" | "edit";
}) => {
  localStorage.setItem("worshipsync_presentation_controller_mode", workspaceMode);
  mockState = {
    undoable: {
      present: {
        item: {
          isLyricsEditorOpen: false,
          type: "song",
          shouldSendTo: { projector: true, monitor: true, stream: true },
        },
        preferences: {
          ...preferencesSlice.getInitialState(),
          overlayControllerPanel: overlayPanel,
        },
      },
    },
    displayOutputs: { list: getDefaultDisplayOutputs() },
  };
  mockActiveControllerProfile = getDefaultControllerProfiles().find(
    (profile) => profile.id === "presentation",
  ) as ControllerProfile;

  return render(
    <ThumbnailPreviewModeProvider>
      <GlobalInfoContext.Provider value={{ access } as any}>
        <ControllerInfoContext.Provider value={{ isPhone: false } as any}>
          <PresentationControllerModeProvider>
            <Toolbar className="toolbar" variant="overlay" />
          </PresentationControllerModeProvider>
          <PreviewModeProbe />
        </ControllerInfoContext.Provider>
      </GlobalInfoContext.Provider>
    </ThumbnailPreviewModeProvider>,
  );
};

describe("Toolbar", () => {
  it("keeps configuration navigation available while disabling content-dependent controls during startup", () => {
    renderToolbar({
      access: "full",
      itemType: "song",
      workspaceMode: "edit",
      contentReady: false,
    });

    expect(screen.getByRole("button", { name: "Present" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Edit" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "All Tools" })).toBeDisabled();
    expect(screen.getByRole("link", { name: "Configurations" })).toBeEnabled();
  });

  it("disables overlay presentation actions during startup but keeps display settings available", () => {
    renderToolbar({
      access: "full",
      itemType: "song",
      variant: "overlay",
      workspaceMode: "edit",
      contentReady: false,
    });

    expect(screen.getByRole("button", { name: "Present" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Edit" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Displays" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Overlays" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Open Service Plan" })).toBeDisabled();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    mockPathname = "/controller";
    mockControllerBasePath = "/controller";
  });

  it("keeps Preview As independent when All Tools opens", () => {
    renderToolbar({ access: "full", itemType: "song" });

    expect(screen.getByTestId("thumbnail-preview-mode")).toHaveTextContent(
      "projector",
    );
    act(() => {
      screen.getByRole("button", { name: "All Tools" }).click();
    });
    expect(screen.getByTestId("thumbnail-preview-mode")).toHaveTextContent(
      "projector",
    );
    expect(screen.getByRole("button", { name: "All Tools" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("shares the saved editing scope between quick controls and All Tools without item writes", async () => {
    renderToolbar({ access: "full", itemType: "song" });
    const user = userEvent.setup();

    const scopeButton = screen.getByRole("button", {
      name: "Formatting scope: All slides",
    });
    expect(scopeButton).toHaveTextContent("All slides");
    expect(screen.getByRole("radio", { name: "All slides" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByTestId("slide-tools-panel")).toHaveAttribute(
      "data-apply-to-all",
      "true",
    );
    expect(screen.getByTestId("box-tools-panel")).toHaveAttribute(
      "data-apply-to-all",
      "true",
    );

    mockDispatch.mockClear();
    await user.click(screen.getByRole("button", { name: "All Tools" }));
    await user.click(screen.getByRole("radio", { name: "This slide" }));

    expect(localStorage.getItem("worshipsync_slide_editing_scope")).toBe("selected");
    expect(screen.getByRole("button", { name: "Formatting scope: This slide" })).toHaveTextContent(
      "This slide",
    );
    expect(screen.getByRole("radio", { name: "This slide" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByTestId("slide-tools-panel")).toHaveAttribute(
      "data-apply-to-all",
      "false",
    );
    expect(screen.getByTestId("box-tools-panel")).toHaveAttribute(
      "data-apply-to-all",
      "false",
    );
    expect(mockDispatch).not.toHaveBeenCalled();

    await user.click(screen.getByRole("radio", { name: "All slides" }));
    expect(screen.getByRole("button", { name: "Formatting scope: All slides" })).toHaveTextContent(
      "All slides",
    );
    expect(screen.getByRole("radio", { name: "All slides" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByTestId("slide-tools-panel")).toHaveAttribute(
      "data-apply-to-all",
      "true",
    );
    expect(mockDispatch).not.toHaveBeenCalled();
  });

  it("remembers the selected editing scope after the toolbar remounts", async () => {
    const view = renderToolbar({ access: "full", itemType: "song" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "All Tools" }));
    await user.click(screen.getByRole("radio", { name: "This slide" }));
    expect(localStorage.getItem("worshipsync_slide_editing_scope")).toBe("selected");

    view.unmount();
    renderToolbar({ access: "full", itemType: "song" });

    expect(screen.getByRole("button", { name: "Formatting scope: This slide" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "This slide" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("keeps normal all-display routing visually invisible", () => {
    renderToolbar({
      access: "full",
      itemType: "song",
      shouldSendTo: { projector: true, monitor: true, stream: true },
    });

    expect(
      screen.queryByRole("button", { name: /Click to change Send To settings/ }),
    ).not.toBeInTheDocument();
  });

  it("follows active-item changes and synchronized routing updates", () => {
    const { rerender } = renderToolbar({
      access: "full",
      itemType: "song",
      shouldSendTo: { projector: true, monitor: false, stream: true },
    });
    const refreshToolbar = () =>
      rerender(
        <ThumbnailPreviewModeProvider>
          <GlobalInfoContext.Provider value={{ access: "full" } as any}>
            <ControllerInfoContext.Provider value={{ isPhone: false, isMobile: false } as any}>
              <Toolbar className="toolbar" />
              <PreviewModeProbe />
            </ControllerInfoContext.Provider>
          </GlobalInfoContext.Provider>
        </ThumbnailPreviewModeProvider>,
      );

    expect(
      screen.getByRole("button", { name: /Not sent to Monitor/ }),
    ).toBeInTheDocument();

    mockState.undoable.present.item = {
      ...mockState.undoable.present.item,
      _id: "item-b",
      shouldSendTo: { projector: true, monitor: true, stream: true },
    };
    refreshToolbar();
    expect(
      screen.queryByRole("button", { name: /Click to change Send To settings/ }),
    ).not.toBeInTheDocument();

    mockState.undoable.present.item = {
      ...mockState.undoable.present.item,
      shouldSendTo: { projector: true, monitor: true, stream: false },
    };
    refreshToolbar();
    expect(
      screen.getByRole("button", { name: /Not sent to Stream/ }),
    ).toBeInTheDocument();
  });

  it.each([
    { mode: "Edit" as const, workspaceMode: undefined },
    { mode: "Present" as const, workspaceMode: "present" as const },
  ])("opens the existing All Tools sheet from the routing indicator in $mode mode", ({ workspaceMode }) => {
    renderToolbar({
      access: "full",
      itemType: "song",
      workspaceMode,
      shouldSendTo: { projector: true, monitor: false, stream: true },
    });

    const indicator = screen.getByRole("button", {
      name: /Not sent to Monitor/,
    });
    expect(indicator).toHaveAttribute("aria-haspopup", "dialog");
    expect(indicator).toHaveAttribute("aria-expanded", "false");
    act(() => indicator.click());

    expect(screen.getByTestId("all-tools-drawer")).toHaveAttribute(
      "data-open",
      "true",
    );
    expect(screen.getByText("Item Tools Panel")).toBeInTheDocument();
  });

  it("hides undo and secondary toolbar rows in Present mode", () => {
    renderToolbar({ access: "full", itemType: "song", workspaceMode: "present" });

    const primaryRow = screen.getByTestId("toolbar-primary-row");
    expect(within(primaryRow).getByText("Menu")).toBeInTheDocument();
    expect(within(primaryRow).getByRole("button", { name: "Present" })).toBeInTheDocument();
    expect(screen.queryByText("Undo")).not.toBeInTheDocument();
    expect(screen.queryByText("Slide Tools Panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("compact-user")).toBeInTheDocument();
  });

  it.each([
    { name: "presentation", renderLayout: () => renderToolbar({ access: "full", itemType: "song" }) },
    { name: "auxiliary", renderLayout: () => renderToolbar({ access: "full", itemType: "song", variant: "aux" }) },
    { name: "overlay", renderLayout: () => renderToolbarOverlay({ access: "full" }) },
  ])("does not render a content hidden toolbar indicator for the $name layout", ({ renderLayout }) => {
    renderLayout();
    expect(screen.queryByTestId("toolbar-status-area")).not.toBeInTheDocument();
  });

  it.each(["default", "aux"] as const)("keeps the %s controller menu outside the scrolling controls", (variant) => {
    renderToolbar({ access: "full", itemType: "song", variant });
    const row = screen.getByTestId("toolbar-primary-row");
    const scroll = screen.getByTestId("toolbar-scroll-controls");
    expect(within(row).getByText("Menu")).toBeInTheDocument();
    expect(within(scroll).queryByText("Menu")).not.toBeInTheDocument();
    expect(within(scroll).getByRole("button", { name: "Edit" })).toBeInTheDocument();
  });

  it("keeps undo and full toolbar content in Edit mode", () => {
    renderToolbar({ access: "full", itemType: "song", workspaceMode: "present" });
    act(() => {
      screen.getByRole("button", { name: "Edit" }).click();
    });

    const primaryRow = screen.getByTestId("toolbar-primary-row");
    expect(within(primaryRow).getByText("Menu")).toBeInTheDocument();
    expect(within(primaryRow).getByText("Undo")).toBeInTheDocument();
    expect(within(primaryRow).getByRole("link", { name: "Configurations" })).toBeInTheDocument();
    const leftColumn = screen.getByTestId("toolbar-left-column");
    expect(within(leftColumn).getByText("Slide Tools Panel")).toBeInTheDocument();
    expect(screen.getByTestId("toolbar-user-section")).toContainElement(screen.getByTestId("responsive-user"));
    expect(screen.getByTestId("responsive-user")).toHaveAttribute("data-fill-height", "true");
  });

  it("shows Configurations by default in Edit mode when there is no active item", () => {
    renderToolbar({
      access: "full",
      itemType: "",
      lastControllerConfigurationRoute: "/controller/displays",
      workspaceMode: "edit",
    });

    expect(screen.getByRole("link", { name: "Configurations" })).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(screen.getByRole("link", { name: "Configurations" })).toHaveAttribute(
      "href",
      "/controller/displays",
    );
    expect(screen.getByRole("link", { name: "Preferences" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Quick Links" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Displays" })).toBeInTheDocument();
    expect(screen.getByTestId("videos-button")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "All Tools" })).not.toBeInTheDocument();
    expect(mockPathname).toBe("/controller");
  });

  it("shows Configurations after switching from Present to Edit with no item selected", () => {
    renderToolbar({ access: "full", itemType: "", workspaceMode: "present" });

    expect(screen.queryByRole("link", { name: "Preferences" })).not.toBeInTheDocument();
    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "preferences/setToolbarSection",
        payload: "slide-tools",
      }),
    );
    act(() => screen.getByRole("button", { name: "Edit" }).click());

    expect(screen.getByRole("link", { name: "Configurations" })).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(screen.getByRole("link", { name: "Preferences" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Quick Links" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Displays" })).toBeInTheDocument();
    expect(screen.getByTestId("videos-button")).toBeInTheDocument();
    expect(mockPathname).toBe("/controller");
  });

  it("does not change presentation state when switching workspace modes", () => {
    renderToolbar({ access: "full", itemType: "song", workspaceMode: "present" });
    const presentationItem = { ...mockState.undoable.present.item };

    act(() => {
      screen.getByRole("button", { name: "Edit" }).click();
    });

    expect(mockState.undoable.present.item).toEqual(presentationItem);
  });

  it("hides slide and box tools for music access on non-song items", () => {
    renderToolbar({ access: "music", itemType: "bible" });

    expect(screen.queryByRole("button", { name: "All Tools" })).not.toBeInTheDocument();
  });

  it("returns to Configurations and keeps All Tools closed when the active item is cleared", () => {
    const { rerender } = renderToolbar({ access: "full", itemType: "song", workspaceMode: "edit" });
    act(() => screen.getByRole("button", { name: "Edit" }).click());
    act(() => screen.getByRole("button", { name: "All Tools" }).click());
    expect(screen.getByTestId("all-tools-drawer")).toHaveAttribute("data-open", "true");

    const refresh = () => rerender(
      <ThumbnailPreviewModeProvider>
        <GlobalInfoContext.Provider value={{ access: "full" } as any}>
          <ControllerInfoContext.Provider value={{ isPhone: false, isMobile: false } as any}>
            <PresentationControllerModeProvider><Toolbar className="toolbar" /></PresentationControllerModeProvider>
            <PreviewModeProbe />
          </ControllerInfoContext.Provider>
        </GlobalInfoContext.Provider>
      </ThumbnailPreviewModeProvider>,
    );
    mockState.undoable.present.item.type = "";
    refresh();
    expect(screen.getByTestId("toolbar-contextual-row")).not.toHaveClass("hidden");
    expect(screen.getByRole("link", { name: "Configurations" })).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(screen.getByRole("link", { name: "Preferences" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Quick Links" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Displays" })).toBeInTheDocument();
    expect(screen.queryByTestId("all-tools-drawer")).not.toBeInTheDocument();

    mockState.undoable.present.item._id = "item-b";
    mockState.undoable.present.item.type = "song";
    refresh();
    expect(screen.getByTestId("toolbar-contextual-row")).not.toHaveClass("hidden");
    expect(screen.getByTestId("all-tools-drawer")).toHaveAttribute("data-open", "false");
    expect(screen.getByRole("button", { name: "All Tools" })).toBeInTheDocument();
    expect(screen.getByText("Slide Tools Panel")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Configurations" })).toHaveAttribute(
      "data-active",
      "false",
    );
  });

  it("shows slide and box tools for music access on song items", () => {
    renderToolbar({ access: "music", itemType: "song" });

    expect(screen.getByRole("button", { name: "All Tools" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Slide Tools" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Box Tools" })).not.toBeInTheDocument();
  });

  it("shows slide and box tools for music access on free form items", () => {
    renderToolbar({ access: "music", itemType: "free" });

    expect(screen.getByRole("button", { name: "All Tools" })).toBeInTheDocument();
  });

  it("hides quick links and displays for music access", () => {
    renderToolbar({ access: "music", itemType: "song" });

    expect(
      screen.queryByRole("button", { name: "Quick Links" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Displays" }),
    ).not.toBeInTheDocument();
  });

  it.each([
    { access: "music" as const, preferences: true, quickLinks: false, displays: false },
    { access: "view" as const, preferences: false, quickLinks: false, displays: false },
  ])("keeps empty-workspace configuration controls permission-aware for $access access", ({
    access,
    preferences,
    quickLinks,
    displays,
  }) => {
    renderToolbar({ access, itemType: "", workspaceMode: "edit" });

    const configurations =
      screen.queryByRole("link", { name: "Configurations" }) ??
      screen.getByRole("button", { name: "Configurations" });
    expect(configurations).toHaveAttribute("data-active", "true");
    expect(Boolean(screen.queryByRole("link", { name: "Preferences" }))).toBe(preferences);
    expect(Boolean(screen.queryByRole("link", { name: "Quick Links" }))).toBe(quickLinks);
    expect(Boolean(screen.queryByRole("link", { name: "Displays" }))).toBe(displays);
    expect(screen.getByTestId("videos-button")).toBeInTheDocument();
  });

  it("renders Configurations as a link to the last saved configuration route", () => {
    renderToolbar({
      access: "full",
      itemType: "song",
      lastControllerConfigurationRoute: "/controller/service-planning" as any,
    });

    const settings = screen.getByRole("link", { name: "Configurations" });
    expect(settings).toHaveAttribute("href", "/controller/preferences");
    expect(screen.queryByRole("link", { name: "Service Planning" })).not.toBeInTheDocument();
  });

  it("keeps the current configuration route selected and remembered", () => {
    mockPathname = "/controller/displays";
    renderToolbar({ access: "full", itemType: "", workspaceMode: "edit" });

    expect(screen.getByRole("link", { name: "Configurations" })).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(screen.getByRole("link", { name: "Displays" })).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "preferences/setLastControllerConfigurationRoute",
        payload: "/controller/displays",
      }),
    );
    expect(mockPathname).toBe("/controller/displays");
  });

  it("falls back to preferences for Configurations when no other tab was saved", () => {
    renderToolbar({ access: "full", itemType: "song" });

    const settings = screen.getByRole("link", { name: "Configurations" });
    expect(settings).toHaveAttribute("href", "/controller/preferences");
  });

  it("scopes configuration links to an auxiliary controller base path", () => {
    mockControllerBasePath = "/aux-controller/ctrl_lobby";
    mockPathname = "/aux-controller/ctrl_lobby/displays";
    renderToolbar({
      access: "full",
      itemType: "song",
      variant: "aux",
      lastControllerConfigurationRoute: "/controller/displays",
    });

    expect(screen.getByRole("link", { name: "Configurations" })).toHaveAttribute(
      "href",
      "/aux-controller/ctrl_lobby/displays",
    );
    expect(screen.getByRole("link", { name: "Displays" })).toHaveAttribute(
      "href",
      "/aux-controller/ctrl_lobby/displays",
    );
    expect(screen.getByRole("link", { name: "Preferences" })).toHaveAttribute(
      "href",
      "/aux-controller/ctrl_lobby/preferences",
    );
    expect(
      screen.queryByRole("link", { name: "Service Planning" }),
    ).not.toBeInTheDocument();
  });

  it("shows relevant tools on an auxiliary controller item page", () => {
    mockControllerBasePath = "/aux-controller/ctrl_lobby";
    mockPathname = "/aux-controller/ctrl_lobby";
    renderToolbar({
      access: "full",
      itemType: "song",
      variant: "aux",
    });

    expect(screen.getByRole("button", { name: "All Tools" })).toBeInTheDocument();
    expect(screen.getByText("Slide Tools Panel")).toBeInTheDocument();
    expect(screen.getByText("Box Tools Panel")).toBeInTheDocument();
    expect(screen.queryByText("Stream Formatting")).not.toBeInTheDocument();
  });

  it("supports Present and Edit modes on an auxiliary controller", () => {
    mockControllerBasePath = "/aux-controller/ctrl_lobby";
    renderToolbar({
      access: "full",
      itemType: "song",
      variant: "aux",
      workspaceMode: "present",
    });

    expect(screen.getByRole("button", { name: "Present" })).toBeInTheDocument();
    expect(screen.getByTestId("toolbar-primary-row")).toBeInTheDocument();
    expect(screen.getByTestId("toolbar-user-section")).toBeInTheDocument();
    expect(screen.queryByText("Undo")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "All Tools" })).not.toBeInTheDocument();
    expect(screen.getByTestId("compact-user")).toBeInTheDocument();

    act(() => {
      screen.getByRole("button", { name: "Edit" }).click();
    });

    expect(screen.getByText("Undo")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "All Tools" })).toBeInTheDocument();
    expect(screen.getByTestId("responsive-user")).toBeInTheDocument();
  });

  it("shows the permission-aware Configurations section on an empty auxiliary workspace", () => {
    mockControllerBasePath = "/aux-controller/ctrl_lobby";
    mockPathname = "/aux-controller/ctrl_lobby";
    renderToolbar({
      access: "full",
      itemType: "",
      variant: "aux",
      workspaceMode: "edit",
    });

    expect(screen.getByRole("link", { name: "Configurations" })).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(screen.getByRole("link", { name: "Preferences" })).toHaveAttribute(
      "href",
      "/aux-controller/ctrl_lobby/preferences",
    );
    expect(screen.getByRole("link", { name: "Quick Links" })).toHaveAttribute(
      "href",
      "/aux-controller/ctrl_lobby/quick-links",
    );
    expect(screen.getByRole("link", { name: "Displays" })).toHaveAttribute(
      "href",
      "/aux-controller/ctrl_lobby/displays",
    );
    expect(screen.getByTestId("videos-button")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "All Tools" })).not.toBeInTheDocument();
  });

  it("renders Configurations as a button for view access", () => {
    renderToolbar({ access: "view", itemType: "song" });

    expect(
      screen.queryByRole("link", { name: "Configurations" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Configurations" }),
    ).toBeInTheDocument();
  });

  it("opens All Tools without category tabs and closes it in Present mode", () => {
    renderToolbar({ access: "full", itemType: "song", workspaceMode: "edit" });
    act(() => screen.getByRole("button", { name: "Edit" }).click());
    act(() => screen.getByRole("button", { name: "All Tools" }).click());
    expect(screen.getByText("Slide Tools Panel")).toBeInTheDocument();
    expect(screen.getByText("Box Tools Panel")).toBeInTheDocument();
    expect(screen.getByText("Item Tools Panel")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Slide Tools" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Box Tools" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Stream Format" })).not.toBeInTheDocument();

    act(() => screen.getByRole("button", { name: "Present" }).click());
    expect(screen.queryByRole("button", { name: "All Tools" })).not.toBeInTheDocument();
  });

  it.each([
    { isMobile: false, position: "right", size: "md" },
    { isMobile: true, position: "bottom", size: "lg" },
  ])("uses the responsive All Tools $size $position drawer", ({ isMobile, position, size }) => {
    renderToolbar({ access: "full", itemType: "song", workspaceMode: "edit", isMobile });
    act(() => screen.getByRole("button", { name: "Edit" }).click());

    expect(screen.getByTestId("all-tools-drawer")).toHaveAttribute(
      "data-position",
      position,
    );
    expect(screen.getByTestId("all-tools-drawer")).toHaveAttribute(
      "data-size",
      size,
    );
    expect(screen.getByTestId("all-tools-drawer")).toHaveAttribute(
      "data-content-class",
      expect.stringContaining("overflow-x-hidden"),
    );
    expect(screen.getByRole("button", { name: "All Tools" })).toHaveAttribute(
      "data-icon",
      "SlidersHorizontal",
    );
  });

  it("shows stream formatting only for supported main-controller custom items", () => {
    renderToolbar({ access: "full", itemType: "free", workspaceMode: "edit" });
    act(() => screen.getByRole("button", { name: "Edit" }).click());
    expect(screen.getByText("Stream Formatting")).toBeInTheDocument();
  });

  it("overlay variant shows Overlays, Board Posts, Overlays & Posts, Credits Editor, and Service Times tabs", () => {
    renderToolbarOverlay({ access: "full" });

    expect(
      screen.getByRole("button", { name: "Overlays" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Board Posts" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Overlays & Posts" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Credits Editor" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Service Times" }),
    ).toBeInTheDocument();
  });

  it.each(["default", "aux"] as const)(
    "keeps Videos in the %s controller Configurations row",
    (variant) => {
      mockPathname = "/controller/preferences";
      renderToolbar({ access: "full", itemType: "song", variant });

      const videosButton = screen.getByTestId("videos-button");
      expect(videosButton).toBeVisible();
      expect(screen.getByTestId("toolbar-primary-row")).not.toContainElement(videosButton);
    },
  );

  it("shows overlay Videos only in Edit mode and updates immediately when switching modes", () => {
    renderToolbarOverlay({ access: "full", workspaceMode: "present" });

    expect(screen.queryByTestId("videos-button")).not.toBeInTheDocument();

    act(() => {
      screen.getByRole("button", { name: "Edit" }).click();
    });
    expect(screen.getByTestId("videos-button")).toBeInTheDocument();

    act(() => {
      screen.getByRole("button", { name: "Present" }).click();
    });
    expect(screen.queryByTestId("videos-button")).not.toBeInTheDocument();

    act(() => {
      screen.getByRole("button", { name: "Edit" }).click();
    });
    expect(screen.getByTestId("videos-button")).toBeInTheDocument();
  });

  it("keeps overlay live controls in a single Present-mode toolbar row", () => {
    renderToolbarOverlay({ access: "full", workspaceMode: "present" });

    const primaryRow = screen.getByTestId("toolbar-primary-row");
    expect(screen.getAllByTestId("toolbar-primary-row")).toHaveLength(1);
    expect(within(primaryRow).getByText("Menu")).toBeInTheDocument();
    expect(within(primaryRow).getByRole("button", { name: "Present" })).toBeInTheDocument();
    expect(within(primaryRow).getByText("Undo")).toBeInTheDocument();
    expect(within(primaryRow).queryByTestId("videos-button")).not.toBeInTheDocument();
    expect(within(primaryRow).getByText("Outlines")).toBeInTheDocument();
    expect(within(primaryRow).getByRole("button", { name: "Open Service Plan" })).toBeInTheDocument();
    expect(within(primaryRow).getByRole("button", { name: "Overlays" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Generate Credits" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Settings" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("toolbar-secondary-row")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Quick Links" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Displays" })).not.toBeInTheDocument();
    expect(screen.getByTestId("compact-user")).toBeInTheDocument();

    act(() => {
      screen.getByRole("button", { name: "Edit" }).click();
    });

    expect(screen.getByRole("button", { name: "Quick Links" })).toBeInTheDocument();
    const secondaryRow = screen.getByTestId("toolbar-secondary-row");
    expect(within(secondaryRow).getByRole("button", { name: "Quick Links" })).toBeInTheDocument();
    expect(within(secondaryRow).getByRole("button", { name: "Displays" })).toBeInTheDocument();
    expect(within(secondaryRow).queryByRole("button", { name: "Generate Credits" })).not.toBeInTheDocument();
    expect(within(secondaryRow).queryByRole("button", { name: "Settings" })).not.toBeInTheDocument();
    expect(screen.getByTestId("videos-button")).toBeInTheDocument();
    expect(screen.getByText("Undo")).toBeInTheDocument();
    expect(screen.getByTestId("responsive-user")).toBeInTheDocument();
  });

  it.each(["view", "music"] as const)(
    "does not reserve an empty overlay Edit row for %s access",
    (access) => {
      renderToolbarOverlay({ access, overlayPanel: "overlays" });

      expect(screen.getByTestId("toolbar-primary-row")).toBeInTheDocument();
      expect(screen.queryByTestId("toolbar-secondary-row")).not.toBeInTheDocument();
    },
  );

  it("does not reserve the overlay credits row when music access has no credits controls", () => {
    renderToolbarOverlay({ access: "music", overlayPanel: "credits" });

    expect(screen.queryByTestId("toolbar-secondary-row")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Generate Credits" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Settings" })).not.toBeInTheDocument();
  });

  it("places credits controls in the second Edit-mode toolbar row", () => {
    renderToolbarOverlay({
      access: "full",
      overlayPanel: "credits",
      workspaceMode: "edit",
    });

    const secondaryRow = screen.getByTestId("toolbar-secondary-row");
    const secondaryButtons = within(secondaryRow).getAllByRole("button");
    expect(secondaryButtons[0]).toHaveTextContent("Quick Links");
    expect(secondaryButtons[1]).toHaveTextContent("Displays");
    expect(within(secondaryRow).getByRole("button", { name: "Generate Credits" })).toBeInTheDocument();
    expect(within(secondaryRow).getByRole("button", { name: "Settings" })).toBeInTheDocument();
    expect(within(screen.getByTestId("toolbar-primary-row")).queryByRole("button", { name: "Generate Credits" })).not.toBeInTheDocument();
    expect(within(screen.getByTestId("toolbar-primary-row")).queryByRole("button", { name: "Settings" })).not.toBeInTheDocument();
  });

  it("overlay variant hides Credits Editor and Service Times tabs for view access", () => {
    renderToolbarOverlay({ access: "view" });

    expect(
      screen.queryByRole("button", { name: "Credits Editor" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Service Times" }),
    ).not.toBeInTheDocument();
  });

  it("overlay variant hides Quick Links for non-full access", () => {
    renderToolbarOverlay({ access: "music" });

    expect(
      screen.queryByRole("button", { name: "Quick Links" }),
    ).not.toBeInTheDocument();
  });

  it("overlay variant hides Credits Editor for music access but shows Service Times", () => {
    renderToolbarOverlay({ access: "music" });

    expect(
      screen.queryByRole("button", { name: "Credits Editor" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Service Times" }),
    ).toBeInTheDocument();
  });

  it("overlay variant dispatches when Credits Editor is clicked", () => {
    renderToolbarOverlay({ access: "full" });

    screen.getByRole("button", { name: "Credits Editor" }).click();

    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "preferences/setOverlayControllerPanel",
        payload: "credits",
      }),
    );
  });

  it("overlay variant dispatches when Service Times is clicked", () => {
    renderToolbarOverlay({ access: "full" });

    screen.getByRole("button", { name: "Service Times" }).click();

    expect(mockDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "preferences/setOverlayControllerPanel",
        payload: "serviceTimes",
      }),
    );
  });

  it("overlay variant shows Generate Credits with Quick Links on credits tab", () => {
    renderToolbarOverlay({ access: "full", overlayPanel: "credits" });

    expect(
      screen.getByRole("button", { name: "Generate Credits" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Quick Links" }),
    ).toBeInTheDocument();
  });

  it("overlay variant shows Quick Links on overlays tab when full access", () => {
    renderToolbarOverlay({ access: "full", overlayPanel: "overlays" });

    expect(
      screen.getByRole("button", { name: "Quick Links" }),
    ).toBeInTheDocument();
  });

  it("overlay variant keeps Quick Links on service times tab in Edit mode", () => {
    renderToolbarOverlay({ access: "full", overlayPanel: "serviceTimes" });

    expect(
      screen.getByRole("button", { name: "Quick Links" }),
    ).toBeInTheDocument();
  });
});
