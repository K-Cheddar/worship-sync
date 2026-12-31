import { act, renderHook, waitFor } from "@testing-library/react";
import { useElectronWindows } from "./useElectronWindows";

describe("useElectronWindows", () => {
  const displays = [
    {
      id: 1,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      scaleFactor: 1,
      rotation: 0,
      internal: true,
      label: "Main",
    },
  ];

  const windowStates = {
    projector: { displayId: 1, width: 1280, height: 720, isFullScreen: true },
    monitor: { displayId: 2, width: 1280, height: 720, isFullScreen: false },
    board: { displayId: 1, width: 1280, height: 720, isFullScreen: true },
    projectorOpen: true,
    monitorOpen: false,
    boardOpen: false,
  };

  let windowStateChangedCallback: (() => void) | null = null;
  let displaysChangedCallback: (() => void) | null = null;
  let unsubscribeMock: jest.Mock;
  let unsubscribeDisplaysMock: jest.Mock;

  beforeEach(() => {
    unsubscribeMock = jest.fn();
    unsubscribeDisplaysMock = jest.fn();
    windowStateChangedCallback = null;
    displaysChangedCallback = null;
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        isElectron: jest.fn().mockResolvedValue(true),
        getDisplays: jest.fn().mockResolvedValue(displays),
        getWindowStates: jest.fn().mockResolvedValue(windowStates),
        onWindowStateChanged: jest.fn((callback: () => void) => {
          windowStateChangedCallback = callback;
          return unsubscribeMock;
        }),
        onDisplaysChanged: jest.fn((callback: () => void) => {
          displaysChangedCallback = callback;
          return unsubscribeDisplaysMock;
        }),
        openWindow: jest.fn().mockResolvedValue(true),
        closeWindow: jest.fn().mockResolvedValue(true),
        focusWindow: jest.fn().mockResolvedValue(true),
        toggleWindowFullscreen: jest.fn().mockResolvedValue(true),
        moveWindowToDisplay: jest.fn().mockResolvedValue("placed"),
        openWindowOnDisplay: jest.fn().mockResolvedValue("placed"),
        setDisplayPreference: jest.fn().mockResolvedValue(true),
        setWindowAlwaysOnTop: jest.fn().mockResolvedValue(true),
      },
    });
  });

  afterEach(() => {
    delete window.electronAPI;
  });

  it("loads the default projector and monitor window state in Electron", async () => {
    const { result, unmount } = renderHook(() => useElectronWindows());

    await waitFor(() => expect(result.current.isElectron).toBe(true));
    await waitFor(() => expect(result.current.displays).toEqual(displays));
    await waitFor(() =>
      expect(result.current.windowStates).toEqual(windowStates)
    );

    expect(window.electronAPI?.getDisplays).toHaveBeenCalledTimes(1);
    expect(window.electronAPI?.getWindowStates).toHaveBeenCalledTimes(1);
    expect(window.electronAPI?.onWindowStateChanged).toHaveBeenCalledTimes(1);

    unmount();
    expect(unsubscribeMock).toHaveBeenCalledTimes(1);
    expect(unsubscribeDisplaysMock).toHaveBeenCalledTimes(1);
  });

  it("treats the preload bridge as Electron even when the asynchronous probe disagrees", () => {
    (window.electronAPI!.isElectron as jest.Mock).mockResolvedValue(false);
    const { result } = renderHook(() => useElectronWindows());

    expect(result.current.isElectron).toBe(true);
    expect(window.electronAPI?.isElectron).not.toHaveBeenCalled();
  });

  it("keeps discovery loading until a delayed response arrives", async () => {
    let resolveDisplays!: (value: typeof displays) => void;
    window.electronAPI!.getDisplays = jest.fn(
      () => new Promise((resolve) => { resolveDisplays = resolve; }),
    );
    const { result } = renderHook(() => useElectronWindows());

    await waitFor(() => expect(window.electronAPI?.getDisplays).toHaveBeenCalledTimes(1));
    expect(result.current.displayDiscoveryStatus).toBe("loading");
    expect(result.current.displays).toEqual([]);

    await act(async () => resolveDisplays(displays));
    expect(result.current.displayDiscoveryStatus).toBe("ready");
    expect(result.current.displays).toEqual(displays);
  });

  it("persists a local topmost preference and refreshes the displayed state", async () => {
    const api = window.electronAPI!;
    const { result } = renderHook(() => useElectronWindows());

    await act(async () => {
      await result.current.setWindowAlwaysOnTop("stream", true);
    });

    expect(api.setWindowAlwaysOnTop).toHaveBeenCalledWith("stream", true);
    expect(api.getWindowStates).toHaveBeenCalledTimes(2);
  });

  it("recovers automatically from an initial display discovery failure", async () => {
    (window.electronAPI!.getDisplays as jest.Mock)
      .mockRejectedValueOnce(new Error("temporary IPC failure"))
      .mockResolvedValueOnce(displays);
    const { result } = renderHook(() => useElectronWindows());

    await waitFor(() => expect(result.current.displayDiscoveryStatus).toBe("ready"));
    expect(window.electronAPI?.getDisplays).toHaveBeenCalledTimes(2);
    expect(result.current.displays).toEqual(displays);
  });

  it("refreshes on topology changes and ignores an older discovery response", async () => {
    const secondDisplay = { ...displays[0], id: 2, label: "Side" };
    let resolveInitial!: (value: typeof displays) => void;
    let resolveRefresh!: (value: typeof displays) => void;
    (window.electronAPI!.getDisplays as jest.Mock)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveInitial = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveRefresh = resolve; }));
    const { result, unmount } = renderHook(() => useElectronWindows());

    await waitFor(() => expect(displaysChangedCallback).not.toBeNull());
    act(() => displaysChangedCallback?.());
    await waitFor(() =>
      expect(window.electronAPI?.getWindowStates).toHaveBeenCalledTimes(2),
    );
    await act(async () => resolveRefresh([secondDisplay]));
    expect(result.current.displays).toEqual([secondDisplay]);

    await act(async () => resolveInitial(displays));
    expect(result.current.displays).toEqual([secondDisplay]);
    expect(result.current.displayDiscoveryStatus).toBe("ready");
    unmount();
  });

  it("keeps an unavailable display list in an error state for the menu to retry", async () => {
    (window.electronAPI!.getDisplays as jest.Mock).mockResolvedValue([]);
    const { result } = renderHook(() => useElectronWindows());

    await waitFor(() => expect(result.current.displayDiscoveryStatus).toBe("error"));
    expect(result.current.displays).toEqual([]);
    await act(async () => {
      (window.electronAPI!.getDisplays as jest.Mock).mockResolvedValue(displays);
      await result.current.refreshDisplays();
    });
    expect(result.current.displayDiscoveryStatus).toBe("ready");
    expect(result.current.displays).toEqual(displays);
  });

  it("refreshes window state after default projector and monitor actions", async () => {
    const { result } = renderHook(() => useElectronWindows());

    await waitFor(() => expect(result.current.isElectron).toBe(true));

    const initialRefreshCalls = (window.electronAPI?.getWindowStates as jest.Mock)
      .mock.calls.length;

    await act(async () => {
      await result.current.openWindow("projector");
    });
    expect(window.electronAPI?.openWindow).toHaveBeenCalledWith("projector", undefined);

    await act(async () => {
      await result.current.moveWindowToDisplay("monitor", 2);
    });
    expect(window.electronAPI?.moveWindowToDisplay).toHaveBeenCalledWith(
      "monitor",
      2
    );

    await act(async () => {
      await result.current.focusWindow("monitor");
    });
    expect(window.electronAPI?.focusWindow).toHaveBeenCalledWith("monitor");

    act(() => {
      windowStateChangedCallback?.();
    });

    await waitFor(() =>
      expect(window.electronAPI?.getWindowStates).toHaveBeenCalledTimes(
        initialRefreshCalls + 3
      )
    );
  });

  it("opens and closes the board display window", async () => {
    const { result } = renderHook(() => useElectronWindows());

    await waitFor(() => expect(result.current.isElectron).toBe(true));

    await act(async () => {
      await result.current.openWindow("board");
    });
    expect(window.electronAPI?.openWindow).toHaveBeenCalledWith("board", undefined);

    await act(async () => {
      await result.current.closeWindow("board");
    });
    expect(window.electronAPI?.closeWindow).toHaveBeenCalledWith("board");
  });

  it("returns the native selected-screen placement result after refreshing state", async () => {
    (window.electronAPI!.openWindowOnDisplay as jest.Mock).mockResolvedValue(
      "display-unavailable",
    );
    const { result } = renderHook(() => useElectronWindows());
    await waitFor(() => expect(result.current.isElectron).toBe(true));

    await expect(
      result.current.openWindowOnDisplay("out_lobby", 2, "projector"),
    ).resolves.toBe("display-unavailable");
    expect(window.electronAPI?.openWindowOnDisplay).toHaveBeenCalledWith(
      "out_lobby",
      2,
      "projector",
    );
  });

  it("ignores stale state responses and preserves the last good state after rejection", async () => {
    const olderState = { displays: { projector: { isOpen: false } } };
    const newerState = {
      displays: {
        projector: {
          isOpen: true,
          status: "ready" as const,
          actualDisplayId: 3,
        },
      },
    };
    let resolveInitial!: (state: typeof olderState) => void;
    let resolveNewer!: (state: typeof newerState) => void;
    (window.electronAPI!.getWindowStates as jest.Mock)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveInitial = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveNewer = resolve; }));
    const { result } = renderHook(() => useElectronWindows());
    await waitFor(() => expect(window.electronAPI?.getWindowStates).toHaveBeenCalledTimes(1));

    let newerRefresh!: Promise<boolean>;
    act(() => { newerRefresh = result.current.refreshWindowStates(); });
    await act(async () => resolveNewer(newerState));
    await expect(newerRefresh).resolves.toBe(true);
    await act(async () => resolveInitial(olderState));
    expect(result.current.windowStates).toEqual(newerState);

    (window.electronAPI!.getWindowStates as jest.Mock).mockRejectedValueOnce(
      new Error("controller window closed"),
    );
    await act(async () => {
      await expect(result.current.refreshWindowStates()).resolves.toBe(false);
    });
    expect(result.current.windowStates).toEqual(newerState);
  });
});
