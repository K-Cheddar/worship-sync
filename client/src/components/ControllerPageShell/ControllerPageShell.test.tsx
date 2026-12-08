import { fireEvent, render, screen } from "@testing-library/react";
import { useContext, useLayoutEffect, useState } from "react";
import ControllerPageShell from "./ControllerPageShell";
import { FocusedLyricsEditorContext } from "./FocusedLyricsEditorContext";
import { useThumbnailPreviewMode } from "../../context/thumbnailPreviewMode";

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

    fireEvent.click(screen.getByRole("button", { name: "Open focused editor" }));
    expect(screen.getByTestId("controller-toolbar-region")).toHaveClass("hidden");

    fireEvent.click(screen.getByRole("button", { name: "Close focused editor" }));
    expect(screen.getByTestId("controller-toolbar-region")).not.toHaveClass(
      "hidden",
    );
    expect(
      screen.getByRole("button", { name: "Select Stream from toolbar" }),
    ).toBe(toolbar);
  });

  it("mounts the translucent startup overlay and disables controller interaction until the database is ready", () => {
    const { rerender } = render(
      <ControllerPageShell
        dbProgress={47}
        connectionStatus={{ status: "connecting", retryCount: 0 }}
      >
        <div data-testid="controller-page-content">Controller content</div>
      </ControllerPageShell>,
    );

    const overlay = screen.getByTestId("controller-loading-overlay");
    expect(overlay).toHaveClass("fixed", "inset-0", "z-[60]", "bg-homepage-canvas/85");
    expect(screen.getByTestId("controller-page-content")).toBeInTheDocument();
    expect(screen.getByText("Database sync: 47%")).toBeInTheDocument();

    const interactionLayer = screen.getByTestId("controller-interaction-layer");
    expect(interactionLayer).toHaveAttribute("inert");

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
});
