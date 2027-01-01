import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import ControllerPanelNavigation from "./ControllerPanelNavigation";
import { useControllerPanelNavigation } from "./useControllerPanelNavigation";

const PanelNavigationFixture = ({
  canOpenMedia = true,
  disabled = false,
}: {
  canOpenMedia?: boolean;
  disabled?: boolean;
}) => {
  const {
    activePanel,
    togglePanel,
    handleRootClick,
  } = useControllerPanelNavigation();
  const leftPanelRef = useRef<HTMLDivElement | null>(null);
  const rightPanelRef = useRef<HTMLDivElement | null>(null);
  const items = [
    { side: "left" as const, label: "Outline", panelId: "left-panel" },
    ...(canOpenMedia
      ? [{ side: "right" as const, label: "Media", panelId: "right-panel" }]
      : []),
  ];

  return (
    <div
      onClick={(event) =>
        handleRootClick(event, {
          left: leftPanelRef,
          right: rightPanelRef,
        })
      }
    >
      <div id="left-panel" ref={leftPanelRef}>
        Outline content
      </div>
      <div id="right-panel" ref={rightPanelRef}>
        Media content
      </div>
      <button type="button" data-slot="dialog-trigger">
        Open dialog
      </button>
      <button type="button" data-slot="dialog-overlay">
        Dialog overlay
      </button>
      <button type="button">Outside content</button>
      <ControllerPanelNavigation
        activePanel={activePanel}
        items={items}
        onToggle={togglePanel}
        disabled={disabled}
      />
    </div>
  );
};

describe("ControllerPanelNavigation", () => {
  it("switches panels, toggles the active panel closed, and ignores its own clicks for outside dismissal", async () => {
    const user = userEvent.setup();
    render(<PanelNavigationFixture />);

    expect(screen.getByTestId("controller-mobile-panel-navigation")).toHaveClass("h-[44px]");

    await user.click(screen.getByRole("button", { name: "Open Outline panel" }));
    expect(
      screen.getByRole("button", { name: "Close Outline panel" }),
    ).toHaveAttribute("aria-expanded", "true");

    await user.click(screen.getByRole("button", { name: "Open Media panel" }));
    expect(
      screen.getByRole("button", { name: "Open Outline panel" }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.getByRole("button", { name: "Close Media panel" }),
    ).toHaveAttribute("aria-expanded", "true");

    await user.click(screen.getByRole("button", { name: "Close Media panel" }));
    expect(
      screen.getByRole("button", { name: "Open Media panel" }),
    ).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps a panel open for dialog controls and closes it on outside content", async () => {
    const user = userEvent.setup();
    render(<PanelNavigationFixture />);

    await user.click(screen.getByRole("button", { name: "Open Outline panel" }));
    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    expect(
      screen.getByRole("button", { name: "Close Outline panel" }),
    ).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("button", { name: "Dialog overlay" }));
    expect(
      screen.getByRole("button", { name: "Close Outline panel" }),
    ).toHaveAttribute("aria-expanded", "true");

    await user.click(screen.getByRole("button", { name: "Outside content" }));
    expect(
      screen.getByRole("button", { name: "Open Outline panel" }),
    ).toHaveAttribute("aria-expanded", "false");
  });

  it("omits panels unavailable to the current permission", () => {
    render(<PanelNavigationFixture canOpenMedia={false} />);

    expect(screen.getByRole("button", { name: "Open Outline panel" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open Media panel" })).not.toBeInTheDocument();
  });

  it("keeps Outline and Media visibly disabled until controller content is ready", async () => {
    const user = userEvent.setup();
    render(<PanelNavigationFixture disabled />);

    const outline = screen.getByRole("button", { name: "Open Outline panel" });
    const media = screen.getByRole("button", { name: "Open Media panel" });
    expect(outline).toBeDisabled();
    expect(media).toBeDisabled();
    expect(outline).toHaveClass("opacity-60");
    await user.click(outline);
    expect(outline).toHaveAttribute("aria-expanded", "false");
  });
});
