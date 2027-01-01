const mockDisplays: Array<{
  id: number;
  bounds: { x: number; y: number; width: number; height: number };
  workArea: { x: number; y: number; width: number; height: number };
}> = [];
const mockScreen = {
  getAllDisplays: jest.fn(() => mockDisplays),
  getPrimaryDisplay: jest.fn(() => mockDisplays[0]),
  getDisplayMatching: jest.fn(() => mockDisplays[0]),
};
let mockFileText: string | null = null;
const mockWriteFileSync = jest.fn((_path: string, data: string) => {
  mockFileText = data;
});

jest.mock("electron", () => ({
  app: { getPath: () => "C:/user-data" },
  screen: mockScreen,
}));
jest.mock("node:fs", () => ({
  existsSync: jest.fn(() => mockFileText !== null),
  readFileSync: jest.fn(() => mockFileText ?? ""),
  writeFileSync: (...args: Parameters<typeof mockWriteFileSync>) =>
    mockWriteFileSync(...args),
}));

// The mock factories close over the initialized fixtures above.
// eslint-disable-next-line import/first
import { WindowStateManager } from "./windowState";

const display = (id: number, x: number) => ({
  id,
  bounds: { x, y: 0, width: 1200, height: 800 },
  workArea: { x, y: 30, width: 1200, height: 770 },
});

describe("WindowStateManager", () => {
  beforeEach(() => {
    mockFileText = null;
    mockWriteFileSync.mockClear();
    mockDisplays.splice(0, mockDisplays.length, display(1, 0));
    mockScreen.getPrimaryDisplay.mockImplementation(() => mockDisplays[0]);
    mockScreen.getDisplayMatching.mockImplementation(() => mockDisplays[0]);
  });

  it("keeps a disconnected preferred screen while restoration uses a temporary fallback", () => {
    mockFileText = JSON.stringify({
      displays: {
        projector: {
          displayId: 2,
          displayBounds: { x: 1200, y: 0, width: 1200, height: 800 },
          wasOpen: true,
        },
      },
    });
    const manager = new WindowStateManager();

    expect(manager.getDisplayForWindow("projector").id).toBe(1);
    manager.saveWindowState("projector", { getBounds: () => display(1, 0).bounds } as any);
    expect(manager.getState("projector")).toEqual(
      expect.objectContaining({ displayId: 2, wasOpen: true }),
    );

    mockDisplays.push(display(2, 1200));
    expect(manager.getDisplayForWindow("projector").id).toBe(2);
  });

  it("does not overwrite a preference when the selected display is unavailable", () => {
    const manager = new WindowStateManager();
    expect(manager.setDisplayPreference("projector", 2)).toBe(false);
    expect(manager.getState("projector")).toEqual({});
    expect(mockWriteFileSync).not.toHaveBeenCalled();
  });

  it("persists a local always-on-top override and restores it after restart", () => {
    const manager = new WindowStateManager();
    manager.rememberSurface("lobby-display", "monitor");
    manager.setAlwaysOnTopPreference("lobby-display", false);

    expect(manager.getState("lobby-display")).toEqual({
      surface: "monitor",
      alwaysOnTopPreference: false,
    });
    expect(JSON.parse(mockFileText ?? "{}")).toEqual({
      displays: {
        "lobby-display": {
          surface: "monitor",
          alwaysOnTopPreference: false,
        },
      },
    });

    const restored = new WindowStateManager();
    expect(restored.getState("lobby-display")).toEqual({
      surface: "monitor",
      alwaysOnTopPreference: false,
    });
  });

  it("saves normal controller bounds separately from maximized state", () => {
    const manager = new WindowStateManager();
    manager.saveMainWindowState({
      isMaximized: () => true,
      getNormalBounds: () => ({ x: -900, y: 30, width: 1000, height: 700 }),
      getBounds: () => ({ x: 0, y: 0, width: 2400, height: 1600 }),
    } as any);
    expect(manager.getMainWindowState()).toEqual({
      bounds: { x: -900, y: 30, width: 1000, height: 700 },
      isMaximized: true,
    });
  });
});
