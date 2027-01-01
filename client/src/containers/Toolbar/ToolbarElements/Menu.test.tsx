import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { GlobalInfoContext } from "../../../context/globalInfo";
import { ToastProvider } from "../../../context/toastContext";
import ToolbarMenu from "./Menu";

const mockDisplays = [
  {
    id: 1,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    scaleFactor: 1,
    rotation: 0,
    internal: true,
    label: "Main",
  },
  {
    id: 2,
    bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
    workArea: { x: 1920, y: 0, width: 1920, height: 1040 },
    scaleFactor: 1,
    rotation: 0,
    internal: false,
    label: "Sanctuary",
  },
];

const mockOutputs = [
  { id: "projector", name: "Projector", type: "projector", enabled: true },
  { id: "monitor", name: "Monitor", type: "monitor", enabled: true },
  { id: "stream", name: "Stream", type: "stream", enabled: true },
  { id: "out_lobby", name: "Lobby", type: "projector", enabled: true },
];

const mockElectronWindows = {
  isElectron: true,
  displays: mockDisplays,
  displayDiscoveryStatus: "error" as "loading" | "ready" | "error",
  windowStates: { displays: {} },
  refreshDisplays: jest.fn(),
  openWindow: jest.fn(),
  closeWindow: jest.fn(),
  focusWindow: jest.fn(),
  openWindowOnDisplay: jest.fn().mockResolvedValue("placed"),
  setDisplayPreference: jest.fn(),
  identifyDisplay: jest.fn(),
  identifyDisplayForWindow: jest.fn(),
  hideIdentifyDisplay: jest.fn(),
  cancelIdentifyDisplay: jest.fn(),
};

jest.mock("../../../hooks/useElectronWindows", () => ({
  useElectronWindows: () => mockElectronWindows,
}));
jest.mock("../../../hooks/useIdentifyOnHover", () => ({
  useIdentifyOnHover: () => ({ getHandlers: () => ({}), cancel: jest.fn() }),
}));
jest.mock("../../../hooks/useAboutChangelogMenu", () => ({
  useAboutChangelogMenu: () => ({
    aboutChangelogMenuItems: [],
    aboutChangelogModals: null,
    updateReadyVersion: "",
  }),
}));
jest.mock("../../../hooks/useInterfaceZoom", () => ({
  useInterfaceZoom: () => ({
    zoomLevel: 100,
    zoomMin: 75,
    zoomMax: 150,
    zoomStep: 5,
    setZoomWithinBounds: jest.fn(),
    resetZoom: jest.fn(),
  }),
}));
jest.mock("../../../boards/useResolvedBoardDisplayAlias", () => ({
  useResolvedBoardDisplayAlias: () => "board-alias",
}));
jest.mock("../../../hooks", () => ({ useSelector: () => mockOutputs }));
jest.mock("../../../context/activeController", () => ({
  useActiveControllerProfile: () => ({ enabled: true }),
}));
jest.mock("../../../utils/controllerProfiles", () => ({
  getControllerOutputs: (_profile: unknown, outputs: typeof mockOutputs) => outputs,
}));
jest.mock("../../../utils/platformCapabilities", () => ({
  getPlatformCapabilities: () => ({ displayOutputs: true }),
}));

const renderMenu = () =>
  render(
    <MemoryRouter>
      <GlobalInfoContext.Provider
        value={{ access: "admin", loginState: "success" } as never}
      >
        <ToastProvider>
          <ToolbarMenu />
        </ToastProvider>
      </GlobalInfoContext.Provider>
    </MemoryRouter>,
  );

