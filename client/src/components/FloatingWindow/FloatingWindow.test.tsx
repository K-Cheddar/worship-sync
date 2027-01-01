import { act, fireEvent, render, screen, within } from "@testing-library/react";
import FloatingWindow from "./FloatingWindow";
import { FloatingWindowZIndexProvider } from "./FloatingWindowZIndexContext";

type SafeInsets = { top: number; right: number; bottom: number; left: number };

const setSafeInsets = ({ top, right, bottom, left }: SafeInsets) => {
  const root = document.documentElement;
  root.style.setProperty("--app-safe-area-top", `${top}px`);
  root.style.setProperty("--app-safe-area-right", `${right}px`);
  root.style.setProperty("--app-safe-area-bottom", `${bottom}px`);
  root.style.setProperty("--app-safe-area-left", `${left}px`);
};

const setViewportSize = (width: number, height: number) => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
};

let originalViewport = { width: 0, height: 0 };

const renderWindow = (
  onClose = jest.fn(),
  props: Partial<React.ComponentProps<typeof FloatingWindow>> = {},
) =>
  render(
    <FloatingWindowZIndexProvider>
      <FloatingWindow title="Service Planning" onClose={onClose} {...props}>
        <p>Plan content</p>
      </FloatingWindow>
    </FloatingWindowZIndexProvider>,
  );

