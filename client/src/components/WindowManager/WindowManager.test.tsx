import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import WindowManager from "./WindowManager";
import { ToastProvider } from "../../context/toastContext";

const mockUseElectronWindows = jest.fn();

jest.mock("../../hooks/useElectronWindows", () => ({
  useElectronWindows: () => mockUseElectronWindows(),
}));

describe("WindowManager", () => {
  beforeEach(() => {
    mockUseElectronWindows.mockReset();
  });

  it("hides the default projector and monitor window controls outside Electron", () => {
    mockUseElectronWindows.mockReturnValue({
      isElectron: false,
      displays: [],
      windowStates: null,
    });

    render(
      <ToastProvider>
        <WindowManager />
      </ToastProvider>,
    );

    expect(screen.queryByText("Window Management")).not.toBeInTheDocument();
  });

  it("renders the default projector and monitor controls and wires their actions", async () => {
    const refreshDisplays = jest.fn();
    const refreshWindowStates = jest.fn();
    const openWindow = jest.fn().mockResolvedValue(true);
    const closeWindow = jest.fn();
    const focusWindow = jest.fn();
    const moveWindowToDisplay = jest.fn().mockResolvedValue("placed");

    mockUseElectronWindows.mockReturnValue({
      isElectron: true,
      displays: [
        {
          id: 1,
          bounds: { x: 0, y: 0, width: 1920, height: 1080 },
          workArea: { x: 0, y: 0, width: 1920, height: 1040 },
          scaleFactor: 1,
          rotation: 0,
          internal: true,
          label: "Main Display",
        },
        {
          id: 2,
          bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
          workArea: { x: 1920, y: 0, width: 1920, height: 1040 },
          scaleFactor: 1,
          rotation: 0,
          internal: false,
          label: "Side Display",
        },
      ],
      // Window state is keyed by window key so any display output can have one.
      windowStates: {
        displays: {
          projector: {
            displayId: 1,
            width: 1280,
            height: 720,
            isFullScreen: true,
            isOpen: false,
          },
          monitor: {
            displayId: 1,
            width: 1280,
            height: 720,
            isFullScreen: false,
            isOpen: true,
          },
        },
      },
      refreshDisplays,
      refreshWindowStates,
      openWindow,
      closeWindow,
      focusWindow,
      moveWindowToDisplay,
    });

    render(
      <ToastProvider>
        <WindowManager />
      </ToastProvider>,
    );

    expect(screen.getByText("Projector Window")).toBeInTheDocument();
    expect(screen.getByText("Stage Monitor Window")).toBeInTheDocument();
    expect(screen.getByText("Closed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(refreshDisplays).toHaveBeenCalledTimes(1);
    expect(refreshWindowStates).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(openWindow).toHaveBeenCalledWith("projector");

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(closeWindow).toHaveBeenCalledWith("monitor");

    fireEvent.click(screen.getByRole("button", { name: "Bring to Front" }));
    expect(focusWindow).toHaveBeenCalledWith("monitor");

    const sideDisplayRadios = screen.getAllByLabelText(
      "Side Display (1920x1080):",
    );
    expect(sideDisplayRadios).toHaveLength(2);
    fireEvent.click(sideDisplayRadios[1]);

    await waitFor(() =>
      expect(moveWindowToDisplay).toHaveBeenCalledWith("monitor", 2),
    );
  });
});