describe("ToolbarMenu display selection", () => {
  beforeEach(() => {
    mockElectronWindows.isElectron = true;
    mockElectronWindows.displays = mockDisplays;
    mockElectronWindows.displayDiscoveryStatus = "error";
    mockElectronWindows.refreshDisplays.mockClear();
    mockElectronWindows.openWindow.mockClear();
    mockElectronWindows.openWindowOnDisplay.mockClear();
    mockElectronWindows.setDisplayPreference.mockClear();
  });

  it("navigates directly to Home so controller sync stays mounted", async () => {
    const user = userEvent.setup();
    renderMenu();

    await user.click(screen.getByRole("button", { name: "Open menu" }));
    expect(screen.getByRole("menuitem", { name: "Home" })).toHaveAttribute("href", "/home");
  });

  it("never launches an Electron output when discovery fails and offers retry", async () => {
    const user = userEvent.setup();
    mockElectronWindows.displays = [];
    renderMenu();
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    expect(mockElectronWindows.refreshDisplays).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("menuitem", { name: "Open Projector" }));

    expect(await screen.findByRole("menuitem", { name: "Could not find displays" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitem", { name: "Last Used Display" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Try again" })).toBeInTheDocument();
    expect(mockElectronWindows.openWindow).not.toHaveBeenCalled();
  });

  it("keeps the selection submenu in a loading state without opening a window", async () => {
    const user = userEvent.setup();
    mockElectronWindows.displayDiscoveryStatus = "loading";
    renderMenu();
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    await user.click(screen.getByRole("menuitem", { name: "Open Projector" }));

    expect(await screen.findByRole("menuitem", { name: "Finding displays…" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitem", { name: "Last Used Display" })).toBeInTheDocument();
    expect(mockElectronWindows.openWindow).not.toHaveBeenCalled();
  });

  it("offers Last Used and physical display choices for every push output and custom outputs", async () => {
    const user = userEvent.setup();
    mockElectronWindows.displayDiscoveryStatus = "ready";
    renderMenu();
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    await user.click(screen.getByRole("menuitem", { name: "Open Lobby" }));
    expect(await screen.findByRole("menuitem", { name: "Last Used Display" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Sanctuary/ })).toBeInTheDocument();
  });

  it("uses the same physical display submenu for the Discussion Board", async () => {
    const user = userEvent.setup();
    mockElectronWindows.displayDiscoveryStatus = "ready";
    renderMenu();
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    await user.click(screen.getByRole("menuitem", { name: "Open Discussion Board" }));
    expect(await screen.findByRole("menuitem", { name: /Sanctuary/ })).toBeInTheDocument();
  });

  it("sends selected-screen opens through one native placement action", async () => {
    const user = userEvent.setup();
    mockElectronWindows.displayDiscoveryStatus = "ready";
    renderMenu();
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    await user.click(screen.getByRole("menuitem", { name: "Open Lobby" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Sanctuary/ }));
    expect(mockElectronWindows.openWindowOnDisplay).toHaveBeenCalledWith(
      "out_lobby",
      2,
      "projector",
    );
    expect(mockElectronWindows.setDisplayPreference).not.toHaveBeenCalled();
  });

  it("tells the operator when a selected display disconnected before placement", async () => {
    const user = userEvent.setup();
    mockElectronWindows.displayDiscoveryStatus = "ready";
    mockElectronWindows.openWindowOnDisplay.mockResolvedValue("display-unavailable");
    renderMenu();
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    await user.click(screen.getByRole("menuitem", { name: "Open Lobby" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Sanctuary/ }));
    expect(
      await screen.findByText(
        "That display is no longer available. Refresh the display list and try again.",
      ),
    ).toBeInTheDocument();
  });

  it("keeps browser output launch behavior unchanged", async () => {
    const user = userEvent.setup();
    mockElectronWindows.isElectron = false;
    const openSpy = jest.spyOn(window, "open").mockImplementation(() => null);
    renderMenu();
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    await user.click(screen.getByRole("menuitem", { name: "Open Projector" }));

    expect(openSpy).toHaveBeenCalledWith("#/projector?output=projector", "_projector", "width=500,height=360");
    expect(mockElectronWindows.openWindow).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });
});
