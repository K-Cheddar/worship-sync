import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { BoardControllerMenu } from "./BoardControllerMenu";
import { ToastProvider } from "../context/toastContext";

const mockWindows = {
  isElectron: true,
  displays: [
    {
      id: 2,
      bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
      workArea: { x: 1920, y: 0, width: 1920, height: 1040 },
      scaleFactor: 1,
      rotation: 0,
      internal: false,
      label: "Sanctuary",
    },
  ],
  displayDiscoveryStatus: "error" as "loading" | "ready" | "error",
  windowStates: { displays: {} },
  refreshDisplays: jest.fn(),
  openWindow: jest.fn(),
  closeWindow: jest.fn(),
  focusWindow: jest.fn(),
  openWindowOnDisplay: jest.fn().mockResolvedValue("placed"),
  identifyDisplay: jest.fn(),
  identifyDisplayForWindow: jest.fn(),
  hideIdentifyDisplay: jest.fn(),
  cancelIdentifyDisplay: jest.fn(),
};
const mockDetectedDisplays = mockWindows.displays;

jest.mock("../hooks/useElectronWindows", () => ({
  useElectronWindows: () => mockWindows,
}));
jest.mock("../hooks/useIdentifyOnHover", () => ({
  useIdentifyOnHover: () => ({ getHandlers: () => ({}), cancel: jest.fn() }),
}));
jest.mock("../hooks/useAboutChangelogMenu", () => ({
  useAboutChangelogMenu: () => ({
    aboutChangelogMenuItems: [],
    aboutChangelogModals: null,
    updateReadyVersion: "",
  }),
}));
jest.mock("../hooks/useInterfaceZoom", () => ({
  useInterfaceZoom: () => ({
    zoomLevel: 100,
    zoomMin: 75,
    zoomMax: 150,
    zoomStep: 5,
    setZoomWithinBounds: jest.fn(),
    resetZoom: jest.fn(),
  }),
}));
jest.mock("../utils/platformCapabilities", () => ({
  getPlatformCapabilities: () => ({ displayOutputs: true }),
}));

describe("BoardControllerMenu display selection", () => {
  beforeEach(() => {
    mockWindows.displayDiscoveryStatus = "error";
    mockWindows.displays = mockDetectedDisplays;
    mockWindows.refreshDisplays.mockClear();
    mockWindows.openWindow.mockClear();
    mockWindows.openWindowOnDisplay.mockClear();
  });

  it("does not open the board when display discovery fails and offers retry", async () => {
    const user = userEvent.setup();
    mockWindows.displays = [];
    render(
      <MemoryRouter>
        <ToastProvider>
          <BoardControllerMenu canOpenBoard prepareBoardDisplay={jest.fn()} />
        </ToastProvider>
      </MemoryRouter>,
    );

    await user.click(screen.getByRole("button", { name: "Open menu" }));
    expect(mockWindows.refreshDisplays).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("menuitem", { name: "Open Board" }));
    expect(await screen.findByRole("menuitem", { name: "Could not find displays" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitem", { name: "Last Used Display" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Try again" })).toBeInTheDocument();
    expect(mockWindows.openWindow).not.toHaveBeenCalled();
  });

  it("shows the detected physical screen and Last Used choice", async () => {
    const user = userEvent.setup();
    mockWindows.displayDiscoveryStatus = "ready";
    render(
      <MemoryRouter>
        <ToastProvider>
          <BoardControllerMenu canOpenBoard prepareBoardDisplay={jest.fn()} />
        </ToastProvider>
      </MemoryRouter>,
    );

    await user.click(screen.getByRole("button", { name: "Open menu" }));
    await user.click(screen.getByRole("menuitem", { name: "Open Board" }));
    expect(await screen.findByRole("menuitem", { name: "Last Used Display" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Sanctuary/ })).toBeInTheDocument();
  });

  it("uses the native atomic placement action for a selected display", async () => {
    const user = userEvent.setup();
    mockWindows.displayDiscoveryStatus = "ready";
    mockWindows.openWindowOnDisplay.mockResolvedValue("placed");
    render(
      <MemoryRouter>
        <ToastProvider>
          <BoardControllerMenu canOpenBoard prepareBoardDisplay={jest.fn()} />
        </ToastProvider>
      </MemoryRouter>,
    );

    await user.click(screen.getByRole("button", { name: "Open menu" }));
    await user.click(screen.getByRole("menuitem", { name: "Open Board" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Sanctuary/ }));
    expect(mockWindows.openWindowOnDisplay).toHaveBeenCalledWith("board", 2);
  });
});