describe("FloatingWindow", () => {
  beforeEach(() => {
    originalViewport = { width: window.innerWidth, height: window.innerHeight };
    setSafeInsets({ top: 0, right: 0, bottom: 0, left: 0 });
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    setViewportSize(originalViewport.width, originalViewport.height);
    setSafeInsets({ top: 0, right: 0, bottom: 0, left: 0 });
  });

  it("calls onClose when the close button is clicked", () => {
    const onClose = jest.fn();
    renderWindow(onClose);

    fireEvent.click(screen.getByRole("button", { name: "Close window" }));

    act(() => {
      jest.advanceTimersByTime(180);
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("supports minimized actions on touch without starting a drag", () => {
    const onAction = jest.fn();
    renderWindow(jest.fn(), {
      initiallyMinimized: true,
      defaultPosition: { x: 40, y: 40 },
      minimizedActions: <button onClick={onAction}>Pause playback</button>,
    });
    const action = screen.getByRole("button", { name: "Pause playback" });
    const windowEl = screen.getByTestId("floating-window");
    const initialTop = windowEl.style.top;
    fireEvent.touchStart(action, { touches: [{ clientX: 60, clientY: 60 }] });
    fireEvent.touchMove(document, { touches: [{ clientX: 160, clientY: 160 }] });
    fireEvent.touchEnd(document);
    fireEvent.click(action);

    expect(onAction).toHaveBeenCalledTimes(1);
    expect(windowEl).toHaveStyle({ left: "40px", top: initialTop });
    expect(screen.getByRole("button", { name: "Restore window" })).toBeInTheDocument();
  });

  it("exposes side and bottom resize handles below the title bar", () => {
    renderWindow();

    const west = screen.getByTestId("resize-handle-w");
    const east = screen.getByTestId("resize-handle-e");
    expect(west).toHaveClass("top-10", "z-10", "pointer-coarse:w-3");
    expect(east).toHaveClass("top-10", "z-10", "pointer-coarse:w-3");
    expect(screen.getByTestId("resize-handle-s")).toHaveClass("z-10", "pointer-coarse:h-3");
    expect(screen.getByTestId("resize-handle-sw")).toHaveClass("z-10", "pointer-coarse:h-4");
    expect(screen.getByTestId("resize-handle-se")).toHaveClass("z-10", "pointer-coarse:h-4");
    expect(screen.queryByTestId("resize-handle-n")).not.toBeInTheDocument();
    expect(screen.queryByTestId("resize-handle-ne")).not.toBeInTheDocument();
    expect(screen.queryByTestId("resize-handle-nw")).not.toBeInTheDocument();
  });

  it("enables resizing by default and supports disabling resize handles", () => {
    const { unmount } = renderWindow();
    expect(screen.getByTestId("resize-handle-se")).toBeInTheDocument();
    unmount();

    renderWindow(jest.fn(), { resizable: false });
    expect(screen.queryByTestId("resize-handle-se")).not.toBeInTheDocument();
  });

  it("fires title bar actions from a touch tap without needing a second press", () => {
    const onClose = jest.fn();
    renderWindow(onClose);

    const closeButton = screen.getByRole("button", { name: "Close window" });
    fireEvent.touchStart(closeButton, {
      touches: [{ clientX: 10, clientY: 10 }],
    });
    fireEvent.click(closeButton);

    act(() => {
      jest.advanceTimersByTime(180);
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("fires content button clicks after a touchstart that bubbles to the window", () => {
    const onContentClick = jest.fn();
    render(
      <FloatingWindowZIndexProvider>
        <FloatingWindow title="Service Planning" onClose={jest.fn()}>
          <button type="button" onClick={onContentClick}>
            Sync All
          </button>
        </FloatingWindow>
      </FloatingWindowZIndexProvider>,
    );

    const contentButton = screen.getByRole("button", { name: "Sync All" });
    const windowEl = screen.getByTestId("floating-window");

    // Same path as a real touch: target receives touchstart, then it bubbles to
    // the window raise handler, then the synthesized click fires.
    fireEvent.touchStart(contentButton, {
      touches: [{ clientX: 40, clientY: 80 }],
    });
    fireEvent.touchStart(windowEl, {
      touches: [{ clientX: 40, clientY: 80 }],
    });
    fireEvent.click(contentButton);

    expect(onContentClick).toHaveBeenCalledTimes(1);
  });

  it("updates fixed dimensions when the southeast handle is dragged", () => {
    renderWindow(jest.fn(), { defaultWidth: 400, defaultHeight: 300 });

    const windowEl = screen.getByTestId("floating-window");
    expect(windowEl).toHaveStyle({ width: "400px", height: "300px" });

    fireEvent.mouseDown(screen.getByTestId("resize-handle-se"), {
      clientX: 400,
      clientY: 300,
    });
    fireEvent.mouseMove(document, { clientX: 460, clientY: 360 });
    fireEvent.mouseUp(document);

    expect(windowEl).toHaveStyle({ width: "460px", height: "360px" });
  });

  it("keeps the compact title bar and content padding unchanged across inset values", () => {
    const { unmount } = renderWindow();
    const titleBarPadding = screen.getByTestId("floating-window-titlebar").className;
    const contentPadding = screen.getByTestId("floating-window-content").className;
    expect(titleBarPadding).toContain("px-3 py-2");
    expect(titleBarPadding).not.toContain("safe-area");
    expect(contentPadding).toContain("px-3 py-3");
    expect(contentPadding).not.toContain("safe-area");
    unmount();

    setSafeInsets({ top: 28, right: 64, bottom: 18, left: 36 });
    renderWindow();
    expect(screen.getByTestId("floating-window-titlebar").className).toBe(titleBarPadding);
    expect(screen.getByTestId("floating-window-content").className).toBe(contentPadding);
  });

  it("positions and sizes the full window inside asymmetric safe-area boundaries", () => {
    setViewportSize(900, 500);
    setSafeInsets({ top: 24, right: 70, bottom: 36, left: 30 });
    renderWindow(jest.fn(), {
      defaultWidth: 1200,
      defaultHeight: 900,
      defaultPosition: { x: 0, y: 0 },
    });

    const windowEl = screen.getByTestId("floating-window");
    expect(windowEl).toHaveStyle({
      left: "30px",
      top: "24px",
      width: "800px",
      height: "440px",
      maxWidth: "calc(100vw - var(--app-safe-area-left) - var(--app-safe-area-right))",
      maxHeight: "calc(100vh - var(--app-safe-area-top) - var(--app-safe-area-bottom))",
    });
  });

  it("keeps dragging and southeast resizing inside the safe viewport", () => {
    setSafeInsets({ top: 24, right: 80, bottom: 60, left: 32 });
    const { unmount } = renderWindow(jest.fn(), {
      defaultWidth: 400,
      defaultHeight: 300,
      defaultPosition: { x: 100, y: 100 },
    });

    const windowEl = screen.getByTestId("floating-window");
    fireEvent.mouseDown(screen.getByTestId("floating-window-titlebar"), {
      clientX: 100,
      clientY: 100,
    });
    fireEvent.mouseMove(document, { clientX: 1200, clientY: 1200 });
    fireEvent.mouseUp(document);
    expect(windowEl).toHaveStyle({ left: "544px", top: "408px" });

    unmount();
    renderWindow(jest.fn(), {
      defaultWidth: 400,
      defaultHeight: 300,
      defaultPosition: { x: 100, y: 100 },
    });
    const resizeWindow = screen.getByTestId("floating-window");
    fireEvent.mouseDown(screen.getByTestId("resize-handle-se"), {
      clientX: 500,
      clientY: 400,
    });
    fireEvent.mouseMove(document, { clientX: 1600, clientY: 1600 });
    fireEvent.mouseUp(document);
    expect(resizeWindow).toHaveStyle({ width: "844px", height: "608px" });
  });

  it("keeps west resize edges inside asymmetric safe insets", () => {
    setSafeInsets({ top: 20, right: 50, bottom: 40, left: 30 });
    renderWindow(jest.fn(), {
      defaultWidth: 400,
      defaultHeight: 300,
      defaultPosition: { x: 100, y: 100 },
    });

    const windowEl = screen.getByTestId("floating-window");
    fireEvent.mouseDown(screen.getByTestId("resize-handle-w"), {
      clientX: 100,
      clientY: 200,
    });
    fireEvent.mouseMove(document, { clientX: -1000, clientY: 200 });
    fireEvent.mouseUp(document);
    expect(windowEl).toHaveStyle({ left: "30px", width: "470px" });
  });

  it("caps auto-height against the whole safe viewport", () => {
    setSafeInsets({ top: 30, right: 0, bottom: 60, left: 0 });
    renderWindow(jest.fn(), {
      autoHeight: true,
      defaultHeight: 600,
      defaultPosition: { x: 100, y: 500 },
    });

    const windowEl = screen.getByTestId("floating-window");
    expect(windowEl).toHaveStyle({
      top: "108px",
      maxHeight: "min(600px, calc(100vh - var(--app-safe-area-top) - var(--app-safe-area-bottom)))",
    });
  });

  it("reclamps position and size when portrait changes to asymmetric landscape", () => {
    setViewportSize(800, 1000);
    setSafeInsets({ top: 24, right: 0, bottom: 32, left: 0 });
    renderWindow(jest.fn(), {
      defaultWidth: 700,
      defaultHeight: 850,
      defaultPosition: { x: 50, y: 50 },
    });

    const windowEl = screen.getByTestId("floating-window");
    expect(windowEl).toHaveStyle({ width: "700px", height: "850px" });
    act(() => {
      setViewportSize(1000, 500);
      setSafeInsets({ top: 12, right: 32, bottom: 20, left: 48 });
      window.dispatchEvent(new Event("resize"));
    });

    expect(windowEl).toHaveStyle({ left: "50px", top: "12px", width: "700px", height: "468px" });
  });

  it("docks and restores a minimized window within the safe viewport", () => {
    setSafeInsets({ top: 24, right: 70, bottom: 50, left: 32 });
    renderWindow(jest.fn(), {
      initiallyMinimized: true,
      defaultPosition: { x: 100, y: 300 },
    });
    const windowEl = screen.getByTestId("floating-window");
    expect(windowEl).toHaveStyle({ top: "678px", width: "228px", height: "40px" });

    act(() => {
      setViewportSize(1000, 400);
      setSafeInsets({ top: 20, right: 32, bottom: 20, left: 48 });
      window.dispatchEvent(new Event("resize"));
    });
    expect(windowEl).toHaveStyle({ top: "340px" });

    fireEvent.click(screen.getByRole("button", { name: "Restore window" }));
    act(() => jest.advanceTimersByTime(50));
    expect(windowEl).toHaveStyle({ left: "100px", top: "80px" });
  });

  it("clears autoHeight maxHeight after the first resize", () => {
    renderWindow(jest.fn(), { autoHeight: true, defaultHeight: 300 });

    const windowEl = screen.getByTestId("floating-window");
    expect(windowEl).toHaveStyle({
      maxHeight: "min(300px, calc(100vh - var(--app-safe-area-top) - var(--app-safe-area-bottom)))",
    });

    fireEvent.mouseDown(screen.getByTestId("resize-handle-e"), {
      clientX: 400,
      clientY: 200,
    });
    fireEvent.mouseMove(document, { clientX: 460, clientY: 200 });
    fireEvent.mouseUp(document);

    // Content-specific max is cleared; viewport cap remains.
    expect(windowEl).toHaveStyle({
      maxHeight: "calc(100vh - var(--app-safe-area-top) - var(--app-safe-area-bottom))",
      maxWidth: "calc(100vw - var(--app-safe-area-left) - var(--app-safe-area-right))",
    });
  });

  it("clamps default size to the viewport", () => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    renderWindow(jest.fn(), {
      defaultWidth: vw + 400,
      defaultHeight: vh + 400,
    });

    const windowEl = screen.getByTestId("floating-window");
    expect(windowEl).toHaveStyle({
      width: `${vw}px`,
      height: `${vh}px`,
      maxWidth: "calc(100vw - var(--app-safe-area-left) - var(--app-safe-area-right))",
      maxHeight: "calc(100vh - var(--app-safe-area-top) - var(--app-safe-area-bottom))",
    });
  });

  it("shrinks to fit when the viewport gets smaller", () => {
    const originalWidth = window.innerWidth;
    const originalHeight = window.innerHeight;

    renderWindow(jest.fn(), { defaultWidth: 400, defaultHeight: 300 });

    const windowEl = screen.getByTestId("floating-window");
    expect(windowEl).toHaveStyle({ width: "400px", height: "300px" });

    act(() => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 320 });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 240 });
      window.dispatchEvent(new Event("resize"));
    });

    expect(windowEl).toHaveStyle({ width: "320px", height: "240px" });

    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: originalWidth,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: originalHeight,
    });
  });

  it("opens a new window above an existing one", () => {
    render(
      <FloatingWindowZIndexProvider>
        <FloatingWindow title="First" onClose={jest.fn()}>
          <p>One</p>
        </FloatingWindow>
        <FloatingWindow title="Second" onClose={jest.fn()}>
          <p>Two</p>
        </FloatingWindow>
      </FloatingWindowZIndexProvider>,
    );

    const [first, second] = screen.getAllByTestId("floating-window");
    const firstZ = Number(first.style.zIndex);
    const secondZ = Number(second.style.zIndex);
    expect(secondZ).toBeGreaterThan(firstZ);
  });

  it("shows a dock to switch between open windows", () => {
    render(
      <FloatingWindowZIndexProvider>
        <FloatingWindow title="First" onClose={jest.fn()}>
          <p>One</p>
        </FloatingWindow>
        <FloatingWindow title="Second" onClose={jest.fn()}>
          <p>Two</p>
        </FloatingWindow>
      </FloatingWindowZIndexProvider>,
    );

    const dock = screen.getByTestId("floating-window-dock");
    expect(within(dock).getByRole("button", { name: "First" })).toBeInTheDocument();
    expect(within(dock).getByRole("button", { name: "Second" })).toBeInTheDocument();

    const [first, second] = screen.getAllByTestId("floating-window");
    fireEvent.click(within(dock).getByRole("button", { name: "First" }));

    expect(Number(first.style.zIndex)).toBeGreaterThan(Number(second.style.zIndex));
    expect(within(dock).getByRole("button", { name: "First" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("hides the dock when only one window is open", () => {
    renderWindow();
    expect(screen.queryByTestId("floating-window-dock")).not.toBeInTheDocument();
  });
});
